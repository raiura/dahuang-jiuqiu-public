/**
 * SETTINGS-BOOKIO S1 · 完整书本导出路由
 *
 * POST /api/book/export
 *   管理员登录后，从当前连接的生产库生成完整 `dhjq-story-pack`（含本地化 CG/图片资源），
 *   返回 ZIP 下载。只读数据库；临时目录由 service 负责清理。
 *
 * 权限口径（雷 2026-12-17）：现阶段 admin 登录即最高权限；本批只要求 verifyToken，
 * 不新造管理员/作者/普通用户隔离，也不复用旧 /api/worldbook 写口。
 */
const express = require('express');
const mongoose = require('mongoose');
const Logger = require('../utils/logger');
const ResponseUtil = require('../utils/response');

const STORY_VERSION_RX = /^[0-9A-Za-z._+-]{1,80}$/;

function createBookExportRouter(deps = {}) {
  const service = deps.service || require('../../packaging/lib/book-export');
  const healthService = deps.healthService || require('../../packaging/lib/story-health');
  const loadSource = deps.loadSource || (() => service.loadStorySource({ ObjectId: mongoose.Types.ObjectId }));
  const dbProvider = deps.dbProvider || (() => mongoose.connection.db);
  const logger = deps.Logger || Logger;
  const router = express.Router();

  // DATAHEALTH · 2026-12-21：只读故事包引用体检。不写库、不生成 ZIP、不改导出器 fail-closed。
  router.get('/story-health', async (req, res) => {
    try {
      logger.info('[BookHealth] 开始故事包引用体检');
      const source = loadSource();
      const report = await healthService.scanStoryReferenceHealth({ db: dbProvider(), source });
      res.setHeader('Cache-Control', 'no-store');
      logger.info('[BookHealth] 故事包引用体检完成', `status=${report.status}`, `unresolvedGroups=${report.summary.unresolvedGroups}`, `unresolvedRefs=${report.summary.unresolvedReferences}`);
      return ResponseUtil.success(res, report);
    } catch (error) {
      logger.error('[BookHealth] 故事包引用体检失败', error && error.message ? error.message : error);
      if (!res.headersSent) return ResponseUtil.error(res, `故事包引用体检失败：${error && error.message ? error.message : '未知错误'}`, 500);
    }
  });

  router.post('/export', async (req, res) => {
    const rawVersion = req.body && req.body.storyVersion;
    let storyVersion = null;
    if (rawVersion != null && rawVersion !== '') {
      storyVersion = String(rawVersion).trim();
      if (!STORY_VERSION_RX.test(storyVersion)) {
        return res.status(400).json({ success: false, message: '故事版本格式非法（仅限字母/数字/._+-，1–80位）' });
      }
    }

    let result = null;
    try {
      logger.info('[BookExport] 开始生成完整书本包', storyVersion ? `storyVersion=${storyVersion}` : 'storyVersion=source默认');
      result = await service.createCompleteBookArchive({
        db: dbProvider(),
        ObjectId: mongoose.Types.ObjectId,
        storyVersion,
      });
      const manifest = result.manifest;
      const safeName = `${manifest.storyId}-${manifest.storyVersion}.zip`.replace(/[^A-Za-z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Book-Export-Content-Hash', String(manifest.contentHash || ''));
      res.setHeader('X-Book-Export-Resource-Count', String(result.resources ? result.resources.count : 0));
      logger.info('[BookExport] 完整书本包生成完成', `zip=${safeName}`, `contentHash=${manifest.contentHash}`, `resources=${result.resources ? result.resources.count : 0}`);
      let cleaned = false;
      const cleanup = () => { if (!cleaned) { cleaned = true; try { service.cleanupCompleteBookArchive(result); } catch (e) { logger.warn('[BookExport] 临时目录清理失败', e.message); } } };
      res.download(result.zipPath, safeName, (error) => {
        cleanup();
        if (error) {
          logger.error('[BookExport] ZIP 下载失败', error.message);
          if (!res.headersSent) res.status(500).json({ success: false, message: '完整书本 ZIP 下载失败' });
        }
      });
    } catch (error) {
      if (result) { try { service.cleanupCompleteBookArchive(result); } catch (_) { /* 主错误保留 */ } }
      logger.error('[BookExport] 完整书本导出失败', error && error.message ? error.message : error);
      if (!res.headersSent) res.status(500).json({ success: false, message: `完整书本导出失败：${error && error.message ? error.message : '未知错误'}` });
    }
  });

  return router;
}

module.exports = createBookExportRouter();
module.exports.createBookExportRouter = createBookExportRouter;
