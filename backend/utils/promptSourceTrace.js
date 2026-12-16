/**
 * C 层：prompt 记忆段来源追踪（RECALL-OBS · 2026-11-12）
 * 不做正文注入，只在渲染点记录「哪段 ← 哪些珠子/来源」；按日 JSONL，5MB 轮转。
 * 默认开启（量小：每轮每段一行）；PROMPT_SOURCE_TRACE=off 可关。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const MAX_BYTES = 5 * 1024 * 1024;

function _mode() { return String(process.env.PROMPT_SOURCE_TRACE_MODE || (process.env.PROMPT_SOURCE_TRACE === 'off' ? 'off' : 'sample')).toLowerCase(); }
function _sampleRate() { const n = Number(process.env.PROMPT_SOURCE_TRACE_SAMPLE || 0.1); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.1; }
function _on() { const m = _mode(); if (m === 'off') return false; if (m === 'all' || m === 'on') return true; return Math.random() < _sampleRate(); }
function _dir() { return process.env.PROMPT_SOURCE_TRACE_DIR || path.join(__dirname, '..', 'logs', 'prompt-source-trace'); }
function _ids(list, key = 'beadId') {
  return (Array.isArray(list) ? list : []).slice(0, 200).map((b) => String(b?.[key] || b?.entryId || '')).filter(Boolean);
}

function logPromptSource(entry = {}) {
  if (!_on()) return false;
  try {
    const dir = _dir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const file = path.join(dir, `prompt-source-${day}.jsonl`);
    if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) {
      const rotated = file + '.1';
      try { if (fs.existsSync(rotated)) fs.unlinkSync(rotated); } catch (_) { /* ignore */ }
      fs.renameSync(file, rotated);
    }
    const row = {
      ts: new Date().toISOString(),
      saveId: entry.saveId || '',
      gameId: entry.gameId || '',
      characterId: entry.characterId || '',
      surface: entry.surface || '',
      section: entry.section || '',
      source: entry.source || '',
      count: entry.count ?? (Array.isArray(entry.beads) ? entry.beads.length : 0),
      ids: _ids(entry.beads)
    };
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    return true;
  } catch (_) { return false; }
}

module.exports = { logPromptSource };
