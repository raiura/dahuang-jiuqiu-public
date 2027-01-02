/**
 * voiceWorkingMemory —— 当日工作记忆段【近日传音】**唯一 builder**（三面共享）
 * （`TD-20261115-VOICE-WM` · dingyined 2026-11-15 · 令 §3.1 + §三之补）
 *
 * ── 要治的病（令 §一）─────────────────────────────────────────────────────
 *   对话链的【她的记忆】= 长期记忆长廊，只收 `layer≥2 ‖ isMemory ‖ 共振`
 *   （`SubjectiveSensingService.js:387`·一字不动）；传音珠恒 `layer:1` ⇒ **当日传音全被挡**
 *   ⇒ 「我这就去寻你」她自己不记得（9856 实测「她记不得自己说的话」）。
 *   ⇒ 本段**另开一段**（工作记忆·不进长廊），不是放宽长廊门槛（令 §二 红线 1）。
 *
 * ── 三面共享纪律（令 §3.2 末）─────────────────────────────────────────────
 *   ★独白面 / 导演面 / 标准面**共用本 builder**；★**不许任何一面自己写查询**
 *   （N66 同族病：同一逻辑多处实现）。照 `memoryGalleryFormatter.js` 三面共享先例。
 *   ★N=6 试桩值**只在本文件一处**（令 §六-5：N 不许写死在三个面）。
 *
 * ── 判据（令 §3.1 钉死 · 实读自 `messageBeadService.js:480-535`）────────────
 *   取数：`ChronicleV2.find({ saveId, eventType:'message', 'messageMeta.threadId': `char:${cid}` })`
 *         `.sort({ 'messageMeta.sentAtChen': 1, _id: 1 })`
 *   方向闸（R-11）：`ownerType==='character' && ownerId===cid` ⇒ 她发；
 *         `ownerType` 为 `'playerCharacter'/'player'` ⇒ 你发；其余 ownerType **跳过**。
 *   到达门（令 §二-2）：你发 ⇒ 须 `messageMeta.arriveAtChen <= nowChen`；她发 ⇒ 直通（发信人即知）。
 *         `nowChen` = `characterPositionAuthority.chenIndex(gameTime)`（唯一权威·`:54`）。
 *   降级（R-1）：`nowChen` 为 null ⇒ **返回 null 且不落针**（无态不记；不许 null 当 0、不许 null 直通）。
 *   当日：只取 `spacetime.year/month/day` 与 gameTime 相同者（昨日以前交给步② L2 兜底）。
 *   条数：末 N 条（`WM_MESSAGE_LIMIT`，可用 `process.env.VOICE_WM_LIMIT` 覆盖——锚 WM-2 反事实靠它）。
 *   内容：取 `flesh`（传音是短信，非 40 字 summary）；单行超 80 字截断（防爆行）。
 *   渲染：段头 + 条目 `  · ` 前缀（R-7 防串计，**禁** `  - [`——那是长廊帧数审计口径）。
 *
 * ── 探针（R-9 · 总纲 §4.1）────────────────────────────────────────────────
 *   出口针 `传音-工作记忆`：带 `面=<face> 线=char:<cid> 命中=N 未到闸=M 档=<saveId尾8>`；
 *   **无命中不落针**（条件针·无态不记）；probe 调用必须 try/catch（埋点不许成为故障源）。
 *   渲染针 `传音-工作记忆-渲染` 由三面组装点各自打（不在这里）。
 *
 * @module services/voiceWorkingMemory
 */

'use strict';

const { HOUR_NAMES } = require('../utils/hour-name');
const PositionAuthority = require('./characterPositionAuthority');

/** ★N=6 试桩值（令 §二-3 · 一处常量；实测后调——只许在本文件改） */
const WM_MESSAGE_LIMIT = 12;   // ★2026-11-15 雷裁：「N=6 定值；可以大胆的放宽到12甚至24；当然也可以交给用户来设置」——定 12（用户设置挂账 G-6·须过 aicfg 分层判定）

/** 单行内容上限（令 §3.1：单行超 80 字截断·防爆行） */
const WM_LINE_MAX_CHARS = 80;

/**
 * 生效条数上限：显式 `limit` 参 > `VOICE_WM_LIMIT` 环境变量 > 缺省常量。
 * （`VOICE_WM_LIMIT=0` ⇒ 0 ⇒ 返回 null——锚 WM-2 反事实的拉绳）
 */
function _resolveLimit(limit) {
  if (Number.isFinite(limit)) return Math.max(0, Math.floor(limit));
  const raw = process.env.VOICE_WM_LIMIT;
  if (raw !== undefined && raw !== '') {
    const env = Number(raw);
    if (Number.isFinite(env)) return Math.max(0, Math.floor(env));
  }
  return WM_MESSAGE_LIMIT;
}

/** 取单行内容：换行归一为空格（条目是单行），超 80 字截断（防爆行·令 §3.1） */
function _oneLine(flesh) {
  let s = String(flesh || '').replace(/\s+/g, ' ').trim();
  if (s.length > WM_LINE_MAX_CHARS) s = s.slice(0, WM_LINE_MAX_CHARS);
  return s;
}

/**
 * 构建当日工作记忆段【近日传音】。
 * @param {Object} p
 * @param {String} p.saveId
 * @param {String} p.characterId - 当前对话的她（多人场景只取主对话人一线·令 §3.1 段尾）
 * @param {Object|null} p.gameTime - 当前游戏时刻（缺 ⇒ R-1 降级：返回 null 且不落针）
 * @param {String} [p.face] - 面标（独白/剧本师/标准）——出口针必带（R-9）
 * @param {Number} [p.limit] - 条数上限（缺省 WM_MESSAGE_LIMIT；VOICE_WM_LIMIT 可覆盖）
 * @returns {Promise<{section:String, lines:String[], count:Number}|null>} 空 ⇒ 调用面不写段（不写空壳）
 */
async function buildVoiceWorkingMemory({ saveId, characterId, gameTime, face = '', limit, labels = null }) {
  const cid = String(characterId || '');
  if (!saveId || !cid) return null;                       // 缺参 ⇒ 无态不记（不落针）
  const nowChen = PositionAuthority.chenIndex(gameTime);
  if (nowChen == null) return null;                       // ★R-1：不落段、不落针（不许 null 当 0/直通）
  const effLimit = _resolveLimit(limit);
  if (effLimit <= 0) return null;                         // ★WM-2 反事实：N=0 ⇒ null（不落针）

  const { ChronicleV2 } = require('../models');
  const rows = await ChronicleV2.find({
    saveId,
    eventType: 'message',
    'messageMeta.threadId': `char:${cid}`                 // ★会话线两端共享（0d53166e 甲已用此判据）
  }).sort({ 'messageMeta.sentAtChen': 1, _id: 1 }).lean();

  const gY = gameTime?.year;
  const gM = gameTime?.month;
  const gD = gameTime?.day;
  const kept = [];
  let notArrived = 0;                                     // 未到闸计数（针用）
  for (const b of rows) {
    // ★方向闸（R-11）：只许按 ownerType 判向——禁用 ownerId===cid 判「你发」
    const ot = String(b.ownerType || '');
    let direction = null;
    if (ot === 'character' && String(b.ownerId) === cid) direction = '她';
    else if (ot === 'playerCharacter' || ot === 'player') direction = '你';
    else continue;                                        // 其余 ownerType 跳过
    // ★到达门（令 §二-2）：你发 ⇒ 须 arriveAtChen <= nowChen；她发 ⇒ 直通（发信人即知）
    if (direction === '你') {
      const arrive = Number(b.messageMeta?.arriveAtChen);
      if (!Number.isFinite(arrive) || arrive > nowChen) { notArrived += 1; continue; }
    }
    // ★只取当日（spacetime.year/month/day 与 gameTime 相同；昨日以前交给步②）
    const st = b.spacetime || {};
    if (st.year !== gY || st.month !== gM || st.day !== gD) continue;
    kept.push({ bead: b, direction });
  }
  if (!kept.length) return null;                          // ★无命中不落针（条件针·无态不记）

  const tail = kept.slice(-effLimit);                     // 末 N 条（按时辰升序取尾）
  // ★S1（2026-12-31 雷定音「输入指称用名法」）：labels 仅由独白面传入（{charName, playerName}），
  //   把数据行标签换成名字；缺省 null 时逐字保持旧「你/她」（导演/标准/决断零改动）。
  //   direction 内部仍用 '她'/'你' 供上方到达门判定，仅渲染层换显示名。
  const useNames = !!(labels && String(labels.charName || '').trim() && String(labels.playerName || '').trim());
  const charLbl = useNames ? String(labels.charName).trim() : '她';
  const playerLbl = useNames ? String(labels.playerName).trim() : '你';
  // ★渲染：新的在前（段头自陈）——条目 `  · ` 前缀（R-7 防串计，禁 `  - [`）
  const lines = tail.slice().reverse().map(({ bead, direction }) => {
    const st = bead.spacetime || {};
    const hourName = st.hourName || HOUR_NAMES[st.hour] || '某时';
    const lbl = direction === '她' ? charLbl : playerLbl;
    return `  · ${hourName} ${lbl}：${_oneLine(bead.flesh)}`;
  });
  const section = useNames
    ? `【近日传音】—— ${charLbl}与${playerLbl}今天的传音往来（新的在前）`
    : '【近日传音】—— 今天你与她的传音往来（新的在前）';

  // ★出口针（R-9）：面=<> 线=char:<cid> 命中=N 未到闸=M 档=<saveId尾8>；埋点必须 try/catch
  try {
    require('../utils/probeLogger').probe(
      '传音-工作记忆',
      `面=${face || '-'} 线=char:${cid} 命中=${tail.length} 未到闸=${notArrived} 档=${String(saveId).slice(-8)}`
    );
  } catch (_) { /* 埋点静默·不阻塞主链 */ }

  return { section, lines, count: tail.length };
}

module.exports = { buildVoiceWorkingMemory, WM_MESSAGE_LIMIT };
