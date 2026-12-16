const mongoose = require('mongoose');

/**
 * 游戏/世界模型
 * 每个游戏代表一个独立的AI互动世界
 */
/**
 * 游戏/世界模型
 * 每个游戏代表一个独立的AI互动世界
 */
  const gameSchema = new mongoose.Schema({
  _id: { type: String },
    // 基础信息
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100
    },
    
    subtitle: {
      type: String,
      trim: true,
      maxlength: 200
    },
    
    // 游戏标识
    slug: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true
    },
    
    // 封面图
    cover: {
      type: String,
      default: ''
    },
    
    // 背景图
    background: {
      type: String,
      default: ''
    },
    
    // 简介
    description: {
      type: String,
      maxlength: 2000
    },
    
    // 详细世界观
    worldSetting: {
      type: String,
      maxlength: 10000
    },
    
    // 创作者
    creator: {
      type: String,
      ref: 'User',
      default: null
    },
    
    // 创作者名称（冗余存储，方便展示）
    creatorName: {
      type: String,
      trim: true
    },
    
    // 游戏分类/标签
    tags: [{
      type: String,
      trim: true
    }],
    
    // 游戏类型
    genre: {
      type: String,
      enum: ['修仙', '奇幻', '科幻', '历史', '现代', '悬疑', '恋爱', '其他'],
      default: '其他'
    },
    
    // 状态
    status: {
      type: String,
      enum: ['draft', 'published', 'archived'],
      default: 'draft'
    },
    
    // 可见性
    visibility: {
      type: String,
      enum: ['public', 'private', 'unlisted'],
      default: 'public'
    },
    
    // 统计数据
    stats: {
      plays: { type: Number, default: 0 },
      likes: { type: Number, default: 0 },
      favorites: { type: Number, default: 0 },
      rating: { type: Number, default: 0 },
      ratingCount: { type: Number, default: 0 }
    },
    
    // 配置
    config: {
      aiModel: { type: String, default: '' },
      allowCustomCharacter: { type: Boolean, default: true },
      enableWorldbook: { type: Boolean, default: true },
      openingMessage: { type: String, default: '欢迎来到这个世界！' },
      themeColor: { type: String, default: '#8a6d3b' },
      bgm: { type: String, default: '' },
      // ★开场引导架构（TD-20261112-OPENING-ARCH P3a · DESIGN §三/§十二）：容器 `{version, sequence[]}`
      //   strict nested 未声明 ⇒ 真库该键恒不存在（判例同 config.prologue / data.intro 被 strict 剥皮）
      //   ★不设 default（真库缺 = GET /:slug 读侧回落模板的唯一判据）
      opening: { type: mongoose.Schema.Types.Mixed }
    },
    
    // 聊天界面配置
    chatUIConfig: {
      html: { type: String, default: '' },
      css: { type: String, default: '' },
      js: { type: String, default: '' },
      updatedAt: { type: Date }
    },
    
    // 版本控制
    version: { type: Number, default: 1 },

    // 皇极V2 世界版本号（DESIGN-20260828-HUANGJI-V2 决策点②·DLC 版本号语义·自增整数）
    // 开档时取当前值入快照档（save.data.worldVersion·快照档 ≥1 与 0=未快照语义不相交）；
    // bump 口=脚本/DB 手改（71 清单 §3.4 定音：不随编辑器保存自动++——`routes/games.js` 的 `game.version += 1`
    // 无条件++致版本语义失效是反面教材）。写口隔离红利：`routes/games.js` 的 `PUT /:id` `updateFields` 白名单
    // 不含本字段，客户端无法经 PUT 篡改。
    // registry 已入册（TD-20260929-GAMES P2 · 负责人 2026-09-29 定音乙案）：`backend/schemas/registry-game.json`
    // 登记本字段 authority='runtime'（B 类：模板永不覆盖），`schemas/index.js` 有 `game` 实体、
    // `registry-diff.js` ENTITIES 有 `{ entity:'game', sparse:true }`（实测 registryOnly=0 / modelOnly=0）。
    // ★本条是 2026-08-29 那句「registry-diff.js ENTITIES 无 game 实体，本字段不入 diff 口径」的**改述**
    //   ——该句随本批接入而失真，按 ③-7 就地修正（旧读法：「零面存照」；新读法：已入册且入 diff 口径）。
    worldVersion: { type: Number, default: 1 },
    
    // 父游戏（如果是 fork 的）
    parentGame: {
      type: String,
      ref: 'Game',
      default: null
    }
  }, { timestamps: true });

  gameSchema.index({ status: 1, visibility: 1 });
  gameSchema.index({ creator: 1 });
  gameSchema.index({ tags: 1 });
  gameSchema.index({ genre: 1 });
  gameSchema.index({ 'stats.plays': -1 });
  gameSchema.index({ createdAt: -1 });

  gameSchema.methods.incrementPlays = async function() {
    this.stats.plays += 1;
    await this.save();
  };

  gameSchema.methods.getSummary = function() {
    return {
      id: this._id,
      title: this.title,
      subtitle: this.subtitle,
      slug: this.slug,
      cover: this.cover,
      genre: this.genre,
      creatorName: this.creatorName,
      stats: this.stats,
      tags: this.tags,
      status: this.status,
      createdAt: this.createdAt
    };
  };

  gameSchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'mem_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
});

module.exports = mongoose.model('Game', gameSchema);
