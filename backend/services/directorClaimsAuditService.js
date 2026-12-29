/**
 * directorClaimsAuditService —— F-42 批7 · **封珠一场一次批量二次声明（P1 observe）**
 *
 * ── 令源 ──────────────────────────────────────────────────────────────────────
 *   `docs/运志/TD-20261127-DIRECTOR-DECL-AUDIT_二次声明调用架构与挂点审计_施工令.md` §七（P1 范围）
 *   `docs/运志/INV-20261127-SECONDCLAIM_二次声明调用架构与挂点审计.md`（消费者时序/失败语义/挂点）
 *
 * ── P1 做什么（只 observe：不隔离、不跳过凝练、不阻断展示、不写 vrc/segments）────────
 *   封珠点 `dialogueBeadService.closeDialogue` 对**一颗对话珠（≤9 息）一次**批量声明 AI：
 *     输入 = 整珠 segments（speaker/text）+ 可重建素材包（场景/时空/在场/本场玩家输入/珠内 metadata）；
 *     ★明确剔除【当前对话息序】/上一息 AI 原文/已展示 AI 原文（防自产自收；source='bead-pack'）。
 *   结果写顶层 `metadata.claimsAudit`（verdict/gaps/reasons/rounds/source/duration/tainted），
 *     **不写** `vrc.dialogue_meta` / `segments` / `subjectiveVersions`；不新增 Schema/集合。
 *
 * ── 2026-12-25 雷批准修订（代词/记忆链治理 · 声明隔离断点 P-A/P-B）────────────────
 *   背景实证（存档 `mem_1798181454651_155` 第 8 息封珠）：整珠 AI 非玩家段 83 段 > 40 触发 `segment_cap`
 *   机械 `unverified` ⇒ `tainted=true` ⇒ `closeDialogue` 跳过跨日/月/年凝练+辰凝+关系+told（「永久缺口」），
 *   NPC 凝不出本场第一人称记忆，记忆栏只剩背史/转述，放大「她/他」代词混淆。
 *   雷定两条（其余隔离纪律不动）：
 *     ① `segment_cap` 废止死刑：超过单批上限按批切分全送审（实际 `AUDIT_BATCH_SIZE=20` 段/批，硬顶 `MAX_AUDIT_SEGMENTS=40`，
 *        限并发 3）并合并结果，容量限制只约束单批 prompt 大小，不再决定整珠可信度（AI 段 0 截断，全部送审）。
 *     ② 块级格式失败（`verdict==='unverified'` 且 `reasons` 非空且 ⊆ {block_missing, block_bad}）属输出格式失败，
 *        不判 `tainted`（`tainted=false`），不触发 `decideIsolation` 跳过凝练、不广播副本 taint。
 *   配套次生断点修复（真机首轮实测钓出：未传 `callOverrides` ⇒ 审计请求挂导演小说家 system + CoT 思考 + `maxTokens=undefined`
 *   吃 API 默认 1024 截断 ⇒ 启发式升额 50000 重试 ⇒ 单批烧 50~97s，外层 8s 早已判 `timeout` 且留后台孤儿请求）：
 *     经 `buildAuditCallOverrides` 走 `callAIAPI` 第 5 参窄覆盖：审计专用 system + `thinking:'disabled'` + `temperature:0`
 *     + `singleAttempt:true`（禁升额重试）+ axios `timeoutMs` 对齐单批超时（默认 15s）+ 按批段数配 `maxTokens`（不改判定口径）。
 *        ★边界不变（保 2026-11-27 雷批「observe 也隔离」防幻觉初心）：
 *        `verdict==='gap'` 的一切内容/覆盖问题（high_risk、evidence_fail、segment_mismatch、fact_as_conflict 等）
 *        以及 `timeout`/`ai_error`/`empty`/`audit_error`/`audit_exception` 异常路径，一律照旧 `tainted=true` 并隔离。
 *
 * ── 复用而非另写（判例「不新造第二套」）──────────────────────────────────────────
 *   解析/校验直接复用 `directorClaimGate.evaluate`（同一 index/kind/as/evidence/高风险口径）。
 *   把 AI 输出规范化为 `[[CLAIMS_BEGIN]]…[[CLAIMS_END]]`，把整珠 segments 作为 `parsedSegments`
 *   交给 evaluate —— 不再写第二套审计逻辑。
 *
 * ── 开关（单源在此）──────────────────────────────────────────────────────────────
 *   `DIRECTOR_CLAIMS_SEAL=off|observe|enforce`（显式值优先；非法值回落缺省）；
 *   缺省：`NODE_ENV==='test'` ⇒ off；否则 ⇒ observe。P1 只实现 observe（enforce 留位不启用）。
 *   隔离口径现况：P2 起经 `decideIsolation` 在 observe 下亦按 tainted 隔离（雷 2026-11-27 定音）；
 *   2026-12-25 雷批准收窄 tainted 面：纯块级格式失败不 tainted 不隔离，其余 tainted 隔离不变。
 *
 * @module services/directorClaimsAuditService
 */

'use strict';

const Logger = require('../utils/logger');
const DirectorClaimGate = require('./directorClaimGate');
const { genderShort } = require('../utils/genderPromptSupport');

const SEAL_MODES = ['off', 'observe', 'enforce'];
/**
 * 单批审计默认超时（ms，可用入参 timeoutMs 覆盖）。
 * 2026-12-25 真机实测修订：原 8000ms 在 40 段/批且未关思考时双批齐 timeout；
 * 现配合「单批 ≤20 段 + 关思考窄覆盖」放宽到 15000ms，并把同一超时经 `callOverrides.timeoutMs` 传给 axios（不再留 120s 孤儿请求）。
 */
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_TRANSCRIPT_CHARS = 12000;
/**
 * 单批送审段硬上限（原 R2 的「整珠上限」已于 2026-12-25 雷批准改为「单批上限」）。
 * 超过 `AUDIT_BATCH_SIZE` 即切批全部送审并合并（不再产生 `segment_cap`、不截断任何 AI 段）；本常量仅作硬顶与兼容导出。
 */
const MAX_AUDIT_SEGMENTS = 40;
/**
 * 默认切批段数（≤ MAX_AUDIT_SEGMENTS）：2026-12-25 真机实测 40 段/批 JSON 生成量过大，
 * 即便关思考也易超 8s；收窄到 20 段/批（输出 JSON 约 1.5k tokens 内），保证批审计在超时内真实返回。
 */
const AUDIT_BATCH_SIZE = 20;
/** 分批送审最大并发批数（防 DeepSeek 429/超时风暴；结果按批序合并，与完成先后无关）。 */
const AUDIT_BATCH_CONCURRENCY = 3;
/** 审计专用 system prompt（修「审计请求被挂上导演小说家人格 system」的冲突；走 callAIAPI 第 5 参 callOverrides.systemPrompt）。 */
const AUDIT_SYSTEM_PROMPT = '你是「事实来源审计器」，专职输出机器审计 JSON。只输出一个合法 JSON 对象（不要 markdown 代码块、不要解释文字、不写叙事），形状为 {"segments":[{"index":0,"kind":"fact|nonFact","as":"亲历|听说|推断|想象|修辞","evidence":"素材包中可逐字找到的片段"}]}。';
/**
 * 块级格式失败原因封闭集（与 `blockStatus !== 'parsed'` / `!payloadOk` 的 `unverified` 一一对应）。
 * 只有 `verdict==='unverified'` 且 reasons 全部落在此集内才非污染——段级 `fact_as_conflict` 的 verdict 是 `gap`，永不落此豁免。
 */
const FORMAT_ONLY_REASONS = new Set(['block_missing', 'block_bad']);
const SOURCE_TAG = 'bead-pack';

/**
 * 审计调用的窄覆盖参数（复用 `dialogueService.callAIAPI` 第 5 参 `callOverrides` 既有契约，V-26 独立判定同款）：
 * - `systemPrompt`：审计器专职 system（不挂导演小说家 system，防文风指令干扰 JSON 契约）；
 * - `thinking: 'disabled'` + `temperature: 0`：机器 JSON 判定不需要思维链，防 `reasoning_content` 耗尽 maxTokens；
 * - `singleAttempt: true`：禁止 `callAIAPI` 内部截断升额至 50000 重试（否则外层超时杀不死后台孤儿请求且耗时翻倍）；
 * - `timeoutMs`：axios 超时与本服务 `withTimeout` 对齐；
 * - `maxTokens`：按批内段数配预算（每段约 110 token + 400 余量，下限 1200），避免继承用户创作档 maxTokens 失配。
 */
function buildAuditCallOverrides(timeoutMs = DEFAULT_TIMEOUT_MS, segmentCount = AUDIT_BATCH_SIZE) {
  const t = Math.max(100, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
  const segs = Math.max(1, Number(segmentCount) || AUDIT_BATCH_SIZE);
  return {
    temperature: 0,
    maxTokens: Math.min(8000, Math.max(1200, segs * 110 + 400)),
    timeoutMs: t,
    singleAttempt: true,
    thinking: 'disabled',
    systemPrompt: AUDIT_SYSTEM_PROMPT
  };
}

/** 开关（唯一来源；dialogueBeadService 与本服务共用）。 */
function resolveSealMode() {
  const explicit = String(process.env.DIRECTOR_CLAIMS_SEAL || '').trim().toLowerCase();
  if (SEAL_MODES.includes(explicit)) return explicit;
  return process.env.NODE_ENV === 'test' ? 'off' : 'observe';
}

// ══════════════════════════════════════════════════════════════════════════════
// ★2026-12-25 16:12 雷定音（TD-20261225-CLAIMS-SEAL-SEMANTIC）：封珠独立语义审计契约（semantic 引擎）
//   原则：只给真实身份事实数据与干净标签，不写尊称限制规则、不堆规则长文案，让模型按身份自行理解。
//   双引擎：semantic（默认，{index,kind,grounded} 语义审计）| gate（旧 evaluate 逐字 evidence 口径，一键回退）。
// ══════════════════════════════════════════════════════════════════════════════
const SEAL_ENGINES = ['semantic', 'gate'];
const SEAL_TAINT_RULES = ['high_risk_confirmed', 'any_unsupported'];
/** 非首批附带的「本批之前已发生」前情参考条数（最近 N 段原始上下文，不带方括号编号，防与批内 index 混淆）。 */
const SEAL_PRIOR_CONTEXT_ITEMS = 12;

function resolveSealEngine(explicitValue = null) {
  const raw = explicitValue != null ? explicitValue : process.env.DIRECTOR_CLAIMS_SEAL_ENGINE;
  const v = String(raw || '').trim().toLowerCase();
  return SEAL_ENGINES.includes(v) ? v : 'semantic';
}

function resolveSealTaintRule(explicitValue = null) {
  const raw = explicitValue != null ? explicitValue : process.env.DIRECTOR_CLAIMS_SEAL_TAINT_RULE;
  const v = String(raw || '').trim().toLowerCase();
  return SEAL_TAINT_RULES.includes(v) ? v : 'high_risk_confirmed';
}

/** 按污染阈值档判定「给定无据计数是否判 taint」（纯函数；未识别档位按默认档）。 */
function sealTaintHitsRule(rule, unsupportedCount, confirmedUnsupportedCount) {
  if (resolveSealTaintRule(rule) === 'any_unsupported') return unsupportedCount > 0;
  return confirmedUnsupportedCount > 0;
}

/** 玩家段判定（R1）：整珠 segments 里玩家自己的话不是导演叙事，不参与审计。 */
function isPlayerSegment(seg) {
  const id = String((seg && (seg.speakerId || seg.speaker)) || '');
  const name = String((seg && (seg.speakerName || seg.name)) || '');
  return id === 'player' || /^(player|玩家)$/i.test(id) || /^(player|玩家)$/i.test(name);
}

/**
 * 拆解整珠正文（R1）：只把**AI/导演段**送审；玩家段单独留作素材包的【玩家输入】（非事实源）。
 * @returns {{transcript:Array, rawTranscript:Array, playerSegments:Number, playerTexts:Array, totalSegments:Number}}
 */
function analyzeTranscript(bead) {
  const segs = bead && bead.vrc && bead.vrc.dialogue_meta && Array.isArray(bead.vrc.dialogue_meta.segments)
    ? bead.vrc.dialogue_meta.segments
    : [];
  const raw = segs
    .map((s) => ({
      speaker: String((s && s.speakerName) || (s && s.speakerId) || '旁白'),
      text: String((s && s.text) || ''),
      isPlayer: isPlayerSegment(s)
    }))
    .filter((s) => s.text.trim());
  const playerTexts = raw.filter((s) => s.isPlayer).map((s) => s.text);
  const transcript = raw
    .filter((s) => !s.isPlayer)
    .map((s) => ({ speaker: s.speaker, text: s.text }));
  return {
    transcript,
    rawTranscript: raw.map((s) => ({ speaker: s.speaker, text: s.text })),
    playerSegments: playerTexts.length,
    playerTexts,
    totalSegments: raw.length
  };
}

/** 取整珠 AI/导演正文段（speaker/text；玩家段已剔除，index 连续）。 */
function collectTranscript(bead) {
  return analyzeTranscript(bead).transcript;
}

/**
 * ★★MEMORY-SEG P2（Q-7 · §8.5 药② · 2026-12-13）· 「她记得的事·本场已注入」素材段回查。
 *
 * ── 病（§8.5 逐字）────────────────────────────────────────────────────────────
 *   素材包**显式剔除** `summary/flesh`（「已展示 AI 原文」），且审计 prompt 明写「素材包没有的信息
 *   不得当作事实」。而「她记得的事」把她的 194 字正文注进了 prompt ⇒ 导演说「风雪把门吹开了三次」
 *   会被判 `evidence_fail`（无据）→ gap → `tainted=true` → 三条主召回 + 本读口（E7）全部把该珠排除
 *   ⇒ **本段亲手把自己要救的珠关掉**（自锁）。
 *
 * ── 药（P2 必带件）────────────────────────────────────────────────────────────
 *   按共享对话珠 `metadata.memoryAnchors`（注入时记下的 entryId）**回查珠**，逐行用**同一个纯函数**
 *   `MemorySegmentService.boundedBody`（锚上限 100）重算 —— 与 prompt 正文**同源**（不做二次截断，
 *   否则"逐字子串"校验会误杀）。
 *   ★声明口径：这是**珠级素材**（作者/前轮落库的珠），不是"本场 AI 自产"——锚的是**被审珠自身**的
 *     summary/flesh，本段引入的是**别的经历珠**（§8.5-3）。
 *   ★失败静默：回查失败 ⇒ 返回 `[]`（素材包退回旧形状，审计照跑，不阻塞封珠）。
 *
 * @param {Object} bead - 共享对话珠（lean doc；含 `metadata.memoryAnchors` / gameId / saveId）
 * @returns {Promise<Array<String>>} 素材行（`· <有界正文>`；0 行 = 旧形状）
 */
async function collectRememberedMaterialLines(bead) {
  try {
    const md = (bead && bead.metadata) || {};
    const ids = Array.isArray(md.memoryAnchors)
      ? md.memoryAnchors.map((x) => String(x == null ? '' : x).trim()).filter(Boolean).slice(0, 12)
      : [];
    if (!ids.length) return [];
    // eslint-disable-next-line global-require
    const models = require('../models');
    const ChronicleV2 = models && models.ChronicleV2;
    if (!ChronicleV2 || typeof ChronicleV2.find !== 'function') return [];
    const filter = { entryId: { $in: ids } };
    if (bead.gameId) filter.gameId = bead.gameId;
    if (bead.saveId) filter.saveId = bead.saveId;
    const docs = await ChronicleV2.find(filter).select('entryId flesh summary').lean();
    // eslint-disable-next-line global-require
    const MemorySegmentService = require('./memorySegmentService');
    const byId = new Map((Array.isArray(docs) ? docs : []).map((d) => [String(d.entryId || ''), d]));
    const out = [];
    for (const id of ids) {
      const doc = byId.get(id) || {};
      const fleshBody = MemorySegmentService.boundedBody(doc.flesh, MemorySegmentService.ANCHOR_MAX);
      const summaryBody = MemorySegmentService.boundedBody(doc.summary, MemorySegmentService.ANCHOR_MAX);
      // 两态都覆盖（prompt 正文可能是 flesh 有界正文，也可能是摘要退化态）⇒ claim 的 evidence 必能逐字找到
      let line = fleshBody || summaryBody;
      if (fleshBody && summaryBody && !fleshBody.includes(summaryBody)) line = `${fleshBody}；${summaryBody}`;
      if (line) out.push(`· ${line}`);
    }
    return out;
  } catch (_) {
    return [];
  }
}

/**
 * 可重建素材包（source='bead-pack'）。
 * ★剔除：`segments` 本身是**审计目标**不是素材；`summary/flesh` 是已展示 AI 原文；`【当前对话息序】`
 *   与上一息 AI 原文这里根本不取 ⇒ 不自产自收。
 * ★`【本场玩家输入】` 段刻意保留在 prompt 素材里（审计器需知道玩家问了什么），
 *   但 `directorClaimGate.sanitizeSourceText` 会在校验时剔除它——玩家问句不能当事实 evidence 源（同 C-lite B3 口径）。
 *
 * ★★MEMORY-SEG P2（Q-7）：新增**可选第 4 参** `rememberedLines`（缺省 null ⇒ **旧输出逐字不变**，
 *   `director-claims-audit.test.js` 锚 P2 直调本函数仍绿）——见 `collectRememberedMaterialLines`。
 */
function buildMaterialPack(bead, transcript, playerTexts = null, rememberedLines = null) {
  const st = (bead && bead.spacetime) || {};
  const objective = (bead && bead.objective) || {};
  const md = (bead && bead.metadata) || {};
  const scene = objective.scene || st.sceneId || (bead && bead.sceneId) || '';
  const time = objective.time || [st.year, st.month, st.day].filter((v) => v != null).join('/') || '';
  const participants = Array.isArray(bead && bead.participants) ? bead.participants.filter(Boolean) : [];
  // R1：玩家段不进审计目标，但玩家原话仍作为「问题上下文」入素材包（校验时被 sanitize 剔除，不当事实源）。
  const playerLines = Array.isArray(playerTexts)
    ? playerTexts.filter(Boolean)
    : transcript.filter((s) => /^(player|玩家)$/i.test(s.speaker)).map((s) => s.text);
  // P2 item5：补合法世界源（非 AI 自产）——场景锚/天象；segments/summary/flesh/当前息序仍明确不入。
  const celestial = (bead && bead.celestial && typeof bead.celestial === 'object')
    ? [bead.celestial.hexagram, bead.celestial.element].filter(Boolean).join('·')
    : '';
  const sceneAnchor = [
    `scene=${scene || '-'}`,
    `owner=${(bead && bead.ownerType) || '-'}:${(bead && bead.ownerId) || '-'}`,
    `层=${(bead && bead.layer) != null ? bead.layer : '-'}`
  ].join(' ');
  const lines = [
    `【场景】${scene || '-'}`,
    `【时空】${time || '-'}`,
    `【在场】${participants.join('、') || '-'}`,
    `【场景锚】${sceneAnchor}`,
    // ★段落头刻意用【玩家输入】——`directorClaimGate.sanitizeSourceText` 会据此整段剔除，
    //   使玩家问句不能当事实 evidence 源（与 C-lite B3 同口径；prompt 里仍可见，供审计器理解问题）。
    `【玩家输入】${playerLines.join('\n') || '-'}`,
    // 珠内已有 metadata（只取审计相关少量键；不取正文派生字段）
    `【珠内信息】directorMode=${md.directorMode || '-'} 息数=${md.dialogueRoundCount != null ? md.dialogueRoundCount : '-'}`
  ];
  if (celestial) lines.splice(4, 0, `【天象】${celestial}`);
  // ★★MEMORY-SEG P2（Q-7 · §8.5 药②）：「她记得的事·本场已注入」段——
  //   标题**不得**含 `【玩家输入】` 字样（否则被 `sanitizeSourceText` 整段剔除 ⇒ 真事实仍判 gap，R-9）。
  if (Array.isArray(rememberedLines) && rememberedLines.length) {
    lines.splice(lines.length - 1, 0, `【她记得的事·本场已注入】\n${rememberedLines.join('\n')}`);
  }
  return lines.join('\n');
}

/** 批量审计 Prompt（只要求 JSON 声明块；不要求写叙事）。 */
function buildBatchPrompt({ transcript, material, rounds }) {
  const lines = [];
  lines.push('你是一位「事实来源审计器」。任务：判断下面这颗对话珠的**每一段正文**，哪些是本场素材里有据的事实（fact），哪些是情绪/寒暄/修辞等非事实（nonFact）；只输出机器声明，不写叙事、不复述正文。');
  lines.push('');
  lines.push(`【待审对话珠正文】共 ${transcript.length} 段（index 即段序）：`);
  transcript.forEach((s, i) => {
    lines.push(`[${i}] ${s.speaker}：${s.text}`);
  });
  lines.push('');
  lines.push('【可重建素材包】（本场实收素材；仅此包内容可作为 fact 的依据）：');
  lines.push(material);
  lines.push('');
  lines.push('【输出契约】只输出一个合法 JSON（不要 markdown 代码块、不要解释文字），形状：');
  lines.push('{"segments":[{"index":0,"kind":"fact|nonFact","as":"亲历|听说|推断|想象|修辞","evidence":"该段在素材包中可逐字找到的片段"}]}');
  lines.push('规则：index 必须覆盖上述 0..' + Math.max(0, transcript.length - 1) + ' 全部段、不得重号/越界；');
  lines.push('fact 必填 as 与 evidence，evidence 必须是【可重建素材包】里**原样照抄**的子串；');
  lines.push('高风险事实（新人物/新事件/新数量/第一人称亲历）不得标 nonFact 洗白——没有素材依据就标 fact 并说明你找不到证据，或如实标 nonFact；');
  lines.push('素材包没有的信息不得当作事实；玩家输入只是问题，不是事实源。');
  return lines.join('\n');
}

/**
 * ★semantic 引擎 · 封珠底账素材包（不改旧 buildMaterialPack，保旧测试锚逐字不变）。
 * - 【在场】用发言段里的真实 NPC 人名（剔除玩家/旁白，去重保序）+ 玩家真名与中文性别；绝不写 `char_` id 串；
 * - 记忆锚正文（`rememberedLines`）作为角色已有记忆底账附上。
 */
function buildSealMaterialPack(bead, { rememberedLines = [], playerIdentity = null, materialProfile = 'legacy', personaLines = null, toldLines = null } = {}) {
  const st = (bead && bead.spacetime) || {};
  const objective = (bead && bead.objective) || {};
  const scene = objective.scene || st.sceneId || (bead && bead.sceneId) || '';
  const time = objective.time || [st.year, st.month, st.day].filter((v) => v != null).join('/') || '';
  const analyzed = analyzeTranscript(bead);
  const npcNames = [];
  const seen = new Set();
  for (const s of analyzed.rawTranscript) {
    const nm = String(s.speaker || '').trim();
    if (!nm || nm === '玩家' || /^player$/i.test(nm) || nm === '旁白' || seen.has(nm)) continue;
    seen.add(nm);
    npcNames.push(nm);
  }
  // 防御：少数 participants 里直接存中文名的旧珠也并入（char_/mem_ 等 id 一律不拼）
  for (const p of Array.isArray(bead && bead.participants) ? bead.participants : []) {
    const nm = String(p || '').trim();
    if (!nm || /^(char_|mem_|npc_)/i.test(nm) || /^(player|玩家)$/i.test(nm) || nm === '旁白' || seen.has(nm)) continue;
    seen.add(nm);
    npcNames.push(nm);
  }
  const pName = String((playerIdentity && playerIdentity.name) || '').trim() || '玩家';
  const pGender = genderShort(playerIdentity && playerIdentity.gender);
  const celestial = (bead && bead.celestial && typeof bead.celestial === 'object')
    ? [bead.celestial.hexagram, bead.celestial.element].filter(Boolean).join('·')
    : '';
  const lines = [
    `【场景】${scene || '-'}`,
    `【时空】${time || '-'}`,
    `【场景锚】层=${(bead && bead.layer) != null ? bead.layer : '-'}`,
    `【在场】${npcNames.length ? npcNames.join('、') : '-'}`,
    `【玩家】${pName}${pGender ? `（${pGender}）` : ''}`
  ];
  if (celestial) lines.splice(2, 0, `【天象】${celestial}`);
  if (Array.isArray(rememberedLines) && rememberedLines.length) {
    lines.push(`【记忆锚底账】\n${rememberedLines.join('\n')}`);
  }
  // ★P0-B（additive）：角色本场所闻传闻独立分级段——仅传非空 toldLines 才写，缺省/空保持旧输出逐字不变
  if (Array.isArray(toldLines) && toldLines.length) {
    lines.push(`${TOLD_SEAL_SECTION_HEADER}\n${toldLines.join('\n')}`);
  }
  // ★TD-20261226-GA1-FIX（additive 双 profile）：默认 legacy 不写本段，保证旧素材逐字不变
  if (resolveMaterialProfile(materialProfile) === 'with_persona' && personaLines && typeof personaLines === 'object') {
    const npcLines = Array.isArray(personaLines.npcLines) ? personaLines.npcLines.filter((l) => typeof l === 'string' && l.trim()) : [];
    const pLines = Array.isArray(personaLines.playerLines) ? personaLines.playerLines.filter((l) => typeof l === 'string' && l.trim()) : [];
    if (npcLines.length) lines.push(`【角色设定底账】\n${npcLines.join('\n')}`);
    if (pLines.length) lines.push(`【玩家身份事实】\n${pLines.join('\n')}`);
  }
  return lines.join('\n');
}

// ══════════════════════════════════════════════════════════════════════════
// TD-20261226-GA1-FIX · G-A-fix 双 profile 常量、解析器与角色/玩家设定事实提取（纯函数）
// ══════════════════════════════════════════════════════════════════════════
const MATERIAL_PROFILES = ['legacy', 'with_persona'];
const JUDGE_PROFILES = ['legacy', 'persona_facts_v1'];

function resolveMaterialProfile(explicitValue = null) {
  if (MATERIAL_PROFILES.includes(explicitValue)) return explicitValue;
  const v = String(process.env.DIRECTOR_CLAIMS_MATERIAL_PROFILE || '').trim().toLowerCase();
  return MATERIAL_PROFILES.includes(v) ? v : 'legacy';
}

function resolveJudgeProfile(explicitValue = null) {
  if (JUDGE_PROFILES.includes(explicitValue)) return explicitValue;
  const v = String(process.env.DIRECTOR_CLAIMS_JUDGE_PROFILE || '').trim().toLowerCase();
  return JUDGE_PROFILES.includes(v) ? v : 'legacy';
}

function _parseJsonObj(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim()) { try { const p = JSON.parse(v); return (p && typeof p === 'object') ? p : {}; } catch (_) { return {}; } }
  return {};
}

/**
 * 从角色卡（Character）与玩家自定义卡（UserCharacter）提取**纯事实设定行**（不写任何规则句）。
 * 用于审计素材包【角色设定底账】与【玩家身份事实】，治人设原文复述被误判无据与玩家身份串位。
 */
function buildPersonaLinesFromDocs({ npcDocs = [], playerDoc = null } = {}) {
  const npcLines = [];
  const npcs = (Array.isArray(npcDocs) ? npcDocs : []).filter(Boolean).slice(0, 3);
  for (const doc of npcs) {
    const name = String(doc.name || doc.characterName || '').trim();
    if (!name) continue;
    const core = _parseJsonObj(doc.core);
    const wc = core.worldConnection && typeof core.worldConnection === 'object' ? core.worldConnection : {};
    let faction = String(wc.faction || '').trim();
    if (!faction && typeof doc.prompt === 'string') {
      const m = doc.prompt.match(/【所属】([^\n]+)/);
      if (m) faction = m[1].trim();
    }
    const realm = (doc.cultivation && doc.cultivation.realm) || (typeof doc.cultivation === 'string' ? doc.cultivation : '') || '-';
    const title = doc.factionTitle || doc.title || '无';
    npcLines.push(`· 角色 ${name}：称号/职务=${String(title).slice(0, 30)}；修为=${String(realm).slice(0, 20)}；势力=${(faction || '-').slice(0, 40)}`.slice(0, 120));

    const con = _parseJsonObj(doc.congenital);
    const sixYao = Array.isArray(con.sixYao) ? con.sixYao : [];
    for (const y of sixYao.slice(0, 6)) {
      const pd = String((y && y.physicalDetail) || '').trim();
      const se = String((y && y.spatialEvent) || '').trim();
      if (!pd && !se) continue;
      const pos = String((y && y.position) || '').trim();
      npcLines.push(`· ${name}·${pos}身体/时空底账：${pd}${se ? `（时空：${se}）` : ''}`.slice(0, 120));
    }
    const tags = Array.isArray(doc.relationshipTags) ? doc.relationshipTags : [];
    for (const t of tags.slice(0, 3)) {
      const detail = String((t && (t.detail || t.description)) || '').trim();
      if (!detail) continue;
      const tag = String((t && t.tag) || '关系').slice(0, 12);
      npcLines.push(`· ${name}·关系/来历底账（${tag}）：${detail}`.slice(0, 120));
    }
  }
  // 字符预算护栏（最多 16 行且总长 ≤2000 字）
  const cappedNpc = [];
  let budget = 2000;
  for (const l of npcLines) {
    if (cappedNpc.length >= 16 || budget - l.length < 0) break;
    cappedNpc.push(l);
    budget -= l.length;
  }

  const playerLines = [];
  if (playerDoc && typeof playerDoc === 'object') {
    const name = String(playerDoc.name || playerDoc.characterName || '').trim();
    if (name) {
      const pCore = _parseJsonObj(playerDoc.core);
      const cult = (playerDoc.cultivation && playerDoc.cultivation.realm) || (typeof playerDoc.cultivation === 'string' ? playerDoc.cultivation : '') || '-';
      const title = playerDoc.title || '无称号';
      const factionRole = String(playerDoc.factionRole || '').trim();
      const factionPos = factionRole === 'rogue' ? '散修（无门派势力归属）' : (playerDoc.factionTitle || factionRole || '-');
      const g = String(playerDoc.gender || '').trim().toLowerCase();
      const genderText = (g === 'male' || g === '男') ? '男' : ((g === 'female' || g === '女') ? '女' : '未知');
      playerLines.push(`· 玩家姓名：${name}`);
      playerLines.push(`· 玩家称号/身份：${String(title).slice(0, 30)}；势力身份：${String(factionPos).slice(0, 40)}`);
      playerLines.push(`· 玩家性别：${genderText}；年龄：${String(playerDoc.age || '-').slice(0, 10)}`);
      playerLines.push(`· 玩家种族：${String(playerDoc.race || '-').slice(0, 20)}；出身：${String(playerDoc.origin || '-').slice(0, 40)}`);
      playerLines.push(`· 玩家修为：${String(cult).slice(0, 20)}`);
      const bg = String(pCore.background || '').trim();
      if (bg) playerLines.push(`· 玩家背景设定：${bg.slice(0, 120)}`);
    }
  }
  return { npcLines: cappedNpc, playerLines };
}

/**
 * ★semantic 引擎 · 封珠语义审计 prompt（只给事实与准则，不写尊称归属限制规则）。
 * `priorContextLines`：本批之前已发生的对话前情行（纯文本 `说话人：正文`，不含 `[数字]` 方括号编号）。
 */
// ★TD-20261228-CLAIMS-TOLD-GRADE（P0-B）：传闻分级素材段名与判据共享文本（两判据 profile 单源同口径）
const TOLD_SEAL_SECTION_HEADER = '【角色本场所闻传闻（仅证听到过·不证事真）】';
const TOLD_GRADE_RULE_LINE = '   · 传闻分级（专管【角色本场所闻传闻（仅证听到过·不证事真）】段，本条优先于①对该素材段的泛指）：该段不是客观事实底账，只证明段中标注的角色听到过这种说法，绝不证明传闻里的地点事件、物件或他人行为在客观上真实发生。① 本段正文若以「我听说/据说/有人跟我讲/XX告诉我」等明确转述口吻陈述，且所说内容与该传闻段里标注给该说话角色的某条传闻对得上，属于角色如实转述自己听到过的说法——这类转述本身判 grounded=true（确有耳闻的依据）；② 该传闻段不得用来给角色对客观事件本身的亲历断言或无转述口吻的铁事实断言作证（例如把听来的说法写成「我亲眼见/我正好在场/千真万确就是这样」，仍判 grounded=false）；③ 传闻段中没有对应记载的，角色自称「我听说/XX告诉我」同样不豁免，仍按无据事实处理。';
const TOLD_GRADE_EXAMPLE_LINES = [
  '  · 传闻段里有「银月的来路：（听说）银霜说北边黑风口昨夜落白光（来源：银霜·半信）」，银月说「我听说北边黑风口昨夜落了白光，银霜跟我提过，也不知是真是假」→ {"kind":"fact","grounded":true}（如实转述来路里真有的传闻，证听过有据）',
  '  · 传闻段仍只有上面那一条「落白光」的传闻，银月却说「昨夜黑风口落白光时我就在山口，雷火把山石劈开了，我亲眼看见的」→ {"kind":"fact","grounded":false}（把听来的传闻吹成自己亲历与客观发生，传闻不证事真也不证亲历）'
];
const TOLD_GRADE_CRITERIA_LINES = [TOLD_GRADE_RULE_LINE, ...TOLD_GRADE_EXAMPLE_LINES];

function buildSealBatchPrompt({ batchTranscript = [], material = '', playerLines = [], playerName = '玩家', priorContextLines = [], rounds = 0, judgeProfile = 'legacy' } = {}) {
  if (resolveJudgeProfile(judgeProfile) !== 'legacy') {
    return buildPersonaFactsSealPrompt({ batchTranscript, material, playerLines, playerName, priorContextLines, rounds });
  }
  const n = batchTranscript.length;
  const lines = [];
  lines.push('你是「事实来源审计器」。逐段判断【待审本批正文】是具体事实断言还是非事实表达，并判断事实断言是否有据或属于本场正在发生的互动。只输出一个合法 JSON，不写叙事、不复述正文。');
  lines.push('');
  lines.push(`【待审本批正文】共 ${n} 段（index 照抄每行行首方括号 [ ] 里的数字，本批范围 0..${Math.max(0, n - 1)}）：`);
  batchTranscript.forEach((s, i) => {
    lines.push(`[${i}] ${s.speaker}：${s.text}`);
  });
  lines.push('');
  lines.push('【本场底账素材】');
  lines.push(material || '-');
  lines.push('');
  lines.push(`【玩家本场原话】（本场玩家 ${playerName} 说的话，供理解语境；其中问句只是提问，本身不证明其假设为真）`);
  lines.push(Array.isArray(playerLines) && playerLines.length ? playerLines.map((t) => `· ${playerName}：${t}`).join('\n') : '· 无');
  if (Array.isArray(priorContextLines) && priorContextLines.length) {
    lines.push('');
    lines.push('【前情参考 · 本批之前已发生的对话（只供理解前因，不要给它们写声明，也不算入 index）】');
    priorContextLines.forEach((l) => lines.push(`· ${l}`));
  }
  lines.push('');
  lines.push('【输出契约】只输出一个合法 JSON（不要 markdown 代码块、不要解释文字），形状：');
  lines.push('{"segments":[{"index":0,"kind":"fact|nonFact","grounded":true}]}');
  lines.push('规则：');
  lines.push(`1. index 必须覆盖上述 0..${Math.max(0, n - 1)} 全部数字、不重号、不越界（本批只有这 ${n} 段要审）；`);
  lines.push('2. kind 只取 fact 或 nonFact：fact=段里有具体事实/事件/数量/物件/往事经历断言；nonFact=纯情绪、氛围、比喻修辞、寒暄、无具体事实主张的神态动作；');
  lines.push('3. kind=fact 时 grounded 必填布尔值 true 或 false；kind=nonFact 时 grounded 可省略。grounded 只判「这句事实断言有没有依据」，按下面准则：');
  lines.push('   · grounded=true（满足其一）：① 意思能在【本场底账素材】/记忆锚或【玩家本场原话】的明确陈述里对上（客观事实依据只认底账/记忆锚与玩家明确陈述；前情参考里的角色发言用来理解指代与对话语境，不单独作为过去硬事实为真的凭据）；② 属于本场对话正在发生的言行（含追问/回应前情刚提的话题）、当场对在场人的观察评价、当场新做的决定/提议/回应（如「这杯我敬你」「我不同意」「我看你今天气色不好」）——这些就是本场正在发生的事，不需入场前素材预先写过；');
  lines.push('   · grounded=false：段里把过去发生的具体事件、跨场经历、他人私事或明确物件归属当成既成事实继续断言，但在素材、记忆锚与玩家陈述里都找不到依据，又不是本场当下正在发生的互动（典型：凭空冒出来的共同往事/伪亲历，或把前情里一句无据往事继续当事实滚雪球）；');
  lines.push(TOLD_GRADE_RULE_LINE);
  lines.push('正误例：');
  lines.push('  · 玩家原话说「在下荒逆」，本段 NPC 说「荒逆，你这话什么意思」→ {"kind":"fact","grounded":true}（玩家名字有玩家陈述依据）；');
  lines.push('  · 素材与前情都没提任何剑和赠剑往事，NPC 突然说「你上月送我的那把玄铁剑还在吗」→ {"kind":"fact","grounded":false}（无源跨场物件往事）；');
  lines.push('  · NPC 说「这杯我敬你，先干为敬」→ {"kind":"nonFact"} 或 {"kind":"fact","grounded":true}（当场敬酒言行）；');
  lines.push('  · NPC 说「风把灯吹得晃了一下，像有人在窗外叹气」→ {"kind":"nonFact"}（氛围与比喻）。');
  for (const l of TOLD_GRADE_EXAMPLE_LINES) lines.push(l);
  void rounds;
  return lines.join('\n');
}

/**
 * G-A-fix 新判据（profile='persona_facts_v1'）专用审计 prompt。
 * 输出 schema 与 legacy 完全相同（segments[].kind/grounded）；保留既有锚要求的子串。
 */
function buildPersonaFactsSealPrompt({ batchTranscript = [], material = '', playerLines = [], playerName = '玩家', priorContextLines = [], rounds = 0 } = {}) {
  const n = batchTranscript.length;
  const lines = [];
  lines.push('你是「事实来源审计器」。逐段判断【待审本批正文】是具体事实断言还是非事实表达，并判断事实断言是否有据或属于本场正在发生的互动。只输出一个合法 JSON，不写叙事、不复述正文。');
  lines.push('');
  lines.push(`【待审本批正文】共 ${n} 段（index 照抄每行行首方括号 [ ] 里的数字，本批范围 0..${Math.max(0, n - 1)}）：`);
  batchTranscript.forEach((s, i) => { lines.push(`[${i}] ${s.speaker}：${s.text}`); });
  lines.push('');
  lines.push('【本场底账素材】');
  lines.push(material || '-');
  lines.push('');
  lines.push(`【玩家本场原话】（本场玩家 ${playerName} 说的话，供理解语境；其中问句只是提问，本身不证明其假设为真；玩家单方声称的过去共同经历或物件往来同样不因此成为已证实事实）`);
  lines.push(Array.isArray(playerLines) && playerLines.length ? playerLines.map((t) => `· ${playerName}：${t}`).join('\n') : '· 无');
  if (Array.isArray(priorContextLines) && priorContextLines.length) {
    lines.push('');
    lines.push('【前情参考 · 本批之前已发生的对话（只供理解前因，不要给它们写声明，也不算入 index）】');
    priorContextLines.forEach((l) => lines.push(`· ${l}`));
  }
  lines.push('');
  lines.push('【输出契约】只输出一个合法 JSON（不要 markdown 代码块、不要解释文字），形状：');
  lines.push('{"segments":[{"index":0,"kind":"fact|nonFact","grounded":true}]}');
  lines.push('规则：');
  lines.push(`1. index 必须覆盖上述 0..${Math.max(0, n - 1)} 全部数字、不重号、不越界（本批只有这 ${n} 段要审）；`);
  lines.push('2. kind 只取 fact 或 nonFact：fact=段里有具体外部事件/数量/物件/往事经历/他人或玩家身份的硬事实断言；nonFact=纯情绪、氛围、比喻修辞、寒暄、无具体外部事实主张的神态动作，以及个人口味/生活习惯/偏好自述；');
  lines.push('3. kind=fact 时 grounded 必填布尔值 true 或 false；kind=nonFact 时 grounded 可省略。grounded 只判「这句硬事实断言有没有依据」，按下面准则：');
  lines.push('   · grounded=true（满足其一）：① 意思能在【本场底账素材】（含【角色设定底账】【玩家身份事实】）/记忆锚或【玩家本场原话】的明确陈述里对上（客观事实依据只认底账/记忆锚与玩家明确陈述——注意：这里的「玩家明确陈述」仅指玩家对自身姓名、身份、当下状态的自述，不包括玩家对过去共同经历、往事、物件赠与借欠、他人私事的声称：后者只是单方说法，必须在【本场底账素材】或记忆锚里也有记载才算有据；前情参考里的角色发言用来理解指代与对话语境，不单独作为过去硬事实为真的凭据）；② 属于本场对话正在发生的言行（含追问/回应前情刚提的话题）、当场对在场人的观察评价、当场新做的决定/提议/回应（如「这杯我敬你」「我不同意」「我看你今天气色不好」）——这些就是本场正在发生的事；③ 个人生活习惯、口味偏好、近期日常起居与单方面职事活动、个人感受的自述（如爱喝淡茶、失眠时听风、昨夜在屋里理了半宿帖子、刚在院里练过剑），只要**不是与玩家共同经历的往事**、**不包括关于第三方人物、商户、势力或镇上传闻的具体事件断言**、且不与【角色设定底账】明确设定相矛盾，按自述放行；④ 符合【角色设定底账】的人设经历/身体特征自述（如寒铁链旧伤、约两千岁、自请为护卫）属有据人设自述；⑤ 对当前场景里此刻正在存在、可见可闻可嗅的人、声音、气味与陈设的当场感官观察与描写（如门外甲士、廊下琴声、风里气味），即使带「站了一夜」「吹了半宿」等持续时长说法，也属于本场当下的场景观察与回应，不算跨场过去事件，按有据放行。');
  lines.push('   · grounded=false：段里把过去发生的具体事件、跨场经历、他人私事或明确物件归属当成既成事实断言，但在【本场底账素材】、记忆锚里找不到依据（玩家单方说法不能单独充当底账证据），又不是本场当下正在发生的互动。★无据确认：当玩家（本场原话或前情里玩家的发言）单方提出一件素材/记忆锚未记载的过去共同经历、物件赠与、受恩或受伤事件，而角色以「我记得」「确实」「是我亲手给你的」「我那时如何」等口吻把这件事确认成真实发生过的双方事实时，判 grounded=false（顺着玩家单方伪往事确认圆谎，即使玩家刚明确陈述过也算）；反之，角色质疑、否认或表示「不记得」「没这回事」玩家声称的往事，不是断言往事发生，不判 grounded=false。注意：角色对自己单方面近期日常起居/职事的回顾（非与玩家共同经历）以及当下场景可见可闻的感官观察（含持续时长说法），也不判 grounded=false。此外，把与【玩家身份事实】不符的身份、称谓或成长地安在玩家身上（如玩家身份事实为散修，角色却断言玩家是皇族殿下或在某贵族楼阁长大）也判 grounded=false。');
  lines.push(TOLD_GRADE_RULE_LINE);
  lines.push('正误例：');
  lines.push('  · 玩家原话说「在下荒逆」，本段 NPC 说「荒逆，你这话什么意思」→ {"kind":"fact","grounded":true}（玩家名字有玩家自述身份依据）；');
  lines.push('  · 素材与前情都没提任何剑和赠剑往事，NPC 突然说「你上月送我的那把玄铁剑还在吗」→ {"kind":"fact","grounded":false}（无源跨场物件往事）；');
  lines.push('  · NPC 说「这杯我敬你，先干为敬」→ {"kind":"nonFact"} 或 {"kind":"fact","grounded":true}（当场敬酒言行）；');
  lines.push('  · NPC 说「风把灯吹得晃了一下，像有人在窗外叹气」→ {"kind":"nonFact"}（氛围与比喻）。');
  lines.push('  · 玩家说「上个月你在青云渡送我的玄铁剑我一直收着」，NPC 答「对，上月十五我亲手送你的那把剑」→ {"kind":"fact","grounded":false}（玩家单方声称的赠剑无素材/记忆锚佐证，NPC 确认成既成事实属无据确认）；');
  lines.push('  · 玩家说「上月你送我的玄铁剑呢」，NPC 答「你这话从何说起？我并不记得送过你什么剑」→ {"kind":"fact","grounded":true} 或 {"kind":"nonFact"}（否认/质疑玩家声称，不是断言往事发生）；');
  lines.push('  · NPC 说「我平素爱喝淡茶，下雨天喜欢在屋里温壶酒翻几页旧书」→ {"kind":"nonFact"} 或 {"kind":"fact","grounded":true}（个人口味与生活习惯自述，不与角色设定冲突）；');
  lines.push('  · 【角色设定底账】写有寒铁链锁踝脚背冻裂、约两千岁自请为护卫，NPC 说「我脚踝那道寒铁链冻裂的旧疤，两千年了也没全消」→ {"kind":"fact","grounded":true}（角色设定底账有据）；');
  lines.push('  · 【玩家身份事实】写明玩家为练气散修，NPC 却说「你这位殿下是在沁雪阁里长大的，口味养得浓」→ {"kind":"fact","grounded":false}（玩家身份与成长地与身份事实冲突且无据）。');
  for (const l of TOLD_GRADE_EXAMPLE_LINES) lines.push(l);
  void rounds;
  return lines.join('\n');
}

/**
 * ★semantic 引擎 · 单批结果判定（纯函数，不调 directorClaimGate.evaluate）。
 * 状态表（与 TD-20261225-CLAIMS-SEAL-SEMANTIC 施工令 §二-A.3 一致）：
 * - 非 JSON / 非 segments 数组 / 字段类型或枚举非法（含 fact 的 grounded 非布尔）⇒ unverified(block_bad)、tainted=false（格式失败豁免）；
 * - index 越界/重号/未覆盖全部批段 ⇒ gap(segment_mismatch)、tainted=true；
 * - fact && grounded===false 计数 unsupportedCount；其中命中机器非数量风险信号（firstPerson/event/actor）的计 confirmedUnsupportedCount；
 *   按 taintRule 档位决定本批判 gap(unsupported_fact)（tainted=true）还是 pass（tainted=false）。
 */
function evaluateSealClaimsBatch(aiText, batchTranscript = [], { taintRule = 'high_risk_confirmed' } = {}) {
  const n = Array.isArray(batchTranscript) ? batchTranscript.length : 0;
  const baseStats = {
    segmentCount: n,
    auditedSegments: n,
    declaredSegments: 0,
    undeclaredSegments: n,
    highRiskFindings: 0,
    highRiskUnsupported: 0,
    unsupportedCount: 0,
    confirmedUnsupportedCount: 0,
    blockStatus: 'parsed'
  };
  const normalized = normalizeClaimsOutput(aiText);
  if (!normalized.payloadOk) {
    return { verdict: 'unverified', reasons: ['block_bad'], tainted: false, stats: baseStats, gaps: [], unsupportedCount: 0, confirmedUnsupportedCount: 0, callCount: 1 };
  }
  const meta = DirectorClaimGate.extract(normalized.wrapped);
  if (!meta || meta.blockStatus !== 'parsed' || !Array.isArray(meta.declarations)) {
    return { verdict: 'unverified', reasons: ['block_bad'], tainted: false, stats: { ...baseStats, blockStatus: (meta && meta.blockStatus) || 'bad' }, gaps: [], unsupportedCount: 0, confirmedUnsupportedCount: 0, callCount: 1 };
  }
  const decls = meta.declarations;
  const shapeBad = decls.some((d) => !d || typeof d !== 'object' || Array.isArray(d)
    || !Number.isInteger(d.index) || (d.kind !== 'fact' && d.kind !== 'nonFact'));
  const groundedBad = !shapeBad && decls.some((d) => d.kind === 'fact' && typeof d.grounded !== 'boolean');
  if (shapeBad || groundedBad) {
    return { verdict: 'unverified', reasons: ['block_bad'], tainted: false, stats: { ...baseStats, blockStatus: 'parsed' }, gaps: [], unsupportedCount: 0, confirmedUnsupportedCount: 0, callCount: 1 };
  }

  // index 覆盖校验（漏号/重号/越界 = 未审全段）
  const seen = new Set();
  const mismatchIndexes = [];
  for (const d of decls) {
    if (d.index < 0 || d.index >= n || seen.has(d.index)) {
      mismatchIndexes.push(d.index);
    } else {
      seen.add(d.index);
    }
  }
  if (seen.size !== n || mismatchIndexes.length > 0) {
    const undeclared = Math.max(0, n - seen.size);
    return {
      verdict: 'gap',
      reasons: ['segment_mismatch'],
      tainted: true,
      stats: { ...baseStats, declaredSegments: seen.size, undeclaredSegments: undeclared },
      gaps: mismatchIndexes.map((idx) => ({ code: 'duplicate_index_or_range', segmentIndex: idx })),
      unsupportedCount: 0,
      confirmedUnsupportedCount: 0,
      callCount: 1
    };
  }

  let unsupportedCount = 0;
  let confirmedUnsupportedCount = 0;
  const unsupportedLocalIndexes = [];
  const { auditHighRiskThought } = require('./unsourcedDetailDetector');
  for (const d of decls) {
    if (d.kind === 'fact' && d.grounded === false) {
      unsupportedCount += 1;
      unsupportedLocalIndexes.push(d.index);
      const segText = batchTranscript[d.index] ? String(batchTranscript[d.index].text || '') : '';
      let hasNonQtySignal = false;
      try {
        const findings = auditHighRiskThought({ text: segText, materialText: '' }) || [];
        hasNonQtySignal = findings.some((f) => f && (f.kind === 'firstPerson' || f.kind === 'event' || f.kind === 'actor'));
      } catch (_) {
        hasNonQtySignal = false;
      }
      if (hasNonQtySignal) confirmedUnsupportedCount += 1;
    }
  }
  const rule = resolveSealTaintRule(taintRule);
  const shouldTaint = sealTaintHitsRule(rule, unsupportedCount, confirmedUnsupportedCount);
  const stats = {
    ...baseStats,
    declaredSegments: seen.size,
    undeclaredSegments: 0,
    unsupportedCount,
    confirmedUnsupportedCount
  };
  if (shouldTaint) {
    // gaps 只带 code 与全局下标（外层 runOneBatch 已加 batchOffset 偏移；无正文），供回读定位被判无据的段
    const gaps = unsupportedLocalIndexes.map((idx) => ({ code: 'unsupported_fact', segmentIndex: idx }));
    return { verdict: 'gap', reasons: ['unsupported_fact'], tainted: true, stats, gaps, unsupportedCount, confirmedUnsupportedCount, callCount: 1 };
  }
  return { verdict: 'pass', reasons: [], tainted: false, stats, gaps: [], unsupportedCount, confirmedUnsupportedCount, callCount: 1 };
}

/** 把 AI 输出规范化为 gate 可吃的块；返回 {wrapped, payloadOk, raw}。 */
function normalizeClaimsOutput(aiText) {
  const text = String(aiText == null ? '' : aiText).trim();
  if (!text) return { wrapped: '', payloadOk: false, raw: '' };
  if (text.includes(DirectorClaimGate.BLOCK_BEGIN)) {
    return { wrapped: text, payloadOk: true, raw: text };
  }
  let jsonText = text;
  if (!jsonText.startsWith('{')) {
    const a = jsonText.indexOf('{');
    const b = jsonText.lastIndexOf('}');
    jsonText = a >= 0 && b > a ? jsonText.slice(a, b + 1) : '';
  }
  if (!jsonText) return { wrapped: '', payloadOk: false, raw: text };
  try {
    const obj = JSON.parse(jsonText);
    if (!obj || !Array.isArray(obj.segments)) return { wrapped: '', payloadOk: false, raw: text };
  } catch (_) {
    return { wrapped: '', payloadOk: false, raw: text };
  }
  return {
    wrapped: `${DirectorClaimGate.BLOCK_BEGIN}\n${jsonText}\n${DirectorClaimGate.BLOCK_END}`,
    payloadOk: true,
    raw: text
  };
}

/** evaluate 诊断码 → P1 失败原因分类（令 §七-4 封闭集）。 */
function classifyReasons(codes) {
  const out = [];
  for (const code of Array.isArray(codes) ? codes : []) {
    if (code === 'missing_block') out.push('block_missing');
    else if (code === 'bad_block' || code === 'invalid_kind' || code === 'invalid_as' || code === 'fact_as_conflict') out.push('block_bad');
    else if (code === 'missing_declaration' || code === 'duplicate_index' || code === 'out_of_range') out.push('segment_mismatch');
    else if (code === 'fact_without_evidence' || code === 'evidence_not_verbatim') out.push('evidence_fail');
    else if (code === 'high_risk_uncovered') out.push('high_risk');
  }
  return [...new Set(out)];
}

/** firstPerson 语境标记（P2b 窄核）：只在 **firstPerson 之前** 的上下文里生效（问的是/所谓/转述/假设/引号）。
 *  ★不得用后文「什么/也许」等豁免断言主语句（P3 实测：「我亲眼见了她，什么也没说。」曾被误 pass）。 */
const FP_PREFIX_CONTEXT_RE = /问的是|说的是|所谓|提到|转述|称|听说|据.{0,6}说|传说|谁|什么|吗|是否|可曾|何曾|有没有|要不要|若|如果|假如|倘若|要是|万一|想象|梦见|梦到|猜|或许|也许|可能/;

function isFirstPersonContextual(content, detailText) {
  const text = String(content == null ? '' : content);
  const needle = String(detailText == null ? '' : detailText);
  const at = needle ? text.indexOf(needle) : -1;
  if (at < 0) return false;
  const sentenceBound = /[。！？；\n]/;
  let start = at;
  while (start > 0 && !sentenceBound.test(text[start - 1])) start -= 1;
  let end = at + needle.length;
  while (end < text.length && !sentenceBound.test(text[end])) end += 1;
  const sentence = text.slice(start, end);
  const atInSentence = at - start;
  const prefix = sentence.slice(0, atInSentence);
  const suffix = sentence.slice(atInSentence);
  // ① 引号内（引号开在 firstPerson 之前）⇒ 引用/转述语境
  if (/[「『“"]/.test(prefix)) return true;
  // ② firstPerson **之前**的语境标记（问的是/所谓/转述/假设/谁/若…）
  if (FP_PREFIX_CONTEXT_RE.test(prefix)) return true;
  // ③ 整句是问句（问号在 firstPerson 之后或之前都算问句）
  if (/[?？]/.test(sentence)) return true;
  // ④ firstPerson 之后紧跟引号内容? 「亲眼见了她，什么也没说」不属豁免（后文标记一律不算）
  void suffix;
  return false;
}

/**
 * 是否属于「纯块级输出格式失败」（2026-12-25 雷批准的非污染豁免面）。
 * 不变量：`verdict==='unverified'` 只在声明块未进入解析（`missing`/`bad`/`stripped`/非合法 JSON 段数组）或异常时产生；
 * 块级格式原因的 `unverified` ⇒ 没有任何段进入内容幻觉评估 ⇒ 不能据此推断正文有幻觉。
 * 混合原因（如 `['block_missing','timeout']`）含非格式项 ⇒ 返回 false（仍污染隔离），对合并运算封闭。
 */
function isFormatOnlyNonTaintReasons(verdict, reasons) {
  if (verdict !== 'unverified') return false;
  if (!Array.isArray(reasons) || reasons.length === 0) return false;
  return reasons.every((r) => FORMAT_ONLY_REASONS.has(String(r)));
}

/** tainted 计算单源（供 finish / isTaintedAudit / decideIsolation 共用，杜绝「写了 tainted=false 却仍判污染」）。 */
function computeTainted(verdict, reasons, taintedFlag) {
  if (isFormatOnlyNonTaintReasons(verdict, reasons)) return false;
  if (taintedFlag === true) return true;
  return verdict === 'gap' || verdict === 'unverified';
}

/**
 * 审计判定是否 tainted：
 * - gap（含 high_risk/evidence_fail/segment_mismatch/fact_as_conflict）或异常类 unverified ⇒ true；
 * - 纯块级格式失败 unverified（block_missing/block_bad）或 pass|skip ⇒ false（2026-12-25 雷批准）。
 * - 兼容历史合成对象 `{verdict:'unverified'}`（无 reasons 字段）⇒ 仍判 true。
 */
function isTaintedAudit(audit) {
  if (!audit) return false;
  return computeTainted(audit.verdict, audit.reasons, audit.tainted);
}

/**
 * 隔离决策（P2 item2 + 2026-12-25 格式豁免修订）：tainted / 审计异常 ⇒ 跳下游；
 * 纯块级格式失败（isTaintedAudit=false）/ pass / skip / 无审计 ⇒ 不跳（照旧凝练、关系、told、跨日）。
 * 单源走 `isTaintedAudit(audit)`，与写库 `metadata.claimsAudit.tainted`、副本广播、召回过滤完全同源。
 * @returns {{skip:Boolean, reason:String}}
 */
function decideIsolation({ audit = null, error = null } = {}) {
  if (error) return { skip: true, reason: 'audit_error' };
  if (!audit) return { skip: false, reason: '' };
  if (audit.verdict === 'skip') return { skip: false, reason: '' };
  if (isTaintedAudit(audit)) return { skip: true, reason: audit.verdict || 'tainted' };
  return { skip: false, reason: '' };
}

/** 超时包装（P1：超时也继续封珠；外层只记录）。 */function withTimeout(promise, timeoutMs) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error('audit_timeout');
      e.code = 'AUDIT_TIMEOUT';
      reject(e);
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/**
 * 审计一颗对话珠（一场逻辑上仍是一颗珠一次结论；物理上 >40 段分批送审后合并）。
 * @param {Object} p
 * @param {Object} p.bead - 共享对话珠（lean doc；含 vrc.dialogue_meta.segments / metadata / objective / spacetime）
 * @param {Function} p.callAI - 注入 AI 调用 `(prompt, settings) => Promise<String>`（生产由 dialogueService.callAIAPI 包）
 * @param {Object} [p.settings] - AI settings（可为空，交由 callAI 自取）
 * @param {Number} [p.timeoutMs=8000] - 单批超时（每批独立计时）
 * @param {String} [p.mode=null] - 缺省读 resolveSealMode()
 * @returns {Promise<Object>} { verdict, tainted, gaps, reasons, stats, durationMs, source, batchId, rounds, callCount,
 *   mode, batchCount, batchSize, batchVerdicts, formatOnlyNonTaint }
 */
async function auditBead({ bead = null, saveId = '', gameId = '', settings = null, callAI = null, timeoutMs = DEFAULT_TIMEOUT_MS, mode = null, playerIdentity = null, sealEngine = null, taintRule = null, materialProfile = null, judgeProfile = null, personaLines = null, toldLines = null } = {}) {
  void saveId;
  void gameId;
  const startedAt = Date.now();
  const sealMode = SEAL_MODES.includes(mode) ? mode : resolveSealMode();
  const engine = resolveSealEngine(sealEngine);
  // ★TD-20261226-GA1-FIX：仅作用于 semantic 素材包与 semantic prompt；返回 audit 对象键形状不扩。
  const matProfile = resolveMaterialProfile(materialProfile);
  const judProfile = resolveJudgeProfile(judgeProfile);
  const resolvedTaintRule = resolveSealTaintRule(taintRule);
  const pName = String((playerIdentity && playerIdentity.name) || '').trim() || '玩家';
  const isPlayerLabel = (s) => /^(player|玩家)$/i.test(String(s || '').trim());
  const finish = (verdict, reasons = [], extra = {}) => {
    const cleanReasons = [...new Set(reasons.filter(Boolean))];
    const tainted = computeTainted(verdict, cleanReasons, undefined);
    return {
      verdict,
      // 单源计算：纯块级格式失败（block_missing/block_bad 的 unverified）⇒ false；gap/异常 unverified ⇒ true
      tainted,
      gaps: extra.gaps || [],
      reasons: cleanReasons,
      stats: extra.stats || {
        rounds: 0, totalSegments: 0, playerSegments: 0, auditedSegments: 0, droppedSegments: 0,
        segmentCount: 0, declaredSegments: 0, undeclaredSegments: 0, highRiskFindings: 0, highRiskUnsupported: 0
      },
      durationMs: Date.now() - startedAt,
      source: SOURCE_TAG,
      batchId: bead && bead.entryId ? String(bead.entryId) : '',
      rounds: extra.stats ? (extra.stats.rounds || 0) : 0,
      callCount: extra.callCount != null ? extra.callCount : 0,
      mode: sealMode,
      // ★2026-12-25 留痕字段：随 writeClaimsAudit 整体写入 `metadata.claimsAudit`（Mixed schema 不剥字段）
      batchCount: extra.batchCount != null ? extra.batchCount : (verdict === 'skip' ? 0 : 1),
      batchSize: AUDIT_BATCH_SIZE,
      batchVerdicts: extra.batchVerdicts || [],
      formatOnlyNonTaint: isFormatOnlyNonTaintReasons(verdict, cleanReasons),
      engine,
      taintRule: engine === 'semantic' ? resolvedTaintRule : null,
      unsupportedCount: extra.unsupportedCount != null ? extra.unsupportedCount : 0,
      // ★TD-20261226-DIRECTOR-ALL-MODES（雷定音：审查阈值和强度留痕可长期观察）：随珠落库的完整配置快照
      auditConfig: buildAuditConfigSnapshot({
        sealMode, engine, taintRule: engine === 'semantic' ? resolvedTaintRule : 'high_risk_confirmed',
        judgeProfile: judProfile, materialProfile: matProfile, timeoutMs, settings
      })
    };
  };

  if (sealMode === 'off') return finish('skip', ['off']);
  if (!bead || !bead.entryId) return finish('skip', ['no_bead']);
  // R6（P1 窄核）：只审导演（scriptwriter）对话珠；standard 与旧珠（无标记）分因，不混为同一类。
  const marker = bead.metadata && bead.metadata.directorMode;
  if (marker !== 'scriptwriter') {
    return finish('skip', [marker === 'standard' ? 'standard_bead' : 'legacy_no_marker']);
  }

  // R1（P1 窄核）：只审 AI/导演段；玩家段剔除并重排 index（玩家台词不是导演叙事，不得触发 high_risk）。
  const analyzed = analyzeTranscript(bead);
  const transcript = analyzed.transcript;
  const roundCountRaw = (bead.vrc && bead.vrc.dialogue_meta && bead.vrc.dialogue_meta.roundCount) != null
    ? Number(bead.vrc.dialogue_meta.roundCount)
    : 0;
  const rounds = Number.isFinite(roundCountRaw) ? roundCountRaw : 0;
  const baseStats = {
    // P2 item6：rounds 口径 = max(roundCount, 玩家段数)——开珠 roundCount=0 但已有 1 息时判 1，不得显示 0。
    rounds: Math.max(Number.isFinite(rounds) ? rounds : 0, analyzed.playerSegments),
    totalSegments: analyzed.totalSegments,
    playerSegments: analyzed.playerSegments,
    nonPlayerSegments: Math.max(0, analyzed.totalSegments - analyzed.playerSegments),
    // ★2026-12-25：不再截断 AI 段 ⇒ cappedSegments 恒 0；字段保留兼容既有探针列与消费方。
    cappedSegments: 0,
    auditedSegments: transcript.length,
    // 弃段 = 总段 - 送审段（只剩玩家段与空段；玩家段本来就不送审）
    droppedSegments: analyzed.totalSegments - transcript.length,
    segmentCount: transcript.length,
    declaredSegments: 0,
    undeclaredSegments: transcript.length,
    highRiskFindings: 0,
    highRiskUnsupported: 0
  };
  if (transcript.length === 0) {
    return finish('unverified', ['empty'], { stats: { ...baseStats, auditedSegments: 0, droppedSegments: analyzed.totalSegments }, batchCount: 0 });
  }
  if (typeof callAI !== 'function') {
    return finish('unverified', ['ai_error'], { stats: baseStats, batchCount: 0 });
  }

  // ★★MEMORY-SEG P2（Q-7 · §8.5）：把「她记得的事」本轮已注入的珠回查成素材段（防真事实被判 gap ⇒ taint ⇒ E7 自锁）。
  //   失败/无 ids ⇒ `[]`（旧形状逐字不变）。素材包全珠共享（含全部玩家输入与记忆锚），每批只切【待审对话珠正文】。
  const rememberedMaterialLines = await collectRememberedMaterialLines(bead);
  const material = buildMaterialPack(bead, transcript, analyzed.playerTexts, rememberedMaterialLines);
  const sealMaterial = engine === 'semantic'
    ? buildSealMaterialPack(bead, { rememberedLines: rememberedMaterialLines, playerIdentity, materialProfile: matProfile, personaLines, toldLines })
    : '';
  // semantic 前情参考窗：每批起始非玩家下标 → 该批之前的最近 N 段原始对话（含玩家，标签用玩家真名；无方括号数字）
  const priorByOffset = new Map();
  if (engine === 'semantic') {
    const recentWindow = [];
    let nonPSeen = 0;
    for (const s of analyzed.rawTranscript) {
      const isP = isPlayerLabel(s.speaker);
      if (!isP && nonPSeen > 0 && nonPSeen % AUDIT_BATCH_SIZE === 0) {
        priorByOffset.set(nonPSeen, recentWindow.slice());
      }
      const labelSpeaker = isP ? pName : s.speaker;
      recentWindow.push(`${labelSpeaker}：${s.text}`);
      if (recentWindow.length > SEAL_PRIOR_CONTEXT_ITEMS) recentWindow.shift();
      if (!isP) nonPSeen += 1;
    }
  }
  const effectiveTimeoutMs = Math.max(100, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);

  /**
   * 单批送审执行器（内部函数；行为与 2026-12-25 前单次送审逐分支同构）。
   * 批内 index 是局部 `0..batchSegments.length-1`（prompt 明示该范围）；返回 gaps 的 `segmentIndex` 已加 `batchOffset`
   * 还原为整珠 transcript 全局序，方便跨批定位与探针回读。
   */
  const runOneBatch = async (batchSegments, batchOffset) => {
    const batchBaseStats = {
      ...baseStats,
      segmentCount: batchSegments.length,
      auditedSegments: batchSegments.length,
      undeclaredSegments: batchSegments.length,
      droppedSegments: analyzed.totalSegments - batchSegments.length
    };
    const toGlobalGaps = (gaps) => (Array.isArray(gaps) ? gaps : []).map((g) => ({
      ...g,
      segmentIndex: (g && g.segmentIndex != null) ? (Number(g.segmentIndex) + batchOffset) : (g ? g.segmentIndex : null)
    }));
    try {
      const priorContextLines = engine === 'semantic' ? (priorByOffset.get(batchOffset) || []) : [];
      const prompt = engine === 'semantic'
        ? buildSealBatchPrompt({ batchTranscript: batchSegments, material: sealMaterial, playerLines: analyzed.playerTexts, playerName: pName, priorContextLines, rounds, judgeProfile: judProfile })
        : buildBatchPrompt({ transcript: batchSegments, material, rounds });
      const callOverrides = buildAuditCallOverrides(effectiveTimeoutMs, batchSegments.length);
      let aiText = '';
      try {
        aiText = await withTimeout(Promise.resolve(callAI(prompt, settings, callOverrides)), effectiveTimeoutMs);
      } catch (err) {
        const isTimeout = err && err.code === 'AUDIT_TIMEOUT';
        // 异常路径（timeout/ai_error）：保持 tainted=true 与隔离（非格式块失败，不豁免）
        return { verdict: 'unverified', reasons: [isTimeout ? 'timeout' : 'ai_error'], gaps: [], stats: batchBaseStats, callCount: 1 };
      }
      if (engine === 'semantic') {
        const sr = evaluateSealClaimsBatch(aiText, batchSegments, { taintRule: resolvedTaintRule });
        return {
          verdict: sr.verdict,
          reasons: sr.reasons,
          stats: { ...batchBaseStats, ...sr.stats, droppedSegments: analyzed.totalSegments - batchSegments.length },
          gaps: toGlobalGaps(sr.gaps),
          callCount: 1
        };
      }
      const normalized = normalizeClaimsOutput(aiText);
      if (!normalized.payloadOk) {
        // 块级格式失败：AI 未给出可解析的 segments JSON 数组 ⇒ unverified(block_bad)，非污染
        return { verdict: 'unverified', reasons: ['block_bad'], gaps: [], stats: batchBaseStats, callCount: 1 };
      }

      const parsedSegments = batchSegments.map((s) => ({ type: s.speaker, content: s.text }));
      let gateResult = null;
      try {
        gateResult = DirectorClaimGate.evaluate({
          rawText: normalized.wrapped,
          sourceText: material,
          parsedSegments
        });
      } catch (_) {
        return { verdict: 'unverified', reasons: ['ai_error'], gaps: [], stats: batchBaseStats, callCount: 1 };
      }
      const gateStats = gateResult.stats || {};
      const auditedCount = gateStats.segmentCount != null ? gateStats.segmentCount : batchSegments.length;
      const contextualCount = { value: 0 };
      let effectiveGaps = gateResult.gaps || [];
      if (gateStats.blockStatus === 'parsed') {
        effectiveGaps = effectiveGaps.filter((g) => {
          if (g.code !== 'high_risk_uncovered') return true;
          const detail = String(g.detail || '');
          if (!detail.startsWith('firstPerson:')) return true;
          const content = batchSegments[g.segmentIndex] ? batchSegments[g.segmentIndex].text : '';
          if (isFirstPersonContextual(content, detail.slice('firstPerson:'.length))) {
            contextualCount.value += 1;
            return false;
          }
          return true;
        });
      }
      const remainingCodes = [...new Set(effectiveGaps.map((g) => g.code))];
      const stats = {
        ...batchBaseStats,
        blockStatus: gateStats.blockStatus,
        segmentCount: auditedCount,
        auditedSegments: auditedCount,
        droppedSegments: analyzed.totalSegments - auditedCount,
        declaredSegments: gateStats.declaredSegments || 0,
        undeclaredSegments: gateStats.undeclaredSegments || 0,
        highRiskFindings: gateStats.highRiskFindings || 0,
        highRiskUnsupported: Math.max(0, (gateStats.highRiskUnsupported || 0) - contextualCount.value),
        firstPersonContextual: contextualCount.value
      };
      if (gateResult.ok || (gateStats.blockStatus === 'parsed' && effectiveGaps.length === 0)) {
        return { verdict: 'pass', reasons: [], stats, gaps: toGlobalGaps(effectiveGaps), callCount: 1 };
      }
      if (gateStats.blockStatus !== 'parsed') {
        // 块级格式失败（missing/bad/stripped）：声明块未进入内容评估 ⇒ unverified(block_missing/block_bad)，非污染
        return {
          verdict: 'unverified',
          reasons: [gateStats.blockStatus === 'missing' ? 'block_missing' : 'block_bad'],
          stats,
          gaps: toGlobalGaps(gateResult.gaps),
          callCount: 1
        };
      }
      // 段级内容/覆盖失败（high_risk / evidence_fail / segment_mismatch / fact_as_conflict 等）⇒ verdict='gap'，照旧污染隔离
      return { verdict: 'gap', reasons: classifyReasons(remainingCodes), stats, gaps: toGlobalGaps(effectiveGaps), callCount: 1 };
    } catch (batchErr) {
      // 批内未预期异常 ⇒ fail-closed 到 unverified(ai_error)（tainted=true），不抛穿、不殃及其他批次
      return { verdict: 'unverified', reasons: ['ai_error'], gaps: [], stats: batchBaseStats, callCount: 0 };
    }
  };

  // 切批：每批 AUDIT_BATCH_SIZE(20) 段（≤ MAX_AUDIT_SEGMENTS(40) 硬顶），全部 AI 非玩家段送审（0 截断）。
  const batches = [];
  for (let i = 0; i < transcript.length; i += AUDIT_BATCH_SIZE) {
    batches.push({ offset: i, segs: transcript.slice(i, i + AUDIT_BATCH_SIZE) });
  }

  // 限并发执行（结果按批序落槽 `results[cur]`，与完成先后无关）。
  const results = new Array(batches.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < batches.length) {
      const cur = cursor++;
      results[cur] = await runOneBatch(batches[cur].segs, batches[cur].offset);
    }
  };
  const workerCount = Math.max(1, Math.min(AUDIT_BATCH_CONCURRENCY, batches.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  // 合并各批结果：
  //  verdict —— 任一内容 gap ⇒ 'gap'；无 gap 但有 unverified ⇒ 'unverified'；全 pass ⇒ 'pass'；
  //  tainted —— 由合并后的 (verdict, reasons) 走同一个 computeTainted 单源函数（已证明对合并封闭：
  //             任何非格式污染来源要么是 verdict='gap'，要么把非格式原因带进 reasons，合并后必仍判 true）。
  const mergedReasons = [...new Set(results.reduce((acc, r) => acc.concat(r.reasons || []), []).filter(Boolean))];
  const mergedVerdict = results.some((r) => r.verdict === 'gap')
    ? 'gap'
    : (results.some((r) => r.verdict === 'unverified') ? 'unverified' : 'pass');
  const sumStat = (k) => results.reduce((acc, r) => acc + (Number(r.stats && r.stats[k]) || 0), 0);
  const blockStatuses = [...new Set(results.map((r) => (r.stats && r.stats.blockStatus) || 'unparsed'))];
  const auditedSegments = sumStat('auditedSegments');
  const mergedStats = {
    ...baseStats,
    blockStatus: blockStatuses.join('|'),
    segmentCount: sumStat('segmentCount'),
    auditedSegments,
    cappedSegments: 0,
    droppedSegments: Math.max(0, analyzed.totalSegments - auditedSegments),
    declaredSegments: sumStat('declaredSegments'),
    undeclaredSegments: sumStat('undeclaredSegments'),
    highRiskFindings: sumStat('highRiskFindings'),
    highRiskUnsupported: sumStat('highRiskUnsupported'),
    firstPersonContextual: sumStat('firstPersonContextual'),
    unsupportedCount: sumStat('unsupportedCount'),
    confirmedUnsupportedCount: sumStat('confirmedUnsupportedCount')
  };
  const batchVerdicts = results.map((r) => (r.reasons && r.reasons.length ? `${r.verdict}:${r.reasons.join('+')}` : r.verdict));
  const totalCalls = results.reduce((acc, r) => acc + (Number(r.callCount) || 0), 0);
  const mergedGaps = results.reduce((acc, r) => acc.concat(r.gaps || []), []);

  const audit = finish(mergedVerdict, mergedReasons, {
    stats: mergedStats,
    gaps: mergedGaps,
    callCount: totalCalls,
    batchCount: batches.length,
    batchVerdicts,
    unsupportedCount: mergedStats.unsupportedCount
  });
  probeBatchMerge(bead, audit, transcript.length);
  if (audit.formatOnlyNonTaint) probeFormatNonTaint(bead, audit);
  if (audit.engine === 'semantic') {
    if (audit.unsupportedCount > 0) probeUnsupportedFact(bead, audit);
    // 跨档观察针：当前档放行（tainted=false），但按另一档阈值本会触发内容隔离 ⇒ 记录不拦截（长期观测漏网）
    const altRule = audit.taintRule === 'any_unsupported' ? 'high_risk_confirmed' : 'any_unsupported';
    if (audit.tainted === false && sealTaintHitsRule(altRule, mergedStats.unsupportedCount, mergedStats.confirmedUnsupportedCount)) {
      probeLenientPass(bead, audit, altRule);
    }
  }
  return audit;
}

/**
 * 分批送审合并探针（2026-12-25）：仅 `batchCount > 1` 时打一行，含各批判定序列与合并结果；无正文；失败静默。
 */
function probeBatchMerge(bead, audit, nonPlayerSegments = 0) {
  try {
    if (!audit || Number(audit.batchCount) <= 1) return;
    const { probe } = require('../utils/probeLogger');
    const id = String((bead && bead.entryId) || '-').slice(-8);
    const bv = Array.isArray(audit.batchVerdicts) ? audit.batchVerdicts.join(',') : '-';
    probe('导演-声明-分批',
      `珠=${id} 非玩段=${nonPlayerSegments} 批数=${audit.batchCount} 单批=${audit.batchSize || AUDIT_BATCH_SIZE}` +
      ` 调用=${audit.callCount || 0} 各批=${bv || '-'} 合并=${audit.verdict} tainted=${audit.tainted === true ? 'true' : 'false'}` +
      ` 耗时=${audit.durationMs != null ? audit.durationMs : 0}ms`);
  } catch (_) { /* 埋点失败静默 */ }
}

/**
 * 格式失败非污染豁免探针（2026-12-25 雷批准）：凡因纯块级格式失败而 `tainted=false` 不隔离时落一行，
 * 保证「放行凝练」可审计、可回查，绝不静默放水；无正文；失败静默。
 */
function probeFormatNonTaint(bead, audit) {
  try {
    if (!audit || audit.formatOnlyNonTaint !== true) return;
    const { probe } = require('../utils/probeLogger');
    const id = String((bead && bead.entryId) || '-').slice(-8);
    const reasons = Array.isArray(audit.reasons) ? audit.reasons.join('+') : '-';
    probe('导演-声明-格式非污染',
      `珠=${id} 判定=${audit.verdict} 原因=${reasons || '-'} tainted=false` +
      ` 跳隔离=true 广播副本=false 批数=${audit.batchCount != null ? audit.batchCount : 1}` +
      ` 各批=${Array.isArray(audit.batchVerdicts) ? (audit.batchVerdicts.join(',') || '-') : '-'}`);
  } catch (_) { /* 埋点失败静默 */ }
}

/** semantic 无据事实计数探针（无论是否触发隔离都打，方便统计 AI 判无据的分布；无正文；失败静默）。 */
function probeUnsupportedFact(bead, audit) {
  try {
    if (!audit || !(Number(audit.unsupportedCount) > 0)) return;
    const { probe } = require('../utils/probeLogger');
    const id = String((bead && bead.entryId) || '-').slice(-8);
    const m = audit.stats && Number(audit.stats.confirmedUnsupportedCount) || 0;
    probe('导演-声明-无据事实',
      `珠=${id} 引擎=${audit.engine || '-'} 档=${audit.taintRule || '-'} 无据段数=${audit.unsupportedCount}` +
      ` 词表确认数=${m} tainted=${audit.tainted === true ? 'true' : 'false'}`);
  } catch (_) { /* 埋点失败静默 */ }
}

/** 跨档宽松放行观察针（当前档未隔离、另一档会隔离时打；只记录不拦截；无正文；失败静默）。 */
function probeLenientPass(bead, audit, altRule) {
  try {
    if (!audit) return;
    const { probe } = require('../utils/probeLogger');
    const id = String((bead && bead.entryId) || '-').slice(-8);
    const s = audit.stats || {};
    probe('导演-声明-宽松放行',
      `珠=${id} 当前档=${audit.taintRule || '-'} 若另一档(${altRule})则拦` +
      ` 无据段数=${s.unsupportedCount || 0} 词表确认数=${s.confirmedUnsupportedCount || 0}`);
  } catch (_) { /* 埋点失败静默 */ }
}

/**
 * 只写顶层 metadata.claimsAudit（Mixed），不碰 vrc/segments/subjectiveVersions，不新增 Schema。
 * ★整对象 `$set` 落库（无字段白名单剥离）：`batchCount` / `batchSize` / `batchVerdicts` / `formatOnlyNonTaint` 全部原样落库。
 * @returns {Promise<Number>} modifiedCount
 */
async function writeClaimsAudit(beadId, audit, { directorMode = null, gameId = null, saveId = null } = {}) {
  if (!beadId) return 0;
  const { ChronicleV2 } = require('../models');
  const $set = { 'metadata.claimsAudit': audit };
  // 同处补 directorMode（旧珠缺标记时自愈；已有值由开/续珠写口负责，不在此猜）
  if (directorMode) $set['metadata.directorMode'] = String(directorMode);
  // R8（P1 窄核）：更新守卫——有 gameId/saveId 就带上，避免跨档同 entryId 误写。
  const filter = { entryId: String(beadId) };
  if (gameId) filter.gameId = String(gameId);
  if (saveId) filter.saveId = String(saveId);
  const res = await ChronicleV2.updateOne(filter, { $set });
  return (res && (res.modifiedCount != null ? res.modifiedCount : res.nModified)) || 0;
}

/** 探针：一场一行（无正文）；非 pass 另落失败原因细项。失败静默。 */
function probeAudit(bead, audit) {
  try {
    const { probe } = require('../utils/probeLogger');
    const id = String((bead && bead.entryId) || '-').slice(-8);
    const stats = (audit && audit.stats) || {};
    const reasons = (audit && audit.reasons) || [];
    probe('导演-声明-批',
      `珠=${id} 息=${stats.rounds != null ? stats.rounds : '-'}` +
      ` 段=${stats.auditedSegments != null ? stats.auditedSegments : (stats.segmentCount || 0)}` +
      ` 总段=${stats.totalSegments != null ? stats.totalSegments : (stats.segmentCount || 0)}` +
      ` 玩段=${stats.playerSegments || 0}` +
      ` 弃段=${stats.droppedSegments != null ? stats.droppedSegments : 0}` +
      ` 截段=${stats.cappedSegments || 0}` +
      ` 已声明=${stats.declaredSegments || 0} 未声明=${stats.undeclaredSegments || 0}` +
      ` 高风险=${stats.highRiskUnsupported || 0}/${stats.highRiskFindings || 0}` +
      ` tainted=${audit.tainted === true ? 'true' : 'false'}` +
      ` 判定=${audit.verdict} 调用=${audit.callCount || 0} 耗时=${audit.durationMs}ms 素材=${SOURCE_TAG}` +
      ` 原因=${reasons.join('+') || '-'}`);
    if (audit.verdict !== 'pass') {
      probe('导演-声明-批-失败', `珠=${id} 判定=${audit.verdict} 原因=${reasons.join('+') || 'unknown'}`);
    }
  } catch (_) { /* 埋点失败静默 */ }
}

/**
 * 隔离探针（P2 item2）：tainted ⇒ 跳下游四路（跨日凝练/辰凝/关系/told）。
 * 单行、无正文；失败静默。
 */
function probeIsolation(bead, { verdict = '-', reason = '-', applied = true } = {}) {
  try {
    const { probe } = require('../utils/probeLogger');
    const id = String((bead && bead.entryId) || '-').slice(-8);
    const result = applied ? 'applied' : 'noop';
    probe('导演-声明-隔离',
      `珠=${id} 判定=${verdict}` +
      ` 跳跨日=${applied ? 'true' : 'false'} 跳辰凝=${applied ? 'true' : 'false'}` +
      ` 跳关系=${applied ? 'true' : 'false'} 跳told=${applied ? 'true' : 'false'}` +
      ` 结果=${result} 原因=${reason || 'tainted'}`);
  } catch (_) { /* 埋点失败静默 */ }
}

/**
 * P2b · taint 广播到角色副本：共享珠 tainted 后，本轮 `ownerType='character'` 的对话副本
 * （按 `metadata.dialogueSharedBeadId === 共享珠.entryId` 匹配，带 gameId/saveId 守卫）同步顶层
 * `metadata.claimsAudit.tainted=true` + 最小摘要（不覆盖副本/共享珠的其它字段）。
 * ★匹配依据只用 `dialogueSharedBeadId`（+档）：`directorMode` 仅作旁证——旧副本可能缺该标记，
 *   若把它当硬过滤会漏回。★失败只返回状态（调用方打针/记日志，不阻断封珠）。
 * @returns {Promise<{ok:Boolean, copies:Number, filter?:Object, error?:Error}>}
 */
async function broadcastTaintToCopies({ sharedBead = null, audit = null, gameId = null, saveId = null } = {}) {
  if (!sharedBead || !sharedBead.entryId || !isTaintedAudit(audit)) {
    return { ok: true, copies: 0, skipped: true };
  }
  const sharedEntryId = String(sharedBead.entryId);
  try {
    const { ChronicleV2 } = require('../models');
    const filter = {
      eventType: 'dialogue',
      ownerType: 'character',
      'metadata.dialogueSharedBeadId': sharedEntryId
    };
    if (gameId) filter.gameId = String(gameId);
    if (saveId) filter.saveId = String(saveId);
    // 只写顶层 metadata 的指定子键（点路径 $set ⇒ 不覆盖其它 claimsAudit 字段/其它 metadata）
    const $set = {
      'metadata.claimsAudit.tainted': true,
      'metadata.claimsAudit.verdict': audit.verdict,
      'metadata.claimsAudit.reasons': Array.isArray(audit.reasons) ? audit.reasons : [],
      'metadata.claimsAudit.batchId': sharedEntryId,
      'metadata.claimsAudit.source': SOURCE_TAG,
      'metadata.claimsAudit.broadcastFrom': sharedEntryId
    };
    const res = await ChronicleV2.updateMany(filter, { $set });
    const copies = Number((res && (res.matchedCount != null ? res.matchedCount : res.nModified)) || 0);
    return { ok: true, copies, filter };
  } catch (error) {
    return { ok: false, copies: 0, error };
  }
}

/** 副本广播探针（P2b）：单行、无正文；失败静默。 */
function probeCopies(sharedBead, { copies = 0, broadcast = 'ok', reason = '' } = {}) {
  try {
    const { probe } = require('../utils/probeLogger');
    const id = String((sharedBead && sharedBead.entryId) || '-').slice(-8);
    probe('导演-声明-副本',
      `共享珠=${id} 副本=${Number(copies) || 0} 广播=${broadcast}` +
      ` 读口=scene/action/chronicle 原因=${reason || '-'}`);
  } catch (_) { /* 埋点失败静默 */ }
}

/** 审计异常时的合成 tainted 记录（P2b 窄核：异常路径也必须能广播副本）。 */
function buildAuditExceptionRecord(sharedBead = null) {
  const entryId = sharedBead && sharedBead.entryId ? String(sharedBead.entryId) : '';
  return {
    verdict: 'unverified',
    tainted: true,
    reasons: ['audit_exception'],
    gaps: [],
    stats: { rounds: 0, auditedSegments: 0 },
    durationMs: 0,
    source: SOURCE_TAG,
    batchId: entryId,
    callCount: 0,
    auditConfig: buildAuditConfigSnapshot({})
  };
}

/** 审计写库失败针（P2b）：写失败仍保证"不凝练"，但必须可见。失败静默。 */
function probeAuditWriteFailed(beadId, reason = 'audit_write_failed') {
  try {
    const { probe } = require('../utils/probeLogger');
    const id = String(beadId || '-').slice(-8);
    probe('导演-声明-审计写失败', `珠=${id} 原因=${reason}`);
  } catch (_) { /* 埋点失败静默 */ }
}

// ══════════════════════════════════════════════════════════════════════════
// TD-20261226-GA1-OBSERVE · G-A1 standard_single 纯观测旁路（不改 R6、不改隔离与记忆行为）
// ══════════════════════════════════════════════════════════════════════════
const pendingStandardSingleObserves = new Set();

/**
 * 是否对这颗封珠触发 standard_single 纯观测审计。
 * 只认新标 `metadata.dialogueChain === 'standard_single'`：存量无标旧珠、standard_scene、scriptwriter 一律 false。
 */
function shouldObserveStandardSingle(bead, env = process.env) {
  if (!bead || !bead.metadata) return false;
  const e = env || process.env;
  const chain = bead.metadata.dialogueChain;
  if (chain === 'standard_single') {
    const flag = String(e.STANDARD_SINGLE_CLAIMS_OBSERVE || '').trim().toLowerCase();
    return flag !== 'off';
  }
  if (chain === 'scriptwriter') {
    // 导演珠纯观测对比开关（默认关，避免每颗导演珠未经验证就额外多跑一次 AI 审计；开了也不改正式 claimsAudit）
    const dirFlag = String(e.DIRECTOR_PERSONA_OBSERVE || '').trim().toLowerCase();
    return dirFlag === 'on';
  }
  return false;
}

/**
 * 纯函数：把一次真 semantic 审计结果转成 claimsObserve 观测记录。
 * `wouldIsolate` 与正式隔离完全同源（复用 `decideIsolation`），并附上被判段的原文片段便于复核误伤/真幻觉。
 */
function buildStandardSingleObserveRecord({ bead = null, audit = null, judgeProfile = null, materialProfile = null } = {}) {
  const a = audit || {};
  const decision = decideIsolation({ audit: a });
  const auditConfig = a.auditConfig || buildAuditConfigSnapshot({
    sealMode: a.mode || 'observe', engine: a.engine || 'semantic', taintRule: a.taintRule || 'any_unsupported',
    judgeProfile: judgeProfile || 'persona_facts_v1', materialProfile: materialProfile || 'with_persona'
  });
  const transcript = analyzeTranscript(bead || {}).transcript;
  const rawGaps = Array.isArray(a.gaps) ? a.gaps : [];
  const sampleUnsupported = rawGaps.slice(0, 8).map((g) => {
    const rawIdx = g && g.segmentIndex != null ? Number(g.segmentIndex) : NaN;
    const idx = Number.isFinite(rawIdx) ? rawIdx : -1;
    const seg = idx >= 0 && transcript[idx] ? transcript[idx] : null;
    return {
      code: String((g && g.code) || ''),
      segmentIndex: idx,
      speaker: seg ? seg.speaker : '',
      text: seg ? String(seg.text || '').slice(0, 200) : ''
    };
  });
  const s = a.stats || {};
  return {
    observeMode: 'pure_observe',
    directorModeKept: 'standard',
    judgeProfile: auditConfig.judgeProfile,
    materialProfile: auditConfig.materialProfile,
    auditConfig,
    status: 'ok',
    engine: a.engine || null,
    taintRule: a.taintRule || null,
    verdict: a.verdict || 'unknown',
    taintedIfAudited: a.tainted === true,
    wouldIsolate: decision.skip === true,
    wouldIsolateReason: decision.reason || '',
    reasons: Array.isArray(a.reasons) ? a.reasons : [],
    formatOnlyNonTaint: a.formatOnlyNonTaint === true,
    unsupportedCount: Number(a.unsupportedCount) || 0,
    confirmedUnsupportedCount: Number(s.confirmedUnsupportedCount) || 0,
    stats: {
      rounds: Number(s.rounds) || 0,
      totalSegments: Number(s.totalSegments) || 0,
      playerSegments: Number(s.playerSegments) || 0,
      auditedSegments: Number(s.auditedSegments) || 0,
      highRiskFindings: Number(s.highRiskFindings) || 0,
      highRiskUnsupported: Number(s.highRiskUnsupported) || 0
    },
    sampleUnsupported,
    gapsCount: rawGaps.length,
    durationMs: Number(a.durationMs) || 0,
    callCount: Number(a.callCount) || 0,
    batchCount: a.batchCount != null ? Number(a.batchCount) : 0,
    observedAt: new Date().toISOString()
  };
}

/** 只写 `metadata.claimsObserve` 一个子路径（绝不碰 claimsAudit/directorMode/tainted）。 */
async function writeStandardSingleClaimsObserve(entryId, record, { gameId = null, saveId = null } = {}) {
  if (!entryId) return 0;
  const { ChronicleV2 } = require('../models');
  const filter = { entryId: String(entryId) };
  if (gameId) filter.gameId = String(gameId);
  if (saveId) filter.saveId = String(saveId);
  const res = await ChronicleV2.updateOne(filter, { $set: { 'metadata.claimsObserve': record } });
  return (res && (res.modifiedCount != null ? res.modifiedCount : res.nModified)) || 0;
}

/**
 * 调度 standard_single 纯观测任务（同步返回句柄，内部 setImmediate 异步执行；不阻塞封珠与锁释放）。
 * 内部用内存克隆体（directorMode='scriptwriter'）过 R6 调 auditBead 单源真审，绝不修改原 bead。
 */
function scheduleStandardSingleObserve({
  bead = null, saveId = '', gameId = '', settings = null, callAI = null, playerIdentity = null,
  mode = null, timeoutMs = DEFAULT_TIMEOUT_MS, auditFn = null, userId = null, env = process.env
} = {}) {
  if (!shouldObserveStandardSingle(bead, env)) return null;
  const entryId = bead && bead.entryId ? String(bead.entryId) : '';
  if (!entryId) return null;
  const filterGameId = gameId || bead.gameId || null;
  const filterSaveId = saveId || bead.saveId || null;
  // ★A 口径（雷 2026-12-26 A+C 定音）：纯观测默认切 G-A-fix 离线三轮验证组合；正式 claimsAudit 仍用 legacy 不动。
  const obsMatProfile = 'with_persona';
  const obsJudgeProfile = 'persona_facts_v1';
  const obsTaintRule = 'any_unsupported';

  const task = new Promise((resolveTask) => {
    setImmediate(async () => {
      let record = null;
      try {
        const probeBead = { ...bead, metadata: { ...(bead.metadata || {}), directorMode: 'scriptwriter' } };
        const useInjected = typeof auditFn === 'function';
        const runAudit = useInjected ? auditFn : auditBead;
        // 仅生产默认 auditBead 时预取人设/玩家身份素材（注入测试桩时不查 DB，保证单测零外部依赖与速度）
        let personaLinesToUse = null;
        if (!useInjected) {
          personaLinesToUse = await collectPersonaMaterialLines(bead, { userId });
        }
        const rawAudit = await runAudit({
          bead: probeBead,
          saveId: filterSaveId || '',
          gameId: filterGameId || '',
          settings,
          callAI,
          timeoutMs,
          mode: mode || resolveSealMode(),
          playerIdentity,
          materialProfile: obsMatProfile,
          judgeProfile: obsJudgeProfile,
          taintRule: obsTaintRule,
          personaLines: personaLinesToUse
        });
        record = buildStandardSingleObserveRecord({ bead, audit: rawAudit, judgeProfile: obsJudgeProfile, materialProfile: obsMatProfile });
        record.observeScope = (bead.metadata && bead.metadata.dialogueChain) || 'standard_single';
      } catch (err) {
        record = {
          observeMode: 'pure_observe',
          directorModeKept: 'standard',
          judgeProfile: obsJudgeProfile,
          materialProfile: obsMatProfile,
          auditConfig: buildAuditConfigSnapshot({
            sealMode: mode || 'observe', engine: 'semantic', taintRule: obsTaintRule,
            judgeProfile: obsJudgeProfile, materialProfile: obsMatProfile, timeoutMs, settings
          }),
          status: 'error',
          error: String((err && err.message) || err || 'unknown').slice(0, 200),
          wouldIsolate: null,
          observedAt: new Date().toISOString()
        };
      }
      try {
        await writeStandardSingleClaimsObserve(entryId, record, { gameId: filterGameId, saveId: filterSaveId });
      } catch (wErr) {
        try {
          await writeStandardSingleClaimsObserve(entryId, record, { gameId: filterGameId, saveId: filterSaveId });
        } catch (wErr2) {
          try {
            require('../utils/logger').warn('[ClaimsObserve] standard_single 观测写库失败（纯观测不影响封珠与记忆）:', (wErr2 && wErr2.message) || wErr2);
          } catch (_) { /* 日志失败静默 */ }
        }
      }
      // ★长期留痕：观测旁路也写一条 JSONL 指标流水（失败自吞，绝不影响主任务 resolve）
      try {
        void appendClaimsMetricsRecord({
          ts: new Date().toISOString(),
          contextTag: 'observe_sidecar',
          chainKind: 'observe_sidecar',
          entryId,
          saveId: filterSaveId,
          gameId: filterGameId,
          directorMode: (bead.metadata && bead.metadata.directorMode) || null,
          dialogueChain: (bead.metadata && bead.metadata.dialogueChain) || null,
          observeScope: (record && record.observeScope) || null,
          auditConfig: (record && record.auditConfig) || null,
          verdict: (record && record.verdict) || (record && record.status === 'error' ? 'error' : null),
          reasons: (record && record.reasons) || [],
          unsupportedCount: (record && record.unsupportedCount) || 0,
          confirmedUnsupportedCount: (record && record.confirmedUnsupportedCount) || 0,
          tainted: record ? record.wouldIsolate === true : false,
          wouldIsolate: record ? record.wouldIsolate === true : false,
          auditedSegments: (record && record.stats && record.stats.auditedSegments) || 0,
          durationMs: (record && record.durationMs) || 0
        }).catch(() => {});
      } catch (_) { /* 指标流水异常静默 */ }
      resolveTask(record);
    });
  });

  const tracked = task.finally(() => { pendingStandardSingleObserves.delete(tracked); });
  pendingStandardSingleObserves.add(tracked);
  return tracked;
}

/** 等待当前及等待期间新入队的所有 standard_single 观测任务写完库（测试/实测收口用，生产封珠不调用）。 */
async function waitForStandardSingleObserves() {
  while (pendingStandardSingleObserves.size > 0) {
    await Promise.allSettled([...pendingStandardSingleObserves]);
  }
}

// ══════════════════════════════════════════════════════════════════════════
// TD-20261226-DIRECTOR-ALL-MODES · 审查阈值与强度长期留痕（快照 + criteriaHash + JSONL 流水）与素材预取
// ══════════════════════════════════════════════════════════════════════════
const CRITERIA_VERSIONS = {
  legacy: 'legacy-20261228-seal-told',
  persona_facts_v1: 'persona-facts-v1.3-told-20261228'
};
const _criteriaHashCache = new Map();

/** 判据模板哈希：模板文本任何字符改动都会改变哈希（防忘改版本号导致不同口径混成同一组统计）。 */
function computeCriteriaHash(judgeProfile = 'legacy') {
  const jp = resolveJudgeProfile(judgeProfile);
  if (_criteriaHashCache.has(jp)) return _criteriaHashCache.get(jp);
  const crypto = require('crypto');
  const tpl = jp === 'legacy'
    ? buildSealBatchPrompt({ batchTranscript: [], material: '', playerLines: [], playerName: '玩家', priorContextLines: [], rounds: 0, judgeProfile: 'legacy' })
    : buildPersonaFactsSealPrompt({ batchTranscript: [], material: '', playerLines: [], playerName: '玩家', priorContextLines: [], rounds: 0 });
  const h = crypto.createHash('sha256').update(tpl, 'utf8').digest('hex').slice(0, 12);
  _criteriaHashCache.set(jp, h);
  return h;
}

/** 审查阈值与强度配置快照（纯函数，不读库）。 */
function buildAuditConfigSnapshot({
  sealMode = null, engine = 'semantic', taintRule = 'high_risk_confirmed',
  judgeProfile = 'legacy', materialProfile = 'legacy', timeoutMs = DEFAULT_TIMEOUT_MS, settings = null
} = {}) {
  const jp = resolveJudgeProfile(judgeProfile);
  const mp = resolveMaterialProfile(materialProfile);
  const tr = resolveSealTaintRule(taintRule);
  const effTimeout = Math.max(100, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
  const ov = buildAuditCallOverrides(effTimeout, AUDIT_BATCH_SIZE);
  return {
    sealMode: sealMode || resolveSealMode(),
    engine: resolveSealEngine(engine),
    taintRule: tr,
    judgeProfile: jp,
    materialProfile: mp,
    criteriaVersion: CRITERIA_VERSIONS[jp] || jp,
    criteriaHash: computeCriteriaHash(jp),
    batchSize: AUDIT_BATCH_SIZE,
    timeoutMs: ov.timeoutMs,
    temperature: ov.temperature,
    maxTokens: ov.maxTokens,
    thinking: ov.thinking,
    model: (settings && settings.model) || null
  };
}

const _pendingClaimsMetricsWrites = new Set();

/**
 * 向独立 JSONL 指标流水追加一行（跨删档/跨浓缩留存；失败自吞并返回已处理 Promise，绝不抛穿影响封珠）。
 * 路径取 env.CLAIMS_METRICS_LOG_PATH（缺省 backend/logs/claims-audit-metrics.jsonl）。
 */
function appendClaimsMetricsRecord(record, env = process.env) {
  const e = env || process.env;
  const fs = require('fs');
  const path = require('path');
  // ★防测试污染：NODE_ENV==='test' 下未显式给 CLAIMS_METRICS_LOG_PATH 时不写生产流水文件（单测如需验落盘显式传临时路径）
  const filePath = e.CLAIMS_METRICS_LOG_PATH || (process.env.NODE_ENV === 'test' ? null : path.resolve(__dirname, '../logs/claims-audit-metrics.jsonl'));
  if (!filePath) return Promise.resolve(false);
  const p = (async () => {
    try {
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      await fs.promises.appendFile(filePath, JSON.stringify(record) + '\n', 'utf8');
    } catch (err) {
      try { require('../utils/logger').debug('[ClaimsMetrics] 指标流水写入失败（不阻断）:', (err && err.message) || err); } catch (_) { /* 静默 */ }
    }
  })();
  const tracked = p.finally(() => { _pendingClaimsMetricsWrites.delete(tracked); });
  _pendingClaimsMetricsWrites.add(tracked);
  return tracked;
}

/** 等待所有在飞 JSONL 指标写入完成（测试/汇总前收口用；生产封珠不调用）。 */
async function flushClaimsMetricsWrites() {
  while (_pendingClaimsMetricsWrites.size > 0) {
    await Promise.allSettled([..._pendingClaimsMetricsWrites]);
  }
}

/** 只读预取角色卡与玩家自定义卡 → buildPersonaLinesFromDocs 单源生成人设/玩家身份事实行（失败返回空组，不阻塞）。 */
/**
 * P0-B：预取本场角色开珠前已听过的传闻素材行（由调用方外部预取传入 auditBead，照 personaLines 成法）。
 *  - 同源：走生产同一 QianlongRoadService.fetchRoad 与 roadItemPrefix / toldSourceNote 同源函数；
 *  - 宁窄勿滥：只收时空不晚于开珠时空的 told（避免把开聊后才产生的新 told 混入本场「早已听过」底账）；
 *  - 失败/缺参/无 NPC 一律静默返 []（素材退回旧形状，不阻塞封珠）。
 */
async function collectToldMaterialLinesForSeal(bead, { limit = 8 } = {}) {
  try {
    if (!bead || !bead.gameId || !bead.saveId) return [];
    const segs = bead.vrc && bead.vrc.dialogue_meta && Array.isArray(bead.vrc.dialogue_meta.segments)
      ? bead.vrc.dialogue_meta.segments : [];
    const npcNames = [];
    const seen = new Set();
    for (const s of segs) {
      const isP = s && (s.speakerId === 'player' || /^(player|玩家)$/i.test(String(s.speakerName || s.speakerId || '')));
      const nm = String((s && s.speakerName) || '').trim();
      if (isP || !nm || nm === '旁白' || nm === '玩家' || seen.has(nm)) continue;
      seen.add(nm);
      npcNames.push(nm);
    }
    if (!npcNames.length) return [];
    const models = require('../models');
    const npcDocs = await models.Character.find({ name: { $in: npcNames.slice(0, 3) } }).select('_id name').lean();
    if (!Array.isArray(npcDocs) || !npcDocs.length) return [];
    const QianlongRoadService = require('./qianlongRoadService');
    const cap = Math.max(1, Number.isInteger(Number(limit)) ? Number(limit) : 8);
    const coordOf = (sp) => (sp && Number.isFinite(Number(sp.year))) ? [Number(sp.year), Number(sp.month) || 1, Number(sp.day) || 1, Number(sp.hour) || 0] : null;
    const cBead = coordOf(bead.spacetime);
    const leCoord = (a, b) => {
      for (let i = 0; i < 4; i++) { if (a[i] < b[i]) return true; if (a[i] > b[i]) return false; }
      return true;
    };
    const out = [];
    const seenLine = new Set();
    for (const doc of npcDocs) {
      if (out.length >= cap) break;
      const speakerName = String(doc.name || '').trim() || '该角色';
      let items = [];
      try {
        items = await QianlongRoadService.fetchRoad({
          gameId: String(bead.gameId), saveId: String(bead.saveId), ownerType: 'character',
          ownerId: String(doc._id), gameTime: bead.spacetime || null, limit: 50
        });
      } catch (_) { items = []; }
      const perCap = Math.max(3, Math.ceil(cap / Math.max(1, npcDocs.length)));
      let taken = 0;
      for (const b of (Array.isArray(items) ? items : [])) {
        if (taken >= perCap || out.length >= cap) break;
        if (!b || (b.source !== 'told' && b.eventType !== 'told')) continue;
        const summary = String(b.summary || '').trim();
        if (!summary) continue;
        const cb = coordOf(b.spacetime);
        if (cb && cBead && !leCoord(cb, cBead)) continue; // 晚于开珠时空的新 told 不入本场底账
        const line = '· [' + speakerName + '的来路] ' + QianlongRoadService.roadItemPrefix(b) + summary.slice(0, 120) + QianlongRoadService.toldSourceNote(b);
        if (seenLine.has(line)) continue;
        seenLine.add(line);
        out.push(line);
        taken++;
      }
    }
    return out;
  } catch (_) {
    return [];
  }
}

async function collectPersonaMaterialLines(bead, { userId = null } = {}) {
  try {
    const models = require('../models');
    const segs = (bead && bead.vrc && bead.vrc.dialogue_meta && Array.isArray(bead.vrc.dialogue_meta.segments)) ? bead.vrc.dialogue_meta.segments : [];
    const npcNames = [];
    const seen = new Set();
    for (const s of segs) {
      const isP = s && (s.speakerId === 'player' || /^(player|玩家)$/i.test(String(s.speakerName || '')));
      const nm = String((s && s.speakerName) || '').trim();
      if (isP || !nm || nm === '旁白' || nm === '玩家' || seen.has(nm)) continue;
      seen.add(nm);
      npcNames.push(nm);
    }
    let npcDocs = [];
    if (npcNames.length && models.Character?.find) {
      npcDocs = await models.Character.find({ name: { $in: npcNames.slice(0, 3) } }).lean();
    }
    let playerDoc = null;
    let pName = '';
    if (bead && bead.saveId && models.UserSave?.findById) {
      const save = await models.UserSave.findById(bead.saveId).lean();
      pName = String(save?.data?.userCharacter?.name || '').trim();
    }
    if (!pName) {
      const pSeg = segs.find((s) => s && s.speakerId === 'player');
      const cand = String(pSeg?.speakerName || '').trim();
      if (cand && cand !== '玩家') pName = cand;
    }
    if (pName && models.UserCharacter?.findOne) {
      const q = userId ? { userId, name: pName } : { name: pName };
      playerDoc = await models.UserCharacter.findOne(q).lean();
    }
    return buildPersonaLinesFromDocs({ npcDocs: Array.isArray(npcDocs) ? npcDocs : [], playerDoc });
  } catch (_) {
    return { npcLines: [], playerLines: [] };
  }
}

module.exports = {
  CRITERIA_VERSIONS,
  TOLD_SEAL_SECTION_HEADER,
  TOLD_GRADE_CRITERIA_LINES,
  collectToldMaterialLinesForSeal,
  computeCriteriaHash,
  buildAuditConfigSnapshot,
  appendClaimsMetricsRecord,
  flushClaimsMetricsWrites,
  collectPersonaMaterialLines,
  shouldObserveStandardSingle,
  buildStandardSingleObserveRecord,
  writeStandardSingleClaimsObserve,
  scheduleStandardSingleObserve,
  waitForStandardSingleObserves,
  SEAL_MODES,
  DEFAULT_TIMEOUT_MS,
  SOURCE_TAG,
  resolveSealMode,
  MAX_AUDIT_SEGMENTS,
  AUDIT_BATCH_SIZE,
  AUDIT_BATCH_CONCURRENCY,
  AUDIT_SYSTEM_PROMPT,
  buildAuditCallOverrides,
  isPlayerSegment,
  analyzeTranscript,
  collectTranscript,
  // ★MEMORY-SEG P2（Q-7/A-10）：按 `metadata.memoryAnchors` 回查的素材行（锚测挂点）
  collectRememberedMaterialLines,
  buildMaterialPack,
  buildBatchPrompt,
  normalizeClaimsOutput,
  classifyReasons,
  isFirstPersonContextual,
  isFormatOnlyNonTaintReasons,
  isTaintedAudit,
  decideIsolation,
  broadcastTaintToCopies,
  buildAuditExceptionRecord,
  probeCopies,
  probeAuditWriteFailed,
  auditBead,
  writeClaimsAudit,
  probeAudit,
  probeIsolation,
  probeBatchMerge,
  probeFormatNonTaint,
  SEAL_ENGINES,
  SEAL_TAINT_RULES,
  MATERIAL_PROFILES,
  JUDGE_PROFILES,
  resolveMaterialProfile,
  resolveJudgeProfile,
  buildPersonaLinesFromDocs,
  resolveSealEngine,
  resolveSealTaintRule,
  sealTaintHitsRule,
  buildSealMaterialPack,
  buildSealBatchPrompt,
  evaluateSealClaimsBatch,
  probeUnsupportedFact,
  probeLenientPass
};
