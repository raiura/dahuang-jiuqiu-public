/**
 * ★TD-20261115-WORLDCOND-FIX 件③（乙案·日级漏产**自愈扫描器**·dingyined）
 *
 * ── 治什么（INV-20261115-WORLDCOND-TRACE §二·根因实证）────────────────────────
 *   QM 三级 staging 纯内存 + cold 防抖 5 分钟 + 进程重启整列蒸腾 ⇒ world/pc 日珠
 *   「staged → 提交」窗口遇重启即**永久漏产**；多日跳跃另致中间日缺席。
 *   本扫描器定期（本批：启动后 60s 一次性）找「窗已闭合 + L1 未归位 + 该 owner 该日无 L2」
 *   的组合，重发 `day_consolidation`（走正常链：签名豁免（甲案）→ QM → condenserQueue
 *   → 各支幂等兜底）——一个机制同盖 restart 蒸腾与多日跳跃两类丢失。
 *
 * ── 硬前置（令文 §二·乙案硬前置）──────────────────────────────────────────────
 *   world 支日级幂等闸（件②·`_handleWorldConsolidate`）——无闸则重发 = RECONDENSE
 *   重复产珠重演（2026-10-09 实证 18/18）。
 *
 * ── 依赖纪律（锁位档 §六-4·环证据 §一-19）─────────────────────────────────────
 *   顶部只 require：logger / probeLogger / models / config/time-hierarchy；
 *   `condensationScheduler` **懒加载**（照 `chronicleService.js:30-41` 成法）；
 *   ★禁顶部 require consolidationEngine / chronicleService（环形依赖实证）。
 *
 * ── 开关与档位（雷 2026-11-15 三裁）───────────────────────────────────────────
 *   · `CONSOLIDATION_SELF_HEAL=off` ⇒ 全关（**回滚路径**）；
 *   · 扫描范围默认**限定两档** `DEFAULT_SELF_HEAL_SAVES`（雷裁「近期都在用」·其余档留作实测料）；
 *   · `CONSOLIDATION_SELF_HEAL_SAVES`（逗号分隔）覆盖默认；**置空 = 全生产档**
 *     （锁位档 R3：阀保留、本批不使用）；
 *   · 触发：启动后 60s 先跑一次（**一次性**·雷裁「先扫描，根据具体情况而定」）——
 *     周期默认不开，首轮结果回报后由雷裁是否开与周期值。
 *
 * ── ★精炼（2026-11-15 雷裁「scanner 滤 depth≠6 空转·可以先开，看看实际情况」）──
 *   首轮实测抓获：扫描把 depth-5/4 场景（月/年级·设计内日级「层不配」）的 L1 组合
 *   也重发了（两档合计 49/51 空转任务·无害但噪音+占槽+候选数灌水）。
 *   ⇒ `_dayChainEligible`：scene owner 按 `SCENE_CONDENSATION_CONFIG[depth].targetLayer===2`
 *   过滤——月/年级的账不归日级自愈管（scene 甲案 TD-20261115-SCENE-OWNL1 那条线管）。
 *
 * ── 口径（与 triggerDayConsolidation owners 聚合 :678-689 同口径·锁位档 §二-③-2）──
 *   L1：layer:1 + condensedTo 缺 + 非 blocked + 非 claimsAudit.tainted（2026-12-25 补）+ spacetime 年月日**数字型**（$type:'number'）；
 *   排除 `__template__`/`save-`/`test_` 前缀档；L2 差集 = 同 owner 同日 layer:2 查无；
 *   窗判 = `toGameDayAxis(存档 gameTime) > toGameDayAxis(组合日)`（镜像 condenserQueue.js:787 语义）。
 */

const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
const models = require('../models');
const { toGameDayAxis } = require('../config/time-hierarchy');
const scenePath = require('../utils/scenePath');   // ★精炼：scene depth→凝练层判定（utils 叶·无环）

// ★锁位档 R3：两档默认**单点常量**（改档不动码·env 覆盖）
const DEFAULT_SELF_HEAL_SAVES = ['mem_1794146529009_9856', 'mem_1789401115438_3516'];

// 节流（令文 §四-4）：每档每轮最多 50 组合·按日升序（先旧后新）
const MAX_RESEND_PER_SAVE_PER_RUN = 50;

// ★懒加载调度器（防环·照 chronicleService.js:30-41 成法）
let CondensationScheduler = null;
function getCondensationScheduler() {
  if (!CondensationScheduler) {
    try {
      CondensationScheduler = require('./condensationScheduler');
    } catch (e) {
      Logger.warn('[SelfHeal] CondensationScheduler 未加载:', e.message);
      return null;
    }
  }
  return CondensationScheduler;
}

// ★模块级 in-flight 锁（锁位档 R2：未来开周期后两轮可交叠·重入即跳；
//   并发重发的最终兜底 = QM 入口去重 condenserQueue.js:155-157 + 各支幂等）
let _scanning = false;

/**
 * 解析目标档清单
 * @returns {{mode: 'default'|'env'|'all', saveIds: String[]|null}} saveIds=null ⇒ 全生产档（阀·本批不使用）
 */
function resolveTargetSaves() {
  const raw = process.env.CONSOLIDATION_SELF_HEAL_SAVES;
  if (raw === undefined || raw === null) {
    return { mode: 'default', saveIds: [...DEFAULT_SELF_HEAL_SAVES] };
  }
  const list = String(raw).split(',').map(s => s.trim()).filter(Boolean);
  if (list.length === 0) return { mode: 'all', saveIds: null };
  return { mode: 'env', saveIds: list };
}

/** 非生产档前缀排除（与 anwei-a1 口径一致·锁位档 §二-③-2） */
function _isExcludedSaveId(saveId) {
  return !saveId || saveId === '__template__' || /^save-/.test(saveId) || /^test_/i.test(saveId);
}

function _comboKey(k) {
  return [k.saveId, k.ownerType, k.ownerId, k.year, k.month, k.day].join('|');
}

/**
 * ★精炼（雷 2026-11-15 裁「滤 depth≠6 空转」）：scene owner 是否归**日级**链管。
 *   判据 = `SCENE_CONDENSATION_CONFIG[depth].targetLayer === 2`（depth 权威 = scenes 集合
 *   author 标记优先·`getSceneDepth`）；月/年级（depth≤5）场景的组合**设计内**在日级
 *   「层不配」——重发只会空转（首轮实测 49/51 层不配灌水），它们的账归月/年链
 *   （TD-20261115-SCENE-OWNL1 甲案线）。非 scene owner 恒 true。
 *   ★查询缓存：同一 (gameId,ownerId) 可出几十组合·每轮查一次即可。
 *   ★查不到场景/查不到配置 ⇒ **放行**（不擅自判死·照日窗闸「取不到 ⇒ 放行」同族）。
 */
const _sceneCfgCache = new Map();
async function _dayChainEligible(combo) {
  if (combo._id.ownerType !== 'scene') return true;
  const key = `${combo._id.gameId}|${combo._id.ownerId}`;
  if (!_sceneCfgCache.has(key)) {
    let eligible = true;
    try {
      const scene = await models.Scene.findOne({ gameId: combo._id.gameId, sceneId: combo._id.ownerId })
        .select('sceneId depth').lean();
      if (scene) {
        const depth = scenePath.getSceneDepth(scene);
        const cfg = scenePath.SCENE_CONDENSATION_CONFIG[depth];
        if (cfg && cfg.targetLayer !== 2) eligible = false;
      }
    } catch (e) {
      Logger.warn(`[SelfHeal] scene 层判定失败（放行·照取不到放行同族）: ${combo._id.ownerId} · ${e.message}`);
    }
    _sceneCfgCache.set(key, eligible);
  }
  return _sceneCfgCache.get(key);
}

/**
 * 扫描候选：L1 未归位（非 blocked·spacetime 数字型）按 saveId+owner+day 分组，
 * 与该 owner 该日已有 L2 的集合做**差集**（成法参照 %TEMP%\anwei-a1.js——★只作口径参照，
 * 本文件移植为 mongoose 调用、不依赖该 TEMP 路径·锁位档 §六-10）。
 * @returns {Promise<Array>} [{ _id:{gameId,saveId,ownerType,ownerId,year,month,day}, entryId }]
 */
async function _scanMissingDayCombos(saveIds) {
  const l1Match = {
    layer: 1,
    condensedTo: { $exists: false },
    'metadata.consolidationBlocked': { $ne: true },
    // ★2026-12-25 L-06 补功课：自愈重发扫描同样排除声明审计 tainted 珠（防 tainted 跳过后被自愈当未凝料重凝）
    'metadata.claimsAudit.tainted': { $ne: true },
    'spacetime.year': { $type: 'number' },
    'spacetime.month': { $type: 'number' },
    'spacetime.day': { $type: 'number' }
  };
  if (saveIds) l1Match.saveId = { $in: saveIds };
  const l1 = await models.ChronicleV2.aggregate([
    { $match: l1Match },
    { $group: {
      _id: {
        gameId: '$gameId', saveId: '$saveId', ownerType: '$ownerType', ownerId: '$ownerId',
        year: '$spacetime.year', month: '$spacetime.month', day: '$spacetime.day'
      },
      entryId: { $first: '$entryId' }
    }}
  ]);

  const l2Match = {
    layer: 2,
    'spacetime.year': { $type: 'number' },
    'spacetime.month': { $type: 'number' },
    'spacetime.day': { $type: 'number' }
  };
  if (saveIds) l2Match.saveId = { $in: saveIds };
  const l2 = await models.ChronicleV2.aggregate([
    { $match: l2Match },
    { $group: {
      _id: {
        saveId: '$saveId', ownerType: '$ownerType', ownerId: '$ownerId',
        year: '$spacetime.year', month: '$spacetime.month', day: '$spacetime.day'
      }
    }}
  ]);
  const l2set = new Set((Array.isArray(l2) ? l2 : []).map(x => _comboKey(x._id)));

  return (Array.isArray(l1) ? l1 : [])
    .filter(x => x && x._id && !l2set.has(_comboKey(x._id)) && !_isExcludedSaveId(x._id.saveId));
}

/**
 * 跑一轮自愈扫描（一次性入口·server.js listen 回调 60s 后调用）
 * @returns {Promise<Object>} { skipped?, candidates, resent } 汇总（供探针/测试对账）
 */
async function runScanOnce() {
  // 开关（令文 §四-6·回滚路径）
  if (process.env.CONSOLIDATION_SELF_HEAL === 'off') {
    Logger.info('[SelfHeal] CONSOLIDATION_SELF_HEAL=off · 本轮跳过');
    probe('自愈-扫描', '跳过=off（CONSOLIDATION_SELF_HEAL=off）');
    return { skipped: 'off', candidates: 0, resent: 0 };
  }
  // in-flight 锁（锁位档 R2）
  if (_scanning) {
    Logger.warn('[SelfHeal] 上一轮扫描仍在进行 · 本轮重入即跳');
    probe('自愈-扫描', '跳过=in-flight（上一轮未完成）');
    return { skipped: 'in-flight', candidates: 0, resent: 0 };
  }
  _scanning = true;
  try {
    const { mode, saveIds } = resolveTargetSaves();
    const scheduler = getCondensationScheduler();
    if (!scheduler) {
      probe('自愈-扫描', '跳过=调度器未加载');
      return { skipped: 'no-scheduler', candidates: 0, resent: 0 };
    }

    const combos = await _scanMissingDayCombos(saveIds);
    // 按档分组（节流口径 = 每档每轮 ≤50）
    const bySave = new Map();
    for (const c of combos) {
      const sid = c._id.saveId;
      if (!bySave.has(sid)) bySave.set(sid, []);
      bySave.get(sid).push(c);
    }

    let totalCandidates = 0;
    let totalResent = 0;
    const saveCache = new Map();

    for (const [saveId, list] of bySave) {
      // 存档 gameTime（窗判据·口径 §一-22：data.worldState.gameTime；gameId/userId 同源取档）
      let save = saveCache.get(saveId);
      if (save === undefined) {
        try {
          save = await models.UserSave.findById(saveId).select('gameId userId data.worldState.gameTime').lean();
        } catch (e) {
          Logger.warn(`[SelfHeal] 读存档失败（本档跳过）: ${saveId} · ${e.message}`);
          save = null;
        }
        saveCache.set(saveId, save);
      }
      const gt = save && save.data && save.data.worldState && save.data.worldState.gameTime;
      const saveAxis = gt ? toGameDayAxis(gt) : null;

      const skipped = { '无存档': 0, '日轴不可用': 0, '窗未闭合': 0, '层不配': 0 };
      const closed = [];
      for (const c of list) {
        if (!save) { skipped['无存档']++; continue; }
        // ★精炼（雷裁「滤 depth≠6 空转」）：月/年级场景不进日级重发（它们的账在月/年链）
        if (!(await _dayChainEligible(c))) { skipped['层不配']++; continue; }
        const comboAxis = toGameDayAxis({ year: c._id.year, month: c._id.month, day: c._id.day });
        if (!Number.isFinite(comboAxis) || comboAxis <= 0 || !Number.isFinite(saveAxis) || saveAxis <= 0) {
          skipped['日轴不可用']++;
          continue;
        }
        // ★窗判（镜像 condenserQueue.js:787：saveAxis > taskAxis ⇒ 窗已闭合 ⇒ 补；否则不碰当日）
        if (!(saveAxis > comboAxis)) { skipped['窗未闭合']++; continue; }
        closed.push({ combo: c, axis: comboAxis });
      }

      closed.sort((a, b) => a.axis - b.axis);   // 按日升序（先旧后新）
      totalCandidates += closed.length;

      let resent = 0;
      let throttled = 0;
      for (const { combo } of closed) {
        if (resent >= MAX_RESEND_PER_SAVE_PER_RUN) { throttled++; continue; }
        try {
          await scheduler.route({
            event: 'day_consolidation',
            bead: {
              entryId: combo.entryId,
              layer: 1,
              layerType: 'hour',
              spacetime: { year: combo._id.year, month: combo._id.month, day: combo._id.day }
            },
            gameId: save.gameId || combo._id.gameId,
            saveId,
            ownerType: combo._id.ownerType,
            ownerId: combo._id.ownerId,
            userId: save.userId ? String(save.userId) : null
          });
          resent++;
        } catch (e) {
          Logger.warn(`[SelfHeal] 重发失败（跳过本组合）: ${combo._id.ownerType}/${combo._id.ownerId} `
            + `${combo._id.year}-${combo._id.month}-${combo._id.day} · ${e.message}`);
        }
      }
      totalResent += resent;
      probe('自愈-扫描', `档=${String(saveId).slice(-8)} 候选=${closed.length} 重发=${resent}`
        + ` 跳过=无存档${skipped['无存档']}/日轴${skipped['日轴不可用']}/窗未闭合${skipped['窗未闭合']}/层不配${skipped['层不配']}`
        + (throttled ? ` 节流=${throttled}` : ''));
    }

    if (bySave.size === 0) {
      probe('自愈-扫描', `mode=${mode} 候选=0 重发=0（无 L1 未归位且无 L2 的组合）`);
    }
    Logger.info(`[SelfHeal] 扫描完成 mode=${mode} 档=${bySave.size} 候选=${totalCandidates} 重发=${totalResent}`);
    return { candidates: totalCandidates, resent: totalResent };
  } catch (err) {
    Logger.error('[SelfHeal] 扫描异常（不阻塞主流程）:', err.message);
    return { error: err.message, candidates: 0, resent: 0 };
  } finally {
    _scanning = false;
  }
}

/** 测试专用：重置 in-flight 锁（生产不调用） */
function _resetForTest() {
  _scanning = false;
}

// ★周期扫描（2026-11-16 雷裁「周期扫描开关……这部分可以做」·首轮「先扫描根据情况而定」的续裁）：
//   默认 30 分钟一轮（`CONSOLIDATION_SELF_HEAL_INTERVAL` 毫秒覆盖·登记给雷调）；`off` 全关；
//   in-flight 锁（`_scanning`）防交叠——一轮没跑完，下一轮空转跳（不重入）。
//   ★句柄 `.unref()`（不挡进程退出·QM 保底扫描同族）；重复调用幂等（只排一次）。
const DEFAULT_SELF_HEAL_INTERVAL_MS = 30 * 60 * 1000;
let _periodicHandle = null;

/**
 * 启动周期扫描（幂等·返回 timer 句柄或 null）
 * @returns {NodeJS.Timeout|null}
 */
function startPeriodicScan() {
  if (process.env.CONSOLIDATION_SELF_HEAL === 'off') {
    Logger.info('[SelfHeal] 周期扫描未启动（CONSOLIDATION_SELF_HEAL=off）');
    return null;
  }
  if (_periodicHandle) return _periodicHandle;   // ★幂等：只排一次
  const ms = Number(process.env.CONSOLIDATION_SELF_HEAL_INTERVAL) > 0
    ? Number(process.env.CONSOLIDATION_SELF_HEAL_INTERVAL)
    : DEFAULT_SELF_HEAL_INTERVAL_MS;
  _periodicHandle = setInterval(() => {
    if (_scanning) return;   // ★上一轮未跑完 ⇒ 本轮空转跳（不重入·锁在 runScanOnce finally 里放）
    runScanOnce().catch(e => Logger.warn('[SelfHeal] 周期扫描异常（不阻塞）:', e.message));
  }, ms);
  if (typeof _periodicHandle.unref === 'function') _periodicHandle.unref();
  Logger.info(`[SelfHeal] 周期扫描已启动：每 ${Math.round(ms / 60000)} 分钟一轮（CONSOLIDATION_SELF_HEAL_INTERVAL 可调）`);
  probe('自愈-扫描', `周期启动 间隔=${Math.round(ms / 60000)} 分钟`);
  return _periodicHandle;
}

/** 停止周期扫描（测试/关停用） */
function stopPeriodicScan() {
  if (_periodicHandle) { clearInterval(_periodicHandle); _periodicHandle = null; }
}

module.exports = {
  runScanOnce,
  startPeriodicScan,
  stopPeriodicScan,
  DEFAULT_SELF_HEAL_SAVES,
  DEFAULT_SELF_HEAL_INTERVAL_MS,
  MAX_RESEND_PER_SAVE_PER_RUN,
  resolveTargetSaves,
  _resetForTest
};
