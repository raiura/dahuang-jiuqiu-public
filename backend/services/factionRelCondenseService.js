// factionRelCondenseService — 势力关系凝练（TD-20260908-FACTIONREL-CONDENSE·喂法A·fire-and-forget 侧链）
// 把 S2 检测器产出的"对经历"（faction_rel·同场对/领地侵入）喂 AI → 提炼势力间关系 → 落 Faction.relationalFlags(origin='condensed')
// ★铁律（同 relationLabelService）：凝练/标签一律用可读名·绝不把乱序 ID 丢进凝练/标签；以经历为准·不编造·开放标签(non-enum)。
// ★失败降级(宁缺勿破)：凝练失败/无关系 → null·不写·不阻塞主链(record/聚合/召回)。只增不删·$addToSet 幂等。
const Logger = require('../utils/logger');

/**
 * task-58：显式测试身份的单一判据。只在调用方明确标 testTool/fixture/testMode，
 * 或内部显式 allowAI:false 时禁触；不按 NODE_ENV 或“测试用户应无配置”猜测。
 * fixture id 仅认开头的 fixture- / fixture_ / fixture，避免误伤正文里含 fixture 的真实 id。
 */
function getFactionRelAIGuardReason({ gameId, saveId, bead, userId = null, allowAI = true } = {}) {
  if (allowAI === false) return 'allowAI=false';
  const metadata = bead?.metadata || {};
  if (metadata.testTool === true) return 'metadata.testTool=true';
  if (metadata.fixture === true) return 'metadata.fixture=true';
  if (metadata.testMode === true) return 'metadata.testMode=true';
  const identities = {
    gameId: gameId || bead?.gameId,
    saveId: saveId || bead?.saveId,
    userId: userId || bead?.userId
  };
  for (const [key, value] of Object.entries(identities)) {
    if (typeof value === 'string' && /^fixture(?:[-_]|$)/i.test(value.trim())) return `fixture:${key}`;
  }
  return null;
}

function _beadProbeInfo(bead) {
  const data = bead?.data || {};
  const metadata = bead?.metadata || {};
  return {
    main: data.factionName || metadata._factionName || '',
    target: data.targetFactionName || metadata._factionTargetName || '',
    entryId: bead?.entryId
  };
}

// A-① 负路径探针（TD-FACTIONREL-A）：静默早退也要留痕——「宁缺勿破」不等于「破了看不见」
// 各早退统一经此出口：probe('势力关系-凝练', '出=<原因> …')；埋点仍 try/catch 静默（jest 环境本就不落盘）
function _bail(reason, info = {}) {
  try {
    const { probe } = require('../utils/probeLogger');
    probe('势力关系-凝练', `出=${reason}${info.guardReason ? ` 原因=${info.guardReason}` : ''} 主=${info.main || '-'} 对=${info.target || '-'} 珠=${info.entryId || '-'}`);
  } catch (_) { /* 埋点静默 */ }
  return null;
}

/**
 * 势力关系凝练（独立异步侧链·fire-and-forget）
 * @param {Object} p - { gameId, saveId, bead, userId, allowAI }
 * @param {Object} p.bead - faction_rel 对经历珠（data 或 metadata._faction*：factionName(主)/targetFactionName(对方·用名非ID)/relationEvent）
 * @returns {Promise<{written:boolean, fromFactionId:string|null}|null>}
 */
async function condenseFactionRel({ gameId, saveId, bead, userId = null, allowAI = true }) {
  try {
    const guardReason = getFactionRelAIGuardReason({ gameId, saveId, bead, userId, allowAI });
    if (guardReason) return _bail('测试AI禁触', { ..._beadProbeInfo(bead), guardReason });
    if (!bead || !bead.entryId || !gameId) return _bail('缺珠或gameId', { entryId: bead && bead.entryId });
    const { Faction } = require('../models');

    // ① 对经历的主体（用名非ID·铁律）——兼容两条珠路：detector 信号(data) / heartbeat 珠(metadata._faction*)
    const data = bead.data || {};
    const meta = bead.metadata || {};
    const mainFactionName = data.factionName || meta._factionName || '';
    const targetFactionName = data.targetFactionName || meta._factionTargetName || '';
    const relationEvent = data.relationEvent || meta._factionRelationEvent || '';
    if (!mainFactionName || !targetFactionName) return _bail('缺对名', { main: mainFactionName, target: targetFactionName, entryId: bead.entryId });

    // ② 主/对方 → Faction 实体（按 name·用名非ID·找不到则静默不写）
    const mainF = await Faction.findOne({ gameId, name: mainFactionName }).lean();
    const targetF = await Faction.findOne({ gameId, name: targetFactionName }).lean();
    if (!mainF || !targetF) {
      Logger.debug(`[FactionRelCondense] 对经历势力无实体·跳过: ${mainFactionName}→${targetFactionName}`);
      return _bail('无实体', { main: mainFactionName, target: targetFactionName, entryId: bead.entryId });
    }

    // ③ AI 凝练（从经历提关系·开放标签·用名非ID·不依赖列出的相关势力是否完整）
    const AIConfigResolver = require('../utils/aiConfigResolver');
    const settings = await AIConfigResolver.getUserAISettings(userId);
    if (!settings || !settings.apiKey) return _bail('无AI配置', { main: mainFactionName, target: targetFactionName, entryId: bead.entryId });
    const mp = require('./modelProvider');
    // A-③ 散修提示（雷 2026-09-17 定音：散修=无中心势力·世界大势的观众席——涉及散修的关系=态度/政策，非条约）
    const rogueNote = (mainF.isRogueCollective || targetF.isRogueCollective)
      ? '\n注：散修是无中心势力（世界大势的观众席）——涉及散修的关系是该势力对散修群体的态度/政策（如收税/吸纳/庇护），不是条约。'
      : '';
    const prompt = {
      system: '你是大荒九丘的势力关系凝练师。读一段势力间经历，**从经历内容中提取两个势力之间的关系**（从→到·什么关系·如"大荒神朝支配合欢宗"·"落星剑宗与合欢宗敌对(碍于大荒神朝)"·"合欢宗向大荒神朝纳税")。以经历内容为准·AI 从中识别两势力与关系（不依赖列出的相关势力是否完整）。用可读名·不用ID。仅当经历明确涉及两势力关系才输出；纯单势力/无关系经历输出 {"has_relation":false}。',
      user: '经历：' + String(bead.summary || '').slice(0, 300) + '\n主势力：' + mainFactionName + '\n对方势力：' + targetFactionName + '\n关系事件：' + relationEvent + rogueNote + '\n输出 JSON: {"has_relation":bool,"fromFaction":"从","toFaction":"到","relationType":"...","constraints":["碍于..."],"strength":number<0..1>}'
    };
    const res = await mp.condenseEx(prompt, { aiConfig: { ...settings, chainOfThought: { enabled: false } }, temperature: 0.2, maxTokens: 300, chain: 'faction-rel' });
    const text = (res && res.text) || '';
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return _bail('AI无JSON', { main: mainFactionName, target: targetFactionName, entryId: bead.entryId });
    const j = JSON.parse(m[0]);
    if (!j.has_relation) return _bail('AI判无关系', { main: mainFactionName, target: targetFactionName, entryId: bead.entryId });

    const fromName = String(j.fromFaction || mainFactionName);
    const toName = String(j.toFaction || targetFactionName);
    const relationType = String(j.relationType || '').trim();
    if (!relationType) return _bail('缺关系类型', { main: mainFactionName, target: targetFactionName, entryId: bead.entryId });

    // ④ 确定写入目标（from→to·方向归一·用名非ID核对）——AI 可从 fromFaction 指定方向
    let fromFaction, toFaction;
    if (fromName === mainFactionName) { fromFaction = mainF; toFaction = targetF; }
    else if (fromName === targetFactionName) { fromFaction = targetF; toFaction = mainF; }
    else { fromFaction = mainF; toFaction = targetF; }  // AI 方向不明 → 以经历主/对方兜底
    // A-③ 散修正则（雷 2026-09-17 定音：散修=无中心势力·世界大势的观众席）——
    // 旗只落势力侧（如 大荒神朝→散修 职能[收税]），散修侧恒不落反向旗（观众不举旗）；
    // 两侧皆散修 → 观众对观众，无旗可落
    if (fromFaction.isRogueCollective && toFaction.isRogueCollective) {
      return _bail('散修对散修', { main: mainFactionName, target: targetFactionName, entryId: bead.entryId });
    }
    if (fromFaction.isRogueCollective && !toFaction.isRogueCollective) {
      const _t = fromFaction; fromFaction = toFaction; toFaction = _t;  // 交换：from=势力 to=散修
    }
    // 目标是"从→到"；relationalFlags 挂在 from 侧指向 to 侧
    const fromId = String(fromFaction._id);
    const toId = String(toFaction._id);
    const constraints = Array.isArray(j.constraints) ? j.constraints.map(String).filter(Boolean) : [];
    const strength = typeof j.strength === 'number' && j.strength >= 0 && j.strength <= 1 ? j.strength : 0;

    // ⑤ 幂等落库（只增不删·同 targetFactionId+relationType+origin 已存在则不动·origin='condensed'）
    const exists = (fromFaction.relationalFlags || []).some(r =>
      String(r.targetFactionId) === toId && r.relationType === relationType && r.origin === 'condensed');
    let written = false;
    if (!exists) {
      await Faction.updateOne(
        { _id: fromId },
        { $addToSet: { relationalFlags: { targetFactionId: toId, relationType, strength, constraints, since: new Date(), origin: 'condensed' } } }
      );
      written = true;
    }

    // 埋点（生产·用名非ID·静默）
    try {
      const { probe } = require('../utils/probeLogger');
      probe('势力关系-凝练', `珠=${bead.entryId} 主=${mainFactionName} 对=${targetFactionName} 类型=${relationType} 约束=${constraints.join('、') || ''} 落=${written ? '有' : '重复'}`);
    } catch (_) { /* 埋点静默 */ }

    return { written, fromFactionId: fromId };
  } catch (e) {
    Logger.warn('[FactionRelCondense] 势力关系凝练失败（降级·不阻塞主链）:', e.message);
    return null;
  }
}

/**
 * 回填扫（A 案·对经历珠批次凝练）——补历史缺失的 faction_rel 珠
 * 读 gameId 下 eventType='faction_change' + triggerReason='faction_rel' 的珠·逐个凝练（幂等·fire-and-forget 批）
 * @param {Object} p - { gameId, saveId, userId, limit }
 * @returns {Promise<{scanned:number, condensed:number}>}
 */
async function backfillFactionRel({ gameId, saveId = null, userId = null, limit = 50 }) {
  try {
    const { ChronicleV2 } = require('../models');
    const q = { gameId, eventType: 'faction_change', 'metadata._factionTrigger': 'faction_rel' };
    if (saveId) q.saveId = saveId;
    const beads = await ChronicleV2.find(q).select('entryId summary data metadata').sort({ createdAt: -1 }).limit(limit).lean();
    let condensed = 0;
    for (const b of beads) {
      const r = await condenseFactionRel({ gameId, saveId: b.saveId || saveId, bead: b, userId });
      if (r && r.written) condensed += 1;
    }
    return { scanned: beads.length, condensed };
  } catch (e) {
    Logger.warn('[FactionRelCondense] 回填扫失败:', e.message);
    return { scanned: 0, condensed: 0 };
  }
}

module.exports = { condenseFactionRel, backfillFactionRel, getFactionRelAIGuardReason };
