const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { Scene, Character, CharacterSchedule, CalendarConfig, UserSave } = require('../models');
const ScheduleService = require('../services/scheduleService');
const DecisionTrace = require('../services/decisionTrace');
const SceneHexagramDeriver = require('../services/sceneHexagramDeriver');
const { resolveAnchorTime } = require('../services/anchorTimeResolver');
const SceneFissionService = require('../services/sceneFissionService');
const SceneNameResolver = require('../services/sceneNameResolver');
const SceneTopologyService = require('../services/sceneTopologyService');
// ★AICFG-G1（D2'-4a）：裂变/预览路由在 optionalAuth 下有 req.userId 时解析用户级 AI 配置
const AIConfigResolver = require('../utils/aiConfigResolver');
const celestialEngine = require('../services/celestialEngine');
const { validateBody } = require('../middleware/validator');
const { sceneSchemas } = require('../validators');
const GameService = require('../services/gameService');
// HJVP2.3 Z1（A 类三统·TD-HJVP23）：A 类此刻位出值唯一内核（getHourAtmosphere）——
// 本路由只调用不复制合成逻辑，连接词逐字唯一出处=timeEngine.js 合成层（前端零复刻红线）
const TimeEngine = require('../services/timeEngine');
const { probe } = require('../utils/probeLogger'); // S46-场景氛围出值针（HJVP2.3 Z5·照 S45 先形）
const authMiddleware = require('../middleware/auth');
const {
  resolveDesign,
  normalizeRealmDesign,
  designDigest
} = require('../services/terminalRealmDesign');
const AuthorAssist = require('../services/terminalRealmAuthorAssistService');

function authorPreviewDesign(req, scene) {
  return req.body?.realmDesign ?? scene.realmDesign ?? {
    authorBlueprints: [],
    aiPolicy: {
      mode: 'off', allowedDimensions: [], allowedThemes: [], allowedMotifs: [],
      maxPassagesPerSave: 1, terminal: true
    }
  };
}

function authorTargetPassageKey(req) {
  const target = req.body?.authorTarget;
  return target && Object.prototype.hasOwnProperty.call(target, 'passageKey') ? target.passageKey : null;
}

/**
 * 同步场景背景图到 GalleryV2（保持双数据源一致）
 * 场景保存时自动 upsert，不阻断主请求
 */
async function syncBackgroundToGallery(scene) {
  if (!scene || !scene.backgroundCG || !scene.backgroundCG.levelView) return;
  try {
    const galleryCollection = mongoose.connection.db.collection('gallery-v2');
    const galleryId = 'bg_' + scene.sceneId.replace(/\//g, '_');
    await galleryCollection.updateOne(
      { _id: galleryId },
      {
        $set: {
          name: scene.sceneName,
          gameId: scene.gameId,
          type: 'background',
          url: scene.backgroundCG.levelView,
          thumbnail: scene.backgroundCG.thumbnail || scene.backgroundCG.levelView,
          'metadata.sourceSceneId': scene.sceneId,
          'metadata.source': 'scene_background',
          updatedAt: new Date()
        },
        $setOnInsert: {
          _id: galleryId,
          createdAt: new Date()
        }
      },
      { upsert: true }
    );
  } catch (err) {
    Logger.warn(`[Scenes] 同步背景图到 GalleryV2 失败: ${scene.sceneId}`, err.message);
  }
}

/**
 * 统一解析路由中的 gameId 参数：支持 slug 或 MongoDB _id
 * @param {string} rawGameId - 来自 req.params.gameId
 * @returns {Promise<string|null>} 游戏的 MongoDB _id，未找到返回 null
 */
async function resolveGameId(rawGameId) {
  if (!rawGameId) return null;
  const game = await GameService.findByIdOrSlug(rawGameId);
  return game ? game._id.toString() : null;
}

/**
 * P2.5A：作者认证读口与预览校验。玩家列表/详情绝不返回 realmDesign。
 */
router.get('/author/:gameId/scenes', authMiddleware.verifyToken, async (req, res) => {
  try {
    const gameId = await resolveGameId(req.params.gameId);
    if (!gameId) return ResponseUtil.error(res, '游戏不存在', 404);
    const scenes = await Scene.find({ gameId }).sort({ sceneId: 1 });
    return ResponseUtil.success(res, scenes);
  } catch (error) {
    Logger.error('获取作者场景列表失败:', error);
    return ResponseUtil.error(res, '获取失败', 500);
  }
});

router.get('/author/detail/:sceneId', authMiddleware.verifyToken, async (req, res) => {
  try {
    const query = { sceneId: req.params.sceneId };
    if (req.query.gameId) query.gameId = req.query.gameId;
    const scene = await Scene.findOne(query);
    if (!scene) return ResponseUtil.error(res, '场景不存在', 404);
    return ResponseUtil.success(res, scene);
  } catch (error) {
    Logger.error('获取作者场景详情失败:', error);
    return ResponseUtil.error(res, '获取失败', 500);
  }
});

router.post('/author/realm-design/validate', authMiddleware.verifyToken, async (req, res) => {
  try {
    const realmDesign = normalizeRealmDesign(req.body?.realmDesign ?? null);
    return ResponseUtil.success(res, { realmDesign, designDigest: designDigest(realmDesign), persisted: false });
  } catch (error) {
    return ResponseUtil.error(res, error.message, error.status || 400, { code: error.code || 'REALM_DESIGN_INVALID' });
  }
});

router.post('/author/:id/realm-design/assist', authMiddleware.verifyToken, async (req, res) => {
  try {
    const scene = await Scene.findOne(buildIdQuery(req.params.id)).lean();
    if (!scene) return ResponseUtil.error(res, '场景不存在', 404);
    const context = resolveDesign({
      ...scene,
      realmDesign: authorPreviewDesign(req, scene)
    }, { gameId: scene.gameId, parentSceneId: scene.sceneId });
    const evidence = await AuthorAssist.projectAuthorEvidence({ Scene }, scene);
    const policy = AuthorAssist.buildAuthorDraftPolicy(context, evidence, authorTargetPassageKey(req));
    const previewDigest = designDigest({
      parentSceneId: context.parentSceneId,
      selectedPassageKey: policy.selectedPassageKey,
      allowedDimensions: policy.allowedDimensions,
      evidenceRefs: AuthorAssist.availableEvidenceRefs(evidence)
    });
    const report = await AuthorAssist.previewAuthorAssist({
      userId: req.userId,
      policy,
      evidence,
      previewId: `author-assist-preview-${previewDigest.slice(0, 16)}`,
      variant: Number.isInteger(req.body?.variant) ? req.body.variant : 0
    });
    const previewBlueprint = { enabled: true, ...report.candidate };
    delete previewBlueprint.parentSceneId;
    const authorBlueprints = [...context.design.authorBlueprints];
    const existing = authorBlueprints.findIndex(item => item.passageKey === previewBlueprint.passageKey);
    if (existing >= 0) authorBlueprints[existing] = previewBlueprint;
    else authorBlueprints.push(previewBlueprint);
    const realmDesign = normalizeRealmDesign({ ...context.design, authorBlueprints });
    return ResponseUtil.success(res, {
      candidate: previewBlueprint,
      motifEvidence: report.motifEvidence,
      clueEvidence: report.clueEvidence,
      issues: report.issues,
      adoptable: report.adoptable,
      authorTarget: {
        passageKey: policy.selectedPassageKey,
        allowedDimensions: policy.allowedDimensions
      },
      realmDesign,
      designDigest: designDigest(realmDesign),
      persisted: false,
      formalRealmCreated: false,
      discoveryCreated: false,
      quotaConsumed: false
    });
  } catch (error) {
    const status = error.status || 500;
    const code = error.code || 'ASSIST_PREVIEW_FAILED';
    const message = error.code ? error.message : '作者辅助预览失败，请稍后重试。';
    return ResponseUtil.error(res, message, status, {
      code,
      issues: error.issues,
      technicalReason: error.technicalReason
    });
  }
});

// 作者采用前的机器复核：不调 AI、不写 Scene，也不创建 blueprint/realm/discovery/quota/珠。
router.post('/author/:id/realm-design/assist/validate', authMiddleware.verifyToken, async (req, res) => {
  try {
    const scene = await Scene.findOne(buildIdQuery(req.params.id)).lean();
    if (!scene) return ResponseUtil.error(res, '场景不存在', 404);
    const context = resolveDesign({
      ...scene,
      realmDesign: authorPreviewDesign(req, scene)
    }, { gameId: scene.gameId, parentSceneId: scene.sceneId });
    const evidence = await AuthorAssist.projectAuthorEvidence({ Scene }, scene);
    const policy = AuthorAssist.buildAuthorDraftPolicy(context, evidence, authorTargetPassageKey(req));
    const report = AuthorAssist.validateAuthorDraft(req.body?.candidate, policy, evidence);
    return ResponseUtil.success(res, {
      ...report,
      authorTarget: {
        passageKey: policy.selectedPassageKey,
        allowedDimensions: policy.allowedDimensions
      },
      persisted: false,
      formalRealmCreated: false,
      discoveryCreated: false,
      quotaConsumed: false
    });
  } catch (error) {
    return ResponseUtil.error(res, error.code ? error.message : '作者草稿复核失败，请检查草稿形状。',
      error.status || 400, { code: error.code || 'AUTHOR_DRAFT_VALIDATION_FAILED', issues: error.issues });
  }
});

/**
 * @GET /api/games/:gameId/scenes
 * 获取场景列表（支持标签过滤）
 */
router.get('/:gameId/scenes', async (req, res) => {
  try {
    const gameId = await resolveGameId(req.params.gameId);
    if (!gameId) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    const { tags, tagMode = 'any' } = req.query;

    let query = { gameId };
    
    // 标签过滤
    if (tags) {
      const tagList = tags.split(',').filter(Boolean);
      if (tagList.length > 0) {
        if (tagMode === 'all') {
          query.sceneTags = { $all: tagList };
        } else {
          query.sceneTags = { $in: tagList };
        }
      }
    }
    
    let scenes = await Scene.find(query).select('-realmDesign').sort({ sceneId: 1 });

    // ★TD-20261027-D4-P0.1：显示面统一——按需给 adjacentScenes[] 附 `domainTimeCost`
    //   （只读注解·不改库/不改 timeCost 原值；编辑器不传该参数 ⇒ 仍读边权）。
    if (String(req.query.withDomainCost || '') === '1') {
      try {
        scenes = await SceneTopologyService.annotateAdjacentDomainCosts(
          scenes.map(s => (typeof s.toObject === 'function' ? s.toObject() : s)),
          { gameId }
        );
      } catch (e) {
        Logger.warn('[Scenes] withDomainCost 注解失败（回落原响应）:', e.message);
      }
    }

    // ── HJVP2.3 Z1（A 类三统·TD-HJVP23）：hour 在场时逐场景附 currentAtmosphere 合成值 ──
    // 真相源唯一：TimeEngine.getHourAtmosphere 内核直出（前端零复刻）；历法一次查询全列表复用（防 N 查）；
    // hour 缺省/非法/历法缺失时原样直出——editor 等旧调用方零感知（修正 M4③「hour 缺省不出字段」设计）。
    // 字段名 currentAtmosphere 与 move 口 arrivalAtmosphere 分字命名防混（承 M-5 先例）。
    // 列表口不出针（开图+推进时辰中频·零噪音纪律·修正 M10）。
    const hourParam = req.query.hour;
    if (hourParam !== undefined && hourParam !== null && hourParam !== '') {
      const hourIndex = parseInt(hourParam, 10);
      if (!isNaN(hourIndex)) {
        const calendar = await TimeEngine.getCalendar(gameId);
        if (calendar) {
          const withAtmosphere = scenes.map(s => {
            try {
              const o = typeof s.toObject === 'function' ? s.toObject() : s;
              return { ...o, currentAtmosphere: TimeEngine.getHourAtmosphere(o, hourIndex, calendar) };
            } catch (_) {
              return typeof s.toObject === 'function' ? s.toObject() : s; // 单场景合成异常不出字段（前端回落 override→default 两级兜底·降级窗口语义见 getNodeAtmosphere 注释）
            }
          });
          return ResponseUtil.success(res, withAtmosphere);
        }
      }
    }

    ResponseUtil.success(res, scenes);
  } catch (error) {
    Logger.error('获取场景列表失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @POST /api/games/:gameId/scenes
 * 创建场景
 */
router.post('/:gameId/scenes', validateBody(sceneSchemas.createScene), async (req, res) => {
  try {
    const gameId = await resolveGameId(req.params.gameId);
    if (!gameId) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    const data = req.body;

    // 检查 sceneId 是否重复
    const existing = await Scene.findOne({ gameId, sceneId: data.sceneId });
    if (existing) {
      return ResponseUtil.error(res, '场景ID已存在', 400);
    }

    // ── TD-20261005-SCENEHEXFIX-P2 件①（E7 治本）：创建口自动推导卦象 ──────────────
    // 缘起（INV-20261005-SCENEHEX2 §三 E7 / §八-4）：本口原先一行 deriver 都不调 ⇒
    //   编辑器「新建场景」只发 sceneId/sceneName（`public/js/scene-editor/scene-ops.js:12-35`）
    //   ⇒ `hexagram` 必落 Schema 默认空壳、`bearing` 必为 '' ⇒ 新场景继续缺卦（GW-20260920-027）。
    // 口径（★与裂变口同形）：无方位时逐字照 `sceneFissionService.js:50` 的 `|| '坎'` 兜底，
    //   ★但**只在落库前兜**、且**响亮告警**（老档不改·见施工回执 §2 的"存量不追溯"）。
    // 承重行见下方 `data.hexagram = merged;`（改后行号随本批插入而漂；引用按符号名重新定位·判例 ⑧.7）。
    // ★人手选择优先：body 自带非空 `hexagram.name` 时**逐字保留**（与编辑器手选路径 ④-22 同律）。
    if (!data.hexagram || !data.hexagram.name) {
      const rawBearing = data.bearing || '';
      const useBearing = rawBearing || '坎';
      if (!rawBearing) {
        // ★方位缺省告警（判例 ③-7 声明不得超发：兜底值 = 编造方位，必须响亮）
        Logger.warn(`[Scenes] 创建场景无方位，下卦按裂变口既有口径兜底为「坎」: ${data.sceneId}`);
      }
      // depth：优先作者显式值，否则 sceneId 路径段数（同 `models/scene.js:265-267` pre-save 口径）
      const depth = data.depth || (data.sceneId || '').split('/').filter(Boolean).length || 1;
      // 历法锚（★★A-1 收口 · TD-20261016-OPENING-ARCH §7.1）：单一读路径 `resolveAnchorTime`
      //   —— 原写法 `CalendarConfig.findOne({ gameId })` 无口径 ⇒ 命中「库内无 anchorTime」的那份日历
      //   ∧ `models/calendarConfig.js:66-69` 四键各 `default:1` ⇒ ★mongoose 把"缺失"填成"全 1"
      //   ⇒ ★deriver 收到等于空锚的常量锚 ⇒ ★上卦恒「乾」（真库 88/88 实证）。
      //   ★新口径：在**原始文档层**判 `anchorTime.origin` 是否存在；无锚则**显式回落 + 响亮告警**。
      const { anchorTime } = await resolveAnchorTime(gameId, { tag: 'POST /:gameId/scenes' });
      const derived = SceneHexagramDeriver.deriveFullHexagram(depth, useBearing, anchorTime);
      if (!derived || !derived.name) {
        // 下卦已由兜底保证非空 ⇒ 走到这里说明查表异常，保留 schema 默认空壳但必须可见
        Logger.warn(`[Scenes] 创建场景卦象推导未产出卦名: ${data.sceneId} bearing=${useBearing} depth=${depth}`);
      }
      // ★合并口径（判例 ④-22）：body 里的**非空**键优先（人手选择逐字保留），
      //   **空串/0 键不覆盖推导值**——否则空壳 hexagram 会把刚推出的上下卦与卦名抹回空。
      const merged = { ...derived };
      const provided = data.hexagram || {};
      for (const key of Object.keys(provided)) {
        const v = provided[key];
        const isEmpty = (typeof v === 'string' && v === '') || v === null || v === undefined;
        if (!isEmpty) merged[key] = v;
      }
      data.hexagram = merged;
      if (!rawBearing) data.bearing = useBearing; // 原样落库（对齐裂变口把 bearing 落库的写法）
    }

    // ★TD-20261018-SCENEBORN（守卫第 8 路）：出生时间——**年下限**过 `birthTimeGuard` 的唯一口径。
    //   · 为什么必须有：`birthTime.year` 是「大荒历绝对年（百万级）」；填元年 1/负数属**语义错**，
    //     而 Joi 只能判"是数字"（`year: Joi.number().required()`），判不了"是不是百万级"。
    //   · 为什么 `null` 放行：**空 = 合法终态**（88 档不回填的口径·见 `INV-20260929-P01`）。
    //   · ★文案用 `label: 'birthTime'`（原文案写死 `mingPan.birthTime`，直接复用会报错字段名）。
    const birthTimeErr = require('../services/birthTimeGuard')
      .checkBirthYear(data.birthTime, { label: 'birthTime' });
    if (birthTimeErr) return ResponseUtil.error(res, birthTimeErr, 400);

    if (data.realmDesign) {
      try {
        const evidence = await AuthorAssist.projectAuthorEvidence({ Scene }, { ...data, gameId });
        AuthorAssist.assertSavedRealmDesign(data.realmDesign, evidence, data.sceneId);
      } catch (error) {
        return ResponseUtil.error(res, error.message, error.status || 400, {
          code: error.code || 'REALM_DESIGN_INVALID', issues: error.issues
        });
      }
    }

    const scene = await Scene.create({ ...data, gameId });
    await syncBackgroundToGallery(scene.toObject());
    SceneNameResolver.clearCache(gameId); // GW-013 工序4：展示名缓存失效
    // ★TD-20261027-D4-P0：新建场景后清拓扑缓存（否则 5min 内不在域型耗时索引里 ⇒ 回落/null）
    SceneTopologyService.clearCache(gameId);
    // ★探针（条件针：只在作者显式给了出生时刻时记·无值时零噪音；对照 `玩家-生辰落档`/`势力-立宗时刻`）
    if (scene.birthTime && scene.birthTime.year) {
      try {
        probe('场景-命名时刻',
          `场景=${scene.sceneName || scene.sceneId} 命名年=${scene.birthTime.year} 来源=建档`);
      } catch (_) { /* 埋点静默 */ }
    }
    ResponseUtil.success(res, scene, '场景已创建', 201);
  } catch (error) {
    Logger.error('创建场景失败:', error);
    ResponseUtil.error(res, '创建失败', 500);
  }
});

/**
 * @GET /api/games/:gameId/scenes/:sceneId/reachable
 * 查询指定时辰预算内的可达场景列表
 * Query: maxTimeCost (必填), maxDepth (可选, 默认5)
 */
router.get('/:gameId/scenes/:sceneId/reachable', async (req, res) => {
  try {
    const gameId = await resolveGameId(req.params.gameId);
    if (!gameId) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    const { sceneId } = req.params;
    const maxTimeCost = parseInt(req.query.maxTimeCost);
    const maxDepth = parseInt(req.query.maxDepth) || 5;

    if (!maxTimeCost || maxTimeCost < 1) {
      return ResponseUtil.error(res, 'maxTimeCost 必须为正整数', 400);
    }

    const SceneTopologyService = require('../services/sceneTopologyService');
    const scene = await Scene.findOne({ gameId, sceneId });
    if (!scene) {
      return ResponseUtil.error(res, '场景不存在', 404);
    }

    const reachable = await SceneTopologyService.getReachableByCost(sceneId, { maxTimeCost, gameId });
    ResponseUtil.success(res, { sceneId, maxTimeCost, maxDepth, reachable });
  } catch (error) {
    Logger.error('查询可达范围失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * @GET /api/games/:gameId/world-map
 * D-7A：世界地图只读投影（d1–d4 + worldAnchor|null）
 * ★服务层单口 SceneTopologyService.getWorldMapNodes；不读旧边、不写库；
 *   未来可被 P6-C spaceQuery 包装（不另造世界地图数据）。
 */
router.get('/:gameId/world-map', async (req, res) => {
  try {
    const gameId = await resolveGameId(req.params.gameId);
    if (!gameId) return ResponseUtil.error(res, '游戏不存在', 404);
    const SceneTopologyService = require('../services/sceneTopologyService');
    const result = await SceneTopologyService.getWorldMapNodes(gameId);
    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('查询世界地图失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * @GET /api/games/:gameId/world-map/characters
 * TD-20261230-MAP-CHARACTER-LAYER-1：大地图角色层只读投影（仅可见角色 + 世界锚上溯）
 * 只读 GET，不写库；鉴权沿用 app 层 optionalAuth（Q-M1-4 采用 A）。
 * Query: saveId（可选；缺省回落 runtimeState.currentLocation）
 */
router.get('/:gameId/world-map/characters', async (req, res) => {
  try {
    const gameId = await resolveGameId(req.params.gameId);
    if (!gameId) return ResponseUtil.error(res, '游戏不存在', 404);
    const saveId = req.query.saveId ? String(req.query.saveId) : null;
    const WorldMapCharacterLayerService = require('../services/worldMapCharacterLayerService');
    const result = await WorldMapCharacterLayerService.getWorldMapCharacters({ gameId, saveId });
    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('查询世界地图角色层失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * @GET /api/games/:gameId/scenes/:sceneId/adjacent-places
 * P2-β-1：相邻清单只读投影（cost 0/1，不读旧 adjacentScenes）
 * Query: limit（可选，默认 12，服务端再兜底）
 */
router.get('/:gameId/scenes/:sceneId/adjacent-places', async (req, res) => {
  try {
    const gameId = await resolveGameId(req.params.gameId);
    if (!gameId) return ResponseUtil.error(res, '游戏不存在', 404);
    const { sceneId } = req.params;
    const rawLimit = parseInt(req.query.limit, 10);
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 12;
    const SceneTopologyService = require('../services/sceneTopologyService');
    const result = await SceneTopologyService.buildAdjacentPlaces(gameId, sceneId, { limit });
    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('查询相邻清单失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * @GET /api/scenes/:sceneId
 * 获取场景详情
 */
router.get('/detail/:sceneId', async (req, res) => {
  try {
    const { sceneId } = req.params;
    const { gameId } = req.query;
    
    const query = { sceneId };
    if (gameId) query.gameId = gameId;
    
    const scene = await Scene.findOne(query).select('-realmDesign');
    if (!scene) {
      return ResponseUtil.error(res, '场景不存在', 404);
    }

    // ── HJVP2.3 Z1（A 类 #4 出值口·TD-HJVP23）：hour 在场时附 currentAtmosphere 合成值 ──
    // gameId 由 scene.gameId 自足（修正 M4②·调用方无 gameId query 亦可出值）；hour 缺省/非法时原样直出。
    // S46-场景氛围出值针（Z5·照 S45 先形 shape 同构·低频口一次一针；三字段原始数据直判不经返回值反推；
    // probeLogger jest 守卫在案 NODE_ENV=test 不落盘）——对账锚：同场景同时辰 currentAtmosphere（本针）
    // = arrivalAtmosphere（S45 针），同内核直出必等。
    const hourParam = req.query.hour;
    if (hourParam !== undefined && hourParam !== null && hourParam !== '') {
      const hourIndex = parseInt(hourParam, 10);
      if (!isNaN(hourIndex)) {
        try {
          const calendar = await TimeEngine.getCalendar(scene.gameId);
          if (calendar) {
            const currentAtmosphere = TimeEngine.getHourAtmosphere(scene, hourIndex, calendar);
            try {
              probe('S46-场景氛围出值', `场景=${scene.sceneId} 时辰=${hourIndex} 地利=${(scene.hourlyAtmosphere?.default || '').trim() ? '有' : '无'} 天时=${calendar?.timeUnits?.hour?.hours?.[hourIndex]?.atmosphere?.trim() ? '有' : '无'} 独占=${(() => { const ov = scene.hourlyAtmosphere?.override; if (!ov) return '否'; const v = ov.get ? ov.get(String(hourIndex)) : ov[String(hourIndex)]; return v ? 'override' : '否'; })()} 长=${currentAtmosphere.length}`);
            } catch (_) { /* 埋点静默（probeLogger 内部亦静默，双保险承 S43/S45 先形） */ }
            return ResponseUtil.success(res, { ...scene.toObject(), currentAtmosphere });
          }
        } catch (atmErr) {
          Logger.warn('[Scenes] detail 口氛围合成失败，原样直出:', atmErr.message);
        }
      }
    }

    ResponseUtil.success(res, scene);
  } catch (error) {
    Logger.error('获取场景详情失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * 构建兼容 String / ObjectId 两种 _id 的 MongoDB 查询条件
 * Scene 模型 _id 定义为 String，但历史/外部数据可能使用 ObjectId
 */
function buildIdQuery(id) {
  if (mongoose.Types.ObjectId.isValid(id) && String(new mongoose.Types.ObjectId(id)) === String(id)) {
    return { $or: [{ _id: id }, { _id: new mongoose.Types.ObjectId(id) }] };
  }
  return { _id: id };
}

/**
 * @PUT /api/scenes/detail/:id
 * 更新场景
 */
router.put('/detail/:id', validateBody(sceneSchemas.updateScene), async (req, res) => {
  try {
    const { id } = req.params;
    const data = req.body;
    const rawGameId = data.gameId || req.query.gameId;
    const gameId = rawGameId ? await resolveGameId(rawGameId) : null;

    // 使用 Mongoose 查询与保存，确保触发 Schema 校验与 pre('save') 钩子
    // （自动生成 _id、parentPath / depth / isCutoff 等派生字段）
    const scene = await Scene.findOne(buildIdQuery(id));

    if (!scene) {
      return ResponseUtil.error(res, '场景不存在', 404);
    }

    // P2-6: 校验 gameId 与场景归属匹配（支持 slug 或 _id）
    if (gameId && String(scene.gameId) !== String(gameId)) {
      Logger.warn(`[Scenes] 跨游戏更新尝试: sceneId=${id}, scene.gameId=${scene.gameId}, 请求 gameId=${rawGameId}(${gameId})`);
      return ResponseUtil.error(res, 'gameId 与场景归属不匹配', 403);
    }

    // W-B-0b R7（B-15）：gameId 只读不侵——归属校验用后即删，防 PUT 覆写 scene.gameId（对齐下方只删不侵纪律）
    delete data.gameId;

    // GW-013 铁律：sceneId immutable——落库定终身，改名走「废弃+新建」
    if (data.sceneId && data.sceneId !== scene.sceneId) {
      return ResponseUtil.error(res, 'sceneId 不可修改（immutable——标识落库定终身，改名请走废弃+新建）', 400);
    }
    delete data.sceneId; // 等值也剥离，防误触 immutable 守卫

    // GW-013 铁律：层级变更走专用移动接口（带子树缓存级联），通用更新拒绝 parentRef
    if (data.parentRef !== undefined && data.parentRef !== (scene.parentRef || '')) {
      return ResponseUtil.error(res, 'parentRef 不可通过通用更新修改（请使用移动接口 POST /api/scenes/:id/move）', 400);
    }
    delete data.parentRef;
    // 契约暗卫：派生缓存字段（parentPath/depth）不可由外部覆写——只能由模型钩子从 parentRef 重算
    delete data.parentPath;
    delete data.depth;

    // ★TD-20261018-SCENEBORN（守卫第 8 路 · PUT 支）：与 POST 支**同一口径**。
    //   ★只在 body **显式带** `birthTime` 键时才校验 —— 编辑器未渲染该框时不该被误判
    //     （"框在才提交"的同一纪律，见 `public/js/scene-editor/scene-ops.js:122-123`）。
    if (Object.prototype.hasOwnProperty.call(data, 'birthTime')) {
      const birthTimeErr = require('../services/birthTimeGuard')
        .checkBirthYear(data.birthTime, { label: 'birthTime' });
      if (birthTimeErr) return ResponseUtil.error(res, birthTimeErr, 400);
    }

    if (data.realmDesign) {
      try {
        const prospectiveScene = { ...scene.toObject(), ...data, gameId: scene.gameId, sceneId: scene.sceneId };
        const evidence = await AuthorAssist.projectAuthorEvidence({ Scene }, prospectiveScene);
        AuthorAssist.assertSavedRealmDesign(data.realmDesign, evidence, scene.sceneId);
      } catch (error) {
        return ResponseUtil.error(res, error.message, error.status || 400, {
          code: error.code || 'REALM_DESIGN_INVALID', issues: error.issues
        });
      }
    }

    scene.set({ ...data, updatedAt: new Date() });
    const updated = await scene.save();

    await syncBackgroundToGallery(updated.toObject());
    SceneNameResolver.clearCache(updated.gameId); // GW-013 工序4：改名后展示名缓存失效
    // ★P1-2（D-7A 反核）：PUT 更新也要清 SceneTopologyService 的 5min 索引缓存——
    //   否则作者经 PUT 标 worldAnchor 后，GET /world-map 最长 5 分钟仍吐旧 null。
    //   覆盖更新可能改 sceneName/depth 等派生读面，清全量缓存安全（不写库）。
    try { require('../services/sceneTopologyService').clearCache(); } catch (_) { /* 清缓存失败不阻断保存 */ }
    // ★D-7B 留痕：只在该次 PUT 显式带 worldAnchor 时记（无值/未传零噪音）
    if (Object.prototype.hasOwnProperty.call(data, 'worldAnchor')) {
      try {
        const wa = updated.worldAnchor || data.worldAnchor || null;
        probe('D7B-世界锚-写',
          `场景=${updated.sceneName || updated.sceneId} x=${wa && wa.x != null ? wa.x : '-'}`
          + ` y=${wa && wa.y != null ? wa.y : '-'}`
          + ` aspect=${wa && wa.mapAspect != null ? wa.mapAspect : '-'} 来源=世界锚标点器`);
      } catch (_) { /* 埋点静默 */ }
    }
    // ★探针（条件针：仅在本次**真的带了** birthTime 时记；无值/未传零噪音）
    if (Object.prototype.hasOwnProperty.call(data, 'birthTime')) {
      try {
        probe('场景-命名时刻',
          `场景=${updated.sceneName || updated.sceneId} 命名=${updated.birthTime && updated.birthTime.year ? 'year=' + updated.birthTime.year : '清除'} 来源=编辑`);
      } catch (_) { /* 埋点静默 */ }
    }
    ResponseUtil.success(res, updated, '场景已更新');
  } catch (error) {
    Logger.error('更新场景失败:', error);
    ResponseUtil.error(res, '更新失败', 500);
  }
});

/**
 * @POST /api/scenes/detail/:id/move
 * 移动子树（GW-013 C+ 工序2：层级 mutable——只改 parentRef，sceneId 不变 ⇒ 邻接边/日程/珠子/存档引用全部保持有效）
 * body: { parentRef: string }（''= 提升为根）
 */
router.post('/detail/:id/move', async (req, res) => {
  try {
    const { id } = req.params;
    const newParent = typeof req.body.parentRef === 'string' ? req.body.parentRef : '';

    const scene = await Scene.findOne(buildIdQuery(id));
    if (!scene) {
      return ResponseUtil.error(res, '场景不存在', 404);
    }
    const oldParent = scene.parentRef || '';
    if (newParent === oldParent) {
      return ResponseUtil.success(res, { moved: 0, scene }, '父级未变化');
    }
    if (newParent === scene.sceneId) {
      return ResponseUtil.error(res, '不能移动到自身之下', 400);
    }

    // 目标父级校验：存在 / 未废弃
    if (newParent) {
      const parent = await Scene.findOne({ gameId: scene.gameId, sceneId: newParent }, { sceneId: 1, deprecated: 1 }).lean();
      if (!parent) {
        return ResponseUtil.error(res, `目标父级不存在：${newParent}`, 400);
      }
      if (parent.deprecated) {
        return ResponseUtil.error(res, `目标父级已废弃：${newParent}`, 400);
      }
    }

    // 统计受影响子树规模（BFS 沿 parentRef 链）供确认与日志
    const descendants = [];
    const queue = [scene.sceneId];
    while (queue.length) {
      const cur = queue.shift();
      const children = await Scene.find({ gameId: scene.gameId, parentRef: cur }, { sceneId: 1, depth: 1, parentRef: 1 }).lean();
      for (const c of children) {
        descendants.push(c);
        queue.push(c.sceneId);
      }
    }

    // 改 parentRef + 保存（模型钩子完成父级存在/环检测/parentPath/depth 重算）
    scene.parentRef = newParent;
    try {
      await scene.save();
    } catch (hookErr) {
      return ResponseUtil.error(res, `移动被拒绝：${hookErr.message}`, 400);
    }

    // 级联重算子孙 depth（parentPath 恒等于 parentRef，无需改写；仅 depth 随祖先链变化）
    // 注：有意用 updateOne $set 绕过 pre-save 钩子——此处只重算派生缓存 depth，
    //     层级关系已由上面的 save() 走完整校验；子孙自身 parentRef 未变，无需重复环检测
    let cascaded = 0;
    for (const d of descendants) {
      const parentDoc = d.parentRef === scene.sceneId
        ? scene
        : await Scene.findOne({ gameId: scene.gameId, sceneId: d.parentRef || d.parentPath }, { depth: 1 }).lean();
      const newDepth = (parentDoc ? parentDoc.depth : 1) + 1;
      // ★★TD-20261116-SM5-DEPTHTABLE 甲轻量哨（雷裁·WATCH-20261116-SM5 面③）：级联重算出 depth≥7 ⇒
      //   落一行 warn（不挡——丙案上限闸候世界观定音·今日表外=0·warn 不阻塞与 cfgMissing 同族）。
      if (newDepth >= 7) {
        Logger.warn(`[Scenes] ★移动级联重算产出 depth=${newDepth}（表外·六层表未覆盖·warn 不挡）: ${d.sceneId}`);
      }
      if (newDepth !== d.depth) {
        await Scene.updateOne({ _id: d._id }, { $set: { depth: newDepth } });
        cascaded++;
      }
    }

    // 拓扑缓存失效（层级变化影响树形消费）
    try {
      const SceneTopologyService = require('../services/sceneTopologyService');
      SceneTopologyService.clearCache(scene.gameId);
    } catch (e) { /* 缓存清理失败不阻断 */ }
    SceneNameResolver.clearCache(scene.gameId); // GW-013 工序4

    Logger.info(`[Scenes] 移动子树: ${scene.sceneId} | ${oldParent || '(根)'} → ${newParent || '(根)'} | 子孙 ${descendants.length} 个（depth 重算 ${cascaded}）`);
    ResponseUtil.success(res, {
      moved: 1 + descendants.length,
      scene: scene.toObject(),
      oldParent,
      newParent,
      descendants: descendants.map(d => d.sceneId)
    }, `已移动「${scene.sceneName}」（含 ${descendants.length} 个子场景；sceneId 不变，所有引用保持有效）`);
  } catch (error) {
    Logger.error('移动场景失败:', error);
    ResponseUtil.error(res, '移动失败', 500);
  }
});

/**
 * @DELETE /api/scenes/detail/:id
 * 删除场景（硬删）
 * GW-013 定音（2026-08-18 雷）：硬删保留（测试清理等场景需要），但拒绝删有子孙/有引用的节点——
 * 防孤儿子孙链（子孙 parentRef 悬空后保存必抛错）与邻接边断指。有引用时改用 deprecated 标记。
 */
router.delete('/detail/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const idQuery = buildIdQuery(id);

    const scene = await mongoose.connection.db.collection('scenes').findOne(idQuery);
    if (!scene) {
      return ResponseUtil.error(res, '场景不存在', 404);
    }

    // 守卫 1：有子孙（parentRef 指向本场景）→ 拒绝硬删
    const childCount = await Scene.countDocuments({ gameId: scene.gameId, parentRef: scene.sceneId });
    if (childCount > 0) {
      return ResponseUtil.error(res, `拒绝硬删：本场景有 ${childCount} 个子场景（先移动/处理子场景，或改用废弃标记）`, 400);
    }

    // 守卫 2：有入向引用（其他场景的邻接边指向本场景）→ 拒绝硬删
    const inboundRefs = await Scene.find(
      { gameId: scene.gameId, sceneId: { $ne: scene.sceneId }, 'adjacentScenes.sceneId': scene.sceneId },
      { sceneId: 1, sceneName: 1 }
    ).limit(5).lean();
    if (inboundRefs.length > 0) {
      const names = inboundRefs.map(s => s.sceneName || s.sceneId).join('、');
      return ResponseUtil.error(res, `拒绝硬删：${inboundRefs.length} 个场景的邻接边指向本场景（${names}）——先清理邻接边，或改用废弃标记`, 400);
    }

    await mongoose.connection.db.collection('scenes').deleteOne(idQuery);
    SceneNameResolver.clearCache(scene.gameId); // GW-013 工序4
    // W-B-0b R8（B-16）：删除场景同步失效拓扑缓存——对齐 move 端点（本文件 :350-353），防亡魂缓存残留 5min TTL
    try {
      const SceneTopologyService = require('../services/sceneTopologyService');
      SceneTopologyService.clearCache(scene.gameId);
    } catch (e) { /* 缓存清理失败不阻断 */ }
    try {
      // TD-TERRITORY-WA：删场景后疆域悬挂自愈（剪 faction.territory.nodes 悬挂项 + 清残留缓存）
      const TerritoryService = require('../services/territoryService');
      await TerritoryService.syncTerritoryCache(scene.gameId);
    } catch (e) { Logger.warn('[Scenes] 疆域自愈失败:', e.message); /* W-B-0b R12（B-20）：降级不阻塞删除主流程，但必须可观测 */ }
    ResponseUtil.success(res, null, '场景已删除');
  } catch (error) {
    Logger.error('删除场景失败:', error);
    ResponseUtil.error(res, '删除失败', 500);
  }
});

/**
 * @DELETE /api/games/:gameId/scenes/topology/cache
 * 清除 SceneTopologyService 缓存（场景编辑器修改拓扑后调用）
 */
router.delete('/:gameId/scenes/topology/cache', async (req, res) => {
  try {
    const gameId = await resolveGameId(req.params.gameId);
    if (!gameId) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    const SceneTopologyService = require('../services/sceneTopologyService');
    SceneTopologyService.clearCache(gameId);
    ResponseUtil.success(res, { gameId }, '拓扑缓存已清除');
  } catch (error) {
    Logger.error('清除拓扑缓存失败:', error);
    ResponseUtil.error(res, '清除失败', 500);
  }
});

/**
 * @GET /api/scenes/hexagram/bearing-options
 * 获取后天八卦方位选项（供场景编辑器下拉选择）
 */
router.get('/hexagram/bearing-options', async (req, res) => {
  try {
    const options = SceneHexagramDeriver.getBearingOptions();
    ResponseUtil.success(res, options);
  } catch (error) {
    Logger.error('获取方位选项失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @GET /api/scenes/hexagram/dimensions
 * 获取六观维度定义
 */
router.get('/hexagram/dimensions', async (req, res) => {
  try {
    const dimensions = SceneHexagramDeriver.getSixViewDimensions();
    ResponseUtil.success(res, dimensions);
  } catch (error) {
    Logger.error('获取六观维度失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @GET /api/scenes/:id/hexagram/upper-trigram
 * 为指定场景推导上卦（天盘）
 * 根据场景深度和历法锚点时间自动推导
 */
router.get('/:id/hexagram/upper-trigram', async (req, res) => {
  try {
    const { id } = req.params;
    const scene = await Scene.findById(id);
    if (!scene) {
      return ResponseUtil.error(res, '场景不存在', 404);
    }

    // 计算场景深度（sceneId 中 '/' 的数量 + 1）
    const depth = (scene.sceneId || '').split('/').filter(Boolean).length || 1;

    // 获取游戏历法配置（★A-1 收口：改走单一读路径 `resolveAnchorTime`·判据见该模块头注）
    const { anchorTime } = await resolveAnchorTime(scene.gameId, { tag: 'GET 上卦预览' });

    const result = SceneHexagramDeriver.deriveUpperTrigram(depth, anchorTime);

    ResponseUtil.success(res, {
      sceneId: scene.sceneId,
      sceneName: scene.sceneName,
      depth,
      anchorTime,
      upperTrigram: result
    });
  } catch (error) {
    Logger.error('推导上卦失败:', error);
    ResponseUtil.error(res, '推导失败', 500);
  }
});

/**
 * @POST /api/scenes/:id/hexagram/derive-views
 * AI 推导六观 — 将场景描述拆解为六个空间维度
 * Body: { description?, hexagramName?, aiSettings }
 */
router.post('/:id/hexagram/derive-views', async (req, res) => {
  try {
    const { id } = req.params;
    const { description, hexagramName, aiSettings } = req.body;

    if (!aiSettings?.apiKey) {
      return ResponseUtil.error(res, '请提供 AI 配置（apiKey）', 400);
    }

    const scene = await Scene.findById(id);
    if (!scene) {
      return ResponseUtil.error(res, '场景不存在', 404);
    }

    // 使用传入的描述或场景已有描述
    const desc = description || scene.description || '';
    const hexName = hexagramName || scene.hexagram?.name || '未指定';

    const views = await SceneHexagramDeriver.deriveSixViewsWithAI(desc, hexName, aiSettings);

    ResponseUtil.success(res, {
      sceneId: scene.sceneId,
      hexagramName: hexName,
      sixViews: views
    });
  } catch (error) {
    Logger.error('AI 推导六观失败:', error.message);
    ResponseUtil.error(res, error.message || '推导失败', 500);
  }
});

/**
 * @GET /api/scenes/:id/hexagram/full
 * 推导完整卦象（上下卦 + 卦名）
 * Query: bearing（方位，可选，默认使用场景已保存的 bearing）
 */
router.get('/:id/hexagram/full', async (req, res) => {
  try {
    const { id } = req.params;
    const { bearing } = req.query;

    const scene = await Scene.findById(id);
    if (!scene) {
      return ResponseUtil.error(res, '场景不存在', 404);
    }

    const depth = (scene.sceneId || '').split('/').filter(Boolean).length || 1;
    // ★A-1 收口：改走单一读路径 `resolveAnchorTime`（判据见该模块头注）
    const { anchorTime } = await resolveAnchorTime(scene.gameId, { tag: 'GET 全卦预览' });

    // 优先使用传入的方位，否则使用场景已保存的
    const useBearing = bearing || scene.bearing || '';

    const result = SceneHexagramDeriver.deriveFullHexagram(depth, useBearing, anchorTime);

    ResponseUtil.success(res, {
      sceneId: scene.sceneId,
      sceneName: scene.sceneName,
      depth,
      bearing: useBearing,
      anchorTime,
      hexagram: result
    });
  } catch (error) {
    Logger.error('推导完整卦象失败:', error);
    ResponseUtil.error(res, '推导失败', 500);
  }
});

/**
 * @GET /api/scenes/:sceneId/characters
 * 获取某时辰在场角色
 * Query: hour, gameId, saveId
 * Query（可选·优先于存档）: year, month, day, activeEvents, playerFavor, playerTrust
 *
 * ★★2026-09-21 口径收敛（雷定音「治本」）：**本路由只保留一套在场判定**
 *   缘起：雷实测截图 —— 侧栏「银蕊 · 坊市主街」而舞台「此处无人在场」、无 CG。根由：
 *   本路由原有**两条路**：
 *     · 有 `year/month/day` ⇒ 走 `ScheduleService.querySchedule`（层合并·优先级栈）
 *     · 缺 `year/month/day` ⇒ **legacy 分支**：只读 `schedule.baseSchedule.get(hour)`
 *   而前端三处调用（`main.js`/`panels.js`）**只传 `hour`** ⇒ 生产**一直走 legacy**：
 *     · 不走层合并 ⇒ **不回落全局档**；
 *     · 于是写侧（决断/回写）为 `saveId` 建起的**空底稿档级档**（`baseSchedule` 为空 Map）
 *       会把全局档的底稿**整条遮蔽** ⇒ 该角色在场恒为 0（★层合并注释里预言过的病，legacy 不兜）。
 *   ⇒ 现：**缺什么就从存档 `worldState.gameTime` 补什么**，一律走优先级栈。
 *   ★与下方"位移合并"段**同源取值**（那段本就已按存档回填 gameTime）——两处口径就此合一。
 *   ★不新增写链、不改 `querySchedule` 语义（判例㉑ 单口径；本改动只为去掉"第二套在场判定"）。
 */
router.get('/:sceneId/characters', async (req, res) => {
  try {
    const { sceneId } = req.params;
    const { hour, gameId, saveId, year, month, day, activeEvents, playerFavor, playerTrust } = req.query;
    
    if (!gameId) {
      return ResponseUtil.error(res, '需要 gameId 参数', 400);
    }
    
    // ★存档**只读一次**：同时供「来路（yaoHistory）」「时间回填」「位移合并」三处用
    //   （原实现读了两次 UserSave ⇒ 现已合并；只读·不影响写链）
    let saveDoc = null;
    if (saveId) {
      try {
        saveDoc = await UserSave.findById(saveId)
          .select('data.characterStates data.worldState.gameTime data.worldState.runtimeState')
          .lean();
      } catch (e) {
        Logger.warn('[Scenes] 读存档失败（时间/来路回填降级）:', e.message);
      }
    }
    const saveGameTime = saveDoc?.data?.worldState?.gameTime || null;
    
    // ★★时间口径：**参数优先，缺则存档回填**（不再是"缺就退化成裸底稿"）
    const hasParamsTime = year !== undefined && month !== undefined && day !== undefined;
    const timeSource = hasParamsTime ? 'params' : (saveGameTime ? 'save' : 'hour-only');
    const hourFromParams = hour !== undefined ? parseInt(hour) : NaN;
    const hourIndex = Number.isFinite(hourFromParams)
      ? hourFromParams
      : (Number.isFinite(saveGameTime?.hour) ? saveGameTime.hour : 0);
    // ★有年月日 ⇒ 用参数的（hour 仍以参数/存档为准）；只有辰 ⇒ 至少把 hour 传准
    //   （`querySchedule` 对缺年月日是安全的：`nowChenKey` 退化为空 ⇒ `scope='chen'` 一律不命中，
    //    不会"把一次变当成永久"——"不许永久的临时"得以保持）
    const gameTime = hasParamsTime
      ? { year: parseInt(year), month: parseInt(month), day: parseInt(day), hour: hourIndex }
      : (saveGameTime
          ? { year: saveGameTime.year, month: saveGameTime.month, day: saveGameTime.day, hour: hourIndex }
          : { hour: hourIndex });
    
    // P2-4：按 saveId 加载日程；优先使用 saveId 特定日程，回退到全局日程（saveId 为空）
    const [saveSpecificSchedules, globalSchedules] = await Promise.all([
      saveId ? CharacterSchedule.find({ gameId, saveId }) : [],
      CharacterSchedule.find({ gameId, saveId: null })
    ]);
    const scheduleMap = new Map();
    globalSchedules.forEach(s => scheduleMap.set(s.characterId, s));
    saveSpecificSchedules.forEach(s => scheduleMap.set(s.characterId, s));
    const characterSchedules = Array.from(scheduleMap.values());
    // ★B-3a（2026-10-30 雷令）：**候选来源与 P-1 共用同一纯函数**（日程全集 ∪ 账 A 位移记录者）。
    //   本路由原候选只来自 characterSchedules ⇒「有位移无日程者：对话侧认得、舞台永远看不到」（D-1）。
    const DialogueService = require('../services/dialogueService');
    let candidates = DialogueService.collectPresenceCandidates({ saveData: saveDoc?.data, schedules: characterSchedules });
    const scheduleByCid = new Map(characterSchedules.map(s => [String(s.characterId), s]));

    // ══════════════════════════════════════════════════════════════════════
    // ★TD-20261106-ACTION-DOMAIN-P3 §一 P3-3：**行动层**——"她自己走完了"（arrived/present）也要进在场候选
    //   · ★**批量一次查询**（`mapArrivedScene` 打一次 `{saveId, status:{$in:['arrived','present']}}`）
    //     ⇒ **不在逐人循环里查库**（令 §一 ★性能）；
    //   · 判据**复用** `characterPositionAuthority.applyDisplacementToPresence` 的同一合并器（下面传
    //     `arrivedScenes`）——★**不新造第二套在场判定**（判例㉑ 单口径）；
    //   · 顺序：位移（同行·即时物理）→ 行动（已到）→ 日程（底）；位移生效者**不参与**行动层；
    //   · 失败降级：按"无已到"继续（**留痕**），舞台照旧按位移/日程判定（行动域故障不许拖垮舞台）。
    //   ★本段**只读**：不写 save / 不写 actions / 不写位置（令 §六-4）。
    // ══════════════════════════════════════════════════════════════════════
    let arrivedScenes = null;
    if (saveId) {
      try {
        const { ActionQueryService } = require('../services/actionQueryService');
        arrivedScenes = await ActionQueryService.mapArrivedScene({ saveId });
        // ★「并入在场候选」：只把**已到者**的 id 并进 candidates（去重·保序，原候选一份不动）
        if (arrivedScenes && arrivedScenes.size) {
          const merged = candidates.slice();
          const seen = new Set(merged.map(c => String(c)));
          for (const cid of arrivedScenes.keys()) {
            const id = String(cid);
            if (seen.has(id)) continue;
            seen.add(id);
            merged.push(id);
          }
          candidates = merged;
        }
      } catch (e) {
        arrivedScenes = null;
        Logger.warn('[Scenes] 行动层读口降级（按无已到·舞台仍按位移/日程判定）:', e.message);
      }
    }
    
    // 从角色 canonical 数据补充 displayName，防止 schedule.characterName 为空
    const characterIds = characterSchedules.map(s => s.characterId).filter(Boolean);
    const characterNameMap = new Map();
    if (characterIds.length > 0) {
      const characters = await Character.find({ _id: { $in: characterIds }, gameId }).lean();
      characters.forEach(c => characterNameMap.set(c._id, c.name));
    }
    // ★B-3a：候选含"无日程的位移-only 者" ⇒ 名字也必须补（批量一次查，不许循环内查库）
    const extraIds = candidates.filter(cid => !scheduleByCid.has(String(cid)));
    if (extraIds.length) {
      const extraDocs = await Character.find({ _id: { $in: extraIds }, gameId }).select('_id name').lean();
      extraDocs.forEach(c => { characterNameMap.set(String(c._id), c.name); characterNameMap.set(c._id, c.name); });
    }
    
    // ★★P3b 读侧传参（2026-09-21·雷批「先补 P3b 剩下的一半」）：
    //   把每个角色的「**最近这次变**」（`characterStates.<cid>.yaoHistory` 末条 ⇒ `{beadId, changedYao}`）
    //   送进读口 —— ★不传 ⇒ `condition.yaoChange` **永不命中** ⇒ **决断落档后在界面上永不可见**
    //   （2026-09-21 Playwright 实测实证：`source=base`·`activity` 是底稿）。
    //   ★`scope='chen'` 的"仅同辰有效"由 `querySchedule → findSpecialSchedule` 依 `originYaoChange.chenKey` 判定
    //   （本处只负责"把末条变送进去"·**不在此重写范围语义**·判例㉑ 单口径）。
    //   ★2026-09-21 口径收敛：来路口径**只此一处**（`decisionTrace.lastYaoChangeMap`）——
    //     与对话/VRC 读口（`dialogueService._getPresentCharacters`）共用同一函数，
    //     防"一边传变一边不传 ⇒ 舞台有她、对话链当她不在"（雷实测事故同族·判例㉑ 单口径）。
    const yaoChangeMap = DecisionTrace.lastYaoChangeMap(saveDoc?.data);
    const yaoChangeOf = (cid) => yaoChangeMap.get(String(cid)) || null;

    const presentCharacters = [];

    // === 唯一在场判定：完整优先级栈（创作者锁定 > 特殊日程 ∨ 爻变 > 关系动态 > 基础日程）===
    // ★原「legacy 分支」已删（2026-09-21）：缺年月日时由存档回填时间后再走**同一条路**。
    const activeEventList = activeEvents
      ? activeEvents.split(',').map(e => e.trim()).filter(Boolean)
      : [];

    for (const cid of candidates) {
      const schedule = scheduleByCid.get(String(cid));
      // ★B-3a：无日程者不进这里的"日程裁决"；由下方 `applyDisplacementToPresence` 用同一 candidates 合并（metaOf 给「在此地逗留」）
      if (!schedule) continue;
      // ACT-D: 优先从存档状态构建 playerContext，查询参数仍可覆盖
      let playerContext = {};
      if (saveId) {
        const ctxFromSave = await ScheduleService.buildPlayerContext(saveId, schedule.characterId);
        if (ctxFromSave) {
          playerContext = { ...ctxFromSave };
        }
      }
      //   ★★2026-09-21（甲案·雷定音）：**L1 不再注入 `playerFavor`/`playerTrust`** ——
      //     它们是「数值阈值影响她的行动」的**入参通道**，正落在 `元册 16-去数值化宪章`
      //     §3.1 **禁止#2**（用数值阈值触发剧情）的射程内。
      //     ★**零影响**：全前端**从不传**这两个参数（`public/js` grep 零命中·暗卫普查实证）。
      //   ★ 关系层仍可经 `buildPlayerContext` 的 **`relationshipFlags`** 通道生效
      //     （那是宪章 Phase 2/3 指定的**合法替代**）——见 `scheduleService.buildPlayerContext`。
      const result = await ScheduleService.querySchedule({
        characterId: schedule.characterId,
        gameId,
        saveId,
        gameTime,
        playerContext,
        activeEvents: activeEventList,
        yaoChange: yaoChangeOf(schedule.characterId)      // ★P3b：把"最近这次变"送进读口
      });

      if (result.location === sceneId) {
        presentCharacters.push({
          characterId: result.characterId,
          characterName: schedule.characterName || characterNameMap.get(schedule.characterId) || '无名',
          activity: result.activity,
          interactable: result.interactable,
          dialogueContext: result.dialogueContext,
          source: result.source,
          overrideReason: result.overrideReason || null
        });
      }
    }
    
    // ★★S1③（TD-20260916-COMPANION-FIX·U-8）：**在场判定单一口径** ——
    //   本路由原先是"**第二处**在场判定"（只按日程算）⇒ 同行后她仍被算在旧场景（影子权威）。
    //   现：日程算出 `presentCharacters` 后，交 `characterPositionAuthority` 做**位移合并**：
    //     位移生效且=本场景 ⇒ 必在；位移生效且≠本场景 ⇒ 剔除；位移失效（跨辰）⇒ 完全听日程。
    let characters = presentCharacters;
    let presenceMeta = null;
    if (saveId) {
      try {
        const PositionAuthority = require('../services/characterPositionAuthority');
        // ★2026-09-21 口径收敛：复用上面已读的 `saveDoc` + 已解析的 `gameTime`
        //   （原实现此处**自己又读一次 UserSave 并自己再判一次时间口径** ⇒ 与上面那份是两份判据）
        const saveData = saveDoc?.data || {};
        // ★B-3a：合并器候选 = 同一份 candidates（含位移-only 者）
        const candidateIds = candidates;
        const metaOf = (cid) => {
          const s = scheduleByCid.get(String(cid));
          if (!s) return { characterName: characterNameMap.get(String(cid)) || characterNameMap.get(cid) || '无名', activity: '在此地逗留' };  // A-20 口径
          return { characterName: s.characterName || characterNameMap.get(cid) || characterNameMap.get(String(cid)) || '无名', activity: '' };
        };
        const merged = PositionAuthority.applyDisplacementToPresence({
          saveData, gameTime, sceneId, presentFromSchedule: characters, candidateIds, metaOf,
          // ★P3-3 行动层（已到者）：与位移层**同一合并器**、同一 candidates 口径
          arrivedScenes
        });
        characters = merged.characters;
        presenceMeta = { movedIn: merged.movedIn, movedOut: merged.movedOut };
      } catch (e) {
        Logger.warn('[Scenes] 位置权威合并失败（回退纯日程判定）:', e.message);
      }
    }

    ResponseUtil.success(res, {
      sceneId,
      hour: hourIndex,
      // ★2026-09-21：本路由**恒定**走优先级栈（缺时间已由存档回填）⇒ 恒 true；
      //   `timeSource` 说明这份时间**从哪来**（params | save | hour-only），供实测对账。
      priorityStackEnabled: true,
      timeSource,
      characters,
      // ★位移观测面（供前端/实测对账："她为什么在这儿/为什么不在"）
      presenceMeta
    });
  } catch (error) {
    Logger.error('获取在场角色失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @GET /api/scenes/:sceneId/moment
 * 查询场景在"此刻此地"的瞬时天象叠加状态
 */
router.get('/:sceneId/moment', async (req, res) => {
  try {
    const { sceneId } = req.params;
    const { gameId, saveId } = req.query;

    // 查询场景（支持 _id 和 sceneId 两种）
    let scene;
    if (mongoose.Types.ObjectId.isValid(sceneId)) {
      scene = await Scene.findById(sceneId).lean();
    }
    if (!scene) {
      scene = await Scene.findOne({ sceneId }).lean();
    }
    if (!scene) {
      return ResponseUtil.error(res, '场景不存在', 404);
    }

    // ── 获取天象（含 fallback 实时推导）──
    let celestial = null;
    let celestialSource = 'none';

    if (saveId && gameId) {
      try {
        const save = await UserSave.findOne({ _id: saveId, gameId }).select('data.worldState').lean();
        const cached = save?.data?.worldState?.celestial;
        if (cached && cached.layers && cached.composite) {
          celestial = cached;
          celestialSource = 'cached';
        }
      } catch (e) {
        Logger.warn('[SceneRoute::Moment] 读取存档天象失败:', e.message);
      }
    }

    if (!celestial) {
      const TimeEngine = require('../services/timeEngine');
      const regionPath = scene.sceneId ? scene.sceneId.split('/') : ['dahuang', 'jiuqiu'];

      // 优先使用存档实际 gameTime，避免新存档与 /map-state 初始时间不一致
      let gameTime = { year: 1, month: 1, day: 1, hour: 0 };
      if (saveId && gameId) {
        try {
          const save = await UserSave.findOne({ _id: saveId, gameId }).select('data.worldState.gameTime').lean();
          const gt = save?.data?.worldState?.gameTime;
          if (gt) {
            gameTime = {
              year: gt.year ?? 1,
              month: gt.month ?? 1,
              day: gt.day ?? 1,
              hour: gt.hour ?? 0,
              elapsedHours: gt.elapsedHours ?? 0
            };
          }
        } catch (e) {
          Logger.warn('[SceneRoute::Moment] 读取存档 gameTime 失败:', e.message);
        }
      }

      const celestialGameTime = {
        currentWeather: 'CLEAR',
        season: TimeEngine._deriveSeason(gameTime.month),
        hourIndex: gameTime.hour,
        day: gameTime.day,
        month: gameTime.month,
        lunarDay: gameTime.day
      };
      celestial = celestialEngine.deriveCurrentCelestial(celestialGameTime, regionPath);
      celestialSource = 'derived';
    }

    // ── 计算刻象重卦 ──
    let momentHexagram = null;
    try {
      momentHexagram = celestialEngine.deriveMomentHexagram(scene, celestial);
    } catch (e) {
      Logger.warn('[SceneRoute::Moment] 刻象推导失败:', e.message);
    }

    // ── 六爻视野叠加 ──
    let updatedSixViews = null;
    if (scene.sixViews) {
      try {
        updatedSixViews = celestialEngine.applyCelestialToSixViews(scene.sixViews, celestial);
      } catch (e) {
        Logger.warn('[SceneRoute::Moment] 六观叠加失败:', e.message);
      }
    }

    // ── 合成氛围 ──
    const atmosphereParts = [
      scene.atmosphere || '',
      celestial.layers?.hour?.atmosphere || '',
      celestial.composite?.atmosphere || '',
      momentHexagram?.imagery || ''
    ].filter(part => part && part.trim().length > 0);
    const atmosphere = atmosphereParts.join('；');

    ResponseUtil.success(res, {
      ...scene,
      momentHexagram: momentHexagram || {
        name: null, symbol: null, upperTrigram: null,
        lowerTrigram: null, imagery: null, primordialNumber: null, alias: null
      },
      sixViews: updatedSixViews || scene.sixViews || {
        visual: '', auditory: '', olfactory: '', tactile: '', mental: '', spiritual: ''
      },
      atmosphere: atmosphere || scene.atmosphere || '',
      celestial: {
        year: {
          hex: celestial.layers.year.hex,
          douHandle: celestial.layers.year.douHandle,
          season: celestial.layers.year.season,
          element: celestial.layers.year.element
        },
        month: {
          hex: celestial.layers.month.hex,
          phase: celestial.layers.month.phase
        },
        day: {
          hex: celestial.layers.day.hex,
          weather: celestial.layers.day.weather,
          element: celestial.layers.day.element
        },
        hour: {
          hex: celestial.layers.hour.hex,
          branch: celestial.layers.hour.branch,
          qi: celestial.layers.hour.qi,
          element: celestial.layers.hour.element
        },
        composite: {
          trigram: celestial.composite.trigram,
          hexagram: celestial.composite.hexagram,
          element: celestial.composite.element,
          description: celestial.composite.description
        }
      },
      _meta: {
        sceneId: scene._id?.toString() || scene.sceneId,
        celestialSource,
        overlayApplied: !!momentHexagram,
        timestamp: new Date().toISOString()
      }
    });
  } catch (error) {
    Logger.error('[SceneRoute::Moment] 获取场景 moment 失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @POST /api/scenes/:id/fission
 * 执行卦象裂变
 */
router.post('/:id/fission', async (req, res) => {
  try {
    const { id } = req.params;
    const { parentYao, sceneId, sceneName, bearing, functionDesc, deriveHexagram, deriveViews, isCutoff } = req.body;

    // ★AICFG-G1（D2'-4a）：optionalAuth 挂載下 req.userId 可能有也可能没有——有才解析
    //   用户 AI 配置透传给六观推导；无 userId / 解析失败 ⇒ 不传 aiConfig，
    //   行为与改前逐字一致（落 env、无 key 走兜底）。
    let aiConfig = null;
    if (req.userId) {
      try {
        aiConfig = await AIConfigResolver.getUserAISettings(req.userId);
      } catch (cfgErr) {
        Logger.warn('[Scenes] 裂变解析用户 AI 配置失败，按无配置继续:', cfgErr.message);
      }
    }

    const child = await SceneFissionService.fission(id, {
      parentYao, sceneId, sceneName, bearing, functionDesc,
      deriveHexagram: deriveHexagram !== false,
      deriveViews: deriveViews !== false,
      isCutoff,
      ...(aiConfig ? { aiConfig } : {})
    });

    SceneNameResolver.clearCache(child.gameId); // GW-013 工序4/契约暗卫：裂变创建新 sceneName 后展示名缓存失效
    // ★TD-20261027-D4-P0：裂变新增子场景后清拓扑缓存（否则 5min 内不在域型耗时索引里）
    SceneTopologyService.clearCache(child.gameId);
    ResponseUtil.success(res, child, '卦象裂变成功', 201);
  } catch (error) {
    Logger.error('卦象裂变失败:', error);
    ResponseUtil.error(res, error.message || '裂变失败', 400);
  }
});

/**
 * @POST /api/scenes/:id/fission/preview
 * 预览裂变结果（不创建）
 */
router.post('/:id/fission/preview', async (req, res) => {
  try {
    const { id } = req.params;
    // ★AICFG-G1（D2'-4a·preview 支）：与 fission 同一口径——有 req.userId 才 resolver，
    //   无/失败 ⇒ options 不带 aiConfig 键，行为与改前逐字一致。
    let aiConfig = null;
    if (req.userId) {
      try {
        aiConfig = await AIConfigResolver.getUserAISettings(req.userId);
      } catch (cfgErr) {
        Logger.warn('[Scenes] 裂变预览解析用户 AI 配置失败，按无配置继续:', cfgErr.message);
      }
    }
    const preview = await SceneFissionService.preview(id, { ...req.body, ...(aiConfig ? { aiConfig } : {}) });
    ResponseUtil.success(res, preview);
  } catch (error) {
    Logger.error('裂变预览失败:', error);
    ResponseUtil.error(res, error.message || '预览失败', 400);
  }
});

module.exports = router;
