/**
 * aiCallErrorLog — AI 调用失败落盘（2026-07-30 WATCH-014 复发排查配套）
 *
 * 背景：独白/对话等 AI 调用失败原因此前只打终端 stdout，
 * 而生产后端 stdout 为块缓冲重定向，进程强杀时缓冲证据全灭
 * （2026-07-30 实测：12 次独白调用仅 4 珠落库，失败原因无从查起）。
 *
 * 自此所有 AI 调用失败同步落 backend/logs/ai-call-errors.log（JSON Lines），
 * 与终端日志解耦——终端可丢，证据不丢。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ERROR_LOG = path.join(__dirname, '..', 'logs', 'ai-call-errors.log');

/**
 * @param {Object} entry
 * @param {String} entry.source - 失败来源（如 'ModelProvider.condense' / 'SubjectiveSensing.sense'）
 * @param {String} [entry.character] - 角色名（独白链路）
 * @param {String} [entry.saveId] / gameId
 * @param {Error|String} entry.error - 失败原因
 * @param {Object} [entry.extra] - 附加上下文（HTTP status、响应片段等）
 */
function logAiCallError(entry) {
  try {
    const err = entry.error;
    const row = {
      ts: new Date().toISOString(),
      source: entry.source || 'unknown',
      character: entry.character || null,
      saveId: entry.saveId || null,
      gameId: entry.gameId || null,
      message: err?.message || String(err || ''),
      httpStatus: err?.response?.status || null,
      responseSnippet: err?.response?.data ? JSON.stringify(err.response.data).substring(0, 300) : null,
      code: err?.code || null,   // ECONNABORTED / ETIMEDOUT / ECONNREFUSED 等
      extra: entry.extra || null
    };
    fs.mkdirSync(path.dirname(ERROR_LOG), { recursive: true });
    fs.appendFileSync(ERROR_LOG, JSON.stringify(row) + '\n', 'utf8');
  } catch (e) {
    // 落盘失败静默——不能让证据链本身成为故障源
  }
}

module.exports = { logAiCallError };
