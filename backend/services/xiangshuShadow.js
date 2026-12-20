'use strict';

/**
 * xiangshuShadow —— I4b-1 NPC×NPC winner-only 只读影子投影（非 aggregator）。
 *
 * 只调用 XiangshuField.read 取两个真实卦的 relation/双向六亲/palaceElement/season facts；
 * 无 DB、无写入、无 policy：relationship 概率/倾向/stance/templateKey 一律不产出。
 * 结果只给 caller 格式化到 probe 日志，不进 bead/prompt/decision/metadata。
 */

const xiangshuField = require('./xiangshuField');

function _hexName(x) {
  if (typeof x === 'string') return x;
  return x && typeof x.name === 'string' ? x.name : '';
}

/**
 * @param {Object} input
 * @param {string|Object} input.aHex 发起方卦名/卦名对象
 * @param {string|Object} input.bHex 对方卦名/卦名对象
 * @param {Object|null} [input.at] 显式时刻（effectiveGameTime）；缺省不产 season
 * @returns {Object|null}  {aHex,bHex,aPalace,bPalace,relation,relationReverse,season,hourElement,hourRelation,missing}
 */
function readNpcPairShadow({ aHex, bHex, at = null } = {}) {
  const aName = _hexName(aHex);
  const bName = _hexName(bHex);
  if (!aName || !bName) return null;
  try {
    const field = xiangshuField.read({
      profile: { hexagram: aName, contextHint: 'character' },
      otherProfile: { hexagram: bName, contextHint: 'character' },
      at: at || null,
      source: 'rule-spatialAffinity:npcPair',
      otherSource: 'rule-spatialAffinity:npcPair'
    });
    if (!field || !field.self || !field.other || !field.relation?.name) return null;
    return {
      aHex: field.self.hexagram.name || aName,
      bHex: field.other.hexagram.name || bName,
      aPalace: field.self.palaceElement || '',
      bPalace: field.other.palaceElement || '',
      relation: field.relation.name || '',
      relationReverse: field.relation.reverse || '',
      season: field.timing?.seasonStrength?.level || null,
      hourElement: field.timing?.hourElement || null,
      hourRelation: field.timing?.hourRelation || null,
      missing: Array.isArray(field.missing) ? [...field.missing] : []
    };
  } catch (_) {
    return null;
  }
}

/** 一行紧凑 probe 文本（只 facts·无分数/概率/stance/tendency/模板）。 */
function formatNpcPairShadow(shadow) {
  if (!shadow) return '';
  const parts = [
    `A=${shadow.aHex}/${shadow.aPalace}`,
    `B=${shadow.bHex}/${shadow.bPalace}`,
    `缘=${shadow.relation}/${shadow.relationReverse}`
  ];
  if (shadow.hourElement) parts.push(`时辰=${shadow.hourElement}/${shadow.hourRelation || '-'}`);
  if (shadow.season) parts.push(`时令=${shadow.season}`);
  if (shadow.missing?.length) parts.push(`缺=${shadow.missing.join(',')}`);
  return parts.join(' ');
}

function _singleShadow({ hexagram, at, source, kind, basis }) {
  const hexName = _hexName(hexagram);
  if (!hexName) return null;
  try {
    const field = xiangshuField.read({
      profile: { hexagram: hexName, contextHint: kind },
      at: at || null,
      source
    });
    if (!field || !field.self) return null;
    return {
      kind,
      basis,
      hexagram: field.self.hexagram.name || hexName,
      palaceElement: field.self.palaceElement || '',
      season: field.timing?.seasonStrength?.level || null,
      hourElement: field.timing?.hourElement || null,
      hourRelation: field.timing?.hourRelation || null,
      source: field.provenance?.source || source || null,
      // 注意：这是 read 的输入时刻快照（at），不是势力本命卦的历史快照时间。
      asOf: field.asOf || null,
      missing: Array.isArray(field.missing) ? [...field.missing] : []
    };
  } catch (_) {
    return null;
  }
}

/** I4b-2 Faction：势力 hexagram = 首领本命（不是当刻卦、不是加权）；空/不可解 -> null。 */
function readFactionShadow({ hexagram, at = null } = {}) {
  return _singleShadow({
    hexagram, at, kind: 'faction', basis: 'leaderNatal',
    source: 'faction.hexagram(leader natal)'
  });
}

/** I4b-2 World：只取此刻 celestial.composite 卦；空/不可解 -> null（不回落 layers.day）。 */
function readWorldMomentShadow({ hexagram, at = null } = {}) {
  return _singleShadow({
    hexagram, at, kind: 'world', basis: 'celestialCompositeMoment',
    source: 'worldMoment:celestial.composite@gameTime'
  });
}

/** 单主体影子一行 probe（只 facts·无 policy）。 */
function formatSubjectShadow(shadow) {
  if (!shadow) return '';
  const parts = [`面=${shadow.kind}/${shadow.basis}`, `卦=${shadow.hexagram}/${shadow.palaceElement}`];
  if (shadow.hourElement) parts.push(`时辰=${shadow.hourElement}/${shadow.hourRelation || '-'}`);
  if (shadow.season) parts.push(`时令=${shadow.season}`);
  if (shadow.missing?.length) parts.push(`缺=${shadow.missing.join(',')}`);
  return parts.join(' ');
}

module.exports = {
  readNpcPairShadow,
  formatNpcPairShadow,
  readFactionShadow,
  readWorldMomentShadow,
  formatSubjectShadow
};
