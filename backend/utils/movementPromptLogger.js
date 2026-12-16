/**
 * movementPromptLogger — ★P2-A（QIXI-20261021 · 行16 / CQ-05·CQ-11）移动 prompt **全文**落盘
 *
 * ## 为什么必须单开一个文件（不复用 `movement-recon.log`）
 * `movementReconLogger` 的纪律是**单行**（`_fmt` 压行 + 500 字截断），注释逐字写着
 * 「**不记录**玩家原话全文 / 完整 prompt/正文（只记段标志与响应头）」——
 * 把整份 prompt 塞进去会破坏单行可 grep 纪律，也会让一条事件变成上千行。
 * ⇒ P1 锁位清单 §四-6 / Y-14 裁定：**新开 `backend/logs/movement-prompts.log`**（与
 *   `scriptwriter-prompts.log` / `standard-prompts.log` / `subjective-prompts.log` 同族但**不混库**，
 *   A/B 对照时两链不互相冲掉）。
 *
 * ## 落点（唯一调用方）
 * `movementNarrative.buildGenerateFn` 的 generateMovementSegment：
 *   · 导演链（scriptwriter）：真正发出去的是 `directorPrompt`（+ `getDirectorSystemPrompt()` 的 system）
 *     —— `messages` 已被绕过（见 `movementNarrative.js` 的 C2 注释）；
 *   · 凝练链（condenseEx）：真正发出去的是 `messages.system` + `messages.user`（含 `[收束指令]`）。
 * 两链都在 `_api._callModel` 调用**之前**落盘 ⇒ 日志与"AI 实际收到什么"同源。
 *
 * ## 纪律（照 `movementReconLogger` 的成法）
 * - 日志集中一处：`backend/logs/movement-prompts.log`；
 * - **失败静默**：埋点不是业务，任何 IO 异常都不许阻塞移动；
 * - **jest 不污染**：`NODE_ENV=test` 且未显式给 `MOVEFLOW_PROMPT_LOG_FILE` ⇒ 不落盘；
 * - **有界**：默认 8MB 轮转，保留 `.1` 一份（`MOVEFLOW_PROMPT_LOG_MAX_BYTES` 可调）；
 * - **可整关**：`MOVEFLOW_PROMPT_LOG=0`（实测判 A/B 时关掉即回到无全文状态）；
 * - **脱敏**：prompt 里的 `sk-…` / `apiKey=…` 一律打码（**绝不落 API key**；整份 aiConfig 根本不传进来）。
 *
 * ## 事件块格式（与 `scriptwriter-prompts.log` 同形，便于同一套 grep 手法）
 * ```
 * ================================================================================
 * [2026-10-21T00:00:00.000Z] saveId=… entryId=… breath=2/5 phase=journey chain=scriptwriter attempt=1 promptChars=7910 sections=途中头+场景+…
 * --------------------------------------------------------------------------------
 * [system] …（可能为空）
 * [prompt] …全文…
 * ```
 *
 * @module utils/movementPromptLogger
 */

'use strict';

const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(__dirname, '../logs');
const DEFAULT_FILE = path.join(LOG_DIR, 'movement-prompts.log');
const FILE_SEP = '='.repeat(80);
const META_SEP = '-'.repeat(80);
/** 默认轮转阈值 8MB（与 `movementReconLogger` 同约定；只保留 `.1`） */
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;

function _enabled() {
  // ★每次调用读 env（不在模块加载期钉死）：测试/实测可随时开关，且不必重载模块。
  if (String(process.env.MOVEFLOW_PROMPT_LOG || '1') === '0') return false;
  if (process.env.NODE_ENV === 'test' && !process.env.MOVEFLOW_PROMPT_LOG_FILE) return false;
  return true;
}

function _file() {
  return process.env.MOVEFLOW_PROMPT_LOG_FILE || DEFAULT_FILE;
}

function _maxBytes() {
  const n = Number(process.env.MOVEFLOW_PROMPT_LOG_MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_BYTES;
}

/**
 * 脱敏：只擦"密钥形状"的片段，不改正文。
 * ★为什么连 prompt 也要擦：prompt 理论上不该含 key，但"不该"不是"不会"——
 *   一旦上游把 settings/apiKey 误拼进 prompt，日志会把密钥永久落盘（实测排查时最容易发生）。
 */
function redact(text) {
  let out = String(text == null ? '' : text);
  // OpenAI/常见供应商 key 形状：sk-xxxxx / sk-proj-xxxx
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***REDACTED***');
  // key=… / apiKey: … / api_key = …（只擦值，不擦键名，便于看出"这里本该没有 key"）
  out = out.replace(/((?:api[_-]?key|apikey|authorization)\s*[:=]\s*)([^\s"',;]+)/gi, '$1***REDACTED***');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer ***REDACTED***');
  return out;
}

function _fmtMetaValue(value) {
  const text = String(value == null ? '' : value)
    .replace(/\r\n?/g, ' ')
    .replace(/[\n\t]+/g, ' ')
    .replace(/\s+/g, '_')
    .trim();
  return text || '-';
}

/** 有界：超阈值就轮转（只保留一份 `.1`） */
function _rotateIfNeeded(file, maxBytes) {
  try {
    const stat = fs.statSync(file);
    if (stat.size < maxBytes) return;
    const backup = `${file}.1`;
    try { fs.unlinkSync(backup); } catch (_) { /* 无旧备份 */ }
    fs.renameSync(file, backup);
  } catch (_) { /* 文件不存在/无权限 ⇒ 下一次 append 会处理 */ }
}

/**
 * 落一条移动 prompt 全文块（**多行**，与单行的 `movement-recon.log` 分开）。
 *
 * @param {Object} params
 * @param {string} [params.saveId]
 * @param {string} [params.entryId]        移动珠 entryId（排障对回珠子）
 * @param {number} [params.breathIndex]    本息息号
 * @param {number} [params.totalBreaths]   总息数（与 breathIndex 拼成 `2/5`）
 * @param {string} [params.phase]          departure/journey/arrival…
 * @param {string} [params.chain]          scriptwriter | condenseEx（实际走的链）
 * @param {number} [params.attempt]        第几次尝试（重试时重复落，便于看"同一息发了几份"）
 * @param {string} [params.systemText]     真发出去的 system 档
 * @param {string} [params.promptText]     ★真发出去的 prompt 全文
 * @param {string} [params.sections]       段标志（侦察用；同 `_promptSectionsText`）
 */
function logMovementPrompt({
  saveId = null,
  entryId = null,
  breathIndex = null,
  totalBreaths = null,
  phase = null,
  chain = null,
  attempt = 1,
  systemText = '',
  promptText = '',
  sections = ''
} = {}) {
  if (!_enabled()) return;
  try {
    const file = _file();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    _rotateIfNeeded(file, _maxBytes());
    const breath = (breathIndex == null ? '-' : String(breathIndex))
      + '/' + (totalBreaths == null ? '?' : String(totalBreaths));
    const meta = [
      `saveId=${_fmtMetaValue(saveId)}`,
      `entryId=${_fmtMetaValue(entryId)}`,
      `breath=${breath}`,
      `phase=${_fmtMetaValue(phase)}`,
      `chain=${_fmtMetaValue(chain)}`,
      `attempt=${_fmtMetaValue(attempt)}`,
      `promptChars=${String(promptText || '').length}`,
      `sections=${_fmtMetaValue(sections)}`
    ].join(' ');
    const system = redact(systemText);
    const prompt = redact(promptText);
    const block = `\n${FILE_SEP}\n[${new Date().toISOString()}] ${meta}\n${META_SEP}\n`
      + (system ? `[system]\n${system}\n` : '')
      + `[prompt]\n${prompt}\n`;
    fs.appendFileSync(file, block, 'utf8');
  } catch (_) { /* 埋点失败静默：日志不是业务 */ }
}

module.exports = {
  logMovementPrompt,
  redact,
  DEFAULT_FILE,
  DEFAULT_MAX_BYTES,
  // 供锚单测读 env 解析结果（★不承诺对外稳定）
  _enabled,
  _file,
  _maxBytes
};
