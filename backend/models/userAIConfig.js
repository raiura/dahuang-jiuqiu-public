const mongoose = require('mongoose');

// 用户AI配置 Schema 定义
const userAIConfigSchema = new mongoose.Schema({
  userId: {
    type: String,
    ref: 'User',
    required: true,
    unique: true,
    index: true
  },
  
  // 基础配置
  apiKey: {
    type: String,
    default: ''
    // 注意：生产环境应在保存前加密
  },
  apiUrl: {
    type: String,
    // ★AICFG-UX B0：新用户默认推荐 DeepSeek（只改默认值，不动字段集）
    default: 'https://api.deepseek.com/v1'
  },
  model: {
    type: String,
    default: 'deepseek-flash'
  },
  customModel: {
    type: String,
    default: ''
  },
  
  // 生成参数
  // ★TD-AITRUNC-P2 前后端上限对齐（2026-09-23 · INV-20260923-AITRUNC §五 修法8）：
  //   `parameters.maxTokens` 上限 **8000** 在三处必须一致（改上限=改这三处，别只改一处）——
  //   ① 本行（Mongoose 校验器：超限 `save()` 直接失败，报错点离用户操作很远）
  //   ② `backend/validators/index.js` 的 `dialogueSchemas.sendMessage.aiSettings.parameters.maxTokens`
  //   ③ 前端 Cap：`public/js/settings/ai-config-editor/ai-config-editor.js`（滑块 max）+ `ai-config-editor-module.js`（模块覆盖输入 max）
  //   ★两处不一致的后果：**前端让你填 X，后端静默拒绝/400（或反之）**——旧状 validators 写 max(32000)
  //   而前端 UI 物理上限 8000 ⇒ 后端放行一个前端发不出的值，直传 20000 时到这里才炸。
  parameters: {
    temperature: { type: Number, min: 0, max: 2, default: 0.7 },
    maxTokens: { type: Number, min: 100, max: 8000, default: 2000 },
    topP: { type: Number, min: 0, max: 1, default: 1 },
    frequencyPenalty: { type: Number, min: -2, max: 2, default: 0 },
    presencePenalty: { type: Number, min: -2, max: 2, default: 0 }
  },
  
  // 记忆设置
  // DC-01 Phase 3: memory.depth / memory.coreDepth 已废弃，保留字段仅作兼容。
  // 上下文轮数与 token 预算请使用 context.rawDialogue.rounds / context.tokenBudget。
  memory: {
    enabled: { type: Boolean, default: true },
    depth: { type: Number, min: 1, max: 50, default: 10 },
    coreDepth: { type: Number, min: 1, max: 20, default: 5 },
    autoSummarize: { type: Boolean, default: true }
  },

  // 上下文设置（DC-01 Phase 3）
  context: {
    rawDialogue: {
      enabled: { type: Boolean, default: true },
      rounds: { type: Number, min: 0, max: 50, default: 36 }
    },
    // 历史：2026-12-18 由 5000 调至 100000（雷 11-24 >10 万混淆上升经验）。
    // ★2026-12-23 雷定音：默认 36 轮 / 450000 tokens；仍低于 AI_CONTEXT_MAX_TOKENS=640000 护栏，
    // max 1,000,000 不动。这是「一次回答的上下文总容量」，不是回复长度上限。
    tokenBudget: { type: Number, min: 500, max: 1000000, default: 450000 }
  },
  
  // 重试设置
  retry: {
    count: { type: Number, min: 0, max: 5, default: 2 },
    delay: { type: Number, min: 100, max: 5000, default: 1000 }
  },

  // 思维链（CoT）配置（QMZ-20260813-007，官方值直通）
  // enabled=false → thinking.type=disabled（明确关，覆盖 DeepSeek 默认 enabled）
  // enabled=true → thinking.type=enabled + reasoning_effort=effort（high/max）
  chainOfThought: {
    enabled: { type: Boolean, default: false },
    effort: { type: String, default: 'high' },
    showThinking: { type: Boolean, default: true }
  },

  // 模块专属配置（v2.0 新增，与前端 ai-config-standard.js 对齐）
  // SETTINGS-P2-2026-0722 方案A：modules.dialogue 子键含 systemPrompt（世界口吻，替换系统定位双写句）
  // 与 outputAppendix（输出要求补充，追加到输出要求段尾部）；Mixed 无强校验，注释即契约
  modules: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },

  // ★★2c（D-1 甲案）：能力开关独立字段 —— 与 modules（模块专属配置/用自己的 API）语义分开。
  //   capabilities.movementNarrative.enabled：默认开（读法 !== false；老档无字段 ⇒ 开）。
  //   kill switch（env）仍最高优先。Mixed：整格自由形状，写侧由唯一写口负责。
  capabilities: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },

      // AI预设列表（新增）
  presets: {
      type: [{
          id: { type: String, required: true },
          name: { type: String, required: true },
          description: { type: String, default: '' },
          provider: { type: String, default: 'siliconflow' },
          modelName: { type: String, default: 'Pro/deepseek-ai/DeepSeek-V3' },
          apiKey: { type: String, default: '' },
          apiUrl: { type: String, default: '' },
          temperature: { type: Number, default: 0.7 },
          topP: { type: Number, default: 0.9 },
          maxTokens: { type: Number, default: 2000 },
          presencePenalty: { type: Number, default: 0 },
          streaming: { type: Boolean, default: true },
          thinkChain: { type: Boolean, default: false },
          jsonMode: { type: Boolean, default: false },
          systemPrompt: { type: String, default: '' },
          // 完整的嵌套配置（含 modules 模块专属配置）
          config: { type: mongoose.Schema.Types.Mixed, default: null },
          // ★2026-09-15 契约修复（BUG-20260915-AIKEY-TESTFIXTURE）：
          // 前端预设管理在用这两个字段——`isDefault`＝「当前激活预设」标记
          // （ai-config-editor-preset-manager.js 的 `getSelectedPreset` 里 `presets.find(p => p.isDefault)`）、
          // `isBuiltin`＝内置徽标 + 「非内置优先」判定（ai-config-editor-presets.js 的 `preset.isBuiltin` 三处）。
          // 此前**未在本子 schema 声明** ⇒ mongoose strict 静默剥离 ⇒ 激活标记存不进库 ⇒
          // aiConfigResolver 的 `isDefault > 非内置 > 任意有 key` 三级判定退化为**静默取 presets[0]**
          // （顶层 apiKey 一旦为空即选中数组第一条，可能正是已被轮换的旧 key）。
          // 判据（可复跑）：new UserAIConfig({presets:[{id,name,apiKey,isDefault:true,isBuiltin:true}]})
          //   .toObject().presets[0] 两字段必须存活。
          isDefault: { type: Boolean, default: false },
          isBuiltin: { type: Boolean, default: false }
      }],
      default: []
  },
  // 向量模型配置（Embedding，独立于对话模型）
  embeddingConfig: {
    enabled: { type: Boolean, default: true },
    provider: { type: String, default: 'siliconflow' },
    apiKey: { type: String, default: '' },
    apiUrl: { type: String, default: 'https://api.siliconflow.cn/v1/embeddings' },
    model: { type: String, default: 'BAAI/bge-large-zh-v1.5' },
    dimensions: { type: Number, default: 1024 }
  },

  // AIVOICE · 语音配置（TTS，独立于对话模型的连接块，同构 embeddingConfig·AV-3）
  // 同性质：独立连接块（非 prompt 模块）→ 不进 ai-config modules，走 voiceConfig。
  // voiceConfig 存用户级连接 + 默认音色（旁白/兜底·2026-09-09 定音=白桦·独立于四NPC预设音色）；角色专属音色存 Character.visual.voice。
  voiceConfig: {
    enabled: { type: Boolean, default: false },
    provider: { type: String, default: 'mimo' },
    apiKey: { type: String, default: '' },
    apiUrl: { type: String, default: 'https://api.xiaomimimo.com/v1' },
    model: { type: String, default: 'mimo-v2.5-tts' },
    defaultVoice: { type: String, default: '白桦' }
  },

  // 元数据
  isDefault: { type: Boolean, default: false },
  lastTestedAt: { type: Date },
  lastTestResult: { type: String, enum: ['success', 'failed', null], default: null }
}, {
  timestamps: true
});

userAIConfigSchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'mem_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
});

module.exports = mongoose.model('UserAIConfig', userAIConfigSchema);
