'use strict';

/**
 * 本命静态五行展示分布（只展示，不判定）。
 * I1c：单一纯度出口；xiangshuField.fiveElementsOfHexagram 与 Character.deriveFiveElements 共用。
 * 形状五个键均为 0..1 finite number 且总和≈1；缺键/越界/NaN→null（不把0/缺当合法分布）。
 */
const FIVE_ELEMENT_KEYS = ['metal', 'wood', 'water', 'fire', 'earth'];
const ELEMENT_TO_KEY = { 金: 'metal', 木: 'wood', 水: 'water', 火: 'fire', 土: 'earth' };

function normalizeFiveElements(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  let sum = 0;
  for (const key of FIVE_ELEMENT_KEYS) {
    const v = raw[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return null;
    out[key] = v;
    sum += v;
  }
  if (Math.abs(sum - 1) > 1e-9) return null;
  return out;
}

/** 上卦五行×0.55 + 下卦五行×0.45；同五行=1。 */
function fiveElementsFromTrigramElements(upperElement, lowerElement) {
  const u = ELEMENT_TO_KEY[upperElement];
  const l = ELEMENT_TO_KEY[lowerElement];
  if (!u || !l) return null;
  const out = { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 };
  if (u === l) out[u] = 1;
  else { out[u] = 0.55; out[l] = 0.45; }
  return out;
}

module.exports = { FIVE_ELEMENT_KEYS, normalizeFiveElements, fiveElementsFromTrigramElements };
