/**
 * decisionScheduleWriter —— 决断「写侧」（★★P2 · **变 → 行** 的那一跳）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 缘起：`MASTER-20260920-DECISION_决断施工总纲.md` **§四 P2**（雷 2026-09-20「你可以继续施工」）
 *
 *   第二组守恒律（`会典/观外珠子系统架构` **§1.5**）：**只有经「爻变」，主观才合法出为行**。
 *   P0 已落**追溯面**（行←变←珠），P1 已落**读侧条件**（事件 ∨ 爻变）。
 *   本批（P2）补**最后一跳**：有了"变" + 有了"怎么改"（P3 由 AI 给） ⇒ **把它写进日程**。
 *
 * ── 三条硬纪律（本文件即其执行体）────────────────────────────────────────
 *   ① ★**无变不许出行**：`yaoChange.triggerBeadId` 缺失 ⇒ **一律拒绝**（不是"默认放行"）；
 *   ② ★**不带账不许改**：写出的每条日程**必带 `originYaoChange`**（来路回指·P0 已声明形状）；
 *   ③ ★**不越作者锁**：目标时辰落在 `creatorLocks` 覆盖范围内 ⇒ **拒绝**（越权律）。
 *
 * ── 分工（雷定·不可混）────────────────────────────────────────────────────
 *   · **会不会改** = 由「变」决定（本文件只接受"已经有变"的调用）；
 *   · **怎么改**   = 由 AI 判定（`decision` 由 P3 产出；本文件**只校验 + 落账**，不生成内容）。
 *
 * ── 单写口（判例㉑）────────────────────────────────────────────────────────
 *   实际写库**只经** `scheduleWritebackService.upsertDecisionSchedule()`（它复用 `_findOrCreateSchedule`）
 *   ⇒ 本文件**不新造第二条写链**。
 *
 * ── 幂等 ──────────────────────────────────────────────────────────────────
 *   `scheduleId = 'dec_' + triggerBeadId`（**一次变 = 一条决断**）⇒ 同一次变重放 ⇒ `updated` 而非新增。
 * ═══════════════════════════════════════════════════════════════════════════
 */

'use strict';

const ScheduleWritebackService = require('./scheduleWritebackService');
const ScheduleService = require('./scheduleService');
const Logger = require('../utils/logger');

/** ★一天 12 个时辰（雷 2026-09-20：「我们一天只有 12 个时辰，反而好处理」） */
const HOURS_PER_DAY = 12;
const SCOPES = ['chen', 'event', 'permanent'];

/**
 * ★★TD-20261106-DECIDE-P7 B（缺陷 `BUG-20261106-DECIDE-HOURS-ALIGN`）：
 *   **可降级**的拒绝码 —— 这些码表示"日程形状不可落档"，但**她说的话仍该发出去**。
 *   ⇒ `applyDecision` 返回 `mode:'message-only-degraded'`（传音照发·日程不落）+ 探针 `决断-降级`。
 *
 *   ★为什么**只有** `hours-empty`：
 *     · `hours-invalid`（给了值但全非法）—— 历史 P3 第十轮②明令"**不许**静默降级为 message-only"
 *       （那会吞掉一个有效诊断信号；本批只加"拒绝"探针可见性）；
 *     · `empty-changes`（有合法 hours 但 changes 空）—— P7 令 C 明令**仍拒**（真阳性）；
 *     · `scope-invalid` / `no-bead` / `no-owner` / `chen-hours-not-one` —— 结构/来路错，不是"形状松一寸"。
 *   ★不得静默：降级必打 `决断-降级 message-only-degraded 原因=<code>`。
 */
const DEGRADABLE_CODES = Object.freeze(['hours-empty']);

/**
 * ★★「再动级别」的**级别序**（唯一一份 —— `会典85 形态①`：同一语义**一处实现**）。
 *   ★**两处闸共用它**：**行级**（§3.6·保护同一条已落的行）与**卦级**（件③·保护当前本卦）。
 *   ★词表**不止 4 值**：生产 `yaoReviewChain` 的 levelMap 另有 年/世/运/会/元 ⇒ 已知级别**全部入序**；
 *     `unknown`/缺级**不入序**（既不高于也不低于）⇒ 处置 = fail-open 放行 + 留痕（存量缺格）。
 */
const REOPEN_LEVEL_ORDER = { chen: 0, day: 1, month: 2, year: 3, era: 4, cycle: 5, epoch: 6, origin: 7 };

/**
 * ★纯校验（**不连库**·供 CLI dry-run 与锚用）
 * @returns {Object} { ok, reason, **code**, scheduleId, hours, scope }
 *
 * ★★2026-09-21 新增 `code`（**机器可读的拒绝原因**·`ok:true` 时为空串）：
 *   ── 为什么需要它 ─────────────────────────────────────────────────────────
 *   `会典 86` §十二-① 挂着一条待裁：**`hours=[]`（"什么都不改"）是否合法**？
 *   该问题**必须实测**才能定（要看 AI 到底会不会、多常会想"什么都不改"）。
 *   而在此之前，"hours 为空"与其它所有非法输出**混在同一个 `ok:false` 桶里** ⇒ **无法计数**。
 *   ⇒ 故加 `code`，使**观测可以按 code 精确过滤**（探针 `决断-空改` 即由它驱动）。
 *   ── 契约（★对外形状**只增不改**）────────────────────────────────────────
 *   · 既有消费方只读 `ok` / `reason` / `scheduleId` / `hours` / `scope` ⇒ **零行为变更**；
 *   · `code` 取值（当前）：`'no-owner'` \| `'no-bead'` \| `'hours-empty'` \| `'hours-invalid'`
 *     \| `'scope-invalid'` \| `'chen-hours-not-one'` \| `'empty-changes'` \| ★`'reopen-level'`；成功 = `''`。
 *   ★**注意**：`hours-empty`（显式给了空数组）与 `hours-invalid`（给了但都不合法）**是两件事**
 *     —— 前者＝AI 主动表达"什么都不改"，后者＝AI 输出坏了。**两者混为一谈**会让那条待裁永远判不清。
 *
 *   ★★2026-09-23（`TD-20260923-MAINLINE-A` 第2步③ · P0-1 补修）**扩表**：
 *     · `'reopen-level'` = **「再动级别」闸**（`会典 86 §3.6`）——既有 `originYaoChange.reopenLevel`
 *       高于新变 `level` ⇒ **硬拒**（元册33 §四-③「何种级别之**方可再动**」＝闸，不是"记一笔"）。
 *     ★它**不在本函数里**产生（本函数是**纯校验·不连库**·拿不到既有条目）：由 `applyDecision` 的
 *       「再动级别」闸产生，`code` 与 `applied:false` 一并回传。**列在此处只为让 code 表完整可查**
 *       （审计按 `code` 过滤时不会漏掉这一桶）。
 */
function previewDecision({ characterId, gameId, yaoChange, decision } = {}) {
  const bad = (code, reason) => ({ ok: false, code, reason, scheduleId: null, hours: [], scope: null });

  if (!gameId || !characterId) return bad('no-owner', '缺 gameId/characterId');
  // ① 无变不许出行（★来路锚字段名以真库口径为准：`beadId`·旧名 `triggerBeadId` 兜底）
  //   ★★2026-10-29（判官层甲·写侧同步·雷裁）：**无珠但有变 ⇒ 放行**（与 `decisionJudge.js:427` 同一律）。
  //   ★复核路（日/月）本就没有珠（`userSave.js:116-117` 自记）⇒ ★不放宽 ⇒ 复核路永远出不了行。
  //   ★scheduleId 无珠时**派生**（`dec_nobead_<level>_<changedYao>` · 同一变 ⇒ 同一键 ⇒ 幂等）。
  const beadId = String(yaoChange?.beadId || yaoChange?.triggerBeadId || '');
  const changedYao = Array.isArray(yaoChange?.changedYao) ? yaoChange.changedYao : [];
  const hasChange = changedYao.length > 0;
  if (!beadId && !hasChange) return bad('no-bead', '★无来路：缺 yaoChange.beadId（第二组守恒律：无变不许出行）');

  // ② hours = 12 时辰集合
  const rawHours = Array.isArray(decision?.hours) ? decision.hours : [];
  let hours = [...new Set(rawHours.map(Number))]
    .filter((h) => Number.isInteger(h) && h >= 0 && h < HOURS_PER_DAY)
    .sort((a, b) => a - b);

  // ★★★②′ **只发传音**（`message-only`）—— 雷 2026-10-08 裁「**可以先只发传音**」（取甲）
  //   —— 形态：`send` 非空，且**不改日程**（hours 空 / changes 无 location 也无 activity）。
  //   ★为什么必须在这里放行：本函数**第一个闸**就要求"必须真的改点什么"（见下面 ③④），
  //     而 `decisionAutoWire._run:133-136` 一旦 `ok:false` 就**直接跳过** ⇒
  //     ★**"她只想说一句话、今天照常作息"就永远发不出去** —— 发传音被绑死在"必须同时改日程"上。
  //   ★**边界（★不许放水）**：仅当 `send` **确实非空**时才走这条路；
  //     `hours:[]` 而无 `send` 仍必须按 `hours-empty` 拒（那是本仓一条待裁 `会典 86 §十二-①`）。
  //   ★**不造日程**：`hours:[]` + `scheduleId:null` ⇒ `applyDecision` 早返回（见该函数 ②′），
  //     珠子由 `messageBeadService.sendMessage`（**唯一写口**）落，本文件**不碰珠子**。
  //   ★★2026-10-08（P3 第十轮 **A2** 抓获**三处放水**）**收紧**：
  //     ① 判据由 `sends.length > 0` 改为 ★**"至少一条有实质内容"** ——
  //        `send:[{}]` / `[{content:''}]` / `[{content:'   '}]` **不再**被判合法
  //        （"她什么都没说"不是意图，是**输出坏了**）；
  //     ② ★**`hours` 有值但全非法 + 有 `send`** ⇒ **不许**静默降级为 `message-only`
  //        （那会**吞掉** `hours-invalid` 这个诊断信号）⇒ 先按 `hours-invalid` 拒；
  //     ③ ~~不让"非法的空 changes"连坐掉她的发言~~ ⇒ ★★**已撤回**（P3 第十一轮第 ⑤ 条实证）：
  //        那个"补救"本身**又吞了两类形状错**（`scope-invalid` / `chen-hours-not-one` 被吞成 `message-only`）。
  //   ★★P3 第十一轮 **第 ⑤ 条**（★我认账）：所谓"有 send 就吞"是个**洞挪一层**的修法 ——
  //     `hours` **形状非法**（不在 0-11）时确实不吞了（见下 ②），但
  //     ★**`scope` 非法** 与 ★**`chen` 却给了多个辰** 仍被这条分支吞成 `message-only`，
  //     且"`hours` 合法却被丢"**没有任何诊断**。
  //   ⇒ **本版把"吞并面"收窄到只剩一种**：`hours` **空且未给 `hours` 键** ⇒ `message-only`（真正"只说话"）。
  //     · `hours` **形状非法**（给了但不在 0-11）⇒ `hours-invalid`（不吞）
  //     · `scope` 非法 ⇒ `scope-invalid`（不吞）
  //     · `chen` 却给多个辰 ⇒ `chen-hours-not-one`（不吞）
  //     · `hours` 合法 + `changes` 空 ⇒ `empty-changes`（★不吞 —— 见 §33.4 取舍说明）
  //   ★**取舍（如实说明）**：`hours` 合法 + `changes` 无内容 + 有 `send` 时，**判 `empty-changes` 拒**，
  //     而不是"静默丢 hours 去发传音" —— 因为后者**会丢掉一个有效意图且不留痕**。
  //     代价：那种形态她的发言发不出去；★但那**在 `_run` 的探针里可见**（判定未通过会被记），
  //     ★比"悄悄丢掉她的日程意图"诚实。
  const sends = Array.isArray(decision?.send) ? decision.send : [];
  // ★判据落到"**有没有实质内容**"上，而不是"数组长不长"
  const meaningfulSends = sends.some((s) => s && typeof s === 'object' && String(s.content || '').trim());
  const rawHoursGiven = Array.isArray(decision?.hours) && decision.hours.length > 0;
  // ★唯一的 `message-only` 入口：**她只说了一句话，且没有给出任何日程形状**
  //   ★★2026-10-08（P3 第十二轮**残留二**）再加一格 `!changesGiven`：
  //     旧判据只看 `hours` 空 ⇒ `{send, hours:[], changes:{activity:'练剑'}}` 会被判 `message-only`
  //     ⇒ ★**有效的 `changes` 被静默丢掉**（且该形态**不再计入 `hours-empty`** ⇒ 待裁观测口径被改）。
  //     ⇒ 现要求 **`hours` 空 **且** `changes` 也无实质内容** 才算"只说话"；
  //       若给了有效 `changes` ⇒ **落到下面的 `hours-empty` 如实报**（不吞她的意图）。
  const changesGiven = !!(decision?.changes && (decision.changes.location || decision.changes.activity));
  if (meaningfulSends && hours.length === 0 && !rawHoursGiven && !changesGiven) {
    return { ok: true, code: 'message-only', reason: '', scheduleId: null, hours: [], scope: null };
  }
  // ★`hours` 给了值但**全非法** ⇒ **如实报 `hours-invalid`**（不许静默换语义）——★含"有 send"的情形
  if (rawHoursGiven && hours.length === 0) {
    return bad('hours-invalid', `hours 非法：须为 0-${HOURS_PER_DAY - 1} 的整数集合（实得 ${JSON.stringify(rawHours)}）`);
  }

  if (!hours.length) {
    // ★★待裁观测点（`会典 86` §十二-①）：**显式空数组** ⇒ 单列 code（详见本函数头注）
    const code = (Array.isArray(decision?.hours) && decision.hours.length === 0) ? 'hours-empty' : 'hours-invalid';
    return bad(code, `hours 非法：须为 0-${HOURS_PER_DAY - 1} 的整数集合（实得 ${JSON.stringify(rawHours)}）`);
  }

  // ③ 范围
  const scope = decision?.scope || 'chen';
  if (!SCOPES.includes(scope)) return bad('scope-invalid', `scope 非法（许 ${SCOPES.join('|')}）`);
  // ★★TD-20261106-DECIDE-P7 A（雷 2026-11-06 22:40「传音找 NPC 聊天是基本体验」·缺陷 BUG-20261106-DECIDE-HOURS-ALIGN）：
  //   `scope='chen'` 却给**多个辰** ⇒ ★**不再硬拒**，**对齐取首辰**继续落档（探针留痕）。
  //   ── 病（真机 22:38 轩辕霓裳）：AI 输出 `hours=[a,b]` + `scope='chen'` ⇒ `chen-hours-not-one` 硬拒
  //     ⇒ 她**完全沉默**（无回话、无日程）——"只因为形状错了两个数"。
  //   ── 判据：`chen` 语义 = "就这一辰"；多给辰时**首辰**是她的本意（`hours` 已去重+升序）⇒ 取 `hours[0]`；
  //     ★**不吞诊断**：`决断-修复 原因=chen多辰 原=<...> 取=<first>` 探针必留痕（真阳性仍可计数）。
  //   ── 剩余真阳性（`hours` 空/非法、`scope` 非法、`changes` 空）**语义不动**（令 C）。
  if (scope === 'chen' && hours.length !== 1) {
    if (hours.length > 1) {
      const picked = hours[0];
      try {
        const { probe } = require('../utils/probeLogger');
        if (typeof probe === 'function') {
          probe('决断-修复', `原因=chen多辰 原=${hours.join(',')} 取=${picked}`);
        }
      } catch (_) { /* 埋点不许成为故障源 */ }
      hours = [picked];                                  // ★对齐：只落首辰（不拒·继续走下面的落档）
    } else {
      return bad('chen-hours-not-one', `scope='chen' ⇒ hours 必须恰好 1 个（实得 ${hours.length}）`);
    }
  }

  // ④ 内容（怎么改由 AI 给·但必须给）
  const ch = decision?.changes || {};
  if (!ch.location && !ch.activity) return bad('empty-changes', 'changes 至少要有 location 或 activity');

  // ★scheduleId：有珠 ⇒ `dec_<beadId>`（一次变 = 一条决断）；无珠 ⇒ 派生键（同一变 ⇒ 同一键 ⇒ 幂等）
  const scheduleId = beadId
    ? `dec_${beadId}`
    : `dec_nobead_${yaoChange?.level || 'unknown'}_${changedYao.join('_') || 'empty'}`;
  return { ok: true, code: '', reason: '', scheduleId, hours, scope };
}

/**
 * ★★TD-20261106-ACTION-DOMAIN-P4 §一 A-1/A-2：本决断是否带**合法行动意图**（"位置归行动域"的**唯一判据**）
 *
 *   判据 = **P2 归一后的那一个形状**：`action.kind='seek'` 且 `action.target={type:'character', id:'player'}`
 *   （`decisionJudge.parseDecision` 已把非法 `action` 归一为 `null` ⇒ 这里只是**再兜一层**，
 *    因为 `applyDecision` 是**写口**：复核路/测试/其它调用方不必然过 `parseDecision`）。
 *   ★**这不是"第二套归一"**：本函数**不改写** `action`、不产出新契约 —— 只回答"有/没有"，
 *     产物仍是 P2 那一份（形状定义在 `decisionJudge.normalizeAction`）。
 *   ★用途（本批两处，同一布尔）：
 *     · A-1：`overrideEntryBase` **不写 `location`**（位置交给行动域按辰结算）
 *     · A-2：**跳过 `applyDecisionDisplacement`**（不写即时位移）
 * @param {Object} decision - AI 决断（`decision.action` 可为 null/缺省）
 * @returns {Boolean}
 */
function hasActionIntent(decision) {
  const act = (decision && typeof decision === 'object') ? decision.action : null;
  if (!act || typeof act !== 'object') return false;
  const kind = String(act.kind || '');
  const type = String((act.target && act.target.type) || '');
  const id = String((act.target && act.target.id) || '');
  return kind === 'seek' && type === 'character' && id === 'player';
}

/** 行动意图的探针字面（只有这一种形状合法 ⇒ 字面可钉，见 `hasActionIntent`） */
const ACTION_INTENT_LABEL = 'seek/character:player';

/**
 * ★★S7B R6（`TD-20261124-NPCTRAVEL-S7B` · **覆盖漏洞**）：**撤回判定必须在所有早返回之前**
 *
 *   病：撤回调用原先在 `applyDecision` 尾部（`if (!chLocation && gt)`），而它前面有三处早返回
 *   （`message-only` / 降级 `message-only-degraded` / 预览被拒）⇒ "她只发传音说'我不过去了'"这类决断
 *   **根本走不到撤回**（暗卫 F20）。撤回必须由"这次决断**没有给新位置**"驱动，与决断最终是否落档无关。
 *   · 判据（唯一）：本次决断**没有给新位置**（`changes.location` 空）—— 与"空 location = 不改位置"同一口径；
 *   · 非阻塞 + 必留痕：失败不许影响决断主链（与决断链其余环节同纪律），探针 `位移-撤回-R6` 成败都记；
 *   · 真落与否由 `characterPositionAuthority.maybeRevokeInFlightDisplacement` 自判
 *     （来源 / 到达门 / 同目标）——本函数**不做第二套判定**。
 * @returns {Promise<Object|null>} `maybeRevokeInFlightDisplacement` 的返回（失败 ⇒ null）
 */
async function _revokeIfNoNewLocation({ saveId, characterId, gameId, gameTime, beadId, scheduleId, pathCode = '' }) {
  try {
    const PositionAuthority = require('./characterPositionAuthority');
    const rev = await PositionAuthority.maybeRevokeInFlightDisplacement({
      saveId, characterId, gameId, gameTime, newLocation: '', beadId, scheduleId
    });
    try {
      require('../utils/probeLogger').probe('位移-撤回-R6',
        `路径=${pathCode || '落档'} 角色=${characterId || '-'} 结果=${rev && rev.revoked ? '已撤回' : (rev && rev.reason) || '未撤'}`);
    } catch (_) { /* 埋点静默 */ }
    return rev || null;
  } catch (e) {
    // ★非阻塞：撤回失败不许影响（可能已落档的）日程 —— 但**必须留痕**（不许静默）
    Logger.warn(`[DecisionWriter] 位移撤回失败（非阻塞）: ${e.message}`);
    try {
      require('../utils/probeLogger').probe('位移-撤回-R6',
        `路径=${pathCode || '落档'} 角色=${characterId || '-'} 结果=失败(${String((e && e.message) || e).slice(0, 60)})`);
    } catch (_) { /* 埋点静默 */ }
    return null;
  }
}

/**
 * ★★写侧入口（**变 → 行**）
 * @param {Object} p
 * @param {String} p.gameId · p.saveId · p.characterId · [p.characterName]
 * @param {Object} p.yaoChange - 「这次变」`{ triggerBeadId, changedYao, at }`（★必需）
 * @param {Object} p.decision  - 「怎么改」`{ hours:[], changes:{location,activity,...}, scope, reason }`（P3 产出）
 * @param {Object} [p.creatorLockDate] - 作者锁比对日期（`YYYY-MM-DD`·可选；给了才查锁）
 * @returns {Promise<Object>} { applied, mode, scheduleId, hours, reason }
 */
async function applyDecision({ gameId, saveId, characterId, characterName, yaoChange, decision, creatorLockDate } = {}) {
  // ★经 `api.` 晚绑定调用（便于反事实变异：把"无变拒绝"短路 ⇒ 锚必红·判例④）
  const pre = api.previewDecision({ gameId, characterId, yaoChange, decision });

  // ═══════════════════════════════════════════════════════════════════════════
  // ★★S7B R6（`TD-20261124-NPCTRAVEL-S7B`）：**位移撤回判定前移到所有早返回之前**
  //   原位置在函数尾部（`if (!chLocation && gt)`），而 `message-only` / 降级 / 被拒 三类决断
  //   在它之前就 return 了 ⇒ "她只发传音说她不过来了"永远撤不回（暗卫 F20）。
  //   ★位置语义：本节**只在"这次决断没有给新位置"时问一次**；"她这次到底改没改主意"由
  //     `maybeRevokeInFlightDisplacement` 按 source/到达门/同目标自判 —— 本节不复制那套判定。
  //   ★下面三样（`gt` / `chenKey` / `beadId`）原本在函数中段才取；前移后**仍只读一次档**（无新增 IO）。
  // ═══════════════════════════════════════════════════════════════════════════
  const beadId = String(yaoChange?.beadId || yaoChange?.triggerBeadId || '');
  let gt = null;
  try {
    const { UserSave } = require('../models');
    const s = await UserSave.findById(saveId).select('data.worldState.gameTime').lean();
    gt = s?.data?.worldState?.gameTime || null;
  } catch (_) { /* 取不到 ⇒ 留空（读侧见 chenKey 空则不做 chen 闸·宁可不误伤；位移/撤回则不写） */ }
  let chenKey = String(yaoChange.chenKey || '');
  if (!chenKey && gt) chenKey = `${gt.year}-${gt.month}-${gt.day}-${gt.hour}`;
  {
    // 判据①：本次决断**没有给新位置**（`changes.location` 空；有 `action` 也算"没给新位置"——
    //   位置归行动域，她改为自己走过来时旧的在途位移同样该撤）。
    const hasNewLocation = !!String((decision && decision.changes && decision.changes.location) || '');
    // 判据③（S7B P3 返工③）：**这次她选了"自己走过来"（有 action）⇒ 不撤**。
    //   位置归行动域（P4 既定），撤旧位移会让她"先瞬移回日程再出发"，与行动域打架；
    //   ★"行动域 vs 在途位移 谁权威"是**待定音**（P3 未证②）,本批取保守：不撤、只留针。
    const hasActionIntent = !!(decision && decision.action && typeof decision.action === 'object');
    if (hasActionIntent) {
      try { require('../utils/probeLogger').probe('位移-撤回-R6', `跳过（有 action·位置归行动域）角色=${characterId || '-'} 依据珠=${beadId || '-'}`); } catch (_) { /* 埋点静默 */ }
    }
    // 判据②：这次决断**值不值得当作"她的意思"** —— ★P3 返工③：**只看"落档成功"**（`pre.ok`），
    //   不再"被拒也撤"。硬拒（作者锁/reopen-level）是**上位规则**，系统没资格替它改位置。
    const revocable = pre.ok && !hasNewLocation && !hasActionIntent;
    if (revocable) {
      await _revokeIfNoNewLocation({
        saveId, characterId, gameId, gameTime: gt, beadId,
        scheduleId: pre.scheduleId || '',
        pathCode: pre.code || '落档'
      });
    }
  }

  if (!pre.ok) {
    // ★`code` 一并回传（机器可读拒绝原因·见 `previewDecision` 头注）；★并打**专属探针**
    //   —— `hours-empty`（AI 主动表达"什么都不改"）是本仓一条**待裁**（`会典 86` §十二-①），
    //   需要能**单独计数**才能回答；埋点失败静默（不许成为故障源）。
    if (pre.code === 'hours-empty') {
      try {
        const { probe } = require('../utils/probeLogger');
        if (typeof probe === 'function') {
          probe('决断-空改', `角色=${characterName || characterId || '-'} 依据珠=${String(yaoChange?.beadId || yaoChange?.triggerBeadId || '-')} `
            + `范围=${decision?.scope || 'chen'} 内容=${decision?.changes?.location || '-'}/${decision?.changes?.activity || '-'} `
            + `判定=被判非法（候裁：hours=[] 是否合法·会典86 §十二-①）`);
        }
      } catch (_) { /* 埋点不许成为故障源 */ }
    }
    // ★★TD-20261106-DECIDE-P7 B：**兜底降级**（令 §B）
    //   对齐后仍不可落档（`hours` 空等可降级类）且**她确实有话要说** ⇒ 不让她沉默：
    //   `mode='message-only-degraded'`（**传音照发·日程不落**）+ `决断-降级` 探针；★不得静默吞。
    //   ★为什么由 `decisionAutoWire` 发传音而本文件只回 mode：写口唯一（本文件不是珠子写口），
    //     `decisionAutoWire._run` 本就按 `judgeRes.decision.send` 发（与 `applied` 无关）⇒ **零改动**即可生效；
    //     本处只负责"**如实报 mode + 留痕**"，让降级从"看起来像普通拒绝"变成可观测的一类。
    const hasSendPayload = Array.isArray(decision?.send)
      && decision.send.some((s) => s && typeof s === 'object' && String(s.content || '').trim());
    if (DEGRADABLE_CODES.includes(pre.code) && hasSendPayload) {
      try {
        const { probe } = require('../utils/probeLogger');
        if (typeof probe === 'function') {
          probe('决断-降级', `message-only-degraded 原因=${pre.code}`);
        }
      } catch (_) { /* 埋点不许成为故障源 */ }
      Logger.warn(`[DecisionWriter] 降级 message-only-degraded（传音照发·日程不落）：${pre.reason}（code=${pre.code} 角色=${characterId || '-'}）`);
      return {
        applied: false, mode: 'message-only-degraded', scheduleId: pre.scheduleId, hours: [],
        reason: `★降级：日程不可落档（${pre.code}）⇒ 只发传音`, code: pre.code || '',
        // ★把要发的话原样回传（与 `message-only` 同形·供调用方执行；本函数不发送）
        send: Array.isArray(decision?.send) ? decision.send : []
      };
    }
    // ★★TD-20261106-DECIDE-P7 C：**真阳性仍拒**（`scope-invalid`/`empty-changes` 等语义不动）——
    //   只补"可见性"：每次拒绝都留一针 `决断-拒绝 原因=<code>`（此前只有 `hours-empty` 有专属针）。
    try {
      const { probe } = require('../utils/probeLogger');
      if (typeof probe === 'function') {
        probe('决断-拒绝', `原因=${pre.code || '-'} 角色=${characterName || characterId || '-'}`);
      }
    } catch (_) { /* 埋点不许成为故障源 */ }
    Logger.warn(`[DecisionWriter] 拒绝写入：${pre.reason}（code=${pre.code || '-'} 角色=${characterId || '-'}）`);
    return { applied: false, mode: 'none', scheduleId: null, hours: [], reason: pre.reason, code: pre.code || '' };
  }

  // ★★②′ **只发传音**（`message-only`）⇒ **不写日程、直接回传**（雷 2026-10-08 裁甲）
  //   ★为什么必须早返回：本函数下面会构造 `overrideEntry` 并写 `specialSchedules` ——
  //     而"只发传音"**没有任何日程意图**（`hours:[]`）⇒ 若继续走，会落一条**空日程**（凭空造数据）。
  //   ★所以这里回 `{ applied:false, mode:'message-only' }`：
  //     `applied:false` 是**如实的**（**没有日程被写**）；珠子由调用方（`decisionAutoWire`）
  //     经 `messageBeadService.sendMessage` 落 —— ★**写口唯一**，本文件不碰珠子。
  if (pre.code === 'message-only') {
    return {
      applied: false, mode: 'message-only', scheduleId: null, hours: [],
      reason: '★只发传音（未改日程）', code: 'message-only',
      // ★把要发的话**原样回传**，供调用方执行（本函数不执行发送 —— 它不是珠子的写口）
      send: Array.isArray(decision?.send) ? decision.send : []
    };
  }

  // ③ 不越作者锁：★必须看**层合并后**的锁（全局档的锁 + 档级档的锁）
  //   —— 裸查档级档会看不见全局锁 ⇒ 越权（本批 W7 锚抓到的真 bug）
  if (creatorLockDate) {
    const locks = await ScheduleService.loadCreatorLocks({ characterId, gameId, saveId });
    const hit = locks.find(l => l?.date === creatorLockDate
      && (l.hours || []).some(h => pre.hours.includes(Number(h))));
    if (hit) {
      const reason = `与作者锁冲突（date=${hit.date} hours=${(hit.hours || []).join(',')} 原因=${hit.reason || '-'}）`;
      Logger.warn(`[DecisionWriter] 拒绝写入：${reason}（code=creator-lock 角色=${characterId}）`);
      return { applied: false, mode: 'none', scheduleId: pre.scheduleId, hours: pre.hours, reason, code: 'creator-lock' };
    }
  }

  const ch = decision.changes || {};
  // ★★TD-20261106-ACTION-DOMAIN-P4 §一 A-1/A-2：**位置归行动域**（本决断带合法 `action` 意图）
  //   · 无 action 的决断 ⇒ `actionIntent=false` ⇒ 下面两处**逐字走旧路**（A3 对拍锚盯着）；
  //   · 有 action 的决断 ⇒ ①覆写**不写 `location`** ②**跳过即时位移**（她按辰走过来，不再"瞬移抢跑"）。
  //   ★为什么只是"不写"而不是"改写"：位置由行动域 `settleAndPersist → metadata.arrivedSceneId` 结算，
  //     读口（P3 `resolveNpcFromScene` / 舞台合并）在 `arrived/present` 后自然答"她在目标场景"。
  const actionIntent = hasActionIntent(decision);
  // ★写侧：AI 给的是**展示名** ⇒ 落盘前反查为 `sceneId`（归一实现见 `utils/sceneLocationNormalizer`·只此一份）；
  //   查不到 ⇒ 原样保留（归一器内出声）。
  const chLocation = ch.location
    ? (await require('../utils/sceneLocationNormalizer').normalize({ gameId, characterId, location: ch.location, where: 'decisionScheduleWriter' })).sceneId
    : ch.location;
  // ★★"空 location = 不改位置"（雷 2026-09-21 定音·写侧配对）：
  //   `location` 为空 ⇒ **该辰位置回落底稿**（读侧 `querySchedule` 的 special 分支负责回落）。
  //   ⇒ 故这里**不写 `location` 键**（写空串等于"把位置置空"⇒ 她会没有位置）。
  //   ★留痕：这是本批（P3a 首跑发现 Run 1 `location:""`）定下的语义，注释与文档同步。
  const overrideEntryBase = {
    activity: ch.activity || '',
    interactable: ch.interactable === undefined ? true : ch.interactable,
    dialogueContext: ch.dialogueContext || (decision.reason || '')
  };
  // ★P4 A-1：带 action 意图 ⇒ **不写 `location`**（位置归行动域；其余三键照写）
  if (chLocation && !actionIntent) overrideEntryBase.location = chLocation;   // ★仅在非空时才写（写的是归一后的 sceneId）
  const override = new Map(pre.hours.map(h => [String(h), { ...overrideEntryBase }]));
  // ★T1 变卦层：**本卦层**的覆写表 —— 与"行"**同内容**，但**不同本体论载体**：
  //   · `specialSchedules` 那条 = **之卦**（临时的用·来路账·有 `condition` 与 `scope` 时限）；
  //   · `currentHexagram`    = **本卦**（转正后的体·**无条件生效**·只受回归闸）。
  //   ⇒ ★不是"同语义两处实现"（会典85 形态①）：读侧**判定入口只有两个、各判各的层**，
  //     且两者**同生同灭**（转正写两处 / 回归撤两处·`regressCurrentHexagram`）⇒ 不会漂移。
  const hexOverride = new Map(pre.hours.map(h => [String(h), { ...overrideEntryBase }]));

  // ★`beadId` / `gt` / `chenKey` 已前移到入口（R6 撤回判定要先用；**同一次读档**，无新增 IO）
  //   ★`scope='chen'` 的判据 = **决策时的游戏时辰键**（`年-月-日-辰`）。
  //   ★为什么必须记：`yaoHistory[].timestamp` 是**现实时间**，推不出"变在哪一辰"；
  //     不记 ⇒ `chen` 决断只能永久生效 ⇒ 违"不许永久的临时"（元册 30 §六-③）。
  //   ★来源：调用方可直接给 `yaoChange.chenKey`；否则从存档 `worldState.gameTime` 现取。

  // ═══════════════════════════════════════════════════════════════════════════
  // ★★再动级别闸（2026-09-23 · `TD-20260923-MAINLINE-A` 第2步③ · 契约见 `会典 86 §3.6`）
  //
  //   问：**一条已落的「行」，还能不能再被"更小的变"改写？**
  //   （元册33 §四-③「根本覆写须明载"何种级别可再动它"」+ 铁律②「单次爻变 ≠ 变卦」）
  //
  //   ★判据 = **新变 `level`** 与**既有条目 `originYaoChange.reopenLevel`** **比序**：
  //     新变**同级或更高级** ⇒ 放行；**更低级** ⇒ ★**硬拒**（`applied:false` / `code='reopen-level'` / **不落库**）。
  //   ★级别序（P0 裁定 2）：`chen < day < month < year`；★**词表不止 4 值** —— 生产另有
  //     `era/cycle/epoch/origin`（`yaoReviewChain:513` 的 levelMap 含 年/世/运/会/元）⇒ 全部纳入序。
  //   ★**未知 / 缺失 ⇒ fail-open（不设闸）+ 留痕**（P0 裁定 2）：理由 = **门槛只对新账生效**
  //     （与"存量 `forceCursor` 一次性结清"同精神）——`unknown` 是**存量缺格**（`recordYaoChange:283`
  //     的缺省），不是"她的一次更小的变" ⇒ 拿缺格去拦新账与那条精神相反。
  //   ★★**冲突行为 = 硬拒**（★**P0-1 补修 · P3 反核重新裁定 · 2026-09-23**）：
  //     **不做 (c)「覆盖但记」**。依据 = `元册33 §四-③` 逐字「根本覆写须明载**何种级别之爻变方可再动它**」
  //     ——「**方可再动**」本义就是**闸**，不是"记一笔"。
  //     ★红线 1 的正确读法：**不许结构替她放宽** ⇒ **不是**"为了让她落库而放行"
  //       （那才是"她的判断被结构让路"）；**结构性拒绝 = 守红线 1**（她的判断没有被改写，只是**未生效**）。
  //     ★**被拒 = 不落库**（没有任何条目被创建/改写）；证据面 = 探针 `决断-再动级别`/`决断-再动级别-硬拒`
  //       + `Logger.info` 一行专属审计（"谁的哪一级决断被哪一级挡下"）。
  //   ★★**闸不许放进 `scheduleWritebackService`**：其签名无 `level` ⇒ 放进去 = 扩签名 + 让**写口做判定**（判例㉑）。
  // ═══════════════════════════════════════════════════════════════════════════
  const newLevel = String(yaoChange.level || '');
  let gateVerdict = '首条';
  let existingReopen = '';
  // ★★P0-2 补修（2026-09-23 · P3 反核裁定）：**保护键 `reopenLevel` 不许被 fail-open 抹掉**。
  //   ── 病：`originYaoChange` 是**整块覆写**（`scheduleWritebackService:73`），而缺级/unknown 时
  //      §2.1 规定"该键不许写" ⇒ ★上一版的 `reopenLevel` **被抹** ⇒ 保护**反复失效**
  //      （一次 fail-open 之后，任何更小的变都能再动它）。
  //   ── 修：把 `originYaoChange` 的键**分两类**——
  //      · **来路键**（`beadId`/`at`/`chenKey`/`changedYao`/`scope`）⇒ **整块覆写**（现状对·不动）
  //      · ★**保护键 `reopenLevel`** ⇒ 新变级别**不可比**时**保留既有值**（不许被抹）
  //      · `forceStrength` ⇒ **每次刷新**（它是"当时的势快照"·抹旧取新＝对）
  //   ★**不新增读档**：既有值就在闸那一步已经 `findOne` 读到的那条上（`existingReopen`）。
  let reopenLevelToWrite = '';   // '' ⇒ 不写该键
  let existingHex = null;        // ★件③：当前本卦（卦级闸要读它的 `reopenLevel`）
  try {
    const { CharacterSchedule } = require('../models');
    const doc = await CharacterSchedule
      .findOne({ characterId: String(characterId), gameId, saveId })
      // ★★T1-件③（2026-09-24）：**同一次读档**顺带取「当前本卦」（`currentHexagram`）——
      //   卦级闸要读它的 `reopenLevel`；★**不新增读档**（与 P0-2「保护键保留」同一手法）。
      .select('specialSchedules currentHexagram').lean();
    existingHex = doc?.currentHexagram || null;
    const prev = (doc?.specialSchedules || []).find(s => s.scheduleId === pre.scheduleId);
    if (prev) {
      existingReopen = String(prev.originYaoChange?.reopenLevel || '');
      const ni = api.REOPEN_LEVEL_ORDER[newLevel];
      const oi = api.REOPEN_LEVEL_ORDER[existingReopen];
      if (ni === undefined || oi === undefined) {
        // ★任一侧未知/缺失 ⇒ **fail-open**（放行）+ 留痕（`unknown` 不入序·既不高于也不低于）
        gateVerdict = '未知放行';
        // ★★保护键保留（P0-2）：既有值非空 ⇒ 原样带过去（新键缺席 ⇒ 整块覆写会把它抹掉）
        if (existingReopen) reopenLevelToWrite = existingReopen;
      } else if (ni < oi) {
        gateVerdict = '更低';
      } else {
        gateVerdict = '同级或更高';
        reopenLevelToWrite = newLevel;          // ★可比且放行 ⇒ 写新级别（同级或更高）
      }
    } else {
      // ★首条：无既有条目可保护 ⇒ 有级别就写（★缺级时 `reopenLevelToWrite` 留空 = 不写该键）
      reopenLevelToWrite = api.REOPEN_LEVEL_ORDER[newLevel] === undefined ? '' : newLevel;
    }
    // ★探针：**四种结论都要留一行**（含"未知放行"与"首条"）——
    //   否则"没拦"与"闸根本没跑"在日志里**不可分辨**。
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') {
      probe('决断-再动级别', `角色=${characterName || characterId} 依据珠=${beadId} `
        + `既有级别=${existingReopen || '-'} 新变级别=${newLevel || '-'} 结论=${gateVerdict}`
        + `${gateVerdict === '未知放行' && reopenLevelToWrite ? ` 保护键保留=${reopenLevelToWrite}` : ''}`);
    }
  } catch (e) {
    // ★读不到既有条目 ⇒ **fail-open**（放行）+ 留痕（闸故障不许拦住她的判断·红线 1）
    gateVerdict = '未知放行';
    Logger.warn(`[DecisionWriter] 再动级别闸读取失败（fail-open·放行）: ${e.message}`);
    // ★★2026-09-23（**P0 裁定回退** · 件⑤-①）：**本支只能"以本次级别作底线"，救不回上一版**。
    //   ── ★**原裁定前提被实测证伪**：原写「不写该键 ⇒ **不动**上一版 `reopenLevel`」——**为假**。
    //      `scheduleWritebackService:73` 是 `cur.originYaoChange = <新对象>` ＝ **整块覆写**
    //      ⇒ ★**"不写该键" ≠ "不动该键"**，而是**该键在库里消失**（实测：缺 `reopenLevel` 的
    //        二次写入 ⇒ 回读 `undefined`）。
    //   ── ⇒ 读档失败这一支**拿不到既有值**（"拿不到"正是读档失败的定义）⇒ 一行代码**不可能**保住上一版。
    //      两个可选项的**保护强度**（闸规则＝同级或更高放行 ⇒ 挡力 = 能挡下多少**比它低**的级别）：
    //        · `stored = newLevel` ⇒ 挡下所有 `< newLevel` 的变；
    //        · `stored = 缺键`     ⇒ **挡力 0**（缺键/`unknown` ⇒ fail-open ⇒ 什么都不挡）。
    //      ⇒ `newLevel` **不弱于** `''`：`newLevel = 'chen'`（序中最低）时**两者挡力都是 0**
    //        （同级放行 ⇒ `chen` 本就挡不住任何已知级别）；`newLevel ≥ 'day'` 时 `newLevel` **更强**。
    //      ⇒ ★**取 `newLevel`**（P0 裁定：两个里取**不弱**的那一个）。
    //        ★**不许**再说"`''` 严格弱于 `newLevel`"（P3 反核 **P1-1** 指出：`chen` 时两者等价）。
    //   ── ★**底线口径**：只认**序中已知级别**（`REOPEN_LEVEL_ORDER`）—— 缺级/`unknown` 是**存量缺格**，
    //      不是"她的一次更小的变"（`会典86 §十二-⑨`）⇒ 那时**不写该键**（不用 `'unknown'` 冒充级别）。
    //   ── ★★**两条真解（本批不实现 · 已登记候裁）**：
    //      (a) **根治法**：写口 `scheduleWritebackService:73` 改「**合并**」⇒ 缺键即保留上一版
    //          （★但 `forceStrength` 是"每次刷新"语义 ⇒ 合并后须**显式删/覆盖**该键；
    //           并须同步 `会典86 §2.1/§3.6`）——动写口语义 ⇒ 下一批；
    //      (b) **治标**：本支**重试一次**读档（多 1 次 IO·且与并发写同窗口）。
    reopenLevelToWrite = api.REOPEN_LEVEL_ORDER[newLevel] === undefined ? '' : newLevel;
    try {
      const { probe } = require('../utils/probeLogger');
      if (typeof probe === 'function') {
        probe('决断-再动级别', `角色=${characterName || characterId} 依据珠=${beadId} `
          + `既有级别=? 新变级别=${newLevel || '-'} 结论=未知放行 因=读档失败:${e.message}`);
      }
    } catch (_) { /* 埋点静默 */ }
  }
  // ★★P0-1 补修（P3 反核 · 重新裁定）：**硬拒**——不做 (c)「覆盖但记」。
  //   依据：`元册33 §四-③` 逐字「根本覆写须明载**何种级别之爻变方可再动它**」——
  //   「**方可再动**」本义就是**闸**，不是"记一笔"。★红线 1 的正确读法：**不许结构替她放宽**，
  //   所以**不是**"为了让她落库而放行"（那才是她的判断被结构让路）⇒ 结构性拒绝是**守**红线 1。
  if (gateVerdict === '更低') {
    const reason = `再动级别不足：既有 reopenLevel=${existingReopen} > 新变 level=${newLevel}`
      + `（元册33 §四-③「何种级别方可再动」·会典86 §3.6·硬拒）`;
    // ★★P0-1③「拒绝可查」：warn（给人看）+ **Logger.info 一行专属审计**（给审计面看）
    //   —— 被拒后她的判断**不落库** ⇒ 唯一的证据面必须写清"谁、哪一级、被哪一级挡下、依据珠是哪颗"。
    // ★★P3 反核补修（2026-09-24 · 件③ 反核 拦路②）：**本支是提前 return** ⇒ 后面的**卦级闸根本不会跑**
    //   ⇒ 若不写明，审计里会出现"这次为什么没有 `变卦-卦级闸` 那一行？"的**不可分辨**问题 ——
    //   而这正是本批援引的立法理由（「没拦」与「闸没跑」必须可分辨·§3.6 教训原文）失效的那一格。
    //   ⇒ 故在本行的三面留痕里都**显式写明"卦级闸未参与（行级先拒）"**。
    const gateNote = '卦级闸未参与（行级先拒·本支提前返回）';
    Logger.warn(`[DecisionWriter] 拒绝写入：${reason}（code=reopen-level 角色=${characterId || '-'} · ${gateNote}）`);
    Logger.info(`[DecisionWriter] 再动级别=硬拒 角色=${characterName || characterId}(${characterId || '-'}) `
      + `存档=${saveId || '-'} 既有级别=${existingReopen} 新变级别=${newLevel} 依据珠=${beadId} `
      + `目标=${pre.scheduleId} 时辰=${(pre.hours || []).join(',')} 范围=${pre.scope} ⇒ 不落库（她的判断未生效·候更高一级之变）`
      + ` · ${gateNote}`);
    try {
      const { probe } = require('../utils/probeLogger');
      if (typeof probe === 'function') probe('决断-再动级别-硬拒', `角色=${characterName || characterId} 依据珠=${beadId} 既有级别=${existingReopen} 新变级别=${newLevel} 结论=不落库 · ${gateNote}`);
    } catch (_) { /* 埋点静默 */ }
    return { applied: false, mode: 'none', scheduleId: pre.scheduleId, hours: pre.hours, reason, code: 'reopen-level' };
  }

  const schedule = {
    scheduleId: pre.scheduleId,
    name: decision.name || '决断',
    // ★条件用正名 `beadId`（与 yaoHistory 同键名·读侧两者都认）
    condition: { yaoChange: { beadId } },
    override,
    priority: decision.priority === undefined ? 90 : decision.priority,
    // ② 不带账不许改：来路回指（P0 形状·正名 `beadId`）
    originYaoChange: {
      beadId,
      changedYao: Array.isArray(yaoChange.changedYao) ? yaoChange.changedYao.map(Number) : [],
      at: yaoChange.at ? new Date(yaoChange.at) : new Date(),
      chenKey,                                              // ★scope='chen' 的唯一判据
      scope: pre.scope,
      // ★★MAINLINE-A 第1步（T9 契约先行 · P1 锁位 §C 写入点）：归因链补两件——
      //   · `forceStrength` = 决断时刻该爻累积净势快照（★留痕非权威·红线 4：势一律由
      //     `houtianStateEngine._accumulatedForce` 现算，本键只是"当时看到多少"）；
      //   · `reopenLevel` = 「何种级别之爻变方可再动它」＝**这次变自己的 `level`**（★取同级·P0 裁定 4；
      //     复用既有 level 词表 chen|day|month|year|era|cycle|epoch|origin·**不新造**）。
      //   ★**缺失则不写**（锁位 F7 旧账缺格）——**不许**写 `0`/`''` 冒充"当时势为零/级别为空"。
      // ★★2026-09-23 第2步②：**两键一并改从结构侧 `yaoChange` 取**（★不再从 `decision` 取）——
      //   旧写法取自 AI 输出，而 `decisionJudge.parseDecision` 的白名单**当时只构造四键**
      //   ⇒ **生产恒缺**（两个生产者为 0 ⇒ 闸静默失效）。★`yaoChange` 由 `decisionAutoWire` 补齐。
      //   ★2026-11-06（P2 令）：白名单已扩为**六键（+`action`）**，但仍**不含** `level/forceStrength`
      //     ——这两键仍从结构侧取（本句所指缺口对它们依然成立）。
      // ★★P0-2 补修（P3 反核裁定）：`reopenLevel` **不再直接读 `yaoChange.level`**，改用
      //   **保护键保留**算出的 `reopenLevelToWrite`（缺级/unknown ⇒ 保留既有值·不许被整块覆写抹掉）；
      //   `forceStrength` **每次刷新**（旧快照本就不该留）。
      ...(typeof yaoChange.forceStrength === 'number' && Number.isFinite(yaoChange.forceStrength)
        ? { forceStrength: yaoChange.forceStrength } : {}),
      ...(reopenLevelToWrite ? { reopenLevel: String(reopenLevelToWrite) } : {})
    }
  };

  const { mode } = await ScheduleWritebackService.upsertDecisionSchedule({
    gameId, saveId, characterId, characterName, schedule
  });

  // ★★TD-WALKTO 甲案（2026-09-22 雷定音「我认同你的甲方案」）：**她的决断落成"位移"**（会典 88 §六 G-1）
  //   判得出来却走不过来 —— 旧状只写 `specialSchedules`（L3），她"在"那儿却**不"住"**在那儿。
  //   · 触发条件：★`changes.location` **非空**（"空 location = 不改位置"雷 2026-09-21 定音 ⇒ 本支天然不触发）
  //   · **到达门**：取她给的**最早** `hours` 推"她几时到"（已过则算下一轮·一天 12 辰）
  //     ⇒ `scope='chen'`（hours = 当前辰）时 delta=0 ⇒ **立即到位**（与旧行为等价）
  //   · 写口 = `characterPositionAuthority.applyDecisionDisplacement`（**唯一写口**·判例㉑；本处不手写 `$set`）
  //   · **非阻塞**：写失败不许影响日程已落档这件事（与决断链其余环节同纪律）；降级一律留痕
  // ★★TD-20261106-ACTION-DOMAIN-P4 §一 A-2：**带 `action` 意图 ⇒ 跳过即时位移**
  //   ── 病（P3 真机实测 N1）：判官给了 `action`（"我来寻你"），旧链**同时**写"即时位移" ⇒
  //      她**当场瞬移到玩家场景** ⇒ 同场景闸随即把她的回话拒掉（"说了要来找你，却先瞬移过来，然后不能说话"）。
  //   ── 修：位置归行动域（按 `arriveChen` 结算）⇒ 本辰她仍在原场景 ⇒ **回话发得出去**，到辰再走过来。
  //   ── 无 action 的决断：**逐字照旧**（下面三支一行未改；A3 对拍锚盯着）。
  // ★★S7 件②（位移撤回·雷 2026-11-24 21:46「位移撤回确实是必做」）：
  //   **★S7B 起本判定已前移到函数入口**（`_revokeIfNoNewLocation` · 见 §"位移撤回判定前移"）——
  //   因为 `message-only`/降级/被拒 三类决断在这里之前就 return 了，撤回永远够不到（R6）。
  //   ★本处不再重复判定（同一语义**只一处实现**·会典 85 形态①）；有新位置 ⇒ 后写覆盖先写（本来就对）。

  if (chLocation && Array.isArray(pre.hours) && pre.hours.length) {
    if (actionIntent) {
      // ★令 A-2 探针逐字：未写位移必须可见（否则"没瞬移"无法证实）
      try {
        require('../utils/probeLogger').probe('位移-决断',
          `跳过（有 action·位置归行动域）角色=${characterId || '-'} 行动=${ACTION_INTENT_LABEL}`);
      } catch (_) { /* 埋点静默 */ }
    } else if (!gt) {
      // ★降级**留痕**（本项目既定纪律）：她想走来，但存档取不到游戏时辰 ⇒ **无法定到达门** ⇒ 不写位移
      Logger.warn(`[DecisionWriter] 决断带 location 但取不到 gameTime ⇒ 未写位移（角色=${characterId || '-'} 目标=${chLocation}）`);
      try { require('../utils/probeLogger').probe('位移-决断', `跳过（无 gameTime）角色=${characterId || '-'} 目标=${chLocation}`); } catch (_) { /* 埋点静默 */ }
    } else {
    try {
      const PositionAuthority = require('./characterPositionAuthority');
      const nowChen = PositionAuthority.chenIndex(gt);
      const nowHour = Number(gt.hour ?? 0);
      // ★★反核 P0-1 修正：到达辰 = **她给的时辰里"还没过"的最早一个**（不是 `min(hours)`）
      //   反例（修前）：`hours=[7,8]` 而现在是辰 8（= `decisionJudge` prompt 自己的示范形态）
      //     ⇒ `min=7` ⇒ delta = 7-8+12 = 11 ⇒ 到达**次日辰 7**（错约一游戏日）；而辰 8 就是当下 ⇒ 本应 delta=0。
      //   同族：`hours=0..11`（"整日都在"）在辰 8 ⇒ 修前 delta=4（次日辰 0），修后 delta=0（现在就在）。
      //   ⇒ 正确推法：`min{h | h ≥ nowHour}`；**全过**才取 `min(hours) + 12`（次日最早那个）。
      const hs = pre.hours.map(Number).filter(Number.isInteger);
      const upcoming = hs.filter(h => h >= nowHour);
      const arriveHour = upcoming.length ? Math.min(...upcoming) : (Math.min(...hs) + HOURS_PER_DAY);
      const deltaRaw = arriveHour - nowHour;
      // ★★TD-20261117-POSTIME 甲案：**同辰不许跨场景到位**（她这辰赶不到 ⇒ 只能先传音/留话；同场景仍可即刻）。
      //   ★当前场景用**唯一权威** `characterPositionAuthority.resolveNpcFromScene`（判例㉑·不另算日程）。
      //   ★取不到她的位置 ⇒ 按"跨场景"处置（保守：宁可她晚一辰到，也不许同辰瞬移）。
      // ★★TD-20261124-NPCTRAVEL-S2 件②（定音 Q1/Q2）：**到达辰 = 启程辰 + 路程**——
      //   启程辰来自她给的 `hours`（0-11 ⇒ 绝对辰序·过时次日）；路程 = `resolveMoveCost`（0/1/12/360）。
      //   不可判定 ⇒ 退回旧口径（deltaRaw，仍带甲案兜底）。
      let sameScene = false;
      let curScene = '';
      try {
        const { UserSave } = require('../models');
        const sv = await UserSave.findById(saveId).select('data.worldState data.characterStates').lean();
        curScene = String(await PositionAuthority.resolveNpcFromScene({
          saveData: (sv && sv.data) || null, characterId, gameId, saveId, gameTime: gt, fallback: '',
          purpose: 'decision'          // ★S4 件A：决策链专用超时
        }) || '');
        sameScene = !!curScene && curScene === String(chLocation);
      } catch (_) { sameScene = false; }
      let moveCost = null;
      try {
        if (curScene && chLocation) {
          const STS = require('./sceneTopologyService');
          moveCost = await STS.resolveMoveCost(curScene, String(chLocation), { gameId, silent: true });
        }
      } catch (_) { moveCost = null; }
      const plan = computeArrivalChen({ hours: hs, nowChen, nowHour, cost: moveCost });
      // ★★TD-20261124-NPCTRAVEL-S2b 件D（雷 2026-11-24「D 定乙方案思路对，可先行」）：
      //   **路程未知 ⇒ 不写位移**（她这辰没动）+ 留痕——绝不把"不知道多远"兜成"零路程"（那会变成瞬移）。
      //   真机血案：林婉 `metadata` 无 `moveCost/herSceneId`（她当时位置取不到）⇒ 到达=启程 ⇒ 坊市→洗剑池（真实 12 辰）一辰直达。
      const costUnknown = (plan ? plan.moveCost == null : moveCost == null);
      if (!sameScene && costUnknown) {
        try {
          require('../utils/probeLogger').probe('位移-决断',
            `跳过（路程未知·乙案）角色=${characterId || '-'} 目标=${chLocation} 当前=${curScene || '-'} `
            + `当前辰=${nowChen == null ? '-' : nowChen}（不猜距离 ⇒ 这辰不动）`);
        } catch (_) { /* 埋点静默 */ }
      } else {
      let delta;
      if (plan) {
        delta = plan.arriveChen - nowChen;
        if (!Number.isFinite(delta) || delta < 0) delta = 0;
        if (!sameScene && delta < 1) delta = 1;          // ★甲案兜底：跨场景不得同辰
      } else {
        delta = sameScene ? deltaRaw : Math.max(deltaRaw, 1);
      }
      try {
        require('../utils/probeLogger').probe('位移-决断',
          `到达门 角色=${characterId || '-'} 目标=${chLocation} 当前=${curScene || '-'} 同场景=${sameScene ? '是' : '否'} `
          + `启程=${plan ? plan.startChen : '-'} 路程=${plan && plan.moveCost != null ? plan.moveCost : (moveCost == null ? '未知' : moveCost)} `
          + `到达辰=${nowChen == null ? '-' : nowChen + delta}（当前辰=${nowChen == null ? '-' : nowChen}·`
          + `${plan ? '启程+路程' : '旧口径 delta'}·${sameScene ? '同场景可即刻' : '跨场景≥次辰'}）`);
      } catch (_) { /* 埋点静默 */ }
      await PositionAuthority.applyDecisionDisplacement({
        saveId, characterId, location: chLocation, gameTime: gt,
        effectiveChen: nowChen == null ? null : nowChen + delta,
        beadId, scheduleId: pre.scheduleId
      });
      }
    } catch (e) {
      // ★反核 P1-3：不许只 Logger.warn 吞掉（静默不写位移 = 甲案无声失效）⇒ 一律**留痕**
      Logger.warn(`[DecisionWriter] 决断位移写入失败（非阻塞·日程已落档）: ${e.message}`);
      try { require('../utils/probeLogger').probe('位移-决断', `写入失败（非阻塞）角色=${characterId || '-'} 目标=${chLocation} 因=${e.message}`); } catch (_) { /* 埋点静默 */ }
    }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // ★★T1 变卦层 ·「**转正**」闸（`TD-20260924-T1` 乙案 · 雷 2026-09-24「可以按乙方案执行」）
  //
  //   问：她这一次 `scope='permanent'` 的决断，够不够格**之卦转正、成为新的本卦**？
  //   （`元册33 §3.2`：「**高势爻变，或低势爻变积累过阈值**，之卦转正，成为新的本卦。」）
  //
  //   ★★判据 = **该爻的「趋势势」≥ `θ_promote`**（`houtianStateEngine.transformForce`）。
  //     为什么不是别的三个候选（逐条都有实测/反例）：
  //     · ❌ 读 `originYaoChange.forceStrength` **快照**：与红线 4 相抵（`forceStrength` 明写"留痕不是权威"）；
  //     · ❌ 现算**结清势**（`cursor=forceCursor[yao]`）：**覆盖那一刻刚把游标推过当条** ⇒ 现算 ≈ 0
  //          ⇒ **永远转正不了**（= F5「势恒负 ⇒ 覆盖永不发生」同族死锁，只换了一个面）；
  //     · ❌ 取 `max(六爻)`：刚结清那爻 ≈ 0，max 会选中**别的爻** ⇒ 判据与"造成它的那一爻"脱钩
  //         （违 `元册33 §六`「记录：**变爻之因**」）；
  //     · ✅ **趋势势 = 不结清的累积净势**：「低势爻变**积累**过阈值」逐字正解 ——
  //         它是**现算**的（合红线 4）·覆盖后**不清零**·**可达**（生产实测：74 格里 8 格 ≥ 1.0）。
  //     ★只判**主爻** `changedYao[0]`（`元册33 §六` 的"变爻之因"）·★**不新造卦级量**。
  //
  //   ★★**势不足 ≠ 不落库**（P3 反核预判 + 既有锚 W2 钉着）：
  //     低势 `permanent` ⇒ **不升格**，但**照旧**落成"之卦"（`specialSchedules` 那条照写·`applied:true`）
  //     —— 因为按 `元册33 §3.1`，低势的覆写**本来就不是变卦，是之卦**；
  //     这是**门槛在做它的立法工作**，不是"拒绝她的判断"（违红线 1 的是后者）。
  //     ⇒ 故本闸**不返回 `applied:false`**、不设 `code`（与"再动级别闸"的硬拒**语义不同**·别混）。
  //   ★★**挂账（本批不做）**：`元册33 §四-③` 对"根本覆写"还要求
  //     「明载**何种级别之爻变方可再动它**」=**卦级** `reopenLevel` 闸（`TD-MAINLINE-A` 件③）。
  //     本批只**写键**（`reopenLevel` 随转正落档·可读可查），**不设闸** ⇒ "再动她的规律"暂时无级别限制。
  //   ★★**回归记法**：本批**不**由 AI 给时限（`decisionJudge.parseDecision` 白名单**2026-11-06 已扩为六键（+`action`，P2 令）**，但**仍未**给 `regression`/时限键）
  //     ⇒ `regression` 留空 = **无时限的本卦**；回归只有两条路：①受控撤层
  //     （`regressCurrentHexagram`）②写侧/人工补 `regression.maxGameDay|untilChenKey`（读侧已认）。
  // ═══════════════════════════════════════════════════════════════════════════
  if (pre.scope === 'permanent') {
    let hexForce = null, hexUndated = 0, hexCounted = 0, hexNowDay = null, hexYao = null;
    let hexLatestDated = null;   // ★该爻最后一条账是否带 `atDay`（见 `transformForce` 的 `latestDated`）
    let promoteWhy = '';
    try {
      const yaoList = Array.isArray(yaoChange.changedYao)
        ? yaoChange.changedYao.map(Number).filter((y) => Number.isInteger(y)) : [];
      hexYao = yaoList.length ? yaoList[0] : null;
      if (!Number.isInteger(hexYao)) {
        promoteWhy = '无主爻（changedYao 为空 ⇒ 判据无对象）';
      } else {
        // ★只读一次账（本支专属读法：`chen`/`event` 那条常用路**一次 IO 都不加**）
        const { UserSave } = require('../models');
        const sv = await UserSave.findById(saveId).select('data.characterStates').lean();
        const st = sv?.data?.characterStates?.[String(characterId)] || null;
        const dh = st?.houtian?.driftHistory;
        hexNowDay = api.gameDayOf(gt);
        if (!Array.isArray(dh) || !dh.length) {
          promoteWhy = '该角色无 driftHistory（无账可依 ⇒ 不升格）';
        } else {
          const r = api.computeTransformForce(dh, { yao: hexYao, nowDay: hexNowDay });
          hexForce = r.force; hexUndated = r.undated; hexCounted = r.counted;
          hexLatestDated = (r.latestDated === undefined) ? null : !!r.latestDated;
        }
      }
    } catch (e) {
      // ★读账失败 ⇒ **不升格**（★不是"放行升格"：升格是"更重的事"·宁可不做）+ 留痕
      promoteWhy = `读账失败(不升格):${e.message}`;
      Logger.warn(`[DecisionWriter] 转正闸读账失败（不升格·照旧落之卦）: ${e.message}`);
    }

    // ★★**新账之限**（2026-09-24 · P3 反核实测所迫）：该爻**最后一条账必须带 `atDay`**。
    //   ── 为什么（实测数字）：存量账 **97.3% 无 `atDay`** ⇒ 那些条**不衰减** ⇒ 生产实测有格子
    //      靠 **28~29 天前（现实时间）**的老账把趋势势顶到 ≥ 门槛 ⇒ **旧账可能独立促成转正**。
    //   ── 为什么这条限不伤正常流程：转正必然紧跟**一次新爻变**，而新账**必带** `atDay`
    //      （`recordHoutianDrift` 第 5 步已上线）⇒ 正常路**零代价**；★它只可能**减少**误升格。
    //   ── 与 `会典86 §五` 同精神：**算不出日差的账，不许独立促成一件更重的事**。
    const latestDatedOk = (hexLatestDated !== false);

    // ═══════════════════════════════════════════════════════════════════════════
    // ★★件③ ·「**卦级**再动级别」闸（2026-09-24 · `TD-20260924-T1` 后续批）
    //
    //   问：**她这条 `permanent` 决断，够不够格"再动她现在的规律"？**
    //   立法：`元册33 §四-③`「**根本覆写须明载"何种级别之爻变方可再动它"**」+
    //        「**变卦不可朝三暮四，否则本卦名存实亡**」。
    //   ★与 §3.6「**行级**闸」的分工（★两者**不是**同一条闸，别混）：
    //     · **行级**（§3.6）= 保护"**同一条已落的行**"——新变级别低于该行 `reopenLevel` ⇒ **硬拒**
    //       （那次判断要覆盖她上次的判断 ⇒ 结构性拒绝）；
    //     · **卦级**（本处）= 保护"**她的当前本卦**"——新变级别低于本卦 `reopenLevel` ⇒
    //       ★**不升格**（**不改写她的规律**），但★**这次行动照旧落成之卦**（`applied:true`）。
    //   ★★为什么卦级**不硬拒**（与行级不同）：卦级冲突时**没有条目被覆盖** ——
    //     这是**另一次变、另一条行**，"她这次这么做"与"她是什么样的人"是两件事
    //     （`元册33 §三` 之卦 vs 变卦）⇒ 拒掉的应当只是**升格**，不是她的判断
    //     ⇒ 与 `会典86 §3.7`「势不足 ⇒ 不升格但照旧落之卦」**同构**（守红线 1：不许结构替她撤销判断）。
    //   ★缺级/未知 ⇒ **fail-open（放行升格）+ 留痕**：同 §3.6 的存量缺格口径
    //     （「门槛只对新账生效」）—— `reopenLevel` 是后加的键，旧本卦没有它 ⇒ 拿缺格去拦新账与那精神相反。
    //   ★**不新增读档**：`existingHex` 来自 §3.6 那一步已经读到的那一版（`:211` 的 `findOne`）。
    // ═══════════════════════════════════════════════════════════════════════════
    const hexReopen = String(existingHex?.originYaoChange?.reopenLevel || '');
    // ★★读档失败那一条支的**有意后果**（§3.6 的 catch 里 `existingHex` 保持 `null`）：
    //   卦级闸会看到"**无本卦**"⇒ **fail-open 放行升格**。★这是**有意**的（与 §3.6 同口径：
    //   闸故障不许拦住她的判断·红线 1；且"读不到"≠"没有本卦"这一点由探针 `变卦-卦级闸` 的
    //   `既有卦级=-（本卦=无）` 一行**可判读**，不是静默）。★不许改成"读不到 ⇒ 拒"。
    let hexGateVerdict = existingHex ? '首条' : '无本卦';
    let hexGateOk = true;
    if (existingHex) {
      const ni = api.REOPEN_LEVEL_ORDER[newLevel];
      const hi = api.REOPEN_LEVEL_ORDER[hexReopen];
      if (ni === undefined || hi === undefined) {
        hexGateVerdict = '未知放行';
      } else if (ni < hi) {
        hexGateVerdict = '更低';
        hexGateOk = false;
      } else {
        hexGateVerdict = '同级或更高';
      }
    }
    try {
      const { probe } = require('../utils/probeLogger');
      if (typeof probe === 'function') {
        // ★四种结论**都要留一行**（含"无本卦"与"未知放行"）—— 否则"没拦"与"闸没跑"不可分辨（同 §3.6 教训）
        probe('变卦-卦级闸', `角色=${characterName || characterId} 依据珠=${beadId} `
          + `既有卦级=${hexReopen || '-'}（本卦=${existingHex?.scheduleId || '无'}） 新变级别=${newLevel || '-'} 结论=${hexGateVerdict}`);
      }
    } catch (_) { /* 埋点静默 */ }

    const promoted = (typeof hexForce === 'number') && Number.isFinite(hexForce)
      && hexForce >= api.THETA_PROMOTE && latestDatedOk && hexGateOk;
    // ★★P3 反核补修（`promoteWhy` **张冠李戴**）：原写法无条件覆写 ⇒ 当**真因**是别的
    //   （例：角色无 `driftHistory`、无主爻、读账失败）而卦级又恰好更低时，探针会报"再动级别不足"
    //   ⇒ **判决理由说谎**（反核实测 S12）。⇒ 只在**尚无理由**时才填这一条。
    if (!hexGateOk && !promoteWhy) {
      promoteWhy = `再动级别不足：既有卦级 reopenLevel=${hexReopen} > 新变 level=${newLevel || '-'}`
        + `（元册33 §四-③·变卦不可朝三暮四 ⇒ 不升格·她的行动仍落之卦）`;
    } else if (!promoted && !promoteWhy && !latestDatedOk) {
      promoteWhy = '该爻最后一条账无 atDay（★旧账不许独立促成转正·见 transformForce.latestDated）';
    }
    const forceText = (typeof hexForce === 'number' && Number.isFinite(hexForce)) ? hexForce.toFixed(3) : '-';
    if (promoted) {
      try {
        const { mode: hexMode, archived, prevScheduleId } = await ScheduleWritebackService.setCurrentHexagram({
          gameId, saveId, characterId, characterName,
          hexagram: {
            scheduleId: `hex_${beadId}`,
            name: decision.name || '变卦',
            since: new Date(),
            sinceDay: (typeof hexNowDay === 'number' && Number.isFinite(hexNowDay)) ? hexNowDay : undefined,
            override: hexOverride,
            // ★来路与"行"同形（一处概念一个名）+ **卦级** `reopenLevel`（只写键·闸属件③）
            originYaoChange: {
              beadId,
              changedYao: Array.isArray(yaoChange.changedYao) ? yaoChange.changedYao.map(Number) : [],
              at: yaoChange.at ? new Date(yaoChange.at) : new Date(),
              chenKey,
              scope: 'permanent',
              forceStrength: hexForce,
              ...(reopenLevelToWrite ? { reopenLevel: String(reopenLevelToWrite) } : {})
            }
          }
        });
        try {
          const { probe } = require('../utils/probeLogger');
          if (typeof probe === 'function') {
            if (hexMode === 'conflict') {
              // ★★CAS 重试耗尽 ⇒ **响亮失败**（P3 反核 P3）：不许把"没写成功"印成"转正成功"
              probe('变卦-转正失败', `角色=${characterName || characterId} 依据珠=${beadId} 主爻=${hexYao} `
                + `趋势势=${forceText} 因=并发冲突（CAS 重试耗尽·★未写入·防丢账）`);
              Logger.warn(`[DecisionWriter] 变卦转正未写入：并发冲突（角色=${characterId} 依据珠=${beadId}）`);
            } else {
              probe('变卦-转正', `角色=${characterName || characterId} 依据珠=${beadId} 主爻=${hexYao} `
                + `趋势势=${forceText} 门槛=${api.THETA_PROMOTE} 计条=${hexCounted} 无日=${hexUndated} `
                + `新账有日=${hexLatestDated === false ? '否' : '是'} `
                + `时辰=${pre.hours.join(',')} 落地=${ch.location || '-'}/${ch.activity || '-'} `
                + `模式=${hexMode} 覆盖旧本卦=${archived ? (prevScheduleId || '-') : '无'} 级别=${reopenLevelToWrite || '-'}`);
              Logger.info(`[DecisionWriter] 变卦转正：hex_${beadId} · 主爻=${hexYao} 趋势势=${forceText} ≥ ${api.THETA_PROMOTE} · ${hexMode}`);
            }
          }
        } catch (_) { /* 埋点静默 */ }
      } catch (e) {
        // ★写失败**不许静默**（否则"她变成了什么样的人"无声失败）——非阻塞 + 专属探针
        Logger.warn(`[DecisionWriter] 本卦写入失败（非阻塞·之卦已落档）: ${e.message}`);
        try {
          const { probe } = require('../utils/probeLogger');
          if (typeof probe === 'function') probe('变卦-转正失败', `角色=${characterName || characterId} 依据珠=${beadId} 趋势势=${forceText} 因=${e.message}`);
        } catch (_) { /* 埋点静默 */ }
      }
    } else {
      // ★"没升格"必须与"闸根本没跑"**可分辨**（故无势/无账/无爻/读失败都要各留一行）
      try {
        const { probe } = require('../utils/probeLogger');
        if (typeof probe === 'function') {
          probe('变卦-未升格', `角色=${characterName || characterId} 依据珠=${beadId} 主爻=${hexYao === null ? '-' : hexYao} `
            + `趋势势=${forceText} 门槛=${api.THETA_PROMOTE} 计条=${hexCounted} 无日=${hexUndated} `
            + `新账有日=${hexLatestDated === false ? '否' : '是'} `
            + `日=${hexNowDay === null ? '-' : hexNowDay} 原因=${promoteWhy || '势不足 ⇒ 仍为之卦（元册33 §3.1）'}`);
        }
      } catch (_) { /* 埋点静默 */ }
    }
  }

  // ★探针（一条一事件·含"依据珠/改后"·便于事后对账）
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') {
      probe('决断-变到行', `角色=${characterName || characterId} 依据珠=${beadId} `
        + `时辰=${pre.hours.join(',')} 范围=${pre.scope} 落地=${ch.location || '-'}/${ch.activity || '-'} 模式=${mode}`);
    }
  } catch (_) { /* 埋点不许成为故障源 */ }

  Logger.info(`[DecisionWriter] 决断已落日程：${pre.scheduleId} · 时辰=${pre.hours.join(',')} · ${mode}`);
  return { applied: true, mode, scheduleId: pre.scheduleId, hours: pre.hours, reason: '' };
}

/**
 * ★★T1 变卦层：**回归本卦**（受控撤层 · `元册33 §五`「回归为常」·红线 5「必须给回归留记法」）
 *
 * ── 它是什么、不是什么 ────────────────────────────────────────────────────────
 *   · 是：**撤去「当前本卦」这一层** ⇒ 读侧下一层（关系动态/底稿）接管 ⇒ **她回来了**；
 *     旧本卦**归档进 `hexagramHistory`**（`regressedAt`/`regressedAtDay`/`regressReason`）⇒ **留账**。
 *   · ★**不是**"改 `baseSchedule`"：底稿（模板初值）**永不被经历改写** —— 乙案的全部理由。
 *   · ★**同时撤掉那条之卦行**（`dec_<beadId>`）：转正是"一处内容、两处载体"（体 + 来路账），
 *     回归必须**成对撤销**，否则那条件卦条目仍可能命中 ⇒ "回落底稿"落空。
 *
 * ── 谁调用它（本批的诚实边界）────────────────────────────────────────────────
 *   ★本批**只提供写口 + 探针**，**尚未接线自动触发**：
 *     · 读侧**防御性过滤**（`scheduleService.findCurrentHexagram`）已能兑现"到期即不生效"
 *       —— ★但那**不算回归留账**（读口不写库）；本函数才是**留账**的那一半。
 *     · "自动回归执行"（日复核/事件了结去扫）**挂账 T1-2** —— 须先补 `applyDayReview` 的 `gameId` 通路
 *       （暗卫 §4 指出：`saveStateService:524` 的 `review.gameId` 只是可选）。
 *   ⇒ ★故读侧那条探针 `变卦-到期未撤` 是**这两半之间的哨点**：库里"已到期却仍在"会被看见。
 *
 * @param {Object} p
 * @param {String} [p.reason] - 回归原因（写进归档账·供回溯"为什么回来"）
 * @param {String} [p.expectedScheduleId] - ★★**撤层令牌**（P3 反核 P1）：判到期时看到的那一版的
 *   `scheduleId` ⇒ 传给写口；不一致 ⇒ 写口**拒绝撤**（防"判到期旧卦、却撤了并发刚转正的新卦"）。
 *   ★自动路（`currentHexagramRegressor`）**必须传**；受控路（CLI/人工）**不传**（人已确认撤谁）。
 * @returns {Promise<{regressed:Boolean, beadId:String, scheduleId:String, removedDec:Number, atDay:Number|null, reason:String}>}
 */
async function regressCurrentHexagram({ gameId, saveId, characterId, characterName = '', reason = '', expectedScheduleId = '' } = {}) {
  if (!gameId || !characterId) {
    return { regressed: false, beadId: '', scheduleId: '', removedDec: 0, atDay: null, reason: '缺 gameId/characterId' };
  }
  // 回归时刻的游戏日（留痕用·取不到 ⇒ null·**不许**静默当第 0 日）
  let atDay = null;
  try {
    const { UserSave } = require('../models');
    const sv = await UserSave.findById(saveId).select('data.worldState.gameTime').lean();
    atDay = api.gameDayOf(sv?.data?.worldState?.gameTime || null);
  } catch (_) { atDay = null; }

  const r = await ScheduleWritebackService.clearCurrentHexagram({
    gameId, saveId, characterId, reason: reason || '受控撤层', atDay, expectedScheduleId
  });
  if (!r.cleared) {
    // ★★**令牌不匹配**（P3 反核 P1）：判到期的那一版已被并发转正取代 ⇒ **不撤**，并留痕
    //   （★这是"正确的不撤"，不是失败：新卦未到期 ⇒ 判据本就不成立）
    if (r.reason === '非目标（已换卦）') {
      try {
        const { probe } = require('../utils/probeLogger');
        if (typeof probe === 'function') probe('变卦-撤层令牌失配', `角色=${characterName || characterId} `
          + `判到期的那一版=${expectedScheduleId || '-'} 现值=${r.scheduleId || '-'} ⇒ **不撤**（并发转正已换卦·新卦未到期）`);
      } catch (_) { /* 埋点静默 */ }
      Logger.warn(`[DecisionWriter] 回归未执行：撤层令牌失配（期望=${expectedScheduleId} 现值=${r.scheduleId} · 角色=${characterId}）`);
      return { regressed: false, beadId: '', scheduleId: r.scheduleId || '', removedDec: 0, atDay, reason: '非目标（已换卦）' };
    }
    // ★并发冲突（CAS 重试耗尽）**不许逃逸也不许静默**（P3 反核 P3）：留探针 + 明确回执
    if (r.conflict) {
      try {
        const { probe } = require('../utils/probeLogger');
        if (typeof probe === 'function') probe('变卦-回归失败', `角色=${characterName || characterId} 因=并发冲突（CAS 重试耗尽·未撤层）`);
      } catch (_) { /* 埋点静默 */ }
      Logger.warn(`[DecisionWriter] 回归本卦未执行：并发冲突（CAS 重试耗尽·角色=${characterId}）`);
      return { regressed: false, beadId: '', scheduleId: '', removedDec: 0, atDay, reason: '并发冲突（未撤层）' };
    }
    return { regressed: false, beadId: '', scheduleId: '', removedDec: 0, atDay, reason: '无当前本卦（无可撤之层）' };
  }
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') {
      probe('变卦-回归', `角色=${characterName || characterId} 原本卦=${r.scheduleId || '-'} 依据珠=${r.beadId || '-'} `
        + `同撤之卦行=${r.removedDec} 日=${atDay === null ? '-' : atDay} 因=${reason || '受控撤层'} ⇒ 读侧回落下一层`);
    }
  } catch (_) { /* 埋点静默 */ }
  Logger.info(`[DecisionWriter] 回归本卦：撤层 ${r.scheduleId || '-'}（依据珠=${r.beadId || '-'}·同撤之卦行=${r.removedDec}）`);
  return { regressed: true, beadId: r.beadId, scheduleId: r.scheduleId, removedDec: r.removedDec, atDay, reason: reason || '受控撤层' };
}

/**
 * ★`api` 晚绑定容器（**即 module.exports 本身**）：`applyDecision` 经 `api.previewDecision(...)` 调用
 *   （**不是**直接裸调）——目的 = **留一个可变异缝**：反事实锚（W8）把"无变拒绝"短路时，
 *   必须真的作用到生产路径上；否则那条锚是空的（判例④：锚要咬得住·"假变异"家族）。
 *   ★实现要点：`api` 必须**就是**导出对象（不是它的副本），否则 `Writer.previewDecision = f` 改不到。
 *   ★★T1 追加两缝（同上理由）：`computeTransformForce`（趋势势算法）与 `THETA_PROMOTE`（转正门槛）
 *     —— 锚 `T1-e` 的**反事实**（"撤门槛 ⇒ 必红"）必须能真的改到生产路径上，
 *     否则那条锚只会永远是绿的（暗卫 §7 点名的"假变异"家族）。
 */
const HoutianStateEngine = require('./houtianStateEngine');

/**
 * ★★TD-20261124-NPCTRAVEL-S2 件②（定音 Q1/Q2）：**到达辰 = 启程辰 + 路程**（纯函数·可锚）。
 *   · `hours`（0-11）= **启程辰** ⇒ 绝对辰序：`nowChen − nowHour + h`，`h < nowHour` ⇒ **次日**（+12）；
 *   · `cost` = `resolveMoveCost` 的 0/1/12/360；不可判定（null）⇒ 到达 = 启程（调用方退回旧口径）；
 *   · 取不到 `nowChen/nowHour` 或缺 hours ⇒ 返回 null（调用方走旧 delta）。
 * @returns {{startChen:Number, arriveChen:Number, moveCost:Number|null, hoursToChen:1}|null}
 */
function computeArrivalChen({ hours = [], nowChen = null, nowHour = null, cost = null } = {}) {
  const hs = (Array.isArray(hours) ? hours : [])
    .map(Number).filter((h) => Number.isInteger(h) && h >= 0 && h < HOURS_PER_DAY);
  if (!hs.length || nowChen == null || nowHour == null) return null;
  const abs = hs.map((h) => Number(nowChen) - Number(nowHour) + h + (h < Number(nowHour) ? HOURS_PER_DAY : 0));
  const startChen = Math.min(...abs);
  const hasCost = cost != null && Number.isFinite(Number(cost));
  return {
    startChen,
    arriveChen: hasCost ? startChen + Math.max(0, Number(cost)) : startChen,
    moveCost: hasCost ? Number(cost) : null,
    hoursToChen: 1
  };
}

const api = {
  HOURS_PER_DAY,
  SCOPES,
  previewDecision,
  applyDecision,
  regressCurrentHexagram,
  // ★S2 件②：到达辰换算（纯函数·进容器 ⇒ 锚可直调/可变异）
  computeArrivalChen,
  // ★P4 A-1/A-2：行动意图判据（唯一判据·也进容器 ⇒ 反事实锚可变异/可直调）
  hasActionIntent,
  ACTION_INTENT_LABEL,
  // ★T1 变卦层：晚绑定缝（锚可变异）+ 势量来源（**唯一**：引擎现算·红线 4）
  THETA_PROMOTE: HoutianStateEngine.THETA_PROMOTE,
  computeTransformForce: (driftHistory, opts) => HoutianStateEngine.transformForce(driftHistory, opts),
  gameDayOf: (gameTime) => HoutianStateEngine.gameDayOf(gameTime),
  // ★件③（卦级再动级别闸）：级别序**也放进容器** —— 反事实锚（"撤掉序表 ⇒ 全变未知 ⇒ fail-open"）要能真咬到生产路径
  REOPEN_LEVEL_ORDER
};

module.exports = api;

