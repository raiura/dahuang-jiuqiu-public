/**
 * SaveStateService — 存档级别后天状态管理
 * 
 * 核心职责：
 *   1. 角色后天状态 CRUD（变爻、位置、好感度）
 *   2. 应物后天状态 CRUD（六态、位置、映照历史）
 *   3. 新存档初始化（为所有角色/应物创建初始后天状态）
 * 
 * 规则：先天是世界的骨头（共享），后天是存档的血肉（隔离）。
 * 每个存档都是独立的世界时间线。
 */

const UserSave = require('../models/userSave');
const Character = require('../models/character');
const ObjectModel = require('../models/object');
const ContainerValidator = require('../utils/userSaveContainerValidator');
const Logger = require('../utils/logger');
const { normalizeInnateObjectIds, stripProtectedCharacterStateUpdates } = require('../utils/innateObjectIds'); // D7a/D7c：体质格归一 + #36 泛型写口保护

// ═══════════════════════════════════════════════════════════
//  Phase 4 工具函数：兼容 Mongoose Map 与普通对象
// ═══════════════════════════════════════════════════════════

function _isMapLike(v) {
  return v !== null && typeof v === 'object' && typeof v.get === 'function' && typeof v.set === 'function';
}

function _getMapValue(map, key) {
  if (_isMapLike(map)) return map.get(key);
  return map?.[key];
}

function _setMapValue(map, key, value) {
  if (_isMapLike(map)) {
    map.set(key, value);
  } else if (map) {
    map[key] = value;
  }
}

function _getMapEntries(map) {
  if (_isMapLike(map)) {
    const entries = [];
    map.forEach((value, key) => entries.push([key, value]));
    return entries;
  }
  return Object.entries(map || {});
}

function _deepClone(v) {
  if (v === undefined || v === null) return v;
  return JSON.parse(JSON.stringify(v));
}

// ══════════════════════════════════════════════════════════════════════════════
// ★★TD-20261108-YINGWU-Y4a 件⑤（A5）：开档应物实例——**形状 / 取数 / 针三处单一实现**
//
// 病（侦察 §9 · HANDOFF-LEGACY 第 6 条 · 真库 D-10）：`ensureStateFields`（本文件 :1102）唯一
//   调用方是 `scripts/migrate-galgame.js` ⇒ **新档不造应物实例**（24 档里仅 1 档有
//   `objectInstances`）⇒ 任何"档级"事件（易主/六态/位置）都没有容器可落。
// 药：把初始化挂回**开档链**（`routes/userSaves.js` 开档物化后），只初始化**可见应物**，
//   幂等（已存在实例不覆盖），并打 `应物-开档实例` 针（恒打含 0）。
// ★零 schema 改动：`UserSave.data.objectInstances`（`models/userSave.js:341-345`）与
//   `ObjectInstanceSchema` 均已声明；`initialOwnerType/initialOwnerId` 是 `models/object.js:277-285` 既有字段。
// ══════════════════════════════════════════════════════════════════════════════

/**
 * 新档应物实例的标准形状（`initializeForNewSave` / `ensureStateFields` 共用一份·判例㉑）
 * ★归属 = 模板声明的**初始归属**（令 §五：`ownership=initialOwner*`），不是写死 `unowned`。
 *   今天三件模板的 `initialOwner*` 恰为 `unowned/''`（真库一手核对）⇒ 对现有数据零差异；
 *   但设了初始承载的模板从此不再被"无主"覆盖。
 */
function _newObjectInstance(o) {
  return {
    sixStates: { current: 1, history: [] },
    currentSceneId: o.defaultSceneId || o.currentSceneId || '',
    currentLocation: o.defaultLocation || o.currentLocation || '',
    reflectionCount: 0,
    lastReflectedAt: null,
    reflectionHistory: [],
    ownership: {
      ownerType: o.initialOwnerType || 'unowned',
      ownerId: o.initialOwnerId || '',
      acquiredAt: new Date()
    },
    ownershipHistory: []
  };
}

/**
 * 开档应物取数。
 * @param {string|null} gameId
 * @param {boolean} onlyVisible `true` = 只取**可见**应物（件⑤"全部可见应物"·开档钩子口径）；
 *   `false` = 全量（`initializeForNewSave` 旧口径 / 迁移脚本口径，**行为不变**）
 */
async function _loadObjectsForInit(gameId, onlyVisible) {
  const query = gameId ? { gameId } : {};
  if (onlyVisible) query.isVisible = true;
  return ObjectModel.find(query).lean();
}

/** 件⑤ 针 `应物-开档实例`（**恒打含 0**）：`档=… 书= 应物=N 初始化=N 已有=N` */
function _probeOpenSaveInstances(saveId, gameId, objectCount, created, existed) {
  try {
    const { probe } = require('../utils/probeLogger');
    probe('应物-开档实例',
      `档=…${String(saveId || '').slice(-8)} 书=${gameId || '-'} 应物=${objectCount} 初始化=${created} 已有=${existed}`);
  } catch (_) { /* 埋点静默 */ }
}

/**
 * 探针 `形相-写键集` 用：取 `setCharacterState` 的**调用方**（`文件:行`），取不到回 `-`。
 *
 * ★为什么值得花这一下：丢字段是"静默"病——只知道"键集被写窄了"还不够，
 *   必须知道**是哪条写路径**带窄的（本仓 houtian 至少 4 条写路径：漂移 / 辰凝 /
 *   重建补偿 / 路由整块回写）。没有调用方，事后对账就只能靠猜。
 * ★为什么要跳过 `node:internal`：写链多为 `await` 续跑，栈顶会先出现
 *   `processTicksAndRejections (node:internal/process/task_queues:103)`——**它不是调用方**，
 *   若照抄会给出 `调用方=task_queues:103` 这种"看着像真值其实是噪声"的读数（实测踩到）。
 *   跳过之后取到的是 Node 默认开启的 **async 栈**里的真实业务帧；仍取不到则诚实回 `-`。
 */
function _probeCaller() {
  try {
    const lines = String(new Error().stack || '').split('\n');
    for (const ln of lines) {
      if (ln.includes('saveStateService.js')) continue;   // 本文件各帧（_probeCaller + setCharacterState 及其内部）
      if (ln.includes('node:internal')) continue;         // Node 内部帧（task_queues = await 续跑点，不是调用方）
      const m = ln.match(/([^\\/()\s]+):(\d+):\d+\)?\s*$/);
      if (m) return `${m[1]}:${m[2]}`;
    }
  } catch (_) { /* 埋点静默 */ }
  return '-';
}

// TD-YAOCHAIN-P2 懒补偿（2026-08-20 实测四轮定修）：读取自愈重建的去重/防递归守卫。
// key = `${saveId}::${characterId}`；rebuildHoutian 内部读走 _getCharacterStateRaw（不经本补偿），
// 本集合主要防「并发多读点同时触发重复重建」与「写路径读触发的冗余重建」。
const _houtianRebuildInFlight = new Set();

class SaveStateService {

  // ═══════════════════════════════════════════════════════════
  //  Phase A 新增：签名缓存管理
  // ═══════════════════════════════════════════════════════════

  /**
   * 获取签名缓存
   * @param {string} saveId
   * @returns {Promise<Object>} 签名缓存对象 { 'type_id': { hash, updatedAt, version } }
   */
  async getSignatureCache(saveId) {
    const save = await UserSave.findById(saveId).lean();
    return save?.data?.signatureCache || {};
  }

  /**
   * 设置签名缓存
   * @param {string} saveId
   * @param {Object} cache - 完整缓存对象
   * @returns {Promise<void>}
   */
  async setSignatureCache(saveId, cache) {
    // ★A2-SIGCACHE（BUG-20261215-SIGCACHE）：完整缓存对象仍保持覆盖 / last-write-wins，
    //   但只精确写本格；不让整文档 save() 把无关字段卷入本次版本竞争。
    const r = await UserSave.updateOne(
      { _id: saveId },
      { $set: { 'data.signatureCache': cache } }
    );
    if (!r || r.matchedCount === 0) throw new Error(`存档未找到: ${saveId}`);
  }

  /**
   * 统一实体状态查询接口
   * @param {string} saveId
   * @param {string} entityType - 'character' | 'scene' | 'object' | 'player'
   * @param {string} entityId
   * @param {string} gameId - 可选，用于查询全局模型
   * @returns {Promise<Object|null>}
   */
  async getEntityState(saveId, entityType, entityId, gameId = null) {
    switch (entityType) {
      case 'player': {
        const save = await UserSave.findById(saveId).lean();
        return save?.data?.userCharacter || null;
      }
      case 'character': {
        // 合并存档级后天状态 + 全局角色先天数据
        const state = await this.getCharacterState(saveId, entityId);
        if (gameId && state) {
          const char = await Character.findOne({ gameId, characterId: entityId }).lean();
          if (char) {
            const merged = { ...char, ...state, _source: 'merged' };
            // Phase 4 兼容：将结构化的 acquiredHexagram 展开为字符串字段，保持消费端契约
            if (state.acquiredHexagram && typeof state.acquiredHexagram === 'object') {
              merged.acquiredHexagram = state.acquiredHexagram.name || '';
              merged.acquiredHexagramSymbol = state.acquiredHexagram.symbol || '';
            }
            return merged;
          }
        }
        return state;
      }
      case 'object': {
        const instance = await this.getObjectInstance(saveId, entityId);
        if (gameId && instance) {
          const obj = await ObjectModel.findOne({ gameId, objectId: entityId }).lean();
          if (obj) {
            return { ...obj, ...instance, _source: 'merged' };
          }
        }
        return instance;
      }
      default:
        return null;
    }
  }

  // ═══════════════════════════════════════════════════════════
  //  角色后天状态
  // ═══════════════════════════════════════════════════════════

  /**
   * 获取角色在指定存档中的后天状态（消费面统一读入口）
   * @param {string} saveId — 存档ID
   * @param {string} characterId — 角色ID
   * @returns {Promise<Object|null>} 后天状态对象或 null
   */
  async getCharacterState(saveId, characterId) {
    const state = await this._getCharacterStateRaw(saveId, characterId);
    // TD-YAOCHAIN-P2 懒补偿（2026-08-20 实测四轮定修）：reconcileContainers 全仓零生产
    // 调用方 → 旧档「有实值 yaoHistory + 无 houtian」的补偿通道生产位死（陆苍雪 houtian
    // 恒缺 DB 实证）。改为读取时自愈——异步 rebuildHoutian 重放重建（不阻塞读取，
    // 幂等/递归/并发由 _lazyRebuildHoutian 守卫）。
    this._lazyRebuildHoutian(saveId, characterId, state);
    return state;
  }

  /**
   * 原始读取（不触发懒补偿）——写路径内部专用（recordYaoChange/recordHoutianDrift/
   * rebuildHoutian），避免「写→读→补偿→写」的自递归与竞态。消费面一律走 getCharacterState。
   */
  async _getCharacterStateRaw(saveId, characterId) {
    const save = await UserSave.findById(saveId).lean();
    return _getMapValue(save?.data?.characterStates, characterId) || null;
  }

  /**
   * TD-YAOCHAIN-P2 懒补偿：检测「有实值 yaoHistory（changedYao 非空）+ 无 houtian」→
   * rebuildHoutian 自愈。守卫：
   *   - 空壳条目（无 changedYao）不算实值，不触发（与 eventsFromYaoHistory 同口径）
   *   - _houtianRebuildInFlight 防并发重复重建（幂等终局另由 rebuildHoutian 内
   *     driftHistory>=events 保证）
   * @returns {Promise<Object|null>|null} 触发时返回重建 Promise，否则 null
   */
  _lazyRebuildHoutian(saveId, characterId, state) {
    if (!state || state.houtian) return null;
    const hasRealYaoChange = Array.isArray(state.yaoHistory) &&
      state.yaoHistory.some(e => Array.isArray(e?.changedYao) && e.changedYao.length > 0);
    if (!hasRealYaoChange) return null;
    const key = `${saveId}::${characterId}`;
    if (_houtianRebuildInFlight.has(key)) return null;
    _houtianRebuildInFlight.add(key);
    return this.rebuildHoutian(saveId, characterId)
      .catch(err => {
        Logger.warn('[Houtian] 懒补偿重建失败（非阻塞）:', characterId, err.message);
        return null;
      })
      .finally(() => _houtianRebuildInFlight.delete(key));
  }

  /**
   * GW-20260817-014 方案 D（2026-08-18 雷定音）：relationshipFlags 统一规整助手。
   * 权威形态 = 开放词表对象/Map { flagName: count }（ACT-D/会典05§6.6 de-facto 契约）。
   * 兼容输入：
   *   - Map / 普通对象 { '交心': 1 } → 取 truthy 键名
   *   - 历史布尔三键 { isRival:true } → 映射并入（isRival→宿敌/isLover→恋人/isFamily→亲人）
   *   - 遗留数组 ['同行', {name:'宿敌'}] → 直取（旧测试/旧数据兼容）
   * @returns {string[]} 关系标记名列表
   */
  extractFlagNames(flags) {
    if (!flags) return [];
    // 遗留数组形态
    if (Array.isArray(flags)) {
      return flags.map(f => (typeof f === 'string' ? f : f?.name || f?.label || '')).filter(Boolean);
    }
    // Map → 普通对象
    const obj = flags instanceof Map ? Object.fromEntries(flags) : flags;
    if (typeof obj !== 'object') return [];
    const LEGACY_BOOL_MAP = { isRival: '宿敌', isLover: '恋人', isFamily: '亲人' };
    const names = [];
    for (const [k, v] of Object.entries(obj)) {
      if (k in LEGACY_BOOL_MAP) {
        if (v === true) names.push(LEGACY_BOOL_MAP[k]);
        continue;
      }
      if (v) names.push(k);
    }
    return names;
  }

  /**
   * 设置/更新角色后天状态
   * @param {string} saveId
   * @param {string} characterId
   * @param {Object} updates — 要更新的字段（会合并到现有状态）
   * @returns {Promise<Object>} 更新后的完整状态
   */
  async setCharacterState(saveId, characterId, updates) {
    // ★#36 收口（2026-11-12）：`innateObjectIds` 是**受保护键**——泛型写口只读（剥掉新值，
    //   已有值经 merge 保留）；唯一写口 = `setInnateObjectIds`（归一/objects 校验/空=删键）。
    const protectedGuard = stripProtectedCharacterStateUpdates(updates);
    if (protectedGuard.stripped) {
      Logger.warn('[SaveState] setCharacterState 忽略受保护键 innateObjectIds（唯一写口=setInnateObjectIds）', {
        saveId, characterId
      });
      updates = protectedGuard.updates;
    }

    // TD-YAOCHAIN-P2 并发健壮性（2026-08-21 实测抓获）：存档级写（recordYaoChange/recordHoutianDrift）
    // 与对话封珠/凝练调度并发写同一 UserSave → save() 抛 VersionError（"No matching document
    // found for id X"）→ 变爻/形相漂移静默丢失（日志 [Houtian] 形相漂移记录失败）。
    // 重读重放重试：失败后重新 findById 拿最新文档再合并（updates 为全量快照或幂等部分更新，重合并安全）。
    const MAX_RETRY = 3;
    for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
      try {
        const save = await UserSave.findById(saveId);
        if (!save) throw new Error(`存档未找到: ${saveId}`);

        save.data = save.data || {};
        save.data.characterStates = save.data.characterStates || new Map();

        const existingRaw = _getMapValue(save.data.characterStates, characterId) || {};
        // TD-YAOCHAIN-P0 深挖实证（2026-08-20）：existing 是 SingleNested 子文档，
        // {...existing} 会带上 Mongoose 内部属性（$__/_doc/$__parent……），map.set 转型时优先
        // 消费内部 _doc（旧数据）→ 数组字段静默回滚（yaoHistory 第二颗起永不持久化的元凶）。
        // 必须先 toObject() 转纯对象再合并。
        const existing = (typeof existingRaw?.toObject === 'function') ? existingRaw.toObject() : existingRaw;
        const merged = { ...existing, ...updates };
        // ★★TD-AITRUNC-P2 哨点 · `形相-写键集`（2026-09-24 雷批「补哨点」）：
        //   丢字段类**静默病**的唯一可靠哨点。
        //   ★为什么在这里：`merged` 就是**真正交给 mongoose 转型**的那份 characterState（整块 cast），
        //     而 mongoose `strict` 对**未声明键**是**静默剥掉**——剥皮发生在 `save()` 内部，
        //     **不留任何日志**。全仓再没有第二处能同时看到"这次想写的键集"。
        //   ★它防的病：**进程内 schema 落后于磁盘**（改了 `models/userSave.js` 但没重启进程）。
        //     血案（2026-09-23，见 docs/运志/VERIFY-20260923-势门槛首验回执.md §五-1）：
        //     5 个角色的 `forceCursor`（当天 01:09 才声明、进程启动于 00:39）就是这样丢的，
        //     只有事后对账才发现。对账锚：`tests/houtian-write-freshness.test.js` V5。
        //   ★纪律：此处**只侦察不修**——不许补写、不许兜底 cast、不许改 `merged`（修法另批）。
        //   ★只在 `houtian` 存在时打（无 houtian 的写不带这类风险·避免噪声）；
        //     单行、只键名+计数、**不打印值**（避免日志膨胀）。`attempt===0` 保证一次调用只一条
        //     （VersionError 重读重放不再重复出账）。**不许**把这里当写口用。
        if (attempt === 0) {
          try {
            const h = merged?.houtian;
            if (h) {
              const plainH = (typeof h.toObject === 'function') ? h.toObject() : h;
              const keys = Object.keys(plainH).sort();
              const fc = plainH.forceCursor;
              const fcCount = fc ? (typeof fc.size === 'number' ? fc.size : Object.keys(fc).length) : 0;
              const hist = Array.isArray(plainH.driftHistory) ? plainH.driftHistory : [];
              const last = hist.length ? hist[hist.length - 1] : null;
              const atDayState = !last ? '无账' : ((last.atDay === undefined || last.atDay === null) ? '无' : '有');
              const { probe } = require('../utils/probeLogger');
              probe('形相-写键集',
                `角色=${characterId} 键集=[${keys.join(',')}] forceCursor=${fc ? fcCount : '缺'}`
                + ` 末条atDay=${atDayState} 调用方=${_probeCaller()}`);
            }
          } catch (_) { /* 埋点静默 */ }
        }
        _setMapValue(save.data.characterStates, characterId, merged);
        save.markModified('data.characterStates');

        await save.save();
        return _getMapValue(save.data.characterStates, characterId);
      } catch (err) {
        const isVersionConflict = err?.name === 'VersionError' || /No matching document found/.test(err?.message || '');
        if (!isVersionConflict || attempt === MAX_RETRY - 1) throw err;
        Logger.warn(`[SaveState] setCharacterState 并发冲突，重试 ${attempt + 1}/${MAX_RETRY - 1}: ${characterId}`);
      }
    }
  }

  /**
   * 写角色的「先天体质应物」引用键（Y-6 体质格 · TD-20261111-CHARACTERCARD-D7a）
   *
   * 语义：
   *   · `objectIds` = `objects.objectId` 字符串数组（**不是 Object._id**）；空数组 = 解绑（删键，不落 []）；
   *   · 幂等：重复写同一组 ⇒ 数组相同；去重保序（`normalizeInnateObjectIds` 唯一归一）；
   *   · 校验：save 必须存在；非空 ids 必须在 `objects`（同 gameId）里存在，否则抛 `INNATE_OBJECT_NOT_FOUND`；
   *   · 归属方向：本键是"角色有哪些先天体质"的**清单**，归属权威仍在 `objectInstances[objectId].ownership`；
   *   · 并发：VersionError 重读重放（同 setCharacterState）。
   *
   * @param {string} saveId
   * @param {string} characterId
   * @param {string[]} objectIds
   * @returns {Promise<Object>} 更新后的 characterState（未绑定时不含 innateObjectIds 键）
   */
  async setInnateObjectIds(saveId, characterId, objectIds) {
    const ids = normalizeInnateObjectIds(objectIds);
    if (!characterId || typeof characterId !== 'string') {
      const err = new TypeError('characterId 必须为非空字符串');
      err.code = 'INVALID_CHARACTER_ID';
      throw err;
    }

    const MAX_RETRY = 3;
    for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
      try {
        const save = await UserSave.findById(saveId);
        if (!save) {
          const err = new Error(`存档未找到: ${saveId}`);
          err.code = 'SAVE_NOT_FOUND';
          throw err;
        }

        if (ids.length) {
          const query = { objectId: { $in: ids } };
          if (save.gameId) query.gameId = save.gameId;
          const objects = await ObjectModel.find(query).select('objectId').lean();
          const found = new Set(objects.map((o) => o.objectId));
          const missing = ids.filter((id) => !found.has(id));
          if (missing.length) {
            const err = new Error(`应物不存在或不属于本世界: ${missing.join(', ')}`);
            err.code = 'INNATE_OBJECT_NOT_FOUND';
            err.missing = missing;
            throw err;
          }
        }

        // ★TD-20261113-YINGWU-KIND-CARRIER-A A2（雷定音：同一载体不许第二人绑定）：
        //   换人 = 解绑旧主 → 易手 → 绑新主；同档内同一 objectId 至多被一个角色持有。
        if (ids.length) {
          const holders = [];
          const csMap = save.data?.characterStates;
          if (csMap) {
            const csEntries = (typeof csMap.entries === 'function') ? [...csMap.entries()] : Object.entries(csMap);
            for (const [cid, st] of csEntries) {
              if (String(cid) === String(characterId)) continue;
              const list = Array.isArray(st?.innateObjectIds) ? st.innateObjectIds : [];
              const hit = ids.filter((id) => list.includes(id));
              if (hit.length) holders.push({ characterId: String(cid), objectIds: hit });
            }
          }
          if (holders.length) {
            const err = new Error(`应物已被其他角色绑定（同一载体不许第二人绑定）: ${holders.map((h) => h.objectIds.join(',')).join(';')}`);
            err.code = 'INNATE_OBJECT_ALREADY_BOUND';
            err.holders = holders;
            throw err;
          }
        }

        const existingRaw = _getMapValue(save.data?.characterStates, characterId) || {};
        const existing = (typeof existingRaw?.toObject === 'function') ? existingRaw.toObject() : existingRaw;
        const merged = { ...existing };
        if (ids.length) merged.innateObjectIds = ids;
        else delete merged.innateObjectIds;

        save.data = save.data || {};
        save.data.characterStates = save.data.characterStates || new Map();
        _setMapValue(save.data.characterStates, characterId, merged);
        save.markModified('data.characterStates');
        await save.save();

        Logger.info(`[SaveState] 体质格写口: 档=${saveId} 角色=${characterId} 绑定=${ids.length ? ids.join(',') : '（解绑）'}`);
        return _getMapValue(save.data.characterStates, characterId);
      } catch (err) {
        const isVersionConflict = err?.name === 'VersionError' || /No matching document found/.test(err?.message || '');
        if (!isVersionConflict || attempt === MAX_RETRY - 1) throw err;
        Logger.warn(`[SaveState] setInnateObjectIds 并发冲突，重试 ${attempt + 1}/${MAX_RETRY - 1}: ${characterId}`);
      }
    }
  }

  /**
   * 易手后同步角色侧近身清单（A3 配套·同一档一次 save）
   * @returns {Promise<{removed:string[], added:string|null}>}
   */
  async _syncInnateAfterTransfer(saveId, objectId, target) {
    const save = await UserSave.findById(saveId);
    if (!save || !save.data || !save.data.characterStates) return { removed: [], added: null };
    const cs = save.data.characterStates;
    const entries = (typeof cs.entries === 'function') ? [...cs.entries()] : Object.entries(cs);
    const removed = [];
    for (const [cid, stRaw] of entries) {
      const st = (typeof stRaw?.toObject === 'function') ? stRaw.toObject() : stRaw;
      const list = Array.isArray(st?.innateObjectIds) ? st.innateObjectIds : [];
      if (!list.includes(objectId)) continue;
      const next = list.filter((id) => id !== objectId);
      if (next.length) st.innateObjectIds = next; else delete st.innateObjectIds;
      _setMapValue(cs, cid, st);
      removed.push(String(cid));
    }
    let added = null;
    if (target && target.ownerType === 'character' && target.ownerId) {
      const cid = String(target.ownerId);
      const curRaw = _getMapValue(cs, cid) || {};
      const cur = (typeof curRaw?.toObject === 'function') ? curRaw.toObject() : curRaw;
      const list = Array.isArray(cur.innateObjectIds) ? cur.innateObjectIds.slice() : [];
      if (!list.includes(objectId)) {
        list.push(objectId);
        cur.innateObjectIds = list;
        _setMapValue(cs, cid, cur);
        added = cid;
      } else { added = cid; }
    }
    save.markModified('data.characterStates');
    await save.save();
    return { removed, added };
  }

  /**
   * 绑定漂移探针（A4·恒打含 0）：有主未绑 / 有绑无实例 / 双绑
   * @returns {Promise<{ownedUnbound:number, boundNoInstance:number, multiBound:number}>}
   */
  async auditInnateDrift(saveId) {
    let ownedUnbound = 0; let boundNoInstance = 0; let multiBound = 0;
    try {
      const save = await UserSave.findById(saveId).lean();
      const cs = save?.data?.characterStates;
      const oi = save?.data?.objectInstances;
      const entries = cs
        ? ((typeof cs.entries === 'function') ? [...cs.entries()] : Object.entries(cs))
        : [];
      const boundBy = new Map();
      for (const [cid, st] of entries) {
        for (const oid of (Array.isArray(st?.innateObjectIds) ? st.innateObjectIds : [])) {
          if (!boundBy.has(oid)) boundBy.set(oid, []);
          boundBy.get(oid).push(String(cid));
        }
      }
      const instIds = oi ? (typeof oi.keys === 'function' ? [...oi.keys()] : Object.keys(oi)) : [];
      // ★P3 须修 S1（2026-11-13）：必须**遍历实例**找"有主未绑"——只遍历绑定集合永远数不到
      //   "无人绑定的有主物"（真库 9856 寒雪剑/荒古正是此形）。
      for (const oid of instIds) {
        const ins = oi.get ? oi.get(oid) : oi[oid];
        const own = ins?.ownership || {};
        const owned = own.ownerType && own.ownerType !== 'unowned' && own.ownerId;
        const cids = boundBy.get(oid) || [];
        if (owned && !cids.includes(String(own.ownerId))) ownedUnbound += 1;
      }
      for (const [oid, cids] of boundBy) {
        if (cids.length > 1) multiBound += 1;
        if (!instIds.includes(oid)) boundNoInstance += 1;
      }
      try {
        require('../utils/probeLogger').probe('绑定-漂移',
          `档=${String(saveId).slice(-8)} 有主未绑=${ownedUnbound} 有绑无实例=${boundNoInstance} 双绑=${multiBound}`);
      } catch (_) { /* 埋点静默 */ }
    } catch (e) {
      Logger.warn('[SaveStateService] auditInnateDrift 失败（降级）:', e.message);
    }
    return { ownedUnbound, boundNoInstance, multiBound };
  }

  /**
   * 记录一次变爻事件
   * @param {string} saveId
   * @param {string} characterId
   * @param {Object} change — { fromHexagram, toHexagram, changedYao, trigger, beadId }
   * @param {Object} [options] — `{ skipAcquiredUpdate, gameId, forceStrength }` · TD-YAOCHAIN-P0 ★7 防爆：
   *   acquiredHexagram 实值化会经 routes/characters.js 的 `acquired` 投影（原 :148 · 该行已不存在·2026-09-21 P2 批核按最近语义锚定详情端点 `acquired: {` 投影（今 :568））→ getEffectiveHexagram 优先级翻转
   *   （全下游从先天卦悄然切变卦）。MASTER-YAOCHAIN 定音：Y-P0 仅 yaoHistory 记录实值，
   *   acquiredHexagram 消费面留重量档（本命卦演化另纲）再开闸。
   *   ★★2026-09-23（`TD-20260923-MAINLINE-A` 第2步①/P1-1）：`forceStrength` 是**结构侧侧道**——
   *   它只能由 `recordHoutianDrift` 的 `result.force` 得（漂移之后才算得出），而 `change` 会被原样
   *   `push` 进 `yaoHistory`（该条目 schema **未声明** `forceStrength` ⇒ 放进去只会被 strict 剥掉）
   *   ⇒ ★故走 `options`，只用于转给 `decisionAutoWire.onYaoChange` ⇒ 最终落到
   *   `specialSchedules[].originYaoChange.forceStrength`。★**不进 `yaoHistory` 条目**。
   */
  async recordYaoChange(saveId, characterId, change, options = {}) {
    const state = await this._getCharacterStateRaw(saveId, characterId) || {};
    state.yaoHistory = state.yaoHistory || [];
    state.yaoHistory.push({
      ...change,
      // E3-PROMPT Step3（2026-08-25）：变卦级别标注（chen/day/month/unknown——月=核算场稳固态）；
      // schema 已声明（Step0）防 strict 剥皮；存量缺省=unknown（R4）
      level: change.level || 'unknown',
      timestamp: new Date()
    });
    // Phase 4：acquiredHexagram 已结构化为 { name, symbol, changedAt, triggerBeadId }
    if (!options.skipAcquiredUpdate) {
      state.acquiredHexagram = {
        name: change.toHexagram || '',
        symbol: change.toSymbol || '',
        changedAt: new Date(),
        triggerBeadId: change.beadId || ''
      };
    }

    // ★★决断连线（P3b·`TD-20260921-DECISION-P3`）：**「变」落账之后**把这次变交给判定链。
    //   ★纪律：**fire-and-forget**（单次 AI 实测 11~47s ⇒ 绝不许阻塞封珠/复核主链）；
    //   ★默认关（`DECISION_AUTOWIRE=1` 才开·AI 花钱）；幂等与埋点在 `decisionAutoWire` 内。
    //   ★此处只传"来路锚"（`change.beadId`）——判定与落库都不在此重写（判例㉑ 单入口）。
    // ★★2026-09-23（`TD-20260923-MAINLINE-A` 第2步①·锁位表 §四-2）：
    //   · `level` 此前已传（旧 `:299`）；`forceStrength` **新增**——它只能由结构侧给
    //     （`recordHoutianDrift` 的 `result.force`，漂移发生之后才算得出）⇒ 走 `options` 侧道传入：
    //     ★**不放进 `change`**（`change` 会被原样 `push` 进 `yaoHistory`，而 `yaoHistory` 只声明了
    //     `level` 而**没有** `forceStrength` ⇒ 放进去只会被 strict 剥掉，白白多一个"写了却没有"的键）。
    try {
      const DecisionAutoWire = require('./decisionAutoWire');
      DecisionAutoWire.onYaoChange({
        saveId, gameId: options.gameId, characterId,
        beadId: change.beadId || '', changedYao: change.changedYao || [],
        level: change.level || '',
        forceStrength: options.forceStrength
      });
    } catch (e) {
      Logger.warn('[DecisionAutoWire] 连线挂载失败（不阻塞）:', e.message);
    }

    return this.setCharacterState(saveId, characterId, state);
  }

  /**
   * TD-YAOCHAIN-P2（2026-08-20 雷定音 ★6/★8）：形相层漂移唯一写入口
   *
   * houtianStateEngine 纯计算（不得碰库），本方法负责 IO：读旧态 → Engine 施加漂移 → 落档。
   * ★7 闸延续：全程不动 acquiredHexagram、不进 getEffectiveHexagram。
   *
   * @param {string} saveId
   * @param {string} characterId
   * @param {Object} event — { yao:0-5, delta?, direction?, beadId?, at?, rationale?, atDay?, nowDay? }
   *   ★MAINLINE-A 第5步：`atDay` = 本条漂移的**游戏内日序号**（来源 = `toGameDayAxis(gameTime)`；
   *   ★取不到就**不传** ⇒ 该条不入日轴 ⇒ 读侧计入 `undated` 且不衰减）；`nowDay` = 本次覆盖判定之"今日"
   *   （同一时刻 ⇒ 通常与 `atDay` 同值）。
   * @param {string} congenitalHexagram — 先天卦名（漂移方向推导与基线初始化）
   * @returns {Promise<{applied:boolean, crossed:boolean, reason?:string, directionClass?:string, expectedNow?:string, expectedCongenital?:string}>}
   *   ★2026-09-22 增：`directionClass`（`同向`/`合法回归`/`真悖离`/`未给`）+ 双参照期望，**被拒（`saturated`）时同样带出**
   */
  async recordHoutianDrift(saveId, characterId, event, congenitalHexagram, characterName = '') {
    const HoutianStateEngine = require('./houtianStateEngine');
    const state = await this._getCharacterStateRaw(saveId, characterId) || {};
    // TD-YAOENGINE-E2：跨临界追加 yaoHistory 需要 from/to 卦名——基线改写前后 lines 随返回值带出
    // （调用方免二次读档，防懒补偿竞态；加法兼容，旧调用方只用 applied/crossed/reason）
    const prevBaselineLines = state.houtian?.manifestationBaseline?.lines
      ? [...state.houtian.manifestationBaseline.lines]
      : null;   // null=首次漂移（基线将由 createEmpty 按先天初始化）
    // ★F-31 件①（2026-11-25）：日轴落账前的**同源兜底**——调用方递了 `gameTime` 但没递 `atDay` 时，
    //   由引擎唯一轴函数 `gameDayOf`（= `toGameDayAxis`）派生；仍取不到 ⇒ null ⇒ 引擎**不写** atDay。
    //   ★绝不用 0 / Date.now 兜底（`saveStateService:707` 明令）。
    const eventAtDay = (typeof event?.atDay === 'number' && Number.isFinite(event.atDay))
      ? event.atDay
      : (event?.gameTime ? HoutianStateEngine.gameDayOf(event.gameTime) : null);
    // ★F-31 件③配套：判定之"今日"缺省 = 本条的游戏日（写入与判定同一时刻 ⇒ 同值；
    //   与 `dialogueBeadService._applyYaoVerdictDrift` 的 `nowDay: atDay` 同口径）。
    //   ⇒ 只递 `gameTime` 的调用方也能让**衰减真的生效**；两者皆无 ⇒ null（不衰减）。
    const eventNowDay = (typeof event?.nowDay === 'number' && Number.isFinite(event.nowDay))
      ? event.nowDay
      : eventAtDay;
    // ★MAINLINE-A 第5步：把**角色身份**一并带进引擎事件 —— 只为探针 `爻变-势门槛` 的「角色=」可读
    //   （引擎是纯函数、无角色上下文；★这两个键**不参与任何判定**，只作留痕）
    const result = HoutianStateEngine.applyDrift(state.houtian, congenitalHexagram, {
      ...(event || {}),
      atDay: eventAtDay,
      nowDay: eventNowDay,
      characterId,
      characterName: characterName || ''
    });
    // ★D 闸改形（2026-09-22）：方向分类**被拒也要带出**（`saturated` 时"她想往哪动"必须可查——
    // 旧实现把 AI 判的方向抹成 undefined ⇒ 银蕊爻2 的 14 次"想开"在日志与账里都无痕）
    const dirMeta = {
      directionClass: result.directionClass || null,
      expectedNow: result.expectedNow || null,
      expectedCongenital: result.expectedCongenital || null,
      resolvedDirection: result.resolvedDirection || null,   // ★实际生效方向（写进 yaoHistory 供重放透传·反核 P0-②）
      invalidDirection: result.invalidDirection || null      // ★非字面量方向（上层须打哨点·不许静默丢弃）
    };
    if (!result.applied) {
      return { applied: false, crossed: false, reason: result.reason, ...dirMeta };
    }
    state.houtian = result.state;
    await this.setCharacterState(saveId, characterId, state);

    // 生产针（TD-YAOCHAIN-P2）：漂移可见化 / 临界改写可见化
    try {
      const { probe } = require('../utils/probeLogger');
      // 2026-08-24 埋点可读性：补角色中文名（调用方 event 无名字时保持 ID——dialogueBeadService 调用处已传 characterName，见 E2 接线）
      probe('形相-漂移', `角色=${characterName || characterId}${characterName ? '(' + characterId + ')' : ''} 爻位=${event.yao} ${result.state.driftHistory.slice(-1)[0]?.from}→${result.state.driftHistory.slice(-1)[0]?.to} bead=${event.beadId || '-'}`);
      if (result.crossed) {
        probe('形相-临界改写', `角色=${characterName || characterId}${characterName ? '(' + characterId + ')' : ''} 爻位=${event.yao} 基线v${result.state.manifestationBaseline.version} lines=[${result.state.manifestationBaseline.lines.join('')}]`);
      }
      // ★2026-09-22（反核 P1-1）：方向**非字面量**必须留痕——旧状（日月复核路径直传 review.driftDirection）
      // 会让 '阳'/'向阴' 之类被静默降级成"引擎兜底" ⇒ **她的判断无声丢弃且无针**。此处显式打针。
      if (dirMeta.invalidDirection) {
        probe('爻变-方向-非字面量', `角色=${characterName || characterId}${characterName ? '(' + characterId + ')' : ''} 爻位=${event.yao} 原值=${dirMeta.invalidDirection} →按"未给"处置（引擎按当前基线兜底）`);
      }
    } catch (_) { /* 埋点静默 */ }

    return {
      applied: true,
      crossed: result.crossed,
      // ★P1-1 修（2026-09-23 · P3 反核 P1-3）：**势的生产者** —— 引擎算出的 `force` 必须**透出**，
      //   否则第 6 步（T3 写侧闸）拿不到值写 `originYaoChange.forceStrength`（"势"会止步于返回值）。
      //   ★低势（未覆盖）时同样带出：它是"当时攒了多少"的**留痕**（红线 4：留痕非权威·读侧仍现算）。
      forceStrength: result.force,
      // TD-YAOENGINE-E2：跨临界 yaoHistory 的 from/to 推导素材（prev=null 时调用方按先天初始化补）
      prevBaselineLines,
      newBaselineLines: result.crossed ? [...result.state.manifestationBaseline.lines] : null,
      ...dirMeta
    };
  }

  /**
   * Y-E3 观法二（2026-08-25 雷定音 E3-2 双轨）：日/月级累积复核写入——
   * ① manifestations[yao] = 爻辞显影覆盖（元册02「九」=后天显影层，八为底九为色——不碰先天爻辞）
   * ② drift 应用（复用 recordHoutianDrift——跨临界自然追加 yaoHistory 历史链；未跨只显影+drift）
   * 雷定音：一个记录变化的历史（yaoHistory），一个是后天显影的覆盖（manifestations）——双轨并存。
   * ★2026-09-23 更正（P3 反核 P1-5/P1-4）：`yaoHistory` 的写者**不止辰级路**——
   *   现行口径 = **`services/crossedYaoHistoryRecorder` 是"跨临界 ⇒ 追加 yaoHistory"的唯一实现**，
   *   辰级路（`dialogueBeadService._applyYaoVerdictDrift`）与 A 门残路（`yaoExperienceService`）都走它；
   *   ★**本函数 `:438` 那处是同语义的**第二处**实现**（`level` 取 `day`/`month` + 随后要回写显影）
   *   ⇒ ★**本批不并**，**登记留给 T5 读账批**（收口后即为"一处实现"）。
   * @param {String} saveId / characterId
   * @param {Object} review - { yao, manifestationText, driftAmount?, driftDirection?, beadId?, rationale?, congenitalHexagram? }
   */
  async applyDayReview(saveId, characterId, review = {}, options = {}) {
    // E3-PROMPT Step3（2026-08-25）：options = { level('day'/'month'...), monthKey('3421-2') }——
    // R5 月锁定：月复核打月标（houtian.monthLock），月内日复核只 drift 不覆盖显影（月=核算场稳固态）
    // ★MAINLINE-A 第5步：`options.nowDay`（游戏内日序号·由调用方 `gameDayOf(gameTime)` 得）——
    //   ① 作本条漂移的 `atDay`（日轴入账）；② 作本次覆盖判定的 `nowDay`（势按日衰减）。
    //   ★取不到 ⇒ `null` ⇒ **不写 atDay**（读侧计入 `undated` 且不衰减；不许拿 0 冒充"第 0 日"）。
    const { level = 'day', monthKey = '', nowDay = null, gameTime = null } = options;
    const HoutianStateEngine = require('./houtianStateEngine');
    // ★F-31 件①（2026-11-25）：日轴**必须**由游戏时刻派生（唯一轴 = `toGameDayAxis`）——
    //   旧写法只认 `options.nowDay`；调用方若只递了 `gameTime`（本函数本来就收着它），
    //   日轴会静默落空 ⇒ atDay 不写、衰减不生效。⇒ 这里补一条**同源兜底**（不新增入参来源）：
    //   `nowDay` 优先；缺则 `gameDayOf(gameTime)`；两者皆无 ⇒ null（★不写 atDay，不许 0 冒充）。
    const dayAxis = Number.isFinite(nowDay) ? nowDay : (gameTime ? HoutianStateEngine.gameDayOf(gameTime) : null);
    const state = await this._getCharacterStateRaw(saveId, characterId) || {};
    const yao = review.yao;
    if (!Number.isInteger(yao) || yao < 0 || yao > 5) {
      return { applied: false, reason: 'invalid-yao' };
    }
    // ① 显影覆盖（九为色——日/月复核重写该爻后天显影）
    // E3-PROMPT（2026-08-25 雷定音）：移除 300 硬截断——融合重写（先天+上一级+本级）1200 字内由 AI 控制，
    // 不硬截断（束胸→略松→解开演进不在写入口腰斩；登记 TD-P2 E1）；manifestations Map of String 无 maxlength。
    const manifestText = review.manifestationText || '';
    // ② drift 应用（跨临界自然追加 yaoHistory——历史链；未跨只累积 drift）
    let driftResult = null;
    if (typeof review.driftAmount === 'number' && review.driftAmount > 0) {
      driftResult = await this.recordHoutianDrift(saveId, characterId, {
        yao,
        delta: review.driftAmount,
        direction: review.driftDirection || undefined,
        beadId: review.beadId || '',
        rationale: review.rationale || '',
        // ★MAINLINE-A 第5步：日轴入账 + 覆盖判定之"今日"（取不到 ⇒ 两键皆为 null ⇒ 引擎**不写** atDay）
        // ★F-31：`gameTime` 一并下传 ⇒ 即便 `nowDay` 缺，`recordHoutianDrift` 也能从**同一游戏时刻**派生
        atDay: dayAxis,
        nowDay: dayAxis,
        gameTime
      }, review.congenitalHexagram || '', review.characterName || '');
    }
    // ②b 跨临界 → 追加 yaoHistory 历史链（2026-08-25 补：此前日/月复核只写 driftHistory 不入历史链——
    // 辰级 E2 有此逻辑（dialogueBeadService 1035-1050），applyDayReview 缺失；对齐：crossed 时
    // nameFromLines 推导 from/to 卦名 → recordYaoChange（skipAcquiredUpdate 防 ★7 闸污染））
    if (driftResult && driftResult.applied && driftResult.crossed) {
      const prevLines = driftResult.prevBaselineLines
        || HoutianStateEngine.createEmpty(review.congenitalHexagram || '').manifestationBaseline.lines;
      const fromName = HoutianStateEngine.nameFromLines(prevLines) || review.congenitalHexagram || '';
      const toName = HoutianStateEngine.nameFromLines(driftResult.newBaselineLines) || fromName;
      await this.recordYaoChange(saveId, characterId, {
        fromHexagram: fromName,
        toHexagram: toName,
        changedYao: [yao],
        trigger: 'condense',
        beadId: review.beadId || '',
        direction: driftResult.resolvedDirection || undefined,   // ★实际生效方向（反核 P0-②：重放透传·不再靠默认推断）
        driftAmount: review.driftAmount,
        level   // E3-PROMPT Step3：日/月复核变卦级别标注（day/month）
      }, {
        skipAcquiredUpdate: true,
        // ★★P1-1 补修（2026-09-23 · P3 反核）：**势的透出** —— 本函数手里**已有**
        //   `driftResult.forceStrength`（`:382` 由 `recordHoutianDrift` 透出）却没交给写侧
        //   ⇒ 本路写出的 `originYaoChange.forceStrength` **恒缺**（"两键通电"在日/月路只通了一半）。
        //   ★走 `options` 侧道（与 `yaoExperienceService` 同形）⇒ `recordYaoChange:299` 转给
        //   `onYaoChange` ⇒ `applyDecision` 写 `originYaoChange.forceStrength`。
        forceStrength: driftResult.forceStrength,
        // ★**登记（本批不并·留给 T5 读账批）**：本块与 `crossedYaoHistoryRecorder` **同语义**
        //   （都是"跨临界 ⇒ 追加 yaoHistory"）⇒ 全仓「同语义」仍有**两处**实现（本处 + helper）。
        //   ★本批**不并**（本路 `level` 取 `day`/`month`、且随后要回写显影 ⇒ 另行收口更稳）。
        //   ★故本批的口径表述收窄为「**辰级路单权威**」（见 `会典 86 §1.1-4`）。
        gameId: review.gameId || undefined
      });
      try {
        const { probe } = require('../utils/probeLogger');
        probe('爻变-' + '历史链', `角色=${review.characterName || characterId}(${characterId}) 跨临界 ${fromName}→${toName} 爻位=${yao}（日/月复核）`);
      } catch (_) { /* 埋点静默 */ }
    }
    // ③ 显影统一最后补写（2026-08-25 修：recordHoutianDrift 内部用自己读的 state 落盘——
    // 若先写显影再 drift，显影会被 drift 的落盘覆盖丢失；统一 drift 后重读+补显影+落盘）
    // E3-PROMPT Step3（R5 月锁定）：月复核写显影+打月标（houtian.monthLock）；
    // 月内日复核（同 monthKey）只 drift 不覆盖显影（月=核算场稳固态——显影以月为准）
    let manifestWritten = false;
    if (manifestText) {
      const latest = await this._getCharacterStateRaw(saveId, characterId) || {};
      latest.houtian = latest.houtian || HoutianStateEngine.createEmpty(review.congenitalHexagram || '');
      latest.houtian.manifestations = latest.houtian.manifestations || {};
      const monthLocked = level === 'day' && monthKey && latest.houtian.monthLock && latest.houtian.monthLock.monthKey === monthKey;
      if (!monthLocked) {
        latest.houtian.manifestations[String(yao)] = manifestText;
        if (level === 'month' && monthKey) {
          latest.houtian.monthLock = { at: new Date(), monthKey };   // 月核算场锁定
        }
        await this.setCharacterState(saveId, characterId, latest);
        manifestWritten = true;
      }
    }
    // ══════════════════════════════════════════════════════════════════════════
    // ★★T1-2（2026-09-24）：**当前本卦的到时回归扫描**（日复核 = 一天一次的决断点）
    //   `元册33 §一/§四-③`「事件了结**或时限一至**，自动回归本卦」+「回归有**衰减计时**」。
    //   ── 为什么必须在这里（而不是读侧）：读侧已能"到期即不生效"，但那只是**她眼里回来了**；
    //      库里那条本卦档仍在（读口是纯读口·不许懒写）⇒ 探针 `变卦-到期未撤` 就是那个缺口。
    //   ── 为什么独立成模块：判据要与读侧**同一份**（`ScheduleService.regressionVerdict`），
    //      撤层要走**唯一写口**（判例㉑）—— 两者都不该埋在本函数里（本函数是后天/显影的事）。
    //   ── ★**非阻塞**：它是"打扫"，失败绝不许影响日复核的主产物（显影 + drift + 历史链）。
    //   ── ★`gameTime` 由调用方给（`yaoReviewChain` 手里就有）；缺 ⇒ 判据**不判到日**（宁可不误伤）。
    // ══════════════════════════════════════════════════════════════════════════
    try {
      const Regressor = require('./currentHexagramRegressor');
      await Regressor.scanAndRegress({
        saveId, characterId, gameTime, reason: '到时回归（日复核）'
      });
    } catch (e) {
      Logger.warn(`[SaveState] 本卦到时回归扫描失败（非阻塞·日复核主产物不受影响）: ${e.message}`);
    }
    return { applied: true, manifestWritten, driftApplied: !!driftResult?.applied, crossed: driftResult?.crossed || false };
  }

  /**
   * TD-YAOCHAIN-P2（★8 物化视图对账）：从 yaoHistory 实值条目重放重建 houtian
   * 旧档补偿通道——空壳条目（无 changedYao）自动跳过；houtian 已存在且 driftHistory
   * 不短于实值条目数时不重建（幂等）。返回 null 表示无需/无法重建。
   */
  async rebuildHoutian(saveId, characterId) {
    const HoutianStateEngine = require('./houtianStateEngine');
    const state = await this._getCharacterStateRaw(saveId, characterId) || {};
    const events = HoutianStateEngine.eventsFromYaoHistory(state.yaoHistory);
    if (!events.length) return null;
    const existingDrift = state.houtian?.driftHistory?.length || 0;
    if (existingDrift >= events.length) return null;   // 幂等：已覆盖实值条目

    const character = await Character.findById(characterId).lean();
    const hexName = character?.congenital?.hexagram?.name;
    if (!hexName) return null;

    state.houtian = HoutianStateEngine.rebuild(events, hexName);
    await this.setCharacterState(saveId, characterId, state);
    try {
      const { probe } = require('../utils/probeLogger');
      probe('形相-重建', `角色=${characterId} 重放=${events.length}条 基线v${state.houtian.manifestationBaseline.version}`);
    } catch (_) { /* 埋点静默 */ }
    return state.houtian;
  }

  /**
   * 记录角色位置变更
   * @param {string} saveId
   * @param {string} characterId
   * @param {string} sceneId — 场景ID
   * @param {string} position — 场景内位置描述（可选）
   */
  async setCharacterLocation(saveId, characterId, sceneId, position = '') {
    return this.setCharacterState(saveId, characterId, {
      currentLocation: sceneId,
      currentPosition: position,
      lastLocationUpdate: new Date()
    });
  }

  // ═══════════════════════════════════════════════════════════
  //  应物后天状态
  // ═══════════════════════════════════════════════════════════

  /**
   * 获取应物在指定存档中的后天实例
   * @param {string} saveId
   * @param {string} objectId — 应物 objectId（不是 MongoDB _id）
   * @returns {Promise<Object|null>}
   */
  async getObjectInstance(saveId, objectId) {
    const save = await UserSave.findById(saveId).lean();
    const instances = save?.data?.objectInstances || {};
    const raw = _getMapValue(instances, objectId) || null;
    // Task-OBJ-03: 向后兼容，内存补全缺失的 ownership（调用方负责写回）
    if (raw) {
      raw.ownership = raw.ownership || { ownerType: 'unowned', ownerId: '', acquiredAt: new Date() };
      raw.ownershipHistory = raw.ownershipHistory || [];
    }
    // Phase 4：返回深拷贝，避免调用方修改后污染原始文档
    return _deepClone(raw);
  }

  /**
   * 设置/更新应物后天实例
   * @param {string} saveId
   * @param {string} objectId
   * @param {Object} updates
   */
  async setObjectInstance(saveId, objectId, updates) {
    const save = await UserSave.findById(saveId);
    if (!save) throw new Error(`存档未找到: ${saveId}`);

    save.data = save.data || {};
    save.data.objectInstances = save.data.objectInstances || new Map();

    // 66-05 治理（TD-2026-0717-WDG-PHASE1 批次 E）：写入前补全容器缺失字段默认值
    // ★★Y-4a-hf 热修（2026-11-08·BUG-20261108-SETOBJECTINSTANCE）：`_getMapValue` 返回的是
    //   Mongoose `SingleNested` **子文档**；直接交给 `ContainerValidator.reconcileObjectInstance`
    //   时其 `{ ...current }` 会把 `$__`/`_doc`/`$__parent` 等内部键一并拷出 ⇒ `merged` 带内部键
    //   ⇒ `map.set()` 后 `map.get()` **仍返回旧子文档** ⇒ `save()` 落旧值（二次写起全部 no-op）。
    //   修法 A：先 `toObject()` 转纯对象再 reconcile（plain 输入时原样透传·零语义变更）。
    const existingRaw = _getMapValue(save.data.objectInstances, objectId) || {};
    const existing = (typeof existingRaw?.toObject === 'function') ? existingRaw.toObject() : existingRaw;
    const { value: reconciled } = ContainerValidator.reconcileObjectInstance(existing);
    const merged = { ...reconciled, ...updates };

    // ★★哨点扩容（2026-09-24 · `会典80 §八.8` 覆盖面 · `P2-20260924-T1e` 挂账项）：
    //   `形相-写键集` 此前**只覆盖 `characterStates`**；本函数是**同族的第二处"整块 cast 写口"**
    //   （`merged` 就是交给 mongoose 转型的那一份 objectInstance）⇒ 同样会**静默剥掉未声明键**
    //   （病根同 §八.8：进程内 schema 落后于磁盘）。⇒ 补同款哨点（**只侦察不修**·单行·不打印值）。
    //   ★报表取"最能分辨形状"的两件：**键集** + **`sixStates` 的形态**（`current` 在不在 /
    //     `history` 条数）—— 因为 `sixStates` 是"状态机推进"那族最常被丢的整块子档。
    try {
      const plainM = (typeof merged?.toObject === 'function') ? merged.toObject() : merged;
      const keys = Object.keys(plainM || {}).sort();
      const ss = plainM?.sixStates;
      const curState = (ss && ss.current !== undefined && ss.current !== null) ? ss.current : '缺';
      const histLen = Array.isArray(ss?.history) ? ss.history.length : 0;
      const { probe } = require('../utils/probeLogger');
      probe('应物-写键集',
        `应物=${objectId} 键集=[${keys.join(',')}] sixStates.current=${curState} sixStates.history=${histLen}`
        + ` 调用方=${_probeCaller()}`);
    } catch (_) { /* 埋点静默 */ }

    _setMapValue(save.data.objectInstances, objectId, merged);
    save.markModified('data.objectInstances');

    await save.save();
    return _getMapValue(save.data.objectInstances, objectId);
  }

  /**
   * P0-A3：应物六态唯一档级写层（窄语义，不改变通用 setObjectInstance 的造壳/合并语义）。
   * record-first 后由 Object 桶以真实 reflectionId 调用；同珠重试不重复 history，态值竞争不覆盖。
   */
  async applyObjectStateTransition(saveId, objectId, { expectedFrom, to, reason, reflectionId } = {}) {
    const instance = await this.getObjectInstance(saveId, objectId);
    if (!instance) return { status: 'instance-missing', historyIndex: null, instance: null };

    const sixStates = instance.sixStates || { current: 1, history: [] };
    const history = Array.isArray(sixStates.history) ? sixStates.history.slice() : [];
    const current = sixStates.current || 1;
    const existingIndex = reflectionId
      ? history.findIndex((entry) => String(entry?.reflectionId || '') === String(reflectionId))
      : -1;

    if (existingIndex >= 0 && Number(history[existingIndex]?.state) === Number(to)) {
      return { status: 'already_applied', historyIndex: existingIndex, instance };
    }
    if (Number(current) !== Number(expectedFrom) || existingIndex >= 0) {
      return { status: 'state_conflict', historyIndex: null, instance };
    }

    const historyIndex = history.length;
    history.push({ state: to, reflectionId: String(reflectionId || ''), timestamp: new Date(), reason });
    const updated = await this.setObjectInstance(saveId, objectId, {
      ...instance,
      sixStates: { ...sixStates, current: to, history }
    });
    return { status: 'applied', historyIndex, instance: updated };
  }

  /**
   * 对账存档三个后天容器，补全缺失字段（66-05 治理 Phase 1）
   *
   * 扫描 characterStates / objectInstances / userCharacter.acquiredObservation，
   * 只补缺失默认值，不覆盖已有值；有补全时持久化并输出补全报告。
   *
   * @param {string} saveId
   * @returns {Promise<Object>} 对账报告 { characterStates, objectInstances, acquiredObservation }
   */
  async reconcileContainers(saveId) {
    const save = await UserSave.findById(saveId);
    if (!save) throw new Error(`存档未找到: ${saveId}`);

    const report = {
      characterStates: { scanned: 0, patched: 0, added: [] },
      objectInstances: { scanned: 0, patched: 0, added: [] },
      acquiredObservation: { patched: false, added: [] }
    };
    let dirty = false;

    save.data = save.data || {};

    // ── characterStates ──
    const cs = save.data.characterStates || new Map();
    const rebuildCandidates = [];
    for (const [charId, state] of _getMapEntries(cs)) {
      report.characterStates.scanned++;
      const { value, added } = ContainerValidator.reconcileCharacterState(state);
      if (added.length > 0) {
        _setMapValue(cs, charId, value);
        report.characterStates.patched++;
        report.characterStates.added.push(`${charId}: ${added.join(', ')}`);
      }
      // TD-YAOCHAIN-P2（★8）：有实值变爻记录但缺 houtian 的旧档 → 挂 rebuild 补偿通道
      const plain = (typeof state?.toObject === 'function') ? state.toObject() : state;
      if (!plain?.houtian && Array.isArray(plain?.yaoHistory) &&
          plain.yaoHistory.some(e => Array.isArray(e?.changedYao) && e.changedYao.length > 0)) {
        rebuildCandidates.push(charId);
      }
    }
    if (report.characterStates.patched > 0) {
      save.data.characterStates = cs;
      save.markModified('data.characterStates');
      dirty = true;
    }

    // ── objectInstances ──
    const oi = save.data.objectInstances || new Map();
    for (const [oid, inst] of _getMapEntries(oi)) {
      report.objectInstances.scanned++;
      const { value, added } = ContainerValidator.reconcileObjectInstance(inst);
      if (added.length > 0) {
        _setMapValue(oi, oid, value);
        report.objectInstances.patched++;
        report.objectInstances.added.push(`${oid}: ${added.join(', ')}`);
      }
    }
    if (report.objectInstances.patched > 0) {
      save.data.objectInstances = oi;
      save.markModified('data.objectInstances');
      dirty = true;
    }

    // ── userCharacter.acquiredObservation ──
    if (save.data.userCharacter) {
      const current = save.data.userCharacter.acquiredObservation;
      const { value, added } = ContainerValidator.reconcileAcquiredObservation(current || {});
      if (added.length > 0) {
        save.data.userCharacter.acquiredObservation = value;
        save.markModified('data.userCharacter');
        report.acquiredObservation.patched = true;
        report.acquiredObservation.added = added;
        dirty = true;
      }
    }

    if (dirty) await save.save();

    // TD-YAOCHAIN-P2（★8）：reconcile 收尾挂 houtian 重建（旧档补偿，幂等）
    for (const charId of rebuildCandidates) {
      try {
        const rebuilt = await this.rebuildHoutian(saveId, charId);
        if (rebuilt) report.characterStates.added.push(`${charId}: houtian(rebuild×${rebuilt.driftHistory.length})`);
      } catch (e) {
        Logger.warn('[reconcileContainers] houtian 重建失败（非阻塞）:', charId, e.message);
      }
    }
    return report;
  }

  /**
   * 变更应物归属权
   * @param {string} saveId
   * @param {string} objectId
   * @param {Object} target — { ownerType, ownerId }
   * @param {string} reason — 'transfer'|'inherit'|'found'|'lost'|'forge'|'stolen'
   * @param {string} reflectionId — 关联的 reflection 珠子 ID
   * @param {Object} [spacetime] — 可选显式事件时空；对象整体优先，缺键不补默认值
   * @returns {Promise<Object>} 更新后的 ownership 对象
   */
  async transferOwnership(saveId, gameId, objectId, target, reason = 'transfer', reflectionId = '', spacetime) {
    // ★TD-20261113-YINGWU-KIND-CARRIER-A A3（雷定音）：无形应物（体质/功法/名讳）**不可易手**——
    //   归属按 S-1 锁定；"体质被夺/转移"属叙事事件，走事件/关系，不走 ownership。
    try {
      const ObjectModel0 = require('../models/object');
      const obj0 = gameId
        ? await ObjectModel0.findOne({ gameId, objectId }).lean()
        : await ObjectModel0.findOne({ objectId }).lean();
      const inst0 = await this.getObjectInstance(saveId, objectId);
      const oldOwn = (inst0 && inst0.ownership) || { ownerType: 'unowned', ownerId: '' };
      const sameOwner = String(oldOwn.ownerId || '') === String(target.ownerId || '')
        && String(oldOwn.ownerType || 'unowned') === String(target.ownerType || 'unowned');
      // ★#50（Y-4i·雷 2026-11-13 队列杂修）：fail-closed——物读不到 ⇒ 形态不可判 ⇒ **拒易手**
      //   （fail-open 时代：obj0=null 时 intangible 判定被跳过 ⇒ 无形体质可能被错误易手）。
      if (!obj0) {
        const err = new Error('应物不存在（gameId=' + gameId + ' objectId=' + objectId + '）·fail-closed 拒易手');
        err.code = 'OBJECT_NOT_FOUND';
        throw err;
      }
      if (obj0 && obj0.congenital && obj0.congenital.formType === 'intangible' && !sameOwner) {
        const err = new Error('无形应物（体质/功法/名讳）不可易手；如需转移叙事请走事件/关系');
        err.code = 'INTANGIBLE_NOT_TRANSFERABLE';
        throw err;
      }
    } catch (e) {
      if (e.code === 'INTANGIBLE_NOT_TRANSFERABLE' || e.code === 'OBJECT_NOT_FOUND') throw e;
      // ★#50：读炸同样 fail-closed（判不了形态就不许易手——宁可拦一次合法易手，不可放一次非法夺体）
      Logger.warn('[SaveStateService] intangible 判定读失败（fail-closed·阻断）:', e.message);
      const err = new Error('应物形态判定失败（读失败）·fail-closed 拒易手: ' + (e.message || ''));
      err.code = 'OBJECT_FORM_CHECK_FAILED';
      throw err;
    }

    const storedInstance = await this.getObjectInstance(saveId, objectId);
    const instance = storedInstance || {};

    // 记录旧归属
    const oldOwnership = instance.ownership || { ownerType: 'unowned', ownerId: '' };

    // 更新当前归属
    instance.ownership = {
      ownerType: target.ownerType || 'unowned',
      ownerId: target.ownerId || '',
      acquiredAt: new Date()
    };

        // ★N-3 源①写侧锚（雷 2026-11-13）：易主涉事人落 eventActorIds（只收 character 型 id）——
        //   读侧「在场亲历者知」/大势钦定面的锚点基础（旧珠无键兼容）。
        const involvedActors = [oldOwnership.ownerId, target.ownerId]
          .filter((x) => x && /^char_/.test(String(x)))
          .map(String);

    // 追加变更历史
    instance.ownershipHistory = instance.ownershipHistory || [];
    instance.ownershipHistory.push({
      ownerType: target.ownerType || 'unowned',
      ownerId: target.ownerId || '',
      timestamp: new Date(),
      reason,
      reflectionId: reflectionId || '',
      previousOwner: { ownerType: oldOwnership.ownerType, ownerId: oldOwnership.ownerId }
    });

    await this.setObjectInstance(saveId, objectId, instance);

    // P0-A1：主/轻共用一次坐标决定；显式对象整体优先，缺/非法不补 1/0。
    let ownershipEntryId = null;
    let ownershipErrorStage = null;
    let ownershipError = '';
    let reflectionEntryId = null;
    let reflectionErrorStage = null;
    let reflectionError = '';
    let objectForEvent = null;
    let saveForEvent = null;
    try {
      const ObjectModel = require('../models/object');
      objectForEvent = gameId
        ? await ObjectModel.findOne({ gameId, objectId })
        : await ObjectModel.findOne({ objectId });
      saveForEvent = await require('../models/userSave').findById(saveId).lean();
    } catch (coordinateReadErr) {
      Logger.warn('[SaveStateService] 易主坐标来源读取失败（非阻塞）:', coordinateReadErr.message);
    }

    const worldState = saveForEvent?.data?.worldState || {};
    const isCoordinateObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
    const cloneCoordinate = (value, seen = new Map()) => {
      if (value === null || typeof value !== 'object') return value;
      if (seen.has(value)) return '[Circular]';
      seen.set(value, true);
      if (Array.isArray(value)) return value.map((item) => cloneCoordinate(item, seen));
      const out = {};
      for (const key of Object.keys(value)) out[key] = cloneCoordinate(value[key], seen);
      return out;
    };
    const serializableInvalid = (value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        if (Number.isNaN(value)) return '[NaN]';
        return value > 0 ? '[Infinity]' : '[-Infinity]';
      }
      if (typeof value === 'bigint') return String(value);
      if (value && typeof value === 'object') return cloneCoordinate(value);
      return value;
    };
    // Mixed 默认 minimize 会剥空 POJO；非 POJO 空坐标对象落库仍为 {}，不改公共 Schema。
    class CoordTraceEmptyObject {}
    const preserveEmptyCoordinateObject = (value) => (
      isCoordinateObject(value) && Object.keys(value).length === 0 ? new CoordTraceEmptyObject() : value
    );
    const explicitSpacetime = isCoordinateObject(spacetime) ? cloneCoordinate(spacetime) : null;
    const saveGameTime = isCoordinateObject(worldState.gameTime) ? cloneCoordinate(worldState.gameTime) : null;
    const sourceReadAt = new Date().toISOString();
    const instanceSceneInput = instance?.currentSceneId;
    const instanceMissing = !storedInstance;
    const historyIndex = Math.max(0, (instance.ownershipHistory || []).length - 1);

    const selectOwnershipCoordinate = () => {
      const timeSource = explicitSpacetime
        ? 'explicit-spacetime'
        : (saveGameTime ? 'save-gameTime' : 'missing');
      const timeInput = timeSource === 'explicit-spacetime'
        ? explicitSpacetime
        : (timeSource === 'save-gameTime' ? saveGameTime : {});
      const selected = {};
      for (const key of ['origin', 'epoch', 'cycle', 'era', 'moment', 'hourName', 'calendarName']) {
        if (Object.prototype.hasOwnProperty.call(timeInput, key)) selected[key] = cloneCoordinate(timeInput[key]);
      }
      const missing = { time: [], scene: null };
      const invalid = { time: {}, scene: null };
      for (const key of ['year', 'month', 'day', 'hour']) {
        const value = timeInput[key];
        if (!Object.prototype.hasOwnProperty.call(timeInput, key) || value === null || value === undefined) {
          missing.time.push(key);
          continue;
        }
        const valid = key === 'hour'
          ? Number.isInteger(value) && value >= 0 && value <= 11
          : Number.isFinite(value) && Number.isInteger(value);
        if (!valid) {
          invalid.time[key] = serializableInvalid(value);
          continue;
        }
        selected[key] = value;
      }

      let sceneId = '';
      let sceneSource = 'missing';
      if (typeof instanceSceneInput === 'string' && instanceSceneInput.trim()) {
        sceneId = instanceSceneInput;
        sceneSource = 'instance-scene';
      } else if (instanceSceneInput === null || instanceSceneInput === undefined
        || (typeof instanceSceneInput === 'string' && !instanceSceneInput.trim())) {
        missing.scene = instanceMissing ? 'instance-missing' : 'instance-empty';
      } else {
        invalid.scene = serializableInvalid(instanceSceneInput);
      }
      selected.sceneId = sceneId;
      return {
        spacetime: selected,
        sceneId,
        trace: {
          version: 1,
          timeSource,
          sceneSource,
          missing,
          invalid,
          inputs: {
            explicitSpacetime: cloneCoordinate(explicitSpacetime),
            saveGameTime: cloneCoordinate(saveGameTime),
            instanceSceneId: instanceSceneInput === undefined ? null : cloneCoordinate(instanceSceneInput)
          },
          asOf: { sourceReadAt, eventTimeRef: 'spacetime', persistedAtRef: 'createdAt' },
          links: { historyIndex, reflectionId: reflectionId || '' }
        }
      };
    };
    const ownershipCoordinate = selectOwnershipCoordinate();
    const traceFor = (writer) => {
      const trace = cloneCoordinate(ownershipCoordinate.trace);
      trace.invalid.time = preserveEmptyCoordinateObject(trace.invalid.time);
      trace.inputs.explicitSpacetime = preserveEmptyCoordinateObject(trace.inputs.explicitSpacetime);
      trace.inputs.saveGameTime = preserveEmptyCoordinateObject(trace.inputs.saveGameTime);
      trace.links = preserveEmptyCoordinateObject(trace.links);
      return { writer, ...trace };
    };

    // 【Task-OBJ-05】归属变更自动写入 ChronicleV2 珠子
    try {
      const chronicleService = require('./chronicleService');
      if (objectForEvent) {
        const ownershipBead = await chronicleService.record({
          entryId: `chnv2_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
          gameId: saveForEvent?.gameId || '',
          saveId,
          ownerType: 'object',
          ownerId: objectId,
          eventActorIds: involvedActors,
          eventType: 'ownership_change',
          summary: `${objectForEvent.name || objectId} 归属变更: ${oldOwnership.ownerId || '无主'} → ${target.ownerId || '无主'}`,
          spacetime: ownershipCoordinate.spacetime,
          sceneId: ownershipCoordinate.sceneId,
          source: 'system',
          reflection: {
            eventType: 'OWNER_CHANGE',
            oldOwnerId: oldOwnership.ownerId || '',
            newOwnerId: target.ownerId || '',
            oldOwnerType: oldOwnership.ownerType || '',
            newOwnerType: target.ownerType || '',
            sceneId: ownershipCoordinate.sceneId,
            description: `${objectForEvent.name || objectId} 归属变更: ${oldOwnership.ownerId || '无主'} → ${target.ownerId || '无主'}`,
            changeCount: 1,
            ownerChanges: 1,
            sceneChanges: 0,
            stateChanges: 0,
            keyMoment: '归属变更'
          },
          metadata: {
            reason,
            oldOwnerType: oldOwnership.ownerType,
            oldOwnerId: oldOwnership.ownerId,
            newOwnerType: target.ownerType,
            newOwnerId: target.ownerId,
            objectCondensed: false,
            coordTrace: traceFor('saveStateService.transferOwnership#ownership_change')
          }
        });
        ownershipEntryId = ownershipBead?.entryId || null;
      }
    } catch (beadErr) {
      ownershipErrorStage = 'ownership_change-record';
      ownershipError = beadErr.message || String(beadErr);
      Logger.warn('[SaveStateService] 归属变更珠子写入失败（非阻塞）:', beadErr.message);
    }

    // ★★Y-4b-1a T1-A（雷 2026-11-09 定音「走 A 案」）：接口面**轻映照珠**。
    //
    // ★为什么不用 recordYaoExperience？（判例·BUG-20261109-YAOEXP-INTERFACE）
    //   1) 它内部无条件调 AI 凝练（timeout 60s × 最多 2 次）⇒ 最坏 ~120s 阻塞易主 HTTP；
    //   2) 写面远超 1 颗映照珠：experience 珠（source:ai）+ 可选 star_resonance 珠，
    //      并会调 recordHoutianDrift **改角色六爻形相**（易主应物不应顺带改角色爻变）；
    //   3) AI 面易主（encounter.ownershipChange）也走 transferOwnership ⇒ 接线后同一对话再进一次
    //      ⇒ 一次对话易主 reflection +2（零去重）；
    //   4) 值域只有 unowned/character/player/world（无 playerCharacter）。
    // ⇒ A 案只写 1 颗 chronicle eventType:reflection、source:system（无 AI/无漂移/无递归/不产 experience 珠）。
    const ownerIsPerson = target.ownerType === "character" || target.ownerType === "player";
    let mirrorResult = "跳过";
    let mirrorReason = ownerIsPerson ? "" : "目标非具体人";
    if (ownerIsPerson) {
      try {
        const objForMirror = objectForEvent;
        const saveForMirror = saveForEvent;
        const chronicleForMirror = require("./chronicleService");
        const objName = (objForMirror && objForMirror.name) || objectId;
        const mirrorBead = await chronicleForMirror.recordReflection({
          gameId,
          saveId,
          userId: (saveForMirror && saveForMirror.userId) || undefined,
          source: "system",
          spacetime: ownershipCoordinate.spacetime,
          objectAnchor: {
            objectId,
            objectName: objName,
            hexagram: (objForMirror && objForMirror.congenital && objForMirror.congenital.hexagram && objForMirror.congenital.hexagram.name) || "",
            element: (objForMirror && objForMirror.congenital && objForMirror.congenital.element) || ""
          },
          reflection: {
            observerType: "character",
            observerId: target.ownerId || "",
            sceneId: ownershipCoordinate.sceneId,
            perceivedImagery: objName + "易主：" + (oldOwnership.ownerId || "无主") + "→" + (target.ownerId || "无主")
          },
          eventActorIds: involvedActors,
          metadata: { coordTrace: traceFor('saveStateService.transferOwnership#reflection') }
        });
        reflectionEntryId = mirrorBead?.entryId || null;
        mirrorResult = mirrorBead ? "成" : "跳过";
        mirrorReason = mirrorBead ? "" : "recordReflection 返回空（锚/字段缺失）";
      } catch (mirrorErr) {
        reflectionErrorStage = 'reflection-record';
        reflectionError = mirrorErr.message || String(mirrorErr);
        mirrorResult = "失败";
        mirrorReason = mirrorErr.message;
        try {
          const Logger3 = require("../utils/logger");
          Logger3.warn("[SaveStateService] 接口面轻映照失败（非阻塞·A案）:", mirrorErr.message);
        } catch (_) { /* 静默 */ }
      }
    }
    try {
      const { probe } = require("../utils/probeLogger");
      const traceSummary = " 档=" + saveId + " 书=" + gameId + " 物=" + objectId
        + " 主entryId=" + ownershipEntryId + " 轻entryId=" + reflectionEntryId
        + " 主errorStage=" + ownershipErrorStage + " 轻errorStage=" + reflectionErrorStage
        + " 主writer=saveStateService.transferOwnership#ownership_change"
        + " 轻writer=saveStateService.transferOwnership#reflection version=1"
        + " timeSource=" + ownershipCoordinate.trace.timeSource
        + " sceneSource=" + ownershipCoordinate.trace.sceneSource
        + " missing=" + JSON.stringify(ownershipCoordinate.trace.missing)
        + " invalid=" + JSON.stringify(ownershipCoordinate.trace.invalid)
        + " asOf=" + JSON.stringify(ownershipCoordinate.trace.asOf)
        + " 主错误=" + (ownershipError || '-') + " 轻错误=" + (reflectionError || '-');
      probe("应物-映照",
        "物=" + objectId + " 易主=" + (oldOwnership.ownerId || "无主") + "→" + (target.ownerId || "无主")
        + " 目标=" + (target.ownerType || "unowned") + " 结果=" + mirrorResult + (mirrorReason ? " 原因=" + mirrorReason : "")
        + traceSummary);
      probe("应物-映照缺口",
        "物=" + objectId + " 易主=" + (oldOwnership.ownerId || "无主") + "→" + (target.ownerId || "无主")
        + " 原因=" + reason + " 映照=已接(A案·source=system)" + traceSummary);
    } catch (_) { /* 埋点静默 */ }

    // ★TD-20261113-YINGWU-KIND-CARRIER-A A3：易手联动——旧主移除、新主（character）加入。
    //   同一档内先 pull 再 add；失败不阻断主流程（有 probe/日志），读侧以 ownership 为准。
    try {
      const syncRes = await this._syncInnateAfterTransfer(saveId, objectId, target);
      require('../utils/probeLogger').probe('应物-易手绑定同步',
        `物=${objectId} 旧主移除=${syncRes.removed.length ? syncRes.removed.map((c) => String(c).slice(-6)).join(',') : '无'} 新主=${syncRes.added ? String(syncRes.added).slice(-6) : '无'}`);
    } catch (syncErr) {
      Logger.warn('[SaveStateService] 易手联动 inn 失败（非阻塞·读侧以 ownership 为准）:', syncErr.message);
    }

    return instance.ownership;
  }

  /**
   * 查询应物当前归属
   * @param {string} saveId
   * @param {string} objectId
   * @returns {Promise<Object>}
   */
  async getOwnership(saveId, objectId) {
    const instance = await this.getObjectInstance(saveId, objectId);
    return instance?.ownership || { ownerType: 'unowned', ownerId: '' };
  }

  /**
   * 记录应物被映照一次
   * 自动检查六态是否需要推进
   * @param {string} saveId
   * @param {string} objectId
   * @param {Object} reflection — { beadId, characterId }
   */
  async recordObjectReflection(saveId, objectId, reflection) {
    const instance = await this.getObjectInstance(saveId, objectId) || {};

    // 映照历史
    instance.reflectionHistory = instance.reflectionHistory || [];
    instance.reflectionHistory.push({
      ...reflection,
      timestamp: new Date()
    });

    // 映照计数
    instance.reflectionCount = (instance.reflectionCount || 0) + 1;
    instance.lastReflectedAt = new Date();

    // 六态推进检查（简化版：每10次映照推进一态）
    // TODO: 后续接入应物系统的完整六态推进规则
    const currentState = instance.sixStates?.current || 1;
    const newState = Math.min(6, Math.floor(instance.reflectionCount / 10) + 1);

    if (newState !== currentState) {
      instance.sixStates = instance.sixStates || { current: 1, history: [] };
      instance.sixStates.history = instance.sixStates.history || [];
      instance.sixStates.history.push({
        state: newState,
        reflectionId: reflection.beadId,
        timestamp: new Date(),
        reason: reflection.reason || 'observerUsed'
      });
      instance.sixStates.current = newState;
    }

    return this.setObjectInstance(saveId, objectId, instance);
  }

  /**
   * 设置应物位置
   * @param {string} saveId
   * @param {string} objectId
   * @param {string} sceneId
   * @param {string} location — 场景内位置
   */
  async setObjectLocation(saveId, objectId, sceneId, location = '') {
    return this.setObjectInstance(saveId, objectId, {
      currentSceneId: sceneId,
      currentLocation: location,
      lastLocationUpdate: new Date()
    });
  }

  // ═══════════════════════════════════════════════════════════
  //  OBJ-CONS v1.0 新增：应物区间压缩状态管理
  // ═══════════════════════════════════════════════════════════

  /**
   * 获取应物的区间压缩状态
   * @param {string} saveId — 存档ID
   * @param {string} objectId — 应物 objectId
   * @returns {Promise<Object>} 区间状态（深拷贝，避免引用污染）
   */
  async getObjectIntervalState(saveId, objectId) {
    const save = await UserSave.findById(saveId).lean();
    const instances = save?.data?.objectInstances || {};
    const instance = _getMapValue(instances, objectId) || {};
    const interval = instance.condensationInterval || {};
    return {
      startYear: null, startMonth: null, startDay: null,
      days: 0, lastState: null, lastOwnerId: null, lastSceneId: null, isOpen: false,
      ...interval
    };
  }

  /**
   * 更新应物的区间压缩状态
   * @param {string} saveId — 存档ID
   * @param {string} objectId — 应物 objectId
   * @param {Object} intervalState — 新区间状态
   * @returns {Promise<Object>} 更新后的完整实例
   */
  async setObjectIntervalState(saveId, objectId, intervalState) {
    const save = await UserSave.findById(saveId);
    if (!save) throw new Error(`存档未找到: ${saveId}`);

    save.data = save.data || {};
    save.data.objectInstances = save.data.objectInstances || new Map();

    const existingRaw = _getMapValue(save.data.objectInstances, objectId) || {};
    // P0-A3 唯一例外（lead 裁示）：仅做 SingleNested→plain 保真转换；写口、字段与区间语义不变。
    // 与 setObjectInstance 既有修法同型；直接展开 SingleNested 会把 $__/_doc 一并拷出并保存旧子文档。
    const existing = (typeof existingRaw?.toObject === 'function') ? existingRaw.toObject() : existingRaw;
    const merged = {
      ...existing,
      condensationInterval: {
        ...existing.condensationInterval,
        ...intervalState
      }
    };
    _setMapValue(save.data.objectInstances, objectId, merged);
    save.markModified('data.objectInstances');

    await save.save();
    return _getMapValue(save.data.objectInstances, objectId);
  }

  // ═══════════════════════════════════════════════════════════
  //  玩家后天观法
  // ═══════════════════════════════════════════════════════════

  /**
   * 更新玩家后天观法（acquiredObservation）
   * Phase 4 统一写入入口：所有对 `data.userCharacter.acquiredObservation` 的写入必须走这里。
   *
   * @param {string} saveId
   * @param {Object|Function} updater - 要合并的对象，或接收当前 observation 返回新对象的函数
   * @returns {Promise<Object>} 更新后的 acquiredObservation
   */
  async updateAcquiredObservation(saveId, updater) {
    const save = await UserSave.findById(saveId);
    if (!save) throw new Error(`存档未找到: ${saveId}`);

    save.data = save.data || {};
    save.data.userCharacter = save.data.userCharacter || {};

    const current = save.data.userCharacter.acquiredObservation || {};
    const { value } = ContainerValidator.reconcileAcquiredObservation(current);

    const update = typeof updater === 'function' ? updater(value) : updater;
    save.data.userCharacter.acquiredObservation = {
      ...value,
      ...update
    };

    save.markModified('data.userCharacter');
    await save.save();
    return save.data.userCharacter.acquiredObservation;
  }

  /**
   * 获取玩家后天观法（只读）
   * @param {string} saveId
   * @returns {Promise<Object>}
   */
  async getAcquiredObservation(saveId) {
    const save = await UserSave.findById(saveId).lean();
    const current = save?.data?.userCharacter?.acquiredObservation || {};
    const { value } = ContainerValidator.reconcileAcquiredObservation(current);
    return value;
  }

  // ═══════════════════════════════════════════════════════════
  //  批量初始化
  // ═══════════════════════════════════════════════════════════

  /**
   * 为新存档初始化所有角色和应物的后天状态
   * 在创建新存档时调用
   * @param {string} saveId
   * @param {string} gameId — 可选，如果存档关联了游戏
   * @param {{onlyVisible?: boolean}} [options] — 件⑤：`onlyVisible:true` ⇒ 只初始化可见应物（开档链口径）
   */
  async initializeForNewSave(saveId, gameId = null, options = {}) {
    const save = await UserSave.findById(saveId);
    if (!save) throw new Error(`存档未找到: ${saveId}`);

    const characterStates = {};
    const objectInstances = {};

    // 初始化角色状态（Phase 4：字段结构与 CharacterStateSchema 对齐）
    if (gameId) {
      const characters = await Character.find({ gameId }).lean();
      for (const c of characters) {
        const cid = c._id.toString();
        characterStates[cid] = {
          acquiredHexagram: { name: '', symbol: '', changedAt: null, triggerBeadId: '' },
          currentLocation: c.defaultLocation || '',
          currentPosition: '',
          favorability: 50,
          trust: 50,
          mood: '平静',
          dialogueCount: 0,
          lastDialogueAt: null,
          yaoHistory: [],
          relationshipFlags: {},  // GW-014 方案 D：开放词表对象 {flagName: count}
          relationshipModifiers: []
        };
      }
    }

    // 初始化应物实例（按游戏隔离）——★件⑤：形状/取数/归属走模块级单一实现
    const objects = await _loadObjectsForInit(gameId, options.onlyVisible === true);
    for (const o of objects) {
      objectInstances[o.objectId] = _newObjectInstance(o);
    }

    save.data.characterStates = characterStates;
    save.data.objectInstances = objectInstances;
    await save.save();

    // ★件⑤针：开档实例（全新建档 ⇒ 已有=0；0 件也打）
    _probeOpenSaveInstances(saveId, gameId, objects.length, objects.length, 0);

    return {
      characterCount: Object.keys(characterStates).length,
      objectCount: Object.keys(objectInstances).length
    };
  }

  /**
   * 为已有存档补全缺失的后天状态字段
   * 在升级时使用（已有存档可能缺少 characterStates/objectInstances）
   *
   * ★TD-20261108-YINGWU-Y4a 件⑤：本函数**挂回开档链**（`routes/userSaves.js` 开档物化后·POST 创建新档）。
   *   开档调用传 `{ onlyVisible: true }` ⇒ 只初始化"可见应物"，并打 `应物-开档实例` 针（恒打含 0）。
   *   ★幂等：已存在的实例**一律不覆盖**（`_getMapValue` 有值即跳过）——复跑只增"已有"计数。
   *   ★迁移脚本（`scripts/migrate-galgame.js:36`）不传 options ⇒ 保持**全量**旧口径（行为不变）。
   * @param {string} saveId
   * @param {{onlyVisible?: boolean}} [options]
   */
  async ensureStateFields(saveId, options = {}) {
    const save = await UserSave.findById(saveId);
    if (!save) return null;

    const gameId = save.gameId;

    // 若两个容器都缺失，走完整初始化
    if (!save.data.characterStates && !save.data.objectInstances) {
      return this.initializeForNewSave(saveId, gameId, options);
    }

    // 确保容器存在（可能只缺其中一个）
    save.data.characterStates = save.data.characterStates || new Map();
    save.data.objectInstances = save.data.objectInstances || new Map();

    // 补全新角色
    if (gameId) {
      const characters = await Character.find({ gameId }).lean();
      for (const c of characters) {
        const cid = c._id.toString();
        if (!_getMapValue(save.data.characterStates, cid)) {
          _setMapValue(save.data.characterStates, cid, {
            acquiredHexagram: { name: '', symbol: '', changedAt: null, triggerBeadId: '' },
            currentLocation: c.defaultLocation || '',
            currentPosition: '',
            favorability: 50,
            trust: 50,
            mood: '平静',
            dialogueCount: 0,
            lastDialogueAt: null,
            yaoHistory: [],
            relationshipFlags: {},  // GW-014 方案 D：开放词表对象 {flagName: count}
            relationshipModifiers: []
          });
        }
      }
    }

    // 补全新应物（★件⑤：形状/归属走模块级单一实现；可见性按调用方口径）
    const objects = await _loadObjectsForInit(gameId, options.onlyVisible === true);
    let createdObjects = 0;
    let existedObjects = 0;
    for (const o of objects) {
      if (_getMapValue(save.data.objectInstances, o.objectId)) {
        existedObjects++;
        continue;
      }
      _setMapValue(save.data.objectInstances, o.objectId, _newObjectInstance(o));
      createdObjects++;
    }

    await save.save();
    // ★件⑤针：开档实例（幂等复跑 ⇒ 初始化=0 / 已有=N；0 件也打）
    _probeOpenSaveInstances(saveId, gameId, objects.length, createdObjects, existedObjects);
    return {
      characterCount: _getMapEntries(save.data.characterStates || new Map()).length,
      objectCount: _getMapEntries(save.data.objectInstances || new Map()).length
    };
  }
}

module.exports = new SaveStateService();
