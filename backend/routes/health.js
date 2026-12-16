/**
 * Health 路由 —— 世界数据治理层健康度指标
 *
 * 依据：TD-2026-0718-WDG-PHASE5 批次 D
 * 暴露端点：GET /api/health/world-data
 * 访问控制：本地访问（127.0.0.1 / ::1）或 admin 角色，避免敏感指标外泄。
 */

const express = require('express');
const router = express.Router();
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { runAllChecks } = require('../utils/worldDataHealth');

/**
 * 检查请求是否来自本地或具有 admin 角色
 */
function isAuthorized(req) {
  const clientIp = req.ip || req.connection.remoteAddress || '';
  const isLocal = clientIp === '127.0.0.1' || clientIp === '::1' || clientIp === '::ffff:127.0.0.1';
  const isAdmin = req.userRole === 'admin';
  return isLocal || isAdmin;
}

/**
 * GET /api/health/world-data
 * Query:
 *   - windowMinutes: 日志统计窗口（默认 60）
 *   - sampleSize: UserSave 抽样数（默认 100）
 *   - namespace: 日志命名空间过滤（默认 world_data_governance）
 */
router.get('/world-data', async (req, res) => {
  if (!isAuthorized(req)) {
    return ResponseUtil.error(res, '无权访问健康指标端点', 403);
  }

  try {
    const options = {
      windowMinutes: parseInt(req.query.windowMinutes, 10) || 60,
      sampleSize: parseInt(req.query.sampleSize, 10) || 100,
      namespace: req.query.namespace || 'world_data_governance'
    };

    const report = await runAllChecks(options);
    ResponseUtil.success(res, report);
  } catch (error) {
    Logger.error('[Health] 世界数据健康指标查询失败:', error);
    ResponseUtil.error(res, '健康指标查询失败', 500);
  }
});

/**
 * GET /api/health/backup
 * 备份镜像健康度——「镜像写失败要响亮」的机器可读面。
 *
 * 依据：2026-09-14 真机案 `chronicle-v2.json` 每 5 分钟 EPERM（外部进程持有镜像句柄 ⇒
 * rename 覆盖失败），当时只有一行 ERROR 日志 + 每 5 分钟一个告警文件 ⇒ 无人看见、
 * 镜像默默停在旧时点（而它正是 restoreAllIfEmpty 的恢复源与核验基线）。
 */
router.get('/backup', (req, res) => {
  if (!isAuthorized(req)) {
    return ResponseUtil.error(res, '无权访问健康指标端点', 403);
  }
  try {
    const BackupService = require('../services/backupService');
    ResponseUtil.success(res, BackupService.getMirrorHealth());
  } catch (error) {
    Logger.error('[Health] 备份镜像健康度查询失败:', error);
    ResponseUtil.error(res, '备份镜像健康度查询失败', 500);
  }
});

module.exports = router;
