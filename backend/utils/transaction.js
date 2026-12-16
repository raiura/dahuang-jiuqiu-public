/**
 * MongoDB 事务辅助工具
 * v1.0: 提供副本集检测与优雅降级的事务包装
 *
 * 使用方式:
 *   const { withTransaction, isReplicaSet } = require('./utils/transaction');
 *   await withTransaction(async (session) => {
 *     await UserSave.findOneAndUpdate({ _id }, update, { session });
 *     await ChronicleV2.create([bead], { session });
 *   });
 */

const mongoose = require('mongoose');
const Logger = require('./logger');

let replicaSetCache = null;

/**
 * 检测当前 MongoDB 连接是否运行在副本集上
 * @returns {Promise<boolean>}
 */
async function isReplicaSet() {
  if (replicaSetCache !== null) return replicaSetCache;

  try {
    if (mongoose.connection.readyState !== 1) {
      return false;
    }
    const admin = mongoose.connection.db.admin();
    const status = await admin.serverStatus();
    replicaSetCache = !!(status && status.repl && status.repl.setName);
    return replicaSetCache;
  } catch (err) {
    Logger.warn('[Transaction] 副本集检测失败:', err.message);
    replicaSetCache = false;
    return false;
  }
}

/**
 * 清除副本集缓存（主要用于测试）
 */
function clearReplicaSetCache() {
  replicaSetCache = null;
}

/**
 * 在支持事务的环境下使用 MongoDB 事务执行回调，否则降级为普通执行
 *
 * @param {Function} callback - async (session) => any
 * @param {Object} options
 * @param {boolean} options.requireTransaction - 是否强制要求事务；若为 true 且不支持事务则抛出错误
 * @returns {Promise<any>} callback 的返回值
 */
async function withTransaction(callback, options = {}) {
  if (typeof callback !== 'function') {
    throw new Error('withTransaction 需要传入回调函数');
  }

  const supportsTransaction = await isReplicaSet();

  if (!supportsTransaction) {
    if (options.requireTransaction) {
      throw new Error('当前 MongoDB 实例不支持多文档事务（需要副本集），但调用方强制要求事务');
    }
    Logger.warn('[Transaction] 当前 MongoDB 为单机实例，事务降级为普通执行。生产环境建议配置副本集以获得 ACID 保证。');
    return callback(null);
  }

  const session = await mongoose.connection.startSession();
  try {
    let result;
    await session.withTransaction(async (txnSession) => {
      result = await callback(txnSession);
    });
    return result;
  } catch (err) {
    Logger.error('[Transaction] 事务执行失败，已回滚:', err.message);
    throw err;
  } finally {
    await session.endSession();
  }
}

module.exports = {
  isReplicaSet,
  clearReplicaSetCache,
  withTransaction
};
