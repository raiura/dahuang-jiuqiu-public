/**
 * F·应物六态双轨制（OBJ-CONS v1.0）
 * ─────────────────────────────────────────────────────────────
 * 凝练引擎拆分件（DEEPDIVE-20260827-CENGINESPLIT 案A·批次 S3）
 * 源出：backend/services/consolidationEngine.js 第 2260~3148 行（基线 662c9f79（W1 后体检版·3373 行））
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

/**
 * ★TD-20261108-YINGWU-Y4a 件③：`应物-六态推进` 消费侧针（**恒打含 0**）
 *
 * 病（侦察 §8.1 / A4）：六态推进**跑没跑过无人可判**——改前只有 `Logger.info`
 *   （`consolidateObjectState` 尾 :158-160），而那行只在"跑完一整轮"时出现；
 *   窗口非法/依赖未就绪/无应物三条**提前 return** 分支零痕 ⇒ 真库"六态恒 1"到底是
 *   "没推进"还是"根本没跑"分不开。
 * 药：四个出口各打一根（值全 0 也打），读侧按 `--tag=应物` 一族看（`check-probe-window-report.js`）。
 * ★只加读数，**不动推进规则/阈值**（令 §八.2：Q2 零密度不推进的定音不在本批改）。
 * ★针文形（令 §三）：`物=N 推进=N 跳过=N 零密度=N 阈值=有形3/无形5`。
 */
function probeSixStates({
  objects = 0, advanced = 0, skipped = 0, zeroDensity = 0,
  windowKey = '-', zeroDensityHold = 0, lowDensityHold = 0, terminal = 0,
  instanceMissing = 0, beadRecordFailed = 0, instanceWriteFailed = 0
} = {}) {
  try {
    const { probe } = require('../../utils/probeLogger');
    probe('应物-六态推进',
      `物=${objects} 推进=${advanced} 跳过=${skipped} 零密度=${zeroDensity} 阈值=有形3/无形5`
      + ` 目标窗=${windowKey} 零密度保持=${zeroDensityHold} 低密度保持=${lowDensityHold}`
      + ` 终态=${terminal} 缺实例=${instanceMissing} 写珠失败=${beadRecordFailed}`
      + ` 写档失败=${instanceWriteFailed} 模板写=0`);
  } catch (_) { /* 埋点静默 */ }
}

function probeSixStateProduct({
  saveId, gameId, objectId, windowKey = '-', from = null, to = null,
  entryId = null, errorStage = null, historyIndex = null, writeLayer = 'instance'
}) {
  try {
    const { probe } = require('../../utils/probeLogger');
    probe('应物-六态产物',
      `档=${saveId || '-'} 书=${gameId || '-'} 物=${objectId || '-'} 目标窗=${windowKey}`
      + ` from=${from ?? 'null'} to=${to ?? 'null'} entryId=${entryId || 'null'}`
      + ` errorStage=${errorStage || 'null'} historyIndex=${historyIndex ?? 'null'} writeLayer=${writeLayer}`);
  } catch (_) { /* 埋点静默 */ }
}

class CoordTraceEmptyObject {}
function preserveEmptyCoordinateObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0
    ? new CoordTraceEmptyObject()
    : value;
}
function cloneTraceValue(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}
module.exports = {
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
  async consolidateObjectState(gameId, saveId, timeWindow) {
    // 延迟加载依赖（兼容 O1/O3 未部署阶段）
    if (!ObjectModel) { 
      try { ObjectModel = require('../../models/object'); } catch (e) {
        Logger.error('[ConsolidationEngine] 加载 ObjectModel 失败:', e.message);
        throw new Error('无法加载 ObjectModel 模块: ' + e.message);
      }
    }
    if (!ChronicleV2) { 
      try { ChronicleV2 = require('../../models/chronicle-v2'); } catch (e) {
        Logger.error('[ConsolidationEngine] 加载 ChronicleV2 失败:', e.message);
        throw new Error('无法加载 ChronicleV2 模块: ' + e.message);
      }
    }
    if (!chronicleService) { 
      try { chronicleService = require('../chronicleService'); } catch (e) {
        Logger.error('[ConsolidationEngine] 加载 chronicleService 失败:', e.message);
        throw new Error('无法加载 chronicleService 模块: ' + e.message);
      }
    }

    if (!gameId || !saveId) {
      Logger.warn('[ConsolidationEngine] consolidateObjectState 参数不完整');
      return { processed: 0, transitions: [] };
    }

    // BATCH-E E-6：窗口口径与硬防。
    //   旧码把「游戏日/月/年」映成 JS `Date` 再拿去筛 `createdAt`，本世界**游戏年 = 1,270,000**，
    //   而 JS Date 上限 ±275,760 年 ⇒ `new Date('1270000-01-01T…')` 恒为 Invalid Date ⇒ mongoose
    //   `Cast to date failed … at path "createdAt"` ⇒ 外层 catch 吞掉 ⇒ **整轮六态凝练静默不执行**
    //   （2026-09-16 24 次 / 09-17 3 次 `consolidateObjectState 整体异常`）。
    //   且 `createdAt` 是**现实写入时刻**，用它筛"该**游戏**日的珠"本身即口径错位。
    //   ⇒ 改按**游戏时间坐标** `spacetime.year/month/day` 查询；旧 `{start,end}` 形状仍兼容（按现实时刻）。
    const win = this._normalizeObjectWindow(timeWindow);
    if (!win) {
      Logger.warn('[ConsolidationEngine] consolidateObjectState 窗口非法——需 {year[,month[,day]]}（游戏时间）'
        + '或合法的 {start,end}（现实时刻）；本轮跳过（降级留痕）:', JSON.stringify(timeWindow));
      probeSixStates({});                        // ★件③：窗口非法也打一根（含 0）
      return { processed: 0, transitions: [] };
    }

    if (!ObjectModel || !ChronicleV2 || !chronicleService) {
      Logger.debug('[ConsolidationEngine] 应物依赖未就绪（O1/O3 尚未部署），跳过六态凝练');
      probeSixStates({});                        // ★件③：依赖未就绪也打一根（含 0）
      return { processed: 0, transitions: [] };
    }

    const transitions = [];
    const outcomes = [];
    let processed = 0;

    try {
      // a. 查询时间窗口内所有应物的 reflection 珠子（BATCH-E E-6：按**游戏时间坐标**查询）
      const reflectionBeads = await ChronicleV2.find({
        gameId,
        saveId,
        ownerType: 'object',
        eventType: 'reflection',
        // P0-A3：态变产物不是下一轮密度米；A1 的 source=system 轻映照仍正常计入。
        'reflection.stateTransition': null,
        ...win.beadFilter
      }).lean();

      // b. 按 ownerId 分组统计密度
      // NOTE-2026-06-24: 过滤退化珠子（GAP-12修复）+ 空珠权重（主凝练逻辑对齐）
      // 退化标准: source==='fallback' || qualityScore<0.6 || 过渡期(05-25)低质量凝练
      // 空珠标准: metadata._emptyBead === true，权重 0.1（与主凝练 line 117 对齐）
      const densityMap = {};
      for (const bead of reflectionBeads) {
        const oid = bead.ownerId;
        if (!oid) continue;

        // 过滤退化/低质量珠子：不应计入六态推进密度
        const isDegraded = bead.source === 'fallback' ||
                           bead.metadata?._degraded === true ||
                           bead.narrativeDensity === 'skeleton' && bead.metadata?._emptyBead !== true;
        if (isDegraded) {
          Logger.debug(`[ConsolidationEngine] 六态密度计算跳过退化珠子: ${bead._id}`);
          continue;
        }

        // 空珠权重 0.1，普通珠子 1.0（与主凝练 consolidate() 对齐）
        const weight = bead.metadata?._emptyBead === true ? 0.1 : 1.0;
        densityMap[oid] = (densityMap[oid] || 0) + weight;
      }

      // 获取所有应物（按 gameId 隔离）
      const objects = await ObjectModel.find({ gameId }).lean();

      if (!objects || objects.length === 0) {
        Logger.debug('[ConsolidationEngine] 未找到应物，跳过六态凝练');
        probeSixStates({});                      // ★件③：无应物也打一根（物=0）
        return { processed: 0, transitions: [] };
      }

      // c. 逐个处理每个应物；失败按 outcome 分桶，不再全压进「跳过」。
      let terminal = 0;
      let zeroDensityHold = 0;
      let lowDensityHold = 0;
      let instanceMissing = 0;
      let beadRecordFailed = 0;
      let instanceWriteFailed = 0;
      let unexpectedSkipped = 0;
      for (const obj of objects) {
        try {
          const result = await this._processSingleObject(obj, densityMap, gameId, saveId, timeWindow);
          if (!result) {
            terminal++;
            outcomes.push({ objectId: obj.objectId, outcome: 'terminal' });
          } else {
            outcomes.push(result);
            if (result.outcome === 'zero-density-hold' || result.outcome === 'low-density-hold'
              || result.outcome === 'already-applied' || result.outcome === 'recovered') {
              processed++;
            }
            if (result.outcome === 'zero-density-hold') zeroDensityHold++;
            if (result.outcome === 'low-density-hold') lowDensityHold++;
            if (result.outcome === 'advanced') {
            processed++;
              transitions.push(result);
            }
            if (result.errorStage === 'instance-missing') instanceMissing++;
            if (result.errorStage === 'bead-record' || result.errorStage === 'cycle-record-unavailable') beadRecordFailed++;
            if (result.errorStage === 'instance-write' || result.errorStage === 'state-conflict') instanceWriteFailed++;
          }
        } catch (objErr) {
          Logger.warn(`[ConsolidationEngine] 应物 ${obj?.objectId || 'unknown'} 处理失败:`, objErr.message);
          unexpectedSkipped++;
          outcomes.push({ objectId: obj?.objectId, outcome: 'error', errorStage: 'object-processing' });
          probeSixStateProduct({
            saveId, gameId, objectId: obj?.objectId, windowKey: this._objectWindowKey(timeWindow),
            errorStage: 'object-processing', writeLayer: 'instance'
          });
          continue;
        }
      }

      const forwardCount = transitions.filter(t => t.reason === 'observerUsed').length;
      const decayCount = transitions.filter(t => t.reason === 'timeDecay').length;
      const silenceCount = zeroDensityHold + lowDensityHold;
      Logger.info(
        `[ConsolidationEngine] 应物六态凝练: 处理 ${processed} 个应物, 推进 ${forwardCount} 个, 滑落 ${decayCount} 个, 静默 ${silenceCount} 个`
      );
      // ★件③：带量针。原前缀不变；终态/缺实例/写珠/写档各自归因，可逐物 outcome 重算。
      probeSixStates({
        objects: objects.length,
        advanced: forwardCount + decayCount,
        skipped: unexpectedSkipped,
        zeroDensity: objects.filter(o => (densityMap[o.objectId] || 0) === 0).length,
        windowKey: this._objectWindowKey(timeWindow),
        zeroDensityHold, lowDensityHold, terminal, instanceMissing, beadRecordFailed, instanceWriteFailed
      });

      return { processed, transitions, outcomes };
    } catch (err) {
      Logger.error('[ConsolidationEngine] consolidateObjectState 整体异常:', err?.message || err);
      probeSixStates({});                        // ★件③：整体异常也打一根（含 0）
      return { processed, transitions, outcomes };
    }
  },
  /**
   * 处理单个应物的六态推进/滑落
   * @private
   */
  async _processSingleObject(obj, densityMap, gameId, saveId, timeWindow) {
    const objectId = obj.objectId;
    const density = densityMap[objectId] || 0;
    const SaveStateService = require('../saveStateService');
    const windowKey = this._objectWindowKey(timeWindow);
    const instance = await SaveStateService.getObjectInstance(saveId, objectId);
    if (!instance) {
      probeSixStateProduct({ saveId, gameId, objectId, windowKey, errorStage: 'instance-missing' });
      return { objectId, outcome: 'instance-missing', errorStage: 'instance-missing', entryId: null, historyIndex: null };
    }
    const objectView = {
      ...obj,
      sixStates: instance.sixStates,
      currentSceneId: instance.currentSceneId,
      currentLocation: instance.currentLocation,
      _instance: instance,
      _source: 'instance'
    };
    const current = instance.sixStates?.current || 1;
    // Task-OBJ-01: 有形之物阈值=3，无形之物阈值=5（无形更难被频繁映照）
    const threshold = obj.congenital?.formType === 'intangible' ? 5 : 3;

    if (current >= 6) return null;

    // Y-4a / P0-A3：全形态零密度只保持，不产 timeDecay，也不改产 skeleton。
    if (density === 0) {
      return { objectId, from: current, to: current, reason: 'zeroDensityHold', outcome: 'zero-density-hold', isEmpty: true };
    }

    if (density < threshold) {
      // Task-OBJ-02: 静默期产生 skeleton 珠子，保证时间线连续
      const isIntangible = obj.congenital?.formType === 'intangible';
      const emptyImagery = isIntangible
        ? `是日，${obj.name}之传承静默无闻，无人提及`
        : `是日，${obj.name}静置于${objectView.currentLocation || '某处'}，未得观照`;

      const spacetime = await this._deriveSpacetimeFromTimeWindow(timeWindow, gameId, saveId);
      if (!spacetime) {
        Logger.warn(`[ConsolidationEngine] 应物 ${objectId} 静默珠时空锚缺失，跳过（降级留痕）`);
        probeSixStateProduct({ saveId, gameId, objectId, windowKey, from: current, to: current, errorStage: 'time-missing' });
        return { objectId, outcome: 'error', errorStage: 'time-missing', entryId: null, historyIndex: null };
      }
      spacetime.sceneId = objectView.currentSceneId || null;

      const emptyBead = {
        eventType: 'reflection',
        ownerType: 'object',
        ownerId: objectId,
        gameId,
        saveId,
        layer: 1,
        layerType: 'hour',
        spacetime,
        source: 'system',
        createdAt: new Date(),
        summary: emptyImagery,
        narrativeDensity: 'skeleton',
        reflection: {
          observerType: 'world',
          observerId: 'world',
          sceneId: objectView.currentSceneId || '',
          perceivedImagery: emptyImagery,
          stateTransition: null
        },
        metadata: {
          _emptyBead: true,
          _emptyReason: 'silence',
          _formType: obj.congenital?.formType || 'tangible',
          coordTrace: this._buildObjectCoordTrace({
            suffix: 'silence', timeWindow, objectView, current, templateState: obj.sixStates?.current || 1, transitionKey: null
          })
        }
      };

      let recordedEmpty = null;
      try {
        if (typeof chronicleService?.record !== 'function') {
          probeSixStateProduct({ saveId, gameId, objectId, windowKey, from: current, to: current, errorStage: 'cycle-record-unavailable' });
          return { objectId, outcome: 'error', errorStage: 'cycle-record-unavailable', entryId: null, historyIndex: null };
        }
        recordedEmpty = await chronicleService.record(emptyBead);
        if (!recordedEmpty?.entryId) throw new Error('record 未返回真实 entryId');
      } catch (recordErr) {
        Logger.warn(`[ConsolidationEngine] 静默珠子写入失败 ${objectId}:`, recordErr.message);
        probeSixStateProduct({ saveId, gameId, objectId, windowKey, from: current, to: current, errorStage: 'bead-record' });
        return { objectId, outcome: 'error', errorStage: 'bead-record', entryId: null, historyIndex: null };
      }

      Logger.info(`[ConsolidationEngine] 应物 ${objectId} 静默期: 产生 skeleton 珠子`);
      return {
        objectId, from: current, to: current, reason: 'silence', outcome: 'low-density-hold',
        isEmpty: true, entryId: recordedEmpty.entryId, historyIndex: null
      };
    }

    const newState = current + 1;
    const reason = 'observerUsed';
    const perceivedImagery = this._buildStateTransitionImagery(objectView, current, newState, reason);
    const spacetime = await this._deriveSpacetimeFromTimeWindow(timeWindow, gameId, saveId);
    if (!spacetime) {
      Logger.warn(`[ConsolidationEngine] 应物 ${objectId} 态变珠时空锚缺失，跳过（降级留痕）`);
      probeSixStateProduct({ saveId, gameId, objectId, windowKey, from: current, to: newState, errorStage: 'time-missing' });
      return { objectId, from: current, to: newState, outcome: 'error', errorStage: 'time-missing', entryId: null, historyIndex: null };
    }
    spacetime.sceneId = objectView.currentSceneId || null;
    const transitionKey = `${saveId}/${objectId}/${windowKey}/${current}/${newState}/${reason}`;

    const systemReflection = {
      eventType: 'reflection',
      ownerType: 'object',
      ownerId: objectId,
      gameId,
      saveId,
      layer: 1,
      layerType: 'hour',
      spacetime,
      source: 'system',
      createdAt: new Date(),
      summary: perceivedImagery,
      reflection: {
        observerType: 'world',
        observerId: 'world',
        sceneId: objectView.currentSceneId || '',
        perceivedImagery,
        eventType: 'STATE_CHANGE',
        description: perceivedImagery,
        stateTransition: { from: current, to: newState, reason },
        changeCount: 1,
        stateChanges: 1,
        ownerChanges: 0,
        sceneChanges: 0,
        keyMoment: reason === 'timeDecay' ? '气机渐敛' : '因缘际会'
      },
      metadata: {
        objectCondensed: false,  // L1 珠子标记
        coordTrace: this._buildObjectCoordTrace({
          suffix: 'state-transition', timeWindow, objectView, current, templateState: obj.sixStates?.current || 1, transitionKey
        })
      }
    };

    let recordedBead = null;
    let existingTransition = null;
    try {
      if (typeof chronicleService?.record !== 'function') {
        probeSixStateProduct({ saveId, gameId, objectId, windowKey, from: current, to: newState, errorStage: 'cycle-record-unavailable' });
        return { objectId, from: current, to: newState, outcome: 'error', errorStage: 'cycle-record-unavailable', entryId: null, historyIndex: null };
      }
      existingTransition = await ChronicleV2.findOne({
        gameId, saveId, ownerType: 'object', ownerId: objectId, eventType: 'reflection',
        'metadata.coordTrace.links.transitionKey': transitionKey
      }).lean();
      recordedBead = existingTransition || await chronicleService.record(systemReflection);
      if (!recordedBead?.entryId) throw new Error('record 未返回真实 entryId');
    } catch (recordErr) {
      Logger.warn(`[ConsolidationEngine] chronicleService.record 失败，跳过应物 ${objectId}:`, recordErr?.message || recordErr);
      probeSixStateProduct({ saveId, gameId, objectId, windowKey, from: current, to: newState, errorStage: 'bead-record' });
      return { objectId, from: current, to: newState, outcome: 'error', errorStage: 'bead-record', entryId: null, historyIndex: null };
    }

    const reflectionId = recordedBead.entryId;
    let writeResult = null;
    try {
      writeResult = await SaveStateService.applyObjectStateTransition(saveId, objectId, {
        expectedFrom: current, to: newState, reason, reflectionId
      });
      if (writeResult.status === 'state_conflict') {
        probeSixStateProduct({ saveId, gameId, objectId, windowKey, from: current, to: newState, entryId: reflectionId, errorStage: 'state-conflict' });
        return { objectId, from: current, to: newState, outcome: 'error', errorStage: 'state-conflict', entryId: reflectionId, historyIndex: null, transitionKey };
      }
      if (writeResult.status === 'instance-missing') {
        probeSixStateProduct({ saveId, gameId, objectId, windowKey, from: current, to: newState, entryId: reflectionId, errorStage: 'instance-missing' });
        return { objectId, from: current, to: newState, outcome: 'instance-missing', errorStage: 'instance-missing', entryId: reflectionId, historyIndex: null, transitionKey };
      }
      if (!['applied', 'already_applied'].includes(writeResult.status)) throw new Error(`未知档写状态: ${writeResult.status}`);
    } catch (updateErr) {
      Logger.warn(`[ConsolidationEngine] 应物 ${objectId} 档级 sixStates 更新失败:`, updateErr.message);
      probeSixStateProduct({ saveId, gameId, objectId, windowKey, from: current, to: newState, entryId: reflectionId, errorStage: 'instance-write' });
      return { objectId, from: current, to: newState, outcome: 'error', errorStage: 'instance-write', entryId: reflectionId, historyIndex: null, transitionKey };
    }

    const recovered = !!existingTransition && writeResult.status === 'applied';
    const outcome = existingTransition ? (recovered ? 'recovered' : 'already-applied') : 'advanced';
    probeSixStateProduct({
      saveId, gameId, objectId, windowKey, from: current, to: newState,
      entryId: reflectionId, historyIndex: writeResult.historyIndex, writeLayer: 'instance'
    });
    Logger.info(`[ConsolidationEngine] 应物 ${objectId} 六态: ${current}(${this.sixStateNames[current]}) → ${newState}(${this.sixStateNames[newState]}), reason=${reason}`);
    return {
      objectId, from: current, to: newState, reason, outcome,
      entryId: reflectionId, historyIndex: writeResult.historyIndex,
      transitionKey, writeLayer: 'instance', isEmpty: outcome !== 'advanced'
    };
  },

  _objectWindowKey(timeWindow) {
    const win = this._normalizeObjectWindow(timeWindow);
    if (win?.game) {
      const g = win.game;
      return [g.year, g.month, g.day].filter(v => v !== null && v !== undefined).join('-');
    }
    if (win?.legacy) {
      const range = win.beadFilter.createdAt;
      return `${range.$gte.toISOString()}..${range.$lte.toISOString()}`;
    }
    return '-';
  },

  _buildObjectCoordTrace({ suffix, timeWindow, objectView, current, templateState, transitionKey }) {
    const win = this._normalizeObjectWindow(timeWindow);
    const target = win?.game || null;
    const timeSource = target ? 'target-window' : (win?.legacy ? 'legacy-window-end' : 'save-gameTime');
    const missingTime = [];
    const invalidTime = {};
    const raw = timeWindow || {};
    for (const key of ['year', 'month', 'day', 'hour']) {
      if (target) {
        if (!Object.prototype.hasOwnProperty.call(raw, key) || raw[key] === null || raw[key] === undefined) {
          missingTime.push(key);
        } else if (!Number.isInteger(Number(raw[key]))) {
          invalidTime[key] = String(raw[key]);
        }
      }
    }
    const sceneId = objectView?.currentSceneId || null;
    const timePrecision = target
      ? (target.day !== null && target.day !== undefined ? 'day' : (target.month !== null && target.month !== undefined ? 'month' : 'year'))
      : (win?.legacy ? 'legacy' : 'unknown');
    return {
      writer: `consolidationEngine.objectSixStates#${suffix}`,
      version: 1,
      timeSource,
      sceneSource: sceneId ? 'instance-scene' : 'missing',
      missing: { time: missingTime, scene: sceneId ? null : 'currentSceneId' },
      invalid: { time: preserveEmptyCoordinateObject(invalidTime), scene: null },
      inputs: {
        targetWindow: preserveEmptyCoordinateObject(cloneTraceValue(raw) || {}),
        timePrecision,
        instanceState: current,
        templateState: templateState ?? null
      },
      asOf: {
        sourceReadAt: new Date().toISOString(),
        eventTimeRef: 'spacetime',
        persistedAtRef: 'createdAt'
      },
      links: transitionKey ? { transitionKey } : preserveEmptyCoordinateObject({})
    };
  },

  _objectBeadTraceAttribution(bead) {
    return bead?.metadata?.coordTrace ? 'coordTrace-v1' : 'legacy-unattributed';
  },
  /**
   * 根据态变生成叙事性描述文本（重卦描述风格）
   * @private
   */
  _buildStateTransitionImagery(object, fromState, toState, reason) {
    const name = object?.name || '无名应物';
    const hexagramRaw = object?.congenital?.hexagram || '乾';
    const hexagram = (typeof hexagramRaw === 'string')
      ? hexagramRaw
      : (hexagramRaw?.name || hexagramRaw?.upperTrigram || '乾');
    const element = object?.congenital?.element || '金';
    const potential = object?.congenital?.potential || '';
    const fromName = this.sixStateNames[fromState] || '源';
    const toName = this.sixStateNames[toState] || '归';
    const fromDesc = this.sixStateDescriptions[fromState] || '';
    const toDesc = this.sixStateDescriptions[toState] || '';

    switch (reason) {
      case 'timeDecay':
        return `【${hexagram}·${element}】${name}气机渐敛，${fromName}之「${fromDesc}」消磨于无为之候，然其${element}性未绝，潜藏之机暗藏，遂入${toName}之「${toDesc}」。重卦之中，${potential || '潜龙勿用'}之象渐隐，场域空余其影。`;
      case 'observerUsed':
        return `【${hexagram}·${element}】${name}因缘际会，${fromName}之「${fromDesc}」得诸观照，其${element}性与场域交感，功用显发，遂推至${toName}之「${toDesc}」。重卦流变之中，${potential ? '其' + potential + '之势' : '潜龙渐飞'}愈发昭彰。`;
      case 'worldCatastrophe':
        return `【${hexagram}·${element}】${name}遭逢场域剧变，${fromName}之「${fromDesc}」倾覆，天地气机紊乱，${element}性虽有本根，亦难抗浩劫之势，终归于${toName}之「${toDesc}」。重卦崩解，${potential || '亢龙有悔'}之象湮灭，徒留残气一缕。`;
      default:
        return `【${hexagram}·${element}】${name}自${fromName}之「${fromDesc}」迁转至${toName}之「${toDesc}」，其${element}性之气机随场域流变而改易。`;
    }
  },
  /**
   * 归一"应物凝练窗口"（BATCH-E E-6）
   *
   * 接受两种形状：
   *   · **游戏时间窗口** `{ year, month?, day? }` ⇒ 产出 `spacetime.*` 过滤（**首选·本世界唯一可用**）
   *   · 兼容旧形状 `{ start, end }`（Date）⇒ 校验**合法**后产出 `createdAt` 过滤（现实时刻）
   *
   * ★为什么不能继续用 Date：本世界游戏年 = 1,270,000，超出 JS Date 上限（±275,760 年），
   *   `new Date('1270000-01-01T00:00:00Z')` 与 `new Date(1270000, 0, 1)` **都是 Invalid Date**。
   *   `Invalid Date` 是 truthy ⇒ 旧的真值检查拦不住 ⇒ 必须在**构造后**校验 `getTime()` 有限。
   *
   * @private
   * @returns {{beadFilter: Object, game: Object|null, legacy: boolean}|null} null ⇒ 窗口非法（调用方须留痕）
   */
  _normalizeObjectWindow(timeWindow) {
    if (!timeWindow) return null;

    // ① 游戏时间窗口（首选）
    const y = Number(timeWindow.year);
    if (Number.isInteger(y)) {
      const filter = { 'spacetime.year': y };
      const m = Number(timeWindow.month);
      if (Number.isInteger(m)) filter['spacetime.month'] = m;
      const d = Number(timeWindow.day);
      if (Number.isInteger(d)) filter['spacetime.day'] = d;
      const game = { year: y, month: Number.isInteger(m) ? m : null, day: Number.isInteger(d) ? d : null };
      return { beadFilter: filter, game, legacy: false };
    }

    // ② 兼容旧形状：{ start, end } Date —— ★必须校验合法性（Invalid Date 为 truthy）
    if (timeWindow.start !== undefined && timeWindow.end !== undefined) {
      const s = new Date(timeWindow.start);
      const e = new Date(timeWindow.end);
      if (!Number.isFinite(s.getTime()) || !Number.isFinite(e.getTime())) return null;
      return { beadFilter: { createdAt: { $gte: s, $lte: e } }, game: null, legacy: true };
    }

    return null;
  },

  /**
   * 从时间窗口推导皇极坐标
   * @private
   */
  async _deriveSpacetimeFromTimeWindow(timeWindow, gameId, saveId) {
    // 十二时辰名称映射表
    const HOUR_NAMES = require('../../utils/hour-name').HOUR_NAMES;

    // P0-A3：接受的目標游戏窗永远先于当前档时；当前 gameTime 不得顶替历史补算窗。
    if (Number.isInteger(Number(timeWindow?.year))) {
      const hourIdx = Number.isInteger(Number(timeWindow?.hour)) ? Number(timeWindow.hour) : 0;
      return {
        year: Number(timeWindow.year),
        month: Number.isInteger(Number(timeWindow.month)) ? Number(timeWindow.month) : 1,
        day: Number.isInteger(Number(timeWindow.day)) ? Number(timeWindow.day) : 1,
        hour: hourIdx,
        hourName: HOUR_NAMES[hourIdx] || null,
        sceneId: null,
        calendarName: 'default'
      };
    }

    // 其次回落旧形状 `{start,end}`（现实时刻）——★必须校验合法性（Invalid Date 为 truthy）
    const anchor = new Date(timeWindow?.end);
    if (Number.isFinite(anchor.getTime())) {
      return {
        year: anchor.getFullYear(),
        month: anchor.getMonth() + 1,
        day: anchor.getDate(),
        hour: anchor.getHours(),
        hourName: null,
        sceneId: null,
        calendarName: 'default'
      };
    }

    // 仅在无接受目标窗时保留旧存档回退；scene 不取玩家 currentLocation。
    if (saveId) {
      try {
        const UserSave = require('../../models/userSave');
        const save = await UserSave.findById(saveId).lean();
        const gt = save?.data?.worldState?.gameTime;
        if (gt && gt.year !== undefined) {
          const hourIdx = (gt.hour || 0) % 12;
          return {
            year: gt.year,
            month: gt.month,
            day: gt.day,
            hour: hourIdx,
            hourName: gt.hourName || HOUR_NAMES[hourIdx] || null,
            sceneId: null,
            calendarName: 'default'
          };
        }
      } catch (e) {
        // 读取失败则落入 time-missing，由调用方响亮留痕。
      }
    }

    Logger.warn('[ConsolidationEngine] 应物时空锚不可用（窗口非游戏时间且 Date 非法）；本轮留痕跳过');
    return null;
  },
  // ═══════════════════════════════════════════════════════════
  //  OBJ-CONS v1.0 新增：应物日凝练核心（L2 双轨制）
  // ═══════════════════════════════════════════════════════════

  /**
   * 应物日凝练主入口
   * 双轨制：映照式（有变化）/ 区间式（无变化，仅延续）
   *
   * @param {String} gameId
   * @param {String} saveId
   * @param {Number} year   - 游戏年
   * @param {Number} month  - 游戏月
   * @param {Number} day    - 游戏日
   * @param {String} [userId] - 用户 ID（可选·★AICFG-G1 D2'-4b：透传给 AI 映照凝练
   *   解析用户级 AI 配置；缺省 ⇒ 不解析、condense 不带 aiConfig 键，行为同前）
   * @returns {Promise<{processed: Number, dayBeads: Array, intervalBeads: Array}>}
   *
   * ── 遗留文档残片（★AICFG-G1 归档保管·令文 TD-20261024-AICFG-G1 事4b 顺手项）──
   *   以下 JSDoc 原悬于本文件尾部（旧行 :989-996），所属「移动辰珠凝练」函数
   *   在本文件不存在（孤儿块，G0 §六-2 已登记），按令文挂到本函数头注保管、不新建函数；
   *   其 @param 描述的是那个不存在的函数，与本函数签名无关：
   *   > 移动辰珠凝练（按 phase 分级压缩 + 结构保真度校验）
   *   > 原则：保留结构，不是压缩文本。按 phase 分级压缩，爻变段落保留。
   *   > @param {Array} movementBeads - beadType='movement' 的珠子数组
   *   > @param {String} userId - 用户 ID（预留，供后续 AI 压缩）
   *   > @returns {Object} 凝练后的珠子数据
   */
  async consolidateObjectDay(gameId, saveId, year, month, day, userId) {
    if (!gameId || !saveId) {
      Logger.warn('[ConsolidationEngine] consolidateObjectDay 参数不完整');
      return { processed: 0, dayBeads: [], intervalBeads: [] };
    }

    // 延迟加载依赖
    const SaveStateService = require('../saveStateService');
    if (!ObjectModel) { 
      try { ObjectModel = require('../../models/object'); } catch (e) {
        Logger.error('[ConsolidationEngine] 加载 ObjectModel 失败:', e.message);
        throw new Error('无法加载 ObjectModel 模块: ' + e.message);
      }
    }
    if (!ChronicleV2) { 
      try { ChronicleV2 = require('../../models/chronicle-v2'); } catch (e) {
        Logger.error('[ConsolidationEngine] 加载 ChronicleV2 失败:', e.message);
        throw new Error('无法加载 ChronicleV2 模块: ' + e.message);
      }
    }
    if (!chronicleService) { 
      try { chronicleService = require('../chronicleService'); } catch (e) {
        Logger.error('[ConsolidationEngine] 加载 chronicleService 失败:', e.message);
        throw new Error('无法加载 chronicleService 模块: ' + e.message);
      }
    }

    // ① 查询当日所有应物的 L1 珠子
    const dayEvents = await ChronicleV2.find({
      gameId, saveId,
      ownerType: 'object',
      layer: 1,
      'spacetime.year': year,
      'spacetime.month': month,
      'spacetime.day': day
    }).lean();

    // 按 ownerId 分组
    const eventsByObject = {};
    for (const evt of dayEvents) {
      const oid = evt.ownerId;
      if (!eventsByObject[oid]) eventsByObject[oid] = [];
      eventsByObject[oid].push(evt);
    }

    // ② 查询该存档下所有应物
    let objects = [];
    try {
      const save = await require('../../models/userSave').findById(saveId).lean();
      const instances = save?.data?.objectInstances || {};
      // Phase 4: objectInstances 已结构化为 Mongoose Map，兼容读取
      const instanceIds = instances instanceof Map ? Array.from(instances.keys()) : Object.keys(instances);
      if (instanceIds.length > 0) {
        objects = await ObjectModel.find({ gameId, objectId: { $in: instanceIds } }).lean();
      } else {
        // 旧存档未初始化 objectInstances，fallback 到查询所有应物（兼容旧存档）
        objects = gameId
          ? await ObjectModel.find({ gameId }).lean()
          : await ObjectModel.find({}).lean();
      }
    } catch (e) {
      Logger.warn('[ConsolidationEngine] consolidateObjectDay 查询应物失败:', e.message);
      return { processed: 0, dayBeads: [], intervalBeads: [] };
    }

    // ③ 先调用 consolidateObjectState 生成 STATE_CHANGE L1 珠子
    // 注：consolidateObjectState 是批量处理所有应物的，只需调用一次
    // BATCH-E E-6：窗口改为**游戏时间坐标**（旧码把 game year 1270000 拼成 ISO ⇒ Invalid Date ⇒ 整轮静默不执行）
    const timeWindow = { year, month, day };
    try {
      await this.consolidateObjectState(gameId, saveId, timeWindow);
    } catch (e) {
      Logger.error('[ConsolidationEngine] consolidateObjectState 异常:', e.message || e);
    }

    // 重新查询当日 L1 珠子（包含 consolidateObjectState 新生成的 STATE_CHANGE）
    const dayEventsAfterState = await ChronicleV2.find({
      gameId, saveId,
      ownerType: 'object',
      layer: 1,
      'spacetime.year': year,
      'spacetime.month': month,
      'spacetime.day': day
    }).lean();

    const eventsByObjectFinal = {};
    for (const evt of dayEventsAfterState) {
      const oid = evt.ownerId;
      if (!eventsByObjectFinal[oid]) eventsByObjectFinal[oid] = [];
      eventsByObjectFinal[oid].push(evt);
    }

    // ④ 遍历应物处理 L2 凝练
    let processed = 0;
    const dayBeads = [];
    const intervalBeads = [];
    const outcomes = [];

    for (const obj of objects) {
      try {
        const objectId = obj.objectId;
        const events = eventsByObjectFinal[objectId] || [];
        const hasEvents = events.length > 0;

        // P0-A3：态变后重读档级实例，日摘要/区间/日珠共用同一 objectView。
        const instance = await SaveStateService.getObjectInstance(saveId, objectId);
        if (!instance) {
          const outcome = { objectId, outcome: 'instance-missing', errorStage: 'instance-missing', entryId: null, historyIndex: null };
          outcomes.push(outcome);
          probeSixStateProduct({
            saveId, gameId, objectId, windowKey: `${year}-${month}-${day}`, errorStage: 'instance-missing'
          });
          continue;
        }
        const objectView = {
          ...obj,
          sixStates: instance.sixStates,
          currentSceneId: instance.currentSceneId,
          currentLocation: instance.currentLocation,
          _instance: instance,
          _source: 'instance'
        };

        // 读取当前区间状态
        const interval = await SaveStateService.getObjectIntervalState(saveId, objectId);

        if (hasEvents) {
          // ═══ 有变化：打断区间 + 映照式凝练 ═══

          // 4.1 若区间开启 → 产出闭合区间珠
          if (interval.isOpen && interval.days > 0) {
            const intervalBead = this._buildStaticIntervalBead(objectView, interval, year, month, day, gameId, saveId);
            try {
              const recorded = await chronicleService.record(intervalBead);
              intervalBeads.push(recorded?.entryId || 'unknown');
              Logger.debug(`[ConsolidationEngine] 应物 ${objectId} 区间闭合: ${interval.days} 日`);
            } catch (e) {
              Logger.warn(`[ConsolidationEngine] 区间珠写入失败 ${objectId}:`, e.message);
            }
          }

          // 4.2 重置区间状态
          await SaveStateService.setObjectIntervalState(saveId, objectId, {
            startYear: null, startMonth: null, startDay: null,
            days: 0, lastState: null, lastOwnerId: null, lastSceneId: null, isOpen: false
          });

          // 4.3 生成映照日珠（V1.1 预留 AI 开关）
          let summary;
          if (this._shouldUseAICondensation(objectView, events)) {
            summary = await this._buildObjectDaySummaryAI(objectView, events, userId);
          } else {
            summary = this._buildObjectDaySummary(objectView, events);
          }
          const dayBead = this._buildObjectDayBead(objectView, summary, events, year, month, day, gameId, saveId);
          try {
            const recorded = await chronicleService.record(dayBead);
            dayBeads.push(recorded?.entryId || 'unknown');
          } catch (e) {
            Logger.warn(`[ConsolidationEngine] 映照日珠写入失败 ${objectId}:`, e.message);
          }

          processed++;
          outcomes.push({ objectId, outcome: 'day-condensed', objectView });
        } else {
          // ═══ 无变化：延续区间 ═══
          const currentState = objectView.sixStates?.current || 1;

          if (!interval.isOpen) {
            // 开启新区间
            await SaveStateService.setObjectIntervalState(saveId, objectId, {
              startYear: year, startMonth: month, startDay: day,
              days: 1,
              lastState: currentState,
              lastOwnerId: instance?.ownership?.ownerId || null,
              lastSceneId: objectView.currentSceneId || null,
              isOpen: true
            });
          } else {
            // 延续区间
            await SaveStateService.setObjectIntervalState(saveId, objectId, {
              days: (interval.days || 0) + 1,
              lastState: currentState,
              lastOwnerId: instance?.ownership?.ownerId || null,
              lastSceneId: objectView.currentSceneId || null
            });
          }
          outcomes.push({ objectId, outcome: interval.isOpen ? 'interval-continued' : 'interval-opened', objectView });
        }
      } catch (objErr) {
        Logger.warn(`[ConsolidationEngine] consolidateObjectDay 处理应物 ${obj.objectId} 异常:`, objErr.message);
        outcomes.push({ objectId: obj.objectId, outcome: 'error', errorStage: 'object-processing' });
      }
    }

    Logger.info(`[ConsolidationEngine] 应物日凝练完成: ${processed} 个应物有变化, ${dayBeads.length} 颗映照珠, ${intervalBeads.length} 颗区间珠`);
    return { processed, dayBeads, intervalBeads, outcomes };
  },
  /**
   * 生成映照式日珠摘要（V1.0 模板拼接，不走 LLM）
   * @private
   */
  _buildObjectDaySummary(obj, events) {
    const name = obj?.name || '无名应物';
    const stateName = this.sixStateNames[obj?.sixStates?.current || 1] || '源';

    // 按事件类型统计
    const ownerChanges = events.filter(e => e.reflection?.eventType === 'OWNER_CHANGE');
    const sceneChanges = events.filter(e => e.reflection?.eventType === 'SCENE_CHANGE');
    const stateChanges = events.filter(e => e.reflection?.eventType === 'STATE_CHANGE');

    let summary = `${name}`;

    if (ownerChanges.length > 0) {
      const firstOwner = ownerChanges[0].reflection?.oldOwnerId || '无主';
      const lastOwner = ownerChanges[ownerChanges.length - 1].reflection?.newOwnerId || '无主';
      summary += `归属 ${firstOwner} → ${lastOwner}`;
    }

    if (sceneChanges.length > 0) {
      const lastScene = sceneChanges[sceneChanges.length - 1].reflection?.newSceneId || '某处';
      summary += `，移至${lastScene}`;
    }

    if (stateChanges.length > 0) {
      const transitions = stateChanges.map(e => e.reflection?.stateTransition).filter(Boolean);
      if (transitions.length > 0) {
        const lastTrans = transitions[transitions.length - 1];
        summary += `，六态 ${this.sixStateNames[lastTrans.from]}→${this.sixStateNames[lastTrans.to]}`;
      }
    }

    summary += `，状态${stateName}。`;

    // 截断到 80 字
    return summary.length > 80 ? summary.substring(0, 77) + '...' : summary;
  },
  /**
   * 判断是否应使用 AI 凝练（V1.1 预留开关）
   * @private
   */
  _shouldUseAICondensation(obj, events) {
    // 全局开关：环境变量或配置关闭时直接返回 false
    const aiEnabled = process.env.OBJECT_CONDENSATION_AI_ENABLED === 'true';
    if (!aiEnabled) return false;

    // 条件1：当日变化次数 ≥ 3（多事件交织）
    if (events.length >= 3) return true;

    // 条件2：涉及归属变更（角色间流转）
    const hasOwnerChange = events.some(e => e.reflection?.eventType === 'OWNER_CHANGE');
    if (hasOwnerChange) return true;

    // 条件3：涉及六态跨越（跨越 ≥2 个态）
    const hasStateTransition = events.some(e => {
      const t = e.reflection?.stateTransition;
      return t && Math.abs(t.to - t.from) >= 2;
    });
    if (hasStateTransition) return true;

    // 条件4：应物为"关键道具"
    if (obj.congenital?.isKeyItem) return true;

    // 默认：使用模板拼接（不走 LLM）
    return false;
  },
  /**
   * AI 映照凝练接口（V1.1 预留，默认回退模板）
   * ★AICFG-G1（D2'-4b）：第三参 userId——有才经 AIConfigResolver 解析用户级配置
   *   透传给 condense；无 userId / 解析失败 ⇒ options 不带 aiConfig 键
   *   （落 env、无 key 走兜底，行为与改前逐字一致）。
   * @private
   */
  async _buildObjectDaySummaryAI(obj, events, userId) {
    const prompt = this._buildObjectDayPrompt(obj, events);
    let aiConfig = null;
    if (userId) {
      try {
        aiConfig = await require('../../utils/aiConfigResolver').getUserAISettings(userId);
      } catch (e) {
        Logger.warn('[ConsolidationEngine] 应物日凝练解析用户 AI 配置失败，按无配置继续:', e.message);
      }
    }
    try {
      const result = await modelProvider.condense(prompt, {
        temperature: 0.7,
        maxTokens: 200,
        ...(aiConfig ? { aiConfig } : {})
      });
      const summary = result?.trim();
      if (summary && summary.length > 5) {
        Logger.info(`[ConsolidationEngine] 应物 ${obj.objectId} AI 凝练成功`);
        return summary.length > 80 ? summary.substring(0, 77) + '...' : summary;
      }
    } catch (e) {
      Logger.warn('[ConsolidationEngine] AI 凝练失败，回退模板:', e.message);
    }
    return this._buildObjectDaySummary(obj, events);
  },
  /**
   * 构建应物日凝练 AI Prompt（V1.1 预留）
   * @private
   */
  _buildObjectDayPrompt(obj, events) {
    const name = obj?.name || '无名应物';
    const hexagram = obj?.congenital?.hexagram || '--';
    const element = obj?.congenital?.element || '--';
    const stateName = this.sixStateNames[obj?.sixStates?.current || 1] || '源';

    let eventLines = events.map((e, i) => {
      const st = e.spacetime || {};
      const r = e.reflection || {};
      const et = r.eventType || e.eventType || 'unknown';
      let detail = '';
      if (et === 'OWNER_CHANGE') detail = `归属 ${r.oldOwnerId || '无主'} → ${r.newOwnerId || '无主'}`;
      else if (et === 'SCENE_CHANGE') detail = `位置 ${r.oldSceneId || '某处'} → ${r.newSceneId || '某处'}`;
      else if (et === 'STATE_CHANGE') {
        const t = r.stateTransition;
        detail = t ? `六态 ${this.sixStateNames[t.from]}→${this.sixStateNames[t.to]}` : '状态变化';
      } else detail = e.summary || r.perceivedImagery || '事件';
      return `${i + 1}. [${et}] ${st.hourName || ''} ${detail}`;
    }).join('\n');

    return `【应物映照凝练 · 输入】

应物：${name}（${element} · ${hexagram}）
当前六态：${stateName}

当日辰珠序列（按时间排序）：
${eventLines}

【凝练指令】
1. 提取变化链：归属迁移 → 位置流转 → 状态演变
2. 识别关键节点：首次激活、末次归属、重大转折
3. 末态定格：最终归属、位置、状态
4. 输出 50 字内的映照摘要，使用文言文风格，直接给出结果不要解释

【输出】`;
  },
  /**
   * 生成区间压缩珠
   * @private
   */
  _buildStaticIntervalBead(obj, interval, year, month, day, gameId, saveId) {
    const name = obj?.name || '无名应物';
    return {
      eventType: 'consolidated',
      ownerType: 'object',
      ownerId: obj.objectId,
      gameId: gameId || '',
      saveId: saveId || '',
      layer: 2,
      layerType: 'day',
      summary: `${name}位于${interval.lastSceneId || '某处'}，归属${interval.lastOwnerId || '无'}，连续 ${interval.days} 日无异动。`,
      spacetime: {
        year: interval.startYear,
        month: interval.startMonth,
        day: interval.startDay,
        hour: -1,
        hourName: '静',
        sceneId: interval.lastSceneId || null
      },
      metadata: {
        coldStorage: true,
        objectCondensed: true,
        isStaticInterval: true,
        intervalStart: `${interval.startYear}-${interval.startMonth}-${interval.startDay}`,
        intervalEnd: `${year}-${month}-${day - 1}`,
        intervalDays: interval.days,
        finalOwnerId: interval.lastOwnerId,
        finalSceneId: interval.lastSceneId,
        finalState: interval.lastState
      }
    };
  },
  /**
   * 生成映照日珠
   * @private
   */
  _buildObjectDayBead(obj, summary, events, year, month, day, gameId, saveId) {
    return {
      eventType: 'consolidated',
      ownerType: 'object',
      ownerId: obj.objectId,
      gameId: gameId || '',
      saveId: saveId || '',
      layer: 2,
      layerType: 'day',
      summary: summary,
      spacetime: {
        year, month, day,
        hour: -1,
        hourName: '映',
        sceneId: obj.currentSceneId || null
      },
      metadata: {
        coldStorage: true,
        objectCondensed: true,
        isStaticInterval: false,
        condensedFrom: events.map(e => e.entryId),
        changeCount: events.length,
        ownerChanges: events.filter(e => e.reflection?.eventType === 'OWNER_CHANGE').length,
        sceneChanges: events.filter(e => e.reflection?.eventType === 'SCENE_CHANGE').length,
        stateChanges: events.filter(e => e.reflection?.eventType === 'STATE_CHANGE').length,
        keyMoment: this._extractKeyMoment(events)
      }
    };
  },
  /**
   * 提取关键转折时刻
   * @private
   */
  _extractKeyMoment(events) {
    // 优先找 STATE_CHANGE 中的重大变化
    const stateEvents = events.filter(e => e.reflection?.eventType === 'STATE_CHANGE');
    if (stateEvents.length > 0) {
      const last = stateEvents[stateEvents.length - 1];
      const trans = last.reflection?.stateTransition;
      if (trans) {
        return `${this.hourNames[last.spacetime?.hour] || '某时'}六态${this.sixStateNames[trans.from]}→${this.sixStateNames[trans.to]}`;
      }
    }
    // 其次找 OWNER_CHANGE
    const ownerEvents = events.filter(e => e.reflection?.eventType === 'OWNER_CHANGE');
    if (ownerEvents.length > 0) {
      const last = ownerEvents[ownerEvents.length - 1];
      return `${last.reflection?.newOwnerId || '某人'}取得归属`;
    }
    return '';
  },
  // ═══════════════════════════════════════════════════════════
  //  OBJ-CONS v1.1 新增：L3/L4 月年级凝练框架（按应物独立聚合）
  // ═══════════════════════════════════════════════════════════

  /**
   * 应物月轨凝练（L2 → L3）
   * 
   * 参考角色/场景的 _consolidateToMonth，但按应物独立聚合：
   * - 全月仅区间珠 → 拼接式"月轨占位珠"
   * - 含映照珠 → 模板凝练"月轨映照珠"
   * 
   * @param {String} gameId
   * @param {String} saveId
   * @param {Number} year
   * @param {Number} month
   * @returns {Promise<{processed: Number, monthBeads: Array}>}
   */
  async consolidateObjectMonth(gameId, saveId, year, month) {
    return this._consolidateObjectPeriod('month', gameId, saveId, year, month);
  },
  async consolidateObjectYear(gameId, saveId, year) {
    return this._consolidateObjectPeriod('year', gameId, saveId, year);
  },
  /**
   * 应物周期凝练统一入口（月/年）
   * @private
   * @param {String} period - 'month' | 'year'
   */
  async _consolidateObjectPeriod(period, gameId, saveId, year, month = null) {
    if (!gameId || !saveId) {
      Logger.warn(`[ConsolidationEngine] consolidateObject${period === 'month' ? 'Month' : 'Year'} 参数不完整`);
      return { processed: 0, [`${period}Beads`]: [] };
    }

    if (!ChronicleV2) {
      try { ChronicleV2 = require('../../models/chronicle-v2'); } catch (e) {
        Logger.error('[ConsolidationEngine] 加载 ChronicleV2 失败:', e.message);
        throw new Error('无法加载 ChronicleV2 模块: ' + e.message);
      }
    }
    if (!chronicleService) {
      try { chronicleService = require('../chronicleService'); } catch (e) {
        Logger.error('[ConsolidationEngine] 加载 chronicleService 失败:', e.message);
        throw new Error('无法加载 chronicleService 模块: ' + e.message);
      }
    }

    const isMonth = period === 'month';
    const layer = isMonth ? 2 : 3;
    const targetLayer = isMonth ? 3 : 4;
    const query = { gameId, saveId, ownerType: 'object', layer, 'spacetime.year': year };
    if (isMonth) query['spacetime.month'] = month;

    const sourceBeads = await ChronicleV2.find(query).lean();
    if (sourceBeads.length === 0) {
      Logger.debug(`[ConsolidationEngine] ${isMonth ? '当月' : '当年'}无应物 L${layer} 珠子，跳过${isMonth ? '月' : '年'}凝练`);
      return { processed: 0, [`${period}Beads`]: [] };
    }

    // 按 ownerId 分组
    const beadsByObject = {};
    for (const bead of sourceBeads) {
      const oid = bead.ownerId;
      if (!beadsByObject[oid]) beadsByObject[oid] = [];
      beadsByObject[oid].push(bead);
    }

    // 逐个应物聚合
    const results = [];
    for (const [objectId, beads] of Object.entries(beadsByObject)) {
      try {
        const hasActiveBead = beads.some(b => b.metadata?.isStaticInterval === false);
        const bead = await this._buildObjectPeriodBead(period, objectId, beads, year, month, gameId, saveId, hasActiveBead);
        if (bead) {
          await chronicleService.record(bead);
          results.push(bead.beadId);
        }
      } catch (e) {
        Logger.warn(`[ConsolidationEngine] 应物 ${objectId} ${isMonth ? '月' : '年'}凝练失败:`, e.message);
      }
    }

    Logger.info(`[ConsolidationEngine] 应物${isMonth ? '月' : '年'}凝练完成: ${results.length} 个应物`);
    return { processed: results.length, [`${period}Beads`]: results };
  },
  /**
   * 构建应物周期凝练珠（月/年）
   * @private
   */
  async _buildObjectPeriodBead(period, objectId, beads, year, month, gameId, saveId, hasActiveBead) {
    const isMonth = period === 'month';
    const obj = await (ObjectModel || require('../../models/object')).findOne({ gameId, objectId }).lean();
    const name = obj?.name || '无名应物';

    const intervalDays = beads.filter(b => b.metadata?.isStaticInterval)
      .reduce((sum, b) => sum + (b.metadata?.intervalDays || 0), 0);
    const activeCount = beads.filter(b => !b.metadata?.isStaticInterval).length;

    let summary;
    if (!hasActiveBead) {
      if (isMonth) {
        const firstInterval = beads.find(b => b.metadata?.isStaticInterval);
        const scene = firstInterval?.metadata?.finalSceneId || '某处';
        const owner = firstInterval?.metadata?.finalOwnerId || '无';
        summary = `${name}位于${scene}，归属${owner}，全月 ${intervalDays} 日无异动。`;
      } else {
        summary = `${name}全年静置 ${intervalDays} 日，无异动，归于沉寂。`;
      }
    } else {
      const activeSummaries = beads.filter(b => !b.metadata?.isStaticInterval).map(b => b.summary);
      const unit = isMonth ? '日' : '月';
      summary = `${name}${isMonth ? '当月' : '全年'}异动 ${activeCount} ${unit}：` + activeSummaries.join('；') + '。';
      const maxLen = isMonth ? 100 : 150;
      if (summary.length > maxLen) summary = summary.substring(0, maxLen - 3) + '...';
    }

    return {
      beadId: `chnv2_obj_${isMonth ? 'mon' : 'yr'}_${Date.now()}_${objectId}`,
      eventType: 'consolidated',
      ownerType: 'object',
      ownerId: objectId,
      gameId: gameId || '',
      saveId: saveId || '',
      layer: isMonth ? 3 : 4,
      layerType: isMonth ? 'month' : 'year',
      summary,
      spacetime: {
        year,
        month: isMonth ? month : null,
        day: null, hour: null, hourName: null, sceneId: null
      },
      metadata: {
        coldStorage: true,
        objectCondensed: true,
        isStaticInterval: !hasActiveBead,
        intervalDays,
        [`${isMonth ? 'day' : 'month'}BeadCount`]: activeCount,
        condensedFrom: beads.map(b => b.beadId || b.entryId)
      }
    };
  },
  // ★AICFG-G1（事4b 顺手项）：此处原有「移动辰珠凝练」孤儿 JSDoc（旧 :989-996，所属函数
  //   在本文件不存在，G0 §六-2 已登记）——已按令文挂到 consolidateObjectDay 头注保管（残片块）。

  __meta: { domain: 'F·应物六态双轨制（OBJ-CONS v1.0）', source: 'consolidationEngine.js#2260~3148', baseline: '662c9f79（W1 后体检版·3373 行）', batch: 'S3', methods: 16 }
};
