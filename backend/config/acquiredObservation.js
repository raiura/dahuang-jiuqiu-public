/**
 * 后天观法选择追踪配置常量
 * Phase E · 选择追踪（后天观法凝练）
 *
 * 所有参数均可配置，上线后可根据数据调参。
 */

const ACQUIRED_CONFIG = {
  // 滑动窗口大小（最近 N 次选择参与 EMA 计算）
  windowSize: 10,

  // 指数移动平均平滑因子（α 越大，新选择影响越大）
  emaAlpha: 0.3,

  // 主导卦变化阈值（当维度值变化超过此值时触发重新合成）
  shiftThreshold: 0.15,

  // 珠子记录阈值（当主导卦真正变化时才写珠子）
  recordThreshold: 0.2,

  // 选择冲击值（阳极 +delta，阴极 -delta）
  choiceDelta: 0.1,

  // 偏倚分带
  biasBands: {
    low: [0, 0.33],
    mid: [0.33, 0.66],
    high: [0.66, 1.0]
  },

  // 四维度 → 三档偏倚卦映射
  // low: 阴极（内敛）, mid: 中道, high: 阳极（外放）
  biasTrigrams: {
    interventionDepth:  { low: '巽', mid: '艮', high: '震' },
    emotionalExpression: { low: '坎', mid: '艮', high: '离' },
    timeOrientation:     { low: '坤', mid: '坎', high: '乾' },
    spaceOrientation:    { low: '坎', mid: '艮', high: '乾' }
  },

  // 阳极选择关键词（出现即视为 +delta）
  positiveChoices: new Set([
    'intervene',   // 介入
    'express',     // 暴露
    'prospect',    // 前瞻
    'expand'       // 扩张
  ]),

  // 阴极选择关键词（出现即视为 -delta）
  negativeChoices: new Set([
    'observe',     // 旁观
    'restrain',    // 克制
    'retrospect',  // 回溯
    'contract'     // 收缩
  ])
};

/**
 * 根据维度值和类型获取偏倚卦象
 * @param {Number} value — 0.0 ~ 1.0
 * @param {String} dimType — 维度类型
 * @returns {String} 偏倚卦名（三画卦）
 */
function getBiasForValue(value, dimType) {
  const map = ACQUIRED_CONFIG.biasTrigrams[dimType];
  if (!map) return '坤';
  if (value < ACQUIRED_CONFIG.biasBands.low[1]) return map.low;
  if (value > ACQUIRED_CONFIG.biasBands.high[0]) return map.high;
  return map.mid;
}

/**
 * 判断选择是阳极还是阴极
 * @param {String} choice — 选择关键词
 * @returns {Number} +1（阳极）/ -1（阴极）/ 0（未知，默认阳极）
 */
function getChoicePolarity(choice) {
  if (ACQUIRED_CONFIG.positiveChoices.has(choice)) return +1;
  if (ACQUIRED_CONFIG.negativeChoices.has(choice)) return -1;
  return +1; // 未知默认阳极
}

module.exports = {
  ACQUIRED_CONFIG,
  getBiasForValue,
  getChoicePolarity
};
