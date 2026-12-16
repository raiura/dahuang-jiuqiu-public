/**
 * 体质格读侧渲染（TD-20261111-CHARACTERCARD-D7b · Y-6 体质格 · 2026-11-11）
 *
 * 职责：把档级 `characterStates[cid].innateObjectIds` 解析成**可注入 prompt / 面板**的短文本。
 *   · 只读（不写库、不回填）；数据缺失/异常降级为空（不阻塞对话/感知主链）；
 *   · 对象来源 = `objects.objectId`（同 gameId），渲染 name / formType / 本命卦 / 卦辞译；
 *   · 输出**单行**：`【体质】荒古圣体（intangible·乾为天）：至阳至刚，无炁而行；天灾之相，以力破空。`
 *   · 同一角色多件体质以「；」连接；上限 32（与写口归一上限同源）。
 */

const UserSave = require('../models/userSave');
const ObjectModel = require('../models/object');
const Logger = require('../utils/logger');
// ★TD-20261113-YINGWU-OBJECT-ORIGIN-CHAINB（雷 2026-11-13）：链 B 也要「来历一行」——
//   复用链 A 的**唯一实现** `services/objectOriginLine.buildObjectOriginLine`（判例㉑ 单口径）。
const { buildObjectOriginLine } = require('./objectOriginLine');
// ★#65/#64（雷 2026-11-13）：体质格名/象与象物段走 kind 逐字段回落（唯一判据 services/objectKindMerge·
//   批量 mergeKindIntoObjects 顺带把「每件一次 kind 查询」收成「一批一次」）。
const { mergeKindIntoObjects } = require('./objectKindMerge');

function _stateOf(characterStates, characterId) {
  if (!characterStates) return null;
  const key = String(characterId);
  if (typeof characterStates.get === 'function') return characterStates.get(key) || null;
  return characterStates[key] || null;
}

/** 纯渲染：items → 单行体质文本（空 ⇒ ''） */
function renderConstitutionText(items) {
  if (!Array.isArray(items) || !items.length) return '';
  const segs = items.map((o) => {
    const name = o?.name || o?.objectId || '无名体质';
    const formType = o?.formType || '';
    const hex = o?.hexagramName ? `·${o.hexagramName}` : '';
    const head = formType ? `（${formType}${hex}）` : (hex ? `（${hex.slice(1)}）` : '');
    const summary = (o?.summary || '').trim();
    return `${name}${head}${summary ? '：' + summary : ''}`;
  }).filter(Boolean);
  return segs.length ? `【体质】${segs.join('；')}` : '';
}

/**
 * 批量解析：一次 save 读（可选传入） + 一次 objects 查询。
 * @param {Object} opts
 * @param {string} [opts.saveId] 未传 characterStates 时用
 * @param {string} [opts.gameId]
 * @param {Object|Map} [opts.characterStates] 已读档的 characterStates（Map 或 plain）
 * @param {string[]} opts.characterIds
 * @returns {Promise<Map<string,string>>} charId → 体质行
 */
async function loadConstitutionTextMap({ saveId, gameId, characterStates, characterIds } = {}) {
  const ids = Array.isArray(characterIds) ? characterIds.map(String).filter(Boolean) : [];
  if (!ids.length) return new Map();

  let states = characterStates;
  let gid = gameId;
  if (!states && saveId) {
    const save = await UserSave.findById(saveId).lean();
    states = save?.data?.characterStates;
    if (!gid) gid = save?.gameId;
  }
  if (!states) return new Map();

  const perChar = new Map();
  const allObjectIds = new Set();
  for (const cid of ids) {
    const st = _stateOf(states, cid);
    const list = Array.isArray(st?.innateObjectIds) ? st.innateObjectIds : [];
    if (!list.length) continue;
    perChar.set(cid, list);
    list.forEach((oid) => allObjectIds.add(oid));
  }
  if (!allObjectIds.size) return new Map();

  const query = { objectId: { $in: [...allObjectIds] } };
  if (gid) query.gameId = gid;
  const objectsRaw = await ObjectModel.find(query).select('objectId name congenital kind fameScope').lean();
  // ★#65/#64：名/象（卦/五行/位势/卦辞）按 kind 逐字段回落（薄 kind 不盖 carrier）·一批一次查询
  const objects = await mergeKindIntoObjects({ gameId: gid, objs: objectsRaw });
  const objMap = new Map(objects.map((o) => [o.objectId, o]));

  const out = new Map();
  for (const [cid, list] of perChar) {
    const items = list.map((oid) => {
      const o = objMap.get(oid);
      if (!o) return null;
      return {
        objectId: o.objectId,
        name: o.name,
        formType: o.congenital?.formType || '',
        hexagramName: o.congenital?.hexagram?.name || '',
        summary: o.congenital?.hexagramText?.translation || ''
      };
    }).filter(Boolean);
    const text = renderConstitutionText(items);
    if (text) out.set(cid, text);
  }
  return out;
}

/**
 * 单角色读（面板/API 用）：返回 objectIds + 文本；异常降级空。
 */
async function getConstitution(saveId, characterId) {
  try {
    const save = await UserSave.findById(saveId).lean();
    if (!save) return { objectIds: [], text: '' };
    const st = _stateOf(save.data?.characterStates, characterId);
    const objectIds = Array.isArray(st?.innateObjectIds) ? st.innateObjectIds.slice() : [];
    const map = await loadConstitutionTextMap({
      saveId, gameId: save.gameId,
      characterStates: save.data?.characterStates,
      characterIds: [String(characterId)]
    });
    const text = map.get(String(characterId)) || '';
    let items = [];
    try {
      if (objectIds.length) {
        const objsRaw = await ObjectModel.find({ objectId: { $in: objectIds }, ...(save.gameId ? { gameId: save.gameId } : {}) })
          .select('objectId name congenital kind fameScope').lean();
        // ★#65/#64：面板名象同样走 kind 逐字段回落（薄 kind 不盖 carrier）·一批一次
        const objs = await mergeKindIntoObjects({ gameId: save.gameId, objs: objsRaw });
        items = objs.map((o) => ({
          objectId: o.objectId,
          name: o.name,
          formType: o.congenital?.formType || '',
          hexagramName: o.congenital?.hexagram?.name || ''
        }));
      }
    } catch (e) { Logger.warn('[InnateConstitution] items 解析失败（降级空）:', e.message); }
    return { objectIds, text, items };
  } catch (err) {
    Logger.warn('[InnateConstitution] 读侧解析失败（降级空）:', err.message);
    return { objectIds: [], text: '' };
  }
}

/**
 * 1C：近取诸身读侧合并（模板 nearBody + 档级 innateObjectIds），不迁移数据。
 * ★甲案（雷 2026-11-12 定音）：**卡侧清单为唯一权威**——本函数只读 objects 模板 + characterStates，
 *   不读/不校验 save 内嵌 objectInstances（实例只承载六态/位置/ownership，不表达“近身应物”）。
 * @returns {Promise<{templateText:string, bindings:Array}>}
 */

/**
 * ★认出闸 B 案共享：近/远两行文本渲染（判例㉑ 单口径）——
 *   dialogueService 在场挂载与群像过滤后重渲**必须同一份**，否则过滤后文本与绑定不一致。
 */
function renderNearFarText(bindings) {
  const list = Array.isArray(bindings) ? bindings : [];
  const fmt = (b) => `${b.name}（${b.formType || ''}${b.hexagramName ? '·' + b.hexagramName : ''}）`;
  const nearB = list.filter((b) => (b.anchorSlot || 'nearBody') === 'nearBody');
  const farB = list.filter((b) => b.anchorSlot === 'farObject');
  return [
    nearB.length ? '【近取诸身】' + nearB.map(fmt).join('；') : '',
    farB.length ? '【远取诸物】' + farB.map(fmt).join('；') : ''
  ].filter(Boolean).join('');
}

async function resolveNearBody({ character, saveId, characterId } = {}) {
  const templateText = (character?.congenital?.objectAnchors?.nearBody || '').trim();
  let bindings = [];
  try {
    const save = await UserSave.findById(saveId).lean();
    const st = save && _stateOf(save.data?.characterStates, characterId);
    const ids = Array.isArray(st?.innateObjectIds) ? st.innateObjectIds : [];
    if (ids.length) {
      const q = { objectId: { $in: ids } };
      if (save?.gameId) q.gameId = save.gameId;
      const objectsRaw = await ObjectModel.find(q).select('objectId name congenital kind fameScope').lean();
      // ★#65/#64：象物段名/象/卦/卦辞按 kind 逐字段回落（薄 kind 不盖 carrier）·一批一次
      const objects = await mergeKindIntoObjects({ gameId: save?.gameId, objs: objectsRaw });
      // ★链B 来历行（雷 2026-11-13 定音）：每件已系应物附 origin（≤40 字·全骨架⇒''）；
      //   anchorSlot 按象物锚点分类：无形(intangible)⇒近取诸身；有形(tangible/其他)⇒远取诸物。
      for (const o of objects) {
        const origin = await buildObjectOriginLine({ gameId: save?.gameId, saveId, objectId: o.objectId, withPrefix: false });
        bindings.push({
          objectId: o.objectId,
          name: o.name,
          formType: o.congenital?.formType || '',
          hexagramName: o.congenital?.hexagram?.name || '',
          summary: o.congenital?.hexagramText?.translation || '',
          origin,
          // ★认出闸 B 案（雷 2026-11-13）：群像过滤判据需要 kind 标记（#65 合并输出已带）
          fameScope: o.fameScope || undefined,
          anchorSlot: (o.congenital?.formType === 'intangible') ? 'nearBody' : 'farObject'
        });
      }
    }
  } catch (e) { Logger.warn('[InnateConstitution] resolveNearBody 降级:', e.message); }
  return { templateText, bindings };
}

module.exports = {
  renderConstitutionText,
  renderNearFarText,
  loadConstitutionTextMap,
  getConstitution,
  resolveNearBody
};
