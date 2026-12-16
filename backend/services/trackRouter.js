/**
 * TrackRouter - 双轨分发器（Phase A 占位）
 *
 * 决定凝练事件走 AI 轨道（显性观）还是规则轨道（静默观）。
 *
 * Phase A 实现：所有凝练仍走 AI 轨道。TrackRouter 只做一个占位实现，
 * 接口在 Phase A 就定型，Phase B 只需填充 _ruleTrack() 实现。
 *
 * @module services/trackRouter
 */

const Logger = require('../utils/logger');

class TrackRouter {
  /**
   * 路由任务到对应轨道
   * @param {Object} task - 队列任务
   * @param {Object} strategy - 调度策略
   * @returns {Object} { action, track, result }
   */
  static async route(task, strategy) {
    const track = strategy?.defaultTrack || 'AI';

    if (track === 'AI') {
      return await this._aiTrack(task);
    }

    if (track === 'RULE') {
      return await this._ruleTrack(task);
    }

    // 未知轨道，降级到 AI
    Logger.warn(`[TrackRouter] 未知轨道: ${track}，降级到 AI`);
    return await this._aiTrack(task);
  }

  /**
   * AI 轨道：复用现有凝练逻辑
   * Phase A：直接透传，由 condenserQueue 处理
   */
  static async _aiTrack(task) {
    // Phase A：AI 轨道不做额外处理，任务已入 condenserQueue
    // 此处仅做日志标记和统计
    Logger.debug(`[TrackRouter] AI 轨道: ${task.ownerType}/${task.ownerId}`);

    return {
      action: 'PASS',
      track: 'AI',
      result: null,
      message: '已入 AI 凝练队列'
    };
  }

  /**
   * RULE 轨道：规则凝练（Phase B 实现）
   *
   * Phase A 占位：记录日志但不执行。
   * Phase B 将填充：
   *   - 环境变化 → 模板化摘要
   *   - 无形之物状态变化 → 结构化记录
   *   - 背景角色位置迁移 → 日志条目
   */
  static async _ruleTrack(task) {
    // Phase A 占位
    Logger.info(`[TrackRouter] RULE 轨道占位: ${task.ownerType}/${task.ownerId}, 待 Phase B 实现`);

    return {
      action: 'PLACEHOLDER',
      track: 'RULE',
      result: null,
      message: 'RULE 轨道待 Phase B 实现'
    };
  }

  /**
   * 判断某类任务是否适合 RULE 轨道（Phase B 预研接口）
   *
   * @param {Object} task
   * @returns {Boolean}
   */
  static isRuleEligible(task) {
    // Phase A：全部返回 false
    // Phase B 将基于以下规则：
    // - ownerType === 'object' && formType === 'intangible'
    // - ownerType === 'character' && importance === 'background'
    // - ownerType === 'world'
    // - 事件类型为环境变化（天气、灵气波动等）
    return false;
  }

  /**
   * 获取轨道统计（用于观测台）
   */
  static getStats() {
    return {
      aiTrackCount: 0,      // Phase A 不统计（由 QueueManager 统计）
      ruleTrackCount: 0,    // Phase B 启用
      placeholderCount: 0,  // Phase A 占位计数
      phase: 'A'
    };
  }
}

module.exports = TrackRouter;
