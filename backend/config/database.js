/**
 * MongoDB 数据库连接配置
 * v2.0: 支持连接重试、连接池、优雅降级到内存存储
 *
 * 使用方式:
 *   const { connectDatabase, isMongoConnected } = require('./config/database');
 *   await connectDatabase(); // 启动时调用
 */

const mongoose = require('mongoose');
const Logger = require('../utils/logger');

// 连接状态
let isConnected = false;
let retryCount = 0;
let currentConnectionCount = 0;
const MAX_RETRIES = 3;
const RETRY_INTERVAL_MS = 5000;

/**
 * 连接 MongoDB（带重试机制）
 * @param {string} uri - MongoDB 连接字符串（可选，默认从环境变量读取）
 * @returns {Promise<boolean>} - 是否成功连接
 */
async function connectDatabase(uri = null) {
  const mongoUri = uri || process.env.MONGODB_URI || 'mongodb://localhost:27017/galgame';

  // 如果已经连接，直接返回
  if (mongoose.connection.readyState === 1) {
    isConnected = true;
    return true;
  }

  try {
    Logger.info('[Database] 正在连接 MongoDB...');
    Logger.info('[Database] URI:', mongoUri.replace(/\/\/[^:]+:[^@]+@/, '//***:***@')); // 隐藏密码

    await mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 10000,  // 服务器选择超时 10 秒
      socketTimeoutMS: 45000,           // socket 超时 45 秒
      maxPoolSize: 50,                  // 连接池最大 50 个（应对高密度 AI 调用查询风暴）
      minPoolSize: 10,                  // 连接池最小 10 个
      maxConnecting: 15,                // 限制并发新建连接数，避免连接风暴
      retryWrites: true,                // 启用写重试
      w: 'majority',                    // 写入确认级别
    });

    isConnected = true;
    retryCount = 0;
    Logger.info('[Database] MongoDB 连接成功');

    // 监听连接事件
    mongoose.connection.on('error', (err) => {
      Logger.error('[Database] MongoDB 连接错误:', err.message);
      isConnected = false;
    });

    mongoose.connection.on('disconnected', () => {
      Logger.warn('[Database] MongoDB 连接断开');
      isConnected = false;
    });

    mongoose.connection.on('reconnected', () => {
      Logger.info('[Database] MongoDB 重新连接成功');
      isConnected = true;
    });

    // P2: 连接池监控事件
    mongoose.connection.on('connectionPoolCreated', (event) => {
      Logger.info('[DB Pool] 连接池已创建, maxPoolSize:', event.options?.maxPoolSize);
    });
    mongoose.connection.on('connectionPoolClosed', () => {
      Logger.warn('[DB Pool] 连接池已关闭');
    });
    mongoose.connection.on('connectionCreated', () => {
      currentConnectionCount++;
      Logger.debug('[DB Pool] 新连接已创建, current:', currentConnectionCount);
    });
    mongoose.connection.on('connectionClosed', () => {
      currentConnectionCount = Math.max(0, currentConnectionCount - 1);
      Logger.debug('[DB Pool] 连接已关闭, current:', currentConnectionCount);
    });

    // P0: 周期性连接池统计（用于排查并发下池耗尽导致的崩溃）
    const poolStatsInterval = setInterval(() => {
      const client = mongoose.connection.getClient && mongoose.connection.getClient();
      const maxPoolSize = client?.options?.maxPoolSize || client?.options?.maxPoolSize || 50;
      Logger.debug('[DB Pool] 周期性统计:', {
        readyState: mongoose.connection.readyState,
        current: currentConnectionCount,
        maxPoolSize,
        pending: Math.max(0, currentConnectionCount - maxPoolSize)
      });
    }, 30000);
    poolStatsInterval.unref && poolStatsInterval.unref();

    return true;
  } catch (error) {
    isConnected = false;
    Logger.error('[Database] MongoDB 连接失败:', error.message);

    // 重试机制
    if (retryCount < MAX_RETRIES) {
      retryCount++;
      Logger.warn(`[Database] ${RETRY_INTERVAL_MS / 1000} 秒后第 ${retryCount}/${MAX_RETRIES} 次重试...`);
      await new Promise(resolve => setTimeout(resolve, RETRY_INTERVAL_MS));
      return connectDatabase(mongoUri);
    }

    Logger.error('='.repeat(60));
    Logger.error('[Database] MongoDB 连接最终失败，服务器无法启动');
    Logger.error('[Database] 请检查 MongoDB 是否运行，或从 JSON 备份恢复');
    Logger.error('='.repeat(60));
    throw new Error('MongoDB 连接失败: ' + error.message);
  }
}

/**
 * 断开 MongoDB 连接（优雅关闭）
 */
async function disconnectDatabase() {
  if (mongoose.connection.readyState === 1) {
    await mongoose.disconnect();
    isConnected = false;
    Logger.info('[Database] MongoDB 连接已断开');
  }
}

/**
 * 检查 MongoDB 是否已连接
 */
function isMongoConnected() {
  return isConnected && mongoose.connection.readyState === 1;
}

/**
 * 获取当前连接状态描述
 */
function getConnectionStatus() {
  const states = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  const state = states[mongoose.connection.readyState] || 'unknown';
  return {
    isConnected: isMongoConnected(),
    state,
    readyState: mongoose.connection.readyState,
    retryCount,
    host: mongoose.connection.host || 'N/A',
    name: mongoose.connection.name || 'N/A'
  };
}

module.exports = {
  connectDatabase,
  disconnectDatabase,
  isMongoConnected,
  getConnectionStatus
};
