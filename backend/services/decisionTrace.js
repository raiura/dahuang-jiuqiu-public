/**
 * decisionTrace —— 决断「追溯面」（★★P0 · **只读** · 零行为变更）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 缘起（`MASTER-20260920-DECISION_决断施工总纲.md` · 雷 2026-09-20 定音「可以开始 P0 了，我们先走走看」）
 *
 *   雷的话：「落点我们可以不需要新造决断珠，但**我建议做一个思考，怎么方便去侦察和找到问题**。
 *           **如果不好追溯，那么就需要做一颗珠子。**」
 *
 *   ⇒ 故 P0 **不造珠、不改行为**，只做三件：
 *     ① **形状**：`specialSchedules[].originYaoChange`（行侧回指·已在 `models/characterSchedule.js` 声明）
 *     ② **追溯**：把「行 → 变 → 珠/经历」串成一条链（本文件 `traceDecision`）
 *     ③ **侦察**：统一探针格式（`probeDecision`）+ 常驻只读侦察器（`scripts/check-decision-trace.js`）
 *
 * ── 追溯四问（`元册 30-决断篇` §10.0）─────────────────────────────────────
 *   ① 行 → 变：这次行改，因**哪一次变**？      ← 本文件答（读 `originYaoChange.triggerBeadId`）
 *   ② 变 → 珠：这次变，因**哪颗珠**？          ← 本文件答（用 `triggerBeadId` 反查 `yaoHistory`）
 *   ③ 判定 → 理由：AI 怎么判的？               ← P3 答（本文件只留探针位）
 *   ④ 观测面：事后怎么看？                     ← `scripts/check-decision-trace.js`
 *
 * ── ★判据（总纲 §五）：「审计用引用，叙事用珠子」──────────────────────────
 *   本文件是"引用"侧（**零新概念**）。若出现三条件之一（玩家要读到理由 / 要参与召回凝练 /
 *   反核要求逐条独立对账）⇒ **就地升格立珠**（`beadType:'decision'`）。
 *
 * ── 纪律 ─────────────────────────────────────────────────────────────────
 *   · 本文件**只读 + 纯函数**：不连库、不写库、不改任何状态（P2 才接线写侧）；
 *   · **不构造假值**：查不到就返回 `null` + 断点说明（判例：勿构造假值）；
 *   · **绝不静默**：链断/缺证据 ⇒ 必须出现在返回值里，供侦察器与探针显形。
 * ═══════════════════════════════════════════════════════════════════════════
 */

'use strict';

/** 行侧回指的字段名（唯一来源·schema 同步见 `models/characterSchedule.js`） */
const ORIGIN_FIELD = 'originYaoChange';
/**
 * ★★来路锚的字段名（**与真库同口径**·2026-09-20 实测前勘察改正）：
 *   生产 `yaoHistory[]` 条目的真实键是 **`beadId`**（逐字实证·存档 3516：
 *   `{fromHexagram,toHexagram,changedYao,trigger,beadId:"chnv2_...",timestamp,driftAmount,level}`）。
 *   ⇒ 契约字段一律用 **`beadId`**；`triggerBeadId` 仅作**旧名兼容读取**（②-3：一处概念一个名）。
 */
const BEAD_KEY = 'beadId';
const BEAD_KEY_LEGACY = 'triggerBeadId';
/** 宽容取「来路珠 id」（正名优先·旧名兜底） */
function beadIdOf(obj) {
  if (!obj) return '';
  return String(obj[BEAD_KEY] || obj[BEAD_KEY_LEGACY] || '');
}

/**
 * ★构造「行侧回指」（**纯函数**·写入点在 P2）
 * @param {Object} p
 * @param {String} p.beadId - 造成这次变的珠子（来路锚·**必填**；`triggerBeadId` 为旧名兼容）
 * @param {Array<Number>} [p.changedYao] - 动了哪几爻（★0-based 索引）
 * @param {Date|String} [p.at] - 变落账时刻
 * @param {String} [p.scope] - 决断范围（chen|event|permanent）
 * @returns {Object|null} 形状；缺来路珠 ⇒ **返回 null**（无来路不许出行·第二组守恒律）
 */
function buildOriginYaoChange({ beadId, triggerBeadId, changedYao = [], at = null, scope = '' } = {}) {
  const id = beadIdOf({ beadId, triggerBeadId });
  if (!id) return null;                                  // ★无来路 ⇒ 不造
  return {
    beadId: id,
    changedYao: (Array.isArray(changedYao) ? changedYao : []).map(Number).filter((n) => !Number.isNaN(n)),
    at: at ? (at instanceof Date ? at : new Date(at)) : null,
    scope: String(scope || '')
  };
}

/** 取角色存档级状态（容忍缺失·不抛） */
function _charState(saveState, characterId) {
  const cs = saveState?.characterStates;
  if (!cs) return null;
  if (typeof cs.get === 'function') return cs.get(String(characterId)) || null;
  return cs[String(characterId)] || null;
}

/** 取 `yaoHistory` 数组（容忍空壳） */
function _yaoHistory(saveState, characterId) {
  const st = _charState(saveState, characterId);
  const hist = st?.yaoHistory;
  return Array.isArray(hist) ? hist : [];
}

/**
 * ★取「**最近这次变**」（`yaoHistory` 末条）—— 供读侧的**爻变条件**匹配（`condition.yaoChange`）
 *
 *   ★为什么必须有单一出处（2026-09-21 雷实测事故）：舞台（`routes/scenes.js`）与
 *     对话/VRC（`dialogueService._getPresentCharacters`）原先**各自决定"传不传变"** ⇒ 一边传一边不传
 *     ⇒ **同一角色在同一辰：舞台有她（有 CG），对话链当她不在**（"她到底在不在"有了两个答案）。
 *   ⇒ 来路口径自此**只此一处**（判例㉑ 单口径）：任何需要"把这次变"送进 `querySchedule` 的读口都调本函数。
 *
 *   ★真库口径：条目键是 **`beadId`**（旧名 `triggerBeadId` 兜底）；`changedYao` 是 **0-based 爻位索引**。
 *   ★无来路锚（无 `beadId`）⇒ 返回 `null` ⇒ 调用方**不传变**（第二组守恒律：无变不许出行）。
 *
 * @param {Object} saveState - `UserSave.data`（含 `characterStates`）
 * @param {String} characterId
 * @returns {{beadId: String, changedYao: Number[]}|null}
 */
function lastYaoChange(saveState, characterId) {
  const hist = _yaoHistory(saveState, characterId);
  if (!hist.length) return null;
  const e = hist[hist.length - 1];
  const beadId = beadIdOf(e);
  if (!beadId) return null;
  return { beadId, changedYao: Array.isArray(e.changedYao) ? e.changedYao.map(Number) : [] };
}

/**
 * ★整档的「最近这次变」表（`Map<characterId, {beadId, changedYao}>`）—— 批量读口用（如场景在场判定）
 * @param {Object} saveState - `UserSave.data`
 * @returns {Map<String, {beadId: String, changedYao: Number[]}>}
 */
function lastYaoChangeMap(saveState) {
  const out = new Map();
  const cs = saveState?.characterStates;
  if (!cs) return out;
  const ids = typeof cs.keys === 'function' ? Array.from(cs.keys()) : Object.keys(cs);
  for (const cid of ids) {
    const yc = lastYaoChange(saveState, cid);
    if (yc) out.set(String(cid), yc);
  }
  return out;
}

/**
 * ★在 `yaoHistory` 中反查「造成这次变的珠子」（追溯第②问）
 *   ★真库口径：条目的键是 **`beadId`**（旧名 `triggerBeadId` 兜底）
 * @returns {Object|null} 命中的条目（原样返回·不改写） 或 null
 */
function findYaoChangeByBead(saveState, characterId, beadId) {
  const want = String(beadId || '');
  if (!want) return null;
  const hist = _yaoHistory(saveState, characterId);
  // 从最新往回找（同一颗珠理论上只造成一次变；取最近一条更稳）
  for (let i = hist.length - 1; i >= 0; i--) {
    if (beadIdOf(hist[i]) === want) return hist[i];
  }
  return null;
}

/**
 * ★★追溯一条「行」的来路（**只读**）
 * @param {Object} p
 * @param {Object} p.saveState - `UserSave.data`（含 `characterStates`）
 * @param {String} p.characterId
 * @param {Object} p.scheduleEntry - 一条 `specialSchedules[]` 条目（或任何"行"的载体）
 * @returns {Object} {
 *   hasOrigin,               // 行侧有没有回指
 *   origin,                  // 回指内容（原样）
 *   yaoChange,               // 命中的 yaoHistory 条目（null = 断点）
 *   chainOk,                 // ★「行 → 变 → 珠」是否全链贯通
 *   missing,                 // 断点说明数组（**绝不静默**）
 *   summary                  // 一行式侦察摘要（供探针/对账面）
 * }
 */
function traceDecision({ saveState, characterId, scheduleEntry } = {}) {
  const missing = [];
  const origin = scheduleEntry?.[ORIGIN_FIELD] || null;
  const beadId = beadIdOf(origin);

  if (!origin) missing.push('行侧无 originYaoChange（来路未落账 ⇒ 该行今天不可追溯）');
  else if (!beadId) missing.push('originYaoChange 缺 beadId（来路锚为空）');

  let yaoChange = null;
  if (beadId) {
    yaoChange = findYaoChangeByBead(saveState, characterId, beadId);
    if (!yaoChange) missing.push(`yaoHistory 中查不到 beadId=${beadId}（★断点：变没落账，或珠号已失配）`);
  } else if (origin) {
    missing.push('无 beadId ⇒ 无从反查变（不猜测）');
  }

  const hasOrigin = !!origin;
  const chainOk = hasOrigin && !!yaoChange;

  const label = scheduleEntry?.name || scheduleEntry?.scheduleId || '(无名日程)';
  const summary = chainOk
    ? `链通：行[${label}] ← 变[${(yaoChange.changedYao || []).join(',') || '未记爻位'}] ← 珠[${beadId}]`
    : `★链断：行[${label}] · ${missing.join(' / ')}`;

  return { hasOrigin, origin, yaoChange, chainOk, missing, summary };
}

/**
 * ★统一探针（侦察面·供 P2 起在生产路径调用；P0 只提供，不调用）
 *   ★探针口径：一条一事件·键值成对·含"改前/改后"（便于事后对账）
 */
function probeDecision({ point = '变→行', characterId = '-', origin = null, before = '', after = '', extra = '' } = {}) {
  const beacon = beadIdOf(origin) || '无来路';
  const msg = `[决断] ${point} 角色=${characterId} 依据珠=${beacon} 改前=${before || '-'} 改后=${after || '-'}${extra ? ' ' + extra : ''}`;
  try {
    // 延迟 require：本文件在测试/脚本里被加载时不必拉起探针基建
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') probe('决断-追溯', msg);
  } catch (_) { /* 探针不可用 ⇒ 不阻塞（留痕纪律：埋点不许成为故障源） */ }
  return msg;
}

module.exports = {
  ORIGIN_FIELD,
  BEAD_KEY,
  BEAD_KEY_LEGACY,
  beadIdOf,
  buildOriginYaoChange,
  lastYaoChange,
  lastYaoChangeMap,
  findYaoChangeByBead,
  traceDecision,
  probeDecision
};
