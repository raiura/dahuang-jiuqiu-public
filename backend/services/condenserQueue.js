const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
const consolidationEngine = require('./consolidationEngine');
const models = require('../models');
const scenePath = require('../utils/scenePath');
// ★TD-20261001-DINGTRIGGER 丁案：游戏内日轴（**唯一权威换算**·雷 2026-09-17 定音「一切'距今多久'的
//   衰减/距离计算，其轴必须是游戏内天数」）。日窗闭合闸用它把 (年,月,日) 折成可比较的整数日，
//   ★不自己乘 12/30 —— 历法常量只在 `config/time-hierarchy.js` 一处（判例：权威表不复制）。
const { toGameDayAxis } = require('../config/time-hierarchy');

/**
 * ★TD-20261001-MAINSTEP1 件①：场景凝练**源池上限**（批 2026-10-01 逐字「加 `POOL_MAX=12` 超限亮日志」）。
 * 语义 = "单次场景凝练最多吃进几颗源珠"；★超限**必须 `Logger.warn` 并列出被砍的 `entryId`**（禁静默截断）。
 * 取值依据（实取 `galgame.chronicle-v2`·2026-10-01）：归并后单组最大 **6** 颗 ⇒ 12 是 2× 余量。
 *
 * ★★G-5（TD-20261115-REG4-GOV · 雷 2026-11-16：「理论上我们一个月的数据应该都会进入月凝练」）：
 *   `POOL_MAX=12` 是**日池**的形（12 辰→1 日）；**月/年池按月窗自然上界放行为 30**——
 *   普通一个月的全部源珠**全量进**（今日最大池=30·无截断）；>30 只作病态堆积保险丝（仍 warn 亮被砍）。
 *   ⇒ 「保早 vs 保晚」方向之争对**全部现存数据**消解（不截断就没有方向问题）。
 */
const POOL_MAX = 12;
const POOL_MAX_MONTH_YEAR = 30;

/**
 * ★★「角色行迹」判定 —— **唯一出处**（`会典 85 §四 正模板甲：抽唯一出处`）
 *
 * ── 为什么抽出来（2026-10-08 · `TD-20261008-VOICE-BEAD` B2）───────────────────
 *   本判定原在本文件**两处各写一遍**（产出出口与幂等出口）⇒ 正是 `会典 85` 形态①
 *   「**同一语义多处实现**」。★两处必须同答案 ⇒ 抽成**唯一出处**（同 `decisionTrace.lastYaoChange*` 正模板）。
 *
 * ── 为什么包含 `'message'`（传音珠）────────────────────────────────────────────
 *   ★雷 2026-10-08 定音：「传音本身也是珠子，会进入玩家和 NPC 的对话链路的珠子」·并裁
 *   **「显式纳入」** —— 传音进她的记忆链 / 决断输入 / 日凝练，从"**意外通了**"改为"**设计通了**"。
 *   传音珠 = `ownerType:'character'` + `layer:1` ⇒ 在本白名单补入之前：她会因"这一天只传了一句话"
 *   被判为**骨架日**（`skeletonDay:true`）⇒ ★观测哨点失真（"她什么都没做"的假象）。
 *   ⇒ 本白名单**显式**补入 `'message'`。
 *
 * ── 口径边界（★不许顺手扩大）──────────────────────────────────────────────────
 *   只收"**她实际从事 / 经历过**"的角色行迹珠。★**不收**世界心跳 / 时间推进类
 *   （`qi_tide`/`world_event`/`faction_change`/`celestial_change`/`silence` …）——
 *   那些是"**世界在动**"，不是"**她在动**"（雷 2026-08-17 定音：骨架日 ≠ 无对话，而是**无任何角色行迹**）。
 * @param {Array} beads 当日的 L1 珠
 * @returns {Boolean} 是否存在角色行迹
 */
function _hasCharacterTrace(beads) {
  return (beads || []).some(b =>
    b.ownerType === 'character' &&
    [
      'move', 'social', 'dialogue', 'subjective_sensing', 'state_change', 'relationship', 'activity',
      // ★2026-10-08 定音「显式纳入」：传音珠（她传来的一句话 / 一件物）
      'message'
    ].includes(b.eventType)
  );
}

/**
 * CondenserQueue 异步凝练队列
 * 职责：
 * - 后台异步执行凝练任务，不阻塞主流程
 * - 失败重试机制
 * - 按时间窗口批量处理
 *
 * 皇极经世书层级：L0=刻 L1=辰 L2=日 L3=月 L4=年 L5=世 L6=运 L7=会 L8=元
 * 当前使用：辰(L1) → 日(L2) → 月(L3) → 年(L4)
 */
class CondenserQueue {
  constructor() {
    this.queue = [];
    this.processing = false;
    this.retryLimit = 3;
    this.maxBatchSize = 10;

    // ═══ GW-009 并行化（TD-QUEUE-20260818，雷定音：分层不止角色级+必须并行化）═══
    // 轨道并发分离：RULE 轨（世界凝练 consolidateWorld 纯规则，零 AI）高并发；
    // AI 轨（character/player/scene/object 走 ModelProvider 云端）低并发限流保护
    this.trackConcurrency = { RULE: 8, AI: 3 };
    // 同 owner 在飞任务登记：ownerKey -> [{ type, year, month, day }]
    // 保序规则：同 owner 日任务可并行（日窗互不干扰）；月任务阻塞于同 owner 同月在飞日任务；
    // 年任务阻塞于同 owner 同年在飞月/日任务——防月/年凝练漏读未凝练的下层珠
    this._inflightByOwner = new Map();
    this._inflightByTrack = { RULE: 0, AI: 0 };
    this._inflightPromises = new Set();
    this._drainStart = null;   // 排干探针计时
    this._drainCount = 0;

    // ★TD-20261008-QUEUESUMMARY 件乙：**批次汇总计数**（一处累加 · 批次末一行汇总）
    //   为什么：本队列的静默出口有 11 处，其中 6 处只有 `Logger.debug`（生产不落盘）——
    //   ⇒ 冷队列「进 26 出 3」这类差额在生产日志里**无法归因**（实取 2026-10-08 15:46:49 实例）。
    //   形制：**不给每个 return 各打一行**（那会把日志刷爆），改为「计数累加 + 批次末汇总一行」。
    //   ★清零：唯一清零点在 `_processQueue()` 的 finally（与 `_drainStart`/`_drainCount` 同处）——
    //     见那里的「清零说明」，跨批次不串数。
    //   ★字段含义逐格见 `_batchSummaryLine()`。
    this._batch = this._newBatchCounters();
  }

  /**
   * ★TD-20261008-QUEUESUMMARY：批次计数器初值（每格含义见 `_batchSummaryLine()`）
   */
  _newBatchCounters() {
    return {
      in: 0,            // 进：本批 add() 受理数（含被入口去重挡下的）
      dupDropped: 0,    // 去重：同 type+owner+saveId+时间窗 已在队/在飞 ⇒ 入口即退（:155-168）
      winGate: 0,       // 窗闸：日窗未闭合 ⇒ 退让（_isDayWindowOpen 为真）
      noSource: 0,      // 无料：源池 0 颗 / 无有效珠（日窗口无珠 · 场景池空 · world 全 silence · 月/年无珠）
      silentOnly: 0,    // 全静默：源珠全 `_emptyBead`（含通用支「仅 1 颗静默珠」）
      idem: 0,          // 幂等：该窗已有目标层珠 ⇒ 只做 condensedTo 归位、不重复凝练
      cfgMissing: 0,    // 无配置：scene depth 无凝练配置 / level 未知
      sceneMissing: 0,  // 场景缺：Scene.findOne 未命中
      layerMismatch: 0, // 层不配：config.targetLayer ≠ 本次 level 的目标层
      engineNull: 0,    // 引擎空：consolidate* 返回 null（原为**全静默 return**）
      fail: 0,          // 失败：任务抛错（含重试各次）
      unknown: 0,       // 未知：未知任务类型
      escalated: 0      // 上达：本批成功写出的上达副本数（_escalateToParentScene 建成）
    };
  }

  /**
   * ★TD-20261008-QUEUESUMMARY：批次汇总片段（接在 `[观外实测][队列-排干]` 同一行尾）
   *
   * 逐格含义（★每格可对账）：
   *   · 进 = 本批 `add()` 受理数（**含**被入口去重挡下的）
   *   · 出 = 本批**实际启动并跑完**的任务数（= 原 `_drainCount`；逐次重试各计一次）
   *   · 产 = `出 − Σ原因` = 走到「建成珠子」那一步的任务数（★自校格：为负 ⇒ 计数器有漏或有重）
   *   · 去重 = 同 type+owner+saveId+时间窗 已在队/在飞 ⇒ 入口即退（`:add()` 内）
   *   · 窗闸 = 日窗未闭合·退让（`_isDayWindowOpen` 为真）
   *   · 无料 = 源池 0 颗 / 无有效珠（日窗口无珠 · 场景池空 · world 全 silence · 月/年无珠）
   *   · 全静默 = 源珠全 `_emptyBead`（含通用支「仅 1 颗静默珠」）
   *   · 幂等 = 该窗已有目标层珠 ⇒ 只做 `condensedTo` 归位、不重复凝练
   *   · 无配置 = scene depth 无凝练配置 / level 未知
   *   · 场景缺 = `Scene.findOne` 未命中
   *   · 层不配 = `config.targetLayer ≠ 本次 level 的目标层`
   *   · 引擎空 = `consolidate*` 返回 null（★改前是**全静默 return**，无任何日志）
   *   · 失败 = 任务抛错（含重试各次）· 未知 = 未知任务类型
   *   · 上达 = 本批成功写出的上达副本数（非任务出口，是产出侧副作用计数）
   *
   * ★不变式（本批无"重试冷却滞留跨批"时）：`进 − 去重 ≡ 出` · `出 ≡ 产 + Σ原因`。
   * ★口径边界：本汇总在**队列层**，**不含** `chronicleService.recordSceneEvent` 的
   *   「非最小凝练单元 ⇒ 事件直接上达父场景」——那是**写口**，不是队列出口（实读：`chronicleService.js:1137`）。
   */
  _batchSummaryLine() {
    const b = this._batch;
    const reasonSum = b.winGate + b.noSource + b.silentOnly + b.idem
      + b.cfgMissing + b.sceneMissing + b.layerMismatch + b.engineNull + b.fail + b.unknown;
    return ` | 进 ${b.in} 出 ${this._drainCount} 产 ${this._drainCount - reasonSum}`
      + ` · 去重 ${b.dupDropped} · 窗闸 ${b.winGate} · 无料 ${b.noSource} · 全静默 ${b.silentOnly}`
      + ` · 幂等 ${b.idem} · 无配置 ${b.cfgMissing} · 场景缺 ${b.sceneMissing} · 层不配 ${b.layerMismatch}`
      + ` · 引擎空 ${b.engineNull} · 失败 ${b.fail} · 未知 ${b.unknown} · 上达 ${b.escalated}`;
  }

  /**
   * 添加任务到队列
   */
  add(task) {
    // GW-009 复审#4（2026-08-18 三岗暗卫）：多触发源同窗双入队 + 日∥日放行 →
    // _handleConsolidateDay 的 check-then-act 幂等失效，可双产日珠（违反「一日一 owner 一日珠」）。
    // 入队即按 type+ownerKey+时间窗查重（待处理队列 + 在飞任务）。
    const key = this._ownerKey(task);
    const sameWindow = (t) => t && t.type === task.type
      && this._ownerKey(t) === key
      && t.year === task.year && t.month === task.month && t.day === task.day;
    const isDup = this.queue.some(sameWindow)
      || (this._inflightByOwner.get(key) || []).some(f => f.type === task.type
        && f.year === task.year && f.month === task.month && f.day === task.day);
    if (isDup) {
      // ★TD-20261008-QUEUESUMMARY：**去重 = 队列入口的第一种出口**（原只有 `Logger.debug` ⇒ 生产不落盘）。
      //   ★只在批次开着时计（`_drainStart !== null`）：去重判据读的正是「在队/在飞」，两者非空 ⇒ 必有批次在跑；
      //     唯一例外是 `:290` 死锁退出后（队列残留、无批次）——那时**不计**，避免串进下一批。
      if (this._drainStart !== null) {
        this._batch.in++;
        this._batch.dupDropped++;
      }
      Logger.debug(`[CondenserQueue] 同窗任务已存在，去重跳过: ${task.type} ${key} ${task.year}-${task.month}-${task.day}`);
      return;
    }
    // ★TD-20261008-QUEUESUMMARY：进 = 本批 add() 受理数。本路径**必定开批**
    //   （push 之后立即 `_processQueue()`；其唯一早退条件「已有批次在跑」那时批次已开）⇒ 无条件计入是安全的。
    this._batch.in++;

    this.queue.push({
      ...task,
      // GW-009 复审#1：重试 re-add 不得归零 retryCount（此前固定写 0 → retryLimit 死代码、失败任务每 5s 无限重试）
      retryCount: task.retryCount || 0,
      addedAt: task.addedAt || new Date()
    });
    Logger.debug(`[CondenserQueue] 任务入队，当前队列长度: ${this.queue.length}`);
    this._processQueue();
  }

  /**
   * 处理队列（不阻塞主流程）
   * GW-009（TD-QUEUE-20260818）：串行 while → 受控并行工人池。
   * 取任务优先级：hot > warm > cold > FIFO；轨道并发上限分离；同 owner 保序（见 constructor 注）。
   * 无可启动任务但有在飞任务时，等任意一个在飞任务完成后重扫（不丢任务、不死等）。
   */
  _ownerKey(task) {
    return `${task.ownerType}/${task.ownerId}/${task.saveId || ''}`;
  }

  _phaseOf(type) {
    return { consolidate_day: 1, consolidate_month: 2, consolidate_year: 3 }[type] || 1;
  }

  _trackOf(task) {
    if (task.track === 'RULE' || task.track === 'AI') return task.track;
    // track 缺失时保守归类：world 纯规则零 AI；character/player/scene/object 均可能走 ModelProvider
    return task.ownerType === 'world' ? 'RULE' : 'AI';
  }

  _isBlocked(task) {
    // 相位规则（GW-009 复审#3 修复，含死锁规避）：
    // - 月阻于同月「在飞∥在队」日任务（在队扫描覆盖重试 _notBefore 窗口——失败任务在飞登记已清，
    //   若不扫在队，月任务会在重试延迟窗内抢跑漏读该日且永久不可补）
    // - 年阻于同年「在飞∥在队」月/日任务
    // - 日任务只阻于「在飞」月/年任务（晚到日不撞月/年快照）——**不扫在队月/年**：
    //   月任务本就排在日任务身后等它，若日反过来被在队月阻住即成循环死锁（测试实证）
    const scan = (f, isInflight) => {
      const fPhase = this._phaseOf(f.type);
      if (task.type === 'consolidate_day') {
        if (!isInflight) return false;   // 日任务不看在队高相位（防死锁）
        if (fPhase === 2 && f.year === task.year && f.month === task.month) return true;
        if (fPhase === 3 && f.year === task.year) return true;
      } else if (task.type === 'consolidate_month') {
        if (fPhase === 1 && f.year === task.year && f.month === task.month) return true;
        if (fPhase === 3 && f.year === task.year) return true;
      } else if (task.type === 'consolidate_year') {
        if (fPhase <= 2 && f.year === task.year) return true;
      }
      return false;
    };
    const key = this._ownerKey(task);
    const inflight = this._inflightByOwner.get(key);
    if (inflight && inflight.some(f => scan(f, true))) return true;
    if (this.queue.some(t => t && this._ownerKey(t) === key && scan(t, false))) return true;
    return false;
  }

  _launch(task, track) {
    const key = this._ownerKey(task);
    const rec = { type: task.type, year: task.year, month: task.month, day: task.day };
    if (!this._inflightByOwner.has(key)) this._inflightByOwner.set(key, []);
    this._inflightByOwner.get(key).push(rec);
    this._inflightByTrack[track]++;

    const p = this._processSingle(task)
      .catch(() => { /* _processSingle 内部已捕 */ })
      .finally(() => {
        const arr = this._inflightByOwner.get(key) || [];
        const i = arr.indexOf(rec);
        if (i >= 0) arr.splice(i, 1);
        if (arr.length === 0) this._inflightByOwner.delete(key);
        this._inflightByTrack[track]--;
        this._inflightPromises.delete(p);
        this._drainCount++;
      });
    this._inflightPromises.add(p);
  }

  async _processQueue() {
    if (this.processing) return;
    if (this.queue.length === 0 && this._inflightPromises.size === 0) return;

    this.processing = true;
    if (this._drainStart === null) this._drainStart = Date.now();
    const PRI = { hot: 0, warm: 1, cold: 2 };
    try {
      while (this.queue.length > 0 || this._inflightPromises.size > 0) {
        // 按 hot>warm>cold、同级 FIFO 生成取任务顺序
        const order = this.queue.map((_, i) => i)
          .sort((a, b) => ((PRI[this.queue[a]?.priority] ?? 1) - (PRI[this.queue[b]?.priority] ?? 1)) || (a - b));

        let started = 0;
        for (const idx of order) {
          const task = this.queue[idx];
          if (!task) continue;
          if (task._notBefore && task._notBefore > Date.now()) continue;  // 重试冷却中
          const track = this._trackOf(task);
          if ((this._inflightByTrack[track] || 0) >= this.trackConcurrency[track]) continue;
          if (this._isBlocked(task)) continue;
          this.queue[idx] = null;
          started++;
          this._launch(task, track);
        }
        this.queue = this.queue.filter(Boolean);

        if (started === 0 && this._inflightPromises.size > 0) {
          // 剩余任务全被阻（保序/轨道满）——等任意在飞任务完成后重扫
          await Promise.race([...this._inflightPromises]);
        } else if (started === 0 && this.queue.length > 0) {
          // 无在飞但队列非空：只剩重试冷却中的任务——睡到最早唤醒点（防 busy loop / 提前判排干）
          const wakes = this.queue.map(t => t._notBefore || 0).filter(Boolean);
          const nextWake = wakes.length ? Math.min(...wakes) : 0;
          if (nextWake > Date.now()) {
            await new Promise(r => setTimeout(r, Math.min(nextWake - Date.now(), 30000)));
          } else {
            // 兜底：无冷却、无在飞、全部受阻——保序规则异常，退出等下次 add() 再扫（防死循环）
            Logger.error('[CondenserQueue] 队列疑似死锁：全部任务受阻且无在飞，退出主循环（任务保留）');
            break;
          }
        }
      }
    } catch (err) {
      Logger.error('[CondenserQueue] 队列处理异常:', err.message);
    } finally {
      this.processing = false;
      // 观外实测探针：队列排干（含在飞全落）——快进实测的延迟量化锚
      if (this._drainStart !== null) {
        // ★TD-20261008-QUEUESUMMARY 件乙：在**同一个出口**追加**批次汇总**。
        //   ★不新增第二行：原前缀「处理 N 任务 | 耗时 Xs」**逐字保留**（旧 grep / 实测手顺不受影响），
        //     汇总片段以 ` | ` 接在同一行尾——"队列排干"与"批次汇总"永远同生共死，不会一个有一个没有。
        probe('队列-排干', `处理 ${this._drainCount} 任务 | 耗时 ${((Date.now() - this._drainStart) / 1000).toFixed(1)}s`
          + this._batchSummaryLine());
        // ★★清零说明（防跨批次串数）：`_batch` 与 `_drainStart`/`_drainCount` **同生同灭**——
        //   批次开 = `_processQueue()` 进入循环体前置 `_drainStart`（本批第一次 add 触发的）；
        //   批次闭 = 本 finally 归零。⇒ 计数只在"批次开着"这一段内累加。
        //   ★出口去重那一格另有一道 `_drainStart !== null` 守卫（`:add()` 内），见那里的注。
        this._batch = this._newBatchCounters();
        this._drainStart = null;
        this._drainCount = 0;
      }
    }
  }

  /**
   * 处理单个任务
   */
  async _processSingle(task) {
    try {
      Logger.debug(`[CondenserQueue] 开始处理: ${task.type}, ${task.entryId}`);

      // DEBT-14：userId 缺失时回退到存档归属（与 triggerDayConsolidation 同源兜底）。
      // 这是所有凝练任务（日/月/年、跨天触发/单珠入队/重试）的单一咽喉点：
      // 无认证调用或 Token 过期时 userId 为空 → AIConfigResolver 不被调用
      // → 静默降级为兜底摘要 + Embedding 失败。存档归属来自数据库，可信。
      if (!task.userId && task.saveId) {
        try {
          const save = await models.UserSave.findById(task.saveId).lean();
          if (save?.userId) {
            task.userId = save.userId.toString();
            Logger.info('[CondenserQueue] task.userId 缺失，回退存档归属 userId');
          }
        } catch (lookupErr) {
          Logger.warn('[CondenserQueue] 存档归属 userId 回退失败（按原样继续）:', lookupErr.message);
        }
      }

      // ★2026-11-14（雷定「测试工具莫污染叙事」）：**测试工具产物不进凝练**。
      //   为什么：测试工具落的是**真珠**（形态与真实认出完全一致），凝练会把它当剧情 →
      //   端详事故（AI 编出"荒逆立在断碑前…"）会原样复发。
      //   判据单源：珠上 `metadata.testTool === true`（由 objectRecognitionService 写入）。
      if (task && task.entryId) {
        try {
          const { ChronicleV2 } = require('../models');
          const b = await ChronicleV2.findOne({ entryId: task.entryId }).select('metadata').lean();
          if (b && b.metadata && b.metadata.testTool) {
            try { require('../utils/probeLogger').probe('凝练-跳过', `珠=${task.entryId} 原因=测试工具产物`); } catch (_) { /* 静默 */ }
            Logger.info(`[CondenserQueue] 跳过测试工具产物: ${task.entryId}`);
            return;
          }
        } catch (_) { /* 守卫读取失败不阻塞主队列 */ }
      }

      switch (task.type) {
        case 'consolidate_day':
          await this._handleConsolidateDay(task);
          break;
        case 'consolidate_month':
          await this._handleConsolidateMonth(task);
          break;
        case 'consolidate_year':
          await this._handleConsolidateYear(task);
          break;
        default:
          this._batch.unknown++;   // ★TD-20261008-QUEUESUMMARY：未知任务类型（出口①）
          Logger.warn(`[CondenserQueue] 未知任务类型: ${task.type}`);
      }

      Logger.info(`[CondenserQueue] 任务完成: ${task.entryId}`);
    } catch (err) {
      // ★TD-20261008-QUEUESUMMARY：失败（出口②·逐次重试各计一次——与「出」口径一致：每次尝试都算一个"出"）
      this._batch.fail++;
      // 可观测性（2026-08-17）：错误详情落盘——此前只打 entryId（scheduler 任务常为 undefined），
      // 角色日凝练「任务失败: undefined」无法归因（QMZ 同族：QMZ-20260813-003 双空不落盘）
      const errDetail = err?.stack || err?.message || JSON.stringify(err) || '未知错误';
      Logger.error(`[CondenserQueue] 任务失败: ${task.entryId || task.beadId || task.ownerType + '/' + task.ownerId}, 重试 ${task.retryCount}/${this.retryLimit}`);
      Logger.error(`[CondenserQueue] 失败详情: ${errDetail.slice(0, 500)}`);
      task.retryCount += 1;

      if (task.retryCount < this.retryLimit) {
        // GW-009 复审#3：重试不再 setTimeout 体外 re-add（在飞登记已清，保序看不见它，
        // 同月月任务会在重试延迟窗内抢跑漏读）。改队内留存 + _notBefore 冷却——
        // _isBlocked 在队扫描可见，月/年任务正确受阻；冷却到点由主循环唤醒。
        task._notBefore = Date.now() + 5000 * task.retryCount;
        this.queue.push(task);
        this._processQueue();
      } else {
        Logger.error(`[CondenserQueue] 任务重试次数用尽，放弃: ${task.entryId || task.ownerType + '/' + task.ownerId}`);
      }
    }
  }

  /**
   * 场景空间凝练通用处理（Task-SCENE-01 新增）
   *
   * @param {Object} task - 凝练任务
   * @param {String} level - 'day' | 'month' | 'year'
   */
  /**
   * ★WAVE2/P-5：凝练珠 `spacetime` 形状归一（**只治新写·旧珠不回填**）
   *
   * · L3 月珠：`day = null`（与 character/player 月珠同形）
   * · L4 年珠：`month = null` 且 `day = null`
   * · L2 日珠：**原样不动** —— P3 反核 D-1：缺这个守卫会把日珠 `day` 也归 null，
   *   而真库 58 颗日珠 `day` 全非空、日支幂等查询（`_handleSceneConsolidate` 上方按
   *   `spacetime.day` 找既有珠）会因此**查不到** ⇒ 可重复建珠。
   *
   * @param {'day'|'month'|'year'} level 目标层级
   * @param {Object} condensed 引擎产出（原地改 `spacetime`）
   * @returns {Object} condensed
   */
  static _normalizeCondensedSpacetime(level, condensed) {
    if (!condensed || !condensed.spacetime) return condensed;   // 引擎产出无 spacetime ⇒ 不造字段
    if (level === 'day') return condensed;                      // ★D-1 守卫：日珠不归一
    condensed.spacetime = { ...condensed.spacetime, day: null };
    if (level === 'year') condensed.spacetime.month = null;
    return condensed;
  }

  async _handleSceneConsolidate(task, level) {
    const scene = await models.Scene.findOne({ gameId: task.gameId, sceneId: task.ownerId });
    if (!scene) {
      this._batch.sceneMissing++;   // ★TD-20261008-QUEUESUMMARY：场景缺
      Logger.warn(`[CondenserQueue] 场景凝练：场景未找到 ${task.ownerId}`);
      return;
    }

    const depth = scenePath.getSceneDepth(scene);
    const config = scenePath.SCENE_CONDENSATION_CONFIG[depth];

    if (!config) {
      this._batch.cfgMissing++;   // ★TD-20261008-QUEUESUMMARY：无配置（depth 不在六层表内）
      Logger.warn(`[CondenserQueue] 场景凝练：${task.ownerId} depth=${depth} 无凝练配置`);
      return;
    }

    // 确定源珠子层级和目标层级
    let sourceLayer, timeQuery, targetLayer, targetLayerType;
    switch (level) {
      case 'day':
        sourceLayer = 1;
        timeQuery = {
          'spacetime.year': task.year,
          'spacetime.month': task.month,
          'spacetime.day': task.day
        };
        targetLayer = 2;
        targetLayerType = 'day';
        break;
      case 'month':
        sourceLayer = 2;
        timeQuery = {
          'spacetime.year': task.year,
          'spacetime.month': task.month
        };
        targetLayer = 3;
        targetLayerType = 'month';
        break;
      case 'year':
        sourceLayer = 3;
        timeQuery = {
          'spacetime.year': task.year
        };
        targetLayer = 4;
        targetLayerType = 'year';
        break;
      default:
        this._batch.cfgMissing++;   // ★TD-20261008-QUEUESUMMARY：无配置（level 未知）
        Logger.warn(`[CondenserQueue] 场景凝练：未知层级 ${level}`);
        return;
    }

    // 检查当前层级的凝练配置是否匹配该 depth
    if (config.targetLayer !== targetLayer) {
      this._batch.layerMismatch++;   // ★TD-20261008-QUEUESUMMARY：层不配（出口·原只有 Logger.debug）
      Logger.debug(`[CondenserQueue] 场景 ${task.ownerId} depth=${depth} 的${level}凝练配置不匹配（targetLayer=${config.targetLayer} vs ${targetLayer}），跳过`);
      return;
    }

    // ① 收集子场景已上达珠子（如果是父场景）
    let sourceBeads = [];
    // ★TD-20261115-SCENE-OWNL1 件②（甲案·Q1=甲·D-1 定音①「无子=地点」）：
    //   childSceneIds **提升可见**（判空置 []）——month 支 depth 恒=5（层不配闸 :455-459 早退其余），
    //   `config.childDepth` 恒=depth+1（六层表）⇒ 地点判定**零新增查询**：直接复用 :464 同参同果的返回值
    //   （锁位档 §二-②-1）。★本判定只在 month 支成立——day/year 支各自深度门不同，勿越支引用。
    let childSceneIds = [];
    if (config.childDepth) {
      // ★★TD-20261116-SM67 甲案（雷裁·「坊市就是星落镇·平层于落星剑宗」·WATCH-20261116-SM67）：
      //   凝练链的父子料源解析换 **parentRef 权威树**（`getChildrenByParentRef`——层级语义一律
      //   parentRef（SM-2 勘明））——治轩辕天都年池子女支恒空（前缀子=0）+ 青丘世池缺坊市
      //   （前缀子缺 fangshi）两例；实测爆炸半径=全库仅 2 个父集合变（皆补不损·其余 87 同等）。
      childSceneIds = await scenePath.getChildrenByParentRef(
        models.Scene, task.gameId, task.ownerId, config.childDepth
      );
      for (const childId of childSceneIds) {
        const childBeads = await models.ChronicleV2.find({
          gameId: task.gameId,
          saveId: task.saveId,
          ownerType: 'scene',
          ownerId: childId,
          layer: sourceLayer,
          condensedTo: { $exists: false },
          'metadata.escalationType': { $exists: false },
          // ★★G2.5-B1（P1 §一 B1-7）：变爻态珠永不被凝练 ⇒ 永不写 condensedTo ⇒ 若不过滤会天天重取。
          'metadata.consolidationBlocked': { $ne: true },
          // ★2026-12-25 L-06 补功课：声明审计 tainted 珠不进源池（同时不参与 condensedTo 归位）
          'metadata.claimsAudit.tainted': { $ne: true },
          ...timeQuery
        }).sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1 });
        sourceBeads.push(...childBeads);
      }
    }

    // ★TD-20261001-MAINSTEP1 件①（治 SCENECHAIN2 断点 D·★批 2026-10-01「重启后端，按你的建议定章」）：
    //   源池取数由 **`ownerId` 精确** 改为 **`ownerId ∈ 同层祖先链`**（归并键 = `scenePath.getSameLayerAncestors`）。
    //   ★承重行 = 下面那一行 `ownerId: { $in: sceneOwnerIds }` —— 改回 `ownerId: task.ownerId` ⇒ 本批锚必红。
    //   ★★口径与实测（★别把"改了"读成"见效了"·③-7）：
    //     ① 归并键的**依据**（不新造概念）：`utils/scenePath.js` 六层表把 depth(1~6) 与 targetLayer(7~2)
    //        **一一对应**；本处只收"**同 targetLayer**"的祖先 ⇒ **跨层必不混入**——depth 6 的日任务恒不吞
    //        depth 5 的父场景珠（父场景的月料是子场景的**上达珠**，另有 `config.childDepth` 支去取）；
    //     ② 真库（2026-10-01 实取 `galgame.chronicle-v2`）：scene 珠 ownerId 段数**只有 5 与 6**
    //        （`depth 6 → targetLayer 2`、`depth 5 → targetLayer 3`，**均无同层更浅祖先**）
    //        ⇒ 本行**恒等价于** `ownerId: { $in: [task.ownerId] }`。⇒ ★**对存量零 delta**（不是"改坏了"，
    //        是"定理上等价"）；本件的验收读数见回执的"零 delta 对拍"。
    //     ③ ★**降级守卫**（不是可选项）：本行必须容忍"`scenePath` 上还没有这个函数"的形态——
    //        既有测试套件（`tests/scene-consolidation.integration.test.js:19`）**整模块替身** `scenePath`
    //        ⇒ 替身上没有 `getSameLayerAncestors`；★生产上"声明了但进程跑的是旧码"同族
    //        （判例 §八.8「改了代码 ≠ 进程跑的是新码」）。降级语义 = **旧的精确取数**（= 本件前的行为）。
    const sceneOwnerIds = (typeof scenePath.getSameLayerAncestors === 'function')
      ? scenePath.getSameLayerAncestors(task.ownerId)
      : null;

    // ★TD-20261115-SCENE-OWNL1 件②（承重行·甲案本体）：
    //   **地点**（D-1 派生：month 支 + 无子女）的月池本场景支补 own-L1 源——
    //   它们自己的事件珠（dialogue 等叙事珠）从此进得了自己的月珠；**域（有子）与
    //   depth-4/depth-6 一律不动**（isPlace=false ⇒ 查询参数逐字同今）；上达机制一根毫毛不动
    //   （上达管子女的料·own-L1 管自己的料·两条渠）。esc/blocked 排除·timeQuery·sort 全保留。
    const isPlace = (level === 'month' && childSceneIds.length === 0);

    // ② 收集本场景同层级珠子
    const localBeads = await models.ChronicleV2.find({
      gameId: task.gameId,
      saveId: task.saveId,
      ownerType: 'scene',
      ownerId: { $in: (Array.isArray(sceneOwnerIds) && sceneOwnerIds.length) ? sceneOwnerIds : [task.ownerId] },   // ★件① 承重行
      layer: isPlace ? { $in: [1, 2] } : sourceLayer,   // ★TD-20261115-SCENE-OWNL1 件② 承重行（撤本行 ⇒ SC-1 必红）
      condensedTo: { $exists: false },
      'metadata.escalationType': { $exists: false },
      // ★★G2.5-B1（P1 B1-7）：场景池同样排除变爻态珠（A0 共享珠是 scene 面）
      'metadata.consolidationBlocked': { $ne: true },
      // ★2026-12-25 L-06 补功课：声明审计 tainted 珠不进场景源池
      'metadata.claimsAudit.tainted': { $ne: true },
      // ★★G-7 甲案（TD-20261115-REG4-GOV 挂账 G-7 · 雷 2026-11-16 裁「G-7 走甲方案」·
      //   裁前材料 INV-20261116-PLACECHAIN §三）：
      //   **签到簿不进正文池**——带 `metadata.triggerCharacter` 的场域应象珠
      //   （「场域应象：角色X在此留痕」·写侧按辰去重 :1430-1451）剔除出月池正文料；
      //   它们的归处是 `metadata.visitRegister` 名册（本函数产出/幂等两路径的
      //   `_recomputeVisitRegister`·盖全部 depth-5·见 :604/:661）。
      //   ★叙事 event_trigger（**无** triggerCharacter·开场既定事实类）**保留**
      //   （yeweixuan 月 2「玩家初次入世之夜…初见银蕊」实证·E-8 两族判据）。
      //   域分支无谓伤（其 own L1 是子女上达副本·无 triggerCharacter 键）。
      'metadata.triggerCharacter': { $exists: false },
      ...timeQuery
    }).sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1 });

    sourceBeads.push(...localBeads);

    // 去重
    const seen = new Set();
    sourceBeads = sourceBeads.filter(b => {
      if (seen.has(b.entryId)) return false;
      seen.add(b.entryId);
      return true;
    });

    // ★件①·池上限（★批 2026-10-01 明文「加 POOL_MAX=12 超限亮日志·不许静默截断」）：
    //   · 归并后池会变大（实取归并上界：单组最大 6 颗）⇒ 必须有一道上界，但**不许静默丢料**：
    //     超限先 `Logger.warn` **把砍掉的 entryId 逐条打出来**，再按**全键日期升序**（早者优先）截到上限。
    //   · ★★G-5（TD-20261115-REG4-GOV·雷 2026-11-16「一个月的数据应该都会进入月凝练」）：
    //     上限按月窗放行为 `POOL_MAX_MONTH_YEAR=30`（level!=='day'）——普通一个月全量进、不截断；
    //     日池维持 `POOL_MAX=12`（12 辰→1 日 的形）。★方向（保早）沿批①不变。
    //   · ★★TD-20261115-REG4-GOV 批①（雷裁·WATCH-20261115-REG4 §案①）：排序键补回「日」维度——
    //     原只按 `spacetime.hour` 升序，跨日池（月/年窗）丢「日」：被砍的是**各日的晚辰**而非**最晚的日**
    //     （scene 月池 2/37 组超限实证·全是甲案 own-L1 地点池）。
    //   · ★本行**不改变既有单珠/多珠形态**：今天全部组的池 size ≤ 6 < 12 ⇒ `truncated = 0`。
    const _poolMax = (level === 'day') ? POOL_MAX : POOL_MAX_MONTH_YEAR;
    if (sourceBeads.length > _poolMax) {
      const _dk = (b) => [(b.spacetime?.year ?? 0), (b.spacetime?.month ?? 0), (b.spacetime?.day ?? 0), (b.spacetime?.hour ?? 0)];
      sourceBeads.sort((a, b) => {
        const ka = _dk(a), kb = _dk(b);
        for (let i = 0; i < 4; i++) { if (ka[i] !== kb[i]) return ka[i] - kb[i]; }
        return 0;
      });
      const overflow = sourceBeads.slice(_poolMax);
      Logger.warn(
        `[CondenserQueue] 场景 ${task.ownerId} ${level}凝练：源池 ${sourceBeads.length} 颗超过 POOL_MAX=${_poolMax}`
        + ` ⇒ 截到 ${_poolMax}（按全键日期升序保留早者）·被砍 ${overflow.length} 颗：`
        + overflow.map(b => `${b.entryId}@day${b.spacetime?.day ?? '?'}h${b.spacetime?.hour ?? '?'}`).join(', ')
      );
      sourceBeads = sourceBeads.slice(0, _poolMax);
    }

    if (!sourceBeads || sourceBeads.length === 0) {
      this._batch.noSource++;   // ★TD-20261008-QUEUESUMMARY：无料（出口·原只有 Logger.debug）
      Logger.debug(`[CondenserQueue] 场景 ${task.ownerId} ${level}凝练：无珠子，跳过`);
      return;
    }
    const hasNonEmptyScene = sourceBeads.some(b => !b.metadata?._emptyBead);
    if (!hasNonEmptyScene) {
      this._batch.silentOnly++;   // ★TD-20261008-QUEUESUMMARY：全静默（出口·原只有 Logger.debug）
      Logger.debug(`[CondenserQueue] 场景 ${task.ownerId} ${level}凝练：全是静默珠子，跳过`);
      return;
    }

    // 2026-08-09 P0：场景凝练同日幂等（雷定音 2026-08-09——凝练粒度日级为主，一日一场景一日珠）。
    // 该场景该日/月/年已有目标层珠子时跳过（L1 保留原始记录，不重复凝练）。
    if (timeQuery['spacetime.year'] != null) {
      try {
        const existingTarget = await models.ChronicleV2.findOne({
          gameId: task.gameId,
          saveId: task.saveId,
          ownerType: 'scene',
          ownerId: task.ownerId,
          layer: targetLayer,
          ...timeQuery
        }).select('entryId beadManifest.aura.hexagram').lean();
        if (existingTarget) {
          this._batch.idem++;   // ★TD-20261008-QUEUESUMMARY：幂等归位（出口·原只有 Logger.debug）
          // ★TD-20261001-MAINSTEP1 件②（治 SCENECHAIN2 断点 E 的一半 + I·★批 2026-10-01）：
          //   **照角色分支 `_handleConsolidateDay` 的同位成法 1:1 补**——
          //   该 owner 该日已有目标层珠时，**未凝练 L1 引用归位（`condensedTo` 指向已有目标珠）**，
          //   既止住「一息一日珠」的膨胀，又不让晚到的 L1 珠落单（★雷定音 2026-08-09·原注在角色分支处）。
          //   ★承重行 = 下面那一句 `updateMany(… { condensedTo: existingTarget.entryId })` —— 摘掉即本批锚必红；
          //   ★★原行为逐字留痕（④-22）：本处原本只有 `Logger.debug(…跳过（幂等）)` + `return`，
          //     **全程无 `condensedTo` 写操作**（= 角色有、场景无的实现残缺）。
          //   ★归位范围口径（★与源池同口径·**不新造范围**）：`ownerId: task.ownerId` + 同一 `timeQuery`
          //     + `layer: sourceLayer` + `condensedTo: {$exists:false}` ⇒ 恰好"该 owner 该日全部未归位 L1"。
          //     ★今天它**恒等价于**"同层祖先链当日"（实取：scene 珠 ownerId 段数只有 5/6，
          //     `getSameLayerAncestors` 恒返回 `[自身]`）⇒ 口径之争在本数据上零 delta。
          //   ★**写库**：本行是 `condensedTo` 的写口 ⇒ 真库执行由 P0 亲自做（本批只出清单/备份/干跑/脚本）。
          const entryIds = sourceBeads.map(b => b.entryId);
          await models.ChronicleV2.updateMany(
            { entryId: { $in: entryIds } },
            { condensedTo: existingTarget.entryId }
          );
          Logger.debug(`[CondenserQueue] scene/${task.ownerId} 该${level}已有目标珠 ${existingTarget.entryId}，${entryIds.length} 颗未凝练 L1 引用归位（不重复凝练）`);
          // ★★TD-20261115-SCENE-OWNL1 件③（Q3-甲·雷 2026-11-15 裁「Q3 先走甲」·锁位档 R3）：
          //   域月珠 metadata 专槽「月级造访清单」——**幂等路径重算必须插在 return 前**
          //   （遗漏此位 = 幂等月/重入月专槽永不刷新）。照 `:911-938` 传音往来节成法：
          //   幂等分支内**只 $set 专槽**·重算覆盖·异常 warn 不阻塞。
          //   ★★G-7 甲案（雷 2026-11-16 裁「G-7 走甲方案」）：判定由「month && !isPlace（只盖域）」
          //   **扩为全部 depth-5（域+地点统一）**——地点的场域应象珠（triggerCharacter 族）
          //   同样走名册（与正文池剔除同批·见池查询 `metadata.triggerCharacter $exists:false`）；
          //   depth-4 坊市在 month 支被层不配闸 `:455-459` 天然挡住·无线（无应象珠）不写。
          //   ★★TD-20261116-SM1-YEARREG（雷裁）：判级再扩 `month || year`——年版名册
          //   （宿主=L4 年珠·year 窗·坊市 95 颗悬空签到簿的归处·无线不写同口径）。
          if (level === 'month' || level === 'year') {
            await this._recomputeVisitRegister(task, existingTarget.entryId, level);
          }
          await this._projectSceneXiangEvidence(task, existingTarget, level, scene, sourceBeads, timeQuery);
          return;
        }
      } catch (idemErr) {
        Logger.warn(`[CondenserQueue] 场景 ${task.ownerId} ${level}幂等检查失败（放行凝练）:`, idemErr.message);
      }
    }

    // ③ 调用场景凝练引擎
    const condensed = await consolidationEngine.consolidateScene(sourceBeads, {
      targetLayer,
      targetLayerType,
      depth
    }, task.userId);

    if (!condensed) { this._batch.engineNull++; return; }   // ★TD-20261008-QUEUESUMMARY：引擎返回 null（出口·原为**全静默 return**）

    // ★★TD-20261212-WAVE2 · P-5（2026-12-12 · 台账「统一 null」定音 · P1 锁位 · **P3 反核 D-1 打回后修正**）
    //   病：场景月珠 `day` 从 `task.day` 透传（真库 32/32 有值），而 character/player 月珠恒 `day=null`
    //     ⇒ 同 layer 两种形状；`queryMonthLog` 的 `sort {day:-1}` 把场景月珠排最前、角色 null 珠垫底。
    //   ★D-1（P3 实测）：首版**漏了 `level !== 'day'` 守卫** ⇒ 场景 L2 日珠新写也被归 `day=null`：
    //     ①真库 58 颗日珠 day 全非空 ⇒ 制造第二形状；②日支幂等查询按 `spacetime.day` 找珠会**查不到** ⇒ 可重复建珠。
    //   药：抽成静态方法（带守卫），只治新写；旧珠**不回填**（回填=改历史时间锚）。
    //   落点仍在"引擎返回 → create"之间；`_escalateToParentScene` 复制 `spacetime` 自动继承。
    this.constructor._normalizeCondensedSpacetime(level, condensed);

    // ★★TD-20261116-SCENEMAP-GOV 批②（雷裁·WATCH-20261116-SCENEMAP 面③-③）：
    //   凝练珠 sceneAnchor **空壳复发 82/82**（引擎产出带空壳 `{"sceneId":"","sceneName":"","depth":null}`
    //   ·SURGE-20260920-U1 回填 46/46 只治存量不治写口）⇒ 观测台深度/节奏徽标全灭、名落拼音。
    //   写口补：sceneAnchor 用**本场景的真值**覆盖（sceneId=ownerId·name/depth 经 Scene 注册表·
    //   查不到留空壳不阻塞——与 `_characterAnchorFor` 同族「锚失败不拖死产出」）。
    let sceneAnchorOverride = null;
    try {
      const sceneDoc = await models.Scene.findOne({ gameId: task.gameId, sceneId: task.ownerId })
        .select('sceneName depth').lean();
      if (sceneDoc) {
        sceneAnchorOverride = {
          sceneId: task.ownerId,
          sceneName: sceneDoc.sceneName || '',
          depth: (typeof sceneDoc.depth === 'number') ? sceneDoc.depth : null
        };
      }
    } catch (anchorErr) {
      Logger.warn('[CondenserQueue] sceneAnchor 解析失败（留空壳不阻塞凝练）:', anchorErr.message);
    }

    // ④ 创建新珠子。成功针必须晚于真 create；唯一冲突原错继续上抛，不伪装证据已上达。
    let newBead;
    try {
      newBead = await models.ChronicleV2.create({
        ...condensed,
        gameId: task.gameId,
        saveId: task.saveId,
        ownerType: 'scene',
        ownerId: task.ownerId,
        entryId: `chnv2_sc_${level}_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
        ...(sceneAnchorOverride ? { sceneAnchor: sceneAnchorOverride } : {})
      });
    } catch (createErr) {
      const failedEntryId = createErr?.keyValue?.entryId || '未知';
      probe('Scene-象数证据', `状态=写失败 阶段=create level=${level} entryId=${failedEntryId} saveId=${task.saveId} error=${createErr.message}`);
      throw createErr;
    }

    // ⑤ 更新源珠子的 condensedTo
    await models.ChronicleV2.updateMany(
      { entryId: { $in: condensed.condensedFrom } },
      { condensedTo: newBead.entryId }
    );

    // ★★TD-20261115-SCENE-OWNL1 件③（Q3-甲·产出路径）：域月珠产出后补 metadata 专槽
    //   「月级造访清单」（visitRegister）——**create 后 updateOne $set**（与幂等路径共用同一函数·
    //   判例㉑ 不新造第二套；create 形状零改动 ⇒ 「正文 summary/flesh 逐字一致」阴性天然成立）。
    //   ★这是**新写口**：场域应象珠不在域月池 sourceBeads（域池不变），⑤ 的归位够不着它们——
    //   应象珠的 condensedTo 归位由 _recomputeVisitRegister 内完成（它们从此有归宿·不再被各池反复扫到）。
    //   ★★G-7 甲案（雷 2026-11-16 裁「G-7 走甲方案」）：判定由「month && !isPlace（只盖域）」
    //   **扩为全部 depth-5（域+地点统一）**——地点的场域应象珠同样进名册（与正文池剔除同批）；
    //   无线（无应象珠）不写（zhushijie 全 dialogue ⇒ 不写专槽·阴性天然成立）。
    //   ★★TD-20261116-SM1-YEARREG（雷裁）：判级再扩 `month || year`——年版名册（宿主=L4 年珠）。
    if (level === 'month' || level === 'year') {
      await this._recomputeVisitRegister(task, newBead.entryId, level);
    }

    // P6-A：凝练成功后标记源珠子为冷层（flesh 完整保留，不阻塞主流程）
    await this._markSourcesCold(condensed.condensedFrom, `场景${level}`);

    // P1-SCENE：正文创建完成后再挂旁证；签到簿不进 condensedFrom，也不在日层提前归位。
    await this._projectSceneXiangEvidence(task, newBead, level, scene, sourceBeads, timeQuery);

    Logger.info(`[CondenserQueue] 场景${level}凝练完成: ${newBead.entryId}, ${task.ownerId}(depth=${depth})`);

    // ⑥ 上达父场景
    // ★★TD-20261116-SM67 甲案：esc 上达落点换 **parentRef 权威树**（治坊市年珠 esc 错落 luoxing
    //   （应落 qingqiu）·13 家 esc 错落 zhongtian（应落 xuanyuantian）——scene 本档 :408 已查·
    //   parentRef 缺失时回落前缀（既有形态保底）。
    const parentSceneId = scene.parentRef || scenePath.getParentSceneId(task.ownerId);
    if (parentSceneId) {
      await this._escalateToParentScene(newBead, parentSceneId);
    }
  }

  /**
   * ★★TD-20261115-SCENE-OWNL1 件③（Q3-甲·雷 2026-11-15 裁「Q3 先走甲」）：
   * 域月珠 metadata 专槽「月级造访清单」（visitRegister）——重算+归位。
   *
   * ── 是什么 ──────────────────────────────────────────────────────────────────
   *   域（有子 depth-5）的自有 L1 **全是场域应象珠**（eventType='event_trigger'·普查 39/39）
   *   ——它们是「签到簿」不是叙事料 ⇒ 域月珠**正文维持纯子女聚合（逐字不动）**，
   *   应象珠的聚合出口开在 **metadata 专槽**（照 C2 `metadata.moveCondensed` 专槽成法：
   *   不进 summary/flesh/condensedFrom·不挤叙事·可回滚）。
   *
   * ── 做什么（两写·同一次调用）────────────────────────────────────────────────
   *   ① 聚合当月本场景 event_trigger L1（condensedTo 缺）→
   *      `metadata.visitRegister = { month, visitors:[{name,count,lastDay}], sourceBeads:[entryId…] }`
   *      `updateOne({entryId: 月珠}, { $set: { 'metadata.visitRegister': … } })`（照 :930-933 成法）；
   *      ★visitors[].name 经 `Character.findById` 解析·**查不到回退原 id**——
   *      ★**绝不拼路径/sceneId/拼音**（C2-9 展示名红线 `:1123-1126`·名解析先例 `_characterAnchorFor :685`）；
   *      ★按辰去重已在写侧（`chronicleService.js:1430-1451`）⇒ 查询侧不再去重（锁位档 §二-③-1）；
   *   ② 应象珠归位 `updateMany({entryId:{$in:sourceBeads}},{condensedTo: 月珠})`
   *      （★新写口：它们不在域月池 sourceBeads·主归位够不着——从此有归宿）。
   *
   * ── 边界 ────────────────────────────────────────────────────────────────────
   *   · 无线（当月无应象珠）⇒ **不写专槽**（照传音往来节「无线不写」同口径——旧值无害残留）；
   *   · 只盖 **depth-5 域 month 支**；坊市（depth-4·年级）年版另批（令文 §四-4·年链未活·不假装能归位）；
   *   · 异常 warn 不阻塞凝练主流程；幂等路径重算 = 覆盖式（规则聚合⇒天然幂等）。
   *
   * @param {Object} task - 凝练任务（用其 gameId/saveId/ownerId/year/month）
   * @param {String} monthBeadEntryId - 域月珠 entryId（产出路径=newBead·幂等路径=existingTarget）
   * @param {String} [level='month'] - 'month' | 'year'（★TD-20261116-SM1-YEARREG·雷裁：
   *   年版名册——year 窗查询 = 只按 `spacetime.year`（无 month）·register 形状 `{year:Y,visitors,sourceBeads}`
   *   （月形状 `{month:'Y-M',…}` 逐字不变）；宿主=坊市/落星剑宗 L4 年珠（SM-1：95 颗悬空签到簿的归处））
   */
  async _recomputeVisitRegister(task, monthBeadEntryId, level = 'month') {
    try {
      const windowQuery = (level === 'year')
        ? { 'spacetime.year': task.year }                                     // ★年版：年窗（无 month）
        : { 'spacetime.year': task.year, 'spacetime.month': task.month };     // 月版：月窗（逐字不变）
      const triggerBeads = await models.ChronicleV2.find({
        gameId: task.gameId,
        saveId: task.saveId,
        ownerType: 'scene',
        ownerId: task.ownerId,
        layer: 1,
        eventType: 'event_trigger',
        condensedTo: { $exists: false },
        ...windowQuery
      }).select('entryId metadata.triggerCharacter spacetime.day').lean();
      if (!triggerBeads || triggerBeads.length === 0) return;   // ★无线不写（照传音往来节同口径）

      // 按 triggerCharacter（=characterId·写方 dialogueService.js:2764）分组计 count/lastDay
      const byChar = new Map();
      for (const b of triggerBeads) {
        const cid = (b.metadata && b.metadata.triggerCharacter) || '';
        const agg = byChar.get(cid) || { count: 0, lastDay: 0 };
        agg.count++;
        const d = (b.spacetime && b.spacetime.day) || 0;
        if (d > agg.lastDay) agg.lastDay = d;
        byChar.set(cid, agg);
      }
      const visitors = [];
      for (const [cid, agg] of byChar) {
        // ★C2-9 红线：只用展示名·查不到回退原 id·绝不拼路径
        let name = cid;
        if (cid) {
          try {
            const doc = await models.Character.findById(cid).select('name').lean();
            if (doc && doc.name) name = doc.name;
          } catch (_) { /* 名字查询失败不阻塞·回退原 id */ }
        }
        visitors.push({ name, count: agg.count, lastDay: agg.lastDay });
      }

      const sourceBeads = triggerBeads.map(b => b.entryId);
      // ★TD-20261116-SM1-YEARREG：年版 register 形状 `{year:Y,…}`（月形状 `{month:'Y-M',…}` 逐字不变）
      const visitRegister = (level === 'year')
        ? { year: task.year, visitors, sourceBeads }
        : { month: `${task.year}-${task.month}`, visitors, sourceBeads };
      await models.ChronicleV2.updateOne(
        { entryId: monthBeadEntryId },
        { $set: { 'metadata.visitRegister': visitRegister } }
      );
      await models.ChronicleV2.updateMany(
        { entryId: { $in: sourceBeads } },
        { condensedTo: monthBeadEntryId }
      );
      Logger.info(`[CondenserQueue] 域${level === 'year' ? '年' : '月'}珠 visitRegister: ${task.ownerId} ${task.year}${level === 'year' ? '' : `-${task.month}`} `
        + `访客=${visitors.length} 应象珠归位=${sourceBeads.length} → ${monthBeadEntryId}`);
    } catch (vrErr) {
      Logger.warn(`[CondenserQueue] 域${level === 'year' ? '年' : '月'}珠 visitRegister 重算失败（不阻塞凝练）:`, vrErr.message);
    }
  }

  /** 同窗签到簿另路读取；不参与正文 sourceBeads，不以 condensedTo 状态决定证据是否存在。 */
  async _readSceneVisitEvidenceBeads(task, timeQuery) {
    return models.ChronicleV2.find({
      gameId: task.gameId,
      saveId: task.saveId,
      ownerType: 'scene',
      ownerId: task.ownerId,
      layer: 1,
      eventType: 'event_trigger',
      'metadata.triggerCharacter': { $exists: true },
      ...timeQuery
    });
  }

  /**
   * P1-SCENE：把签到簿事实与源珠已承证据写到真实目标珠；增强失败不拖死既有正文凝练，但绝不出成功针。
   * 调用期 lazy require 是 P0-A3 去 eager 环的承接，勿提升为模块顶依赖。
   */
  async _projectSceneXiangEvidence(task, hostBead, level, scene, sourceBeads, timeQuery) {
    let visitBeads = [];
    let readError = null;
    try {
      visitBeads = await this._readSceneVisitEvidenceBeads(task, timeQuery);
    } catch (err) {
      readError = err;
    }
    const carriedCount = (sourceBeads || []).reduce(
      (sum, bead) => sum + (Array.isArray(bead?.metadata?.sceneXiangEvidence?.events) ? bead.metadata.sceneXiangEvidence.events.length : 0), 0
    );
    if (readError && carriedCount === 0) {
      probe('Scene-象数证据', `状态=未上达 原因=签到簿读取失败 level=${level} entryId=${hostBead?.entryId || '缺'} saveId=${task.saveId} error=${readError.message}`);
      return false;
    }

    // lazy require：chronicleService → scheduler/queue → engine → chronicleService 的 eager 环不得复活。
    const chronicleService = require('./chronicleService');
    const evidence = chronicleService._buildSceneXiangEvidence({
      scene,
      visitBeads,
      sourceBeads,
      readMissing: readError ? ['visitRegisterRead'] : []
    });
    if (!evidence || !hostBead?.entryId) return false;

    const set = { 'metadata.sceneXiangEvidence': evidence };
    const existingAura = hostBead.beadManifest?.aura?.hexagram;
    if (!existingAura && evidence.projection.dominantHexagram) {
      set['beadManifest.aura.hexagram'] = evidence.projection.dominantHexagram;
    }
    try {
      const result = await models.ChronicleV2.updateOne(
        { entryId: hostBead.entryId },
        { $set: set }
      );
      const matched = result?.matchedCount ?? result?.n;
      if (!result || result.acknowledged === false || matched === 0) {
        probe('Scene-象数证据', `状态=未上达 原因=目标未命中 level=${level} entryId=${hostBead.entryId} saveId=${task.saveId}`);
        return false;
      }
      probe('Scene-象数证据', `状态=已上达 level=${level} entryId=${hostBead.entryId} saveId=${task.saveId} `
        + `正文未选=${evidence.events.length} 历史冻结=${evidence.events.filter(event => event.profileBasis === 'frozen-event').length} `
        + `manifestHex=${set['beadManifest.aura.hexagram'] || existingAura || '无'} missing=${evidence.missing.join('|') || '无'}`);
      return true;
    } catch (err) {
      probe('Scene-象数证据', `状态=未上达 原因=写失败 level=${level} entryId=${hostBead.entryId} saveId=${task.saveId} error=${err.message}`);
      Logger.warn(`[CondenserQueue] Scene象数证据写入失败（不阻塞凝练）: ${err.message}`);
      return false;
    }
  }

  /**
   * 子场景珠子上达父场景（Task-SCENE-01 新增）
   *
   * 子场景(depth=6,雅阁)完成日凝练 → 产生日珠子
   * 该日珠子上达给父场景(depth=5,野味轩) → 作为野味轩的月凝练原料
   *
   * @param {Object} childBead - 子场景凝练产物珠子
   * @param {String} parentSceneId - 父场景ID
   */
  async _escalateToParentScene(childBead, parentSceneId) {
    if (!parentSceneId) {
      Logger.debug(`[SceneEscalation] ${childBead.ownerId} 无父场景，跳过`);
      return null;
    }

    // ★★TD-20261116-SCENEMAP-GOV 批②：esc 副本的 sceneAnchor 也补——锚的是**子场景**
    //   （副本承载的是子女的内容·其 spacetime.sceneId 也保持子女 sceneId——锚随内容不随 owner）；
    //   解析失败留空壳不阻塞（同批 `_handleSceneConsolidate` 的 sceneAnchor 写口同族）。
    let escAnchor = null;
    try {
      const childSceneId = childBead.spacetime?.sceneId || childBead.ownerId;
      const childSceneDoc = await models.Scene.findOne({ gameId: childBead.gameId, sceneId: childSceneId })
        .select('sceneName depth').lean();
      if (childSceneDoc) {
        escAnchor = {
          sceneId: childSceneId,
          sceneName: childSceneDoc.sceneName || '',
          depth: (typeof childSceneDoc.depth === 'number') ? childSceneDoc.depth : null
        };
      }
    } catch (anchorErr) {
      Logger.warn('[SceneEscalation] esc 副本 sceneAnchor 解析失败（留空壳不阻塞上达）:', anchorErr.message);
    }

    const escalationBead = await models.ChronicleV2.create({
      gameId: childBead.gameId,
      saveId: childBead.saveId,
      ownerType: 'scene',
      ownerId: parentSceneId,
      eventType: 'consolidated',
      summary: `[上达] ${childBead.ownerId} 的${childBead.layerType || ''}珠子`,
      spacetime: childBead.spacetime,
      layer: childBead.layer,       // 保持子珠子原 layer（不 +1）
      layerType: childBead.layerType,
      condensedFrom: [childBead.entryId],
      yaoProfile: childBead.yaoProfile,
      auraField: childBead.auraField,
      metadata: {
        escalationType: 'spatial',
        childSceneId: childBead.ownerId,
        childLayer: childBead.layer,
        parentSceneId
      },
      entryId: `chnv2_esc_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
      ...(escAnchor ? { sceneAnchor: escAnchor } : {})
    });

    Logger.info(`[SceneEscalation] ${childBead.ownerId}(layer=${childBead.layer}) → ${parentSceneId}(layer=${escalationBead.layer}), entryId=${escalationBead.entryId}`);
    this._batch.escalated++;   // ★TD-20261008-QUEUESUMMARY：上达（产出侧副作用计数·**非任务出口**）
    return escalationBead;
  }

  /**
   * GW-023（2026-08-19 雷实测发现）：凝练珠（日/月/年）补角色锚——
   * 观测台角色关联视图（/v2/beads?characterId= 的 $or：characterAnchor.characterId /
   * encounter.observerId / participants）依赖该锚；凝练珠此前只有 Schema 默认
   * observationProtocol 空壳 → 凝练珠在角色关联视图中结构性隐身。
   * @returns {Object|null} { characterId, characterName } 或 null（非角色 owner）
   */
  async _characterAnchorFor(task) {
    if (task.ownerType !== 'character' || !task.ownerId) return null;
    let characterName;
    let observationProtocol;
    try {
      const doc = await models.Character.findById(task.ownerId).select('name congenital').lean();
      characterName = doc?.name;
      // ★#34：凝练珠锚补观法（有角色文档时派生；历史珠不动）
      if (doc) {
        const { withDerivedObservationProtocol } = require('../utils/observationProtocolFallback');
        observationProtocol = withDerivedObservationProtocol(doc)?.observationProtocol;
      }
    } catch { /* 名字查询失败不阻塞凝练 */ }
    return { characterId: task.ownerId, ...(characterName ? { characterName } : {}), ...(observationProtocol ? { observationProtocol } : {}) };
  }

  /**
   * GW-024（2026-08-19 雷实测发现）：角色凝练珠卦象兜底——
   * yaoProfile 由源珠聚合（YaoProfileBuilder.fromBeads），源珠全是无卦象的演化珠时
   * 凝练珠丢卦象标签（1 月手动脚本四角色都有，3 月新链路只剩有对话珠的林婉）。
   * 本命卦是角色固有属性，不该取决于当月素材——缺省时从 Character.congenital 回填。
   */
  async _applyCharacterHexagramFallback(task, condensed, opts = null) {
    if (task.ownerType !== 'character' || !condensed) return;
    if (condensed.yaoProfile?.hexagram) return;
    // TD-20261229-FIELD-RESONANCE 实验：仅显式 opts.fieldResonance 且给事件卦时优先事件卦，默认不传第3参零变化
    if (opts && opts.fieldResonance === true && opts.eventHex) {
      condensed.yaoProfile = { ...(condensed.yaoProfile || {}), hexagram: opts.eventHex };
      condensed.beadManifest = { ...(condensed.beadManifest || {}), aura: { ...(condensed.beadManifest?.aura || {}), hexagram: opts.eventHex } };
      return;
    }
    try {
      const doc = await models.Character.findById(task.ownerId).select('congenital.hexagram').lean();
      const hexName = doc?.congenital?.hexagram?.name;
      if (!hexName) return;
      // contextHint 不写自定义值（enum 仅 character/scene/object/world/faction/generic，
      // 自定义值触发 ValidationError 日凝练全灭——2026-08-19 实测抓获）；
      // 缺省时模型 pre-save 钩子按 ownerType 推断为 'character'
      condensed.yaoProfile = { ...(condensed.yaoProfile || {}), hexagram: hexName };
      condensed.beadManifest = {
        ...(condensed.beadManifest || {}),
        aura: { ...(condensed.beadManifest?.aura || {}), hexagram: hexName }
      };
    } catch (e) {
      Logger.warn('[CondenserQueue] 卦象兜底失败（不阻塞凝练）:', e.message);
    }
  }

  /**
   * ★TD-20261001-DINGTRIGGER 丁案（**层窗闭合驱动**）· 日窗闭合闸 —— **本件的唯一承重函数**。
   *
   * ── 病（实读·逐 file:line）───────────────────────────────────────────────────
   *   日凝练今天有**两条**触发源，二者落点是同一处理函数、**先到者赢**：
   *     链 A「逐珠」：`chronicleService.record:448` → `_scheduleCondensation:538-545`
   *       （`event:'bead_created'`）→ `condensationScheduler.route:149-165`（task 只带珠子自己的
   *       `spacetime`，**不带"这一天结束了没有"**）→ `queueManager.js:47` warm 批 30 s → 本函数；
   *     链 B「到点」：`crossedDay` → `chronicleService.triggerDayConsolidation:586-662`（对**刚过去的那一日**）。
   *   ⇒ 链 A 让本函数几乎总在「**当日第一颗 L1 落库后约 30 s**」就跑（`INV-20261001-WHENTRIGGER §2.1`
   *     的进程内因果日志：L2902 写入 → L3936 warm 批 +35.3 s → L3937 日珠产出），此时库里该 owner 该日
   *     **只有那 1 颗** ⇒ 产出「首珠复读」日珠（`coreChain.js:526` 的 `toCondense.length === 1` 恒真 ⇒
   *     `metadata.degenerated=true` / `source='fallback'` / `sourceCount=1`），且**同日幂等闸**（`:419-453`）
   *     立刻把这一天**冻住** ⇒ 本日后来落库的珠再也进不了"凝练"这一格
   *     （实取 4 颗 / 3 组，最晚晚 28 h 15 m）。⇒ 「这一天还没结束就被凝练」正是本闸要禁止的那一件事。
   *
   * ── 药（本函数）──────────────────────────────────────────────────────────────
   *   判据只有一条：**任务的那一日结束了吗？** 判据取值 = 该存档 `data.worldState.gameTime` 的
   *   **游戏内日轴**（权威换算 `config/time-hierarchy.js`：`1 年 = 12 月 · 1 月 = 30 日`；不自己乘常量）。
   *   · `taskDay  <  saveDay` ⇒ **窗已闭合** ⇒ 放行（`crossedDay` 链带来的正是这一形态：调用方传**旧时间**）；
   *   · `taskDay === saveDay` ⇒ **窗未闭合** ⇒ **退让**（本次不凝练、不建珠、不写 `condensedTo`）；
   *   · 取不到 `gameTime`（无档/旧档无此格）⇒ `Logger.warn` + **放行**（= 本件前的行为，判例 ④-22 留痕）。
   *   ⇒ 这不是"关掉逐珠支"，是**让逐珠支在窗未闭合时退让**：闭合那一刻，链 B 对本日的**全部**未凝练 L1
   *     批量入队 ⇒ 池 = 该日全部 ⇒ `condensedFrom` 长度才会出现 >1（≥2 颗时从退化支切到 AI 主支
   *     `coreChain.js:583-648`）。
   *
   * ── 为什么放在**这里**（同型面处置·判例 ④-41）──────────────────────────────────
   *   本函数是 `consolidate_day` 的**唯一咽喉**：`scene`(`:652`) / `world`(`:658`) / **`character` /
   *   `player` / `object`**（`:664` 起通用支，应物由 `:800` 的 `consolidateObjectDay` 同刻产出）
   *   **五种 ownerType 的日任务全从这里过**。⇒ 日窗闸置于函数首 = **一处判据同时覆盖同型五面**；
   *   若只加在场景支（`:652` 之后）则是「同型五处只改一处」——正是 ④-41 点名禁止的形态。
   *   ★月/年任务**不走本函数**（`_handleConsolidateMonth` / `_handleConsolidateYear` 各走各的咽喉），
   *     ★故本闸**不碰**月/年层 —— 这是边界，不是遗漏（见回执「月层治不到」）。
   *
   * ── 可观测 ───────────────────────────────────────────────────────────────────
   *   退让**必须可见**：今天本支若静默 `return`，生产日志里连一行都不留（本仓既有教训：
   *   `:315` 结构闸用 `Logger.debug` ⇒ **生产不落盘**·`WHENTRIGGER §八-2`）。故此处打 `probe`
   *   （体例照 `:587` `日凝练-触发` / `:680` `P3-月凝练`；输出进 `backend/logs/guanwai-probes.log`），
   *   且**带量**（哪一日 / 该存档推进到哪一日 / 差几天）—— 让"窗未闭合"与"窗已闭合但无料"可分。
   *
   * @returns {Boolean} true = **窗未闭合·本次退让**（调用方须直接 return，不得凝练）
   */
  async _isDayWindowOpen(task) {
    if (!task || !task.saveId) {
      Logger.warn('[CondenserQueue] 日窗闸：task 无 saveId ⇒ 无法判窗 ⇒ 放行（照本件前行为）');
      return false;
    }
    let gt = null;
    try {
      const save = await models.UserSave.findById(task.saveId).select('data.worldState.gameTime').lean();
      gt = save?.data?.worldState?.gameTime || null;
    } catch (e) {
      Logger.warn(`[CondenserQueue] 日窗闸：读存档 gameTime 失败（放行·照本件前行为）: ${e.message}`);
      return false;
    }
    // ★两侧取**同种坐标**：优先用 task 携带的完整 `spacetime`（`scheduler.route:160-162` 从 bead 抄来
    //   的八维；`triggerDayConsolidation:634` 只给 {year,month,day} ⇒ `toGameDayAxis` 对高位按 1 计，
    //   与同样缺高位的存档 gameTime 同类）⇒ 不自己拼年月日字段，避免"高位缺席"造成的假差。
    const taskAxis = toGameDayAxis(task.spacetime || { year: task.year, month: task.month, day: task.day });
    const saveAxis = gt ? toGameDayAxis(gt) : null;
    if (!Number.isFinite(taskAxis) || !Number.isFinite(saveAxis) || saveAxis <= 0) {
      Logger.warn(`[CondenserQueue] 日窗闸：游戏内日轴不可用（task=${task.year}-${task.month}-${task.day}`
        + ` · save=${gt ? `${gt.year}-${gt.month}-${gt.day}` : '无'}）⇒ 放行（照本件前行为）`);
      return false;
    }
    if (saveAxis > taskAxis) return false;   // ★窗已闭合（`crossedDay` 链的常态：调用方传旧时间）
    // ★窗未闭合：本日还在走 ⇒ 不凝练（这一天的珠会在跨天那一刻被"层窗闭合"完整取到）
    probe('日凝练-窗闸', `${task.year}年${task.month}月${task.day}日 窗未闭合·退让`
      + `（存档推进到 ${gt.year}-${gt.month}-${gt.day}h${gt.hour ?? '?'}`
      + ` · ${task.ownerType}/${task.ownerId} · saveId=${task.saveId}）`);
    return true;
  }

  /**
   * ★TD-INTELSPREAD-T4 · 日凝练源池查询（**唯一出处**·自 `_handleConsolidateDay` 抽出·行为逐字不变）
   *   ★★判13 红线（雷 2026-11-23）：**`source='told'` 不进凝练链**——转告珠（她听说的事）
   *   不是「她活过的」（框架=她活过什么·只进记忆长廊·潜龙来路/窗口召回）；
   *   ★反事实：摘掉 `source: { $ne: 'told' }` ⇒ 日珠/日复盘观把「听说」编成「亲历」（坑 C 失真）⇒ 锚必红。
   *   ★级联：told 珠不进日池 ⇒ 永不写 `condensedTo`（幂等分支同池）⇒ 月/年池（L2/L3）天然无 told。
   * @param {Object} task - { gameId, saveId, ownerType, ownerId, year, month, day }
   * @returns {Promise<Array>} 当日未凝练 L1 珠（`spacetime.hour` 升序·查询链与抽出一字不差）
   */
  async _daySourceBeads(task) {
    // 查找同一天的辰(L1)珠子，排除已被凝练过的（避免同一天内重复凝练）
    return models.ChronicleV2.find({
      gameId: task.gameId,
      saveId: task.saveId,
      ownerType: task.ownerType,
      ownerId: task.ownerId,
      layer: 1,
      'spacetime.year': task.year,
      'spacetime.month': task.month,
      'spacetime.day': task.day,
      condensedTo: { $exists: false },
      // ★★G2.5-B1（P1 B1-7）：变爻态珠不进日池（它永不被凝练、永不写 condensedTo，
      //   不过滤就会被每个日任务反复取到 ⇒ "永久保留"变成"永久重算"）。
      'metadata.consolidationBlocked': { $ne: true },
      // ★2026-12-25 L-06 补功课：声明审计 tainted 珠不进日源池（日/月/年/自愈不再把 tainted L1 重新凝成高层珠）
      'metadata.claimsAudit.tainted': { $ne: true },
      // ★★TD-INTELSPREAD-T4（判13 红线·雷 2026-11-23）：`source='told'` 不进凝练链——
      //   转告珠（她听说的事）不是「她活过的」（框架=她活过什么·只进记忆长廊）；
      //   ★反事实：摘掉本行 ⇒ 日珠/日复盘观把「听说」编成「亲历」（坑 C 失真）⇒ 锚必红。
      source: { $ne: 'told' }
    }).sort({ 'spacetime.hour': 1 });
  }

  /**
   * 辰(L1) → 日(L2) 任务处理
   */
  async _handleConsolidateDay(task) {
    // ★TD-20261001-DINGTRIGGER 丁案承重行（**承重行·改回"逐珠即跑"即本件锚必红**）：
    //   窗未闭合 ⇒ 让路（不建珠、不写 `condensedTo`），把"这一天的凝练"留给层窗闭合那一刻。
    if (await this._isDayWindowOpen(task)) {
      this._batch.winGate++;   // ★TD-20261008-QUEUESUMMARY：窗闸退让（★该支已有 `日凝练-窗闸` 探针·本格只是**带量计数**）
      return;
    }

    // === Task-SCENE-01: 场景空间凝练分支 ===
    if (task.ownerType === 'scene') {
      await this._handleSceneConsolidate(task, 'day');
      return;
    }

    // === 主线B Phase B-1: 世界事件日凝练分支 ===
    if (task.ownerType === 'world') {
      await this._handleWorldConsolidate(task, 'day');
      return;
    }

    // ★★G2.5-C2-1（T-07 · P1-20261021-C2 §一 C2-3/C2-6）· **纯凝缩日分支（moveCondensedOnly）**
    //   放到 scene/world 分支之后、**建珠池查询之前**：该 owner 当日**没有 L1 珠**、只有凝缩 trail
    //   （凝缩态不建珠 ⇒ 正常日任务在 `noSource` 早退）⇒ 这一支负责产/合并**唯一**日珠的记录。
    //   ★调用方（C2-2 trigger）传 `moveCondensedOnly:true` + `moveCondensedSnapshot`；本刀不改 trigger。
    const moveCondensedSnapshot = (task && task.moveCondensedSnapshot && typeof task.moveCondensedSnapshot === 'object')
      ? task.moveCondensedSnapshot
      : null;
    if (task && task.moveCondensedOnly === true) {
      await this._ensureMoveCondensedDayBead(task, moveCondensedSnapshot);
      return;
    }

    // ★TD-INTELSPREAD-T4：日池查询走**唯一出处** `_daySourceBeads`（含 `source: { $ne: 'told' }` 分流·判13 红线）
    const beads = await this._daySourceBeads(task);

    if (!beads || beads.length === 0) {
      this._batch.noSource++;   // ★TD-20261008-QUEUESUMMARY：无料（出口④·原只有 Logger.debug ⇒ 生产不落盘）
      Logger.debug('[CondenserQueue] 日窗口无珠子，跳过日凝练');
      // WS-03 日凝练哨点：无素材
      try {
        require('./worldOperationSentinel').logDayCondense({
          saveId: task.saveId, gameId: task.gameId,
          ownerType: task.ownerType, ownerId: task.ownerId,
          day: `${task.year}-${task.month}-${task.day}`,
          action: 'no_beads', sourceBeadCount: 0, skeletonDay: false
        });
      } catch (e) { /* 非阻塞 */ }
      return;
    }
    const hasNonEmptyDay = beads.some(b => !b.metadata?._emptyBead);
    if (!hasNonEmptyDay && beads.length === 1) {
      this._batch.silentOnly++;   // ★TD-20261008-QUEUESUMMARY：全静默（出口⑤·原只有 Logger.debug）
      Logger.debug('[CondenserQueue] 日窗口仅 1 颗静默珠子，跳过凝练');
      // WS-03 日凝练哨点：静默跳过（骨架日可观测化）
      try {
        require('./worldOperationSentinel').logDayCondense({
          saveId: task.saveId, gameId: task.gameId,
          ownerType: task.ownerType, ownerId: task.ownerId,
          day: `${task.year}-${task.month}-${task.day}`,
          action: 'silent_skip', sourceBeadCount: beads.length, skeletonDay: true
        });
      } catch (e) { /* 非阻塞 */ }
      return;
    }

    // 2026-08-09 P0：同日幂等（雷定音 2026-08-09——凝练粒度日级为主，一日一 owner 一日珠）。
    // 该 owner 该日已有 L2 日珠时，不重复凝练：未凝练 L1 引用归位（condensedTo 指向已有日珠），
    // 既止住「一息一日珠」的膨胀，又不让晚到的 L1 珠落单（跨天触发时同样走此分支）。
    if (task.year != null) {
      try {
        const existingDayBead = await models.ChronicleV2.findOne({
          gameId: task.gameId,
          saveId: task.saveId,
          ownerType: task.ownerType,
          ownerId: task.ownerId,
          layer: 2,
          'spacetime.year': task.year,
          'spacetime.month': task.month,
          'spacetime.day': task.day
        }).select('entryId metadata.movementCondensed').lean();
        if (existingDayBead) {
          this._batch.idem++;   // ★TD-20261008-QUEUESUMMARY：幂等归位（出口⑥·原只有 Logger.debug）
          const entryIds = beads.map(b => b.entryId);
          await models.ChronicleV2.updateMany(
            { entryId: { $in: entryIds } },
            { condensedTo: existingDayBead.entryId }
          );
          Logger.debug(`[CondenserQueue] ${task.ownerType}/${task.ownerId} 该日已有日珠 ${existingDayBead.entryId}，${entryIds.length} 颗未凝练 L1 引用归位（不重复凝练）`);
          // ★★C2-1（混合日幂等）：既有日珠只**追加** `metadata.moveCondensed`，
          //   不改其 eventType/summary/flesh/condensedFrom（P1 禁做 5）。
          if (moveCondensedSnapshot) {
            // ★收口补齐（B）：幂等轮不重跑 C1 ⇒ flow 引用从既有日珠的 `movementCondensed` 补
            const flowCondensed = existingDayBead.metadata && existingDayBead.metadata.movementCondensed;
            const snap = (typeof consolidationEngine.attachFlowToMoveCondensedSnapshot === 'function')
              ? consolidationEngine.attachFlowToMoveCondensedSnapshot(moveCondensedSnapshot, flowCondensed, {
                ownerType: task.ownerType, ownerId: task.ownerId
              })
              : moveCondensedSnapshot;
            await this._mergeMoveCondensedIntoDay(existingDayBead.entryId, snap, task, { pure: false });
          }
          // ★★TD-20261115-VOICE-DAYSEC（步② L2 往来节 · 令 §二-3）：传音往来节·**幂等重算**。
          //   规则构建 ⇒ 天然幂等：该日有线 ⇒ **按当前已知全部重算**并 `$set metadata.messageCondensed`
          //   （★覆盖式·不追加——比移动珠的 `_mergeMoveCondensedIntoDay` 追加合并更简单）；
          //   无线 ⇒ 不写（旧值无害残留：渲染只认 threads 非空·令 §五回滚同口径）。
          //   ★照 `:909` `_mergeMoveCondensedIntoDay` 先例位：幂等分支内只 `$set` 专槽·其余键一个不碰
          //   （同日幂等主结构不动·令 §六-2）。ownerType 闸：往来节挂在她的 `char:<cid>` 线上，
          //   只对 character 日珠重算（playerCharacter/scene/world 的日珠无此线 ⇒ 跳过不空查）。
          //   ★**懒加载引擎**（运行期 `require`）：本文件与 consolidationEngine 之间存在
          //   `consolidationEngine → chronicleService(:5) → 本文件` 的环形依赖——若本文件恰在
          //   引擎装配中途被加载，顶部捕获的 `consolidationEngine` 会是半成品（无新方法）；
          //   运行期再取 ⇒ 门面必然装配完毕（与 `_markSourcesCold` 懒取 ChronicleColdStorage 同法）。
          try {
            const engine = require('./consolidationEngine');
            if (task.ownerType === 'character' && typeof engine._condenseMessageBeads === 'function') {
              const messageCondensed = await engine._condenseMessageBeads({
                saveId: task.saveId, gameId: task.gameId, ownerId: task.ownerId,
                year: task.year, month: task.month, day: task.day
              });
              if (messageCondensed && Array.isArray(messageCondensed.threads) && messageCondensed.threads.length > 0) {
                await models.ChronicleV2.updateOne(
                  { entryId: existingDayBead.entryId },
                  { $set: { 'metadata.messageCondensed': messageCondensed } }
                );
              }
            }
          } catch (mcErr) {
            Logger.warn('[CondenserQueue] 传音往来节幂等重算失败（不阻塞凝练）:', mcErr.message);
          }
          // WS-03 日凝练哨点：幂等跳过（骨架日判定同产出出口——观外行迹日非骨架）
          try {
            // ★唯一出处（见文件头 `_hasCharacterTrace`）：不再此内联一份
            const hasCharacterTrace = _hasCharacterTrace(beads);
            require('./worldOperationSentinel').logDayCondense({
              saveId: task.saveId, gameId: task.gameId,
              ownerType: task.ownerType, ownerId: task.ownerId,
              day: `${task.year}-${task.month}-${task.day}`,
              action: 'idempotent_skip', sourceBeadCount: beads.length,
              skeletonDay: !hasCharacterTrace,
              entryId: existingDayBead.entryId
            });
          } catch (e) { /* 非阻塞 */ }
          return;
        }
      } catch (idemErr) {
        // 幂等检查失败不阻断凝练（放行，保持既有行为）
        Logger.warn('[CondenserQueue] 同日幂等检查失败（放行凝练）:', idemErr.message);
      }
    }

    // 调用凝练引擎（Phase 4: 传入 userId 供 Embedding 读取配置）
    const condensed = await consolidationEngine.consolidate(beads, 2, task.userId);
    if (!condensed) { this._batch.engineNull++; return; }   // ★TD-20261008-QUEUESUMMARY：引擎返回 null（出口⑦·原为**全静默 return**）
    await this._applyCharacterHexagramFallback(task, condensed);

    // ★收口补齐（B）：混合日正常任务在 C1 产物出来后补 C2 snapshot 的 flow 引用（含 Y-C7 回链）。
    //   不设 `moveCondensedOnly`；C1 既有 `movementCondensed` 原样保留在日珠 metadata 上。
    const enrichedMoveCondensedSnapshot = moveCondensedSnapshot
      ? ((typeof consolidationEngine.attachFlowToMoveCondensedSnapshot === 'function')
        ? consolidationEngine.attachFlowToMoveCondensedSnapshot(
          moveCondensedSnapshot,
          condensed && condensed.metadata && condensed.metadata.movementCondensed,
          { ownerType: task.ownerType, ownerId: task.ownerId }
        )
        : moveCondensedSnapshot)
      : null;

    // 创建新的日(L2)珠子（GW-023：补角色锚）
    const dayAnchor = await this._characterAnchorFor(task);
    const newBead = await models.ChronicleV2.create({
      ...condensed,
      layer: 2,
      layerType: 'day',
      gameId: task.gameId,
      saveId: task.saveId,
      ownerType: task.ownerType,
      ownerId: task.ownerId,
      ...(dayAnchor ? { characterAnchor: { ...(condensed.characterAnchor || {}), ...dayAnchor } } : {}),
      // ★★C2-1（混合日/流动日）：只把 `metadata.moveCondensed` 合进既有产物，
      //   `eventType/summary/flesh/condensedFrom` 全部沿用引擎产物（不改，P1 禁做 5）。
      ...(enrichedMoveCondensedSnapshot ? {
        metadata: { ...((condensed && condensed.metadata) || {}), moveCondensed: enrichedMoveCondensedSnapshot }
      } : {}),
      entryId: `chnv2_d_${Date.now()}`
    });

    // 更新源珠子的 condensedTo 字段
    await models.ChronicleV2.updateMany(
      { entryId: { $in: condensed.condensedFrom } },
      { condensedTo: newBead.entryId }
    );

    // P6-A：凝练成功后标记源珠子为冷层（flesh 完整保留，不阻塞主流程）
    await this._markSourcesCold(condensed.condensedFrom, '日');

    Logger.info('[CondenserQueue] 日凝练完成:', newBead.entryId);
    if (enrichedMoveCondensedSnapshot) this._probeMoveCondensed(task, enrichedMoveCondensedSnapshot, '新', false);

    // WS-03 日凝练哨点：产出（骨架日标记 = 无任何角色行迹珠）
    // 雷定音（2026-08-17）：观外极简珠（move/未来交谈/战斗/修炼等）一样要产日珠——
    // 骨架日 ≠ 无对话，而是"无任何角色行迹"（只有世界心跳/时间推进的日才空转）。
    // 行迹珠 = 角色维度、承载"她实际从事/经历"的珠子（move/activity/social/dialogue/独白等）。
    try {
      // ★唯一出处（见文件头 `_hasCharacterTrace`）：不再此内联一份；★含 `'message'`（传音珠·定音「显式纳入」）
      const hasCharacterTrace = _hasCharacterTrace(beads);
      require('./worldOperationSentinel').logDayCondense({
        saveId: task.saveId, gameId: task.gameId,
        ownerType: task.ownerType, ownerId: task.ownerId,
        day: `${task.year}-${task.month}-${task.day}`,
        action: 'condensed', sourceBeadCount: beads.length,
        skeletonDay: !hasCharacterTrace,
        entryId: newBead.entryId
      });
    } catch (e) { /* 非阻塞 */ }

    // === OBJ-CONS v1.0: 应物日凝练（L2 双轨制）===
    try {
      // ★AICFG-G1（D2'-4b）：第六参透传 task.userId → 应物 AI 映照凝练可解析用户级 AI 配置
      //   （无 userId ⇒ 凝结链内部不 resolver，condense 不带 aiConfig 键，行为与改前逐字一致）
      const objectDayResult = await consolidationEngine.consolidateObjectDay(
        task.gameId, task.saveId, task.year, task.month, task.day, task.userId
      );
      if (objectDayResult && objectDayResult.processed > 0) {
        Logger.info(`[CondenserQueue] 应物日凝练完成: ${objectDayResult.processed} 个应物, ` +
          `${objectDayResult.dayBeads?.length || 0} 颗映照珠, ` +
          `${objectDayResult.intervalBeads?.length || 0} 颗区间珠`);
      }
    } catch (objErr) {
      Logger.warn('[CondenserQueue] 应物日凝练失败，不影响主流程:', objErr.message);
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ★★G2.5-C2-1（T-07 · P1-20261021-C2 §一 C2-3/C2-6）· `moveCondensed` 日级记录写口
  //
  // 边界（P1 禁做 3/4/5）：
  //   · 唯一写口仍是本文件的 `_handleConsolidateDay` 一族；不新造第二套 L2 写服务；
  //   · `condensedFrom` **不含 trail**（trail 无 entryId ⇒ 不假造、不对 trail 标冷）；
  //   · 混合日只**追加** `metadata.moveCondensed`，不改既有日珠 eventType/summary/flesh/condensedFrom；
  //   · 纯凝缩日（当日无 L1 珠、只有 trail）才新建**唯一**日珠（eventType='move'/beadType='movement'）。
  // ══════════════════════════════════════════════════════════════════════════

  /** C2-10 观测：日凝练-moveCondensed 一行（纯凝缩=是/否 · 记录=新/合并/跳过） */
  _probeMoveCondensed(task, snapshot, record, pure) {
    try {
      const journeys = (snapshot && Array.isArray(snapshot.journeys)) ? snapshot.journeys : [];
      const flowN = (snapshot && snapshot.flow && Array.isArray(snapshot.flow.condensedFrom))
        ? snapshot.flow.condensedFrom.length : 0;
      probe('日凝练-moveCondensed',
        `档=${String((task && task.saveId) || '').slice(-8)} owner=${task.ownerType}:${task.ownerId}`
        + ` 日=${task.year}-${task.month}-${task.day} 程数=${journeys.length} flow=${flowN}`
        + ` 纯凝缩=${pure ? '是' : '否'} 记录=${record}`);
    } catch (_) { /* 探针不是业务 */ }
  }

  /** 按 owner/day/layer2 查唯一日珠的 entryId（C2 幂等键：一日一 owner 一日珠） */
  async _findDayBeadEntry(task) {
    try {
      const existing = await models.ChronicleV2.findOne({
        gameId: task.gameId,
        saveId: task.saveId,
        ownerType: task.ownerType,
        ownerId: task.ownerId,
        layer: 2,
        'spacetime.year': task.year,
        'spacetime.month': task.month,
        'spacetime.day': task.day
      }).select('entryId').lean();
      return existing && existing.entryId ? existing.entryId : null;
    } catch (err) {
      Logger.warn('[CondenserQueue] moveCondensed 日珠查询失败（跳过记录·不阻塞凝练）:', err.message);
      return null;
    }
  }

  /** 混合日/幂等：只 `$set metadata.moveCondensed`（其余键一个不碰） */
  async _mergeMoveCondensedIntoDay(dayBeadEntryId, snapshot, task, { pure = false } = {}) {
    if (!dayBeadEntryId || !snapshot) return null;
    try {
      await models.ChronicleV2.updateOne(
        { entryId: dayBeadEntryId },
        { $set: { 'metadata.moveCondensed': snapshot } }
      );
      this._probeMoveCondensed(task, snapshot, '合并', pure);
      return dayBeadEntryId;
    } catch (err) {
      Logger.warn('[CondenserQueue] moveCondensed 合并进既有日珠失败（不阻塞凝练）:', err.message);
      return null;
    }
  }

  /**
   * 纯凝缩日：当日无 L1 珠、只有 trail 行程 ⇒ 产/合并**唯一**日珠。
   * ★无 trail ⇒ 不产空珠（阴性锚）；已有日珠 ⇒ 只合并 metadata（幂等，同日两次仍 1 颗）。
   */
  async _ensureMoveCondensedDayBead(task, snapshot) {
    const journeys = (snapshot && Array.isArray(snapshot.journeys)) ? snapshot.journeys : [];
    if (journeys.length === 0) {
      this._batch.noSource++;
      this._probeMoveCondensed(task, snapshot, '跳过(无trail)', true);
      Logger.debug('[CondenserQueue] 纯凝缩日无 trail 行程，不产 moveCondensed 记录');
      return null;
    }

    const existingEntryId = await this._findDayBeadEntry(task);
    if (existingEntryId) {
      this._batch.idem++;
      return this._mergeMoveCondensedIntoDay(existingEntryId, snapshot, task, { pure: true });
    }

    const last = journeys[journeys.length - 1] || {};
    const fromName = journeys[0].fromSceneName || '某处';
    const toName = last.toSceneName || '彼处';
    // ★C2-9 展示名红线：summary 只用**展示名**，绝不拼 sceneId/拼音
    const summary = journeys.length === 1
      ? `今日行迹：从${fromName}到${toName}`
      : `今日行迹：从${fromName}到${toName}（${journeys.length}程）`;
    const flesh = journeys.map(j => j.text).filter(Boolean).join('\n');

    try {
      const bead = await models.ChronicleV2.create({
        entryId: `chnv2_d_${Date.now()}`,
        gameId: task.gameId,
        saveId: task.saveId,
        ownerType: task.ownerType,
        ownerId: task.ownerId,
        layer: 2,
        layerType: 'day',
        // ★纯凝缩日 = 令文「复用 eventType='move'」只在这一支成立（P1 C2-1）
        eventType: 'move',
        beadType: 'movement',
        condensed: true,
        // ★trail 无 entryId ⇒ 不假造、不进 condensedFrom（P1 禁做 4）
        condensedFrom: [],
        summary,
        flesh,
        spacetime: {
          year: task.year, month: task.month, day: task.day,
          hour: null, hourName: null, sceneId: last.toScene || ''
        },
        // ★落点只 metadata（Mixed）；movementMeta/beadManifest 是 strict（P1 禁做 2）
        metadata: { moveCondensed: snapshot }
      });
      this._probeMoveCondensed(task, snapshot, '新', true);
      Logger.info(`[CondenserQueue] moveCondensed 纯凝缩日珠: ${bead.entryId} (${task.ownerType}/${task.ownerId} ${task.year}-${task.month}-${task.day} 程=${journeys.length})`);
      return bead;
    } catch (err) {
      this._batch.fail++;
      Logger.warn('[CondenserQueue] moveCondensed 纯凝缩日珠写入失败（不阻塞后续）:', err.message);
      return null;
    }
  }

  /**
   * 日(L2) → 月(L3) 任务处理
   */
  async _handleConsolidateMonth(task) {
    // === Task-SCENE-01: 场景空间凝练分支 ===
    if (task.ownerType === 'scene') {
      await this._handleSceneConsolidate(task, 'month');
      return;
    }

    // === 主线B Phase B-1: 世界事件月凝练分支 ===
    if (task.ownerType === 'world') {
      await this._handleWorldConsolidate(task, 'month');
      return;
    }

    const beads = await models.ChronicleV2.find({
      gameId: task.gameId,
      saveId: task.saveId,
      ownerType: task.ownerType,
      ownerId: task.ownerId,
      layer: 2,
      'spacetime.year': task.year,
      'spacetime.month': task.month,
      // ★★G2.5-C2-1（P1 C2-7）：日级 `moveCondensed` 记录**不进月池**（否则会被再压一次 = 嵌套压缩）。
      //   ★P3-C2 修正（P3 反核发现）：判据必须是 **C2 纯凝缩日珠**（`eventType='move'`），
      //     不能是 `metadata.moveCondensed $exists` —— 混合日（有 L1 珠的正常日珠）也会带这个 bundle，
      //     按 $exists 排会把**混合日整颗日珠**踢出月池 ⇒ 该日 AI 日摘要永远进不了月记忆（静默丢内容）。
      //     C1 纯移动日珠（eventType='consolidated'）本批不动（P1 禁做 9）。
      eventType: { $ne: 'move' }
    }).sort({ 'spacetime.day': 1 });

    if (!beads || beads.length === 0) { this._batch.noSource++; return; }   // ★TD-20261008-QUEUESUMMARY：无料（原为**全静默 return**·无任何日志）
    const hasNonEmptyMonth = beads.some(b => !b.metadata?._emptyBead);
    if (!hasNonEmptyMonth && beads.length === 1) { this._batch.silentOnly++; return; }   // ★TD-20261008-QUEUESUMMARY：全静默（原为**全静默 return**）

    // ★★G-6（TD-20261115-REG4-GOV · 雷 2026-11-16 裁「G6 自然要补」·照批④ world 三支同闸成法）：
    //   病（G-1 分析抓获）：本支池查询（`:1299-1313`）**无 condensedTo 过滤 + 无幂等闸**——
    //   handler 直调/脚本重入 ⇒ 同月重凝同一组产**第二颗月珠**（与批④ world 月支同形状；
    //   今日重复=0，靠触发侧 `chronicleService:1083-1087` 的 exists 独撑）。
    //   语义照 2026-08-09 P0 成法（与 world 三支同闸逐字同型）：当月已有月珠 ⇒ 不 create，
    //   本轮源珠 `updateMany(condensedTo → 既有珠)` 归位 + `_batch.idem++` + Logger + return；
    //   幂等查询异常 ⇒ Logger.warn + 放行凝练（照 world 闸既有降级语义）。
    try {
      const existingMonthBead = await models.ChronicleV2.findOne({
        gameId: task.gameId,
        saveId: task.saveId,
        ownerType: task.ownerType,
        ownerId: task.ownerId,
        layer: 3,
        'spacetime.year': task.year,
        'spacetime.month': task.month
      }).select('entryId').lean();
      if (existingMonthBead) {
        this._batch.idem++;
        const entryIds = beads.map(b => b.entryId);
        await models.ChronicleV2.updateMany(
          { entryId: { $in: entryIds } },
          { condensedTo: existingMonthBead.entryId }
        );
        Logger.debug(`[CondenserQueue] ${task.ownerType}/${task.ownerId} 该月已有月珠 ${existingMonthBead.entryId}，${entryIds.length} 颗源珠引用归位（不重复凝练）`);
        probe('月珠-产出', `${task.ownerType}/${task.ownerId} ${task.year}年${task.month}月 | 幂等归位 ${entryIds.length} 颗 → ${existingMonthBead.entryId}`);
        return;
      }
    } catch (idemErr) {
      Logger.warn('[CondenserQueue] 月幂等检查失败（放行凝练）:', idemErr.message);
    }

    // 调用凝练引擎（Phase 4: 传入 userId 供 Embedding 读取配置）
    const condensed = await consolidationEngine.consolidate(beads, 3, task.userId);
    if (!condensed) { this._batch.engineNull++; return; }   // ★TD-20261008-QUEUESUMMARY：引擎返回 null（原为**全静默 return**）
    await this._applyCharacterHexagramFallback(task, condensed);

    const monthAnchor = await this._characterAnchorFor(task);
    const newBead = await models.ChronicleV2.create({
      ...condensed,
      layer: 3,
      layerType: 'month',
      gameId: task.gameId,
      saveId: task.saveId,
      ownerType: task.ownerType,
      ownerId: task.ownerId,
      ...(monthAnchor ? { characterAnchor: { ...(condensed.characterAnchor || {}), ...monthAnchor } } : {}),
      entryId: `chnv2_m_${Date.now()}`
    });

    await models.ChronicleV2.updateMany(
      { entryId: { $in: condensed.condensedFrom } },
      { condensedTo: newBead.entryId }
    );

    // P6-A：凝练成功后标记源珠子为冷层（flesh 完整保留，不阻塞主流程）
    await this._markSourcesCold(condensed.condensedFrom, '月');

    Logger.info('[CondenserQueue] 月凝练完成:', newBead.entryId);
    probe('月珠-产出', `${task.ownerType}/${task.ownerId} ${task.year}年${task.month}月 | ${newBead.entryId} | ${(newBead.summary || '').slice(0, 60)}`);

    // === 应物六态凝练集成（月窗口）===
    try {
      // BATCH-E E-6：改传**游戏时间窗口**（旧码 `new Date(task.year, task.month-1, 1)` 同病）
      const objectResult = await consolidationEngine.consolidateObjectState(
        task.gameId, task.saveId, { year: task.year, month: task.month }
      );
      if (objectResult && objectResult.processed > 0) {
        Logger.info(`[CondenserQueue] 应物六态凝练完成: ${objectResult.processed} 个应物, ${objectResult.transitions.length} 次态变`);
      }
    } catch (objErr) {
      Logger.warn('[CondenserQueue] 应物六态凝练失败，不影响主流程:', objErr.message);
    }
  }

  /**
   * 月(L3) → 年(L4) 任务处理
   */
  async _handleConsolidateYear(task) {
    // === Task-SCENE-01: 场景空间凝练分支 ===
    if (task.ownerType === 'scene') {
      await this._handleSceneConsolidate(task, 'year');
      return;
    }

    // === 主线B Phase B-1: 世界事件年凝练分支 ===
    if (task.ownerType === 'world') {
      await this._handleWorldConsolidate(task, 'year');
      return;
    }

    const beads = await models.ChronicleV2.find({
      gameId: task.gameId,
      saveId: task.saveId,
      ownerType: task.ownerType,
      ownerId: task.ownerId,
      layer: 3,
      'spacetime.year': task.year,
      // ★★G2.5-C2-1（P1 C2-7）：含 `moveCondensed` 的**纯凝缩日珠**不参与年池（防嵌套压缩）
      //   ★P3-C2 修正：同月池——只排 `eventType='move'` 的 C2 纯凝缩日珠；混合日珠（consolidated）照常进年池。
      eventType: { $ne: 'move' }
    }).sort({ 'spacetime.month': 1 });

    if (!beads || beads.length === 0) { this._batch.noSource++; return; }   // ★TD-20261008-QUEUESUMMARY：无料（原为**全静默 return**·无任何日志）
    const hasNonEmptyMonth = beads.some(b => !b.metadata?._emptyBead);
    if (!hasNonEmptyMonth && beads.length === 1) { this._batch.silentOnly++; return; }   // ★TD-20261008-QUEUESUMMARY：全静默（原为**全静默 return**）

    // ★★G-6（TD-20261115-REG4-GOV · 雷 2026-11-16 裁「G6 自然要补」·照批④成法）：
    //   年支与月支同形状（池查询无 condensedTo 过滤 + 原无幂等闸）——当年已有年珠 ⇒
    //   不 create，本轮源珠归位 + `_batch.idem++` + Logger + return；异常 warn 放行（同月支同批）。
    try {
      const existingYearBead = await models.ChronicleV2.findOne({
        gameId: task.gameId,
        saveId: task.saveId,
        ownerType: task.ownerType,
        ownerId: task.ownerId,
        layer: 4,
        'spacetime.year': task.year
      }).select('entryId').lean();
      if (existingYearBead) {
        this._batch.idem++;
        const entryIds = beads.map(b => b.entryId);
        await models.ChronicleV2.updateMany(
          { entryId: { $in: entryIds } },
          { condensedTo: existingYearBead.entryId }
        );
        Logger.debug(`[CondenserQueue] ${task.ownerType}/${task.ownerId} 该年已有年珠 ${existingYearBead.entryId}，${entryIds.length} 颗源珠引用归位（不重复凝练）`);
        probe('年珠-产出', `${task.ownerType}/${task.ownerId} ${task.year}年 | 幂等归位 ${entryIds.length} 颗 → ${existingYearBead.entryId}`);
        return;
      }
    } catch (idemErr) {
      Logger.warn('[CondenserQueue] 年幂等检查失败（放行凝练）:', idemErr.message);
    }

    // 调用凝练引擎（Phase 4: 传入 userId 供 Embedding 读取配置）
    const condensed = await consolidationEngine.consolidate(beads, 4, task.userId);
    if (!condensed) { this._batch.engineNull++; return; }   // ★TD-20261008-QUEUESUMMARY：引擎返回 null（原为**全静默 return**）
    await this._applyCharacterHexagramFallback(task, condensed);

    const yearAnchor = await this._characterAnchorFor(task);
    const newBead = await models.ChronicleV2.create({
      ...condensed,
      layer: 4,
      layerType: 'year',
      gameId: task.gameId,
      saveId: task.saveId,
      ownerType: task.ownerType,
      ownerId: task.ownerId,
      ...(yearAnchor ? { characterAnchor: { ...(condensed.characterAnchor || {}), ...yearAnchor } } : {}),
      entryId: `chnv2_y_${Date.now()}`
    });

    await models.ChronicleV2.updateMany(
      { entryId: { $in: condensed.condensedFrom } },
      { condensedTo: newBead.entryId }
    );

    // P6-A：凝练成功后标记源珠子为冷层（flesh 完整保留，不阻塞主流程）
    await this._markSourcesCold(condensed.condensedFrom, '年');

    Logger.info('[CondenserQueue] 年凝练完成:', newBead.entryId);
    probe('年珠-产出', `${task.ownerType}/${task.ownerId} ${task.year}年 | ${newBead.entryId} | ${(newBead.summary || '').slice(0, 60)}`);

    // === 应物六态凝练集成（年窗口）===
    try {
      // BATCH-E E-6：改传**游戏时间窗口**（旧码 `new Date(task.year,0,1)` 在游戏年 127 万时是 Invalid Date）
      const objectResult = await consolidationEngine.consolidateObjectState(
        task.gameId, task.saveId, { year: task.year }
      );
      if (objectResult && objectResult.processed > 0) {
        Logger.info(`[CondenserQueue] 应物六态凝练完成: ${objectResult.processed} 个应物, ${objectResult.transitions.length} 次态变`);
      }
    } catch (objErr) {
      Logger.warn('[CondenserQueue] 应物六态凝练失败，不影响主流程:', objErr.message);
    }
  }

  /**
   * 世界事件凝练（B3-1 ~ B3-3 实现）
   * 多源聚合 + 叙事合成 + 层级递进
   * @param {Object} task - 凝练任务
   * @param {String} level - 'day' | 'month' | 'year'
   */
  async _handleWorldConsolidate(task, level) {
    try {
      // 1. 确定源层级和目标层级
      const { sourceLayer, targetLayer, targetLayerType, timeQuery } = this._resolveLevelParams(level, task);

      // 2. 查询源珠子
      const beads = await models.ChronicleV2.find({
        gameId: task.gameId,
        saveId: task.saveId,
        ownerType: 'world',
        ownerId: 'world',
        layer: sourceLayer,
        condensedTo: { $exists: false },
        ...timeQuery
      }).sort({ 'spacetime.hour': 1 });

      // 3. 无珠子或仅silence则跳过
      const validBeads = beads.filter(b => b.eventType !== 'silence');
      if (validBeads.length === 0) {
        this._batch.noSource++;   // ★TD-20261008-QUEUESUMMARY：无料（出口·原只有 Logger.debug）
        Logger.debug(`[CondenserQueue] world ${level} 凝练：无有效珠子，跳过`);
        // ★TD-20261115-WORLDCOND-FIX 件①丁-1（探针纯增·原 Logger 一字不抹）：无料出口
        probe('日凝练-world', `无料 level=${level} ${task.year}-${task.month}-${task.day} saveId=${task.saveId}（源珠=${beads.length} 颗全 silence）`);
        return;
      }

      // ★★TD-20261115-WORLDCOND-FIX 件②（承重行）：world 支**日级同日幂等闸**。
      //   为什么在这里：本支此前**零幂等**（原 :1357 无条件 create·2026-10-09 RECONDENSE
      //   实证 18/18 重凝组全 world）——件③自愈重发与件④日级 Range 都会让 world 日任务
      //   **重入**，无闸则重复产珠（自愈变自残·令文 §二「乙案硬前置」）。
      //   ★落点钉在**引擎调用前**（P1-20261115-WORLDCOND-FIX §四-D3：与通用支同日幂等
      //   `:879` 在 `:961` 之前同序——命中即省引擎跑，不落在 create 前）。
      //   ★★2026-11-15 扩为三支同闸（TD-20261115-REG4-GOV 批④·雷裁·WATCH-20261115-REG4 §案④）：
      //   月支触发侧原**零「已有月珠」判据**（`triggerMonthConsolidation` 产物一路由）、
      //   年支触发侧有闸 handler 无（单闸）——「同月/同年二次触发且有料 ⇒ 产第二颗」
      //   与日级 RECONDENSE 同构（未爆·暗卫真库 L3/L4 重复组=0），本批照 day 支成法同补。
      //   timeQuery 形态三支不同（day=`{year,month,day}`·month=`{year,month}`·year=`{year}`·
      //   `_resolveLevelParams` 已按支分解），findOne 直接复用其解构值即天然正确。
      //   语义照通用支 2026-08-09 P0 成法：该窗已有目标层珠 ⇒ 不 create，本轮未凝练源珠
      //   `updateMany(condensedTo → 既有珠)` 归位 + `_batch.idem++` + Logger + return；
      //   幂等查询异常 ⇒ Logger.warn + 放行凝练（照 `:954-957` 既有降级语义）。
      if (level === 'day' || level === 'month' || level === 'year') {
        try {
          const existingDayBead = await models.ChronicleV2.findOne({
            gameId: task.gameId,
            saveId: task.saveId,
            ownerType: 'world',
            ownerId: 'world',
            layer: targetLayer,
            ...timeQuery
          }).select('entryId').lean();
          if (existingDayBead) {
            this._batch.idem++;   // ★TD-20261008-QUEUESUMMARY：幂等归位（计数格既有 :100）
            const entryIds = validBeads.map(b => b.entryId);
            await models.ChronicleV2.updateMany(
              { entryId: { $in: entryIds } },
              { condensedTo: existingDayBead.entryId }
            );
            const _lv = { day: '日', month: '月', year: '年' }[level] || level;
            Logger.debug(`[CondenserQueue] world 该${_lv}已有${_lv}珠 ${existingDayBead.entryId}，${entryIds.length} 颗未凝练源珠引用归位（不重复凝练）`);
            // ★TD-20261115-WORLDCOND-FIX 件①丁-1（探针纯增·锁位档 §四-D4 五出口之幂等格）
            probe('日凝练-world', `幂等归位 level=${level} ${task.year}-${task.month}-${task.day} saveId=${task.saveId} 归位=${entryIds.length} 颗 → ${existingDayBead.entryId}`);
            return;
          }
        } catch (idemErr) {
          // 幂等检查失败不阻断凝练（放行，保持既有降级语义）
          Logger.warn('[CondenserQueue] world 同窗幂等检查失败（放行凝练）:', idemErr.message);
        }
      }

      // 4. 调用 consolidateWorld
      const condensed = await consolidationEngine.consolidateWorld(validBeads, level, task);
      if (!condensed) {
        this._batch.engineNull++;   // ★TD-20261008-QUEUESUMMARY：引擎返回 null（出口）
        Logger.warn(`[CondenserQueue] world ${level} 凝练：consolidateWorld 返回 null`);
        // ★TD-20261115-WORLDCOND-FIX 件①丁-1（探针纯增）：引擎空出口
        probe('日凝练-world', `引擎空 level=${level} ${task.year}-${task.month}-${task.day} saveId=${task.saveId}（源珠=${validBeads.length} 颗）`);
        return;
      }

      // 5. 创建新珠子
      const levelPrefix = { day: 'wd', month: 'wm', year: 'wy' }[level] || 'w';
      const newBead = await models.ChronicleV2.create({
        ...condensed,
        gameId: task.gameId,
        saveId: task.saveId,
        ownerType: 'world',
        ownerId: 'world',
        entryId: `chnv2_${levelPrefix}_${Date.now()}_${Math.floor(Math.random() * 10000)}`
      });

      // 6. 更新源珠子 condensedTo
      await models.ChronicleV2.updateMany(
        { entryId: { $in: validBeads.map(b => b.entryId) } },
        { condensedTo: newBead.entryId }
      );

      // P6-A：凝练成功后标记源珠子为冷层（flesh 完整保留，不阻塞主流程）
      await this._markSourcesCold(validBeads.map(b => b.entryId), `world ${level}`);

      Logger.info(`[CondenserQueue] world ${level} 凝练完成: ${newBead.entryId}, 源珠子=${validBeads.length}`);
      // ★TD-20261115-WORLDCOND-FIX 件①丁-1（探针纯增）：产出出口
      const catastropheDimension = newBead.metadata?._dimensions?.catastrophe;
      const catastropheTrace = level === 'day' && catastropheDimension?.count > 0
        ? ` sourceEntryId=${catastropheDimension.sourceEntryId || 'null'} bodySourceEntryId=${catastropheDimension.bodySourceEntryId || 'null'} missing=${(catastropheDimension.missing || []).join('|') || '无'}`
        : '';
      const factionDimension = level === 'month' ? newBead.metadata?._dimensions?.faction_change : null;
      const factionTrace = factionDimension?.count > 0
        ? ` factionEvidence=${(factionDimension.factionEvidence || []).length} factionNames=${factionDimension.factionName ? 1 : (factionDimension.factions || []).length} factionMissing=${(factionDimension.missing || []).join('|') || '无'}`
        : '';
      probe('日凝练-world', `产出 level=${level} ${task.year}-${task.month}-${task.day} saveId=${task.saveId} ${newBead.entryId} 源珠=${validBeads.length} 颗${catastropheTrace}${factionTrace}`);
      if (level === 'month') {
        probe('P3-世界月珠', `: ${newBead.entryId} | ${(newBead.summary || '').slice(0, 80)}`);
      }
    } catch (err) {
      Logger.error(`[CondenserQueue] world ${level} 凝练异常:`, err.message);
      // ★TD-20261115-WORLDCOND-FIX 件①丁-1（探针纯增）：异常出口
      try {
        probe('日凝练-world', `异常 level=${level} ${task.year}-${task.month}-${task.day} saveId=${task.saveId} err=${err.message}`);
      } catch (_) { /* 埋点静默 */ }
      // 错误不阻塞主流程
    }
  }

  /**
   * P6-A：凝练成功后将源珠子标记为冷层
   * 施工令 TD-P6A 工序 P6A-2：
   *   - 在 condensedTo 写入之后调用，确保凝练链路完整
   *   - 标记失败不阻塞凝练主流程（try-catch 包裹）
   * @param {Array<String>} entryIds - 源珠子 entryId 列表
   * @param {String} contextLabel - 日志上下文（如 '日' / '场景day' / 'world month'）
   */
  async _markSourcesCold(entryIds, contextLabel) {
    if (!Array.isArray(entryIds) || entryIds.length === 0) return;
    try {
      const ChronicleColdStorage = require('./ChronicleColdStorage');
      const result = await ChronicleColdStorage.markCold(entryIds);
      Logger.debug(`[CondenserQueue] ${contextLabel}凝练：${result?.modifiedCount ?? entryIds.length} 颗源珠子已标记冷层`);
    } catch (coldErr) {
      Logger.warn(`[CondenserQueue] ${contextLabel}凝练冷层标记失败（不影响凝练结果）:`, coldErr.message);
    }
  }

  /**
   * 解析层级参数（B3-1 辅助方法）
   * @private
   */
  _resolveLevelParams(level, task) {
    switch (level) {
      case 'day':
        return {
          sourceLayer: 1,
          targetLayer: 2,
          targetLayerType: 'day',
          timeQuery: {
            'spacetime.year': task.year,
            'spacetime.month': task.month,
            'spacetime.day': task.day
          }
        };
      case 'month':
        return {
          sourceLayer: 2,
          targetLayer: 3,
          targetLayerType: 'month',
          timeQuery: {
            'spacetime.year': task.year,
            'spacetime.month': task.month
          }
        };
      case 'year':
        return {
          sourceLayer: 3,
          targetLayer: 4,
          targetLayerType: 'year',
          timeQuery: {
            'spacetime.year': task.year
          }
        };
      default:
        Logger.warn(`[CondenserQueue] 未知 world 凝练层级: ${level}`);
        return { sourceLayer: 1, targetLayer: 2, targetLayerType: 'day', timeQuery: {} };
    }
  }

  /**
   * 获取队列状态（GW-009：透出内部队列+在飞数——修 staging 归零假象，
   * /api/stats/queue 此前只见 QueueManager staging，condenserQueue 内部积压不可见）
   */
  getStatus() {
    return {
      length: this.queue.length,
      processing: this.processing,
      inflight: this._inflightPromises.size,
      inflightByTrack: { ...this._inflightByTrack },
      trackConcurrency: { ...this.trackConcurrency }
    };
  }
}

const singleton = new CondenserQueue();
singleton.CondenserQueue = CondenserQueue;
module.exports = singleton;
