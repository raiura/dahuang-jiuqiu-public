/**
 * worldDataHealth.js —— 世界数据治理层健康度指标 MVP
 *
 * 依据：TD-2026-0718-WDG-PHASE5 批次 D
 * 设计原则：不引入外部 TSDB，先以文件读取 + 内存统计 + 可选 MongoDB 查询为主。
 *
 * 提供能力：
 *   - countByLevel(namespace, minutes): 按级别统计日志文件中最近 N 分钟行数
 *   - dataAvailabilityCheck(): 检查 data/world/*.json 核心字段缺失率
 *   - containerIntegrityCheck(): 抽样检查 UserSave._containerVersion 与容器结构
 *   - runAllChecks(): 聚合以上指标并输出标准 JSON
 */

const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.join(__dirname, '..', '..');
const DEFAULT_LOG_PATH = process.env.WORLD_DATA_LOG_PATH || path.join(PROJECT_ROOT, 'logs', 'world-data-governance.log');
const DATA_WORLD_DIR = path.join(PROJECT_ROOT, 'data', 'world');

/**
 * 读取日志文件，按级别统计最近 N 分钟的记录数。
 * 日志格式约定：[LEVEL] ISO8601 - message ...
 * namespace 过滤：消息中包含 namespace 字符串（如 'world_data_governance'）即计入。
 *
 * @param {string} namespace - 命名空间过滤串
 * @param {number} minutes - 统计窗口（分钟）
 * @param {Object} options
 * @param {string} options.logPath - 日志文件路径
 * @returns {Object} { errors, warns, infos, source, note }
 */
function countByLevel(namespace, minutes, options = {}) {
  const logPath = options.logPath || DEFAULT_LOG_PATH;
  const result = { errors: 0, warns: 0, infos: 0, source: logPath, note: '' };

  if (!fs.existsSync(logPath)) {
    result.note = `日志文件不存在: ${logPath}；如需统计，请将日志重定向到该路径或设置 WORLD_DATA_LOG_PATH`;
    return result;
  }

  const now = Date.now();
  const windowMs = (minutes || 60) * 60 * 1000;
  const cutoff = new Date(now - windowMs);

  const lines = fs.readFileSync(logPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (namespace && !trimmed.includes(namespace)) continue;

    // 解析时间戳：[LEVEL] 2026-07-18T09:47:10.021Z - ...
    const tsMatch = trimmed.match(/^\[(ERROR|WARN|INFO|DEBUG)\]\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)\s+-/);
    if (!tsMatch) continue;

    const level = tsMatch[1];
    const ts = new Date(tsMatch[2]);
    if (isNaN(ts.getTime()) || ts < cutoff) continue;

    if (level === 'ERROR') result.errors++;
    else if (level === 'WARN') result.warns++;
    else if (level === 'INFO') result.infos++;
  }

  return result;
}

/**
 * 安全读取 JSON 文件，失败返回 null 并记录原因。
 */
function _loadJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    return { _loadError: err.message };
  }
}

/**
 * 检查核心世界数据模板的可用性与关键字段缺失率。
 * 当前覆盖：characters / scenes / objects
 *
 * @returns {Object}
 */
function dataAvailabilityCheck() {
  const result = {
    characterTemplates: { total: 0, missingHexagramName: 0, error: null },
    sceneTemplates: { total: 0, missingHexagramName: 0, error: null },
    objectTemplates: { total: 0, missingSixStates: 0, error: null }
  };

  const characters = _loadJson(path.join(DATA_WORLD_DIR, 'characters.json'));
  if (characters && characters._loadError) {
    result.characterTemplates.error = characters._loadError;
  } else if (characters && Array.isArray(characters.docs)) {
    result.characterTemplates.total = characters.docs.length;
    result.characterTemplates.missingHexagramName = characters.docs.filter(doc => {
      const congenital = doc.congenital && doc.congenital.hexagram && doc.congenital.hexagram.name;
      const acquired = doc.acquired && doc.acquired.currentHexagram;
      return !congenital && !acquired;
    }).length;
  }

  const scenes = _loadJson(path.join(DATA_WORLD_DIR, 'scenes.json'));
  if (scenes && scenes._loadError) {
    result.sceneTemplates.error = scenes._loadError;
  } else if (scenes && Array.isArray(scenes.docs)) {
    result.sceneTemplates.total = scenes.docs.length;
    result.sceneTemplates.missingHexagramName = scenes.docs.filter(doc => {
      return !doc.hexagram || !doc.hexagram.name;
    }).length;
  }

  const objects = _loadJson(path.join(DATA_WORLD_DIR, 'objects.json'));
  if (objects && objects._loadError) {
    result.objectTemplates.error = objects._loadError;
  } else if (objects && Array.isArray(objects.docs)) {
    result.objectTemplates.total = objects.docs.length;
    result.objectTemplates.missingSixStates = objects.docs.filter(doc => {
      return !doc.sixStates || typeof doc.sixStates.current !== 'number';
    }).length;
  }

  return result;
}

/**
 * 检查 UserSave 后天容器完整性。
 * - 连接 MongoDB（若已连接则复用）
 * - 抽样检查 _containerVersion 是否存在
 * - 检查 characterStates / objectInstances 是否为结构化对象/Map
 *
 * @param {Object} options
 * @param {number} options.sampleSize - 抽样数量
 * @returns {Object}
 */
async function containerIntegrityCheck(options = {}) {
  const sampleSize = options.sampleSize || 100;
  const result = {
    totalSaves: 0,
    sampled: 0,
    migratedSaves: 0,
    legacyMixedCount: 0,
    missingCharacterStates: 0,
    missingObjectInstances: 0,
    missingAcquiredObservation: 0,
    error: null
  };

  let UserSave;
  let mongoose;
  try {
    mongoose = require('mongoose');
    UserSave = require('../models/userSave');
  } catch (err) {
    result.error = `加载 UserSave 模型失败: ${err.message}`;
    return result;
  }

  // 若未连接，尝试短连接（CLI 场景）
  let shouldDisconnect = false;
  try {
    if (mongoose.connection.readyState !== 1) {
      const config = require('../config');
      await mongoose.connect(config.database.uri, {
        serverSelectionTimeoutMS: 3000,
        socketTimeoutMS: 5000
      });
      shouldDisconnect = true;
    }

    result.totalSaves = await UserSave.countDocuments();
    const sample = await UserSave.find({})
      .limit(sampleSize)
      .select('data._containerVersion data.characterStates data.objectInstances data.userCharacter.acquiredObservation')
      .lean();

    result.sampled = sample.length;
    for (const doc of sample) {
      const data = doc.data || {};
      const cv = data._containerVersion || {};
      const hasCharacterStates = cv.characterStates !== undefined && cv.characterStates !== null;
      const hasObjectInstances = cv.objectInstances !== undefined && cv.objectInstances !== null;
      const hasAcquiredObservation = cv.acquiredObservation !== undefined && cv.acquiredObservation !== null;

      if (hasCharacterStates && hasObjectInstances && hasAcquiredObservation) {
        result.migratedSaves++;
      }

      // 旧 Mixed 容器特征：data.characterStates 或 data.objectInstances 是 Array/非对象
      const cs = data.characterStates;
      const oi = data.objectInstances;
      if (cs !== undefined && (Array.isArray(cs) || typeof cs !== 'object')) {
        result.legacyMixedCount++;
      }
      if (oi !== undefined && (Array.isArray(oi) || typeof oi !== 'object')) {
        result.legacyMixedCount++;
      }

      if (cs === undefined || cs === null) result.missingCharacterStates++;
      if (oi === undefined || oi === null) result.missingObjectInstances++;
      const ao = data.userCharacter && data.userCharacter.acquiredObservation;
      if (ao === undefined || ao === null) result.missingAcquiredObservation++;
    }
  } catch (err) {
    result.error = `查询 UserSave 失败: ${err.message}`;
  } finally {
    if (shouldDisconnect && mongoose.connection.readyState === 1) {
      try { await mongoose.connection.close(); } catch (_) { /* ignore */ }
    }
  }

  return result;
}

/**
 * 运行所有健康检查并返回标准格式 JSON。
 *
 * @param {Object} options
 * @returns {Object}
 */
async function runAllChecks(options = {}) {
  const windowMinutes = options.windowMinutes || 60;
  const sampleSize = options.sampleSize || 100;
  const namespace = options.namespace || 'world_data_governance';

  const logStats = countByLevel(namespace, windowMinutes, options);
  const dataAvailability = dataAvailabilityCheck();
  const containerIntegrity = await containerIntegrityCheck({ sampleSize });

  return {
    generatedAt: new Date().toISOString(),
    windowMinutes,
    namespace,
    errors: logStats.errors,
    warns: logStats.warns,
    infos: logStats.infos,
    logSource: logStats.source,
    logNote: logStats.note,
    dataAvailability,
    containerIntegrity
  };
}

module.exports = {
  countByLevel,
  dataAvailabilityCheck,
  containerIntegrityCheck,
  runAllChecks
};
