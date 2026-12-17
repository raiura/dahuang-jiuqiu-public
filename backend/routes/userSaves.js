const express = require('express');
const router = express.Router();
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { withTransaction } = require('../utils/transaction');
const { validateBody } = require('../middleware/validator');
const { userSaveSchemas } = require('../validators');

// 使用统一的模型加载
const { UserSave, UserCharacter, Character, Scene, Game } = require('../models');
const celestialEngine = require('../services/celestialEngine');
const mongoose = require('mongoose');
const BackupService = require('../services/backupService'); // E批：删档级联后走「已确认清除⇒重新基线」显式出口
const SceneNameResolver = require('../services/sceneNameResolver');
const WorldSnapshotService = require('../services/worldSnapshotService'); // HJVP2：开档快照构建（快照写者唯一=开档流程）
const { probe } = require('../utils/probeLogger'); // S43-开档快照针（HJVP2·观外实测统一埋点）
// ★★DIALOGSEAL-P2B（令 TD-20261212-DIALOGSEAL-P2B §一-6）：封珠等待期 sealing 锁唯一读写口
//   （本文件**仅** `/move` 一个检查点用；其余入口不动——令 §写范围「仅移动场景入口」）。
const SealLock = require('../utils/sealLock');
// M-1（TD-20260918-BATCHM·2026-09-18）：修为归一唯一一处（零依赖叶子 ⇒ 无环）
const { normalizeCultivation } = require('../models/schemas/cultivation');
// TD-20261111-CHARACTERCARD-D4b（2026-11-11）：存档副本写口守卫——剥掉客户端回传的 data.userCharacter
const { stripClientUserCharacter } = require('../services/saveUpdateGuard');

/**
 * @GET /api/user/saves
 * 获取用户存档列表
 */
router.get('/', async (req, res) => {
  try {
    const userId = req.userId;
    const { gameId, page = 1, limit = 20 } = req.query;
    
    const query = { userId };
    if (gameId) query.gameId = gameId;
    // 默认不返回已软删除的存档；?includeDeleted=true 可查看全部
    if (req.query.includeDeleted !== 'true') {
      query.isDeleted = { $ne: true };
    }
    
    const skip = (parseInt(page) - 1) * parseInt(limit);
    
    // 获取存档列表（排除大量对话数据）
    let saves = await UserSave.find(query);

    // 批量查询场景名称，避免 N+1
    const sceneIds = saves.map(s => s.data?.worldState?.currentLocation).filter(Boolean);
    // S1（TD-20261217-WORLD-ENTRANCE-DEEP-P2）：列表是 lean 查询，Scene.name 是 virtual
    //（lean 后不存在）⇒ 旧代码读 scene.name 恒 undefined，前端所有档显示「未知场景」。
    // 这里改读真实字段 sceneName，并按 gameId 收口防跨书同 sceneId 碰撞；
    // 图走现役 backgroundCG 字段（旧 backgroundImage/image 不是 Scene 的现役字段）。
    const gameIds = [...new Set(saves.map(s => s.gameId).filter(Boolean))];
    const scenes = await Scene.find({ gameId: { $in: gameIds }, sceneId: { $in: sceneIds } })
      .select('gameId sceneId sceneName backgroundCG')
      .lean();
    const sceneMap = new Map(scenes.map(s => [`${s.gameId}|${s.sceneId}`, s]));

    // 手动分页和字段筛选（内存存储兼容）
    saves = saves.map(save => {
      const worldState = save.data?.worldState || {};
      const gameTime = worldState.gameTime || {};
      const sceneId = worldState.currentLocation;
      const scene = sceneMap.get(`${save.gameId}|${sceneId}`);

      // 构造时辰显示文本
      let timeDisplay = '未知时辰';
      if (gameTime.year !== undefined) {
        timeDisplay = `${gameTime.year}年${gameTime.month || 1}月${gameTime.day || 1}日 ${gameTime.hour !== undefined ? gameTime.hour + '时' : ''}`;
      }

      return {
        _id: save._id,
        name: save.name,
        description: save.description,
        gameId: save.gameId,
        isPinned: save.isPinned,
        isAutoSave: save.isAutoSave,
        stats: save.stats,
        worldVersion: save.data?.worldVersion ?? 0, // HJVP2.1 X1（M-1）：DLC 世界版本语义（data.worldVersion）——勿与下行 UserSave 自身 version（存档元数据 default 1）混淆
        version: save.version,
        createdAt: save.createdAt,
        updatedAt: save.updatedAt,
        currentScene: scene ? {
          name: scene.sceneName || sceneId || '未知场景',
          image: scene.backgroundCG?.thumbnail || scene.backgroundCG?.default || scene.backgroundCG?.levelView || '',
          icon: scene.icon || '📍'
        } : { name: sceneId || '未知场景', image: '', icon: '📍' },
        currentTime: { display: timeDisplay }
      };
    });
    
    // 排序：最近更新的在前
    saves.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    
    // 分页
    const total = saves.length;
    saves = saves.slice(skip, skip + parseInt(limit));
    
    ResponseUtil.success(res, {
      saves,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit))
      }
    });
  } catch (error) {
    Logger.error('获取存档列表失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @GET /api/games/:gameId/start-scenes
 * 获取可选出生场景列表
 */
router.get('/start-scenes/:gameId', async (req, res) => {
  try {
    const { gameId } = req.params;
    if (!gameId) return ResponseUtil.error(res, '需要 gameId', 400);

    // ★P3c（DESIGN §八）：出生地候选 = **可站（depth≥4·会典 107 单口）** ∧ 非废弃；
    //   并按 config.opening 逐场景算「有开场/直入」标记（配置驱动·不落场景键）。
    const { Game } = require('../models');
    let game = null;
    try { game = await Game.findById(gameId).lean(); } catch (_) { /* 非 _id ⇒ 再按 slug 查 */ }
    if (!game) game = await Game.findOne({ slug: gameId }).lean();
    const sceneGameId = game ? String(game._id) : String(gameId);

    const scenes = await Scene.find({ gameId: sceneGameId })
      .select('sceneId sceneName isStartScene parentPath depth deprecated')
      .sort({ sceneId: 1 }).lean();
    if (!scenes.length) return ResponseUtil.error(res, '该游戏无场景', 404);

    const SceneTopologyService = require('../services/sceneTopologyService');
    const PrologueConfig = require('../services/prologueConfigService');
    const { selectOpeningInstance } = require('../services/openingSelector');
    const cfg = game ? PrologueConfig.getOpeningConfig(game, game.slug) : null;

    const candidates = scenes
      .filter((s) => SceneTopologyService.isStandableDepth(s.depth) && s.deprecated !== true)
      .map((s) => {
        const picked = selectOpeningInstance(cfg, s.sceneId);
        return {
          sceneId: s.sceneId,
          sceneName: s.sceneName,
          isStartScene: !!s.isStartScene,
          parentPath: s.parentPath || '',
          opening: { instanceId: picked.instance ? String(picked.instance.id) : null }
        };
      });

    const recommended = (
      candidates.find((s) => s.isStartScene && s.opening.instanceId)
      || candidates.find((s) => s.isStartScene)
      || candidates.find((s) => s.opening.instanceId)
      || candidates[0]
    );

    ResponseUtil.success(res, {
      gameId: sceneGameId,
      recommended: recommended ? recommended.sceneId : null,
      scenes: candidates
    });
  } catch (error) {
    Logger.error('获取出生场景列表失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ★TD-20260930-CASCADE（P2 施工手·小地道）—— 自动存档轮转的「档珠同命」级联
//
// ── 病（T3A §一 P-1 / §二.1）──────────────────────────────────────────────────────────────────
//   本文件 `POST /` 的自动存档轮转原来**只删档不删珠**（`findOneAndDelete`）⇒ 每轮转一次，该档在
//   「带 saveId 的集合」里留下的文档**全部变成孤儿**（判据 B：`saveId ∉ usersaves`）。
//   同文件的硬删档路径（`:599-628`）**已级联** ⇒ 两条删档路径不对称 = 本病的真身。
//
// ── 药（照 `:599-628` 的成法·不另造范式）───────────────────────────────────────────────────────
//   逐集合 `deleteMany({ saveId })` + `BackupService.confirmPurge` 显式出口（同 `:613-627`）。
//
// ── 级联面（★五集合·**含 `chronicle-v2`**）────────────────────────────────────────────────────
//   CASCADE 初版走四集合（不含 `chronicle-v2`）；★2026-09-30 负责人批「**轮转级联的面可以施工**」
//   ⇒ **四集合 → 五集合**（补 `chronicle-v2`）。
//   ★**单一出处**（照 UNIFY）：`CASCADE_COLLECTIONS` 由**两条硬删档路径共用**（轮转 + `DELETE /:id`）
//     ⇒ 不保留两份名单（改一处 ⇒ 两条路一致；旧的轮转专属名单已撤）。
//
// ── `chronicle-v2` 的删除判据（★与另外四集合**同一谓词**·不自造）──────────────────────────────
//   `deleteMany({ saveId: String(<本档 _id>) })`（＝ TD-20260930-ORPHANCENSUS §1.6 `Del-1` 逐字，
//   亦即本文件 `DELETE /:id` 那条已级联的路的谓词）⇒ ★**只删"该档自己的珠"·不碰 `__template__`**：
//   模板层哨兵 `saveId='__template__'`（全库正源·2026-09-30 实读 10,953 颗）**不属任何 user，
//   天然不可达**（本文件硬删档段既有口径逐字）——单值 `$eq` 对 `__template__` / `saveId: null` /
//   `saveId` 键缺失**结构性不命中**（是"值不等"，不是"按名字判"）。
//
// ── 四件（T3A §二.1 ①案「必须一起给」·逐件落点即本件）────────────────────────────────────────
//   ① 边界守卫：只删**该档**（`saveId` 单值·**非** `userId`/`isAutoSave` 批量）·且**该档确实是
//      自动档**（`isAutoSave === true`·两道：入参判 + `findOneAndDelete` 谓词判）·归属 `userId` 把门。
//   ② 期望值/一致性：删前逐集合 `countDocuments({ saveId })` ⇒ 删后核对（`deletedCount === 期望`
//      **且** `删后余量 === 0`）⇒ **不等 ⇒ 响亮报 + 停手**（不再走基线重置）。
//   ③ 可回滚说明：见下方 `★不可回滚` 注 —— 业务路径上**没有**双闸/快照/`--rollback`，
//      安全性靠「档本身已被删 + 确系自动档 + 珠子随档同命」三条。
//   ④ 反事实：摘掉本件的级联循环 ⇒ 锚 `R-1`（轮转后该档五集合条数为 0）**必红**；
//      摘掉级联面里的 `chronicle-v2` 那一项 ⇒ `R-1`/`R-7` **必红**（CASCADE2 · CF-4 实测）。
// ══════════════════════════════════════════════════════════════════════════════════════════════
/**
 * 硬删 / 轮转**共用的级联面**（五集合·★**单一出处**）。
 * 来源 = `DELETE /:id` 的删档级联面（TD-20260914-OPENING-BLOCKER E 批 · 离昭 D10）；
 * ★2026-09-30（TD-20260930-CASCADE2）起**轮转路径也用这一份** ⇒ 两条删档路径不再各持名单。
 * 软删除（回收站）**不级联**——档可恢复，珠/对话/快照是它恢复的一部分。
 * ★永不触碰 __template__（模板层 saveId 不属任何 user，天然不可达）。
 */
const CASCADE_COLLECTIONS = ['chronicle-v2', 'dialogues', 'characterschedules', 'worldlocationsnapshots', 'dialoguesnapshots'];

/**
 * 自动存档轮转：**档与珠同命**（删档 + 按该档 `saveId` 级联清**五集合**·含 `chronicle-v2`）。
 *
 * ★不可回滚（T3A §二.1 ①案要求"写清为什么这样是安全的"）：
 *   本件跑在**玩家点一下就发生**的业务路径上 ⇒ **没有** `--dry-run`、**没有**写前快照、**没有**
 *   `--rollback`（那是清理脚本的形态：双闸在那类件上适用，**业务路径上不适用**·T3A 已点明）。
 *   安全性**不靠**可回滚，靠三条：
 *     1. **档本身已被删**：先 `findOneAndDelete`（`_id` + `userId` + `isAutoSave` 三重把门）。
 *        珠子是随档同命的数据（同文件 `:566` 既有口径：软删**不**级联，正因"珠/对话/快照是它恢复的
 *        一部分"）——档硬去之后，珠子**已无档可归**，留着**只会**变成孤儿。
 *     2. **确系自动档**：`isAutoSave !== true` ⇒ **直接跳过**（手动档的珠子一条不动·T3A 边界守卫第②句）。
 *     3. **只按那一个 `saveId` 删**：`saveId` 是 `String(_id)` 单值 ⇒ **三族活档数据**在语义上
 *        **不可能被命中**——`saveId: null`（`characterschedules` 的"全局底稿"·`ORPHANCENSUS` §1.3）、
 *        `saveId` 键缺失（`dialogues` 那 15 条·`NIGHT_P3` §2.4），以及
 *        ★**`chronicle-v2` 的模板层正源 `saveId='__template__'`**（哨兵档不属任何 user·"天然不可达"）：
 *        `String(null) !== null`，且单值 `$eq` 不命中"键缺失"、更不命中另一个哨兵**值**
 *        （`ORPHANCENSUS` §1.6 的 `Del-2` / §二 N-2「必须显式排除模板层」·本路径的排除是**结构性**的）。
 *
 * @param {{userId: string, oldest: Object, deps?: Object}} p
 * @returns {Promise<{skipped: string|null, saveId: string|null, expected: Object, purged: Object,
 *                    totalPurged: number, mismatches: string[], confirmed: string[]}>}
 */
async function cascadeRotateAutoSave({ userId, oldest, deps = {} }) {
  const {
    userSaveModel = UserSave,
    db = mongoose.connection.db,
    backupService = BackupService,
    logger = Logger
  } = deps;
  const zero = (skipped) => ({
    skipped,
    saveId: oldest ? String(oldest._id) : null,
    expected: {}, purged: {}, totalPurged: 0, mismatches: [], confirmed: []
  });

  // ── ① 边界守卫（A）：非自动档 ⇒ **零写**（连档都不删）——防误删手动档的珠子 ──
  if (!oldest || oldest.isAutoSave !== true) return zero('not-auto-save');

  const saveId = String(oldest._id);

  // ── ① 边界守卫（B）：档先删·三重把门（`_id` + `userId` + `isAutoSave`）⇒ 不满足 ⇒ **零写** ──
  const rotated = await userSaveModel.findOneAndDelete({ _id: oldest._id, userId, isAutoSave: true });
  if (!rotated) return zero('not-rotated');

  if (!db) {
    logger.error(`[CascadeRotation] 无 db 句柄 ⇒ 档已轮转但珠子未级联（saveId=${saveId}）`);
    return { skipped: 'no-db', saveId, expected: {}, purged: {}, totalPurged: 0, mismatches: ['no-db'], confirmed: [] };
  }

  // ── ② 期望值（删前）：逐集合记下**该档**的条数（不是 userId/isAutoSave 批量口径）──
  const expected = {};
  for (const coll of CASCADE_COLLECTIONS) {
    expected[coll] = await db.collection(coll).countDocuments({ saveId });
  }

  // ── 级联（成法 = `:613-617`）──
  const purged = {};
  let totalPurged = 0;
  for (const coll of CASCADE_COLLECTIONS) {
    const r = await db.collection(coll).deleteMany({ saveId });
    purged[coll] = r.deletedCount;
    totalPurged += r.deletedCount;
  }

  // ── ② 一致性核对（删后）：`实删 === 期望` **且** `余量 === 0` ⇒ 不等 ⇒ 响亮报 + **停手** ──
  const mismatches = [];
  for (const coll of CASCADE_COLLECTIONS) {
    if (purged[coll] !== expected[coll]) mismatches.push(`${coll}: 期望删 ${expected[coll]}·实删 ${purged[coll]}`);
    const left = await db.collection(coll).countDocuments({ saveId });
    if (left !== 0) mismatches.push(`${coll}: 删后仍余 ${left}`);
  }
  if (mismatches.length) {
    // ★停手：**不再**走 `confirmPurge` 基线重置（宁可不重基线，也不把"数不对"静默盖上）
    logger.error(
      `[CascadeRotation][MISMATCH] saveId=${saveId} userId=${userId} 期望=${JSON.stringify(expected)} ` +
      `实删=${JSON.stringify(purged)} ⇒ ${mismatches.join(' | ')}`
    );
    return { skipped: null, saveId, expected, purged, totalPurged, mismatches, confirmed: [] };
  }

  // ── 与 `:619-627` 同出口：已确认清除 ⇒ 备份重新基线（防骤降闸锁死 + 防 restoreAllIfEmpty 复活旧数据）──
  const confirmed = [];
  for (const coll of CASCADE_COLLECTIONS) {
    if (purged[coll] > 0) {
      await backupService.confirmPurge(coll, {
        operator: `user:${userId}`,
        reason: `自动存档轮转级联 ${saveId}《${rotated.name || ''}》`,
        purgedCount: purged[coll]
      });
      confirmed.push(coll);
    }
  }

  logger.info(
    `[CascadeRotation] 自动存档轮转 ${saveId}《${rotated.name || ''}》已删，级联清除 ${totalPurged} 条：${JSON.stringify(purged)}`
  );
  return { skipped: null, saveId, expected, purged, totalPurged, mismatches: [], confirmed };
}

/**
 * @POST /api/user/saves
 * 创建新存档
 */
router.post('/', validateBody(userSaveSchemas.createSave), async (req, res) => {
  try {
    const userId = req.userId;
    const { name, description, gameId, data, isAutoSave, characterId, chapterId, startSceneId } = req.body;
    
    // 检查存档数量限制（P1-12：改用 countDocuments，避免加载全部存档到内存）
    const saveCount = await UserSave.countDocuments({ userId });
    if (saveCount >= 50) {
      return ResponseUtil.error(res, '存档数量已达上限(50个)', 400);
    }
    
    // 检查自动存档数量限制
    if (isAutoSave) {
      const autoSaveCount = await UserSave.countDocuments({ userId, isAutoSave: true });
      if (autoSaveCount >= 10) {
        const oldest = await UserSave.findOne({ userId, isAutoSave: true }).sort({ updatedAt: 1 });
        if (oldest) {
          // ★TD-20260930-CASCADE（①案·负责人 2026-09-30 批）：轮转 = 「档珠同命」
          //   **改前**：只 `findOneAndDelete` 删档 ⇒ 该档在四集合的珠子全部变孤儿（每轮转一次造一批）
          await cascadeRotateAutoSave({ userId, oldest });
        }
      }
    }
    
    // 初始化 worldState（如果 data 中没有提供）
    let saveData = data || {};

    // 【TD-20260914-PROLOGUE-P0 S2】建档初始化序章判定字段（schema 已声明 data.intro·判例㉓ 默认值即契约）
    // 老档无 intro 字段 = 按已看过处理（前端判定 intro && intro.seen === false）
    if (!saveData.intro) {
      saveData.intro = { seen: false, seenAt: null, version: 1 };
    }
    if (!saveData.worldState || !saveData.worldState.gameTime) {
      try {
        const TimeEngine = require('../services/timeEngine');
        const { CalendarConfig } = require('../models');
        
        const calendar = await TimeEngine.getCalendar(gameId);
        const initialTime = calendar?.startTime || { year: 1, month: 1, day: 1, hour: 0, elapsedHours: 0 };
        
        // 获取起始场景
        // ★TD-20261016-PROLOGUE-FRAME（甲案·消形态①）：三段优先级**唯一实现** =
        //   `services/startSceneResolver.resolveStartScene`（本处与补档支原先是**逐字两遍**）。
        //   优先级（抽出前原文·未变）：1) 玩家自选 startSceneId  2) isStartScene 标记  3) 自动降级
        let startLocation = '';
        if (gameId) {
          const resolved = await require('../services/startSceneResolver').resolveStartScene(gameId, startSceneId);
          const startScene = resolved.scene;
          // ★两条日志留在调用点（本服务零日志）⇒ 建档路径日志逐字不变
          if (resolved.source === 'player') {
            Logger.info(`[创建存档] 玩家自选出生点: ${startSceneId} (${startScene.sceneName})`);
          }
          if (resolved.source === 'fallback') {
            Logger.info(`[创建存档] 未配置出生点，降级使用: ${startScene.sceneId} (${startScene.sceneName})`);
          }
          if (startScene) {
            startLocation = startScene.sceneId;
          }
        }
        
        saveData.worldState = {
          gameTime: initialTime,
          currentLocation: startLocation,
          weather: '',
          currentWeather: '',
          triggeredMainEvents: [],
          locationHistory: startLocation ? [{
            sceneId: startLocation,
            arrivalTime: 0,
            departureTime: null
          }] : []
        };

        // P2-3: 根据初始时空推导天气，避免 weather 为空
        try {
          const initialMonth = initialTime.month || 1;
          const initialDay = initialTime.day || 1;
          const initialHour = initialTime.hour || 0;
          const celestialGameTime = {
            currentWeather: 'CLEAR',
            season: initialMonth <= 3 ? '春' : initialMonth <= 6 ? '夏' : initialMonth <= 9 ? '秋' : '冬',
            hourIndex: initialHour,
            day: initialDay,
            month: initialMonth,
            lunarDay: initialDay
          };
          const initialCelestial = celestialEngine.deriveCurrentCelestial(
            celestialGameTime,
            startLocation ? [startLocation] : ['九州'],
            []
          );
          const dayLayer = initialCelestial?.layers?.day || {};
          saveData.worldState.weather = dayLayer.weather || '';
          saveData.worldState.currentWeather = dayLayer.weatherCode || '';
        } catch (celestialErr) {
          Logger.warn('[创建存档] 推导初始天气失败:', celestialErr.message);
        }
        
        Logger.info('[创建存档] 已初始化 worldState:', JSON.stringify(saveData.worldState));
      } catch (e) {
        Logger.warn('[创建存档] 初始化 worldState 失败:', e.message);
      }
    }
    
    // 从选择角色复制初始角色数据（如果存档数据中未提供角色）
    if (!saveData.userCharacter) {
      try {
        let selectedCharacter = null;
        let charSource = '';

        // 1. 优先使用前端传入的 characterId
        if (characterId) {
          selectedCharacter = await UserCharacter.findOne({ _id: characterId, userId });
          if (selectedCharacter) {
            charSource = '玩家自定义角色';
          } else {
            // 也允许选择世界角色/NPC 作为主角
            selectedCharacter = await Character.findOne({ _id: characterId });
            if (selectedCharacter) charSource = '世界角色';
          }
        }

        // 2. 未指定或未找到时，回退到当前激活的玩家自定义角色
        if (!selectedCharacter) {
          selectedCharacter = await UserCharacter.findOne({ userId, isActive: true });
          if (selectedCharacter) charSource = '激活的玩家自定义角色';
        }

        if (selectedCharacter) {
          let charCard;
          if (selectedCharacter.toV3Format) {
            // UserCharacter 使用 toV3Format：会自动把 V1 字段回退到 core
            charCard = selectedCharacter.toV3Format();
          } else if (selectedCharacter.toCharacterCard) {
            // 兼容旧方法
            charCard = selectedCharacter.toCharacterCard();
          } else {
            // Character (NPC) 手动映射为 V3 角色卡
            charCard = {
              _schemaVersion: 3,
              name: selectedCharacter.name,
              title: selectedCharacter.title || '',
              // PC-1（TD-PLAYERCHAR-PC1·判例③）：以世界角色（Character）为主角时同样透传势力身份三字段
              factionId: selectedCharacter.factionId || null,
              factionRole: selectedCharacter.factionRole,
              factionTitle: selectedCharacter.factionTitle || '',
              // PC-3（TD-PLAYERCHAR-PC3·判例③）：关系网同透传（以世界角色为主角时，其关系网即主角关系网）
              relationshipTags: selectedCharacter.relationshipTags || [],
              gender: selectedCharacter.gender || '',
              age: selectedCharacter.age || '',
              race: selectedCharacter.race || '',
              origin: selectedCharacter.origin || selectedCharacter.core?.worldConnection?.faction || '',
              // M-1（TD-20260918-BATCHM）：本分支是 **NPC（Character）手动映射** ⇒ 其 `cultivation`
              //   真库恒为**对象**（9/9）——旧写法把对象塞进"本应字符串"的档位（对象 ⇒ `[object Object]`）。
              //   取归一后的 `realm`（唯一一处归一·判例㉑）⇒ 与 UC 路的档位形状/取值一致。
              cultivation: normalizeCultivation(selectedCharacter.cultivation).realm || '',
              avatar: selectedCharacter.visual?.avatar || selectedCharacter.avatar || '',
              color: selectedCharacter.visual?.color || '#8a6d3b',
              core: {
                description: selectedCharacter.core?.description || selectedCharacter.description || '',
                personality: selectedCharacter.core?.personality || selectedCharacter.personality || '',
                scenario: selectedCharacter.core?.scenario || '',
                firstMessage: selectedCharacter.core?.firstMessage || '',
                background: selectedCharacter.core?.background || selectedCharacter.background || '',
                goal: selectedCharacter.goal || '',
                abilities: selectedCharacter.abilities || '',
                items: selectedCharacter.items || ''
              },
              congenital: selectedCharacter.congenital,
              observationProtocol: selectedCharacter.observationProtocol,
              mingPan: selectedCharacter.mingPan
            };
          }
          saveData.userCharacter = charCard;
          Logger.info(`[创建存档] 已从${charSource}「${selectedCharacter.name}」复制初始角色数据`);
        }
      } catch (e) {
        Logger.warn('[创建存档] 复制角色数据失败:', e.message);
      }
    }

    // ── ★TD-PLAYERGUARD P2-5（2026-09-11 小地道）：玩家侧命盘把门（**建档写口**·判例⑲「两处都得接」）──
    //   本路（写口 #5 `POST /api/user/saves`）的 `data.userCharacter` 有**两个来源**：
    //     ① 上面「从选择角色复制」（`toV3Format()` / NPC 手动映射）—— 已由服务端产出，把门幂等；
    //     ② **前端直供** `saveData.userCharacter`（`req.body.data.userCharacter`）—— ★这就是 P0 B1 实测
    //        「可注入伪造 `bazi`/`daXianConfig`」的那条路。
    //   落点必须在**两源合流之后**（`if (!saveData.userCharacter)` 块之外）⇒ 一处覆盖两源。
    //   ★Mixed 路径（`UserSave.data.userCharacter.mingPan` **未声明**）⇒ 存档级把门必须在此显式调；
    //     缺席 ⇒ 打针且**不新建**（缺口 N5·定音 6）。
    if (saveData.userCharacter) {
      require('../services/userMingPanGuard').applyUserMingPanAuthority(saveData.userCharacter, { where: '存档建档' });
    }

    // ── M-2（TD-20260918-BATCHM·2026-09-18）：跨书模板复用**提示**（非破坏·不做硬闸）──
    //   落点在**两源合流之后**（照 :324 既有先例）：① 后端解析模板（`if (!saveData.userCharacter)` 块内）
    //   ② 前端直供 data.userCharacter（:159 起随 saveData 而来·不进上方块）⇒ 此处一处覆盖两源。
    //   逻辑：首绑 ⇒ 写溯源（事实）；非空同书 ⇒ 不动；非空异书 ⇒ 只出提示 + 打针（**不拒绝建档**）。
    //   ★无据不判：characterId 缺失 / 指向非法 id / 查不到 ⇒ 静默跳过（不猜冲突）。
    //   ★`{ _id, firstBoundGameId: null }` 过滤条件 = "首绑只写一次"的幂等保证（并发双开档时第二个请求
    //     matchedCount=0 ⇒ 不覆盖）；`{f:null}` 在 MongoDB 里**能命中"字段缺席"**（存量 3 条 UC 实测缺席）。
    //   ★★**归属约束（P3 反核实测修正·2026-09-18）**：查询必须带 `userId`（口径同 `:255`
    //     `UserCharacter.findOne({ _id: characterId, userId })`）。原写法 `findById(_ucId)` **无归属**，
    //     而 `_ucId` 取自 `saveData.userCharacter.characterId` —— 前端直供路（`data.userCharacter`）
    //     由客户端**任意**指定 ⇒ 实测可把**他人模板**的 `firstBoundGameId`/`firstBoundAt` 写走
    //     （跨用户写·IDOR），异书时还会把他人 `templateName` 经 `crossBookHint` 回传。
    //     ⇒ 非本人模板一律静默跳过（与"查不到"同路·非破坏·M-f 无据不判）。
    let crossBookHint = null;
    try {
      const _ucId = saveData.userCharacter && saveData.userCharacter.characterId;
      if (_ucId && gameId) {
        const _uc = await UserCharacter.findOne({ _id: _ucId, userId })
          .select('firstBoundGameId firstBoundAt name').lean();
        if (_uc) {
          if (!_uc.firstBoundGameId) {
            await UserCharacter.updateOne(
              { _id: _ucId, firstBoundGameId: null },
              { $set: { firstBoundGameId: gameId, firstBoundAt: new Date() } }
            );
          } else if (String(_uc.firstBoundGameId) !== String(gameId)) {
            crossBookHint = {
              templateId: String(_ucId),
              templateName: _uc.name || '',
              firstBoundGameId: String(_uc.firstBoundGameId),
              thisGameId: String(gameId)
            };
            probe('跨书-模板复用',
              `模板=${_ucId}(${_uc.name || '未命名'}) 首绑书=${_uc.firstBoundGameId} 现用书=${gameId}`);
          }
        }
      }
    } catch (_) { /* 提示与溯源失败**不得**阻断建档（非破坏·令 §一 M-2 要求 1） */ }

    // ── PC-1（TD-PLAYERCHAR-PC1）：玩家-势力落档（生产针·建档写口·用名非ID·静默）──
    // 覆盖两源：①「从角色复制」（toV3Format/Character 映射）②「前端直供 data.userCharacter」。
    // 针响即证势力身份真进了 UserSave.data.userCharacter（_resolveMyFactionId 第一级的写侧依据）。
    try {
      const ucProbe = saveData.userCharacter || {};
      const fid = ucProbe.factionId || null;
      let factionName = '散修';
      if (fid) {
        const { Faction } = require('../models');
        const f = await Faction.findById(fid).select('name').lean();
        factionName = (f && f.name) || '无';
      }
      probe('玩家-势力落档', `玩家=${ucProbe.name || '未命名'} 势力=${factionName} 称号=${ucProbe.factionTitle || '无'}`);
    } catch (_) { /* 埋点静默 */ }

    // ── PC-3（TD-PLAYERCHAR-PC3）：玩家-关系落档（生产针·建档写口·用名非ID·静默·条件针）──
    // 与上方势力针同覆盖两源：①「从角色复制」（toV3Format / Character 映射）②「前端直供 data.userCharacter」。
    await require('../services/playerRelationService').probeArchive({
      playerName: (saveData.userCharacter || {}).name,
      relationshipTags: (saveData.userCharacter || {}).relationshipTags
    });

    // 记录起始章节
    if (chapterId) {
      saveData.chapterId = chapterId;
      if (saveData.worldState) saveData.worldState.currentChapter = chapterId;
    }

    // SPRINT-33-P0: 导演编排账本初始化（凝之记忆）
    if (!saveData.orchestration) {
      saveData.orchestration = {
        scenes: [],
        continuity: { lastScene: '', lastClimax: null, underplayed: [], overplayed: [] },
        draftChoices: [],
        vrcHooks: []
      };
    }

    // ── 皇极V2-P2 开档快照（DESIGN-20260828-HUANGJI-V2 决策点①②·快照写者唯一=开档流程）──
    // fail-loud（71 清单 §1.2 离昭裁定）：构建失败=开档失败（catch → 500）——新档生而无快照=读侧恒
    // fallback=随模板漂移，正打穿决策点③隔离语义；写侧不适用 P1 读侧分步降级纪律。
    // 无需事务（修正⑥）：快照内嵌 save.data 单文档，Mongo 单文档写原子——档在则快照完整在档。
    if (gameId) {
      saveData.worldSnapshot = await WorldSnapshotService.buildSnapshot(gameId);
      // worldVersion=开档时 Game 当前值（存量 game 无字段→取 1·71 清单 §3.4；快照档 ≥1 与 save 侧 0=未快照不相交）
      const game = await Game.findById(gameId).select('worldVersion').lean();
      saveData.worldVersion = (game && game.worldVersion != null) ? game.worldVersion : 1;
    }

    const save = await UserSave.create({
      userId,
      name: name || `存档 ${new Date().toLocaleString('zh-CN')}`,
      description: description || '',
      gameId: gameId || null,
      data: saveData,
      isAutoSave: isAutoSave || false,
      stats: {
        createdAt: new Date(),
        updatedAt: new Date()
      }
    });

    // ── S43-开档快照（PLAN :24 三要素：场景数/势力数/版本号·观外实测）──
    try {
      const snap = saveData.worldSnapshot || {};
      probe('S43-开档快照', `game=${gameId} 档=${save._id} 场景数=${Object.keys(snap.scenes || {}).length} 势力数=${Object.keys(snap.factions || {}).length} 版本=${saveData.worldVersion != null ? saveData.worldVersion : 0}`);
    } catch (_) { /* 埋点静默 */ }

    // ── TD-B2·B2-10（丙案·E2 定音）：开档物化钩子——模板珠串复制进新档（S43 针后·响应前）。
    // fire-and-forget 不拖开档响应（照 characters.js TD-A2 钩子先形）；幂等+失败隔离在
    // materializeTemplateForSave 内建（M3 双源兜底：模板无珠角色现算直产）。
    if (gameId) {
      try {
        const QianlongService = require('../services/qianlongService');
        QianlongService.materializeTemplateForSave({
          gameId,
          saveId: String(save._id),
          gameTime: saveData.worldState?.gameTime || null
        }).catch(err => Logger.error('[创建存档] 潜龙珠物化失败（非阻塞）:', err.message));
      } catch (hookErr) {
        Logger.error('[创建存档] 潜龙珠物化钩子装配失败（非阻塞）:', hookErr.message);
      }
    }

    // ── ★TD-20261108-YINGWU-Y4a 件⑤（A5·开档实例）：可见应物 objectInstances 初始化 ──
    //   病（侦察 §9 / HANDOFF-LEGACY 第 6 条 / 真库 D-10）：`ensureStateFields` 此前唯一调用方是
    //     `scripts/migrate-galgame.js` ⇒ **新档不造应物实例**（24 档仅 1 档有）⇒ 任何档级事件
    //     （易主/六态/位置）**都没有容器可落**。
    //   药：挂回开档链（开档物化之后），只初始化**可见应物**（`onlyVisible:true`），幂等不覆盖；
    //     针 `应物-开档实例` **恒打含 0**（档/书/应物/初始化/已有）。
    //   ★`await` 而非 fire-and-forget：实例是"第一句话之前"就该在的容器（fire-and-forget 会让
    //     首轮对话与写实例赛跑）；失败**只记痕不拦开档**（非破坏优先）。
    if (gameId) {
      try {
        await require('../services/saveStateService').ensureStateFields(String(save._id), { onlyVisible: true });
      } catch (instErr) {
        Logger.error('[创建存档] 应物开档实例初始化失败（非阻塞）:', instErr.message);
      }
    }

    // ── ★TD-20261112-OPENING-ARCH P3b：开场珠组物化（开档后·响应前·失败不阻断建档）──
    //   依据 DESIGN §五 / MASTER §2.3：出生地=开场地；幂等键 saveId+instanceId+key。
    //   ★gameId 必须是 Game._id（真实开档 world-entrance 传 game._id）；传 slug ⇒ findById 落空 ⇒ 跳过（探针留痕）。
    //   ★await（同 ensureStateFields 理由）：首轮对话要读到珠；失败只记痕不拦开档（内层 try/catch）。
    if (gameId) {
      try {
        const { Game } = require('../models');
        const gameDoc = await Game.findById(gameId).lean();
        if (gameDoc) {
          const openingLedger = await require('../services/openingBeadService').materialize({
            save,
            saveData,
            gameId: String(gameId),
            gameDoc
          });
          if (openingLedger) {
            saveData.opening = openingLedger;
            // 响应回带（DB 已由服务落账本；此处只同步内存文档形状）
            try { save.data.opening = openingLedger; } catch (_) { /* 只读降级 */ }
          }
        } else {
          probe('开场-物化跳过', `档=${save._id} 因=无game gameId=${gameId}`);
        }
      } catch (openErr) {
        Logger.warn('[创建存档] 开场珠物化失败（非阻塞）:', openErr.message);
        try { probe('开场-物化失败', `档=${save._id} ${String(openErr.message || '').slice(0, 80)}`); } catch (_) { /* 埋点静默 */ }
      }
    }

    ResponseUtil.success(res, {
      _id: save._id,
      name: save.name,
      description: save.description,
      gameId: save.gameId,
      data: save.data,
      isAutoSave: save.isAutoSave,
      stats: save.stats,
      createdAt: save.createdAt,
      crossBookHint: crossBookHint || null      // M-2：跨书模板提示（本期前端不消费·可选字段；★不得放进 save.data.*）
    }, '存档已创建');
  } catch (error) {
    Logger.error('创建存档失败:', error);
    ResponseUtil.error(res, '创建失败', 500);
  }
});

/**
 * @GET /api/user/saves/:id
 * 获取存档详情
 */
router.get('/:id', async (req, res) => {
  try {
    const userId = req.userId;
    // ★BUG-20261109-DELETED-SAVE（#23·雷实测「删了还能读到」）：软删档详情默认 404；
    //   只有显式 ?includeDeleted=true（回收站查看）才放行——此前详情口不过滤 isDeleted ⇒
    //   列表虽已滤，但按 id 直读 / 前端 localStorage 旧 saveId 仍能载入已删档。
    const includeDeleted = req.query.includeDeleted === 'true';
    const detailQuery = { _id: req.params.id, userId };
    if (!includeDeleted) detailQuery.isDeleted = { $ne: true };
    const save = await UserSave.findOne(detailQuery);
    
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    
    ResponseUtil.success(res, save);
  } catch (error) {
    Logger.error('获取存档详情失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @PUT /api/user/saves/:id
 * 更新存档
 */
router.put('/:id', async (req, res) => {
  try {
    const userId = req.userId;
    const { name, description, data, isPinned } = req.body;
    
    const updateData = {};
    if (name !== undefined) updateData.name = name;
    if (description !== undefined) updateData.description = description;
    if (data !== undefined) {
      // 2026-08-09 契约暗卫修复：全量替换 data 会抹掉服务端侧容器字段
      // （orchestration 导演编排账本等，前端 state 缓存不含或为旧形态）。
      // 改为与库中现有 data 浅合并——前端覆盖自己管理的字段，服务端字段保留。
      const existing = await UserSave.findById(req.params.id).lean();
      // ★R-7（D 批）：**服务端剔除**客户端回传的 `orchestration` —— 存档编辑写口是 data 级浅合并，
      //   若允许回传，客户端副本可整账替换 ⇒ E4「journeys 只有一处定向写口」只在 UI 路径成立。
      //   今日前端 0 引用（P1 实测）⇒ 属预防性加固；剔除而非报错（保持 PUT 兼容旧前端）。
      const clientData = { ...(data || {}) };
      delete clientData.orchestration;
      // ★TD-20261111-CHARACTERCARD-D4b（2026-11-11·雷「按建议」）：**剥掉**客户端回传的
      //   `data.userCharacter` —— data 级浅合并会整容器替换存档副本（漏送键=抹掉）。
      //   副本唯一合法写口 = 开档快照（POST /user/saves）与角色卡存档分支
      //   （PUT /user/character-card?saveId）；通用存档 PUT 只保留库中现值。
      //   今日前端 **1 处在役**回传（P3 实测：菜单「快速保存」menu-panel.js:254 发
      //   `{data: state.save.data}`，state.save 是完整档 ⇒ 每次都带 userCharacter；
      //   saveManager.updateSave 仅送 name/isPinned）⇒ 本守卫是**在役修复**，不是纯预防。
      const userCharacterGuard = stripClientUserCharacter(clientData);
      if (userCharacterGuard.stripped) {
        Logger.warn('[存档更新] 客户端提交的 data.userCharacter 已忽略（副本唯一写口=开档快照/角色卡接口）', {
          saveId: req.params.id
        });
      }
      updateData.data = { ...(existing?.data || {}), ...userCharacterGuard.data };
      // ★P3b（2026-11-13 · DESIGN §七 / P1 D-3 / P3 E-1）：`data.opening` 是档级账本
      //   （instanceId/beads/startSceneId/playedAt/factsInjectedAt），data 级浅合并会**整对象替换**（N2 同族）。
      //   ★P3 反核实证：原守卫「对象即全并」会让客户端改写 instanceId / opening 置 null/字符串 ⇒ 越权面。
      //   ⇒ 收窄为**白名单：只有 `playedAt` 是前端合法写键**；其余键一律保留库内值；
      //     非对象/非字符串 incoming 一律忽略（不覆盖账本）。
      if (Object.prototype.hasOwnProperty.call(userCharacterGuard.data, 'opening')) {
        const prevOpening = (existing && existing.data && existing.data.opening) || {};
        const hasLedger = prevOpening && Object.prototype.hasOwnProperty.call(prevOpening, 'instanceId');
        const incomingOpening = userCharacterGuard.data.opening;
        if (hasLedger) {
          const nextOpening = { ...prevOpening };
          if (incomingOpening && typeof incomingOpening === 'object' && !Array.isArray(incomingOpening)
            && incomingOpening.playedAt !== undefined) {
            nextOpening.playedAt = incomingOpening.playedAt;
          }
          updateData.data.opening = nextOpening;
        } else {
          // ★P3 定向复验残余：旧档（库内无账本）客户端回包带 opening 键 ⇒ 不生成"半账本"（无 instanceId）
          delete updateData.data.opening;
        }
      }
      // 皇极V2-P2 防御件（71 清单 §八修正①·回填法）：快照写者唯一=开档流程（PLAN 甲线）——
      // 客户端回声强制回填库中现值，防全量回包回写 stale 快照/旧版本号旁路写口纪律。
      // （不用 delete 法：data 为嵌入式子 Schema，键缺失会落回 schema default——worldVersion 归 0/快照丢失。）
      updateData.data.worldSnapshot = existing?.data?.worldSnapshot;
      updateData.data.worldVersion = existing?.data?.worldVersion ?? 0;
      updateData['stats.updatedAt'] = new Date();

      // ── ★TD-PLAYERGUARD P2-5（2026-09-11 小地道）：玩家侧命盘把门（**存档编辑写口**·写口 #6）──
      //   `data` 级**浅合并**会**整体替换** `userCharacter`（P0 实测连带把 `relationshipTags` 抹成
      //   `undefined` = 缺口 N2·**本批只登记不修**）⇒ 只要本次 `data.userCharacter` 有提交，
      //   它的命盘就是**客户端可完全控**的 ⇒ 必须在 `findOneAndUpdate` **之前**把门。
      //   ★只在本次确实提交了 `data.userCharacter` 时把门：否则会对"本路不涉及角色卡"的存档
      //     （如仅改 `name`/`isPinned`）无条件重算命盘（越权改写·越出本批范围）。
      //   ★`updateData.data.userCharacter` 是**普通对象**（非 mongoose 文档·`findOneAndUpdate` 无文档追踪）
      //     ⇒ 把门的"键级原地写"直接落在该对象上，随 update 一并落库。
      //   ★绝不 400：本模块**不含** `checkBirthYear`（真库 10 份档 `year=1`·红线 1）。
      if (!userCharacterGuard.stripped && data && data.userCharacter !== undefined && updateData.data.userCharacter) {
        require('../services/userMingPanGuard')
          .applyUserMingPanAuthority(updateData.data.userCharacter, { where: '存档编辑' });
      }
    }
    if (isPinned !== undefined) updateData.isPinned = isPinned;
    
    const save = await UserSave.findOneAndUpdate(
      { _id: req.params.id, userId },
      updateData,
      { new: true }
    );
    
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    
    ResponseUtil.success(res, {
      _id: save._id,
      name: save.name,
      description: save.description,
      gameId: save.gameId,
      isPinned: save.isPinned,
      isAutoSave: save.isAutoSave,
      stats: save.stats,
      updatedAt: save.updatedAt
    }, '存档已更新');
  } catch (error) {
    Logger.error('更新存档失败:', error);
    ResponseUtil.error(res, '更新失败', 500);
  }
});

/**
 * 【TD-20260914-OPENING-BLOCKER E 批 · 离昭 D10】删档级联面：
 * 硬删除时按本档 saveId 一并清除的集合（只读实测·带 saveId 字段的现役集合）。
 * 软删除（回收站）**不级联**——档可恢复，珠/对话/快照是它恢复的一部分。
 * ★永不触碰 __template__（模板层 saveId 不属任何 user，天然不可达）。
 * ★2026-09-30（TD-20260930-CASCADE2）：**常量的单一出处已上移**到 `cascadeRotateAutoSave` 之前
 *   （`const CASCADE_COLLECTIONS`·轮转与硬删**共用同一份名单**）——本处不再另立名单。
 */

/**
 * @DELETE /api/user/saves/:id
 * 删除存档
 * 默认硬删除（档 + 级联清除珠子/对话/日程/快照，不可恢复）；?soft=true 时执行软删除，供撤销恢复
 * ★硬删除须显式二次确认 ?confirm=true（雷 2026-09-14 定案：软删保护数据，硬删不冲突但须再次确认）
 */
router.delete('/:id', async (req, res) => {
  try {
    const userId = req.userId;
    const soft = req.query.soft === 'true';

    if (soft) {
      const save = await UserSave.findOneAndUpdate(
        { _id: req.params.id, userId },
        { isDeleted: true, deletedAt: new Date() },
        { new: true }
      );
      if (!save) {
        return ResponseUtil.error(res, '存档不存在', 404);
      }
      return ResponseUtil.success(res, {
        _id: save._id,
        name: save.name,
        isDeleted: save.isDeleted,
        deletedAt: save.deletedAt
      }, '存档已移至回收站');
    }

    if (req.query.confirm !== 'true') {
      return ResponseUtil.error(res, '硬删除将一并清除该存档的珠子/对话/日程/快照（不可恢复）。确认请附 ?confirm=true；移入回收站请用 ?soft=true', 400);
    }

    const save = await UserSave.findOneAndDelete({ _id: req.params.id, userId });
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }

    // 级联清除：仅按本档 saveId（userId 归属已在 findOneAndDelete 校验）
    const cascadeCounts = {};
    let totalPurged = 0;
    const db = mongoose.connection.db;
    if (db) {
      for (const coll of CASCADE_COLLECTIONS) {
        const r = await db.collection(coll).deleteMany({ saveId: String(save._id) });
        cascadeCounts[coll] = r.deletedCount;
        totalPurged += r.deletedCount;
      }
      // 已确认清除 ⇒ 备份立即重新基线（防骤降闸锁死 + 防 restoreAllIfEmpty 复活旧数据）
      for (const coll of CASCADE_COLLECTIONS) {
        if (cascadeCounts[coll] > 0) {
          await BackupService.confirmPurge(coll, {
            operator: `user:${userId}`,
            reason: `删档级联 ${save._id}《${save.name}》`,
            purgedCount: cascadeCounts[coll]
          });
        }
      }
    }
    Logger.info(`[CascadeDelete] 存档 ${save._id}《${save.name}》已硬删，级联清除 ${totalPurged} 条：${JSON.stringify(cascadeCounts)}`);
    ResponseUtil.success(res, { _id: save._id, name: save.name, cascaded: cascadeCounts, totalPurged }, '存档及其数据已删除');
  } catch (error) {
    Logger.error('删除存档失败:', error);
    ResponseUtil.error(res, '删除失败', 500);
  }
});

/**
 * @POST /api/user/saves/:id/restore
 * 恢复已软删除的存档
 */
router.post('/:id/restore', async (req, res) => {
  try {
    const userId = req.userId;
    const save = await UserSave.findOneAndUpdate(
      { _id: req.params.id, userId, isDeleted: true },
      { isDeleted: false, deletedAt: null },
      { new: true }
    );
    if (!save) {
      return ResponseUtil.error(res, '存档不存在或未被删除', 404);
    }
    ResponseUtil.success(res, {
      _id: save._id,
      name: save.name,
      isDeleted: save.isDeleted
    }, '存档已恢复');
  } catch (error) {
    Logger.error('恢复存档失败:', error);
    ResponseUtil.error(res, '恢复失败', 500);
  }
});

/**
 * @POST /api/user/saves/:id/duplicate
 * 复制存档
 */
router.post('/:id/duplicate', async (req, res) => {
  try {
    const userId = req.userId;
    const originalSave = await UserSave.findOne({ _id: req.params.id, userId, isDeleted: { $ne: true } });
    
    if (!originalSave) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    
    // 检查存档数量限制
    const allSaves = await UserSave.find({ userId });
    if (allSaves.length >= 50) {
      return ResponseUtil.error(res, '存档数量已达上限(50个)', 400);
    }
    
    const newSave = await UserSave.create({
      userId,
      name: `${originalSave.name} (复制)`,
      description: originalSave.description,
      gameId: originalSave.gameId,
      data: originalSave.data,
      isAutoSave: false,
      stats: {
        createdAt: new Date(),
        updatedAt: new Date()
      }
    });
    
    ResponseUtil.success(res, {
      _id: newSave._id,
      name: newSave.name,
      description: newSave.description,
      gameId: newSave.gameId,
      isAutoSave: newSave.isAutoSave,
      stats: newSave.stats,
      createdAt: newSave.createdAt
    }, '存档已复制');
  } catch (error) {
    Logger.error('复制存档失败:', error);
    ResponseUtil.error(res, '复制失败', 500);
  }
});

/**
 * @GET /api/user/saves/:id/world-state
 * 获取存档时空状态
 */
router.get('/:id/world-state', async (req, res) => {
  try {
    const userId = req.userId;
    const save = await UserSave.findOne({ _id: req.params.id, userId, isDeleted: { $ne: true } });
    
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    
    let worldState = save.data?.worldState || {};
    
    // 如果 worldState 中没有 gameTime，尝试从日历配置初始化
    if (!worldState.gameTime) {
      try {
        const TimeEngine = require('../services/timeEngine');
        
        const calendar = await TimeEngine.getCalendar(save.gameId);
        const initialTime = calendar?.startTime || { year: 1, month: 1, day: 1, hour: 0, elapsedHours: 0 };
        
        let startLocation = worldState.currentLocation || '';
        if (!startLocation && save.gameId) {
          // 出生场景回退（优先级同建档路径 · ★**唯一入口**：`services/startSceneResolver`）
          //   ★本支**不传** startSceneId（补档路径没有"玩家自选"这一段——与原实现逐字一致）
          //   ★本支**不记日志**（原实现亦无）⇒ 日志逐字不变
          const resolved = await require('../services/startSceneResolver').resolveStartScene(save.gameId);
          if (resolved.scene) {
            startLocation = resolved.scene.sceneId;
          }
        }
        
        worldState = {
          gameTime: initialTime,
          currentLocation: startLocation,
          weather: worldState.weather || '',
          currentWeather: worldState.currentWeather || '',
          triggeredMainEvents: worldState.triggeredMainEvents || [],
          locationHistory: startLocation ? [{
            sceneId: startLocation,
            arrivalTime: 0,
            departureTime: null
          }] : []
        };

        // P2-3: 根据当前时空推导天气，避免 weather 为空
        try {
          const currentMonth = initialTime.month || 1;
          const currentDay = initialTime.day || 1;
          const currentHour = initialTime.hour || 0;
          const celestialGameTime = {
            currentWeather: worldState.currentWeather || 'CLEAR',
            season: currentMonth <= 3 ? '春' : currentMonth <= 6 ? '夏' : currentMonth <= 9 ? '秋' : '冬',
            hourIndex: currentHour,
            day: currentDay,
            month: currentMonth,
            lunarDay: currentDay
          };
          const currentCelestial = celestialEngine.deriveCurrentCelestial(
            celestialGameTime,
            startLocation ? [startLocation] : ['九州'],
            []
          );
          const dayLayer = currentCelestial?.layers?.day || {};
          worldState.weather = dayLayer.weather || worldState.weather || '';
          worldState.currentWeather = dayLayer.weatherCode || worldState.currentWeather || '';
        } catch (celestialErr) {
          Logger.warn('[world-state] 推导天气失败:', celestialErr.message);
        }
        
        // 同步保存初始化的 worldState 到存档
        const updatedData = { ...save.data, worldState };
        await UserSave.findOneAndUpdate(
          { _id: req.params.id, userId },
          { data: updatedData, 'stats.updatedAt': new Date() }
        );
        
        Logger.info('[world-state] 已从日历配置初始化并保存 worldState');
      } catch (e) {
        Logger.warn('[world-state] 初始化 worldState 失败:', e.message);
      }
    }
    
    ResponseUtil.success(res, {
      gameTime: worldState.gameTime || null,
      currentLocation: worldState.currentLocation || '',
      weather: worldState.weather || '',
      currentWeather: worldState.currentWeather || '',
      triggeredMainEvents: worldState.triggeredMainEvents || []
    });
  } catch (error) {
    Logger.error('获取时空状态失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @GET /api/user/saves/:id/map-state
 * 地图窗口精简状态（糖层路由，零新存储，内部转发 world-state）
 * 供地图窗口顶部信息栏和当前位置高亮使用
 */
router.get('/:id/map-state', async (req, res) => {
  try {
    const userId = req.userId;
    const save = await UserSave.findOne({ _id: req.params.id, userId, isDeleted: { $ne: true } });
    
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    
    const ws = save.data?.worldState || {};
    ResponseUtil.success(res, {
      currentSceneId: ws.currentLocation || '',
      worldTime: ws.gameTime || null,
      weather: ws.weather || '',
      celestial: ws.celestial || null
    });
  } catch (error) {
    Logger.error('获取地图状态失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * ★★DLGLOCK L-1/L-2（`TD-20261214-DLGLOCK` §一 · 乙案锁）：**对话展开中锁住移动/推时的唯一前置闸**。
 *
 * 【为什么】（`INV-20261214-DLG-MOVETIME` §〇·§三）`/move`、`/time` 原先走「先偷偷自动封珠再干自己的事」，
 *   与 INV-1（一辰一展开态）两套标准；且封珠那 1 辰被路由自己的 advance 覆盖（真机双证）、
 *   收束轮/去留/幕间/前端告知全缺位。令（雷 2026-12-14 定音）：**③ 自动封珠退役**，改为「锁 + 结束并前往」。
 *   ⇒ `/open` 早有同一道门（409 `DIALOGUE_OPEN_EXISTS`），本闸只是把 `/move` `/time` 接进**同一条门**
 *   （复用既有 code，**不新造错误码**）。
 *
 * 【判据】`DialogueBeadService.hasOpenDialogue(gameId, saveId)` —— **既有单读口**（内部
 *   `findOpenDialogueBeads`：`eventType:'dialogue'` 且 `phase != closed`，与 `/open` 的
 *   `crossDomainGuard` C-1 **同源**）。不裸查 `phase==='open'`（会命中 12 万颗默认 open 的非对话珠）。
 *
 * 【fail-open（令 §三 LK-7）】查询失败 ⇒ **放行 + 探针**（`对话中锁-闸 结果=fail-open`）。
 *   与 `sealLock.js:19`「锁是体验闸，不是主链」同纪律：宁可不挡一次，也不因读库故障把玩家卡死
 *   （`userSaves.heartbeat` 这类无 dialogueBeadService/ChronicleV2 桩的套件也靠这条保持绿）。
 *
 * 【位次】各入口都在「所有权读之后、任何副作用之前」调用：
 *   `/move` 在 `SealLock` 之后（有 sealing 锁时优先回 `seal_pending`，P2B 锚 A3 保持绿）；
 *   `/time` 在补上的 `SealLock` 之后。
 *
 * @param {{entry:'move'|'time', gameId:string|null, saveId:string}} p
 * @returns {Promise<{ok:boolean, code?:string, message?:string}>}
 */
async function assertNoOpenDialogueForMoveTime({ entry, gameId, saveId } = {}) {
  const tail = String(saveId || '').slice(-8);
  try {
    const DialogueBeadService = require('../services/dialogueBeadService');
    const open = await DialogueBeadService.hasOpenDialogue(gameId, saveId);
    if (!open) return { ok: true };
    try {
      probe('对话中锁-闸', `入口=${entry} 结果=拒 档=${tail}`);
    } catch (_) { /* 埋点静默 */ }
    return {
      ok: false,
      code: 'DIALOGUE_OPEN_EXISTS',   // ★复用既有 code（不新造；`/open` 同值）
      message: '对话中无法移动/推时，请先结束对话'
    };
  } catch (e) {
    // ★fail-open：读失败放行（锁是体验闸，不是主链）+ 留痕
    Logger.warn(`[UserSaves] /${entry} 对话中锁闸查询失败（fail-open 放行）:`, e && e.message);
    try {
      probe('对话中锁-闸', `入口=${entry} 结果=fail-open 原因=${String((e && e.message) || '').slice(0, 80)} 档=${tail}`);
    } catch (_) { /* 埋点静默 */ }
    return { ok: true };
  }
}

/**
 * @POST /api/user/saves/:id/move
 * 场景移动
 *
 * P1-11: UserSave 更新与 move 珠子写入使用 MongoDB 事务包裹，
 *        确保核心移动操作的原子性。EvolutionEngine / 日凝练保持非阻塞。
 */
router.post('/:id/move', async (req, res) => {
  try {
    const userId = req.userId;
    const { targetSceneId } = req.body;
    
    if (!targetSceneId) {
      return ResponseUtil.error(res, '需要 targetSceneId', 400);
    }
    
    const { Scene } = require('../models');
    const TimeEngine = require('../services/timeEngine');
    const chronicleService = require('../services/chronicleService');

    // 目标场景校验（在事务外，避免不必要的事务开销）
    const targetScene = await Scene.findOne({ sceneId: targetSceneId });
    if (!targetScene) {
      return ResponseUtil.error(res, '目标场景不存在', 404);
    }

    // ★★D1（TD-20260916-COMPANION-FIX 终核·P3）：**`/move` 是玩家移动的「主路径」**
    //   （前端 `panels.js` 的 `saveApi.move` ⇒ 点相邻场景走的就是它）—— 原先只有 `/invite` 与
    //   `/respond` 接了 `releaseIfNoInteraction` ⇒ 雷的原话「**不打招呼直接离开 ⇒ 她回日程**」
    //   在**主路径上不成立**（位移可无限期残留·违令 S1④）。此处**同一解除判定**接进主路径。
    //   · 语义：进入新场景时，**本辰内与她无互动** ⇒ 解除位移（回归自己的日程）；有互动 ⇒ 续行。
    //   · 编程错误不吞：`releaseIfNoInteraction` 内部对编程错误**抛**（见该模块 `isProgrammingError`）。
    // ★★D12（PRESENCE-UNIFY S4·上批残余）：上轮把这段接在了**路由早期**（`Scene.findOne` 目标场景校验**之前**）
    //   ⇒ 两处误判：① 目标场景不存在（404·**移动根本没发生**）也会先解除位移；
    //     ② **无 `from === to` 守卫** ⇒ 移到**同一**场景（不是"离开"）也解除。
    //   ⇒ 现：**挪到目标场景校验之后**，且**仅当 `currentLocation` 存在且 ≠ 目标场景**时才判定解除
    //     （同场景移动 ⇒ 不解除；存档无 `currentLocation`（开档首移）⇒ 无"离开"可言 ⇒ 不解除）。
    // ★★E4（PRESENCE-UNIFY 终核·P3）：**读档必须带 `userId`**（与 D12 同族·**所有权先于副作用**）——
    //   旧实现用 `UserSave.findById(req.params.id)`（**不带 userId**）读档 ⇒
    //     ① 对他人的存档也会触发"解除判定"这一**写副作用**（越权写）；
    //     ② 自己的档与"不存在的档"在这里不可分（都当 `from=''`）⇒ 判定依据可疑。
    //   ⇒ 现：**先**用 `{ _id, userId }` 做所有权校验（查不到 ⇒ 404 `存档不存在`，与事务内文案同源），
    //     **再**在同一份带 `userId` 的读档上取 `fromSceneId` ⇒ 「谁的档、从哪来、要不要解除」一处认定。
    let moveWriteGuard = null;
    try {
      moveWriteGuard = await UserSave.findOne({ _id: req.params.id, userId, isDeleted: { $ne: true } })
        // ★P2B：多取 sealing 一格 ⇒ 下方封珠锁检查复用本快照（零二次查库）
        .select('gameId data.worldState.gameTime data.worldState.currentLocation data.worldState.sealing').lean();
    } catch (e) {
      // 读失败分两类（与 `isProgrammingError` 同口径）：编程错误**必抛**（不当"存档不存在"静默）
      const PositionAuthority = require('../services/characterPositionAuthority');
      if (typeof PositionAuthority.isProgrammingError === 'function' && PositionAuthority.isProgrammingError(e)) {
        Logger.error('[UserSaves] /move 所有权/位置读取编程错（不当降级·必抛）:', e && e.message);
        throw e;
      }
      Logger.warn('[UserSaves] /move 所有权/位置读取失败:', e && e.message);
    }
    if (!moveWriteGuard) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }

    // ★★DIALOGSEAL-P2B（令 §一-6 · 检查点③·移动场景入口）：封珠等待期中不许移动。
    //   · 位次：所有权读之后、**任何副作用之前**（releaseIfNoInteraction / 事务 / 推进辰 / 移动自动封珠）；
    //   · 复用上面已读快照（moveWriteGuard，多取了 `data.worldState.sealing` 一格）⇒ 零二次查库；
    //   · 回包：**保持本路既有错误结构**（ResponseUtil.error ⇒ errors 对象）+ **同 code**
    //     `seal_pending`（令 §二-②「移动入口若返回结构不同，保持其既有错误结构 + 同 code」）。
    {
      const sealGate = await SealLock.assertNoSeal({ saveId: req.params.id, saveDoc: moveWriteGuard });
      if (!sealGate.ok) {
        return ResponseUtil.error(res, sealGate.message, 409, {
          code: sealGate.code,
          sealing: sealGate.sealing
        });
      }
    }
    // ★★DLGLOCK L-1（TD-20261214-DLGLOCK §一 · 乙案锁·移动入口）：对话展开中 ⇒ **拒绝移动**。
    //   · 位次：SealLock 之后（封珠等待期优先 `seal_pending`，P2B 锚 A3 位次不变）、
    //     `releaseIfNoInteraction` / 事务 / 推进辰 / 写位置 **任何副作用之前**；
    //   · 回包：本路**既有错误结构**（`ResponseUtil.error` ⇒ `errors`）+ 复用 code
    //     `DIALOGUE_OPEN_EXISTS`（不新造）；前端 `api.js:67-75` 已统一读 `error.code`；
    //   · fail-open：判据/查询失败 ⇒ 放行 + 探针（见 `assertNoOpenDialogueForMoveTime`）。
    //   ★③「移动自动封珠」已退役（原 :1239-1256 块删除）——不再替玩家偷偷封珠。
    {
      const dlgGate = await assertNoOpenDialogueForMoveTime({
        entry: 'move', gameId: moveWriteGuard.gameId || null, saveId: String(req.params.id)
      });
      if (!dlgGate.ok) {
        return ResponseUtil.error(res, dlgGate.message, 409, { code: dlgGate.code });
      }
    }
    // ★★D-6（TD-20261026-D6 · 雷 2026-10-26 定音；P1.5 2026-10-27 四裁改判据）。
    //   域 = depth<=3（大荒/九丘/丘），不是位置、不能作为移动目标；
    //   地点 = depth>=4（所有 d4 城/村/关 + d5 设施/建筑 + d6 房间）。
    //   判据单口 = SceneTopologyService.assertPlaceTarget（P1.5：`depth>=4`）。
    //   ★闸位：在 `releaseIfNoInteraction` 等任何副作用之前；失败 ⇒ 400，不写位置/不建珠/不推进时间。
    //   ★check-error（读库失败）⇒ 503（证件不可读时 fail-closed，不赌）。
    {
      const SceneTopologyService = require('../services/sceneTopologyService');
      const placeCheck = (typeof SceneTopologyService.assertPlaceTarget === 'function')
        ? await SceneTopologyService.assertPlaceTarget({
          gameId: moveWriteGuard.gameId || targetScene.gameId || null,
          sceneId: targetSceneId
        })
        : { ok: true, reason: 'place', sceneName: '' };   // 测试桩缺方法 ⇒ 跳过（生产恒有）
      if (!placeCheck.ok) {
        try {
          const { probe } = require('../utils/probeLogger');
          probe('D6-去向-拒绝', `入口=move 档=${String(req.params.id).slice(-8)} 目标=${targetSceneId}`
            + ` 名称=${placeCheck.sceneName || '-'} 原因=${placeCheck.reason}`);
        } catch (_) { /* 埋点静默 */ }
        if (placeCheck.reason === 'check-error') {
          return ResponseUtil.error(res, '目标地点校验失败，请稍后重试', 503);
        }
        return ResponseUtil.error(res, '目标不是可站立的地点（“域”不能作为移动目标，请选择域内具体地点）', 400, {
          code: 'TARGET_NOT_PLACE',
          reason: placeCheck.reason
        });
      }
    }
    let releasedByMove = 0;   // ★M21：/move 自身释放的随行数（日志用；releaseIfNoInteraction 自己 $unset）
    const fromSceneId = moveWriteGuard.data?.worldState?.currentLocation || '';
    if (fromSceneId && fromSceneId !== targetSceneId) {
      try {
        const PositionAuthority = require('../services/characterPositionAuthority');
        const rel = await PositionAuthority.releaseIfNoInteraction({
          saveId: req.params.id, gameTime: moveWriteGuard.data?.worldState?.gameTime || null
        });
        releasedByMove = Array.isArray(rel?.released) ? rel.released.length : 0;
      } catch (e) {
        Logger.warn('[UserSaves] /move 随行解除判定失败（不阻断移动）:', e.message);
      }
    }

    // 核心移动操作：查询存档 → 推进时间 → 更新存档 → 记录 move 珠子
    // 使用事务保证原子性；单机 MongoDB 会自动降级为普通执行
    const moveResult = await withTransaction(async (session) => {
      const save = await UserSave.findOne({ _id: req.params.id, userId, isDeleted: { $ne: true } }).session(session);
      if (!save) {
        const err = new Error('存档不存在');
        err.statusCode = 404;
        throw err;
      }

      const worldState = save.data.worldState || {};
      const currentLocation = worldState.currentLocation || '';
      let timeCost = TimeEngine.getTimeCost('move');
      let transitionText = '';

      // 如果是相邻场景，使用 TimeEngine 统一查询移动耗时
      if (currentLocation) {
        const moveCost = await TimeEngine.getMoveTimeCost(currentLocation, targetSceneId, save.gameId);
        timeCost = moveCost;

        // transitionText 仍需要读取相邻场景配置（不属于 timeEngine 职责）
        const adj = targetScene.adjacentScenes?.find(a => a.sceneId === currentLocation);
        if (adj) {
          transitionText = adj.transitionText || '';
        }
      }

      // ★★DLGLOCK L-1（TD-20261214-DLGLOCK §一 · 雷 2026-12-14 定音）：**③「移动自动封珠」退役**。
      //   原 TD-QIANLONG-YAOFACE-Q2 块（hasOpenDialogue ⇒ closeReason:'natural' 偷偷封珠）**已删除**：
      //   病（INV-20261214-DLG-MOVETIME §1.5 真机双证）：封珠内部推进的那 1 辰被本路由随后的
      //   `TimeEngine.advance` 用**封珠前旧档**覆盖（封珠的辰被吞），且绕过收束轮/去留决断/幕间时效，
      //   前端完全不知情。⇒ 现在改为**前置闸**（上方 `assertNoOpenDialogueForMoveTime`，409
      //   `DIALOGUE_OPEN_EXISTS`），玩家想走 ⇒ 前端「结束并前往」先走手动收束轮再移动。
      //   ★不许在这里恢复任何"静默封珠"（令 §五 不做项）。

      // 推进时间
      const oldGameTime = { ...(worldState.gameTime || {}) };

      // TD-20260703-01: TimeEngine 依赖 saveData 上的 gameId / saveId
      const saveData = save.data;
      saveData.gameId = save.gameId;
      saveData.saveId = save._id.toString();

      const { gameTime, crossedHours, heartbeatEvents } = await TimeEngine.advance(saveData, timeCost, { registerSnapshot: true });

      // ACT-D: 世界事件自动回写日程（非阻塞）
      try {
        const WorldEventScheduleWriteback = require('../services/worldEventScheduleWriteback');
        await WorldEventScheduleWriteback.apply(heartbeatEvents || [], save.gameId, save._id.toString());
      } catch (writebackErr) {
        Logger.warn('[WorldEventScheduleWriteback] 非阻塞失败:', writebackErr.message);
      }

      // 更新位置历史
      const locationHistory = worldState.locationHistory || [];
      if (currentLocation) {
        const lastEntry = locationHistory[locationHistory.length - 1];
        if (lastEntry && !lastEntry.departureTime) {
          lastEntry.departureTime = gameTime.elapsedHours;
        }
      }
      locationHistory.push({
        sceneId: targetSceneId,
        arrivalTime: gameTime.elapsedHours,
        departureTime: null
      });

      // 更新存档（在事务内）
      // ★M21 G-1（2026-11-05 · 雷「先把正在流血的补一下」）：**不再整档写 data**。
      //   核1/2：advance 自持久 worldState 7 叶；closeDialogue 自落库 orchestration/worldState；
      //   路由自身**只改** worldState.currentLocation + locationHistory（gameTime 由 advance 写）。
      //   ⇒ 只精确 $set 这两格 + stats.updatedAt；其余 11 键一律不写（原样回写 = 回滚器）。
      const moveSet = {
        'data.worldState.currentLocation': targetSceneId,
        'data.worldState.locationHistory': locationHistory,
        'stats.updatedAt': new Date()
      };
      const moveWriteRes = await UserSave.updateOne(
        { _id: req.params.id, userId },
        { $set: moveSet },
        { session }
      );
      if (!moveWriteRes || !moveWriteRes.matchedCount) {
        Logger.warn(`[Move] 精确写未命中档 档=${String(req.params.id).slice(-8)} 键=${Object.keys(moveSet).join(',')}`);
      }
      Logger.info(`[Move] 精确写 gameTime=${gameTime.year}-${gameTime.month}-${gameTime.day}-${gameTime.hour} 键=${Object.keys(moveSet).join(',')} released=${releasedByMove} 命中=${moveWriteRes?.matchedCount ?? 0} 改=${moveWriteRes?.modifiedCount ?? 0}`);

      // ═══ Chronicle V2: 记录场景移动（在事务内）═══
      // GW-013 工序4/消费暗卫：summary 用展示名（拼音 sceneId 永不进珠）
      const { year, month, day, hour } = gameTime;
      // ══════════════════════════════════════════════════════════════════════
      // ★★P5-甲-B（2026-11-02 · 雷定音「走B」）：`/move` **接上既定路线** `recordMovement`
      //
      //   病（真机 P4/P5）：本路由原先只 `chronicleService.record` 一颗
      //     `eventType:'move'`、**不传 beadType ⇒ 吃 schema 默认 `'scene'`**、**无 `movementMeta`**、
      //     无 `sharedMovementBeadId` ⇒ 读侧 `getRecentMovementBead` 只认 `beadType:'movement'`
      //     ⇒ **取不到本次移动** ⇒ 只能翻历史同格旧珠 ⇒ 渲染成「你与银蕊刚刚一同从驿站来到销魂蚀骨楼」。
      //
      //   据（代码既定路线）：`movementBeadEngine.js:146-148` 逐字「三条生产路径（同行 / 观外 / **将来 /move**）」
      //     ⇒ `/move` 本就该走 `recordMovement`（珠自带 `beadType:'movement'` + `movementMeta` + 展示名 summary + 象）。
      //
      //   ★本改动的边界（令 §一 五条禁区自检）：
      //     · 不动 A0 五件套（不调 `openMovementBead`/`createCompanionMovement`，不产共享珠/角色珠）；
      //     · 不改落库形状（`recordMovement` 既有字段，零新增键）；
      //     · 一颗珠（与改前同数量，只是**形态**从 `scene` 归位到 `movement`）；
      //     · 事务内调用：显式传 `session`（本函数 `:130-140` 已为此留口，默认 null = 逐字等于改前）。
      //   ★已知代价（P1 量化·属设计预期）：凝练 `coreChain:68` / 召回 `recallByTimeWindow:193-217` /
      //     journey 索引会各**多一条** movement 记录 —— 这是"珠终于有了"的必然，非误伤。
      //   ★回滚：改用下方 `_legacy: true` 分支即回到改前行为（单开关·零数据迁移）。
      // ══════════════════════════════════════════════════════════════════════
      const MovementBeadEngine = require('../services/movementBeadEngine');
      let moveBeadRecorded = null;
      try {
        moveBeadRecorded = await MovementBeadEngine.recordMovement({
          gameId: save.gameId,
          saveId: save._id.toString(),
          playerId: userId,
          ownerType: 'player',
          ownerId: userId,
          fromScene: currentLocation,
          toScene: targetSceneId,
          entities: [{ id: userId, name: '玩家' }],
          gameTime: { year, month, day, hour },
          segments: [],
          isCondensed: false,
          movementState: null,   // 诚实：本入口暂不判象（象留空=不装象），另案补
          session
        });
        try {
          // ★P3 反核修正（2026-11-02）：原在此引用 `fromDisplayName`/`toDisplayName`（其声明随改前 record 一并删除）
          //   ⇒ 模板求值抛 ReferenceError 被下方空 catch 吞 ⇒ **探针恒静默（哑炮）**。
          //   改用珠自带 summary（`recordMovement` 已用展示名生成）⇒ 不再依赖已删声明，且信息量更足。
          const mvSummary = String((moveBeadRecorded && moveBeadRecorded.summary) || '').slice(0, 40);
          probe('移动珠-接线', `来源=/move 档=${String(save._id).slice(-8)} 形=${(moveBeadRecorded && moveBeadRecorded.beadType) || '-'} 珠=${String((moveBeadRecorded && (moveBeadRecorded.entryId || moveBeadRecorded._id)) || '-').slice(-12)} 述=${mvSummary}`);
        } catch (_) { /* 埋点静默 */ }
      } catch (beadErr) {
        // ★失败隔离（A0 同律）：珠写失败**不回滚移动本身**（移动已发生是事实），但要留证。
        try {
          probe('移动珠-接线', `来源=/move 档=${String(save._id).slice(-8)} 形=失败 写珠失败=${String(beadErr && beadErr.message).slice(0, 60)}`);
        } catch (_) { /* 埋点静默 */ }
        Logger.warn('[userSaves.move] 移动珠写入失败（移动本身照常返回·不阻塞）:', beadErr && beadErr.message);
      }
      // ══════════════════════════════════════════════════════════════════════
      // ★★P3 反核裁决（2026-11-02）：**取消原"回落 record"分支**。
      //   理由（P3 §2）：`recordMovement` 内部失败会以**同一 session** 落"存证珠"
      //     （`movementBeadEngine.js:258/:1963`）⇒ 若再回落写一颗 scene 珠 ⇒ **一程两珠（双写）**，
      //     且事务内异常回滚时存证珠也一并消失 ⇒ 「回落」并不能真正兜住，只会制造双写风险。
      //   取此割舍：**失败时 0 颗记录珠**（位置已更新·来路段缺失＝宁缺），异常路径可接受；
      //   改前是"总有 1 颗 scene 记录珠" ⇒ ★此为**异常路径**的行为差异，已登记（P2 回执 §六）。
      //   回滚口：把上方 `recordMovement(...)` 换回 `chronicleService.record(...)` 即回改前（零迁移）。
      // ══════════════════════════════════════════════════════════════════════
      // ══════════════════════════════════════════════════════════════════════
      return {
        save,
        currentLocation,
        gameTime,
        crossedHours,
        oldGameTime,
        timeCost,
        transitionText,
        heartbeatEvents
      };
    });

    const { save, currentLocation, gameTime, crossedHours, oldGameTime, timeCost, transitionText, heartbeatEvents } = moveResult;

    // ═══════════════════════════════════════════════════════════════════════
    // ★轴 A-1 探针 + 事务外影子构建（零落库）
    //   依据：`HANDOFF-20261018-TO-MAINLINE` §五 第 1 步（雷 2026-10-18：「B1 这个你的思路
    //   是对的。但我建议要写好备注和注释。」）
    //
    //   ── 为什么加（它要回答**三个数**，这三个数现在没人有）：
    //     ① 同行路径是否**真的**不经过 `/move`  —— 决定要不要"共享幂等闸"
    //     ② `from === to` 与双击/重试的**实际频次** —— 决定同场景闸 + `clientRequestId` 的必要性
    //     ③ 一次移动会产**几息** —— 它是「凝练链在混合日排除移动珠 / 纯移动日只取首颗」
    //        那个影响面的**分母**
    //
    //   ── ★它**不改变任何落库行为**（这是本件的硬边界）：
    //     · `probe(...)` 只追加一行到 `backend/logs/guanwai-probes.log`（**文件·非库**）；
    //     · 影子构建只调 `buildMovementMeta` **算一遍**，把结果记进日志；
    //       ★**不调 `recordMovement`、不写 `ChronicleV2`** ⇒ 珠数、珠内容、存档一字不变。
    //
    //   ── ★为什么放在事务**外**、且不 await：
    //     · `buildMovementMeta` 内部要 `SceneTopologyService.getPath`
    //       （会 `SceneModel.find` **整游戏场景表**）⇒ 放进 `withTransaction` 会拉长持锁；
    //     · fire-and-forget ⇒ 玩家的移动响应**不被拖慢**（本件是观测，不是功能）。
    //
    //   ── ★取证窗口与判读口径：
    //     · `[观外实测][轴A1-移动]` —— 每次 `/move` 一条；`同地=true` 即"空移"（应产"从 B 到 B"的珠）
    //     · `[观外实测][轴A1-影子]` —— 每次一条；`息数` = 若真产珠会有几息；`路径卦` = 珠上会写什么卦
    //     · 判读：①若**同行**之后仍出现 `[轴A1-移动]` ⇒ 同行路径确实没绕开 `/move`（→ 需要幂等闸）
    //             ②`同地=true` 的条数/总条数 = 空移实测率（→ 决定同场景闸）
    //             ③`息数` 的分布 = 凝练影响面的分母（→ 决定要不要改凝练链）
    //   ── ★取数完成后本段应整块删除或转为开关（它是脚手架，不是功能）
    // ═══════════════════════════════════════════════════════════════════════
    (() => {
      const samePlace = currentLocation === targetSceneId;
      try {
        probe('轴A1-移动', `from=${currentLocation || '-'} to=${targetSceneId} 同地=${samePlace} 辰=${gameTime?.hour ?? '-'} 耗时=${timeCost}`);
      } catch (_) { /* 探针失败绝不影响主业 */ }

      // 影子构建：★只算不写
      (async () => {
        try {
          const MovementBeadEngine = require('../services/movementBeadEngine');
          const shadow = await MovementBeadEngine.buildMovementMeta({
            fromScene: currentLocation || '',
            toScene: targetSceneId,
            entities: [{ id: String(userId) }],
            gameTime,
            segments: [],
            isCondensed: false,
            gameId: save.gameId
          });
          const segs = (shadow && shadow.finalSegments) || [];
          const mm = (shadow && shadow.movementMeta) || {};
          probe('轴A1-影子', `from=${currentLocation || '-'} to=${targetSceneId} 息数=${segs.length} 路径卦=${mm.pathHexagram || '-'} 参与=${Array.isArray(mm.participants) ? mm.participants.length : '-'}`);
        } catch (e) {
          probe('轴A1-影子', `from=${currentLocation || '-'} to=${targetSceneId} ★构建失败=${e.message}`);
        }
      })();
    })();

    // ═══ Chronicle V1.5: NPC 演化推演（移动时也触发，保持非阻塞）═══
    // SPRINT-32: 当前由玩家移动/推进时间触发（本处与 :894 时间推进路由）。
    // 世界自转时钟实现后，此调用移入 TimeEngine.tickWorldClock()（SPRINT-32-P2 接口已预留）
    try {
      const EvolutionEngine = require('../services/evolutionEngine');
      const oldTime = oldGameTime || gameTime;
      await EvolutionEngine.evolve(
        save.gameId,
        save._id.toString(),
        oldTime,
        gameTime,
        {
          worldEvents: heartbeatEvents || [],
          // GW-020（2026-08-19 雷实测抓获）：移动路由此前漏传 crossedDay——
          // 时间推进路由（:962）有 GW-D3 桥接，此处没有；移动跨午夜时 daysPassed=0 且
          // crossedDay=false → 演化整天被跳过（NPC 全日无辰珠），而日凝练照常触发。
          crossedDay: crossedHours.some(h => h.type === 'day')
        }
      );
    } catch (evolutionError) {
      Logger.warn('[EvolutionEngine] NPC 演化推演失败（非阻塞）:', evolutionError.message);
    }

    // ═══ 跨天触发日凝练 ═══
    const crossedDay = crossedHours.find(h => h.type === 'day');
    if (crossedDay) {
      try {
        const ChronicleService = require('../services/chronicleService');
        // FIX: 使用 advance() 前的旧时间（worldState.gameTime 已被 advance() 修改）
        // ★TD-20261115-WORLDCOND-FIX 件④：单旧日 → 日级 Range（多日跳跃补中间日·
        //   照邻位月 Range :1470-1474 同形带 fallback；单日跨越时行为与旧单发完全一致）
        await ChronicleService.triggerDayConsolidationRange(
          save.gameId, save._id.toString(),
          oldGameTime || gameTime, gameTime,
          userId
        );
      } catch (consolidationError) {
        Logger.warn('[Consolidation] 跨天日凝练触发失败（非阻塞）:', consolidationError.message);
      }
    }

    // ═══ 跨月触发月凝练（观外 P3，与推进时间路由同契约，R4 逐月）═══
    if (crossedHours.some(h => h.type === 'month')) {
      try {
        const ChronicleService = require('../services/chronicleService');
        await ChronicleService.triggerMonthConsolidationRange(
          save.gameId, save._id.toString(),
          oldGameTime || gameTime, gameTime,
          userId
        );
      } catch (monthError) {
        Logger.warn('[Consolidation] 跨月月凝练触发失败（非阻塞）:', monthError.message);
      }
    }

    // ═══ 跨年触发年凝练（GW-019 雷定音 2026-08-18：日→月→年都要补）═══
    if (crossedHours.some(h => h.type === 'year')) {
      try {
        const ChronicleService = require('../services/chronicleService');
        await ChronicleService.triggerYearConsolidationRange(
          save.gameId, save._id.toString(),
          oldGameTime || gameTime, gameTime,
          userId
        );
      } catch (yearError) {
        Logger.warn('[Consolidation] 跨年年凝练触发失败（非阻塞）:', yearError.message);
      }
    }

    // ── HJVP2.2 Y3 S45-氛围合成针（低频到站·一次移动一针·零噪音；shape=地利/天时/独占三态供实测对账，
    //    三字段全由原始数据直判、不经 getHourAtmosphere 返回值反推——mock/重构双稳）──
    //    M8 顺手归并：_cal 提取复用（原行内 await getCalendar 每移动多查一次历法，现仅查一次）；
    //    针与响应分离：try/catch 只护针（承 S43 先形），响应路径恒活，针侧异常时 _atm 优雅降级 ''
    let _atm = '';
    try {
      const _cal = await TimeEngine.getCalendar(save.gameId);
      _atm = TimeEngine.getHourAtmosphere(targetScene, gameTime.hour, _cal);
      probe('S45-氛围合成', `场景=${targetSceneId} 时辰=${gameTime.hour} 地利=${(targetScene.hourlyAtmosphere?.default || '').trim() ? '有' : '无'} 天时=${_cal?.timeUnits?.hour?.hours?.[gameTime.hour]?.atmosphere?.trim() ? '有' : '无'} 独占=${(() => { const ov = targetScene.hourlyAtmosphere?.override; if (!ov) return '否'; const v = ov.get ? ov.get(String(gameTime.hour)) : ov[String(gameTime.hour)]; return v ? 'override' : '否'; })()} 长=${_atm.length}`);
    } catch (_) { /* 埋点静默（probeLogger 内部亦静默，双保险承 S43 先形） */ }

    ResponseUtil.success(res, {
      success: true,
      from: currentLocation,
      to: targetSceneId,
      sceneName: targetScene.sceneName || targetSceneId,
      timeCost,
      newGameTime: gameTime,
      transitionText,
      arrivalAtmosphere: _atm,
      crossedHours,
      backgroundCG: targetScene.backgroundCG || null,
      heartbeatEvents: heartbeatEvents || []
    }, '移动完成');
  } catch (error) {
    Logger.error('场景移动失败:', error);
    const statusCode = error.statusCode || 500;
    const message = statusCode === 404 ? error.message : '移动失败';
    ResponseUtil.error(res, message, statusCode);
  }
});

/**
 * @PUT /api/user/saves/:id/time
 * 推进时间
 */
router.put('/:id/time', validateBody(userSaveSchemas.advanceTime), async (req, res) => {
  try {
    const userId = req.userId;
    const { advanceHours = 1 } = req.body;
    
    const save = await UserSave.findOne({ _id: req.params.id, userId, isDeleted: { $ne: true } });
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    
    // ★★DLGLOCK L-2（TD-20261214-DLGLOCK §一）：**`/time` 补 SealLock**（与 `/move` 同口径）。
    //   暗卫指出现状 `/time` 连锁都没有（`INV §三 #9`）：封珠请求在途（最坏 +8s）时仍能推辰，
    //   与封珠链并发写同一档（封珠链整块写 `data.worldState` 可能覆盖 `/time` 的 7 叶写）。
    //   · 位次：所有权读之后、对话闸/advance/`releaseIfNoInteraction` 等**任何副作用之前**；
    //   · 回包：本路既有错误结构（`ResponseUtil.error` ⇒ `errors`）+ 同 code `seal_pending`
    //     （不新造；与 `/move` 一致，前端 `api.js` 已统一读 `error.code`）；
    //   · `assertNoSeal` 内部读失败/无锁 ⇒ `ok:true`（fail-open，锁是体验闸不是主链）。
    {
      const sealGate = await SealLock.assertNoSeal({ saveId: String(req.params.id) });
      if (!sealGate.ok) {
        return ResponseUtil.error(res, sealGate.message, 409, {
          code: sealGate.code,
          sealing: sealGate.sealing
        });
      }
    }
    // ★★DLGLOCK L-1（乙案锁·推时入口）：对话展开中 ⇒ **拒绝推时**（409 `DIALOGUE_OPEN_EXISTS`）。
    //   位次：SealLock 之后、advance/随行解除/任何写之前；fail-open 同 `/move`（见 helper 注释）。
    {
      const dlgGate = await assertNoOpenDialogueForMoveTime({
        entry: 'time', gameId: save.gameId || null, saveId: String(req.params.id)
      });
      if (!dlgGate.ok) {
        return ResponseUtil.error(res, dlgGate.message, 409, { code: dlgGate.code });
      }
    }

    // ★★DLGLOCK L-1（TD-20261214-DLGLOCK §一 · 雷 2026-12-14 定音）：**③「推进时辰自动封珠」退役**。
    //   原 TD-QIANLONG-YAOFACE-Q2 块（hasOpenDialogue ⇒ closeReason:'natural' 偷偷封珠）**已删除**：
    //   同一颗自动封珠的辰也会被本路由 advance 用旧档覆盖（INV §1.5 真机样本），且无收束轮/
    //   V-19 去留决断（B 支永不生效）/无前端告知。⇒ 改前置闸（上方），推时在对话期冻结是铁律
    //   （`dialogueBeadService.js:24` / 会典 83:60「只有封珠才代表一辰过去」）。
    //   ★不许在这里恢复任何"静默封珠"（令 §五 不做项）。

    const TimeEngine = require('../services/timeEngine');
    const worldStateBefore = save.data.worldState || {};
    const oldGameTime = { ...(worldStateBefore.gameTime || {}) };

    // TD-20260703-01: TimeEngine 依赖 saveData 上的 gameId / saveId
    const saveData = save.data;
    saveData.gameId = save.gameId;
    saveData.saveId = save._id.toString();

    const { gameTime, crossedHours, heartbeatEvents } = await TimeEngine.advance(saveData, advanceHours, { registerSnapshot: true });

    // ACT-D: 世界事件自动回写日程（非阻塞）
    try {
      const WorldEventScheduleWriteback = require('../services/worldEventScheduleWriteback');
      await WorldEventScheduleWriteback.apply(heartbeatEvents || [], save.gameId, save._id.toString());
    } catch (writebackErr) {
      Logger.warn('[WorldEventScheduleWriteback] 非阻塞失败:', writebackErr.message);
    }

    // ★★A-18（2026-10-21 真机）：推进时辰也是「随行是否继续」的判定点。
    //   病：TimeEngine 已把 Character.runtimeState 按日程更新到新时辰（如野味轩），
    //   但 UserSave.runtimeState.characterStates 里上一段同行位移（长公主行辕）没有解除，
    //   scenes/characters 的 applyDisplacementToPresence 会把它当成“生效中位移” ⇒ movedOut
    //   ⇒ 场景 API 返回空/旧位，玩家看不到按日程到场的人（CG 不在）。
    //   修：用**推进后的 gameTime** 走唯一解除判定；releaseIfNoInteraction 已自己 $unset 落库（:421），
    //   M18-FIX2 起路由不再整档写 data，故内存 delete 已删（空转）；探针保留。
    let releasedByAdvance = [];
    try {
      const PositionAuthority = require('../services/characterPositionAuthority');
      const rel = await PositionAuthority.releaseIfNoInteraction({
        saveId: save._id.toString(),
        gameTime
      });
      releasedByAdvance = Array.isArray(rel?.released) ? rel.released : [];
      if (releasedByAdvance.length) {
        try {
          const { probe } = require('../utils/probeLogger');
          if (typeof probe === 'function') {
            probe('时间推进-随行解除', `档=${String(save._id).slice(-8)} 角色=${releasedByAdvance.join(',')} 新时辰=${gameTime?.hour}`);
          }
        } catch (_) { /* 探针不是业务 */ }
      }
    } catch (releaseErr) {
      Logger.warn('[AdvanceRoute] 时间推进随行解除失败（不阻断推进）:', releaseErr.message);
    }

    // ★M18-FIX2 G-2/G-4（2026-11-04 乙方案）：**不再整档写 data**（advance 已自持 worldState 叶子）；
    //   路由只写请求级元数据 stats.updatedAt。L-6 的 released 已由 PositionAuthority 自己 $unset 落库（:421），
    //   内存 delete 已删（空转）；releasedByAdvance 与探针保留（a18 锚）。
    Logger.info(`[Advance] 更新 stats.updatedAt 档=${String(req.params.id).slice(-8)} released=${releasedByAdvance.length}`);
    await UserSave.updateOne(
      { _id: req.params.id, userId },
      { $set: { 'stats.updatedAt': new Date() } }
    );

    // ═══ Chronicle V2: 记录时间推进 ═══
    try {
      const chronicleService = require('../services/chronicleService');
      const { year, month, day, hour } = gameTime;
      await chronicleService.record({
        gameId: save.gameId,
        saveId: save._id.toString(),
        layer: 1,
        layerType: 'hour',
        spacetime: { year, month, day, hour },
        ownerType: 'player',
        ownerId: userId,
        eventType: 'state_change',
        narrativeDensity: 'skeleton',
        summary: `时间推进 ${advanceHours} 时辰`,
        userId: userId
      });
    } catch (chronicleError) {
      Logger.warn('[ChronicleV2] 记录 time 失败（非阻塞）:', chronicleError.message);
    }

    // ═══ 跨天判定（GW-D3 桥接：演化与日凝练同源触发）═══
    const crossedDay = crossedHours.find(h => h.type === 'day');

    // ═══ WS-01 世界运转哨点：时间推进（可观测性，零 AI，单开 world-operation-sentinel.log）═══
    let evolveTriggered = false;
    try {
      const WorldOperationSentinel = require('../services/worldOperationSentinel');
      WorldOperationSentinel.logAdvance({
        saveId: save._id.toString(),
        gameId: save.gameId,
        advanceHours,
        newGameTime: gameTime,
        crossedHours,
        heartbeatEvents,
        evolveTriggered: !!crossedDay
      });
    } catch (sentinelErr) { /* 哨点失败不阻塞 */ }

    // ═══ Chronicle V1.5: NPC 演化推演 ═══
    try {
      const EvolutionEngine = require('../services/evolutionEngine');
      const oldTime = oldGameTime || gameTime;  // ACT-B Bug 1 修复：使用 advance 前保存的旧时间
      const evolveResult = await EvolutionEngine.evolve(
        save.gameId,
        save._id.toString(),
        oldTime,
        gameTime,
        {
          worldEvents: heartbeatEvents || [],  // ACT-B：透传世界事件驱动 NPC 行为
          crossedDay: !!crossedDay              // GW-D3：跨天即推演（6 辰跨天也演化当天）
        }
      );
      evolveTriggered = !!crossedDay;
      // WS-02 演化哨点：产珠统计（evolve 返回 newBeads）
      try {
        const WorldOperationSentinel = require('../services/worldOperationSentinel');
        const beadTypes = {};
        for (const b of (evolveResult || [])) {
          const t = b?.eventType || 'unknown';
          beadTypes[t] = (beadTypes[t] || 0) + 1;
        }
        WorldOperationSentinel.logEvolve({
          saveId: save._id.toString(),
          gameId: save.gameId,
          daysPassed: 0, // 实际天数由 evolve 内部计算（此处由调用方感知 crossedDay）
          actualDays: evolveResult?.length ? 1 : 0,
          crossedDay: !!crossedDay,
          importantNpcCount: 0, // 语义修正：调用方无法感知重要角色总数（evolve 内部），改为 beadOwnerCount
          beadOwnerCount: new Set((evolveResult || []).map(b => b?.ownerId).filter(Boolean)).size,
          beadCount: (evolveResult || []).length,
          beadTypes
        });
      } catch (sentinelErr) { /* 哨点失败不阻塞 */ }
    } catch (evolutionError) {
      Logger.warn('[EvolutionEngine] NPC 演化推演失败（非阻塞）:', evolutionError.message);
    }

    // ═══ 跨天触发日凝练 ═══
    if (crossedDay) {
      try {
        const ChronicleService = require('../services/chronicleService');
        // FIX: 使用 advance() 前的旧时间（worldState.gameTime 已被 advance() 修改）
        // ★TD-20261115-WORLDCOND-FIX 件④：单旧日 → 日级 Range（多日跳跃补中间日·
        //   照邻位 :1708-1712 无 fallback 同形；单日跨越时行为与旧单发完全一致）
        await ChronicleService.triggerDayConsolidationRange(
          save.gameId, save._id.toString(),
          oldGameTime, gameTime,
          userId
        );
      } catch (consolidationError) {
        Logger.warn('[Consolidation] 跨天日凝练触发失败（非阻塞）:', consolidationError.message);
      }
    }

    // ═══ 跨月触发月凝练（观外 P3，GW-4 定音 A 聚合式，2026-08-18）═══
    // 世界月珠 + 势力月珠双产物，零 AI 结构化聚合；D8：自转时钟不实装，玩家推进驱动
    // R4：快进跨多月时逐月触发（中间月不丢）
    const crossedMonth = crossedHours && crossedHours.some(h => h.type === 'month');
    if (crossedMonth) {
      try {
        const ChronicleService = require('../services/chronicleService');
        await ChronicleService.triggerMonthConsolidationRange(
          save.gameId, save._id.toString(),
          oldGameTime, gameTime,
          userId
        );
      } catch (monthError) {
        Logger.warn('[Consolidation] 跨月月凝练触发失败（非阻塞）:', monthError.message);
      }
    }

    // ═══ 跨年触发年凝练（GW-019 雷定音 2026-08-18：日→月→年都要补）═══
    const crossedYear = crossedHours && crossedHours.some(h => h.type === 'year');
    if (crossedYear) {
      try {
        const ChronicleService = require('../services/chronicleService');
        await ChronicleService.triggerYearConsolidationRange(
          save.gameId, save._id.toString(),
          oldGameTime, gameTime,
          userId
        );
      } catch (yearError) {
        Logger.warn('[Consolidation] 跨年年凝练触发失败（非阻塞）:', yearError.message);
      }
    }

    ResponseUtil.success(res, {
      newGameTime: gameTime,
      elapsedHours: gameTime.elapsedHours,
      crossedHours,
      heartbeatEvents: heartbeatEvents || []
    }, `时间推进了 ${advanceHours} 时辰`);
  } catch (error) {
    Logger.error('时间推进失败:', error);
    ResponseUtil.error(res, '推进失败', 500);
  }
});

/**
 * @POST /api/user/saves/:id/trigger-event
 * 触发主线事件
 */
router.post('/:id/trigger-event', async (req, res) => {
  try {
    const userId = req.userId;
    const { eventId } = req.body;
    
    if (!eventId) {
      return ResponseUtil.error(res, '需要 eventId', 400);
    }
    
    const save = await UserSave.findOne({ _id: req.params.id, userId, isDeleted: { $ne: true } });
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    
    const worldState = save.data.worldState || {};
    const triggered = worldState.triggeredMainEvents || [];
    
    if (!triggered.includes(eventId)) {
      triggered.push(eventId);
    }
    
    const updatedData = {
      ...save.data,
      worldState: {
        ...worldState,
        triggeredMainEvents: triggered
      }
    };
    
    await UserSave.findOneAndUpdate(
      { _id: req.params.id, userId },
      { data: updatedData, 'stats.updatedAt': new Date() }
    );
    
    ResponseUtil.success(res, { triggeredMainEvents: triggered }, `事件 ${eventId} 已触发`);
  } catch (error) {
    Logger.error('触发事件失败:', error);
    ResponseUtil.error(res, '触发失败', 500);
  }
});


/**
 * @PUT /api/user/saves/:id/characters/:characterId/innate-objects
 * ★Y-6 体质格（TD-20261111-CHARACTERCARD-D7a）：角色 ↔ 先天体质应物档的**唯一写口**。
 *   · body: { objectIds: string[] }（objects.objectId；空数组=解绑）
 *   · 归属：userId + saveId 双把门（同本文件范式·无 admin 放行）
 *   · 幂等：setInnateObjectIds 内部去重 + 空=删键；重复写同组结果不变
 *   · 不写空壳：未绑定 ⇒ characterStates[cid] 无 innateObjectIds 键
 */
router.put('/:id/characters/:characterId/innate-objects', async (req, res) => {
  try {
    const userId = req.userId;
    const save = await UserSave.findOne({ _id: req.params.id, userId, isDeleted: { $ne: true } });
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    const objectIds = req.body?.objectIds;
    if (!Array.isArray(objectIds)) {
      return ResponseUtil.error(res, 'objectIds 必须是字符串数组', 400);
    }
    try {
      const { setInnateObjectIds } = require('../services/saveStateService');
      const state = await setInnateObjectIds(req.params.id, req.params.characterId, objectIds);
      return ResponseUtil.success(res, {
        characterId: req.params.characterId,
        innateObjectIds: (state && Array.isArray(state.innateObjectIds)) ? state.innateObjectIds : []
      }, '体质格已更新');
    } catch (err) {
      const code = err?.code || '';
      if (code === 'SAVE_NOT_FOUND') return ResponseUtil.error(res, err.message, 404);
      if (code === 'INNATE_OBJECT_NOT_FOUND') {
        return ResponseUtil.error(res, err.message, 400, { missing: err.missing || [] });
      }
      // ★P3 须修 S3（TD-20261113-YINGWU-KIND-CARRIER-A）：绑定唯一性闸的拒绝必须是 409，
      //   并回传 holders（谁已持有），不能落成 500「体质格更新失败」。
      if (code === 'INNATE_OBJECT_ALREADY_BOUND') {
        return ResponseUtil.error(res, err.message, 409, { holders: err.holders || [] });
      }
      if (err instanceof TypeError || err instanceof RangeError) return ResponseUtil.error(res, err.message, 400);
      throw err;
    }
  } catch (error) {
    Logger.error('[UserSaves] 体质格写口失败:', error.message);
    ResponseUtil.error(res, '体质格更新失败', 500);
  }
});

/**
 * @POST /api/user/saves/:id/characters/:characterId/innate-objects/materialize
 * ★批③（TD-20261114-YINGWU-BIND-UI·雷 2026-11-14 开）：kind 档「物化载体并绑定」写口。
 *   · body: { kindObjectId }；userId+saveId 双把门（同本文件范式·无 admin 放行）；
 *   · **gameId 从档取**（客户端传的一律不认——防跨书号物化）；
 *   · 委托 ObjectCarrierService.materializeCarrier（唯一物化写口·判例㉑）：
 *     校验/防套娃/幂等/绑定迁移 kind→carrier/唯一性闸 409/批①类编年物化挂钩全部自动生效；
 *   · 返回 { created, carrierId, bound, existing }。
 */
router.post('/:id/characters/:characterId/innate-objects/materialize', async (req, res) => {
  try {
    const userId = req.userId;
    const save = await UserSave.findOne({ _id: req.params.id, userId, isDeleted: { $ne: true } });
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    const kindObjectId = String(req.body?.kindObjectId || '').trim();
    if (!kindObjectId) {
      return ResponseUtil.error(res, 'kindObjectId 必填', 400);
    }
    const ObjectCarrierService = require('../services/objectCarrierService');
    const r = await ObjectCarrierService.materializeCarrier({
      gameId: save.gameId,
      kindObjectId,
      hostCharacterId: req.params.characterId,
      saveId: req.params.id
    });
    if (r.reason === 'missing_params') return ResponseUtil.error(res, '参数不全', 400);
    if (r.reason === 'kind_not_found') return ResponseUtil.error(res, 'kind 档不存在', 400);
    if (r.reason === 'nested_kind_rejected') return ResponseUtil.error(res, '载体不能再作 kind（类型层只有一层）', 400);
    if (r.reason === 'host_not_found') return ResponseUtil.error(res, '宿主角色不存在', 404);
    if (r.code === 'INNATE_OBJECT_ALREADY_BOUND') {
      return ResponseUtil.error(res, r.reason || '同一载体不许第二人绑定', 409, { holders: r.holders || [] });
    }
    // ★批③ P3 须修③：档内陈旧 innate 引用已删物 ⇒ INNATE_OBJECT_NOT_FOUND 落 400（不误报 500）
    if (r.code === 'INNATE_OBJECT_NOT_FOUND') {
      return ResponseUtil.error(res, r.reason || '绑定目标含不存在的应物', 400, { missing: r.missing || [] });
    }
    if (!r.carrierId) return ResponseUtil.error(res, r.reason || '物化失败', 500);
    return ResponseUtil.success(res, r, r.existing ? '载体已存在（幂等）' : '载体已物化并绑定');
  } catch (error) {
    if (error?.code === 'INNATE_OBJECT_ALREADY_BOUND') {
      return ResponseUtil.error(res, error.message, 409, { holders: error.holders || [] });
    }
    Logger.error('[UserSaves] 物化绑定失败:', error.message);
    ResponseUtil.error(res, '物化绑定失败', 500);
  }
});

/**
 * @GET /api/user/saves/:id/characters/:characterId/constitution
 * ★Y-6 体质格读侧（TD-20261111-CHARACTERCARD-D7b）：面板/调试用，返回 objectIds + 渲染文本。
 *   只读；userId+saveId 把门；无绑定 ⇒ {objectIds:[],text:''}。
 */
router.get('/:id/characters/:characterId/constitution', async (req, res) => {
  try {
    const userId = req.userId;
    const save = await UserSave.findOne({ _id: req.params.id, userId, isDeleted: { $ne: true } }).lean();
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    const { getConstitution } = require('../services/innateConstitutionService');
    const data = await getConstitution(req.params.id, req.params.characterId);
    ResponseUtil.success(res, {
      characterId: req.params.characterId,
      objectIds: data.objectIds,
      // ★2026-11-14 修：服务侧 `getConstitution` 早已返回 `items`（含 name/formType/hexagramName），
      //   本路由只转了 objectIds/text ⇒ 前端 `panels.js` 读 `data.items` 恒空 ⇒ 近身应物条目**永不显示**。
      //   判例：不静默剥字段——服务给了什么就透什么。
      items: Array.isArray(data.items) ? data.items : [],
      text: data.text
    }, '体质格读取完成');
  } catch (error) {
    Logger.error('[UserSaves] 体质格读侧失败:', error.message);
    ResponseUtil.error(res, '体质格读取失败', 500);
  }
});

/**
 * @POST /api/user/saves/:id/ensure-object-instances
 * ★Y-4b-2（雷 2026-11-09 定：旧档回填=C 方案）：按需补本档 `objectInstances`（+characterStates）容器。
 *   · 只补不改：复用 saveStateService.ensureStateFields 唯一实现；幂等（已有实例不被覆盖）；
 *   · 开档口径 onlyVisible=true（只初始化 isVisible 的应物·与 A5 开档一致）；
 *   · 归属检查照本文件范式（userId 匹配·无 admin 放行）。
 */
router.post('/:id/ensure-object-instances', async (req, res) => {
  try {
    const userId = req.userId;
    const save = await UserSave.findOne({ _id: req.params.id, userId, isDeleted: { $ne: true } });
    if (!save) {
      return ResponseUtil.error(res, '存档不存在', 404);
    }
    const { ensureStateFields } = require('../services/saveStateService');
    const result = await ensureStateFields(req.params.id, { onlyVisible: true });
    if (!result) {
      return ResponseUtil.error(res, '对账失败：存档不可用', 500);
    }
    Logger.info('[UserSaves] 按需对账档级容器: 档=' + req.params.id
      + ' 应物=' + (result.objectCount ?? 0) + ' 角色=' + (result.characterCount ?? 0));
    ResponseUtil.success(res, {
      characterCount: result.characterCount ?? 0,
      objectCount: result.objectCount ?? 0
    }, '已对账（只补不改·幂等）');
  } catch (error) {
    Logger.error('[UserSaves] 按需对账失败:', error.message);
    ResponseUtil.error(res, '对账失败', 500);
  }
});

module.exports = router;
// ★TD-20260930-CASCADE / CASCADE2：轮转级联件出参（**仅供锚驱动**·路由消费面一字未改·见回执 §自首-1）
module.exports.cascadeRotateAutoSave = cascadeRotateAutoSave;
// ★CASCADE2：级联面**单一出处**（轮转 + 硬删共用）——出参供锚读，代码里只有这一份名单
module.exports.CASCADE_COLLECTIONS = CASCADE_COLLECTIONS;