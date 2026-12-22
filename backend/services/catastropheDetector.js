const Logger = require('../utils/logger');
const { ChronicleV2, Scene } = require('../models');
const celestialEngine = require('./celestialEngine');

const LOG_PREFIX = '[CatastropheDetector]';

/**
 * CatastropheDetector — 天灾检测器
 *
 * 职责：根据灵气浓度、天象状态、连锁传播等复合条件，
 *       检测并生成天灾信号对象。未触发时返回 null。
 *
 * 约束：
 *   - 传播衰减：cataclysmic → major → minor → 消失
 *   - 同场景12辰冷却
 *   - B2阶段不查询OBJ-CONS（_relatedObjectId 预留）
 *   - 触发率 < 5%（条件严格）
 */
class CatastropheDetector {
  static CHAIN_DAMPING = 0.5;
  static COOLDOWN_HOURS = 12;

  /**
   * 主检测入口
   * @param {Object} worldState   - { region, gameTime, scenes? }
   * @param {Object} qiSignal      - { concentration, trendDuration }
   * @param {Object} celestial     - celestialEngine.deriveCurrent() 结果
   * @param {String} gameId
   * @param {String} saveId
   * @returns {Object|null} 天灾信号或 null
   */
  static async detect(worldState, qiSignal, celestial, gameId, saveId) {
    const { region, gameTime, scenes } = worldState || {};
    const { concentration = 50, trendDuration = 0 } = qiSignal || {};

    if (!region || !gameTime) {
      Logger.warn(`${LOG_PREFIX} 缺少 region 或 gameTime，跳过检测`);
      return null;
    }

    const hexagram = celestial?.composite?.hexagram || '';
    const weather = celestial?.layers?.day?.weatherCode || '';
    const season = celestial?.layers?.year?.season || '';

    let result = null;

    // 按优先级依次检测（条件互斥，只触发一种）
    if (this._checkQiDepletion(concentration, trendDuration)) {
      result = await this._buildSignal('qi_depletion', region, concentration, hexagram, gameId, saveId, gameTime);
    } else if (this._checkQiRampage(concentration, hexagram)) {
      const adjacent = await this._getAdjacentScenes(region, scenes || gameId);
      result = await this._buildSignal('qi_rampage', region, concentration, hexagram, gameId, saveId, gameTime, {
        affectedRegions: [region, ...adjacent.map(s => s.sceneId || s)],
        level: 'cataclysmic'
      });
    } else if (this._checkCelestialAnomaly(weather, season)) {
      result = await this._buildSignal('celestial_anomaly', region, concentration, hexagram, gameId, saveId, gameTime);
    } else {
      const chain = await this._checkChainReaction(gameId, saveId, region, gameTime, scenes || gameId);
      if (chain) {
        result = await this._buildSignal('chain_reaction', region, concentration, hexagram, gameId, saveId, gameTime, {
          level: chain.level,
          affectedRegions: chain.affectedRegions,
          chainDepth: chain.depth,
          dampingApplied: true
        });
      }
    }

    if (result) {
      try {
        const { probe } = require('../utils/probeLogger');
        const data = result.data || {};
        const missing = [];
        if (typeof data.region !== 'string' || !data.region.trim()) missing.push('data.region');
        if (!Array.isArray(data.affectedRegions)) missing.push('data.affectedRegions');
        if (typeof data.celestialHexagram !== 'string' || !data.celestialHexagram.trim()) missing.push('data.celestialHexagram');
        if (typeof result.narrative?.body !== 'string' || !result.narrative.body.trim()) missing.push('narrative.body');
        probe('天灾-信号', `gameId=${gameId} saveId=${saveId} detectorVersion=${result.detectorVersion} triggerReason=${result.triggerReason} sourceReadAt=${result.asOf?.sourceReadAt || 'null'} region=${typeof data.region === 'string' && data.region.trim() ? '有' : '无'} affected=${Array.isArray(data.affectedRegions) ? data.affectedRegions.length : 'invalid'} hex=${typeof data.celestialHexagram === 'string' && data.celestialHexagram.trim() ? '有' : '无'} body=${typeof result.narrative?.body === 'string' ? result.narrative.body.length : 0} missing=${missing.join('|') || '无'}`);
      } catch (_) { /* 探针不阻断检测 */ }
    }

    return result;
  }

  // ─── 触发条件检查（纯函数，严格阈值控制触发率）───

  /** 灵气枯竭：浓度 ≤ 10 且持续 ≥ 3 辰 */
  static _checkQiDepletion(qiConcentration, trendDuration) {
    return qiConcentration <= 10 && trendDuration >= 3;
  }

  /** 灵气暴走：浓度 ≥ 90 且天象主卦含震或离 */
  static _checkQiRampage(qiConcentration, celestialHexagram) {
    return qiConcentration >= 90 && /震|离/.test(celestialHexagram);
  }

  /** 天象异变：STORM/SNOW 出现在不合季节的场景 */
  static _checkCelestialAnomaly(currentWeather, season) {
    if (currentWeather === 'SNOW') {
      return ['夏', '长夏', '春'].includes(season);
    }
    if (currentWeather === 'STORM') {
      return season === '冬';
    }
    return false;
  }

  /** 连锁灾变：相邻场景12辰内有 catastrophe 珠子 */
  static async _checkChainReaction(gameId, saveId, region, gameTime, scenes) {
    const adjacent = await this._getAdjacentScenes(region, scenes || gameId);
    if (!adjacent.length) return null;

    const adjacentIds = adjacent.map(s => s.sceneId || s);
    const cutoff = this._computeCutoffTime(gameTime);

    const beads = await ChronicleV2.find({
      gameId,
      saveId,
      eventType: 'catastrophe',
      'spacetime.sceneId': { $in: adjacentIds },
      $or: [
        { 'spacetime.day': { $gt: cutoff.day } },
        { 'spacetime.day': cutoff.day, 'spacetime.hour': { $gte: cutoff.hour } }
      ]
    })
      .sort({ 'spacetime.day': -1, 'spacetime.hour': -1 })
      .limit(3)
      .lean();

    if (!beads.length) return null;

    const source = beads[0];
    const sourceLevel = source.data?.level || 'major';
    const depth = 1;

    // 距离概率衰减
    const survivalProb = Math.pow(this.CHAIN_DAMPING, depth);
    if (Math.random() > survivalProb) return null;

    const dampedLevel = this._applyChainDamping(sourceLevel, depth);
    if (!dampedLevel) return null;

    return {
      level: dampedLevel,
      affectedRegions: [region, source.spacetime?.sceneId].filter(Boolean),
      depth
    };
  }

  /** 等级衰减：cataclysmic → major → minor → 消失 */
  static _applyChainDamping(level, depth) {
    const order = ['cataclysmic', 'major', 'minor'];
    const idx = order.indexOf(level);
    if (idx < 0) return null;
    const dampedIdx = idx + depth;
    return dampedIdx < order.length ? order[dampedIdx] : null;
  }

  // ─── 冷却与辅助 ───

  /** 返回 true = 在12辰冷却期内（不可触发） */
  static async _isCooldownValid(gameId, saveId, region, type, gameTime) {
    const cutoff = this._computeCutoffTime(gameTime);

    const existing = await ChronicleV2.findOne({
      gameId,
      saveId,
      eventType: 'catastrophe',
      'spacetime.sceneId': region,
      'data.triggerReason': type,
      $or: [
        { 'spacetime.day': { $gt: cutoff.day } },
        { 'spacetime.day': cutoff.day, 'spacetime.hour': { $gte: cutoff.hour } }
      ]
    }).lean();

    return !!existing;
  }

  /** 计算12辰前的时间截点（简化：1天） */
  static _computeCutoffTime(gameTime) {
    const day = gameTime.day || 1;
    const hour = gameTime.hour !== undefined ? gameTime.hour : (gameTime.hourIndex || 0);
    let cutoffDay = day - 1;
    let cutoffHour = hour;
    if (cutoffDay < 1) {
      cutoffDay = 1;
      cutoffHour = 0;
    }
    return { day: cutoffDay, hour: cutoffHour };
  }

  /** 获取相邻场景；scenes 可为 Scene[] 或 gameId 字符串 */
  static async _getAdjacentScenes(region, scenes) {
    if (Array.isArray(scenes)) {
      const scene = scenes.find(s => s.sceneId === region || s._id === region);
      return scene?.adjacentScenes || [];
    }
    const gameId = typeof scenes === 'string' ? scenes : null;
    if (!gameId) return [];
    try {
      const scene = await Scene.findOne({ gameId, sceneId: region }).lean();
      return scene?.adjacentScenes || [];
    } catch (err) {
      Logger.error(`${LOG_PREFIX} 查询相邻场景失败`, err);
      return [];
    }
  }

  // ─── 信号构建 ───

  static async _buildSignal(triggerReason, region, concentration, hexagram, gameId, saveId, gameTime, overrides = {}) {
    if (await this._isCooldownValid(gameId, saveId, region, triggerReason, gameTime)) {
      Logger.debug(`${LOG_PREFIX} ${region} ${triggerReason} 处于12辰冷却期，跳过`);
      return null;
    }

    const data = {
      region,
      level: overrides.level || 'major',
      qiConcentration: concentration,
      celestialHexagram: hexagram,
      affectedRegions: overrides.affectedRegions || [region],
      chainDepth: overrides.chainDepth || 0,
      dampingApplied: overrides.dampingApplied || false
    };

    return {
      type: 'catastrophe',
      triggerReason,
      data,
      narrative: this._buildNarrative(triggerReason, data),
      _relatedObjectId: null, // B3 预留：应物灾变关联
      detectorVersion: 1,
      source: 'catastropheDetector.detect',
      basis: {
        region: 'worldState.region@detect',
        celestialHexagram: 'celestial.composite.hexagram@detect',
        trigger: triggerReason
      },
      asOf: {
        at: { ...gameTime },
        timeBasis: 'event',
        sourceReadAt: new Date().toISOString()
      }
    };
  }

  static _buildNarrative(triggerReason, data) {
    const { region, level, celestialHexagram, chainDepth } = data;
    const severityMap = { cataclysmic: '浩劫', major: '大灾', minor: '小劫' };
    const templates = {
      qi_depletion: `${region}灵气枯竭，草木枯槁，万灵衰微`,
      qi_rampage: `${region}灵气暴走，雷霆炸裂，万物惊骇`,
      celestial_anomaly: `${region}天象异变，${celestialHexagram ? `${celestialHexagram}卦象紊乱` : '卦象未明'}，阴阳逆冲`,
      chain_reaction: `${region}受邻域灾变波及，灵气震荡，${chainDepth > 0 ? '余波' + (['首发', '一层', '二层'][chainDepth] || '深层') + '蔓延' : '连锁反应'}`
    };

    return {
      title: `【天灾·${severityMap[level] || '异变'}】`,
      body: templates[triggerReason] || `${region}灾变降临，天地失色`,
      severity: level
    };
  }
}

module.exports = CatastropheDetector;
