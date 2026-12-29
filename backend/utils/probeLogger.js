/**
 * probeLogger — 观外实测探针（TD-GUANWAI-PROBE-20260818）
 *
 * 统一实测埋点约定（雷定音方向 2026-08-18：log 集中一处，勿东放西放）：
 *   - console（Logger.info，活日志流可见）+ 集中落盘 backend/logs/guanwai-probes.log
 *   - 统一前缀 [观外实测][<埋点>]，grep 一把梭：
 *       Select-String -Path backend/logs/guanwai-probes.log -Pattern '观外实测'
 *   - 失败静默，永不阻塞主流程（埋点不是业务）
 *
 * 埋点命名约定：<批次>-<环节>，如 P0-移动珠 / P1-活动珠 / P2-交互珠 /
 *   P3-月凝练 / P3-消费-月珠回退 / 演化-日推进 / 日凝练-触发 / 消费-坍缩层
 *
 * 实测节奏见：docs/运志/TEST-GUIDE-20260818-GUANWAI-P3_实测手顺.md
 * 经验固化见：docs/会典/66-世界数据治理层/ 或运志 WORKFLOW 实测规范文档
 */

const fs = require('fs');
const path = require('path');
const Logger = require('./logger');

const LOG_DIR = path.join(__dirname, '../logs');
const LOG_FILE = path.join(LOG_DIR, 'guanwai-probes.log');

/**
 * 打实测探针
 * @param {String} point - 埋点名（批次-环节）
 * @param {String} message - 内容（单行，勿带换行）
 */
function probe(point, message) {
  const line = `[观外实测][${point}] ${String(message).replace(/\n/g, ' ')}`;
  // jest 环境不写文件——测试跑批不污染实测基线（console 仍可见，单测调试不受影响）
  if (process.env.NODE_ENV !== 'test' || process.env.DAHUANG_LOG_DIR) {
    // ★支持 `DAHUANG_LOG_DIR` 干净目录隔离（显式指定目录时即使 jest 也写入该干净目录，便于探针核查）
    try {
      const file = require('./logPath').logFilePath('guanwai-probes.log');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `[${new Date().toISOString()}] ${line}\n`);
    } catch (_) { /* 落盘失败静默 */ }
  }
  Logger.info(line);
}

module.exports = { probe, LOG_FILE };
