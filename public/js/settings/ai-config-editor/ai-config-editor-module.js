/**
 * AIConfigEditor 模块专属配置扩展
 * 负责 dialogue / memory / experience 三个模块的覆盖配置面板渲染与折叠。
 * ★2c：movement 不在此面板（能力开关走「AI 能力」独立字段 capabilities.movementNarrative.enabled）。
 */

(function() {
    'use strict';

    if (typeof window === 'undefined' || !window.AIConfigEditor) {
        console.warn('[AIConfigEditorModule] AIConfigEditor class not found');
        return;
    }

    const proto = window.AIConfigEditor.prototype;

    proto.renderModulePanel = function(moduleType, label, moduleConfig) {
        const conf = moduleConfig || { enabled: false, systemPrompt: '', overrideConnection: null, overrideModel: null, overrideGeneration: null };
        const enabled = conf.enabled ? 'checked' : '';
        const conn = conf.overrideConnection || {};
        const model = conf.overrideModel || {};
        const gen = conf.overrideGeneration || {};

        return `
            <div class="module-panel" style="border: 1px solid rgba(138,109,59,0.2); border-radius: 10px; margin-bottom: 12px; overflow: hidden;">
                <div class="module-panel-header" style="padding: 12px 16px; background: rgba(138,109,59,0.08); cursor: pointer; display: flex; align-items: center; justify-content: space-between;"
                     data-ai-action="toggleModulePanel" data-ai-module-type="${moduleType}">
                    <div style="display: flex; align-items: center; gap: 10px;">
                        <span style="font-size: 16px;">${label}</span>
                        <label class="checkbox-label" style="margin: 0;">
                            <input type="checkbox" id="ai_module_${moduleType}_enabled" ${enabled}>
                            <span style="font-size: 12px;">启用专属配置</span>
                        </label>
                    </div>
                    <span id="ai_module_${moduleType}_arrow" style="transition: transform 0.2s;">▼</span>
                </div>
                <div class="module-panel-body" id="ai_module_${moduleType}_body" style="padding: 16px; display: none;">

                    <!-- ★G4（R-6·TD-20261024-AICFG-G4）：诚实提示——override* 输入格后端 0 消费
                         （G0 §三-3 母表实证：overrideConnection/overrideModel/overrideGeneration
                         全 backend grep 0 命中），配了不生效。只标注，不摘格、不接通（接通另案）。
                         注：对话档的「模块专属系统提示词」有消费方（dialoguePromptBuilder.js），不在此列。 -->
                    <div class="form-hint" style="margin-bottom: 12px; color: var(--text-secondary);">⚠️ 专属 API 覆盖（连接/模型/生成参数）暂未接入后端生效链，当前仅作存档记录。</div>

                    <!-- 系统提示词 -->
                    <div class="form-group" style="margin-bottom: 12px;">
                        <label style="font-size: 12px;">模块专属系统提示词</label>
                        <textarea class="form-input" id="ai_module_${moduleType}_systemPrompt" rows="2" placeholder="留空则使用全局默认提示词">${conf.systemPrompt || ''}</textarea>
                    </div>

                    <!-- 覆盖连接 -->
                    <div style="margin-bottom: 12px;">
                        <label class="checkbox-label" style="margin-bottom: 8px;">
                            <input type="checkbox" id="ai_module_${moduleType}_overrideConn" ${conn.provider ? 'checked' : ''}>
                            <span style="font-size: 12px;">覆盖全局连接设置</span>
                        </label>
                        <div id="ai_module_${moduleType}_connFields" style="display: ${conn.provider ? 'block' : 'none'}; padding-left: 20px;">
                            <div class="form-row">
                                <div class="form-group">
                                    <label style="font-size: 11px;">提供商</label>
                                    <select class="form-select" id="ai_module_${moduleType}_provider">
                                        <option value="">-- 继承全局 --</option>
                                        <option value="openai" ${conn.provider === 'openai' ? 'selected' : ''}>OpenAI</option>
                                        <option value="anthropic" ${conn.provider === 'anthropic' ? 'selected' : ''}>Anthropic</option>
                                        <option value="deepseek" ${conn.provider === 'deepseek' ? 'selected' : ''}>DeepSeek</option>
                                        <option value="siliconflow" ${conn.provider === 'siliconflow' ? 'selected' : ''}>SiliconFlow</option>
                                    </select>
                                </div>
                                <div class="form-group">
                                    <label style="font-size: 11px;">API 密钥</label>
                                    <input type="password" class="form-input" id="ai_module_${moduleType}_apiKey" placeholder="留空则继承全局" value="${conn.apiKey || ''}">
                                </div>
                            </div>
                            <div class="form-group">
                                <label style="font-size: 11px;">Base URL</label>
                                <input type="text" class="form-input" id="ai_module_${moduleType}_baseUrl" placeholder="留空则继承全局" value="${conn.baseUrl || ''}">
                            </div>
                        </div>
                    </div>

                    <!-- 覆盖模型 -->
                    <div style="margin-bottom: 12px;">
                        <label class="checkbox-label" style="margin-bottom: 8px;">
                            <input type="checkbox" id="ai_module_${moduleType}_overrideModel" ${model.name ? 'checked' : ''}>
                            <span style="font-size: 12px;">覆盖全局模型</span>
                        </label>
                        <div id="ai_module_${moduleType}_modelFields" style="display: ${model.name ? 'block' : 'none'}; padding-left: 20px;">
                            <div class="form-row">
                                <div class="form-group">
                                    <label style="font-size: 11px;">模型</label>
                                    <input type="text" class="form-input" id="ai_module_${moduleType}_modelName" placeholder="如 gpt-4o, deepseek-chat" value="${model.name || ''}">
                                </div>
                                <div class="form-group">
                                    <label style="font-size: 11px;">自定义模型名</label>
                                    <input type="text" class="form-input" id="ai_module_${moduleType}_customModel" placeholder="可选" value="${model.customModelName || ''}">
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- 覆盖生成参数 -->
                    <div>
                        <label class="checkbox-label" style="margin-bottom: 8px;">
                            <input type="checkbox" id="ai_module_${moduleType}_overrideGen" ${gen.temperature !== undefined ? 'checked' : ''}>
                            <span style="font-size: 12px;">覆盖全局生成参数</span>
                        </label>
                        <div id="ai_module_${moduleType}_genFields" style="display: ${gen.temperature !== undefined ? 'block' : 'none'}; padding-left: 20px;">
                            <div class="form-row">
                                <div class="form-group">
                                    <label style="font-size: 11px;">Temperature</label>
                                    <input type="number" class="form-input" id="ai_module_${moduleType}_temperature" step="0.1" min="0" max="2" value="${gen.temperature !== undefined ? gen.temperature : ''}">
                                </div>
                                <div class="form-group">
                                    <label style="font-size: 11px;">Max Tokens</label>
                                    <!-- ★TD-AITRUNC-P2（2026-09-23）：max=8000 与 userAIConfig.js:35 / validators(aiSettings.parameters.maxTokens) 三处一致，改上限请同改 -->
                                    <input type="number" class="form-input" id="ai_module_${moduleType}_maxTokens" min="100" max="8000" value="${gen.maxTokens !== undefined ? gen.maxTokens : ''}">
                                </div>
                            </div>
                        </div>
                    </div>

                </div>
            </div>
        `;
    };

    proto.toggleModulePanel = function(moduleType) {
        const body = document.getElementById(`ai_module_${moduleType}_body`);
        const arrow = document.getElementById(`ai_module_${moduleType}_arrow`);
        if (!body) return;
        const isOpen = body.style.display === 'block';
        body.style.display = isOpen ? 'none' : 'block';
        if (arrow) arrow.style.transform = isOpen ? 'rotate(0deg)' : 'rotate(180deg)';
    };
})();
