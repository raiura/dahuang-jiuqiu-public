const mongoose = require('mongoose');
// QMZ-20260731-002 F2-1：复用命星系统 StarSchema（与 character.js 同一契约），
// 原「内联避免循环依赖」顾虑不成立——schemas/celestial.js 只依赖 mongoose 与无回引的 canonical UMD
const { StarSchema } = require('./schemas/celestial');
// M-1（TD-20260918-BATCHM·2026-09-18）：修为 sub-schema + 归一函数与 Character **同源**（判例㉑单一出口）
const { CultivationSchema, normalizeCultivation } = require('./schemas/cultivation');
// N-4a（TD-20260918-BATCHN·2026-09-18）：命盘子 schema 改引**同一实例**（判例㉑单一出口）——
// 原「内联，避免循环依赖」顾虑不成立：schemas/bazi.js 只依赖 mongoose（同 schemas/celestial 情形）
const { BaziPillarSchema, MingGongSchema, DaXianStepSchema } = require('./schemas/bazi');
// N-1/N-2/N-3（TD-20260918-BATCHN·2026-09-18）：观法协议 / 关系标签 / 枚举标量 与 Character **同源**
const { observationProtocolFields } = require('./schemas/observation-protocol');
const { RelationshipTagSchema } = require('./schemas/relationship-tag');
const { GENDER_FIELD, FACTION_ROLE_FIELD } = require('./schemas/shared-fields');
// N-4b（TD-20260918-BATCHN·2026-09-18）：命盘 nested 字段工厂（与 schemas/bazi.js 共引）
const { birthTimeFields, qiYunFields, daXianConfigFields } = require('./schemas/ming-pan-fields');

// ========== 主Schema ==========

/**
 * 用户角色设定模型 V3
 * 存储玩家自定义的角色信息，用于与AI对话时的身份设定
 * _schemaVersion: 3 = V3象数升维格式
 */
const userCharacterSchema = new mongoose.Schema({
  _id: { type: String },

  // === Schema版本标记（V3新增）===
  _schemaVersion: {
    type: Number,
    default: 3,
    enum: [1, 2, 3]
  },

  // === 重推导标记（V3新增，供Phase B消费）===
  _needsHexagramDerivation: { type: Boolean, default: false },
  _needsBaziDerivation: { type: Boolean, default: false },

  // 关联用户
  userId: {
    type: String,
    ref: 'User',
    required: true
  },

  // ========== 基础信息（V1兼容，保持不变） ==========
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 50
  },
  title: {
    type: String,
    trim: true,
    maxlength: 100
  },
  gender: { ...GENDER_FIELD },   // N-3：基座常量（enum 与 default:'unknown' 逐字同）
  age: {
    type: String,
    trim: true,
    maxlength: 50
  },
  race: {
    type: String,
    trim: true,
    maxlength: 50,
    default: '人族'
  },
  origin: {
    type: String,
    trim: true,
    maxlength: 100
  },
  location: {
    type: String,
    trim: true,
    maxlength: 100
  },
  // ===== 修为（M-1·TD-20260918-BATCHM）=====
  // 与 Character 同源（`models/schemas/cultivation.js`·判例㉑）：形状收口为
  // `{ realm: String, stage: Number, stageProgress: Number }`（**对象胜**·P0 定音）。
  //   ★玩家侧 `realm` 是**自由文本**（`user-character.html` 的 `<input list>` + datalist
  //     可填自定义流派名）⇒ 基座**不带 enum**；NPC 侧封闭枚举在 NPC 写口校验。
  //   ★存量 UC 文档里仍是字符串（真库 3 条实测）⇒ 由**读侧** `normalizeCultivation` 兜住；
  //     **写入侧一字不转**（P0 令 §一.4：不得静默钳制/就地强转）⇒ 旧客户端送字符串会 **cast 失败**（fail-loud）。
  cultivation: { type: CultivationSchema, default: () => ({}) },
  spiritRoot: {
    type: String,
    trim: true,
    maxlength: 100
  },
  cultivationMethod: {
    type: String,
    trim: true,
    maxlength: 200
  },

  // ===== PC-1（TD-PLAYERCHAR-PC1·2026-09-10）：势力身份三字段（与 Character 同构·向精炼版对齐）=====
  // 依据：DESIGN-20260910-PLAYERCHAR（雷定音 P-2·A案最小径）+ 「同构方向=玩家向 NPC 精炼版对齐」。
  // 语义与 Character 同名三字段一致（`Character.factionId`/`factionRole`/`factionTitle`）：factionId=Faction 实体 _id（散修=null 显式合法态）；
  // factionRole=势力身份三态（无 default——未入势力/未迁移保持 undefined，enum 校验跳过 undefined）；
  // factionTitle=谱系称号名（对应 Faction.memberRoles[].name·用名非ID·身份层组织坐标）。
  // 消费面：toV3Format() → UserSave.data.userCharacter（factionPanelService._resolveMyFactionId 第一级命中）。
  factionId: { type: String, default: null },
  factionRole: { ...FACTION_ROLE_FIELD },   // N-3：基座常量（★两壳皆无 default ⇒ 不得补）
  factionTitle: { type: String, default: '' },

  // ===== M-2（TD-20260918-BATCHM·2026-09-18）：跨书模板溯源（**事实**·非"为哪本书设计"的推测）=====
  // firstBoundGameId = 该模板【首次被绑定】进哪一本书（首绑即溯源）；firstBoundAt = 首绑时刻。
  // 写者唯一 = `routes/userSaves.js` 建档流程（两源合流之后·一处覆盖后端解析模板与前端直供两源）；
  // 只写一次（空 ⇒ 写；非空 ⇒ 永不覆盖）⇒ 幂等。读取消费 = 建档时比对 + 提示（不做硬闸）。
  // ★`default: null` 是**硬约束**不是风格：`{ firstBoundGameId: null }` 过滤条件要能命中"字段缺席"
  //   的存量文档（MongoDB `{f:null}` 匹配"缺失或为 null"）⇒ 保证"首绑只写一次"；写成 `default:''`
  //   会让 `{f:null}` 不匹配空串 ⇒ 每次建档都以为要写（幂等破坏）。
  // ★必须显式声明（mongoose 8 默认 strict ⇒ 未声明路径在 create/findOneAndUpdate 上被静默剥离）。
  firstBoundGameId: { type: String, default: null },
  firstBoundAt: { type: Date, default: null },

  // ===== PC-3（TD-PLAYERCHAR-PC3·2026-09-10）：关系网（与 Character 同构·向精炼版对齐）=====
  // 依据：DESIGN-20260910-PLAYERCHAR（雷定音 P-4「玩家要关系网」）+ 「同构方向=玩家向 NPC 精炼版对齐」。
  // 定义**逐字照搬** `Character.relationshipTags`——勿自造字段、勿搬玩家侧冗余：
  //   tag=关系称谓（如「师妹」「师尊」·呈现用名）；targetCharId=目标角色 _id（**存储用 id**·指向 Character 集合）；
  //   detail=关系细节（必填·告诉 AI「她们之间到底什么关系」·一人多身份多条目）；yaobianBeadId=标签→爻变珠展开态。
  // 数组承载 detail（一人多身份多条目）·索引权威在角色文档（会典74 第三条）。
  // 消费面（PC-3 打通·此前玩家侧无此面）：playerRelationService（name 解析·用名非ID）
  //   → dialogueContextBuilder（玩家关系行）→ SharedContextBuilder.worldLayer → WorldLayerRenderer
  //   【玩家关系】段（standard/scriptwriter **两链共用**·单入口红利）。
  relationshipTags: { type: [RelationshipTagSchema] },   // N-2：基座实例（★无 _id:false·★无 default）

  // ========== V1 零散字段已移除（BUG-2026-0720-V1-LEGACY-POLLUTION） ==========
  // 原字段：appearance / personality / background / goal / items / abilities / relationships
  // 移除原因：与世界角色（Character 模型）设计对齐，统一使用 core 子对象 + congenital 象数字段
  // 回归监控：如前端或外部脚本仍提交这些字段，Mongoose strict 模式会自动过滤；如需恢复兼容，回退此 commit 并加注释
  // 旧存档迁移：依赖 _migrateToV3 中的 V1→core 迁移逻辑已同步移除（见下文）

  // 立绘URL
  avatar: {
    type: String,
    default: ''
  },
  // 代表色
  color: {
    type: String,
    default: '#4CAF50'
  },
  // 角色设定（给AI看的完整设定）
  prompt: {
    type: String,
    maxlength: 3000
  },

  // 是否为当前使用的角色
  isActive: {
    type: Boolean,
    default: true
  },
  // 使用次数统计
  usageCount: {
    type: Number,
    default: 0
  },

  // ========== V3: core子对象（整合零散字段） ==========
  core: {
    description: { type: String, default: '' },      // 综合描述（原appearance扩展）
    personality: { type: String, default: '' },      // 性格（兼容原字段）
    scenario: { type: String, default: '' },         // 当前处境/背景（兼容原background）
    firstMessage: { type: String, default: '' },     // 首次登场语
    background: { type: String, default: '' },       // 详细背景故事（兼容原字段）
    goal: { type: String, default: '' },             // 目标（兼容原字段）
    abilities: { type: String, default: '' },        // 能力（兼容原字段）
    items: { type: String, default: '' }             // 随身物品（兼容原字段）
  },

  // ========== V3: 玩家先天态（补齐） ==========
  congenital: {
    hexagram: {
      name: { type: String, default: '' },
      symbol: { type: String, default: '' },
      primordialNumber: { type: Number, default: 0 },
      shaoYongPosition: { type: String, default: '' },
      upperTrigram: { type: String, default: '' },    // V3新增：上卦
      lowerTrigram: { type: String, default: '' }     // V3新增：下卦
    },
    hexagramText: {
      original: { type: String, default: '' },
      translation: { type: String, default: '' },
      qiAnchor: { type: String, default: '' },        // V3新增：气锚
      xinAnchor: { type: String, default: '' },       // V3新增：心锚
      xingAnchor: { type: String, default: '' }       // V3新增：形锚
    },
    sixYao: [{
      position: { type: String, default: '' },
      bodyCoordinate: { type: String, default: '' },
      lifeStage: { type: String, default: '' },
      physicalDetail: { type: String, default: '' },
      spatialEvent: { type: String, default: '' },
      systemXin: { type: String, default: '' },
      systemXing: { type: String, default: '' }
    }],
    objectAnchors: {
      nearBody: { type: String, default: '' },
      farObject: { type: String, default: '' },
      // V3: celestial 从String改为对象结构（QMZ-20260731-002：star 复用 StarSchema，与 Character 同一契约）
      celestial: {
        star: { type: StarSchema, default: () => ({}) },
        bond: {
          acquiredAt: { type: String, default: '出生时刻' },
          manifestation: { type: String, default: '' },
          strength: { type: Number, default: 0.5, min: 0, max: 1 }
        },
        resonance: {
          year: {
            boost: [{ type: String }],
            suppress: [{ type: String }],
            description: { type: String, default: '' }
          },
          month: {
            boost: [{ type: String }],
            suppress: [{ type: String }],
            description: { type: String, default: '' }
          },
          day: {
            boost: [{ type: String }],
            suppress: [{ type: String }],
            description: { type: String, default: '' }
          },
          hour: {
            boost: [{ type: String }],
            suppress: [{ type: String }],
            description: { type: String, default: '' }
          }
        },
        jupiter: {
          currentPosition: { type: String, default: '' },
          effect: { type: String, default: '' }
        }
      },
      geographic: { type: String, default: '' }
    }
  },

  // ========== V3: 观法协议（补齐） ==========
  // N-1：基座工厂（nested 拓扑一字不动）
  // ★外层**不加** `default: () => ({})`——mongoose 8.22.1 实测**拒绝**（把 `default` 当成嵌套子路径：
  //   `Invalid schema configuration: Default is not a valid type at path observationProtocol.default`）；
  //   而 nested 子键自带 default ⇒ 空构造/`toObject()` 仍**逐字同**今日（见 N-1 探针记录）。
  observationProtocol: observationProtocolFields(),

  // ========== V3: 命盘（新增） ==========
  mingPan: {
    birthTime: { ...birthTimeFields() },         // N-4b：基座工厂（★nested 拓扑一字不动）
    bazi: {
      year: { type: BaziPillarSchema, default: () => ({}) },
      month: { type: BaziPillarSchema, default: () => ({}) },
      day: { type: BaziPillarSchema, default: () => ({}) },
      hour: { type: BaziPillarSchema, default: () => ({}) }
    },
    mingGong: { type: MingGongSchema, default: () => ({}) },
    shenGong: { type: MingGongSchema, default: () => ({}) },
    daXian: { type: [DaXianStepSchema], default: [] },
    qiYun: { ...qiYunFields() },                 // N-4b：基座工厂（★nested 拓扑一字不动）
    daXianConfig: { ...daXianConfigFields() }    // N-4b：基座工厂（★nested 拓扑一字不动）
  },

  // ========== V3: 后天观法偏移（新增，玩家专属） ==========
  acquiredObservation: {
    dimensions: {
      interventionDepth: {
        value: { type: Number, default: 0.5, min: 0, max: 1 },
        bias: { type: String, default: '' },
        swingCount: { type: Number, default: 0 }
      },
      emotionalExpression: {
        value: { type: Number, default: 0.5, min: 0, max: 1 },
        bias: { type: String, default: '' },
        swingCount: { type: Number, default: 0 }
      },
      timeOrientation: {
        value: { type: Number, default: 0.5, min: 0, max: 1 },
        bias: { type: String, default: '' },
        swingCount: { type: Number, default: 0 }
      },
      spaceOrientation: {
        value: { type: Number, default: 0.5, min: 0, max: 1 },
        bias: { type: String, default: '' },
        swingCount: { type: Number, default: 0 }
      }
    },
    dominantHexagram: { type: String, default: '' },
    trajectory: [{
      timestamp: { type: Date, default: Date.now },
      fromHexagram: { type: String, default: '' },
      toHexagram: { type: String, default: '' },
      triggerDimension: { type: String, default: '' },
      triggerBeadId: { type: String, default: '' }
    }]
  }

}, {
  timestamps: true
});

// 索引优化
userCharacterSchema.index({ userId: 1, isActive: 1 });
userCharacterSchema.index({ userId: 1, createdAt: -1 });

// ========== V1/V2 → V3 迁移逻辑（可独立调用，也可在 pre('save') 中自动触发） ==========
userCharacterSchema.methods._migrateToV3 = function() {
  // Schema版本迁移
  if (!this._schemaVersion || this._schemaVersion < 3) {
    this._schemaVersion = 3;

    // BUG-2026-0720-V1-LEGACY-POLLUTION: V1 顶层字段（appearance/personality/background/goal/items/abilities/relationships）
    // 已从 Schema 移除，原 V1→core 自动迁移逻辑同步移除。
    // 回归监控：旧存档若仍依赖 V1→core 迁移，core 子对象将为默认空值；如需补救，前端需显式提交 core 字段。
    // 旧数据无需迁移（用户决策：旧存档后续删除，工程无数据包袱）。

    // V2 → V3: congenital 字段补齐（如果已有部分结构）
    if (this.congenital) {
      // 确保 hexagram 有上下卦字段
      if (this.congenital.hexagram) {
        if (!this.congenital.hexagram.upperTrigram) {
          this.congenital.hexagram.upperTrigram = '';
        }
        if (!this.congenital.hexagram.lowerTrigram) {
          this.congenital.hexagram.lowerTrigram = '';
        }
      }
      // 确保 hexagramText 有三锚字段
      if (this.congenital.hexagramText) {
        if (!this.congenital.hexagramText.qiAnchor) this.congenital.hexagramText.qiAnchor = '';
        if (!this.congenital.hexagramText.xinAnchor) this.congenital.hexagramText.xinAnchor = '';
        if (!this.congenital.hexagramText.xingAnchor) this.congenital.hexagramText.xingAnchor = '';
      }
      // celestial 从String迁移到对象（若旧值为String，保留到star.name中）
      // QMZ-20260731-002 F2-4：star 已复用 StarSchema——position/nature/brightness
      // 默认值由 StarSchema 在文档初始化/保存时自动补齐；D1-1 起七字段统一取 canonical 坎（北方/陷/隐现）
      if (this.congenital.objectAnchors && typeof this.congenital.objectAnchors.celestial === 'string') {
        const oldCelestial = this.congenital.objectAnchors.celestial;
        this.congenital.objectAnchors.celestial = {
          star: { name: oldCelestial, alias: '', hexagram: '', element: '' },
          bond: { acquiredAt: '出生时刻', manifestation: '', strength: 0.5 },
          resonance: {
            year: { boost: [], suppress: [], description: '' },
            month: { boost: [], suppress: [], description: '' },
            day: { boost: [], suppress: [], description: '' },
            hour: { boost: [], suppress: [], description: '' }
          },
          jupiter: { currentPosition: '', effect: '' }
        };
      }
    }

    // observationProtocol 补齐 authorOverrides
    if (this.observationProtocol && !this.observationProtocol.authorOverrides) {
      this.observationProtocol.authorOverrides = {};
    }

    // 【Phase EF 前置修复】acquiredObservation 默认值补全
    // 旧文档升级时，若缺少 acquiredObservation，填充默认值
    if (!this.acquiredObservation || typeof this.acquiredObservation !== 'object') {
      this.acquiredObservation = UserCharacter._defaultAcquired ? UserCharacter._defaultAcquired() : {
        dimensions: {
          interventionDepth: { value: 0.5, bias: '', swingCount: 0 },
          emotionalExpression: { value: 0.5, bias: '', swingCount: 0 },
          timeOrientation: { value: 0.5, bias: '', swingCount: 0 },
          spaceOrientation: { value: 0.5, bias: '', swingCount: 0 }
        },
        dominantHexagram: '',
        trajectory: []
      };
    } else {
      // 部分存在时，补齐缺失子字段
      const dims = this.acquiredObservation.dimensions || {};
      const defaults = { value: 0.5, bias: '', swingCount: 0 };
      ['interventionDepth', 'emotionalExpression', 'timeOrientation', 'spaceOrientation'].forEach(key => {
        if (!dims[key]) dims[key] = { ...defaults };
        else {
          if (dims[key].value === undefined) dims[key].value = defaults.value;
          if (dims[key].bias === undefined) dims[key].bias = defaults.bias;
          if (dims[key].swingCount === undefined) dims[key].swingCount = defaults.swingCount;
        }
      });
      if (!this.acquiredObservation.dominantHexagram) this.acquiredObservation.dominantHexagram = '';
      if (!this.acquiredObservation.trajectory) this.acquiredObservation.trajectory = [];
    }
  }
};

// ========== 预保存钩子 ==========

/**
 * ★TD-PLAYERGUARD P2-5（2026-09-11 小地道）：**本次存盘是否真的动过 `mingPan`**。
 *
 * ── 为什么必须判这一条（P0 未覆盖的新事实·不判即回归）────────────────────────────────
 *   `UserCharacter.mingPan` 是**带默认值的嵌套路径** ⇒ 实测 `new UserCharacter({})` 时它**已经是对象**：
 *   `{ birthTime: { …, year: 1 }, bazi: {…四个空柱}, daXian: [], daXianConfig: { stepYears: 100 }, … }`。
 *   ⇒ 「把门」若**无条件**跑：`birthTime.year = 1` 是**有限数** ⇒ 走 R3 ⇒ 给**每一个存档的角色凭空排一张盘**
 *     （连"生年留空 = 尚未排盘"这条 TD-BEADGUARD 定音也会被推翻：`birthTime` 默认值就是 1）。
 *   ⇒ 正确语义是：**把门 = 拦截客户端提交的命盘** ⇒ 只在 `mingPan`（或其受管子键）**本次被写过**时才把。
 *
 * ── 为什么用 `isModified` 族而不是"看值像不像默认值"──────────────────────────────────
 *   实测（`new UserCharacter({…})` 各形态）：纯新建 ⇒ `mingPan` 全部子路径**均未标记**；
 *   `mingPan: {…}` 整块传入 / `uc.mingPan.daXianConfig = {…}` / `uc.mingPan.daXian = […]` ⇒ **均标记**
 *   （而 `routes/characterCard.js` 两分支正是**按顶层子键**赋值 ⇒ 必被标记）。用值比对则必然误判
 *   （默认盘与"真排出来但生年=1 的盘"无法区分）。
 * @param {Object} doc - mongoose 文档
 * @returns {Boolean}
 */
const MINGPAN_TOUCH_PATHS = [
  'mingPan', 'mingPan.birthTime', 'mingPan.bazi', 'mingPan.mingGong',
  'mingPan.shenGong', 'mingPan.daXian', 'mingPan.qiYun', 'mingPan.daXianConfig'
];

function _mingPanTouched(doc) {
  if (!doc || typeof doc.isModified !== 'function') return true;   // 判不了 ⇒ 保守把门（把门幂等·不漏接）
  return MINGPAN_TOUCH_PATHS.some((p) => {
    try { return doc.isModified(p) === true; } catch (_) { return false; }
  });
}

userCharacterSchema.pre('save', function(next) {
  // _id 自动生成
  if (!this._id) {
    this._id = 'mem_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }

  // 自动迁移
  this._migrateToV3();

  // ── ★TD-PLAYERGUARD P2-5（2026-09-11 小地道）：玩家侧命盘把门（判例㉑「一处收口」）──────────
  //   实现**唯一一处** = `services/userMingPanGuard.js`（纯函数·零 IO）。
  //   本钩子覆盖写口 #1（`PUT /api/user/character-card` 全局模板 ⇒ `character.save()`）
  //   与写口 #3（`POST /api/user-characters` ⇒ `UserCharacter.create()`）；
  //   写口 #2/#5/#6（存档副本·Mixed 路径）模型钩子**摸不到** ⇒ 由路由层显式调同一函数。
  //   ★落法是"键级原地写 + `markModified('mingPan')`"（在把门模块内·红线 2）；
  //   ★`mingPan` 缺席 ⇒ 打针且**不新建**（本模型层因 schema 默认值实际恒不缺席——该"恒不缺席"的机制见
  //   `MINGPAN_TOUCH_PATHS` 上方注释；而"缺席"这条面**只存在于存档副本（Mixed）**（`routes/characterCard.js`
  //   的 `save.data.userCharacter` 路径）⇒ 由该路由显式调 `services/userMingPanGuard.js`，其
  //   `PROBE_POINT_PAN_ABSENT`（其 R1 分支）即该缺席面的显性化——本模型钩子摸不到那条路）。
  //   ★`try/catch` 只包把门自身：把门失败**不得**阻断存盘（与 `_migrateToV3` 的容错层级一致）。
  if (_mingPanTouched(this)) {
    try {
      // 函数内惰性 require（照 `models/character.js` 的 `sanitizeMingPanAuthority` 先例·避免模型↔服务循环依赖）
      require('../services/userMingPanGuard').applyUserMingPanAuthority(this, { where: '文档pre-save' });
    } catch (err) {
      console.warn('[userCharacter.pre-save] 命盘把门失败:', err.message);
    }
  }

  next();
});

// ========== V1兼容：generatePrompt ==========
// BUG-2026-0720-V1-LEGACY-POLLUTION: V1 顶层字段已移除，generatePrompt 改为只读 V3 core 子对象
// 回归监控：如旧调用方期望看到【外貌】【性格】【背景】等 V1 section，需迁移到 core.description/personality/scenario
userCharacterSchema.methods.generatePrompt = function() {
  const parts = [];

  parts.push(`【玩家角色设定】`);
  parts.push(`姓名：${this.name}`);

  if (this.title) parts.push(`称号：${this.title}`);
  // 2026-12-25 代词治理 P0：英文 male/female 转中文性别+代词锚（unknown 仍不输出）
  const _gs = require('../utils/genderPromptSupport').genderShort(this.gender);
  if (_gs) parts.push(`性别：${_gs}（用「${require('../utils/genderPromptSupport').pronounFor(this.gender)}」指代）`);
  if (this.age) parts.push(`年龄：${this.age}`);
  if (this.race) parts.push(`种族：${this.race}`);
  if (this.origin) parts.push(`出身：${this.origin}`);
  if (this.location) parts.push(`当前位置：${this.location}`);
  // M-1（TD-20260918-BATCHM）：`this.cultivation` 已是对象形 ⇒ 直接插值会输出 `[object Object]`；
  //   取归一后的 `realm`（唯一一处归一·判例㉑）。存量文档即使是字符串也走同一句。
  const _realm = normalizeCultivation(this.cultivation).realm;
  if (_realm) parts.push(`修为：${_realm}`);
  if (this.spiritRoot) parts.push(`灵根：${this.spiritRoot}`);
  if (this.cultivationMethod) parts.push(`功法：${this.cultivationMethod}`);

  // V3 core 字段（替代原 V1 顶层 appearance/personality/background/goal/items/abilities/relationships）
  if (this.core?.description) {
    parts.push(`\n形貌：${this.core.description}`);
  }
  if (this.core?.personality) {
    parts.push(`\n性格：${this.core.personality}`);
  }
  if (this.core?.scenario) {
    parts.push(`\n处境：${this.core.scenario}`);
  }
  if (this.core?.background) {
    parts.push(`\n背景：${this.core.background}`);
  }
  if (this.core?.goal) {
    parts.push(`\n目标：${this.core.goal}`);
  }
  if (this.core?.items) {
    parts.push(`\n随身物品：${this.core.items}`);
  }
  if (this.core?.abilities) {
    parts.push(`\n特殊能力：${this.core.abilities}`);
  }
  if (this.prompt) {
    parts.push(`\n补充设定：${this.prompt}`);
  }

  return parts.join('\n');
};

// ========== V3新增：generateV3Prompt ==========
userCharacterSchema.methods.generateV3Prompt = function() {
  const parts = [];
  parts.push(`【玩家角色】${this.name}`);

  if (this.core?.description) parts.push(`\n【形貌】${this.core.description}`);
  if (this.core?.personality) parts.push(`\n【性情】${this.core.personality}`);
  if (this.core?.scenario) parts.push(`\n【处境】${this.core.scenario}`);

  // 先天卦象
  if (this.congenital?.hexagram?.name) {
    const hg = this.congenital.hexagram;
    parts.push(`\n【本命卦】${hg.symbol || ''} ${hg.name}`);
    if (this.congenital.hexagramText?.translation) {
      parts.push(`卦辞：${this.congenital.hexagramText.translation}`);
    }
    if (this.congenital.hexagramText?.qiAnchor) {
      parts.push(`气锚：${this.congenital.hexagramText.qiAnchor}`);
    }
    if (this.congenital.hexagramText?.xinAnchor) {
      parts.push(`心锚：${this.congenital.hexagramText.xinAnchor}`);
    }
    if (this.congenital.hexagramText?.xingAnchor) {
      parts.push(`形锚：${this.congenital.hexagramText.xingAnchor}`);
    }
  }

  // 观法协议
  if (this.observationProtocol?.language?.sentencePattern) {
    parts.push(`\n【观法】${this.observationProtocol.language.sentencePattern}`);
  }

  // 八字命盘
  if (this.mingPan?.bazi?.year?.gan) {
    const { year, month, day, hour } = this.mingPan.bazi;
    parts.push(`\n【先天八字】${year.gan}${year.zhi} ${month.gan}${month.zhi} ${day.gan}${day.zhi} ${hour.gan}${hour.zhi}`);
  }

  return parts.join('\n');
};

// ========== V3新增：_defaultAcquired（后天观法默认值，供 Phase EF 调用）==========
userCharacterSchema.statics._defaultAcquired = function() {
  return {
    dimensions: {
      interventionDepth: { value: 0.5, bias: '', swingCount: 0 },
      emotionalExpression: { value: 0.5, bias: '', swingCount: 0 },
      timeOrientation: { value: 0.5, bias: '', swingCount: 0 },
      spaceOrientation: { value: 0.5, bias: '', swingCount: 0 }
    },
    dominantHexagram: '',
    trajectory: []
  };
};

// ========== V3新增：toCharacterCard ==========
userCharacterSchema.methods.toCharacterCard = function() {
  return {
    _schemaVersion: this._schemaVersion,
    name: this.name,
    title: this.title,
    gender: this.gender,
    age: this.age,
    race: this.race,
    origin: this.origin,
    cultivation: this.cultivation,
    avatar: this.avatar,
    color: this.color,
    // PC-1（判例③·序列化白名单逐处核）：三字段同 toV3Format——防"重建器是字段杀手"
    factionId: this.factionId,
    factionRole: this.factionRole,
    factionTitle: this.factionTitle,
    // PC-3（判例③·序列化白名单逐处核）：关系网同 toV3Format——防"重建器是字段杀手"
    relationshipTags: this.relationshipTags,
    core: this.core,
    congenital: this.congenital,
    observationProtocol: this.observationProtocol,
    mingPan: this.mingPan,
    acquiredObservation: this.acquiredObservation
  };
};

// ========== V3新增：toV3Format（旧格式→V3映射） ==========
userCharacterSchema.methods.toV3Format = function() {
  return {
    _schemaVersion: 3,
    // 2026-08-03 修复（QMZ-20260803-004）：补 characterId——存档内嵌副本此前不带此字段，
    // getUserCharacter 无法回查集合（Path A 不可达），只能用过期副本（Path B），
    // 集合里后续修改（换卦/改命星/改八字）永远不进该存档的 Prompt。
    // 同步补回 prompt/location/spiritRoot/cultivationMethod 四个被丢弃的身份字段。
    characterId: String(this._id),
    name: this.name,
    title: this.title,
    // PC-1（2026-09-10·TD-PLAYERCHAR-PC1）：势力身份三字段透传——存档内嵌副本须带此三字段，
    // 否则 factionPanelService._resolveMyFactionId 第一级（uc.factionId）恒空 → #3 乙层 self 分支生产不可达。
    factionId: this.factionId,
    factionRole: this.factionRole,
    factionTitle: this.factionTitle,
    // PC-3（TD-PLAYERCHAR-PC3）：关系网透传——存档内嵌副本须带此字段，
    // 否则 CharacterService.getUserCharacter 的存档副本回退路径（UserCharacter 集合回查不到时）
    // 玩家关系行恒空 → 【玩家关系】段结构性缺席（同 QMZ-20260803-004 Path A 不可达先例）。
    relationshipTags: this.relationshipTags,
    gender: this.gender,
    age: this.age,
    race: this.race,
    origin: this.origin,
    location: this.location,
    cultivation: this.cultivation,
    spiritRoot: this.spiritRoot,
    cultivationMethod: this.cultivationMethod,
    prompt: this.prompt,
    avatar: this.avatar,
    color: this.color,
    core: {
      description: this.core?.description || this.appearance || '',
      personality: this.core?.personality || this.personality || '',
      scenario: this.core?.scenario || this.background || '',
      firstMessage: this.core?.firstMessage || '',
      background: this.core?.background || this.background || '',
      goal: this.core?.goal || this.goal || '',
      abilities: this.core?.abilities || this.abilities || '',
      items: this.core?.items || this.items || ''
    },
    congenital: this.congenital,
    observationProtocol: this.observationProtocol,
    mingPan: this.mingPan,
    acquiredObservation: this.acquiredObservation
  };
};

/**
 * 获取简短描述
 */
userCharacterSchema.methods.getShortDescription = function() {
  const parts = [this.name];
  if (this.title) parts.push(`「${this.title}」`);
  // M-1（TD-20260918-BATCHM）：同 `generatePrompt` —— 对象形必须取 `.realm`（否则 `- [object Object]`）
  const _realm = normalizeCultivation(this.cultivation).realm;
  if (_realm) parts.push(`- ${_realm}`);
  return parts.join('');
};

module.exports = mongoose.model('UserCharacter', userCharacterSchema);
