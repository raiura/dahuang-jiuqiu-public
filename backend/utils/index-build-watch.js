/**
 * index-build-watch — 「索引构建必须响亮」（TD-20260916-DCINDEX · N23 的次生根因）
 *
 * ── 为什么要有它（P0 只读实测）──────────────────────────────────────────────
 *   `dialogueSchema.index({ saveId: 1, clientMessageId: 1 }, { unique, partial })`（models/dialogue.js 原 :57·今 :73-76）声明的 `{saveId, clientMessageId}` unique 索引**从未建成**
 *   （生产 `dialogues` 至今只有 `_id_` / `userId_1_saveId_1_createdAt_-1` / `participants_1`），
 *   而**全仓 `grep "on('index'"` 零命中** ⇒ mongoose 把建索引失败发到**模型的 `'index'` 事件**上，
 *   **无人接** ⇒ 失败既不报警也不落痕。**这是"静默"的根**（比那一颗索引本身更危险：
 *   同类失败还有多少没人知道）。
 *
 * ── 本模块做什么（单点·全模型·不逐模型各写一遍）────────────────────────────
 *   ① `watchIndexBuilds()`：遍历 `mongoose.models`，逐模型接 `Model.on('index', err => …)`：
 *        失败 ⇒ `Logger.error` + `probe('index-build-fail', …)` + **告警文件**
 *               `logs/index-build-fail-<model 名小写>-<ts>.json`
 *        成功 ⇒ `Logger.info('[索引构建完成] <Model> · collection=<集合>')` 一条
 *   ② `verifyCriticalIndexes()`：**只读**比对"关键索引白名单"是否真的在库里 ⇒ 缺失则
 *      `Logger.error` 一条汇总（`listIndexes` 只读·**不在请求路径上**·永不抛）。
 *
 * ── 边界（诚实）────────────────────────────────────────────────────────────
 *   · **不改 `autoIndex`**（关掉会让所有索引都不建，问题更大）；`autoIndex` 默认 true。
 *   · 本模块**只在模型加载单点被调用**（`models/index.js` + `server.js` 启动序列）；
 *     凡是**在这两个点之后**才首次 `require` 的模型，不在监听内（`watchIndexBuilds()` 可**重入**，
 *     再调一次即补齐——实测启动期所有模型都在路由注册时已 require）。
 *   · 接线是**幂等**的（WeakSet）⇒ 重复调用安全。
 *   · mongoose 侧机理备忘（8.22.1 源码核对）：`Model.init()` 在**模型编译时**（= `require` 模型文件时）
 *     被同步调用，建索引是**异步**过程 ⇒ 同一 tick 内接线**来得及**收到事件；
 *     且连接侧已 `init().catch(noop)`（原 connection.js:1480 · 该行已不存在·2026-09-21 P2 批核：全仓 `init().catch` 生产侧零命中·按最近语义锚定 `Model.init()` 编译期调用机理（本注 :25-26 自述））⇒ `$caught=true`
 *     ⇒ 失败**不会**再往 `'error'` 事件冒泡（不会崩进程），只会走 `'index'`。
 */

const fs = require('fs');
const path = require('path');
const Logger = require('./logger');

/** 告警文件默认目录（与 `backup-alert-*` 同处：`backend/logs/`） */
const LOG_DIR_DEFAULT = path.join(__dirname, '..', 'logs');
/** 告警文件前缀（`logs/index-build-fail-<model>-<ts>.json`） */
const ALERT_PREFIX = 'index-build-fail-';

/**
 * 关键索引白名单（`verifyCriticalIndexes` 用·**只读**比对）
 * ★只放"缺了会静默失效"的：幂等键 + 已用 explain 证过的排序索引。
 */
const CRITICAL_INDEXES = [
  {
    model: 'Dialogue',
    collection: 'dialogues',
    index: 'saveId_1_clientMessageId_1',
    why: 'N23 对话珠幂等键（unique + partial，只索引 string 键）'
  },
  {
    model: 'ChronicleV2',
    collection: 'chronicle-v2',
    index: 'saveId_1_clientRequestId_1',
    why: '移动珠幂等键（批三 a746239c · unique + partial）'
  },
  {
    model: 'ChronicleV2',
    collection: 'chronicle-v2',
    index: 'pendingDest_resolve_spacetime_desc',
    why: '自解析排序走索引序（批三 N29 · partial eventType:dialogue）'
  },
  {
    model: 'TerminalBlueprint',
    collection: 'terminal_blueprints',
    index: 'blueprintId_1',
    why: '终态游境图纸唯一 ID（TD-20261224-TERMINAL-REALM-PROD）'
  },
  {
    model: 'TerminalBlueprint',
    collection: 'terminal_blueprints',
    index: 'userId_1_saveId_1_requestId_1',
    why: '终态游境请求幂等唯一键'
  },
  {
    model: 'TerminalBlueprint',
    collection: 'terminal_blueprints',
    index: 'terminal_realm_explore_target_unique',
    why: 'P2.6 AI explore 同目标在办唯一（不同 requestId 亦守）'
  },
  {
    model: 'TerminalRealm',
    collection: 'terminal_realms',
    index: 'saveId_1_parentSceneId_1_passageKey_1',
    why: '正式游境稳定键唯一'
  },
  {
    model: 'TerminalRealm',
    collection: 'terminal_realms',
    index: 'terminal_realm_one_active_view',
    why: '每用户每档最多一个 active view（partial view.active=true）'
  },
  {
    model: 'TerminalRealmQuota',
    collection: 'terminal_realm_quotas',
    index: 'saveId_1',
    why: '每档一份数量预占账'
  },
  {
    model: 'TerminalRealmDiscovery',
    collection: 'terminal_realm_discoveries',
    index: 'discoveryKey_1',
    why: '游境发现稳定 hash 唯一（P2.6）'
  },
  {
    model: 'TerminalRealmDiscovery',
    collection: 'terminal_realm_discoveries',
    index: 'terminal_realm_discovery_unique',
    why: '用户/档/父场景/passageKey/origin 复合唯一（P2.6）'
  }
];

/** 已接线的模型（WeakSet ⇒ 同进程只接一次；`watchIndexBuilds()` 可安全重入） */
const WATCHED = new WeakSet();

/**
 * ★N53（批六捎带）· 告警**频控**：同一模型**同一错误**在 `ALERT_THROTTLE_MS` 内只落**一份**告警文件。
 *
 * 为什么需要：进程反复重连/反复 `init()`（或一轮跑批里每个测试文件重新 require 模型）会让
 * 同一处建索引失败被报告几十次 ⇒ `backend/logs/` 被同一份告警刷屏（批四实测：一轮 73 份）。
 * ★**不许合并不同错误**：签名 = `<Model>|<err.name>|<err.code>|<归一化 message>`，
 *   不同 code / 不同 message（如 `11000` 与 `86`）**各算一份**。
 * ★只频控**文件**：`Logger.error` 每次都打（可见性优先），被抑制时补一条 `Logger.warn` 说明。
 */
const ALERT_THROTTLE_MS = 10 * 60 * 1000;   // N = 10 分钟（写进回执）
/** 签名 → 上次落盘时间戳 */
const ALERT_LAST_WRITTEN = new Map();

/** 错误签名（同模型 + 同类同因错误才合并；**不同错误不合并**） */
function alertSignature(modelName, err) {
  const name = (err && err.name) || '';
  const code = (err && err.code != null) ? String(err.code) : '';
  // 归一化 message：去掉每个实例都不同的 UUID / 时间戳 / 数字，避免"同错不同签"
  const msg = String((err && err.message) || '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\b\d{10,}\b/g, '<ts>')
    .slice(0, 300);
  return `${modelName}|${name}|${code}|${msg}`;
}

/**
 * 频控闸门：**同签名 N 分钟内只放行一次文件写入**
 * @returns {{write:boolean, suppressedSince?:number}}
 */
function shouldWriteAlert(modelName, err, now = Date.now()) {
  const sig = alertSignature(modelName, err);
  const last = ALERT_LAST_WRITTEN.get(sig);
  if (last != null && (now - last) < ALERT_THROTTLE_MS) {
    return { write: false, suppressedSince: last };
  }
  ALERT_LAST_WRITTEN.set(sig, now);
  return { write: true };
}

/** 仅供测试/排障：清空频控状态 */
function __resetAlertThrottle() {
  ALERT_LAST_WRITTEN.clear();
}

/** 告警文件名（`index-build-fail-dialogue-1758000000000.json`） */
function alertFileName(modelName, ts) {
  return `${ALERT_PREFIX}${String(modelName).toLowerCase()}-${ts}.json`;
}

/** 告警文件完整路径（导出以便锚断言命名规则，无需真写文件） */
function alertFilePath(modelName, ts, dir) {
  return path.join(dir || LOG_DIR_DEFAULT, alertFileName(modelName, ts));
}

/**
 * 写"索引构建失败"告警文件（**失败必须留下可查痕迹**·照 `backup-alert-*` 先例）
 * @returns {string} 写入路径
 */
function writeIndexBuildAlert(modelName, err, opts = {}) {
  const dir = opts.alertDir || LOG_DIR_DEFAULT;
  const ts = opts.now || Date.now();
  const file = alertFilePath(modelName, ts, dir);
  const message = err && err.message ? err.message : String(err);
  const payload = {
    timestamp: new Date(ts).toISOString(),
    alert: 'index_build_failed',
    model: modelName,
    collection: opts.collection || null,
    error: {
      name: (err && err.name) || null,
      code: (err && err.code) || null,
      message
    },
    hint: (opts.hint) || null,
    message:
      `模型 ${modelName}（集合 ${opts.collection || '-'}）的索引构建失败：${message}。` +
      '索引缺失会让对应的幂等/唯一约束或查询优化**静默失效**，' +
      '请检查存量数据是否与索引声明冲突（典型：唯一键上出现重复/归一后的 null）。'
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  } catch (e) {
    Logger.error('[索引构建失败] 告警文件写入失败:', e && e.message ? e.message : String(e));
  }
  return file;
}

/** 取模型对应的集合名（拿不到就给 '-'·不抛） */
function collectionNameOf(Model) {
  try {
    return (Model && Model.collection && Model.collection.name) || '-';
  } catch (_) {
    return '-';
  }
}

/**
 * ★「响亮」必须**精准**：区分"索引**缺陷**"与"进程/连接**收尾**中断"。
 *
 * 为什么必须有这个判据（首版实测教训·本批自抓获）：首版接线一上线，正常跑一轮 jest/e2e
 * 就在 `backend/logs/` 留下 **73 个告警文件**，其中 **71 个**是
 * `MongoClientClosedError`（`Operation interrupted because client was closed`，57）/
 * `MongoNetworkError`（socket cancelled，10）/ `MongoNotConnectedError`（4）/
 * `MongoPoolClosedError`（1）——**全是进程结束、`mongoose.disconnect()` 打断在途建索引**造成的，
 * **不是索引缺陷**；只有 2 个是真缺陷（`E11000` 数据重复 / `code 86` 同名不同 options）。
 * ⇒ 不区分 ⇒ 告警通道被噪声淹没（"狼来了"）⇒ 等于**又变回静默**。
 *
 * @param {*} err
 * @returns {boolean} true = 生命周期中断（只 debug，不 probe、不落告警文件）
 */
function isLifecycleInterruption(err) {
  if (!err) return false;
  const name = String(err.name || '');
  const msg = String(err.message || '');
  const LIFECYCLE_NAMES = new Set([
    'MongoClientClosedError',
    'MongoNotConnectedError',
    'MongoPoolClosedError',
    'MongoTopologyClosedError',
    'MongoNetworkError',
    'MongoNetworkTimeoutError',
    'MongoServerSelectionError',
    // ★N64（批五捎带·批六 P3 抓获）：**旧判据漏了 session 过期这一类** ⇒ 一次 `disconnect` 会在
    //   各模型上各落一份告警（P3 实测 8/4 份），而频控是"按模型"的 ⇒ **跨模型挡不住**。
    //   ⇒ 噪声会把人逼到"干脆全滤" = **假保护**（本批明令：这条不修等于给未来的假保护留门）。
    'MongoExpiredSessionError',
    'MongoSessionExpiredError'
  ]);
  if (LIFECYCLE_NAMES.has(name)) return true;
  // ★N65（主会话 2026-09-16 全量口径实测抓获）：**测试库 `dropDatabase()` 打断在途建索引** ⇒
  //   `MongoServerError` code **276**，消息尾 `... :: caused by :: dropDatabase command`。
  //   它不是"索引缺陷"（集合都被测试拆掉了），旧判据却认不出 ⇒ **每次跑测试都往生产告警目录
  //   `backend/logs/` 落一堆 `index-build-fail-*.json`**（实测 52 份 · 50 份来自 `test_*` 库）。
  //   ★危害不在磁盘，而在**读数**：部署核验用的「索引响亮 N/0」会被测试噪声污染 ⇒ 真缺陷淹没
  //   ⇒ 与 `isLifecycleInterruption` 的立条初衷（"不区分 ⇒ 告警通道被噪声淹没 ⇒ 又变回静默"）**完全同一族**。
  if (err.code === 276) return true;
  if (/caused by :: dropDatabase command|dropDatabase command/i.test(msg)) return true;
  return /client was closed|closed connection pool|topology was destroyed|connection establishment was cancelled|must be connected before running operations|buffering timed out|operation interrupted because client was closed|session has expired|expired session/i
    .test(msg);
}

/**
 * ★单点接线：遍历 `mongoose.models`，逐模型接 `'index'` 事件（失败响亮 · 成功留痕）
 *
 * @param {Object} [opts]
 * @param {Object} [opts.mongoose] 覆盖 mongoose 实例（测试注入用）
 * @param {Object} [opts.models] 覆盖模型表（测试注入用）
 * @param {string} [opts.alertDir] 告警文件目录（缺省 `backend/logs`）
 * @param {Function} [opts.onFail] 失败时的额外观测钩（测试用·可选）
 * @returns {{wired:string[], already:string[], total:number}}
 */
function watchIndexBuilds(opts = {}) {
  const mongoose = opts.mongoose || require('mongoose');
  const models = opts.models || (mongoose && mongoose.models) || {};
  const wired = [];
  const already = [];

  for (const [name, Model] of Object.entries(models)) {
    // 防御：只要"看起来是 mongoose 模型"的（有 .on 与 .ensureIndexes）
    if (!Model || typeof Model.on !== 'function' || typeof Model.ensureIndexes !== 'function') continue;
    if (WATCHED.has(Model)) { already.push(name); continue; }
    WATCHED.add(Model);

    const collection = collectionNameOf(Model);
    Model.on('index', (err) => {
      if (err) {
        // ★收尾中断（disconnect/网络关闭打断在途建索引）⇒ **不算索引缺陷**：不 probe、不落告警文件
        if (isLifecycleInterruption(err)) {
          Logger.debug(`[索引构建中断] ${name} · collection=${collection} · ${err.name || ''}: ${err.message}（进程/连接收尾·非索引缺陷）`);
          return;
        }
        Logger.error(`[索引构建失败] ${name} · collection=${collection}`, err);
        try {
          // 实测探针（集中落 backend/logs/guanwai-probes.log；测试环境 probeLogger 只打 console）
          const { probe } = require('./probeLogger');
          probe('index-build-fail', `${name} ${err.message}`);
        } catch (_) { /* 埋点失败静默（埋点不是业务） */ }
        // ★N53：同一模型同一错误 N 分钟内只落一份告警文件（不同错误不合并）
        const gate = shouldWriteAlert(name, err);
        if (!gate.write) {
          Logger.warn(`[索引构建失败] 频控抑制：${name} 同类错误在 ${Math.round(ALERT_THROTTLE_MS / 60000)} 分钟内已落过告警文件（${new Date(gate.suppressedSince).toISOString()}）⇒ 本次不再重复落盘（日志仍每次可见）`);
          if (typeof opts.onFail === 'function') opts.onFail({ model: name, collection, err, file: null, throttled: true });
          return;
        }
        const file = writeIndexBuildAlert(name, err, {
          collection,
          alertDir: opts.alertDir,
          hint: '见 docs/运志/TD-20260916-SNAPSHOT-FIX_对话快照断链修复_施工令.md 与 TD-20260916-DCINDEX 施工令'
        });
        Logger.error(`[索引构建失败] 已写告警文件：${file}`);
        if (typeof opts.onFail === 'function') opts.onFail({ model: name, collection, err, file, throttled: false });
      } else {
        // ★S4 判别式要 grep 的那一行（模型名 + 集合名都给，便于两种写法都能命中）
        Logger.info(`[索引构建完成] ${name} · collection=${collection}`);
      }
    });
    wired.push(name);
  }

  if (wired.length > 0) {
    Logger.info(`[索引构建监听] 本次接线 ${wired.length} 个模型：${wired.join(', ')}`);
  }
  return { wired, already, total: wired.length + already.length };
}

/**
 * ★只读核验：关键索引白名单是否**真的在库里**（缺失 ⇒ `Logger.error` 汇总·永不抛）
 *
 * 为什么还需要它：`'index'` 事件只覆盖"**尝试建索引**且失败"的情形；
 * 若 `autoIndex` 被关、模型根本没加载、或索引被人手工 drop ⇒ **不会有任何事件**。
 * 本函数用 `listIndexes()`（**只读**）兜住这一面。
 *
 * @returns {Promise<{ok:boolean, missing:Array<{model:string,collection:string,index:string,why:string}>, checked:number}>}
 */
async function verifyCriticalIndexes(opts = {}) {
  const mongoose = opts.mongoose || require('mongoose');
  const models = opts.models || (mongoose && mongoose.models) || {};
  const list = opts.critical || CRITICAL_INDEXES;
  const missing = [];
  let checked = 0;

  for (const item of list) {
    const Model = models[item.model];
    if (!Model || !Model.collection) {
      missing.push({ ...item, reason: '模型未加载' });
      continue;
    }
    try {
      // ★`listIndexes()` 返回的是 **Cursor**（driver v6）⇒ 必须 `.toArray()`
      //   （实测：漏了 `.toArray()` 会 `TypeError: indexes.some is not a function` ⇒ 被 catch 成"缺失"）
      const indexes = await Model.collection.listIndexes().toArray();
      checked += 1;
      const hit = indexes.some((ix) => ix && ix.name === item.index);
      if (!hit) missing.push({ ...item, reason: '索引不在库内' });
    } catch (e) {
      missing.push({ ...item, reason: `listIndexes 失败：${e && e.message ? e.message : String(e)}` });
    }
  }

  if (missing.length > 0) {
    Logger.error(
      `[索引核验] ★关键索引缺失 ${missing.length} 项（共核 ${list.length} 项）：` +
      missing.map((m) => `${m.collection}.${m.index}（${m.reason}）`).join(' · ') +
      ' —— 缺失会让对应约束静默失效；若是刚部署新增索引，请确认 autoIndex 未被关闭且模型已加载。'
    );
  } else if (checked === list.length) {
    Logger.info(`[索引核验] 关键索引齐全（${checked} 项）`);
  }
  return { ok: missing.length === 0, missing, checked };
}

module.exports = {
  LOG_DIR_DEFAULT,
  ALERT_PREFIX,
  ALERT_THROTTLE_MS,
  CRITICAL_INDEXES,
  alertFileName,
  alertFilePath,
  alertSignature,
  shouldWriteAlert,
  __resetAlertThrottle,
  isLifecycleInterruption,
  writeIndexBuildAlert,
  watchIndexBuilds,
  verifyCriticalIndexes
};
