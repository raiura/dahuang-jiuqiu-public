/**
 * observationField.js — 观法场域叠加计算路由
 *
 * 接口：GET /api/games/:gameId/observation-field
 * 设计来源：45号文档 Phase D 施工计划
 */

const express = require('express');
const router = express.Router();
const { UserSave, Scene, Character } = require('../models');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const ObservationFieldService = require('../services/observationFieldService');

/**
 * GET /api/games/:gameId/observation-field
 *
 * Query:
 *   ?saveId=xxx       // 存档ID（必填）
 *   &sceneId=xxx      // 场景ID（必填）
 *   &npcId=xxx        // NPC ID（可选）
 *   &includeMoment=1  // 是否叠加时辰天象（可选，默认0）
 *
 * 返回完整场域结构（与45号文档3.5节对齐）
 */
router.get('/:gameId/observation-field', async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, sceneId, npcId, includeMoment } = req.query;

    // 1. 参数校验
    if (!saveId) {
      return ResponseUtil.error(res, '缺少必填参数 saveId', 400);
    }
    if (!sceneId) {
      return ResponseUtil.error(res, '缺少必填参数 sceneId', 400);
    }

    // 2. 读取存档（校验归属）
    const save = await UserSave.findById(saveId);
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    // 宽松校验：存档的 gameId 或 userId 匹配
    const userId = req.user?._id?.toString?.() || req.user?.id;
    if (save.gameId?.toString?.() !== gameId && save.userId?.toString?.() !== userId) {
      return ResponseUtil.error(res, '无权访问该存档', 403);
    }

    // 3. 读取玩家角色（V3 userCharacter）
    let userCharacter = null;
    if (save.data?.userCharacter) {
      userCharacter = save.data.userCharacter;
    } else {
      Logger.info('[observationField] 存档无 userCharacter，尝试从全局加载');
      const { UserCharacter } = require('../models');
      userCharacter = await UserCharacter.findOne({ userId: save.userId, isActive: true });
    }

    if (!userCharacter) {
      Logger.warn('[observationField] 未找到玩家角色，返回降级响应');
      return ResponseUtil.success(res, {
        playerHexagram: null,
        sceneField: null,
        npcField: null,
        celestialMoment: null,
        _meta: { degraded: true, reason: '无玩家角色' }
      });
    }

    // 4. 读取场景（兼容 _id 与 sceneId 路径）
    // [上帝眼] 直读模板——观测场域属观测台族全局视角不属任何档（HJVP1-R3 上帝眼标记·离昭补列·SaveReadResolver.readTemplateOwnership 同义·P2 接入）
    let scene = await Scene.findById(sceneId);
    if (!scene) {
      scene = await Scene.findOne({ gameId, sceneId });
    }
    if (!scene) {
      return ResponseUtil.error(res, '场景不存在', 404);
    }

    // 5. 读取 NPC（可选，兼容 _id 与 characterId）
    let npc = null;
    if (npcId) {
      npc = await Character.findById(npcId);
      if (!npc) {
        npc = await Character.findOne({ gameId, characterId: npcId });
      }
      if (!npc) {
        Logger.warn('[observationField] NPC 不存在:', npcId);
      }
    }

    // 6. 计算场域
    const observationField = await ObservationFieldService.calculateFullField({
      userCharacter,
      scene,
      npc,
      gameTime: save.currentTime || save.data?.currentTime,
      includeMoment: includeMoment === '1' || includeMoment === 'true'
    });

    // 7. 返回
    return ResponseUtil.success(res, observationField || {
      playerHexagram: null,
      sceneField: null,
      npcField: null,
      celestialMoment: null
    });

  } catch (error) {
    Logger.error('[observationField] 场域计算失败:', error);
    return ResponseUtil.error(res, '场域计算失败: ' + error.message, 500);
  }
});

module.exports = router;
