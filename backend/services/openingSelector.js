/**
 * openingSelector —— 开场实例选择器（唯一实现 · 纯函数）
 *
 * 依据：DESIGN-20261112-OPENING-ARCH §二.2 / TD-20261112-OPENING-ARCH-P3A
 *
 * ── 为什么要有它 ─────────────────────────────────────────────────────────
 *   「出生地 = 开场地」：开档时按**实际出生地**（startSceneId）从 `config.opening.sequence[]`
 *   里选出一个实例；播放器、物化、读口三处共用同一个选择结果（档级记账），不得各自算。
 *   本文件只做选择，不读库、不写库、不打日志 ⇒ 可被任何调用方当成纯函数直测。
 *
 * ── 优先级（确定性）──────────────────────────────────────────────────────
 *   ① match.sceneId === startSceneId          ⇒ exact
 *   ② match.scenePrefixes[] 最长前缀命中       ⇒ prefix（按路径段边界）
 *   ③ match.any === true                      ⇒ any（通用型）
 *   ④ 都不命中                                 ⇒ none
 *   enabled === false 的实例跳过；同优先级按 sequence 顺序取第一条。
 *
 * @module services/openingSelector
 */

'use strict';

/**
 * 规范化 sceneId（去空白；非字符串 ⇒ ''）。
 * @param {*} v
 * @returns {String}
 */
function normalizeSceneId(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * 实例是否可用（有 id 且未被显式停用）。
 * @param {Object} inst
 * @returns {Boolean}
 */
function isUsableInstance(inst) {
  if (!inst || typeof inst !== 'object') return false;
  const id = typeof inst.id === 'string' ? inst.id.trim() : '';
  return id !== '' && inst.enabled !== false;
}

/**
 * 前缀命中（按路径段边界：`a/b` 命中 `a/b/c`，不命中 `a/bc`）。
 * @param {String} prefix
 * @param {String} sceneId
 * @returns {Boolean}
 */
function prefixHits(prefix, sceneId) {
  if (!prefix || !sceneId) return false;
  if (sceneId === prefix) return true;
  const base = prefix.endsWith('/') ? prefix : `${prefix}/`;
  return sceneId.startsWith(base);
}

/**
 * 从开场配置里选出本档要用的实例。
 *
 * @param {{version?:Number, sequence?:Array<Object>}|null} openingCfg - `getOpeningConfig` 的返回
 * @param {String} startSceneId - 实际出生地（`resolveStartScene(...).scene.sceneId`）
 * @returns {{instance: Object|null, matchType: 'exact'|'prefix'|'any'|'none'}}
 */
function selectOpeningInstance(openingCfg, startSceneId) {
  const sequence = openingCfg && Array.isArray(openingCfg.sequence) ? openingCfg.sequence : [];
  const sceneId = normalizeSceneId(startSceneId);
  if (!sceneId) return { instance: null, matchType: 'none' };

  const usable = sequence.filter(isUsableInstance);

  // ① exact：sceneId 严格相等（仅一位命中；多条时仍按 sequence 顺序取首条）
  for (const inst of usable) {
    const m = inst.match;
    if (m && typeof m === 'object' && normalizeSceneId(m.sceneId) === sceneId) {
      return { instance: inst, matchType: 'exact' };
    }
  }

  // ② prefix：最长前缀优先；同长度按 sequence 顺序取首条
  let best = null;
  for (const inst of usable) {
    const m = inst.match;
    if (!m || typeof m !== 'object' || !Array.isArray(m.scenePrefixes)) continue;
    for (const raw of m.scenePrefixes) {
      const prefix = normalizeSceneId(raw);
      if (!prefixHits(prefix, sceneId)) continue;
      if (!best || prefix.length > best.prefix.length) best = { instance: inst, prefix };
    }
  }
  if (best) return { instance: best.instance, matchType: 'prefix' };

  // ③ any：通用型（作者面约束：至多 1 条 ∧ 排末位——不在读取侧硬造，按序取首条）
  for (const inst of usable) {
    const m = inst.match;
    if (m && typeof m === 'object' && m.any === true) {
      return { instance: inst, matchType: 'any' };
    }
  }

  return { instance: null, matchType: 'none' };
}

module.exports = {
  selectOpeningInstance,
  // 测试挂点（纯函数·不改语义）
  _normSceneId: normalizeSceneId,
  _isUsableInstance: isUsableInstance
};
