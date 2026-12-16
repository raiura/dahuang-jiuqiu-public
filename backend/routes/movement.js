const express = require('express');
const router = express.Router();
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const PlayerMovementBeadService = require('../services/playerMovementBeadService');
// ★T-10 / G3：行程回看**单读口**（路由只校验/转调，不写查询逻辑）
const MovementBeadService = require('../services/movementBeadService');
// ★TD-20261019-MOVEFLOW-NARRATIVE P2：移动珠"血肉"（偶数息 AI 叙事）。
//   ★**只由路由层接**：`userId` 只有这里拿得到（服务层的 `playerId` 是玩家实体 id，不是登录身份）。
const MovementNarrative = require('../services/movementNarrative');
const DialogueBeadService = require('../services/dialogueBeadService');
// ★2b3（P3 B-3）：能力决策单口（路由先决策，再建上下文/给 generateFn，均复用同一 decision）
const CapabilityGate = require('../services/aiCapabilityGate');
// ★T4/INV-1：**一辰一展开态** 跨域准入闸 + 唯一读口（单模块；四入口各接一次）
const CrossDomainGuard = require('../services/crossDomainGuard');
const { UserSave, ChronicleV2 } = require('../models');
// ★S1（TD-20260916-COMPANION-FIX·U-8）：NPC 位置权威（同行位移）**唯一口径**
const PositionAuthority = require('../services/characterPositionAuthority');
// ★A-13 刀二（甲）：跨珠来路唯一读口（账本读侧已有 readLastJourney，路由只调用、不写查询）
const NarrativeLedger = require('../services/narrativeLedger');
// ★★V-22d（`TD-20261214-V22D-INVITEGATE`）：DLGLOCK「对话中锁移动/推时」的**唯一前置闸**——
//   与 `/move`（`routes/userSaves.js`）、`/time` 共用**同一函数**（令：不新造第二套判据）。
const { assertNoOpenDialogueForMoveTime } = require('../services/dialogueMoveTimeLockGate');

/**
 * ★★V-27 K-4（`TD-20261214-V27-INVITEREG`）：`邀请-接续` 探针（**只读不写**、失败静默）。
 *
 * 行格式：`邀请-接续 幕间=<resolved|awaiting_choice|-> 选择=<follow|stay> 移动珠=<entryId|-> 到达=<是|否|->`
 *   · 幕间 = 幕间状态（`resolved` 优先；无幕间 `-`）；本针的"接续"= 她邀你 → 玩家选择 → 移动珠 → 到达；
 *   · 选择 = 玩家选择（`follow` / `stay`）；
 *   · 移动珠 = 同行移动珠 entryId（无珠 `-`）；
 *   · 到达 = 本读数时移动珠是否已抵达封珠（已封 `是` / 未封 `否` / 无珠 `-`）。
 *   · 交互态 follow 会在**交接（/respond，未抵达）**与**抵达（/advance，arrivalSealed）**各打一行；
 *     一次生成通道 follow 在 `/respond` 打一行（到达=是）；stay 打一行（移动珠=- 到达=-）。
 *   · 与既有 `邀请-*` 针同闸：`DIALOGUE_INVITE=off` ⇒ 本针不打（off 零邀请针口径逐字保留）。
 *   · 埋点失败静默，绝不阻断主链；本函数不改任何业务状态。
 */
function emitInviteContinuationProbe({
  interlude = null, resolved = false, choice = '', movementBead = null, arrived = false
} = {}) {
  try {
    let inviteOn = false;
    try { inviteOn = require('../services/inviteMarker').isEnabled(); } catch (_) { inviteOn = false; }
    if (!inviteOn) return;
    const status = resolved ? 'resolved'
      : (interlude && interlude.status ? String(interlude.status) : '-');
    const beadId = (movementBead && movementBead.entryId) ? String(movementBead.entryId) : '-';
    const arrivedLabel = arrived === true ? '是' : (beadId !== '-' ? '否' : '-');
    require('../utils/probeLogger').probe('邀请-接续',
      `幕间=${status} 选择=${choice || '-'} 移动珠=${beadId} 到达=${arrivedLabel}`);
  } catch (_) { /* 埋点静默：探针不是业务 */ }
}

/**
 * TD-20260915-PLAYERMOVEMENT · 玩家移动辰珠「同行」接口（弹出对话框 = 驱动接口）
 *
 * 雷 2026-09-15 定音 D-2：「学习 agent 里弹出对话框选择的思路……其本质就是要驱动我们的接口。」
 * 前端弹出对话框只是呈现选项，逻辑全在本接口（NPC 判定由角色日程 + 关系动态层承担）。
 *
 *   POST /api/movement/invite   玩家主动：邀请 NPC 同行
 *   POST /api/movement/respond  NPC 主动：玩家回应（跟 / 不跟 / 自定义）
 */

/**
 * TD-20260915-MOVEMENT-UI S2-3（`/respond` 自解析）+ TD-20260916-MOVEMENT-TRUST S4 三修：
 *
 * 自解析口径 = 该 save 内**最近一颗** `eventType='dialogue'` · `vrc.dialogue_meta.phase='closed'` ·
 * `vrc.dialogue_meta.pendingDestination.sceneId` 非空的对话珠。
 * 显式传入 `dialogueBeadId` 时**行为不变**（向后兼容·仍按 entryId 精确定位）。
 *
 * ★★时间窗口径 = **游戏时间轴**（珠 `spacetime` 与存档 `worldState.gameTime` 之差）：
 *   雷定音：「我们珠子里算的是游戏的时间线，不是现实时间」。
 *
 * ★N16（批三 S4·去影子权威）：辰↔年换算**只引权威派生量** `LAYER_SPAN_YEARS.hour`
 *   （`config/time-hierarchy.js` 由换算常量派生·唯一一份），**不再内联第二份表达式**。
 *   ★P2-C（P1 行4）：换算与查询**都已迁入 `DialogueBeadService`**（单一权威），
 *     本路由只保留窗口常量/测试注入与别名导出（兼容旧调用方）。
 *
 * ★N15（批三 S4·安全超集）：**不再用现实时间做候选集下界** ——
 *   封珠后挂机 >7 现实天而游戏时间未推进时，`delta=0` 本该命中却被 `createdAt` 下界滤掉。
 *   改为：查询条件只留**游戏时间轴上单调可分**的字段（`spacetime` 的层级键 + `saveId` + `phase`），
 *   排序仍用 `spacetime` 的降序（游戏轴），`limit` 兜住扫描量。
 *   ★排序**由索引序提供**（N29 回核·原注释是未核实的性能声明）：
 *     专用索引 `pendingDest_resolve_spacetime_desc`（saveId+eventType+phase 等值前缀 ＋ spacetime 八段降序）
 *     ⇒ `explain('queryPlanner')` 阶段链 `["LIMIT","FETCH","IXSCAN"]`（**无 SORT**）；
 *       无该索引时 `["SORT","FETCH","IXSCAN"]`（内存排序）。
 *
 * ★N14（批三 S4·不可从 HTTP 解除窗口）：`sinceHours/sinceMinutes` **移出 `req.body`**。
 *   测试注入走**显式通道**：`__setResolveWindowOverrideForTest()`（同步、非 HTTP，仅测试代码可调）。
 */
const RESPOND_RESOLVE_WINDOW_HOURS = 1;      // = 1 辰（施工令 §四-3「≤1 辰内」）
const RESPOND_RESOLVE_CANDIDATE_LIMIT = 200; // 游戏轴降序扫描上限（安全超集·非窗内判定）

/**
 * ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-3 · `/advance` 玩家输入的**归一处**（本批唯一 HTTP 校验点）
 *
 * 做了什么：把 `req.body.playerInput` 折成三种结局 ——
 *   · `{value:null}`：没传 / null / 空串 / 纯空白 ⇒ **沉默**（后续不写 `[玩家]` 段、不参与余气）；
 *   · `{value:'原话'}`：合法字符串 ⇒ 去首尾空白、把换行压成空格后下传；
 *   · `{error:'…'}`：类型不对或超长 ⇒ 路由回 400，**不进服务层**（不生成、不落库）。
 *
 * 为什么**空白串视同 null**（雷 §14.2-2「玩家不回应 ⇒ 让 AI 自己继续往下写」）：
 *   前端很可能把输入框里的空格/换行原样发上来；若当成"玩家说了空话"，AI 会得到
 *   一个空的 `[玩家]` 段（或一句"（无）"），反而打断"沉默=继续"。
 *
 * ★为什么**超长拒绝**而不是静默截断：截断会让玩家看见自己发出去的全句、AI 只回应
 *   前 N 字 —— 那是谎报"收到了"。拒绝能让前端明确提示"太长"，玩家自己删短。
 *   ★上限**不在本函数写死**：每次调用现读 `MovementNarrative.MOVEFLOW_AI.PLAYER_INPUT_MAX_CHARS`
 *   （`MOVEFLOW_AI_PLAYER_INPUT_MAX_CHARS` 可覆盖）。★为什么不在模块顶部抄成一个数：
 *   那会让"常量块里的值"与"这里实际生效的值"脱钩，P7 锚（改常量 ⇒ 行为变）就不再是
 *   机械可验的；现读一整行，代价可忽略。
 *
 * ★为什么**类型必须显式校验**：`String(123)` / `String({})` 都会"成功"并变成一段
 *   玩家没说过的话（`[object Object]` 进 prompt 更糟）。JSON body 里 `playerInput`
 *   只允许字符串或 null/缺省；数字/数组/对象一律 400，由前端修正。
 *
 * ★为什么在这里把**换行压成空格**：`[玩家]` 是"一行一段"的 prompt 行；自由输入里的
 *   换行轻则破坏版式，重则能伪造出 `[收束指令]` 之类的段（提示词注入）。压行发生在
 *   **入口这一处**，服务与 prompt 侧拿到的都是同一句（`buildSegmentPromptContext`
 *   再压一次是同规则的幂等防御，不是第二种格式）。
 *
 * @param {*} raw - `req.body.playerInput`（任意形状）
 * @returns {{value:string|null, error:string|null}}
 */
function normalizePlayerInput(raw) {
  if (raw === undefined || raw === null) return { value: null, error: null };
  if (typeof raw !== 'string') {
    return { value: null, error: 'playerInput 必须是字符串（或 null/缺省）' };
  }
  const text = raw.replace(/\s*\n+\s*/g, ' ').trim();
  if (!text) return { value: null, error: null };
  const maxChars = Number(MovementNarrative.MOVEFLOW_AI.PLAYER_INPUT_MAX_CHARS);
  if (Number.isFinite(maxChars) && maxChars > 0 && text.length > maxChars) {
    return { value: null, error: `playerInput 过长（${text.length} 字，上限 ${maxChars} 字）` };
  }
  return { value: text, error: null };
}

/**
 * ★N14：**测试专用**窗口注入通道（非 HTTP·非生产语义）
 * 生产路径恒读常量；仅当测试代码显式调用本函数时才生效。
 * @type {{windowHours:number|null, limit:number|null}}
 */
const resolveWindowOverrideForTest = { windowHours: null, limit: null };

/** ★N14：测试注入入口（仅供 backend/tests 调用·HTTP 无法触达） */
function __setResolveWindowOverrideForTest(override = null) {
  resolveWindowOverrideForTest.windowHours = Number.isFinite(Number(override?.windowHours)) && Number(override.windowHours) > 0
    ? Number(override.windowHours) : null;
  resolveWindowOverrideForTest.limit = Number.isFinite(Number(override?.limit)) && Number(override.limit) > 0
    ? Number(override.limit) : null;
}

/** 生产实际生效的窗口辰数（测试覆盖优先·缺省常量） */
function effectiveWindowHours() {
  return resolveWindowOverrideForTest.windowHours || RESPOND_RESOLVE_WINDOW_HOURS;
}

/**
 * 游戏时间差（单位：辰）—— ★P2-C（P1 行4）：实现已迁入 `DialogueBeadService`（单一权威），
 * 本函数只作**向后兼容别名**（既有测试/调用方仍可 `require('../routes/movement').gameHoursBetween`）。
 * ★N16：除数 = `1 / LAYER_SPAN_YEARS.hour`（权威派生量），不再内联 `12×30×12`。
 */
function gameHoursBetween(laterTime, earlierTime) {
  return DialogueBeadService.gameHoursBetween(laterTime, earlierTime);
}

/**
 * 自解析「最近的、带去向意向的已封对话珠」
 * ★P2-C（P1 行4）：**查询已迁入 `DialogueBeadService.resolvePendingDestinationDialogueBead`**；
 *   本路由只传窗口/上限（常量与测试注入仍归路由），不再出现 `ChronicleV2.find`（反事实锚）。
 *
 * @param {Object} params
 * @param {string} params.gameId
 * @param {string} params.saveId
 * @param {Object} params.gameTime 存档当前游戏时间（窗口基准·必需）
 * @returns {Promise<Object|null>} ChronicleV2 lean 文档；解析不到返回 null（调用方回 409）
 */
async function resolvePendingDestinationDialogueBead({ gameId, saveId, gameTime } = {}) {
  if (!gameId || !saveId) return null;
  return DialogueBeadService.resolvePendingDestinationDialogueBead({
    gameId,
    saveId,
    gameTime,
    windowHours: effectiveWindowHours(),
    limit: resolveWindowOverrideForTest.limit || RESPOND_RESOLVE_CANDIDATE_LIMIT
  });
}

/**
 * ★S2（批三）· 纳象透传：从**既有落库产物**取初息纳象，**不重算、不二次召回**
 *
 * 真源（批一写入）：`bead.metadata.resonance` / `bead.metadata.initialHexagram`；
 * 兜底读同一产物：`bead.metadata.breathSecurity[0].resonance`（初息安检记录）。
 * 读不到 ⇒ 返回空值（前端走"此辰无共振可取"分支·**不编 0/占位**）。
 *
 * @param {Object|null} bead createCompanionMovement 的返回（含 metadata）
 * @returns {{initialHexagram:string, resonance:Array, resonanceCount:number}}
 */
function projectNaxiang(bead) {
  const meta = bead?.metadata || bead?.movementMeta?.metadata || null;
  if (!meta) return { initialHexagram: '', resonance: [], resonanceCount: 0 };

  const first = Array.isArray(meta.breathSecurity) ? meta.breathSecurity[0] : null;
  const rawResonance = Array.isArray(meta.resonance) ? meta.resonance
    : (first && Array.isArray(first.resonance) ? first.resonance : []);

  // 只做**形状投影**（summary/hexagram/score），不改写、不补造
  const resonance = rawResonance
    .filter(Boolean)
    .map(r => ({
      summary: r.summary || r.entryId || '',
      hexagram: r.hexagram || '',
      score: typeof r.score === 'number' ? r.score : null
    }));

  return {
    initialHexagram: meta.initialHexagram || first?.initialHexagram || '',
    resonance,
    resonanceCount: resonance.length
  };
}

/**
 * ★S2 统一回包形状（invite / respond 共用一处，防两处漂移）
 * ★S1：`deduped` 让前端可辨"同一请求已落过珠"
 *
 * ★★TD-20261018-MOVESTATE #4（P3 实测）：凝缩态回包必须透传**过渡文本与宿主**。
 *
 * 为什么：凝缩态**不建珠**（`元册 21:135`）⇒ 回包里 `entryId=null`，过渡文本只存在于
 * service 的返回值里。旧版本这里只挑 `entryId/breathCount/...` 四个字段 ⇒ `transitionText`
 * 在这一层被**静默丢弃**，前端拿到 `bead:null 语义的空壳`，连"一行过渡"都无从渲染。
 *
 * ★只做**形状投影**：`condensed/appendedTo/appended/transitionText` 一律原样取自 service，
 * 不重算、不补造（缺省即 `false/null/''`，前端可如实呈现"此辰无附言"）。
 */
function buildBeadPayload(bead) {
  if (!bead) return null;
  const naxiang = projectNaxiang(bead);
  const mm = bead.movementMeta || {};
  return {
    entryId: bead.entryId || null,
    breathCount: mm.breathCount || 0,
    isIncomplete: mm.isIncomplete || false,
    participants: mm.participants || [],
    // ★S2 纳象透传（只读既有落库产物）
    initialHexagram: naxiang.initialHexagram,
    resonance: naxiang.resonance,
    resonanceCount: naxiang.resonanceCount,
    // ★#4 凝缩态透传：宿主珠在哪、附言是什么、这次到底落没落
    condensed: bead.condensed === true,
    appended: bead.appended === true,
    appendedTo: bead.appendedTo || null,
    transitionText: typeof bead.transitionText === 'string' ? bead.transitionText : '',
    // 宿主珠的象态读数（breathCount 已在上方；这里补"是不是凝缩 / 从哪到哪"）
    movementMeta: {
      isCondensed: mm.isCondensed === true,
      startScene: mm.startScene || '',
      endScene: mm.endScene || ''
    }
    // ★★这里**刻意不加**交互通道的字段（movementPhase/canEnd/segments）：
    //   本函数是 `/invite` `/respond` 共用的**旧形状**，`movement-respond-self-resolve.test.js:710`
    //   用 `toEqual` **逐字钉住**了它（多一个键就红）。
    //   ⇒ 交互通道的读数由 `buildInteractivePayload` 单独给（`/open` 放在 `interactive` 键里）。
    //   ★被放弃的方案：把三格塞进这里 —— 那要么改旧锚（降低"B8 未被破坏"的独立性），
    //     要么让旧锚从此用 `toMatchObject` 松掉（形状守门人失效）。
  };
}

/**
 * ★C1 · 段级 speaker 的**回包形状**（唯一归一处）。
 *
 * 做了什么：把落库段（`movementMeta.segments[]`）的 `speakerId/speakerName/emotion/parts`
 *   归一成回包形状；**旧珠没有 speaker（读回 undefined / 历史空串）⇒ `speakerId` 回 `null`、
 *   `speakerName` 按 `旁白` 兜底**。
 * 为什么在路由层兜底（而不是只靠前端）：回包是前后端的**契约面**，形状必须恒在——
 *   前端不必写"判 undefined"，日志/探针也拿得到同一个值（判例：形状钉 + 往返锚）。
 * ★INV-3/T1b：旁白 `speakerId` = **null**（不再用空串冒充）；`null` 与"历史空串"在回包上
 *   一律归一成 `null`。★前端容忍层：`movementPartList`/`flattenMovementVRC` 仍以 `||` 归一
 *   （null→''），那只是**呈现层容忍**，不是判据（旁白判定读 `speakerName === '旁白'`）。
 * 为什么兜底成 `旁白` 而不是"猜同行者"：旧珠只有一整段文本，**没有任何可归属信息**；
 *   猜成同行者会把旁白当角色语音念（正是本批要修的错；旧 `dispatchMovementVoice`
 *   头注里"emotion 为什么传空串"那段自承过这件事）。
 * ★旧珠的 `parts` ⇒ `[]`（不是补一段假旁白）：消费端按"只有 text"走旧路径，内容不丢。
 */
function _segmentSpeakerShape(seg) {
  const s = (seg && typeof seg === 'object') ? seg : {};
  const parts = Array.isArray(s.parts)
    ? s.parts.map(p => ({
      speakerId: p && p.speakerId ? String(p.speakerId) : null,
      speakerName: p && p.speakerName ? String(p.speakerName) : '旁白',
      emotion: p && p.emotion ? String(p.emotion) : '',
      text: p && typeof p.text === 'string' ? p.text : ''
    })).filter(p => p.text)
    : [];
  return {
    // ★INV-3/T1b：空 / undefined / 历史空串 ⇒ null（旁白），禁止空串冒充
    speakerId: s.speakerId ? String(s.speakerId) : null,
    // ★空 / undefined ⇒ 旁白（旧珠、模板息、规则息都是"没有具体说话人"）
    speakerName: s.speakerName ? String(s.speakerName) : '旁白',
    emotion: s.emotion ? String(s.emotion) : '',
    parts
  };
}

/**
 * ★C1 · 回包里的"一段"（本息 / 全段落 / 安检息**共用同一形状**）。
 * 为什么抽出来：本批之前同一组 `breathIndex/phase/text/semanticTag/tagConfidence`
 * 在三处各写一遍（★以下都是**改动前**行号：`:297-310` 的 segment 与 fallback、
 * `:327` checkpoint、`:335` segments；`buildInteractivePayload` 现已整体下移）；
 * 这次三处都要加 speaker —— 再三份手抄就是"改一处漏两处"的经典现场。
 * ★顺序不变（既有键在前，新增 speaker 四格在后）：旧消费方按名取键，不按位置。
 */
function _segmentView(s) {
  const src = (s && typeof s === 'object') ? s : {};
  return {
    breathIndex: src.breathIndex,
    phase: src.phase,
    text: src.text,
    semanticTag: src.semanticTag || '',
    tagConfidence: src.tagConfidence,
    ..._segmentSpeakerShape(src)
  };
}

/**
 * ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-1 · 交互通道的统一回包（`/open` `/advance` 共用）
 *
 * 做了什么：把 `openMovementBead` / `advanceMovementBead` 的返回压成前端真需要的那几格：
 *   本息（刚写的这一段）、全段落（≤9 段，整条路可重绘）、进度（第几成）、能否结束。
 *
 * ★为什么**不**复用 `buildBeadPayload`：那个形状是给"一次生成"的（凝缩/纳象/幂等），
 *   而交互通道多出三样它没有的东西（本息、progress、canEnd 的**来源**）。
 *   硬塞进一个函数会让 `/invite` 的回包长出一堆对它有意义的空壳字段（伪形状）。
 *   ★但两者**共用** `participants/entryId/breathCount` 的取名口径（同名同义）。
 *
 * ★为什么把 `segments` 全给（而不是只给本息）：≤9 段、每段 ≤220 字，回包 <2KB；
 *   而"只给本息"会迫使前端自己累积数组（= 前端也要维护一份息序，B1 的"每次只 +1"
 *   就成了两份实现）。★被放弃的方案：只回 `segment` —— 省几 KB，换前端状态机。
 */
function buildInteractivePayload(result) {
  // ★两种入参形状都收住（**不**让路由层去拼一个假的 result 对象）：
  //   · `advanceMovementBead` 回 `{bead, segment, segments, checkpoint, beat, breathCount, progress, ...}`；
  //   · ★P2-b 起 `openMovementBead` 回**同一套键**（开程也落一拍：第 1 息安检 + 第 2 息 AI），
  //     外加珠本身的字段（`entryId/movementMeta/...`）。
  //   ★被放弃的方案：在 `/open` 里手工拼 `{bead: opened, segment: opened.movementMeta.segments[0]…}`
  //   —— 拼出来的字段名就是**第二份实现**（将来改键名要改两处）。
  //   ★P2-b 之前 `/open` 只回珠本身，本函数靠"无 `result.segment` ⇒ 回落 `segs[0]`"兜住；
  //     那条兜底**保留**（旧珠/旧服务版本仍走它），但**生产路径不再依赖它**：
  //     开程的 `segment` 现在由服务层明确指向**第 2 息**（否则首屏会回落成安检息 ⇒ 空白）。
  const isWrapped = !!(result && result.bead && typeof result.bead === 'object');
  const bead = (isWrapped ? result.bead : result) || {};
  const mm = bead.movementMeta || {};
  const segs = Array.isArray(mm.segments) ? mm.segments : [];
  return {
    entryId: bead.entryId || null,
    breathCount: result.breathCount != null ? result.breathCount : (mm.breathCount || 0),
    maxBreaths: result.maxBreaths != null ? result.maxBreaths : (mm.maxBreaths || 0),
    movementPhase: result.movementPhase || (bead.metadata && bead.metadata.movementPhase) || null,
    canEnd: result.canEnd === true,
    isIncomplete: mm.isIncomplete === true,
    ended: result.ended === true,
    // ★G2 B：本拍是否抵达封珠。服务层在 `advanceMovementBead`/`endMovementBead` 里已算好；
    //   路由必须显式透出（否则前端只能从 `movementPhase==='closed'` 反推，
    //   "玩家中途结束"与"抵达封珠"又混成一种 —— 本回包就是唯一契约面）。
    arrived: result.arrived === true,
    // ★A-10：最后一拍的输入是否已存成"落地后便签"（前端据此换提示文案，不再说"没写进"）
    pendingUtterance: result.pendingUtterance === true,
    participants: mm.participants || [],
    // ★乙-3：本格 = **本次请求提交的**玩家原话（已归一）；沉默 ⇒ null。
    //   ★为什么回显"提交的"而不是"本息实际用到的"：后者可能是上一息顺延来的，
    //     回显它会让前端误以为这次又发了一遍。
    //   ★"用在哪一息"（`consumedAtBreath`）**不在本回包里**：本形状是乙-1 定的旧交互
    //     形状，本批不扩键（扩了要同步前端契约与锚）。它落在
    //     `metadata.playerInputTurn` + `playermove-advance` probe 上，供实测/观测台复查；
    //     若前端需要即时显示"这句被顺延了"，下一批再在本回包加一格（另配锚）。
    playerInput: result.playerInput == null ? null : String(result.playerInput),
    // 本息（本次请求写进去的那一段；`/open` 时 = **本拍末息** = 第 2 息 AI 回应）
    // ★★P2 补丁（一拍合并）：`segment` = **本拍末息** —— 合并时它就是 AI 回应（偶数息），
    //   前端直接铺它即可（"点一次继续、看到的是 AI 对我这句话的回应"，不再是验象）。
    //   ★安检息不丢：`checkpoint` 给同拍的安检段，`segments`（下方，整条路）也含它。
    // ★C1：`segment` 补 speaker 四格（speakerName/speakerId/emotion/parts）——
    //   前端「本息」按 speaker 渲染与配音都读它；旧珠没有 ⇒ `旁白`（见 `_segmentSpeakerShape`）。
    segment: result.segment ? _segmentView(result.segment) : (segs.length ? _segmentView(segs[0]) : null),
    // ★P2：本拍产了哪几息（合并 = 两息，如 [1,2] / [3,4]；不合并 = 一息）。
    //   ★`(result.beat || null)` 缺省时（旧服务版本/旧调用方）⇒ 用 segment 的息号兜一格，
    //     形状恒在（前端不必判 undefined）。
    beat: result.beat ? {
      merged: result.beat.merged === true,
      breathIndexes: Array.isArray(result.beat.breathIndexes) ? result.beat.breathIndexes.slice() : []
    } : {
      merged: false,
      // ★兜底：`result` 没有 `segment`（旧服务版本的 `/open`）⇒ 首息就是本拍的唯一一段
      breathIndexes: result.segment
        ? [result.segment.breathIndex]
        : (segs.length ? [segs[0].breathIndex] : [])
    },
    // ★P2：合并时的**安检息**（同拍奇数息）；未合并/无 ⇒ null。
    //   ★它与 `segment` **不是**二选一：segment 是"玩家该看到的那一段"，
    //     checkpoint 是"同一拍里发生过的验象"（可折叠展示，信息不丢）。
    checkpoint: result.checkpoint ? _segmentView(result.checkpoint) : null,
    // 全段落（前端整条路重绘用；顺序 = 息序）
    segments: segs.map(s => _segmentView(s)),
    progress: result.progress ? {
      index: result.progress.index,
      total: result.progress.total,
      remaining: result.progress.remaining,
      positionText: result.progress.positionText,
      // ★P2（问题#2）：越过估算后 `total` 报的是**实际息号**（6/6），这两个读数
      //   让前端能画"6/5·已逾估算"而不再自相矛盾（本批不动前端，只把料给足）。
      //   ★缺省时给 null/false（`/open` 与未越界时形状恒在，前端不必判 undefined）。
      plannedBreaths: result.progress.plannedBreaths != null ? result.progress.plannedBreaths : null,
      beyondEstimate: result.progress.beyondEstimate === true
    } : null
  };
}

/**
 * ★乙-1 · 服务层错误 → HTTP 的**唯一**映射处
 *
 * 做什么：服务层抛的错带 `httpStatus`/`code`（见 `PlayerMovementBeadService._movementError`），
 *   路由**只翻译、不重判**。
 * ★为什么不让各端点各写一遍 `if (code === ...) return 409`：那会让"同一个错误码对应哪个
 *   HTTP 状态"散在 N 处（本仓判例㉑ 的反面）。★也不在路由里抛：路由的职责是"把结果变成响应"。
 */
function handleInteractiveError(res, error) {
  const status = Number(error && error.httpStatus) || 500;
  const message = (error && error.message) || '移动推进失败';
  if (status >= 500) Logger.error('[Movement] 交互通道失败:', error);
  const extra = {};
  if (error && error.code) extra.code = error.code;
  // ★凝缩态是**可判的常态**（不是故障）：把 `condensed:true` 交给前端 ⇒ 前端可回落到 `/invite`
  if (error && error.condensed) extra.condensed = true;
  return ResponseUtil.error(res, message, status, Object.keys(extra).length ? extra : null);
}


/**
 * @POST /api/movement/invite
 * 玩家主动邀请 NPC 同行 → NPC 判定（同意/拒绝/反问）→ 同意则生成同行移动辰珠
 * Body: { saveId, characterId, destination, customText?, clientRequestId? }
 *   ★S1（批三）：`clientRequestId` 可选 —— 同 key 第二次 ⇒ 取回既有珠（`deduped:true`）
 */
router.post('/invite', async (req, res) => {
  try {
    const { saveId, characterId, destination, customText, clientRequestId } = req.body || {};
    const userId = req.userId;

    if (!saveId || !characterId || !destination) {
      return ResponseUtil.error(res, 'saveId、characterId、destination 为必填参数', 400);
    }
    if (!userId) {
      return ResponseUtil.error(res, '未登录', 401);
    }

    const save = await UserSave.findById(saveId).lean();
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    const gameId = save.gameId;
    const worldState = save?.data?.worldState || {};
    const gameTime = worldState.gameTime || null;
    const fromScene = worldState.currentLocation || '';

    if (!fromScene) {
      return ResponseUtil.error(res, '存档缺少当前位置（worldState.currentLocation）', 409);
    }
    if (fromScene === destination) {
      return ResponseUtil.error(res, '目的地与当前位置相同', 400);
    }

    // ★★V-22d（`TD-20261214-V22D-INVITEGATE` · `INV-20261214-DLG-MOVETIME`）：
    //   **对话展开中锁住「邀约同行」**——与 `/move`、`/time` 同一条门（同一函数/同一 code，不新造判据）。
    //   · 为什么要有：本路由原接 `allowHandover:true`（对话→路上的**同请求交接**）⇒ 对话上仍有 open 珠时，
    //     玩家选「邀 X 同行」能直接打进来，绕过 DLGLOCK；而新前端「结束并前往」必须先跑收束轮封珠再开弹窗。
    //   · 位次：所有权读（上方 save）之后、`CrossDomainGuard` 与 `releaseIfNoInteraction` 等**任何副作用之前**；
    //     open 对话 ⇒ 409 `DIALOGUE_OPEN_EXISTS`（`/move`、`/time` 同值），不建珠/不封珠/不写库。
    //   · fail-open：判据/查询失败 ⇒ 放行 + 探针（与 `/move`、`/time` 同纪律，见共用闸函数头）。
    {
      const dlgGate = await assertNoOpenDialogueForMoveTime({ entry: 'invite', gameId, saveId });
      if (!dlgGate.ok) {
        return ResponseUtil.error(res, dlgGate.message, 409, { code: dlgGate.code, intent: 'invite' });
      }
    }

    // ★T4/INV-1：跨域准入闸（`/invite` = 路上展开；允许"对话→路上"同请求交接，因为本请求稍后会封珠）。
    const crossGateInvite = await CrossDomainGuard.assertEntry({
      gameId, saveId, intent: 'invite', allowHandover: true
    });
    if (!crossGateInvite.ok) {
      return ResponseUtil.error(res, crossGateInvite.message, crossGateInvite.status, {
        code: crossGateInvite.code,
        intent: 'invite',
        domain: crossGateInvite.expansion ? crossGateInvite.expansion.domain : null,
        beadId: crossGateInvite.expansion ? crossGateInvite.expansion.beadId : null
      });
    }

    // ★★D-6（TD-20261026-D6）：「去哪儿」只收地点（域=有子节点，不能作移动目标）。
    //   判据单口 = SceneTopologyService.assertPlaceTarget；闸位在任何**副作用**之前
    //   （跨域闸是只读判定，可先走；releaseIfNoInteraction 才是副作用）。
    {
      const SceneTopologyService = require('../services/sceneTopologyService');
      const placeCheck = (typeof SceneTopologyService.assertPlaceTarget === 'function')
        ? await SceneTopologyService.assertPlaceTarget({ gameId, sceneId: destination })
        : { ok: true, reason: 'place', sceneName: '' };   // 测试桩缺方法 ⇒ 跳过（生产恒有）
      if (!placeCheck.ok) {
        try {
          const { probe } = require('../utils/probeLogger');
          probe('D6-去向-拒绝', `入口=invite 档=${String(saveId).slice(-8)} 目标=${destination}`
            + ` 名称=${placeCheck.sceneName || '-'} 原因=${placeCheck.reason}`);
        } catch (_) { /* 埋点静默 */ }
        if (placeCheck.reason === 'check-error') {
          return ResponseUtil.error(res, '目的地校验失败，请稍后重试', 503);
        }
        return ResponseUtil.error(res, '目的地不是可站立的地点（“域”不能作为移动目标，请选择域内具体场景）', 400, {
          code: 'TARGET_NOT_PLACE',
          reason: placeCheck.reason
        });
      }
    }

    // ★★§九（第二版模型·雷 2026-09-16 定音）：**进入新场景时**判定随行是否解除 ——
    //   「玩家没有打招呼直接离开了 ⇒ NPC 回归自己的日程」＝本辰内与她**无互动**即解除（有互动则续行）。
    //   ★**不引入任何时限常量**（雷明确否决"物理红线"）· 解除/保留**均留痕**（雷定音：静默降级禁止）。
    try { await PositionAuthority.releaseIfNoInteraction({ saveId, gameTime }); }
    catch (e) { Logger.warn('[Movement] 随行解除判定失败（不阻断移动）:', e.message); }

    // NPC 判定（角色日程 + 关系动态层）
    const judge = await PlayerMovementBeadService.judgeInvitation({
      gameId, saveId, characterId, destination, customText
    });

    try {
      const { probe } = require('../utils/probeLogger');
      probe('playermove-invite-judge', `判定=${judge.decision} 由=${judge.reason} 档=${String(saveId).slice(-8)} NPC=${characterId} 目的=${destination}`);
    } catch (_) { /* 埋点静默 */ }

    if (judge.decision !== PlayerMovementBeadService.COMPANION_DECISION.AGREE) {
      // 拒绝 / 反问：弹出对话框显示回应与选项，不产生移动珠
      return ResponseUtil.success(res, {
        decision: judge.decision,
        response: judge.response,
        options: judge.options
      });
    }

    // 同意 → 生成同行移动辰珠（息间余气变化律展开；落库失败走 #5b 补偿降级写）
    // ★S1：带 `clientRequestId` ⇒ 同 key 第二次请求直接取回既有珠（不重复造、不重复迁位置）
    // ★★S1②（U-8）：**同行珠的起点取 NPC 位置权威**（位移 > 日程解算 > 玩家位置兜底）——
    //   旧病：无条件用玩家位置 ⇒ NPC 侧路径张冠李戴（她从里屋出发，不是从玩家所在的中庭）。
    const npcFromScene = await PositionAuthority.resolveNpcFromScene({
      saveData: save.data, characterId, gameId, saveId, gameTime, fallback: fromScene,
      wantEnroute: true          // ★S4 件B：在途可见（观测；行为不变·候 S4b）
    });
    if (PositionAuthority.isEnroute(npcFromScene)) { try { require('../utils/probeLogger').probe('同行-起点', '在途（暂按 fromScene 兜底·候 S4b）'); } catch (_) { /* 埋点静默 */ } }
    // 她**已在目的地** ⇒ 无可走之路：退回玩家位置（避免 from===to 的空路径珠）
    const beadFromScene = (npcFromScene && npcFromScene !== destination) ? npcFromScene : fromScene;

    // ══════════════════════════════════════════════════════════════════════════
    // ★★TD-20261019-MOVEFLOW-NARRATIVE P2 · 接 `generateFn`（"接上活水"）
    //
    // 做了什么：给偶数息（生成点）传一个 AI 叙事函数，让 5 息里那 2 个"生成点"真由 AI 写。
    // 为什么在这里接：`createCompanionMovement` 早已留好 `generateFn` 形参，
    //   全仓**只有两个生产调用方**（本处 `/invite` 与下面 `/respond`），
    //   而 `userId` 只有路由层有（服务层拿不到登录身份）。
    // ★为什么先 `buildSceneContext` 再 `buildGenerateFn`：
    //   上下文是"给 prompt 的料"，生成函数只是"拿料去调 AI"；料先备好，函数才有所指。
    //   ★`buildSceneContext` 在总开关关着时**直接返回 null 且不发任何查询**（见其函数头）——
    //   即"默认关 ⇒ 生产形态与改前逐字相同"（V6 锚），连两次多余的 DB 读都不会发生。
    // ★被放弃的方案：在服务层自己 `require('../utils/aiConfigResolver')` 并造 generateFn ——
    //   服务层拿不到 `userId`（`playerId` 是玩家实体 id，不等于登录用户），只能在路由层接。
    // ══════════════════════════════════════════════════════════════════════════
    // ★★P2-C（QIXI-20261021 · 行3/Y-16）：**出发锚单读口**。
    //   · 读一次 ⇒ 同时喂 `buildSceneContext({departureAnchor})`（两条 prompt 链同源）
    //     与 `createCompanionMovement({departureAnchor})`（落 `metadata.departureAnchor`）；
    //   · `/invite` 的对话珠可能仍是 open（closeDialogue 在其后）⇒ allowOpen；
    //   · 无对话珠 ⇒ null（**无锚不编**，服务不写该键）。
    const departureAnchor = await DialogueBeadService.getDepartureAnchor({
      gameId,
      saveId,
      sceneId: fromScene,
      allowOpen: true,
      gameTime,
      toScene: destination,
      actualDestination: destination
    });

    const aiDecision = await CapabilityGate.resolveMovementAiEnabled({ userId, saveId });
    const movementSceneCtx = await MovementNarrative.buildSceneContext({
      enabled: aiDecision.enabled,
      saveData: save.data,
      gameId,
      characterId,
      fromScene: beadFromScene,
      toScene: destination,
      departureAnchor
    });

    const bead = await PlayerMovementBeadService.createCompanionMovement({
      gameId,
      saveId,
      playerId: userId,
      characterId,
      fromScene: beadFromScene,
      toScene: destination,
      gameTime,
      clientRequestId,
      // ★P2-B.1（偏差 3）：封珠触发由路由显式传（seal 不再把 /invite 与 /respond 都记成 invite）
      trigger: 'invite',
      // ★P2-C（Y-16）：锚由**路由从单读口取一次**后下传落库；不在 prompt 层现取。
      departureAnchor,
      // ★上下文只进 prompt（不落库）；AI 函数由 buildGenerateFn 按开关决定给不给
      narrativeContext: movementSceneCtx,
      generateFn: await MovementNarrative.resolveGenerateFn({
        enabled: aiDecision.enabled,
        userId, gameId, saveId, gameTime, sceneCtx: movementSceneCtx
      })
    });
    const deduped = !!bead?.idempotentHit;

    // ★★P2-B.1（P3 偏差 6）· **迁位置的唯一权威 = 服务层封珠收口**
    //   改前这里再写一次 `updatePositions`（与 seal 内同值）⇒ 同一请求两次写、两次副作用。
    //   现删除本处写入：`createCompanionMovement` → `_sealMovementBead` 的
    //   `_migratePositionOnArrival({ forceNpc: true })` 一次写「玩家 + 同行者」，
    //   探针 `movement-arrive` 每请求**恰 1 条**（锚见 `movement-seal-a0` A6）。
    //   ★顺序不变：仍是"先整段走完（含落珠/封珠），位置是封珠的后果"。
    //   ★`deduped`（幂等命中）语义不变：create 内已早退 ⇒ 本次请求不产生位置副作用。

    // 接入交叉点机制：若有 open 对话珠，顺带自然封珠。
    // 显式契约（TD-20260915-MOVEMENT-UNBLOCK1 S2）：同行移动已由玩家侧同行珠承载
    // ⇒ 显式跳过 NPC 侧观外展开（skipExpandOffstage: true），避免同路径重复珠。
    // ★不依赖位置写入顺序（上方 :83 的位置迁移是业务需要，不是抑制手段）。
    // ★S1：幂等命中时**不**再封珠（该副作用已由首次请求产生）
    let closed = null;
    if (!deduped && await DialogueBeadService.hasOpenDialogue(gameId, saveId)) {
      closed = await DialogueBeadService.closeDialogue({
        gameId, saveId, userId, closeReason: 'natural', positionChanged: true,
        skipExpandOffstage: true
      });
    }

    ResponseUtil.success(res, {
      decision: judge.decision,
      response: judge.response,
      options: judge.options,
      bead: buildBeadPayload(bead),
      // ★S1：同 key 第二次 ⇒ true（前端可辨"这次没有新珠"）；首次/无 key ⇒ false
      deduped,
      dialogueClosed: !!closed
    });
  } catch (error) {
    Logger.error('[Movement] 邀请同行失败:', error);
    ResponseUtil.error(res, '邀请同行失败: ' + error.message, 500);
  }
});

/**
 * @POST /api/movement/respond
 * NPC 主动（对话珠闭合时 NPC 说"我得去 X"，pendingDestination）→ 玩家回应
 * Body: { saveId, choice: 'follow'|'stay'|'custom', dialogueBeadId?, customText?, clientRequestId? }
 *   follow → 对话珠闭合 → 位置变更 → expandOffstageMovement（既有交叉点机制）→ 产同行移动辰珠
 *   ★S2-3：dialogueBeadId 可选——缺省时后端自解析（见 resolvePendingDestinationDialogueBead）
 *   ★S1（批三）：clientRequestId 可选——同 key 第二次 ⇒ deduped:true + 同一 entryId
 *   ★N14（批三 S4）：窗口参数**不在 HTTP 面上**（测试注入走 __setResolveWindowOverrideForTest）
 */
router.post('/respond', async (req, res) => {
  try {
    // ★N14（批三 S4）：**不再从 req.body 读** `sinceHours/sinceMinutes` ——
    //   客户端曾可传大值**解除**时间窗；测试注入改走 `__setResolveWindowOverrideForTest()`（非 HTTP）。
    const { saveId, dialogueBeadId, choice, customText, clientRequestId, interactive } = req.body || {};
    const userId = req.userId;
    const wantInteractive = interactive === true;   // ★严格 true：旧请求不传/传假 ⇒ 旧行为逐字保留

    if (!saveId || !choice) {
      return ResponseUtil.error(res, 'saveId、choice 为必填参数', 400);
    }
    if (!userId) {
      return ResponseUtil.error(res, '未登录', 401);
    }
    if (!['follow', 'stay', 'custom'].includes(choice)) {
      return ResponseUtil.error(res, "choice 必须是 'follow' | 'stay' | 'custom'", 400);
    }

    const save = await UserSave.findById(saveId).lean();
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    const gameId = save.gameId;
    const saveGameTime = save?.data?.worldState?.gameTime || null;

    // ★T4/INV-1（D2/D3）：跨域准入闸 —— `/respond` 是**交接入口**（I→M）：
    //   允许"场景展开 + 幕间"在本请求内完成交接（`allowHandover:true`），
    //   但"路上已有在途展开"仍走下方既有 MOVEMENT_OPEN_EXISTS 预检（本闸不重复判同域）。
    //   ★闸位：在任何副作用（release/sweep/封珠）之前（C-3）。
    const crossGateRespond = await CrossDomainGuard.assertEntry({
      gameId, saveId, intent: 'follow', allowHandover: true
    });
    if (!crossGateRespond.ok) {
      return ResponseUtil.error(res, crossGateRespond.message, crossGateRespond.status, {
        code: crossGateRespond.code,
        intent: 'follow',
        domain: crossGateRespond.expansion ? crossGateRespond.expansion.domain : null,
        beadId: crossGateRespond.expansion ? crossGateRespond.expansion.beadId : null
      });
    }

    // 读对话珠：取 NPC 的去向意向（pendingDestination）
    // S2-3：显式传入 ⇒ 按 entryId 精确定位（行为不变）；缺省 ⇒ 后端自解析最近一颗带去向的已封对话珠
    // ★P2-C（P1 行4）：两条路都走 `DialogueBeadService` 单读口（路由不再直接查对话珠集合）。
    const dialogueBeadBase = dialogueBeadId
      ? await DialogueBeadService.getDialogueBeadById({ gameId, saveId, entryId: dialogueBeadId })
      : await resolvePendingDestinationDialogueBead({ gameId, saveId, gameTime: saveGameTime });
    // ★★V-14 乙案 件6b（令 §二 件6b / §附二 · 雷 2026-12-13 01:0x 裁「接」）：
    //   前端明确**不传** `dialogueBeadId`（`public/js/main-window/movement-dialog.js:1103`），而空场景邀约的
    //   已封珠**永不被旧读口命中**（旧读口要求 pendingDestination.sceneId 非空）⇒ 补一支**独立读口**。
    //   ★只在"自解析 + follow + 旧读口解析不到"时触达；显式 id（含找不到 ⇒ 404 旧文案）与 stay/custom 逐字旧行为。
    let dialogueBead = dialogueBeadBase;
    if (!dialogueBead && !dialogueBeadId && choice === 'follow') {
      try {
        dialogueBead = await DialogueBeadService.resolveInviteFollowDialogueBead({
          gameId,
          saveId,
          gameTime: saveGameTime,
          windowHours: effectiveWindowHours(),
          limit: resolveWindowOverrideForTest.limit || RESPOND_RESOLVE_CANDIDATE_LIMIT
        });
      } catch (_) { dialogueBead = null; /* 新读口失败不阻断：回落 409 旧文案 */ }
    }
    if (!dialogueBead) {
      // 显式传入找不到 ⇒ 既有文案不变；缺省自解析找不到 ⇒ 与"无去向意向"同文案（前端按 S1-2③ 响亮呈现）
      // ★★V-18-R2（令 §十一 · P3 R-2）：过期/无幕间 ⇒ **additive code**（前端据此给「她已经先走了」，
      //   不再靠 message 猜）；显式 id 找不到仍是 404 且**不补 code**（旧形状逐字）。
      return ResponseUtil.error(
        res,
        dialogueBeadId ? '对话珠不存在' : '该对话珠无去向意向（pendingDestination）',
        dialogueBeadId ? 404 : 409,
        dialogueBeadId ? null : { code: 'INTERLUDE_EXPIRED' }
      );
    }
    const pendingDestination = dialogueBead?.vrc?.dialogue_meta?.pendingDestination || null;

    // 自定义输入：不封珠、不移动——玩家选择继续把话说完（驱动接口回话，前端续对话）
    if (choice === 'custom') {
      return ResponseUtil.success(res, {
        decision: 'custom_continue',
        response: customText ? `你选择回应：「${String(customText).substring(0, 80)}」` : '你选择再想想。',
        options: [
          { id: 'follow', label: '我跟你一起去' },
          { id: 'stay', label: '你去吧，我留在这里' },
          { id: 'custom', label: '自定义输入…', custom: true }
        ]
      });
    }

    if (choice === 'stay') {
      // ★令 A：若闭珠已开「同行幕间」，由幕间解密触发离场（只迁 owner）；否则回落旧路径。
      const interludeResolved = await DialogueBeadService.resolveCompanionInterlude({
        gameId, saveId, userId, dialogueBead, choice: 'stay', gameTime: saveGameTime
      });
      if (interludeResolved) {
        // ★V-27 K-4：`邀请-接续`（stay 终局读数：无同行移动珠、无到达）
        emitInviteContinuationProbe({
          interlude: interludeResolved.interlude || null,
          resolved: true,
          choice: 'stay',
          movementBead: null,
          arrived: false
        });
        return ResponseUtil.success(res, {
          decision: 'stayed',
          response: '你留在原地，目送她远去。',
          dialogueClosed: true,
          interlude: { resolved: true, choice: 'stay', mode: interludeResolved.interlude?.mode || null }
        });
      }
      // 不跟：自然封珠，不产生移动
      const closed = await DialogueBeadService.closeDialogue({
        gameId, saveId, userId, closeReason: 'natural'
      });
      // ★V-27 K-4：无幕间可解 ⇒ 仍打一行（幕间=- / 移动珠=- / 到达=-；只读）
      emitInviteContinuationProbe({
        interlude: dialogueBead?.metadata?.companionInterlude || null,
        resolved: false,
        choice: 'stay',
        movementBead: null,
        arrived: false
      });
      return ResponseUtil.success(res, {
        decision: 'stayed',
        response: '你留在原地，目送她远去。',
        dialogueClosed: !!closed
      });
    }

    // choice === 'follow'：跟 → 需要去向意向
    let toScene = pendingDestination?.sceneId;
    // ★★V-18-A（令 §九-A）：空场景 + 她仍在本场 = 同行成立（不产移动珠）。
    //   标记只在本文件的空场景 follow 分支里置 true；回包 additive 与 resolve 都只认它。
    let emptySceneSameScene = false;
    // ★★V-14 乙案 件6a（令 §二 件6a）：**空场景邀约（幕间 toScene===null）的 follow 兑现**。
    //   `metadata.invite.sceneId:null` 的语义是"跟着走"（去她此刻所在），不是缺数据 ⇒ 不能一律 409。
    //   ★严格判 `=== null`（老幕间 toScene 恒字符串 ⇒ 本支不介入，旧路径逐字）。
    //   ★★时序坑（本令 §二 件6a 已写明）：此处 `characterId`（下方 :799 定义）与 `fromScene`（:794 定义）
    //     **都还没有** ⇒ 本支只能用 `pendingDestination?.characterId || interlude.ownerCharacterId`
    //     与 `save?.data?.worldState?.currentLocation`，**不许引用它们**。
    if (!toScene && choice === 'follow'
        && dialogueBead?.metadata?.companionInterlude
        && dialogueBead.metadata.companionInterlude.toScene === null) {
      let inviteOn = false;
      try { inviteOn = require('../services/inviteMarker').isEnabled(); } catch (_) { inviteOn = false; }
      if (inviteOn) {
        const interlude = dialogueBead.metadata.companionInterlude;
        const herId = pendingDestination?.characterId || interlude.ownerCharacterId || '';
        const here = save?.data?.worldState?.currentLocation || dialogueBead?.spacetime?.sceneId || '';
        let resolved = '';
        try {
          // 她的位置**唯一权威**（既有读口 `characterPositionAuthority.resolveNpcFromScene`，不新造判据）
          resolved = await PositionAuthority.resolveNpcFromScene({
            saveData: save?.data, characterId: String(herId), gameId, saveId,
            gameTime: saveGameTime, fallback: ''
          });
        } catch (_) { resolved = ''; }
        const sameScene = !!resolved && resolved === here;
        // ★V-18-A：她仍在本场 ⇒ 记下（下面同场支要补 resolve + 回包可辨位）
        emptySceneSameScene = sameScene;
        // ★★V-14 P5-8（补正 · lead 2026-12-13 19:5x 裁）：**玩家发起**的"就在这儿"
        //   （幕间 `initiator==='player'` 且 `toScene===null`）语义 = "她与我在此同行"，
        //   **不是**"跟着去她此刻所在" —— 她若已不在本场 ⇒ 目的地不成立 ⇒ **409 `COMPANION_LEFT`**，
        //   不产移动珠、不迁位、也不把她所在地当地目的地（旧行为会：把她所在地当 toScene 开珠 ⇒ 目的地错）。
        //   ★她发起（`initiator` 缺省/'npc'）**一字不动**：空场景仍是"跟着走"（去她此刻所在），
        //     本支新增的 `playerInitiated` 对她是 false ⇒ 下面旧路径逐字。
        const playerInitiated = dialogueBead?.metadata?.companionInterlude?.initiator === 'player';
        const companionLeft = playerInitiated && !!resolved && !sameScene;
        try {
          const { probe } = require('../utils/probeLogger');
          probe('邀请-空场景',
            `档=${String(saveId).slice(-8)} 珠=${dialogueBead.entryId} 角色=${herId || '-'}`
            + ` 解析=${resolved ? (sameScene ? '同场' : resolved) : '未解析'}`
            + ` 结果=${resolved ? (companionLeft ? '409(她已离场)' : (sameScene ? '不产移动珠' : '建幕间')) : '409'}`
            + `${playerInitiated ? ' 发起=玩家' : ''}`);
        } catch (_) { /* 埋点静默 */ }
        if (!resolved) {
          // 解析不出 ⇒ **照旧 409 旧文案**（宁可拒、不编目的地）
          return ResponseUtil.error(res, '该对话珠无去向意向（pendingDestination）', 409);
        }
        if (companionLeft) {
          // ★P5-8：玩家"就在这儿"邀她，而她已不在本场 ⇒ 拒（不拿她所在地顶替"这儿"）
          return ResponseUtil.error(res, '她已经不在这里了', 409, { code: 'COMPANION_LEFT' });
        }
        // 她已离场 ⇒ 目的地 = 她的所在（下面 :933 `fromScene !== toScene` 自然开移动珠）；
        // 她仍在本场 ⇒ resolved===here ⇒ 不产移动珠，只 resolved + followed 回包。
        toScene = resolved;
      }
    }
    if (!toScene) {
      // ★★V-18-R2（令 §十一）：有珠但**无去向** ⇒ additive code（与「过期」区分，前端两文案不混）。
      return ResponseUtil.error(res, '该对话珠无去向意向（pendingDestination）', 409, {
        code: 'NO_PENDING_DESTINATION'
      });
    }
    // ★★D-6（TD-20261026-D6）：`/respond` 的跟行目标也必须是地点。
    //   ★为什么放在这里：`toScene` 直接进建珠/封珠；此时尚未 release/sweep/封珠（无副作用）。
    {
      const SceneTopologyService = require('../services/sceneTopologyService');
      const placeCheck = (typeof SceneTopologyService.assertPlaceTarget === 'function')
        ? await SceneTopologyService.assertPlaceTarget({ gameId, sceneId: toScene })
        : { ok: true, reason: 'place', sceneName: '' };   // 测试桩缺方法 ⇒ 跳过（生产恒有）
      if (!placeCheck.ok) {
        try {
          const { probe } = require('../utils/probeLogger');
          probe('D6-去向-拒绝', `入口=respond 档=${String(saveId).slice(-8)} 目标=${toScene}`
            + ` 名称=${placeCheck.sceneName || '-'} 原因=${placeCheck.reason}`);
        } catch (_) { /* 埋点静默 */ }
        if (placeCheck.reason === 'check-error') {
          return ResponseUtil.error(res, '去向校验失败，请稍后重试', 503);
        }
        return ResponseUtil.error(res, '该去向不是可站立的地点（“域”需下钻到具体场景）', 409, {
          code: 'TARGET_NOT_PLACE',
          reason: placeCheck.reason
        });
      }
    }

    // ★T-14：交互态 follow 的"一档最多一程在途"预检**放在任何副作用之前**
    //   （不先 release、不先封对话珠；与 `/open` 预检位置等价）。不同 key ⇒ 409；同 key 交服务层幂等。
    if (wantInteractive) {
      const existingOpen = await PlayerMovementBeadService.findOpenPlayerMovementBead({ gameId, saveId });
      if (existingOpen) {
        const sameRequest = !!clientRequestId
          && String(existingOpen.clientRequestId || '') === String(clientRequestId);
        if (!sameRequest) {
          const odd = existingOpen.movementMeta || {};
          try {
            const { probe } = require('../utils/probeLogger');
            probe('playermove-respond-open-blocked', `档=${String(saveId).slice(-8)} 珠=${existingOpen.entryId}`
              + ` 息=${Number(odd.breathCount) || 0}/${Number(odd.maxBreaths) || 0} 键=${clientRequestId || '-'}`);
          } catch (_) { /* 埋点静默 */ }
          return ResponseUtil.error(res, '上一程还没走完（可续程或结束这一程）', 409, {
            code: 'MOVEMENT_OPEN_EXISTS',
            entryId: existingOpen.entryId,
            breathCount: Number(odd.breathCount) || 0,
            maxBreaths: Number(odd.maxBreaths) || 0,
            canResume: true
          });
        }
      }
    }
    const worldState = save?.data?.worldState || {};
    const gameTime = worldState.gameTime || null;
    // ★A 兜底：超过一辰仍未答的幕间先按“留下”收口（C-1 主路径之外的崩溃/挂断恢复）。
    // ★★V-18-B（令 §九-B）：过期幕间清理（sweep）**照跑**（收掉别颗过期幕间是它的职责），
    //   但**不许改判当前请求** —— 删掉原来的 `if (expiredInterludes > 0) return stayed`。
    //   病（INV P0-2）：真库只要有一颗**别的**过期幕间（R-3：exp=5486396830），玩家点「跟你走」
    //   就会被 sweep 的结果改成「你沉默得太久，她已经先走了」—— 与「当前这颗是否过期」无关。
    //   药：当前幕间是否过期，**唯一**由 `resolveCompanionInterlude`（手里这颗 `dialogueBead`）判。
    const expiredInterludes = await DialogueBeadService.sweepExpiredCompanionInterludes({
      gameId, saveId, gameTime, excludeEntryId: dialogueBead?.entryId || null
    });
    if (expiredInterludes > 0) {
      try {
        const { probe } = require('../utils/probeLogger');
        probe('同行幕间-时效清', `档=${String(saveId).slice(-8)} 幕间=${expiredInterludes}`
          + ' 结果=只清理别颗·当前请求不改判');
      } catch (_) { /* 埋点静默 */ }
    }
    // ★A-25c：玩家对幕间作出答复（follow/stay）本身就是「本辰有互动」⇒ 先续期归属者，
    //   再跑 releaseIfNoInteraction；否则会出现“先解除、后解密/跟行”的顺序错误。
    try {
      if (pendingDestination?.characterId) {
        await PositionAuthority.touchInteraction({
          saveId, characterId: String(pendingDestination.characterId), gameTime
        });
      }
    } catch (e) { Logger.warn('[Movement] 答复前随行续期失败（不阻断）:', e.message); }
    // ★§九：`/respond` follow 也是"进入新场景"⇒ 同做解除判定（本辰无互动 ⇒ 回归日程）；
    //   随后若真的写了位移（见下），`updatePositions` 会把 `lastInteractedChen` 置为**本辰** ⇒ 续行。
    try { await PositionAuthority.releaseIfNoInteraction({ saveId, gameTime }); }
    catch (e) { Logger.warn('[Movement] 随行解除判定失败（不阻断跟行）:', e.message); }
    const fromScene = worldState.currentLocation || dialogueBead?.spacetime?.sceneId || dialogueBead?.sceneId || '';
    // 同行者：**意向归属优先**（A-21：pendingDestination.characterId），否则才回落 participants 顺序
    //   ★多 NPC 同场时 participants[0] 不是“要走的人”；用意向归属，UI/珠子/角色珠才同一人。
    const pendingOwnerId = pendingDestination?.characterId || pendingDestination?.targetCharacterId || null;
    const npcIds = (dialogueBead?.participants || []).filter(p => p && p !== userId);
    const characterId = pendingOwnerId || npcIds[0] || dialogueBead?.ownerId || null;
    // ★2-2B meet_there（雷 2026-10-22 裁 A）：她已在终点 ⇒ 玩家独行，不产同行角色珠/A0。
    //   仅 follow 生效；mode 来自闭珠时写入的 companionInterlude。
    const meetThere = choice === 'follow'
      && dialogueBead?.metadata?.companionInterlude?.mode === 'at_destination';
    const movementCharacterId = meetThere ? null : characterId;

    // ★★P2-C（行3/Y-16）：出发锚单读口——`/respond` 手里已有对话珠 ⇒ **零额外查库**，
    //   直接用 `dialogueBead` 投影；同一份喂 prompt 快照 + 服务落库（无对话珠 ⇒ null 不编）。
    const departureAnchor = await DialogueBeadService.getDepartureAnchor({
      gameId,
      saveId,
      dialogueBead,
      gameTime,
      toScene,
      actualDestination: toScene
    });

    // ★★T-14 / RESPOND-UNIFY（雷定音：「直接沿用玩家邀请」）· **交互态 follow**：
    //   · 仍复用本路由已解析的 `dialogueBead/pendingDestination/departureAnchor/characterId/fromScene/toScene`；
    //   · 与 `/open` 走**同一** `openMovementBead`（不新建引擎/不调 `createCompanionMovement`）；
    //   · 先做与 `/open` 相同的"一档最多一程在途"预检（不同 key ⇒ 409 MOVEMENT_OPEN_EXISTS）：
    //     ★预检放在 `closeDialogue` **之前**（否则会先封对话珠再被 409 拒，白白丢一场对话）。
    //   · 封对话珠用 `skipExpandOffstage:true`：同行移动由本交互珠承载，不能再先展开一颗观外珠
    //     （否则同一角色两条移动珠/A0 三角不齐）。
    //   · 凝缩态预判（同一 `deriveMovementState` 判据）⇒ 不封珠、不进交互层，**逐字回落旧一次生成**。
    if (wantInteractive && fromScene && fromScene !== toScene && !meetThere) {
      // 起点取 **NPC 位置权威**（与旧 `/respond` 的 U-8 同口径；不重新造判据）
      const npcFrom = await PositionAuthority.resolveNpcFromScene({
        saveData: save?.data, characterId, gameId, saveId, gameTime, fallback: fromScene,
        wantEnroute: true          // ★S4 件B：在途可见（观测；行为不变·候 S4b）
      });
      if (PositionAuthority.isEnroute(npcFrom)) { try { require('../utils/probeLogger').probe('同行-起点', '在途（暂按 fromScene 兜底·候 S4b）'); } catch (_) { /* 埋点静默 */ } }
      const beadFrom = (npcFrom && npcFrom !== toScene) ? npcFrom : fromScene;

      // 凝缩态预判：与 `openMovementBead` 同一判据（此处只读；真判仍在服务层）
      let movementState = 'flow';
      try {
        const MovementBeadEngine = require('../services/movementBeadEngine');
        const st = await MovementBeadEngine.deriveMovementState({ fromScene: beadFrom, toScene, gameId });
        movementState = (st && st.state) || 'flow';
      } catch (e) {
        Logger.warn('[Movement] respond 交互态象态预判失败（按流动态继续，服务层会再判）:', e.message);
      }

      if (movementState !== 'condensed') {
        // ① 封对话珠（跳过 NPC 侧观外展开 —— 交互珠自己承载同行）
        const closedI = await DialogueBeadService.closeDialogue({
          gameId, saveId, userId,
          closeReason: 'natural',
          pendingDestination,
          positionChanged: true,
          skipExpandOffstage: true
        });

        // ② 上下文（与 `/open` 同一处接法） + 同一 `openMovementBead`
        const aiDecision = await CapabilityGate.resolveMovementAiEnabled({ userId, saveId });
    const movementSceneCtx = await MovementNarrative.buildSceneContext({
      enabled: aiDecision.enabled,
          saveData: save?.data,
          gameId,
          characterId,
          fromScene: beadFrom,
          toScene,
          departureAnchor
        });
        try {
          const opened = await PlayerMovementBeadService.openMovementBead({
            gameId, saveId,
            playerId: userId,
            characterId,
            fromScene: beadFrom,
            toScene,
            gameTime,
            clientRequestId,
            departureAnchor,
            narrativeContext: movementSceneCtx,
            generateFn: await MovementNarrative.resolveGenerateFn({
        enabled: aiDecision.enabled,
              userId, gameId, saveId, gameTime, sceneCtx: movementSceneCtx
            })
          });
          // ★A-25b：移动真正接上后才 resolved；openMovementBead 抛凝缩/失败时不在这里标成功。
          const openedInterlude = await DialogueBeadService.resolveCompanionInterlude({
            gameId, saveId, userId, dialogueBead, choice: 'follow', gameTime
          });
          try {
            const { probe } = require('../utils/probeLogger');
            probe('playermove-respond-interactive', `跟行进层=${opened?.entryId || '-'} 档=${String(saveId).slice(-8)}`
              + ` 路线=${beadFrom}→${toScene} 息=${opened?.breathCount ?? '-'}/${opened?.maxBreaths ?? '-'}`
              + ` 幂等=${opened?.idempotentHit ? '是' : '否'} 封珠=${closedI ? '是' : '否'}`);
          } catch (_) { /* 埋点静默 */ }
          // ★V-27 K-4：`邀请-接续` 交接行（交互态：移动珠已开，抵达待 5 息；抵达行在 /advance）
          emitInviteContinuationProbe({
            interlude: (openedInterlude && openedInterlude.interlude) || dialogueBead?.metadata?.companionInterlude || null,
            resolved: !!(openedInterlude && openedInterlude.resolved),
            choice: 'follow',
            movementBead: opened,
            arrived: !!(opened && (opened.arrived === true || opened.movementPhase === 'closed'))
          });
          return ResponseUtil.success(res, {
            decision: 'followed',
            response: '你与她一同上路。',
            bead: buildBeadPayload(opened),
            // ★交互形状：前端据此进现有移动层（不再弹旧「一同上路」）
            interactive: buildInteractivePayload(opened),
            movementPhase: opened?.movementPhase || null,
            nextBreathIndex: opened?.nextBreathIndex || null,
            canEnd: opened?.canEnd === true,
            deduped: !!opened?.idempotentHit,
            dialogueClosed: !!closedI
          });
        } catch (err) {
          // 服务层凝缩拒建（理论上预判已挡；保留兜底）⇒ 回落旧一次生成（不把错误抛给前端）
          if (err && (err.condensed === true || err.code === 'MOVEMENT_CONDENSED')) {
            Logger.info('[Movement] respond 交互态 openMovementBead 判凝缩 ⇒ 回落旧一次生成');
          } else {
            // ★交互通道的错误按 `/open` 同一套映射（409 code 前端才能分流），不混进旧 500 文案
            err.__interactiveRespond = true;
            throw err;
          }
        }
      } else {
        try {
          const { probe } = require('../utils/probeLogger');
          probe('playermove-respond-interactive-skip', `象态=凝缩 档=${String(saveId).slice(-8)} 路线=${beadFrom}→${toScene} => 回落旧一次生成`);
        } catch (_) { /* 埋点静默 */ }
      }
    }

    // ① 既有交叉点机制：对话珠闭合 → 位置变更 → expandOffstageMovement（NPC 侧潜龙→见龙）
    const closed = await DialogueBeadService.closeDialogue({
      gameId, saveId, userId,
      closeReason: 'natural',
      pendingDestination,
      positionChanged: true
    });

    // ② 玩家侧同行移动辰珠（participants=[玩家, NPC]）
    // ★S1：带 `clientRequestId` ⇒ 同 key 第二次取回既有珠（`deduped`），且不再迁位置/不再封珠
    let bead = null;
    let deduped = false;
    let followInterlude = null;
    if (fromScene && fromScene !== toScene) {
      // ★★S1②（U-8）：起点取 **NPC 位置权威**（位移 > 日程 > 玩家位置兜底）
      // ★2-2B meet_there：玩家独行，起点取玩家所在地，不取 NPC 位置权威。
      const npcFrom = meetThere ? fromScene : await PositionAuthority.resolveNpcFromScene({
        saveData: save?.data, characterId, gameId, saveId, gameTime, fallback: fromScene,
        wantEnroute: true          // ★S4 件B：在途可见（观测；行为不变·候 S4b）
      });
      if (PositionAuthority.isEnroute(npcFrom)) { try { require('../utils/probeLogger').probe('同行-起点', '在途（暂按 fromScene 兜底·候 S4b）'); } catch (_) { /* 埋点静默 */ } }
      const beadFrom = (npcFrom && npcFrom !== toScene) ? npcFrom : fromScene;
      // ★★TD-20261019-MOVEFLOW-NARRATIVE P2 · 同一处接法（与 `/invite` 逐字同形，防两处漂移）
      // ★A-13 刀二（甲）：跨珠来路 —— 读上一程（读口自带 try/catch；再兜一层，绝不阻塞移动）
      let lastJourney = null;
      try { lastJourney = await NarrativeLedger.readLastJourney({ saveId }); } catch (_) { lastJourney = null; }
      const aiDecision = await CapabilityGate.resolveMovementAiEnabled({ userId, saveId });
    const movementSceneCtx = await MovementNarrative.buildSceneContext({
      enabled: aiDecision.enabled,
        lastJourney,
        saveData: save?.data,
        gameId,
        characterId: movementCharacterId,
        fromScene: beadFrom,
        toScene,
        departureAnchor
      });
      bead = await PlayerMovementBeadService.createCompanionMovement({
        gameId,
        saveId,
        playerId: userId,
        characterId: movementCharacterId,
        fromScene: beadFrom,
        toScene,
        gameTime,
        clientRequestId,
        // ★P2-B.1（偏差 3）：/respond 的封珠触发显式 = respond_follow（不再恒 invite）
        trigger: 'respond_follow',
        // ★P2-C（行3/Y-16）：落 `metadata.departureAnchor`（由单读口取一次后下传）
        departureAnchor,
        narrativeContext: movementSceneCtx,
        generateFn: await MovementNarrative.resolveGenerateFn({
        enabled: aiDecision.enabled,
          userId, gameId, saveId, gameTime, sceneCtx: movementSceneCtx
        })
      });
      deduped = !!bead?.idempotentHit;
      // ★A-25b：移动真正接上后才 resolved；bead=null（未成行/被守卫）不标成功。
      if (bead) {
        followInterlude = await DialogueBeadService.resolveCompanionInterlude({
          gameId, saveId, userId, dialogueBead, choice: 'follow', gameTime
        });
      }
      // ★★P2-B.1（偏差 6）：迁位置的唯一权威 = 服务层封珠收口（此处删除第二次写入）。
      //   `createCompanionMovement` → seal 的 `_migratePositionOnArrival({forceNpc:true})`
      //   一次写玩家 + 同行者 ⇒ `movement-arrive` 每请求恰 1 条。
    }

    // ★★V-18-A（令 §九-A）：空场景「同场」follow 也要**真 resolved**（与不同场支同源）。
    //   病（INV P0-1）：同场支一个 resolve 调用点都不经过（三个全在 `fromScene !== toScene` 块内）
    //   ⇒ 幕间永远 `awaiting_choice` 悬挂到过期，前端还把 `followed + bead:null` 当失败弹红。
    //   药：在这里（唯一「同场且已确定要跟」的位置）补一次 resolve；**不产移动珠、不迁位**，
    //   回包保留 `bead:null` 的既有语义（老调用方逐字），另给 additive 可辨位
    //   `sameScene + interlude`（P2-5：同一形状曾表达两种相反事实，前端只能猜）。
    let sameSceneInterlude = null;
    if (emptySceneSameScene) {
      sameSceneInterlude = await DialogueBeadService.resolveCompanionInterlude({
        gameId, saveId, userId, dialogueBead, choice: 'follow', gameTime
      });
      try {
        const { probe } = require('../utils/probeLogger');
        probe('邀请-空场景-同行', `档=${String(saveId).slice(-8)} 珠=${dialogueBead?.entryId || '-'}`
          + ` 解析=同场 结果=${sameSceneInterlude?.resolved ? 'resolved' : '未resolved(幂等/无幕间)'}`
          + ` 模式=${sameSceneInterlude?.interlude?.mode || '-'}`);
      } catch (_) { /* 埋点静默 */ }
    }

    try {
      const { probe } = require('../utils/probeLogger');
      probe('playermove-respond-follow', `跟行=${bead?.entryId || '-'} 档=${String(saveId).slice(-8)} 路线=${fromScene}→${toScene} 封珠=${!!closed} 幂等=${deduped}`);
    } catch (_) { /* 埋点静默 */ }

    // ★V-27 K-4：`邀请-接续` 终局行（一次生成通道在此即已抵达；同场空场景无移动珠 ⇒ 移动珠=-/到达=-）
    try {
      const resolvedInterlude = !!(
        (followInterlude && followInterlude.resolved) || (sameSceneInterlude && sameSceneInterlude.resolved)
      );
      const interludeForProbe = (sameSceneInterlude && sameSceneInterlude.interlude)
        || (followInterlude && followInterlude.interlude)
        || dialogueBead?.metadata?.companionInterlude || null;
      emitInviteContinuationProbe({
        interlude: interludeForProbe,
        resolved: resolvedInterlude,
        choice: 'follow',
        movementBead: bead,
        arrived: !!(bead && (bead.arrived === true || bead.movementPhase === 'closed'))
      });
    } catch (_) { /* 埋点静默：探针不是业务 */ }

    ResponseUtil.success(res, {
      decision: 'followed',
      // ★V-18-A：同场时「一同上路」是假话（她本就在此）⇒ 单独一句；其余文案逐字不变。
      response: emptySceneSameScene
        ? '你跟上她，与她同行。'
        : (meetThere ? '你独自上路；她已先到，在那边等你。' : '你与她一同上路。'),
      meetThere,
      bead: buildBeadPayload(bead),
      deduped,
      dialogueClosed: !!closed,
      // ★V-18-A additive：`followed + bead:null` 的**成功**语义只在空场景同场出现（P2-5）。
      //   老调用方不读这两键 ⇒ 行为逐字；前端据此不再弹「你们并未动身」。
      ...(emptySceneSameScene ? {
        sameScene: true,
        interlude: {
          resolved: sameSceneInterlude?.resolved === true,
          choice: 'follow',
          mode: sameSceneInterlude?.interlude?.mode || null
        }
      } : {})
    });
  } catch (error) {
    if (error && error.__interactiveRespond) return handleInteractiveError(res, error);
    Logger.error('[Movement] 回应同行失败:', error);
    ResponseUtil.error(res, '回应同行失败: ' + error.message, 500);
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// ★★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-1 · 交互通道（**新增**，不替换上面两条）
//
// 雷 2026-10-19 定音：「**移动辰珠就是一个在移动中交互的对话珠子**」（施工令 §十四）
//   ⇒ 一次请求跑完 N 息没有"停下来说话"的位置（§17.2 的实读）
//   ⇒ 新通道 = 开放珠（`/open`）+ 逐拍推进（`/advance`）。
//   ★P2-b 起 `/open` 也落**一拍**（第 1 息安检 + 第 2 息 AI）⇒ 两条入口的回包同形
//     （本息/本拍范围/本拍安检），路由层因此不必为开程写第二套映射。
//
// ★为什么 `/invite` `/respond` **一行都不改**（只在上方 additive 扩回包）：
//   施工令 §十八「新增通道，**不替换**既有 `/invite` 的一次生成路径」——
//   B8 锚钉的就是"一次生成路径全绿"。所以：
//   · `/open` 与 `/invite` 的前半段（判同行、取起点、解除随行）**调用同一批服务函数**，
//     只有"最后落珠"换成 `openMovementBead`；
//   · 被放弃的方案：把 `/invite` 抽成"公共 setup + 两条落珠分支" ——
//     那会把本批的回归风险从"新增端点的错"变成"重构已上线路径后碰巧还对"，
//     而 B8 只能靠测试兜（测不到的分支就没人兜）。★若将来 `/invite` 也要接交互模式，
//     那时再把 setup 抽出来、两条路一起切过去才划算（扩展点已留在这里）。
// ══════════════════════════════════════════════════════════════════════════════

/**
 * @POST /api/movement/open
 * 玩家主动邀请 NPC 同行 → NPC 判定 → **落一拍**的开放珠（之后用 `/advance` 逐拍推）
 * Body: { saveId, characterId, destination, customText?, clientRequestId? }
 *
 * ★与 `/invite` 的差别只有一处：落珠动作从"一次生成 N 息"换成"落一拍 + 开放标记"。
 *   ★★P2-b（开程即一拍）：本端点落的是 **第 1 息（规则安检·启程/纳象）+ 第 2 息（AI 正文）**
 *   —— 雷 2026-10-19：「★初息（`/open` 首拍）没有 AI 正文；这个可以按照你的思路来做」。
 *   ⇒ 玩家点「出发」就收到一次 AI 回应（首屏有内容）；`interactive.segment` 指向**第 2 息**，
 *     同拍的第 1 息在 `interactive.checkpoint`（不呈现，但要查得到）。
 *   ★合并与否**不在本层判**（路由不判"一拍几息"）：服务层 `_resolveBeatRange()` 是唯一判据，
 *     本层只把结果原样压进 `buildInteractivePayload`。
 *   ★**玩家位置不迁移**（`/open` 是交互通道里**唯一**不迁玩家位置的点）：`/invite` 在请求里就把玩家挪到
 *   目的地（因为一次性生成意味着"这段路已经发生"）；交互通道里玩家**还在路上**（第 1 息是启程），
 *   提前挪位置会让"边走边聊"出现在错误的空间里（人未到、读侧却在终点）。
 *   ★★**但同行 NPC 的位置要在出发场景立起来**（本批补的 P3 反核缺口）：雷定音「NPC 真的要跟着走」
 *   ⇒ 服务层 `openMovementBead` 落珠后会调 `_establishNpcFollowOnOpen` 写
 *   `characterId + npcLocation = fromScene`（只写 NPC 一格，玩家那格仍不动）。
 *   本路由**不**自己写这几位（同一个决定不在两层各判一次）。
 *
 * ★★抵达时机已定音（施工令 §十九 · 雷 2026-10-19：「玩家点「到此为止」也算抵达」）：
 *   两个**封珠点**都迁位置 —— ①推到第 9 息自动封 ②玩家 `action:'end'`。
 *   ★迁位置**在服务层**（`_migratePositionOnArrival`，由 `advanceMovementBead` / `endMovementBead`
 *   在封珠成功后调用），不在本路由 —— 理由写在服务里那段"为什么选服务层、放弃了路由层"。
 *   ⇒ 本路由（`/open` `/advance`）**一行迁位置代码都没有**，`/open` 更是**不迁玩家**（见上）。
 *   ★这一层只负责"判同行 / 备料 / 把服务层结果翻成回包"。
 */
router.post('/open', async (req, res) => {
  try {
    const { saveId, characterId, destination, customText, clientRequestId } = req.body || {};
    const userId = req.userId;

    if (!saveId || !characterId || !destination) {
      return ResponseUtil.error(res, 'saveId、characterId、destination 为必填参数', 400);
    }
    if (!userId) {
      return ResponseUtil.error(res, '未登录', 401);
    }

    const save = await UserSave.findById(saveId).lean();
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    const gameId = save.gameId;
    const worldState = save?.data?.worldState || {};
    const gameTime = worldState.gameTime || null;
    const fromScene = worldState.currentLocation || '';

    if (!fromScene) {
      return ResponseUtil.error(res, '存档缺少当前位置（worldState.currentLocation）', 409);
    }
    if (fromScene === destination) {
      return ResponseUtil.error(res, '目的地与当前位置相同', 400);
    }

    // ★T4/INV-1（D1）：**一辰一展开态** —— 场景内展开（对话珠）未收口时不许上路上开移动珠。
    //   ★闸位 = 与下方"在途预检"同属**任何副作用之前**（C-3）；复用唯一写口 `CrossDomainGuard`。
    const crossGate = await CrossDomainGuard.assertEntry({ gameId, saveId, intent: 'open_movement' });
    if (!crossGate.ok) {
      return ResponseUtil.error(res, crossGate.message, crossGate.status, {
        code: crossGate.code,
        intent: 'open_movement',
        domain: crossGate.expansion ? crossGate.expansion.domain : null,
        beadId: crossGate.expansion ? crossGate.expansion.beadId : null
      });
    }

    // ★★D-6（TD-20261026-D6）：`/open` 与 `/invite` 同一地点闸（判据单口，不复制）。
    {
      const SceneTopologyService = require('../services/sceneTopologyService');
      const placeCheck = (typeof SceneTopologyService.assertPlaceTarget === 'function')
        ? await SceneTopologyService.assertPlaceTarget({ gameId, sceneId: destination })
        : { ok: true, reason: 'place', sceneName: '' };   // 测试桩缺方法 ⇒ 跳过（生产恒有）
      if (!placeCheck.ok) {
        try {
          const { probe } = require('../utils/probeLogger');
          probe('D6-去向-拒绝', `入口=open 档=${String(saveId).slice(-8)} 目标=${destination}`
            + ` 名称=${placeCheck.sceneName || '-'} 原因=${placeCheck.reason}`);
        } catch (_) { /* 埋点静默 */ }
        if (placeCheck.reason === 'check-error') {
          return ResponseUtil.error(res, '目的地校验失败，请稍后重试', 503);
        }
        return ResponseUtil.error(res, '目的地不是可站立的地点（“域”不能作为移动目标，请选择域内具体场景）', 400, {
          code: 'TARGET_NOT_PLACE',
          reason: placeCheck.reason
        });
      }
    }

    // ★★E-03乙（T-11+ · Y-E2 定音）：**一档最多一程在途**。
    //   · 无 open 珠 ⇒ 原行为；
    //   · 同 `clientRequestId` ⇒ 交给 `openMovementBead` 的既有幂等早退（返回原珠，不 409）；
    //   · 不同/无 key ⇒ **409 MOVEMENT_OPEN_EXISTS** + entryId/息数/canResume，**不创建第二颗**。
    //   ★不自动封旧珠（自动封会误记抵达/写 A0/迁位）——旧珠由玩家在弹层里选「继续/结束」。
    const existingOpen = await PlayerMovementBeadService.findOpenPlayerMovementBead({ gameId, saveId });
    if (existingOpen) {
      const sameRequest = !!clientRequestId
        && String(existingOpen.clientRequestId || '') === String(clientRequestId);
      if (!sameRequest) {
        const odd = existingOpen.movementMeta || {};
        const oddBreath = Number(odd.breathCount) || 0;
        const oddMax = Number(odd.maxBreaths) || 0;
        try {
          const { probe } = require('../utils/probeLogger');
          probe('playermove-open-blocked', `档=${String(saveId).slice(-8)} 珠=${existingOpen.entryId}`
            + ` 息=${oddBreath}/${oddMax} 键=${clientRequestId || '-'}`);
        } catch (_) { /* 埋点静默 */ }
        return ResponseUtil.error(res, '上一程还没走完（可续程或结束这一程）', 409, {
          code: 'MOVEMENT_OPEN_EXISTS',
          entryId: existingOpen.entryId,
          breathCount: oddBreath,
          maxBreaths: oddMax,
          canResume: true
        });
      }
    }

    // 与 `/invite` 同一判定（同一批服务函数，不复制逻辑）
    try { await PositionAuthority.releaseIfNoInteraction({ saveId, gameTime }); }
    catch (e) { Logger.warn('[Movement] 随行解除判定失败（不阻断移动）:', e.message); }

    const judge = await PlayerMovementBeadService.judgeInvitation({
      gameId, saveId, characterId, destination, customText
    });
    try {
      const { probe } = require('../utils/probeLogger');
      probe('playermove-open-judge', `判定=${judge.decision} 由=${judge.reason} 档=${String(saveId).slice(-8)} NPC=${characterId} 目的=${destination}`);
    } catch (_) { /* 埋点静默 */ }

    if (judge.decision !== PlayerMovementBeadService.COMPANION_DECISION.AGREE) {
      return ResponseUtil.success(res, {
        decision: judge.decision,
        response: judge.response,
        options: judge.options
      });
    }

    const npcFromScene = await PositionAuthority.resolveNpcFromScene({
      saveData: save.data, characterId, gameId, saveId, gameTime, fallback: fromScene,
      wantEnroute: true          // ★S4 件B：在途可见（观测；行为不变·候 S4b）
    });
    if (PositionAuthority.isEnroute(npcFromScene)) { try { require('../utils/probeLogger').probe('同行-起点', '在途（暂按 fromScene 兜底·候 S4b）'); } catch (_) { /* 埋点静默 */ } }
    const beadFromScene = (npcFromScene && npcFromScene !== destination) ? npcFromScene : fromScene;

    // ★★P2-C（QIXI-20261021 · 行3/Y-16）：**出发锚单读口**（`/open` 不补 closeDialogue，Y-8）。
    //   · fromScene 取**对话珠 `spacetime.sceneId`**（玩家刚聊完的场景），不是 `beadFromScene`
    //     （NPC 起点权威，可能不同）；无已封对话珠 ⇒ null（**无锚不编**）；
    //   · 读一次 ⇒ 同时喂 `buildSceneContext`（两链同源）与 `openMovementBead`（落库）。
    // ★Y-8（雷 2026-10-21）：理论上“移动即应封当前对话珠”，旧工作已在
    //   `/api/user/saves/:id/move`（userSaves.js:1073-1090）、`/time`（:1345-1355）、
    //   `/invite`（本文件 :535-550）、`/respond`（:621/:659）里做 closeDialogue；
    //   **本交互通道暂不补封**：避免与 A0/来路包/位置写口叠加出新 bug。
    //   因此本路由允许“对话珠 open + 移动珠 open”并存；`allowOpen:false` 只保证锚不取 open 珠。
    //   技术债登记：`INV-20261021-Y8_移动即封对话珠_旧工作与现状.md`；日后二选一（进 `/open` 前封 / 409 拒绝）。
    const departureAnchor = await DialogueBeadService.getDepartureAnchor({
      gameId,
      saveId,
      sceneId: fromScene,
      // 只认**已封**对话珠（X-1/GOV：刚聊完；open 对话珠另有并存语义）
      allowOpen: false,
      gameTime,
      toScene: destination,
      actualDestination: destination
    });

    // 上下文先备好（与 `/invite` 同一处接法：AI 的料 + 生成函数）
    // ★A-13 刀二（甲）：跨珠来路 —— 读上一程（读口自带 try/catch；再兜一层，绝不阻塞移动）
    let lastJourney = null;
    try { lastJourney = await NarrativeLedger.readLastJourney({ saveId }); } catch (_) { lastJourney = null; }
    const aiDecision = await CapabilityGate.resolveMovementAiEnabled({ userId, saveId });
    const movementSceneCtx = await MovementNarrative.buildSceneContext({
      enabled: aiDecision.enabled,
      lastJourney,
      saveData: save.data,
      gameId,
      characterId,
      fromScene: beadFromScene,
      toScene: destination,
      departureAnchor
    });

    const opened = await PlayerMovementBeadService.openMovementBead({
      gameId,
      saveId,
      playerId: userId,
      characterId,
      fromScene: beadFromScene,
      toScene: destination,
      gameTime,
      clientRequestId,
      // ★P2-C（行3/Y-16）：落 `metadata.departureAnchor`（Mixed；不进 `movementMeta` strict）
      departureAnchor,
      narrativeContext: movementSceneCtx,
      generateFn: await MovementNarrative.resolveGenerateFn({
        enabled: aiDecision.enabled,
        userId, gameId, saveId, gameTime, sceneCtx: movementSceneCtx
      })
    });

    return ResponseUtil.success(res, {
      decision: judge.decision,
      response: judge.response,
      options: judge.options,
      deduped: !!opened?.idempotentHit,
      // ★两个键、两种用途，**不合并**：
      //   `bead` = 旧形状（纳象/凝缩/同位移动的回包契约，前端已有渲染路径，`toEqual` 钉着）
      //   `interactive` = 交互通道的形状（本息/全段落/进度/能否结束）
      //   ★被放弃的方案：只给 `interactive` —— 纳象（initialHexagram/resonance）就得
      //     在它里面再抄一遍；只给 `bead` —— 前端拿不到首息正文与进度。
      bead: buildBeadPayload(opened),
      interactive: buildInteractivePayload(opened),
      // ★交互通道的入口读数（放顶层：前端据此决定"要不要显示输入框/结束按钮"）
      movementPhase: opened?.movementPhase || null,
      nextBreathIndex: opened?.nextBreathIndex || null,
      canEnd: opened?.canEnd === true
    });
  } catch (error) {
    return handleInteractiveError(res, error);
  }
});

/**
 * @POST /api/movement/advance
 * 推进**一拍** / 玩家结束
 * Body: { saveId, entryId, playerInput?, action:'continue'|'end' }
 *
 * ★★P2 补丁（雷 §21.1 批评一）：一次请求 = **一拍**，不是一息。
 *   本拍起于奇数息（安检点）时，服务层会顺手再推一息到下一个生成点
 *   （`MOVEFLOW_BEAT_MERGE_ENABLED`，默认 true）⇒ 回包的 `bead.segment` 是 **AI 回应**，
 *   同拍的安检息在 `bead.checkpoint`（信息不丢），`bead.beat` 说明本拍产了哪几息。
 *   ★路由层**不判**合并（那是服务层的决定）：本层只把结果原样压进 `buildInteractivePayload`。
 *
 * ★★乙-3（本批）：`playerInput` **真消费**（改前只收不用）。
 *   · 本层做**唯一 HTTP 校验**：类型/长度/空白归一（见 `normalizePlayerInput`）；
 *   · 之后原样下传：服务把它塞进 `turn.playerInput`、prompt 的 `[玩家]` 段、余气投影；
 *   · ★时序口径（服务层注释为准）：**本拍要生成的那一息就变**；若该息是奇数息
 *     （规则安检·没有 prompt），顺延到下一个生成点（偶数息），只顺延一次。
 *     ★合并默认打开时，这一顺延在**同一拍内**就完成（不再跨请求）。
 *   · ★"沉默=继续"：没传/空/纯空白 ⇒ `playerInput=null` ⇒ prompt 里**不出现** `[玩家]` 段。
 *
 * ★为什么这里要**多读一次珠**（服务层里还会再读一次）：本层读是为了**备料**——
 *   `buildSceneContext` 需要起止场景与同行角色，`buildGenerateFn` 需要 userId/gameTime。
 *   ★权威判定仍在服务层：它自己重读珠、自己用条件更新加锁（不信任路由传来的状态）。
 *   ⇒ 这是"备料读 + 权威读"两读，不是"两个权威"。
 *
 * ★★§十九 抵达（雷 2026-10-19 定音）：本端点**不迁位置** —— 封珠（9 息自动封 / `action:'end'`）
 *   由服务层判定，迁位置也在服务层（`_migratePositionOnArrival`）。★本层若按
 *   `result.movementPhase === 'closed'` 再迁一次，就是"同一个决定两处判据"（判例㉑），
 *   而且 `end` 分支还得为取 `endScene` 多读一次珠 —— 那一读纯属为绕层而付的成本。
 */
router.post('/advance', async (req, res) => {
  try {
    const { saveId, entryId, playerInput: rawPlayerInput, action } = req.body || {};
    const userId = req.userId;

    if (!saveId || !entryId) {
      return ResponseUtil.error(res, 'saveId、entryId 为必填参数', 400);
    }
    if (!userId) {
      return ResponseUtil.error(res, '未登录', 401);
    }
    const act = action == null || action === '' ? 'continue' : String(action);
    if (act !== 'continue' && act !== 'end') {
      return ResponseUtil.error(res, "action 必须是 'continue' | 'end'", 400);
    }

    // ★乙-3：输入校验先于一切备料（类型/长度不合法 ⇒ 不查场景、不建 AI 函数、不落库）
    const normalizedInput = normalizePlayerInput(rawPlayerInput);
    if (normalizedInput.error) {
      return ResponseUtil.error(res, normalizedInput.error, 400, { code: 'MOVEMENT_BAD_PLAYER_INPUT' });
    }
    const playerInput = normalizedInput.value;

    const save = await UserSave.findById(saveId).lean();
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    const gameId = save.gameId;
    const gameTime = save?.data?.worldState?.gameTime || null;

    // 备料（只在 continue 时需要：end 不生成任何文字，不必查场景/不必建 AI 函数）
    let narrativeContext = null;
    let generateFn = null;
    if (act === 'continue') {
      const head = await ChronicleV2.findOne({ entryId, saveId }).lean();
      if (!head) {
        return ResponseUtil.error(res, '移动珠不存在', 404);
      }
      const mm = head.movementMeta || {};
      const characterId = (head.metadata && head.metadata.companionCharacterId)
        || (Array.isArray(mm.participants) ? mm.participants.find(p => p && p !== userId) : null)
        || null;
      // ★A-13 刀二（甲）：跨珠来路 —— 读上一程（读口自带 try/catch；再兜一层，绝不阻塞移动）
      let lastJourney = null;
      try { lastJourney = await NarrativeLedger.readLastJourney({ saveId }); } catch (_) { lastJourney = null; }
      const aiDecision = await CapabilityGate.resolveMovementAiEnabled({ userId, saveId });
    narrativeContext = await MovementNarrative.buildSceneContext({
      enabled: aiDecision.enabled,
        lastJourney,
        saveData: save?.data,
        gameId,
        characterId,
        // ★C2：把**全部同行者**给上下文快照（`characterId` 只是主同行者）。
        //   为什么：导演链路要给"每个同行者"跑 perceive；只给主同行者会让多人同行时
        //   其他人没有感知层（导演只能按名单写、不能按她们的内心写）。
        //   玩家 id 也在 `mm.participants` 里，但 Character 查不到玩家档 ⇒ 自然过滤。
        participantIds: Array.isArray(mm.participants) ? mm.participants : [],
        fromScene: mm.startScene || '',
        toScene: mm.endScene || '',
        // ★P2-C：开程时落库的出发锚从**珠上**再读一次喂 prompt（两链同源；旧珠无该键 ⇒ null）
        departureAnchor: (head.metadata && head.metadata.departureAnchor) || null
      });
      generateFn = await MovementNarrative.resolveGenerateFn({
        enabled: aiDecision.enabled,
        userId, gameId, saveId, gameTime, sceneCtx: narrativeContext,
        // ★C2：entryId 进"每珠 1 次感知"的缓存键（跨 `/advance` 请求复用；
        //   否则 5 息珠的 2~3 个生成点会把同行者感知跑 2~3 遍）。
        entryId
      });
    }

    const result = await PlayerMovementBeadService.advanceMovementBead({
      gameId,
      saveId,
      entryId,
      // ★乙-3：`playerInput` 已在上面归一（trim/压行/空白→null/类型与长度校验），
      //   这里原样下传；服务层负责"这一息用不用、顺延到哪一息"（本层不判时序）。
      //   ★本层**不**再 `String()` 一次：归一函数已经保证它是 string|null，
      //     再转一次只会掩盖"将来有人绕过校验直接传对象"的错（判例：单一校验点）。
      playerInput,
      action: act,
      generateFn,
      narrativeContext,
      playerId: userId,
      gameTime
    });

    try {
      const { probe } = require('../utils/probeLogger');
      probe('playermove-advance-http', `动作=${act} 珠=${entryId} 息=${result?.breathCount ?? '-'} 相位=${result?.movementPhase || '-'} 档=${String(saveId).slice(-8)} 输入=${playerInput == null ? '无' : String(playerInput).length}`);
    } catch (_) { /* 埋点静默 */ }

    // ★★V-27 K-4：`邀请-接续` **抵达行**（交互态 follow 走完 5 息 → arrivalSealed）。
    //   · 只在 `arrived===true` 时打；`幕间`/`选择` 从出发锚 `lastDialogueBeadId` 回读对话珠幕间（只读）；
    //   · 只对"有幕间"的接续打（她邀你 / 玩家邀她同一幕间机制）；无幕间（普通移动）不打本针；
    //   · 失败静默：探针不阻断抵达/回包。
    try {
      if (result && result.arrived === true) {
        const anchor = result.bead && result.bead.metadata && result.bead.metadata.departureAnchor;
        const lastDialogueBeadId = anchor && anchor.lastDialogueBeadId;
        let interlude = null;
        if (lastDialogueBeadId) {
          const dlg = await DialogueBeadService.getDialogueBeadById({
            gameId, saveId, entryId: String(lastDialogueBeadId)
          });
          interlude = (dlg && dlg.metadata && dlg.metadata.companionInterlude) || null;
        }
        // 只对"已 resolved 的幕间接续"打抵达行（她邀你 / 玩家邀她同一幕间机制）；
        // 普通移动（无幕间）或幕间尚未答复（非本链）不打，免得把无关到达读成"接续"。
        if (interlude && String(interlude.status || '') === 'resolved') {
          emitInviteContinuationProbe({
            interlude,
            resolved: true,
            choice: interlude.choice || '-',
            movementBead: result.bead,
            arrived: true
          });
        }
      }
    } catch (_) { /* 埋点静默：探针不是业务 */ }

    return ResponseUtil.success(res, {
      action: act,
      bead: buildInteractivePayload(result)
    });
  } catch (error) {
    return handleInteractiveError(res, error);
  }
});

/**
 * @GET /api/movement/journeys
 * ★T-10 / G3（P1-20261021-G3 §一 G3-3/4/5/6）· **行程回看（只读）**
 *
 * Query: `saveId`（必填）· `npcId?`（只看与某 NPC 同行）· `limit?`（默认 20/上限 50）· `offset?`
 * 数据面 = `movementBeadService.listJourneys`（唯一读口：玩家珠 + layer:1 + 同行判据 + 名字解析）。
 * ★`gameId` **服务端从 UserSave 派生**（跨档/跨游戏隔离；不信任前端传的 gameId）。
 * ★只读：不写 `dialogueHistory`/不建 `movementHistory`/不改重读（G3-8）。
 */
router.get('/journeys', async (req, res) => {
  try {
    const { saveId, npcId, limit, offset } = req.query || {};
    if (!saveId) return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    const save = await UserSave.findById(saveId).lean();
    if (!save) return ResponseUtil.error(res, '存档不存在', 404);
    // ★隔离双保险：gameId 只认存档上的，query 里的 gameId 一律忽略
    const gameId = save.gameId;
    if (!gameId) return ResponseUtil.error(res, '存档缺少 gameId', 409);

    const result = await MovementBeadService.listJourneys({ saveId, gameId, npcId, limit, offset });
    return ResponseUtil.success(res, result);
  } catch (error) {
    // ★F-16（TD-20261023-BACKLOOK）：**错误码 ≠ 用户文案**（`会典 80` 口径纪律）——
    //   原始 `error.message` 只进日志/probe，**不进响应**；上屏的是稳定可读文案 + 稳定码。
    Logger.error('[Movement] 行程回看失败:', error);
    try {
      const { probe } = require('../utils/probeLogger');
      probe('journey-read-failed', `档=${String((req.query && req.query.saveId) || '').slice(-8)} 原因=${String((error && error.message) || '').slice(0, 80)}`);
    } catch (_) { /* 埋点静默 */ }
    return ResponseUtil.error(res, '行程回看失败，请稍后重试', 500, { code: 'JOURNEY_READ_FAILED' });
  }
});

/**
 * @GET /api/movement/active
 * ★★E-03乙（T-11+ · Y-E2 定音）：**在途续程只读读口**。
 *   · 查本档玩家 open 珠（`ownerType=player/layer1/phase=open`）⇒ 返回现有 `interactive` 形状
 *     （复用 `buildInteractivePayload`）+ 前端进模式所需 `resume` 上下文；
 *   · **不迁位、不推进时间、不写新珠、不封旧珠**；无 open ⇒ 404 `MOVEMENT_NO_OPEN`（前端据此回落）。
 *   · `gameId` 从 `UserSave` 派生（不信任前端）；鉴权沿用 movement 路由既有 optionalAuth。
 */
router.get('/active', async (req, res) => {
  try {
    const { saveId } = req.query || {};
    if (!saveId) return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    const save = await UserSave.findById(saveId).lean();
    if (!save) return ResponseUtil.error(res, '存档不存在', 404);
    const gameId = save.gameId;
    if (!gameId) return ResponseUtil.error(res, '存档缺少 gameId', 409);

    const active = await PlayerMovementBeadService.findOpenPlayerMovementBead({ gameId, saveId });
    if (!active) {
      return ResponseUtil.error(res, '没有在途的移动行程', 404, { code: 'MOVEMENT_NO_OPEN' });
    }
    const resume = await PlayerMovementBeadService.buildResumeView(active);
    try {
      const { probe } = require('../utils/probeLogger');
      probe('playermove-resume', `珠=${active.entryId} 息=${resume ? resume.breathCount : '-'}/${resume ? resume.maxBreaths : '-'}`
        + ` 档=${String(saveId).slice(-8)}`);
    } catch (_) { /* 埋点静默 */ }

    return ResponseUtil.success(res, {
      // ★复用现有 interactive 形状（不新造第二套回包）
      interactive: buildInteractivePayload(active),
      // ★续程上下文（只读；前端据此进入同一移动层，`ctx.entryId` 复用同一颗珠）
      resume
    });
  } catch (error) {
    Logger.error('[Movement] 续程读口失败:', error);
    return ResponseUtil.error(res, '续程读取失败: ' + error.message, 500);
  }
});

module.exports = router;
// S2-3：自解析口径与窗口常量对测试开放（生产行为只经 /respond 使用）
module.exports.resolvePendingDestinationDialogueBead = resolvePendingDestinationDialogueBead;
module.exports.gameHoursBetween = gameHoursBetween;
module.exports.projectNaxiang = projectNaxiang;
module.exports.buildBeadPayload = buildBeadPayload;
// ★乙-1：交互通道的回包形状与错误映射对测试开放（生产只经 `/open` `/advance` 使用）
module.exports.buildInteractivePayload = buildInteractivePayload;
module.exports.handleInteractiveError = handleInteractiveError;
// ★乙-3：玩家输入的归一/校验对测试开放（生产只经 `/advance` 使用）——
//   P7 锚（改常量 ⇒ 行为变）直接调它，不必起 HTTP。
module.exports.normalizePlayerInput = normalizePlayerInput;
module.exports.RESPOND_RESOLVE_WINDOW_HOURS = RESPOND_RESOLVE_WINDOW_HOURS;
module.exports.RESPOND_RESOLVE_CANDIDATE_LIMIT = RESPOND_RESOLVE_CANDIDATE_LIMIT;
// ★N14：窗口注入 = **测试专用显式通道**（非 HTTP·非生产语义）
module.exports.__setResolveWindowOverrideForTest = __setResolveWindowOverrideForTest;
module.exports.__effectiveWindowHours = effectiveWindowHours;

