/**
 * 统一配置管理
 * 所有配置集中管理，避免硬编码
 */

require('dotenv').config();

// JWT 启动强校验 — 无密钥则直接崩溃，防止默认密钥被利用
const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error(
        'JWT_SECRET environment variable must be set and at least 32 characters long. ' +
        'Current value: ' + (jwtSecret ? 'too short (' + jwtSecret.length + ' chars)' : 'not set')
    );
}

const config = {
  // 服务器配置
  server: {
    port: process.env.PORT || 3000,
    env: process.env.NODE_ENV || 'development'
  },

  // 数据库配置
  database: {
    uri: process.env.MONGODB_URI || 'mongodb://localhost:27017/galgame'
  },

  // JWT 配置
  jwt: {
    secret: jwtSecret,
    expiresIn: process.env.JWT_EXPIRES_IN || '7d'
  },

  // AI 配置（P1-1）
  ai: {
    fallbackUrl: process.env.AI_FALLBACK_URL || 'https://api.siliconflow.cn/v1/chat/completions',
    fallbackModel: process.env.AI_FALLBACK_MODEL || 'deepseek-ai/DeepSeek-V3'
  },

  // Embedding 配置（B08）
  // 注意：dimensions 以实际调用 API 返回维度为准
  embedding: {
    model: process.env.EMBEDDING_MODEL || 'BAAI/bge-large-zh-v1.5',
    dimensions: parseInt(process.env.EMBEDDING_DIMENSIONS, 10) || 1024,
    apiUrl: process.env.SILICONFLOW_EMBEDDING_URL || 'https://api.siliconflow.cn/v1/embeddings',
    apiKey: process.env.SILICONFLOW_API_KEY || '',
    maxRetries: parseInt(process.env.EMBEDDING_MAX_RETRIES, 10) || 3,
    retryDelayMs: parseInt(process.env.EMBEDDING_RETRY_DELAY_MS, 10) || 1000
  },

  // 功能开关（B11）
  features: {
    timeEngineBatchWrite: process.env.TIME_ENGINE_BATCH_WRITE !== 'false',
    // ★TD-20261027-D4-P0：域型移动耗时（LCA 深度四档）。
    //   默认 **on**；置 `SCENE_DOMAIN_TIME=0`（或 false）即回旧逻辑（同丘 12 / 跨丘 360）。
    sceneDomainTime: process.env.SCENE_DOMAIN_TIME !== '0' && process.env.SCENE_DOMAIN_TIME !== 'false',
    // ★★TD-20261214-V24-P2 W-8：快捷动作/类别提示 · **运维 kill switch（只关、不可开）**。
    //   能力本体住前端代码常量 `quick-actions.js.DIALOGUE_QUICK_ACTIONS`（一行回滚）；
    //   本键只杀**后端半**（`/close` 收束期合成输入替换 ⇒ 一律回落手动封珠那句），前端半由常量关。
    //   ★禁 env 可开：本键不参与"开"的判定（会典 80 §八.10「env 只许强制关」）。
    dialogueQuickActionsKill: ['1', 'true', 'on', 'yes'].includes(
      String(process.env.DIALOGUE_QUICK_ACTIONS_KILL == null ? '' : process.env.DIALOGUE_QUICK_ACTIONS_KILL).trim().toLowerCase()
    )
  },

  // 安全配置（TD-20260912-SERVER-SECURITY）
  // 注册开关默认关闭：外网开放后，开放注册 = 任何人注册即得 JWT 可访问 API
  security: {
    allowRegistration: process.env.ALLOW_REGISTRATION === 'true',
    rateLimit: {
      login:    { windowMs: 60 * 1000, max: 10 },   // 登录 10 次/分/IP
      register: { windowMs: 60 * 1000, max: 3 }     // 注册 3 次/分/IP
    }
  },

  // 默认数据配置
  // B12: characters 改为从 default-games.json 读取，避免硬编码；
  // 使用 getter 保持对 config.defaults.characters 的向后兼容。
  defaults: {
    get characters() {
      try {
        const defaults = require('../data/default-games.json');
        const template = defaults.characters.defaultTemplate || {};
        const systemDefaults = defaults.characters.systemDefaults || [];
        return systemDefaults.map(char => ({
          ...template,
          ...char,
          visual: { ...(template.visual || {}), ...(char.visual || {}) },
          core: { ...(template.core || {}), ...(char.core || {}) },
          activation: { ...(template.activation || {}), ...(char.activation || {}) },
          examples: { ...(template.examples || {}), ...(char.examples || {}) },
          lorebook: { ...(template.lorebook || {}), ...(char.lorebook || {}) },
          injection: {
            characterNote: { ...(template.injection?.characterNote || {}), ...(char.injection?.characterNote || {}) },
            postHistory: { ...(template.injection?.postHistory || {}), ...(char.injection?.postHistory || {}) }
          },
          relationship: { ...(template.relationship || {}), ...(char.relationship || {}) },
          meta: { ...(template.meta || {}), ...(char.meta || {}) }
        }));
      } catch (e) {
        console.error('[Config] 加载 default-games.json 失败，默认角色配置为空:', e.message);
        return [];
      }
    },
    worldbook: {
      content: '这是一个修仙世界，充满了神秘和奇迹。'
    }
  }
};

// B08: Embedding 模型 → 维度映射表（以实际调用 API 返回维度为准）
// DEBT-14 修正：BGE 官方维度 large=1024 / base=768 / small=512 / m3=1024。
// 此前 large 误记为 768 并被持久化到 UserAIConfig.embeddingConfig.dimensions，
// 导致 bge-large-zh-v1.5 返回的 1024 维向量全部校验失败。
const MODEL_DIMENSION_MAP = {
  // SiliconFlow / BGE 原生维度
  'BAAI/bge-large-zh-v1.5': 1024,
  'BAAI/bge-large-zh': 1024,
  'BAAI/bge-base-zh-v1.5': 768,
  'BAAI/bge-small-zh-v1.5': 512,
  'BAAI/bge-m3': 1024,
  // OpenAI / 兼容接口维度
  'text-embedding-3-small': 1536,
  'text-embedding-3-large': 3072,
  'text-embedding-ada-002': 1536
};

// 按「实际调用的模型」推断原生维度；未知模型返回 null（由调用方回退）
config.embedding.inferDimensionsForModel = function(model) {
  return MODEL_DIMENSION_MAP[model] || null;
};

config.embedding.inferDimensions = function() {
  const model = config.embedding.model;
  // 如果环境变量显式设置了 dimensions，优先使用
  if (process.env.EMBEDDING_DIMENSIONS) {
    return config.embedding.dimensions;
  }
  // 否则从映射表推断
  return MODEL_DIMENSION_MAP[model] || 1024;
};

// 启动时自动推断并校验（校验失败仅记录 error，使用默认维度继续启动）
config.embedding.dimensions = config.embedding.inferDimensions();
if (process.env.EMBEDDING_DIMENSIONS) {
  const explicitDim = parseInt(process.env.EMBEDDING_DIMENSIONS, 10);
  const inferredDim = MODEL_DIMENSION_MAP[config.embedding.model];
  if (inferredDim && explicitDim !== inferredDim) {
    console.error(`[Config] EMBEDDING_DIMENSIONS (${explicitDim}) 与模型映射维度 (${inferredDim}) 不一致，已使用环境变量显式值 ${explicitDim}`);
  }
}

module.exports = config;
