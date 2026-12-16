const Logger = require('../utils/logger');
const SceneNameResolver = require('./sceneNameResolver');

/**
 * 移动辰珠服务
 * 负责查询、格式化移动辰珠（movement bead），供 dialogueService / prompt 注入链路使用。
 *
 * B07-2 从 dialogueService 拆分出来，使其不再承担数据查询与格式化职责。
 */
class MovementBeadService {
  /**
   * 获取最近的移动辰珠
   * 按时间倒序取最近一颗 beadType='movement' 的辰珠
   *
   * ★★P2-D（QIXI-20261021 · P1 行11 / K-10）：**owner/layer 过滤**。
   *   病：A0 之后同一程有 player/scene/character 三面 movement 珠，按 createdAt 取最新会取到
   *   **角色珠/共享珠**（K-10 真库已有旧 character 珠）⇒ 玩家 prompt 把它渲染成"你刚完成一段移动"。
   *   修：玩家 prompt 路径**必传** `{ownerType:'player', ownerId:userId, layer:1}`；
   *   `ownerType`/`layer` 缺省也是 player/1（旧调用方零误伤）；只有 `ownerType` 显式传 `null`
   *   才关掉过滤（测试反事实用）。
   * @param {String} gameId
   * @param {String} saveId
   * @param {String} currentSceneId - 可选，优先匹配到达当前场景的珠子
   * @param {Object} [opts]
   * @param {String|null} [opts.ownerType='player'] - 显式 null ⇒ 不过滤（反事实口）
   * @param {String|null} [opts.ownerId=null]    - 显式 ownerId 才过滤（旧珠 ownerId 可能空）
   * @param {Number|null} [opts.layer=1]         - 显式 null ⇒ 不过滤
   * @returns {Promise<Object|null>}
   */
  static async getRecentMovementBead(gameId, saveId, currentSceneId = null, opts = {}) {
    try {
      if (!gameId || !saveId) return null;

      const { ChronicleV2 } = require('../models');
      const query = { gameId, saveId, beadType: 'movement' };
      const hasFilter = opts && Object.prototype.hasOwnProperty.call(opts, 'ownerType');
      const ownerType = hasFilter ? opts.ownerType : 'player';
      const ownerId = opts && opts.ownerId != null ? String(opts.ownerId) : null;
      const layer = hasFilter ? opts.layer : 1;
      if (ownerType) query.ownerType = ownerType;
      if (ownerId) query.ownerId = ownerId;
      if (layer !== null && layer !== undefined) query.layer = layer;
      if (currentSceneId) {
        query['movementMeta.endScene'] = currentSceneId;
      }

      const bead = await ChronicleV2.findOne(query)
        .sort({ createdAt: -1, _id: -1 })
        .lean();

      if (bead) {
        Logger.info(`[MovementBeadService] 找到移动辰珠: ${bead._id} ${bead.movementMeta?.startScene} → ${bead.movementMeta?.endScene} owner=${bead.ownerType || '-'}`);
      }
      return bead || null;
    } catch (error) {
      Logger.warn('[MovementBeadService] 查询失败:', error.message);
      return null;
    }
  }

  /**
   * CURRENTTRIP · 按 actionId 精确 join 既有 NPC 行程珠（只读审计锚/到发事实）。
   * 禁止退回 getRecentMovementBead：查不到就是 movement_missing，不拿最新旧珠猜本程。
   */
  static async getTripBeadByActionId({ gameId, saveId, ownerId, actionId } = {}) {
    const aid = String(actionId || '').trim();
    if (!gameId || !saveId || !ownerId || !aid) return null;
    try {
      const { ChronicleV2 } = require('../models');
      return await ChronicleV2.findOne({
        gameId,
        saveId,
        beadType: 'movement',
        ownerType: 'character',
        ownerId: String(ownerId),
        $or: [{ clientRequestId: `npc-action:${aid}` }, { 'npcMovementMeta.actionId': aid }]
      }).lean();
    } catch (error) {
      Logger.warn('[MovementBeadService] 当前行程精确 join 失败（降级 movement_missing）:', error.message);
      return null;
    }
  }

  /**
   * ★P2-D（QIXI-20261021 · P1 行5）：**来路包两跳读**——玩家珠 → 共享珠 → `metadata.journeyHandoff`
   *
   * 为什么收在服务层：读侧（dialogueContextBuilder）不该知道共享珠的存在/键名；
   *   两跳查询只此一处（判例㉑）；纯只读、失败返回 null（**无 handoff 不编**）。
   *
   * @param {Object} p
   * @param {String} p.gameId · {String} p.saveId
   * @param {Object|null} p.movementBead 玩家珠（`getRecentMovementBead` 产物）
   * @returns {Promise<Object|null>} `journeyHandoff`（P2-C 落库形状）或 null
   */
  static async getJourneyHandoff({ gameId, saveId, movementBead, nowMs = Date.now(), maxAgeMs = 2 * 60 * 60 * 1000 } = {}) {
    try {
      if (!gameId || !saveId || !movementBead) return null;
      const sharedId = movementBead?.metadata?.sharedMovementBeadId;
      // ══════════════════════════════════════════════════════════════════════
      // ★★P5-乙（2026-11-02 · 雷「可以按此收敛」）：**读侧时效门**
      //   病（真机）：取珠只认 `movementMeta.endScene === 当前场景`，**不认"这一次"**
      //     ⇒ 历史同格旧珠被当"刚刚"（10-25 的「驿站→销魂蚀骨楼」被渲染成
      //       「你与银蕊刚刚一同从「驿站」来到「销魂蚀骨楼」」· P4 实测）。
      //   修：珠龄超窗 ⇒ 视为**无来路包**（回 null ⇒ 渲染器不落段·**宁缺不编**）；
      //     ★不降级成假地名/假时态。
      //   窗：现实 2 小时（≈一时辰）起步 —— ★数值候雷定音；`maxAgeMs: Infinity` ⇒ 完全回旧行为（回滚口）。
      //   ★fail-open：珠**没有** `createdAt`（旧珠/夹具）⇒ **不判龄**（避免误伤既有调用面）。
      // ══════════════════════════════════════════════════════════════════════
      const beadAtMs = Number(new Date(movementBead && movementBead.createdAt)) || 0;
      if (beadAtMs > 0 && nowMs - beadAtMs > maxAgeMs) {
        try {
          const { probe } = require('../utils/probeLogger');
          probe('同行来路-时效门', `判=珠龄超窗 龄h=${((nowMs - beadAtMs) / 3600000).toFixed(1)} 窗=${(maxAgeMs / 3600000).toFixed(1)}h 丢弃=是`);
        } catch (_) { /* 埋点静默 */ }
        return null;
      }
      if (!sharedId) {
        // ════════════════════════════════════════════════════════════════════
        // ★★P5-甲-B（2026-11-02 · 雷定音「走B」）：`/move` 接既定路线后，
        //   玩家珠**自包含** `movementMeta{startScene,endScene,participants,segments}`
        //   ⇒ 来路包可由**珠自身派生**（只读派生·**不改落库形状**·不依赖共享珠）。
        //   · 无 `movementMeta`（旧珠）⇒ null（不编）；
        //   · 缺展示名（`SceneNameResolver` 失败）⇒ null（**不写假地名**·同渲染器红线）；
        //   · `participants` 仍是 id 数组、`participantNames` 仍只读派生（形状红线不破）。
        // ════════════════════════════════════════════════════════════════════
        const mm = (movementBead && movementBead.movementMeta) || {};
        const fromScene = String(mm.startScene || '').trim();
        const toScene = String(mm.endScene || '').trim();
        if (!fromScene || !toScene) return null;
        let fromSceneName = '';
        let toSceneName = '';
        try { fromSceneName = await SceneNameResolver.resolve(gameId, fromScene); } catch (_) {}
        try { toSceneName = await SceneNameResolver.resolve(gameId, toScene); } catch (_) {}
        if (!fromSceneName || !toSceneName) return null;
        const rawParticipants = Array.isArray(mm.participants) ? mm.participants : [];
        const ids = rawParticipants
          .map(p => String((p && typeof p === 'object') ? (p.id || '') : (p || '')))
          .filter(Boolean);
        const nameById = new Map();
        for (const p of rawParticipants) {
          if (p && typeof p === 'object' && p.id && p.name) nameById.set(String(p.id), String(p.name));
        }
        for (const seg of (Array.isArray(mm.segments) ? mm.segments : [])) {
          if (seg && seg.speakerId && seg.speakerName && !nameById.has(String(seg.speakerId))) {
            nameById.set(String(seg.speakerId), String(seg.speakerName));
          }
        }
        const participantNames = ids.map(id => nameById.get(id) || '').filter(Boolean);
        return {
          playerBeadId: String(movementBead.entryId || movementBead._id || ''),
          fromScene,
          toScene,
          fromSceneName,
          toSceneName,
          participants: ids,
          participantNames,
          derivedFrom: 'movementBead'
        };
      }
      const { ChronicleV2 } = require('../models');
      const shared = await ChronicleV2.findOne({
        gameId,
        saveId,
        entryId: String(sharedId),
        ownerType: 'scene'
      }).lean();
      const handoff = shared && shared.metadata && shared.metadata.journeyHandoff;
      if (!handoff || typeof handoff !== 'object') return null;
      // ══════════════════════════════════════════════════════════════════════
      // ★★P3-D（P3 反核发现·P1）：handoff.participants 是**id 字符串**（P2-C 从
      //   `movementMeta.participants` 复制），而渲染器要的是**名字**（"你与银蕊…"）。
      //   P2-D 的 R1 夹具用 `[{id,name}]` 对象——**非权威形状** ⇒ 真链路渲染成
      //   "你刚刚从 A 来到 B"（同行名与"不是独自在此"全丢，P0-2 的目标没达成）。
      //   ⇒ 读口补 `participantNames`（只读派生，不改 handoff 落库形状，P2-E 仍读原键）：
      //     ① 玩家珠 `metadata.departureAnchor.participants`（P2-C 已落 `[{id,name}]`，主源）；
      //     ② 共享珠 `movementMeta.segments[].speakerId/speakerName`（兜底，AI 正文已归属）。
      //   都取不到 ⇒ 空数组（渲染器退化为"同行者/你刚刚"诚实态，不编名字）。
      // ══════════════════════════════════════════════════════════════════════
      const ids = Array.isArray(handoff.participants)
        ? handoff.participants.map(p => String((p && typeof p === 'object') ? (p.id || '') : (p || ''))).filter(Boolean)
        : [];
      const nameById = new Map();
      const anchor = movementBead?.metadata?.departureAnchor;
      for (const p of (Array.isArray(anchor && anchor.participants) ? anchor.participants : [])) {
        if (p && p.id && p.name) nameById.set(String(p.id), String(p.name));
      }
      for (const seg of (Array.isArray(shared?.movementMeta?.segments) ? shared.movementMeta.segments : [])) {
        if (seg && seg.speakerId && seg.speakerName && !nameById.has(String(seg.speakerId))) {
          nameById.set(String(seg.speakerId), String(seg.speakerName));
        }
      }
      const participantNames = ids.map(id => nameById.get(id) || '').filter(Boolean);
      return { ...handoff, participantNames };
    } catch (error) {
      Logger.warn('[MovementBeadService] 来路包读取失败（降级为无 handoff）:', error.message);
      return null;
    }
  }

  /**
   * ★★G3-0（T-10 · P1-20261021-G3 §一 G3-3/4/5/6）· **行程回看单读口**
   *
   * 唯一取数面 = **玩家珠**：`{gameId, saveId, beadType:'movement', ownerType:'player', layer:1}`。
   *   · A0 三面去重：共享珠（scene）/角色珠（character）**不取**（同一程只回玩家面 1 条）；
   *   · `layer:1` 硬过滤：C2 的 `moveCondensed` L2 日记录**不当珠级行程**（P1 新前置）；
   *   · 同行判据 = `_resolveCompanionCharacterIds`（Y-15 权威：participants−ownerId；旧珠回落
   *     `metadata.companionCharacterId`）——判据只此一处（P1 Y-G7）；
   *   · 名字**后端解析**：`Character.find(...).select('name')`；解析不到 ⇒ 丢弃、不裸 id（G3-6）；
   *   · 起止场景走 `SceneNameResolver.resolve`，失败「某处/彼处」，**不写 sceneId/拼音**（G3-6/禁做 10）。
   *
   * 只读：无写库、无 `dialogueHistory`/`movementHistory`（G3-8）。
   *
   * @param {Object} p
   * @param {String} p.saveId
   * @param {String} p.gameId  ★路由从 UserSave 派生（不信任前端传值）
   * @param {String|null} [p.npcId=null] 只列「同行含该 NPC」的行程（participants 过滤；旧珠 companionCharacterId 兜底）
   * @param {Number} [p.limit=20] 默认 20 / 上限 50
   * @param {Number} [p.offset=0]
   * @returns {Promise<{total:Number,hasMore:Boolean,journeys:Array,companions:Array,unresolved:Number,limit:Number,offset:Number}>}
   */
  static async listJourneys({ saveId, gameId, npcId = null, limit = 20, offset = 0 } = {}) {
    const empty = { total: 0, hasMore: false, journeys: [], companions: [], unresolved: 0, limit: 20, offset: 0 };
    if (!saveId || !gameId) return empty;
    try {
      const { ChronicleV2, Character } = require('../models');

      const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);
      const off = Math.max(parseInt(offset, 10) || 0, 0);

      // 基查询（**不含 npcId**）：用于 total/companions 的稳定口径（companions 不随筛选抖动）
      const baseQuery = { gameId, saveId, beadType: 'movement', ownerType: 'player', layer: 1 };
      const npc = npcId == null ? '' : String(npcId);
      const pageQuery = npc
        ? {
          ...baseQuery,
          // ★旧珠可能只有 companionCharacterId（无 participants 数组）⇒ 两种载体都认
          $or: [
            { 'movementMeta.participants': npc },
            { 'metadata.companionCharacterId': npc }
          ]
        }
        : baseQuery;

      const total = await ChronicleV2.countDocuments(pageQuery);
      const rows = await ChronicleV2.find(pageQuery)
        .sort({
          'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1,
          createdAt: -1, _id: -1
        })
        .skip(off)
        .limit(lim)
        .lean();

      // 本次页内所有同行 id → 一次性取名（批量；解析不到丢弃，不裸 id）
      const companionIdsByBead = new Map();
      const allCompanionIds = new Set();
      for (const bead of rows) {
        const ids = this._resolveJourneyCompanionIds(bead);
        companionIdsByBead.set(String(bead.entryId || bead._id), ids);
        for (const id of ids) allCompanionIds.add(id);
      }
      const nameById = await this._loadCharacterNames([...allCompanionIds]);
      let unresolved = 0;

      const sceneNameCache = new Map();
      const resolveSceneName = async (sceneId, fallback) => {
        const sid = String(sceneId || '');
        if (!sid) return fallback;
        if (!sceneNameCache.has(sid)) {
          let name = '';
          try { name = await SceneNameResolver.resolve(gameId, sid); } catch (_) { name = ''; }
          sceneNameCache.set(sid, name && name !== '某处' ? name : fallback);
        }
        return sceneNameCache.get(sid);
      };

      const journeys = [];
      for (const bead of rows) {
        const mm = bead.movementMeta || {};
        const ids = companionIdsByBead.get(String(bead.entryId || bead._id)) || [];
        const participants = [];
        for (const id of ids) {
          const name = nameById.get(id);
          if (name) participants.push({ id, name });
          else unresolved++;   // ★解析不到 ⇒ 丢弃（不编名、不裸 id）
        }
        journeys.push({
          entryId: bead.entryId || null,
          fromScene: String(mm.startScene || ''),
          toScene: String(mm.endScene || ''),
          fromSceneName: await resolveSceneName(mm.startScene, '某处'),
          toSceneName: await resolveSceneName(mm.endScene, '彼处'),
          pathHexagram: mm.pathHexagram || '',
          breathCount: Number(mm.breathCount) || (Array.isArray(mm.segments) ? mm.segments.length : 0),
          maxBreaths: Number(mm.maxBreaths) || null,
          isIncomplete: !!mm.isIncomplete,
          gameTime: bead.spacetime ? { ...bead.spacetime } : null,
          segments: Array.isArray(mm.segments) ? mm.segments : [],
          participants,
          createdAt: bead.createdAt || null
        });
      }

      // companions（全档口径）：**按珠去重**后计数 + Character 批量取名；未解析 id 丢弃
      //   ★★P3-G3 修正（P3 反核发现）：`/open` 现代路径**同时**写 `movementMeta.participants`
      //   与 `metadata.companionCharacterId`（playerMovementBeadService:~2594 实读）⇒
      //   原"participants 聚合 + legacy 聚合相加"会把**同一珠的同一 NPC 计两次**（真库探针：
      //   3 程同行被算成 4）。改为每珠先用 `$setUnion` 合并两载体、再 unwind/group：
      //   同一珠同一 companion 只算 1 程；旧珠只有 legacy 也能命中。
      const ownerIds = (await ChronicleV2.distinct('ownerId', baseQuery)).filter(Boolean).map(String);
      const byCompanion = await ChronicleV2.aggregate([
        { $match: baseQuery },
        {
          $project: {
            ids: {
              $setUnion: [
                { $ifNull: ['$movementMeta.participants', []] },
                {
                  $cond: [
                    {
                      $and: [
                        { $ne: [{ $ifNull: ['$metadata.companionCharacterId', null] }, null] },
                        { $ne: [{ $ifNull: ['$metadata.companionCharacterId', ''] }, ''] }
                      ]
                    },
                    ['$metadata.companionCharacterId'],
                    []
                  ]
                }
              ]
            }
          }
        },
        { $unwind: '$ids' },
        { $match: { ids: { $nin: ownerIds } } },
        { $group: { _id: '$ids', count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
        { $limit: 20 }
      ]);
      const countById = new Map();
      for (const r of byCompanion) {
        const id = String(r && r._id != null ? r._id : '');
        if (!id) continue;
        countById.set(id, (countById.get(id) || 0) + (Number(r.count) || 0));
      }
      const companionNameById = await this._loadCharacterNames([...countById.keys()]);
      const companions = [];
      for (const [id, count] of [...countById.entries()].sort((a, b) => b[1] - a[1])) {
        const name = companionNameById.get(id);
        if (name) companions.push({ id, name, count });
        else unresolved++;
      }

      return {
        total,
        hasMore: off + journeys.length < total,
        journeys,
        companions,
        unresolved,
        limit: lim,
        offset: off
      };
    } catch (error) {
      Logger.warn('[MovementBeadService] 行程回看查询失败（降级为空）:', error.message);
      return empty;
    }
  }

  /**
   * 同行者 id 解析（Y-15 权威，判据只此一处）：复用 `playerMovementBeadService._resolveCompanionCharacterIds`
   * ——participants 去 ownerId；空则回落 `metadata.companionCharacterId`（A0 前旧珠）。
   * ★跨模块只调这一处；若服务不可用 ⇒ 返空（读口降级，不自己再造第二份解释）。
   */
  static _resolveJourneyCompanionIds(bead) {
    try {
      const PlayerMovementBeadService = require('./playerMovementBeadService');
      if (typeof PlayerMovementBeadService._resolveCompanionCharacterIds === 'function') {
        return PlayerMovementBeadService._resolveCompanionCharacterIds(bead).map(String);
      }
    } catch (_) { /* 降级 */ }
    // 纵深防御（不编名/不编 id；只做最小等价）
    const mm = (bead && bead.movementMeta) || {};
    const ownerId = String((bead && bead.ownerId) || '');
    return [...new Set((Array.isArray(mm.participants) ? mm.participants : [])
      .map(p => String(p || '')).filter(Boolean).filter(id => id !== ownerId))];
  }

  /** 批量取角色展示名：`Map<id, name>`（解析不到的名字为空串 ⇒ 调用方丢弃，不裸 id） */
  static async _loadCharacterNames(ids) {
    const map = new Map();
    const clean = [...new Set((ids || []).map(String).filter(Boolean))];
    if (clean.length === 0) return map;
    try {
      const { Character } = require('../models');
      const docs = await Character.find({ _id: { $in: clean } }).select('name').lean();
      for (const d of docs || []) {
        const id = String(d._id || d.characterId || '');
        const name = String(d.name || d.characterName || '').trim();
        if (id && name) map.set(id, name);
      }
    } catch (error) {
      Logger.warn('[MovementBeadService] 同行者取名失败（降级为空名）:', error.message);
    }
    return map;
  }

  /**
   * 将移动辰珠格式化为 Prompt 段落
   * @param {Object} bead
   * @returns {String}
   */
  static formatMovementBeadContent(bead) {
    if (!bead || !bead.movementMeta) return '';
    const { startScene, endScene, segments = [], pathHexagram = '' } = bead.movementMeta;
    // GW-013 工序4：展示名走 SceneNameResolver 同步缓存（生产端已 warm；冷缓存回退「某处/彼处」，拼音永不进文案）
    const startName = startScene ? SceneNameResolver.resolveSync(bead.gameId, startScene) : '某处';
    const endName = endScene ? SceneNameResolver.resolveSync(bead.gameId, endScene) : '彼处';

    const lines = [`你刚完成一段移动：${startName} → ${endName}${pathHexagram ? '（路径卦象：' + pathHexagram + '）' : ''}`];
    for (const seg of segments) {
      if (seg.text) {
        lines.push(`  · ${seg.text}`);
      }
    }
    return lines.join('\n');
  }
}

module.exports = MovementBeadService;
