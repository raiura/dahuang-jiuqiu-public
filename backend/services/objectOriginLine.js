/**
 * objectOriginLine — 应物「来历行」**唯一实现**（原 `DialogueContextBuilder._buildObjectOriginLine` 逻辑抽出）
 *
 * ★TD-20261113-YINGWU-OBJECT-ORIGIN-CHAINB（雷 2026-11-13 定音「链B 来历一行自然是要的」）：
 *   链 A【应物志】与链 B【象物/近身应物】都要同一句「来历」⇒ 判据与文本生成**收口到本文件**
 *   （判例㉑ 单口径：不许两处各算一次）。调用方：
 *     · `dialogueContextBuilder._buildObjectOriginLine`（链 A·薄委托）
 *     · `innateConstitutionService.resolveNearBody` / `getConstitution`（链 B·bindings.origin）
 *
 * 口径（沿用 FLESH-B2 a 案·雷 2026-11-09 定音）：
 *   ① L5+ 珠按 spacetime **升序**（铸成层最前；同坐标稳定）；
 *   ② 取**最早一颗「有内容」珠**——`qianlongService.isContentFramework`（summary 非骨架语 ∨ flesh 非空）；
 *   ③ 文本**优先 summary**（点题一行）；summary 骨架/空 ⇒ 回落 flesh；
 *   ④ **全骨架 ⇒ `''`**（不打骨架语空行）；
 *   ⑤ 层位以 `ageTag·` 前缀；文本自带 ageTag 时先剪掉（避免「第1世·第1世：」双写）；
 *   ⑥ 硬截断 ≤ maxChars（默认 40 字·R4 防爆）；无珠/无 L5+ ⇒ `''`。
 *
 * @module services/objectOriginLine
 */
'use strict';

const Logger = require('../utils/logger');

const PAD = (n) => String(Math.max(0, Number(n) || 0)).padStart(12, '0');

/** 时空比较键（八层前七层；hour 不参与——框架珠 hour=-1 哨兵） */
function stamp(bead) {
  const sp = (bead && bead.spacetime) || {};
  return ['origin', 'epoch', 'cycle', 'era', 'year', 'month', 'day'].map(k => PAD(sp[k])).join('|');
}

/**
 * 生成应物来历行（含 `[来历] ` 前缀）；全骨架/无珠 ⇒ `''`。
 * @param {Object} p
 * @param {String} p.gameId
 * @param {String} p.saveId
 * @param {String} p.objectId
 * @param {Number} [p.maxChars=40]
 * @param {Boolean} [p.withPrefix=true] 是否带 `[来历] ` 前缀（链 B 传 false·由象物段〔〕包裹）
 * @returns {Promise<String>}
 */
async function buildObjectOriginLine({ gameId, saveId, objectId, maxChars = 40, withPrefix = true } = {}) {
  if (!gameId || !saveId || !objectId) return '';
  try {
    const QianlongService = require('./qianlongService');

    // ★kind 读侧（甲案·雷 2026-11-13 定音：载体只写 L1–L4·不写 L5+；[来历] 读 kind 档）：
    //   载体档 object.kind 指向 kind 档 ⇒ 先读 kind 档的 L5+；kind 档无内容时回落自身
    //   （兼容旧数据：kind 空 / kind==自身 / kind 档尚无框架珠）。
    let kindId = '';
    try {
      const ObjectModel = require('../models/object');
      const obj = await ObjectModel.findOne({ gameId, objectId }).select('objectId kind').lean();
      if (obj && obj.kind && String(obj.kind) !== String(objectId)) kindId = String(obj.kind);
    } catch (kErr) {
      Logger.warn('[objectOriginLine] kind 读侧降级（按自身读）:', objectId, kErr && kErr.message);
    }

    const lineOf = async (targetId, saveIdOverride) => {
      const beads = await QianlongService.recall({ gameId, saveId: saveIdOverride || saveId, ownerType: 'object', ownerId: targetId });
      if (!Array.isArray(beads) || !beads.length) return '';
      const high = beads.filter(b => Number(b && b.layer) >= 5);
      if (!high.length) return '';
      const sorted = [...high].sort((a, b) => (stamp(a) < stamp(b) ? -1 : stamp(a) > stamp(b) ? 1 : 0));
      const pick = sorted.find(b => QianlongService.isContentFramework(b));
      if (!pick) return '';
      const tag = String(pick.ageTag || '').trim();
      const summary = String(pick.summary || '').trim();
      const summarySkeleton = !summary || QianlongService.PRISTINE_MARKERS.some(m => summary.includes(m));
      const flesh = (typeof pick.flesh === 'string') ? pick.flesh.trim() : '';
      const raw = summarySkeleton ? flesh : summary;
      if (!raw) return '';
      let text = raw;
      if (tag && text.startsWith(tag)) text = text.slice(tag.length);
      text = text.replace(/^[：:·、\s]*框架[：:]\s*/, '').replace(/^[：:·、\s]+/, '');
      const line = (withPrefix ? '[来历] ' : '') + (tag ? tag + '·' : '') + text;
      return line.length <= maxChars ? line : line.slice(0, maxChars - 1) + '…';
    };

    let line = kindId ? await lineOf(kindId) : '';
    // ★#48（Y-4h）：kind 的 L5+ 深史是跨档同一份（书的面）——本档物化缺失时回落 __template__ 档再读
    //   （绑定在 B 档、kind 珠只在模板档/A 档 ⇒ 之前 origin 恒空）。
    if (!line && kindId && saveId !== '__template__') line = await lineOf(kindId, '__template__');
    // ★#62/#67（Y-4h）：kind 档读不到 L5+ 内容 ⇒ 留痕（恒打含 0·悬空与「无内容」区分不了则如实记）
    if (kindId && !line) {
      try { require('../utils/probeLogger').probe('应物-kind悬空', `物=${objectId} 类=${kindId} 结果=回落自身/模板（kind L5+ 无内容或档缺）`); } catch (_) { /* 静默 */ }
    }
    if (!line) line = await lineOf(objectId);
    if (!line) line = await lineOf(objectId);
    return line;
  } catch (err) {
    Logger.warn('[objectOriginLine] 应物来历行生成失败（跳过·不阻塞）:', objectId, err && err.message);
    return '';
  }
}

module.exports = { buildObjectOriginLine };
