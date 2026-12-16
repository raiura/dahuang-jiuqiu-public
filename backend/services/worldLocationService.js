const Logger = require('../utils/logger');
const ScheduleService = require('./scheduleService');
const SceneTopologyService = require('./sceneTopologyService');

// ★M20 裁决 2：人锚新鲜度 = 墙钟 30 分钟（presenceAt 是 Date，无辰序号；见 INV-20261104-M20 §3.3）
const PRESENCE_FRESH_MS = 30 * 60 * 1000;

/**
 * WorldLocationService - 世界位置聚合服务
 *
 * 定位：聚合六层位置来源，提供统一位置查询 + 可选快照持久化
 * 原则：
 *   - 只读聚合：不直接修改位置，只查询和推断
 *   - 来源优先级：creatorLock > baseSchedule > Chronicle历史 > 默认未知
 *   - 向后兼容：ScheduleService 已有接口不变，WorldLocationService 在其之上封装
 */
class WorldLocationService {

  /**
   * 查询单个实体当前位置
   * 来源优先级（高→低）：
   *   1. creatorLock（创作者强制锁定）→ 最高置信度
   *   2. baseSchedule（基础日程）→ 中等置信度
   *   3. Chronicle 最近 move → 历史记录，可重建
   *   4. 默认 "unknown" → 兜底
   *
   * @param {Object} params
   * @param {String} params.entityId - 实体 ID（如 NPC ID）
   * @param {String} params.entityType - 实体类型：'character' | 'player' | 'object'
   * @param {String} params.gameId - 游戏 ID
   * @param {String} params.saveId - 存档 ID
   * @param {Object} params.gameTime - 当前游戏时间 { year, month, day, hour }
   * @param {Object} params.playerContext - 可选，玩家上下文（用于关系动态覆盖）
   * @param {Array} params.activeEvents - 可选，活跃事件列表（用于特殊日程）
   * @returns {Promise<Object>} { sceneId, source, confidence, reason }
   */
  /** ★M20：sceneId 是否为"场景级"（段数≥4）；域级（如 `dahuang`）禁用为同场景依据 */
  static _isSceneLike(sceneId) {
    return String(sceneId || '').split('/').filter(Boolean).length >= 2;   // ★M20：单段=域级（dahuang）；2段+=场景级
  }

  /** ★M20：读人锚元信息（fresh/stale/domain/none；不穿透账A） */
  static _presenceMeta(save, entityId, now = Date.now()) {
    const cs = save && save.data && save.data.characterStates;
    const st = (cs && typeof cs.get === 'function') ? cs.get(String(entityId)) : (cs && cs[String(entityId)]);
    if (!st) return { status: 'none', sceneId: '', ageMin: null };
    const sceneId = String(st.presenceScene || '').trim();
    if (!sceneId) return { status: 'none', sceneId: '', ageMin: null };
    const at = st.presenceAt ? new Date(st.presenceAt).getTime() : NaN;
    const ageMin = Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 60000)) : null;
    if (!this._isSceneLike(sceneId)) return { status: 'domain', sceneId, ageMin };
    if (ageMin === null || ageMin > PRESENCE_FRESH_MS / 60000) return { status: 'stale', sceneId, ageMin };
    return { status: 'fresh', sceneId, ageMin };
  }

  /** ★M20 W-1：人锚读口（账A 之后、日程之前）；带 `人锚-读` 针 */
  static _readPresenceFromSave(save, entityId, now = Date.now(), probeIt = false) {
    const meta = this._presenceMeta(save, entityId, now);
    try {
      if (probeIt && meta.status !== 'none') {
        require('../utils/probeLogger').probe('人锚-读', `判=${meta.status === 'domain' ? 'domain' : meta.status} 龄=${meta.ageMin === null ? '-' : meta.ageMin}`);
      }
    } catch (_) { /* 埋点静默 */ }
    if (meta.status !== 'fresh') return null;
    return { sceneId: meta.sceneId, ageMin: meta.ageMin };
  }

  /**
   * ★★TD-20261106-ACTION-DOMAIN-P4 §二 B-1 / **追令 B-4**：**行动层取数（唯一实现）**
   *
   *   批量口 `queryLocations` 与单条口 `queryLocation` **共用本函数**（判据只有一份、查询只有一种形状）。
   *   · 判据：`status ∈ {arrived, present}` 的行动 ⇒ 该角色位置 = `metadata.arrivedSceneId`
   *     （缺则 `metadata.targetSceneId`；解析唯一处 = `actionQueryService.arrivedSceneOf`，**复用 P3**，不新造判定）。
   *   · **批量一次查询**（`ActionQueryService.mapArrivedScene`）—— 调用方**不得**在逐人循环里再调它。
   *   · 只读；失败 ⇒ 空 Map + 降级留痕（`companion-read` 通道·**不抛**：行动域故障不许拖垮位置面板）。
   * @param {String} saveId
   * @param {Array<String>} entityIds
   * @returns {Promise<Map<String,String>>} characterId → sceneId（无行动 ⇒ 空 Map）
   */
  static async _readArrivedScenes(saveId, entityIds) {
    const out = new Map();
    const sid = String(saveId || '').trim();
    if (!sid) return out;
    const ids = (Array.isArray(entityIds) ? entityIds : []).map(v => String(v || '')).filter(Boolean);
    try {
      const { ActionQueryService } = require('./actionQueryService');
      const mapped = await ActionQueryService.mapArrivedScene({ saveId: sid, characterIds: ids });
      if (mapped && typeof mapped.forEach === 'function') {
        for (const [cid, sceneId] of mapped) {
          const k = String(cid || '');
          const v = String(sceneId || '');
          if (k && v) out.set(k, v);
        }
      }
    } catch (e) {
      out.clear();
      try {
        const PositionAuthority = require('./characterPositionAuthority');
        PositionAuthority.traceDegrade('companion-read',
          `行动层读口降级（按无行动·回原位置链）因=${e && e.name}: ${e && e.message}`);
      } catch (_) { /* 埋点静默 */ }
    }
    return out;
  }

  static async queryLocation({ entityId, entityType, gameId, saveId, gameTime, playerContext, activeEvents }) {
    if (!entityId || !gameTime) {
      return { sceneId: '', source: 'invalid', confidence: 0, reason: '参数缺失' };
    }

    // ★★E1（TD-20260916-PRESENCE-UNIFY 终核·P3）：**收敛到唯一口径** ——
    //   本函数原先**第一优先级就是日程**（`querySchedule`）⇒ 同行位移**从不参与**；
    //   而它的产物经 `dialogueContextBuilder._computeProximity` ⇒ `SharedContextBuilder:97`
    //   ⇒ `dialoguePromptBuilder._buildSpatialAffinityDesc` **渲染进 prompt**
    //   （"你与 X 同处此地"/"X 与你相隔甚远"）⇒ **它确实参与"她是否在场/在哪"的判定**，
    //   不能只"登记"（漏一处 ⇒ 本令不结项）。
    //   ⇒ 现改为：**位移（同行·带同辰判定）优先**，日程作其后备（与 `_getPresentCharacters` / `applyDisplacementToPresence` 同口径）。
    if (entityType === 'character' && saveId) {
      try {
        const PositionAuthority = require('./characterPositionAuthority');
        const models = require('../models');
        const q = models.UserSave.findById(saveId);
        const q2 = (q && typeof q.select === 'function')
          // ★M20-P4 补（P3 必修 1）：令 W-1 要求收窄 select —— 此前只批量口收窄，单条口仍读整份 data。
          //   与批量口（:190）同三字段。判例：回执宣称"已收窄"而代码未做 = 自报不算数。
          ? q.select('data.worldState.runtimeState.characterStates data.characterStates data.worldState.gameTime')
          : q;
        const save = (q2 && typeof q2.lean === 'function') ? await q2.lean() : await q2;
        const displaced = PositionAuthority.resolveRuntimeLocation({
          saveData: save?.data, characterId: entityId, gameTime
        });
        if (displaced) {
          return { sceneId: displaced, source: 'companion_displacement', confidence: 1, reason: '同行位移（本辰）' };
        }
        // ★★TD-20261106-ACTION-DOMAIN-P4 §二 B-1 · **追令 B-4**：**行动层**（单条口与批量口同源·共用 `_readArrivedScenes`）
        //   ★顺序与 `resolveNpcFromScene` 对齐（追令 B-5）：**位移 → 行动 → 人锚 → 日程 → Chronicle**
        //   —— 位移是"她正随你走"（即时物理），行动是"她自己走完了"，人锚是"本辰已结算快照"。
        //   ★详情端点（`GET /api/characters/:id`）走的就是本函数 ⇒ 接上它，列表与详情才说同一个位置。
        const arrivedScenes = await this._readArrivedScenes(saveId, [entityId]);
        const actionScene = arrivedScenes.get(String(entityId));
        if (actionScene) {
          return { sceneId: actionScene, source: 'action', confidence: 1, reason: '行动已到（行动域）' };
        }
        // ★M20 裁决 1/2：账A 之后、日程之前接人锚（人锚不许赢账A）；新鲜度=墙钟 30min
        const presence = this._readPresenceFromSave(save, entityId, Date.now(), true);
        if (presence) {
          return { sceneId: presence.sceneId, source: 'presence', confidence: 0.9, reason: '人锚（本辰）' };
        }
      } catch (err) {
        // 编程错误不当"数据缺失"（雷定音红线）：留痕且必抛；数据缺失可降级但必留痕
        const PositionAuthority = require('./characterPositionAuthority');
        if (typeof PositionAuthority.isProgrammingError === 'function' && PositionAuthority.isProgrammingError(err)) {
          Logger.error(`[WorldLocationService] 位移权威读取编程错（不当降级·必抛）: ${err && err.name}: ${err && err.message}`);
          throw err;
        }
        Logger.warn('[WorldLocationService] 位移权威读取降级（回日程口径）:', err && err.message);
      }
    }

    // 1. 查询日程（最高优先级栈：creatorLock > special > relationship > base）
    try {
      const schedule = await ScheduleService.querySchedule({
        characterId: entityId,
        gameId,
        saveId,
        gameTime,
        playerContext,
        activeEvents
      });

      if (schedule && schedule.location) {
        const confidence = this._scheduleSourceToConfidence(schedule.source);
        return {
          sceneId: schedule.location,
          source: schedule.source,
          confidence,
          reason: schedule.overrideReason || schedule.activity || '日程指定'
        };
      }
    } catch (e) {
      Logger.warn('[WorldLocationService] 日程查询失败:', e.message);
    }

    // 2. 查询 Chronicle 最近 move（历史记录）
    if (entityType === 'character' && gameId && saveId) {
      try {
        const { ChronicleV2 } = require('../models');
        const lastMove = await ChronicleV2.findOne({
          gameId,
          saveId,
          ownerType: 'character',
          ownerId: entityId,
          eventType: 'move'
        }).sort({
          'spacetime.year': -1,
          'spacetime.month': -1,
          'spacetime.day': -1,
          'spacetime.hour': -1
        }).lean();

        if (lastMove?.spacetime?.sceneId) {
          return {
            sceneId: lastMove.spacetime.sceneId,
            source: 'chronicle',
            confidence: 0.3,
            reason: '最近移动记录'
          };
        }
      } catch (e) {
        Logger.warn('[WorldLocationService] Chronicle 查询失败:', e.message);
      }
    }

    // 3. 默认未知
    return { sceneId: '', source: 'default', confidence: 0, reason: '位置未知' };
  }

  /**
   * 批量查询多个实体位置
   * @param {Array<String>} entityIds - 实体 ID 列表
   * @param {Object} commonParams - 公共参数（gameId, saveId, gameTime, ...）
   * @returns {Promise<Array>} 位置结果数组
   */
  static async queryLocations(entityIds, commonParams = {}) {
    const ids = (Array.isArray(entityIds) ? entityIds : []).map(v => String(v || '')).filter(Boolean);
    if (!ids.length) return [];
    const { gameId, saveId, gameTime: gt, playerContext, activeEvents, entityType = 'character' } = commonParams;
    // 非角色/无档：保持原逐条语义（无批量价值）
    if (entityType !== 'character' || !saveId) {
      const out = [];
      for (const entityId of ids) out.push({ entityId, ...(await this.queryLocation({ ...commonParams, entityId })) });
      return out;
    }

    const models = require('../models');
    const PositionAuthority = require('./characterPositionAuthority');
    let save = null;
    try {
      const q = models.UserSave.findById(saveId);
      const q2 = (q && typeof q.select === 'function')
        ? q.select('data.worldState.runtimeState.characterStates data.characterStates data.worldState.gameTime')
        : q;
      save = (q2 && typeof q2.lean === 'function') ? await q2.lean() : await q2;
    } catch (err) {
      // ★M20 W-2：降级同 D-1 留痕（batch 读失败 ⇒ 空容器）；不抛（数据缺失可降级）
      if (typeof PositionAuthority.isProgrammingError === 'function' && PositionAuthority.isProgrammingError(err)) throw err;
      try { PositionAuthority.traceDegrade('companion-read', `读位移容器降级（按空容器）因=${err && err.name}: ${err && err.message}`); } catch (_) { /* 静默 */ }
      save = null;
    }

    const effectiveGameTime = (save && save.data && save.data.worldState && save.data.worldState.gameTime) || gt || null;
    const now = Date.now();
    // ══════════════════════════════════════════════════════════════════════════════════════════
    // ★★TD-20261106-ACTION-DOMAIN-P4 §二 B-1 + **追令 B-5**：**行动层**（让"角色面板"与"场景面板"说同一个位置）
    //
    //   判据（令 B-1 逐字）：`status ∈ {arrived, present}` 的行动 ⇒ 该角色位置 = `metadata.arrivedSceneId`
    //     （缺则 `metadata.targetSceneId`；解析唯一处 = `actionQueryService.arrivedSceneOf`）。
    //   ★**批量一次查询**（复用 P3 `ActionQueryService.mapArrivedScene`，取数走本类唯一私有口
    //     `_readArrivedScenes`）——不许在逐人循环里查库。
    //   ★★**顺序（追令 B-5）**：**账A（位移）→ 行动 → 人锚 → 日程 → Chronicle** ——
    //     与 `characterPositionAuthority.resolveNpcFromScene` **同序**（位移是"她正随你走"（即时物理，优先）；
    //     行动是"她自己走完了"）。★改前本层曾置于账A 之前（按 P4 令 §二 B-1 的"前置"字面），
    //     追令把它挪到账A 之后，消除"同行 + 已到并存时两块面板分叉"。
    //   ★**只加一层**：未命中者**原逻辑逐字照旧**（账A → 人锚 → 日程 → Chronicle 四级语义**一字未改**）。
    //   ★降级：行动域读口故障 ⇒ 按"无行动"继续 + 留痕（**只读增强不许拖垮位置面板**；雷定音：降级可·静默不可）。
    // ══════════════════════════════════════════════════════════════════════════════════════════
    const arrivedScenes = await this._readArrivedScenes(saveId, ids);
    const results = [];
    const pending = [];
    const counts = { attach: 0, presence: 0, schedule: 0, chronicle: 0, none: 0, action: 0 };
    const presenceSeen = { fresh: 0, stale: 0, domain: 0 };
    for (const entityId of ids) {
      // ① 账A（位移权威；人锚不许赢它）
      let displaced = null;
      try {
        displaced = PositionAuthority.resolveRuntimeLocation({ saveData: save && save.data, characterId: entityId, gameTime: effectiveGameTime });
      } catch (err) {
        if (typeof PositionAuthority.isProgrammingError === 'function' && PositionAuthority.isProgrammingError(err)) throw err;
        displaced = null;
      }
      if (displaced) {
        counts.attach++;
        results.push({ entityId, sceneId: displaced, source: 'companion_displacement', confidence: 1, reason: '同行位移（本辰）' });
        continue;
      }
      // ② ★P4 §二 B-1 · **追令 B-5**：**行动层**（★在**账A 之后**·与 `resolveNpcFromScene` 同序：
      //    位移 → **行动** → 人锚 → 日程 → Chronicle）——位移是"她正随你走"（即时物理），行动是"她自己走完了"。
      const actionScene = arrivedScenes.get(String(entityId));
      if (actionScene) {
        counts.action++;
        results.push({ entityId, sceneId: actionScene, source: 'action', confidence: 1, reason: '行动已到（行动域）' });
        continue;
      }
      // ③ 人锚（本辰已结算快照；墙钟 30min）
      const meta = this._presenceMeta(save, entityId, now);
      if (meta.status !== 'none') presenceSeen[meta.status] = (presenceSeen[meta.status] || 0) + 1;
      if (meta.status === 'fresh') {
        counts.presence++;
        results.push({ entityId, sceneId: meta.sceneId, source: 'presence', confidence: 0.9, reason: '人锚（本辰）' });
        continue;
      }
      pending.push(entityId);
    }

    // ④ 日程 live（★1 次批量，不逐角色）
    const scheduleById = new Map();
    if (pending.length && effectiveGameTime) {
      try {
        const rows = await ScheduleService.querySchedules(pending, gameId, saveId, effectiveGameTime, playerContext, activeEvents);
        for (let i = 0; i < pending.length; i++) {
          const s = rows && rows[i];
          if (s && s.location) scheduleById.set(pending[i], s);
        }
      } catch (e) { Logger.warn('[WorldLocationService] 批量日程查询失败:', e.message); }
    }

    // ④ Chronicle（★1 次 $in；取每人最新 move）
    const chronicleById = new Map();
    const stillPending = pending.filter(id => !scheduleById.has(id));
    if (stillPending.length && gameId && saveId) {
      try {
        const { ChronicleV2 } = models;
        const rows = await ChronicleV2.find({
          gameId, saveId, ownerType: 'character', ownerId: { $in: stillPending }, eventType: 'move'
        }).sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1 }).lean();
        for (const b of (rows || [])) {
          const oid = String(b.ownerId);
          if (!chronicleById.has(oid) && b.spacetime && b.spacetime.sceneId) chronicleById.set(oid, b.spacetime.sceneId);
        }
      } catch (e) { Logger.warn('[WorldLocationService] 批量 Chronicle 查询失败:', e.message); }
    }

    // ⑤ 组装（保持 ids 顺序）
    const byId = new Map(results.map(r => [r.entityId, r]));
    for (const entityId of pending) {
      const s = scheduleById.get(entityId);
      if (s) {
        counts.schedule++;
        byId.set(entityId, { entityId, sceneId: s.location, source: s.source, confidence: this._scheduleSourceToConfidence(s.source), reason: s.overrideReason || s.activity || '日程指定' });
        continue;
      }
      if (chronicleById.has(entityId)) {
        counts.chronicle++;
        byId.set(entityId, { entityId, sceneId: chronicleById.get(entityId), source: 'chronicle', confidence: 0.3, reason: '最近移动记录' });
        continue;
      }
      counts.none++;
      byId.set(entityId, { entityId, sceneId: '', source: 'default', confidence: 0, reason: '位置未知' });
    }

    // ★M20 W-5：面板只出一条汇总（不刷 9 条）
    // ★P4 B-3（令 §二 B-3）：汇总行**允许出现** `取=action:N`（行动层命中数·★账A 之后那一层；其余五格口径不变）
    try {
      const ages = [];
      for (const id of ids) {
        const m = this._presenceMeta(save, id, now);
        if (m.status === 'fresh' && m.ageMin !== null) ages.push(m.ageMin);
      }
      const avgAge = ages.length ? Math.round(ages.reduce((a, b) => a + b, 0) / ages.length) : '-';
      require('../utils/probeLogger').probe('位置-权威',
        `角色=汇总(${ids.length}) 取=账A:${counts.attach}/人锚:${counts.presence}/日程:${counts.schedule}/chronicle:${counts.chronicle}/none:${counts.none}/action:${counts.action} 人锚龄=${avgAge}`
        + ` 人锚判=fresh:${presenceSeen.fresh || 0}/stale:${presenceSeen.stale || 0}/domain:${presenceSeen.domain || 0}`);
    } catch (_) { /* 埋点静默 */ }

    return ids.map(id => byId.get(id) || { entityId: id, sceneId: '', source: 'default', confidence: 0, reason: '位置未知' });
  }

  /**
   * 查询世界状态（观测台"角色分布"页签）
   * 返回按场景分组的实体列表
   *
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {Object} params.gameTime
   * @param {Array<String>} params.entityIds - 可选，限定查询的实体列表
   * @returns {Promise<Object>} { sceneId -> [ { entityId, source, confidence } ] }
   */
  static async queryWorldState({ gameId, saveId, gameTime, entityIds }) {
    const ids = entityIds || [];
    if (ids.length === 0) {
      return {};
    }

    const locations = await this.queryLocations(ids, { gameId, saveId, gameTime });
    const grouped = {};

    for (const loc of locations) {
      const sceneId = loc.sceneId || '_unknown';
      if (!grouped[sceneId]) grouped[sceneId] = [];
      grouped[sceneId].push({
        entityId: loc.entityId,
        source: loc.source,
        confidence: loc.confidence
      });
    }

    return grouped;
  }

  /**
   * 注册位置快照（每次时间推进后自动调用）
   * 将当前所有实体位置写入 WorldLocationSnapshot
   *
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {Object} params.gameTime
   * @param {Array<Object>} params.locations - [ { entityId, entityType, sceneId, source, confidence } ]
   * @returns {Promise<Object>} 快照对象
   */
  static async registerSnapshot({ gameId, saveId, gameTime, locations }) {
    if (!gameId || !gameTime || !locations || locations.length === 0) {
      Logger.warn('[WorldLocationService] 快照注册参数不足，跳过');
      return null;
    }

    try {
      const { WorldLocationSnapshot } = require('../models');
      const snapshot = new WorldLocationSnapshot({
        gameId,
        saveId: saveId || null,
        timestamp: new Date(),
        gameTime: { ...gameTime },
        locations: locations.map(loc => ({
          entityId: loc.entityId,
          entityType: loc.entityType || 'character',
          sceneId: loc.sceneId || '',
          source: loc.source || 'unknown',
          confidence: loc.confidence || 0
        }))
      });

      await snapshot.save();
      Logger.info(`[WorldLocationService] 快照已注册: ${locations.length} 实体 @ ${gameTime.year}-${gameTime.month}-${gameTime.day} ${gameTime.hour}辰`);
      return snapshot;
    } catch (e) {
      Logger.warn('[WorldLocationService] 快照注册失败:', e.message);
      return null;
    }
  }

  /**
   * 获取历史轨迹
   * @param {String} entityId
   * @param {Object} options
   * @param {Date} options.from - 起始时间（真实时间）
   * @param {Date} options.to - 结束时间（真实时间）
   * @param {Number} options.limit - 最大返回条数
   * @param {String} options.saveId ★可选：存档 ID（见下）
   * @returns {Promise<Array>} 快照数组
   *
   * ★★TD-20260930-READPORT（2026-09-30 · 小地道）：**补 `saveId` 收口**。
   *   改前：`const query = { 'locations.entityId': entityId }` —— **无 `saveId`**
   *   （死读口 · 见 `docs/运志/TD-20260930-D0PREP_待删清单与干跑报告.md` §反证据二 D-2；
   *    其 819 条孤儿候选的 5 个 `entityId` **全是活角色** ⇒ 接线即可达）。
   *   改后：**照本函数既有可选过滤成法**（`:233-234` 的 `if (from) …` / `if (to) …` 同型）——
   *   **给了 `saveId` ⇒ 只读该档**；★**不传 ⇒ 逐字回旧行为**。
   */
  static async getLocationHistory(entityId, { from, to, limit = 50, saveId } = {}) {
    if (!entityId) return [];

    try {
      const { WorldLocationSnapshot } = require('../models');
      const query = { 'locations.entityId': entityId };
      if (from) query.timestamp = { $gte: from };
      if (to) query.timestamp = { ...query.timestamp, $lte: to };
      if (saveId) query.saveId = saveId;             // ★收口承重行（同型：可选过滤·缺省不写）

      const snapshots = await WorldLocationSnapshot.find(query)
        .sort({ timestamp: -1 })
        .limit(limit)
        .lean();

      return snapshots.map(snap => {
        const loc = snap.locations.find(l => l.entityId === entityId);
        return {
          timestamp: snap.timestamp,
          gameTime: snap.gameTime,
          sceneId: loc?.sceneId || '',
          source: loc?.source || 'unknown',
          confidence: loc?.confidence || 0
        };
      });
    } catch (e) {
      Logger.warn('[WorldLocationService] 历史轨迹查询失败:', e.message);
      return [];
    }
  }

  // ═══════════════════════════════════════════════════════════
  // 辅助方法
  // ═══════════════════════════════════════════════════════════

  static _scheduleSourceToConfidence(source) {
    const map = {
      'creator_lock': 1.0,
      'special': 0.9,
      // ★T1 变卦层（`TD-20260924-T1` 乙案）：**当前本卦**（变卦转正后的"她的规律"）。
      //   · 与 `special` **同级**：两者都是**确定性日程层**（"她此刻应当在哪"，不是概率推断）；
      //   · ★层序**不在这里承担** —— 谁压谁由 `querySchedule` 的层序决定（用压体），
      //     本表只作**观测面读数**（`getCharacterLocation` 原样透出·全仓无按它排序者）；
      //   · ★为什么不复用 `source:'special'`：`source` 会原样流进 `npcMovementMeta.reason`
      //     与各探针 ⇒ 复用会让"之卦"与"本卦"在日志/观测里**不可分辨**（而 T1 的全部意义
      //     正在于两者是**不同本体论层**·`元册33 §三`）。代价 = 本表 + 一处测试白名单（已同批改）。
      'current_hexagram': 0.9,
      'relationship': 0.8,
      'base': 0.6,
      'default': 0.0
    };
    return map[source] ?? 0.5;
  }
}

module.exports = WorldLocationService;