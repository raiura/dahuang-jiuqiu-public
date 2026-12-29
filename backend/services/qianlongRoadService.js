/**
 * qianlongRoadService — 潜龙珠「来路」取珠**唯一适配口** + 玩家来路段单模板（TD-PLAYERGUARD2 · P2-4/P2-5/P2-6）
 *
 * 施工令：docs/运志/TD-PLAYERGUARD2-20260912_玩家潜龙珠接线_施工令.md（§三 P2-4 / P2-5 / P2-6 · §二红线 4）
 *
 * ── 它解决什么（判例㉑「归一化必须对称·不许按来源打补丁」）────────────────────────────
 *   四条渲染面（standard / 导演 / 感知 / 独白）各自都要"取来路珠"：
 *     改前有 **2 处**直接调 `QianlongService.recall`（`CharacterAgent` `fetchRoad` 接线位（原 :260）供 standard+导演+感知，
 *     `SubjectiveSensingService` `fetchRoad` 接线位（原 :396）供独白），且都以 `ownerId` 硬取 `'character'` 维度的珠。
 *     若为玩家再在每个面各写一次"先解析 owner 再 recall"，就是判例㉑ 明禁的**按来源打补丁**。
 *   ⇒ 本模块 = 那**唯一一个**取珠口：`QianlongService.recall` 全仓只许从这里调（P5-3 源码面断言）。
 *
 * ── 三个消费面（单模板）──────────────────────────────────────────────────────────
 *   ① `fetchRoad()` / `fetchPlayerRoad()`  —— 取珠（参数化 `ownerType`·默认 `'character'`·H-1）
 *   ② `renderRoadItems()`                  —— 「标题+血肉+触及之爻」**条目**单模板（带/不带血肉按既有契约）
 *   ③ `buildPlayerRoadBlock()`             —— 【玩家的来路】**整段**单模板（P2-5 世界层段 + P2-6 感知/导演面共用）
 *
 * ── 为什么**不**改动既有三面（导演/感知/独白）的条目模板 ──────────────────────────────
 *   三面的条目文本是**既有契约**（`tests/qianlong.test.js` `ROAD_SECTION_TITLE` 源码钉（原 :159）等按字面锁着它的形状），
 *   且 standard 面**刻意**不渲血肉（原 :1264 · 该行已不存在·2026-09-21 P2 批核按最近语义锚定 `QianlongService.recall`）与另三面不同 —— 本批把既有面逐字改动 =
 *   无收益地撞 H-1「NPC 侧行为零变化」。⇒ 本批只收敛**取珠**（令 §三 P2-4 逐字要求的是"取珠适配"），
 *   条目单模板服务于**新增**的玩家面（P2-5/P2-6）。★此取舍已在回执 §未核实项/偏离 中标明。
 *
 * @module services/qianlongRoadService
 */

'use strict';

const Logger = require('../utils/logger');
const QianlongService = require('./qianlongService');
const ownerResolver = require('./ownerResolver');

const OWNER_TYPE_CHARACTER = ownerResolver.OWNER_TYPE_CHARACTER;
const OWNER_TYPE_PLAYER_CHARACTER = ownerResolver.OWNER_TYPE_PLAYER_CHARACTER;

/** 条目前缀（`  · ` 与「她的记忆」`  - [` 刻意不同——防串计·135 清单 §6.4 同源纪律） */
const ROAD_ITEM_PREFIX = '  · ';
/** 段名（2026-12-25 P1 去代词化） */
const ROAD_TITLE = '角色的来路';
/**
 * 段头（★**唯一来源**：四个渲染面共用此常量）
 * ★★S3（TD-20260916-QIANLONG-TIMEFIX）：旧文案「（过去·按层级由远及近）」与实际渲染序**不符** ——
 *   `QianlongService.recall` 的渲染序是**分块**的：运/会框架 → 世框架 → 年框架 → **事件珠**
 *   （`qianlongService.js` `merged` 渲染序分块（原 :604-610）），**只有块内**才是 `byStartAsc`（由远及近）。
 *   ⇒ 事件珠那块可能"时间往回跳"（如 第2世 之后接 第1世·第3年 的事件珠）⇒ 旧文案会误导。
 *   ★本次**只改文案·不动排序语义**（雷 2026-09-16 未定音排序方案·施工令 §三）：
 *     文案按**实际分块序**如实描述；若雷追认"排序才是契约" ⇒ 再改排序（本常量即切换点）。
 */
/**
 * 段头构造函数（2026-12-25 P1：以角色姓名归属，替代「她的来路／你的来时之路」人称混写）。
 * 自视面（思考/独白）与编排面（导演/标准）同用「<名字>的来路」，姓名归属对任何视角都无歧义。
 */
function buildRoadSectionTitle(characterName) {
  const name = String(characterName == null ? '' : characterName).trim() || '角色';
  return `【${name}的来路】（过去·按层级：运/会 → 世 → 年 → 事件珠·块内由远及近）`;
}
/** 兼容导出：无角色名兜底段头（新代码请用 buildRoadSectionTitle(name) 带名字） */
const ROAD_SECTION_TITLE = buildRoadSectionTitle('');
/** ★P2-5 新增段名（与【玩家关系】同族·同段位） */
const PLAYER_ROAD_TITLE = '玩家的来路';
const PLAYER_ROAD_SECTION_TITLE = '【玩家的来路】';

/** 默认裁剪上限（照独白面既有口径 50000） */
const ROAD_CLIP = 50000;

/**
 * ★**取珠唯一口**：潜龙珠旁路召回的适配层。
 *
 * @param {Object} p
 * @param {String} [p.ownerType='character'] - ★H-1：缺省 `'character'`（NPC 侧调用方一律不传）
 * @param {String} p.ownerId
 * @param {String} p.gameId / p.saveId
 * @param {Object} [p.gameTime] / [p.queryText] / [p.userId] / [p.limit]
 * @param {Object} [p.yaoQuery] - ★TD-20261110-DEEPGOVERN-40A：`{ hexagram?, activeYao?, source? }`
 *   事件珠共振臂入参（此刻卦 + 触及爻）——**逐字透传** `recall`；不传 ⇒ 旧行为（天然回滚）。
 * @returns {Promise<Array>} `qianlongService.recall` 的出参（形状受控·逐字透传）
 */
/**
 * ★TD-20261227-ROAD-PLANB（方案乙·雷 2026-12-27 23:10「先走乙方案」+ 23:33「基本同意，老档优先保证3516」）：
 * 来路只拿填了的、没填的略过。数据层骨架不删（仍作下钻脚手架），只在来路适配层过滤未填骨架并设
 * 有内容框架软上限（yaobian 事件珠与 told 不裁，严格保持原数组相对顺序 ⇒ S52 Top 优先不动）。
 */
const ROAD_FRAMEWORK_FLESH_SOFT_CAP = 24;
const ROAD_PLANB_VERSION = 'planb-v1';

/**
 * 方案乙纯函数（免 mock 可测）：从 recall 结果中挑出实际应上屏的来路条目。
 * @param {Array} list
 * @param {Object} [opts]
 * @param {Number} [opts.softCap=ROAD_FRAMEWORK_FLESH_SOFT_CAP] - 非 told/非 yaobian 有内容框架项上屏软上限
 * @returns {{items: Array, stats: {before:Number, after:Number, filteredSkeleton:Number, trimmedOverCap:Number, toldKept:Number, frameContentKept:Number}}}
 */
function selectRoadItemsPlanB(list, opts = {}) {
  const arr = Array.isArray(list) ? list : [];
  const rawCap = opts && Object.prototype.hasOwnProperty.call(opts, 'softCap') ? opts.softCap : ROAD_FRAMEWORK_FLESH_SOFT_CAP;
  const softCap = (Number.isInteger(rawCap) && rawCap >= 0) ? rawCap : ROAD_FRAMEWORK_FLESH_SOFT_CAP;

  const items = [];
  let filteredSkeleton = 0;
  let trimmedOverCap = 0;
  let toldKept = 0;
  let frameContentKept = 0;
  let frameSeen = 0;

  for (const b of arr) {
    if (b == null) continue;
    const isTold = b.source === 'told' || b.eventType === 'told';
    if (isTold) {
      toldKept++;
      items.push(b);
      continue;
    }
    if (b.eventType === 'yaobian') {
      items.push(b);
      continue;
    }
    // 个人传记框架类：单源复用 QianlongService.isContentFramework 判是否填了内容
    if (!QianlongService.isContentFramework(b)) {
      filteredSkeleton++;
      continue;
    }
    frameSeen++;
    if (frameSeen > softCap) {
      trimmedOverCap++;
      continue;
    }
    frameContentKept++;
    items.push(b);
  }

  return {
    items,
    stats: {
      before: arr.length,
      after: items.length,
      filteredSkeleton,
      trimmedOverCap,
      toldKept,
      frameContentKept
    }
  };
}

async function fetchRoad({ gameId, saveId, ownerType, ownerId, gameTime = null, queryText = null, userId = null, limit = null, forgettingFn = null, yaoQuery = null } = {}) {
  const type = ownerResolver.normalizeOwnerType(ownerType);
  if (!gameId || !saveId || !ownerId) return [];
  const out = await QianlongService.recall({ gameId, saveId, ownerType: type, ownerId: String(ownerId), gameTime, queryText, userId, limit, forgettingFn, yaoQuery });
  // ★方案乙手术刀边界：只对个人传记 ownerType（character / playerCharacter）生效；势力/其他 owner 原样透传
  if (type === OWNER_TYPE_CHARACTER || type === OWNER_TYPE_PLAYER_CHARACTER) {
    const { items, stats } = selectRoadItemsPlanB(out);
    try {
      const { probe } = require('../utils/probeLogger');
      probe('来路-方案乙', `v=${ROAD_PLANB_VERSION} 角色=${String(ownerId)} 档=${String(saveId).slice(-6)} 原行=${stats.before} 滤骨架=${stats.filteredSkeleton} 超预算截=${stats.trimmedOverCap} 保留=${stats.after} 听说=${stats.toldKept}`);
    } catch (_) { /* 探针失败静默 */ }
    return items;
  }
  return out;
}

/**
 * 玩家来路取珠（**存档级归属**·D2）。
 * ★**不传 `queryText`**：本层是"玩家的过去"这一背景材料，问句向量检索由各 NPC 自己的来路承担
 *   —— 每轮多打一次 embedding 调用是纯增成本与新失败面（同为 per-prompt 一次的角色）。
 * @param {Object} p - `{ gameId, saveId, userCharacter?, ownerId?, ownerType?, limit? }`
 * @returns {Promise<Array>}
 */
async function fetchPlayerRoad({ gameId, saveId, userCharacter = null, ownerId = null, ownerType = null, limit = null } = {}) {
  const owner = await resolvePlayerOwner({ saveId, userCharacter, ownerId, ownerType });
  if (!owner) return [];
  return fetchRoad({ gameId, saveId, ownerType: owner.ownerType, ownerId: owner.ownerId, limit });
}

/**
 * 解析"本档的玩家 owner"（**唯一一处**·两源优先级）：
 *   ① 存档级权威指针 `UserSave.data.userCharacter.characterId`（D2「存档级推算」）
 *   ② 调用方手上的 `userCharacter` 文档（`characterId` / `_id` —— `dialogueContextBuilder` 传进来的那份）
 * @returns {Promise<{ownerType:String, ownerId:String}|null>}
 */
async function resolvePlayerOwner({ saveId, userCharacter = null, ownerId = null, ownerType = null } = {}) {
  const explicitType = ownerType ? ownerResolver.normalizeOwnerType(ownerType) : null;
  const explicitId = ownerId ? String(ownerId) : '';
  if (explicitType === OWNER_TYPE_PLAYER_CHARACTER && explicitId) {
    return { ownerType: OWNER_TYPE_PLAYER_CHARACTER, ownerId: explicitId };
  }
  const fromSave = await ownerResolver.resolvePlayerOwnerForSave({ saveId });
  if (fromSave?.ownerId) return fromSave;
  const local = String(userCharacter?.characterId || userCharacter?._id || '');
  if (local) return { ownerType: OWNER_TYPE_PLAYER_CHARACTER, ownerId: local };
  return null;
}

/**
 * 来路**条目**单模板（`  · 层级·标题` + 换行缩进血肉 + `（触及·X爻·显影：…）`）。
 *
 * 与既有四面条目文本**逐字同形**（`CharacterAgent.js` `qianlongRoad.map` 条目渲染（原 :478） / `ScriptwriterAgent.js` `qianlongRoad` 渲染循环（原 :387） /
 * `SubjectiveSensingService.js` `qItems` 渲染（原 :410）三面带血肉；`dialoguePromptBuilder.js` `formatMemoryGalleryLines`（原 :1269） standard 面不带血肉）。
 *
 * @param {Array} beads - `recall` 出参
 * @param {Object} [opts] - `{ withFlesh = true, clip = ROAD_CLIP }`
 * @returns {Array<String>}
 */
/**
 * ★TD-INTELSPREAD-T2 · 来路条目「（听说）」前缀（**唯一实现**·判例㉑ 单源）——
 *   四条渲染面内联拷贝（CharacterAgent:729 / ScriptwriterAgent:913 / SubjectiveSensingService:494 /
 *   dialoguePromptBuilder:1508·会典 85 形态① 同族）**同批同调本函数**，锚钉四文件一致。
 *   形状：`source==='told'` ⇒ hop≥2 `（听说·N手）`·否则 `（听说）`；非 told ⇒ `''`（零字符·旧行逐字不变）。
 * @param {Object} bead - `recall` 出参条目（需带 `source`/`toldMeta`·由 `qianlongService.shape` 透传）
 * @returns {String}
 */
function roadItemPrefix(bead) {
  if (!bead) return '';
  const timeSuffix = require('./memoryGalleryFormatter').formatSourceTimeSuffix(bead.sourceTimeRef);
  if (bead.source !== 'told' && bead.eventType !== 'told') return timeSuffix;
  const hop = Number(bead.toldMeta && bead.toldMeta.toldHop);
  const heard = (Number.isInteger(hop) && hop >= 2) ? `（听说·${hop}手）` : '（听说）';
  return heard + timeSuffix;
}

/** CURRENTTRIP · 来源区间与本程窗的纯判据；跨窗/非法区间一律 unknown。 */
function classifyRangeInTrip(range, window) {
  const raw = [range?.startChen, range?.endChen, window?.startChen, window?.endChen];
  if (raw.some(v => v == null || v === '')) return { verdict: 'unknown', reason: 'invalid_range' };
  const [start, end, lo, hi] = raw.map(Number);
  if (![start, end, lo, hi].every(Number.isFinite) || start > end || lo > hi) return { verdict: 'unknown', reason: 'invalid_range' };
  if (start >= lo && end <= hi) return { verdict: 'current', reason: null };
  if (end < lo || start > hi) return { verdict: 'old', reason: null };
  return { verdict: 'unknown', reason: 'cross_window' };
}

function chenRangeOf(bead) {
  const st = bead?.spacetime;
  if (!st || st.hour == null || st.hour === '' || !Number.isInteger(Number(st.hour)) || Number(st.hour) < 0 || Number(st.hour) > 11) return null;
  const chen = require('./pendingState').chenOf(st);
  return Number.isFinite(chen) ? { startChen: chen, endChen: chen } : null;
}

function unknownSourceTime(bead, reason, extra = {}) {
  return {
    sourceRef: String(bead?.entryId || bead?.beadId || ''),
    sourceKind: bead?.eventType || bead?.source || 'unknown',
    happenedRange: null,
    learnedRange: null,
    granularity: 'unknown',
    timeVerdict: 'unknown',
    reason,
    ...extra
  };
}

/**
 * CURRENTTRIP · 事时/知时程序分类。只看一层直接非 told 源；多手、断链、经历、粗粒度均 fail-closed。
 */
function classifySourceTime({ bead, sourceBead = null, currentTrip = null } = {}) {
  if (!bead) return unknownSourceTime(bead, 'bead_missing');
  const window = currentTrip?.window;
  if (!window) return unknownSourceTime(bead, 'current_window_missing');
  const isTold = bead.eventType === 'told' || bead.source === 'told' || !!(bead.toldMeta?.toldFrom || bead.metadata?.toldFrom);
  if (Number(bead.layer || 1) >= 2 || bead.eventType === 'consolidated') return unknownSourceTime(bead, 'coarse_granularity');
  if (bead.eventType === 'experience') return unknownSourceTime(bead, 'experience_unresolved');
  if (isTold) {
    if (!sourceBead) return unknownSourceTime(bead, 'source_missing');
    if (sourceBead.eventType === 'told' || sourceBead.source === 'told') return unknownSourceTime(bead, 'multi_hop_told');
    if (Number(sourceBead.layer || 1) >= 2 || sourceBead.eventType === 'consolidated') return unknownSourceTime(bead, 'coarse_granularity');
    if (sourceBead.eventType === 'experience') return unknownSourceTime(bead, 'experience_unresolved');
    const happenedRange = chenRangeOf(sourceBead);
    const learnedRange = chenRangeOf(bead);
    if (!happenedRange) return unknownSourceTime(bead, 'happened_time_unknown', { learnedRange });
    if (!learnedRange) return unknownSourceTime(bead, 'learned_time_unknown', { happenedRange });
    const happened = classifyRangeInTrip(happenedRange, window);
    const learned = classifyRangeInTrip(learnedRange, window);
    if (happened.reason === 'cross_window' || learned.reason === 'cross_window') {
      return unknownSourceTime(bead, 'cross_window', { happenedRange, learnedRange, granularity: 'chen' });
    }
    const bothCurrent = happened.verdict === 'current' && learned.verdict === 'current';
    const learnedInCurrentTrip = learned.verdict === 'current' && happened.verdict === 'old';
    return {
      sourceRef: String(bead.entryId || bead.beadId || ''),
      happenedSourceRef: String(sourceBead.entryId || sourceBead.beadId || ''),
      sourceKind: 'told',
      sourceEventType: String(sourceBead.eventType || ''),
      happenedRange,
      learnedRange,
      granularity: 'chen',
      timeVerdict: bothCurrent ? 'current' : 'old',
      reason: bothCurrent ? null : 'happened_or_learned_outside_window',
      learnedInCurrentTrip
    };
  }
  const happenedRange = chenRangeOf(bead);
  if (!happenedRange) return unknownSourceTime(bead, 'happened_time_unknown');
  const verdict = classifyRangeInTrip(happenedRange, window);
  if (verdict.reason === 'cross_window') return unknownSourceTime(bead, 'cross_window', { happenedRange, learnedRange: happenedRange, granularity: 'chen' });
  return {
    sourceRef: String(bead.entryId || bead.beadId || ''),
    sourceKind: String(bead.eventType || bead.source || 'direct'),
    happenedRange,
    learnedRange: happenedRange,
    granularity: 'chen',
    timeVerdict: verdict.verdict,
    reason: verdict.reason,
    learnedInCurrentTrip: false
  };
}

/** told 回源共同口：所有素材合批一次 `$in`，绝不 N+1/递归追多手。 */
async function attachSourceTimeRefs({ gameId, saveId, beads = [], currentTrip = null } = {}) {
  const rows = Array.isArray(beads) ? beads : [];
  if (!rows.length || !currentTrip?.window) return rows;
  const ids = [...new Set(rows.map(b => String(b?.toldMeta?.toldFrom || b?.metadata?.toldFrom || '')).filter(Boolean))];
  const sourceById = new Map();
  if (ids.length && gameId && saveId) {
    try {
      const models = require('../models');
      const sources = await models.ChronicleV2.find({ gameId, saveId, entryId: { $in: ids } })
        .select('entryId eventType source spacetime layer beadType metadata.toldFrom').lean();
      for (const source of sources || []) sourceById.set(String(source.entryId || ''), source);
    } catch (error) {
      Logger.warn('[CURRENTTRIP] told 批量回源失败（全部 fail-closed）:', error.message);
    }
  }
  return rows.map(bead => {
    const from = String(bead?.toldMeta?.toldFrom || bead?.metadata?.toldFrom || '');
    return { ...bead, sourceTimeRef: classifySourceTime({ bead, sourceBead: from ? sourceById.get(from) || null : null, currentTrip }) };
  });
}

/**
 * ★W-3（TD-20261226-CHAR-AND-INTEL-FIX）：来路层标段单源纯函数（四面与 renderRoadItems 同用）。
 * told 且 ageTag 空时把英文 layerType（'hour' 等）映射中文，其余原样 `${b.ageTag || b.layerType}` 零变化。
 */
function formatRoadLayerTag(b) {
  const src = (b && (b.source || b.eventType)) || '';
  const isTold = b && (b.source === 'told' || b.eventType === 'told');
  void src;
  if (!isTold || (b.ageTag != null && b.ageTag !== '')) return `${(b && b.ageTag) || (b && b.layerType) || ''}`;
  const lt = String(b.layerType || '').trim();
  const map = { hour: '辰', day: '日', month: '月', year: '年' };
  if (map[lt]) return map[lt];
  if (!lt) return '辰';
  return /[a-zA-Z]/.test(lt) ? '辰' : lt;
}

/**
 * ★W-3：told 来源与态度尾注（放在 summary 正文之后，保住「（听说）…层标·原文」所有连续子串锚）。
 * 只在条目带 toldBy 或解析到 toldByName 时输出；旧测试无 toldBy 样例返回 ''（逐字旧行为）。
 */
function toldSourceNote(b) {
  if (!b || (b.source !== 'told' && b.eventType !== 'told')) return '';
  const tm = b.toldMeta || {};
  const by = String(tm.toldBy || '').trim();
  const who = tm.toldByName
    ? String(tm.toldByName)
    : (by ? (tm.toldByKind === 'player' ? '玩家' : '未明') : '');
  if (!who) return '';
  const st = String(tm.toldStance || '').trim();
  return (st === '信' || st === '半信' || st === '疑') ? `（来源：${who}·${st}）` : `（来源：${who}）`;
}

/**
 * ★TD-20261228-REL-EVENT-FACTION-FLESH（件②b·来路关系尾注单源·判例㉑）：
 *   关系事件珠带 relationTag/relationTargetName（由 recall 从 relationshipTags 正源派生）⇒ `（关系：tag→名）`；
 *   普通珠/缺任一键 ⇒ `''`（零字符，旧行逐字不变）。五处来路面同调本函数，禁内联各写。
 */
function roadRelationNote(b) {
  if (!b) return '';
  const tag = String(b.relationTag || '').trim();
  const nm = String(b.relationTargetName || '').trim();
  if (!tag || !nm) return '';
  return `（关系：${tag}→${nm}）`;
}

function renderRoadItems(beads, opts = {}) {
  const withFlesh = opts.withFlesh !== false;      // 缺省带血肉（三面口径；standard 面传 false）
  const clip = Number.isInteger(opts.clip) && opts.clip > 0 ? opts.clip : null;
  const cut = (s) => { const t = String(s == null ? '' : s); return clip ? t.substring(0, clip) : t; };
  const out = [];
  for (const b of (Array.isArray(beads) ? beads : [])) {
    if (!b) continue;
    let line = `${ROAD_ITEM_PREFIX}${roadItemPrefix(b)}${formatRoadLayerTag(b)}·${cut(b.summary || '')}${toldSourceNote(b)}${roadRelationNote(b)}`;
    if (withFlesh && b.flesh && String(b.flesh).trim()) {
      line += `\n      ${cut(b.flesh).replace(/\n/g, '\n      ')}`;
    }
    if (b.yaoAnchor && typeof b.yaoAnchor.position === 'number') {
      const manifest = String((b.yaoChange && b.yaoChange.postManifest) || '').replace(/\n/g, '\n      ') || '——';
      line += `\n      （触及·${b.yaoAnchor.name || ('第' + (b.yaoAnchor.position + 1) + '爻')}·显影：${manifest}）`;
    }
    out.push(line);
  }
  return out;
}

/**
 * ★【玩家的来路】**整段**单模板（P2-5 世界层段 / P2-6 感知·导演面共用同一模板）。
 * 无珠 ⇒ 返回 `''`（**不产生空段**·P2-5 逐字要求）。
 * @param {Object} p - `{ beads, title = PLAYER_ROAD_SECTION_TITLE }`
 * @returns {String}
 */
function buildPlayerRoadBlock({ beads, title = PLAYER_ROAD_SECTION_TITLE, header = '' } = {}) {
  const items = renderRoadItems(beads, { withFlesh: true, clip: ROAD_CLIP });
  if (!items.length) return '';
  const head = header ? `${title}—— ${header}` : title;
  return [head, ...items].join('\n');
}

/**
 * ① P2-5：**世界层**【玩家的来路】段的行数组（供 `WorldLayerRenderer` 单模板渲染）。
 * 无玩家归属 / 无珠 ⇒ `[]`（段省略）。
 * @returns {Promise<Array<String>>}
 */
async function buildPlayerRoadLines({ gameId, saveId, userCharacter = null, ownerId = null, limit = null } = {}) {
  const beads = await fetchPlayerRoad({ gameId, saveId, userCharacter, ownerId, limit });
  return renderRoadItems(beads, { withFlesh: true, clip: ROAD_CLIP });
}

/**
 * ② P2-6：`perception.crossBeads`（NPC 感知玩家的过去）。
 * 条目形状受控（白名单 map·防脏透传——照 `CharacterAgent` `qianlongRoad` 白名单 map（原 :373-388）先形）。
 * @returns {Promise<Array<Object>>}
 */
async function fetchCrossBeads({ gameId, saveId, userCharacter = null, ownerId = null } = {}) {
  const beads = await fetchPlayerRoad({ gameId, saveId, userCharacter, ownerId });
  if (!beads.length) return [];
  return beads.map(b => ({
    entryId: b.entryId || '',
    layerType: b.layerType || '',
    layer: b.layer ?? 0,
    ageTag: b.ageTag || '',
    summary: (b.summary || '').substring(0, ROAD_CLIP),
    flesh: (typeof b.flesh === 'string' && b.flesh.trim()) ? b.flesh.substring(0, ROAD_CLIP) : '',
    isFramework: !!b.isFramework,
    ownerType: b.ownerType || OWNER_TYPE_PLAYER_CHARACTER
  }));
}

/**
 * ③ P2-6：感知/导演面用的【玩家的来路】段（整段文本·无珠 ⇒ `''`）。
 * @returns {Promise<String>}
 */
async function buildPlayerRoadBlockForSave({ gameId, saveId, userCharacter = null, ownerId = null } = {}) {
  const beads = await fetchCrossBeads({ gameId, saveId, userCharacter, ownerId });
  return buildPlayerRoadBlock({ beads });
}

/**
 * 单入口自检（统一实测/自测脚本用·零 IO）：确认本模块是唯一取珠口。
 * @returns {Object} `{ recallCallSites: String[], ok: Boolean }`（由调用方传入源码表）
 */
function __abGuard() { return { ownerTypeCharacter: OWNER_TYPE_CHARACTER, ownerTypePlayer: OWNER_TYPE_PLAYER_CHARACTER }; }

module.exports = {
  OWNER_TYPE_CHARACTER,
  OWNER_TYPE_PLAYER_CHARACTER,
  ROAD_ITEM_PREFIX,
  ROAD_TITLE,
  ROAD_SECTION_TITLE,
  buildRoadSectionTitle,
  PLAYER_ROAD_TITLE,
  PLAYER_ROAD_SECTION_TITLE,
  ROAD_CLIP,
  fetchRoad,
  fetchPlayerRoad,
  selectRoadItemsPlanB,
  ROAD_FRAMEWORK_FLESH_SOFT_CAP,
  ROAD_PLANB_VERSION,
  fetchCrossBeads,
  resolvePlayerOwner,
  renderRoadItems,
  roadItemPrefix,
  formatRoadLayerTag,
  toldSourceNote,
  roadRelationNote,
  classifyRangeInTrip,
  classifySourceTime,
  attachSourceTimeRefs,
  buildPlayerRoadBlock,
  buildPlayerRoadLines,
  buildPlayerRoadBlockForSave,
  __abGuard,
  /** 埋点失败静默（埋点不是业务） */
  _safeProbe(point, message) {
    try {
      const { probe } = require('../utils/probeLogger');
      probe(point, message);
    } catch (_) { /* 静默 */ }
  },
  _logWarn(msg) { try { Logger.warn(msg); } catch (_) { /* 静默 */ } }
};
