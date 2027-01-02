'use strict';

/**
 * WorldMapCharacterLayerService —— 大地图角色层读数服务（TD-20261230-MAP-CHARACTER-LAYER-1）
 *
 * 定位：批 1 唯一可见性派生处 + 世界锚上溯纯函数 + 只读取数编排。
 * 纪律：
 *   - 只读：不写库、不迁移、不回填、不写日志落库；
 *   - 可见性派生只在本文件 resolveWorldMapVisibility 一处（不调 NPCImportanceEvaluator）；
 *   - 取数批量：Character.find 一次（轻投影）、queryLocations 一次批量；
 *     不逐人 SaveStateService.getCharacterState、不逐人 Scene.findOne；
 *   - 场景链复用 SceneTopologyService._loadSceneIndex(gameId) 5min 缓存（与 getWorldMapNodes 同源）。
 */

const Logger = require('../utils/logger');
const { Character } = require('../models');
const SceneTopologyService = require('./sceneTopologyService');
const WorldLocationService = require('./worldLocationService');

/** 轻投影：不取 emotionCGs/prompt/lorebook 等重字段 */
const CHARACTER_PROJECTION = '_id name core.worldConnection.importance core.worldConnection.showOnWorldMap runtimeState.currentLocation visual.avatar';

/**
 * §2.2 可见性派生（唯一处·真值表）：
 *   - showOnWorldMap === false → 隐藏（即使 importance=core/important）；
 *   - showOnWorldMap === true  → 显示（即使 background/auto）；
 *   - 未设置（undefined/null/缺键）→ 仅 importance ∈ {core, important} 显示；
 *     auto 与 background 不显示；**不调 NPCImportanceEvaluator**。
 *
 * @param {Object} character 角色文档/普通对象
 * @returns {Boolean}
 */
function resolveWorldMapVisibility(character) {
  const wc = character && character.core && character.core.worldConnection
    ? character.core.worldConnection
    : null;
  const flag = wc ? wc.showOnWorldMap : undefined;
  if (flag === false) return false;
  if (flag === true) return true;
  const importance = wc ? wc.importance : undefined;
  return importance === 'core' || importance === 'important';
}

/** 归一世界锚：仅 x/y 双有限数才算有效（Number(null)===0 陷阱同 D-7A P1-1） */
function normalizeAnchor(wa) {
  if (!wa || typeof wa !== 'object') return null;
  if (wa.x == null || wa.y == null) return null;
  const x = Number(wa.x);
  const y = Number(wa.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

/** depth 缺失时按 sceneId 段数兜底（与 getWorldMapNodes 同口径） */
function depthOf(doc) {
  if (Number.isInteger(doc.depth)) return doc.depth;
  return String(doc.sceneId || '').split('/').filter(Boolean).length;
}

/**
 * 世界锚上溯：从 locationSceneId 起沿 parentRef 上溯（含自身），停在第一个 depth 3–4 节点。
 *   - d5/d6 归到所属 d3/d4；
 *   - 有效 worldAnchor（x/y 有限）→ { anchorState:'placed', anchor:{x,y}, anchorSceneId:命中 d3/d4 节点 id }；
 *   - 节点存在但未标锚 → { anchorState:'no_world_anchor', anchor:null, anchorSceneId:null }
 *     （**不越过无锚 d4 去投 d3**·Q-M1-6 采用 A；用户 2026-12-31 定音：无锚时 anchorSceneId 返回 null，
 *      与方案稿 §4.1 示例一致，不再返回命中的 d3/d4 节点 id）；
 *   - 无位置 → { anchorState:'no_location', anchor:null, anchorSceneId:null }；
 *   - 链断/环/超 50 层（同 SceneTopologyService.parentRefChain 防环口径）→ 'no_world_node'，不挂死。
 *
 * @param {String} locationSceneId
 * @param {{ sceneIndex: Map, worldNodes: { nodes: Array }|Array }} opts
 * @returns {{ anchor: {x:Number,y:Number}|null, anchorState: String, anchorSceneId: String|null }}
 */
function findWorldAnchor(locationSceneId, { sceneIndex, worldNodes } = {}) {
  if (!locationSceneId) {
    return { anchor: null, anchorState: 'no_location', anchorSceneId: null };
  }
  const idx = sceneIndex && typeof sceneIndex.get === 'function' ? sceneIndex : null;
  if (!idx) {
    return { anchor: null, anchorState: 'no_world_node', anchorSceneId: null };
  }
  const nodes = Array.isArray(worldNodes)
    ? worldNodes
    : (worldNodes && Array.isArray(worldNodes.nodes) ? worldNodes.nodes : []);
  const nodeById = new Map();
  for (const n of nodes) {
    if (n && n.sceneId != null) nodeById.set(String(n.sceneId), n);
  }

  const chain = [];
  const seen = new Set();
  let cur = String(locationSceneId);
  while (cur) {
    if (seen.has(cur) || chain.length >= 50) {
      return { anchor: null, anchorState: 'no_world_node', anchorSceneId: null };
    }
    const doc = idx.get(cur);
    if (!doc) {
      return { anchor: null, anchorState: 'no_world_node', anchorSceneId: null };
    }
    chain.push(doc);
    seen.add(cur);
    const depth = depthOf(doc);
    if (depth >= 3 && depth <= 4) {
      const sceneId = String(doc.sceneId);
      const node = nodeById.get(sceneId);
      const rawAnchor = node ? node.worldAnchor : doc.worldAnchor;
      const anchor = normalizeAnchor(rawAnchor);
      if (anchor) {
        return { anchor, anchorState: 'placed', anchorSceneId: sceneId };
      }
      // 用户 2026-12-31 定音：无锚时 anchorSceneId 返回 null（与方案稿 §4.1 示例一致）
      return { anchor: null, anchorState: 'no_world_anchor', anchorSceneId: null };
    }
    cur = String(doc.parentRef || '');
  }
  return { anchor: null, anchorState: 'no_world_node', anchorSceneId: null };
}

/**
 * 读取大地图角色层（只读）。
 *
 * @param {{ gameId: String, saveId?: String|null }} params
 * @returns {Promise<{ gameId: String, saveId: String|null, characters: Array }>}
 */
async function getWorldMapCharacters({ gameId, saveId = null } = {}) {
  const normalizedSaveId = saveId ? String(saveId) : null;
  if (!gameId) return { gameId: null, saveId: normalizedSaveId, characters: [] };

  // ① 一次轻投影查询（Q-M1-3 A：只下发可见角色）
  const query = Character.find({ gameId }).select(CHARACTER_PROJECTION);
  const docs = (query && typeof query.lean === 'function') ? await query.lean() : await query;
  const allDocs = Array.isArray(docs) ? docs : [];
  const visibleDocs = allDocs.filter((c) => resolveWorldMapVisibility(c));
  if (!visibleDocs.length) {
    return { gameId: String(gameId), saveId: normalizedSaveId, characters: [] };
  }

  // ② 可见者位置：有档时一次批量（与 routes/characters.js:166-169 同源）；无档/失败回落 runtimeState.currentLocation
  const locationsById = new Map();
  if (normalizedSaveId) {
    try {
      const locs = await WorldLocationService.queryLocations(
        visibleDocs.map((c) => String(c._id)),
        { gameId, saveId: normalizedSaveId, gameTime: null, entityType: 'character' }
      );
      for (const loc of (locs || [])) {
        if (loc && loc.entityId != null) locationsById.set(String(loc.entityId), loc);
      }
    } catch (err) {
      Logger.warn('[WorldMapCharacterLayer] 批量位置查询失败，回落 runtimeState.currentLocation:', err && err.message);
    }
  }

  // ③ 场景链：getWorldMapNodes 与 _loadSceneIndex 共用 5min 缓存（不逐人 Scene.findOne）
  let nodes = [];
  let sceneIndex = null;
  try {
    const worldMap = await SceneTopologyService.getWorldMapNodes(gameId);
    nodes = (worldMap && worldMap.nodes) || [];
    sceneIndex = await SceneTopologyService._loadSceneIndex(gameId);
  } catch (err) {
    Logger.warn('[WorldMapCharacterLayer] 场景链读取失败（锚降级 no_world_node）:', err && err.message);
  }

  // ④ payload 组装（字段名按 §4.1 冻结·Q-M1-7）
  const characters = visibleDocs.map((c) => {
    const wc = (c.core && c.core.worldConnection) || {};
    const id = String(c._id);
    const locRec = locationsById.get(id);
    const resolvedSceneId = locRec && locRec.sceneId ? String(locRec.sceneId) : '';
    const plannedSceneId = c.runtimeState && c.runtimeState.currentLocation
      ? String(c.runtimeState.currentLocation)
      : '';
    const locationSceneId = resolvedSceneId || plannedSceneId;
    const sceneDoc = sceneIndex && typeof sceneIndex.get === 'function' && locationSceneId
      ? sceneIndex.get(String(locationSceneId))
      : null;
    const { anchor, anchorState, anchorSceneId } = findWorldAnchor(locationSceneId, {
      sceneIndex,
      worldNodes: { nodes }
    });
    return {
      id,
      name: c.name || '',
      avatarUrl: (c.visual && c.visual.avatar) ? c.visual.avatar : '',
      importance: wc.importance || 'auto',
      showOnWorldMap: typeof wc.showOnWorldMap === 'boolean' ? wc.showOnWorldMap : null,
      visible: true,
      locationSceneId: locationSceneId || '',
      locationSceneName: (sceneDoc && sceneDoc.sceneName) || '',
      anchor,
      anchorState,
      anchorSceneId
    };
  });

  return { gameId: String(gameId), saveId: normalizedSaveId, characters };
}

module.exports = {
  resolveWorldMapVisibility,
  findWorldAnchor,
  getWorldMapCharacters
};
