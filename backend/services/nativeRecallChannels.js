/**
 * nativeRecallChannels —— 千目凝珠四路原生召回中的「向量召回」与「重要事件保底」及四路合流助手
 * （2026-12-29 · 雷定音四路本位方案 A～E 施工 · 依据会典 133 §八）
 *
 * 四路分工（与遗忘曲线时间窗、卦象共振穿透互补）：
 *   · 遗忘曲线/时间窗（`curve`）：现有 `recallSelfChannel`（summary 骨架）；
 *   · 卦象共振（`res`）：现有 `xiangResonance` + `mergeResonancePenetration`（例外穿透，带时间标签）；
 *   · 向量召回（`vec`）：按语句向量相似度召回本人 `character` 珠（`layer<=4`、游戏时间不晚于此刻、无现实 `createdAt` 天窗），
 *     做近重复 summary 前缀去重防「每天例行施针」挤满 Top；**对漏出时间窗的命中珠附 `fleshExcerpt`（≤160 字原句摘录）**，
 *     使暗号细节能被向量真正带出来（而非只给高频 summary 点题）。
 *     ★Q-C M2 两问答复（给非 summary 原文的理由与预算）：① 为什么给 flesh 摘录——向量召回的职责是找回原句里的离散暗号细节，
 *       而 `recallSelfChannel` 的 summary 已验证会省略暗号（131 断链）；② 预算——向量路独立上限 `limit` 默认 3 颗、
 *       每颗 `fleshExcerpt` 硬切 ≤160 字，**单角色单轮新增 flesh 上限 ≤480 字**，超出不取。
 *   · 重要事件（`imp`）：`coreMomentPreserved===true` 的核心事件独立保底（不受月珠 `monthBeadMax:2` 限制），summary 点题。
 *
 * 纪律：
 *   · 只查本人 `ownerType:'character', ownerId:cid` 珠（守「她的记忆是个人独有」纪律；对话 L1 的 `flesh` 已含双向原话）；
 *   · 排除 `metadata.claimsAudit.tainted`；`recallVia` 只留对象字段供归因，**不渲染进 prompt**；
 *   · 向量开关默认：生产非 test 开；jest test 未显式指定时**默认 OFF**（防测试触发外部 embedding API 并保黄金快照）。
 */

'use strict';

const Logger = require('../utils/logger');
const { toGameDayAxis } = require('../config/time-hierarchy');

const MAX_VECTOR_FLESH_CHARS = 160;

function isVectorRecallDefaultOn() {
  const env = process.env.NATIVE_VECTOR_RECALL;
  if (env !== undefined && env !== '') {
    const s = String(env).trim().toLowerCase();
    if (s === 'off' || s === '0' || s === 'false') return false;
    if (s === 'on' || s === '1' || s === 'true') return true;
  }
  return process.env.NODE_ENV !== 'test';
}

/** 四路开关统一解析（显式 options 参数 > 实验环境变量 > 默认；默认除 test 向量外全开） */
function resolveRecallSwitches(options = {}) {
  const envOn = (key) => {
    const v = process.env[key];
    if (v === undefined || v === '') return undefined;
    const s = String(v).trim().toLowerCase();
    if (s === 'off' || s === '0' || s === 'false') return false;
    if (s === 'on' || s === '1' || s === 'true') return true;
    return undefined;
  };
  const curve = typeof options.recallCurve === 'boolean' ? options.recallCurve : (envOn('RECALL_CURVE') ?? true);
  const res = typeof options.recallRes === 'boolean' ? options.recallRes : (envOn('RECALL_RES') ?? true);
  const vec = typeof options.recallVec === 'boolean' ? options.recallVec : (envOn('RECALL_VEC') ?? isVectorRecallDefaultOn());
  const imp = typeof options.recallImp === 'boolean' ? options.recallImp : (envOn('RECALL_IMP') ?? true);
  return { curve, res, vec, imp };
}

function _pushUnique(viaArr, tag) {
  const arr = Array.isArray(viaArr) ? viaArr.slice() : [];
  if (!arr.includes(tag)) arr.push(tag);
  return arr;
}

function _toDayDistance(spacetime, now) {
  if (!spacetime || !now || spacetime.year == null || now.year == null) return 0;
  try { return Math.max(0, toGameDayAxis(now) - toGameDayAxis(spacetime)); } catch (_) { return 0; }
}

function _formatDate(sp) {
  if (!sp) return '';
  return `${sp.month ?? 1}月${sp.day ?? 1}日`;
}

/** 把一路召回命中的珠子合入 selfBeads：已存在 ⇒ 合并 recallVia（并按需补 fleshExcerpt）；不存在 ⇒ push 新条目 */
function mergeChannelItems(targetBeads, items, viaTag, { attachFlesh = false } = {}) {
  if (!Array.isArray(targetBeads) || !Array.isArray(items) || !items.length) return targetBeads;
  for (const item of items) {
    if (!item || !item.beadId) continue;
    const ex = targetBeads.find(b => b && (
      (item.beadId && String(b.beadId) === String(item.beadId)) ||
      (item.entryId && b.entryId && String(b.entryId) === String(item.entryId))
    ));
    if (ex) {
      ex.recallVia = _pushUnique(ex.recallVia, viaTag);
      if (attachFlesh && item.fleshExcerpt && !ex.fleshExcerpt) ex.fleshExcerpt = item.fleshExcerpt;
    } else {
      const copy = { ...item, recallVia: [viaTag] };
      targetBeads.push(copy);
    }
  }
  return targetBeads;
}

/**
 * 向量召回通道（纯只读 + 一次 query embedding；不现实时间窗、本人 character 珠、去重后 Top-N）
 */
// ── 语句级多向量工具（雷定音「按语句的相似度召回」：每句 ≤88 字远离 512 token 上限，且不摊薄长对话语义）──
const MAX_SEGMENTS_PER_BEAD = 10;

function extractSentenceUnits(bead) {
  const out = [];
  const seen = new Set();
  const pushUnit = (raw) => {
    const t = String(raw || '').replace(/\s+/g, ' ').trim();
    if (t.length < 4) return;
    const cut = t.slice(0, 88);
    if (seen.has(cut)) return;
    seen.add(cut);
    out.push(cut);
  };
  const summary = String(bead?.summary || '').trim();
  if (summary) pushUnit(summary);
  const flesh = String(bead?.flesh || '');
  if (bead?.eventType === 'message') {
    if (flesh.trim()) pushUnit(flesh);
    return out.slice(0, MAX_SEGMENTS_PER_BEAD);
  }
  const quotes = [];
  const re = /[“「]([^”」]{4,90})[”」]/g;
  let m;
  while ((m = re.exec(flesh)) !== null && quotes.length < 16) quotes.push(m[1]);
  if (quotes.length >= 2) {
    for (const q of quotes) { pushUnit(q); if (out.length >= MAX_SEGMENTS_PER_BEAD) break; }
  } else {
    for (const seg of flesh.split(/(?<=[。！？!?；\n])/)) {
      pushUnit(seg);
      if (out.length >= MAX_SEGMENTS_PER_BEAD) break;
    }
  }
  return out.slice(0, MAX_SEGMENTS_PER_BEAD);
}

async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

async function writeBeadSegmentVectors(bead, userId) {
  if (!bead || !bead._id || !userId) return false;
  const units = extractSentenceUnits(bead);
  if (!units.length) return false;
  try {
    const EmbeddingUtil = require('../utils/embedding');
    const { ChronicleV2 } = require('../models');
    const vecs = await mapPool(units, 4, async (u) => {
      try { return await EmbeddingUtil.getEmbedding(u, null, userId); } catch (_) { return null; }
    });
    const segs = [];
    for (let i = 0; i < units.length; i++) {
      if (Array.isArray(vecs[i]) && vecs[i].length) segs.push({ text: units[i], vector: vecs[i] });
    }
    if (!segs.length) return false;
    // ★strict 防剥：auraField.embedding 为声明子 schema，未声明的 segments 会被 Mongoose 静默剥掉；
    //   改存 Mixed 的 metadata.vectorSegments（零 schema 迁移），主向量写合法的 auraField.embedding.vector 兜底
    await ChronicleV2.updateOne({ _id: bead._id }, {
      $set: {
        'metadata.vectorSegments': segs,
        'auraField.embedding.vector': segs[0].vector,
        'auraField.embedding.generatedAt': new Date(),
        'metadata.vectorSegModel': 'sentence-maxpool-v1'
      }
    });
    return true;
  } catch (e) {
    try { require('../utils/probeLogger').probe('向量-补写失败', '角色=' + String(bead.ownerId || '').slice(-6) + ' 因=' + String(e && e.message || '').slice(0, 40)); } catch (_) {}
    return false;
  }
}

/**
 * 向量召回通道（语句级多向量 max-pooling：对每颗珠的所有语句向量取最高余弦，并把命中的那句原话带给模型）
 */
async function recallVectorChannel({ gameId, saveId, characterId, queryText = '', userId = null, now = null, limit = 3 }) {
  const cid = String(characterId || '');
  const q = String(queryText || '').trim();
  if (!gameId || !saveId || !cid || !q || !userId) {
    try { require('../utils/probeLogger').probe('向量召回-跳过', '角色=' + (cid || '-') + ' 因=' + (!q ? '无queryText' : (!userId ? '无userId' : '缺参数'))); } catch (_) {}
    return [];
  }
  try {
    const EmbeddingUtil = require('../utils/embedding');
    const { ChronicleV2 } = require('../models');
    const qv = await EmbeddingUtil.getEmbedding(q, null, userId);
    if (!Array.isArray(qv) || !qv.length) return [];

    const rows = await ChronicleV2.find({
      gameId, saveId,
      ownerType: 'character', ownerId: cid,
      layer: { $lte: 4 },
      'metadata.claimsAudit.tainted': { $ne: true },
      $or: [
        { 'metadata.vectorSegments.0': { $exists: true } },
        { 'auraField.embedding.vector.0': { $exists: true } }
      ]
    }).select('entryId summary flesh spacetime layer eventType auraField.embedding metadata.vectorSegments subjectiveVersions').limit(4000).lean();

    const nowAxis = now && now.year != null ? toGameDayAxis(now) : null;
    const scored = [];
    for (const b of rows || []) {
      if (nowAxis != null && b.spacetime && b.spacetime.year != null && toGameDayAxis(b.spacetime) > nowAxis) continue;
      const emb = b.auraField && b.auraField.embedding;
      const vsegs = (b.metadata && Array.isArray(b.metadata.vectorSegments) && b.metadata.vectorSegments.length)
        ? b.metadata.vectorSegments
        : (emb && Array.isArray(emb.segments) && emb.segments.length ? emb.segments : null);
      let bestScore = -1, bestText = '';
      if (vsegs) {
        for (const seg of vsegs) {
          if (!seg || !Array.isArray(seg.vector) || seg.vector.length !== qv.length) continue;
          const s = EmbeddingUtil.cosineSimilarity(qv, seg.vector);
          if (s > bestScore) { bestScore = s; bestText = seg.text; }
        }
      } else if (emb && Array.isArray(emb.vector) && emb.vector.length === qv.length) {
        bestScore = EmbeddingUtil.cosineSimilarity(qv, emb.vector);
        bestText = '';
      }
      if (bestScore >= 0) scored.push({ b, score: bestScore, hitText: bestText });
    }
    scored.sort((a, b) => b.score - a.score);

    const seenHead = new Set();
    const out = [];
    const cidStr = String(cid);
    for (const { b, score, hitText } of scored) {
      const head = String(b.summary || '').replace(/\s+/g, '').slice(0, 20);
      const key = head || String(b.entryId || b._id);
      if (seenHead.has(key)) continue;
      seenHead.add(key);
      const layer = b.layer ?? 1;
      const sv = b.subjectiveVersions && (typeof b.subjectiveVersions.get === 'function' ? b.subjectiveVersions.get(cidStr) : b.subjectiveVersions[cidStr]);
      const layerViewpoint = layer >= 2 ? String(sv?.viewpoint || '').trim() : '';
      const summary = (layerViewpoint || sv?.memory?.summary || b.summary || '').trim();
      const item = {
        beadId: String(b._id || ''),
        layer,
        gameDate: _formatDate(b.spacetime),
        gameHour: b.spacetime?.hour ?? null,
        hexagram: b.yaoProfile?.hexagram || '',
        summary: summary || String(b.flesh || '').slice(0, 80),
        eventType: b.eventType || '',
        entryId: b.entryId || '',
        ownerId: b.ownerId || '',
        spacetime: b.spacetime || null,
        dist: _toDayDistance(b.spacetime, now),
        recalledByVector: true,
        vectorScore: Math.round(score * 10000) / 10000
      };
      const ex = hitText ? String(hitText).slice(0, MAX_VECTOR_FLESH_CHARS) : excerptAroundQuery(b.flesh, q, MAX_VECTOR_FLESH_CHARS);
      if (ex) item.fleshExcerpt = ex;
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  } catch (e) {
    Logger.warn('[NativeRecallChannels] 向量召回失败（降级空段不阻塞）:', e && e.message);
    try { require('../utils/probeLogger').probe('向量召回-失败降级', '角色=' + cid + ' 因=' + String(e && e.message || '').slice(0, 50)); } catch (_) {}
    return [];
  }
}

/**
 * 重要事件独立保底通道（coreMomentPreserved=true，layer<=4，游戏时间轴；summary 点题）
 */
async function recallImportantChannel({ gameId, saveId, characterId, now = null, limit = 2 }) {
  const cid = String(characterId || '');
  if (!gameId || !saveId || !cid) return [];
  try {
    const { ChronicleV2 } = require('../models');
    const rows = await ChronicleV2.find({
      gameId, saveId,
      ownerType: 'character', ownerId: cid,
      layer: { $lte: 4 },
      coreMomentPreserved: true,
      'metadata.claimsAudit.tainted': { $ne: true }
    }).sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1]])
      .select('entryId summary spacetime layer eventType subjectiveVersions yaoProfile.hexagram').limit(limit * 2).lean();

    const out = [];
    for (const b of rows || []) {
      // 内存复核核心标记（同 mergeResonancePenetration 的 isTaintedPen 成法，兼容不按条件过滤的测试桩）
      if (b.coreMomentPreserved !== true) continue;
      const layer = b.layer ?? 1;
      const sv = b.subjectiveVersions && (typeof b.subjectiveVersions.get === 'function' ? b.subjectiveVersions.get(cid) : b.subjectiveVersions[cid]);
      const layerViewpoint = layer >= 2 ? String(sv?.viewpoint || '').trim() : '';
      const summary = (layerViewpoint || sv?.memory?.summary || b.summary || '').trim();
      if (!summary) continue;
      out.push({
        beadId: String(b._id || ''),
        layer,
        gameDate: _formatDate(b.spacetime),
        gameHour: b.spacetime?.hour ?? null,
        hexagram: b.yaoProfile?.hexagram || '',
        summary,
        eventType: b.eventType || '',
        entryId: b.entryId || '',
        ownerId: b.ownerId || '',
        spacetime: b.spacetime || null,
        dist: _toDayDistance(b.spacetime, now)
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch (e) {
    Logger.warn('[NativeRecallChannels] 重要事件召回失败（降级空段）:', e && e.message);
    return [];
  }
}

module.exports = {
  MAX_VECTOR_FLESH_CHARS,
  isVectorRecallDefaultOn,
  resolveRecallSwitches,
  mergeChannelItems,
  recallVectorChannel,
  recallImportantChannel,
  extractSentenceUnits,
  writeBeadSegmentVectors,
  excerptAroundQuery,
  writeBeadVector,
  backfillVectorsForCharacter,
  scheduleAsyncBeadVectorWrite
};

/** 围绕问句关键词截取原句片段（≤maxChars）：优先切含问句实词命中的位置，保证暗号/物件原句落在摘录窗口内 */
function excerptAroundQuery(flesh, queryText = '', maxChars = MAX_VECTOR_FLESH_CHARS) {
  const s = String(flesh || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length <= maxChars) return s.slice(0, maxChars);
  // 先擦通用虚词再切中文词块，生成 2~4 字滑窗候选；优先选「在原句里命中且最长」的词，找到最早命中点
  const cleaned = String(queryText || '').replace(/[那这这还吗呢的了吗我你是都有没还就太真请把跟和与又也也得着过在么哪什怎为以之其与到从]/g, ' ');
  const cands = new Set();
  for (const run of (cleaned.match(/[一-龥A-Za-z0-9]{2,}/g) || [])) {
    for (let len = Math.min(4, run.length); len >= 2; len--) {
      for (let i = 0; i + len <= run.length; i++) cands.add(run.slice(i, i + len));
    }
  }
  const list = [...cands].sort((a, b) => b.length - a.length);
  let bestPos = -1, bestLen = 0;
  for (const w of list) {
    if (w.length < bestLen) break;
    const idx = s.indexOf(w);
    if (idx >= 0 && (bestPos < 0 || idx < bestPos)) { bestPos = idx; bestLen = w.length; }
  }
  const start = bestPos < 0 ? 0 : Math.max(0, Math.min(bestPos - Math.floor(maxChars * 0.3), s.length - maxChars));
  return s.slice(start, start + maxChars);
}

/** 单珠向量补写（只写 auraField.embedding.*，供增量异步与存量补齐共用） */
async function writeBeadVector(bead, userId, textOverride = null) {
  if (textOverride) {
    const safe = String(textOverride).slice(0, 80);
    try {
      const EmbeddingUtil = require('../utils/embedding');
      const { ChronicleV2 } = require('../models');
      const vector = await EmbeddingUtil.getEmbedding(safe, null, userId);
      if (Array.isArray(vector) && vector.length) {
        await ChronicleV2.updateOne({ _id: bead._id }, { $set: { 'auraField.embedding.vector': vector, 'auraField.embedding.generatedAt': new Date() } });
        return true;
      }
    } catch (_) {}
  }
  return writeBeadSegmentVectors(bead, userId);
}

/** 存量补向量：给角色历史 L1 对话/传音/经历珠补语句级多向量（segments） */
async function backfillVectorsForCharacter({ gameId, saveId, characterId, userId, limit = 200, batchSize = 4 }) {
  const { ChronicleV2 } = require('../models');
  const rows = await ChronicleV2.find({
    gameId, saveId, ownerType: 'character', ownerId: String(characterId),
    layer: 1, eventType: { $in: ['dialogue', 'message', 'experience'] },
    'metadata.vectorSegments.0': { $exists: false }
  }).sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1]]).limit(limit).lean();
  let ok = 0;
  for (let i = 0; i < rows.length; i += batchSize) {
    const slice = rows.slice(i, i + batchSize);
    const rs = await Promise.all(slice.map(b => writeBeadSegmentVectors(b, userId)));
    ok += rs.filter(Boolean).length;
  }
  return { total: rows.length, ok };
}

let _bgInflight = 0;
const BG_MAX_INFLIGHT = 4;
/** 增量新珠异步向量写（fire-and-forget · 并发≤4 · 不阻塞落珠主链） */
function scheduleAsyncBeadVectorWrite(bead, userId) {
  if (process.env.NODE_ENV === 'test') return;
  const env = process.env.NATIVE_L1_VECTOR_WRITE;
  if (env && ['off', '0', 'false'].includes(String(env).toLowerCase())) return;
  if (!bead || !bead._id || (bead.eventType !== 'dialogue' && bead.eventType !== 'message')) return;
  if (_bgInflight >= BG_MAX_INFLIGHT) return; // 超限即让位给下一轮或存量补写，绝不积压拖垮主链
  _bgInflight++;
  setImmediate(async () => {
    try { await writeBeadVector(bead, userId || bead.userId || null); } catch (_) { /* 静默 */ } finally { _bgInflight--; }
  });
}
