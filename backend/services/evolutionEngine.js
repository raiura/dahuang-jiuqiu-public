const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
const NPCImportanceEvaluator = require('./npcImportanceEvaluator');
const chronicleService = require('./chronicleService');
const { ChronicleV2 } = require('../models');
const EvolutionTimeUtils = require('./evolution/evolutionTimeUtils');
const { TIME_HIERARCHY } = require('../config/time-hierarchy');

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

      // ★★2026-12-20（长距 move 黑屏修复·甲案）：原 actualDays=Math.min(effectiveDays,7) 硬截断
      //   （旧 V2 计划写过「超过7天的时间跳跃分多次推演」却从未实现）⇒ 30 日路程只演到达前 7 日，
      //   24 个完成日 0 演化珠。现按皇极历的自然月（TIME_HIERARCHY.DAY_PER_MONTH=30 日）分批，
      //   一批最多 30 日，整段逐批走完（不分片截断）。自然层界进位全走本文件 _addGameDays
      //   → EvolutionTimeUtils（读 TIME_HIERARCHY 权威；无公历/闰年/大小月）。
      //   options.maxDays 只作测试/回滚缝：不传=30 日（月）。
      const askedMaxDays = Number.isFinite(Number(options.maxDays)) ? Math.floor(Number(options.maxDays)) : TIME_HIERARCHY.DAY_PER_MONTH;
      const daysPerBatch = Math.max(1, Math.min(askedMaxDays, TIME_HIERARCHY.DAY_PER_MONTH));
      const batchCount = Math.ceil(effectiveDays / daysPerBatch);

      const importantNPCs = await NPCImportanceEvaluator.getImportantNPCs(gameId, saveId);
      if (importantNPCs.length === 0) {
        Logger.info('[EvolutionEngine] 无重要角色，跳过推演');
        // TD-YAOTEST（2026-08-20）：静默哑火必须可见——重要性筛除是演化断链高发点
        probe('演化-跳过', `无重要角色（重要性评估全灭）gameId=${gameId} saveId=${saveId}`);
        return [];
      }

      Logger.info(`[EvolutionEngine] 开始推演: ${effectiveDays}天 × ${importantNPCs.length}角色` + (batchCount > 1 ? `（${daysPerBatch}天/批 × ${batchCount}批）` : ''));
      if (batchCount > 1) {
        // 可观测：长跨度不再静默截断；批次=自然月（30 日）为单位
        probe('演化-分片', `天数=${effectiveDays} 每批=${daysPerBatch} 批数=${batchCount} 口径=自然月`);
      }

      const registry = require('./evolution/evolutionRuleRegistry');
      const EvolutionContextBuilder = require('./evolution/evolutionContextBuilder');
      const { Character } = require('../models');

      const newBeads = [];
      const rules = registry.getRules();
      let dayCounter = 0;

      for (let batch = 0; batch < batchCount; batch++) {
        const startOffset = batch * daysPerBatch;
        const daysThisBatch = Math.min(daysPerBatch, effectiveDays - startOffset);
        // ★必须以 toTime 为锚取这批的「末日」，不能从 fromTime 加天数：
        //   旧实现是 toTime 向回取 effectiveDays 天（toTime-(effectiveDays-1)..toTime）；
        //   GW-D3 的「跨日但 daysPassed<1」尤其只有 effectiveDays=1 且那一天就是 toTime。
        //   startOffset 为全日序（0..effectiveDays-1）里本批首日的序号 ⇒ 末日=toTime-(effectiveDays-1-末日序) 天。
        const batchTo = this._addGameDays(toTime, startOffset + daysThisBatch - effectiveDays);
        const eventsByDay = this._groupWorldEventsByDay(worldEvents, daysThisBatch, batchTo);
        if (batchCount > 1) {
          Logger.info(`[EvolutionEngine] 第 ${batch + 1}/${batchCount} 批: ${daysThisBatch}天（至 ${batchTo.year}-${batchTo.month}-${batchTo.day} ${batchTo.hour}辰）`);
        }

        for (let day = 0; day < daysThisBatch; day++) {
          // 与原实现同一含/不含口径：含本批末日、不含起算前一日；全段仍含 toTime 当日、不含起点当日
          const currentGameTime = this._addGameDays(batchTo, -(daysThisBatch - day - 1));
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
              dayIndex: dayCounter,
              actualDays: effectiveDays,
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
          dayCounter++;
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
