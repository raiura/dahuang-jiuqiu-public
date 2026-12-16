/**
 * HoutianStateEngine — 后天形相层状态机（TD-YAOCHAIN-P2，2026-08-20 雷定音）
 *
 * 会典28 §5.3 偏移四步的工程实现：AI判爻 → 渐变漂移 → 跨越 0.5 临界 → 版本归档
 *
 * 铁律（三岗裁断内化）：
 *   - ★6：纯计算，零持久化——不得 require 任何 model，不得碰库
 *     ★2026-09-23（MAINLINE-A 第3步）边界声明：`applyDrift` 内**只**惰性 `require('../utils/probeLogger')`
 *     打**一行活日志探针**（`爻变-势门槛`）——不 require model、不碰库、不改状态、失败静默；
 *     `_accumulatedForce` 则**完全无副作用**（纯函数·可复算·可回溯）。
 *     ★2026-11-25（F-31 件①②）：同一边界内**增打**三支只读探针（`势日轴-写` / `势影子` /
 *     `势影子-候选`）——**只写活日志**、只读本函数内的账、不 require model、不碰库、失败静默，
 *     且**不回写任何账、不参与 `applied/crossed`**（影子值用完即弃）。
 *     另一处 `势-公式` 是**模块加载时打一次**的版本针（便于日志判公式版本），同样失败静默。
 *   - ★4：定名 yaoDrift（禁 yaoOffsets 三重撞名）
 *   - ★8：经历珠=唯一权威，houtian=可重建派生态（rebuild ≡ 累积写）
 *   - congenital 永不改（八定）；命名避让：一律 houtian，禁 evolution（撞 evolutionEngine）
 *
 * 语义约定（会典28 §6 实例锚定）：
 *   - yaoDrift[p] ∈ [0,1]：>0.5 偏阳，<0.5 偏阴，0.5=临界
 *   - 初始锚点：先天阴爻=0.2 / 先天阳爻=0.8（§6 实例中先天阴爻初值 0.1~0.25 区间）
 *   - 动爻方向：**显式 `event.direction` 一律放行**（方向是她的判断）；未给时按**当前基线**的反极（阴爻动→向阳 +Δ；阳爻动→向阴 −Δ）。
 *     ★2026-09-22 D 闸改形：基准由**先天爻性**改为**当前基线爻性**（`_currentLines`）——旧基准使每爻单向棘轮、撞 0/1 冻死，
 *     违反 `会典28 §6`「可逆性：是」；新基准下 `directionDeviation.cls` 分「合法回归（朝临界线）/真悖离（顺当前更甚）」两笔账，**只记不否决**。
 *   - 跨越判定（§6 实例：0.1→0.5 记「跨越：是」）：prev<0.5 && next>=0.5 或 prev>0.5 && next<=0.5
 *     ★**这是"值域事实"（`crossedByValue`），不是"覆盖"** —— 2026-09-23 MAINLINE-A 第3步起，
 *     「覆盖（crossed）」= **值侧 ≠ 基线侧**（`flipCandidate`·可补判悬挂态）**且** 累积净势 ≥ `THETA_COVER`；
 *     低势 ⇒ `applied:true, crossed:false, coverBlocked:true`（**照记账·不改基线·不追加 yaoHistory**），
 *     与 `saturated`（`applied:false`·连账都不记）**必须可分辨**。详见 `_accumulatedForce` / `applyDrift`。
 *   - driftAmount 全权交调用方裁定（MASTER-YAOENGINE 雷定音：信任 AI，不设硬钳），
 *     本引擎只做 [0,1] 截断；默认 Δ=0.15（★F-31 乙案 2026-11-25 雷定音：0.1→0.15——
 *     原 0.1 只是"P2 接线期占位"，无任何定音；日级衰减通电后 0.1 的稳态上限 0.1/(1−0.25)=0.133
 *     永远跨不过 θ=0.5，故抬到 0.15 配 decay=0.9 ⇒ N≈4 次同向推动跨门槛）
 */

const { deriveHexagram } = require('./nayiaEngine');

const CRITICAL = 0.5;
const ANCHOR_YIN = 0.2;
const ANCHOR_YANG = 0.8;
const DEFAULT_DELTA = 0.15;   // ★F-31 乙案（2026-11-25 雷定音）：0.1 → 0.15
const MAX_SNAPSHOTS = 180;   // 六爻=六世=180年（会典28 §2.2）——快照上限取其象，防无限膨胀
const RATIONALE_MAX = 240;   // ★D 闸改形（2026-09-22）：driftHistory.rationale 截断上限（防单字段无界膨胀）

// ═══════════════════════════════════════════════════════════════════════════
// ★★MAINLINE-A（2026-09-23 · 主线甲「势与回归」第2步）：势阈值（元册33 §四 铁律②③）
//   ②**覆写有势门槛**（单次爻变 ≠ 变卦·单次脉冲 ≠ 趋势）
//   ③**回归有衰减计时**（热乎劲会过）
//   ⇒ 本区两个常量都是 ★**可调阈值**（不是"世界法理"，是工程旋钮）；改动须同步探针口径。
//   ★去数值化边界（红线 7）：门槛/衰减是**内部阈值**（允许）；★**不许**把"势"当数值暴露给
//     玩家/叙事（元册16 §3.1）——本引擎只把它用于"能不能覆盖"，不写进任何显影文本。
// ═══════════════════════════════════════════════════════════════════════════

/**
 * `θ_cover` —— 覆盖门槛（累积净势 ≥ 本值 ⇒ 才允许覆盖/跨临界）。
 * ★**可调阈值**：总纲 §二 待裁2 已批 `0.5`（量纲里 1.0 = 一个完整爻位 ⇒ 0.5 ≈ 半爻）。
 * ★边界语义：**下界 0 的净势**才与它比较（见 `_accumulatedForce` 的 `max(0, Σ)`）。
 */
const THETA_COVER = 0.5;

/**
 * `DECAY_PER_DAY` —— 按**游戏日**衰减底数：`势 ← 势 × DECAY_PER_DAY ^ 日差`。
 * ★**可调阈值**：本批取 `0.9`（= **半衰期 ≈ 6.6 游戏日**：`ln0.5/ln0.9 ≈ 6.58`）。
 *   ── ★F-31 乙案（2026-11-25 雷定音）：0.25 → 0.9。
 *   ── 为什么必须改（算术，不是口味）：稳态上限 = `Δ/(1−decay)`。
 *      旧三数 0.1/0.75 ⇒ 上限 **0.133 < θ_cover 0.5** ⇒ 日级低势**永远跨不过**（当初没人算过）。
 *      新三数 0.15/(1−0.9) ⇒ 上限 1.5，且 5 日连推 ≈ 0.615、4 日 ≈ 0.516 ⇒ 契合「2~5 次同向推动」。
 *   ── 旧值沿革：0.5（首验）→ 0.25（2026-11-02 雷裁甲：降衰，因"积累赶不上衰减"）→ 0.9（本批）。
 * ★为什么是"日"而不是"辰"：总纲 §二 待裁3 已批「按日（与日决断对点；辰级太碎）」；
 *   日序号轴 = `toGameDayAxis`（雷 2026-09-17 定音）⇒ 条目侧读 `driftHistory[].atDay`。
 */
const DECAY_PER_DAY = 0.9;   // ★F-31 乙案（2026-11-25 雷定音）：0.25 → 0.9 · 半衰 ≈6.6 游戏日

/**
 * ★★`θ_promote` —— **转正门槛**（`TD-20260924-T1` 变卦层 · 乙案 · 2026-09-24）。
 *
 * ── 它管的是哪一件事（`元册33 §3.2` 逐字）────────────────────────────────────
 *   「**高势爻变，或低势爻变积累过阈值**，之卦转正，成为新的本卦。」
 *   ⇒ 覆写分两层：**之卦**（临时·低势）与**变卦**（根本·转正为新的本卦）。本常量是**转正**那道闸。
 *
 * ── 为什么 = `2 × THETA_COVER`（★这是**判别力**的必要条件，不是"随手加大"）──────────
 *   现有势是**按爻结清**的：`crossed ⇒ forceCursor[yao] 推到当条`（见 `:411`）⇒ **覆盖那一刻该爻势清零**。
 *   ⇒ 若转正门槛取 `θ_cover`，则"发生覆盖 ⇒ 必过门槛"**恒真** ⇒ 那条闸**没有判别力**（锚会写成永远绿的空锚）。
 *   ⇒ 取 `2×θ`（= `1.0` = 一个完整爻位的量纲）才让它**能拦下东西**。
 *
 * ── ★为什么判据不许挂"结清势"（本会话实测·F5 同族陷阱）────────────────────────
 *   若判据＝"转正时现算**结清势**"，则**永远转正不了**（覆盖那刻游标已推过当条 ⇒ 现算 ≈ 0）。
 *   若判据＝"读 `originYaoChange.forceStrength` **快照**"，则与红线 4（`forceStrength`"留痕不是权威"）相抵。
 *   ⇒ 本批的解：判据挂 **趋势势**（`transformForce` = **不结清**的全账累计势）——
 *     · 它是**现算**的（合红线 4）· · 它在覆盖时刻**不为 0**（不结清）· · 它**可达**（生产实测：74 格里 8 格 ≥ 1.0）
 *     · 且它正是 `元册33 §3.2` 的**第二条路**（「低势爻变**积累**过阈值」）。
 *
 * ★**可调阈值**（与 `THETA_COVER`/`DECAY_PER_DAY` 同类·候雷）：改它须同步探针 `变卦-转正/未升格` 的口径。
 * ★**只判一爻**：`changedYao[0]`（主爻·`元册33 §六`「记录：**变爻之因**」）——★不取 max(六爻)
 *   （刚结清那爻势≈0，max 会选中**别的爻** ⇒ 判据与"造成它的那一爻"脱钩）。
 */
const THETA_PROMOTE = 2 * THETA_COVER;

/**
 * ★★F-31 件③（2026-11-25 雷定音·乙案）：**公式版本针**——模块加载时打一次。
 *
 * 只为"日志里一眼判版本"：`势-公式 版本=乙 θ=0.5 Δ=0.15 decay=0.9`。
 * ★三数一律**引用常量**（不写字面量）⇒ 将来再调旋钮，针会自动跟着变，不会说谎。
 * ★边界同 ★6：只写活日志、不 require model、不碰库、失败静默（埋点不是业务）。
 */
const FORMULA_VERSION = '乙';
try {
  // eslint-disable-next-line global-require
  require('../utils/probeLogger').probe('势-公式', `版本=${FORMULA_VERSION} θ=${THETA_COVER} Δ=${DEFAULT_DELTA} decay=${DECAY_PER_DAY}`);
} catch (_) { /* 埋点静默 */ }

/**
 * ★★F-31 件②：**候选公式模拟表**（甲=旧三数 / 乙=本批已定 / 丙=备选）。
 *
 * ★为什么**硬编码**而不引用现行常量：甲是"改前口径"的历史对照，必须保持 0.1/0.25；
 *   一旦引用现行常量（已是乙），甲就失去对照意义。
 * ★候选表只进影子针（`势影子-候选`），**不参与任何判定**。
 */
const FORMULA_CANDIDATES = Object.freeze([
  Object.freeze({ name: '甲', theta: 0.5, delta: 0.1, decay: 0.25 }),   // 旧三数（稳态 0.133·永远跨不过）
  Object.freeze({ name: '乙', theta: 0.5, delta: 0.15, decay: 0.9 }),   // ★本批已定（N≈4 跨）
  Object.freeze({ name: '丙', theta: 0.3, delta: 0.1, decay: 0.9 })     // 备选（N=4 跨·半爻量纲丢失）
]);

/**
 * ★★趋势势（`TD-20260924-T1`）：**不结清**的累积净势 —— `元册33 §3.2`「低势爻变**积累**过阈值」的那个量。
 *
 * ── 与 `_accumulatedForce(dh, {cursor})` 的唯一差别 = **游标口径** ────────────────
 *   · 结清势（`cursor = forceCursor[yao]`）：**自上次覆盖以来** ⇒ 覆盖即清零（"这一程"·脉冲）
 *   · ★趋势势（`cursor = null`）：**全账累计**（**含已被覆盖结清过的那些老条目**）⇒ 不因一次覆盖而清零
 *   ⇒ **同一个纯函数、同一套口径（按爻过滤/按日衰减/真悖离可抵消但不欠债）**，只换起算点。
 *     （会典85 形态①：这是"同语义两处实现"的**反面** —— 一处实现 + 两种**有名有据**的取用政策。）
 *
 * ── 为什么必须记在引擎里而不是写侧就地写 ─────────────────────────────────────
 *   势一律由引擎现算（红线 4）⇒ 写侧**只许调用**，不许自己遍历 `driftHistory`（否则第二处实现）。
 *
 * @param {Array} driftHistory — `houtian.driftHistory`
 * @param {{yao:number, nowDay?:number|null, decayPerDay?:number}} opts
 * @returns {{force:number, counted:number, undated:number, cursorMissed:number, scannedFrom:number}}
 *   ★`undated` 必须一路带上：**存量账无 `atDay`** ⇒ 该条不衰减 ⇒ 趋势势**偏大**
 *     （2026-09-24 实测：74/74 格都含无日条目）⇒ 判读的人必须看得见这个偏置（不许静默）。
 */
function transformForce(driftHistory, opts = {}) {
  const { yao, nowDay = null, decayPerDay = DECAY_PER_DAY } = opts || {};
  // ★`cursor: null` = 不结清（从头算）——这一行就是"趋势"与"脉冲"的全部分野
  const r = _accumulatedForce(driftHistory, { yao, cursor: null, nowDay, decayPerDay });
  // ★★`latestDated`：该爻**最后一条账**是否带 `atDay`（= 这条路是否被**新经历**推动过）。
  //   ── 为什么必须带出来（2026-09-24 P3 反核实测）：存量账 **97.3% 无 `atDay`** ⇒ 那些条**不衰减**
  //      ⇒ 生产实测有格子靠**28~29 天前（现实时间）**的老账把趋势势顶到 ≥ 门槛
  //      ⇒ ★"转正"可能被**一个月前的旧账独立促成**（数据质量产物，不是她的"积累"）。
  //   ⇒ 本键供**写侧闸**要求"最近一条带日"（★转正必然紧跟一次新爻变，而新账**必带** `atDay`
  //     ⇒ 正常流程零代价；★只可能**减少**误升格，不会放宽）。
  //   ★与 `会典86 §五`「势算不出日差时不许照直说『成局』」**同精神**：算不出日差的账，
  //     不许**独立**促成一件更重的事（升格）。
  const list = Array.isArray(driftHistory) ? driftHistory : [];
  let latestDated = false;
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (!e || e.yao !== yao) continue;
    latestDated = (typeof e.atDay === 'number' && Number.isFinite(e.atDay));
    break;
  }
  return { ...r, latestDated };
}

/**
 * ★当前本卦六爻（D 闸改形 2026-09-22）：`manifestationBaseline.lines` 即"**之卦既成之新本**"；
 * 缺基线（旧档/首漂）时按先天初始化（与 `createEmpty` 同口径，保证与旧行为**逐爻一致**）。
 * @returns {Array<'阴'|'阳'>} 长度 6（索引 0=初爻）
 */
function _currentLines(state, hexagramName) {
  const mb = state?.manifestationBaseline;
  if (mb && Array.isArray(mb.lines) && mb.lines.length === 6) return mb.lines;
  const l = congenitalLines(hexagramName);
  if (!l) return ['阴', '阴', '阴', '阴', '阴', '阴'];
  return l.map(v => (v === 1 ? '阳' : '阴'));
}

/** 取先天六爻阴阳数组 [0|1 ×6]（0=阴 1=阳）；非法卦名 → null */
function congenitalLines(hexagramName) {
  const info = deriveHexagram(hexagramName);
  if (!info || !Array.isArray(info.lines) || info.lines.length !== 6) return null;
  return info.lines.map(l => l.value);
}

/** 初始形相层（空容器——旧档缺失时也按此形状补） */
function createEmpty(hexagramName) {
  const lines = congenitalLines(hexagramName);
  const drift = {};
  const baseline = ['阴', '阳', '阴', '阳', '阴', '阳']; // 占位，下方按先天覆写
  for (let i = 0; i < 6; i++) {
    const v = lines ? lines[i] : 0;
    drift[String(i)] = v === 1 ? ANCHOR_YANG : ANCHOR_YIN;
    baseline[i] = v === 1 ? '阳' : '阴';
  }
  return {
    yaoDrift: drift,
    driftHistory: [],
    // ★P0-1 修：按爻结清游标（空 = 该爻从未覆盖 ⇒ 全账计入势）；见 `userSave.js` `forceCursor` 注
    forceCursor: {},
    manifestationBaseline: {
      version: 1,
      lines: baseline,
      rewrittenAt: null,
      sourceBeadId: ''
    },
    snapshots: [],
    // Y-E3（2026-08-25 雷定音）：爻辞显影层（元册02「九」=后天显影覆盖——八为底九为色）——
    // manifestations[yao] = 该爻当前显影文本（日/月复核覆盖写入）；与 yaoHistory（变化历史链）双轨并存：
    // 一个记录变化的历史，一个是后天显影的覆盖（雷定音 E3-2）。
    manifestations: {}
  };
}

/**
 * ★★MAINLINE-A 第2步（P1 锁位 §A「势算法」+ P0 就地裁定）· **P0-1 修（按爻结清游标）**：
 * 该爻**自上次覆盖以来**的累积净势（★纯计算：不 require 任何 model、不碰库、不改入参）。
 *
 * 口径（逐条可核）：
 *   · **源** = `|to − from|` —— ★**不是** `driftAmount`：`driftHistory` 条目里**没有**该键
 *     （它只在 `yaoHistory`，而 `yaoHistory` 只收 crossed ⇒ 残缺不可作源）。锁位 A1。
 *   · ★**起算 = 按爻游标 `cursor`**（`houtian.forceCursor[yao]` = 该爻最近一次覆盖所用条目的**序号**）：
 *     只算**游标之后**的条目（★游标那一条本身也已结清 ⇒ **覆盖后该爻势清零**）。
 *     ★**不再**用 `manifestationBaseline.rewrittenAt`（全局单字段·任一爻覆盖即写）当起算点——
 *       那会 ① 截断**别的爻**的势（多爻互相污染）② 因 `entry.at` 与 `rewrittenAt` 同源而把
 *       **制造覆盖的那一条**重新计入（残留 |Δ_cover| ⇒ "零新势即覆盖"）。见 `userSave.js` `forceCursor` 注。
 *   · **符号** = `entry.directionDeviation.cls`：`真悖离` ⇒ **负**（逆天理而行耗势）；
 *     `合法回归`/`同向`/无 `cls`（D 闸改形前旧条目）⇒ **正**。锁位 A3。
 *   · **按爻过滤** `entry.yao === yao` —— ★漏了会把别的爻的账算到本爻头上（锁位 F9）。
 *   · **按日衰减** `decayPerDay ^ (nowDay − atDay)`（`atDay` = 游戏内日序号，锁位 A4）。
 *   · ★★**下界 0**：`force = max(0, Σ signed·decay)` —— **P0 就地裁定（修锁位 F5）**：
 *     真悖离**能抵消**已有之势（合理），但**不累积成"负势债"**（避免"一次加深 ⇒ 永远不能覆盖"的死锁）。
 *     ⇒ 「抵消但不欠债」是 F5 与 F1（棘轮）的**共同防线**。
 *   · ★**脏条不计入**（P1-2 修）：`from`/`to` 必须是**有限数**——旧实现 `Number(entry.from)`
 *     会把 `null` 当 **0**（凭空造出一笔大额假账）。
 *
 * ★**日缺失不许静默当 0**：`nowDay` 缺（或条目无 `atDay`）⇒ 该条**不衰减**，并计入 `undated`。
 *   （静默当 0 会把旧账算成"今天"，令旧势永远满额 —— 锁位 F7/A4 的红线。）
 * ★**游标取不到不许静默**：游标缺失（该爻从未覆盖）⇒ 全账计入；游标是垃圾/越界 ⇒ 全账计入
 *   并令 `cursorMissed=1`（探针可见）。
 *
 * ★复杂度（P1-4 · ★F8 未真解·登记不硬修）：本函数从**游标之后**起扫（结清段不再重算），
 *   但"从未覆盖之爻"仍是 **O(该爻账长)**；`rebuild` 逐事件调用 ⇒ 整体 **O(N²)**；
 *   `driftHistory` 本身**无条数上限**（见 `applyDrift` 上方注）。
 *
 * @param {Array} driftHistory — `houtian.driftHistory`（缺省/非数组 ⇒ 空账）
 * @param {{yao:number, cursor?:number|null, nowDay?:number|null, decayPerDay?:number,
 *   magnitude?:(entry:Object)=>number}} opts
 *   ★`magnitude`（F-31 件②新增·可选·默认 `|to−from|`）：**只给"候选公式模拟"用**——
 *   把每条账的步长替换成候选 Δ（同一条纯函数、同一套衰减/符号/游标口径），
 *   ★**判定路径不传它**（默认口径一字未改）。
 * @returns {{force:number, counted:number, undated:number, cursorMissed:number, scannedFrom:number}}
 *   `force` 净势（已截断下界 0）；`counted` 计入之势的条目数；`undated` 其中**无法定日差因而未衰减**者（⊆ counted）；
 *   `cursorMissed` 1=游标取不到（按从头算）；`scannedFrom` 实际起扫下标（= 游标+1 或 0）。
 */
function _accumulatedForce(driftHistory, opts = {}) {
  const { yao, cursor = null, nowDay = null, decayPerDay = DECAY_PER_DAY, magnitude = null } = opts || {};
  const list = Array.isArray(driftHistory) ? driftHistory : [];
  const rate = (typeof decayPerDay === 'number' && decayPerDay > 0 && decayPerDay <= 1)
    ? decayPerDay : DECAY_PER_DAY;
  const hasNowDay = typeof nowDay === 'number' && Number.isFinite(nowDay);

  // ★P0-1：起算点 = 按爻游标（**不看任何时间**）；取不到 ⇒ 从头算 + `cursorMissed` 明示
  let scannedFrom = 0, cursorMissed = 0;
  if (cursor !== null && cursor !== undefined) {
    if (Number.isInteger(cursor) && cursor >= 0 && cursor < list.length) {
      scannedFrom = cursor + 1;                       // ★结清到游标那一条（含）⇒ 从它之后开始
    } else {
      cursorMissed = 1;                               // 垃圾值/越界 ⇒ 不许静默，从头算
    }
  }

  let sum = 0, counted = 0, undated = 0;
  for (let i = scannedFrom; i < list.length; i++) {
    const entry = list[i];
    if (!entry || entry.yao !== yao) continue;                        // ★按爻过滤（F9）
    // ★P1-2：脏条不计入——`null`/`undefined`/字符串一律**跳过**（不许 `Number(null)=0` 造假账）
    const from = entry.from, to = entry.to;
    if (typeof from !== 'number' || !Number.isFinite(from)) continue;
    if (typeof to !== 'number' || !Number.isFinite(to)) continue;
    let factor = 1;
    const entryDay = (typeof entry.atDay === 'number' && Number.isFinite(entry.atDay)) ? entry.atDay : null;
    if (hasNowDay && entryDay !== null) {
      factor = Math.pow(rate, Math.max(0, nowDay - entryDay));         // 未来日/同日 ⇒ 不放大（factor ≤ 1）
    } else {
      undated += 1;                                                   // ★不许静默当 0：不衰减 + 明示
    }
    const signed = entry?.directionDeviation?.cls === '真悖离' ? -1 : 1;
    // ★F-31 件②：`magnitude` 只在"候选模拟"里给（替换步长）；判定路径不传 ⇒ 默认 `|to−from|` 不变
    const amount = (typeof magnitude === 'function') ? Number(magnitude(entry)) : Math.abs(to - from);
    if (!Number.isFinite(amount)) continue;                           // 候选步长脏 ⇒ 同样不计（不造假账）
    sum += signed * amount * factor;
    counted += 1;
  }
  return { force: Math.max(0, sum), counted, undated, cursorMissed, scannedFrom };
}

/**
 * ★F-31 件②：**候选公式模拟**（只供影子针·不参与判定）。
 *
 * 口径：把该爻每条账的步长**替换成候选 Δ**，其余全同 `_accumulatedForce`
 *   （按爻过滤 / 按游标结清 / `真悖离`为负 / 按日衰减 / 下界 0）。
 * ⇒ 它回答的是"若当初 Δ 是这个数、decay 是这个数，这条真实账会被算成多少势"。
 * ★不是"重新模拟剧情"：日期间隔、方向、条数一律用**真账**，只换 Δ 与 decay。
 * @param {Array} driftHistory
 * @param {{yao:number, cursor?:number|null, nowDay?:number|null, delta?:number, decay?:number}} opts
 */
function _candidateForce(driftHistory, opts = {}) {
  const { yao, cursor = null, nowDay = null, delta = DEFAULT_DELTA, decay = DECAY_PER_DAY } = opts || {};
  const step = (typeof delta === 'number' && delta > 0) ? delta : DEFAULT_DELTA;
  return _accumulatedForce(driftHistory, {
    yao, cursor, nowDay, decayPerDay: decay,
    magnitude: () => step
  });
}

/**
 * ★F-31 件②：**影子对照**——一次算出"现势 / 衰减势 / 候选三行"。
 *
 * 定义（★先说死，免得针被误读）：
 *   · `forceNow`     = **纯加法口径**（`nowDay:null` ⇒ 该爻自游标以来 `Σ|to−from|`，**不衰减**）——
 *     即 F-31 之前生产实际在用的口径（旧账 `atDay` 恒 0 ⇒ 日差 0 ⇒ factor 1）。
 *   · `forceDecayed` = **按日轴口径**（`nowDay` 给定 ⇒ `× DECAY_PER_DAY^日差`）——
 *     即"若按日衰减"的影子值；件③后它**就是判定实际用的势**。
 *   · 候选三行 = `_candidateForce` 按甲/乙/丙三组数各算一遍。
 * ★红线：本函数**纯读**（不改账、不写库、不 require model），返回值只进探针；
 *   调用方**不得**拿它回写 `applied/crossed`。
 *
 * @param {Array} driftHistory
 * @param {{yao:number, cursor?:number|null, nowDay?:number|null}} opts
 * @returns {{forceNow:number, forceDecayed:number, latestAtDay:number|null, today:number|null,
 *   candidates:Array<{name:string, theta:number, delta:number, decay:number, value:number}>}}
 */
function shadowForces(driftHistory, opts = {}) {
  const { yao, cursor = null, nowDay = null } = opts || {};
  const list = Array.isArray(driftHistory) ? driftHistory : [];
  const today = (typeof nowDay === 'number' && Number.isFinite(nowDay)) ? nowDay : null;
  const base = _accumulatedForce(list, { yao, cursor, nowDay: null });          // 纯加法（不衰减）
  const decayed = _accumulatedForce(list, { yao, cursor, nowDay: today });      // 按日轴
  let latestAtDay = null;
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (!e || e.yao !== yao) continue;
    latestAtDay = (typeof e.atDay === 'number' && Number.isFinite(e.atDay)) ? e.atDay : null;
    break;
  }
  const candidates = FORMULA_CANDIDATES.map(c => ({
    name: c.name, theta: c.theta, delta: c.delta, decay: c.decay,
    value: _candidateForce(list, { yao, cursor, nowDay: today, delta: c.delta, decay: c.decay }).force
  }));
  return { forceNow: base.force, forceDecayed: decayed.force, latestAtDay, today, candidates };
}

/**
 * ★P0-1：读某爻的结清游标（`houtian.forceCursor[yao]`）——兼容 Map 与 lean 出来的 plain object。
 * @returns {number|null|NaN} 无游标 ⇒ null；非数字垃圾 ⇒ NaN（由 `_accumulatedForce` 记 `cursorMissed`）
 */
function _readForceCursor(forceCursor, yao) {
  if (!forceCursor) return null;
  const v = (typeof forceCursor.get === 'function') ? forceCursor.get(String(yao)) : forceCursor[String(yao)];
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;                 // ★垃圾值不许静默当"无游标"
}

/** ★P0-1：写某爻的结清游标（覆盖时**只写该爻**）——兼容 Map 与 plain object */
function _writeForceCursor(state, yao, idx) {
  if (state.forceCursor && typeof state.forceCursor.set === 'function') {
    state.forceCursor.set(String(yao), idx);
    return state.forceCursor;
  }
  const m = (state.forceCursor && typeof state.forceCursor === 'object') ? state.forceCursor : {};
  m[String(yao)] = idx;
  return m;
}

/** ★爻名（0-based ⇒ 中文；与 `dialoguePromptBuilder._formatHoutianDrift:1476` 同表·不新造第二套） */
const YAO_NAMES = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];

/**
 * ★★MAINLINE-A 下一批（T5 读账 · 件①「**纯函数半步**」）· **只读六爻净势读法**
 *
 * 它回答：**她此刻六爻各自的势，够不够"成局"？**（`元册33 §四` 铁律②的读侧）
 *   · 与 `applyDrift` 的关系：★**只读、不改**（不写 houtian、不碰库、不 require model）——
 *     本函数**不许**被写进 `applyDrift` 的判据里（那是 `:389` 那一处的活，改它须另立小批）。
 *   · 逐爻口径 = `_accumulatedForce(dh, { yao, cursor: _readForceCursor(state.forceCursor, yao), nowDay })`
 *     ⇒ ★**按爻结清游标**照旧生效（覆盖过的爻势清零）· ★只算本爻的账 · **按日衰减**。
 *   · ★★**「成局」（`formed`）≠「覆盖」（`crossed`）**：`formed` 只说"势足"；
 *     `applyDrift` 的覆盖还须**值侧 ≠ 基线侧**（`:389` 的双条件）。
 *     ⇒ 读侧只许说"成局/未成局"，**不许**说"已覆盖"（否则越权替她判定）。
 *   · `side` = 该爻漂移值的**侧向**（`偏阳`/`偏阴`）；★`0.5` 临界或缺值 ⇒ `null`
 *     （照 `_formatHoutianDrift` 的"临界省略"口径 ⇒ 消费侧整条省略，不写"临界"空壳）。
 *   · ★`force` 是**数值**（内部量纲）：它**只许**留在引擎/探针/调试面 ——
 *     ★**不许**进入任何 prompt（`元册16 §3.1`·总纲红线 7）。消费侧须**先去数值化**再出文字。
 *
 * @param {Object} houtian — 存档级 `houtian`（`driftHistory`/`forceCursor`/`yaoDrift`）
 * @param {{nowDay?:number|null, decayPerDay?:number}} [opts]
 * @returns {Array<{yao:number, value:number|null, side:'阳'|'阴'|null, force:number,
 *   formed:boolean, counted:number, undated:number, cursorMissed:number}>} 长度恒 6（索引 0=初爻）
 */
function readYaoForces(houtian, opts = {}) {
  const state = houtian || {};
  const hist = Array.isArray(state.driftHistory) ? state.driftHistory : [];
  const drift = state.yaoDrift || null;
  const readDrift = (yao) => {
    if (!drift) return null;
    const v = (typeof drift.get === 'function') ? drift.get(String(yao)) : drift[String(yao)];
    return (typeof v === 'number' && Number.isFinite(v)) ? v : null;
  };
  const out = [];
  for (let yao = 0; yao < 6; yao++) {
    const acc = _accumulatedForce(hist, {
      yao,
      cursor: _readForceCursor(state.forceCursor, yao),      // ★按爻结清（游标之后才算）
      nowDay: opts.nowDay
    });
    const v = readDrift(yao);
    out.push({
      yao,
      name: YAO_NAMES[yao] || String(yao),
      value: v,
      side: (v === null || v === CRITICAL) ? null : (v > CRITICAL ? '阳' : '阴'),
      force: acc.force,
      formed: acc.force >= THETA_COVER,
      counted: acc.counted,
      undated: acc.undated,
      cursorMissed: acc.cursorMissed
    });
  }
  return out;
}

/**
 * ★MAINLINE-A 第5步：把「游戏时刻」翻成 `driftHistory[].atDay` 的**游戏内日序号**（唯一来源）。
 *
 * ★口径（不许静默撒谎）：
 *   · 权威轴 = `toGameDayAxis`（`config/time-hierarchy.js`·雷 2026-09-17 定音「一切'距今多久'的
 *     衰减/距离计算，其轴必须是**游戏内天数**」）；
 *   · ★**取不到就不给值**（返回 `null`）——`toGameDayAxis(undefined)` 会返回 **0**（"无 spacetime ⇒ 0"），
 *     若把它当"第 0 日"写进账，读侧会把这条账当成"很久以前" ⇒ 势被静默抹平。
 *     ⇒ 故显式要求 `gameTime.year != null`；取不到 ⇒ `null`（调用方据此**不写** atDay，
 *       读侧 `_accumulatedForce` 便如实计入 `undated` 且**不衰减**）。
 * @param {Object|null} gameTime - `{ year, month, day, hour, … }`
 * @returns {Number|null} 游戏内日序号；无游戏时刻 ⇒ null
 */
function gameDayOf(gameTime) {
  if (!gameTime || gameTime.year == null) return null;
  // ★★P3 返工①（2026-11-25·小天道）：**零钟也要挡**——`{year:1,month:1,day:1}` 会算出 0，
  //   若原样写进 `atDay` 就等价于"历元第 0 日"（读侧当成极古旧账 ⇒ 势被抹平）。
  //   判据：日序号必须 **> 0**；否则返回 null（调用方据此**不写** atDay，读侧计入 undated 且不衰减）。
  const _isZeroClock = Number(gameTime.year) <= 1 && Number(gameTime.month ?? 1) <= 1 && Number(gameTime.day ?? 1) <= 1;
  if (_isZeroClock) return null;
  const { toGameDayAxis } = require('../config/time-hierarchy');
  const d = toGameDayAxis(gameTime);
  return Number.isFinite(d) ? d : null;
}

/**
 * 施加一次漂移事件（纯函数：输入既有状态 + 事件，输出新状态）
 * @param {Object} houtian — 既有 houtian（缺失字段自动按 createEmpty 补）
 * @param {string} hexagramName — 先天卦名（方向推导用；不传则按当前漂移值离临界远近定向）
 * @param {Object} event — { yao:0-5, delta?, direction?:'yang'|'yin', beadId?, at?, atDay?, nowDay?, rationale?, characterName?, characterId? }
 * @param {Object} [opts] — `{ replay?:boolean }` ★`replay=true` ⇒ 探针标「重放=是」（重放≠真判定·第5步）
 * @returns {{ state:Object, crossed:boolean, applied:boolean, reason?:string }}
 */
function applyDrift(houtian, hexagramName, event, opts = {}) {
  const yao = event?.yao;
  if (!Number.isInteger(yao) || yao < 0 || yao > 5) {
    return { state: houtian || null, crossed: false, applied: false, reason: 'invalid-yao' };
  }

  const state = (houtian && houtian.yaoDrift) ? _clone(houtian) : createEmpty(hexagramName);
  const key = String(yao);
  const prev = typeof state.yaoDrift[key] === 'number' ? state.yaoDrift[key] : _anchor(hexagramName, yao);
  let crossed = false;   // YAO-ENG-边界：跨越=值跨中线+爻性真翻转（双条件）

  // ★★D 闸改形（2026-09-22 雷定音「先按你的推荐来做」· `TD-20260922-DGATE` 甲案 + §七(a)）：
  // 【旧】方向按**先天**反向极：`lines = congenitalLines(hexagramName)`
  // 【病】「反向极」永指先天那一侧 ⇒ **每一爻一生只能背离先天走一趟**，撞 0/1 即 `saturated` 冻死
  //        ⇒ 违反 `会典28 §6`「**可逆性：是**」（银蕊爻2：先天阳→当前阴·值0·AI 14/14 判"合法回归"全被抹）。
  // 【新】「本」= **当前基线**（之卦既成即新本；`会典28 §5.3`「保留先天定义不变，在形相层记录**当前**偏移值」）。
  //       ① 默认方向：按**当前基线**的反极（缺基线时按先天初始化）；
  //       ② 显式 `event.direction` **一律放行**（方向是她的判断·元册33 §四-2），结构语义**只作两笔账**：
  //          `合法回归` = 朝当前临界线（会典28 §6 可逆性）／`真悖离` = 顺当前爻性更甚（离临界线更远）。
  //       ⇒ ★防污染由"账 + 哨点"承担，**不由否决承担**（放行 ≠ 不记）。
  const linesNow = _currentLines(state, hexagramName);
  const congLines = congenitalLines(hexagramName);
  const expectedNow = linesNow[yao] === '阳' ? 'yin' : 'yang';
  const expectedCongenital = (congLines && congLines[yao] === 1) ? 'yin' : 'yang';
  // ★方向归一化（2026-09-22 反核 P1-1）：接受 'yang'/'yin' 与中文 '阳'/'阴'；
  // 非空却没认出来的一律记 `未给` **并打标**（`invalidDirectionReason`）⇒ 上层必须打哨点，**不许静默丢弃她的判断**
  // （旧状：`applyDayReview` 直传 review.driftDirection，'阳'/'向阴' 之类被静默降级 ⇒ 判断无声消失且无针）。
  const rawDirection = event?.direction;
  const normDirection = _normalizeDirection(rawDirection);
  const aiDirection = normDirection;
  const invalidDirection = (rawDirection !== undefined && rawDirection !== null && String(rawDirection).trim() !== '' && !normDirection)
    ? String(rawDirection).slice(0, 24) : null;
  const cls = !aiDirection
    ? '未给'
    : (aiDirection === expectedNow
      ? (aiDirection === expectedCongenital ? '同向' : '合法回归')
      : '真悖离');

  let dir;
  if (aiDirection === 'yang') dir = 1;
  else if (aiDirection === 'yin') dir = -1;
  else dir = linesNow[yao] === '阳' ? -1 : 1;   // 按当前基线的反极（无基线信息时默认向阳·阴爻假设）

  const delta = (typeof event.delta === 'number' && event.delta > 0) ? Math.min(event.delta, 1) : DEFAULT_DELTA;
  const next = Math.min(1, Math.max(0, prev + dir * delta));
  if (next === prev) {
    // ★被拒也要能看见"她想往哪动"（银蕊爻2 旧实现在此静默丢失 AI 判断）⇒ 分类随拒因一并返回
    return { state, crossed: false, applied: false, reason: 'saturated', directionClass: cls, expectedNow, expectedCongenital, invalidDirection };
  }

  state.yaoDrift[key] = next;
  state.driftHistory = Array.isArray(state.driftHistory) ? state.driftHistory : [];
  const entry = {
    yao,
    from: prev,
    to: next,
    beadId: event.beadId || '',
    at: event.at ? new Date(event.at) : new Date()
  };
  // ★D 闸改形埋点（2026-09-22）：结构语义**只记账不否决** ⇒ 悖离/回归逐条留痕（放行≠不记·红线 2）。
  // ★字段声明：`directionDeviation = { cls, ai, expectedNow, expectedCongenital }`
  //   ★**每条已应用漂移都写**（反核 P1-2 修正）：`cls` 就是悖离率的**分母**——
  //   `ai === null` 即"她没给方向/给了非字面量，由引擎按当前基线兜底"（旧写法只在分歧时入账 ⇒ 同向与未给同形、分母消失）。
  // ★`rationale` 截断 `RATIONALE_MAX`（防单字段无界膨胀·磁盘/备份纪律）；
  //   ★`driftHistory` 本身**无条数上限**（`MAX_SNAPSHOTS` 只护 snapshots）⇒ 已登记候裁（`会典 85`）。
  entry.directionDeviation = { cls, ai: aiDirection || null, expectedNow, expectedCongenital };
  if (event.rationale) entry.rationale = String(event.rationale).slice(0, RATIONALE_MAX);
  // ★MAINLINE-A 第5步（写侧 atDay·锁位 A4）：本条的**游戏内日序号**——★取不到就**不写**这一格
  //   （旧条/取不到 ⇒ 读侧计入 `undated` 且不衰减；**不许**用 0 冒充"第 0 日"）。
  //   ★F-31 件①（2026-11-25）：写口只认**唯一轴**——`event.atDay` 优先；若只给了
  //   `event.gameTime`，就地用 `gameDayOf`（= `toGameDayAxis`）派生，**不新增第二根轴**。
  //   两者皆无 / 非有限数 ⇒ 不写（读侧 `undated`），**绝不** 0 / Date.now 兜底。
  const atDayIn = (typeof event?.atDay === 'number' && Number.isFinite(event.atDay))
    ? event.atDay
    : (event?.gameTime ? gameDayOf(event.gameTime) : null);
  if (typeof atDayIn === 'number' && Number.isFinite(atDayIn)) entry.atDay = atDayIn;
  // ★P3 返工①配套：**零钟/缺辰要可分辨**（不许静默写 0，也不许静默丢）
  if (atDayIn == null && event?.gameTime && !opts?.replay) {
    try { probe('势日轴-写', `atDay=- 来源=零钟或无效 零钟=是 角色=- 爻位=${event?.yao} 珠=${event?.beadId || '-'}`); } catch (_) { /* 埋点静默 */ }
  }
  state.driftHistory.push(entry);

  // ── 跨越 0.5 临界（会典28 §6：0.1→0.5 记跨越）──────────────────────────────
  // ★★值域事实：本式**只记"值有没有跨中线"**（0.5 边界语义由 `会典 85 #18` 收敛）——
  //   ★**门槛不许写进它**（锁位 F4）：它同时是观测台显示层同式锚
  //   （`drift-crossed-single-source.test.js`）的抓手 ⇒ 掺入 `THETA/force` 会让"显示层与引擎同式"失真。
  const crossedByValue = (prev < CRITICAL && next >= CRITICAL) || (prev > CRITICAL && next <= CRITICAL);

  // ── ★★MAINLINE-A 第3步：覆盖判定（势门槛·元册33 §四 铁律②）────────────────
  // 【旧】`crossed = crossedByValue && (oldLine !== newLine)`
  // 【病·棘轮复发（锁位 F1·最高优先）】值判据用 `prev/next`：低势放行一次（0.45→0.55 未覆盖）后
  //   值**已在对方侧** ⇒ 下次 `0.55→0.65` 的 `crossedByValue` 恒 false ⇒ **永不覆盖**（比现状更死）。
  // 【新·锁位 B2】改判**值侧 ≠ 基线侧**（悬挂态可补判）：
  const mb = state.manifestationBaseline || { version: 0, lines: ['阴','阴','阴','阴','阴','阴'], rewrittenAt: null, sourceBeadId: '' };
  const mbLines = (Array.isArray(mb.lines) && mb.lines.length === 6) ? mb.lines : ['阴','阴','阴','阴','阴','阴'];
  const oldLine = mbLines[yao];
  const sideNow = next >= CRITICAL ? '阳' : '阴';
  const flipCandidate = oldLine !== sideNow;
  // 势 = 该爻**自上次覆盖以来**的累积净势（★P0-1 修：按爻游标结清·**不看任何时间**）
  //   ★F-31 件②：游标先取出存一份（覆盖支会推进它），影子对照必须用**判定那一刻**的游标。
  const cursorNow = _readForceCursor(state.forceCursor, yao);
  const acc = _accumulatedForce(state.driftHistory, {
    yao, cursor: cursorNow,
    nowDay: event?.nowDay, decayPerDay: DECAY_PER_DAY
  });
  const force = acc.force;
  crossed = flipCandidate && (force >= THETA_COVER);
  // ★★低势与"饱和被拒"必须可分辨（第3步硬要求）：本支 `applied:true, crossed:false, coverBlocked:true`，
  //   ★**绝不**复用 `reason:'saturated'`（饱和在上方 `next === prev` 处早退 ⇒ **连 `driftHistory` 都不记**；
  //   低势则**照记**账——红线 2「低势必须入账」）。
  const coverBlocked = flipCandidate && !crossed;
  if (crossed) {
    // YAO-ENG-边界（2026-08-24 雷销账期钓出·银蕊伪记录）：crossed 只测 drift 值跨中线，
    // 不确认爻性真的翻转——银蕊初爻先天阳+补偿通道起点错位 → drift 0.2→0.5 判跨但
    // lines[0] 改写成阳=原值 → 卦名不变 → yaoHistory from=to 同卦伪记录（8-23 09:52 实证）。
    // 修法：爻性真翻转（`flipCandidate` = 值侧 ≠ 基线侧）+ 势足 才记跨越（基线改写/版本/快照/跨临界信号）；
    // 伪跨越（已在本侧/起点错位）与低势：drift 照记、基线不动、crossed=false（下游不追加 yaoHistory）。
    const newLines = [...mbLines];
    newLines[yao] = sideNow;
    mb.lines = newLines;
    mb.version = (mb.version || 0) + 1;
    // ★`rewrittenAt` 继续如实记"最近一次基线改写时刻"（**事实**）——但★**不再**作结清依据（P0-1 修）
    mb.rewrittenAt = event.at ? new Date(event.at) : new Date();
    mb.sourceBeadId = event.beadId || '';
    state.manifestationBaseline = mb;
    // ★★P0-1 修（按爻结清游标）：本次覆盖 ⇒ 本爻之势**已结清到这一条**（刚 push 的那一条）
    //   ⇒ 下轮起 `_accumulatedForce` 从它**之后**起算 ⇒ **覆盖后该爻势清零**（须重新攒够）。
    //   ★只写该爻 ⇒ **不污染别的爻**（旧状动全局 `rewrittenAt` 会截断他爻之势）。
    state.forceCursor = _writeForceCursor(state, yao, state.driftHistory.length - 1);
    state.snapshots = Array.isArray(state.snapshots) ? state.snapshots : [];
    state.snapshots.push({ version: mb.version, lines: [...mb.lines], at: mb.rewrittenAt });
    if (state.snapshots.length > MAX_SNAPSHOTS) {
      state.snapshots = state.snapshots.slice(-MAX_SNAPSHOTS);
    }
  }

  // ★留痕（埋点·P0 就地裁定 §4「埋点与侦察」）：**每次覆盖判定一行探针**——
  //   `THETA_COVER` 与 `DECAY_PER_DAY` 必须在针里可见（雷要的"埋点与侦察"落在这里）。
  // ★纯计算铁律 ★6 的边界声明：探针**只写活日志**（不 require model、不碰库、不改 houtian）；
  //   失败静默，**绝不影响判定结果**（埋点不是业务）。
  try {
    const { probe } = require('../utils/probeLogger');
    const role = event?.characterName || event?.characterId || '-';
    probe('爻变-势门槛', `角色=${role} 爻位=${yao} 势=${force.toFixed(3)} 门槛=${THETA_COVER} 衰减=${DECAY_PER_DAY}/日 值侧=${sideNow} 基线侧=${oldLine} 结论=${crossed ? '覆盖' : (coverBlocked ? '低势未覆盖' : '未成候选')} 依据珠=${event?.beadId || '-'} 计数=${acc.counted} 无日=${acc.undated} 日=${typeof entry.atDay === 'number' ? entry.atDay : '-'} 起扫=${acc.scannedFrom} 游标缺=${acc.cursorMissed} 重放=${opts?.replay ? '是' : '否'}`);

    // ── ★F-31 件①：日轴写针（每条落账一条）────────────────────────────────
    //   `缺辰=是` ⇒ 本次**没有**写 atDay（取不到游戏时刻）——这是**允许**的，读侧计入 `undated`；
    //   但**必须留针**（不许静默），更不许拿 0 / Date.now 兜底。
    //   ★`rebuild` 重放不落账（不写库）⇒ 不打写针（免得把"重放"读成"真账"）。
    if (!opts?.replay) {
      const hasAtDay = (typeof entry.atDay === 'number' && Number.isFinite(entry.atDay));
      probe('势日轴-写', `atDay=${hasAtDay ? entry.atDay : '-'} 来源=游戏日 缺辰=${hasAtDay ? '否' : '是'} 角色=${role} 爻位=${yao} 珠=${event?.beadId || '-'}`);

      // ── ★F-31 件②：影子对照（只算不写·不参与判定）──────────────────────
      //   现势 = 纯加法口径（不衰减·F-31 前生产实际口径）；衰减势 = 按日轴口径。
      //   件③后判定已读日轴 ⇒ `影子跨` 即实际判定，`现行跨` 是"无日轴旧口径"对照。
      const sh = shadowForces(state.driftHistory, { yao, cursor: cursorNow, nowDay: event?.nowDay });
      const crossNow = flipCandidate && sh.forceNow >= THETA_COVER;
      const crossDecayed = flipCandidate && sh.forceDecayed >= THETA_COVER;
      // ★★P3 返工③：件③之后**判定已读日轴** ⇒ `日轴跨` 才是实际判定，`旧法跨` 只是对照。
      //   （旧名 `现行跨/影子跨` 会在值守读时判反——名字必须与语义同向。）
      probe('势影子', `角色=${role} 爻=${yao} 现势=${sh.forceNow.toFixed(3)} 衰减势=${sh.forceDecayed.toFixed(3)} 门槛=${THETA_COVER} 旧法跨=${crossNow ? '是' : '否'} 日轴跨=${crossDecayed ? '是' : '否'} 最新atDay=${sh.latestAtDay === null ? '-' : sh.latestAtDay} 今=${sh.today === null ? '-' : sh.today}`);
      for (const c of sh.candidates) {
        probe('势影子-候选', `候选=${c.name} 值=${c.value.toFixed(3)} 跨=${(flipCandidate && c.value >= c.theta) ? '是' : '否'} 角色=${role} 爻=${yao}`);
      }
    }
  } catch (_) { /* 埋点静默 */ }

  return {
    state, crossed, applied: true,
    // ★新增（第3步）：门槛判定与"值域事实"分开报——
    //   `crossedByValue`=值跨中线之**事实**（★不掺门槛·显示层同式锚的抓手·锁位 F4）
    //   `coverBlocked`=**被势门槛挡下**（`applied:true` + `reason` 缺 ⇒ 与 `saturated` 天然可分辨）
    crossedByValue,
    coverBlocked,
    force, threshold: THETA_COVER, decayPerDay: DECAY_PER_DAY,
    forceCounted: acc.counted, forceUndated: acc.undated,
    forceCursorMissed: acc.cursorMissed, forceScannedFrom: acc.scannedFrom,
    sideNow, baselineLine: oldLine,
    directionClass: cls, expectedNow, expectedCongenital, invalidDirection,
    resolvedDirection: dir === 1 ? 'yang' : 'yin'   // ★最终生效方向（AI 判优先·未给/非字面量则按当前基线反极）
  };
}

/**
 * 物化视图重建（★8）：从事件序列重放漂移，产出 houtian
 * @param {Array} events — [{ yao, delta?, direction?, beadId?, at? }]（按时间序）
 * @param {string} hexagramName — 先天卦名
 * @returns {Object} houtian 状态
 * ★MAINLINE-A 第5步：重放**逐事件标 `replay`** ⇒ 探针里「重放=是」，与真写入路径可分辨
 *   （重放≠真判定——重放也会打覆盖判定针，若不分标，侦察时会把重放读成"她今天想覆盖"）。
 */
function rebuild(events, hexagramName) {
  let state = createEmpty(hexagramName);
  for (const ev of events || []) {
    const r = applyDrift(state, hexagramName, ev, { replay: true });
    if (r.applied) state = r.state;
  }
  return state;
}

/**
 * TD-YAOENGINE-E2（2026-08-21 雷定音）：基线 lines → 卦名反查（纯函数，★6 不碰库）
 * 跨临界改写后 manifestationBaseline.lines 已是新基线，yaoHistory 需要 from/to 卦名。
 * 全表（64 卦）deriveHexagram 比对，结果按 lines key 缓存（卦形集合恒常，安全）。
 * @param {Array<string>} lines — ['阴'|'阳' ×6]（基线形状，索引 0=初爻）
 * @returns {string|null} 卦名；反查失败 null（调用方降级，勿阻断主链）
 */
const _linesNameCache = new Map();
function nameFromLines(lines) {
  if (!Array.isArray(lines) || lines.length !== 6) return null;
  const key = lines.join('');
  if (_linesNameCache.has(key)) return _linesNameCache.get(key);
  const { listHexagramNames } = require('./nayiaEngine');
  for (const name of listHexagramNames()) {
    const l = congenitalLines(name);
    if (!l) continue;
    const matches = l.every((v, i) => (v === 1 ? '阳' : '阴') === lines[i]);
    if (matches) { _linesNameCache.set(key, name); return name; }
  }
  _linesNameCache.set(key, null);
  return null;
}

/** 从 yaoHistory 条目提取重放事件（空壳条目无 changedYao → 跳过）
 *  ★2026-09-22（反核 P0-②）：**透传 `direction`**（= 当时实际生效方向）。
 *  重放不是等价重建（未跨的漂移不入 yaoHistory ⇒ 起点/值会偏），若再靠"默认方向"推断，方向也会偏 ⇒ 必须显式带上。 */
function eventsFromYaoHistory(yaoHistory) {
  return (Array.isArray(yaoHistory) ? yaoHistory : [])
    .filter(e => Array.isArray(e?.changedYao) && e.changedYao.length > 0 && Number.isInteger(e.changedYao[0]))
    .map(e => ({ yao: e.changedYao[0], delta: (typeof e.driftAmount === 'number' && e.driftAmount > 0) ? e.driftAmount : undefined, direction: _normalizeDirection(e.direction) || undefined, beadId: e.beadId || '', at: e.timestamp || undefined }));   // TD-YAOENGINE-E2：driftAmount 透传（★8 rebuild≡累积写）
}

function _anchor(hexagramName, yao) {
  const lines = congenitalLines(hexagramName);
  return (lines && lines[yao] === 1) ? ANCHOR_YANG : ANCHOR_YIN;
}

/** ★方向归一化（2026-09-22）：'yang'/'yin' 与中文 '阳'/'阴' 等价；其余（含空）→ null（上层按"未给/非字面量"处置） */
function _normalizeDirection(v) {
  if (v === 'yang' || v === '阳') return 'yang';
  if (v === 'yin' || v === '阴') return 'yin';
  return null;
}

function _clone(v) {
  return JSON.parse(JSON.stringify(v));
}

module.exports = {
  CRITICAL,
  ANCHOR_YIN,
  ANCHOR_YANG,
  DEFAULT_DELTA,
  // ★MAINLINE-A 第2步：势阈值（★可调阈值·探针里必须可见）+ 纯函数（供锚与后续 T5 读账用）
  THETA_COVER,
  DECAY_PER_DAY,
  // ★T1 变卦层（乙案）：转正门槛 + 趋势势（**不结清**的累积净势·判据专用·纯函数）
  THETA_PROMOTE,
  // ★F-31（2026-11-25）：公式版本 + 影子对照（只读·只进针·不参与判定）
  FORMULA_VERSION,
  FORMULA_CANDIDATES,
  _candidateForce,
  shadowForces,
  transformForce,
  _accumulatedForce,
  // ★下一批（T5 读账「纯函数半步」）：只读六爻净势读法（★只读·不动 applyDrift）
  readYaoForces,
  YAO_NAMES,
  gameDayOf,
  congenitalLines,
  createEmpty,
  applyDrift,
  rebuild,
  nameFromLines,
  eventsFromYaoHistory
};
