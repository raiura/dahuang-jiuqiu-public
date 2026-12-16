/**
 * inviteJudgeService —— P5J-2 / V-26「独立判定先行」的**唯一判定调用层**（弃"正文模型出机器块"）。
 *
 * ── 令源 ──────────────────────────────────────────────────────────────────────
 *   `docs/世录/施工令/TD-20261214-V26-P5J2_独立判定先行_施工令.md`
 *     J1（独立判定调用：短 prompt + 素材摘要 ⇒ 一行 JSON；temp=0；maxTokens≤300；坏 JSON/缺字段最多重试 1 次）
 *     J2（先判定、后正文；判定作为【邀约·已定】已知事实注入正文）
 *     P1/P2/P4/P5（失败 / badjson / 耗时 / 重试次数探针）
 *   `docs/运志/DEFECT-BOARD_移动辰珠问题总表.md` §V-26（判例：**正文生成模型不保证输出机器块**）
 *
 * ── 病（真机两次）──────────────────────────────────────────────────────────────
 *   09:10 `结果=缺块`（正文说"你要走"、系统却建幕间）；09:51 `结果=缺块 建幕间=否`
 *   （正文说她同意去茶肆、系统没建幕间，她按日程去野味轩）。
 *   ⇒ 不是理解问题，是**格式遵从**问题；把"正文与结构化信号同一次调用"当契约 = 拿体验赌运气。
 *
 * ── 药 ────────────────────────────────────────────────────────────────────────
 *   **独立短调用判一次**（只输出一行 JSON），判定结果再作为已知事实喂给正文生成（串行）。
 *   · 开关沿用 `inviteAnswerMarker.isEnabled()`（`DIALOGUE_INVITE_JUDGE_KILL` 唯一 env 口，kill ⇒ 不调）；
 *   · 形状沿用 `inviteAnswerMarker.checkAnswerShape`（**唯一形状构造点**，本文件不另造一份）；
 *   · 文字单源：素材 = `inviteAnswerMarker.buildMaterialBlock`；事实段 = `buildDecidedFactBlock`。
 *
 * ── 天花板（与 `inviteAnswerMarker`/`stayMarker` 同族体例）──────────────────────
 *   ★本文件**零 DB IO**：不查库、不写库；唯一的 IO = 调用方注入的 `callFn`（AI 传输）。
 *     ⇒ 测试可注入假传输（P1/P2 失败面构造），生产由 `dialogueService` 注入 `callAIAPI` 窄覆盖调用。
 *   ★**绝不抛**：调用失败/JSON 坏/形状坏一律降级为 `{ok:false,...}` 返回；判定失败**不阻断封珠**
 *     （令 J4：失败 ⇒ 不建幕间 + 前台"她没接这个话头"）。
 *   ★**只检测不纠正**：`detectTextLeaning` / `consistencyVerdict` / `evaluateConsistency` 只给
 *     P3 读数（三桶 accept|counter|decline|未知 + 一致|矛盾），不改判定、不改正文、不改兑现。
 *
 * ── 三值语义（与老链 `COMPANION_DECISION` 对齐，不改老链词表）────────────────────
 *   `accept` = 愿同行 / `decline` = 不去 / `counter` = 不去但改日或换去处。
 *
 * @module services/inviteJudgeService
 */

'use strict';

const InviteAnswer = require('./inviteAnswerMarker');

/** 判定调用参数（令 J1 逐字：temp=0、maxTokens≤300）。 */
const TEMPERATURE = 0;
const MAX_TOKENS = 300;
/** 最多 2 次 = 首次 + 重试 1 次（令 J1）。 */
const MAX_ATTEMPTS = 2;
/** 单次判定调用硬超时：串行后总耗时须 < 前端 120s 兜底（正文侧手动收束轮超时 30s×3）。 */
const TIMEOUT_MS = 10000;
/** 判定语料墙：素材本身是短段；这里再限一次防异常长素材（不进正文）。 */
const PROMPT_MAX_CHARS = 2000;

/** 判定专用 system prompt（短、只出信号；与正文叙事 system 完全分离）。 */
const SYSTEM_PROMPT = '你是叙事判定器。只输出一行 JSON，不写解释、正文、Markdown 或多余标点。';

/**
 * 构造独立判定 prompt（短 prompt + 素材摘要；**唯一文案构造点**）。
 * @param {String} material `inviteAnswerMarker.buildMaterialBlock` 产物（零数值·事实段）
 * @returns {String}
 */
function buildJudgePrompt(material) {
  const mat = String(material == null ? '' : material).trim().slice(0, PROMPT_MAX_CHARS);
  return [
    '【邀约判定】只输出一行 JSON，不要任何其它文字。',
    `素材：${mat || '-'}`,
    '你在判断她（NPC）会不会跟玩家同行：',
    '- accept = 愿意同行；',
    '- decline = 不去；',
    '- counter = 不去，但改日或换个去处。',
    '她在办的事未了、下一辰另有去向、或眼下不宜同行 ⇒ decline / counter；不要为讨好玩家一律 accept；拿不准写 decline 或 counter。',
    'line = 她亲口说的一句（≤200字，可空）；reason = 一句理由（≤200字）。',
    '格式（只这一行）：{"decision":"accept|decline|counter","reason":"…","line":"…"}'
  ].join('\n');
}

/**
 * 从模型原文里抽「一行 JSON」并校验形状（坏 JSON / 缺字段 / 多值 一律 ok:false）。
 * ★形状唯一来源 = `inviteAnswerMarker.checkAnswerShape`（别处不许再造）。
 * @param {String} rawText 模型返回
 * @returns {{ok:Boolean, answer:Object|null, reason:''|'json'|'shape'}}
 */
function parseJudgeReply(rawText) {
  let text = String(rawText == null ? '' : rawText).trim();
  if (!text) return { ok: false, answer: null, reason: 'json' };
  // 容忍 Markdown 代码围栏（有些模型会包 ```json）
  text = text.replace(/^```[a-zA-Z]*\s*/m, '').replace(/```\s*$/m, '').trim();
  // 取第一段平衡的 {...}（从第一个 '{' 到能配对的 '}'）
  const start = text.indexOf('{');
  if (start < 0) return { ok: false, answer: null, reason: 'json' };
  let depth = 0;
  let end = -1;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end < 0) return { ok: false, answer: null, reason: 'json' };
  let parsed = null;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (_) {
    return { ok: false, answer: null, reason: 'json' };
  }
  const shaped = InviteAnswer.checkAnswerShape(parsed);
  if (!shaped.ok) return { ok: false, answer: null, reason: 'shape' };
  return { ok: true, answer: shaped.answer, reason: '' };
}

/** 探针：本文件所有读数的唯一出口（埋点失败静默，绝不阻断判定）。 */
function emitProbe(point, line) {
  try { require('../utils/probeLogger').probe(point, line); } catch (_) { /* 埋点静默 */ }
}

/** 失败原因分类（P1：timeout|http；两侧都归一成这两档，json 由 P2 报）。 */
function classifyCallFailure(err) {
  const msg = String((err && err.message) || '');
  const code = String((err && err.code) || '');
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || /超时|timeout|ECONNABORTED|ETIMEDOUT/i.test(`${code} ${msg}`)) {
    return 'timeout';
  }
  return 'http';
}

/**
 * ★★独立判定主入口（令 J1/J4）：短 prompt ⇒ 一行 JSON；坏 JSON/缺字段**最多重试 1 次**；**绝不抛**。
 *
 * @param {Object} p
 * @param {String} p.material `inviteAnswerMarker.buildMaterialBlock` 产物（素材摘要）
 * @param {Function} p.callFn AI 传输：`(prompt) => Promise<String>`（调用方注入；缺省/非法 ⇒ 判定失败）
 * @param {Object} [p.probe] 可选探针函数（缺省走 probeLogger；测试以注入为准）
 * @param {Number} [p.maxAttempts=2] 尝试上限（令 J1=2；>2 也只按 2 收，防重试循环）
 * @returns {Promise<{ok:Boolean, decision:String|null, line:String, reason:String,
 *   attempts:Number, elapsedMs:Number, failureReason:''|'timeout'|'http'|'json'|'shape'|'no_config'}>}
 */
async function judgeInviteAnswer({ material = '', callFn = null, probe = null, maxAttempts = MAX_ATTEMPTS } = {}) {
  const emit = typeof probe === 'function' ? (p, l) => { try { probe(p, l); } catch (_) { /* 静默 */ } } : emitProbe;
  const startedAt = Date.now();
  const totalAttempts = Math.max(1, Math.min(MAX_ATTEMPTS, Number(maxAttempts) || MAX_ATTEMPTS));
  const fail = (failureReason, attempts) => ({
    ok: false, decision: null, line: '', reason: '',
    attempts: Number(attempts) || 0, elapsedMs: Date.now() - startedAt, failureReason
  });
  if (typeof callFn !== 'function') {
    emit('邀约-判定', `阶段=独立 结果=fail 原因=no_config 尝试=0/${totalAttempts} 耗时=${Date.now() - startedAt}ms`);
    return fail('no_config', 0);
  }
  const prompt = buildJudgePrompt(material);
  let lastParserReason = 'json';
  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    const attemptStartedAt = Date.now();
    let raw = null;
    try {
      raw = await callFn(prompt);
    } catch (err) {
      // P1：调用失败/超时 —— 每尝试一行
      const why = classifyCallFailure(err);
      emit('邀约-判定',
        `阶段=独立 结果=fail 原因=${why} 尝试=${attempt}/${totalAttempts} 耗时=${Date.now() - attemptStartedAt}ms`);
      lastParserReason = null;   // 调用失败不是 JSON 问题
      if (attempt >= totalAttempts) return fail(why, attempt);
      continue;
    }
    const parsed = parseJudgeReply(raw);
    if (parsed.ok) {
      emit('邀约-判定',
        `阶段=独立 结果=ok 决定=${parsed.answer.decision} 尝试=${attempt}/${totalAttempts}`
        + ` 耗时=${Date.now() - attemptStartedAt}ms 总耗时=${Date.now() - startedAt}ms`);
      return {
        ok: true, decision: parsed.answer.decision, line: parsed.answer.line,
        reason: parsed.answer.reason, attempts: attempt,
        elapsedMs: Date.now() - startedAt, failureReason: ''
      };
    }
    // P2：JSON 坏/缺字段 —— 每次尝试都打（重试前后都可见）
    lastParserReason = parsed.reason || 'json';
    emit('邀约-判定',
      `阶段=独立 结果=badjson 尝试=${attempt}/${totalAttempts} 原因=${lastParserReason}`
      + ` 耗时=${Date.now() - attemptStartedAt}ms 长度=${String(raw == null ? '' : raw).length}`);
    if (attempt >= totalAttempts) {
      // 收口行：P1 的 `原因=json` 档（最终放弃；与 badjson 行并存，二者共读可算重试率）
      emit('邀约-判定',
        `阶段=独立 结果=fail 原因=${lastParserReason === 'shape' ? 'json' : lastParserReason}`
        + ` 尝试=${attempt}/${totalAttempts} 总耗时=${Date.now() - startedAt}ms`);
      return fail(lastParserReason, attempt);
    }
  }
  return fail(lastParserReason || 'json', totalAttempts);
}

// ══════════════════════════════════════════════════════════════════════════════
// ★★P3 正文倾向检测（**只检测不纠正**；V-26b 探针修正 · 2026-12-14 真机误报后）
//
//   真机误报：`判定=counter 正文倾向=decline 结果=矛盾` —— 正文"今日不便同行…改日我另寻个去处，
//   再邀你一道"正是 **counter**，旧词表只有 accept/decline 两桶（"改日/另日/他日"还落在 DECLINE 里）
//   ⇒ 被归成 decline ⇒ 假矛盾。
//
//   V-26b 口径：
//     · 倾向 = **三桶** `accept | counter | decline | 未知`（counter 单列："不去但改日/换去处"）；
//     · 一致性 = **接受 vs 非接受**两桶判：判定 accept ⇔ 正文 accept 才一致；
//       accept 与 {counter, decline} 互斥、{counter, decline} 同为"非接受"；
//       ⇒ 判定=counter + 正文=counter ⇒ 一致；判定=counter + 正文=decline ⇒ 一致（不误报）；
//       ⇒ 判定=accept + 正文=decline/counter ⇒ **矛盾**；判定=decline + 正文=accept ⇒ **矛盾**；
//       ⇒ 正文倾向=未知（无可判反证）⇒ 一致（倾向字段自明；宁可不报，不误报）。
//   ★只检测不纠正：不改判定、不改正文、不改兑现；本函数只返回读数。
// ══════════════════════════════════════════════════════════════════════════════

/** 接受类词（"我跟你走/好，我随你去"等）。 */
const ACCEPT_WORDS = [
  '我跟你', '跟你走', '我随你', '随你去', '同去', '一起去', '一道去', '随你',
  '愿意', '好呀', '走吧', '那就去', '应下', '好，我', '同行吧'
];
/**
 * 改期/换去处类词（counter 专属；★V-26b：从旧 DECLINE 里迁出「改日/他日/另日」等）。
 * 命中即优先归 counter（"不去但改日/换去处"）。
 */
const COUNTER_WORDS = [
  '改日', '他日', '另日', '改天', '下次', '来日', '择日', '另寻', '另择', '改期',
  '换个去处', '换个地方', '再邀', '再约', '回头再', '晚些再', '日后再', '改一改'
];
/** 拒绝类词（明确"不去/不便/没空"）。 */
const DECLINE_WORDS = [
  '不去', '不了', '不便', '脱不开', '没空', '恕难', '婉拒', '今日不行', '手上有事',
  '走不开', '不能够', '不行', '算了', '不陪'
];

/**
 * ★P3：正文倾向的**轻量检测**（三桶：accept / counter / decline / 未知；只检测不纠正）。
 *
 * 判序（确定性）：① accept 严格领先 ⇒ accept；② counter>0 且 ≥ decline ⇒ counter（改期优先于纯拒）；
 * ③ decline>0 ⇒ decline；④ 全零 ⇒ 未知。
 * @param {String} text 收束正文（已剥机器块）
 * @returns {'accept'|'counter'|'decline'|'未知'}
 */
function detectTextLeaning(text) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) return '未知';
  let accept = 0;
  let counter = 0;
  let decline = 0;
  for (const w of ACCEPT_WORDS) if (s.includes(w)) accept += 1;
  for (const w of COUNTER_WORDS) if (s.includes(w)) counter += 1;
  for (const w of DECLINE_WORDS) if (s.includes(w)) decline += 1;
  if (accept === 0 && counter === 0 && decline === 0) return '未知';
  if (accept > 0 && accept > counter && accept > decline) return 'accept';
  if (counter > 0 && counter >= decline) return 'counter';
  if (decline > 0) return 'decline';
  return '未知';
}

/**
 * ★★V-26b：判定 vs 正文倾向的一致性判词（**只检测不纠正**）——
 *   "接受 vs 非接受"两桶判 + counter 单列展示：判定 accept ⇔ 正文 accept 才一致；
 *   `{counter, decline}` 同属非接受 ⇒ 不互报矛盾；倾向=未知 ⇒ 一致（无可判反证，不误报）。
 * @param {'accept'|'decline'|'counter'|String} decision 独立判定
 * @param {'accept'|'counter'|'decline'|'未知'} leaning 正文倾向
 * @returns {'一致'|'矛盾'}
 */
function consistencyVerdict(decision, leaning) {
  const d = String(decision == null ? '' : decision).trim().toLowerCase();
  const l = String(leaning == null ? '' : leaning).trim();
  // 判定非三值（探针只在判定成功时打；防御性）= 不报矛盾
  if (!InviteAnswer.DECISIONS.includes(d)) return '一致';
  if (l === '未知') return '一致';
  const judgedAccept = d === 'accept';
  const leanedAccept = l === 'accept';
  return judgedAccept === leanedAccept ? '一致' : '矛盾';
}

/**
 * ★★V-26b：`邀约-一致` 探针的**唯一读数入口**（倾向 + 判词；纯函数，正文零改动）。
 * @param {{decision:String, text:String}} p
 * @returns {{leaning:'accept'|'counter'|'decline'|'未知', verdict:'一致'|'矛盾'}}
 */
function evaluateConsistency({ decision = '', text = '' } = {}) {
  const leaning = detectTextLeaning(text);
  return { leaning, verdict: consistencyVerdict(decision, leaning) };
}

// ══════════════════════════════════════════════════════════════════════════════
// ★★V-27 K-2：**她邀你**正文倾向检测（`邀请-一致` 探针专用；**只检测不纠正**）
//
//   病（V-14 族同源风险 · V-26 判例）：正文生成模型不保证输出机器块——
//   她明明在正文里写「跟我走 / 随我来 / 我带你去」，`[[INVITE_BEGIN]]` 块却没出
//   ⇒ 系统无邀请可兑现，玩家看到"她邀了却没人跟"。本针把这种**缺块**打出来。
//
//   口径（令 `TD-20261214-V27-INVITEREG` K-2 / K-4）：
//     · 行格式：`邀请-一致 判定=有块|缺块|无 正文倾向=邀约|非邀约|未知 结果=一致|缺块|正文无`
//     · 判定：`有块` = 可用的已解析块（`blockStatus==='parsed'`）；
//             `缺块` = 无可用块 ∧ 正文倾向=邀约；
//             `无`   = 无可用块 ∧ 正文倾向≠邀约。
//     · 结果：正文倾向=未知 ⇒ 一致（不可判 ⇒ 不误报）；
//             `有块` + 邀约 ⇒ 一致；`有块` + 非邀约 ⇒ 正文无（不误报）；
//             `无块` + 邀约 ⇒ 缺块；其余 ⇒ 一致。
//     · 坏块/半块（`bad`/`stripped`）= 无可用的块：正文仍邀约 ⇒ 判 `缺块`
//       （坏块本身另由既有 `邀请-拒 因=parse 状=` 留痕，两针各管一段、不互替）。
//   ★**只检测不纠正**：不改判定、不改正文、不改 `inviteIntent`、不建幕间；
//     词表只住本文件（探针专用），**不进 prompt / 判定 / 正文**。
//   ★与 V-26 玩家邀约词表（ACCEPT/COUNTER/DECLINE）**完全分开**：这是"她邀你"的词。
// ══════════════════════════════════════════════════════════════════════════════

/** 她邀你的邀约类词（"跟我走 / 随我来 / 我带你去 / 一同去 / 一道去…"）。 */
const HER_INVITE_WORDS = [
  '跟我走', '跟我来', '跟我去', '跟我一起', '跟我一道', '跟我同去',
  '随我走', '随我来', '随我去', '随我一同', '随我一道', '随我同去',
  '我带你去', '我带你走', '我领你去', '我领你走',
  '你跟我', '你随我', '你同我',
  '咱们走', '咱们去', '咱们一同', '咱们一道',
  '我们走', '我们一同', '我们一道', '我们一起去', '我们一起走',
  '一同去', '一同走', '一道去', '一道走', '一起去', '一起走', '同去', '同往', '同行吧'
];

/**
 * ★V-27 K-2：她邀你的正文倾向（`邀约 | 非邀约 | 未知`；只检测不纠正）。
 * 判序（确定性）：空/空白 ⇒ 未知；命中任一邀约词 ⇒ 邀约；其余 ⇒ 非邀约。
 * @param {String} text 已剥机器块的正文
 * @returns {'邀约'|'非邀约'|'未知'}
 */
function detectHerInviteLeaning(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return '未知';
  for (const w of HER_INVITE_WORDS) if (s.includes(w)) return '邀约';
  return '非邀约';
}

/**
 * ★V-27 K-2：`邀请-一致` 探针的**唯一读数入口**（纯函数 · 只检测不纠正）。
 * @param {{blockStatus?:String, text?:String}} p `inviteMarker.extract()` 的 blockStatus + cleanText
 * @returns {{judgment:'有块'|'缺块'|'无', leaning:'邀约'|'非邀约'|'未知', verdict:'一致'|'缺块'|'正文无'}}
 */
function evaluateHerInviteConsistency({ blockStatus = '', text = '' } = {}) {
  const leaning = detectHerInviteLeaning(text);
  const usableBlock = String(blockStatus || '') === 'parsed';
  if (usableBlock) {
    const verdict = leaning === '非邀约' ? '正文无' : '一致';
    return { judgment: '有块', leaning, verdict };
  }
  if (leaning === '邀约') return { judgment: '缺块', leaning, verdict: '缺块' };
  return { judgment: '无', leaning, verdict: '一致' };
}

module.exports = {
  TEMPERATURE,
  MAX_TOKENS,
  MAX_ATTEMPTS,
  TIMEOUT_MS,
  PROMPT_MAX_CHARS,
  SYSTEM_PROMPT,
  ACCEPT_WORDS,
  COUNTER_WORDS,
  DECLINE_WORDS,
  buildJudgePrompt,
  parseJudgeReply,
  judgeInviteAnswer,
  detectTextLeaning,
  consistencyVerdict,
  evaluateConsistency,
  HER_INVITE_WORDS,
  detectHerInviteLeaning,
  evaluateHerInviteConsistency,
  classifyCallFailure
};
