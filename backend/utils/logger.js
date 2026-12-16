/**
 * 简单的日志工具
 * 增强：error 方法可处理 Error / 普通对象 / 字符串 / 任意类型，并保留完整堆栈
 */

const config = require('../config');

// 2026-08-25 雷指令：LOG_LEVEL 过滤——debug 默认关闭（info 起），显式 LOG_LEVEL=debug 才打，
// 解决 DEBUG 刷屏污染主日志、难清查的问题（原 development 才打 debug 改为独立 LOG_LEVEL 控制）。
const LOG_VALUES = { debug: 10, info: 20, warn: 30, error: 40 };
const LOG_LEVEL = String(process.env.LOG_LEVEL || 'info').toLowerCase();
const CURRENT_LEVEL = LOG_VALUES[LOG_LEVEL] !== undefined ? LOG_VALUES[LOG_LEVEL] : LOG_VALUES.info;

class Logger {
  static info(message, ...args) {
    console.log(`[INFO] ${new Date().toISOString()} - ${message}`, ...args);
  }

  /**
   * 统一错误日志输出
   * @param {string} message - 错误标题/上下文
   * @param {*} error - Error 实例、普通对象、字符串或其他任意类型
   * @param  {...any} args - 额外上下文参数
   *
   * 行为：
   * - Error 实例：打印 message + error.message + error.stack
   * - 普通对象/数组：打印 message + JSON.stringify(error)
   * - 字符串/数字等：打印 message + error
   * - 额外 args 始终追加打印
   */
  static error(message, error, ...args) {
    const timestamp = new Date().toISOString();
    const prefix = `[ERROR] ${timestamp} - ${message}`;

    let errorPart = '';
    let stackPart = '';

    if (error instanceof Error) {
      errorPart = error.message || '';
      stackPart = error.stack || '';
    } else if (error !== undefined && error !== null) {
      try {
        errorPart = JSON.stringify(error);
      } catch (e) {
        errorPart = String(error);
      }
    }

    // 始终输出 message + error 摘要
    if (errorPart !== '') {
      console.error(prefix, errorPart, ...args);
    } else {
      console.error(prefix, ...args);
    }

    // 如有堆栈，始终输出（不再限制 development 环境，确保生产也能追踪）
    if (stackPart) {
      console.error(stackPart);
    }
  }

  static warn(message, ...args) {
    console.warn(`[WARN] ${new Date().toISOString()} - ${message}`, ...args);
  }

  static debug(message, ...args) {
    if (CURRENT_LEVEL > LOG_VALUES.debug) return;
    console.log(`[DEBUG] ${new Date().toISOString()} - ${message}`, ...args);
  }
}

module.exports = Logger;
