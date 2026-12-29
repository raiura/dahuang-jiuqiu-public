/**
 * recallByTimeWindow — 时间窗口召回服务（千目凝珠 SPRINT-39-P1，2026-08-12 雷定音）
 *
 * 哲学根基：docs/元册/28-封珠即凝_对话珠子的辰珠凝练与角色记忆珠.md §五（遗忘曲线与辰珠召回）
 *   「记得今天早饭有没有香菜，不记得昨天有几根青椒——但昨天吃过早饭必须永在。」
 *   窗口随游戏内时间衰减：今日辰珠全召（鲜活气血）→ 昨日六辰 → 逐日递减 →
 *   周内只余日珠（骨架）→ 月珠/年珠（她是谁）。
 *   ★TD-20261010-RECALLWIDEN（P2·2026-10-09 负责人裁定「大胆拓宽·顶爆就加宽限制」）：
 *     辰层窗由「3 日硬顶」加宽为 `chenDayMax` 逐日桶表（窗宽 = 表长-1 = **8 游戏日**）；
 *     加宽目的是**第一目的**——「不能为了节省 token 就弄得角色 NPC 失忆」。
 *
 * 铁律（总纲 §四）：召回窗口只影响呈现层取材，不影响凝练——窗口外辰珠仍参与日凝练。
 *
 * 单入口契约（暗卫·消费）：selfBeads 两消费端（导演 ScriptwriterAgent / standard
 * dialoguePromptBuilder）统一走本服务，禁止旁路直查。
 *
 * 共振穿透（TD-P39P1）：共振命中的窗口外旧珠合流进 selfBeads 并带
 * recalledByResonance + recalledAt 标记——「此刻想起，而非一直记得」。
 *
 * @module services/recallByTimeWindow
 */

'use strict';

const models = require('../models');
const Logger = require('../utils/logger');
const { logRecallTrace } = require('../utils/recallTrace');
// ★TD-20261007-SCENEAURA-BING2（丙-2）：场景通道的取数轴改按**发生地**（自身 + 直接子场景），
//   与 `ChronicleQueryEngineV2._sceneLogScopeIds` 同一口径（上界承 Task-SCENE-02:114「只聚合直接子场景」）。
const scenePath = require('../utils/scenePath');
// TD-20260915-MOVEMENT-PHASE 案C：对话珠相位词表单源化——引用 constants/beadExpansion 基座
const { DIALOGUE_PHASE } = require('../constants/beadExpansion');
const {
  REALM_FLESH_MAX_PER_PARAGRAPH,
  REALM_FLESH_BUDGET_TOTAL,
  firstRealmNarrativeParagraph,
  isNarrativeRealmSummary,
  projectRealmRecallRows
} = require('./terminalRealmNarrative');

// ── 窗口 V0 参数（雷定音 2026-08-12，参数化供 P3 标定调整）──
// 皇极经世历法：一日十二辰 / 一月三十日 / 一年十二月（对齐 ChronicleQueryEngineV2.DEFAULT_CALENDAR）
//
// ★★TD-20261010-RECALLWIDEN（P2·小地道）——辰层窗由「3 日硬顶」改为「逐日桶表 + 窗宽」：
//   负责人 2026-10-09 裁定（逐字）：「**大胆得拓宽吧，如果顶爆了，那就加宽限制，我们不能为了
//   节省token就弄得角色npc失忆，那么我们千目凝珠得本身得第一目的就没被验证。**」
//   ⇒ 第一目的 = **让角色记得**（token 次要）⇒ **顶爆就加宽限制，绝不收窄窗口**。
//   依据（只读实取·本机 galgame 库·探针全落 %TEMP%）：
//     · 旧窗（`dist > 2` 即拒）把「她与你的共同经历」挡在门外：林婉名下 8 颗关系珠
//       dist = {2,6,7,7,7,8,8,8} ⇒ 旧桶判只放 1 颗（且撞 `beforeYesterdayChenMax` 满桶）。
//     · 逐日上限取「**一日十二辰**」的自然上限（= `hoursPerDay`）⇒ 桶在实测分布下**永不成为新瓶颈**
//       （实测窗内逐日峰值：林婉 d2=9 · d6=8 · d7=7 · d8=7；本档 9 个 NPC owner 窗内峰值 ≤ 9）。
//     · 窗宽 = `chenDayMax.length - 1`（本表 9 槽 ⇒ 窗宽 **8 游戏日**）；总结构上界 = 12 × 9 = 108。
//       ★★TD-20261010-WIDEN2（P2·2026-10-09 负责人裁「5 条按推荐」）把本表推到 **19 槽 ⇒ 窗宽 18 游戏日**，
//         总结构上界随之变为 **12 × 19 = 228**（★此处旧写的 108 是"9 槽"时的数，**已按 `表长×12` 重算**）；
//         并把 `scanLimit` 60 → **96**（= 8 日 × 12 辰 + 日珠；实测本档最大 owner `layer≤2` 实有 85 < 96）、
//         `dayBeadMaxDistance` 7 → **8**（"骨架地平线 ≥ 细节地平线"）。逐处依据见各键行内注释。
const WINDOW_V0 = {
  hoursPerDay: 12,
  daysPerMonth: 30,
  monthsPerYear: 12,
  todayChenMax: 12,            // 今日辰珠全召（≤12）——★legacy：仅作 d0 的 `options.window` 显式覆盖口
  yesterdayChenMax: 6,         // 昨日辰珠倒序取 6——★legacy：仅作 d1 的显式覆盖口
  beforeYesterdayChenMax: 3,   // 前日辰珠倒序取 3——★legacy：**辰层生效值已改由 `chenDayMax[2]`(=12) 给**
                               //   （实测该日实有 9 颗 > 3 ⇒ 3 是「桶满即弃」的新瓶颈）；本键只作显式覆盖口
  // ★辰层逐日桶表（d0..d18·19 槽）——**辰层逐日上限的唯一生效来源**；窗宽 = 本表长度 - 1 = **18 游戏日**
  //   ★★TD-20261010-WIDEN2（P2·2026-10-09 负责人裁「按推荐落地」）：9 槽（W=8）→ **19 槽（W=18）**，
  //     逐日桶**逐槽保持 12**（= `hoursPerDay`「一日十二辰」自然上限）。逐槽依据（只读实取·锚台 `probe-6`）：
  //       · d0..d8（改前既有 9 槽）：**值一字未动**（零行为变更）——窗内实测单 owner 峰值 d2=9·d6=8·d7=7·d8=7 全 < 12；
  //       · d9..d18（本批新增 10 槽）：全部取 **12**，依据 = ① `W=18` 是"本档级关系珠一颗不丢"的口径上限
  //         （本档最远关系珠 dist = 18 · 银蕊）；② 新增槽位的实测单 owner 峰值 d9=13·d17=11 其余 ≤ 7；
  //         ★故 d9 一格**会**成为瓶颈（13 > 12）——但 13 > 一日十二辰，**属上游辰珠产量异常**（该日被记入
  //         本批回执「未证实/停手只报」），**不靠放宽本表掩盖**（本表的意义正是"一日十二辰"这一自然上限）。
  //   ★为什么"只要 W=18 就给 d9..d18 也派 12"而不是派更小的值：12 = 自然上限 ⇒ 桶在实测分布下**永不生效**
  //     （窗内 d0..d8 峰值 9 < 12；d9..d18 仅 d9 = 13 越界且属异常），边界一律交给**窗宽**承担。
  chenDayMax: [
    12,  // d0  今日：皇极经世「一日十二辰」全召（实测峰值 8）
    6,   // d1  昨日：V0 起点值（2026-08-12 雷定音·「6 颗/类推」·理由栏「遗忘曲线首日衰减」），实测峰值 3
    12,  // d2  前日：改前即 12（实测峰值 9 > 旧 legacy `beforeYesterdayChenMax: 3` ⇒ 3 曾是"桶满即弃"真瓶颈）
    12,  // d3
    12,  // d4
    12,  // d5
    12,  // d6  实测峰值 8
    12,  // d7  实测峰值 7
    12,  // d8  实测峰值 7
    12,  // d9  ★本批新增槽；实测峰值 13（> 12 ⇒ 唯一会生效的一格·上游产量异常·登记待查）
    12,  // d10 ★新增槽；实测峰值 4
    12,  // d11 ★新增槽；实测峰值 5
    12,  // d12 ★新增槽；实测峰值 7
    12,  // d13 ★新增槽；实测峰值 2
    12,  // d14 ★新增槽；实测峰值 1
    12,  // d15 ★新增槽；实测峰值 1
    12,  // d16 ★新增槽；实测峰值 1
    12,  // d17 ★新增槽；实测峰值 11
    12   // d18 ★新增槽；实测峰值 6（= 本档最远关系珠 dist 所在日·银蕊）
  ],
  dayBeadMaxDistance: 8,       // 日珠窗口：1~8 天前（★WIDEN2：7 → 8，令"骨架地平线 ≥ 细节地平线"）
                               //   ★依据：辰窗已到 18 日，若日窗仍止于 7 ⇒ **d8..d18 有辰珠却无日珠骨架**
                               //   （与文件头口径「周内只余日珠（骨架）」差 11 天）。★代价（锚台实测）：林婉日珠 6 → 11 条。
  monthBeadMax: 2,             // 月珠近 2 颗
  yearBeadMax: 1,              // 年珠近 1 颗
  eraBeadMax: 24,          // 世级框架珠近 N 颗（潜龙珠·高层级潜意识底色·宁召不漏·P3 可标定）
  cycleBeadMax: 12,        // 运级框架珠（运≤12·全取）
  epochBeadMax: 2,         // 会级框架珠
  originBeadMax: 1,        // 元级框架珠
  scanLimit: 96,               // 角色珠单查询扫描上限（分桶前）
                               //   ★★WIDEN2：60 → 96。承重依据（只读实取·锚台 `probe-2`/`probe-3`）：
                               //     ① 语义算式 = 「8 日 × 12 辰 + 日珠」= 96（承 `INV-WINDOW-ORIGIN §六-②` 同值）；
                               //     ② **实测本档最大 owner（银蕊）`layer≤2` 实有 = 85 < 96** ⇒ 全覆盖（60 时被截 25 颗）；
                               //     ③ 该 4 颗关系珠（`dist = 17/17/17/18`）**在扫描阶段即被丢**：
                               //        `W=18 + scanLimit 60` ⇒ 银蕊关系珠 **2/6**；`W=18 + scanLimit 96` ⇒ **6/6**。
                               //     ★它**不改变分桶语义**（扫描在分窗之前），只把"进不了判的珠"补回来。
  sceneTodayMax: 3,            // 场景通道：当日 closed 对话共享珠
  sceneDayMax: 3               // 场景通道：近日珠
};

// QMZ-20260810-003：观法 stub 机械文案不以记忆身份进召回（原 CharacterAgent 过滤迁入单入口）
const STUB_RE = /观法：.+本轮(回应|静听)$/;

// OUTPUTPROVENANCE：只透传观外亲历证明所需最小 metadata；不整包带出判定/叙事脏字段。
function provenanceMetadataField(metadata) {
  const md = metadata && typeof metadata === 'object' ? metadata : null;
  if (!md) return {};
  const out = {};
  if (md.messageCondensed) out.messageCondensed = md.messageCondensed;
  if (md.offstage !== undefined) out.offstage = md.offstage;
  if (Array.isArray(md.coupledWith)) out.coupledWith = [...md.coupledWith];
  if (md.socialMeta?.relatedNPC) out.socialMeta = { relatedNPC: md.socialMeta.relatedNPC };
  if (md.relatedNPC) out.relatedNPC = md.relatedNPC;
  return Object.keys(out).length ? { metadata: out } : {};
}

function provenanceParticipantField(bead) {
  return Array.isArray(bead?.participants) ? { participants: [...bead.participants] } : {};
}

// ★★TD-20260916-QIANLONG-TIMEFIX S1（雷定音 A）：时间轴**单一来源** = `backend/config/time-hierarchy`
// ★TD-20260929-CALGUARD（E-1）：`isLayerAnchorSpacetime` = 层锚占位形态判别唯一入口
const { TIME_HIERARCHY, toTotalYears, LAYER_TYPE_BY_NUM, isLayerAnchorSpacetime } = require('../config/time-hierarchy');
const { probe } = require('../utils/probeLogger');
// ★★MEMORY-SEG P2（2026-12-13 · TD-20261213-MEMORY-SEG-P2）：她自己的经历珠长程只读路。
//   本读口**只追加**（`options.memorySegment` 显式开启 + 返回字段 `rememberedAnchors`），
//   不改本文件既有任何窗口/分桶/scanLimit/凝练语义（G-3「不动既有语义」）。
const MemorySegmentService = require('./memorySegmentService');

/**
 * 「日/年」权威常量：**派生自唯一权威**（不手写第二份 `12×30`）
 */
const DAYS_PER_YEAR = TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH;

/**
 * ★S54 探针限流窗（TD-20261010-WIDEN2）：`针名 → Map<saveId, {at, suppressed}>`
 * ★模块级（跨调用共享）——限流的语义就是"跨调用同针同档只留首条"；存局部变量等于没限流。
 */
const _recallProbeWindows = new Map();

/**
 * ★MEMORY-SEG P2（M-8/D-15 · A-12）：`S55-扫描-截断` 限流窗
 *   `针名 → Map<saveId, {at, suppressed}>`（模块级·跨调用共享，照 S54 成法）。
 *   ★它补的是 INV §八-2 的缺锚：**扫描截断完全无针**（S54 只报得到"窗拒"，报不到"扫描集外的珠"）。
 */
const _s55Window = new Map();
/** S55 限流窗宽（与 S54 同值沿用：本仓针纪律「同针名×同 saveId，60 s 只留首条」） */
const S55_PROBE_WINDOW_MS = 60000;

/**
 * 皇极经世总日数（窗口距离计算基准：游戏内时间，非现实 24h）
 *
 * ★★TD-20260916-QIANLONG-TIMEFIX S1（P1 病灶本尊 · 判例㉑ 对称性破缺）：
 *   **旧实现**只读 `spacetime.{year,month,day}` ⇒ `year*360 + month*30 + day`，**丢掉
 *   `origin/epoch/cycle/era`** ⇒ 把「世内年偏移」当绝对第 N 年 ⇒ **框架珠 13 颗算出的距离全部相同**
 *   （真库实测：来路 13 条、记忆链时间读数塌缩成一档）。
 *   **现实现**：一律经 `toTotalYears`（**八维全读**·与导演链 `chronicleQueryEngineV2:566-571` 同源）。
 *
 * 三条口径纪律（V1 反事实的前提）：
 *   ① 「日」= `toTotalYears(...) × DAYS_PER_YEAR`（`DAYS_PER_YEAR` 由权威常量派生·**不再写 12×30**）；
 *   ② ★**辰不参与「日距」**（先把 `hour` 归零再换算）——与旧实现**同口径**（旧式完全不含 hour），
 *      保证**事件珠（`o=e=cy=1` 平铺绝对年）的距离逐位不变**；辰级差异在"日距"粒度上不可表达；
 *   ③ 入参必须是**全名键**（`origin/epoch/cycle/era/year/month/day/hour`）——简写键（如 `cy`）
 *      会被 `toTotalYears` 当缺省 ⇒ 得**假值**（本会话已踩过一次：简写键 ⇒ 假值误判）。
 *
 * @param {Object} spacetime - 四维/八维坐标（缺高维 ⇒ `toTotalYears` 按 1 计，贡献 0）
 * @returns {Number} 总日数（无 `spacetime`/无 `year` ⇒ 0，交由调用方判"今日"）
 */
// Q-C（M1·2026-10-26）· 移动珠正文有界注入参数（雷放行：Q-A=甲 / Q-B=不追旧珠 / Q-C=补）
//   预算硬约束：每颗移动珠取 flesh 首段，<=80 字；一次召回所有正文片段总长 <=200 字。
//   只对 beadType==='movement' 生效 => 对话珠/经历珠/传音珠行为逐字不变（默认零影响）。
const MOVEMENT_FLESH_MAX_PER_BEAD = 80;
const MOVEMENT_FLESH_BUDGET_TOTAL = 200;

/**
 * 取 flesh 第一段**叙事**（跳过元信息段/超长段）；无 => 返回空串。
 * 为什么不能取"首段"：移动珠 flesh 的 P0 常是元信息（如「初息·纳象：场域卦「天风姤」…」），
 * 取它会让她"记得"规则语 —— 比不取更糟。规则（任一命中即跳过该段）：
 *   · 段首 ^[一二三四五六七八九十初终]?息?\s*[·：:]\s*(纳象|验象)
 *   · 段内含：场域卦 / 象自独立 / 本命 / 象得其时 / 象失其位 / 下一息修正
 * 取第一段"非元信息且 <=80 字"；>80 字**整段略去**（不切半句，继续看下一段）；全不合格 => 空串。
 */
function _firstNarrativeParagraph(flesh) {
  const s = String(flesh || '').replace(/\r\n/g, '\n');
  if (!s.trim()) return '';
  const META_RE = /^[一二三四五六七八九十初终]?息?\s*[·：:]\s*(纳象|验象)/;
  const META_WORDS = ['场域卦', '象自独立', '本命', '象得其时', '象失其位', '下一息修正'];
  for (const raw of s.split(/\n+/)) {
    const p = raw.trim();
    if (!p) continue;
    if (META_RE.test(p)) continue;
    if (META_WORDS.some(w => p.includes(w))) continue;
    if (p.length > MOVEMENT_FLESH_MAX_PER_BEAD) continue;
    return p;
  }
  return '';
}

/** 召回标题：优先从 summary（已是中文）解析 A→B；含英文单词/解析失败 => 途中 */
function _movementRouteTitle(summary) {
  const s = String(summary || '').trim();
  const m = s.match(/^从\s*(.+?)\s*前往\s*(.+)$/);
  if (m) {
    const a = String(m[1]).trim(), b = String(m[2]).trim();
    if (a && b && !/[a-z]{4,}/.test(a + b)) return a + '→' + b;
  }
  const arrow = s.match(/^(.+?)→(.+)$/);
  if (arrow && !/[a-z]{4,}/.test(arrow[1] + arrow[2])) return arrow[1].trim() + '→' + arrow[2].trim();
  return '途中';
}

/**
 * Q-C（M1）· 单颗移动珠的正文召回行（纯函数，便于锚测）。
 * 形态：路：「驿站→销魂蚀骨楼」风从背后推着人走…
 * - 只认 beadType==='movement'（其余一律 null => 默认零影响）
 * - 取 flesh 第一段**叙事**（跳过元信息段/超长段）；无 => null
 * - 标题中文名优先；严禁英文 sceneId（含英文则退 途中）
 */
function buildMovementFleshLine(bead) {
  if (!bead || bead.beadType !== 'movement') return null;
  const para = _firstNarrativeParagraph(bead.flesh);
  if (!para || para.length > MOVEMENT_FLESH_MAX_PER_BEAD) return null;
  return '路：「' + _movementRouteTitle(bead.summary) + '」' + para;
}

/**
 * Q-C（M1）· 把正文片段接在已 pick 的移动珠召回行之后（预算总长 <=200 字）。
 * 直接改写 rows[i].summary 尾部（渲染端 formatMemoryGalleryLines 只读 summary => 自动随行出现）。
 */
function attachMovementFleshLines(rows, fleshMap) {
  if (!Array.isArray(rows)) return rows;
  let budget = MOVEMENT_FLESH_BUDGET_TOTAL;
  for (const row of rows) {
    if (!row || row.beadType !== 'movement') continue;
    const flesh = fleshMap && typeof fleshMap.get === 'function' ? (fleshMap.get(String(row.beadId)) || '') : '';
    const para = _firstNarrativeParagraph(flesh);
    if (!para || para.length > MOVEMENT_FLESH_MAX_PER_BEAD) continue;
    if (para.length > budget) continue;
    const line = buildMovementFleshLine({ beadType: 'movement', summary: row.summary, flesh: para });
    if (!line) continue;
    row.summary = row.summary ? String(row.summary) + '；' + line : line;
    budget -= para.length;
  }
  return rows;
}

/**
 * P2.5C：玩家游境的专用分层读口，不接 NPC selfBeads，也不把玩家经历默认泄给角色。
 * 第一层只扫 summary/溯源元数据；第二层仅对入选 entryId 补 flesh，并遵守段/总预算。
 */
async function recallRealmExperience({ gameId, saveId, ownerId, limit = 10, fleshBudget = REALM_FLESH_BUDGET_TOTAL } = {}) {
  if (!gameId || !saveId || !ownerId) return [];
  const cap = Math.min(Math.max(Number.parseInt(limit, 10) || 10, 1), 50);
  const scan = await models.ChronicleV2.find({
    gameId,
    saveId,
    ownerType: 'playerCharacter',
    ownerId: String(ownerId),
    eventType: 'realm',
    beadType: 'realm',
    'metadata.claimsAudit.tainted': { $ne: true }
  })
    .sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1], ['createdAt', -1]])
    .limit(cap)
    // 显式不取 flesh：先以 summary 定位，避免扫描期白拉全部封存正文。
    .select('entryId summary spacetime source eventType beadType metadata.realm createdAt')
    .lean();
  const rows = scan.filter(row => isNarrativeRealmSummary(row.summary)).map(row => ({
    beadId: String(row._id || ''),
    entryId: row.entryId || '',
    summary: row.summary,
    spacetime: row.spacetime || null,
    source: row.source || '',
    eventType: 'realm',
    beadType: 'realm',
    realm: row.metadata?.realm || null,
    createdAt: row.createdAt || null
  }));
  if (!rows.length) return [];
  let fleshMap = new Map();
  try {
    const fleshDocs = await models.ChronicleV2.find({ _id: { $in: rows.map(row => row.beadId) } })
      .select('flesh').lean();
    fleshMap = new Map(fleshDocs.map(row => [String(row._id), row.flesh || '']));
  } catch (error) {
    // 正文补取失败只降级为 summary；点题与玩家经历主读口不消失。
    Logger.warn('[RecallByTimeWindow] 游境 flesh 补取失败（降级 summary）:', error.message);
  }
  return projectRealmRecallRows(rows, fleshMap, { fleshBudget });
}

function toDayAxis(spacetime) {
  // ★BATCH F-2（判例㉑ 不新造第二套）：实现**已上收**至 `config/time-hierarchy.toGameDayAxis`
  //   （巩固度衰减轴与窗口日距轴）**必须是同一根轴**——此处只做委托，口径注释见该文件。
  return require('../config/time-hierarchy').toGameDayAxis(spacetime);
}

/**
 * 游戏内日期格式化（与封珠即凝 memory.gameDate 同契约：YYYY-MM-DD 零填充）
 */
function formatGameDate(spacetime) {
  if (!spacetime || spacetime.year == null) return '';
  return `${String(spacetime.year || 1).padStart(4, '0')}-${String(spacetime.month || 1).padStart(2, '0')}-${String(spacetime.day || 1).padStart(2, '0')}`;
}

/**
 * now 解析：调用方传入（sceneContext.gameTime）→ UserSave 补读 → null
 * null = 无游戏时钟（窗口退化为「全部按今日桶」——宁召不漏，数据缺失比多召更糟）
 */
async function resolveNow(saveId) {
  try {
    const save = await models.UserSave.findById(saveId).select('data.worldState.gameTime').lean();
    return save?.data?.worldState?.gameTime || null;
  } catch (e) {
    Logger.warn('[RecallByTimeWindow] now 解析失败（窗口退化为今日桶）:', e.message);
    return null;
  }
}

/**
 * 日距：null 视为今日（无 spacetime 的存量珠 / now 缺失——宁召不漏）
 * 负值（时钟异常的未来珠）钳为 0
 * ★TD-20260916-QIANLONG-TIMEFIX S1：两侧都走 `toDayAxis`（`toTotalYears` 单一来源），
 *   不再有任何第二套换算（判例㉑）。
 */
function dayDistance(beadSpacetime, nowDays) {
  if (nowDays == null || !beadSpacetime || beadSpacetime.year == null) return 0;
  return Math.max(0, nowDays - toDayAxis(beadSpacetime));
}

/**
 * 距现在**年数**（与导演链 `chronicleQueryEngineV2:566-571` **同式**：`toTotalYears` 归一后取整）
 * ★S2（TD-20260916-QIANLONG-TIMEFIX）：框架珠的"时间"必须用**年**表达（360 年/运），
 *   而不是"几十万日前"这种被日距放大的读数。
 * @returns {Number|null} 无 now / 无坐标 ⇒ null（渲染层按"无年距"处理）
 */
function distanceYearsOf(beadSpacetime, nowSpacetime) {
  if (!nowSpacetime || !beadSpacetime || beadSpacetime.year == null) return null;
  const d = toTotalYears(nowSpacetime) - toTotalYears(beadSpacetime);
  return Math.round(d);
}

/**
 * 角色通道：窗口分桶召回
 *
 * 摘要优先级：subjectiveVersions[charId].memory.summary（封珠即凝·她的辰珠记忆）> bead.summary
 * fallback 路径保留观法 stub 过滤（003）。
 */
async function recallSelfChannel({ gameId, saveId, characterId, now, cfg }) {
  const cid = String(characterId);  // TD-P40P2 修复（2026-08-14 实测）：月/年珠（layer≥3）不再被 scanLimit 截断。
  // 根因：月/年珠 spacetime.day=null（凝练产物按「月首/年首」锚定），旧 totalDays 回退 day||1，
  // 在时空降序扫描下永远排不进 scanLimit 扫描集 → 月/年桶恒为 0（recall-window.log 实测月=0）。
  // 分层独立查询：layer≤2 走窗口扫描上限（近窗珠，scanLimit 语义不变）；
  // layer≥3 全量取出——月/年珠按月度/年度节奏产出，量小且受 monthBeadMax/yearBeadMax 上限
  // 约束（宁召不漏，缺失比多召更糟），全量安全。
  // ══════════════════════════════════════════════════════════════════════════════
  // ★★2026-10-08 「显式纳入」声明（`TD-20261008-VOICE-BEAD` B2 · 雷定音第 3 条）
  //
  //   ★定音逐字：「传音本身也是珠子，会进入玩家和 NPC 的对话链路的珠子，而反之依然，
  //     传音本身就是一个和对话珠子链路的珠子同构的体系」＋裁**「显式纳入」**：
  //     传音进她的记忆链 / 决断输入 / 日凝练，从"**意外通了**"改为"**设计通了**"。
  //
  //   ── 本篇为何**不加** `eventType` 白名单（★这是一个显式选择，不是遗漏）──
  //   本函数三条查询的历史判据是 `ownerType + ownerId + layer`（**宁召不漏**：缺失比多召更糟，
  //   与 `:146-147` 的记录同旨）。而 "同构"（`会典 89 §9.1`）要求**传音珠在此可被召回**。
  //   ★若改为 `eventType: {$in: [...]}` 白名单：本集合里实际落过的 eventType 有
  //     `dialogue/move/experience/reflection/yaoChange/combat/subjective_sensing/message/…`
  //     （枚举见 `chronicle-v2.js:118-137`，**还在长**）⇒ 任何一种**没被写进白名单**的类型
  //     都会**静默消失**，而"消失"在本面**不可观测**（只会表现为"她今天想不起来"）。
  //   ⇒ 故本面**显式选择**「**纳入 `message`、且不给自己加白名单**」：
  //     判据保持**开放**，而"纳入"由本声明 + 锚（`message-bead-chain-entry.test.js` R 组）**显式钉住**。
  //   ★**反向红线**：若将来有人要给本面加 `eventType` 过滤，**必须先回答**"哪些类型会因此静默消失、
  //     以及如何观测到那种消失"（`会典 85 §六 D1：新增读口必须显式声明我消费哪几层`）。
  //   ★**到达门**（`会典 89 §四-3`）**不在此处生效**：召回链全认 `spacetime`（发出辰），全链**无人读**
  //     `messageMeta.arriveAtChen` ⇒ 一颗"还在路上"的信在**她的记忆里**仍按发出辰可见（她是发信人，
  //     理当知道自己说过什么）；**玩家侧**的到达门由 `listInbox` 唯一把关（`message-bead-framework` M2）。
  // ══════════════════════════════════════════════════════════════════════════════
  // ★Q-C（M2·2026-10-26）· 把隐含变显式（会典 85 §六 D1：新增读口必须显式声明我消费哪几层）
  //   为什么下面三处 .select(...) 不含 flesh（这是显式选择，不是遗漏）：
  //   · scanLimit 一次扫 60 颗，移动珠 flesh 约 1~2k 字/颗；若 select 含 flesh => 每轮召回
  //     白拉数十万字符（token/内存双爆），而本面只用 summary 做"记忆点题"。
  //   => 本面只读 summary 作记忆点题；正文只在 M1 的"已 pick 移动珠"上
  //      有界取首段（<=80 字/颗，本次召回所有片段总 <=200 字）（attachMovementFleshLines）。
  //   => 反向红线：若将来要给别的形态（对话/经历/传音）也加正文，必须先回答两问：
  //      ① 为什么要（"记忆点题"不够用在哪）② 预算怎么守（每颗上限/每轮总上限/超了怎么观测）。
  // ★F-42 P2：tainted 排除计数（探针用）——容忍 models 桩无 countDocuments（测试/降级 ⇒ 0），绝不影响召回主链。
  const countTaintedBeads = async (filter) => {
    try {
      if (!models.ChronicleV2 || typeof models.ChronicleV2.countDocuments !== 'function') return 0;
      return await models.ChronicleV2.countDocuments(filter);
    } catch (_) { return 0; }
  };
  const [recent, monthYear, highLayer, taintedCharacterCount] = await Promise.all([
    models.ChronicleV2.find({
      gameId,
      saveId,
      ownerType: 'character',
      ownerId: cid,
      layer: { $lte: 2 },
      // ★F-42 P2（2026-11-27）：封珠声明审计 tainted ⇒ 不进召回（不删历史，只是不消费）
      'metadata.claimsAudit.tainted': { $ne: true }
    })
      .sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1]])
      .limit(cfg.scanLimit)
      .select('summary spacetime createdAt layer layerType ageTag yaoProfile.hexagram eventType subjectiveVersions relationLabel relationMeta beadType entryId ownerId source metadata.toldFrom metadata.toldBy metadata.toldByKind metadata.toldHop metadata.messageCondensed participants metadata.offstage metadata.coupledWith metadata.socialMeta.relatedNPC metadata.relatedNPC')
      .lean(),
    models.ChronicleV2.find({
      gameId,
      saveId,
      ownerType: 'character',
      ownerId: cid,
      layer: { $gte: 3, $lte: 4 },
      'metadata.claimsAudit.tainted': { $ne: true }
    })
      .sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1]])
      .limit(cfg.scanLimit) // 有界查询：月/年珠按年/月节奏产出（12/年 + 1 年珠），60 覆盖 4~5 年含年珠
      .select('summary spacetime createdAt layer layerType ageTag yaoProfile.hexagram eventType subjectiveVersions relationLabel relationMeta beadType entryId ownerId source metadata.toldFrom metadata.toldBy metadata.toldByKind metadata.toldHop metadata.messageCondensed participants metadata.offstage metadata.coupledWith metadata.socialMeta.relatedNPC metadata.relatedNPC')
      .lean(),
    // M UST-FIX 反转时间：世/运/会/元全量取出·不截断（施工令 F-1）
    models.ChronicleV2.find({
      gameId,
      saveId,
      ownerType: 'character',
      ownerId: cid,
      layer: { $gte: 5 },
      'metadata.claimsAudit.tainted': { $ne: true }
    })
      .sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1]])
      .select('summary spacetime createdAt layer layerType ageTag yaoProfile.hexagram eventType subjectiveVersions relationLabel relationMeta beadType entryId ownerId source metadata.toldFrom metadata.toldBy metadata.toldByKind metadata.toldHop metadata.messageCondensed participants metadata.offstage metadata.coupledWith metadata.socialMeta.relatedNPC metadata.relatedNPC')
      .lean(),
    // ★F-42 P2：仅计"被排除的 tainted 珠"数（探针用；不带正文、不改召回）
    countTaintedBeads({
      gameId,
      saveId,
      ownerType: 'character',
      ownerId: cid,
      'metadata.claimsAudit.tainted': true
    })
  ]);
  const beads = [...recent, ...monthYear, ...highLayer];

  const nowDays = now ? toDayAxis(now) : null;
  const picked = [];
  // TD-OBS-P2（2026-08-15 雷放行·三岗修订）：counters 补 day 桶——层 2 日珠（dist 1~7）
  // 原无计数桶（消费暗卫「缺日桶」：QMZ-001 式"看不见"复发面）；随响应透出供观测台面板
  // ★TD-20261010-RECALLWIDEN（P2）：补 `chenDay`（辰层逐日桶实取计数，下标 = 整数日 d）。
  //   `today/yesterday/beforeYesterday` **三键语义与命名一字未动**（= d0/d1/d2 的镜像），
  //   日志行 `桶[today=..,昨=..,前=..]` 与观测台契约零变化（增量字段是纯追加）。
  // ★WIDEN2 并核（自首项）：`chenDay` 若留作**稀疏数组**，其 `.length` = "最高被赋值的下标 + 1"，
  //   不是窗宽 ⇒ 观测台/测试读 `chenDay.length` 会把"窗宽"读成"最大落珠日"（两者差很远：
  //   实测某档 19 槽却读到 8）。★故按**表长**预置 null 槽位，令 `chenDay.length ≡ chenDayMax.length`
  //   （= 窗宽 + 1）——它是**观测字段**，不是判据；`null` 与 `0` 同义（该日无落珠）。
  const counters = { today: 0, yesterday: 0, beforeYesterday: 0, chenDay: Array.from({ length: (cfg.chenDayMax || []).length }, () => null), day: 0, month: 0, year: 0, era: 0, cycle: 0, epoch: 0, origin: 0 };
  let filteredOut = 0; // 被遗忘窗口过滤的珠子数（dist>2 辰珠 / 超桶上限）——窗口观测面（原则五）

  // ★★TD-20261010-WIDEN2（P2）· 乙-「辰层被拒可见」（承 `INV-20261010-NPCRECALL §九-T2` / RECALL-AUDIT §六-2 / 停-7）：
  //   缺口：辰层（layer===1）被窗口拒的珠**连 ID 都不留**——`:filteredOut` 只有一个**总量**，
  //   而 `statOfLayer(layer)` 只在 `layer >= 3` 分支被调用 ⇒ 辰层**不进** `droppedAgeTags`。
  //   ⇒ 生产上"她今天想不起来"与"这段经历从未发生"在日志里**同形**。
  //   本批照 `S4`（"可观测但不改上限"）的先形补一行：**只计数 + 只打一行汇总**（不逐条刷屏）。
  //   ★针形（照 `utils/probeLogger` 成法）：`probe('S54-辰窗-被拒', …)` ⇒ 落 `backend/logs/guanwai-probes.log`
  //     （`[观外实测][S54-辰窗-被拒]` 可 grep）+ 活日志流可见。★**禁 `Logger.debug`**（生产不落盘）。
  //   ★★并核（本批实读）：`S54` 这个号**已被占用**——`xiangResonance.js:522` 有 `S54-相位呼应`。
  //     本处沿用令文点名的**针名全串** `S54-辰窗-被拒`（与 `S54-相位呼应` 不同串 ⇒ grep 可分），
  //     但**号段冲突属实**，已记入本批回执「自首/停手只报」（是否改号段由负责人定）。
  const layerOneDropped = [];   // 辰层被拒：{ id, dist, summary }（★仅本次调用内累积·不跨调用）

  // ── 限流（照本仓针纪律：同 针名 × 同 saveId，60 s 时间桶内只留首条）──
  //   ★为什么必须限流：**辰层被拒是高频事件**（凡窗口外的辰珠每次召回都会命中）⇒ 不限流会把
  //     `guanwai-probes.log` 刷爆。取 60 s 的理由 = 与本仓 `TD-20261005-AURALAYER-P2` 的
  //     `AURA_PROBE_WINDOW_MS`（`experienceContextBuilder.js:41`）**同值沿用**（不新造第二套节奏）。
  //   ★桶内被抑制的条数**不静默丢**：计入**下一条**针文的 `限流抑制=N`（同 AURALAYER 成法）。
  //   ★界：窗口表 > 400 键即清空（防无界增长；清空只影响一轮计数）。★窗口表挂在**模块级**
  //     （`_recallProbeWindows`）——限流的语义就是"跨调用同针同档只留首条"，存局部变量等于没限流。
  const S54_PROBE_WINDOW_MS = 60000;
  const S54_PROBE = 'S54-辰窗-被拒';
  const _s54Window = _recallProbeWindows.get(S54_PROBE) || new Map();
  _recallProbeWindows.set(S54_PROBE, _s54Window);


  // ★★S4（TD-20260916-QIANLONG-TIMEFIX·雷定音「保持 12，但让截断可观测」）：
  //   旧实现 `if (counters.cycle >= cfg.cycleBeadMax) windowSkip = true;` **完全静默** ⇒
  //   第 13 颗运珠**无声消失**（"来路 13 条 vs 记忆 12 条"的根因之一；银蕊恰 13 个运 ⇒
  //   「千载长守不悔」永远进不了记忆链）。现按层登记：候选总数 / 上限 / **被截 ageTag 清单**。
  //   ★铁律：**不改上限**（雷定音保持 12）· **不报错阻挡**（只是"可见"）。
  const layerStats = new Map();   // layerType → { layerType, limit, total, droppedAgeTags: [] }
  const LIMIT_OF_LAYER = {
    1: cfg.todayChenMax, 3: cfg.monthBeadMax, 4: cfg.yearBeadMax, 5: cfg.eraBeadMax,
    6: cfg.cycleBeadMax, 7: cfg.epochBeadMax, 8: cfg.originBeadMax
  };
  const statOfLayer = (layer) => {
    const layerType = LAYER_TYPE_BY_NUM[layer] || String(layer);
    if (!layerStats.has(layerType)) {
      layerStats.set(layerType, { layerType, limit: LIMIT_OF_LAYER[layer] ?? cfg.originBeadMax, total: 0, droppedAgeTags: [] });
    }
    return layerStats.get(layerType);
  };

  // ══════════════════════════════════════════════════════════════════════════════
  // ★★BATCHD · 甲案（雷 2026-09-17 定音）：**先排序、后截断** —— 根治"粒度倒挂"
  //
  // ── 现场根因（主会话只读实测·2026-09-17）────────────────────────────────────
  //   **框架珠**（层 5~8）的真实时间坐标在**高 4 维**（`origin/epoch/cycle/era`），
  //   而**低 4 维是填充值**——实测银蕊 117 颗运珠 **全部** `spacetime = 10-10-16-11 | 20-1-1 h=-1`、
  //   1503 颗世珠 **全部** `20-1-1 h=-1`。
  //   而本通道的**查询排序**只排低 4 维（`spacetime.year DESC, month, day, hour`）
  //   ⇒ 对框架珠**排序完全失效**（全部同键）⇒ Mongo 退化为**自然序（生成序）**。
  //   而**逐层计数上限**在这个退化序上执行（`for (const bead of beads)` 内即截）
  //   ⇒ **保留"生成序前 N" = 最老的 N 颗，丢弃最新的**——实测 `层=cycle 上限=12 实有=13 被截=[第13运]`
  //     （**连"进行中"的那一运都被丢了**）；世层同理（保留第1..24世=最老 24 世，丢第25..167世）。
  //   ⇒ 这就是雷指出的"**按层内条数硬截 ⇒ 粒度倒挂**"的**真实机制**：**近端无细粒度、远端有细粒度**，
  //     与遗忘曲线（近细远粗）**正好相反**。
  //
  // ── 药（最小面·**不改任何上限**·沿用 S4 的可观测性）──────────────────────────
  //   把**排序提到截断之前**，且同层排序键用**8 维总轴**（`toDayAxis` → `toTotalYears`·唯一权威），
  //   而不是只读低 4 维的查询排序：
  //     · 粗层在前（与既有呈现序 `layer DESC` 一致）——层内计数上限是**逐层**的，跨层次序不影响上限；
  //     · 同层**近端优先**（`-dayDistance` 大者在前）——于是"取前 N"= **最近 N 颗**，
  //       被截清单自然变成**最远的那批**（这正是"167 世截 143 不是丢"的正确读法：
  //       丢的是最远的 143 世，那段由**运/会**层覆盖）。
  //   ★对**事件珠**（层 1/2，低 4 维即真实时间）本改动**零变化**：查询序本就是近端优先，排序后同解。
  //   ★上限数字一个未动（`todayChenMax`/`eraBeadMax`/`cycleBeadMax`… 全保持）。
  // ══════════════════════════════════════════════════════════════════════════════
  const _axisDesc = (b) => {
    // 越大 = 越近（`dayDistance` = now - axis ⇒ 取负）
    return nowDays == null ? 0 : -dayDistance(b.spacetime, nowDays);
  };
  const orderedBeads = [...(beads || [])].sort((a, b) => {
    const la = a.layer ?? 1, lb = b.layer ?? 1;
    if (lb !== la) return lb - la;          // 粗层在前（呈现序口径不变）
    return _axisDesc(b) - _axisDesc(a);     // 同层：**近端优先**
  });

  for (const bead of orderedBeads) {
    const layer = bead.layer ?? 1;
    const dist = dayDistance(bead.spacetime, nowDays);
    // ★TD-20261010-RECALLWIDEN（P2）：辰层桶号 = **整数日**。
    //   实测口径（只读·本档 NPC 侧 5196 颗逐颗验）：`toGameDayAxis` 抹 `hour` 且 `Math.round`
    //   ⇒ `dist` **恒为整数**（非整数 0 颗）⇒ 对旧判 `dist === 0/1/2` 而言 `Math.floor` **逐字等价**
    //   （**不是**「浮点相等永不命中」——该结论已被实测否证，见 P2 回执「停手只报①」）。
    //   ★它对本批**新增的数组下标** `chenDayMax[d]` 仍是必要保证：若 `dist` 出现分数，
    //     下标非整数 ⇒ `capOfDay == null` ⇒ 全部辰珠被误判「窗外」＝静默失忆。
    const chenDay = layer === 1 ? Math.floor(dist) : null;

    // 窗口分桶（铁律：只影响呈现取材）
    let windowSkip = false;
    // ★四路召回单路消融开关（2026-12-29）：recallCurve=false ⇒ 不做时间窗截断与桶满上限（用于测遗忘曲线通道净贡献）
    if (!cfg.disableWindowCaps && layer === 1) {
      // ★逐日桶表（唯一生效来源）：`chenDayMax[d]`；`d` 超出表长 ⇒ 窗外（走凝练层/共振穿透）。
      const capOfDay = Array.isArray(cfg.chenDayMax) ? cfg.chenDayMax[chenDay] : null;
      if (capOfDay == null) windowSkip = true; // 窗口外辰珠走凝练层/共振穿透，不进窗口呈现
      else if ((counters.chenDay[chenDay] || 0) >= capOfDay) windowSkip = true;
    } else if (!cfg.disableWindowCaps && layer === 2) {
      if (dist < 1 || dist > cfg.dayBeadMaxDistance) windowSkip = true; // 日珠只覆盖 1~`dayBeadMaxDistance` 天前（WIDEN2 起 = 8）
    } else if (!cfg.disableWindowCaps && layer >= 3) {
      // ★S4：高层桶（月/年/世/运/会/元）统一走"候选计数 + 上限 + 被截清单"
      const stat = statOfLayer(layer);
      stat.total += 1;
      const used = layer === 3 ? counters.month : layer === 4 ? counters.year : layer === 5 ? counters.era
        : layer === 6 ? counters.cycle : layer === 7 ? counters.epoch : counters.origin;
      if (used >= stat.limit) {
        windowSkip = true;
        if (!stat.droppedAgeTags.includes(bead.ageTag || '')) {
          stat.droppedAgeTags.push(bead.ageTag || bead.yaoProfile?.hexagram || String(bead._id || ''));
        }
      }
    } else {
      // 未知高层级防御：宁召不漏·按元级处理
      if (counters.origin >= cfg.originBeadMax) windowSkip = true;
    }
    if (windowSkip) {
      // ★WIDEN2：辰层被拒**留 ID**（改前此处只 `filteredOut++` ⇒ 辰层零痕迹）
      if (layer === 1) {
        layerOneDropped.push({ id: String(bead._id || ''), dist, summary: String(bead.summary || '') });
      }
      filteredOut++;
      continue;
    }

    // 摘要解析：辰珠记忆（封珠即凝产物）优先
    // TD-P40P2（2026-08-13 雷定音）：月/年层（layer≥3）角色通道优先取她的月/年视角
    // ★2026-12-25 第1批（2a）：日层 L2 同理——L2 日视角 viewpoint（第一人称主观产物）已大规模生成（千目凝珠
    //   「每个角色的记忆是各自的」），原 `layer >= 3` 把 L2 挡在门外、回退读第三人称史官顶层 summary，
    //   造成同一角色相邻两行一「我」一「她」混排。现 L2 与日/月/年同读 viewpoint，无则回退原链（不迁移数据）。
    // （subjectiveVersions[charId].viewpoint——凝珠根本，TD-P40P0/P1 生产端产物）
    const sv = bead.subjectiveVersions?.[cid];
    const memory = sv?.memory;
    const layerViewpoint = layer >= 2 ? (sv?.viewpoint || '').trim() : '';
    let summary = (layerViewpoint || memory?.summary || bead.summary || '').trim();
    if (!summary) continue;
    if (!layerViewpoint && !memory?.summary && STUB_RE.test(summary)) continue; // 观法 stub 过滤（仅 fallback 路径）

    // ★★S2（TD-20260916-QIANLONG-TIMEFIX·DESIGN-20260907-QMZ004:86）：召回链**补透出
    //   `ageTag` + `distanceYears`** —— 与来路链/导演链**同口径**（框架珠的"时间"用邵雍层级
    //   + 年距表达，而不是被日距放大的"几十万日前"）。
    //   ★形态判别 `spacetime.hour === -1`（哨兵「映」）与导演链 `promptAssembler:170` **同式**：
    //     框架珠 = 层锚占位（hour=-1）且带 ageTag；事件珠（hour≥0·平铺绝对年）**不走**邵雍标签。
    // ★TD-20260929-CALGUARD（E-1）：改调唯一入口 `isLayerAnchorSpacetime`（实现逐字等价 `sp?.hour === -1`）
    const isFrameworkAnchor = isLayerAnchorSpacetime(bead.spacetime);
    const distanceYears = distanceYearsOf(bead.spacetime, now);

    picked.push({
      beadId: String(bead._id || ''),
      layer,
      layerType: bead.layerType || LAYER_TYPE_BY_NUM[layer] || '',
      dist, // 时间距离（距今天几天）——渲染端标注相对时间用（昨日/前日/X日前）
      gameDate: memory?.gameDate || formatGameDate(bead.spacetime),
      gameHour: memory?.gameHour ?? bead.spacetime?.hour ?? null,
      hexagram: bead.yaoProfile?.hexagram || '',
      summary,
      // ★S2：邵雍层级标签 + 年距（框架珠渲染用；事件珠此两字段无意义但保留零成本）
      ageTag: bead.ageTag || '',
      distanceYears,
      isFrameworkAnchor,
      // TD-P40P2：她的日/月/年视角原文透出（viewpoint 与 summary 同值，渲染/哨点按字段语义取；哨点门另判 layer===3 不混）
      viewpoint: layerViewpoint || undefined,
      eventType: bead.eventType || '',
      // Q-C（M1）：形态判别（仅 movement 补正文；其余形态零影响）
      beadType: bead.beadType || '',
      // CURRENTTRIP：事时/知时必须穿过 picked 白名单；缺 spacetime 不用 createdAt 补。
      entryId: bead.entryId || '',
      ownerId: bead.ownerId || '',
      ...provenanceParticipantField(bead),
      spacetime: bead.spacetime || null,
      source: bead.source || '',
      ...(bead.metadata && bead.metadata.toldFrom ? {
        toldMeta: {
          toldFrom: bead.metadata.toldFrom,
          toldBy: bead.metadata.toldBy || '',
          toldByKind: bead.metadata.toldByKind || 'character',
          toldHop: (typeof bead.metadata.toldHop === 'number') ? bead.metadata.toldHop : 1
        }
      } : {}),
      // QMZ-20260908-RELATIONLABEL：召回拾取 relationLabel(关系标签·召回唤起"与谁什么关系"·附加·不改选择逻辑)
      relationLabel: bead.relationLabel || '',
      relationMeta: bead.relationMeta || undefined,
      // 往来节专槽 + OUTPUTPROVENANCE 最小观外证明集；不整包透传 metadata。
      ...provenanceMetadataField(bead.metadata),
      isMemory: !!memory?.summary // 封珠即凝记忆珠标记（区分当前对话实时珠，A 方案分层渲染用）
    });

    if (layer === 1) {
      // ★逐日桶实取计数（新·观测面）：d0..dN；d0/d1/d2 **同时**进 legacy 三桶（契约不变）
      counters.chenDay[chenDay] = (counters.chenDay[chenDay] || 0) + 1;
      if (chenDay === 0) counters.today++;
      else if (chenDay === 1) counters.yesterday++;
      else if (chenDay === 2) counters.beforeYesterday++;
    } else if (layer === 2) counters.day++; // TD-OBS-P2：层 2 日珠桶（dist 1~7，原无计数）
    else if (layer === 3) counters.month++;
    else if (layer === 4) counters.year++;
    else if (layer === 5) counters.era++;
    else if (layer === 6) counters.cycle++;
    else if (layer === 7) counters.epoch++;
    else if (layer === 8) counters.origin++;
  }

  // TD-P40P2 工序 P2-2：月/年窗与日窗排序——layer 由高到低（年 > 月 > 日 > 辰），
  // 同层按 dist 升序（越近越前）。V8 Array.sort 稳定，同层同 dist 保持查询侧时序（新→旧）。
  // ★注（TD-20260916-QIANLONG-TIMEFIX S1 后）：框架珠的 `dist` 现在由 `toTotalYears` 单一来源算出
  //   ⇒ 同层 13 颗运珠的 `dist` **互不相同**（修前全同 ⇒ 排序退化为查询侧时序）。
  picked.sort((a, b) => (b.layer - a.layer) || (a.dist - b.dist));

  // ★S4：截断可观测量（只报"有被截"的层；保序·layerType 名稳定）
  const truncated = [...layerStats.values()]
    .filter((s) => s.droppedAgeTags.length > 0)
    .map((s) => ({ layerType: s.layerType, limit: s.limit, total: s.total, droppedAgeTags: s.droppedAgeTags }));

  // ★S4·探针：截断**必现**于实测日志（旧实现完全静默）
  for (const t of truncated) {
    try {
      probe('S53-来路-桶截断', `角色=${cid} 层=${t.layerType} 上限=${t.limit} 实有=${t.total} 被截=[${t.droppedAgeTags.join('、')}]`);
    } catch (_) { /* 埋点静默·永不阻塞主链 */ }
  }

  // ★★WIDEN2·S54「辰窗-被拒」（承 RECALL-AUDIT 停-7 / NPCRECALL §九-T2）：**只打一行汇总**，不逐条。
  //   针文七格（逐格含义）：
  //     ① `角色=<cid>`      —— 谁被拒（与 S53 同格，便于横向对账）
  //     ② `被拒=<N>`        —— 本次调用**辰层**被窗口拒的珠数（= 改前 `filteredOut` 里辰层那部分，此前不可分）
  //     ③ `dist分布={d:n,…}`—— **被拒的整日距分布**（判"是窗外"还是"桶满"：整数日无键 ⇒ 落在窗宽之外；
  //                            有键且 n 达 `chenDayMax[d]` ⇒ 桶满即弃。★这是本针相对 S53 的**唯一增量核心**）
  //     ④ `窗=D0..D<表长-1>`—— 本次生效的窗宽（`chenDayMax.length - 1`）＋ d0/d2 两格的**生效上限**
  //                            （★d0/d2 可能被 legacy 三键显式覆盖 ⇒ 必须与 `cfg` 同源打印，不能写死）
  //     ⑤ `扫描=…/…`        —— `layer≤2` 实扫集/`scanLimit`（判"是扫描截断还是窗口拒绝"——本批 scanLimit 60→96 的验收格）
  //     ⑥ `前沿[dist#id前6]` —— 被拒集合里**离窗最近的 ≤6 颗**（★ID 前 6 位：改前"连 ID 都不留"⇒ 这里至少留痕可追；
  //                            只取前 6 位是**长度节制**，不是脱敏——`_id` 非密）
  //     ⑦ `now=<游戏日>`     —— 该次 `now`（★没有它，同一份日志里的 dist 无法回算）
  //   ★限流：同 针名 × 同 saveId · 60 s 桶内只留首条；桶内被抑制数计入下一条 `限流抑制=N`（不静默丢）。
  //   ★失效静默：`probe` 抛 / 不存在 ⇒ 全吞（埋点永不阻塞主链）。
  if (layerOneDropped.length) {
    try {
      const cidKey = saveId ? String(saveId) : '-';
      const tNow = Date.now();
      const prev = _s54Window.get(cidKey);
      if (prev && tNow - prev.at < S54_PROBE_WINDOW_MS) {
        prev.suppressed += 1;
      } else {
        const suppressed = prev ? prev.suppressed : 0;
        if (_s54Window.size > 400) _s54Window.clear();   // 界：防无界增长
        _s54Window.set(cidKey, { at: tNow, suppressed: 0 });
        const distHist = {};
        for (const x of layerOneDropped) distHist[x.dist] = (distHist[x.dist] || 0) + 1;
        const frontier = [...layerOneDropped]
          .sort((a, b) => a.dist - b.dist)
          .slice(0, 6)
          .map(x => `${x.dist}#${x.id.slice(0, 6)}`)
          .join(',');
        probe(S54_PROBE,
          `角色=${cid} 被拒=${layerOneDropped.length}`
          + ` dist分布={${Object.keys(distHist).sort((a, b) => a - b).map(d => `${d}:${distHist[d]}`).join(',')}}`
          + ` 窗=D0..D${cfg.chenDayMax.length - 1} 上限[d0=${cfg.chenDayMax[0]},d2=${cfg.chenDayMax[2]}]`
          + ` 扫描=${recent.length}/${cfg.scanLimit}`
          + ` 前沿[${frontier}]`
          + ` now=${now ? formatGameDate(now) : '无时钟'}`
          + ` 限流窗=${S54_PROBE_WINDOW_MS / 1000}s 限流抑制=${suppressed}`);
      }
    } catch (_) { /* 埋点静默 */ }
  }

  // ★★MEMORY-SEG P2（M-8 · D-15 P-6 · A-12）：`S55-扫描-截断` —— **仅当扫描满**时补一次 count
  //
  //   ── 为什么必须有这只眼（INV-FIRSTMEET §八-2 的缺锚本尊）──────────────────────────
  //   今天 `limit(96)` 满时只有 S54 的 `扫描=96/96`（只报"满了"），**不报"外面还有 245 颗"**；
  //   而"扫描截断"是初见珠（rank 310/341）死因里**最先咬人的那道闸**，且它**连数都不留**
  //   （窗拒至少还有 filteredOut/S54，扫描截断静默）。
  //
  //   ── 口径（P1 B-2 裁决：两个"池"不许混）────────────────────────────────────────
  //   `池=` = **扫描池** = 同扫描 filter 的 countDocuments（本档 341），**不含排序/字段**；
  //   截断 = 扫描池 − 扫描数（本档 245）。★"候选池"（layer=1 ∧ experience = 17）是另一义，
  //   它由新读口 P-1 针的 `候选池=` 报（memorySegmentService），**不在此处**。
  //
  //   ── 成本/回滚（§8.3）─────────────────────────────────────────────────────────
  //   1 次 count / 轮（走既有复合索引前缀，文档级）；`SCAN_TRUNC_PROBE_ENABLED=false` 即回现状。
  //   ★容错（P1 6-5）：桩无 `countDocuments` ⇒ 计 0，**绝不**因桩缺方法抛错被外层 catch 吞掉。
  //   ★限流：同 针名×同 saveId · 60 s 桶内只留首条；桶内被抑制数计入下一条 `限流抑制=N`。
  if (MemorySegmentService.SCAN_TRUNC_PROBE_ENABLED && Array.isArray(recent) && recent.length >= cfg.scanLimit) {
    try {
      const cidKey = saveId ? String(saveId) : '-';
      const tNow = Date.now();
      const prev = _s55Window.get(cidKey);
      if (prev && tNow - prev.at < S55_PROBE_WINDOW_MS) {
        prev.suppressed += 1;
      } else {
        const suppressed = prev ? prev.suppressed : 0;
        if (_s55Window.size > 400) _s55Window.clear();   // 界：防无界增长（同 S54）
        _s55Window.set(cidKey, { at: tNow, suppressed: 0 });
        let scanPool = 0;
        try {
          if (models.ChronicleV2 && typeof models.ChronicleV2.countDocuments === 'function') {
            scanPool = await models.ChronicleV2.countDocuments({
              gameId,
              saveId,
              ownerType: 'character',
              ownerId: cid,
              layer: { $lte: 2 },
              'metadata.claimsAudit.tainted': { $ne: true }
            });
          }
        } catch (_) { scanPool = 0; }
        const cut = Math.max(0, (Number(scanPool) || 0) - recent.length);
        const frontier = recent.slice(-6)
          .map((b) => `${dayDistance(b.spacetime, nowDays)}#${String(b._id || '').slice(0, 6)}`)
          .join(',');
        probe('S55-扫描-截断',
          `角色=${cid} 扫描=${recent.length}/${cfg.scanLimit} 池=${Number(scanPool) || 0}`
          + ` 截断=${cut} 前沿[${frontier}] 限流窗=${S55_PROBE_WINDOW_MS / 1000}s 限流抑制=${suppressed}`);
      }
    } catch (_) { /* 埋点静默·永不阻塞主链 */ }
  }

  // Q-C（M1·方案①）：在已 pick 的珠子（不是 scan 全量）上，对移动珠补取 flesh——
  //   一次 $in 单查，不污染 scan 查询；失败 => 不加片段（不影响召回）。
  try {
    const movementIds = picked.filter(b => b && b.beadType === 'movement' && b.beadId).map(b => b.beadId);
    if (movementIds.length) {
      const fleshDocs = await models.ChronicleV2.find({ _id: { $in: movementIds } })
        .select('flesh beadType').lean();
      const fleshMap = new Map(fleshDocs.map(d => [String(d._id), d.flesh || '']));
      attachMovementFleshLines(picked, fleshMap);
    }
  } catch (e) {
    Logger.warn('[RecallByTimeWindow] 移动珠正文有界补取失败（不加片段，不影响召回）:', e.message);
  }

  return { picked, counters, filteredOut, truncated };
}

/**
 * 共振穿透合流（TD-P39P1）：窗口外共振命中珠追加进 selfBeads 并标记
 * - 窗口内命中已在窗口分桶中（按 beadId 去重），不加标记
 * - 今日共振珠（dist=0）不属「旧珠穿透」，留在共振通道（场域共振渲染），不合流
 */
// P0 共振穿透载荷单变量开关（2026-12-29）：将穿透珠 flesh 中的非息号行按原顺序拼接截断，默认不调用（A 组逐字不变）。
function buildResonanceFleshExcerpt(flesh, maxLen = 140) {
  const s = String(flesh || '');
  if (!s.trim()) return '';
  const lines = s.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^第\d+息$/.test(l));
  return lines.join(' ').slice(0, maxLen);
}

async function mergeResonancePenetration({ gameId, saveId, characterId, characterName = '', selfBeads, resonanceBeadIds, now, resonanceFlesh = false }) {
  if (!Array.isArray(resonanceBeadIds) || !resonanceBeadIds.length || !now) return selfBeads;

  const existing = new Set(selfBeads.map(b => b.beadId));
  // 已在 selfBeads 的共振命中珠：不重复插条，只合并 recallVia 'res'（供四路来源归因）
  for (const rawId of resonanceBeadIds) {
    const rid = String(rawId || '').trim();
    if (!rid) continue;
    const ex = selfBeads.find(b => String(b && b.beadId) === rid);
    if (ex) ex.recallVia = Array.isArray(ex.recallVia) ? (ex.recallVia.includes('res') ? ex.recallVia : [...ex.recallVia, 'res']) : ['res'];
  }
  // BATCH-E E-5（2026-09-17 实封珠复盘）：旧码只按"是否已在 selfBeads"过滤，`''` 这类**空 ID 会通过**
  // ⇒ `_id:{$in:['']}` 抛 CastError ⇒ 外层 catch 把**整批**穿透珠一起丢掉（静默降级吃掉一批）。
  // ① 入口剔除空/垃圾 ID 并留痕；② 查询失败时退化为只查形状合法的 ObjectId（**一条坏 ID 不得连坐整批**）。
  const JUNK_IDS = new Set(['', 'undefined', 'null', '[object Object]', 'NaN']);
  const rawIds = resonanceBeadIds.map(id => (id === null || id === undefined ? '' : String(id).trim()));
  const junkCount = rawIds.filter(id => JUNK_IDS.has(id)).length;
  const pending = [...new Set(rawIds.filter(id => id && !JUNK_IDS.has(id) && !existing.has(id)))];
  if (junkCount) {
    try {
      require('../utils/probeLogger').probe('共振穿透-空ID', '剔除 ' + junkCount + ' 个空/垃圾 ID（不连坐整批）');
    } catch (_) { /* 埋点静默 */ }
  }
  if (!pending.length) return selfBeads;

  try {
    const SELECT_FIELDS = 'summary spacetime layer yaoProfile.hexagram eventType ownerType ownerId entryId source beadType subjectiveVersions metadata.toldFrom metadata.toldBy metadata.toldByKind metadata.toldHop metadata.claimsAudit.tainted participants metadata.offstage metadata.coupledWith metadata.socialMeta.relatedNPC metadata.relatedNPC' + (resonanceFlesh ? ' flesh' : '');
    let hits;
    try {
      hits = await models.ChronicleV2.find({ _id: { $in: pending }, gameId, saveId, 'metadata.claimsAudit.tainted': { $ne: true } })
        .select(SELECT_FIELDS).lean();
    } catch (qErr) {
      const okIds = pending.filter(id => /^[0-9a-fA-F]{24}$/.test(id));
      if (!okIds.length) throw qErr;
      try {
        require('../utils/probeLogger').probe('共振穿透-坏ID重试',
          '原 ' + pending.length + ' 个 ⇒ 合法 ' + okIds.length + ' 个 | ' + String(qErr.message || '').slice(0, 120));
      } catch (_) { /* 埋点静默 */ }
      hits = await models.ChronicleV2.find({ _id: { $in: okIds }, gameId, saveId, 'metadata.claimsAudit.tainted': { $ne: true } })
        .select(SELECT_FIELDS).lean();
    }
    const nowDays = toDayAxis(now);
    for (const bead of hits || []) {
      // YAO-DIR-R1（2026-08-23 雷定音=Bug）：「个人的记忆是个人独有的，她人无法拿到不属于自己的记忆，
      // 即便共振也不该拿到不属于 NPC 自己的记忆」——穿透合流限本人珠；他人珠被拦（如对场景/世界客观珠的
      // 跨角色感应属场景通道/世界层职责，不进「她的记忆」主观容器）。拦截打针供对账。
      const beadOwner = String(bead.ownerId || '');
      // ★2026-12-25 第1批（2b 回正 08-23 施工窄化）：穿透合流只放行「本人 character 珠」且非 tainted——
      //   非本人珠（他人 NPC、world/faction/scene/object/player 等）一律不进个人记忆桶（世界/势力信息走
      //   信息传播正轨：told 听说池 + hasArrived 大势段，不走「此刻想起」）。内存循环也判 tainted 以兼容测试桩。
      const isSelfCharacter = bead.ownerType === 'character' && !!characterId && beadOwner === String(characterId);
      const isTaintedPen = !!(bead.metadata && bead.metadata.claimsAudit && bead.metadata.claimsAudit.tainted === true);
      if (!isSelfCharacter || isTaintedPen) {
        try {
          const { probe } = require('../utils/probeLogger');
          // 2026-08-23 埋点可读性：角色名优先显示（零 IO——由调用方传 characterName，不查库）
          const why = isTaintedPen ? 'tainted排除' : `属=${bead.ownerType || '-'}:${beadOwner || '-'}`;
          probe('共振-越权拦截', '角色=' + (characterName || characterId) + (characterName ? '(' + characterId + ')' : '') + ' 拦下非本人/越权珠=' + String(bead._id) + '（' + why + '）');
        } catch (_) { /* 埋点静默 */ }
        continue;
      }
      const dist = dayDistance(bead.spacetime, nowDays);
      if (dist < 1) continue; // 窗口内/今日珠：非穿透，跳过
      const _svPen = (bead.subjectiveVersions && typeof bead.subjectiveVersions.get === 'function')
        ? bead.subjectiveVersions.get(String(characterId))
        : (bead.subjectiveVersions ? bead.subjectiveVersions[characterId] : null);
      selfBeads.push({
        beadId: String(bead._id || ''),
        layer: bead.layer ?? 1,
        gameDate: formatGameDate(bead.spacetime),
        gameHour: bead.spacetime?.hour ?? null,
        hexagram: bead.yaoProfile?.hexagram || '',
        summary: ((_svPen && (_svPen.memory?.summary || _svPen.viewpoint)) || bead.summary || '').trim(),
        eventType: bead.eventType || '',
        entryId: bead.entryId || '',
        ownerId: bead.ownerId || '',
        ...provenanceParticipantField(bead),
        spacetime: bead.spacetime || null,
        source: bead.source || '',
        beadType: bead.beadType || '',
        ...provenanceMetadataField(bead.metadata),
        ...(bead.metadata && bead.metadata.toldFrom ? { toldMeta: { toldFrom: bead.metadata.toldFrom, ...(typeof bead.metadata.toldHop === 'number' ? { toldHop: bead.metadata.toldHop } : {}) } } : {}),
        // 共振穿透标记：此刻想起，而非一直记得
        recalledByResonance: true,
        recalledAt: { gameDate: formatGameDate(bead.spacetime), distance: dist },
        recallVia: ['res'],
        ...(resonanceFlesh && bead.flesh ? { fleshExcerpt: buildResonanceFleshExcerpt(bead.flesh, 140) } : {})
      });
    }
  } catch (e) {
    Logger.warn('[RecallByTimeWindow] 共振穿透合流失败（跳过，不影响窗口召回）:', e.message);
  }
  return selfBeads;
}

/**
 * 场景通道（故地重游）：当日 closed 对话共享珠 + 近日珠
 * 优雅降级：无 sceneId / 无场景珠 → []
 */
async function recallSceneChannel({ gameId, saveId, sceneId, now, cfg }) {
  if (!sceneId) return [];
  const out = [];

  try {
    // ★TD-20261007-SCENEAURA-BING2（丙-2）：场景通道按**发生地**轴聚合（自身 + 直接子场景）。
    //   依据：`ownerId` 是**归档层**（上达会把凝练产物抬到祖先层），`spacetime.sceneId` 才是**发生地**；
    //   "此地当日/近日发生的事"该按发生地问。★`dialogue` 珠与上达副本**天生不同族**
    //   （副本 `eventType='consolidated'`）⇒ 本支的"排除副本"是既有语义，本批未动。
    const sceneScopeIds = [sceneId, ...(await scenePath.getChildSceneIds(models.Scene, gameId, sceneId) || [])
      .filter(id => id && id !== sceneId)];

    // 当日 closed 对话共享珠（客观记忆：objective.summary 优先）
    const dialogues = await models.ChronicleV2.find({
      gameId,
      saveId,
      ownerType: 'scene',
      'spacetime.sceneId': { $in: sceneScopeIds },
      eventType: 'dialogue',
      'vrc.dialogue_meta.phase': DIALOGUE_PHASE.CLOSED,
      // ★F-42 P2：封珠声明审计 tainted ⇒ 不进场景旧事召回（不删历史）
      'metadata.claimsAudit.tainted': { $ne: true }
    })
      .sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1]])
      .limit(cfg.sceneTodayMax * 4) // 多取防过滤后不足
      // ★TD-20261228-VOICE-TIMESEQ-2（批2）：补 `entryId`（原来漏选 ⇒ 下方 `String(bead.entryId || bead._id)` 恒退成 Mongo `_id`，
      //   R2 按真 `entryId` 与 `sceneExperiences` 去重失效）与 `segments/utteranceTypes`（还原被写死「她先开口」覆盖的真实说话人名）
      .select('summary objective spacetime layer createdAt entryId vrc.dialogue_meta.segments vrc.dialogue_meta.utteranceTypes')
      .lean();

    // ★F-42 P2：场景旧事面 tainted 排除计数 + 消费探针（单行、无正文；失败静默）
    let taintedSceneCount = 0;
    try {
      taintedSceneCount = await countTaintedBeads({
        gameId,
        saveId,
        ownerType: 'scene',
        'spacetime.sceneId': { $in: sceneScopeIds },
        eventType: 'dialogue',
        'metadata.claimsAudit.tainted': true
      });
    } catch (_) { /* 计数失败不影响召回 */ }
    try {
      const { probe } = require('../utils/probeLogger');
      const excluded = (Number(taintedCharacterCount) || 0) + (Number(taintedSceneCount) || 0);
      probe('导演-声明-消费',
        `读口=recallByTimeWindow 排除珠=${excluded} 角色面=${Number(taintedCharacterCount) || 0} 场景面=${Number(taintedSceneCount) || 0} 原因=claimsAudit.tainted`);
    } catch (_) { /* 埋点失败静默 */ }

    const nowDays = now ? toDayAxis(now) : null;
    for (const bead of dialogues || []) {
      if (out.length >= cfg.sceneTodayMax) break;
      const dist = dayDistance(bead.spacetime, nowDays);
      // ★★A-16（2026-10-21 真机）：当日 closed 对话**不进「此地旧事」**。
      //   旧对话摘要逐字含玩家上一场的问句（如“驿站有什么故事”），与新对话同场景时会被导演
      //   当成当前上下文继续写；此处只保留**昨日及以前**的客观旧事。
      //   无 now 的降级仍保持“宁召不漏”（不因缺时钟把历史全丢）。
      if (nowDays != null && dist <= 0) continue;
      if (nowDays == null && dist !== 0) continue;
      let summary = (bead.objective?.summary || bead.summary || '').trim();
      if (!summary) continue;
      // ★TD-20261228-VOICE-TIMESEQ-2：写侧 `initiator==='character'` 硬编码「她先开口：」（`dialogueBeadService`·有测试锁不改写侧），
      //   导致男性角色（实测叶孤寒）先开口珠 summary 印成「她先开口」⇒ 别的 NPC 读「她」误认成自己（3516 银霜）。
      //   读侧只改投影对象文本（不改库）：从 `segments[0].speakerName` 还原真实姓名前缀。
      const segName = String(bead.vrc?.dialogue_meta?.segments?.[0]?.speakerName || bead.vrc?.dialogue_meta?.utteranceTypes?.[0] || '').trim();
      if (segName && /^[她他]先开口：/.test(summary)) {
        summary = `${segName}先开口：${summary.replace(/^[她他]先开口：/, '')}`;
      }
      out.push({
        beadId: String(bead._id || ''),
        entryId: String(bead.entryId || bead._id || ''),
        layer: 1,
        // ★补 `spacetime`：原来只算了 gameDate 却没把 spacetime 放进对象 ⇒ 下游 `_formatSceneTimeLabel` 恒拿不到值、括注恒空
        spacetime: bead.spacetime || null,
        gameDate: formatGameDate(bead.spacetime),
        gameHour: bead.spacetime?.hour ?? null,
        summary,
        source: 'dialogue'
      });
    }

    // 近日珠（既有单入口，含降级链）
    const ChronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
    const recent = await ChronicleQueryEngineV2.queryRecentDaysForScene({
      gameId, saveId, sceneId, currentTime: now, recentDays: cfg.dayBeadMaxDistance, limit: cfg.sceneDayMax,
      excludeTainted: true // 2026-12-25 L-06 补功课：堵住「此地旧事·近日支」tainted 摘要漏回（干净复测实锤）
    });
    for (const bead of recent?.data || []) {
      const summary = (bead.objective?.summary || bead.summary || '').trim();
      if (!summary) continue;
      out.push({
        beadId: String(bead._id || bead.entryId || ''),
        entryId: String(bead.entryId || bead._id || ''),
        layer: bead.layer ?? 2,
        spacetime: bead.spacetime || null,   // ★TD-20261228-VOICE-TIMESEQ-2：补 spacetime（含降级日聚合珠的日期坐标）
        gameDate: formatGameDate(bead.spacetime),
        gameHour: null,
        summary,
        source: 'day'
      });
    }

    // TD-P40P2（2026-08-13 雷定音）：共享月/年珠（客观编年，世界的容器）——
    // 场景通道保留其作用（scene 下客观现实，故地重游/客观 ground truth 载体）。
    // 与角色通道（她的月/年视角）分层互补，四层同构：她的记忆（主观）⊕ 此地旧事（客观）。
    const monthYearBeads = await models.ChronicleV2.find({
      gameId,
      saveId,
      ownerType: 'scene',
      // ★TD-20261007-SCENEAURA-BING2（丙-2）：同轴——按发生地（自身 + 直接子场景）
      'spacetime.sceneId': { $in: sceneScopeIds },
      layer: { $in: [3, 4] },
      // ★★G-2/P0（TD-20261116-ESC-CLEAN·雷裁·WATCH-20261116-SCENEMAP 面③）：esc 上达副本与原件同池——
      //   双计+`[上达] <拼音路径>` 垃圾文本进 prompt；读侧排除副本·原件仍在（零内容损失）；
      //   生产侧 `_escalateToParentScene` 不动·珠不删（观测台可回看）。
      'metadata.escalationType': { $exists: false },
      // 2026-12-25 L-06 补功课：场景召回月年支同排声明审计 tainted 珠（与角色召回月年支同口径）
      'metadata.claimsAudit.tainted': { $ne: true }
    })
      .sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1]])
      .limit(cfg.monthBeadMax + cfg.yearBeadMax)
      // ★★TD-20261116-VR-RENDER（批③·雷裁甲案）：名册透出渲染面——select 白名单补
      //   `metadata.visitRegister`（白名单家族判例③-1：少一个键·下游静默拿不到）
      .select('summary objective spacetime layer metadata.visitRegister')
      .lean();

    let sceneMonthCount = 0;
    let sceneYearCount = 0;
    for (const bead of monthYearBeads || []) {
      const layer = bead.layer ?? 2;
      if (layer < 3) continue; // 防御：查询层已限定 3/4，此处兜底
      if (layer === 3 && sceneMonthCount >= cfg.monthBeadMax) continue;
      if (layer >= 4 && sceneYearCount >= cfg.yearBeadMax) continue;
      const summary = (bead.objective?.summary || bead.summary || '').trim();
      if (!summary) continue;
      out.push({
        beadId: String(bead._id || ''),
        entryId: String(bead.entryId || bead._id || ''),
        layer,
        dist: dayDistance(bead.spacetime, nowDays),
        spacetime: bead.spacetime || null,   // ★TD-20261228-VOICE-TIMESEQ-2：补 spacetime（月/年珠括注同样可渲染）
        gameDate: formatGameDate(bead.spacetime),
        gameHour: null,
        summary,
        source: layer >= 4 ? 'year' : 'month',
        // ★TD-20261116-VR-RENDER（批③）：名册随月珠透出（无名册 null·不误附注）
        visitRegister: bead.metadata?.visitRegister || null
      });
      if (layer === 3) sceneMonthCount++;
      else sceneYearCount++;
    }
  } catch (e) {
    Logger.warn('[RecallByTimeWindow] 场景通道召回失败（降级为空）:', e.message);
    return [];
  }

  return out;
}

/**
 * 时间窗口召回单入口
 *
 * @param {Object} params
 * @param {String} params.gameId / saveId / characterId
 * @param {String} [params.sceneId] - 场景通道（故地重游），空则跳过
 * @param {Object} [params.now] - 游戏内时间（缺省读 UserSave；再缺省窗口退化为今日桶）
 * @param {Object} [params.options]
 * @param {Array<String>} [params.options.resonanceBeadIds] - 共振命中珠 ID（窗口外合流穿透）
 * @param {Object} [params.options.window] - 窗口参数覆盖（P3 标定用）
 * @param {Boolean} [params.options.memorySegment] - ★MEMORY-SEG P2：是否跑「她记得的事」长程只读路（缺省 false）
 * @param {String} [params.options.queryText] - ★MEMORY-SEG P2：玩家本轮原文（B 槽话题命中的唯一来源）
 * @returns {Promise<{ selfBeads: Array, sceneBeads: Array, windowMeta: Object, counters: Object, filteredOut: Number, dedup: Number, truncated: Array, rememberedAnchors: Array }>}
 */
async function recallByTimeWindow({ gameId, saveId, characterId, characterName = '', sceneId = '', now = null, options = {} }) {
  const empty = { selfBeads: [], sceneBeads: [], windowMeta: { version: 'V0', now: null } };
  if (!gameId || !saveId || !characterId) return empty;

  // TD-OBS-P0-1（暗卫复审必改）：silent=true 时跳过 recall-window.log 落盘——
  // 观测台只读查询不写证据日志（E-2/E-3 标定锚点只记录生产召回），守住「只读不污染」红线
  const { silent = false } = options;
  const NativeRecallChannels = require('./nativeRecallChannels');
  const sw = NativeRecallChannels.resolveRecallSwitches(options);
  const cfg = { ...WINDOW_V0, disableWindowCaps: !sw.curve, ...(options.window || {}) };
  // ★关遗忘曲线时间窗开关（RECALL_CURVE=0）时同步放宽 scanLimit 近窗扫描上限，防「窗宽放开了但扫描仍只给最近 96 颗」假消融
  // ★v2.1 校准（2026-12-29）：curve 关闭时 selfBeads 不再消费 selfChannel.picked（见下），scanLimit 保持原值以保 counters 观测语义
  // ★TD-20261010-RECALLWIDEN（P2）：legacy 三键（`todayChenMax`/`yesterdayChenMax`/
  //   `beforeYesterdayChenMax`）仍是**老调用方的显式覆盖面**（`:567` 逐字「窗口参数覆盖（P3 标定用）」）——
  //   显式传入 ⇒ 覆盖 `chenDayMax` 的 d0/d1/d2（零契约破坏）；未传 ⇒ 以 `chenDayMax` 表为准
  //   （表是辰层逐日上限的**唯一生效来源**）。
  const chenDayMax = Array.isArray(cfg.chenDayMax)
    ? cfg.chenDayMax.slice()
    : [cfg.todayChenMax, cfg.yesterdayChenMax, cfg.beforeYesterdayChenMax];
  if (options.window) {
    if (options.window.todayChenMax != null) chenDayMax[0] = options.window.todayChenMax;
    if (options.window.yesterdayChenMax != null) chenDayMax[1] = options.window.yesterdayChenMax;
    if (options.window.beforeYesterdayChenMax != null) chenDayMax[2] = options.window.beforeYesterdayChenMax;
  }
  cfg.chenDayMax = chenDayMax;
  const resolvedNow = now || await resolveNow(saveId);

  const [selfChannel, sceneBeads] = await Promise.all([
    recallSelfChannel({ gameId, saveId, characterId, now: resolvedNow, cfg }),
    recallSceneChannel({ gameId, saveId, sceneId, now: resolvedNow, cfg })
  ]);
  // ★v2.1 真关闭（2026-12-29）：旧版 recallCurve=false 仅放开桶上限并把 recallVia 置 []，导致 376 颗无标签珠全量倾倒（假消融）；
  //   现改为 curve 关闭时遗忘曲线本人珠通道零产出，selfBeads 只由 res/vec/imp 三路合并填入（每颗珠 recallVia 必非空）。生产默认 sw.curve=true 逐字节不变。
  const selfBeads = sw.curve ? selfChannel.picked : [];
  for (const b of selfBeads) b.recallVia = ['curve'];

  // ② 卦象共振穿透通道（独立开关 RECALL_RES）
  if (sw.res) {
    await mergeResonancePenetration({
      gameId, saveId, characterId, characterName, selfBeads,
      resonanceBeadIds: options.resonanceBeadIds || [],
      now: resolvedNow,
      resonanceFlesh: options.resonanceFlesh != null ? options.resonanceFlesh === true : process.env.RECALL_RES_FLESH === '1'
    });
  }

  // ③ 向量召回通道（独立开关 RECALL_VEC · 暗号归向量 · 附 ≤160 字原句摘录）
  if (sw.vec) {
    try {
      const vecItems = await NativeRecallChannels.recallVectorChannel({
        gameId, saveId, characterId,
        queryText: options.queryText || '',
        userId: options.userId || null,
        now: resolvedNow,
        limit: options.vectorLimit || 3
      });
      NativeRecallChannels.mergeChannelItems(selfBeads, vecItems, 'vec', { attachFlesh: true });
    } catch (vErr) {
      Logger.warn('[RecallByTimeWindow] 向量通道合流失败（降级跳过）:', vErr && vErr.message);
    }
  }

  // ④ 重要事件独立保底通道（独立开关 RECALL_IMP · 不受月珠近 2 颗上限限制）
  if (sw.imp) {
    try {
      const impItems = await NativeRecallChannels.recallImportantChannel({
        gameId, saveId, characterId, now: resolvedNow, limit: options.impLimit || 2
      });
      NativeRecallChannels.mergeChannelItems(selfBeads, impItems, 'imp');
    } catch (iErr) {
      Logger.warn('[RecallByTimeWindow] 重要事件通道合流失败（降级跳过）:', iErr && iErr.message);
    }
  }

  // 四路归因汇总针（try/catch · 仅观测不改行为）：curve/res/vec/imp 命中数（含共同命中）与 selfBeads 总数
  try {
    const cnt = { curve: 0, res: 0, vec: 0, imp: 0 };
    for (const b of selfBeads) {
      for (const t of (Array.isArray(b.recallVia) ? b.recallVia : [])) if (cnt[t] !== undefined) cnt[t]++;
    }
    probe('召回-四路', `角色=${characterName || characterId} 开=${sw.curve ? 1 : 0}${sw.res ? 1 : 0}${sw.vec ? 1 : 0}${sw.imp ? 1 : 0} 总=${selfBeads.length} 路命中[curve=${cnt.curve},res=${cnt.res},vec=${cnt.vec},imp=${cnt.imp}]`);
  } catch (_) { /* 针静默 */ }

  // ══════════════════════════════════════════════════════════════════════════════
  // ★★MEMORY-SEG P2（M-1/M-2 · D-2）：她自己的经历珠「长程只读路」（新增读口）
  //
  //   ── 会典 85 §六 D1 显式声明（**必须随代码落一份**，不能只在设计稿里）──────
  //   本读口**只消费**：`ownerType='character' ∧ ownerId=她 ∧ layer===1 ∧ eventType='experience'`；
  //   **不消费（会静默消失，但各有人管）**：`dialogue`（她的记忆/当前息序）、`subjective_sensing`（独白）、
  //   `message`（传音）、`action`（行动珠白名单）、`relationship`（关系近事）、`consolidated`（月/年视角）、
  //   `move`/`yaoChange`/`event_trigger` —— 每一类在 prompt 里都有既有段/读口；**本段不接不是遗漏**。
  //   ★反向红线：将来若要给本读口接新类型，**必须先答**"它原来的读口怎么办、会不会双份"。
  //
  //   ── 边界（G-3「不动既有语义」）────────────────────────────────────────────────
  //   · 只由 `options.memorySegment === true` 显式开启（生产只有 CharacterAgent 感知侧传）；
  //   · **不动**本函数任何窗口/分桶/scanLimit/凝练/开场读口行为；
  //   · 失败 ⇒ 本段零行（`rememberedAnchors=[]`），**不影响** selfBeads/sceneBeads（降级不静默：P-5 针）。
  //   · 去重：与已召回的 `selfBeads` 按 entryId（§4.5-1：同一颗已被窗口渲染，本段不再出）。
  // ══════════════════════════════════════════════════════════════════════════════
  let rememberedAnchors = [];
  if (options.memorySegment === true && MemorySegmentService.isEnabled()) {
    try {
      const segment = await MemorySegmentService.selectRememberedAnchors({
        gameId,
        saveId,
        characterId,
        now: resolvedNow,
        queryText: options.queryText || '',
        excludeEntryIds: selfBeads.map((b) => b && b.entryId).filter(Boolean),
        characterName
      });
      rememberedAnchors = Array.isArray(segment && segment.anchors) ? segment.anchors : [];
    } catch (e) {
      // P-5：取数失败不静默（降级不禁止·静默降级禁止）
      try {
        probe('她记得-取数失败', `角色=${characterName || characterId} 因=${String((e && e.message) || e).slice(0, 80)}`);
      } catch (_) { /* 埋点静默 */ }
      Logger.warn('[RecallByTimeWindow] 她记得的事取数失败（本段零行，不影响召回）:', e && e.message);
    }
  }

  // TD-P40P2 工序 P2-2：同源珠跨通道去重——她的月/年视角已命中 selfChannel 时，
  // 同一 beadId 的共享 summary 不再重复入 sceneChannel（避免双通道重复渲染）。
  const selfBeadIds = new Set(selfBeads.map(b => b.beadId));
  const dedupedSceneBeads = sceneBeads.filter(b => !selfBeadIds.has(b.beadId));
  const sceneDeduped = sceneBeads.length - dedupedSceneBeads.length;

  const windowMeta = { version: 'V0', now: resolvedNow ? formatGameDate(resolvedNow) : null };
  // 窗口分桶观测（2026-08-13 侦察点补埋）——遗忘曲线是否正常工作的客观证据：
  // 各时间桶实际召回条数 + 被窗口过滤的珠子数（无此日志，无法区分「没召回」与「召回被窗口过滤」）
  // TD-P40P2：补场景通道月/年桶 + 跨通道去重计数（E-2/E-3 标定数据锚点）
  const sceneMonthCount = dedupedSceneBeads.filter(b => b.layer === 3).length;
  const sceneYearCount = dedupedSceneBeads.filter(b => b.layer >= 4).length;
  const windowLine = `[RecallByTimeWindow] 窗口召回 ${characterId} now=${windowMeta.now || '无时钟'} 桶[today=${selfChannel.counters.today},昨=${selfChannel.counters.yesterday},前=${selfChannel.counters.beforeYesterday},月=${selfChannel.counters.month},年=${selfChannel.counters.year},世=${selfChannel.counters.era},运=${selfChannel.counters.cycle},会=${selfChannel.counters.epoch},元=${selfChannel.counters.origin}] 场景[月=${sceneMonthCount},年=${sceneYearCount}] filtered=${selfChannel.filteredOut} dedup=${sceneDeduped} selfBeads=${selfBeads.length} sceneBeads=${dedupedSceneBeads.length}`;
  Logger.info(windowLine);
  // 落盘（2026-08-13）：stdout 随进程重启丢失，落盘 recall-window.log 供 E-2/E-3 事后核对
  // TD-OBS-P0-1：silent=true（观测台查询）跳过落盘——证据日志仅记录生产召回
  if (!silent) {
    try {
      const fs = require('fs');
      const path = require('path');
      fs.appendFileSync(path.join(__dirname, '../logs/recall-window.log'), `[${new Date().toISOString()}] saveId=${saveId} gameId=${gameId} ${windowLine}\n`);
    } catch (logErr) { /* 落盘失败静默，不影响主链路 */ }
  }

  // B 层（采样/按需）：recall-trace 只记 id/layer/caller，不记正文；
  //   silent 的独白调用仍记 B 层（否则独白面召回不可观测），但 A 层窗口日志保持静默。
  if (!options.silent || options.caller === 'monologue') {
    logRecallTrace({
      saveId, gameId, characterId,
      caller: options.caller || 'unknown',
      now: windowMeta.now || null,
      counters: selfChannel.counters,
      filteredOut: selfChannel.filteredOut,
      dedup: sceneDeduped,
      truncated: selfChannel.truncated,
      selfBeads,
      sceneBeads: dedupedSceneBeads
    });
  }

  // TD-OBS-P2（2026-08-15 雷放行·三岗方案 a）：响应补 counters/filteredOut/dedup——
  // 观测台召回链路面板数据源（桶分布 + 过滤观测 + 去重观测）；生产调用方（CharacterAgent）
  // 只读 selfBeads/sceneBeads/windowMeta，增量字段零影响（零生产链路改动红线）
  return {
    selfBeads,
    sceneBeads: dedupedSceneBeads,
    windowMeta,
    counters: selfChannel.counters,
    filteredOut: selfChannel.filteredOut,
    dedup: sceneDeduped,
    // ★S4（TD-20260916-QIANLONG-TIMEFIX）：**截断可观测**——`[{ layerType, limit, total, droppedAgeTags }]`
    //   （旧实现静默丢弃第 13 颗运珠；本字段令其**可见**，且**不改上限**、**不报错阻挡**）
    truncated: selfChannel.truncated || [],
    // ★★MEMORY-SEG P2（M-1/M-2）：她自己的经历珠长程路（只读；≤2 颗/角色）。
    //   形状 = `[{ entryId, slot:'anchor'|'topic', dist, body, mode:'flesh'|'summary', timeLabel, openingInstanceId }]`
    //   ⇒ 由 CharacterAgent 挂到 `perception.rememberedAnchors`；两链渲染端从 perception 搭车（零第二次查询）。
    //   ★缺省 `[]`：观测台/独白调用方不传 `options.memorySegment` ⇒ 本字段恒空、零行为。
    rememberedAnchors
  };
}

module.exports = {
  recallRealmExperience,
  firstRealmNarrativeParagraph,
  projectRealmRecallRows,
  REALM_FLESH_MAX_PER_PARAGRAPH,
  REALM_FLESH_BUDGET_TOTAL,
  buildMovementFleshLine,
  attachMovementFleshLines,
  MOVEMENT_FLESH_MAX_PER_BEAD,
  MOVEMENT_FLESH_BUDGET_TOTAL,
  recallByTimeWindow,
  WINDOW_V0,
  // 测试挂点
  // ★TD-20260916-QIANLONG-TIMEFIX S1：旧 `totalDays`（第二套换算）**已删除** ⇒ 挂点改名 `toDayAxis`
  _internals: { toDayAxis, formatGameDate, dayDistance, distanceYearsOf, buildResonanceFleshExcerpt }
};
