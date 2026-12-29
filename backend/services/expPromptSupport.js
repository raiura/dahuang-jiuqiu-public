/**
 * EXP 凝练提示词支持工具（TD-EXP-20260815 · 工序 EXP-4，2026-08-15 雷定音）
 *
 * 为凝练模板（日-A/月-A/年-A）提供基础设施：
 * - resolvePlayerIdentity(saveId)：玩家身份解析（名字/性别/本命卦）——模板【玩家身份】段数据源
 *   （EXP-014：凝练链路缺玩家身份导致「他/她」指代混乱；身份数据在存档 data.userCharacter）
 * - queryRecentDayViewpoints(...)：该角色近 N 日 layer=2 日珠 viewpoint（防重素材，EXP-009/012）
 * - queryDaySummary(...)：当日日珠 summary（事件骨架，日-A 模板【今日之事】数据源）
 *
 * 独立模块（不依赖 modelProvider/consolidationEngine）——后续角色日程/观外工作可复用。
 */

'use strict';

const models = require('../models');
const Logger = require('../utils/logger');

/**
 * 解析玩家身份（存档 data.userCharacter）
 * @param {String} saveId
 * @returns {Promise<{name:String, gender:String, hexagram:String}|null>} 解析失败返回 null（模板不注入玩家段）
 */
async function resolvePlayerIdentity(saveId) {
  if (!saveId) return null;
  try {
    const save = await models.UserSave.findById(saveId)
      .select('data.userCharacter')
      .lean();
    const uc = save?.data?.userCharacter;
    if (!uc || !uc.name) return null;
    return {
      name: String(uc.name),
      gender: uc.gender || 'unknown',
      hexagram: uc.hexagram
        || (uc.congenital?.hexagram && uc.congenital.hexagram.name)
        || ''
    };
  } catch (e) {
    Logger.warn('[ExpPromptSupport] 玩家身份解析失败（降级 null，不注入玩家段）:', e.message);
    return null;
  }
}

/**
 * 查询该角色近 N 日 layer=2 日珠 viewpoint（防重素材——「近日已写」段）
 * @param {Object} opts - { gameId, saveId, charId, beforeDay, n }
 * @returns {Promise<Array<{day:Number, viewpoint:String}>>} 按日序升序；无数据返回 []（不报错）
 */
async function queryRecentDayViewpoints({ gameId, saveId, charId, beforeDay, n = 5 }) {
  if (!gameId || !saveId || !charId) return [];
  try {
    const beads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'character', ownerId: charId,
      layer: 2,
      'spacetime.year': { $exists: true },
      'spacetime.month': { $exists: true },
      'spacetime.day': { $lt: beforeDay, $gte: 1 }
    })
      .sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1 })
      .limit(n)
      .select('spacetime subjectiveVersions')
      .lean();

    return beads
      .map(b => {
        const vp = b.subjectiveVersions?.[charId]?.viewpoint;
        return vp ? { day: b.spacetime?.day ?? null, viewpoint: vp } : null;
      })
      .filter(Boolean)
      .reverse(); // 升序（旧→新），模板按「第X日：」展示
  } catch (e) {
    Logger.warn('[ExpPromptSupport] 近 N 日视角查询失败（返回空，不阻塞凝练）:', e.message);
    return [];
  }
}

/**
 * 查询当日日珠 summary（事件骨架——日-A 模板【今日之事】段）
 * @param {Object} opts - { gameId, saveId, charId, year, month, day }
 * @returns {Promise<String>} 无日珠返回 ''（不报错）
 */
async function queryDaySummary({ gameId, saveId, charId, year, month, day }) {
  if (!gameId || !saveId || !charId || year == null || month == null || day == null) return '';
  try {
    const bead = await models.ChronicleV2.findOne({
      gameId, saveId,
      ownerType: 'character', ownerId: charId,
      layer: 2,
      'spacetime.year': year, 'spacetime.month': month, 'spacetime.day': day
    })
      .select('summary')
      .lean();
    return (bead && bead.summary) || '';
  } catch (e) {
    Logger.warn('[ExpPromptSupport] 当日 summary 查询失败（返回空，不阻塞凝练）:', e.message);
    return '';
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// ★★TD-20261228-EMERGENCE-DIRECTOR（Q3 甲 / Q4 甲）：真涌现视角凝练支持函数（只读·零新状态字段）
//   仅在契约 V2 开启时由 yaoReviewChain 调用；旧 `queryRecentDayViewpoints` 原函数一字不动（守 A 组逐字不变）。
// ══════════════════════════════════════════════════════════════════════════════

/**
 * 严格同月同年的「近日已写」查询（修旧函数只筛 day<beforeDay 不限年月导致的跨月/未来视角倒灌）。
 * @returns {Promise<Array<{day:Number, dateLabel:String, viewpoint:String}>>} 按日升序（旧→新）
 */
async function queryRecentDayViewpointsV2({ gameId, saveId, charId, year, month, beforeDay, n = 5 }) {
  if (!gameId || !saveId || !charId || year == null || month == null || beforeDay == null) return [];
  try {
    const beads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'character', ownerId: charId,
      layer: 2,
      'spacetime.year': year,
      'spacetime.month': month,
      'spacetime.day': { $gte: 1, $lt: beforeDay }
    })
      .sort({ 'spacetime.day': -1 })
      .limit(Math.max(1, Number(n) || 5))
      .select('spacetime subjectiveVersions')
      .lean();
    return beads
      .map(b => {
        const vp = b.subjectiveVersions?.[charId]?.viewpoint;
        if (!vp || !b.spacetime) return null;
        return { day: b.spacetime.day, dateLabel: `${month}月${b.spacetime.day}日`, viewpoint: vp };
      })
      .filter(Boolean)
      .reverse(); // 升序旧→新
  } catch (e) {
    Logger.warn('[ExpPromptSupport] V2 近日视角查询失败（返回空）:', e.message);
    return [];
  }
}

/**
 * 计算某日「是否真实涉及玩家接触」与「距上次与玩家真实接触的游戏日差」（Q4 甲：只读现算自 L1 珠）。
 * 口径：
 *   · 玩家消息（`source==='player'` 或 `ownerType` 为 player/playerCharacter）挂在 `threadId = char:<cid>` 且已过到达门（`arriveAtChen <= 当日末辰`）；
 *   · 对话/经历珠 `participants` 同时含本角色与玩家标识（`'player'` 或存档玩家 `characterId`），或有本角色的玩家发言 segment；
 *   · 间隔只取**严格早于今日**（游戏日轴 `< todayAxis`）的最近一条有效接触，按 `toGameDayAxis` 单一来源算差。
 */
async function computeDayPlayerContact({ gameId, saveId, charId, year, month, day, hourBeads = [], playerCharId = '' }) {
  const cid = String(charId || '');
  const emptyFact = () => ({ daysSince: null, lastDateLabel: '', lastSummary: '' });
  const empty = { hasPlayerDay: false, evidencePlayerName: '', contactFact: emptyFact(), faceFact: emptyFact(), voiceFact: emptyFact() };
  if (!saveId || !cid || year == null || month == null || day == null) return empty;
  try {
    const { ChronicleV2 } = require('../models');
    const { toGameDayAxis } = require('../config/time-hierarchy');
    const PA = require('./characterPositionAuthority');
    const threadId = `char:${cid}`;
    const pIds = new Set(['player', String(playerCharId || '')].filter(Boolean));
    const dayStartChen = PA.chenIndex({ year, month, day, hour: 0 });
    const dayEndChen = PA.chenIndex({ year, month, day, hour: 11 });
    const todayAxis = toGameDayAxis({ year, month, day });
    const gameIdFilter = gameId ? { gameId } : {};

    // ① 当日接触证据（查当日全部 eventType 对话/经历/传音候选，内存精确筛）
    const todayRows = await ChronicleV2.find({
      saveId, ...gameIdFilter,
      'spacetime.year': year, 'spacetime.month': month, 'spacetime.day': day,
      eventType: { $in: ['dialogue', 'experience', 'message'] }
    }).select('spacetime eventType ownerType ownerId source flesh summary participants vrc.dialogue_meta.segments messageMeta.threadId messageMeta.arriveAtChen').limit(200).lean(); // ★必须含 spacetime（漏选 ⇒ 下方 st.year 判据恒跳过，判例③-1）

    const namesCount = new Map();
    let hasPlayerDay = false;
    const isPlayerMsgArrived = (b) => {
      const mm = b.messageMeta || {};
      if (String(mm.threadId || '') !== threadId) return false;
      if (mm.channel === 'trace') return false;
      const ot = String(b.ownerType || '');
      const isPlayer = b.source === 'player' || ot === 'playerCharacter' || ot === 'player';
      const isHer = ot === 'character' && String(b.ownerId) === cid;
      if (!isPlayer && !isHer) return false;
      const arrive = Number(mm.arriveAtChen);
      return Number.isFinite(arrive) && arrive <= dayEndChen;
    };
    for (const b of todayRows || []) {
      const st = b.spacetime || {};
      if (st.year !== year || st.month !== month || st.day !== day) continue;
      if (b.eventType === 'message') {
        if (isPlayerMsgArrived(b)) hasPlayerDay = true;
        continue;
      }
      const parts = Array.isArray(b.participants) ? b.participants.map(String) : [];
      const segs = b.vrc?.dialogue_meta?.segments || [];
      const playerSegs = segs.filter(s => s && pIds.has(String(s.speakerId || '')));
      const herSegs = segs.filter(s => s && String(s.speakerId || '') === cid);
      const inParts = parts.includes(cid) && [...pIds].some(id => parts.includes(id));
      if ((inParts || (playerSegs.length && herSegs.length)) && b.eventType !== 'move') hasPlayerDay = true;
      for (const s of playerSegs) {
        const nm = String(s.speakerName || '').trim();
        if (nm) namesCount.set(nm, (namesCount.get(nm) || 0) + 1);
      }
    }
    let evidencePlayerName = '';
    let best = 0;
    for (const [nm, cnt] of namesCount) { if (cnt > best) { best = cnt; evidencePlayerName = nm; } }

    // ② 严格早于今日的历史接触（候选查询 + 内存精确轴过滤）
    // ★K-2 契约修正（2026-12-29 林婉真机实测抓获）：对话珠顶层 participants **只放 NPC、不放玩家**，
    //   玩家在 `vrc.dialogue_meta.segments`（speakerId='player'）。旧版用 `participants:{$in:pIds}` 过滤 ⇒
    //   117/119 颗当面 L1 对话珠在 Mongo 层即被筛光，接触锚只剩传音 ⇒ 久别后被昨日传音刷成「隔一日」。
    const priorRows = await ChronicleV2.find({
      saveId, ...gameIdFilter,
      'spacetime.year': { $gte: year - 1, $lte: year },
      $or: [
        { eventType: 'message', 'messageMeta.threadId': threadId },
        {
          eventType: { $in: ['dialogue', 'experience'] },
          $or: [
            { ownerType: 'character', ownerId: cid },
            { participants: cid },
            { participants: { $in: [...pIds] } },
            { 'vrc.dialogue_meta.segments.speakerId': { $in: [...pIds, 'player'] } }
          ]
        }
      ]
    }).select('eventType ownerType ownerId source flesh summary spacetime participants messageMeta.threadId messageMeta.arriveAtChen messageMeta.sentAtChen vrc.dialogue_meta.segments').sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1 }).limit(400).lean();

    // ★G1（2026-12-29 雷定音）：除整体 contactFact 外，分轨维护「上次当面见面」与「上次传音联络」，
    //   防「昨日传音刷新 contactFact」把「D0 当面告别」间隔压成隔一日。contactFact 原语义不变（additive）。
    let lastHit = null, lastFaceHit = null, lastVoiceHit = null;
    const pickNewer = (cur, next) => (!cur || next.axis > cur.axis || (next.axis === cur.axis && next.sent > cur.sent)) ? next : cur;
    for (const b of priorRows || []) {
      const st = b.spacetime || {};
      if (st.year == null || st.month == null || st.day == null) continue;
      const axis = toGameDayAxis(st);
      if (!(axis < todayAxis)) continue;   // 严格早于今日（不用今日消息污染间隔）
      let valid = false;
      const isVoice = b.eventType === 'message';
      if (isVoice) {
        if (String(b.messageMeta?.threadId || '') !== threadId) continue;
        if (b.messageMeta?.channel === 'trace') continue;
        const arrive = Number(b.messageMeta?.arriveAtChen);
        if (Number.isFinite(arrive) && Number.isFinite(dayStartChen)) valid = arrive <= PA.chenIndex({ year: st.year, month: st.month, day: st.day, hour: 11 });
      } else {
        const parts = Array.isArray(b.participants) ? b.participants.map(String) : [];
        const segs = Array.isArray(b.vrc?.dialogue_meta?.segments) ? b.vrc.dialogue_meta.segments : [];
        const playerSpoke = segs.some(s => s && (pIds.has(String(s.speakerId || '')) || String(s.speakerId || '') === 'player'));
        const playerInParts = [...pIds].some(id => parts.includes(id));
        const involvesHer = (String(b.ownerType) === 'character' && String(b.ownerId) === cid)
          || parts.includes(cid)
          || segs.some(s => s && String(s.speakerId || '') === cid);
        valid = involvesHer && (playerInParts || playerSpoke);
      }
      if (!valid) continue;
      const hit = { axis, st, sent: Number(b.messageMeta?.sentAtChen || 0), text: String(b.flesh || b.summary || '').replace(/\s+/g, ' ').trim().slice(0, 40) };
      lastHit = pickNewer(lastHit, hit);
      if (isVoice) lastVoiceHit = pickNewer(lastVoiceHit, hit);
      else lastFaceHit = pickNewer(lastFaceHit, hit);
    }
    const toFact = (h) => h
      ? { daysSince: Math.max(0, todayAxis - h.axis), lastDateLabel: `${h.st.month}月${h.st.day}日`, lastSummary: h.text }
      : emptyFact();
    return { hasPlayerDay, evidencePlayerName, contactFact: toFact(lastHit), faceFact: toFact(lastFaceHit), voiceFact: toFact(lastVoiceHit) };
  } catch (e) {
    Logger.warn('[ExpPromptSupport] 接触间隔计算失败（降级无接触事实）:', e.message);
    return empty;
  }
}

module.exports = {
  resolvePlayerIdentity,
  queryRecentDayViewpoints,
  queryDaySummary,
  queryRecentDayViewpointsV2,
  computeDayPlayerContact
};
