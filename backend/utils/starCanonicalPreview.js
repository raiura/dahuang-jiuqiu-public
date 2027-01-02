'use strict';

/**
 * D1-1 命星 canonical v1 · 只读预览（雷 2026-12-28 定音 C+）。
 *
 * 共享 UMD 已是 star 七字段的唯一来源；本 read() 仍只做只读对照，不接 DB、
 * Schema、UI、Prompt、resonance、根径或命星事件，也不改变旧预览返回形状。
 */

const shared = require('../../public/js/shared/star-canonical-v1');
const { DECISION_ID, CANONICAL_STAR_MAP, STAR_FIELDS, HIDDEN_TIANJI } = shared;

function _currentProjection(star) {
  const out = {};
  for (const field of STAR_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(star, field) && star[field] !== undefined) {
      out[field] = star[field];
    }
  }
  return out;
}

/**
 * @param {Object} input
 * @param {string|null} [input.trigram] 只接受乾坤震巽坎离艮兑，不用首字猜测、不伪造坎
 * @param {Object} [input.currentStar] 可选；提供时逐七字段对照，不提供时 diff=null
 */
function read({ trigram = null, currentStar } = {}) {
  const missing = [];
  const valid = typeof trigram === 'string'
    && Object.prototype.hasOwnProperty.call(CANONICAL_STAR_MAP, trigram);
  const canonical = valid ? { ...CANONICAL_STAR_MAP[trigram] } : null;
  if (!valid) missing.push('trigram');

  let current = null;
  let diff = null;
  if (currentStar !== undefined) {
    if (!currentStar || typeof currentStar !== 'object' || Array.isArray(currentStar)) {
      missing.push('currentStar');
    } else {
      current = _currentProjection(currentStar);
      diff = [];
      for (const field of STAR_FIELDS) {
        const currentValue = Object.prototype.hasOwnProperty.call(currentStar, field)
          && currentStar[field] !== undefined ? currentStar[field] : null;
        const canonicalValue = canonical ? canonical[field] : null;
        if (currentValue === canonicalValue) continue;
        if (!Object.prototype.hasOwnProperty.call(currentStar, field) || currentStar[field] === undefined) {
          missing.push(`currentStar.${field}`);
        }
        diff.push({ field, current: currentValue, canonical: canonicalValue });
      }
    }
  }

  return {
    mode: 'read-only-preview',
    runtimeWiring: 'none',
    trigram: valid ? trigram : null,
    canonical,
    current,
    diff,
    missing,
    provenance: { decision: DECISION_ID }
  };
}

function hiddenStarIdentity() {
  return { ...HIDDEN_TIANJI };
}

module.exports = {
  ...shared,
  read,
  hiddenStarIdentity,
  CANONICAL_STAR_MAP,
  STAR_FIELDS,
  DECISION_ID
};
