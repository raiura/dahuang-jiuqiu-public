/**
 * Gallery V2.0 Routes
 * 世界角色CG自由拓展系统 API
 */

const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const GalleryV2 = require('../models/gallery-v2');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const authMiddleware = require('../middleware/auth');

// ===== 智能匹配接口（核心）- 必须在 /:id 之前定义 =====

/**
 * POST /api/gallery/v2/match
 * 智能匹配CG（核心API）
 */
router.post('/match', authMiddleware.optionalAuth, async (req, res) => {
  try {
    const { gameId, characterId, context, options = {} } = req.body;

    if (!gameId) {
      return ResponseUtil.error(res, 'gameId 不能为空', 400);
    }

    const {
      scene = '',
      emotion = '',
      action = '',
      relationshipState = {},
      currentCG = null
    } = context || {};

    // 构建查询条件
    let query = { gameId };

    // 获取所有候选CG
    let candidates = await GalleryV2.find(query);

    // 如果指定了角色，也获取该角色的专属CG
    if (characterId) {
      const charCGs = await GalleryV2.find({ gameId, characterId });
      // 合并并去重
      const existingIds = new Set(candidates.map(c => c._id));
      charCGs.forEach(cg => {
        if (!existingIds.has(cg._id)) candidates.push(cg);
      });
    }

    // 如果没有候选CG，返回空结果
    if (candidates.length === 0) {
      return ResponseUtil.success(res, {
        matches: [],
        suggestedSwitch: false,
        reason: '没有可用的CG'
      });
    }

    // ★★FAVORCLEAN F-2（2026-12-14）· **死门标注**（只明标：不修行为、不接新数值）：
    //   下方 `cg.checkConstraints(relationshipState)` 的 `minFavor/maxFavor` 门读 `relationshipState.favor`，
    //   而本路由的 `relationshipState` 来自请求体 `context.relationshipState`（缺省 `{}`）——
    //   两个活前端调用点均不传：`public/js/main-window/renderer.js` 的 `loadGalleryCGs`（只传 `{emotion, currentCG}`）
    //   与 `gallery-service.js` 的 `preloadCharacterCGs`（`getCharacterCG(id)` 无 context）；
    //   `gallery-service.js` 的 `getCharacterCG` 仅透传 `context.relationshipState || {}`；全仓无生产者（`public/js/game/**` 为废弃 V2）。
    //   ⇒ 该门与 `playerMovementBeadService` ③ 档同构 = **活读口 + 无喂值 = 死判定**（`INV-20261214-FAVOR-DEADBRANCH` §六 R-1）。
    //   锚：`tests/favor-deadbranch-cleanup.test.js` FC-3。若修（接数值/改判据）须另令。
    // 计算匹配分数
    const scoredMatches = candidates.map(cg => {
      // 检查约束条件
      const constraintCheck = cg.checkConstraints ? cg.checkConstraints(relationshipState) : { allowed: true };

      if (!constraintCheck.allowed) {
        return {
          ...cg,
          matchScore: 0,
          blocked: true,
          blockReason: constraintCheck.reason
        };
      }

      // 计算匹配分数
      const matchResult = cg.calculateMatchScore ? cg.calculateMatchScore({
        scene,
        emotion,
        action,
        relationshipState
      }) : { score: 0, details: [], probability: 1 };

      return {
        ...cg,
        matchScore: matchResult.score,
        matchDetails: matchResult.details,
        probability: matchResult.probability
      };
    });

    // 过滤掉被阻止的，并按分数排序
    const validMatches = scoredMatches
      .filter(m => !m.blocked && m.matchScore > 0)
      .sort((a, b) => b.matchScore - a.matchScore);

    // 应用概率过滤
    const probabilisticMatches = validMatches.filter(m => {
      if (m.probability >= 1) return true;
      return Math.random() < m.probability;
    });

    // 确定是否建议切换
    const topMatch = probabilisticMatches[0];
    let suggestedSwitch = false;
    let confidence = 0;

    if (topMatch) {
      // 如果匹配度足够高，且不是当前CG，建议切换
      confidence = Math.min(topMatch.matchScore / 10, 1); // 归一化到0-1
      suggestedSwitch = confidence > 0.5 && topMatch._id !== currentCG;

      // 增加使用次数统计
      if (GalleryV2.findByIdAndUpdate) {
        GalleryV2.findByIdAndUpdate(topMatch._id, {
          $inc: { 'metadata.usageCount': 1 }
        }).catch(() => {});
      }
    }

    ResponseUtil.success(res, {
      matches: probabilisticMatches.slice(0, options.maxResults || 3),
      topMatch: topMatch || null,
      suggestedSwitch,
      confidence: Math.round(confidence * 100) / 100,
      context: { scene, emotion, action },
      totalCandidates: candidates.length,
      validMatches: validMatches.length
    });

  } catch (error) {
    Logger.error('CG匹配失败:', error);
    ResponseUtil.error(res, 'CG匹配失败', 500);
  }
});

/**
 * POST /api/gallery/v2/test-match
 * 测试CG匹配效果（供settings界面使用）
 */
router.post('/test-match', authMiddleware.optionalAuth, async (req, res) => {
  try {
    const { gameId, testScenes, characterId } = req.body;

    if (!gameId || !testScenes || !Array.isArray(testScenes)) {
      return ResponseUtil.error(res, '参数错误', 400);
    }

    // 获取所有CG
    let query = { gameId };
    if (characterId) query.characterId = characterId;

    const allCGs = await GalleryV2.find(query);

    // 对每个测试场景进行匹配
    const results = testScenes.map(scene => {
      const matches = allCGs.map(cg => {
        const result = cg.calculateMatchScore ? cg.calculateMatchScore({
          scene,
          emotion: '',
          action: ''
        }) : { score: 0, details: [] };

        return {
          id: cg._id,
          name: cg.name,
          score: result.score,
          details: result.details,
          url: cg.url
        };
      }).sort((a, b) => b.score - a.score);

      return {
        scene,
        topMatches: matches.slice(0, 3),
        allMatches: matches.length
      };
    });

    ResponseUtil.success(res, {
      testScenes: results,
      totalCGs: allCGs.length
    }, '测试完成');

  } catch (error) {
    Logger.error('CG匹配测试失败:', error);
    ResponseUtil.error(res, '测试失败', 500);
  }
});

/**
 * GET /api/gallery/v2/character/:characterId
 * 获取角色的所有CG（基础8表情 + 图库拓展）
 */
router.get('/character/:characterId', authMiddleware.optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.query;
    const { characterId } = req.params;

    if (!gameId) {
      return ResponseUtil.error(res, 'gameId 不能为空', 400);
    }

    // 获取该角色的所有CG
    const characterCGs = await GalleryV2.find({
      gameId,
      characterId
    });

    // 获取通用CG
    const genericCGs = await GalleryV2.find({
      gameId,
      characterId: null,
      type: { $in: ['background', 'scene_event'] }
    });

    ResponseUtil.success(res, {
      characterCGs,
      genericCGs,
      characterTotal: characterCGs.length,
      genericTotal: genericCGs.length
    });

  } catch (error) {
    Logger.error('获取角色CG失败:', error);
    ResponseUtil.error(res, '获取角色CG失败', 500);
  }
});

// ===== CRUD 基础接口 =====

/**
 * GET /api/gallery/v2
 * 获取图库列表（支持筛选）
 */
router.get('/', authMiddleware.optionalAuth, async (req, res) => {
  try {
    const { gameId, characterId, type, tag } = req.query;

    if (!gameId) {
      return ResponseUtil.error(res, 'gameId 不能为空', 400);
    }

    let query = { gameId };
    if (characterId !== undefined) query.characterId = characterId || null;
    if (type) query.type = type;

    // 使用原生 MongoDB 查询，绕过 Mongoose _id 类型限制
    const images = await mongoose.connection.db.collection('gallery-v2')
      .find(query)
      // ★排序键 = **顶层 `createdAt`**（TD-20261001-GALLERY5）：真库 75/75 档有顶层 `createdAt`，
      //   而 `meta.createdAt` 0/75 · `metadata.createdAt` 0/75 ⇒ 用后两者 = 对全库都拿不到键 = 等于没排序。
      //   ★改前逐字（④-22 原值留痕）：`.sort({ 'meta.createdAt': -1 })`
      .sort({ createdAt: -1 })
      .toArray();

    ResponseUtil.success(res, {
      images,
      count: images.length,
      filters: { gameId, characterId, type }
    });
  } catch (error) {
    Logger.error('获取图库V2失败:', error);
    ResponseUtil.error(res, '获取图库失败', 500);
  }
});

/**
 * POST /api/gallery/v2
 * 添加CG到图库
 */
router.post('/', authMiddleware.verifyToken, async (req, res) => {
  try {
    const data = req.body;

    if (!data.gameId || !data.name || !data.url) {
      return ResponseUtil.error(res, 'gameId、name、url 不能为空', 400);
    }

    // TD-20261220-CG-LOCAL-IMG1：统一图片 URL 校验（不通过不建文档；按需引入，保持既有测试沙箱白名单）
    const { validateImageUrl } = require('../utils/imageUrl');
    const urlCheck = validateImageUrl(data.url, { required: true });
    if (!urlCheck.ok) {
      return ResponseUtil.error(res, urlCheck.message, 400);
    }
    if (data.thumbnail !== undefined && data.thumbnail !== null && data.thumbnail !== '') {
      const thumbCheck = validateImageUrl(data.thumbnail, { required: false });
      if (!thumbCheck.ok) {
        return ResponseUtil.error(res, thumbCheck.message, 400);
      }
    }

    // ★写口父键 = `metadata`（TD-20261001-GALLERY5）：与 `models/gallery-v2.js` 的 schema 父键、
    //   与模板/真库（75/75）逐字同键。★改前逐字（④-22 原值留痕）：`meta: { ...data.meta, ... }`
    //   ⇒ 改前走 Mongoose strict ⇒ `metadata` 被静默丢弃；只改模型不改本处 ⇒ `meta` 被丢弃 ⇒ "根本不落"。
    const image = await GalleryV2.create({
      ...data,
      // ★顶层 `createdAt` **显式赋**（TD-20261001-GCREATED）：schema 的 `default: Date.now` **只在
      //   `new`/`create` 时生效**；驱动层 `insertOne` / `updateOne({ upsert })` 等**旁路绕开它**
      //   ⇒ 建档口**自己把排序键装上**，不依赖 default（GET `/` 的排序键 = 顶层 `createdAt`）。
      //   ★取**服务端时间**（与下面 `metadata.createdAt/updatedAt` 同一口径）：请求体里带的 `createdAt`
      //   **不采用** —— 与改前 Mongoose strict 把它剥掉的效果一致（客户端**始终注入不了**建档时间）。
      createdAt: new Date(),
      metadata: {
        ...data.metadata,
        creator: req.userId || 'unknown',
        createdAt: new Date(),
        updatedAt: new Date()
      }
    });

    Logger.info(`添加CG到图库V2: ${data.name} (${data.type || 'character_extended'})`);
    ResponseUtil.success(res, image, 'CG添加成功', 201);
  } catch (error) {
    Logger.error('添加CG失败:', error);
    ResponseUtil.error(res, '添加CG失败', 500);
  }
});

/**
 * GET /api/gallery/v2/:id
 * 获取单个CG详情
 */
router.get('/:id', authMiddleware.optionalAuth, async (req, res) => {
  try {
    // 使用原生 MongoDB 查询，避免 Mongoose _id 类型限制
    const image = await mongoose.connection.db.collection('gallery-v2')
      .findOne({ _id: req.params.id });

    if (!image) {
      return ResponseUtil.error(res, 'CG不存在', 404);
    }

    ResponseUtil.success(res, image);
  } catch (error) {
    Logger.error('获取CG详情失败:', error);
    ResponseUtil.error(res, '获取CG详情失败', 500);
  }
});

/**
 * PUT /api/gallery/v2/:id
 * 更新CG
 */
router.put('/:id', authMiddleware.verifyToken, async (req, res) => {
  try {
    const data = req.body;

    // TD-20261220-CG-LOCAL-IMG1：统一图片 URL 校验（不通过不 updateOne；仅传了 url/thumbnail 时才校验及按需引入）
    if (data.url !== undefined || data.thumbnail !== undefined) {
      const { validateImageUrl } = require('../utils/imageUrl');
      if (data.url !== undefined) {
        const urlCheck = validateImageUrl(data.url, { required: true });
        if (!urlCheck.ok) {
          return ResponseUtil.error(res, urlCheck.message, 400);
        }
      }
      if (data.thumbnail !== undefined) {
        const thumbCheck = validateImageUrl(data.thumbnail, { required: false });
        if (!thumbCheck.ok) {
          return ResponseUtil.error(res, thumbCheck.message, 400);
        }
      }
    }

    // 检查是否存在
    const existing = await mongoose.connection.db.collection('gallery-v2')
      .findOne({ _id: req.params.id });
    if (!existing) {
      return ResponseUtil.error(res, 'CG不存在', 404);
    }

    // 构建更新对象
    // ★写口父键 = `metadata`（TD-20261001-GALLERY5）：本路由走**原生驱动** `$set` 点路径，
    //   库里没有的父键会被**建出来** ⇒ 改前写的是 `meta.description`（库内 0/75 的另一棵树）。
    //   ★改前逐字（④-22 原值留痕）：`if (updateData.meta) { const metaDesc = updateData.meta.description;
    //     delete updateData.meta; if (metaDesc !== undefined) updateData['meta.description'] = metaDesc; }`
    //     与 `updateData['meta.updatedAt'] = new Date();`
    const updateData = { ...data };
    if (updateData.metadata) {
      const metaDesc = updateData.metadata.description;
      delete updateData.metadata;
      if (metaDesc !== undefined) updateData['metadata.description'] = metaDesc;
    }
    updateData['metadata.updatedAt'] = new Date();

    await mongoose.connection.db.collection('gallery-v2')
      .updateOne({ _id: req.params.id }, { $set: updateData });

    const image = await mongoose.connection.db.collection('gallery-v2')
      .findOne({ _id: req.params.id });

    Logger.info(`更新CG: ${image.name}`);
    ResponseUtil.success(res, image, 'CG更新成功');
  } catch (error) {
    Logger.error('更新CG失败:', error);
    ResponseUtil.error(res, '更新CG失败', 500);
  }
});

/**
 * DELETE /api/gallery/v2/:id
 * 删除CG
 */
router.delete('/:id', authMiddleware.verifyToken, async (req, res) => {
  try {
    const image = await mongoose.connection.db.collection('gallery-v2')
      .findOne({ _id: req.params.id });

    if (!image) {
      return ResponseUtil.error(res, 'CG不存在', 404);
    }

    await mongoose.connection.db.collection('gallery-v2')
      .deleteOne({ _id: req.params.id });

    Logger.info(`删除CG: ${image.name}`);
    ResponseUtil.success(res, null, 'CG删除成功');
  } catch (error) {
    Logger.error('删除CG失败:', error);
    ResponseUtil.error(res, '删除CG失败', 500);
  }
});

/**
 * POST /api/gallery/v2/:id/increment-usage
 * 增加CG使用次数
 */
router.post('/:id/increment-usage', authMiddleware.optionalAuth, async (req, res) => {
  try {
    const image = await mongoose.connection.db.collection('gallery-v2')
      .findOne({ _id: req.params.id });

    if (!image) {
      return ResponseUtil.error(res, 'CG不存在', 404);
    }

    await mongoose.connection.db.collection('gallery-v2')
      .updateOne({ _id: req.params.id }, { $inc: { 'metadata.usageCount': 1 } });

    // TD-20260929-GALLERYBG（2026-09-29 修必崩行）· TD-20260930-GALLERYR1（2026-09-30 写口对齐本行）：
    //   ★本行的 `image` 来自**上面那条原生驱动 `findOne`** ⇒ **不经 mongoose schema 默认值**
    //     （`models/gallery-v2.js` 把 `usageCount default:0` 声明在**另一个父键**下，在这里**不生效**）。
    //   ★**权威名 = `metadata`**（判定依据见 `docs/运志/TD-20260930-GALLERYR1_P2施工回执_小地道.md` §一）：
    //     ① 真库 75/75 档只有 `metadata`（**四要素**：库 `galgame` · 集合 `gallery-v2` ·
    //        取样 `find({})` 全 75 档 · 命令 = 只读探针，仅 `require('mongodb')` 本体 · 判例 ④-40）；
    //     ② 上游**模板** `data/world/gallery-v2.json` **75/75 同形**（同 9 键、只有 `metadata`）；
    //     ③ 上游**写口** `routes/scenes.js` 用原生驱动直写 `metadata.*`（`$set` 子键）；
    //     ④ 前端 0 个消费方读计数（全 `public/js` grep `usageCount` = 0 命中）。
    //   ★**本批（GALLERYR1）把 2 处写口对齐到 `metadata`**：写口落的那棵树 = 本行读的那棵树
    //     ⇒ **写进去的、读得出来**。写口 = 本端点上一条 `$inc` + `POST /match` 里那条
    //     （`GalleryV2.findByIdAndUpdate`）。★在此之前两处写口落的是**另一个父键**（库内 0/75）
    //     ⇒ 端点回 500 / 或回 `undefined`（`data:{}`）—— 即登记项 R-1。
    //   ★**存量 75 档无需回填**：它们**没有** `usageCount` 叶，而 `$inc` 对**不存在的路径会建出该叶**
    //     ⇒ 首次调用即自愈（本批**未**跑任何回填脚本 · 库只读）。
    //   ★`?.` 的**准确作用域（2026-09-29 我第一版写错·已按实读回正）**：`obj.a.b` 只在 `a` 为
    //     `undefined`/`null` 时抛；`a` 在、`b` 缺 ⇒ 得 `undefined` ⇒ `?.` 防的是**将来**某档整个
    //     `metadata` 缺失，属**廉价兜底**，**不是**崩溃成因（成因是**父键名字不一致**）。
    //   ★★**注释体例自陈**：本段**刻意不逐字复现**"另一个父键 + 计数叶"的完整路径写法
    //     —— 逐字写进注释会让"全仓 grep 同型写/读口"（判例 ④-41）**把注释当代码命中**
    //     （2026-09-29 我第一版就是这么写的，被自己的锚 E3 当场抓住 ⇒ 已按实读回正）。
    ResponseUtil.success(res, { usageCount: image.metadata?.usageCount });
  } catch (error) {
    Logger.error('增加使用次数失败:', error);
    ResponseUtil.error(res, '操作失败', 500);
  }
});

module.exports = router;
