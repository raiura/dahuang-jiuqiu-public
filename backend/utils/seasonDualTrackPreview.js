'use strict';

/**
 * D1-3 时令双轨 · 只读语义预览（雷 2026-12-29 定音 A）。
 *
 * 无运行时调用方，不重算 level/factors/baselines，不改 Field.read、fromCharacter
 * 或 fromBeads。只把既有原料的目标、时刻与来源说清；缺什么就 missing 什么。
 */

const DECISION_ID = 'DECIDE-20261228-XIANGSHU-D1-SEASON-DUAL';
const VALID_ELEMENTS = new Set(['金', '木', '水', '火', '土']);
const VALID_PALACE_TIMEBASES = new Set(['event', 'production-current', 'frozen']);

function _hexagramOf(profile, fieldRead) {
  const value = fieldRead ? profile?.self?.hexagram : profile?.hexagram;
  const name = typeof value === 'string' ? value : value?.name;
  return typeof name === 'string' && name.trim() ? name.trim() : null;
}

function _elementOf(profile, axis, fieldRead) {
  const value = axis === 'palace'
    ? (fieldRead ? profile?.self?.palaceElement : profile?.wuxing?.palaceElement)
    : profile?.wuxing?.baseElement;
  return typeof value === 'string' && VALID_ELEMENTS.has(value) ? value : null;
}

function _atCopy(at, missing) {
  if (!at || typeof at !== 'object' || Array.isArray(at)) {
    missing.push('asOf');
    return null;
  }
  const copy = { ...at };
  for (const field of ['year', 'month', 'day']) {
    if (copy[field] === undefined || copy[field] === null || copy[field] === '') {
      missing.push(`asOf.${field}`);
    }
  }
  if (!Number.isInteger(copy.hour) || copy.hour < 0 || copy.hour > 11) {
    delete copy.hour;
    missing.push('asOf.hour');
  }
  return copy;
}

function _result({ kind, hexagram, axis, element, at, timeBasis, source, basis, missing }) {
  return {
    mode: 'read-only-preview',
    runtimeWiring: 'none',
    kind,
    hexagram,
    target: { axis, element },
    asOf: { at, timeBasis },
    source,
    basis,
    missing,
    provenance: { decision: DECISION_ID }
  };
}

/** Field.read 与 fromCharacter 两种原料；source 必填以区分真实读路。 */
function readPalaceSeason({ profile, at = null, timeBasis = null, source = null, fromFieldRead = false } = {}) {
  const missing = [];
  const hexagram = _hexagramOf(profile, fromFieldRead);
  const element = _elementOf(profile, 'palace', fromFieldRead);
  if (!hexagram) missing.push('hexagram');
  if (!element) missing.push('target.element');
  const cleanSource = typeof source === 'string' && source.trim() ? source.trim() : null;
  if (!cleanSource) missing.push('source');
  const atCopy = _atCopy(at, missing);
  const validTimeBasis = typeof timeBasis === 'string' && VALID_PALACE_TIMEBASES.has(timeBasis);
  if (!validTimeBasis) missing.push('asOf.timeBasis');
  return _result({
    kind: 'palace-season',
    hexagram,
    axis: 'palace',
    element,
    at: atCopy,
    timeBasis: validTimeBasis ? timeBasis : null,
    source: cleanSource,
    basis: 'moment',
    missing
  });
}

/** 只读 fromBeads 既有 profile 与原 beads；首珠谓词与其现行有效珠过滤一致。 */
function readUpperSeason({ profile, beads } = {}) {
  const missing = [];
  const hexagram = _hexagramOf(profile, false);
  const element = _elementOf(profile, 'upper', false);
  if (!hexagram) missing.push('hexagram');
  if (!element) missing.push('target.element');

  const validBeads = Array.isArray(beads)
    ? beads.filter(bead => bead && bead.yaoProfile && bead.yaoProfile.hexagram)
    : [];
  const firstValidBead = validBeads[0] || null;
  let atCopy = null;
  if (!firstValidBead) missing.push('firstValidBead');
  else atCopy = _atCopy(firstValidBead.spacetime, missing);

  return _result({
    kind: 'upper-season',
    hexagram,
    axis: 'upper',
    element,
    at: atCopy,
    timeBasis: 'first-valid-bead',
    source: 'YaoProfileBuilder.fromBeads',
    basis: 'aggregate',
    missing
  });
}

module.exports = {
  readPalaceSeason,
  readUpperSeason,
  DECISION_ID
};
