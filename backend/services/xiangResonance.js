/**
 * xiangResonance.js — 象数关联检索引擎 v2.0
 *
 * 职责：基于卦象相似度计算历史珠子与查询珠子的共振分数
 * 原则：纯查表+位运算，零 AI 参与，返回 lean 对象
 *
 * @module services/xiangResonance
 * @pure
 */

'use strict';

const models = require('../models');
const Logger = require('../utils/logger');
const { getHexagramLineBits, CONSTANTS: CE_CONSTS } = require('./celestialEngine');
const xiangshuField = require('./xiangshuField');

// ═══════════════════════════════════════════
// 常量与预计算表
// ═══════════════════════════════════════════

/** 五行相生链 */
const WUXING_GENERATES = { '金': '水', '水': '木', '木': '火', '火': '土', '土': '金' };
const VALID_WUXING = new Set(['金', '木', '水', '火', '土']);

/** 合法层键白名单 */
const VALID_LAYER_KEYS = ['sameHexagram', 'generating', 'yaoPosition', 'complementary', 'houtianDrift', 'phaseEcho'];

/**
 * 默认层权重
 * P2 千目凝珠复评（2026-07-28，TD-P8B 雷定音）：独立 Agent 架构下权重语义已从
 * 「竞争排名」变为「感知通道注意力分配」——每个角色 Agent 独立运行共振，
 * 同卦 0.40 只影响单角色感知质量，不压制其他角色；错卦由位运算直接检测，
 * 不依赖权重。当前值合理，不需调整。
 * 历史：DEBT-10 过渡态（0.25→0.40）闭环——同卦加权 1.0×0.40=0.40 ≥ minScore 0.3。
 */
const DEFAULT_LAYER_WEIGHTS = {
  sameHexagram: 0.40,   // DEBT-10 复评闭环：感知通道分配，非竞争排序
  generating: 0.20,
  yaoPosition: 0.20,
  complementary: 0.20,
  // TD-YAOCHAIN-P3 第4链（2026-08-21）：形相漂移共振——最小接入，低权重（无 houtian 时该层 0 分，不挤压既有链）
  houtianDrift: 0.10,
  // TD-QIANLONG P-4b：相位呼应启用（归一化会把既有层权重等比缩放·应知悉）。
  // 只作用自己角色·角色内聚不跨角色。
  phaseEcho: 0.15   // TD-QIANLONG P-4b：相位呼应启用（归一化会把既有层权重等比缩放·应知悉）
};

/** 扫描上限（2026-12-29 雷定音召回底座修复：候选限 layer 1~4 排除世/运/会框架壳后，3516 L1~L4 约 3968 颗 ⇒ 5000 全池覆盖不再截冷层） */
const SCAN_LIMIT = 5000;

/** 八卦名表（仅用于把 `lookupHexagram` 短名映射到与珠上 `yaoProfile.hexagram` 一致的 `alias` 全名） */
const _TRIGRAM_NAMES = ['乾', '兑', '离', '震', '巽', '坎', '艮', '坤'];
let _hexAliasMap = null;
function getHexAliasMap() {
  if (_hexAliasMap) return _hexAliasMap;
  _hexAliasMap = new Map();
  try {
    const ce = require('./celestialEngine');
    for (const u of _TRIGRAM_NAMES) {
      for (const l of _TRIGRAM_NAMES) {
        const r = ce.lookupHexagram(u, l);
        if (r && r.alias) {
          if (r.name) _hexAliasMap.set(r.name, r.alias);
          _hexAliasMap.set(r.alias, r.alias);
        }
      }
    }
  } catch (_) { /* 映射表不可用时按原串返回 */ }
  return _hexAliasMap;
}

/** 短卦名（如「井」）→ 珠上常用全名（如「水风井」）；已是全名原样返回 */
function toAliasHexName(hex) {
  if (!hex || typeof hex !== 'string') return '';
  return getHexAliasMap().get(hex) || hex;
}

/**
 * 派生某游戏时刻的天象卦全名（只读纯函数 · 权威 `celestialEngine` · 供传音/空壳卦候选只读派生卦位）
 * 传音无 `yaoProfile` 时按发信时刻天象卦打分（雷 2026-12-29 定音 B 组「事件打上了卦象」只读派生、不回写库）。
 */
function deriveHexAtSpacetime(sp, cache = null) {
  if (!sp || !Number.isFinite(Number(sp.year)) || !Number.isFinite(Number(sp.hour))) return '';
  const key = `${sp.year}-${sp.month}-${sp.day}-${sp.hour}`;
  if (cache && cache.has(key)) return cache.get(key);
  let full = '';
  try {
    const ce = require('./celestialEngine');
    const hour = Math.max(0, Math.min(11, Math.trunc(Number(sp.hour))));
    const cel = ce.deriveCurrentCelestial({ ...sp, hourIndex: hour, lunarDay: sp.day || 1 }, [], []);
    const hHex = ce.deriveHourHexagram(hour).hex;
    // composite.trigram 为主成内卦；与 deriveHourHexagram 外卦经权威 lookupHexagram 合成，转 alias 全名
    const r = ce.lookupHexagram(cel.composite.trigram, hHex) || ce.lookupHexagram(hHex, cel.composite.trigram);
    full = r?.alias || toAliasHexName(cel.composite.hexagram) || '';
  } catch (_) { full = ''; }
  if (cache) cache.set(key, full);
  return full;
}

/**
 * 构造「当前此刻此地场域/天象卦」查询珠（主共振查询源，替代单纯「她最近凝练珠」） */
function buildMomentHexQueryBead(gameTime) {
  const hex = deriveHexAtSpacetime(gameTime);
  if (!hex) return null;
  return { spacetime: gameTime, yaoProfile: { hexagram: hex } };
}

/** TD-20261229-FIELD-RESONANCE（实验）：统一场域卦名解析，兼容字符串 / {name} / {spatial:{name}} / {composite:{name}} */
function resolveFieldHexName(raw) {
  if (!raw) return '';
  if (typeof raw === 'string') return raw.trim();
  if (typeof raw !== 'object') return '';
  if (typeof raw.fieldHexName === 'string' && raw.fieldHexName.trim()) return raw.fieldHexName.trim();
  const sp = raw.spatial && typeof raw.spatial.name === 'string' ? raw.spatial.name.trim() : '';
  if (sp) return sp;
  const nm = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (nm) return nm;
  const cp = raw.composite && typeof raw.composite.name === 'string' ? raw.composite.name.trim() : '';
  return cp || '';
}

/** 场域卦的卦宫五行（供场域层五行相生判断用，区别于查询角色自身卦宫） */
function fieldPalaceElement(fieldHexName) {
  if (!fieldHexName) return '';
  try {
    return xiangshuField.palaceElementOf(fieldHexName) || '';
  } catch (_) { return ''; }
}

/**
 * TD-20261229-FIELD-RESONANCE 场域层评分（纯函数，仅显式 options.layers 含 'fieldResonance' 时启用）
 * 同场域卦 1.0；场域卦宫五行直接相生 0.65 / 隔代相生 0.4；互错卦 0.2；其余低呼应 0.05；任一空则 0。
 */
function scoreFieldResonance(query, history) {
  const qF = query && query.fieldHexName ? query.fieldHexName : '';
  const hF = history && history.fieldHexName ? history.fieldHexName : '';
  if (!qF || !hF) return { score: 0, reason: 'NO_FIELD_HEX' };
  if (qF === hF) return { score: 1.0, reason: 'SAME_FIELD_HEX' };
  const qArr = getHexagramLineBits(qF);
  const hArr = getHexagramLineBits(hF);
  if (Array.isArray(qArr) && Array.isArray(hArr) && qArr.length === 6 && hArr.length === 6) {
    if (qArr.every((b, i) => (b ^ hArr[i]) === 1)) return { score: 0.2, reason: 'FIELD_COMPLEMENTARY' };
  }
  const qEl = fieldPalaceElement(qF);
  const hEl = fieldPalaceElement(hF);
  if (VALID_WUXING.has(qEl) && VALID_WUXING.has(hEl)) {
    const pl = getGenerationPath(qEl, hEl);
    if (pl === 1) return { score: 0.65, reason: 'FIELD_DIRECT_GENERATING' };
    if (pl === 2) return { score: 0.4, reason: 'FIELD_INDIRECT_GENERATING' };
  }
  return { score: 0.05, reason: 'FIELD_WEAK' };
}

/** 场域共振实验查询珠：同时带场域卦 fieldHexName、角色/事件卦 hexagram、当下触动爻位 yaoOffsets */
function buildFieldQueryBead({ fieldHexName = '', charHexName = '', gameTime = null, yaoOffsets = [], wuxing = null } = {}) {
  const hex = charHexName || fieldHexName;
  if (!hex && !fieldHexName) return null;
  const yp = { hexagram: hex || fieldHexName, yaoOffsets: Array.isArray(yaoOffsets) ? yaoOffsets.slice() : [] };
  if (fieldHexName) yp.fieldHexName = fieldHexName;
  if (wuxing) yp.wuxing = wuxing;
  return { spacetime: gameTime, yaoProfile: yp };
}

/** 候选卦爻档案解析：优先珠自身非空 yaoProfile；空壳卦或无卦（传音）按发信时刻天象卦只读派生 */
function resolveCandidateProfile(bead, hexCache) {
  if (!bead) return null;
  const yp = bead.yaoProfile;
  const rawHex = yp && (yp.hexagram || yp.hexagramName);
  if (rawHex) return normalizeYaoProfile(bead);
  const derived = deriveHexAtSpacetime(bead.spacetime, hexCache);
  if (derived) {
    return normalizeYaoProfile({ ...bead, yaoProfile: { ...(yp || {}), hexagram: derived } });
  }
  return normalizeYaoProfile(bead);
}

// ═══════════════════════════════════════════
// yaoProfile 字段适配层
// ═══════════════════════════════════════════

/**
 * 从实际 Schema 提取标准化 yaoProfile 结构
 * 同时支持设计文档字段名与实际 Schema 字段名
 * @param {Object} bead - 珠子文档（含 yaoProfile）
 * @returns {Object|null} 标准化结构或 null（缺失 yaoProfile 时）
 */
function normalizeYaoProfile(bead) {
  if (!bead || !bead.yaoProfile) return null;
  const yp = bead.yaoProfile;

  // hexagramName 适配：此刻滑动卦（yp.hexagram）为主键，fieldHexagram 仅 L4/L5 维度（非主键）
  const hexagramName = yp.hexagram || yp.hexagramName || '';
  // TD-QIANLONG P-4a：潜龙珠框架珠 hexagram=''（作者待补彼时卦）但带 birthSnapshot——
  // 不因空卦弃珠（否则潜龙珠无法进同池）。hexagram 与 birthSnapshot 皆空才弃（无此→无相位可比）。
  if (!hexagramName && !yp.birthSnapshot) return null;

  // yaoArray 适配
  let yaoArray = yp.yaoArray;
  if (!Array.isArray(yaoArray) || yaoArray.length !== 6) {
    yaoArray = getHexagramLineBits(hexagramName);
  }

  // yaoOffsets 适配
  let yaoOffsets = yp.yaoOffsets;
  if (!Array.isArray(yaoOffsets)) {
    yaoOffsets = [];
  }

  // wuxing 适配：设计文档 wuxingProfile → 实际 Schema wuxing
  // I1：palaceElement 只认 canonical 新字段；旧 baseElement 是 legacy（旧义=upper/空，
  // 实测旧非空 591/591=upper），绝不能再拿它当卦宫。旧快照缺新字段时按 hexagram 读侧派生，不回写。
  let palaceElement = '';
  let lineElements = ['', '', '', '', '', ''];
  if (yp.wuxing) {
    palaceElement = yp.wuxing.palaceElement || '';
    if (Array.isArray(yp.wuxing.lines) && yp.wuxing.lines.length === 6) {
      lineElements = yp.wuxing.lines.map(l => l.element || '');
    } else if (Array.isArray(yp.wuxing.lineElements) && yp.wuxing.lineElements.length === 6) {
      lineElements = yp.wuxing.lineElements;
    }
  }
  if (!palaceElement && hexagramName) {
    palaceElement = xiangshuField.palaceElementOf(hexagramName);
  }

  const _normOut = { hexagramName, yaoArray, yaoOffsets, palaceElement, lineElements, birthSnapshot: yp.birthSnapshot || null };
  const _fhn = resolveFieldHexName(yp.fieldHexName) || resolveFieldHexName(yp.fieldHexagram);
  if (_fhn) _normOut.fieldHexName = _fhn;
  return _normOut;
}

// ═══════════════════════════════════════════
// 五行生克辅助函数
// ═══════════════════════════════════════════

/**
 * 五行相生路径长度（沿相生链 BFS）
 * @returns {number} 路径长度：0=同元素, 1=直接相生, 2=隔代相生, -1=无路径
 */
function getGenerationPath(fromElem, toElem) {
  if (!VALID_WUXING.has(fromElem) || !VALID_WUXING.has(toElem)) return -1;
  if (fromElem === toElem) return 0;

  let current = fromElem;
  let steps = 0;
  const visited = new Set();

  while (current !== toElem && !visited.has(current)) {
    visited.add(current);
    current = WUXING_GENERATES[current];
    steps++;
    if (steps > 5) return -1;
  }

  return current === toElem ? steps : -1;
}

// ═══════════════════════════════════════════
// 四层评分器
// ═══════════════════════════════════════════

/**
 * L1：同符号匹配层
 * 规则：hexagramName 严格相等 → 基础分 1.0；yaoOffsets 有交集 → +0.2（上限 1.0）
 */
function scoreSameHexagram(query, history) {
  if (!history.hexagramName) {
    return { score: 0, matched: false, reason: 'MISSING_HEXAGRAM' };
  }
  if (query.hexagramName !== history.hexagramName) {
    return { score: 0, matched: false, reason: 'HEXAGRAM_MISMATCH' };
  }

  let score = 1.0;

  const qOffsets = query.yaoOffsets || [];
  const hOffsets = history.yaoOffsets || [];
  const hasOverlap = qOffsets.length > 0 && hOffsets.length > 0 &&
    qOffsets.some(o => hOffsets.includes(o));

  if (hasOverlap) {
    score = Math.min(score + 0.2, 1.0);
  }

  return { score, matched: true, hasYaoOverlap: hasOverlap };
}

/**
 * L2：相生匹配层
 * 规则：直接相生（路径=1）→ 0.8；隔代相生（路径=2）→ 0.4
 */
function scoreGenerating(query, history) {
  const qElem = query.palaceElement;
  const hElem = history.palaceElement;

  if (!VALID_WUXING.has(qElem) || !VALID_WUXING.has(hElem)) {
    return { score: 0, reason: 'INVALID_WUXING_VALUE' };
  }

  const pathLen = getGenerationPath(qElem, hElem);
  if (pathLen === 1) return { score: 0.8, reason: 'DIRECT_GENERATING' };
  if (pathLen === 2) return { score: 0.4, reason: 'INDIRECT_GENERATING' };
  return { score: 0, reason: 'NO_GENERATING_PATH' };
}

/**
 * L3：同线位匹配层
 * 规则：Jaccard 相似度 + 每重叠一位 +0.15（上限 0.9）+ 元素一致 +0.1/位
 */
function scoreYaoPosition(query, history) {
  const qOffsets = query.yaoOffsets || [];
  const hOffsets = history.yaoOffsets || [];

  if (qOffsets.length === 0 || hOffsets.length === 0) {
    return { score: 0, reason: 'EMPTY_OFFSETS' };
  }

  const qSet = new Set(qOffsets);
  const hSet = new Set(hOffsets);

  let intersection = 0;
  let elementBonus = 0;

  for (const offset of qSet) {
    if (hSet.has(offset)) {
      intersection++;
      const qLineElem = query.lineElements[offset];
      const hLineElem = history.lineElements[offset];
      if (qLineElem && hLineElem && qLineElem === hLineElem) {
        elementBonus += 0.1;
      }
    }
  }

  const union = qSet.size + hSet.size - intersection;
  if (union === 0) return { score: 0, reason: 'EMPTY_UNION' };

  const jaccard = intersection / union;
  const baseScore = Math.min(jaccard * 6 * 0.15, 0.9);
  const score = Math.min(baseScore + elementBonus, 0.9);

  return { score, intersection, elementBonus };
}

/**
 * L4：错卦（互补符号）匹配层
 * 规则：yaoArray 逐位异或全为 1 → 0.6；同线位动 → 升档至 0.8
 */
function scoreComplementary(query, history) {
  let qArray = query.yaoArray;
  let hArray = history.yaoArray;

  // 通过 hexagramName 降级获取 yaoArray
  if (!qArray && query.hexagramName) qArray = getHexagramLineBits(query.hexagramName);
  if (!hArray && history.hexagramName) hArray = getHexagramLineBits(history.hexagramName);

  if (!qArray || !hArray || qArray.length !== 6 || hArray.length !== 6) {
    return { score: 0, reason: 'MISSING_YAO_ARRAY' };
  }

  const isComp = qArray.every((bit, i) => (bit ^ hArray[i]) === 1);
  if (!isComp) return { score: 0, reason: 'NOT_COMPLEMENTARY' };

  let score = 0.6;

  const qOffsets = new Set(query.yaoOffsets || []);
  const hOffsets = new Set(history.yaoOffsets || []);
  const hasOverlap = [...qOffsets].some(o => hOffsets.has(o));

  if (hasOverlap) {
    score = 0.8;
  }

  return { score, hasYaoOverlap: hasOverlap };
}

/**
 * L5：形相漂移共振（TD-YAOCHAIN-P3 第4链，最小接入——不重构既有链）
 * 规则：查询角色 houtian 漂移的爻位（yaoDrift 明显偏离先天锚点 0.2阴/0.8阳，取 0.25~0.75 中间带）
 * 与历史珠动爻（yaoOffsets）重叠 → 相感 0.4；无 queryHoutian/无漂移 → 不参与（score 0）
 * @param {Object} query - 标准化 query yaoProfile
 * @param {Object} history - 标准化 history yaoProfile
 * @param {Object} queryHoutian - 查询角色存档级 houtian（yaoDrift），由调用方透传
 */
function scoreHoutianDrift(query, history, queryHoutian) {
  if (!queryHoutian?.yaoDrift) return { score: 0, reason: 'NO_HOUTIAN' };

  // 漂移爻位：0.25~0.75 中间带（已从 0.2/0.8 锚点漂移但未饱和）
  const drifted = [];
  for (let i = 0; i < 6; i++) {
    const v = queryHoutian.yaoDrift[String(i)];
    if (typeof v === 'number' && v > 0.25 && v < 0.75) drifted.push(i);
  }
  if (!drifted.length) return { score: 0, reason: 'NO_DRIFT' };

  const hOffsets = history.yaoOffsets || [];
  const overlap = drifted.some(p => hOffsets.includes(p));
  return overlap
    ? { score: 0.4, reason: 'DRIFT_OFFSET_OVERLAP', driftedPositions: drifted }
    : { score: 0, reason: 'NO_OVERLAP', driftedPositions: drifted };
}

// TD-QIANLONG P-4b 相位呼应（雷定音 Q2·只作用自己角色·角色内聚）：比较 query 此刻爻位与 history 该珠彼时 birthSnapshot。
// 纯查表零AI（符合引擎铁律）：逐爻比较极性同/异·score=同爻数/6。无 queryHoutian 或 history 无 birthSnapshot → 0。
function scorePhaseEcho(query, history, options) {
  const nowLines = options?.queryHoutian?.manifestationBaseline?.lines;
  const pshot = history?.birthSnapshot;
  if (!Array.isArray(nowLines) || nowLines.length !== 6 || !pshot) {
    return { score: 0, reason: 'NO_PHASE_INPUT' };
  }
  const historyLines = pshot.lines || (Array.isArray(pshot.yaoArray) ? pshot.yaoArray.map(v => (v === 1 ? '阳' : '阴')) : null);
  if (!Array.isArray(historyLines) || historyLines.length !== 6) {
    return { score: 0, reason: 'NO_BIRTH_LINES' };
  }
  let same = 0;
  for (let i = 0; i < 6; i++) {
    if (nowLines[i] === historyLines[i]) same++;
  }
  return { score: same / 6, matched: same > 0, sameLines: same };
}

// ═══════════════════════════════════════════
// 加权聚合与时间衰减
// ═══════════════════════════════════════════

/**
 * 时间衰减（**全局单曲线**·BATCHD 起降级为"未知层兜底"）
 *
 * ★BATCHD（雷 2026-09-17 定音 D-a/D-c）：**每层各有自己的遗忘曲线** ⇒ 主路径改走
 *   `config/layer-decay.computeLayerTimeDecay(layer, daysAgo)`；本函数**保留**并只在
 *   "珠子未标注层 / 未通电（无 `lastAccessed`）"时兜底 —— τ=30 天与改前**逐字相等**，
 *   故未标注层的既有行为**零变化**（判例㉑：不新造第二套，只把旧的降级为兜底）。
 *
 * @param {number} daysAgo - 距今天数
 * @param {boolean} enabled - 是否启用
 */
function computeTimeDecay(daysAgo, enabled) {
  if (!enabled) return 1.0;
  if (daysAgo <= 0) return 1.0;
  return Math.exp(-daysAgo / 30);
}

/**
 * ★BATCHD 唯一入口：**分层**时间衰减（含 D-c 复习效应）
 *
 * 语义（与 `会典/FadeMem_珠子记忆消退协议.md` §三 **订正后**一致·**互补不相乘**）：
 *   · 珠子**已通电**（有 `accessStats.lastAccessedGameDays` 游戏回忆锚）⇒ 用**珠子级实际巩固度**
 *     （按其层曲线，从上次回忆的**游戏时刻**起算）
 *   · 珠子**未通电**（存量）⇒ 按层曲线 + **珠子自身游戏时间**算 ⇒ 仍**不含现实时间**
 *   ★**不许相乘**：相乘 = 同一段时间被算两次（双重衰减），属"同一语义两处各算一次"同族。
 *   ★★BATCH F-2（雷 2026-09-17 定音）：**现实时间不得混入游戏历法** ⇒ 本函数的 `daysAgo`
 *     必须是**游戏内天差**（由 `time-hierarchy.gameDaysAgo` 得），`Date.now()` 不参与。
 *
 * @param {Object} bead - 珠（读 `layer` / `accessStats`）
 * @param {number} daysAgo - **游戏内**天差（由调用方按 `bead.spacetime` 与游戏"此刻"算）
 * @param {boolean} enabled
 * @param {number} [nowDays] - 此刻的游戏内天数轴（供珠级回忆锚换算·缺 ⇒ 珠级锚不生效）
 * @returns {number} 0~1
 */
function computeDecayForBead(bead, daysAgo, enabled, nowDays = null) {
  if (!enabled) return 1.0;
  try {
    const layer = bead && bead.layer;
    const layered = require('../config/layer-decay');
    const powered = layered.computeBeadDecayFactor(bead && bead.accessStats, layer, nowDays);
    if (powered !== null) return Math.max(0, Math.min(1, powered));   // ★已通电：珠子级实际巩固度
    if (Number.isFinite(layer)) return Math.max(0, Math.min(1, layered.computeLayerTimeDecay(layer, daysAgo)));  // 有层·未通电 ⇒ 按层实时算
  } catch (_) { /* 兜底走全局曲线 */ }
  return computeTimeDecay(daysAgo, enabled);
}

/**
 * 加权总分计算 + 时间衰减
 * TD-QIANLONG P-4b 修正：尊重传入的 layers（只对传入的层累加权重）——
 * 否则 scene/上下文层显式传 layers 不含 phaseEcho 时·weightTotal 仍累加 phaseEcho 0.15
 * → 等比下调既有层权重（0.88 倍）·可能把 borderline 珠压出 minScore。默认（未传）=全层。
 * @param {Object} layerScores
 * @param {Object} weights
 * @param {number} nowDays - ★BATCH F-2：此刻的**游戏内天数轴**（`time-hierarchy.toGameDayAxis`）；
 *   衰减日距 = `nowDays − toGameDayAxis(bead.spacetime)`。**不再接受现实时间戳**（雷定音：
 *   现实时间不混入游戏历法）。非有限值 ⇒ 不衰减（宁召不漏·并由埋点留痕）。
 * @param {boolean} timeDecayEnabled
 * @param {Array} [layers] - 参与的层键（默认 VALID_LAYER_KEYS·与调用方一致）
 * @param {Object} [bead] - BATCHD：传入珠以启用**分层衰减**（缺省 ⇒ 走全局曲线）
 * @param {Object} [stats] - ★S-2（TD-20261110-DEEPGOVERN）：可选**统计收集器**。本函数对
 *   `gameDaysAgo(...) === null`（珠无时空 ⇒ 不衰减）**只计数** `stats.missingSpacetime++`，
 *   由调用方在**每轮结束时汇总一条**探针（不再逐珠打针）；缺省 `null` ⇒ 与既有 6 参调用**逐字等价**。
 */
function computeWeightedScore(layerScores, weights, nowDays, timeDecayEnabled, layers = VALID_LAYER_KEYS, bead = null, stats = null) {
  let weightedSum = 0;
  let weightTotal = 0;

  for (const key of layers) {
    const w = weights[key] || 0;
    weightedSum += (layerScores[key] || 0) * w;
    weightTotal += w;
  }

  let score = weightTotal > 0 ? weightedSum / weightTotal : 0;
  score = Math.max(0, Math.min(1, score));

  // 时间衰减（BATCH F-2：轴 = **游戏内天数**；无游戏钟 ⇒ 不衰减·不猜）
  if (bead && Number.isFinite(nowDays)) {
    const TH = require('../config/time-hierarchy');
    const gameDays = TH.gameDaysAgo(bead.spacetime, nowDays);
    if (gameDays === null) {
      // 珠无 spacetime（如未标注层的老珠）⇒ 不衰减；**只计数·不逐珠打针**（S-2 降噪）——
      //   留痕不静默：由调用方（xiangResonance 主循环）在**每轮结束时汇总一条**。
      if (stats) stats.missingSpacetime = (stats.missingSpacetime || 0) + 1;
    } else {
      const decay = computeDecayForBead(bead, gameDays, timeDecayEnabled, nowDays);
      score = score * decay;
    }
  } else if (!bead) {
    // 无珠（未标注层路径）：无法谈"游戏内天差"，不衰减（改前靠现实时间·F-2 起取消）
    score = score * 1.0;
  }

  return Math.max(0, Math.min(1, score));
}

/**
 * 提取人类可读匹配特征描述
 */
function extractMatchedFeatures(layerScores) {
  const features = [];
  if (layerScores.sameHexagram > 0) features.push('同卦·完全匹配');
  if (layerScores.generating > 0) features.push('元素·相生关系');
  if (layerScores.yaoPosition > 0) features.push('爻位·动爻重叠');
  if (layerScores.complementary > 0) features.push('错卦·阴阳互补');
  if (layerScores.houtianDrift > 0) features.push('形相·漂移呼应');
  if (layerScores.fieldResonance > 0) features.push('场域卦·相应');
  return features.join('；') || '无显著匹配特征';
}

// ═══════════════════════════════════════════
// 主入口
// ═══════════════════════════════════════════

/**
 * xiangResonance — 象数共振召回主入口
 * @param {Object} params
 * @param {string} params.gameId
 * @param {string} params.saveId
 * @param {Object} params.queryBead - 查询珠子（含 yaoProfile）
 * @param {Object} [params.options={}] - 配置选项
 * @returns {Promise<Object>} ResonanceResult
 */
async function xiangResonance({ gameId, saveId, queryBead, options = {} }) {
  // === 参数校验 ===
  if (!queryBead || typeof queryBead !== 'object') {
    throw new TypeError('queryBead must be a non-null object');
  }

  const qProfile = normalizeYaoProfile(queryBead);
  if (!qProfile || !qProfile.hexagramName) {
    throw new TypeError('queryBead must have a valid yaoProfile with hexagramName');
  }

  // options 规范化
  const layers = (options.layers || VALID_LAYER_KEYS).filter(k => VALID_LAYER_KEYS.includes(k) || (k === 'fieldResonance' && Array.isArray(options.layers)));
  if (layers.length === 0) {
    throw new RangeError('options.layers must contain at least one valid layer key');
  }

  const weights = { ...DEFAULT_LAYER_WEIGHTS, ...(options.weights || {}) };
  let weightSum = 0;
  for (const k of layers) weightSum += (weights[k] || 0);
  if (weightSum > 0 && Math.abs(weightSum - 1.0) > 1e-6) {
    for (const k of layers) weights[k] /= weightSum;
  }

  const timeDecay = options.timeDecay !== false;
  // ★BATCH F-2：**游戏内天数轴**作为衰减与回忆锚的唯一轴（现实时间不混入游戏历法）
  //   ★注意：`toGameDayAxis` 对"无时空"返 **0**，与真实 day=0（1年1月1日）**同形**
  //   ⇒ 必须用 `year != null` 判"是否真有游戏钟"，否则会把 0 当有效锚算出假日距（静默错值）。
  const TH_F2 = require('../config/time-hierarchy');
  const nowDaysFinite = !!(queryBead.spacetime && queryBead.spacetime.year != null);
  const nowDays = nowDaysFinite ? TH_F2.toGameDayAxis(queryBead.spacetime) : null;
  // ★S-2：档标 = saveId **末 8 位**（禁裸全 ID；无档 ⇒ `-`）——同族针文共用同一口径
  const saveIdTag = (saveId == null || String(saveId) === '') ? '-' : String(saveId).slice(-8);
  if (!nowDaysFinite) {
    try { require('../utils/probeLogger').probe('FadeMem-无游戏钟', `档=${saveIdTag} xiangResonance queryBead 无 spacetime ⇒ 本轮不衰减、不写回忆锚`); } catch (_) { /* 静默 */ }
  }
  const maxResults = Math.min(Math.max(1, Math.floor(options.maxResults || 20)), 100);
  const minScore = Math.min(1, Math.max(0, parseFloat(options.minScore) || 0.3));
  const excludeBeadId = options.excludeBeadId ? String(options.excludeBeadId) : null;

  // === 数据库查询（2026-12-29 雷定音召回底座修复） ===
  // ① 候选限 L1~L4（辰/日/月/年 + 传音）——排除 L5/L6/L7 世运会框架壳把前 1000 扫描池塞满；
  // ② 去掉 `yaoProfile` 硬存在过滤，使传音 message 入池（其卦按当时天象只读派生）；
  // ③ 不预过滤单一卦名（保留 P-5：相生/错卦跨卦匹配不被拦）；按游戏 `spacetime` 排序、上限 5000 覆盖 3516 全部 L1~L4。
  const filter = {
    gameId,
    saveId,
    $or: [
      { layer: { $in: [2, 3, 4] } },
      { layer: { $in: [null, 1] } }
    ]
  };
  if (options.layerFilter) {
    filter.layer = options.layerFilter;
    delete filter.$or;
  }

  const projection = {
    _id: 1,
    yaoProfile: 1,
    content: 1,
    createdAt: 1,
    layer: 1,
    // ★A 组根因修复：原漏选 spacetime 导致 gameDaysAgo 恒 null、时间衰减 100% 未生效
    spacetime: 1,
    eventType: 1,
    summary: 1,
    ownerType: 1,
    ownerId: 1,
    celestial: 1,
    coreMomentPreserved: 1,
    accessStats: 1
  };

  const candidateBeads = await models.ChronicleV2
    .find(filter)
    .sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1]])
    .limit(SCAN_LIMIT)
    .select(projection)
    .lean();

  // 多查询卦源（当前场域天象卦为主 + 角色此刻卦/最近珠为辅，候选只查一次，按各候选最高契合分归并）
  const qProfiles = [qProfile, ...(Array.isArray(options.extraQueryBeads) ? options.extraQueryBeads.map(normalizeYaoProfile) : [])]
    .filter(p => p && (p.hexagramName || p.birthSnapshot));
  const hexCache = new Map();

  // === 评分循环（准入与衰减解耦：准入看 baseScore 卦象契合，时间衰减只做 20% 并列微调，防老珠过不了 minScore 死锁） ===
  const scoredResults = [];
  let totalScanned = 0;
  let scoreSum = 0;
  const decayStats = saveIdTag !== '-' ? { missingSpacetime: 0 } : null;

  for (const bead of candidateBeads) {
    const beadIdStr = bead._id ? String(bead._id) : '';
    if (excludeBeadId && beadIdStr === excludeBeadId) continue;

    const hProfile = resolveCandidateProfile(bead, hexCache);
    if (!hProfile) continue;

    let bestBase = -1;
    let layerScores = null;
    // S-2 兼容：S54-相位呼应针按主 query 每珠打一次（与旧逐珠次数一致，不随 extraQueryBeads 数量放大）
    if (layers.includes('phaseEcho')) {
      const _peMain = scorePhaseEcho(qProfile, hProfile, options);
      if (_peMain.score > 0) {
        try {
          const { probe } = require('../utils/probeLogger');
          probe('S54-相位呼应', `爻合=${_peMain.sameLines || 0}/6 分=${_peMain.score.toFixed(3)} name=${qProfile.hexagramName || ''}`);
        } catch (_) { /* 埋点静默 */ }
      }
    }
    for (const qp of (qProfiles.length ? qProfiles : [qProfile])) {
      const ls = {
        sameHexagram: 0,
        generating: 0,
        yaoPosition: 0,
        complementary: 0,
        houtianDrift: 0,
        phaseEcho: 0
      };
      if (layers.includes('sameHexagram')) ls.sameHexagram = scoreSameHexagram(qp, hProfile).score;
      if (layers.includes('generating')) ls.generating = scoreGenerating(qp, hProfile).score;
      if (layers.includes('yaoPosition')) ls.yaoPosition = scoreYaoPosition(qp, hProfile).score;
      if (layers.includes('complementary')) ls.complementary = scoreComplementary(qp, hProfile).score;
      if (layers.includes('houtianDrift')) ls.houtianDrift = scoreHoutianDrift(qp, hProfile, options.queryHoutian).score;
      if (layers.includes('phaseEcho')) ls.phaseEcho = scorePhaseEcho(qp, hProfile, options).score;
      if (layers.includes('fieldResonance')) ls.fieldResonance = scoreFieldResonance(qp, hProfile).score;
      const b = computeWeightedScore(ls, weights, nowDays, false, layers, bead);
      if (b > bestBase) { bestBase = b; layerScores = ls; }
    }
    if (!layerScores) continue;

    // 分层衰减只作排序微调（另保留原无游戏时间统计口径供 S-2 汇总针）
    const gameDays = (nowDaysFinite && bead.spacetime) ? TH_F2.gameDaysAgo(bead.spacetime, nowDays) : null;
    let decay = 1.0;
    if (nowDaysFinite && (gameDays === null || gameDays === undefined)) {
      if (decayStats) decayStats.missingSpacetime++;
    } else if (timeDecay && nowDaysFinite) {
      decay = computeDecayForBead(bead, gameDays, true, nowDays);
    }

    const baseScore = Math.max(0, Math.min(1, bestBase));
    let totalScore = baseScore * (0.8 + 0.2 * decay);
    if (bead.coreMomentPreserved === true) totalScore = Math.min(1, totalScore * 1.1); // 重要事件排序加权（不改准入）

    totalScanned++;
    scoreSum += baseScore;

    if (baseScore >= minScore) {
      scoredResults.push({
        beadId: bead._id.toString(),
        totalScore: Math.round(totalScore * 10000) / 10000,
        baseScore: Math.round(baseScore * 10000) / 10000,
        decay: Math.round(decay * 10000) / 10000,
        layerScores: (() => {
          const _o = {
            sameHexagram: Math.round(layerScores.sameHexagram * 10000) / 10000,
            generating: Math.round(layerScores.generating * 10000) / 10000,
            yaoPosition: Math.round(layerScores.yaoPosition * 10000) / 10000,
            complementary: Math.round(layerScores.complementary * 10000) / 10000,
            houtianDrift: Math.round(layerScores.houtianDrift * 10000) / 10000,
            phaseEcho: Math.round(layerScores.phaseEcho * 10000) / 10000
          };
          if (layerScores.fieldResonance !== undefined) _o.fieldResonance = Math.round(layerScores.fieldResonance * 10000) / 10000;
          return _o;
        })(),
        matchedFeature: extractMatchedFeatures(layerScores)
      });
    }
  }

  // ★S-2（TD-20261110-DEEPGOVERN · 雷 2026-11-09 定音）：衰减扫面针**每调用一次汇总一条**。
  //   改前逐珠无时空针（实测窗 33,966/35,517 = 95.63% 日志量）⇒ 现由 `decayStats.missingSpacetime`
  //   计数后在此打一条：`本轮`=无时空珠数 · `扫描`=本轮实际扫描数（`totalScanned`）。
  //   N=0 也打（阴性证据）；saveId 空 ⇒ 不打（无可追的档；此时 `decayStats` 亦未建）。
  if (saveIdTag !== '-') {
    try {
      require('../utils/probeLogger').probe(
        '衰减-无时空珠',
        `汇总 档=${saveIdTag} 本轮=${(decayStats && decayStats.missingSpacetime) || 0} 扫描=${totalScanned}`
      );
    } catch (_) { /* 埋点静默 */ }
  }

  // === 排序与截断 ===
  scoredResults.sort((a, b) => (b.totalScore - a.totalScore) || ((b.baseScore || 0) - (a.baseScore || 0)));
  const finalResults = scoredResults.slice(0, maxResults);

  // === FadeMem 回写（TD-P1A，2026-07-31 雷定音）===
  // 共振命中的珠子 → accessStats.count+1 + lastAccessed=now。
  // 异步 fire-and-forget，不阻塞共振计算；失败仅记日志。
  // 【FadeMem-20260730】接入计划见 docs/会典/FadeMem_珠子记忆消退协议.md
  // ★★BATCHD（雷 2026-09-17 定音 D-c **复习效应**）：**被回忆 ⇒ 巩固度回升到 1.0**
  //   ⇒ 与 `lastAccessed` **同批** `$set` 写入（同一时间戳口径，不许两处各写各的）。
  //   此后它按**珠子所在层**的曲线继续衰减（`config/layer-decay.computeBeadDecayFactor` 读侧唯一入口）。
  if (finalResults.length > 0) {
    const hitIds = finalResults.map(r => r.beadId).filter(Boolean);
    // ★BATCH F-2：同批写**游戏回忆锚**（`lastAccessedGameDays`）——读侧巩固度的唯一依据；
    //   `lastAccessed`（现实戳）**降级为诊断专用·不参与计算**（雷定音：现实时间不混入游戏历法）。
    const setFields = {
      'accessStats.lastAccessed': new Date(),          // 诊断：人读"何时被回忆"
      'accessStats.decayFactor': 1.0                   // D-c：被回忆 ⇒ 回升 1.0
    };
    if (nowDaysFinite) setFields['accessStats.lastAccessedGameDays'] = nowDays;
    models.ChronicleV2.updateMany(
      { _id: { $in: hitIds } },
      { $inc: { 'accessStats.count': 1 }, $set: setFields }
    ).then(r => {
      Logger.debug?.(`[FadeMem] 共振回写 accessStats: 命中 ${hitIds.length} 颗，更新 ${r?.modifiedCount ?? '?'} 颗`);
    }).catch(err => {
      Logger.warn('[FadeMem] 共振回写 accessStats 失败（非阻塞）:', err.message);
    });
  }

  // === 组装返回 ===
  const averageScore = totalScanned > 0 ? scoreSum / totalScanned : 0;

  let dominantLayer = null;
  if (finalResults.length > 0) {
    const _domKeys = Array.from(new Set([...VALID_LAYER_KEYS, ...Object.keys(finalResults[0].layerScores || {})]));
    const layerSums = {};
    for (const k of _domKeys) layerSums[k] = 0;
    for (const r of finalResults) {
      for (const k of _domKeys) layerSums[k] += (r.layerScores[k] || 0);
    }
    let maxAvg = -1;
    for (const k of _domKeys) {
      const avg = layerSums[k] / finalResults.length;
      if (avg > maxAvg) {
        maxAvg = avg;
        dominantLayer = k;
      }
    }
  }

  return {
    beads: finalResults.map(r => r.beadId),
    resonanceScores: finalResults,
    queryMeta: {
      totalScanned,
      averageScore: Math.round(averageScore * 10000) / 10000,
      dominantLayer
    }
  };
}

// ★BATCHD：测试挂点（照 `recallByTimeWindow._internals` 先例·判例㉑ 不新造第二套）
//   —— 分层衰减的三个函数是**纯函数**，暴露给测试即可**行为级**验证（无需连库）。
xiangResonance._internals = {
  computeTimeDecay,
  computeDecayForBead,
  computeWeightedScore,
  normalizeYaoProfile,
  toAliasHexName,
  deriveHexAtSpacetime,
  resolveCandidateProfile,
  scoreFieldResonance,
  scoreYaoPosition
};
xiangResonance.buildMomentHexQueryBead = buildMomentHexQueryBead;
xiangResonance.buildFieldQueryBead = buildFieldQueryBead;
xiangResonance.resolveFieldHexName = resolveFieldHexName;

module.exports = xiangResonance;
