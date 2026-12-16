/**
 * WorldState 校验函数（纯函数，不替换 Mixed）
 *
 * 施工令：TD-2026-0717-WDG-PHASE1 批次 F
 * 依据：66-04 天象与世界状态治理 §3.1/§3.2（dingyined 2026-07-17）
 *
 * 职责：
 *   1. verifyWorldStateIntegrity：按 Schema Registry 分级校验 worldState
 *   2. reconcileLegacyWorldState：旧存档清洗——补全 qiField/catastropheState 缺省结构、
 *      检测 weather vs currentWeather 双轨不一致（只报告，不删除字段）
 *
 * 边界（Phase 1）：
 *   - 纯函数，不操作数据库
 *   - worldStateManager 服务化属 Phase 2，届时直接复用本模块
 */

const registry = require('../schemas');

// 与 66-04 §3.1 worldStateSchema 草案一致的缺省结构
const WORLDSTATE_DEFAULTS = {
  qiField: () => ({
    lastConcentration: 50,
    currentConcentration: 50,
    trend: 'stable',
    threshold: 'balanced',
    lastChangeAt: null,
    changeHistory: []
  }),
  catastropheState: () => ({
    activeCatastrophes: [],
    lastCatastropheAt: null,
    catastropheCount: 0
  })
};

// 常见中文天气 → code 映射（用于 weather vs currentWeather 一致性启发式检测）
const WEATHER_CN_TO_CODE = {
  '晴': 'CLEAR', '晴天': 'CLEAR',
  '阴': 'CLOUDY', '多云': 'CLOUDY',
  '雨': 'RAIN', '雨天': 'RAIN', '小雨': 'RAIN', '中雨': 'RAIN',
  '暴雨': 'STORM', '大雨': 'STORM', '雷雨': 'STORM',
  '雪': 'SNOW', '雪天': 'SNOW', '小雪': 'SNOW', '大雪': 'SNOW',
  '雾': 'FOG', '雾天': 'FOG'
};

/**
 * 校验 worldState 完整性（委托 Schema Registry 分级）
 * @param {object} worldState - save.data.worldState
 * @returns {{ errors: string[], warns: string[] }}
 */
function verifyWorldStateIntegrity(worldState) {
  return registry.validateEntity('worldstate', worldState || {});
}

/**
 * 检测 weather（中文）与 currentWeather（code）双轨不一致
 * @param {object} worldState
 * @returns {string[]} 不一致描述列表（空数组 = 一致或字段缺失无法判定）
 */
function detectWeatherMismatch(worldState) {
  const ws = worldState || {};
  const issues = [];
  const cn = ws.weather;
  const code = ws.currentWeather;

  if (cn && code) {
    const expectedCode = WEATHER_CN_TO_CODE[cn];
    if (expectedCode && expectedCode !== String(code).toUpperCase()) {
      issues.push(`weather（${cn}）与 currentWeather（${code}）不一致（期望 ${expectedCode}）`);
    }
  }

  // 与 celestial.layers.day 的不一致
  const dayWeather = ws.celestial?.layers?.day?.weather;
  const dayCode = ws.celestial?.layers?.day?.weatherCode;
  if (cn && dayWeather && cn !== dayWeather) {
    issues.push(`weather（${cn}）与 celestial.layers.day.weather（${dayWeather}）不一致`);
  }
  if (code && dayCode && String(code).toUpperCase() !== String(dayCode).toUpperCase()) {
    issues.push(`currentWeather（${code}）与 celestial.layers.day.weatherCode（${dayCode}）不一致`);
  }

  return issues;
}

/**
 * 旧存档 worldState 清洗（只补缺失，不覆盖已有值，不删除字段）
 *
 * @param {object} worldState
 * @returns {{ value: object, added: string[], mismatches: string[] }}
 *   value：补全后的 worldState（新对象）
 *   added：补全的字段路径
 *   mismatches：weather/celestial 双轨不一致报告（仅报告，不修改）
 */
function reconcileLegacyWorldState(worldState) {
  const ws = { ...(worldState || {}) };
  const added = [];

  if (!ws.qiField || typeof ws.qiField !== 'object') {
    ws.qiField = WORLDSTATE_DEFAULTS.qiField();
    added.push('qiField');
  } else {
    const defaults = WORLDSTATE_DEFAULTS.qiField();
    for (const [k, v] of Object.entries(defaults)) {
      if (ws.qiField[k] === undefined) {
        ws.qiField = { ...ws.qiField, [k]: v };
        added.push(`qiField.${k}`);
      }
    }
  }

  if (!ws.catastropheState || typeof ws.catastropheState !== 'object') {
    ws.catastropheState = WORLDSTATE_DEFAULTS.catastropheState();
    added.push('catastropheState');
  } else {
    const defaults = WORLDSTATE_DEFAULTS.catastropheState();
    for (const [k, v] of Object.entries(defaults)) {
      if (ws.catastropheState[k] === undefined) {
        ws.catastropheState = { ...ws.catastropheState, [k]: v };
        added.push(`catastropheState.${k}`);
      }
    }
  }

  const mismatches = detectWeatherMismatch(ws);
  return { value: ws, added, mismatches };
}

module.exports = {
  WORLDSTATE_DEFAULTS,
  verifyWorldStateIntegrity,
  detectWeatherMismatch,
  reconcileLegacyWorldState
};
