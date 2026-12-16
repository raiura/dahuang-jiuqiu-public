/**
 * 观法凝练书服务
 * Phase F · 凝练书
 *
 * 核心职责：
 *   1. 读取玩家先天观法 + 后天观法轨迹
 *   2. 查询玩家珠子历史
 *   3. 生成关键时刻、NPC 印象、统计数据
 *   4. 组装叙事化凝练书
 */

const { UserSave } = require('../models');
const { Character } = require('../models');
const chronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
const HexagramDeriver = require('./hexagramDeriver');
const nayiaEngine = require('./nayiaEngine');
const { getEffectiveHexagram } = require('./dialoguePromptBuilder');
const {
  generateCongenitalNarrative,
  generateShiftNarrative,
  generateMomentSummary,
  generateNPCImpression
} = require('../config/condensationTemplates');
const Logger = require('../utils/logger');

class ObservationCondensationService {

  /**
   * 生成观法凝练书
   *
   * @param {String} saveId — 存档ID
   * @param {Object} [options] — 选项
   *   @param {Number} [options.beadLimit=1000] — 珠子查询上限
   *   @param {Number} [options.npcLimit=20] — NPC 印象上限
   * @returns {Object} 凝练书
   */
  static async generate(saveId, options = {}) {
    const { beadLimit = 1000, npcLimit = 20 } = options;

    Logger.info(`[CondensationService] 生成凝练书: saveId=${saveId}`);

    // ── Step 1: 读取玩家角色 ──
    const save = await UserSave.findById(saveId).lean();
    if (!save) {
      throw new Error(`存档不存在: ${saveId}`);
    }

    const userCharacter = save.data?.userCharacter || {};
    const congenital = userCharacter.congenital || {};
    const acquired = userCharacter.acquiredObservation || this._defaultAcquired();

    // ── Step 2: 查询玩家珠子历史 ──
    let playerBeads = [];
    let shiftBeads = [];
    let decisionBeads = [];

    try {
      playerBeads = await chronicleQueryEngineV2.queryByOwner({
        gameId: save.gameId,
        saveId,
        ownerType: 'player',
        ownerId: save.userId || 'player',
        limit: beadLimit
      });

      shiftBeads = playerBeads.filter(b => b.eventType === 'state_change');
      decisionBeads = playerBeads.filter(b => b.metadata?.triggerChoice);
    } catch (err) {
      Logger.warn('[CondensationService] 查询玩家珠子失败:', err.message);
      // 降级：空数据继续
    }

    // ── Step 3: 生成关键时刻 ──
    const keyMoments = shiftBeads.slice(0, 20).map(bead => ({
      beadId: bead.entryId || bead._id,
      summary: generateMomentSummary(
        bead.metadata?.triggerDimension || 'unknown',
        bead.metadata?.fromHexagram || '',
        bead.metadata?.toHexagram || '',
        bead.metadata?.context || ''
      ),
      dimensionShift: `${bead.metadata?.triggerDimension || 'unknown'}: ${bead.metadata?.fromHexagram || '?'} → ${bead.metadata?.toHexagram || '?'}`,
      spacetime: this._formatSpacetime(bead.spacetime)
    }));

    // ── Step 4: 生成 NPC 印象 ──
    let npcImpressions = [];
    try {
      // 从珠子中反推与玩家有过交互的 NPC
      const npcIds = [...new Set(
        playerBeads
          .filter(b => b.metadata?.npcId)
          .map(b => b.metadata.npcId)
      )].slice(0, npcLimit);

      // 如果没有珠子中有 npcId，尝试从存档的 favorability 中推断
      if (npcIds.length === 0 && userCharacter.favorability) {
        npcIds.push(...Object.keys(userCharacter.favorability).slice(0, npcLimit));
      }

      npcImpressions = await Promise.all(
        npcIds.map(async npcId => {
          try {
            const npc = await Character.findById(npcId).lean();
            if (!npc) return null;

            const npcHexagram = getEffectiveHexagram(npc) || '坎为水';
            const playerHexagram = acquired.dominantHexagram || congenital.hexagram?.name || '乾为天';

            // 玩家后天卦 × NPC 先天卦 = 缘相
            const relation = nayiaEngine.getRelationBetweenHexagrams(playerHexagram, npcHexagram);

            return {
              npcId,
              npcName: npc.name || '未知',
              npcHexagram,
              playerHexagram,
              relation: relation?.summary || '',
              compositeDescription: this._generateCompositeDescription(playerHexagram, npcHexagram, npc.name),
              narrative: generateNPCImpression(playerHexagram, npcHexagram, npc.name || '未知')
            };
          } catch (npcErr) {
            Logger.warn(`[CondensationService] NPC 查询失败: ${npcId}`, npcErr.message);
            return null;
          }
        })
      );

      npcImpressions = npcImpressions.filter(Boolean);
    } catch (err) {
      Logger.warn('[CondensationService] 生成 NPC 印象失败:', err.message);
    }

    // ── Step 5: 组装凝练书 ──
    const startHexagram = acquired.trajectory?.[0]?.fromHexagram || congenital.hexagram?.name || '';
    const endHexagram = acquired.dominantHexagram || congenital.hexagram?.name || '';

    const condensation = {
      congenitalObservation: {
        name: congenital.hexagram?.name || '',
        symbol: congenital.hexagram?.symbol || '',
        narrative: generateCongenitalNarrative(congenital.hexagram?.name || '乾为天')
      },
      acquiredEvolution: {
        startHexagram,
        endHexagram,
        shiftNarrative: generateShiftNarrative(startHexagram, endHexagram),
        dimensionTrajectory: this._extractTrajectory(acquired),
        totalShifts: acquired.trajectory ? acquired.trajectory.length : 0
      },
      currentDimensions: acquired.dimensions || {},
      keyMoments,
      npcImpressions,
      statistics: {
        totalBeads: playerBeads.length,
        totalDecisions: decisionBeads.length,
        totalShifts: shiftBeads.length,
        playTime: this._estimatePlayTime(save.stats?.playTime || 0),
        trajectoryLength: acquired.trajectory ? acquired.trajectory.length : 0
      },
      _meta: {
        generatedAt: new Date().toISOString(),
        saveId,
        gameId: save.gameId,
        version: '1.0'
      }
    };

    Logger.info(`[CondensationService] 凝练书生成完成: ${keyMoments.length} 关键时刻, ${npcImpressions.length} NPC 印象`);

    return condensation;
  }

  // ═══════════════════════════════════════════
  // 私有方法
  // ═══════════════════════════════════════════

  static _defaultAcquired() {
    return {
      dimensions: {
        interventionDepth:  { value: 0.5, bias: '', swingCount: 0 },
        emotionalExpression: { value: 0.5, bias: '', swingCount: 0 },
        timeOrientation:    { value: 0.5, bias: '', swingCount: 0 },
        spaceOrientation:   { value: 0.5, bias: '', swingCount: 0 }
      },
      dominantHexagram: '',
      trajectory: []
    };
  }

  static _formatSpacetime(st) {
    if (!st) return '未知时空';
    const parts = [];
    if (st.year !== undefined) parts.push(`${st.year}年`);
    if (st.month !== undefined) parts.push(`${st.month}月`);
    if (st.day !== undefined) parts.push(`${st.day}日`);
    if (st.hour !== undefined) parts.push(`${st.hour}时`);
    return parts.length > 0 ? parts.join('') : '未知时空';
  }

  static _extractTrajectory(acquired) {
    const result = {};
    for (const dim of ['interventionDepth', 'emotionalExpression', 'timeOrientation', 'spaceOrientation']) {
      result[dim] = [];
    }

    if (!acquired.trajectory || acquired.trajectory.length === 0) {
      return result;
    }

    // 从轨迹中反推各维度变化
    for (const t of acquired.trajectory) {
      const dim = t.triggerDimension;
      if (result[dim]) {
        result[dim].push({
          from: t.fromHexagram,
          to: t.toHexagram,
          timestamp: t.timestamp,
          context: t.context || ''
        });
      }
    }

    return result;
  }

  static _generateCompositeDescription(playerHex, npcHex, npcName) {
    const relation = nayiaEngine.getRelationBetweenHexagrams(playerHex, npcHex);
    if (!relation) return '';
    return `你（${playerHex}）视${npcName}（${npcHex}）为${relation.playerAsSelf || '?'}；${npcName}视你为${relation.npcAsOther || '?'}`;
  }

  static _estimatePlayTime(seconds) {
    if (!seconds || seconds <= 0) return '未知';
    const hours = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    if (hours > 0) return `${hours}小时${mins}分`;
    return `${mins}分`;
  }
}

module.exports = ObservationCondensationService;
