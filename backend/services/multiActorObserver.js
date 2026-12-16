/**
 * multiActorObserver — 多体覆盖 + 位置声明 **零行为**观测器
 * （TD-20261126-MULTIACTOR-PROBE · 批0 · F-47/F-49；设计稿 DESIGN-20261126-MULTIACTOR-PROBE §二）
 *
 * ## 定位（只观测，不生产）
 *   现役探针全是「场景级」或「单主对话角色级」，没有按角色记账的覆盖台账：
 *   谁在这一轮在场、有没有行动、投影读没读、claims 解析没解析 —— 全不可回答（本轮 3516：漏覆盖 4/4）。
 *   本模块补的是一条 **独立观测面**：
 *     · `多体-覆盖`：角色 × 轮明细，**恒打含阴性对照**（present 无行动 / 有行动不在场）；
 *     · `多体-注入`：**候选**注入明细（`stage='pre_director'`，按 `roundKey+actorId` 与覆盖行 join；
 *       **actual director use 未接、`directorRendered` 恒 null**——不得读成"已进导演 prompt"）；
 *     · `多体-判定`：每轮一行聚合判红（`expectedMisses` / `negativeControls` /
 *       `missingRows` / `coverageComplete` / `preDirectorInjectionRows`）；
 *       ★`missingRows>0`（在场却无覆盖行）即判红——角色层整体失败/单个 perceive 拒绝落行时，
 *       `expectedMisses` 会因"没有行"而假绿，故漏行判据必须随判定行一起报；
 *     · `位置-声明对账`：传音回信落珠成功时的结构化位置快照（**不解析文案、不阻断**）。
 *
 * ## 零行为纪律（不可商量）
 *   1. **开关关 = 零查询零写盘**：`enabled()` 假 ⇒ 本模块所有入口立即返回，不 require 业务模块、不读库、不落盘。
 *   2. **不重算投影**：只搬运 `CharacterAgent` 既有结果（`perception.currentTrip` /
 *      `_generateThoughts` 的源牌与 claims 计数），**绝不调用 `deriveCurrentTrip`**（防第二生成器）。
 *   3. **不逐人查库**：行动面每轮**一次批量** `ActionQueryService.listByStatus({saveId})`，按 ownerId 归组懒加载。
 *   4. 旁路键 `__multiActorObs` **非枚举**挂在 `sceneLayer` 上，不序列化、不进 Prompt；
 *      `thoughts` 上的观测旁路键由 `CharacterAgent.perceive` **读后即删**，不落 `perception`/珠/Prompt。
 *   5. 所有采集 try/catch 静默；落盘失败静默 —— 探针永远不是故障源。
 *
 * ## 开关语义（TD §二-A4）
 *   - `MULTIACTOR_PROBE` 显式 `'0'` / `'false'` ⇒ `enabled() === false`（零查询零写盘）；
 *   - `NODE_ENV === 'test'`：**默认关**（既有回归零新增查询），显式 `'1'/'true'` 才采集，且**永不写盘**；
 *   - 其余（非测试环境，未显式关闭）⇒ 默认开。
 *
 * ## 落盘 · 长期观测账（TD-20261127-MULTIACTOR-EXPAND §8.1 · 雷 2026-11-27 定）
 *   `backend/logs/multiactor-probes.jsonl`（JSONL，一行一 JSON；目录 mkdir recursive；append 失败静默）。
 *   与现役 `backend/logs/guanwai-probes.log` **不混、不改名、不改语义**（本批并存，不允许替代）。
 *   **本文件自本批起定为长期观测账**（不新起文件）：
 *     · 轮转：落盘前若文件 ≥ `MULTIACTOR_LOG_MAX_BYTES`（默认 8MB）⇒ 旧文件改名 `.1`
 *       （Windows 目标已存在先删；任何失败静默，**不阻断 append**）；
 *     · 目录：`MULTIACTOR_LOG_DIR` 可覆盖（默认 `backend/logs`）；
 *     · 判定行新增**架构挤出缺口码** `gapCodes[]` + `gapCount` / `q8ReadRows` / `q8ParsedRows` /
 *       `crossActorRows`（码表见 `computeGapCodes`；空数组 = 无缺口）。
 *
 * ## 测试接缝（仅供单测，生产不注入）
 *   `_setSink(fn)` / `_setActionReader(fn)` —— 让套件在 `NODE_ENV==='test'`（不写盘）下取行、
 *   在无真库环境注入行动读者；生产默认路径（`_sink/_actionReader === null`）逐字走真实实现。
 *
 * @module services/multiActorObserver
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** 默认日志目录（`MULTIACTOR_LOG_DIR` 可覆盖 —— 测试可指到临时目录做真实落盘/轮转验证） */
const DEFAULT_LOG_DIR = path.join(__dirname, '../logs');
const LOG_BASENAME = 'multiactor-probes.jsonl';
/** 向后兼容出口（既有引用按默认路径读取；运行时真实路径见 `_logFile()`） */
const LOG_FILE = path.join(DEFAULT_LOG_DIR, LOG_BASENAME);

/** 长期账轮转上限（字节）：`MULTIACTOR_LOG_MAX_BYTES` 可覆盖，默认 8MB（令 §8.1） */
const DEFAULT_LOG_MAX_BYTES = 8 * 1024 * 1024;

/** 行动批量读软超时（ms）——观测是旁路，绝不许把主链拖在 DB 尖峰上（照 dialogueService 行动读 400ms 先例放宽） */
const ACTION_READ_TIMEOUT_MS = 800;

/** 进程内轮次自增（`round` / `roundKey` 后缀同源；本地键，不入库、不进 Prompt） */
let _roundSeq = 0;

/** 测试接缝：行接收器（生产 null ⇒ 走真实落盘） */
let _sink = null;
/** 测试接缝：行动读者（生产 null ⇒ 走 `ActionQueryService.listByStatus`） */
let _actionReader = null;

// ─────────────────────────────────────────────────────────────────────────────
// 基础工具
// ─────────────────────────────────────────────────────────────────────────────

function _str(value) {
  return value == null ? '' : String(value);
}

function _numOrNull(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function _isoNow() {
  return new Date().toISOString();
}

/** 真实日志目录：`MULTIACTOR_LOG_DIR` 覆盖优先（绝对化），否则默认 `backend/logs` */
function _logDir() {
  const raw = process.env.MULTIACTOR_LOG_DIR;
  const dir = raw == null ? '' : String(raw).trim();
  return dir ? path.resolve(dir) : DEFAULT_LOG_DIR;
}

/** 真实日志文件路径（长期观测账 `multiactor-probes.jsonl`） */
function _logFile() {
  return path.join(_logDir(), LOG_BASENAME);
}

/** 轮转上限：`MULTIACTOR_LOG_MAX_BYTES` 为正数才生效，否则默认 8MB */
function _maxLogBytes() {
  const n = Number(process.env.MULTIACTOR_LOG_MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_LOG_MAX_BYTES;
}

/**
 * 轮转纯判据（测试直接驱动；文件不存在 ⇒ false，**绝不抛**）
 * @param {String} filePath
 * @param {Number} maxBytes
 * @returns {Boolean}
 */
function _shouldRotate(filePath, maxBytes) {
  try {
    const st = fs.statSync(filePath);
    return Number.isFinite(st.size) && st.size >= maxBytes;
  } catch (_) {
    return false;
  }
}

/**
 * 真实落盘轮转：旧文件 → `.1`（Windows 目标已存在先删）。
 * **任何失败静默返回 false**——轮转不是落盘前置门，绝不能阻断 append、更不能冒泡到业务。
 * @returns {Boolean} 是否真的轮转了
 */
function _rotateIfNeeded(filePath, maxBytes) {
  try {
    if (!_shouldRotate(filePath, maxBytes)) return false;
    const rotated = `${filePath}.1`;
    try { fs.unlinkSync(rotated); } catch (_) { /* 目标不存在/被占用：交给 rename 判失败 */ }
    fs.renameSync(filePath, rotated);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * 开关判定（**唯一口径**，不要在调用点各写一份 env 判断）
 * @returns {Boolean}
 */
function enabled() {
  const raw = process.env.MULTIACTOR_PROBE;
  const flag = raw == null ? '' : String(raw).trim().toLowerCase();
  if (flag === '0' || flag === 'false') return false;
  if (process.env.NODE_ENV === 'test') {
    // 测试环境默认关（不污染既有套件的查询计数/时序）；显式打开才采集，且 _shouldPersist 恒假
    return flag === '1' || flag === 'true';
  }
  return true;
}

/** 是否真写盘（测试环境恒不写 —— 照 `probeLogger` 纪律） */
function _shouldPersist() {
  if (!enabled()) return false;
  return process.env.NODE_ENV !== 'test';
}

/** 落一行（测试接缝优先；其余静默失败） */
function _emit(line) {
  try {
    if (typeof _sink === 'function') {
      _sink(line);
      return;
    }
    if (!_shouldPersist()) return;
    const filePath = _logFile();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    // ★长期观测账轮转：落盘前判上限（默认 8MB），超限 ⇒ 旧文件 `.1`；轮转失败静默、不阻断 append
    _rotateIfNeeded(filePath, _maxLogBytes());
    fs.appendFileSync(filePath, `${JSON.stringify(line)}\n`);
  } catch (_) { /* 落盘失败静默：探针不是业务 */ }
}

/**
 * 单 promise 的软超时包装（不改变底层查询的最终结果处理；超时后调用方只登记降级，不再等）
 * @returns {Promise<{timedOut:Boolean, ok:Boolean, value?:*, error?:*}>}
 */
function _withSoftTimeout(promise, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ timedOut: true, ok: false });
    }, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false, ok: true, value });
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false, ok: false, error });
      }
    );
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 行动面：每轮一次批量只读（懒加载 + 并发去重）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 取本轮行动映射（**每轮 ≤1 次** `listByStatus`；并发安全：共享同一 promise）
 * @param {Object} roundCtx
 * @returns {Promise<Object>} roundCtx（`actionRead` ∈ idle|ok|unavailable|timeout|failed）
 */
async function _readActions(roundCtx) {
  if (!roundCtx) return roundCtx;
  if (roundCtx.actionRead !== 'idle' && roundCtx.actionRead !== 'loading') return roundCtx;
  if (!roundCtx._actionPromise) {
    roundCtx.actionRead = 'loading';
    roundCtx._actionPromise = (async () => {
      try {
        // 无档 ⇒ 无行动可读（不发查询；`listByStatus` 对空 saveId 也直接返回 []）
        if (!roundCtx.saveId) {
          roundCtx.actionsByOwner = new Map();
          roundCtx.actionRead = 'ok';
          return roundCtx;
        }
        let rows;
        if (typeof _actionReader === 'function') {
          const out = await _withSoftTimeout(_actionReader({ saveId: roundCtx.saveId }), ACTION_READ_TIMEOUT_MS);
          if (out.timedOut) {
            roundCtx.actionRead = 'timeout';
            roundCtx.actionReadError = 'action_read_timeout';
            return roundCtx;
          }
          if (!out.ok) throw out.error;
          rows = out.value;
        } else {
          // 与 `CharacterAgent._loadCurrentTrip` 同纪律：无连接不查（防 mongoose buffering 挂住主链）
          const mongoose = require('mongoose');
          if (!mongoose || !mongoose.connection || mongoose.connection.readyState !== 1) {
            roundCtx.actionRead = 'unavailable';
            roundCtx.actionReadError = 'db_not_ready';
            return roundCtx;
          }
          const { ActionQueryService } = require('./actionQueryService');
          const out = await _withSoftTimeout(
            ActionQueryService.listByStatus({ saveId: roundCtx.saveId }), ACTION_READ_TIMEOUT_MS
          );
          if (out.timedOut) {
            roundCtx.actionRead = 'timeout';
            roundCtx.actionReadError = 'action_read_timeout';
            return roundCtx;
          }
          if (!out.ok) throw out.error;
          rows = out.value;
        }
        const byOwner = new Map();
        for (const row of (Array.isArray(rows) ? rows : [])) {
          if (!row || typeof row !== 'object') continue;
          const ownerId = _str(row.ownerId).trim();
          if (!ownerId) continue;
          if (!byOwner.has(ownerId)) byOwner.set(ownerId, []);
          byOwner.get(ownerId).push({
            actionId: _str(row.actionId),
            kind: _str(row.kind),
            status: _str(row.status)
          });
        }
        roundCtx.actionsByOwner = byOwner;
        roundCtx.actionRead = 'ok';
        return roundCtx;
      } catch (err) {
        roundCtx.actionsByOwner = roundCtx.actionsByOwner || new Map();
        roundCtx.actionRead = 'failed';
        roundCtx.actionReadError = err && err.message ? String(err.message) : 'action_read_error';
        return roundCtx;
      }
    })();
  }
  return roundCtx._actionPromise;
}

/** 某角色本轮的 action 摘要（首条 = 排序首条；条数另记 `actionCount`，不在此重算投影） */
function _actionOf(roundCtx, actorId) {
  if (!roundCtx || roundCtx.actionRead !== 'ok' || !roundCtx.actionsByOwner) {
    return { action: null, actionCount: 0 };
  }
  const rows = roundCtx.actionsByOwner.get(_str(actorId)) || [];
  return {
    action: rows.length ? { ...rows[0] } : null,
    actionCount: rows.length
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 投影/源牌/claims 搬运（**只搬运**，不重算）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 投影搬运：`read = 是否真读到 fact`（TD §四-3 阴性对照口径：
 *   在场无行动者必须 `read=false / reason=no_active_action`，不得记成"读过"）。
 * `reason` **不许空**：读到 fact ⇒ `'-'`；未读 ⇒ 既有降级原因或明确枚举 `not_primary`。
 */
function _projectionOf(perception) {
  const p = perception || {};
  const trip = p.currentTrip || null;
  const degradation = p.currentTripDegradation == null ? null : String(p.currentTripDegradation);
  if (trip) {
    return {
      // ★只摘摘要键，不整对象落盘（含 from/to 地名与 window 明细一律不落）
      fact: {
        actionId: _str(trip.actionId),
        phase: _str(trip.phase),
        fromSceneId: _str(trip.fromSceneId),
        toSceneId: _str(trip.toSceneId),
        plannedChen: _numOrNull(trip.plannedChen),
        arriveChen: _numOrNull(trip.arriveChen)
      },
      reason: '-',
      read: true
    };
  }
  return { fact: null, reason: degradation || 'not_primary', read: false };
}

/** 源牌搬运（来自 `_generateThoughts` 同一次 `_buildThoughtSourcePlates` 的旁路摘要） */
function _sourcePlatesOf(thoughtObs) {
  if (!thoughtObs || typeof thoughtObs !== 'object') {
    return { count: 0, ids: [], ownerScoped: null };   // null = 未采集（不是 false）
  }
  return {
    count: Number.isFinite(Number(thoughtObs.platesCount)) ? Number(thoughtObs.platesCount) : 0,
    ids: Array.isArray(thoughtObs.plateIds) ? thoughtObs.plateIds.map(String).slice(0, 32) : [],
    ownerScoped: typeof thoughtObs.ownerScoped === 'boolean' ? thoughtObs.ownerScoped : null
  };
}

/**
 * claims 搬运（Q8 闸结果的只读摘要）
 * ★gate 拒绝原因首版只记 `gate_rejected`（`_gateCurrentTripThoughts` 未改签名/未加旁路，
 *   精确 verdict.reason 在现役 `输出溯源-思考` 针里；见回执「盲区」）。
 */
function _claimsOf(thoughtObs, gateStatus) {
  const rejected = gateStatus === 'reject';
  const accepted = gateStatus === 'pass';
  if (!thoughtObs) {
    const reasons = [];
    if (gateStatus === 'no_thoughts') reasons.push('no_thoughts');
    if (gateStatus === 'reject') reasons.push('gate_rejected');
    return { parsed: false, total: 0, rejected, reasons, accepted };
  }
  return {
    parsed: thoughtObs.parseStatus === 'parsed',
    total: Number.isFinite(Number(thoughtObs.claimsTotal)) ? Number(thoughtObs.claimsTotal) : 0,
    rejected,
    reasons: rejected ? ['gate_rejected'] : [],
    accepted
  };
}

/** 阴性对照判定（仅在行动面真读到时才成立；行动面不可读 ⇒ 不冒充阴性） */
function _isNegativeControl({ present, action, actionRead }) {
  if (actionRead !== 'ok') return false;
  return (present === true && !action) || (present === false && !!action);
}

/**
 * `expectedMisses` 纯函数（判定行同源；测试可直接调用）
 *   = Σ（`present && action≠null && projection.read === false`）
 * ★与 TD §二-A5 一致：在场无行动（action=null）**不计**漏覆盖（那是阴性对照，不是漏）。
 * @param {Array<Object>} rows - `多体-覆盖` 行
 * @returns {Number}
 */
function computeExpectedMisses(rows) {
  return (Array.isArray(rows) ? rows : []).filter(
    (row) => row && row.present === true && row.action != null
      && row.projection && row.projection.read === false
  ).length;
}

// ─────────────────────────────────────────────────────────────────────────────
// 架构挤出缺口码（TD-20261127-MULTIACTOR-EXPAND §8.1 · 长期观测账）
// ─────────────────────────────────────────────────────────────────────────────

/** `projection.reason` 是否"空"（MC-2 判据：负数不得静默） */
function _reasonEmpty(projection) {
  const r = projection ? projection.reason : null;
  return r == null || String(r).trim() === '';
}

/** 私有源牌前缀：action/movement 类源（scene 等公共源可跨人共享，不参与互灌判定） */
const PRIVATE_SOURCE_KINDS = ['currentTripAction', 'currentTripMovement'];

/** 取某行 sourcePlates 里 action/movement 类源 id（`kind:refId`） */
function _privateSourceIdsOf(row) {
  const ids = row && row.sourcePlates && Array.isArray(row.sourcePlates.ids) ? row.sourcePlates.ids : [];
  return ids
    .map((id) => String(id))
    .filter((id) => PRIVATE_SOURCE_KINDS.some((kind) => id.startsWith(`${kind}:`)));
}

/**
 * 跨角色源牌行集合（MC-6 与 `crossActorRows` 同源）：
 *   ① 任一行 `sourcePlates.ownerScoped === false`（自证不属主）；
 *   ② 同一 action/movement 源 id 出现在 ≥2 行（A 的私有源跑进 B 的源牌）——scene 源不计。
 * @returns {Set<Number>} 命中的行下标
 */
function _crossActorRowIndexes(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const flagged = new Set();
  const idOwners = new Map();
  list.forEach((row, idx) => {
    if (!row) return;
    if (row.sourcePlates && row.sourcePlates.ownerScoped === false) flagged.add(idx);
    const unique = new Set(_privateSourceIdsOf(row));
    for (const id of unique) {
      if (!idOwners.has(id)) idOwners.set(id, new Set());
      idOwners.get(id).add(idx);
    }
  });
  for (const [, idxs] of idOwners) {
    if (idxs.size > 1) for (const i of idxs) flagged.add(i);
  }
  return flagged;
}

/** 跨角色互灌行数（判定行字段 `crossActorRows`，与 MC-6 同源） */
function countCrossActorRows(rows) {
  return _crossActorRowIndexes(rows).size;
}

/**
 * ★架构挤出缺口码纯函数（判定行**同源**；单测可直接驱动）
 *
 * 码表（令 §8.1；尽量只按现有行字段可算，不重算投影、不查库）：
 *   - `MC-1_missing_rows`        `meta.missingRows > 0`（在场却无覆盖行）
 *   - `MC-2_silent_no_action`    某行 present=true、action=null、`projection.reason` 空（违反"不许静默"）
 *   - `MC-3_unprojected`         `meta.expectedMisses > 0`（present+action 却未读投影）
 *   - `MC-4_out_of_scope_read`   present=false 且 `projection.read === true`（不在场却读投影 = 越界注入）
 *   - `MC-5_q8_unparsed`         有投影（read=true）但 `claims.parsed !== true`（Q8 该解析未解析）
 *   - `MC-6_cross_actor_sources` `sourcePlates.ownerScoped === false`，或任两行 action/movement 源 id 交集非空
 *   - `I1_chen_order`           计划 > 到达，或 phase∈{arrived,present} 而到达 > nowChen（绝对辰序倒置）
 *   - `I2_present_before_arrival` present=true 但 arriveChen > nowChen（未到先在场）
 *   - `I4_anchor_mismatch`      同一 actionId 出现在多行但 phase/plannedChen/arriveChen 不一致
 *   - `ACTION_READ_<actionRead>` `meta.actionRead` 非 `ok`/`idle`（行动面不可读：unavailable/timeout/failed）
 *
 * @param {Array<Object>} rows - `多体-覆盖` 行（含 synthetic C 形态行）
 * @param {Object} [meta] - 至少含 `{missingRows, expectedMisses, actionRead, nowChen}`；缺省时按行推导
 * @returns {Array<String>} 缺口码（空数组 = 无缺口）
 */
function computeGapCodes(rows, meta = {}) {
  const list = (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row === 'object');
  const m = (meta && typeof meta === 'object') ? meta : {};
  const missingRows = Number.isFinite(Number(m.missingRows)) ? Number(m.missingRows) : 0;
  const expectedMisses = Number.isFinite(Number(m.expectedMisses))
    ? Number(m.expectedMisses)
    : computeExpectedMisses(list);
  const actionRead = _str(m.actionRead).trim();
  const nowChen = _numOrNull(m.nowChen);
  const actionNum = (row, key) => {
    const a = row && row.action;
    const p = row && row.projection && row.projection.fact;
    return _numOrNull(a && a[key] != null ? a[key] : (p ? p[key] : null));
  };
  const actionPhase = (row) => _str((row && row.action && (row.action.status || row.action.phase)) || '');

  const codes = [];
  if (missingRows > 0) codes.push('MC-1_missing_rows');
  if (list.some((row) => row.present === true && row.action == null && _reasonEmpty(row.projection))) {
    codes.push('MC-2_silent_no_action');
  }
  if (expectedMisses > 0) codes.push('MC-3_unprojected');
  if (list.some((row) => row.present === false && row.projection && row.projection.read === true)) {
    codes.push('MC-4_out_of_scope_read');
  }
  if (list.some((row) => row.projection && row.projection.read === true
    && !(row.claims && row.claims.parsed === true))) {
    codes.push('MC-5_q8_unparsed');
  }
  if (_crossActorRowIndexes(list).size > 0) codes.push('MC-6_cross_actor_sources');
  // I1 绝对辰序：计划/到达自身倒置，或已到/在场却到达辰晚于当下
  if (list.some((row) => {
    const planned = actionNum(row, 'plannedChen');
    const arrive = actionNum(row, 'arriveChen');
    const phase = actionPhase(row);
    if (planned != null && arrive != null && planned > arrive) return true;
    return nowChen != null && arrive != null && arrive > nowChen && (phase === 'arrived' || phase === 'present');
  })) codes.push('I1_chen_order');
  // I2 到达先于 present 叙述：**只有“因行动到场”的 present** 才判；
  //   日程/位移在场 + 未来 enroute action 是两层事实，不冒充“未到先叙”。
  if (list.some((row) => {
    if (row.present !== true || _str(row.presentSource) !== 'action') return false;
    const arrive = actionNum(row, 'arriveChen');
    return nowChen != null && arrive != null && arrive > nowChen;
  })) codes.push('I2_present_before_arrival');
  // I4 两当事人投影不得互相矛盾：同一 actionId 的 phase/planned/arrive 必须逐字同
  const byAction = new Map();
  for (const row of list) {
    const aid = _str(row.action && row.action.actionId).trim();
    if (!aid) continue;
    if (!byAction.has(aid)) byAction.set(aid, []);
    byAction.get(aid).push(row);
  }
  if (Array.from(byAction.values()).some((group) => {
    if (group.length < 2) return false;
    const sig = group.map((row) => [actionPhase(row), actionNum(row, 'plannedChen'), actionNum(row, 'arriveChen')].join('|'));
    return new Set(sig).size > 1;
  })) codes.push('I4_anchor_mismatch');
  if (actionRead && actionRead !== 'ok' && actionRead !== 'idle') codes.push(`ACTION_READ_${actionRead}`);
  return codes;
}

// ─────────────────────────────────────────────────────────────────────────────
// 三针 + 位置对账
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 开一轮：生成轮上下文（**只内存**）。开关关 ⇒ 立即 null（零查询零写盘）。
 * @param {Object} p
 * @param {String} [p.saveId] · [p.gameId] · [p.sceneId] · [p.primaryCharacterId]
 * @param {Array<Object>} [p.presentCharacters] - `_getPresenceState().present`（元素自带 `presenceSource`）
 * @param {Object|null} [p.gameTime] · [p.playerMessage]
 * @returns {Object|null} roundCtx
 */
function beginRound({
  saveId = null, gameId = null, sceneId = null, primaryCharacterId = null,
  presentCharacters = [], gameTime = null, playerMessage = ''
} = {}) {
  if (!enabled()) return null;
  try {
    _roundSeq += 1;
    const round = _roundSeq;
    const nowIso = _isoNow();
    const digest = crypto.createHash('sha1')
      .update(`${_str(saveId)}|${_str(playerMessage)}|${nowIso}`)
      .digest('hex')
      .slice(0, 12);
    const presentMap = new Map();
    for (const item of (Array.isArray(presentCharacters) ? presentCharacters : [])) {
      if (!item || typeof item !== 'object') continue;
      const id = _str(item._id || item.characterId || item.id).trim();
      if (!id) continue;
      presentMap.set(id, {
        name: _str(item.characterName || item.name),
        // ★P2 必核 9.3-1：present 元素携带 presenceSource（schedule|companion_displacement|action）；
        //   缺字段（single 模式 `getCharacter` 的文档）记 unknown，不猜来源。
        presenceSource: _str(item.presenceSource).trim() || 'unknown'
      });
    }
    return {
      roundKey: `${digest}-${round}`,
      round,
      saveId: _str(saveId),
      gameId: _str(gameId),
      sceneId: _str(sceneId),
      primaryCharacterId: _str(primaryCharacterId),
      presentMap,
      presentIds: Array.from(presentMap.keys()),
      gameTime: gameTime || null,
      playerMessage: _str(playerMessage),
      rows: [],
      injections: 0,
      actionRead: 'idle',
      actionReadError: null,
      actionsByOwner: null,
      _actionPromise: null
    };
  } catch (_) {
    return null;
  }
}

/**
 * `多体-覆盖`：每在场角色一行（恒打，含阴性对照）。
 * `thoughtObs` / `gateStatus` / `degraded` 为感知侧旁路（非 roundCtx 字段），只用于本行摘要。
 * @returns {Promise<Object|null>} 落下的行（失败静默 null）
 */
async function recordPerception({
  roundCtx = null, actorId = null, actorName = '', perception = null,
  thoughtObs = null, gateStatus = 'not_activated', degraded = false
} = {}) {
  if (!roundCtx || !enabled()) return null;
  try {
    await _readActions(roundCtx);
    const id = _str(actorId);
    const presentEntry = roundCtx.presentMap.get(id) || null;
    const present = !!presentEntry;
    const { action, actionCount } = _actionOf(roundCtx, id);
    let projection = _projectionOf(perception);
    // 感知降级（零 AI 组装失败）：没有投影可搬运，给明确枚举而不留空 reason
    if (degraded && !projection.read) projection = { fact: null, reason: 'perception_degraded', read: false };
    const row = {
      kind: '多体-覆盖',
      ts: _isoNow(),
      stage: 'perception',
      roundKey: roundCtx.roundKey,
      round: roundCtx.round,
      sceneId: roundCtx.sceneId,
      primaryCharacterId: roundCtx.primaryCharacterId,
      actorId: id,
      actorName: _str(actorName) || (presentEntry && presentEntry.name) || '',
      isPrimary: !!roundCtx.primaryCharacterId && roundCtx.primaryCharacterId === id,
      present,
      presentSource: present ? presentEntry.presenceSource : 'not_present',
      action,
      actionCount,
      // ★行动面可读性必须随行（action=null 时区分"真无行动" vs "读不到"，见回执盲区）
      actionRead: roundCtx.actionRead,
      projection,
      sourcePlates: _sourcePlatesOf(thoughtObs),
      claims: _claimsOf(thoughtObs, gateStatus),
      // 感知面上的注入：她此刻的内心是否真进入 perception（导演面在 `多体-注入` 行另记）
      injection: {
        perception: !!(perception && perception.thoughts && perception.thoughts.present),
        monologue: null,
        director: null
      },
      negativeControl: _isNegativeControl({ present, action, actionRead: roundCtx.actionRead }),
      degraded: !!degraded
    };
    roundCtx.rows.push(row);
    _emit(row);
    return row;
  } catch (_) {
    return null;
  }
}

/**
 * `多体-注入`：**候选**注入面明细（**pre-director，不是"已进导演面"**）。
 *   按 `ScriptwriterAgent.js:634-649` 的渲染门**预判**该角色这四样"若进导演会渲染"，但：
 *   · 本行 `stage='pre_director'`、`directorRendered=null` —— **actual director use 未接、首版恒 null**；
 *   · 只做候选登记，不得被读成"已进入导演 prompt"（该面的真实消费在导演链，另批）。
 */
function recordInjection({ roundCtx = null, actorId = null, actorName = '', layer = null } = {}) {
  if (!roundCtx || !enabled()) return null;
  try {
    const p = (layer && layer.perception) || {};
    const thoughts = p.thoughts || null;
    const thoughtsPresentRaw = thoughts && thoughts.present ? String(thoughts.present) : '';
    const id = _str(actorId);
    const presentEntry = roundCtx.presentMap.get(id) || null;
    const row = {
      kind: '多体-注入',
      ts: _isoNow(),
      // ★B3（P3 反核）：候选阶段必须显式命名，避免被当"已进导演面"（非导演轮次多计）
      stage: 'pre_director',
      roundKey: roundCtx.roundKey,
      round: roundCtx.round,
      sceneId: roundCtx.sceneId,
      primaryCharacterId: roundCtx.primaryCharacterId,
      actorId: id,
      actorName: _str(actorName) || (presentEntry && presentEntry.name) || '',
      isPrimary: !!roundCtx.primaryCharacterId && roundCtx.primaryCharacterId === id,
      present: !!presentEntry,
      presentSource: presentEntry ? presentEntry.presenceSource : 'not_present',
      // ★actual director use 未接：恒 null（诚实留白，不冒充已渲染）
      directorRendered: null,
      injection: {
        perception: !!thoughtsPresentRaw,
        monologue: null,   // 独白链本轮未接（DESIGN §七-3 未证）
        director: {
          currentActivity: !!p.currentActivity,
          // ★与 ScriptwriterAgent 渲染门同判：以「【」开头视为反射材料迹象，不进导演「此刻」
          thoughtsPresent: !!thoughtsPresentRaw && !thoughtsPresentRaw.startsWith('【'),
          thoughtsIntention: !!(thoughts && thoughts.intention),
          moodHint: !!p.moodHint
        }
      }
    };
    roundCtx.injections += 1;
    _emit(row);
    return row;
  } catch (_) {
    return null;
  }
}

/**
 * `多体-判定`：每轮一行聚合（验收只读这一行）。
 * ★B1：`missingRows` = 在场却**没有任何 present 覆盖行**的角色数（`>0` 即红，防 `expectedMisses` 假绿）；
 * ★B3：`preDirectorInjectionRows` = **候选**注入行数（非"已进导演面"）。
 * ★§8.1：`gapCodes` / `gapCount` / `q8ReadRows` / `q8ParsedRows` / `crossActorRows`——长期观测账的架构挤出缺口。
 * 另补 C 形态阴性对照行：**有 action 但不在 present**（如出现）——只读、不注入（TD §二-A5）。
 * @returns {Promise<Object|null>} 判定行
 */
async function finalizeRound({ roundCtx = null } = {}) {
  if (!roundCtx || !enabled()) return null;
  try {
    await _readActions(roundCtx);
    if (roundCtx.actionRead === 'ok' && roundCtx.actionsByOwner) {
      for (const [ownerId, actions] of roundCtx.actionsByOwner) {
        if (roundCtx.presentMap.has(ownerId)) continue;
        if (roundCtx.rows.some((r) => r && r.actorId === ownerId)) continue;
        if (!Array.isArray(actions) || !actions.length) continue;
        const row = {
          kind: '多体-覆盖',
          ts: _isoNow(),
          stage: 'perception',
          roundKey: roundCtx.roundKey,
          round: roundCtx.round,
          sceneId: roundCtx.sceneId,
          primaryCharacterId: roundCtx.primaryCharacterId,
          actorId: ownerId,
          actorName: '',
          isPrimary: false,
          present: false,
          presentSource: 'not_present',
          action: { ...actions[0] },
          actionCount: actions.length,
          actionRead: roundCtx.actionRead,
          projection: { fact: null, reason: 'not_present', read: false },
          sourcePlates: { count: 0, ids: [], ownerScoped: null },
          claims: { parsed: false, total: 0, rejected: false, reasons: [], accepted: false },
          injection: { perception: false, monologue: null, director: null },
          negativeControl: true,
          synthetic: true   // ★非 perceive 产行：由判定阶段按批量行动面补（C 形态阴性对照）
        };
        roundCtx.rows.push(row);
        _emit(row);
      }
    }
    const expectedMisses = computeExpectedMisses(roundCtx.rows);
    const negativeControls = roundCtx.rows.filter((r) => r && r.negativeControl === true).length;
    // ★B1（P3 反核）：**漏行判据**——在场角色里没有任何 present 覆盖行的人数。
    //   角色层整体构建失败 / 单个 `perceive` 拒绝落行时，`expectedMisses` 会**假绿**（没有行就没有漏），
    //   本判据把"该有行却没有"变成可机器判红的读数：`missingRows > 0` 即判红。
    const missingRows = roundCtx.presentIds.filter(
      (id) => !roundCtx.rows.some((r) => r && r.actorId === id && r.present === true)
    ).length;
    const coverageComplete = missingRows === 0;
    // I1/I2 的绝对辰锚：与位置权威同一 chenIndex（失败 ⇒ null，不猜、不阻断）
    let nowChen = null;
    try { nowChen = require('./characterPositionAuthority').chenIndex(roundCtx.gameTime); } catch (_) { nowChen = null; }
    // ★TD-20261127-MULTIACTOR-EXPAND §8.1：长期观测账的缺口码与三计数（**与纯函数同源**：
    //   `computeGapCodes` 就是单测直接驱动的那个函数，判定行不另算一套判据）
    const gapCodes = computeGapCodes(roundCtx.rows, {
      missingRows,
      expectedMisses,
      actionRead: roundCtx.actionRead,
      nowChen
    });
    const q8ReadRows = roundCtx.rows.filter(
      (r) => r && r.projection && r.projection.read === true
    ).length;
    const q8ParsedRows = roundCtx.rows.filter(
      (r) => r && r.projection && r.projection.read === true && r.claims && r.claims.parsed === true
    ).length;
    const crossActorRows = countCrossActorRows(roundCtx.rows);
    const row = {
      kind: '多体-判定',
      ts: _isoNow(),
      roundKey: roundCtx.roundKey,
      round: roundCtx.round,
      sceneId: roundCtx.sceneId,
      primaryCharacterId: roundCtx.primaryCharacterId,
      presentCount: roundCtx.presentIds.length,
      rowCount: roundCtx.rows.length,
      nowChen,
      expectedMisses,
      negativeControls,
      // ★B1：漏行判据（MC-1）——>0 即红，expectedMisses 不得单独当"绿"
      missingRows,
      coverageComplete,
      // ★B3：字段语义 = **候选注入**（pre-director），不是"已进导演面"（actual use 未接、首版 null）
      preDirectorInjectionRows: roundCtx.injections,
      // ★§8.1 架构挤出缺口码（空数组 = 无缺口；逐码判据见 `computeGapCodes`）
      gapCodes,
      gapCount: gapCodes.length,
      q8ReadRows,
      q8ParsedRows,
      crossActorRows,
      actionRead: roundCtx.actionRead,
      actionReadError: roundCtx.actionReadError || null
    };
    _emit(row);
    return row;
  } catch (_) {
    return null;
  }
}

/**
 * `位置-声明对账`：传音回信落珠成功时一行结构化快照。
 * **不解析文案、不判定、不阻断**；决策 `changes.location` / 同辰位移计划 / 终态在途数
 * 首版全部 null（离线按角色+时间 join `decision-judge.log` / 行动域）。
 * @returns {Object|null} 落下的行
 */
function recordPositionStatement({
  saveId = null, characterId = null, entryId = null, fromSceneId = null,
  content = '', arriveAtChen = null, gameTime = null
} = {}) {
  if (!enabled()) return null;
  try {
    let nowChen = null;
    try {
      // ★辰源唯一口（pendingState 内部走 characterPositionAuthority.chenIndex）；失败 ⇒ null，不另算
      nowChen = require('./pendingState').chenOf(gameTime);
    } catch (_) {
      nowChen = null;
    }
    const line = {
      kind: '位置-声明对账',
      ts: _isoNow(),
      stage: 'voice_reply',
      saveId: saveId ? _str(saveId) : null,
      characterId: _str(characterId),
      entryId: entryId ? _str(entryId) : null,
      // 权威位置（实际）= 回信发出时 `decisionSendExecutor` 收到的 fromSceneId（既有唯一入参，不另判）
      authorityPosition: fromSceneId ? _str(fromSceneId) : null,
      sceneId: fromSceneId ? _str(fromSceneId) : null,
      contentSummary: _str(content).replace(/\s+/g, ' ').slice(0, 80),
      arriveAtChen: _numOrNull(arriveAtChen),
      nowChen,
      gameTime: gameTime || null,
      // 首版 null = 未接（不在传音落珠处查决策/位移，零耦合；离线 join）
      decision: null,
      movementPlan: null,
      inFlightCount: null
    };
    _emit(line);
    return line;
  } catch (_) {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 测试接缝（生产不注入；`_set*` 传 null 即还原真实实现）
// ─────────────────────────────────────────────────────────────────────────────

function _setSink(fn) {
  _sink = typeof fn === 'function' ? fn : null;
}

function _setActionReader(fn) {
  _actionReader = typeof fn === 'function' ? fn : null;
}

module.exports = {
  enabled,
  beginRound,
  recordPerception,
  recordInjection,
  finalizeRound,
  recordPositionStatement,
  computeExpectedMisses,
  // ★TD-20261127-MULTIACTOR-EXPAND §8.1：架构挤出缺口码（判定行同源；单测直接驱动）
  computeGapCodes,
  countCrossActorRows,
  // 长期观测账轮转（纯判据/真实落盘两件；测试可直接驱动）
  _shouldRotate,
  _rotateIfNeeded,
  _logFile,
  _maxLogBytes,
  // 测试接缝
  _setSink,
  _setActionReader,
  // 常量（实测/套件引用）
  LOG_FILE,
  DEFAULT_LOG_MAX_BYTES,
  ACTION_READ_TIMEOUT_MS
};
