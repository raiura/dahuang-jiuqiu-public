/**
 * User Settings Service
 * 统一封装用户 AI / Embedding 配置的后端同步，供设置页面各模块使用。
 * 全局脚本风格，无 ES Module。
 */
(function () {
    'use strict';

    const AI_CONFIG_ENDPOINT = '/user/settings/ai-config';
    const EMBEDDING_CONFIG_ENDPOINT = '/user/settings/embedding-config';

    /**
     * 判断是否具备认证条件（有 token）。
     * 未登录时直接走本地兜底，不向后端发送注定失败的请求。
     */
    function hasAuth() {
        if (typeof localStorage === 'undefined') return false;
        const keys = (typeof window !== 'undefined' && window.APP_CONFIG?.KEYS) || {};
        return !!(localStorage.getItem(keys.TOKEN) || localStorage.getItem('galgame_token'));
    }

    /**
     * 兼容裸 fetch：当 window.API 不存在时，使用原生 fetch 兜底。
     */
    async function request(method, endpoint, body) {
        if (typeof window !== 'undefined' && window.API) {
            if (method === 'GET') return window.API.get(endpoint);
            if (method === 'PUT') return window.API.put(endpoint, body);
        }

        // 裸 fetch 兜底
        const apiBase = (typeof window !== 'undefined' && window.APP_CONFIG?.API_BASE)
            || window.API_BASE
            || (window.location.origin + '/api');
        const url = endpoint.startsWith('http') ? endpoint : `${apiBase}${endpoint}`;

        const headers = { 'Content-Type': 'application/json' };
        const keys = (typeof window !== 'undefined' && window.APP_CONFIG?.KEYS) || {};
        const token = localStorage.getItem(keys.TOKEN) || localStorage.getItem('galgame_token') || '';
        if (token) headers['Authorization'] = `Bearer ${token}`;

        const options = {
            method,
            headers
        };
        if (body !== undefined) options.body = JSON.stringify(body);

        const response = await fetch(url, options);
        if (!response.ok) {
            const text = await response.text().catch(() => '');
            throw new Error(`HTTP ${response.status}: ${text || response.statusText}`);
        }
        const contentType = response.headers.get('content-type');
        if (contentType && contentType.includes('application/json')) {
            return await response.json();
        }
        return await response.text();
    }

    async function saveAIConfig(config) {
        if (!hasAuth()) {
            console.log('[UserSettingsService] 未登录，跳过后端 AI 配置同步');
            return null;
        }
        try {
            const result = await request('PUT', AI_CONFIG_ENDPOINT, config);
            console.log('[UserSettingsService] AI 配置已保存到后端');
            return result;
        } catch (error) {
            console.warn('[UserSettingsService] 保存 AI 配置失败:', error);
            // 不抛致命错误，调用方仍可继续本地保存逻辑
            return null;
        }
    }

    async function loadAIConfig() {
        if (!hasAuth()) {
            console.log('[UserSettingsService] 未登录，跳过后端 AI 配置加载');
            return null;
        }
        try {
            return await request('GET', AI_CONFIG_ENDPOINT);
        } catch (error) {
            console.warn('[UserSettingsService] 加载 AI 配置失败:', error);
            return null;
        }
    }

    async function saveEmbeddingConfig(config) {
        if (!hasAuth()) {
            console.log('[UserSettingsService] 未登录，跳过后端 Embedding 配置同步');
            return null;
        }
        try {
            const result = await request('PUT', EMBEDDING_CONFIG_ENDPOINT, config);
            console.log('[UserSettingsService] Embedding 配置已保存到后端');
            return result;
        } catch (error) {
            console.warn('[UserSettingsService] 保存 Embedding 配置失败:', error);
            return null;
        }
    }

    async function loadEmbeddingConfig() {
        if (!hasAuth()) {
            console.log('[UserSettingsService] 未登录，跳过后端 Embedding 配置加载');
            return null;
        }
        try {
            return await request('GET', EMBEDDING_CONFIG_ENDPOINT);
        } catch (error) {
            console.warn('[UserSettingsService] 加载 Embedding 配置失败:', error);
            return null;
        }
    }

    const userSettingsService = {
        saveAIConfig,
        loadAIConfig,
        saveEmbeddingConfig,
        loadEmbeddingConfig
    };

    if (typeof window !== 'undefined') {
        window.userSettingsService = userSettingsService;
    }
})();
