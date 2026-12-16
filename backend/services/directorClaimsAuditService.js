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
 *   结果写顶层 `metadata.claimsAudit`（verdict/gaps/reasons/rounds/source/duration），
 *     **不写** `vrc.dialogue_meta` / `segments` / `subjectiveVersions`；不新增 Schema/集合。
 *   失败（超时/坏 JSON/段失配/证据/高风险/AI 异常）⇒ `unverified|gap` + 原因，**只记录**，封珠继续。
 *
 * ── 复用而非另写（判例「不新造第二套」）──────────────────────────────────────────
 *   解析/校验直接复用 `directorClaimGate.evaluate`（同一 index/kind/as/evidence/高风险口径）。
 *   把 AI 输出规范化为 `[[CLAIMS_BEGIN]]…[[CLAIMS_END]]`，把整珠 segments 作为 `parsedSegments`
 *   交给 evaluate —— 不再写第二套审计逻辑。
 *
 * ── 开关（单源在此）──────────────────────────────────────────────────────────────
 *   `DIRECTOR_CLAIMS_SEAL=off|observe|enforce`（显式值优先；非法值回落缺省）；
 *   缺省：`NODE_ENV==='test'` ⇒ off；否则 ⇒ observe。P1 只实现 observe（enforce 留位不启用——本服务
 *   从不因 verdict 跳过凝练/封珠，enforce 语义留给 P2 接线）。
 *
 * @module services/directorClaimsAuditService
 */

'use strict';

const Logger = require('../utils/logger');
const DirectorClaimGate = require('./directorClaimGate');

const SEAL_MODES = ['off', 'observe', 'enforce'];
const DEFAULT_TIMEOUT_MS = 8000;
const MAX_TRANSCRIPT_CHARS = 12000;
/** R2（P1 窄核）：送审段上限；超过 ⇒ `unverified(segment_cap)`，绝不静默截断后 pass。 */
const MAX_AUDIT_SEGMENTS = 40;
const SOURCE_TAG = 'bead-pack';

/** 开关（唯一来源；dialogueBeadService 与本服务共用）。 */
function resolveSealMode() {
  const explicit = String(process.env.DIRECTOR_CLAIMS_SEAL || '').trim().toLowerCase();
  if (SEAL_MODES.includes(explicit)) return explicit;
  return process.env.NODE_ENV === 'test' ? 'off' : 'observe';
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

/** 审计判定是否 tainted（P2 item1：gap|unverified ⇒ true；pass|skip ⇒ false）。 */
function isTaintedAudit(audit) {
  if (!audit) return false;
  if (audit.tainted === true) return true;
  return audit.verdict === 'gap' || audit.verdict === 'unverified';
}

/**
 * 隔离决策（P2 item2）：tainted / 审计异常 ⇒ 跳下游；skip/pass/无审计 ⇒ 照旧。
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
 * 审计一颗对话珠（一场一次）。
 * @param {Object} p
 * @param {Object} p.bead - 共享对话珠（lean doc；含 vrc.dialogue_meta.segments / metadata / objective / spacetime）
 * @param {Function} p.callAI - 注入 AI 调用 `(prompt, settings) => Promise<String>`（生产由 dialogueService.callAIAPI 包）
 * @param {Object} [p.settings] - AI settings（可为空，交由 callAI 自取）
 * @param {Number} [p.timeoutMs=8000]
 * @param {String} [p.mode=null] - 缺省读 resolveSealMode()
 * @returns {Promise<Object>} { verdict, gaps, reasons, stats, durationMs, source, batchId, rounds }
 */
async function auditBead({ bead = null, saveId = '', gameId = '', settings = null, callAI = null, timeoutMs = DEFAULT_TIMEOUT_MS, mode = null } = {}) {
  const startedAt = Date.now();
  const sealMode = SEAL_MODES.includes(mode) ? mode : resolveSealMode();
  const finish = (verdict, reasons = [], extra = {}) => ({
    verdict,
    // P2 item1：gap|unverified ⇒ tainted=true（写库供召回过滤）；pass|skip=false
    tainted: verdict === 'gap' || verdict === 'unverified',
    gaps: extra.gaps || [],
    reasons: [...new Set(reasons.filter(Boolean))],
    stats: extra.stats || {
      rounds: 0, totalSegments: 0, playerSegments: 0, auditedSegments: 0, droppedSegments: 0,
      segmentCount: 0, declaredSegments: 0, undeclaredSegments: 0, highRiskFindings: 0, highRiskUnsupported: 0
    },
    durationMs: Date.now() - startedAt,
    source: SOURCE_TAG,
    batchId: bead && bead.entryId ? String(bead.entryId) : '',
    rounds: extra.stats ? (extra.stats.rounds || 0) : 0,
    callCount: 0,
    mode: sealMode
  });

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
    cappedSegments: Math.max(0, transcript.length - MAX_AUDIT_SEGMENTS),
    auditedSegments: Math.min(transcript.length, MAX_AUDIT_SEGMENTS),
    // 弃段 = 总段 - 审计段（含玩家段 + 超限截断段 + 空段）
    droppedSegments: analyzed.totalSegments - Math.min(transcript.length, MAX_AUDIT_SEGMENTS),
    segmentCount: transcript.length,
    declaredSegments: 0,
    undeclaredSegments: transcript.length,
    highRiskFindings: 0,
    highRiskUnsupported: 0
  };
  if (transcript.length === 0) return finish('unverified', ['empty'], { stats: baseStats });
  if (typeof callAI !== 'function') return finish('unverified', ['ai_error'], { stats: baseStats });
  // R2（P1 窄核）：超段上限不得静默截断后 pass ⇒ unverified(segment_cap)，探针/元数据带总段/审计段/丢弃段。
  if (transcript.length > MAX_AUDIT_SEGMENTS) {
    return finish('unverified', ['segment_cap'], { stats: baseStats });
  }

  const capped = transcript.slice(0, MAX_AUDIT_SEGMENTS);
  // ★★MEMORY-SEG P2（Q-7 · §8.5）：把「她记得的事」本轮已注入的珠回查成素材段（防真事实被判 gap ⇒ taint ⇒ E7 自锁）。
  //   失败/无 ids ⇒ `[]`（旧形状逐字不变）。
  const rememberedMaterialLines = await collectRememberedMaterialLines(bead);
  const material = buildMaterialPack(bead, transcript, analyzed.playerTexts, rememberedMaterialLines);
  const prompt = buildBatchPrompt({ transcript: capped, material, rounds });
  let aiText = '';
  try {
    aiText = await withTimeout(Promise.resolve(callAI(prompt, settings)), Math.max(100, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
  } catch (err) {
    const isTimeout = err && err.code === 'AUDIT_TIMEOUT';
    return { ...finish('unverified', [isTimeout ? 'timeout' : 'ai_error'], { stats: baseStats }), callCount: 1 };
  }
  const normalized = normalizeClaimsOutput(aiText);
  if (!normalized.payloadOk) return { ...finish('unverified', ['block_bad'], { stats: baseStats }), callCount: 1 };

  // 复用 gate 同口径：parsedSegments = 送审的整珠正文段，rawText = 规范化后的声明块。
  const parsedSegments = capped.map((s) => ({ type: s.speaker, content: s.text }));
  let gateResult = null;
  try {
    gateResult = DirectorClaimGate.evaluate({
      rawText: normalized.wrapped,
      sourceText: material,
      parsedSegments
    });
  } catch (_) {
    return finish('unverified', ['ai_error'], { stats: baseStats });
  }
  const gateStats = gateResult.stats || {};
  const auditedCount = gateStats.segmentCount != null ? gateStats.segmentCount : capped.length;
  // P2 item4：firstPerson 语境过滤（只在本审计消费，不改全局 detector）。
  const contextualCount = { value: 0 };
  let effectiveGaps = gateResult.gaps || [];
  if (gateStats.blockStatus === 'parsed') {
    effectiveGaps = effectiveGaps.filter((g) => {
      if (g.code !== 'high_risk_uncovered') return true;
      const detail = String(g.detail || '');
      if (!detail.startsWith('firstPerson:')) return true;
      const content = capped[g.segmentIndex] ? capped[g.segmentIndex].text : '';
      if (isFirstPersonContextual(content, detail.slice('firstPerson:'.length))) {
        contextualCount.value += 1;
        return false;
      }
      return true;
    });
  }
  const remainingCodes = [...new Set(effectiveGaps.map((g) => g.code))];
  const stats = {
    ...baseStats,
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
    return { ...finish('pass', [], { stats }), callCount: 1, gaps: effectiveGaps };
  }
  if (gateStats.blockStatus !== 'parsed') {
    return finish('unverified', [gateStats.blockStatus === 'missing' ? 'block_missing' : 'block_bad'], { stats, gaps: gateResult.gaps });
  }
  return { ...finish('gap', classifyReasons(remainingCodes), { stats, gaps: effectiveGaps }), callCount: 1 };
}

/**
 * 只写顶层 metadata.claimsAudit（Mixed），不碰 vrc/segments/subjectiveVersions，不新增 Schema。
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
    callCount: 0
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

module.exports = {
  SEAL_MODES,
  DEFAULT_TIMEOUT_MS,
  SOURCE_TAG,
  resolveSealMode,
  MAX_AUDIT_SEGMENTS,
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
  isTaintedAudit,
  decideIsolation,
  broadcastTaintToCopies,
  buildAuditExceptionRecord,
  probeCopies,
  probeAuditWriteFailed,
  auditBead,
  writeClaimsAudit,
  probeAudit,
  probeIsolation
};
