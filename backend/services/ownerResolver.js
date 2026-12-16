/**
 * ownerResolver — **潜龙珠 owner 归属解析的唯一一处**（TD-PLAYERGUARD2 · P2-2）
 *
 * 施工令：docs/运志/TD-PLAYERGUARD2-20260912_玩家潜龙珠接线_施工令.md（§三 P2-2 · §0.3 H-1 · §二红线 4）
 * 设计稿：docs/运志/DESIGN-20260911-PLAYERBEAD_玩家潜龙珠_设计稿.md（§五·补 D1 定音 `'playerCharacter'`）
 *
 * ── 为什么必须"唯一一处"（判例㉑「归一化必须对称·不许按来源打补丁」）────────────────────
 *   改前：`routes/qianlong.js` **4 处** `Character.findById` 写死查 `characters` 集合
 *   ⇒ 玩家角色的 `_id`（`mem_*`·存在 `usercharacters` 集合）**必然查不到** ⇒ 404
 *   ⇒ 玩家珠"存得进、无人读"（设计稿 §1.3）。若在 4 处各打一个补丁（"先查 Character 再查
 *   UserCharacter"），就是判例㉑ 明令禁止的**按来源打补丁**：四个面会各自漂移成四种解析口径。
 *   ⇒ 收敛成**一个** `resolveOwner()`：入参只有 `ownerType + ownerId`，**分流只在本文件内发生**。
 *
 * ── 默认值就是契约（判例㉓）──────────────────────────────────────────────────────
 *   `ownerType` 缺省 = `'character'`（★H-1）⇒ **NPC 侧调用方一律不传** ⇒ 行为与改前逐字相同。
 *
 * ── 两个集合的语义（D1 的硬理由·设计稿 §1.1）────────────────────────────────────────
 *   `'character'`       → `characters` 集合（NPC·`char_*`）
 *   `'playerCharacter'` → `usercharacters` 集合（玩家自定义角色·`UserCharacter._id`）
 *   ★**严禁**用 `'player'`：该槽已被 1,880 颗 **userId 维度**的珠占用（`acquiredObservationTracker`）
 *     ⇒ 用它 = 同一 `ownerType` 下两种 `ownerId` 语义 = 字段双语义（设计稿 §1.1）。
 *
 * @module services/ownerResolver
 */

'use strict';

const Logger = require('../utils/logger');

/** NPC 角色（`characters` 集合）——**默认值**（判例㉓·H-1 的基石） */
const OWNER_TYPE_CHARACTER = 'character';
/** 玩家自定义角色（`usercharacters` 集合·D1 定音新增 enum 值） */
const OWNER_TYPE_PLAYER_CHARACTER = 'playerCharacter';
/** 势力（`factions` 集合·TD-FACTIONREL-TL1·势力侧潜龙珠链——雷 2026-09-17 定音） */
const OWNER_TYPE_FACTION = 'faction';
/**
 * 天下大势（**哨兵归属·无集合无文档**·TD-FACTIONREL-TL4·雷 2026-09-18 定音五门）。
 * ★与 `qianlongService.js` 的 `WORLD_OWNER_ID = 'world'`（原 :1421·今 :1518）**同值同源**——
 *   ★**不得** `require('../services/qianlongService')` 取它：qianlongService.js 顶部 `require('./ownerResolver')`（原 :32）
 *     反向 require 本模块 ⇒ **循环依赖**。此处用字面量 + 注释指向同源。
 */
const OWNER_TYPE_WORLD = 'world';
/**
 * 应物（`objects` 集合·TD-20261108-YINGWU-Y1 件③·五值口径）。
 * ★只扩口径（OWNER_TYPES / modelForOwnerType）；本批**不接**生成器（Y-3 事）、不动编辑面（Y-5 事）。
 */
const OWNER_TYPE_OBJECT = 'object';

/** 本批**认识**的 ownerType（不含 `player`/`scene`——那些不是本路由的归属面） */
const OWNER_TYPES = [OWNER_TYPE_CHARACTER, OWNER_TYPE_PLAYER_CHARACTER, OWNER_TYPE_FACTION, OWNER_TYPE_WORLD, OWNER_TYPE_OBJECT];
const DEFAULT_OWNER_TYPE = OWNER_TYPE_CHARACTER;

/**
 * 归一化 `ownerType`（**唯一一处**）：未知/缺省一律落 `'character'`（判例㉓）。
 * ★不抛错、不 400：参数面由路由的 Joi 白名单把关；这里只保证"服务内部永远拿到一个合法值"。
 * @param {String} raw
 * @returns {String} `'character'` | `'playerCharacter'` | `'faction'` | `'world'` | `'object'`（★Y-1 五值）
 */
function normalizeOwnerType(raw) {
  const v = raw === undefined || raw === null ? '' : String(raw).trim();
  if (v === OWNER_TYPE_PLAYER_CHARACTER) return OWNER_TYPE_PLAYER_CHARACTER;
  if (v === OWNER_TYPE_FACTION) return OWNER_TYPE_FACTION;   // TD-FACTIONREL-TL1
  if (v === OWNER_TYPE_WORLD) return OWNER_TYPE_WORLD;       // TD-FACTIONREL-TL4（哨兵归属·直返）
  if (v === OWNER_TYPE_OBJECT) return OWNER_TYPE_OBJECT;     // TD-20261108-YINGWU-Y1（件③·五值口径）
  if (v === OWNER_TYPE_CHARACTER || v === '') return OWNER_TYPE_CHARACTER;
  // 未知值：落默认值（不静默造新语义）+ 留痕（可观测，判例㉒）
  try {
    Logger.warn(`[OwnerResolver] 未知 ownerType「${v}」→ 落默认值 ${DEFAULT_OWNER_TYPE}（已知：${OWNER_TYPES.join('/')}）`);
  } catch (_) { /* 日志失败不阻塞 */ }
  return DEFAULT_OWNER_TYPE;
}

/** ownerType 是否为本批已知值（路由做入参校验用；未知值走 400 而非静默落默认） */
function isKnownOwnerType(raw) {
  const v = raw === undefined || raw === null ? '' : String(raw).trim();
  return v === '' || OWNER_TYPES.includes(v);
}

/** ownerType 是否为"玩家角色"（消费面判断用·零 DB） */
function isPlayerOwnerType(raw) {
  return normalizeOwnerType(raw) === OWNER_TYPE_PLAYER_CHARACTER;
}

/**
 * ownerType → mongoose 模型（**本函数是"两表分流"的唯一落点**）
 * @param {String} ownerType
 * @returns {Object} mongoose Model
 */
function modelForOwnerType(ownerType) {
  const models = require('../models');
  // ★TD-FACTIONREL-TL4：world 是哨兵归属·**无模型**——必须返 null（不加则落下方默认支误指 Character）
  if (normalizeOwnerType(ownerType) === OWNER_TYPE_WORLD) return null;
  if (normalizeOwnerType(ownerType) === OWNER_TYPE_FACTION) return models.Faction;   // TD-FACTIONREL-TL1
  // ★TD-20261108-YINGWU-Y1（件③）：object → Object 模型（models/index.js 的 Object 键
  //   = `require('../models/object')` 的直接导出 `module.exports = ObjectModel`·同一模块实例）。
  if (normalizeOwnerType(ownerType) === OWNER_TYPE_OBJECT) return models.Object;
  return isPlayerOwnerType(ownerType) ? models.UserCharacter : models.Character;
}

/** 集合名（针文/日志用名非 ID 的载体提示） */
function collectionNameForOwnerType(ownerType) {
  // ★TD-FACTIONREL-TL4（2026-09-18·令 §三 TL-4a-1）：world → '(世界·哨兵)'（无集合可查·哨兵归属的诚实标注）
  if (normalizeOwnerType(ownerType) === OWNER_TYPE_WORLD) return '(世界·哨兵)';
  // ★TD-FACTIONREL-TL3（2026-09-18·令 §三-3）：faction → 'factions'（唯一一处兼容·既有两键逐字不变）
  if (normalizeOwnerType(ownerType) === OWNER_TYPE_FACTION) return 'factions';
  // ★TD-20261108-YINGWU-Y2（件① D2·令 §一 D2）：object → 'objects'
  //   （faction 支之后、`return` 之前插入·既有 world/faction/usercharacters/characters 四键逐字不变）
  if (normalizeOwnerType(ownerType) === OWNER_TYPE_OBJECT) return 'objects';
  return isPlayerOwnerType(ownerType) ? 'usercharacters' : 'characters';
}

/** 显示名取法（两模型的字段名不同：`characterName`/`name`——此处是唯一一处兼容） */
function displayNameOf(ownerType, doc) {
  if (!doc) return '';
  if (isPlayerOwnerType(ownerType)) return doc.name || doc.characterName || '';
  return doc.characterName || doc.name || '';
}

/**
 * ★**owner 解析单入口**：`ownerType + ownerId` → 该 owner 的文档与显示名。
 *
 * @param {Object} p
 * @param {String} [p.ownerType] - 缺省 `'character'`（H-1）
 * @param {String} p.ownerId
 * @param {String} [p.gameId=null] - ★TD-20261108-YINGWU-Y2：**仅 object 支使用**（应物按 book 隔离·
 *   `{gameId, objectId}` 联合唯一索引）。非 object 四值**不读**它 ⇒ 行为逐字不变。
 * @param {Boolean} [p.lean=false] - true ⇒ `.lean()` 返回纯对象（GET 端点用）；false ⇒ mongoose 文档（写端点用）
 * @returns {Promise<{ownerType:String, ownerId:String, doc:Object|null, name:String, collection:String}
 *   |{error:String}|null>}
 *   解析不到返回 `null`（**由调用方转 404 + 明确文案**——本模块不抛不 404）；
 *   ★object 缺 gameId 返回 `{error:'object-missing-game'}`（**缺参 ≠ 查无**·令 §2.1）
 */
async function resolveOwner({ ownerType, ownerId, gameId = null, lean = false } = {}) {
  const type = normalizeOwnerType(ownerType);
  const id = ownerId === undefined || ownerId === null ? '' : String(ownerId).trim();
  if (!id) return null;
  // ★TD-FACTIONREL-TL4（令 §三 TL-4a-1 + §九 增-①·阻断级）：world **合成 owner·不查库**——
  //   ownerId='world' 是哨兵（无模型文档可查）；短路在 modelForOwnerType 之前。
  //   ★`doc` 必须是非 null 轻量对象：下游三处裸解引 `owner.doc`
  //     （routes/qianlong.js GET `character.relationshipTags` / regenerate `owner.doc.gameId` /
  //      GET /relationships `character.relationshipTags`）⇒ doc=null 即 TypeError 500。
  //   ★`id !== 'world'` ⇒ **null**（调用方转 404——防任意 id 静默映射天下·判例㉒ 归因诚实）。
  if (type === OWNER_TYPE_WORLD) {
    if (id !== 'world') return null;
    return {
      ownerType: OWNER_TYPE_WORLD,
      ownerId: 'world',
      doc: { _id: 'world', name: '天下' },
      name: '天下',
      collection: '(世界·哨兵)'
    };
  }
  // ★★TD-20261108-YINGWU-Y2（件②·A 案·令 §2.1）：object 按 **objectId**（业务键）解析·**非 `_id`**。
  //   · 缺 gameId ⇒ `{error:'object-missing-game'}`（**不落 404**：缺参 ≠ 查无·由调用方转 400 缺书号）；
  //   · 查无本 book 的该 objectId ⇒ **null**（调用方转 404「应物不存在」）；
  //   · 命中 ⇒ 形状与既有四值一致，且 `ownerId` **统一回 `objectId`**（不把 `_id` 混进归属键）。
  //   · ★不做双键容错（C 案不做）：`_id` 形态输入 ⇒ 干净 null，不回退 findById。
  if (type === OWNER_TYPE_OBJECT) {
    const gid = gameId === undefined || gameId === null ? '' : String(gameId).trim();
    if (!gid) return { error: 'object-missing-game' };
    const ObjectModel = modelForOwnerType(OWNER_TYPE_OBJECT);
    const q = ObjectModel.findOne({ gameId: gid, objectId: id });
    const doc = lean && typeof q.lean === 'function' ? await q.lean() : await q;
    if (!doc) return null;
    return {
      ownerType: OWNER_TYPE_OBJECT,
      ownerId: String(doc.objectId),
      doc,
      name: displayNameOf(OWNER_TYPE_OBJECT, doc),
      collection: collectionNameForOwnerType(OWNER_TYPE_OBJECT)
    };
  }
  const Model = modelForOwnerType(type);
  if (!Model || typeof Model.findById !== 'function') return null;
  const q = Model.findById(id);
  const doc = lean && typeof q.lean === 'function' ? await q.lean() : await q;
  if (!doc) return null;
  return {
    ownerType: type,
    ownerId: String(doc._id || id),
    doc,
    name: displayNameOf(type, doc),
    collection: collectionNameForOwnerType(type)
  };
}

/**
 * ★**存档级玩家归属解析**（D2 定音「③ 存档级推算·不加 `UserCharacter.gameId` 字段」）。
 *
 * 权威指针 = `UserSave.data.userCharacter.characterId`（`UserCharacterDataSchema`·models/userSave.js 原 :164-176·今 :165-177 已显式声明该路径；
 * 真库 10/10 存档全指向同一个 UC）。**不**在 `UserCharacter` 上新增 `gameId`。
 *
 * @param {Object} p - `{ saveId }`
 * @returns {Promise<{ownerType:String, ownerId:String, saveId:String}|null>}
 */
async function resolvePlayerOwnerForSave({ saveId } = {}) {
  const id = saveId === undefined || saveId === null ? '' : String(saveId).trim();
  if (!id) return null;
  try {
    const models = require('../models');
    const save = await models.UserSave.findById(id).select('data.userCharacter.characterId').lean();
    const ownerId = save?.data?.userCharacter?.characterId;
    if (!ownerId) return null;
    return { ownerType: OWNER_TYPE_PLAYER_CHARACTER, ownerId: String(ownerId), saveId: id };
  } catch (e) {
    Logger.warn('[OwnerResolver] 存档级玩家归属解析失败（降级无玩家珠层）:', e.message);
    return null;
  }
}

module.exports = {
  OWNER_TYPE_CHARACTER,
  OWNER_TYPE_PLAYER_CHARACTER,
  OWNER_TYPE_FACTION,
  OWNER_TYPE_WORLD,
  OWNER_TYPE_OBJECT,
  OWNER_TYPES,
  DEFAULT_OWNER_TYPE,
  normalizeOwnerType,
  isKnownOwnerType,
  isPlayerOwnerType,
  modelForOwnerType,
  collectionNameForOwnerType,
  displayNameOf,
  resolveOwner,
  resolvePlayerOwnerForSave
};
