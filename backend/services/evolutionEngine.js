const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
const NPCImportanceEvaluator = require('./npcImportanceEvaluator');
const chronicleService = require('./chronicleService');
const { ChronicleV2 } = require('../models');
const EvolutionTimeUtils = require('./evolution/evolutionTimeUtils');

/**
 * EvolutionEngine - NPC 演化引擎（V2.0 适配版 · ACT-E 规则插件化）
 *
 * Phase 5 变更：从 Chronicle V1.5 迁移至 Chronicle V2.0
 * - 记录调用：ChronicleRecorder.recordCharacterEvent() → chronicleService.record()
 * - 查询调用：ChronicleQueryEngine.queryCharacterThreads() → ChronicleV2.find({ hooks: ... })
 * - 旧 V1 数据已废弃（用户确认可丢弃）
 *
 * ACT-E 变更：
 * - evolve() 改为遍历 EvolutionRuleRegistry 执行规则插件
 * - _checkMove / _checkThreadDriven 保留为兼容代理，delegate 到对应规则
 * - 时间工具方法委托 EvolutionTimeUtils，但保留对外签名
 *
 * 职责：玩家推进时间时，重要 NPC 按确定性规则自主演化，产生叙事珠子
 */
class EvolutionEngine {

  /**
   * 按天推演所有重要 NPC
   * @param {String} gameId
   * @param {String} saveId
   * @param {Object} fromTime - 推演起始时间 {year, month, day, hour}
   * @param {Object} toTime   - 推演结束时间 {year, month, day, hour}
   * @param {Object} options - { worldEvents = [] }
   * @returns {Array} 产生的新珠子数组
   */
  static async evolve(gameId, saveId, fromTime, toTime, options = {}) {
    try {
      const { worldEvents = [], crossedDay = false } = options;
      const daysPassed = this._calculateGameDays(fromTime, toTime);

      // GW-D3 桥接（P0，2026-08-17 雷定音）：跨天即推演——
      // 玩家 +1/+2/+6 辰快进跨天时（daysPassed 可能为 0，如 6 辰=0.5 天 floor 后为 0），
      // 只要推进时段内跨越日界，就推演当天；未跨天且不足 1 天仍跳过（避免半日重复推演）。
      // 与日凝练同源触发：userSaves.js 已用 crossedHours 含 day 触发 triggerDayConsolidation。
      if (daysPassed < 1 && !crossedDay) {
        Logger.info('[EvolutionEngine] 未跨天且时间跨度不足1天，跳过推演');
        return [];
      }

      // 跨天但天数不足 1（如 6 辰跨天）：至少推演 1 天；正常批量推进按实际天数
      const effectiveDays = Math.max(daysPassed, crossedDay ? 1 : 0);
      const actualDays = Math.min(effectiveDays, 7);
      if (effectiveDays > 7) {
        Logger.warn(`[EvolutionEngine] 时间跨度 ${effectiveDays} 天超过上限，只推演前 7 天`);
      }

      const importantNPCs = await NPCImportanceEvaluator.getImportantNPCs(gameId, saveId);
      if (importantNPCs.length === 0) {
        Logger.info('[EvolutionEngine] 无重要角色，跳过推演');
        // TD-YAOTEST（2026-08-20）：静默哑火必须可见——重要性筛除是演化断链高发点
        probe('演化-跳过', `无重要角色（重要性评估全灭）gameId=${gameId} saveId=${saveId}`);
        return [];
      }

      Logger.info(`[EvolutionEngine] 开始推演: ${actualDays}天 × ${importantNPCs.length}角色`);

      const registry = require('./evolution/evolutionRuleRegistry');
      const EvolutionContextBuilder = require('./evolution/evolutionContextBuilder');
      const { Character } = require('../models');

      const newBeads = [];
      const eventsByDay = this._groupWorldEventsByDay(worldEvents, actualDays, toTime);
      const rules = registry.getRules();

      for (let day = 0; day < actualDays; day++) {
        const currentGameTime = this._addGameDays(toTime, -(actualDays - day - 1));
        const dayWorldEvents = eventsByDay[day] || [];

        for (const npcId of importantNPCs) {
          const npc = await Character.findById(npcId).lean();
          if (!npc) continue;

          const ctx = await EvolutionContextBuilder.build({
            gameId,
            saveId,
            npcId,
            npc,
            gameTime: currentGameTime,
            dayIndex: day,
            actualDays,
            worldEvents: dayWorldEvents,
            allImportantNPCs: importantNPCs
          });

          for (const Rule of rules) {
            try {
              if (await Rule.isEligible(ctx)) {
                const bead = await Rule.execute(ctx);
                if (bead) newBeads.push(bead);
              }
            } catch (ruleError) {
              Logger.warn(`[EvolutionEngine] 规则 ${Rule.meta?.ruleId || 'unknown'} 执行失败:`, ruleError.message);
            }
          }
        }
      }

      Logger.info(`[EvolutionEngine] 推演完成: 产生 ${newBeads.length} 颗新珠子`);
      // 观外实测探针：按 eventType 分组统计，实测时一眼看穿各规则产出
      const typeCounts = {};
      for (const b of newBeads) { const t = b?.eventType || 'unknown'; typeCounts[t] = (typeCounts[t] || 0) + 1; }
      probe('演化-日推进', `产珠 ${newBeads.length} 颗 | ${Object.entries(typeCounts).map(([t, n]) => `${t}×${n}`).join(' ') || '（无）'}`);
      return newBeads;

    } catch (error) {
      Logger.error('[EvolutionEngine] 推演失败:', error);
      return [];
    }
  }

  // ═══ 兼容代理：原硬编码规则 ═══

  /**
   * 规则1：跨区域移动检测（兼容代理）
   */
  static async _checkMove(gameId, saveId, npcId, npc, gameTime, Scene, worldEvents = [], playerContext = null) {
    const registry = require('./evolution/evolutionRuleRegistry');
    const EvolutionContextBuilder = require('./evolution/evolutionContextBuilder');
    const MoveRule = registry.getRule('move');
    if (!MoveRule) return null;

    const ctx = await EvolutionContextBuilder.build({
      gameId,
      saveId,
      npcId,
      npc,
      gameTime,
      dayIndex: 0,
      actualDays: 1,
      worldEvents,
      playerContext
    });
    return MoveRule.execute(ctx);
  }

  /**
   * 规则2：悬钩驱动的行为倾向（兼容代理）
   */
  static async _checkThreadDriven(gameId, saveId, npcId, npc, gameTime) {
    const registry = require('./evolution/evolutionRuleRegistry');
    const EvolutionContextBuilder = require('./evolution/evolutionContextBuilder');
    const ThreadDrivenRule = registry.getRule('threadDriven');
    if (!ThreadDrivenRule) return null;

    const ctx = await EvolutionContextBuilder.build({
      gameId,
      saveId,
      npcId,
      npc,
      gameTime,
      dayIndex: 0,
      actualDays: 1
    });
    return ThreadDrivenRule.execute(ctx);
  }

  // ═══ 公开接口 ═══

  /**
   * 获取NPC最近移动记录（公开接口，供FactionChangeDetector使用）
   * @param {String} gameId
   * @param {String} saveId
   * @param {String} npcId
   * @param {Object} options - { limit, since }
   * @returns {Array} 移动记录数组
   */
  static async getRecentMoves(gameId, saveId, npcId, options = {}) {
    const limit = options.limit || 5;
    const since = options.since || null;

    const query = {
      gameId,
      saveId,
      ownerType: 'character',
      ownerId: npcId,
      eventType: 'move'
    };
    if (since) {
      query['spacetime.elapsedHours'] = { $gte: since };
    }

    return await ChronicleV2.find(query)
      .sort({ 'spacetime.elapsedHours': -1 })
      .limit(limit)
      .lean();
  }

  // ═══ 内部工具（现委托 EvolutionTimeUtils，保留签名）═══

  static _calculateGameDays(fromTime, toTime) {
    return EvolutionTimeUtils._calculateGameDays(fromTime, toTime);
  }

  static _addGameHours(time, hours) {
    return EvolutionTimeUtils._addGameHours(time, hours);
  }

  static _addGameDays(time, days) {
    return EvolutionTimeUtils._addGameDays(time, days);
  }

  static _groupWorldEventsByDay(worldEvents, actualDays, toTime) {
    return EvolutionTimeUtils._groupWorldEventsByDay(worldEvents, actualDays, toTime);
  }
}

module.exports = EvolutionEngine;
