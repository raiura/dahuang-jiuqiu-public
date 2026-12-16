const express = require('express');
const router = express.Router();
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { requireAuth, requireAdmin } = require('../middleware/requireAuth');
const { encrypt, decrypt, maskKey } = require('../utils/encryption');
const { validateBody } = require('../middleware/validator');
const { globalSettingSchemas } = require('../validators');

// 使用统一的模型加载
const { Setting } = require('../models');

/**
 * @GET /api/settings
 * 获取AI设置
 * 公开访问，但敏感信息（如完整API密钥）可能根据用户角色返回不同内容
 */
router.get('/', async (req, res) => {
  try {
    const setting = await Setting.findOne({});
    // 解密后判断是否有有效密钥（兼容旧明文）
    const realApiKey = setting?.apiKey ? decrypt(setting.apiKey) : '';

    if (!setting || !realApiKey) {
      return ResponseUtil.success(res, { configured: false }, 'AI 服务尚未配置');
    }

    // 非管理员脱敏返回
    if (!req.userId || req.userRole !== 'admin') {
      const settingData = typeof setting.toObject === 'function' ? setting.toObject() : setting;
      return ResponseUtil.success(res, {
        ...settingData,
        apiKey: maskKey(realApiKey)
      });
    }

    // 管理员返回解密后的配置
    const settingData = typeof setting.toObject === 'function' ? setting.toObject() : setting;
    ResponseUtil.success(res, {
      ...settingData,
      apiKey: realApiKey
    });
  } catch (error) {
    Logger.error('获取设置失败:', error);
    ResponseUtil.error(res, '获取设置失败', 500);
  }
});

/**
 * @PUT /api/settings
 * 更新AI设置
 * 需要管理员权限
 */
router.put('/',
  (req, res, next) => {
    if (!req.userId) return ResponseUtil.error(res, '请先登录', 401);
    if (req.userRole !== 'admin') return ResponseUtil.error(res, '需要管理员权限', 403);
    next();
  },
  validateBody(globalSettingSchemas.updateSettings),
  async (req, res) => {
  try {
    const { apiKey, apiUrl, model } = req.body; // SETTINGS-P2-2026-0722: promptTemplates 已拆除
    
    if (apiKey !== undefined && (!apiKey || !apiUrl || !model)) {
      return ResponseUtil.error(res, 'API密钥、URL和模型名称都不能为空', 400);
    }
    
    if (!apiUrl.startsWith('http')) {
      return ResponseUtil.error(res, 'API URL格式不正确', 400);
    }
    
    let setting = await Setting.findOne({});
    
    if (!setting) {
      setting = await Setting.create({
        apiKey,
        apiUrl,
        model,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    } else {
      const update = { updatedAt: new Date() };
      if (apiKey !== undefined) update.apiKey = apiKey ? encrypt(apiKey) : '';
      if (apiUrl !== undefined) update.apiUrl = apiUrl;
      if (model !== undefined) update.model = model;
      // SETTINGS-P2-2026-0722: promptTemplates 更新分支已拆除
      setting = await Setting.findByIdAndUpdate(setting._id, update, { new: true });
    }
    
    Logger.info('AI设置已更新');
    
    ResponseUtil.success(res, setting, '设置更新成功');
  } catch (error) {
    Logger.error('更新设置失败:', error);
    ResponseUtil.error(res, '更新设置失败', 500);
  }
});

/**
 * @POST /api/settings/test
 * 测试AI连接
 * 需要登录
 */
router.post('/test', requireAuth(async (req, res) => {
  try {
    const axios = require('axios');
    const { apiKey, apiUrl, model } = req.body;
    
    if (!apiUrl || !apiKey) {
      return ResponseUtil.error(res, 'API URL 和 API Key 不能为空', 400);
    }
    
    const response = await axios.post(
      apiUrl,
      {
        model: model,
        messages: [{ role: 'user', content: '你好' }],
        max_tokens: 10
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        timeout: 10000,
        validateStatus: () => true
      }
    );
    
    // 透传外部 API 的状态码和错误信息
    if (response.status >= 200 && response.status < 300 && response.data?.choices?.[0]) {
      return ResponseUtil.success(res, null, '连接测试成功');
    }
    
    // 提取外部 API 返回的详细错误信息
    let errorMessage = `API 返回错误 (HTTP ${response.status})`;
    if (response.data?.error?.message) {
      errorMessage = response.data.error.message;
    } else if (response.data?.message) {
      errorMessage = response.data.message;
    } else if (typeof response.data === 'string') {
      errorMessage = response.data;
    }
    
    return ResponseUtil.error(res, errorMessage, response.status || 500);
  } catch (error) {
    Logger.error('AI连接测试失败:', error.message);
    ResponseUtil.error(res, `连接测试失败: ${error.message}`, 500);
  }
}));

module.exports = router;
