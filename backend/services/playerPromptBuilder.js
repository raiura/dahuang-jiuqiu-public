/**
 * PlayerPromptBuilder — 玩家角色 Prompt 注入 · 专用接口（2026-08-03 雷定音）
 *
 * 定音：玩家八字/观法协议/命星注入与 NPC **统一标准**；
 * 但玩家注入必须有**专用接口**——后续对玩家的特殊处理（区别于 NPC 的
 * 定制渲染、专属字段、专属段落）一律挂在本模块，不再散落到各路径。
 *
 * 当前出口：
 *   buildPlayerWorldSections({ userCharacter, gameTime }) → { baziLines, observationCard }
 *
 * @module services/playerPromptBuilder
 */

'use strict';

const baziEngine = require('./baziEngine');
const { withDerivedObservationProtocol } = require('../utils/observationProtocolFallback');

class PlayerPromptBuilder {

  /**
   * 玩家世界层段落集合（专用接口——后续玩家特殊处理的挂载点）
   *
   * @param {Object} params
   * @param {Object} params.userCharacter - 玩家角色（集合文档或存档副本 plain object）
   * @param {Object} params.gameTime - 当前游戏时间（算大运/流年）
   * @returns {Object}
   *   - baziLines: 玩家八字行（与 NPC 同一标准——baziEngine.buildPromptLines，
   *     段名「【先天八字·玩家】」以区别于 NPC 段；无命盘时为 []）
   *   - needsObservationCard: 是否应渲染观法约束卡（玩家有 observationProtocol 时 true；
   *     卡片本体由 DialoguePromptBuilder.buildObservationPromptCard 与 NPC 同函数渲染）
   */
  static buildPlayerWorldSections({ userCharacter, gameTime }) {
    // ★D5b 甲（2026-11-12）：玩家 prompt 分支补读时兜底（缺 op 且已有本命卦时派生；不写库）
    const uc = withDerivedObservationProtocol(userCharacter || {});
    return {
      baziLines: baziEngine.buildPromptLines(uc.mingPan, gameTime, { header: '【先天八字·玩家】' }),
      needsObservationCard: !!(uc.observationProtocol?.language?.sentencePattern || uc.observationProtocol?.senses?.length)
    };
  }
}

module.exports = PlayerPromptBuilder;
