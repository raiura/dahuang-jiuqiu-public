/**
 * SceneNameResolver —— 场景展示名统一查找服务（GW-013 C+ 工序4）
 * TD-SCENE-IDENTITY-CPLUS-20260818
 *
 * 铁律「展示名自由」：文案/日志/珠子永不直接展示 sceneId 拼音尾段。
 * 所有展示层一律走本服务：sceneId → sceneName（中文），未命中回退「某处」。
 *
 * 缓存：Map（key=`${gameId}|${sceneId}`），TTL 5min；clearCache() 供场景变更后主动失效。
 */
const mongoose = require('mongoose');
const Logger = require('../utils/logger');

const TTL_MS = 5 * 60 * 1000;
const FALLBACK = '某处';

const cache = new Map(); // key -> { name, expiresAt }

function keyOf(gameId, sceneId) {
  return `${gameId || '_any'}|${sceneId}`;
}

class SceneNameResolver {
  /**
   * 同步读缓存（仅供同步模板函数使用；冷缓存返回 FALLBACK——拼音永不进文案）
   * @param {string} gameId - 可空（空=按 sceneId 全局缓存）
   * @param {string} sceneId
   */
  static resolveSync(gameId, sceneId) {
    if (!sceneId) return FALLBACK;
    const hit = cache.get(keyOf(gameId, sceneId));
    return (hit && hit.expiresAt > Date.now()) ? hit.name : FALLBACK;
  }

  /**
   * 解析单个场景的展示名
   * @param {string} gameId - 可空（空=按 sceneId 全局查找首个匹配）
   * @param {string} sceneId
   * @returns {Promise<string>} sceneName，未命中/空 → '某处'
   */
  static async resolve(gameId, sceneId) {
    if (!sceneId) return FALLBACK;
    const hit = cache.get(keyOf(gameId, sceneId));
    if (hit && hit.expiresAt > Date.now()) return hit.name;

    const names = await this.warm(gameId, [sceneId]);
    return names.get(sceneId) || FALLBACK;
  }

  /**
   * 批量预热/解析（生产端一次循环多处用时减少查询）
   * @param {string} gameId - 可空
   * @param {string[]} sceneIds
   * @returns {Promise<Map<string, string>>} sceneId → sceneName（未命中的键不存在）
   */
  static async warm(gameId, sceneIds) {
    const result = new Map();
    if (!Array.isArray(sceneIds) || !sceneIds.length) return result;

    const now = Date.now();
    const missing = [];
    for (const id of new Set(sceneIds.filter(Boolean))) {
      const hit = cache.get(keyOf(gameId, id));
      if (hit && hit.expiresAt > now) {
        result.set(id, hit.name);
      } else {
        missing.push(id);
      }
    }
    if (!missing.length) return result;

    try {
      const query = { sceneId: { $in: missing } };
      if (gameId) query.gameId = gameId;
      const docs = await mongoose.connection.db.collection('scenes')
        .find(query, { projection: { sceneId: 1, sceneName: 1 } })
        .toArray();
      const found = new Set();
      for (const d of docs) {
        const name = d.sceneName || FALLBACK;
        result.set(d.sceneId, name);
        cache.set(keyOf(gameId, d.sceneId), { name, expiresAt: now + TTL_MS });
        found.add(d.sceneId);
      }
      // 负缓存：未命中也写 FALLBACK，防热点空查
      for (const id of missing) {
        if (!found.has(id)) {
          cache.set(keyOf(gameId, id), { name: FALLBACK, expiresAt: now + TTL_MS });
        }
      }
    } catch (err) {
      Logger.warn(`[SceneNameResolver] 查询失败，回退「${FALLBACK}」: ${err.message}`);
    }
    return result;
  }

  /**
   * 失效缓存（场景改名/废弃后调用；gameId 为空清全部）
   */
  static clearCache(gameId) {
    if (!gameId) { cache.clear(); return; }
    const prefix = `${gameId}|`;
    for (const key of cache.keys()) {
      if (key.startsWith(prefix)) cache.delete(key);
    }
  }
}

module.exports = SceneNameResolver;
