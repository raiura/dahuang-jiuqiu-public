/**
 * 世界位置路由 — 观测台 NPC 分布专用
 *
 * 挂载点：/api/games/:gameId/world/*
 * 当前端点：
 *   GET /api/games/:gameId/world/locations?saveId=&year=&month=&day=&hour=
 */

const express = require('express');
const router = express.Router({ mergeParams: true });
const { optionalAuth } = require('../middleware/auth');
const ResponseUtil = require('../utils/response');
const ObservatoryNpcService = require('../services/observatoryNpcService');

/**
 * GET /api/games/:gameId/world/locations
 * 返回按场景分组的世界 NPC 分布
 */
router.get('/locations', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, year, month, day, hour = 0 } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, '需要 saveId 参数', 400);
    }

    const gameTime = {
      year: parseInt(year || 1, 10),
      month: parseInt(month || 1, 10),
      day: parseInt(day || 1, 10),
      hour: parseInt(hour || 0, 10)
    };

    const result = await ObservatoryNpcService.getWorldDistribution({
      gameId,
      saveId,
      gameTime
    });

    return ResponseUtil.success(res, result);
  } catch (err) {
    console.error('[WorldLocations] 获取世界 NPC 分布失败:', err);
    return ResponseUtil.error(res, err.message, 500);
  }
});

module.exports = router;
