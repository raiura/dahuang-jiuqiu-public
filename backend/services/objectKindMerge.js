/**
 * objectKindMerge.js — ★#65 kind/carrier **逐字段回落**（雷 2026-11-13 定音：「这个确实要做，也是地基的一部分」）
 *
 * 甲案背景：carrier 档有 `kind` 指针时，展示的「名/象（卦/五行/位势/卦辞/六爻）/之名（fameScope）」
 *   以 kind 档为权威。但 kind 档可能只有**薄值**（如只填了 formType）——
 *   改前的"整块 OR"（`congenital: kind.congenital || carrier.congenital`）会让 kind 的薄值
 *   **静默盖掉** carrier 的整组卦/五行/位势（P3 回执 `a23b9afa` §台账 #65）。
 *
 * 本文件是 kind 合并的**唯一判据**（判例㉑：判据不许两处各算一次）——
 *   消费方：`dialogueContextBuilder._resolveKindMergedObject`（链 A 应物志）与
 *   `innateConstitutionService`（#64·链 B 象物段/getConstitution/面板名象）。
 *
 * 语义单位级回落（不是"整块 OR"，也不是盲目"逐键 OR"）：
 *   ① name：kind.name 非空 ⇒ kind，否则 carrier；
 *   ② congenital：
 *      · hexagram：**整组一个单位**（name/symbol/upperTrigram/lowerTrigram 必须一致，不可拼盘）——
 *        kind.hexagram.name 非空 ⇒ 整组取 kind，否则整组取 carrier；
 *      · hexagramText：**整组一个单位**（original/translation 成对）——kind 任一非空 ⇒ 整组取 kind；
 *      · sixYao：kind 数组非空 ⇒ kind，否则 carrier；
 *      · element / potential / formType：kind 非空字符串 ⇒ kind，否则 carrier。
 *        ★存储现实（模型层默认物化）：`congenital.element` 默认 '金'、`potential` 默认 '初'、
 *        `formType` 默认 'tangible' ⇒ **任何已存库的对象这三键必有值**（无法区分"作者填的"与
 *        "默认注入的"）⇒ kind 胜出即是对存储事实的忠实；真正的"薄"只可能出现在
 *        hexagram/hexagramText/sixYao（无默认·缺席可判）与 fameScope/name——本文件的
 *        单位级规则正是为这几类"缺席"而设（#65 的本义：薄 kind 不再盖掉 carrier 的卦/名域）。
 *      · 其余 congenital 键（兜底）：kind 有意义值（非空串/非空数组/非空对象/真值标量）⇒ kind，否则 carrier；
 *   ③ fameScope 逐键：kind = kind.fameScope.kind || carrier 的；
 *      factionId = 生效 kind='faction' 时 kind.factionId || carrier 的；否则 **''（防残留）**；
 *      kind 侧完全无 fameScope 内容 ⇒ 原样保留 carrier 的 fameScope（不造空壳）；
 *   ④ kind 为空 / kind==自身 / kind 档不存在 ⇒ **原样返回 carrier 同一引用**（零行为变更·A3 判据）；
 *   ⑤ 只读 objects 模板，不碰实例/珠；查询失败降级 carrier（不阻塞主链·打 warn）。
 */
'use strict';

const Logger = require('../utils/logger');

function _nonEmptyStr(v) { return typeof v === 'string' && v.trim() !== ''; }

function _hasContent(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return true; // number/boolean 真值
}

/** congenital 语义单位级回落（新对象·不改入参） */
function mergeCongenital(carrierC, kindC) {
  if (!carrierC && !kindC) return carrierC;
  if (!kindC || typeof kindC !== 'object') return carrierC;
  if (!carrierC || typeof carrierC !== 'object') return kindC;
  const out = { ...carrierC };
  // hexagram：整组一个单位
  const kHex = kindC.hexagram;
  if (kHex && _nonEmptyStr(kHex.name)) out.hexagram = kHex;
  // hexagramText：整组一个单位
  const kHexText = kindC.hexagramText;
  if (kHexText && (_nonEmptyStr(kHexText.original) || _nonEmptyStr(kHexText.translation))) out.hexagramText = kHexText;
  // sixYao：数组非空才用 kind
  if (Array.isArray(kindC.sixYao) && kindC.sixYao.length > 0) out.sixYao = kindC.sixYao;
  // 标量三键
  for (const key of ['element', 'potential', 'formType']) {
    if (_nonEmptyStr(kindC[key])) out[key] = kindC[key];
  }
  // 兜底逐键（kind 有意义值才覆盖）
  for (const key of Object.keys(kindC)) {
    if (['hexagram', 'hexagramText', 'sixYao', 'element', 'potential', 'formType'].includes(key)) continue;
    if (_hasContent(kindC[key])) out[key] = kindC[key];
  }
  return out;
}

/** fameScope 逐键回落；kind 侧完全无内容 ⇒ 原样保留 carrier 的（不造空壳） */
function mergeFameScope(carrierF, kindF) {
  const c = carrierF && typeof carrierF === 'object' ? carrierF : null;
  const k = kindF && typeof kindF === 'object' ? kindF : null;
  const kHasContent = k && (_nonEmptyStr(k.kind) || _nonEmptyStr(k.factionId));
  if (!kHasContent) return carrierF;
  const kind = _nonEmptyStr(k.kind) ? k.kind : (c && c.kind) || undefined;
  const factionId = kind === 'faction'
    ? (_nonEmptyStr(k.factionId) ? k.factionId : ((c && _nonEmptyStr(c.factionId)) ? c.factionId : ''))
    : '';
  return { kind, factionId };
}

/**
 * 单件合并：carrier 有 kind ⇒ 展示面（name/congenital/fameScope）按语义单位回落到 kind 档；
 * carrier 的 objectId/实例/六态/事件仍按自身读（调用方不换 id）。
 * @param {Object} p
 * @param {string} p.gameId
 * @param {Object} p.obj carrier（lean 或 mongoose 文档均可）
 * @param {Object} [p.kindDoc] 预取的 kind 档（批量场景由 mergeKindIntoObjects 供入·省一次查询）
 * @returns {Promise<Object>} 合并视图（新对象·不修改原 obj；无 kind 时**返回同一引用**）
 */
async function mergeKindIntoObject({ gameId, obj, kindDoc } = {}) {
  if (!obj || !obj.kind) return obj;
  if (String(obj.kind) === String(obj.objectId)) return obj;
  try {
    let kind = kindDoc;
    if (!kind) {
      const ObjectModel = require('../models/object');
      const q = { objectId: String(obj.kind) };
      if (gameId) q.gameId = gameId;
      kind = await ObjectModel.findOne(q).select('objectId name congenital fameScope').lean();
    }
    if (!kind) {
      // ★#62/#67（Y-4h）：kind 指针悬空 ⇒ 静默回落必须留痕（恒打含 0）
      try { require('../utils/probeLogger').probe('应物-kind悬空', `物=${obj.objectId} 类=${obj.kind} 结果=悬空回落（kind 档不存在）`); } catch (_) { /* 静默 */ }
      return obj;
    }
    return {
      ...obj,
      kindMergedFrom: kind.objectId,
      name: _nonEmptyStr(kind.name) ? kind.name : obj.name,
      congenital: mergeCongenital(obj.congenital, kind.congenital),
      fameScope: mergeFameScope(obj.fameScope, kind.fameScope)
    };
  } catch (e) {
    Logger.warn('[objectKindMerge] kind 合并降级（按 carrier 读）:', obj.objectId, e.message);
    return obj;
  }
}

/**
 * 批量合并（#63 顺带：kind 档**一次查询**，不再每件一次）——
 *   kind ids 收集 → 单次 `ObjectModel.find({objectId:{$in:[...]}})` → 逐件 mergeKindIntoObject。
 * @param {Object[]} objs carrier 列表（lean）
 * @returns {Promise<Object[]>} 与入参等长的合并视图列表（顺序不变）
 */
async function mergeKindIntoObjects({ gameId, objs } = {}) {
  const list = Array.isArray(objs) ? objs : [];
  const kindIds = [...new Set(list
    .filter((o) => o && o.kind && String(o.kind) !== String(o.objectId))
    .map((o) => String(o.kind)))];
  if (!kindIds.length) return list;
  let kindMap = new Map();
  try {
    const ObjectModel = require('../models/object');
    const q = { objectId: { $in: kindIds } };
    if (gameId) q.gameId = gameId;
    const kinds = await ObjectModel.find(q).select('objectId name congenital fameScope').lean();
    kindMap = new Map((kinds || []).map((k) => [String(k.objectId), k]));
  } catch (e) {
    Logger.warn('[objectKindMerge] 批量读 kind 档降级（按 carrier 读）:', e.message);
    return list;
  }
  const out = [];
  for (const o of list) {
    const kindDoc = (o && o.kind) ? kindMap.get(String(o.kind)) : null;
    // mergeKindIntoObject 在 kindDoc=null 时仍会自行再查——这里避免它：kind 档不在库里时直接原样（悬空语义）
    if (o && o.kind && String(o.kind) !== String(o.objectId) && !kindDoc) {
      out.push(o);   // kind 悬空 ⇒ 原样（与单件版的"档不存在 ⇒ 原样"同语义，且不重复查询）
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    out.push(await mergeKindIntoObject({ gameId, obj: o, kindDoc: kindDoc || undefined }));
  }
  return out;
}

module.exports = {
  mergeCongenital,
  mergeFameScope,
  mergeKindIntoObject,
  mergeKindIntoObjects
};
