/**
 * 召回可观测性（RECALL-OBS · 2026-11-12）
 *
 * 设计：分层，不把所有东西塞一个文件。
 *   A 层（always）  recall-window.log：既有桶计数/入选数（不动）
 *   B 层（sample）  logs/recall-trace/recall-YYYY-MM-DD.jsonl：每次召回的 beadId/layer/caller
 *   C 层（debug）   prompt 渲染归因（后续 P2b，不在此文件）
 *
 * 防爆：
 *   - B 层默认 **采样**（RECALL_TRACE_MODE=sample, RECALL_TRACE_SAMPLE=0.1），
 *     测试/诊断可置 `RECALL_TRACE_MODE=all`；
 *   - 按日分文件 + 单文件 5MB 轮转（超出写 `.1`，只留一代，避免无限增长）；
 *   - 只记 id/layer/计数，不记珠子正文；失败静默。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 5 * 1024 * 1024;

function _mode() { return String(process.env.RECALL_TRACE_MODE || 'sample').toLowerCase(); }
function _sampleRate() {
  const n = Number(process.env.RECALL_TRACE_SAMPLE || 0.1);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.1;
}
function _shouldLog() {
  const m = _mode();
  if (m === 'off') return false;
  if (m === 'all' || m === 'detail') return true;
  return Math.random() < _sampleRate();
}

function _dir() {
  return process.env.RECALL_TRACE_DIR || path.join(__dirname, '..', 'logs', 'recall-trace');
}

function _shape(list) {
  // 紧凑元组 [beadId, layer]：比对象省约 40%；上限 200 防病态爆量
  return (Array.isArray(list) ? list : []).slice(0, 200).map((b) => [
    String(b?.beadId || b?.entryId || ''),
    b?.layer ?? null
  ]).filter((x) => x[0]);
}

function logRecallTrace(entry = {}) {
  if (!_shouldLog()) return false;
  try {
    const dir = _dir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const file = path.join(dir, `recall-${day}.jsonl`);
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
      caller: entry.caller || 'unknown',
      now: entry.now || null,
      counters: entry.counters || null,
      filteredOut: entry.filteredOut ?? null,
      dedup: entry.dedup ?? null,
      truncated: Array.isArray(entry.truncated) ? entry.truncated.length : 0,
      selfCount: Array.isArray(entry.selfBeads) ? entry.selfBeads.length : 0,
      sceneCount: Array.isArray(entry.sceneBeads) ? entry.sceneBeads.length : 0,
      self: _shape(entry.selfBeads),
      scene: _shape(entry.sceneBeads),
      note: entry.note || ''
    };
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    return true;
  } catch (_) { return false; }
}

module.exports = { logRecallTrace };
