/**
 * stayJudgeService —— V-28b「B 去留判定先行」的独立判定调用层。
 *
 * 令源：docs/世录/施工令/TD-20261215-V28B-STAYJUDGE_去留判定先行_施工令.md
 *
 * 边界：
 * - 零 DB IO；唯一外部 IO 是调用方注入的 `callFn`（AI 传输）。
 * - 与 inviteJudgeService 只共用成法，不共用 prompt、词表或判定语义。
 * - 素材唯一来源仍是 stayMarker.buildMaterialBlock；形状复用 stayMarker.checkStayShape。
 * - 绝不抛：传输失败、超时、坏 JSON、坏形状、缺配置均返回 ok:false。
 * - 正文倾向只检测、不纠正：不改正文、判定或兑现。
 */

'use strict';

const StayMarker = require('./stayMarker');

const TEMPERATURE = 0;
const MAX_TOKENS = 300;
const MAX_ATTEMPTS = 2;
const TIMEOUT_MS = 10000;
const PROMPT_MAX_CHARS = 2000;
const LINE_MAX_CHARS = 200;
const SYSTEM_PROMPT = '你是去留判定器。只输出一行 JSON，不写解释、正文、Markdown 或多余标点。';

function normalizeLine(value) {
  return String(value == null ? '' : value).trim().slice(0, LINE_MAX_CHARS);
}

/** 判定 prompt 唯一构造点；输入必须是 stayMarker.buildMaterialBlock 的产物。 */
function buildJudgePrompt(material) {
  const mat = String(material == null ? '' : material).trim().slice(0, PROMPT_MAX_CHARS);
  return [
    '【去留判定】只输出一行 JSON，不要任何其它文字。',
    `素材：${mat || '-'}`,
    '你在判断本幕收束后，她（NPC）自己留下还是离开：',
    '- stay=true = 她本轮留下，不随下一辰日程离开；',
    '- stay=false = 她本轮离开；有明确去处才写 toSceneName，没有就写 null。',
    '下一辰去向、正在办的事与玩家最后一句都只是判据；不要为讨好玩家一律留下，拿不准写 stay=false。',
    'reason = 一句理由（≤200字）；line = 她亲口说的一句（≤200字，可空）。',
    '格式（只这一行）：{"stay":true,"reason":"…","toSceneName":null,"line":"…"}'
  ].join('\n');
}

/** 从模型原文抽取第一段平衡 JSON，并复用 stayMarker 的唯一形状闸。 */
function parseJudgeReply(rawText) {
  let text = String(rawText == null ? '' : rawText).trim();
  if (!text) return { ok: false, answer: null, reason: 'json' };
  text = text.replace(/^```[a-zA-Z]*\s*/m, '').replace(/```\s*$/m, '').trim();
  const start = text.indexOf('{');
  if (start < 0) return { ok: false, answer: null, reason: 'json' };
  let depth = 0;
  let end = -1;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end < 0) return { ok: false, answer: null, reason: 'json' };
  let parsed = null;
  try { parsed = JSON.parse(text.slice(start, end + 1)); } catch (_) {
    return { ok: false, answer: null, reason: 'json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, answer: null, reason: 'shape' };
  }
  if (parsed.reason != null && typeof parsed.reason !== 'string') {
    return { ok: false, answer: null, reason: 'shape' };
  }
  if (parsed.line != null && typeof parsed.line !== 'string') {
    return { ok: false, answer: null, reason: 'shape' };
  }
  const shaped = StayMarker.checkStayShape(parsed);
  if (!shaped.ok) return { ok: false, answer: null, reason: 'shape' };
  return {
    ok: true,
    answer: {
      stay: shaped.stay.stay,
      reason: shaped.stay.reason,
      toSceneName: shaped.stay.toSceneName == null ? null : shaped.stay.toSceneName,
      line: normalizeLine(parsed.line)
    },
    reason: ''
  };
}

function emitProbe(point, line) {
  try { require('../utils/probeLogger').probe(point, line); } catch (_) { /* 埋点静默 */ }
}

function classifyCallFailure(err) {
  const msg = String((err && err.message) || '');
  const code = String((err && err.code) || '');
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT'
      || /超时|timeout|ECONNABORTED|ETIMEDOUT/i.test(`${code} ${msg}`)) return 'timeout';
  return 'http';
}

/**
 * 独立判定主入口。最多两次 = 首次 + 重试一次；任何失败均不抛穿。
 * @returns {Promise<{ok:Boolean,stay:Boolean|null,reason:String,toSceneName:String|null,line:String,
 *   attempts:Number,elapsedMs:Number,failureReason:String}>}
 */
async function judgeStay({ material = '', callFn = null, probe = null, maxAttempts = MAX_ATTEMPTS } = {}) {
  const startedAt = Date.now();
  let attempts = 0;
  const fail = (failureReason, count = attempts) => ({
    ok: false, stay: null, reason: '', toSceneName: null, line: '',
    attempts: Number(count) || 0, elapsedMs: Date.now() - startedAt, failureReason
  });
  const emit = typeof probe === 'function'
    ? (point, line) => { try { probe(point, line); } catch (_) { /* 埋点静默 */ } }
    : emitProbe;
  try {
    const totalAttempts = Math.max(1, Math.min(MAX_ATTEMPTS, Number(maxAttempts) || MAX_ATTEMPTS));
    if (typeof callFn !== 'function') {
      emit('去留-判定', `阶段=独立 结果=fail 原因=no_config 决定=- 尝试=0/${totalAttempts} 耗时=${Date.now() - startedAt}ms`);
      return fail('no_config', 0);
    }
    const prompt = buildJudgePrompt(material);
    let lastParserReason = 'json';
    for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
      attempts = attempt;
      const attemptStartedAt = Date.now();
      let raw = null;
      try { raw = await callFn(prompt); } catch (err) {
        const why = classifyCallFailure(err);
        emit('去留-判定',
          `阶段=独立 结果=fail 原因=${why} 决定=- 尝试=${attempt}/${totalAttempts} 耗时=${Date.now() - attemptStartedAt}ms`);
        if (attempt >= totalAttempts) return fail(why, attempt);
        continue;
      }
      const parsed = parseJudgeReply(raw);
      if (parsed.ok) {
        const decision = parsed.answer.stay ? '留' : '走';
        emit('去留-判定',
          `阶段=独立 结果=ok 决定=${decision} 尝试=${attempt}/${totalAttempts}`
          + ` 耗时=${Date.now() - attemptStartedAt}ms 总耗时=${Date.now() - startedAt}ms`);
        return {
          ok: true, ...parsed.answer, attempts: attempt,
          elapsedMs: Date.now() - startedAt, failureReason: ''
        };
      }
      lastParserReason = parsed.reason || 'json';
      emit('去留-判定',
        `阶段=独立 结果=badjson 原因=${lastParserReason} 决定=- 尝试=${attempt}/${totalAttempts}`
        + ` 耗时=${Date.now() - attemptStartedAt}ms 长度=${String(raw == null ? '' : raw).length}`);
      if (attempt >= totalAttempts) {
        emit('去留-判定',
          `阶段=独立 结果=fail 原因=${lastParserReason} 决定=- 尝试=${attempt}/${totalAttempts}`
          + ` 耗时=${Date.now() - startedAt}ms`);
        return fail(lastParserReason, attempt);
      }
    }
    return fail(lastParserReason || 'json', attempts);
  } catch (err) {
    try {
      emit('去留-判定', `阶段=独立 结果=fail 原因=http 决定=- 尝试=${attempts} 耗时=${Date.now() - startedAt}ms`);
    } catch (_) { /* 绝不抛 */ }
    return fail('http', attempts);
  }
}

/** 【去留·已定】事实段唯一文案点；未中地名时绝不把地名原文写给正文模型。 */
function buildDecidedFactBlock(judge) {
  const j = (judge && typeof judge === 'object' && !Array.isArray(judge)) ? judge : null;
  if (!j || j.ok !== true || typeof j.stay !== 'boolean') return '';
  const decision = j.stay ? '留下' : '离开';
  const resolved = j.stay || (j.resolvedSceneId != null && String(j.resolvedSceneId).trim() !== '');
  const unresolvedName = (!j.stay && !resolved) ? String(j.toSceneName || '').trim() : '';
  const rawReason = String(j.reason == null ? '' : j.reason);
  const safeReason = (unresolvedName && rawReason.includes(unresolvedName)) ? '另有安排' : rawReason;
  const reason = safeReason.trim().slice(0, StayMarker.REASON_MAX_CHARS) || '-';
  const rows = [`【去留·已定】她已决定${decision}，理由：${reason}。`];
  if (!j.stay) {
    const name = (!j.stay && resolved) ? String(j.toSceneName || '').trim().slice(0, StayMarker.SCENE_NAME_MAX_CHARS) : '';
    rows.push(name ? `去向已经程序核实：${name}。` : '去向未核实；不要虚构具体地名，后续由她自己的日程承接。');
  }
  const line = unresolvedName ? '' : normalizeLine(j.line);
  if (line) rows.push(`她已亲口说出口的一句：「${line}」。`);
  rows.push('请在正文中如实写她与上述决定一致的反应，不要写成旁白说明；**不要输出任何机器块**（不要写方括号标记或 JSON 块）。');
  return rows.join('\n');
}

const STAY_WORDS = [
  '我留下', '我留一辰', '我再留', '再坐一会', '再坐一会儿', '再陪你', '我在这儿', '我在这里',
  '不走了', '先不走', '暂不走', '留下陪你', '多坐一辰', '多陪你会儿', '我暂不离开'
];
const LEAVE_WORDS = [
  '我该走', '我得走', '我要走', '我先走', '我走了', '先告辞', '就此告辞', '我该回', '我得回',
  '要回去', '起身离开', '离开这里', '不留下', '不留了', '我先行一步', '我该启程', '我得启程'
];

/** 轻量正文倾向：只检测，不纠正。正反词同时命中时归未知，避免误报。 */
function detectTextLeaning(text) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) return '未知';
  const stayHits = STAY_WORDS.reduce((n, w) => n + (s.includes(w) ? 1 : 0), 0);
  const leaveHits = LEAVE_WORDS.reduce((n, w) => n + (s.includes(w) ? 1 : 0), 0);
  if (stayHits > leaveHits) return '留';
  if (leaveHits > stayHits) return '走';
  return '未知';
}

function consistencyVerdict(stay, leaning) {
  if (typeof stay !== 'boolean' || leaning === '未知') return '一致';
  return (stay && leaning === '留') || (!stay && leaning === '走') ? '一致' : '矛盾';
}

function evaluateConsistency({ stay = null, text = '' } = {}) {
  const leaning = detectTextLeaning(text);
  return { leaning, verdict: consistencyVerdict(stay, leaning) };
}

module.exports = {
  TEMPERATURE,
  MAX_TOKENS,
  MAX_ATTEMPTS,
  TIMEOUT_MS,
  PROMPT_MAX_CHARS,
  LINE_MAX_CHARS,
  SYSTEM_PROMPT,
  STAY_WORDS,
  LEAVE_WORDS,
  buildJudgePrompt,
  parseJudgeReply,
  judgeStay,
  judgeStayDecision: judgeStay,
  buildDecidedFactBlock,
  detectTextLeaning,
  consistencyVerdict,
  evaluateConsistency,
  classifyCallFailure,
  normalizeLine
};
