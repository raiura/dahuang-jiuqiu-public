/**
 * characterAnchorService — 人锚（在场持久载体）专用轻写口
 *
 * M18（2026-11-02）：载体 = `UserSave.data.characterStates[charId].presenceScene` / `.presenceAt`
 *   ★**不碰** `currentLocation`（M9 把它当"计划值"读，见 routes/characters.js:175）。
 *   ★专用 dot-path `$set`（**不复用** saveStateService.saveCharacterState 的整块 cast/save/strict 剥皮）。
 *   ★每次调用**只 1 次 `UserSave.updateOne`**（N 个 dot-path），不许 N 次。
 *   ★守卫：saveId 缺 / characterStates 形态异常（null/非对象）⇒ 跳过 + 探针，不抛（不让主链 500）。
 *   先例：messageBeadService.js:582 / characterPositionAuthority.js:329（同型 dot-path）。
 *
 * M18-FIX2（2026-11-04 乙方案）：
 *   ★M-1：抽出纯函数 `buildPresenceSet(entries)`；`writePresenceAnchors` 改调它（对话链行为逐字不变）。
 *   ★G-3/丁：呼吸写后回读（`select('data.characterStates')` 收窄）⇒ 回读=有|无 判=ok|被覆盖。
 *   ★advance 合并写时复用 `buildPresenceSet` + `probePresenceWrite`（见 timeEngine）。
 */

'use strict';

const Logger = require('../utils/logger');

function _probe(line) {
  try { require('../utils/probeLogger').probe('人锚-写入', line); } catch (_) { /* 埋点静默 */ }
}

/**
 * ★M-1：纯函数——把 entries 拼成 dot-path `$set`（无 IO、无探针）。
 * @param {Array<{characterId:string,name?:string,sceneId:string}>} entries
 * @returns {{$set:Object, ok:Array, skipped:number}}
 */
function buildPresenceSet(entries = []) {
  const list = (Array.isArray(entries) ? entries : []).filter(e => e && e.characterId);
  const $set = {};
  const invalid = [];   // ★必修4：对话链无效条目仍要打 skip 针（恢复 HEAD:55-57 行为）
  const ok = [];
  let skipped = 0;
  for (const e of list) {
    const cid = String(e.characterId || '').trim();
    const sceneId = String(e.sceneId || '').trim();
    const name = String(e.name || cid || '-');
    if (!cid || !sceneId) { skipped++; invalid.push({ name, reason: !cid ? '缺角色id' : '缺场景' }); continue; }
    // ★dot-path（既建格也不覆盖整块）；presenceAt = Date（裁决2，与 E 内既有时间字段一致）
    $set[`data.characterStates.${cid}.presenceScene`] = sceneId;
    $set[`data.characterStates.${cid}.presenceAt`] = new Date();
    ok.push({ cid, sceneId, name });
  }
  return { $set, ok, skipped, invalid };
}

/**
 * ★G-3/丁：写后回读 + 探针（呼吸 unique）。advance 合并写后也调用它。
 * @param {{saveId:string, source:string, ok:Array, skipped:number, matched:number, modified:number}} p
 */
async function probePresenceWrite({ saveId, source = '对话', ok = [], skipped = 0, matched = 0, modified = 0 } = {}) {
  const { UserSave } = require('../models');
  let readback = '未回读';
  let readbackVerdict = '';
  // 仅呼吸且 modified>0 才回读（+1 读/辰）；select 收窄，不整档读
  if (source === '呼吸' && Number(modified) > 0) {
    try {
      const doc = await UserSave.findById(saveId).select('data.characterStates').lean();
      const cs = (doc && doc.data && doc.data.characterStates) || {};
      let hits = 0;
      for (const r of ok) {
        const v = cs && cs[r.cid] && cs[r.cid].presenceScene;
        if (String(v || '').trim()) hits++;
      }
      readback = hits > 0 ? '有' : '无';
      readbackVerdict = hits > 0 ? 'ok' : '被覆盖';
    } catch (rbErr) {
      readback = '未回读';
      readbackVerdict = '回读失败';
    }
  }
  const judged = Number(matched) > 0 ? (Number(modified) > 0 ? (readbackVerdict || 'ok') : '无变化') : '未命中档';
  if (source !== '呼吸') {
    for (const r of ok) _probe(`源=${source} 角色=${r.name} 场景=${r.sceneId} 结果=${Number(matched) > 0 ? 'ok' : '未落库'} 命中=${matched} 改=${modified}`);
  } else {
    _probe(`人锚-呼吸 拼=${ok.length} 跳=${skipped} 命中=${matched} 改=${modified} 回读=${readback} 判=${judged}`);
  }
  return { readback, judged };
}

/**
 * @param {Object} p
 * @param {string} p.saveId
 * @param {Array<{characterId:string,name?:string,sceneId:string}>} p.entries
 * @param {'呼吸'|'对话'} p.source
 * @param {Object} [p.container] 可选：调用方已有的 data.characterStates（用于形态守卫）
 * @returns {Promise<{written:number,skipped:number,matched?:number,modified?:number}>}
 */
async function writePresenceAnchors({ saveId, entries = [], source = '对话', container = undefined } = {}) {
  const list = (Array.isArray(entries) ? entries : []).filter(e => e && e.characterId);
  const skip = (character, reason) => {
    try { _probe(`源=${source} 角色=${character || '-'} 场景=- 结果=skip 原因=${reason}`); } catch (_) { /* 静默 */ }
  };
  try {
    if (!saveId) {
      skip('-', 'no_saveId');
      if (source === '呼吸') _probe(`人锚-呼吸 拼=0 跳=${list.length} 命中=0 改=0 回读=未回读 判=未命中档`);
      return { written: 0, skipped: list.length };
    }
    // 形态守卫（调用方传了容器才判；不额外读库）
    if (container !== undefined) {
      if (container === null || typeof container !== 'object' || Array.isArray(container)) {
        skip('-', '容器异常');
        if (source === '呼吸') _probe(`人锚-呼吸 拼=0 跳=${list.length} 命中=0 改=0 回读=未回读 判=未命中档`);
        return { written: 0, skipped: list.length };
      }
    }

    const built = buildPresenceSet(entries);
    const { $set, ok, skipped, invalid } = built;
    // ★必修4 甲：恢复对话链无效条目的 skip 探针（与 HEAD 行为一致；呼吸不逐条打）
    if (source !== '呼吸') { for (const bad of invalid) skip(bad.name, bad.reason); }
    if (!ok.length) {
      if (source === '呼吸') _probe(`人锚-呼吸 拼=0 跳=${skipped} 命中=0 改=0 回读=未回读 判=未命中档`);
      return { written: 0, skipped };
    }

    const { UserSave } = require('../models');
    // ★探针必须报落库结果，不是"拼好的条数"（M18-BUG-1 判例：0 命中时也报"写了5"=撒谎）
    const upRes = await UserSave.updateOne({ _id: saveId }, { $set });
    const matched = Number((upRes && upRes.matchedCount) || 0);
    const modified = Number((upRes && upRes.modifiedCount) || 0);
    await probePresenceWrite({ saveId, source, ok, skipped, matched, modified });
    return { written: ok.length, skipped, matched, modified };
  } catch (e) {
    Logger.warn('[CharacterAnchor] 人锚写入失败（不阻塞主链）:', e.message);
    try { _probe(`源=${source} 角色=- 场景=- 结果=skip 原因=异常:${String(e.message || e).slice(0, 40)}`); } catch (_) { /* 静默 */ }
    if (source === '呼吸') { try { _probe(`人锚-呼吸 写=0 跳=${list.length}`); } catch (_) { /* 静默 */ } }
    return { written: 0, skipped: list.length };
  }
}

module.exports = { writePresenceAnchors, buildPresenceSet, probePresenceWrite };