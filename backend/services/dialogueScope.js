/**
 * dialogueScope — V-19 对话展开态 scope（TD-20261213-V19SCOPE-P2A · **只做 A**）
 *
 * 单源（令 §二 W-1）：开关 · 立锚 · 一次兑现 · 探针 · 日程区间判据。
 * 令：docs/世录/施工令/TD-20261213-V19SCOPE-P2A_对话展开态scope_施工令.md
 * 设计稿：DESIGN-20261213-V19-SCOPE §2.1 / §2.2 / §2.3 / §八 / §九
 *
 * ★红线（本文件必须自己守住）：
 *   1. **位置写只经** `characterPositionAuthority.updatePositions`；**解除只经** `releaseAnchorsFor`
 *      —— 本文件**不出现** `$set` / `$unset` 自拼（121 §2.5 口径二：不新造第二个位置写口）。
 *   2. **开关 `DIALOGUE_SCOPE` 为 kill switch**（P4 收口后 2026-12-13）：**缺省 on**，
 *      只有显式 `'off'` 才关（旧路径逐字不变）。改自「缺省 off」是 会典 80 §八.10 的到期动作
 *      （env 只可强制关、不可强制开）。
 *   3. **Q-4**：她先开口珠（`openPhase=closed`）由调用方守卫排除；本文件也拒绝 `openPhase` 非 OPEN
 *      （形参 `openPhase` 传进来时兜底；不传 = 调用方已判）。
 *   4. **Q-5**：`skipExpandOffstage === true` ⇒ 第 0 优先「交同行」：锚不动、不判去留、只打针。
 *      判据**只用形参**（`/invite` 与 `/respond` 两条旁路次序相反，用"封珠前后位置"推断必错）。
 *   5. **判据辰 H = 段 4 推辰之前的存档辰**（令 §三）；本文件不读库判时，H 由调用方给。
 *   6. 任何写失败 / 探针异常 ⇒ warn + 探针，**不阻断封珠、不回滚 closed、不抛穿**（P7）。
 *      段 2.7 异常 ⇒ `结果=异常-保留`，**不盲解除**（令 §十一-3）。
 *
 * ★文档纪律：本文件承载「scope 一次兑现」的**唯一判据**；调用方（dialogueBeadService）只做接线，
 *   不许在别处再写一份 `querySchedule` 比较或"留/走"分支（判例㉑ 单口径）。
 */

const ENV_KEY = 'DIALOGUE_SCOPE';

const RESULT = {
  STAY_SCHEDULE: '留-听日程',
  STAY_ANCHOR: '留-住场锚',
  STAY_INTERLUDE: '留-待幕间答复',
  HANDOFF: '交同行',
  GONE: '不在-直接解除',
  ERROR_KEEP: '异常-保留',
  // ★TD-20261213-V19SCOPE-P2B（P2b-2 · 令 §六 b4）：B 的「②走」两支
  GO_WITH_DEST: '走-有去向',
  GO_NO_DEST: '走-无去向'
};

function isEnabled() {
  // ★kill-switch（P4 收口 2026-12-13）：**缺省 on**；只有显式 'off' 才关。
  //   会典 80 §八.10：env 只许"可强制关、不可强制开"；能力默认由预设/代码决定，不由部署层决定。
  return String(process.env[ENV_KEY] || '').toLowerCase() !== 'off';
}

function _slotOf(saveId) {
  return String(saveId || '').slice(-8);
}

/** 辰标签：探针读数用（`年-月-日-辰`；不含时辰名 ⇒ 稳定可 grep、便于对照推辰前后） */
function _hourLabel(gameTime) {
  if (!gameTime) return '无';
  return `${gameTime.year || 1}-${gameTime.month || 1}-${gameTime.day || 1}-${gameTime.hour == null ? 0 : gameTime.hour}`;
}

function _probe(point, line) {
  try {
    require('../utils/probeLogger').probe(point, line);
  } catch (_) { /* 埋点不是业务：永不抛 */ }
}

function _warn(message) {
  try { require('../utils/logger').warn(`[DialogueScope] ${message}`); } catch (_) { /* 日志静默 */ }
}

function _authority() {
  return require('./characterPositionAuthority');
}

/** B（去留决断）单源模块（`DIALOGUE_STAY` 缺省 on；kill=off ⇒ 调用方不传、本文件也不消费） */
function _stayMarker() {
  try {
    return require('./stayMarker');
  } catch (_) {
    return null;
  }
}

function _uniqIds(characterIds) {
  const out = [];
  for (const raw of (Array.isArray(characterIds) ? characterIds : [])) {
    const cid = String(raw || '').trim();
    if (!cid || cid === 'player') continue;      // 玩家位置不归本 scope
    if (!out.includes(cid)) out.push(cid);
  }
  return out;
}

// ══════════════════════════════════════════════════════════════════════════════
// 2.1 开场：入场锚（W-2 调用）
// ══════════════════════════════════════════════════════════════════════════════

/**
 * 开珠立锚：`openParticipants`（不含 player）逐人一格，**一次** `updatePositions` 写 N 格。
 * @returns {Promise<{ok:boolean, count:number, skipped?:string}>}
 */
async function anchorOnOpen({ saveId, sceneId, gameTime, characterIds, beadEntryId, openPhase } = {}) {
  if (!isEnabled()) return { ok: false, count: 0, skipped: '开关关闭' };
  // Q-4 兜底：她先开口珠创建即 closed ⇒ 不立锚（调用方已守卫；此处再拒一次，防接线漂移）
  if (openPhase != null && String(openPhase) !== 'open') {
    return { ok: false, count: 0, skipped: '非展开态' };
  }
  const ids = _uniqIds(characterIds);
  const slot = _slotOf(saveId);
  const bead = String(beadEntryId || '-');
  const scene = String(sceneId || '');

  const skippedLine = (cid, reason) => _probe('scope-立锚',
    `档=${slot} 珠=${bead} 角色=${cid} 场景=${scene || '-'} 辰=${_hourLabel(gameTime)} 来源=开珠 结果=跳过 原因=${reason}`);

  if (!saveId || !scene || !ids.length || !beadEntryId) {
    for (const cid of ids) skippedLine(cid, '缺参');
    return { ok: false, count: 0, skipped: '缺参' };
  }
  if (!gameTime) {
    // 无辰不立：写 null 等于立一条注定下一辰失效的位移（设计稿 §2.1.3 失败语义）
    for (const cid of ids) skippedLine(cid, '无辰');
    return { ok: false, count: 0, skipped: '无辰' };
  }

  try {
    await _authority().updatePositions({
      saveId,
      characters: ids.map((cid) => ({ characterId: cid, npcLocation: scene })),
      gameTime
    });
  } catch (e) {
    _warn(`开珠立锚写失败（不阻断开珠）: ${e && e.message}`);
    for (const cid of ids) skippedLine(cid, '写失败');
    return { ok: false, count: 0, skipped: '写失败' };
  }

  for (const cid of ids) {
    _probe('scope-立锚',
      `档=${slot} 珠=${bead} 角色=${cid} 场景=${scene} 辰=${_hourLabel(gameTime)} 来源=开珠 结果=立`);
  }
  return { ok: true, count: ids.length };
}

/**
 * 中途加入补锚（W-3 调用）：同一个写口，只写新角色。
 * @returns {Promise<{ok:boolean, skipped?:string}>}
 */
async function anchorLateJoin({ saveId, sceneId, gameTime, characterId, beadEntryId } = {}) {
  if (!isEnabled()) return { ok: false, skipped: '开关关闭' };
  const cid = String(characterId || '').trim();
  const slot = _slotOf(saveId);
  const bead = String(beadEntryId || '-');
  const scene = String(sceneId || '');
  const skippedLine = (reason) => _probe('scope-立锚',
    `档=${slot} 珠=${bead} 角色=${cid || '-'} 场景=${scene || '-'} 辰=${_hourLabel(gameTime)} 来源=补锚 结果=跳过 原因=${reason}`);

  if (!saveId || !scene || !cid || cid === 'player' || !beadEntryId) {
    skippedLine('缺参');
    return { ok: false, skipped: '缺参' };
  }
  if (!gameTime) {
    skippedLine('无辰');
    return { ok: false, skipped: '无辰' };
  }

  try {
    await _authority().updatePositions({ saveId, characterId: cid, npcLocation: scene, gameTime });
  } catch (e) {
    _warn(`补锚写失败（不阻断续珠）: ${e && e.message}`);
    skippedLine('写失败');
    return { ok: false, skipped: '写失败' };
  }

  _probe('scope-立锚',
    `档=${slot} 珠=${bead} 角色=${cid} 场景=${scene} 辰=${_hourLabel(gameTime)} 来源=补锚 结果=立`);
  return { ok: true };
}

// ══════════════════════════════════════════════════════════════════════════════
// 2.2 收束：一次兑现（W-4 调用 · 段 2.7）
// ══════════════════════════════════════════════════════════════════════════════

/** 判据读口：本辰位置（与在场读口同参同源 —— playerContext:{} + lastYaoChange） */
async function _locAt({ gameId, saveId, characterId, gameTime, preData }) {
  const DecisionTrace = require('./decisionTrace');
  const ScheduleService = require('./scheduleService');
  const res = await ScheduleService.querySchedule({
    characterId,
    gameId,
    saveId,
    gameTime,
    playerContext: {},
    yaoChange: DecisionTrace.lastYaoChange(preData, characterId)
  });
  return String((res && res.location) || '');
}

/** 判据读口：下一辰场景（只在 inRangeNow=true 时查；不推进存档） */
async function _nextScene({ gameId, saveId, characterId, gameTime, preData }) {
  const DecisionTrace = require('./decisionTrace');
  const ScheduleService = require('./scheduleService');
  const next = await ScheduleService.queryNextHourSchedule({
    characterId,
    gameId,
    saveId,
    gameTime,
    playerContext: {},
    yaoChange: DecisionTrace.lastYaoChange(preData, characterId)
  });
  return String((next && next.sceneId) || '');
}

/** 锚是否存在（唯一读口：位置权威 readDisplacement；preData 是存档 `data`） */
function _anchorOf(preData, cid) {
  try {
    return _authority().readDisplacement(preData, cid);
  } catch (_) {
    return null;
  }
}

/**
 * 辰序号（唯一来源：位置权威 `chenIndex`）；取不到 ⇒ null
 * ★TD-20261213-V19SCOPE-P2B（W-3）：持锚辰 = `chenIndex(H) + 1`；**辰缺 ⇒ 不写 hold**
 *   （不许把 `null + 1 = 1` 写成"持到第 1 辰"那种假值 —— 缺辰一律退回 P2a 现状）。
 */
function _chenIndexOf(gameTime) {
  try {
    const idx = _authority().chenIndex(gameTime);
    return Number.isFinite(idx) ? idx : null;
  } catch (_) {
    return null;
  }
}

/**
 * ★TD-20261214-V28A（H-1 · V-28a）· **本辰位置权威**（与在场读口同口径：位移 / 持锚 + 到达门）
 *
 * 病（真机 12:42）：`inRangeNow` 只查日程 ⇒ 「留-住场锚」写下的 `scopeHoldChen=H+1` 在 H+1 不被认
 *   ⇒ `本辰在=否`、`不在-直接解除`、无 `去留-判定`；而 `在场-快照 来源=attach:1` 仍认她在（位移/持锚在场）。
 * 口径（令 §一 H-1）：
 *   · **位置权威优先**：有生效位移 ⇒ 认 `anchor.location`（`在源=位移`；持锚在期内标 `在源=持锚`）；
 *     **持锚在别场景不算**（按 location 与 `scopeScene` 比 —— 由调用方比较，本函数只给权威位置）。
 *   · **到达门**：走既有唯一读口 `resolveRuntimeLocation`（仅 `decision_displacement` 认 `effectiveChen`；
 *     未到 ⇒ 视为无生效位移 ⇒ 回落日程）。
 *   · **持锚过期不算**：`scopeHoldChen < 当前辰` ⇒ 视作无生效位移（回落日程兜底）。
 *   · 无生效位移（无锚 / 到达门未到 / 持锚过期）⇒ 返回 `null` ⇒ 调用方走 `_locAt` 日程兜底。
 * ★本函数只读（`_anchorOf` + 既有读口），**不写位置、不解除、不新增写口**。
 * @returns {{location:String, source:'持锚'|'位移'}|null}
 */
function _presenceAt({ preData, cid, H }) {
  const anchor = _anchorOf(preData, cid);
  if (!anchor) return null;
  const nowChen = _chenIndexOf(H);
  // 持锚：持到辰 >= 当前辰 ⇒ 在期内（`在源=持锚`）；过期（< 当前辰）⇒ 不算（回落日程兜底）
  const holdActive = anchor.scopeHoldChen != null && nowChen != null && anchor.scopeHoldChen >= nowChen;
  if (anchor.scopeHoldChen != null && !holdActive) return null;
  // 位移 + 到达门：走既有唯一读口（未到 / 非生效 ⇒ null ⇒ 回落日程；与在场读口同判据）
  let dispLoc = null;
  try {
    dispLoc = _authority().resolveRuntimeLocation({ saveData: preData, characterId: cid, gameTime: H });
  } catch (_) {
    dispLoc = null;
  }
  if (!dispLoc) return null;
  return { location: String(dispLoc), source: holdActive ? '持锚' : '位移' };
}

/** 解除（唯一写口：releaseAnchorsFor）；返回是否真的解除 */
async function _releaseOne({ saveId, characterId, gameTime, reason }) {
  try {
    const r = await _authority().releaseAnchorsFor({
      saveId, characterIds: [characterId], gameTime, reason
    });
    return !!(r && Array.isArray(r.released) && r.released.includes(String(characterId)));
  } catch (e) {
    _warn(`兑现解除失败（不盲解除·交给下一次入口）角色=${characterId}: ${e && e.message}`);
    return false;
  }
}

/**
 * 续期（唯一写口：位置权威 `touchInteraction`）。
 * ★TD-20261213-V19SCOPE-P2B（W-3）：多一个可选 `holdChen` —— **显式持锚辰**
 *   （与 `lastInteractedChen` 同一个 `$set` 写下去；W-1）。传 null/undefined ⇒ 入参不带该键 ⇒ 旧写面逐字不变。
 */
async function _touch({ saveId, characterId, gameTime, holdChen = null }) {
  try {
    const args = { saveId, characterId, gameTime };
    if (Number.isFinite(holdChen)) args.holdChen = Number(holdChen);
    return await _authority().touchInteraction(args);
  } catch (e) {
    _warn(`续期失败（不改变"位移已立"）角色=${characterId}: ${e && e.message}`);
    return false;
  }
}

/**
 * ★TD-20261213-V19SCOPE-P2B（W-5 · P3-F-1）：把 `_touch` 的**实际结果**翻成探针口径。
 *   `持到=` 只按"**真的写成功了**"填值：`_touch` 返回 false / 抛 ⇒ `持到=-` + `原因=持锚写失败`。
 *   ★不许"报了持锚其实没写"（谎报比漏报更坏：P4 真机读数会与落库对不上）。
 * @param {Number|null} holdChen 本来打算持到哪一辰（null = 辰缺，根本没打算写）
 * @param {Boolean} touched `_touch` 的返回值（true = 真的写成功）
 * @returns {{holdChen:Number|null, reason:String}}
 */
function _holdOutcome(holdChen, touched) {
  if (holdChen == null) return { holdChen: null, reason: '-' };          // 辰缺：本来就没打算写 hold
  return touched === true ? { holdChen, reason: '-' } : { holdChen: null, reason: '持锚写失败' };
}

async function _establish({ saveId, characterId, sceneId, gameTime }) {
  try {
    await _authority().updatePositions({ saveId, characterId, npcLocation: sceneId, gameTime });
    return true;
  } catch (e) {
    _warn(`住场锚补立失败（不阻断封珠）角色=${characterId}: ${e && e.message}`);
    return false;
  }
}

/**
 * 收束「一次兑现」（段 2.7）。
 *
 * 处置矩阵（令 §四 · 逐角色·唯一；★P2b-2 起「② 走」已兑现）：
 *   ★V-28a（令 §一 H-1）：**「本辰在」= 在场同口径** —— `_presenceAt`（位置权威：位移/持锚 + 到达门）
 *     优先；无生效位移（无锚 / 到达门未到 / 持锚过期）⇒ `_locAt` 日程兜底。**持锚在别场景不算**。
 *   0. skipExpandOffstage === true ⇒ 交同行（锚不动 / **不判去留** / 只打针）
 *   1. companionInterlude.ownerCharacterId === cid ⇒ 留-待幕间答复（保留 + touch(H)）
 *      ——★**幕间（V-14）> B**：幕间已把"走"的意向收走，B 不参与（令 §六 b4 选源顺序）
 *   2. inRangeNow === false ⇒ ③ 不在-直接解除（**否决一切意向**，不判去留、无 `去留-判定` 针）
 *   3. B `stay:false` + 有去向 ⇒ ② 走-有去向（**不解除**，去向交段 5 **一次**兑现；探针 `去向=<sceneId>`）
 *   4. B `stay:false` + 无去向 ⇒ ② 走-无去向（解除锚、不动位置 ⇒ 听日程）
 *   5. inRangeNow && inRangeNext ⇒ ① 留-听日程（解除锚）
 *   6. inRangeNow && !inRangeNext && 锚在 ⇒ ① 留-住场锚（保留 + touch(H) + **显式持锚 `scopeHoldChen=辰(H)+1`**）
 *   7. 同上 && 锚不在 ⇒ ① 留-住场锚（新立 + **显式持锚 `scopeHoldChen=辰(H)+1`**；先 `_establish` 再 `_touch`）
 *
 * ★B 的边界（设计稿 §3.3）：**B 只改变"本节的输入"，不改"本节是唯一兑现"**——
 *   走-有去向**不在此写位置**（位置仍只经 `updatePositions`，由段 5 一次写）；走-无去向只解除锚。
 * ★冲突闸（设计稿 §2.4）：`stay:true` 与同轮可用 invite 同时出现 ⇒ **视为无决断**（按兜底 + `去留-冲突`）。
 *
 * 失败语义（令 §三）：preData/H 缺 ⇒ 全部 留-住场锚（不写位置）；日程抛/归一不到 ⇒ 该角色
 *   留-住场锚 + 原因=日程读失败（宁多留一辰，不许误搬）。
 *   ★P3-R-1（令 §十二）：`scopeScene` 为空 ⇒ 该角色**一律** 留-住场锚 / 锚=保留 / 原因=无场景，
 *     **不解除、不写位置**（场景缺失时 `locNow === ''` 无从判"在不在"，按误搬更危险的一侧兜）。
 *   ★P3-R-3（令 §十二）：**保留幕间优先**（幕间去留由 `/respond` 兑现、不依赖日程判据），
 *     但 `baseMissing || sceneMissing` 时**不写库**（不 touch），`原因=档读失败|无辰|无场景`。
 *
 * @param {Object} p
 * @param {String} p.gameId · {String} p.saveId
 * @param {Object} p.sharedBead 本场共享珠（取 entryId）
 * @param {Map} p.characterBeads 本场角色珠 Map（在册清单 = keys()）
 * @param {String} p.scopeScene 本场场景
 * @param {Object} p.H 判据辰（段 4 推辰**之前**的存档辰）
 * @param {Object|null} p.preData 存档 `data`（段 2.7 自读一次 lean）
 * @param {Boolean} p.skipExpandOffstage Q-5 形参
 * @param {Object|null} p.companionInterlude 段 2 已建的幕间（本段不新建/不撤销）
 * @param {String} p.saveSlot 档位末 8 位（探针）
 * @param {Object|null} [p.stayIntent] 收束轮的去留决断（`{stay, reason, toSceneId}`；缺省 null ⇒ 不读 B）
 * @param {String|null} [p.stayCharacterId] 该决断的**主对话对象**（B 只对他生效；其余在册角色一律兜底）
 * @param {Object|null} [p.inviteIntent] 同轮**可用**的 V-14 邀约意向（冲突闸的对面；缺省 null）
 * @param {String|null} [p.stayBlockStatus] 本轮块状态 `missing|parsed|bad|stripped|early`
 *   ⇒ `去留-判定 块=` 的**单源**输入（补正 #3：探针单点在此，解析处不打针；缺省 null ⇒ 按 intent 推）
 * @param {Number|null} [p.stayRoundIndex] `去留-判定 轮=N/9` 的 N（调用方用既有封顶判据算出，本文件不另算）
 * @param {Number|null} [p.stayRoundMax] 同上 M
 * @returns {Promise<{results:Array, toSceneByChar:Object}|null>}
 *   ・`toSceneByChar` = `{characterId: sceneId}`，只含「②走-有去向」的角色 ⇒ **段 5 去向优先级链首位**读它。
 */
async function settle({
  gameId, saveId, sharedBead, characterBeads, scopeScene, H, preData,
  skipExpandOffstage, companionInterlude, saveSlot,
  stayIntent = null, stayCharacterId = null, inviteIntent = null,
  stayBlockStatus = null, stayRoundIndex = null, stayRoundMax = null
} = {}) {
  if (!isEnabled()) return null;
  const slot = String(saveSlot || _slotOf(saveId));
  const bead = String((sharedBead && sharedBead.entryId) || '-');
  const scene = String(scopeScene || '');
  const Hlabel = _hourLabel(H);
  const ids = (characterBeads && typeof characterBeads.keys === 'function')
    ? Array.from(characterBeads.keys()).map((v) => String(v))
    : [];
  const results = [];
  /** ★件 b4：②走-有去向 的去向表（唯一消费方 = 段 5；本段不写位置） */
  const toSceneByChar = {};

  // ══════════════════════════════════════════════════════════════════════════
  // ★★V-19 P2b-2（令 §六 b4/b5）：B（去留决断）的**唯一消费判据**
  //   · 开关单源 `stayMarker.isEnabled()`（缺省 on + kill switch）；kill(off) ⇒ 不消费、0 针（旧路径逐字）。
  //   · 形状再校一次（`normalizeIntent` fail-closed）：不合法的"决断"当没有决断，不猜。
  //   · 冲突闸（设计稿 §2.4）：`stay:true` + 同轮可用 invite ⇒ 视为无决断 ⇒ 兜底 + `去留-冲突`。
  //   · `stayCharacterId` 为空 ⇒ B 对谁都不生效（全兜底）——「谁算主对话对象」由调用方给，本文件不猜。
  // ══════════════════════════════════════════════════════════════════════════
  const StayMarker = _stayMarker();
  const stayEnabled = !!(StayMarker && StayMarker.isEnabled());
  const stayChar = stayCharacterId == null ? '' : String(stayCharacterId);
  const stayParsed = stayEnabled ? StayMarker.normalizeIntent(stayIntent) : null;
  const stayConflict = (stayEnabled && stayParsed) ? StayMarker.isConflict(stayParsed, inviteIntent) : false;
  const effectiveStay = stayConflict ? null : stayParsed;      // 冲突 ⇒ 视为无决断（不猜哪份为真）
  // ★补正 #3（P3 F-2）：`块=` 如实报 —— 由**解析处的块状态**（`stayBlockStatus`）单源翻成标签，
  //   不再靠"有没有 intent"猜（否则坏块/早块会被报成 `块=无`，与事实不符）。
  //   ★冲突时仍报**块本身**（留/走），歧义由 `冲突=是` 表达（块存在 ≠ 块不存在）。
  const stayBlockLabel = StayMarker ? StayMarker.labelOfStatus(stayBlockStatus, stayParsed) : '无';
  // ★★P2B2-FIX S-2/S-6：决断**来路**（`收束轮 | 早块` + 早块轮次）——由解析处写进 `stayIntent.source/sourceRound`
  //   （**不改 settle 形参**：老调用方/直调用例零破；缺省 ⇒ 视作收束轮）。
  const staySrcRaw = (stayIntent && typeof stayIntent === 'object') ? String(stayIntent.source || '') : '';
  const decidedSource = staySrcRaw === '早块' ? '早块' : (staySrcRaw === '独立' ? '独立' : '收束轮');
  const decidedSourceRound = (stayIntent && Number.isFinite(Number(stayIntent.sourceRound)))
    ? Number(stayIntent.sourceRound) : null;
  const roundLabel = `${Number.isFinite(Number(stayRoundIndex)) ? Number(stayRoundIndex) : '-'}`
    + `/${Number.isFinite(Number(stayRoundMax)) ? Number(stayRoundMax) : 9}`;
  const stayOwns = (cid) => !!stayChar && String(cid) === stayChar;

  /**
   * `去留-判定` 的**兜底支**（使用=兜底）。原因优先级：本支给的归因 > 非主对话对象 > 冲突 > 无块。
   */
  const judgeFallback = (cid, reason) => {
    if (!stayEnabled) return null;
    const mine = stayOwns(cid);
    let why = (reason && reason !== '-') ? reason : '';
    if (!why) {
      if (effectiveStay && !mine) why = '非主对话对象';
      else if (stayConflict && mine) why = '冲突';
      else why = '无块';
    }
    return { block: stayBlockLabel, use: '兜底', conflict: (stayConflict && mine) ? '是' : '否', reason: why };
  };
  /** `去留-判定` 的**决断支**（使用=决断；只有主对话对象且 B 在本支被采纳时用它）。 */
  const judgeDecided = () => ({
    block: stayBlockLabel, use: '决断', conflict: '否', reason: '-',
    source: decidedSource, sourceRound: decidedSourceRound
  });

  const emit = (cid, {
    inNow = '-', inNext = '-', result, anchor, reason = '-', holdChen = null, to = '-',
    judgeReason = null, judge = null, noJudge = false, fulfill = null, source = null
  }) => {
    results.push({ characterId: cid, result, anchor, inNow, inNext, reason, toScene: to === '-' ? null : to });
    // ★TD-20261213-V19SCOPE-P2B（W-3）：**住场锚行末尾**追加 `持到=<辰序号|->`（P2b-1 持锚读数面）。
    //   · **只有** `留-住场锚` 行带 `持到=`（别的结果行不加，不破坏既有 grep 子串）；
    //   · `-` = 未真的持锚（无辰 / 新立写失败 / 缺基底 / 无场景 / 日程读失败 / **持锚写失败**）；
    //   · ★W-5（P3-F-1）：`持到=` 只按 `_touch` **实际成功**填值 —— 写失败/抛 ⇒ `持到=-` + `原因=持锚写失败`。
    // ★P2b-2 件 b4：`去向=` 由写死的 `-` 改为**按结果填**（只有 ②走-有去向 带 `<sceneId>`）。
    // ★TD-20261214-V28A（H-2）：**行尾 additive** 追加 `在源=<位移|日程|持锚>`（不改既有字段顺序；
    //   既有字段/`持到=` 前缀逐字不变；仅"本辰在"真判过/读过日程时出现；交同行/幕间/缺基底等不打）。
    const holdTail = (result === RESULT.STAY_ANCHOR) ? ` 持到=${holdChen == null ? '-' : holdChen}` : '';
    const sourceTail = source ? ` 在源=${source}` : '';
    _probe('scope-兑现',
      `档=${slot} 珠=${bead} 角色=${cid} 本辰H=${Hlabel} 本辰在=${inNow} 下辰在=${inNext} `
      + `结果=${result} 锚=${anchor} 去向=${to} 原因=${reason}${holdTail}${sourceTail}`);
    // ★件 b5：`去留-判定`（每个在册角色一行；③ 否决 / 交同行 / 开关 off ⇒ **不打**）。
    if (!stayEnabled || noJudge) return;
    const j = judge || judgeFallback(cid, judgeReason);
    if (!j) return;
    // ★★P2B2-FIX S-2/S-6：`来源=`（收束轮 | 早块；早块时追加 **`源轮=<早块轮>`**）。
    //   ★P3 R-1（2026-12-14）：同一行已有 `轮=N/9`（**当前轮**）⇒ 来路轮改键 **`源轮=`**，
    //     消掉同行双 `轮=`（grep 解析歧义）；语义不变（老 dump 里的 `来源=早块 轮=5` 请按新键读）。
    const srcTail = ` 来源=${j.use === '决断' ? (j.source || '收束轮') : '-'}`
      + ((j.use === '决断' && j.source === '早块' && j.sourceRound != null) ? ` 源轮=${j.sourceRound}` : '');
    _probe('去留-判定',
      `档=${slot} 珠=${bead} 轮=${roundLabel} 块=${j.block} 使用=${j.use}${srcTail} 冲突=${j.conflict}`
      + ` 原因=${j.reason} 角色=${cid}`);
    // ★★P2B2-FIX S-6：`去留-兑现`（留=持锚 / 走=去向|听日程）——只在 B **真被采纳**时打。
    if (fulfill) _probe('去留-兑现', `档=${slot} 珠=${bead} 角色=${cid} ${fulfill}`);
  };

  try {
    // ── 第 0 优先（Q-5）：交同行 —— 判据**只用形参**，不推断位置 ──
    if (skipExpandOffstage === true) {
      for (const cid of ids) emit(cid, { result: RESULT.HANDOFF, anchor: '保留', noJudge: true });
      return { results, toSceneByChar };
    }

    // ── 冲突闸（设计稿 §2.4）：同轮 `stay:true` + 可用 invite ⇒ 视为无决断 ──
    //   只对**在册的主对话对象**报（不在册 ⇒ B 本来就不生效，不报"冲突"以免误导）。
    if (stayConflict && ids.some((cid) => stayOwns(cid))) {
      _probe('去留-冲突', `档=${slot} 珠=${bead} 角色=${stayChar} 处置=按兜底 两源=stay+invite`);
    }

    const baseMissing = !preData || !H;
    // ★P3-R-1：场景缺失 = 判据基底缺失的另一种形态（`locNow === ''` ≠ "不在"）
    const sceneMissing = !scene;
    /** 判据基底缺的唯一归因（档读失败 / 无辰 / 无场景） */
    const missingReason = () => (!preData ? '档读失败' : (!H ? '无辰' : '无场景'));
    for (const cid of ids) {
      try {
        // ── 第 1 优先：V-14 幕间 owner ⇒ 留-待幕间答复（锚保留；解除交 /respond）──
        //   ★P3-R-3 裁（令 §十二）：**保留幕间优先**（幕间去留不依赖日程判据），
        //     但基底缺（baseMissing || sceneMissing）时**不写库**（不 touch）——只打针。
        if (companionInterlude && String(companionInterlude.ownerCharacterId || '') === cid) {
          const missing = baseMissing || sceneMissing;
          if (!missing) await _touch({ saveId, characterId: cid, gameTime: H });
          emit(cid, {
            result: RESULT.STAY_INTERLUDE,
            anchor: '保留',
            reason: missing ? missingReason() : '-',
            // ★P2b-2：**幕间（V-14）> B** —— 幕间已收走"走"的意向，B 不再参与（去留=兜底）
            judgeReason: missing ? missingReason() : '幕间优先'
          });
          continue;
        }

        // ── 判据基底缺失：全部按 留-住场锚（锚保留、不写位置）──
        if (baseMissing) {
          const why = preData ? '无辰' : '档读失败';
          emit(cid, { result: RESULT.STAY_ANCHOR, anchor: '保留', reason: why, judgeReason: why });
          continue;
        }

        // ── 场景缺失（P3-R-1）：一律 留-住场锚 / 锚保留 / 原因=无场景；不解除、不写位置 ──
        if (sceneMissing) {
          emit(cid, { result: RESULT.STAY_ANCHOR, anchor: '保留', reason: '无场景', judgeReason: '无场景' });
          continue;
        }

        // ── ① 本辰是否在本场景（★V-28a：**在场同口径** —— 位置权威（位移/持锚 + 到达门）优先；无位移 ⇒ 日程兜底）──
        //   反事实：只查日程 ⇒ 持到=H+1 时 `本辰在=否`/`不在-直接解除`/无 `去留-判定`（真机 12:42 病相）。
        //   ★`在源`（H-2）：`持锚`=持到辰 >= 当前辰的生效锚；`位移`=生效位移（无持锚/持锚未标）；
        //     `日程`=无生效位移（无锚 / 到达门未到 / 持锚过期）⇒ `_locAt` 兜底。
        let inSource = '日程';
        let inRangeNow = false;
        const presence = _presenceAt({ preData, cid, H });
        if (presence) {
          // 有生效位移/持锚：认权威位置（**持锚在别场景不算** —— 按 location 与本场比，不回落日程）
          inSource = presence.source;
          inRangeNow = presence.location === scene;
        } else {
          // 无生效位移 ⇒ 日程兜底（querySchedule 整栈 + 同参同源）
          let locNow = '';
          try {
            locNow = await _locAt({ gameId, saveId, characterId: cid, gameTime: H, preData });
          } catch (e) {
            emit(cid, { result: RESULT.STAY_ANCHOR, anchor: '保留', reason: '日程读失败', judgeReason: '日程读失败' });
            continue;
          }
          if (!locNow) {
            // 归一不到 ≠ "不在"：宁多留一辰，不许误搬（设计稿 §8.4）
            emit(cid, { result: RESULT.STAY_ANCHOR, anchor: '保留', reason: '日程读失败', judgeReason: '日程读失败' });
            continue;
          }
          inRangeNow = locNow === scene;
          inSource = '日程';
        }

        // ── 第 2 优先 / ③：她本辰已不在 ⇒ 直接解除，**否决一切意向**（不判去留、不查下一辰）──
        //   ★设计稿 §2.4 / §七 #9：③ 否决一切 ⇒ **不出现 `去留-判定`**（出现 使用=决断 即违例）。
        if (!inRangeNow) {
          const had = !!_anchorOf(preData, cid);
          const ok = had ? await _releaseOne({ saveId, characterId: cid, gameTime: H, reason: 'scope-不在' }) : true;
          emit(cid, {
            inNow: '否',
            result: RESULT.GONE,
            anchor: ok ? '解除' : '保留',
            reason: ok ? '-' : '解除失败',
            noJudge: true,
            source: inSource
          });
          continue;
        }

        // ══════════════════════════════════════════════════════════════════════
        // ── ★P2b-2 件 b4 + ★★P2B2-FIX S-4：B 的「走」「留」实权
        //    （判据 = 只对本场**主对话对象**生效；幕间已在第 1 支截走，③ 已在上面否决 ⇒ 到这里才可能被采纳）──
        //    · `stay:false` + 去向（程序反查命中）⇒ 走-有去向：**不解除锚**（锚被段 5 的新位移覆盖），
        //      去向记入 `toSceneByChar`（段 5 去向链首位）⇒ 位置仍只由段 5 写**一次**（不双写）。
        //    · `stay:false` + 无去向/地名未中 ⇒ 走-无去向：解除锚、不动位置（**听日程**）+ `去留-兑现 走=听日程`。
        //    · ★`stay:true` ⇒ **留的实权**（S-4）：一辰软过渡 —— 段 2.7 写 `scopeHoldChen=辰(H)+1`
        //      （复用 P2b-1；她本来就在场也写），结果 = 留-住场锚（H+1 入口 kept、H+2 解除）。
        //      ★不改日程账（不写日程覆写）、不新增写口（仍只经 `_touch`/`_establish`）。
        // ══════════════════════════════════════════════════════════════════════
        const bApplies = !!effectiveStay && stayOwns(cid);
        if (bApplies && effectiveStay.stay === false) {
          const toSceneId = effectiveStay.toSceneId == null ? null : String(effectiveStay.toSceneId);
          if (toSceneId) {
            toSceneByChar[cid] = toSceneId;
            emit(cid, {
              inNow: '是',
              result: RESULT.GO_WITH_DEST,
              anchor: '交段5',
              to: toSceneId,
              judge: judgeDecided(),
              fulfill: `走=去向 去向=${toSceneId}`,
              source: inSource
            });
          } else {
            const had = !!_anchorOf(preData, cid);
            const ok = had
              ? await _releaseOne({ saveId, characterId: cid, gameTime: H, reason: 'scope-走无去向' })
              : true;
            emit(cid, {
              inNow: '是',
              result: RESULT.GO_NO_DEST,
              anchor: ok ? '解除' : '保留',
              reason: ok ? '-' : '解除失败',
              judge: judgeDecided(),
              fulfill: '走=听日程',
              source: inSource
            });
          }
          continue;
        }
        // ★★P2B2-FIX S-4：**留实权**（一辰软过渡·复用 P2b-1 `scopeHoldChen`）
        //   病：`stay:true` 原先零行为效力（只改探针标签）⇒ 她说"留"而日程下一辰搬走时
        //     ⇒ 玩家看到"她说了留却走了"。药：段 2.7 写 hold=辰(H)+1；H+1 由
        //     `releaseIfNoInteraction` 的持锚判据 kept、H+2 解除；**不动日程账**。
        if (bApplies && effectiveStay.stay === true) {
          const holdH = _chenIndexOf(H);
          const holdChenB = (holdH == null) ? null : holdH + 1;
          // 下一辰只作探针 `下辰在=` 读数（失败 ⇒ '-'）；"留"的兑现**不依赖**它（不拿日程当否决）。
          let nextSceneB = '';
          try {
            nextSceneB = await _nextScene({ gameId, saveId, characterId: cid, gameTime: H, preData });
          } catch (_) { nextSceneB = ''; }
          const inNextLabelB = nextSceneB ? (nextSceneB === scene ? '是' : '否') : '-';
          let anchorLabelB = '保留';
          let touchedB = false;
          if (_anchorOf(preData, cid)) {
            touchedB = await _touch({ saveId, characterId: cid, gameTime: H, holdChen: holdChenB });
          } else {
            const okB = await _establish({ saveId, characterId: cid, sceneId: scene, gameTime: H });
            anchorLabelB = okB ? '新立' : '保留';
            if (okB) touchedB = await _touch({ saveId, characterId: cid, gameTime: H, holdChen: holdChenB });
          }
          const holdOutB = _holdOutcome(holdChenB, touchedB);
          emit(cid, {
            inNow: '是',
            inNext: inNextLabelB,
            result: RESULT.STAY_ANCHOR,
            anchor: anchorLabelB,
            reason: holdOutB.reason,
            holdChen: holdOutB.holdChen,
            judge: judgeDecided(),
            fulfill: holdOutB.holdChen == null ? '留=持锚失败' : '留=持锚',
            source: inSource
          });
          continue;
        }

        // ── ② 下一辰（只在 inRangeNow=true 时查）──
        let nextScene = '';
        try {
          nextScene = await _nextScene({ gameId, saveId, characterId: cid, gameTime: H, preData });
        } catch (e) {
          emit(cid, { inNow: '是', result: RESULT.STAY_ANCHOR, anchor: '保留', reason: '日程读失败', judgeReason: '日程读失败', source: inSource });
          continue;
        }
        const inRangeNext = nextScene === scene;
        /** ①留 的两支：B 的"留"被采纳 ⇒ 使用=决断（结果仍由日程区间决定） */
        const stayJudge = bApplies ? judgeDecided() : null;

        // ── 第 3 优先 / ①留-听日程：区间还覆盖下一辰 ⇒ 解除锚，位置交回日程 ──
        if (inRangeNext) {
          const had = !!_anchorOf(preData, cid);
          const ok = had ? await _releaseOne({ saveId, characterId: cid, gameTime: H, reason: 'scope-听日程' }) : true;
          emit(cid, {
            inNow: '是',
            inNext: '是',
            result: RESULT.STAY_SCHEDULE,
            anchor: ok ? '解除' : '保留',
            reason: ok ? '-' : '解除失败',
            judge: stayJudge,
            source: inSource
          });
          continue;
        }

        // ── 第 4/5 优先 / ①留-住场锚：本辰是她区间最后一辰 ⇒ 保留 + 续期（锚不在则补立）──
        if (_anchorOf(preData, cid)) {
          // ★★TD-20261213-V19SCOPE-P2B（W-3 · 甲案）：**段 5 续期显式化** ——
          //   住场锚的"恰好一辰"由这里**显式**写成 `scopeHoldChen = chenIndex(H) + 1`
          //   （与续期同一个 `$set`·W-1），不再依赖段 5 在 `advance` 后那次 `touchInteraction(新辰)`。
          //   · 辰缺（`chenIndex(H) == null`）⇒ **不写 hold**（保留 P2a 现状，探针照旧、持到=-）。
          const h = _chenIndexOf(H);
          const holdChen = (h == null) ? null : h + 1;
          const touched = await _touch({ saveId, characterId: cid, gameTime: H, holdChen });
          // ★W-5（P3-F-1）：`持到=` 只按 `_touch` **实际成功**填值（写失败/抛 ⇒ 持到=- + 原因=持锚写失败）
          const holdOut = _holdOutcome(holdChen, touched);
          emit(cid, {
            inNow: '是',
            inNext: '否',
            result: RESULT.STAY_ANCHOR,
            anchor: '保留',
            reason: holdOut.reason,
            holdChen: holdOut.holdChen,
            judge: stayJudge,
            source: inSource
          });
        } else {
          // 第五支：锚不在 ⇒ 先在落位置写口**新立**锚，再写 hold。
          // ★★令 §二 W-3（2026-12-13 补正）：住场锚的「保留」与「新立」两支**都必须写 hold**
          //    —— 新立支先 `_establish`（造出位移记录，`touchInteraction` 才有可续之物）
          //    再 `_touch(H, {holdChen})`；"多一次写"只发生在**档内无锚**的罕见支，**不得省 hold**
          //    （省了就退化成"新立支仍隐性依赖段 5"）。
          const ok = await _establish({ saveId, characterId: cid, sceneId: scene, gameTime: H });
          const hN = _chenIndexOf(H);
          const holdChenN = (hN == null) ? null : hN + 1;
          const touchedN = ok ? await _touch({ saveId, characterId: cid, gameTime: H, holdChen: holdChenN }) : false;
          // ★W-5：新立成功也只在**真的写进 hold** 时才报 `持到=`；新立失败 ⇒ 原因=写失败 / 持到=-
          const holdOutN = ok ? _holdOutcome(holdChenN, touchedN) : { holdChen: null, reason: '写失败' };
          emit(cid, {
            inNow: '是',
            inNext: '否',
            result: RESULT.STAY_ANCHOR,
            anchor: ok ? '新立' : '保留',
            reason: holdOutN.reason,
            holdChen: holdOutN.holdChen,
            judge: stayJudge,
            source: inSource
          });
        }
      } catch (e) {
        // 单角色异常：不盲解除（令 §十一-3），下一次入口的 releaseIfNoInteraction 兜底
        _warn(`兑现单角色异常（保留锚）角色=${cid}: ${e && e.message}`);
        emit(cid, { result: RESULT.ERROR_KEEP, anchor: '保留', reason: '异常', judgeReason: '异常' });
      }
    }
  } catch (e) {
    // 整段异常：永不抛穿（埋点/写面都已被内层兜住；此处只兜剩余）
    _warn(`兑现整段异常（不阻断封珠）: ${e && e.message}`);
  }
  return { results, toSceneByChar };
}

module.exports = {
  ENV_KEY,
  RESULT,
  isEnabled,
  anchorOnOpen,
  anchorLateJoin,
  settle
};
