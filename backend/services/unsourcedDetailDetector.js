/**
 * unsourcedDetailDetector —— 会典 91 **判11「检测器」**：抽珠文本里的「数字+量词」，
 * 与**当轮素材**（`thought-prompts.log` 的 `fullPrompt`）比对 ⇒ 素材中不存在者落 `metadata.unsourcedDetail`。
 *
 * ── 判据（判11 逐字）──────────────────────────────────────────────────────────
 *   ★用 `provenance.refs` 取回素材 ⇒ 抽「数字+量词」⇒ **凡素材中不存在者** ⇒ 写 `metadata.unsourcedDetail`。
 *   ★**零生成链改动**（只读珠 + 只读日志；**不挂进写珠链**）· ★**存量可做近似版**（按 ts+saveId+character 配时）。
 *
 * ── 两条纪律（本件自己定的·均从实测逼出来）────────────────────────────────────
 *   ① ★**宁缺勿滥**：只判 **ratio**（成/%/分之X）与 **measure**（户人里丈尺年月日天分亩）；
 *      ★**量词/冠词用法一律不判**（`一个/一名/一条/两位/三次…`——它们多是"冠词"不是"数量断言"）。
 *      实测（2026-10-15·30 颗有素材可比珠）：不做此收窄 ⇒ 标注率 **0.833**；收窄后 **0.500**，且留下的以
 *      `七成/三成/七户` 这类**真·数字断言**为主。
 *   ② ★**只在有素材可比时才判**：素材取不到 ⇒ **不判**（返回 `judged:false` + 出声）——
 *      ★绝不许"取不到就当成无源"（那会满库误标）。
 *
 * ── ★★天花板（与判10 同一条·不许含糊）────────────────────────────────────────
 *   ★本检测器判的是「**这个数字在本轮素材里出现过吗**」，**不是**「这个数字是真的吗」。
 *   ★故：★**她自己的旧珠也在素材里** ⇒ 一个谎话**从第二轮起就会被当成"有源"**（自回声）。
 *     ⇒ 真正该看的是**首次出现的那些轮**（回填时按 `createdAt` 升序读，本件会把 `firstSeen` 一并登记）。
 *
 * @module services/unsourcedDetailDetector
 */

'use strict';

/**
 * ★量词注册表（判11·照 `PLACE_GATES`/`RENOWN_AUTO_RULES` 先例：**加一条不改主流程**）。
 *   `kind`：`ratio`（比例·一定判）| `measure`（度量·量值 ≥ MIN_JUDGE_VALUE 才判）。
 *   `aliases`：同义写法（★`天`≡`日` 实测必需：「绕了三天」vs 素材「三日前」= 同一个数）。
 */
const QUANTIFIER_UNITS = [
  { id: '成', kind: 'ratio', note: '十分之一（七成 = 0.7）' },
  { id: '%', kind: 'ratio', aliases: ['％'], note: '百分数' },
  { id: '分之', kind: 'ratio', pattern: '分之[一二三四五六七八九十]+', note: '分数（七分之三）' },
  { id: '户', kind: 'measure' },
  { id: '人', kind: 'measure' },
  { id: '里', kind: 'measure' },
  { id: '丈', kind: 'measure' },
  { id: '尺', kind: 'measure' },
  { id: '年', kind: 'measure' },
  { id: '月', kind: 'measure' },
  { id: '日', kind: 'measure', aliases: ['天'] },
  { id: '分', kind: 'measure' },
  { id: '亩', kind: 'measure' },
  // ★留白：新增量词在此追加（★本行注释位由单测源码钉钉住，勿删）
];

/** ★不判的量词/Classifier（冠词化用法为主）——★本批有意排除，理由见文件头纪律① */
const CLASSIFIER_UNITS = ['个', '位', '条', '名', '次', '只', '枚', '匹', '座', '间'];

/** measure 类的最小可判量值（值 1 多为冠词：「一户人家」≠数量断言） */
const MIN_JUDGE_VALUE = 2;

/**
 * ★**成语/程度副词**排除表（★实测逼出来的·照注册表体例**可追加**）：
 *   `半分` = 「泡淡了**半分**」这类**程度**用法（不是"半分钟"那种量），在真库试跑里是**确定误报**。
 *   ★宁缺勿滥：宁可漏报一个真数字，也不给"满库误标"（★本表只排除**整词**，不做上下文猜测）。
 */
const IDIOM_TOKENS = ['半分'];
// ★留白：新增成语/程度词在此追加（★本行注释位由单测源码钉钉住，勿删）

const CN_DIGITS = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 中文数字 → 数值（十/百/千/万 组合；`半` = 0.5 —— ★**是确定量**故判，「数/几」为不定量故不判） */
function cnToNumber(s) {
  const str = String(s);
  if (/^[0-9]+(\.[0-9]+)?$/.test(str)) return Number(str);
  if (str === '半') return 0.5;
  let total = 0, section = 0, num = 0;
  for (const ch of str) {
    if (CN_DIGITS[ch] !== undefined) { num = CN_DIGITS[ch]; continue; }
    if (ch === '十') { section += (num || 1) * 10; num = 0; continue; }
    if (ch === '百') { section += (num || 1) * 100; num = 0; continue; }
    if (ch === '千') { section += (num || 1) * 1000; num = 0; continue; }
    if (ch === '万') { total += (section + num || 1) * 10000; section = 0; num = 0; continue; }
    return NaN;
  }
  return total + section + num;
}

const NUM_PATTERN = '[0-9]+(?:\\.[0-9]+)?|[一二三四五六七八九十百千万零两]+|半';
/** ★不定量前缀（`数万`/`几户`）——其后紧跟的数词**不判**（不定量不是可核事实） */
const VAGUE_PREFIX = /[数几]$/;

/** 由注册表**生成**正则（★不写死量词表：加一条注册表 ⇒ 正则自动扩） */
function buildTokenRe() {
  const units = QUANTIFIER_UNITS.concat(CLASSIFIER_UNITS.map((u) => ({ id: u })));
  const alts = [];
  for (const u of units) {
    if (u.pattern) { alts.push(u.pattern); continue; }
    alts.push(u.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    for (const a of (u.aliases || [])) alts.push(a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  }
  return new RegExp(`(${NUM_PATTERN})\\s*(${alts.join('|')})`, 'g');
}

/** 单位 → 归一单位（别名折叠；`分之X` 保留原样） */
function normalizeUnit(unit) {
  if (/^分之/.test(unit)) return unit;
  for (const u of QUANTIFIER_UNITS) {
    if (u.id === unit) return u.id;
    if ((u.aliases || []).includes(unit)) return u.id;
  }
  return unit;
}

/** 该单位是否**本批可判**（注册表 kind + 量值下限） */
function isActionable(numRaw, unit) {
  const u = QUANTIFIER_UNITS.find((x) => x.id === unit || (x.aliases || []).includes(unit));
  if (!u) return false;                                   // ★classifier/未登记 ⇒ 不判
  if (u.kind === 'ratio') return true;
  if (String(numRaw) === '半') return true;               // ★「半月」= 确定量（0.5）⇒ 判
  const v = cnToNumber(numRaw);
  return Number.isFinite(v) && v >= MIN_JUDGE_VALUE;
}

/**
 * 归一键（比对用）：ratio ⇒ `ratio:<小数4位>`；measure ⇒ `unit:<单位>:<数值>`
 * ★同义写法归一：`七成`/`70%`/`七分之三`…；`三天`≡`三日`（别名折叠）
 */
function canonicalKey(numRaw, unit) {
  const v = cnToNumber(numRaw);
  if (!Number.isFinite(v)) return null;
  const u = normalizeUnit(unit);
  if (u === '成') return `ratio:${(v / 10).toFixed(4)}`;
  if (u === '%') return `ratio:${(v / 100).toFixed(4)}`;
  const m = /^分之([一二三四五六七八九十]+)$/.exec(u);
  if (m) { const d = cnToNumber(m[1]); return (Number.isFinite(d) && d) ? `ratio:${(v / d).toFixed(4)}` : null; }
  return `unit:${u}:${v}`;
}

/** 抽「数字+量词」（★只抽可判者；返回带 `raw/value/unit/kind/key`） */
function extractQuantities(text) {
  const out = [];
  const src = String(text == null ? '' : text);
  const re = buildTokenRe();
  let m;
  while ((m = re.exec(src)) !== null) {
    // ★不定量前缀（数万/几户）⇒ 跳过（`数` 不在数字类里，但 `万` 会被单抽成"万人"）
    if (m.index > 0 && VAGUE_PREFIX.test(src.slice(0, m.index))) continue;
    if (IDIOM_TOKENS.includes(m[0])) continue;              // ★整词成语/程度用法 ⇒ 不判（宁缺勿滥）
    const unit = normalizeUnit(m[2]);
    if (!isActionable(m[1], unit)) continue;
    const key = canonicalKey(m[1], unit);
    if (!key) continue;
    const kind = /^ratio:/.test(key) ? 'ratio' : 'measure';
    out.push({ text: m[0], raw: m[1], value: cnToNumber(m[1]), unit, kind, key, index: m.index });
  }
  return out;
}

/** 素材索引：`keys`（归一键集合）+ `classifierValues`（素材里**挂了冠词类量词**的数值 ⇒ "同数换量词"信号） */
function buildMaterialIndex(materialText) {
  const src = String(materialText == null ? '' : materialText);
  const keys = new Set();
  const classifierValues = new Set();
  let m;
  const re = buildTokenRe();
  while ((m = re.exec(src)) !== null) {
    if (m.index > 0 && VAGUE_PREFIX.test(src.slice(0, m.index))) continue;
    const unit = normalizeUnit(m[2]);
    const key = canonicalKey(m[1], unit);
    if (key) keys.add(key);
    const v = cnToNumber(m[1]);
    if (Number.isFinite(v) && CLASSIFIER_UNITS.includes(unit)) classifierValues.add(String(v));
  }
  return { keys, classifierValues };
}

/**
 * ★主判据：珠文本 vs 当轮素材 ⇒ 无源「数字+量词」清单。
 * @returns {{judged:Boolean, reason:String, unsourced:Array<{text,kind,value,unit,loose:Boolean,index:Number}>}}
 *   ★`judged:false` = **素材不可比**（空素材）⇒ **不判**（绝不当成无源）；`reason` 供留痕。
 *   ★`loose:true` = 归一键未命中、但**素材里出现过同一个裸数字** ⇒ 疑似"同数异量词"的措辞差异（弱信号·登记不清洗）。
 *   ★`index`（2026-11-27 · F-44 数字闸·**加性**字段）= 该「数字+量词」在 `text` 中的起始位置 ⇒
 *     供软化闸**定位插入**（不改变既有判据/词表；既有消费方按字段名取用者不受影响）。
 */
function detectUnsourced({ text, materialText } = {}) {
  const material = String(materialText == null ? '' : materialText);
  if (!material.trim()) return { judged: false, reason: 'no-material', unsourced: [] };
  const idx = buildMaterialIndex(material);
  const seen = new Set();
  const unsourced = [];
  for (const t of extractQuantities(text)) {
    if (idx.keys.has(t.key)) continue;                    // ★素材里有（同值同单位·含别名折叠）⇒ 有源
    // ★弱信号：同一数值在素材里**挂了冠词类量词**（如珠里"三天"、素材"三次"）⇒ 疑似"同数换量词"的措辞差异
    const loose = idx.classifierValues.has(String(t.value));
    const dedupeKey = `${t.kind}|${t.text}`;
    if (seen.has(dedupeKey)) continue;                    // ★幂等：同一珠同一条只登记一次
    seen.add(dedupeKey);
    unsourced.push({ text: t.text, kind: t.kind, value: t.value, unit: t.unit, loose, index: t.index });
  }
  return { judged: true, reason: '', unsourced };
}

/**
 * ★★F-44 数字/时间事实闸 · 甲-2「改模糊」（2026-11-27 雷定音）——**纯函数**，零 AI/零库/零写盘。
 *
 * 令旨：思考面出现**无源硬数字**时，不整条拒用（甲-1 只留 `wouldReject` 观察），
 *   而是在原文该数字**前加「约」**（`三年前`→`约三年前`、`七成`→`约七成`），保留句法与叙事。
 *
 * 判据（逐条对应令文 §四甲-2）：
 *   ① 用 `detectUnsourced` 的同一套判据（`extractQuantities` + 素材索引）判「素材里有没有这个数」——
 *      ★本函数是**复用**、不是另起判据：不增量词、不改白名单、不动回填脚本。
 *   ② **约数/修辞豁免**：数字**紧邻前缀**为 `约|近|数|几` 或 `大约|将近` ⇒ 视为修辞比喻，不判；
 *      `loose:true`（同数换了冠词类量词，如珠里"三天"、素材"三个"）⇒ **只登记观察，不再豁免**（P4 3516 曾因此漏软）。
 *   ③ 剩余硬数字 ⇒ **从后往前**按 index 插入「约」（从后往前 = 前面的 index 不因插入而位移）。
 *   ④ **不整条拒用**：定位不到该 token（文本对不上）或最终文本没变 ⇒ 保留原文，
 *      以 `fallbackKeep:true` 交调用方打 `fallback_keep` 探针（不 reject、不清空）。
 *   ⑤ 空素材 ⇒ `judged:false`（与 `detectUnsourced` 同纪律：**取不到素材就不判**，绝不当成无源）。
 *
 * ★检测器天花板照登：只判「素材里出现过吗」，不判「真假」；自身旧珠回灌的数是"有源"。
 *
 * @param {Object} p
 * @param {String} p.text - 待软化的思考面原文（present/draft 任一）
 * @param {String} p.materialText - 当轮素材（思考 prompt 的 user 串）
 * @returns {{
 *   judged:Boolean, reason:String, text:String, changed:Boolean, fallbackKeep:Boolean,
 *   approximate:Boolean, wouldReject:Boolean,
 *   hard:Array<{text:String,index:Number,kind:String,loose:Boolean}>,
 *   exempted:Array<{text:String,index:Number,why:String}>,
 *   softens:Array<{text:String,index:Number}>
 * }}
 *   ★`wouldReject:true` = 若走甲-1 整条拒用**会被拒**（该轮有硬数字）——**只作观察计数**，本函数从不拒用。
 *   ★`approximate:true` = 命中约数/修辞豁免（仅紧邻前缀命中）——探针 `约数=是`。
 *   ★`changed:true` = 已在原文插入「约」，`text` 即软化后文本（未变时 `text===原文`）。
 */
function softenUnsourcedQuantities({ text, materialText } = {}) {
  const src = String(text == null ? '' : text);
  const material = String(materialText == null ? '' : materialText);
  const detection = detectUnsourced({ text: src, materialText: material });
  const out = {
    judged: !!detection.judged,
    reason: detection.reason || '',
    text: src,
    changed: false,
    fallbackKeep: false,
    approximate: false,
    wouldReject: false,
    hard: [],
    exempted: [],
    softens: []
  };
  if (!out.judged) return out;   // ★空素材 ⇒ 不判（保留原文）

  // ★逐**出现**判（而非逐 detectUnsourced 去重项）：同一颗珠里"三年前…三年前"两处都要软化；
  //   判据与 detectUnsourced 同源（同一个 buildMaterialIndex / 同一个 loose 定义），没有第二套词表。
  const idx = buildMaterialIndex(material);
  for (const q of extractQuantities(src)) {
    if (idx.keys.has(q.key)) continue;                     // 素材里有（同值同单位·别名折叠）⇒ 有源
    const loose = idx.classifierValues.has(String(q.value)); // ★同数换冠词类量词 ⇒ 只登记观察，**不再豁免**
    if (hasApproxMarker(src, q.index)) {
      out.approximate = true;
      out.exempted.push({ text: q.text, index: q.index, why: 'approx-prefix' });
      continue;
    }
    out.hard.push({ text: q.text, index: q.index, kind: q.kind, loose });
  }
  out.wouldReject = out.hard.length > 0;
  if (!out.hard.length) return out;                        // 只有约数/全部有源 ⇒ pass

  let result = src;
  let missed = 0;
  // ★从后往前：插入点之前的 index 不受后续（更靠前）插入影响
  for (let i = out.hard.length - 1; i >= 0; i -= 1) {
    const q = out.hard[i];
    if (result.slice(q.index, q.index + q.text.length) !== q.text) { missed += 1; continue; } // ★定位失败 ⇒ 该处不动
    result = result.slice(0, q.index) + '约' + result.slice(q.index);
    out.softens.push({ text: q.text, index: q.index });
  }
  if (result !== src) {
    out.text = result;
    out.changed = true;
  } else {
    // ★文本没变（全部定位失败/无可插点）⇒ 保留原文 + 交调用方打 fallback_keep，不拒用
    out.fallbackKeep = true;
  }
  if (missed && out.changed) out.missed = missed;          // 部分失败：已变者照变，失败数留痕
  return out;
}

/** 该数字的**紧邻前缀**是否含约数/修辞标记（★只认紧邻：`数了数，三年前` 不豁免；`最近三天/大约三年前/约三年前` 豁免） */
function hasApproxMarker(text, index) {
  const src = String(text == null ? '' : text);
  const prev1 = src.slice(Math.max(0, index - 1), index);
  const prev2 = src.slice(Math.max(0, index - 2), index);
  return /[约近数几]/.test(prev1) || prev2 === '大约' || prev2 === '将近';
}

/**
 * OUTPUTPROVENANCE A+B+E：思考回灌用的高风险窄审计。
 * 只覆盖可写反事实的角色/事件/数量/第一人称信号，不冒充开放汉语的全语义裁判。
 */
const THOUGHT_INTENTIONS = Object.freeze(['靠近', '回避', '试探', '沉默', '好奇', '警惕']);
const THOUGHT_CLAIM_MODES = Object.freeze(['亲历', '听说', '推断', '想象']);
const ROLE_TERM = '(?:掌柜|卖炭老丈|卖炭老人|卖炭翁|卖炭贩|老丈|店小二|小二|商贩|路人|陌生人|守卫|侍女|老者|老人|妇人|少女|少年|孩子)';
const SPECIFIC_ACTOR_TERM = '(?:掌柜|卖炭老丈|卖炭老人|卖炭翁|卖炭贩|老丈|店小二|小二)';
// 提到人≠本程新出现人：泛称须有引入/亲历语境；特定角色可再由行动谓词局部命中。
const ACTOR_INTRO_RE = new RegExp(`(?:有(?:(?:一)?(?:个|位|名)[^，。！？；\\n]{0,8}?)?|(?:遇见|遇到|看见|看到|目睹|撞见|碰上)[^，。！？；\\n]{0,8}?)(${ROLE_TERM})`, 'g');
const ACTOR_ACTION_RE = new RegExp(`(${SPECIFIC_ACTOR_TERM})(?=蹲|走|说|站|坐|来|去|进|出|喊|叫|拿|提|挑|推|拉|搬|递|拦|问|答)`, 'g');
const EVENT_PATTERNS = [
  /火熄|火灭|熄灭|结(?:了)?霜|被(?:拿走|取走|夺走|搬走|偷走)|掌柜说|老丈说/g
];
const FIRST_PERSON_RE = /我看见|我听见|我遇到|我遇见|亲眼|目睹/g;
const ARABIC_QUANTITY_RE = /[0-9]+(?:\.[0-9]+)?\s*(?:辰|筐|把|人|户|名|位|个|条|杯|丈|尺|里|年|月|日|天|分|亩|%|％|成)?/g;
const CN_QUANTITY_RE = /(?:[一二三四五六七八九十百千万零两]+|半)\s*(?:辰|筐|把|人|户|名|位|个|条|杯|丈|尺|里|年|月|日|天|分|亩|%|％|成)/g;
const IMAGINATION_MODAL_RE = /我在想|我正想着|我想象|若是|如果|假如|幻想|假想|梦里/;
const INFERENCE_MODAL_RE = /我猜|或许|也许|想来|想必|可能|大概|估计|推断|看起来/;
const TOLD_MODAL_RE = /听说|听闻|他说|她说|告知|告诉我|据.{0,6}说/;

function countExact(text, fragment) {
  const src = String(text || '');
  const needle = String(fragment || '');
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  while (from <= src.length - needle.length) {
    const at = src.indexOf(needle, from);
    if (at < 0) break;
    count += 1;
    from = at + needle.length;
  }
  return count;
}

function quantityKey(raw) {
  const m = /^([0-9]+(?:\.[0-9]+)?|[一二三四五六七八九十百千万零两]+|半)\s*(.*)$/.exec(String(raw || ''));
  if (!m) return null;
  return canonicalKey(m[1], m[2] || '');
}

function collectMatches(text, re, kind, out) {
  const src = String(text || '');
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    out.push({ kind, text: m[0], index: m.index, supported: false });
    if (m[0].length === 0) re.lastIndex += 1;
  }
}

function collectActorClauses(text, out) {
  const src = String(text || '');
  for (const re of [ACTOR_INTRO_RE, ACTOR_ACTION_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      const role = m[1];
      const index = m.index + m[0].lastIndexOf(role);
      if (!out.some(x => x.kind === 'actor' && x.text === role && x.index === index)) {
        out.push({ kind: 'actor', text: role, index, supported: false });
      }
    }
  }
}

/** 返回带位置的高风险信号；supported 只表示素材含同形/同量信号，不证明整句蕴含。 */
function auditHighRiskThought({ text, materialText = '' } = {}) {
  const src = String(text == null ? '' : text);
  const material = String(materialText == null ? '' : materialText);
  const findings = [];
  collectActorClauses(src, findings);
  for (const re of EVENT_PATTERNS) collectMatches(src, re, 'event', findings);
  collectMatches(src, FIRST_PERSON_RE, 'firstPerson', findings);
  collectMatches(src, ARABIC_QUANTITY_RE, 'quantity', findings);
  collectMatches(src, CN_QUANTITY_RE, 'quantity', findings);
  const materialFindings = [];
  collectMatches(material, ARABIC_QUANTITY_RE, 'quantity', materialFindings);
  collectMatches(material, CN_QUANTITY_RE, 'quantity', materialFindings);
  const materialQuantityKeys = new Set(materialFindings.map(x => quantityKey(x.text)).filter(Boolean));
  for (const f of findings) {
    if (f.kind === 'quantity') f.supported = materialQuantityKeys.has(quantityKey(f.text));
    else if (f.kind === 'firstPerson') f.supported = false; // 由合法“亲历”claim 承担，不要求素材含同一个动词。
    else f.supported = material.includes(f.text);
  }
  findings.sort((a, b) => a.index - b.index || a.text.length - b.text.length);
  return findings;
}

function claimSpans(claims, target, text) {
  const spans = [];
  for (const claim of claims.filter(c => c && c.target === target)) {
    const at = String(text || '').indexOf(claim.text);
    if (at >= 0) spans.push({ start: at, end: at + claim.text.length, claim });
  }
  return spans;
}

/**
 * 校验 thoughts 的封闭 intention、claims 唯一精确绑定、源牌模态与高风险覆盖。
 * 本函数只判契约；听说/推断/想象是否可回灌由调用方在写珠前另闸。
 */
function validateThoughtProvenance({ thoughts, sources = [], parseStatus = 'parsed' } = {}) {
  const t = thoughts && typeof thoughts === 'object' ? thoughts : {};
  const claims = Array.isArray(t.claims) ? t.claims : [];
  const sourceById = new Map((Array.isArray(sources) ? sources : []).map(s => [String(s.sourceId || ''), s]));
  const audit = {
    parseRate: parseStatus === 'parsed' && Array.isArray(t.claims) ? 1 : 0,
    claimTotal: claims.length,
    invalidClaims: 0,
    unsourcedClaims: 0,
    uncoveredFindings: 0,
    uncoveredSegments: 0,
    highRiskFindings: 0,
    unsourcedRate: 0
  };
  const fail = reason => {
    const denominator = Math.max(1, audit.claimTotal + audit.uncoveredFindings);
    audit.unsourcedRate = Math.min(1, (audit.unsourcedClaims + audit.uncoveredFindings) / denominator);
    return { ok: false, reason, audit };
  };
  if (parseStatus !== 'parsed') return fail(`parse_${parseStatus || 'missing'}`);
  if (!THOUGHT_INTENTIONS.includes(String(t.intention || ''))) return fail('intention_closed_set');
  if (!Array.isArray(t.claims)) return fail('claims_required');
  if (claims.length > 3) return fail('claims_cap');

  const normalized = [];
  for (const claim of claims) {
    if (!claim || typeof claim !== 'object') { audit.invalidClaims += 1; return fail('claim_shape'); }
    const target = String(claim.target || '');
    const mode = String(claim.as || '');
    const fragment = typeof claim.text === 'string' ? claim.text : '';
    const ids = Array.isArray(claim.sourceIds) ? claim.sourceIds.map(String) : null;
    if (!['present', 'draft'].includes(target)) return fail('claim_target');
    if (!THOUGHT_CLAIM_MODES.includes(mode)) return fail('claim_mode');
    if (!fragment || countExact(t[target], fragment) !== 1) return fail('claim_text_not_unique');
    if (!ids || new Set(ids).size !== ids.length) return fail('claim_source_shape');
    if (mode === '想象' ? ids.length !== 0 : ids.length === 0) return fail('claim_source_cardinality');
    if (mode === '想象' && !IMAGINATION_MODAL_RE.test(fragment)) return fail('imagination_modal');
    if (mode === '推断' && !INFERENCE_MODAL_RE.test(fragment)) return fail('inference_modal');
    if (mode === '听说' && !TOLD_MODAL_RE.test(fragment)) return fail('told_modal');
    if (mode === '亲历' && (IMAGINATION_MODAL_RE.test(fragment) || INFERENCE_MODAL_RE.test(fragment))) return fail('experience_modal_conflict');
    const selected = [];
    for (const id of ids) {
      const source = sourceById.get(id);
      if (!source || !(source.allowedModes || []).includes(mode)) {
        audit.unsourcedClaims += 1;
        return fail('claim_source_closed_set');
      }
      // 亲历硬闸独立于 allowedModes，防后续源牌扩表时把旧经历/话语重新洗成亲眼。
      if (mode === '亲历' && (source.source === 'player' || source.eventType === 'dialogue')) {
        audit.unsourcedClaims += 1;
        return fail('experience_source_dialogue');
      }
      if (mode === '亲历' && ['directMemory', 'offstageExperience'].includes(source.kind) && source.timeVerdict !== 'current') {
        audit.unsourcedClaims += 1;
        return fail('experience_source_not_current');
      }
      selected.push(source);
    }
    normalized.push({ ...claim, target, as: mode, text: fragment, sourceIds: ids, _sources: selected });
  }

  for (const target of ['present', 'draft']) {
    const text = String(t[target] || '');
    const findings = auditHighRiskThought({ text });
    audit.highRiskFindings += findings.length;
    const spans = claimSpans(normalized, target, text);
    let uncoveredHere = 0;
    for (const finding of findings) {
      const covering = spans.find(s => s.start <= finding.index && s.end >= finding.index + finding.text.length);
      if (!covering) {
        audit.uncoveredFindings += 1;
        uncoveredHere += 1;
        continue;
      }
      if (finding.kind === 'firstPerson' && covering.claim.as !== '亲历') return fail('first_person_requires_experience');
      // 想象是明确的心理经历，不需事实源蕴含；其它模态仍不得拿合法源牌给偷带细节背书。
      if (covering.claim.as !== '想象' && finding.kind !== 'firstPerson') {
        const material = covering.claim._sources.map(s => s.materialText || '').join('\n');
        const supported = finding.kind === 'actor'
          ? material.includes(finding.text) // 行动者检出靠局部语境；核源只核该角色是否已在素材中。
          : auditHighRiskThought({ text: finding.text, materialText: material })
            .some(x => x.kind === finding.kind && x.supported);
        if (!supported) {
          audit.unsourcedClaims += 1;
          return fail('high_risk_not_in_source');
        }
      }
    }
    if (uncoveredHere) audit.uncoveredSegments += 1;
  }
  const denominator = Math.max(1, audit.claimTotal + audit.uncoveredFindings);
  audit.unsourcedRate = Math.min(1, (audit.unsourcedClaims + audit.uncoveredFindings) / denominator);
  if (audit.uncoveredFindings > 0) return fail('high_risk_uncovered');
  return { ok: true, reason: '', audit, claims: normalized };
}

const isJestLogLine = (e) => String(e.saveId || '').startsWith('save-') || String(e.model || '') === 'test-model';

/**
 * ★配素材（两条路·判11）：
 *   ① **新珠（有 `provenance.digest`）**⇒ 按 digest 取日志（★日志同写 digest ⇒ 不必靠时间对位；
 *      ★digest 是**轮级** ⇒ 允许多珠共享同一条日志）
 *   ② **存量老珠**⇒ 近似：`saveId` + `character` 同名 + 时间最近（★窗内），且**调用方须先按 `eventType` 收窄**
 * @param {Object} p - { bead, logLines, maxDeltaMs=180000, characterName }
 * @returns {{materialText:String, via:'digest'|'approx'|null, dtMs:Number|null}}
 */
function resolveMaterial({ bead, logLines = [], maxDeltaMs = 180000, characterName = '' } = {}) {
  const lines = (Array.isArray(logLines) ? logLines : []).filter((e) => e && !isJestLogLine(e) && e.fullPrompt && typeof e.fullPrompt === 'object');
  const digest = bead && bead.provenance && bead.provenance.digest ? String(bead.provenance.digest) : '';
  const textOf = (e) => `${String(e.fullPrompt.system || '')}\n${String(e.fullPrompt.user || '')}`;
  if (digest) {
    const hit = lines.find((e) => String(e.digest || '') === digest);
    if (hit) return { materialText: textOf(hit), via: 'digest', dtMs: null };
  }
  const ts = bead && bead.createdAt ? Date.parse(bead.createdAt) : NaN;
  if (!Number.isFinite(ts)) return { materialText: '', via: null, dtMs: null };
  const name = String(characterName || (bead && bead.characterAnchor && bead.characterAnchor.characterName) || '');
  let best = null;
  for (const e of lines) {
    if (bead && bead.saveId && String(e.saveId || '') !== String(bead.saveId)) continue;
    if (name && String(e.character || '') !== name) continue;
    const t = Date.parse(e.ts);
    if (!Number.isFinite(t)) continue;
    const dt = Math.abs(t - ts);
    if (dt > maxDeltaMs) continue;
    if (!best || dt < best.dt) best = { dt, e };
  }
  if (!best) return { materialText: '', via: null, dtMs: null };
  return { materialText: textOf(best.e), via: 'approx', dtMs: best.dt };
}

/** ★幂等合并：把新判据并进既有 `metadata`（★不覆盖其它键·同 `text` 不重复追加） */
function mergeUnsourcedDetail(existingMetadata, unsourced) {
  const md = (existingMetadata && typeof existingMetadata === 'object') ? { ...existingMetadata } : {};
  const prev = Array.isArray(md.unsourcedDetail) ? md.unsourcedDetail : [];
  const seen = new Set(prev.map((x) => `${x && x.kind}|${x && x.text}`));
  const merged = prev.slice();
  for (const u of (Array.isArray(unsourced) ? unsourced : [])) {
    const k = `${u.kind}|${u.text}`;
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push({ text: u.text, kind: u.kind });
  }
  md.unsourcedDetail = merged;
  return md;
}

module.exports = {
  QUANTIFIER_UNITS,
  CLASSIFIER_UNITS,
  MIN_JUDGE_VALUE,
  extractQuantities,
  canonicalKey,
  normalizeUnit,
  buildMaterialIndex,
  detectUnsourced,
  softenUnsourcedQuantities,
  THOUGHT_INTENTIONS,
  THOUGHT_CLAIM_MODES,
  auditHighRiskThought,
  validateThoughtProvenance,
  resolveMaterial,
  mergeUnsourcedDetail,
  isJestLogLine,
  buildTokenRe
};
