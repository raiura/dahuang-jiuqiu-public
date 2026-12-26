const mongoose = require('mongoose');
// ★TD-20261018-SCENEBORN：八维「游戏内时间」子 schema（`birthTime` 用）。
//   为什么复用这一份：它是仓内**唯一已导出**、且已被 `models/object.js:191` 复用的八维定义
//   （判例㉑「一族一形」）。★注意它声明 `hour max:23`，与「辰位 0..11」定音冲突 ——
//   本批**不改**该 schema（Object 共用），0..11 由**写口 Joi + birthTimeGuard** 守。
const { SpacetimeSchema } = require('./shared/xiang-core');

const realmAuthorBlueprintSchema = new mongoose.Schema({
  passageKey: { type: String, required: true, match: /^[a-z][a-z0-9-]{1,47}$/ },
  displayName: { type: String, trim: true, maxlength: 24, default: '' },
  discoveryMode: { type: String, required: true, enum: ['open', 'observe', 'explore'], default: 'open' },
  entryPrompt: { type: String, trim: true, maxlength: 80, default: '' },
  interactionMode: { type: String, required: true, enum: ['terminal', 'explore'], default: 'terminal' },
  clues: {
    type: [{ type: String, trim: true, minlength: 1, maxlength: 12 }],
    default: [],
    validate: {
      validator: value => Array.isArray(value) && value.length <= 8
        && new Set(value).size === value.length,
      message: 'clues 最多 8 项且逐项唯一'
    }
  },
  enabled: { type: Boolean, required: true, default: true },
  dimension: { type: String, required: true, enum: ['地底', '地表', '人境', '天际', '灵脉', '虚空'] },
  theme: { type: String, required: true, trim: true, maxlength: 40 },
  titleSuffix: { type: String, required: true, enum: ['回音', '旧痕', '余光', '沉响'] },
  motifs: {
    type: [{ type: String, trim: true, minlength: 1, maxlength: 12 }],
    required: true,
    validate: {
      validator: value => Array.isArray(value) && value.length >= 1 && value.length <= 6
        && new Set(value).size === value.length,
      message: 'motifs 须为 1–6 项且逐项唯一'
    }
  },
  atmosphere: { type: String, required: true, enum: ['寒', '幽', '静', '明', '空'] },
  evidenceRefs: {
    type: [{ type: String, trim: true, minlength: 1, maxlength: 80 }],
    required: true,
    validate: {
      validator: value => Array.isArray(value) && value.length >= 1 && value.length <= 8
        && new Set(value).size === value.length,
      message: 'evidenceRefs 须为 1–8 条且逐项唯一'
    }
  },
  scope: { type: String, required: true, enum: ['save'], default: 'save' },
  terminal: { type: Boolean, required: true, enum: [true], default: true }
}, { _id: false });

const realmDesignSchema = new mongoose.Schema({
  authorBlueprints: {
    type: [realmAuthorBlueprintSchema],
    required: true,
    default: [],
    validate: {
      validator: value => Array.isArray(value) && value.length <= 16
        && new Set(value.map(item => item.passageKey)).size === value.length,
      message: 'authorBlueprints 最多 16 份且 passageKey 必须唯一'
    }
  },
  aiPolicy: {
    mode: { type: String, required: true, enum: ['off', 'assist', 'save_auto'] },
    allowedDimensions: {
      type: [{ type: String, enum: ['地底', '地表', '人境', '天际', '灵脉', '虚空'] }],
      default: [],
      validate: {
        validator: value => Array.isArray(value) && value.length <= 6 && new Set(value).size === value.length,
        message: 'allowedDimensions 最多 6 项且逐项唯一'
      }
    },
    allowedThemes: {
      type: [{ type: String, trim: true, minlength: 1, maxlength: 40 }],
      default: [],
      validate: {
        validator: value => Array.isArray(value) && value.length <= 16 && new Set(value).size === value.length,
        message: 'allowedThemes 最多 16 项且逐项唯一'
      }
    },
    allowedMotifs: {
      type: [{ type: String, trim: true, minlength: 1, maxlength: 12 }],
      default: [],
      validate: {
        validator: value => Array.isArray(value) && value.length <= 32 && new Set(value).size === value.length,
        message: 'allowedMotifs 最多 32 项且逐项唯一'
      }
    },
    interactionMode: { type: String, required: false, enum: ['terminal', 'explore'], default: undefined },
    maxPassagesPerSave: { type: Number, required: true, min: 1, max: 16 },
    terminal: { type: Boolean, required: true, enum: [true], default: true }
  }
}, { _id: false });

/**
 * 场景配置模型
 * 存储游戏内的场景定义：地点、时辰氛围、相邻场景、可交互物件
 */
const sceneSchema = new mongoose.Schema({
  _id: { type: String },
  
  // 关联游戏
  gameId: {
    type: String,
    ref: 'Game',
    required: true
  },
  
  // 场景唯一标识（路径格式，支持 1~9 层，由作者自由定义层级语义）
  // 示例: dahuang/jiuqiu/qingqiu/luoxing/shanmen (5层)
  // 示例: galaxy/planet/continent/city (4层)
  sceneId: {
    type: String,
    required: true,
    trim: true
  },
  
  sceneName: {
    type: String,
    required: true,
    trim: true
  },
  
  // 画布坐标（编辑器拖拽定位）
  x: { type: Number, default: 0 },
  y: { type: Number, default: 0 },
  // ★P2-γ-1.5 坐标契约：该场景 x/y 保存时的编辑器画布宽/高（fluid 视口归一化基准）。
  //   null = 旧数据（无契约）⇒ CityView 按旧 cover 公式 fallback；重存后写入。
  editorAspect: { type: Number, default: null },

  // ★D-7A（TD-20261028-D7A · 雷 2026-10-28 定音 G3）：
  //   世界地图锚 = 相对**世界底图**的 0..1 归一坐标；只给 d1–d4 标（30 个），d5/d6 仍用父图 local。
  //   ★与 x/y 的区别：x/y 是编辑器每个父图的 local 坐标；worldAnchor 才是世界图上的位置。
  //   ★旧数据/未标 = null；不迁移、不猜、不用像素算距离（距离仍走 resolveMoveCost / D-4）。
  worldAnchor: {
    x: { type: Number, min: 0, max: 1, default: null },
    y: { type: Number, min: 0, max: 1, default: null },
    mapAspect: { type: Number, min: 0.1, max: 10, default: null }
  },
  
  // 统一路径语义（从 sceneId 自动推导）
  parentPath: {
    type: String,
    default: '',
    index: true
  },

  // ===== 场景标识体系（GW-013 C+ / TD-SCENE-IDENTITY-CPLUS-20260818）=====
  // 铁律：标识 immutable（sceneId 落库定终身）/ 层级 mutable（parentRef 承载）/ 废弃不删除
  parentRef: {
    type: String,
    default: '',
    index: true
    // 父场景 sceneId（''=根）。层级关系的唯一权威来源；
    // parentPath/depth 是 parentRef 链的派生缓存，移动节点=改 parentRef+重算缓存
  },

  deprecated: {
    type: Boolean,
    default: false
    // 废弃标记（废弃不删除：数据保留可解释历史引用，展示层默认隐藏）
  },

  // ===== 疆域派生读侧缓存（TD-TERRITORY-WA-20260827·TERRITORY 讨论稿 Q1 双轨定音）=====
  // factionOwnershipCache 是 Faction.territory.nodes 的派生缓存（authority 在 Faction 侧，本字段永可重建）——
  // 与 parentPath/depth 之于 parentRef 同构 doctrine；唯一写者=territoryService.syncTerritoryCache（单入口幂等物化）
  factionOwnershipCache: {
    factionId: { type: mongoose.Schema.Types.Mixed, default: null },  // 势力 _id（**String 化归一**——契约暗卫 D1：与 Character.factionId 同载体；写入方 territoryService String(f._id)）
    factionName: { type: String, default: '' },
    factionColor: { type: String, default: '' },  // 势力自定义色快照（HJVP2.1 X2 W-C-1.5·值取 Faction.color；''=未自定义→前端散列兜底。唯一写者同上·派生可重建）
    syncedAt: { type: Date, default: null }
  },

  // ★TD-20261002-PROPAGATE F-7（雷 2026-10-02 定音「零消耗层手动指定·默认关」）：
  //   freeMovement=true ⇒ 从本场景出发到**同镇**（parentSettlement 同值）邻居的移动 **免耗辰**
  //   （sceneTopologyService.getPath/getMoveTimeCost 按 0 算——**只对本场景出发的边生效**·非全镇广播）。
  //   ★默认 false（判例㉓）——现全 1 辰是有意的保守态（防 NPC 日程/来访/邀人决策出 bug·雷 09-24 原话存照）。
  freeMovement: { type: Boolean, default: false },

  description: {
    type: String,
    trim: true
  },
  
  // 时辰氛围
  hourlyAtmosphere: {
    default: { type: String, default: '' },
    override: {
      type: Map,
      of: String
    }
  },
  
  // 场景开放规则
  accessMode: {
    type: String,
    enum: ['hard', 'soft', 'open'],
    default: 'open'
  },
  
  openHours: [{
    type: Number
  }],

  // 地点功能标签（编辑器可配置）
  sceneTags: [{
    type: String,
    enum: ['trading', 'quest', 'rest', 'cultivation', 'access_control', 'info', 'social']
  }],
  
  // 相邻场景
  adjacentScenes: [{
    sceneId: { type: String, required: true },
    direction: String,
    directionName: String,
    distance: String,
    transitionText: String,
    timeCost: { type: Number, default: 1 },
    condition: String,
    alternativeText: {
      type: Map,
      of: String
    },
    waypoints: [{ x: Number, y: Number }],
    lineType: { type: String, enum: ['solid', 'dashed', 'glow', 'hidden'], default: 'solid' }
  }],
  
  // 默认在场角色
  defaultCharacters: [{
    type: String
  }],
  
  // 可交互物件
  interactableObjects: [{
    objectId: String,
    name: String,
    description: String,
    interactable: { type: Boolean, default: true },
    linkedCharacter: String
  }],
  
  // 图标（编辑器已使用，iconId 预留 Gallery V2 接入）
  iconId: { type: String, default: '' },
  customIconUrl: { type: String, default: '' },
  iconScale: { type: Number, default: 1.0 },

  // 背景CG
  backgroundCG: {
    default: String,                        // 对话全屏背景 CG 标识
    thumbnail: { type: String, default: '' }, // 地图节点缩略图 CG 标识
    levelView: { type: String, default: '' }, // 【V3】层级视图背景图（地图窗口中作为父层级时的背景）
    variants: [{
      condition: String,
      cgId: String
    }]
  },

  // ========== ☯ 先天卦象（八为体）==========
  hexagram: {
    upperTrigram: { type: String, default: '' },   // 上卦（天盘）— 后端自动推导
    lowerTrigram: { type: String, default: '' },   // 下卦（地盘）— 由方位确定
    name: { type: String, default: '' },           // 卦名 — 自动计算
    symbol: { type: String, default: '' },         // 卦符 — 自动计算
    primordialNumber: { type: Number, default: 0 },// 先天数 — 自动计算
    upperNote: { type: String, default: '' },      // 上卦推导说明
    // ★★A-2（TD-20261016-OPENING-ARCH §7.2）：补 `original` / `shaoYongPosition` 声明
    //   病灶：`deriveFullHexagram` 成功支产 **9 键**，而此处只声明 **6 键** ∧ Joi 也只 6 键 ∧ `strict:true`
    //   ⇒ ★`original`（卦辞）/`shaoYongPosition` **被双闸静默丢弃**（"白算"）
    //   ⇒ 真库仅 **16/88** 有它们（唯一来源 = 一处原生驱动 `bulkWrite` 的脚本）
    //   ★加性变更 ⇒ **零读数变化**（只多两个**可选**键）· ★存量 16 档**保留不回溯改写**
    original: { type: String, default: '' },        // 卦辞原文（《周易》本经）
    shaoYongPosition: { type: String, default: '' } // 邵雍序位
  },

  // ========== 六观（六爻空间描写）==========
  sixViews: [{
    dimension: { type: String, default: '' },      // 维度标识：地底/地表/人境/天际/灵脉/虚空
    description: { type: String, default: '' }     // 空间描写文本
  }],

  // ========== 裂变参数 ==========
  parentYao: { type: Number, min: 0, max: 5, default: null },  // 在父级六观中的爻位（0=初爻~5=上爻）
  bearing: { type: String, default: '' },                        // 空间方位（文王八卦定位：坎北/离南/震东/兑西/艮东北/巽东南/坤西南/乾西北）。此为场景的空间坐标，与场景先天卦象独立；场域重卦由「先天卦象 + 皇极时间坐标」实时推演，不存后天变爻。

  // ========== 空间层级深度（Task-SCENE-01 新增）==========
  // 由作者在前端地图编辑器中标记，决定该场景在空间凝练树中的层级
  // depth 越小越靠近世界根（如大荒九丘 depth=1），越大越靠近叶子（如雅阁 depth=6）
  // 不设置时由后端根据 sceneId 路径段数自动推导，但推荐作者显式配置
  // 影响：场景凝练周期（日/月/年/世/运/会）和最小凝练单元判定
  depth: {
    type: Number,
    min: 1,
    max: 9,
    default: null,  // null = 自动推导
    index: true
  },

  // ========== 终止层标记 ==========
  isCutoff: { type: Boolean, default: null },       // null = 未设置，自动推导；true/false = 作者显式设置

  // ========== 六爻入叙事开关（TD-20261026-S0A · 雷 2026-10-26 定音）==========
  // ★语义：off=本场景六观**不入**对话 Prompt（默认）；on=入。
  //   · 雷原话：「六爻是场景地点内部方位的深度补充……不一定要默认载入，给作者自由裁量权。」
  //   · ★默认 off ⇒ 存量 88 档**零行为变化**（新字段不写不生效）；作者在编辑器显式开。
  //   · ★只影响 Prompt 注入口：**不改 `sixViews` 数据**、**不改凝练/变爻链路**（S0A 令 §一）。
  //   · 渲染侧：`WorldLayerRenderer._renderSixViewMaterial`（单段头+逐维行·空则零段）。
  sixViewPrompt: { type: String, enum: ['off', 'on'], default: 'off' },

  // P2.5A：作者图纸与 AI 档内生成规则的唯一生产设计权威；null/缺字段=未配置。
  realmDesign: { type: realmDesignSchema, default: null },

  // ========== 世界入口标记 ==========
  // isStartScene 标记建议的默认出生点，实际出生点由玩家在存档创建时自选
  isStartScene: { type: Boolean, default: false },

  // ========== 出生时间（TD-20261018-SCENEBORN · 雷 2026-10-18 定音）==========
  // ★语义 = 「**该场景在世界里被赋予名字的那一刻**」（游戏内八维时间）。
  //   · 同形：与 `Character.mingPan.birthTime` / `Object.birthTime` 一致（判例㉑ 一族一形）。
  //   · 惯例：★「**全 1 + 绝对年**」（形如 {origin:1,epoch:1,cycle:1,era:1,year:1268000,month:1,day:1,hour:0}）
  //     —— 照 `Faction.foundingTime` 的生产形态；`会典 85 #15`「spacetime 双惯例」**显式取这一支**。
  //   · ★`default: null` —— **空 = 合法终态**（照散修 `foundingTime: null` 先例：
  //     `INV-20260929-P01:111`「是设计内…不是缺陷」·`TD-FACTIONREL-TL1:42`「零框架珠（合法终态）·探针留痕不报警」）。
  //     ★**严禁**写成 `default: () => ({})`：那会把「未设」落成 `{year:1}`（反面教材 `models/object.js:191`），
  //     并让存量在下次保存时被动回填 ⇒ 与「空值合法」直接冲突（P3 反核 P0-2）。
  //   · ★`hour` 的语义 = **辰位 0..11**；共用的 `SpacetimeSchema` 自身声明 `max:23`（Object 共用、本批不动），
  //     故 0..11 的界由**写口（Joi `max(11)`）+ `birthTimeGuard`** 守 —— 要模型层硬界须先定音（会成第三份八维定义）。
  //   · ★与 `createdAt`/`updatedAt`（**现实时间**）**永不互折算**（`会典 85 #15` 铁律；
  //     历史教训：`归藏/运志/36-…v6.1.md:54`「datetime-local（现实时间）→ 游戏内时间」·`FIX-20260604:27` P0 两套时间并用）。
  //   · 用途（另令 SCENEHEX-D5）：供 `d≥5` 上卦取「年」级（现在是常量种子 ⇒ 58 档同卦）。
  birthTime: { type: SpacetimeSchema, default: null },

  // ========== 历史气场（观法·场域触发）==========
  // 【Phase 1 新增】存储场景的历史气场描述文本——Phase 3 中"场域触发·象的召回"的查询种子
  historicalAura: {
    description: {                                   // 历史气场描述文本（用于生成查询向量）
      type: String,
      default: ''
      // 例："五年前于此为苏挽秋挡剑，初爻始动。剑痕已修复，木梁老旧，寒云压顶。"
    },
    linkedEntries: [{                                // 关联的变爻经历 entryId
      entryId: String,
      summary: String,                               // 简短说明
      resonanceYao: { type: Number, min: 0, max: 5 } // 共振爻位 (0~5)
    }],
    lastUpdated: { type: Date, default: null }       // 最后更新时间
  },

  // ===== 治理层元字段 =====
  // 由 worldDataManager.stampVersion() 写入（66 号世界数据治理层 Phase 2）
  _schemaVersion: { type: Number, default: null }
}, {
  timestamps: true
});

// 索引
sceneSchema.index({ gameId: 1 });
sceneSchema.index({ gameId: 1, sceneId: 1 }, { unique: true });

// 虚拟字段 name，统一与 Character/Object 模型的 name 接口
sceneSchema.virtual('name').get(function() {
  return this.sceneName || this.sceneId || '';
});

// 虚拟字段：父场景标识（从 sceneId 推导）
sceneSchema.virtual('parentId').get(function() {
  if (!this.sceneId) return '';
  const parts = this.sceneId.split('/').filter(Boolean);
  if (parts.length <= 1) return '';
  parts.pop();
  return parts.join('/');
});

  // 写入时自动推导 parentPath / parentRef / depth（GW-013 C+：immutable 守卫 + parentRef 派生缓存）
sceneSchema.pre('save', async function(next) {
  try {
    if (!this._id) {
      this._id = 'scn_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
    }

    // 铁律 1：sceneId immutable——落库定终身，改名走「废弃+新建」
    if (!this.isNew && this.isModified('sceneId')) {
      throw new Error('sceneId 不可修改（immutable——GW-013 铁律：标识落库定终身，改名请走废弃+新建）');
    }

    if (this.isNew) {
      // 新建：parentRef 未显式给出时从 sceneId 路径初始推导（出生证明）
      if (!this.parentRef && this.sceneId) {
        const parts = this.sceneId.split('/').filter(Boolean);
        this.parentRef = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
      }
      // 新建不强制父级存在（种子/导入可能乱序创建），但废弃父级冻结其下新增（GW-013 工序5）
      if (this.parentRef) {
        const SceneModel = this.constructor;
        const directParent = await SceneModel.findOne(
          { gameId: this.gameId, sceneId: this.parentRef },
          { sceneId: 1, deprecated: 1 }
        ).lean();
        if (directParent && directParent.deprecated) {
          throw new Error(`parentRef 指向已废弃的场景：${this.parentRef}（废弃冻结其下新增，请先恢复或另选父级）`);
        }
      }
      // 缓存直接取 parentRef 字面
      if (!this.parentPath) this.parentPath = this.parentRef;
      if (this.depth == null && this.sceneId) {
        this.depth = this.sceneId.split('/').filter(Boolean).length;
      }
    } else if (this.isModified('parentRef')) {
      // 铁律 2：层级 mutable——parentRef 变更 = 移动节点，严格校验 + 重算派生缓存
      const newParent = this.parentRef || '';
      if (newParent === this.sceneId) {
        throw new Error('parentRef 不能指向自身（自引用环）');
      }
      if (newParent === '') {
        this.parentPath = '';
        this.depth = 1;
      } else {
        // 沿 parentRef 链上溯：直接父级必须存在；更深祖先缺失时按路径段数兜底（兼容旧孤儿数据/测试链）
        const SceneModel = this.constructor;
        const directParent = await SceneModel.findOne(
          { gameId: this.gameId, sceneId: newParent },
          { sceneId: 1, parentRef: 1, parentPath: 1, deprecated: 1 }
        ).lean();
        if (!directParent) {
          throw new Error(`parentRef 指向不存在的场景：${newParent}`);
        }
        // GW-013 工序5：废弃场景不可作为父级（废弃不删除，但冻结其下新增）
        if (directParent.deprecated) {
          throw new Error(`parentRef 指向已废弃的场景：${newParent}`);
        }
        const visited = new Set([this.sceneId, newParent]);
        let cur = directParent.parentRef || '';
        let depth = 3; // 本节点 = 直接父级(1) + 再上溯链长 + 1
        let hops = 0;
        while (cur) {
          if (visited.has(cur)) {
            throw new Error(`parentRef 链存在环：${[...visited].join(' → ')} → ${cur}`);
          }
          visited.add(cur);
          const parent = await SceneModel.findOne(
            { gameId: this.gameId, sceneId: cur },
            { sceneId: 1, parentRef: 1, parentPath: 1 }
          ).lean();
          if (!parent) {
            // 更深祖先缺失：cur 的路径段数即其深度，直接并入（depth 兜底，不阻断移动）
            depth += cur.split('/').filter(Boolean).length;
            break;
          }
          cur = parent.parentRef || '';
          depth++;
          if (++hops > 20) {
            throw new Error('parentRef 链超过 20 层（疑似环或异常数据）');
          }
        }
        this.parentPath = newParent;
        this.depth = depth - 1; // 根(depth=1)起算，本节点=链中父级数+1
      }
    } else {
      // 常规更新（未动 parentRef）：维持既有 parentPath 兜底推导
      if (!this.parentPath && this.sceneId) {
        const parts = this.sceneId.split('/').filter(Boolean);
        if (parts.length > 1) {
          parts.pop();
          this.parentPath = parts.join('/');
        }
      }
      if (this.depth == null && this.sceneId) {
        this.depth = this.sceneId.split('/').filter(Boolean).length;
      }
    }

    // isCutoff 自动判定（仅当未显式设置时，depth >= 5 标记为终止层）
    if (this.isCutoff === null) {
      const depth = this.depth || (this.sceneId ? this.sceneId.split('/').filter(Boolean).length : 1);
      this.isCutoff = (depth >= 5);
    }
    next();
  } catch (err) {
    next(err);
  }
});

// updateOne / findOneAndUpdate 旁路守卫（Mongoose 查询级；原生驱动脚本不受影响）
function sceneIdImmutableQueryGuard(next) {
  const update = this.getUpdate() || {};
  const touched = (update.$set && Object.prototype.hasOwnProperty.call(update.$set, 'sceneId'))
    || Object.prototype.hasOwnProperty.call(update, 'sceneId');
  if (touched) {
    return next(new Error('sceneId 不可修改（immutable——GW-013 铁律：标识落库定终身，改名请走废弃+新建）'));
  }
  next();
}
sceneSchema.pre('updateOne', sceneIdImmutableQueryGuard);
sceneSchema.pre('findOneAndUpdate', sceneIdImmutableQueryGuard);

// 确保虚拟字段在 toJSON / toObject 时可见
sceneSchema.set('toJSON', { virtuals: true });
sceneSchema.set('toObject', { virtuals: true });

module.exports = mongoose.model('Scene', sceneSchema);
