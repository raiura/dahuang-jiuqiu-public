/**
 * 限流中间件 · 基于既有 lru-cache（零新增依赖）
 *
 * 用途（TD-20260912-SERVER-SECURITY · P0-B / R2）：
 *   登录、注册等凭证类端点此前无限流——外网开放后可被暴力破解、批量刷号。
 *
 * 设计：
 *   - 固定窗口计数（窗口内超过 max 次即 429），条目由 lru-cache 的 ttl 自动回收
 *   - 默认跳过本机（127.0.0.1 / ::1）——本机运维与 Playwright/jest 测试不被误伤
 *   - 超限返回 429 + Retry-After，并带 X-RateLimit-* 头便于前端提示
 *
 * 注意：计数为进程内存态，重启即清零（当前单实例部署·可接受）。
 *       若日后多实例/经反代部署，需改共享存储（Redis）并正确设置 `app.set('trust proxy', ...)`，
 *       否则 req.ip 会退化为代理 IP 导致全局限流。
 *
 * @param {object}  opts
 * @param {number}  opts.windowMs      窗口毫秒（默认 60000）
 * @param {number}  opts.max           窗口内最大请求数（默认 10）
 * @param {boolean} opts.skipLocalhost 是否跳过本机（默认 true）
 * @param {string}  opts.message       超限提示文案
 * @returns {Function} express 中间件
 */
const { LRUCache } = require('lru-cache');
const ResponseUtil = require('../utils/response');

const LOCAL_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function rateLimit({ windowMs = 60 * 1000, max = 10, skipLocalhost = true, message } = {}) {
  // ttl 设为窗口的 2 倍：既保证窗口语义，又自动回收冷键（避免内存无界增长）
  const buckets = new LRUCache({ max: 20000, ttl: Math.max(windowMs * 2, 1000) });

  return function rateLimitMiddleware(req, res, next) {
    const ip = req.ip || (req.connection && req.connection.remoteAddress) || 'unknown';

    if (skipLocalhost && LOCAL_ADDRESSES.has(ip)) {
      return next();
    }

    const now = Date.now();
    let entry = buckets.get(ip);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
    }
    entry.count += 1;
    buckets.set(ip, entry);

    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - entry.count)));

    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return ResponseUtil.error(
        res,
        message || `请求过于频繁，请 ${retryAfter} 秒后再试`,
        429
      );
    }

    return next();
  };
}

module.exports = rateLimit;
module.exports.rateLimit = rateLimit;
module.exports.LOCAL_ADDRESSES = LOCAL_ADDRESSES;
