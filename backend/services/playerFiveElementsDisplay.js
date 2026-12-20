'use strict';

/**
 * I5：玩家自定义角色（UserCharacter / 档内 data.userCharacter 副本）读时五行展示补齐。
 * 只读展示，不落库、不判定：缺 congenital.fiveElements 时按本命卦用与 NPC 同一个纯出口推导。
 * 已有值原样保留（不回写、不覆盖）；无卦/不可解保持空态。
 */

const xiangshuField = require('./xiangshuField');

function _plain(value) {
  if (!value) return value;
  if (typeof value.toJSON === 'function') {
    try { return value.toJSON(); } catch (_) { /* fallthrough */ }
  }
  if (typeof value.toObject === 'function') return value.toObject();
  return value;
}

function enrichUserCharacterFiveElements(userCharacter) {
  if (!userCharacter) return userCharacter;
  const out = _plain(userCharacter);
  if (!out || typeof out !== 'object' || !out.congenital) return out;
  if (out.congenital.fiveElements) return out; // 已有值（含合法/旧值）原样，读侧不覆写
  const hexName = out.congenital.hexagram?.name || '';
  if (!hexName) return out;
  const derived = xiangshuField.fiveElementsOfHexagram(hexName);
  if (!derived) return out;
  return { ...out, congenital: { ...out.congenital, fiveElements: derived } };
}

/** GET /api/user/saves/:id 的存档副本（data.userCharacter）── 只改返回对象，不写库。 */
function enrichSaveUserCharacterFiveElements(save) {
  if (!save) return save;
  const out = _plain(save);
  if (!out || typeof out !== 'object' || !out.data?.userCharacter) return out;
  const enriched = enrichUserCharacterFiveElements(out.data.userCharacter);
  if (enriched === out.data.userCharacter) return out;
  return { ...out, data: { ...out.data, userCharacter: enriched } };
}

module.exports = { enrichUserCharacterFiveElements, enrichSaveUserCharacterFiveElements };
