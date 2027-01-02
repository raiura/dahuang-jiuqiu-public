/**
 * subjectiveWorldDigestService —— D 层角色主观已知天下摘要（四层史书喂法 v3 · B5）
 *
 * 与导演层公共【天下大势】严格分账：
 *   - 本服务只进角色思考层（她主观已知），不挂公共 worldLayer，不整段复制公共段原文；
 *   - 三源白名单：① 她本人的 told 珠（她亲耳听说，不再过空间距离闸，排 taint）；
 *     ② world 公开近事原始候选，按【她本人所在场景 selfSceneId】逐个过 hasArrived（绝不用玩家位置、绝不复用 _getWorldPast 已过滤结果）；
 *   - 缺 spacetime.sceneId 的 world 近事按 Q5 口径不入（不硬编即时天下皆知）；told 不受此限；
 *   - 对 A 层来路已渲染的 entryId 做避让，防跨段双份；
 *   - 只读零写、失败降级空段但有声（warn + 探针）、不主动发起外部向量请求。
 */
'use strict';

const Logger = require('../utils/logger');

const SEG_TITLE = '【你所知的天下】—— 你听闻或记得的天下近事（仅列此刻相关的部分，未提及不等于未发生）';
const MAX_LINES = 3;
const CLIP = 100;
const MIN_SCORE = 2;

function _probe(msg) {
  try { require('../utils/probeLogger').probe('天下主观-注入', msg); } catch (_) { /* 探针静默 */ }
}

function _cleanText(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }

/**
 * 纯函数：从已过权限/距离/taint/避让硬闸的候选里做软信号出段判定与软分选取（导出供单测）。
 * candidates: [{ entryId, summary, flesh, sourceKind:'told'|'world', spacetime, source, metadata, _t }]
 */
function selectSubjectiveWorldItems({ candidates = [], relevanceSignals = null, selfFactionName = '', selfName = '', maxLines = MAX_LINES } = {}) {
  const kr = require('./knowledgeRelevance');
  const signals = relevanceSignals || {};
  const topicHints = signals.topicHints instanceof Set ? signals.topicHints : new Set(signals.topicHints || []);
  const entSet = signals.entityTerms instanceof Set ? signals.entityTerms : new Set(signals.entityTerms || []);

  const scored = [];
  for (const c of (Array.isArray(candidates) ? candidates : [])) {
    const text = `${c.summary || ''} ${c.flesh || ''}`;
    const base = kr.scoreTextCandidate({ text, signals, personNames: selfFactionName ? [selfFactionName] : [] }).total;
    let sc = base + (c.sourceKind === 'told' ? 1 : 0);
    // 本宗/本人直接相关加分
    if ((selfFactionName && text.includes(selfFactionName)) || (selfName && text.includes(selfName))) sc += 2;
    scored.push({ c, score: sc });
  }
  scored.sort((a, b) => (b.score - a.score) || ((Number(b.c._t) || 0) - (Number(a.c._t) || 0)));
  const bestScore = scored.length ? scored[0].score : 0;
  // 出段软信号：天下话题 / 提及外部或实体词 / 最高分足够相关（本宗或内容命中）
  const allow = topicHints.has('world_affairs') || entSet.size > 0 || bestScore >= 5;
  if (!allow) return [];
  return scored.filter(x => x.score >= MIN_SCORE).slice(0, Math.max(0, maxLines)).map(x => x.c);
}

async function buildSubjectiveWorldDigest({
  character = {}, gameId = '', saveId = '', selfSceneId = '', gameTime = null,
  relevanceSignals = null, excludeEntryIds = [], selfFactionName = ''
} = {}) {
  const selfId = String(character?._id || character?.characterId || '');
  const selfName = character?.name || character?.characterName || '';
  if (!relevanceSignals || !selfId || !gameId || !saveId) return '';
  try {
    const { ChronicleV2 } = require('../models');
    const { toTotalYears } = require('../config/time-hierarchy');
    const propagationService = require('../services/propagationService');
    const kr = require('./knowledgeRelevance');

    const exclude = new Set((Array.isArray(excludeEntryIds) ? excludeEntryIds : []).map(String));
    let toldAvoided = 0;

    // 池 A：她本人 told（已听说，不再过距离闸；排 taint 双键）
    const toldRows = await ChronicleV2.find({
      gameId, saveId, ownerType: 'character', ownerId: selfId,
      eventType: 'told', qianlong: true,
      'metadata.tainted': { $ne: true },
      'metadata.claimsAudit.tainted': { $ne: true }
    }).select('entryId summary flesh spacetime source metadata').sort({ createdAt: -1 }).limit(20).lean();

    const candidates = [];
    for (const b of (Array.isArray(toldRows) ? toldRows : [])) {
      const eid = String(b.entryId || '');
      if (exclude.has(eid)) { toldAvoided++; continue; }
      const summary = _cleanText(b.summary);
      if (!summary) continue;
      candidates.push({ entryId: eid, summary, flesh: _cleanText(b.flesh), sourceKind: 'told', spacetime: b.spacetime, source: b.source, metadata: b.metadata, _t: toTotalYears(b.spacetime || {}) });
    }

    // 池 B：world 公开近事原始候选（自己按 selfSceneId 过闸；不复用 _getWorldPast 已按玩家位置过滤的结果）
    const worldRows = await ChronicleV2.find({
      gameId, saveId, ownerType: 'world', ownerId: 'world', source: 'qianlong_api',
      qianlong: true, summary: { $exists: true, $ne: '' },
      'metadata.tainted': { $ne: true },
      'metadata.claimsAudit.tainted': { $ne: true }
    }).select('entryId summary ageTag spacetime createdAt').sort({ createdAt: -1 }).limit(20).lean();

    const nowTotal = Number.isFinite(Number(gameTime ? toTotalYears(gameTime) : NaN)) ? toTotalYears(gameTime) : null;
    let passedPos = 0, noAnchor = 0, notArrived = 0;
    for (const b of (Array.isArray(worldRows) ? worldRows : [])) {
      const eventSceneId = b?.spacetime?.sceneId || null;
      if (!eventSceneId) { noAnchor++; continue; } // Q5：缺锚不硬编即时
      const arrived = await propagationService.hasArrived({
        gameId,
        eventSceneId,
        eventTimeTotal: toTotalYears(b.spacetime || {}),
        playerSceneId: selfSceneId || null,   // ★她本人位置，不是玩家位置
        nowTotal: nowTotal != null ? nowTotal : undefined
      });
      if (!arrived) { notArrived++; continue; }
      passedPos++;
      const summary = _cleanText(b.summary);
      if (!summary) continue;
      candidates.push({ entryId: String(b.entryId || ''), summary, flesh: '', sourceKind: 'world', spacetime: b.spacetime, _t: toTotalYears(b.spacetime || {}) });
    }

    // 不额外调 Faction 表：若未传 selfFactionName，用 relevanceSignals 里的本宗名提示（可选），为空不阻塞
    const picked = selectSubjectiveWorldItems({ candidates, relevanceSignals, selfFactionName, selfName });
    _probe(`角色=${selfName || '-'} 候选=${candidates.length} 本人位置过闸=${passedPos} 缺锚=${noAnchor} 未到=${notArrived} told避让=${toldAvoided} 入段=${picked.length} 位置回退=${selfSceneId ? 0 : 1} 向量=off`);
    if (!picked.length) return '';

    const roadPrefix = require('./qianlongRoadService').roadItemPrefix;
    const lines = picked.map(b => {
      const prefix = b.sourceKind === 'told' ? roadPrefix(b) : '';
      const body = Array.from(b.summary).slice(0, CLIP).join('');
      return `  · ${prefix}${body}`;
    });
    return `${SEG_TITLE}\n${lines.join('\n')}`;
  } catch (e) {
    Logger.warn('[SubjectiveWorld] 角色主观天下摘要失败（降级空段·不阻塞）:', e.message);
    _probe(`角色=${selfName || '-'} 给=否（异常降级）因=${String(e.message).slice(0, 60)}`);
    return '';
  }
}

module.exports = {
  buildSubjectiveWorldDigest,
  selectSubjectiveWorldItems,
  SEG_TITLE
};
