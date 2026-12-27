const express = require('express');
const cors = require('cors');
const config = require('./config');
const Logger = require('./utils/logger');
// ★TD-20261115-WORLDCOND-FIX 件①丁-3b：启动探针（utils 叶·无环）
const { probe } = require('./utils/probeLogger');
const errorHandler = require('./middleware/errorHandler');
const { connectDatabase } = require('./config/database');
// TD-20261220-CG-LOCAL-IMG1：本机用户资产目录解析
const { resolveUserAssetDir } = require('./services/userAssetStore');

// ⚠️ 遗留探针（2026-09-15 标注·**暂留未删**）：每步向 http://127.0.0.1:7777/event POST 调试事件，
// 源自「对话卡顿未同步」排查会话；该调试服务器不会在生产/测试环境拉起 ⇒ 恒 ERR_CONNECTION_REFUSED。
// 前端同族探针已于 2026-09-15 整族移除（public/js/main-window/dialogue-service.js，含 8 处调用点）；
// 后端三处（本文件 / services/dialogueService.js / services/chronicleService.js）暂留待批，
// 处置建议见 docs/运志/TRACK-20260915-DEBT-SWEEP_单独开批建议.md §四。
// #region debug-point helper
const __dbgReport = (hypothesisId, location, msg, data) => {
  try {
    const http = require('http');
    const url = new URL('http://127.0.0.1:7777/event');
    const body = JSON.stringify({ sessionId: 'dialogue-hang-unsynced', runId: 'pre', hypothesisId, location, msg: `[DEBUG] ${msg}`, data, ts: Date.now() });
    const req = http.request({ hostname: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, () => {});
    req.on('error', () => {});
    req.write(body);
    req.end();
  } catch (e) {}
};
// #endregion

// 进程级错误防护：Node.js v25 严格模式下，网络/异步错误未捕获会导致进程退出

/**
 * 构建崩溃诊断信息对象
 */
function buildCrashInfo(error, extra = {}) {
    const info = {
        timestamp: new Date().toISOString(),
        type: error?.name || 'Unknown',
        message: error?.message || (typeof error === 'string' ? error : String(error)),
        code: error?.code || null,
        errno: error?.errno || null,
        syscall: error?.syscall || null,
        stack: error?.stack || 'no stack',
        pid: process.pid,
        env: process.env.NODE_ENV || 'development',
        version: require('./package.json').version,
        uptime: process.uptime(),
        memory: process.memoryUsage(),
        openHandles: process._getActiveHandles?.().length || 'N/A',
        openRequests: process._getActiveRequests?.().length || 'N/A',
        ...extra
    };
    return info;
}

/**
 * 写入崩溃诊断文件到 backend/logs/crashes/
 */
function writeCrashDump(crashInfo) {
    try {
        const fs = require('fs');
        const path = require('path');
        const crashDir = path.join(__dirname, 'logs', 'crashes');
        if (!fs.existsSync(crashDir)) fs.mkdirSync(crashDir, { recursive: true });
        const crashFile = path.join(crashDir, `crash-${Date.now()}.json`);
        fs.writeFileSync(crashFile, JSON.stringify(crashInfo, null, 2));
        return crashFile;
    } catch (e) {
        return null;
    }
}

process.on('unhandledRejection', (reason, promise) => {
    const crashInfo = buildCrashInfo(reason, { event: 'unhandledRejection' });
    const crashFile = writeCrashDump(crashInfo);
    // #region debug-point A:unhandled-rejection
    __dbgReport('A', 'server.js:unhandledRejection', '未处理的 Promise 拒绝', { message: crashInfo.message, stack: crashInfo.stack?.substring(0, 500), crashFile });
    // #endregion
    Logger.error(`[FATAL] 未处理的 Promise 拒绝 | pid=${process.pid}:`, reason);
    if (crashFile) {
        Logger.error(`[FATAL] Promise 拒绝诊断已写入: ${crashFile}`);
    }
    Logger.error('[FATAL] Promise 拒绝诊断:', crashInfo);
    // 不退出进程，记录错误后继续运行
});

process.on('uncaughtException', (error) => {
    const crashInfo = buildCrashInfo(error, { event: 'uncaughtException' });
    const crashFile = writeCrashDump(crashInfo);
    // #region debug-point A:uncaught-exception
    __dbgReport('A', 'server.js:uncaughtException', '未捕获异常', { message: crashInfo.message, stack: crashInfo.stack?.substring(0, 500), crashFile, env: crashInfo.env });
    // #endregion
    Logger.error('[FATAL] 未捕获异常 诊断:', crashInfo);
    console.error('FATAL UNCAUGHT EXCEPTION:', error?.stack || error?.message || error);

    if (process.env.NODE_ENV === 'production') {
        process.stdout.write('', () => {
            process.stderr.write('', () => {
                setTimeout(() => process.exit(1), 1000);
            });
        });
    }
});

// 捕获 Node.js 原生警告（如 Promise 弃用、内存限制等）
process.on('warning', (warning) => {
    Logger.warn(`[Process] Node.js 警告 | ${warning.name}: ${warning.message}`, warning.stack);
});

// 创建 Express 应用
const app = express();

// 中间件
// CORS配置 - 允许所有来源（包括file://协议用于本地调试）
const ALLOWED_ORIGINS = [
    'http://localhost:3000',
    'http://localhost:8080',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:3001',  // [FIXTURE] 测试后端端口
    'http://127.0.0.1:8080',
    process.env.FRONTEND_URL
].filter(Boolean);

app.use(cors({
    origin: (origin, callback) => {
        // 允许无Origin的请求（如curl、Postman）
        if (!origin || ALLOWED_ORIGINS.includes(origin)) {
            callback(null, true);
        } else {
            Logger.warn('[CORS] 拒绝非授权来源:', origin);
            callback(null, false);
        }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// 静态文件服务 - 提供前端HTML和JS文件
const path = require('path');
// TD-20261220-CG-LOCAL-IMG1：本机用户资产只读挂载（在 public 静态根之前；目录不存在不自动创建，访问 404）
app.use('/user-assets', express.static(resolveUserAssetDir(), { dotfiles: 'deny', index: false, redirect: false, fallthrough: false, setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff') }));
app.use(express.static(path.join(__dirname, '..', 'public')));  // 优先匹配 public/ 目录
app.use(express.static(path.join(__dirname, '..')));            // 兜底：根目录文件（如 world-entrance.html）

// 请求日志中间件
app.use((req, res, next) => {
  Logger.info(`${req.method} ${req.path}`, {
    query: req.query,
    ip: req.ip
  });
  next();
});

// 健康检查（不依赖数据库，提前注册）
let mongoConnected = false;

// 侦察补强（2026-07-31）：事件循环延迟监控——WATCH-014 预警哨兵
// QuickEdit 类外部阻塞复发时，p99 延迟会飙升；每分钟检查一次，超 500ms 告警，
// 并挂到 /health 供随时查看（monitorEventLoopDelay 为 Node 原生 API，零依赖开销）
const { monitorEventLoopDelay } = require('perf_hooks');
const _eventLoopLag = monitorEventLoopDelay({ resolution: 20 });
_eventLoopLag.enable();
let _eventLoopP99ms = 0;
setInterval(() => {
  _eventLoopP99ms = Math.round(_eventLoopLag.percentile(99) / 1e6);
  if (_eventLoopP99ms > 500) {
    Logger.warn(`[EventLoop] 延迟告警 p99=${_eventLoopP99ms}ms——疑似外部阻塞（WATCH-014 警戒：检查控制台是否处于选择暂停状态）`);
  }
  _eventLoopLag.reset();
}, 60000).unref();

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    instanceToken: process.env.DHJQ_HEALTH_TOKEN || null,
    pid: process.pid,
    timestamp: new Date().toISOString(),
    version: require('./package.json').version,
    environment: config.server.env,
    database: mongoConnected ? 'mongodb' : 'disconnected',
    eventLoopP99ms: _eventLoopP99ms
  });
});

// 异步启动：先连接数据库，再加载模型和路由
(async function startServer() {
  // WATCH-014-启动插桩：记录每步耗时，定位非主力机启动卡顿根因
  const _BOOT_START = Date.now();
  const _logBootStep = (step, extra = {}) => {
    const elapsed = Date.now() - _BOOT_START;
    Logger.info(`[BootTrace] +${elapsed}ms ${step}`, extra);
  };
  _logBootStep('startServer 入口');

  // v2.1: MongoDB 强制为主存储，连接失败则退出
  _logBootStep('connectDatabase 开始');
  try {
    mongoConnected = await connectDatabase();
    _logBootStep('connectDatabase 完成', { connected: mongoConnected });
  } catch (err) {
    _logBootStep('connectDatabase 失败', { error: err.message });
    Logger.error('MongoDB 连接失败，服务器无法启动:', err.message);
    Logger.error('请检查 MongoDB 是否运行，或从 JSON 备份恢复数据');
    process.exit(1);
  }

  // 认证中间件
  const authMiddleware = require('./middleware/auth');
  const resolveGameId = require('./middleware/resolveGameId');

  // TRACK-2026-0720 问题5.3: 测试环境判定（NODE_ENV=test 或测试数据库名），
  // 用于跳过备份服务与 dirty 标记——测试库反复清空重建会触发"数据量骤减"误告警
  const isTestEnv = process.env.NODE_ENV === 'test'
    || (require('mongoose').connection.name || '').endsWith('_test');

  // 备份服务引用（用于路由响应拦截器）
  const backupService = require('./services/backupService');

  _logBootStep('路由注册完成 + backupService 已加载');

  // ★F-31（2026-11-25 雷定音）：**公式版本针在进程启动时打一次**。
  //   `势-公式 版本=乙 θ=0.5 Δ=0.15 decay=0.9`（三数引用常量，见 houtianStateEngine）。
  //   ★为什么要在启动处预热：引擎各处都是**惰性 require** ⇒ 不预热就要等第一次爻变判定才见针，
  //     日志里判版本会迟到。只加载**纯计算**模块（不 require model、不建连接、不写库）⇒ 零副作用。
  //   ★失败静默：版本针不是业务，不许阻塞启动。
  try { require('./services/houtianStateEngine'); } catch (_) { /* 版本针失败不阻塞 */ }

  // 在路由响应后自动标记 dirty（用于准实时 JSON 备份）
  // ★BATCH H（雷 2026-09-17，溯源「以前架构崩溃过一次，造成的两套字符配不上」）：
  //   本表**已上收为单一来源** `config/collection-route-map.js`，同批修掉两处病：
  //     ① **7 条集合名与真实集合不符**（`gallery`/`gallery_v2`/`worldbook_entries`/`user_characters`/
  //        `user_saves`/`user_settings`/`user_ai_configs`）⇒ 脏标记打在**不存在的集合**上
  //        ⇒ 这些路由的准实时备份**恒不触发**（物证：`backend/data/` 下 5 个 0.10KB 空幻影镜像）。
  //     ② **前缀顺序遮蔽**：`/api/gallery` 遮 `/api/gallery/v2`、`/api/games` 遮
  //        `/api/games/:gameId/chronicle` ⇒ 更具体的前缀永不可达。
  //   ⇒ 匹配改为**最长前缀优先**；开机做一次**响亮自检**（名字对不上真实集合 ⇒ WARN 点名）。
  const {
    resolveDirtyCollection,
    validateCollectionNames
  } = require('./config/collection-route-map');

  try {
    // ★自检须先**注册模型**才有 `modelNames()`（否则会误报"全部不存在"——
    //   本批自测时踩过：未注册 ⇒ 18 条全报 unknown）。模型在此注册是幂等的。
    require('./models');
    const _chk = validateCollectionNames();
    if (_chk.skipped) {
      Logger.info(`[Backup] 脏集合路由映射自检：跳过（模型未注册），共 ${_chk.total} 条`);
    } else if (_chk.ok) {
      Logger.info(`[Backup] 脏集合路由映射自检：${_chk.total} 条，全部对应真实集合 ✅`);
    } else {
      Logger.warn(`[Backup] 脏集合路由映射自检失败：${_chk.unknown.length} 个集合名不存在 ⇒ `
        + `${_chk.unknown.join(', ')}（这些路由的准实时备份将失效，请核对真实集合名）`);
    }
  } catch (e) {
    Logger.warn('[Backup] 脏集合路由映射自检异常:', e.message);
  }

  app.use((req, res, next) => {
    if (isTestEnv || !['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) {
      return next();
    }
    const originalJson = res.json.bind(res);
    res.json = function(...args) {
      // ★最长前缀优先（BATCH H）：不再依赖"具体项恰好写在前面"的隐含顺序（判例④-26 同族）
      const dirty = resolveDirtyCollection(req.originalUrl);
      if (dirty) backupService.markDirty(dirty);
      return originalJson(...args);
    };
    next();
  });

  // ============================================
  // 路由注册（按认证级别分组）
  // ============================================

  // 1. 完全公开路由（无需认证）
  app.use('/api/auth', require('./routes/auth'));
  const terminalRealmTestRouter = require('./routes/terminalRealmTest');
  app.use('/api/test/terminal-realm', terminalRealmTestRouter);
  const terminalRealmLiveTestRouter = require('./routes/terminalRealmLiveTest');
  app.use('/api/test/terminal-realm-live', terminalRealmLiveTestRouter.accessGuard, authMiddleware.verifyToken, terminalRealmLiveTestRouter);
  const terminalRealmBlueprintTestRouter = require('./routes/terminalRealmBlueprintTest');
  app.use('/api/test/terminal-realm-blueprint', terminalRealmBlueprintTestRouter.accessGuard, authMiddleware.verifyToken, terminalRealmBlueprintTestRouter);

  // 2. 混合路由（公开+私有，使用 optionalAuth）
  // 这些路由内部根据 req.userId 是否存在来判断用户是否登录
  
  // ACT-A: 日程模板路由（必须在 gamesRouter 之前注册，避免被 /:gameId 模式吞掉）
  app.use('/api/games/:gameId/schedule-templates', authMiddleware.optionalAuth, resolveGameId, require('./routes/scheduleTemplates'));

  // TD-20260703-01: 日程模板自动应用路由（必须在 gamesRouter 之前注册）
  app.use('/api/games/:gameId/schedule-auto-apply', authMiddleware.optionalAuth, resolveGameId, require('./routes/scheduleAutoApply'));

  // ACT-F: 观测台世界位置路由（必须在 gamesRouter 之前注册，避免被 /:gameId 模式吞掉）
  app.use('/api/games/:gameId/world', authMiddleware.optionalAuth, resolveGameId, require('./routes/worldLocations'));

  const gamesRouter = require('./routes/games');
  app.use('/api/games', authMiddleware.optionalAuth, gamesRouter);

  // TRACK-2026-0722-WATCH: 带 gameId 子路由统一解析 slug → _id
  // 避免 chronicle/scenes/calendar/observation-field 等路由因传入 slug 而查询为空
  const gameSubRouter = express.Router({ mergeParams: true });
  gameSubRouter.use(resolveGameId);
  gameSubRouter.use('/:gameId/scenes', require('./routes/scenes'));
  gameSubRouter.use('/:gameId/calendar', require('./routes/calendarConfigs'));
  gameSubRouter.use('/:gameId/observation-field', require('./routes/observationField'));
  app.use('/api/games', authMiddleware.optionalAuth, gameSubRouter);
  // 注意：V2路由必须在旧版之前加载，否则会被旧版的 /:gameId 模式匹配
  app.use('/api/gallery/v2', authMiddleware.optionalAuth, require('./routes/gallery-v2'));
  app.use('/api/gallery', authMiddleware.optionalAuth, require('./routes/gallery'));
  app.use('/api/characters', authMiddleware.optionalAuth, require('./routes/characters'));
  app.use('/api/objects', authMiddleware.optionalAuth, require('./routes/objects'));
  // TD-FACTION-P0-2（2026-08-19）：势力系统路由——首领变更走 ensureSingleLeader 单一入口
  app.use('/api/factions', authMiddleware.optionalAuth, require('./routes/factions'));
  // ★TD-FACTIONREL-TL3（2026-09-18 小地道·令 §三 TL-3a-1）：同一份 `routes/qianlong` 再挂第三前缀
  //   /api/factions（照 P2-8 双前缀先形·P1 §一-B-b 已证与 routes/factions.js 同前缀零交集、互不吞路）。
  //   鉴权在路由内守卫 `qianlongAuthGuard`（**逐端点挂·不可挂 use 层**——use 层内 req.baseUrl 含本层路径，
  //   命名空间信号会变死代码·P2-10 先形注释）；faction 不命中玩家两信号 ⇒ 自动落 NPC 姿态（登录即可·无属主校验）。
  app.use('/api/factions', authMiddleware.optionalAuth, require('./routes/qianlong'));
  app.use('/api/worldbook', authMiddleware.optionalAuth, require('./routes/worldbook'));
  app.use('/api/settings', authMiddleware.optionalAuth, require('./routes/settings'));
  
  // v2.1: 时空系统路由（混合认证）
  app.use('/api/games', authMiddleware.optionalAuth, require('./routes/calendarConfigs'));
  app.use('/api/games', authMiddleware.optionalAuth, require('./routes/scenes'));
  app.use('/api/scenes', authMiddleware.optionalAuth, require('./routes/scenes'));
  // Phase D: 观法场域叠加计算
  app.use('/api/games', authMiddleware.optionalAuth, require('./routes/observationField'));

  // 应物场域查询：GET /api/scenes/:sceneId/objects
  const objectsRouter = require('./routes/objects');
  app.get('/api/scenes/:sceneId/objects', authMiddleware.optionalAuth, objectsRouter.sceneObjectsHandler);

  app.use('/api/characters', authMiddleware.optionalAuth, require('./routes/characterSchedules'));

  // TD-QIANLONG-A（2026-08-31）：潜龙珠出生档案路由——/:id/qianlong + /:id/relationships（结构面）
  // M7 注记：与 characters.js GET /:id/relationship-profile（玩家关系面·ACT-C 现役）语义分流
  // ★TD-PLAYERGUARD2 P2-10（2026-09-12 雷定音 B·两侧一起加）：**本挂载亦要求登录**——
  //   鉴权落在路由内 `qianlongAuthGuard`（见下 :316 处注释）；改前本族两前缀皆 `optionalAuth` = 匿名可读写。
  app.use('/api/characters', authMiddleware.optionalAuth, require('./routes/qianlong'));

  // ★TD-PLAYERGUARD2 P2-8（2026-09-12 小地道·D4 定音「参数化现有 qianlong-editor」）：
  //   同一份 `routes/qianlong` **再挂一个前缀** `/api/user-characters` —— 玩家角色的潜龙珠走
  //   「等价端点」（`/api/user-characters/:UC_ID/qianlong?...&ownerType=playerCharacter`），
  //   **不是**第二套路由：归属分流在 `services/ownerResolver.resolveOwner` **唯一一处**发生
  //   （判例㉑：不按来源打补丁）。`ownerType` 缺省 `'character'` ⇒ 本前缀不带参数时行为与
  //   `/api/characters` 完全一致（H-1）。
  // ★TD-PLAYERGUARD2 P2-10（2026-09-12 雷定音 **B·两侧一起加**）：本路由族**已自带鉴权**
  //   ——`routes/qianlong.js` 的 `qianlongAuthGuard`（**路由级逐端点挂·7 处**——★不可挂 `router.use` 层：
  //     该层内 `req.baseUrl` = 挂载前缀 + 本层路径 ⇒ 命名空间信号会变死代码）对 7 端点统一生效：
  //     ① 两侧（NPC `/api/characters` 与玩家 `/api/user-characters`）**都要求登录**（verifyToken·无 token ⇒ 401）；
  //     ② 玩家维度（`ownerType=playerCharacter` 或走 `/api/user-characters` 前缀）加**属主校验**
  //        （`UserCharacter.userId === req.userId`，不符 ⇒ 404·与"真不存在"同文案·不泄漏存在性）。
  //   ⇒ 两处挂载**不再叠** middleware（守卫在路由内·唯一一处·判例㉑ 对称性）；
  //     此处保留 `optionalAuth` 仅为与其余挂载同形，实际拦截由守卫完成。
  //   ★残留面（本批**不做**·定音边界）：NPC 维度**无属主校验**（`Character` 无 userId）⇒ 登录用户仍可
  //     读写他人世界的 NPC 珠（详见施工回执「残留面」）。
  app.use('/api/user-characters', authMiddleware.optionalAuth, require('./routes/qianlong'));

  // 3. 需要认证的路由（强制 verifyToken）
  app.use('/api/user-characters', authMiddleware.verifyToken, require('./routes/userCharacters'));
  app.use('/api/user/character-card', authMiddleware.verifyToken, require('./routes/characterCard'));
  app.use('/api/user-character-observation', authMiddleware.verifyToken, require('./routes/userCharacterObservation'));
  app.use('/api/user/settings', authMiddleware.verifyToken, require('./routes/userSettings'));
  // SETTINGS-BOOKIO S1：完整书本导出（管理员登录；只读库→临时 story-pack→ZIP；不改旧 worldbook 写口）
  app.use('/api/book', authMiddleware.verifyToken, require('./routes/bookExport'));
  // TD-20261220-CG-LOCAL-IMG1：本机用户资产上传（路由内 verifyToken + raw 8mb + magic bytes）
  app.use('/api/user-assets', require('./routes/userAssets'));
  // AIVOICE · TTS 代理（optionalAuth——无 userId 时可由 env 兜底，前端主窗口带 token）
  app.use('/api/voice', authMiddleware.optionalAuth, require('./routes/voice'));
  app.use('/api/user/saves', authMiddleware.verifyToken, require('./routes/userSaves'));
  // TD-20261224-TERMINAL-REALM-PROD：正式认证 API；不要求 x-test-tools，身份只取 req.userId。
  app.use('/api/terminal-realms', authMiddleware.verifyToken, require('./routes/terminalRealms'));
  // ★★P1 读侧：`positionTrail`（凝缩态位移轨迹）独立只读端点。
  //   为什么单独挂一个前缀：它**不属于任何珠**（设计稿 §四「不写珠，写地」），
  //   住在 `usersaves.data.worldState`，走 chronicle 的珠查询永远取不到；
  //   又因为读的是**某个档**的私有轨迹 ⇒ 用 verifyToken（不是读珠口那种 optionalAuth），
  //   路由内再按 `req.userId` 把门（只读自己的档）。
  app.use('/api/observatory', authMiddleware.verifyToken, require('./routes/observatory'));
  // ★传音（聊天窗口的后端面·`TD-20260922-RENDEZVOUS` §九 · 雷 2026-09-22「先把框架搭出来」）：
  //   收件箱（★未到的不返回）/ 已读（幂等）/ 发送（作者·系统口）/ 互换传音号（= 信道建立）
  //   ★`optionalAuth`：与 chronicle / movement 等玩家面读口同档（存档级守卫在路由内按 saveId 走）
  app.use('/api/saves', authMiddleware.optionalAuth, require('./routes/messages'));
  app.use('/api/dialogue', authMiddleware.optionalAuth, require('./routes/dialogue'));
  // TD-20260915-PLAYERMOVEMENT: 玩家移动辰珠「同行」接口（弹出对话框 = 驱动接口）
  app.use('/api/movement', authMiddleware.optionalAuth, require('./routes/movement'));
  app.use('/api/user/ai-config', authMiddleware.verifyToken, require('./routes/userAIConfig'));//添加路由注册ai-config
  app.use('/api/dialogues', authMiddleware.optionalAuth, require('./routes/dialogue')); // 复数形式路由别名
  // SETTINGS-P2-2026-0722: /api/memories 与 /api/experiences 路由已拆除

  // V1: Chronicle 编年史路由（混合认证）
  // TRACK-2026-0722-WATCH: 统一解析 gameId，避免观测台传入 slug 时查不到珠子
  app.use('/api/games/:gameId/chronicle', authMiddleware.optionalAuth, resolveGameId, require('./routes/chronicle'));

  // Phase A: 统计路由（混合认证）
  app.use('/api/stats', authMiddleware.optionalAuth, require('./routes/stats'));

  // TD-2026-0718-WDG-PHASE5 批次 D: 世界数据治理层健康指标端点
  // 路由内部用 isAuthorized 做本地/admin 检查，不需要 authMiddleware
  app.use('/api/health', require('./routes/health'));

  // ══════════════════════════════════════════════════════════════════════
  // ★TD-20260916-DCINDEX S2 ·「索引构建必须响亮」（N23 的次生根因）
  //
  //   位置选择：**路由注册完成之后**（上面 263~359 行 require 路由 ⇒ 其依赖的模型此刻都已编译）。
  //   为什么还要在这里接一次（`models/index.js` 已接）：模型也可能**只经路由/服务** require
  //   （`require('../models/xxx')` 直连，不经 models/index 聚合）⇒ 这里是**启动序列的单点**，
  //   把此刻 `mongoose.models` 里的模型全部纳入监听。`watchIndexBuilds()` **幂等**（WeakSet）
  //   ⇒ 与 models/index.js 那次不重复接。
  //   ★机理备忘：`Model.init()` 在模型**编译时**同步调用，建索引是异步过程 ⇒ 此刻接线来得及收到事件。
  // ══════════════════════════════════════════════════════════════════════
  try {
    const indexWatch = require('./utils/index-build-watch');
    const watchResult = indexWatch.watchIndexBuilds({ source: 'server-boot' });
    _logBootStep('索引构建监听已接线', { total: watchResult.total, wired: watchResult.wired.length });
    // 只读核验关键索引（"索引事件没有事件"的那些失败面：autoIndex 被关 / 模型没加载 / 索引被手工 drop）
    // ★延迟 8s：等各模型 init() 的建索引往返落地后再核（纯只读·永不抛·不在请求路径上）
    setTimeout(() => {
      indexWatch.verifyCriticalIndexes().catch((err) => {
        Logger.error('[索引核验] 执行失败:', err && err.message ? err.message : String(err));
      });
    }, 8000).unref?.();
  } catch (err) {
    Logger.error('[索引构建监听] 接线失败:', err && err.message ? err.message : String(err));
  }

  try {
    const registration = require('./services/terminalRealmProductionService').validateRegistration();
    if (registration.ok) {
      Logger.info(`[TerminalRealm] 三集合/唯一索引声明/runtime registry 自检通过：${registration.collections.join(', ')}`);
    } else {
      Logger.warn(`[TerminalRealm] 持久化注册自检失败：${registration.problems.join(' | ')}`);
    }
  } catch (error) {
    Logger.warn('[TerminalRealm] 持久化注册自检异常:', error.message);
  }

  // 启动备份服务：自动恢复空集合 + 定时全量备份
  // TRACK-2026-0720 问题5.3: 测试环境跳过备份服务——测试库会被反复清空重建，
  // 触发"数据量骤减"误告警，且 restoreAllIfEmpty 可能把生产 JSON 备份灌进测试库
  if (isTestEnv) {
    Logger.info('[Server] 测试环境，跳过备份服务（restoreAllIfEmpty + startAutoBackup + dirty 标记）');
  } else try {
    _logBootStep('restoreAllIfEmpty 开始');
    const restored = await backupService.restoreAllIfEmpty();
    _logBootStep('restoreAllIfEmpty 完成', { restoredCount: restored });
    if (restored > 0) {
      Logger.info(`[Server] 已从 JSON 备份自动恢复 ${restored} 个空集合`);
    }
    _logBootStep('startAutoBackup 开始');
    backupService.startAutoBackup(5);
    _logBootStep('startAutoBackup 已启动（fullBackup 后台执行中）');
  } catch (err) {
    _logBootStep('备份服务启动失败', { error: err.message });
    Logger.error('[Server] 备份服务启动失败:', err.message);
  }

  // activationId 可恢复 Saga：必须先 restoreAllIfEmpty，再续做镜像中的 quota_reserved/realm_created。
  // 否则空库首次启动会扫到 0，恢复后又遗留预占，需第二次重启才自愈。
  if (!isTestEnv) {
    try {
      const recovery = await require('./services/terminalRealmProductionService').recoverPendingActivations();
      Logger.info(`[TerminalRealm] activation 恢复扫描=${recovery.scanned} 续做=${recovery.resumed} 释放=${recovery.released} 待重试=${recovery.failed}`);
      const beadRecovery = await require('./services/terminalRealmProductionService').recoverPendingRealmBeads();
      Logger.info(`[TerminalRealm] 游境珠恢复扫描=${beadRecovery.scanned} 补写=${beadRecovery.written} 读回=${beadRecovery.existing} 待重试=${beadRecovery.failed}`);
    } catch (error) {
      Logger.error('[TerminalRealm] activation 启动恢复失败:', error);
    }
  }

  // TD-QMZ-006（雷定音 2026-08-10）：对话封珠超时兜底（会典 §3.5.3 D 组合「后端超时兜底」落地）
  // 空闲 30 分钟无更新的 open 对话珠自动封珠（closeReason='timeout'）；扫描间隔 15 分钟。
  // 测试环境跳过：扫描 open 珠可能干扰测试库 fixtures（与备份服务 :325 同模式）。
  if (isTestEnv) {
    Logger.info('[Server] 测试环境，跳过超时兜底扫描');
  } else {
    const DialogueBeadService = require('./services/dialogueBeadService');
    DialogueBeadService.startAutoCloseStaleScan();
  }

  // 初始化默认游戏（异步，不阻塞启动）
  setTimeout(() => {
    if (gamesRouter.initDefaultGames) {
      try {
        gamesRouter.initDefaultGames();
      } catch (err) {
        Logger.error('[Server] 初始化默认游戏失败:', err.message);
      }
    }
  }, 1000);

  // 启动时同步世界数据 & 校验完整性（66 号世界数据治理层 Phase 2，TD-2026-0717-WDG-PHASE2）
  // 由 worldDataManager 统一驱动（替代 bbb0c63 临时机制 syncWorldCharacters/verifyCharacterDataIntegrity）
  setTimeout(async () => {
    try {
      const worldDataManager = require('./services/worldDataManager');
      await worldDataManager.syncAll();
      await worldDataManager.verifyAll();
    } catch (err) {
      Logger.error('[Server] 世界数据治理层同步或校验失败:', err.message);
    }
  }, 2000);

  // 初始化管理员账号
  setTimeout(async () => {
    try {
      const { User } = require('./models');
      if (User.initAdminUser) {
        await User.initAdminUser();
      }
    } catch (err) {
      Logger.error('[Server] 初始化管理员账号失败:', err.message);
    }
  }, 1500);

  // 初始化Gallery V2测试数据
  setTimeout(async () => {
    try {
      const GalleryV2 = require('./models/gallery-v2');
      
      // 检查是否已有数据
      const existing = await GalleryV2.find({});
      if (existing.length === 0) {
        Logger.info('[Gallery V2] 初始化测试数据...');
        
        const testGameId = 'demo_game_001';
        const testCGs = [
          {
            gameId: testGameId,
            name: '雪地战斗-拔剑',
            url: 'https://images.unsplash.com/photo-1514539079130-25950c84af65?w=800',
            type: 'character_extended',
            triggerSystem: {
              mode: 'tag_match',
              conditions: {
                sceneKeywords: ['雪地', '战斗', '剑'],
                emotions: ['愤怒', '专注'],
                actions: ['拔剑']
              },
              priority: 800,
              probability: 1.0
            },
            display: {
              mode: 'character_center',
              animation: { enter: 'zoom', duration: 500 },
              zIndex: 10
            }
          },
          {
            gameId: testGameId,
            name: '温泉放松',
            url: 'https://images.unsplash.com/photo-1575425186775-b8de9a427e67?w=800',
            type: 'character_extended',
            triggerSystem: {
              mode: 'tag_match',
              conditions: {
                sceneKeywords: ['温泉', '放松'],
                emotions: ['开心', '放松']
              },
              priority: 600,
              probability: 1.0
            },
            display: {
              mode: 'character_center',
              animation: { enter: 'fade', duration: 800 },
              zIndex: 10
            }
          },
          {
            gameId: testGameId,
            name: '星空浪漫',
            url: 'https://images.unsplash.com/photo-1518495973542-4542c06a5843?w=800',
            type: 'character_extended',
            triggerSystem: {
              mode: 'tag_match',
              conditions: {
                sceneKeywords: ['星空', '浪漫'],
                emotions: ['害羞', '爱恋'],
                relationshipStates: ['热恋']
              },
              priority: 900,
              probability: 0.9
            },
            constraints: {
              prerequisites: { minFavor: 70 }
            },
            display: {
              mode: 'character_center',
              animation: { enter: 'fade', duration: 1000 },
              zIndex: 10
            }
          }
        ];
        
        for (const cg of testCGs) {
          await GalleryV2.create(cg);
        }
        
        Logger.info(`[Gallery V2] 已创建 ${testCGs.length} 个测试CG，GameId: ${testGameId}`);
        Logger.info('[Gallery V2] 测试接口: GET /api/gallery/v2?gameId=demo_game_001');
        Logger.info('[Gallery V2] 测试匹配: POST /api/gallery/v2/match');
      }
    } catch (err) {
      Logger.error('[Server] 初始化 Gallery V2 测试数据失败:', err.message);
    }
  }, 2000);

  // 404 处理
  app.use(errorHandler.notFound);

  // 全局错误处理
  app.use(errorHandler.global);

  // P2: 进程级资源监控（每 30 秒）
  const mongoose = require('mongoose');
  setInterval(() => {
    const mem = process.memoryUsage();
    const connStatus = mongoose.connection.readyState;
    const connStates = ['disconnected', 'connected', 'connecting', 'disconnecting'];
    Logger.debug('[Monitor] mem:', Math.round(mem.heapUsed/1024/1024), 'MB,',
                 'external:', Math.round(mem.external/1024/1024), 'MB,',
                 'conn:', connStates[connStatus] || connStatus);
  }, 30000);

  // 启动服务器
  const PORT = config.server.port;
  // 便携启动器以 HOST=127.0.0.1 约束为本机监听；未设 HOST 时保持 Node 默认行为。
  const listenTarget = process.env.HOST ? [PORT, process.env.HOST] : [PORT];
  _logBootStep('app.listen 开始', { port: PORT, host: process.env.HOST || '(default)' });
  const server = app.listen(...listenTarget, () => {
    _logBootStep('app.listen 回调 — 服务器已就绪，开始接受请求');
    Logger.info('='.repeat(60));
    Logger.info('GalGame 后端服务器已启动');
    // ★TD-20261213-V19SCOPE-P2A：临时观察键自报状态（会典 80 §八.10「能力开关不得住在部署层」
    //   的例外登记要求：开关必须可见 —— 启动日志是它唯一的自我曝光面）。
    //   ★本键为 P4 观察期临时键，收口后应删除；长期开关另批落设置面（见令 §十三）。
    try {
      const DialogueScope = require('./services/dialogueScope');
      Logger.info(`[DialogueScope] DIALOGUE_SCOPE=${DialogueScope.isEnabled() ? 'on' : 'off'}（缺省 on · kill switch：只有 off 才关 · 见令 §十三 / 会典 80 §八.10 §五之补）`);
    } catch (e) { /* 开关自报失败不影响启动 */ }
    // ★★TD-20261213-MEMORY-SEG-P2 · 微补正（P3 后 · lead 2026-12-13）：【MemorySeg】启动自报**接线**。
    //   病：原实现只在模块 require 时打（`[MemorySeg]` 会被任何 require 冒充启动自报，且 server.js 未接
    //   ⇒ 重启日志里只有 `[DialogueScope]`、没有 `[MemorySeg]`）——回执写"启动自报"属**自报不实**。
    //   药：与 `[DialogueScope]` **同一处**（`app.listen` 成功回调）显式调导出的 `logBoot()`。
    //   ★失败静默：自报不是业务，绝不阻塞启动。
    try {
      require('./services/memorySegmentService').logBoot();
    } catch (e) { /* 段自报失败不影响启动 */ }
    // ★★TD-20261213-V20-ONESHOT · W-4（2026-12-13）：开场既定事实「一次性」启动自报。
    //   ★为什么必须在此接线：与 `[DialogueScope]`/`[MemorySeg]` 同一处（`app.listen` 成功回调）——
    //     "被 require" ≠ "服务器启动"，模块加载即打会冒充启动自报（MEMORY-SEG 补正同源教训）。
    //   ★失败静默：自报不是业务，绝不阻塞启动。
    try {
      require('./services/openingFactService').logBoot();
    } catch (e) { /* 一次性开关自报失败不影响启动 */ }
    Logger.info('端口:', PORT);
    Logger.info('环境:', config.server.env);
    Logger.info('API地址:', `http://localhost:${PORT}`);
    Logger.info('数据存储: MongoDB（JSON 实时备份）');
    Logger.info('='.repeat(60));
    // ★TD-20261115-WORLDCOND-FIX 件①丁-3b（探针纯增·锁位档 §二-①-3b）：
    //   重启时刻表从此不必靠 `引擎-门面装配` 反推（INV §五-4）；时刻由 probeLogger 自带 ISO 时间戳
    probe('系统-启动', `pid=${process.pid} port=${PORT} env=${config.server.env}`);
    // ★TD-20261115-WORLDCOND-FIX 件③：日级漏产自愈扫描——启动后 60s 先跑一次（**一次性**·
    //   雷 2026-11-15 裁「先扫描，根据具体情况而定」；周期默认不开）。闸：isTestEnv（:209-210
    //   口径）+ `CONSOLIDATION_SELF_HEAL=off` 全关；.unref() 不拖进程退出；
    //   扫描器懒加载、异常自吞（本处只调度·不 await）。
    // ★2026-11-16（雷裁「周期扫描开关……这部分可以做」）：首轮跑完后接 `startPeriodicScan()`
    //   ——默认 30 分钟一轮（`CONSOLIDATION_SELF_HEAL_INTERVAL` 毫秒可调·登记给雷调）；
    //   扫描器自带 in-flight 锁防交叠、句柄 .unref()、重复调用幂等只排一次。
    if (!isTestEnv) {
      setTimeout(() => {
        try {
          const selfHeal = require('./services/consolidationSelfHeal');
          selfHeal.runScanOnce()
            .catch(e => Logger.warn('[SelfHeal] 首轮扫描异常（不阻塞）:', e.message))
            .finally(() => {
              try { selfHeal.startPeriodicScan(); } catch (e2) {
                Logger.warn('[SelfHeal] 周期扫描启动失败（不阻塞）:', e2.message);
              }
            });
        } catch (e) {
          Logger.warn('[SelfHeal] 首轮扫描调度失败（不阻塞）:', e.message);
        }
      }, 60000).unref();
    }
  });

  // 优雅关闭：停止接受新连接，给备份和日志刷新留出时间
  let isShuttingDown = false;
  const gracefulShutdown = (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    Logger.info(`[Server] 收到 ${signal}，开始优雅关闭...`);
    process.exitCode = 0;
    server.close(() => {
      Logger.info('[Server] HTTP 服务已停止接受新连接');
    });
    // 预留 1.5 秒让 BackupService 完成退出备份后自然退出
    setTimeout(() => {
      Logger.info('[Server] 优雅关闭超时，强制退出');
      process.exit(0);
    }, 1500);
  };
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
})();

module.exports = app;
