const mongoose = require('mongoose');

// 子Schema已拆分到 schemas/ 目录（P1-16）
const { CelestialSchema } = require('./schemas/celestial');
const { MingPanSchema } = require('./schemas/bazi');
// M-1（TD-20260918-BATCHM·2026-09-18）：修为 sub-schema 与 UserCharacter **同源**（判例㉑单一出口）
const { CultivationSchema } = require('./schemas/cultivation');
// N-1/N-2/N-3（TD-20260918-BATCHN·2026-09-18）：观法协议 / 关系标签 / 枚举标量 与 UserCharacter **同源**
const {
  observationProtocolFields, defaultObservationProtocol
} = require('./schemas/observation-protocol');
const { RelationshipTagSchema } = require('./schemas/relationship-tag');
const { GENDER_FIELD, FACTION_ROLE_FIELD } = require('./schemas/shared-fields');
const { EIGHT_TRIGRAMS } = require('../constants/trigram-core');
const {
  buildCharacterPromptCard,
  buildHexagramPromptCard,
  buildObservationPromptCard
} = require('../services/dialoguePromptBuilder');
const normalizeCharacterData = require('../utils/normalizeCharacterData');

// ========== Character Card V2.0 Schema ==========
// 统一使用V2格式，完全替代V1
const characterSchemaDefinition = {
  _id: { type: String },
  // ===== 基础信息 =====
  name: {
    type: String,
    required: true
  },
  
  // 【P2-CHORE-F】角色唯一标识（与 _id 解耦，支持外部系统映射）
  characterId: {
    type: String,
    required: true,
    index: true
  },

  // ===== TD-FACTION-P0-4（2026-08-19）：势力引用字段 =====
  // 字符串势力（core.worldConnection.faction）保留回退——双写兼容铁律（只增不删）。
  // 读取统一走 FactionLeaderService.getCharacterFaction（entity 优先 → legacy 字符串回退 → rogue 散修）
  factionId: { type: String, default: null, index: true },   // Faction 实体 _id（散修=null 显式合法态）
  factionRole: { ...FACTION_ROLE_FIELD },                     // 势力身份三态（N-3：基座常量）
  // 无 default——未迁移存量角色保持 undefined（enum 校验跳过 undefined；读取层按 legacy 回退解释）
  // TD-FACTIONREL-RANK（势力谱系·称号体系·身份层）：谱系称号名（宗主/大弟子·对应 Faction.memberRoles[].name·用名非ID）
  // 身份层组织坐标——与潜龙珠关系（过去态·经历凝练）互补独立·界不混
  factionTitle: { type: String, default: '' },

  // ===== 视觉配置 =====
  visual: {
    avatar: { type: String, default: '' },
    cover: { type: String, default: '' },
    color: { type: String, default: '#8a6d3b' },
    emotionCGs: {
      calm: { type: String, default: '' },
      happy: { type: String, default: '' },
      angry: { type: String, default: '' },
      sad: { type: String, default: '' },
      shy: { type: String, default: '' },
      surprise: { type: String, default: '' },
      serious: { type: String, default: '' },
      hurt: { type: String, default: '' }
    },
    // AIVOICE · 声音身份子块（AV-4·声音=身份的可感知外壳·三层载体·P0 先存模板层）
    // voiceId=厂商预置/克隆音色 id（MiMo: 冰糖/茉莉/苏打/白桦/…）；voiceDesign=文本描述音色（预留 P1 voicedesign）
    voice: {
      provider: { type: String, default: 'mimo' },
      voiceId: { type: String, default: '' },
      voiceDesign: { type: String, default: '' }
    }
  },
  
  // ===== 核心设定 =====
  core: {
    description: { type: String, default: '' },
    personality: { type: String, default: '' },
    scenario: { type: String, default: '' },
    firstMessage: { type: String, default: '' },
    worldConnection: {
      faction: { type: String, default: '' },
      location: { type: String, default: '' },
      rank: {           // 【B2-2新增】势力等级，支持心跳源检测首领迁移
        type: String,
        // GW-D2 定音（2026-08-17）：补 core_disciple——NPCImportanceEvaluator 判定名单
        // （leader/elder/core_disciple）与生产库数据（林婉/轩辕霓裳/银蕊=core_disciple）已使用该值，
        // Schema enum 缺失导致同步/校验失败。契约对齐：Schema = Evaluator = migrate 脚本 = 会典。
        enum: ['leader', 'elder', 'core_disciple', 'member', 'exile', 'outsider'],
        default: 'outsider'
      },
      // 【GW-20260817-010 B方案】重要性等级（作者显式标记，2026-08-17 雷定音施工）
      // ============================================================
      // 语义：角色在叙事网络中的重要性等级，驱动三处消费：
      //   1. 凝练队列级别（55号会典 §2.3）：core→hot / important→warm / background→cold
      //   2. 凝练轨道（55号会典 §4.3 RULE轨）：background→RULE（零AI模板凝练）/ core+important→AI
      //   3. 演化优先级（NPCImportanceEvaluator）：core 常驻演化 / important 按需 / background 不演化
      // 枚举：
      //   core        — 核心角色（主角/关键剧情锚），天天凝练、最高优先级
      //   important   — 重要角色（有戏份的配角），批量凝练
      //   background  — 背景角色（路人），RULE 轨零 AI 或低频凝练
      //   auto        — 未显式标记，由 NPCImportanceEvaluator 按 rank/关系深度 推导（默认）
      // ============================================================
      // 【扩展接口·NPC晋升链路】（2026-08-17 预留，未实现）
      //   importance 与 rank 是两维：rank 是势力内职位（晋升：member→core_disciple→elder→leader），
      //   importance 是叙事地位（背景→重要→核心）。NPC 晋升链路（未来）：
      //   - 势力晋升（rank 提升）→ importance 联动提升（如 member 晋升 elder 时 auto 推导升档）
      //   - 关系深化（与玩家产生 dialogue/relationship 珠）→ importance 自动提升（auto 推导）
      //   - 作者显式标记优先于 auto 推导（写死则不随晋升变）
      // 【扩展接口·A方案合成】（GW-20260817-010，未来实施）
      //   NPCImportanceEvaluator 升级为返回三级等级时，auto 值由合成逻辑填充：
      //   importance = f(rank, importance分数, 关系深度, 剧情地位) —— 本字段是合成的落点/作者覆盖点
      // ============================================================
      importance: {
        type: String,
        enum: ['core', 'important', 'background', 'auto'],
        default: 'auto',
        description: '重要性等级（core/important/background/auto）——驱动凝练队列/轨道/演化优先级；auto=由 NPCImportanceEvaluator 推导'
      }
    }
  },
  
  // ===== 激活机制 =====
  // ★★2026-11-17（TD-GUHUANGNI·雷定音追问「加个备注防后惑」）：**`activation.enabled` 不是"角色是否参与演化"**。
  //   · 它 = **世界书/关键词激活**开关（配合 `keys`/`priority`：词条命中才把这个角色带进上下文）；
  //   · 「**未激活 / 背景角色 / 不参与演化**」的工程表达在**别处**：
  //       ① `core.worldConnection.importance = 'background'`（`NPCImportanceEvaluator.getImportantNPCs` 直接跳过 ⇒ 不进化队列；
  //          凝练走 cold / RULE 轨·零 AI）；
  //       ② **不为他排 `characterschedules`**（在场算法只遍历有日程者 ⇒ "静默缺席"）。
  //   ⇒ 见 `会典 68`（背景角色）与 `docs/世录/施工令/TD-DRAFT-20261117-GUHUANGNI`（古荒逆=背景角色判例）。
  //   ★另注：本文件里另有两处同名 `enabled`（顶层 `enabled` / `schedule.enabled` / `behaviorTree.enabled`），语义各不相同，
  //     读代码时**按字段路径判**，不要按名字猜。
  activation: {
    keys: { type: [String], default: [] },
    priority: { type: Number, default: 100 },
    enabled: { type: Boolean, default: true }
  },
  
  // ===== 示例对话 =====
  examples: {
    style: { type: String, default: '' },
    dialogues: [{
      user: { type: String, default: '' },
      character: { type: String, default: '' },
      annotation: { type: String, default: '' }
    }]
  },
  
  // ===== 专属世界书 =====
  lorebook: {
    entries: [{
      name: { type: String, required: true },
      keys: { type: [String], default: [] },
      content: { type: String, required: true },
      priority: { type: Number, default: 100 },
      enabled: { type: Boolean, default: true }
    }],
    linkMode: { type: String, default: 'MANUAL', enum: ['MANUAL', 'SUGGESTED', 'AUTO', 'DISABLED'] },
    linkedEntryIds: [{ type: String, ref: 'Worldbook' }]
  },
  
  // ===== 深度注入配置（★V1/SillyTavern 兼容字段·2026-11-12 乙案留痕）=====
  // 原意：characterNote=按 depth/frequency 把角色备注塞进 prompt；postHistory=历史后置指令。
  // 现状：Prompt/服务层**零读者**；仅存储/编辑/合并/卡导入导出使用 ⇒ 叙事死键，但**勿删**（保导入兼容）。
  injection: {
    characterNote: {
      content: { type: String, default: '' },
      depth: { type: Number, default: 0 },
      frequency: { type: Number, default: 1 },
      role: { type: String, default: 'system', enum: ['system', 'user', 'assistant'] }
    },
    postHistory: {
      content: { type: String, default: '' },
      enabled: { type: Boolean, default: false }
    }
  },
  
  // ===== 先天相核（卦象核心字段）=====
  congenital: {
    hexagram: {
      name: { type: String, default: '' },
      symbol: { type: String, default: '' },
      primordialNumber: { type: Number, default: 0 },
      shaoYongPosition: { type: String, default: '' },
      upperTrigram: { type: String, default: '' },
      lowerTrigram: { type: String, default: '' }
    },
    hexagramText: {
      original: { type: String, default: '' },
      translation: { type: String, default: '' },
      qiAnchor: { type: String, default: '' },
      xinAnchor: { type: String, default: '' },
      xingAnchor: { type: String, default: '' }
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
      celestial: { type: CelestialSchema, default: () => ({}) },
      geographic: { type: String, default: '' }
    },
    // ★#70（2026-11-13）：派生五行旺衰必须进 Schema，否则 PUT 的 findByIdAndUpdate
    //   会把库内既有 fiveElements 静默剥掉（pre('save') 推导不跑）。用嵌套路径（非子文档）
    //   ⇒ 不生成 `_id`、缺省不写空壳；新字段仍由 pre-save 推导。
    fiveElements: {
      metal: { type: Number },
      wood: { type: Number },
      water: { type: Number },
      fire: { type: Number },
      earth: { type: Number }
    }
  },

  // ===== 观法参数（自动推导 + 作者校准）=====
  // N-1：基座工厂（nested 拓扑一字不动）
  // ★外层**不加** `default: () => ({})`——mongoose 8.22.1 实测**拒绝**（把 `default` 当成嵌套子路径：
  //   `Invalid schema configuration: Default is not a valid type at path observationProtocol.default`）；
  //   而 nested 子键自带 default ⇒ 空构造/`toObject()` 仍**逐字同**今日（见 N-1 探针记录）。
  observationProtocol: observationProtocolFields(),

  // ===== 后天形相（玩家进入后演化）=====
  // ⚠️ DEPRECATED (2026-05-17): 后天变爻已迁移到 UserSave.data.characterStates[characterId].acquiredHexagram
  // 保留字段以确保向后兼容。API 层优先返回存档级值，此字段作为回退。
  // Phase 5 完成后将移除。
  acquired: {
    currentHexagram: { type: String, default: '' },
    yaoOffsets: { type: mongoose.Schema.Types.Mixed, default: {} },
    trajectory: [{
      timestamp: { type: Date, default: Date.now },
      fromYao: { type: String, default: '' },
      toYao: { type: String, default: '' },
      trigger: { type: String, default: '' }
    }],
    detailLevel: {
      type: { type: String, default: 'full', enum: ['full', 'medium', 'minimal'] },
      description: { type: String, default: '' },
      tokens: { type: Number, default: 0 }
    }
  },

  // ===== 关系与情感 =====
  relationship: {
    favor: { type: Number, default: 50, min: 0, max: 100 },
    trust: { type: Number, default: 50, min: 0, max: 100 },
    mood: { type: String, default: '平静' }
  },

  // ===== 潜龙珠关系标签索引（TD-QIANLONG-A V2·2026-08-31）=====
  // 定音②：数组承载 detail·一人多身份多条目（李长风=师弟/祖师并存）；查询层派生对象映射视图
  // detail 必填（告诉 AI「她们之间到底什么关系」）；yaobianBeadId=标签→爻变珠展开态（DATA-20260831 §四）
  // 与 relationship {favor,trust,mood}（玩家关系数值·现役零触碰）语义分行：此=NPC↔NPC 结构面
  relationshipTags: { type: [RelationshipTagSchema] },   // N-2：基座实例（★无 _id:false·★无 default）
  
  // ===== 元数据 =====
  meta: {
    description: { type: String, default: '' },
    tags: { type: [String], default: [] },
    creator: { type: String, default: '' },
    version: { type: String, default: '2.0.0' },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
  },
  
  // ===== 游戏关联 =====
  gameId: {
    type: String,
    default: null
  },
  
  // ===== 模板初始值（新存档重置用） =====
  initialState: {
    favor: { type: Number, default: 50, min: 0, max: 100 },
    trust: { type: Number, default: 50, min: 0, max: 100 },
    mood: { type: String, default: '平静' }
  },
  
  // ===== 兼容字段（供前端旧组件直接读取） =====
  // ★V1 早期残留（2026-11-12 乙案留痕）：favor/trust 去数值化宪章后已退役，
  //   叙事不再消费；保留仅为旧存档/旧组件读取兼容，保存时必须保旧值（见编辑器 existingFavor/Trust）。
  prompt: {
    type: String,
    default: ''
  },
  favor: {
    type: Number,
    default: 50,
    min: 0,
    max: 100
  },
  trust: {
    type: Number,
    default: 50,
    min: 0,
    max: 100
  },
  mood: {
    type: String,
    default: '平静'
  },
  color: {
    type: String,
    default: '#8a6d3b'
  },
  image: {
    type: String,
    default: ''
  },
  enabled: {
    type: Boolean,
    default: true
  },
  keys: {
    type: [String],
    default: []
  },
  priority: {
    type: Number,
    default: 100
  },
  
  // ========== 角色日程系统（预留 · Phase X）==========
  // 说明：角色日程定义了角色在一天12个时辰中的行为模式。
  // 每个时辰角色可能处于：修炼/巡逻/休息/社交/移动 等状态。
  // 后续工程将基于此实现：NPC 自主行为、场景动态人口、事件触发等。
  schedule: {
    enabled: { type: Boolean, default: false },  // 是否启用日程系统
    entries: [{                                    // 时辰级日程条目
      hour: { type: Number, min: 0, max: 11 },   // 时辰索引 (0=子, 11=亥)
      activity: { type: String, default: '' },   // 活动类型：cultivate/patrol/rest/social/travel/work/idle
      location: { type: String, default: '' },   // 目标场景 sceneId
      priority: { type: Number, default: 5 },    // 优先级 1-10，高优先级可打断低优先级
      conditions: [{                             // 触发条件（预留）
        type: { type: String },                  // 条件类型：weather/season/faction/event
        value: String,
        operator: { type: String, enum: ['eq', 'ne', 'gt', 'lt', 'in'], default: 'eq' }
      }],
      dialogueTemplate: { type: String, default: '' }  // 该时辰下的对话基调模板
    }],
    defaultActivity: { type: String, default: 'idle' },  // 无日程时的默认活动
    lastUpdated: Date
  },

  // ========== 行为树（预留 · Phase X）==========
  // 说明：行为树定义了角色在特定情境下的决策逻辑。
  // 这是一个轻量级行为树描述结构，用于后续实现 NPC 的自主决策。
  // 注意：这不是运行时行为树引擎，而是角色的"行为倾向描述"，
  // 供 AI 在生成对话和行为时参考。
  behaviorTree: {
    enabled: { type: Boolean, default: false },
    rootNode: {
      type: { type: String, enum: ['selector', 'sequence', 'parallel'], default: 'selector' },
      children: [{
        nodeId: String,
        type: { type: String, enum: ['condition', 'action', 'selector', 'sequence'] },
        // 条件节点
        condition: {
          subject: String,      // 条件主体：player/self/scene/time/weather
          predicate: String,    // 条件谓词：near/far/known/unknown/strong/weak
          object: String        // 条件对象
        },
        // 行动节点
        action: {
          type: { type: String, enum: ['dialogue', 'move', 'emote', 'wait', 'react'] },
          params: { type: Map, of: String }  // 行动参数
        },
        // 嵌套子节点（用于 selector/sequence）
        children: [mongoose.Schema.Types.Mixed]
      }]
    },
    variables: { type: Map, of: mongoose.Schema.Types.Mixed },  // 行为树运行时变量（预留）
    lastUpdated: Date
  },

  // ========== 当前状态（运行时 · 由系统维护）==========
  // 说明：记录角色当前的实时状态，供日程系统和行为树读取。
  // 这部分字段由后端运行时自动更新，不供作者直接编辑。
  runtimeState: {
    currentActivity: { type: String, default: 'idle' },     // 当前活动
    currentLocation: { type: String, default: '' },         // 当前场景 sceneId
    currentHour: { type: Number, default: 0 },              // 当前所在时辰
    nextScheduledAction: { type: String, default: '' },     // 下一个计划动作
    isBusy: { type: Boolean, default: false },              // 是否忙碌（不可打断）
    lastActionTime: Date                                    // 最后动作时间
  },

  // ===== 性别 =====
  gender: { ...GENDER_FIELD },   // N-3：基座常量（enum 与 default:'unknown' 逐字同）

  // ===== 修为（独立字段，驱动未来劫数外挂） =====
  // M-1（TD-20260918-BATCHM·2026-09-18）：与 UserCharacter 同源 ⇒ 单一 sub-schema（判例㉑）。
  //   ★原内联 `realm` 封闭枚举（**已随 M-1 移出基座**）——基座 realm 是**玩家壳自由文本**；
  //     封闭枚举改在 **NPC 写口**校验（`routes/characters.js` 命盘端点的 `NPC_REALM_ENUM.includes`）。
  //   `default: () => ({})` 保留"`new Character({})` 即有对象壳 + realm='凡人'"的既有行为
  //   （`Character.pre('save')` 自动排盘钩依赖 `this.cultivation?.realm` 恒可取到默认值）。
  cultivation: { type: CultivationSchema, default: () => ({}) },

  // ===== 先天八字命盘 =====
  // 由 baziEngine.deriveMingPan() 自动生成，存储完整命盘结构
  // birthTime → 触发排盘；无 birthTime → mingPan 保持 null（显示"未设定"）
  mingPan: {
    type: MingPanSchema,
    default: null
  },

  // ===== 向后兼容字段（只读） =====
  _legacy: {
    appearance: { type: String, default: '' },
    personality: { type: String, default: '' },
    physique: { type: String, default: '' },
    background: { type: String, default: '' },
    special: { type: String, default: '' },
    prompt: { type: String, default: '' },
    image: { type: String, default: '' },
    imageFit: { type: String, default: 'cover' },
    color: { type: String, default: '#999999' },
    keys: { type: [String], default: [] },
    priority: { type: Number, default: 100 },
    enabled: { type: Boolean, default: true }
  },

  // ===== 治理层元字段 =====
  // 由 worldDataManager.stampVersion() 写入（66 号世界数据治理层 Phase 2）
  // 记录当前数据对齐的 Schema Registry 版本
  _schemaVersion: { type: Number, default: null }
};

// ========== 实例方法定义 ==========
const instanceMethods = {
  // Phase 3: 实例方法改为薄封装，逻辑集中到 dialoguePromptBuilder
  buildPrompt() {
    return buildCharacterPromptCard(this);
  },

  buildPromptCard(options) {
    return buildCharacterPromptCard(this, options);
  },

  buildHexagramPrompt(detailLevel = 'full') {
    return buildHexagramPromptCard(this, detailLevel);
  },

  buildObservationPrompt() {
    return buildObservationPromptCard(this);
  },

  getActiveLorebook(context = {}) {
    const { text, location } = context;
    const entries = [];
    const checkText = (text || '') + ' ' + (location || '');
    
    this.lorebook?.entries?.forEach(entry => {
      if (!entry.enabled) return;
      const isMatch = entry.keys.some(key => key && checkText.toLowerCase().includes(key.toLowerCase()));
      if (isMatch) entries.push(entry);
    });
    
    return entries.sort((a, b) => (b.priority || 100) - (a.priority || 100));
  },

  toSillyTavern() {
    return {
      name: this.name,
      description: this.core?.description,
      personality: this.core?.personality,
      scenario: this.core?.scenario,
      first_mes: this.core?.firstMessage,
      mes_example: this.examples?.dialogues?.map(d => `<START>\n{{user}}: ${d.user}\n{{char}}: ${d.character}`).join('\n'),
      creatorcomment: this.injection?.characterNote?.content,
      tags: this.meta?.tags,
      creator: this.meta?.creator,
      character_version: this.meta?.version
    };
  },

  // ═══ 命星系统实例方法（Agent-F）═══

  getCelestialName() {
    return this.congenital?.objectAnchors?.celestial?.star?.name || '北斗第七星·摇光';
  },

  async updateJupiterEffect(position, effect) {
    const celestial = this.congenital?.objectAnchors?.celestial;
    if (!celestial) throw new Error('命星系统未初始化');
    if (!celestial.jupiter) celestial.jupiter = {};
    celestial.jupiter.currentPosition = position;
    celestial.jupiter.effect = effect;
    return this.save();
  },

  calculateResonance(temporalContext = {}) {
    const celestial = this.congenital?.objectAnchors?.celestial;
    if (!celestial || !celestial.resonance) {
      return { year: 0, month: 0, day: 0, hour: 0, total: 0 };
    }
    const { resonance, star } = celestial;
    const result = { year: 0, month: 0, day: 0, hour: 0, total: 0 };
    const dimensions = ['year', 'month', 'day', 'hour'];
    dimensions.forEach(dim => {
      const dimConfig = resonance[dim];
      if (!dimConfig) return;
      let score = 0.5;
      (dimConfig.boost || []).forEach(tag => {
        if (temporalContext.tags?.includes(tag)) score += 0.25;
      });
      (dimConfig.suppress || []).forEach(tag => {
        if (temporalContext.tags?.includes(tag)) score -= 0.25;
      });
      result[dim] = Math.max(0, Math.min(1, score));
    });
    result.total = result.year * 0.35 + result.month * 0.30 + result.day * 0.20 + result.hour * 0.15;
    return result;
  },

  /**
   * 根据本命卦上下卦五行推导角色五行旺衰。
   * 上卦权重 0.55，下卦权重 0.45；同五行则该元素 1.0。
   * @returns {Object|null} { metal, wood, water, fire, earth } 或无法推导时 null
   */
  deriveFiveElements() {
    const data = normalizeCharacterData(this) || {};
    const hexagram = data.congenital?.hexagram;
    if (!hexagram) return null;

    const upperName = hexagram.upperTrigram || (hexagram.name && hexagram.name.charAt(0));
    const lowerName = hexagram.lowerTrigram || (hexagram.name && hexagram.name.charAt(hexagram.name.length - 1));
    if (!upperName || !lowerName) return null;

    const upper = EIGHT_TRIGRAMS[upperName];
    const lower = EIGHT_TRIGRAMS[lowerName];
    if (!upper?.element || !lower?.element) return null;

    const WUXING_KEY_MAP = { '金': 'metal', '木': 'wood', '水': 'water', '火': 'fire', '土': 'earth' };
    const upperKey = WUXING_KEY_MAP[upper.element];
    const lowerKey = WUXING_KEY_MAP[lower.element];
    if (!upperKey || !lowerKey) return null;

    const result = { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 };
    if (upperKey === lowerKey) {
      result[upperKey] = 1;
    } else {
      result[upperKey] = 0.55;
      result[lowerKey] = 0.45;
    }
    return result;
  }
};

// ═══════════════════════════════════════════════════════════════════════
// ★TD-WRITEGUARD P2-2（2026-09-11 小地道）· 写口把门：命盘权威值只在服务端产生
// ═══════════════════════════════════════════════════════════════════════
//
// 【病灶】改前 `ensureV2Structure` 的 `mingPan: data.mingPan || null` 那一行（★**历史行号**：改前 `:904`·该行已不存在，故只能钉行号记旧态）是**客户端原样透传**、
//   引擎**零介入** ⇒ 客户端（前端引擎副本·5 处落点分叉 + 2 类结构性缺失）算出的命盘被**照原样落库**。
//
// 【口径】`命盘的权威值只能在服务端产生`：有 `birthTime` 且 `Number(year)` 是有限数时，
//   **丢弃**客户端派生的 `bazi/mingGong/shenGong/daXian/qiYun`（含 `error`），改由 `deriveMingPan`
//   **现算**。⇒ **幂等自愈**：任何人下次保存该角色，陈旧/被污染的命盘当场消失（令 §〇.3）。
//
// 【收口】本函数由 `ensureV2Structure` 调用，而后者是 **#1 POST /api/characters**、
//   **#2 POST /api/characters/batch**（settings 保存 NPC 主路）、**#4 PUT /api/characters/:id**
//   三条写路的**共同收口点**（`routes/characters.js` 的 `POST /` 与 `POST /batch`、`PUT /:id` 三处 `ensureV2Structure` 调用）⇒ 改一处 = 三条路同时把门
//   （判例⑲：不在 batch 上打补丁；判例㉑：一处收口）。
//
// 【为什么放模型层不是倒置】`models/character.js` 已有「模型→服务」先例：文件顶部顶层 require
//   `../services/dialoguePromptBuilder`；`Character.pre('save')` 自动排盘钩已是**函数内惰性 require**
//   `../services/baziEngine` ⇒ 本函数**照该自动排盘钩的先例在函数内惰性 require**（不放到文件顶部）。
//
// 【排序红线】本函数必须早于 `ensureV2Structure` 里的 `buildPromptFromData`
//   （见 `ensureV2Structure`）—— 因为 `buildPromptFromData` 会读 `data.mingPan.bazi`（P2-4 已加守卫），
//   而清洗后的值必须同时供 prompt 与落库使用（否则 prompt 会与库内值分叉·"同一字段两个意思"）。
//
// 【语义边界·不得扩张·★P2-7 扩正】**无合法 `birthTime` ⇒ **原样透传****（R2/R2b）在 PLAYERGUARD P2-7
//   （2026-09-11）被**收正**为 **R2′/R2b′：忽略客户端派生键**（不再"原样透传"任何派生值）
//   —— 旧口径「原样透传」**可被客户端主动触发**（把 `mingPan.birthTime` 送成 `null`/`{}`/`{year:null}`/
//   字符串 ⇒ 把门放弃清洗 ⇒ 同一次提交的伪造 `bazi`/`daXian`/`daXianConfig` 原样落库·P3 `BY-1` 实测）。
//   ★本处是**已闭环的 WRITEGUARD 批次产物**（改动已在 PLAYERGUARD 回执中明写并重跑两套件）。
//   ★★TD-CALIBER C-1（2026-09-13 小地道）：P2-7 的**落地面**（剔净后写回）在 DB 层等于"整块覆盖"⇒
//     本批把 R2′/R2b′ 的落地面改为「**该路径不写**」（保留库内既有值）——「忽略」的目标未动、只改落库形态。
//     病灶/机制/靶见 `PLAYERCHAR-20260913…§E-1` 与 `ignoreClientDerivedKeys` 的注释。

/** 受管派生键（= "由 `birthTime` 派生"的那一半受管面）——★清单**只此一份**（判例㉑）：
 *  唯一一处定义已**下沉基座** `models/schemas/ming-pan-derivation.IGNORED_DERIVED_KEYS`
 *  （玩家侧把门 `services/userMingPanGuard` 亦改为**再导出** ⇒ 两壳必然同一份·R2′/R2b′ 两侧对称）。
 *  ★C-1 后本函数**只供 R2b′ 针文列出"被忽略的键名"**（落库面已不再是"剔净后的浅拷贝"）——
 *  保留惰性 require 的形态 ⇒ 两侧清单仍是**引用同一份**（判例㉑），不会漂移成两张表。
 *  ★TD-20260920-BATCHL4a（令 §一 B1）：require 目标由服务层改指**基座**（★仍是**函数内惰性**，
 *    守"模型层不置顶 require 服务层"的先例）。 */
function _ignoredDerivedKeys() {
  return require('./schemas/ming-pan-derivation').IGNORED_DERIVED_KEYS;   // ★函数内惰性 require（照 `_mingPanWriteSkipped` 先例）
}

/** ★「该路径不写」哨兵（**唯一一处定义** = `models/schemas/ming-pan-derivation.MINGPAN_WRITE_SKIPPED`·判例㉑）。 */
function _mingPanWriteSkipped() {
  return require('./schemas/ming-pan-derivation').MINGPAN_WRITE_SKIPPED;
}

/**
 * R2′/R2b′ 的**"忽略"落地形态（整块路·★TD-CALIBER C-1 改法）**：返回「**该路径不写**」哨兵。
 *
 * ── 改前为什么是错的（C-1 病灶·`PLAYERCHAR-20260913` §E-1）──────────────────────────────
 *   改前本函数返回"剔除了客户端受管派生键的浅拷贝"。它在 **JS 层**没错，但在 **DB 层**把
 *   「忽略客户端派生键」变成了「**整块覆盖库内既有命盘**」：R2′/R2b′ 的输入**恒缺合法 `birthTime`**
 *   ⇒ 剔净后的浅拷贝也缺 `birthTime` ⇒ `mingPan` 是 **Embedded 子文档** ⇒ mongoose 对 `{}` 做 cast
 *   **补齐默认值** ⇒ 库内既有值被覆盖成 `birthTime.year=1` + 四柱全空串（★`year=1` 正是
 *   「框架珠爆量」触发值·判例㉓）。最危险入口 = **`POST /characters/batch`**（整块 `$set`·无 deepMerge）
 *   与 **`PUT /:id` 的 `birthTime:null` 形态**（显式 null 覆盖掉 deepMerge 带进来的库内值）。
 *
 * ── 改后（令 §一.1 逐字：「该路径不写（保留库内既有值）」）──────────────────────────────
 *   返回哨兵 ⇒ `ensureV2Structure` 从落库指令那一份上**删掉 `mingPan` 键** ⇒
 *   `findByIdAndUpdate(v2Data)` 的 `$set` 里**没有 `mingPan` 路径** ⇒ **库内既有值一字不动**。
 *   ★**原目标未被放松而是被加强**：客户端的受管派生键**根本没进入落库指令**（比"剔除后写回"更彻底）；
 *     同时"不新增抹掉语义"在 DB 层**这次真的成立**（不再有 `year=1` 默认壳落库）。
 *   ★R1（无命盘 ⇒ `null`·显式落 `null`）与 R3（现算）**一律未动**。
 *
 * @param {Object} pan - 客户端提交的 `mingPan`（仅用于判据与针文·**不再**作为落库值）
 * @returns {Symbol} `MINGPAN_WRITE_SKIPPED`
 */
function ignoreClientDerivedKeys(pan) {
  // 仅用于"确实收到了一个对象"的自检（不读其中任何字段 ⇒ 部分 `bazi` 也不会抛）
  void pan;
  return _mingPanWriteSkipped();
}

/** 客户端派生值 ↔ 服务端现算值的**比对签名**（令 §三 P2-2.5 逐字：四柱干支 + 命宫干支 + 身宫干支
 *  + `qiYun.direction` + `daXian` 12 步干支序列）。用签名而非整对象比对 ⇒ **故意不比 `description`**：
 *  前端副本的 2 处 `description` 硬编码文案残留**本批已定音接受**（WRITEGUARD-2 收编），
 *  若把它纳入比对，日常保存会因这 2 处恒定分叉而**永远打针** ⇒ 日志被淹没（令明写"幂等情形不打针"）。
 */
function _mingPanRewriteSignature(pan) {
  if (!pan) return '无命盘';
  const gz = (p) => (p && p.gan && p.zhi ? `${p.gan}${p.zhi}` : '—');
  const b = pan.bazi || {};
  const four = [b.year, b.month, b.day, b.hour].map(gz).join('');
  const steps = Array.isArray(pan.daXian) ? pan.daXian.map(gz).join('') : '—';
  return `${four}|命宫${gz(pan.mingGong)}|身宫${gz(pan.shenGong)}|${pan.qiYun?.direction || '—'}|${steps}`;
}

/**
 * 命盘权威值清洗（纯函数·**无 DB 无 IO**·唯一副作用是 `WRITEGUARD-命盘改写` 埋点）
 *
 * ★TD-20260920-BATCHL4a（P2 小地道·令 §一 B4）：判定阶梯**改为委托**唯一基座
 *   `models/schemas/ming-pan-derivation.decideMingPanDerivation`（**不再手抄第二份**）。
 *   行为**逐字不变**（R1/R2′/R2b′/R3 的判据、输出对象及其**键序**全部由基座逐字搬移）；
 *   ★**NPC 专属针文**（`WRITEGUARD-命盘改写`）与 `data.name` 归因**原样保留在本处**（令 §一 B4）。
 *
 * 规则（令 §三 P2-2.3 逐字写死 · ★P2-7 把 R2/R2b 收正为 R2′/R2b′ · ★C-1 改 R2′/R2b′ 的**落地面**）：
 * | # | 输入 | 输出 |
 * | R1 | `data.mingPan` 为 falsy | `null`（与改前那一行 `mingPan: data.mingPan || null` 完全一致·★历史行号 `:904`·该行已不存在） |
 * | R2′ | 有 `mingPan` 但**无 `birthTime`** | ★**该路径不写**（`MINGPAN_WRITE_SKIPPED` 哨兵）⇒ 库内既有命盘一字不动；客户端的受管派生键（`bazi`/`mingGong`/`shenGong`/`daXian`/`qiYun`/`daXianConfig`/`error`）与其它任何键**都不进入落库指令**（不重算·不打针） |
 * | R3 | 有 `birthTime` 且 `Number(birthTime.year)` **是有限数** | 丢弃客户端派生的 `bazi/mingGong/shenGong/daXian/qiYun`（含 `error`）⇒ 服务端现算（**未动**） |
 * | R2b′ | 有 `birthTime` 但 `year` **非有限数** / `birthTime` 非对象 | ★**该路径不写**（同一哨兵）+ 打针（不重算·此类输入仍由路由层 `checkBirthYear` 负责 400） |
 *
 * ★旧名 **R2/R2b**（"无合法 `birthTime` ⇒ **原样透传**"）**已被判定为漏洞并废除**
 *   （客户端可主动触发 ⇒ 同一次提交的伪造 `bazi`/`daXian`/`daXianConfig` 原样落库·P3 `BY-1` 实测）。
 *   **现行一律是 R2′/R2b′**（"忽略客户端派生键"）——见到无撇的旧名，指的是**已废除**的语义，
 *   **不得**照它改回去（令 §一 勘误 E2 / D9）。
 *
 * @param {Object} data - 待写入的角色数据（`ensureV2Structure` 的入参）
 * @returns {Object|Symbol|null} 清洗后的 `mingPan`；`null` = 无命盘（R1）；`MINGPAN_WRITE_SKIPPED` = 该路径不写（R2′/R2b′）
 */
function sanitizeMingPanAuthority(data) {
  // ★`realm` **由本壳取好传入**（基座不自己取·见基座文件头「唯一保留分叉」）：
  //   NPC 侧逐字沿用 `data.cultivation?.realm`（**纯属性取**·**不做字符串兼容**）；
  //   玩家侧的 `readRealm` 兼容存量**字符串**形 ⇒ 两者在字符串形态下**不同值**
  //   （实测：`readRealm('金丹')`='金丹' ⇒ 步长 **200**；`'金丹'.realm`=undefined ⇒ **100**）
  //   ⇒ 取法**不得统一**（统一即改行为·违红线 1）。`data` 为 null 时取 `undefined`（改前 R1 亦不求 realm）。
  //   ★`require` 仍是**函数内惰性**（照本文件既有先例·不把基座提到文件顶部）。
  const decision = require('./schemas/ming-pan-derivation')
    .decideMingPanDerivation(data, { shell: 'npc', realm: data?.cultivation?.realm });

  // ── R1：无命盘 ⇒ null（与改前那一行 `mingPan: data.mingPan || null` 逐字同义·★历史行号 `:904`·该行已不存在）─────────────────
  if (decision.action === 'R1-absent') return null;

  // ── R2′：有命盘但**无 `birthTime`** ⇒ **该路径不写**（不重算·不落库·不打针）──────────────
  //    （含"部分 bazi"：基座**不读** `bazi` 任何一个字段 ⇒ 不会抛异常；P2-4 亦已给下游加守卫）
  //    ★P2-7（BY-1）：改前是"原样透传" ⇒ 客户端只要不送/送坏 `birthTime`，同一次提交的伪造
  //      `bazi`/`daXian`/`daXianConfig` 就被原样落库 ⇒ 改为**忽略受管派生键**。
  //    ★★TD-CALIBER C-1（2026-09-13）："忽略"的**落地面**从"剔净后写回"改为 **不写该路径**
  //      —— 剔净后的浅拷贝缺 `birthTime` ⇒ mongoose 对 Embedded 子文档 `{}` cast **补默认值**
  //      ⇒ 库内既有命盘被整块覆盖成 `year=1` 壳（病）。详见 `ignoreClientDerivedKeys` 的注释。
  if (decision.action === 'R2-ignore-derived') return ignoreClientDerivedKeys(data.mingPan);

  // ── R2b′：`birthTime` 存在但 `year` 非有限数（或 `birthTime` 非对象）⇒ 该路径不写 + 打针 ────────
  //    ★必须显式判 `null`：`Number(null) === 0` 是**有限数**，只靠 `Number.isFinite` 会漏判
  //      （该判据在基座内·本处只负责针文）。
  //    ★`'x'`/`123` 这类非对象 `birthTime`：`.year` 恒 `undefined` ⇒ 落本条（不重算·仍由路由层 400）。
  if (decision.action === 'R2b-ignore-derived') {
    try {
      const { probe } = require('../utils/probeLogger');
      // ★C-1：针文必须说清"落地面"=不写该路径（不是"剔净后写回"）——否则日志会把"没写"读成"写了空壳"
      // ★`data.mingPan.birthTime.year` ≡ 基座判据读到的 `rawYear`（逐字等价·含非对象 `birthTime` 形态）
      probe(
        'WRITEGUARD-命盘改写',
        `角色=${data.name || '未命名角色'} 客户端=${_mingPanRewriteSignature(data.mingPan)}` +
        ` 服务端=该路径不写（birthTime.year 非有限数：${String(data.mingPan.birthTime.year)}` +
        `·忽略客户端受管派生键[${_ignoredDerivedKeys().join('/')}]·库内既有命盘一字不动` +
        `·此类输入仍由路由层 checkBirthYear 负责 400）`
      );
    } catch (_) { /* 埋点失败不得影响写入（判例：埋点不是业务） */ }
    return ignoreClientDerivedKeys(data.mingPan);
  }

  // ── R3：birthTime 健全 ⇒ **丢弃客户端派生值·服务端现算**（`R3-recompute` / `R3-failed`）────
  //    ★失败形态（`bazi:null` + 其余全空 + `daXian:[]`）与"**绝不回退客户端值**"由基座逐字保证。
  const cleaned = decision.mingPan;

  // ── 埋点（本批唯一销账锚·用**名**非 `_id`）──────────────────────────────────────────
  //   **仅当客户端派生值与服务端现算值不同**时打针（幂等情形不打针 ⇒ 日常保存不淹没日志）。
  //   `try/catch` **只包埋点**：埋点失败不得影响写入。
  try {
    const before = _mingPanRewriteSignature(data.mingPan);
    const after = _mingPanRewriteSignature(cleaned);
    const { probe } = require('../utils/probeLogger');
    const who = data.name || '未命名角色';
    if (before !== after) {
      probe('WRITEGUARD-命盘改写', `角色=${who} 客户端=${before} 服务端=${after}`);
    }
    if (decision.action === 'R3-failed') {
      probe('WRITEGUARD-命盘改写', `角色=${who} 结果=失败 原因=${cleaned.error}`);
    }
  } catch (_) { /* 埋点失败静默 */ }

  return cleaned;
}

// ========== 静态方法定义 ==========
const staticMethods = {
  migrateFromV1(v1Data) {
    const now = new Date();
    return {
      name: v1Data.name || '未命名角色',
      visual: {
        avatar: v1Data.image || v1Data.avatar || '',
        cover: '',
        color: v1Data.color || '#8a6d3b',
        emotionCGs: {}
      },
      core: {
        description: [v1Data.appearance, v1Data.physique, v1Data.special].filter(Boolean).join('\n\n'),
        personality: v1Data.personality || '',
        scenario: v1Data.background || '',
        firstMessage: v1Data.firstMessage || '',
        worldConnection: { faction: '', location: '' }
      },
      activation: {
        keys: v1Data.keys || [],
        priority: v1Data.priority || 100,
        enabled: v1Data.enabled !== false
      },
      examples: { style: '', dialogues: [] },
      lorebook: { entries: [], linkMode: 'MANUAL', linkedEntryIds: [] },
      injection: {
        characterNote: { content: '', depth: 0, frequency: 1, role: 'system' },
        postHistory: { content: '', enabled: false }
      },
      relationship: {
        favor: v1Data.favor || 50,
        trust: v1Data.trust || 50,
        mood: v1Data.mood || '平静'
      },
      meta: {
        description: '',
        tags: [],
        creator: '',
        version: '2.0.0',
        createdAt: v1Data.createdAt || now,
        updatedAt: now
      },
      gameId: v1Data.gameId || null,
      _legacy: {
        appearance: v1Data.appearance || '',
        personality: v1Data.personality || '',
        physique: v1Data.physique || '',
        background: v1Data.background || '',
        special: v1Data.special || '',
        prompt: v1Data.prompt || '',
        image: v1Data.image || '',
        imageFit: v1Data.imageFit || 'cover',
        color: v1Data.color || '#999999',
        keys: v1Data.keys || [],
        priority: v1Data.priority || 100,
        enabled: v1Data.enabled !== false
      }
    };
  },

  // ═══ 命星系统静态方法（Agent-F）═══

  HEXAGRAM_TO_STAR_MAP: {
    '乾': { name: '北斗第二星·天璇', alias: '巨门', hexagram: '乾', element: '金', nature: '健', position: '西北', brightness: '恒亮' },
    '坤': { name: '北斗第一星·天枢', alias: '贪狼', hexagram: '坤', element: '土', nature: '顺', position: '中央', brightness: '恒亮' },
    '震': { name: '北斗第四星·天权', alias: '文曲', hexagram: '震', element: '木', nature: '动', position: '东方', brightness: '隐现' },
    '巽': { name: '北斗第四星·天权', alias: '文曲', hexagram: '震', element: '木', nature: '入', position: '东南', brightness: '隐现' },
    '坎': { name: '北斗第七星·摇光', alias: '破军', hexagram: '坎', element: '水', nature: '陷', position: '北方', brightness: '隐现' },
    '离': { name: '北斗第五星·玉衡', alias: '廉贞', hexagram: '离', element: '火', nature: '丽', position: '南方', brightness: '变星' },
    '艮': { name: '北斗第六星·开阳', alias: '武曲', hexagram: '艮', element: '土', nature: '止', position: '东北', brightness: '恒亮' },
    '兑': { name: '北斗第二星·天璇', alias: '巨门', hexagram: '乾', element: '金', nature: '悦', position: '西方', brightness: '恒亮' }
  },

  deriveDefaultStar(hexagramName) {
    const map = this.HEXAGRAM_TO_STAR_MAP;
    if (!hexagramName) return { ...map['坎'] };
    // 兼容完整卦名（如"坎为水"→取首字"坎"）
    const trigram = map[hexagramName] ? hexagramName : hexagramName.charAt(0);
    if (map[trigram]) return { ...map[trigram] };
    return { ...map['坎'] };
  },

  deriveDefaultBond(starName) {
    const map = {
      '北斗第一星·天枢': '掌心浮现土纹，贪狼星芒映照命宫',
      '北斗第二星·天璇': '眉间金气流转，巨门开时记忆如潮涌至',
      '北斗第三星·天玑': '耳后水系图腾浮现，禄存星光照彻财帛',
      '北斗第四星·天权': '脊椎第四节发出木声，文曲星临智慧大开',
      '北斗第五星·玉衡': '双目火光隐现，廉贞星动时心意难平',
      '北斗第六星·开阳': '足底生根如山岳，武曲星稳则百邪不侵',
      '北斗第七星·摇光': '足跟刺痛时星隐现，破军星落处万物皆变'
    };
    return {
      acquiredAt: '出生时刻',
      manifestation: map[starName] || '命星显化，天机初开',
      strength: 0.5
    };
  },

  deriveDefaultResonance(star) {
    const { element, hexagram } = star || {};
    const generating = { '金': '水', '水': '木', '木': '火', '火': '土', '土': '金' };
    const overcoming = { '金': '木', '木': '土', '土': '水', '水': '火', '火': '金' };
    const myGen = generating[element];
    const myOver = overcoming[element];
    const genMe = Object.entries(generating).find(([, v]) => v === element)?.[0];
    const overMe = Object.entries(overcoming).find(([, v]) => v === element)?.[0];
    return {
      year: {
        boost: [genMe, myGen, hexagram, '太岁'].filter(Boolean),
        suppress: [overMe, myOver].filter(Boolean),
        description: `流年气运：${element}命逢${genMe ? genMe + '年则气势如虹' : '旺年则顺'}，${overMe ? '遇' + overMe + '年需藏锋守拙' : '衰年宜守不宜攻'}`
      },
      month: {
        boost: [myGen, star?.position, '月令'].filter(Boolean),
        suppress: [overMe].filter(Boolean),
        description: `流月节律：${star?.position || ''}方来气时命星最亮，${element}气得令则诸事皆宜`
      },
      day: {
        boost: [element, hexagram].filter(Boolean),
        suppress: [overMe].filter(Boolean),
        description: `流日回响：日辰与${hexagram || ''}卦相应时，命星共振增强`
      },
      hour: {
        boost: [genMe, '子时', '午时'].filter(Boolean),
        suppress: ['亥时', '巳时'].filter(Boolean),
        description: `时辰微光：${element}气旺之时（子/午）命星微明，可察天机`
      }
    };
  },

  /**
   * 兼容旧版 celestial 字符串 → 命星对象
   * 在 ensureV2Structure 中调用，避免 Mongoose 验证失败
   */
  normalizeCelestialInCongenital(congenital) {
    if (!congenital) return null;
    const oa = congenital.objectAnchors;
    if (!oa) return congenital;

    // 如果 celestial 是字符串或缺失，根据本命卦推导默认命星
    if (typeof oa.celestial === 'string' || !oa.celestial) {
      const hexagram = (typeof oa.celestial === 'string' ? oa.celestial.trim() : '')
        || congenital.hexagram?.name
        || '坎';
      const star = this.deriveDefaultStar(hexagram);
      const bond = this.deriveDefaultBond(star.name);
      const resonance = this.deriveDefaultResonance(star);
      return {
        ...congenital,
        objectAnchors: {
          ...oa,
          celestial: { star, bond, resonance, jupiter: { currentPosition: null, effect: null } }
        }
      };
    }

    return congenital;
  },

  /**
   * 根据 V3 角色卡数据生成完整 prompt（含本命卦、六爻、象物锚点、观法、八字）。
   * 供 ensureV2Structure 与前端 buildCharacterPromptFromData 对齐，避免 prompt 字段缩水。
   */
  buildPromptFromData(data, detailLevel = 'full') {
    if (!data) return '';
    const name = data.name || '未命名角色';
    const core = data.core || {};
    const parts = [`【角色】${name}`];

    if (core.description) parts.push(`\n【描述】${core.description}`);
    if (core.personality) parts.push(`\n【性格】${core.personality}`);
    if (core.scenario) parts.push(`\n【处境】${core.scenario}`);
    if (core.firstMessage) parts.push(`\n【初见语】${core.firstMessage}`);
    if (core.worldConnection?.faction || core.worldConnection?.location || data.faction || data.location) {
      const faction = core.worldConnection?.faction || data.faction || '无';
      const location = core.worldConnection?.location || data.location || '未知';
      parts.push(`\n【所属】${faction} | ${location}`);
    }
    if (core.goal) parts.push(`\n【目标】${core.goal}`);
    if (core.abilities) parts.push(`\n【能力】${core.abilities}`);
    if (core.items) parts.push(`\n【随身物品】${core.items}`);
    if (data.examples?.style || core.examples?.style) {
      parts.push(`\n【说话风格】${data.examples?.style || core.examples?.style}`);
    }

    const congenital = data.congenital;
    if (congenital?.hexagram?.name) {
      const h = congenital.hexagram;
      const ht = congenital.hexagramText || {};
      parts.push(`\n【本命卦】${h.symbol || ''} ${h.name}`);
      if (ht.translation) parts.push(`卦辞：${ht.translation}`);
      if (ht.qiAnchor || ht.xinAnchor || ht.xingAnchor) {
        parts.push('\n【卦辞锚点】');
        if (ht.qiAnchor) parts.push(`  气锚：${ht.qiAnchor}`);
        if (ht.xinAnchor) parts.push(`  心锚：${ht.xinAnchor}`);
        if (ht.xingAnchor) parts.push(`  形锚：${ht.xingAnchor}`);
      }

      if (detailLevel !== 'minimal') {
        const sixYao = congenital.sixYao || [];
        if (sixYao.length > 0) {
          parts.push('\n【六爻·身体时间轴】');
          for (const yao of sixYao) {
            if (!yao.position) continue;
            if (detailLevel === 'medium') {
              const short = (yao.physicalDetail || '').substring(0, 50);
              parts.push(`·${yao.position}：${short}${yao.physicalDetail && yao.physicalDetail.length > 50 ? '...' : ''}`);
            } else {
              parts.push(`【${yao.position}·${yao.bodyCoordinate || ''}】${yao.physicalDetail || ''}`);
              if (yao.spatialEvent) parts.push(`  时空：${yao.spatialEvent}`);
              if (yao.systemXin) parts.push(`  心相：${yao.systemXin}`);
              if (yao.systemXing) parts.push(`  形相：${yao.systemXing}`);
            }
          }
        }
      }

      if (detailLevel === 'full') {
        const oa = congenital.objectAnchors;
        if (oa && (oa.nearBody || oa.farObject || oa.celestial || oa.geographic)) {
          parts.push('\n【象物锚点】');
          if (oa.nearBody) parts.push(`近取诸身：${oa.nearBody}`);
          if (oa.farObject) parts.push(`远取诸物：${oa.farObject}`);
          if (oa.celestial?.star?.name) {
            const star = oa.celestial.star;
            const bond = oa.celestial.bond || {};
            let txt = `命星${star.name}（${star.alias}）— ${star.element}行·${star.hexagram}卦·${star.position}方`;
            if (bond.manifestation) txt += `；结缘显化：${bond.manifestation}`;
            if (bond.strength != null) txt += `；羁绊强度${Math.round(bond.strength * 100)}%`;
            parts.push(`天文气象（命星系统）：${txt}`);
          } else if (oa.celestial) {
            parts.push(`天文气象：${typeof oa.celestial === 'string' ? oa.celestial : JSON.stringify(oa.celestial)}`);
          }
          if (oa.geographic) parts.push(`地理方位：${oa.geographic}`);
        }
      }
    }

    const op = data.observationProtocol;
    if (op && detailLevel === 'full') {
      const hasOp = op.language?.sentencePattern || op.language?.punctuation || op.language?.metaphor || op.senses?.length || op.timeSense || op.narrativeRhythm || op.heatLeak?.point || op.coldShell?.point || op.oppositeAlert?.name;
      if (hasOp) {
        parts.push('\n【观法】');
        if (op.language?.sentencePattern) parts.push(`句式：${op.language.sentencePattern}`);
        if (op.language?.punctuation) parts.push(`标点：${op.language.punctuation}`);
        if (op.language?.metaphor) parts.push(`修辞：${op.language.metaphor}`);
        if (op.senses?.length) parts.push(`感官：${op.senses.join(' → ')}`);
        if (op.timeSense) parts.push(`时间感：${op.timeSense}`);
        if (op.narrativeRhythm) parts.push(`叙事节奏：${op.narrativeRhythm}`);
        if (op.heatLeak?.point && op.heatLeak.point !== '无处泄露') parts.push(`热力泄露：${op.heatLeak.point} → ${op.heatLeak.channel || ''}（${op.heatLeak.trigger || ''}）`);
        if (op.coldShell?.point && op.coldShell.point !== '无') parts.push(`寒壳防御：${op.coldShell.point} → ${op.coldShell.channel || ''}（${op.coldShell.trigger || ''}）`);
        if (op.oppositeAlert?.name) parts.push(`错卦预警：${op.oppositeAlert.name} · ${(op.oppositeAlert.symptoms || []).join('、')}`);
      }
    }

    // ★TD-WRITEGUARD P2-4（2026-09-11 小地道）防 500 加固：
    //   改前 `if (data.mingPan?.bazi)` 为真即**无守卫**解构 `year.gan/month.gan/day.gan/hour.gan`
    //   ⇒ 客户端送「**部分 bazi** 且无 `birthTime`」（走 P2-2 R2 原样透传）⇒ `TypeError`
    //   ⇒ `POST /api/characters/batch` 逐条失败 / `PUT /api/characters/:id` 直接 500。
    //   本改**只加守卫·不改文案格式**（判据 = 令 §三 P2-4 逐字：四柱 `gan` 逐层存在性判定）。
    const mpBazi = data.mingPan?.bazi;
    if (mpBazi?.year?.gan && mpBazi?.month?.gan && mpBazi?.day?.gan && mpBazi?.hour?.gan) {
      const { year, month, day, hour } = mpBazi;
      parts.push(`\n【先天八字】${year.gan}${year.zhi} ${month.gan}${month.zhi} ${day.gan}${day.zhi} ${hour.gan}${hour.zhi}`);
      if (data.mingPan.mingGong?.position) {
        parts.push(`命宫：${data.mingPan.mingGong.position} (${data.mingPan.mingGong.hexagram})`);
      }
      if (data.mingPan.qiYun?.direction) {
        parts.push(`起运：${data.mingPan.qiYun.direction}`);
      }
    }

    return parts.join('');
  },

  /**
   * 确保数据符合V2结构（纯V2，不再支持V1迁移）
   * 下沉到Model层，供路由层直接调用
   */
  ensureV2Structure(data) {
    if (!data) {
      throw new Error('Character data cannot be null or undefined');
    }

    // ★TD-WRITEGUARD P2-2（2026-09-11 小地道）：**顶部**算出命盘清洗值 —— 必须**早于**
    //   下方 `buildPromptFromData`（prompt 与落库必须是**同一个值**·"同一字段两个意思"是契约病），
    //   也必须早于任何读 `data.mingPan.bazi` 的地方（P2-4 的防 500 守卫是另一道·不互相替代）。
    // ★★TD-CALIBER C-1（2026-09-13 小地道）：R2′/R2b′ 的落地面 = **该路径不写**。
    //   哨兵 ⇒ ①`cleanedMingPan` 置 `undefined`（供 prompt 侧安全使用）；②**从入参上删掉 `mingPan`**
    //   ⇒ `ensureV2Structure` 的返回体里**没有 `mingPan` 键** ⇒ 三条整块写口
    //   （`POST /` 的 `create`、`POST /batch` 的 `findByIdAndUpdate`、`PUT /:id` 的
    //   `findByIdAndUpdate`）的 `$set` 里都没有该路径 ⇒ **库内既有命盘一字不动**
    //   （mongoose 对"缺该路径"不做 unset·也不补默认值；这正是"不写"与"写 null/写空壳"的区别）。
    let cleanedMingPan = sanitizeMingPanAuthority(data);
    if (cleanedMingPan === _mingPanWriteSkipped()) {
      cleanedMingPan = undefined;
      delete data.mingPan;      // ★只删"落库指令那一份"的该键；`data` 其余键（含调用方已合并的库内值）一字不动
    }

    // 保存原始的 _id
    const originalId = data._id || data.id;

    // 构建 V2 核心字段
    const visual = {
      avatar: data.visual?.avatar || data.avatar || data.image || '',
      cover: data.visual?.cover || '',
      color: data.visual?.color || data.color || '#8a6d3b',
      emotionCGs: data.visual?.emotionCGs || data.emotionCGs || {},
      // AIVOICE · 白名单重建补 voice（判例㊵/㉒：缺白名单=物化/同步/编辑剥 voice·静默失败）
      voice: data.visual?.voice || { provider: 'mimo', voiceId: '', voiceDesign: '' }
    };
    // BUG-2026-0720-V1-LEGACY-POLLUTION: 移除 V1 顶层字段回退（data.description/personality/scenario/firstMessage/faction/location）
    // V3 角色不再使用 V1 简单描述；core.description/personality/scenario/firstMessage 保留 Schema 定义但不再回退到顶层
    // 如需恢复 V1 兼容，回退到 data.core?.xxx || data.xxx 语法，但注意会重新引入 V1 污染
    const core = {
      description: data.core?.description || '',
      personality: data.core?.personality || '',
      scenario: data.core?.scenario || '',
      firstMessage: data.core?.firstMessage || '',
      worldConnection: {
        faction: data.core?.worldConnection?.faction || '',
        location: data.core?.worldConnection?.location || '',
        // FACTION-T18（2026-08-20 雷实测抓获）：白名单重建曾只保 faction/location，
        // 把 rank 与 importance 一起剥掉——rank=日程模板推断源、importance=叙事重要度
        // 显式标记源（GW-20260817-010 B方案）。剥皮后评估器退化到「势力身份定重要度」
        // （首领活/成员散修哑火）。此处补回，契约对齐 Schema enum。
        rank: data.core?.worldConnection?.rank || 'outsider',
        importance: data.core?.worldConnection?.importance || 'auto'
      }
    };
    const activation = {
      keys: data.activation?.keys || data.keys || [],
      priority: data.activation?.priority ?? data.priority ?? 100,
      enabled: data.activation?.enabled ?? data.enabled ?? true
    };
    // P1-2026-0714-MOOD-DUAL-WRITE：顶层 data.mood 为权威路径，data.relationship?.mood 仅作兼容回退
    const relationship = {
      favor: data.relationship?.favor ?? data.favor ?? 50,
      trust: data.relationship?.trust ?? data.trust ?? 50,
      mood: data.mood || data.relationship?.mood || '平静'
    };

    // 生成/保留兼容 prompt：始终根据当前 detailLevel 重新生成，确保粒度切换后 prompt 同步变化。
    // 若源数据不完整导致生成失败，则回退到已有 prompt。
    // ★P2-2：传**清洗后**的 mingPan（`{ ...data, mingPan: cleanedMingPan }`）——prompt 与落库同源。
    const detailLevel = data.acquired?.detailLevel?.type || 'full';
    let prompt = this.buildPromptFromData({ ...data, mingPan: cleanedMingPan }, detailLevel);
    if (!prompt) {
      prompt = data._legacy?.prompt || data.prompt || '';
    }

    // 纯V2格式：确保必要字段存在，同时保留兼容字段
    return {
      _id: originalId,
      // TD-QIANLONG-A2 T7-2 实测抓获（2026-08-31）：白名单重建剥掉 characterId，
      // 而 `Character.pre('save')` 的 characterId 回填钩跑在 validation 之后 → POST /api/characters 创建主路 500 恒败。
      // 透传修复（照本函数下方 `core.worldConnection.faction` 防丢先例）：缺省时回落 originalId（与 pre-save 回填语义一致）。
      characterId: data.characterId || originalId,
      name: data.name || '未命名角色',
      gender: data.gender || 'unknown',
      // TD-FACTION-P2-3：势力引用字段透传（白名单重建会丢顶层字段——透传防丢）
      factionId: data.factionId ?? null,
      factionRole: data.factionRole ?? undefined,
      // TD-FACTIONREL-RANK：谱系称号透传（白名单重建防丢·身份层·用名非ID）
      factionTitle: data.factionTitle || '',
      cultivation: data.cultivation || { realm: '练气', stage: 1, stageProgress: 0 },
      // ★P2-2：改前为 `data.mingPan || null`（客户端原样透传·引擎零介入）⇒ 改为清洗值。
      //   R1 下 `cleanedMingPan === null` ⇒ 与改前**逐字等价**。
      // ★C-1：R2′/R2b′ 下 `cleanedMingPan === undefined` ⇒ **该键整个不出现在返回体里**
      //   （"该路径不写"的落地面·见 `sanitizeMingPanAuthority` 上方注释）。
      //   ★判据必须是 `=== undefined` 而非真值判：写成 `mingPan: undefined` 会被 mongoose
      //     当作"要 unset 该路径"（与 `null` 一样是**写**，不是不写）。
      ...(cleanedMingPan === undefined ? {} : { mingPan: cleanedMingPan }),
      visual,
      core,
      activation,
      examples: {
        style: data.examples?.style || data.exampleStyle || '',
        dialogues: data.examples?.dialogues || data.dialogues || []
      },
      lorebook: {
        entries: data.lorebook?.entries || [],
        linkMode: data.lorebook?.linkMode || 'MANUAL',
        linkedEntryIds: data.lorebook?.linkedEntryIds || []
      },
      injection: {
        characterNote: {
          content: data.injection?.characterNote?.content || '',
          depth: data.injection?.characterNote?.depth ?? 0,
          frequency: data.injection?.characterNote?.frequency ?? 1,
          role: data.injection?.characterNote?.role || 'system'
        },
        postHistory: {
          content: data.injection?.postHistory?.content || '',
          enabled: data.injection?.postHistory?.enabled ?? false
        }
      },
      congenital: this.normalizeCelestialInCongenital(data.congenital) || {
        hexagram: { name: '', symbol: '', primordialNumber: 0, shaoYongPosition: '' },
        hexagramText: { original: '', translation: '', qiAnchor: '', xinAnchor: '', xingAnchor: '' },
        sixYao: [],
        objectAnchors: { nearBody: '', farObject: '', celestial: {}, geographic: '' }
      },
      // N-1 增补（TD-20260918-BATCHN）：观法协议**值默认**改引基座值工厂（逐字同·每次新深拷贝）
      observationProtocol: data.observationProtocol || defaultObservationProtocol(),
      acquired: data.acquired || {
        currentHexagram: '',
        yaoOffsets: {},
        trajectory: [],
        detailLevel: { type: 'full', description: '', tokens: 0 }
      },
      relationship,
      // v2.0: initialState 与 relationship 为同一数据，前者更语义化地表达"模板初始值"
      initialState: { ...relationship },
      meta: {
        description: data.meta?.description || '',
        tags: data.meta?.tags || data.tags || [],
        creator: data.meta?.creator || data.creator || '',
        version: '2.0.0',
        createdAt: data.meta?.createdAt || new Date(),
        updatedAt: data.meta?.updatedAt || new Date()
      },
      gameId: data.gameId || null,
      // 兼容旧字段（供前端旧版组件读取）
      prompt,
      color: visual.color,
      image: visual.avatar,
      favor: relationship.favor,
      trust: relationship.trust,
      mood: relationship.mood,
      enabled: activation.enabled,
      keys: activation.keys,
      priority: activation.priority,
      _legacy: data._legacy || {
        prompt,
        color: visual.color,
        image: visual.avatar,
        keys: activation.keys,
        priority: activation.priority,
        enabled: activation.enabled
      }
    };
  }
};

// ========== MongoDB模型创建 ==========

const characterSchema = new mongoose.Schema(characterSchemaDefinition, {
  timestamps: true
});

// 添加实例方法
Object.assign(characterSchema.methods, instanceMethods);

// 添加静态方法
Object.assign(characterSchema.statics, staticMethods);

// 预保存钩子 - 更新updatedAt
characterSchema.pre('save', function(next) {
  this.meta.updatedAt = new Date();
  next();
});

characterSchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'mem_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  // 【P2-CHORE-F】兼容旧数据：若 characterId 为空，自动从 _id 回填
  if (!this.characterId) {
    this.characterId = this._id;
  }
  next();
});

// 自动推导并回填五行旺衰（基于本命卦上下卦五行）
characterSchema.pre('save', function(next) {
  try {
    const congenital = this.congenital;
    if (congenital && !congenital.fiveElements) {
      const derived = this.deriveFiveElements();
      if (derived) {
        congenital.fiveElements = derived;
        this.markModified('congenital');
      }
    }
  } catch (err) {
    console.warn('[character.pre-save] 五行旺衰推导失败:', err.message);
  }
  next();
});

// Agent-F：命星Schema自动迁移（兼容旧版 String → 嵌套对象）
characterSchema.pre('save', function(next) {
  try {
    const congenital = this.congenital;
    if (!congenital || !congenital.objectAnchors) return next();
    const oa = congenital.objectAnchors;
    const HEXAGRAM_TO_STAR_MAP = {
      '乾': { name: '北斗第二星·天璇', alias: '巨门', hexagram: '乾', element: '金', nature: '健', position: '西北', brightness: '恒亮' },
      '坤': { name: '北斗第一星·天枢', alias: '贪狼', hexagram: '坤', element: '土', nature: '顺', position: '中央', brightness: '恒亮' },
      '震': { name: '北斗第四星·天权', alias: '文曲', hexagram: '震', element: '木', nature: '动', position: '东方', brightness: '隐现' },
      '巽': { name: '北斗第四星·天权', alias: '文曲', hexagram: '震', element: '木', nature: '入', position: '东南', brightness: '隐现' },
      '坎': { name: '北斗第七星·摇光', alias: '破军', hexagram: '坎', element: '水', nature: '陷', position: '北方', brightness: '隐现' },
      '离': { name: '北斗第五星·玉衡', alias: '廉贞', hexagram: '离', element: '火', nature: '丽', position: '南方', brightness: '变星' },
      '艮': { name: '北斗第六星·开阳', alias: '武曲', hexagram: '艮', element: '土', nature: '止', position: '东北', brightness: '恒亮' },
      '兑': { name: '北斗第二星·天璇', alias: '巨门', hexagram: '乾', element: '金', nature: '悦', position: '西方', brightness: '恒亮' }
    };
    const BOND_MAP = {
      '北斗第一星·天枢': '掌心浮现土纹，贪狼星芒映照命宫',
      '北斗第二星·天璇': '眉间金气流转，巨门开时记忆如潮涌至',
      '北斗第三星·天玑': '耳后水系图腾浮现，禄存星光照彻财帛',
      '北斗第四星·天权': '脊椎第四节发出木声，文曲星临智慧大开',
      '北斗第五星·玉衡': '双目火光隐现，廉贞星动时心意难平',
      '北斗第六星·开阳': '足底生根如山岳，武曲星稳则百邪不侵',
      '北斗第七星·摇光': '足跟刺痛时星隐现，破军星落处万物皆变'
    };
    // 优先使用 congenital.hexagram.upperTrigram 推导命星（兼容完整卦名）
    const upperTrigram = congenital.hexagram?.upperTrigram || congenital.hexagram?.name?.charAt(0) || '坎';
    if (!oa.celestial) {
      const star = HEXAGRAM_TO_STAR_MAP[upperTrigram] || HEXAGRAM_TO_STAR_MAP['坎'];
      oa.celestial = { star, bond: { acquiredAt: '出生时刻', manifestation: BOND_MAP[star.name] || '命星显化，天机初开', strength: 0.5 }, resonance: {}, jupiter: { currentPosition: null, effect: null } };
      return next();
    }
    if (typeof oa.celestial === 'string') {
      const hexagram = oa.celestial.trim() || upperTrigram;
      const star = HEXAGRAM_TO_STAR_MAP[hexagram] || HEXAGRAM_TO_STAR_MAP[upperTrigram] || HEXAGRAM_TO_STAR_MAP['坎'];
      const bond = { acquiredAt: '出生时刻', manifestation: BOND_MAP[star.name] || '命星显化，天机初开', strength: 0.5 };
      const { element, hexagram: h } = star;
      const generating = { '金': '水', '水': '木', '木': '火', '火': '土', '土': '金' };
      const overcoming = { '金': '木', '木': '土', '土': '水', '水': '火', '火': '金' };
      const myGen = generating[element]; const myOver = overcoming[element];
      const genMe = Object.entries(generating).find(([, v]) => v === element)?.[0];
      const overMe = Object.entries(overcoming).find(([, v]) => v === element)?.[0];
      const resonance = {
        year: { boost: [genMe, myGen, h, '太岁'].filter(Boolean), suppress: [overMe, myOver].filter(Boolean), description: `流年气运：${element}命逢${genMe ? genMe + '年则气势如虹' : '旺年则顺'}，${overMe ? '遇' + overMe + '年需藏锋守拙' : '衰年宜守不宜攻'}` },
        month: { boost: [myGen, star.position, '月令'].filter(Boolean), suppress: [overMe].filter(Boolean), description: `流月节律：${star.position || ''}方来气时命星最亮，${element}气得令则诸事皆宜` },
        day: { boost: [element, h].filter(Boolean), suppress: [overMe].filter(Boolean), description: `流日回响：日辰与${h || ''}卦相应时，命星共振增强` },
        hour: { boost: [genMe, '子时', '午时'].filter(Boolean), suppress: ['亥时', '巳时'].filter(Boolean), description: `时辰微光：${element}气旺之时（子/午）命星微明，可察天机` }
      };
      oa.celestial = { star, bond, resonance, jupiter: { currentPosition: null, effect: null } };
    } else if (typeof oa.celestial === 'object' && !oa.celestial.star) {
      const hexagram = oa.celestial.hexagram || oa.celestial.name || upperTrigram;
      const star = HEXAGRAM_TO_STAR_MAP[hexagram] || HEXAGRAM_TO_STAR_MAP[upperTrigram] || HEXAGRAM_TO_STAR_MAP['坎'];
      const bond = { acquiredAt: '出生时刻', manifestation: BOND_MAP[star.name] || '命星显化，天机初开', strength: 0.5 };
      const { element, hexagram: h } = star;
      const generating = { '金': '水', '水': '木', '木': '火', '火': '土', '土': '金' };
      const overcoming = { '金': '木', '木': '土', '土': '水', '水': '火', '火': '金' };
      const myGen = generating[element]; const myOver = overcoming[element];
      const genMe = Object.entries(generating).find(([, v]) => v === element)?.[0];
      const overMe = Object.entries(overcoming).find(([, v]) => v === element)?.[0];
      const resonance = {
        year: { boost: [genMe, myGen, h, '太岁'].filter(Boolean), suppress: [overMe, myOver].filter(Boolean), description: `流年气运：${element}命逢${genMe ? genMe + '年则气势如虹' : '旺年则顺'}，${overMe ? '遇' + overMe + '年需藏锋守拙' : '衰年宜守不宜攻'}` },
        month: { boost: [myGen, star.position, '月令'].filter(Boolean), suppress: [overMe].filter(Boolean), description: `流月节律：${star.position || ''}方来气时命星最亮，${element}气得令则诸事皆宜` },
        day: { boost: [element, h].filter(Boolean), suppress: [overMe].filter(Boolean), description: `流日回响：日辰与${h || ''}卦相应时，命星共振增强` },
        hour: { boost: [genMe, '子时', '午时'].filter(Boolean), suppress: ['亥时', '巳时'].filter(Boolean), description: `时辰微光：${element}气旺之时（子/午）命星微明，可察天机` }
      };
      oa.celestial = { star, bond, resonance, jupiter: { currentPosition: null, effect: null }, ...oa.celestial };
    }
  } catch (err) {
    console.warn('[character.pre-save] 命星迁移失败:', err.message);
  }
  next();
});

// ═══════════════════════════════════════════
// 先天八字命盘自动排盘（Agent-H v1.0）
// ═══════════════════════════════════════════
characterSchema.pre('save', function(next) {
  try {
    if (!this.mingPan) return next();

    const { birthTime, daXianConfig } = this.mingPan;

    // 有 birthTime 但还没有 bazi → 触发自动排盘
    if (birthTime && !this.mingPan.bazi) {
      const baziEngine = require('../services/baziEngine');
      const realm = this.cultivation?.realm;
      const stepYears = baziEngine.getStepYearsByRealm(realm);
      const pan = baziEngine.deriveMingPan(birthTime, this.gender, stepYears, realm);
      this.mingPan = {
        birthTime,
        ...pan,
        daXianConfig: { stepYears }
      };
    }

    // 修为境界变化导致步长不匹配 → 重新排盘
    if (birthTime && this.mingPan.bazi && this.cultivation?.realm) {
      const baziEngine = require('../services/baziEngine');
      const expectedStepYears = baziEngine.getStepYearsByRealm(this.cultivation.realm);
      const currentStepYears = daXianConfig?.stepYears;
      if (currentStepYears && currentStepYears !== expectedStepYears) {
        const pan = baziEngine.deriveMingPan(birthTime, this.gender, expectedStepYears, this.cultivation.realm);
        this.mingPan = {
          birthTime,
          ...pan,
          daXianConfig: { stepYears: expectedStepYears }
        };
      }
    }
  } catch (err) {
    console.warn('[character.pre-save] 自动排盘失败:', err.message);
  }
  next();
});

// 添加复合索引（B2-2：势力变化检测性能优化）
characterSchema.index({ gameId: 1, 'core.worldConnection.faction': 1 });

module.exports = mongoose.model('Character', characterSchema);
