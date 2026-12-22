/**
 * 本机用户资产上传路由（TD-20261220-CG-LOCAL-IMG1）
 * POST /api/user-assets —— verifyToken + raw 8mb + magic bytes；不提供列表 / 删除 / 清理接口。
 */
const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { saveImage } = require('../services/userAssetStore');

const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const UNSUPPORTED_MESSAGE = '仅支持 PNG / JPEG / WebP / GIF 图片，不支持 SVG';
const TOO_LARGE_MESSAGE = '图片超过 8MB 上限';
const rawParser = express.raw({ type: ALLOWED_IMAGE_TYPES, limit: '8mb' });

function handleUpload(req, res) {
  if (!Buffer.isBuffer(req.body)) {
    return res.status(415).json({ success: false, message: UNSUPPORTED_MESSAGE });
  }
  if (req.body.length === 0) {
    return res.status(400).json({ success: false, message: '图片内容为空' });
  }
  return saveImage(req.body).then((saved) => {
    Logger.info(`本机图片已保存: ${saved.name} (${saved.bytes} bytes)`);
    res.status(201);
    return ResponseUtil.success(res, { url: saved.url, bytes: saved.bytes, sha256: saved.sha256 }, '图片已保存到本机', 201);
  }).catch((err) => {
    if (err && err.code === 'IMAGE_TOO_LARGE') {
      return res.status(413).json({ success: false, message: TOO_LARGE_MESSAGE });
    }
    if (err && err.code === 'UNSUPPORTED_IMAGE_TYPE') {
      return res.status(415).json({ success: false, message: UNSUPPORTED_MESSAGE });
    }
    if (err && err.code === 'EMPTY_IMAGE') {
      return res.status(400).json({ success: false, message: '图片内容为空' });
    }
    Logger.error('保存本机图片失败:', err);
    return ResponseUtil.error(res, '图片保存失败', 500);
  });
}

// 路由内局部 4 参错误中间件：把 body-parser 超限错误落成 413 JSON，不走 Express 默认 HTML 错误页。
function rawErrorHandler(err, req, res, next) {
  if (err && (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413)) {
    return res.status(413).json({ success: false, message: TOO_LARGE_MESSAGE });
  }
  if (err && (err.type === 'entity.parse.failed' || err.status === 400)) {
    return res.status(400).json({ success: false, message: '图片内容格式错误' });
  }
  return next(err);
}

router.post('/', authMiddleware.verifyToken, rawParser, handleUpload, rawErrorHandler);

module.exports = router;
