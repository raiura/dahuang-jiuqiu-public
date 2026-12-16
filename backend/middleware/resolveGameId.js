const GameService = require('../services/gameService');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');

/**
 * 统一解析 URL 中的 gameId 参数
 *
 * 支持 MongoDB _id 或 slug，将 req.params.gameId 替换为 canonical _id。
 * 挂载到 /api/games/:gameId/* 子路由前，确保后续路由与 Service 层始终拿到
 * 一致的 MongoDB _id，避免 slug 与 _id 混用导致查询为空。
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
async function resolveGameId(req, res, next) {
  try {
    const rawGameId = req.params.gameId;

    // 无 gameId 参数的路由（如 /api/games 列表）直接放行
    if (!rawGameId) {
      return next();
    }

    const game = await GameService.findByIdOrSlug(rawGameId);
    if (!game) {
      Logger.warn(`[resolveGameId] 游戏不存在: ${rawGameId}`);
      return ResponseUtil.error(res, '游戏不存在', 404);
    }

    const canonicalId = game._id.toString();
    req.params.gameId = canonicalId;
    req.gameId = canonicalId;
    req.game = game;

    next();
  } catch (error) {
    Logger.error('[resolveGameId] 解析 gameId 失败:', error);
    ResponseUtil.error(res, '解析游戏 ID 失败', 500);
  }
}

module.exports = resolveGameId;
