/**
 * voiceDayDigest —— 跨日传音日结段【往日传音】**唯一只读 builder**
 * （`TD-20261228-VOICE-TIMESEQ` · DESIGN-20261228-VOICE-TIMESEQ · 雷 2026-12-28 定音 Q1丙/Q4乙 一批到终态）
 *
 * ── 为什么要有它 ──────────────────────────────────────────────────────────
 *   判官面原有【她知道的】「听说」旁路：直捞 `toId=她` 最近 6 条 L1 传音原珠（无时间窗、无到达门、
 *   丢 `spacetime` 标签、不滤 `condensedTo`），导致 67 天前的「殿下也在行辕」被当成当下（3516 银蕊实测）。
 *   而传音步②已有日凝练专槽 `metadata.messageCondensed`，却有两处缺口：
 *     ① `keyLine` 只取她说的，玩家告诉她的关键事实只剩 `yourCount` 计数（本批 P1 已补对称 `yourKeyLine`）；
 *     ② 判官面 0 消费该专槽，且受日珠召回窗/漏凝影响。
 *
 * ── 与当日 WM（voiceWorkingMemory）的边界（互补零重叠）────────────────────────
 *   · 当日（`dist === 0`）原话 ⇒ 仍由 `【近日传音】`（WM）承担，本 builder **不取 `dist=0`**。
 *   · 跨日（`1 <= dist <= days`，默认 days=8 对齐长廊 `dayBeadMaxDistance`）⇒ 由本段按日给日结。
 *
 * ── 取数纪律 ──────────────────────────────────────────────────────────────
 *   · 已凝且带 `yourKeyLine` 键（新槽）⇒ 直接读日珠 `metadata.messageCondensed`（与长廊同一份数据，不分叉）；
 *   · 未凝日 / 漏凝日 / 旧槽（无 `yourKeyLine` 键）⇒ 调 `consolidationEngine._condenseMessageBeads`
 *     **只读现算**（纯读+规则压缩，不写库、不改 `condensedTo`、不入队）。
 *   · 方向闸与到达门：与 WM / `_condenseMessageBeads` 完全同口径。
 *   · 时间轴：`config/time-hierarchy.toGameDayAxis`（判例㉑ 单一来源）；无 `gameTime` 或 `nowChen` ⇒ R-1 降级返回 null。
 *   · 上限：`maxDays=5` 个有往来日（新的在前）；无命中返回 `null` 且不写空壳。
 *
 * ── 探针 ──────────────────────────────────────────────────────────────────
 *   出口针 `传音-往日结`（仅产出非空时打，try/catch）：
 *   `面=<face> 线=char:<cid> 日数=<n> 库槽=<s> 现算=<r> 窗日=<d>`
 *
 * @module services/voiceDayDigest
 */

'use strict';

const { toGameDayAxis, TIME_HIERARCHY } = require('../config/time-hierarchy');
const PositionAuthority = require('./characterPositionAuthority');

/** 默认跨日窗口（游戏日·不含当日）：对齐长廊日珠窗 `dayBeadMaxDistance` */
const DEFAULT_VOICE_DAY_WINDOW = 8;
/** 默认最多呈现的有往来日数（防爆行） */
const DEFAULT_VOICE_DAY_MAX_DAYS = 5;

function _dayKeyOf(st) {
  return `${Number(st.year)}-${Number(st.month)}-${Number(st.day)}`;
}

/**
 * 构建跨日传音日结段【往日传音】。
 * @param {Object} p
 * @param {String} p.saveId
 * @param {String} p.characterId
 * @param {Object|null} p.gameTime - 当前游戏时刻
 * @param {String} [p.gameId] - 游戏 ID（缺则从消息/日珠带出值补）
 * @param {String} [p.face] - 面标（判官/独白…）
 * @param {Number} [p.days] - 窗口天数（缺省 8；<=0 ⇒ 反事实拉绳，返回 null 不打针）
 * @param {Number} [p.maxDays] - 最多日数（缺省 5）
 * @param {Object} [p._seams] - 测试注入缝 `{ queryMessages, queryDayBeads, condenseDay }`（生产不传）
 */
async function buildVoiceDayDigest({ saveId, characterId, gameTime, gameId = '', face = '', days = DEFAULT_VOICE_DAY_WINDOW, maxDays = DEFAULT_VOICE_DAY_MAX_DAYS, _seams = null, labels = null } = {}) {
  const cid = String(characterId || '');
  if (!saveId || !cid) return null;
  const effDays = Number(days);
  if (!Number.isFinite(effDays) || effDays <= 0) return null;   // 反事实拉绳：窗宽<=0 ⇒ 不出段、不落针
  if (!gameTime || gameTime.year == null || gameTime.month == null || gameTime.day == null) return null;

  const nowChen = PositionAuthority.chenIndex(gameTime);
  if (nowChen == null) {
    try {
      require('../utils/probeLogger').probe('传音-往日结', `降级（无时钟辰值 ⇒ 不出段）角色=${cid}`);
    } catch (_) { /* 埋点静默 */ }
    return null;                                               // R-1：无态不冒充
  }

  const threadId = `char:${cid}`;
  const shichenPerDay = TIME_HIERARCHY.HOUR_PER_DAY || 12;
  const nowAxis = toGameDayAxis(gameTime);

  const seams = (_seams && typeof _seams === 'object') ? _seams : {};

  // ① 取窗口内候选消息（按发出辰有界扫描，精确日窗与到达门在内存判）
  const queryMessages = typeof seams.queryMessages === 'function'
    ? seams.queryMessages
    : async () => {
      const { ChronicleV2 } = require('../models');
      return ChronicleV2.find({
        saveId,
        eventType: 'message',
        'messageMeta.threadId': threadId,
        'messageMeta.sentAtChen': { $gte: nowChen - (effDays + 2) * shichenPerDay, $lte: nowChen }
      }).sort({ 'messageMeta.sentAtChen': 1, _id: 1 })
        .select('spacetime ownerType ownerId gameId messageMeta.sentAtChen messageMeta.arriveAtChen messageMeta.threadId')
        .lean();
    };
  const rows = (await queryMessages()) || [];

  // ② 按精确游戏日聚合「有有效往来（过方向闸+到达门）」的非当日日期
  const activeByKey = new Map();
  let resolvedGameId = String(gameId || '');
  for (const b of rows) {
    if (!b || String(b.eventType || 'message') !== 'message') continue;
    const st = b.spacetime || {};
    if (st.year == null || st.month == null || st.day == null) continue;
    const dist = nowAxis - toGameDayAxis(st);
    if (!(dist >= 1 && dist <= effDays)) continue;             // 排除今日（归 WM）与超窗旧日

    const ot = String(b.ownerType || '');
    if (ot === 'character' && String(b.ownerId) === cid) {
      // 她发：直通（发信人即知）
    } else if (ot === 'playerCharacter' || ot === 'player') {
      const arrive = Number(b.messageMeta && b.messageMeta.arriveAtChen);
      if (!Number.isFinite(arrive) || arrive > nowChen) continue; // 到达门：未达不算
    } else {
      continue;                                                // 其余 ownerType 跳过（与 WM/coreChain 同律）
    }

    if (!resolvedGameId && b.gameId) resolvedGameId = String(b.gameId);
    const k = _dayKeyOf(st);
    if (!activeByKey.has(k)) {
      activeByKey.set(k, { year: Number(st.year), month: Number(st.month), day: Number(st.day), dist: Math.round(dist), axis: toGameDayAxis(st) });
    }
  }

  const activeDays = [...activeByKey.values()]
    .sort((a, b) => b.axis - a.axis)
    .slice(0, Math.max(1, Math.floor(Number(maxDays) || DEFAULT_VOICE_DAY_MAX_DAYS)));
  if (!activeDays.length) return null;                         // 无命中不落针、不出空壳

  // ③ 批量查对应日珠的 `messageCondensed` 专槽
  const queryDayBeads = typeof seams.queryDayBeads === 'function'
    ? seams.queryDayBeads
    : async () => {
      const { ChronicleV2 } = require('../models');
      return ChronicleV2.find({
        saveId,
        ownerType: 'character',
        ownerId: cid,
        layer: 2,
        $or: activeDays.map(d => ({ 'spacetime.year': d.year, 'spacetime.month': d.month, 'spacetime.day': d.day })),
        'metadata.messageCondensed.threads.threadId': threadId
      }).select('spacetime gameId metadata.messageCondensed').lean();
    };
  const dayBeads = (await queryDayBeads()) || [];
  const storeThreadByKey = new Map();
  for (const db of dayBeads) {
    if (!db || !db.spacetime) continue;
    if (!resolvedGameId && db.gameId) resolvedGameId = String(db.gameId);
    const k = _dayKeyOf(db.spacetime);
    if (!activeByKey.has(k)) continue;
    const threads = (db.metadata && db.metadata.messageCondensed && db.metadata.messageCondensed.threads) || [];
    const t = (Array.isArray(threads) ? threads : []).find(x => x && String(x.threadId) === threadId);
    if (t) storeThreadByKey.set(k, t);
  }

  // ④ 取每日专槽：新槽直读；旧槽/无槽只读现算（不写库）
  const { relTimeLabel } = require('./memoryGalleryFormatter');
  const condenseDay = typeof seams.condenseDay === 'function'
    ? seams.condenseDay
    : async ({ year, month, day }) => {
      const engine = require('./consolidationEngine');
      // 玩家名在单次调用内由现算自身读（maxDays<=5 有界）；复用 coreChain 同一压缩器与到达门
      return engine._condenseMessageBeads({ saveId, gameId: resolvedGameId || gameId || '', ownerId: cid, year, month, day, scope: 'day' });
    };

  // ★S1（2026-12-31 雷定音「输入指称用名法」）：仅独白面传 labels；缺省逐字保持旧「你/她」。
  const useNames = !!(labels && String(labels.charName || '').trim() && String(labels.playerName || '').trim());
  const charLbl = useNames ? String(labels.charName).trim() : '她';
  const playerLbl = useNames ? String(labels.playerName).trim() : '你';

  let fromStore = 0;
  let recomputed = 0;
  const lines = [];
  for (const d of activeDays) {
    const k = _dayKeyOf(d);
    const storeT = storeThreadByKey.get(k) || null;
    let t = null;
    if (storeT && Object.prototype.hasOwnProperty.call(storeT, 'yourKeyLine')) {
      t = storeT;
      fromStore += 1;
    } else {
      try {
        const res = await condenseDay({ year: d.year, month: d.month, day: d.day });
        const rt = res && Array.isArray(res.threads)
          ? res.threads.find(x => x && String(x.threadId) === threadId) || null
          : null;
        t = rt || storeT || null;                              // 现算兜底失败 ⇒ 回落既有库槽（若有）
        if (rt) recomputed += 1;
      } catch (_) {
        t = storeT || null;                                    // 单日现算异常不拖垮整段
      }
    }
    if (!t) continue;

    const herCount = Number(t.herCount) || 0;
    const yourCount = Number(t.yourCount) || 0;
    const kl = t.keyLine;
    const ykl = t.yourKeyLine;
    const yourPart = (ykl && ykl.text) ? `${playerLbl}${yourCount}条·末句「${ykl.text}」` : (yourCount > 0 ? `${playerLbl}${yourCount}条` : '');
    const herPart = (kl && kl.text) ? `${charLbl}${herCount}条·要紧句「${kl.text}」` : (herCount > 0 ? `${charLbl}${herCount}条` : '');
    const sides = [yourPart, herPart].filter(Boolean);
    if (!sides.length) continue;

    const relLabel = relTimeLabel(d.dist).slice(1, -1);        // 昨日 / 前日 / N日前
    lines.push(`  · ${d.month}月${d.day}日（${relLabel}）：${sides.join('；')}`);
  }

  if (!lines.length) return null;
  const section = useNames
    ? `【往日传音】—— 过去几天${charLbl}与${playerLbl}的传音日结（新的在前）`
    : '【往日传音】—— 过去几天你与她的传音日结（新的在前）';

  try {
    require('../utils/probeLogger').probe(
      '传音-往日结',
      `面=${face || '-'} 线=${threadId} 日数=${lines.length} 库槽=${fromStore} 现算=${recomputed} 窗日=${effDays}`
    );
  } catch (_) { /* 埋点静默·永不阻塞 */ }

  return { section, lines, count: lines.length };
}

module.exports = {
  buildVoiceDayDigest,
  DEFAULT_VOICE_DAY_WINDOW,
  DEFAULT_VOICE_DAY_MAX_DAYS
};
