/**
 * E·世界凝练·天下大势（五维规则引擎）
 * ─────────────────────────────────────────────────────────────
 * 凝练引擎拆分件（DEEPDIVE-20260827-CENGINESPLIT 案A·批次 S2）
 * 源出：backend/services/consolidationEngine.js 第 1806~2260 行（基线 662c9f79（W1 后体检版·3373 行））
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
// ── 原类 static 常量落为模块常量（git grep 实证 2026-08-27：引擎外零消费者，无需兼容壳）──
// 剥离原件：static get WEIGHT_ORDER() { | return ['catastrophe', 'faction_change', 'qi_tide', 'celestial_change', 'world_event']; | } | static get SEVERITY_ORDER() { | return { cataclysmic: 3, major: 2, minor: 1, normal: 0 }; | } | static get DIM_LABEL_MAP() { | return { catastrophe: '天灾', faction_change: '势力', qi_tide: '灵气', celestial_change: '天象', world_event: '人事' }; | }
const WEIGHT_ORDER = ['catastrophe', 'faction_change', 'qi_tide', 'celestial_change', 'world_event'];
const SEVERITY_ORDER = { cataclysmic: 3, major: 2, minor: 1, normal: 0 };
const DIM_LABEL_MAP = { catastrophe: '天灾', faction_change: '势力', qi_tide: '灵气', celestial_change: '天象', world_event: '人事' };

module.exports = {
  /**
   * World凝练主入口
   * @param {Array} sourceBeads - 源珠子数组（已按时间排序的L1/L2/L3 world珠子）
   * @param {String} level - 'day' | 'month' | 'year'
   * @param {Object} task - 原始任务对象（含gameId, saveId, year, month, day）
   * @returns {Object|null} 凝练产物对象（供ChronicleV2.create直接使用）
   */
  async consolidateWorld(sourceBeads, level, task) {
    try {
      if (!sourceBeads || sourceBeads.length === 0) {
        Logger.debug('[ConsolidationEngine] consolidateWorld: 无源珠子');
        return null;
      }

      // 1. 跳过 silence，按 eventType 分组
      const validBeads = sourceBeads.filter(b => b.eventType !== 'silence');
      if (validBeads.length === 0) {
        Logger.debug('[ConsolidationEngine] consolidateWorld: 无有效珠子（仅silence）');
        return null;
      }

      // 2. 按 eventType 分组
      const groups = {};
      for (const bead of validBeads) {
        const type = bead.eventType;
        if (!groups[type]) groups[type] = [];
        groups[type].push(bead);
      }

      // TD-FACTION-P3-3：faction_change 维度 → 预取势力实体（dynamics/hexagram 注入 ctx）
      // GW-017 已于 TD-TREND-W2-20260827 开闸（promptAssembler.js [势力] 行消费）——E 批 GAP-8 订正过期注释
      let factionCtx = null;
      if (groups.faction_change && task?.gameId) {
        try {
          const { Faction } = require('../../models');
          const entities = await Faction.find({ gameId: task.gameId }).lean();
          factionCtx = new Map(entities.map(f => [f.name, f]));
        } catch (e) {
          Logger.warn('[ConsolidationEngine] 势力实体预取失败（不影响凝练）:', e.message);
        }
      }

      // 3. 维度叙事提炼（第二层）
      const dimensions = this._extractDimensionData(groups, level, { factionEntities: factionCtx });

      // 4. 天下大势合成（第三层）
      const synthesis = this._synthesizeWorldNarrative(dimensions);

      // 5. 确定目标层级
      const layerMap = { day: 2, month: 3, year: 4 };
      const targetLayer = layerMap[level] || 2;

      // 6. yaoProfile 与 beadManifest 聚合
      const yaoProfile = this._aggregateYaoProfile(validBeads, targetLayer);
      const beadManifest = this._aggregateBeadManifest(validBeads);

      // 7. 构造 spacetime
      const first = validBeads[0];
      const spacetime = {
        year: task.year ?? first.spacetime?.year,
        month: task.month ?? first.spacetime?.month,
        day: task.day ?? first.spacetime?.day,
        hour: null,
        hourName: null,
        sceneId: null,
        calendarName: first.spacetime?.calendarName || 'default'
      };

      // 8. 组装凝练产物
      const result = {
        layer: targetLayer,
        layerType: level,
        eventType: 'world_event',
        summary: synthesis.summary,
        spacetime,
        narrativeDensity: 'skeleton',
        source: 'system',
        condensed: true,
        condensedFrom: validBeads.map(b => b.entryId),
        schemaVersion: 2,
        metadata: {
          _worldEvent: true,
          _source: 'system',
          _dimensions: dimensions,
          _dominantDimension: synthesis.dominantDimension,
          _synthesisMethod: synthesis.method
        },
        yaoProfile: yaoProfile || undefined,
        beadManifest: beadManifest || undefined
      };

      Logger.info(`[ConsolidationEngine] world ${level} 凝练完成: ${synthesis.summary.substring(0, 50)}...`);
      return result;
    } catch (err) {
      Logger.error('[ConsolidationEngine] consolidateWorld 异常:', err.message);
      return null;
    }
  },
  /**
   * 维度数据提取（第二层：每个eventType提炼一段叙事）
   * B3-3 增强：支持月/年层级递进提炼
   * TD-FACTION-P3-3：ctx.factionEntities（Map name→entity）供 faction_change 注入势力态势
   * @private
   */
  _extractDimensionData(groups, level, ctx = {}) {
    // B3-3: 月/年层级使用 L2/L3 珠子的 metadata._dimensions 进行趋势/主题提炼
    if (level === 'month' || level === 'year') {
      return this._extractDimensionTrend(groups, level, ctx);
    }

    // day 层级：从 L1 珠子按 eventType 分组提炼（B3-1 核心逻辑）
    const dimensions = {};

    // 初始化五维度（无数据时 count=0）
    for (const type of WEIGHT_ORDER) {
      dimensions[type] = { count: 0, summary: '', maxSeverity: 'minor' };
    }

    // 遍历每个 eventType 分组，按规则提炼
    for (const [type, beads] of Object.entries(groups)) {
      if (!dimensions[type]) continue; // 非预期类型跳过

      const count = beads.length;
      const severities = beads.map(b => this._normalizeSeverity(b.metadata?._severity));
      const maxSeverity = this._maxSeverity(severities);

      let summary = '';
      let extra = {};

      switch (type) {
        case 'celestial_change': {
          // 取最近一颗（按hour排序最后一颗）
          const sorted = [...beads].sort((a, b) => (a.spacetime?.hour || 0) - (b.spacetime?.hour || 0));
          const latest = sorted[sorted.length - 1];
          const hexagram = latest.celestial?.composite?.hexagram || latest.celestial?.change?.currentHex || '无';
          const weather = latest.celestial?.layers?.day?.weather || '无';
          const element = latest.celestial?.composite?.element || latest.celestial?.layers?.day?.element || '无';
          summary = `天象${hexagram}，${weather}，${element}气旺`;
          extra = { hexagram, weather, element };
          break;
        }

        case 'qi_tide': {
          // 取首颗和末颗，计算浓度变化
          const sorted = [...beads].sort((a, b) => (a.spacetime?.hour || 0) - (b.spacetime?.hour || 0));
          const first = sorted[0];
          const last = sorted[sorted.length - 1];
          const start = first.metadata?._qiConcentration ?? first.data?.currentConcentration ?? 50;
          const end = last.metadata?._qiConcentration ?? last.data?.currentConcentration ?? 50;
          const trend = start < end ? '上升' : start > end ? '下降' : '平稳';
          summary = `灵气自${start}%${trend}至${end}%`;
          extra = { startConcentration: start, endConcentration: end, trend };
          break;
        }

        case 'faction_change': {
          // changeType 中文映射（与 factionChangeDetector.js 保持一致）
          const CHANGE_TYPE_MAP = {
            // ★M19-3：旧口径标注（存量不动）
            leader_move: '首领异动（旧口径·按位置变化）',
            leader_change: '首领易位',
            leader_travel: '首领出行',
            member_gather: '人马异动',
            territory_change: '领地生变',
            conflict_spark: '冲突火花',
            faction_rel: '势力交涉',      // TD-20260908-FACTIONREL（S2）：势力间关系事件（同场/领地侵入·关系对·用名非ID）
            alliance_shift: '联盟变化',
            resource_scramble: '资源争夺',
            power_vacuum: '权力真空',
            ritual_event: '祭祀事件',
            war: '战争易帜',            // W-D 修正⑤两表同议（TD-HUANGJI-V2-WD §9.3·占位词条·与 chronicleService TRIGGER_LABEL 同值·值形 SLG 深化批再定）
            diplomacy: '外交易帜',
            occupation: '占领易帜'
          };
          // 合并所有同势力事件，按 factionName 分组
          const factionMap = {};
          for (const b of beads) {
            const name = b.metadata?._factionName || b.data?.factionName || '未知势力';
            // W-D 兜底小修（TD-HUANGJI-V2-WD W4④·MASTER :83 捎带项·离昭清单 §2.5 契约暗礁）：
            // 心跳珠无 data 字段（`_buildHeartbeatBeadPayload`（timeEngine.js 原 :699-732·今 :708-736）返回对象无 data）
            // → data.changeType 恒 undefined 恒走『变化』——补兜底 metadata._factionTrigger 出中文真名
            const rawType = b.data?.changeType || b.metadata?._factionTrigger || '变化';
            const displayType = CHANGE_TYPE_MAP[rawType] || rawType;
            if (!factionMap[name]) factionMap[name] = new Set();
            factionMap[name].add(displayType);
          }
          const entries = Object.entries(factionMap);
          // TD-FACTION-P3-3：势力态势注入（消费端已通：promptAssembler.js [势力] 月势行·E 批 GAP-8 订正注释）
          const fcEntities = ctx.factionEntities;
          const fcSituation = (name) => {
            const e = fcEntities && fcEntities.get(name);
            return e ? { hexagram: e.hexagram || '', trend: e.dynamics?.trend || 'stable', shiftReason: e.dynamics?.shiftReason || '', gameTime: e.dynamics?.gameTime || null } : null;
          };
          if (entries.length === 1) {
            const [name, types] = entries[0];
            summary = `${name}：${Array.from(types).join('、')}`;
            extra = { factionName: name, changeTypes: Array.from(types), rawChangeTypes: Array.from(factionMap[entries[0][0]].raw || []) };
            const sit = fcSituation(name);
            if (sit) extra.factionSituation = sit;
          } else {
            const parts = entries.map(([name, types]) => `${name}(${Array.from(types).join('、')})`);
            summary = parts.join('，');
            extra = { factions: entries.map(([name, types]) => {
              const item = { factionName: name, changeTypes: Array.from(types) };
              const sit = fcSituation(name);
              if (sit) item.factionSituation = sit;
              return item;
            }) };
          }
          break;
        }

        case 'catastrophe': {
          // 按 severity 排序取最高等级
          const sorted = [...beads].sort((a, b) => {
            const sa = SEVERITY_ORDER[this._normalizeSeverity(a.metadata?._severity)] || 0;
            const sb = SEVERITY_ORDER[this._normalizeSeverity(b.metadata?._severity)] || 0;
            return sb - sa;
          });
          const worst = sorted[0];
          const level = worst.metadata?._catastropheLevel || worst.data?.level || 'major';
          const affected = worst.data?.affectedRegions || ['大荒'];
          summary = `${level}天灾，${Array.isArray(affected) ? affected.join('、') : affected}受难`;
          extra = { level, affectedRegions: affected, chainDepth: worst.data?.chainDepth || 0 };
          break;
        }

        case 'world_event': {
          // 保留作者原文，取最近一颗
          const latest = beads[beads.length - 1];
          summary = latest.summary || '人为标记事件';
          extra = { originalSummary: latest.summary, source: latest.metadata?._source || latest.source || 'author' };
          break;
        }
      }

      dimensions[type] = {
        count,
        summary,
        maxSeverity,
        ...extra
      };
    }

    return dimensions;
  },
  /**
   * 月/年层级趋势提炼（B3-3）
   * 从 L2/L3 珠子的 metadata._dimensions 中提取趋势/主题
   * @private
   */
  _extractDimensionTrend(groups, level, ctx = {}) {
    const dimensions = {};

    // 初始化五维度
    for (const type of WEIGHT_ORDER) {
      dimensions[type] = { count: 0, summary: '', maxSeverity: 'minor' };
    }

    // 收集所有子维度的数据
    const subDimensions = {};
    for (const type of WEIGHT_ORDER) {
      subDimensions[type] = [];
    }

    // 遍历源珠子，提取其 metadata._dimensions
    for (const [type, beads] of Object.entries(groups)) {
      for (const bead of beads) {
        const dims = bead.metadata?._dimensions;
        if (!dims) continue;
        for (const dimType of WEIGHT_ORDER) {
          if (dims[dimType] && dims[dimType].count > 0) {
            subDimensions[dimType].push(dims[dimType]);
          }
        }
      }
    }

    // 按维度类型聚合趋势
    for (const type of WEIGHT_ORDER) {
      const subs = subDimensions[type];
      if (subs.length === 0) continue;

      const count = subs.length;
      const severities = subs.map(s => s.maxSeverity || 'minor');
      const maxSeverity = this._maxSeverity(severities);

      let summary = '';
      let extra = {};

      if (level === 'month') {
        // 月级：取首尾两日的 summary，判断整体方向
        const first = subs[0];
        const last = subs[subs.length - 1];
        if (type === 'qi_tide' && first.trend && last.trend) {
          const overallTrend = first.trend === last.trend
            ? `持续${first.trend}`
            : `${first.trend}后${last.trend}`;
          summary = `灵气${overallTrend}，月末${last.endConcentration || '未知'}%`;
          extra = { overallTrend, endConcentration: last.endConcentration };
        } else if (type === 'celestial_change') {
          summary = `天象${first.hexagram || '未知'}→${last.hexagram || '未知'}，${last.weather || '无变化'}`;
          extra = { startHexagram: first.hexagram, endHexagram: last.hexagram };
        } else {
          summary = `${DIM_LABEL_MAP[type] || type}：${subs.length}日有记录，${first.summary || '...'}→${last.summary || '...'}`;
        }
      } else {
        // 年级：统计出现频率最高的主题
        const dominantCount = subs.filter(s => s.maxSeverity === 'cataclysmic').length;
        if (dominantCount > 0) {
          summary = `全年${dominantCount}月有天灾示警，大荒多事之秋`;
          extra = { cataclysmicMonths: dominantCount };
        } else if (type === 'qi_tide') {
          const upCount = subs.filter(s => s.trend === '上升').length;
          const downCount = subs.filter(s => s.trend === '下降').length;
          const trend = upCount > downCount ? '回升' : downCount > upCount ? '回落' : '波动';
          summary = `灵气全年${trend}，${upCount}月升${downCount}月降`;
          extra = { upMonths: upCount, downMonths: downCount };
        } else {
          summary = `${DIM_LABEL_MAP[type] || type}：全年${subs.length}月有记录`;
        }
      }

      dimensions[type] = {
        count,
        summary,
        maxSeverity,
        ...extra
      };

      // TD-FACTION-P3-3：月/年级 faction_change → 势力态势注入（消费端已通：promptAssembler [势力] 行·E 批 GAP-8 订正注释）
      if (type === 'faction_change' && ctx.factionEntities) {
        const names = new Set();
        for (const s of subs) {
          if (s.factionName) names.add(s.factionName);
          for (const f of (s.factions || [])) { if (f.factionName) names.add(f.factionName); }
        }
        const situations = {};
        for (const n of names) {
          const e = ctx.factionEntities.get(n);
          if (e) situations[n] = { hexagram: e.hexagram || '', trend: e.dynamics?.trend || 'stable', shiftReason: e.dynamics?.shiftReason || '', gameTime: e.dynamics?.gameTime || null };
        }
        if (Object.keys(situations).length > 0) {
          dimensions[type].factionSituations = situations;
          // TD-FACTION-P3-3 生产针：月珠带势力态势（消费端已通·E 批 GAP-8 订正注释）
          try {
            const { probe } = require('../../utils/probeLogger');
            probe('势力-凝练注入', `level=${level} 势力=${Object.keys(situations).join('/')} hexagrams=${Object.values(situations).map(s => s.hexagram || '待定').join('/')}`);
          } catch (_) { /* 埋点静默 */ }
        }
      }
    }

    return dimensions;
  },
  /**
   * 天下大势合成（第三层：叙事弧线）
   * @private
   */
  _synthesizeWorldNarrative(dimensions) {
    // 1. 按世界观权重排序，过滤掉 count=0 的维度
    const sortedDimensions = WEIGHT_ORDER
      .map(type => ({ type, ...dimensions[type] }))
      .filter(d => d.count > 0);

    if (sortedDimensions.length === 0) {
      return { summary: '大荒静谧，万物蛰伏。', dominantDimension: null, method: 'balanced' };
    }

    // 2. 检查单一维度突出（连续3+颗同类型 或 maxSeverity=cataclysmic）
    const dominantDimension = sortedDimensions.find(d =>
      d.count >= 3 || d.maxSeverity === 'cataclysmic'
    );

    // 3. 合成模板（混合风格：古风骨架 + 白话关节）
    if (dominantDimension) {
      const others = sortedDimensions
        .filter(d => d.type !== dominantDimension.type)
        .slice(0, 2);
      const summary = `⚡ 天下大势：${dominantDimension.summary}${
        others.length > 0 ? '，' + others.map(d => d.summary).join('，') : ''
      }。`;
      return { summary, dominantDimension: dominantDimension.type, method: 'dominant' };
    } else {
      const summary = `${sortedDimensions.map(d => d.summary).join('，')}。`;
      return { summary, dominantDimension: null, method: 'balanced' };
    }
  },
  /**
   * severity 向后兼容归一化
   * B3-SEVERITY-FIX-20260611: 'normal' → 'minor'（存量数据兼容）
   * @private
   */
  _normalizeSeverity(severity) {
    if (!severity) return 'minor';
    if (severity === 'normal') return 'minor';
    if (['minor', 'major', 'cataclysmic'].includes(severity)) return severity;
    return 'minor';
  },
  /**
   * 从 severity 数组中取最高等级
   * @private
   */
  _maxSeverity(severities) {
    let max = 'minor';
    for (const s of severities) {
      const normalized = this._normalizeSeverity(s);
      if (SEVERITY_ORDER[normalized] > SEVERITY_ORDER[max]) {
        max = normalized;
      }
    }
    return max;
  },
  /**
   * severity 提升规则（B3-2 预留接口）
   * 连续3+颗同类型 major → 该维度 maxSeverity 提升为 cataclysmic
   * 当前为空实现，待实测后根据效果迭代
   * @private
   */
  _applySeverityBoost(dimensions, groups) {
    // TODO-B3-2: 连续3+颗同类型 major 提升为 cataclysmic
    // 预留接口，暂不实现核心逻辑（施工指令建议：工期紧张时可推迟）
    // 实现时需检查 groups 中各 eventType 的珠子是否连续3+颗 severity='major'
    return dimensions;
  },
  // ═══════════════════════════════════════════════════════════
  //  新增：应物六态凝练推进（Agent-O4 v1.0）
  // ═══════════════════════════════════════════════════════════

  /**
   * 应物六态凝练推进 —— 统一推进，禁止实时更新
   *
   * 算法：
   *   a. 查询 timeWindow 内所有 ownerType:'object' 且 eventType:'reflection' 的珠子
   *   b. 按 ownerId 分组统计 reflection 密度
   *   c. 对每个应物根据密度决定推进/滑落/保持
   *   d. 所有变更通过 chronicleService.record() 写入
   *
   * @param {String} gameId    - 游戏ID
   * @param {String} saveId    - 存档ID
   * @param {Object} timeWindow - 凝练时间窗口 { start: Date, end: Date }
   * @returns {Promise<{ processed: Number, transitions: Array<{objectId, from, to, reason}> }>}
   */

  __meta: { domain: 'E·世界凝练·天下大势（五维规则引擎）', source: 'consolidationEngine.js#1806~2260', baseline: '662c9f79（W1 后体检版·3373 行）', batch: 'S2', methods: 7 }
};
