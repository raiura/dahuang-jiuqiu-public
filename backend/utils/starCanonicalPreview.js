'use strict';

/**
 * D1-1 命星 canonical v1 · 只读预览（雷 2026-12-28 定音 C+）。
 *
 * 本模块没有运行时调用方，不是现行默认生成出口；只给只读对照与后续另行
 * 定音的出口切换提供唯一候选值表。不得在这里接 DB、Schema、UI、Prompt、
 * resonance、根径或命星事件。canonical 只覆盖 star 七字段。
 */

const DECISION_ID = 'DECIDE-20261228-XIANGSHU-D1-STAR-CANONICAL';
const STAR_FIELDS = Object.freeze([
  'name', 'alias', 'hexagram', 'element', 'nature', 'position', 'brightness'
]);

const CANONICAL_STAR_MAP = Object.freeze({
  '乾': Object.freeze({ name: '北斗第二星·天璇', alias: '巨门', hexagram: '乾', element: '金', nature: '健', position: '西北', brightness: '恒亮' }),
  '坤': Object.freeze({ name: '北斗第一星·天枢', alias: '贪狼', hexagram: '坤', element: '土', nature: '顺', position: '西南', brightness: '恒亮' }),
  '震': Object.freeze({ name: '北斗第四星·天权', alias: '文曲', hexagram: '震', element: '木', nature: '动', position: '东方', brightness: '隐现' }),
  '巽': Object.freeze({ name: '北斗第四星·天权', alias: '文曲', hexagram: '巽', element: '木', nature: '入', position: '东南', brightness: '隐现' }),
  '坎': Object.freeze({ name: '北斗第七星·摇光', alias: '破军', hexagram: '坎', element: '水', nature: '陷', position: '北方', brightness: '隐现' }),
  '离': Object.freeze({ name: '北斗第五星·玉衡', alias: '廉贞', hexagram: '离', element: '火', nature: '丽', position: '南方', brightness: '变星' }),
  '艮': Object.freeze({ name: '北斗第六星·开阳', alias: '武曲', hexagram: '艮', element: '土', nature: '止', position: '东北', brightness: '恒亮' }),
  '兑': Object.freeze({ name: '北斗第二星·天璇', alias: '巨门', hexagram: '兑', element: '金', nature: '悦', position: '西方', brightness: '恒亮' })
});

// 只登记隐藏星身份；没有强水判据、触发器或默认卦映射。
const HIDDEN_TIANJI = Object.freeze({
  name: '北斗第三星·天玑',
  alias: '禄存',
  element: '水',
  brightness: '隐现'
});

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
  read,
  hiddenStarIdentity,
  CANONICAL_STAR_MAP,
  STAR_FIELDS,
  DECISION_ID
};
