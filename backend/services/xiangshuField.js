'use strict';

/**
 * xiangshuField —— 象数气运公共读模型（L1 · 薄纯 facts 读面）
 *
 * I1（TD-20261218-XIANGSHU-I1）：
 *   - 只 import 低层纯算法/常量；不读 DB、不 import models/prompt/writer。
 *   - 只返回 facts：identity / relation / timing（hourElement、hourRelation） /
 *     provenance / missing；**不返回 stance、tendency、templateKey、prob、weight**。
 *   - `palaceElement` 是卦宫五行（canonical）；`wuxing.baseElement` 是 legacy
 *     （旧义=上卦/空），本模块绝不把它当作 palace 的 fallback。
 *
 * 输入是已适配的 yaoProfile 快照（或等形对象）与 at（皇极历时辰），不是 Mongoose 文档。
 */

const nayiaEngine = require('./nayiaEngine');
const celestialEngine = require('./celestialEngine');
const { WUXING_RELATION_MAP } = require('../constants/trigram-core');
const { normalizeFiveElements, fiveElementsFromTrigramElements } = require('../utils/fiveElements');

const XIANG_SHU_FIELD_VERSION = 1;
const _palaceElementCache = new Map();

function _hexagramName(profile) {
  const h = profile && profile.hexagram;
  if (typeof h === 'string') return h;
  if (h && typeof h.name === 'string') return h.name;
  return '';
}

/**
 * 从卦名/卦名对象/profile 取 canonical 卦宫五行（纯函数）。
 * 找不到卦或解析失败 → ''（调用方读 missing，不得回落 legacy baseElement）。
 */
function palaceElementOf(input) {
  const hexName = typeof input === 'string' ? input : _hexagramName(input);
  if (!hexName) return '';
  if (_palaceElementCache.has(hexName)) return _palaceElementCache.get(hexName);
  try {
    const value = nayiaEngine.deriveHexagram(hexName)?.palaceElement || '';
    if (value) _palaceElementCache.set(hexName, value);
    return value;
  } catch (_) {
    return '';
  }
}

function _calendarPart(at) {
  if (!at || typeof at !== 'object') return null;
  if (![at.year, at.month, at.day].every(v => typeof v === 'number' && Number.isFinite(v))) return null;
  const { year, month, day } = at;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function _asOfCopy(at) {
  if (!at) return null;
  if (Array.isArray(at)) return [...at];
  return typeof at === 'object' ? { ...at } : at;
}

/**
 * I1c：本命静态五行分布（只展示，不判定）。皇极命盘：上卦×0.55 + 下卦×0.45；同五行=1。
 * 入口是「本命/先天卦名」，不是当前滑动卦，也不是 palaceElement/seasonStrength。
 */
function fiveElementsOfHexagram(hexName) {
  if (!hexName) return null;
  try {
    const info = nayiaEngine.deriveHexagram(hexName);
    if (!info) return null;
    return fiveElementsFromTrigramElements(info.trigrams?.upper?.element, info.trigrams?.lower?.element);
  } catch (_) {
    return null;
  }
}

/**
 * I2：时令五行强度事实（定性 level + 原因 factors；**不返回 strengthScore**）。
 * 只接受显式 at，不读系统钟；hour 缺失/非法时按现有 deriveWuxingStrength 的二源退化（月令+日辰），
 * 不把它交给原有的 invalid-date 分支（那会假称只有月令）。
 */
function seasonStrengthOf(at, targetElement) {
  if (!targetElement || !Object.prototype.hasOwnProperty.call(WUXING_RELATION_MAP, targetElement)) return null;
  const dateInput = _calendarPart(at);
  if (!dateInput) return null;
  if (Number.isInteger(at.hour) && at.hour >= 0 && at.hour <= 11) dateInput.hour = at.hour;
  try {
    const r = celestialEngine.deriveWuxingStrength(dateInput, targetElement);
    if (!r || !r.strengthLevel) return null;
    return { target: targetElement, level: r.strengthLevel, factors: r.factors || [] };
  } catch (_) {
    return null;
  }
}

function _identityFromInfo(info, profile, source) {
  if (!info) return null;
  const lines = (info.lines || []).map((l, i) => ({
    lineIndex: i,
    element: l.element || '',
    relation: l.relation || '',
    isHost: l.isHost === true || (Number.isInteger(info.hostLine) && i === info.hostLine),
    isGuest: l.isGuest === true || (Number.isInteger(info.guestLine) && i === info.guestLine)
  }));
  return {
    kind: profile && profile.contextHint ? profile.contextHint : null,
    id: profile && (profile.characterId || profile._id) ? String(profile.characterId || profile._id) : null,
    source: source || null,
    hexagram: {
      name: info.hexagram || '',
      upperTrigram: info.trigrams?.upper?.name || '',
      lowerTrigram: info.trigrams?.lower?.name || ''
    },
    palace: info.palace || '',
    palaceElement: info.palaceElement || '',
    lines,
    hostLine: Number.isInteger(info.hostLine) ? info.hostLine : -1,
    guestLine: Number.isInteger(info.guestLine) ? info.guestLine : -1
  };
}

function _resolve(profile, missingPrefix, missing) {
  if (!profile) {
    missing.push(`${missingPrefix}.profile`);
    return null;
  }
  // I2b-OLDBUG-F3：fromCharacter 旧缺省 '坎' 是兼容占位；带 marker 的 profile 不得当真实坎为水。
  if (profile.hexagramFallback === true) {
    missing.push(`${missingPrefix}.hexagram`);
    return null;
  }
  const name = _hexagramName(profile);
  if (!name) {
    missing.push(`${missingPrefix}.hexagram`);
    return null;
  }
  let info = null;
  try {
    info = nayiaEngine.deriveHexagram(name);
  } catch (_) {
    info = null;
  }
  if (!info) {
    missing.push(`${missingPrefix}.hexagram.unresolvable`);
    return null;
  }
  if (!info.palace) missing.push(`${missingPrefix}.palace`);
  if (!info.palaceElement) missing.push(`${missingPrefix}.palaceElement`);
  return info;
}

/**
 * L1 读模型。
 *
 * @param {Object} input
 * @param {Object} [input.profile] 已适配的 yaoProfile（当前或冻结快照）
 * @param {Object} [input.otherProfile] 对面主体的 yaoProfile
 * @param {Object} [input.at] 皇极历时间（只用 hour=0..11；不读系统钟）
 * @param {string} [input.hourElement] 若调用方已从 deriveHourHexagram 得来时辰五行，可直接给（不重读钟）
 * @param {string} [input.source] self 的来源（由 adapter 带，如 character:congenital）
 * @param {string|Object|null} [input.subjectRef] D1 最小只读核：主体引用，缺省不代造
 * @param {string|null} [input.basis] D1 事实依据（natal/acquired/houtian/moment/aggregate/derived-afterward 等）
 * @param {string|null} [input.timeBasis] D1 时轴依据（event/source-window/production-current/derived-afterward 等）
 * @param {string} [input.otherSource] other 的来源
 * @param {Object} [input.identityDisplay] 可选静态展示事实：{fiveElements:{metal,wood,water,fire,earth}}（caller 从本命 congenital 取，不参与判定）
 * @returns {Object} facts；没有任何 policy 字段
 */
function read({ profile, otherProfile = null, at = null, hourElement = null, source = null, otherSource = null, identityDisplay = null, subjectRef = null, basis = null, timeBasis = null } = {}) {
  const missing = [];
  const selfInfo = _resolve(profile, 'self', missing);
  const otherInfo = otherProfile ? _resolve(otherProfile, 'other', missing) : null;
  const self = selfInfo ? _identityFromInfo(selfInfo, profile, source) : null;
  const other = otherInfo ? _identityFromInfo(otherInfo, otherProfile, otherSource) : null;

  let relation = null;
  if (selfInfo && otherInfo) {
    try {
      const rel = nayiaEngine.getRelationBetweenHexagrams(selfInfo.hexagram, otherInfo.hexagram);
      if (rel) {
        relation = {
          name: rel.playerAsSelf || '',
          reverse: rel.npcAsOther || '',
          basis: rel.summary || ''
        };
      } else {
        missing.push('relation');
      }
    } catch (_) {
      missing.push('relation');
    }
  }

  const timing = {};
  let hourSource = null;
  const applyHour = (element, source) => {
    if (!element || !Object.prototype.hasOwnProperty.call(WUXING_RELATION_MAP, element)) return false;
    timing.hourElement = element;
    timing.hourRelation = selfInfo?.palaceElement
      ? (WUXING_RELATION_MAP[element]?.[selfInfo.palaceElement] || null)
      : null;
    hourSource = source;
    return true;
  };
  let atHourElement = null;
  if (at) {
    if (Number.isInteger(at.hour) && at.hour >= 0 && at.hour <= 11) {
      try {
        const hourInfo = celestialEngine.deriveHourHexagram(at.hour);
        if (hourInfo?.element) atHourElement = hourInfo.element;
        else {
          missing.push('timing.hourElement');
        }
      } catch (_) {
        missing.push('timing.hourElement');
      }
    } else {
      missing.push('timing.hour');
    }
  }
  if (atHourElement) {
    // at 含历日+合法 hour 时以 at 为准（seasonStrength 也按 at.hour 算）。
    // 同时给了 caller hourElement 且不一致：不静默取一个，显式 missing 记冲突，仍取 at。
    applyHour(atHourElement, 'deriveHourHexagram(at.hour)');
    if (hourElement !== null && hourElement !== undefined && hourElement !== atHourElement) {
      missing.push('timing.hourElement.conflict');
    }
  } else if (hourElement !== null && hourElement !== undefined) {
    if (!applyHour(hourElement, 'caller-supplied')) missing.push('timing.hourElement');
  }

  if (at) {
    const seasonStrength = seasonStrengthOf(at, selfInfo?.palaceElement);
    if (seasonStrength) timing.seasonStrength = seasonStrength;
    else missing.push('timing.seasonStrength');
  }

  const displayFive = identityDisplay && typeof identityDisplay === 'object'
    ? normalizeFiveElements(identityDisplay.fiveElements) : null;
  if (identityDisplay && !displayFive) missing.push('identityDisplay.fiveElements');

  const result = {
    schemaVersion: XIANG_SHU_FIELD_VERSION,
    // I2b-OLDBUG-S2：asOf 是本次 facts 的输入时刻快照，不是调用者对象别名（防后续 mutate 污染）。
    asOf: _asOfCopy(at),
    self,
    other,
    relation,
    timing,
    ...(displayFive ? { identityDisplay: { fiveElements: displayFive } } : {}),
    provenance: {
      source: source || null,
      otherSource: otherSource || null,
      selfHexagram: selfInfo ? 'nayiaEngine.deriveHexagram' : null,
      palaceElement: 'nayiaEngine.PALACE_WUXING',
      asOf: at ? 'caller-supplied' : null,
      hourElement: hourSource,
      seasonStrength: timing.seasonStrength ? 'celestialEngine.deriveWuxingStrength(at, self.palaceElement)' : null,
      identityDisplay: displayFive ? 'caller-supplied' : null
    },
    missing
  };

  // D1 最小只读核：以独立 labels 附加，不改既有 facts/provenance/asOf 形状。
  // 仅在调用方显式提供任一新参数时出现，避免旧调用方结果发生任何漂移。
  if (subjectRef !== null || basis !== null || timeBasis !== null) {
    const labelMissing = [];
    if (subjectRef === null || subjectRef === undefined || subjectRef === '') labelMissing.push('labels.subjectRef');
    if (basis === null || basis === undefined || basis === '') labelMissing.push('labels.basis');
    if (timeBasis === null || timeBasis === undefined || timeBasis === '') labelMissing.push('labels.timeBasis');
    result.labels = {
      subjectRef: subjectRef || null,
      basis: basis || null,
      asOf: {
        at: _asOfCopy(at),
        timeBasis: timeBasis || null
      }
    };
    if (labelMissing.length) result.missing = [...result.missing, ...labelMissing];
  }
  return result;
}

module.exports = {
  read,
  palaceElementOf,
  seasonStrengthOf,
  fiveElementsOfHexagram,
  normalizeFiveElements,
  XIANG_SHU_FIELD_VERSION
};
