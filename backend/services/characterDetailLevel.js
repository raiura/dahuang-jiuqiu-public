/**
 * ★半退役（2026-11-13 雷定音）：本文件只服务 /hexagram/detail-levels 元数据；
 *   强制导演/感知链固定 full，acquired.detailLevel 无生产消费者。
 *   不再按“后天默认设置”回接；后续若要启用，只作为作者显式控制。
 *   见 P5-20261113-P1 §六 / CLOSE-20261113-DETAIL-LEVEL。
 */
const Logger = require('../utils/logger');

const DETAIL_LEVELS = {
  full: {
    name: '完全展开',
    description: '包含六爻完整物理描述、时空事件、心相显影',
    includes: [
      'hexagramText.translation',
      'sixYao[*].physicalDetail',
      'sixYao[*].spatialEvent',
      'sixYao[*].systemXin',
      'sixYao[*].systemXing',
      'objectAnchors.nearBody',
      'objectAnchors.farObject',
      'observationProtocol'
    ],
    estimatedTokens: 600
  },

  medium: {
    name: '适度压缩',
    description: '六爻核心形相 + 心相锚点 + 观法参数',
    includes: [
      'hexagramText.qiAnchor',
      'sixYao[*].physicalDetail',
      'observationProtocol.language',
      'observationProtocol.senses'
    ],
    estimatedTokens: 300
  },

  minimal: {
    name: '极简',
    description: '本命卦 + 当前爻位 + 形变摘要',
    includes: [
      'hexagram.name + symbol',
      'currentYao.physicalDetail',
      'acquired.yaoOffsets summary',
      'observationProtocol.heatLeak'
    ],
    estimatedTokens: 150
  }
};

class CharacterDetailLevel {

  static getLevels() {
    return DETAIL_LEVELS;
  }

  static getLevel(levelType) {
    return DETAIL_LEVELS[levelType] || DETAIL_LEVELS.full;
  }

  static selectByBudget(availableTokens) {
    if (availableTokens >= 600) return 'full';
    if (availableTokens >= 300) return 'medium';
    return 'minimal';
  }

  static estimateTokens(levelType) {
    const level = DETAIL_LEVELS[levelType];
    return level ? level.estimatedTokens : 600;
  }

  static getLevelName(levelType) {
    const level = DETAIL_LEVELS[levelType];
    return level ? level.name : '完全展开';
  }

  static getLevelDescription(levelType) {
    const level = DETAIL_LEVELS[levelType];
    return level ? level.description : '';
  }

  static generateDescription(character, levelType) {
    const level = DETAIL_LEVELS[levelType] || DETAIL_LEVELS.full;
    const c = character?.congenital;
    if (!c?.hexagram?.name) return '';

    const parts = [];

    parts.push(`${character.name || '角色'}，${c.hexagram.symbol || ''} ${c.hexagram.name}。`);

    if (level.includes.includes('hexagramText.translation') && c.hexagramText?.translation) {
      parts.push(c.hexagramText.translation);
    }

    if (level.includes.some(inc => inc.includes('sixYao'))) {
      const yaoLines = [];
      for (const yao of (c.sixYao || [])) {
        if (!yao.position) continue;

        if (levelType === 'full') {
          yaoLines.push(`${yao.position}(${yao.bodyCoordinate || ''})：${yao.physicalDetail || ''}`);
        } else if (levelType === 'medium') {
          const short = (yao.physicalDetail || '').substring(0, 40);
          yaoLines.push(`${yao.position}：${short}${yao.physicalDetail && yao.physicalDetail.length > 40 ? '...' : ''}`);
        } else {
          yaoLines.push(`${yao.position}：${(yao.physicalDetail || '').substring(0, 20)}...`);
        }
      }
      if (yaoLines.length > 0) {
        parts.push(yaoLines.join('；'));
      }
    }

    if (levelType === 'full' && c.objectAnchors) {
      const oa = c.objectAnchors;
      const anchorParts = [];
      if (oa.nearBody) anchorParts.push(`身：${oa.nearBody}`);
      if (oa.farObject) anchorParts.push(`物：${oa.farObject}`);
      if (anchorParts.length > 0) {
        parts.push(anchorParts.join('；'));
      }
    }

    const description = parts.join('\n');
    const tokens = Math.ceil(description.length / 2);

    Logger.info(`[CharacterDetailLevel] 生成${level.name}描述, tokens: ${tokens}`);

    return {
      type: levelType,
      description,
      tokens
    };
  }

  static getAvailableLevels() {
    return Object.keys(DETAIL_LEVELS).map(key => ({
      type: key,
      name: DETAIL_LEVELS[key].name,
      description: DETAIL_LEVELS[key].description,
      estimatedTokens: DETAIL_LEVELS[key].estimatedTokens
    }));
  }
}

module.exports = CharacterDetailLevel;