/**
 * rule-move.js — 跨区域移动规则插件
 *
 * 承载原 EvolutionEngine._checkMove 的全部逻辑，并接收 playerContext。
 */

const Logger = require('../../../utils/logger');
const { probe } = require('../../../utils/probeLogger');
const WorldEventMoveInfluence = require('../../worldEventMoveInfluence');
const SceneNameResolver = require('../../sceneNameResolver');

class MoveRule {
  static get meta() {
    return {
      ruleId: 'move',
      name: '跨区域移动',
      version: '1.0.0',
      description: '根据日程与场景拓扑驱动 NPC 跨区域移动',
      author: 'system',
      priority: 100,
      enabled: true,
      eventTypes: ['day_tick']
    };
  }

  static async isEligible(ctx) {
    return true;
  }

  static async execute(ctx) {
    try {
      const { gameId, saveId, npcId, npc, gameTime, worldEvents, playerContext, activeEvents, recentMove } = ctx;
      const cfg = MoveRule.config || {};
      const scheduleAdherenceRate = cfg.scheduleAdherenceRate ?? 0.7;

      // === 1. 查询日程 ===
      let scheduledLocation = '';
      let scheduleSource = 'default';
      // SPRINT-GUANWAI-P1（GW-2 定音：rule-move 扩展为主）：移动珠同构携带当前
      // 活动信息（activityMeta，58 号会典 §11.2 契约）——移动+活动一体产珠，
      // 同时作为 rule-activity 变化判定的锚点（lastMeta）
      let scheduleActivity = '';
      let scheduleDialogueContext = '';
      try {
        const schedule = await ctx.helpers.querySchedule({
          characterId: npcId,
          gameId,
          saveId,
          gameTime,
          playerContext,
          activeEvents
        });
        if (schedule && schedule.location) {
          scheduledLocation = schedule.location;
          scheduleSource = schedule.source || 'default';
          scheduleActivity = schedule.activity || '';
          scheduleDialogueContext = schedule.dialogueContext || '';
        }
      } catch (scheduleErr) {
        Logger.warn('[MoveRule] 日程查询失败，降级到现有行为:', scheduleErr.message);
      }

      // === 2. 查询最近 move 珠子 ===
      const lastMove = recentMove;
      const lastLocation = lastMove?.spacetime?.sceneId || '';

      // === 3. 日程遵循 / 偏离，确定目标位置 ===
      let targetSceneId = null;
      let targetSceneName = null;
      let moveReason = '';
      let isDeviation = false;

      if (scheduledLocation && Math.random() < scheduleAdherenceRate) {
        targetSceneId = scheduledLocation;
        moveReason = scheduleSource;
        isDeviation = false;
      } else {
        isDeviation = true;
        const currentLocation = lastLocation || scheduledLocation;
        if (currentLocation) {
          const neighbors = await ctx.helpers.getNeighbors(currentLocation);
          if (neighbors.length === 0) return null;

          const respectWorldEvent = cfg.deviation?.respectWorldEventMoveInfluence !== false;
          if (respectWorldEvent) {
            const bias = WorldEventMoveInfluence.apply({
              worldEvents,
              currentLocation: lastLocation,
              scheduledLocation,
              neighbors
            });
            if (bias && bias.targetSceneId) {
              targetSceneId = bias.targetSceneId;
              moveReason = bias.reason;
            }
          }

          if (!targetSceneId) {
            const targetEdge = neighbors[Math.floor(Math.random() * neighbors.length)];
            targetSceneId = targetEdge.sceneId;
            moveReason = 'deviation';
          }
        } else {
          const useGlobalFallback = cfg.fallback?.globalRandomWhenNoLocation !== false;
          if (!useGlobalFallback) return null;

          const scenes = await ctx.Scene.find({ gameId }).lean();
          const possibleScenes = scenes.filter(s => s.sceneId !== lastLocation);
          if (possibleScenes.length === 0) return null;
          const targetScene = possibleScenes[Math.floor(Math.random() * possibleScenes.length)];
          targetSceneId = targetScene.sceneId;
          targetSceneName = targetScene.sceneName;
          moveReason = 'fallback';
        }
      }

      // === 4. 位置未变化，不生成珠子 ===
      if (lastLocation === targetSceneId) return null;

      // === 4.5 解析目标场景中文名（2026-08-02 修复：日程驱动路径原本不解析，
      //         summary 落入 sceneId 尾段原文「前往zongmen」；仅 fallback 随机路径解析过）
      if (targetSceneId && !targetSceneName) {
        try {
          const sc = await ctx.Scene.findOne({ gameId, sceneId: targetSceneId }).lean();
          targetSceneName = sc?.sceneName || null;
        } catch (nameErr) {
          Logger.warn('[MoveRule] 场景名解析失败（降级为 ID 尾段）:', nameErr.message);
        }
      }

      // === 5. 生成移动珠子 ===
      // GW-008 修复（P0-G1）：spacetime 补 sceneId = 到达地（targetSceneId）。
      // 链条：本珠 sceneId → 下一颗 move 珠 lastLocation = lastMove.spacetime.sceneId（L56）
      //      → fromName 可回溯（不再"某处"）。到达地而非出发地——出发地由 lastLocation 字段承载。
      // GW-013 工序4：展示名统一走 SceneNameResolver（拼音尾段永不进文案）
      const fromName = lastLocation ? await SceneNameResolver.resolve(gameId, lastLocation) : '某处';
      const toName = targetSceneName || await SceneNameResolver.resolve(gameId, targetSceneId);
      const npcName = npc?.name || npcId;

      const outputs = cfg.outputs || { eventType: 'move', narrativeDensity: 'flesh' };
      const bead = await ctx.helpers.recordBead({
        gameId,
        saveId,
        layer: 1,
        layerType: 'hour',
        spacetime: {
          year: gameTime.year,
          month: gameTime.month,
          day: gameTime.day,
          hour: gameTime.hour || 0,
          sceneId: targetSceneId || lastLocation || ''  // GW-008：到达地可回溯
        },
        ownerType: 'character',
        ownerId: npcId,
        eventType: outputs.eventType || 'move',
        narrativeDensity: outputs.narrativeDensity || 'flesh',
        summary: `${npcName}从${fromName}前往${toName}`,
        // SPRINT-32-P0：观外标记（潜龙之态——玩家入场时由坍缩层读取解压）
        // SPRINT-GUANWAI-P1：activityMeta 同构写入（当前活动随移动珠落库，
        // 作为 rule-activity 变化判定锚点；58 号会典 §11.2 契约）
        // 边界暗卫 FINDING-A 修复：仅「遵循日程」时携带 activityMeta——
        // 偏离日她未在日程地从事日程活动，location=活动发生场景（§11.2），
        // 附到随机邻居到达地会造成活动-位置事实错配并污染 rule-activity 锚点
        metadata: {
          offstage: true,
          source: 'EvolutionEngine',
          ...(!isDeviation && scheduleActivity ? {
            activityMeta: {
              activity: scheduleActivity,
              location: targetSceneId || lastLocation || '',
              dialogueContext: scheduleDialogueContext,
              source: scheduleSource
            }
          } : {})
        },
        npcMovementMeta: {
          isDeviation,
          reason: moveReason,
          scheduledLocation,
          lastLocation
        },
        userId: null
      });

      if (bead) {
        Logger.info(`[MoveRule] 移动规则: ${npcName} ${fromName} → ${toName} (${isDeviation ? '偏离' : '遵循日程'})`);
        probe('P0-移动珠', `${npcName} ${fromName} → ${toName}（${isDeviation ? '偏离' : '遵循日程'}）${bead.spacetime?.sceneId ? ` sceneId=${bead.spacetime.sceneId}` : ''}`);
      }
      return bead;
    } catch (e) {
      Logger.warn('[MoveRule] 移动检测失败:', e.message);
      return null;
    }
  }
}

// 默认空配置；EvolutionRuleRegistry 加载时会从 move.json 覆盖
MoveRule.config = {};

module.exports = MoveRule;
