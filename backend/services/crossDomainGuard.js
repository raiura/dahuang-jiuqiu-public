/**
 * crossDomainGuard — ★T4「一辰一展开态」的**唯一写口闸 + 唯一读口**（INV-1 跨域单开）
 *
 * ## 判据根（不是"防冲突"，是"边界"）
 *   `元册 24:159/161`：辰珠展开态 = 一个"长形态、高分辨率"的交互封进一颗辰珠内部；
 *   「**辰是成象的硬边界，展开态是边界内的弹性叙事**」。
 *   ⇒ **一颗辰的内部只能有一个展开态**：
 *      · `scene` = 对话珠展开中（场景内的展开）
 *      · `road`  = 玩家移动珠展开中（路上的展开）
 *      · `null`  = 无展开态（含"只有幕间 I"—— 幕间是两者之间的**空档**，不占名额，D7）
 *
 * ## 两层 API（本模块是唯一判源，别处不许各写一份）
 *   · **写口闸** `assertEntry({ gameId, saveId, intent, allowHandover })`
 *       —— 四入口（`/open`、`POST /dialogue`、`/invite`、`/respond`）各接一次；
 *          `intent ∈ { open_movement, send_dialogue, invite, follow }`。
 *   · **读口** `getActiveExpansion({ gameId, saveId }) → { domain, beadId, sinceChen }`
 *       —— 前端/后端/探针统一从这里问"现在在哪一层"，不许各自 `if (movementPhase==='open')` 各判一份。
 *
 * ## ★两条硬约束（P1 实测，违者 12 万假信号 / 误伤 stay）
 *   · **C-1 对话展开必须复用 `DialogueBeadService.findOpenDialogueBeads`**
 *     （`eventType:'dialogue'` + `phase≠closed` + `ownerType==='scene'`）。
 *     **绝不许**裸查 `vrc.dialogue_meta.phase === 'open'` —— `chronicle-v2.js` 的 `default: OPEN`
 *     让 121,239 颗非对话珠带 `phase:'open'`（真对话珠仅 181）⇒ 闸会永久误拒。
 *   · **C-2 移动展开必须复用 `PlayerMovementBeadService.findOpenPlayerMovementBead`**
 *     （`ownerType:'player'` + `layer:1` + `beadType:'movement'` + `movementPhase:'open'`）。
 *     **绝不许**用 `beadType:'movement'` 粗判 —— 存在 49 颗观外珠（`character` + 无 movementPhase）
 *     与 scene/player 旧珠；粗判会 false positive，且 `stay` 路径会建观外珠（误伤 A-22/A-23）。
 *
 * ## C-5：`getActiveExpansion` 不新增"判源"
 *   状态只从上面两个既有读口来；`sinceChen` 用 T3 的 `PendingState.chenOf`。
 *   仅在调用方没给 `gameId` 时补读一次存档的 `gameId`（**定位键**，不是新判源），且失败 ⇒ `domain:null`。
 *
 * ## T4-3 输入归属唯一（D5）
 *   一次玩家输入只能落一个展开态。三条"读组合"：
 *     · 对话链落点：共享对话珠 `segments[].speakerId==='player'`
 *     · 移动链落点：移动珠 `metadata.playerInputTurn` / `metadata.playerInputTurns[]`
 *     · `worldState.pendingPlayerUtterance` = **交接便签**（移动写、对话读+清）—— **不是当次落点**，不计入
 *   同一请求在**两个载体**里出现同一句玩家原话 ⇒ `INPUT_LANDING_CONFLICT`（拒 + probe）。
 */

'use strict';

const Logger = require('../utils/logger');

/** 展开域（唯一枚举；新增域须先改本表 + 判据 D1~D7） */
const EXPANSION_DOMAIN = Object.freeze({
  SCENE: 'scene',
  ROAD: 'road'
});

/** intent → 目标域；`allowHandover` = 允许"另一域正开着"时**同一请求内**完成交接（I→M） */
const INTENTS = Object.freeze({
  open_movement: { target: EXPANSION_DOMAIN.ROAD, allowHandover: false },
  send_dialogue: { target: EXPANSION_DOMAIN.SCENE, allowHandover: false },
  invite: { target: EXPANSION_DOMAIN.ROAD, allowHandover: true },
  follow: { target: EXPANSION_DOMAIN.ROAD, allowHandover: true }
});

/** 拒绝文案（★C-4：新写；**不可复用** `openExistsMsg` 的"同域续程"语义） */
const REJECT = Object.freeze({
  DIALOGUE_OPEN_EXISTS: {
    status: 409,
    message: '你正在与她对话中——这一辰的展开在场景里。先结束这段对话，再上路。'
  },
  ROAD_OPEN_EXISTS: {
    status: 409,
    message: '你正走在路上——这一辰的展开在途中。走完这一程（或用 /advance 结束）之后，再开口说话。'
  },
  INPUT_LANDING_CONFLICT: {
    status: 409,
    message: '同一句输入被两条链同时接住了（一辰一展开态）。这一句没有生效，请重发一次。'
  }
});

function _probe(point, msg) {
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') probe(point, msg);
  } catch (_) { /* 埋点静默：闸不许成为故障源 */ }
}

function _short(saveId) { return String(saveId || '').slice(-8); }

/** 展开起点辰（C-5：唯一辰源 = T3 的 `PendingState.chenOf`；取不到 ⇒ null，不编） */
function _sinceChenOf(bead) {
  if (!bead) return null;
  let chenOf = null;
  try { chenOf = require('./pendingState').chenOf; } catch (_) { chenOf = null; }
  if (typeof chenOf !== 'function') return null;
  const candidates = [
    bead.spacetime,
    bead.metadata && bead.metadata.startGameTime,
    bead.vrc && bead.vrc.gameTime,
    bead.movementMeta && bead.movementMeta.startGameTime
  ];
  for (const gt of candidates) {
    if (!gt || typeof gt !== 'object') continue;
    try {
      const c = chenOf(gt);
      if (c != null) return c;
    } catch (_) { /* 下一候选 */ }
  }
  return null;
}

/** 定位键补读（仅当调用方没给 gameId；失败 ⇒ null，域判随之为 null） */
async function _resolveGameId(saveId, gameId) {
  if (gameId) return gameId;
  if (!saveId) return null;
  try {
    const models = require('../models');
    const q = models.UserSave.findById(saveId);
    const q2 = (q && typeof q.select === 'function') ? q.select('gameId') : q;
    const doc = (q2 && typeof q2.lean === 'function') ? await q2.lean() : await q2;
    return doc?.gameId || null;
  } catch (e) {
    Logger.warn('[CrossDomainGuard] gameId 定位补读失败（域判视为无）:', e.message);
    return null;
  }
}

/**
 * ★内部单次读取：把"对话展开 / 移动展开"两颗候选珠一次读齐（只走两个既有读口）。
 * @returns {Promise<{dialogueBead:object|null, movementBead:object|null, gameId:string|null}>}
 */
async function _inspect({ gameId = null, saveId } = {}) {
  const empty = { dialogueBead: null, movementBead: null, gameId: null };
  if (!saveId) return empty;
  const gid = await _resolveGameId(saveId, gameId);
  if (!gid) return empty;

  let dialogueBead = null;
  let movementBead = null;

  // C-1：只许走 `findOpenDialogueBeads`（route 层单测里若被整模块桩掉，退回同模块的
  //   `hasOpenDialogue`——它内部同样调 `findOpenDialogueBeads`，语义不降级）。
  try {
    const DBS = require('./dialogueBeadService');
    if (typeof DBS.findOpenDialogueBeads === 'function') {
      const r = await DBS.findOpenDialogueBeads(gid, saveId);
      if (r && r.sharedBead) dialogueBead = r.sharedBead;
      else if (r && r.characterBeads && typeof r.characterBeads.size === 'number' && r.characterBeads.size > 0) {
        dialogueBead = Array.from(r.characterBeads.values())[0] || null;
      }
    } else if (typeof DBS.hasOpenDialogue === 'function') {
      const open = await DBS.hasOpenDialogue(gid, saveId);
      dialogueBead = open ? { __viaHasOpenDialogue: true, entryId: null } : null;
    }
  } catch (e) {
    Logger.warn('[CrossDomainGuard] 对话展开读口失败（视为无，不阻断）:', e.message);
  }

  // C-2：只许走四条件精确读口
  try {
    const PMBS = require('./playerMovementBeadService');
    if (typeof PMBS.findOpenPlayerMovementBead === 'function') {
      movementBead = await PMBS.findOpenPlayerMovementBead({ gameId: gid, saveId });
    }
  } catch (e) {
    Logger.warn('[CrossDomainGuard] 移动展开读口失败（视为无，不阻断）:', e.message);
  }

  return { dialogueBead, movementBead, gameId: gid };
}

/** 由两颗候选珠合成"当前展开态"（读口唯一实现） */
function _expansionOf({ dialogueBead, movementBead }) {
  if (movementBead && movementBead.entryId) {
    return { domain: EXPANSION_DOMAIN.ROAD, beadId: movementBead.entryId, sinceChen: _sinceChenOf(movementBead) };
  }
  if (dialogueBead && (dialogueBead.entryId || dialogueBead.__viaHasOpenDialogue)) {
    return { domain: EXPANSION_DOMAIN.SCENE, beadId: dialogueBead.entryId || null, sinceChen: _sinceChenOf(dialogueBead) };
  }
  return { domain: null, beadId: null, sinceChen: null };
}

/**
 * ★T4-2 唯一读口：现在在哪一层展开？
 * @returns {Promise<{domain:'scene'|'road'|null, beadId:string|null, sinceChen:number|null}>}
 */
async function getActiveExpansion({ gameId = null, saveId } = {}) {
  const insp = await _inspect({ gameId, saveId });
  return _expansionOf(insp);
}

/** 从 trail 载体里取玩家原话（对话链：`vrc.dialogue_meta.segments[]` 里 speakerId==='player'） */
function _dialoguePlayerTexts(dialogueBead) {
  // ★实读形状（生产库 + `chronicle-v2.js:573`）：对话段落在 `vrc.dialogue_meta.segments[]`，
  //   不是珠顶层 `segments`（顶层是移动珠/`movementMeta` 那一族）。两种都认，防旧形态。
  const meta = (dialogueBead && dialogueBead.vrc && dialogueBead.vrc.dialogue_meta) || {};
  const segs = Array.isArray(meta.segments)
    ? meta.segments
    : (Array.isArray(dialogueBead && dialogueBead.segments) ? dialogueBead.segments : []);
  return segs
    .filter((s) => s && s.speakerId === 'player' && typeof s.text === 'string')
    .map((s) => s.text.trim())
    .filter(Boolean);
}

/** 从移动珠里取玩家原话（移动链：metadata.playerInputTurn / playerInputTurns[]） */
function _movementPlayerTexts(movementBead) {
  const md = (movementBead && movementBead.metadata) || {};
  const out = [];
  const one = md.playerInputTurn;
  if (one && typeof one.text === 'string' && one.text.trim()) out.push(one.text.trim());
  if (Array.isArray(md.playerInputTurns)) {
    for (const t of md.playerInputTurns) {
      if (t && typeof t.text === 'string' && t.text.trim()) out.push(t.text.trim());
    }
  }
  return out;
}

/**
 * ★T4-3 输入归属检测（纯函数，C-5：不查库）。
 * ★`worldState.pendingPlayerUtterance` 是**交接便签**（移动写、对话读+清）⇒ **不计入落点**。
 * @returns {{conflict:boolean, texts:string[]}}
 */
function detectDualInputLanding({ dialogueBead = null, movementBead = null } = {}) {
  const d = new Set(_dialoguePlayerTexts(dialogueBead));
  if (!d.size) return { conflict: false, texts: [] };
  const m = _movementPlayerTexts(movementBead);
  const overlap = [...new Set(m.filter((t) => d.has(t)))];
  return { conflict: overlap.length > 0, texts: overlap };
}

/**
 * ★T4-1 唯一写口闸（四入口各接一次）。
 *
 * 规则（D1/D4/D7）：
 *   · 无展开态（`domain:null`，含**只有幕间**）⇒ 放行（幕间不占名额）
 *   · 展开态 = 目标域 ⇒ 放行（同域"续程/幂等"由下游既有预检裁决，闸不重复判）
 *   · 展开态 ≠ 目标域：
 *       - 目标 `road` 且 `allowHandover` ⇒ **放行**（I→M 交接：调用方须在**同一请求**内封对话珠，D2）
 *       - 否则拒：`DIALOGUE_OPEN_EXISTS`（此时想上路）/ `ROAD_OPEN_EXISTS`（此时想开口）
 *   · 先查 D5：两载体出现同一句玩家原话 ⇒ `INPUT_LANDING_CONFLICT`（更严重，优先报）
 *
 * @param {{gameId?:string|null, saveId:string, intent:'open_movement'|'send_dialogue'|'invite'|'follow', allowHandover?:boolean}} p
 * @returns {Promise<{ok:boolean, status?:number, code?:string, message?:string, expansion:object}>}
 */
async function assertEntry({ gameId = null, saveId, intent, allowHandover = null } = {}) {
  const rule = INTENTS[intent];
  if (!rule) throw new Error(`[CrossDomainGuard] 未知 intent: ${intent}`);

  const insp = await _inspect({ gameId, saveId });
  const expansion = _expansionOf(insp);

  // ★D5 先判：同一句输入同时落两条链（比"两域同开"更根本：那是同一输入被写了两份）
  const dual = detectDualInputLanding({ dialogueBead: insp.dialogueBead, movementBead: insp.movementBead });
  if (dual.conflict) {
    const rej = REJECT.INPUT_LANDING_CONFLICT;
    _probe('交接-输入归属冲突', `档=${_short(saveId)} 意图=${intent} 同句=${dual.texts.map((t) => t.slice(0, 20)).join('|')}`);
    Logger.warn(`[CrossDomainGuard] 输入归属冲突（一辰一展开态）：intent=${intent} save=${_short(saveId)}`);
    return { ok: false, status: rej.status, code: 'INPUT_LANDING_CONFLICT', message: rej.message, expansion, conflictTexts: dual.texts };
  }

  if (!expansion.domain) return { ok: true, expansion };
  if (expansion.domain === rule.target) return { ok: true, expansion };

  const handover = allowHandover == null ? rule.allowHandover : !!allowHandover;
  if (rule.target === EXPANSION_DOMAIN.ROAD && expansion.domain === EXPANSION_DOMAIN.SCENE && handover) {
    _probe('交接-放行', `档=${_short(saveId)} 意图=${intent} 场景→路上（同请求交接，须封珠） 珠=${expansion.beadId || '-'}`);
    return { ok: true, expansion, handover: true };
  }

  const code = rule.target === EXPANSION_DOMAIN.ROAD ? 'DIALOGUE_OPEN_EXISTS' : 'ROAD_OPEN_EXISTS';
  const rej = REJECT[code];
  _probe('交接-跨域拒绝', `档=${_short(saveId)} 意图=${intent} 现域=${expansion.domain} 目标=${rule.target} 珠=${expansion.beadId || '-'}`);
  Logger.warn(`[CrossDomainGuard] 跨域拒绝：intent=${intent} save=${_short(saveId)} 现域=${expansion.domain} 目标=${rule.target}`);
  return { ok: false, status: rej.status, code, message: rej.message, expansion };
}

module.exports = {
  EXPANSION_DOMAIN,
  INTENTS,
  REJECT,
  getActiveExpansion,
  assertEntry,
  detectDualInputLanding,
  // 内部件（仅供锚/探针构造用，业务别绕过 assertEntry）
  _inspect,
  _expansionOf,
  _dialoguePlayerTexts,
  _movementPlayerTexts
};
