/**
 * logPath —— 日志落盘路径统一解析（支持环境变量 `DAHUANG_LOG_DIR` 干净日志目录覆盖）
 * （TD-20261228-EMERGENCE-DIRECTOR · 雷定音「归档log，用干净的log去核查」）
 *
 * 纪律：
 *   · 未设置 `DAHUANG_LOG_DIR` ⇒ 恒返回 `backend/logs/<name>`（与改动前逐字同路径，生产零影响）；
 *   · 每次写入时动态读取 env（不缓存模块常量），允许隔离测试进程在 A/B 组之间即时切换干净目录。
 */

'use strict';

const path = require('path');

function logFilePath(fileName) {
  const override = process.env.DAHUANG_LOG_DIR;
  if (override && String(override).trim()) {
    return path.join(String(override).trim(), String(fileName));
  }
  return path.join(__dirname, '..', 'logs', String(fileName));
}

module.exports = { logFilePath };
