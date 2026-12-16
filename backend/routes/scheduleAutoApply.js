/**
 * 日程模板自动应用路由
 * POST /api/games/:gameId/schedule-auto-apply
 *
 * 为指定游戏下的角色自动推断并应用合适的日程模板。
 * - 传入 characterIds 时，仅对这些角色应用
 * - 未传入 characterIds 时，自动补录该游戏下尚无全局日程的角色
 */

const express = require('express');
const router = express.Router({ mergeParams: true });
const Game = require('../models/game');
const Character = require('../models/character');
const { CharacterSchedule } = require('../models');
const ScheduleTemplateService = require('../services/scheduleTemplateService');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const authMiddleware = require('../middleware/auth');
const backupService = require('../services/backupService');
const { validateBody } = require('../middleware/validator');
const { scheduleAutoApplySchemas } = require('../validators');

/**
 * 通过 ID 或 slug 查找游戏
 * @param {string} idOrSlug
 * @returns {Promise<Object|null>}
 */
async function findGameByIdOrSlug(idOrSlug) {
  if (!idOrSlug) return null;
  return await Game.findOne({ $or: [{ _id: idOrSlug }, { slug: idOrSlug }] });
}

/**
 * POST /api/games/:gameId/schedule-auto-apply
 * 自动推断并应用日程模板
 */
router.post('/', authMiddleware.verifyToken, validateBody(scheduleAutoApplySchemas.apply), async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId = null, characterIds, mode = 'fill_empty' } = req.body;
    const userId = req.userId;
    const userRole = req.userRole;

    const game = await findGameByIdOrSlug(gameId);
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }

    // 权限检查：仅游戏创作者或管理员可操作
    const isAdmin = userRole === 'admin';
    const isCreator = game.creator && game.creator.toString() === userId;
    if (!isAdmin && !isCreator) {
      return ResponseUtil.error(res, '无权限为此游戏应用日程模板', 403);
    }

    const normalizedGameId = game._id.toString();
    let targetCharacterIds = characterIds;

    // 未提供 characterIds 时，自动补录无日程角色
    if (!Array.isArray(targetCharacterIds) || targetCharacterIds.length === 0) {
      const characters = await Character.find({ gameId: normalizedGameId });
      const existing = await CharacterSchedule.find(
        { gameId: normalizedGameId, saveId: saveId || null },
        'characterId'
      ).lean();
      const existingIds = new Set(existing.map(s => s.characterId));
      targetCharacterIds = characters.map(c => c._id).filter(id => !existingIds.has(id));
    }

    if (targetCharacterIds.length === 0) {
      return ResponseUtil.success(
        res,
        { applied: [], skipped: [], errors: [] },
        '没有需要应用模板的角色'
      );
    }

    const result = await ScheduleTemplateService.autoApplyByCharacter({
      gameId: normalizedGameId,
      saveId,
      characterIds: targetCharacterIds,
      mode
    });

    backupService.markDirty('character_schedules');

    Logger.info(
      `[schedule-auto-apply] 游戏 ${normalizedGameId} 完成: ` +
      `应用 ${result.applied.length}, 跳过 ${result.skipped.length}, 错误 ${result.errors.length}`
    );

    ResponseUtil.success(res, result, '日程模板自动应用完成');
  } catch (error) {
    Logger.error('自动应用日程模板失败:', error);
    ResponseUtil.error(res, error.message || '自动应用失败', 500);
  }
});

module.exports = router;
