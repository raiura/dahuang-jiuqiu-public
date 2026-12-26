/**
 * 模型统一管理 - MongoDB 为主存储
 * v2.1: 移除内存存储回退，所有数据始终走 MongoDB
 */

const Logger = require('../utils/logger');

// 加载真实模型
function loadModel(name) {
  try {
    const model = require(`./${name}`);
    Logger.debug(`加载 MongoDB 模型: ${name}`);
    return model;
  } catch (error) {
    Logger.error(`加载 MongoDB 模型失败: ${name}`, error.message);
    throw error;
  }
}

// 导出模型
const models = {
  User: loadModel('user'),
  Character: loadModel('character'),
  Dialogue: loadModel('dialogue'),
  Setting: loadModel('setting'),
  Worldbook: loadModel('worldbook'),
  WorldbookEntry: loadModel('worldbook'),
  UserCharacter: loadModel('userCharacter'),
  Game: loadModel('game'),
  Gallery: loadModel('gallery'),
  GalleryV2: loadModel('gallery-v2'),
  // SETTINGS-P2-2026-0722: Memory/Experience 模型已拆除
  UserSettings: loadModel('userSettings'),
  UserAIConfig: loadModel('userAIConfig'),
  UserSave: loadModel('userSave'),
  CalendarConfig: loadModel('calendarConfig'),
  Scene: loadModel('scene'),
  CharacterSchedule: loadModel('characterSchedule'),
  ChronicleV2: loadModel('chronicle-v2'),
  WorldLocationSnapshot: loadModel('worldLocationSnapshot'),
  DialogueSnapshot: loadModel('dialogueSnapshot'),
  Object: loadModel('object'),
  Faction: loadModel('faction'),
  WorldLog: loadModel('worldLog'),  // HJVP2 决策点④案A：世界志（game 级轻量记档·唯一写口 worldLogService）
  // TD-20261106-ACTION-DOMAIN-P0 P0-1（令 §一 · 影子期纯新增·生产链零调用）：
  //   行动实体（跨辰·一等实体）—— 唯一写口 actionDomainService.ActionWriter；
  //   运行时集合 `actions`：registry 在册但**不进** COLLECTION_TO_ENTITY（无模板权威）。
  Action: loadModel('action'),
  // TD-20261224-TERMINAL-REALM-PROD / P2.6：档内运行时集合，显式 Mongo collection 名。
  TerminalBlueprint: loadModel('terminalBlueprint'),
  TerminalRealm: loadModel('terminalRealm'),
  TerminalRealmQuota: loadModel('terminalRealmQuota'),
  TerminalRealmDiscovery: loadModel('terminalRealmDiscovery')
};

// ══════════════════════════════════════════════════════════════════════
// ★TD-20260916-DCINDEX S2（N23 的次生根因）·「索引构建必须响亮」
//
//   **模型加载的单点**：本文件把 22 个模型文件一次require 完 ⇒ 在这里统一接线
//   （`watchIndexBuilds()` 遍历 `mongoose.models`·**不逐模型各写一遍**）。
//   接线内容：`Model.on('index', err => …)` —— 失败 ⇒ `Logger.error` + probe + 告警文件
//   `logs/index-build-fail-<model>-<ts>.json`；成功 ⇒ 一条 info。
//   ★为什么不在这里"关 autoIndex"或"请求路径体检"：见 utils/index-build-watch.js 头注边界。
//   ★`server.js` 启动序列另有一次同函数调用（覆盖"只经路由 require"的模型；接线幂等·可重入）。
// ══════════════════════════════════════════════════════════════════════
try {
  require('../utils/index-build-watch').watchIndexBuilds({ models, source: 'models/index.js' });
} catch (err) {
  Logger.error('[索引构建监听] 接线失败（不影响模型加载）:', err && err.message ? err.message : String(err));
}

module.exports = models;
