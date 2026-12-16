/**
 * yaoAuthorFillSync.js — ★B-3 作者补清单「补缺式同步口」（TD-20261114-DEEPGOVERN-40B·雷 2026-11-14 18:0x 批「可以同步做」）
 *
 * 【问题】雷在 B-3 清单（TD-20261114-DEEPGOVERN-40B-B3）填的 hexagram / anchor(position) / postManifest
 *   先落**模板正本**；但档内事件珠副本 14/14 全是非 pristine（血肉珠）⇒ `syncTemplateToSave` 的非 pristine
 *   支只收敛 renown/eventActorIds（E4 血肉保护·qianlongService.js:1388-1397）⇒ 爻色面**不会自动进档**。
 *
 * 【本口口径（甲案·雷批）】
 *   · **补缺不覆盖**：只填副本的空字段（hexagram='' / anchor.position 缺 / postManifest 空），
 *     档内已有的值一字不动（与 B-2 回填同口径）；
 *   · 按 `materializedFrom` **精确对源**模板珠（不用 summary 猜）；
 *   · 默认 **dry-run**（apply=false 只报计划）；写走 mongoose `updateOne`（schema cast）；
 *   · 探针 `事件-作者补同步` 恒打含 0（扫描/将写/已写/跳过）——「没满足」与「没在跑」分得开。
 *
 * 【不改的】不动 `syncTemplateToSave` 语义（扩非 pristine 支收敛爻色面 = E4 边界·须雷单独定音）。
 *
 * @module services/yaoAuthorFillSync
 */
'use strict';

const Logger = require('../utils/logger');

const TEMPLATE_SAVE_ID = '__template__';

function _hasHex(t) { return !!String((t.yaoProfile && t.yaoProfile.hexagram) || '').trim(); }
function _hasAnchor(t) { return !!(t.yaoAnchor && t.yaoAnchor.position !== undefined && t.yaoAnchor.position !== null); }
function _hasPost(t) { return !!String((t.yaoChange && t.yaoChange.postManifest) || '').trim(); }

function _missingOf(copy) {
  const hex = String((copy.yaoProfile && copy.yaoProfile.hexagram) || '').trim();
  const anchor = !!(copy.yaoAnchor && copy.yaoAnchor.position !== undefined && copy.yaoAnchor.position !== null);
  const post = String((copy.yaoChange && copy.yaoChange.postManifest) || '').trim();
  return { hex: !hex, anchor: !anchor, post: !post };
}

/**
 * 补缺式同步：模板（作者补值）→ 指定档内副本（只填副本空字段）。
 * @param {Object} p
 * @param {string} p.gameId
 * @param {string[]} p.saveIds 目标档（**仅雷授权面**·如 3516/9856）
 * @param {boolean} [p.apply=false] true=真写；false=dry-run 只报计划
 * @returns {Promise<{scanned:number, planned:number, written:number, skipped:number, details:Array}>}
 */
async function syncAuthorYaoFill({ gameId, saveIds, apply = false } = {}) {
  const out = { scanned: 0, planned: 0, written: 0, skipped: 0, details: [] };
  if (!gameId || !Array.isArray(saveIds) || !saveIds.length) return out;
  try {
    const models = require('../models');
    const Ch = models.ChronicleV2;
    const templates = await Ch.find({ gameId, saveId: TEMPLATE_SAVE_ID, qianlong: true, eventType: 'yaobian' }).lean();
    const auth = templates.filter((t) => _hasHex(t) || _hasAnchor(t) || _hasPost(t));
    out.scanned = auth.length;
    for (const sv of saveIds) {
      for (const t of auth) {
        const copy = await Ch.findOne({
          gameId, saveId: String(sv), eventType: 'yaobian',
          ownerType: t.ownerType, ownerId: t.ownerId, materializedFrom: t.entryId
        }).lean();
        if (!copy) { out.skipped++; continue; }
        const miss = _missingOf(copy);
        const set = {};
        if (miss.hex && _hasHex(t)) set['yaoProfile.hexagram'] = t.yaoProfile.hexagram;
        if (miss.anchor && _hasAnchor(t)) set['yaoAnchor.position'] = t.yaoAnchor.position;
        if (miss.post && _hasPost(t)) set['yaoChange.postManifest'] = t.yaoChange.postManifest;
        if (!Object.keys(set).length) { out.skipped++; continue; }
        out.planned++;
        out.details.push({ saveId: String(sv), copyEntryId: copy.entryId, templateEntryId: t.entryId, fields: Object.keys(set) });
        if (apply) {
          await Ch.updateOne({ _id: copy._id }, { $set: set });
          out.written++;
        }
      }
    }
    try {
      require('../utils/probeLogger').probe('事件-作者补同步',
        `档=${saveIds.map((s) => String(s).slice(-4)).join(',')} 模板带值=${out.scanned} 将写=${out.planned} 已写=${out.written} 跳过=${out.skipped} 模式=${apply ? 'apply' : 'dry-run'}`);
    } catch (_) { /* 埋点静默 */ }
    return out;
  } catch (e) {
    Logger.warn('[yaoAuthorFillSync] 同步失败:', e.message);
    try { require('../utils/probeLogger').probe('事件-作者补同步', `结果=失败 原因=${e.message}`); } catch (_) { /* 静默 */ }
    return out;
  }
}

module.exports = { syncAuthorYaoFill, TEMPLATE_SAVE_ID };
