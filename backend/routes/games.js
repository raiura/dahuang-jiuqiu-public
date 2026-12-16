const express = require('express');
const router = express.Router();
const Game = require('../models/game');
const Character = require('../models/character');
const { WorldbookEntry, CharacterSchedule } = require('../models');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const config = require('../config');
const authMiddleware = require('../middleware/auth');
const ScheduleTemplateService = require('../services/scheduleTemplateService');
const { escapeRegExp } = require('../utils/string');
const { validateBody } = require('../middleware/validator');
const { gameSchemas } = require('../validators');
const worldDataManager = require('../services/worldDataManager');
const GameService = require('../services/gameService');

/**
 * 获取游戏列表
 * GET /api/games
 */
router.get('/', async (req, res) => {
  try {
    const { 
      page = 1, 
      limit = 20, 
      genre, 
      tag, 
      search,
      sort = 'newest' // newest, popular, rating
    } = req.query;
    
    const query = { 
      status: 'published',
      visibility: 'public'
    };
    
    if (genre) query.genre = genre;
    if (tag) query.tags = { $in: [tag] };
    if (search) {
      // 限制搜索长度，防止超长字符串攻击和ReDoS
      const searchTerm = search.substring(0, 100);
      const safeRegex = escapeRegExp(searchTerm);
      query.$or = [
        { title: { $regex: safeRegex, $options: 'i' } },
        { description: { $regex: safeRegex, $options: 'i' } },
        { tags: { $in: [new RegExp(safeRegex, 'i')] } }
      ];
    }
    
    // 排序
    let sortOption = {};
    switch (sort) {
      case 'popular':
        sortOption = { 'stats.plays': -1 };
        break;
      case 'rating':
        sortOption = { 'stats.rating': -1 };
        break;
      case 'newest':
      default:
        sortOption = { createdAt: -1 };
    }
    
    const games = await Game.find(query)
      .sort(sortOption)
      .skip((page - 1) * limit)
      .limit(parseInt(limit))
      .select('-worldSetting'); // 不返回详细设定
    
    const total = await Game.countDocuments(query);
    
    ResponseUtil.paginate(res, games, {
      page: parseInt(page),
      pageSize: parseInt(limit),
      total
    });
  } catch (error) {
    Logger.error('获取游戏列表失败:', error);
    ResponseUtil.error(res, '获取游戏列表失败', 500);
  }
});

/**
 * 获取默认游戏配置
 * GET /api/games/defaults
 * 供前端获取默认游戏、角色、世界书配置，逐步替代硬编码
 */
router.get('/defaults', async (req, res) => {
  try {
    const defaults = require('../data/default-games.json');
    ResponseUtil.success(res, {
      version: defaults.version,
      games: (defaults.games || []).map(def => ({
        game: def.game,
        seed: def.seed
      })),
      characters: {
        defaultTemplate: defaults.characters?.defaultTemplate || {},
        systemDefaults: defaults.characters?.systemDefaults || [],
        newGameDefaults: defaults.characters?.newGameDefaults || []
      },
      worldbookEntries: defaults.worldbookEntries || []
    });
  } catch (error) {
    Logger.error('获取默认游戏配置失败:', error);
    ResponseUtil.error(res, '获取默认游戏配置失败', 500);
  }
});

/**
 * 获取我的游戏（需要认证）
 * GET /api/games/my
 */
router.get('/my', authMiddleware.verifyToken, async (req, res) => {
  try {
    const userId = req.userId;
    const { status } = req.query;
    const query = { creator: userId };
    if (status) query.status = status;
    const games = await Game.find(query).sort({ updatedAt: -1 });
    ResponseUtil.success(res, games);
  } catch (error) {
    Logger.error('获取我的游戏失败:', error);
    ResponseUtil.error(res, '获取我的游戏失败', 500);
  }
});



/**
 * 获取推荐游戏
 * GET /api/games/featured/list
 */
router.get('/featured/list', async (req, res) => {
  try {
    // 获取热门游戏
    const popular = await Game.find({ 
      status: 'published',
      visibility: 'public'
    })
      .sort({ 'stats.plays': -1 })
      .limit(6)
      .select('-worldSetting');
    
    // 获取最新游戏
    const newest = await Game.find({ 
      status: 'published',
      visibility: 'public'
    })
      .sort({ createdAt: -1 })
      .limit(6)
      .select('-worldSetting');
    
    // 获取高分游戏
    const topRated = await Game.find({ 
      status: 'published',
      visibility: 'public',
      'stats.rating': { $gt: 0 }
    })
      .sort({ 'stats.rating': -1 })
      .limit(6)
      .select('-worldSetting');
    
    ResponseUtil.success(res, {
      popular,
      newest,
      topRated
    });
  } catch (error) {
    Logger.error('获取推荐游戏失败:', error);
    ResponseUtil.error(res, '获取推荐游戏失败', 500);
  }
});

/**
 * 获取游戏分类
 * GET /api/games/genres/all
 */
router.get('/genres/all', async (req, res) => {
  try {
    const genres = await Game.distinct('genre', { status: 'published' });
    const tags = await Game.distinct('tags', { status: 'published' });
    
    ResponseUtil.success(res, {
      genres: genres.filter(g => g),
      tags: tags.filter(t => t).slice(0, 50) // 限制标签数量
    });
  } catch (error) {
    Logger.error('获取分类失败:', error);
    ResponseUtil.error(res, '获取分类失败', 500);
  }
});

/**
 * 创建游戏（需要认证）
 * POST /api/games
 */
router.post('/', authMiddleware.verifyToken, validateBody(gameSchemas.createGame), async (req, res) => {
  try {
    const userId = req.userId;
    const userName = req.username;
    
    const {
      title,
      subtitle,
      slug,
      cover,
      background,
      description,
      worldSetting,
      genre,
      tags,
      config
    } = req.body;
    
    // 验证必填项
    if (!title || !slug) {
      return ResponseUtil.error(res, '标题和标识不能为空', 400);
    }
    
    // 检查 slug 是否已存在
    const existing = await Game.findOne({ slug });
    if (existing) {
      return ResponseUtil.error(res, '游戏标识已存在', 409);
    }
    
    // 构建默认配置
    const defaultConfig = {
      openingMessage: `欢迎来到《${title}》！${subtitle || ''}`,
      themeColor: '#8a6d3b',
      allowCustomCharacter: true,
      enableWorldbook: true,
      ...(config || {})
    };

    const game = await Game.create({
      title,
      subtitle,
      slug,
      cover,
      background,
      description,
      worldSetting,
      genre: genre || '其他',
      tags: tags || [],
      creator: userId,
      creatorName: userName,
      config: defaultConfig,
      status: 'draft',
      visibility: 'public'
    });
    
    // 为新世界创建默认角色
    const defaults = require('../data/default-games.json');
    await createDefaultCharactersForGame(game._id, defaults);
    
    Logger.info(`用户 ${userId} 创建了新游戏: ${title}`);
    ResponseUtil.success(res, game, '游戏创建成功', 201);
  } catch (error) {
    Logger.error('创建游戏失败:', error);
    ResponseUtil.error(res, '创建游戏失败: ' + error.message, 500);
  }
});

// 修复游戏图片地址（将失效的外部图片替换为SVG占位图）
router.post('/fix-images', async (req, res) => {
  try {
    const games = await Game.find({});
    const fixedGames = [];
    
    // 默认的SVG占位图
    const defaultCover = 'data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'400\' height=\'500\'%3E%3Cdefs%3E%3ClinearGradient id=\'g\' x1=\'0%25\' y1=\'0%25\' x2=\'100%25\' y2=\'100%25\'%3E%3Cstop offset=\'0%25\' stop-color=\'%231a1a2e\'/%3E%3Cstop offset=\'50%25\' stop-color=\'%2316213e\'/%3E%3Cstop offset=\'100%25\' stop-color=\'%230f3460\'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect fill=\'url(%23g)\' width=\'400\' height=\'500\'/%3E%3Ctext x=\'50%25\' y=\'50%25\' fill=\'%238a6d3b\' font-family=\'Microsoft YaHei\' font-size=\'24\' text-anchor=\'middle\'%3E游戏封面%3C/text%3E%3C/svg%3E';
    const defaultBackground = 'data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'1920\' height=\'1080\'%3E%3Cdefs%3E%3ClinearGradient id=\'g\' x1=\'0%25\' y1=\'0%25\' x2=\'100%25\' y2=\'100%25\'%3E%3Cstop offset=\'0%25\' stop-color=\'%231a1a2e\'/%3E%3Cstop offset=\'50%25\' stop-color=\'%2316213e\'/%3E%3Cstop offset=\'100%25\' stop-color=\'%230f3460\'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect fill=\'url(%23g)\' width=\'1920\' height=\'1080\'/%3E%3C/svg%3E';
    
    for (const game of games) {
      let needsUpdate = false;
      const updates = {};
      
      // 检查封面图片
      if (game.cover && !game.cover.startsWith('data:')) {
        updates.cover = defaultCover;
        needsUpdate = true;
      }
      
      // 检查背景图片
      if (game.background && !game.background.startsWith('data:')) {
        updates.background = defaultBackground;
        needsUpdate = true;
      }
      
      if (needsUpdate) {
        await Game.findByIdAndUpdate(game._id, {
          ...updates,
          updatedAt: new Date()
        });
        
        fixedGames.push({ 
          id: game._id, 
          title: game.title, 
          oldCover: game.cover ? game.cover.substring(0, 50) + '...' : 'none',
          oldBackground: game.background ? game.background.substring(0, 50) + '...' : 'none'
        });
        Logger.info(`修复游戏图片: ${game.title}`);
      }
    }
    
    ResponseUtil.success(res, { 
      fixed: fixedGames.length, 
      games: fixedGames 
    }, `已修复 ${fixedGames.length} 个游戏的图片地址`);
  } catch (error) {
    Logger.error('修复游戏图片失败:', error);
    ResponseUtil.error(res, '修复失败', 500);
  }
});

/**
 * 更新游戏（需要认证）
 * PUT /api/games/:id
 */
router.put('/:id', authMiddleware.verifyToken, validateBody(gameSchemas.updateGame), async (req, res) => {
  try {
    const userId = req.userId;
    const userRole = req.userRole;
    
    // 先查找游戏
    const game = await GameService.findByIdOrSlug(req.params.id);
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    
    // 检查权限（创建者、管理员，或系统创建的游戏）
    const isCreator = game.creator && game.creator === userId;
    const isAdmin = userRole === 'admin';
    const isSystemGame = !game.creator || game.creatorName === '系统';
    
    // 系统创建的游戏允许所有登录用户编辑（用于测试），否则只有创建者或管理员可编辑
    if (!isCreator && !isAdmin && !isSystemGame) {
      return ResponseUtil.error(res, '无权限编辑此游戏（作者才能编辑）', 403);
    }
    
    // 更新字段
    const updateFields = ['title', 'subtitle', 'cover', 'background', 
                         'description', 'worldSetting', 'genre', 'tags', 
                         'config', 'status', 'visibility'];
    
    updateFields.forEach(field => {
      if (req.body[field] !== undefined) {
        game[field] = req.body[field];
      }
    });
    
    game.version += 1;
    await game.save();
    
    Logger.info(`用户 ${userId} 更新了游戏: ${game.title}`);
    ResponseUtil.success(res, game, '游戏更新成功');
  } catch (error) {
    Logger.error('更新游戏失败:', error);
    ResponseUtil.error(res, '更新游戏失败', 500);
  }
});

/**
 * ★G-2：开场编排跨字段校验（Joi 管形状，这里管语义）。
 * @returns {String|null} 错误中文；null=通过
 */
function validateOpeningSequence(sequence) {
  if (!Array.isArray(sequence) || sequence.length === 0) return '开场序列不能为空';
  const ids = new Set();
  let anyIndex = -1;
  for (let i = 0; i < sequence.length; i += 1) {
    const inst = sequence[i] || {};
    const id = String(inst.id || '').trim();
    if (!id) return `第 ${i + 1} 个开场实例缺少 id`;
    if (ids.has(id)) return `开场实例 id 重复：${id}`;
    ids.add(id);
    const m = inst.match || {};
    if (m.any === true) {
      if (anyIndex > -1) return '通用型（match.any）开场最多 1 条';
      anyIndex = i;
    }
    const beads = Array.isArray(inst.beads) ? inst.beads : [];
    if (!beads.length) return `开场实例 ${id} 至少需要 1 颗事实珠`;
    if (!beads.some((b) => b && b.role === 'scene')) return `开场实例 ${id} 至少需要 1 颗 role=scene 的事实珠`;
  }
  if (anyIndex > -1 && anyIndex !== sequence.length - 1) return '通用型（match.any）开场必须排在所有 sceneId/prefixes 实例之后';
  return null;
}

/**
 * 获取我的单个游戏详情（用于编辑）
 * GET /api/games/:id/edit
 */
router.get('/:id/edit', authMiddleware.verifyToken, async (req, res) => {
  try {
    const userId = req.userId;
    
    const game = await GameService.findByIdOrSlug(req.params.id);
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    
    // 检查权限（创建者、管理员，或系统创建的游戏）
    const isCreator = game.creator && game.creator === userId;
    const isAdmin = req.userRole === 'admin';
    const isSystemGame = !game.creator || game.creatorName === '系统';
    
    // 系统创建的游戏允许所有登录用户编辑（用于测试），否则只有创建者或管理员可编辑
    if (!isCreator && !isAdmin && !isSystemGame) {
      return ResponseUtil.error(res, '无权限编辑此游戏（作者才能编辑）', 403);
    }
    
    // 获取该游戏的角色
    const characters = await Character.find({ gameId: game._id });

    // ★G-2：注入开场配置（模板只进 response payload，不写库）+ 来源标记
    const PrologueConfig = require('../services/prologueConfigService');
    const live = game.config && game.config.opening;
    const liveUsable = !!(live && Array.isArray(live.sequence)
      && live.sequence.some((x) => x && String(x.id || '').trim() && x.enabled !== false));
    const gameOut = game.toObject();
    gameOut.config = { ...(gameOut.config || {}) };
    let openingSource = 'live';
    let openingEditable = true;
    if (!liveUsable) {
      const tpl = PrologueConfig.getOpeningConfig(game, game.slug);
      if (tpl) gameOut.config.opening = tpl;
      // 来源判定：模板 opening 可用 ⇒ template；否则若旧 prologue 合成 ⇒ legacy（只读）；否则 none
      const defaults = require('../data/default-games.json');
      const tplGame = (defaults.games || []).find((g) => g.game && g.game.slug === game.slug);
      const tplOpening = tplGame && tplGame.game && tplGame.game.config && tplGame.game.config.opening;
      const tplUsable = !!(tplOpening && Array.isArray(tplOpening.sequence)
        && tplOpening.sequence.some((x) => x && String(x.id || '').trim() && x.enabled !== false));
      const legacyUsable = (game.config && game.config.prologue) || (tplGame && tplGame.game && tplGame.game.config && tplGame.game.config.prologue);
      openingSource = tplUsable ? 'template' : (legacyUsable ? 'legacy' : 'none');
      openingEditable = openingSource === 'template';
    }

    ResponseUtil.success(res, {
      game: gameOut,
      characters,
      openingMeta: { source: openingSource, editable: openingEditable }
    });
  } catch (error) {
    Logger.error('获取游戏编辑详情失败:', error);
    ResponseUtil.error(res, '获取游戏编辑详情失败', 500);
  }
});

/**
 * ★G-2：保存开场编排（只写 config.opening 单键；真库写后以真库为准）
 * PUT /api/games/:id/opening
 */
router.put('/:id/opening', authMiddleware.verifyToken, validateBody(gameSchemas.updateOpening), async (req, res) => {
  try {
    const game = await GameService.findByIdOrSlug(req.params.id);
    if (!game) return ResponseUtil.error(res, '游戏不存在', 404);

    const isCreator = game.creator && game.creator === req.userId;
    const isAdmin = req.userRole === 'admin';
    const isSystemGame = !game.creator || game.creatorName === '系统';
    if (!isCreator && !isAdmin && !isSystemGame) {
      return ResponseUtil.error(res, '无权限编辑此游戏（作者才能编辑）', 403);
    }

    const opening = { version: Number(req.body.version) || 2, sequence: req.body.sequence };
    const bad = validateOpeningSequence(opening.sequence);
    if (bad) return ResponseUtil.error(res, bad, 400);

    // ★只 merge 这一个键：不整块替换 config、不动其它 config 键、不 bump version
    await Game.updateOne({ _id: game._id }, { $set: { 'config.opening': opening } });
    Logger.info(`用户 ${req.userId} 更新了开场编排: ${game.title}`);
    ResponseUtil.success(res, { gameId: String(game._id), source: 'live', opening }, '开场编排已保存');
  } catch (error) {
    Logger.error('保存开场编排失败:', error);
    ResponseUtil.error(res, '保存开场编排失败', 500);
  }
});

/**
 * 发布游戏（需要认证）
 * POST /api/games/:id/publish
 */
router.post('/:id/publish', authMiddleware.verifyToken, validateBody(gameSchemas.publishGame), async (req, res) => {
  try {
    const userId = req.userId;
    
    const game = await GameService.findByIdOrSlug(req.params.id);
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    
    // 检查权限
    if (game.creator !== userId && req.userRole !== 'admin') {
      return ResponseUtil.error(res, '无权限发布此游戏', 403);
    }
    
    // 验证必要字段
    if (!game.title || !game.description) {
      return ResponseUtil.error(res, '游戏标题和简介不能为空', 400);
    }
    
    const updatedGame = await Game.findByIdAndUpdate(req.params.id, {
      status: 'published',
      visibility: 'public',
      publishedAt: new Date(),
      updatedAt: new Date()
    });
    
    Logger.info(`用户 ${userId} 发布了游戏: ${game.title}`);
    ResponseUtil.success(res, updatedGame, '游戏发布成功');
  } catch (error) {
    Logger.error('发布游戏失败:', error);
    ResponseUtil.error(res, '发布游戏失败', 500);
  }
});

/**
 * 下架游戏（需要认证）
 * POST /api/games/:id/unpublish
 */
router.post('/:id/unpublish', authMiddleware.verifyToken, async (req, res) => {
  try {
    const userId = req.userId;
    
    const game = await GameService.findByIdOrSlug(req.params.id);
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    
    // 检查权限
    if (game.creator !== userId && req.userRole !== 'admin') {
      return ResponseUtil.error(res, '无权限下架此游戏', 403);
    }
    
    const updatedGame = await Game.findByIdAndUpdate(req.params.id, {
      status: 'draft',
      updatedAt: new Date()
    });
    
    Logger.info(`用户 ${userId} 下架了游戏: ${game.title}`);
    ResponseUtil.success(res, updatedGame, '游戏已下架');
  } catch (error) {
    Logger.error('下架游戏失败:', error);
    ResponseUtil.error(res, '下架游戏失败', 500);
  }
});

/**
 * 为已有角色自动补录日程模板（管理员）
 * POST /api/games/:id/backfill-schedules
 */
router.post('/:id/backfill-schedules', authMiddleware.verifyToken, async (req, res) => {
  try {
    if (req.userRole !== 'admin') {
      return ResponseUtil.error(res, '无权限执行此操作', 403);
    }

    const game = await GameService.findByIdOrSlug(req.params.id);
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }

    const gameId = game._id.toString();
    const characters = await Character.find({ gameId });
    if (!characters || characters.length === 0) {
      return ResponseUtil.success(res, { applied: [], skipped: [], errors: [] }, '该游戏下没有角色');
    }

    // 仅补录尚未拥有全局日程记录的角色
    const existingSchedules = await CharacterSchedule.find({ gameId, saveId: null }, 'characterId').lean();
    const existingIds = new Set(existingSchedules.map(s => s.characterId));
    const characterIds = characters.map(c => c._id).filter(id => !existingIds.has(id));

    const result = await ScheduleTemplateService.autoApplyByCharacter({
      gameId,
      saveId: null,
      characterIds,
      mode: 'fill_empty'
    });

    Logger.info(
      `[backfill-schedules] 游戏 ${gameId} 补录完成: 应用 ${result.applied.length}, 跳过 ${result.skipped.length}, 错误 ${result.errors.length}`
    );
    ResponseUtil.success(res, result, '日程补录完成');
  } catch (error) {
    Logger.error('补录角色日程失败:', error);
    ResponseUtil.error(res, '补录角色日程失败', 500);
  }
});

/**
 * 删除游戏（需要认证）
 * DELETE /api/games/:id
 */
router.delete('/:id', async (req, res) => {
  try {
    const userId = req.userId;
    
    const game = await Game.findOneAndDelete({ 
      _id: req.params.id, 
      creator: userId 
    });
    
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在或无权限', 404);
    }
    
    Logger.info(`用户 ${userId} 删除了游戏: ${game.title}`);
    ResponseUtil.success(res, null, '游戏删除成功');
  } catch (error) {
    Logger.error('删除游戏失败:', error);
    ResponseUtil.error(res, '删除游戏失败', 500);
  }
});

/**
 * Fork 游戏（需要认证）
 * POST /api/games/:id/fork
 */
router.post('/:id/fork', async (req, res) => {
  try {
    const userId = req.userId;
    const userName = req.username;
    
    const originalGame = await GameService.findByIdOrSlug(req.params.id);
    if (!originalGame) {
      return ResponseUtil.error(res, '原游戏不存在', 404);
    }
    
    // 创建副本
    const newSlug = `${originalGame.slug}-copy-${Date.now()}`;
    const newGame = await Game.create({
      title: `${originalGame.title} (副本)`,
      subtitle: originalGame.subtitle,
      slug: newSlug,
      cover: originalGame.cover,
      background: originalGame.background,
      description: originalGame.description,
      worldSetting: originalGame.worldSetting,
      genre: originalGame.genre,
      tags: originalGame.tags,
      creator: userId,
      creatorName: userName,
      config: originalGame.config,
      parentGame: originalGame._id,
      status: 'draft'
    });
    
    Logger.info(`用户 ${userId} Fork 了游戏: ${originalGame.title}`);
    ResponseUtil.success(res, newGame, '游戏复制成功', 201);
  } catch (error) {
    Logger.error('Fork 游戏失败:', error);
    ResponseUtil.error(res, '复制游戏失败', 500);
  }
});

/**
 * 点赞游戏（需要认证）
 * POST /api/games/:id/like
 */
router.post('/:id/like', async (req, res) => {
  try {
    const gameId = req.params.id;
    
    // 使用 $inc 原子操作避免竞态条件
    const updated = await Game.findOneAndUpdate(
      { $or: [{ _id: gameId }, { slug: gameId }] },
      { $inc: { 'stats.likes': 1 } },
      { new: true, upsert: false }
    );
    
    if (!updated) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    
    ResponseUtil.success(res, { likes: updated.stats.likes || 0 }, '点赞成功');
  } catch (error) {
    Logger.error('点赞失败:', error);
    ResponseUtil.error(res, '点赞失败', 500);
  }
});

/**
 * 初始化默认游戏
 * 在系统启动时自动创建"大荒九丘"作为示例
 */
async function initDefaultGames(defaults = null) {
  try {
    if (!defaults) {
      defaults = require('../data/default-games.json');
    }
    if (!defaults.games || !Array.isArray(defaults.games)) {
      Logger.warn('default-games.json 格式错误或为空');
      return;
    }

    for (const def of defaults.games) {
      const { game, seed } = def;
      const fixedId = game._id;

      // 检查是否已存在（按 slug 查，兼容旧 slug）
      const existingBySlug = await Game.findOne({ slug: { $in: [game.slug, 'dahuang'] } });
      if (existingBySlug) {
        if (fixedId && String(existingBySlug._id) !== String(fixedId)) {
          Logger.warn('默认游戏 slug 已存在但 _id 与 canonical ID 不一致，请运行 migrate-gameid-canonical.js:', {
            title: game.title,
            existingId: existingBySlug._id,
            expectedId: fixedId
          });
        } else {
          Logger.info('默认游戏已存在，跳过初始化:', game.title);
        }
        continue;
      }

      // 不存在 → 使用固定 _id 创建（如果提供），否则回退到随机生成
      const createPayload = { ...game, ...seed };
      if (!fixedId) {
        delete createPayload._id;
      }
      const defaultGame = await Game.create(createPayload);
      Logger.info('默认游戏初始化成功:', defaultGame.title, 'ID:', defaultGame._id);

      // 创建默认角色并关联到该游戏
      await initDefaultCharacters(defaultGame._id, defaults);
    }

    // 创建默认世界书条目（全局，不绑定具体游戏）
    await initDefaultWorldbookEntries(defaults);

  } catch (error) {
    Logger.error('初始化默认游戏失败:', error);
  }
}

/**
 * 初始化默认角色
 * 为大荒九丘创建三个默认角色
 */
async function initDefaultCharacters(gameId, defaults = null) {
  try {
    if (!defaults) {
      defaults = require('../data/default-games.json');
    }

    const template = defaults.characters.defaultTemplate || {};
    const systemDefaults = defaults.characters.systemDefaults || [];

    // 幂等同步：不存在则创建，存在但关键字段缺失则补充
    const existingChars = await Character.find({ gameId }).lean();
    const existingMap = new Map(existingChars.map(c => [String(c._id), c]));

    const defaultCharacters = systemDefaults.map(char => ({
      ...template,
      ...char,
      visual: { ...(template.visual || {}), ...(char.visual || {}) },
      core: { ...(template.core || {}), ...(char.core || {}) },
      activation: { ...(template.activation || {}), ...(char.activation || {}) },
      examples: { ...(template.examples || {}), ...(char.examples || {}) },
      lorebook: { ...(template.lorebook || {}), ...(char.lorebook || {}) },
      injection: {
        characterNote: { ...(template.injection?.characterNote || {}), ...(char.injection?.characterNote || {}) },
        postHistory: { ...(template.injection?.postHistory || {}), ...(char.injection?.postHistory || {}) }
      },
      relationship: { ...(template.relationship || {}), ...(char.relationship || {}) },
      meta: { ...(template.meta || {}), ...(char.meta || {}) },
      gameId: gameId,
      createdAt: new Date()
    }));

    const createdChars = [];
    const patchedChars = [];
    for (const charData of defaultCharacters) {
      const existing = existingMap.get(String(charData._id));
      if (!existing) {
        // 不存在则创建
        const created = await Character.create(charData);
        await worldDataManager.stampVersion('character', created._id);
        createdChars.push(created);
        continue;
      }

      // 存在则按 reconcile 引擎补全缺失字段（66 号 Phase 2：替代硬编码补丁，游戏初始化字段集不变）
      const { patches, addedFields } = worldDataManager.reconcileDoc(
        'character',
        charData,
        existing,
        { fields: ['name', 'core', 'congenital', 'mingPan', 'observationProtocol'] }
      );

      if (addedFields.length > 0) {
        await Character.updateOne({ _id: existing._id }, { $set: patches });
        await worldDataManager.stampVersion('character', existing._id);
        patchedChars.push({ name: existing.name, fields: addedFields });
        Logger.info(`[initDefaultCharacters] 补充角色 ${existing.name} 缺失字段: ${addedFields.join(', ')}`);
      }
    }

    if (createdChars.length > 0) {
      Logger.info(`为游戏 ${gameId} 创建了 ${createdChars.length} 个默认角色`);
    }
    if (patchedChars.length > 0) {
      Logger.info(`为游戏 ${gameId} 补充了 ${patchedChars.length} 个默认角色的缺失字段`);
    }
    if (createdChars.length === 0 && patchedChars.length === 0) {
      Logger.info('默认角色已存在且数据完整，跳过初始化');
    }

    // 自动为默认角色应用日程模板
    try {
      const characterIds = createdChars.map(c => c._id);
      const autoResult = await ScheduleTemplateService.autoApplyByCharacter({
        gameId,
        saveId: null,
        characterIds,
        mode: 'fill_empty'
      });
      Logger.info(
        `[initDefaultCharacters] 自动应用日程模板: 应用 ${autoResult.applied.length}, 跳过 ${autoResult.skipped.length}, 错误 ${autoResult.errors.length}`
      );
    } catch (autoError) {
      Logger.error('[initDefaultCharacters] 自动应用日程模板失败:', autoError);
    }
  } catch (error) {
    Logger.error('初始化默认角色失败:', error);
  }
}

/**
 * 初始化默认世界书条目
 * 为大荒九丘创建世界设定条目
 */
async function initDefaultWorldbookEntries(defaults = null) {
  try {
    if (!defaults) {
      defaults = require('../data/default-games.json');
    }

    const defaultEntriesConfig = defaults.worldbookEntries || [];
    if (defaultEntriesConfig.length === 0) {
      Logger.info('default-games.json 中无世界书条目配置');
      return;
    }

    // 按 name 去重：仅创建不存在的默认条目，避免用户已有自定义条目时跳过全部
    const existingNames = new Set(
      (await WorldbookEntry.find({}, 'name')).map(e => e.name)
    );

    const defaultEntries = defaultEntriesConfig
      .filter(entry => !existingNames.has(entry.name))
      .map(entry => ({
        ...entry,
        gameId: null,
        isGlobal: true
      }));

    if (defaultEntries.length === 0) {
      Logger.info('所有默认世界书条目已存在，跳过初始化');
      return;
    }

    const createdEntries = await WorldbookEntry.insertMany(defaultEntries);
    Logger.info(`创建了 ${createdEntries.length} 个默认世界书条目`);
  } catch (error) {
    Logger.error('初始化默认世界书条目失败:', error);
  }
}

/**
 * 为新创建的游戏创建默认角色
 */
async function createDefaultCharactersForGame(gameId, defaults = null) {
  try {
    if (!defaults) {
      defaults = require('../data/default-games.json');
    }

    const template = defaults.characters.defaultTemplate || {};
    const newGameDefaults = defaults.characters.newGameDefaults || [];

    const defaultCharacters = newGameDefaults.map((char, idx) => ({
      ...template,
      ...char,
      // ★G-4a：模板 newGameDefaults 未带 characterId ⇒ Character 校验 required 失败（向导/伙伴被静默跳过）
      characterId: char.characterId || `char_${Date.now()}_${idx}`,
      visual: { ...(template.visual || {}), ...(char.visual || {}) },
      core: { ...(template.core || {}), ...(char.core || {}) },
      activation: { ...(template.activation || {}), ...(char.activation || {}) },
      examples: { ...(template.examples || {}), ...(char.examples || {}) },
      lorebook: { ...(template.lorebook || {}), ...(char.lorebook || {}) },
      injection: {
        characterNote: { ...(template.injection?.characterNote || {}), ...(char.injection?.characterNote || {}) },
        postHistory: { ...(template.injection?.postHistory || {}), ...(char.injection?.postHistory || {}) }
      },
      relationship: { ...(template.relationship || {}), ...(char.relationship || {}) },
      meta: { ...(template.meta || {}), ...(char.meta || {}) },
      gameId: gameId,
      createdAt: new Date()
    }));

    // 使用逐个 create() 代替 insertMany()，确保触发 pre('save') 钩子
    const createdChars = [];
    for (const charData of defaultCharacters) {
      const created = await Character.create(charData);
      createdChars.push(created);
    }
    Logger.info(`为新游戏 ${gameId} 创建了 ${createdChars.length} 个默认角色`);

    // 自动为新角色应用日程模板
    try {
      const characterIds = createdChars.map(c => c._id);
      const autoResult = await ScheduleTemplateService.autoApplyByCharacter({
        gameId,
        saveId: null,
        characterIds,
        mode: 'fill_empty'
      });
      Logger.info(
        `[createDefaultCharactersForGame] 自动应用日程模板: 应用 ${autoResult.applied.length}, 跳过 ${autoResult.skipped.length}, 错误 ${autoResult.errors.length}`
      );
    } catch (autoError) {
      Logger.error('[createDefaultCharactersForGame] 自动应用日程模板失败:', autoError);
    }
  } catch (error) {
    Logger.error('为新游戏创建默认角色失败:', error);
  }
}

// 获取游戏聊天界面配置
router.get('/:id/chatui', async (req, res) => {
  try {
    const game = await GameService.findByIdOrSlug(req.params.id);
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    
    ResponseUtil.success(res, game.chatUIConfig || null);
  } catch (error) {
    Logger.error('获取聊天界面配置失败:', error);
    ResponseUtil.error(res, '获取配置失败', 500);
  }
});

// 更新游戏聊天界面配置
router.put('/:id/chatui', authMiddleware.verifyToken, async (req, res) => {
  try {
    const { html, css, js } = req.body;
    
    const game = await GameService.findByIdOrSlug(req.params.id);
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    
    // 权限检查：只有作者或管理员可以修改
    const userId = req.userId;
    if (game.creator !== userId && req.userRole !== 'admin') {
      return ResponseUtil.error(res, '无权限修改此游戏', 403);
    }
    
    // 更新配置
    game.chatUIConfig = {
      html,
      css,
      js,
      updatedAt: new Date()
    };
    
    await game.save();
    
    Logger.info(`更新游戏 ${req.params.id} 聊天界面配置`);
    ResponseUtil.success(res, game.chatUIConfig, '配置已保存');
  } catch (error) {
    Logger.error('保存聊天界面配置失败:', error);
    ResponseUtil.error(res, '保存配置失败', 500);
  }
});

/**
 * 获取游戏的世界书条目
 * GET /api/games/:id/worldbook
 */
router.get('/:id/worldbook', authMiddleware.optionalAuth, async (req, res) => {
  try {
    const { id } = req.params;
    Logger.debug(`[worldbook] GET request, id=${id}`);

    // [DEBT-2026-0711-WORLDBOOK] 使用统一的 GameService.findByIdOrSlug() 单次 $or 查询
    // 替代旧的"先 slug 查、再 _id 查"两段式 fallback。
    // 设计上 :id 可传 _id（"dahuang-jiuqiu-v3"）或 slug（"dahuang"），两者皆命中。
    // 旧两段式会在日志里出现"未找到→通过 _id 找到"字样，看起来像冲突链路，根因只是 fallback 而非错误。
    const game = await GameService.findByIdOrSlug(id);
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    // [DEBT-2026-0711-WORLDBOOK] gameId 必须是规范的 canonical _id（如 "dahuang-jiuqiu-v3"），
    // 不论请求 URL 传 _id 还是 slug，都归一化为 game._id。
    // 历史教训：旧代码 `const gameId = game._id ? game._id.toString() : id` 在 game 为空时
    // 会回退到 id，曾导致日志里出现"确定的 gameId: dahuang"（非 canonical）这种迷惑性输出。
    const gameId = game._id.toString();

    // [DEBT-2026-0711-WORLDBOOK] 查询条件说明：
    //   - { gameId: gameId }     → 命中"该游戏私有"的世界书条目（gameId === canonical _id）
    //   - { gameId: id }         → 兼容历史：曾有少量条目 gameId 存为 slug 或原始 _id 字符串（保留兜底，避免漏数据）
    //   - { gameId: null }       → 命中"全局公共"的世界书条目（无主）
    //   - { $exists: false }     → 兼容历史：旧条目无 gameId 字段
    // 数据规范后理想形式是仅 { gameId } + { gameId: null }，但兜底两条暂不删除以保兼容。
    let entries = await WorldbookEntry.find({ $or: [{ gameId: gameId }, { gameId: id }, { gameId: null }, { gameId: { $exists: false } }] });

    // 对结果进行排序
    entries.sort((a, b) => {
      const priorityA = a.priority != null ? a.priority : 100;
      const priorityB = b.priority != null ? b.priority : 100;
      if (priorityB !== priorityA) return priorityB - priorityA;

      const dateA = a.createdAt ? new Date(a.createdAt) : new Date(0);
      const dateB = b.createdAt ? new Date(b.createdAt) : new Date(0);
      return dateB - dateA;
    });

    Logger.debug(`[worldbook] resolved gameId=${gameId}, found ${entries.length} entries`);

    // [DEBT-2026-0711-WORLDBOOK] 响应规范化：
    //   data.gameId 永远返回 canonical _id（gameId），不返回 URL 原始参数 (id)。
    //   历史 bug：旧代码 `gameId: id` 是 URL 回显，slug 请求会拿回 "dahuang"（非 canonical），
    //   前端若据此去查其他接口（如 /api/games/${gameId}/scenes）会拿到不一致的结果。
    //   修复后：传 _id 或 slug 都拿到 "dahuang-jiuqiu-v3"，下游永远一致。
    ResponseUtil.success(res, {
      gameId: gameId,
      entries: entries,
      count: entries.length
    });
  } catch (error) {
    Logger.error('获取游戏世界书失败:', error);
    ResponseUtil.error(res, '获取世界书失败', 500);
  }
});

/**
 * 保存游戏的世界书（全局条目）
 * PUT /api/games/:id/worldbook
 */
router.put('/:id/worldbook', authMiddleware.optionalAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.userId;
    const { entries } = req.body;

    // 【DEBT-2026-0711-WORLDBOOK】与 GET /:id/worldbook 保持一致：
    //   - 用 GameService.findByIdOrSlug() 单次 $or 查询替代旧两段式 fallback
    //     （减少 1 次 DB 往返；与 601bfcc 引入的 7 处其他路由统一）
    //   - gameId 直接取 game._id.toString()，去掉"game._id 不存在则回退 id"的死代码
    //     （上面已 404 排除 game==null，game._id 必然存在）
    const game = await GameService.findByIdOrSlug(id);
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }

    // 权限检查
    if (game.creator && game.creator !== userId && req.userRole !== 'admin') {
      return ResponseUtil.error(res, '无权限编辑此游戏的世界书', 403);
    }

    const gameId = game._id.toString();
    
    // 批量更新/创建世界书条目，并删除不在列表中的条目
    const results = [];
    const entryIds = [];
    
    for (const entry of entries || []) {
      const entryData = {
        ...entry,
        gameId: gameId,
        isGlobal: true
      };
      
      try {
        if (entry._id && !entry._id.toString().startsWith('wb_')) {
          // ★P3c（DESIGN §八 / MASTER 编辑器收养守卫）：**全局条（gameId=null）不得被编辑器收养**。
          //   旧病：GET 带全局条 → PUT 时 entryData.gameId 覆写为本书 ⇒ 全局条私有化，再保存被删。
          //   守卫：命中既有全局条 ⇒ 跳过（不改、不收养、不进 entryIds）并探针留痕。
          const existing = await WorldbookEntry.findById(entry._id).select('gameId name').lean();
          if (existing && existing.gameId == null) {
            try {
              require('../utils/probeLogger').probe('世界书-编辑守卫',
                `拒收养 全局条=${String(existing._id)} 名=${existing.name || entry.name || '-'} 书=${gameId}`);
            } catch (_) { /* 埋点静默 */ }
            continue;
          }
          // 更新现有条目
          const updated = await WorldbookEntry.findByIdAndUpdate(entry._id, {
            ...entryData,
            updatedAt: new Date()
          });
          if (updated) {
            results.push(updated);
            entryIds.push(entry._id.toString());
          }
        } else {
          // 创建新条目
          const created = await WorldbookEntry.create(entryData);
          results.push(created);
          entryIds.push(created._id.toString());
        }
      } catch (err) {
        Logger.error('保存世界书条目失败:', err);
      }
    }
    
    // 删除不在传入列表中的条目
    if (entryIds.length > 0) {
      const deleted = await WorldbookEntry.deleteMany({
        gameId: gameId,
        _id: { $nin: entryIds }
      });
      if (deleted.deletedCount > 0) {
        Logger.info(`删除了 ${deleted.deletedCount} 个不在列表中的世界书条目`);
      }
    } else {
      // 如果传入的条目为空，删除所有该游戏的世界书条目
      const deleted = await WorldbookEntry.deleteMany({ gameId: gameId });
      if (deleted.deletedCount > 0) {
        Logger.info(`清空了游戏 ${game.title} 的所有世界书条目: ${deleted.deletedCount} 条`);
      }
    }

    Logger.info(`用户 ${userId} 保存了游戏 ${game.title} 的世界书: ${results.length} 条`);
    ResponseUtil.success(res, {
      gameId: gameId,
      entries: results,
      count: results.length
    }, '世界书保存成功');
  } catch (error) {
    Logger.error('保存游戏世界书失败:', error);
    ResponseUtil.error(res, '保存世界书失败', 500);
  }
});


/**
 * 解析游戏 ID（同时支持 _id 与 slug）
 * GET /api/games/resolve-id?key=xxx
 */
router.get('/resolve-id', async (req, res) => {
  try {
    const { key } = req.query;
    if (!key) {
      return ResponseUtil.error(res, '缺少 key 参数', 400);
    }
    
    const game = await GameService.findByIdOrSlug(key);
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    
    ResponseUtil.success(res, {
      _id: game._id.toString(),
      slug: game.slug,
      title: game.title
    }, '游戏 ID 解析成功');
  } catch (error) {
    Logger.error('解析游戏 ID 失败:', error);
    ResponseUtil.error(res, '解析失败', 500);
  }
});

/**
 * 获取游戏详情
 * GET /api/games/:slug
 */
router.get('/:slug', async (req, res) => {
  try {
    // 先查找游戏（不限制状态，让创建者可以访问草稿）
    const game = await Game.findOne({ slug: req.params.slug });
    
    if (!game) {
      return ResponseUtil.error(res, '游戏不存在', 404);
    }
    
    // 如果游戏是草稿状态，只有创建者可以访问
    if (game.status === 'draft') {
      const authHeader = req.headers.authorization;
      let isCreator = false;
      
      if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
          const jwt = require('jsonwebtoken');
          const config = require('../config');
          const token = authHeader.substring(7);
          const decoded = jwt.verify(token, config.jwt.secret);
          isCreator = decoded.userId === game.creator;
        } catch (e) {
          // Token 无效，视为非创建者
        }
      }
      
      if (!isCreator) {
        return ResponseUtil.error(res, '游戏尚未发布', 403);
      }
    }
    
    // 增加播放次数（仅已发布游戏）
    if (game.status === 'published' && game.incrementPlays) {
      await game.incrementPlays();
    }

    // 【TD-20260914-PROLOGUE-P0 S1·读侧 fallback（雷定音：模板即权威·不动真库）】
    // Game.config 是声明式扁平 nested path（strict）——未声明的 config.prologue 在真库永不存在；
    // 且 initDefaultGames 对已存在 slug 见即跳过、worldDataManager 无 game 实体 ⇒ 模板改动不会进真库。
    // 序章文本随世界包分发：真库缺失时回落 default-games.json 模板（改词零成本·零真库写入）。
    // ★TD-20260917-BATCHC1：内联实现已**收敛到 `services/prologueConfigService`（唯一入口）**——
    //   装配链（`dialogueContextBuilder` 的既定事实注入）与本 route **同源调用**（判例㉑）；
    //   行为与抽出前**逐字一致**（真库优先 · 按 slug 精确匹配 · 缺则 null · 异常只 warn）。
    // ★OPENING-ARCH-20261112 P3a：开场配置回落（模板）——真库 config.opening 缺时注入，供前端按出生地选实例。
    //   与 prologue 回落同源（prologueConfigService 唯一入口·判例㉑）；payload 只 toObject 一次（S9 源码钉）。
    let payload = game;
    if (!game.config?.prologue || !game.config?.opening) {
      const PrologueConfig = require('../services/prologueConfigService');
      const tplPrologue = game.config?.prologue ? null : PrologueConfig.getPrologueConfig(game, req.params.slug);
      const tplOpening = game.config?.opening ? null : PrologueConfig.getOpeningConfig(game, req.params.slug);
      if (tplPrologue || tplOpening) {
        payload = game.toObject();
        payload.config = { ...(payload.config || {}) };
        if (tplPrologue) payload.config.prologue = tplPrologue;   // 语义/顺序逐字保留
        if (tplOpening) payload.config.opening = tplOpening;      // P3a 新增（{version, sequence} 容器）
      }
    }

    ResponseUtil.success(res, payload);
  } catch (error) {
    Logger.error('获取游戏详情失败:', error);
    ResponseUtil.error(res, '获取游戏详情失败', 500);
  }
});

// 导出路由和初始化函数
module.exports = router;
module.exports.initDefaultGames = initDefaultGames;
