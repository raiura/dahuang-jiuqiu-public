/**
 * qiTideSensor.js — 灵气潮汐检测器 (QiTideSensor)
 *
 * 职责：监测场景灵气浓度变化，基于天象查表计算目标浓度，
 *       应用阻尼平滑后检测阈值跨越、剧烈变化、极端值、趋势四种触发条件。
 *
 * 设计原则：
 *   - 纯查表，零外部依赖
 *   - 纯函数计算，确定性输出
 *   - 单次检测 < 1ms
 *   - changeHistory 只保留最近24辰
 *
 * @version 1.0.0
 * @module services/qiTideSensor
 */

'use strict';

const Logger = require('../utils/logger');
const celestialEngine = require('./celestialEngine');

const LOG_PREFIX = '[QiTideSensor]';

class QiTideSensor {
  // ═══════════════════════════════════════════
  // 数值化查表映射（硬编码，数据源自 celestialEngine 现有表）
  // ═══════════════════════════════════════════

  /** 季节灵气系数表（从 SEASON_HEXAGRAM_TABLE 映射） */
  static SEASON_QI_TABLE = {
    '春': 10,    // 震木生发
    '夏': 15,    // 离火炽盛
    '长夏': 5,   // 坤土运化
    '秋': -5,    // 兑金肃杀，收敛
    '冬': 0      // 坎水闭藏， baseline
  };

  /** 地域灵气系数表（支持路径片段匹配，约30条） */
  static REGION_QI_TABLE = {
    '昆仑': 10, '天山': 10, '玉虚': 10,
    '东海': 8, '水域': 8, '沧海': 8, '蓬莱': 8,
    '中原': 0, '城池': 0, '洛阳': 0, '长安': 0, '市集': 0,
    '南疆': 12, '火山': 12, '炎域': 12, '熔岩': 12,
    '北荒': -5, '雪原': -5, '冰原': -5, '极北': -5,
    '西漠': -8, '荒漠': -8, '沙漠': -8, '戈壁': -8,
    '森林': 5, '青丘': 5, '竹林': 5, '桃源': 5,
    '沼泽': 3, '湿地': 3, '泥沼': 3,
    '洞窟': -3, '地下': -3, '墓穴': -3, '地宫': -3,
    '古道': 2, '遗迹': 2, '废墟': 2, '战场': 2,
    'default': 0
  };

  /** 十二时辰灵气系数（从 HOUR_QI_TABLE 映射） */
  static HOUR_QI_NUMERIC = {
    0: 5,   // 子 — 阴极潜藏，水气暗滋
    1: 3,   // 丑 — 寒凝蓄力，土中藏水
    2: 2,   // 寅 — 初生萌蘖，甲木始发
    3: 5,   // 卯 — 日出蓬勃，震木当令
    4: 3,   // 辰 — 和风运化，湿气渐生
    5: 8,   // 巳 — 温煦上升，火始生明
    6: 10,  // 午 — 阳极炎上，离火当令
    7: 5,   // 未 — 暑退化育，坤土承载
    8: 0,   // 申 — 肃杀收敛，兑金始生
    9: -3,  // 酉 — 日入密藏，金旺克木
    10: 2,  // 戌 — 闭藏终结，乾天归藏
    11: 5   // 亥 — 归藏潜龙，壬水暗滋
  };

  /** 月相灵气系数（从 MOON_PHASE_HEXAGRAM_TABLE.qiField 映射） */
  static MOON_PHASE_QI_NUMERIC = {
    '朔月': -10,     // 纯阴混沌，月华隐匿
    '上蛾眉月': -5,  // 微光初现，一阳来复
    '上弦月': 0,     // 阴阳各半，天地交泰
    '渐盈月': 5,     // 月轮渐满，阳刚决阴
    '望月': 10,      // 月满中天，华光遍照
    '渐亏月': 3,     // 月轮初亏，阴风始起
    '下弦月': 0,     // 阴阳背离，天地不交
    '下蛾眉月': -5,  // 残月如钩，阴盛剥阳
    '晦月': -10      // 月华尽敛，晦极将明
  };

  /** 天气灵气系数（从 WEATHER_HEXAGRAM_TABLE.qiField 综合映射） */
  static CELESTIAL_QI_NUMERIC = {
    '晴': 10,   // 天行健，光明遍照
    '阴': -3,   // 密云不雨，沉郁隐忍
    '雨': 2,    // 水洊至，润泽万物
    '风': 5,    // 风行天下，无物不入
    '雷': 12,   // 洊雷震，震惊百里
    '雾': -5,   // 蒙昧不明，迷失隐匿
    '雪': -8,   // 蹇难阻绝，严寒彻骨
    '雷雨': 8   // 阴阳交争，涤荡剧变
  };

  /** weatherCode → 中文天气名反向映射（用于兼容 celestial 输出） */
  static WEATHER_CODE_MAP = {
    'CLEAR': '晴', 'OVERCAST': '阴', 'RAIN': '雨', 'WIND': '风',
    'THUNDER': '雷', 'FOG': '雾', 'SNOW': '雪', 'STORM': '雷雨'
  };

  // ═══════════════════════════════════════════
  // 核心常量
  // ═══════════════════════════════════════════

  /** 阻尼系数：使灵气变化具有惯性，避免跳变（评审意见9.2） */
  static DAMPING_FACTOR = 0.4;

  /** 基础灵气浓度 */
  static BASE_CONCENTRATION = 50;

  /** 阈值档位定义 */
  static THRESHOLDS = [
    { name: 'exhausted', max: 10 },
    { name: 'scarce', max: 30 },
    { name: 'balanced', max: 70 },
    { name: 'rich', max: 90 },
    { name: 'overflowing', max: 100 }
  ];

  /** 剧烈变化阈值（单辰变化百分比 > 15%） */
  static SHARP_CHANGE_THRESHOLD = 15;

  /** 趋势检测：连续同向变化时辰数 */
  static TREND_DURATION_THRESHOLD = 3;

  /** 历史记录最大保留辰数 */
  static MAX_HISTORY_LENGTH = 24;

  // ═══════════════════════════════════════════
  // 主入口：灵气潮汐检测
  // ═══════════════════════════════════════════

  /**
   * 检测灵气潮汐变化
   * @param {Object} worldState - 世界状态（含 qiField、gameTime、region/scene.path）
   * @param {Object} celestial - 当前天象（celestialEngine 输出）
   * @returns {Object|null} 信号对象或 null（未触发）
   */
  static detect(worldState, celestial) {
    const startTime = Date.now();

    // 防御性初始化（直接修改原始对象，确保调用方可见）
    if (!worldState.qiField) {
      worldState.qiField = { lastConcentration: 50, currentConcentration: 50, trend: 'stable', threshold: 'balanced', lastChangeAt: new Date(), changeHistory: [] };
    }

    const qiField = worldState.qiField;
    const lastConcentration = qiField.lastConcentration ?? 50;
    const region = worldState.region || worldState.scene?.path || 'default';

    // 1. 计算目标浓度（查表驱动，单次 < 1ms）
    const targetConcentration = this.calculateTargetConcentration(worldState, celestial);

    // 2. 应用阻尼平滑：current = last + (target - last) × DAMPING_FACTOR
    const currentConcentration = this.applyDamping(lastConcentration, targetConcentration);

    // 3. 确定阈值档位
    const prevThreshold = this.getThreshold(lastConcentration);
    const currThreshold = this.getThreshold(currentConcentration);

    // 4. 确定趋势与持续时长
    const changeHistory = qiField.changeHistory || [];
    const trend = this.calculateTrend(lastConcentration, currentConcentration);
    const trendDuration = this.calculateTrendDuration(changeHistory, trend);

    // 5. 构建数据对象
    const data = {
      region,
      previousConcentration: Math.round(lastConcentration * 10) / 10,
      currentConcentration: Math.round(currentConcentration * 10) / 10,
      previousThreshold: prevThreshold,
      currentThreshold: currThreshold,
      trend,
      trendDuration,
      dampingApplied: Math.abs(currentConcentration - lastConcentration) < Math.abs(targetConcentration - lastConcentration)
    };

    // 6. 四种触发条件检测（优先级：threshold_cross > sharp_change > extreme > trend）
    let triggerReason = null;
    let severity = 'minor';

    // 6.1 档位跨越（threshold_cross）
    if (prevThreshold !== currThreshold) {
      triggerReason = 'threshold_cross';
      severity = this.getCrossSeverity(prevThreshold, currThreshold);
    }

    // 6.2 剧烈变化（sharp_change）：单辰变化 > 15%
    if (!triggerReason) {
      const changePercent = Math.abs(currentConcentration - lastConcentration) / Math.max(lastConcentration, 1) * 100;
      if (changePercent > this.SHARP_CHANGE_THRESHOLD) {
        triggerReason = 'sharp_change';
        severity = changePercent > 25 ? 'major' : 'minor';
      }
    }

    // 6.3 极端值（extreme）：目标浓度或当前浓度 ≥ 90 或 ≤ 10
    // 注：在 damping 前检查 target，避免平滑掩盖极端天象
    if (!triggerReason) {
      if (targetConcentration >= 90 || targetConcentration <= 10 ||
          currentConcentration >= 90 || currentConcentration <= 10) {
        triggerReason = 'extreme';
        const extremeValue = targetConcentration >= 90 || targetConcentration <= 10
          ? targetConcentration : currentConcentration;
        severity = extremeValue >= 95 || extremeValue <= 5 ? 'cataclysmic' : 'major';
      }
    }

    // 6.4 趋势（trend）：连续3辰同向变化
    if (!triggerReason) {
      if (trendDuration >= this.TREND_DURATION_THRESHOLD && trend !== 'stable') {
        triggerReason = 'trend';
        severity = trendDuration >= 6 ? 'major' : 'minor';
      }
    }

    // 7. 更新世界状态（无论是否触发，均更新浓度与历史）
    this.updateWorldState(worldState, { currentConcentration, trend });

    // 8. 未触发时返回 null
    if (!triggerReason) {
      Logger.debug(`${LOG_PREFIX} 未触发 | region=${region} | current=${data.currentConcentration}% | threshold=${currThreshold} | ${Date.now() - startTime}ms`);
      return null;
    }

    // 9. 构建叙事并返回信号对象
    const narrative = this.buildNarrative(triggerReason, data);
    const result = {
      type: 'qi_tide',
      triggerReason,
      data,
      narrative: {
        template: narrative,
        severity
      }
    };

    Logger.info(`${LOG_PREFIX} 触发[${triggerReason}] | region=${region} | ${prevThreshold}→${currThreshold} | ${data.previousConcentration}%→${data.currentConcentration}% | severity=${severity} | ${Date.now() - startTime}ms`);
    return result;
  }

  // ═══════════════════════════════════════════
  // 目标浓度计算（纯查表，单次 < 1ms）
  // ═══════════════════════════════════════════

  /**
   * 计算目标灵气浓度
   * 公式：base(50) + seasonFactor + hourFactor + celestialFactor + regionFactor + moonFactor
   */
  static calculateTargetConcentration(worldState, celestial) {
    const gameTime = worldState?.gameTime || {};
    const region = worldState?.region || worldState?.scene?.path || 'default';

    // 季节因子（从 SEASON_HEXAGRAM_TABLE 映射）
    const season = gameTime.season || celestial?.layers?.year?.season || '春';
    const seasonFactor = this.SEASON_QI_TABLE[season] ?? this.SEASON_QI_TABLE['春'];

    // 时辰因子（从 HOUR_QI_TABLE 映射）
    const hourIndex = gameTime.hourIndex ?? gameTime.hour ?? 0;
    const hourFactor = this.HOUR_QI_NUMERIC[hourIndex] ?? 0;

    // 天象因子（天气，从 WEATHER_HEXAGRAM_TABLE.qiField 综合映射）
    let celestialFactor = 0;
    // 兼容两种 celestial 结构：layers 完整结构 或 简化结构
    const weather = celestial?.layers?.day?.weather || celestial?.weather?.name;
    const weatherCode = celestial?.layers?.day?.weatherCode || celestial?.weather?.code;
    const hexagram = celestial?.layers?.day?.hex || celestial?.composite?.hexagram;
    if (weather && this.CELESTIAL_QI_NUMERIC[weather] !== undefined) {
      celestialFactor = this.CELESTIAL_QI_NUMERIC[weather];
    } else if (weatherCode && this.WEATHER_CODE_MAP[weatherCode]) {
      celestialFactor = this.CELESTIAL_QI_NUMERIC[this.WEATHER_CODE_MAP[weatherCode]] ?? 0;
    } else if (hexagram && this.CELESTIAL_QI_NUMERIC[hexagram] !== undefined) {
      celestialFactor = this.CELESTIAL_QI_NUMERIC[hexagram];
    }

    // 地域因子（路径片段匹配，取第一个匹配项）
    let regionFactor = this.REGION_QI_TABLE['default'];
    for (const [key, value] of Object.entries(this.REGION_QI_TABLE)) {
      if (region.includes(key)) {
        regionFactor = value;
        break;
      }
    }

    // 月相因子（从 MOON_PHASE_HEXAGRAM_TABLE.qiField 映射）
    const moonPhase = celestial?.layers?.month?.phase || celestial?.moon?.phase;
    const moonFactor = this.MOON_PHASE_QI_NUMERIC[moonPhase] ?? 0;

    // 合成并裁剪到 0-100
    let target = this.BASE_CONCENTRATION + seasonFactor + hourFactor + celestialFactor + regionFactor + moonFactor;
    target = Math.max(0, Math.min(100, target));
    return Math.round(target * 10) / 10;
  }

  // ═══════════════════════════════════════════
  // 阻尼与阈值工具
  // ═══════════════════════════════════════════

  /** 应用阻尼平滑：current = last + (target - last) × DAMPING_FACTOR */
  static applyDamping(last, target) {
    const damped = last + (target - last) * this.DAMPING_FACTOR;
    return Math.round(damped * 10) / 10;
  }

  /** 根据浓度获取阈值档位名称 */
  static getThreshold(concentration) {
    for (const threshold of this.THRESHOLDS) {
      if (concentration <= threshold.max) return threshold.name;
    }
    return 'overflowing';
  }

  // ═══════════════════════════════════════════
  // 触发条件检测
  // ═══════════════════════════════════════════

  /** 档位跨越严重程度判定 */
  static getCrossSeverity(prevTh, currTh) {
    const order = ['exhausted', 'scarce', 'balanced', 'rich', 'overflowing'];
    const distance = Math.abs(order.indexOf(currTh) - order.indexOf(prevTh));
    if (distance >= 2) return 'cataclysmic';
    if (distance >= 1 && (currTh === 'exhausted' || currTh === 'overflowing')) return 'major';
    return 'minor';
  }

  /** 剧烈变化检测：单辰变化百分比 > 15% */
  static detectSharpChange(prev, curr) {
    return (Math.abs(curr - prev) / Math.max(prev, 1) * 100) > this.SHARP_CHANGE_THRESHOLD;
  }

  /** 极端值检测：浓度 ≥ 90 或 ≤ 10 */
  static detectExtreme(concentration) {
    return concentration >= 90 || concentration <= 10;
  }

  /** 趋势检测：连续同向变化 ≥ 3 辰 */
  static detectTrend(changeHistory) {
    if (!changeHistory || changeHistory.length < this.TREND_DURATION_THRESHOLD) {
      return { triggered: false, trend: 'stable', duration: 0 };
    }
    const recent = changeHistory.slice(-this.TREND_DURATION_THRESHOLD);
    const firstTrend = recent[0]?.trend;
    if (!firstTrend || firstTrend === 'stable') {
      return { triggered: false, trend: 'stable', duration: 0 };
    }
    if (recent.every(r => r.trend === firstTrend)) {
      let fullDuration = recent.length;
      for (let i = changeHistory.length - recent.length - 1; i >= 0; i--) {
        if (changeHistory[i].trend === firstTrend) fullDuration++;
        else break;
      }
      return { triggered: fullDuration >= this.TREND_DURATION_THRESHOLD, trend: firstTrend, duration: fullDuration };
    }
    return { triggered: false, trend: 'stable', duration: 0 };
  }

  // ═══════════════════════════════════════════
  // 趋势辅助计算
  // ═══════════════════════════════════════════

  /** 计算单步趋势方向 */
  static calculateTrend(prev, curr) {
    const diff = curr - prev;
    if (Math.abs(diff) < 0.5) return 'stable';
    return diff > 0 ? 'rising' : 'falling';
  }

  /** 计算同向持续时辰数（含当前这一步） */
  static calculateTrendDuration(changeHistory, currentTrend) {
    if (currentTrend === 'stable') return 0;
    let duration = 1;
    for (let i = changeHistory.length - 1; i >= 0; i--) {
      if (changeHistory[i].trend === currentTrend) duration++;
      else break;
    }
    return duration;
  }

  // ═══════════════════════════════════════════
  // 叙事模板
  // ═══════════════════════════════════════════

  /** 构建叙事描述 */
  static buildNarrative(triggerReason, data) {
    const { region, previousThreshold, currentThreshold, trend, trendDuration, previousConcentration, currentConcentration } = data;

    switch (triggerReason) {
      case 'threshold_cross': {
        const descriptions = {
          'exhausted→scarce': '灵气由枯竭转稀薄，如旱地逢微雨，生机将复',
          'scarce→exhausted': '灵气由稀薄转枯竭，如泉眼干涸，万物凋零',
          'scarce→balanced': '灵气由稀薄转平和，阴阳渐调，天地和舒',
          'balanced→scarce': '灵气由平和转稀薄，如秋风扫叶，万物收敛',
          'balanced→rich': '灵气由平和转浓郁，如春雨润物，生机勃发',
          'rich→balanced': '灵气由浓郁转平和，如夏收秋藏，盛极将返',
          'rich→overflowing': '灵气由浓郁转满溢，如江河决堤，不可遏止',
          'overflowing→rich': '灵气由满溢转浓郁，如月满则亏，阳极将返'
        };
        const key = `${previousThreshold}→${currentThreshold}`;
        const desc = descriptions[key] || `灵气由${this.thresholdToChinese(previousThreshold)}转${this.thresholdToChinese(currentThreshold)}，天地色变`;
        return `${region}${desc}`;
      }
      case 'sharp_change': {
        const changePercent = Math.abs(currentConcentration - previousConcentration);
        const direction = currentConcentration > previousConcentration ? '涨' : '落';
        return `${region}灵气骤${direction}${changePercent.toFixed(1)}%，天地失色`;
      }
      case 'extreme': {
        const isOverflow = currentConcentration >= 90;
        return `${region}灵气${isOverflow ? '极盛' : '枯竭'}，${isOverflow ? '祥瑞' : '灾异'}之兆`;
      }
      case 'trend': {
        const direction = trend === 'rising' ? '涨' : '落';
        return `${region}灵气持续${direction}，已达${trendDuration}时辰`;
      }
      default:
        return `${region}灵气异动，天地感应`;
    }
  }

  /** 阈值档位中文映射 */
  static thresholdToChinese(threshold) {
    const map = {
      'exhausted': '枯竭', 'scarce': '稀薄', 'balanced': '平和',
      'rich': '浓郁', 'overflowing': '满溢'
    };
    return map[threshold] || threshold;
  }

  // ═══════════════════════════════════════════
  // 世界状态更新
  // ═══════════════════════════════════════════

  /**
   * 更新 worldState.qiField
   * - 更新 lastConcentration
   * - 追加 changeHistory（含浓度、趋势、时间戳）
   * - 清理超期记录（只保留最近 MAX_HISTORY_LENGTH=24 辰）
   */
  static updateWorldState(worldState, result) {
    if (!worldState) return;
    const qiField = worldState.qiField || {};
    qiField.lastConcentration = result.currentConcentration;
    qiField.currentConcentration = result.currentConcentration;
    qiField.trend = result.trend;
    qiField.threshold = this.getThreshold(result.currentConcentration);
    qiField.lastChangeAt = new Date();

    if (!qiField.changeHistory) qiField.changeHistory = [];
    qiField.changeHistory.push({
      concentration: result.currentConcentration,
      trend: result.trend,
      timestamp: new Date().toISOString()
    });

    // 超期清理：只保留最近24辰
    if (qiField.changeHistory.length > this.MAX_HISTORY_LENGTH) {
      qiField.changeHistory = qiField.changeHistory.slice(-this.MAX_HISTORY_LENGTH);
    }
  }
}

module.exports = QiTideSensor;
