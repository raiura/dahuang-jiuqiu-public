/**
 * placeFactsService —— 「按需提取」的**消费侧**：提到地名 ⇒ 拼出那一格的事实串
 *
 * ── 它接在哪 ──────────────────────────────────────────────────────────────────
 * 上游 = `placeNameScanner.scanAndResolve`（判据：长名优先 + 包含护栏 + 短名例外口）
 * 下游 = 对话链的 prompt 装配（★**只在玩家提到时才注入** ⇒ 合负责人"按需、不每时每刻挂"口径）
 *
 * ── 拼出的三段（★每段都复用既有读口/渲染件，不新造真相源）─────────────────────
 * ① `【此地】` = 该格 `scenes.hourlyAtmosphere.default`（地利原句）—— 与演员链同口径（TD-20261012-PLACEFACTS 乙-1）
 * ② `【疆域】` = 该格归属（`TerritoryService.getSceneOwnership`·快照优先）—— 只述归属不述消长（三链铁律 §1.3）
 * ③ `【地理】` = 该格包含链（`SceneNameResolver` 逐级解名·根→当前）
 * ④ ★**丙-3（2026-10-15）**：`场景描述：{scenes.description}` = **常驻身份**（"这地方是什么"）——
 *   ★★**两档都给**（`full` 与 `resident` 都给；`none` 整格不给）——★S2 收官（负责人 2026-10-15 定音·甲方案）：
 *   `full` 此前只拿 `【此地】`（现况·约 40 字）而**缺身份句** ⇒ `resident` 反因身份句（74 字）更长 ⇒ **倒挂**；
 *   ★`full` 另给 `【此地】`（此刻氛围=现况）；★`resident` **不给** `【此地】`；★身份行与 `【此地】` **分行**。
 * ★**有意不做**：势力 `dynamics`/`trend`（聚合态·天账本 ⇒ 不进）；世界近事（另属世界面）。
 *
 * ── ★TD-20261013-PLACEGATE：场所信息三闸（逐格前置判据）─────────────────────────
 * ★给素材 = 在给"她**可能没资格说**的话"（会典 74 第七条「知无涯，言有闸」）⇒ 逐格**先判级、再拼段**：
 *   `judgePlaceAccess` ⇒ `none`（不给）/ `resident`（疆域+地理 + **常驻身份 `场景描述：`**·**不给【此地】**）/
 *     `full`（**同样给常驻身份** + `【此地】` + 疆域 + 地理 ⇒ ★**`full` ⊃ `resident`**）。
 * ★★2026-10-14 补（负责人定音·方案 a）：闸① 内**两条通路** = `亲历 ∨ 治下`——
 *   她所属势力的 `territory.nodes` **精确命中**目标格 ⇒ 「辖域即知」⇒ **直接 `resident`**（不给"此地"）。
 * ★闸门与阈值**有意不写死**（注册表 `PLACE_GATES` + 阈值 `PLACE_GATE_THRESHOLDS`：可增闸、可单闸关闭、可调阈值）。
 *
 * ── 红线 ──────────────────────────────────────────────────────────────────────
 * ★**读侧零写**；★**不新增真相源**（三段全部来自现成读口）；★**不越三链铁律**。
 *
 * @module services/placeFactsService
 */

'use strict';

const MAX_PLACES = 3;   // 一次最多注入几个地点（与扫描器 maxHits 同口径）

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ★★TD-20261013-PLACEGATE · 场所信息三闸（会典 74 第七条之适用·甲）
//
//   法理：知识是事件——「她**去过**吗 / 那是**多久**以前 / 那里**离她多远**」，不过则**不给**，
//   越界则**降级**（常驻级 = 疆域+地理 **+ 常驻身份 `场景描述：`**〔丙-3·2026-10-15〕，不给"现况"；
//   ★S2 收官·2026-10-15 定音：**常驻身份两档都给** ⇒ ★亲历级同样有身份句、另给"现况"）。★三道闸**全部只用现有数据**（零新表·零写库）：
//     ① 亲历 ← `chronicle-v2` 她的角色珠（`ownerType='character'`·`saveId` 级·`spacetime.sceneId` 前缀命中）
//     ② 时效 ← 命中珠自带时空坐标 vs 此刻（`sceneContext.gameTime`）
//     ③ 地理 ← `scenes.parentRef` 包含链的**最近公共祖先绝对深度** vs 她当前所在格
//   ★★判级式（**唯一权威**·令 §3.2.1）：
//       none     ⇔ ¬visited
//       resident ⇔ visited ∧ ( recency越界 ∨ distance.depth < DISTANCE_FULL_DEPTH )
//       full     ⇔ visited ∧ ¬recency越界 ∧ distance.depth ≥ DISTANCE_FULL_DEPTH
//   ★为什么"中间带默认降级"：闸③ 只定义了「同格⇒亲历 / 跨丘⇒常驻」，**未定义中间带**（depth=3）——
//     而正身用例要求「陆苍雪×星落镇 = resident」（实取 depth 3）⇒ 唯有"中间带默认降级"两处同时成立（宁缺勿滥）。
// ══════════════════════════════════════════════════════════════════════════════════════════════

/**
 * ★★闸门注册表（令 §3.1）：按序求值，任一闸可"降级 / 否决"。
 * ★**新增闸 = 在此追加一条**，不改主流程签名（`judgePlaceAccess` 入参形状不变）；
 *   ★每条只许写"判据 + 数据来源 + 降级动作"，不得改主流程。
 * level 语义：`deny` = 不过 ⇒ **无**（不给）；`demote` = 越界 ⇒ 降常驻级（resident）。
 * enabled 语义：`false` = **放松开关**（该闸跳过求值）——★唯 `visited` 例外（见 `judgePlaceAccess` 内注）。
 */
const PLACE_GATES = [
  { id: 'visited',  level: 'deny',   enabled: true },
  { id: 'recency',  level: 'demote', enabled: true },
  { id: 'distance', level: 'demote', enabled: true },
  // ★留白：新增闸在此追加（如 toldBy / famBy / factionSeat）——★本行注释位由单测源码钉钉住，勿删。
];

/** ★★通路开关（2026-10-14 负责人定音）：闸①「亲历」之外的**第二条通路**「治下（辖域即知）」。
 *  ★为什么是"通路"而不是"新闸"：会典 74 三条通路里，「被告知」可制度化为「管辖关系」——属地制度
 *    本身就是一种**制度化的告知**；⇒ 扩通路不动法理，新增闸才要（令 §3.1）。
 *  ★命中"仅治下" ⇒ 直接 `resident`（常驻级：疆域+地理 **+ 常驻身份 `场景描述：`**〔丙-3·2026-10-15〕
 *  ·★**两档都给常驻身份**）——★**不给她没亲历过的"现况"**（不违第七条）。
 *  ★可关（放松/回退开关）；★"治下"边界 = **`territory.nodes` 精确命中目标格**（方案 a·最保守）。
 *  ★★接口留白（更深一层·未施工）：将来可细化为
 *     ① 祖先链命中（辖境任意格）
 *     ② 按**职务**细粒度（factionTitle/rank ⇒ 只给她分管的那一类）
 *     ③ 按**距离/传播**再分档（治下但远 ⇒ 只给更粗的层级）
 *     —— 三者都应在**同一通路函数**内扩展（`_knowsByOffice`），不要在闸外另起链路。
 */
const OFFICE_JURISDICTION = { enabled: true, scope: 'exact-node' };   // ★scope: 'exact-node'（方案 a）| 未来 'ancestor'（方案 b）

/**
 * ★阈值参数（令 §3.2）：**不写死在判据里**，一律从本表取 ⇒ 可整表覆盖（`judgePlaceAccess({ thresholds })`）。
 * ★`DISTANCE_DENY_DEPTH` **不参与裁级**（仅登记进 evidence / 探针，供对账"跨丘"读数）。
 */
const PLACE_GATE_THRESHOLDS = { RECENCY_SAME_DAY: 0, RECENCY_GENERAL: 30, DISTANCE_FULL_DEPTH: 4, DISTANCE_DENY_DEPTH: 2 };

/** 正则转义（目标格 sceneId 进 `RegExp` 前必过；`/` 等字面量不得被当元字符） */
function _escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 闸是否启用（★注册表里没有的 id 视为"启用" ⇒ 单闸数组（如只传 distance）也能工作） */
function _gateOn(gates, id) {
  const g = (Array.isArray(gates) ? gates : []).find((x) => x && x.id === id);
  return !g || g.enabled !== false;
}

/**
 * ★包含链：自身 → 根（`parentRef` 逐级上溯）。
 * ★**复用**本文件 ③ 段（`buildPlaceFacts` 地理行）的同一走法 —— `SaveReadResolver.getScene` 逐级 + `guard<9`；
 *   ★**不新造第二套**（令 §3.3 修8）。★不 `require` `sceneDialogueContextBuilder.deriveGeoLine`（该件明令勿进 exports）。
 * @param {String} gameId
 * @param {String} sceneId
 * @returns {Promise<Array<String>>} 场景 id 数组（[自身, …, 根]）；读失败 ⇒ 截断于该级
 */
async function _chainOf(gameId, sceneId) {
  const SaveReadResolver = require('./saveReadResolver');
  const chain = [];
  let cur = sceneId;
  let guard = 0;
  while (cur && guard++ < 9) {
    chain.push(String(cur));
    let doc = null;
    try { doc = await SaveReadResolver.getScene(gameId, cur); } catch (_) { doc = null; }
    const parent = (doc && doc.parentRef) ? String(doc.parentRef) : '';
    if (!parent) break;
    cur = parent;
  }
  return chain;
}

/**
 * ★最近公共祖先**绝对深度**（根 = 1：`dahuang`=1 · `…/jiuqiu`=2 · `…/qingqiu`=3 · `…/luoxing`=4 · `…/fangshi`=4）。
 * ★取法：两链都按"[自身…根]"排 ⇒ 从**末尾（根侧）**同步比对，最后一个相等的节点 = 最近公共祖先；
 *   其绝对深度 = `chainFrom.length - iFrom`（★`chainFrom` 是**目标格**的链，令 §3.2.1 逐字）。
 * ★为什么用 `chainFrom` 而不是"两者取深"：实取 `星落镇.parentRef='…/qingqiu'`（**被移动过**·修9）⇒
 *   目标链长度可能短于路径深度；深度必须相对**同一条链**读，否则两法读数会分叉。
 * @returns {Number} 深度（0 = 无公共祖先 ⇒ 视作"跨丘/无关"⇒ 保守降级）
 */
function _lcaDepth(chainFrom, chainOther) {
  if (!Array.isArray(chainFrom) || !Array.isArray(chainOther)) return 0;
  let i = chainFrom.length - 1;
  let j = chainOther.length - 1;
  let depth = 0;
  while (i >= 0 && j >= 0 && chainFrom[i] === chainOther[j]) {
    depth = chainFrom.length - i;   // ★绝对深度（根侧末位 = 1）
    i -= 1; j -= 1;
  }
  return depth;
}

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ★★S1 修正（反核相 2026-10-13）：判格基准**只准取档内权威值**（`judgePlaceAccess` 的"角色格"）
//
//   病（**影子权威**）：本判据原先的 `currentSceneId` 由调用方从**全局 `Character` 文档**的
//   `runtimeState.currentLocation` 取（`CharacterAgent.js:620`）；而 `characterPositionAuthority.js:24-28`
//   逐字声明「**唯一**的位置权威函数都在本文件：写·读·在场合并·取珠起点 ⇒ 显示层/移动珠起点/封珠去向
//   三处**不许再各算一次**」——★取全局文档值正是它点名的违例。
//   实取证据（旧档银蕊）：文档值 `…/fangshi/yizhan` vs 档内权威值 `…/fangshi/yeweixuan`（**不一致**）。
//   ⇒ 修正：**先读档**（`UserSave.data.worldState.runtimeState.characterStates`·只取该子树·读一次），
//     经 `characterPositionAuthority.resolveRuntimeLocation({ saveData, characterId, gameTime })` 解析。
//     ★**不自己重算位移**（判例㉑ 单入口）·★**不改该模块既有函数语义**（只调用）。
//   ⇒ 回落链（逐级·可观测）：`权威值` →（null）`currentSceneId` 参数（调用方传的全局文档值）→（仍空）`excludeSceneId`；
//     落点记进 `evidence.positionBasis`（`'authority' | 'doc' | 'player'`），探针同打（修10）。
// ══════════════════════════════════════════════════════════════════════════════════════════════

/**
 * ★S1 缓存：**为省一次只读·TTL 只保一轮对话**（键 = `saveId`）。
 *   · 为什么需要：一次 `buildOnDemandPlaceFacts` 会对最多 3 个命中格各判一次 ⇒ 不缓存就是 3 次读档。
 *   · 为什么 TTL 这么短：权威值随"位移写入"变（同行/决断位移）——★长缓存会把**旧位移**当权威 ⇒ 又一重影子权威。
 *   · 只缓存**成功读到的数据**：读失败/抛错**不进缓存**（下次仍重试·不许把"读不到"锁死）。
 *   · 键含 `saveId` ⇒ 跨档不串（存档隔离铁律）。
 */
const POSITION_READ_TTL_MS = 5000;
const _positionReadCache = new Map();   // saveId → { at:Number, data:Object|null }

/**
 * ★通路②（治下）的**势力辖域读缓存**（键 = `factionId`·**为省只读**）。
 *   · TTL 与 `POSITION_READ_TTL_MS` **同量级**（5s·只保一轮对话）：一次 `buildOnDemandPlaceFacts`
 *     可能对最多 3 个命中格各求一次"治下" ⇒ 同一角色的势力**同轮只读一次**。
 *   · 势力辖域是**低频写**（易帜/挂载才变） ⇒ 短 TTL 足够；★不为它新增长缓存（免"旧辖域"影子权威）。
 *   · 只缓存**成功读到的**数据；读炸不进缓存（下次仍重试）。
 *   · 键**不含 saveId**：`Faction` 是 game 级真相源（角色→factionId 的映射才是档内值，那部分不缓存）。
 */
const _factionReadCache = new Map();    // factionId → { at:Number, data:Object|null }

/** 清基准读缓存（★测试用·避免用例间互相影响；与 `placeNameScanner._clearCache` 同纪律）
 *  ★2026-10-14：同时清**通路②（治下）**的势力辖域读缓存（同一纪律：跨用例不许串）。 */
function _clearPlacePositionCache() { _positionReadCache.clear(); _factionReadCache.clear(); }

/**
 * ★读档内权威子树（**只读一次·`select` 只取该子树**·与 `autoIndex` 无关）。
 *   ★能力探测（同 `characterPositionAuthority.updatePositions` 的 P1-2 纪律）：有 `.select` 就用、有 `.lean` 就用。
 * @returns {Promise<Object|null>} `doc.data`（供 `resolveRuntimeLocation({ saveData })`）；取不到 ⇒ null
 */
async function _readAuthoritySaveData(saveId) {
  const key = String(saveId);
  const hit = _positionReadCache.get(key);
  if (hit && (Date.now() - hit.at) < POSITION_READ_TTL_MS) return hit.data;
  const models = require('../models');
  const q = models.UserSave.findById(saveId);
  const q2 = (q && typeof q.select === 'function') ? q.select('data.worldState.runtimeState.characterStates') : q;
  const doc = (q2 && typeof q2.lean === 'function') ? await q2.lean() : await q2;
  const data = (doc && doc.data) ? doc.data : null;
  _positionReadCache.set(key, { at: Date.now(), data });
  return data;
}

/**
 * ★读势力辖域（**只取 name + territory.nodes**·带 `factionId` 级短 TTL 缓存·**为省只读**）。
 *   ★能力探测同 `_readAuthoritySaveData`（有 `.select` 就用、有 `.lean` 就用）——测试桩缺法也能跑。
 * @returns {Promise<Object|null>} 势力文档（lean）；读不到 ⇒ null
 */
async function _readFactionTerritory(factionId) {
  const key = String(factionId);
  const hit = _factionReadCache.get(key);
  if (hit && (Date.now() - hit.at) < POSITION_READ_TTL_MS) return hit.data;
  const models = require('../models');
  const q = models.Faction.findById(factionId);
  const q2 = (q && typeof q.select === 'function') ? q.select('name territory.nodes') : q;
  const doc = (q2 && typeof q2.lean === 'function') ? await q2.lean() : await q2;
  const data = doc || null;
  _factionReadCache.set(key, { at: Date.now(), data });   // ★只缓存成功读到的（null 也缓存 = "确无此势力"·读炸不进）
  return data;
}

/**
 * ★★通路②「治下（辖域即知）」（2026-10-14 负责人定音·方案 a）：
 *   「她所属势力的 `territory.nodes` **精确命中**目标格」⇒ 她**知道该格归谁/在哪**（治理事实）。
 *
 * ★只回答"是否治下"，**不判级**（判级留在闸① 内：命中 ⇒ `resident`·见 `judgePlaceAccess`）——
 *   ★这是留给"更深一层"的接口位（职务细化/祖先链/距离分档 都加在本函数内·不要在闸外另起链路）。
 * ★**不取祖先链**（方案 a）：`nodes` 里必须是**目标格本格**（`exact-node`）——
 *   最保守·可证（"她辖境内任意格"= 方案 b 留作后续深思）。
 *
 * @param {Object} p - { gameId, saveId, characterId, targetSceneId }（`gameId`/`saveId` 暂只登记用：势力是 game 级真相源）
 * @returns {Promise<{ok:Boolean, factionId:String|null, factionName:String|null, matchedNode:String|null, reason:String}>}
 *   reason：`exact-node`（命中）/`no-faction`（她无势力·散修）/`no-exact-node`（有势力但不辖此格）/
 *           `scope-unsupported:*`/`read-error:*`/`bad-args` —— ★全路径可证（"不许不可证"）。
 */
async function _knowsByOffice({ gameId, saveId, characterId, targetSceneId } = {}) {
  const out = { ok: false, factionId: null, factionName: null, matchedNode: null, reason: null };
  if (!characterId || !targetSceneId) { out.reason = 'bad-args'; return out; }
  if (OFFICE_JURISDICTION.scope !== 'exact-node') { out.reason = `scope-unsupported:${OFFICE_JURISDICTION.scope}`; return out; }
  try {
    const models = require('../models');
    const cq = models.Character.findById(characterId);
    const cq2 = (cq && typeof cq.select === 'function') ? cq.select('factionId factionTitle') : cq;
    const cdoc = (cq2 && typeof cq2.lean === 'function') ? await cq2.lean() : await cq2;
    const factionId = (cdoc && cdoc.factionId) ? String(cdoc.factionId) : '';
    if (!factionId) { out.reason = 'no-faction'; return out; }   // ★散修（无中心势力）⇒ 无"治下"可谈
    out.factionId = factionId;
    const faction = await _readFactionTerritory(factionId);
    out.factionName = (faction && faction.name) ? String(faction.name) : null;
    const nodes = (faction && faction.territory && Array.isArray(faction.territory.nodes)) ? faction.territory.nodes : [];
    // ★精确命中（方案 a）：**不用前缀、不用祖先链** —— 目标格必须**逐字**出现在 nodes 里
    const hit = nodes.find((n) => n && n.sceneId != null && String(n.sceneId) === String(targetSceneId));
    if (!hit) { out.reason = 'no-exact-node'; return out; }
    out.ok = true;
    out.matchedNode = String(hit.sceneId);
    out.reason = 'exact-node';
    return out;
  } catch (err) {
    // ★读炸 ⇒ 按"非治下"处理（宁缺勿滥：拿不到证据 ≠ 有证据）·★留痕不静默
    out.reason = `read-error:${(err && err.name) || 'Error'}`;
    return out;
  }
}

/**
 * ★★场所信息三闸判据（令 §3.2.1 判级式 = 唯一权威）。
 *
 * @param {Object} p
 * @param {String} p.gameId
 * @param {String} p.saveId - ★存档隔离铁律：缺 ⇒ 判"无"（不许跨档计数）；★S1 起 = 权威位置读口
 * @param {String} p.characterId - 「她」= 她的珠串（`ownerType='character'`·`ownerId`）；★S1 起同用于权威位置解析
 * @param {String} p.targetSceneId - 目标格（玩家提到的那一格）
 * @param {String} [p.currentSceneId] - ★**回落项**（S1 后）：调用方传的**全局文档值**（`runtimeState.currentLocation`）；
 *   ★基准**优先取档内权威值**（见上），仅当权威为 null 时才用它（`evidence.positionBasis='doc'`）
 * @param {String} [p.excludeSceneId] - 玩家/当前场景格（★防同段重复用；★**不参与裁级** —— 仅登记 `evidence.lcaDepthExclude` 供对账；
 *   ★只在她自己的格（权威/doc）**全缺失**时作基准兜底 · ★P4 修正：撤原"取更远者"）
 * @param {Object} [p.nowSpacetime] - 此刻（`sceneContext.gameTime`）；★`year` 缺 ⇒ 闸②不判（修5）；
 *   ★同用于权威位置解析的 `gameTime`（到达门 `effectiveChen` 按辰比）
 * @param {Array}  [p.gates=PLACE_GATES] - 闸门注册表（可传改过的副本 ⇒ 单闸关闭）
 * @param {Object} [p.thresholds=PLACE_GATE_THRESHOLDS] - 阈值覆盖（加性：未给键回落默认）
 * ★★通路②（治下·2026-10-14）：闸① 内 `亲历 ∨ 治下`——治下命中（`territory.nodes` 精确命中目标格）
 *   ⇒ **直接 `resident`**（常驻级：疆域+地理 **+ 常驻身份 `场景描述：`**〔丙-3〕·★**两档都给常驻身份**·**不给【此地】**）+ `evidence.knowsVia='office'`；★不查闸②③。
 * @returns {Promise<{level:'full'|'resident'|'none', reason:String, evidence:Object}>}
 */
async function judgePlaceAccess({
  gameId, saveId, characterId, targetSceneId,
  currentSceneId = null, excludeSceneId = null, nowSpacetime = null,
  gates = PLACE_GATES, thresholds = PLACE_GATE_THRESHOLDS
} = {}) {
  const th = Object.assign({}, PLACE_GATE_THRESHOLDS, thresholds || {});
  const registry = Array.isArray(gates) ? gates : PLACE_GATES;
  const evidence = {
    characterId: characterId ? String(characterId) : '',
    targetSceneId: targetSceneId ? String(targetSceneId) : null,
    currentSceneId: currentSceneId ? String(currentSceneId) : null,   // ★她自己的格（调用方传的**全局文档值**·回落项）
    excludeSceneId: excludeSceneId ? String(excludeSceneId) : null,   // ★玩家格（对照·探针对账用）
    authoritySceneId: null,      // ★S1：档内权威值（`characterPositionAuthority.resolveRuntimeLocation`）
    positionBasis: null,         // ★S1：基准来源 'authority'|'doc'|'player'（全空 ⇒ null·无基准）
    authorityError: null,        // ★S1：读档/解析降级原因（不静默·对账用）
    visitedCount: null,          // 闸①：库内直匹配计数（0 ⇒ 无）
    // ★★通路②（治下·2026-10-14）：闸① 的**第二条通路**留痕（"不许不可证"——未走/未命中也要看得出为什么）
    officeKnows: null,           // 通路②：是否"治下命中"（null = 未求值）
    officeFactionId: null,       // 通路②：她的势力 id（`no-faction` 时 null）
    officeFactionName: null,     // 通路②：势力名（探针/evidence 用）
    officeMatchedNode: null,     // 通路②：命中的那个 node（精确命中 ⇒ === targetSceneId）
    officeReason: null,          // 通路②：见 `_knowsByOffice`（`exact-node`/`no-faction`/`no-exact-node`/…）
    knowsVia: null,              // ★通路留痕：'visited'（亲历）| 'office'（治下）| null（未过闸①）
    latestSpacetime: null,       // 闸②：命中的**最新**那颗珠的时空坐标
    dayDiff: null,               // 闸②：游戏内天差（null = 本闸未判：无 year）
    recencyThreshold: null,      // 闸②：本次实际使用的阈值（同格/同镇内 ⇒ SAME_DAY，否则 GENERAL）
    lcaDepth: null,              // 闸③：最近公共祖先绝对深度（★裁级唯一基准 = 她自己的格 · P4 修正）
    lcaDepthCurrent: null,       // 闸③：以**有效基准格**（S1：权威优先·见 positionBasis）为基准的深度 ⇒ ★裁级采用它
    lcaDepthExclude: null,       // 闸③：以"玩家格"为基准的深度（★**仅对账登记·不参与裁级**）
    basisSceneId: null,          // 闸③：实际采用的基准格 = **她自己的格**（权威优先；★玩家格不参与）
    distanceFullDepth: th.DISTANCE_FULL_DEPTH,
    distanceDenyDepth: th.DISTANCE_DENY_DEPTH,   // ★登记/探针用·**不参与裁级**（令 §3.2）
    gates: registry.map((g) => ({ id: g && g.id, enabled: !(g && g.enabled === false), fired: false }))
  };
  const markFired = (id) => { const row = evidence.gates.find((x) => x.id === id); if (row) row.fired = true; };

  // ★★「visited 不允许被关成放松」的取法 = **忽略该闸的 `enabled:false`（按原意仍执行）**（二选一·写明理由）：
  //   闸① 是注册表里**唯一的 `deny`（否决）闸**——关掉它 ⇒ "未亲历也给她别处素材" ⇒ **直接违会典 74 第七条**
  //   （逐字：「未经玩家亲历或被告知的内容不得直接道出」）。而 §3.1「闸可单独 `enabled:false`（放松的开关）」
  //   这条语义**只能在降级类（`demote`）闸上成立**（放松 = 少降一级）；落在否决类上就是"放松 = 把不给改成给" ⇒ 越权。
  //   ⇒ visited **恒执行**；★但它的 `enabled` 值**照实登记**进 `evidence.gates`（"关了但看得出"·同修10 留痕纪律）。
  if (!gameId || !saveId || !characterId || !targetSceneId) {
    return { level: 'none', reason: 'bad-args(缺 gameId/saveId/characterId/targetSceneId)', evidence };
  }

  const { ChronicleV2 } = require('../models');
  const { toGameDayAxis } = require('../config/time-hierarchy');   // ★天差**唯一来源**（修4：禁止自算 year*360+month*30+day）

  // ── 闸① 亲历：**库内直匹配计数**（修1：★不做"扫 N 颗再截断"；★零命中 ⇒ 立刻 return，不查闸②③）──
  //    ★归属格一律写 `spacetime.sceneId` **全前缀**（修2：顶层 `sceneId` 是"事件发生地"，另一语义）
  //    ★前缀命中 ⇒ "去过茶肆也算去过星落镇"（令 §七-4 已登记待定音）
  let visitedCount = 0;
  try {
    visitedCount = await ChronicleV2.countDocuments({
      saveId,
      ownerType: 'character',
      ownerId: String(characterId),
      'spacetime.sceneId': new RegExp('^' + _escapeRegExp(targetSceneId) + '(/|$)')
    });
  } catch (_) {
    visitedCount = 0;   // ★读炸 ⇒ 按"无亲历"处理（宁缺勿滥：拿不到证据 ≠ 有证据）
  }
  evidence.visitedCount = Number(visitedCount) || 0;
  // ★★闸① 的**两条通路**（2026-10-14 负责人定音·方案 a）：
  //   ① `亲历`（原逻辑**一行不动**：她的角色珠前缀命中）—— 有则照旧走闸②③ 判 full/resident；
  //   ② `治下`（新增**通路**·非新闸）：亲历为 0 时试 `_knowsByOffice`——
  //      她所属势力的 `territory.nodes` **精确命中**目标格 ⇒ 她知道该格"归谁/在哪"（治理事实）。
  //   ★命中仅治下 ⇒ **直接 `resident`**（只给疆域+地理 **+ 常驻身份 `场景描述：`**〔丙-3·2026-10-15〕·★两档都给常驻身份·**不给【此地】= 她没亲历过的"现况"**），
  //     且**不查闸②③**：治下者**无"亲历时刻"可判**（闸② 取的是"她最近一次亲历珠"的时空，
  //     亲历为 0 ⇒ 无珠可取，闸② 恒 `dayDiff=null` 不判）；闸③ 的"离她多远"对**治理事实**不构成降级理由
  //     （治理认知不由距离决定）⇒ 不查即免"空判/误降"。★`positionBasis` 保持 null（不涉及位置基准）。
  //   ★可关：`OFFICE_JURISDICTION.enabled=false` ⇒ 回到原行为（`visited=0 ⇒ none`·放松/回退开关）。
  if (!evidence.visitedCount) {
    if (OFFICE_JURISDICTION.enabled) {
      const off = await _knowsByOffice({ gameId, saveId, characterId, targetSceneId });
      evidence.officeKnows = !!off.ok;
      evidence.officeFactionId = off.factionId || null;
      evidence.officeFactionName = off.factionName || null;
      evidence.officeMatchedNode = off.matchedNode || null;
      evidence.officeReason = off.reason || null;
      if (off.ok) {
        evidence.positionBasis = null;            // ★不涉及位置基准（也不读档）
        evidence.knowsVia = 'office';             // ★通路留痕：'visited' | 'office'
        return { level: 'resident', reason: `knowsByOffice(${off.factionName}·辖域)`, evidence };
      }
    }
    markFired('visited');
    return { level: 'none', reason: 'visited=0 & noOffice', evidence };
  }
  evidence.knowsVia = 'visited';                   // ★亲历通路

  // ── ★S1 基准解析：**档内权威值优先**（唯一权威读口）⇒ 回落 `currentSceneId`（doc）⇒ 回落 `excludeSceneId`（player）──
  //   ★只读一次（子树 select + 模块内短 TTL 缓存）；★读/解析失败**留痕且不阻断**（判据仍按回落链走）。
  let baseSceneId = currentSceneId ? String(currentSceneId) : null;
  let positionBasis = baseSceneId ? 'doc' : null;
  try {
    const PositionAuthority = require('./characterPositionAuthority');
    const saveData = await _readAuthoritySaveData(saveId);
    const authoritative = PositionAuthority.resolveRuntimeLocation({ saveData, characterId, gameTime: nowSpacetime });
    if (authoritative) {
      evidence.authoritySceneId = String(authoritative);
      baseSceneId = String(authoritative);
      positionBasis = 'authority';
    }
  } catch (err) {
    // ★降级**留痕**（判据可用性不依赖它·但绝不静默）：测试桩缺 `UserSave` 或读库异常都走这里 ⇒ 回落 doc
    evidence.authorityError = `${(err && err.name) || 'Error'}: ${(err && err.message) || ''}`;
    try { require('../utils/logger').debug(`[placeFacts] 权威位置读失败（回落 doc）：${evidence.authorityError}`); } catch (_) { /* 日志静默 */ }
  }
  if (!baseSceneId && excludeSceneId) { baseSceneId = String(excludeSceneId); positionBasis = 'player'; }
  evidence.positionBasis = positionBasis;

  // ── 闸③ 地理（先算：闸② 的阈值选择要看"同格/同镇内否"）──
  //   ★★P4 对账修正（2026-10-13）：基准**只取"她自己的格"**（= 上方 `baseSceneId`·权威优先 → doc → player 兜底）。
  //   ★意图（逐字）：**闸③问的是「她」离目标多远（会典 74·她当前所在格），不是「这场对话离目标多远」；
  //     玩家的位置不参与裁级，仅在她自己的格缺失时作兜底。**
  //   ★原码的"取其远者"（`Math.min(她自己格, 玩家格)`）**是错的**（Lead 自加裁量·会典 74 逐字不含玩家格）——
  //     实取旧档银蕊：目标链(星落镇)长 4 ⇒ 她自己的格(野味轩/驿站·星落镇子格) `depth=4` ⇒ 应 full；
  //     而玩家格(宗主书房) `depth=3` 被 `Math.min` 取走 ⇒ **她明明在星落镇内，却因"玩家在别处"被判 resident**（误降级）。
  //   ★`excludeSceneId`（玩家格）**仍传进本判据**（"除当前格"与探针对账仍需要它）：本闸只**登记**它的读数
  //     （`evidence.lcaDepthExclude`），**不参与** `depth` / 判级 / `basisSceneId`。
  let depth = null;
  if (_gateOn(registry, 'distance')) {
    try {
      const chainTarget = await _chainOf(gameId, targetSceneId);
      const depthOf = async (basisId) => (basisId ? _lcaDepth(chainTarget, await _chainOf(gameId, basisId)) : null);
      evidence.lcaDepthCurrent = await depthOf(baseSceneId);   // ★S1：以**有效基准**（权威优先）算 ⇒ ★**裁级唯一基准**
      evidence.lcaDepthExclude = (excludeSceneId && String(excludeSceneId) !== String(baseSceneId))
        ? await depthOf(excludeSceneId)   // ★仅登记（对账用）·**不参与裁级**
        : evidence.lcaDepthCurrent;
      depth = evidence.lcaDepthCurrent;   // ★★裁级基准 = **她自己的格**（P4 修正：撤"取其远者"）
      evidence.lcaDepth = depth;
      evidence.basisSceneId = baseSceneId;
    } catch (_) { depth = null; }
  }

  // ── 闸② 时效：她**最近一次**亲历离现在多久（修6：取命中最新的那颗珠）──
  let dayDiff = null;
  let recencyViolated = false;
  if (_gateOn(registry, 'recency')) {
    // ★门槛必须显式（修5）：`nowSpacetime?.year == null` ⇒ 本闸**不判**（`dayDiff=null` 留痕）——
    //   ★不可让 `toGameDayAxis(null)=0` 被当成"今日"（`time-hierarchy.js:277` 对无 year 返回轴零点 0）。
    if (nowSpacetime && nowSpacetime.year != null) {
      let latest = null;
      try {
        latest = await ChronicleV2.findOne({
          saveId,
          ownerType: 'character',
          ownerId: String(characterId),
          'spacetime.sceneId': new RegExp('^' + _escapeRegExp(targetSceneId) + '(/|$)')
        })
          .sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1 })   // ★修6
          .select('spacetime')
          .lean();
      } catch (_) { latest = null; }
      const beadSpacetime = (latest && latest.spacetime) ? latest.spacetime : null;
      evidence.latestSpacetime = beadSpacetime;
      if (beadSpacetime && beadSpacetime.year != null) {
        dayDiff = Math.max(0, toGameDayAxis(nowSpacetime) - toGameDayAxis(beadSpacetime));   // ★唯一来源（修4）
      }
      // ★"同格/同镇内"判据 = 闸③ 的最近公共祖先深度 ≥ `DISTANCE_FULL_DEPTH`（同镇/同格 ⇒ 走"同日"口径）
      const sameArea = (depth != null) && (depth >= th.DISTANCE_FULL_DEPTH);
      evidence.recencyThreshold = sameArea ? th.RECENCY_SAME_DAY : th.RECENCY_GENERAL;
      if (dayDiff != null && dayDiff > evidence.recencyThreshold) recencyViolated = true;
    }
  }
  evidence.dayDiff = dayDiff;

  // ── 判级（令 §3.2.1：唯一权威）──
  const distanceViolated = _gateOn(registry, 'distance') && (depth == null || depth < th.DISTANCE_FULL_DEPTH);
  if (recencyViolated) markFired('recency');
  if (distanceViolated) markFired('distance');
  if (recencyViolated || distanceViolated) {
    const why = [];
    if (recencyViolated) why.push(`recency(${dayDiff}>${evidence.recencyThreshold})`);
    if (distanceViolated) why.push(`distance(${depth == null ? '?' : depth}<${th.DISTANCE_FULL_DEPTH})`);
    return { level: 'resident', reason: `demote:${why.join('&')}`, evidence };
  }
  return { level: 'full', reason: 'visited ∧ 时效内 ∧ 地理近', evidence };
}

/**
 * 取某一格的地点事实（★常驻身份行 + 三段）。
 * @param {Object} p - { gameId, sceneId, saveId, level }
 * @param {String} [p.level='full'] - ★判级（加性参数）：★**两档都给常驻身份 `场景描述：{description}`**〔丙-3·S2 收官〕；
 *   `resident` ⇒ 常驻身份 + ② 疆域 + ③ 地理（★**跳过 ① 地利段**）；
 *   `full` ⇒ 常驻身份 + ① 地利 + ② 疆域 + ③ 地理（★**`full` ⊃ `resident`**）。
 * @returns {Promise<{terrainLine:String, descLine:String, territoryLine:String, geoLine:String}|null>}
 */
async function buildPlaceFacts({ gameId, sceneId, saveId = null, level = 'full' }) {
  if (!gameId || !sceneId) return null;
  // ★导出形态实测（2026-10-12）：这三件**都是类直出**（`module.exports = X`），★**不能解构**
  //   （解构会拿到 undefined —— 本批首次落码时的真错，已在实跑前抓获）。
  const SceneNameResolver = require('./sceneNameResolver');
  const TerritoryService = require('./territoryService');
  const SaveReadResolver = require('./saveReadResolver');

  // ① 地利句（该格"现在什么光景"）——★**常驻级不给**：`【此地】`属"现况"，不是常驻事实（令 §四-2）
  //   ★★丙-3 取法（2026-10-15·离昭锁位）：**门从"读"收窄到"渲染"** ——
  //     `getScene` **恒调用一次**（`resident` 与 `full` **同次数**）：因为 ③ 段（地理）本来就会对**同一格**
  //     再 `getScene` 一次（`while` 首轮 `cur === sceneId`）⇒ ① 这一步对 `full` **本来就在**；
  //     ★门只放在"`terrainLine` 赋值"上 ⇒ ★**零新增查询种类**（`saveReadResolver.js:109-116` 直出全字段·**无 `.select()`**）。
  let terrainLine = '';
  let descLine = '';
  try {
    const scene = await SaveReadResolver.getScene(gameId, sceneId);   // ★快照红线：读 Scene 必走 resolver 口
    // ★★常驻身份（丙-3 · 2026-10-15 甲方案）：`description` = "这地方是什么" —— ★**两档都给**
    //   ★S2 收官（负责人 2026-10-15 定音）：`full` 此前只拿【此地】（此刻氛围·约 40 字）而**缺身份句**，
    //     而 `resident` 反因身份句（74 字）更长 ⇒ ★**"越亲历者身份信息越少"的倒挂**。
    //   ★法理：会典 74 亲历级逐字「**全段**」⇒ 应含全部常驻事实；★知识论：亲历 ⇒ 必知其身份。
    //   ★为什么不并入 `【此地】`：`【此地】` = 现况（此刻氛围），并入会破语义、且闸只能整行给/不给。
    //   ★为什么不做进世界书：会典 91 判6 —— 地图场景**逐格·逐档·可变**，世界书是**静态·全局·无闸**。
    const desc = String((scene && scene.description) || '').trim();
    if (desc) descLine = `场景描述：${desc}`;                       // ★形状与丙/导演链同形 ⇒ 三链可对读
    //   ★形状证据（已核）：演员链 `CharacterAgent.js:552/558`（`场景描述：${sceneContext.description}`）·
    //     导演链 `ScriptwriterAgent.js:285`（同串）⇒ ★本行与两条既存链**同串同义**（会典 85：不做第二份实现）
    if (level !== 'resident') {                                        // ★【此地】仍只给亲历级（现况 ≠ 身份）
      const terrain = String((scene && scene.hourlyAtmosphere && scene.hourlyAtmosphere.default) || '').trim();
      if (terrain) terrainLine = `【此地】${terrain}`;                 // ★现况·常驻级不给（令 §四-2·逐字保留）
    }
  } catch (_) { /* 读失败 ⇒ 两行皆零行 */ }

  // ② 归属（该格归谁）——★只述归属·不取 dynamics/trend（三链铁律 §1.3）
  let territoryLine = '';
  try {
    const own = await TerritoryService.getSceneOwnership(gameId, sceneId, saveId);
    if (own && own.factionName) territoryLine = `【疆域】此地为「${own.factionName}」辖境`;
  } catch (_) { /* 读失败 ⇒ 零行 */ }

  // ③ 地理包含链（该格在哪）——沿 parentRef 上溯，根→当前
  let geoLine = '';
  try {
    const names = [];
    let cur = sceneId;
    let guard = 0;
    while (cur && guard++ < 9) {
      const doc = await SaveReadResolver.getScene(gameId, cur);
      const n = await SceneNameResolver.resolve(gameId, cur);
      names.push(n);
      const parent = (doc && doc.parentRef) ? String(doc.parentRef) : '';
      if (!parent) break;
      cur = parent;
    }
    if (names.length) geoLine = `【地理】${names.reverse().join(' · ')}`;
  } catch (_) { /* 读失败 ⇒ 零行 */ }

  if (!terrainLine && !descLine && !territoryLine && !geoLine) return null;
  return { terrainLine, descLine, territoryLine, geoLine };
}

/**
 * ★主入口：从玩家输入里"按需"提取地点事实，拼成可注入 prompt 的一段。
 *
 * ★TD-20261013-PLACEGATE：**逐格先过三闸**（`judgePlaceAccess`）——`none` ⇒ 该格**零段**（`continue`）；
 *   ★**两档都给常驻身份 `场景描述：`**〔丙-3·S2 收官〕：`resident` ⇒ 身份 + 疆域 + 地理（`【此地】`不给）；
 *   `full` ⇒ 身份 + `【此地】` + 疆域 + 地理（★**`full` ⊃ `resident`**）。
 *
 * @param {String} message - 玩家本息输入
 * @param {Object} p - { gameId, saveId?, excludeSceneId?, maxPlaces?, characterId?, currentSceneId?, nowSpacetime?, characterName?, gates?, thresholds? }
 * @returns {Promise<{section:String, places:Array}>} section 为空串 = 没提到任何地名（**不注入**）
 */
async function buildOnDemandPlaceFacts(message, {
  gameId, saveId = null, excludeSceneId = null, maxPlaces = MAX_PLACES,
  characterId = null, currentSceneId = null, nowSpacetime = null, characterName = '',
  gates = PLACE_GATES, thresholds = PLACE_GATE_THRESHOLDS,
  userId = null                  // ★2026-10-18 向量语义兜底（embedding 预设链须 userId·缺省 ⇒ 兜底静默不启）
} = {}) {
  if (!message || !gameId) return { section: '', places: [] };
  const { scanAndResolve } = require('./placeNameScanner');
  let hits = [];
  try {
    hits = await scanAndResolve(message, { gameId, maxHits: maxPlaces + 1 });   // 多取 1 个备排除当前格
  } catch (_) { return { section: '', places: [] }; }
  // ★向量语义兜底（2026-10-18 雷定音「向量作补充·不全换」）：关键词命中空 ⇒ 语义补一枪
  //   （「西极那边」「那片雪原深处」类模糊指代——承重判据=相对 margin·校准见 placeNameScanner 头注）。
  //   ★兜底只在关键词路空时启用·fail-closed（未达阈/未暖/无 key ⇒ 不补不编）；
  //   ★语义命中仍**过同一三闸**（judgePlaceAccess）——判据变了，闸门不变。
  if (!hits.length) {
    try {
      const { scanAndResolveSemantic } = require('./placeNameScanner');
      const sem = await scanAndResolveSemantic(message, { gameId, userId });
      if (sem && sem.scene && sem.scene.refId) {
        hits = [{ name: sem.scene.name, index: 0, sceneId: sem.scene.refId, sceneName: sem.scene.aliasOf || sem.scene.name, belowMinLen: false, ambiguous: false, via: 'semantic' }];
      }
    } catch (_) { /* 兜底失败 ⇒ 不补（fail-closed） */ }
  }
  if (!hits.length) return { section: '', places: [] };

  // ★排除"当前所在格"：那一格的事实**本来就在**演员链的 `placeFactsSection` 里
  //   （【此地】/【疆域】/【地理】三段）⇒ 再注入一次就是**同段重复**。
  const kept = hits.filter((h) => !excludeSceneId || h.sceneId !== excludeSceneId).slice(0, maxPlaces);
  if (!kept.length) return { section: '', places: [] };

  const blocks = [];
  const routeBlocks = [];   // ★P6-B2：道路事实（不被地点三闸拦；只给路程，不给地点描述）
  const places = [];
  for (const h of kept) {
    // ★★TD-20261013-PLACEGATE：**逐格先过三闸**（不是靠下方 `if (!f) continue` 兜底——那是"读不到"，这是"不该给"）。
    //   ★**fail-closed**：三闸的判据必须有"她"（`characterId`）——缺它 ⇒ `judgePlaceAccess` 判 `bad-args` ⇒ `none`（不给）。
    //     理由同"中间带默认降级"：第七条的正身是「**未经亲历不得道出**」；定位不到她的珠串时**证明不了亲历** ⇒ 不给。
    //   ★在役唯一调用方 `CharacterAgent._generateThoughts` **恒传** characterId/currentSceneId/nowSpacetime ⇒ 生产路径恒过闸。
    const verdict = await judgePlaceAccess({
      gameId, saveId, characterId,
      targetSceneId: h.sceneId,
      currentSceneId, excludeSceneId, nowSpacetime,
      gates, thresholds
    });
    const level = verdict.level;
    try {
      const { probe } = require('../utils/probeLogger');
      // ★修10 探针三值齐打：她自己的格 / 玩家格 / 目标 / 闸① / 闸② / 闸③ / 判级
      //   ★S1 追加：`基准=<authority|doc|player>` + `基准格` + `权威格`（便于对账"影子权威"是否已消除）
      //   ★2026-10-14 追加（通路②）：`通路=<visited|office|none>` + `治下=<势力名|->`（"辖域即知"留痕）
      probe('按需-三闸', `角色=${characterName || characterId || '-'} 目标=${h.sceneId} 角色格=${currentSceneId || '-'} 玩家格=${excludeSceneId || '-'} 基准格=${verdict.evidence.basisSceneId || '-'} 基准=${verdict.evidence.positionBasis || '-'} 权威格=${verdict.evidence.authoritySceneId || '-'} 闸①=${verdict.evidence.visitedCount} 闸②=${verdict.evidence.dayDiff == null ? 'null' : verdict.evidence.dayDiff} 闸③=${verdict.evidence.lcaDepth == null ? 'null' : verdict.evidence.lcaDepth} 通路=${verdict.evidence.knowsVia || 'none'} 治下=${verdict.evidence.officeFactionName || '-'} 判级=${level}`);
    } catch (_) { /* 埋点不是业务 */ }
    if (level === 'none') {
      // ★P6-B2（雷 2026-10-28）：道路事实独立于地点三闸——只给 from→to 辰数，不给地点描述/秘密内容。
      try {
        const NpcSpatial = require('./npcSpatialContextService');
        const costLine = await NpcSpatial.buildTargetCostLine({
          gameId, npcSceneId: currentSceneId, targetSceneId: h.sceneId, characterName: characterName || characterId || ''
        });
        if (costLine) routeBlocks.push(`◆ ${h.name}\n${costLine}`);
      } catch (_) { /* 路程失败静默 */ }
      continue;
    }
    const f = await buildPlaceFacts({ gameId, sceneId: h.sceneId, saveId, level });
    if (!f) continue;
    // ★P6-B（2026-10-28）：按需目标格的路程（from=NPC 当前格；0/1/12/360；不注入全图）
    try {
      const NpcSpatial = require('./npcSpatialContextService');
      const costLine = await NpcSpatial.buildTargetCostLine({
        gameId, npcSceneId: currentSceneId, targetSceneId: h.sceneId, characterName: characterName || characterId || ''
      });
      if (costLine) f.costLine = costLine;
    } catch (_) { /* 空间卡失败不影响地点事实 */ }
    // ★★丙-3（2026-10-15）+ S2 收官（负责人 2026-10-15 定音·甲）：`descLine`（常驻身份）**移到 `terrainLine` 之前** ⇒
    //   `full` = `场景描述：` → `【此地】` → `【疆域】` → `【地理】`（"是什么 → 此刻如何 → 归谁 → 在哪"）；
    //   `resident` = `场景描述：` → `【疆域】` → `【地理】`（`terrainLine=''` 被 `.filter(Boolean)` 滤掉 ⇒ **与现状一致**）。
    //   ★零行语义：任一行空串都被 `.filter(Boolean)` 吃掉。
    const lines = [f.descLine, f.terrainLine, f.territoryLine, f.geoLine, f.costLine].filter(Boolean);
    if (!lines.length) continue;
    // ★段头带地名，便于 AI 分辨"这是她提到的地方"而不是"这里"
    blocks.push(`◆ ${h.name}\n${lines.join('\n')}`);
    places.push({ name: h.name, sceneId: h.sceneId, belowMinLen: h.belowMinLen === true, level });   // ★level = 加性键
  }
  const routeSection = routeBlocks.length ? `\n【道路】\n${routeBlocks.join('\n')}` : '';
  if (!blocks.length && !routeBlocks.length) return { section: '', routeSection: '', places: [] };
  return {
    section: blocks.length ? `\n【提到的地点】\n${blocks.join('\n')}` : '',
    routeSection,
    places
  };
}

module.exports = {
  buildPlaceFacts,
  buildOnDemandPlaceFacts,
  judgePlaceAccess,          // ★TD-20261013-PLACEGATE：三闸判据（可单测）
  PLACE_GATES,               // ★闸门注册表（可扩展位）
  PLACE_GATE_THRESHOLDS,     // ★阈值参数（可调）
  OFFICE_JURISDICTION,       // ★★2026-10-14 通路②（治下）开关：{ enabled, scope }（可关/可回退·scope 留白）
  MAX_PLACES,
  _clearPlacePositionCache   // ★S1：基准读缓存清理（测试用·同 `placeNameScanner._clearCache` 纪律）
};
