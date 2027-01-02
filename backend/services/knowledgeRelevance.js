/**
 * knowledgeRelevance —— 四层史书喂法的相关性信号与多臂软打分（纯函数·零 IO·零 Mongoose 依赖）
 *
 * 契约：design/four-tier-history-feed-contract-draft-20270102.md（v3）
 * 铁律：
 *   ① 权限用封闭硬闸（在调用方前置判），相关性用多臂软打分（本模块只产出非负分值，绝不产布尔否决）；
 *   ② 词族/代词表只作加分信号（bonus），不命中 = 少加分，绝不淘汰；
 *   ③ 上下文活跃分替代代词表硬解析：recentTurns 里出现过的人名自动获得衰减权重；
 *   ④ 向量分仅使用调用方注入的 cosineSim（s_vec），纯函数自身不发任何外部请求、不抛错。
 */
'use strict';

const TOPIC_LEXICON = Object.freeze({
  mentorship_down: Object.freeze(['徒弟', '徒儿', '弟子', '门下', '亲传', '传人', '徒孙', '收徒', '拜师', '传承', '衣钵', '授业', '手艺传']),
  mentorship_up: Object.freeze(['师尊', '师父', '师傅', '师承', '恩师']),
  sect_roster: Object.freeze(['同门', '门中', '宗门里', '派里', '还剩谁', '剩下谁', '哪些人', '还有谁', '帮手', '人手', '长老', '执事', '真传', '内门', '外门']),
  faction_history: Object.freeze(['立宗', '开派', '祖师', '创派', '来历', '渊源', '旧史', '兴衰', '衰败', '宗门的历史']),
  world_affairs: Object.freeze(['天下', '大荒', '外界', '外面', '局势', '大势', '传闻', '消息', '出了什么事', '各宗'])
});

const NON_EXHAUSTIVE_NOTE = '\n（注：以上名册与来路均为相关摘录而非全册全集；名字或旧事未在上面出现，不等于不存在、未发生或不在宗门内。）';

const CORE_REL_PATTERN = /师|徒|亲|道侣|父|母|救命|兄|妹/;
const CO_REF_PATTERN = /他|她|那|此/;
const DOWN_REL_PATTERN = /徒|弟子|亲传/;
const UP_REL_PATTERN = /师/;
const DOWN_ROLE_PATTERN = /徒|弟子|真传/;

function safeCosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]), y = Number(b[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    dot += x * y; na += x * x; nb += y * y;
  }
  if (na <= 0 || nb <= 0) return 0;
  const v = dot / (Math.sqrt(na) * Math.sqrt(nb));
  return Number.isFinite(v) ? v : 0;
}

function buildQueryContextText(playerMessage, recentTurns = [], maxChars = 500) {
  const cur = String(playerMessage || '').trim();
  const limit = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Number(maxChars) : 500;
  const turns = Array.isArray(recentTurns) ? recentTurns : [];
  const parts = [];
  if (cur) parts.push(cur);
  // 最近两轮上下文拼在前部，超限时优先保住当句完整
  for (let i = turns.length - 1; i >= 0 && parts.join('\n').length < limit; i--) {
    const t = turns[i];
    const txt = String((t && (t.text || t.message)) || '').trim();
    if (txt) parts.unshift(txt);
  }
  const joined = parts.join('\n');
  if (joined.length <= limit) return joined;
  // 超长时：当句一定完整保留，前文按剩余空间截尾
  const remain = Math.max(0, limit - cur.length - (cur ? 1 : 0));
  const prevJoined = parts.filter(p => p !== cur).join('\n');
  const prevTail = Array.from(prevJoined).slice(-remain).join('');
  return (prevTail ? prevTail + '\n' : '') + cur;
}

/** 词典按 name 长度降序匹配，防短名覆盖同名歧义；同名歧义仅在唯一在场者时收 */
function extractExplicitPersonIds(playerMessage, personDirectory = [], presentCharacterIds = []) {
  const msg = String(playerMessage || '');
  const out = new Set();
  if (!msg) return out;
  const present = new Set((Array.isArray(presentCharacterIds) ? presentCharacterIds : []).map(String));
  const byName = new Map();
  for (const p of (Array.isArray(personDirectory) ? personDirectory : [])) {
    const id = String(p?.id || '').trim();
    const name = String(p?.name || '').trim();
    if (!id || !name) continue;
    if (!byName.has(name)) byName.set(name, new Set());
    byName.get(name).add(id);
  }
  for (const [name, idsSet] of byName.entries()) {
    if (!msg.includes(name)) continue;
    const ids = [...idsSet];
    if (ids.length === 1) { out.add(ids[0]); continue; }
    const presentHits = ids.filter(id => present.has(id));
    if (presentHits.length === 1) out.add(presentHits[0]);
    // 多同名且无法消歧 → 不强猜（只影响加分，不做负向断言）
  }
  return out;
}

function buildActivePersonWeights(recentTurns = [], personDirectory = []) {
  const turns = Array.isArray(recentTurns) ? recentTurns.slice(-5) : [];
  const weights = new Map();
  if (!turns.length || !Array.isArray(personDirectory) || !personDirectory.length) return weights;
  const tierBonus = [4, 2, 1]; // 逆序第 1/2/3 轮
  const raw = new Map();
  // 收集全部有效人名（同名不同 id 时各试一次：文本同名只作用于候选加分，不做排他断言）
  const entries = personDirectory
    .map(p => ({ id: String(p?.id || '').trim(), name: String(p?.name || '').trim() }))
    .filter(p => p.id && p.name.length >= 2); // 单字名误撞概率高，活跃分只收 ≥2 字名
  for (let age = 1; age <= Math.min(3, turns.length); age++) {
    const t = turns[turns.length - age];
    const txt = String((t && (t.text || t.message)) || '');
    if (!txt) continue;
    const seenInTurn = new Set();
    for (const e of entries) {
      if (seenInTurn.has(e.id)) continue;
      if (txt.includes(e.name)) {
        seenInTurn.add(e.id);
        raw.set(e.id, (raw.get(e.id) || 0) + tierBonus[age - 1]);
      }
    }
  }
  for (const [id, v] of raw.entries()) weights.set(id, Math.min(5, v));
  return weights;
}

function buildTopicHints(playerMessage) {
  const msg = String(playerMessage || '');
  const out = new Set();
  if (!msg) return out;
  for (const [k, words] of Object.entries(TOPIC_LEXICON)) {
    if (words.some(w => msg.includes(w))) out.add(k);
  }
  return out;
}

function buildEntityTerms(playerMessage, entityNames = []) {
  const msg = String(playerMessage || '');
  const out = new Set();
  if (!msg || !Array.isArray(entityNames)) return out;
  for (const raw of entityNames) {
    const n = String(raw || '').trim();
    if (n.length >= 2 && msg.includes(n)) out.add(n);
  }
  return out;
}

function buildRelevanceSignals({ character = {}, playerMessage = '', recentTurns = [], personDirectory = [], entityNames = [] } = {}) {
  const msg = String(playerMessage || '');
  return {
    explicitPersonIds: extractExplicitPersonIds(msg, personDirectory, []),
    activePersonWeights: buildActivePersonWeights(recentTurns, personDirectory),
    topicHints: buildTopicHints(msg),
    entityTerms: buildEntityTerms(msg, entityNames),
    queryText: buildQueryContextText(msg, recentTurns, 500),
    message: msg,
    hasCoRefChar: CO_REF_PATTERN.test(msg)
  };
}

function _vecScore(cosineSim) {
  const c = Number(cosineSim);
  if (!Number.isFinite(c)) return 0;
  if (c >= 0.45) return 6;
  if (c >= 0.30) return 3;
  return 0;
}

function _relationTagsFor(relationshipTags, personId) {
  const pid = String(personId || '');
  return (Array.isArray(relationshipTags) ? relationshipTags : []).filter(t => String(t?.targetCharId || '') === pid);
}

function scorePersonCandidate({
  personId, personName = '', role = '', broughtBy = '',
  selfId = '', selfName = '', relationshipTags = [], signals = {}, cosineSim = 0
} = {}) {
  const pid = String(personId || '');
  const tags = _relationTagsFor(relationshipTags, pid);
  const topicHints = signals.topicHints instanceof Set ? signals.topicHints : new Set(signals.topicHints || []);

  const nameScore = (signals.explicitPersonIds && typeof signals.explicitPersonIds.has === 'function' && signals.explicitPersonIds.has(pid))
    || (personName && signals.message && String(signals.message).includes(personName)) ? 10 : 0;

  const w = (signals.activePersonWeights instanceof Map ? signals.activePersonWeights.get(pid) : undefined) || 0;
  const ctxScore = w > 0 ? Math.min(7, Math.min(5, w) + (signals.hasCoRefChar ? 2 : 0)) : 0;

  let graph = 0;
  if (tags.length) graph += 3;
  if (broughtBy && selfName && broughtBy === selfName) graph += 2;
  const roleDownHit = DOWN_ROLE_PATTERN.test(String(role || ''));
  const tagDownHit = tags.some(t => DOWN_REL_PATTERN.test(String(t?.tag || '')));
  const tagUpHit = tags.some(t => UP_REL_PATTERN.test(String(t?.tag || '')));
  if (topicHints.has('mentorship_down') && (roleDownHit || tagDownHit)) graph += 3;
  if (topicHints.has('mentorship_up') && tagUpHit) graph += 3;

  let topic = 0;
  if (topicHints.has('mentorship_down') && (roleDownHit || tagDownHit)) topic += 3;
  if (topicHints.has('mentorship_up') && tagUpHit) topic += 3;
  if (topicHints.has('sect_roster') && pid && pid !== String(selfId || '')) topic += 2;

  const vec = _vecScore(cosineSim);
  const parts = { name: nameScore, ctx: ctxScore, graph, topic, vec };
  const total = nameScore + ctxScore + graph + topic + vec;
  return { total, parts };
}

/** C/D 层文本类候选打分（flesh / 天下近事）：同样全为非负加分 */
function scoreTextCandidate({ text = '', signals = {}, cosineSim = 0, personNames = [] } = {}) {
  const s = String(text || '');
  const topicHints = signals.topicHints instanceof Set ? signals.topicHints : new Set(signals.topicHints || []);
  let personHit = 0;
  for (const nm of (Array.isArray(personNames) ? personNames : [])) {
    const n = String(nm || '').trim();
    if (n && s.includes(n)) personHit += 5;
  }
  personHit = Math.min(10, personHit);

  let entHit = 0;
  const ents = signals.entityTerms instanceof Set ? [...signals.entityTerms] : Array.from(signals.entityTerms || []);
  for (const e of ents) { if (e && s.includes(e)) entHit += 4; }
  entHit = Math.min(8, entHit);

  let topic = 0;
  if (topicHints.has('faction_history') || topicHints.has('sect_roster')) topic += 2;
  if (topicHints.has('world_affairs')) topic += 2;

  const vec = _vecScore(cosineSim);
  const parts = { person: personHit, entity: entHit, topic, vec };
  return { total: personHit + entHit + topic + vec, parts };
}


/**
 * 软超时查询包装：同步异常、异步 reject、Mongoose 断连缓冲挂起都在 ms 内降级为 fallback。
 * 预先给 Promise 挂 reject 分支 ⇒ 底层缓冲超时后迟到 reject 也不会产生 unhandledRejection。
 */
function softQuery(fn, ms = 150, fallback = null) {
  const timeoutMs = Number.isFinite(Number(ms)) && Number(ms) > 0 ? Number(ms) : 150;
  return new Promise(resolve => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(fallback); } }, timeoutMs);
    const finish = (val) => { if (!done) { done = true; clearTimeout(timer); resolve(val === undefined ? fallback : val); } };
    try {
      Promise.resolve(fn()).then(v => finish(v == null ? fallback : v), () => finish(fallback));
    } catch (_) { finish(fallback); }
  });
}

module.exports = {
  TOPIC_LEXICON,
  NON_EXHAUSTIVE_NOTE,
  softQuery,
  CORE_REL_PATTERN,
  safeCosine,
  buildQueryContextText,
  extractExplicitPersonIds,
  buildActivePersonWeights,
  buildTopicHints,
  buildEntityTerms,
  buildRelevanceSignals,
  scorePersonCandidate,
  scoreTextCandidate
};
