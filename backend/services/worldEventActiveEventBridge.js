/**
 * WorldEventActiveEventBridge — 世界事件 → activeEvents 转换桥
 *
 * 职责：把 TimeEngine.advance() 返回的 heartbeatEvents 转换为
 *       ScheduleService.findSpecialSchedule() 可识别的 activeEvents 字符串数组。
 *
 * 设计原则：
 *   - 只读转换，不修改原始事件对象
 *   - 生成稳定、可预测的 ID，便于作者在 specialSchedules 中配置
 *   - 区域/势力等动态信息保留在原始事件对象中，由移动偏移服务消费
 *
 * @version 1.0.0
 * @module services/worldEventActiveEventBridge
 */

'use strict';

class WorldEventActiveEventBridge {
  /**
   * 把 worldEvents 转换为 activeEvents 字符串数组
   * @param {Array} worldEvents - TimeEngine.advance 返回的 heartbeatEvents
   * @returns {Array<String>}
   */
  static toActiveEventIds(worldEvents = []) {
    const ids = worldEvents.map(e => this._toId(e)).filter(Boolean);
    return [...new Set(ids)];
  }

  /**
   * 单个世界事件 → activeEventId
   * @private
   */
  static _toId(event) {
    const { eventType, payload } = event || {};
    if (!payload) return null;

    const data = payload.data || {};

    switch (eventType) {
      case 'qi_tide':
        return `qi_tide:${data.region || 'global'}`;

      case 'catastrophe':
        return `catastrophe:${payload.triggerReason || 'unknown'}`;

      case 'faction_change':
        return `faction_change:${data.factionName || 'unknown'}:${payload.triggerReason || 'unknown'}`;

      default:
        // 兜底：使用 eventType + 区域/势力/global
        return `${eventType}:${data.region || data.factionName || 'global'}`;
    }
  }
}

module.exports = WorldEventActiveEventBridge;
