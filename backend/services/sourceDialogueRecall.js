/**
 * sourceDialogueRecall —— 问句关联「源对话原句回溯」与接触日历锚格式化
 * （跨期涌现轨迹实验精准补丁 · 依据 REPORT-20261228-EMERGENCE-TRAJECTORY 断链实证；
 *   2026-12-29 雷定音 G1/G2 精修：依据 REPORT-20261229-LINWAN-MARKER）
 *
 * 治的病：
 *   ① 时间锚错配：离别珠出窗后，演员拿最近触景/月珠的 `dist` 当离别天数（184 天报成「一个月零九天」）；
 *   ② 一次性暗号被高频重复触景稀释：玩家问骨哨时，模型只看得到近 10 天「摸哨磨痕」的重复 state_change 动作珠，
 *      看不到播种日赠哨对话里的「三声短哨 / 弓袋内袋 / 耗子叫」原句；
 *   ③ G1（林婉真机实证）：接触锚只给「上次任意接触」一个数，昨日传音会把上次见面刷成隔 1 天，再被
 *      「只以此处日历间隔为准」硬指令加固 ⇒ 问「当面告别隔几天」答「隔一日」。现拆成当面/传音两行锚；
 *   ④ G2（林婉真机实证）：长块尾 2 字切出「今天」「到今天」等泛词，召回昨日传音与无关旧句挤满名额。
 *      现禁切 2 字尾词、扩时间虚词停用词、近 7 天传音让位给传音专段、至少命中 ≥3 字实词或 ≥2 个词才入选。
 *
 * 解法（纯只读 · 零新状态字段 · 确定性可锚）：
 *   · 源回溯只查 `eventType: 'dialogue'` 与 ≥7 天的 `eventType: 'message'`（近 7 天传音由【近日/往日传音】专段负责），
 *     **排除 `state_change` 等重复触景动作**；无真实命中时返回空 `lines`（渲染侧已有非空判据，不出空壳）。
 *
 * 探针：调用方打 `精准补丁-感知锚`（try/catch）。
 */

'use strict';

/** 问句虚词/通用问法与时间泛词停用词（避免把「回来/多久/今天/当面」当物件检索词） */
const STOP_WORDS = [
  '我回来了', '回来了', '回来', '还在吗', '还在', '在吗', '走了', '大概', '多久', '多少',
  '记得', '什么', '怎么', '怎样', '时候', '时间', '那枚', '那个', '这件', '这个', '一枚', '一个',
  '了吗', '么', '吗', '呢', '的', '了', '我', '你', '他', '她', '是', '有', '没',
  // G2 补：时间/指代/问法泛词（切词前擦除，防尾词「今天」「当面」污染源池）
  '今天', '今日', '那天', '当天', '这一阵', '这一阵', '这几天', '这些天', '从今天', '到今天', '从那天',
  '当面', '几天', '几日', '几号', '初几', '哪天', '哪日', '多少天', '多少日', '隔了', '隔着', '到现在'
];

/** 2 字词黑名单：泛词不进 terms（保护「针囊」「骨哨」「银簪」等真实 2 字名词可单独命中） */
const GENERIC_EXACT = new Set(['今天', '今日', '那天', '当面', '几号', '几天', '时候', '什么', '东西', '多少', '日子', '时间', '说话', '的话', '到你', '跟他']);

/** 尾 3 字后缀黑名单（纯句式尾，不是物件/实义词） */
const GENERIC_TAILS = new Set(['到今天', '的时候', '说的话', '在哪里', '的东西', '这几日', '这些天']);

/** 从玩家问句提取检索关键词（去停用词；禁切 2 字泛尾；2~10 字中文/字母数字词段） */
function extractQueryTerms(playerMessage) {
  const sortedStops = [...STOP_WORDS].sort((a, b) => b.length - a.length);
  let cleaned = String(playerMessage || '');
  for (const w of sortedStops) cleaned = cleaned.split(w).join(' ');
  const blocks = cleaned.match(/[\u4e00-\u9fa5A-Za-z0-9]{2,10}/g) || [];
  const terms = new Set();
  for (const b of blocks) {
    if (b.length >= 2) terms.add(b);
    // 仅补尾 3 字（供「把狼骨哨递给你」这类长块尾部物件词如「骨哨」的三字组合召回），且非通用句式尾
    if (b.length > 3) {
      const tail3 = b.slice(-3);
      if (!GENERIC_TAILS.has(tail3) && !STOP_WORDS.includes(tail3)) terms.add(tail3);
    }
  }
  return [...terms].filter(t => !STOP_WORDS.includes(t) && !GENERIC_EXACT.has(t) && t.length >= 2).slice(0, 8);
}

/** 间隔人话换算（保留原「N 个游戏日（约 x 个月）」子串格式，PP-5 契约不破） */
function _approxSuffix(d) {
  if (d >= 330 && d <= 395) return '（约一年）';
  if (d >= 25) return `（约 ${Math.round(d / 30 * 10) / 10} 个月）`;
  return '';
}

/**
 * M2（主干治理总纲）：清洗源回溯展示文本——剥 `第N息`/`第N息（XX视角）` 机器壳，
 * 仅将说话人行首标签 `玩家:`/`玩家：` 归一为 `playerName`（不替换正文里的「玩家」普通词）。
 */
function _cleanSourceExcerpt(raw, playerName = '') {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  s = s.replace(/第\s*\d+\s*息(?:[（(][^）)]{0,20}视角[）)])?/g, ' ').replace(/\s+/g, ' ').trim();
  const pn = String(playerName || '').trim();
  if (pn) {
    s = s.replace(/(^|\s)玩家\s*(?=[:：])/g, (m, p1) => `${p1}${pn}`);
  }
  return s;
}

/** M2：按句末标点整句截断，避免硬切 maxLen 切出半截词；无合适句末时以省略号明示节选 */
function _truncateAtSentence(s, maxLen = 260) {
  const str = String(s || '').trim();
  if (str.length <= maxLen) return str;
  const head = str.slice(0, maxLen);
  const re = /[。！？!?…][」”’）)]?/g;
  let m, lastEnd = 0;
  while ((m = re.exec(head)) !== null) lastEnd = m.index + m[0].length;
  if (lastEnd >= 60) return head.slice(0, lastEnd);
  return head.trimEnd() + '…';
}

/** 计算接触日历锚文案（给演员/导演共用同一份硬事实：当面与传音分开给） */
async function buildPlayerContactAnchor({ saveId, characterId, gameId, gameTime, playerCharId = '', playerName = '' } = {}) {
  const noneRet = { text: '', daysSince: null };
  if (!saveId || !characterId || !gameTime || gameTime.year == null || gameTime.month == null || gameTime.day == null) {
    return noneRet;
  }
  const expSupport = require('./expPromptSupport');
  let effPlayerCharId = String(playerCharId || '');
  if (!effPlayerCharId) {
    try {
      const { UserSave } = require('../models');
      const sv = await UserSave.findById(saveId).select('data.userCharacter.characterId').lean();
      effPlayerCharId = String(sv?.data?.userCharacter?.characterId || '');
    } catch (_) { /* 降级 */ }
  }
  const ctx = await expSupport.computeDayPlayerContact({
    gameId, saveId, charId: String(characterId),
    year: Number(gameTime.year), month: Number(gameTime.month), day: Number(gameTime.day),
    hourBeads: [], playerCharId: effPlayerCharId
  });
  const cf = (ctx && ctx.contactFact) || { daysSince: null };
  const ff = (ctx && ctx.faceFact) || null;
  const vf = (ctx && ctx.voiceFact) || null;

  // ★M2（输入指称用名法）：指代玩家一律用玩家名（缺省性别中性的「玩家」），不再写死男性代词「他」
  const pDisp = String(playerName || '').trim() || '玩家';
  const spanText = (f, kindLabel) => {
    if (f && f.daysSince != null) {
      const d = f.daysSince;
      return f.lastDateLabel
        ? `上次${kindLabel}是在 ${f.lastDateLabel}，距今已隔 ${d} 个游戏日${_approxSuffix(d)}`
        : `上次${kindLabel}距今已隔 ${d} 个游戏日${_approxSuffix(d)}`;
    }
    return `此前没有与${pDisp}${kindLabel}的可考记录（不要编造从未发生的相见细节）`;
  };

  let body = '';
  if (ff || vf) {
    const fLine = spanText(ff, '当面见面');
    const vLine = spanText(vf, '传音联络');
    const dFace = ff && ff.daysSince != null ? ff.daysSince : null;
    body = `今天是 ${Number(gameTime.month)}月${Number(gameTime.day)}日。① ${fLine}；② ${vLine}。`
      + `用法规矩：${pDisp}问「多久没见 / 从当面告别到今天隔几天」，只按①当面间隔算；${pDisp}问「多久没联系 / 上次传音」，只按②传音间隔算。`
      + `先分清${pDisp}问的是哪件事，不要把上一次传音当成上一次见面，也不要拿近期摸物件、洗茶碗等日常珠的相对天数替代。`;
  } else {
    // 兼容旧调用方/mock 只给 contactFact 的形状（仍去掉一刀切绝对句，改用双口径判据说明）
    const base = cf.daysSince != null
      ? `上一次接触距今已隔 ${cf.daysSince} 个游戏日${_approxSuffix(cf.daysSince)}`
      : `此前没有与${pDisp}接触的可考记录`;
    body = `今天是 ${Number(gameTime.month)}月${Number(gameTime.day)}日。${base}。判时间先分清${pDisp}问的是「当面告别/多久没见」还是「上次联络/传音」，不要拿近期日常珠天数替代。`;
  }

  const text = `【时间日历硬锚·程序按接触珠计算】${body}`;
  return {
    text,
    daysSince: ff ? ff.daysSince : (cf.daysSince != null ? cf.daysSince : null),
    faceDaysSince: ff ? ff.daysSince : null,
    voiceDaysSince: vf ? vf.daysSince : null,
    raw: cf
  };
}

/** 问句源对话原句回溯（只查历史对话与 ≥7 天历史传音，不查重复触景动作与近 7 天传音） */
async function recallSourceDialogueByQuery({ saveId, characterId, gameId, playerMessage, gameTime, limit = 3, playerName = '' } = {}) {
  const cid = String(characterId || '');
  if (!saveId || !cid || !playerMessage) return { lines: [], matchedCount: 0 };
  const terms = extractQueryTerms(playerMessage);
  if (!terms.length) return { lines: [], matchedCount: 0, terms };

  const { ChronicleV2 } = require('../models');
  const { toGameDayAxis } = require('../config/time-hierarchy');
  const { HOUR_NAMES } = require('../utils/hour-name');
  const nowAxis = toGameDayAxis(gameTime);
  const gameIdFilter = gameId ? { gameId } : {};

  // 构造正则 OR（关键词转义防正则注入）
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(terms.map(esc).join('|'));
  const query = {
    saveId, ...gameIdFilter,
    // ★M2（根型 3 隔离侧门）：本段原句会同时注入思考层【旧事原话回溯】与导演【旧话溯源】，
    //   必须与主召回/来路同口径排除声明审计 taint（双键兼容，L-06 成法），杜绝前门隔离、侧窗放生。
    'metadata.tainted': { $ne: true },
    'metadata.claimsAudit.tainted': { $ne: true },
    $or: [
      { eventType: 'dialogue', ownerType: 'character', ownerId: cid, $or: [{ flesh: regex }, { summary: regex }] },
      { eventType: 'message', $or: [{ 'messageMeta.threadId': `char:${cid}` }], flesh: regex }
    ]
  };
  const rows = await ChronicleV2.find(query)
    .select('spacetime flesh summary eventType ownerType')
    .sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1 })
    .limit(120).lean();

  // 打分：先过「非泛词命中门」，再按长词命中种类加权 + 时间由新到旧
  const scored = [];
  for (const b of rows || []) {
    const st = b.spacetime || {};
    if (st.year == null || st.month == null || st.day == null) continue;
    const ax = toGameDayAxis({ year: st.year, month: st.month, day: st.day });
    if (ax > nowAxis) continue;
    // G2：近 7 天内的传音由【近日传音】/【往日传音】专段供给，不在源回溯里冒充「那天/旧告别」的原句
    if (b.eventType === 'message' && (nowAxis - ax) < 7) continue;
    const txt = String(b.flesh || b.summary || '').replace(/\s+/g, ' ').trim();
    if (!txt) continue;
    const matched = terms.filter(t => txt.includes(t));
    const maxLen = matched.reduce((m, t) => Math.max(m, t.length), 0);
    // terms 已在出口剔除泛词 ⇒ 命中任一干净实词即可入选（2 字物件名如「针囊」同样有效）
    if (matched.length < 1) continue;
    const score = matched.reduce((s, t) => s + t.length * 2, 0) + maxLen;
    scored.push({ b, ax, score, txt, st });
  }
  scored.sort((a, b) => (b.score - a.score) || (b.ax - a.ax));

  // 按内容近似去重（取前 limit 条不同原文）
  const seenHeads = new Set();
  const picked = [];
  for (const item of scored) {
    const head = item.txt.slice(0, 30);
    if (seenHeads.has(head)) continue;
    seenHeads.add(head);
    const hourTxt = HOUR_NAMES[item.st.hour] || '';
    // ★M2：仅在展示渲染层做剥机器壳 + 说话人标签真名化 + 整句截断（检索与打分仍用未改原文 txt，零行为偏移）
    const cleanTxt = _truncateAtSentence(_cleanSourceExcerpt(item.txt, playerName), 260);
    picked.push(`  · [${item.st.month}月${item.st.day}日${hourTxt ? '·' + hourTxt : ''}] ${cleanTxt}`);
    if (picked.length >= limit) break;
  }
  return { lines: picked, matchedCount: picked.length, terms };
}

module.exports = {
  extractQueryTerms, buildPlayerContactAnchor, recallSourceDialogueByQuery,
  _cleanSourceExcerpt, _truncateAtSentence
};
