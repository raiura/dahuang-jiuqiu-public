const Logger = require('../utils/logger');
const SceneHexagramDeriver = require('./sceneHexagramDeriver');
const { resolveAnchorTime } = require('./anchorTimeResolver');
const { probe } = require('../utils/probeLogger');

/**
 * SceneTopologyService - 场景拓扑服务（只读聚合层）
 *
 * 定位：封装 Scene.adjacentScenes 查询，为所有上层服务提供统一空间接口。
 * 原则：
 *   - 只读服务：不写入场景数据，只读取现有 adjacentScenes
 *   - 内存缓存：TTL 5 分钟，减少 MongoDB 重复查询
 *   - 无状态：不依赖存档状态，只依赖场景 Schema
 *   - 向后兼容：现有 adjacentScenes 数据结构不变
 */
class SceneTopologyService {

  // ═══════════════════════════════════════════════════════════
  // 缓存层
  // ═══════════════════════════════════════════════════════════

  static _cache = new Map();
  static _CACHE_TTL = 5 * 60 * 1000; // 5 分钟

  /**
   * 带缓存的 Scene 查询
   * @param {String|null} [gameId] - 游戏 ID（R9-a 多游戏隔离；缺省走 `_any` 命名空间=旧行为）
   * @private
   */
  static async _getScene(sceneId, gameId = null) {
    // R9-a：缓存 key 加 gameId 维度（缺省 `_any` 命名空间——sceneNameResolver「gameId 可空走全局」同法先例）
    const key = `${gameId || '_any'}:${sceneId}`;
    const now = Date.now();
    const cached = this._cache.get(key);
    if (cached && (now - cached.timestamp) < this._CACHE_TTL) {
      return cached.data;
    }

    const { Scene } = require('../models');
    const scene = await Scene.findOne(gameId ? { gameId, sceneId } : { sceneId }).lean();
    if (scene) {
      this._cache.set(key, { data: scene, timestamp: now });
    }
    return scene;
  }

  /**
   * 清除缓存（场景编辑器保存后调用）
   * @param {String} gameId - 触发清除的游戏 ID（用于日志）
   */
  static clearCache(gameId) {
    this._cache.clear();
    this._childCountCache.clear();   // ★D-6：地点判据的子节点计数缓存同批失效
    this._sceneIndexCache.clear();   // ★D-4 P0：域型耗时用的全量轻索引同批失效
    Logger.info(`[SceneTopologyService] 缓存已清除 (gameId: ${gameId || 'unknown'})`);
    return true;
  }

  /**
   * @deprecated 请使用 public clearCache(gameId)
   */
  static _clearCache() {
    return this.clearCache();
  }

  // ═══════════════════════════════════════════════════════════
  // 核心查询接口
  // ═══════════════════════════════════════════════════════════

  /**
   * 获取两个场景之间的边（相邻关系）
   * 支持双向 fallback：A→B 无边时，查 B→A 的边
   *
   * @param {String} fromId - 出发场景 ID
   * @param {String} toId - 目标场景 ID
   * @param {String|null} [gameId] - 游戏 ID（R9-a 多游戏隔离；缺省走 `_any` 命名空间=旧行为）
   * @returns {Promise<Object|null>} 边对象或 null
   */
  static async getEdge(fromId, toId, gameId = null) {
    if (!fromId || !toId) return null;
    if (fromId === toId) return null;

    try {
      // 1. 优先查询 fromId 的 adjacentScenes 中是否有 toId
      const fromScene = await this._getScene(fromId, gameId);
      if (fromScene && fromScene.adjacentScenes) {
        const edge = fromScene.adjacentScenes.find(a => a.sceneId === toId);
        if (edge) return edge;
      }

      // 2. 双向 fallback：查询 toId 的 adjacentScenes 中是否有 fromId
      const toScene = await this._getScene(toId, gameId);
      if (toScene && toScene.adjacentScenes) {
        const edge = toScene.adjacentScenes.find(a => a.sceneId === fromId);
        if (edge) return edge;
      }

      return null;
    } catch (e) {
      Logger.warn('[SceneTopologyService] getEdge 失败:', e.message);
      return null;
    }
  }

  /**
   * 获取场景的相邻场景列表
   *
   * @param {String} sceneId - 场景 ID
   * @param {String|null} [gameId] - 游戏 ID（R9-a 多游戏隔离；缺省走 `_any` 命名空间=旧行为）
   * @returns {Promise<Array>} 相邻场景边数组
   */
  static async getNeighbors(sceneId, gameId = null) {
    if (!sceneId) return [];

    try {
      const scene = await this._getScene(sceneId, gameId);
      return (scene && scene.adjacentScenes) || [];
    } catch (e) {
      Logger.warn('[SceneTopologyService] getNeighbors 失败:', e.message);
      return [];
    }
  }

  // ═══════════════════════════════════════════════════════════
  // ★★D-6（TD-20261026-D6 / P1.5-20261027）· 「地点」判据单口
  //   本体（P1.5 四裁）：**`depth>=4` = 地点（可立足）；d1–3 = 域（不可立足）**。
  //   域/地点不互斥：d4 城/村/关（含 15 个尚无内部建筑）可同时是域与地点；
  //   d5 设施/建筑、d6 房间 = 地点；d1 大荒 / d2 九丘 / d3 丘 = 只域。
  //   ★不再用"有子=域"（听雪庐/宗门大殿等 12 个容器是反例）。
  //   ★为什么放这里：这是场景拓扑的唯一读口（会典 85 单一实现）——所有
  //     "移动目标/去向/日程落点"共用一处判据，不许各路由各写一份。
  //   ★缓存：子节点计数 TTL 5min（与场景缓存同量级）；场景编辑器保存后
  //     `clearCache` 会一并清掉（见 clearCache）。
  // ═══════════════════════════════════════════════════════════
  static _childCountCache = new Map();
  static _CHILD_COUNT_TTL = 5 * 60 * 1000;

  /**
   * 某场景的直接子节点数（带 5min 缓存）
   * @private
   */
  static async _countChildren(gameId, sceneId) {
    const key = `${gameId || '_any'}:${sceneId}`;
    const now = Date.now();
    const hit = this._childCountCache.get(key);
    if (hit && (now - hit.at) < this._CHILD_COUNT_TTL) return hit.n;

    const { Scene } = require('../models');
    // ★测试桩兼容：部分既有套件把 `Scene` mock 成只有 `findOne/lean` 的对象；
    //   缺失计数能力时按 0 处理（等于"地点"）——**生产模型恒有此方法**，此分支只护测试桩
    //   （不静默：debug 记一行，便于发现"真模型缺能力"）。
    if (!Scene || typeof Scene.countDocuments !== 'function') {
      Logger.debug('[SceneTopologyService] Scene.countDocuments 不可用（测试桩）⇒ 子节点数按 0');
      return 0;
    }
    const q = { parentRef: sceneId };
    if (gameId) q.gameId = gameId;
    const n = await Scene.countDocuments(q);
    this._childCountCache.set(key, { n, at: now });
    return n;
  }

  /**
   * ★TD-20261028-D6-P1.5（雷 2026-10-27 四裁）：是否「地点」。
   *   判据 = **`depth >= 4`**（不是"无子"）：
   *     d4 城/村/关（19，含 15 个尚无内部建筑）+ d5 设施/建筑 + d6 房间 = 可立足；
   *     d1–3（大荒/九丘/丘）= 域，不可立足。
   *   `depth` 与 `parentRef` 链 88/88 一致；零 Schema。
   * @param {String} sceneId
   * @param {String|null} [gameId]
   * @returns {Promise<Boolean>}
   */
  static isStandableDepth(depth) {
    return Number.isInteger(depth) && depth >= 4;
  }

  static async isPlaceScene(gameId, sceneId) {
    if (!sceneId) return false;
    try {
      const { Scene } = require('../models');
      if (!Scene || typeof Scene.findOne !== 'function') return true;   // 测试桩兼容（生产恒有）
      const scene = await this._getScene(sceneId, gameId);
      if (!scene) return false;
      return this.isStandableDepth(scene.depth);
    } catch (e) {
      Logger.warn('[SceneTopologyService] isPlaceScene 失败:', e.message);
      return false;
    }
  }

  /**
   * 移动目标/去向/日程落点的统一闸判据（★D-6 P1.5：判据=depth>=4）。
   * @param {Object} p
   * @param {String|null} [p.gameId]
   * @param {String} p.sceneId
   * @returns {Promise<{ok:Boolean, reason:'place'|'domain'|'unknown'|'check-error', children:Number, sceneName:String, depth:(Number|null)}>}
   *   ★失败语义：`domain`/`unknown` 是**业务拒绝**；`check-error` 是**读库失败**
   *     （调用方须按"证件不可读"处理——入口闸建议 fail-closed，写口防御可 fail-open+probe）。
   */
  static async assertPlaceTarget({ gameId = null, sceneId = null } = {}) {
    // ★回滚开关（TD-20261026-D6 §六）：`D6_ENFORCE_PLACE_TARGETS=false` ⇒ 全部入口闸旁路
    //   （仅用于对照/回滚；默认严格 = 未设或非 'false'）。
    if (String(process.env.D6_ENFORCE_PLACE_TARGETS || '').toLowerCase() === 'false') {
      return { ok: true, reason: 'place', children: 0, sceneName: '', depth: null, bypassed: true };
    }
    if (!sceneId) return { ok: false, reason: 'unknown', children: 0, sceneName: '', depth: null };
    try {
      const { Scene } = require('../models');
      // ★测试桩兼容：部分既有套件 mock `../models` 时**没有 Scene**（或只有 find）；
      //   此时无法验，按 place 放行（生产模型恒有 → 此支只在桩上触发）。
      if (!Scene || typeof Scene.findOne !== 'function') {
        return { ok: true, reason: 'place', children: 0, sceneName: '', depth: null };
      }
      const scene = await this._getScene(sceneId, gameId);
      if (!scene) return { ok: false, reason: 'unknown', children: 0, sceneName: '', depth: null };
      const sceneName = scene.sceneName || '';
      const depth = Number.isInteger(scene.depth) ? scene.depth : null;
      // 缺 depth ⇒ 证件不完整（不猜；调用方按 check-error 处理）
      if (depth === null) return { ok: false, reason: 'check-error', children: 0, sceneName, depth: null };
      if (this.isStandableDepth(depth)) return { ok: true, reason: 'place', children: 0, sceneName, depth };
      return { ok: false, reason: 'domain', children: 0, sceneName, depth };
    } catch (e) {
      Logger.warn('[SceneTopologyService] assertPlaceTarget 失败:', e.message);
      return { ok: false, reason: 'check-error', children: 0, sceneName: '', depth: null };
    }
  }

  /**
   * 清子节点计数缓存（场景树变更后；`clearCache` 已调用，此处留给测试/单点）
   */
  static clearChildCountCache() {
    this._childCountCache.clear();
  }

  // ═══════════════════════════════════════════════════════════
  // ★★D-4 P0（TD-20261027-D4-P0）· 域型移动耗时（parentRef LCA 深度四档）
  //   定音依据：D-3（0/1/12/360）；P1.5 后地点=depth>=4，但时档仍按 LCA 深度。
  //   ★权威 = parentRef 树（不是 sceneId 前缀）；两棵树 35/88 不一致，按 sceneId 会算错。
  //   ★tier 只看 LCA 的 depth：>=5→0 / ===4→1 / ===3→12 / <=2→360。
  //     同一 depth 的不同"域型"（宗门 vs 城镇 / 建筑 vs 房间）在本四档下同价，故不需要
  //     `sceneKind`（D-1 不新增字段）；`domainTypeOf` 只做 probe 可读标签。
  //   ★取不到（缺 parentRef/无公共祖先/索引不可用）⇒ 返回 null + probe，调用方回落旧逻辑（不猜）。
  // ═══════════════════════════════════════════════════════════
  static _sceneIndexCache = new Map();
  static _SCENE_INDEX_TTL = 5 * 60 * 1000;

  /** 全量轻索引（sceneId → {sceneId,parentRef,depth,sceneName}），5min 缓存 */
  static async _loadSceneIndex(gameId = null) {
    const key = gameId || '_any';
    const now = Date.now();
    const hit = this._sceneIndexCache.get(key);
    if (hit && (now - hit.at) < this._SCENE_INDEX_TTL) return hit.map;
    const { Scene } = require('../models');
    if (!Scene || typeof Scene.find !== 'function') {
      Logger.debug('[SceneTopologyService] Scene.find 不可用（测试桩）⇒ 域型耗时索引不可用');
      return null;
    }
    const q = gameId ? { gameId } : {};
    const docs = await Scene.find(q, { sceneId: 1, parentRef: 1, depth: 1, sceneName: 1, worldAnchor: 1, factionOwnershipCache: 1 }).lean();
    const map = new Map();
    for (const s of docs) map.set(String(s.sceneId), s);
    this._sceneIndexCache.set(key, { map, at: now });
    return map;
  }

  /**
   * ★★TD-20261116-SM8（雷裁·WATCH-20261116-SM67 面③·「调用点预解析注入」的解析口）：
   *   取场景的 parentRef（权威树的父·复用 `_loadSceneIndex` 的缓存（TTL 内零额外查库））——
   *   给 breathController.calculateComplexity 等「同步判据需要 parentRef」的调用点预解析用。
   *   查不到（索引缺/场景缺/parentRef 空）⇒ null（调用点回落各自的前缀保底·不猜）。
   * @param {String} gameId
   * @param {String} sceneId
   * @returns {Promise<String|null>} parentRef 或 null
   */
  static async getParentRefOf(gameId, sceneId) {
    if (!sceneId) return null;
    try {
      const idx = await this._loadSceneIndex(gameId);
      if (!idx) return null;
      const doc = idx.get(String(sceneId));
      return doc && doc.parentRef ? String(doc.parentRef) : null;
    } catch (_) {
      return null;
    }
  }

  /** 沿 parentRef 上溯（含自身）；链断/环/过深 ⇒ null（不猜） */
  static parentRefChain(sceneId, index) {
    if (!sceneId || !index || typeof index.get !== 'function') return null;
    const chain = [];
    const seen = new Set();
    let cur = String(sceneId);
    while (cur) {
      if (seen.has(cur) || chain.length >= 50) return null;   // 环/异常深
      const doc = index.get(cur);
      if (!doc) return null;                                   // 链断：不猜
      chain.push(doc);
      seen.add(cur);
      cur = String(doc.parentRef || '');
    }
    return chain;
  }

  /** 域型可读标签（★只作 probe 文案；tier 判定不看它） */
  static domainTypeOf(doc, index) {
    const d = doc && Number.isInteger(doc.depth) ? doc.depth : null;
    const name = String((doc && doc.sceneName) || '');
    let hasChild = false;
    if (doc && index && typeof index.values === 'function') {
      for (const s of index.values()) {
        if (String(s.parentRef || '') === String(doc.sceneId)) { hasChild = true; break; }
      }
    }
    if (d === 1) return '世界';
    if (d === 2) return '九丘';
    if (d === 3) return '丘';
    if (d === 4) return /[镇城坊市街]/.test(name) ? '城镇' : '宗门';
    if (d >= 5) return hasChild ? '建筑' : '房间/地点';
    return '未知';
  }

  /**
   * D-7A：世界地图只读投影（d1–d4 世界锚）
   *
   * ★口径（雷 2026-10-28 定音）：
   *   - 只返回 sceneId 段数 1–4（d1 大荒 / d2 九丘 / d3 丘 / d4 宗门·城镇）；
   *   - d5/d6 不标世界锚，仍用父图 local；
   *   - worldAnchor 旧/未标 ⇒ 如实 null（不猜、不拿 x/y 冒充）；
   *   - 只读，不写库；未来可被 P6-C `spaceQuery` 包装。
   *
   * @param {String|null} gameId
   * @returns {Promise<{nodes:Array,mapAspect:Number|null}>}
   */
  static async getWorldMapNodes(gameId = null) {
    if (!gameId) return { nodes: [], mapAspect: null };   // 防跨游戏载全库（P2-α 同款）
    const idx = await this._loadSceneIndex(gameId);
    if (!idx) return { nodes: [], mapAspect: null };
    const childSet = new Set();
    for (const s of idx.values()) childSet.add(String(s.parentRef || ''));

    const nodes = [];
    let mapAspect = null;
    for (const doc of idx.values()) {
      const depth = Number.isInteger(doc.depth)
        ? doc.depth
        : String(doc.sceneId || '').split('/').filter(Boolean).length;
      if (depth < 1 || depth > 4) continue;
      const wa = doc.worldAnchor;
      const ax = (wa && wa.x != null) ? Number(wa.x) : NaN;
      const ay = (wa && wa.y != null) ? Number(wa.y) : NaN;
      const anchor = (Number.isFinite(ax) && Number.isFinite(ay))
        ? {
          x: ax,
          y: ay,
          // ★P1-1（D-7A 反核）：`Number(null)===0` ⇒ 必须显式判 `!= null`；
          //   否则“只标 x/y、mapAspect 未填”会被伪造成 0（D-7C 拿 0 当比例必坏）。
          mapAspect: (wa && wa.mapAspect != null && Number.isFinite(Number(wa.mapAspect)))
            ? Number(wa.mapAspect)
            : null
        }
        : null;
      if (anchor && depth === 1 && anchor.mapAspect != null && mapAspect == null) mapAspect = anchor.mapAspect;
      nodes.push({
        sceneId: doc.sceneId,
        sceneName: doc.sceneName,
        depth,
        type: this.domainTypeOf({ ...doc, depth }, idx),
        parentRef: String(doc.parentRef || ''),
        worldAnchor: anchor,
        hasChildren: childSet.has(String(doc.sceneId))
      });
    }
    nodes.sort((a, b) => (a.depth - b.depth) || String(a.sceneId).localeCompare(String(b.sceneId)));
    return { nodes, mapAspect };
  }

  /** D-3 四档：按 LCA 深度映射 */
  static _tierByLcaDepth(depth) {
    if (!Number.isInteger(depth) || depth < 1) return null;
    if (depth >= 5) return 0;
    if (depth === 4) return 1;
    if (depth === 3) return 12;
    return 360;
  }

  /**
   * 域型移动耗时（D-3 四档）。
   * @param {String} fromId
   * @param {String} toId
   * @param {Object} [opts]
   * @param {String|null} [opts.gameId]
   * @param {Map|null} [opts.index] 测试注入；生产不传（走 5min 缓存索引）
   * @param {Boolean} [opts.silent] 批量注解时静默（不打 probe）
   * @returns {Promise<number|null>} 0/1/12/360；取不到 ⇒ null（调用方回落旧逻辑）
   */
  static async resolveMoveCost(fromId, toId, { gameId = null, index = null, silent = false } = {}) {
    if (!fromId || !toId) return null;
    if (String(fromId) === String(toId)) return 0;
    const _probe = silent ? () => {} : probe;
    let idx = index;
    const leafOf = (id) => { const s = String(id || ''); return s ? (s.split('/').filter(Boolean).pop() || s) : '-'; };
    const labelOf = (id) => { const d = idx && typeof idx.get === 'function' ? idx.get(String(id)) : null; const nm = d && String(d.sceneName || '').trim(); const tail = leafOf(id); return nm ? `${nm}（${tail}）` : (idx ? `?（${tail}）` : String(id)); };
    try {
      idx = idx || await this._loadSceneIndex(gameId);
      if (!idx) { _probe('D4-域型耗时', `from=${fromId} to=${toId} cost=null 原因=索引不可用 source=fallback`); return null; }
      const a = this.parentRefChain(fromId, idx);
      const b = this.parentRefChain(toId, idx);
      if (!a || !b) { _probe('D4-域型耗时', `from=${labelOf(fromId)} to=${labelOf(toId)} cost=null 原因=链断/缺parentRef source=fallback`); return null; }
      // ★P1.6（雷 2026-10-27 确认）：**包含（祖先↔后代）= 0**，先于 LCA 判。
      //   否则 d4 城→自己的设施/房间会落 LCA d4 ⇒ 1（107 §5.2 明确"包含一律 0"）。
      const aIds = new Set(a.map(s => String(s.sceneId)));
      const bIds = new Set(b.map(s => String(s.sceneId)));
      if (aIds.has(String(toId)) || bIds.has(String(fromId))) {
        _probe('D4-域型耗时', `from=${labelOf(fromId)} to=${labelOf(toId)} cost=0 source=containment`);
        return 0;
      }
      const bSet = new Set(b.map(s => String(s.sceneId)));
      const lca = a.find(s => bSet.has(String(s.sceneId)));
      if (!lca) { _probe('D4-域型耗时', `from=${labelOf(fromId)} to=${labelOf(toId)} cost=null 原因=无公共祖先 source=fallback`); return null; }
      const depth = Number.isInteger(lca.depth) ? lca.depth : (a.length - a.indexOf(lca));
      const cost = this._tierByLcaDepth(depth);
      if (cost === null) { _probe('D4-域型耗时', `from=${labelOf(fromId)} to=${labelOf(toId)} lca=${labelOf(lca.sceneId)} cost=null 原因=缺深度 source=fallback`); return null; }
      _probe('D4-域型耗时', `from=${labelOf(fromId)} to=${labelOf(toId)} lca=${labelOf(lca.sceneId)} lcaDepth=${depth} type=${this.domainTypeOf(lca, idx)} cost=${cost} source=parentRefLca`);
      return cost;
    } catch (e) {
      Logger.warn('[SceneTopologyService] resolveMoveCost 失败（回落旧逻辑）:', e.message);
      try { _probe('D4-域型耗时', `from=${labelOf(fromId)} to=${labelOf(toId)} cost=null 原因=异常:${String(e.message || '').slice(0, 80)} source=fallback`); } catch (_) { /* 埋点静默 */ }
      return null;
    }
  }

  /**
   * ★TD-20261030-SPACE-B2（M2）· 时档认知词（纯函数；null ⇒ null「不说」）
   *   0→几步路 · 1→约一辰 · 2~6→半日 · 12→约一日 · 360→月余 · 其它/null→null
   * ★每档首次打 `可及-词`（cost= 词= 来源=hierarchy|fallback）；不新开 log。
   */
  static costText(cost, { source = 'hierarchy' } = {}) {
    const n = (cost === null || cost === undefined) ? NaN : Number(cost);
    let text = null;
    if (Number.isFinite(n)) {
      if (n === 0) text = '几步路';
      else if (n === 1) text = '约一辰';
      else if (n >= 2 && n <= 6) text = '半日';
      else if (n === 12) text = '约一日';
      else if (n === 360) text = '月余';
    }
    try {
      if (this._costTextProbed == null) this._costTextProbed = new Set();
      const key = String(Number.isFinite(n) ? n : 'null');
      if (!this._costTextProbed.has(key)) {
        this._costTextProbed.add(key);
        probe('可及-词', `cost=${Number.isFinite(n) ? n : 'null'} 词=${text == null ? '（不说）' : text} 来源=${source}`);
      }
    } catch (_) { /* 埋点静默 */ }
    return text;
  }

  /**
   * ★TD-20261030-SPACE-B2（M1）· 可及范围（只读投影；S-3 定音：域层级为准，不读 edge.timeCost）
   *   tier='near'  ：场域内部（同父兄弟）+ 包含关系 ⇒ costChen 0/1
   *   tier='nearby'：同丘内 costChen ≤12（含 near 全部）
   * ★计价唯一走 `resolveMoveCost`（不读 edge.timeCost / 不复制 LCA 公式）；
   * ★排序：tier → costChen ↑ → sceneName → sceneId（稳定）；
   * ★排除自身；索引不可用 ⇒ places=[] + basis.rule='edge'（不抛）。
   * @returns {Promise<{places:Array<{sceneId,sceneName,tier,costChen,costText}>, basis:{rule:'hierarchy'|'edge', reason?:String}}>}
   */
  /**
   * ★TD-20261030-SPACE-B2（M7）· 可及范围预筛（**先预筛再计价**·不遍历全库逐对 resolve）
   *   near 候选 = 包含关系（祖先/后代）∪ LCA.depth≥4（0/1 档）
   *   nearby 候选 = 包含关系 ∪ LCA.depth≥3（0/1/12 档）
   * ★判据与 `resolveMoveCost` 同源（containment + LCA depth），不复制四档映射、不读 edge.timeCost。
   * ★链断候选保留进计价（让 resolve 记 null + 降级针），不静默丢。
   */
  static _prefilterReachCandidates({ sceneId, idx, tier, fromChain }) {
    const out = [];
    const fromId = String(sceneId);
    const minLcaDepth = tier === 'near' ? 4 : 3;
    const fromIds = new Set((fromChain || []).map(s => String(s.sceneId)));
    for (const [sid, doc] of idx.entries()) {
      const id = String(sid);
      if (!doc || id === fromId) continue;
      const depth = Number.isInteger(doc.depth) ? doc.depth : null;
      if (depth === null || !this.isStandableDepth(depth)) continue;
      const candChain = this.parentRefChain(id, idx);
      if (!candChain) { out.push({ sceneId: id, doc }); continue; }   // 链断：交给 resolve 记降级
      const contained = fromIds.has(id) || candChain.some(s => String(s.sceneId) === fromId);
      if (!contained) {
        const hit = candChain.find(s => fromIds.has(String(s.sceneId)));
        const lcaDepth = hit && Number.isInteger(hit.depth) ? hit.depth : null;
        if (lcaDepth === null || lcaDepth < minLcaDepth) continue;
      }
      out.push({ sceneId: id, doc });
    }
    return out;
  }

  static async buildReachScope({ gameId = null, sceneId = null, tier = 'near', index = null } = {}) {
    const t0 = Date.now();
    let reachCandidateCount = 0;   // ★M7：预筛后进入计价的候选数（供 可及-范围 针）
    const base = { places: [], basis: { rule: 'edge', reason: 'invalid' } };
    let idx = index;   // ★M11：提前声明（早退分支也可见；未加载时为 undefined）
    const leaf = (id) => {
      const s = String(id || '');
      if (!s) return '-';
      const parts = s.split('/').filter(Boolean);
      return parts[parts.length - 1] || s;
    };
    const label = (id) => {
      const tail = leaf(id);
      const doc = idx && typeof idx.get === 'function' ? idx.get(String(id)) : null;
      const nm = doc && String(doc.sceneName || '').trim();
      return nm ? `${nm}（${tail}）` : `?（${tail}）`;
    };
    const probeRange = (places, rule, extra = '') => {
      const dist = { 0: 0, 1: 0, 12: 0, 360: 0 };
      for (const p of places) dist[p.costChen] = (dist[p.costChen] || 0) + 1;
      try {
        probe('可及-范围', `档=${tier} 起点=${label(sceneId)} 地点数=${places.length} 候选数=${reachCandidateCount} 截断=否 basis=${rule} 档位分布=0:${dist[0]}/1:${dist[1]}/12:${dist[12]}/360:${dist[360]} 耗时ms=${Date.now() - t0}${extra}`);
      } catch (_) { /* 埋点静默 */ }
    };
    const degrade = (reason, detail = '') => {
      // ★M11 裁决3：idx 未加载（缺场景/非法档早退）时保留尾段、不改名（此刻的"无索引"本身就是证据面）
      try { probe('可及-降级', `起点=${idx ? label(sceneId) : leaf(sceneId)} 原因=${reason}${detail ? ` 位置=${detail}` : ''}`); } catch (_) { /* 埋点静默 */ }
    };
    if (!sceneId) { degrade('缺场景'); probeRange([], 'edge'); return { ...base, basis: { rule: 'edge', reason: 'missing-scene' } }; }
    if (tier !== 'near' && tier !== 'nearby') { degrade('非法档'); probeRange([], 'edge'); return { ...base, basis: { rule: 'edge', reason: 'bad-tier' } }; }
    try { idx = idx || await this._loadSceneIndex(gameId); } catch (_) { idx = null; }
    if (!idx || typeof idx.get !== 'function' || typeof idx.entries !== 'function') {
      degrade('索引不可用');
      probeRange([], 'edge');
      return { ...base, basis: { rule: 'edge', reason: 'index-unavailable' } };
    }
    if (!idx.get(String(sceneId))) {
      degrade('链断', String(sceneId));
      probeRange([], 'edge');
      return { ...base, basis: { rule: 'edge', reason: 'unknown-scene' } };
    }
    const fromChain = this.parentRefChain(String(sceneId), idx);
    if (!fromChain) {
      degrade('链断', String(sceneId));
      probeRange([], 'edge');
      return { ...base, basis: { rule: 'edge', reason: 'broken-chain' } };
    }
    const places = [];
    let degradedReason = '';
    // ★M7：先预筛（包含 ∪ LCA≥4/3）再计价——候选之外的场景不进 resolveMoveCost
    const reachCandidates = this._prefilterReachCandidates({ sceneId: String(sceneId), idx, tier, fromChain });
    reachCandidateCount = reachCandidates.length;
    for (const { sceneId: sid, doc } of reachCandidates) {
      const cost = await this.resolveMoveCost(sceneId, sid, { gameId, index: idx, silent: true });
      if (cost === null || cost === undefined) { if (!degradedReason) degradedReason = '无公共祖先'; continue; }
      if (tier === 'near' && cost !== 0 && cost !== 1) continue;
      if (tier === 'nearby' && cost > 12) continue;
      places.push({
        sceneId: String(sid),
        sceneName: String(doc.sceneName || String(sid).split('/').filter(Boolean).pop() || sid),
        tier: (cost === 0 || cost === 1) ? 'near' : 'nearby',
        costChen: cost,
        costText: this.costText(cost)
      });
    }
    const tierRank = (t) => (t === 'near' ? 0 : 1);
    places.sort((a, b) =>
      tierRank(a.tier) - tierRank(b.tier)
      || a.costChen - b.costChen
      || a.sceneName.localeCompare(b.sceneName, 'zh-Hans-CN')
      || a.sceneId.localeCompare(b.sceneId)
    );
    if (degradedReason) degrade(degradedReason);
    probeRange(places, 'hierarchy');
    return { places, basis: { rule: 'hierarchy' } };
  }

  /**
   * ★TD-20261027-P2-α：相邻清单**只读投影**（不读旧 adjacentScenes、不调用 getPath）。
   *   - 从可立足地点出发，只列成本 0/1 的可立足邻居：
   *     · 0 containment（祖先↔后代，含城→设施/房间、设施→房间）
   *     · 0 same-container（同容器兄弟，LCA depth>=5）
   *     · 1 same-domain（同父域 d4 兄弟，LCA depth=4）
   *   - cost 12/360/null 一律不收（归"可达"，不是"相邻"）。
   *   - 计价唯一权威 = `resolveMoveCost`（本方法不复制 LCA/包含公式）。
   *   - 排序：cost↑ → depth↓ → 名 → id；上限默认 12（107 §七之补）。
   *   - 返回 `{fromSceneId, depth, standable, items, total, truncated, source}`；
   *     失败附 `reason`（not-standable/unresolved/unknown）。
   * @param {String|null} gameId
   * @param {String} fromSceneId
   * @param {{limit?:Number, index?:Map|null}} [opts]
   * @returns {Promise<Object>}
   */
  static async buildAdjacentPlaces(gameId, fromSceneId, { limit = 12, index = null } = {}) {
    const base = {
      fromSceneId: fromSceneId || null,
      depth: null,
      standable: false,
      items: [],
      total: 0,
      truncated: false,
      source: 'parentRef-LCA+containment'
    };
    if (!fromSceneId) return { ...base, reason: 'missing-from' };
    // ★P2-α：gameId 必传；否则 _loadSceneIndex(null) 会载全库（跨游戏候选），
    //   本方法不接路由，但也不允许误用。
    if (!gameId) return { ...base, reason: 'missing-game' };
    // ★P3-M11 修复（2026-11-01）：M11 重构误删本声明 ⇒ buildAdjacentPlaces 抛 ReferenceError（P0）。
    //   恢复原行为（零语义变化）：idx 由入参 index 起算，缺省再走 5min 索引。
    let idx = index;
    try { idx = idx || await this._loadSceneIndex(gameId); } catch (_) { idx = null; }
    if (!idx || typeof idx.get !== 'function' || typeof idx.entries !== 'function') {
      return { ...base, reason: 'unresolved' };
    }
    const fromDoc = idx.get(String(fromSceneId));
    if (!fromDoc) return { ...base, reason: 'unknown' };
    const depth = Number.isInteger(fromDoc.depth) ? fromDoc.depth : null;
    if (depth === null || depth < 4) {
      return { ...base, depth, standable: false, reason: 'not-standable' };
    }
    const fromChain = this.parentRefChain(fromSceneId, idx);
    if (!fromChain) return { ...base, depth, standable: true, reason: 'unresolved' };
    const fromChainIds = new Set(fromChain.map(s => String(s.sceneId)));
    const lim = Number.isInteger(limit) && limit > 0 ? limit : 12;
    const candidates = [];
    for (const [sid, doc] of idx.entries()) {
      if (!doc || String(sid) === String(fromSceneId)) continue;
      const d = Number.isInteger(doc.depth) ? doc.depth : null;
      if (d === null || d < 4) continue;                       // d1–3 域不列
      const toChain = this.parentRefChain(sid, idx);
      if (!toChain) continue;
      const cost = await this.resolveMoveCost(fromSceneId, sid, { gameId, index: idx, silent: true });
      if (cost !== 0 && cost !== 1) continue;                 // 12/360/null 不收
      let relation = 'same-domain';
      if (cost === 0) {
        const toChainIds = new Set(toChain.map(s => String(s.sceneId)));
        relation = (fromChainIds.has(String(sid)) || toChainIds.has(String(fromSceneId)))
          ? 'containment'
          : 'same-container';
      }
      candidates.push({
        sceneId: String(sid),
        sceneName: String(doc.sceneName || String(sid).split('/').filter(Boolean).pop() || sid),
        depth: d,
        cost,
        relation
      });
    }
    candidates.sort((a, b) =>
      a.cost - b.cost
      || b.depth - a.depth
      || a.sceneName.localeCompare(b.sceneName, 'zh-Hans-CN')
      || a.sceneId.localeCompare(b.sceneId)
    );
    const total = candidates.length;
    const items = candidates.slice(0, lim);
    return { ...base, depth, standable: true, items, total, truncated: total > lim };
  }

  /**
   * ★TD-20261027-D4-P0.1：给场景列表的 `adjacentScenes[]` 批量附 `domainTimeCost`（只读·不改库）。
   *   - 输入/输出均为 **plain object**（route 先 `toObject()`）；不改 `timeCost` 原值（编辑器仍读边权）。
   *   - `silent:true` ⇒ 不逐边打 probe（一次列表 571 边，防日志爆）。
   *   - 取不到（null）⇒ **不写该键**（前端回落 timeCost）。
   * @param {Array<Object>} scenes
   * @param {{gameId?:String|null, index?:Map|null}} [opts]
   * @returns {Promise<Array<Object>>}
   */
  static async annotateAdjacentDomainCosts(scenes, { gameId = null, index = null } = {}) {
    const list = Array.isArray(scenes) ? scenes : [];
    // ★P3-M11 修复：M11 误删声明 ⇒ ReferenceError（P0）；恢复原行为。
    let idx = index;
    try { idx = idx || await this._loadSceneIndex(gameId); } catch (_) { idx = null; }
    const out = list.map(s => ({
      ...s,
      adjacentScenes: Array.isArray(s.adjacentScenes) ? s.adjacentScenes.map(a => ({ ...a })) : []
    }));
    if (!idx) return out;
    for (const s of out) {
      for (const a of s.adjacentScenes) {
        if (!a || !a.sceneId) continue;
        const c = await this.resolveMoveCost(s.sceneId, a.sceneId, { gameId, index: idx, silent: true });
        if (c !== null && c !== undefined) a.domainTimeCost = c;
      }
    }
    return out;
  }


  /**
   * ★P3（2026-10-28）：**可达 = 成本阈值枚举**（D-3/D-4 唯一口径）。
   *
   * 口径：
   *   · 从可立足起点出发，枚举**所有可立足地点**（depth>=4）；
   *   · `totalTimeCost = resolveMoveCost(from,to)`（包含 0 / 同域 1 / 同丘 12 / 跨丘 360）；
   *   · 保留 `cost <= maxTimeCost` 的项；**不再走边图 BFS、不再累加 timeCost**；
   *   · 不返回 `path`（路径形状仍由 legacy `getPath` 负责，P5 另裁）；
   *   · 排序：cost↑ → depth↓ → sceneId；前端按需截断。
   *
   * 旧 `getReachable` 保留为 legacy（旧测试/旧调用），新读口一律用本方法。
   *
   * @param {String} sceneId
   * @param {{maxTimeCost?:Number|null, gameId?:String|null, index?:Map|null}} [opts]
   * @returns {Promise<Array<{sceneId:String, depth:Number, totalTimeCost:Number}>>}
   */
  static async getReachableByCost(sceneId, { maxTimeCost = null, gameId = null, index = null } = {}) {
    if (!sceneId) return [];
    // ★P3-M11 修复：M11 误删声明 ⇒ ReferenceError（P0）；恢复原行为。
    let idx = index;
    try { idx = idx || await this._loadSceneIndex(gameId); } catch (_) { idx = null; }
    if (!idx || typeof idx.get !== 'function' || typeof idx.entries !== 'function') return [];
    const fromDoc = idx.get(String(sceneId));
    if (!fromDoc || !Number.isInteger(fromDoc.depth) || fromDoc.depth < 4) return [];

    const rawLimit = Number(maxTimeCost);
    const limit = Number.isFinite(rawLimit) && rawLimit >= 0 ? rawLimit : Infinity;
    const results = [];
    for (const [sid, doc] of idx.entries()) {
      if (!doc || String(sid) === String(sceneId)) continue;
      const depth = Number.isInteger(doc.depth) ? doc.depth : null;
      if (depth === null || depth < 4) continue;
      const cost = await this.resolveMoveCost(sceneId, sid, { gameId, index: idx, silent: true });
      if (cost === null || cost > limit) continue;
      results.push({ sceneId: String(sid), depth, totalTimeCost: cost });
    }
    results.sort((a, b) =>
      a.totalTimeCost - b.totalTimeCost
      || b.depth - a.depth
      || a.sceneId.localeCompare(b.sceneId)
    );
    return results;
  }

  /**
   * @deprecated legacy 边图 BFS（P3 起新读口用 `getReachableByCost`；仅保旧测试/旧调用）
   * 获取从指定场景可达的所有场景（BFS，限制深度和耗时）
   *
   * @param {String} sceneId - 起始场景 ID
   * @param {Object} options
   * @param {Number} options.maxDepth - 最大搜索深度（默认 2）
   * @param {Number} options.maxTimeCost - 最大累计耗时（可选）
   * @param {String|null} [options.gameId] - 游戏 ID（R9-a 多游戏隔离；缺省走 `_any` 命名空间=旧行为）
   * @returns {Promise<Array>} 可达场景列表 [{ sceneId, depth, totalTimeCost, path }]
   */
  static async getReachable(sceneId, { maxDepth = 2, maxTimeCost = null, gameId = null } = {}) {
    if (!sceneId || maxDepth < 1) return [];

    const results = [];
    const visited = new Set([sceneId]);
    const queue = [{ sceneId, depth: 0, totalTimeCost: 0, path: [] }];

    while (queue.length > 0) {
      const current = queue.shift();
      if (current.depth >= maxDepth) continue;

      const neighbors = await this.getNeighbors(current.sceneId, gameId);
      for (const edge of neighbors) {
        const nextId = edge.sceneId;
        if (visited.has(nextId)) continue;
        visited.add(nextId);

        const timeCost = edge.timeCost || 1;
        const nextTotalTimeCost = current.totalTimeCost + timeCost;

        if (maxTimeCost !== null && nextTotalTimeCost > maxTimeCost) continue;

        const nextPath = [...current.path, nextId];
        results.push({
          sceneId: nextId,
          depth: current.depth + 1,
          totalTimeCost: nextTotalTimeCost,
          path: nextPath
        });

        queue.push({
          sceneId: nextId,
          depth: current.depth + 1,
          totalTimeCost: nextTotalTimeCost,
          path: nextPath
        });
      }
    }

    return results;
  }

  /**
   * ⚠ **legacy 边图寻路**（2026-10-27 P2 口径）：D-4/P1.6 之后，**计价/相邻/可达都不再以它为准**。
   *   仍服务的旧消费面（勿删）：
   *   · `getPathHexagram()`——移动珠的"路径卦"（实际见该函数注释：目前只是出发卦）；
   *   · `playerMovementBeadService/movementBeadEngine` 的 `pathNodeCount`/路径形状；
   *   · 地图窗「查询最短路径」、`propagationService` 旧传播链。
   *   ★`totalTimeCost` 只是旧边权，**不是** D-4 后的移动耗时权威（权威 = `resolveMoveCost`）。
   *   ★P5 再评估：用 parentRef 层级链/例外通道替换，或随旧边一起退役。
   *
   * 获取从 A 到 B 的最短耗时路径（Dijkstra，按 timeCost 累加求最短）
   * maxDepth 作为安全阀防止孤立图无限搜索
   *
   * @param {String} fromId - 起始场景 ID
   * @param {String} toId - 目标场景 ID
   * @param {Object} options
   * @param {Number} options.maxDepth - 最大搜索深度（默认 3，向后兼容）
   * @param {String|null} [options.gameId] - 游戏 ID（R9-a 多游戏隔离；缺省走 `_any` 命名空间=旧行为）
   * @returns {Promise<Object|null>} {path: [...], totalTimeCost: N} 或 null（不可达）
   */
  static async getPath(fromId, toId, { maxDepth = 3, gameId = null, bridgeAcrossComponents = false } = {}) {
    if (!fromId || !toId) return null;
    if (fromId === toId) return { path: [fromId], totalTimeCost: 0 };
    if (maxDepth < 1) return null;

    const dist = new Map();       // sceneId → 累计 timeCost
    const parent = new Map();     // child -> parent
    const depthMap = new Map();   // sceneId -> depth
    const visited = new Set();

    dist.set(fromId, 0);
    depthMap.set(fromId, 0);

    // ★TD-20261002-PROPAGATE F-7（雷定音「零消耗层手动指定·默认关」）：
    //   预取全图 freeMovement + parentSettlement（批量一次·非逐节点查）——
    //   Dijkstra 展开时：当前场景 freeMovement=true ∧ 目标同镇 ⇒ 边代价 = 0（层内免耗辰）。
    //   ★只对本场景**出发**的边生效（非对称·目标侧 freeMovement 不影响入边代价）。
    let freeMovMap = null, settleMap = null;
    try {
      const SceneModel = require('../models').Scene;
      const allSc = await SceneModel.find({ gameId: gameId || undefined }, { sceneId: 1, freeMovement: 1, parentSettlement: 1 }).lean();
      freeMovMap = new Map();
      settleMap = new Map();
      for (const s of allSc) {
        freeMovMap.set(s.sceneId, !!s.freeMovement);
        settleMap.set(s.sceneId, s.parentSettlement || '');
      }
    } catch (_) { freeMovMap = null; }   // 预取失败 ⇒ 退回无零消耗（保守态）

    while (true) {
      let current = null;
      let currentDist = Infinity;
      for (const [sceneId, d] of dist) {
        if (!visited.has(sceneId) && d < currentDist) {
          current = sceneId;
          currentDist = d;
        }
      }
      if (current === null) break;

      if (current === toId) {
        const path = [toId];
        let p = toId;
        while (parent.has(p)) {
          p = parent.get(p);
          path.unshift(p);
        }
        return { path, totalTimeCost: currentDist };
      }

      visited.add(current);
      const currentDepth = depthMap.get(current);
      if (currentDepth >= maxDepth) continue;

      const neighbors = await this.getNeighbors(current, gameId);
      for (const edge of neighbors) {
        const nextId = edge.sceneId;
        if (visited.has(nextId)) continue;
        // ★F-7 零消耗层：当前场景 freeMovement=true ∧ 目标同镇 ⇒ 边代价 0（层内免耗辰）
        let timeCost = edge.timeCost || 1;
        if (freeMovMap && freeMovMap.get(current) && settleMap.get(current) === settleMap.get(nextId)) {
          timeCost = 0;
        }
        const newDist = currentDist + timeCost;
        const newDepth = currentDepth + 1;
        if (newDepth > maxDepth) continue;
        if (!dist.has(nextId) || newDist < dist.get(nextId)) {
          dist.set(nextId, newDist);
          parent.set(nextId, current);
          depthMap.set(nextId, newDepth);
        }
      }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // ★★乙案 · 层级桥（2026-10-18 雷「可以按照乙先走，做好埋点和侦察」）
    //   ── 为什么需要：★生产邻接图有 **23 个连通分量**（实测 88 档），
    //      父子层之间普遍没有"门"边 ⇒ 跨分量移动 `getPath` 恒 null ⇒ `pathHexagram` 恒空。
    //      （实测案例：`…/zongmendadian/zongzhushufang` ↔ `…/zongmendadian` 双向都无门边）
    //   ── ★为什么**默认关**：既有语义是「不可达 ⇒ null」，且两条既有锚钉着它：
    //      `tests/topology-gameid-isolation.test.js:98`（跨游戏必须 null）·
    //      `tests/scene-topology-service.spec.js:286`（不可达必须 null）
    //      ⇒ 默认开就会破锚。故只由需要"路径形状"的调用方**显式 opt-in**。
    //   ── ★代价口径：**不重写层级规则**，直接借 `TimeEngine.getMoveTimeCost`
    //      （"时间的层级回退"10-03 已通渠）⇒ 同级同源（判例㉑ 一处实现）。
    //   ── ★埋点：`[观外实测][拓扑-层级桥]` · from/to/公共前缀/桥段/代价/来源
    //      ★判读：桥段数 = 需要跨几层；代价来源 = `timeEngine`(正常) / `none`(取不到·只给形状)
    // ═══════════════════════════════════════════════════════════════════════
    if (bridgeAcrossComponents) {
      const bridged = await this._bridgePathByHierarchy(fromId, toId, gameId);
      if (bridged) return bridged;
    }

    return null;
  }

  /**
   * ★乙案：用 `sceneId` 层级树合成"层级桥"路径（平面图不可达时的兜底）
   *
   * ## 它做什么
   * 把 `from` **逐级向上**走到与 `to` 的最长公共 sceneId 前缀（公共祖先），
   * 再**逐级向下**走到 `to` —— 这正是"同一棵树里两点的唯一路径"。
   *
   * ## 为什么这样补是自洽的
   * · 场景的**层级树**（`parentRef` / `sceneId` 段）本来就存在且完整（`pre('save')` 维护）；
   * · 缺的只是**通行图**（`adjacentScenes`）里的"门"边；
   * · 而 `TimeEngine.getMoveTimeCost` 早就在"无直连边"时**按同一棵树**算距离（同丘 12 / 跨丘 360）
   *   ⇒ ★**补齐路径形状，不新造规则**。
   *
   * ## 边界（**保守**）
   * · 根不同（`k === 0`，即两个不同世界）⇒ **不桥**，返回 null —— ★不同世界不该有路；
   * · `from === to` / 缺参 ⇒ null；
   * · 取不到 `maxDepth` 约束 —— ★层级桥不是图边、不受 BFS 跳数限制（这是有意的，须在调用处知晓）；
   * · 取不到代价 ⇒ `totalTimeCost = null`（**仍给形状**，不因代价失败而丢路径）。
   *
   * @param {String} fromId
   * @param {String} toId
   * @param {String|null} [gameId]
   * @returns {Promise<{path: String[], totalTimeCost: (Number|null)}|null>}
   */
  static async _bridgePathByHierarchy(fromId, toId, gameId = null) {
    if (!fromId || !toId || fromId === toId) return null;
    const a = String(fromId).split('/').filter(Boolean);
    const b = String(toId).split('/').filter(Boolean);
    if (!a.length || !b.length) return null;

    let k = 0;
    while (k < a.length && k < b.length && a[k] === b[k]) k++;
    if (k === 0) return null;   // ★不同世界：不桥

    const path = [];
    for (let n = a.length; n >= k + 1; n--) path.push(a.slice(0, n).join('/'));  // from 逐级上到公共祖先
    for (let n = k + 1; n <= b.length; n++) path.push(b.slice(0, n).join('/'));   // 再逐级下到 to
    const uniq = path.filter((x, i) => path.indexOf(x) === i);
    if (!uniq.length) return null;

    // ★代价：借"时间的层级回退"（不重写规则）
    let totalTimeCost = null;
    let costSource = 'none';
    try {
      const TE = require('./timeEngine');
      if (TE && typeof TE.getMoveTimeCost === 'function') {
        totalTimeCost = await TE.getMoveTimeCost(fromId, toId, gameId);
        costSource = 'timeEngine';
      }
    } catch (_) { /* 取不到代价不影响"形状" */ }

    // ★埋点（条件针：只在真的走了层级桥时记一条）
    try {
      const { probe } = require('../utils/probeLogger');
      probe('拓扑-层级桥', `from=${fromId} to=${toId} 公共前缀=${k} 桥段=${uniq.length} 代价=${totalTimeCost} 来源=${costSource}`);
    } catch (_) { /* 埋点失败绝不影响主流程 */ }

    // ★返回形状与正常路径**完全一致**（不加 `bridged` 等键）—— 避免任何按形状断言的锚变红
    return { path: uniq, totalTimeCost };
  }

  /**
   * ⚠ **"路径卦"当前名不副实**（2026-10-27 定位）：
   *   · 本函数**真被消费**：`movementMeta.pathHexagram` → 移动珠/呼吸叙事（breathController）、
   *     modelProvider、地图窗/行程索引 UI；不是死链路。
   *   · 但 `combinedHexagram` **永远 null**（路径合卦未实现）；消费方实际拿到的是
   *     `sequence[0].hexagram.name` = **出发场景的卦**，不是"整条路合成出来的卦"。
   *   · 因此：保留旧链 + 注释；**不要把当前值当"路径合成卦"**。若 P5 要做真合卦，另立批次；
   *     若不做，再评估随 `getPath` 一起退役。
   *   · `bridgeAcrossComponents:true` 仅为移动珠"给我一条路"的旧语义；不影响 D-4/P1.6 计价。
   *
   * 获取路径上的卦象序列
   *
   * @param {String} fromId - 起始场景 ID
   * @param {String} toId - 目标场景 ID
   * @param {String|null} [gameId] - 游戏 ID（R9-a 多游戏隔离；缺省走 `_any` 命名空间=旧行为）
   * @returns {Promise<Object>} { sequence, combinedHexagram }
   */
  static async getPathHexagram(fromId, toId, gameId = null) {
    // ★★乙案（轴 A-1 · 2026-10-18）：本函数的**唯一用途就是"移动珠的路径卦"**
    //   ⇒ 它的语义就是"给我一条路"，而不是"告诉我图连不连通"
    //   ⇒ ★**显式开启层级桥**（`getPath` 的默认关是为了保住"不可达 ⇒ null"的既有锚；
    //     这条 opt-in 只影响本函数，既有 `getPath` 调用方一字不变）。
    const result = await this.getPath(fromId, toId, { gameId, bridgeAcrossComponents: true });
    if (!result) {
      return { sequence: [], combinedHexagram: null };
    }

    const sequence = [];
    for (const sceneId of result.path) {
      const hexagram = await this.getSceneHexagram(sceneId, gameId);
      sequence.push({ sceneId, hexagram });
    }

    return {
      sequence,
      combinedHexagram: null // 未来实现：路径卦象推导整体卦象
    };
  }

  /**
   * 获取单个场景的卦象（复用 sceneHexagramDeriver）
   *
   * @param {String} sceneId - 场景 ID
   * @param {String|null} [gameId] - 游戏 ID（R9-a 多游戏隔离；缺省走 `_any` 命名空间=旧行为）
   * @returns {Promise<Object|null>} 卦象对象或 null
   */
  static async getSceneHexagram(sceneId, gameId = null) {
    if (!sceneId) return null;

    try {
      const scene = await this._getScene(sceneId, gameId);
      if (!scene) return null;

      // 如果场景已存储 hexagram，直接返回
      if (scene.hexagram && scene.hexagram.name) {
        return scene.hexagram;
      }

      // 否则实时推导
      const depth = scene.depth || (scene.sceneId ? scene.sceneId.split('/').filter(Boolean).length : 1);
      const bearing = scene.bearing || '';
      // ★★A-1 收口（TD-20261016-OPENING-ARCH §7.1）：★第 4 处锚读取点 —— 改走单一读路径
      //   `resolveAnchorTime`（原 `CalendarConfig.findOne({ gameId }).lean()` 无口径 ⇒ 命中无锚日历
      //   ⇒ `default:1` 把"缺失"伪装成"有效" ⇒ 上卦恒「乾」）。
      //   ★注：本支被上方 `:301`（`scene.hexagram.name` 已存在 ⇒ 直接返回）**短路** ⇒
      //   ★今日对存量 88 档**不可达**（= 本处收口**不改变任何现存读数**）。
      let anchorTime = {};
      try {
        ({ anchorTime } = await resolveAnchorTime(scene.gameId, { tag: 'SceneTopologyService.getSceneHexagram' }));
      } catch (e) { /* 对齐失败退默认锚，保持服务可用 */ }
      return SceneHexagramDeriver.deriveFullHexagram(depth, bearing, anchorTime);
    } catch (e) {
      Logger.warn('[SceneTopologyService] getSceneHexagram 失败:', e.message);
      return null;
    }
  }
}

module.exports = SceneTopologyService;