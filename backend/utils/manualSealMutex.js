/**
 * manualSealMutex —— 手动封珠（玩家起身的一轮收束）的**进程内 saveId 互斥**（不落库 · 单进程有效）
 *
 * ── 令源 ──────────────────────────────────────────────────────────────────────
 *   `docs/世录/施工令/TD-20261214-MANUALCLOSE_手动封珠收束轮_施工令.md` §二之补 P1 裁决：
 *   **C-3** 收束轮必须早于 `SealLock.beginSeal` ⇒ AI 在途期间**服务端没有封珠锁**（DB 锁 TTL 60s
 *   撑不住 AI 120s，且 `endSeal` 无条件按档清锁）；**W-10** 8s 硬超时只放弃等待、不撤回请求。
 *   ⇒ 连点/提前重放会打出**两次 AI 收束轮**（P1 D-2）。本模块补的正是那把"AI 在途"期间的进程内互斥。
 *
 * ── 做什么（只做这一件事）──────────────────────────────────────────────────────
 *   `tryBegin(saveId)`：同一 saveId 未在途 ⇒ 登记并返回 `release()`（幂等）；已在途 ⇒ 返回 null。
 *   `isInFlight(saveId)`：只读判据（探针/测试用）。
 *   `_reset()`：测试接缝（清空登记表）。
 *
 * ── 与 SealLock 的分工（务必看清，别互相顶替）──────────────────────────────────
 *   · `SealLock`（`utils/sealLock.js`）= **DB** 层密封锁，写 `worldState.sealing`，管的是"封珠链落地"
 *     那一段（刷新也逃不掉）；位次在**收束轮之后**（C-3）。
 *   · 本模块 = **进程内存**层、管的是"收束轮 AI 在途"那一段；不写库、无 TTL（Begin/End 成对，
 *     调用方的 `finally` 必清）。
 *   · ★本模块**不能**替代 SealLock（跨进程无效）；SealLock 也**不能**替代本模块（位次太晚 + TTL 不够）。
 *
 * ── 天花板（诚实登记）──────────────────────────────────────────────────────────
 *   ★**只在单进程内有效**：多实例/PM2 cluster 部署下两进程各一份登记表 ⇒ 不互斥（既有部署形态为
 *     单进程；若将来多实例，应升级为档级 CAS 占位——另批，不在本批）。
 *   ★不做排队/等待：在途 ⇒ 直接拒（路由回 409 `seal_pending`，前端进既有"封珠中…"等待态）。
 *
 * @module utils/manualSealMutex
 */

'use strict';

/** 在途档集合（进程内；值无意义，只作登记） */
const IN_FLIGHT = new Set();

/**
 * ★T-6（令 §二之补2 幂等）：`requestId → 状态` 登记表（进程内；`running` 在途 / `done` 已封成功）。
 * 目的：同一 `requestId` 的**客户端重放**（超时重发/F5 后重点）⇒ 不再跑收束轮、不再二次封珠/推辰。
 * 只有"成功落地"才留 `done`；路由 5xx 失败会删登记 ⇒ 允许重试（不把失败永久钉死）。
 * ★有界：`done` 保留 10 分钟（超窗即清，避免无界增长）；进程重启即丢（单进程假设）。
 */
const REQUESTS = new Map();
const REQUEST_DONE_TTL_MS = 10 * 60 * 1000;

/** 归一键（空档 ⇒ 空串，交由调用方判非法） */
function _keyOf(saveId) {
  return String(saveId == null ? '' : saveId).trim();
}

/** requestId 归一（空 ⇒ 空串 = 没有幂等键，走旧路径） */
function _requestKey(requestId) {
  return String(requestId == null ? '' : requestId).trim();
}

/** 清过期 done 登记（读时顺手 prune；不做定时器） */
function _pruneRequests(nowMs) {
  for (const [key, rec] of REQUESTS.entries()) {
    if (rec && rec.state === 'done' && (nowMs - Number(rec.at || 0)) > REQUEST_DONE_TTL_MS) {
      REQUESTS.delete(key);
    }
  }
}

/**
 * 尝试开始一轮手动收束（进程内互斥）。
 *
 * @param {String} saveId 存档 id
 * @returns {Function|null} 成功 ⇒ `release()`（幂等，可多次调用）；saveId 非法/已在途 ⇒ null
 */
function tryBegin(saveId) {
  const key = _keyOf(saveId);
  if (!key) return null;
  if (IN_FLIGHT.has(key)) return null;
  IN_FLIGHT.add(key);
  let released = false;
  return function release() {
    if (released) return;
    released = true;
    IN_FLIGHT.delete(key);
  };
}

/**
 * 该档是否已有手动收束轮在途（只读判据）。
 * @param {String} saveId
 * @returns {Boolean}
 */
function isInFlight(saveId) {
  const key = _keyOf(saveId);
  return !!key && IN_FLIGHT.has(key);
}

/**
 * ★T-6：查某 `requestId` 的幂等状态。
 * @param {String} requestId
 * @returns {'running'|'done'|'new'} 无键 ⇒ `'new'`（= 没有幂等键，调用方按无键处置）
 */
function requestState(requestId) {
  const key = _requestKey(requestId);
  if (!key) return 'new';
  _pruneRequests(Date.now());
  const rec = REQUESTS.get(key);
  if (!rec) return 'new';
  return rec.state === 'done' ? 'done' : 'running';
}

/**
 * ★T-6：登记一次 `requestId` 开始处理（在途）。
 * @param {String} requestId
 * @returns {Boolean} 是否真的登记了（无键 ⇒ false）
 */
function beginRequest(requestId) {
  const key = _requestKey(requestId);
  if (!key) return false;
  REQUESTS.set(key, { state: 'running', at: Date.now() });
  return true;
}

/**
 * ★T-6：结束一次 `requestId` 处理。`ok=true` ⇒ 留 `done`（幂等命中：不再封）；
 * `ok=false` ⇒ 删登记（5xx/真失败允许再试）。
 * @param {String} requestId
 * @param {Boolean} ok
 */
function settleRequest(requestId, ok) {
  const key = _requestKey(requestId);
  if (!key) return;
  if (ok) REQUESTS.set(key, { state: 'done', at: Date.now() });
  else REQUESTS.delete(key);
}

/** 测试接缝：清空登记表（生产不应调用）。 */
function _reset() {
  IN_FLIGHT.clear();
  REQUESTS.clear();
}

module.exports = {
  tryBegin,
  isInFlight,
  requestState,
  beginRequest,
  settleRequest,
  REQUEST_DONE_TTL_MS,
  _reset
};

