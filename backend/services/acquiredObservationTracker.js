/**
 * 后天观法选择追踪服务
 * Phase E · 选择追踪（后天观法凝练）
 *
 * 核心职责：
 *   1. 接收玩家选择 → 更新四维度偏移
 *   2. 滑动窗口 EMA 平滑 → 避免抖动
 *   3. 偏倚卦象合成 → 更新后天主导卦
 *   4. 阈值检测 → 产生变爻珠子
 *   5. 写回 UserSave.data.userCharacter.acquiredObservation
 */

const { UserSave } = require('../models');
const SaveStateService = require('./saveStateService');
const { ACQUIRED_CONFIG, getBiasForValue, getChoicePolarity } = require('../config/acquiredObservation');
const HexagramDeriver = require('./hexagramDeriver');
const chronicleService = require('./chronicleService');
const Logger = require('../utils/logger');

class AcquiredObservationTracker {

  /**
   * 追踪一次玩家选择，更新后天观法
   *
   * @param {Object} decision — 选择事件
   *   @param {String} decision.type — 维度类型（interventionDepth|emotionalExpression|timeOrientation|spaceOrientation）
   *   @param {String} decision.choice — 选择关键词（intervene|observe|express|restrain|...）
   *   @param {String} [decision.context] — 选择上下文描述
   *   @param {String} [decision.beadId] — 关联珠子ID
   *   @param {Object} [decision.spacetime] — { year, month, day, hour }
   *
   * @param {String} saveId — 存档ID
   *
   * @returns {Object} 追踪结果
   *   @returns {Object} updatedDimension — 更新后的维度状态
   *   @returns {String} newDominantHexagram — 新的后天主导卦
   *   @returns {String} shiftNarrative — 偏移叙事
   *   @returns {String|null} generatedBeadId — 产生的变爻珠子ID（无变化则为null）
   *   @returns {Boolean} isSignificantShift — 是否发生显著偏移
   */
  static async trackDecision(decision, saveId) {
    if (!decision || !decision.type || !decision.choice) {
      throw new Error('decision 必须包含 type 和 choice');
    }
    if (!saveId) {
      throw new Error('saveId 不能为空');
    }

    Logger.info(`[AcquiredTracker] 追踪选择: saveId=${saveId}, type=${decision.type}, choice=${decision.choice}`);

    // ── Step 1: 读取当前存档状态 ──
    const save = await UserSave.findById(saveId).lean();
    if (!save) {
      throw new Error(`存档不存在: ${saveId}`);
    }

    const userCharacter = save.data?.userCharacter || {};
    const acquired = userCharacter.acquiredObservation || this._defaultAcquired();

    // 确保 dimensions 结构完整
    if (!acquired.dimensions) {
      acquired.dimensions = this._defaultAcquired().dimensions;
    }
    for (const dim of ['interventionDepth', 'emotionalExpression', 'timeOrientation', 'spaceOrientation']) {
      if (!acquired.dimensions[dim]) {
        acquired.dimensions[dim] = { value: 0.5, bias: '', swingCount: 0 };
      }
    }

    // ── Step 2: 更新维度值（EMA 平滑）──
    const dimension = acquired.dimensions[decision.type];
    const previousValue = dimension.value;
    const polarity = getChoicePolarity(decision.choice);
    const delta = ACQUIRED_CONFIG.choiceDelta * polarity; // ±0.1

    // EMA: newValue = old * (1-α) + target * α
    // target = 0.5 + delta （以中道为基准偏移）
    const alpha = ACQUIRED_CONFIG.emaAlpha;
    const target = Math.max(0, Math.min(1, 0.5 + delta));
    const newValue = Math.max(0, Math.min(1, previousValue * (1 - alpha) + target * alpha));

    dimension.value = newValue;
    dimension.swingCount += 1;

    // ── Step 3: 重新计算偏倚卦象 ──
    dimension.bias = getBiasForValue(newValue, decision.type);

    const updatedDimension = {
      type: decision.type,
      value: newValue,
      bias: dimension.bias,
      swingCount: dimension.swingCount,
      previousValue
    };

    // ── Step 4: 合成后天主导卦 ──
    const previousDominant = acquired.dominantHexagram || '';
    const newDominant = this._synthesizeDominantHexagram(acquired.dimensions);
    acquired.dominantHexagram = newDominant;

    // ── Step 5: 记录轨迹（主导卦变化时）──
    if (previousDominant && previousDominant !== newDominant) {
      if (!acquired.trajectory) acquired.trajectory = [];
      acquired.trajectory.push({
        timestamp: new Date(),
        fromHexagram: previousDominant,
        toHexagram: newDominant,
        triggerDimension: decision.type,
        triggerBeadId: decision.beadId || '',
        triggerChoice: decision.choice,
        context: decision.context || ''
      });
    }

    // ── Step 6: 阈值检测 → 变爻珠子 ──
    let generatedBeadId = null;
    let isSignificantShift = false;

    if (previousDominant && previousDominant !== newDominant) {
      // 计算维度偏移量
      const shiftAmount = Math.abs(newValue - previousValue);
      isSignificantShift = shiftAmount >= ACQUIRED_CONFIG.shiftThreshold;

      if (isSignificantShift) {
        try {
          const bead = await chronicleService.record({
            gameId: save.gameId,
            saveId: saveId,
            ownerType: 'player',
            ownerId: save.userId || 'player',
            eventType: 'state_change',
            layer: 'hour',
            layerType: 'hour',
            summary: `后天观法偏移：从「${previousDominant}」向「${newDominant}」移动`,
            flesh: `触发维度：${decision.type}。选择：${decision.choice}。${decision.context || ''}`,
            metadata: {
              fromHexagram: previousDominant,
              toHexagram: newDominant,
              triggerDimension: decision.type,
              triggerChoice: decision.choice,
              context: decision.context || '',
              shiftAmount: shiftAmount.toFixed(3)
            },
            spacetime: decision.spacetime || save.data?.worldState?.gameTime || { year: 0, month: 0, day: 0, hour: 0 },
            userId: save.userId
          });
          generatedBeadId = bead.entryId;
          Logger.info(`[AcquiredTracker] 变爻珠子已生成: ${generatedBeadId}`);
        } catch (beadErr) {
          Logger.error('[AcquiredTracker] 变爻珠子写入失败:', beadErr.message);
          // 不阻塞主流程，珠子写入失败不影响 acquiredObservation 更新
        }
      }
    }

    // ── Step 7: 写回存档 ──
    // Phase 4：统一走 SaveStateService，避免直接 findByIdAndUpdate 绕过容器校验
    await SaveStateService.updateAcquiredObservation(saveId, () => acquired);

    Logger.info(`[AcquiredTracker] 写回存档完成: dominant=${newDominant}, shift=${isSignificantShift}`);

    // ── Step 8: 组装响应 ──
    const shiftNarrative = this._generateShiftNarrative(previousDominant, newDominant, decision.type, decision.choice);

    return {
      updatedDimension,
      newDominantHexagram: newDominant,
      previousDominantHexagram: previousDominant,
      shiftNarrative,
      generatedBeadId,
      isSignificantShift,
      trajectoryLength: acquired.trajectory ? acquired.trajectory.length : 0
    };
  }

  /**
   * 获取当前后天观法状态（只读）
   * @param {String} saveId
   * @returns {Object|null}
   */
  static async getCurrentState(saveId) {
    const save = await UserSave.findById(saveId).lean();
    if (!save) return null;
    return save.data?.userCharacter?.acquiredObservation || this._defaultAcquired();
  }

  // ═══════════════════════════════════════════
  // 私有方法
  // ═══════════════════════════════════════════

  /**
   * 默认后天观法结构
   */
  static _defaultAcquired() {
    return {
      dimensions: {
        interventionDepth:  { value: 0.5, bias: '', swingCount: 0 },
        emotionalExpression: { value: 0.5, bias: '', swingCount: 0 },
        timeOrientation:     { value: 0.5, bias: '', swingCount: 0 },
        spaceOrientation:    { value: 0.5, bias: '', swingCount: 0 }
      },
      dominantHexagram: '',
      trajectory: []
    };
  }

  /**
   * 四维度偏倚合成后天主导卦
   * 取出现次数最多的偏倚作为上卦，次多作为下卦
   */
  static _synthesizeDominantHexagram(dimensions) {
    const biases = [];
    for (const dim of ['interventionDepth', 'emotionalExpression', 'timeOrientation', 'spaceOrientation']) {
      const b = dimensions[dim]?.bias;
      if (b) biases.push(b);
    }

    if (biases.length === 0) {
      return '';
    }

    // 统计频次
    const counts = {};
    for (const b of biases) {
      counts[b] = (counts[b] || 0) + 1;
    }

    // 按频次降序
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);

    const upper = sorted[0]?.[0];
    const lower = sorted[1]?.[0] || upper; // 若只有一个，上下同卦

    const dominant = HexagramDeriver.lookupHexagram(upper, lower);
    return dominant?.name || '';
  }

  /**
   * 生成偏移叙事
   */
  static _generateShiftNarrative(from, to, dimType, choice) {
    if (!from || !to || from === to) {
      return '观法稳定，未见显著偏移。';
    }

    const dimNames = {
      interventionDepth: '介入深度',
      emotionalExpression: '情感表达',
      timeOrientation: '时间取向',
      spaceOrientation: '空间取向'
    };

    const choiceDesc = {
      intervene: '选择介入而非旁观',
      observe: '选择旁观而非介入',
      express: '选择表达而非克制',
      restrain: '选择克制而非表达',
      prospect: '选择前瞻而非回溯',
      retrospect: '选择回溯而非前瞻',
      expand: '选择扩张而非收缩',
      contract: '选择收缩而非扩张'
    };

    const dimName = dimNames[dimType] || dimType;
    const choiceText = choiceDesc[choice] || `选择「${choice}」`;

    return `在「${dimName}」维度上，${choiceText}。你的后天观法从「${from}」向「${to}」偏移。`;
  }
}

module.exports = AcquiredObservationTracker;
