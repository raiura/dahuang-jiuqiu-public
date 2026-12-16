const Logger = require('../utils/logger');
const modelProvider = require('./modelProvider');
const EmbeddingUtil = require('../utils/embedding');
const nayiaEngine = require('./nayiaEngine');
const celestialEngine = require('./celestialEngine');
const YaoProfileBuilder = require('./yaoProfileBuilder');
const config = require('../config');

// B08: 从统一配置读取 embedding 模型，避免硬编码
const EMBEDDING_MODEL = config.embedding.model;

// ═══════════════════════════════════════════════════════════
// 应物六态凝练推进（Agent-O4 v1.0）
// 注：ObjectModel 在 O1 部署后可用；若未部署，consolidateObjectState 会优雅降级
// ═══════════════════════════════════════════════════════════
let ObjectModel = null;
let ChronicleV2 = null;
let chronicleService = null;
try { ObjectModel = require('../models/object'); } catch (e) { Logger.warn('[ConsolidationEngine] ObjectModel 延迟加载失败（首次部署预期）:', e.message); }
try { ChronicleV2 = require('../models/chronicle-v2'); } catch (e) { Logger.warn('[ConsolidationEngine] ChronicleV2 延迟加载失败（首次部署预期）:', e.message); }
try { chronicleService = require('./chronicleService'); } catch (e) { Logger.warn('[ConsolidationEngine] chronicleService 延迟加载失败（首次部署预期）:', e.message); }

// ═══════════════════════════════════════════════════════════
// 七桶装配（DEEPDIVE-20260827-CENGINESPLIT 案A·雷 2026-08-27 批准开工）
// ─── 边界暗卫备注（雷施工令：哨点+注释防溯源断链）─────────
// · 本文件是门面：只保留构造态 + 装配 + 单例出口，业务方法全部住在 ./consolidation/ 各桶
// · 桶文件为纯方法表模块（含 __meta 溯源元数据），禁止互 require（防循环依赖）
// · Object.assign 语义：方法进实例自有属性，this.* 跨桶互调天然可用（与原类行为逐字一致）
// · 历史修复档案：见 ./consolidation/ 各桶头部注释 + 各桶源行区间标注（基线 662c9f79·3373 行体检版）
// · 观测连续性：探针针名冻结；引擎侧新增逻辑先埋 [引擎-<域>-] 前缀探针再动手
// ═══════════════════════════════════════════════════════════
const CORE_CHAIN = require('./consolidation/coreChain');
const QUALITY_CORE = require('./consolidation/qualityCore');
const YAO_REVIEW_CHAIN = require('./consolidation/yaoReviewChain');
const MANIFEST_AGGREGATOR = require('./consolidation/manifestAggregator');
const WORLD_TREND = require('./consolidation/worldTrend');
const OBJECT_SIX_STATES = require('./consolidation/objectSixStates');
const MOVEMENT_COMPRESSOR = require('./consolidation/movementCompressor');

const BUCKETS = {
  '主链': CORE_CHAIN,
  '质量': QUALITY_CORE,
  '复核链': YAO_REVIEW_CHAIN,
  '物证': MANIFEST_AGGREGATOR,
  '世界': WORLD_TREND,
  '应物': OBJECT_SIX_STATES,
  '移动珠': MOVEMENT_COMPRESSOR
};

/**
 * ConsolidationEngine 凝练引擎（门面）
 * 职责：
 * - 将低层级珠子凝练成高层级珠子
 * - 处理时间层级：L1(辰) → L2(日) → L3(月) → L4(年)
 * - 跳过高光时刻（isCoreMoment: true）
 * - 维护凝练链路（condensedFrom/condensedTo）
 *
 * 2026-05-13 修复：
 * - switch 分支目标层级错误（case 1/2/3 对应错误方法，缺少 case 4）
 * - 返回值 layer 错误（日=1 应为 2，月=2 应为 3，年=3 应为 4）
 * - 注释层级编号错误（L0/L1/L2/L3 应为 L1/L2/L3/L4）
 *
 * 2026-05-15 新增（Agent-O4）：
 * - 应物六态凝练推进（consolidateObjectState）
 * - 凝练时统一计算 reflection 密度，决定六态推进/滑落/保持
 *
 * 2026-08-27 拆分（DEEPDIVE-20260827-CENGINESPLIT）：
 * - 3373 行/63 方法按功能域拆入 services/consolidation/ 七桶，本文件收薄为门面
 * - 行为不变性由 jest 全量基线闸背书（b3 自检 21/21 + guanwai-p3 9/9 + p40 月年凝练）
 */
class ConsolidationEngine {
  constructor() {
    this.layerNames = ['时辰', '日', '月', '年', '洞察'];

    // 六态名称映射 —— 复用项目已有概念，非独立常量表
    // 1=源(铸生), 2=缘(初遇), 3=用(功用), 4=转(易手), 5=名(显化), 6=归(沉眠)
    this.sixStateNames = {
      1: '源', 2: '缘', 3: '用', 4: '转', 5: '名', 6: '归'
    };

    // 六态完整含义，用于叙事文本生成（编织进重卦描述）
    this.sixStateDescriptions = {
      1: '铸生立形，万象初源',
      2: '因缘初遇，气机交感',
      3: '功用显发，成物之利',
      4: '易手变质，气运转捩',
      5: '名显化彰，为众所识',
      6: '沉眠归元，气敛神藏'
    };

    // ═══ OBJ-CONS v1.0 新增：十二时辰名称映射表 ═══
    // ★★2026-09-21 收编（边界暗卫 B8）：原为**又一份硬编码十二时辰名** ⇒ 改为引用**唯一来源**。
    //   ★用**拷贝**（`[...]`）保持"实例自有数组"的语义（原为实例属性；若日后有人就地改它，
    //     不会污染唯一来源那份共享数组）。★下游 `:833`（`this.hourNames[hour]`）零改动。
    this.hourNames = [...require('../utils/hour-name').HOUR_NAMES];

    // ═══ OBJ-CONS v1.0 新增：应物无变化区间默认状态 ═══
    // 存储位置: UserSave.data.objectInstances[objectId].condensationInterval
    this.defaultIntervalState = {
      startYear: null,
      startMonth: null,
      startDay: null,
      days: 0,
      lastState: null,
      lastOwnerId: null,
      lastSceneId: null,
      isOpen: false
    };

    // ── 七桶装配（一次全量混入，任何桶不得缓存 this 引用到模块作用域）──
    let methodCount = 0;
    for (const [bucketName, table] of Object.entries(BUCKETS)) {
      for (const [key, fn] of Object.entries(table)) {
        if (key === '__meta') continue;
        if (typeof fn !== 'function') {
          throw new Error(`[ConsolidationEngine] 桶「${bucketName}」出现非函数成员 ${key}（装配中止）`);
        }
        this[key] = fn;
        methodCount++;
      }
    }

    // ── 装配完整性校验：跨桶关键方法缺一即拒启（防静默丢方法）──
    const mustHave = [
      'consolidate', 'consolidateScene',                 // 主链 A
      '_finalizeCondense', '_aggregateYaoProfile',       // 质量 B
      '_applyConsolidationReview', '_normYaoPosition',   // 复核链 C
      '_aggregateBeadManifest', 'mergeSummaries',        // 物证 D
      'consolidateWorld', '_extractDimensionTrend',      // 世界 E
      'consolidateObjectState', 'consolidateObjectDay',  // 应物 F
      '_condenseMovementBeads',                          // 移动珠 G
      '_condenseMessageBeads'                            // ★TD-20261115-VOICE-DAYSEC：传音往来节 H
    ];
    const missing = mustHave.filter(m => typeof this[m] !== 'function');
    if (missing.length > 0) {
      throw new Error('[ConsolidationEngine] 门面装配不完整，缺: ' + missing.join(', '));
    }

    // ── 结构哨点（雷令 2026-08-27：拆分可观测——日志可溯源到本次改造）──
    try {
      const { probe } = require('../utils/probeLogger');
      const batches = Object.values(BUCKETS).map(b => (b.__meta && b.__meta.batch) || '?').join('/');
      probe('引擎-门面装配', `拆分案A生效 桶=${Object.keys(BUCKETS).length} 方法=${methodCount} 批次=${batches}`);
    } catch (_) { /* 埋点静默 */ }
  }
}

module.exports = new ConsolidationEngine();
