/**
 * Stats 路由 - Phase A 新增
 * 
 * 提供队列统计、签名守卫统计等观测台需要的数据
 * 
 * @module routes/stats
 */

const express = require('express');
const router = express.Router();
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { optionalAuth } = require('../middleware/auth');

/**
 * GET /api/stats/queue
 * 队列统计浮窗数据
 * 返回 QueueManager 当前状态 + 签名守卫跳过统计
 */
router.get('/queue', optionalAuth, async (req, res) => {
  try {
    const QueueManager = require('../services/queueManager');
    const status = QueueManager.getStatus();
    // GW-009（2026-08-18）：透出 condenserQueue 内部队列——staging 归零 ≠ 排干（实测假象修复）
    const condenserQueue = require('../services/condenserQueue');
    const condenser = condenserQueue.getStatus();

    // 估算节省Token（粗略：每次跳过 ≈ 1500 tokens）
    const tokensPerSkip = 1500;
    const savedTokens = status.stats.skippedBySignature * tokensPerSkip;

    ResponseUtil.success(res, {
      queues: status.queues,
      condenser,  // condenserQueue 内部状态（length/inflight/轨道并发）
      stats: {
        ...status.stats,
        savedTokensEstimate: savedTokens
      },
      config: {
        hotInterval: status.config.hotInterval,
        warmInterval: status.config.warmInterval,
        coldInterval: status.config.coldInterval
      }
    });
  } catch (error) {
    Logger.error('[Stats] 队列统计查询失败:', error.message);
    ResponseUtil.error(res, '队列统计查询失败', 500);
  }
});

/**
 * GET /api/stats/signature
 * 签名守卫统计（按存档）
 * Query: saveId
 */
router.get('/signature', optionalAuth, async (req, res) => {
  try {
    const { saveId } = req.query;
    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    const SaveStateService = require('../services/saveStateService');
    const cache = await SaveStateService.getSignatureCache(saveId);

    const entityCounts = {
      character: 0,
      scene: 0,
      object: 0,
      total: 0
    };

    for (const key of Object.keys(cache)) {
      entityCounts.total++;
      if (key.startsWith('character_')) entityCounts.character++;
      else if (key.startsWith('scene_')) entityCounts.scene++;
      else if (key.startsWith('object_')) entityCounts.object++;
    }

    ResponseUtil.success(res, {
      saveId,
      entityCounts,
      lastUpdated: Object.values(cache)[0]?.updatedAt || null
    });
  } catch (error) {
    Logger.error('[Stats] 签名统计查询失败:', error.message);
    ResponseUtil.error(res, '签名统计查询失败', 500);
  }
});

module.exports = router;
