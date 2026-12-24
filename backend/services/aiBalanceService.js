/**
 * ★2026-12-23 轻量版 · DeepSeek 账户余额只读查询
 *
 * 做什么：用当前生效的 DeepSeek 官方 Key，服务端 GET https://api.deepseek.com/user/balance，
 *   把老板的余额字段归一给主窗口设置面板「余额」一行；不持久化、不扣费、不缓存失败。
 *
 * 边界（轻量版）：
 *   - 只认 DeepSeek 官方主机 `api.deepseek.com`；其他供应商/代理不猜余额接口，返回 supported:false。
 *   - 只由服务端调用；Key 不从前端 body 来、不写日志、不返回给前端。
 *   - 进程内 LRU + TTL 120s（同一用户+同一 Key+同一来源）；`forceRefresh` 仅给手动刷新。
 *   - 查询失败只返回错误态，**绝不显示成 0**，绝不阻塞对话。
 *
 * 余额接口文档：https://api-docs.deepseek.com/zh-cn/api/get-user-balance/
 *   200 → { is_available: boolean, balance_infos: [{ currency, total_balance, granted_balance, topped_up_balance }] }
 */
'use strict';

const crypto = require('crypto');

const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance';
const DEEPSEEK_HOST = 'api.deepseek.com';
const CACHE_TTL_MS = 120 * 1000;
const CACHE_MAX = 200;
const FETCH_TIMEOUT_MS = 8000;

/** @type {Map<string, { at:number, data:object }>} */
const _cache = new Map();

function _truthy(v) {
  return v === true || v === 'true' || v === 1;
}

function _tokenString(v) {
  if (v === null || v === undefined) return '';
  return String(v);
}

function _isDeepSeekOfficial(apiUrl) {
  try {
    const u = new URL(String(apiUrl || '').trim());
    return u.protocol === 'https:' && String(u.hostname || '').toLowerCase() === DEEPSEEK_HOST;
  } catch (_) {
    return false;
  }
}

function _cacheKey(userId, apiKey, apiUrl) {
  const keyHash = crypto.createHash('sha256').update(String(apiKey || '')).digest('hex').slice(0, 16);
  return `${String(userId || 'anon')}|${apiUrl || ''}|${keyHash}`;
}

function _putCache(key, data, now) {
  if (_cache.size >= CACHE_MAX) {
    const oldest = _cache.keys().next().value;
    if (oldest !== undefined) _cache.delete(oldest);
  }
  _cache.set(key, { at: now, data });
}

function _normalizeBalancePayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const infos = payload.balance_infos;
  if (!Array.isArray(infos)) return null;
  return {
    isAvailable: _truthy(payload.is_available),
    balances: infos
      .filter((b) => b && typeof b === 'object')
      .map((b) => ({
        currency: _tokenString(b.currency),
        totalBalance: _tokenString(b.total_balance),
        grantedBalance: _tokenString(b.granted_balance),
        toppedUpBalance: _tokenString(b.topped_up_balance)
      }))
  };
}

/**
 * @param {object} opts
 * @param {string} [opts.userId]    只用于缓存分区，不出接口、不写日志
 * @param {string} [opts.apiKey]    服务端已解密的生效 Key
 * @param {string} [opts.apiUrl]    当前生效的 API 地址
 * @param {boolean} [opts.forceRefresh] 手动刷新：跳过 TTL 缓存
 * @param {number} [opts.now]       测试可注入
 * @returns {Promise<object>} 始终 resolve（成败都带 supported/ok），不抛给路由
 */
async function getBalance({ userId = '', apiKey = '', apiUrl = '', forceRefresh = false, now = Date.now() } = {}) {
  if (!apiKey) {
    return { supported: false, ok: false, reason: 'missing_api_key', message: '还没有配置 API Key，无法查询余额。' };
  }
  if (!_isDeepSeekOfficial(apiUrl)) {
    return {
      supported: false,
      ok: false,
      reason: 'unsupported_provider',
      message: '余额查询目前仅支持 DeepSeek 官方接口（api.deepseek.com）；当前连接请到服务商控制台查看。'
    };
  }

  const key = _cacheKey(userId, apiKey, apiUrl);
  const cached = _cache.get(key);
  if (!forceRefresh && cached && (now - cached.at) < CACHE_TTL_MS) {
    return { ...cached.data, cached: true };
  }

  let response;
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => { try { controller.abort(); } catch (_) { /* 静默 */ } }, FETCH_TIMEOUT_MS) : null;
    try {
      response = await fetch(DEEPSEEK_BALANCE_URL, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json'
        },
        ...(controller ? { signal: controller.signal } : {})
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
    return {
      supported: true,
      ok: false,
      reason: aborted ? 'timeout' : 'network_error',
      message: aborted ? '余额查询超时，稍后再点刷新试试。' : '暂时连不上 DeepSeek 余额接口，稍后再点刷新试试。'
    };
  }

  if (!response.ok) {
    let reason = 'provider_error';
    if (response.status === 401 || response.status === 403) reason = 'auth_failed';
    else if (response.status === 429) reason = 'rate_limited';
    const messages = {
      auth_failed: '余额查询失败：API Key 无效或没有权限，请检查连接。',
      rate_limited: '余额查询太频繁，稍后再点刷新试试。',
      provider_error: `余额暂时查不到（DeepSeek 返回 HTTP ${response.status}），稍后再试。`
    };
    return { supported: true, ok: false, reason, message: messages[reason] };
  }

  let payload;
  try {
    payload = await response.json();
  } catch (_) {
    return { supported: true, ok: false, reason: 'invalid_response', message: '余额接口返回的格式看不懂，暂时查不到余额。' };
  }
  const normalized = _normalizeBalancePayload(payload);
  if (!normalized) {
    return { supported: true, ok: false, reason: 'invalid_response', message: '余额接口没有返回余额字段，暂时查不到余额。' };
  }

  const data = {
    supported: true,
    ok: true,
    provider: 'deepseek',
    source: 'official',
    fetchedAt: new Date(now).toISOString(),
    cached: false,
    ...normalized
  };
  _putCache(key, data, now);
  return data;
}

/** 仅测试用：清缓存，避免用例互相污染。 */
function _clearBalanceCacheForTests() {
  _cache.clear();
}

module.exports = {
  getBalance,
  _isDeepSeekOfficial,
  _normalizeBalancePayload,
  _clearBalanceCacheForTests,
  CACHE_TTL_MS,
  FETCH_TIMEOUT_MS,
  DEEPSEEK_BALANCE_URL,
  DEEPSEEK_HOST
};
