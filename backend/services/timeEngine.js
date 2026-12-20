const Logger = require('../utils/logger');
const { CalendarConfig } = require('../models');
const celestialEngine = require('./celestialEngine');
const chronicleService = require('./chronicleService');
const WorldHeartbeatScheduler = require('./worldHeartbeatScheduler');
const config = require('../config');
const { normalizeGameTime, isValidChenIndex } = require('../utils/timeNormalizer');
const { TIME_HIERARCHY } = require('../config/time-hierarchy');
const { Character } = require('../models');
const ScheduleService = require('./scheduleService');
const { probe } = require('../utils/probeLogger');
const xiangshuShadow = require('./xiangshuShadow');

/**
 * 时间推进引擎（皇极历 v1.1.0）
 * 管理游戏内时间的流逝、跨天/跨月/跨年计算
 * 每推进一个时辰自动推导天象、检测主卦变化、写入 Chronicle
 */
class TimeEngine {
  // 基础时间消耗配置（提取为静态属性，供 getMoveTimeCost 引用）
  static _baseCosts = {
    dialogue: 1,      // 对话一轮
    move: 1,          // 场景移动（默认，实际由 Scene.timeCost 决定）
    wait: 1,          // 等待（玩家指定）
    rest: 4           // 休息（半天）
  };
  /**
   * 推进时间
   * @param {Object} saveData - 存档数据
   * @param {Number} hours - 推进的时辰数
   * @param {Object} options - 可选参数
   * @param {Boolean} options.registerSnapshot - 是否在推进后注册位置快照（默认 false）
   * @param {mongoose.ClientSession} options.session - MongoDB 事务 session（B11）
   * @returns {Object} ★**2026-09-21 更正**（原 JSDoc 漏字段且漏标语义，实测 `:333` 为准）：
   *   `{ gameTime, crossedHours, celestial, celestialChanges, heartbeatEvents }`
   *   · `celestial` —— ★是**推进前**的天象旧值（`:333` 逐字 `celestial: oldCelestial`），**不是推进后的**；
   *     要"推进后的天象"须看 `celestialChanges` 或另行查询。
   *   · `heartbeatEvents` —— ★原 JSDoc **漏写**（`heartbeatBatch`，供心跳批处理）。
   */
  /** ★M18-FIX2 G-1：advance 落库的 worldState 叶子集合（白名单；禁入 6 键永不入内）。
   *  @param {Object} worldState @param {Object} gameTime @returns {Object}
   */
  static _buildWorldStateLeafSet(worldState, gameTime) {
    return {
      'data.worldState.gameTime': gameTime,
      'data.worldState.qiField': worldState.qiField,
      'data.worldState.celestial': worldState.celestial,
      'data.worldState.weather': worldState.weather,
      'data.worldState.currentWeather': worldState.currentWeather,
      'data.worldState.catastropheState': worldState.catastropheState,
      'data.worldState.region': worldState.region
    };
  }

  static async advance(saveData, hours = 1, options = {}) {
    const worldState = saveData.worldState || {};
    // ARC-01: 归一化 gameTime，补全 origin/epoch/cycle/era 默认值
    const gameTime = normalizeGameTime(worldState.gameTime);
    // I2b-OLDBUG3-F4：未知辰（null）不冒充子时；此函数必须从某辰推进，显式从子初 0 起步并留 warn。
    // 真子时 raw hour=0 原样保留；第 1 次循环后照常到丑位 1。
    if (gameTime.hour === null) {
      Logger.warn('[TimeEngine] gameTime.hour 缺失/非法（十二辰 0..11）：推进自子初起算，原值不回填。');
      gameTime.hour = 0;
    }
    worldState.gameTime = gameTime;
    const session = options.session || null;
    // ★C-4（INV-20260929-CELWRITE §5.2·2026-09-29 T0 批·零行为变化）：本键**读 `config.features`·不读 `options`**——
    //   `options.useBatchWrite` **不被本函数读取**（调用点 `scripts/test-clean-save-celestial.js:146` 传的
    //   `{ useBatchWrite: false }` 因此**静默无效**·两支都写库）；★语义不许在此顺手改（认 options = 行为变更·须另令）。
    const useBatchWrite = config.features.timeEngineBatchWrite !== false;

    // ═══════════════════════════════════════════
    // 【B2-5】worldState 扩展字段初始化（旧存档兼容）
    // ═══════════════════════════════════════════
    if (!worldState.qiField) {
      worldState.qiField = {
        lastConcentration: 50,
        currentConcentration: 50,
        trend: 'stable',
        threshold: 'balanced',
        lastChangeAt: new Date(),
        changeHistory: []
      };
    }
    if (!worldState.catastropheState) {
      worldState.catastropheState = {
        activeCatastrophes: [],
        lastCatastropheAt: null,
        catastropheCount: 0
      };
    }
    // 确保 saveData.worldState 引用同步（Mixed类型需显式赋值触发脏标记）
    saveData.worldState = worldState;

    // 加载历法配置
    const calendar = await this.getCalendar(saveData.gameId);
    const hoursPerDay = calendar?.timeUnits?.hour?.hoursPerDay || 12;
    const daysPerMonth = calendar?.timeUnits?.month?.daysPerMonth || 30;
    const monthsPerYear = calendar?.timeUnits?.month?.months?.length || 12;
    // 2026-09-02 雷定音乙案（B-1 除险）：flat=平铺绝对年（跨年仅 year++·不进高位）；
    // layered=皇极经世分层进位（_carryHighLayers）——甲案远期，启用前全链须先改造（历法专项）
    const timeMode = calendar?.timeMode || 'flat';

    // ── 新增：解析地区路径 ──
    const regionPath = this._resolveRegionPath(worldState);

    // ACT-B: 确保 region 可被心跳检测器读取（QiTideSensor / CatastropheDetector）
    worldState.region = worldState.region || regionPath.join('/');

    // ── 新增：获取旧天象作为比对基准 ──
    let oldCelestial = worldState.celestial || null;
    let oldTrigram = oldCelestial?.composite?.trigram || null;

    // ── 新增：统计本次天象变化次数 ──
    let celestialChanges = 0;

    const crossedHours = [];
    let remaining = hours;

    // B11: 批量收集天象变化与心跳任务，循环结束后统一写入
    const celestialChangesBatch = [];
    const heartbeatBatch = [];

    const fastForward = hours > 3;
    if (fastForward) {
      Logger.info(`${LOG_PREFIX} 快进模式: ${hours}辰，势力/天灾检测将跳步`);
    }
    let stepIndex = 0;
    const totalSteps = hours;

    while (remaining > 0) {
      stepIndex++;
      gameTime.hour++;
      gameTime.elapsedHours = (gameTime.elapsedHours || 0) + 1;

      // 跨天
      if (gameTime.hour >= hoursPerDay) {
        gameTime.hour = 0;
        gameTime.day++;
        crossedHours.push({ type: 'day', day: gameTime.day });
      }

      // 跨月
      if (gameTime.day > daysPerMonth) {
        gameTime.day = 1;
        gameTime.month++;
        crossedHours.push({ type: 'month', month: gameTime.month });
      }

      // 跨年（月份循环）
      if (gameTime.month > monthsPerYear) {
        gameTime.month = 1;
        gameTime.year++;
        crossedHours.push({ type: 'year', year: gameTime.year });

        // ARC-01: 高阶层级进位（乙案闸：仅 layered 模式——flat 平铺年下此进位会把 1,270,000 归零，B-1 地雷）
        if (timeMode === 'layered') {
          this._carryHighLayers(gameTime, crossedHours);
        }
      }

      crossedHours.push({ type: 'hour', hour: gameTime.hour });
      remaining--;

      // ═══════════════════════════════════════════
      // 【新增】每辰推导天象
      // ═══════════════════════════════════════════
      try {
        const celestialGameTime = this._buildGameTimeForCelestial(gameTime, worldState, oldCelestial);
        const newCelestial = celestialEngine.deriveCurrentCelestial(
          celestialGameTime,
          regionPath
        );
        const newTrigram = newCelestial.composite.trigram;

        // 主卦变化检测 —— 收集到批量队列，循环结束后统一写入
        if (oldTrigram !== null && oldTrigram !== newTrigram) {
          celestialChanges++;
          if (useBatchWrite) {
            celestialChangesBatch.push({
              saveData,
              gameTime: { ...gameTime },
              oldTrigram,
              newTrigram,
              newCelestial
            });
          } else {
            // 降级：逐条写入（非阻塞）
            this._recordCelestialChange(
              saveData,
              { ...gameTime },
              oldTrigram,
              newTrigram,
              newCelestial
            );
          }
        }

        // 更新比对基准 & 存入 worldState（供下一辰状态机读取天气）
        oldCelestial = newCelestial;
        oldTrigram = newTrigram;
        worldState.celestial = newCelestial;

        // P2-3: 同步 weather / currentWeather，避免 worldState.weather 成为僵尸字段
        const dayLayer = newCelestial?.layers?.day || {};
        worldState.weather = dayLayer.weather || '';
        worldState.currentWeather = dayLayer.weatherCode || '';

        // ═══════════════════════════════════════════
        // 【B2-4】每辰心跳调度（灵气/势力/天灾）
        // ═══════════════════════════════════════════
        try {
          if (useBatchWrite) {
            const tasks = await this._collectHeartbeatTasks(
              saveData,
              worldState,
              newCelestial,
              { ...gameTime },
              { fastForward, stepIndex: stepIndex - 1, totalSteps }
            );
            if (tasks.length > 0) {
              heartbeatBatch.push(...tasks);
            }
          } else {
            // 降级：逐条写入（非阻塞），同时收集已写入任务供上层使用
            const tasks = await this._scheduleHeartbeat(
              saveData,
              worldState,
              newCelestial,
              { ...gameTime },
              { fastForward, stepIndex: stepIndex - 1, totalSteps }
            );
            if (tasks && tasks.length > 0) {
              heartbeatBatch.push(...tasks);
            }
          }
        } catch (heartbeatErr) {
          Logger.warn(`${LOG_PREFIX} [Heartbeat] 辰级心跳调度异常:`, heartbeatErr.message);
          // 异常不阻塞时间推进
        }
      } catch (celestialErr) {
        Logger.warn(`${LOG_PREFIX} [Celestial] 天象推导异常，使用 fallback:`, celestialErr.message);
        // 保持旧天象不变，不触发 Chronicle
      }
    }

    // ═══════════════════════════════════════════
    // B11: 批量写入阶段（循环结束后统一写入）
    // ═══════════════════════════════════════════
    if (useBatchWrite) {
      // 1. 批量写入天象变化
      if (celestialChangesBatch.length > 0) {
        try {
          const celestialBeads = celestialChangesBatch.map(change =>
            this._buildCelestialBeadPayload(change)
          );
          await chronicleService.recordBatch(celestialBeads, { session });
          Logger.info(`${LOG_PREFIX} 批量写入天象变化: ${celestialBeads.length} 颗`);
        } catch (e) {
          Logger.error(`${LOG_PREFIX} 批量天象变化写入失败:`, e.message);
          // 降级：逐条写入（非阻塞）
          for (const change of celestialChangesBatch) {
            // _recordCelestialChange 为同步方法且内部已 try-catch，直接调用即可
            this._recordCelestialChange(
              change.saveData,
              change.gameTime,
              change.oldTrigram,
              change.newTrigram,
              change.newCelestial
            );
          }
        }
      }

      // 2. 批量写入心跳事件
      if (heartbeatBatch.length > 0) {
        try {
          const heartbeatBeads = heartbeatBatch.map(task =>
            this._buildHeartbeatBeadPayload(task, saveData, gameTime)
          );
          await chronicleService.recordBatch(heartbeatBeads, { session });
          Logger.info(`${LOG_PREFIX} 批量写入心跳事件: ${heartbeatBeads.length} 颗`);
        } catch (e) {
          Logger.error(`${LOG_PREFIX} 批量心跳写入失败:`, e.message);
          // 降级：按原任务方式逐条写入（非阻塞）
          for (const task of heartbeatBatch) {
            chronicleService.recordWorldEvent({
              gameId: saveData.gameId,
              saveId: saveData.saveId || saveData._id,
              type: task.eventType,
              summary: task.payload?.narrative?.title || task.payload?.narrative?.summary || task.payload?.narrative?.template || `${task.eventType} 事件`,
              spacetime: task.spacetime,
              metadata: task.metadata,
              source: 'system',
              narrativeContext: { severity: task.payload?.narrative?.severity || 'minor' }
            }).catch(err => {
              Logger.warn(`${LOG_PREFIX} 降级心跳写入失败:`, err.message);
            });
          }
        }
      }
    }

    // TD-20260703-01: 按日程更新角色实时位置
    let characterMovements = [];
    let presenceEntries = [];   // ★M18-FIX2：advance 合并写用（persist=false 由本函数返回）
    try {
      const locationResult = await this._updateCharacterLocationsBySchedule({
        gameId: saveData.gameId,
        saveId: saveData.saveId || saveData._id,
        gameTime,
        fastForward,
        persist: false   // ★M18-FIX2：呼吸写合并到 advance 自持久的那 1 次 updateOne
      });
      characterMovements = locationResult.moved || [];
      presenceEntries = locationResult.presenceEntries || [];

      if (characterMovements.length > 0) {
        heartbeatBatch.push({
          eventType: 'characterMoved',
          spacetime: {
            gameId: saveData.gameId,
            saveId: saveData.saveId || saveData._id,
            ...gameTime
          },
          metadata: {
            count: characterMovements.length,
            movements: characterMovements
          },
          payload: {
            narrative: {
              template: `有 ${characterMovements.length} 位角色移动到新位置`,
              severity: 'minor'
            }
          }
        });
      }
    } catch (locErr) {
      Logger.warn(`${LOG_PREFIX} [Location] 角色位置更新异常:`, locErr.message);
    }

    // ═══════════════════════════════════════════════════════════════════
    // ★TD-20261106-ACTION-DOMAIN-P0 P1-2 / P3-5：行动域结算（全仓**唯一**埋点）
    //
    // 令 §一 P1-2 + §二 P3-5：**仍只此一处**——
    //   · `shadowSettle`（P1 影子·**只读**）→ 保留，作观测（探针 `行动域-影子`）；
    //   · `settleAndPersist`（P3 **落地**）→ 写 `actions.status`/`metadata.arrivedSceneId` + 终局落**行动珠**；
    //     ★**不写 save**（usersaves/characters/characterschedules 一字不动）；★不动 return/gameTime/saveData。
    //   · try/catch 包裹 + 双保险（两个函数内也各自吞）⇒ 行动域故障**绝不拖垮时推进**，失败静默（只留 Logger.warn/探针）。
    // ★回滚方式：删掉本 try/catch 块（或只删 `settleAndPersist` 那两行）+ `scripts/action-p3-clean.js`；
    //   无 env 开关、无配置项。
    // ★位置：`_updateCharacterLocationsBySchedule`（按日程重算位置/人锚）**之后**——位置已算完再结算。
    //   ★诚实口径（P0 实读）：本辰的人锚 `presenceScene` 要到 advance **末尾**（`persistSaveId` 合并写）
    //     才落库 ⇒ 影子此刻读到的"实到"是**上一辰落库值**（影子只照实读库，不推算）。
    //   ★P3 落地不读"实到"，只按**辰刻度**判到达并写"应到场景"（`metadata.arrivedSceneId`），故不受此限。
    // ═══════════════════════════════════════════════════════════════════
    try {
      const ActionDomainService = require('./actionDomainService');
      // ① P1 影子（只读·保留观测）
      await ActionDomainService.shadowSettle({
        saveId: saveData.saveId || saveData._id,
        gameTime
      });
      // ② P3 结算落地（写 actions + 终局行动珠；★不写 save）
      await ActionDomainService.settleAndPersist({
        saveId: saveData.saveId || saveData._id,
        gameTime
      });
    } catch (_) { /* 行动域异常一律静默：不许拖垮时推进 */ }

    // 在返回前，如果 options.registerSnapshot 为 true，注册位置快照
    if (options.registerSnapshot) {
      try {
        const WorldLocationService = require('./worldLocationService');
        const NPCImportanceEvaluator = require('./npcImportanceEvaluator');

        const gameId = saveData.gameId;
        const saveId = saveData.saveId || saveData._id;

        // 获取重要 NPC 列表
        const importantNPCs = await NPCImportanceEvaluator.getImportantNPCs(gameId, saveId);
        if (importantNPCs.length > 0) {
          const locations = await WorldLocationService.queryLocations(
            importantNPCs,
            { gameId, saveId, gameTime, entityType: 'character' }
          );
          await WorldLocationService.registerSnapshot({ gameId, saveId, gameTime, locations });
        }
      } catch (snapshotErr) {
        Logger.warn(`${LOG_PREFIX} [Snapshot] 位置快照注册失败:`, snapshotErr.message);
        // 异常不阻塞时间推进
      }
    }

    // ★M18-FIX2 G-1（乙方案·谁写谁负责）：advance 自持久它对 worldState 的写（不再靠调用方整档写）
    //   ★落库点：worldState 写完成(:185)、gameTime 原地 mutate、心跳珠批(:235/:259)、位置(:285)之后 ⇒ 此处。
    //   ★禁入 6 键：currentLocation / triggeredMainEvents / locationHistory / currentChapter / runtimeState / positionTrail
    //     —— 这些有值但 advance 不写；塞进来会覆盖别处刚写的值（同型病）。
    //   ★与呼吸写合并：presenceEntries 已由 _updateCharacterLocationsBySchedule({persist:false}) 返回。
    const persistSaveId = saveData.saveId || saveData._id;
    if (!persistSaveId) {
      try {
        require('../utils/probeLogger').probe('人锚-写入', '源=呼吸 角色=- 场景=- 结果=skip 原因=no_saveId(advance)');
      } catch (_) { /* 埋点静默 */ }
    } else {
      try {
        const { UserSave } = require('../models');
        const CharacterAnchorService = require('./characterAnchorService');
        const presenceBuilt = CharacterAnchorService.buildPresenceSet(presenceEntries);
        const worldStateLeafSet = TimeEngine._buildWorldStateLeafSet(worldState, gameTime);
        const $set = { ...worldStateLeafSet, ...presenceBuilt.$set };
        const upRes = await UserSave.updateOne({ _id: persistSaveId }, { $set }, session ? { session } : undefined);
        const matched = Number((upRes && upRes.matchedCount) || 0);
        const modified = Number((upRes && upRes.modifiedCount) || 0);
        Logger.info(`[Advance] 落 worldState 叶子=${Object.keys(worldStateLeafSet).length} 键=${Object.keys(worldStateLeafSet).map(k => k.replace('data.worldState.', '')).join(',')} presence=${presenceBuilt.ok.length} 命中=${matched} 改=${modified}`);
        if (presenceBuilt.ok.length) {
          await CharacterAnchorService.probePresenceWrite({
            saveId: persistSaveId, source: '呼吸',
            ok: presenceBuilt.ok, skipped: presenceBuilt.skipped, matched, modified
          });
        }
      } catch (persistErr) {
        Logger.warn('[Advance] 自持久失败（不阻断时间推进返回）:', persistErr.message);
      }
    }

    return { gameTime, crossedHours, celestial: oldCelestial, celestialChanges, heartbeatEvents: heartbeatBatch };
  }

  /**
   * ARC-01: 高阶层级进位（年→世→运→会→元）
   * @private
   * @param {Object} gameTime - 已归一化的 gameTime（会被修改）
   * @param {Array} crossedHours - 进位事件数组
   */
  static _carryHighLayers(gameTime, crossedHours) {
    if (gameTime.year <= TIME_HIERARCHY.YEARS_PER_ERA) return;

    const fromEra = gameTime.era;
    gameTime.year = 1;
    gameTime.era++;
    crossedHours.push({ type: 'era', from: fromEra, to: gameTime.era });

    if (gameTime.era <= TIME_HIERARCHY.ERA_PER_CYCLE) return;

    const fromCycle = gameTime.cycle;
    gameTime.era = 1;
    gameTime.cycle++;
    crossedHours.push({ type: 'cycle', from: fromCycle, to: gameTime.cycle });

    if (gameTime.cycle <= TIME_HIERARCHY.CYCLE_PER_EPOCH) return;

    const fromEpoch = gameTime.epoch;
    gameTime.cycle = 1;
    gameTime.epoch++;
    crossedHours.push({ type: 'epoch', from: fromEpoch, to: gameTime.epoch });

    if (gameTime.epoch <= TIME_HIERARCHY.EPOCH_PER_ORIGIN) return;

    const fromOrigin = gameTime.origin;
    gameTime.epoch = 1;
    gameTime.origin++;
    crossedHours.push({ type: 'origin', from: fromOrigin, to: gameTime.origin });
  }

  /**
   * TD-20260703-01: 按日程批量更新角色实时位置
   * @private
   * @param {Object} params
   * @param {string} params.gameId
   * @param {string|null} params.saveId
   * @param {Object} params.gameTime - 当前游戏时间
   * @param {boolean} params.fastForward - 是否快进模式
   * @returns {Promise<Object>} { moved: Array }
   */
  static async _updateCharacterLocationsBySchedule({ gameId, saveId, gameTime, fastForward = false, persist = true }) {
    if (!gameId || !gameTime) {
      return { moved: [] };
    }

    try {
      // 仅查询有 gameId 关联的角色，避免全表扫描
      const characters = await Character.find({ gameId }).lean();
      if (!characters || characters.length === 0) {
        return { moved: [] };
      }

      // 批量查询每个角色的有效日程（优先级栈：creatorLock > special > relationship > base）
      const schedules = await ScheduleService.querySchedules(
        characters.map(c => c._id),
        gameId,
        saveId,
        gameTime,
        null,
        []
      );

      // 预加载游戏下所有场景，用于抽象路径 → sceneId 解析
      // ★映射实现只此一份（`utils/sceneLocationNormalizer`）：本处只负责**取数**，不再内联后缀表
      const Scene = require('../models/scene');
      const scenes = await Scene.find({ gameId }).lean();
      const Normalizer = require('../utils/sceneLocationNormalizer');
      const sceneIndex = Normalizer.buildIndex(scenes);

      const resolveLocation = (location) => Normalizer.resolveLocation(location, sceneIndex).sceneId;

      // 检查 location 是否被归一（用于 unresolved 判断）
      const isResolvedBySuffixMap = (location) => {
        if (!location) return false;
        return ['sceneId', 'sceneId-prefix', 'suffix', 'sceneName'].includes(
          Normalizer.resolveLocation(location, sceneIndex).via
        );
      };

      const bulkOps = [];
      const presenceEntries = [];   // ★M18-3：人锚（本辰结算结果；与账D同一轮）
      const moved = [];
      const unresolved = [];

      for (let i = 0; i < characters.length; i++) {
        const character = characters[i];
        const schedule = schedules[i];
        if (!schedule) continue;

        const rawLocation = schedule.location || '';
        const sceneId = resolveLocation(rawLocation);
        // ★M18-3：本辰该在的 sceneId（已在手·零额外查询）；空场景由 helper 跳过
        presenceEntries.push({ characterId: character._id, name: character.name, sceneId });
        const activity = schedule.activity || '';

        const oldLocation = character.runtimeState?.currentLocation || '';
        const oldActivity = character.runtimeState?.currentActivity || '';

        bulkOps.push({
          updateOne: {
            filter: { _id: character._id },
            update: {
              $set: {
                'runtimeState.currentLocation': sceneId,
                'runtimeState.currentActivity': activity,
                'runtimeState.currentHour': gameTime.hour
              }
            }
          }
        });

        if (sceneId !== oldLocation || activity !== oldActivity) {
          moved.push({
            characterId: character._id,
            name: character.name,
            fromLocation: oldLocation,
            toLocation: sceneId,
            activity,
            source: schedule.source
          });
        }

        if (rawLocation && !isResolvedBySuffixMap(rawLocation) && !rawLocation.startsWith('sceneId:')) {
          unresolved.push({ characterId: character._id, location: rawLocation });
        }
      }

      if (bulkOps.length > 0) {
        await Character.bulkWrite(bulkOps);
      }
      // ★M18-3：人锚写入（每辰仅 1 次 UserSave.updateOne，多 dot-path；不新增一轮）
      // ★M-2（M18-FIX2）：persist=false ⇒ 只返回 presenceEntries，由 advance 合并写；默认 true 维持现状（直调测试绿）
      if (persist) {
        await require('./characterAnchorService').writePresenceAnchors({ saveId, entries: presenceEntries, source: '呼吸' });
      }

      if (unresolved.length > 0) {
        Logger.warn(
          `${LOG_PREFIX} [Location] 部分日程位置未解析到 sceneId:`,
          unresolved.slice(0, 5)
        );
      }

      Logger.info(`${LOG_PREFIX} [Location] 已更新 ${bulkOps.length} 个角色位置（快进=${fastForward}）`);
      return { moved, presenceEntries };
    } catch (error) {
      Logger.error(`${LOG_PREFIX} [Location] 按日程更新角色位置失败:`, error.message);
      throw error;
    }
  }

  /**
   * 格式化游戏时间显示
   * ARC-01: 支持 8 维高阶层级显示
   */
  static formatGameTime(gameTime, calendar) {
    if (!gameTime || !calendar) return '未知时间';

    const { origin, epoch, cycle, era, year, month, day, hour } = gameTime;
    const monthData = calendar.timeUnits?.month?.months?.[month - 1];
    const hourData = calendar.timeUnits?.hour?.hours?.[hour];

    const parts = [];
    if (calendar.calendarName) parts.push(calendar.calendarName);

    // ARC-01: 仅当高阶层级 > 1 时显示，避免默认值噪音
    if (origin > 1) parts.push(`第${origin}元`);
    if (epoch > 1) parts.push(`第${epoch}会`);
    if (cycle > 1) parts.push(`第${cycle}运`);
    if (era > 1) parts.push(`第${era}世`);

    if (year) parts.push(`${year}年`);
    if (monthData) parts.push(monthData.name);
    if (day) parts.push(`${day}日`);
    if (hourData) parts.push(hourData.name);

    return parts.join('') || '未知时间';
  }

  /**
   * 获取当前时辰氛围（HJVP2.2 合成制·雷定音 A 案 2026-08-29，推翻 HJVP2.1 X3 升位序）
   * 语义四层（TD-HJVP22 语义定音表）：两轴各表、合成一景——替换序（升位/旧序）皆错，两值本不该互替。
   *   ① override 独占：场景对特定时辰点名 ⇒ 整句独占（不合成、不 trim、不改标点——设计师完整陈述）；
   *   ② 双轴合成：地利（scene.hourlyAtmosphere.default）+ 天时（历法该时辰 atmosphere）皆非空
   *      ⇒ 「{地利}；此刻{天时}」（全角分号紧贴「此刻」，逐字固定保 grep 可对账）；
   *   ③ 单轴非空 ⇒ 用之（地利/天时原样）；④ 双空 ⇒ ''。
   * 两轴入合成前各自 trim()，trim 后为空视同空轴（与 verify_mongo_scene_month.js 空值口径对齐）。
   * override 双形守卫（M2）：mongoose Map 有 .get，lean() 普通对象直取键——照 map-window.js 双形先例，
   * 单形 .get 守卫在 lean 面下 override 整体失明（隐形回归必防）。
   * 历史存照：HJVP2.1 X3 定谳 tmp/wb-plan/82-地道施工-HJVP21.md §X3（坑册第 8 条同录——判词随本令 Phase 4 改写）。
   * @param {Object} scene - 场景文档（mongoose doc 或 lean 普通对象均可——override 双形守卫）
   * @param {Number} hour - 时辰索引
   * @param {Object|null} calendar - 历法配置
   * @returns {String} 合成氛围串
   */
  static getHourAtmosphere(scene, hour, calendar) {
    if (!scene || !scene.hourlyAtmosphere) return '';

    // ① override 独占层：命中整句原样返回（M2 双形守卫：Map 走 .get，普通对象直取键）
    const override = scene.hourlyAtmosphere.override;
    if (override) {
      const specific = override.get ? override.get(String(hour)) : override[String(hour)];
      if (specific) return specific;
    }

    // ②③④⑤ 合成层：两轴 trim 判空（纪律①）——地利=场景默认基调，天时=历法时辰氛围
    const terrain = (scene.hourlyAtmosphere.default || '').trim();
    const hourAtmo = (calendar?.timeUnits?.hour?.hours?.[hour]?.atmosphere || '').trim();

    // 态② 双轴合成：连接词逐字「；此刻」（全角分号+无空格——纪律③，grep 可对账）
    if (terrain && hourAtmo) return `${terrain}；此刻${hourAtmo}`;
    // 态③ 仅地利 / 态④ 仅天时：单轴原样（trim 仅作判空与合成，不改单轴输出值）
    if (terrain) return scene.hourlyAtmosphere.default;
    if (hourAtmo) return calendar.timeUnits.hour.hours[hour].atmosphere;
    // 态⑤ 双空
    return '';
  }

  /**
   * 获取历法配置（带缓存）
   */
  static async getCalendar(gameId) {
    try {
      return await CalendarConfig.findOne({ gameId });
    } catch (error) {
      Logger.warn('加载历法配置失败:', error.message);
      return null;
    }
  }

  /**
   * 获取时间消耗配置
   * @param {String} action - 动作类型: 'dialogue'|'move'|'wait'|'rest'
   * @param {Object} options - 保留参数（向后兼容），当前实现中未使用
   * @returns {Number} 时间消耗（时辰数）
   * @note 场景移动实际耗时请使用 {@link getMoveTimeCost}
   */
  static getTimeCost(action, options = {}) {
    return this._baseCosts[action] || 1;
  }

  /**
   * 获取场景移动时间消耗（异步查询 Scene 拓扑）
   * @param {String} fromScene - 出发场景 ID
   * @param {String} toScene - 目标场景 ID
   * @returns {Promise<Number>} 时间消耗
   */
  static async getMoveTimeCost(fromScene, toScene, gameId = null) {
    if (!fromScene || !toScene) return this._baseCosts.move;

    // ★TD-20261027-D4-P0：域型耗时（parentRef LCA 深度·D-3 四档）优先；
    //   取不到（null：缺 parentRef/无公共祖先/索引不可用）⇒ 回落下方旧逻辑（不猜）。
    //   回滚：`SCENE_DOMAIN_TIME=0` ⇒ config.features.sceneDomainTime=false ⇒ **逐字走旧逻辑**
    //   （同 id 也回旧口径 12；P3 指出同 id=0 不能放在 flag 外）。
    const _sceneDomainTime = !!(config.features && config.features.sceneDomainTime);
    if (_sceneDomainTime && String(fromScene) === String(toScene)) return 0;

    if (_sceneDomainTime) {
      try {
        const SceneTopologyService = require('./sceneTopologyService');
        const domainCost = await SceneTopologyService.resolveMoveCost(fromScene, toScene, { gameId });
        if (domainCost !== null && domainCost !== undefined) return domainCost;
      } catch (e) {
        Logger.warn('[TimeEngine] 域型耗时失败，回落旧逻辑:', e.message);
        try { probe('D4-域型耗时', `from=${fromScene} to=${toScene} cost=null 原因=异常:${String(e.message || '').slice(0, 80)} source=fallback`); } catch (_) { /* 埋点静默 */ }
      }
    }

    try {
      const SceneTopologyService = require('./sceneTopologyService');
      const edge = await SceneTopologyService.getEdge(fromScene, toScene, gameId);

      // ★TD-20261002-PROPAGATE（MASTER §九-C「只认单跳·多跳即回落 1」修正）：
      //   无直连边 ⇒ **不再回落 1 辰**——按 **sceneId 层级**算分层距离（雷分层时间模型·凝练链同构）：
      //   同丘 = 12 辰（日）· 跨丘 = 360 辰（月）。
      //   ★为什么不用 getPath：场景邻接图**不完整**（子场景常只连父级兄弟·里屋→讨妖林海实测 getPath null）——
      //     sceneId 层级（dahuang/jiuqiu/<丘>/…）才是权威分层（雷 09-24「地图分层=凝练链同思」定音）。
      //   ★sceneId 前缀：idx2=丘·idx3=场景——公共前缀 ≥3 段 = 同丘（12）·否则跨丘（360）。
      if (!edge) {
        const f = String(fromScene).split('/'), t = String(toScene).split('/');
        let common = 0;
        while (common < f.length && common < t.length && f[common] === t[common]) common++;
        // 同一场景（不可能·getEdge 已查）或父子（同镇层内）⇒ 保守 1 辰（freeMovement 已在直连边支处理）
        const cost = common >= 3 ? 12 : 360;   // 同丘=日 · 跨丘=月（分层时间模型·F-1 定音）
        Logger.info(`[TimeEngine] 无直连边·按 sceneId 层级计距: ${fromScene} → ${toScene} · 公共前缀=${common} · ${cost} 辰`);
        return cost;
      }

      let cost = edge.timeCost || this._baseCosts.move;
      // ★TD-20261002-PROPAGATE F-7（雷定音「零消耗层手动指定·默认关」）：
      //   fromScene.freeMovement=true ∧ 同镇（parentSettlement 同值）⇒ 免耗辰（0）。
      //   ★用 _getScene（5 分钟缓存·getEdge 内已调过 ⇒ 此处命中缓存·零额外 DB）。
      if (cost > 0) {
        try {
          const fromDoc = await SceneTopologyService._getScene(fromScene, gameId);
          if (fromDoc?.freeMovement) {
            const toDoc = await SceneTopologyService._getScene(toScene, gameId);
            if ((fromDoc.parentSettlement || '') === (toDoc?.parentSettlement || '')) cost = 0;
          }
        } catch (_) { /* freeMovement 判定失败 ⇒ 保守回落原 cost */ }
      }
      return cost;
    } catch (e) {
      Logger.warn('[TimeEngine] 查询场景移动耗时失败:', e.message);
      return this._baseCosts.move;
    }
  }

  // ═══════════════════════════════════════════
  // 【新增】天象衔接辅助方法
  // ═══════════════════════════════════════════

  /**
   * 从存档解析地区路径
   * @private
   */
  static _resolveRegionPath(worldState) {
    const sceneId = worldState.currentSceneId;
    if (sceneId) {
      return String(sceneId).split('/');
    }
    return ['dahuang', 'jiuqiu'];
  }

  /**
   * 构建 celestialEngine 所需的 gameTime 对象
   * @private
   */
  static _buildGameTimeForCelestial(gameTime, worldState, oldCelestial) {
    const month = gameTime.month || 1;
    const currentWeather = oldCelestial?.layers?.day?.weatherCode || 'CLEAR';
    // Y-12：未知辰不伪造子时0；无合法 hour 无法按十二辰推演（调用方尝试/降级）。
    if (!isValidChenIndex(gameTime.hour)) return null;

    return {
      currentWeather,
      season: this._deriveSeason(month),
      hourIndex: gameTime.hour,
      day: gameTime.day || 1,
      month,
      lunarDay: gameTime.day || 1
    };
  }

  /**
   * 月份 → 季节推导
   * @private
   */
  static _deriveSeason(month) {
    if (month >= 1 && month <= 3) return '春';
    if (month >= 4 && month <= 6) return '夏';
    if (month >= 7 && month <= 9) return '秋';
    if (month >= 10 && month <= 12) return '冬';
    return '春';
  }

  /**
   * ★TD-20261018-EVENTSCENE（①a·P0 定音）：心跳事件珠**场景锚**取法（单入口·判例㉑——
   *   `_collectHeartbeatTasks`（批量链）与 `_scheduleHeartbeat`（逐条降级链）两处组帧共调本函数；
   *   `advance` 的批量降级兜底（`:263-276`）透传 `task.spacetime` ⇒ 免费继承，不再抄第三份。
   * 按 triggerReason 分派「发生地」（信号侧自带·检测器零改——`faction-rel-signal.test.js:87` 钉死货源）：
   *   · faction_rel → `data.sceneId`（同场/被侵入场景）；
   *   · leader_move → `data.leaderLocation`（首领新位置）；
   *   · qi_tide / catastrophe → ★**本批不补**（①d 拆批缓开·候雷——补 region 会激活
   *     catastropheDetector 12 辰冷却与连锁灾变双沉睡口=生产行为变，须雷点头）；
   *   · member_gather → 信号今天不带场景（P1 §四-2·扩信号候裁）。
   * @param {Object} payload - 心跳信号 payload（{ triggerReason, data, narrative }）
   * @returns {String} 场景锚 sceneId；无锚 ⇒ ''（**条件展开不带键**——空值不落键·八键零容忍同族）
   */
  static _heartbeatSceneId(payload) {
    const data = payload?.data || {};
    const reason = payload?.triggerReason;
    // ★哨兵闸（2026-10-18 P2 实证）：检测器以 'unknown' 兜底位置（factionChangeDetector 双缺兜底）——
    //   它不是场景；搬进 spacetime.sceneId 会让传播闸判「不可达 ⇒ 永不到」（Q-5）= 真库 62/108 存量同病。
    //   ⇒ 哨兵视同无锚（不落键·与回填脚本 SENTINEL_VALUES 同口径）。
    const clean = (v) => {
      const s = String(v || '').trim();
      return (s && s !== 'unknown') ? s : '';
    };
    if (reason === 'faction_rel') return clean(data.sceneId);
    if (reason === 'leader_change') return clean(data.leaderLocation);   // ★M19-2：出行不落珠后仅易主用
    return '';
  }

  /**
   * ★TD-20261018-EVENTSCENE（①a）：场景锚写口探针——恒打含 0（零锚也打），用名非 ID。
   * @private
   */
  static _probeSceneAnchor(chainTag, tasks) {
    try {
      const { probe } = require('../utils/probeLogger');
      const anchored = tasks.filter(t => t.spacetime && t.spacetime.sceneId);
      const names = anchored
        .map(t => t.payload?.data?.factionName || '')
        .filter(Boolean);
      probe('事件珠-场景锚', `链=${chainTag} 带锚=${anchored.length}/${tasks.length}${names.length ? ` 势力=${[...new Set(names)].join('、')}` : ''}`);
    } catch (_) { /* 埋点静默 */ }
  }

  /**
   * 收集心跳任务（B11 批量写入路径）
   * 调用三大心跳源检测，返回标准化任务列表，不写入数据库
   * @private
   * @returns {Array} 任务数组，每个元素包含 { eventType, payload, spacetime, metadata }
   */
  static async _collectHeartbeatTasks(saveData, worldState, celestial, gameTime, options = {}) {
    try {
      const result = await WorldHeartbeatScheduler.schedule(
        saveData, worldState, celestial, gameTime, options
      );

      if (result.dedupStats.dedupedCount > 0) {
        Logger.debug(`${LOG_PREFIX} [Heartbeat] 去重: ${result.dedupStats.dedupedCount}/${result.dedupStats.totalSignals}`);
      }

      const tasks = result.tasks
        .filter(task => !task.skipReason)
        .map(task => {
          // ★TD-20261018-EVENTSCENE：场景锚条件展开——有锚才带键（空不落键·八键零容忍同族）；
          //   取法单入口 `_heartbeatSceneId`（faction_rel=data.sceneId·leader_move=data.leaderLocation·
          //   qi_tide/catastrophe ①d 拆批缓开不补）
          const sigSceneId = this._heartbeatSceneId(task.payload);
          return {
            eventType: task.eventType,
            payload: task.payload,
            spacetime: {
              year: gameTime.year,
              month: gameTime.month,
              day: gameTime.day,
              hour: gameTime.hour,
              elapsedHours: gameTime.elapsedHours,
              ...(sigSceneId ? { sceneId: sigSceneId } : {})
            },
            metadata: {
              _worldEvent: true,
              _source: 'system',
              _severity: task.payload?.narrative?.severity || 'minor',
              _qiConcentration: task.payload?.data?.currentConcentration,
              _factionName: task.payload?.data?.factionName,
              // TD-20260908-FACTIONREL-CONDENSE（喂法A·关系对持久化·供凝练读"对经历"）：faction_rel 信号的"对"必须存珠
              _factionTargetName: task.payload?.data?.targetFactionName || '',
              _factionRelationEvent: task.payload?.data?.relationEvent || '',
              _factionRelSceneId: task.payload?.data?.sceneId || '',
              // 观外 P3（2026-08-18）：势力变化标记——世界日降级聚合（chronicleQueryEngineV2
              // _generateWorldDaySummary 链路）读 metadata._factionChange，此前无生产写者
              _factionChange: task.eventType === 'faction_change' ? true : undefined,
              // 观外 P3：势力触发原因——势力月珠聚合按 triggerReason 分组计数
              _factionTrigger: task.payload?.triggerReason,
              _catastropheLevel: task.payload?.data?.level,
              _relatedObjectId: null  // B3时填充
            }
          };
        });
      this._probeSceneAnchor('批量', tasks);   // ★TD-20261018-EVENTSCENE：恒打含 0
      return tasks;
    } catch (err) {
      Logger.warn(`${LOG_PREFIX} [Heartbeat] 收集异常:`, err.message);
      return [];
    }
  }

  /**
   * 构建心跳事件珠子 payload（B11）
   * 直接构造可传给 chronicleService.recordBatch 的 beadData
   * @private
   */
  static _buildHeartbeatBeadPayload(task, saveData, gameTime) {
    const YaoProfileBuilder = require('./yaoProfileBuilder');
    let yaoProfile;
    try {
      // TD-FACTION-P3 增补2：势力信号珠 → faction 爻显影（卦象直取实体富化值，无实体回退空 faction 壳）
      if (task.eventType === 'faction_change') {
        yaoProfile = YaoProfileBuilder.fromFaction(null, { hexName: task.payload?.data?.hexagram || '' });
      } else {
        yaoProfile = YaoProfileBuilder.createEmpty('world');
      }
    } catch (e) {
      Logger.warn(`${LOG_PREFIX} [Heartbeat] yaoProfile 构建失败:`, e.message);
      yaoProfile = undefined;
    }

    // I4b-2 Faction shadow：只看首领本命 hexagram（不是当刻/不是加权）；过门后只读探针，不动 yaoProfile/珠。
    if (task.eventType === 'faction_change') {
      try {
        const shadow = xiangshuShadow.readFactionShadow({
          hexagram: task.payload?.data?.hexagram,
          // 多辰 advance 时 builder 的 gameTime 是循环末辰；task.spacetime 才是该 Faction 事件自己的时刻。
          at: task.spacetime || gameTime
        });
        if (shadow) probe('象数-shadow', xiangshuShadow.formatSubjectShadow(shadow));
      } catch (_) { /* shadow 永不阻断主线 */ }
    }

    return {
      eventType: task.eventType,
      ownerType: 'world',
      ownerId: 'world',
      gameId: saveData.gameId,
      saveId: saveData.saveId || saveData._id,
      userId: saveData.userId,
      layer: 1,
      layerType: 'hour',
      spacetime: task.spacetime,
      summary: task.payload?.narrative?.title || task.payload?.narrative?.summary || task.payload?.narrative?.template || `${task.eventType} 事件`,
      narrativeDensity: 'skeleton',
      source: 'system',
      authorLocked: true,
      schemaVersion: 2,
      yaoProfile,
      metadata: task.metadata
    };
  }

  /**
   * 构建天象变化珠子 payload（B11）
   * 直接构造可传给 chronicleService.recordBatch 的 beadData
   * @private
   */
  static _buildCelestialBeadPayload(change) {
    const { saveData, gameTime, oldTrigram, newTrigram, newCelestial, trigger = 'trigram' } = change;

    // summary 格式化区分主卦变化 vs 天气变化
    let summary;
    if (trigger === 'weather') {
      const weatherNames = { CLEAR: '晴', OVERCAST: '阴', RAIN: '雨', WIND: '风', THUNDER: '雷', FOG: '雾', SNOW: '雪', STORM: '雷雨' };
      summary = `天气变化：${weatherNames[oldTrigram] || oldTrigram} → ${weatherNames[newTrigram] || newTrigram}`;
    } else {
      summary = `天象变化：${oldTrigram || '无'} → ${newTrigram}`;
    }

    const YaoProfileBuilder = require('./yaoProfileBuilder');
    let yaoProfile;
    try {
      if (newCelestial?.composite?.hexagram) {
        yaoProfile = YaoProfileBuilder.fromWorld(null, { hexName: newCelestial.composite.hexagram });
      } else {
        yaoProfile = YaoProfileBuilder.createEmpty('world');
      }
    } catch (e) {
      Logger.warn(`${LOG_PREFIX} [Celestial] yaoProfile 构建失败:`, e.message);
      yaoProfile = YaoProfileBuilder.createEmpty('world');
    }

    // I4b-2 World shadow：只取此刻 composite 卦；composite 缺则 null，不回落 layers.day。
    try {
      const shadow = xiangshuShadow.readWorldMomentShadow({
        hexagram: newCelestial?.composite?.hexagram,
        at: gameTime
      });
      if (shadow) probe('象数-shadow', xiangshuShadow.formatSubjectShadow(shadow));
    } catch (_) { /* shadow 永不阻断主线 */ }

    return {
      eventType: 'celestial_change',
      ownerType: 'world',
      ownerId: 'world',
      gameId: saveData.gameId,
      saveId: saveData.saveId || saveData._id,
      userId: saveData.userId,
      layer: 1,
      layerType: 'hour',
      spacetime: {
        year: gameTime.year,
        month: gameTime.month,
        day: gameTime.day,
        hour: gameTime.hour
      },
      summary,
      narrativeDensity: 'skeleton',
      source: 'system',
      authorLocked: true,
      schemaVersion: 2,
      yaoProfile,
      celestial: {
        layers: {
          year: {
            hex: newCelestial.layers.year.hex,
            season: newCelestial.layers.year.season,
            element: newCelestial.layers.year.element,
            douHandle: newCelestial.layers.year.douHandle
          },
          month: {
            hex: newCelestial.layers.month.hex,
            phase: newCelestial.layers.month.phase,
            trigramPair: newCelestial.layers.month.trigramPair
          },
          day: {
            hex: newCelestial.layers.day.hex,
            weather: newCelestial.layers.day.weather,
            weatherCode: newCelestial.layers.day.weatherCode,
            element: newCelestial.layers.day.element,
            transition: newCelestial.layers.day.transition
          },
          hour: {
            hex: newCelestial.layers.hour.hex,
            branch: newCelestial.layers.hour.branch,
            qi: newCelestial.layers.hour.qi,
            element: newCelestial.layers.hour.element
          }
        },
        composite: {
          trigram: newCelestial.composite.trigram,
          hexagram: newCelestial.composite.hexagram,
          element: newCelestial.composite.element,
          description: newCelestial.composite.description,
          atmosphere: newCelestial.composite.atmosphere
        },
        qiField: newCelestial.composite.qiField,
        change: {
          previousHex: oldTrigram || null,
          currentHex: newTrigram,
          transition: `${oldTrigram || '无'}→${newTrigram}`,
          trigger
        }
      },
      metadata: {
        _worldEvent: true,
        _source: 'system',
        _severity: 'minor'
      }
    };
  }

  /**
   * 每辰心跳调度（B2-4）
   * 调用三大心跳源检测，经调度器去重后逐条写入世界事件
   * @private
   * @returns {Array} 已写入的标准化世界事件任务数组
   */
  static async _scheduleHeartbeat(saveData, worldState, celestial, gameTime, options = {}) {
    try {
      const result = await WorldHeartbeatScheduler.schedule(
        saveData, worldState, celestial, gameTime, options
      );

      if (result.tasks.length === 0) return [];

      const writtenTasks = [];

      // 批量写入（非阻塞，异常吞掉）
      for (const task of result.tasks) {
        if (task.skipReason) {
          Logger.debug(`${LOG_PREFIX} [Heartbeat] 跳过: ${task.eventType}, 原因: ${task.skipReason}`);
          continue;
        }

        const payload = task.payload;
        // ★TD-20261018-EVENTSCENE：场景锚条件展开（与批量链同判据·单入口 `_heartbeatSceneId`——判例㉑）
        const sigSceneId = this._heartbeatSceneId(payload);
        const spacetime = {
          year: gameTime.year,
          month: gameTime.month,
          day: gameTime.day,
          hour: gameTime.hour,
          elapsedHours: gameTime.elapsedHours,
          ...(sigSceneId ? { sceneId: sigSceneId } : {})
        };
        const metadata = {
          _worldEvent: true,
          _source: 'system',
          _severity: payload.narrative?.severity || 'minor',
          _qiConcentration: payload.data?.currentConcentration,
          _factionName: payload.data?.factionName,
          // TD-20260908-FACTIONREL-CONDENSE（喂法A·关系对持久化·供凝练读"对经历"）
          _factionTargetName: payload.data?.targetFactionName || '',
          _factionRelationEvent: payload.data?.relationEvent || '',
          _factionRelSceneId: payload.data?.sceneId || '',
          // 观外 P3（与批量路径同契约）：势力标记 + 触发原因
          _factionChange: task.eventType === 'faction_change' ? true : undefined,
          _factionTrigger: payload.triggerReason,
          _catastropheLevel: payload.data?.level,
          _relatedObjectId: null  // B3时填充
        };

        chronicleService.recordWorldEvent({
          gameId: saveData.gameId,
          saveId: saveData.saveId || saveData._id,
          type: task.eventType,
          summary: payload.narrative?.title || payload.narrative?.summary || payload.narrative?.template || `${task.eventType} 事件`,
          spacetime,
          metadata,
          source: 'system'
        }).catch(err => {
          Logger.warn(`${LOG_PREFIX} [Heartbeat] 写入失败: ${err.message}`);
        });

        writtenTasks.push({
          eventType: task.eventType,
          payload: task.payload,
          spacetime,
          metadata
        });
      }

      if (result.dedupStats.dedupedCount > 0) {
        Logger.debug(`${LOG_PREFIX} [Heartbeat] 去重: ${result.dedupStats.dedupedCount}/${result.dedupStats.totalSignals}`);
      }

      this._probeSceneAnchor('逐条', writtenTasks);   // ★TD-20261018-EVENTSCENE：恒打含 0
      return writtenTasks;
    } catch (err) {
      Logger.warn(`${LOG_PREFIX} [Heartbeat] 调度异常:`, err.message);
      return [];
    }
  }

  /**
   * 记录天象变化到 Chronicle（非阻塞，异常吞掉）
   * @private
   */
  static _recordCelestialChange(saveData, gameTime, oldTrigram, newTrigram, newCelestial, trigger = 'trigram') {
    try {
      const gameId = saveData.gameId;
      if (!gameId) {
        Logger.warn(`${LOG_PREFIX} [Celestial] Chronicle 跳过：gameId 为空`);
        return;
      }

      // summary 格式化区分主卦变化 vs 天气变化
      let summary;
      if (trigger === 'weather') {
        const weatherNames = { CLEAR: '晴', OVERCAST: '阴', RAIN: '雨', WIND: '风', THUNDER: '雷', FOG: '雾', SNOW: '雪', STORM: '雷雨' };
        summary = `天气变化：${weatherNames[oldTrigram] || oldTrigram} → ${weatherNames[newTrigram] || newTrigram}`;
      } else {
        summary = `天象变化：${oldTrigram || '无'} → ${newTrigram}`;
      }

      const payload = {
        gameId,
        saveId: saveData.saveId || saveData._id,
        layer: 1,
        layerType: 'hour',
        spacetime: {
          year: gameTime.year,
          month: gameTime.month,
          day: gameTime.day,
          hour: gameTime.hour
        },
        ownerType: 'world',
        ownerId: 'world',
        eventType: 'celestial_change',
        narrativeDensity: 'skeleton',
        summary,
        celestial: {
          layers: {
            year: {
              hex: newCelestial.layers.year.hex,
              season: newCelestial.layers.year.season,
              element: newCelestial.layers.year.element,
              douHandle: newCelestial.layers.year.douHandle
            },
            month: {
              hex: newCelestial.layers.month.hex,
              phase: newCelestial.layers.month.phase,
              trigramPair: newCelestial.layers.month.trigramPair
            },
            day: {
              hex: newCelestial.layers.day.hex,
              weather: newCelestial.layers.day.weather,
              weatherCode: newCelestial.layers.day.weatherCode,
              element: newCelestial.layers.day.element,
              transition: newCelestial.layers.day.transition
            },
            hour: {
              hex: newCelestial.layers.hour.hex,
              branch: newCelestial.layers.hour.branch,
              qi: newCelestial.layers.hour.qi,
              element: newCelestial.layers.hour.element
            }
          },
          composite: {
            trigram: newCelestial.composite.trigram,
            hexagram: newCelestial.composite.hexagram,
            element: newCelestial.composite.element,
            description: newCelestial.composite.description,
            atmosphere: newCelestial.composite.atmosphere
          },
          qiField: newCelestial.composite.qiField,
          change: {
            previousHex: oldTrigram || null,
            currentHex: newTrigram,
            transition: `${oldTrigram || '无'}→${newTrigram}`,
            trigger
          }
        },
        userId: saveData.userId
      };

      // 非阻塞：不 await，异常内部吞掉
      // Phase B-1: 使用 recordWorldEvent 替代通用 record
      // B3-SEVERITY-FIX-20260611: 天象变化显式传入 severity='minor'
      // 原因：原代码不传 narrativeContext，导致 _severity fallback 为 'normal'
      //       'normal' 不在 B3 凝练引擎的 severity 排序体系内
      chronicleService.recordWorldEvent({
        gameId,
        saveId: saveData.saveId || saveData._id,
        type: 'celestial_change',
        summary: payload.summary,
        celestial: payload.celestial,
        spacetime: payload.spacetime,
        userId: saveData.userId,
        source: 'system',
        narrativeContext: { severity: 'minor' }  // B3-SEVERITY-FIX: 显式赋值
      }).catch(err => {
        Logger.warn(`${LOG_PREFIX} [Celestial] Chronicle 写入失败:`, err.message);
      });
    } catch (err) {
      Logger.warn(`${LOG_PREFIX} [Celestial] Chronicle 记录异常:`, err.message);
    }
  }

  /**
   * 获取当前天象（兼容旧存档）
   * @param {Object} saveData - 存档数据
   * @returns {Object} 当前天象对象
   */
  static getCurrentCelestial(saveData) {
    const worldState = saveData?.worldState || {};

    // 已有缓存，直接返回
    if (worldState.celestial) {
      return worldState.celestial;
    }

    // 旧存档无缓存，实时推导
    const regionPath = this._resolveRegionPath(worldState);
    // ARC-01: 归一化 gameTime，补全高阶层级默认值
    const gameTime = normalizeGameTime(worldState.gameTime);
    // Y-12：缺缓存且辰未知——不拿子时0冒充，返回 null 由调用方诚实缺省。
    if (!isValidChenIndex(gameTime.hour)) {
      Logger.warn(`${LOG_PREFIX} getCurrentCelestial：gameTime.hour 未知，不推导天象（不假设子时）`);
      return null;
    }
    const celestialGameTime = {
      currentWeather: 'CLEAR',
      season: this._deriveSeason(gameTime.month || 1),
      hourIndex: gameTime.hour,
      day: gameTime.day || 1,
      month: gameTime.month || 1,
      lunarDay: gameTime.day || 1
    };
    return celestialEngine.deriveCurrentCelestial(celestialGameTime, regionPath);
  }

  /**
   * 世界自转时钟（SPRINT-32-COLLAPSE 预留接口，待实现）
   *
   * 目标：独立于玩家操作，按游戏内时辰节律触发观外演化（EvolutionEngine）。
   * 现状：观外演化依赖玩家移动/推进时间触发（userSaves.js `deriveCurrentCelestial` 合成点（原 :776·今 GET /:id/world-state 内）/:id/move 路由（原 :894））。
   * 实现时：读取游戏内时间 → 比对上次演化时间 → 触发 EvolutionEngine.evolve。
   *
   * @param {String} gameId
   * @param {String} saveId
   */
  static async tickWorldClock(gameId, saveId) {
    // TODO: SPRINT-32-COLLAPSE 仅接口预留（雷定音不做清单：本批不实现时钟）
    return { gameId, saveId, implemented: false };
  }
}

const LOG_PREFIX = '[TimeEngine]';

module.exports = TimeEngine;
