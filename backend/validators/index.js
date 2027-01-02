/**
 * 验证模式定义
 * 使用 Joi 定义各种请求的验证规则
 */

const Joi = require('joi');

// ============================================
// 共享子 schema（一处收口 · 判例㉑）
// ============================================

// ★TD-20261018-SCENEBORN：场景「出生时间」（八维**游戏内**时间 · 可空）。
//   ★为什么必须"要么 null、要么八键齐"，而不是 `.unknown(true).allow(null)`：
//     `models/shared/xiang-core.js` 的 `SpacetimeSchema` **每个子键都带 default** ⇒ 提交 `{}`
//     会被 mongoose cast **补成 {origin:1,…,year:1}**（同病灶逐字：`models/character.js:586-588`）
//     ⇒ ★「空 = 合法终态」会在**第一次保存时就破**（P3 反核 P0-2）。
//   故契约只有两种合法输入：①显式 `null` / 缺省（= 未设）②**八键齐且全为数字**。
//   ★`hour` = **辰位 0..11**（共用的 SpacetimeSchema 自身声明 max:23·Object 共用·本批不动它；
//     0..11 的界在**写口此处**硬守）。
//   ★`stripUnknown:true`（`middleware/validator.js:18`）⇒ 不在此声明就会被**静默剥掉**
//     —— 本仓同病已有三例（`freeMovement` / `hexagram.original` / `hexagram.shaoYongPosition`）。
const sceneBirthTimeSchema = Joi.alternatives().try(
  Joi.valid(null),
  Joi.object({
    origin: Joi.number().integer().min(1).required(),
    epoch: Joi.number().integer().min(1).required(),
    cycle: Joi.number().integer().min(1).required(),
    era: Joi.number().integer().min(1).required(),
    year: Joi.number().required(),
    month: Joi.number().integer().min(1).max(12).required(),
    day: Joi.number().integer().min(1).max(30).required(),
    hour: Joi.number().integer().min(0).max(11).required()
  }).unknown(false)
);

const realmStringList = (max, itemMax = 40) => Joi.array()
  .items(Joi.string().trim().min(1).max(itemMax))
  .max(max)
  .unique()
  .default([]);

const realmAuthorBlueprintSchema = Joi.object({
  passageKey: Joi.string().pattern(/^[a-z][a-z0-9-]{1,47}$/).required(),
  displayName: Joi.string().trim().max(24).allow('').default(''),
  discoveryMode: Joi.string().valid('open', 'observe', 'explore').default('open'),
  entryPrompt: Joi.string().trim().max(80).allow('').default(''),
  interactionMode: Joi.string().valid('terminal', 'explore').default('terminal'),
  clues: Joi.array().items(Joi.string().trim().min(1).max(12)).max(8).unique().default([]),
  enabled: Joi.boolean().required().default(true),
  dimension: Joi.string().valid('地底', '地表', '人境', '天际', '灵脉', '虚空').required(),
  theme: Joi.string().trim().min(1).max(40).required(),
  titleSuffix: Joi.string().valid('回音', '旧痕', '余光', '沉响').required(),
  motifs: Joi.array().items(Joi.string().trim().min(1).max(12)).min(1).max(6).unique().required(),
  atmosphere: Joi.string().valid('寒', '幽', '静', '明', '空').required(),
  evidenceRefs: Joi.array().items(Joi.string().trim().min(1).max(80)).min(1).max(8).unique().required(),
  scope: Joi.string().valid('save').required().default('save'),
  terminal: Joi.boolean().valid(true).required().default(true)
}).unknown(false);

const realmDesignSchema = Joi.alternatives().try(
  Joi.valid(null),
  Joi.object({
    authorBlueprints: Joi.array().items(realmAuthorBlueprintSchema).max(16).required().default([]),
    aiPolicy: Joi.object({
      mode: Joi.string().valid('off', 'assist', 'save_auto').required(),
      allowedDimensions: Joi.array().items(
        Joi.string().valid('地底', '地表', '人境', '天际', '灵脉', '虚空')
      ).max(6).unique().default([]),
      allowedThemes: realmStringList(16),
      allowedMotifs: realmStringList(32, 12),
      maxPassagesPerSave: Joi.number().integer().min(1).max(16).required(),
      interactionMode: Joi.string().valid('terminal', 'explore').default('terminal'),
      terminal: Joi.boolean().valid(true).required().default(true)
    }).unknown(false).required()
  }).unknown(false)
).custom((value, helpers) => {
  if (!value || !Array.isArray(value.authorBlueprints)) return value;
  const keys = value.authorBlueprints.map(item => item.passageKey);
  if (new Set(keys).size !== keys.length) return helpers.error('any.invalidPassageKeyUnique');
  return value;
}).messages({
  'any.invalidPassageKeyUnique': 'authorBlueprints.passageKey 必须唯一'
});

// ============================================
// 游戏相关验证
// ============================================

const gameSchemas = {
  // 创建游戏
  createGame: Joi.object({
    title: Joi.string().min(2).max(100).required()
      .messages({
        'string.empty': '游戏标题不能为空',
        'string.min': '游戏标题至少需要2个字符',
        'string.max': '游戏标题最多100个字符',
        'any.required': '游戏标题是必填项'
      }),
    subtitle: Joi.string().max(200).allow('', null)
      .messages({
        'string.max': '副标题最多200个字符'
      }),
    slug: Joi.string().alphanum().min(2).max(50).required()
      .messages({
        'string.empty': '游戏标识不能为空',
        'string.alphanum': '游戏标识只能包含字母和数字',
        'string.min': '游戏标识至少需要2个字符',
        'string.max': '游戏标识最多50个字符',
        'any.required': '游戏标识是必填项'
      }),
    description: Joi.string().max(1000).allow('', null),
    cover: Joi.string().uri().allow('', null),
    background: Joi.string().uri().allow('', null),
    worldSetting: Joi.string().max(10000).allow('', null),
    genre: Joi.string().max(50).allow('', null),
    tags: Joi.array().items(Joi.string().max(30)).max(10)
  }),

  // 更新游戏
  updateGame: Joi.object({
    title: Joi.string().min(2).max(100),
    subtitle: Joi.string().max(200).allow('', null),
    description: Joi.string().max(1000).allow('', null),
    cover: Joi.string().uri().allow('', null),
    background: Joi.string().uri().allow('', null),
    worldSetting: Joi.string().max(10000).allow('', null),
    genre: Joi.string().max(50).allow('', null),
    tags: Joi.array().items(Joi.string().max(30)).max(10)
  }),

  // 发布游戏
  publishGame: Joi.object({
    status: Joi.string().valid('published', 'draft').required()
  }),

  // ★G-2：开场编排写口（只写 config.opening；与 updateGame 的 4 字段链隔离）
  //   stripUnknown:true ⇒ 所有允许键必须显式声明（含实例 sceneId 兼容副本 / screens.bg/hold）
  updateOpening: Joi.object({
    version: Joi.number().integer().min(1).default(2),
    sequence: Joi.array().min(1).required().items(Joi.object({
      id: Joi.string().trim().min(1).max(64).required(),
      enabled: Joi.boolean().default(true),
      version: Joi.number().integer().min(1),
      sceneId: Joi.string().allow('', null),
      sceneRef: Joi.string().valid('start').allow('', null),
      match: Joi.object({
        sceneId: Joi.string().allow('', null),
        scenePrefixes: Joi.array().items(Joi.string().allow('')),
        any: Joi.boolean()
      }).unknown(false),
      screens: Joi.array().items(Joi.object({
        id: Joi.string().allow('', null),
        text: Joi.string().required(),
        speaker: Joi.string().allow('', null),
        emotionCG: Joi.string().allow('', null),
        bg: Joi.string().allow('', null),
        hold: Joi.number()
      }).unknown(false)),
      companionRef: Joi.string().allow('', null),
      beads: Joi.array().items(Joi.object({
        key: Joi.string().trim().min(1).required(),
        role: Joi.string().valid('scene', 'companion', 'player').required(),
        eventType: Joi.string().valid('event_trigger', 'experience', 'yaobian').required(),
        beadType: Joi.string().valid('scene', '').allow(null),
        title: Joi.string().allow('', null),
        summary: Joi.string().allow('', null),
        flesh: Joi.string().allow('', null)
      }).unknown(false))
    }).unknown(false))
  }).unknown(false)
};

// ============================================
// 对话相关验证
// ============================================

const dialogueSchemas = {
  // 发送消息
  // DC-04 FIX: 更新 schema 匹配实际请求体字段
  // 原 schema 仅声明 message/content/characterId/userSettings，
  // 前端实际发送 gameId/saveId/aiSettings/history/moduleType 等字段。
  // 因 Joi 默认允许未知字段（allowUnknown: true），之前可以跑通，
  // 但接口契约失去保护作用。现补全声明以使校验生效。
  sendMessage: Joi.object({
    message: Joi.string().min(1).max(2000).required()
      .messages({
        'string.empty': '消息内容不能为空',
        'string.min': '消息内容至少需要1个字符',
        'string.max': '消息内容最多2000个字符',
        'any.required': '消息内容是必填项'
      }),
    content: Joi.string().max(2000).allow('', null),
    // MULTI-DIALOGUE-P0: 新增对话模式，scene 模式不强制要求 characterId
    mode: Joi.string().valid('single', 'scene').default('single')
      .messages({
        'any.only': 'mode 必须是 single 或 scene'
      }),
    characterId: Joi.when('mode', {
      is: 'single',
      then: Joi.string().required().messages({
        'string.empty': '角色ID不能为空',
        'any.required': '角色ID是必填项'
      }),
      otherwise: Joi.string().allow('', null)
    }),
    gameId: Joi.string().allow('', null),
    saveId: Joi.string().allow('', null),
    // DC-03 关联：aiSettings 统一命名为 aiSettings（原 userSettings 已废弃）
    aiSettings: Joi.object({
      apiKey: Joi.string().allow('', null),
      apiUrl: Joi.string().uri().allow('', null),
      model: Joi.string().allow('', null),
      parameters: Joi.object({
        temperature: Joi.number().min(0).max(2),
        // ★TD-AITRUNC-P2 前后端上限对齐（2026-09-23 · INV §五 修法8）：此上限**必须与两处一致**——
        //   ① `backend/models/userAIConfig.js:42` `maxTokens:{min:100, max:8000}`（Mongoose 校验器，超限 save 失败）
        //   ② 前端设置页 Cap：`public/js/settings/ai-config-editor/ai-config-editor.js:286`（滑块 max="8000"）
        //      + `ai-config-editor-module.js:108`（模块覆盖输入 max="8000"）
        //   ★为什么必须一致：三处不一致 ⇒ **前端让你填 X，后端静默拒绝（400）或反之**——
        //     旧值是 `max(32000)`：前端最多只能填 8000（滑块物理上限），后端却写到 32000，
        //     等于**后端放行一个前端永远发不出的值**；若有人绕过 UI 直传 20000，Joi 放行 → Mongoose
        //     `save()` 校验失败 → 报错点离用户操作十万八千里。★现统一取 8000（改上限=改这三处，别只改一处）。
        //   ★漂移告警（本仓血案：两处数字不同但都"看着对"）：前端头两侧（Joi 与 slider）无法同源引用，
        //     只会**悄悄漂移**——故加判据锚把中线钉住：`backend/tests/reasoning-effort-passthrough.test.js`
        //     「★前后端上限对齐：maxTokens=8000 过 / 8001 拒」；只改此数 ⇒ 该用例**必红**。
        maxTokens: Joi.number().integer().min(1).max(8000),
        topP: Joi.number().min(0).max(1),
        presencePenalty: Joi.number().min(-2).max(2)
      }).optional(),
      memory: Joi.object().optional(),
      // ★★TD-AITRUNC-P2（2026-09-23 · INV-20260923-AITRUNC §一 B1 / §五 修法1）：
      //   思维链配置**必须在这里声明**。形状按前端实际发的申报（唯一出处 `models/userAIConfig.js:70-74`
      //   `chainOfThought:{enabled, effort, showThinking}`；前端构造点 `ai-config-editor.js:713-717`，
      //   发送点 `public/js/main-window/dialogue-service.js:305/320/338`）。
      //   ★★不加这条 ⇒ `middleware/validator.js:18` 的 `stripUnknown:true` **静默剥掉** ⇒
      //     `dialogueService.js:892` 的 `const cot = settings.chainOfThought` **恒 undefined** ⇒
      //     :893-903 的 thinking/reasoning_effort 分支**永不进入** ⇒ 思考永为 DeepSeek API 默认
      //     （enabled + high）⇒ ★**玩家设置页的 CoT 开关/降档对对话链完全无效**（前科同族：本文件
      //     `:854` 附近自陈「validator 过滤合法字段」类血案；INV §三 09-23 实证 5 次推理耗尽）。
      //   ★`optional()`：纯兼容性——旧前端/旧存档不带此字段时不得因它 400；
      //     不带 = 走 API 默认（与旧行为一致，非"关闭"）。
      //   ★effort 只收官方值 high/max（对话链也只透传这两个，见上面调用点注释）；showThinking 只落配置不参与请求体。
      //   ★为什么是这三个键而不是别的：schema 是**契约面**，形状以 `models/userAIConfig.js` 为准（判例㉑ 单口径）。
      chainOfThought: Joi.object({
        enabled: Joi.boolean(),
        effort: Joi.string().valid('high', 'max'),
        showThinking: Joi.boolean()
      }).optional(),
      context: Joi.object({
        rawDialogue: Joi.object({
          enabled: Joi.boolean().optional(),
          rounds: Joi.number().integer().min(0).max(50).optional()
        }).optional(),
        tokenBudget: Joi.number().integer().min(0).optional()
      }).optional()
    }).optional(),
    history: Joi.array().items(Joi.object()).max(100).optional(),
    moduleType: Joi.string().valid('dialogue', 'memory', 'experience').default('dialogue'),
    isExperienceGeneration: Joi.boolean().optional(),
    contextRounds: Joi.number().integer().min(1).max(50).default(1),
    clientMessageId: Joi.string().optional().allow(null, ''),
    // 千目凝珠 Phase 0（TD-P2）：场景模式剧本师路径开关，仅 mode='scene' 时生效
    useScriptwriterMode: Joi.boolean().default(false),
    // 保留旧字段兼容
    userSettings: Joi.object().optional()
  })
};

// ============================================
// 角色相关验证
// ============================================

const characterSchemas = {
  // 创建角色
  createCharacter: Joi.object({
    _id: Joi.string(),
    id: Joi.string(),
    characterId: Joi.string(),
    gameId: Joi.string().allow('', null),
    // TD-FACTION-P2-3（2026-09-09 修复）：创建亦接受势力引用（此前只有 updateCharacter 有·create 被剥离 → 角色进势力但 memberIds 漂移·轩辕承案）
    factionId: Joi.string().allow(null, ''),
    factionRole: Joi.string().valid('rogue', 'member', 'leader').allow(null, ''),
    // TD-FACTIONREL-RANK：谱系称号（身份层·用名非ID·对应 Faction.memberRoles[].name）
    factionTitle: Joi.string().allow(null, '').max(30),
    name: Joi.string().min(1).max(50).required()
      .messages({
        'string.empty': '角色名称不能为空',
        'string.max': '角色名称最多50个字符',
        'any.required': '角色名称是必填项'
      }),
    description: Joi.string().max(500).allow('', null),
    avatar: Joi.string().uri().allow('', null),
    personality: Joi.string().max(1000).allow('', null),
    background: Joi.string().max(2000).allow('', null),
    greeting: Joi.string().max(200).allow('', null),
    scenario: Joi.string().max(1000).allow('', null),
    exampleDialogs: Joi.string().max(2000).allow('', null),
    core: Joi.object().unknown(true),
    congenital: Joi.object().unknown(true),
    mingPan: Joi.object().unknown(true),
    observationProtocol: Joi.object().unknown(true),
    acquired: Joi.object({
      currentHexagram: Joi.string().allow('', null),
      yaoOffsets: Joi.object().unknown(true),
      trajectory: Joi.array(),
      detailLevel: Joi.object({
        type: Joi.string().valid('full', 'medium', 'minimal'),
        description: Joi.string().allow('', null),
        tokens: Joi.number().integer().min(0)
      })
    }).unknown(true),
    relationship: Joi.object().unknown(true),
    examples: Joi.object().unknown(true),
    visual: Joi.object().unknown(true),
    lorebook: Joi.object().unknown(true),
    injection: Joi.object().unknown(true),
    meta: Joi.object().unknown(true)
  }),

  // 更新角色
  updateCharacter: Joi.object({
    _id: Joi.string(),
    id: Joi.string(),
    characterId: Joi.string(),
    gameId: Joi.string().allow('', null),
    // TD-FACTION-P2-3（2026-08-19）：势力引用字段（rogue/member/leader 三态；散修=factionId null）
    factionId: Joi.string().allow(null, ''),
    factionRole: Joi.string().valid('rogue', 'member', 'leader').allow(null, ''),
    // TD-FACTIONREL-RANK：谱系称号（身份层·用名非ID·对应 Faction.memberRoles[].name）
    factionTitle: Joi.string().allow(null, '').max(30),
    name: Joi.string().min(1).max(50),
    description: Joi.string().max(500).allow('', null),
    avatar: Joi.string().uri().allow('', null),
    personality: Joi.string().max(1000).allow('', null),
    background: Joi.string().max(2000).allow('', null),
    greeting: Joi.string().max(200).allow('', null),
    scenario: Joi.string().max(1000).allow('', null),
    exampleDialogs: Joi.string().max(2000).allow('', null),
    core: Joi.object().unknown(true),
    congenital: Joi.object().unknown(true),
    mingPan: Joi.object().unknown(true),
    observationProtocol: Joi.object().unknown(true),
    acquired: Joi.object({
      currentHexagram: Joi.string().allow('', null),
      yaoOffsets: Joi.object().unknown(true),
      trajectory: Joi.array(),
      detailLevel: Joi.object({
        type: Joi.string().valid('full', 'medium', 'minimal'),
        description: Joi.string().allow('', null),
        tokens: Joi.number().integer().min(0)
      })
    }).unknown(true),
    relationship: Joi.object().unknown(true),
    examples: Joi.object().unknown(true),
    visual: Joi.object().unknown(true),
    lorebook: Joi.object().unknown(true),
    injection: Joi.object().unknown(true),
    meta: Joi.object().unknown(true)
  }),

  // 更新好感度
  updateFavor: Joi.object({
    favor: Joi.number().min(-100).max(100).required()
      .messages({
        'number.base': '好感度必须是数字',
        'number.min': '好感度不能低于-100',
        'number.max': '好感度不能高于100',
        'any.required': '好感度是必填项'
      })
  })
};

// ============================================
// 记忆相关验证
// ============================================

const memorySchemas = {
  // 创建记忆
  createMemory: Joi.object({
    content: Joi.string().min(1).max(1000).required()
      .messages({
        'string.empty': '记忆内容不能为空',
        'string.max': '记忆内容最多1000个字符',
        'any.required': '记忆内容是必填项'
      }),
    type: Joi.string().valid('short', 'long', 'core').default('short'),
    importance: Joi.number().min(1).max(10).default(5),
    tags: Joi.array().items(Joi.string().max(20)).max(5)
  }),

  // 更新记忆
  updateMemory: Joi.object({
    content: Joi.string().min(1).max(1000),
    importance: Joi.number().min(1).max(10),
    tags: Joi.array().items(Joi.string().max(20)).max(5)
  })
};

// ============================================
// 图库相关验证
// ============================================

const gallerySchemas = {
  // 添加图片
  addImage: Joi.object({
    gameId: Joi.string().required()
      .messages({
        'string.empty': '游戏ID不能为空',
        'any.required': '游戏ID是必填项'
      }),
    name: Joi.string().min(1).max(100).required()
      .messages({
        'string.empty': '图片名称不能为空',
        'any.required': '图片名称是必填项'
      }),
    url: Joi.string().uri().required()
      .messages({
        'string.uri': '图片URL格式不正确',
        'any.required': '图片URL是必填项'
      }),
    type: Joi.string().valid('background', 'character', 'cg', 'ui').default('background'),
    tags: Joi.array().items(Joi.string().max(30)).max(10),
    description: Joi.string().max(500).allow('', null),
    characterId: Joi.string().allow('', null),
    characterName: Joi.string().max(50).allow('', null)
  })
};

// ============================================
// 设置相关验证
// ============================================

const settingSchemas = {
  // 更新AI设置
  updateAISettings: Joi.object({
    apiKey: Joi.string().min(10).required()
      .messages({
        'string.empty': 'API密钥不能为空',
        'string.min': 'API密钥格式不正确',
        'any.required': 'API密钥是必填项'
      }),
    apiUrl: Joi.string().uri().required()
      .messages({
        'string.uri': 'API URL格式不正确',
        'any.required': 'API URL是必填项'
      }),
    model: Joi.string().min(1).required()
      .messages({
        'string.empty': '模型名称不能为空',
        'any.required': '模型名称是必填项'
      })
  }),

  // 测试AI连接
  // MULTI-DIALOGUE-P0: 测试连接由后端读取数据库配置，body 可为空；也兼容前端显式传参
  testAIConnection: Joi.object({
    apiKey: Joi.string().allow('', null),
    apiUrl: Joi.string().uri().allow('', null),
    model: Joi.string().allow('', null)
  })
};

// ============================================
// 用户相关验证
// ============================================

const userSchemas = {
  // 用户注册
  register: Joi.object({
    username: Joi.string().alphanum().min(3).max(20).required()
      .messages({
        'string.empty': '用户名不能为空',
        'string.alphanum': '用户名只能包含字母和数字',
        'string.min': '用户名至少需要3个字符',
        'string.max': '用户名最多20个字符',
        'any.required': '用户名是必填项'
      }),
    password: Joi.string().min(6).max(100).required()
      .messages({
        'string.empty': '密码不能为空',
        'string.min': '密码至少需要6个字符',
        'any.required': '密码是必填项'
      }),
    email: Joi.string().email().allow('', null)
  }),

  // 用户登录
  login: Joi.object({
    username: Joi.string().required()
      .messages({
        'string.empty': '用户名不能为空',
        'any.required': '用户名是必填项'
      }),
    password: Joi.string().required()
      .messages({
        'string.empty': '密码不能为空',
        'any.required': '密码是必填项'
      })
  })
};

// ============================================
// 存档相关验证
// ============================================

const userSaveSchemas = {
  // 创建存档
  createSave: Joi.object({
    name: Joi.string().min(1).max(100).required()
      .messages({
        'string.empty': '存档名称不能为空',
        'string.max': '存档名称最多100个字符',
        'any.required': '存档名称是必填项'
      }),
    description: Joi.string().max(500).allow('', null),
    gameId: Joi.string().required()
      .messages({
        'string.empty': '游戏ID不能为空',
        'any.required': '游戏ID是必填项'
      }),
    data: Joi.object().optional(),
    isAutoSave: Joi.boolean().default(false),
    characterId: Joi.string().allow('', null),
    chapterId: Joi.string().allow('', null),
    // ★★TD-20261016-PROLOGUE-FRAME（2026-10-16·**同一个病的第三例**）：出生点第①段「玩家自选」
    //   —— ★声明面与消费面不同步（与 S-49/S-21「备了没挑」同族：**用户能选 ⇒ 但静默无效**）：
    //     · 前端**确实发**：`public/js/world-entrance/save-manager.js:132,155`（新游戏场景下拉 ⇒ startSceneId）；
    //     · 后端**确实读**：`routes/userSaves.js:283` 解构 `startSceneId` ⇒ 交
    //       `services/startSceneResolver.resolveStartScene`（三段优先级第①段）；
    //     · ★但本 schema 原先**未声明**该键 ∧ `middleware/validator.js:18 stripUnknown:true`
    //       ⇒ **静默剥掉**（不是 400）⇒ handler 恒拿 `undefined` ⇒ 出生点**永远落第②段**（isStartScene）。
    //   ★修法 = 补声明（照本 schema 同类可选键写法：`.allow('', null)` ⇒ 空串仍视作"未指定"）；
    //     ★三段优先级语义**一字未改**（玩家自选 > `isStartScene` > 深度≥2 第一格），只是让它**可达**。
    startSceneId: Joi.string().allow('', null)
  }),

  // 推进时间
  advanceTime: Joi.object({
    advanceHours: Joi.number().integer().min(1).max(24).default(1)
      .messages({
        'number.base': '推进小时数必须是整数',
        'number.min': '推进小时数至少为1',
        'number.max': '推进小时数最多为24'
      })
  })
};

// ============================================
// 场景相关验证
// ============================================

const sceneSchemas = {
  // 创建场景
  // 字段名必须与 backend/models/scene.js 保持一致；前端 scene-editor.js 实际发送 sceneName / sceneTags / parentPath 等
  createScene: Joi.object({
    // GW-013 工序3 创建质量门：格式校验（小写拼音段）+ 占位名黑名单（落库即 immutable，入口必须守住）
    sceneId: Joi.string().min(1).max(100).required()
      .pattern(/^[a-z0-9_]+(\/[a-z0-9_]+)*$/)
      .custom((value, helpers) => {
        const lastSeg = value.split('/').pop();
        if (['new_scene', 'untitled', 'scene', 'default'].includes(lastSeg)) {
          return helpers.error('any.invalidPlaceholder');
        }
        return value;
      })
      .messages({
        'string.empty': '场景ID不能为空',
        'any.required': '场景ID是必填项',
        'string.pattern.base': '场景ID只允许小写字母/数字/下划线/斜杠分段（落库后不可更改）',
        'any.invalidPlaceholder': '占位名（new_scene/untitled/scene/default）禁止落库——请用拼音建议或手动命名'
      }),
    sceneName: Joi.string().min(1).max(100).required()
      .messages({
        'string.empty': '场景名称不能为空',
        'any.required': '场景名称是必填项'
      }),
    description: Joi.string().max(2000).allow('', null),
    parentPath: Joi.string().allow('', null),
    // GW-013 C+：层级权威字段（未给出时模型从 sceneId 初始推导）
    parentRef: Joi.string().allow('', null),
    deprecated: Joi.boolean().default(false),
    adjacentScenes: Joi.array().items(Joi.object({
      sceneId: Joi.string().required(),
      direction: Joi.string().allow('', null),
      directionName: Joi.string().allow('', null),
      distance: Joi.string().allow('', null),
      transitionText: Joi.string().allow('', null),
      timeCost: Joi.number().default(1),
      condition: Joi.string().allow('', null),
      alternativeText: Joi.object().allow(null),
      waypoints: Joi.array().items(Joi.object({ x: Joi.number(), y: Joi.number() })),
      lineType: Joi.string().valid('solid', 'dashed', 'glow', 'hidden').default('solid')
    })).max(20),
    // type / imageUrl / backgroundImage 已删除：模型未定义，属虚假契约（66-02 号治理，TD-2026-0717-WDG-PHASE1 批次 C）
    backgroundCG: Joi.object().allow(null),
    sceneTags: Joi.array().items(
      Joi.string().valid('trading', 'quest', 'rest', 'cultivation', 'access_control', 'info', 'social').max(30)
    ).max(10),
    isStartScene: Joi.boolean().default(false),
    // ★★件 2（世界书第一批·D9）：补 `freeMovement` 声明 —— ★"静默剥键"**第三例**
    //   前端发：`public/js/scene-editor/scene-ops.js:114` `freeMovement: …checked || false`
    //   后端真读：`services/timeEngine.js:618`（免耗辰判据）· `sceneTopologyService.js:203/:241`
    //   而本 schema 原先 **grep 0 命中** ∧ `middleware/validator.js:18 stripUnknown:true`
    //   ⇒ ★**编辑器的"自由移动"复选框永远写不进库**（真库 true=2/false=86）
    freeMovement: Joi.boolean().default(false),
    x: Joi.number().default(0),
    y: Joi.number().default(0),
    // ★P2-γ-1.5：x/y 的编辑器画布宽高比（fluid 视口坐标契约）；旧数据无此键
    editorAspect: Joi.number().min(0.1).max(10).allow(null),
    // ★D-7A（雷 2026-10-28 定音 G3）：世界地图锚 0..1（相对世界底图）；旧/未标 = null
    worldAnchor: Joi.object({
      x: Joi.number().min(0).max(1).required(),
      y: Joi.number().min(0).max(1).required(),
      mapAspect: Joi.number().min(0.1).max(10).allow(null)
    }).allow(null),
    accessMode: Joi.string().valid('hard', 'soft', 'open').default('open'),
    hourlyAtmosphere: Joi.object().allow(null),
    historicalAura: Joi.object().allow(null),
    customIconUrl: Joi.string().uri().allow('', null),
    iconScale: Joi.number().min(0).max(10).default(1.0),
    hexagram: Joi.object({
      name: Joi.string().allow('', null),
      symbol: Joi.string().allow('', null),
      upperTrigram: Joi.string().allow('', null),
      lowerTrigram: Joi.string().allow('', null),
      primordialNumber: Joi.number().allow(null),
      upperNote: Joi.string().allow('', null),
      // ★★A-2（TD-20261016-OPENING-ARCH §7.2）：Joi 也必须声明（★只补 mongoose 等于没补 —— **Joi 先剥**）
      original: Joi.string().allow('', null),
      shaoYongPosition: Joi.string().allow('', null)
    }).allow(null),
    sixViews: Joi.array().items(Joi.object({
      dimension: Joi.string().allow('', null),
      description: Joi.string().allow('', null)
    })),
    bearing: Joi.string().allow('', null),
    parentYao: Joi.number().integer().min(0).max(5).allow(null),
    isCutoff: Joi.boolean().allow(null),
    // ★TD-20261026-S0A：六爻入叙事开关（null 视同 off·向后兼容旧文档）
    sixViewPrompt: Joi.string().valid('off', 'on').allow(null),
    realmDesign: realmDesignSchema,
    depth: Joi.number().integer().min(1).max(9).allow(null),
    openHours: Joi.array().items(Joi.number()),
    defaultCharacters: Joi.array().items(Joi.string()),
    interactableObjects: Joi.array().items(Joi.object({
      objectId: Joi.string().allow('', null),
      name: Joi.string().allow('', null),
      description: Joi.string().allow('', null),
      interactable: Joi.boolean().default(true),
      linkedCharacter: Joi.string().allow('', null)
    })),
    // ★TD-20261018-SCENEBORN：出生时间（可空 or 八键齐·详见文件头 sceneBirthTimeSchema 的"为什么"）
    birthTime: sceneBirthTimeSchema
  }),

  // 更新场景（scene-editor.js 前端发送的完整字段）
  updateScene: Joi.object({
    // GW-013：sceneId/parentRef 允许携带（编辑器回传完整文档），异值由路由拒绝（immutable/移动走专用接口）
    sceneId: Joi.string().min(1).max(100),
    sceneName: Joi.string().min(1).max(100),
    description: Joi.string().max(2000).allow('', null),
    parentPath: Joi.string().allow('', null),
    parentRef: Joi.string().allow('', null),
    deprecated: Joi.boolean(),
    adjacentScenes: Joi.array().items(Joi.object({
      sceneId: Joi.string().required(),
      direction: Joi.string().allow('', null),
      directionName: Joi.string().allow('', null),
      distance: Joi.string().allow('', null),
      transitionText: Joi.string().allow('', null),
      timeCost: Joi.number().default(1),
      condition: Joi.string().allow('', null),
      alternativeText: Joi.object().allow(null),
      waypoints: Joi.array().items(Joi.object({ x: Joi.number(), y: Joi.number() })),
      lineType: Joi.string().valid('solid', 'dashed', 'glow', 'hidden').default('solid')
    })).max(20),
    // type / imageUrl / backgroundImage 已删除：模型未定义，属虚假契约（66-02 号治理，TD-2026-0717-WDG-PHASE1 批次 C）
    backgroundCG: Joi.object().allow(null),
    sceneTags: Joi.array().items(
      Joi.string().valid('trading', 'quest', 'rest', 'cultivation', 'access_control', 'info', 'social').max(30)
    ).max(10),
    isStartScene: Joi.boolean(),
    // ★TD-20261018-SCENEBORN：出生时间（**PUT 支**）—— ★与 createScene 是**两处都必须声明**
    //   （`middleware/validator.js:18 stripUnknown:true` ⇒ 只补一处等于没补；同病前三例见文件头）。
    birthTime: sceneBirthTimeSchema,
    // ★★件 2（世界书第一批·D9）：同上 · PUT 支（★两处**都必须**声明 —— 只补一处等于没补）
    freeMovement: Joi.boolean(),
    x: Joi.number().integer(),
    y: Joi.number().integer(),
    // ★P2-γ-1.5：x/y 的编辑器画布宽高比（fluid 视口坐标契约）；旧数据无此键
    editorAspect: Joi.number().min(0.1).max(10).allow(null),
    // ★D-7A（雷 2026-10-28 定音 G3）：世界地图锚 0..1（相对世界底图）；旧/未标 = null
    worldAnchor: Joi.object({
      x: Joi.number().min(0).max(1).required(),
      y: Joi.number().min(0).max(1).required(),
      mapAspect: Joi.number().min(0.1).max(10).allow(null)
    }).allow(null),
    hourlyAtmosphere: Joi.object().allow(null),
    historicalAura: Joi.object().allow(null),
    accessMode: Joi.string().valid('hard', 'soft', 'open'),
    customIconUrl: Joi.string().uri().allow('', null),
    iconScale: Joi.number().min(0).max(10),
    hexagram: Joi.object({
      name: Joi.string().allow('', null),
      symbol: Joi.string().allow('', null),
      upperTrigram: Joi.string().allow('', null),
      lowerTrigram: Joi.string().allow('', null),
      primordialNumber: Joi.number().allow(null),
      upperNote: Joi.string().allow('', null),
      // ★★A-2（TD-20261016-OPENING-ARCH §7.2）：Joi 也必须声明（★只补 mongoose 等于没补 —— **Joi 先剥**）
      original: Joi.string().allow('', null),
      shaoYongPosition: Joi.string().allow('', null)
    }).allow(null),
    sixViews: Joi.array().items(Joi.object({
      dimension: Joi.string().allow('', null),
      description: Joi.string().allow('', null)
    })),
    bearing: Joi.string().allow('', null),
    parentYao: Joi.number().integer().min(0).max(5).allow(null),
    isCutoff: Joi.boolean().allow(null),
    // ★TD-20261026-S0A：PUT 支（★两处都必须声明 —— 只补一处等于没补；middleware stripUnknown:true）
    sixViewPrompt: Joi.string().valid('off', 'on').allow(null),
    realmDesign: realmDesignSchema,
    depth: Joi.number().integer().min(1).max(9).allow(null),
    openHours: Joi.array().items(Joi.number()),
    defaultCharacters: Joi.array().items(Joi.string()),
    interactableObjects: Joi.array().items(Joi.object({
      objectId: Joi.string().allow('', null),
      name: Joi.string().allow('', null),
      description: Joi.string().allow('', null),
      interactable: Joi.boolean().default(true),
      linkedCharacter: Joi.string().allow('', null)
    }))
  })
};

// ============================================
// 日程自动应用验证
// ============================================

const scheduleAutoApplySchemas = {
  apply: Joi.object({
    saveId: Joi.string().allow('', null),
    characterIds: Joi.array().items(Joi.string()).default([]),
    mode: Joi.string().valid('fill_empty', 'overwrite').default('fill_empty')
  })
};

// ============================================
// 世界书验证
// ============================================

const worldbookSchemas = {
  createEntry: Joi.object({
    name: Joi.string().min(1).max(100).required()
      .messages({ 'string.empty': '条目名称不能为空', 'any.required': '条目名称是必填项' }),
    keys: Joi.alternatives().try(
      Joi.array().items(Joi.string().min(1)).min(1),
      Joi.string().min(1)
    ).required()
      .messages({ 'alternatives.match': '至少需要设置一个触发关键词' }),
    content: Joi.string().min(1).max(50000).required()
      .messages({ 'string.empty': '条目内容不能为空', 'any.required': '条目内容是必填项' }),
    enabled: Joi.boolean().default(true),
    priority: Joi.number().integer().min(0).max(10000).default(100),
    matchType: Joi.string().valid('contains', 'exact', 'regex').default('contains'),
    caseSensitive: Joi.boolean().default(false),
    insertPosition: Joi.string().valid('system', 'user', 'assistant').default('system'),
    depth: Joi.number().integer().min(0).max(10).default(0),
    group: Joi.string().max(50).allow('', null),
    comment: Joi.string().max(500).allow('', null)
  }),

  updateEntry: Joi.object({
    name: Joi.string().min(1).max(100),
    keys: Joi.alternatives().try(
      Joi.array().items(Joi.string().min(1)),
      Joi.string().min(1)
    ),
    content: Joi.string().min(1).max(50000),
    enabled: Joi.boolean(),
    priority: Joi.number().integer().min(0).max(10000),
    matchType: Joi.string().valid('contains', 'exact', 'regex'),
    caseSensitive: Joi.boolean(),
    insertPosition: Joi.string().valid('system', 'user', 'assistant'),
    depth: Joi.number().integer().min(0).max(10),
    group: Joi.string().max(50).allow('', null),
    comment: Joi.string().max(500).allow('', null)
  })
};

// ============================================
// 全局设置验证
// ============================================

const globalSettingSchemas = {
  updateSettings: Joi.object({
    apiKey: Joi.string().min(10).allow('', null),
    apiUrl: Joi.string().uri().allow('', null),
    model: Joi.string().min(1).allow('', null)
    // SETTINGS-P2-2026-0722: promptTemplates 校验已拆除
  })
};

// ============================================
// 用户角色验证
// ============================================

const userCharacterSchemas = {
  // 创建用户角色
  createUserCharacter: Joi.object({
    name: Joi.string().min(1).max(50).required()
      .messages({
        'string.empty': '角色名称不能为空',
        'any.required': '角色名称是必填项'
      }),
    title: Joi.string().max(50).allow('', null),
    gender: Joi.string().valid('male', 'female', 'unknown').default('unknown'),
    // PC-7（TD-PLAYERCHAR-PC7·A①'·雷 2026-09-10 定音）：`age` 口径收口——
    //   ①口径分叉（模型 type:String 是数据权威）+ 页面默认值/placeholder 击穿校验 → 建档必 400。
    //   ②`allow('', null)` 解锁「留空」（原 `number()` 不收空串 → 页面不填年龄必炸）。
    //   ③**删 `.default(18)`**（§七-B①「不替玩家编造年龄」：模型无 age 默认值，`if (this.age)` 两处守卫自然跳过）。
    //   ④**保留 `number().integer()`**：'18' 由 Joi 转数字 18 → Mongoose 按 String 存 '18'。
    //     判例「placeholder 就是契约」——消费方 ScriptwriterAgent `_buildScriptPrompt` 的 `${age}岁`（原 :471） 与
    //     userCharacter `generatePrompt` 的 `年龄：${age}`（原 :467）**自己会补「岁」**；放行 '18岁' 会渲染成「18岁岁」
    //     （把 400 换成两条 AI 链里的错字，更坏）→故 '18岁' **仍然 400**（错的就是错的）。
    age: Joi.number().integer().min(0).max(10000).allow('', null),
    race: Joi.string().max(50).allow('', null),
    origin: Joi.string().max(100).allow('', null),
    location: Joi.string().max(100).allow('', null),
    // M-1（TD-20260918-BATCHM·2026-09-18）：两壳 `cultivation` 收口为对象形
    //   `{realm, stage, stageProgress}` ⇒ 本处必须放行对象形（否则对象形被 Joi 判 400）。
    // ★BATCH-M 第二轮补修（2026-09-18·P0 裁定「撤回 R2·改走入口收口」）：**只收对象**
    //   ——字符串形态在此**响亮拒绝（400）**。
    //   理由：基座已把两壳统一为**对象形**；若仍收字符串，写入会被基座 `realm` 的
    //     `default:'凡人'` 水合成「凡人」= **静默错值**（P3 的 D-8）。
    //   P0 令 §一.4 禁「写入侧静默钳制」⇒ 正解是**入口响亮拒绝**，不是就地强转。
    //   ★空值口径：留空**不送**该字段（页面 `buildScalarFields` 的「有效值才送」），
    //     或送对象 `{realm:''}`；`null` 由 `allow(null)` 保留为「显式清空」；
    //     而裸空串 `''` **不再是合法形**（它正是"字符串再入口"本身）⇒ 400。
    //   **不**在写入侧做任何形状转换（判例㉑「一个概念一个出口」）。
    cultivation: Joi.object({
      realm: Joi.string().max(50).allow('', null),
      stage: Joi.number().allow(null),
      stageProgress: Joi.number().allow(null)
    }).unknown(true).allow(null),
    spiritRoot: Joi.string().max(100).allow('', null),
    cultivationMethod: Joi.string().max(100).allow('', null),
    appearance: Joi.string().max(2000).allow('', null),
    personality: Joi.string().max(1000).allow('', null),
    background: Joi.string().max(2000).allow('', null),
    goal: Joi.string().max(500).allow('', null),
    // PC-7（A2·§七-C①）：去掉 `.uri()` 硬约束——模型 `avatar: {type:String, default:''}` 本无 uri 约束，
    // 而页面 placeholder「图片链接」的语义宽于 `.uri()`（无前端校验、无提示）→ 填 `/uploads/x.png` 即 400。
    // 安全责任移到前端渲染面（user-character.html B4：轻校验 + innerHTML 转义）。
    avatar: Joi.string().max(500).allow('', null),
    color: Joi.string().max(20).allow('', null),
    // PC-7（A3·§七-D①）：长度口径统一到**模型** `maxlength:3000`（原 5000 严于模型=分叉）。
    // 与前端 B6 `#formPrompt maxlength="3000"` **必须同时落地**——否则 Joi 放过而 Mongoose 拒绝 → 500（比 400 坏）。
    prompt: Joi.string().max(3000).allow('', null),
    // PC-1（TD-PLAYERCHAR-PC1·判例③·2026-09-10）：势力身份三字段——validateBody 以 stripUnknown:true 过滤，
    // 不在 Schema 声明即被静默剥掉（"白名单杀手"高发区之一：Joi 层）。语义对齐 Character 同名三字段。
    factionId: Joi.string().allow('', null),
    factionRole: Joi.string().valid('rogue', 'member', 'leader').allow(null),
    factionTitle: Joi.string().max(50).allow('', null),
    // ★2026-11-17（雷裁·甲-1 派生索引）：relationshipTags 直写口**退役**——
    //   开场关系只经**潜龙珠关系珠**（M4 写序：珠先写→标签后写·yaobianBeadId 回链·
    //   `routes/qianlong.js:855-885`）派生到角色文档；本 Joi 不再收 relationshipTags
    //   （stripUnknown 剥除·防双写分叉·74「标签索引唯一权威在角色文档」）。
    // PC-7（A4·判例「存在的分支必须可达」）：V3 四对象字段原**不声明** → 被 stripUnknown 剥掉
    // → routes/userCharacters `POST /` 路由的 `if (core) createData.core = core` 四行（原 :159-162）成**死分支**。
    // 形状**逐字照抄 NPC 侧既有写法**（本文件 `createCharacter`（原 :156-159）/ `updateCharacter`（原 :197-200）），勿自创。
    // 宽校验（`unknown(true)`）：只解「被剥」，不新增 400 面（判例③ 反面教训）。
    core: Joi.object().unknown(true),
    congenital: Joi.object().unknown(true),
    observationProtocol: Joi.object().unknown(true),
    mingPan: Joi.object().unknown(true),
    isActive: Joi.boolean().default(false)
  }),

  // 更新用户角色
  updateUserCharacter: Joi.object({
    name: Joi.string().min(1).max(50),
    title: Joi.string().max(50).allow('', null),
    gender: Joi.string().valid('male', 'female', 'unknown'),
    // PC-7（A5·施工令 §四.6「一次只改口径一处」）：与 createUserCharacter **同口径落地**，
    // 不许只改建档口（否则「建档修好了、编辑又炸」）。四处（age/avatar/prompt/四对象）逐字对齐。
    age: Joi.number().integer().min(0).max(10000).allow('', null),
    race: Joi.string().max(50).allow('', null),
    origin: Joi.string().max(100).allow('', null),
    location: Joi.string().max(100).allow('', null),
    // M-1（TD-20260918-BATCHM·2026-09-18）：与 createUserCharacter **同口径落地**
    //   （判例「不许只改建档口」）：对象形 `{realm, stage, stageProgress}` 放行。
    // ★BATCH-M 第二轮补修：与建档口**逐字同口径**——**只收对象**，字符串形态 400 响亮拒绝
    //   （理由同 createUserCharacter 处的 D-8 证伪·P0 令 §一.4 禁写入侧静默钳制）。
    cultivation: Joi.object({
      realm: Joi.string().max(50).allow('', null),
      stage: Joi.number().allow(null),
      stageProgress: Joi.number().allow(null)
    }).unknown(true).allow(null),
    spiritRoot: Joi.string().max(100).allow('', null),
    cultivationMethod: Joi.string().max(100).allow('', null),
    appearance: Joi.string().max(2000).allow('', null),
    personality: Joi.string().max(1000).allow('', null),
    background: Joi.string().max(2000).allow('', null),
    goal: Joi.string().max(500).allow('', null),
    avatar: Joi.string().max(500).allow('', null),
    color: Joi.string().max(20).allow('', null),
    prompt: Joi.string().max(3000).allow('', null),
    // PC-1：势力身份三字段（同 createUserCharacter·stripUnknown 防护）
    factionId: Joi.string().allow('', null),
    factionRole: Joi.string().valid('rogue', 'member', 'leader').allow(null),
    factionTitle: Joi.string().max(50).allow('', null),
    // ★2026-11-17（雷裁·甲-1 派生索引）：relationshipTags 直写口**退役**（同 createUserCharacter·
    //   开场关系只经潜龙珠关系珠派生·M4 写序·防双写分叉）。
    // PC-7（A5）：四对象同 createUserCharacter（同口径·同形状）
    core: Joi.object().unknown(true),
    congenital: Joi.object().unknown(true),
    observationProtocol: Joi.object().unknown(true),
    mingPan: Joi.object().unknown(true),
    isActive: Joi.boolean()
  })
};

// ============================================
// 编年史验证
// ============================================

const chronicleSchemas = {
  // 创建编年史记录
  createRecord: Joi.object({
    gameId: Joi.string().required(),
    saveId: Joi.string().allow('', null),
    type: Joi.string().valid('dialogue', 'experience', 'observation', 'world_event', 'milestone').required(),
    content: Joi.string().min(1).max(10000).required(),
    characterId: Joi.string().allow('', null),
    characterName: Joi.string().max(50).allow('', null),
    location: Joi.string().max(100).allow('', null),
    tags: Joi.array().items(Joi.string().max(30)).max(10),
    importance: Joi.number().integer().min(1).max(10).default(5),
    metadata: Joi.object().optional()
  }),

  // 记录世界事件
  recordWorldEvent: Joi.object({
    saveId: Joi.string().required()
      .messages({ 'string.empty': 'saveId 为必填参数', 'any.required': 'saveId 为必填参数' }),
    type: Joi.string().valid('celestial_change', 'qi_tide', 'faction_change', 'catastrophe', 'world_event', 'silence').required()
      .messages({ 'any.required': 'type 为必填参数' }),
    summary: Joi.string().min(1).max(10000).required()
      .messages({ 'string.empty': 'summary 为必填参数', 'any.required': 'summary 为必填参数' }),
    narrativeContext: Joi.object().optional(),
    worldState: Joi.object().optional(),
    celestial: Joi.object().optional(),
    userId: Joi.string().allow('', null)
  })
};

// ============================================
// 应物（Object）相关验证
// 依据：66-03 应物数据治理 §3.5（dingyined 2026-07-17）
// 施工令：TD-2026-0717-WDG-PHASE1 批次 D
// 注：objectId 由服务端根据 name 生成（generateObjectId），创建时不由客户端传入
// ============================================

const objectCongenitalSchema = Joi.object({
  hexagram: Joi.alternatives().try(
    Joi.string().allow('', null), // 兼容旧格式字符串卦名
    Joi.object({
      name: Joi.string().allow('', null),
      symbol: Joi.string().allow('', null),
      upperTrigram: Joi.string().allow('', null),
      lowerTrigram: Joi.string().allow('', null)
    })
  ),
  hexagramText: Joi.object({
    original: Joi.string().allow('', null),
    translation: Joi.string().allow('', null)
  }),
  sixYao: Joi.array().items(Joi.object({
    position: Joi.string().allow('', null),
    narrative: Joi.string().allow('', null)
  })),
  element: Joi.string().allow('', null),
  potential: Joi.string().allow('', null),
  formType: Joi.string().valid('tangible', 'intangible').default('tangible')
});

// ★TD-20261108-YINGWU-Y5（件①·契约小补·2026-11-08 小地道）：
//   `bearerHistory` 此前**只**在模型（`models/object.js:295-302`）与模板（`data/world/objects.json`）里存在，
//   Joi 与路由白名单**双双没有它** ⇒ `stripUnknown:true` 先剥、路由 `allowedFields` 再剥（**双剥**）⇒
//   编辑面的「承载链」永远写不进库（会典 80 判例㉒同族失败形态：一切正常但字段消失）。
//   本 schema = **唯一权威形状**（六值枚举照模型，`from/to/sceneId/note` 可空且缺省 ''）。
//   ★语义：bearer = **谁承载我**（不是「我承载谁」——Y-2/Y-3 已订正方向，勿再反）。
// ★Y-5e：objectBirthTimeSchema 前置（bearerHistory 的 fromTime/toTime 需引用它）
const objectBirthTimeSchema = Joi.object({
  // ★TD-20261108-YINGWU-Y1（BUG-04）：补 origin/epoch/cycle/era 四键——此前只收 4 键，
  //   stripUnknown 把元/会/运/世静默剥掉 ⇒ Y-2 建档写不进八层皇极锚。
  //   形状照 models/shared/xiang-core.js 的 SpacetimeSchema（Number·default 1·min 1）。
  origin: Joi.number().integer().min(1).default(1),
  epoch: Joi.number().integer().min(1).default(1),
  cycle: Joi.number().integer().min(1).default(1),
  era: Joi.number().integer().min(1).default(1),
  year: Joi.number().integer().min(1).default(1),
  month: Joi.number().integer().min(1).max(12).default(1),
  day: Joi.number().integer().min(1).max(30).default(1),
  hour: Joi.number().integer().min(0).max(23).default(0)
});
// ★Y-5e：承载坐标专用（未知键 ⇒ 400·防「九层被静默剥」）
const objectBearerTimeSchema = objectBirthTimeSchema.unknown(false);


const OBJECT_BEARER_TYPES = ['character', 'playerCharacter', 'faction', 'world', 'scene', 'object'];

const objectBearerHistoryEntrySchema = Joi.object({
  bearerType: Joi.string().valid(...OBJECT_BEARER_TYPES).required()
    .messages({
      'any.only': `bearerType 仅支持 ${OBJECT_BEARER_TYPES.join('|')}`,
      'any.required': 'bearerType 必填',
      'string.empty': 'bearerType 必填'
    }),
  bearerId: Joi.string().trim().min(1).required()
    .messages({ 'any.required': 'bearerId 必填', 'string.empty': 'bearerId 必填' }),
  // from/to 为 ageTag 式自由串（「第114会」「大荒历3220年」）；to='' = 至今仍承载
  from: Joi.string().allow('', null).default(''),
  to: Joi.string().allow('', null).default(''),
  // ★Y-5e（雷 2026-11-09 定音「要结构化坐标」）：from/to 的八层坐标，可选；未填保持 undefined（不给默认壳）。
  fromTime: objectBearerTimeSchema.optional(),
  toTime: objectBearerTimeSchema.optional(),
  sceneId: Joi.string().allow('', null).default(''),   // 产地/封地锚
  note: Joi.string().allow('', null).default('')       // 作者正史叙事
});




// ★Y-4c（雷 2026-11-09 定音）：物之名的**起点**（fameScope）——kind 三值（region 刻意不设）
//   faction 时 factionId 必填（=势力 _id）；private/world 时 factionId 必须为空（防残留）。
const objectFameScopeSchema = Joi.object({
  kind: Joi.string().valid('private', 'faction', 'world').required()
    .messages({ 'any.only': 'fameScope.kind 仅支持 private|faction|world', 'any.required': 'fameScope.kind 必填' }),
  factionId: Joi.string().trim().when('kind', {
    is: 'faction',
    then: Joi.string().trim().min(1).required()
      .messages({ 'any.required': 'fameScope=faction 时 factionId 必填', 'string.empty': 'fameScope=faction 时 factionId 必填', 'string.min': 'fameScope=faction 时 factionId 必填' }),
    otherwise: Joi.string().allow('', null).default('')
  })
});

const objectSchemas = {
  // 创建应物
  createObject: Joi.object({
    gameId: Joi.string().required()
      .messages({ 'any.required': 'gameId 必填', 'string.empty': 'gameId 必填' }),
    name: Joi.string().min(1).max(100).required()
      .messages({ 'string.empty': '应物名称不能为空', 'any.required': '应物名称不能为空' }),
    congenital: objectCongenitalSchema,
    birthTime: objectBirthTimeSchema,
    // ★Y-4c（雷 2026-11-09 定音）：物之名的**起点**（fameScope）——起点≠进程/≠显象/≠旨意
    fameScope: objectFameScopeSchema,
    // ★TD-20261108-YINGWU-Y5 件①：模板级来历链（写契约缺位 ⇒ 承载链写不进）
    bearerHistory: Joi.array().items(objectBearerHistoryEntrySchema),
    defaultSceneId: Joi.string().allow('', null),
    defaultLocation: Joi.string().allow('', null),
    currentSceneId: Joi.string().allow('', null),
    currentLocation: Joi.string().allow('', null),
    initialOwnerId: Joi.string().allow('', null),
    initialOwnerType: Joi.string().valid('unowned', 'character', 'player', 'world').default('unowned'),
    isVisible: Joi.boolean().default(true)
  }),

  // 更新应物（六态由系统凝练，禁止手动修改 → sixStates 不在 schema 中，由路由层显式拒绝）
  updateObject: Joi.object({
    gameId: Joi.string().required()
      .messages({ 'any.required': 'gameId 必填', 'string.empty': 'gameId 必填' }),
    name: Joi.string().min(1).max(100),
    congenital: objectCongenitalSchema,
    birthTime: objectBirthTimeSchema,
    // ★Y-4c（雷 2026-11-09 定音）：物之名的**起点**（fameScope）——起点≠进程/≠显象/≠旨意
    fameScope: objectFameScopeSchema,
    // ★TD-20261108-YINGWU-Y5 件①：带条目校验的 array ⇒ **允许整链替换**（编辑面「承载链」提交全链）
    bearerHistory: Joi.array().items(objectBearerHistoryEntrySchema),
    defaultSceneId: Joi.string().allow('', null),
    defaultLocation: Joi.string().allow('', null),
    currentSceneId: Joi.string().allow('', null),
    currentLocation: Joi.string().allow('', null),
    initialOwnerId: Joi.string().allow('', null),
    initialOwnerType: Joi.string().valid('unowned', 'character', 'player', 'world'),
    isVisible: Joi.boolean(),
    // ★TD-20261108-YINGWU-Y5 件③（DEAD-11）：本条 `forbidden` = 六态唯一一闸（路由层不可达分支同批删除）
    sixStates: Joi.any().forbidden()
      .messages({ 'any.unknown': '六态由系统凝练，禁止手动修改' })
  })
};

// === 潜龙珠 schemas（TD-QIANLONG-A V5·2026-08-31）===
// detail 必填=定音②（告诉 AI「她们之间到底什么关系」）；saveId 必填=M3 存档隔离铁律落实；
// targetCharId 存在性校验在 route 内查库（Joi 无法查库·135 清单 §5.3）
//
// ★TD-PLAYERGUARD2 P2-2（2026-09-12 小地道）：**必须显式声明 `ownerType`**——
//   middleware/validator `validateBody` 的 `stripUnknown: true`（原 :18） ⇒ 未声明的键会被**静默剥掉**，
//   于是"玩家珠子建不出来"会表现为"一切正常但 ownerType 变回 character"（最坏失败形态·判例㉒）。
//   取值 = 白名单（**不**含 `'player'`——该槽是 userId 维度·设计稿 §1.1）。
//   ★**不给 Joi default**：缺省值由**唯一一处** `ownerResolver.normalizeOwnerType` 落（判例㉑），
//     且 `updateEventBead` 有 `.min(2)` 计数判据（"saveId + 至少一个业务字段"）——
//     在此加 default 会让"只带 saveId"的用例凭空凑够 2 键，把空更新防线悄悄拆掉。
//   ★TD-FACTIONREL-TL3（2026-09-18 小地道·令 §九 增-①·阻断级）：白名单加 `'faction'`——
//     不加则势力写路径全部 400 于 Joi 层（四个写 schema 共引用本常量）。
//   ★TD-FACTIONREL-TL4（2026-09-18 小地道·令 §三 TL-4a + P1 §二-7）：白名单再加 `'world'`——
//     天下大势潜龙珠（哨兵归属·ownerId 恒 'world'）；不加则世界写路径全部 400 于 Joi 层（同理阻断级）。
//   ★TD-20261108-YINGWU-Y1（件③·五值口径）：白名单再加 `'object'`——应物事件珠同天下/势力面
//     （tag 可选·targetCharId 可空——物的事不必指人）；messages 文案同步五值。
const OWNER_TYPE_FIELD = Joi.string().valid('character', 'playerCharacter', 'faction', 'world', 'object')
  .messages({ 'any.only': 'ownerType 仅支持 character|playerCharacter|faction|world|object（缺省 character）' });

const qianlongSchemas = {
  createEventBead: Joi.object({
    ownerType: OWNER_TYPE_FIELD,   // ★P2-2：归谁（缺省 'character'·H-1）
    // ★★TD-20261117-ENTITYREF 件B（雷 2026-11-17 15:51 定音 Q1~Q4）：**纯事件珠放行**。
    //   病：原契约「tag/targetCharId/detail 三者必填」把**每个事件珠都逼成关系珠**——
    //       而现役形态是 **177/193 颗事件珠没有关系标签**（只读实测），编辑器又早已给出
    //       「（不挂标签·纯事件）」选项却保存不了 ⇒ **UI 承诺了后端不收的形态**（判例⑱）。
    //   药：三件从"各自必填"改为「**要么 tag+targetCharId 成对给（关系珠）·要么都不给（纯事件珠）**」，
    //       规则收在**对象级 custom 一处**（半填仍 400·文案逐字保留旧串，保护既有回归锚）。
    //   ★`detail`：成对时必填（定音②"标签须携带关系细节"），纯事件珠可空（只有 summary+flesh）。
    tag: Joi.string().trim().min(1).max(20).allow('', null).optional(),
    targetCharId: Joi.string().allow('', null).optional(),
    detail: Joi.string().trim().min(1).max(500).allow('', null).optional(),
    summary: Joi.string().trim().min(1).max(2000).required()
      .messages({ 'any.required': 'summary 必填', 'string.empty': 'summary 必填' }),
    ageTag: Joi.string().allow('').max(50),
    // ★TD-20261018-EVENTSCENE（①c）：显式声明 sceneId 白名单键（发生地·作者钦定）——
    //   `unknown(true)` 本就放行（P1 §一 W1-② 实证），此键为**形状自证**（透传锚 S6 直接钉它）；
    //   归一条件展开在 `qianlongService.toFlatSpacetime`（空不落键·八键零容忍锚守）
    spacetime: Joi.object({ sceneId: Joi.string().allow('').max(200) }).unknown(true),
    layerType: Joi.string().valid('hour', 'day', 'month', 'year', 'era', 'cycle').default('hour'),
    // TD-QIANLONG-YAOFACE（2026-09-04 离昭定音）：作者选卦+点动爻——YF-1 后台运算·F-3 补键防 Joi 剥离
    hexagramName: Joi.string().trim().allow('').max(50),
    movingYaoOffsets: Joi.array().items(Joi.number().integer().min(0).max(5)).unique().max(6),
    // TD-QIANLONG-YAOFACE-A（2026-09-05 雷定音·复用经历珠结构）：事件珠"触及之爻"——只写被触动那一爻（九为色）
    // 现实依据：models/chronicle-v2 `yaoAnchor`/`yaoChange` schema（原 :357-386）·yaoExperienceService 产珠字段 `yaoAnchor`/`yaoChange`（原 :275-307）
    yaoAnchor: Joi.object({
      position: Joi.number().integer().min(0).max(5),
      name: Joi.string().allow('').max(50),
      bodyCoordinate: Joi.string().allow('').max(50),
      congenitalPhrase: Joi.string().allow('').max(200)
    }).unknown(true),
    yaoChange: Joi.object({
      preManifest: Joi.string().allow('').max(2000),
      postManifest: Joi.string().allow('').max(2000),
      shiftDirection: Joi.string().valid('趋于完整', '趋于破碎', '凝练归档'),
      condensedText: Joi.string().allow('').max(2000)
    }).unknown(true),
    saveId: Joi.string().required()   // 哨兵档 __template__ 合法（TD-B2 丙案·模板层书写）
      .messages({ 'any.required': 'saveId 必填（存档隔离）', 'string.empty': 'saveId 必填' }),
    // ★TD-20260927-RENOWN（N-2·§四-丙 第 6 段）：作者钦定「此事必传」标记——闻名判据源③。
    //   ★不加则 `stripUnknown:true`（middleware/validator.js:16-18）**先在 Joi 层剥掉**（400 响亮·判例㉒第 6 段）。
    renown: Joi.boolean(),
    // ★TD-20260928-ACTORS（N-2d·§四-甲 第 1 段·写口链九段之第 1 段）：「涉及人物」= 事件元数据（**非关系对象**·
    //   与 Q-3「对象皆无」不冲突·见令 §二 界线声明）；仅 ownerType='world' 由编辑器可写·≤6 防滥用。
    //   ★不加本键 ⇒ `stripUnknown:true` 先把提交值**静默剥掉**（实测 error=null·**不是 400**·P1 §四-E-①）。
    eventActorIds: Joi.array().items(Joi.string()).max(6)
  }).custom((value, helpers) => {
    // ★★TD-20261117-ENTITYREF 件B：**关系珠 / 纯事件珠二选一**（对象级唯一判据·判例㉑）
    //   · 成对（tag + targetCharId）⇒ 关系珠；**半填 ⇒ 400**（文案逐字保留旧串，护既有回归锚）
    //   · 都不给 ⇒ 纯事件珠（只有 summary+flesh；`detail` 可空）
    //   · 成对时 `detail` 必填（定音②：标签须携带关系细节）
    // ★TD-20261228-XUANGUI-JOI-SCOPE 边界对齐补正（回归 11-17 令文 §二件B「只动 character/playerCharacter 的
    //   otherwise 支」与红线 3「不给应物/势力/天下大势开 target」原边界）：
    //   11-17 施工漏加 ownerType 判断，把五类 ownerType 一刀切套进成对规则，导致 object/faction/world 在 Joi 层
    //   被提前 400，截断了路由层既定的「object 物的事不必指人 / tagWriteOk=null」「faction·world target 可空不禁带、
    //   带了 target 走对象存在性校验给 targetCharId 不存在」契约（y3 A11①② 两个阴性对照因此预存失败）。
    //   现仅对 character/playerCharacter（含缺省 ownerType）执行成对三行；其余三类直接放行给路由层既有规则。
    const ot = value.ownerType || 'character';
    if (ot === 'character' || ot === 'playerCharacter') {
      const tag = String(value.tag || '').trim();
      const target = String(value.targetCharId || '').trim();
      const detail = String(value.detail || '').trim();
      if (target && !tag) return helpers.message('tag 必填');
      if (tag && !target) return helpers.message('targetCharId 必填');
      if (tag && target && !detail) return helpers.message('detail 必填（定音②：标签须携带关系细节）');
    }
    return value;
  }),
  updateEventBead: Joi.object({
    ownerType: OWNER_TYPE_FIELD,   // ★P2-2：归谁（缺省 'character'·H-1）
    // ★TD-20260927-RENOWN（N-2·§四-丙 第 6 段·PUT）：同上——缺则取消勾选静默丢弃
    renown: Joi.boolean(),
    // ★TD-20260928-ACTORS（N-2d·§四-甲 第 2 段·写口链九段之第 2 段）：同 create（PUT 谓词另在 setOps 判 `!== undefined`）。
    eventActorIds: Joi.array().items(Joi.string()).max(6),
    summary: Joi.string().trim().min(1).max(2000),
    detail: Joi.string().trim().min(1).max(500),
    ageTag: Joi.string().allow('').max(50),
    // 2026-09-02 雷实测抓获：编辑卡可改 tag/targetCharId 但 PUT 不收——静默丢弃（保存「成功」标签没变）
    tag: Joi.string().trim().min(1).max(20),
    targetCharId: Joi.string(),
    // 2026-09-02 雷实测抓获：编辑卡八维时空输入可见但 PUT 不收——「能看不能改」（重新定位无路）
    // ★TD-20261018-EVENTSCENE（①c·PUT 同口）：sceneId 显式白名单键（同 create·形状自证锚 S6）
    spacetime: Joi.object({ sceneId: Joi.string().allow('').max(200) }).unknown(true),
    // TD-QIANLONG-YAOFACE（2026-09-04 离昭定音）：作者选卦+点动爻——YF-1 后台运算·F-3 补键防 Joi 剥离
    hexagramName: Joi.string().trim().allow('').max(50),
    movingYaoOffsets: Joi.array().items(Joi.number().integer().min(0).max(5)).unique().max(6),
    // TD-QIANLONG-YAOFACE-A（2026-09-05 雷定音·复用经历珠结构）：事件珠"触及之爻"——只写被触动那一爻（九为色）
    // 现实依据：models/chronicle-v2 `yaoAnchor`/`yaoChange` schema（原 :357-386）·yaoExperienceService 产珠字段 `yaoAnchor`/`yaoChange`（原 :275-307）
    yaoAnchor: Joi.object({
      position: Joi.number().integer().min(0).max(5),
      name: Joi.string().allow('').max(50),
      bodyCoordinate: Joi.string().allow('').max(50),
      congenitalPhrase: Joi.string().allow('').max(200)
    }).unknown(true),
    yaoChange: Joi.object({
      preManifest: Joi.string().allow('').max(2000),
      postManifest: Joi.string().allow('').max(2000),
      shiftDirection: Joi.string().valid('趋于完整', '趋于破碎', '凝练归档'),
      condensedText: Joi.string().allow('').max(2000)
    }).unknown(true),
    saveId: Joi.string().required()   // 哨兵档 __template__ 合法（TD-B2 丙案·模板层修订）
      .messages({ 'any.required': 'saveId 必填（存档隔离）', 'string.empty': 'saveId 必填' })
  }).min(2)  // saveId + 至少一个业务字段（防「只带 saveId」空更新）
  ,
  regenerateFramework: Joi.object({
    ownerType: OWNER_TYPE_FIELD,   // ★P2-2：归谁（缺省 'character'·H-1）
    saveId: Joi.string().required()   // 哨兵档 __template__ 合法（TD-B2 丙案·模板层重建·走哨兵旁路）
      .messages({ 'any.required': 'saveId 必填（存档隔离）', 'string.empty': 'saveId 必填' }),
    force: Joi.boolean().default(false),  // TD-A2：true=强制重建（只拆 pristine 骨架·保肉不双生）
    referenceSaveId: Joi.string().optional(),  // TD-B2·B2-06（E5）：哨兵旁路时框架珠 gameTime 取参照档
    fromSync: Joi.boolean().default(false),    // TD-B2·B2-22：编辑器「同步到当前档」标记（S51-同步对账针条件）
    // ★TD-PLAYERGUARD2 P2-8（2026-09-12）：`UserCharacter` **无** `gameId` 字段（D2 定音不加字段）
    //   ⇒ 玩家角色的**模板层**重建需要 gameId 时由请求带入（档内重建走存档级取·见 routes/qianlong.js gameIdOf）
    gameId: Joi.string().optional()
  })
  ,
  // TD-B2·B2-16/B2-22：模板→档内同步（E2 显式同步·对账语义=补缺+刷骨架+保血肉）
  syncTemplate: Joi.object({
    ownerType: OWNER_TYPE_FIELD,   // ★P2-2：归谁（缺省 'character'·H-1）
    saveId: Joi.string().required()
      .messages({ 'any.required': 'saveId 必填（存档隔离）', 'string.empty': 'saveId 必填' }),
    dryRun: Joi.boolean().optional()   // ★四层史书 v3 B7：只算同步计划不写入
  })
  ,
  // TD-B V1·B13：drill-path 钻取路径（M2 签名精简——year 由珠自身 spacetime 推·防前端伪造坐标；
  // anchorYear 仅 month 模式可选·越界由端点护栏 400）
  drillPath: Joi.object({
    saveId: Joi.string().required()   // 哨兵档不适用钻取（drill 按珠查·档内对照只读）——注记（TD-B2 丙案）
      .messages({ 'any.required': 'saveId 必填（存档隔离）', 'string.empty': 'saveId 必填' }),
    beadId: Joi.string().required()
      .messages({ 'any.required': 'beadId 必填', 'string.empty': 'beadId 必填' }),
    depth: Joi.string().valid('year', 'month').default('year'),
    anchorYear: Joi.number().integer().optional()
  })
};

// 导出所有验证模式
module.exports = {
  gameSchemas,
  dialogueSchemas,
  characterSchemas,
  memorySchemas,
  gallerySchemas,
  settingSchemas,
  userSchemas,
  userSaveSchemas,
  sceneSchemas,
  realmDesignSchema,
  scheduleAutoApplySchemas,
  worldbookSchemas,
  globalSettingSchemas,
  userCharacterSchemas,
  chronicleSchemas,
  objectSchemas,
  // ★TD-20261108-YINGWU-Y5 件①：条目 schema 单独导出（契约测试直接校验条目形状）
  objectBearerHistoryEntrySchema,
  qianlongSchemas
};
