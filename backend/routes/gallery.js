/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ★★★ LEGACY（图库 V1）——**已判定废弃·按雷定音保留不删**（BATCH H · 2026-09-17）
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ── 现存事实（2026-09-17 复核·全部可复核）────────────────────────────────────
 *   · 数据面：`galleries` = **0** 文档（现役数据全在 `gallery-v2` = **75**）
 *   · 流量面：生产日志 `GET /api/gallery/…`（v1）= **0** 条
 *   · 消费面：全仓仅**两个 legacy 面**引用 v1 ——
 *       `galgame_framework.html:790`（载入 `public/js/game/modules/game-api.js`）
 *       `game-editor.html:649`
 *     现役前端（`cg-system.js` / `gallery-service.js` / 设置台 / 场景选择器）**全走 `/api/gallery/v2`**
 *
 * ── 为什么不删（雷 2026-09-17 定音·逐字要义）─────────────────────────────────
 *   「`galgame_framework.html` 这个页面**已经没在用了**，留着它也只是**做个参照**，
 *     并且**防止删了他以后出现莫名其妙的报错**。」
 *   ⇒ 该页被**有意保留作参照**；而它经 `game-api.js` 调本文件的路由 ⇒
 *     **删本文件会让那个参照页报错**（正是雷要避免的"莫名其妙的报错"）。
 *   ⇒ 结论：**保留 + 标注**（与 `_calculateTimeDistance` 同一处置口径：先标注/隔离，不急着删）。
 *
 * ── 历史脉络（说明这不是"忘了"，而是"一直没执行"）──────────────────────────
 *   · 2025-04-29 `docs/归藏/早期修复记录/API_ROUTE_FIX_20250429.md:117` 已写
 *     「确认所有前端代码已迁移到 `/api/gallery/v2` 后删除 `backend/routes/gallery.js`」
 *   · 2026-06 `docs/世录/爻变/图库V1删除分析.md` 已列全删除清单
 *     （`server.js` 挂载行 · `backupService` 映射项 · 两处前端改走 v2 的改法）
 *
 * ── 若将来真要收口（**须雷定音**·本批不做）──────────────────────────────────
 *   ① 先把 `game-api.js` 的 `loadWorldGallery()` / `matchBackgroundForScene()` 改走 v2；
 *   ② 再删本文件 + `app.use('/api/gallery', …)` 挂载行（server.js·原 :290·今 :294）+ `models/gallery.js`；
 *   ③ `game-editor.html:649` 与 `galgame_framework.html` 同步处置（后者是禁改参照页 ⇒ 需雷确认）。
 *
 * ── 已知遗留缺陷（本批**不修**·登记在案）────────────────────────────────────
 *   · 原 `:70`（今 :111）/ `:308`（今 :350）两处 find 曾把 `{sort:{…}}` 当 mongoose `find` 的**投影第 2 参**（P2-6·已修 72105c09）
 *   · 原 `:279` `ai-suggest` 路由（今 :316）调用未定义的 `analyzeScene`（今 :322）⇒ 存在运行时错误（见《图库V1删除分析》）
 *   · 即使全部修好，**玩家也看不到图**（数据在 v2 载体）⇒ 属"对但没人用"（判例④-21）
 * ═══════════════════════════════════════════════════════════════════════════════
 */
const express = require('express');
const router = express.Router();
const Gallery = require('../models/gallery');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const authMiddleware = require('../middleware/auth');
const { validateBody } = require('../middleware/validator');
const { gallerySchemas } = require('../validators');

/**
 * 兼容性支持：添加图片到图库（不带 gameId 的旧版本）
 * POST /api/gallery
 */
router.post('/', authMiddleware.verifyToken, validateBody(gallerySchemas.addImage), async (req, res) => {
  try {
    const { gameId, name, url, type, tags, description, sceneTriggers, characterId, characterName, variantTags } = req.body;

    if (!gameId) {
      return ResponseUtil.error(res, '请先选择或创建游戏', 400);
    }
    if (!name || !url) {
      return ResponseUtil.error(res, '图片名称和URL不能为空', 400);
    }

    const image = await Gallery.create({
      gameId,
      name,
      url,
      type: type || 'background',
      characterId: characterId || null,
      characterName: characterName || '',
      variantTags: variantTags || [],
      tags: tags || [],
      description: description || '',
      sceneTriggers: sceneTriggers || []
    });

    Logger.info(`添加图片到图库: ${name} (${type || 'background'})`);
    ResponseUtil.success(res, image, '添加成功', 201);
  } catch (error) {
    Logger.error('添加图片失败:', error);
    ResponseUtil.error(res, '添加图片失败', 500);
  }
});

/**
 * AI 测试匹配图片
 * POST /api/gallery/test-match
 * 测试场景描述能否正确匹配到图片
 */
router.post('/test-match', async (req, res) => {
  try {
    const { gameId, scene, dialogue, characterId } = req.body;

    if (!gameId) {
      return ResponseUtil.error(res, '请先选择游戏', 400);
    }
    if (!scene && !dialogue) {
      return ResponseUtil.error(res, '请输入场景描述或对话内容', 400);
    }

    // 获取该游戏的所有图片
    let query = { gameId };
    
    // 如果指定了角色，只匹配该角色的立绘
    if (characterId) {
      query.characterId = characterId;
    }
    
    // ★A1/P2-6（TD-20260916-BATCHA）：`find(filter, projection)` 的**第二参是投影**，不是 options ——
    //   旧写法 `Gallery.find(query, { sort: { createdAt: -1 } })` 被当成"只投影一个叫 `sort` 的字段"
    //   ⇒ 文档**只剩 `_id`**（实测：改前返回字段 = `['_id']` · 改后 33 个）⇒ 编辑器图库**裂图/空名**，
    //   且下方关键词匹配取 `img.name/description/tags` 全部 undefined ⇒ 匹配恒 0。
    const images = await Gallery.find(query).sort({ createdAt: -1 });

    // 测试匹配算法
    const sceneText = `${scene || ''} ${dialogue || ''}`.toLowerCase();
    const matched = images.map(img => {
      let score = 0;
      let matchReasons = [];
      
      // 匹配源文本
      const text = `${img.name} ${img.description} ${img.tags?.join(' ') || ''} ${img.sceneTriggers?.join(' ') || ''} ${img.variantTags?.join(' ') || ''}`.toLowerCase();
      
      // 关键词匹配
      const keywords = sceneText.split(/\s+/).filter(k => k.length > 1);
      keywords.forEach(keyword => {
        if (text.includes(keyword)) {
          score += 1;
          if (!matchReasons.includes('关键词匹配')) {
            matchReasons.push('关键词匹配');
          }
        }
      });

      // 场景类型匹配
      const sceneTypes = [
        { keywords: ['森林', '树林', '树', 'forest', 'wood'], type: 'forest', name: '森林' },
        { keywords: ['城市', '城镇', '街道', 'city', 'town', 'street'], type: 'city', name: '城市' },
        { keywords: ['室内', '房间', '屋子', 'indoor', 'room'], type: 'indoor', name: '室内' },
        { keywords: ['夜晚', '黑夜', 'night', 'dark'], type: 'night', name: '夜晚' },
        { keywords: ['战斗', '战斗场景', 'battle', 'fight'], type: 'battle', name: '战斗' },
        { keywords: ['山', '山脉', 'mountain', 'hill'], type: 'mountain', name: '山脉' },
        { keywords: ['水', '海', '湖', '河', 'water', 'sea', 'lake', 'river'], type: 'water', name: '水域' }
      ];

      sceneTypes.forEach(st => {
        if (st.keywords.some(k => sceneText.includes(k))) {
          if (text.includes(st.type) || st.keywords.some(k => text.includes(k))) {
            score += 3;
            matchReasons.push(`场景类型: ${st.name}`);
          }
        }
      });

      // 表情/情绪匹配（针对角色立绘）
      const emotions = [
        { keywords: ['开心', '高兴', '笑', 'happy', 'smile', 'joy'], name: '开心' },
        { keywords: ['难过', '伤心', '哭', 'sad', 'cry', 'tear'], name: '难过' },
        { keywords: ['生气', '愤怒', '怒', 'angry', 'mad', 'fury'], name: '生气' },
        { keywords: ['惊讶', '吃惊', '吓', 'surprise', 'shock', 'amaze'], name: '惊讶' },
        { keywords: ['害羞', '害怕', '紧张', 'shy', 'nervous', 'blush'], name: '害羞' },
        { keywords: ['冷静', '淡定', '严肃', 'calm', 'serious', 'cool'], name: '冷静' }
      ];

      emotions.forEach(emo => {
        if (emo.keywords.some(k => sceneText.includes(k))) {
          if (img.variantTags?.some(tag => emo.keywords.some(k => tag.toLowerCase().includes(k)))) {
            score += 5;
            matchReasons.push(`情绪匹配: ${emo.name}`);
          }
        }
      });

      return { 
        ...img, 
        matchScore: score,
        matchReasons: [...new Set(matchReasons)]
      };
    })
    .filter(img => img.matchScore > 0)
    .sort((a, b) => b.matchScore - a.matchScore);

    ResponseUtil.success(res, {
      testScene: scene,
      testDialogue: dialogue,
      testCharacterId: characterId,
      totalImages: images.length,
      matchedCount: matched.length,
      topMatches: matched.slice(0, 5)
    }, '测试完成');
  } catch (error) {
    Logger.error('AI测试匹配失败:', error);
    ResponseUtil.error(res, '测试失败', 500);
  }
});

/**
 * 更新图片信息
 * PUT /api/gallery/:imageId
 * 注：这个路由必须在 /:gameId 之前定义
 */
router.put('/:imageId', authMiddleware.verifyToken, async (req, res) => {
  try {
    const { name, url, type, tags, description, sceneTriggers, characterId, characterName, variantTags } = req.body;

    const image = await Gallery.findByIdAndUpdate(req.params.imageId, {
      name,
      url,
      type,
      characterId: characterId || null,
      characterName: characterName || '',
      variantTags: variantTags || [],
      tags,
      description,
      sceneTriggers,
      updatedAt: new Date()
    });

    if (!image) {
      return ResponseUtil.error(res, '图片不存在', 404);
    }

    Logger.info(`更新图库图片: ${image.name}`);
    ResponseUtil.success(res, image, '更新成功');
  } catch (error) {
    Logger.error('更新图片失败:', error);
    ResponseUtil.error(res, '更新图片失败', 500);
  }
});

/**
 * 删除图片
 * DELETE /api/gallery/:imageId
 * 注：这个路由必须在 /:gameId 之前定义
 */
router.delete('/:imageId', authMiddleware.verifyToken, async (req, res) => {
  try {
    const image = await Gallery.findByIdAndDelete(req.params.imageId);

    if (!image) {
      return ResponseUtil.error(res, '图片不存在', 404);
    }

    Logger.info(`删除图库图片: ${image.name}`);
    ResponseUtil.success(res, null, '删除成功');
  } catch (error) {
    Logger.error('删除图片失败:', error);
    ResponseUtil.error(res, '删除图片失败', 500);
  }
});

/**
 * 根据场景描述智能匹配背景图
 * POST /api/gallery/:gameId/match
 * 注：这个路由必须在 /:gameId 之前定义
 */
router.post('/:gameId/match', async (req, res) => {
  try {
    const { gameId } = req.params;
    const { scene } = req.body;

    if (!scene) {
      return ResponseUtil.error(res, '场景描述不能为空', 400);
    }

    // 获取该游戏的所有背景图
    const images = await Gallery.find({ gameId, type: 'background' });

    // 简单的关键词匹配算法
    const sceneLower = scene.toLowerCase();
    const matched = images.map(img => {
      let score = 0;
      const text = `${img.name} ${img.description} ${img.tags?.join(' ') || ''} ${img.sceneTriggers?.join(' ') || ''}`.toLowerCase();
      
      // 提取场景关键词进行匹配
      const keywords = sceneLower.split(/\s+/);
      keywords.forEach(keyword => {
        if (keyword.length > 1 && text.includes(keyword)) {
          score += 1;
        }
      });

      // 特殊场景权重
      const sceneTypes = [
        { keywords: ['森林', '树林', '树', 'forest', 'wood'], type: 'forest' },
        { keywords: ['城市', '城镇', '街道', 'city', 'town', 'street'], type: 'city' },
        { keywords: ['室内', '房间', '屋子', 'indoor', 'room'], type: 'indoor' },
        { keywords: ['夜晚', '黑夜', 'night', 'dark'], type: 'night' },
        { keywords: ['战斗', '战斗场景', 'battle', 'fight'], type: 'battle' },
        { keywords: ['山', '山脉', 'mountain', 'hill'], type: 'mountain' },
        { keywords: ['水', '海', '湖', '河', 'water', 'sea', 'lake', 'river'], type: 'water' }
      ];

      sceneTypes.forEach(st => {
        if (st.keywords.some(k => sceneLower.includes(k))) {
          if (text.includes(st.type) || st.keywords.some(k => text.includes(k))) {
            score += 3;
          }
        }
      });

      return { ...img, matchScore: score };
    })
    .filter(img => img.matchScore > 0)
    .sort((a, b) => b.matchScore - a.matchScore);

    ResponseUtil.success(res, matched.slice(0, 3)); // 返回最匹配的前3个
  } catch (error) {
    Logger.error('匹配背景图失败:', error);
    ResponseUtil.error(res, '匹配背景图失败', 500);
  }
});

/**
 * AI 生成背景图建议
 * POST /api/gallery/:gameId/ai-suggest
 */
router.post('/:gameId/ai-suggest', async (req, res) => {
  try {
    const { gameId } = req.params;
    const { scene, dialogue } = req.body;

    // 分析场景描述，提取关键元素
    const sceneAnalysis = analyzeScene(scene, dialogue);

    // 返回建议的标签和描述
    ResponseUtil.success(res, {
      suggestedTags: sceneAnalysis.tags,
      suggestedDescription: sceneAnalysis.description,
      suggestedPrompt: sceneAnalysis.prompt
    });
  } catch (error) {
    Logger.error('AI 分析场景失败:', error);
    ResponseUtil.error(res, 'AI 分析失败', 500);
  }
});

/**
 * 获取图库列表
 * GET /api/gallery/:gameId
 */
router.get('/:gameId', async (req, res) => {
  try {
    const { gameId } = req.params;
    const { type, tag } = req.query;

    let query = { gameId };
    if (type) query.type = type;
    if (tag) query.tags = { $in: [tag] };

    // ★A1/P2-6：同原 `:70`（列表 find·今 :111）—— 第二参是**投影**不是 options ⇒ 旧写法返回文档只剩 `_id`（图库列表裂图/空名）
    const images = await Gallery.find(query).sort({ createdAt: -1 });

    ResponseUtil.success(res, images);
  } catch (error) {
    Logger.error('获取图库失败:', error);
    ResponseUtil.error(res, '获取图库失败', 500);
  }
});

/**
 * 添加图片到图库
 * POST /api/gallery/:gameId
 */
router.post('/:gameId', authMiddleware.verifyToken, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { name, url, type, tags, description, sceneTriggers, characterId, characterName, variantTags } = req.body;

    if (!name || !url) {
      return ResponseUtil.error(res, '图片名称和URL不能为空', 400);
    }

    const image = await Gallery.create({
      gameId,
      name,
      url,
      type: type || 'background',
      characterId: characterId || null,
      characterName: characterName || '',
      variantTags: variantTags || [],
      tags: tags || [],
      description: description || '',
      sceneTriggers: sceneTriggers || []
    });

    Logger.info(`添加图片到图库: ${name} (${type || 'background'})`);
    ResponseUtil.success(res, image, '添加成功', 201);
  } catch (error) {
    Logger.error('添加图片失败:', error);
    ResponseUtil.error(res, '添加图片失败', 500);
  }
});

module.exports = router;
