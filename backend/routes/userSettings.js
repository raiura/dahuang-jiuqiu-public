const express = require('express');
const router = express.Router();
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { encrypt, decrypt, maskKey, encryptFields, decryptFields } = require('../utils/encryption');

// 使用统一的模型加载
const { UserSettings, UserAIConfig } = require('../models');
const AIConfigResolver = require('../utils/aiConfigResolver');
const AiBalanceService = require('../services/aiBalanceService');
const { validateBody } = require('../middleware/validator');
const { settingSchemas } = require('../validators');

/**
 * @GET /api/user/settings
 * 获取用户完整设置（偏好+AI配置）
 */
router.get('/', async (req, res) => {
  try {
    const userId = req.userId;
    
    // 并行获取设置
    let [settings, aiConfig] = await Promise.all([
      UserSettings.findOne({ userId }),
      UserAIConfig.findOne({ userId })
    ]);
    
    // 如果没有设置，创建默认
    if (!settings) {
      settings = await UserSettings.create({ userId });
    }
    if (!aiConfig) {
      aiConfig = await UserAIConfig.create({ userId });
    }
    
    ResponseUtil.success(res, {
      preferences: settings.preferences || {},
      features: settings.features || {},
      reading: settings.reading || {},
      stageSettings: settings.stageSettings || {},
      bio: settings.bio || '',
      prompts: settings.prompts || { background: '', prePrompt: '' },  // 2026-08-24 个人提示词接线
      aiConfig: {
        apiUrl: aiConfig.apiUrl,
        model: aiConfig.model,
        customModel: aiConfig.customModel,
        parameters: aiConfig.parameters,
        memory: aiConfig.memory,
        context: aiConfig.context || { rawDialogue: { enabled: true, rounds: 36 }, tokenBudget: 450000 },
        retry: aiConfig.retry,
        apiKey: aiConfig.apiKey ? '***' : '', // 脱敏
        modules: aiConfig.modules || null,
        lastTestedAt: aiConfig.lastTestedAt,
        lastTestResult: aiConfig.lastTestResult
      },
      embeddingConfig: aiConfig.embeddingConfig ? {
        enabled: aiConfig.embeddingConfig.enabled,
        provider: aiConfig.embeddingConfig.provider,
        apiUrl: aiConfig.embeddingConfig.apiUrl,
        model: aiConfig.embeddingConfig.model,
        dimensions: aiConfig.embeddingConfig.dimensions,
        apiKey: aiConfig.embeddingConfig.apiKey ? '***' : '' // 脱敏
      } : null,
      voiceConfig: aiConfig.voiceConfig ? {
        enabled: aiConfig.voiceConfig.enabled,
        provider: aiConfig.voiceConfig.provider,
        apiUrl: aiConfig.voiceConfig.apiUrl,
        model: aiConfig.voiceConfig.model,
        defaultVoice: aiConfig.voiceConfig.defaultVoice,
        apiKey: aiConfig.voiceConfig.apiKey ? '***' : '' // 脱敏
      } : null,
      version: settings.version,
      lastSyncedAt: settings.lastSyncedAt
    });
  } catch (error) {
    Logger.error('获取用户设置失败:', error);
    ResponseUtil.error(res, '获取设置失败', 500);
  }
});

/**
 * @PUT /api/user/settings/preferences
 * 更新用户偏好设置
 */
router.put('/preferences', async (req, res) => {
  try {
    const userId = req.userId;
    const { preferences, features, reading, stageSettings, bio, prompts } = req.body;

    // HISTORY-UX H1b：本键是动态点路径写入，必须先于任何写库/upsert/lastSyncedAt 显式验枚举。
    // 只靠 Mongoose enum 不够：本路由未开 runValidators，且未声明路径会被 strict 静默剥掉。
    if (features && typeof features === 'object'
      && Object.prototype.hasOwnProperty.call(features, 'scriptwriterMode')
      && !['auto', 'on', 'off'].includes(features.scriptwriterMode)) {
      return ResponseUtil.error(res, 'features.scriptwriterMode 仅支持 auto/on/off', 400);
    }
    
    const updateData = {};
    if (preferences !== undefined) updateData.preferences = preferences;
    // 2026-07-08: features 支持部分字段更新，避免主窗口快速设置覆盖其他功能开关
    if (features !== undefined && typeof features === 'object') {
      Object.keys(features).forEach(key => {
        updateData[`features.${key}`] = features[key];
      });
    }
    if (reading !== undefined) updateData.reading = reading;
    // 2026-07-08: stageSettings 同样支持部分字段更新
    if (stageSettings !== undefined && typeof stageSettings === 'object') {
      Object.keys(stageSettings).forEach(key => {
        updateData[`stageSettings.${key}`] = stageSettings[key];
      });
    }
    if (bio !== undefined) updateData.bio = bio;
    // 2026-08-24 个人提示词接线（NSFW 等私人内容落点——user-settings.html 世界书背景补充/前置提示词）
    if (prompts !== undefined && typeof prompts === 'object') {
      Object.keys(prompts).forEach(key => {
        updateData[`prompts.${key}`] = prompts[key];
      });
    }
    
    const settings = await UserSettings.findOneAndUpdate(
      { userId },
      {
        ...updateData,
        lastSyncedAt: new Date()
      },
      { new: true, upsert: true }
    );
    
    ResponseUtil.success(res, {
      preferences: settings.preferences,
      features: settings.features,
      reading: settings.reading,
      stageSettings: settings.stageSettings,
      bio: settings.bio,
      prompts: settings.prompts || { background: '', prePrompt: '' },
      version: settings.version,
      lastSyncedAt: settings.lastSyncedAt
    }, '设置已保存');
  } catch (error) {
    Logger.error('更新用户偏好失败:', error);
    ResponseUtil.error(res, '保存失败', 500);
  }
});

/**
 * @PUT /api/user/settings/ai-config
 * 更新用户AI配置
 */
// @GET /api/user/settings/ai-config（2026-08-24 雷实测「主页面读不到 user 页 AI 配置」钓出）
// 此前只有 PUT——前端 aiConfigApi.get() 打 GET 恒 404 → 主窗口 loadAIConfig 失败 → state.aiSettings 空。
// 返回与 GET / 的 aiConfig 同构（key 脱敏——真实 key 由后端 AIConfigResolver 解密读取，前端不持有明文）。
router.get('/ai-config', async (req, res) => {
  try {
    const userId = req.userId;
    let aiConfig = await UserAIConfig.findOne({ userId });
    if (!aiConfig) aiConfig = await UserAIConfig.create({ userId });
    ResponseUtil.success(res, {
      apiUrl: aiConfig.apiUrl,
      model: aiConfig.model,
      customModel: aiConfig.customModel,
      parameters: aiConfig.parameters,
      memory: aiConfig.memory,
      context: aiConfig.context || { rawDialogue: { enabled: true, rounds: 36 }, tokenBudget: 450000 },
      retry: aiConfig.retry,
      apiKey: aiConfig.apiKey ? '***' : '',   // 脱敏（真实 key 在后端解密路径）
      modules: aiConfig.modules || null,
      // ★2c：能力开关（与 modules 分开；默认开由读侧决定，这里原样回读）
      capabilities: aiConfig.capabilities || {},
      chainOfThought: aiConfig.chainOfThought || null,
      lastTestedAt: aiConfig.lastTestedAt,
      lastTestResult: aiConfig.lastTestResult
    });
  } catch (error) {
    Logger.error('读取AI配置失败:', error);
    ResponseUtil.error(res, '读取失败', 500);
  }
});

/**
 * ★2026-12-23 轻量版 · DeepSeek 余额只读
 * GET /api/user/settings/ai-config/balance?refresh=1
 *
 * 用**服务端当前生效连接**（resolver 同口径）查 DeepSeek 官方 /user/balance；只读、不扣费、
 * 不把 Key 回给前端、不接收前端传 URL/Key。仅 DeepSeek 官方主机支持；不支持/失败都返回结构化
 * `{supported:false|ok:false}`（HTTP 200），由主窗口设置面板给人话，绝不能显示成余额 0。
 */
router.get('/ai-config/balance', async (req, res) => {
  try {
    // 必须先于查询确认是已登录用户（本路由已挂 authMiddleware.verifyToken）；resolver 只读当前生效连接。
    const effective = await AIConfigResolver.getUserAISettings(req.userId);
    const data = await AiBalanceService.getBalance({
      userId: req.userId,
      apiKey: effective && effective.apiKey ? effective.apiKey : '',
      apiUrl: effective && effective.apiUrl ? effective.apiUrl : '',
      forceRefresh: String(req.query.refresh || '') === '1'
    });
    ResponseUtil.success(res, data);
  } catch (error) {
    Logger.warn('[UserSettings] 余额查询失败（不影响对话）:', error.message);
    ResponseUtil.success(res, {
      supported: false,
      ok: false,
      reason: 'internal_error',
      message: '余额暂时查不到，稍后再点刷新试试。'
    });
  }
});

router.put('/ai-config', async (req, res) => {
  try {
    const userId = req.userId;
    const { apiKey, apiUrl, model, customModel, parameters, memory, context, retry, modules, capabilities, chainOfThought } = req.body;

    const updateData = {};
    if (apiUrl !== undefined) updateData.apiUrl = apiUrl;
    if (model !== undefined) updateData.model = model;
    if (customModel !== undefined) updateData.customModel = customModel;
    if (parameters !== undefined) updateData.parameters = parameters;
    if (memory !== undefined) updateData.memory = memory;
    if (context !== undefined) updateData.context = context;
    if (retry !== undefined) updateData.retry = retry;
    if (modules !== undefined) updateData.modules = modules;
    // ★2c：能力开关唯一写入口（前端唯一写点 → 本路由 → Mixed 整格）
    if (capabilities !== undefined) updateData.capabilities = capabilities;
    // QMZ-20260813-007：思维链配置透传（官方值直通，不做本地映射）
    if (chainOfThought !== undefined) updateData.chainOfThought = chainOfThought;

    // apiKey 加密存储：
    // - 如果前端传 '***' 或 undefined，表示未修改，保留数据库原值。
    // - 如果传空字符串，表示清空。
    // - 其他情况视为新密钥，加密后存储。
    if (apiKey !== undefined && apiKey !== '***') {
      updateData.apiKey = apiKey ? encrypt(apiKey) : '';
    }

    const aiConfig = await UserAIConfig.findOneAndUpdate(
      { userId },
      updateData,
      { new: true, upsert: true }
    );

    // 返回脱敏数据
    const response = {
      apiUrl: aiConfig.apiUrl,
      model: aiConfig.model,
      customModel: aiConfig.customModel,
      parameters: aiConfig.parameters,
      memory: aiConfig.memory,
      context: aiConfig.context || { rawDialogue: { enabled: true, rounds: 36 }, tokenBudget: 450000 },
      retry: aiConfig.retry,
      apiKey: maskKey(aiConfig.apiKey),
      modules: aiConfig.modules || null,
      capabilities: aiConfig.capabilities || {},
      chainOfThought: aiConfig.chainOfThought || null,
      lastTestedAt: aiConfig.lastTestedAt,
      lastTestResult: aiConfig.lastTestResult
    };

    ResponseUtil.success(res, response, 'AI配置已保存');
  } catch (error) {
    Logger.error('更新AI配置失败:', error);
    ResponseUtil.error(res, '保存失败', 500);
  }
});

/**
 * @POST /api/user/settings/ai-config/test
 * 测试AI配置
 */
router.post('/ai-config/test', validateBody(settingSchemas.testAIConnection), async (req, res) => {
  try {
    const userId = req.userId;

    // ★G4（R-4·TD-20261024-AICFG-G4）：带 body 测填的，空 body 测库值（向后兼容——
    // 空 body 路径行为与改前逐字一致）。'***' 是脱敏占位，不当真 key 用 ⇒ 视为未带，回落库值。
    const bodyApiKey = (req.body && typeof req.body.apiKey === 'string') ? req.body.apiKey.trim() : '';
    const bodyApiUrl = (req.body && typeof req.body.apiUrl === 'string') ? req.body.apiUrl.trim() : '';
    const useBodyValues = !!(bodyApiKey && bodyApiKey !== '***' && bodyApiUrl);

    let apiKey;
    let apiUrlBase;
    let modelName;
    if (useBodyValues) {
      // 测「填的」：直接用 body 值，不读库；不回写 lastTestResult（测的不是已保存配置）
      apiKey = bodyApiKey;
      apiUrlBase = bodyApiUrl;
      modelName = (req.body.model || '').trim() || 'gpt-4o';
    } else {
      const aiConfig = await UserAIConfig.findOne({ userId });

      if (!aiConfig || !aiConfig.apiKey) {
        return ResponseUtil.error(res, '未配置API密钥', 400);
      }

      // 解密数据库中的密钥后再使用
      apiKey = decrypt(aiConfig.apiKey);
      if (!apiKey) {
        return ResponseUtil.error(res, 'API密钥解密失败', 500);
      }
      apiUrlBase = aiConfig.apiUrl;
      modelName = aiConfig.model || 'gpt-4o';
    }

    const axios = require('axios');
    const testStartTime = Date.now();

    // 智能拼接测试 URL：
    // - 如果用户已填写完整 /chat/completions 路径，不再拼接。
    // - 如果以 /v1 结尾，追加 /chat/completions。
    // - 否则追加 /v1/chat/completions。
    let testUrl = (apiUrlBase || '').replace(/\/$/, '');
    if (!testUrl.includes('/chat/completions')) {
      if (testUrl.endsWith('/v1')) {
        testUrl += '/chat/completions';
      } else {
        testUrl += '/v1/chat/completions';
      }
    }

    try {
      const response = await axios.post(
        testUrl,
        {
          model: modelName,
          messages: [{ role: 'user', content: 'Hello' }],
          max_tokens: 5
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`
          },
          timeout: 30000,
          validateStatus: () => true
        }
      );

      let testResult;
      if (response.status >= 200 && response.status < 300 && response.data?.choices?.[0]) {
        testResult = { success: true, responseTime: Date.now() - testStartTime };
      } else {
        let errorMessage = `API 返回错误 (HTTP ${response.status})`;
        if (response.data?.error?.message) {
          errorMessage = response.data.error.message;
        } else if (response.data?.message) {
          errorMessage = response.data.message;
        } else if (typeof response.data === 'string') {
          errorMessage = response.data;
        }
        testResult = {
          success: false,
          error: errorMessage,
          responseTime: Date.now() - testStartTime
        };
      }

      // 更新测试结果（G4：仅测库值时回写——测填的值时不动库存测试结果）
      if (!useBodyValues) {
        await UserAIConfig.findOneAndUpdate(
          { userId },
          {
            lastTestedAt: new Date(),
            lastTestResult: testResult.success ? 'success' : 'failed'
          }
        );
      }

      ResponseUtil.success(res, testResult);
    } catch (error) {
      // 更新失败结果（G4：同上，仅测库值时回写）
      if (!useBodyValues) {
        await UserAIConfig.findOneAndUpdate(
          { userId },
          {
            lastTestedAt: new Date(),
            lastTestResult: 'failed'
          }
        );
      }

      ResponseUtil.success(res, {
        success: false,
        error: error.message,
        responseTime: Date.now() - testStartTime
      });
    }
  } catch (error) {
    Logger.error('测试AI配置失败:', error);
    ResponseUtil.error(res, '测试失败: ' + error.message, 500);
  }
});

/**
 * @PUT /api/user/settings/embedding-config
 * 更新用户向量模型配置（Embedding）
 */
router.put('/embedding-config', async (req, res) => {
  try {
    const userId = req.userId;
    const { enabled, provider, apiKey, apiUrl, model, dimensions } = req.body;
    
    const updateData = {};
    if (enabled !== undefined) updateData['embeddingConfig.enabled'] = enabled;
    if (provider !== undefined) updateData['embeddingConfig.provider'] = provider;
    if (apiUrl !== undefined) updateData['embeddingConfig.apiUrl'] = apiUrl;
    if (model !== undefined) updateData['embeddingConfig.model'] = model;
    if (dimensions !== undefined) updateData['embeddingConfig.dimensions'] = dimensions;

    // embedding apiKey 加密存储（与主 AI 配置保持一致语义）
    if (apiKey !== undefined && apiKey !== '***') {
      updateData['embeddingConfig.apiKey'] = apiKey ? encrypt(apiKey) : '';
    }

    const aiConfig = await UserAIConfig.findOneAndUpdate(
      { userId },
      updateData,
      { new: true, upsert: true }
    );

    const response = aiConfig.embeddingConfig ? {
      enabled: aiConfig.embeddingConfig.enabled,
      provider: aiConfig.embeddingConfig.provider,
      apiUrl: aiConfig.embeddingConfig.apiUrl,
      model: aiConfig.embeddingConfig.model,
      dimensions: aiConfig.embeddingConfig.dimensions,
      apiKey: maskKey(aiConfig.embeddingConfig.apiKey)
    } : null;
    
    ResponseUtil.success(res, response, '向量模型配置已保存');
  } catch (error) {
    Logger.error('更新向量模型配置失败:', error);
    ResponseUtil.error(res, '保存失败', 500);
  }
});

/**
 * @POST /api/user/settings/embedding-config/test
 * 测试向量模型配置（Embedding）
 */
router.post('/embedding-config/test', async (req, res) => {
  try {
    const userId = req.userId;

    // ★G4（R-4·TD-20261024-AICFG-G4）：带 body 测填的，空 body 测库值（向后兼容——
    // 空 body 路径行为与改前逐字一致）。'***' 脱敏占位不当真 key ⇒ 视为未带，回落库值。
    const bodyApiKey = (req.body && typeof req.body.apiKey === 'string') ? req.body.apiKey.trim() : '';
    const bodyApiUrl = (req.body && typeof req.body.apiUrl === 'string') ? req.body.apiUrl.trim() : '';
    const useBodyValues = !!(bodyApiKey && bodyApiKey !== '***' && bodyApiUrl);

    let apiKey;
    let apiUrl;
    let model;
    if (useBodyValues) {
      // 测「填的」：直接用 body 值，不读库
      apiKey = bodyApiKey;
      apiUrl = bodyApiUrl;
      model = (req.body.model || '').trim();
    } else {
      const aiConfig = await UserAIConfig.findOne({ userId });

      if (!aiConfig || !aiConfig.embeddingConfig || !aiConfig.embeddingConfig.apiKey) {
        return ResponseUtil.error(res, '未配置向量模型 API 密钥', 400);
      }

      apiKey = decrypt(aiConfig.embeddingConfig.apiKey);
      if (!apiKey) {
        return ResponseUtil.error(res, '向量模型 API 密钥解密失败', 500);
      }
      apiUrl = aiConfig.embeddingConfig.apiUrl;
      model = aiConfig.embeddingConfig.model;
    }

    const axios = require('axios');
    const testStartTime = Date.now();

    try {
      const response = await axios.post(
        apiUrl,
        {
          model: model || 'BAAI/bge-large-zh-v1.5',
          input: '测试连接',
          encoding_format: 'float'
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`
          },
          timeout: 15000,
          validateStatus: () => true
        }
      );

      if (response.status >= 200 && response.status < 300 && response.data?.data?.[0]?.embedding) {
        const vector = response.data.data[0].embedding;
        return ResponseUtil.success(res, {
          success: true,
          dimensions: vector.length,
          responseTime: Date.now() - testStartTime
        }, '连接测试成功');
      }

      let errorMessage = `API 返回错误 (HTTP ${response.status})`;
      if (response.data?.error?.message) {
        errorMessage = response.data.error.message;
      } else if (response.data?.message) {
        errorMessage = response.data.message;
      }

      return ResponseUtil.success(res, {
        success: false,
        error: errorMessage,
        responseTime: Date.now() - testStartTime
      });
    } catch (error) {
      ResponseUtil.success(res, {
        success: false,
        error: error.message,
        responseTime: Date.now() - testStartTime
      });
    }
  } catch (error) {
    Logger.error('测试向量模型配置失败:', error);
    ResponseUtil.error(res, '测试失败: ' + error.message, 500);
  }
});

/**
 * @PUT /api/user/settings/voice-config
 * 更新用户语音配置（TTS·VoiceConfig·AV-3 同构 embeddingConfig）
 */
router.put('/voice-config', async (req, res) => {
  try {
    const userId = req.userId;
    const { enabled, provider, apiKey, apiUrl, model, defaultVoice } = req.body;

    const updateData = {};
    if (enabled !== undefined) updateData['voiceConfig.enabled'] = enabled;
    if (provider !== undefined) updateData['voiceConfig.provider'] = provider;
    if (apiUrl !== undefined) updateData['voiceConfig.apiUrl'] = apiUrl;
    if (model !== undefined) updateData['voiceConfig.model'] = model;
    if (defaultVoice !== undefined) updateData['voiceConfig.defaultVoice'] = defaultVoice;

    // voice apiKey 加密存储（与主 AI 配置/embedding 保持一致语义）
    if (apiKey !== undefined && apiKey !== '***') {
      updateData['voiceConfig.apiKey'] = apiKey ? encrypt(apiKey) : '';
    }

    const aiConfig = await UserAIConfig.findOneAndUpdate(
      { userId },
      updateData,
      { new: true, upsert: true }
    );

    const response = aiConfig.voiceConfig ? {
      enabled: aiConfig.voiceConfig.enabled,
      provider: aiConfig.voiceConfig.provider,
      apiUrl: aiConfig.voiceConfig.apiUrl,
      model: aiConfig.voiceConfig.model,
      defaultVoice: aiConfig.voiceConfig.defaultVoice,
      apiKey: maskKey(aiConfig.voiceConfig.apiKey)
    } : null;

    ResponseUtil.success(res, response, '语音配置已保存');
  } catch (error) {
    Logger.error('更新语音配置失败:', error);
    ResponseUtil.error(res, '保存失败', 500);
  }
});

/**
 * @POST /api/user/settings/voice-config/test
 * 测试语音配置（TTS·VoiceConfig）——后端读库/兜底配置执行一次真实 TTS，返回音频字节量。
 * 注意：MiMo 为 OpenAI 兼容 chat.completions（文本放 assistant.content），音频在 choices[0].message.audio.data。
 */
router.post('/voice-config/test', async (req, res) => {
  try {
    const userId = req.userId;

    // ★G4（R-4·TD-20261024-AICFG-G4）：带 body 测填的，空 body 测库值（向后兼容——
    // 空 body 走 resolver 读库+env 兜底，行为与改前逐字一致）。'***' 脱敏占位不当真 key。
    const bodyApiKey = (req.body && typeof req.body.apiKey === 'string') ? req.body.apiKey.trim() : '';
    const bodyApiUrl = (req.body && typeof req.body.apiUrl === 'string') ? req.body.apiUrl.trim() : '';
    const useBodyValues = !!(bodyApiKey && bodyApiKey !== '***' && bodyApiUrl);

    let voice;
    if (useBodyValues) {
      // 测「填的」：不走 resolver（不读库、不吃 env 兜底），填什么测什么
      voice = {
        apiKey: bodyApiKey,
        apiUrl: bodyApiUrl,
        model: (req.body.model || '').trim() || undefined,
        defaultVoice: (req.body.defaultVoice || '').trim() || undefined
      };
    } else {
      // AIConfigResolver 统一读库解密 + env 兜底（MIMO_API_KEY 未入库时也可测）
      voice = await AIConfigResolver.getVoiceConfig(userId);
    }
    if (!voice || !voice.apiKey) {
      return ResponseUtil.error(res, '未配置语音 API 密钥', 400);
    }

    const axios = require('axios');
    const testStartTime = Date.now();
    const baseUrl = (voice.apiUrl || 'https://api.xiaomimimo.com/v1').replace(/\/$/, '');
    const apiUrl = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
    const selectedVoice = voice.defaultVoice || 'mimo_default';

    try {
      const response = await axios.post(
        apiUrl,
        {
          model: voice.model || 'mimo-v2.5-tts',
          messages: [{ role: 'assistant', content: '你好，我是大荒九丘。' }],
          audio: { format: 'mp3', voice: selectedVoice }
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${voice.apiKey}`
          },
          timeout: 30000,
          validateStatus: () => true
        }
      );

      const audioData = response.data?.choices?.[0]?.message?.audio?.data;
      if (response.status >= 200 && response.status < 300 && audioData) {
        const byteLength = Math.floor(audioData.length * 3 / 4);
        return ResponseUtil.success(res, {
          success: true,
          byteLength,
          format: 'mp3',
          voice: selectedVoice,
          responseTime: Date.now() - testStartTime
        }, '语音连接测试成功');
      }

      let errorMessage = `API 返回错误 (HTTP ${response.status})`;
      if (response.data?.error?.message) errorMessage = response.data.error.message;
      else if (response.data?.message) errorMessage = response.data.message;

      return ResponseUtil.success(res, {
        success: false,
        error: errorMessage,
        responseTime: Date.now() - testStartTime
      });
    } catch (error) {
      ResponseUtil.success(res, {
        success: false,
        error: error.message,
        responseTime: Date.now() - testStartTime
      });
    }
  } catch (error) {
    Logger.error('测试语音配置失败:', error);
    ResponseUtil.error(res, '测试失败: ' + error.message, 500);
  }
});

module.exports = router;
