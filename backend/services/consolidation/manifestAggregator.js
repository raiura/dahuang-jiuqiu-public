/**
 * D·beadManifest 物证聚合
 * ─────────────────────────────────────────────────────────────
 * 凝练引擎拆分件（DEEPDIVE-20260827-CENGINESPLIT 案A·批次 S5）
 * 源出：backend/services/consolidationEngine.js 第 1589~1806 行（基线 662c9f79（W1 后体检版·3373 行））
 * 门面：../consolidationEngine.js（单例出口不变，constructor 内 Object.assign 装配）
 * ─── 边界暗卫备注（雷 2026-08-27 施工令：哨点+注释防溯源断链）───
 * · 本文件只导出方法表（含 __meta 溯源），禁止 require 其他 consolidation/* 文件（防循环依赖）
 * · 依赖面仅限：models（同源延迟加载块）+ utils + 引擎既有内联 require
 * · this.* 一律经门面单例解析；跨桶互调（如 _consolidateToMonth→_generateMonthSubjectiveVersions）
 *   由门面装配后天然可用——任何桶内禁止缓存 this 引用到模块作用域
 * · 探针针名冻结（观测口径连续性）；新增逻辑先埋 [引擎-<域>-] 前缀探针再动手
 */
const Logger = require('../../utils/logger');
const modelProvider = require('../modelProvider');
const EmbeddingUtil = require('../../utils/embedding');
const nayiaEngine = require('../nayiaEngine');
const celestialEngine = require('../celestialEngine');
const YaoProfileBuilder = require('../yaoProfileBuilder');
const config = require('../../config');

// B08: 从统一配置读取 embedding 模型，避免硬编码
const EMBEDDING_MODEL = config.embedding.model;

// ═══════════════════════════════════════════════════════════
// 应物六态凝练推进（Agent-O4 v1.0）
// 注：ObjectModel 在 O1 部署后可用；若未部署，consolidateObjectState 会优雅降级
// ═══════════════════════════════════════════════════════════
let ObjectModel = null;
let ChronicleV2 = null;
let chronicleService = null;
try { ObjectModel = require('../../models/object'); } catch (e) { Logger.warn('[ConsolidationEngine] ObjectModel 延迟加载失败（首次部署预期）:', e.message); }
try { ChronicleV2 = require('../../models/chronicle-v2'); } catch (e) { Logger.warn('[ConsolidationEngine] ChronicleV2 延迟加载失败（首次部署预期）:', e.message); }
try { chronicleService = require('../chronicleService'); } catch (e) { Logger.warn('[ConsolidationEngine] chronicleService 延迟加载失败（首次部署预期）:', e.message); }
module.exports = {
  /**
   * 聚合 beadManifest（三态侧写）
   * @param {Array} beads - 源珠子数组
   * @returns {Object|undefined} beadManifest 对象
   */
  _aggregateBeadManifest(beads) {
    try {
      if (!beads || beads.length === 0) return undefined;

      // 阶段1：提取原始数据
      const rawData = this._extractBeadData(beads);
      // 阶段2：按维度聚合
      const aggregated = this._aggregateByDimension(rawData, beads);
      // 阶段3：格式化输出
      return this._formatManifest(aggregated);
    } catch (err) {
      Logger.warn('[ConsolidationEngine] _aggregateBeadManifest 失败:', err.message);
      return undefined;
    }
  },
  /**
   * 阶段1：从源珠子中提取原始数据
   * @private
   */
  _extractBeadData(beads) {
    const rawTexts = beads
      .map(b => b.summary || b.flesh || b.content || '')
      .filter(s => s.trim());

    const hexagramCounts = {};
    const elementProfile = {};
    const strengthProfile = {};
    for (const b of beads) {
      // 聚合键：每珠此刻滑动卦（非本命卦）
      const h = b.yaoProfile?.hexagram;
      if (h) hexagramCounts[h] = (hexagramCounts[h] || 0) + 1;
      const wuxingLines = b.yaoProfile?.wuxing?.lines || [];
      for (const l of wuxingLines) {
        if (l.element) elementProfile[l.element] = (elementProfile[l.element] || 0) + 1;
        // I2-OLDBUG-E：neutral 是「未算占位」，不是强度档；不得入 manifest.strengthProfile
        // （否则观测计数把 30,732 条未算线误读成 neutral 强度）。合法休/相等五档不动。
        if (l.strengthLevel && l.strengthLevel !== 'neutral') {
          strengthProfile[l.strengthLevel] = (strengthProfile[l.strengthLevel] || 0) + 1;
        }
      }
    }

    const celestialSnapshots = beads
      .filter(b => b.celestial?.composite?.hexagram)
      .map(b => ({
        hexagram: b.celestial.composite.hexagram,
        element: b.celestial.composite.element,
        weather: b.celestial.layers?.day?.weather,
        weatherCode: b.celestial.layers?.day?.weatherCode,
        branch: b.celestial.layers?.hour?.branch
      }));

    return { rawTexts, hexagramCounts, elementProfile, strengthProfile, celestialSnapshots };
  },
  /**
   * 阶段2：按维度聚合数据
   * @private
   */
  _aggregateByDimension(rawData, beads) {
    const { rawTexts, hexagramCounts, elementProfile, strengthProfile, celestialSnapshots } = rawData;

    // flesh
    const rawText = rawTexts.join('\n');
    let checksum = 0x811c9dc5;
    for (let i = 0; i < rawText.length; i++) {
      checksum ^= rawText.charCodeAt(i);
      checksum = Math.imul(checksum, 0x01000193);
    }
    const checksumHex = (checksum >>> 0).toString(16).padStart(8, '0');

    // form entities
    const extractEntities = (sourceBeads, field) => {
      const entities = [];
      for (const b of sourceBeads) {
        const candidates = b.beadManifest?.form?.[field] || b.entities?.[field] || [];
        if (Array.isArray(candidates)) {
          for (const c of candidates) {
            if (c && typeof c === 'object' && c.name) {
              entities.push({ name: c.name, freq: c.freq || 1 });
            } else if (typeof c === 'string' && c.trim()) {
              entities.push({ name: c.trim(), freq: 1 });
            }
          }
        }
      }
      const merged = {};
      for (const e of entities) {
        merged[e.name] = (merged[e.name] || 0) + e.freq;
      }
      return Object.entries(merged)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([name, freq]) => ({ name, freq }));
    };

    // how verbs
    const commonVerbs = ['战斗', '探索', '发现', '获得', '失去', '交谈', '修炼', '疗伤', '赶路', '交易', '观察', '思考', '决定', '遭遇', '击败', '收集', '使用', '学习', '传授', '求助'];
    const howEntries = [];
    for (const text of rawTexts) {
      for (const verb of commonVerbs) {
        if (text.includes(verb)) howEntries.push(verb);
      }
    }
    const howCounts = {};
    for (const h of howEntries) howCounts[h] = (howCounts[h] || 0) + 1;
    const how = Object.entries(howCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, freq]) => ({ name, freq }));

    // aura（此刻卦众数——非本命卦，勿视为稳定卦值；仅 L4/L5 维度场域参考）
    let auraHexagram = '';
    let auraMax = 0;
    for (const [h, c] of Object.entries(hexagramCounts)) {
      if (c > auraMax) { auraMax = c; auraHexagram = h; }
    }

    let hostLine = -1, guestLine = -1, yaoStates = [], changedHexagram = '';
    if (auraHexagram) {
      try {
        const nyResult = nayiaEngine.deriveHexagram(auraHexagram);
        if (nyResult) {
          hostLine = nyResult.hostLine ?? -1;
          guestLine = nyResult.guestLine ?? -1;
          yaoStates = nyResult.lines ? nyResult.lines.map(l => l.value) : [];
        }
      } catch (e) {
        // 静默降级
      }
    }

    // celestial
    let celestialAggregation = null;
    if (celestialSnapshots.length > 0) {
      const hexCounts = {};
      const weatherCounts = {};
      celestialSnapshots.forEach(c => {
        hexCounts[c.hexagram] = (hexCounts[c.hexagram] || 0) + 1;
        if (c.weatherCode) weatherCounts[c.weatherCode] = (weatherCounts[c.weatherCode] || 0) + 1;
      });
      const dominantHex = Object.entries(hexCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
      const dominantWeather = Object.entries(weatherCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
      celestialAggregation = {
        dominantHexagram: dominantHex,
        dominantWeather: dominantWeather,
        snapshotCount: celestialSnapshots.length,
        hexagramDistribution: hexCounts,
        weatherDistribution: weatherCounts
      };
    }

    return {
      rawText, checksumHex,
      who: extractEntities(beads, 'who'),
      what: extractEntities(beads, 'what'),
      where: extractEntities(beads, 'where'),
      when: extractEntities(beads, 'when'),
      how,
      auraHexagram, hostLine, guestLine, yaoStates, changedHexagram,
      elementProfile, strengthProfile,
      celestialAggregation
    };
  },
  /**
   * 阶段3：格式化 manifest 输出
   * @private
   */
  _formatManifest(aggregated) {
    return {
      flesh: {
        rawText: aggregated.rawText,
        checksum: aggregated.checksumHex,
        archivedAt: new Date(),
        recallToken: `manifest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        layerStatus: 'active'
      },
      form: {
        who: aggregated.who,
        what: aggregated.what,
        where: aggregated.where,
        when: aggregated.when,
        how: aggregated.how,
        confidence: 0.7,
        extractorVersion: 'v2.1'
      },
      aura: {
        // hexagram=此刻卦众数/非本命卦（L4/L5 维度），勿当作稳定卦值
        hexagram: aggregated.auraHexagram,
        hostLine: aggregated.hostLine,
        guestLine: aggregated.guestLine,
        yaoStates: aggregated.yaoStates,
        changedHexagram: aggregated.changedHexagram,
        elementProfile: aggregated.elementProfile,
        strengthProfile: aggregated.strengthProfile
      },
      celestial: aggregated.celestialAggregation || undefined
    };
  },
  /**
   * 合并摘要（简单合并策略）
   */
  mergeSummaries(existingSummary, newSummary) {
    if (!existingSummary) return newSummary;
    if (!newSummary) return existingSummary;
    if (existingSummary.includes(newSummary)) return existingSummary;
    return `${existingSummary}\n${newSummary}`;
  },
  // ═══════════════════════════════════════════════════════════
  //  B3-1 ~ B3-3: 世界凝练引擎（consolidateWorld）
  //  设计原则：
  //    - 纯规则驱动，零AI成本（无Embedding/LLM调用）
  //    - 独立方法，不调用 consolidate()（角色凝练基于Embedding聚类，逻辑不兼容）
  //    - 层级递进：L1(辰)→L2(日)→L3(月)→L4(年)
  //    - 向后兼容：'normal' severity 视为 'minor'
  //  依赖：设计草案 v1.1 + 施工指令 v1.0
  // ═══════════════════════════════════════════════════════════

  /** 世界观权重排序：天灾 > 势力 > 灵气 > 天象 > 人为 */

  __meta: { domain: 'D·beadManifest 物证聚合', source: 'consolidationEngine.js#1589~1806', baseline: '662c9f79（W1 后体检版·3373 行）', batch: 'S5', methods: 5 }
};
