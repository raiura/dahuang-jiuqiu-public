/**
 * playerRelationService — 玩家角色关系网（PC-3 · TD-PLAYERCHAR-PC3）单入口
 *
 * 职责：把 `UserCharacter.relationshipTags`（与 `Character.relationshipTags` **同构**·精炼版形状）
 *   变成「可被消费的东西」——用名非ID 的关系行 + 生产/消费两侧实测针。
 *
 * 为什么需要本模块（判例：写了≠被消费·QMZ-001）：
 *   关系标签存的是 `targetCharId`（**存储用 id**·铁律），但呈现/AI 感知必须用**名**——
 *   未解析就渲染 = prompt 里出现裸 ObjectId（SharedContextBuilder `F4`（couplings.with 裸 ObjectId 泄露·原 :263·今 :339）同族先例：
 *   「couplings.with 是 entityId，直接渲染会泄露原始 ID 进玩家可见叙事」）。
 *   故解析必须收敛到**一处**（单入口纪律·照 relationNetService R6）：其余调用方只传 tags。
 *
 * 纪律：
 *   - **用名非ID**：解析不出名 → 该条**不呈现**（宁缺勿滥·**不按名猜测**·不回退裸 id）。
 *   - **失败静默**（埋点/解析都不是业务）：解析失败 → 空 Map / 空行数组，绝不抛穿调用方。
 *   - **条件针·无态不记**：无关系标签 = 无态 → 不打针（零噪音）。
 *
 * @module services/playerRelationService
 */

'use strict';

const Logger = require('../utils/logger');

/** 关系行前缀（与 CharacterAgent「她的来路」`  · ` 同型·防串计） */
const LINE_PREFIX = '  · ';

/**
 * 关系标签取数（形态无关：真数组 / Mongoose DocumentArray / 可迭代）
 * ——调用方传来的是 Mongoose 文档字段（DocumentArray）或 .lean() 后的真数组，两者都收；
 *   非数组（undefined/null/脏值）→ 空数组（宁缺勿滥·不抛）。
 * @param {*} x
 * @returns {Array}
 */
function toArray(x) {
  if (!x) return [];
  if (Array.isArray(x)) return x;
  if (typeof x[Symbol.iterator] === 'function') {
    try { return Array.from(x); } catch (_) { return []; }
  }
  return [];
}

/**
 * 解析 targetCharId → 角色名（用名非ID·单入口）
 * @param {Array<{targetCharId:string}>} relationshipTags
 * @returns {Promise<Map<string,string>>} targetCharId(String) → 名（解析不出的键不存在）
 */
async function resolveNameMap(relationshipTags) {
  const out = new Map();
  const ids = [...new Set(toArray(relationshipTags)
    .map((t) => String((t && t.targetCharId) || ''))
    .filter(Boolean))];
  if (!ids.length) return out;
  try {
    // ★TD-20261117-ENTITYREF 件A（雷 2026-11-17 15:51 定音）：取名走**唯一入口** `entityRefResolver`
    //   （characters → usercharacters）。改前只查 `Character` ⇒ 对象是**玩家自定义角色**时名字解不出
    //   ⇒ 该行按"用名非 ID"纪律被**丢弃**（关系写进去了却不显示，判例㉑ 的不对称形态）。
    const entityRefResolver = require('./entityRefResolver');
    const refs = await entityRefResolver.resolveMany(ids);
    for (const [id, ref] of refs) {
      if (ref && ref.name) out.set(String(id), ref.name);
    }
  } catch (e) {
    Logger.warn('[PlayerRelation] 关系目标名解析失败（降级·不呈现未解析条目）:', e.message);
  }
  return out;
}

/**
 * 构建玩家关系行（纯函数·用名非ID·未解析条目丢弃）
 * @param {Array} relationshipTags
 * @param {Map<string,string>} nameMap - resolveNameMap 产物
 * @returns {Array<String>} 形如 `  · 师妹→陆苍雪：同门师妹` 的行（可直接 join('\n')）
 */
function buildLines(relationshipTags, nameMap) {
  const tags = toArray(relationshipTags);
  const map = nameMap instanceof Map ? nameMap : new Map();
  const lines = [];
  for (const t of tags) {
    if (!t) continue;
    const targetName = map.get(String(t.targetCharId || ''));
    if (!targetName) continue;                       // 用名非ID：无名不呈现（不裸输出 id）
    const tag = String(t.tag || '').trim();
    const detail = String(t.detail || '').trim();
    lines.push(`${LINE_PREFIX}${tag ? tag + '→' : ''}${targetName}${detail ? '：' + detail : ''}`);
  }
  return lines;
}

/**
 * 针文组装（生产针 `玩家-关系落档`）：`玩家=<名> 关系数=<n> [<tag>→<targetName> ...]`
 * @param {Object} p - { playerName, relationshipTags, nameMap }
 * @returns {String}
 */
function buildArchiveProbeLine({ playerName, relationshipTags, nameMap }) {
  const tags = toArray(relationshipTags);
  const map = nameMap instanceof Map ? nameMap : new Map();
  const pairs = [];
  for (const t of tags) {
    if (!t) continue;
    const targetName = map.get(String(t.targetCharId || ''));
    if (!targetName) continue;
    const tag = String(t.tag || '').trim();
    pairs.push(`${tag ? tag + '→' : ''}${targetName}`);
  }
  return `玩家=${playerName || '未命名'} 关系数=${tags.length}${pairs.length ? ' [' + pairs.join(' ') + ']' : ''}`;
}

/**
 * 生产针（建档/编辑写口·条件针·静默）：`玩家=<名> 关系数=<n> [<tag>→<targetName> ...]`
 * @param {Object} p - { playerName, relationshipTags, source }
 */
async function probeArchive({ playerName, relationshipTags }) {
  try {
    const tags = toArray(relationshipTags);
    if (!tags.length) return;                        // 条件针·无态不记
    const nameMap = await resolveNameMap(tags);
    const { probe } = require('../utils/probeLogger');
    probe('玩家-关系落档', buildArchiveProbeLine({ playerName, relationshipTags: tags, nameMap }));
  } catch (_) { /* 埋点静默 */ }
}

/**
 * 消费针（消费链命中处·条件针·静默）：`玩家=<名> 关系数=<n> 源=<链名>`
 * @param {Object} p - { playerName, relationshipTags, source }
 */
function probeConsume({ playerName, relationshipTags, source }) {
  try {
    const tags = toArray(relationshipTags);
    if (!tags.length) return;                        // 条件针·无态不记
    const { probe } = require('../utils/probeLogger');
    probe('玩家-关系-读', `玩家=${playerName || '未命名'} 关系数=${tags.length} 源=${source || '未知'}`);
  } catch (_) { /* 埋点静默 */ }
}

module.exports = { toArray, resolveNameMap, buildLines, buildArchiveProbeLine, probeArchive, probeConsume, LINE_PREFIX };
