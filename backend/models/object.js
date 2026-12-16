/**
 * @file backend/models/object.js
 * @description 应物（Object）数据模型 —— 应物是不会说话的角色，与角色共享象核语法，
 *              但只占 reflect() 接口，不占 dialogue() 接口。
 *
 * 设计哲学（三定三不定）：
 *   - 只定：先天炁、皇极锚、象位势
 *   - 不定：属性、规则、细节
 *
 * 六态由 reflection 珠子密度驱动，凝练时统一推进，
 * 禁止每次 reflection 写入时实时触发数据库更新。
 *
 * 应物六态滑至"归"不影响 isVisible，作者保留显象控制权。
 *
 * @module models/object
 * @author 大荒九丘
 * @version 1.0.0
 */

const mongoose = require('mongoose');
const { SpacetimeSchema, MingPanSchema, CelestialSchema } = require('./shared/xiang-core');
const Logger = require('../utils/logger');

// ============================================================================
// Schema 定义
// ============================================================================

/**
 * 应物六态历史记录子 Schema
 * 记录每次态变更的元数据，仅在凝练时统一写入。
 *
 * @typedef {Object} StateHistoryEntry
 * @property {number} state - 变更后的态值，范围 1-6
 * @property {string} reflectionId - 触发变更的 reflection 珠子 ID
 * @property {Date} timestamp - 变更时间
 * @property {string} reason - 变更原因枚举
 */
const stateHistoryEntrySchema = new mongoose.Schema({
  state: {
    type: Number,
    required: true,
    min: 1,
    max: 6
  },
  reflectionId: {
    type: String,
    required: true
  },
  timestamp: {
    type: Date,
    default: Date.now,
    required: true
  },
  reason: {
    type: String,
    // ★TD-20261108-YINGWU-Y5 件③（BUG-09）：补 'creation'——铸生首条历史由 routes/objects.js 的 create
    //   写 `creation`（此前三处口径互不相容：路由写 observerUsed / 前端文案表备 creation / 本 enum 无 creation）。
    enum: ['creation', 'observerUsed', 'worldCatastrophe', 'timeDecay'],
    required: true
  }
}, { _id: false });

/**
 * 应物（Object）主 Schema
 *
 * 应物是场域中可映照的实体，拥有六态生命周期（源→缘→用→转→名→归），
 * 但不会说话，不占用 dialogue() 接口。
 *
 * @typedef {Object} ObjectModel
 * @property {string} objectId - 应物唯一标识（如 "luoxing_jian"）
 * @property {string} name - 应物名（如 "落星剑"）
 * @property {Object} congenital - 三定：先天炁压缩包
 * @property {Object} birthTime - 皇极锚：铸成时的皇极坐标
 * @property {Object} sixStates - 六态：物命之流
 * @property {string} currentSceneId - 当前所在场景 ID
 * @property {string} currentLocation - 场景内坐标/描述
 * @property {boolean} isVisible - 是否在场域中显象（作者手动控制！）
 * @property {Object} mingPan - 器灵命盘（v2.0 预留）
 * @property {Object} celestial - 应物命星（v2.0 预留）
 */
const objectSchema = new mongoose.Schema({

  // ===== 基础标识 =====

  /**
   * 应物唯一标识
   * @example "luoxing_jian"
   */
  objectId: {
    type: String,
    required: true,
    // unique: true,  // 已迁移到联合索引 {gameId, objectId}
    index: true
  },

  /**
   * 所属游戏 ID
   * 每本书独立的应物命名空间。同一 objectId 在不同 gameId 下是不同应物。
   */
  gameId: {
    type: String,
    required: true,
    index: true
  },

  /**
   * 应物名称
   * @example "落星剑"
   */
  name: {
    type: String,
    required: true
  },

  // ===== 三定（作者压缩） =====
  // 只定先天炁、皇极锚、象位势；不定属性、不定规则、不定细节

  /**
   * 先天炁压缩包（V2.0）
   * 包含本铸卦、卦辞、六爻、先天五行、象位势——这是应物不可变的先天内核。
   *
   * 兼容旧数据：hexagram 字段在旧版中为字符串（如"乾"），
   * 新版升级为对象。读取旧数据时前端做兼容处理。
   */
  congenital: {
    /**
     * 本铸卦 —— V2.0 升级为对象，含完整卦名、符号、上下卦
     * @example { name: '乾为天', symbol: '☰☰', upperTrigram: '乾', lowerTrigram: '乾' }
     */
    hexagram: {
      name: { type: String, default: '' },
      symbol: { type: String, default: '' },
      upperTrigram: { type: String, default: '乾' },
      lowerTrigram: { type: String, default: '乾' }
    },

    /**
     * 卦辞 —— 原文与作者自定义意象
     * @example { original: '元亨利贞', translation: '应物刚健，无往不利' }
     */
    hexagramText: {
      original: { type: String, default: '' },
      translation: { type: String, default: '' }
    },

    /**
     * 六爻 —— 应物在各爻位的叙事描述（简化版，参照角色 sixYao）
     * @example [{ position: '初九', narrative: '沉于深渊，锋芒未露' }, ...]
     *
     * ★★TD-20261109-YINGWU-FLESH-B2（雷 2026-11-09 定音·A 案）：**六爻不进 prompt**。
     *   应物志段只读 `[象]`（卦/五行/六态/归属）、`[来历]`（L5+ 铸成层）与 `[之名]`；
     *   本字段落库只为**作者面/存档面**（编辑器六象 tab / 观测台 / 档案可读），
     *   对象侧**没有** prompt 消费点（`promptAssembler.assembleObjectPerspective` 不读它）。
     *   留痕与改判路径见该函数注释 + `docs/世录/施工令/TD-20261109-YINGWU-FLESH-B2…` §二。
     */
    sixYao: [{
      position: { type: String, default: '' },
      narrative: { type: String, default: '' }
    }],

    /**
     * 先天炁 —— 五行之一
     * @example "金"
     */
    element: {
      type: String,
      default: '金'
    },

    /**
     * 象位势 —— 应物所处爻位（初/二/三/四/五/上/自定义）
     * @example "初"
     */
    potential: {
      type: String,
      default: '初'
    },

    /**
     * 物态分类 —— 有形/无形
     * tangible: 灵剑、法器、丹药、天材地宝（可被物理交互、传递、毁灭）
     * intangible: 功法、称号、传承、体质（只可领悟、继承、传授）
     * @example "tangible"
     */
    formType: {
      type: String,
      enum: ['tangible', 'intangible'],
      default: 'tangible',
      description: '有形/无形分类。有形：灵剑、法器、丹药、天材地宝；无形：功法、称号、传承、体质'
    }
  },

  // ===== 皇极锚 =====

  /**
   * 铸成/成立时的皇极坐标
   * 应物的"出生时间"，用于场域重卦中的时位计算。
   */
  birthTime: { type: SpacetimeSchema, default: () => ({}) },

  // ===== 六态（物命之流） =====
  // ⚠️ DEPRECATED (2026-05-17): 后天六态已迁移到 UserSave.data.objectInstances[objectId].sixStates
  // 保留字段以确保向后兼容。API 层优先返回存档级 _instance.sixStates，此字段作为回退。
  // Phase 5 完成后将移除。

  /**
   * 六态生命周期管理
   * 当前态值 1-6，历史记录在凝练时统一写入。
   *
   * 六态释义：
   *   1 = 源 —— 初生之态，炁始凝聚
   *   2 = 缘 —— 与观测者结缘，开始互动
   *   3 = 用 —— 被使用、发挥功用
   *   4 = 转 —— 性质开始转化
   *   5 = 名 —— 因使用而声名远播
   *   6 = 归 —— 归于沉寂，但未必消失
   */
  sixStates: {
    /**
     * 当前态值
     * 1=源, 2=缘, 3=用, 4=转, 5=名, 6=归
     */
    current: {
      type: Number,
      default: 1,
      min: 1,
      max: 6
    },

    /**
     * 态变更历史记录
     * 仅在凝练（condensation）时统一写入，
     * 禁止每次 reflection 写入时实时触发数据库更新。
     */
    history: [stateHistoryEntrySchema]
  },

  // ===== 运行时位置 =====
  // ⚠️ DEPRECATED (2026-05-17): 后天位置已迁移到 UserSave.data.objectInstances[objectId].currentSceneId / currentLocation
  // 保留字段以确保向后兼容。API 层优先返回存档级 _instance，此字段作为回退。
  // Phase 5 完成后将移除。

  /**
   * 当前所在场景 ID
   * 空字符串表示未分配场景。
   */
  currentSceneId: {
    type: String,
    default: ''
  },

  /**
   * 场景内坐标或位置描述
   */
  currentLocation: {
    type: String,
    default: ''
  },

  // ===== 模板默认位置（先天） =====
  // 权威来源：data/world/objects.json 模板（66-03 号治理，TD-2026-0717-WDG-PHASE1 批次 D）
  // SaveStateService 初始化 objectInstances 时优先读取（`saveStateService.js` 的 `initializeForNewSave`）

  /**
   * 应物默认出生场景 ID（模板字段）
   */
  defaultSceneId: {
    type: String,
    default: ''
  },

  /**
   * 默认场景内位置（模板字段）
   */
  defaultLocation: {
    type: String,
    default: ''
  },

  /**
   * 初始归属角色 ID（作者设定，系统创建时初始化归属）
   */
  initialOwnerId: {
    type: String,
    default: ''
  },

  /**
   * 初始归属类型
   */
  // ★TD-20261113-YINGWU-KIND-CARRIER-A A1（雷 2026-11-13 定音「kind 用可选字符串·零迁移」）：
  //   kind = 「类」指针（极阴媚骨这类可多载体的应物共享一份 L5+ 框架/来历）；空 = 自身唯一件（寒雪剑）。
  //   甲案：载体档只写 L1–L4、不写 L5+；[来历]/链A/链B 读 kind 档。
  kind: { type: String, default: undefined },

  initialOwnerType: {
    type: String,
    enum: ['unowned', 'character', 'player', 'world'],
    default: 'unowned'
  },

  // ===== 模板级来历链（TD-20261108-YINGWU-Y1 件①·书的面） =====
  // bearerHistory = 物的「正史来历」（作者写·模板级）；与档内 ownershipHistory
  // （userSave.js ObjectInstanceSchema·事件流写·记"本档发生的易主"）**分层共存·不重复**。
  // ★bearerType 六值含 'object'——承载物可承载承载物（剑种 bearer=寒雪剑·设计稿 §3.2 判例）。
  // ★from/to 为 ageTag 式自由串（「第114会」「大荒历3220年」——物的年代跨度超 gameTime 精度，
  //   照 N-6 血肉先例不结构化）；to='' = 至今仍承载。
  bearerHistory: [{
    bearerType: { type: String, enum: ['character', 'playerCharacter', 'faction', 'world', 'scene', 'object'], required: true },
    bearerId: { type: String, required: true },
    from: { type: String, default: '' },
    to: { type: String, default: '' },
    // ★Y-5e（雷 2026-11-09 定音：要结构化坐标）：from/to 的**八层时间坐标**（可选·旧数据 undefined=未知，不挂空壳）
    //   语义：fromTime=承载起坐标；toTime=承载止坐标（缺省=至今）。范围校验：[应物 birthTime, 游戏开场]。
    fromTime: { type: SpacetimeSchema, default: undefined },
    toTime: { type: SpacetimeSchema, default: undefined },
    sceneId: { type: String, default: '' },   // 产地/封地锚（如剑种之源）
    note: { type: String, default: '' }       // 作者正史叙事（如「李长风为陆苍雪铸」）
  }],

  /**
   * 是否在场域中显象
   *
   * ⚠️ 重要：这是作者手动控制字段！
   * 系统任何逻辑不得自动修改此字段。
   * 即使六态滑至"归"，也不应影响 isVisible。
   * 作者保留显象的绝对控制权。
   */
  isVisible: {
    type: Boolean,
    default: true
  },

  /**
   * ★Y-4c（雷 2026-11-09 定音「对象形」。语义划界**必须**照抄进描述）：
   * 物之名的**起点**（作者声明的初始闻名域）——不是进程、不是旨意、不是显象：
   *   · fameScope = 起点（此生来就有人知道多少）；六态第 5 态「名」= 进程（被照见得多了才「名」）；
   *     **六态不得反推 fameScope**；
   *   · ≠ isVisible（显象：不分人、作者绝对控制）：**不见其物而闻其名**正是“闻名”，两者可同时成立；
   *   · ≠ 珠 renown（旨意：作者钦定“此事必传”）：必传 ≠ 已经人人知道。
   * 值：kind ∈ private（仅持主知）/ faction（某势力门中知·需 factionId=势力 _id）/ world（天下闻名·免传播闸）。
   * ★region 今日无权威概念 ⇒ 本批**刻意不设**（侦察 §七 B-4）。
   * ★旧数据无键 = undefined（未知），**不挂空壳**；缺省不落【之名】行（不臆造）。
   */
  fameScope: {
    kind: { type: String, enum: ['private', 'faction', 'world'], default: undefined },
    factionId: { type: String, default: undefined }
  },

  // ===== 预留（v2.0） =====

  /**
   * 器灵命盘 —— 高阶应物可开启
   * v2.0 预留字段，当前默认为 null。
   */
  mingPan: {
    type: MingPanSchema,
    default: null
  },

  /**
   * 应物命星 —— 国器/天材地宝可开启
   * v2.0 预留字段，当前默认为 null。
   */
  celestial: {
    type: CelestialSchema,
    default: null
  },

  // ===== 治理层元字段 =====
  // 由 worldDataManager.stampVersion() 写入（66 号世界数据治理层 Phase 2）
  _schemaVersion: { type: Number, default: null }

}, {
  // 自动维护 createdAt 和 updatedAt
  timestamps: true,

  // 集合名称
  collection: 'objects'
});

// ============================================================================
// 索引
// ============================================================================

// 0. 游戏级唯一：同一游戏内 objectId 不可重复
objectSchema.index({ gameId: 1, objectId: 1 }, { unique: true });

// 1. 按游戏 + 场景查询应物（最常用的查询）
objectSchema.index({ gameId: 1, currentSceneId: 1, isVisible: 1 });

// 旧索引保留（向后兼容，新代码优先用带 gameId 的索引）
objectSchema.index({ currentSceneId: 1, isVisible: 1 });

// ============================================================================
// 实例方法
// ============================================================================

/**
 * ⚠️ DEPRECATED (Phase 3, TD-2026-0717-WDG-PHASE3):
 * 应物 prompt 统一由 PromptAssembler.assembleObjectPerspective() 生成，
 * 本方法保留空壳仅作兼容性标记，返回空字符串。
 *
 * 旧逻辑已迁移至 PromptAssembler.assembleObjectPerspective。
 */
objectSchema.methods.buildFieldPrompt = function () {
  Logger.warn(`[ObjectModel.buildFieldPrompt] deprecated | objectId=${this.objectId} | use PromptAssembler.assembleObjectPerspective instead`);
  return '';
};

/**
 * 记录六态变更
 *
 * 仅将变更记录写入 sixStates.history 数组，
 * 不触发任何自动逻辑（如自动修改 isVisible、不发送事件、不调用外部服务）。
 *
 * 六态的推进由 reflection 珠子密度在凝练阶段统一驱动，
 * 本方法只负责记录，不负责决策何时变更。
 *
 * @param {number} newState - 变更后的态值，范围 1-6
 * @param {string} reflectionId - 触发变更的 reflection 珠子 ID
 * @param {string} reason - 变更原因，枚举值：'observerUsed' | 'worldCatastrophe' | 'timeDecay'
 * @returns {boolean} 是否成功记录
 *
 * @example
 *   const obj = await ObjectModel.findOne({ objectId: 'luoxing_jian' });
 *   obj.recordStateTransition(3, 'ref_abc123', 'observerUsed');
 *   await obj.save();
 */
objectSchema.methods.recordStateTransition = function (newState, reflectionId, reason) {
  try {
    // 参数校验
    if (!Number.isInteger(newState) || newState < 1 || newState > 6) {
      Logger.warn(`[ObjectModel.recordStateTransition] 态值非法 | objectId=${this.objectId} | newState=${newState}`);
      return false;
    }

    if (!reflectionId || typeof reflectionId !== 'string') {
      Logger.warn(`[ObjectModel.recordStateTransition] reflectionId 非法 | objectId=${this.objectId}`);
      return false;
    }

    const validReasons = ['observerUsed', 'worldCatastrophe', 'timeDecay'];
    if (!validReasons.includes(reason)) {
      Logger.warn(`[ObjectModel.recordStateTransition] reason 非法 | objectId=${this.objectId} | reason=${reason}`);
      return false;
    }

    // 构建历史记录条目
    const entry = {
      state: newState,
      reflectionId: reflectionId,
      timestamp: new Date(),
      reason: reason
    };

    // 确保 history 数组存在
    if (!this.sixStates) {
      this.sixStates = { current: 1, history: [] };
    }
    if (!Array.isArray(this.sixStates.history)) {
      this.sixStates.history = [];
    }

    // 写入历史记录
    this.sixStates.history.push(entry);

    // 更新当前态
    this.sixStates.current = newState;

    Logger.debug(`[ObjectModel.recordStateTransition] 六态变更已记录 | objectId=${this.objectId} | ${this.sixStates.current}→${newState} | reason=${reason}`);

    return true;

  } catch (err) {
    Logger.warn(`[ObjectModel.recordStateTransition] 记录态变更失败 | objectId=${this.objectId} | error=${err.message}`);
    // 非阻塞：返回失败，不阻断主流程
    return false;
  }
};

// ============================================================================
// 静态方法
// ============================================================================

/**
 * 根据游戏 + 场景查询可见应物列表
 *
 * @param {string} gameId - 游戏 ID
 * @param {string} sceneId - 场景 ID
 * @returns {Promise<Array<ObjectModel>>} 应物列表
 */
objectSchema.statics.findVisibleByScene = async function (gameId, sceneId) {
  try {
    if (!gameId) {
      Logger.warn(`[ObjectModel.findVisibleByScene] gameId 为空 | sceneId=${sceneId}`);
      return [];
    }
    return await this.find({
      gameId,
      currentSceneId: sceneId,
      isVisible: true
    }).sort({ objectId: 1 });
  } catch (err) {
    Logger.warn(`[ObjectModel.findVisibleByScene] 查询失败 | gameId=${gameId} sceneId=${sceneId} | error=${err.message}`);
    return [];
  }
};

/**
 * 根据 gameId + objectId 查找应物（游戏级命名空间）
 *
 * @param {string} gameId - 游戏 ID
 * @param {string} objectId - 应物唯一标识
 * @returns {Promise<ObjectModel|null>} 应物实例或 null
 */
objectSchema.statics.findByObjectId = async function (gameId, objectId) {
  try {
    if (!gameId) {
      Logger.warn(`[ObjectModel.findByObjectId] gameId 为空 | objectId=${objectId}`);
      return null;
    }
    return await this.findOne({ gameId, objectId });
  } catch (err) {
    Logger.warn(`[ObjectModel.findByObjectId] 查询失败 | gameId=${gameId} objectId=${objectId} | error=${err.message}`);
    return null;
  }
};

// ============================================================================
// 模型导出
// ============================================================================

/**
 * 应物模型
 * @type {mongoose.Model}
 */
const ObjectModel = mongoose.model('Object', objectSchema);

module.exports = ObjectModel;
