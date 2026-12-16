const Logger = require('../utils/logger');

/**
 * CoreMomentDetector 高光时刻判定器
 * 自动检测对话/事件中的高光时刻（情感冲击、关系转折、关键决策等）
 *
 * 判定规则：
 * 1. 关键对话特征关键词（告白、决裂、誓言、真相揭示等）
 * 2. impactScore >= 0.8
 * 3. 角色弧线重大变化
 */
class CoreMomentDetector {
  constructor() {
    // 关键对话特征关键词（中文关键词）
    this.keyPhrases = {
      // 告白相关
      confession: ['我喜欢你', '我爱你', '和我在一起', '做我的人', '对你一见钟情', '我心悦你', '我中意你'],

      // 决裂相关
      breakup: ['恩断义绝', '从此一刀两断', '我们完了', '分手吧', '别再找我', '再也不见', '滚'],

      // 誓言相关
      oath: ['我发誓', '我保证', '绝不反悔', '一言为定', '天地为证', '我以性命担保'],

      // 真相揭示
      reveal: ['其实我', '真相是', '我告诉你一个秘密', '其实', '你不知道的是', '实话告诉你'],

      // 重大决策
      decision: ['我决定', '我选择', '从此以后', '离开这里', '跟你走', '留在你身边'],

      // 生死相关
      lifeDeath: ['我会死', '杀了你', '同归于尽', '为你而死', '以命相搏', '最后一面']
    };

    // 情感词汇（正面/负面强烈情感）
    this.emotionalWords = {
      positive: ['爱', '喜欢', '开心', '高兴', '幸福', '感动', '快乐', '激动', '狂喜'],
      negative: ['恨', '痛苦', '悲伤', '难过', '绝望', '愤怒', '生气', '心碎', '崩溃']
    };
  }

  /**
   * 检测是否为高光时刻
   */
  detect(summary, flesh, eventType) {
    let impactScore = 0;
    let dimensions = {
      emotion: 0,
      relationship: 0,
      physical: 0,
      faction: 0,
      item: 0
    };

    const fullText = (flesh || '') + '\n' + (summary || '');

    // 1. 检测关键对话特征
    for (const [type, phrases] of Object.entries(this.keyPhrases)) {
      for (const phrase of phrases) {
        if (fullText.includes(phrase)) {
          impactScore += 0.15;
          if (type === 'confession' || type === 'breakup') {
            dimensions.relationship += 0.3;
          }
          if (type === 'oath' || type === 'reveal') {
            dimensions.emotion += 0.2;
          }
          if (type === 'lifeDeath') {
            dimensions.physical += 0.4;
          }
          Logger.debug(`[CoreMomentDetector] 检测到关键词: ${phrase}`);
        }
      }
    }

    // 2. 检测强烈情感词
    for (const [type, words] of Object.entries(this.emotionalWords)) {
      for (const word of words) {
        if (fullText.includes(word)) {
          impactScore += 0.08;
          dimensions.emotion += 0.1;
        }
      }
    }

    // 3. 事件类型权重
    if (eventType === 'relationship') {
      dimensions.relationship += 0.2;
      impactScore += 0.1;
    }
    if (eventType === 'combat') {
      dimensions.physical += 0.2;
      impactScore += 0.1;
    }

    // 4. 归一化 impactScore (最大值 1.0)
    impactScore = Math.min(1.0, impactScore);

    // 归一化 dimensions
    for (const key of Object.keys(dimensions)) {
      dimensions[key] = Math.min(1.0, dimensions[key]);
    }

    // 判定是否为高光时刻
    const isCoreMoment = impactScore >= 0.8;

    if (isCoreMoment) {
      Logger.info(`[CoreMomentDetector] 检测到高光时刻！impactScore: ${impactScore}`);
    }

    return {
      impactScore,
      isCoreMoment,
      isManual: false,
      dimensions
    };
  }
}

module.exports = new CoreMomentDetector();
