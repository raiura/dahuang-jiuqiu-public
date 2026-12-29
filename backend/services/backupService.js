/**
 * 实时备份服务 - MongoDB 为主，JSON 为准实时备份
 * v2.1 架构重构：
 * - MongoDB 是唯一数据源
 * - JSON 文件仅用于崩溃恢复
 * - 100ms 防抖导出，只导出 dirty 集合
 * - 启动时自动检测并恢复空集合
 *
 * v2.2（DS-2026-0723-DATA-POLLUTION 定音）：防污染版本化
 * - 镜像写入时与当前镜像内容比对（hash），无变化不产版本
 * - 有变化时追加写 data/versions/{collection}/{timestamp}.json，分层保留（★2026-09-20 审计 R-01：近期 3 份+每日 1 份存 3 天+总体积 ≤2GB·旧 KEEP=20 对 420MB 集合=8.4GB 无界贴近盘满）
 * - 新增 restoreCollectionAt(collection, timestamp) 时间点回滚
 * - restoreAllIfEmpty 恢复后打印显著 warn（恢复来源为镜像，可能已污染）
 */

const fs = require('fs').promises;
const fsSync = require('fs');   // QMZ-20260908-001 治本：流式写镜像用 createWriteStream
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const Logger = require('../utils/logger');

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ★★TD-20260930-SILENT2 件一（DRIFTMAP · **收敛点**）：漂移审计的「集合 → registry 实体」表
//   **不再由本服务自持** —— 改前 `_auditTemplateFieldDrift` 内联
//   `const COLLECTION_TO_ENTITY = { characters, scenes, objects }`（**3 条**），
//   而写侧 authority 用的是 `scripts/import-world-data.js` 的 **5 条**同名表
//   ⇒ ★**同一张映射表在仓里分叉**（`INV-20260929-DRIFTMAP`）。
//   现在改为从 **registry 层唯一权威表** `schemas/index.js` 的 `COLLECTION_TO_ENTITY` 派生 ——
//   与 `scripts/import-world-data.js` 的写侧分派表**同一处**（判例 ④-41「判定权威不许分叉」；
//   `INV-20260929-UNIFY`：「**能收回一处就不两处都修**」）。
//   ★后果（改前）：`games`/`worldbookentries`（2026-09-29 两次补 registry 的**正是这两个**）
//     在 `:610 if (!entity || …) return;` **静默早退** ⇒「每次备份都跑、这两个集合永远不审」。
//   ★依赖面：本文件与 `../schemas` 的边**本就存在**（原来在审计函数里 lazy require 它）
//     ⇒ 本次收敛**不新增任何依赖边**（也**不**新造共享常量模块）。
const { COLLECTION_TO_ENTITY } = require('../schemas');

/** ★漂移审计面 = 唯一权威表的**键**（★不许第二份手写名单·照 `import-world-data.js:207` 的 `Object.keys` 范式） */
const DRIFT_AUDIT_COLLECTIONS = Object.keys(COLLECTION_TO_ENTITY);

/**
 * ★旧镜像整 parse 的**体积护栏**（承 2026-09-17 流式化/OOM 治本的同一条纪律）。
 *   历史：旧镜像的整 parse 面在 `921b53ce`（2026-09-17 流式化改造）里被**有意收窄**过；
 *   本批把它从"手写三集合"改成"**跟随唯一权威表**"⇒ 若哪天有集合加入审计面而体积很大，
 *   不会把 OOM 带回来；超限时**响亮跳过**（★不再静默 —— 静默正是本批要治的病）。
 */
const DRIFT_OLD_MIRROR_MAX_BYTES = 8 * 1024 * 1024;

/**
 * ★TD-20260930-SILENT2 件二（VERDIR）：**恢复目标的"名实核对"纯函数**（只读·纯·不改恢复语义）
 *
 * 病（`INV-20260929-VERDIR`）：`restoreCollectionAt` **用同一个字符串同时当"版本目录名"与"集合名"**
 *   ⇒ 操作者照 `versions/` 里看到的**旧名**（`user_saves`/`user_characters`/`user_ai_configs`/
 *   `user_settings`/`gallery`）恢复 ⇒ 目录**存在** ⇒ 不抛错 ⇒ `db.collection('user_saves').deleteMany({})`
 *   （真库无此集合 ⇒ 空操作）+ 灌旧档 ⇒ **报"已回滚"却什么都没恢复**（真集合 `usersaves` **纹丝不动**）。
 *
 * 本函数**只做可观测**：判定传入名是否是**当前真库（mongoose 模型）名下**的集合，并在不是时
 *   给出**疑似同名物**（判例 ④-41 同族：同名物的第二个出口）。
 * ★**不**在这里拒绝、**不**改恢复语义（`restoreCollectionAt` 的 deleteMany/insertMany 与抛错逐字未变）。
 *
 * @param {string} collectionName - 调用方传入的目标名（同时被当成目录名与集合名）
 * @param {string[]} liveCollectionNames - 当前真库集合名（来自 `mongoose.models`）
 * @returns {{ known: boolean|null, suspected: string[], reason: string }}
 *   `known === null` ⇒ **无法核对**（未加载模型·如单测/离线）⇒ 调用方**不得**据此报错
 */
function checkRestoreTargetName(collectionName, liveCollectionNames) {
  const live = Array.isArray(liveCollectionNames) ? liveCollectionNames.filter(Boolean) : [];
  if (live.length === 0) {
    return { known: null, suspected: [], reason: '未取到当前集合名单（模型未加载）⇒ 无法核对名实' };
  }
  if (live.includes(collectionName)) return { known: true, suspected: [], reason: '' };
  // 保守启发式（只用于**报告候选**，不参与任何判定）：去非字母数字并小写，再削掉英文复数尾
  //   （`ies→y`：`galleries`→`gallery`；`s$`：`usersaves`/`user_saves`→`usersave`）
  //   ⇒ 同干（stem 相等）判为疑似同名物；或**较短一方 ≥6 字**的互为前缀（避免 `users`/`user` 这类噪声）。
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const stem = (s) => norm(s).replace(/ies$/, 'y').replace(/s$/, '');
  const n = stem(collectionName);
  const suspected = live.filter((name) => {
    const m = stem(name);
    if (m === n) return true;
    const shorter = Math.min(m.length, n.length);
    return shorter >= 6 && (m.startsWith(n) || n.startsWith(m));
  });
  return {
    known: false,
    suspected,
    reason: suspected.length > 0
      ? `★不在当前真库集合名单内；疑似同名物：${suspected.join(', ')}`
      : '★不在当前真库集合名单内（且未找到疑似同名物）',
  };
}

// 测试/独立恢复可显式重定向镜像目录；缺省生产路径逐字不变。
const DATA_DIR = process.env.BACKUP_DATA_DIR
  ? path.resolve(process.env.BACKUP_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const VERSIONS_DIR = process.env.BACKUP_VERSIONS_DIR
  ? path.resolve(process.env.BACKUP_VERSIONS_DIR)
  : path.join(DATA_DIR, 'versions');
// ★2026-09-20 审计 R-01 治本（雷定音）：旧单维 VERSIONS_KEEP=20 对 chronicle-v2（单份≈420MB）
//   = 8.4GB 无界贴近盘满，MongoDB 已两度因 C 盘空间不足索引构建失败（index-build-fail 日志在案）。
//   改分层保留——与 5 分钟全量 JSON 备份分工：备份管恢复底座，版本快照只留回滚窗口。
const VERSIONS_KEEP_RECENT = 3;       // ① 近期快照：最近 N 份恒保（回滚窗口）
const VERSIONS_DAILY_KEEP_DAYS = 3;   // ② 每日归档：每天最新 1 份·存 N 天
const VERSIONS_MAX_TOTAL_MB = 2048;   // ③ 总体积硬顶：超限从最旧删起（①窗口不破）

// ★TD-20261114-STREAMTMP（B 轨 AUDIT-LEGACY D 类 D-1 处置·雷 2026-11-14 定音「保留最近三天的就行」）
//   备份流半成品 `*.stream.tmp` 保留期 = 3 天（与上面版本轮转的 3 天同口径·不新造第二套天数）。
//   ★为什么可以删：`_atomicRename` 的「失败保留 tmp」（:950）保护的是**完整快照**；
//     进程崩溃在半途的 tmp 是**截断写**（尾部没有 `]}`），既不是快照、也没有对照正本 ⇒ 无数据价值。
//   ★护栏：**完整且无正本**的到期 tmp 一律**隔离不删**（留证 + 探针报出）——那才是 950 定音要保的对象。
const STREAMTMP_KEEP_DAYS = 3;
/** 备份流半成品名形：`<file>.<pid>.<base36time><seq>.stream.tmp`（与 `_streamAtomicJson` 生成式逐字一致） */
const STREAMTMP_SUFFIX_RE = /\.\d+\.[a-z0-9]+\.stream\.tmp$/;
const DEBOUNCE_MS = 100;

/**
 * 骤降闸判定（纯函数·抽出供单测）
 * 「已确认清除」(purgeConfirmed) 时不拦——合法的批量删除走 confirmPurge 显式出口
 * （TD-20260914-OPENING-BLOCKER §一·A：闸门只认「新旧比 < 0.2」曾把 chronicle-v2 锁死 29 小时）。
 */
function shouldBlockDrop(oldCount, newCount, purgeConfirmed = false) {
  if (purgeConfirmed) return false;
  return newCount < oldCount && newCount / oldCount < 0.2;
}

/**
 * 分层版本轮转规划（纯函数·抽出供单测——★2026-09-20 审计 R-01 治本·雷定音）
 * 输入文件名升序表 ⇒ 输出 {keep, delete}：
 * ① 近期 keepRecent 份恒保（回滚窗口）② 每日最新 1 份·存 dailyDays 天 ③ 总体积超 maxTotalMB 从最旧删（①不破）
 */
function planVersionRotation(all, opts = {}) {
  const keepRecent = opts.keepRecent ?? VERSIONS_KEEP_RECENT;
  const dailyDays = opts.dailyDays ?? VERSIONS_DAILY_KEEP_DAYS;
  const maxTotalMB = opts.maxTotalMB ?? VERSIONS_MAX_TOTAL_MB;
  const sizeOf = opts.sizeOf || (() => 0);
  const keep = new Set(all.slice(-keepRecent));
  const byDay = new Map();
  // all 升序 ⇒ 同日重复 set 覆盖 ⇒ 每天留下的是「当天最后一份」（最新）
  for (const f of all) {
    const d = (f.match(/^(\d{4}-\d{2}-\d{2})T/) || [])[1];
    if (d) byDay.set(d, f);
  }
  const cutoff = Date.now() - dailyDays * 86400000;
  for (const [d, f] of byDay) {
    if (new Date(`${d}T00:00:00Z`).getTime() >= cutoff) keep.add(f);
  }
  const victims = all.filter(f => !keep.has(f));
  const queue = all.filter(f => keep.has(f));
  let total = queue.reduce((s, f) => s + (sizeOf(f) || 0), 0);
  const capped = [];
  while (total > maxTotalMB * 1048576 && queue.length > keepRecent) {
    const v = queue.shift();
    total -= sizeOf(v) || 0;
    keep.delete(v); // ★单测 ③c 抓获：capped 必须同步出 keep 集（keep∩del=∅ 是本函数不变量）
    capped.push(v);
  }
  return { keep: [...keep], del: [...victims, ...capped], totalKeptBytes: total };
}

/**
 * 备份流半成品到期规划（纯函数·抽出供单测·★TD-20261114-STREAMTMP）
 *
 * 输入 `entries: [{ name, mtimeMs, complete, hasCounterpart }]`，输出 **互斥三集** `{ keep, del, quarantine }`：
 *   ① 非 `*.stream.tmp` 一律 keep（本策略只治备份流半成品·.tmp/.bak/.json 一字不动）；
 *   ② 未到期 keep（`mtimeMs >= nowMs - days*86400000`）；
 *   ③ 到期且**完整、无正本** ⇒ quarantine（★950 定音保护面·不删·留证）；
 *   ④ 其余到期（截断写 / 有正本）⇒ del。
 * ★不变量：keep ∩ del ∩ quarantine = ∅，且三者并集 = 入参全集（单测钉住）。
 */
function planStaleTmpPurge(entries, opts = {}) {
  const days = opts.days ?? STREAMTMP_KEEP_DAYS;
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff = nowMs - days * 86400000;
  const keep = [];
  const del = [];
  const quarantine = [];
  for (const e of entries) {
    if (!(typeof e.name === 'string' && STREAMTMP_SUFFIX_RE.test(e.name))) { keep.push(e); continue; }
    if (!(e.mtimeMs < cutoff)) { keep.push(e); continue; }
    if (e.complete === true && e.hasCounterpart === false) { quarantine.push(e); continue; }
    del.push(e);
  }
  return { keep, del, quarantine };
}

class BackupService {
  constructor() {
    this.dirtyCollections = new Set();
    this.saveTimeout = null;
    this.autoSaveInterval = null;
    this.dailyBackupTimeout = null;
    this.isRunning = false;
    this._purgeConfirmed = new Set(); // 「已确认清除」豁免集合（confirmPurge 登记·gate 单次消费）
    // ★TD-20261228-BACKUP-ANTIOOM：备份串行队列尾指针——防全量/定时/删档 confirmPurge 并发叠内存与抢消费豁免位
    this._backupQueueTail = Promise.resolve();
    // ★2026-09-14 镜像陈旧案（chronicle-v2 每 5 分钟 EPERM）：镜像写失败此前只落一行 ERROR
    //   日志、tmp 还被 unlink 掉（快照直接丢），且 fullBackup 照打「全量备份完成」——
    //   静默 + 说谎报。以下两处状态让失败可查（getMirrorHealth）与可告警（10 分钟节流）。
    this.mirrorFailures = new Map();  // collection → { firstFailureAt, attempts, lastError, tempKept, mirrorMtime }
    this._mirrorAlertAt = new Map();  // collection → 上次写告警文件的时间戳（节流）
    this._lastFullBackupAt = null;
    this._lastFullBackupFailures = [];
  }

  // ========== 公共 API ==========

  /**
   * 标记某个集合需要备份
   */
  markDirty(collectionName) {
    this.dirtyCollections.add(collectionName);
    this._debouncedSave();
  }

  /**
   * 【TD-20260914-OPENING-BLOCKER §一·A / E 批】「已确认清除 ⇒ 重新基线」显式出口。
   * 骤降 gate 只认「新旧比 < 0.2」且无确认出口——合法的批量删除（删档级联/清档）会把闸门永久锁死
   * （2026-09-13 chronicle-v2 实案：清 49,145 颗 ⇒ 锁 29 小时·长期档无回滚底）。
   * 删除方在清除后调用本方法：豁免告警一次 + 允许写空基线 + 立即重写真镜像 + 审计留痕。
   * 测试环境（NODE_ENV=test）不写真实镜像/日志，直接返回。
   * @param {string} collectionName
   * @param {{operator?:string, reason?:string, purgedCount?:number}} [meta]
   */
  /**
   * ★TD-20261228-BACKUP-ANTIOOM：串行备份队列——同一时刻只跑一个备份任务（防多任务大分配叠内存与 tmp 竞争）。
   * 队列本身吞掉前序异常（失败不卡死后续任务），返回给调用方的是本任务真实 Promise（结果/错误如实传回）。
   * 内部私有方法（_fullBackupNow/_confirmPurgeNow）不再嵌套入队，防 Promise 自锁。
   */
  _enqueueBackup(task) {
    const run = this._backupQueueTail.then(() => task(), () => task());
    this._backupQueueTail = run.then(() => undefined, () => undefined);
    return run;
  }

  async confirmPurge(collectionName, meta = {}) {
    if (process.env.NODE_ENV === 'test') return;
    // ★豁免位登记→单次消费→finally清理闭环放进同一个串行队列任务，杜绝被并发的 fullBackup 抢走豁免位
    return this._enqueueBackup(() => this._confirmPurgeNow(collectionName, meta));
  }

  async _confirmPurgeNow(collectionName, meta = {}, opts = {}) {
    const dataDir = opts.dataDir || DATA_DIR;
    const logDir = opts.logDir || path.join(__dirname, '..', 'logs');
    const { operator = 'system', reason = '', purgedCount = null } = meta;
    const oldCount = await this._readMirrorCount(collectionName);
    this._purgeConfirmed.add(collectionName);
    try {
      await this._backupCollectionByName(collectionName);
    } finally {
      this._purgeConfirmed.delete(collectionName); // 不滞留豁免（gate 内本已单次消费·双保险）
    }

    // 审计留痕：旧 count / 新 count / 操作者 / 原因 / 镜像 sha256（六步纪律的留痕面）
    try {
      const filePath = path.join(dataDir, `${collectionName}.json`);
      const db = mongoose.connection.db;
      const newCount = db ? await db.collection(collectionName).countDocuments() : null;
      const mirrorSha256 = await this._hashFile(filePath);
      await fs.mkdir(logDir, { recursive: true }).catch(() => {});
      await fs.writeFile(path.join(logDir, `backup-baseline-reset-${Date.now()}.json`), JSON.stringify({
        timestamp: new Date().toISOString(),
        collection: collectionName,
        oldCount,
        newCount,
        purgedCount,
        operator,
        reason,
        mirrorSha256,
        mechanism: 'confirmPurge / TD-20260914-OPENING-BLOCKER §一·A'
      }, null, 2));
      Logger.info(`[BackupService] 已确认清除并重新基线 ${collectionName}: ${oldCount} → ${newCount}（${reason}）`);
    } catch (err) {
      Logger.error(`[BackupService] 写基线重置审计失败(${collectionName}):`, err.message);
    }
  }

  /** 读镜像头 300 字节取 count（避免整读大文件；缺镜像/损坏返回 null） */
  async _readMirrorCount(collectionName) {
    try {
      const fh = await fs.open(path.join(DATA_DIR, `${collectionName}.json`), 'r');
      const buf = Buffer.alloc(300);
      await fh.read(buf, 0, 300, 0);
      await fh.close();
      const m = /"count"\s*:\s*(\d+)/.exec(buf.toString('utf8'));
      return m ? parseInt(m[1], 10) : null;
    } catch {
      return null;
    }
  }

  /** 流式 sha256（大镜像不整读；失败返回 null） */
  async _hashFile(filePath) {
    return new Promise((resolve) => {
      const hash = crypto.createHash('sha256');
      require('fs').createReadStream(filePath)
        .on('data', (d) => hash.update(d))
        .on('end', () => resolve(hash.digest('hex')))
        .on('error', () => resolve(null));
    });
  }

  /**
   * 立即全量备份所有集合
   */
  async fullBackup() {
    // ★TD-20261228-BACKUP-ANTIOOM：定时/启动/退出/手动全量备份统一走串行队列，不与 confirmPurge 并发叠内存
    return this._enqueueBackup(() => this._fullBackupNow());
  }

  async _fullBackupNow() {
    const _fbStart = Date.now();
    const models = Object.keys(mongoose.models);
    Logger.info(`[BackupService] 开始全量备份 ${models.length} 个集合...`);
    const failures = [];
    for (const modelName of models) {
      const r = await this._backupCollection(modelName);
      if (r === false) failures.push(modelName);
    }
    const _fbElapsed = Date.now() - _fbStart;
    this._lastFullBackupAt = new Date().toISOString();
    this._lastFullBackupFailures = failures;
    // ★判例㉒：失败不得伪装成「完成」。此前日志只有「全量备份完成」，掩盖了集合级写失败。
    if (failures.length > 0) {
      Logger.error(`[BackupService ALERT] 全量备份**未全部成功**：${failures.length}/${models.length} 个集合未写成镜像 [${failures.join(', ')}]（耗时 ${_fbElapsed}ms·镜像已陈旧 ⇒ restoreAllIfEmpty 会恢复出旧数据）`);
    } else {
      Logger.info(`[BackupService] 全量备份完成，耗时 ${_fbElapsed}ms`);
    }
    return { elapsedMs: _fbElapsed, failures, at: this._lastFullBackupAt };
  }

  /**
   * 镜像健康度（供 GET /api/health/backup 暴露；「失败要响亮」的机器可读面）
   */
  getMirrorHealth() {
    const failing = {};
    for (const [name, info] of this.mirrorFailures) failing[name] = info;
    return {
      autoBackupRunning: this.isRunning,
      lastFullBackupAt: this._lastFullBackupAt,
      lastFullBackupFailures: this._lastFullBackupFailures.slice(),
      staleMirrors: failing,
      staleCount: Object.keys(failing).length
    };
  }

  /**
   * 记录一次镜像写失败（不静默：ERROR 日志 + 告警文件 + 状态位）。
   * 告警文件同名覆盖并 10 分钟节流——2026-09-13 的骤降闸一次一案写了 ~300 个告警文件，反而无人看。
   */
  _recordMirrorFailure(collectionName, filePath, error, tempKept) {
    const now = Date.now();
    const prev = this.mirrorFailures.get(collectionName) || { firstFailureAt: new Date(now).toISOString(), attempts: 0 };
    prev.attempts += 1;
    prev.lastFailureAt = new Date(now).toISOString();
    prev.lastError = error ? `${error.code || ''} ${error.message}`.trim() : 'unknown';
    prev.tempKept = tempKept;
    prev.mirrorFile = filePath;
    this.mirrorFailures.set(collectionName, prev);

    Logger.error(`[BackupService ALERT] 镜像陈旧未更新 ${collectionName}.json：${prev.lastError}`
      + `（首次失败 ${prev.firstFailureAt}·累计 ${prev.attempts} 次·完整快照已保留 ${tempKept}）`);

    const lastAlert = this._mirrorAlertAt.get(collectionName) || 0;
    if (now - lastAlert < 10 * 60 * 1000) return;
    this._mirrorAlertAt.set(collectionName, now);
    const logDir = path.join(__dirname, '..', 'logs');
    fs.mkdir(logDir, { recursive: true })
      .then(() => fs.writeFile(path.join(logDir, `backup-mirror-stale-${collectionName}.json`),
        JSON.stringify({ collection: collectionName, ...prev, mechanism: 'backupService._atomicWrite' }, null, 2)))
      .catch((e) => Logger.debug('[BackupService] 镜像陈旧告警文件写入失败:', e.message));
  }

  /**
   * 镜像恢复更新 ⇒ 清账（并把「已恢复」写进日志，形成失败→恢复的闭环留痕）
   */
  _clearMirrorFailure(collectionName) {
    const prev = this.mirrorFailures.get(collectionName);
    if (!prev) return;
    this.mirrorFailures.delete(collectionName);
    this._mirrorAlertAt.delete(collectionName);
    try { fs.unlink(path.join(__dirname, '..', 'logs', `backup-mirror-stale-${collectionName}.json`)).catch(() => {}); } catch (_) { /* ignore */ }
    Logger.info(`[BackupService] 镜像已恢复更新 ${collectionName}.json（此前失败 ${prev.attempts} 次·首次 ${prev.firstFailureAt}）`);
  }

  /**
   * 如果 MongoDB 集合为空且 JSON 备份存在，自动恢复
   */
  async restoreAllIfEmpty() {
    const models = Object.keys(mongoose.models);
    let restoredCount = 0;

    for (const modelName of models) {
      const Model = mongoose.models[modelName];
      if (!Model) continue;

      const collectionName = Model.collection.collectionName;
      try {
        const count = await Model.countDocuments();
        if (count === 0) {
          const restored = await this._restoreCollection(Model, collectionName);
          if (restored > 0) {
            Logger.info(`[BackupService] 已从 JSON 恢复 ${collectionName}: ${restored} 条记录`);
            restoredCount++;
          }
        }
      } catch (err) {
        Logger.error(`[BackupService] 恢复 ${collectionName} 失败:`, err.message);
      }
    }

    if (restoredCount > 0) {
      Logger.info(`[BackupService] 共恢复 ${restoredCount} 个集合的数据`);
      Logger.warn('[BackupService] ⚠ 本次恢复来源为 JSON 镜像——镜像在污染发生后数秒内即收敛到污染态。' +
        '如怀疑数据被污染而非删除，请用 restore-version（restoreCollectionAt）回滚到污染前版本。');
    }
    return restoredCount;
  }

  /**
   * 启动自动备份（定时全量 + 退出保存）
   */
  startAutoBackup(intervalMinutes = 5) {
    if (this.isRunning) return;
    this.isRunning = true;

    // 先做一次全量备份
    this.fullBackup().catch(err => {
      Logger.error('[BackupService] 初始全量备份失败:', err.message);
    });

    // ★TD-20261114-STREAMTMP：开机扫一次到期备份流半成品（异步·不挡启动·失败不拦）
    this.purgeStaleStreamTmp().catch(err => {
      Logger.error('[BackupService] 备份流半成品清理失败:', err.message);
    });

    // 定时全量备份
    this.autoSaveInterval = setInterval(() => {
      this.fullBackup().catch(err => {
        Logger.error('[BackupService] 定时全量备份失败:', err.message);
      });
    }, intervalMinutes * 60 * 1000);

    // 每日备份（计算到明天凌晨2点的时间差）
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 2, 0, 0);
    const msUntilBackup = tomorrow.getTime() - now.getTime();
    this.dailyBackupTimeout = setTimeout(() => {
      this._createDailyBackup().catch(err => {
        Logger.error('[BackupService] 每日备份失败:', err.message);
      });
      setInterval(() => {
        this._createDailyBackup().catch(err => {
          Logger.error('[BackupService] 每日备份失败:', err.message);
        });
      }, 24 * 60 * 60 * 1000);
    }, msUntilBackup);

    // 进程退出时保存（不再直接 process.exit，由 server.js 统一控制退出码）
    const exitHandler = async (signal) => {
      Logger.info(`[BackupService] 收到 ${signal}，执行退出备份...`);
      try {
        await this.fullBackup();
      } catch (err) {
        Logger.error('[BackupService] 退出备份失败:', err.message);
      }
      // 不调用 process.exit，让 server.js 的 gracefulShutdown 决定最终退出码
    };
    process.on('SIGINT', () => exitHandler('SIGINT'));
    process.on('SIGTERM', () => exitHandler('SIGTERM'));

    Logger.info(`[BackupService] 自动备份已启动，每 ${intervalMinutes} 分钟全量备份一次`);
  }

  /**
   * 根据 API 路径推断受影响的集合并标记 dirty
   */
  markDirtyFromRoute(path) {
    const map = {
      '/api/characters': 'characters',
      '/api/user-characters': 'usercharacters',
      '/api/games': 'games',
      '/api/dialogue': 'dialogues',
      '/api/dialogues': 'dialogues',
      '/api/settings': 'settings',
      '/api/worldbook': 'worldbookentries',
      '/api/gallery': 'galleries',
      '/api/gallery/v2': 'gallery-v2',
      '/api/user/settings': 'usersettings',
      '/api/user/saves': 'usersaves',
      '/api/user/ai-config': 'useraiconfigs',
      '/api/scenes': 'scenes',
      '/api/calendarConfigs': 'calendarconfigs',
      '/api/characterSchedules': 'characterschedules',
      '/api/auth': 'users',
      '/api/games/:gameId/chronicle': 'chronicle-v2'
    };

    for (const [prefix, collection] of Object.entries(map)) {
      if (path.startsWith(prefix)) {
        this.markDirty(collection);
        return;
      }
    }
  }

  // ========== 内部方法 ==========

  _debouncedSave() {
    if (this.saveTimeout) {
      clearTimeout(this.saveTimeout);
    }
    this.saveTimeout = setTimeout(() => {
      this._saveDirtyCollections().catch(err => {
        Logger.error('[BackupService] 保存 dirty 集合失败:', err.message);
      });
      this.saveTimeout = null;
    }, DEBOUNCE_MS);
  }

  async _saveDirtyCollections() {
    // ★TD-20261228-BACKUP-ANTIOOM：dirty 准实时备份也入同一串行队列（防与全量备份并发读旧写新覆盖新镜像），
    //   返回队列任务 Promise 供 await 调用方等到真正落盘完成。
    return this._enqueueBackup(() => this._runDirtyCollectionsNow());
  }

  async _runDirtyCollectionsNow() {
    if (this.dirtyCollections.size === 0) return;
    // 断连/关闭中（如进程退出或测试 afterAll disconnect 后 100ms 防抖才触发）：不写盘、不打错误日志、不清 dirty 名单（保留待重连后补）
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return;

    const toSave = Array.from(this.dirtyCollections);
    this.dirtyCollections.clear();

    for (let i = 0; i < toSave.length; i++) {
      if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
        for (let j = i; j < toSave.length; j++) this.dirtyCollections.add(toSave[j]);
        break;
      }
      await this._backupCollectionByName(toSave[i]);
    }
  }

  async _backupCollection(modelName) {
    const Model = mongoose.models[modelName];
    if (!Model) return 'skipped';
    const collectionName = Model.collection.collectionName;
    return this._backupCollectionByName(collectionName);
  }

  async _backupCollectionByName(collectionName, opts = {}) {
    // 可选目录注入仅供隔离测试/工具调用；生产不传 opts ⇒ 仍走原 DATA_DIR / VERSIONS_DIR / logs 目录（零行为改变）
    const dataDir = opts.dataDir || DATA_DIR;
    const versionsDir = opts.versionsDir || VERSIONS_DIR;
    const logDir = opts.logDir || path.join(__dirname, '..', 'logs');
    const filePath = path.join(dataDir, `${collectionName}.json`);
    // body 片段临时文件：末尾形如 .<pid>.<alnum>.stream.tmp ⇒ 匹配 STREAMTMP_SUFFIX_RE（崩溃残留可被 purgeStaleStreamTmp 到期清理）
    const bodyTmp = `${filePath}.body.${process.pid}.${Date.now().toString(36)}${(this._tmpSeq = (this._tmpSeq || 0) + 1).toString(36)}.stream.tmp`;
    try {
      const db = mongoose.connection.db;
      if (!db) return 'skipped';
      const collection = db.collection(collectionName);

      // 读取旧镜像计数（只读文件头 4KB 取 count——不整 parse 大镜像）
      let oldCount = 0;
      try { oldCount = await this._readMirrorCount(filePath); } catch (_) { /* 旧备份不存在或损坏 */ }

      // ★旧镜像整 parse 仅对 DRIFT_AUDIT_COLLECTIONS（5 个小模板集合）且 ≤ DRIFT_OLD_MIRROR_MAX_BYTES(8MB) 才做（原护栏逐字保留）
      let oldDocs = null;
      const isAuditColl = DRIFT_AUDIT_COLLECTIONS.includes(collectionName);
      if (DRIFT_AUDIT_COLLECTIONS.includes(collectionName)) {
        try {
          const st = await fs.stat(filePath);
          if (st.size <= DRIFT_OLD_MIRROR_MAX_BYTES) {
            const oldData = JSON.parse(await fs.readFile(filePath, 'utf8'));
            if (Array.isArray(oldData.docs)) oldDocs = oldData.docs;
          } else {
            Logger.warn(
              `[BackupService] ${collectionName}: 旧镜像 ${(st.size / 1048576).toFixed(1)}MB 超过漂移审计上限 ` +
              `${(DRIFT_OLD_MIRROR_MAX_BYTES / 1048576).toFixed(0)}MB，本次**不判**模板权威字段漂移（跳过而非静默）`
            );
          }
        } catch (err) {
          // 旧备份不存在或损坏（首次备份/护栏跳过——原有处理口径不变）
        }
      }

      // ★TD-20261228-BACKUP-ANTIOOM：把原 toArray() 全量驻内存改为游标流式写 body 片段 + 增量 sha256 + 精确计数
      //   内存占用从「整表 19 万 doc 数组（数 GB）」降到「游标单批 200 doc（数 MB）」；新数据审计数组仅小在册集合暂存。
      const streamed = await this._streamCollectionToBody(collection, bodyTmp, {
        auditCollect: isAuditColl, auditMaxBytes: DRIFT_OLD_MIRROR_MAX_BYTES
      });
      const count = streamed.count;

      // 豁免位单次消费（在串行队列内执行，只会被本任务消费）
      const purgeConfirmed = this._purgeConfirmed.has(collectionName);
      if (purgeConfirmed) this._purgeConfirmed.delete(collectionName);

      // 空库保护（判据与原 docs.length===0 等价，count 为游标实写精确条数）
      if (count === 0) {
        if (oldCount > 0 && !purgeConfirmed) {
          Logger.warn(`[BackupService] ${collectionName}: MongoDB 为空但旧备份有 ${oldCount} 条记录，保留旧备份`);
          return 'skipped';
        }
      }

      // 【P2-DATA-02】骤降闸（判据、告警字段、文案与原逐字一致）
      if (oldCount > 0 && shouldBlockDrop(oldCount, count, purgeConfirmed)) {
        const oldN = oldCount;
        const newCount = count;
        const ratio = newCount / oldN;
        if (ratio < 0.2 && newCount < oldN) {
          Logger.error(`[BackupService ALERT] ${collectionName}: 数据量骤减! ${oldN} → ${newCount} (保留 ${(ratio*100).toFixed(1)}%)`);
          Logger.error(`[BackupService ALERT] 跳过写入，防止覆盖有效备份。请人工检查数据库状态。`);
          await fs.mkdir(logDir, { recursive: true }).catch(() => {});
          const alertFile = path.join(logDir, `backup-alert-${collectionName}-${Date.now()}.json`);
          await fs.writeFile(alertFile, JSON.stringify({
            timestamp: new Date().toISOString(),
            collection: collectionName,
            oldCount,
            newCount,
            alert: 'data_drop_detected',
            message: `数据量从 ${oldCount} 骤减到 ${newCount}，已阻止备份写入。请检查数据库是否被意外清空。`
          }, null, 2));
          return 'skipped';
        }
      }

      const timestamp = new Date().toISOString();
      await this._ensureDataDir(dataDir);
      // 拼装主镜像：流式读 body 片段 + 精确 count 头 + 原子 rename（产物字节与旧 _streamAtomicJson 完全同式）
      await this._streamFromBodyAtomic(filePath, { timestamp, collectionName, count }, bodyTmp);
      Logger.debug(`[BackupService] 已备份 ${collectionName}: ${count} 条记录`);

      // v2.2 版本文件：有 bodyTmp 时流式拼装复用（不再把 data.docs 全量数组带进版本写）；内容 hash 增量产出与旧同式
      const data = { timestamp, collection: collectionName, count };
      const auditNewDocs = isAuditColl ? streamed.auditDocs : [];
      await this._writeVersionIfChanged(collectionName, streamed.contentHash, data, oldDocs, auditNewDocs, bodyTmp, versionsDir, streamed.auditOverflow);
      return true;
    } catch (err) {
      Logger.error(`[BackupService] 备份 ${collectionName} 失败:`, err.message);
      return false;
    } finally {
      try { await fs.unlink(bodyTmp); } catch (_) { /* 不存在则忽略 */ }
    }
  }

  async _streamAtomicJson(filePath, { timestamp, collectionName, docs, extra = null }) {
    const hash = crypto.createHash('sha256');
    const tempFile = `${filePath}.${process.pid}.${Date.now().toString(36)}${(this._tmpSeq = (this._tmpSeq || 0) + 1).toString(36)}.stream.tmp`;
    const stream = fsSync.createWriteStream(tempFile, { encoding: 'utf8' });
    let streamErr = null;
    stream.on('error', (e) => { streamErr = e; });
    const write = (s) => {
      if (streamErr) return Promise.reject(streamErr);
      if (stream.write(s)) return Promise.resolve();
      // 只挂 drain（一次性）——错误由上方常驻 stream.on('error') 捕获；勿再挂 error 一次性监听器（会积出 MaxListenersExceededWarning）
      return new Promise((res, rej) => {
        stream.once('drain', () => (streamErr ? rej(streamErr) : res()));
      });
    };
    try {
      const head = { timestamp: timestamp || new Date().toISOString(), collection: collectionName, count: docs.length, ...(extra || {}) };
      await write(JSON.stringify(head).slice(0, -1) + ',"docs":[');
      hash.update('[');
      for (let i = 0; i < docs.length; i++) {
        const s = JSON.stringify(docs[i]);
        if (i > 0) { await write(','); hash.update(','); }
        await write(s);
        hash.update(s);
      }
      await write(']}');
      hash.update(']');
      await new Promise((res, rej) => stream.end((e) => (e ? rej(e) : res())));
      if (streamErr) throw streamErr;
      await this._atomicRename(tempFile, filePath);
      return { contentHash: hash.digest('hex') };
    } catch (e) {
      try { stream.destroy(); } catch (_) { /* ignore */ }
      try { await fs.unlink(tempFile); } catch (_) { /* ignore */ }
      throw e;
    }
  }

  /**
   * ★TD-20261228-BACKUP-ANTIOOM：游标流式把集合写成「docs 数组内部逗号分隔元素序列」body 片段文件 + 增量 sha256。
   * 内存模型：游标 batchSize(200) 单批缓冲 + WriteStream 背压 drain ⇒ 峰值驻内存仅数 MB（不累积 doc 数组、不构造整串）。
   * hash 模型：'[' + 逐 doc JSON.stringify 以 ',' 连接 + ']' —— 与 sha256(JSON.stringify(docs)) 逐字节同式（版本连续性不破）。
   */
  async _streamCollectionToBody(collection, bodyFilePath, { auditCollect = false, auditMaxBytes = DRIFT_OLD_MIRROR_MAX_BYTES } = {}) {
    // 确保目标目录存在（bodyTmp 与正式 filePath 同目录 ⇒ 一并保障后续 _streamFromBodyAtomic 写入目录就绪）
    await fs.mkdir(path.dirname(bodyFilePath), { recursive: true });
    const rawCursor = collection.find({});
    const cursor = (rawCursor && typeof rawCursor.batchSize === 'function') ? rawCursor.batchSize(200) : rawCursor;
    const hash = crypto.createHash('sha256');
    const stream = fsSync.createWriteStream(bodyFilePath, { encoding: 'utf8' });
    let streamErr = null;
    stream.on('error', (e) => { streamErr = e; });
    const write = (s) => {
      if (streamErr) return Promise.reject(streamErr);
      if (stream.write(s)) return Promise.resolve();
      return new Promise((res, rej) => {
        stream.once('drain', () => (streamErr ? rej(streamErr) : res()));
      });
    };
    let count = 0;
    let auditOverflow = false;
    const auditDocs = auditCollect ? [] : null;
    let auditBytes = 0;
    hash.update('[');
    try {
      for await (const doc of cursor) {
        if (count > 0) { await write(','); hash.update(','); }
        const s = JSON.stringify(doc);
        await write(s);
        hash.update(s);
        count++;
        if (auditDocs && !auditOverflow) {
          auditBytes += s.length * 2; // UTF-16 保守估算字节上限
          if (auditBytes <= auditMaxBytes) auditDocs.push(doc);
          else { auditOverflow = true; auditDocs.length = 0; }
        }
      }
      hash.update(']');
      await new Promise((res, rej) => stream.end((e) => (e ? rej(e) : res())));
      if (streamErr) throw streamErr;
      return {
        count,
        contentHash: hash.digest('hex'),
        auditDocs: (auditDocs && !auditOverflow) ? auditDocs : null,
        auditOverflow
      };
    } catch (e) {
      try { stream.destroy(); } catch (_) { /* ignore */ }
      try { await fs.unlink(bodyFilePath); } catch (_) { /* ignore */ }
      throw e;
    } finally {
      if (cursor && typeof cursor.close === 'function') {
        try { await cursor.close(); } catch (_) { /* ignore */ }
      }
    }
  }

  /**
   * ★TD-20261228-BACKUP-ANTIOOM：由流式 body 片段原子拼装完整镜像/版本 JSON 文件。
   * 头部 { timestamp, collection, count, ...extra } 字段顺序与 _streamAtomicJson:644 逐字一致 ⇒ 产物与数组版字节级相同。
   */
  async _streamFromBodyAtomic(filePath, { timestamp, collectionName, count, extra = null }, bodyFilePath) {
    const tempFile = `${filePath}.${process.pid}.${Date.now().toString(36)}${(this._tmpSeq = (this._tmpSeq || 0) + 1).toString(36)}.stream.tmp`;
    const stream = fsSync.createWriteStream(tempFile, { encoding: 'utf8' });
    let streamErr = null;
    stream.on('error', (e) => { streamErr = e; });
    const write = (s) => {
      if (streamErr) return Promise.reject(streamErr);
      if (stream.write(s)) return Promise.resolve();
      return new Promise((res, rej) => {
        stream.once('drain', () => (streamErr ? rej(streamErr) : res()));
      });
    };
    try {
      const head = { timestamp: timestamp || new Date().toISOString(), collection: collectionName, count, ...(extra || {}) };
      await write(JSON.stringify(head).slice(0, -1) + ',"docs":[');
      const rs = fsSync.createReadStream(bodyFilePath, { encoding: 'utf8' });
      for await (const chunk of rs) await write(chunk);
      await write(']}');
      await new Promise((res, rej) => stream.end((e) => (e ? rej(e) : res())));
      if (streamErr) throw streamErr;
      await this._atomicRename(tempFile, filePath);
      return true;
    } catch (e) {
      try { stream.destroy(); } catch (_) { /* ignore */ }
      try { await fs.unlink(tempFile); } catch (_) { /* ignore */ }
      throw e;
    }
  }

  /**
   * ★TD-20261228-BACKUP-ANTIOOM：只读版本文件头 4KB 提取 _hash（extra 在 docs 前 ⇒ _hash 必在头部几百字节内），
   * 不再为取一个 hash 把几百 MB 版本 JSON 整 readFile + JSON.parse；头部无匹配才 fallback 旧格式整读（兼容尾部 _hash 历史小文件）。
   */
  async _readVersionHash(filePath) {
    let fh = null;
    try {
      fh = await fs.open(filePath, 'r');
      const buf = Buffer.alloc(4096);
      const { bytesRead } = await fh.read(buf, 0, 4096, 0);
      const head = buf.slice(0, bytesRead).toString('utf8');
      const m = head.match(/"_hash"\s*:\s*"([a-f0-9]{64})"/);
      if (m) return m[1];
    } catch (_) {
      return null;
    } finally {
      if (fh) { try { await fh.close(); } catch (_) { /* ignore */ } }
    }
    try {
      const latest = JSON.parse(await fs.readFile(filePath, 'utf8'));
      return (latest && latest._hash) || null;
    } catch (_) {
      return null;
    }
  }

  /**
   * 旧镜像计数（只读文件头——大集合不整 parse 进内存·OOM 治本配套）
   * 镜像头形如 {"timestamp":..,"collection":..,"count":N,"docs":[ —— count 在前几百字节内
   */
  async _readMirrorCount(filePath) {
    let fh = null;
    try {
      fh = await fs.open(filePath, 'r');
      const buf = Buffer.alloc(4096);
      const { bytesRead } = await fh.read(buf, 0, 4096, 0);
      const head = buf.slice(0, bytesRead).toString('utf8');
      const m = head.match(/"count"\s*:\s*(\d+)/);
      return m ? Number(m[1]) : 0;
    } catch (_) {
      return 0;
    } finally {
      if (fh) { try { await fh.close(); } catch (_) { /* ignore */ } }
    }
  }

  /**
   * v2.2：与最近版本 hash 比对，有变化才写版本文件；
   * 随后做模板权威字段变更审计（仅 registry 覆盖的集合）。
   * @param {string} collectionName
   * @param {string} contentHash - docs 内容的 sha256（不含 timestamp）
   * @param {object} data - 完整备份载荷（timestamp/collection/count/docs）
   */
  async _writeVersionIfChanged(collectionName, contentHash, data, oldDocs, newDocs, bodyFilePath = null, versionBaseDir = VERSIONS_DIR, auditOverflow = false) {
    try {
      const versionDir = path.join(versionBaseDir, collectionName);
      await fs.mkdir(versionDir, { recursive: true });

      const files = (await fs.readdir(versionDir)).filter(f => f.endsWith('.json')).sort();
      if (files.length > 0) {
        // ★TD-20261228-BACKUP-ANTIOOM：只读头 4KB 取 _hash（大版本文件不再整 parse）；无变化不产版本语义不变
        const latestHash = await this._readVersionHash(path.join(versionDir, files[files.length - 1]));
        if (latestHash === contentHash) return; // 无变化不产版本
      }

      const ts = new Date().toISOString().replace(/[:.]/g, '');
      if (bodyFilePath) {
        // ★复用主镜像流式 body 片段拼装版本文件（零重查 DB、零全量数组驻内存，extra._hash 落头部同式）
        await this._streamFromBodyAtomic(path.join(versionDir, `${ts}.json`), { timestamp: data.timestamp, collectionName, count: data.count, extra: { _hash: contentHash } }, bodyFilePath);
      } else {
        await this._streamAtomicJson(path.join(versionDir, `${ts}.json`), { timestamp: data.timestamp, collectionName, docs: data.docs || [], extra: { _hash: contentHash } });
      }
      Logger.debug(`[BackupService] 版本已记录 ${collectionName}/${ts}`);

      // 分层轮转（★审计 R-01 治本·雷定音「近 3 份+每日 1 份存 3 天·总体积 ≤2GB」·纯函数可单测）
      const all = (await fs.readdir(versionDir)).filter(f => f.endsWith('.json')).sort();
      if (all.length > 0) {
        const sizes = new Map();
        for (const f of all) {
          const st = await fs.stat(path.join(versionDir, f)).catch(() => null);
          if (st) sizes.set(f, st.size);
        }
        const { del } = planVersionRotation(all, { sizeOf: f => sizes.get(f) || 0 });
        for (const f of del) await fs.unlink(path.join(versionDir, f)).catch(() => {});
      }

      // ★TD-20261228-BACKUP-ANTIOOM：在册集合新数据超审计内存护栏 ⇒ 响亮 warn 后跳过（不传入空数组触发静默 return）；
      //   未超限时非在册集合 newDocs 为 [] 走原 !entity「未覆盖响亮 WARN」分支，行为与原传大数组完全一致。
      if (auditOverflow) {
        Logger.warn(`[BackupService] 漂移审计跳过 ${collectionName}：本次新数据超过 ${(DRIFT_OLD_MIRROR_MAX_BYTES / 1048576).toFixed(0)}MB 审计内存护栏，备份已写入但未判字段漂移（非静默）`);
      } else {
        await this._auditTemplateFieldDrift(collectionName, oldDocs, Array.isArray(newDocs) ? newDocs : []);
      }
    } catch (err) {
      Logger.error(`[BackupService] 版本写入失败 ${collectionName}:`, err.message);
    }
  }

  /**
   * v2.2：模板权威字段变更审计——与旧镜像逐 doc 比对，
   * registry 中 authority=template 的顶层字段变更 doc 比例 >50% 时 warn + 审计文件。
   *
   * ★★TD-20260930-SILENT2 件一（**早退不再静默**）：本函数改前有**两处静默早退**
   *   ① `const COLLECTION_TO_ENTITY = { characters, scenes, objects }` + `if (!entity || …) return;`
   *      ⇒ 表分叉时（`games`/`worldbookentries`）**无 warn、无审计文件**，没人知道没审；
   *   ② `if (!Array.isArray(oldDocs) || oldDocs.length === 0 || newDocs.length === 0) return;`
   *      ⇒ "在册但拿不到旧镜像"同样无声。
   *   ⇒ 现在：① 表来自**唯一权威**（`schemas/index.js`），且**缺表项即响亮 warn**；
   *           ② 同一 `if` 里**只把"真的无事可审"（空集合）留作静默**，"在册却无旧镜像"改为响亮 warn。
   */
  async _auditTemplateFieldDrift(collectionName, oldDocs, newDocs) {
    const entity = COLLECTION_TO_ENTITY[collectionName];
    if (!entity) {
      // ★★缺表项 ⇒ **响亮**（不是静默跳过）。这条 warn 就是"配了闸、没配表"下次的报警器。
      Logger.warn(
        `[BackupService] 漂移审计**未覆盖** ${collectionName}：` +
        `collection→entity 唯一权威表（schemas/index.js 的 COLLECTION_TO_ENTITY）无此集合的映射 ⇒ ` +
        `该集合若有 registry authority 声明，其模板权威字段漂移**无人知**（请把映射补进唯一权威表，勿在本服务另抄一份）`
      );
      return;
    }
    const newLen = Array.isArray(newDocs) ? newDocs.length : 0;
    if (!Array.isArray(oldDocs) || oldDocs.length === 0 || newLen === 0) {
      // ★"在册却**拿不到**旧镜像" ⇒ **响亮**（改前它与"空集合/无事可审"共用一个静默 return ⇒ 看不见）；
      //   ★而"旧镜像确实为 0 条"（首次备份/前态为空）**不是**"该审没审"，仍保持静默（防假响亮）。
      if (oldDocs === null && newLen > 0) {
        Logger.warn(
          `[BackupService] 漂移审计**缺旧镜像**，本次不判 ${collectionName}（entity=${entity}）：` +
          `oldDocs=null（旧镜像不存在或损坏·或超体积上限已响亮跳过）·newDocs=${newLen} 条` +
          ` ⇒ 若持续出现，表示该集合的漂移审计长期空缺`
        );
      }
      return;
    }
    try {
      const schemaRegistry = require('../schemas');
      const fields = schemaRegistry.getFieldsMap(entity) || {};
      const tops = new Set();
      for (const [fp, meta] of Object.entries(fields)) {
        if (meta.authority === 'template' && !meta.planned) {
          tops.add(fp.split('.')[0].replace(/\[\]$/, ''));
        }
      }
      if (tops.size === 0) {
        // ★在册、有旧镜像，却是"恒空前审计" ⇒ 响亮（这条钉住 `TD-20260929-WBENTRY` 登记的「静默坑」）
        Logger.warn(
          `[BackupService] ${collectionName}（entity=${entity}）的 registry 无 authority=template 顶层字段 ⇒ ` +
          `漂移审计**恒空**（配置如此，非本次变更；登记以免被当成"审过了")`
        );
        return;
      }

      const oldMap = new Map(oldDocs.map(d => [String(d._id), d]));
      let changed = 0;
      const changedKeys = [];
      for (const nd of newDocs) {
        const od = oldMap.get(String(nd._id));
        if (!od) continue;
        for (const t of tops) {
          if (JSON.stringify(od[t] ?? null) !== JSON.stringify(nd[t] ?? null)) {
            changed++;
            changedKeys.push(nd.name || nd.sceneName || nd._id);
            break;
          }
        }
      }
      const ratio = changed / newDocs.length;
      if (ratio > 0.5) {
        Logger.warn(`[BackupService ALERT] ${collectionName}: 模板权威字段变更比例 ${(ratio * 100).toFixed(1)}% (${changed}/${newDocs.length})，如非预期请用 restore-version 回滚`);
        const logDir = path.join(__dirname, '..', 'logs');
        await fs.mkdir(logDir, { recursive: true }).catch(() => {});
        await fs.writeFile(
          path.join(logDir, `backup-drift-${collectionName}-${Date.now()}.json`),
          JSON.stringify({
            timestamp: new Date().toISOString(),
            collection: collectionName,
            changed,
            total: newDocs.length,
            ratio,
            changedKeys: changedKeys.slice(0, 50)
          }, null, 2)
        );
      }
    } catch (err) {
      Logger.error(`[BackupService] 变更审计失败 ${collectionName}:`, err.message);
    }
  }

  /**
   * v2.2：时间点回滚——用指定时间（或之前最近）的版本覆盖目标集合。
   * timestamp 支持 ISO 前缀（如 2026-07-23 或 2026-07-23T15），取不晚于该时间的最新版本。
   *
   * ★TD-20260930-SILENT2 件二（VERDIR）：恢复语义**逐字未变**（目录名与集合名仍是同一个字符串；
   *   仍不拒绝"非真库集合名"），但**成功/失败/恢复到的目标现已可核**：
   *   `versionDir`（来源目录）· `collectionName`（写入集合）· `liveCollection`（是否真库在册）·
   *   `suspectedSameName`（疑似同名物），并配一条名实核对 warn（`checkRestoreTargetName`）。
   * @param {string} collectionName
   * @param {string} timestamp
   * @returns {Promise<{ restored: number, versionFile: string, collectionName: string, versionDir: string, liveCollection: boolean|null, suspectedSameName: string[] }>}
   */
  async restoreCollectionAt(collectionName, timestamp) {
    const versionDir = path.join(VERSIONS_DIR, collectionName);
    let files;
    try {
      files = (await fs.readdir(versionDir)).filter(f => f.endsWith('.json')).sort();
    } catch (err) {
      throw new Error(`集合 ${collectionName} 无版本文件`);
    }
    if (files.length === 0) throw new Error(`集合 ${collectionName} 无版本文件`);

    // ★★TD-20260930-SILENT2 件二（VERDIR · **只做可观测**）：先把"名实"摊开报出来。
    //   病（`INV-20260929-VERDIR`）：本函数用**同一个字符串**同时当版本目录名（上一行）与集合名
    //   （下方 `mongoose.connection.db.collection(collectionName)`）⇒ 照 `versions/` 里的**旧名**
    //   （`user_saves`/`user_characters`/`user_ai_configs`/`user_settings`/`gallery`）恢复时，
    //   "目录存在"使流程**成功**，而写入落在真库不用的旧名集合上，真集合纹丝不动
    //   ⇒ ★**报"已回滚"却什么都没恢复**（静默假成功）。
    //   ★这里**不改恢复语义**：不拒绝、不换目标、`deleteMany`/`insertMany`/抛错/返回值主字段逐字未变，
    //     只把「来源目录 / 写入目标 / 是否真库在册集合 / 疑似同名物」四件事**响亮**打出来。
    const nameCheck = checkRestoreTargetName(collectionName, await this._liveCollectionNames());
    if (nameCheck.known === false) {
      const cand = nameCheck.suspected.length > 0
        ? `疑似同名物：${nameCheck.suspected.join(' / ')}`
        : '且未找到疑似同名物';
      Logger.warn(
        `[BackupService] ★名实核对**不通过**：传入名「${collectionName}」不是当前真库的集合名（${cand}）。` +
        `本次回滚**来源目录** = ${versionDir}，**写入目标** = db.collection('${collectionName}') ` +
        `⇒ 若该名是"规范化改造前的旧目录名"，本次"成功"只写入一个真库不用的集合，**真集合不会被改变**。` +
        `请改用真集合名重跑（本服务只报清楚·不改恢复语义）。`
      );
    }

    // 文件名格式 2026-07-24T003015123Z.json（ISO 去冒号小数点，22 字符）
    // 用 'Z' 填充而非 '9'——ISO 的 'T' 分隔符（0x54）大于 '9'（0x39），否则日期前缀匹配失效
    const target = timestamp.replace(/[:.]/g, '').padEnd(22, 'Z');
    let chosen = null;
    for (const f of files) {
      const fts = f.replace('.json', '');
      if (fts <= target) chosen = f;
    }
    if (!chosen) throw new Error(`无早于 ${timestamp} 的版本（最早：${files[0]}）`);

    const payload = JSON.parse(await fs.readFile(path.join(versionDir, chosen), 'utf8'));
    const docs = payload.docs || [];
    const collection = mongoose.connection.db.collection(collectionName);
    await collection.deleteMany({});
    if (docs.length > 0) await collection.insertMany(docs, { ordered: false });
    const indexesRebuilt = await this._rebuildIndexesAfterRestore(collectionName);
    // ★TD-20260930-SILENT2 件二：成功行必须让「恢复到的目标」**可核**（前缀逐字保留，便于既有 grep）
    Logger.warn(
      `[BackupService] 已回滚 ${collectionName} 到版本 ${chosen}（${docs.length} 条记录）` +
      `｜来源目录=${versionDir}｜写入集合=${collectionName}` +
      `｜真库在册=${nameCheck.known === null ? '未知（模型未加载）' : (nameCheck.known ? '是' : '★否')}`
    );

    // 让镜像尽快同步到回滚后状态
    this.markDirty(collectionName);
    return {
      restored: docs.length,
      versionFile: chosen,
      // ★以下为 TD-20260930-SILENT2 件二新增的**可观测字段**（additive·不破既有消费者）
      collectionName,
      versionDir,
      liveCollection: nameCheck.known,
      suspectedSameName: nameCheck.suspected,
      indexesRebuilt,
    };
  }

  /**
   * ★当前真库集合名 —— VERDIR 名实核对的输入（**只读**）
   *
   * ★为什么要走真库而不是只看 `mongoose.models`（改这一版的原因·沿链走到消费端）：
   *   `scripts/restore-version.js`（恢复的唯一 CLI 入口）**只 require `../services/backupService`，
   *   不 require `../models`** ⇒ 在真实恢复流程里 `mongoose.models` **恒为空** ⇒ 若只读模型注册面，
   *   这条警告在**唯一真正会跑的场景**里**永远不会响**（= 又一个"配了闸、没接上"）。
   *   ★而 CLI 里**连接是现成的**（`restore-version.js:45 await mongoose.connect(...)`）
   *   ⇒ `db.listCollections()` 是**一次只读往返**，拿到的是**真库真名**，且**不加载模型**
   *   （不 require `../models` ⇒ 不触发 `models/index.js` 的 `watchIndexBuilds`/autoIndex 那种"读取变写"）。
   *
   * 取数顺序：① `db.listCollections()`（真库真名）→ ② `mongoose.models` 注册面（离线/桩场景）
   *   → ③ 两者都空 ⇒ 返回 `[]`（调用方按"**无法核对**"处理，不得据此报错）。
   */
  async _liveCollectionNames() {
    try {
      const db = mongoose.connection && mongoose.connection.db;
      if (db && typeof db.listCollections === 'function') {
        const cols = await db.listCollections().toArray();
        const names = (cols || []).map((c) => c && c.name).filter(Boolean);
        if (names.length > 0) return names;
      }
    } catch (_) { /* 未连接 / 桩不接受 ⇒ 落到模型注册面 */ }
    try {
      return Object.values(mongoose.models || {})
        .map((m) => m && m.collection && m.collection.collectionName)
        .filter(Boolean);
    } catch (_) {
      return [];
    }
  }

  /**
   * v2.2：列出某集合的全部版本文件（时间升序）
   */
  async listVersions(collectionName) {
    try {
      const versionDir = path.join(VERSIONS_DIR, collectionName);
      return (await fs.readdir(versionDir)).filter(f => f.endsWith('.json')).sort();
    } catch (err) {
      return [];
    }
  }

  async _restoreCollection(Model, collectionName) {
    const filePath = path.join(DATA_DIR, `${collectionName}.json`);
    try {
      await fs.access(filePath);
    } catch (err) {
      Logger.debug('[BackupService] 备份文件不存在，跳过恢复:', filePath, err.message);
      return 0; // 文件不存在
    }

    try {
      const content = await fs.readFile(filePath, 'utf8');
      const data = JSON.parse(content);

      if (!data.docs || !Array.isArray(data.docs) || data.docs.length === 0) {
        return 0;
      }

      // 清除 _id 中的 ObjectId 类型问题（如果 JSON 中 _id 是字符串）
      const docs = data.docs.map(doc => {
        const cleaned = { ...doc };
        // Mongoose 会自动处理 _id 转换
        return cleaned;
      });

      await Model.insertMany(docs, { ordered: false });
      await this._rebuildIndexesAfterRestore(collectionName);
      return docs.length;
    } catch (err) {
      Logger.error(`[BackupService] 从 JSON 恢复 ${collectionName} 失败:`, err.message);
      return 0;
    }
  }

  /** 恢复数据后按当前 Mongoose 声明重建索引；无 createIndexes 的轻量测试桩安全跳过。 */
  async _rebuildIndexesAfterRestore(collectionName) {
    const Model = Object.values(mongoose.models || {})
      .find(model => model?.collection?.collectionName === collectionName);
    if (!Model || !Model.schema || typeof Model.collection?.createIndexes !== 'function') return false;
    const specs = Model.schema.indexes().map(([key, options]) => ({ key, ...(options || {}) }));
    if (specs.length > 0) await Model.collection.createIndexes(specs);
    Logger.info(`[BackupService] 恢复后索引已按当前模型声明重建 ${collectionName}: ${specs.length} 条`);
    return true;
  }

  async _ensureDataDir(dir = DATA_DIR) {
    try {
      await fs.mkdir(dir, { recursive: true });
    } catch (error) {
      Logger.error('[BackupService] 创建数据目录失败:', error.message);
    }
  }

  /**
   * 原子写（★2026-09-14 镜像陈旧案加固）
   *
   * 案由：`chronicle-v2.json` 每 5 分钟 `EPERM: operation not permitted, rename '*.json.tmp' -> '*.json'`。
   * 定因（真机证据）：Windows 下 `fs.rename`/`MoveFileEx(REPLACE_EXISTING)` 覆盖**已存在**目标时要求目标可删除；
   *   外部进程持有该镜像句柄即恒 EPERM。持有者经 Restart Manager 枚举为遗留 `grep.exe`
   *   （`grep -o "\"entryId\"" backend/data/chronicle-v2.json`·空转 51 分钟）；
   *   逐字节副本 rename 覆盖真镜像复现 EPERM，而同目录同体积的**别的**文件 rename 正常
   *   ⇒ 不是权限/只读/杀软/卷/大小问题，是**外部读句柄**这一环境态。
   *
   * 故此处只做三件事（不靠改权限/改写法硬迁就环境）：
   *   ① 唯一 tmp 名（`.pid.time.seq.tmp`）——并发/重入不再互相踩同一个 `.tmp`；
   *   ② 先 fsync 再换名 + 换名退避重试（吃掉短时占用）；失败**保留 tmp**（完整快照不许被 unlink 丢掉）；
   *   ③ 失败**响亮**：ALERT 日志 + `logs/backup-mirror-stale-<coll>.json` + `getMirrorHealth()` 状态位。
   */
  async _atomicWrite(filePath, data) {
    const tempFile = `${filePath}.${process.pid}.${Date.now().toString(36)}${(this._tmpSeq = (this._tmpSeq || 0) + 1).toString(36)}.tmp`;
    let fh = null;
    try {
      fh = await fs.open(tempFile, 'w');
      await fh.writeFile(data, 'utf8');
      await fh.sync();          // 先落盘再换名（防"换名成功但内容未落盘"）
      await fh.close();
      fh = null;
    } catch (error) {
      if (fh) { try { await fh.close(); } catch (_) { /* ignore */ } }
      try { await fs.unlink(tempFile); } catch (_) { /* ignore */ }
      throw error;
    }

    return await this._atomicRename(tempFile, filePath);
  }

  /**
   * 原子换名 + 失败健康度记账（_atomicWrite 与 _streamAtomicJson 共用·2026-09-17 抽出·逻辑未动一字）
   */
  async _atomicRename(tempFile, filePath) {
    const backoff = [0, 200, 600, 1500];
    let lastErr = null;
    for (let i = 0; i < backoff.length; i++) {
      if (backoff[i]) await new Promise(r => setTimeout(r, backoff[i]));
      try {
        await fs.rename(tempFile, filePath);
        // 成功即清账（无论调用方是谁——健康度必须自洽）
        if (path.dirname(filePath) === DATA_DIR) this._clearMirrorFailure(path.basename(filePath, '.json'));
        return true;
      } catch (error) {
        lastErr = error;
        // 仅"占用类"错误值得退避重试；其它（ENOSPC/EXDEV…）立即放弃
        if (error.code !== 'EPERM' && error.code !== 'EACCES' && error.code !== 'EBUSY') break;
      }
    }

    // ★镜像（DATA_DIR 根下）失败 ⇒ 记状态 + 告警；版本文件失败只抛（不污染镜像健康度）
    const isMirror = path.dirname(filePath) === DATA_DIR;
    if (isMirror) this._recordMirrorFailure(path.basename(filePath, '.json'), filePath, lastErr, tempFile);

    const occupied = lastErr && (lastErr.code === 'EPERM' || lastErr.code === 'EACCES' || lastErr.code === 'EBUSY');
    const err = new Error(`镜像换名失败(${path.basename(filePath)})：${lastErr && lastErr.message}`
      + (occupied ? '（Windows：目标被其它进程持有句柄 ⇒ 换名要求目标可删除；请查持有者，勿改权限硬来）' : '')
      + `｜完整快照已保留：${tempFile}`);
    err.code = lastErr && lastErr.code;
    err.tempFile = tempFile;
    throw err;
  }

  /**
   * ★TD-20261114-STREAMTMP：备份流半成品（`*.stream.tmp`）保留期清理（雷 2026-11-14「保留最近三天的就行」）
   *
   * 范围：`DATA_DIR` 根 + `VERSIONS_DIR/<collection>/` 两层（与 `_streamAtomicJson` 的两个落点一致）。
   * 判定：全部交给纯函数 `planStaleTmpPurge`（到期/截断/隔离三分）。
   * 口径：`apply=false` 即 dry-run（只报不删）；`days` 缺省 `STREAMTMP_KEEP_DAYS`（3）。
   * ★探针 `备份-临时保留` **恒打含 0**（扫描/到期/删除/隔离/失败/释放量）。
   * @returns {Promise<{scanned:number,expired:number,deleted:number,freedBytes:number,quarantined:string[],failed:number,apply:boolean,days:number}>}
   */
  async purgeStaleStreamTmp(options = {}) {
    const days = options.days ?? STREAMTMP_KEEP_DAYS;
    const apply = options.apply !== false;
    const dataDir = options.dataDir || DATA_DIR;
    const versionsDir = options.versionsDir || VERSIONS_DIR;
    const nowMs = options.nowMs ?? Date.now();
    const cutoff = nowMs - days * 86400000;

    const entries = [];
    const scan = async (dir) => {
      let names;
      try { names = await fs.readdir(dir); } catch (_) { return; }
      for (const name of names) {
        if (!STREAMTMP_SUFFIX_RE.test(name)) continue;
        const p = path.join(dir, name);
        let st;
        try { st = await fs.stat(p); } catch (_) { continue; }
        entries.push({ name, path: p, mtimeMs: st.mtimeMs, size: st.size });
      }
    };
    await scan(dataDir);
    let collDirs = [];
    try { collDirs = await fs.readdir(versionsDir); } catch (_) { collDirs = []; }
    for (const d of collDirs) {
      try {
        const st = await fs.stat(path.join(versionsDir, d));
        if (st.isDirectory()) await scan(path.join(versionsDir, d));
      } catch (_) { /* 非目录/不可读 ⇒ 跳过 */ }
    }

    // 只对**到期**候选读尾部（省 IO·海量未到期文件零开销）
    for (const e of entries) {
      if (!(e.mtimeMs < cutoff)) continue;
      e.complete = await this._isCompleteJsonTail(e.path, e.size);
      e.hasCounterpart = fsSync.existsSync(e.path.replace(STREAMTMP_SUFFIX_RE, ''));
    }

    const plan = planStaleTmpPurge(entries, { days, nowMs });
    let deleted = 0;
    let failed = 0;
    let freedBytes = 0;
    if (apply) {
      for (const e of plan.del) {
        try { await fs.unlink(e.path); deleted++; freedBytes += e.size; } catch (_) { failed++; }
      }
    }

    try {
      const { probe } = require('../utils/probeLogger');
      probe('备份-临时保留', `扫描=${entries.length} 到期=${plan.del.length} 删除=${deleted} 隔离=${plan.quarantine.length} 失败=${failed} 释放GB=${(freedBytes / 1073741824).toFixed(2)} days=${days} apply=${apply}`);
    } catch (_) { /* 埋点静默 */ }

    return {
      scanned: entries.length,
      expired: plan.del.length,
      deleted,
      freedBytes,
      quarantined: plan.quarantine.map(e => e.path),
      failed,
      apply,
      days,
    };
  }

  /** 尾部 8 字节判「是否完整 JSON」（完整备份流必以 `]}` 收尾；崩溃半途的截断写没有） */
  async _isCompleteJsonTail(filePath, size) {
    let fh = null;
    try {
      fh = await fs.open(filePath, 'r');
      const len = Math.min(8, size);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, Math.max(0, size - len));
      return buf.toString('utf8').replace(/\s+$/, '').endsWith(']}');
    } catch (_) {
      return false;
    } finally {
      if (fh) { try { await fh.close(); } catch (_) { /* ignore */ } }
    }
  }

  async _createDailyBackup() {
    try {
      const now = new Date();
      const dateStr = now.toISOString().split('T')[0].replace(/-/g, '');
      const backupDir = path.join(DATA_DIR, 'backup', dateStr);
      await fs.mkdir(backupDir, { recursive: true });

      const files = await fs.readdir(DATA_DIR);
      const jsonFiles = files.filter(f => f.endsWith('.json') && !f.includes('backup'));

      for (const file of jsonFiles) {
        const src = path.join(DATA_DIR, file);
        const dst = path.join(backupDir, file);
        await fs.copyFile(src, dst);   // ★2026-09-17 OOM 治本：文件级拷贝（不再 readFile+writeFile 整文件进内存）
      }

      Logger.info(`[BackupService] 每日备份已创建: ${backupDir} (${jsonFiles.length} 个文件)`);

      // 清理7天前的备份
      const backupRoot = path.join(DATA_DIR, 'backup');
      try {
        const dirs = await fs.readdir(backupRoot);
        const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        for (const dir of dirs) {
          if (/^\d{8}$/.test(dir)) {
            const year = parseInt(dir.slice(0, 4));
            const month = parseInt(dir.slice(4, 6)) - 1;
            const day = parseInt(dir.slice(6, 8));
            const dirDate = new Date(year, month, day);
            if (dirDate < cutoff) {
              const dirPath = path.join(backupRoot, dir);
              const filesInDir = await fs.readdir(dirPath);
              for (const f of filesInDir) {
                await fs.unlink(path.join(dirPath, f));
              }
              await fs.rmdir(dirPath);
              Logger.info(`[BackupService] 已清理过期备份: ${dir}`);
            }
          }
        }
      } catch (e) {
        Logger.error('[BackupService] 清理过期备份时出错:', e.message);
      }

      // ★TD-20261114-STREAMTMP：每日同样扫一次备份流半成品（保留期 3 天·雷 2026-11-14 定音）
      try {
        const r = await this.purgeStaleStreamTmp();
        if (r.deleted > 0) {
          Logger.info(`[BackupService] 已清理过期备份流半成品 ${r.deleted} 个·释放 ${(r.freedBytes / 1073741824).toFixed(2)}GB`);
        }
      } catch (e) {
        Logger.error('[BackupService] 备份流半成品清理失败:', e.message);
      }
    } catch (error) {
      Logger.error('[BackupService] 每日备份失败:', error.message);
    }
  }
}

module.exports = new BackupService();
module.exports.shouldBlockDrop = shouldBlockDrop;
module.exports.planVersionRotation = planVersionRotation; // ★审计 R-01 纯函数导出（单测靶面）
module.exports.planStaleTmpPurge = planStaleTmpPurge;   // ★TD-20261114-STREAMTMP 纯函数导出（单测靶面）
module.exports.STREAMTMP_KEEP_DAYS = STREAMTMP_KEEP_DAYS;
// ★TD-20260930-SILENT2：唯一权威表的**只读引用面** + 实测锚的靶面
module.exports.COLLECTION_TO_ENTITY = COLLECTION_TO_ENTITY;
module.exports.DRIFT_AUDIT_COLLECTIONS = DRIFT_AUDIT_COLLECTIONS;
module.exports.checkRestoreTargetName = checkRestoreTargetName; // ★VERDIR 名实核对纯函数（锚直接驱动真身）
module.exports.VERSIONS_DIR = VERSIONS_DIR; // ★VERDIR：CLI 报"来源目录"用（不新造第二份路径拼接）
