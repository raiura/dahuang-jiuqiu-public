/**
 * AI请求路由器 (v2.0)
 * 封装AI请求发送、自动重试、fallback逻辑
 *
 * 功能：
 * 1. 自动重试 — 网络/API临时失败时自动重试（默认1次）
 * 2. Fallback — 支持备用配置切换（主配置失败时尝试fallback配置）
 * 3. 指数退避 — 重试间隔随次数增加
 */

(function() {
    'use strict';

    const DEFAULTS = {
        maxRetries: 1,
        baseDelay: 1000,
        maxDelay: 10000,
        endpoint: '/dialogues'
    };

    class AIRouter {
        constructor(options = {}) {
            this.maxRetries = options.maxRetries ?? DEFAULTS.maxRetries;
            this.baseDelay = options.baseDelay ?? DEFAULTS.baseDelay;
            this.maxDelay = options.maxDelay ?? DEFAULTS.maxDelay;
            this.endpoint = options.endpoint || DEFAULTS.endpoint;
            this.apiBaseUrl = options.apiBaseUrl || (window.API_BASE || (window.location.origin + '/api'));
            this.getAuthHeaders = options.getAuthHeaders || (typeof getAuthHeaders === 'function' ? getAuthHeaders : () => ({
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${localStorage.getItem('galgame_token') || ''}`
            }));
        }

        /**
         * 发送请求（带自动重试）
         * @param {Object} payload — 请求体
         * @param {Object} options — { maxRetries, fallbackPayload }
         * @returns {Promise<Object>} 后端响应
         */
        async send(payload, options = {}) {
            const maxRetries = options.maxRetries ?? this.maxRetries;
            const fallbackPayload = options.fallbackPayload || null;
            let lastError;

            for (let attempt = 0; attempt <= maxRetries; attempt++) {
                try {
                    const result = await this._doRequest(payload);
                    if (attempt > 0) {
                        console.log(`[AIRouter] 第${attempt + 1}次请求成功`);
                    }
                    return result;
                } catch (err) {
                    lastError = err;
                    const isRetryable = this._isRetryableError(err);

                    if (attempt < maxRetries && isRetryable) {
                        const delay = Math.min(this.baseDelay * Math.pow(2, attempt), this.maxDelay);
                        console.warn(`[AIRouter] 第${attempt + 1}次请求失败，${delay}ms后重试:`, err.message);
                        await this._sleep(delay);
                    } else if (fallbackPayload && attempt === maxRetries) {
                        // 主配置全部失败，尝试fallback
                        console.warn('[AIRouter] 主配置请求失败，尝试fallback配置');
                        try {
                            const result = await this._doRequest(fallbackPayload);
                            console.log('[AIRouter] fallback请求成功');
                            return result;
                        } catch (fallbackErr) {
                            lastError = fallbackErr;
                        }
                    }
                }
            }

            throw lastError;
        }

        async _doRequest(payload) {
            const response = await fetch(`${this.apiBaseUrl}${this.endpoint}`, {
                method: 'POST',
                headers: this.getAuthHeaders(),
                body: JSON.stringify(payload)
            });

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                const err = new Error(errorData.message || `HTTP ${response.status}`);
                err.status = response.status;
                err.code = errorData.code;
                throw err;
            }

            return await response.json();
        }

        _isRetryableError(err) {
            // 可重试的错误：网络错误、429(限流)、502/503/504(网关错误)
            if (!err.status) return true; // 网络错误无status
            const retryableStatuses = [429, 502, 503, 504];
            return retryableStatuses.includes(err.status);
        }

        _sleep(ms) {
            return new Promise(resolve => setTimeout(resolve, ms));
        }
    }

    // 便捷函数：构建fallback payload（使用全局配置，不带模块覆盖）
    function buildFallbackPayload(primaryPayload) {
        if (!window.AIConfigStandard || !primaryPayload.aiSettings) {
            return null;
        }
        // 移除 moduleType，让后端使用全局默认配置
        const fallback = { ...primaryPayload };
        delete fallback.moduleType;
        return fallback;
    }

    window.AIRouter = AIRouter;
    window.AIConfigStandard = window.AIConfigStandard || {};
    window.AIConfigStandard.buildFallbackPayload = buildFallbackPayload;

    console.log('[AIRouter] v2.0 已加载');
})();
