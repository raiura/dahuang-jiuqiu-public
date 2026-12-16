const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const config = require('../config');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { validateBody } = require('../middleware/validator');
const { userSchemas } = require('../validators');
const rateLimit = require('../middleware/rateLimit');

// 使用统一的模型加载
const { User } = require('../models');

/**
 * @POST /api/auth/register
 * 用户注册
 */
router.post('/register', rateLimit(config.security.rateLimit.register), validateBody(userSchemas.register), async (req, res) => {
  // 注册开关（默认关闭）——外网开放后防止任何人注册即得 JWT
  if (!config.security.allowRegistration) {
    return ResponseUtil.error(res, '注册已关闭，请联系管理员开通', 403);
  }
  try {
    const { username, password, nickname } = req.body;

    // 验证必填字段
    if (!username || !password) {
      return ResponseUtil.error(res, '用户名和密码不能为空', 400);
    }

    // 检查用户名是否已存在
    const existingUser = await User.findOne({ username: username.toLowerCase() });
    if (existingUser) {
      return ResponseUtil.error(res, '用户名已被使用', 409);
    }

    // 创建新用户
    const user = await User.create({
      username: username.toLowerCase(),
      password, // 密码会在 preSave 钩子中加密
      nickname: nickname || username,
      createdAt: new Date(),
      updatedAt: new Date()
    });

    Logger.info(`新用户注册: ${username}`);

    // 生成 JWT
    const token = jwt.sign(
      { userId: user._id, username: user.username, role: user.role || 'user' },
      config.jwt.secret,
      { expiresIn: config.jwt.expiresIn }
    );

    // 返回用户信息（不包含密码）
    const userResponse = {
      _id: user._id,
      username: user.username,
      nickname: user.nickname,
      role: user.role || 'user',
      createdAt: user.createdAt
    };

    ResponseUtil.success(res, {
      user: userResponse,
      token,
      expiresIn: config.jwt.expiresIn
    }, '注册成功');

  } catch (error) {
    Logger.error('注册失败:', error);
    ResponseUtil.error(res, '注册失败: ' + error.message, 500);
  }
});

/**
 * @POST /api/auth/login
 * 用户登录
 */
router.post('/login', rateLimit(config.security.rateLimit.login), validateBody(userSchemas.login), async (req, res) => {
  try {
    const { username, password } = req.body;

    // 验证必填字段
    if (!username || !password) {
      return ResponseUtil.error(res, '用户名和密码不能为空', 400);
    }

    // 查找用户
    const user = await User.findOne({ username: username.toLowerCase() });
    if (!user) {
      return ResponseUtil.error(res, '用户名或密码错误', 401);
    }

    // 验证密码
    // 安全（TD-20260912-SERVER-SECURITY · P0-C）：明文回退已移除——
    // 非 bcrypt 哈希一律拒绝并留痕（此前为测试遗留的明文比对分支）
    if (!user.password || !user.password.startsWith('$2')) {
      Logger.warn(`[安全] 账号 ${user.username} 密码非 bcrypt 哈希，登录被拒（明文回退已移除）`);
      return ResponseUtil.error(res, '用户名或密码错误', 401);
    }
    const isPasswordValid = await bcrypt.compare(password, user.password);
    
    if (!isPasswordValid) {
      return ResponseUtil.error(res, '用户名或密码错误', 401);
    }

    // 更新最后登录时间
    await User.findByIdAndUpdate(user._id, {
      lastLoginAt: new Date(),
      updatedAt: new Date()
    });

    // 生成 JWT
    const token = jwt.sign(
      { userId: user._id, username: user.username, role: user.role || 'user' },
      config.jwt.secret,
      { expiresIn: config.jwt.expiresIn }
    );

    Logger.info(`用户登录: ${username}`);

    // 返回用户信息（不包含密码）
    const userResponse = {
      _id: user._id,
      username: user.username,
      nickname: user.nickname,
      role: user.role || 'user',
      lastLoginAt: new Date(),
      createdAt: user.createdAt
    };

    ResponseUtil.success(res, {
      user: userResponse,
      token,
      expiresIn: config.jwt.expiresIn
    }, '登录成功');

  } catch (error) {
    Logger.error('登录失败:', error);
    ResponseUtil.error(res, '登录失败: ' + error.message, 500);
  }
});

/**
 * @GET /api/auth/me
 * 获取当前用户信息
 */
router.get('/me', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return ResponseUtil.error(res, '未提供认证令牌', 401);
    }

    const token = authHeader.substring(7);
    const decoded = jwt.verify(token, config.jwt.secret);
    
    const user = await User.findById(decoded.userId);
    if (!user) {
      return ResponseUtil.error(res, '用户不存在', 404);
    }

    // 返回用户信息（不包含密码）
    const userResponse = {
      _id: user._id,
      username: user.username,
      nickname: user.nickname,
      role: user.role || 'user',
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt
    };

    ResponseUtil.success(res, { user: userResponse }, '获取成功');

  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return ResponseUtil.error(res, '认证令牌已过期', 401);
    }
    if (error.name === 'JsonWebTokenError') {
      return ResponseUtil.error(res, '无效的认证令牌', 401);
    }
    Logger.error('获取用户信息失败:', error);
    ResponseUtil.error(res, '获取用户信息失败', 500);
  }
});

/**
 * @GET /api/auth/config
 * 公开配置（无需鉴权）——供前端联动注册开关等
 */
router.get('/config', (req, res) => {
  ResponseUtil.success(res, {
    allowRegistration: config.security.allowRegistration
  });
});

module.exports = router;
