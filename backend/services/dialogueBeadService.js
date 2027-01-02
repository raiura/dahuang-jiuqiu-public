const Logger = require('../utils/logger');
const { ChronicleV2, UserSave, Character } = require('../models');
const chronicleService = require('./chronicleService');
const YaoProfileBuilder = require('./yaoProfileBuilder');
const normalizeCharacterData = require('../utils/normalizeCharacterData');
const { withDerivedObservationProtocol } = require('../utils/observationProtocolFallback'); // D5：珠生产观法兜底
const { getEffectiveHexagram } = require('./dialoguePromptBuilder');
const MovementBeadEngine = require('./movementBeadEngine');
const { isTruncatedResponse } = require('../utils/aiResponseValidator'); // TD-QMZ-1677FIX FIX-3
// TD-20260915-MOVEMENT-PHASE 案C：对话珠相位词表单源化——一律引用 constants/beadExpansion 基座，禁止字面量
const { DIALOGUE_PHASE, DIALOGUE_PHASE_TO_REALM } = require('../constants/beadExpansion');
// ★P2-C（QIXI-20261021 · 行3/行4）：游戏时间轴换算的**唯一权威派生量**（N16 同口径）
const { toTotalYears, LAYER_SPAN_YEARS } = require('../config/time-hierarchy');
// ★INV-4 / T2：待定态时效的唯一口径（辰源/到期算法/是否过期/三态登记表；纯函数，不查库）
const PendingState = require('./pendingState');
// ★★TD-20261214-XUZHU-P2C · X-2（Q1 定音）：续珠判据的辰距阈值 = 读侧「对话流」**同一口径**
//   （`sceneDialogueContextBuilder.CONTINUITY_WINDOW_HOURS = 2`，雷 2026-09-20 定音 A 案）。
//   ★只引导出、不复制字面量（单口径：改阈值只动该文件一处）。
const { CONTINUITY_WINDOW_HOURS } = require('./sceneDialogueContextBuilder');

// ═══════════════════════════════════════════════════════════════════════════════
// ★★TD-20261214-XUZHU-P2C · V-19 P2c「续珠（跨珠续场）」· 开关（令 §一 X-6）
//
//   · 能力本体住**代码常量** `DIALOGUE_CONTINUE`（**一行回滚**：改 false ⇒ 不判续、不写前因 ⇒ 旧行为逐字）；
//   · env 只作 **kill switch** `DIALOGUE_CONTINUE_KILL`（置 1/true/on/yes ⇒ 强制关；空/0/off ⇒ 不杀）；
//   · ★**禁 env 可开**：env 不参与"开"的判定（会典 80 §八.10「env 只许强制关」同口径；
//     先例 `memorySegmentService.MEMORY_SEG_KILL` / `OPENING_FACT_ONESHOT_KILL`）。
//   · why（Q4 定音）：续珠由**玩家下次开口**触发，系统不自动开珠 ⇒ 关掉只影响"标不标续"，无数据迁移。
// ═══════════════════════════════════════════════════════════════════════════════

/** 能力常量（缺省 on；一行回滚 = 改 false） */
const DIALOGUE_CONTINUE = true;

/** 运维 kill switch 名（存在即关：可强制关、**不可强制开**） */
const DIALOGUE_CONTINUE_KILL_ENV = 'DIALOGUE_CONTINUE_KILL';

/** kill 判定：只认"开语义"四值；其余（空/0/off）⇒ 不杀 */
function isContinuationKilledByEnv() {
  const v = String(process.env[DIALOGUE_CONTINUE_KILL_ENV] == null ? '' : process.env[DIALOGUE_CONTINUE_KILL_ENV]).trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

/** 续珠（跨珠续场）判定是否启用：常量 on ∧ env 未 kill */
function isContinuationEnabled() {
  return DIALOGUE_CONTINUE === true && !isContinuationKilledByEnv();
}

/** 「直前一颗已封共享珠」候选扫描上限（安全超集：**只**取游戏时间轴最晚的一颗，不逐颗判） */
const CONTINUATION_SCAN_LIMIT = 50;


/**
 * P1-CB 对话辰珠展开态服务
 *
 * 核心原则（元册24 + 施工令 TD-CB-P1）：
 * - 一段对话 = 1 颗辰珠；每轮 = 辰内部 1 息；封顶 9 息。
 * - B2 模型：1 颗共享珠（ownerType='scene'，统筹客观事件）+ N 颗角色珠（ownerType='character'，主观感知）。
 * - 共享珠 ownerType 用 scene 而非 player：对话发生在具体场景，归属场景时间线便于场域召回与场景历史追踪。
 * - 对话期间时间不推进；封珠时调用 TimeEngine.advance(1) 推进 1 辰。
 */
/**
 * ★DIALOGSEAL-P2A · R-2：封顶判据**单一口径**（文件级函数，预读/真触发/回包三处同调）。
 * 九息封顶是定音（maxRounds 缺省 9），不是配置项。
 */
function isAtDialogueCeiling(prevRound, maxRounds) {
  const max = (typeof maxRounds === 'number' && maxRounds > 0) ? maxRounds : 9;
  const roundIndex = (typeof prevRound === 'number' ? prevRound : 0) + 1;
  return { roundIndex, maxRounds: max, sealed: roundIndex >= max };
}

class DialogueBeadService {
  /**
   * ★DIALOGSEAL-P2A · R-2：封顶判据**单一口径**（预读/真触发/回包三处同调）。
   * @param {number|undefined} prevRound 已写进珠的 roundCount（appendRound 取共享珠现值；预读取共享珠现值）
   * @param {number|undefined} maxRounds 珠上的 maxRounds（缺省 9 = 九息封顶，是定音不是配置）
   * @returns {{roundIndex:number, maxRounds:number, sealed:boolean}}
   */
  static isAtDialogueCeiling(prevRound, maxRounds) {
    return isAtDialogueCeiling(prevRound, maxRounds);
  }

  /**
   * 查询当前存档中未关闭的对话辰珠组
   * @returns {Promise<{sharedBead: Object|null, characterBeads: Map<string, Object>}>}
   */
  static async findOpenDialogueBeads(gameId, saveId) {
    if (!gameId || !saveId) return { sharedBead: null, characterBeads: new Map() };

    const beads = await ChronicleV2.find({
      gameId,
      saveId,
      eventType: 'dialogue',
      'vrc.dialogue_meta.phase': { $ne: DIALOGUE_PHASE.CLOSED }
    }).lean();

    let sharedBead = null;
    const characterBeads = new Map();

    for (const bead of beads) {
      if (bead.ownerType === 'scene') {
        sharedBead = bead;
      } else if (bead.ownerType === 'character' && bead.ownerId) {
        characterBeads.set(bead.ownerId, bead);
      }
    }

    return { sharedBead, characterBeads };
  }

  /**
   * ★P2-C（QIXI-20261021 · P1 行4）· 游戏时间差（单位：辰）—— 从 `routes/movement.js` 迁入的**单一口径**
   *
   * ★N16：除数 = `1 / LAYER_SPAN_YEARS.hour`（权威派生量），不再内联 `12×30×12`。
   * 入参任一缺失 ⇒ 返回 null（不硬判·不抛）。
   */
  static gameHoursBetween(laterTime, earlierTime) {
    if (!laterTime || !earlierTime) return null;
    const deltaYears = toTotalYears(laterTime) - toTotalYears(earlierTime);
    return deltaYears / LAYER_SPAN_YEARS.hour;
  }

  /**
   * ★P2-C（QIXI-20261021 · P1 行4）· **对话珠单读口**：自解析「最近的、带去向意向的已封对话珠」
   *
   * 从 `routes/movement.js` 的本地函数**原样迁入**（查询条件/游戏时间轴排序/窗口精筛都不变）：
   *   ① `gameId+saveId` 隔离 ② `eventType='dialogue'` ③ `phase='closed'`
   *   ④ `pendingDestination.sceneId` 非空；按**游戏时间轴**降序取候选；窗外（>windowHours 辰）不命中。
   * ★路由只调本方法，**不再**直接出现 `ChronicleV2.find`（P1 行4 的反事实）。
   *
   * @param {Object} p
   * @param {String} p.gameId · {String} p.saveId
   * @param {Object|null} p.gameTime 存档当前游戏时间（窗口基准·必需；缺 ⇒ null）
   * @param {Number} [p.windowHours] 窗口辰数（缺省 1 辰·与路由 `RESPOND_RESOLVE_WINDOW_HOURS` 同值）
   * @param {Number} [p.limit] 候选扫描上限（安全超集·非窗内判定）
   * @returns {Promise<Object|null>} ChronicleV2 lean 文档；解析不到返回 null（调用方回 409）
   */
  static async resolvePendingDestinationDialogueBead({
    gameId, saveId, gameTime = null, windowHours = 1, limit = 200
  } = {}) {
    if (!gameId || !saveId) return null;
    const win = Number.isFinite(Number(windowHours)) && Number(windowHours) > 0 ? Number(windowHours) : 1;
    const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Number(limit) : 200;

    // ★N15：查询条件**只用游戏时间轴可表达的字段**（phase/sceneId/save），
    //   不设现实时间下界 ⇒ 挂机再久也不会误漏；按**游戏时间**降序取最近的一批。
    const candidates = await ChronicleV2.find({
      gameId,
      saveId,
      eventType: 'dialogue',
      'vrc.dialogue_meta.phase': DIALOGUE_PHASE.CLOSED,
      'vrc.dialogue_meta.pendingDestination.sceneId': { $nin: [null, ''] }
    }).sort({
      'spacetime.origin': -1, 'spacetime.epoch': -1, 'spacetime.cycle': -1, 'spacetime.era': -1,
      'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1
    }).limit(cap).lean();

    if (!Array.isArray(candidates) || candidates.length === 0) return null;
    const nowChen = PendingState.chenOf(gameTime);
    let best = null;
    let bestDelta = null;
    for (const bead of candidates) {
      const delta = this.gameHoursBetween(gameTime, bead?.spacetime);
      if (delta === null) continue;              // 珠无游戏时间 ⇒ 不参与（宁缺毋滥）
      if (delta < -1e-6) continue;               // 晚于当前存档时间（时钟回拨/跨档）⇒ 不该当"去向"
      if (delta > win + 1e-6) continue;          // ★窗外（游戏轴）⇒ 不命中（容浮点噪声）
      // ★INV-4/T2 · B2 读口：过了有效期 ⇒ **返回空（不返回旧值）**。
      //   历史无时效（无 expiresAtChen）⇒ isExpired=false ⇒ 放行（不回填旧数据）。
      if (PendingState.isExpired(bead?.vrc?.dialogue_meta?.pendingDestination, nowChen)) continue;
      if (bestDelta === null || delta < bestDelta) { best = bead; bestDelta = delta; }
    }
    return best;
  }

  /**
   * ★★TD-20261214-XUZHU-P2C · **X-2**（令 §一 / P1 §2.2 M-1）：**续珠（跨珠续场）判定**（只读·不写库·不加锁）
   *
   * 判据 M-1（Q1 定音）——六条全过才「续」：
   *   ① 同档（`gameId+saveId`，查询条件即隔离）
   *   ② 同场景（上一珠场景 == 本次开口场景；换场 ⇒ 那不是续，是"走"）
   *   ③ 直前一颗**已封共享珠**（`eventType='dialogue' + ownerType='scene' + phase=closed`，游戏时间轴最晚的一颗；
   *      无游戏时间的旧珠不参与——同 `resolvePendingDestinationDialogueBead` 的"宁缺毋滥"口径）
   *   ④ 辰距 ≤ `CONTINUITY_WINDOW_HOURS`（**复用读侧对话流同一阈值**，雷 2026-09-20 定音 A 案；负距=时钟异常 ⇒ 不续）
   *   ⑤ 她在册：上一珠 `participants` ∩ 本次在场 非空
   *   ⑥ 其间**无**移动珠 / 幕间兑现（含"封珠时已发生位移"埋点）
   *
   * ★**不前看的**（本批不做，令 §四）：不复活旧珠、不改 9 息、不自动开珠、不改 `pendingDestination`/`metadata.stay` 语义。
   * ★判据**只读**：不写珠、不改 phase、不推辰；B（`metadata.stay`）只**读**不当传（不复制进新珠：一份意向一个兑现者）。
   * ★失败语义：本方法自身不抛（异常由调用方 catch）；不可判 ⇒ 一律按「新」（fail-closed，绝不误续）。
   *
   * @param {Object} p
   * @param {String} p.gameId
   * @param {String} p.saveId
   * @param {String} p.sceneId 本次开口场景（= `openDialogue` 的 `sceneId` 形参同源）
   * @param {Object|null} p.gameTime 本次开口的游戏时刻（辰距基准；缺 ⇒ 不续）
   * @param {String[]} p.presentCharacterIds 本次在场角色 id（名单交集用）
   * @returns {Promise<{ok:boolean, reason:string, continuationOf:(string|null), deltaChen:(number|null),
   *   inheritedCharacterIds:string[], prevSceneId:string}>}
   */
  static async resolveContinuation({
    gameId, saveId, sceneId = '', gameTime = null, presentCharacterIds = []
  } = {}) {
    const miss = (reason) => ({
      ok: false, reason, continuationOf: null, deltaChen: null, inheritedCharacterIds: [], prevSceneId: ''
    });
    // ★开关（X-6）：关掉 ⇒ **不判**（无查库、无探针）——旧行为逐字（XZ-6 的判据 = "无针/无前因"）
    if (!isContinuationEnabled()) return miss('开关关闭');
    if (!gameId || !saveId) return miss('缺档');

    const nowChen = PendingState.chenOf(gameTime);
    // 探针（X-7）：`续珠-判定 结果=续|新 原因= 上珠= 辰距=`（上珠/辰距 仅"续"时有值，否则 '-'）
    const verdict = (r) => {
      try {
        require('../utils/probeLogger').probe('续珠-判定',
          `结果=${r.ok ? '续' : '新'} 原因=${r.reason || '-'} 上珠=${r.continuationOf || '-'}`
          + ` 辰距=${r.deltaChen == null ? '-' : r.deltaChen}`);
      } catch (_) { /* 埋点静默 */ }
      return r;
    };

    // ③ 直前一颗已封共享珠（游戏时间轴降序 → 取辰序最大者；与去向读口同排序口径）
    const closed = await ChronicleV2.find({
      gameId,
      saveId,
      eventType: 'dialogue',
      ownerType: 'scene',
      'vrc.dialogue_meta.phase': DIALOGUE_PHASE.CLOSED
    }).sort({
      'spacetime.origin': -1, 'spacetime.epoch': -1, 'spacetime.cycle': -1, 'spacetime.era': -1,
      'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1,
      createdAt: -1
    }).limit(CONTINUATION_SCAN_LIMIT).lean();

    let prev = null;
    let prevChen = null;
    if (Array.isArray(closed)) {
      for (const bead of closed) {
        const c = PendingState.chenOf(bead?.spacetime);
        if (c === null) continue;                       // 无游戏时间 ⇒ 不参与（宁缺毋滥）
        if (prevChen === null || c > prevChen) { prev = bead; prevChen = c; }
      }
    }
    if (!prev) return verdict(miss('无上珠'));
    if (nowChen === null) return verdict(miss('无今辰'));

    // ② 同场景（换场 ⇒ 不是续珠，是"走"）
    const prevSceneId = String(prev?.spacetime?.sceneId || prev?.sceneId || '');
    const curSceneId = String(sceneId || '');
    if (!prevSceneId || !curSceneId) return verdict({ ...miss('无场景'), prevSceneId });
    if (prevSceneId !== curSceneId) return verdict({ ...miss('异场景'), prevSceneId });

    // ④ 封珠辰（X-1 落格）+ 辰距（不回填历史 ⇒ 无格 = 不可判 = 不续）
    // ★★口径甲（雷 2026-12-14 定音 · 保持现状并留口子）：`sealedAtChen` = **封珠前**那个辰
    //   （珠自己的 `spacetime`），封珠会推 1 辰 ⇒ 立刻开口 deltaChen=1；窗 `CONTINUITY_WINDOW_HOURS=2`
    //   实际等价于「封珠后再过 1 辰仍可续」。
    //   ★扩展口子（雷：后续要多时辰再做拓展）——放宽到"封珠后 N 辰"两条路，均只动本函数与 X-1 写点：
    //     ① `closeDialogue` 同 `$set` 加 `metadata.sealedAtChenPost`（= 推辰后 chenOf），本比较改用后辰；
    //     ② 或本比较改为 `deltaChen + 1 <= N`（把"封珠前基准"补偿进来）。
    //   两条都不动 `appendRound` / 9 息 / 珠形；留痕见 `TD-20261214-XUZHU-P2C` §二之补。
    const sealedAtChen = Number(prev?.metadata?.sealedAtChen);
    if (!Number.isFinite(sealedAtChen)) return verdict({ ...miss('无封珠辰'), prevSceneId });
    const deltaChen = nowChen - sealedAtChen;
    if (deltaChen < 0) return verdict({ ...miss('辰异常'), prevSceneId, deltaChen });
    if (deltaChen > CONTINUITY_WINDOW_HOURS) return verdict({ ...miss(`隔${deltaChen}辰`), prevSceneId, deltaChen });

    // ⑤ 她在册：上一珠 participants ∩ 本次在场（'player' 不是"她"，不参与名单）
    const prevParticipants = (Array.isArray(prev.participants) ? prev.participants : [])
      .map(x => String(x)).filter(Boolean).filter(id => id !== 'player');
    const presentSet = new Set((Array.isArray(presentCharacterIds) ? presentCharacterIds : [])
      .map(x => String(x)).filter(Boolean));
    const inheritedCharacterIds = prevParticipants.filter(id => presentSet.has(id));
    if (inheritedCharacterIds.length === 0) return verdict({ ...miss('无在册交集'), prevSceneId, deltaChen });

    // ⑥ 其间无幕间兑现 / 无封珠时位移（两者都在上一珠 metadata 上；只读，不复制）
    const prevMeta = prev?.metadata || {};
    if (prevMeta.companionInterlude) return verdict({ ...miss('有幕间'), prevSceneId, deltaChen });
    if (prevMeta.positionChangedAtClose === true) return verdict({ ...miss('曾位移'), prevSceneId, deltaChen });

    // ⑥-b 其间无移动珠（游戏辰距窗内：封珠辰之后、本次开口辰及之前）
    const moves = await ChronicleV2.find({ gameId, saveId, eventType: 'move' }).sort({
      'spacetime.origin': -1, 'spacetime.epoch': -1, 'spacetime.cycle': -1, 'spacetime.era': -1,
      'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1,
      createdAt: -1
    }).limit(CONTINUATION_SCAN_LIMIT).lean();
    const movedBetween = (Array.isArray(moves) ? moves : []).some((m) => {
      const c = PendingState.chenOf(m?.spacetime);
      return c !== null && c > sealedAtChen && c <= nowChen;
    });
    if (movedBetween) return verdict({ ...miss('其间有移动珠'), prevSceneId, deltaChen });

    // 命中「续」：前因 = 上一珠 entryId（**新键** `continuationOf`，不复用 P2-CB `prevBeadId` 的三处同名）
    return verdict({
      ok: true,
      reason: '-',
      continuationOf: String(prev.entryId || ''),
      deltaChen,
      inheritedCharacterIds,
      prevSceneId
    });
  }

  /**
   * ★★TD-20261214-XUZHU-P2C · **X-5**（令 §一 / Q4 定音）：封珠回包的「可续」信号（**只判本珠资格**，不判下一次开口）。
   *
   * 用途：`/close` 回包 additive `continuable:{ok,reason,prevEntryId}` —— 前端据此提示"可接着讲"（UI 留 V-24）。
   * ★**不自动开珠**（Q4）：本方法**不写库、不开珠、不判辰距**（辰距/移动珠/在册交集都在**下一次开口**时由
   *   `resolveContinuation` 按当时状态判）——这里只回答"这颗刚封的珠够不够格当下一颗的前因"。
   * ★开关（X-6）关闭 ⇒ `ok:false, reason:'开关关闭'`（别给前端一个骗人的"可续"）。
   *
   * @param {Object|null} sharedBead 刚封的共享珠（整珠）
   * @param {number|null} [sealedAtChen] 封珠辰（X-1；缺省就地按 `PendingState.chenOf` 取同口径）
   * @returns {{ok:boolean, reason:string, prevEntryId:(string|null)}}
   */
  static buildContinuableSignal(sharedBead, sealedAtChen = null) {
    const prevEntryId = sharedBead?.entryId || null;
    if (!isContinuationEnabled()) return { ok: false, reason: '开关关闭', prevEntryId };
    const chen = Number.isFinite(Number(sealedAtChen))
      ? Number(sealedAtChen)
      : PendingState.chenOf(sharedBead?.spacetime || null);
    const sceneId = String(sharedBead?.spacetime?.sceneId || sharedBead?.sceneId || '');
    const roster = (Array.isArray(sharedBead?.participants) ? sharedBead.participants : [])
      .map(x => String(x)).filter(Boolean).filter(id => id !== 'player');
    let reason = '';
    if (!prevEntryId) reason = '无珠';
    else if (!Number.isFinite(chen)) reason = '无封珠辰';
    else if (!sceneId) reason = '无场景';
    else if (roster.length === 0) reason = '无在册';
    return { ok: reason === '', reason: reason || '-', prevEntryId };
  }

  /**
   * ★★V-14 乙案 件6b（令 §二 件6b / §附二 · 雷 2026-12-13 01:0x 裁「接」）· **空场景 follow 的独立读口**。
   *
   * 为什么必须新增（为什么原读口一行不动）：原 `resolvePendingDestinationDialogueBead` 的条件里有
   *   `pendingDestination.sceneId` 非空（源码钉：`movement-ui-wiring.test.js:232`），
   *   而**空场景邀约的幕间 `toScene` 恒为 null** ⇒ 那颗已封珠**永远不会被原读口命中**；
   *   前端又明确不传 `dialogueBeadId`（`public/js/main-window/movement-dialog.js:1103`）
   *   ⇒ 件6a 的"跟着走"在真机**不可达**（死代码）。故本方法**独立**按幕间空场景条件查。
   *   ★封珠链仍守**零新增查库**（A-6）；代价 = `/respond` 自解析失败支 +1 次查询（§附二 已裁"接"）。
   *
   * 查询条件（**结构事实**，不依赖辰推断）：`eventType='dialogue'` + `phase=closed` +
   *   `metadata.companionInterlude.toScene === null` + `status='awaiting_choice'`。
   * 排序/上限/游戏时间窗/时效精筛**照原读口同法**（`gameHoursBetween` + `PendingState.chenOf/isExpired`）。
   * ★JS 侧再严格复核一遍：mock 世界/索引差异下也不让"老幕间（toScene 为字符串）"混进来。
   * ★本方法内**不得**出现任何现实时间字段（源码钉 `movement-ui-wiring.test.js:234` 的 +3000 字负断言）。
   *
   * @param {Object} p
   * @param {String} p.gameId · {String} p.saveId
   * @param {Object|null} p.gameTime 存档当前游戏时间（窗口基准·必需；缺 ⇒ null）
   * @param {Number} [p.windowHours] 窗口辰数（缺省 1 辰·与路由常量同值）
   * @param {Number} [p.limit] 候选扫描上限（安全超集·非窗内判定）
   * @returns {Promise<Object|null>} 空场景已封对话珠（lean）；解析不到 ⇒ null（调用方回 409 旧文案）
   */
  static async resolveInviteFollowDialogueBead({ gameId, saveId, gameTime = null, windowHours = 1, limit = 200 } = {}) {
    if (!gameId || !saveId) return null;
    let enabled = false;
    try { enabled = require('./inviteMarker').isEnabled(); } catch (_) { enabled = false; }
    if (!enabled) return null;
    const win = Number.isFinite(Number(windowHours)) && Number(windowHours) > 0 ? Number(windowHours) : 1;
    const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Number(limit) : 200;

    const candidates = await ChronicleV2.find({
      gameId,
      saveId,
      eventType: 'dialogue',
      'vrc.dialogue_meta.phase': DIALOGUE_PHASE.CLOSED,
      // null 在此语义 = 显式 null 或键缺；再由下方 JS 严格复核（toScene 必须**严格为 null**）
      'metadata.companionInterlude.toScene': null,
      'metadata.companionInterlude.status': 'awaiting_choice'
    }).sort({
      'spacetime.origin': -1, 'spacetime.epoch': -1, 'spacetime.cycle': -1, 'spacetime.era': -1,
      'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1
    }).limit(cap).lean();

    if (!Array.isArray(candidates) || candidates.length === 0) return null;
    const nowChen = PendingState.chenOf(gameTime);
    let best = null;
    let bestDelta = null;
    for (const bead of candidates) {
      // JS 严格复核（只认"空场景 + 待答复"的幕间；老幕间 toScene 为字符串 ⇒ 排除）
      const interlude = bead?.metadata?.companionInterlude || null;
      if (!interlude || interlude.status !== 'awaiting_choice' || interlude.toScene !== null) continue;
      if (String(bead?.vrc?.dialogue_meta?.phase || '') !== DIALOGUE_PHASE.CLOSED) continue;
      const delta = this.gameHoursBetween(gameTime, bead?.spacetime);
      if (delta === null) continue;              // 珠无游戏时间 ⇒ 不参与（宁缺毋滥）
      if (delta < -1e-6) continue;               // 晚于当前存档时间 ⇒ 不当"去向"
      if (delta > win + 1e-6) continue;          // 窗外（游戏轴）⇒ 不命中
      if (PendingState.isExpired(bead?.vrc?.dialogue_meta?.pendingDestination, nowChen)) continue;
      if (bestDelta === null || delta < bestDelta) { best = bead; bestDelta = delta; }
    }
    return best;
  }

  /**
   * ★P2-C（P1 行4）· 按 entryId 精确取**对话珠**（路由不再直接 `ChronicleV2.findOne`）
   * @returns {Promise<Object|null>}
   */
  static async getDialogueBeadById({ gameId, saveId, entryId } = {}) {
    if (!entryId) return null;
    const query = { entryId: String(entryId) };
    if (gameId) query.gameId = gameId;
    if (saveId) query.saveId = saveId;
    try {
      return await ChronicleV2.findOne(query).lean();
    } catch (e) {
      Logger.warn('[DialogueBeadService.getDialogueBeadById] 读对话珠失败:', e.message);
      return null;
    }
  }

  /**
   * ★P2-C（QIXI-20261021 · P1 行3/Y-16）· **出发锚单读口**
   *
   * 做什么：读「最近一颗对话共享珠」（`ownerType='scene'` / `eventType='dialogue'`），
   *   把它投影成移动珠开程时要落库的出发锚。**只读一次**（可用 `dialogueBead`/`dialogueBeadId`
   *   复用调用方手里已有的珠，避免第二遍查库）。
   *
   * ★fromScene 一律取**对话珠的 `spacetime.sceneId`**（= 玩家刚聊完的场景），
   *   **绝不**用移动珠的 `movementMeta.startScene`（NPC 权威起点，可能不是玩家聊完的地方）。
   * ★无对话珠 ⇒ 返回 null（**无锚不编**；调用方不写 `metadata.departureAnchor`）。
   * ★`pendingDestination`=AI 意向 / `actualDestination`=实际去向（K-9：两者可不等，都存；Y-16）。
   * ★`mood` 只从对话珠**既有情绪字段**取（`vrc.characters[].base_emotion` / `reflection.observerMood`），
   *   取不到 ⇒ null（不编）。
   *
   * @param {Object} p
   * @param {String} p.gameId · {String} p.saveId
   * @param {Object|null} [p.dialogueBead] 已读到的对话共享珠（优先，零查库）
   * @param {String|null} [p.dialogueBeadId] 指定对话珠 entryId（次优先，一次查库）
   * @param {String|null} [p.sceneId] 场景过滤（缺省不过滤；`/open` 传玩家当前场景）
   * @param {Boolean} [p.allowOpen] 允许 `phase='open'` 的对话珠（`/invite` 在 closeDialogue 之前调用）
   * @param {Object|null} [p.gameTime] 存档游戏时间（透传进锚）
   * @param {String|null} [p.toScene] 移动终点（= `endScene`）
   * @param {String|null} [p.actualDestination] 实际去向（缺省 = toScene / pendingDestination.sceneId）
   * @returns {Promise<Object|null>} 出发锚（形状见实现）；无对话珠/缺 fromScene ⇒ null
   */
  static async getDepartureAnchor({
    gameId, saveId, dialogueBead = null, dialogueBeadId = null,
    sceneId = null, allowOpen = false, gameTime = null,
    toScene = null, actualDestination = null
  } = {}) {
    if (!gameId || !saveId) return null;
    let bead = dialogueBead || null;
    if (!bead && dialogueBeadId) {
      try {
        bead = await ChronicleV2.findOne({
          gameId,
          saveId,
          ownerType: 'scene',
          eventType: 'dialogue',
          entryId: String(dialogueBeadId)
        }).lean();
      } catch (e) {
        Logger.warn('[DialogueBeadService.getDepartureAnchor] 按 id 读对话珠失败（无锚）:', e.message);
        bead = null;
      }
    }
    if (!bead) {
      try {
        const query = {
          gameId,
          saveId,
          ownerType: 'scene',
          eventType: 'dialogue',
          // ★★P3-C（P3 反核发现·P1）：`allowOpen` 必须含 **append** —— 真库相位是
          //   `open`（第 0 轮）/`append`（第 1 轮起，`appendRound:827` 把共享珠改成 append）/
          //   `closed`。旧写法只认 open/closed ⇒ **进行中的多轮对话（append）取不到锚**
          //   ——而 `/invite` 的 `allowOpen` 正是为"对话还没封就邀同行"设的（P2-C 目的场景）。
          'vrc.dialogue_meta.phase': allowOpen
            ? { $in: [DIALOGUE_PHASE.OPEN, DIALOGUE_PHASE.APPEND, DIALOGUE_PHASE.CLOSED] }
            : DIALOGUE_PHASE.CLOSED
        };
        if (sceneId) query['spacetime.sceneId'] = String(sceneId);
        bead = await ChronicleV2.findOne(query).sort({
          'spacetime.origin': -1, 'spacetime.epoch': -1, 'spacetime.cycle': -1, 'spacetime.era': -1,
          'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1,
          createdAt: -1
        }).lean();
      } catch (e) {
        Logger.warn('[DialogueBeadService.getDepartureAnchor] 读最近对话珠失败（无锚）:', e.message);
        bead = null;
      }
    }
    const anchor = this.composeDepartureAnchor(bead, { gameTime, toScene, actualDestination });
    if (anchor && anchor.fromScene) {
      // ★展示名：异步 resolve（与 warm 同 gameId 命名空间）；失败只留空（不编）
      try {
        const SceneNameResolver = require('./sceneNameResolver');
        anchor.fromSceneName = await SceneNameResolver.resolve(gameId, anchor.fromScene);
      } catch (_) { /* 名称缺失不放弃锚（fromScene 是锚的本体） */ }
    }
    return anchor;
  }

  /**
   * ★P2-C · 由对话珠**纯投影**出发锚（可单测；不查库、不编造）
   *
   * 形状（Y-16：意向/实际都存；P1 行3 + lead 令）：
   * `{fromScene, fromSceneName, toScene, endScene, participants:[{id,name}],
   *   lastDialogueBeadId, lastDialogueSummary, pendingDestination, actualDestination,
   *   mood, gameTime, at}`
   *
   * @param {Object|null} bead 对话共享珠（lean 文档）
   * @returns {Object|null}
   */
  static composeDepartureAnchor(bead, { gameTime = null, toScene = null, actualDestination = null } = {}) {
    if (!bead || typeof bead !== 'object') return null;
    const fromScene = String(bead?.spacetime?.sceneId || bead?.sceneId || '');
    const lastDialogueBeadId = bead.entryId || null;
    if (!fromScene || !lastDialogueBeadId) return null;   // 无对话珠/无场景 ⇒ 无锚不编

    const dialogueMeta = (bead.vrc && bead.vrc.dialogue_meta) || {};
    const segments = Array.isArray(dialogueMeta.segments) ? dialogueMeta.segments : [];
    const lastSeg = segments.length ? segments[segments.length - 1] : null;
    const rawSummary = String(
      (lastSeg && lastSeg.text) || bead.summary || ''
    ).replace(/\s*\n+\s*/g, ' ').trim();
    const lastDialogueSummary = rawSummary ? rawSummary.slice(0, 120) : '';

    // participants：对话珠顶层是 NPC（K-2，不含玩家）+ ownerId（玩家自己）。
    //   姓名只从**珠上已有**的 vrc.characters / segments 取；取不到留空（不编）。
    const nameById = new Map();
    const vrcChars = Array.isArray(bead.vrc && bead.vrc.characters) ? bead.vrc.characters : [];
    for (const c of vrcChars) {
      const cid = c && (c.characterId || c.id);
      if (cid && c.name) nameById.set(String(cid), String(c.name));
    }
    for (const seg of segments) {
      const sid = seg && seg.speakerId;
      const sname = seg && seg.speakerName;
      if (sid && sname && !nameById.has(String(sid))) nameById.set(String(sid), String(sname));
    }
    const participantIds = [];
    // ★对话共享珠的 `ownerType='scene'`（ownerId=场景），**不是**玩家 ⇒ 玩家身份取数两处：
    //   ① `encounter.observerId`（角色珠有；共享珠**生产上没有** encounter——openDialogue/appendRound
    //      的共享珠 payload 均不带该字段，只有 `_spawnCharacterBead` 等角色珠带）；
    //   ② **`bead.userId`**（`chronicleService._buildBead:246` 从 `data.userId` 透传；共享珠
    //      `openDialogue` 就传了 `userId || null`）⇒ 共享珠在**没有 encounter** 时也能认出玩家。
    //   两处都取不到 ⇒ 不硬塞（宁缺勿编）。
    const ownerType = String(bead.ownerType || '');
    const ownerId = bead.ownerId ? String(bead.ownerId) : '';
    const encounter = (bead.encounter && typeof bead.encounter === 'object') ? bead.encounter : {};
    const playerId = (encounter.observerType === 'player' && encounter.observerId && encounter.observerId !== 'anonymous')
      ? String(encounter.observerId)
      : ((bead.userId && String(bead.userId)) || (ownerType === 'player' ? ownerId : ''));
    if (playerId) participantIds.push(playerId);   // 玩家在前
    for (const p of (Array.isArray(bead.participants) ? bead.participants : [])) {
      const pid = String(p || '');
      if (pid && !participantIds.includes(pid)) participantIds.push(pid);
    }
    const participants = participantIds.map(id => ({
      id,
      name: (playerId && id === playerId) ? '玩家' : (nameById.get(id) || '')
    }));

    const pendingDestination = (dialogueMeta.pendingDestination && typeof dialogueMeta.pendingDestination === 'object')
      ? {
        sceneId: dialogueMeta.pendingDestination.sceneId || null,
        summary: dialogueMeta.pendingDestination.summary || '',
        targetCharacterId: dialogueMeta.pendingDestination.targetCharacterId ?? null
      }
      : null;

    // mood：只读既有情绪字段；都空 ⇒ null（不编）
    let mood = null;
    const firstChar = vrcChars.find(c => c && String(c.base_emotion || '').trim());
    if (firstChar) mood = String(firstChar.base_emotion).trim();
    if (!mood && bead.reflection && String(bead.reflection.observerMood || '').trim()) {
      mood = String(bead.reflection.observerMood).trim();
    }
    if (!mood) mood = null;

    const target = String(toScene || actualDestination || (pendingDestination && pendingDestination.sceneId) || '');
    return {
      fromScene,
      fromSceneName: '',            // 由 getDepartureAnchor 异步补；纯投影不查库
      toScene: target || null,
      endScene: target || null,
      participants,
      lastDialogueBeadId,
      lastDialogueSummary,
      pendingDestination,
      actualDestination: actualDestination || target || null,
      mood,
      gameTime: gameTime || bead.spacetime || null,
      at: new Date().toISOString()
    };
  }

  /**
   * TD-QIANLONG-YAOFACE-Q2（2026-09-06 雷定音·可复用前置判断）：
   * 是否有"未关闭的对话辰珠（进入过对话珠子）"——非所有移动/推进都该封珠·只有进入过对话珠子
   * （有 open 对话珠）才会产生封珠问题。移动/推进前用此判断·有 open 珠才调 closeDialogue·
   * 没进过对话的移动/推进零副作用（不必每次都查库封珠）。后续"移动/推进是否封珠"复用此判断。
   * @returns {Promise<Boolean>} 有 open 对话珠（sharedBead 或 characterBeads 任一）则 true
   */
  static async hasOpenDialogue(gameId, saveId) {
    const { sharedBead, characterBeads } = await this.findOpenDialogueBeads(gameId, saveId);
    return !!(sharedBead || (characterBeads && characterBeads.size > 0));
  }

  /**
   * P3-CB：展开观外 offstage 移动珠（潜龙→见龙）
   *
   * 对话珠闭后 NPC 位置变更时，优先查找并展开 EvolutionEngine/rule-move 已生成的
   * metadata.offstage=true 移动珠，而非重复造珠。
   *
   * ★★A0（QIXI-B2 · 行9）· 本函数是**角色移动珠的唯一写者**（封珠收口只传参、不再另写）：
   *   新增 `sharedMovementBeadId/sharedSegments/characterAnchor/playerBeadId/participants`
   *   五个**可选**形参 —— 缺省时旧语义**逐字不变**（`dialogue-skip-offstage` V4 回归底线）。
   *   给了 `playerBeadId+sharedMovementBeadId` 时走"同程珠"路径：
   *     ① **先 adopt 已有同程珠**（幂等键 `metadata.sourceMovementBeadId = playerBeadId`，
   *        Y-13 口径，**不**照 TD 的 `findOneAndUpdate upsert` 字面）；
   *     ② 再按既有 offstage find → update；
   *     ③ 最后才 fallback `recordMovement`（仍只有这一处调它）。
   *   ⇒ 同一玩家珠封两次：角色珠**数量不变**、链接一致。
   *
   * @param {Object} params
   * @returns {Promise<{ expanded: boolean, entryId: string|null, fallback: boolean }>}
   */
  static async expandOffstageMovement({
    gameId,
    saveId,
    characterId,
    fromScene,
    toScene,
    gameTime,
    npcMovementMeta = null,
    includePlayer = false,
    playerId = null,
    // ★TD-20261018-MOVESTATE P1-b：凝缩态要把过渡文本写成「上一颗场景珠」的末尾附言。
    //   封珠路径手里就有**刚封的那颗角色珠**——那就是逐字的「上一颗」，显式传入最准
    //   （回查同场景最近一颗可能张冠李戴到同场的别的角色）。缺省 null ⇒ 引擎回查兜底。
    appendToBeadId = null,
    // ★INV-6/T3：这一笔位移的**来路**（平键两格）——调用方手里有什么就传什么；
    //   都不传 ⇒ 由 appendToBeadId 兜底为 `bead`；仍无 ⇒ engine 落 `'unknown'`（显式，不静默）。
    originType = null,
    originId = null,
    // ══════════════════════════════════════════════════════════════════════
    // ★★A0（QIXI-B2 · 行9）：封珠收口传入的"三面珠"链接与共享内容
    //   —— 五个都缺省 ⇒ 旧语义（closeDialogue 自动展开）逐字不变。
    // ══════════════════════════════════════════════════════════════════════
    /** 共享珠 entryId（`ownerType='scene'` / `ownerId=endScene`）；与本函数同程 */
    sharedMovementBeadId = null,
    /** 共享珠的 segments（**逐字复制**到角色珠 `movementMeta.segments`，S2 锚）*/
    sharedSegments = null,
    /** 角色锚（与对话角色珠同形：characterId/characterName/hexagram/hexagramName）*/
    characterAnchor = null,
    /** 玩家珠 entryId —— A0 幂等键的锚（`metadata.sourceMovementBeadId`）*/
    playerBeadId = null,
    /** 同行者全量（含玩家 · Y-15：`movementMeta.participants` 权威）*/
    participants = null,
    /** ★P2-B.1（偏差 4）：玩家珠的 `movementMeta.isIncomplete`（早结束 ⇒ 角色珠同值，不许无条件 false）*/
    sharedIsIncomplete = null,
    /**
     * ★★G2.5-B1（P1 §一 B1-5）：变爻态传播（**缺省 false ⇒ 旧 closeDialogue 自动展开零变化**）。
     * 只在 true 时写 `metadata.consolidationBlocked`；派生珠据此与玩家/共享珠一致，
     * C1 角色面凝练跳过。
     */
    consolidationBlocked = false
  }) {
    if (!gameId || !saveId || !characterId || !fromScene || !toScene) {
      Logger.warn('[DialogueBeadService.expandOffstageMovement] 缺少必要参数');
      return { expanded: false, entryId: null, fallback: false };
    }
    // ★A0：走同程珠路径的判据（两个键都在）——缺任一 ⇒ 旧路径（不半套）
    const a0Linked = !!(playerBeadId && sharedMovementBeadId);
    const a0Segments = (a0Linked && Array.isArray(sharedSegments) && sharedSegments.length)
      ? sharedSegments
      : null;

    try {
      // ══════════════════════════════════════════════════════════════════
      // ★★TD-20261018-MOVESTATE P1-a · 象态判定（唯一实现：`deriveMovementState`）
      //
      // 为什么在展开/建珠之前判：凝缩态（同卦位移）**不建独立辰珠**（`元册 21:135`），
      //   判定结果直接决定走哪条路；也避免为一段"一笔淡墨"去查 offstage 珠、跑模板与落库。
      // ★缺卦边界：`deriveMovementState` 缺卦返回 flow（保守）⇒ 照常展开/建珠，不会崩。
      // ★A0：同程珠路径**不**走凝缩分支 —— 玩家珠存在本身已证明这一程不是凝缩态
      //   （凝缩态在 `createCompanionMovement`/`openMovementBead` 分叉时根本不建玩家珠）；
      //   否则"共享珠已建、角色珠不建"会让三面珠缺一角（S1 假红）。
      // ══════════════════════════════════════════════════════════════════
      const movementState = await MovementBeadEngine.deriveMovementState({ fromScene, toScene, gameId });

      // ── 凝缩态：不建珠，把过渡文本追加到上一颗场景珠的 flesh（`元册 21:136`）──
      if (movementState.state === 'condensed' && !a0Linked) {
        const appended = await MovementBeadEngine.appendCondensedMoveToSceneBead({
          gameId,
          saveId,
          fromScene,
          toScene,
          ownerType: 'character',
          ownerId: characterId,
          appendToBeadId,
          // ★INV-6/T3 来路：凝缩位移记"哪颗珠让它发生"（调用方显式给；否则由 appendToBeadId 兜底）
          originType: originType || (appendToBeadId ? 'bead' : null),
          originId: originId || appendToBeadId || null,
          // ★TD-20261019-MOVESTATE P2：二级回退的**游戏时窗基准**（宿主必须在最近 12 辰内）。
          //   本函数从 closeDialogue 拿到 `actualGameTime`（= saveData.worldState.gameTime）⇒ 原样下传。
          //   ★显式宿主（appendToBeadId，刚封的角色珠）不受时窗限制；窗只管"存档级回退"那一层。
          gameTime,
          // ★C2-2/Y-C3：同行者随 trail 落账（角色珠路径：她 + 条件包含玩家；名字有锚时快照）
          participants: [characterId, ...(includePlayer && playerId ? [playerId] : [])],
          characterNames: (characterAnchor && characterAnchor.characterName)
            ? { [String(characterId)]: String(characterAnchor.characterName) }
            : null
        });
        Logger.info(`[DialogueBeadService] 凝缩态观外移动不建珠: ${fromScene} → ${toScene} 宿主=${appended.beadEntryId || '-'} 落=${appended.appended}`);
        // `fallback:false` 且 `expanded:false` = 「没有发生任何建珠/展开」，不是失败；
        // `condensed:true` 让调用方（closeDialogue）可辨象态，不必反推。
        return {
          expanded: false,
          entryId: null,
          fallback: false,
          condensed: true,
          appendedTo: appended.beadEntryId || null,
          appended: !!appended.appended
        };
      }

      // ══════════════════════════════════════════════════════════════════
      // 0) ★A0：**先 adopt 已有同程珠**（B2-7 / Y-13）
      //   ★★P2-B.1（P3 偏差 1）· **去掉 10 分钟墙钟启发式**（真库已复现误采纳并覆盖非本程珠）。
      //   adopt 只认**确定性键**（任一命中即本程）：
      //     ① `metadata.sourceMovementBeadId === 本程玩家珠`
      //     ② `metadata.sharedMovementBeadId === 本程共享珠`
      //   无键的"已展开"珠（如 closeDialogue 旧路径产出的）只有在
      //   **同 from + 同 to + 同 participants（逐字集合）+ 同辰窗** 四样都能证明时才 adopt；
      //   证明不了 ⇒ **宁新建**（双珠是可见偏差，误采纳是**改写别人的珠**——两害取轻）。
      //   ★旧 offstage 未展开珠的既有查询（`offstage:true && expandedAt 缺`）保留。
      // ══════════════════════════════════════════════════════════════════
      let existing = null;
      if (a0Linked) {
        existing = await ChronicleV2.findOne({
          gameId,
          saveId,
          ownerType: 'character',
          ownerId: characterId,
          eventType: 'move',
          $or: [
            { 'metadata.sourceMovementBeadId': String(playerBeadId) },
            { 'metadata.sharedMovementBeadId': String(sharedMovementBeadId) }
          ]
        }).sort({ createdAt: -1, _id: -1 }).lean();
        if (!existing && gameTime) {
          // 无键已展开珠：四样全等才证明"就是本程"（不含任何墙钟窗口）
          const wantParticipants = [...new Set(
            (Array.isArray(participants) && participants.length
              ? participants
              : [playerBeadId, characterId, ...(Array.isArray(participants) ? participants : [])]
            ).map(p => String(p || '')).filter(Boolean)
          )].sort();
          const candidates = await ChronicleV2.find({
            gameId,
            saveId,
            ownerType: 'character',
            ownerId: characterId,
            eventType: 'move',
            'metadata.offstage': false,
            'metadata.expandedAt': { $exists: true },
            'metadata.sourceMovementBeadId': { $exists: false },
            'metadata.sharedMovementBeadId': { $exists: false },
            'movementMeta.startScene': fromScene,
            'movementMeta.endScene': toScene,
            'spacetime.sceneId': toScene,
            'spacetime.year': gameTime.year,
            'spacetime.month': gameTime.month,
            'spacetime.day': gameTime.day,
            'spacetime.hour': gameTime.hour
          }).sort({ createdAt: -1, _id: -1 }).limit(5).lean();
          const norm = (list) => [...new Set((Array.isArray(list) ? list : []).map(p => String(p || '')).filter(Boolean))].sort();
          existing = (candidates || []).find(c => {
            const got = norm(c && c.movementMeta && c.movementMeta.participants);
            return got.length === wantParticipants.length
              && got.every((id, i) => id === wantParticipants[i]);
          }) || null;
        }
      }

      // 1) 查找该 NPC 最近的未展开 offstage 移动珠，且目标位置匹配（既有路径；A0 adopt 优先）
      const offstageBead = existing || await ChronicleV2.findOne({
        gameId,
        saveId,
        ownerType: 'character',
        ownerId: characterId,
        eventType: 'move',
        'metadata.offstage': true,
        'metadata.expandedAt': { $exists: false },
        'spacetime.sceneId': toScene
      }).sort({ createdAt: -1, _id: -1 }).lean();

      // 2) 构建 movementMeta（复用 MovementBeadEngine）
      // ★P1-a 收敛：原为硬编码 `isCondensed: false`。这里按**象态判定**取值；
      //   走得到本行的一定为 flow（凝缩态已在上方分叉返回），所以恒 false ——
      //   但它是"由判据算出来的 false"：若哪天分支被挪走，这里不会替错误的象态背书。
      // ★A0：给了 `sharedSegments` ⇒ `movementMeta.segments` **逐字复制共享珠**（S2 锚），
      //   并覆盖 breathCount/maxBreaths —— 引擎按"单主体估算息数"会截断 9 息长程，
      //   若照抄会丢她的这一程（Q-E 甲要求"复制 segments"）。
      const built = await MovementBeadEngine.buildMovementMeta({
        fromScene,
        toScene,
        entities: [{ id: characterId }],
        gameTime,
        isCondensed: movementState.state === 'condensed',
        subjectName: '',
        gameId,
        // ★A0：把共享 segments 交给引擎（它只用来归一 breathIndex/结构，最终以 override 为准）
        ...(a0Segments ? { segments: a0Segments } : {})
      });
      let movementMeta = built.movementMeta;
      if (a0Linked) {
        // ★★P2-B.1（P3 偏差 4）：`isIncomplete` **复制玩家珠**（早结束 ⇒ 角色珠同值）。
        //   改前这里恒 false，与"玩家珠/共享珠 isIncomplete=true"语义冲突（P3 深比较已确认）。
        //   缺省 null ⇒ false（不是本程早结束；非 A0 旧路径仍走引擎口径，不受影响）。
        movementMeta = { ...movementMeta, isIncomplete: sharedIsIncomplete === true };
      }
      if (a0Segments) {
        const segs = a0Segments.map((s, idx) => ({
          ...s,
          breathIndex: Number(s && s.breathIndex) || (idx + 1)
        }));
        movementMeta = {
          ...movementMeta,
          maxBreaths: Math.min(Math.max(segs.length, 1), 9),
          breathCount: Math.min(Math.max(segs.length, 1), 9),
          participants: [],
          segments: segs,
          isCondensed: false,
          // ★不照抄引擎的 isIncomplete（它按单主体估算息数算，长程会假截断）；
          //   真值只来自玩家珠（上面 `a0Linked` 那一行）。
          isIncomplete: sharedIsIncomplete === true
        };
      }

      // ★P1-c：本函数有**两条**写入路（展开既有珠 = update / 未找到 = recordMovement），
      //   两条都要带象，否则"观外"这条路一半有象一半没象。构造收口在引擎的 `_buildMovementYaoProfile`。
      const movementYaoProfile = MovementBeadEngine._buildMovementYaoProfile('character', movementState);

      // 同行钩子：玩家纳入 participants；★A0 以传入的全量名单为准（Y-15）
      let movementParticipants = [...movementMeta.participants];
      if (a0Linked && Array.isArray(participants) && participants.length) {
        movementParticipants = [...new Set(participants.map(p => String(p || '')).filter(Boolean))];
      } else if (includePlayer && playerId && !movementParticipants.includes(playerId)) {
        movementParticipants.push(playerId);
      }

      // ★A0 回链字段：全部落 `metadata.*`（K-1/K-8：顶层未声明会丢；movementMeta strict 不塞新键）。
      //   `characterAnchor` 例外：它是 chronicle-v2 **已声明**的顶层字段（对话角色珠同形、既有读侧
      //   直接读 `charBead.characterAnchor.characterName`）⇒ **顶层与 metadata 双写**（读兼容 + B2-9 口径）。
      const a0Metadata = a0Linked ? {
        'metadata.offstage': false,
        'metadata.expandedAt': new Date(),
        'metadata.sourceMovementBeadId': String(playerBeadId),
        'metadata.sharedMovementBeadId': String(sharedMovementBeadId),
        ...(characterAnchor ? { 'metadata.characterAnchor': characterAnchor } : {}),
        // ★★G2.5-B1（P1 B1-5）：变爻态传播（只在 true 时写键；缺省零变化）
        ...(consolidationBlocked ? { 'metadata.consolidationBlocked': true } : {})
      } : {
        'metadata.offstage': false,
        'metadata.expandedAt': new Date()
      };

      // 3) 找到 → 展开/回填既有珠（A0 adopt 也走这一支 = "已有珠只回填，不入封"）
      if (offstageBead) {
        const updatePayload = {
          ...a0Metadata,
          movementMeta: {
            ...movementMeta,
            participants: movementParticipants
          },
          flesh: movementMeta.segments.map(s => s.text).join('\n'),
          content: {
            type: 'movement',
            segments: movementMeta.segments
          },
          // ★P1-c：展开既有珠这条路也要有象（抵达卦）——否则她会永远进不了共振池
          yaoProfile: movementYaoProfile,
          ...(a0Linked && characterAnchor ? { characterAnchor } : {})
        };
        if (npcMovementMeta) {
          updatePayload.npcMovementMeta = npcMovementMeta;
        }

        await chronicleService.update(offstageBead.entryId, updatePayload);
        Logger.info(`[DialogueBeadService] 展开 offstage 移动珠: ${offstageBead.entryId} (${fromScene} → ${toScene})${a0Linked ? ' [A0 回填]' : ''}`);
        return { expanded: true, entryId: offstageBead.entryId, fallback: false, adopted: a0Linked };
      }

      // 4) 未找到 → fallback 生成新珠
      const fallbackBead = await MovementBeadEngine.recordMovement({
        fromScene,
        toScene,
        entities: [{ id: characterId }],
        gameId,
        saveId,
        gameTime,
        ownerType: 'character',
        ownerId: characterId,
        npcMovementMeta,
        segments: movementMeta.segments,
        // ★P1-c：象随珠走（抵达卦）；★P1-a：象态随写入口传入（引擎不再自己查场景表）
        movementState,
        isCondensed: movementState.state === 'condensed'
      });

      // ★A0：新建珠也要补链接/锚（`recordMovement` 不收这些键 —— 那是第二套写者的入口，
      //   本函数只做"落库后回填"，仍保持角色珠写者只有本函数一处）。
      if (a0Linked && fallbackBead?.entryId) {
        try {
          await chronicleService.update(fallbackBead.entryId, {
            ...a0Metadata,
            movementMeta: { ...movementMeta, participants: movementParticipants },
            flesh: movementMeta.segments.map(s => s.text).join('\n'),
            content: { type: 'movement', segments: movementMeta.segments },
            yaoProfile: movementYaoProfile,
            ...(characterAnchor ? { characterAnchor } : {})
          });
        } catch (e) {
          Logger.warn('[DialogueBeadService] A0 角色珠回填失败（珠已落·链接缺失）:', e.message);
        }
      }

      Logger.info(`[DialogueBeadService] 未找到 offstage 珠，fallback 生成移动珠: ${fallbackBead?.entryId} (${fromScene} → ${toScene})`);
      return { expanded: false, entryId: fallbackBead?.entryId || null, fallback: true, adopted: false };

    } catch (e) {
      Logger.error('[DialogueBeadService.expandOffstageMovement] 失败:', e.message);
      return { expanded: false, entryId: null, fallback: false };
    }
  }

  /**
   * 开珠：创建共享珠 + N 角色珠
   *
   * ★★G1C2A-REWORK（点②）：`initiator==='character'`（她先开口/到达当面说）⇒ 两颗珠都**创建即 `closed`**
   *   （一次性开场：不进 open 集合 ⇒ 不被续珠、不被 `autoCloseStaleDialogues` 扫到、**绝不走 `closeDialogue`**）；
   *   缺省（玩家链）⇒ 仍 `open`，形状逐字不变。
   */
  static async openDialogue({
    gameId,
    saveId,
    userId,
    spacetime,
    sceneId,
    presentCharacters = [],
    observationField = null,
    userMessage,
    aiResponse,
    speakers = [],
    celestial = null,
    vrc = null,
    prevBeadId = null,
    thoughtsByCharId = {}, // SPRINT-36-AITHOUGHT（TD-QMZ-003 P0）：思考层 thoughts 透传，角色珠感知接 ai_thought
    // ★★TD-20261125-GUANWAI-G1C2A（甲-1 · 件②）：**她先开口**（到达当面说）——**可选形参**
    //   · 缺省 `initiator='player'` / `line=''` ⇒ 下方每个 `isCharOpen ? … : …` 都取 else 侧
    //     = **改前逐字**（玩家开场链本仓最成熟的一条，零影响）；
    //   · `initiator==='character'` ⇒ 共享珠 `source='character'`、summary「她先开口：<line>」、
    //     participants=[她, player]、**不写 userMessage**（那是玩家侧字段）。
    initiator = 'player',
    line = '',
    // ★F-42 批7 · P1（2026-11-27）：本珠由哪条链产生（'scriptwriter'|'standard'）——
    //   封珠二次声明只审 scriptwriter；**必须由调用方显式给**，不猜。缺省 null ⇒ 不写（旧形状逐字不变）。
    directorMode = null,
    // ★★V-14 乙案 件3（令 §二 件3）：第 1 轮 AI 产物解析出的邀约意向（缺省 null ⇒ 不写标记、旧形状逐字不变）
    inviteIntent = null,
    // ★★MEMORY-SEG P2（Q-7 · P1 B-3 裁决·2026-12-13）：本轮「她记得的事」入选 entryId（只 id，≤12）。
    //   **additive 形参**：缺省 null ⇒ **不写键**（旧珠形状逐字不变——`dialogue-bead-service` 30 处调用
    //   缺省不写键是必红④的喂饱条件）；非空 ⇒ 在下面**同一个 metadata 写落**（不新增 updateOne）。
    memoryAnchors = null,
    // ★★TD-20261214-XUZHU-P2C · X-3/X-4（令 §一）：**续珠（跨珠续场）前因** —— additive 形参，
    //   **必须加在参数表末尾**（源码钉：`director-claims-audit.test.js:461-474` 的 `openDialogue` 形参正则）。
    //   形状 `{ prevBeadId: String, scopeCharacterIds: String[], deltaChen: Number }`；缺省 null ⇒ 旧形状逐字不变。
    //   ★★**不是** P2-CB 的 `prevBeadId`（悬置续启，`:759`）：那一义的写面（summary「(续)」/ `suspendedAt` /
    //     `metadata.dialoguePrevBeadId`）**一律不复用**（121 §六 同名消歧；P1 §〇 三处同名）——
    //     本义只落**新键** `metadata.continuationOf` + `metadata.presenceScope.inheritedFrom`。
    //   ★Q2 定音：新珠 `roundCount` 仍 0、`_buildSegments` **不带上一段**（下面两处均未动）。
    continuation = null,
    // ★TD-20261226-GA1-OBSERVE：来源细分标（additive 尾参，缺省 null ⇒ 旧形状不写键）
    dialogueChain = null
  }) {
    if (!gameId || !saveId) {
      Logger.warn('[DialogueBeadService.openDialogue] 缺少 gameId/saveId');
      return null;
    }

    const roundIndex = 0;
    const finalSpacetime = { ...spacetime, hourName: this._hourName(spacetime.hour) };
    const isResume = !!prevBeadId;

    // ★★TD-20261125-GUANWAI-G1C2A（件②）：她先开口的各形状（缺省 initiator='player' ⇒ 全部取 else 侧）
    const isCharOpen = String(initiator) === 'character';
    // ★★TD-20261125-GUANWAI-G1C2B（件①）：她先开口 = **一场只有一息的对话**（她一段台词，创建即封）。
    //   · 病：`roundCount` 恒取 `roundIndex`（=0，"开珠=第 0 息"的玩家链语义）⇒ 她开场珠
    //     `vrc.dialogue_meta.roundCount=0` ⇒ 聚合器 `totalRounds=0`、导演面渲染「已封珠·**0息**」
    //     （实际读到 1 段，观感自相矛盾）。
    //   · 药：`isCharOpen` 时**共享珠与角色珠**同落 `1`；`roundIndex` 原样保留 ⇒ 玩家链逐字不变。
    //   · ★零 schema：只填既有字段（`vrc.dialogue_meta.roundCount` / `metadata.dialogueRoundCount`）。
    const roundCountForBead = isCharOpen ? 1 : roundIndex;
    // ★★TD-20261125-GUANWAI-G1C2A-REWORK（P3 打回·点②）：她开场珠**创建即封**（一次性）
    //   · 病（上一轮）：开珠落 `open` ⇒ ① 下一轮玩家对话会把它当"当前对话"续进去（她的一句开场
    //     变成一场对话的地基）；② `autoCloseStaleDialogues`（闲置 30 分钟）扫到它还会走
    //     `closeDialogue` ⇒ **`TimeEngine.advance(…, 1)` 推进 1 辰**（她一句到达台词偷走一个时辰）。
    //   · 药：`initiator==='character'` 时**共享珠与角色珠**的 phase 一律落 `closed`，
    //     于是 `findOpenDialogueBeads` / `autoCloseStaleDialogues`（判据都是 `phase != closed`）
    //     **永远取不到它** ⇒ 也就**绝不经过 `closeDialogue`**（不推辰、不封珠副作用、不凝练）。
    //   · ★缺省（玩家链）⇒ 仍 `open`：形状逐字不变（反事实锚 C2a-6 仍绿）。
    const openPhase = isCharOpen ? DIALOGUE_PHASE.CLOSED : DIALOGUE_PHASE.OPEN;
    const initLine = String(line == null ? '' : line);
    const herFirst = isCharOpen ? (presentCharacters[0] || null) : null;
    const herFirstId = herFirst ? String(herFirst._id?.toString?.() || herFirst.id || '') : '';
    const herFirstName = String((herFirst && herFirst.name) || '她');
    const openSummary = isCharOpen
      ? `她先开口：${initLine}`
      : `${isResume ? '对话续启' : '对话开启'}：${userMessage.substring(0, 80)}${isResume ? ' (续)' : ''}`;
    const openParticipants = this._collectParticipantIds(presentCharacters);
    if (isCharOpen && !openParticipants.includes('player')) openParticipants.push('player');
    // ★★V-19 P2c · X-3/X-4（令 §一）：续珠前因与**继承在册名单**（调用方显式给，服务内不猜 — P1 §5.1）。
    //   · 缺省 `continuation=null` ⇒ 两键均**不写**（旧珠形状逐字不变）；
    //   · 名单缺省兜本珠 `openParticipants`（= 本珠锚的同一份在册清单，不另造判据）。
    const continuationPrevId = (continuation && typeof continuation === 'object' && !Array.isArray(continuation)
      && continuation.prevBeadId)
      ? String(continuation.prevBeadId) : '';
    const continuationScopeIds = (continuationPrevId && Array.isArray(continuation.scopeCharacterIds))
      ? continuation.scopeCharacterIds.map(x => String(x)).filter(Boolean) : [];
    const openSegments = isCharOpen
      ? [{ speakerId: herFirstId || 'character', speakerName: herFirstName, text: initLine }]
      : this._buildSegments(userMessage, aiResponse, speakers);
    // ★她先开口时 `userMessage` 恒为空串——只为让既有 helper（flesh/aura/感知）不炸；**不写玩家台词**
    const openUserMessage = isCharOpen ? '' : userMessage;
    const sharedUtterance = isCharOpen
      ? herFirstName
      : this._extractUtteranceTypes(userMessage, aiResponse, speakers);

    // 1) 共享珠：scene 视角，统筹客观对话
    // P2-CB：prevBeadId 存在表示这是续珠（悬置后恢复），共享珠 summary 带 (续) 标记
    const sharedBead = await chronicleService.record({
      gameId,
      saveId: saveId || '',
      userId: userId || null,
      layer: 1,
      layerType: 'hour',
      spacetime: finalSpacetime,
      sceneId,
      ownerType: 'scene',
      ownerId: sceneId || '',
      eventType: 'dialogue',
      summary: openSummary,
      flesh: isCharOpen
        ? `第0息\n她先开口：${initLine}`
        : this._buildSharedFlesh(roundIndex, userMessage, aiResponse, speakers),
      aura: this._extractAura(openUserMessage, aiResponse),
      narrativeDensity: 'flesh',
      source: isCharOpen ? 'character' : 'player',
      observationField: observationField || undefined,
      celestial,
      vrc: this._buildVrcDialogueMeta(vrc, {
        // ★G1C2A-REWORK 点②：她先开口 ⇒ closed（一次性）；缺省 ⇒ open（玩家链逐字不变）
        phase: openPhase,
        roundCount: roundCountForBead,
        maxRounds: 9,
        // P2-CB 悬置续珠：若 prevBeadId 存在，记录前因与恢复时间
        prevBeadId: prevBeadId || undefined,
        suspendedAt: isResume ? new Date() : undefined,
        utteranceTypes: [sharedUtterance],
        perceptions: [],
        segments: openSegments
      }),
      participants: openParticipants,
      // === 千目凝珠 Phase 3（TD-P3P1，2026-08-10 雷定音）：客观版本 hour 级写入 ===
      // 权威来源=dialogueBeadService 共享珠；顶层 summary/participants 双写 + 标 legacy 读兼容（总纲 §三.5 裁决-6）
      // day 级客观版本由 consolidationEngine 日珠承担（P1-3 另一写点）
      objective: {
        scene: sceneId || '',
        time: this._formatGameTime(finalSpacetime) || '',
        participants: openParticipants,
        summary: openSummary
      },
      metadata: {
        // ★G1C2A-REWORK 点②：与 vrc 相位同落（closed）——读 metadata.dialoguePhase 的消费端不许看到"open"
        dialoguePhase: openPhase,
        dialogueRoundCount: roundCountForBead,
        dialogueMaxRounds: 9,
        dialoguePrevBeadId: prevBeadId || null,
        // ★★V-19 P2c · X-3/X-4（additive·新键·**不复用**上面 `dialoguePrevBeadId` 的 P2-CB 语义）：
        //   `continuationOf` = 上一场共享珠 entryId（跨珠续场的前因，追溯用引用）；
        //   `presenceScope` = 本珠在册清单 + `inheritedFrom`（X-4：名单从上一珠带，只做追溯、不做第二写口）。
        //   ★缺省 `continuation=null` ⇒ **两键都不写**（旧珠形状逐字不变；反事实 XZ-4 反向锚）。
        ...(continuationPrevId ? {
          continuationOf: continuationPrevId,
          presenceScope: {
            characterIds: continuationScopeIds.length ? continuationScopeIds : openParticipants.slice(),
            sceneId: sceneId || '',
            inheritedFrom: continuationPrevId
          }
        } : {}),
        // ★★TD-20261125-GUANWAI-G1C2A（件②）：她先开口的珠带来源标（缺省不写 ⇒ 玩家链形状逐字不变）
        ...(isCharOpen ? { dialogueInitiator: 'character' } : {}),
        // ★F-42 批7 · P1：导演链标记（封珠二次声明只审 scriptwriter；缺省不写）
        ...(directorMode ? { directorMode: String(directorMode) } : {}),
        // ★TD-20261226-GA1-OBSERVE：来源细分标（scriptwriter / standard_single / standard_scene；缺省不写）
        ...(dialogueChain ? { dialogueChain: String(dialogueChain) } : {}),
        // ★★MEMORY-SEG P2（Q-7 · §8.5 药①）：本轮「她记得的事」实际入选的 entryId（**只 id，不存正文**）
        //   ——封珠审计 `buildMaterialPack` 按这批 id 回查珠 ⇒ 生成 `【她记得的事·本场已注入】` 素材段，
        //   防「导演说得对却被判无据 ⇒ taint ⇒ E7 自锁」。
        //   ★缺省不写键（旧珠形状逐字不变；必红④喂饱条件）。
        ...(Array.isArray(memoryAnchors) && memoryAnchors.length
          ? { memoryAnchors: memoryAnchors.map((x) => String(x)).filter(Boolean).slice(0, 12) }
          : {}),
        // TD-QMZ-1677FIX FIX-3：AI 响应截断标记（本轮纯后端标记，供观测台/凝练识别）
        ...(isTruncatedResponse(this._aiText(aiResponse)) ? { aiTruncated: true } : {})
      }
    });

    // ★★V-14 乙案 件4（令 §二 件4）· 调用点①：共享珠落库后**单写口**写邀请标记。
    //   本场角色面（此时角色珠 Map 尚未构造）⇒ 用 presentCharacters 的 id 集合判「本场角色」
    //   （与 `characterBeads.has(...)` 同语义；缺省 inviteIntent=null ⇒ 整段不执行，旧形状逐字不变）。
    //   ★边界：`isCharOpen`（她先开口珠，创建即 closed）**不写、不解析**——一次性珠不接邀请。
    if (inviteIntent && !isCharOpen) {
      const presentIdSet = new Set(presentCharacters
        .map(c => String(c._id?.toString?.() || c.id || ''))
        .filter(Boolean));
      await this._writeInviteMarker(sharedBead, presentIdSet, inviteIntent);
    }

    // 2) 角色珠：每个在场角色一颗，记录主观感知
    const characterBeads = new Map();
    for (const char of presentCharacters) {
      const charId = char._id?.toString?.() || char.id;
      if (!charId) continue;

      const perception = this._extractCharacterPerception(char, openUserMessage, aiResponse, speakers, thoughtsByCharId?.[charId] || null);
      const charState = null; // 调用方如需可传入
      const charYaoProfile = YaoProfileBuilder.fromCharacter(char, { charState });
      const charNorm = withDerivedObservationProtocol(normalizeCharacterData(char));

      // 从 observationField.npcField.composite 提取「她的在场卦」
      const npcComposite = observationField?.npcField?.composite || null;

      const bead = await chronicleService.record({
        gameId,
        saveId: saveId || '',
        userId: userId || null,
        layer: 1,
        layerType: 'hour',
        spacetime: finalSpacetime,
        sceneId,
        ownerType: 'character',
        ownerId: charId,
        eventType: 'dialogue',
        // ═══ TD-CB-P1B G1：角色珠关联共享珠 ═══
        // 从角色珠可追溯到共享珠（对话上下文），也方便 CharacterAgent 区分「她的珠」与「共享珠」
        dialogueBeadId: sharedBead?.entryId || null,
        // TD-QMZ-1677FIX FIX-2A：角色珠 summary 改存她的观法（不再携带玩家台词）
        // SPRINT-36-AITHOUGHT（TD-QMZ-003 P1）：ai_thought 存在时 summary 用「{角色}此刻：{present 前100字}」
        // 真实感知；thoughts 缺失时保持 FIX-2A「观法：」stub（兜底）。
        summary: perception?.source === 'ai_thought'
          ? `${char.name || '角色'}此刻：${this._perceptionText(perception).substring(0, 100)}`
          : `${char.name || '角色'}观法：${this._perceptionText(perception)}`,
        flesh: isCharOpen
          ? `第0息（${char.name || '角色'}视角）\n她先开口：${initLine}`
          : this._buildCharacterFlesh(char, roundIndex, userMessage, aiResponse, speakers),
        aura: this._extractAura(openUserMessage, aiResponse),
        narrativeDensity: 'flesh',
        source: 'ai',
        // ★★provenance（判10）：本轮给了她什么 —— 本批 = 她的 thoughts prompt 指纹（弱引用 thought-prompts.log）
        provenance: this._buildProvenance(thoughtsByCharId?.[charId] || null),
        yaoProfile: charYaoProfile || undefined,
        characterAnchor: {
          characterId: charId,
          characterName: char.name || '',
          hexagram: npcComposite?.upperTrigram && npcComposite?.lowerTrigram
            ? `${npcComposite.upperTrigram}上${npcComposite.lowerTrigram}下`
            : charNorm?.congenital?.hexagram?.upperTrigram || '',
          hexagramName: npcComposite?.name || getEffectiveHexagram(char) || '',
          hexagramSymbol: charNorm?.congenital?.hexagram?.symbol || '',
          observationProtocol: charNorm?.observationProtocol || undefined
        },
        encounter: {
          observerType: 'player',
          observerId: userId || 'anonymous',
          observerName: '玩家',
          interactionSummary: `与玩家的对话`
        },
        celestial,
        vrc: this._buildVrcDialogueMeta(vrc, {
          // ★G1C2A-REWORK 点②：角色珠同落（只封共享珠不封角色珠 ⇒ `findOpenDialogueBeads`
          //   的 characterBeads 仍取得到它，旧珠会污染下一场的"在场角色珠"快照）
          phase: openPhase,
          roundCount: roundCountForBead,
          maxRounds: 9,
          utteranceTypes: [],
          perceptions: [perception],
          segments: openSegments
        }),
        participants: openParticipants,
        metadata: {
          dialoguePhase: openPhase,
          dialogueRoundCount: roundCountForBead,
          dialogueMaxRounds: 9,
          // ═══ TD-CB-P1B G1：顶层冗余，便于查询 ═══
          dialogueSharedBeadId: sharedBead?.entryId || null,
          // ★F-42 批7 · P1：导演链标记（角色珠同落；缺省不写）
          ...(directorMode ? { directorMode: String(directorMode) } : {}),
          ...(dialogueChain ? { dialogueChain: String(dialogueChain) } : {})
        }
      });

      characterBeads.set(charId, bead);
    }

    // ★M18-4：开场主链 await 补写人锚（只写 presentCharacters；sceneId=形参）
    await require('./characterAnchorService').writePresenceAnchors({
      saveId,
      entries: presentCharacters.map(c => ({ characterId: String(c._id?.toString?.() || c.id || ''), name: c.name, sceneId: sceneId || '' })),
      source: '对话'
    });

    // ══════════════════════════════════════════════════════════════════════════
    // ★★TD-20261213-V19SCOPE-P2A · W-2（令 §二）：**开珠立入场锚**（V-19 scope · 只做 A）
    //   · 开关 `DIALOGUE_SCOPE` 为 kill switch（**缺省 on**，只有显式 off 才关）⇒ 关掉即整块不执行（旧路径逐字不变；A-1）。
    //   · **硬守卫 Q-4**：`openPhase === OPEN` 才立 —— 她先开口珠（`initiator='character'`）
    //     创建即 closed、**永不进 `closeDialogue`** ⇒ 立锚 = 永久锚（N-1 明禁）。
    //   · 参与者清单 = `openParticipants`（**不加不减**：玩家链本就不含 player；她先开口珠已被守卫排除 · N-4）。
    //   · 辰 = `finalSpacetime`（开珠辰）；场景 = 形参 `sceneId`。
    //   · 失败不阻断开珠（珠已落库不回滚）：anchorOnOpen 自己兜错 + 探针。
    // ══════════════════════════════════════════════════════════════════════════
    try {
      const DialogueScope = require('./dialogueScope');
      if (DialogueScope.isEnabled() && openPhase === DIALOGUE_PHASE.OPEN) {
        await DialogueScope.anchorOnOpen({
          saveId,
          sceneId: sceneId || '',
          gameTime: finalSpacetime,
          characterIds: openParticipants,
          beadEntryId: sharedBead?.entryId || null,
          openPhase
        });
      }
    } catch (e) {
      Logger.warn('[DialogueBeadService.openDialogue] scope 立锚失败（不阻断开珠）:', e && e.message);
    }

    // ★★2026-10-26（留痕格② · TD-20261026-VOICE-TRACE 问二 · 雷裁甲）：
    //   ★信→回话的因果链：若本次对话的**在场角色**里有**最近未读的传音**（同 threadId），
    //   ★在这颗对话珠上写 `replyToMessageId`（指向那颗传音珠的 `entryId`）。
    //   ★**后补**（`_buildBead` 不透传自定义字段 ⇒ 珠创建后再 update）。
    try {
      const presentIds = presentCharacters.map(c => String(c._id || c.id || ''));
      // ★★TD-20261125-GUANWAI-G1C2A-REWORK（P3 打回·点①）：**她先开口 ≠ 回话**。
      //   · 病（上一轮）：原逻辑"场里有未读传音 ⇒ 这颗对话珠是回话"——她到达后说的第一句是**开场**，
      //     与那封未读信没有因果 ⇒ 照挂 `replyToMessageId` 就是**凭空造一条"她回了我那封信"的假链**
      //     （留痕格② 读侧 / voiceChain 都会当真，因果账被污染）。
      //   · 药：`initiator==='character'` ⇒ **整块不执行**（无 update、无 `传音-回话链` 针、无 logReply）。
      //   · ★缺省（玩家链）⇒ 逐字不变（`!isCharOpen` 恒真）。
      if (!isCharOpen && presentIds.length > 0) {
        // ★TD-20261228-VOICE-TIMESEQ（Q2 甲案）：未读回话链补**到达门 + 24 辰时间窗 + 按到达辰排序**。
        //   病：原查询只滤 `read:false` 按现实 `createdAt` 排——无到达门（提前链未达信）、无时间窗
        //   （把两个月前一直未读的旧信挂到今天的对话上）；3516 实测 3月2日 信 `read=false` 躺了 67 游戏日。
        //   ★不动 `ownerId`/`isCharOpen`/`replyToMessageId` 方向与落键契约（守既有 `传音-回话链` 测试）。
        const UNREAD_REPLY_WINDOW_CHEN = 24;
        const PA = require('./characterPositionAuthority');
        const gtForGate = (sharedBead && sharedBead.spacetime) || (typeof gameTime !== 'undefined' ? gameTime : null);
        const nowChenForReply = PA.chenIndex(gtForGate);
        let recentUnread = null;
        if (nowChenForReply != null) {
          recentUnread = await ChronicleV2.findOne({
            gameId, saveId,
            eventType: 'message',
            'messageMeta.read': false,
            'messageMeta.channel': 'token',
            'messageMeta.arriveAtChen': { $gte: nowChenForReply - UNREAD_REPLY_WINDOW_CHEN, $lte: nowChenForReply },
            ownerId: { $in: presentIds },
          }).sort({ 'messageMeta.arriveAtChen': -1, _id: -1 }).lean();
        } else {
          try {
            require('../utils/probeLogger').probe('传音-回话链-时序闸', `降级（当前辰取不到 ⇒ 不挂回话链）角色=${presentIds.join(',')}`);
          } catch (_) { /* 埋点静默 */ }
        }
        if (recentUnread) {
          await ChronicleV2.updateOne(
            { entryId: sharedBead.entryId },
            { $set: { 'metadata.replyToMessageId': recentUnread.entryId } }
          );
          // ★探针：留痕格②的因果链（信→回话）
          require('../utils/probeLogger').probe('传音-回话链', `信=${recentUnread.entryId} → 话=${sharedBead.entryId} 角色=${presentIds.join(',')}`);
          // ★传音链专用日志（`voice-chain.log` · 一条信 = 一条线）
          try {
            require('./voiceChainLogger').logReply({
              messageEntryId: recentUnread.entryId,
              dialogueEntryId: sharedBead.entryId,
              characterId: presentIds[0] || ''
            });
          } catch (_) { /* 日志失败不许拖垮主流程 */ }
        }
      }
    } catch (e) {
      Logger.warn('[DialogueBeadService] 回话链后补失败（不影响主流程）:', e.message);
    }

    // ★★V-19 P2c · X-7（令 §一）：**续珠开珠探针** `续珠-开 上珠= 辰距= 名单=`
    //   只在 `continuation` 命中时执行；缺省（新珠）⇒ 零针（旧行为逐字不变）。
    if (continuationPrevId) {
      try {
        require('../utils/probeLogger').probe('续珠-开',
          `档=${String(saveId || '').slice(-8)} 上珠=${continuationPrevId} 新珠=${sharedBead?.entryId || '-'}`
          + ` 辰距=${Number.isFinite(Number(continuation.deltaChen)) ? Number(continuation.deltaChen) : '-'}`
          + ` 名单=${(continuationScopeIds.length ? continuationScopeIds : openParticipants).join(',') || '-'}`
          + ' 继承=是');
      } catch (_) { /* 埋点静默 */ }
    }

    Logger.info(`[DialogueBeadService] openDialogue 成功: shared=${sharedBead?.entryId}, chars=${characterBeads.size}`);
    return { sharedBead, characterBeads, roundCount: roundCountForBead };
  }

  /**
   * 续珠：追加到现有共享珠 + 角色珠
   */
  static async appendRound({
    gameId,
    saveId,
    userId,
    userMessage,
    aiResponse,
    speakers = [],
    presentCharacters = [],
    thoughtsByCharId = {}, // SPRINT-36-AITHOUGHT（TD-QMZ-003 P0）：思考层 thoughts 透传，续珠感知接 ai_thought
    pendingDestination = null, // QMZ-20260811-004 闭环：9 息封顶自动封珠需透传 P2 末轮去向
    monologues = [], // QMZ-20260811-004 闭环：9 息封顶自动封珠需透传 P2 独白摘要（思考层 thoughts.present）
    // ★F-42 批7 · P1：导演链标记（缺省 null ⇒ 不写、旧形状不变）
    directorMode = null,
    // ★★V-14 乙案 件3（令 §二 件3）：本轮 AI 产物解析出的邀约意向（缺省 null ⇒ 不写标记、旧形状逐字不变）
    inviteIntent = null,
    // ★★V-19 P2b-2 件 b3（令 §六 b3）：本轮 AI 产物解析出的**去留决断**（缺省 null ⇒ 旧路径逐字不变）
    //   · 只在本轮 `atCeiling`（真触发封珠）时被消费（透传给 closeDialogue 段 2.7）；
    //   · 非收束轮根本到不了这里（dialogueService 已在解析处丢弃早块）——此处**不再判收束**（判例㉑ 单口径）。
    stayIntent = null,
    // ★V-19 P2b-2：该决断的主对话对象（块不绑角色；谁算主对话对象由调用方给，不猜）
    stayCharacterId = null,
    // ★V-19 P2b-2 补正 #3（P3 F-2）：本轮块状态（`missing|parsed|bad|stripped|early`）——
    //   段 2.7 的 `去留-判定 块=` 由它如实报（**探针单点**，解析处不再打针）
    stayBlockStatus = null,
    // ★★MEMORY-SEG P2（Q-7 · P1 B-3 裁决·2026-12-13）：本轮「她记得的事」入选 entryId（只 id，≤12）。
    //   **additive 形参**，缺省 null ⇒ 不写键（旧形状逐字不变；必红④喂饱条件）。
    //   ★跨轮**并集**在此算：`sharedBead` 是 `findOpenDialogueBeads` 已读出的**整珠**（含 metadata、
    //     零新增查库）⇒ 与既有 `metadata.memoryAnchors` 并集、保序、≤12。
    memoryAnchors = null,
    // ★TD-20261226-GA1-OBSERVE：来源细分标（additive 尾参，缺省 null ⇒ 旧形状不写键）
    dialogueChain = null
  }) {
    if (!gameId || !saveId) {
      Logger.warn('[DialogueBeadService.appendRound] 缺少 gameId/saveId');
      return null;
    }

    const { sharedBead, characterBeads } = await this.findOpenDialogueBeads(gameId, saveId);
    if (!sharedBead) {
      Logger.warn('[DialogueBeadService.appendRound] 未找到未关闭共享珠，无法续珠');
      return null;
    }

    // ★★V-14 乙案 件4（令 §二 件4）· 调用点②：写邀请标记**必须早于 9 息封顶判据**——
    //   封顶轮在下面 `atCeiling` 分支里立刻 closeDialogue（建幕间），标记必须先落库才看得见。
    //   ★零新增查库：sharedBead（整珠含 metadata）与 characterBeads 都是 findOpenDialogueBeads 同批读出的。
    await this._writeInviteMarker(sharedBead, characterBeads, inviteIntent);

    // ★★DIALOGSEAL-P2A · R-2（判例㉑ 单口径）：封顶判据**只此一处**（isAtDialogueCeiling）。
    //   预读（dialogueService）、回包（routes/dialogue.buildDialogueBlock）都必须调它，
    //   禁止各写一份 `roundCount >= maxRounds` 表达式（R-2 反核点名的双份口径）。
    const { roundIndex, maxRounds, sealed: atCeiling } = isAtDialogueCeiling(
      sharedBead.vrc?.dialogue_meta?.roundCount, sharedBead.vrc?.dialogue_meta?.maxRounds
    );

    // ★★G4-d（2027-01-01 · 甲案四件套第 1 件）：**第 9 息先入账、再封珠**（普通轮与封顶轮共用唯一写入体）。
    //   病（REPORT-20270101-YINRUI-GO-NO-DEST §六）：旧 `if (atCeiling)` 在下方普通轮写入代码之前就
    //   `closeDialogue` 并 `return` ⇒ 触发封顶的第 9 轮整轮正文/segments/flesh/roundCount 被跳过，
    //   封后珠 roundCount 停在 8、正文止第 8 息，辰凝与声明审计都读不到第 9 轮。
    const writeRes = await this._writeRoundContent({
      gameId, saveId, userId, userMessage, aiResponse, speakers, presentCharacters,
      thoughtsByCharId, directorMode, memoryAnchors, dialogueChain,
      sharedBead, characterBeads, roundIndex, maxRounds
    });
    if (!atCeiling) return writeRes.result;

    // 入账时发现共享珠已被并发封珠（phase=CLOSED ⇒ matchedCount=0）：不重复 closeDialogue、不二次推辰。
    if (!writeRes.written) return writeRes.result;

    Logger.info(`[DialogueBeadService.appendRound] 已达 ${maxRounds} 息封顶，第 ${roundIndex} 息已入账，自动封珠`);
    // QMZ-20260811-004 闭环：9 息封顶自动封珠必须透传 P2 提取的独白摘要与去向，
    // 否则 monologueRefs/pendingDestination 全空（手动封珠经前端回传正常，自动封珠丢参）。
    // ★V-19 P2b-2 件 b3：本轮的**去留决断**同批透传（段 2.7 读；缺省 null ⇒ 旧路径逐字）。
    const closeRes = await this.closeDialogue({
      gameId, saveId, userId, pendingDestination, monologues, stayIntent, stayCharacterId, stayBlockStatus,
      // ★G4-d：本轮已入账（珠内 roundCount 已是 roundIndex），closeDialogue 段 2.7 的 stayCeiling 若再按
      //   prevRound+1 算会得出 10/9 ⇒ 显式传本轮真实序号；其余调用方缺省 null 走旧口径逐字不变。
      sealRoundIndexOverride: roundIndex
    });
    // ★★DIALOGSEAL-P2A · B-2（判例㉑ 单口径）：封顶路径**不吞** closeDialogue 的任何字段——
    //   B-1 形状①/②的 sharedEntryId / sealed / closedEntryIds / advanceResult / crossedDay 全透传，
    //   只加 `autoSealed:true` 标（= 本轮由 9 息封顶**自动**封珠，区别于手动 /close）。
    //   调用方 `dialogueService.js` 据 sharedEntryId 判"本轮落库成功"（:3126），并把
    //   sealed/autoSealed/advanceResult 带下去；旧实现只回 closeRes 且缺 sharedEntryId ⇒ V-9。
    //   closeDialogue 返回 null（真无会话/异常兜底）时保持 null 语义，不伪造对象形状。
    return closeRes ? { ...closeRes, autoSealed: true } : closeRes;
  }

  /**
   * ★G4-d 抽取的普通轮入账唯一实现（appendRound 普通支与 atCeiling 支共用，判例㉑ 不抄两份）。
   * 只写本轮 segments / utteranceTypes / flesh / summary / roundCount / perceptions（含中途加入者开珠补锚），
   * 不封珠、不推辰；返回 `{ written, result }`，`written:false` 表示珠已被并发关闭未写入。
   */
  static async _writeRoundContent({
    gameId, saveId, userId, userMessage, aiResponse, speakers = [], presentCharacters = [],
    thoughtsByCharId = {}, directorMode = null, memoryAnchors = null, dialogueChain = null,
    sharedBead, characterBeads, roundIndex, maxRounds
  }) {
    const phase = DIALOGUE_PHASE.APPEND;
    const sharedUtterance = this._extractUtteranceTypes(userMessage, aiResponse, speakers);

    // ★★MEMORY-SEG P2（Q-7 · §8.5 药①）：`metadata.memoryAnchors` **跨轮并集**（只 id、≤12、保序去重）。
    //   ★零新增查库：上一轮并集就在 `sharedBead.metadata.memoryAnchors`（`findOpenDialogueBeads` 整珠读出）。
    //   ★缺省（本轮无入选 ∧ 旧珠无键）⇒ `mergedMemoryAnchors=[]` ⇒ 下面**不写键**（旧形状逐字不变）。
    const prevMemoryAnchors = (sharedBead.metadata && Array.isArray(sharedBead.metadata.memoryAnchors))
      ? sharedBead.metadata.memoryAnchors : [];
    const mergedMemoryAnchors = [];
    for (const raw of [...prevMemoryAnchors, ...(Array.isArray(memoryAnchors) ? memoryAnchors : [])]) {
      const id = String(raw == null ? '' : raw).trim();
      if (!id || mergedMemoryAnchors.includes(id)) continue;
      mergedMemoryAnchors.push(id);
      if (mergedMemoryAnchors.length >= 12) break;
    }

    // 更新共享珠（带竞态保护：仅当未 closed 时才更新，防止 closeDialogue 与 appendRound 并发导致状态回退）
    const sharedUpdate = {
      $set: {
        'vrc.dialogue_meta.phase': phase,
        'vrc.dialogue_meta.roundCount': roundIndex,
        summary: `${sharedBead.summary}；第${roundIndex}息：${userMessage.substring(0, 60)}`,
        // === 千目凝珠 Phase 3（TD-P3P1，2026-08-10 雷定音）：续珠追加 objective.summary ===
        // 权威来源=dialogueBeadService 共享珠（hour 级）；客观时空 scene/time/participants 保持 open 时值不重写，
        // 仅 summary 与顶层同步追加（施工令 P1-3"open/append 阶段补 objective"）。读兼容：存量共享珠无
        // objective 时此处创建 partial，读侧按可选链兜底（objective?.summary），P3 存量验证时登记。
        'objective.summary': `${sharedBead.objective?.summary || sharedBead.summary}；第${roundIndex}息：${userMessage.substring(0, 60)}`,
        flesh: this._appendFlesh(sharedBead.flesh, roundIndex, userMessage, aiResponse, speakers),
        'metadata.dialoguePhase': phase,
        'metadata.dialogueRoundCount': roundIndex,
        // ★F-42 批7 · P1：导演链标记（续珠同落；缺省不写）
        ...(directorMode ? { 'metadata.directorMode': String(directorMode) } : {}),
        ...(dialogueChain ? { 'metadata.dialogueChain': String(dialogueChain) } : {}),
        // ★★MEMORY-SEG P2（Q-7）：同一 `$set` 写并集（不新增 updateOne；缺省不写键）
        ...(mergedMemoryAnchors.length ? { 'metadata.memoryAnchors': mergedMemoryAnchors } : {}),
        // TD-QMZ-1677FIX FIX-3：AI 响应截断标记（本轮纯后端标记，供观测台/凝练识别）
        ...(isTruncatedResponse(this._aiText(aiResponse)) ? { 'metadata.aiTruncated': true } : {})
      },
      $push: {
        'vrc.dialogue_meta.utteranceTypes': sharedUtterance,
        'vrc.dialogue_meta.segments': { $each: this._buildSegments(userMessage, aiResponse, speakers) }
      }
    };

    const sharedResult = await ChronicleV2.updateOne(
      { entryId: sharedBead.entryId, 'vrc.dialogue_meta.phase': { $ne: DIALOGUE_PHASE.CLOSED } },
      sharedUpdate
    );
    if (sharedResult.matchedCount === 0) {
      Logger.warn('[DialogueBeadService._writeRoundContent] 共享珠已被关闭，跳过续珠');
      return { written: false, result: { sharedEntryId: sharedBead.entryId, skipped: true, reason: 'already_closed' } };
    }

    // 更新每个已有角色珠；若本轮新增在场角色，为其开新珠
    const updatedCharacterBeads = new Map();
    for (const char of presentCharacters) {
      const charId = char._id?.toString?.() || char.id;
      if (!charId) continue;

      const existing = characterBeads.get(charId);
      const perception = this._extractCharacterPerception(char, userMessage, aiResponse, speakers, thoughtsByCharId?.[charId] || null);
      const charProvenance = this._buildProvenance(thoughtsByCharId?.[charId] || null);

      if (existing) {
        await ChronicleV2.updateOne(
          { entryId: existing.entryId, 'vrc.dialogue_meta.phase': { $ne: DIALOGUE_PHASE.CLOSED } },
          {
            $set: {
              'vrc.dialogue_meta.phase': phase,
              'vrc.dialogue_meta.roundCount': roundIndex,
              // TD-QMZ-1677FIX FIX-2A：续珠 summary 追加她的观法（不再追加玩家台词）
              // QMZ-20260810-003（雷定音 2026-08-10）：FIX-2A stub（「银蕊本轮回应」）逐息累加
              // 无信息量（实测 mem_1786371350348_5014 8 次机械重复刷屏），续珠不再追加 summary——
              // 保持 open 时首条「{角色}观法：{首息感知}」；perceptions 数组照常逐息 push
              // （每息感知位置保留，PRE2 F2-2 source='ai_thought' 真实感知后续接入）。
              summary: existing.summary,
              flesh: this._appendCharacterFlesh(existing.flesh, char, roundIndex, userMessage, aiResponse, speakers),
              'metadata.dialoguePhase': phase,
              'metadata.dialogueRoundCount': roundIndex,
              // ★F-42 批7 · P1：导演链标记（角色珠续珠同落；缺省不写）
              ...(directorMode ? { 'metadata.directorMode': String(directorMode) } : {}),
              ...(dialogueChain ? { 'metadata.dialogueChain': String(dialogueChain) } : {}),
              // ★provenance 是**轮级**弱引用（判10 备注6）：续珠同轮 ⇒ 刷新为本轮 digest（更贴近"最新一次给了什么"）
              ...(charProvenance ? { provenance: charProvenance } : {})
            },
            $push: {
              'vrc.dialogue_meta.perceptions': perception,
              'vrc.dialogue_meta.segments': { $each: this._buildSegments(userMessage, aiResponse, speakers) }
            }
          }
        );
        updatedCharacterBeads.set(charId, existing.entryId);
      } else {
        // 新加入对话的角色：从当前轮开始为其创建角色珠
        const newBead = await this._spawnCharacterBead({
          baseBead: sharedBead,
          char,
          roundIndex,
          userMessage,
          aiResponse,
          speakers,
          presentCharacters,
          userId,
          thoughtsByCharId
        });
        if (newBead) {
          updatedCharacterBeads.set(charId, newBead.entryId);
          // ══════════════════════════════════════════════════════════════════════
          // ★★TD-20261213-V19SCOPE-P2A · W-3（令 §二）：**中途加入者补锚**（同写口·同槽·同幂等）
          //   · 开关 `DIALOGUE_SCOPE` 为 kill switch（缺省 on）⇒ 只有显式 off 才不执行（A-1）。
          //   · 辰 = 共享珠 `spacetime`（本场 scope 的开珠辰；续珠链不在本批 · P2c）。
          //   · 探针 `来源=补锚`（不新开 `scope-补锚` 针 · 令 §五）。
          // ══════════════════════════════════════════════════════════════════════
          try {
            const DialogueScope = require('./dialogueScope');
            if (DialogueScope.isEnabled()) {
              await DialogueScope.anchorLateJoin({
                saveId,
                sceneId: sharedBead?.spacetime?.sceneId || sharedBead?.sceneId || '',
                gameTime: sharedBead?.spacetime || null,
                characterId: charId,
                beadEntryId: sharedBead?.entryId || null
              });
            }
          } catch (e) {
            Logger.warn('[DialogueBeadService.appendRound] scope 补锚失败（不阻断续珠）:', e && e.message);
          }
        }
      }
    }

    Logger.info(`[DialogueBeadService] appendRound 成功: round=${roundIndex}/${maxRounds}`);
    return {
      written: true,
      result: {
        sharedEntryId: sharedBead.entryId,
        characterEntryIds: updatedCharacterBeads,
        phase,
        roundCount: roundIndex,
        maxRounds
      }
    };
  }

  /**
   * ★★V-14 乙案 件4（令 §二 件4）· **`metadata.invite` 唯一写口**（判例㉑ 单写口：全仓只此一处写该键）。
   *
   * 做什么（四条硬规矩，逐条照设计稿 §2.2）：
   *   ① **首写即挂住**：同一场对话内不因后续轮覆盖；
   *   ② **只允许一次 additive 细化**：旧 `sceneId:null` + 新给出具体场景 ⇒ 补 `sceneId`，并**同版**更新
   *      `toSceneName` / `reason`（V-21 W-1：名字=最后反查输入 · 原话=最后原话），保留首个 `atChen`；
   *   ③ **不接受跨场**：`characterId` 必须在本场角色珠里（`characterBeads.has(...)`；openDialogue 传 presentCharacters 侧）；
   *   ④ **一份意向一个兑现者**：`consumedBy` 由 `closeDialogue` 写；本函数只判"已存在非空"的细化/幂等。
   *
   * ★判据来源（零新增**判据**查库）：`sharedBead` 是调用方 `findOpenDialogueBeads` 已读出的**整珠**（无投影），
   *   `metadata.invite` 就在手里 ⇒ 判"有无旧 marker / 能否细化"不再查库。
   *   ★V-21 W-3：**真要写时**，写完补**一次**只投影 `metadata.invite` 的回读（探针报落库值用，不参与判据）；
   *   回读失败 ⇒ 探针追加 `落库=未回读`（不静默、不阻断主链）。
   * ★形状构造只在 `inviteMarker.buildMarker`（`source` 字面量禁在本文件出现——会撞 `chronicle-source-enum`）。
   * ★探针全部单行键值、失败静默、不阻断主链。
   *
   * @param {Object} sharedBead `findOpenDialogueBeads` 的共享珠（含 entryId/spacetime/metadata）
   * @param {Map|Set} characterBeads 本场角色珠 Map（或 openDialogue 侧 presentCharacters 的 id 集合）
   * @param {Object|null} inviteIntent 本轮透传的邀约意向（缺省 null ⇒ 不写）
   * @returns {Promise<Object|null>} 生效的 marker（旧值或新值）；不写 ⇒ null
   */
  static async _writeInviteMarker(sharedBead, characterBeads, inviteIntent) {
    try {
      if (!sharedBead || !sharedBead.entryId || !inviteIntent) return null;
      const InviteMarker = require('./inviteMarker');
      if (!InviteMarker.isEnabled()) return null;
      const inviteCharId = String(inviteIntent.characterId || '').trim();
      if (!inviteCharId) return null;
      const slot = String(sharedBead.entryId || '').slice(-8);
      const sendInviteReject = (reason) => {
        try {
          require('../utils/probeLogger').probe('邀请-拒', `档=${slot} 角色=${inviteCharId || '-'} 因=${reason}`);
        } catch (_) { /* 埋点静默 */ }
      };
      // ③ 不接受跨场：不在本场角色珠 ⇒ 拒写
      const presentIds = (characterBeads && typeof characterBeads.has === 'function') ? characterBeads : null;
      if (!presentIds || !presentIds.has(inviteCharId)) {
        sendInviteReject('非本场角色');
        return null;
      }
      const nextSceneId = inviteIntent.sceneId == null ? null : String(inviteIntent.sceneId);
      const sceneLabel = nextSceneId == null ? '空' : nextSceneId;
      // ★V-14 P3 W-5（令 `TD-20261213-V14-P3` §一 W-5）：地名原文与"未解析"分类**随标记落库**（additive）。
      //   空值三分类的唯一判据在这里落成数据：①老数据无键 / ②两空 / ③toSceneName 非空 + unresolved:true。
      const nextToSceneName = inviteIntent.toSceneName == null
        ? null
        : (String(inviteIntent.toSceneName).trim() || null);
      const nameLabel = nextToSceneName == null ? '空' : nextToSceneName;
      // ★V-21 W-1（令 `TD-20261213-V21-CONSISTENCY` §一 W-1 · 定音 T2）：`reason` 随细化更新为**本轮最后原话**
      //   （凝练/弹窗不再出现旧地名）。归一规则**单源** = `inviteMarker.normalizeReason`（trim + ≤200 字），
      //   本文件不另抄一份截断（否则首写与细化两个形状各按一套算）。
      const nextReason = InviteMarker.normalizeReason(inviteIntent.reason);
      const nextUnresolved = inviteIntent.unresolved === true;
      const oldMarker = sharedBead?.metadata?.invite || null;
      // ★V-21 W-3（令 §一 W-3）：探针必须报**落库值**（P4 手顺"读 地名= 核对"靠它）。
      //   写后回读一格 `metadata.invite`（只投影该格，不读整珠）；回读失败 ⇒ 行尾 `落库=未回读`，绝不把入参装成落库值。
      const readBackInvite = async () => {
        try {
          const doc = await ChronicleV2.findOne({ entryId: sharedBead.entryId })
            .select('metadata.invite')
            .lean();
          const inv = doc && doc.metadata ? doc.metadata.invite : null;
          return inv && typeof inv === 'object' ? inv : null;
        } catch (_) { return null; }
      };
      // stored = 回读到的落库 marker（null ⇒ 回读失败：此时回落本轮入参并显式标注）
      const probeWrite = (atChen, idem, refine, stored) => {
        try {
          const storedScene = stored ? (stored.sceneId == null ? '空' : String(stored.sceneId)) : sceneLabel;
          const storedName = stored ? (stored.toSceneName == null ? '空' : String(stored.toSceneName)) : nameLabel;
          require('../utils/probeLogger').probe('邀请-写',
            `档=${slot} 珠=${sharedBead.entryId} 角色=${inviteCharId} 场景=${storedScene}`
            + ` 地名=${storedName}`
            + ` 辰=${Number.isFinite(Number(atChen)) ? Number(atChen) : '-'} 源=dialogue 幂等=${idem} 细化=${refine}`
            + (stored ? '' : ' 落库=未回读'));
        } catch (_) { /* 埋点静默 */ }
      };
      // ①/② 首写即挂住 + 只允许 null→具体 一次细化
      if (oldMarker) {
        const oldCharId = String(oldMarker.characterId || '');
        const oldSceneId = oldMarker.sceneId == null ? null : String(oldMarker.sceneId);
        if (oldCharId !== inviteCharId) {
          sendInviteReject('已存在非空');
          return null;
        }
        if (oldSceneId == null && nextSceneId != null) {
          // 只补 sceneId（保留首个 atChen）：dot-path 写，不整对象覆盖
          // ★V-14 P3 W-5：细化成功 ⇒ ③的 `unresolved` 必须同步落地为 false，否则"已解析"的邀请
          //   仍带着旧 `unresolved:true` 进封珠 ⇒ 段 2.7 误判"地名未解析"而不建幕间。
          // ★★V-21 W-1（定音 T1/T2）：「首写即挂住」只对**输出**（`sceneId`）成立；`toSceneName` 是反查的**输入**、
          //   `reason` 是她的**原话**——这轮换了说法/换了地点 ⇒ 三者必须**同版**落库，否则账上就是
          //   "她说的旧地名 + 程序听懂的新地名"（V-21a 现场）。`atChen` 仍保持首写（意向产生辰不变）。
          const setDoc = {
            'metadata.invite.sceneId': nextSceneId,
            'metadata.invite.unresolved': false,
            'metadata.invite.toSceneName': nextToSceneName,
            'metadata.invite.reason': nextReason
          };
          const refineUpdate = { $set: setDoc };
          if (oldMarker.unresolved === true) refineUpdate.$unset = { 'metadata.invite.resolveReason': '' };
          await ChronicleV2.updateOne(
            { entryId: sharedBead.entryId },
            refineUpdate
          );
          probeWrite(oldMarker.atChen, '否', '是', await readBackInvite());
          return oldMarker;
        }
        if (oldSceneId === nextSceneId) {
          // 同轮同值 ⇒ 幂等：**不再发生 updateOne**（阴/阳性判据都靠这条）
          // ★V-21 W-3：零写 ⇒ 库里就是这颗旧 marker（无需回读），报它即报落库值。
          probeWrite(oldMarker.atChen, '是', '否', oldMarker);
          return oldMarker;
        }
        // 旧非空且新不同 / 新 null ⇒ 保旧（先到先得）
        sendInviteReject('已存在非空');
        return null;
      }
      // 辰源唯一 = PendingState.chenOf（对话期间辰冻结 ⇒ 与本场同辰）
      const atChen = PendingState.chenOf(sharedBead?.spacetime || null);
      const marker = InviteMarker.buildMarker({
        characterId: inviteCharId,
        sceneId: nextSceneId,
        toSceneName: nextToSceneName,
        unresolved: nextUnresolved,
        reason: inviteIntent.reason,
        atChen
      });
      if (!marker) return null;
      await ChronicleV2.updateOne(
        { entryId: sharedBead.entryId },
        { $set: { 'metadata.invite': marker } }
      );
      probeWrite(atChen, '否', '否', await readBackInvite());
      return marker;
    } catch (e) {
      Logger.warn('[DialogueBeadService._writeInviteMarker] 写邀请标记失败（不阻断主链）:', e.message);
      return null;
    }
  }

  /**
   * ★令 A / 同行幕间（2026-10-22）：解析回答复。
   * - follow：只标记 resolved（实际移动由 /respond/openMovementBead 承载），不在此离场；
   * - stay：标记 resolved 后**才**对归属者做 offstage 离场 + 迁位（只迁 owner）；
   * - 无幕间/已 resolved ⇒ 返回 null，调用方回落旧路径。
   */
  static async resolveCompanionInterlude({ gameId, saveId, userId = null, dialogueBead = null, choice = 'follow', gameTime = null } = {}) {
    try {
      if (!gameId || !saveId) return null;
      let shared = dialogueBead;
      if (!shared || !shared.metadata?.companionInterlude) {
        const { ChronicleV2 } = require('../models');
        shared = await ChronicleV2.findOne({
          gameId, saveId,
          ownerType: 'scene',
          'metadata.companionInterlude.status': 'awaiting_choice'
        }).sort({ updatedAt: -1 }).lean();
      }
      const interlude = shared?.metadata?.companionInterlude;
      if (!interlude || interlude.status !== 'awaiting_choice') return null;
      if (!['follow', 'stay'].includes(choice)) return null;

      const resolvedAt = new Date();
      let expandResult = null;
      // ★★件6c（令 §二 件6c）：无目的地（空场景幕间 `toScene === null`）**不造"她离场一幕"**——
      //   stay 的位移语义是"她离场"，没有 toScene 就不该凭空造位移；只把幕间 resolved（你留下，她也没走）。
      //   ★`sweepExpiredCompanionInterludes` 走本函数 ⇒ 过期收口自动同受益。
      //   ★件10：DIALOGUE_INVITE=off ⇒ 全链跳过且**无任何 `邀请-*` 针**（本针与同文件其余 8 针同法经开关闸；
      //     只闸探针、不闸行为：行为条件仍是 `toScene == null`，旧数据必为字符串 ⇒ 旧行为逐字）。
      let inviteOn = false;
      try { inviteOn = require('./inviteMarker').isEnabled(); } catch (_) { /* 模块不可用 ⇒ 视同 off（不打针） */ }
      if (inviteOn && choice === 'stay' && interlude.toScene == null) {
        try {
          require('../utils/probeLogger').probe('邀请-空场景',
            `档=${String(saveId).slice(-8)} 珠=${shared?.entryId || '-'} 角色=${interlude.ownerCharacterId || '-'}`
            + ` 解析=未解析 结果=不产移动珠`);
        } catch (_) { /* 埋点静默 */ }
      }
      if (choice === 'stay' && interlude.mode !== 'at_destination' && interlude.toScene != null) {
        expandResult = await this.expandOffstageMovement({
          gameId, saveId,
          characterId: interlude.ownerCharacterId,
          fromScene: interlude.fromScene,
          toScene: interlude.toScene,
          gameTime: gameTime || shared?.spacetime || null,
          // ★INV-6/T3 来路：幕间 stay 造成的位移 = 由**这颗共享对话珠**引发
          originType: 'bead',
          originId: shared?.entryId || interlude?.interludeId || null
        });
        if (expandResult && (expandResult.entryId || expandResult.condensed)) {
          const PositionAuthority = require('./characterPositionAuthority');
          await PositionAuthority.updatePositions({
            saveId,
            characters: [{ characterId: interlude.ownerCharacterId, npcLocation: interlude.toScene }],
            gameTime: gameTime || shared?.spacetime || null
          });
        }
      }

      const { ChronicleV2 } = require('../models');
      // ★★V-21 W-2（令 `TD-20261213-V21-CONSISTENCY` §一 W-2）：幕间收口时**同一次 `$set` 回写消费凭证**。
      //   缘起（V-21b 现场）：`consumedBy` 只在建幕间时写一次 `awaiting_choice`，收口不回写 ⇒ 账上永远"还没答"，
      //   `status/choice` 全库 0 处 `resolved`（死枚举）；`sweep` 也走本函数 ⇒ 过期同样记成"还没答"。
      //   ★零新增查库：`metadata.invite` 就在手里的 `shared`（调用方传入 or 本函数已读的整珠）上。
      //   ★只对该珠**真有** `metadata.invite` 时写（无 invite 的幕间不多出键）；`interludeId`/`at` 一字不动。
      //   ★`DIALOGUE_INVITE=off` ⇒ 本回写**整段跳过**（开关 off = 零行为：旧数据里的 invite 也一字不动）。
      //   ★`expired` 本批**不实现**（需给本函数加新形参区分"过期末答"与"答了留下"，撞 A-10d 零新形参口径）——
      //     `sweep` 过期收口与玩家选 stay 在 `consumedBy` 上同为 `{status:'resolved',choice:'stay'}`（登记未实现）。
      const resolveSet = {
        'metadata.companionInterlude.status': 'resolved',
        'metadata.companionInterlude.choice': choice,
        'metadata.companionInterlude.resolvedAt': resolvedAt.toISOString()
      };
      if (inviteOn && shared?.metadata?.invite) {
        resolveSet['metadata.invite.consumedBy.status'] = 'resolved';
        resolveSet['metadata.invite.consumedBy.choice'] = choice;
      }
      await ChronicleV2.updateOne(
        { entryId: shared.entryId },
        { $set: resolveSet }
      );
      try {
        const { probe } = require('../utils/probeLogger');
        probe('同行幕间-解密', `档=${String(saveId).slice(-8)} 幕间=${shared.entryId} 归属=${interlude.ownerCharacterId}`
          + ` 模式=${interlude.mode} 选择=${choice} 离场=${expandResult ? (expandResult.entryId || '凝缩') : '否'}`);
      } catch (_) { /* 埋点静默 */ }
      return { resolved: true, choice, interlude, expandResult };
    } catch (e) {
      Logger.warn('[DialogueBeadService.resolveCompanionInterlude] 失败（不阻断主链）:', e.message);
      return null;
    }
  }

  /**
   * ★★INV-4 / T2 · B3「单一清除者」：**三态过期清除的唯一实现**。
   *
   * 做什么：一处判 `nowChen`（辰源唯一 = `pendingState.chenOf` → `characterPositionAuthority.chenIndex`），
   *   一次扫三态——
   *   A) `companionInterlude`（`metadata.companionInterlude`）：过期 awaiting ⇒ 按"留下"收口（既有语义）；
   *   B) `pendingDestination`（`vrc.dialogue_meta.pendingDestination`）：过期 ⇒ 置 `null`；
   *   C) `pendingPlayerUtterance`（`data.worldState.pendingPlayerUtterance`）：过期 ⇒ `$unset`。
   * ★只处理**带 `expiresAtChen`** 的；历史无该字段 ⇒ 不碰（历史无时效，不回填；与既有 :1013 口径一致）。
   * ★由请求入口调用（`routes/movement.js` 单口）；不启定时器、**不碰 `TimeEngine`**（F-5 红线）。
   * @returns {Promise<number>} 收口的**幕间**数（兼容旧回包；另两态清除数只进 probe）
   */
  static async sweepExpiredPending({ gameId, saveId, gameTime = null, excludeEntryId = null } = {}) {
    try {
      if (!gameId || !saveId) return 0;
      let gt = gameTime;
      if (!gt) {
        const s = await UserSave.findById(saveId).select('data.worldState.gameTime').lean().catch(() => null);
        gt = s?.data?.worldState?.gameTime || null;
      }
      if (!gt) return 0;
      // ★INV-4/T2：辰源唯一（不再本地手算 chenPerYear；防"3 处各算一次"老病）
      const nowChen = PendingState.chenOf(gt);
      if (!Number.isFinite(nowChen)) return 0;

      // ── A) 幕间：过期 awaiting ⇒ 按"留下"收口（不 physical 离场）────────────────
      const staleQuery = {
        gameId, saveId,
        'metadata.companionInterlude.status': 'awaiting_choice',
        'metadata.companionInterlude.expiresAtChen': { $lte: nowChen }
      };
      // ★C-1 修复：玩家正在回答的这颗幕间不参与 sweep；否则 follow 会在读 choice 前被抢答。
      if (excludeEntryId) staleQuery.entryId = { $ne: String(excludeEntryId) };
      const stale = await ChronicleV2.find(staleQuery).select('entryId metadata').lean();
      let resolved = 0;
      for (const shared of (Array.isArray(stale) ? stale : [])) {
        const r = await this.resolveCompanionInterlude({
          gameId, saveId, dialogueBead: shared, choice: 'stay', gameTime: gt
        });
        if (r?.resolved) resolved += 1;
      }

      // ── B) 待定去向：过期 ⇒ null（清掉"她要去X"的过期意向）──────────────────────
      let clearedPendingDestination = 0;
      try {
        const r = await ChronicleV2.updateMany(
          { gameId, saveId, [`${PendingState.PENDING_DESTINATION_PATH}.expiresAtChen`]: { $lte: nowChen } },
          { $set: { [PendingState.PENDING_DESTINATION_PATH]: null } }
        );
        clearedPendingDestination = Number(r?.modifiedCount) || 0;
      } catch (e) {
        Logger.warn('[DialogueBeadService.sweepExpiredPending] 待定去向过期清除失败（不阻断）:', e.message);
      }

      // ── C) 末拍话便签：过期 ⇒ $unset ──────────────────────────────────────────
      let clearedPendingUtterance = 0;
      try {
        const r = await UserSave.updateOne(
          { _id: saveId, [`${PendingState.PENDING_UTTERANCE_FIELD}.expiresAtChen`]: { $lte: nowChen } },
          { $unset: { [PendingState.PENDING_UTTERANCE_FIELD]: 1 } }
        );
        clearedPendingUtterance = Number(r?.modifiedCount) || 0;
      } catch (e) {
        Logger.warn('[DialogueBeadService.sweepExpiredPending] 末拍话过期清除失败（不阻断）:', e.message);
      }

      if (resolved + clearedPendingDestination + clearedPendingUtterance > 0) {
        try {
          const { probe } = require('../utils/probeLogger');
          probe('时效-清', `档=${String(saveId).slice(-8)} 幕间=${resolved} 待定去向=${clearedPendingDestination} 末拍话=${clearedPendingUtterance} 辰=${nowChen}`);
        } catch (_) { /* 埋点静默 */ }
      }
      return resolved;
    } catch (e) {
      Logger.warn('[DialogueBeadService.sweepExpiredPending] 失败（不阻断）:', e.message);
      return 0;
    }
  }

  /** 兼容旧名（既有调用点/锚仍用此名；**实现唯一** = `sweepExpiredPending`） */
  static async sweepExpiredCompanionInterludes(args = {}) {
    return this.sweepExpiredPending(args);
  }

  /**
   * 封珠：标记 closed + 推进 1 辰 + 跨天触发日凝练
   *
   * P2-CB 新增：
   * - closeReason: 'natural' | 'interrupted'
   * - pendingDestination: 闭珠时的去向/行动意向
   * - monologues: [{ characterId, summary }] 挂到对应角色珠
   * - positionChanged: 为 P3 移动珠埋点
   * - skipExpandOffstage: 显式跳过 step 5 的 NPC 侧观外展开（TD-20260915-MOVEMENT-UNBLOCK1 S2）——
   *   同行移动已由调用方自己的玩家侧同行珠承载 ⇒ 显式声明「不展开」，不再靠位置写入顺序隐性抑制。
   *   缺省 false ⇒ 未传的调用方行为**零变化**（回归底线）。
   *
   * ★★DIALOGSEAL-P2A · B-1（判例㉑ 单口径）：本方法返回**三种形状**，语义只在此处定义，路由只按字段分派：
   *   ① 成功封珠：{ sharedEntryId, closedEntryIds, phase:'closed', closeReason, pendingDestination,
   *      advanceResult, crossedDay, sealed:true }
   *      ← 消费方：`routes/dialogue.js` `/close` 成功分支（200 alreadyClosed:false）；
   *        `dialogueBeadService.appendRound` 9 息封顶（B-2：{...closeRes, autoSealed:true} 透传，
   *        调用方 `dialogueService.js:3126` 以 sharedEntryId 判"本轮落库成功"）。
   *   ② already_closed（并发短路，已被人封过）：①同形 − closedEntryIds/advanceResult 实值，
   *      ＋ { skipped:true, reason:'already_closed' }
   *      ← 消费方：`routes/dialogue.js` `/close` 幂等分支（B-4：200 { alreadyClosed:true }）。
   *      "已封"是**成功终态**，不是失败；前端据此静默退场，不再报「封珠失败」。
   *   ③ null（未找到未关闭共享珠）
   *      ← 消费方：`routes/dialogue.js` `/close` 真无会话分支（B-4：200 { closed:false, reason:'no_open_bead' }）。
   *      "真无会话" ≠ "已封"——两者**不可合并**（否则前端无从区分"没开过"与"已封过"）。
   *   ★三形状判据只在本服务；路由/调用方不许再各算一套（判例㉑：判据不许两处各算一次）。
   */
  static async closeDialogue({
    gameId,
    saveId,
    userId,
    closeReason = 'natural',
    pendingDestination = null,
    monologues = [],
    positionChanged = false,
    skipExpandOffstage = false,
    // ★★V-19 P2b-2 件 b3/b4（令 §六 b3/b4）：收束轮的**去留决断** + 它的主对话对象。
    //   · 缺省 null ⇒ 段 2.7 不读 B（= P2a 行为逐字；`DIALOGUE_STAY=off` 时调用方恒不传）；
    //   · 只有「appendRound 9 息封顶 → 本轮真触发封珠」这一条链会传（手动 /close 没有 AI 产物可判）。
    //   · ★本形参**不写库**：B 只是段 2.7 的输入（意向≠交接≠兑现 · 设计稿 §3.3），
    //     不写 `metadata.invite` / 不写 `pendingDestination` / 不新增第二套意向。
    stayIntent = null,
    stayCharacterId = null,
    // ★补正 #3（P3 F-2）：本轮块状态（`missing|parsed|bad|stripped|early`）——段 2.7 探针 `块=` 的唯一输入
    stayBlockStatus = null,
    // ★★V-14 P5 W-2（令 `TD-20261213-V14-P5` §二 W-2）：**玩家邀她同行**（可选；缺省 null ⇒ 老行为逐字）。
    //   · 形状：`{ characterId, sceneId:String|null }`（由 `routes/dialogue.js` 的入口闸校验过本场参与者、
    //     并把地名反查成 id；本服务**不再复核**，只做"同场归一 + 建幕间"）；
    //   · 不写 `metadata.invite`（那是她的意向；玩家意向不进她的标记），不改 `pendingDestination` 形状；
    //   · 与她邀你**同一幕间、同一 `/respond`**，只 `initiator` 不同（D3）。
    playerInvite = null,
    // ★★MANUALCLOSE · **C-1**（TD-20261214-MANUALCLOSE §二之补 P1 裁决）：
    //   手动封珠（B3 起语义=玩家主动结束对话，不是"起身"；字面值 `player_end` 保留）的来源标 —— `closeReason` **保持 natural** 不动 schema enum，
    //   另写 `metadata.dialogueCloseOrigin='player_end'`（metadata 是 Mixed）；与封珠**同一 `$set`**。
    //   缺省 null ⇒ 不写键（自动封顶链/旧调用旧形状逐字不变）。
    dialogueCloseOrigin = null,
    // ★★MANUALCLOSE · **W-9**：手动收束轮**不落珠**（C-2）⇒ 本轮邀约意向**没有** `metadata.invite` 可读。
    //   additive 透传进来，以**同形状内存 marker** 参与既有"选源/幕间/去留冲突闸"，让同轮
    //   `stay:true` + invite 的冲突**可见**（否则 D-8 变"看不见的冲突"）。
    //   ★**不写库**：不写 `metadata.invite`、不写 `consumedBy`（该意向只随这次封珠兑现）；缺省 null ⇒ 旧路径逐字。
    inviteIntent = null,
    // ★★P5J I-4/I-5（TD-20261214-P5JUDGE · 甲' 改名版）：收束轮透传的**玩家邀约判定**
    //   `{decision:'accept'|'decline'|'counter'|null, line, reason, blockStatus, conflict}`。
    //   · 缺省 null ⇒ 旧行为逐字（== 必建幕间；`v14-p5` 直调/非手动链不受影响）；
    //   · kill（`DIALOGUE_INVITE_JUDGE_KILL` 真值）⇒ 本服务**不消费**任何判定 ⇒ 旧行为（I-8/P5J-7）；
    //   · decline/counter ⇒ **不建幕间** + `metadata.inviteDecision`（台词走收束正文，不落 metadata·D2）；
    //   · accept / 缺块 / 坏块 ⇒ 建幕间（旧行为；缺块**不得静默拒**·I-3）；
    //   · 显式 accept ⇒ **accept 优先于 B**（I-6：`metadata.stay` 不写、B 不参与、打 `邀约-冲突`）。
    //   ★本形参**不写** `metadata.invite`（玩家意向不进她的标记）；只消费、不重判。
    inviteAnswer = null,
    // ★FIX1-CLOSING（2027-01-01 主干问题1 · 雷定音）：手动收束轮已成功产出的 AI 成稿条目（内存 {type, content, characterId}[]）。
    //   仅 `/close` 手动收束成功时传入；缺省 null/空数组 ⇒ 本函数零新增 DB 调用、行为逐字旧样。
    //   并入时只收 AI 台词与旁白（不把合成的「话头落定」写进玩家台词），不改 roundCount/summary、不推辰。
    closingRoundItems = null,
    // ★G4-d（additive 尾参，缺省 null ⇒ 逐字旧口径）：仅 appendRound 自动封顶链在已先把本轮入账后传入
    //   本轮真实序号（如 9），防止段 2.7 stayCeiling 对已含本轮的 roundCount 再 +1 得 10/9。
    //   手动 /close、超时兜底、movement 关闭均不传 ⇒ 仍走 isAtDialogueCeiling 原口径。
    sealRoundIndexOverride = null,
    // ★TD-20270102-CLOSING-FREE-INPUT（additive 尾参，缺省 null ⇒ 旧 FIX1 行为逐字不变）：玩家现场自由输入的结束动作/话语
    closingPlayerText = null,
    closingPlayerName = null
  }) {
    if (!gameId || !saveId) {
      Logger.warn('[DialogueBeadService.closeDialogue] 缺少 gameId/saveId');
      return null;
    }

    const { sharedBead, characterBeads } = await this.findOpenDialogueBeads(gameId, saveId);

    if (!sharedBead) {
      Logger.warn('[DialogueBeadService.closeDialogue] 未找到未关闭共享珠');
      return null;
    }

    // ★closeReason 白名单归一（2026-12-29）：schema enum 仅 ['natural','interrupted','timeout',null]，
    //   外部传非枚举值会经非校验更新写库并污染后续带校验的克隆/保存 ⇒ 写口统一归一到合法值。
    closeReason = (closeReason === 'interrupted' || closeReason === 'timeout') ? closeReason : 'natural';
    const isInterrupted = closeReason === 'interrupted';
    const closedAt = new Date();

    // 1) 标记所有未关闭对话珠为 closed
    // TD-QMZ-006（雷定音 2026-08-10）：竞态短路——updateMany 加 phase:{$ne:'closed'} 条件，
    // matchedCount===0 时直接返回（已 closed），防止前端按钮 / 9 息封顶 / 超时兜底三方并发
    // 双执行导致时间推进 2 辰 + ledger 双条目 + 跨天日凝练双触发（boundary-watch P0）。
    const entryIds = [sharedBead.entryId, ...Array.from(characterBeads.values()).map(b => b.entryId)];
    const closeResult = await ChronicleV2.updateMany(
      { entryId: { $in: entryIds }, 'vrc.dialogue_meta.phase': { $ne: DIALOGUE_PHASE.CLOSED } },
      {
        $set: {
          'vrc.dialogue_meta.phase': DIALOGUE_PHASE.CLOSED,
          'metadata.dialoguePhase': DIALOGUE_PHASE.CLOSED
        }
      }
    );
    if (closeResult.matchedCount === 0) {
      Logger.info(`[DialogueBeadService.closeDialogue] 珠已 closed（并发短路），跳过封珠副作用: ${entryIds.join(',')}`);
      // ★B-1 形状②（already_closed）：与成功分支**同形**（sharedEntryId + sealed:true，判例㉑），
      //   另加 skipped/reason 标。消费方 = routes/dialogue.js `/close` 幂等分支（B-4）：
      //   `skipped:true` ⇒ 200 { alreadyClosed:true, phase:'closed' }，前端静默退场。
      return {
        sharedEntryId: sharedBead.entryId,
        closedEntryIds: [],
        closeReason,
        advanceResult: null,
        crossedDay: false,
        skipped: true,
        reason: 'already_closed',
        sealed: true
      };
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // ★FIX1-CLOSING · 收束成稿并珠（抢到关珠互斥锁之后才执行，保证单执行者）
    //   治「屏幕播了告别、move 也走了，但记忆珠里没有」的记忆黑洞：此前 C-2 在 generateResponse 里
    //   直接不落珠，连玩家已看到的收束成稿也被漏出记忆。此处保留 C-2「生成阶段不写库/不推辰/不开新珠」，
    //   仅在正式封珠时把已产出的收束段并入共享珠与各角色副本（metadata.closingSegmentsMerged 防重），
    //   并同步内存快照，供下方编排账本与后续辰凝/独白【对话气血】新鲜读库一致可见。
    // ═══════════════════════════════════════════════════════════════════════════
    const hasClosingAiItems = Array.isArray(closingRoundItems) && closingRoundItems.length > 0;
    const hasClosingPlayerText = typeof closingPlayerText === 'string' && closingPlayerText.trim().length > 0;
    if (hasClosingAiItems || hasClosingPlayerText) {
      try {
        const speakersForClose = [];
        for (const [cid, cb] of characterBeads.entries()) {
          const nm = cb?.characterAnchor?.characterName || cb?.characterAnchor?.name || '';
          if (nm) speakersForClose.push({ characterId: cid, name: nm });
        }
        const closingAiSegs = hasClosingAiItems ? this._buildClosingSegmentsOnly(closingRoundItems, speakersForClose) : [];
        // ★TD-20270102-CLOSING-FREE-INPUT：玩家亲笔自由结束段放在收束 AI 段之前（时间顺序：玩家先动作/道别 → NPC 回应）
        const pName = (hasClosingPlayerText && String(closingPlayerName || '').trim()) || '玩家';
        const pText = hasClosingPlayerText ? String(closingPlayerText).trim() : '';
        const playerSegs = pText ? [{ speakerId: 'player', speakerName: pName, text: pText }] : [];
        const closingSegs = [...playerSegs, ...closingAiSegs];
        if (closingSegs.length > 0) {
          const closingAiParts = hasClosingAiItems
            ? closingRoundItems.filter(p => p && typeof p !== 'string' && String(p.content || '').trim())
            : [];
          const aiBlockText = closingAiParts.length ? this._aiText(closingAiParts) : '';
          const closingBodyText = [pText ? `${pName}：${pText}` : '', aiBlockText].filter(Boolean).join('\n');
          const closingBlock = closingBodyText ? `\n\n收束段\n${closingBodyText}` : '';
          const targets = [
            { entryId: sharedBead.entryId, bead: sharedBead },
            ...Array.from(characterBeads.values()).map(b => ({ entryId: b.entryId, bead: b }))
          ].filter(t => t.entryId);
          for (const t of targets) {
            await ChronicleV2.updateOne(
              { entryId: t.entryId, 'metadata.closingSegmentsMerged': { $ne: true } },
              {
                $set: {
                  'metadata.closingSegmentsMerged': true,
                  flesh: `${t.bead.flesh || ''}${closingBlock}`
                },
                $push: { 'vrc.dialogue_meta.segments': { $each: closingSegs } }
              }
            );
          }
          // 同步内存快照（下游读取 sharedBead.segments 的位置随之可见）
          if (sharedBead.vrc && sharedBead.vrc.dialogue_meta) {
            sharedBead.vrc.dialogue_meta.segments = [...(sharedBead.vrc.dialogue_meta.segments || []), ...closingSegs];
            sharedBead.flesh = `${sharedBead.flesh || ''}${closingBlock}`;
          }
          for (const cb of characterBeads.values()) {
            if (cb && cb.vrc && cb.vrc.dialogue_meta) {
              cb.vrc.dialogue_meta.segments = [...(cb.vrc.dialogue_meta.segments || []), ...closingSegs];
            }
          }
          try { require('../utils/probeLogger').probe('收束段-并珠', `档=${String(saveId).slice(-8)} 珠=${String(sharedBead.entryId).slice(-8)} 段=${closingSegs.length} 珠数=${targets.length} 结果=并入`); } catch (_) {}
        }
      } catch (mergeErr) {
        Logger.warn('[DialogueBeadService.closeDialogue] 收束段并珠失败（不阻断封珠）:', mergeErr.message);
        try { require('../utils/probeLogger').probe('收束段-并珠', `档=${String(saveId).slice(-8)} 结果=降级 原因=${String(mergeErr.message || '').slice(0, 40)}`); } catch (_) {}
      }
    }

    // ★M18-4：封珠主链 await 补写人锚（只写 characterBeads.keys()；closeDialogue 形参无 sceneId ⇒ 取共享珠）
    {
      const anchorSceneId = sharedBead?.spacetime?.sceneId || sharedBead?.sceneId || '';
      await require('./characterAnchorService').writePresenceAnchors({
        saveId,
        entries: Array.from(characterBeads.keys()).map(cid => ({
          characterId: cid,
          name: String((characterBeads.get(cid) && characterBeads.get(cid).characterAnchor && characterBeads.get(cid).characterAnchor.characterName) || cid),
          sceneId: anchorSceneId
        })),
        source: '对话'
      });
    }

    // 2) 共享珠：写 closeReason / pendingDestination / 悬置信息 / 位置变化埋点
    // ★令 A（2026-10-22）：同行幕间——有明确意向归属、且调用方未显式 skip 时，
    //   闭珠只开「幕间」，不 physical expand、不迁位；幕间由 /respond 解密。
    //   旧数据无 characterId / 单一旧行为不受影响。
    let companionInterlude = null;
    // ═══════════════════════════════════════════════════════════════════════════════
    // ★★V-14 乙案 件5（令 §二 件5）· **选源：invite 优先 → pendingDestination 回退**
    //   只在这一处算一次（**不校验、不放宽**：只回答"选哪个意向"），随后同时喂两个消费面：
    //   ①幕间（owner/toScene）②`vrc.dialogue_meta.pendingDestination` 落库（⇒ `/respond` 读到同一去向）。
    //   ★无 invite ⇒ `effectiveIntent` 逐字等于旧的 `pendingDestination` 派生值 ⇒ 旧路径零变化。
    //   ★零新增查库：`metadata.invite` 就在 `findOpenDialogueBeads` 已读出的整珠里（无投影）。
    // ═══════════════════════════════════════════════════════════════════════════════
    const inviteSlot = String(sharedBead?.entryId || '').slice(-8);
    const inviteProbe = (point, line) => {
      try { require('../utils/probeLogger').probe(point, line); } catch (_) { /* 埋点静默 */ }
    };
    let inviteMarker = null;
    // ★★MANUALCLOSE W-9：本 marker 是否**只活在内存**（= 手动收束轮透传的意向，不落珠）——
    //   true ⇒ 照常参与选源/幕间/冲突闸，但**不写** `metadata.invite.consumedBy`（库里没有这颗 marker 可消费）。
    let inviteVolatile = false;
    // ★V-14 P3 W-5：分类③（有地名未解析）⇒ 视同无有效邀请（不建幕间）；本标志供下方幕间四条件复用。
    let inviteUnresolved = false;
    // ★★V-14 P5 W-3：她邀"有效/已消费"两态**就地外露**供冲突闸复用（判据仍只在本处算一次，判例㉑）——
    //   原来它们是 `if (inviteMarker)` 块内的 `const`；外露只改可见性，不改任何分支。
    let inviteUsable = false;
    let inviteConsumed = false;
    let effectiveIntent = {
      intentSource: 'pendingDestination',
      characterId: pendingDestination?.characterId || null,
      sceneId: pendingDestination?.sceneId || null,
      reason: pendingDestination?.summary || ''
    };
    try {
      const InviteMarker = require('./inviteMarker');
      const inviteEnabled = InviteMarker.isEnabled();
      if (inviteEnabled) inviteMarker = sharedBead?.metadata?.invite || null;
      // ★★MANUALCLOSE W-9：无落库 marker 时，用手动收束轮透传的**内存 marker** 顶上（形状对齐
      //   `inviteMarker.buildMarker` 的读面字段：characterId/sceneId/toSceneName/unresolved/reason）。
      //   ★只在"库上没有 marker"时生效 ⇒ 自动封顶链（marker 已由 appendRound 写库）零变化；
      //   ★`inviteEnabled` 同闸：DIALOGUE_INVITE=off 时收束轮本来就不解析 invite ⇒ 本支恒不触发。
      if (!inviteMarker && inviteEnabled && inviteIntent && typeof inviteIntent === 'object' && !Array.isArray(inviteIntent)) {
        const volatileCharId = String(inviteIntent.characterId || '').trim();
        if (volatileCharId) {
          inviteMarker = {
            characterId: volatileCharId,
            sceneId: inviteIntent.sceneId == null ? null : String(inviteIntent.sceneId),
            toSceneName: inviteIntent.toSceneName == null ? null : String(inviteIntent.toSceneName),
            unresolved: inviteIntent.unresolved === true,
            reason: String(inviteIntent.reason || '')
          };
          inviteVolatile = true;
        }
      }
      if (inviteMarker) {
        const inviteCharId = String(inviteMarker.characterId || '');
        // ★V-14 P3 W-5：`unresolved`（W-3 反查未中）= 分类③ ⇒ **视同无有效邀请**（不选源、不建幕间、不消费）。
        //   ★为什么必须在这里判：幕间是本链唯一载体；带着 null 进幕间的后果已被 V-14 件5 定为②"跟着走"，
        //     而③的语义是"她说了一个我认不出的地方"——两者若并成一档，就是把"未解析"伪装成"随便"。
        const inviteUnresolvedMarker = inviteMarker.unresolved === true;
        inviteConsumed = !!inviteMarker.consumedBy;
        // 可用 = 未消费 且 **不是③未解析** 且 该角色仍在本场角色珠里（本场校验用既有 Map，不新造判据）
        inviteUsable = !inviteConsumed && !inviteUnresolvedMarker && characterBeads.has(inviteCharId);
        if (inviteUsable) {
          effectiveIntent = {
            intentSource: 'invite',
            characterId: inviteCharId,
            // ★禁 `String(null)`：null = 跟着走（合法语义），必须原样保留 null
            sceneId: inviteMarker.sceneId == null ? null : String(inviteMarker.sceneId),
            reason: String(inviteMarker.reason || '')
          };
        } else if (inviteConsumed) {
          inviteProbe('邀请-拒', `档=${inviteSlot} 角色=${inviteCharId || '-'} 因=已消费`);
        } else if (inviteUnresolvedMarker) {
          inviteUnresolved = true;
          inviteProbe('邀请-未建',
            `档=${inviteSlot} 珠=${sharedBead?.entryId || '-'} 角色=${inviteCharId || '-'}`
            + ` 地名=${inviteMarker.toSceneName || '-'} 原因=地名未解析`);
        } else {
          inviteProbe('邀请-拒', `档=${inviteSlot} 角色=${inviteCharId || '-'} 因=非本场角色`);
        }
      }
      const hadPendingIntent = !!(pendingDestination?.characterId || pendingDestination?.sceneId);
      const discarded = effectiveIntent.intentSource === 'invite' ? hadPendingIntent : !!inviteMarker;
      const selLabel = (effectiveIntent.characterId || effectiveIntent.sceneId) ? effectiveIntent.intentSource : 'none';
      // ★件10：DIALOGUE_INVITE=off ⇒ **无 `邀请-*` 针**（P4 第 9 步判据：开关 off 时日志不出现邀请针）
      if (inviteEnabled) {
        inviteProbe('邀请-优先',
          `档=${inviteSlot} 珠=${sharedBead?.entryId || '-'} 选源=${selLabel}`
          + ` 场景=${effectiveIntent.sceneId == null ? '空' : effectiveIntent.sceneId}`
          + ` 角色=${effectiveIntent.characterId || '-'} 弃=${discarded ? '是' : '否'}`);
      }
    } catch (_) { /* 选源异常不阻断封珠：回落逐字旧路径（effectiveIntent 保持 pendingDestination 派生值） */ }
    // ═══════════════════════════════════════════════════════════════════════════════
    // ★★V-14 P5 W-2/W-3/W-4（令 §二）· **玩家邀她**（她邀你已通；本段补"你邀她"）
    //   · 载体：**同一个幕间**（`metadata.companionInterlude`），只 `initiator:'player'` 不同（D3）；
    //   · 位次：段 2.7（选源）**之后**、段 3 之前；只改 `effectiveIntent`（下面幕间/落库两消费面自动同源）；
    //   · 缺省 `playerInvite == null` ⇒ 整段不执行（不查库、不打针、`effectiveIntent` 逐字不动）；
    //   · **不写** `metadata.invite`（那是她的意向）；不改 `pendingDestination` 形状；
    //   · 开关 `DIALOGUE_INVITE=off` ⇒ 跳过（与邀请线同开关；off = 旧行为逐字）。
    // ═══════════════════════════════════════════════════════════════════════════════
    let playerIntent = null;
    // ★★P5J I-3/I-5/I-6/I-7（甲'）→ ★★V-26 J4（2026-12-14 定音：判定改由独立调用先行）：
    //   本段消费形状**不变**（`{decision, line, reason, blockStatus, declineReason?}`），只是来源从
    //   "收束正文里的判块"换成"独立判定结果"（`dialogueService._resolveInviteDecision` 产物）：
    //   · `judgeAnswer`：只在"玩家分支**真被考虑**"（她邀不优先、参数合法）时挂上——否则判定未被消费，
    //     也不打 `邀约-*` 针（避免假读数）；
    //   · ★V-25 W-4 + V-26 J4：`judgeAnswer` 在场但 `decision` 为空（判定失败/无判定/坏块）⇒
    //     **不建幕间**（不默认同意）；`judgeAnswer == null`（判定未启用/未透传）⇒ 旧行为（建幕间）逐字不动；
    //   · `inviteJudgeAccept`：显式 accept ⇒ I-6 仲裁面（accept 优先于 B：不写 `metadata.stay`、B 不参与）；
    //   · `inviteDecisionMeta`：decline/counter ⇒ 落 `metadata.inviteDecision`（I-5）。
    let judgeAnswer = null;
    let inviteJudgeAccept = false;
    let inviteDecisionMeta = null;
    // ★★R-P5J-2（P3 反核打回 · 雷定）：硬闸拒绝的**三档归因**（creator_lock|unconfigured|not_interactable）
    //   —— 只在硬闸分支（`declineReason` 为三值之一）写 `metadata.inviteDeclineReason`；
    //   AI 侧的 decline/counter 原因（她的台词理由）**不落此键**（那是叙事，不是归因）。
    let inviteDeclineReasonMeta = null;
    try {
      let p5On = false;
      try { p5On = require('./inviteMarker').isEnabled(); } catch (_) { p5On = false; }
      if (p5On && playerInvite && typeof playerInvite === 'object' && !Array.isArray(playerInvite)) {
        const pCharId = String(playerInvite.characterId || '').trim();
        // ★W-3 冲突闸：同轮既有她邀（她能兑现 **或** 已消费 `consumedBy`）又有 playerInvite
        //   ⇒ **以她邀为准**（一份意向一个兑现者 I-4；玩家入口仅在她的邀请不存在/不可用时可用）。
        //   ★③未解析（`inviteUnresolved`）不参与本闸：P3 已定"视同无有效邀请"，故不挡玩家。
        const herInviteWins = !!inviteMarker && !inviteUnresolved && (inviteUsable || inviteConsumed);
        if (herInviteWins) {
          inviteProbe('邀请-冲突',
            `档=${inviteSlot} 珠=${sharedBead?.entryId || '-'} 角色=${pCharId || '-'} 处置=按她邀`);
        } else if (!pCharId) {
          inviteProbe('邀请-玩家',
            `档=${inviteSlot} 珠=${sharedBead?.entryId || '-'} 角色=- 去向=同场 结果=拒 原因=参数非法`);
        } else {
          // ★★P5J：消费收束轮判定（kill ⇒ 不消费，I-8；缺省/null ⇒ 旧行为逐字）。
          try {
            const InviteAnswerMarker = require('./inviteAnswerMarker');
            if (InviteAnswerMarker.isEnabled() && inviteAnswer
                && typeof inviteAnswer === 'object' && !Array.isArray(inviteAnswer)) {
              judgeAnswer = inviteAnswer;
            }
          } catch (_) { judgeAnswer = null; }
          const judgeDecision = judgeAnswer ? String(judgeAnswer.decision || '') : '';
          // I-5：decline/counter ⇒ **不建幕间**（不设 playerIntent）；台词已由 AI 同轮写进收束正文（D2）；
          //      只落 `metadata.inviteDecision`（台词不落 metadata）。
          if (judgeDecision === 'decline' || judgeDecision === 'counter') {
            inviteDecisionMeta = judgeDecision;
            // ★R-P5J-2：硬闸三档归因（只在命中三值时落键；AI 侧 decline 不写）
            const declineReason = String(judgeAnswer.declineReason || '');
            try {
              const marker = require('./inviteAnswerMarker');
              if (declineReason && marker.GATE_REASONS.includes(declineReason)) {
                inviteDeclineReasonMeta = declineReason;
              }
            } catch (_) { inviteDeclineReasonMeta = null; }
          } else if (judgeDecision === 'accept' || !judgeAnswer) {
            // ★★V-25 W-4（TD-20261214-V25-INVITEFIX）：**缺块/坏块 ⇒ 不建幕间**（不得默认同意）。
            //   `judgeAnswer` 在场但 `decision` 为空 = 本轮 `INVITE_ANSWER` 缺块/坏块/半块
            //   （`_composeInviteAnswer` 把 missing/bad/stripped 一并折成 `decision:null`）
            //   ⇒ **不设 playerIntent、不建幕间**；由下方 `邀约-判定`/`邀约-兑现` 探针报
            //   `结果=缺块 建幕间=否`，前台一句「她没接这个话头」（不编造她的态度）。
            //   ★`judgeAnswer == null` = 判定未启用/未透传（kill 或旧调用）⇒ 逐字旧行为（I-8）。
            //   ★`accept` = 显式同意 ⇒ 记仲裁面（I-6）并建幕间（同旧）。
            if (judgeDecision === 'accept') inviteJudgeAccept = true;
            // ★W-4 同场归一：`sceneId === 当前场景` ⇒ `toScene=null`（同场同行；与她的"空场景=跟着走"
            //   在库上同为 null，但 `initiator` 把它们分开）。此处"当前场景"取**共享珠**（与幕间 fromScene 同源）。
            const p5From = sharedBead?.spacetime?.sceneId || sharedBead?.sceneId || '';
            let p5To = playerInvite.sceneId == null ? null : String(playerInvite.sceneId);
            if (p5To && p5To === p5From) p5To = null;
            playerIntent = {
              intentSource: 'player',
              characterId: pCharId,
              sceneId: p5To,
              reason: String(playerInvite.reason || '')
            };
            effectiveIntent = playerIntent;
          } else {
            // ★V-25 W-4：`judgeAnswer` 在场但 decision 为空（缺块/坏块/半块）⇒ **不建幕间**（不默认同意）。
            //   这里显式保持 playerIntent=null（不兜底成 accept）；由探针 `结果=缺块 建幕间=否` 留痕。
            playerIntent = null;
          }
        }
      }
    } catch (_) { /* 玩家意向构造失败不阻断封珠：回落逐字旧路径 */ }
    try {
      const pendingOwnerId = effectiveIntent.characterId || null;
      const pendingToScene = effectiveIntent.sceneId || null;
      const maybeFrom = sharedBead?.spacetime?.sceneId || sharedBead?.sceneId || '';
      // ★件5-①：空场景 invite（sceneId:null = 跟着走）也进幕间；**旧路径第二支恒假**
      //   （source 非 invite）⇒ 四条件与今天逐字等价。
      // ★V-14 P3 W-5：③未解析（`inviteUnresolved`）⇒ **整段不建幕间**（fail-closed）——
      //   即便此刻 `effectiveIntent` 已回落成 pendingDestination（"视同无有效邀请"），也不许拿它顶替她的邀请；
      //   角色位置处置交给既有兜底（段 5/scope 的 ③/不在 口径），本链不替她做主。
      const inviteEmptyScene = effectiveIntent.intentSource === 'invite' && effectiveIntent.sceneId === null;
      // ★★V-14 P5 W-2/W-4：玩家意向的空场景（"就在这儿"）= `toScene:null`，**也必须建幕间**
      //   （旧路径第三支恒假 ⇒ 本条四条件与今天逐字等价）。
      const playerSameScene = effectiveIntent.intentSource === 'player' && effectiveIntent.sceneId === null;
      // ★P5：`inviteUnresolved` 只挡"她的③"；玩家意向与她无关 ⇒ 不挡（旧路径第二支恒假）。
      if ((!inviteUnresolved || effectiveIntent.intentSource === 'player')
          && !skipExpandOffstage && pendingOwnerId && (pendingToScene || inviteEmptyScene || playerSameScene)
          && pendingToScene !== maybeFrom
          && characterBeads.has(String(pendingOwnerId))) {
        const PositionAuthority = require('./characterPositionAuthority');
        // ★此处尚在 step4 时间推进之前，`saveData` 还没有构造；单独只读一次存档判 mode，
        //   避免把“位置权威未读”误当成 at_origin（P3 反核：未定义变量会进 catch）。
        let preSave = null;
        try { preSave = await UserSave.findById(saveId).lean(); } catch (_) { /* 位置未知 ⇒ at_origin */ }
        const actualTime = preSave?.data?.worldState?.gameTime || sharedBead?.spacetime || null;
        // ★A 兜底（C-1 配套）：记游戏辰序；一辰内未答 ⇒ 可由 sweep 自动按“留下”收口。
        // ★T2b（P3 条件③ · 辰源唯一）：原实现就地手算 `toTotalYears × chenPerYear`（与 chenIndex 公式等价、
        //   值不变），仍属"第二处算 chen"。现改调 `PendingState.chenOf`（→ `characterPositionAuthority.chenIndex`），
        //   本服务不再出现第二份辰换算；失败静默 ⇒ 不设过期（保持旧行为）。
        const createdAtChen = PendingState.chenOf(actualTime);
        let mode = 'at_origin';
        try {
          const nowAt = PositionAuthority.resolveRuntimeLocation({
            saveData: preSave?.data, characterId: String(pendingOwnerId), gameTime: actualTime
          });
          if (nowAt && nowAt === pendingToScene) mode = 'at_destination';
          else if (nowAt && nowAt !== maybeFrom) mode = 'elsewhere';
        } catch (_) { /* 位置读失败 ⇒ 保守 at_origin */ }
        // ★件5-⑤：invite 空场景（跟着走）⇒ 她在本场带你走 ⇒ 固定 at_origin（不按"她已在/她在别处"分流）
        if (inviteEmptyScene) mode = 'at_origin';
        // ★★V-14 P5 W-2：玩家发起 ⇒ mode **固定 `at_origin`**（她从本场跟你走；W-4 同场亦同）
        if (effectiveIntent.intentSource === 'player') mode = 'at_origin';
        companionInterlude = {
          interludeId: sharedBead.entryId,
          ownerCharacterId: String(pendingOwnerId),
          fromScene: String(maybeFrom || ''),
          // ★件5-②：空场景 invite ⇒ `toScene` **明确存 null**（禁 `String(null)` 写成字符串 "null"）；
          //   旧路径位 `pendingToScene` 必真（四条件保证）⇒ `String(真值)` 逐字等价。
          toScene: effectiveIntent.sceneId == null ? null : String(effectiveIntent.sceneId),
          status: 'awaiting_choice',
          mode,
          choice: null,
          createdAt: closedAt.toISOString(),
          createdAtChen,
          // ★A 兜底：closeDialogue 随后还会推进 1 辰；若按 +1 记，幕间刚开就“过期”
          //   ⇒ 必须从“闭珠推进后”的下一辰起算，故 +2。
          expiresAtChen: Number.isFinite(createdAtChen) ? createdAtChen + 2 : null,
          resolvedAt: null
        };
        // ★★V-14 P5 W-2（additive）：玩家发起 ⇒ **显式** `initiator:'player'`；
        //   她发起 ⇒ **不写**该键（缺省 = `'npc'`，老幕间/她邀你的库形状逐字不变、不迁移）。
        if (effectiveIntent.intentSource === 'player') companionInterlude.initiator = 'player';
      }
    } catch (interludeErr) {
      Logger.warn('[DialogueBeadService.closeDialogue] 幕间构造失败（回落旧离场）:', interludeErr.message);
      companionInterlude = null;
    }

    // ★件5 探针③：invite 空场景建幕间成功（"跟着走"真兑现的正面读数；失败静默不阻断）
    if (companionInterlude && effectiveIntent.intentSource === 'invite' && effectiveIntent.sceneId === null) {
      inviteProbe('邀请-空场景',
        `档=${inviteSlot} 珠=${sharedBead?.entryId || '-'} 角色=${effectiveIntent.characterId || '-'}`
        + ` 解析=同场 结果=建幕间`);
    }

    // ★★V-14 P5 W-2 探针：玩家邀她（`结果=建` 的正读数；拒/冲突两态已在上面各打一行）。
    //   ★`珠=`/`角色=`/`去向=` 三键与令 §二 W-2 逐字对位；`去向=同场` = `toScene:null`（W-4）。
    if (playerIntent) {
      const playerBuilt = !!(companionInterlude && companionInterlude.initiator === 'player');
      inviteProbe('邀请-玩家',
        `档=${inviteSlot} 珠=${sharedBead?.entryId || '-'} 角色=${playerIntent.characterId || '-'}`
        + ` 去向=${playerIntent.sceneId == null ? '同场' : playerIntent.sceneId}`
        + ` 结果=${playerBuilt ? '建' : '拒'} 原因=${playerBuilt ? '-' : '幕间未建'}`);
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // ★★P5J I-7（TD-20261214-P5JUDGE）：探针 `邀约-判定` / `邀约-冲突` / `邀约-兑现`（单点·只在此处打）。
    //   · `judgeAnswer` 只在"玩家分支真被考虑"时存在（她邀优先/参数非法 ⇒ 判定未被消费 ⇒ 不打判针）；
    //   · 缺块/坏块 ⇒ `结果=缺块 建幕间=否`（★V-25 W-4：**不得默认同意**、不建幕间）；
    //   · ★V-25 W-7：`邀约-判定` 增 `建幕间=`（紧接 `结果=`，缺块即 `结果=缺块 建幕间=否`）；
    //     `邀约-兑现` 保持（同值同判据，不另算）。
    //   · 冲突 = 显式 accept + 同轮 B（stay/leave）⇒ accept 优先（I-6）。
    // ═══════════════════════════════════════════════════════════════════════════
    if (judgeAnswer) {
      const judgeDecision = String(judgeAnswer.decision || '');
      // ★V-26 J4：判定失败（独立调用失败/坏 JSON，`blockStatus='judge_failed'`）与"缺块"（旧块口径）分开报；
      //   两种都 `decision:null` ⇒ 不建幕间 + 前台「她没接这个话头」。
      const resultLabel = judgeDecision
        || (String(judgeAnswer.blockStatus || '') === 'judge_failed' ? '判定失败' : '缺块');
      const conflict = !!(inviteJudgeAccept && stayIntent);
      const why = String(judgeAnswer.reason || '')
        || (judgeAnswer.blockStatus ? `状=${judgeAnswer.blockStatus}` : '-');
      const judgeCharId = String((playerInvite && playerInvite.characterId) || '-');
      // ★V-25 W-7：玩家幕间是否真建（唯一判据 = `initiator==='player'`；与 `邀约-兑现` 同源）。
      const judgeBuilt = !!(companionInterlude && companionInterlude.initiator === 'player');
      inviteProbe('邀约-判定',
        `档=${inviteSlot} 珠=${sharedBead?.entryId || '-'} 角色=${judgeCharId}`
        + ` 结果=${resultLabel} 建幕间=${judgeBuilt ? '是' : '否'} 原因=${why} 有台词=${judgeAnswer.line ? '是' : '否'} 冲突=${conflict ? '是' : '否'}`);
      if (conflict) {
        inviteProbe('邀约-冲突',
          `档=${inviteSlot} 珠=${sharedBead?.entryId || '-'} 块=${judgeDecision}`
          + ` B=${stayIntent && stayIntent.stay === false ? '走' : '留'} 采用=邀约接受`);
      }
      inviteProbe('邀约-兑现',
        `档=${inviteSlot} 珠=${sharedBead?.entryId || '-'} 角色=${judgeCharId}`
        + ` 结果=${resultLabel} 建幕间=${judgeBuilt ? '是' : '否'}`);
    }

    // ★INV-4/T2：待定去向**必带时效**（C-1 同辰）。闭珠的既有铁律是"必推进 1 辰才返回"
    //   ⇒ 待定态从「推进后那一辰」起才可读 ⇒ 写入口用 +1/+2（与幕间 `:1157-1159` 同一理由）。
    //   ★历史珠无这两格 = 历史无时效（不回填、不按过期清；见 `pendingState.js` 头注）。
    // ★件5-⑥：invite ⇒ 以 `pendingDestination` 形状喂**有效意向**（保证 `/respond` 与幕间同源）；
    //   **无 invite ⇒ 入参与今天同一个对象（`pendingDestination` 本身，逐字不变）**。
    // ★★V-14 P5 W-2：玩家意向同法喂（第三支对旧路径恒假）——`/respond` 的自解析读口因此
    //   **一行不改**就能找到这颗珠：不同场走旧读口（sceneId 非空），同场走空场景独立读口（toScene 严格 null）。
    //   ★additive 一格 `initiator:'player'`（**只**在玩家分支）：它是前端"封珠后别再弹她邀你卡、
    //     改为当场兑现"的唯一投影口（与幕间 `initiator` 同判据，不另算一次）；她邀你分支**逐字不动**。
    const effectivePendingDestination = effectiveIntent.intentSource === 'invite'
      ? {
        characterId: effectiveIntent.characterId,
        sceneId: effectiveIntent.sceneId == null ? null : String(effectiveIntent.sceneId),
        summary: effectiveIntent.reason
      }
      : (effectiveIntent.intentSource === 'player'
        ? {
          characterId: effectiveIntent.characterId,
          sceneId: effectiveIntent.sceneId == null ? null : String(effectiveIntent.sceneId),
          summary: effectiveIntent.reason,
          initiator: 'player'
        }
        : pendingDestination);
    const pendingDestinationWrite = PendingState.withDeadlineAfterClose(
      effectivePendingDestination,
      sharedBead?.spacetime || null
    );

    // ═══════════════════════════════════════════════════════════════════════════
    // ★★V-19 P2B2-FIX **S-5**：`metadata.stay`（**additive·不改珠正文**）
    //   供审计/凝练（121 §2.4-②「选择本身就是一次决意，是来路的最佳候选」）。
    //   形状：`{stay, reason, toSceneName, resolvedSceneId, round, source}`；
    //   `source` = `收束轮|早块`（S-2 来路）、`round` = **决断来路轮**（早块=那一轮的轮次，收束轮=本轮 N/9）。
    //   ★开关开（缺省 on；kill=off/0/false）且 `stayIntent` 形状合法时写（否则不写键 = 旧形状逐字不变）。
    //   ★同一 `$set` 落库（不新增 updateOne）；不碰 segments/flesh/summary（不改正文）。
    // ═══════════════════════════════════════════════════════════════════════════
    const stayCeiling = isAtDialogueCeiling(
      sharedBead?.vrc?.dialogue_meta?.roundCount, sharedBead?.vrc?.dialogue_meta?.maxRounds
    );
    // ★防 JS `Number(null)===0` 陷阱：缺省 null/undefined 必须落回 stayCeiling.roundIndex（不能判成有限 0 得轮=0/9）
    const stayRoundIndexEffective = (sealRoundIndexOverride != null && Number.isFinite(Number(sealRoundIndexOverride)))
      ? Number(sealRoundIndexOverride)
      : stayCeiling.roundIndex;
    let stayMeta = null;
    try {
      const StayMarker = require('./stayMarker');
      // ★★P5J I-6（TD-20261214-P5JUDGE）：显式 accept ⇒ **accept 优先于 B**（该轮 `metadata.stay` 不写）。
      if (!inviteJudgeAccept && StayMarker.isEnabled()) {
        const normStay = StayMarker.normalizeIntent(stayIntent);
        if (normStay) {
          const srcRaw = (stayIntent && typeof stayIntent === 'object') ? String(stayIntent.source || '') : '';
          const srcRoundRaw = (stayIntent && typeof stayIntent === 'object' && stayIntent.sourceRound != null)
            ? Number(stayIntent.sourceRound) : NaN;
          stayMeta = {
            stay: normStay.stay,
            reason: normStay.reason,
            toSceneName: normStay.toSceneName == null ? null : String(normStay.toSceneName),
            resolvedSceneId: (stayIntent && stayIntent.resolvedSceneId != null) ? String(stayIntent.resolvedSceneId) : null,
            round: Number.isFinite(srcRoundRaw) ? srcRoundRaw : stayRoundIndexEffective,
            source: srcRaw === '早块' ? '早块' : (srcRaw === '独立' ? '独立' : '收束轮')
          };
        }
      }
    } catch (_) { stayMeta = null; }

    // ★★TD-20261214-XUZHU-P2C · **X-1**（令 §一）：**封珠辰**（additive；不回填历史珠）。
    //   · 辰源 = `PendingState.chenOf`（**唯一辰源**）——与上方 `withDeadlineAfterClose(…, sharedBead.spacetime)`
    //     的 `closeGameTime` **同一口径**（闭珠辰 = 共享珠开珠辰：对话期内不推时，封珠的 +1 辰在段 4 才发生）；
    //   · 供 X-2 续珠判据算「辰距」；**不可判辰 ⇒ 写 null**（键仍在，不按 null 当过期/不续的清口）。
    //   · 历史珠无此格 = 不可判 = 不续（不回填；同族纪律 `models/chronicle-v2.js` 时效两格"历史无时效"）。
    const sealedAtChen = PendingState.chenOf(sharedBead?.spacetime || null);

    const sharedUpdate = {
      $set: {
        'vrc.dialogue_meta.closeReason': closeReason,
        'vrc.dialogue_meta.pendingDestination': pendingDestinationWrite || null,
        'metadata.dialogueCloseReason': closeReason,
        // ★★V-19 P2c · X-1：封珠辰（same `$set`；additive；历史珠不回填）
        'metadata.sealedAtChen': sealedAtChen,
        // ★★MANUALCLOSE C-1：手动封珠来源（与封珠同一 `$set`）——`closeReason` 仍为 natural，enum 不动
        ...(dialogueCloseOrigin ? { 'metadata.dialogueCloseOrigin': String(dialogueCloseOrigin) } : {}),
        ...(stayMeta ? { 'metadata.stay': stayMeta } : {}),
        // ★★P5J I-5（TD-20261214-P5JUDGE · additive）：她的邀约判定（**decline/counter 才写**；
        //   accept/缺块 ⇒ 不写键 = 旧形状逐字）。台词**不落 metadata**（D2：只落收束正文 + 回包 line）。
        ...(inviteDecisionMeta ? { 'metadata.inviteDecision': inviteDecisionMeta } : {}),
        // ★★R-P5J-2（P3 反核打回 · 雷定 · additive）：硬闸拒绝**三档归因**
        //   `creator_lock|unconfigured|not_interactable`（数据/作者层归因，非角色意愿）。
        ...(inviteDeclineReasonMeta ? { 'metadata.inviteDeclineReason': inviteDeclineReasonMeta } : {})
      }
    };
    if (companionInterlude) {
      sharedUpdate.$set['metadata.companionInterlude'] = companionInterlude;
      // ★件5-⑦（I-4 一份意向一个兑现者）：建幕间成功 ⇒ **同一 `$set`** 写 `consumedBy`（标记已消费）。
      //   ★本块只写 consumedBy，**不顺手写任何过期/清除字段**（`frame-invariants:648-695` 的 ±200 字窗口禁区）。
      //   ★★MANUALCLOSE W-9：内存 marker（手动收束轮透传）**不写 consumedBy**——库里没有这颗 marker，
      //     写了只会留下"孤儿 consumedBy"；兑现由 `metadata.companionInterlude` + pendingDestination 承载。
      if (effectiveIntent.intentSource === 'invite' && !inviteVolatile) {
        sharedUpdate.$set['metadata.invite.consumedBy'] = {
          interludeId: sharedBead.entryId,
          status: 'awaiting_choice',
          choice: null,
          at: closedAt.toISOString()
        };
      }
    }
    if (isInterrupted) {
      sharedUpdate.$set['vrc.dialogue_meta.suspendedAt'] = closedAt;
    }
    if (positionChanged) {
      // P2-CB 为 P3 移动珠埋点：实际位置变化发生时由 timeEngine 补 actualDestination
      sharedUpdate.$set['metadata.positionChangedAtClose'] = true;
      sharedUpdate.$set['metadata.positionChangedAt'] = closedAt;
    }
    await ChronicleV2.updateOne(
      { entryId: sharedBead.entryId },
      sharedUpdate
    );

    // 2.5) #64 探针：有角色珠但 monologues 为空 ⇒ 静默 refs=0 的可观测护栏（不阻断封珠）
    if (characterBeads.size > 0 && (!Array.isArray(monologues) || monologues.length === 0)) {
      try {
        require('../utils/probeLogger').probe('封珠-独白缺失', `档=${String(saveId || '').slice(-8)} 角色珠=${characterBeads.size} monologues=0 reason=${closeReason || '-'}`);
      } catch (_) { /* 埋点静默 */ }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // ★★TD-20261213-V19SCOPE-P2A · W-4（令 §二 / Q-0 乙案）：**段 2.7「一次兑现」**
    //
    // 位次（S-4 的落地）：V-14 选源/幕间（段 2）之后、**段 4 的 `advance(1)` 之前**。
    //   ⇒ 换辰发生在 scope 关闭之后；**判据辰 H = 段 4 推辰【之前】的存档辰**（令 §三）。
    //   ★段 4 的 `advance(1)` **一行不动**（雷 11:18 明否「封珠不推辰」）。
    //
    // 读档：本段**自读一次 `lean`**（+1 查库/封珠）—— 令 §十一-1 明列的退路，取它 = 不碰段序。
    // 处置矩阵/判据/探针全部单源在 `dialogueScope.settle`（本处只接线，不写第二份判据）。
    // 失败语义：整段 try/catch ⇒ **永不抛穿**（不阻断封珠、不回滚 closed；令 §十一-3 不盲解除）。
    // ═══════════════════════════════════════════════════════════════════════════
    // ★V-19 P2b-2 件 b4：段 2.7 交给段 5 的**去向**（`{characterId: sceneId}`，只含 ②走-有去向 的角色）。
    //   · 只有**段 5** 会用它去兑现（一次 `expandOffstageMovement` + 一次 `updatePositions`）；
    //   · 段 2.7 自己**不写位置**（`settle` 在该支只"交段 5"、不解除也不写）⇒ 不双写。
    let scopeToSceneByChar = {};
    try {
      const DialogueScope = require('./dialogueScope');
      if (DialogueScope.isEnabled()) {
        let preData = null;
        try {
          const preSave = await UserSave.findById(saveId).lean();
          preData = (preSave && preSave.data) || null;
        } catch (e) {
          Logger.warn('[DialogueBeadService.closeDialogue] scope 判据读档失败（按 留-住场锚 兜底）:', e && e.message);
        }
        const H = preData?.worldState?.gameTime || sharedBead?.spacetime || null;
        const scopeScene = sharedBead?.spacetime?.sceneId || sharedBead?.sceneId || '';
        // ★★V-19 P2b-2 件 b4（令 §六 b4）：**B 的选源输入**——三样都由这里给，settle 不另猜：
        //   ① `stayIntent`/`stayCharacterId`：收束轮的去留决断 + 主对话对象（缺省 null ⇒ 不读 B）；
        //   ② `inviteIntent`：同轮**可用的** V-14 邀约意向（= 段 2 选源已认定的那份）⇒ 冲突闸的对面；
        //      只传 `intentSource==='invite'`（未消费 + 她在册），与幕间口径同源，不新造判据。
        //   ③ `stayRoundIndex|stayRoundMax`：`轮=N/9` 探针面，取**既有** `isAtDialogueCeiling`
        //      （不在这里再写一份 `roundCount+1` 的算法）。
        // ★P2B2-FIX：同一函数内只算一次 —— 复用上方 S-5 段已算的 `stayCeiling`
        //   （= 既有 `isAtDialogueCeiling`，判例㉑ 单口径；不在这里再写一份 roundCount+1）。
        const stayRound = stayCeiling;
        const scopeSettle = await DialogueScope.settle({
          gameId,
          saveId,
          sharedBead,
          characterBeads,
          scopeScene,
          H,
          preData,
          skipExpandOffstage,
          companionInterlude,
          saveSlot: String(saveId || '').slice(-8),
          // ★★P5J I-6（TD-20261214-P5JUDGE）：显式 accept ⇒ **accept 优先于 B**——
          //   B 不参与本场兑现（不交 stayIntent / 块状态；幕间优先本已存在，这里再断"两账并存"的可能）。
          stayIntent: inviteJudgeAccept ? null : stayIntent,
          stayCharacterId: inviteJudgeAccept ? null : stayCharacterId,
          stayBlockStatus: inviteJudgeAccept ? null : stayBlockStatus,
          inviteIntent: effectiveIntent.intentSource === 'invite' ? effectiveIntent : null,
          stayRoundIndex: stayRoundIndexEffective,
          stayRoundMax: stayRound.maxRounds
        });
        // ★件 b4（②走-有去向）：settle 的**去向**在此接住、**只有段 5 兑现一次**（不双写、不新写口）。
        if (scopeSettle && scopeSettle.toSceneByChar) scopeToSceneByChar = scopeSettle.toSceneByChar;
      }
    } catch (e) {
      // 兜底（settle 自身已永不抛；此处防接线/require 级异常）
      Logger.warn('[DialogueBeadService.closeDialogue] scope 兑现异常（不阻断封珠）:', e && e.message);
    }

    // 3) 角色珠：挂独白摘要到 monologueRefs
    if (Array.isArray(monologues) && monologues.length > 0) {
      for (const mono of monologues) {
        const charId = mono?.characterId;
        const summary = mono?.summary;
        if (!charId || !summary) continue;
        const charBead = characterBeads.get(charId);
        if (!charBead) continue;
        await ChronicleV2.updateOne(
          { entryId: charBead.entryId },
          {
            $push: {
              'vrc.dialogue_meta.monologueRefs': {
                characterId: charId,
                summary,
                createdAt: closedAt
              }
            }
          }
        );
      }
    }

    // 4) 推进时间 1 辰
    let advanceResult = null;
    let crossedDay = false;
    let crossedMonth = false;
    let oldGameTime = null;
    let newGameTimeRef = null;
    let saveData = null;
    try {
      const save = await UserSave.findById(saveId);
      if (save?.data?.worldState) {
        const worldState = save.data.worldState;
        oldGameTime = { ...worldState.gameTime };
        saveData = {
          gameId: save.gameId,
          saveId: save._id.toString(),
          worldState
        };
        const TimeEngine = require('./timeEngine');
        advanceResult = await TimeEngine.advance(saveData, 1);
        // 皇极经世时间推进后，保存 worldState
        // ★M21 核3（2026-11-05）：`saveData.worldState` 与 `save.data.worldState` **同引用**；
        //   advance 原地更新该对象并已自持久（M18-FIX2）⇒ 此处整块写回的是**最新值**，对 7 叶无害。
        //   ★仍是整块 worldState 写（窗口内并发 dot-path 写会被回退的潜在面）；本批不动，登记 109/回执。
        await UserSave.updateOne({ _id: saveId }, { $set: { 'data.worldState': saveData.worldState } });

        // 跨天检测：使用皇极经世时间（非现实时间）
        crossedDay = !!(advanceResult?.crossedHours || []).find(h => h.type === 'day');
        crossedMonth = !!(advanceResult?.crossedHours || []).find(h => h.type === 'month');
        const newGameTime = saveData.worldState.gameTime;
        newGameTimeRef = newGameTime;
        Logger.info(`[DialogueBeadService.closeDialogue] 封珠推进: ${this._formatGameTime(oldGameTime)} -> ${this._formatGameTime(newGameTime)}`);
      }
    } catch (e) {
      Logger.error('[DialogueBeadService.closeDialogue] 时间推进失败:', e.message);
    }

    // 5) P3-CB：对话珠闭后位置变更 → 展开观外 offstage 移动珠（潜龙→见龙）
    // S2（TD-20260915-MOVEMENT-UNBLOCK1）：`skipExpandOffstage` 由调用方**显式**声明跳过
    //   （同行移动已由玩家侧同行珠承载 ⇒ 不再靠位置写入顺序隐性抑制）。缺省 false = 行为零变化。
    try {
      // 部分历史珠子 spacetime 未带 sceneId，fallback 到顶层 sceneId
      const fromScene = sharedBead?.spacetime?.sceneId || sharedBead?.sceneId;
      const actualGameTime = saveData?.worldState?.gameTime || oldGameTime || sharedBead?.spacetime;
      // ★C5：`runtimeState` 变量已不再直读（位置权威统一走 characterPositionAuthority·含同辰判定）
      void saveData?.worldState?.runtimeState; // 保留读取语义占位（不再参与去向计算）
      const worldLocation = saveData?.worldState?.currentLocation;
      const pendingSceneId = pendingDestination?.sceneId || null;

      if (fromScene && actualGameTime && !skipExpandOffstage && !companionInterlude) {
        const expandedMovements = [];
        // ★C5（TD-20260916-COMPANION-FIX P2·影子口径收敛）：位置权威**只许经唯一口径读**
        //   —— 旧实现在此处**直读** `runtimeState.characterStates[charId].currentLocation`，
        //   **没有"同辰"判定** ⇒ 跨辰后位移早已失效、此处却仍按它算去向（与 `applyDisplacementToPresence`
        //   两套口径）。现统一走 `characterPositionAuthority.resolveRuntimeLocation`（含同辰判定）。
        const PositionAuthority = require('./characterPositionAuthority');
        // ★§九：**对话珠（本辰覆盖）＝打招呼** ⇒ 对在场角色续期（无位移者 no-op·留痕）
        try {
          for (const [cid0] of (characterBeads || [])) { await PositionAuthority.touchInteraction({ saveId, characterId: cid0, gameTime: actualGameTime }); }
        } catch (e) { Logger.warn('[DialogueBead] 随行续期失败（不阻断封珠）:', e.message); }
        for (const [charId, charBead] of characterBeads) {
          // 去向优先级：**B 决断（段 2.7 交来的 `toSceneByChar`）** > **pendingDestination 只属于其 characterId 归属者**
          //   > 位置权威 > worldState.currentLocation。
          // ★★A-24（2026-10-22 真机）：旧实现把 pendingSceneId 赋给**每个在场角色** ⇒
          //   银蕊邀请去野味轩、玩家拒绝后，同场林婉也被写去野味轩（角色栏却仍读怜香阁）；
          //   多 NPC 同场时“一个人的去向”变成了“全场去向”。
          //   旧数据无 characterId：仅**单角色**时沿用旧行为；多角色不再把 pending 扫给全场。
          // ★★V-19 P2b-2 件 b4（令 §六 b4 / 设计稿 §2.2 ②）：**B 的去向排在链首**——
          //   `settle` 对 ②走-有去向 的角色只"交段 5"（不解除、不写位置），兑现**只在这里发生一次**。
          //   ★一次兑现、不双写：本支仍是既有的 `expandOffstageMovement` + 末尾那**一次** `updatePositions`。
          //   ★B 不写 `pendingDestination`（那是 V-14 的写口）⇒ 这里走的是**独立的一条输入**，不是第二份意向落库。
          const stayToScene = (scopeToSceneByChar && scopeToSceneByChar[charId]) || null;
          const pendingOwnerId = pendingDestination?.characterId || null;
          const canUsePending = !!pendingSceneId && (
            pendingOwnerId
              ? String(charId) === String(pendingOwnerId)
              : characterBeads.size === 1
          );
          let toScene = stayToScene || (canUsePending ? pendingSceneId : null);
          if (!toScene) {
            toScene = PositionAuthority.resolveRuntimeLocation({ saveData, characterId: charId, gameTime: actualGameTime });
          }
          if (!toScene) {
            toScene = worldLocation;
          }

          if (toScene && toScene !== fromScene) {
            const expandResult = await this.expandOffstageMovement({
              gameId,
              saveId,
              characterId: charId,
              fromScene,
              toScene,
              gameTime: actualGameTime,
              npcMovementMeta: charBead?.npcMovementMeta || null,
              // ★P1-b：凝缩态时把过渡附言写到**这颗刚封的角色珠**上（逐字的「上一颗场景珠」）
              appendToBeadId: charBead?.entryId || null,
              // ★INV-6/T3 来路：闭珠展开路径 = 由**这颗刚封的角色珠**引发
              originType: 'bead',
              originId: charBead?.entryId || null
            });
            // ★P1-b：凝缩态没有新珠（entryId=null），但它**依然是「到过 toScene」**——
            //   只看 entryId 会把凝缩位移排除在"实际去向"之外，共享珠上的去向就此丢失。
            //   故 `condensed` 也算一条位移记录（它不建珠，但不是没发生）。
            if (expandResult.entryId || expandResult.condensed) {
              expandedMovements.push({ characterId: charId, toScene, ...expandResult });
            }
          }
        }

        // 把实际去向写回对话共享珠（取 pendingSceneId 或首个展开的 toScene）
        const actualSceneId = pendingSceneId || expandedMovements[0]?.toScene;
        if (actualSceneId) {
          await this.markActualDestination({ gameId, saveId, sceneId: actualSceneId });
        }

        // ★★A-17（2026-10-21 真机）：**观外移动珠展开 ≠ 位置已迁**。
        //   旧实现只写角色移动珠（驿站→野味轩）与对话 actualDestination，未写
        //   `runtimeState.characterStates[charId].currentLocation`；前端 CG/面板仍读旧位（驿站）。
        //   这里在展开成功后按 toScene 做**一次**原子多角色迁位；与同行 A0 的
        //   `_migratePositionOnArrival` 不重叠（A0 路径 skipExpandOffstage，不进本支）。
        if (expandedMovements.length) {
          const characters = expandedMovements
            .filter(m => m.characterId && m.toScene && m.toScene !== fromScene)
            .map(m => ({ characterId: String(m.characterId), npcLocation: String(m.toScene) }));
          if (characters.length) {
            try {
              await PositionAuthority.updatePositions({
                saveId,
                characters,
                gameTime: actualGameTime
              });
              try {
                const { probe } = require('../utils/probeLogger');
                if (typeof probe === 'function') {
                  probe('dialogue-offstage-position', `档=${String(saveId).slice(-8)} 角色=${characters.map(c => c.characterId).join(',')} 去向=${characters.map(c => c.npcLocation).join(',')}`);
                }
              } catch (_) { /* 探针不是业务 */ }
            } catch (posErr) {
              Logger.warn('[DialogueBeadService.closeDialogue] 观外移动迁位失败（不阻断封珠）:', posErr.message);
            }
          }
        }
      }
    } catch (e) {
      Logger.error('[DialogueBeadService.closeDialogue] 展开移动珠失败:', e.message);
    }

    // ★★F-42 批7 · P2（2026-11-27 雷定「observe 也隔离」）· **封珠一场一次批量二次声明 + 下游隔离**
    //   位次：**跨日/月/年凝练、辰凝、关系珠、told 之前**（本块在 §6 之前 ⇒ 审计结果先就绪）。
    //   · 串行 await，超时护栏在服务内（8s）；失败/跳过不阻断封珠、不抛穿：时间推进/closed 状态照常。
    //   · tainted（gap|unverified）或审计异常 ⇒ 跳过【跨日/月/年凝练 + 辰凝 + 关系珠 + told】；
    //     pass/skip（标准珠/旧珠）⇒ 照旧。observe 也隔离（P2 定音）。
    //   · 只写顶层 metadata.claimsAudit（含 tainted），不碰 vrc/segments；DIRECTOR_CLAIMS_SEAL=off ⇒ 整块不进。
    //   · P2b：tainted ⇒ **广播到本轮角色副本**（metadata.dialogueSharedBeadId 匹配）；失败只针/日志。
    //   · L-10（2026-12-25 17:44 雷续批，覆盖 11-27 P2b「live 独白不做隔离」旧口径）：live `subjective_sensing` **纳入隔离**——
    //     不猜 `dialogueSharedBeadId`、不切字符串，按「生成触发时刻窗口 [openMs, closeMs] + 现场场景锚 + 在场角色」打 taint，
    //     并配 tainted 独白珠封存不续写（契约：docs/会典/声明审计与taint隔离链路架构.md §六）。
    //   · 凝练口径（L-06 补功课后）：tainted 珠在凝练源池已被排除（才真正不再凝练；存量回填另案，本处不暗做重试）。
    //   · 惰性 require（避免 dialogueService ↔ dialogueBeadService 顶层循环依赖；调用期两模块均已加载）。
    let claimsGateSkip = false;
    let claimsGateVerdict = 'skip';
    let claimsGateReason = '';
    try {
      const DirectorClaimsAuditService = require('./directorClaimsAuditService');
      const sealMode = DirectorClaimsAuditService.resolveSealMode();
      if (sealMode !== 'off') {
        // 生产 AI 口：复用既有 dialogue 链（不新增 AI 配置/供应商）；settings 由既有 getAISettings 解析。
        const DialogueService = require('./dialogueService');
        // 2026-12-25 雷定音配套：给封珠审计传玩家真名/性别（事实标签用，零规则提示词；失败静默回退 '玩家'）
        let playerIdentityForAudit = null;
        try {
          const ucAudit = await require('./characterService').getUserCharacter(userId, saveId);
          if (ucAudit && (ucAudit.name || ucAudit.characterName)) {
            playerIdentityForAudit = { name: ucAudit.name || ucAudit.characterName, gender: ucAudit.gender || '', title: ucAudit.title || '' };
          }
        } catch (_) { /* 玩家身份读取失败不阻塞封珠审计 */ }
        // ★P0-B（TD-20261228-CLAIMS-TOLD-GRADE）：预取角色本场所闻传闻分级素材（失败静默 null，不阻塞封珠）
        let toldLinesForAudit = null;
        try {
          toldLinesForAudit = await DirectorClaimsAuditService.collectToldMaterialLinesForSeal(sharedBead);
        } catch (_) { toldLinesForAudit = null; }
        const claimsAudit = await DirectorClaimsAuditService.auditBead({
          bead: sharedBead,
          saveId,
          gameId,
          mode: sealMode,
          playerIdentity: playerIdentityForAudit,
          toldLines: toldLinesForAudit,
          callAI: async (auditPrompt, settings, auditCallOverrides = null) => {
            const st = settings || await DialogueService.getAISettings(userId);
            // ★2026-12-25 分批审计配套窄覆盖：专用审计 system + temp=0 + 关思考 + singleAttempt 不升额 + axios 超时对齐单批超时
            //   （修真机实测「导演小说家 system + 高思考链 + 8s 超时 ⇒ 批批 timeout ⇒ 仍隔离」次生断点；不改 verdict/tainted 判定口径）。
            return DialogueService.callAIAPI(auditPrompt, st, 'dialogue', { saveId }, auditCallOverrides || DirectorClaimsAuditService.buildAuditCallOverrides());
          }
        });
        claimsGateVerdict = claimsAudit.verdict;
        // ★P2b：写库失败不得静默——优先保证「不凝练」（decideIsolation 仍按 tainted 跳过），
        //   但必须落 `audit_write_failed` 针并记日志；写失败的 metadata 不可读 ⇒ 召回过滤可能漏回。
        try {
          await DirectorClaimsAuditService.writeClaimsAudit(sharedBead.entryId, claimsAudit, {
            directorMode: sharedBead.metadata && sharedBead.metadata.directorMode,
            // R8：带 gameId/saveId 更新守卫，避免跨档同 entryId 误写
            gameId,
            saveId
          });
        } catch (claimsWriteErr) {
          // 2026-12-25 L-06 补功课（Q-F42a-3 可靠性缓解）：首次写失败立即原样重试 1 次，降低共享珠漏标 taint 被后续读口漏回的概率
          let auditRetryOk = false;
          try {
            await DirectorClaimsAuditService.writeClaimsAudit(sharedBead.entryId, claimsAudit, {
              directorMode: sharedBead.metadata && sharedBead.metadata.directorMode,
              gameId,
              saveId
            });
            auditRetryOk = true;
            Logger.warn('[DialogueBeadService.closeDialogue] 声明审计写库首次失败后重试成功（tainted 已落库）:', claimsWriteErr.message);
          } catch (_) { /* 重试仍失败走下方原失败处理 */ }
          if (!auditRetryOk) {
            try { DirectorClaimsAuditService.probeAuditWriteFailed(sharedBead.entryId, 'audit_write_failed'); } catch (_) { /* 静默 */ }
            Logger.warn('[DialogueBeadService.closeDialogue] 声明审计写库失败（仍按 tainted 隔离/不凝练；召回可能漏回）:', claimsWriteErr.message);
          }
        }
        DirectorClaimsAuditService.probeAudit(sharedBead, claimsAudit);
        // ★P2b：taint 广播到本轮角色副本（按 metadata.dialogueSharedBeadId 匹配；失败只记/针，不阻断封珠）。
        if (claimsAudit.tainted === true) {
          const bcast = await DirectorClaimsAuditService.broadcastTaintToCopies({ sharedBead, audit: claimsAudit, gameId, saveId });
          DirectorClaimsAuditService.probeCopies(sharedBead, {
            copies: bcast.copies || 0,
            broadcast: bcast.ok ? 'ok' : 'fail',
            reason: bcast.ok ? (bcast.copies ? 'tainted' : 'no_copies') : 'broadcast_error'
          });
          if (!bcast.ok) {
            Logger.warn('[DialogueBeadService.closeDialogue] taint 副本广播失败（共享珠已 taint·副本可能漏回·不阻断封珠）:', bcast.error && bcast.error.message);
          }
        } else {
          DirectorClaimsAuditService.probeCopies(sharedBead, { copies: 0, broadcast: '0', reason: 'not_tainted' });
        }
        const decision = DirectorClaimsAuditService.decideIsolation({ audit: claimsAudit });
        claimsGateSkip = decision.skip === true;
        claimsGateReason = decision.reason || '';
        // ★TD-20261226-DIRECTOR-ALL-MODES（雷定音：审查阈值与强度长期留痕）：在 decision 与 claimsGateSkip 定案之后写 JSONL 流水。
        //   独立 try/catch + Logger.debug（不静默吞 ReferenceError 类代码错误，也绝不触碰正式隔离）。
        try {
          if (typeof DirectorClaimsAuditService.appendClaimsMetricsRecord === 'function') {
            void DirectorClaimsAuditService.appendClaimsMetricsRecord({
              ts: new Date().toISOString(),
              contextTag: 'production_close',
              chainKind: 'formal_audit',
              entryId: sharedBead.entryId || null,
              saveId: saveId || null,
              gameId: gameId || null,
              directorMode: (sharedBead.metadata && sharedBead.metadata.directorMode) || null,
              dialogueChain: (sharedBead.metadata && sharedBead.metadata.dialogueChain) || null,
              auditConfig: claimsAudit.auditConfig || null,
              verdict: claimsAudit.verdict || null,
              reasons: Array.isArray(claimsAudit.reasons) ? claimsAudit.reasons : [],
              unsupportedCount: claimsAudit.unsupportedCount || 0,
              confirmedUnsupportedCount: (claimsAudit.stats && claimsAudit.stats.confirmedUnsupportedCount) || 0,
              tainted: claimsAudit.tainted === true,
              wouldIsolate: decision.skip === true,
              auditedSegments: (claimsAudit.stats && claimsAudit.stats.auditedSegments) || 0,
              durationMs: claimsAudit.durationMs || 0
            });
          }
        } catch (metricErr) {
          try { Logger.debug('[ClaimsMetrics] 封珠指标流水追加异常（不阻断封珠与隔离）:', metricErr.message); } catch (_) { /* 日志失败静默 */ }
        }
        // ★纯观测旁路（雷 A 口径：默认新判据 persona_facts_v1）：后台真审只写 metadata.claimsObserve 并记 JSONL。
        //   上方 claimsAudit 与 claimsGateSkip 已定案；独立 try/catch 确保旁路异常绝不触碰正式隔离与封珠。
        try {
          if (typeof DirectorClaimsAuditService.scheduleStandardSingleObserve === 'function') {
            DirectorClaimsAuditService.scheduleStandardSingleObserve({
              bead: sharedBead,
              saveId,
              gameId,
              userId,
              mode: sealMode,
              playerIdentity: playerIdentityForAudit,
              callAI: async (auditPrompt, settings, auditCallOverrides = null) => {
                const st = settings || await DialogueService.getAISettings(userId);
                return DialogueService.callAIAPI(auditPrompt, st, 'dialogue', { saveId }, auditCallOverrides || DirectorClaimsAuditService.buildAuditCallOverrides());
              }
            });
          }
        } catch (obsErr) {
          try { Logger.debug('[ClaimsObserve] 旁路观测调度异常（不触碰 claimsGateSkip）:', obsErr.message); } catch (_) { /* 日志失败静默 */ }
        }
      }
    } catch (claimsAuditErr) {
      // 审计异常 ⇒ 同样隔离（fail-closed 到"不喂凝练/关系/told"），封珠继续。
      Logger.warn('[DialogueBeadService.closeDialogue] 导演声明批量审计失败（P2·不阻断封珠·按 tainted 隔离）:', claimsAuditErr.message);
      claimsGateSkip = true;
      claimsGateVerdict = 'unverified';
      claimsGateReason = 'audit_error';
      // ★P2b 窄核（阻断级返工）：异常路径也必须**广播副本**——
      //   AI 超时/异常时若只写共享珠，角色副本无 tainted ⇒ scene/action/chronicle 三读口过滤失效。
      //   合成 verdict=unverified/tainted 记录；共享珠写失败也继续尝试广播；广播失败只针/日志，不阻断封珠。
      try {
        const DirectorClaimsAuditService = require('./directorClaimsAuditService');
        const syntheticAudit = DirectorClaimsAuditService.buildAuditExceptionRecord(sharedBead);
        try {
          await DirectorClaimsAuditService.writeClaimsAudit(sharedBead.entryId, syntheticAudit, {
            directorMode: sharedBead.metadata && sharedBead.metadata.directorMode,
            gameId,
            saveId
          });
        } catch (we) {
          try { DirectorClaimsAuditService.probeAuditWriteFailed(sharedBead.entryId, 'audit_write_failed'); } catch (_) { /* 静默 */ }
          Logger.warn('[DialogueBeadService.closeDialogue] 异常路径 tainted 写库失败（继续尝试副本广播）:', we.message);
        }
        const bcast = await DirectorClaimsAuditService.broadcastTaintToCopies({
          sharedBead, audit: syntheticAudit, gameId, saveId
        });
        DirectorClaimsAuditService.probeCopies(sharedBead, {
          copies: bcast.copies || 0,
          broadcast: bcast.ok ? 'ok' : 'fail',
          reason: bcast.ok ? (bcast.copies ? 'tainted' : 'no_copies') : 'broadcast_error'
        });
        if (!bcast.ok) {
          Logger.warn('[DialogueBeadService.closeDialogue] 异常路径 taint 副本广播失败（副本可能漏回·不阻断封珠）:', bcast.error && bcast.error.message);
        }
      } catch (_) { /* 异常路径兜底静默（不阻断封珠） */ }
    }
    if (claimsGateSkip) {
      try {
        require('./directorClaimsAuditService').probeIsolation(sharedBead, {
          verdict: claimsGateVerdict,
          reason: claimsGateReason || 'tainted',
          applied: true
        });
      } catch (_) { /* 埋点失败静默 */ }
      Logger.warn('[DialogueBeadService.closeDialogue] 声明审计 tainted ⇒ 跳过跨日凝练/辰凝/关系/told（封珠继续）');
      // ★L-10（雷 2026-12-25 17:44 批）：同源于 claimsGateSkip 把本场 live `subjective_sensing` 独白一并打 taint。
      //   判据 = 生成触发时刻 lastSenseTriggeredAt ∈ [openMs, closeMs] + 现场场景锚 + 本场角色；含三通道中的①窗口登记与②写时自查（服务端内部注册）。
      //   ③20s 幂等补扫在下方排定（非 test 环境），跨进程重启兜底在飞慢独白；全部失败静默不阻断封珠。
      try {
        const SubjectiveSensingService = require('./SubjectiveSensingService');
        const lsNowMs = Date.now();
        const parsedOpen = sharedBead?.createdAt ? new Date(sharedBead.createdAt).getTime() : NaN;
        const lsOpenMs = Number.isFinite(parsedOpen) ? parsedOpen : (lsNowMs - 30 * 60 * 1000);
        const lsCharIds = (characterBeads && typeof characterBeads.keys === 'function' && characterBeads.size > 0)
          ? Array.from(characterBeads.keys()).map(String)
          : (Array.isArray(sharedBead?.participants)
              ? [...new Set(sharedBead.participants.map(String).filter(p => p && !/^(player|玩家)$/i.test(p)))]
              : []);
        const lsArgs = {
          gameId, saveId,
          sceneId: sharedBead?.spacetime?.sceneId || sharedBead?.sceneId || '',
          charIds: lsCharIds,
          openMs: lsOpenMs,
          closeMs: lsNowMs,
          auditLike: { verdict: claimsGateVerdict || 'gap', reasons: [claimsGateReason || 'tainted'] },
          sharedEntryId: String(sharedBead?.entryId || '')
        };
        await SubjectiveSensingService.markLiveSensingTaintedForDialogue({ ...lsArgs, registerWindow: true });
        if (process.env.NODE_ENV !== 'test') {
          const delayMs = SubjectiveSensingService.LIVE_TAINT_SWEEP_DELAY_MS || 20000;
          setTimeout(() => {
            try {
              SubjectiveSensingService.sweepLiveSensingTaintWindow(lsArgs).catch(() => { /* 补扫失败静默 */ });
            } catch (_) { /* 静默 */ }
          }, delayMs).unref();
        }
      } catch (liveTaintErr) {
        Logger.warn('[DialogueBeadService.closeDialogue] L-10 live 独白 taint 打标异常（不阻断封珠）:', liveTaintErr?.message);
      }
    }

    // 6) 若跨天，对旧一天触发日凝练
    if (crossedDay && oldGameTime && !claimsGateSkip) {
      try {
        // ★TD-20261115-WORLDCOND-FIX 件④：单旧日 → 日级 Range（多日跳跃补中间日·
        //   照下方 :1499-1505 月 Range 同形；newGameTimeRef 非空有证——:1364-1367
        //   crossedDay ⇒ advance 成功 ⇒ 已赋值，`|| oldGameTime` 仅防御）
        await chronicleService.triggerDayConsolidationRange(
          gameId,
          saveId,
          oldGameTime,
          newGameTimeRef || oldGameTime,
          userId
        );
        Logger.info(`[DialogueBeadService.closeDialogue] 跨天触发日凝练: ${this._formatGameTime(oldGameTime)}`);
      } catch (e) {
        Logger.error('[DialogueBeadService.closeDialogue] 日凝练触发失败:', e.message);
      }
    }

    // 6b) 若跨月，对旧一月触发月凝练（观外 P3：世界月珠+势力月珠，零 AI；R4 逐月）
    if (crossedMonth && oldGameTime && !claimsGateSkip) {
      try {
        await chronicleService.triggerMonthConsolidationRange(
          gameId,
          saveId,
          oldGameTime,
          newGameTimeRef || oldGameTime,
          userId
        );
        Logger.info(`[DialogueBeadService.closeDialogue] 跨月触发月凝练: ${this._formatGameTime(oldGameTime)}`);
      } catch (e) {
        Logger.error('[DialogueBeadService.closeDialogue] 月凝练触发失败:', e.message);
      }
    }

    // 6c) 若跨年，对旧一年触发年凝练（GW-019 雷定音：日→月→年都要补）
    const crossedYear = newGameTimeRef && oldGameTime && newGameTimeRef.year > oldGameTime.year;
    if (crossedYear && !claimsGateSkip) {
      try {
        await chronicleService.triggerYearConsolidationRange(
          gameId,
          saveId,
          oldGameTime,
          newGameTimeRef,
          userId
        );
        Logger.info(`[DialogueBeadService.closeDialogue] 跨年触发年凝练: ${this._formatGameTime(oldGameTime)}`);
      } catch (e) {
        Logger.error('[DialogueBeadService.closeDialogue] 年凝练触发失败:', e.message);
      }
    }

    // 7) SPRINT-33-P0: 编排账本写入（凝之记忆）
    try {
      const UserSave = require('../models/userSave');
      const save = await UserSave.findById(saveId);
      if (save?.data) {
        const ledger = save.data.orchestration || { scenes: [], continuity: {} };
        const segments = sharedBead?.vrc?.dialogue_meta?.segments || [];
        const presentIds = Array.from(characterBeads.keys());

        // 账本舞台维度只统计 NPC 发言（会典示例：speakers 为角色发言次数）
        const npcSegments = segments.filter(seg => seg.speakerId !== 'player');
        const speakers = {};
        for (const seg of npcSegments) {
          const sid = seg.speakerId || seg.characterId;
          if (sid) speakers[sid] = (speakers[sid] || 0) + 1;
        }
        const silence = presentIds.filter(id => !speakers[id]);

        // 张力峰值 → climax（YAO-DIR-EMOTION-A1：补 characterId——读谱端中文名映射用）
        let climax = null;
        for (const seg of npcSegments) {
          const t = seg.tension || 0;
          if (!climax || t > (climax.tension || 0)) {
            climax = { type: seg.type || 'speech', atBead: sharedBead.entryId, tension: t, characterId: seg.speakerId || null };
          }
        }

        // YAO-DIR-EMOTION-A3/A4：四境映射 + 息数修正——
        // 旧值：phase='append'（vrc 元数据的「追加轮次」语义，非四境枚举）breath=NPC段数（LEDGER-01 口径错）。
        // 四境映射表权威 = constants/beadExpansion.js DIALOGUE_PHASE_TO_REALM（open→entry/append→deep/closed→exit）；
        // breath=封珠珠 roundCount（第几息，≤maxRounds=9），roundCount 缺省回退段数（LEDGER-01 修法）。
        const vrcPhase = sharedBead?.vrc?.dialogue_meta?.phase || '';
        const phaseFour = DIALOGUE_PHASE_TO_REALM[vrcPhase] || DIALOGUE_PHASE_TO_REALM[DIALOGUE_PHASE.APPEND];
        const roundCount = sharedBead?.vrc?.dialogue_meta?.roundCount;
        const breath = (Number.isInteger(roundCount) && roundCount > 0) ? Math.min(roundCount, 9) : (npcSegments.length || 0);

        ledger.scenes.push({
          sceneId: sharedBead?.spacetime?.sceneId || sharedBead?.sceneId || '',
          beadId: sharedBead.entryId,
          phase: phaseFour,
          breath,
          speakers,
          silence,
          climax: climax ? { type: climax.type, atBead: climax.atBead } : null,
          choices: [],
          // 2026-09-17 F-a（银蕊「前日思过崖」文体幻觉案）：补存该幕游戏内时空——【上一幕】渲染时间锚的数据源
          // （scenes 为 Mixed 子 schema·不剥皮；orchestration 声明见 `OrchestrationSchema`（userSave.js 原 :184））
          sceneTime: sharedBead?.spacetime
            ? { year: sharedBead.spacetime.year, month: sharedBead.spacetime.month, day: sharedBead.spacetime.day, hour: sharedBead.spacetime.hour }
            : null,
          closedAt: new Date()
        });

        // continuity 重算（最近 5 幕）
        const recent = ledger.scenes.slice(-5);
        const speakCount = {};
        for (const s of recent) {
          for (const [cid, n] of Object.entries(s.speakers || {})) {
            speakCount[cid] = (speakCount[cid] || 0) + n;
          }
        }
        // YAO-DIR-EMOTION-A2 边界（2026-08-24 雷定音：按场景处理——当前场景在场者才有冷落意义，
        // 不在场角色属观外范围，不进被冷落/主导名单）——旧实现跨幕统计所有发言者含不在场者，
        // 单人导演场实证「被冷落：char_1779199549073、陆苍雪、…」混合 ID 即此根因。
        const inScene = new Set(presentIds);
        const totalSpeaks = Object.values(speakCount).reduce((a, b) => a + b, 0) || 1;
        const underplayed = Object.entries(speakCount)
          .filter(([cid, n]) => inScene.has(cid) && n / totalSpeaks < 0.15)
          .map(([cid]) => cid);
        const overplayed = Object.entries(speakCount)
          .filter(([cid, n]) => inScene.has(cid) && n / totalSpeaks > 0.5)
          .map(([cid]) => cid);

        ledger.continuity = {
          lastScene: sharedBead?.spacetime?.sceneId || sharedBead?.sceneId || ledger.continuity?.lastScene || '',
          lastClimax: ledger.scenes[ledger.scenes.length - 1]?.climax || null,
          underplayed,
          overplayed
        };

        // 2026-08-09 契约暗卫修复：校验写入结果——strict 剥离曾导致 $set 静默无操作
        // 但下方仍打「已写入」误导日志（WATCH-ORCH-02 DATA_QUALITY）。schema 已声明后，
        // 以 modifiedCount 为准，失败走 warn（非阻塞设计 TD-P0 不变）。
        // ★★R-1（D 批）：**禁止整账 `$set`** —— 旧写法 `$set: {'data.orchestration': ledger}` 会把
        //   并发写入的 `journeys[]`（S-每息/定向）整格覆盖（静默丢账）。现改为**定向子路径**：
        //   只写本函数负责的两格（scenes/continuity），journeys 交给唯一定向写口 `narrativeLedger`。
        const writeResult = await UserSave.updateOne(
          { _id: saveId },
          { $set: { 'data.orchestration.scenes': ledger.scenes, 'data.orchestration.continuity': ledger.continuity } }
        );
        // YAO-DIR-EMOTION（2026-08-24）：账本数据质量针——phase 四境枚举/breath≤9/高潮类型，TEST-GUIDE D-验7 对账
        try {
          const { probe } = require('../utils/probeLogger');
          const lastSc = ledger.scenes[ledger.scenes.length - 1];
          probe('账本-写入', `幕#${ledger.scenes.length} 场景=${lastSc?.sceneId || '-'} 四境=${lastSc?.phase || '-'} 息=${lastSc?.breath ?? '-'}/9 高潮=${lastSc?.climax?.type || '无'} 被冷落=${(ledger.continuity?.underplayed || []).length}人 主导=${(ledger.continuity?.overplayed || []).join('、') || '无'}`);
        } catch (_) { /* 埋点静默 */ }
        // SPRINT-33-OBS: 账本快照落盘（实测对照材料）
        try {
          const fs = require('fs');
          const path = require('path');
          const logFile = path.join(__dirname, '../logs/ledger-snapshots.log');
          fs.appendFileSync(logFile,
            `\n[${new Date().toISOString()}] save=${saveId} 封珠#${ledger.scenes.length}\n` +
            `scenes[last]=${JSON.stringify(ledger.scenes[ledger.scenes.length - 1], null, 2)}\n` +
            `continuity=${JSON.stringify(ledger.continuity)}\n`
          );
        } catch (snapErr) { /* 落盘失败静默 */ }
        if (writeResult?.modifiedCount > 0) {
          Logger.info(`[DialogueBeadService.closeDialogue] 编排账本已写入: scenes=${ledger.scenes.length}`);
        } else {
          Logger.warn(`[DialogueBeadService.closeDialogue] 编排账本写入未生效（modifiedCount=0）: scenes=${ledger.scenes.length}，请检查 data schema 是否声明 orchestration`);
        }
      }
    } catch (ledgerErr) {
      Logger.warn('[DialogueBeadService.closeDialogue] 编排账本写入失败（非阻塞）:', ledgerErr.message);
    }

    // ★★F-42 批7 · P2：审计已前移至「跨日/月/年凝练之前」（见上方 §5.5），此处不再重复调用。

    // 8) 封珠即凝（TD-P39P0，2026-08-12 雷定音）：异步辰级凝练——每在场角色各凝一颗辰珠记忆
    // 不 await（不阻塞封珠返回）；失败仅记日志（凝练可重试，封珠不可回滚）
    // 时间基准取 oldGameTime（封珠推进前的对话辰位，QMZ-008 对话期间时间冻结）
    // ★P2：tainted ⇒ 跳过辰凝（told 在 _scheduleChenCondense 内，随之中断）。
    if (!claimsGateSkip) {
      this._scheduleChenCondense({
        gameId,
        saveId,
        userId,
        sharedBeadId: sharedBead.entryId,
        presentCharacterIds: Array.from(characterBeads.keys()),
        // ★P3 M2：无主元数据只归属给本次收束的主对话对象/被邀对象，不广播给旁观者。
        stayCharacterId: stayCharacterId || null,
        inviteCharacterId: (playerInvite && playerInvite.characterId) ? String(playerInvite.characterId) : null,
        gameTime: oldGameTime
      }).catch(err => Logger.error('[ChenCondense] 封珠即凝失败（不阻塞）:', err.message));
    } else {
      Logger.info('[DialogueBeadService.closeDialogue] 声明 tainted ⇒ 跳过辰级凝练（含 told）');
    }

    // ★★TD-20261030-RELATION-B（M2/M3/M6）：**封珠即凝·关系珠**——fire-and-forget，不 await、失败静默、不污染封珠。
    //   素材 = 本场共享珠 `segments` 原文（不是辰凝摘要）+ 本场 present（同场亲历才有依据·R-3）。
    try {
      // ★P2：tainted ⇒ 不发起关系珠；pass/skip 照旧
      if (!claimsGateSkip) void this._fireRelationshipBeads({
        gameId, saveId, userId,
        presentCharacterIds: Array.from(characterBeads.keys()),   // ★M2 修复：复用既有 presentCharacterIds（closeDialogue 内无 presentCharacters）
        segments: sharedBead?.vrc?.dialogue_meta?.segments || [],
        gameTime: oldGameTime,
        // ★同 bug 类：closeDialogue 内亦无 sceneId 变量（Lead 只核了 presentCharacters）⇒ 从共享珠取（同 maybeFrom 口径）
        sceneId: sharedBead?.spacetime?.sceneId || sharedBead?.sceneId || ''
      }).catch(() => { /* 侧链失败静默 */ });
    } catch (_) { /* 关系珠侧链失败静默·不阻塞封珠 */ }
    if (claimsGateSkip) Logger.info('[DialogueBeadService.closeDialogue] 声明 tainted ⇒ 跳过关系珠');
    Logger.info(`[DialogueBeadService] closeDialogue 成功: entries=${entryIds.length}, closeReason=${closeReason}, crossedDay=${crossedDay}`);
    // ★★V-19 P2c · X-5（additive）：`/close` 回包「可续」信号（只判本珠资格；Q4：不自动开珠）
    const continuable = this.buildContinuableSignal(sharedBead, sealedAtChen);
    return {
      // ★B-1 形状①（成功封珠·判例㉑）：`sharedEntryId` = "本轮落库成功"的**唯一判据**——
      //   `dialogueService.js:3126` 与 appendRound 9 息封顶（B-2）都只读它（旧实现缺此键 ⇒
      //   第 9 息被误判"落库未成功"，V-9 病根之一）。
      sharedEntryId: sharedBead.entryId,
      closedEntryIds: entryIds,
      phase: DIALOGUE_PHASE.CLOSED,
      closeReason,
      pendingDestination: pendingDestinationWrite || null,
      advanceResult,
      crossedDay,
      // ★sealed:true = 封珠终态信号（前端 F-2' 据 phase/sealed 退出会话态；不再靠"再点一次 /close"试探）。
      sealed: true,
      // ★★V-19 P2c · X-5（additive）：`continuable:{ok,reason,prevEntryId}` —— 前端"可续"信号（UI 留 V-24）。
      //   旧消费方忽略该键即可；`/close` 路由按存在性 additive 回带（桩/旧调用无该键 ⇒ 旧回包形状逐字）。
      continuable
    };
  }

  /**
   * 封珠即凝（TD-P39P0，2026-08-12 雷定音）：辰级凝练——每在场角色各凝一颗辰珠记忆
   *
   * 设计：
   * - 异步不阻塞：closeDialogue 尾部触发，失败仅记日志（凝练可重试，封珠不可回滚）
   * - 素材：共享珠 segments 气血全文 + 角色珠 perceptions/monologueRefs（封珠后新鲜读——
   *   内存态 characterBeads 不含步骤 3 刚挂上的 monologueRefs）
   * - 写入：角色珠 subjectiveVersions[charId].memory = { summary, sourceBeadId, gameDate, gameHour, layer:'chen' }
   * - AI 配置：显式使用用户 AI 设置（DEBT-09 教训：不走默认云端预设）
   * - 兜底守卫：condenseEx fellBack（无 Key/校验失败的 prompt 回声兜底）不写入——
   *   拼接回声不是记忆，宁缺毋滥（凝练可重试，脏记忆会污染消费链）
   */
  /**
   * ★★T-05 / B2甲-1（Y-B1=甲 · P1-20261021-B2 §一 B2-4/B2-7）· **待裁决的变爻见证（只读）**
   *
   * 唯一消费口 = `_scheduleChenCondense`（每角色循环前调用）。只读：
   *   `ownerType:'player' + beadType:'movement' + metadata.yaoWitness.characterIds 含 charId
   *    + 未被该 char 消费`；`sealedAt` 倒序 **limit 2**（P1 限量）。
   * ★不筛 `layerStatus`（blocked 珠标冷后见证仍可消费——B1/B2 交叉）；旧珠无 witness 天然为空。
   * @returns {Promise<Array>} witness 列表（追加 `_playerBeadEntryId` 供消费标记用）
   */
  /**
   * ★★TD-20261030-RELATION-B（M2/M3/M6）· 封珠即凝·关系珠（fire-and-forget 侧链）
   *
   * 目的：解「日常无爻动 ⇒ 无关系标签」（批一 only 爻变链才凝）。本函数在**普通封珠**后也产关系珠。
   * 纪律：①不 await（封珠热路径）②失败静默只 probe ③不碰 favor/trust/mood ④素材 = 本场 segments 原文
   * ⑤AI 复用 `relationLabelService.condenseRelationLabel`（A2 第三人称关系称谓口径，不新造 prompt）
   * ⑥幂等键 = `saveId|主体|对方|辰`（先查后写；同辰同对最多 1 颗）。
   * @returns {void}
   */
  static async _fireRelationshipBeads({ gameId, saveId, userId = null, presentCharacterIds = [], segments = [], gameTime = null, sceneId = '' } = {}) {
    const probe = (line) => {
      try { require('../utils/probeLogger').probe('关系-凝练', '调=pair ' + line); } catch (_) { /* 埋点静默 */ }
    };
    // ★M3：入口必打（在任何 early-return 之前）——下次能一眼看出"到底进没进函数"
    try { probe(`结果=enter 主体=- 对方=- 辰=- 角色珠数=${(Array.isArray(presentCharacterIds) ? presentCharacterIds.length : 0)}`); } catch (_) { /* 埋点静默 */ }
    try {
      if (!gameId || !saveId) { probe('结果=skip 原因=no_save 主体=- 对方=- 辰=-'); return; }
      // ★M17-3：内部自取玩家角色（不改 closeDialogue 签名；+1 查询/封珠）
      //   A UserCharacter 文档 ⇒ characterId || _id；B 存档内嵌（_id:false）⇒ 仅 characterId，空则跳过；C null ⇒ 跳过
      // ★M17-P4（2026-11-02）：**超时护栏** —— 该取数是"锦上添花"，绝不许让整个侧链卡死。
      //   若 >400ms 未返回（DB 慢/挂/测试桩未接）⇒ 视为无玩家（退回 NPC↔NPC），并留一条降级针。
      let playerId = '';
      let _ucTimer = null;
      try {
        if (userId && saveId) {
          const CharacterService = require('./characterService');
          const TO = Symbol.for('M17_TIMEOUT');
          const uc = await Promise.race([
            CharacterService.getUserCharacter(userId, saveId),
            new Promise((resolve) => { _ucTimer = setTimeout(() => resolve(TO), 400); })
          ]);
          if (uc === TO) {
            probe('结果=degrade 主体=- 对方=- 辰=- 原因=取玩家超时(400ms)改用NPC↔NPC');
          } else if (uc) {
            playerId = String(uc.characterId || uc._id || '').trim();
          }
        }
      } catch (_) { playerId = ''; } finally {
        // ★M17-P4：必须清定时器 —— 否则 jest 报 "did not exit" 且跨用例污染（实测：单独跑绿、全量跑红）
        if (_ucTimer) { try { clearTimeout(_ucTimer); } catch (_) { /* 静默 */ } }
      }
      const ids = (Array.isArray(presentCharacterIds) ? presentCharacterIds : [])
        .map(v => String(v || ''))
        .filter(Boolean)
        .slice(0, 32);
      if (playerId && !ids.includes(playerId)) ids.push(playerId);   // ★M17：玩家 id 进候选
      if (!ids.length) { probe('结果=skip 原因=no_present_ids 主体=- 对方=- 辰=- 角色珠数=0'); return; }
      // ★M2 甲案：**一次批量** Character.find 补名（不许循环查库）
      let chars = [];
      try {
        // ★M17-1：双集合补名（Character ∪ UserCharacter）；查不到名字 ⇒ 从候选剔除（不许编造）
        // ★M17-P4：**集合存在性守卫** —— models 未接线（如测试 mock 只给 Character）时不许整段抛；
        //   否则外层 catch 吞掉 ⇒ 关系珠全灭且不可见。缺 UserCharacter ⇒ 退回 NPC↔NPC（不退化）。
        const modelsRef = require('../models');
        const CharacterModel = modelsRef.Character;
        const UserCharacterModel = modelsRef.UserCharacter;
        const npcDocs = CharacterModel ? await CharacterModel.find({ _id: { $in: ids } }).select('_id name characterName').lean() : [];
        const ucDocs = (playerId && UserCharacterModel)
          ? await UserCharacterModel.find({ _id: { $in: ids } }).select('_id name').lean()
          : [];
        const nameById = new Map();
        for (const d of (npcDocs || [])) nameById.set(String(d._id), String(d.name || d.characterName || '').trim());
        for (const d of (ucDocs || [])) nameById.set(String(d._id), String(d.name || '').trim());   // UserCharacter 取 name（P1 N-1）
        chars = ids.map(id => ({ id, name: nameById.get(id) || '', kind: (playerId && id === playerId) ? 'playerCharacter' : 'character' })).filter(c => c.name);
      } catch (e) {
        probe(`结果=fail 主体=- 对方=- 辰=- 原因=查名失败:${String((e && e.message) || e).slice(0, 30)}`);
        return;
      }
      if (chars.length < 2) { probe(`结果=skip 原因=no_pair 主体=- 对方=- 辰=- 角色珠数=${ids.length} 有名数=${chars.length}`); return; }

      // ★★P-3b（2026-12-12 雷定音）：**background 档不参与关系珠**（现阶段为工程干净先断；
      //   雷留话：背景角色可能与玩家有互动，将来若要恢复，只删这一段）。
      try {
        const importanceTier = require('./importanceTier');
        const bgIds = [];
        for (const c of chars) {
          if (await importanceTier.isBackground(c.id)) bgIds.push(c.id);
        }
        if (bgIds.length) {
          chars = chars.filter(c => !bgIds.includes(c.id));
          try { require('../utils/probeLogger').probe('分层-跳过', `面=关系珠 角色=${bgIds.join(',')} 档=background`); } catch (_) { /* 埋点静默 */ }
          if (chars.length < 2) { probe(`结果=skip 原因=no_pair_after_background 主体=- 对方=- 辰=- 剩余=${chars.length}`); return; }
        }
      } catch (_) { /* 档位读取失败 ⇒ 放行（不因读库失败误断） */ }

      const rawSegmentsText = (Array.isArray(segments) ? segments : [])
        .map((s) => `${(s && s.speakerName) || ''}：${(s && s.text) || ''}`)
        .join('\n').trim();
      // ★2027-01-02 pair 素材窗口修复（实案 3516 开场 300 字全是旧事复述、结尾互动全被切掉）：
      //   有界窗口 4500 字，超限时保留「开场铺垫 + 结尾走向」两头，不再只留前 1500/300 字。
      const text = this._pairSegmentsWindow(rawSegmentsText, 4500);
      if (!text) { probe('结果=skip 原因=no_segments 主体=- 对方=- 辰=-'); return; }
      const chen = gameTime
        ? `${gameTime.year}-${gameTime.month}-${gameTime.day}-${gameTime.hour}`
        : 'unknown';
      for (const subject of chars) {
        for (const target of chars) {
          if (subject.id === target.id) continue;
          void this._writeRelationshipPair({ gameId, saveId, userId, subject, target, segmentsText: text, gameTime, sceneId, chen, probe })
            .catch((e) => {
              try { probe(`主体=${subject.name} 对方=${target.name} 辰=${chen} 结果=fail 原因=${String((e && e.message) || e).slice(0, 40)}`); } catch (_) { /* 静默 */ }
            });
        }
      }
    } catch (e) {
      // ★M17-P4（2026-11-02）：外层 catch **不许静默** —— 之前 `catch (_) { 静默 }` 导致
      //   "enter 之后链条断掉"完全不可观测（M17 的补名步撞 UserCharacter 未接线时即如此）。
      //   侧链仍不阻塞主链，但必须留一条可查的针（会典 85 §十二 判例④：读数不全 ⇒ 人与 AI 都会猜错）。
      try { probe(`结果=error 主体=- 对方=- 辰=- 原因=${String((e && e.message) || e).slice(0, 60)}`); } catch (_) { /* 埋点静默 */ }
    }
  }

  /**
   * ★M2/M3 · 单对（主体→对方）写珠：先查后写（幂等），AI 凝练失败 ⇒ 不写（宁缺不编）。
   */
  static _pairSegmentsWindow(text, maxChars = 4500) {
    const s = String(text || '').trim();
    if (s.length <= maxChars) return s;
    const headN = Math.floor(maxChars * 0.35);
    const tailN = Math.max(100, maxChars - headN - 14);
    return s.slice(0, headN) + '\n……（中段从略）……\n' + s.slice(-tailN);
  }

  static async _writeRelationshipPair({ gameId, saveId, userId, subject, target, segmentsText, gameTime, sceneId, chen, probe }) {
    const ownerResolver = require('./ownerResolver');
    // ★M17-2：ownerType 按 subject 来源选（常量，不写字面量；严禁 'player'）
    const subjectOwnerType = (subject && subject.kind === 'playerCharacter')
      ? ownerResolver.OWNER_TYPE_PLAYER_CHARACTER
      : ownerResolver.OWNER_TYPE_CHARACTER;
    const { ChronicleV2 } = require('../models');
    const key = `${saveId}|${subject.id}|${target.id}|${chen}`;
    const existed = await ChronicleV2.findOne({
      saveId, ownerType: subjectOwnerType, ownerId: subject.id,
      eventType: 'relationship', 'metadata.relationshipKey': key
    }).select('entryId').lean();
    if (existed) { probe(`主体=${subject.name} 对方=${target.name} 辰=${chen} 结果=dup`); return; }
    // ★M15：pair 链**显式** dryRun（不落标签库），勿改成靠"假 entryId 0 匹配"；
    //   假 entryId 保留：M13 探针靠 `(pair·非真珠)` 识别它（本批只把契约显式化，不改字面量）。
    const res = await require('./relationLabelService').condenseRelationLabel({
      gameId, saveId, userId,
      dryRun: true,
      origin: 'pair',
      subjectName: subject.name,
      targetName: target.name,
      bead: {
        entryId: '__relationship_pair__',
        summary: `本场对话：\n${segmentsText}`,
        targetCharIds: [target.id]
      }
    });
    // ★M12：关系珠 summary 优先取 relationEvent（事件点题），旧 mock 只给 label 时兼容
    const label = res && (res.relationEvent || res.relationLabel);
    if (!label) { probe(`主体=${subject.name} 对方=${target.name} 辰=${chen} 结果=no-relation`); return; }
    await require('./chronicleService').record({
      gameId, saveId, userId: userId || null,
      layer: 1, layerType: 'hour',
      spacetime: gameTime ? { ...gameTime, sceneId: sceneId || '' } : { sceneId: sceneId || '' },
      ownerType: subjectOwnerType, ownerId: subject.id,
      eventType: 'relationship',
      summary: label,
      // ★2027-01-02 缺口 D 修复：补传 M12 的 relationLabel 与 relationMeta（此前只写 summary 导致两字段空壳）；
      //   targetCharId/targetCharName 强制以本对 target 为准（不采信 AI 自由回写错对象名）。
      relationLabel: res.relationLabel || label,
      relationMeta: {
        ...(res.relationMeta || {}),
        targetCharId: target.id,
        targetCharName: target.name,
        relationEvent: res.relationEvent || label,
        eventKind: res.eventKind || (res.relationMeta && res.relationMeta.eventKind) || '未标'
      },
      flesh: segmentsText.slice(0, 800),
      targetCharIds: [target.id],
      source: 'system',
      metadata: {
        relationshipSource: 'seal',
        relationshipChen: chen,
        relationshipKey: key,
        relationshipSubjectName: subject.name,
        relationshipTargetName: target.name
      }
    });
    probe(`主体=${subject.name} 对方=${target.name} 辰=${chen} 结果=ok 长度=${label.length}`);
  }
  static async _loadPendingYaoWitnesses({ gameId, saveId, charId, limit = 2 } = {}) {
    if (!gameId || !saveId || !charId) return [];
    try {
      const rows = await ChronicleV2.find({
        gameId,
        saveId,
        ownerType: 'player',
        beadType: 'movement',
        'metadata.yaoWitness.characterIds': String(charId),
        'metadata.yaoWitnessConsumed': { $not: { $elemMatch: { characterId: String(charId) } } }
      }).sort({ 'metadata.yaoWitness.sealedAt': -1 }).limit(Math.max(1, Math.min(2, Number(limit) || 2))).lean();
      return (Array.isArray(rows) ? rows : [])
        .filter(r => r && r.metadata && r.metadata.yaoWitness)
        .map(r => ({ ...r.metadata.yaoWitness, _playerBeadEntryId: r.entryId }));
    } catch (err) {
      Logger.warn('[ChenCondense] 读取变爻见证失败（按无见证处理）:', err.message);
      return [];
    }
  }

  /**
   * ★★B2甲-1 · **消费标记（先记账，再写记忆/落爻/经历珠）**
   *
   * 条件 `$push`（原子防重）：filter 带 `$not:$elemMatch{characterId,sharedBeadId}` ⇒
   * 同一角色 + 同一场对话共享珠只记一次；返回 false = 已被别处消费（调用方应跳过本轮写）。
   * ★标记是**消费账**，不是状态写；失败只 warn（宁缺勿重，与辰凝失败隔离同律）。
   */
  static async _markYaoWitnessConsumed({ playerBeadEntryId, characterId, sharedBeadId } = {}) {
    if (!playerBeadEntryId || !characterId || !sharedBeadId) return false;
    try {
      const res = await ChronicleV2.updateOne(
        {
          entryId: String(playerBeadEntryId),
          'metadata.yaoWitnessConsumed': {
            $not: { $elemMatch: { characterId: String(characterId), sharedBeadId: String(sharedBeadId) } }
          }
        },
        {
          $push: {
            'metadata.yaoWitnessConsumed': {
              characterId: String(characterId),
              sharedBeadId: String(sharedBeadId),
              at: new Date().toISOString()
            }
          }
        }
      );
      const modified = res && (res.modifiedCount || res.nModified || 0) > 0;
      if (!modified) Logger.warn(`[ChenCondense] 见证消费标记未命中（已被消费/并发）: ${playerBeadEntryId}/${characterId}`);
      return modified;
    } catch (err) {
      Logger.warn('[ChenCondense] 见证消费标记失败（本轮不落爻，可重试）:', err.message);
      return false;
    }
  }

  static async _scheduleChenCondense({ gameId, saveId, userId = null, sharedBeadId, presentCharacterIds = [], gameTime = null, stayCharacterId = null, inviteCharacterId = null }) {
    if (!gameId || !saveId || !sharedBeadId || !presentCharacterIds.length) {
      // TD-YAOENGINE-E2 静默守卫埋点（2026-08-22 雷实测抓获）：场景对话（ownerType=scene）无角色珠
      // → 本守卫静默 return 无日志，灰度期数针时对不上账。静默分支必须埋点。
      try {
        const { probe } = require('../utils/probeLogger');
        probe('辰凝-跳过', `珠=${sharedBeadId || '-'} 原因=${!presentCharacterIds.length ? '无在场角色珠(场景对话)' : '参数缺失'}`);
      } catch (_) { /* 埋点静默 */ }
      return;
    }

    // TD-QIANLONG-YAOFACE-Q1（2026-09-06 雷定音·封珠即凝失效修复·侦查埋点）：
    // 之前 promise 的角色对话珠写入因 birthSnapshot.at 契约错配(皇极经世对象 vs Date)被掐断→
    // 封珠时 presentCharacterIds 恒空→恒走"辰凝-跳过·无在场角色珠"。Q1 修复 schema at 改 Mixed 后
    // 角色珠可写入·此处"辰凝-执行"针应响（证明封珠即凝素材源恢复·不再只响跳过）。
    try {
      const { probe } = require('../utils/probeLogger');
      probe('辰凝-执行', `珠=${sharedBeadId || '-'} 在场角色=${presentCharacterIds.length}`);
    } catch (_) { /* 埋点静默 */ }

    // 新鲜读共享珠气血
    const sharedBead = await ChronicleV2.findOne({ entryId: sharedBeadId }).lean();
    const segments = (sharedBead?.vrc?.dialogue_meta?.segments || [])
      .filter(s => (s?.text || '').trim());
    if (!segments.length) {
      Logger.info(`[ChenCondense] 共享珠无气血，跳过凝练: ${sharedBeadId}`);
      return;
    }
    // ★D-2 A（2026-12-17）：只把封珠已写的决定摘要交给辰凝（metadata.stay / inviteDecision）；
    //   不写新字段、不改 C-2/P5JUDGE D2；无相关键 ⇒ 不传新形参、prompt 逐字不变。
    //   ★P3 M2：metadata 不带角色 id，不能把无主判定广播给全部在场角色；
    //   仅当 owner 来自 closeDialogue 的 stayCharacterId / playerInvite.characterId 时才归属；
    //   场中只一人时可把单人为其归属，多人且无 owner ⇒ 保守不注入（防旁观者误记）。
    const rawCloseOutcomeMeta = (sharedBead?.metadata
      && (sharedBead.metadata.stay || sharedBead.metadata.inviteDecision))
      ? sharedBead.metadata : null;
    const stayMetaForPrompt = rawCloseOutcomeMeta?.stay || null;
    const inviteDecisionForPrompt = rawCloseOutcomeMeta?.inviteDecision || null;
    const singlePresentId = presentCharacterIds.length === 1 ? String(presentCharacterIds[0]) : '';
    const stayOwnerId = stayMetaForPrompt ? (stayCharacterId ? String(stayCharacterId) : singlePresentId) : '';
    const inviteOwnerId = inviteDecisionForPrompt ? (inviteCharacterId ? String(inviteCharacterId) : singlePresentId) : '';

    // 新鲜读各角色珠（含封珠时刚挂上的 monologueRefs）
    const charBeads = await ChronicleV2.find({
      gameId,
      saveId,
      ownerType: 'character',
      ownerId: { $in: presentCharacterIds },
      eventType: 'dialogue',
      'metadata.dialogueSharedBeadId': sharedBeadId
    }).lean();
    const charBeadByOwner = new Map(charBeads.map(b => [String(b.ownerId), b]));

    // AI 配置（对齐 consolidationEngine 惯例：AIConfigResolver 懒加载）
    let aiConfig = null;
    try {
      const AIConfigResolver = require('../utils/aiConfigResolver');
      aiConfig = await AIConfigResolver.getUserAISettings(userId);
    } catch (e) {
      Logger.warn('[ChenCondense] AI 配置解析失败，走默认配置:', e.message);
    }

    const ModelProvider = require('./modelProvider');
    const gameDate = gameTime
      ? `${String(gameTime.year || 1).padStart(4, '0')}-${String(gameTime.month || 1).padStart(2, '0')}-${String(gameTime.day || 1).padStart(2, '0')}`
      : '';
    const gameHour = gameTime?.hour ?? 0;
    const sceneId = sharedBead?.spacetime?.sceneId || sharedBead?.sceneId || '';

    // ★TD-INTELSPREAD-T3（Q-5·雷 2026-11-23 定音）：heardHint 结算的玩家 id 解析
    //   （M17-3 成法·一次/封珠·400ms 超时护栏）——toldBy=玩家角色 id（`toldByKind='player'`·
    //   不加 heard_player 枚举的落法）；解析失败 ⇒ 降级 `'player'` 并在结算针留痕。
    let playerIdForTell = '';
    let playerIdentityForChen = null;
    let _tellUcTimer = null;
    try {
      if (userId && saveId) {
        const CharacterService = require('./characterService');
        const TO = Symbol.for('TELL_UC_TIMEOUT');
        const uc = await Promise.race([
          CharacterService.getUserCharacter(userId, saveId),
          new Promise((resolve) => { _tellUcTimer = setTimeout(() => resolve(TO), 400); })
        ]);
        if (uc && uc !== TO) {
          playerIdForTell = String(uc.characterId || uc._id || '').trim();
          // 2026-12-25 雷定音 Q5：复用本次已查 UC（零新增 DB 查询）给辰凝玩家行渲染真名+性别+公开身份标签
          const ucName = String(uc.name || uc.characterName || '').trim();
          if (ucName) playerIdentityForChen = { name: ucName, gender: uc.gender || '', title: uc.title || '' };
        }
      }
    } catch (_) { playerIdForTell = ''; } finally {
      if (_tellUcTimer) { try { clearTimeout(_tellUcTimer); } catch (_) { /* 静默 */ } }
    }

    // Y-B7（第二步上线 · 雷 2026-12-29 定音）：生产非 test 默认 ON，jest(test) 默认 OFF 守旧锚；
    // 显式 CHEN_YAO_YB7_CONTEXT=off/0/false 一键回退旧 prompt，on/1/true 显式开启。
    const _yb7Env = String(process.env.CHEN_YAO_YB7_CONTEXT || '').trim().toLowerCase();
    const _yb7ExplicitOff = (_yb7Env === 'off' || _yb7Env === '0' || _yb7Env === 'false');
    const _yb7ExplicitOn = (_yb7Env === 'on' || _yb7Env === '1' || _yb7Env === 'true');
    const _yb7On = !_yb7ExplicitOff && (_yb7ExplicitOn || process.env.NODE_ENV !== 'test');
    let yb7CharStates = null;
    if (_yb7On && saveId) {
      try {
        const _q = UserSave.findById(saveId);
        const _sv = await (_q && typeof _q.select === 'function' ? _q.select('data.characterStates') : _q).lean();
        yb7CharStates = _sv?.data?.characterStates || null;
      } catch (yb7ReadErr) {
        try { require('../utils/probeLogger').probe('辰凝-义理坐标降级', `整档houtian读取失败 原因=${String(yb7ReadErr?.message || '').slice(0, 60)}`); } catch (_) {}
        yb7CharStates = null;
      }
    }

    for (const charId of presentCharacterIds) {
      try {
        const charIdStr = String(charId);
        const closeMetaForChar = {};
        if (stayMetaForPrompt && stayOwnerId === charIdStr) closeMetaForChar.stay = stayMetaForPrompt;
        if (inviteDecisionForPrompt && inviteOwnerId === charIdStr) closeMetaForChar.inviteDecision = inviteDecisionForPrompt;
        const hasCloseMetaForChar = Object.keys(closeMetaForChar).length > 0;
        const charBead = charBeadByOwner.get(String(charId));
        if (!charBead) {
          Logger.warn(`[ChenCondense] 角色珠未找到，跳过: ${charId}`);
          continue;
        }
        // ★B2甲-1：本轮给 AI 的来路变爻见证（≤2；无见证书 ⇒ 调用参数/ prompt 逐字不变）
        const yaoWitnesses = await this._loadPendingYaoWitnesses({ gameId, saveId, charId });
        const character = await Character.findById(charId).lean();
        const promptArgs = {
          character: character || { name: charBead?.characterAnchor?.characterName },
          segments,
          perceptions: charBead?.vrc?.dialogue_meta?.perceptions || [],
          monologueRefs: charBead?.vrc?.dialogue_meta?.monologueRefs || [],
          scene: sceneId,
          gameDate,
          // 仅在成功取得玩家真名时传键（null/缺省 ⇒ buildChenCondensePrompt 旧输出逐字不变）
          ...(playerIdentityForChen ? { playerIdentity: playerIdentityForChen } : {}),
          // ★仅在真有见证时传键（零回归：无见证时 args 不含新键、prompt 与现状逐字相同）
          ...(yaoWitnesses.length ? { yaoWitnesses } : {}),
          ...(hasCloseMetaForChar ? { beadMetadata: closeMetaForChar } : {})
        };
        if (_yb7On) {
          try {
            const sixArr = Array.isArray(character?.congenital?.sixYao) ? character.congenital.sixYao.map(y => ({
              position: y?.position || '', bodyCoordinate: y?.bodyCoordinate || '',
              physicalDetail: y?.physicalDetail || '', systemXin: y?.systemXin || ''
            })) : [];
            const h = yb7CharStates?.[charIdStr]?.houtian || null;
            const ml = (h?.manifestationBaseline && Array.isArray(h.manifestationBaseline.lines)
              && h.manifestationBaseline.lines.length === 6) ? h.manifestationBaseline.lines : null;
            if (sixArr.length > 0 || ml) {
              promptArgs.yaoStateContext = {
                hexagramName: character?.congenital?.hexagram?.name || '',
                sixYao: sixArr,
                ...(ml ? { baselineLines: ml } : {}),
                yaoDrift: (h?.yaoDrift && typeof h.yaoDrift === 'object') ? h.yaoDrift : {},
                manifestations: (h?.manifestations && typeof h.manifestations === 'object') ? h.manifestations : {}
              };
            }
          } catch (yb7BuildErr) {
            try { require('../utils/probeLogger').probe('辰凝-义理坐标降级', `角色=${charIdStr} 组装失败=${String(yb7BuildErr?.message || '').slice(0, 50)}`); } catch (_) {}
          }
        }
        const prompt = ModelProvider.buildChenCondensePrompt(promptArgs);
        if (!prompt) continue;

        // TD-YAOENGINE-E1（2026-08-21）：jsonMode 双产物——同调用扩展 yaoVerdict 判定（只落珠不写状态）
        const { text, meta } = await ModelProvider.condenseEx(prompt, {
          aiConfig,
          temperature: 0.3,
          maxTokens: 2048,
          jsonMode: true,
          chain: 'dialogue'
        });
        const raw = (text || '').trim();
        if (!raw) continue;
        if (meta?.fellBack) {
          // prompt 回声兜底不写入（见方法头注释·兜底守卫）
          Logger.warn(`[ChenCondense] 凝练兜底（fellBack），不写入记忆: ${charId}`);
          continue;
        }

        // 解析 JSON 双产物 { summary, yaoVerdict }；解析失败降级为纯 summary + touched=false
        let summary = '';
        let yaoVerdict = { touched: false, yaoPosition: null, driftDirection: null, driftAmount: null, rationale: '', postManifest: null };
        // ★P3-B2（P3 反核发现·P1 B2-7）：纯文本降级 = yaoVerdict **解析无果** ⇒ 有见证时不得消费
        let yaoVerdictParsed = true;
        // ★TD-INTELSPREAD-T3（Q-5）：heardHint（玩家口告知）——JSON 路直取·抢救路同抢救·纯文本降级=无
        let heardHint = null;
        try {
          const parsed = JSON.parse(raw);
          summary = (parsed?.summary || '').trim();
          yaoVerdict = this._normalizeYaoVerdict(parsed?.yaoVerdict, charId);
          heardHint = (parsed && parsed.heardHint && typeof parsed.heardHint === 'object') ? parsed.heardHint : null;
        } catch (parseErr) {
          // YAO-EXP-FIX2（2026-08-23 雷实测钓出·林婉案例）：截断 JSON 抢救优先——
          // 旧行为（整段 raw 当 summary）会把 yaoVerdict 结构原文灌进记忆段污染 prompt，
          // 且吞掉完整闭合的有效判定（rationale 在场但 touched=true 被降级吞 = 漏判）。
          const salv = this._salvageTruncatedJson(raw);
          if (salv) {
            summary = salv.summary;
            yaoVerdict = this._normalizeYaoVerdict(salv.yaoVerdict, charId);
            heardHint = salv.heardHint || null;   // ★TD-INTELSPREAD-T3：heardHint 同抢救
            Logger.warn(`[ChenCondense] yaoVerdict JSON 截断，抢救成功: ${charId}（触动=${yaoVerdict.touched}）`);
            try {
              const { probe } = require('../utils/probeLogger');
              probe('辰凝-截断抢救', '角色=' + charId + ' 触动=' + yaoVerdict.touched + ' 爻位=' + (yaoVerdict.yaoPosition ?? '-'));
            } catch (_) { /* 埋点静默 */ }
          } else if (raw[0] === '{') {
            // 像 JSON 但抢救无果（summary 未闭合）→ 不写入（宁缺毋滥防污染）
            Logger.warn(`[ChenCondense] yaoVerdict JSON 截断且抢救无果，本轮不写入: ${charId}: ${parseErr.message}`);
            continue;
          } else {
            // 纯文本输出（AI 未按 JSON 格式但给了正常凝练文本）→ 照旧写入记忆，yaoVerdict 降级 touched=false（旧行为保留）
            Logger.warn(`[ChenCondense] yaoVerdict JSON 解析失败，纯文本降级 touched=false: ${charId}: ${parseErr.message}`);
            summary = raw;
            yaoVerdictParsed = false;   // ★有见证时本轮不能"判定已作出"（P1 B2-7 解析无果不消费）
          }
        }
        if (!summary) continue;
        // ★P3-B2（P1 B2-7）：有见证但 yaoVerdict 解析无果（纯文本降级）⇒ 不消费、不写记忆/不落爻（可重试）
        if (yaoWitnesses.length && !yaoVerdictParsed) {
          Logger.warn(`[ChenCondense] 有变爻见证但 yaoVerdict 解析无果，本轮不消费/不写入（可重试）: ${charId}`);
          continue;
        }

        // ★★B2甲-1（P1 B2-7 禁做 9）：AI 已成功产出（summary 非空、非 fellBack/解析无果）⇒
        //   **先落消费标记、再写记忆/落爻/经历珠**（条件 `$push` 原子防重）。
        //   失败/被并发消费 ⇒ 本轮整角色跳过（不写记忆/不落爻 ⇒ 可重试；宁缺勿重）。
        //   touched=false 也消费（“判定已作出”）；AI 失败/fellBack/解析无果早在上方 `continue`，未消费。
        if (yaoWitnesses.length) {
          // ★P3-B2（P1 B2-7 "标记失败/并发消费 ⇒ 本轮整角色跳过"）：必须**全部**贴标成功才继续；
          //   原 `anyMarked` 会在 2 条见证只成功 1 条时继续写记忆/落爻，未贴标那条下次会被再消费 ⇒ 重复 drift。
          let allMarked = true;
          for (const w of yaoWitnesses) {
            const ok = await this._markYaoWitnessConsumed({
              playerBeadEntryId: w._playerBeadEntryId,
              characterId: charId,
              sharedBeadId
            });
            if (!ok) allMarked = false;
          }
          try {
            const { probe } = require('../utils/probeLogger');
            probe('chenyao-witness', `角色=${charId} 源=${yaoWitnesses.map(w => w.sourceBeadId || w._playerBeadEntryId).join(',')}`
              + ` 裁决=${yaoVerdict.touched === true ? '触动' : '不触'} 爻位=${yaoVerdict.yaoPosition ?? '-'}`
              + ` 消费=${allMarked ? '是' : '否(部分/失败)'}`);
          } catch (_) { /* 埋点静默 */ }
          if (!allMarked) {
            Logger.warn(`[ChenCondense] 变爻见证消费标记未全部成功，本轮不写记忆/不落爻（可重试）: ${charId}`);
            continue;
          }
        }

        const charName = charBead?.characterAnchor?.characterName || character?.name || charId;
        await ChronicleV2.updateOne(
          { entryId: charBead.entryId },
          {
            $set: {
              [`subjectiveVersions.${charId}.memory`]: {
                summary,
                sourceBeadId: sharedBeadId,
                gameDate,
                gameHour,
                layer: 'chen'
              },
              [`subjectiveVersions.${charId}.yaoVerdict`]: yaoVerdict
            }
          }
        );
        Logger.info(`[ChenCondense] 辰珠记忆已凝: ${charName} (${summary.length}字, 触动=${yaoVerdict.touched})`);
        // ★TD-INTELSPREAD-T3（Q-5·雷 2026-11-23 定音）：heardHint 结算——告知成珠
        //   （`source='told'`+`toldBy`=讲述者+`toldFrom`=对话共享珠·机器校验在 tellSettleService·非阻塞）。
        // ★TD-20261126-TOLDSPEAKER（F-46·雷 2026-11-26 甲案）：**谁说的**由 `toldSpeakerResolver` 解析——
        //   封闭集（玩家/在场角色）命中才结算；缺 from 时只有玩家一个说话人 ⇒ 玩家，多人 ⇒ 拒。
        //   拒 ⇒ **不调 settleTold**（探针留因）。`toldFrom/toldVia/hop/幂等/offeredFrom` 原样不动。
        if (heardHint && heardHint.worth === true && typeof heardHint.what === 'string' && heardHint.what.trim()) {
          try {
            const { resolveHeardHintSpeaker } = require('./toldSpeakerResolver');
            const teller = resolveHeardHintSpeaker({
              heardHint, segments, selfId: charId, selfName: charName, playerIdForTell,
              playerName: (playerIdentityForChen && playerIdentityForChen.name) || ''
            });
            if (teller.ok) {
              const tellSettle = require('./tellSettleService');
              // 玩家口 kind 与既有行为逐字一致（'player'）；角色口由 resolver 判 'character'
              const tellWho = teller.toldByKind === 'character'
                ? { toldBy: teller.toldBy, toldByKind: 'character' }
                : { toldBy: teller.toldBy, toldByKind: 'player' };
              const res = await tellSettle.settleTold({
                gameId, saveId, ownerId: charId,
                spacetime: {
                  year: gameTime?.year, month: gameTime?.month, day: gameTime?.day, hour: gameTime?.hour,
                  ...(sceneId ? { sceneId } : {})
                },
                sceneId: sceneId || '',
                userId,
                ...tellWho,
                toldFrom: sharedBeadId, toldVia: sharedBeadId,
                what: heardHint.what,
                // ★W-2（TD-20261226-CHAR-AND-INTEL-FIX）：AI 判的听者态度（信|半信|疑）透传给 tellSettle 落 metadata.toldStance
                stance: heardHint.stance
              });
              try {
                const { probe } = require('../utils/probeLogger');
                probe('告知-语义', `挂点=辰凝 角色=${charName} heardHint=有 from=${heardHint.from || '-'} kind=${teller.toldByKind} 候选数=${teller.candidateCount} 结=${res.settled ? res.beadId : res.reason}${playerIdForTell ? '' : '（玩家解析降级）'}`);
              } catch (_) { /* 探针静默 */ }
            } else {
              try {
                const { probe } = require('../utils/probeLogger');
                probe('告知-语义', `挂点=辰凝 角色=${charName} heardHint=有 拒 因=${teller.reason} from=${heardHint.from || '-'} 候选数=${teller.candidateCount}`);
              } catch (_) { /* 探针静默 */ }
            }
          } catch (tellErr) {
            Logger.warn('[ChenCondense] heardHint 结算失败（非阻塞）:', tellErr.message);
          }
        } else if (heardHint) {
          try {
            const { probe } = require('../utils/probeLogger');
            probe('告知-语义', `挂点=辰凝 角色=${charName} heardHint=无`);
          } catch (_) { /* 探针静默 */ }
        }
        // TD-YAOENGINE-E2（2026-08-21 雷定音 ★E2-1=D/★E2-2=B/★E2-3=A）：状态写入接线——
        // E1「只落珠不写状态」红线本批解禁：touched=true → recordHoutianDrift（P2 唯一写入口），
        // 跨临界追加 yaoHistory（trigger='condense'）。写失败不阻塞凝练主链（P2 接线同纪律）。
        if (yaoVerdict.touched === true) {
          try {
            await this._applyYaoVerdictDrift({ saveId, charId, charName, yaoVerdict, character, beadId: charBead.entryId, gameTime });
          } catch (driftErr) {
            Logger.warn(`[ChenCondense] 形相写入失败（非阻塞）: ${charId}:`, driftErr.message);
          }
          // YAO-EXP-01 甲方案（2026-08-22 雷定音·【过渡】）：辰凝触动补落经历珠（eventType='experience'）——
          // 观测台爻变面板/主窗口角色卡经历区的临时数据源；零 AI 调用、零状态写入（防与上行漂移双写）。
          // 【过渡标注】观测台重构（TRACK OBS-REFACTOR-01）时随「经历珠」语义重定义大改或废弃。
          try {
            const YaoExperienceService = require('./yaoExperienceService');
            // YAO-EXP-FIX（2026-08-23 雷实测钓出）：经历珠锚定激发场景——sceneId 取共享珠时空（`sharedBead?.spacetime?.sceneId || sharedBead?.sceneId`·原 :847·今 :906），
            // 场景名走 SceneNameResolver 冷缓存（resolveSync 零 IO；未暖名时返回原 id，观测台降级可接受）
            let expSceneName = '';
            try {
              if (sceneId) {
                const SceneNameResolver = require('./sceneNameResolver');
                expSceneName = SceneNameResolver.resolveSync(gameId, sceneId) || '';
              }
            } catch (_) { /* 名字降级不阻塞产珠 */ }
            await YaoExperienceService.recordCondenseExperience({
              gameId, saveId, userId, characterId: charId, character, gameTime,
              yaoVerdict, summary, sceneId: sceneId || '', sceneName: expSceneName, beadId: charBead.entryId
            });
          } catch (expErr) {
            Logger.warn('[ChenCondense] 经历珠产珠失败（非阻塞）: ' + charId + ':', expErr.message);
          }
        }
        // TD-YAOENGINE-E1 生产针：封珠判定可见化（per-NPC 触动与否/爻位/量/方向）
        try {
          const { probe } = require('../utils/probeLogger');
          probe('爻变-封珠判定', `角色=${charName}(${charId}) 触动=${yaoVerdict.touched} 爻位=${yaoVerdict.yaoPosition ?? '-'} 量=${yaoVerdict.driftAmount ?? '-'} 方向=${yaoVerdict.driftDirection ?? '-'}`);
        } catch (_) { /* 埋点静默 */ }
      } catch (charErr) {
        // 单角色失败不阻塞其他角色凝练
        Logger.error(`[ChenCondense] 角色凝练失败（跳过）: ${charId}:`, charErr.message);
      }
    }
  }

  /**
   * TD-YAOENGINE-E2（2026-08-21 雷定音）：yaoVerdict → 形相层状态写入
   *
   * ★★E2-1 D 校验闸 **改形**（2026-09-22 雷定音「先按你的推荐来做」·`TD-20260922-DGATE` 甲案 + §七(a)）：
   *   【旧形态】AI 方向与**先天**反向极悖离 ⇒ `direction=undefined` 交引擎默认 ⇒ ★实测 14/14 = 银蕊爻2
   *     「AI 判 yang（=合法的"回归"）被抹」+ 撞 `saturated` ⇒ **判断被抹 + 写入为零**（玩家永远看不到"她松了"）。
   *   【新形态】**她的判断一律生效**（`direction` 原样交引擎·元册33 §四-2「AI 填参数·含往哪走」）；
   *     结构语义**只作两笔账**（`houtianStateEngine.applyDrift` 内唯一出处）：
   *       `合法回归` = 朝当前本卦的临界线（`会典28 §6`「可逆性：是」）
   *       `真悖离`   = 顺当前爻性更甚（离临界线更远）
   *   【为什么不是删闸】闸的初衷三层都在（见令 §3.5）：①方向=结构语义 ⇒ 转由**账**承载；
   *     ②悖离率=判定质量哨点 ⇒ **照打且细分**；③防污染 ⇒ 由「否决」改为「**账 + 哨点**」（放行 ≠ 不记）。
   *   ★探针语义收窄声明：`爻变-方向悖离` 自本批起 = **真悖离**（AI 判 = 当前基线的顺向），
   *     旧口径（悖离先天反向极）不再是"悖离"——「合法回归」走新针 `爻变-方向回归`。
   * ★E2-2 B 单爻铁律：verdict 单字段 yaoPosition 天然 enforce，多爻例外口挂需要时再增。
   * ★7 闸不动：跨临界 yaoHistory 走 skipAcquiredUpdate，acquiredHexagram 消费面留重量档。
   * ★8 对账：yaoHistory 记 driftAmount（AI 裁定值），重放=累积写。
   * ★MAINLINE-A 第5步：新增入参 `gameTime`（辰凝时刻·调用方 `_scheduleChenCondense` 已有）⇒
   *   由 `HoutianStateEngine.gameDayOf(gameTime)` 得**游戏内日序号**，作本条 drift 的 `atDay`（日轴入账）
   *   与覆盖判定之 `nowDay`（势按日衰减）；★取不到 ⇒ `null` ⇒ 引擎**不写** atDay（不计入日轴·不衰减）。
   */
  static async _applyYaoVerdictDrift({ saveId, charId, charName, yaoVerdict, character, beadId, gameTime = null }) {
    const SaveStateService = require('./saveStateService');
    const HoutianStateEngine = require('./houtianStateEngine');
    const { probe } = require('../utils/probeLogger');

    const congenitalName = character?.congenital?.hexagram?.name;
    if (!saveId || !congenitalName) {
      probe('爻变-状态写入', `角色=${charName}(${charId}) 跳过=${!saveId ? '无saveId' : '无先天卦'}`);
      return;
    }

    // ★甲案：方向原样透传（她的判断生效）——不再与 structural expected 比对后抹掉
    const direction = yaoVerdict.driftDirection || undefined;
    // ★MAINLINE-A 第5步：日轴（游戏内日序号）——★取不到就是 null（引擎据此**不写** atDay）
    const atDay = HoutianStateEngine.gameDayOf(gameTime);

    // ① 漂移写入（Δ 全权 AI，null→引擎默认 0.1；★方向：AI 判原样生效）
    const drift = await SaveStateService.recordHoutianDrift(saveId, charId, {
      yao: yaoVerdict.yaoPosition,
      delta: (typeof yaoVerdict.driftAmount === 'number' && yaoVerdict.driftAmount > 0) ? yaoVerdict.driftAmount : undefined,
      direction,
      beadId: beadId || '',
      rationale: yaoVerdict.rationale || '',
      atDay,             // ★本条之日轴（入账）
      nowDay: atDay      // ★覆盖判定之"今日"（同一时刻 ⇒ 同值；势按日衰减靠它）
    }, congenitalName, charName);

    probe('爻变-状态写入', `角色=${charName}(${charId}) 爻位=${yaoVerdict.yaoPosition} 量=${yaoVerdict.driftAmount ?? '默认'} 方向=${direction || '未给(引擎按当前基线)'} 类=${drift.directionClass || '-'} applied=${drift.applied}${drift.applied ? '' : ' 原因=' + (drift.reason || '-')} 跨临界=${drift.crossed}`);

    // ★D 闸改形埋点（2026-09-22）：结构语义分两笔账 —— 悖离与回归**分开计数**，且**被拒也要能看见**
    // （旧实现在 `saturated` 处静默丢失 AI 判断 ⇒ 银蕊 14 次"想开"从未可查）
    if (drift.directionClass === '真悖离' || drift.directionClass === '合法回归') {
      const tag = drift.directionClass === '真悖离' ? '爻变-方向悖离' : '爻变-方向回归';
      probe(tag, `角色=${charName}(${charId}) 爻位=${yaoVerdict.yaoPosition} AI判=${direction} 当前应=${drift.expectedNow} 先天应=${drift.expectedCongenital} →放行(${drift.directionClass}) 生效=${drift.applied ? '是' : '否:' + (drift.reason || '-')} rationale=${(yaoVerdict.rationale || '').substring(0, 40)}`);
    }

    // ② 跨临界 → 追加 yaoHistory（trigger='condense'，driftAmount 存档对账）
    //   ★★2026-09-23（`TD-20260923-MAINLINE-A` 第3步·①三写者收口）：本段与
    //     `yaoExperienceService`（旧 :354 无条件写）**抽同一 helper** ⇒ 「同一语义」**一处实现**
    //     （`会典 85` 形态①：否则从两处变三处）。★助手**零读库**（素材全在 `drift` 返回值里），
    //     故本处的读-改-写轮次与分布**不变** ⇒ 既有 VersionError 重试机制**不动**。
    //   ★★**口径收窄（2026-09-23 · P3 反核 P1-4 · 本批同步）**：本 helper **不是**"全仓 yaoHistory 的唯一实现"，
    //     只说「**辰级路单权威**」—— `saveStateService.applyDayReview` 内联的**同语义块**（`:448` 的
    //     `recordYaoChange`·`level` 取 `day`/`month`）是**第二处**（已登记·本批不并）。勿据本段立法“全仓一处”。
    if (drift.applied && drift.crossed) {
      await require('./crossedYaoHistoryRecorder').recordCrossedYaoHistory({
        saveId, characterId: charId, congenitalName,
        drift,
        changedYao: yaoVerdict.yaoPosition,
        trigger: 'condense',
        beadId: beadId || '',
        direction: drift.resolvedDirection || undefined,
        driftAmount: yaoVerdict.driftAmount ?? undefined,
        level: 'chen'   // E3-PROMPT Step3：辰级变卦级别标注（临时态——月=核算场）
      });
      const fromName = HoutianStateEngine.nameFromLines(
        drift.prevBaselineLines || HoutianStateEngine.createEmpty(congenitalName).manifestationBaseline.lines
      ) || congenitalName;
      Logger.info(`[ChenCondense] 跨临界 yaoHistory 已追加: ${charName} ${fromName}→${HoutianStateEngine.nameFromLines(drift.newBaselineLines) || fromName} 爻位=${yaoVerdict.yaoPosition}`);
    }
  }

  /**
   * TD-YAOENGINE-E1（2026-08-21）：yaoVerdict 结构化校验（契约 MASTER-YAOENGINE §3.2）
   * - touched=false → 落 null 系（yaoPosition/driftDirection/driftAmount/postManifest 全 null）
   * - touched=true 但 yaoPosition 非法（非 0-5 整数）→ 降级 touched=false + warn（防污染）
   * - driftAmount 不设硬钳（信任 AI），仅做 (0,1] 截断
   * 单爻铁律：契约单字段 yaoPosition 天然 enforce「至多一爻」；多爻例外口属 Y-E2 接 recordHoutianDrift 的活
   */
  /**
   * YAO-EXP-FIX2（2026-08-23 雷实测钓出·林婉案例）：截断 JSON 抢救——
   * AI 输出被 token 截断时 summary/标量字段常完整闭合，整段当文本会污染记忆段且吞掉有效判定。
   * 正则提取闭合字段；summary 抢不出来才返回 null（调用方不写入，宁缺毋滥防污染）。
   */
  static _salvageTruncatedJson(raw) {
    if (!raw || raw[0] !== '{') return null;
    const grabStr = (key) => {
      const mt = raw.match(new RegExp('"' + key + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"'));
      return mt ? mt[1].replace(/\\n/g, '\n').replace(/\\"/g, '"') : null;
    };
    const grabNum = (key) => {
      const mt = raw.match(new RegExp('"' + key + '"\\s*:\\s*(-?[0-9.]+)'));
      return mt ? Number(mt[1]) : null;
    };
    const grabBool = (key) => {
      const mt = raw.match(new RegExp('"' + key + '"\\s*:\\s*(true|false)'));
      return mt ? mt[1] === 'true' : null;
    };
    const summary = grabStr('summary');
    if (!summary || !summary.trim()) return null;
    return {
      summary: summary.trim(),
      yaoVerdict: {
        touched: grabBool('touched'),
        yaoPosition: grabNum('yaoPosition'),
        driftDirection: grabStr('driftDirection'),
        driftAmount: grabNum('driftAmount'),
        rationale: grabStr('rationale') || '',
        postManifest: null
      },
      // ★TD-INTELSPREAD-T3（Q-5）：heardHint 同抢救（截断 JSON 下尽量保"她听到了什么"）
      //   worth 抓不到 ⇒ null（不结算·宁缺勿滥）
      // ★P3-2（F-46 返工）：救援路也抓 `from`（截断 JSON 里 from 常已闭合）——缺 from 时
      //   不补键，写口按甲案处理（单玩家⇒玩家·多人⇒拒）：「只漏不误」。
      //   （不用 `from:''` 常量键：既有 `intelspread-t3-settle` 对抢救产物 toEqual 钉键面，
      //     resolver 对 undefined 与 '' 等价——见 `toldSpeakerResolver._s`。）
      heardHint: (grabBool('worth') !== null)
        ? {
            worth: grabBool('worth'),
            ...(grabStr('from') ? { from: grabStr('from') } : {}),
            what: grabStr('what') || '',
            stance: grabStr('stance') || ''
          }
        : null
    };
  }
  static _normalizeYaoVerdict(raw, charId = '') {
    const v = (raw && typeof raw === 'object') ? raw : {};
    const touched = v.touched === true;
    const rationale = typeof v.rationale === 'string' ? v.rationale : '';
    if (!touched) {
      return { touched: false, yaoPosition: null, driftDirection: null, driftAmount: null, rationale, postManifest: null };
    }
    const yaoPosition = Number.isInteger(v.yaoPosition) && v.yaoPosition >= 0 && v.yaoPosition <= 5 ? v.yaoPosition : null;
    if (yaoPosition === null) {
      Logger.warn(`[ChenCondense] yaoVerdict touched=true 但 yaoPosition 非法，降级 touched=false: ${charId}`);
      return { touched: false, yaoPosition: null, driftDirection: null, driftAmount: null, rationale, postManifest: null };
    }
    const driftDirection = (v.driftDirection === 'yang' || v.driftDirection === 'yin') ? v.driftDirection : null;
    const driftAmount = (typeof v.driftAmount === 'number' && v.driftAmount > 0) ? Math.min(v.driftAmount, 1) : null;
    const postManifest = (typeof v.postManifest === 'string' && v.postManifest.trim()) ? v.postManifest.trim() : null;
    return { touched: true, yaoPosition, driftDirection, driftAmount, rationale, postManifest };
  }

  /**
   * TD-QMZ-006（雷定音 2026-08-10）：空闲超时兜底封珠（会典 §3.5.3 D 组合「后端超时兜底」落地）
   * 扫描 open 对话共享珠（phase != closed），超过 maxIdleMs 无更新 → closeDialogue({ closeReason: 'timeout' })
   * 边界（boundary/contract-watch 核查）：
   * - 逐档：查询带 gameId+saveId+eventType+phase（与 findOpenDialogueBeads 同构），禁止全库统一封（防跨存档误封）
   * - updatedAt: {$lt: cutoff} 查询侧过滤 + 封前重读（防扫描-执行窗口误封：扫描时超时、执行前珠被续写刷新）
   * - 存量珠无 updatedAt（V1 时代）→ $or createdAt fallback（contract-watch R4）
   * - userId 从 UserSave 反查（closeDialogue 跨天日凝练归属 `UserSave.findById(saveId)` 反查（原 :610·今 :572）依赖），查不到传 null 降级
   *
   * ★★V-23（TD-20261214-V23-TIMEOUTSEAL · 雷 2026-12-14 定音）：**兜底封珠也走收束轮**（与手动封珠同构）——
   *   · **W-1** 进程内重入哨：上一轮未跑完 ⇒ 本次不扫（`setInterval` 不 await，单轮超 15min 会双跑）；
   *     跨档扫描语义**保留**（查询条件/范围一行不动）。
   *   · **W-2** 只对 `roundCount>=1` 的珠跑 AI（空珠/幽灵珠直接 timeout 封，不产"假告别"）；单珠**一次**尝试。
   *   · **W-3** 复用 `DialogueService.runManualSealRound`（30s×3/退避/失败分类，不另写轻量版）；
   *     `requestId='timeout_<entryId>'`（稳定幂等键）；合成输入 = **旁白**「（久无回应，此处安静下来）」
   *     （定音②：不冒充玩家）；`sealOrigin='timeout'`。
   *   · **W-4** AI 后**二次鲜度校验**：重读珠，`roundCount`/最后活跃时间变（玩家回来了）⇒ **弃收**：
   *     不封、零写、探针 `结果=弃收`。
   *   · **W-5** 兑现：`stayIntent` 交 `closeDialogue` 段 2.7（留=持锚 / 走=听日程）+ `metadata.stay` 落库。
   *   · **W-6** 写史延后到**封珠成功之后**（`deferHistory` 载荷）——手动+兜底同受益，弃收 ⇒ 零史。
   *   · **W-7** 探针：逐珠 `兜底收束 珠= 结果=成|弃收|失败 尝试= 耗时= 轮= 块=`；
   *     扫描级 `兜底扫描 scanned= closed= 收束= 弃收=`。
   *   · **W-8** 收束失败/超时/异常 ⇒ **仍按旧路径 `closeReason=timeout` 封珠**（绝不因 AI 失败而不封）。
   *   · 不变量：AI 期间**不持任何 DB 锁**（T-nolock）；`closeDialogue` 的 CAS 兜"双封"只剩一次。
   */
  static async autoCloseStaleDialogues({ maxIdleMs = 30 * 60 * 1000 } = {}) {
    if (!maxIdleMs || maxIdleMs <= 0) {
      Logger.warn('[DialogueBeadService.autoCloseStaleDialogues] 非法 maxIdleMs，跳过');
      return { scanned: 0, closed: 0, sealRounds: 0, abandoned: 0 };
    }
    // ★W-1 重入哨（进程内布尔，不落库）：上一轮未跑完 ⇒ 本轮直接返回，不扫不写
    if (this._autoCloseScanRunning === true) {
      Logger.warn('[DialogueBeadService.autoCloseStaleDialogues] 上一轮扫描未完成，跳过本次（重入哨）');
      this._probeAutoScan(0, { sealed: 0, sealRounds: 0, abandoned: 0, skipped: '重入' });
      return { scanned: 0, closed: 0, sealRounds: 0, abandoned: 0, skipped: 'running' };
    }
    this._autoCloseScanRunning = true;
    const cutoff = new Date(Date.now() - maxIdleMs);
    let scanned = 0;
    let closed = 0;
    let sealRounds = 0;   // 真跑了收束轮（AI）的珠数（W-7 扫描级 `收束=`）
    let abandoned = 0;    // W-4 弃收（玩家回来）的珠数（W-7 扫描级 `弃收=`）
    try {
      const openBeads = await ChronicleV2.find({
        ownerType: 'scene',
        eventType: 'dialogue',
        'vrc.dialogue_meta.phase': { $ne: DIALOGUE_PHASE.CLOSED },
        // TD-QMZ-006 修正（2026-08-10 施工后核查）：排除 PRE2 标记的 legacy 珠——
        // PRE2 定音「1677/7845 存量 open 珠标 metadata.legacy，不自动封珠、不产生新写点珠」，
        // 超时兜底不得越过该定音（首次启动已误封 6 个旧档 open 珠，见施工后核查记录）
        'metadata.legacy': { $ne: true },
        $or: [
          { updatedAt: { $lt: cutoff } },
          { updatedAt: { $exists: false }, createdAt: { $lt: cutoff } }
        ]
      }).lean();

      for (const sharedBead of openBeads) {
        scanned++;
        const { gameId, saveId } = sharedBead;
        if (!gameId || !saveId) continue;
        // 封前重读：扫描后可能已被续写刷新 updatedAt（防扫描-执行窗口误封）
        const fresh = await ChronicleV2.findOne({
          entryId: sharedBead.entryId,
          'vrc.dialogue_meta.phase': { $ne: DIALOGUE_PHASE.CLOSED }
        }).lean();
        if (!fresh) continue;
        const lastActive = fresh.updatedAt || fresh.createdAt;
        if (!lastActive || lastActive >= cutoff) continue; // 已被续写，跳过

        let userId = null;
        try {
          const save = await UserSave.findById(saveId).select('userId').lean();
          userId = save?.userId || null;
        } catch (e) { /* 反查失败降级 null */ }

        const entryId = String(sharedBead.entryId || '');
        const roundCount = Number(fresh?.vrc?.dialogue_meta?.roundCount);
        // ★W-2：只对 `roundCount>=1` 跑 AI（空珠直接 timeout 封；不产"假告别"、不占共享 AI 池）
        if (!(Number.isFinite(roundCount) && roundCount >= 1)) {
          const result = await this.closeDialogue({
            gameId, saveId, userId,
            closeReason: 'timeout'
          });
          if (result?.closedEntryIds?.length) {
            closed++;
            Logger.info(`[DialogueBeadService] 超时兜底封珠: save=${saveId}, bead=${entryId}, userId=${userId || 'null'}`);
          }
          continue;
        }

        // ── ★W-3 收束轮（复用唯一 AI 链；接缝可注入）────────────────────────────
        sealRounds++;
        const roundStartedAt = Date.now();
        const preLastInteractedAt = (fresh.updatedAt || fresh.createdAt)
          ? new Date(fresh.updatedAt || fresh.createdAt).getTime()
          : null;
        let sealRound = null;
        try {
          const DialogueService = require('./dialogueService');
          sealRound = await this._runAutoSealRound({
            gameId,
            saveId,
            userId,
            characterId: null,
            mode: 'scene',
            // ★定音③：`useScriptwriterMode` 不传（定时器拿不到前端 localStorage；走标准链）
            requestId: `timeout_${entryId}`,
            sealOrigin: 'timeout',
            syntheticMessage: DialogueService.TIMEOUT_SEAL_SYNTHETIC_MESSAGE,
            deferHistory: true
          });
        } catch (sealErr) {
          Logger.warn('[DialogueBeadService] 兜底收束轮异常（仍按旧路径封珠）:', sealErr.message);
          sealRound = { ok: false, status: 'failed', reason: '异常', attempts: 0, elapsedMs: Date.now() - roundStartedAt };
        }

        // ── ★W-4 AI 后二次鲜度校验（玩家回来 ⇒ 弃收：不封、零写）──────────────
        //   判据沿用 INV §3.1「重放一次封前鲜度校验（不新造）」：`roundCount` 变 / 最后活跃时间变
        //   （`lastInteractedAt` = 珠上最后活跃时间 `updatedAt||createdAt`，与封前基线比较）/ 已 closed
        //   ⇒ 玩家在 AI 窗口里回来了，"闲置 30 分钟"不再成立 ⇒ 弃收（不封、零写）⇒ 对话继续。
        let after = null;
        try { after = await ChronicleV2.findOne({ entryId }).lean(); } catch (_) { after = null; }
        const afterRoundCount = Number(after?.vrc?.dialogue_meta?.roundCount);
        const afterPhase = after?.vrc?.dialogue_meta?.phase;
        const afterLastInteractedAt = (after?.updatedAt || after?.createdAt)
          ? new Date(after.updatedAt || after.createdAt).getTime()
          : null;
        const roundChanged = !Number.isFinite(afterRoundCount) || afterRoundCount !== roundCount;
        const lastChanged = (afterLastInteractedAt == null) !== (preLastInteractedAt == null)
          || (afterLastInteractedAt != null && preLastInteractedAt != null && afterLastInteractedAt !== preLastInteractedAt);
        if (!after || afterPhase === DIALOGUE_PHASE.CLOSED || roundChanged || lastChanged) {
          abandoned++;
          this._probeAutoSeal(entryId, {
            result: '弃收',
            attempts: sealRound?.attempts,
            elapsedMs: Date.now() - roundStartedAt,
            roundIndex: null, maxRounds: null, blockLabel: '-'
          });
          Logger.info(`[DialogueBeadService] 兜底收束弃收（玩家回来了·不封零写）: save=${saveId}, bead=${entryId}`);
          continue;
        }

        // ── ★W-5 / W-8：成 ⇒ 决断透传 + 来源标；败 ⇒ **旧路径逐字**（只 closeReason）──
        let result = null;
        try {
          result = (sealRound && sealRound.ok === true)
            ? await this.closeDialogue({
              gameId, saveId, userId,
              closeReason: 'timeout',
              stayIntent: sealRound.stayIntent,
              stayCharacterId: sealRound.stayCharacterId,
              stayBlockStatus: sealRound.stayBlockStatus,
              inviteIntent: sealRound.inviteIntent,
              dialogueCloseOrigin: 'timeout'
            })
            : await this.closeDialogue({ gameId, saveId, userId, closeReason: 'timeout' });
        } catch (closeErr) {
          Logger.error('[DialogueBeadService] 兜底封珠失败（下一轮再扫）:', closeErr.message);
        }
        const sealedOk = !!(result && Array.isArray(result.closedEntryIds) && result.closedEntryIds.length);
        if (sealedOk) {
          closed++;
          Logger.info(`[DialogueBeadService] 超时兜底封珠: save=${saveId}, bead=${entryId}, userId=${userId || 'null'}`);
          // ★W-6：写史**延后到封珠成功之后**；失败不阻断（`_writeManualSealHistory` 内部不抛、探针 结果=败）
          if (sealRound && sealRound.ok === true) {
            const historyPayload = sealRound.historyPayload || {
              saveId, gameId, userId,
              characterId: null,
              participants: Array.from(new Set(
                (Array.isArray(sealRound.items) ? sealRound.items : [])
                  .map((item) => (item && item.characterId) || null)
                  .filter(Boolean)
              )),
              playerMessage: require('./dialogueService').TIMEOUT_SEAL_SYNTHETIC_MESSAGE,
              aiResponse: Array.isArray(sealRound.items) ? sealRound.items : [],
              requestId: `timeout_${entryId}`,
              gameTime: null
            };
            try { await require('./dialogueService')._writeManualSealHistory(historyPayload); } catch (_) { /* 写史失败不阻断封珠 */ }
          }
        }
        // ★W-7 逐珠探针
        let blockLabel = '-';
        if (sealRound && sealRound.ok === true) {
          try { blockLabel = require('./stayMarker').labelOfStatus(sealRound.stayBlockStatus, sealRound.stayIntent); } catch (_) { blockLabel = '-'; }
        }
        this._probeAutoSeal(entryId, {
          result: (sealRound && sealRound.ok === true && sealedOk) ? '成' : '失败',
          attempts: sealRound?.attempts,
          elapsedMs: Date.now() - roundStartedAt,
          roundIndex: sealRound?.roundIndex,
          maxRounds: sealRound?.maxRounds,
          blockLabel
        });
      }
      Logger.info(`[DialogueBeadService.autoCloseStaleDialogues] 完成: scanned=${scanned}, closed=${closed}, 收束=${sealRounds}, 弃收=${abandoned}, maxIdleMs=${maxIdleMs}`);
      return { scanned, closed, sealRounds, abandoned };
    } catch (err) {
      Logger.error('[DialogueBeadService.autoCloseStaleDialogues] 失败:', err.message);
      return { scanned, closed, sealRounds, abandoned };
    } finally {
      this._autoCloseScanRunning = false;
      this._probeAutoScan(scanned, { sealed: closed, sealRounds, abandoned });
    }
  }

  /**
   * ★W-7 扫描级探针（单行；埋点失败静默）：`兜底扫描 scanned= closed= 收束= 弃收=`。
   */
  static _probeAutoScan(scanned, { sealed = 0, sealRounds = 0, abandoned = 0, skipped = null } = {}) {
    try {
      require('../utils/probeLogger').probe('兜底扫描',
        `scanned=${scanned} closed=${sealed} 收束=${sealRounds} 弃收=${abandoned}${skipped ? ` 跳过=${skipped}` : ''}`);
    } catch (_) { /* 埋点静默 */ }
  }

  /**
   * ★W-7 逐珠探针（单行；埋点失败静默）：
   * `兜底收束 珠= 结果=成|弃收|失败 尝试= 耗时= 轮= 块=`。
   */
  static _probeAutoSeal(entryId, { result, attempts, elapsedMs, roundIndex, maxRounds, blockLabel } = {}) {
    try {
      require('../utils/probeLogger').probe('兜底收束',
        `珠=${entryId || '-'} 结果=${result || '-'}`
        + ` 尝试=${attempts == null ? '-' : attempts}`
        + ` 耗时=${Number.isFinite(Number(elapsedMs)) ? Number(elapsedMs) : '-'}ms`
        + ` 轮=${roundIndex == null ? '-' : roundIndex}/${maxRounds == null ? '-' : maxRounds}`
        + ` 块=${blockLabel || '-'}`);
    } catch (_) { /* 埋点静默 */ }
  }

  /**
   * ★★W-3 可注入接缝：兜底收束轮的**唯一 AI 调用点**（供测试 `jest.spyOn` 注入
   * `{ok:false}`/`{ok:true}`，不触真 AI；生产 = 复用唯一 AI 链 `DialogueService.runManualSealRound`）。
   */
  static async _runAutoSealRound(args = {}) {
    const DialogueService = require('./dialogueService');
    return DialogueService.runManualSealRound(args);
  }

  /**
   * TD-QMZ-006（雷定音 2026-08-10）：启动超时兜底定时器（backupService 模式，server.js 一行调用）
   * intervalMs = 扫描间隔（默认 15 分钟 = 阈值 30 分钟的一半）；启动时立即执行一次（不 await，防阻塞启动）
   * ★V-23 W-1：`setInterval` 不 await（单轮 > intervalMs 会并发）⇒ 重入哨在
   *   `autoCloseStaleDialogues` 内部（`_autoCloseScanRunning`），本方法/节拍不变。
   */
  static startAutoCloseStaleScan(intervalMs = 15 * 60 * 1000, maxIdleMs = 30 * 60 * 1000) {
    if (this._autoCloseTimer) {
      Logger.warn('[DialogueBeadService] 超时兜底定时器已存在，跳过重复启动');
      return null;
    }
    this.autoCloseStaleDialogues({ maxIdleMs }); // 启动立即执行一次
    this._autoCloseTimer = setInterval(() => {
      this.autoCloseStaleDialogues({ maxIdleMs }).catch(e => {
        Logger.error('[DialogueBeadService] 超时兜底扫描异常:', e.message);
      });
    }, intervalMs);
    this._autoCloseTimer.unref?.(); // 不阻止进程退出（与 `monitorEventLoopDelay` 事件循环监控（server.js 原 :157）一致）
    Logger.info(`[DialogueBeadService] 超时兜底定时器已启动: intervalMs=${intervalMs}, maxIdleMs=${maxIdleMs}`);
    return this._autoCloseTimer;
  }

  /**
   * P2-CB 为 P3 移动珠埋点：当角色实际位置发生变化时，
   * 把真实去向写回最近一颗 closed 的对话共享珠。
   * 当前 P2 只标记位置变化；P3 调用方负责传入真实 sceneId。
   */
  static async markActualDestination({ gameId, saveId, sceneId }) {
    if (!gameId || !saveId || !sceneId) return;
    try {
      const bead = await ChronicleV2.findOne({
        gameId,
        saveId,
        ownerType: 'scene',
        eventType: 'dialogue',
        'vrc.dialogue_meta.phase': DIALOGUE_PHASE.CLOSED
      }).sort({ createdAt: -1 }).lean();

      if (!bead) return;

      await ChronicleV2.updateOne(
        { entryId: bead.entryId },
        {
          $set: {
            'metadata.actualDestination': { sceneId, markedAt: new Date() },
            'metadata.positionChangedAtClose': true
          }
        }
      );
      Logger.info(`[DialogueBeadService] 标记实际去向: ${bead.entryId} -> ${sceneId}`);
    } catch (e) {
      Logger.warn('[DialogueBeadService] 标记实际去向失败:', e.message);
    }
  }

  // ═══════════════════════════════════════════════════════════
  // 内部辅助方法
  // ═══════════════════════════════════════════════════════════

  static _buildVrcDialogueMeta(baseVrc, dialogueMeta) {
    return {
      ...(baseVrc || {}),
      dialogue_meta: {
        ...(baseVrc?.dialogue_meta || {}),
        ...dialogueMeta
      }
    };
  }

  static _buildSharedFlesh(roundIndex, userMessage, aiResponse, speakers) {
    const aiText = this._aiText(aiResponse);
    return `第${roundIndex}息\n玩家：${userMessage}\n${aiText}`;
  }

  static _buildCharacterFlesh(char, roundIndex, userMessage, aiResponse, speakers) {
    const aiText = this._aiText(aiResponse);
    return `第${roundIndex}息（${char.name || '角色'}视角）\n玩家：${userMessage}\n${aiText}`;
  }

  static _appendFlesh(existingFlesh, roundIndex, userMessage, aiResponse, speakers) {
    const aiText = this._aiText(aiResponse);
    return `${existingFlesh || ''}\n\n第${roundIndex}息\n玩家：${userMessage}\n${aiText}`;
  }

  static _appendCharacterFlesh(existingFlesh, char, roundIndex, userMessage, aiResponse, speakers) {
    const aiText = this._aiText(aiResponse);
    return `${existingFlesh || ''}\n\n第${roundIndex}息（${char.name || '角色'}视角）\n玩家：${userMessage}\n${aiText}`;
  }

  static _aiText(aiResponse) {
    if (!aiResponse) return '';
    if (typeof aiResponse === 'string') return aiResponse;
    if (Array.isArray(aiResponse)) {
      return aiResponse.map(p => {
        if (typeof p === 'string') return p;
        return `${p.type || '旁白'}：${p.content || ''}`;
      }).join('\n');
    }
    return String(aiResponse);
  }

  static _buildSegments(userMessage, aiResponse, speakers) {
    const speakerIdByName = new Map();
    if (Array.isArray(speakers)) {
      for (const s of speakers) {
        if (s?.name && s?.characterId) {
          speakerIdByName.set(s.name, s.characterId);
        }
      }
    }
    const segments = [{ speakerId: 'player', speakerName: '玩家', text: userMessage }];
    if (Array.isArray(aiResponse)) {
      for (const part of aiResponse) {
        if (typeof part === 'string') continue;
        const speakerName = part.type || 'NPC';
        const speakerId = part.characterId || speakerIdByName.get(speakerName) || part.type || 'npc';
        segments.push({
          speakerId,
          speakerName,
          text: part.content || ''
        });
      }
    }
    return segments;
  }

  /**
   * FIX1-CLOSING：只构造 AI 侧段落（与 _buildSegments 的字段形状和 speakerId 解析一致），
   * 不插入合成收束句（「话头落定」不是玩家亲口台词），并防御性剔除玩家标签段与空正文段。
   */
  static _buildClosingSegmentsOnly(items, speakers = []) {
    const speakerIdByName = new Map();
    if (Array.isArray(speakers)) {
      for (const s of speakers) {
        if (s?.name && s?.characterId) speakerIdByName.set(s.name, s.characterId);
      }
    }
    const segments = [];
    if (Array.isArray(items)) {
      for (const part of items) {
        if (!part || typeof part === 'string') continue;
        const text = String(part.content || '').trim();
        if (!text) continue;
        const speakerName = part.type || '旁白';
        if (speakerName === '玩家') continue;
        const speakerId = part.characterId || (speakerName === '旁白' ? '旁白' : (speakerIdByName.get(speakerName) || speakerName));
        segments.push({ speakerId, speakerName, text: part.content });
      }
    }
    return segments;
  }

  static _extractUtteranceTypes(userMessage, aiResponse, speakers) {
    // 简单提取：返回本轮发言者类型序列，如 "玩家-林婉-旁白"
    const parts = ['玩家'];
    if (Array.isArray(aiResponse)) {
      for (const p of aiResponse) {
        if (typeof p === 'string') continue;
        const name = p.type || '旁白';
        if (parts[parts.length - 1] !== name) parts.push(name);
      }
    }
    return parts.join('-');
  }

  static _extractCharacterPerception(char, userMessage, aiResponse, speakers, thoughts = null) {
    // TD-QMZ-1677FIX FIX-2A（雷定音 2026-08-10）：纯角色视角观法 stub——不再携带玩家台词
    // 原实现 `${charName}本轮回应/静听玩家：${玩家台词30字}` 让玩家台词污染角色珠，
    // 注入导演 Prompt / 日凝练后 NPC 珠子里只有玩家的话（1677 实测「银蕊感知：...第4息：那可真更得尝尝」）。
    // 现改为纯角色视角文案，彻底切断玩家台词进入角色珠 summary/perceptions 的路径。
    // TD-QMZ-PRE2 F2-2（雷定音 2026-08-10）：返回值从 String 升级为对象 { text, source, moodHint? }
    // ——完整观法对象化（主线 Phase 3/4 数据地基）。text 保持人读摘要文案；source 标记观法来源
    // （'role_stub'=角色视角 stub，后续可扩展 'ai_thought'）；moodHint 预留（暂缺省，由 FIX-2B 后续接 thoughts）。
    // 消费端统一用 this._perceptionText() 取文本（兼容 String 存量数据 + 对象新数据），
    // 避免 [object Object] 污染凝练/summary（modelProvider.js 凝练消费点同此原则）。
    // SPRINT-36-AITHOUGHT（TD-QMZ-003 P1，2026-08-10 雷定音）：思考层 thoughts 存在时返回
    // ai_thought 真实感知——present 为文案（角色实时感受，第一人称），intention/draft/generatedAt 随附；
    // draft 仅存数据不渲染（director autonomy）。thoughts 缺失时 fallback role_stub（兜底不变）。
    const charName = char.name || '角色';
    if (thoughts?.present) {
      return {
        text: thoughts.present,
        source: 'ai_thought',
        intention: thoughts.intention || '',
        present: thoughts.present,
        draft: thoughts.draft || '',
        generatedAt: thoughts.generatedAt || null
      };
    }
    const didSpeak = Array.isArray(aiResponse) && aiResponse.some(p =>
      typeof p !== 'string' && (p.type === charName || p.characterId === String(char._id || char.id))
    );
    const text = `${charName}本轮${didSpeak ? '回应' : '静听'}`;
    return { text, source: 'role_stub' };
  }

  /**
   * 观法文本兼容取值：String 存量直接返回，对象新数据取 .text。
   * TD-QMZ-PRE2 F2-2/F2-3（雷定音 2026-08-10）：perceptions 数组混合 String（FIX-2A 存量）
   * 与对象（F2-2 新增），所有消费端（summary 写点 / 凝练 modelProvider / 六维召回）统一走本助手。
   */
  static _perceptionText(p) {
    if (p == null) return '';
    return typeof p === 'string' ? p : (typeof p.text === 'string' ? p.text : '');
  }

  static _extractAura(userMessage, aiResponse) {
    const text = `${userMessage} ${this._aiText(aiResponse)}`.replace(/\n/g, ' ').trim();
    return text.length > 100 ? text.substring(0, 100) + '...' : text;
  }

  static _collectParticipantIds(presentCharacters) {
    return presentCharacters
      .map(c => c._id?.toString?.() || c.id)
      .filter(Boolean);
  }

  static _hourName(hour) {
    // BATCH-E：时辰名唯一来源（带时形状·与库存一致）
    return require('../utils/hour-name').hourNameOf(hour) || '时辰';
  }

  static _formatGameTime(gt) {
    if (!gt) return '?';
    return `${gt.year || 1}年${gt.month || 1}月${gt.day || 1}日 ${this._hourName(gt.hour)}`;
  }

  /**
   * ★★珠级 `provenance`（判10·会典 91 §3.3）：本颗珠「**本轮拿到了什么**」。
   *   ★本批实填：`digest`（= 她的 thoughts prompt 指纹·`CharacterAgent` 用 `canonicalPromptDigest` 算好后
   *     挂在 `thoughts.promptDigest` 上透传下来）+ `at` + `kinds:['generated']`（本颗 summary 为模型产出）。
   *   ★`refs`/`scenes`（完整素材清单）**留白**——本批只落"能追回素材全文的那条弱引用"；清单待后续批次填。
   *   ★无 `digest` ⇒ **返回 undefined**（不写空壳 provenance：宁可不写，也不给"有追溯"的假象）。
   * @private
   */
  static _buildProvenance(thought) {
    const digest = thought?.promptDigest ? String(thought.promptDigest) : '';
    if (!digest) return undefined;
    return { kinds: ['generated'], refs: [], scenes: [], digest, at: new Date() };
  }

  static async _spawnCharacterBead({ baseBead, char, roundIndex, userMessage, aiResponse, speakers, presentCharacters, userId, thoughtsByCharId = {} }) {
    const charId = char._id?.toString?.() || char.id;
    if (!charId) return null;

    const charYaoProfile = YaoProfileBuilder.fromCharacter(char);
    const charNorm = withDerivedObservationProtocol(normalizeCharacterData(char));
    const perception = this._extractCharacterPerception(char, userMessage, aiResponse, speakers, thoughtsByCharId?.[charId] || null);

    return await chronicleService.record({
      gameId: baseBead.gameId,
      saveId: baseBead.saveId,
      userId: userId || baseBead.userId,
      layer: 1,
      layerType: 'hour',
      spacetime: baseBead.spacetime,
      sceneId: baseBead.sceneId,
      ownerType: 'character',
      ownerId: charId,
      eventType: 'dialogue',
      // TD-CB-P1B G1：中途加入的角色珠也要关联共享珠
      dialogueBeadId: baseBead?.entryId || null,
      // TD-QMZ-1677FIX FIX-2A：中途加入角色珠 summary 存她的观法（不再携带玩家台词）
      // SPRINT-36-AITHOUGHT（TD-QMZ-003 P1）：ai_thought 存在时 summary 用真实感知（present 前 100 字）
      summary: perception?.source === 'ai_thought'
        ? `${char.name || '角色'}于第${roundIndex}息加入对话：${this._perceptionText(perception).substring(0, 100)}`
        : `${char.name || '角色'}于第${roundIndex}息加入对话：${this._perceptionText(perception)}`,
      flesh: this._buildCharacterFlesh(char, roundIndex, userMessage, aiResponse, speakers),
      aura: this._extractAura(userMessage, aiResponse),
      narrativeDensity: 'flesh',
      source: 'ai',
      // ★★provenance（判10）：中途加入的角色珠同样带本轮弱引用
      provenance: this._buildProvenance(thoughtsByCharId?.[charId] || null),
      yaoProfile: charYaoProfile || undefined,
      characterAnchor: {
        characterId: charId,
        characterName: char.name || '',
        hexagram: charNorm?.congenital?.hexagram?.upperTrigram || '',
        hexagramName: getEffectiveHexagram(char) || '',
        hexagramSymbol: charNorm?.congenital?.hexagram?.symbol || '',
        observationProtocol: charNorm?.observationProtocol || undefined
      },
      encounter: {
        observerType: 'player',
        observerId: userId || baseBead.userId || 'anonymous',
        observerName: '玩家',
        interactionSummary: '与玩家的对话'
      },
      celestial: baseBead.celestial,
      vrc: this._buildVrcDialogueMeta(baseBead.vrc, {
        phase: DIALOGUE_PHASE.APPEND,
        roundCount: roundIndex,
        maxRounds: baseBead.vrc?.dialogue_meta?.maxRounds || 9,
        utteranceTypes: [],
        perceptions: [perception],
        segments: this._buildSegments(userMessage, aiResponse, speakers)
      }),
      participants: this._collectParticipantIds(presentCharacters),
      metadata: {
        dialoguePhase: DIALOGUE_PHASE.APPEND,
        dialogueRoundCount: roundIndex,
        dialogueMaxRounds: baseBead.vrc?.dialogue_meta?.maxRounds || 9,
        // TD-CB-P1B G1：中途加入的角色珠也要关联共享珠
        dialogueSharedBeadId: baseBead?.entryId || null
      }
    });
  }
}

/**
 * ★V-23 W-1：兜底扫描进程内重入哨（不落库）。初值 false；`autoCloseStaleDialogues` 入口置 true、
 * `finally` 复位（任何返回/抛错都复位）。测试可直接读写该静态属性。
 */
DialogueBeadService._autoCloseScanRunning = false;

module.exports = DialogueBeadService;
