const mongoose = require('mongoose');

// ═══════════════════════════════════════════════════════════
//  Phase 4 新增：后天容器结构化子 Schema
//  依据：TD-2026-0717-WDG-PHASE4 / 66-05 UserSave 后天数据治理 §3.1
// ═══════════════════════════════════════════════════════════

const CharacterStateSchema = new mongoose.Schema({
  acquiredHexagram: {
    name: { type: String, default: '' },
    symbol: { type: String, default: '' },
    changedAt: { type: Date, default: null },
    triggerBeadId: { type: String, default: '' }
  },
  currentLocation: { type: String, default: '' },
  // ★M18（2026-11-02 人锚·③c）：独立两键，**不碰 currentLocation**（M9 :175 把它当计划值读）
  //   presenceScene = 此刻物理位置（sceneId）；presenceAt = 写入时间（Date，与 E 内 changedAt/timestamp 同风格；A 同名不同型=辰对象）
  presenceScene: { type: String, default: '' },
  presenceAt: { type: Date, default: null },
  // ★★★违宪遗产·只许保留、不许消费（2026-09-21 甲案·雷定音）─────────────────────
  //   `元册 16-去数值化宪章`：**§3.1 禁止#1**「AI 直接读取 `favor`/`trust` 数值做对话决策」
  //   · **§3.1 禁止#2**「用数值阈值触发剧情」· **§保留表 1**「Schema **保留** `favor`/`trust`
  //   字段 —— **仅用于向下兼容/旧数据迁移/外部系统集成**」· **Phase 5**「彻底移除（⏳长期）」。
  //   ⇒ ★**字段可留，但不得作为 AI 决策依据、不得作为剧情/在场触发条件。**
  //   ★实况（2026-09-21 生产库只读实测）：**37/37 条全是 50**（唯一写点 = 开档初始化 + 迁移脚本
  //     ⇒ 无任何运行时写者）⇒ 它今天**只是一个常数**。
  //   ★来路 = AI 控制命令 `[FAVOR:+5]`/`[TRUST:+3]`（`docs/归藏/离昭/VRC层设计输出/
  //     02-legacy_consumer_map.md:392-429`）；该机制 prompt 侧已禁、解析侧已硬归零，**唯尸体未清**。
  //   ★注意**名字**：本容器用 `favorability`，而旧 `Character.relationship` 用 `favor`
  //     ⇒ 曾致 `scheduleService.buildPlayerContext` 读 `state.favor` **恒 undefined**（`会典 85` §9.3 K1）。
  favorability: { type: Number, default: 50, min: 0, max: 100 },
  trust: { type: Number, default: 50, min: 0, max: 100 },
  mood: { type: String, default: '平静' },
  // TD-YAOCHAIN-P0（2026-08-20 雷定音）：补全变爻历史条目字段——旧 schema 只声明
  // beadId/yaoPosition/timestamp/summary，strict 剥皮致 fromHexagram/toHexagram/changedYao/trigger
  // 全丢（生产 yaoHistory 空壳的剥皮凶手，契约岗「白名单四处」第一处实证）
  yaoHistory: [{
    fromHexagram: String,
    toHexagram: String,
    toSymbol: String,
    changedYao: [Number],
    trigger: String,
    beadId: String,
    yaoPosition: Number,
    timestamp: Date,
    summary: String,
    // TD-YAOENGINE-E2（2026-08-21 雷定音）：AI 裁定漂移量随事件存档——★8 对账必需
    // （E2 漂移 Δ=AI 全权裁定，重放若无此值会回退默认 0.1 → rebuild≠累积写裂缝）。
    // ★★2026-09-22 D 闸改形 + 反核修正（**原写"重放与实际恒同向 ⇒ 无需记 direction"是假不变量·已撤**）：
    //   方向必须**显式存档**，原因是重放**不是**等价重建：
    //   ①`yaoHistory` **只收跨临界（crossed）事件**（`dialogueBeadService` 仅 `applied && crossed` 追加），
    //     而**未跨的漂移照样改值** ⇒ 重放从**先天锚点**起、跳过那些 Δ ⇒ **值与基线本身就会偏**（既有面·非本批引入）；
    //   ②改形后主链放行任意方向 ⇒ 重放若靠"默认方向"推断，**方向也会跟着偏**（本批新增的可错面）。
    //   ⇒ 故本字段 = **实际生效方向**（`applyDrift.resolvedDirection`：AI 判优先·未给则由引擎按**当前基线**兜底），
    //     `eventsFromYaoHistory` 原样透传 ⇒ 方向不再依赖重放推断。
    //   ⇒ ★**残余偏差（已登记 `会典 85`）**：重放仍是"**近似重建**"（起点=先天锚点 + 只重放 crossed 事件）。
    direction: String,
    driftAmount: Number,
    // TD-YAOENGINE-E3-PROMPT（2026-08-25 雷定音）：变卦级别标注——chen/day/month/unknown
    // （月=核算场稳固态，辰/日=临时态势累积；存量缺省=unknown 单独计数防污染月对账；
    // strict 剥皮防护——TD-YAOCHAIN-P0 同族，须 schema 声明）。
    level: String
  }],
  // TD-YAOCHAIN-P2（2026-08-20 雷定音 ★3/★4/★8）：后天形相层容器——存档级，
  // 经历珠=唯一权威，本容器=可重建派生态（houtianStateEngine.rebuild 重放）。
  // default undefined：旧档不自动挂空壳（消费侧「无 houtian→段省略」依赖缺失语义）
  houtian: {
    type: {
      yaoDrift: { type: Map, of: Number },                    // { '0'..'5': 0~1 } 阴/阳比例漂移
      driftHistory: [{                                        // append-only 漂移日志
        yao: Number,
        from: Number,
        to: Number,
        beadId: String,
        at: Date,
        // ★★MAINLINE-A 第1步（T9 契约先行 · P1 锁位 §C/A4）：该条漂移的**游戏内日序号**。
        //   权威轴 = `toGameDayAxis(gameTime)`（`config/time-hierarchy.js`·雷 2026-09-17 定音
        //   「一切'距今多久'的衰减/距离计算，其轴必须是**游戏内天数**」）；`at` 是**现实时间**，
        //   推不出游戏日 ⇒ 势的「按日衰减」只能靠本字段（不许拿 `chenIndex` 辰级凑日）。
        //   ★★**故意不给 default**（锁位 F7「旧账缺格」）：旧条目没有这一格 ⇒ 读侧
        //   （`_accumulatedForce`）须计入 `undated` 且**不衰减**，**不许静默当 0**（那等于把旧账算成"今天"）。
        //   ★strict 剥皮防护（TD-YAOCHAIN-P0 同族）：不在此声明 ⇒ 写→读回被静默剥掉。
        //   ★本批（第1–3步）**只声明不写值**——写入点在施工顺序第5步（`recordHoutianDrift` 增
        //     `event.atDay` + 三处调用补参）。
        atDay: Number,
        // ★D 闸改形（2026-09-22 雷定音「先按你的推荐来做」·TD-20260922-DGATE 甲案）：方向**不再被否决**，
        // 结构语义改由**账**承载（放行 ≠ 不记）。仅在"两参照分歧"时入账：
        //   cls = `合法回归`（朝当前本卦临界线·会典28 §6「可逆性：是」）| `真悖离`（顺当前爻性更甚）
        //   ai = AI 判的方向；expectedNow = 当前基线反极；expectedCongenital = 先天反极。
        // ★strict 剥皮防护（TD-YAOCHAIN-P0 同族）：不在此声明 ⇒ 写→读回被静默剥掉（本批实测踩中过）。
        directionDeviation: {
          _id: false,   // 单嵌套子档默认会挂 _id ⇒ 这是"账里的一格"，不是实体（避免污染账形状）
          type: {
            cls: String,
            ai: String,
            expectedNow: String,
            expectedCongenital: String
          },
          default: undefined
        },
        // AI 的 rationale 随条目留痕（截断 RATIONALE_MAX=240·houtianStateEngine）：
        // 让「她为什么这样动」可事后读出（08-22 那个"rationale 与 direction 自相矛盾"的病灶即由此可查）
        rationale: String
      }],
      manifestationBaseline: {                                // 形相基线（跨临界改写后的当前形相）
        version: { type: Number, default: 1 },
        lines: [{ type: String, enum: ['阴', '阳'] }],
        rewrittenAt: { type: Date, default: null },
        sourceBeadId: { type: String, default: '' }
      },
      snapshots: [{ version: Number, lines: [String], at: Date }],  // 后天快照 append-only
      // ★★MAINLINE-A P0-1 修（2026-09-23 · P3 反核 P0-1）：**按爻结清游标** ——
      //   `{ '<yao>'(0-5): <driftHistory 条序号> }` = 该爻最近一次**覆盖**所用条目的下标。
      //   ★为什么必须有它（旧状用 `manifestationBaseline.rewrittenAt` 当起算点，两处都错）：
      //     ① `rewrittenAt` 是**全局单字段**（任一爻覆盖即写）⇒ 爻0 覆盖会**截断爻1 的势**
      //        （爻1 日1–5 累 0.45 → 日6 爻0 覆盖 → 日7 爻1 Δ0.2 跨线只算 0.2 < θ ⇒ 不覆盖）；
      //     ② 结清判据若用时间严格 `<`，而 `entry.at` 与 `rewrittenAt` **同源**
      //        （同一次 `new Date()`）⇒ 制造覆盖的那一条下一轮**仍被计入** ⇒ 残留 ≈ |Δ_cover|
      //        ⇒ ★单次大 Δ 覆盖后，对侧任一跨线漂移"**零新势即覆盖**"（铁律②失效）。
      //   ★为什么游标用**序号**而不是 beadId：`driftHistory` 是 **append-only**（本仓契约）⇒ 下标稳定；
      //     而 `beadId` 在**日/月复核路径恒为空串**（`yaoReviewChain` 不传 beadId）⇒ 无法唯一定位边界。
      //   ★这样**毫秒竞态彻底消失**（不再依赖任何时间比较）。
      //   ★strict 剥皮防护（TD-YAOCHAIN-P0 同族）：不在此声明 ⇒ 写→读回被静默剥掉。
      forceCursor: { type: Map, of: Number },
      // Y-E3（2026-08-25 雷定音）：爻辞显影层（元册02「九」=后天显影覆盖，八为底九为色）——
      // { yaoIndex: manifestationText }——日/月复核覆盖写入；与 yaoHistory（历史链）双轨并存
      manifestations: { type: Map, of: String },
      // TD-YAOENGINE-E3-PROMPT（2026-08-25 雷定音 A 方案）：月锁定标记——月=核算场（稳固态），
      // 月复核写 { at, monthKey }；月内日复核检查（同月只 drift 不覆盖显影——R5 月锁定完整语义）。
      // 不靠 yaoHistory（非跨临界月复核不产条目）；strict 剥皮防护（须 schema 声明）。
      monthLock: { type: { at: Date, monthKey: String }, default: undefined }
    },
    default: undefined
  },
  // GW-20260817-014 方案 D（2026-08-18 雷定音）：统一为开放词表对象形态
  // { flagName: count }——恢复 ACT-D/会典05§6.6 de-facto 契约。
  // 原布尔三键（isRival/isLover/isFamily，Phase 4 零生产写者的虚构形态）废弃，
  // 由 saveStateService 读取时映射并入开放键（isRival→宿敌/isLover→恋人/isFamily→亲人）。
  relationshipFlags: {
    type: Map,
    of: Number,
    default: {}
  },
  // ★TD-20261111-CHARACTERCARD-D7a（Y-6 体质格 · S-3）：角色 ↔ 先天体质应物的**档级引用键**。
  //   · 值 = `objects.objectId` 字符串数组（如 obj_huanggu_shengti），非 Object._id；
  //   · 归属权威仍在 `objectInstances[objectId].ownership`（本键是"该角色有哪些先天体质"的清单）；
  //   · `default: undefined` —— 不挂空壳；未绑定 = 无键（与 houtian 同纪律）；
  //   · 写口唯一 = `saveStateService.setInnateObjectIds`（幂等；空数组=解绑删键）。
  innateObjectIds: { type: [String], default: undefined },
  // ⚠️ 死字段（GW-014 深查 #25：无生产写者/读者，2026-08-18 标注）——
  // 真正的载体是 CharacterSchedule.relationshipModifiers（Map）。保留占位待后续清理。
  relationshipModifiers: [{
    source: String,
    type: String,
    value: Number,
    expiresAt: Date
  }]
}, { _id: false });

const ObjectInstanceSchema = new mongoose.Schema({
  sixStates: {
    current: { type: Number, default: 1, min: 1, max: 6 },
    history: [{
      state: Number,
      reflectionId: String,
      timestamp: Date,
      reason: { type: String, enum: ['observerUsed', 'worldCatastrophe', 'timeDecay'] }
    }]
  },
  currentSceneId: { type: String, default: '' },
  currentLocation: { type: String, default: '' },
  ownership: {
    ownerType: { type: String, enum: ['unowned', 'character', 'player', 'world'], default: 'unowned' },
    ownerId: { type: String, default: '' },
    acquiredAt: { type: Date, default: Date.now }
  },
  ownershipHistory: [{
    ownerType: String,
    ownerId: String,
    acquiredAt: Date,
    releasedAt: Date,
    // ★TD-20261108-YINGWU-Y1 件②（P0 复原·P3 反事实②中断遗留）：对齐 saveStateService.transferOwnership
    //   的写入形状（:792-799 push {timestamp, reason, reflectionId, previousOwner}）——
    //   不声明则 strict 静默剥四键（会典 80 §八.8 族 · Y-0 坑③）
    timestamp: Date,
    reason: String,
    reflectionId: String,
    previousOwner: mongoose.Schema.Types.Mixed
  }],
  reflectionHistory: [{
    reflectionId: String,
    timestamp: Date,
    narrative: String
  }],
  reflectionCount: { type: Number, default: 0 },
  lastReflectedAt: { type: Date, default: null },
  condensationInterval: {
    startYear: Number, startMonth: Number, startDay: Number,
    days: Number, lastState: Number, lastOwnerId: String,
    lastSceneId: String, isOpen: { type: Boolean, default: false }
  }
}, { _id: false });

const AcquiredObservationSchema = new mongoose.Schema({
  dimensions: {
    interventionDepth:    { value: { type: Number, default: 0.5, min: 0, max: 1 }, bias: { type: String, default: '' }, swingCount: { type: Number, default: 0 } },
    emotionalExpression:  { value: { type: Number, default: 0.5, min: 0, max: 1 }, bias: { type: String, default: '' }, swingCount: { type: Number, default: 0 } },
    timeOrientation:      { value: { type: Number, default: 0.5, min: 0, max: 1 }, bias: { type: String, default: '' }, swingCount: { type: Number, default: 0 } },
    spaceOrientation:     { value: { type: Number, default: 0.5, min: 0, max: 1 }, bias: { type: String, default: '' }, swingCount: { type: Number, default: 0 } }
  },
  dominantHexagram: { type: String, default: '' },
  trajectory: [{
    timestamp: Date,
    fromHexagram: String,
    toHexagram: String,
    triggerDimension: String,
    triggerBeadId: String,
    triggerChoice: String,
    context: String
  }]
}, { _id: false });

// PC-3（TD-PLAYERCHAR-PC3·2026-09-10·判例③）：玩家角色关系网子 Schema——single-nested 子文档
// 对"未声明路径"静默丢弃（同 PC-1 factionId 血证），故须**显式声明**；
// 形状**逐字照搬** `Character.relationshipTags`（同构·勿自造）：
//   tag/targetCharId/detail(=必填语义·权威校验在 UserCharacter 模型) + yaobianBeadId。
// 承载宽容（不设 required）照本文件既有数组子文档体例（`yaoHistory` 子文档）——容器=承载，校验权威在模型。
const UserCharacterRelationshipTagSchema = new mongoose.Schema({
  tag: String,
  targetCharId: String,
  detail: String,
  yaobianBeadId: { type: String, default: '' }
}, { _id: false });

// 用户存档角色卡数据 Schema：保留 acquiredObservation 结构化，其余字段兼容（strict: false）
// PC-1（TD-PLAYERCHAR-PC1·2026-09-10·判例③）：势力身份三字段**显式声明**——single-nested 子文档
// 对"未声明路径的运行时赋值"会静默丢弃（实测：uc.factionId=v + markModified 落库后字段不见；
// strict:false 只保住建档时随 plain object 一次写入的键），故编辑写口（characterCard.js save 级分支）
// 必须靠此处声明才落库——同本文件 `OrchestrationSchema` 同族（该处血证 = 未声明路径被 Mongoose 8 strict
// 默认剥离 ⇒ 账本从未落库·见该 Schema 声明上方注释）。
const UserCharacterDataSchema = new mongoose.Schema({
  name: { type: String, default: '' },
  characterId: { type: String, default: '' },
  factionId: { type: String, default: null },     // PC-1：Faction 实体 _id（散修=null 显式合法态）
  factionRole: {                                  // PC-1：势力身份三态（同 Character/UserCharacter enum·无 default）
    type: String,
    enum: ['rogue', 'member', 'leader']
  },
  factionTitle: { type: String, default: '' },    // PC-1：谱系称号名（用名非ID·身份层组织坐标）
  // ★TD-20261111-CHARACTERCARD-D4a（雷 2026-11-11「继续」·副本契约显式化）：
  //   存档内嵌副本（data.userCharacter）真库实带 20 键，此前只声明 7 键；strict:false 虽保住了
  //   未声明键不丢，但「已声明/未声明」口径不闭合（D2 写口台账 G3 / ARCH D4）。
  //   本批**只补声明与登记，不改 strict、不改读写语义**；13 个新声明键的取值类型按真库 25 档实测：
  //   · 标量 = string；· congenital/core/mingPan/observationProtocol = Mixed（形状随 UC 壳，不在副本侧收紧）；
  //   · cultivation = Mixed（**两形态合法**：存量为 string，UC 壳新写为 object —— 见 M-1/normalizeCultivation）；
  //   · _schemaVersion = number。default 一律不挂（缺键=未设，不造空壳）。
  title: { type: String, default: undefined },
  age: { type: String, default: undefined },
  race: { type: String, default: undefined },
  origin: { type: String, default: undefined },
  gender: { type: String, default: undefined },
  avatar: { type: String, default: undefined },
  color: { type: String, default: undefined },
  congenital: { type: mongoose.Schema.Types.Mixed, default: undefined },
  core: { type: mongoose.Schema.Types.Mixed, default: undefined },
  cultivation: { type: mongoose.Schema.Types.Mixed, default: undefined },
  mingPan: { type: mongoose.Schema.Types.Mixed, default: undefined },
  observationProtocol: { type: mongoose.Schema.Types.Mixed, default: undefined },
  _schemaVersion: { type: Number, default: undefined },
  // PC-3：关系网（存档内嵌副本·消费端 CharacterService.getUserCharacter 存档回退路径读它）
  relationshipTags: { type: [UserCharacterRelationshipTagSchema], default: undefined },
  acquiredObservation: AcquiredObservationSchema
}, { _id: false, strict: false });

// 导演编排账本 Schema（千目凝珠 Phase 2 · SPRINT-33-P0）— 2026-08-09 契约暗卫修复
// 此前 data 子 schema 未声明本字段，Mongoose 8 strict 默认剥离该路径 → 账本从未落库
// （暗卫 WATCH-ORCH-01：模板/施工令有字段而模型没有 = ARCHITECTURE_GAP）
// 载体契约：TD-P0-20260806 + docs/会典/导演架构_编排账本_锣鼓经.md
// 子 schema 局部 strict:false——scenes/continuity 内部结构随编排演进，先宽松承载
const OrchestrationSchema = new mongoose.Schema({
  scenes: { type: mongoose.Schema.Types.Mixed, default: [] },
  continuity: { type: mongoose.Schema.Types.Mixed, default: {} },
  draftChoices: { type: mongoose.Schema.Types.Mixed, default: [] },  // 预留：编排决策提取
  vrcHooks: { type: mongoose.Schema.Types.Mixed, default: [] },      // 预留：Phase 5
  // ★D 批 B-1（⑤叙事账本 · E-H1/E-H2）：**一程一条**（内含 beats[]）。
  //   ★R-3：先用 `Mixed`（与上面四格同族）。若用 `[JourneySchema]`，元素级 strict 默认 true
  //   且外层 `strict:false` **不传递** ⇒ 12 字段必须一次声明齐，否则新字段被静默剥（③血案同族）。
  //   ★旧档缺该键 ⇒ 读侧当空数组（E6：不回填、不报错）。
  journeys: { type: mongoose.Schema.Types.Mixed, default: [] }
}, { _id: false, strict: false, minimize: false });  // minimize:false——保留空对象（空账本 continuity={} 不被剥离）

// 用户存档 Schema 定义
const userSaveSchema = new mongoose.Schema({
  _id: { type: String },
  userId: {
    type: String,
    ref: 'User',
    required: true
  },
  
  // 存档标识
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 100
  },
  description: {
    type: String,
    trim: true,
    maxlength: 500
  },
  
  // 关联游戏（可选，跨书存档可为null）
  gameId: {
    type: String,
    ref: 'Game',
    default: null
  },
  
  // 存档数据
  data: {
    // 当前场景
    currentScene: String,
    
    // 对话历史
    dialogueHistory: [{
      role: String,
      content: String,
      timestamp: Date,
      characterId: String
    }],
    
    // 变量状态
    variables: mongoose.Schema.Types.Mixed,
    
    // 用户角色状态：仅结构化 acquiredObservation，其余字段保持兼容
    userCharacter: {
      type: UserCharacterDataSchema,
      default: {},
      _id: false
    },
    
    // 好感度数据
    favorability: mongoose.Schema.Types.Mixed,
    
    // 世界状态（时间/地点/氛围等）
    worldState: mongoose.Schema.Types.Mixed,
    
    // 自定义数据
    customData: mongoose.Schema.Types.Mixed,

    // 皇极 V2 存档划分（DESIGN-20260828-HUANGJI-V2 决策点②③·TD-HUANGJI-V2-P1 R2）——P1 骨架只立字段不写
    // （R2-2·M5 离昭修正：default 照 houtian 先例 default: undefined——旧档不自动挂空壳；
    //   worldSnapshot P1 恒空=读侧走 saveReadResolver fallback，strict 剥皮防护须显式声明见 R2-3）
    worldSnapshot: { type: mongoose.Schema.Types.Mixed, default: undefined }, // P1 恒空（无快照=走 resolver fallback·houtian 同款不挂空壳）
    worldVersion: { type: Number, default: 0 },  // 0=未快照；自增整数制（DLC 版本号语义·P2 开档快照时 bump）
    
    // 角色后天状态（存档级）— 2026-05-17 新增 / Phase 4 结构化为 Map + 子 Schema
    characterStates: {
      type: Map,
      of: CharacterStateSchema,
      default: {}
    },
    
    // 应物后天状态（存档级）— 2026-05-17 新增 / Phase 4 结构化为 Map + 子 Schema
    objectInstances: {
      type: Map,
      of: ObjectInstanceSchema,
      default: {}
    },

    // 容器版本号（预留，用于未来 Schema 升级判断）
    _containerVersion: {
      characterStates: { type: Number, default: 1 },
      objectInstances: { type: Number, default: 1 },
      acquiredObservation: { type: Number, default: 1 }
    },

    // 导演编排账本（千目凝珠 Phase 2）— 2026-08-09 契约暗卫修复
    // 默认空账本：存量档读侧容忍 undefined（TD-P0 存量兼容），closeDialogue 懒初始化后落库
    orchestration: {
      type: OrchestrationSchema,
      default: () => ({ scenes: [], continuity: {}, draftChoices: [], vrcHooks: [], journeys: [] })
    },

    // 序章首次判定（TD-20260914-PROLOGUE-P0 S2 / TD-20260914-OPENING-BLOCKER §一·B）
    // strict 剥皮防护须显式声明（同 orchestration 判例：未声明路径 POST/PUT 两路均被静默剥掉）
    // 判例㉓「默认值就是契约」：老档无 intro 字段 = 按已看过处理（判定须显式写成 intro && intro.seen === false）
    intro: {
      seen: { type: Boolean, default: false },
      seenAt: { type: Date, default: null },
      version: { type: Number, default: 1 }
    },

    // ★签名缓存（BUG-20261108-SIGCACHE·Y-4 前置一行修·2026-11-08）
    //   saveStateService.setSignatureCache 写 `save.data.signatureCache`，但本子档此前**未声明** ⇒
    //   mongoose strict 静默剥掉（写入不抛·RAW 读回无键·getSignatureCache 恒 {}）⇒ SignatureGuard 恒走
    //   "首次签名"、SKIP 分支对所有 ownerType 不可达。判例同 orchestration/intro（未声明路径被 strict 剥）。
    //   A 案：`Mixed + default {}`（0 存量回填成本）；读侧 `getSignatureCache` 已容忍 undefined。
    signatureCache: { type: mongoose.Schema.Types.Mixed, default: {} },

    // ★开场引导架构·存档账本（DESIGN-20261112-OPENING-ARCH §七 · TD-20261112-OPENING-ARCH P3a）
    //   `{version, instanceId, startSceneId, playedAt, factsInjectedAt, beads}` —— P3b 开档物化写；
    //   ★必须显式声明：判例同 data.intro / data.signatureCache（未声明路径被 mongoose strict 静默剥掉）。
    //   照 signatureCache 体例：`Mixed + default {}`（0 存量回填成本·读侧须容忍 undefined）。
    opening: { type: mongoose.Schema.Types.Mixed, default: {} }
  },
  
  // 统计
  stats: {
    playTime: { type: Number, default: 0 },
    messageCount: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
  },
  
  // 元数据
  isPinned: { type: Boolean, default: false },
  isAutoSave: { type: Boolean, default: false },
  version: { type: Number, default: 1 },

  // 软删除
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Date, default: null }
}, {
  timestamps: true
});

// 索引
userSaveSchema.index({ userId: 1, gameId: 1, updatedAt: -1 });
userSaveSchema.index({ userId: 1, isPinned: 1, updatedAt: -1 });
userSaveSchema.index({ userId: 1, isDeleted: 1, updatedAt: -1 });

userSaveSchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'mem_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
});

module.exports = mongoose.model('UserSave', userSaveSchema);