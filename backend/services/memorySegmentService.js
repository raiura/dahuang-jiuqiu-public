/**
 * memorySegmentService — 「她记得的事」长程记忆段（MEMORY-SEG P2 · 2026-12-13）
 *
 * ── 令源（不重述，照做）──────────────────────────────────────────────────────────
 *   · 施工令：`docs/世录/施工令/TD-20261213-MEMORY-SEG-P2_她记得的事_施工令.md`（M-1~M-9）
 *   · 设计稿：`docs/世录/施工令/DESIGN-20261213-MEMORY-SEG_她记得的事_设计稿.md`
 *     **§十六 Q1~Q10 定音 + §十七 P1 三阻塞裁决是权威**；§二~§十一 是形状与判据；§九 A-1~A-12。
 *   · P1 锁位：`docs/运志/INV-20261213-MEMORY-SEG-P1_锁位.md`（池 17 / 扫描池 341 / 落点重钉）
 *   · INV：`docs/运志/INV-20261213-RECALL-FIRSTMEET_初见珠未召回普查.md`（长程无路：limit(96) + 18 日窗）
 *
 * ── 一句话 ─────────────────────────────────────────────────────────────────────
 *   给「她自己的经历珠」开一条**长程只读路**：每角色 ≤2 颗（1 锚 + 1 应景）、锚 100 / 应景 80 字、
 *   句边界不切半句、退化用 summary；以嵌套块 `她记得的事：` 挂在两链「她的记忆」之后；
 *   序章段在场 ⇒ 布尔抑制 opening 类锚（接棒而非叠加）。
 *
 * ── 边界（本模块只做这些）──────────────────────────────────────────────────────
 *   · **只读**：不写珠、不改 Schema、不改窗口/scanLimit/凝练链/开场读口（G-3）；
 *   · **不产出位置/在场字段**：本段只往 prompt 加文本（§六末「记得 ≠ 在此」硬保证）；
 *   · **只消费** `layer === 1 ∧ eventType === 'experience'`（§二.2 显式声明：其余形态各有既有读口，本段不接）；
 *   · **不拿 `condensedTo` 当排除键**（§二.3 坑①：初见珠已被日凝练吃掉，按字面排除正好丢掉锚点）。
 *
 * ── 开关（会典 80 §八.10 §三-5「只改预设/常量」）────────────────────────────────
 *   · 能力住**代码常量** `MEMORY_SEG_ENABLED`（一行回滚）；
 *   · env 只作 **kill switch**：`MEMORY_SEG_KILL=1/true/on/yes` ⇒ 强制关；
 *   · **禁 env 可开**（env 不参与"开"的判定）；`MEMORY_SEG_KILL` 已登记进 `.env.example`。
 *
 * @module services/memorySegmentService
 */

'use strict';

const models = require('../models');
const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');

// ═══════════════════════════════════════════════════════════════════════════════
// 一 开关（常量 + env 只关）
// ═══════════════════════════════════════════════════════════════════════════════

/** 能力常量（**一行回滚**：改 false 即回改前；A-11 回滚锚） */
const MEMORY_SEG_ENABLED = true;

/** 运维 kill switch 名（存在即关：可强制关、**不可强制开**） */
const MEMORY_SEG_KILL_ENV = 'MEMORY_SEG_KILL';

/** kill 判定：只认"开语义"四值；其余（空/0/off）⇒ 不杀 */
function isKilledByEnv() {
  const v = String(process.env[MEMORY_SEG_KILL_ENV] == null ? '' : process.env[MEMORY_SEG_KILL_ENV]).trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

/** 段是否启用：常量 on ∧ env 未 kill */
function isEnabled() {
  return MEMORY_SEG_ENABLED === true && !isKilledByEnv();
}

/**
 * 启动自报（会典 80 §八.10 §五之补④「可见性」：启动日志 `[MemorySeg] 段=on/off kill=0/1`）
 *
 * ★微补正（P3 后 · lead 2026-12-13）：原实现是**模块加载即打**——但「被 require」≠「服务器启动」
 *   （测试/脚本/旁路 require 都会冒充启动自报）；且 `server.js` 未接线 ⇒ 重启日志里根本没这行（自报不实）。
 *   现改为**导出函数**，由 `server.js` 在 `app.listen` 成功回调里（与 `[DialogueScope]` 同一处）显式调用。
 *   失败静默：自报不是业务。
 */
function logBoot() {
  try {
    Logger.info(`[MemorySeg] 段=${isEnabled() ? 'on' : 'off'} kill=${isKilledByEnv() ? 1 : 0}`);
  } catch (_) { /* 自报失败不阻塞 */ }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 二 参数（全部集中一处：§十一.1「一次改一处」）
// ═══════════════════════════════════════════════════════════════════════════════

/** 颗数/角色（Q-4：2 = 1 锚 + 1 应景） */
const MAX_BEADS = 2;
/** 锚单颗正文上限（Q-2：100；91 是完整引语最小值，100 只留余量不增加正文） */
const ANCHOR_MAX = 100;
/** 应景单颗正文上限（Q-2：80 = Q-C M1 同值） */
const OTHER_MAX = 80;
/** 每角色正文合计上限（100+80） */
const CHAR_BUDGET = 180;
/** 整 prompt 跨角色上限（5 人最坏 1070 太大；480 ≈ 2 人满额 + 余量，超出按在场序先到先得） */
const PROMPT_BUDGET = 480;
/** 一次查询候选上限（§三.3② `.limit(40)`） */
const POOL_LIMIT = 40;
/** 时间衰减 τ（游戏日；与预算无关） */
const RECENCY_TAU = 180;
/** S55 扫描截断针开关（§8.3：一个常量关掉即回到现状） */
const SCAN_TRUNC_PROBE_ENABLED = true;

/** 段头（Q-1：嵌套行内块，非顶层段；2026-12-25 P1 去代词化，归属由外层角色块/`角色：`行承载） */
const SECTION_TITLE = '  记得的事：';
/** 框架行（Q-5：要。时间框架，不是行为规训） */
const FRAMEWORK_LINE = '（旧事，非此刻）';
/** 抑制原因字符串（P-3 针用） */
const SUPPRESS_REASON = '序章段在场';
/** Q-7：写入共享对话珠的 entryId 上限（§8.5「只 id，不存正文，≤12，跨轮并集」） */
const MAX_ANCHOR_IDS_FOR_WRITE = 12;

// ── ★★P4b 补正（设计稿 §十八 P-1 · 2026-12-13 · 场景保真）：地点前缀 ──
/** 地点前缀上限（`在<sceneName>，` **整体** ≤8 字；超限 ⇒ 不前缀、不猜、不截名） */
const PLACE_PREFIX_MAX = 8;
/** 既有 sceneName 解析口的"未命中回退值"（必须排除：**不许把「某处」写进条目**） */
const SCENE_NAME_FALLBACK = '某处';

/**
 * 珠的**发生地** sceneId（既有字段优先级；不新造字段/读口）。
 *   ① `spacetime.sceneId`（事件珠的发生地轴——首选）；
 *   ② `metadata.opening.startSceneId`（★初见/开场珠：真库实测 `spacetime` 里**没有** sceneId，
 *      发生地只存在于开场账本的 `startSceneId`——不取这一层，本补正对 P4b 那颗珠等于白做）。
 * 二者皆空 ⇒ `''`（⇒ 不前缀、不猜）。
 */
function sceneIdOfBead(bead) {
  const sp = (bead && bead.spacetime) || {};
  const fromSpacetime = String(sp.sceneId == null ? '' : sp.sceneId).trim();
  if (fromSpacetime) return fromSpacetime;
  const opening = bead && bead.metadata && bead.metadata.opening;
  const fromOpening = String((opening && opening.startSceneId) == null ? '' : opening.startSceneId).trim();
  return fromOpening || '';
}

/**
 * sceneName → 地点前缀 `在<name>，`（纯函数·A-13/A-14 判定本体）。
 * ★空/回退值「某处」⇒ `''`（**不前缀、不猜**）；整体 >8 字 ⇒ `''`（不截名——截名=编造地点）。
 */
function buildPlacePrefix(sceneName) {
  const name = String(sceneName == null ? '' : sceneName).trim();
  if (!name || name === SCENE_NAME_FALLBACK) return '';
  const prefix = `在${name}，`;
  return Array.from(prefix).length <= PLACE_PREFIX_MAX ? prefix : '';
}

/**
 * 批量反查 sceneName（**复用既有唯一解析口** `services/sceneNameResolver`，不新造读口）。
 * ★失败/无命中 ⇒ 空 Map（不抛、不猜）；`warm` 只返回**命中**的键（未命中键不在 Map 里）。
 */
async function resolveSceneNames(gameId, sceneIds) {
  try {
    const ids = Array.from(new Set((Array.isArray(sceneIds) ? sceneIds : [])
      .map((x) => String(x == null ? '' : x).trim())
      .filter(Boolean)));
    if (!ids.length) return new Map();
    // eslint-disable-next-line global-require
    const SceneNameResolver = require('./sceneNameResolver');
    const map = await SceneNameResolver.warm(gameId, ids);
    return map instanceof Map ? map : new Map();
  } catch (_) {
    return new Map();
  }
}

/** 锚点珠（`metadata.opening`）的实例键（P-3 针「实例=」用） */
function openingInstanceIdOf(bead) {
  const op = bead && bead.metadata && bead.metadata.opening;
  if (!op || typeof op !== 'object') return '';
  return String(op.instanceId || op.key || '').trim();
}

// ═══════════════════════════════════════════════════════════════════════════════
// 三 时间轴（判例㉑：同一语义只一处——复用 recallByTimeWindow 的 _internals）
//   为什么懒 require：recallByTimeWindow 顶层 require 本模块（取 S55 常量 + 选区），
//   本模块顶层反向 require 会拿到半成品 exports ⇒ 只在**函数调用期**取，此时两模块都已加载。
// ═══════════════════════════════════════════════════════════════════════════════

function _axis() {
  // eslint-disable-next-line global-require
  return require('./recallByTimeWindow')._internals;
}

/** 日距（与窗口/渲染面**同一根尺** `toDayAxis`） */
function dayDistanceOf(spacetime, now) {
  const axis = _axis();
  const nowDays = now ? axis.toDayAxis(now) : null;
  return axis.dayDistance(spacetime, nowDays);
}

/**
 * 时间标签（§5.1）：`dist<360` ⇒ `（N日前）`；`≥360` ⇒ `（约N年前）`
 * ★复用 `distanceYearsOf`（同一根轴 `toDayAxis`/`toTotalYears`），不新造第二套。
 */
function buildTimeLabel(spacetime, now) {
  const axis = _axis();
  const nowDays = now ? axis.toDayAxis(now) : null;
  const dist = axis.dayDistance(spacetime, nowDays);
  if (dist < 360) return `（${dist}日前）`;
  const years = axis.distanceYearsOf(spacetime, now);
  return years == null ? `（${dist}日前）` : `（约${years}年前）`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// 四 关键词（复用唯一关键词器 `ExperienceContextBuilder._extractKeywords`）
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * 关键词片段（与 `$regex` 同源）。
 * ★`_extractKeywords` 返回的是**已转义**的 `片段|片段|…`（`_joinKeywordFragments` 逐片段 escapeRegExp），
 *   故：① 拼 `$regex` 直接用整串；② 计数按 `split('|')` 逐片段 `new RegExp(frag)`（P1 2-2：
 *   **不能**把返回串直接当 regex 再拼，也不能当纯文本 split 去 includes——片段里可能有 `\.` 之类）。
 */
function extractKeywordFragments(queryText) {
  try {
    // eslint-disable-next-line global-require
    const ExperienceContextBuilder = require('./experienceContextBuilder');
    const s = typeof ExperienceContextBuilder._extractKeywords === 'function'
      ? ExperienceContextBuilder._extractKeywords(String(queryText == null ? '' : queryText))
      : '';
    return String(s || '').split('|').filter(Boolean);
  } catch (_) {
    return [];
  }
}

/** 命中数（hits）：逐片段测文本；异常片段跳过（不阻塞主链） */
function countKeywordHits(text, fragments) {
  const s = String(text == null ? '' : text);
  if (!s || !Array.isArray(fragments) || !fragments.length) return 0;
  let n = 0;
  for (const frag of fragments) {
    try {
      if (new RegExp(frag).test(s)) n += 1;
    } catch (_) { /* 坏片段跳过 */ }
  }
  return n;
}

// ═══════════════════════════════════════════════════════════════════════════════
// 五 正文口径（§4.2/§4.3：前缀剥离 + 首段 + 句边界累加 + 引语闭合 + 退化 summary）
// ═══════════════════════════════════════════════════════════════════════════════

/** 剥掉开头的 `【…的记忆】` 标记（兼容旧 `【她的记忆】` 与新 `【<角色名>的记忆】`；渲染时由本段自己的标签代替） */
const HER_MEMORY_MARKER_RE = /^【[^】\n]{1,20}的记忆】\s*/;

/**
 * 句边界切分（§4.2 口径：`。！？；」`；纯标点段并入前句）。
 * ★`」` 也作边界——设计稿明确把它列进句边界（引语闭合优先）。
 */
function splitSentences(text) {
  const src = String(text == null ? '' : text);
  const out = [];
  let buf = '';
  for (const ch of src) {
    buf += ch;
    if (ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === '」') {
      out.push(buf);
      buf = '';
    }
  }
  if (buf.trim()) out.push(buf);
  // 纯标点段并入前句（设计稿：`。` 后紧跟的 `」` 已由上面的边界各自成段 ⇒ 需并回）
  const merged = [];
  for (const seg of out) {
    const hasWord = /[\u4e00-\u9fa5A-Za-z0-9]/.test(seg);
    if (!hasWord && merged.length) merged[merged.length - 1] += seg;
    else merged.push(seg);
  }
  return merged;
}

/** 引语是否闭合（`「` 数 ≤ `」` 数；缺笔 = 未闭） */
function isQuoteBalanced(text) {
  let open = 0;
  let close = 0;
  for (const ch of String(text == null ? '' : text)) {
    if (ch === '「') open += 1;
    else if (ch === '」') close += 1;
  }
  return close >= open;
}

/**
 * 有界正文（纯函数·A-5 锚的判定本体）。
 *
 * 规则（§4.3，三条都"不切半句"）：
 *   ① 先剥 `【她的记忆】` 标记，取**首段**（有界首段 + 句边界）；
 *   ② 按句边界累加；下一句会超上限 ⇒ 到此为止（该句及以后整句不取）；
 *   ③ 累加结果若**留下未闭合引语** ⇒ 从尾部整句回退，直到引语闭合（实测：80 字上限时含
 *      「风雪把门吹开了三次。」的那一句正好引语未闭 ⇒ 整句略去，只到「雪狐」那句）；
 *   ④ 一句都放不下 ⇒ 返回 `''`（调用方退化为 summary，**不切半句、不弃珠**）。
 *
 * @param {String} flesh - 珠正文
 * @param {Number} max - 单颗上限（锚 100 / 应景 80）
 * @returns {String} 有界正文；空串 = 放不下（走退化）
 */
function boundedBody(flesh, max) {
  const limit = Number(max) || 0;
  if (!limit) return '';
  const text = String(flesh == null ? '' : flesh).replace(/\r\n?/g, '\n');
  if (!text.trim()) return '';
  const firstPara = text.split(/\n+/).map((p) => p.trim()).filter(Boolean)[0] || '';
  const stripped = firstPara.replace(HER_MEMORY_MARKER_RE, '').trim();
  if (!stripped) return '';
  const sentences = splitSentences(stripped);
  if (!sentences.length) return '';
  // ② 按句边界累加（下一句会超上限 ⇒ 停；不"跳过该句再找下一句"，经历珠是连续叙事）
  const acc = [];
  let used = 0;
  for (const s of sentences) {
    const len = Array.from(s).length;   // 按字符数（中文 1 字 = 1）
    if (used + len > limit) break;
    acc.push(s);
    used += len;
  }
  // ③ 未闭合引语 ⇒ 尾部整句回退，直到闭合（回退到空则走退化）
  while (acc.length && !isQuoteBalanced(acc.join(''))) acc.pop();
  return acc.join('').trim();
}

/**
 * 单颗正文（含退化）：先 flesh 有界正文，放不下 ⇒ summary 有界正文（mode='summary'）。
 * @returns {{ body: String, mode: 'flesh'|'summary' }}
 */
function pickBeadBody(bead, max) {
  const fromFlesh = boundedBody(bead && bead.flesh, max);
  if (fromFlesh) return { body: fromFlesh, mode: 'flesh' };
  const fromSummary = boundedBody(bead && bead.summary, max);
  if (fromSummary) return { body: fromSummary, mode: 'summary' };
  // 最后兜底：summary 本身不超过上限（`boundedBody` 在"首句超限"时会返回空串 ⇒ 不切半句）
  const summary = String((bead && bead.summary) || '').trim();
  if (summary && Array.from(summary).length <= max && isQuoteBalanced(summary)) {
    return { body: summary, mode: 'summary' };
  }
  return { body: '', mode: 'summary' };
}

// ═══════════════════════════════════════════════════════════════════════════════
// 六 取数（M-1 池与排除 / §3.3 两槽算法）
// ═══════════════════════════════════════════════════════════════════════════════

/** 容错计数（照 `recallSelfChannel.countTaintedBeads` 先例：桩无 countDocuments ⇒ 0，绝不影响主链） */
async function safeCount(filter) {
  try {
    if (!models.ChronicleV2 || typeof models.ChronicleV2.countDocuments !== 'function') return 0;
    return await models.ChronicleV2.countDocuments(filter);
  } catch (_) {
    return 0;
  }
}

/** A 槽 priority 2 判据（coreMoment / authorLocked / impact≥0.5） */
function isAnchorPriority2(bead) {
  const meta = (bead && bead.experienceMeta) || {};
  if (meta.isCoreMoment === true) return true;
  if (bead && bead.coreMomentPreserved === true) return true;
  if (bead && bead.authorLocked === true) return true;
  return Number(meta.impactScore) >= 0.5;
}

/** 重要度（B 槽 imp；缺省按 isCoreMoment 0.8 / 其他 0.3） */
function impactOf(bead) {
  const meta = (bead && bead.experienceMeta) || {};
  const raw = Number(meta.impactScore);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return meta.isCoreMoment === true ? 0.8 : 0.3;
}

/** A 槽最优者：impact desc → dist asc → entryId asc（确定性 tie-break） */
function pickBestAnchor(candidates) {
  if (!candidates.length) return null;
  return candidates.slice().sort((x, y) => {
    const ix = Number((x.row.experienceMeta || {}).impactScore) || 0;
    const iy = Number((y.row.experienceMeta || {}).impactScore) || 0;
    if (iy !== ix) return iy - ix;
    if (x.dist !== y.dist) return x.dist - y.dist;
    return String(x.row.entryId || '').localeCompare(String(y.row.entryId || ''));
  })[0];
}

/**
 * 长程选材（M-1/M-2：新只读口；**不动**窗口/scanLimit/凝练链）。
 *
 * @param {Object} p
 * @param {String} p.gameId / saveId / characterId
 * @param {Object|null} [p.now] 游戏内时间（窗口同源；null = 宁召不漏，dist 归 0）
 * @param {String} [p.queryText] 玩家本轮原文（话题命中的唯一来源）
 * @param {Iterable<String>} [p.excludeEntryIds] 与「她的记忆」按 entryId 去重（已被窗口召回的同一颗不再出）
 * @param {String} [p.characterName] 仅探针可读性
 * @returns {Promise<{anchors: Array, probe: Object}>}
 *   anchors = [{ entryId, slot:'anchor'|'topic', dist, body, mode:'flesh'|'summary', timeLabel,
 *               openingInstanceId, placeName, placeLabel }]
 *   ★`placeLabel` = `在<sceneName>，`（≤8 字；反查失败/空 ⇒ `''`·不猜）——P4b §十八 P-1。
 */
async function selectRememberedAnchors({ gameId, saveId, characterId, now = null, queryText = '', excludeEntryIds = null, characterName = '' } = {}) {
  const probeData = {
    candidatePool: 0, poolHit: 0, keywordCount: 0, maxHits: 0,
    picked: 0, chars: 0, truncated: 0, suppressed: 0, placePrefixed: 0,
    source: { anchor: 0, topic: 0, degraded: 0 }
  };
  if (!isEnabled()) return { anchors: [], probe: probeData };
  if (!gameId || !saveId || !characterId) return { anchors: [], probe: probeData };

  const cid = String(characterId);
  const frags = extractKeywordFragments(queryText);
  probeData.keywordCount = frags.length;
  const kwRegex = frags.join('|');
  const exclude = new Set(Array.from(excludeEntryIds || []).map((x) => String(x)).filter(Boolean));

  // ── 池判据（A-3 源码钉：ownerType/ownerId/layer/eventType/tainted/testTool 五键逐字）──
  const basis = {
    gameId,
    saveId,
    ownerType: 'character',
    ownerId: cid,
    layer: 1,
    eventType: 'experience',
    'metadata.claimsAudit.tainted': { $ne: true },
    'metadata.testTool': { $ne: true }
  };

  // ① 候选池计数（**候选池**；S55 的 `池=` 是扫描池，两义不混——P1 B-2 裁决）
  probeData.candidatePool = await safeCount(basis);

  // ② 一次查询：锚点源 + 话题源 + 重要度源（§三.3②）
  const or = [
    { 'metadata.opening': { $exists: true } },
    { 'experienceMeta.impactScore': { $gte: 0.5 } },
    { coreMomentPreserved: true },
    { authorLocked: true }
  ];
  if (kwRegex) {
    or.push({ summary: new RegExp(kwRegex) });
    or.push({ flesh: new RegExp(kwRegex) });
  }
  let rows = [];
  try {
    rows = await models.ChronicleV2.find({ ...basis, $or: or })
      .sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1]])
      .limit(POOL_LIMIT)
      .select('entryId summary spacetime layer layerType metadata.opening experienceMeta coreMomentPreserved authorLocked yaoProfile.hexagram')
      .lean();
  } catch (e) {
    Logger.warn('[MemorySegment] 长程取数失败（本段零行，不影响召回主链）:', e && e.message);
    probeData.error = String((e && e.message) || e).slice(0, 80);
    return { anchors: [], probe: probeData };
  }
  rows = Array.isArray(rows) ? rows : [];
  probeData.poolHit = rows.length;

  const withDist = rows
    .filter((r) => r && (String(r.entryId || '') || r._id != null))
    .map((row) => ({ row, dist: dayDistanceOf(row.spacetime, now) }));

  // ③ 分槽（内存，纯函数）
  //   A 槽：priority 1 = `metadata.opening` 存在；priority 2 = coreMoment/authorLocked/impact≥0.5。
  const priority1 = withDist.filter((x) => openingInstanceIdOf(x.row) !== '' || (x.row.metadata && x.row.metadata.opening));
  const priority2 = withDist.filter((x) => isAnchorPriority2(x.row));
  const anchorPick = pickBestAnchor(priority1) || pickBestAnchor(priority2) || null;

  //   B 槽：排除 A、要求关键词命中 ≥1；score = 0.5*rel + 0.3*imp + 0.2*rec；无命中不兜（Q-3）。
  //   ★hits 只数 `summary`（候选查询**不含 flesh**——§三.3② 显式选择；summary 是"点题"文本，
  //     也正是"取数判据"该落的那一格；flesh 命中只用于把珠捞进候选，不参与 B 槽打分）。
  const scored = withDist
    .filter((x) => !anchorPick || x.row !== anchorPick.row)
    .map((x) => {
      const hits = countKeywordHits(x.row.summary, frags);
      if (hits < 1) return null;
      const rel = Math.min(1, hits / 3);
      const imp = Math.min(1, impactOf(x.row));
      const rec = Math.exp(-x.dist / RECENCY_TAU);
      return { ...x, hits, score: 0.5 * rel + 0.3 * imp + 0.2 * rec };
    })
    .filter(Boolean)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.dist !== b.dist) return a.dist - b.dist;
      return String(a.row.entryId || '').localeCompare(String(b.row.entryId || ''));
    });
  const topicPick = scored[0] || null;
  probeData.maxHits = scored.length ? Math.max(...scored.map((s) => s.hits)) : 0;

  // ④ 取正文：对 A、B 一次 `$in` 取回 flesh（≤2 颗），各跑 boundedBody
  const picked = [];
  if (anchorPick) picked.push({ slot: 'anchor', pick: anchorPick, max: ANCHOR_MAX });
  if (topicPick) picked.push({ slot: 'topic', pick: topicPick, max: OTHER_MAX });

  let fleshDocs = [];
  try {
    const ids = picked.map((p) => p.pick.row._id).filter((id) => id != null);
    if (ids.length) {
      fleshDocs = await models.ChronicleV2.find({ _id: { $in: ids } }).select('flesh summary entryId').lean();
    }
  } catch (e) {
    Logger.warn('[MemorySegment] 正文补取失败（退化 summary / 不影响主链）:', e && e.message);
  }
  const fleshMap = new Map((Array.isArray(fleshDocs) ? fleshDocs : []).map((d) => [String(d._id), d]));

  // ★★P4b 补正（§十八 P-1）：地点前缀的**批量反查**——只对已入槽的 ≤2 颗、按珠的发生地
  //   （`spacetime.sceneId` → `metadata.opening.startSceneId`），复用既有 `SceneNameResolver.warm`
  //   （一次批量、5 min 缓存；失败/未命中 ⇒ 空 Map ⇒ 不前缀、不猜）。
  const placeNameById = await resolveSceneNames(gameId, picked.map((p) => sceneIdOfBead(p.pick.row)));

  const anchors = [];
  for (const p of picked) {
    const row = p.pick.row;
    const entryId = String(row.entryId || '');
    // ⑤ 去重：与「她的记忆」按 entryId（§4.5-1）
    if (entryId && exclude.has(entryId)) continue;
    const doc = fleshMap.get(String(row._id)) || {};
    // ★★P4b 补正（§十八 P-1/P-2）：地点前缀**计入该条正文预算**（锚 100 / 应景 80 不变）：
    //   先按 `max − 前缀字数` 取正文（句边界不切半句）；若连一句都放不下 ⇒ **记忆优先**：
    //   让前缀让位、按原 `max` 重取（不因地点前缀丢事实骨；此让位只发生在病态长句，登记于回执）。
    let placeLabel = buildPlacePrefix(placeNameById.get(sceneIdOfBead(row)) || '');
    let pickedBody = pickBeadBody({ flesh: doc.flesh, summary: doc.summary || row.summary }, p.max - Array.from(placeLabel).length);
    if (!pickedBody.body && placeLabel) {
      placeLabel = '';
      pickedBody = pickBeadBody({ flesh: doc.flesh, summary: doc.summary || row.summary }, p.max);
    }
    if (!pickedBody.body) continue;   // E9/E10：无字可印 ⇒ 弃（条件段纪律：无内容不出行）
    anchors.push({
      entryId,
      slot: p.slot,
      dist: p.pick.dist,
      body: pickedBody.body,
      mode: pickedBody.mode,
      timeLabel: buildTimeLabel(row.spacetime, now),
      openingInstanceId: openingInstanceIdOf(row),
      // ★P4b 补正：地点（真实名 + 前缀）；无前缀 ⇒ 两键皆空（禁「某处」）
      placeName: placeLabel ? String(placeNameById.get(sceneIdOfBead(row)) || '') : '',
      placeLabel
    });
  }

  // ⑤-2 同文行去重（整行逐字相同只出一次；N66 口径的同族纪律）
  if (anchors.length === 2 && anchors[0].body === anchors[1].body) anchors.pop();

  probeData.picked = anchors.length;
  probeData.chars = anchors.reduce((n, a) => n + Array.from(a.body).length, 0);
  probeData.source.anchor = anchors.filter((a) => a.slot === 'anchor').length;
  probeData.source.topic = anchors.filter((a) => a.slot === 'topic').length;
  probeData.source.degraded = anchors.filter((a) => a.mode === 'summary').length;
  probeData.placePrefixed = anchors.filter((a) => !!a.placeLabel).length;

  // ── 探针 P-1（每角色每轮 1 条：判"有没有料、为什么没取到"）──
  try {
    probe('她记得-候选',
      `角色=${characterName || cid} 候选池=${probeData.candidatePool} 池命中=${probeData.poolHit}`
      + ` 关键词=${probeData.keywordCount} 命中=${probeData.maxHits} 入选=${probeData.picked}`
      + ` 字=${probeData.chars}/${CHAR_BUDGET} 截断=${probeData.truncated} 抑制=-`
      + ` 地点前缀=${probeData.placePrefixed}`
      + ` 源=[锚:${probeData.source.anchor},应景:${probeData.source.topic},退化:${probeData.source.degraded}]`);
  } catch (_) { /* 埋点静默 */ }

  // ── 探针 P-2（有人选才打：与 prompt 正文对账"命中处=呈现处"）──
  if (anchors.length) {
    try {
      probe('她记得-入选',
        `角色=${characterName || cid}`
        + ` 珠=[${anchors.map((a) => `${String(a.entryId).slice(0, 8)}:${a.slot === 'anchor' ? '锚' : '应景'}:${a.dist}`).join(',')}]`
        + ` 口径=${anchors.map((a) => a.mode).join('/')}`);
    } catch (_) { /* 埋点静默 */ }
  }

  return { anchors, probe: probeData };
}

// ═══════════════════════════════════════════════════════════════════════════════
// 七 渲染（M-3 段形 / M-6 布尔抑制 / 预算；单模板两链共用）
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * 渲染计划（纯函数）：把 anchors 变成段落行。
 *
 * 段形（§5.1 · §十八 P-1 补正）：
 *   `她记得的事：（旧事，非此刻）`          ← 段头（含 Q-5 框架行）
 *   `  · （N日前）在<sceneName>，<有界正文>` ← 条目形（地点前缀 additive；反查失败 ⇒ 无前缀、不猜）
 *   ★地点前缀已**计入**该条正文预算（见 selection），故整块仍 ≈214。
 *   ★`·` 前缀**刻意**不用 `  - [`（后者是帧数审计锚，混用会把记忆帧数算错）。
 *   空集纪律（A-6 / W-1）：一条都渲染不出 ⇒ 返回 `[]`（**连段头都不落**）。
 * 抑制（M-6）：`suppressOpening` ⇒ 弃 `slot==='anchor'` 且带 `metadata.opening` 的锚（**布尔抑制**：
 *   有任一条开场事实 ⇒ 抑制全部 opening 类锚；其余锚照常）。抑制**不是裁**，记 P-3 针。
 * 预算：`budgetState.remaining`（跨角色共享）；装不下 ⇒ **整颗略去**（不切半句），记 P-4 针。
 *
 * @param {Array} anchors
 * @param {Object} [opts]
 * @param {Boolean} [opts.suppressOpening=false]
 * @param {{remaining:Number}} [opts.budgetState=null] 跨角色预算（director 链共享；standard 链单角色）
 * @returns {{lines:String[], suppressed:Number, suppressedInstances:String[], budgetCut:Number, used:Number, cutSlots:String[]}}
 */
function planRenderLines(anchors, { suppressOpening = false, budgetState = null } = {}) {
  const result = { lines: [], suppressed: 0, suppressedInstances: [], budgetCut: 0, used: 0, cutSlots: [], keptIds: [] };
  if (!Array.isArray(anchors) || anchors.length === 0) return result;

  const seen = new Set();
  const kept = [];
  for (const a of anchors) {
    if (!a || typeof a !== 'object') continue;
    const entryId = String(a.entryId || '');
    if (entryId && seen.has(entryId)) continue;
    if (!String(a.body || '').trim()) continue;
    if (a.slot === 'anchor' && suppressOpening) {
      result.suppressed += 1;
      if (a.openingInstanceId) result.suppressedInstances.push(String(a.openingInstanceId));
      continue;
    }
    if (entryId) seen.add(entryId);
    kept.push(a);
    if (kept.length >= MAX_BEADS) break;   // 防御：选区已 ≤2，渲染侧再兜一层
  }
  if (!kept.length) return result;

  const header = `${SECTION_TITLE}${FRAMEWORK_LINE}`;
  const lines = [header];
  let used = Array.from(header).length;
  for (const a of kept) {
    // ★P4b §十八 P-1：地点前缀 additive（`在<sceneName>，`；无前缀时为空串 ⇒ 逐字回旧段形）
    const line = `  · ${a.timeLabel || ''}${a.placeLabel || ''}${String(a.body || '').trim()}`;
    const add = Array.from(line).length + 1;   // +1 = 换行
    if (budgetState && typeof budgetState.remaining === 'number' && add > budgetState.remaining) {
      result.budgetCut += 1;
      result.cutSlots.push(a.slot === 'anchor' ? '锚' : '应景');
      continue;
    }
    lines.push(line);
    used += add;
    if (budgetState && typeof budgetState.remaining === 'number') budgetState.remaining -= add;
    // ★P3 R-2a：**实际渲染入选**的 entryId（不是"选区里数得进"的）——供 Q-7 写库收口
    if (a.entryId) result.keptIds.push(String(a.entryId));
  }
  // 全部被预算裁掉 ⇒ 不落空段头（A-6 空集守卫）
  if (lines.length === 1) {
    result.keptIds = [];
    return result;
  }
  result.lines = lines;
  result.used = used;
  return result;
}

/**
 * ★P3 R-2a（2026-12-13）· **实际渲染入选的 entryId** 收口（Q-7 写库用）。
 *
 * 病（P3 打回 R-2）：旧 `collectEntryIdsFromBuildResult` 直接抄 `perception.rememberedAnchors` ⇒
 *   **把"选区里数得进但根本没渲染"的 id 也写库**（被布尔抑制的 opening 锚、被预算裁掉的应景锚）。
 *   后果：菜单包按写库 id 回查珠、把**没进 prompt 的正文**当"本场已注入"素材 ⇒ 素材包与 prompt 不同源
 *   （A-10 的"三处同源"被破坏），且抑制/预算两态下写库值撒谎。
 *
 * 药：用**渲染端同一个纯函数** `planRenderLines`（同抑制/同预算/同顺序）模拟一遍，只收 `keptIds`。
 *   ★顺序必须与真渲染一致 ⇒ 由调用方按渲染顺序给 layers，并给同源预算态：
 *   - 导演链：`characterPerceptions` 顺序 + `requireSelfBeadsGate:true`（M-5 前置）+ 共享 480；
 *   - 标准链：**只当前角色那一层**（`currentCharLayer`）+ 单角色预算。
 *
 * @param {Array<{perception?:Object}>} layers - 按渲染顺序的角色层
 * @param {Object} [opts]
 * @param {Boolean} [opts.suppressOpening=false] - M-6 布尔抑制（与渲染门同源判据）
 * @param {Boolean} [opts.requireSelfBeadsGate=false] - 导演链 M-5 前置（无自身记忆块 ⇒ 本段不渲）
 * @param {Number} [opts.promptBudget=PROMPT_BUDGET] - 整 prompt 预算（跨角色共享，先到先得）
 * @returns {Array<String>} 实际渲染入选的 entryId（保序去重·≤12）
 */
function collectRenderedAnchorIds(layers, { suppressOpening = false, requireSelfBeadsGate = false, promptBudget = PROMPT_BUDGET } = {}) {
  const ids = [];
  const budgetState = { remaining: Number.isFinite(Number(promptBudget)) ? Number(promptBudget) : PROMPT_BUDGET };
  for (const layer of Array.isArray(layers) ? layers : []) {
    const perception = (layer && layer.perception) || {};
    if (requireSelfBeadsGate && !(Array.isArray(perception.selfBeads) && perception.selfBeads.length)) continue;
    const plan = planRenderLines(perception.rememberedAnchors, { suppressOpening, budgetState });
    for (const id of plan.keptIds) {
      if (ids.length >= MAX_ANCHOR_IDS_FOR_WRITE) return ids;
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/**
 * **渲染后可渲染条数**（§8.1：auditFacts `hasRememberedAnchors` 的值源）。
 * ★与渲染门同构：算的是"抑制/去重/预算之后还剩几行"，不是"数据里有几条"——
 *   否则会出现「auditFacts 说 true、渲染因抑制/预算出 0 ⇒ 假 error」。
 */
function countRenderable(anchors, { suppressOpening = false, budgetState = null } = {}) {
  const plan = planRenderLines(anchors, { suppressOpening, budgetState });
  return plan.lines.length > 1 ? plan.lines.length - 1 : 0;
}

/**
 * 序章段是否在场（M-6 抑制判据**与渲染门同构**：`_renderPrologueRecap` 只认"非空 facts / 非空文本"）。
 *
 * ★P3 R-3 修正（2026-12-13）：原实现先判"facts 里有实质文本"再落 `prologueRecapText` ——
 *   **边缘会白抑制**：`openingFacts` 非空但**全是空白文本** ∧ `prologueRecapText` 有值 ⇒ 原实现返回 true
 *   （本段被抑制），而渲染器 `_renderPrologueRecap` 走的是 **facts 非空分支**（过滤后为空 ⇒ 渲染 `''`）
 *   ⇒ 序章段其实**不出** ⇒ 本段被白抑制（事实骨丢失）。
 *   现按渲染器**分支同构**：facts 非空 ⇒ 只认"过滤后有实质文本"（false 时**不回退** ②）；
 *   facts 空/非数组 ⇒ 才看 `prologueRecapText`（= 渲染器的 ② 回退支）。
 * @param {Object} ctxLike - director 传 `worldLayer`；standard 传 `saveContext`（`sc`）
 */
function hasPrologueSection(ctxLike) {
  const c = ctxLike || {};
  const facts = c.openingFacts;
  // ① 与 `_renderPrologueRecap` ① 分支同构：facts **非空数组**（length>0）⇒ 只看过滤后的实文本；
  //    过滤后全空 ⇒ 渲染器产出 ''（不落段）⇒ 此处必须 false（不许回退 ②）。
  if (Array.isArray(facts) && facts.length > 0) {
    return facts.some((f) => f && typeof f.text === 'string' && f.text.trim());
  }
  // ② 与渲染器 ② 回退支同构（facts 空/非数组 ⇒ 才看 prologueRecapText）
  return typeof c.prologueRecapText === 'string' && !!c.prologueRecapText.trim();
}

/** Q-7：本轮实际入选的 entryId（只 id，不存正文，≤12，保序去重） */
function collectAnchorEntryIds(anchors) {
  const out = [];
  for (const a of Array.isArray(anchors) ? anchors : []) {
    const id = a && typeof a === 'object' ? String(a.entryId || '').trim() : '';
    if (id && !out.includes(id)) out.push(id);
    if (out.length >= MAX_ANCHOR_IDS_FOR_WRITE) break;
  }
  return out;
}

/**
 * 从 `buildPrompt` 的产物里取本轮**实际渲染入选**的 entryId（Q-7 写点用）。
 *
 * ★P3 R-2a（2026-12-13 打回修正）：**只认 `memoryAnchorsForWrite`**（= `buildPrompt` 用
 *   `collectRenderedAnchorIds` 按**真实渲染计划**算出的 keptIds）；**不再**从
 *   `perception.rememberedAnchors` 直抄（那会把抑制/预算裁掉的 id 也写库 ⇒ 素材包与 prompt 不同源）。
 *   ★无该字段（旧产物/测试桩）⇒ 返回 `[]`（宁缺勿滥：写库 id 必须与"真的进了 prompt"一一对应）。
 */
function collectEntryIdsFromBuildResult(buildPromptResult) {
  const res = buildPromptResult || {};
  const ids = Array.isArray(res.memoryAnchorsForWrite) ? res.memoryAnchorsForWrite : [];
  const out = [];
  for (const raw of ids) {
    const id = String(raw == null ? '' : raw).trim();
    if (!id || out.includes(id)) continue;
    out.push(id);
    if (out.length >= MAX_ANCHOR_IDS_FOR_WRITE) break;
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════════
// 八 导出
// ═══════════════════════════════════════════════════════════════════════════════

module.exports = {
  // 开关
  MEMORY_SEG_ENABLED,
  MEMORY_SEG_KILL_ENV,
  isEnabled,
  isKilledByEnv,
  // ★微补正（lead 2026-12-13）：启动自报（`server.js` 在 listen 成功后调用；失败静默）
  logBoot,
  // 常量/形状（锚与渲染面共用，禁第二套）
  MAX_BEADS,
  ANCHOR_MAX,
  OTHER_MAX,
  CHAR_BUDGET,
  PROMPT_BUDGET,
  POOL_LIMIT,
  RECENCY_TAU,
  SCAN_TRUNC_PROBE_ENABLED,
  MAX_ANCHOR_IDS_FOR_WRITE,
  SECTION_TITLE,
  FRAMEWORK_LINE,
  SUPPRESS_REASON,
  // ★P4b 补正（§十八）：地点前缀（≤8 字 · 反查失败不猜）
  PLACE_PREFIX_MAX,
  SCENE_NAME_FALLBACK,
  buildPlacePrefix,
  sceneIdOfBead,
  resolveSceneNames,
  // 取数
  selectRememberedAnchors,
  // 纯函数（锚测挂点）
  boundedBody,
  splitSentences,
  isQuoteBalanced,
  pickBeadBody,
  buildTimeLabel,
  extractKeywordFragments,
  countKeywordHits,
  hasPrologueSection,
  planRenderLines,
  countRenderable,
  collectRenderedAnchorIds,
  collectAnchorEntryIds,
  collectEntryIdsFromBuildResult,
  _internals: { openingInstanceIdOf, isAnchorPriority2, impactOf }
};
