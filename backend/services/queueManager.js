/**
 * QueueManager - 三级队列管理器
 * 
 * 在 condenserQueue 之上建立分级包装层。
 * 不替换 condenserQueue 的存储和重试机制，只增加优先级调度。
 * 
 * Phase A 核心模块 · 经济地基
 * 
 * @module services/queueManager
 */

const Logger = require('../utils/logger');
// ★TD-20261115-WORLDCOND-FIX 件①丁-3a：QM 提交探针（utils 叶·无环）
const { probe } = require('../utils/probeLogger');

// 懒加载 condenserQueue，避免循环依赖
let condenserQueue = null;
function getCondenserQueue() {
  if (!condenserQueue) {
    condenserQueue = require('./condenserQueue');
  }
  return condenserQueue;
}

class QueueManager {
  constructor() {
    // 三级队列
    this.hotQueue = [];     // 玩家/重要角色/大场景 → 立即处理
    this.warmQueue = [];    // 次要角色/小场景/有形应物 → 批量处理
    this.coldQueue = [];    // 背景角色/无形应物/环境变化 → 延迟处理

    // 处理状态
    this.processing = {
      hot: false,
      warm: false,
      cold: false
    };

    // 定时器
    this._timers = {
      hot: null,
      warm: null,
      cold: null
    };

    // 配置
    this.config = {
      hotInterval: 0,        // 立即处理（不延迟）
      warmInterval: 30000,   // 温队列：30秒批量
      coldInterval: 300000,  // 冷队列：5分钟批量
      maxQueueLength: 1000,  // 队列上限
      maxBatchSize: 10,      // 单次批量提交数
      fallbackScanInterval: 600000 // 保底扫描：10分钟
    };

    // 统计
    this.stats = {
      hotProcessed: 0,
      warmProcessed: 0,
      coldProcessed: 0,
      skippedBySignature: 0,
      droppedByLimit: 0,
      lastResetAt: new Date()
    };

    // 启动保底扫描
    this._startFallbackScan();
  }

  /**
   * 添加任务（替代 condenserQueue.add）
   * @param {Object} task - 任务描述
   *   { type, gameId, saveId, ownerType, ownerId, userId, priority, track, signatureCheck }
   */
  add(task) {
    const priority = task.priority || 'warm';
    const queue = this._selectQueue(priority);

    // 队列上限检查
    if (queue.length >= this.config.maxQueueLength) {
      // 丢弃最旧的冷队列任务，热/温队列记录日志但不丢弃（更重要）
      if (priority === 'cold') {
        const dropped = queue.shift();
        this.stats.droppedByLimit++;
        Logger.warn(`[QueueManager] 冷队列超限丢弃: ${dropped.ownerType}/${dropped.ownerId}`);
      } else {
        Logger.warn(`[QueueManager] ${priority} 队列接近上限: ${queue.length}/${this.config.maxQueueLength}`);
      }
    }

    queue.push({
      ...task,
      addedAt: new Date(),
      retryCount: 0
    });

    Logger.debug(`[QueueManager] ${priority} 队列入队: ${task.ownerType}/${task.ownerId}, 当前长度: ${queue.length}`);
    this._scheduleProcessing(priority);
  }

  /**
   * 选择队列
   */
  _selectQueue(priority) {
    switch (priority) {
      case 'hot': return this.hotQueue;
      case 'warm': return this.warmQueue;
      case 'cold': return this.coldQueue;
      default: return this.warmQueue;
    }
  }

  /**
   * 调度处理
   */
  _scheduleProcessing(priority) {
    const interval = this.config[`${priority}Interval`];

    if (interval === 0) {
      // 热队列立即处理（异步，不阻塞）
      setImmediate(() => this._processQueue(priority));
    } else {
      // 温/冷队列延迟处理（防抖）
      if (this._timers[priority]) clearTimeout(this._timers[priority]);
      this._timers[priority] = setTimeout(() => {
        this._processQueue(priority);
      }, interval);
    }
  }

  /**
   * 处理队列
   */
  async _processQueue(priority) {
    if (this.processing[priority]) return;

    const queue = this._selectQueue(priority);
    if (queue.length === 0) return;

    this.processing[priority] = true;

    try {
      // 取出所有任务（或按maxBatchSize分批）
      const tasks = queue.splice(0, queue.length);
      
      Logger.info(`[QueueManager] ${priority} 队列批量提交: ${tasks.length} 个任务 → condenserQueue`);
      // ★TD-20261115-WORLDCOND-FIX 件①丁-3a（探针纯增·原 Logger 一字不抹）：一批一行——
      //   级别/任务数/首末 owner·day（锁位档 R6：针本身就是聚合行，不逐任务打、不设计数聚合；
      //   排干缺席时凭本针可反推 staged 任务是否到过提交口）
      try {
        const _first = tasks[0], _last = tasks[tasks.length - 1];
        probe('队列-提交', `级别=${priority} 任务数=${tasks.length}`
          + ` 首=${_first.ownerType}/${_first.ownerId}@${_first.year}-${_first.month}-${_first.day}`
          + ` 末=${_last.ownerType}/${_last.ownerId}@${_last.year}-${_last.month}-${_last.day}`);
      } catch (_) { /* 埋点静默 */ }

      // 批量提交给 condenserQueue（复用其重试和错误处理）
      // GW-009（TD-QUEUE-20260818）：condenserQueue 已是受控并行工人池（RULE 8 / AI 3 轨道并发 +
      // 同 owner 保序 + hot>warm>cold 消费优先级）；本管理器职责是 staging 节奏（延迟/批量/优先级分级）
      const cq = getCondenserQueue();
      
      for (const task of tasks) {
        try {
          cq.add(task);
        } catch (err) {
          Logger.error(`[QueueManager] 提交 condenserQueue 失败: ${task.ownerType}/${task.ownerId}`, err.message);
          // 不阻塞后续任务，记录错误继续
        }
      }

      // 更新统计
      this.stats[`${priority}Processed`] += tasks.length;

    } catch (err) {
      Logger.error(`[QueueManager] ${priority} 队列处理异常:`, err.message);
    } finally {
      this.processing[priority] = false;
    }
  }

  /**
   * 启动保底扫描（每10分钟强制检查温+冷队列）
   */
  _startFallbackScan() {
    setInterval(() => {
      if (this.warmQueue.length > 0 && !this.processing.warm) {
        Logger.info(`[QueueManager] 保底扫描: 温队列 ${this.warmQueue.length} 个任务待处理`);
        this._processQueue('warm');
      }
      if (this.coldQueue.length > 0 && !this.processing.cold) {
        Logger.info(`[QueueManager] 保底扫描: 冷队列 ${this.coldQueue.length} 个任务待处理`);
        this._processQueue('cold');
      }
    }, this.config.fallbackScanInterval);
  }

  /**
   * 获取队列统计
   * @returns {Object}
   */
  getStats() {
    return {
      hotLength: this.hotQueue.length,
      warmLength: this.warmQueue.length,
      coldLength: this.coldQueue.length,
      hotProcessed: this.stats.hotProcessed,
      warmProcessed: this.stats.warmProcessed,
      coldProcessed: this.stats.coldProcessed,
      totalProcessed: this.stats.hotProcessed + this.stats.warmProcessed + this.stats.coldProcessed,
      skippedBySignature: this.stats.skippedBySignature,
      droppedByLimit: this.stats.droppedByLimit,
      lastResetAt: this.stats.lastResetAt
    };
  }

  /**
   * 重置统计
   */
  resetStats() {
    this.stats = {
      hotProcessed: 0,
      warmProcessed: 0,
      coldProcessed: 0,
      skippedBySignature: 0,
      droppedByLimit: 0,
      lastResetAt: new Date()
    };
  }

  /**
   * 记录签名跳过（用于统计）
   */
  recordSignatureSkip() {
    this.stats.skippedBySignature++;
  }

  /**
   * 获取完整状态（用于观测台和调试）
   */
  getStatus() {
    return {
      queues: {
        hot: { length: this.hotQueue.length, processing: this.processing.hot },
        warm: { length: this.warmQueue.length, processing: this.processing.warm },
        cold: { length: this.coldQueue.length, processing: this.processing.cold }
      },
      stats: this.getStats(),
      config: {
        hotInterval: this.config.hotInterval,
        warmInterval: this.config.warmInterval,
        coldInterval: this.config.coldInterval,
        maxQueueLength: this.config.maxQueueLength,
        maxBatchSize: this.config.maxBatchSize
      }
    };
  }
}

// 单例模式
let instance = null;
function getInstance() {
  if (!instance) {
    instance = new QueueManager();
  }
  return instance;
}

// 导出类（供测试）和单例方法（供生产）
module.exports = {
  QueueManager,
  add: (task) => getInstance().add(task),
  getStats: () => getInstance().getStats(),
  getStatus: () => getInstance().getStatus(),
  resetStats: () => getInstance().resetStats(),
  recordSignatureSkip: () => getInstance().recordSignatureSkip()
};
