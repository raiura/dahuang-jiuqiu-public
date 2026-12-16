/**
 * 导演身份卡 A/B 追踪日志（2026-11-12 · #13）
 * 新文件：backend/logs/director-card-trace.log（JSONL）
 * 目的：不解析整份 scriptwriter prompt，也能按轮统计「哪些角色带卡、卡长、导演 prompt 长度」。
 * 只写本地日志；失败静默（不阻塞主链）。
 */
'use strict';

const fs = require('fs');
const path = require('path');

function logDirectorCardTrace(entry = {}) {
  try {
    const dir = path.join(__dirname, '..', 'logs');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const row = {
      ts: new Date().toISOString(),
      saveId: entry.saveId || '',
      gameId: entry.gameId || '',
      mode: entry.mode || '',
      presentCount: entry.presentCount ?? 0,
      cards: Array.isArray(entry.cards) ? entry.cards : [],
      promptLen: entry.promptLen ?? null,
      scriptwriterMode: entry.scriptwriterMode !== false,
      note: entry.note || ''
    };
    fs.appendFileSync(path.join(dir, 'director-card-trace.log'), JSON.stringify(row) + '\n', 'utf8');
  } catch (_) { /* 日志失败不阻塞 */ }
}

module.exports = { logDirectorCardTrace };
