/**
 * rule-threadDriven.js — 悬钩驱动行为规则插件
 *
 * 承载原 EvolutionEngine._checkThreadDriven 的全部逻辑，并修复 Bug 2：
 * 原日志引用未定义变量，现统一使用 hookType。
 */

const Logger = require('../../../utils/logger');

class ThreadDrivenRule {
  static get meta() {
    return {
      ruleId: 'threadDriven',
      name: '悬钩驱动行为',
      version: '1.0.0',
      description: '根据 ChronicleV2 中的 hooks 驱动 NPC 行为倾向',
      author: 'system',
      priority: 200,
      enabled: true,
      eventTypes: ['day_tick']
    };
  }

  static async isEligible(ctx) {
    return true;
  }

  static async execute(ctx) {
    try {
      const recentEntries = ctx.recentHooks || [];
      if (!recentEntries || recentEntries.length === 0) return null;

      const topEntry = recentEntries[0];
      const topHook = Array.isArray(topEntry.hooks) ? topEntry.hooks[0] : null;
      if (!topHook) return null;

      const npcName = ctx.npc?.name || ctx.npcId;
      const hookType = typeof topHook === 'string'
      ? topHook
      : (topHook.type || topHook.hookId || 'unknown');

      const cfg = ThreadDrivenRule.config || {};
      const hookActions = cfg.hookActions || {};
      const actionCfg = hookActions[hookType] || hookActions.default;
      if (!actionCfg) return null;

      if (Math.random() >= (actionCfg.probability ?? 0)) return null;

      const context = topEntry.summary?.substring(0, 10) || '未决之事';
      const summaryTemplate = actionCfg.summary || '{name}因{context}而心神不宁';
      const actionSummary = summaryTemplate
        .replace(/{name}/g, npcName)
        .replace(/{context}/g, context);

      const outputs = cfg.outputs || { eventType: 'state_change', narrativeDensity: 'flesh' };
      const bead = await ctx.helpers.recordBead({
        gameId: ctx.gameId,
        saveId: ctx.saveId,
        layer: 1,
        layerType: 'hour',
        spacetime: {
          year: ctx.gameTime.year,
          month: ctx.gameTime.month,
          day: ctx.gameTime.day,
          hour: ctx.gameTime.hour || 0
        },
        ownerType: 'character',
        ownerId: ctx.npcId,
        eventType: outputs.eventType || 'state_change',
        narrativeDensity: outputs.narrativeDensity || 'flesh',
        summary: actionSummary,
        // SPRINT-32-P0：观外标记（潜龙之态——玩家入场时由坍缩层读取解压）
        metadata: { offstage: true, source: 'EvolutionEngine' },
        userId: null
      });

      if (bead) {
        Logger.info(`[ThreadDrivenRule] 悬钩驱动: ${npcName} → ${hookType}`);
      }
      return bead;
    } catch (e) {
      Logger.warn('[ThreadDrivenRule] 悬钩驱动检测失败:', e.message);
      return null;
    }
  }
}

// 默认空配置；EvolutionRuleRegistry 加载时会从 threadDriven.json 覆盖
ThreadDrivenRule.config = {};

module.exports = ThreadDrivenRule;
