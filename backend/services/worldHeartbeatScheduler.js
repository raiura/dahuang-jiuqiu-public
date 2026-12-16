/**
 * worldHeartbeatScheduler.js — 世界心跳调度器
 *
 * 职责：统一调度三大心跳源（灵气潮汐/势力变化/天灾检测），
 *       执行去重、优先级排序、趋势合并、快进优化，
 *       生成标准化的写入任务列表供 timeEngine 批量调用。
 *
 * 设计原则：
 *   - 心跳源只管检测，不管写入
 *   - 所有去重逻辑集中在此模块
 *   - 非阻塞，异常不阻塞时间推进
 *   - 纯规则驱动，零AI成本
 *
 * @version 1.0.0
 * @module services/worldHeartbeatScheduler
 */

'use strict';

const Logger = require('../utils/logger');
const QiTideSensor = require('./qiTideSensor');
const FactionChangeDetector = require('./factionChangeDetector');
const CatastropheDetector = require('./catastropheDetector');

const LOG_PREFIX = '[WorldHeartbeatScheduler]';

class WorldHeartbeatScheduler {
  // ═══════════════════════════════════════════
  // 常量定义
  // ═══════════════════════════════════════════

  /** 事件类型优先级（数值越小优先级越高） */
  static PRIORITIES = {
    catastrophe: 1,   // 天灾最高（可覆盖同区域灵气事件）
    qi_tide: 2,     // 灵气次之
    faction_change: 3  // 势力最低
  };

  /** 趋势合并阈值：连续 N 辰同趋势只写起点和终点 */
  static TREND_MERGE_N = 3;

  /** 快进阈值：超过此值启用跳步优化 */
  static FAST_FORWARD_THRESHOLD = 3;

  // ═══════════════════════════════════════════
  // 主调度入口
  // ═══════════════════════════════════════════

  /**
   * 执行一次完整的心跳调度（每辰调用）
   *
   * @param {Object} saveData   - 完整存档数据（含 gameId, saveId）
   * @param {Object} worldState - 世界状态（含 qiField, catastropheState）
   * @param {Object} celestial  - 当前天象（celestialEngine 输出）
   * @param {Object} gameTime   - 当前游戏时间 { year, month, day, hour, elapsedHours }
   * @param {Object} options    - { fastForward: Boolean, stepIndex: Number, totalSteps: Number }
   * @returns {ScheduleResult}  调度结果
   */
  static async schedule(saveData, worldState, celestial, gameTime, options = {}) {
    const startTime = Date.now();
    const { fastForward = false, stepIndex = 0, totalSteps = 1 } = options;

    try {
      // 1. 检测三大心跳源
      const signals = await this._detectAll(
        saveData, worldState, celestial, gameTime, fastForward, stepIndex, totalSteps
      );

      // 2. 过滤 null
      const validSignals = this._filterNulls(signals);

      // 3. 生成原始任务
      let tasks = this._generateTasks(validSignals);

      // 4. 按优先级排序
      tasks = this._prioritySort(tasks);

      // 5. 去重（同区域同类只保留高优先级）
      const dedupResult = this._deduplicateByRegion(tasks);
      tasks = dedupResult.tasks;

      // 6. 趋势合并（非快进模式下）
      if (!fastForward) {
        tasks = this._mergeTrends(tasks, worldState);
      }

      const elapsed = Date.now() - startTime;
      Logger.debug(`${LOG_PREFIX} 调度完成: ${tasks.length} 任务, ${dedupResult.dedupedCount} 去重, ${elapsed}ms`);

      return {
        tasks,
        dedupStats: {
          totalSignals: validSignals.length,
          dedupedCount: dedupResult.dedupedCount,
          skippedByType: dedupResult.skippedByType
        }
      };
    } catch (err) {
      Logger.error(`${LOG_PREFIX} 调度异常:`, err.message);
      // 异常时返回空任务列表，不阻塞时间推进
      return { tasks: [], dedupStats: { totalSignals: 0, dedupedCount: 0, skippedByType: {} } };
    }
  }

  // ═══════════════════════════════════════════
  // 1. 三大心跳源检测
  // ═══════════════════════════════════════════

  /**
   * 调用三大心跳源检测器
   *
   * 快进模式：
   *   - 灵气检测：逐辰计算（纯查表成本极低，不跳过）
   *   - 势力检测：仅首尾两次执行
   *   - 天灾检测：仅首尾两次执行
   */
  static async _detectAll(saveData, worldState, celestial, gameTime, fastForward, stepIndex, totalSteps) {
    const isFirstStep = stepIndex === 0;
    const isLastStep = stepIndex === totalSteps - 1;
    const shouldSkipIntermediate = fastForward && !isFirstStep && !isLastStep;

    // 灵气检测：每辰必检（纯查表 < 1ms）
    const qiSignal = await QiTideSensor.detect(worldState, celestial);

    // 势力检测：快进模式下只检首尾
    let factionSignal = null;
    if (!shouldSkipIntermediate) {
      factionSignal = await FactionChangeDetector.detect(
        saveData.gameId,
        saveData.saveId || saveData._id,
        gameTime
      );
    }

    // 天灾检测：快进模式下只检首尾
    let catastropheSignal = null;
    if (!shouldSkipIntermediate) {
      // 构造 qiSignal 简化对象供 CatastropheDetector 使用
      const qiSummary = qiSignal ? {
        concentration: qiSignal.data?.currentConcentration ?? 50,
        trendDuration: qiSignal.data?.trendDuration ?? 0
      } : null;

      catastropheSignal = await CatastropheDetector.detect(
        worldState,
        qiSummary,
        celestial,
        saveData.gameId,
        saveData.saveId || saveData._id
      );
    }

    return [qiSignal, factionSignal, catastropheSignal];
  }

  // ═══════════════════════════════════════════
  // 2. 过滤 null
  // ═══════════════════════════════════════════

  static _filterNulls(signals) {
    return signals.filter(s => s !== null && s !== undefined);
  }

  // ═══════════════════════════════════════════
  // 3. 生成任务对象
  // ═══════════════════════════════════════════

  static _generateTasks(signals) {
    return signals.map(signal => ({
      eventType: signal.type,
      payload: signal,
      priority: this.PRIORITIES[signal.type] || 99,
      skipReason: null,
      _timestamp: Date.now() // 内部调试用
    }));
  }

  // ═══════════════════════════════════════════
  // 4. 优先级排序
  // ═══════════════════════════════════════════

  static _prioritySort(tasks) {
    return tasks.sort((a, b) => a.priority - b.priority);
  }

  // ═══════════════════════════════════════════
  // 5. 区域去重（同区域同类只保留高优先级）
  // ═══════════════════════════════════════════

  /**
   * 去重规则：
   *   - 同辰同区域同类型：只保留第一个（已按优先级排序）
   *   - 灵气+天灾同区域同辰：只保留天灾（优先级更高）
   *   - 记录被去重的原因
   */
  static _deduplicateByRegion(tasks) {
    const seen = new Map(); // key: `${region}:${eventType}`
    const result = [];
    const skippedByType = {};
    let dedupedCount = 0;

    for (const task of tasks) {
      const region = task.payload?.data?.region || task.payload?.data?.factionName || 'global';
      const key = `${region}:${task.eventType}`;

      // 检查同区域是否有更高优先级的事件
      const existingKey = `${region}:*`;
      const existing = seen.get(existingKey);

      if (existing && existing.priority < task.priority) {
        // 同区域已有更高优先级事件，当前任务被去重
        task.skipReason = `同区域(${region})已有更高优先级事件: ${existing.eventType}`;
        skippedByType[task.eventType] = (skippedByType[task.eventType] || 0) + 1;
        dedupedCount++;
        continue;
      }

      // 检查同类型同区域是否已存在
      if (seen.has(key)) {
        task.skipReason = `同区域(${region})同类型(${task.eventType})已存在`;
        skippedByType[task.eventType] = (skippedByType[task.eventType] || 0) + 1;
        dedupedCount++;
        continue;
      }

      seen.set(key, task);
      seen.set(existingKey, task); // 记录该区域最高优先级事件
      result.push(task);
    }

    return { tasks: result, dedupedCount, skippedByType };
  }

  // ═══════════════════════════════════════════
  // 6. 趋势合并
  // ═══════════════════════════════════════════

  /**
   * 趋势合并：连续 N=3 辰同趋势只保留起点和终点
   *
   * 实现：读取 worldState.qiField.changeHistory，判断当前趋势是否已连续 N 辰。
   * 如果是，标记当前任务为"趋势中间点"并跳过写入（但更新 worldState 状态）。
   *
   * 注意：此优化减少珠子数量，但 worldState 状态仍需每辰更新。
   */
  static _mergeTrends(tasks, worldState) {
    const qiField = worldState?.qiField;
    if (!qiField || !qiField.changeHistory || qiField.changeHistory.length < this.TREND_MERGE_N) {
      return tasks;
    }

    const history = qiField.changeHistory;
    const recent = history.slice(-this.TREND_MERGE_N);

    // 检查最近 N 辰是否同趋势
    const firstTrend = recent[0]?.trend;
    if (!firstTrend || firstTrend === 'stable') return tasks;

    const allSameTrend = recent.every(h => h.trend === firstTrend);
    if (!allSameTrend) return tasks;

    // 连续 N 辰同趋势：只保留 qi_tide 任务的起点和终点
    // 当前辰如果是中间点（不是第 N 辰的倍数），标记跳过
    const trendLength = history.filter(h => h.trend === firstTrend).length;
    const isEndpoint = trendLength % this.TREND_MERGE_N === 0 || trendLength === this.TREND_MERGE_N;

    if (!isEndpoint) {
      // 标记 qi_tide 任务为趋势中间点（跳过写入）
      return tasks.map(task => {
        if (task.eventType === 'qi_tide') {
          return {
            ...task,
            skipReason: `趋势合并: ${firstTrend} 连续${trendLength}辰，中间点跳过`
          };
        }
        return task;
      });
    }

    return tasks;
  }

  // ═══════════════════════════════════════════
  // 7. 快进模式判断
  // ═══════════════════════════════════════════

  /**
   * 判断是否应该启用快进模式
   * @param {Number} hours - 推进的时辰数
   * @returns {Boolean}
   */
  static isFastForward(hours) {
    return hours > this.FAST_FORWARD_THRESHOLD;
  }
}

module.exports = WorldHeartbeatScheduler;
