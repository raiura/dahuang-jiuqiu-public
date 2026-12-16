/**
 * AIConfigEditor 连接配置扩展
 * 负责模型提供商、模型选择、API Key、Base URL、上下文窗口的 UI 更新。
 */

(function() {
    'use strict';

    if (typeof window === 'undefined' || !window.AIConfigEditor) {
        console.warn('[AIConfigEditorConnection] AIConfigEditor class not found');
        return;
    }

    const proto = window.AIConfigEditor.prototype;

    proto.updateModelOptions = function() {
        const provider = document.getElementById('ai_provider')?.value || 'openai';
        const modelSelect = document.getElementById('ai_model');
        const customModelInput = document.getElementById('ai_customModel');
        if (!modelSelect) return;

        const models = (this.models[provider] || []).filter(m => m.id !== '__custom__');
        let html = models.map(m => `
            <option value="${m.id}" data-context="${m.context}" data-cost="${m.cost}">${m.name}</option>
        `).join('');
        html += `<option value="__custom__">✏️ 自定义模型...</option>`;
        modelSelect.innerHTML = html;

        const isCustomProvider = provider === 'custom';
        if (isCustomProvider && customModelInput) {
            modelSelect.value = '__custom__';
            modelSelect.style.display = 'none';
            customModelInput.style.display = 'block';
        } else if (customModelInput) {
            modelSelect.style.display = 'block';
            customModelInput.style.display = 'none';
        }
        if (customModelInput) {
            customModelInput.value = '';
        }
        this.updateModelInfo();
        this.updateBaseUrlHint(provider);
    };

    proto.updateModelInfo = function() {
        const modelSelect = document.getElementById('ai_model');
        const modelInfo = document.getElementById('ai_modelInfo');
        const customModelInput = document.getElementById('ai_customModel');
        if (!modelSelect || !modelInfo) return;

        const isCustom = modelSelect.value === '__custom__';
        if (isCustom && customModelInput?.value) {
            modelInfo.innerHTML = `
                <div class="model-badge">
                    <span class="model-name">${customModelInput.value}</span>
                    <span class="model-context">自定义模型</span>
                </div>
            `;
            modelInfo.style.display = 'block';
            return;
        }

        const selected = modelSelect.options[modelSelect.selectedIndex];
        if (selected && !isCustom) {
            const context = selected.dataset.context;
            const cost = selected.dataset.cost;

            modelInfo.innerHTML = `
                <div class="model-badge">
                    <span class="model-name">${selected.text}</span>
                    <span class="model-context">上下文: ${context}</span>
                    <span class="model-cost">成本: ${cost}</span>
                </div>
            `;
            modelInfo.style.display = 'block';
        } else {
            modelInfo.style.display = 'none';
        }
    };

    proto.toggleCustomModel = function() {
        const modelSelect = document.getElementById('ai_model');
        const customModelInput = document.getElementById('ai_customModel');
        if (!modelSelect || !customModelInput) return;

        if (modelSelect.value === '__custom__') {
            customModelInput.style.display = 'block';
            customModelInput.focus();
        } else {
            customModelInput.style.display = 'none';
        }
        this.updateModelInfo();
    };

    proto.toggleCustomContext = function() {
        const contextSelect = document.getElementById('ai_contextWindow');
        const customContextInput = document.getElementById('ai_customContextWindow');
        if (!contextSelect || !customContextInput) return;

        if (contextSelect.value === 'custom') {
            customContextInput.style.display = 'block';
            customContextInput.focus();
        } else {
            customContextInput.style.display = 'none';
        }
    };

    proto.updateBaseUrlHint = function(provider) {
        const baseUrlInput = document.getElementById('ai_baseUrl');
        const baseUrlHint = document.getElementById('ai_baseUrlHint');
        if (!baseUrlInput || !baseUrlHint) return;

        const defaultUrls = {
            openai: 'https://api.openai.com/v1',
            anthropic: 'https://api.anthropic.com/v1',
            google: 'https://generativelanguage.googleapis.com/v1beta',
            openrouter: 'https://openrouter.ai/api/v1',
            deepseek: 'https://api.deepseek.com/v1',
            moonshot: 'https://api.moonshot.cn/v1',
            siliconflow: 'https://api.siliconflow.cn/v1',
            aliyun: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            azure: 'https://<resource>.openai.azure.com/openai/deployments/<deployment>',
            local: 'http://localhost:8000/v1',
            custom: 'https://your-api.com/v1'
        };

        const defaultUrl = defaultUrls[provider] || defaultUrls.openai;
        baseUrlInput.placeholder = defaultUrl;
        baseUrlHint.textContent = `${provider} 默认地址: ${defaultUrl}`;
    };
})();
