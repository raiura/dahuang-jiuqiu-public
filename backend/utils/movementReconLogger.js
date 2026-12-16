/**
 * movementReconLogger — ★C2 导演链路**专属侦察日志**（雷 2026-10-20：「单开一个 log 很必要」）
 *
 * ## 为什么有了 `guanwai-probes.log` 还要单开这一个
 * `movement-ai` 探针行是**单行摘要**（链/导演/感知/耗时/段/台词…），用来"一眼判链路对不对"；
 * 但 C2 接入后"肯定还会遇到更多问题"（雷原话），排查时需要看到**一息之内**发生了什么：
 *   · 剧本师 prompt 到底渲染了哪些段（途中头/场景/上一息/角色感知/玩家/节拍/指令/契约）；
 *   · 每个同行者的感知明细（mood/thoughts/记忆/来路/降级）；
 *   · 感知耗时 / 剧本师耗时 / AI 耗时 三段拆开；
 *   · 回落原因（无同行感知 / 脚本师无产出 / 导演链异常）；
 *   · 响应拆段后的说话人/情绪分布。
 * ⇒ 这些进 `guanwai-probes.log` 会把单行摘要撑爆/冲掉；所以**单开** `movement-recon.log`。
 *
 * ## 纪律（照 `probeLogger` 的成法）
 * - 日志集中一处：`backend/logs/movement-recon.log`（不东放西放）；
 * - **失败静默**：埋点不是业务，任何 IO 异常都不许阻塞移动；
 * - **jest 不污染**：`NODE_ENV=test` 且未显式给 `MOVEFLOW_RECON_LOG` ⇒ 不落盘（锚用 env 指到临时文件）；
 * - **有界**：默认 8MB 轮转，保留 `.1` 一份（`MOVEFLOW_RECON_MAX_BYTES` 可调；`MOVEFLOW_RECON=0` 可整关）；
 * - **单行**：值里的换行/制表/连续空白压成 `_`，避免一条事件拆成多行。
 *
 * ## 事件
 * | event | 时机 | 关键字段 |
 * |:--|:--|:--|
 * | `build`  | 剧本师 prompt 组装完、调 AI 前 | 息/相位/路线/链选/感知/感知明细/玩档/前文/输入/提示段/promptChars/感知时/建时 |
 * | `ai`     | AI 成功返回并拆段后 | 尝试/ai时/ret/段/台词/情绪/说话人/响应头 |
 * | `fallback` | 请求了 scriptwriter 但回落 condenseEx | 链选/原因/感知/感知时 |
 * | `error`  | 单次尝试抛错 | 尝试/原因 |
 *
 * ★**不记录**：玩家原话全文（只记字数）、完整 prompt/正文（只记段标志与响应头；
 *   正文在珠子里可查，日志不重复抄）。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(__dirname, '../logs');
const DEFAULT_FILE = path.join(LOG_DIR, 'movement-recon.log');

/** env：`MOVEFLOW_RECON_LOG` 覆盖路径（测试/临时侦察） */
const LOG_FILE = process.env.MOVEFLOW_RECON_LOG || DEFAULT_FILE;
/** env：`MOVEFLOW_RECON=0` 整关 */
const ENABLED = String(process.env.MOVEFLOW_RECON || '1') !== '0';
/** env：轮转阈值（默认 8MB；只保留 `.1`） */
const MAX_BYTES = (() => {
  const n = Number(process.env.MOVEFLOW_RECON_MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? n : 8 * 1024 * 1024;
})();

function _fmt(value) {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '-';
  const text = String(value)
    .replace(/\r\n?/g, ' ')
    .replace(/[\n\t]+/g, ' ')
    .replace(/\s+/g, '_')
    .trim();
  // ★单行纪律：超长值截断（prompt/响应头由调用方先截；这里兜底 500 字）
  return text ? text.slice(0, 500) : '-';
}

function _line(event, data) {
  const fields = Object.keys(data || {})
    .map(key => `${key}=${_fmt(data[key])}`)
    .join(' ');
  return `[${new Date().toISOString()}] [C2侦察][${event}] ${fields}`.trimEnd();
}

/** 有界：超阈值就轮转（只保留一份 `.1`） */
function _rotateIfNeeded() {
  try {
    const stat = fs.statSync(LOG_FILE);
    if (stat.size < MAX_BYTES) return;
    const backup = `${LOG_FILE}.1`;
    try { fs.unlinkSync(backup); } catch (_) { /* 无旧备份 */ }
    fs.renameSync(LOG_FILE, backup);
  } catch (_) { /* 文件不存在/无权限 ⇒ 下一次 append 会处理 */ }
}

/**
 * 打一条 C2 侦察事件（单行 key=value）。
 * @param {String} event - build | ai | fallback | error（其他自定义事件也允许）
 * @param {Object} data  - 字段表（键会原样出现在行里；值自动单行化）
 */
function recon(event, data = {}) {
  if (!ENABLED) return;
  // ★jest 默认不落盘：既有测试跑批不应污染实测基线；需要验证日志的锚用 env 指到临时文件。
  if (process.env.NODE_ENV === 'test' && !process.env.MOVEFLOW_RECON_LOG) return;
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    _rotateIfNeeded();
    fs.appendFileSync(LOG_FILE, `${_line(event, data)}\n`);
  } catch (_) { /* 埋点失败静默：日志不是业务 */ }
}

module.exports = { recon, LOG_FILE, MAX_BYTES, ENABLED };
