/**
 * knowledgeFeedComposer —— 四层史书喂法一次预计算编排（四层史书喂法 v3 · B6）
 *
 * 为什么需要它（判例㉑ 单源编排）：
 *   名册并轨要求「A 层关系行尾附（在册：role）」与「名册段只出 A 未覆盖差集」两者严丝合缝互补。
 *   若思考层和导演层各自再跑一遍 A、B 过滤，会出现两端尾注不一致或同人双行。
 *   本模块只算一次：
 *     ① A 纯选择器先定 knownRelationPersonIds（且名字确实能解析，解析失败 fail-open 给 B 独立行兜底）；
 *     ② B 拿 knownRelationPersonIds 一次产出 rosterSegment（差集）与 mergeNoteByPersonId（尾注映射）；
 *     ③ 用同一个 mergeNoteByPersonId 对象分别生成思考 peerSegment 与导演 relationSegment；
 *     ④ rosterSegment 字符串本身两端原样共用；
 *     ⑤ D 层 worldKnownSegment 只返回给思考层挂载方，避让 A 来路 entryId。
 * 纪律：各子段独立 try/catch 降级（空段不拖垮其余段，但有声 warn）；只读零写；默认不主动调外部向量 API。
 */
'use strict';

const Logger = require('../utils/logger');
const kr = require('./knowledgeRelevance');

async function composeKnowledgeFeed({
  character = {}, gameId = '', saveId = '', gameTime = null, sceneContext = {},
  playerMessage = '', recentTurns = [], personDirectory = [], entityNames = [],
  presentCharacterIds = null, selfSceneId = '', qianlongRoad = [], services = {}
} = {}) {
  const npcPeer = services.npcPeer || require('./npcPeerSegmentService');
  const roster = services.roster || require('./rosterFactsService');
  const factionQianlong = services.factionQianlong || require('./factionQianlongService');
  const worldDigest = services.worldDigest || require('./subjectiveWorldDigestService');
  const entityRef = services.entityRef || require('./entityRefResolver');

  const relevanceSignals = kr.buildRelevanceSignals({ character, playerMessage, recentTurns, personDirectory, entityNames });
  // 给 C/D 文本候选打分提供相关人物名列表（仅取当句点名与上下文活跃者，不含全目录）
  const idName = new Map((Array.isArray(personDirectory) ? personDirectory : []).map(p => [String(p?.id || ''), String(p?.name || '')]));
  const relNameSet = new Set();
  for (const pid of relevanceSignals.explicitPersonIds) { const n = idName.get(String(pid)); if (n) relNameSet.add(n); }
  for (const pid of relevanceSignals.activePersonWeights.keys()) { const n = idName.get(String(pid)); if (n) relNameSet.add(n); }
  relevanceSignals.personNames = [...relNameSet];

  // ① A 选中关系目标（名字解析成功者）——与 buildRelationLines 内部 selectRelationGroups 同一函数
  let groups = [];
  try {
    const selFn = npcPeer.selectRelationGroups || require('./npcPeerSegmentService').selectRelationGroups;
    groups = selFn(character, { relevanceSignals, coreCap: 8 });
  } catch (e) {
    Logger.warn('[KnowledgeFeed] A 关系组预选择失败（降级空集）:', e.message);
    groups = [];
  }
  let knownRelationPersonIds = groups.map(g => String(g.personId));
  if (knownRelationPersonIds.length) {
    try {
      const refs = await entityRef.resolveMany(knownRelationPersonIds);
      knownRelationPersonIds = knownRelationPersonIds.filter(id => refs && refs.get && refs.get(id) && refs.get(id).name);
    } catch (e) {
      Logger.warn('[KnowledgeFeed] A 关系名预解析失败（fail-open 交名册独立行兜底）:', e.message);
      knownRelationPersonIds = [];
    }
  }

  // ② B 一次产出名册段与尾注映射
  let rosterSegment = '';
  let mergeNoteByPersonId = {};
  try {
    const rOut = await roster.buildRosterSegment({
      character, saveId, gameId, playerMessage, mode: 'layered', returnPlan: true,
      relevanceSignals, knownRelationPersonIds
    });
    if (typeof rOut === 'string') rosterSegment = rOut;
    else if (rOut && typeof rOut === 'object') {
      rosterSegment = String(rOut.segmentText || '');
      mergeNoteByPersonId = rOut.mergeNoteByPersonId || {};
    }
  } catch (e) {
    Logger.warn('[KnowledgeFeed] B 名册段预计算失败（降级空段）:', e.message);
  }

  // ③ A 思考与导演同用同一个 mergeNoteByPersonId 引用
  let peerSegment = '';
  try {
    peerSegment = await npcPeer.buildNpcPeerSegment({
      character, saveId, gameId,
      selfCharacterId: String(character?.characterId || character?._id || ''),
      sceneId: sceneContext?.currentScene || sceneContext?.sceneId || '',
      selfName: character?.name || character?.characterName || '',
      presentCharacterIds: Array.isArray(presentCharacterIds) ? presentCharacterIds : null,
      relevanceSignals, mergeNoteByPersonId, aggregateRelations: true
    });
  } catch (e) {
    Logger.warn('[KnowledgeFeed] 思考 peerSegment 构建失败（降级空段）:', e.message);
  }

  let relationSegment = '';
  try {
    relationSegment = await npcPeer.buildRelationSegment({ character, relevanceSignals, mergeNoteByPersonId, aggregateRelations: true });
  } catch (e) {
    Logger.warn('[KnowledgeFeed] 导演 relationSegment 构建失败（降级空段）:', e.message);
  }

  // ④ C 层势力内部纪事
  let factionChronicleSegment = '';
  try {
    factionChronicleSegment = await factionQianlong.buildFactionChronicleSegment({ character, saveId, gameId, relevanceSignals });
  } catch (e) {
    Logger.warn('[KnowledgeFeed] C 势力纪事构建失败（降级空段）:', e.message);
  }

  // ⑤ D 层主观已知天下（避让 A 来路已含 entryId）
  let worldKnownSegment = '';
  try {
    const excludeEntryIds = (Array.isArray(qianlongRoad) ? qianlongRoad : []).map(b => String(b?.entryId || '')).filter(Boolean);
    worldKnownSegment = await worldDigest.buildSubjectiveWorldDigest({
      character, gameId, saveId, selfSceneId, gameTime, relevanceSignals, excludeEntryIds
    });
  } catch (e) {
    Logger.warn('[KnowledgeFeed] D 主观天下构建失败（降级空段）:', e.message);
  }

  return {
    relevanceSignals,
    mergeNoteByPersonId,
    knownRelationPersonIds,
    peerSegment: peerSegment || '',
    rosterSegment: rosterSegment || '',
    relationSegment: relationSegment || '',
    factionChronicleSegment: factionChronicleSegment || '',
    worldKnownSegment: worldKnownSegment || '',
    nonExhaustiveNote: kr.NON_EXHAUSTIVE_NOTE
  };
}

module.exports = { composeKnowledgeFeed };
