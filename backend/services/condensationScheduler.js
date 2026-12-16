/**
 * CondensationScheduler - 凝练调度器
 *
 * 替代 chronicleService.record() 中直接调用 condenserQueue.add() 的方式，
 * 成为统一的凝练事件调度入口。
 *
 * Phase A 核心模块 · 经济地基
 *
 * @module services/condensationScheduler
 */

const Logger = require('../utils/logger');
const SignatureGuard = require('./signatureGuard');
const QueueManager = require('./queueManager');

/**
 * ★P-2（2026-12-12 · 雷定音）：**background 档不凝练（零 AI）**。
 *
 * 规矩由来：`models/character.js:87-105` 三档表 —— core→hot/AI · important→warm/AI ·
 *   background→cold/**RULE 零 AI**；雷 2026-12-12 明确「background 的背景级别角色，不凝练」。
 *
 * 为什么是 SKIP 而不是改 track=RULE：
 *   `_handleConsolidateDay` 的 character 通用支（`condenserQueue.js:1183`）**只看层级不看轨道**，
 *   改 track 只换并发额度、引擎仍调 AI ⇒ 假接线（见 `INV-20261212-CONDENSEMAP` §三 G4）。
 *
 * ★只认**显式** `background`：`auto` 是"由 NPCImportanceEvaluator 推导"的占位值，
 *   四女主角（霓裳/银蕊/陆苍雪 = auto、林婉 = core）**一律不得误伤**。
 *   故这里**不**走 `getImportantNPCs()` 推导，只读原字段。
 */
const IMPORTANCE_TIER_TTL_MS = 5 * 60 * 1000;
const _importanceTierCache = new Map();   // characterId → { tier, at }


// 懒加载 saveStateService，避免循环依赖
let saveStateService = null;
function getSaveStateService() {
  if (!saveStateService) {
    saveStateService = require('./saveStateService');
  }
  return saveStateService;
}

// 懒加载 npcImportanceEvaluator
let npcImportanceEvaluator = null;
function getNpcImportanceEvaluator() {
  if (!npcImportanceEvaluator) {
    try {
      npcImportanceEvaluator = require('./npcImportanceEvaluator');
    } catch (e) {
      // 模块可能不存在，降级处理
      return null;
    }
  }
  return npcImportanceEvaluator;
}

// 懒加载模型
let models = null;
function getModels() {
  if (!models) {
    models = require('../models');
  }
  return models;
}

/**
 * 调度策略表
 * 基于 ownerType 和实体属性决定签名检查、队列级别、默认轨道
 */
const STRATEGY_TABLE = {
  player: {
    useSignatureGuard: false,  // SignatureGuard 当前仅支持 character/scene/object，player 签名配置待补充
    defaultQueueLevel: 'hot',
    defaultTrack: 'AI',
    description: '玩家角色必须热路径，不延迟'
  },
  character: {
    useSignatureGuard: true,
    defaultQueueLevel: 'warm',  // 默认warm，实际由重要性动态调整
    defaultTrack: 'AI',
    description: 'NPC角色，按重要性分级'
  },
  scene: {
    useSignatureGuard: true,
    defaultQueueLevel: 'warm',  // 默认warm，实际由depth调整
    defaultTrack: 'AI',
    description: '场景，按深度分级'
  },
  object: {
    useSignatureGuard: true,
    defaultQueueLevel: 'warm',  // 默认warm，实际由formType调整
    defaultTrack: 'AI',
    description: '应物，按形态分级'
  },
  faction: {
    useSignatureGuard: false,  // 势力无实体可签名（A 聚合式：faction=字符字段，GW-4 定音 2026-08-18）
    defaultQueueLevel: 'cold',
    defaultTrack: 'RULE',      // 观外零 AI 铁律：势力凝练走规则轨道（faction_month 结构化聚合）
    description: '势力，观外 P3 实装——势力月珠由 chronicleService.triggerMonthConsolidation 按 faction 分组聚合产出'
  },
  world: {
    useSignatureGuard: false,  // 世界事件无签名实体
    defaultQueueLevel: 'cold',
    defaultTrack: 'RULE',      // 观外零 AI 铁律：consolidateWorld 为纯规则引擎（consolidationEngine）
    description: '世界事件，观外 P3 实装——世界月珠跨月触发（triggerMonthConsolidation 路由 consolidate_month）'
  }
};

class CondensationScheduler {
  /**
   * 统一事件路由
   * @param {Object} event - 事件描述
   *   { event, bead, gameId, saveId, ownerType, ownerId, userId }
   * @returns {Object} { action, priority, track, signatureCheck }
   */
  /**
   * ★P-2（2026-12-12）：读角色的 importance 档位（**只读原字段，不做推导**）。
   * 非 character 返回 null（本批只管角色）；读失败按 null 放行（不静默降级为"跳过"）。
   * 5 分钟 TTL 缓存：day/month/year + bead_created 都会进 route，避免每珠一次查库。
   */
  static async _readImportanceTier(ownerType, ownerId, gameId, saveId) {
    if (ownerType !== 'character') return null;
    const key = String(ownerId || '');
    if (!key) return null;
    const hit = _importanceTierCache.get(key);
    if (hit && Date.now() - hit.at < IMPORTANCE_TIER_TTL_MS) return hit.tier;
    let tier = null;
    try {
      const entity = await this._fetchEntity(ownerType, ownerId, gameId, saveId);
      const raw = entity && entity.core && entity.core.worldConnection
        ? entity.core.worldConnection.importance
        : null;
      tier = String(raw || 'auto');
      _importanceTierCache.set(key, { tier, at: Date.now() });
    } catch (err) {
      Logger.warn(`[CondensationScheduler] 读取档位失败（按放行处理）: ${ownerId} ${err.message}`);
      return null;
    }
    return tier;
  }

  static async route(event) {
    const { bead, ownerType, ownerId, gameId, saveId, userId } = event;

    try {
      // 1. 确定调度策略
      const strategy = this._resolveStrategy(ownerType, ownerId, gameId, saveId);

      // ★★P-2（2026-12-12 雷定音）：background 档不凝练（零 AI）——在签名/分级之前拦。
      //   只认显式 background（auto 不拦）；探针固定 `凝练-跳过 原因=background`。
      const importanceTier = await this._readImportanceTier(ownerType, ownerId, gameId, saveId);
      if (importanceTier === 'background') {
        try {
          require('../utils/probeLogger').probe('凝练-跳过', `原因=background 角色=${ownerId} 档=background`);
        } catch (_) { /* 埋点静默 */ }
        Logger.info(`[CondensationScheduler] background 档不凝练: character/${ownerId}`);
        return { action: 'SKIP', reason: 'background_tier', importanceTier };
      }

      // 2. 签名检查（Phase A 核心）
      // GW-019（2026-08-18）：时间窗驱动的跨期路由（月/年凝练触发）跳过签名守卫——
      // 它查的是「实体是否变化」，而月/年凝练是「时间到了就该凝练」，
      // 实体没变不等于下层珠子不该归位（否则角色月珠会被守卫结构性拦死）。
      // 按事件名判定（三岗复审：layerType 判定过宽）。
      // ★★2026-11-15（雷裁甲案 · 缺陷实证见 `docs/世录/施工令/TD-20261115-SIGGUARD-DAY_签名守卫漏产日珠_缺陷回执.md`）：
      //   ★**`day_consolidation` 同样豁免签名守卫** ——
      //   ★实证（9856·陆苍雪 day-22）：签名缓存「**入队时更新**」（:131-139）且「**按 owner 不按 day**」，
      //     ⇒ 她的「归」珠（day-23·bead_created）先把签名刷进缓存，跨天触发（day-22）再算签名必同
      //     ⇒ 「签名未变，跳过凝练」⇒ 该日日珠**永远漏产**（`backend/logs/backend-20261115-daysec.log` 06:04:18）。
      //   ★与月/年同构：跨天触发是「天到了就该凝」；幂等本有 `_handleConsolidateDay` 的
      //     owner/day `findOne`（一日一 owner 一日珠）兜底——守卫在这里是第二道、且是坏的那道。
      //   ★原 GW-019 注「day_consolidation 保持守卫语义不变」**自今日起作废**（雷 2026-11-15 裁）。
      //   ★`bead_created`（event='bead_created'）**仍过守卫**——高频去重的本意保留，甲案只盖跨天触发。
      const isTimeWindowRoute = event.event === 'month_consolidation' || event.event === 'year_consolidation' || event.event === 'day_consolidation';
      // ★C2-2（T-07 · P1-20261021-C2 §一 C2-3）· 纯凝缩日（无 L1 珠、只有 trail）是**新的一类任务**：
      //   没有 L1 珠 ⇒ 签名守卫的"实体是否变化"会把它结构性地拦死 ⇒ 与月/年一样跳过签名检查。
      //   幂等不靠签名，靠 `_handleConsolidateDay` 的 owner/day `findOne`（一日一 owner 一日珠）。
      const isMoveCondensedOnly = !!(event.taskExtras && event.taskExtras.moveCondensedOnly === true);
      let check = null;
      if (strategy.useSignatureGuard && !isTimeWindowRoute && !isMoveCondensedOnly) {
        const entity = await this._fetchEntity(ownerType, ownerId, gameId, saveId);
        const cache = await this._getSignatureCache(saveId);

        if (entity) {
          check = SignatureGuard.check(ownerType, ownerId, entity, cache);

          if (!check.needsCondense) {
            Logger.info(`[CondensationScheduler] 签名未变，跳过凝练: ${ownerType}/${ownerId}`);
            // 记录跳过事件（用于观测台统计）
            await this._logSkippedCondensation(event, check);
            QueueManager.recordSignatureSkip();
            return { action: 'SKIP', reason: check.reason, signatureCheck: check };
          }

          // 签名变化，更新缓存
          if (check.signature) {
            cache[`${ownerType}_${ownerId}`] = {
              hash: check.signature.hash,
              updatedAt: new Date().toISOString(),
              version: check.signature.version
            };
            await this._saveSignatureCache(saveId, cache);
          }
        } else {
          Logger.warn(`[CondensationScheduler] 实体查询失败，跳过签名检查: ${ownerType}/${ownerId}`);
          // 降级：实体查询失败 → 跳过签名检查，直接入队
        }
      }

      // 3. 队列分级（Phase A 核心）
      const queueLevelBase = this._classifyQueueLevel(event, strategy, ownerType, ownerId, gameId, saveId);

      // ★P-2b（2026-12-12 雷定音）：**核心角色每日凝练、重要角色分批凝练，core 优先级高于 important**
      //   core      → hot（当天立刻跑，每日一次）
      //   important → warm（进 30s 批量档，与核心同一天数但成批处理 ⇒ 频率/优先级都低于核心）
      //   auto      → 保持策略默认（warm；不猜测）
      //   background→ 已在上面 SKIP（不凝）
      let queueLevel = queueLevelBase;
      if (ownerType === 'character' && (importanceTier === 'core' || importanceTier === 'important')) {
        queueLevel = importanceTier === 'core' ? 'hot' : 'warm';
        if (queueLevel !== queueLevelBase) {
          try {
            require('../utils/probeLogger').probe('队列-分级', `角色=${ownerId} 档=${importanceTier} 级别=${queueLevel} 原=${queueLevelBase}`);
          } catch (_) { /* 埋点静默 */ }
        }
      }

      // 4. 轨道选择（Phase A 占位，未来接入 TrackRouter）
      const track = strategy.defaultTrack;

      // 5. 入队（携带时间窗口，供 condenserQueue 查询日/月/年珠子）
      const queueTask = {
        type: this._mapToQueueType(bead?.layerType),
        gameId,
        saveId,
        ownerType,
        ownerId,
        userId,
        priority: queueLevel,
        track,
        signatureCheck: check || null,
        beadId: bead?.entryId || null,
        year: bead?.spacetime?.year ?? null,
        month: bead?.spacetime?.month ?? null,
        day: bead?.spacetime?.day ?? null,
        // ★C2-2：任务附加字段原样透传（当前唯一消费者 = `moveCondensedOnly` + `moveCondensedSnapshot`；
        //   `_handleConsolidateDay` 已有分支，不重写）。只认**显式** taskExtras，不自动加键。
        ...(event.taskExtras && typeof event.taskExtras === 'object' ? event.taskExtras : {})
      };

      QueueManager.add(queueTask);

      Logger.debug(`[CondensationScheduler] 已入队: ${ownerType}/${ownerId} → ${queueLevel}队列/${track}轨道`);

      return { action: 'ENQUEUE', priority: queueLevel, track, signatureCheck: check, ...(importanceTier ? { importanceTier } : {}) };

    } catch (err) {
      // 降级策略：调度器失效 → 直接入队（不丢失凝练）
      Logger.error(`[CondensationScheduler] 调度异常 ${ownerType}/${ownerId}:`, err.message);
      Logger.info(`[CondensationScheduler] 降级：直接入队 ${ownerType}/${ownerId}`);

      // 降级入队（三岗复审 2026-08-18：track 按策略表取，不硬编码 AI——world/faction 降级不该挤占 AI 轨额度）
      const degradedTrack = (STRATEGY_TABLE[ownerType]?.defaultTrack) || 'AI';
      QueueManager.add({
        type: this._mapToQueueType(bead?.layerType),
        gameId,
        saveId,
        ownerType,
        ownerId,
        userId,
        priority: 'warm',
        track: degradedTrack,
        signatureCheck: null,
        beadId: bead?.entryId || null,
        // ★C2-2：降级入队同样不能丢 `moveCondensedOnly`（否则纯凝缩日静默不产珠）
        ...(event.taskExtras && typeof event.taskExtras === 'object' ? event.taskExtras : {}),
        _degraded: true,
        _degradeReason: err.message
      });

      return { action: 'ENQUEUE_DEGRADED', priority: 'warm', track: degradedTrack, error: err.message };
    }
  }

  /**
   * 解析调度策略
   */
  static _resolveStrategy(ownerType, ownerId, gameId, saveId) {
    const base = STRATEGY_TABLE[ownerType] || {
      useSignatureGuard: false,
      defaultQueueLevel: 'cold',
      defaultTrack: 'AI'
    };

    return { ...base, ownerType, ownerId };
  }

  /**
   * 获取实体数据
   */
  static async _fetchEntity(ownerType, ownerId, gameId, saveId) {
    try {
      const Models = getModels();

      switch (ownerType) {
        case 'player': {
          // V3全局化后，玩家角色在 UserSave.data.userCharacter
          const sss = getSaveStateService();
          if (sss && sss.getCharacterState) {
            const state = await sss.getCharacterState(saveId, ownerId);
            if (state) return state;
          }
          // 降级：直接查 UserSave
          const save = await Models.UserSave.findById(saveId).lean();
          return save?.data?.userCharacter || null;
        }

        case 'character': {
          // 先查存档级状态，再查全局角色
          const sss = getSaveStateService();
          if (sss && sss.getCharacterState) {
            const state = await sss.getCharacterState(saveId, ownerId);
            if (state) {
              // 合并全局角色数据
              const char = await Models.Character.findOne({ gameId, characterId: ownerId }).lean();
              return { ...char, ...state, _source: 'merged' };
            }
          }
          return await Models.Character.findOne({ gameId, characterId: ownerId }).lean();
        }

        case 'scene': {
          return await Models.Scene.findOne({ gameId, sceneId: ownerId }).lean();
        }

        case 'object': {
          // 先查存档级实例，再查全局应物
          const sss = getSaveStateService();
          if (sss && sss.getObjectInstance) {
            const instance = await sss.getObjectInstance(saveId, ownerId);
            if (instance) {
              const obj = await Models.Object.findOne({ gameId, objectId: ownerId }).lean();
              return { ...obj, ...instance, _source: 'merged' };
            }
          }
          return await Models.Object.findOne({ gameId, objectId: ownerId }).lean();
        }

        default:
          return null;
      }
    } catch (err) {
      Logger.error(`[CondensationScheduler] 获取实体失败 ${ownerType}/${ownerId}:`, err.message);
      return null;
    }
  }

  /**
   * 获取签名缓存
   */
  static async _getSignatureCache(saveId) {
    try {
      const sss = getSaveStateService();
      if (sss && sss.getSignatureCache) {
        return await sss.getSignatureCache(saveId);
      }
      // 降级：直接查 UserSave
      const Models = getModels();
      const save = await Models.UserSave.findById(saveId).lean();
      return save?.data?.signatureCache || {};
    } catch (err) {
      Logger.error(`[CondensationScheduler] 读取签名缓存失败:`, err.message);
      return {}; // 降级：视为无缓存
    }
  }

  /**
   * 保存签名缓存
   */
  static async _saveSignatureCache(saveId, cache) {
    try {
      const sss = getSaveStateService();
      if (sss && sss.setSignatureCache) {
        return await sss.setSignatureCache(saveId, cache);
      }
      // 降级：直接写 UserSave（理论上不应走到这里；若走到，说明 SaveStateService 未正常加载，记录治理警告）
      Logger.warn('[CondensationScheduler] 签名缓存写入降级到直接 UserSave，请检查 SaveStateService 是否可用');
      const Models = getModels();
      const save = await Models.UserSave.findById(saveId);
      if (save) {
        save.data = save.data || {};
        save.data.signatureCache = cache;
        await save.save();
      }
    } catch (err) {
      Logger.error(`[CondensationScheduler] 保存签名缓存失败:`, err.message);
      // 不抛异常，降级处理
    }
  }

  /**
   * 队列分级
   * 基于策略 + 实体属性动态调整
   */
  static _classifyQueueLevel(event, strategy, ownerType, ownerId, gameId, saveId) {
    let level = strategy.defaultQueueLevel;

    // 玩家角色：始终 hot
    if (ownerType === 'player') {
      return 'hot';
    }

    // NPC角色：按重要性分级
    if (ownerType === 'character') {
      // 【GW-20260817-010 B方案】importance 等级消费接口已就绪：
      //   character.core.worldConnection.importance（core/important/background/auto）
      //   - core → hot / important → warm / background → cold（55号会典 §2.3）
      //   - background → RULE 轨（55号会典 §4.3，trackRouter.isRuleEligible 已预留）
      // TODO: 接入 NPCImportanceEvaluator.getImportanceLevel() 动态分级——
      //   Phase A 简化：先走默认warm，后续扩展（A方案合成 + 队列/轨道落地）
      // 如果 bead 有 experienceMeta.isCoreMoment，则提升为 hot
      if (event.bead?.experienceMeta?.isCoreMoment) {
        return 'hot';
      }
    }

    // 场景：按深度分级
    if (ownerType === 'scene') {
      // 大区域(depth ≤ 4) → hot，小区域(depth ≥ 5) → warm
      // 实际深度需要异步查询，这里简化处理
      // TODO: 缓存场景depth信息
      if (event.bead?.spacetime?.sceneId) {
        // 有场景信息，默认warm
        level = 'warm';
      }
    }

    // 应物：按形态分级
    if (ownerType === 'object') {
      // tangible → warm, intangible → cold
      // 实际formType需要异步查询，这里简化
      level = 'warm';
    }

    return level;
  }

  /**
   * 映射珠子层级到队列类型
   */
  static _mapToQueueType(layerType) {
    const mapping = {
      'hour': 'consolidate_day',
      'day': 'consolidate_month',
      'month': 'consolidate_year',
      'year': 'consolidate_era'
    };
    return mapping[layerType] || 'consolidate_day';
  }

  /**
   * 记录跳过事件（用于观测台统计）
   * 写入 ChronicleV2 作为系统事件
   */
  static async _logSkippedCondensation(event, check) {
    try {
      const Models = getModels();
      await Models.ChronicleV2.create({
        entryId: `skip_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        gameId: event.gameId,
        saveId: event.saveId,
        layer: 0,
        layerType: 'system',
        spacetime: event.bead?.spacetime || {},
        ownerType: event.ownerType,
        ownerId: event.ownerId,
        eventType: 'scheduler_skip',
        summary: `签名守卫跳过: ${check.reason}`,
        metadata: {
          _signatureCheck: {
            skipped: true,
            oldHash: check.oldHash,
            newHash: check.newHash,
            diffFields: check.diffFields || []
          }
        },
        createdAt: new Date()
      });
    } catch (err) {
      // 日志写入失败不影响主流程
      Logger.debug(`[CondensationScheduler] 跳过日志写入失败:`, err.message);
    }
  }
}

module.exports = CondensationScheduler;
