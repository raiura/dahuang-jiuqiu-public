const mongoose = require('mongoose');
const {
  SpacetimeSchema,
  ExperienceMetaSchema,
  AuraFieldSchema,
  BeadManifestSchema,
  YaoProfileSchema
} = require('./schemas/chronicle-v2');
// TD-20260915-MOVEMENT-PHASE 案C：phase 词表单源化——本文件两处 enum 引用 constants/beadExpansion 基座（同源同构约束）
const { MOVEMENT_PHASE, MOVEMENT_PHASES, DIALOGUE_PHASE, DIALOGUE_PHASES } = require('../constants/beadExpansion');
// ★D-8 义①（2026-09-30 已批）+ TD-20260930-D8TAIL（名→号收敛）：号 ↔ 英文枚举名**不再自带一份**，
//   两条方向一律接权威派生表
//   （权威声明 = docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1；根 = config/time-hierarchy.js LAYER_ORDER）
const { LAYER_TYPE_BY_NUM, LAYER_NUM_BY_TYPE } = require('../config/time-hierarchy');

/**
 * Chronicle V2.0（皇极经世书时空模型）
 * 统一叙事珠子模型 —— 所有时间线（玩家/角色/场景/世界）都挂在同一皇极经世书时间轴上
 *
 * 皇极经世书层级（完整九层级扩展）：
 * - L8: 元 (Origin) - 最高层，1 元 = 12 会
 * - L7: 会 (Epoch) - 1 会 = 30 运
 * - L6: 运 (Cycle) - 1 运 = 12 世
 * - L5: 世 (Era) - 1 世 = 30 年
 * - L4: 年 (Year) - 1 年 = 12 月
 * - L3: 月 (Month) - 1 月 = 30 日
 * - L2: 日 (Day) - 1 日 = 12 辰
 * - L1: 辰 (Hour) - 1 辰 = 时辰（当前最小时间单位）
 * - L0: 刻 (Moment) - 可选，更细粒度（预留）
 *
 * 关键设计：
 * - layerType: 皇极经世层级类型（origin/epoch/cycle/era/year/month/day/hour/moment）
 * - layer: 数字层级编号（0-8，0=刻，8=元）
 * - ownerType + ownerId: 谁的时间线
 * - experienceMeta + coreMomentPreserved: 高光时刻永久保留
 * - condensedFrom/condensedTo: 凝练链路跟踪
 */
const chronicleV2Schema = new mongoose.Schema({
  // === 唯一标识 ===
  entryId: {
    type: String,
    required: true,
    unique: true,
    index: true
  },

  gameId: {
    type: String,
    required: true,
    index: true
  },

  // ⭐ 存档隔离：每个珠子必须归属一个存档
  saveId: {
    type: String,
    required: true,
    index: true
  },

  // Phase 4: 用户 ID，供后台凝练任务读取 AI 配置
  userId: {
    type: String,
    index: true
  },

  // === 皇极经世书核心：时间层级 ===
  layer: {
    type: Number,
    enum: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    required: true,
    index: true,
    default: 1 // 默认：辰 L1
  },
  layerType: {
    type: String,
    enum: ['moment', 'hour', 'day', 'month', 'year', 'era', 'cycle', 'epoch', 'origin'],
    required: true,
    index: true,
    default: 'hour' // 默认：辰
  },

  // === 完整皇极经世书时空坐标 ===
  spacetime: { type: SpacetimeSchema },

  // === 场景发生地（事件发生的场景路径，冗余存储便于查询）===
  sceneId: { type: String, index: true },

  // === 核心：谁的时间线 ===
  // ★TD-PLAYERGUARD2 P2-1（2026-09-12 小地道）：新增 enum 值 `'playerCharacter'`（D1 定音）。
  //   语义 = **玩家自定义角色的过去**，`ownerId = UserCharacter._id`（`usercharacters` 集合）。
  //   ★**严禁**用 `'player'`：该槽已被 1,880 颗 **userId 维度**的珠占用（`acquiredObservationTracker.js` 落珠处的 `ownerType: 'player'` + `ownerId: save.userId`）
  //     ⇒ 用它 = 同一 ownerType 下两种 ownerId 语义 = 字段双语义（设计稿 §1.1 甲案被排除的硬理由）。
  ownerType: {
    type: String,
    enum: ['player', 'character', 'playerCharacter', 'scene', 'world', 'faction', 'object'],
    required: true,
    index: true
  },
  ownerId: {
    type: String,
    required: true,
    index: true
  },

  // === 叙事密度 ===
  narrativeDensity: {
    type: String,
    enum: ['skeleton', 'flesh', 'aura'],
    default: 'flesh'
  },

  // === 叙事内容 ===
  summary: String,
  flesh: String,
  aura: String,

  // === 事件类型 ===
  eventType: {
    type: String,
    enum: ['dialogue', 'move', 'combat', 'relationship', 'state_change', 'event_trigger', 'consolidated', 'experience', 'celestial_change', 'star_resonance', 'reflection', 'scene_enter', 'scene_leave', 'catastrophe', 'ownership_change',
           // === 主线B Phase B-1 新增 ===
           'world_event', 'qi_tide', 'faction_change', 'silence',
           // === 观外 P3 新增（GW-4 定音 A 聚合式，2026-08-18）===
           // faction_month：势力月珠——按 faction 聚合当月 faction_change 心跳珠，
           // 零 AI 结构化拼接（chronicleService.triggerMonthConsolidation 产出）
           'faction_month',
           // === 千目凝珠 Phase 0（DEBT-12，2026-07-27 雷定音）===
           // subjective_sensing: 角色独白主观珠子（TD-P1 SubjectiveSensingService 写入），
           // 承载「她刚才在想什么」的内心活动，不呈现给玩家，供千目凝珠主观记忆链沉淀
           'subjective_sensing',
           // === 潜龙珠（TD-QIANLONG-A V1·2026-08-31）：yaobian=爻变珠（拜师/接任/收徒皆爻变·DATA-20260831 §3.2）===
           'yaobian',
           // === ★传音（`TD-20260922-RENDEZVOUS` §八 · 雷 2026-09-22 定音「先把框架搭起来，先当通知系统用」）===
           // message：**定向消息珠**（她传来的一句话/一件物）——与「留痕」（无收件人的地点痕迹）互补：
           //   留痕 = 地点定向（谁到谁看见）· 传音 = **人定向**（信到之时即可见·不必同场景）
           // ★形状见同文件 `messageMeta`；★写口唯一 = `services/messageBeadService`（判例㉑）
           'message',
           // === ★行动珠（`TD-20261106-ACTION-DOMAIN-P3` §三 P3-7 · 雷 2026-11-06 定音·本批授权扩一格）===
           // action：**行动的痕**（她到了 / 她未能成行）—— 1 条行动终局 = 1 颗珠。
           //   ★形状见 `metadata.actionId/kind/target/arrivedSceneId/phase`（phase='P3'）；
           //   ★写口 = `services/actionDomainService.settleAndPersist`（行动域唯一写口链）；
           //   ★**不进**凝练/经历白名单（P4 事）；不与 message/dialogue 混写。
           'action',
           // === ★告知支路（`MASTER-20261121-INTELSPREAD` Q-1 乙案 · 雷 2026-11-21 定音 · `TD-INTELSPREAD-T1` 形状批）===
           // told：**转告珠**（她听说的事——被告知通路·会典 74 第七条之②·判13「被告知不做 flag＝珠的转告派生」）——
           //   ★与 message（传音·她传来的一句话/一件物）语义不同：传音是"信使到了"，转告是"**从别人的珠串派生**"（结构机器判 toldBy/toldFrom/toldHop+闸·语义 AI 判一次）；
           //   ★形状见本文件 §TOLD-META 注释块（metadata 八键契约·`chronicleService` 注释区同链）；
           //   ★与 source:'told' **同批**落下（坑 A 血证：enum 与锚同批，不许分两次提交）；
           //   ★写口唯一 = `ChronicleService.record`（T-2 结构链镜像珠 / T-3 语义结算接线·T-1 不接写口）；
           //   ★**不进框架层**（框架=她活过什么·防失真 T-4·判13 红线）。
           'told',
           // P2.5C（TD-20261225-REALM-P25C）：首次 sealed 后派生的玩家游境经历珠。
           'realm'],
    required: true
  },

  // === 珠子类型（工序五·雷动凝珠新增）===
  // 用于区分普通场景珠子、移动辰珠、凝练产物等
  beadType: {
    type: String,
    enum: ['scene', 'movement', 'reflection', 'celestial', 'consolidated', 'object', 'world', 'item', 'message', 'realm', ''],
    default: 'scene'
  },

  // ★★TD-20261124-NPCTRAVEL-S5 件③（2026-11-24）：`npcMovementMeta` 的子键在 **§「NPC 移动日程遵循」**
  //   那一处统一声明（含 `actionId/moveCost/plannedChen/arriveChen/arrivedChen/arrivedSceneId/phase`）。
  //   ★此处不再重复声明（重复声明会被后面的覆盖，反而误导后人）。

  // ★★传音（`TD-20260922-RENDEZVOUS` §八 · 雷 2026-09-22 定音）：**定向消息**的元数据
  //   · `arriveAtChen` = **到达门**（与她走过来用的 `effectiveChen` **同一套时间语义** ⇒ 时间成为统一叙事货币）
  //   · `read/readAtChen` = 未读/已读（否则"她等过你"会被反复播报）
  //   · `channel` = 信道（灵物/自然/托人/留痕 —— ★信道必须绑人设或场景，不许凭空传音）
  //   · `toType/toId` = 收件人（当前只有 player；留出给角色↔角色）
  //   ★strict 剥皮防护（TD-YAOCHAIN-P0 同族）：不在此声明 ⇒ 写→读回被静默剥掉。
  messageMeta: {
    type: {
      arriveAtChen: Number,
      read: { type: Boolean, default: false },
      readAtChen: Number,
      channel: String,
      toType: { type: String, default: 'player' },
      toId: { type: String, default: 'player' },
      fromSceneId: String,
      // ★★扩展位（2026-09-22 雷「**把框架搭好，让这个架构可以承载后续的深入设计**」）：
      //   `kind` = 消息种类（text 文字 / item 物件 / invite 邀约 / receipt 回执 / voice 语音）
      //     ⇒ 后续"她送来一样东西""她邀你同行""她收到你的回话"都落同一底座，不必新造载体
      //   `threadId` = 会话线（缺省 `char:<她>`·群聊/多方/一事一线留位）
      //   `payload` = 种类专属载荷（Mixed·零 schema 约束 ⇒ 深入设计时不改契约即可扩）
      kind: { type: String, default: 'text' },
      threadId: String,
      payload: { type: Object, default: undefined },
      // ★**发出辰**（2026-09-22 锚 M8 钓出）：防刷屏必须看"她什么时候发的"，
      //   而**不是**"信什么时候到" —— 否则信道有延时时，她会因为一条**还在路上**的信被封住好几辰。
      sentAtChen: Number
    },
    default: undefined
  },

  // ★传音的**来路**（账律）：这条传音由**哪一次"变"**触发（与 `会典 86 §二` 同形状）
  //   ★2026-09-22 实测踩中：**未声明 ⇒ 写→读回被静默剥掉**（`message-bead-framework.test.js` M2 锚当场抓到）
  originYaoChange: {
    _id: false,   // 单嵌套子档默认挂 _id ⇒ 这是"账里的一格"，不是实体（本仓先例·同 userSave.directionDeviation）
    type: {
      beadId: String,
      changedYao: [Number],
      at: Date,
      chenKey: String,
      scope: String,
      // ★★MAINLINE-A 第1步（T9 契约先行 · P1 锁位 §C）：与 `characterSchedule.originYaoChange` **同形状**
      //   （会典 86 §二）——`forceStrength` = 决断时刻累积净势快照（含符号·★留痕非权威）；
      //   `reopenLevel` = 「何种级别之爻变方可再动它」（复用 chen|day|month|unknown·不新造词表）。
      //   ★★**故意不给 default**（锁位 F7 旧账缺格）；★不声明 ⇒ mongoose 静默剥皮（同族实测踩中过）。
      forceStrength: Number,
      reopenLevel: String
    },
    default: undefined
  },

  // === 凝练链路 ===
  condensedFrom: [{ type: String }],
  condensedTo: String,
  condensed: {
    type: Boolean,
    default: false
  },

  // === 叙事属性 ===
  hooks: [{
    hookId: String,
    description: String,
    status: {
      type: String,
      enum: ['active', 'resolved', 'expired'],
      default: 'active'
    },
    urgency: {
      type: String,
      enum: ['low', 'medium', 'high'],
      default: 'medium'
    }
  }],

  relationshipDelta: [{
    actorId: String,
    targetId: String,
    narrative: String
  }],

  // === 潜龙珠三族字段（TD-QIANLONG-A V1·2026-08-31）===
  // 与 relationshipDelta 语义分行（135 清单 §1.3）：彼=关系叙事增量（现役面零触碰）；此=纯指称锚
  qianlong: { type: Boolean, default: false },   // 潜龙珠标记（过去态容器·出生档案预置·时间戳在玩家入场前）
  ageTag: { type: String, default: '' },         // 层级定位串（序数渲染产物如「第3运第2世」·定音⑥：存储/计算一律完成数）
  targetCharIds: [{ type: String }],             // 指称锚（事件珠与谁相关·标签索引权威在角色文档 relationshipTags）
  // ★TD-20260927-RENOWN（N-2·§四-丙 第 8 段 + 第 9 段）：作者钦定「此事必传」——闻名判据源③的**唯一写口**。
  //   · 判据面：`getCognitionStates` 查 `{saveId, renown:true}` 后内存过滤 `targetCharIds`/`ownerId`；
  //   · ★PUT 走 `$set` 直写 ⇒ **不在此声明 ⇒ mongoose strict 静默剥掉**（同族注释实证 `:150`·判例③-1）；
  //   · 默认 `false`（缺省 = 非闻名；生产库 `renown` 零存量 ⇒ `default:false` 与 undefined 现网等价）。
  renown: { type: Boolean, default: false },
  // ★TD-20260928-ACTORS（N-2d·§四-甲 第 3 段·写口链九段之第 3 段）：「涉及人物」——**事件元数据·非关系对象**
  //   （与 Q-3「对象皆无」的界线见令 §二：它描述"这件事里有谁出场"，不进 `relationshipTags`、不产生关系标签）。
  //   · 判据面：`getCognitionStates` 源②（世界珠）与源③（钦定珠）**各在自己的投影里多取一键**，
  //     id 命中 ⇒ 该人闻名（源② id 命中 ⇒ 具名·源标签 `大势`；源③ 命中 ⇒ 具名）；
  //   · ★PUT 走 `$set` 直写 ⇒ **不在此声明 ⇒ mongoose strict 静默剥掉**（同族注释实证 `:232`·判例③-1）；
  //   · `default: []`（不写 undefined·便于 `$in`/差集锚；★P1 §四-E-② 实测：无值也物化为 `[]`）。
  eventActorIds: { type: [String], default: [] },
  // QMZ-20260908-RELATIONLABEL（TD·dingyined·只增不删）：关系标签 AI 凝练产物
  relationLabel: { type: String, default: '' },  // 可读关系标签（AI凝练"李长风成为陆苍雪的师父"·★用名非ID）
  relationMeta: {                                 // 关系数据关联（保留 ID 供聚合·呈现/凝练用名）
    targetCharId: { type: String, default: '' },
    targetCharName: { type: String, default: '' },
    relationType: { type: String, default: '' }
  },
  // TD-B2·B2-02（丙案·E1/E2 定音）：物化溯源锚——档内副本指向模板 entryId；模板珠自身为空。
  // 丙案三层：模板层（__template__·正源）→ 入档物化（副本·本锚可溯）→ 档内自演化（不回写模板）
  materializedFrom: { type: String, default: '' },

  locations: [{
    sceneId: String,
    sceneName: String,
    role: {
      type: String,
      enum: ['primary', 'secondary', 'passing', 'remote'],
      default: 'primary'
    }
  }],

  // === 角色经历元数据 ===
  experienceMeta: { type: ExperienceMetaSchema },

  // === 高光时刻永久保留标记 ===
  coreMomentPreserved: {
    type: Boolean,
    default: false
  },

  // === 来源 ===
  source: {
    type: String,
    // TD-QIANLONG-A2 补登（2026-08-31·实测抓获）：qianlong_framework=框架珠（迁移/ensure 生成）
    // ·qianlong_api=事件珠（POST /qianlong 玩家填充）——V8 首跑撞枚举缺失，jest 靶⑧钉死
    // ★TD-20260924-FIRSTMEET（N-0·雷 09-24 实测抓获）：first_meeting=初见珠（对话首次相遇·
    //   firstMeetingService 唯一写口）——V0 首跑撞同一枚举缺失（jest mock 盲区：mock record 不过真 enum·④-16 同族）
    // ★TD-20261015-RENOWN-ENUM（第4次复发·实测抓获）：renown_auto=玩家行为自动闻名（N-4·
    //   playerRenownService 写口）——★真库该值 0 颗、`metadata.ruleId` 亦 0 颗 ⇒ 该写口**一颗都没落地**。
    //   ★同族第四次：qianlong_framework/api（08-31）→ first_meeting（09-24）→ renown_auto（10-15）。
    //   ★每次都是「新写口加用途 → 忘补本 enum → `create` 抛 → ★测试因 mock 掉 `record` 而看不见」。
    //   ⇒ ★**根治不是这条注释，是锚**：已补 `tests/chronicle-source-enum.test.js`（★真跑 `validate`·不 mock）。
    // ★TD-20261113-RECOGNITION（第5次复发·锚抓获）：recognition=认出珠（认出闸 A 案·
    //   objectRecognitionService.recognizeObject 唯一写口·雷 2026-11-13 定音「A+B·信息传递的不对称性」）——
    //   ★jest 真链锚（object-recognition-anchor）一跑即红：`source: 'recognition' is not a valid enum value`，
    //     同族第五次：qianlong_framework/api（08-31）→ first_meeting（09-24）→ renown_auto（10-15）→ recognition（11-13）。
    // ★TD-INTELSPREAD-T1（2026-11-23·★第 6 次不发生的落法）：told=**转告珠**（被告知通路·
    //   会典 74 第七条之②·判13「被告知不做 flag＝珠的转告派生」）——
    //   ★与 eventType:'told' **同批**落下（坑 A 血证：enum 与锚同批，不许分两次提交）；
    //   ★写口唯一 = `ChronicleService.record`（T-2/T-3 接线·T-1 形状批不接写口）；
    //   ★**不进框架层**（框架=她活过什么·防失真 T-4·判13 红线）。
    // ★TD-20261125-GUANWAI-G1C2A（甲-1 · 件②）：character=**她先开口**（到达当面说·
    //   `openDialogue({initiator:'character'})` 唯一写口）——★enum 与写口**同批**落下（坑 A 第 7 次不发生）。
    enum: ['author', 'ai', 'system', 'player', 'character', 'fallback', 'qianlong_framework', 'qianlong_api', 'first_meeting', 'renown_auto', 'recognition', 'told'],
    default: 'system'
  },

  // === ★★provenance：本轮给了她什么（判10·会典 91 §3.3·2026-10-15 负责人批） ===
  //   ★与 `source` **不同轴**：`source` = 「**谁产出的**」（author/ai/system/…）；
  //     `provenance` = 「**本轮给了她什么**」——★`source='ai'` 既可能"有据的涌现"也可能"无源的幻觉"。
  //   ★`kinds` **不设 enum**（自由字符串 + `chronicleService.PROVENANCE_KINDS` 注册表校验）：
  //     理由 = `source` 已因"新写口忘补 enum"复发四次（最后一次 `renown_auto`）⇒ 同一坑不许踩第五次。
  //   ★`digest` = `sha1(canonical(fullPrompt))` —— **只存指纹·不存全文**（素材全文在
  //     `backend/logs/thought-prompts.log` 的 `fullPrompt` ⇒ 珠里再存一份 = 第二真相源·会典 85 形态①）。
  //   ★★天花板：`provenance` 只到「本轮给了哪些材料」，**到不了**「这一句细节来自哪一段」
  //     （补最后一跳的是判11「检测器」⇒ 写 `metadata.unsourcedDetail`）。
  //   ★★声明必须在此（mongoose strict 会**静默剥离**未声明字段 ⇒ 顶层 `dialogueBeadId` 恒 0 就是教训）。
  //   ★★★各子键一律 `default: undefined`（**不是 `''` / `null`**）：nested 定义里若给真默认值，
  //     mongoose 会把**空壳 `provenance:{at:null,digest:''}` 物化到每一颗新珠**上 ⇒
  //     "没追溯的珠"也长得像有追溯（与 `clientRequestId` 的 `|| undefined ⇒ null` 同族坑）。
  //     ⇒ 锚 `tests/bead-provenance.test.js` P2 钉住"不给 ⇒ 珠上无该键"。
  provenance: {
    kinds: { type: [String], default: undefined },
    refs: {
      type: [{
        kind: String,
        id: String,
        mode: String          // 注入方式（如 'full' / 'excerpt' / 'ref'）——供判11 取回素材
      }],
      default: undefined
    },
    scenes: { type: [String], default: undefined },
    digest: { type: String, default: undefined },   // sha1(canonical({system,user}))·轮级键（同轮多珠共享⇒反查须去重）
    at: { type: Date, default: undefined }
  },

  // === 作者锁定（防止凝练覆盖） ===
  authorLocked: {
    type: Boolean,
    default: false
  },

  // === 访问统计（FadeMem 启发） ===
  accessStats: {
    count: { type: Number, default: 0 },
    // ★BATCH F-2：**诊断专用**（人读"何时被回忆"）——**不参与任何计算**（现实时间不混入游戏历法）
    lastAccessed: Date,
    // ★★BATCH F-2（雷 2026-09-17 定音「巩固度按游戏时间内算」）：**游戏内天数轴**上的回忆锚
    //   = 读侧巩固度衰减的**唯一**起点（`config/time-hierarchy.toGameDayAxis` 口径）。
    //   ★必须在此声明：mongoose strict 会**静默丢弃**未声明字段的 `$set`（判例③-1）。
    lastAccessedGameDays: { type: Number, default: null },
    decayFactor: { type: Number, default: 1.0 }
  },

  // === 千目凝珠 Phase 1：角色主观视角（TD-P1B，凝练层珠子 layer≥2） ===
  // 日凝练时为每个有珠子的角色并行生成「这个日次对她意味着什么」，
  // 追加不替换共享摘要。见 docs/运志/TD-P1B-20260730_主观凝练_角色视角.md
  perCharacter: {
    type: Map,
    of: {
      perspective: String,     // "这个时辰对她意味着什么"（50-150字）
      hexagramShift: String,   // 卦象偏移（如有）
      dominantEmotion: String  // 主导情绪
    }
  },

  // ========== 观法升维字段（Phase 2 新增）==========

  // --- Schema 版本标记（用于区分升维前后的珠子）---
  schemaVersion: {
    type: Number,
    default: 2
  },

  // --- ★TD-20260916-MOVEMENT-TRUST S1：请求级幂等键 ---
  // 照对话珠既有先例 `models/dialogue.js` 的 `clientMessageId` 复合唯一索引（`{saveId, clientMessageId}` partial unique）：
  // 同一存档内，同一个客户端请求 id **只能落一颗珠**（连点/重放/双标签）。
  // `sparse` ⇒ **字段缺失**的旧珠不在索引内（向后兼容）。
  // ★实测坑（批三）：`default: undefined` 会让 mongoose 把该键物化为 **null**，
  //   而 sparse **不排除 null**（只排除"字段缺失"）⇒ 两颗无 key 的珠会互撞 E11000。
  //   ⇒ 不设 default；写入侧对空值一律**删除该键**（见 movementBeadEngine.recordMovement）。
  clientRequestId: {
    type: String
  },

  // --- 观法场域（当 ownerType === 'player' 时填充）---
  observationField: {
    playerHexagram: {
      name: String,
      symbol: String,
      upperTrigram: String,
      lowerTrigram: String,
      primordialNumber: Number
    },
    sceneHexagram: {
      name: String,
      symbol: String
    },
    momentHexagram: {
      name: String,
      symbol: String
    },
    compositeField: {
      name: String,
      symbol: String,
      resonance: String
    },
    dominantSenses: [String],
    heatLeak: {
      point: String,
      channel: String
    },
    coldShell: {
      point: String,
      channel: String
    },
    narrativeRhythm: String,

    // ObservationFieldService 完整输出（Phase D 对齐）
    sceneField: {
      sceneHexagram: {
        name: String,
        symbol: String,
        upperTrigram: String,
        lowerTrigram: String,
        primordialNumber: Number
      },
      composite: {
        name: String,
        symbol: String,
        upperTrigram: String,
        lowerTrigram: String,
        primordialNumber: Number,
        isUnnamed: Boolean
      },
      atmosphere: String,
      effectOnDescription: String
    },
    npcField: {
      npcHexagram: {
        name: String,
        symbol: String,
        upperTrigram: String,
        lowerTrigram: String,
        primordialNumber: Number
      },
      npcName: String,
      composite: {
        name: String,
        symbol: String,
        upperTrigram: String,
        lowerTrigram: String,
        primordialNumber: Number,
        isUnnamed: Boolean
      },
      interaction: String,
      dialogueBias: String,
      nayiaRelation: {
        playerAsSelf: String,
        npcAsOther: String,
        summary: String
      }
    },
    celestialMoment: {
      momentHexagram: {
        name: String,
        symbol: String,
        upperTrigram: String,
        lowerTrigram: String,
        primordialNumber: Number
      }
    }
  },

  // --- 角色锚（当 ownerType === 'character' 时填充）---
  characterAnchor: {
    characterId: { type: String, index: true },
    characterName: String,
    hexagram: String,          // 上卦名，如"坎"
    hexagramName: String,      // 六十四卦名，如"坎为水"
    hexagramSymbol: String,    // 卦符，如"☵☵"
    observationProtocol: {
      language: {
        sentencePattern: String,
        punctuation: String,
        metaphor: String
      },
      heatLeak: {
        point: String,
        channel: String,
        trigger: String
      },
      coldShell: {
        point: String,
        channel: String,
        trigger: String
      },
      oppositeAlert: {
        name: String,
        symptoms: [String]
      },
      senses: [String],
      timeSense: String,
      narrativeRhythm: String
    }
  },

  // --- 爻位锚（当该珠子是一次爻变记录时填充）---
  yaoAnchor: {
    position: { type: Number, min: 0, max: 5 },  // 0=初爻~5=上爻
    name: String,              // "初爻·足"
    bodyCoordinate: String,    // "足/踵"
    congenitalPhrase: String   // 先天爻辞
  },

  // --- 缘相遇（观测者信息）---
  encounter: {
    observerType: { type: String, enum: ['npc', 'player', 'world', 'scene'] },
    observerId: String,
    observerName: String,
    observerHexagram: String,
    congenitalRelation: String,  // 先天相合类型，如"相生"
    interactionSummary: String   // 缘相遇摘要
  },

  // P1 群像锚定：记录所有参与角色 ID（发言者/在场者），不破坏 encounter 单值
  participants: {
    type: [String],
    default: []
  },

  // --- 爻变记录 ---
  yaoChange: {
    preManifest: String,       // 触动前的爻位描述
    postManifest: String,      // 触动后更新的爻位描述
    shiftDirection: { type: String, enum: ['趋于完整', '趋于破碎', '凝练归档'] },
    condensedText: String      // 爻变凝练文本（用于生成 Embedding 向量）
  },

  // === FIX(方案A-P0): VRC 视觉渲染命令持久化 ===
  vrc: {
    vrc_version: { type: String, default: '1.0' },
    timestamp: { type: String },
    scene: {
      backdrop_cg: {
        thumbnail: { type: String },
        levelView: { type: String },
        variants: [{ type: String }]
      },
      atmosphere: {
        // FIX: VRC 实际传入 { hue, sat, light } 对象，不是 String
        tint: { type: Object },
        particle: { type: String },
        lighting: { type: String }
      },
      celestial_hint: { type: String }
    },
    characters: [{
      characterId: { type: String },
      name: { type: String },
      // FIX(审查): 对齐 VRC 输出字段
      slot: { type: String },               // 站位: center/left/right
      base_emotion: { type: String },       // 基础情绪
      expression: { type: String },         // 表情标签
      cg_override: { type: String },        // CG 覆盖路径（Phase 1 保留为 null）
      mood_intensity: { type: Number },     // 情绪强度 0.0~1.0
      visibility: { type: Boolean, default: true },
      dialogue_focus: { type: Boolean },    // 是否对话焦点
      lipSync: { type: String },
      pose: { type: String },
      spriteTag: { type: String },
      overlayCG: { type: String }
    }],
    event_cg: {
      id: { type: String },
      duration: { type: Number },
      dismiss_on_click: { type: Boolean }
    },
    dialogue_meta: {
      emotion_score: { type: Number },
      tension_level: { type: Number },
      narrative_pacing: { type: String },
      ai_confidence: { type: Number },
      // P1 群像锚定：保留多段对话的元信息
      speaker: { type: String },
      text: { type: String },
      text_style: { type: String },
      commands: { type: mongoose.Schema.Types.Mixed },
      segments: [{
        speakerId: { type: String },
        speakerName: { type: String },
        text: { type: String }
      }],
      // ═══════════════════════════════════════════════════════════
      // P1-CB 对话辰珠展开态（2026-08-05）
      // 一段对话 = 1 颗辰珠；每一轮 = 辰内部 1 息；封顶 9 息。
      // phase: open（开珠）/ append（续珠）/ closed（封珠）——词表权威 = constants/beadExpansion.js DIALOGUE_PHASES
      // roundCount: 当前已消耗息数（0..9）
      // maxRounds: 最大息数（固定 9，与移动辰珠阳极封顶同构）
      // utteranceTypes: 共享珠用；记录每轮发言者类型分布，供日凝练展开读取
      // perceptions: 角色珠用；记录该角色每轮感知摘要，供日凝练展开读取
      //
      // P2-CB 意向衔接（2026-08-05）
      // closeReason: natural 自然封顶 / interrupted 悬置中断 / timeout 空闲超时兜底（TD-QMZ-006，2026-08-10 雷定音）
      // prevBeadId: 续珠指向上一颗共享珠 entryId（闭而未断）
      // suspendedAt: 悬置发生时间
      // pendingDestination: 闭珠时刻角色的去向/行动意向（可演化覆盖）
      // monologueRefs: 闭珠时各角色内心独白摘要（挂在角色珠上）
      // ═══════════════════════════════════════════════════════════
      phase: {
        type: String,
        enum: [...DIALOGUE_PHASES],
        default: DIALOGUE_PHASE.OPEN
      },
      closeReason: {
        type: String,
        // TD-QMZ-006（雷定音 2026-08-10）：新增 'timeout'——空闲超时兜底封珠（不写 suspendedAt，
        // 与 interrupted 悬置续珠语义隔离）；TD-CB-P2 原定音「后端超时兜底归入 interrupted」已修订
        enum: ['natural', 'interrupted', 'timeout', null],
        default: null
      },
      roundCount: { type: Number, min: 0, max: 9, default: 0 },
      maxRounds: { type: Number, min: 1, max: 9, default: 9 },
      prevBeadId: { type: String },
      suspendedAt: { type: Date },
      pendingDestination: {
        sceneId: { type: String },
        action: { type: String },
        targetCharacterId: { type: String },
        // ★★A-21（2026-10-21 真机）：**意向归属**（谁要走/谁想去）。
        //   旧形状只有 sceneId/action/summary；多 NPC 同场时前端/路由各自用 participants[0] 猜，
        //   出现“UI 写林婉、移动珠却是银蕊”。additive 字段，旧数据缺省 ⇒ 消费端仍可回落。
        characterId: { type: String },
        summary: { type: String },
        // ★★INV-4 / T2（TD-20261023-INV-TURN · C-1 同辰不变量）：**待定态时效**。
        //   口径唯一来源 = `services/pendingState.js`：有效 = `nowChen < expiresAtChen`；
        //   `expiresAtChen = createdAtChen + 1`；闭珠必推进 1 辰 ⇒ 写入口用"推进后那一辰"起算（+1/+2）。
        //   ★必须在此**显式声明**（`pendingDestination` 是 inline 子 schema、strict）：
        //     不声明则 `$set` 整对象时子键被静默剥掉（本仓 strict 剥皮家族）。
        //   ★历史珠无这两格 = 历史无时效（不回填、不按过期清；见 pendingState.js 头注）。
        createdAtChen: { type: Number },
        expiresAtChen: { type: Number }
      },
      monologueRefs: [{
        characterId: { type: String },
        summary: { type: String },
        createdAt: { type: Date, default: Date.now }
      }],
      utteranceTypes: [{ type: String }],
      // TD-QMZ-PRE2 F2-1（雷定音 2026-08-10）：角色观法对象化双兼容
      // 存量数据为 String（FIX-2A stub 文案），新数据为对象 { text, source, moodHint, thoughts? }
      // 用 Mixed 数组承接两种形态；消费端统一 p.text ?? p 取文本（见 modelProvider.js 凝练消费点）。
      // 弱校验补偿：写入端（dialogueBeadService._extractCharacterPerception）保证 text 必为 String。
      perceptions: [{ type: mongoose.Schema.Types.Mixed, default: '' }]
    },
    // FIX: VRC 实际传入对象数组 { emotion_detected, cg_trigger_detected }，不是 String 数组
    fallback_tags: [{
      emotion_detected: { type: String },
      cg_trigger_detected: { type: String }
    }]
  },

  // --- 信息更新记录 ---
  versionHistory: {
    updateCount: { type: Number, default: 0 },
    updates: [{
      timestamp: Date,
      previousVersion: String,
      currentVersion: String,
      triggerEncounter: String,
      shiftDirection: String,
      condensedSummary: String,
      // TD-YAOCHAIN-P1（2026-08-20）：合并版本携带当版 impactScore（append-only 快照，
      // 旧条目无此字段=合法，勿回填）
      impactScore: Number
    }],
    currentVersion: String,
    condensedSummary: String
  },

  // --- 象场层 ---
  // 【v2.0 哲学纲领】auraField 不仅是单个经历的向量签名，也是场态快照的压缩单元。
  auraField: { type: AuraFieldSchema },

  // ═══════════════════════════════════════════════════════════
  // 应物映照字段（Agent-O3 v1.0 新增）
  // ═══════════════════════════════════════════════════════════

  // --- 应物锚（当 ownerType === 'object' 时填充）---
  objectAnchor: {
    objectId: { type: String, default: '', index: true },
    objectName: { type: String, default: '' },
    hexagram: { type: String, default: '' },
    element: { type: String, default: '' }
  },

  // --- 场景锚（当 ownerType === 'scene' 时填充）---
  // Task-A-2: 为任务3全珠子召回补充场景名称显示
  sceneAnchor: {
    sceneId: { type: String, default: '', index: true },
    sceneName: { type: String, default: '' },
    depth: { type: Number, default: null }
  },

  // --- 势力锚（当 ownerType === 'faction' 时填充）---
  // Task-3: 为全珠子召回补充势力名称显示
  factionAnchor: {
    factionId: { type: String, default: '', index: true },
    factionName: { type: String, default: '' },
    factionType: { type: String, default: '' } // 如 'sect', 'dynasty', 'clan'
  },

  // --- 映照内容 ---
  reflection: {
    observerType: { type: String, enum: ['character', 'player', 'faction', 'world'], default: 'world' },
    observerId: { type: String, default: '' },
    observerHexagram: { type: String, default: '' },
    observerMood: { type: String, default: '' },
    sceneId: { type: String, default: '' },
    celestialTrigram: { type: String, default: '' },
    perceivedHexagram: { type: String, default: '' },
    perceivedImagery: { type: String, default: '' },
    stateTransition: {
      from: { type: Number, min: 1, max: 6 },
      to: { type: Number, min: 1, max: 6 },
      reason: { type: String, enum: ['observerUsed', 'worldCatastrophe', 'timeDecay'] }
    },
    // ═══ OBJ-CONS v1.0 新增：应物事件细分 ═══
    eventType: { type: String, enum: ['OWNER_CHANGE', 'SCENE_CHANGE', 'STATE_CHANGE', 'INTERACTION', 'dialogue', 'experience', 'memory', 'relationship'], default: 'STATE_CHANGE' },
    oldOwnerId: { type: String, default: '' },
    newOwnerId: { type: String, default: '' },
    oldOwnerType: { type: String, default: '' },
    newOwnerType: { type: String, default: '' },
    oldSceneId: { type: String, default: '' },
    newSceneId: { type: String, default: '' },
    description: { type: String, default: '' },
    changeCount: { type: Number, default: 1 },
    ownerChanges: { type: Number, default: 0 },
    sceneChanges: { type: Number, default: 0 },
    stateChanges: { type: Number, default: 0 },
    keyMoment: { type: String, default: '' }
  },

  // --- 与 experience 珠子的双向链接 ---
  linkedExperienceId: { type: String, default: null, index: true },

  // ═══════════════════════════════════════════════════════════
  // beadManifest 三态侧写（V2.5 新增）
  // ═══════════════════════════════════════════════════════════
  beadManifest: { type: BeadManifestSchema },

  // === 千目凝珠 Phase 0：主观珠子（TD-P1，2026-07-27 雷定音·方案A）===
  // 仅当 eventType === 'subjective_sensing' 时填充：
  // 角色独白（她刚才在想什么，AI 生成，不呈现给玩家）+ 她的四层共振结果快照
  subjective: {
    reasoning: { type: String, default: '' },
    resonance: { type: mongoose.Schema.Types.Mixed, default: null },
    // TD-P6C：强烈感应时冷层下钻召回的原始帧快照（空数组 = 未触发下钻）
    drillMemories: { type: [mongoose.Schema.Types.Mixed], default: [] },
    drillTrigger: { type: mongoose.Schema.Types.Mixed, default: null }
  },

  // === 千目凝珠 Phase 3：客观版本（TD-P3P0，2026-08-10 雷定音）===
  // 权威来源：dialogueBeadService 共享珠（hour）+ consolidationEngine 日珠（day）
  // 顶层 summary/participants 双写 + 标 legacy 读兼容（下版本弃写）——见总纲 §三.5 裁决-6
  objective: {
    scene: { type: String, default: '' },
    time: { type: String, default: '' },
    participants: { type: [String], default: [] },
    summary: { type: String, default: '' }
  },

  // === 千目凝珠 Phase 3：主观版本 Map（TD-P3P0，2026-08-10 雷定音）===
  // 承接多角色主观版本；Map key 统一 characterId（契约 R3，非角色名）
  // 既有 subjective 保留整珠单角色专义（reasoning/resonance/...），不并入本 Map（契约 R1 字段分离）
  // 【截断登记 P3-20260810】viewpoint 为 reasoning 摘要（500 字，M1），消费变更见
  //   TD-P2-20260729 §Phase3 + QMZ-REGISTRY QMZ-20260810-001
  subjectiveVersions: {
    type: Map,
    of: {
      viewpoint: { type: String, default: '' },        // 她眼中的版本（原 perspective）
      emotion: { type: String, default: '' },           // 主导情绪（原 dominantEmotion）
      memoryTriggered: { type: [String], default: [] }, // 她想起的旧珠子
      hexagramShift: { type: String, default: '' },     // 卦象偏移
      moodDelta: { type: String, default: '' },         // 情绪变化
      // === 封珠即凝（TD-P39P0，2026-08-12 雷定音）===
      // 她的辰珠记忆：closeDialogue 封珠时 AI 凝练产物（角色视角）
      // 与 viewpoint（独白态）同载体两种时态：viewpoint=此刻的内心 / memory=凝出的她曾如此
      memory: {
        summary: { type: String, default: '' },        // AI 凝练的记忆摘要（她视角）
        sourceBeadId: { type: String, default: '' },   // 指向对话共享珠 entryId
        gameDate: { type: String, default: '' },       // 游戏内日期（YYYY-MM-DD 零填充，P1 窗口召回解析用）
        gameHour: { type: Number, default: 0 },        // 游戏内时辰（0-11 时辰索引，封珠推进前的对话辰位）
        layer: { type: String, default: 'chen' }       // chen=辰珠记忆（未来可扩展 day/month）
      },
      // === 辰凝判定相（TD-YAOENGINE-E1，2026-08-21）===
      // 封珠即凝时点 per-NPC 爻变判定（只落珠不写状态；写 houtian/yaoHistory 属 Y-E2）
      yaoVerdict: {
        touched: { type: Boolean, default: false },
        yaoPosition: { type: Number, default: null },    // 0-5 | null
        driftDirection: { type: String, default: null }, // 'yang'|'yin'|null
        driftAmount: { type: Number, default: null },    // (0,1] | null（全权交 AI，不设硬钳）
        rationale: { type: String, default: '' },
        postManifest: { type: String, default: null }    // 跨 0.5 临界时改写后的爻形相描述
      }
    }
  },

  // ═══════════════════════════════════════════════════════════
  // 天象字段（v1.0 新增）—— 五层天象快照 + 命星共振 + 气场参数
  // ═══════════════════════════════════════════════════════════
  celestial: {
    // ── 五层天象分解 ──
    layers: {
      year: {
        hex: { type: String, default: '' },
        season: { type: String, default: '' },
        element: { type: String, default: '' },
        douHandle: {
          direction: { type: String, default: '' },
          hexagram: { type: String, default: '' },
          angle: { type: Number, default: 0 }
        }
      },
      month: {
        hex: { type: String, default: '' },
        phase: { type: String, default: '' },
        trigramPair: [{ type: String }]
      },
      day: {
        hex: { type: String, default: '' },
        weather: { type: String, default: '' },
        weatherCode: { type: String, default: '' },
        element: { type: String, default: '' },
        transition: {
          from: { type: String, default: '' },
          to: { type: String, default: '' },
          harmony: { type: String, default: '' }
        }
      },
      hour: {
        hex: { type: String, default: '' },
        branch: { type: String, default: '' },
        qi: { type: String, default: '' },
        element: { type: String, default: '' }
      }
    },

    // ── 合成主卦 ──
    composite: {
      trigram: { type: String, default: '' },
      hexagram: { type: String, default: '' },
      element: { type: String, default: '' },
      description: { type: String, default: '' },
      atmosphere: { type: String, default: '' }
    },

    // ── 气场参数（数值化，支持召回过滤）──
    qiField: {
      temperature: { type: Number, default: 20 },
      humidity: { type: Number, default: 50 },
      light: { type: Number, default: 50 },
      sound: { type: Number, default: 30 },
      danger: { type: Number, default: 10 },
      space: { type: String, default: '寻常' }
    },

    // ── 命星共振（仅 character 类型珠子填充；其他类型不写此字段）──
    // 注意：虽然子字段有 default，但 celestial.resonance 本身不写 default。
    // 写入层必须显式判断：仅在 character 相关对话且计算了 resonance 时才填充。
    resonance: {
      score: { type: Number, default: 0 },
      level: { type: String, enum: ['strong', 'weak', 'neutral', 'suppressed'], default: 'neutral' },
      starName: { type: String, default: '' },
      starElement: { type: String, default: '' },
      affectedYao: {
        position: { type: Number, default: 0 },
        bodyCoordinate: { type: String, default: '' },
        classicName: { type: String, default: '' }
      },
      descriptions: [{ type: String }],
      breakdown: {
        year: { type: Number, default: 0 },
        month: { type: Number, default: 0 },
        day: { type: Number, default: 0 },
        hour: { type: Number, default: 0 },
        jupiter: { type: Number, default: 0 }
      }
    },

    // ── 天象变化记录（仅 celestial_change 类型珠子填充）──
    change: {
      previousHex: { type: String, default: '' },
      currentHex: { type: String, default: '' },
      transition: { type: String, default: '' },
      trigger: { type: String, enum: ['trigram', 'weather', 'season', 'moon', 'hour', 'manual'], default: 'trigram' }
    },

    // ── 刻象重卦（场景叠加后）──
    momentHexagram: {
      trigrams: {
        upper: { type: String, default: '' },
        lower: { type: String, default: '' }
      },
      weather: { type: String, default: '' },
      description: { type: String, default: '' },
      imagery: { type: String, default: '' }
    }
  },

  // ═══════════════════════════════════════════════════════════
  // 应物凝练标记（OBJ-CONS v1.0 新增）
  // ═══════════════════════════════════════════════════════════
  coldStorage: { type: Boolean, default: false },      // 冷藏层：低优先级召回
  objectCondensed: { type: Boolean, default: false },  // 应物凝练产物标记
  isStaticInterval: { type: Boolean, default: false }, // 连续无变化区间压缩标记

  // ═══════════════════════════════════════════════════════════
  // 扩展元数据（Task-SCENE-01 新增）
  // ═══════════════════════════════════════════════════════════
  // 【SPRINT-32-COLLAPSE · Mixed 内约定键（2026-08-02 雷定音，DEBT-25 后续提升顶级字段）】
  //   metadata.offstage: Boolean  观外标记——EvolutionEngine 产出（rule-move/
  //                      spatialAffinity/threadDriven）写入 true，即「潜龙之态」
  //   metadata.coupledWith: String[]  观外 NPC×NPC 耦合对象 ID 列表
  //   metadata.collapsedAt: Date  坍缩时间——SharedContextBuilder._buildCollapseLayer
  //                      读取解压后异步回写；不存在/null=潜龙未显
  //   metadata.source: String  产出来源（如 'EvolutionEngine'）
  //   metadata.activityMeta.stayPut: Boolean  ★SURGE-20260920-C1（GW-20260920-025·雷定音 2026-09-20）
  //                      驻留珠标记——rule-activity 驻留兜底（活动与位置均未变的日程日照常行动），
  //                      日凝练/召回可据此识别「延续日」素材；true=本珠为驻留珠（每天至多一颗）
  //   metadata.unsourcedDetail: Array<{text:String, kind:'ratio'|'measure'}>  ★★判11「检测器」（2026-10-15）
  //                      本珠文本里的「数字+量词」中、**当轮素材里不存在**者（无源细节）；
  //                      由 `services/unsourcedDetailDetector` 只读产出 · 经 `scripts/backfill-unsourced-detail.js` 落库。
  //                      ★`kind`：`ratio`（成/%·强信号）| `measure`（户/人/里/尺/年/月/日…·含"程度化用法"弱信号）；
  //                      ★素材不可比 ⇒ **不写**（宁缺勿滥）· ★加性键（不覆盖其它 metadata 键）。
  //   ═══ §TOLD-META（★告知支路 metadata 八键契约·TD-INTELSPREAD-T1 形状批·2026-11-23）═══
  //   ★法源：MASTER-20261121-INTELSPREAD §四（Q-1~Q-5 定音）+ DESIGN-20261123-TELLGATE v1.2（dingyined）。
  //   ★本块即契约：T-2/T-3 施工时键名/型不许漂移（契约暗卫对照本表）；★写口唯一 = ChronicleService.record。
  //   ── told 珠（eventType:'told'·source:'told'·她听说的事）五键（T-3 语义结算写）──
  //   metadata.toldBy: String        说话人（角色 _id；玩家=玩家角色 id）
  //   metadata.toldByKind: 'character'|'player'  说话人类别（Q-5②·不加 heard_player 枚举的落法）
  //   metadata.toldFrom: String      ★知识源珠 entryId（hop 复算与追溯的锚——不指交互珠）
  //   metadata.toldVia: String       镜像珠/交互珠/对话共享珠 entryId（本次告知的载体）
  //   metadata.toldHop: Number       手数（★机器算：源珠是 told 则 源hop+1·否则 1；超 3 手不落珠·Q-2 乙案）
  //   metadata.toldStance?: '信'|'半信'|'疑'  ★条件可选扩展键（TD-20261226-CHAR-AND-INTEL-FIX · W-2）：听者态度非空合法才落；
  //                      旧珠/未给 stance 时无此键（保持旧五键形状）⇒ 渲染省略态度段，Mixed 零 schema 改动。
  //   ── 镜像珠（观外共位·B 侧·eventType 沿用交互珠原值·T-2 结构链写）三键 ──
  //   metadata.mirrorOf: String      原交互珠 entryId（★去重判据同键：同 mirrorOf 不重复落）
  //   metadata.tellCandidate: {from:String, candidates:[{entryId:String, summary:String(≤80字)}],
  //                      gate:{kind:'tag'|'token', via:String}}
  //                      ★候选短名单**全文摘要落珠**（判10「珠带素材清单」：结算依据可审计·不靠日志追）；
  //                      ★短名单规则=近期 N 日+有内容+cap≤3·C-4 禁区机器过滤（4b 定音·N/K 施工参数）
  //   metadata.tellResult: {settled:Boolean, toldBeadId:String?, reason:'not_worth'|'parse_fail'?}
  //                      ★镜像珠**回写**（T-3 结算后）——settled:true 带 toldBeadId；
  //                      ★结算双向回链：told 珠→toldVia→镜像珠 tellResult→toldFrom→源珠（验收④·断链即不过）
  //   ═══ §INVITE-META（★邀请标记 metadata.invite 契约·V-14 乙案 · TD-20261213-V14-YI · 2026-12-13）═══
  //   ★法源：DESIGN-20261213-V14-INVITE-YI §二（唯一权威形状）+ 会典 121 §4.2 登记表第 1 行。
  //   ★本块即契约（注释即契约·先例 §TOLD-META）：**零 schema 改动**（`metadata` 保持 Mixed），键名/型不许漂移。
  //   ── 九键（全部落在共享对话珠 `ownerType:'scene'`·`eventType:'dialogue'` 的 metadata 上）──
  //   metadata.invite.kind: 'invite'         固定字面量；读侧唯一分流键（不看文本判断）
  //   metadata.invite.characterId: String    邀请者（她的 characterId）；必须 ∈ 本场角色珠 ownerId，否则拒写
  //   metadata.invite.sceneId: String|null   非空 = 明确目的地；**null = 跟着走**（合法语义，见下）
  //   metadata.invite.toSceneName: String|null 她话里的地名原文（反查的**输入**）。★V-21 T1 定音：
  //                                          = **最后一次反查的输入**，与被采用的 `sceneId` **永远配对**
  //                                          （细化时同版改写；不许把首写旧名与新 id 拼在一起）
  //   metadata.invite.unresolved: Boolean    有地名但反查未中（③）；细化成功 ⇒ 同版落地 false
  //   metadata.invite.reason: String         她的一句原话/理由（≤200 字；只作演出与侦察，不承载指令）
  //                                          ★V-21 T2 定音：细化时随**最后原话**更新（凝练/弹窗不出旧地名）
  //   metadata.invite.atChen: Number|null    邀请产生的辰序 = PendingState.chenOf(对话珠.spacetime)
  //                                          （★首写即定，细化不改：意向产生辰不变）
  //   metadata.invite.source: 'dialogue'|'seal-audit'  本批只有 'dialogue' 生产者；'seal-audit' **仅登记不实现**（U-3）
  //   metadata.invite.consumedBy: {interludeId:String, status:'awaiting_choice'|'resolved'|'expired',
  //                                choice:'follow'|'stay'|null, at:ISO}?  兑现者快照（可选；写入即已消费）
  //                                          ★V-21 W-2：建幕间写 `awaiting_choice`，**幕间收口时同一次 update 回写**
  //                                            `status:'resolved'` + `choice`（`resolveCompanionInterlude`；sweep 过期亦同路）；
  //                                            `interludeId`/`at` 是消费凭证，收口不动。
  //                                          ★`expired` **本批未实现**（写口只出 `awaiting_choice`/`resolved`）——
  //                                            过期末答与答了留下在库里同形，区分需新形参（登记未实现）。
  //   ── 三条语义（★空值必须分类，不许一律静默）──
  //   ① **`sceneId:null` = 跟着走**（她带路，不去特定地点）——**键在、值 null** 是合法态；**键缺** = 本场没有邀请。
  //   ② `consumedBy` 非空 = **已消费**（一份意向一个兑现者 I-4）；第二次建幕间直接放弃该标记。
  //   ③ `source` 枚举本批只有 `'dialogue'`；`'seal-audit'`（候选 A·封珠声明审计产 invite）**只登记枚举、不实现**。
  //   ── 单写口 / 读口（判例㉑ 一事一口）──
  //   意向写口唯一 = `dialogueBeadService._writeInviteMarker`（首写即挂住；只允许 null→具体 一次细化，
  //   细化时 `sceneId`/`toSceneName`/`reason` **三键同版** dot-path 写，`atChen` 保首写；
  //   全仓**只此一处**写 `metadata.invite` 意向面；整颗珠由 `findOpenDialogueBeads` 已读出 ⇒ 零新增查库）。
  //   `consumedBy` 两个追加点（都走 dot-path、都不查库）：①封珠建幕间 = `closeDialogue`；
  //   ②幕间收口 = `resolveCompanionInterlude`（V-21 W-2，`status/choice` 随收口改写）。
  //   读口 = `dialogueBeadService.closeDialogue` 的**选源**（invite 优先 → pendingDestination 回退，只算一次，
  //   同时喂「幕间」与「vrc.dialogue_meta.pendingDestination」两个消费面）。
  //   ★不新增 beadType / eventType / 集合（邀请不是信，不落传音珠：走乙案，不碰同场景闸）。
  //   ── §V-14-P5（additive·同一份邀请协议的另一向·TD-20261213-V14-P5 · 2026-12-13）──
  //   metadata.companionInterlude.initiator: 'npc'|'player'   **缺省 `'npc'`**（键缺 = 她发起/老幕间，不迁移）。
  //     · `'player'` = 玩家在**封珠交接卡**上主动邀她同行（D1/D2）：与"她邀你"**同一幕间、同一 `/respond`**，
  //       只 `initiator` 不同（D3）；`ownerCharacterId`/`toScene` 语义不变（`toScene:null` = 同场，W-4）。
  //     · 写口唯一 = `dialogueBeadService.closeDialogue`（段 2.7 之后、同一 `$set`）；她发起 ⇒ **不写该键**。
  //     · **不写** `metadata.invite`（那是她的意向；玩家意向不进她的标记）。
  // P2.5C：metadata.realm={localRealmId,parentSceneId,passageKey,blueprintId,origin,
  //   designDigest,evidenceDigest,terminal:true}；只做派生溯源，不反控运行态。
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },

  // ═══════════════════════════════════════════════════════════
  // yaoProfile 统一象数属性（V2.5 新增）
  // ═══════════════════════════════════════════════════════════
  yaoProfile: { type: YaoProfileSchema },

  // ═══════════════════════════════════════════════════════════
  // NPC 移动元数据（第四段-行人有迹 Phase 4 新增）
  // 记录 NPC 移动时的日程遵循/偏离信息
  // 注：为与玩家移动辰珠的 movementMeta 区分，命名为 npcMovementMeta
  // ═══════════════════════════════════════════════════════════
  npcMovementMeta: {
    isDeviation: { type: Boolean, default: false },
    reason: { type: String, default: '' },
    scheduledLocation: { type: String, default: '' },
    lastLocation: { type: String, default: '' },
    // ★★TD-20261124-NPCTRAVEL-S5 件③（2026-11-24）：**行程珠的落点/抵达**子键。
    //   不声明 ⇒ mongoose strict 静默剥掉 `$set`（锚 T-1 咬出：写了读到 undefined）。
    actionId: { type: String, default: '' },          // ← 与行动域的行动 id 对齐（可回溯）
    moveCost: { type: Number, default: null },
    plannedChen: { type: Number, default: null },     // 启程辰
    arriveChen: { type: Number, default: null },      // 应到辰
    arrivedChen: { type: Number, default: null },     // 实到辰（S5 件③补全）
    arrivedSceneId: { type: String, default: '' },    // 实到场景
    phase: { type: String, default: '' }              // 'enroute' | 'arrived'
  },

  // ═══════════════════════════════════════════════════════════
  // 玩家移动辰珠元数据（工序五·雷动凝珠新增）
  // 按《移动辰珠设计定稿 v1.0》实现：一次移动 = 一颗辰珠，内部用 segments 展开多息
  // ═══════════════════════════════════════════════════════════
  movementMeta: {
    // 允许的最大息数（1/3/5/7/9）
    maxBreaths: { type: Number, min: 1, max: 9, default: 1 },
    // 实际消耗的息数
    breathCount: { type: Number, min: 1, max: 9, default: 1 },
    // 出发场景与目标场景
    startScene: { type: String, default: '' },
    endScene: { type: String, default: '' },
    // 移动路径的整体场域卦
    pathHexagram: { type: String, default: '' },
    // 是否为凝缩态（1息）
    isCondensed: { type: Boolean, default: false },
    // 是否因达到 maxBreaths 被强制截断
    isIncomplete: { type: Boolean, default: false },
    // 同行参与者（玩家 + NPC）
    participants: [{ type: String }],
    // 每息叙事段落
    segments: [{
      // 叙事相位——词表权威 = constants/beadExpansion.js MOVEMENT_PHASES（《移动辰珠设计定稿 v1.0》）
      phase: {
        type: String,
        enum: [...MOVEMENT_PHASES],
        default: MOVEMENT_PHASE.JOURNEY
      },
      // AI 输出的叙事文本
      text: { type: String, default: '' },
      // ═══════════════════════════════════════════════════════════════════════
      // ★C1（MASTER-20261019-MOVEFLOW-QMZ §四 C1-5）：可归属（谁在说）
      //
      // 做了什么：给每息补"段级发言人"三格 + 息内多段 `parts`。
      // 为什么必须**先声明**：`movementMeta` 是 mongoose **严格子 schema**，
      //   未声明的子键会被 **strict 静默剥掉**（③-strict 剥皮家族）——写进内存看得见、
      //   落库读回就没了（本仓已因这一条栽过多次）。⇒ 形状先行，再写数据。
      // 为什么三格类型这么选：
      //   · `speakerId` = String（`Character._id` 实测就是 String，见 movementNarrative ④；
      //     用 ObjectId 会让"按 id 查人"多一次转换，且与全仓 id 口径不一致）；
      //   · `speakerName` = String，**默认空串**（不是 `旁白`）：旧珠没有这一格时
      //     读回是空 ⇒ 由消费端按"旁白"兜底（不把"没记"伪装成"确实是旁白"）；
      //     新珠由写入口**显式**写 `旁白`/角色名（见 `_buildBreath`）；
      //   · `emotion` = String，**默认空串**：本批的提示词没有要求情绪标注，
      //     空 = "没有这个信息"，不是"中性"（编一个情绪比空更坏）。
      // ★只加字段，不改既有字段语义（`phase/text/breathIndex/semanticTag/yaoTrigger` 一个字未动）。
      // ★INV-3/T1（TD-20261023-INV-TURN）：旁白 = **null**，禁止空串冒充。
      //   ★只改 default，不回填历史：旧珠里已落库的 `''` 照留（读侧按"历史空串"理解，见 T1 回执）。
      speakerId: { type: String, default: null },
      speakerName: { type: String, default: '' },
      emotion: { type: String, default: '' },
      // 本息内的**全部**可归属段：台词与旁白按模型输出顺序各占一段。
      //   ★为什么用嵌套数组而不是"一句话一息"：`movementMeta.segments[]` 是"一息一格"
      //     的既有语义（息序/`breath_count`/奇数息安检都锚在它上面）——把台词拆成独立息
      //     会改息律；而一息里确实可能既有旁白又有一句台词，段级单值装不下。
      //   `_id: false`：这是"账里的一格"，不是实体（本仓先例见 `originYaoChange`）。
      //   ★`text` 是各 part 的 `\n` 拼接（既有 `flesh = segments[].text.join('\n')` 口径不变）。
      parts: {
        type: [{
          _id: false,
          // ★INV-3/T1：与段级同口径——旁白 = null，禁止空串冒充（只改 default，不回填历史）。
          speakerId: { type: String, default: null },
          speakerName: { type: String, default: '' },
          emotion: { type: String, default: '' },
          text: { type: String, default: '' }
        }],
        default: []
      },
      // 息序号（1-based）
      breathIndex: { type: Number, min: 1, max: 9, default: 1 },
      // 语义标签（受控枚举）
      semanticTag: {
        type: String,
        enum: ['move', 'bond', 'combat', 'explore', 'intimate', 'tension', ''],
        default: ''
      },
      // 爻变触发记录
      yaoTrigger: {
        triggered: { type: Boolean, default: false },
        yaoPosition: { type: String, default: '' },
        preState: { type: String, default: '' },
        postState: { type: String, default: '' }
      },
      // 标签置信度（预留）
      tagConfidence: { type: Number, min: 0, max: 1, default: 0 }
    }],
    // 渐近收束 Prompt 历史（P2-1 新增）
    promptHistory: [{
      breathIndex: { type: Number, min: 1, max: 9 },
      prompt: { type: String, default: '' },
      injectedAt: { type: Date, default: Date.now }
    }]
  }

}, {
  timestamps: true
});

// ═══ 核心查询索引 ═══

// 1. 皇极经世书时间轴主索引：游戏 + 存档 + 层级 + 完整九层级时间坐标
chronicleV2Schema.index({
  gameId: 1,
  saveId: 1,
  layer: 1,
  layerType: 1,
  'spacetime.origin': -1,
  'spacetime.epoch': -1,
  'spacetime.cycle': -1,
  'spacetime.era': -1,
  'spacetime.year': -1,
  'spacetime.month': -1,
  'spacetime.day': -1,
  'spacetime.hour': -1,
  'spacetime.moment': -1
});

// 2. 多视角查询：游戏 + 存档 + 时间线所有者 + 层级
chronicleV2Schema.index({
  gameId: 1,
  saveId: 1,
  ownerType: 1,
  ownerId: 1,
  layer: 1,
  layerType: 1,
  'spacetime.year': -1,
  'spacetime.month': -1,
  'spacetime.day': -1
});

// 3. 高光时刻查询
chronicleV2Schema.index({
  gameId: 1,
  saveId: 1,
  'experienceMeta.isCoreMoment': 1,
  'spacetime.year': -1
});

// 4. 凝练来源查询（用于反向溯源）
chronicleV2Schema.index({ condensedFrom: 1 });
chronicleV2Schema.index({ condensedTo: 1 });
// ★TD-20261030-RELATION-B M5（additive·不改既有索引）：关系珠召回索引
//   ★Lead 补刀（2026-10-30）：原提交把这行写进注释（字面 `\n`）⇒ **新索引未建、且 `condensedFrom` 索引被删**；
//     现恢复既有两条 + 新增本条（additive 语义 = 只增不删）。
chronicleV2Schema.index({ saveId: 1, eventType: 1, ownerType: 1, ownerId: 1, createdAt: -1 });

// 5. 场景历史查询（保留 V1 兼容性）
chronicleV2Schema.index({
  gameId: 1,
  saveId: 1,
  'spacetime.sceneId': 1,
  'spacetime.year': -1,
  'spacetime.month': -1
});

// 6. 皇极经世书高层级预留索引
chronicleV2Schema.index({
  gameId: 1,
  saveId: 1,
  'spacetime.origin': 1,
  'spacetime.epoch': 1,
  'spacetime.cycle': 1,
  'spacetime.era': 1
});

// 7. 角色 + 爻位查询
chronicleV2Schema.index({ 'characterAnchor.characterId': 1, 'yaoAnchor.position': 1 });

// 8. 观测者查询
chronicleV2Schema.index({ 'encounter.observerId': 1 });
chronicleV2Schema.index({ participants: 1 });

// 9. 象标签辅助索引（混合检索）
chronicleV2Schema.index({
  'characterAnchor.characterId': 1,
  'auraField.auraSignature.temperature': 1,
  'auraField.auraSignature.space': 1,
  'spacetime.year': -1
});

// 10. Schema 版本查询（用于区分新旧珠子）
chronicleV2Schema.index({ schemaVersion: 1 });

// 12. yaoProfile.hexagram 索引（xiangResonance 象数共振召回用，v3.0 P0）
chronicleV2Schema.index({
  gameId: 1,
  saveId: 1,
  'yaoProfile.hexagram': 1
});

// 13. yaoProfile.wuxing.baseElement 索引（五行相生检索，v3.0 P1）
chronicleV2Schema.index({
  gameId: 1,
  saveId: 1,
  'yaoProfile.wuxing.baseElement': 1
});

// 14. beadManifest.aura.hexagram 索引（象数结构化检索，v3.0 P1）
chronicleV2Schema.index({
  gameId: 1,
  saveId: 1,
  'beadManifest.aura.hexagram': 1
});

// ═══════════════════════════════════════════════════════════
// 17~19. 天象字段索引（v1.0 新增，P0 级：必须先于数据写入建立）
// ═══════════════════════════════════════════════════════════

// 17. 天象主卦 + 天气代码索引（高频查询：按存档+主卦+天气过滤）
chronicleV2Schema.index({
  gameId: 1,
  saveId: 1,
  'celestial.composite.hexagram': 1,
  'celestial.layers.day.weatherCode': 1
});

// 18. 命星共振索引：支持按共振等级召回
chronicleV2Schema.index({
  gameId: 1,
  saveId: 1,
  'celestial.resonance.level': 1,
  'celestial.resonance.score': -1
});

// 19. 气场参数索引：支持范围查询（如「找出所有雨天且危险度>30的珠子」）
chronicleV2Schema.index({
  gameId: 1,
  saveId: 1,
  'celestial.qiField.danger': 1,
  'celestial.layers.day.weatherCode': 1
});

// 20. 应物召回索引（OBJ-CONS v1.0 新增）：按应物 + 层级 + 时间查询
chronicleV2Schema.index({
  gameId: 1, saveId: 1, ownerType: 1, ownerId: 1,
  layer: 1, 'spacetime.year': 1, 'spacetime.month': 1
});

// 21. 应物冷藏层索引（OBJ-CONS v1.0 新增）→ 【P2-CHORE-D】已确认 coldStorage 无查询使用，索引删除保留注释

// ★22. 请求级幂等索引（TD-20260916-MOVEMENT-TRUST S1）
//   语义同对话珠既有先例（`models/dialogue.js` 的 `{saveId, clientMessageId}` partial unique 索引）：
//   同一存档内同一个客户端请求 id **只能落一颗珠**。
//   ★★但**不能照抄 `sparse: true`** —— 实测（本机 mongod + galgame_test 探针）：
//     **复合 sparse 索引不排除"字段缺失"的文档**（只有**单字段** sparse 才排除）：
//       两颗都不带 `clientRequestId` 的珠 ⇒ `E11000 ... dup key: { saveId: "s", clientRequestId: null }`。
//     ⇒ 旧形态（不带 key）会被误伤，违 S1 判据③"无 key ⇒ 行为不变"。
//   ⇒ 改用 **partialFilterExpression**（只索引"该键确实是字符串"的文档）——实测：
//       无 key 的两颗可共存 ✓ · 同 key 第二颗被 DB 拒绝 ✓
//   （对话珠先例未暴露此坑：其 `clientMessageId` 在 790/936 颗上都有值，缺失面小。）
chronicleV2Schema.index(
  { saveId: 1, clientRequestId: 1 },
  { unique: true, partialFilterExpression: { clientRequestId: { $type: 'string' } } }
);

// ★23. 「带去向意向的已封对话珠」自解析索引（TD-20260916-MOVEMENT-TRUST §九-N29）
//   用途：`/api/movement/respond` 缺省自解析——按**游戏时间轴降序**取最近一颗。
//   形状 = **等值前缀**（saveId + eventType + phase）+ **排序后缀**（spacetime 八段降序）
//   ⇒ 让"取最近"由**索引序**提供，而不是内存 SORT。
//   ★证据（本机 galgame_test · `explain('queryPlanner')` 对照实测）：
//     无此索引 ⇒ winningPlan 阶段链 `["SORT","FETCH","IXSCAN"]`（内存排序）
//     有此索引 ⇒ `["LIMIT","FETCH","IXSCAN"]`（**无 SORT**）
//   （原 route 注释称"命中既有/新增索引"——那是**未回核的性能声明**；本索引即回核后的补正。）
//   ★部署形态（批三补修二轮 · P3 复核建议）：加 **`partialFilterExpression: { eventType: 'dialogue' }`**
//     —— 该索引只服务"折叠/封珠对话珠"（生产当前候选仅 12 颗），
//        让全库 30732 文档都进索引 = **无谓写放大**；partial 后只索引对话珠 ⇒ 写放大与体积同步下降。
//     （构建安全：**非 unique / 非 sparse** / 11 键复合 · 30732 文档 ⇒ 秒级·无碰撞风险）
chronicleV2Schema.index(
  {
    saveId: 1,
    eventType: 1,
    'vrc.dialogue_meta.phase': 1,
    'spacetime.origin': -1,
    'spacetime.epoch': -1,
    'spacetime.cycle': -1,
    'spacetime.era': -1,
    'spacetime.year': -1,
    'spacetime.month': -1,
    'spacetime.day': -1,
    'spacetime.hour': -1
  },
  {
    name: 'pendingDest_resolve_spacetime_desc',
    partialFilterExpression: { eventType: 'dialogue' }
  }
);

// ★20. 作者钦定「此事必传」partial 索引（TD-20260927-RENOWN N-2·§四-丙 第 9 段·★**硬前置**）
//   判据面源③ = `{saveId, renown:true}`：无此索引实测 **keysExamined/docsExamined = 10352**（0 命中·25ms/次）
//   ——玩家**每轮 prompt 白扫 10352 docs**（`saveId_1` 命中后 FETCH 再过滤 `renown`）。
//   · partial 后只索引 `renown:true` 的珠（生产库当前 **0 颗** ⇒ 索引体积≈0·写放大≈0）；
//   · 非 unique / 非 sparse ⇒ 构建安全（照 :1083 clientRequestId 与 :1100 pendingDest 两处 partial 先例）；
//   · `targetCharIds` 实测**无索引** ⇒ 源③ 只能"partial 先收窄 + 内存过滤"，索引是**前置条件不是优化**。
chronicleV2Schema.index(
  { saveId: 1, renown: 1 },
  { name: 'renown_save_partial', partialFilterExpression: { renown: true } }
);

// 生成唯一 entryId
chronicleV2Schema.pre('save', function(next) {
  if (!this.entryId) {
    this.entryId = 'chnv2_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
});

// ═══════════════════════════════════════════════════════════
//  Task-1.4: yaoProfile 统一结构模型补丁
// ═══════════════════════════════════════════════════════════

/**
 * 简化的深合并辅助函数（仅用于 yaoProfile）
 * source 覆盖 target，递归处理对象；
 * 对象数组（如 lines）逐项合并并补全长度的差异；
 * 原始值数组（如 yaoArray）source 有值时直接取 source。
 */
function _deepMergeYaoProfile(target, source) {
  if (source === null || source === undefined) return target;
  if (Array.isArray(source)) {
    if (source.length === 0) return target;
    if (!Array.isArray(target)) return source;
    // 对象数组：逐项合并，长度取较大者（补全缺失项）
    const isObjectArray = source.length > 0 && typeof source[0] === 'object' && source[0] !== null;
    if (isObjectArray) {
      const result = [];
      const maxLen = Math.max(target.length, source.length);
      for (let i = 0; i < maxLen; i++) {
        if (i < source.length && i < target.length) {
          result.push(_deepMergeYaoProfile(target[i], source[i]));
        } else if (i < source.length) {
          result.push(source[i]);
        } else {
          result.push(target[i]);
        }
      }
      return result;
    }
    // 原始值数组：source 有元素时直接取 source
    return source;
  }
  if (typeof source === 'object' && typeof target === 'object') {
    const result = { ...target };
    for (const key of Object.keys(source)) {
      if (source[key] !== undefined && source[key] !== null) {
        if (typeof source[key] === 'object' && !Array.isArray(source[key])) {
          result[key] = _deepMergeYaoProfile(target?.[key] || {}, source[key]);
        } else {
          result[key] = _deepMergeYaoProfile(target?.[key], source[key]);
        }
      }
    }
    return result;
  }
  return source !== undefined ? source : target;
}

/**
 * ownerType → contextHint 映射
 */
const _OWNER_TYPE_TO_CONTEXT_HINT = {
  'character': 'character',
  // TD-PLAYERGUARD2 P2-1（2026-09-12）：玩家角色的过去与 NPC 同构 ⇒ contextHint 同落 'character'
  //   （与 `'player'` 同口径——`'player'` 是 userId 维度的玩家行为时间线，本值是其"角色维度"的正身）
  'playerCharacter': 'character',
  'scene': 'scene',
  'object': 'object',
  'world': 'world',
  'faction': 'faction',
  'player': 'character'
};

/**
 * yaoProfile 完整默认值（与 Schema default 保持一致）
 */
function _getYaoProfileDefaults() {
  return {
    hexagram: '',
    yaoArray: [0, 0, 0, 0, 0, 0],
    yaoOffsets: [],
    trajectory: [],
    wuxing: {
      // I1 canonical 卦宫五行；baseElement 是 legacy（旧义=上卦/空）。
      palaceElement: '',
      baseElement: '',
      lines: Array.from({ length: 6 }, (_, i) => ({
        lineIndex: i,
        element: '',
        strengthLevel: 'neutral',
        monthBaseline: 0.0,
        dayBaseline: 0.0,
        celestialOverride: false,
        celestialModifier: ''
      }))
    },
    nayia: {
      mapId: '',
      lines: Array.from({ length: 6 }, (_, i) => ({
        lineIndex: i,
        stemBranch: '',
        relationType: '',
        isHost: false,
        isGuest: false
      }))
    },
    contextHint: 'generic',
    prophecyHint: '',
    karmicWeight: 0,
    birthSnapshot: null
  };
}

/**
 * pre('init')：旧数据读取时自动补全缺失字段
 * 触发时机：MongoDB 原始文档 → Mongoose Document 转换前
 * 
 * ⚠️ DENUM-2026-0714 方案 A 修改：
 * 不再对空 yaoProfile 无脑填充空默认值（hexagram: ''），
 * 因为空默认值会短路 chronicleService._buildBead 的防御性兜底，
 * 导致旧数据珠子 hexagram 永远为空，前端观测台显示"无卦"。
 * 改为：
 * 1. 完全缺失 → 设为 null（让后续服务层或 _buildBead 兜底重建）
 * 2. 存在但 hexagram 为空 → 标记 _needsRebuild（让后续逻辑识别并重建）
 * 3. 存在且 hexagram 有效 → 补全缺失的子字段（wuxing/nayia/trajectory/contextHint）
 */
chronicleV2Schema.pre('init', function(data) {
  // 1. 完全缺失：不填充空默认值，设为 null 触发服务层重建
  if (!data.yaoProfile) {
    data.yaoProfile = null;
    return;
  }

  // 2. hexagram 为空 → 标记需要重建，保留其余字段结构
  const yp = data.yaoProfile;
  if (!yp || !yp.hexagram || yp.hexagram === '') {
    data.yaoProfile._needsRebuild = true;
    return;
  }

  // 3. 有效 hexagram → 补全缺失子字段（不覆盖已有值）
  // 3.1 wuxing.lines 缺失补全
  if (!yp.wuxing || !yp.wuxing.lines || yp.wuxing.lines.length === 0) {
    yp.wuxing = {
      baseElement: yp.wuxing?.baseElement || '',
      palaceElement: yp.wuxing?.palaceElement || '',
      lines: _getYaoProfileDefaults().wuxing.lines
    };
  }

  // 3.2 nayia.lines 缺失补全
  if (!yp.nayia || !yp.nayia.lines || yp.nayia.lines.length === 0) {
    yp.nayia = {
      mapId: yp.nayia?.mapId || '',
      lines: _getYaoProfileDefaults().nayia.lines
    };
  }

  // 3.3 trajectory 缺失补全
  if (!yp.trajectory) {
    yp.trajectory = [];
  }

  // 3.4 contextHint 推断补全（generic 时按 ownerType 推断）
  if (!yp.contextHint || yp.contextHint === 'generic') {
    yp.contextHint = _OWNER_TYPE_TO_CONTEXT_HINT[data.ownerType] || 'generic';
  }

  // 3.5 旧字段名迁移：offsetHistory → trajectory
  if (yp.offsetHistory !== undefined && yp.trajectory !== undefined && yp.trajectory.length === 0) {
    yp.trajectory = Array.isArray(yp.offsetHistory) ? yp.offsetHistory : [];
    delete yp.offsetHistory;
  }
});

/**
 * 实例方法：确保 yaoProfile 结构完整（Task-1.4 新增）
 * 用途：写入前显式调用，或运行时动态补全
 */
chronicleV2Schema.methods.ensureYaoProfile = function() {
  const defaults = _getYaoProfileDefaults();
  // 将 Mongoose 子文档转换为纯 POJO，避免 Object.keys() 遍历内部属性
  const current = this.get('yaoProfile');
  const raw = current ? JSON.parse(JSON.stringify(current)) : {};
  this.yaoProfile = _deepMergeYaoProfile(defaults, raw);
  return this.yaoProfile;
};

/**
 * 皇极经世书层级映射常量（**类型名 → 层号**）
 * ★TD-20260930-D8TAIL（2026-09-30 · 义① 面的"名→号"收敛）：本表原为**手写 9 键**，
 *   与权威派生表 `config/time-hierarchy.js` 的 `LAYER_NUM_BY_TYPE` **逐键同值**（9/9·我实取对拍；
 *   ★唯一差别是**键序**——本表原为 8→0 倒序，权威表为 `Object.keys` 序，按名取值处**无感**）。
 *   ⇒ 改为**接权威派生表**（判例㉑ 单入口）：本仓"名→号"的**手写副本归零**。
 *   ★本仓同族另两处：`services/chronicleQueryEngineV2.js` 的 `static LAYER_MAP`（**零引用死静态·本批已删**）
 *     与遗档断言 `tests/test-chronicle-v2-unit.js`（**非 jest 面·本批只改其"旧名"字样**）。
 *   ★本名（`LAYER_TYPES`）**保留**：有真消费面 `services/chronicleService.js:58 getLayer()`
 *     ⇒ 与 `LAYER_TYPE_BY_NUM` 的改名不同，**改名会动消费面与遗档 mock**，故本批只做"接权威"。
 *   权威声明 = `docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1`。
 */
// ★TD-20261001-D8SWEEP（2026-10-01）：★**本名是「别名·非权威」，不是"名→号的第二份表"**——
//   右值是权威派生表 `config/time-hierarchy.js` 的 `LAYER_NUM_BY_TYPE` **同一个对象**（引用，不是抄本）
//   ⇒ **两份表之间不可能漂移**（改权威 = 改这里）。★**判"留名"的理由**（不是没查）：
//     ① 有**真消费面** `services/chronicleService.js:58 getLayer()`（活代码，逐字 grep 唯一）；
//     ② 另有 **3 个遗档 mock** 注入本名（`tests/test-scene-chronicleService-unit.js:132` ·
//        `test-scene-condenserQueue-unit.js:170` · `test-scene-consolidationEngine-unit.js:117`）；
//     ③ 删它 = 改活消费面 + 动 mock 面 = **契约变更**（须另批），且"零漂移"这层收益本已达成。
//   ★登记 = `docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1`（本批新增的一行）。
chronicleV2Schema.statics.LAYER_TYPES = LAYER_NUM_BY_TYPE;

/**
 * 获取层级数字到层级类型映射
 * ★D-8 义①：原名 `LAYER_NAMES`（一名三形的病根之一）已撤；值 9/9 与 D-8 前逐键同值，
 *   只是改为**接权威派生表**（`config/time-hierarchy.js` 的 `LAYER_TYPE_BY_NUM`·判例㉑ 单入口）。
 *   同名者只许出现在权威表上（`TIME_HIERARCHY.LAYER_NAMES` = 英文名 → 中文单字）。
 *   消费方 `services/chronicleService.js:69 getLayerType()` 的同辈改名见该处。
 */
chronicleV2Schema.statics.LAYER_TYPE_BY_NUM = LAYER_TYPE_BY_NUM;

module.exports = mongoose.model('ChronicleV2', chronicleV2Schema, 'chronicle-v2');
