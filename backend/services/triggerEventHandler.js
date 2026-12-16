/**
 * TriggerEventHandler — 触发结果 → 日程回写调度器
 *
 * 职责：调用 TriggerEngine 判定，并把命中结果翻译为日程回写动作。
 *       所有写操作失败时记录日志但不阻塞主流程。
 *
 * ═══════════════════════════════════════════════════════════════════════════════════
 * ★★封存（2026-11-14·AUDIT-LEGACY B-3·雷定音"走甲方案·这个估计是早期 V1 的时候的遗留"）
 *
 *   定位：**早期 V1（数值关系体系）的遗留**。本模块生产调用方 = **0**，
 *        且即便接线也**永远不会触发**——四条实测证据（INV-20261114-LEGACY §三）：
 *     ① `responseParser.js:272-275` 明写「**始终返回** `{favorDelta:0, trustDelta:0}`」
 *        ⇒ 数值增量被**去数值化宪章 §2.3**（`decisionJudge.js:24`「不许喂数值」）关闭；
 *     ② `trust` 全生产链**只有初始化 50**（`saveStateService.js:1421/1488`），无任何写入点 ⇒ 恒 50；
 *     ③ 内置规则是 `trust` 阈值 `[30, 60, 90]`、`direction:'up'` ⇒ 从 50 起永不跨越；
 *     ④ `TriggerEngine.registerRule` 全仓唯一调用点就在本文件 `handle()` 内 ⇒ 无人调则规则集恒空。
 *
 *   ⇒ **禁止接线**（除非先恢复数值体系并重新定音）。仓促接回 = 收益 0、风险非 0：
 *     一旦将来有人给 `trust` 开写入口，它会**突然开始自动改 NPC 日程**，而无人预期。
 *
 *   同类"活的"替代通路（关系 → 日程/标记，均走 flags 语义·不读数值）：
 *     · `POST /api/characters/:id/schedule/writeback/relationship`（`routes/characterSchedules.js:226`）
 *     · `services/evolution/rules/rule-spatialAffinity.js`（只读 `relationshipFlags`）
 *     · `services/messageBeadService.js:635`（写 `relationshipFlags.传音信物`）
 *   回执：`docs/世录/施工令/CLOSE-20261114-B1B3_切档与触发链_回执.md`
 * ═══════════════════════════════════════════════════════════════════════════════════
 */

const Logger = require('../utils/logger');
const TriggerEngine = require('./triggerEngine');
const ScheduleWritebackService = require('./scheduleWritebackService');
const SaveStateService = require('./saveStateService');
const RELATIONSHIP_FLAG_SUMMARIES = require('../config/relationship-flag-summaries.json');

// 保留内部别名以兼容既有引用：config 文件为单一事实来源
const FLAG_NARRATIVES = RELATIONSHIP_FLAG_SUMMARIES;


class TriggerEventHandler {
  /**
   * 统一入口
   */
  static async handle({ gameId, saveId, characterId, context }) {
    try {
      if (!characterId) return;

      // 兜底注册默认规则
      TriggerEngine.ensureRulesForCharacter(characterId);

      // 补充信任阈值规则（默认规则集未包含）
      const hasTrustRule = TriggerEngine.rules.some(
        r => r.characterId === characterId && r.type === 'THRESHOLD_CROSS' && r.stat === 'trust'
      );
      if (!hasTrustRule) {
        TriggerEngine.registerRule(characterId, {
          type: 'THRESHOLD_CROSS',
          stat: 'trust',
          thresholds: [30, 60, 90],
          direction: 'up',
          cooldown: 5
        });
      }

      const result = TriggerEngine.check({ ...context, characterId });
      if (!result.shouldFire) return;

      const meta = { gameId, saveId, characterId };
      const { rule, triggerData } = result;

      switch (rule.type) {
        case 'THRESHOLD_CROSS':
          await this._handleThresholdCross(rule, triggerData, meta);
          break;
        case 'DIALOGUE_PATTERN':
          await this._handleDialoguePattern(rule, triggerData, meta);
          break;
        case 'MEMORY_FLAG':
          await this._handleMemoryFlag(rule, triggerData, meta);
          break;
        case 'COMPOUND_CONDITION':
          await this._handleCompound(rule, triggerData, meta);
          break;
        case 'FLAG_ACCUMULATION':
          await this._handleFlagAccumulation(rule, triggerData, meta);
          break;
        default:
          Logger.debug(`[TriggerEventHandler] 未处理的规则类型: ${rule.type}`);
      }
    } catch (error) {
      Logger.warn('[TriggerEventHandler] 触发事件回写失败（非阻塞）:', error.message);
    }
  }

  /**
   * 好感/信任阈值突破 → relationshipModifiers
   */
  static async _handleThresholdCross(rule, triggerData, { gameId, saveId, characterId }) {
    const stat = rule.stat || 'affinity';
    const modifierType = stat === 'trust' ? 'trust' : 'favor';
    const threshold = triggerData.threshold || 0;

    const template = await this._buildModifierTemplate(modifierType, threshold, gameId, saveId, characterId);
    await ScheduleWritebackService.setRelationshipModifier({
      gameId, saveId, characterId, modifierType, threshold, modifier: template
    });
  }

  /**
   * 对话模式命中 → relationshipModifiers + relationshipFlags
   */
  static async _handleDialoguePattern(rule, triggerData, { gameId, saveId, characterId }) {
    const pattern = rule.pattern || triggerData.pattern || 'unknown';
    const modifierType = pattern;

    const template = await this._buildModifierTemplate(modifierType, 1, gameId, saveId, characterId);
    await ScheduleWritebackService.setRelationshipModifier({
      gameId, saveId, characterId, modifierType, threshold: 1, modifier: template
    });

    // 写入存档级 relationshipFlags
    try {
      const state = await SaveStateService.getCharacterState(saveId, characterId) || {};
      const relationshipFlags = state.relationshipFlags || {};
      relationshipFlags[pattern] = 1;
      await SaveStateService.setCharacterState(saveId, characterId, { relationshipFlags });
    } catch (flagErr) {
      Logger.warn('[TriggerEventHandler] relationshipFlags 写入失败（非阻塞）:', flagErr.message);
    }
  }

  /**
   * 记忆标记命中 → relationshipModifiers
   */
  static async _handleMemoryFlag(rule, triggerData, { gameId, saveId, characterId }) {
    const modifierType = 'emotion';
    const template = await this._buildModifierTemplate(modifierType, 1, gameId, saveId, characterId);
    await ScheduleWritebackService.setRelationshipModifier({
      gameId, saveId, characterId, modifierType, threshold: 1, modifier: template
    });
  }

  /**
   * 复合条件命中 → 简单 relationshipModifier
   */
  static async _handleCompound(rule, triggerData, { gameId, saveId, characterId }) {
    const modifierType = 'compound';
    const template = await this._buildModifierTemplate(modifierType, 1, gameId, saveId, characterId);
    await ScheduleWritebackService.setRelationshipModifier({
      gameId, saveId, characterId, modifierType, threshold: 1, modifier: template
    });
  }

  /**
   * 事件累积 → 设置 relationshipFlags
   */
  static async _handleFlagAccumulation(rule, triggerData, { gameId, saveId, characterId }) {
    const flagName = rule.action?.replace('setFlag:', '') || '交心';
    const narrative = FLAG_NARRATIVES[flagName];

    try {
      const state = await SaveStateService.getCharacterState(saveId, characterId) || {};
      const relationshipFlags = state.relationshipFlags || {};
      relationshipFlags[flagName] = 1;
      await SaveStateService.setCharacterState(saveId, characterId, { relationshipFlags });

      Logger.info(`[TriggerEventHandler] 标记累积触发: ${characterId} → ${flagName}`);
    } catch (err) {
      Logger.warn('[TriggerEventHandler] 标记写入失败（非阻塞）:', err.message);
    }

    if (narrative) {
      try {
        const template = {
          activity: narrative.label,
          interactable: true,
          dialogueContext: narrative.promptHint
        };
        const modifier = {};
        for (let h = 0; h < 12; h++) {
          modifier[String(h)] = { ...template };
        }
        await ScheduleWritebackService.setRelationshipModifier({
          gameId, saveId, characterId,
          modifierType: flagName,
          threshold: 1,
          modifier
        });
      } catch (err) {
        Logger.warn('[TriggerEventHandler] 标记→日程回写失败（非阻塞）:', err.message);
      }
    }
  }

  /**
   * 构造保守的 relationshipModifier 模板
   * - location 使用 NPC 当前位置（从存档读取），避免 player_location 占位符
   * - 主要影响 dialogueContext / interactable
   */
  static async _buildModifierTemplate(modifierType, threshold, gameId, saveId, characterId) {
    let currentLocation = '';
    try {
      const state = await SaveStateService.getCharacterState(saveId, characterId);
      currentLocation = state?.currentLocation || '';
    } catch (e) {
      // 忽略读取失败，使用空位置
    }

    const thresholdTemplates = {
      favor: {
        30: { activity: '缓和', interactable: true, dialogueContext: '态度缓和，愿意多聊几句' },
        60: { activity: '靠近', interactable: true, dialogueContext: '对你产生好感，常在你附近出现' },
        90: { activity: '守候', interactable: true, dialogueContext: '对你倾心，追随守护' }
      },
      trust: {
        30: { activity: '倾诉', interactable: true, dialogueContext: '愿意向你倾诉一些心事' },
        60: { activity: '委托', interactable: true, dialogueContext: '信任你，愿意交付一些秘密' },
        90: { activity: '托付', interactable: true, dialogueContext: '完全信任你，视你为最重要的人' }
      }
    };

    const patternTemplates = {
      confession: { activity: '回应告白', interactable: true, dialogueContext: '被告白后心绪难平，对你格外在意' },
      comfort: { activity: '接受安慰', interactable: true, dialogueContext: '被你安慰后情绪平复，更愿意靠近你' },
      conflict: { activity: '对峙/回避', interactable: true, dialogueContext: '冲突后关系紧张，言行带刺' },
      vulnerable: { activity: '倾诉脆弱', interactable: true, dialogueContext: '向你倾诉秘密后，信任与依赖加深' },
      trust: { activity: '信任互动', interactable: true, dialogueContext: '信任你，愿意与你分享重要之事' },
      emotion: { activity: '情绪涌动', interactable: true, dialogueContext: '经历情绪冲击后行为发生变化' },
      compound: { activity: '复合影响', interactable: true, dialogueContext: '多种条件交织，态度微妙变化' }
    };

    let base = null;
    const isThresholdType = modifierType === 'favor' || modifierType === 'trust';
    const tierMap = isThresholdType ? thresholdTemplates[modifierType] : null;
    if (tierMap && tierMap[threshold]) {
      base = { ...tierMap[threshold] };
    } else {
      base = { ...(patternTemplates[modifierType] || patternTemplates.compound) };
    }

    base.location = currentLocation;

    // 为 0-11 时辰生成同样的覆盖（保证任意时辰查询都能命中）
    const modifier = {};
    for (let h = 0; h < 12; h++) {
      modifier[String(h)] = { ...base };
    }
    return modifier;
  }
}

module.exports = TriggerEventHandler;
