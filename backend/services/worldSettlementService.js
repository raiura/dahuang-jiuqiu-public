/**
 * WorldSettlementService — 时间推进后的「世界落定」后台序列
 *
 * 背景（2026-12-20 长距 /move 黑屏真机）：
 *   /move 与 /time 曾经在响应前 await EvolutionEngine.evolve（本档 7天×13人×4规则 17.2s）
 *   以及日/月/年凝练的 Range 路由；前端 `playSceneTransition` 的过场遮罩全程等这个回包 ⇒ 黑屏 20.6s。
 *
 * 现拆两段：
 *   ① 提交段：路由只等「不可延后的 core」——推辰、位置、移动珠落库——即回包；
 *   ② 落定段（本服务）：回包之后按存档串行跑
 *        EvolutionEngine.evolve → triggerDayConsolidationRange → triggerMonth… → triggerYear…
 *      与旧 /move、/time 的先后顺序一致。进程内状态可读（getStatus）；前端按 worldSettling 轮询。
 *
 * 边界：
 *   - 不写任何 schema 字段；状态只在进程内（重启即失，本轮不宣称可恢复）。
 *   - 每个阶段独立 try/catch（照旧路由的逐段降级语义），任一失败不阻塞后续阶段，也不让落定状态卡死。
 *   - 回包后的任务不是「重试/恢复系统」：只是把原来的阻塞链移出请求；幂等/恢复另案。
 */
'use strict';

const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');

/** saveId -> 正在执行的 job */
const active = new Map();
/** saveId -> 等待执行的 job 数组（正常写入口在落定期被 409 挡住；这是兜底串行队列） */
const queues = new Map();
/** saveId -> Set<resolve>（waitForIdle 用；不改变业务） */
const waiters = new Map();
let seq = 0;

function _key(saveId) { return String(saveId || ''); }

function _makeJob(input = {}) {
  seq += 1;
  return {
    jobId: `ws_${Date.now()}_${seq}`,
    saveId: _key(input.saveId),
    gameId: input.gameId || '',
    oldGameTime: input.oldGameTime || input.gameTime || null,
    gameTime: input.gameTime || null,
    userId: input.userId || null,
    crossedHours: Array.isArray(input.crossedHours) ? input.crossedHours : [],
    heartbeatEvents: Array.isArray(input.heartbeatEvents) ? input.heartbeatEvents : [],
    source: input.source || 'unknown',
    phase: 'queued',
    scheduledAt: Date.now(),
    startedAt: null,
    finishedAt: null
  };
}

/**
 * 排入一次「时间推进后的世界落定」。同步返回，不等待任何 IO。
 * @param {Object} input { gameId, saveId, oldGameTime, gameTime, userId, crossedHours, heartbeatEvents, source }
 * @returns {{jobId:string|null, settling:boolean}}
 */
function schedule(input = {}) {
  const job = _makeJob(input);
  if (!job.saveId || !job.gameId || !job.gameTime) {
    Logger.warn('[WorldSettlement] schedule 缺参数，跳过');
    return { jobId: null, settling: false };
  }
  // 未跨天且不足 1 天 ⇒ 原 evolve 是 no-op、日/月/年 Range 也都不会被调用：
  //   不排程、不把状态置成 settling（避免同场景/1 辰内短移也留下一个无意义的「推演中」）。
  const _days = _daysOf(job);
  const _hasDay = job.crossedHours.some(h => h.type === 'day');
  if ((_days === null || _days < 1) && !_hasDay) {
    probe('世界落定-跳过', `job=${job.jobId} 源=${job.source} 天数=${_days === null ? '-' : _days} 跨天=否 原因=未跨天无演化可做`);
    return { jobId: null, settling: false };
  }
  let q = queues.get(job.saveId);
  if (!q) { q = []; queues.set(job.saveId, q); }
  q.push(job);
  probe('世界落定-排程', `job=${job.jobId} 源=${job.source} 天数=${_daysOf(job)} 旧=${_fmt(job.oldGameTime)} 新=${_fmt(job.gameTime)}`);
  if (!active.has(job.saveId)) _startNext(job.saveId);
  return { jobId: job.jobId, settling: true };
}

function _daysOf(job) {
  try {
    const EvolutionEngine = require('./evolutionEngine');
    return EvolutionEngine._calculateGameDays(job.oldGameTime || job.gameTime, job.gameTime);
  } catch (_) { return null; }
}

function _fmt(t) {
  if (!t) return '-';
  return `${t.year}-${t.month}-${t.day} ${t.hour}`;
}

function _startNext(saveId) {
  const q = queues.get(saveId);
  if (!q || q.length === 0) {
    queues.delete(saveId);
    _notifyWaitersIfIdle(saveId);
    return;
  }
  const job = q.shift();
  active.set(saveId, job);
  job.phase = 'running';
  job.startedAt = Date.now();
  // 先让出当前 tick，保证响应先写回、任务后开始（route 在 ResponseUtil.success 之后调用 schedule 也同语义）
  setImmediate(() => {
    _runJob(job).catch((e) => {
      Logger.warn('[WorldSettlement] _runJob 顶层异常（不阻塞）:', e && e.message);
    }).finally(() => {
      job.finishedAt = Date.now();
      active.delete(saveId);
      probe('世界落定-收尾', `job=${job.jobId} 源=${job.source} 阶段=${job.phase} 耗时=${job.finishedAt - (job.startedAt || job.finishedAt)}ms`);
      _startNext(saveId);
    });
  });
}

async function _runJob(job) {
  const { gameId, saveId, oldGameTime, gameTime, userId, crossedHours, heartbeatEvents, source } = job;
  const fromTime = oldGameTime || gameTime;
  const t0 = Date.now();

  // 1) NPC 演化（原 /move:1469、/time:1710 的 await EvolutionEngine.evolve）
  job.phase = 'evolving';
  let evolveResult = [];
  try {
    const EvolutionEngine = require('./evolutionEngine');
    evolveResult = await EvolutionEngine.evolve(
      gameId, saveId, fromTime, gameTime,
      {
        worldEvents: heartbeatEvents || [],
        crossedDay: crossedHours.some(h => h.type === 'day')
      }
    );
    if (source === 'time') {
      // 沿用旧 /time 的 WS-02 演化哨点字段（不新增语义）
      try {
        const WorldOperationSentinel = require('./worldOperationSentinel');
        const beadTypes = {};
        for (const b of (evolveResult || [])) {
          const t = b?.eventType || 'unknown';
          beadTypes[t] = (beadTypes[t] || 0) + 1;
        }
        WorldOperationSentinel.logEvolve({
          saveId, gameId,
          daysPassed: 0,
          actualDays: evolveResult?.length ? 1 : 0,
          crossedDay: crossedHours.some(h => h.type === 'day'),
          importantNpcCount: 0,
          beadOwnerCount: new Set((evolveResult || []).map(b => b?.ownerId).filter(Boolean)).size,
          beadCount: (evolveResult || []).length,
          beadTypes
        });
      } catch (_) { /* 哨点失败不阻塞 */ }
    }
  } catch (evolutionError) {
    Logger.warn('[WorldSettlement] EvolutionEngine 失败（不阻塞后续）:', evolutionError.message);
  }
  job.evolveBeadCount = Array.isArray(evolveResult) ? evolveResult.length : 0;
  probe('世界落定-演化完', `job=${job.jobId} 源=${source} 珠=${job.evolveBeadCount} 已过=${Date.now() - t0}ms`);

  // 2) 日/月/年凝练 Range（原顺序：evolve → day → month → year；各自 try/catch）
  job.phase = 'consolidating';
  try {
    const ChronicleService = require('./chronicleService');
    if (crossedHours.some(h => h.type === 'day')) {
      try {
        await ChronicleService.triggerDayConsolidationRange(gameId, saveId, fromTime, gameTime, userId);
      } catch (e) { Logger.warn('[WorldSettlement] 日凝练 Range 失败（不阻塞）:', e.message); }
    }
    if (crossedHours.some(h => h.type === 'month')) {
      try {
        await ChronicleService.triggerMonthConsolidationRange(gameId, saveId, fromTime, gameTime, userId);
      } catch (e) { Logger.warn('[WorldSettlement] 月凝练 Range 失败（不阻塞）:', e.message); }
    }
    if (crossedHours.some(h => h.type === 'year')) {
      try {
        await ChronicleService.triggerYearConsolidationRange(gameId, saveId, fromTime, gameTime, userId);
      } catch (e) { Logger.warn('[WorldSettlement] 年凝练 Range 失败（不阻塞）:', e.message); }
    }
  } catch (e) {
    Logger.warn('[WorldSettlement] ChronicleService 装载失败（不阻塞）:', e.message);
  }

  job.phase = 'done';
  probe('世界落定-完成', `job=${job.jobId} 源=${source} 耗时=${Date.now() - t0}ms 演化珠=${job.evolveBeadCount}`);
}

function _notifyWaitersIfIdle(saveId) {
  if (active.has(saveId)) return;
  const q = queues.get(saveId);
  if (q && q.length > 0) return;
  const set = waiters.get(saveId);
  if (!set) return;
  waiters.delete(saveId);
  for (const resolve of set) { try { resolve(); } catch (_) {} }
}

/** 供读口（world-state）使用：此刻是否仍在落定 */
function getStatus(saveId) {
  const key = _key(saveId);
  const job = active.get(key);
  if (!job) {
    const q = queues.get(key);
    if (q && q.length > 0) return { settling: true, jobId: q[0].jobId, phase: q[0].phase, startedAt: q[0].scheduledAt };
    return { settling: false, jobId: null, phase: 'idle' };
  }
  return {
    settling: true,
    jobId: job.jobId,
    phase: job.phase,
    startedAt: job.startedAt,
    elapsedMs: job.startedAt ? Date.now() - job.startedAt : 0,
    source: job.source
  };
}

function isSettling(saveId) { return getStatus(saveId).settling; }

/** 等某个存档的世界落定清空（没有在途 ⇒ 立刻 resolve）。本轮仅暴露服务能力，不强制改读口。 */
function waitForIdle(saveId) {
  const key = _key(saveId);
  if (!active.has(key) && !(queues.get(key) || []).length) return Promise.resolve();
  return new Promise((resolve) => {
    let set = waiters.get(key);
    if (!set) { set = new Set(); waiters.set(key, set); }
    set.add(resolve);
  });
}

/** 测试专用：清空进程内状态（不影响业务；正常生产不调用） */
function _resetForTest() {
  active.clear();
  queues.clear();
  waiters.clear();
  seq = 0;
}

module.exports = { schedule, getStatus, isSettling, waitForIdle, _resetForTest };
