/**
 * narrativeLedger — ★D 批 B-1/B-2 · ⑤叙事账本 **唯一写口**（`data.orchestration.journeys[]` + 三哨点）
 *
 * ## 判据根（E-H1~E-H5 已定音）
 *   · **不新开第二本账**：账本 = 既有 `save.data.orchestration`，只扩一格 `journeys[]`（`Mixed`，R-3）。
 *   · **一程一条**（`journeyId = 移动珠 entryId`），内含 `beats[]`（E-H2）。
 *   · **鼓点只记结构**（相位/爻变/人数），**正文留珠**（E-H3/E5）——本模块**不写** `segments[].text`。
 *   · **旧程不回填**（E-H4/E6）：读侧缺字段 ⇒ 空数组、不写库、不报错。
 *
 * ## ★R-1：定向原子更新（禁止整账 `$set`）
 *   旧写口是「findById 读 → 内存改 → `$set: {'data.orchestration': ledger}` 整账 + 无乐观锁」。
 *   S-每息 一旦挂进来就是"每请求一写" ⇒ 必须改成**定向原子更新**：
 *     · S-开程：`$push` 单条（`$each + $slice:-CAP`，filter 带 `journeys.journeyId != id` ⇒ 幂等）
 *     · S-每息：`$set: {'…journeys.$[j].beats': merged}` + `arrayFilters`（只改这一条 journey）
 *     · S-封程：`$set` 该条 journey 的**子字段**（`$[j]`），continuity 只 `$set` 一格
 *   ⇒ 本模块是**全仓唯一**写 `data.orchestration.journeys` 的地方（E4）。
 *
 * ## ★R-2：三哨点覆盖面（四条通道 · ★P2b 订正计数 = 超集）
 *   · S-开程 **3 处**：`openMovementBead` 真正新建成功点后 + `createCompanionMovement` 落珠后（封珠前）
 *     + `_sealMovementBead` 的**兜底 upsert**（老珠/异常路径没建过程时补一条，幂等）。
 *     `open` 的幂等早退/并发命中**不建程**。
 *   · S-每息 **4 处**：`advanceMovementBead` 落段成功出口 + `openMovementBead` 开程那一拍
 *     + `createCompanionMovement`（按 segments 批量，覆盖一次生成通道）+ `_sealMovementBead` 按 `segments[]`
 *     批量补（按 `index` 幂等）。
 *   · S-封程 **1 处**：`_sealMovementBead` 派生完成后（`out.handoff` 已在手，不二次查库）。
 *   ★覆盖为**超集**（含 create 通道 beats 与 seal 兜底 startJourney），非漏挂。
 *
 * ## ★R-5/R-6：summary 先规则兜底（AI 另批）；写侧封顶 400 程（先到先滚）
 * @module narrativeLedger
 */

'use strict';

const Logger = require('../utils/logger');

const JOURNEYS_PATH = 'data.orchestration.journeys';
const CONTINUITY_LAST_JOURNEY_PATH = 'data.orchestration.continuity.lastJourney';
/** ★R-6：写侧封顶（一程 ≈1.4KB ⇒ 400 程 ≈0.56MB；读侧不裁） */
const JOURNEY_CAP = 400;
/** beat 允许的键（E5：只有结构，没有正文） */
const BEAT_KEYS = Object.freeze(['index', 'phase', 'yaoTriggered', 'speakerCount']);
/** journey 允许的键（E5：无 segments/正文） */
const JOURNEY_KEYS = Object.freeze([
  'journeyId', 'ownerType', 'ownerId', 'fromScene', 'toScene',
  'plannedBreaths', 'actualBreaths', 'pathHexagram',
  'phasesSeen', 'beats', 'startedAtChen', 'closedAtChen',
  'summary', 'handoff', 'status', 'trigger', 'createdAt', 'closedAt'
]);

function _probe(point, msg) {
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') probe(point, msg);
  } catch (_) { /* 埋点静默 */ }
}

function _saveTail(saveId) { return String(saveId || '').slice(-8); }

function chenOfOrNull(gameTime) {
  if (!gameTime || typeof gameTime !== 'object') return null;
  try {
    const c = require('./pendingState').chenOf(gameTime);
    return c == null ? null : Number(c);
  } catch (_) { return null; }
}

/** 场景 id → 末段（`dahuang/…/shanmen` → `shanmen`）；不改任何 id 权威，仅作摘要显示 */
function sceneLeaf(sceneId) {
  const s = String(sceneId || '');
  const parts = s.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

/** 人数口径（与 `movementMeta.participants` 同源）：parts 里非旁白的发言者数 */
function countSpeakers(parts) {
  if (!Array.isArray(parts)) return 0;
  let n = 0;
  for (const p of parts) {
    if (!p || typeof p !== 'object') continue;
    const isNarrator = p.speakerId == null && (p.speakerName === '旁白' || p.speakerName === '');
    if (!isNarrator) n += 1;
  }
  return n;
}

/**
 * ★S-每息 纯函数：段数组 → beats[]（只记结构；`hexagram` 按 R-4 不进 beats）。
 * `phase` 直接用段上的值（= `BreathController.determinePhase` 的输出，**不重算**，E2）。
 */
function buildBeats(segments) {
  const list = Array.isArray(segments) ? segments : [];
  const out = [];
  list.forEach((seg, idx) => {
    if (!seg || typeof seg !== 'object') return;
    const raw = Number(seg.breathIndex);
    const index = Number.isFinite(raw) && raw > 0 ? raw : idx + 1;
    out.push({
      index,
      phase: seg.phase == null ? null : String(seg.phase),
      yaoTriggered: !!(seg.yaoTrigger && seg.yaoTrigger.triggered),
      speakerCount: countSpeakers(seg.parts)
    });
  });
  // 按 index 去重（同段重复出现只留第一条）并升序
  const byIndex = new Map();
  for (const b of out) if (!byIndex.has(b.index)) byIndex.set(b.index, b);
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

/** 相位链（去重、保序）——E3 的 `phasesSeen` */
function phasesSeenOf(beats) {
  const seen = [];
  for (const b of Array.isArray(beats) ? beats : []) {
    const ph = b && b.phase;
    if (ph && !seen.includes(ph)) seen.push(ph);
  }
  return seen;
}

/** ★R-5：summary 规则兜底（不含正文；AI 生成另批） */
function buildJourneySummary({ fromScene, toScene, handoff = null, actualBreaths, plannedBreaths, phasesSeen, companionCount } = {}) {
  // ★A-13 补（F-19·雷 2026-10-25「prompt 里不许出现英文 sceneId」）：
  //   中文名优先 handoff.fromSceneName/toSceneName；缺则固定词「出发地/目的地」；
  //   严禁 sceneLeaf(英文 id) 进 summary（旧实现 = 自yeweixuan至chasi）。
  //   写入侧：只改新写入的 summary，不回填历史；其余格式（共X息/相位/同行N人）不变。
  const h = handoff && typeof handoff === 'object' ? handoff : null;
  const from = String((h && h.fromSceneName) || '').trim() || '出发地';
  const to = String((h && h.toSceneName) || '').trim() || '目的地';
  const actual = Math.max(0, Number(actualBreaths) || 0);
  const planned = Math.max(0, Number(plannedBreaths) || 0);
  const phases = Array.isArray(phasesSeen) && phasesSeen.length
    ? phasesSeen.map((p) => PHASE_CN[String(p)] || String(p)).join('→')
    : '未记';
  const n = Math.max(0, Number(companionCount) || 0);
  return `自${from}至${to}，共${actual}${planned ? '/' + planned : ''}息；相位：${phases}；同行${n}人`;
}

/**
 * ★TD-20261026-V2（M1）· 纯函数：移动珠「点题」一行（规则兜底·零 AI·零延迟）。
 *
 * 形如：`从「野味轩」前往「茶肆」（5/5息，同行1人）·途中有人说话`
 *
 * ★为什么用「前往」而不是令文 §二 示例的「到」：
 *   旧消费方 `recallByTimeWindow._movementRouteTitle`（`:180`）用 `/^从\s*(.+?)\s*前往\s*(.+)$/`
 *   从 summary 解析 A→B；若改「到」则该解析恒失败 ⇒ 召回标题全部退化成「途中」（Q-C 刚收口的面）。
 *   ⇒ 本函数取「前往」：**语义仍是"从…到…"，且 `^从 .+ 前往 .+` 仍匹配**（令文 §三 M2 兼容红线 / §四 P-3）。
 *
 * ★规则（全部只取既有内容，不引入新事实）：
 *   起止：`handoff.fromSceneName → toSceneName`（中文名优先；缺/含英文 sceneId ⇒ 固定词「出发地/目的地」）
 *   息数：`actual/planned`（planned 缺 ⇒ 只写 actual）
 *   同行：`participants.length - 1`（>0 才写）
 *   尾巴（按优先级取**一条**）：①有台词 ⇒「途中有人说话」②有爻变 ⇒「途中爻变N次」③有玩家输入 ⇒「途中有对话」④都没有 ⇒ **不写**
 *   ★总长 ≤40 字；超长 ⇒ **整段略去尾巴**（先保结构位，不切半句）
 *   ★严禁英文 sceneId（`会典 80 §八.11`）
 *
 * @param {{handoff?:Object|null, actualBreaths?:number, plannedBreaths?:number,
 *          hasDialogue?:boolean, yaoTriggerCount?:number, hasPlayerInput?:boolean}} [p]
 * @returns {string}
 */
// ★V2fix（缺口2·2026-10-26）：相位枚举→中文的**唯一映射**（`buildJourneySummary` 写侧与
//   `buildLastJourneyLines` 读侧共用；禁两处各写——会典 85 同一语义单点实现）。未知相位原样。
const PHASE_CN = Object.freeze({ departure: '启程', journey: '途中', arrival: '抵达' });

const MOVEMENT_POINT_MAX = 40;
const MOVEMENT_POINT_FALLBACK_FROM = '出发地';
const MOVEMENT_POINT_FALLBACK_TO = '目的地';

function _pointName(raw, fallback) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return fallback;
  // ★严禁英文 sceneId：含 4+ 连小写字母即判为 id（中文名不会是这种形态）
  if (/[a-z]{4,}/.test(s)) return fallback;
  return s;
}

function buildMovementPointLine({
  handoff = null,
  actualBreaths = 0,
  plannedBreaths = 0,
  hasDialogue = false,
  yaoTriggerCount = 0,
  hasPlayerInput = false
} = {}) {
  const h = handoff && typeof handoff === 'object' ? handoff : null;
  const from = _pointName(h && h.fromSceneName, MOVEMENT_POINT_FALLBACK_FROM);
  const to = _pointName(h && h.toSceneName, MOVEMENT_POINT_FALLBACK_TO);
  const actual = Math.max(0, Number(actualBreaths) || 0);
  const planned = Math.max(0, Number(plannedBreaths) || 0);
  let N = 0;
  if (h && Array.isArray(h.participants) && h.participants.length > 0) N = h.participants.length - 1;
  else if (h && Array.isArray(h.characterBeadIds)) N = h.characterBeadIds.length;
  if (!(N > 0)) N = 0;

  const core = '从「' + from + '」前往「' + to + '」（' + actual
    + (planned ? '/' + planned : '') + '息'
    + (N > 0 ? '，同行' + N + '人' : '') + '）';

  const yao = Math.max(0, Number(yaoTriggerCount) || 0);
  let tail = '';
  if (hasDialogue === true) tail = '途中有人说话';
  else if (yao > 0) tail = '途中爻变' + yao + '次';
  else if (hasPlayerInput === true) tail = '途中有对话';

  const full = tail ? core + '·' + tail : core;
  if (full.length <= MOVEMENT_POINT_MAX) return full;
  // ★超长 ⇒ 整段略去尾巴（不切半句）；core 本身超长也照发（结构位优先）
  return core;
}

/**
 * ★TD-20261026-V2（M1 配套）· 纯函数：从 `segments[]` 取"语义尾巴"所需的两个事实。
 *
 * 为什么单独成函数：`movementBeadEngine`（流动态写入）与 `playerMovementBeadService`（封珠收口）
 *   都要判"有没有台词 / 几次爻变"——**同一语义只许一处实现**（判例㉑）。
 *
 * 台词判据（与 `buildBeats.countSpeakers` 同族口径）：段上有 `parts[]` 且存在**非旁白**发言者；
 *   退化判据（旧段无 parts）：正文出现 `**角色名**：` 标注。
 * 爻变判据：段上 `yaoTrigger.triggered === true` 的段数。
 *
 * @param {Array<Object>} segments
 * @returns {{hasDialogue:boolean, yaoTriggerCount:number}}
 */
function movementPointFacts(segments) {
  const list = Array.isArray(segments) ? segments : [];
  let hasDialogue = false;
  let yaoTriggerCount = 0;
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    if (s.yaoTrigger && s.yaoTrigger.triggered === true) yaoTriggerCount += 1;
    if (hasDialogue) continue;
    const parts = Array.isArray(s.parts) ? s.parts : null;
    if (parts) {
      hasDialogue = parts.some(p => {
        if (!p || typeof p !== 'object') return false;
        const who = String(p.speakerName || p.name || '');
        const type = String(p.type || '');
        return !!who && who !== '旁白' && type !== '旁白' && type !== 'narration';
      });
    } else {
      const text = String(s.text || '');
      hasDialogue = /\*\*[^*\n]{1,20}\*\*\s*[：:]/.test(text);
    }
  }
  return { hasDialogue, yaoTriggerCount };
}

/**
 * 只保留 handoff（QiPacket）允许进账本的键 —— ★P2b（P3 M-2/E5）：
 *   QiPacket 里 `pendingUtterance` 含**玩家末拍原话**（正文）⇒ **不写进账本**；
 *   其余结构键（from/to/names/participants/characterBeadIds/endedAt/lastDialogueBeadId/mood/residualQi/trigger）
 *   都是结构、不是正文 ⇒ 按原形保留（**不改 QiPacket 形状**，只做写侧白名单）。
 */
const HANDOFF_KEYS = Object.freeze([
  'playerBeadId', 'sharedMovementBeadId', 'fromScene', 'toScene',
  'fromSceneName', 'toSceneName', 'participants', 'characterBeadIds',
  'endedAt', 'lastDialogueBeadId', 'mood', 'residualQi', 'trigger'
]);

function pickHandoffFields(handoff) {
  if (!handoff || typeof handoff !== 'object') return null;
  const out = {};
  for (const k of HANDOFF_KEYS) if (handoff[k] !== undefined) out[k] = handoff[k];
  return Object.keys(out).length ? out : null;
}

/** 只保留 journey 允许的键（E5：防止调用方顺手塞正文） */
function pickJourneyFields(src) {
  const out = {};
  for (const k of JOURNEY_KEYS) if (src && src[k] !== undefined) out[k] = src[k];
  return out;
}

async function _userSaveModel() {
  const models = require('../models');
  return models.UserSave;
}

/**
 * 读全部程（只读；旧档缺字段 ⇒ `[]`，E6 不回填）。
 * @returns {Promise<Array>}
 */
async function readJourneys({ saveId, limit = null } = {}) {
  if (!saveId) return [];
  try {
    const UserSave = await _userSaveModel();
    const doc = await UserSave.findById(saveId).select(JOURNEYS_PATH).lean();
    const arr = doc?.data?.orchestration?.journeys;
    const list = Array.isArray(arr) ? arr : [];
    return limit != null && Number(limit) > 0 ? list.slice(-Number(limit)) : list;
  } catch (e) {
    Logger.warn('[NarrativeLedger] 读 journeys 失败（按无程降级）:', e.message);
    return [];
  }
}

/**
 * 最近一程（B-3 用；无程 ⇒ null）。
 * ★A-13 补（F-21·雷 2026-10-25）：默认只取已封闭的程（status !== 'open'）——
 *   移动途中当前这一程还 open（无 handoff），旧实现会把"当前程"当"上一程"，
 *   导致 buildJourneyOriginLine 退兜底「同行一程（departure→journey）」。
 *   includeOpen: true 仅供需要当前程的调用方（显式开关；默认语义不变）。
 * ★不改 readJourneys() 的语义（本函数只在其结果上过滤）。
 */
async function readLastJourney({ saveId, includeOpen = false } = {}) {
  const list = await readJourneys({ saveId });
  const pool = includeOpen ? list : list.filter((j) => j && j.status !== 'open');
  return pool.length ? pool[pool.length - 1] : null;
}

/** 读单程（内部；用于 beats 合并的幂等判据） */
async function _readJourney({ saveId, journeyId } = {}) {
  if (!saveId || !journeyId) return null;
  try {
    const UserSave = await _userSaveModel();
    const doc = await UserSave.findOne(
      { _id: saveId, [`${JOURNEYS_PATH}.journeyId`]: String(journeyId) },
      { [`${JOURNEYS_PATH}.$`]: 1 }
    ).lean();
    const arr = doc?.data?.orchestration?.journeys;
    const hit = Array.isArray(arr) ? arr.find((j) => String(j && j.journeyId) === String(journeyId)) : null;
    return hit || null;
  } catch (e) {
    Logger.warn('[NarrativeLedger] 读单程失败（按不存在降级）:', e.message);
    return null;
  }
}

/**
 * ★S-开程（幂等）：`$push` 一条（filter 带 `journeys.journeyId != id` ⇒ 重投不重复建）。
 * @returns {Promise<boolean>} true = 本次真的新增
 */
async function startJourney({ saveId, journey } = {}) {
  if (!saveId || !journey || !journey.journeyId) return false;
  const jid = String(journey.journeyId);
  try {
    const UserSave = await _userSaveModel();
    const doc = pickJourneyFields({
      ...journey,
      journeyId: jid,
      status: journey.status || 'open',
      phasesSeen: Array.isArray(journey.phasesSeen) ? journey.phasesSeen : [],
      beats: Array.isArray(journey.beats) ? journey.beats : [],
      createdAt: journey.createdAt || new Date().toISOString()
    });
    const res = await UserSave.updateOne(
      { _id: saveId, [`${JOURNEYS_PATH}.journeyId`]: { $ne: jid } },
      { $push: { [JOURNEYS_PATH]: { $each: [doc], $slice: -JOURNEY_CAP } } }
    );
    const recorded = Number(res?.matchedCount ?? res?.n ?? 0) > 0;
    if (recorded) _probe('ledger-journey-open', `程=${jid} 档=${_saveTail(saveId)} 路线=${doc.fromScene || '-'}→${doc.toScene || '-'}`);
    return recorded;
  } catch (e) {
    Logger.warn('[NarrativeLedger] S-开程 写入失败（不阻断移动）:', e.message);
    return false;
  }
}

/**
 * ★S-每息（幂等）：按 `index` 去重后 `$set` **单条 journey 的 beats**（arrayFilters）。
 * @returns {Promise<{appended:number, deduped:boolean, missingJourney:boolean}>}
 */
async function appendBeats({ saveId, journeyId, beats } = {}) {
  if (!saveId || !journeyId) return { appended: 0, deduped: false, missingJourney: true };
  const incoming = (Array.isArray(beats) ? beats : [])
    .filter((b) => b && Number.isFinite(Number(b.index)))
    .map((b) => ({ index: Number(b.index), phase: b.phase == null ? null : String(b.phase), yaoTriggered: !!b.yaoTriggered, speakerCount: Number(b.speakerCount) || 0 }));
  if (!incoming.length) return { appended: 0, deduped: true, missingJourney: false };
  const jid = String(journeyId);
  try {
    const current = await _readJourney({ saveId, journeyId: jid });
    if (!current) return { appended: 0, deduped: false, missingJourney: true };
    const existing = Array.isArray(current.beats) ? current.beats : [];
    const have = new Set(existing.map((b) => Number(b && b.index)));
    const add = [];
    for (const b of incoming) {
      if (have.has(b.index)) continue;
      have.add(b.index);
      add.push(b);
    }
    if (!add.length) return { appended: 0, deduped: true, missingJourney: false };
    const merged = [...existing, ...add].sort((a, b) => Number(a.index) - Number(b.index));
    const UserSave = await _userSaveModel();
    const res = await UserSave.updateOne(
      { _id: saveId, [`${JOURNEYS_PATH}.journeyId`]: jid },
      { $set: { [`${JOURNEYS_PATH}.$[j].beats`]: merged, [`${JOURNEYS_PATH}.$[j].phasesSeen`]: phasesSeenOf(merged) } },
      { arrayFilters: [{ 'j.journeyId': jid }] }
    );
    const ok = Number(res?.matchedCount ?? res?.n ?? 0) > 0;
    if (ok) _probe('ledger-journey-beat', `程=${jid} 增=${add.length} 共=${merged.length} 档=${_saveTail(saveId)}`);
    return { appended: ok ? add.length : 0, deduped: false, missingJourney: false };
  } catch (e) {
    Logger.warn('[NarrativeLedger] S-每息 写入失败（不阻断移动）:', e.message);
    return { appended: 0, deduped: false, missingJourney: true };
  }
}

/**
 * ★S-封程（定向改单条 journey 的子字段 + continuity 一格）；不整账 `$set`。
 * @returns {Promise<boolean>}
 */
async function closeJourney({ saveId, journeyId, patch } = {}) {
  if (!saveId || !journeyId) return false;
  const jid = String(journeyId);
  try {
    const p = pickJourneyFields({ ...(patch || {}), journeyId: jid, status: 'closed' });
    delete p.journeyId;
    // ★P2b（P3 M-2）：handoff 只留结构键（`pendingUtterance`=玩家原话 ⇒ 不进账本）
    if ('handoff' in p) p.handoff = pickHandoffFields(p.handoff);
    const $set = {};
    for (const [k, v] of Object.entries(p)) $set[`${JOURNEYS_PATH}.$[j].${k}`] = v;
    $set['data.orchestration.continuity.lastJourney'] = {
      journeyId: jid,
      fromScene: p.fromScene || null,
      toScene: p.toScene || null,
      actualBreaths: p.actualBreaths == null ? null : p.actualBreaths,
      closedAtChen: p.closedAtChen == null ? null : p.closedAtChen,
      summary: p.summary || ''
    };
    const UserSave = await _userSaveModel();
    const res = await UserSave.updateOne(
      { _id: saveId, [`${JOURNEYS_PATH}.journeyId`]: jid },
      { $set },
      { arrayFilters: [{ 'j.journeyId': jid }] }
    );
    const ok = Number(res?.matchedCount ?? res?.n ?? 0) > 0;
    if (ok) _probe('ledger-journey-close', `程=${jid} 息=${p.actualBreaths == null ? '-' : p.actualBreaths} 相位=${(p.phasesSeen || []).join('>') || '-'} 档=${_saveTail(saveId)}`);
    return ok;
  } catch (e) {
    Logger.warn('[NarrativeLedger] S-封程 写入失败（不阻断移动）:', e.message);
    return false;
  }
}

/**
 * ★F-6（M1·2026-10-25）· **往程召回读口**：取与指定场景相关的**已封闭**程（双向命中）。
 *
 * @param {{saveId?:string, sceneId?:string, limit?:number}} [p]
 * @returns {Promise<Array<Object>>} 只回**结构**（不含 summary/beats/正文）；无档/无 sceneId ⇒ []
 */
async function readJourneysForScene({ saveId, sceneId, limit = 3 } = {}) {
  if (!saveId || !sceneId) return [];
  const list = await readJourneys({ saveId });
  const target = String(sceneId);
  const hit = list.filter((j) => j && j.status !== 'open'
    && (String(j.toScene) === target || String(j.fromScene) === target));
  const t = (j) => {
    const cl = Date.parse(j.closedAt || '');
    if (!Number.isNaN(cl)) return cl;
    const cr = Date.parse(j.createdAt || '');
    return Number.isNaN(cr) ? 0 : cr;
  };
  const max = Math.max(1, Number(limit) || 3);
  return hit.sort((a, b) => t(b) - t(a)).slice(0, max).map((j) => {
    const h = j.handoff && typeof j.handoff === 'object' ? j.handoff : null;
    // ★只回结构（禁止正文/摘要进召回通道）
    return {
      journeyId: j.journeyId,
      fromScene: j.fromScene,
      toScene: j.toScene,
      fromSceneName: (h && h.fromSceneName) || '',
      toSceneName: (h && h.toSceneName) || '',
      actualBreaths: Math.max(0, Number(j.actualBreaths) || 0),
      plannedBreaths: Math.max(0, Number(j.plannedBreaths) || 0),
      phasesSeen: Array.isArray(j.phasesSeen) ? j.phasesSeen.filter(Boolean) : [],
      participants: Array.isArray(h && h.participants) ? (h.participants || []) : [],
      characterBeadIds: Array.isArray(h && h.characterBeadIds) ? (h.characterBeadIds || []) : [],
      closedAt: j.closedAt || null
    };
  });
}

/** 相位枚举 → 中文（不知名枚举原样；M2 若需相位时用） */
const RECALL_PHASE_TEXT = Object.freeze({ departure: '启程', journey: '途中', arrival: '抵达' });

/**
 * ★F-6（M2）· 纯函数：往程召回行（≤2 行、≤100 字；整行略去不切半句；空/无效 ⇒ []）。
 *   行形如：`往程：从「野味轩」到「茶肆」（5息，同行1人）`
 *   ★中文名优先 handoff.fromSceneName/toSceneName；缺则固定词「出发地/目的地」——**严禁英文 sceneId**。
 *   ★不取 summary/正文；不取 pendingUtterance。
 * @param {Array<Object>} journeys readJourneysForScene 的返回（或同形结构）
 * @param {{maxLines?:number, maxChars?:number, excludeJourneyId?:string|null}} [opts]
 * @returns {Array<string>}
 */
function buildRecallLines(journeys, opts = {}) {
  const maxLines = Math.max(1, Number(opts.maxLines) || 2);
  const maxChars = Math.max(1, Number(opts.maxChars) || 100);
  const excludeId = opts.excludeJourneyId ? String(opts.excludeJourneyId) : null;
  const out = [];
  let used = 0;
  for (const j of Array.isArray(journeys) ? journeys : []) {
    if (!j || typeof j !== 'object') continue;
    if (excludeId && String(j.journeyId) === excludeId) continue;   // ★不与【上一程】重复
    const from = String(j.fromSceneName || '').trim() || '出发地';
    const to = String(j.toSceneName || '').trim() || '目的地';
    const actual = Math.max(0, Number(j.actualBreaths) || 0);
    const planned = Math.max(0, Number(j.plannedBreaths) || 0);
    const N = Array.isArray(j.participants) && j.participants.length > 0
      ? j.participants.length - 1
      : (Array.isArray(j.characterBeadIds) ? j.characterBeadIds.length : 0);
    const line = '往程：从「' + from + '」到「' + to + '」（' + actual
      + (planned ? '/' + planned : '') + '息' + (N > 0 ? '，同行' + N + '人' : '') + '）';
    if (line.length > maxChars) continue;                    // ★整行略去，不切半句
    if (out.length >= maxLines) break;
    if (used + line.length > maxChars) continue;
    out.push(line);
    used += line.length;
  }
  return out;
}

/**
 * ★F-6（M2 小件）· 把【往程】段接在旧事段文本之后（纯函数、永不抛）。
 *   无行 ⇒ 原样返回（零 token；不产生空段）。
 */
function appendRecallSection(text, journeys, opts = {}) {
  try {
    const lines = buildRecallLines(journeys, opts);
    if (!lines.length) return text || '';
    const head = '【往程】—— 你在这个地方走过的路（结构，不是正文）';
    return (text ? String(text) + '\n' : '') + head + '\n' + lines.join('\n');
  } catch (_) {
    return text || '';
  }
}

/**
 * ★B-3 纯函数：【上一程】行（≤3 行、≤120 字；无程 ⇒ `[]` 零 token；超预算**整行略去**不切半句）。
 * @param {Object|null} journey `readLastJourney` 的返回
 * @param {{maxLines?:number, maxChars?:number}} [opts]
 * @returns {Array<string>} 不含段头；调用方负责 `【上一程】` 标题与空行
 */
function buildLastJourneyLines(journey, opts = {}) {
  if (!journey || typeof journey !== 'object') return [];
  const maxLines = Number(opts.maxLines) > 0 ? Number(opts.maxLines) : 3;
  const maxChars = Number(opts.maxChars) > 0 ? Number(opts.maxChars) : 120;
  const candidates = [];
  // ★A-13 补（F-20·雷 2026-10-25「prompt 里不许出现英文 sceneId」）：
  //   首行 from/to 中文名优先（handoff.fromSceneName/toSceneName）；缺则固定词「出发地/目的地」；
  //   严禁 sceneLeaf(英文 id) 进 prompt（旧实现 = 上一程：chasi→yeweixuan）。
  const h0 = journey.handoff && typeof journey.handoff === 'object' ? journey.handoff : null;
  const from = String((h0 && h0.fromSceneName) || '').trim() || '出发地';
  const to = String((h0 && h0.toSceneName) || '').trim() || '目的地';
  const actual = Math.max(0, Number(journey.actualBreaths) || 0);
  const planned = Math.max(0, Number(journey.plannedBreaths) || 0);
  // ★A-13 刀一（丁·2026-10-25）：同行人数**并入第一行**（3 行预算硬约束，不新增行）。
  //   N = handoff.participants.length - 1（排除玩家本人）；取不到退 handoff.characterBeadIds.length；
  //   N<=0 ⇒ **括号整段不写**（不写"同行0人"）。
  let companionN = 0;
  {
    const hh = journey.handoff && typeof journey.handoff === 'object' ? journey.handoff : null;
    if (hh) {
      if (Array.isArray(hh.participants) && hh.participants.length > 0) companionN = hh.participants.length - 1;
      else if (Array.isArray(hh.characterBeadIds)) companionN = hh.characterBeadIds.length;
    }
    if (!(companionN > 0)) companionN = 0;
  }
  candidates.push(`上一程：${from}→${to}，${actual}${planned ? '/' + planned : ''}息${companionN > 0 ? `（同行${companionN}人）` : ''}`);
  const phases = Array.isArray(journey.phasesSeen) ? journey.phasesSeen.filter(Boolean) : [];
  // ★会典 80 §八.11（2026-10-25 真机读数）：相位枚举也是英文（`departure→journey→arrival`）——
  //   给 AI 的文本段一律用中文相位名（与 `movementScriptBuilder.PHASE_LABEL` 同词：启程/途中/抵达）；
  //   未知相位（新枚举）原样保留，不猜。
  if (phases.length) {
    candidates.push(`相位：${phases.map((p) => PHASE_CN[String(p)] || String(p)).join('→')}`);
  }
  // ★P2b（P3 M-2 假绿订正）：**真 QiPacket 没有 `summary/reason`**（字段实读见
  //   `playerMovementBeadService._writeJourneyDerived` 的 `out.handoff` 构造）——
  //   旧实现取 `h.summary||h.reason||h.trigger` ⇒ 真实数据恒 undefined ⇒「来路」行永不出。
  //   改取**已有字段**：① `fromSceneName → toSceneName`（"从A到B"）；
  //   ② 名字缺则退 `lastDialogueBeadId`（"承自哪段对话"）；③ 都没有 ⇒ **整行省略**（不编）。
  //   ★**绝不取 `pendingUtterance`**（含玩家末拍原话；账本只记结构，正文归珠）。
  const h = journey.handoff && typeof journey.handoff === 'object' ? journey.handoff : null;
  let handoffText = '';
  if (h) {
    const fromName = String(h.fromSceneName || '').trim();
    const toName = String(h.toSceneName || '').trim();
    if (fromName && toName) handoffText = `从${fromName}到${toName}`;
    else if (fromName) handoffText = `从${fromName}出发`;
    else if (toName) handoffText = `至${toName}`;
    else if (h.lastDialogueBeadId) handoffText = `承自对话 ${String(h.lastDialogueBeadId)}`;
  }
  if (handoffText) candidates.push(`来路：${handoffText}`);

  const lines = [];
  let used = 0;
  for (const line of candidates) {
    if (lines.length >= maxLines) break;
    if (!line || line.length > maxChars) continue;       // ★整行略去，不 substring 切半句
    if (used + line.length > maxChars) continue;
    lines.push(line);
    used += line.length;
  }
  return lines;
}

module.exports = {
  JOURNEYS_PATH,
  JOURNEY_CAP,
  BEAT_KEYS,
  JOURNEY_KEYS,
  buildBeats,
  phasesSeenOf,
  buildJourneySummary,
  // ★TD-20261026-V2（M1）：移动珠点题（规则兜底；M2 在 movementBeadEngine 写入处消费）
  buildMovementPointLine,
  movementPointFacts,
  MOVEMENT_POINT_MAX,
  buildLastJourneyLines,
  readJourneysForScene,
  buildRecallLines,
  appendRecallSection,
  RECALL_PHASE_TEXT,
  countSpeakers,
  sceneLeaf,
  chenOfOrNull,
  pickHandoffFields,
  HANDOFF_KEYS,
  readJourneys,
  readLastJourney,
  startJourney,
  appendBeats,
  closeJourney
};
