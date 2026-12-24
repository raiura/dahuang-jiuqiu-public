const mongoose = require('mongoose');

// 用户设置 Schema 定义
const userSettingsSchema = new mongoose.Schema({
  _id: { type: String },
  userId: {
    type: String,
    ref: 'User',
    required: true,
    unique: true,
    index: true
  },
  
  // 界面偏好
  preferences: {
    theme: { type: String, enum: ['dark', 'light', 'auto'], default: 'dark' },
    dialogStyle: { type: String, enum: ['classic', 'modern', 'minimal'], default: 'classic' },
    language: { type: String, default: 'zh-CN' },
    fontSize: { type: String, enum: ['small', 'medium', 'large'], default: 'medium' }
  },
  
  // 功能开关
  features: {
    autoSave: { type: Boolean, default: true },
    showAvatar: { type: Boolean, default: true },
    typewriterEffect: { type: Boolean, default: true },
    soundEnabled: { type: Boolean, default: false },
    notificationEnabled: { type: Boolean, default: true },
    // 2026-07-08: 场景交互特效开关
    // 背景色调偏移默认关闭（VRC tint 感知过强，易被视为 bug）
    sceneTint: { type: Boolean, default: false },
    // 环境光照与天气粒子默认开启，增强氛围
    sceneLighting: { type: Boolean, default: true },
    sceneParticles: { type: Boolean, default: true },
    // ★★角色自主（2026-09-21 · P3b 自动连线开关）——「让她自己改主意」：
    //   有"变"（爻变）时自动判定并改写她自己那一段日程（第二组守恒律：只有经爻变，主观才合法出为行）。
    //   ★默认 **false**（关）：判定要调 AI（**花钱**）⇒ 由玩家在【主窗口 · 设置中心】自行打开。
    //   ★★为什么必须在此**显式声明**：`PUT /api/user-settings/preferences` 是**动态键**写入
    //     （`Object.keys(features).forEach(...)` ⇒ `$set features.<key>`），而 **mongoose strict 会剥掉未声明路径**
    //     ⇒ 不声明 = **设置改了、后端读不到**（★本文件 2026-08-24「个人提示词只存前端 localStorage、后端零消费＝摆设」
    //     即同一类事故的判例）⇒ 故"声明 + 读回 + 探针"三段一起做（见 `services/decisionAutoWire.js`、
    //     `scripts/check-decision-autowire.js`）。
    characterAutonomy: { type: Boolean, default: false },
    // HISTORY-UX H1b：用户级导演链选择；后端为唯一权威，本地 UI 偏好不再保存此键。
    scriptwriterMode: { type: String, enum: ['auto', 'on', 'off'], default: 'auto' }
  },
  
  // 阅读/对话偏好
  reading: {
    textSpeed: { type: String, enum: ['slow', 'normal', 'fast'], default: 'normal' },
    responseLength: { type: String, enum: ['short', 'medium', 'long'], default: 'medium' },
    creativity: { type: String, enum: ['conservative', 'balanced', 'creative'], default: 'balanced' },
    autoScroll: { type: Boolean, default: true }
  },
  
  // 舞台/角色站位设置（2026-07-08）
  stageSettings: {
    layoutMode: { type: String, enum: ['equal', 'weight', 'auto'], default: 'auto' },
    distanceScaler: { type: Number, default: 1.0 },
    zoomFactor: { type: Number, default: 1.0 },
    autoThreshold: { type: Number, default: 5 },
    focusEnabled: { type: Boolean, default: true },
    focusIntensity: { type: Number, default: 7 },
    animEnabled: { type: Boolean, default: true },
    suppressAuraOnFocus: { type: Boolean, default: true },
    offsetX: { type: Number, default: 0 },
    offsetY: { type: Number, default: 0 }
  },
  
  // 个人提示词（2026-08-24 雷定音：NSFW 等私人内容落点——user-settings.html 个人提示词接线）
  // 此前仅存前端 localStorage（userPersonalSettings.prompts）后端零消费=摆设；接线后注入 AI 链路。
  prompts: {
    background: { type: String, maxlength: 2000, default: '' },   // 世界书背景补充（附加到世界书段）
    prePrompt: { type: String, maxlength: 2000, default: '' }      // 前置提示词（注入 system/每轮对话前）
  },
  
  // 个人简介
  bio: {
    type: String,
    maxlength: 500,
    default: ''
  },
  
  // 元数据
  version: { type: Number, default: 1 },
  lastSyncedAt: { type: Date, default: Date.now }
}, {
  timestamps: true
});

userSettingsSchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'mem_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
});

module.exports = mongoose.model('UserSettings', userSettingsSchema);
