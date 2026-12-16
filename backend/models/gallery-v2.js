/**
 * Gallery V2.0 Model
 * 世界角色CG自由拓展系统
 */

const mongoose = require('mongoose');

// Gallery V2 Schema Definition
const galleryV2Schema = new mongoose.Schema({
  _id: { type: String },
  gameId: {
    type: String,
    required: true
  },
  characterId: {
    type: String,
    default: null  // null表示通用CG
  },
  characterName: {
    type: String,
    default: ''
  },

  // ===== 图片信息 =====
  name: {
    type: String,
    required: true
  },
  url: {
    type: String,
    required: true
  },
  thumbnail: {
    type: String,
    default: ''
  },

  // ===== CG分类 =====
  type: {
    type: String,
    enum: [
      'background',           // 背景图
      'character_default',    // 角色默认立绘（8表情）
      'character_extended',   // 角色拓展CG
      'scene_event',          // 场景事件CG（多人互动）
      'special_action'        // 特殊动作CG
    ],
    default: 'character_extended'
  },

  // ===== 提示词驱动系统（核心）=====
  triggerSystem: {
    // 触发模式
    mode: {
      type: String,
      enum: ['tag_match', 'prompt_similarity', 'ai_intent_recognition'],
      default: 'tag_match'
    },

    // 触发条件
    conditions: {
      sceneKeywords: [{ type: String }],      // 场景关键词
      emotions: [{ type: String }],           // 情绪标签
      actions: [{ type: String }],            // 动作标签
      relationshipStates: [{ type: String }], // 关系状态
      specialTags: [{ type: String }]         // 特殊标记（R18/血腥等）
    },

    // 权重和概率
    priority: { type: Number, default: 100 },   // 0-1000
    probability: { type: Number, default: 1.0 } // 0-1
  },

  // ===== 显示控制 =====
  display: {
    mode: {
      type: String,
      enum: [
        'fullscreen',      // 全屏
        'character_left',  // 角色左侧
        'character_right', // 角色右侧
        'character_center',// 角色中央
        'overlay',         // 叠加层
        'split_screen'     // 分屏
      ],
      default: 'character_center'
    },
    animation: {
      enter: { type: String, default: 'fade' },  // fade/slide/zoom
      exit: { type: String, default: 'fade' },
      duration: { type: Number, default: 500 }   // ms
    },
    zIndex: { type: Number, default: 10 }
  },

  // ===== 约束条件 =====
  constraints: {
    prerequisites: {
      minFavor: { type: Number, default: 0 },
      maxFavor: { type: Number, default: 100 },
      requiredTags: [{ type: String }],
      forbiddenTags: [{ type: String }]
    },
    cooldown: {
      enabled: { type: Boolean, default: false },
      duration: { type: Number, default: 30 },  // 秒
      global: { type: Boolean, default: false }
    }
  },

  // ===== 元数据 =====
  // ★父键权威名 = `metadata`（TD-20261001-GALLERY5 · P0 2026-10-01 批「按 P0 建议施工」）：
  //   「模板 ≡ 真库」那一侧只有 `metadata`（`data/world/gallery-v2.json` 75/75 · 真库 75/75 · `meta` 0/75）
  //   ⇒ **改声明即可对齐**，存量 75 档不需要迁移。
  //   ★改前逐字（④-22 原值留痕）：`meta: {`（本行原为 `  meta: {`）；本文件另有一处 `pre('save')` 钩子同步改名。
  metadata: {
    description: { type: String, default: '' },
    creator: { type: String, default: '' },
    version: { type: String, default: '2.0.0' },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
    usageCount: { type: Number, default: 0 }
  },

  // ===== 顶层时间戳（★GET 列表的排序键的**承载面**）=====
  // ★为什么要有它（TD-20261001-GCREATED · 负责人 2026-10-01 批「createdAt 的事可以继续」）：
  //   `routes/gallery-v2.js` 的列表查询是 `.sort({ createdAt: -1 })`（**顶层**），真库/模板 **75/75** 都有这个键；
  //   ★而本 schema 此前**没有声明**它 ⇒ Mongoose strict 不产这个键 ⇒ **POST 新建的档没有排序键**
  //     ⇒ 倒序列表里**永远排到队尾**（= 上一批 TD-20261001-GALLERY5 §十-停1 登记的缺口）。
  // ★★**先判清：本 schema 未开 Mongoose 内建时间戳选项**（`new mongoose.Schema({ … })` **没有第二参数**）
  //   ⇒ 无内建 `createdAt/updatedAt` ⇒ 这里手写声明**不存在**"与内建机制冲突 / 字段重复"的问题。
  //   ★本模型与"开了该选项的模型"**不同族**（逐档读数与文件名清单见回执 §二）。
  //   ★本段**刻意不写**那个选项的字面量：写了会让"全仓同型 grep"把**注释**当成代码命中（判例 ④-41）。
  // ★`default: Date.now` **只在 `new`/`create` 时生效**；驱动层 `insertOne` / `updateOne({ upsert })`
  //   等**旁路**不经过它 ⇒ POST 建档口**另显式赋**一次（见 `routes/gallery-v2.js` 的 `createdAt: new Date()`）。
  createdAt: { type: Date, default: Date.now }
});

// 实例方法：计算匹配分数
const calculateMatchScore = function(context) {
  const { scene, emotion, action, relationshipState } = context;
  const conditions = this.triggerSystem.conditions;
  let score = 0;
  let matchDetails = [];

  const sceneText = (scene || '').toLowerCase();

  // 1. 场景关键词匹配 (+1分/词)
  if (conditions.sceneKeywords?.length > 0) {
    conditions.sceneKeywords.forEach(keyword => {
      if (sceneText.includes(keyword.toLowerCase())) {
        score += 1;
        matchDetails.push(`场景词: ${keyword}`);
      }
    });
  }

  // 2. 情绪匹配 (+3分)
  if (emotion && conditions.emotions?.includes(emotion)) {
    score += 3;
    matchDetails.push(`情绪: ${emotion}`);
  }

  // 3. 动作匹配 (+3分)
  if (action && conditions.actions?.includes(action)) {
    score += 3;
    matchDetails.push(`动作: ${action}`);
  }

  // 4. 关系状态匹配 (+2分)
  if (relationshipState && conditions.relationshipStates?.length > 0) {
    conditions.relationshipStates.forEach(state => {
      if (sceneText.includes(state.toLowerCase())) {
        score += 2;
        matchDetails.push(`关系: ${state}`);
      }
    });
  }

  // 5. 特殊标记匹配 (+5分，高权重)
  if (conditions.specialTags?.length > 0) {
    conditions.specialTags.forEach(tag => {
      if (sceneText.includes(tag.toLowerCase())) {
        score += 5;
        matchDetails.push(`特殊: ${tag}`);
      }
    });
  }

  // 6. 应用优先级权重
  const priorityWeight = (this.triggerSystem.priority || 100) / 100;
  score *= priorityWeight;

  return {
    score: Math.round(score * 100) / 100,
    details: matchDetails,
    probability: this.triggerSystem.probability
  };
};

/**
 * ★★死判定（FAVORCLEAN F-2 · 2026-12-14）· 同构死门：**只明标，不接新数值、不修行为**（若修需另令）。
 *
 *   `prereq.minFavor/maxFavor` 门读 `relationshipState.favor`，而生产上 `relationshipState` **恒 `{}`**：
 *   · 活读口：`routes/gallery-v2.js` `POST /match` 的 `cg.checkConstraints(relationshipState)`（`context.relationshipState` 缺省 `{}`）；
 *   · **两个活前端调用点都不传** `relationshipState`（2026-12-14 实读，按函数定位、不写死行号）：
 *       - `public/js/main-window/renderer.js` `loadGalleryCGs`：`getCharacterCG(char.id, { emotion, currentCG })`（无该键）；
 *       - `public/js/main-window/gallery-service.js` `preloadCharacterCGs`：`getCharacterCG(id)`（无 context）；
 *     `public/js/main-window/gallery-service.js` `getCharacterCG` 只是 `context.relationshipState || {}` **透传**；
 *     全仓**无生产者**（`public/js/game/**` 为已废弃 V2，曾传 `{favor,trust,mood}`，不计入活链）；
 *   · 另：真库 75/75 档无 `constraints`（`gallery-v2` 只读探针；与 `gallery-v2-increment-usage.test.js` 同一读数）
 *     ⇒ 即便有人传值，当前也无档带阈值可命中。
 *   ⇒ 与 `playerMovementBeadService` ③ 档（FAVORCLEAN F-1）同构：**活读口 + 无喂值 = 死判定**。
 *   ★勿接新数值（`元册 16-去数值化宪章` §3.1 禁止#2）；★防复发锚：`tests/favor-deadbranch-cleanup.test.js` FC-3。
 *   证据：`docs/运志/INV-20261214-FAVOR-DEADBRANCH_考古.md` §六 R-1。
 */
// 实例方法：检查约束条件
const checkConstraints = function(relationshipState) {
  // 如果没有约束条件，直接通过
  if (!this.constraints || !this.constraints.prerequisites) {
    return { allowed: true };
  }
  
  const prereq = this.constraints.prerequisites;

  // 检查好感度范围
  if (relationshipState?.favor !== undefined) {
    if (prereq.minFavor !== undefined && relationshipState.favor < prereq.minFavor) {
      return { allowed: false, reason: `好感度不足 (${relationshipState.favor}/${prereq.minFavor})` };
    }
    if (prereq.maxFavor !== undefined && relationshipState.favor > prereq.maxFavor) {
      return { allowed: false, reason: `好感度过高 (${relationshipState.favor}/${prereq.maxFavor})` };
    }
  }

  return { allowed: true };
};

// 索引
galleryV2Schema.index({ gameId: 1, characterId: 1 });
galleryV2Schema.index({ 'triggerSystem.conditions.sceneKeywords': 1 });
galleryV2Schema.index({ 'triggerSystem.conditions.emotions': 1 });

// 实例方法
galleryV2Schema.methods.calculateMatchScore = calculateMatchScore;
galleryV2Schema.methods.checkConstraints = checkConstraints;

// 预保存钩子
galleryV2Schema.pre('save', function(next) {
  this.metadata.updatedAt = new Date();
  next();
});

galleryV2Schema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'mem_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
});

module.exports = mongoose.model('GalleryV2', galleryV2Schema, 'gallery-v2');
