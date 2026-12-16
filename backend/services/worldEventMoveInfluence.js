/**
 * WorldEventMoveInfluence — 世界事件 → NPC 移动偏移
 *
 * 职责：在世界事件影响下，调整 NPC 在随机偏离时的目标场景选择。
 *
 * V1.0 规则：
 *   - 仅对 catastrophe 事件产生偏移
 *   - 若 NPC 当前位置或日程位置位于受灾区域，优先逃向未受灾的相邻场景
 *   - 若所有相邻场景均在受灾区域，建议原地等待（由调用方决定是否移动）
 *
 * @version 1.0.0
 * @module services/worldEventMoveInfluence
 */

'use strict';

class WorldEventMoveInfluence {
  /**
   * 应用世界事件对 NPC 移动的偏移
   * @param {Object} params
   * @param {Array} params.worldEvents - 当前辰的世界事件对象数组
   * @param {String} params.currentLocation - NPC 当前位置（最近 move 记录的位置）
   * @param {String} params.scheduledLocation - NPC 日程指定的目标位置
   * @param {Array} params.neighbors - 相邻场景边数组 [{ sceneId, ... }]
   * @returns {Object|null} { targetSceneId, reason } 或 null（无需偏移）
   */
  static apply({ worldEvents = [], currentLocation = '', scheduledLocation = '', neighbors = [] }) {
    if (!neighbors.length) return null;

    const catastrophes = this._extractCatastrophes(worldEvents);
    if (!catastrophes.length) return null;

    const affected = new Set();
    for (const c of catastrophes) {
      for (const r of c.affectedRegions || []) {
        if (r) affected.add(r);
      }
    }

    if (!affected.size) return null;

    const isThreatened = affected.has(currentLocation) || affected.has(scheduledLocation);
    if (!isThreatened) return null;

    const safeNeighbors = neighbors.filter(n => n.sceneId && !affected.has(n.sceneId));
    if (safeNeighbors.length === 0) {
      // 无处可逃，原地等待
      return {
        targetSceneId: currentLocation || scheduledLocation,
        reason: 'world_event:catastrophe:trapped'
      };
    }

    const target = safeNeighbors[Math.floor(Math.random() * safeNeighbors.length)];
    return {
      targetSceneId: target.sceneId,
      reason: 'world_event:catastrophe:flee'
    };
  }

  /**
   * 从世界事件列表中提取 catastrophe 数据
   * @private
   */
  static _extractCatastrophes(worldEvents) {
    return worldEvents
      .filter(e => e && e.eventType === 'catastrophe')
      .map(e => e.payload?.data)
      .filter(Boolean);
  }
}

module.exports = WorldEventMoveInfluence;
