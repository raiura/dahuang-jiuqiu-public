/**
 * startSceneResolver —— 出生点（起始场景）解析**唯一入口**（TD-20261016-PROLOGUE-FRAME · 甲案）
 *
 * ── 为什么要有它（形态① 去重·判例㉑）────────────────────────────────────────────────────
 *   同一段"出生点三段优先级"原先在 `routes/userSaves.js` **逐字写了两遍**：
 *     · 建档（`POST /api/user/saves` · 原 `:320-345`）
 *     · 补 `gameTime`（`PUT /api/user/saves/:id` 的补档支 · 原 `:879-891`）
 *   ⇒ 两处各算一次 → 漂移温床（第二处**没有**"玩家自选"这一段，是靠"调用点自己记得不传"维持的）。
 *   ★本文件把该语义收敛为**一处**（照 `prologueConfigService` 先例做唯一入口）：
 *     两个调用点**同源调用**，语义与抽出前**逐字一致**。
 *
 * ── 三段优先级（★抽出前原文·不许改）──────────────────────────────────────────────────────
 *   ① **玩家自选** `startSceneId`（`Scene.findOne({ gameId, sceneId })`）—— ★只有**建档**路径有它
 *   ② `isStartScene: true`
 *   ③ **深度 ≥2 的第一格**（`Scene.find({ gameId }).sort({ sceneId: 1 })` 里第一个
 *      `sceneId.split('/').filter(Boolean).length >= 2`）· 否则**候选第一格**
 *   任一段落空 ⇒ 返回 `scene: null`（调用方据此保持 `startLocation` 原值/空串）。
 *
 * ── 日志纪律（★这是"零行为"的关键）──────────────────────────────────────────────────────
 *   本服务**零日志**。原建档路径的两条 `Logger.info` 留在**调用点**（依据返回的 `source` 分流）
 *   ⇒ 两条路径的日志行数与文案**逐字不变**（补档路径原本不记日志 ⇒ 今天也不记）。
 *
 * @module services/startSceneResolver
 */

'use strict';

/**
 * 解析出生点场景。
 *
 * @param {String|null} gameId - 书 ID（空 ⇒ `{ scene: null, source: 'none' }`）
 * @param {String|null} [startSceneId] - 玩家自选出生点（★仅建档路径传；缺省 = 不启用第①段）
 * @returns {Promise<{scene: Object|null, source: 'player'|'isStartScene'|'fallback'|'none'}>}
 *          `source` 只为**调用点日志分流**用（语义判据仍是 `scene`）
 */
async function resolveStartScene(gameId, startSceneId = null) {
  if (!gameId) return { scene: null, source: 'none' };

  const { Scene } = require('../models');
  let scene = null;
  let source = 'none';

  // ① 玩家自选（仅建档路径可能给）
  if (startSceneId) {
    scene = await Scene.findOne({ gameId, sceneId: startSceneId });
    if (scene) source = 'player';
  }
  // ② 显式标记的出生场景
  if (!scene) {
    scene = await Scene.findOne({ gameId, isStartScene: true });
    if (scene) source = 'isStartScene';
  }
  // ③ 自动降级：**可站**（depth≥4·会典 107 单口）的第一格；**不再回落到容器**（P3c 邻接修复）
  if (!scene) {
    const candidates = await Scene.find({ gameId }).sort({ sceneId: 1 }).lean();
    const SceneTopologyService = require('./sceneTopologyService');
    scene = candidates.find((s) => SceneTopologyService.isStandableDepth(s.depth) && s.deprecated !== true) || null;
    if (scene) source = 'fallback';
  }

  return { scene: scene || null, source };
}

module.exports = { resolveStartScene };
