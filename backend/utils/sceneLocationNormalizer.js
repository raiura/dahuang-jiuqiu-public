/**
 * 场景位置归一 —— 把「展示名 / 抽象路径」归一为 `sceneId`（**唯一实现**）。
 * 消费方：`timeEngine`（角色位置写口）· `scheduleService`（读侧覆写位置）· `decisionScheduleWriter`（决断落盘）。
 * 归一不到 ⇒ **原样返回**（保留原值）+ `probe`（降级可·静默不可）。
 */

'use strict';

const TTL_MS = 5000;   // 与 `placeFactsService.POSITION_READ_TTL_MS` 同量级（只保一轮对话/一帧）

class SceneLocationNormalizer {
  static TTL_MS = TTL_MS;
  static _cache = new Map();          // gameId → { at, index }
  static _unresolvedSeen = new Set(); // `where|gameId|raw` → 已出声（防每次请求刷屏）

  /** 建索引：`sceneIds`（精确）· `suffixMap`（路径后缀→sceneId·先到先得）· `nameMap`（sceneName→sceneId·歧义⇒null） */
  static buildIndex(scenes) {
    const sceneIds = new Set();
    const suffixMap = new Map();
    const nameMap = new Map();
    for (const s of (Array.isArray(scenes) ? scenes : [])) {
      const sceneId = String((s && s.sceneId) || '');
      if (!sceneId) continue;
      sceneIds.add(sceneId);
      const parts = sceneId.split('/').filter(Boolean);
      for (let i = 1; i <= parts.length; i++) {
        const suffix = parts.slice(-i).join('/');
        if (!suffixMap.has(suffix)) suffixMap.set(suffix, sceneId);
      }
      const name = String((s && s.sceneName) || '').trim();
      if (!name) continue;
      if (!nameMap.has(name)) nameMap.set(name, sceneId);
      else if (nameMap.get(name) !== sceneId) nameMap.set(name, null);
    }
    return { sceneIds, suffixMap, nameMap };
  }

  /**
   * 归一一个位置值。
   * @returns {{sceneId:String, via:String}} via = `empty` | `sceneId-prefix` | `sceneId` | `suffix` | `sceneName`
   *   | `ambiguous`（同名多格 / 后缀与名指向不同格 ⇒ 不猜） | `unresolved`（无此格 ⇒ 原样）
   */
  static resolveLocation(value, index) {
    const raw = String(value == null ? '' : value);
    if (!raw) return { sceneId: '', via: 'empty' };
    if (raw.startsWith('sceneId:')) return { sceneId: raw.slice('sceneId:'.length), via: 'sceneId-prefix' };
    const idx = index || this.buildIndex([]);
    if (idx.sceneIds.has(raw)) return { sceneId: raw, via: 'sceneId' };
    const bySuffix = idx.suffixMap.get(raw);
    const byName = idx.nameMap.get(raw);
    if (bySuffix && byName && bySuffix !== byName) return { sceneId: raw, via: 'ambiguous' };
    if (bySuffix) return { sceneId: bySuffix, via: 'suffix' };
    if (byName) return { sceneId: byName, via: 'sceneName' };
    if (idx.nameMap.has(raw)) return { sceneId: raw, via: 'ambiguous' };
    return { sceneId: raw, via: 'unresolved' };
  }

  /** 读该 game 的场景索引（`gameId` 级短 TTL 缓存）。未连库/读炸 ⇒ **空索引**（归一=原样·不阻断） */
  static async loadSceneIndex(gameId) {
    const key = String(gameId || '');
    if (!key) return this.buildIndex([]);
    const hit = this._cache.get(key);
    if (hit && (Date.now() - hit.at) < TTL_MS) return hit.index;
    const mongoose = require('mongoose');
    if (mongoose.connection.readyState !== 1) return this.buildIndex([]);
    let scenes = [];
    try {
      const Scene = require('../models/scene');
      const q = Scene.find({ gameId: key });
      const q2 = (q && typeof q.select === 'function') ? q.select('sceneId sceneName') : q;
      scenes = (q2 && typeof q2.lean === 'function') ? await q2.lean() : await q2;
    } catch (_) { scenes = []; }
    const index = this.buildIndex(scenes);
    this._cache.set(key, { at: Date.now(), index });
    return index;
  }

  /** 归一入口（异步）：`normalize({ gameId, location, characterId?, where? })`；归一不到 ⇒ 原样 + 出声 */
  static async normalize({ gameId, location, characterId = '', where = '' } = {}) {
    const raw = String(location == null ? '' : location);
    if (!raw) return { sceneId: '', via: 'empty', raw };
    const index = await this.loadSceneIndex(gameId);
    const r = this.resolveLocation(raw, index);
    if (r.via === 'unresolved' || r.via === 'ambiguous') {
      this._probeUnresolved({ where, gameId, characterId, raw, via: r.via });
    }
    return { ...r, raw };
  }

  /** 归一不到 ⇒ 出声（同一 `where|gameId|raw` 只出一次·上限 200 条防刷屏） */
  static _probeUnresolved({ where, gameId, characterId, raw, via }) {
    const key = `${where}|${gameId}|${raw}`;
    if (this._unresolvedSeen.has(key)) return;
    if (this._unresolvedSeen.size > 200) this._unresolvedSeen.clear();
    this._unresolvedSeen.add(key);
    try {
      require('./probeLogger').probe('位置归一', `未归一 via=${via} 处=${where || '-'} 角色=${characterId || '-'} 原值=${raw}`);
    } catch (_) { /* 埋点静默 */ }
  }

  static _clearCache() { this._cache.clear(); this._unresolvedSeen.clear(); }
}

module.exports = SceneLocationNormalizer;
