/**
 * 时间归一化工具（ARC-01）
 *
 * 统一处理 gameTime / birthTime 的 8 维字段默认值，
 * 避免旧存档/旧数据缺少 origin/epoch/cycle/era 时导致代码报错。
 */

const { TIME_HIERARCHY } = require('../config/time-hierarchy');

/** 皇极历一日 = 十二辰：零基辰位 0..11；0 是合法子时（不是「缺省」）。 */
function isValidChenIndex(value) {
  return Number.isInteger(value) && value >= 0 && value <= 11;
}

/**
 * 归一化游戏时间（worldState.gameTime）
 * @param {Object} gt - 原始 gameTime
 * @returns {Object} 含 8 维字段的 gameTime
 */
function normalizeGameTime(gt) {
  if (!gt || typeof gt !== 'object') {
    return {
      origin: 1,
      epoch: 1,
      cycle: 1,
      era: 1,
      year: 3421,
      month: 1,
      day: 1,
      hour: null,
      elapsedHours: 0
    };
  }

  return {
    origin: gt.origin || 1,
    epoch: gt.epoch || 1,
    cycle: gt.cycle || 1,
    era: gt.era || 1,
    year: gt.year || 1,
    month: gt.month || 1,
    day: gt.day || 1,
    // I2b-OLDBUG3-F4：缺/null/非整数/越界都是「未知辰」，不是子时0；
    // 0..11 才是十二辰位（0 仍合法保留）。不把 hour=-1「映」哨兵或 24h 的12混入。
    hour: isValidChenIndex(gt.hour) ? gt.hour : null,
    elapsedHours: gt.elapsedHours || 0
  };
}

/**
 * 归一化出生时间（mingPan.birthTime）
 * @param {Object} bt - 原始 birthTime
 * @returns {Object} 含 8 维字段的 birthTime
 */
function normalizeBirthTime(bt) {
  if (!bt || typeof bt !== 'object') {
    return {
      origin: 1,
      epoch: 1,
      cycle: 1,
      era: 1,
      year: 1,
      month: 1,
      day: 1,
      hour: 0
    };
  }

  return {
    origin: bt.origin || 1,
    epoch: bt.epoch || 1,
    cycle: bt.cycle || 1,
    era: bt.era || 1,
    year: bt.year || 1,
    month: bt.month || 1,
    day: bt.day || 1,
    hour: bt.hour || 0
  };
}

/**
 * 归一化空间时间（chronicle-v2 spacetime / object birthTime）
 * 与 normalizeGameTime 类似，但默认 year=1 而非 3421
 * @param {Object} st - 原始 spacetime
 * @returns {Object} 含 8 维字段的 spacetime
 */
function normalizeSpacetime(st) {
  if (!st || typeof st !== 'object') {
    return {
      origin: 1,
      epoch: 1,
      cycle: 1,
      era: 1,
      year: 1,
      month: 1,
      day: 1,
      hour: 0
    };
  }

  return {
    origin: st.origin || 1,
    epoch: st.epoch || 1,
    cycle: st.cycle || 1,
    era: st.era || 1,
    year: st.year || 1,
    month: st.month || 1,
    day: st.day || 1,
    hour: st.hour || 0
  };
}

/**
 * 校验高阶层级字段是否有效
 * @param {Object} time - 任意时间对象
 * @returns {Boolean}
 */
function isValidHighLayers(time) {
  if (!time || typeof time !== 'object') return false;
  const keys = ['origin', 'epoch', 'cycle', 'era'];
  return keys.every(k => {
    const v = time[k];
    return v === undefined || (Number.isInteger(v) && v >= 1);
  });
}

/**
 * 判断高阶层级是否有实际意义（任一 > 1）
 * 用于 Prompt 注入、格式化省略默认值等场景
 * @param {Object} time - 任意时间对象
 * @returns {Boolean}
 */
function hasHighLayerSignificance(time) {
  if (!time || typeof time !== 'object') return false;
  return (time.origin > 1) || (time.epoch > 1) || (time.cycle > 1) || (time.era > 1);
}

module.exports = {
  normalizeGameTime,
  normalizeBirthTime,
  normalizeSpacetime,
  isValidChenIndex,
  isValidHighLayers,
  hasHighLayerSignificance
};
