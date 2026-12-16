/**
 * 用户设置面板模块
 * 从 galgame_framework.html 提取
 * 功能：管理用户个人设置和AI配置
 * 
 * v2.1 重构：游戏笔记面板直接读取 settings.html 的 galgame_ai_settings_v2
 * - 经历生成页改为只读显示 modules.experience 配置
 * - AI配置页改为预设卡片 + 完整配置摘要 + 模块专属配置状态
 */

(function() {
    'use strict';

    /**
     * 统一 localStorage key（兼容 config.js 未加载的场景）
     */
    const STORAGE_KEYS = (typeof window !== 'undefined' && window.APP_CONFIG?.KEYS) || {
        AI_PRESETS: 'galgame_ai_presets',
        AI_SELECTED_PRESET: 'ai_selected_preset',
        CURRENT_SAVE_ID: 'galgame_current_save_id'
    };

    // 用户设置数据结构
    let userSettings = {
        worldbook: {
            background: '',
            entries: []
        },
        prompt: {
            personality: '',
            dialogStyle: '',
            restrictions: ''
        },
        ai: {
            apiKey: '',
            provider: '',
            apiUrl: '',
            model: '',
            temperature: 0.7,
            topP: 0.9,
            maxTokens: 2000,
            presencePenalty: 0,
            streaming: true,
            thinkChain: false,
            jsonMode: false,
            systemPrompt: ''
        }
    };
    
    let aiPresets = [];
    let currentPresetId = null;
    
    // v2.2: 模块功能开关（对话/记忆/经历的手动触发开关）
    const MODULE_SWITCHES_KEY = 'galgame_module_switches';
    function loadModuleSwitches() {
        try {
            const raw = localStorage.getItem(MODULE_SWITCHES_KEY);
            if (raw) return JSON.parse(raw);
        } catch (e) {}
        return { dialogue: true, memory: true, experience: true };
    }
    function saveModuleSwitches(switches) {
        localStorage.setItem(MODULE_SWITCHES_KEY, JSON.stringify(switches));
    }
    function toggleModuleSwitch(moduleType) {
        const switches = loadModuleSwitches();
        switches[moduleType] = !switches[moduleType];
        saveModuleSwitches(switches);
        // 刷新对应面板
        if (moduleType === 'dialogue') renderDialogueConfigDisplay();
        if (moduleType === 'memory') renderMemoryConfigDisplay();
        if (moduleType === 'experience') renderExperienceFromSettings();
        return switches[moduleType];
    }
    
    // DOM元素缓存
    let elements = {};
    
    // 初始化DOM元素引用
    function initElements() {
        elements = {
            userSettingsPanel: document.getElementById('user-settings-panel'),
            userBackground: document.getElementById('user-background'),
            userPersonality: document.getElementById('user-personality'),
            userDialogStyle: document.getElementById('user-dialog-style'),
            userRestrictions: document.getElementById('user-restrictions'),
            userApiKey: document.getElementById('user-api-key'),
            userApiProvider: document.getElementById('user-api-provider'),
            userApiUrl: document.getElementById('user-api-url'),
            userModel: document.getElementById('user-model-name'),
            userTemperature: document.getElementById('user-temperature'),
            userTopP: document.getElementById('user-top-p'),
            userMaxTokens: document.getElementById('user-max-tokens'),
            userPresencePenalty: document.getElementById('user-presence-penalty'),
            userStreaming: document.getElementById('user-streaming'),
            userThinkChain: document.getElementById('user-think-chain'),
            userJsonMode: document.getElementById('user-json-mode'),
            userSystemPrompt: document.getElementById('user-system-prompt'),
            presetName: document.getElementById('preset-name'),
            // 用户角色元素（HTML id: user-player-*）
            userPlayerName: document.getElementById('user-player-name'),
            userPlayerTitle: document.getElementById('user-player-title'),
            userPlayerBackground: document.getElementById('user-player-background'),
            userPlayerPersonality: document.getElementById('user-player-personality'),
            userPlayerAppearance: document.getElementById('user-player-appearance'),
            userPlayerCultivation: document.getElementById('user-player-cultivation'),
            userPlayerAbilities: document.getElementById('user-player-abilities'),
            userPlayerItems: document.getElementById('user-player-items'),
            userPlayerRelationships: document.getElementById('user-player-relationships'),
            userPlayerGoals: document.getElementById('user-player-goals')
        };
    }
    
    // 从localStorage加载用户设置
    function loadUserSettingsFromStorage() {
        // 0. 优先读取标准格式 v2.0（多AI模块统一配置）
        if (window.AIConfigStandard) {
            const stdConfig = window.AIConfigStandard.loadFromStorage();
            if (stdConfig) {
                const flat = window.AIConfigStandard.flattenToLegacy(stdConfig);
                userSettings.ai = { ...flat, ...userSettings.ai };
                console.log('[UserSettings] 已加载标准格式AI配置');
            }
        }
        
        // 1. 读取游戏页面自己的设置格式
        const saved = localStorage.getItem('galgame_user_settings');
        if (saved) {
            try {
                const parsed = JSON.parse(saved);
                // 深度合并 ai 配置：localStorage 作为基础，但不覆盖已由后端同步的最新值
                const localAI = parsed.ai || {};
                userSettings = { ...userSettings, ...parsed };
                userSettings.ai = { ...localAI, ...userSettings.ai };
            } catch (e) {
                console.error('解析用户设置失败:', e);
            }
        }
        
        // 2. 兼容 settings.html / user-settings.html 保存的 AI 配置（统一键名 galgame_ai_settings）
        const aiSaved = localStorage.getItem('galgame_ai_settings');
        if (aiSaved) {
            try {
                const aiParsed = JSON.parse(aiSaved);
                const extracted = extractAISettings(aiParsed);
                // localStorage 的 AI 配置不覆盖已由后端同步的值
                userSettings.ai = { ...extracted, ...userSettings.ai };
            } catch (e) {
                console.error('解析AI设置失败:', e);
            }
        }
    }
    
    // 提取 AI 设置：兼容后端扁平结构、旧版扁平结构和 ai-config-editor.js 的嵌套结构
    function extractAISettings(aiConfig) {
        if (!aiConfig || typeof aiConfig !== 'object') return {};
        
        // 优先使用标准格式转换器（自动识别并迁移所有旧格式）
        if (window.AIConfigStandard) {
            return window.AIConfigStandard.flattenToLegacy(aiConfig);
        }
        
        // 区分前端嵌套结构：model 必须是对象，且至少存在 connection 或 generation
        const isFrontendNested = typeof aiConfig.model === 'object' && aiConfig.model !== null && (typeof aiConfig.connection === 'object' || typeof aiConfig.generation === 'object');
        
        if (!isFrontendNested) {
            // 后端扁平结构 或 旧版扁平结构
            // 后端返回的结构：apiUrl, model(字符串), customModel, parameters{...}, memory{...}, retry{...}
            const params = aiConfig.parameters || {};
            return {
                apiKey: aiConfig.apiKey || '',
                apiUrl: aiConfig.apiUrl || aiConfig.baseUrl || '',
                provider: aiConfig.provider || '',
                model: aiConfig.modelName || aiConfig.model || '',
                customModel: aiConfig.customModel || '',
                temperature: parseFloat(params.temperature) || parseFloat(aiConfig.temperature) || 0.7,
                maxTokens: parseInt(params.maxTokens) || parseInt(aiConfig.maxTokens) || 2000,
                topP: parseFloat(params.topP) || parseFloat(aiConfig.topP) || 0.9,
                frequencyPenalty: parseFloat(params.frequencyPenalty) || parseFloat(aiConfig.frequencyPenalty) || 0,
                presencePenalty: parseFloat(params.presencePenalty) || parseFloat(aiConfig.presencePenalty) || 0,
                streaming: aiConfig.streaming !== undefined ? !!aiConfig.streaming : true,
                thinkChain: aiConfig.thinkChain !== undefined ? !!aiConfig.thinkChain : false
            };
        }
        
        // 前端嵌套结构（settings.html 的 ai-config-editor.js 保存的）
        const conn = aiConfig.connection || {};
        const model = aiConfig.model || {};
        const gen = aiConfig.generation || {};
        const stream = aiConfig.streaming || {};
        const cot = aiConfig.chainOfThought || {};
        
        return {
            apiKey: conn.apiKey || '',
            apiUrl: conn.baseUrl || model.baseUrl || model.endpoint || '',
            provider: model.provider || conn.provider || '',
            model: model.name || '',
            customModel: model.customModel || '',
            temperature: parseFloat(gen.temperature) || 0.7,
            maxTokens: parseInt(gen.maxTokens) || 2000,
            topP: parseFloat(gen.topP) || 0.9,
            frequencyPenalty: parseFloat(gen.frequencyPenalty) || 0,
            presencePenalty: parseFloat(gen.presencePenalty) || 0,
            streaming: stream.enabled !== undefined ? !!stream.enabled : true,
            thinkChain: cot.enabled !== undefined ? !!cot.enabled : false
        };
    }
    
    // 用户角色数据（支持多个预设）
    let userCharacters = [];
    
    // 从后端同步用户设置（AI配置 + 预设 + 用户角色）
    async function syncUserSettingsFromBackend() {
        console.log('[UserSettings] syncUserSettingsFromBackend 被调用');
        console.log('[UserSettings] window.API 是否存在:', !!window.API);
        try {
            if (!window.API) {
                console.log('[UserSettings] window.API 不存在，提前返回');
                return;
            }
            
            // 尝试获取用户完整设置
            const settingsResult = await window.API.get('/user/settings');
            console.log('[UserSettings] /user/settings 返回:', settingsResult?.success);
            if (settingsResult.success && settingsResult.data) {
                const data = settingsResult.data;
                if (data.aiConfig) {
                    const extracted = extractAISettings(data.aiConfig);
                    userSettings.ai = { ...userSettings.ai, ...extracted };
                }
            }
            
            // 尝试获取预设
            const presetsResult = await window.API.get('/user/ai-config/presets');
            if (presetsResult.success && Array.isArray(presetsResult.data) && presetsResult.data.length > 0) {
                aiPresets = presetsResult.data;
            }
            
            // 尝试获取用户角色（角色预设数据）
            console.log('[UserSettings] 开始从后端加载用户角色...');
            const charactersResult = await window.API.get('/user-characters');
            console.log('[UserSettings] API原始返回:', charactersResult);
            console.log('[UserSettings] charactersResult.success:', charactersResult?.success);
            console.log('[UserSettings] charactersResult.data:', charactersResult?.data);
            console.log('[UserSettings] Array.isArray:', Array.isArray(charactersResult?.data));
            if (charactersResult.success && Array.isArray(charactersResult.data) && charactersResult.data.length > 0) {
                userCharacters = charactersResult.data;
                console.log('[UserSettings] 从后端加载用户角色:', userCharacters.length, '个');
                // 同步到全局变量
                if (window) {
                    window.userCharacters = userCharacters;
                }
            } else {
                console.log('[UserSettings] 未从后端加载到用户角色');
            }
        } catch (e) {
            console.warn('[UserSettings] 从后端同步设置失败:', e);
        }
    }
    
    // 保存用户设置到localStorage
    function saveUserSettingsToStorage() {
        localStorage.setItem('galgame_user_settings', JSON.stringify(userSettings));
        
        // 同步到标准格式 v2.0（供多AI模块统一读取）
        if (window.AIConfigStandard) {
            const existing = window.AIConfigStandard.loadFromStorage() || {};
            const updated = window.AIConfigStandard.updateFromLegacy(existing, userSettings.ai);
            window.AIConfigStandard.saveToStorage(updated);
            console.log('[UserSettings] AI配置已同步到标准格式');
        }
    }
    
    // 加载用户设置到表单
    function loadUserSettings() {
        initElements();
        loadUserSettingsFromStorage();
        
        // 世界书
        if (elements.userBackground) elements.userBackground.value = userSettings.worldbook.background || '';
        renderUserWorldbookEntries();
        
        // 提示词
        if (elements.userPersonality) elements.userPersonality.value = userSettings.prompt.personality || '';
        if (elements.userDialogStyle) elements.userDialogStyle.value = userSettings.prompt.dialogStyle || '';
        if (elements.userRestrictions) elements.userRestrictions.value = userSettings.prompt.restrictions || '';
        
        // AI配置
        if (elements.userApiKey) elements.userApiKey.value = userSettings.ai.apiKey || '';
        if (elements.userApiProvider) {
            elements.userApiProvider.value = userSettings.ai.provider || '';
            toggleApiUrlInput();
        }
        if (elements.userApiUrl) elements.userApiUrl.value = userSettings.ai.apiUrl || '';
        if (elements.userModel) elements.userModel.value = userSettings.ai.model || '';
        if (elements.userTemperature) {
            elements.userTemperature.value = userSettings.ai.temperature || 0.7;
            const tempValue = document.getElementById('temp-value');
            if (tempValue) tempValue.textContent = userSettings.ai.temperature || 0.7;
        }
        if (elements.userTopP) {
            elements.userTopP.value = userSettings.ai.topP || 0.9;
            const topPValue = document.getElementById('top-p-value');
            if (topPValue) topPValue.textContent = userSettings.ai.topP || 0.9;
        }
        if (elements.userMaxTokens) elements.userMaxTokens.value = userSettings.ai.maxTokens || 2000;
        if (elements.userPresencePenalty) {
            elements.userPresencePenalty.value = userSettings.ai.presencePenalty || 0;
            const presenceValue = document.getElementById('presence-value');
            if (presenceValue) presenceValue.textContent = userSettings.ai.presencePenalty || 0;
        }
        if (elements.userStreaming) elements.userStreaming.checked = userSettings.ai.streaming !== false;
        if (elements.userThinkChain) elements.userThinkChain.checked = userSettings.ai.thinkChain || false;
        if (elements.userJsonMode) elements.userJsonMode.checked = userSettings.ai.jsonMode || false;
        if (elements.userSystemPrompt) elements.userSystemPrompt.value = userSettings.ai.systemPrompt || '';
        
        // 用户角色数据（从后端加载的 userCharacters）
        console.log('========================================');
        console.log('[UserSettings] 尝试加载用户角色数据:');
        console.log('userCharacters数组:', userCharacters);
        console.log('userCharacters长度:', userCharacters?.length || 0);
        console.log('========================================');
        
        if (userCharacters && userCharacters.length > 0) {
            const char = userCharacters[0];
            console.log('========================================');
            console.log('[UserSettings] 成功加载用户角色:');
            console.log('角色名称:', char.name);
            console.log('称号:', char.title || '(空)');
            console.log('背景:', char.background ? `(${char.background.length}字符)` : '(空)');
            console.log('性格:', char.personality ? `(${char.personality.length}字符)` : '(空)');
            console.log('外貌:', char.appearance ? `(${char.appearance.length}字符)` : '(空)');
            console.log('修为:', char.cultivation || '(空)');
            console.log('能力:', char.abilities ? `(${char.abilities.length}字符)` : '(空)');
            console.log('物品:', char.items || '(空)');
            console.log('关系:', char.relationships || '(空)');
            console.log('目标:', char.goal || '(空)');
            console.log('========================================');
            
            if (elements.userPlayerName) elements.userPlayerName.value = char.name || '';
            if (elements.userPlayerTitle) elements.userPlayerTitle.value = char.title || '';
            if (elements.userPlayerBackground) elements.userPlayerBackground.value = char.background || '';
            if (elements.userPlayerPersonality) elements.userPlayerPersonality.value = char.personality || '';
            if (elements.userPlayerAppearance) elements.userPlayerAppearance.value = char.appearance || '';
            // M-1（TD-20260918-BATCHM）：UC 壳 `cultivation` 已收口为**对象形** ⇒ 回显取 `.realm`
            //   （`typeof` 判断兼容**存量字符串**文档；直接插值对象会显示 `[object Object]`）。
            const _cultRealm = char.cultivation && typeof char.cultivation === 'object'
                ? char.cultivation.realm : char.cultivation;
            if (elements.userPlayerCultivation) elements.userPlayerCultivation.value = _cultRealm || '';
            if (elements.userPlayerAbilities) elements.userPlayerAbilities.value = char.abilities || '';
            if (elements.userPlayerItems) elements.userPlayerItems.value = char.items || '';
            if (elements.userPlayerRelationships) elements.userPlayerRelationships.value = char.relationships || '';
            if (elements.userPlayerGoals) elements.userPlayerGoals.value = char.goal || '';
        } else {
            console.log('[UserSettings] 未找到用户角色数据，表单将保持空白');
        }
        
        // 渲染新的面板内容
        renderCurrentAIConfigDisplay();
        renderModuleConfigDisplay();
        renderAIPresetCards();
    }
    
    // ========== v2.1 新增/重构：AI配置面板渲染 ==========
    
    /**
     * 渲染当前全局 AI 配置摘要
     */
    function renderCurrentAIConfigDisplay() {
        const container = document.getElementById('current-ai-config-display');
        if (!container) return;
        
        const ai = userSettings.ai || {};
        const hasConfig = ai.apiKey || ai.provider || ai.model || ai.apiUrl;
        
        if (!hasConfig) {
            container.innerHTML = '<div style="color: rgba(255,255,255,0.5);">尚未配置 AI 参数，请前往设置页面配置，或从下方选择预设快速切换。</div>';
            return;
        }
        
        const maskedKey = ai.apiKey 
            ? (ai.apiKey.length > 8 ? ai.apiKey.slice(0, 4) + '****' + ai.apiKey.slice(-4) : '****') 
            : '未设置';
        
        container.innerHTML = `
            <div style="display: grid; gap: 6px;">
                <div><strong>🌐 Provider:</strong> ${ai.provider || '默认'}</div>
                <div><strong>🤖 Model:</strong> ${ai.model || '未设置'}</div>
                <div><strong>🔑 API Key:</strong> ${maskedKey}</div>
                <div><strong>🔗 API URL:</strong> ${ai.apiUrl || '默认'}</div>
                <div><strong>🌡️ Temperature:</strong> ${ai.temperature ?? 0.7}</div>
                <div><strong>📏 Max Tokens:</strong> ${ai.maxTokens ?? 2000}</div>
                <div><strong>🎯 Top P:</strong> ${ai.topP ?? 0.9}</div>
                <div><strong>⚡ Streaming:</strong> ${ai.streaming !== false ? '开启' : '关闭'}</div>
                <div><strong>💭 CoT:</strong> ${ai.thinkChain ? '开启' : '关闭'}</div>
            </div>
        `;
    }
    
    /**
     * 渲染模块专属配置状态
     */
    function renderModuleConfigDisplay() {
        const container = document.getElementById('module-config-display');
        if (!container) return;
        
        let v2Config = null;
        if (window.AIConfigStandard) {
            try {
                v2Config = window.AIConfigStandard.loadFromStorage();
            } catch (e) {}
        }
        
        const modules = v2Config?.modules || {};
        const moduleTypes = [
            { key: 'dialogue', label: '💬 对话模块', icon: '💬' },
            { key: 'memory', label: '🧠 记忆总结', icon: '🧠' },
            { key: 'experience', label: '🎭 经历生成', icon: '🎭' }
        ];
        
        const rows = moduleTypes.map(mt => {
            const mod = modules[mt.key];
            if (!mod) {
                return `<div style="display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid rgba(255,255,255,0.05);">
                    <span>${mt.label}</span>
                    <span style="color: rgba(255,255,255,0.3);">未配置</span>
                </div>`;
            }
            const enabled = mod.enabled ? '<span style="color: #4caf50;">✓ 启用</span>' : '<span style="color: #f44336;">✗ 禁用</span>';
            const hasOverride = mod.overrideConnection || mod.overrideModel || mod.overrideGeneration;
            const overrideBadge = hasOverride ? '<span style="color: #ff9800; font-size: 11px;">⚙️ 有覆盖</span>' : '<span style="color: rgba(255,255,255,0.3); font-size: 11px;">继承全局</span>';
            const modelName = mod.overrideModel?.name || '继承全局';
            return `<div style="display: flex; justify-content: space-between; align-items: center; padding: 6px 0; border-bottom: 1px solid rgba(255,255,255,0.05);">
                <div>
                    <div>${mt.label} ${enabled}</div>
                    <div style="font-size: 11px; color: rgba(255,255,255,0.4); margin-top: 2px;">Model: ${modelName}</div>
                </div>
                <div>${overrideBadge}</div>
            </div>`;
        }).join('');
        
        container.innerHTML = rows || '<div style="color: rgba(255,255,255,0.5);">暂无模块配置</div>';
    }
    
    /**
     * 渲染预设卡片列表（从 settings.html 同源读取）
     */
    function renderAIPresetCards() {
        const container = document.getElementById('ai-preset-cards');
        if (!container) return;
        
        if (aiPresets.length === 0) {
            container.innerHTML = '<div style="color: rgba(255,255,255,0.4); text-align: center; padding: 12px;">暂无预设，请在设置页面创建</div>';
            return;
        }
        
        const cards = aiPresets.map(preset => {
            const isActive = currentPresetId === preset.id;
            const isBuiltin = preset.isBuiltin;
            
            // 提取预设中的关键信息（兼容嵌套 config 和扁平结构）
            const config = preset.config || preset;
            const model = config.model || {};
            const generation = config.generation || {};
            const provider = model.provider || config.provider || '默认';
            const modelName = model.name || config.modelName || config.model || '未设置';
            const temperature = generation.temperature || config.temperature || 0.7;
            const maxTokens = generation.maxTokens || config.maxTokens || 2000;
            
            const activeStyle = isActive 
                ? 'border-color: #4caf50; background: rgba(76, 175, 80, 0.1);' 
                : 'border-color: rgba(255,255,255,0.1); background: rgba(0,0,0,0.15);';
            const builtinBadge = isBuiltin ? '<span style="font-size: 10px; background: rgba(255,152,0,0.2); color: #ff9800; padding: 1px 6px; border-radius: 4px;">内置</span>' : '';
            
            return `
                <div class="ai-preset-card" data-preset-id="${preset.id}" 
                     style="cursor: pointer; border: 1px solid; border-radius: 10px; padding: 12px; ${activeStyle} transition: all 0.2s;"
                     onclick="switchToSettingsPreset('${preset.id}')"
                     onmouseenter="this.style.borderColor='rgba(255,255,255,0.3)';"
                     onmouseleave="this.style.borderColor='${isActive ? '#4caf50' : 'rgba(255,255,255,0.1)'}';">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                        <strong style="font-size: 14px;">${preset.name}</strong>
                        <div style="display: flex; gap: 4px; align-items: center;">
                            ${builtinBadge}
                            ${isActive ? '<span style="font-size: 11px; color: #4caf50;">✓ 当前</span>' : ''}
                        </div>
                    </div>
                    <div style="font-size: 12px; color: rgba(255,255,255,0.6); display: grid; gap: 2px;">
                        <div>Provider: ${provider}</div>
                        <div>Model: ${modelName}</div>
                        <div>Temperature: ${temperature} | MaxTokens: ${maxTokens}</div>
                    </div>
                </div>
            `;
        }).join('');
        
        container.innerHTML = cards;
    }
    
    // 切换API地址输入框显示
    function toggleApiUrlInput() {
        const provider = elements.userApiProvider?.value;
        const urlGroup = document.getElementById('custom-api-url-group');
        if (urlGroup) {
            urlGroup.style.display = provider === 'custom' ? 'block' : 'none';
        }
    }
    
    // 从 settings.html 同源加载AI预设（优先 galgame_ai_presets，回退后端）
    async function loadAIPresetsFromStorage() {
        let loaded = false;
        
        // 优先从 settings.html 使用的统一键读取
        const presetsRaw = localStorage.getItem(STORAGE_KEYS.AI_PRESETS);
        if (presetsRaw) {
            try {
                aiPresets = JSON.parse(presetsRaw);
                console.log('[UserSettings] 从', STORAGE_KEYS.AI_PRESETS, '加载预设:', aiPresets.length);
                loaded = true;
            } catch (e) {
                console.error('[UserSettings] 解析', STORAGE_KEYS.AI_PRESETS, '失败:', e);
            }
        }
        
        // 如果本地没有，尝试从后端加载
        if (!loaded && window.API) {
            try {
                const result = await window.API.get('/user/ai-config/presets');
                if (result.success && Array.isArray(result.data) && result.data.length > 0) {
                    // 后端返回的预设可能包含完整 config（含 modules），优先使用
                    aiPresets = result.data.map(p => {
                        // 如果后端返回了完整的 config（含 modules），直接使用
                        if (p.config && typeof p.config === 'object') {
                            return {
                                id: p.id,
                                name: p.name,
                                description: p.description || '',
                                config: p.config
                            };
                        }
                        // 否则从扁平字段重建
                        return {
                            id: p.id,
                            name: p.name,
                            description: p.description || '',
                            config: {
                                model: { provider: p.provider, name: p.modelName, apiKey: p.apiKey, baseUrl: p.apiUrl },
                                generation: { temperature: p.temperature, maxTokens: p.maxTokens, topP: p.topP, presencePenalty: p.presencePenalty }
                            }
                        };
                    });
                    console.log('[UserSettings] 从后端加载预设:', aiPresets.length);
                    loaded = true;
                }
            } catch (e) {
                console.warn('[UserSettings] 从后端加载预设失败:', e);
            }
        }
        
        // 如果还没有预设，创建默认（使用 settings.html 兼容的嵌套格式）
        if (!loaded || aiPresets.length === 0) {
            createDefaultPresets();
        }
    }
    
    // 创建默认预设（与 settings.html 格式兼容）
    function createDefaultPresets() {
        aiPresets = [
            {
                id: 'default-siliconflow',
                name: 'SiliconFlow-DeepSeek',
                description: '默认配置，适合日常对话',
                config: {
                    model: { provider: 'siliconflow', name: 'Pro/deepseek-ai/DeepSeek-V3.2', apiKey: '', baseUrl: '' },
                    generation: { temperature: 0.7, maxTokens: 2000, topP: 0.9, presencePenalty: 0 }
                },
                isBuiltin: true
            },
            {
                id: 'default-openai',
                name: 'OpenAI-GPT4',
                description: 'OpenAI 官方 API',
                config: {
                    model: { provider: 'openai', name: 'gpt-4', apiKey: '', baseUrl: 'https://api.openai.com/v1' },
                    generation: { temperature: 0.7, maxTokens: 2000, topP: 0.9, presencePenalty: 0 }
                },
                isBuiltin: true
            },
            {
                id: 'default-creative',
                name: '高创意模式',
                description: '适合创意写作和剧情推演',
                config: {
                    model: { provider: 'siliconflow', name: 'Pro/deepseek-ai/DeepSeek-V3.2', apiKey: '', baseUrl: '' },
                    generation: { temperature: 1.2, maxTokens: 2000, topP: 0.95, presencePenalty: 0.5 }
                },
                isBuiltin: true
            }
        ];
        // 保存到 localStorage 供 settings.html 也能读取
        localStorage.setItem(STORAGE_KEYS.AI_PRESETS, JSON.stringify(aiPresets));
    }
    
    // 保存AI预设到localStorage（统一键名）
    async function saveAIPresetsToStorage() {
        localStorage.setItem(STORAGE_KEYS.AI_PRESETS, JSON.stringify(aiPresets));
        
        // 尝试保存到后端
        try {
            if (window.API) {
                for (const preset of aiPresets) {
                    const backendPreset = {
                        id: preset.id,
                        name: preset.name,
                        description: preset.description || '',
                        provider: preset.config?.model?.provider || preset.provider || '',
                        modelName: preset.config?.model?.name || preset.model || '',
                        apiKey: preset.config?.model?.apiKey || preset.apiKey || '',
                        apiUrl: preset.config?.model?.baseUrl || preset.apiUrl || '',
                        temperature: preset.config?.generation?.temperature || preset.temperature || 0.7,
                        topP: preset.config?.generation?.topP || preset.topP || 0.9,
                        maxTokens: preset.config?.generation?.maxTokens || preset.maxTokens || 2000,
                        presencePenalty: preset.config?.generation?.presencePenalty || preset.presencePenalty || 0,
                        // 保留完整的嵌套配置（含 modules 模块专属配置）
                        config: preset.config || null
                    };
                    await window.API.post('/user/ai-config/presets', { preset: backendPreset });
                }
                console.log('[UserSettings] 预设已保存到后端');
            }
        } catch (e) {
            console.warn('[UserSettings] 保存到后端失败，仅保存到本地:', e);
        }
    }
    
    // 加载选中的预设到表单（向后兼容）
    function loadAIPreset() {
        // v2.1: 预设切换改为卡片点击模式，此函数保留供旧代码调用
        console.log('[UserSettings] loadAIPreset 已弃用，请使用 switchToSettingsPreset');
    }
    
    // 更新滑块显示值
    function updateRangeValue(elementId, value) {
        const element = document.getElementById(elementId);
        if (element) element.textContent = value;
    }
    
    // 保存为新预设
    function saveAsNewPreset() {
        const name = elements.presetName?.value.trim();
        if (!name) {
            alert('请输入预设名称');
            return;
        }
        
        const preset = {
            id: 'preset_' + Date.now(),
            name: name,
            config: {
                model: {
                    provider: elements.userApiProvider?.value || 'siliconflow',
                    name: elements.userModel?.value || '',
                    apiKey: elements.userApiKey?.value || '',
                    baseUrl: elements.userApiUrl?.value || ''
                },
                generation: {
                    temperature: parseFloat(elements.userTemperature?.value) || 0.7,
                    maxTokens: parseInt(elements.userMaxTokens?.value) || 2000,
                    topP: parseFloat(elements.userTopP?.value) || 0.9,
                    presencePenalty: parseFloat(elements.userPresencePenalty?.value) || 0
                }
            }
        };
        
        aiPresets.push(preset);
        saveAIPresetsToStorage();
        renderAIPresetCards();
        currentPresetId = preset.id;
        alert('预设已保存！');
    }
    
    // 删除当前预设
    function deleteCurrentPreset() {
        if (!currentPresetId) {
            alert('请先选择一个预设');
            return;
        }
        
        if (!confirm('确定要删除这个预设吗？')) return;
        
        aiPresets = aiPresets.filter(p => p.id !== currentPresetId);
        saveAIPresetsToStorage();
        renderAIPresetCards();
        currentPresetId = null;
        alert('预设已删除');
    }
    
    // ── PC-1（TD-PLAYERCHAR-PC1）：玩家势力身份落档 · 已于 2026-09-10 回退 ──
    // 回退理由：本模块**仅被 galgame_framework.html 加载**（页首 :2-7），而该页 2026-08-22 已由雷定音
    //   **废弃**（「新功能勿在此施工」）；势力/称号两下拉属新功能，落此处=在废弃页新增功能。
    // 现役落点：**仓库根 user-character.html**（雷 2026-09-10 指正：该页才是现在在用的玩家自定义
    //   角色页）——两下拉（#formFaction / #formFactionTitle）+ 回显 + 三字段写口已在彼处施工。
    // 遗留价值留档：后端落档链（UserCharacter 三字段 + toV3Format/toCharacterCard + 建档/编辑/同步
    //   三写口白名单 + Joi + 生产针「玩家-势力落档」）与本模块无关，均为后端既有能力，未受影响。

    // 保存用户设置
    async function saveUserSettings() {
        initElements();
        
        // 世界书
        userSettings.worldbook.background = elements.userBackground?.value || '';
        // 收集条目
        const entryElements = document.querySelectorAll('.user-entry-item');
        userSettings.worldbook.entries = Array.from(entryElements).map(el => ({
            keyword: el.querySelector('.entry-keyword')?.value || '',
            content: el.querySelector('.entry-content')?.value || ''
        })).filter(e => e.keyword || e.content);
        
        // 提示词
        userSettings.prompt.personality = elements.userPersonality?.value || '';
        userSettings.prompt.dialogStyle = elements.userDialogStyle?.value || '';
        userSettings.prompt.restrictions = elements.userRestrictions?.value || '';
        
        // AI配置
        userSettings.ai.apiKey = elements.userApiKey?.value || '';
        userSettings.ai.provider = elements.userApiProvider?.value || '';
        userSettings.ai.apiUrl = elements.userApiUrl?.value || '';
        userSettings.ai.model = elements.userModel?.value || '';
        userSettings.ai.temperature = parseFloat(elements.userTemperature?.value) || 0.7;
        userSettings.ai.topP = parseFloat(elements.userTopP?.value) || 0.9;
        userSettings.ai.maxTokens = parseInt(elements.userMaxTokens?.value) || 2000;
        userSettings.ai.presencePenalty = parseFloat(elements.userPresencePenalty?.value) || 0;
        userSettings.ai.streaming = elements.userStreaming?.checked !== false;
        userSettings.ai.thinkChain = elements.userThinkChain?.checked || false;
        userSettings.ai.jsonMode = elements.userJsonMode?.checked || false;
        userSettings.ai.systemPrompt = elements.userSystemPrompt?.value || '';
        
        // 保存到localStorage
        saveUserSettingsToStorage();
        
        // 同步用户角色到后端
        if (elements.userPlayerName?.value && window.API) {
            try {
                const characterData = {
                    name: elements.userPlayerName.value || '未命名角色',
                    title: elements.userPlayerTitle?.value || '',
                    background: elements.userPlayerBackground?.value || '',
                    personality: elements.userPlayerPersonality?.value || '',
                    appearance: elements.userPlayerAppearance?.value || '',
                    // M-1（TD-20260918-BATCHM）：UC 壳 = 对象形 ⇒ 送 `{ realm }`（★须与 UC sub-schema 同形）
                    cultivation: { realm: elements.userPlayerCultivation?.value || '' },
                    abilities: elements.userPlayerAbilities?.value || '',
                    items: elements.userPlayerItems?.value || '',
                    relationships: elements.userPlayerRelationships?.value || '',
                    goal: elements.userPlayerGoals?.value || '',
                    isActive: true
                };
                
                // ========== 调试信息：显示要保存的角色数据 ==========
                console.log('========================================');
                console.log('[UserSettings] 准备保存用户角色数据:');
                console.log('角色名称:', characterData.name);
                console.log('称号:', characterData.title || '(空)');
                console.log('背景:', characterData.background ? `(${characterData.background.length}字符)` : '(空)');
                console.log('性格:', characterData.personality ? `(${characterData.personality.length}字符)` : '(空)');
                console.log('外貌:', characterData.appearance ? `(${characterData.appearance.length}字符)` : '(空)');
                console.log('修为:', characterData.cultivation || '(空)');
                console.log('能力:', characterData.abilities ? `(${characterData.abilities.length}字符)` : '(空)');
                console.log('物品:', characterData.items || '(空)');
                console.log('关系:', characterData.relationships || '(空)');
                console.log('目标:', characterData.goal || '(空)');
                console.log('========================================');
                
                // 1. 更新独立的 userCharacters 集合
                if (userCharacters.length > 0 && userCharacters[0]._id) {
                    const updateResult = await window.API.put(`/user-characters/${userCharacters[0]._id}`, characterData);
                    console.log('[UserSettings] 用户角色已更新到 userCharacters 集合:', updateResult);
                } else {
                    const result = await window.API.post('/user-characters', characterData);
                    if (result.success) {
                        userCharacters = [result.data];
                        window.userCharacters = userCharacters;
                        console.log('[UserSettings] 用户角色已创建到 userCharacters 集合:', result.data);
                    } else {
                        console.error('[UserSettings] 创建用户角色失败:', result);
                    }
                }
                
                // 2. 更新当前存档的 userCharacter 字段（后端 getUserCharacter 优先从存档读取）
                const currentSaveId = localStorage.getItem(STORAGE_KEYS.CURRENT_SAVE_ID);
                console.log('[UserSettings] 当前存档ID:', currentSaveId);
                
                if (currentSaveId) {
                    try {
                        // 获取当前存档数据
                        const saveResult = await window.API.get(`/user/saves/${currentSaveId}`);
                        console.log('[UserSettings] 当前存档数据:', saveResult);
                        
                        if (saveResult.success && saveResult.data) {
                            const currentSave = saveResult.data;
                            // 更新存档中的 userCharacter
                            const updateResult = await window.API.put(`/user/saves/${currentSaveId}`, {
                                data: {
                                    ...currentSave.data,
                                    userCharacter: characterData
                                }
                            });
                            console.log('[UserSettings] 用户角色已同步到当前存档:', updateResult);
                        }
                    } catch (saveError) {
                        console.warn('[UserSettings] 同步角色到存档失败:', saveError);
                    }
                }
            } catch (e) {
                console.warn('[UserSettings] 同步角色到后端失败:', e);
            }
        }
        
        // 更新AI配置（优先使用用户设置）
        if (typeof window.updateAISettingsFromUser === 'function') {
            window.updateAISettingsFromUser();
        }
        
        // 显示成功提示（替代 alert）
        showSaveNotification('✅ 个人设置已保存');
        if (elements.userSettingsPanel) elements.userSettingsPanel.style.display = 'none';
    }
    
    // ==================== 经历生成设置 (v2.1 只读显示) ====================
    
    const DEFAULT_EXPERIENCE_PROMPT = `你是一位GalGame剧情分析助手。请根据以下角色对话内容，生成1-3条"角色经历"。

【当前时空】
{{gameTime}}
{{currentLocation}}

【角色信息】
角色名: {{characterName}}
角色当前状态: {{characterState}}
世界观背景: {{worldContext}}

【角色详细设定】（生成经历时必须充分考虑此角色的性格、背景和当前状态）
{{characterProfile}}

【最近对话历史】
{{dialogueHistory}}

【要求】
1. 每条经历应该是一个独立的"剧情节点"或"情感时刻"
2. 标题简洁有力（4-10字），描述生动具体（30-100字）
3. 根据对话内容判断经历的重要性（critical/high/normal/low）
4. 如果对话内容平淡无奇（只是日常寒暄），可以返回空数组 []
5. 避免生成与已有经历重复或过于相似的内容
6. 优先提取有情感张力、关系变化、重要决策的对话片段
7. gameDate 字段必须填写【当前时空】中提供的游戏内日期

【已有经历】（请勿重复）
{{existingExperiences}}

【输出格式】
请严格返回JSON数组，不要添加任何其他文字：
[
  {
    "title": "经历标题",
    "description": "详细描述（30-100字）",
    "summary": "一句话摘要（15-30字）",
    "category": "分类（相遇/冲突/亲密/秘密/日常/战斗/探索/剧情）",
    "importance": "重要性（critical/high/normal/low）",
    "quoteSnapshot": "一句代表性对话引用（可选）",
    "gameDate": "游戏内日期（必填，使用【当前时空】中的日期）"
  }
]`;
    
    /**
     * v2.1: 从 v2 标准格式渲染经历生成配置（只读显示）
     */
    function renderExperienceFromSettings() {
        const container = document.getElementById('exp-config-display');
        if (!container) return;
        
        const switches = loadModuleSwitches();
        const templates = (() => {
            try { return JSON.parse(localStorage.getItem('galgame_prompt_templates') || '{}'); } catch (e) { return {}; }
        })();
        
        const enabled = switches.experience 
            ? '<span style="color: #4caf50;">✓ 已启用</span>' 
            : '<span style="color: #f44336;">✗ 已禁用</span>';
        
        const promptTemplate = templates.experience_summary || '未设置（使用默认）';
        const promptPreview = promptTemplate.length > 200 
            ? promptTemplate.slice(0, 200) + '...' 
            : promptTemplate;
        
        // 读取当前AI配置中的experience模块参数
        let expModuleConfig = null;
        let globalConfig = null;
        if (window.AIConfigStandard) {
            try {
                const v2 = window.AIConfigStandard.loadFromStorage();
                expModuleConfig = v2?.modules?.experience;
                globalConfig = v2;
            } catch (e) {}
        }
        
        const hasOverride = expModuleConfig?.overrideConnection || expModuleConfig?.overrideModel || expModuleConfig?.overrideGeneration;
        const overrideBadge = hasOverride ? '<span style="color: #ff9800; font-size: 11px;">⚙️ 使用专属参数</span>' : '<span style="color: rgba(255,255,255,0.3); font-size: 11px;">使用全局参数</span>';
        
        // 构建专属参数详情
        let paramDetails = '';
        if (hasOverride && expModuleConfig) {
            const conn = expModuleConfig.overrideConnection || {};
            const model = expModuleConfig.overrideModel || {};
            const gen = expModuleConfig.overrideGeneration || {};
            const provider = conn.provider || model.provider || globalConfig?.model?.provider || '默认';
            const modelName = model.name || model.customModelName || '默认';
            const temp = gen.temperature !== undefined ? gen.temperature : (globalConfig?.generation?.temperature || '默认');
            const maxTok = gen.maxTokens !== undefined ? gen.maxTokens : (globalConfig?.generation?.maxTokens || '默认');
            
            paramDetails = `
                <div style="margin-left: 12px; margin-top: 6px; padding: 8px; background: rgba(255,152,0,0.08); border-radius: 6px; font-size: 11px; line-height: 1.8;">
                    <div>Provider: <span style="color: #ff9800;">${provider}</span></div>
                    <div>Model: <span style="color: #ff9800;">${modelName}</span></div>
                    <div>Temperature: <span style="color: #ff9800;">${temp}</span></div>
                    <div>Max Tokens: <span style="color: #ff9800;">${maxTok}</span></div>
                </div>
            `;
        } else if (globalConfig) {
            const provider = globalConfig.model?.provider || globalConfig.connection?.provider || '默认';
            const modelName = globalConfig.model?.name || '默认';
            const temp = globalConfig.generation?.temperature || '默认';
            const maxTok = globalConfig.generation?.maxTokens || '默认';
            
            paramDetails = `
                <div style="margin-left: 12px; margin-top: 6px; padding: 8px; background: rgba(0,0,0,0.15); border-radius: 6px; font-size: 11px; line-height: 1.8;">
                    <div>Provider: <span style="color: rgba(255,255,255,0.5);">${provider}</span></div>
                    <div>Model: <span style="color: rgba(255,255,255,0.5);">${modelName}</span></div>
                    <div>Temperature: <span style="color: rgba(255,255,255,0.5);">${temp}</span></div>
                    <div>Max Tokens: <span style="color: rgba(255,255,255,0.5);">${maxTok}</span></div>
                </div>
            `;
        }
        
        // 系统提示词
        const systemPrompt = expModuleConfig?.systemPrompt || globalConfig?.persona?.systemPrompt || '';
        const systemPromptDisplay = systemPrompt 
            ? `<div style="margin-left: 12px; margin-top: 4px; color: rgba(255,255,255,0.5); font-size: 11px; white-space: pre-wrap; background: rgba(0,0,0,0.15); padding: 6px; border-radius: 4px; max-height: 80px; overflow-y: auto;">${systemPrompt.length > 100 ? systemPrompt.slice(0, 100) + '...' : systemPrompt}</div>`
            : '<div style="margin-left: 12px; color: rgba(255,255,255,0.3); font-size: 11px;">（未设置）</div>';
        
        // 渲染配置显示区域（纯只读）
        container.innerHTML = `
            <div style="display: grid; gap: 10px;">
                <div style="display: flex; justify-content: space-between; align-items: center;">
                    <strong>🎭 经历生成模块</strong>
                    <span>${enabled}</span>
                </div>
                
                <div style="border-top: 1px solid rgba(255,255,255,0.1); padding-top: 8px;">
                    <div style="color: rgba(255,255,255,0.7); margin-bottom: 4px;">📝 经历摘要提示词模板:</div>
                    <div style="margin-left: 12px; color: rgba(255,255,255,0.6); font-size: 11px; white-space: pre-wrap; background: rgba(0,0,0,0.2); padding: 8px; border-radius: 6px; max-height: 120px; overflow-y: auto;">${promptPreview}</div>
                </div>
                
                <div style="border-top: 1px solid rgba(255,255,255,0.1); padding-top: 8px;">
                    <div style="color: rgba(255,255,255,0.7); margin-bottom: 4px;">⚙️ AI参数来源:</div>
                    <div style="margin-left: 12px;">${overrideBadge}</div>
                    ${paramDetails}
                </div>
                
                <div style="border-top: 1px solid rgba(255,255,255,0.1); padding-top: 8px;">
                    <div style="color: rgba(255,255,255,0.7); margin-bottom: 4px;">📜 系统提示词:</div>
                    ${systemPromptDisplay}
                </div>
            </div>
        `;
        
        // 渲染开关区域（独立，不在 config-display 内）
        const switchContainer = document.getElementById('exp-switch-display');
        if (switchContainer) {
            switchContainer.innerHTML = `
                <label class="checkbox-label" style="display: flex; align-items: center; gap: 8px; cursor: pointer; margin: 0;">
                    <input type="checkbox" ${switches.experience ? 'checked' : ''} onchange="window.UserSettings.toggleSwitch('experience')">
                    <span>启用经历生成功能</span>
                </label>
            `;
        }
        
        // v2.4: 加载世界角色到经历生成面板
        loadWorldCharactersForExperience();
    }
    
    /**
     * v2.2: 对话配置显示（提示词预览 + 开关）
     */
    function renderDialogueConfigDisplay() {
        const container = document.getElementById('dialogue-config-display');
        if (!container) return;
        
        const switches = loadModuleSwitches();
        const templates = (() => {
            try { return JSON.parse(localStorage.getItem('galgame_prompt_templates') || '{}'); } catch (e) { return {}; }
        })();
        
        const enabled = switches.dialogue 
            ? '<span style="color: #4caf50;">✓ 已启用</span>' 
            : '<span style="color: #f44336;">✗ 已禁用</span>';
        
        container.innerHTML = `
            <div style="display: grid; gap: 10px;">
                <div style="display: flex; justify-content: space-between; align-items: center;">
                    <strong>💬 对话模块</strong>
                    <span>${enabled}</span>
                </div>
                <div style="border-top: 1px solid rgba(255,255,255,0.1); padding-top: 8px;">
                    <div style="color: rgba(255,255,255,0.7); margin-bottom: 4px;">📝 系统提示词:</div>
                    <div style="margin-left: 12px; color: rgba(255,255,255,0.6); font-size: 12px; white-space: pre-wrap; background: rgba(0,0,0,0.2); padding: 8px; border-radius: 6px;">${templates.dialogue_system || '<span style="color: rgba(255,255,255,0.3);">未设置（使用默认）</span>'}</div>
                </div>
                <div style="border-top: 1px solid rgba(255,255,255,0.1); padding-top: 8px;">
                    <label class="checkbox-label" style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
                        <input type="checkbox" ${switches.dialogue ? 'checked' : ''} onchange="window.UserSettings.toggleSwitch('dialogue')">
                        <span>启用AI对话回复</span>
                    </label>
                </div>
            </div>
        `;
    }
    
    /**
     * v2.2: 记忆库配置显示（提示词预览 + 开关）
     */
    function renderMemoryConfigDisplay() {
        const container = document.getElementById('memory-config-display');
        if (!container) return;
        
        const switches = loadModuleSwitches();
        const templates = (() => {
            try { return JSON.parse(localStorage.getItem('galgame_prompt_templates') || '{}'); } catch (e) { return {}; }
        })();
        
        const enabled = switches.memory 
            ? '<span style="color: #4caf50;">✓ 已启用</span>' 
            : '<span style="color: #f44336;">✗ 已禁用</span>';
        
        const shortPrompt = templates.memory_short_to_long || '未设置（使用默认）';
        const corePrompt = templates.memory_long_to_core || '未设置（使用默认）';
        
        container.innerHTML = `
            <div style="display: grid; gap: 10px;">
                <div style="display: flex; justify-content: space-between; align-items: center;">
                    <strong>🧠 记忆整理模块</strong>
                    <span>${enabled}</span>
                </div>
                <div style="border-top: 1px solid rgba(255,255,255,0.1); padding-top: 8px;">
                    <div style="color: rgba(255,255,255,0.7); margin-bottom: 4px;">📝 当前上下文→精炼摘要提示词:</div>
                    <div style="margin-left: 12px; color: rgba(255,255,255,0.6); font-size: 11px; white-space: pre-wrap; background: rgba(0,0,0,0.2); padding: 8px; border-radius: 6px; max-height: 100px; overflow-y: auto;">${shortPrompt}</div>
                </div>
                <div style="border-top: 1px solid rgba(255,255,255,0.1); padding-top: 8px;">
                    <div style="color: rgba(255,255,255,0.7); margin-bottom: 4px;">📝 精炼摘要→核心洞察提示词:</div>
                    <div style="margin-left: 12px; color: rgba(255,255,255,0.6); font-size: 11px; white-space: pre-wrap; background: rgba(0,0,0,0.2); padding: 8px; border-radius: 6px; max-height: 100px; overflow-y: auto;">${corePrompt}</div>
                </div>
                <div style="border-top: 1px solid rgba(255,255,255,0.1); padding-top: 8px;">
                    <label class="checkbox-label" style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
                        <input type="checkbox" ${switches.memory ? 'checked' : ''} onchange="window.UserSettings.toggleSwitch('memory')">
                        <span>启用自动记忆整理</span>
                    </label>
                </div>
            </div>
        `;
    }
    
    /**
     * v2.1: 经历生成设置改为只读显示，不再从存档 customData 加载
     */
    function loadExperienceSettings() {
        renderExperienceFromSettings();
    }
    
    /**
     * v2.1: 经历生成设置不再独立保存到存档，配置统一由 settings.html 管理
     */
    function saveExperienceSettings() {
        // 经历生成配置现在完全由 settings.html 的 galgame_ai_settings_v2 管理
        // 游戏笔记面板只做只读展示
        console.log('[UserSettings] 经历生成配置已改为只读显示，修改请前往设置页面');
    }
    
    /**
     * v2.1: 恢复默认提示词功能已移除（配置统一由 settings.html 管理）
     */
    window.resetExperiencePrompt = function() {
        alert('经历生成提示词请在「设置 → AI配置 → 经历生成模块」中修改');
    };
    
    // ============================================================
    // v2.3: 手动操作区域 - 经历生成 / 记忆整理 / 对话重生成
    // ============================================================
    
    // ============================================================
    // v2.4: 经历生成与世界角色深度联动
    // ============================================================
    
    let _worldCharactersCache = null;
    let _selectedCharacterId = null;
    
    /**
     * v2.4: 主动从后端 API 获取世界角色列表（最可靠的方式）
     */
    async function fetchWorldCharacters() {
        const API_BASE = window.APP_CONFIG?.API_BASE || window.API_BASE || (window.location.origin + '/api');
        const token = typeof getToken === 'function' ? getToken() : localStorage.getItem('galgame_token');
        const gameId = window.currentWorld?._id || window.currentWorld?.id;
        
        try {
            const url = gameId ? `${API_BASE}/characters?gameId=${gameId}` : `${API_BASE}/characters`;
            const response = await fetch(url, {
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': token ? `Bearer ${token}` : ''
                }
            });
            
            if (!response.ok) {
                console.warn('[UserSettings] 获取角色列表失败:', response.status);
                return [];
            }
            
            const result = await response.json();
            if (result.success && result.data) {
                const characters = result.data.map(char => ({
                    ...char,
                    id: char._id || char.id,
                    _id: char._id || char.id
                }));
                window.currentGameCharacters = characters;
                return characters;
            }
        } catch (e) {
            console.warn('[UserSettings] 获取角色列表异常:', e);
        }
        return [];
    }
    
    /**
     * v2.4: 加载世界角色到经历生成面板（支持缓存 + 主动刷新）
     */
    async function loadWorldCharactersForExperience(forceRefresh = false) {
        const listEl = document.getElementById('exp-character-list');
        const statusEl = document.getElementById('exp-character-status');
        if (!listEl) return;
        
        // 优先使用缓存，除非强制刷新
        let characters = _worldCharactersCache;
        if (!characters || characters.length === 0 || forceRefresh) {
            if (statusEl) statusEl.textContent = '⏳ 加载中...';
            
            // 尝试多个来源
            if (window.currentGameCharacters && window.currentGameCharacters.length > 0 && !forceRefresh) {
                characters = window.currentGameCharacters;
            } else if (window.characters && window.characters.length > 0 && !forceRefresh) {
                characters = window.characters;
            } else {
                characters = await fetchWorldCharacters();
            }
            
            _worldCharactersCache = characters;
        }
        
        if (!characters || characters.length === 0) {
            listEl.innerHTML = `
                <div style="text-align: center; padding: 20px; color: rgba(255,255,255,0.4); font-size: 12px;">
                    <div>⚠️ 未找到世界角色</div>
                    <div style="font-size: 11px; margin-top: 4px;">请确认当前世界已配置角色</div>
                </div>
            `;
            if (statusEl) statusEl.textContent = '0 个角色';
            updateSelectedSummary();
            return;
        }
        
        if (statusEl) statusEl.textContent = `${characters.length} 个角色`;
        renderCharacterCheckboxList(characters);
        
        // 默认选中当前对话角色
        const currentCharId = window.currentCharacter?.id || window.currentCharacter?._id;
        if (currentCharId) {
            const checkbox = document.getElementById(`exp-char-checkbox-${currentCharId}`);
            if (checkbox) {
                checkbox.checked = true;
                onCharacterCheckboxChange(currentCharId);
            }
        }
        
        updateSelectedSummary();
    }
    
    /**
     * v2.4: 渲染角色复选框列表
     */
    function renderCharacterCheckboxList(characters) {
        const listEl = document.getElementById('exp-character-list');
        if (!listEl) return;
        
        const saveId = localStorage.getItem(STORAGE_KEYS.CURRENT_SAVE_ID);
        const expKey = `galgame_save_${saveId}_experiences`;
        const allExperiences = JSON.parse(localStorage.getItem(expKey) || '{}');
        
        listEl.innerHTML = characters.map(char => {
            const charId = char.id || char._id;
            const charExps = allExperiences[charId] || [];
            const expCount = charExps.length;
            const color = char.color || char.visual?.color || '#8a6d3b';
            const avatar = char.image || char.visual?.avatar || '';
            const isCurrent = (window.currentCharacter?.id === charId || window.currentCharacter?._id === charId);
            
            return `
                <label class="exp-char-item" data-char-id="${charId}" style="display: flex; align-items: center; gap: 10px; padding: 8px 10px; background: rgba(0,0,0,0.15); border-radius: 8px; cursor: pointer; transition: all 0.2s; border: 1px solid transparent;" onmouseenter="this.style.borderColor='rgba(138,109,59,0.3)'" onmouseleave="this.style.borderColor='transparent'">
                    <input type="checkbox" id="exp-char-checkbox-${charId}" value="${charId}" onchange="window.UserSettings.onCharacterCheckboxChange('${charId}')" style="width: 16px; height: 16px; accent-color: ${color}; cursor: pointer; flex-shrink: 0;">
                    ${avatar ? `<img src="${avatar}" style="width: 28px; height: 28px; border-radius: 50%; object-fit: cover; border: 2px solid ${color}; flex-shrink: 0;" onerror="this.style.display='none'">` : `<div style="width: 28px; height: 28px; border-radius: 50%; background: ${color}33; border: 2px solid ${color}; display: flex; align-items: center; justify-content: center; font-size: 12px; color: ${color}; flex-shrink: 0;">${char.name?.charAt(0) || '?'}</div>`}
                    <div style="flex: 1; min-width: 0;">
                        <div style="font-size: 13px; color: rgba(255,255,255,0.85); font-weight: ${isCurrent ? 'bold' : 'normal'};">${char.name} ${isCurrent ? '<span style="font-size: 10px; color: #4caf50;">(当前)</span>' : ''}</div>
                        <div style="font-size: 10px; color: rgba(255,255,255,0.4);">已有 ${expCount} 条经历</div>
                    </div>
                </label>
            `;
        }).join('');
    }
    
    /**
     * v2.4: 刷新角色列表
     */
    async function refreshWorldCharacters() {
        const statusEl = document.getElementById('exp-character-status');
        if (statusEl) statusEl.textContent = '⏳ 刷新中...';
        _worldCharactersCache = null;
        await loadWorldCharactersForExperience(true);
    }
    
    /**
     * v2.4: 全选角色
     */
    function selectAllCharacters() {
        document.querySelectorAll('#exp-character-list input[type="checkbox"]').forEach(cb => {
            cb.checked = true;
        });
        updateSelectedSummary();
    }
    
    /**
     * v2.4: 清空选择
     */
    function deselectAllCharacters() {
        document.querySelectorAll('#exp-character-list input[type="checkbox"]').forEach(cb => {
            cb.checked = false;
        });
        updateSelectedSummary();
        // 隐藏经历预览
        const expEl = document.getElementById('exp-character-experiences');
        if (expEl) expEl.style.display = 'none';
    }
    
    /**
     * v2.4: 复选框变化处理
     */
    function onCharacterCheckboxChange(charId) {
        updateSelectedSummary();
        
        // 如果只选中了一个角色，显示其已有经历
        const selectedIds = getSelectedCharacterIds();
        if (selectedIds.length === 1) {
            renderCharacterExperiences(selectedIds[0]);
        } else {
            const expEl = document.getElementById('exp-character-experiences');
            if (expEl) expEl.style.display = 'none';
        }
    }
    
    /**
     * v2.4: 获取选中的角色 ID 列表
     */
    function getSelectedCharacterIds() {
        const checkboxes = document.querySelectorAll('#exp-character-list input[type="checkbox"]:checked');
        return Array.from(checkboxes).map(cb => cb.value);
    }
    
    /**
     * v2.4: 更新已选角色摘要
     */
    function updateSelectedSummary() {
        const summaryEl = document.getElementById('exp-selected-summary');
        if (!summaryEl) return;
        
        const selectedIds = getSelectedCharacterIds();
        if (selectedIds.length === 0) {
            summaryEl.innerHTML = '⚠️ 请至少选择一个目标角色';
            summaryEl.style.color = '#ff9800';
            return;
        }
        
        const names = selectedIds.map(id => {
            const char = _worldCharactersCache?.find(c => c.id === id || c._id === id);
            return char?.name || '未知';
        });
        
        summaryEl.innerHTML = `✅ 已选择 <strong>${selectedIds.length}</strong> 个角色: ${names.join(', ')}`;
        summaryEl.style.color = 'rgba(255,255,255,0.7)';
    }
    
    /**
     * 渲染角色已有经历
     */
    function renderCharacterExperiences(characterId) {
        const container = document.getElementById('exp-character-experiences');
        const listEl = document.getElementById('exp-character-experiences-list');
        if (!container || !listEl) return;
        
        const saveId = localStorage.getItem(STORAGE_KEYS.CURRENT_SAVE_ID);
        const key = `galgame_save_${saveId}_experiences`;
        const allExperiences = JSON.parse(localStorage.getItem(key) || '{}');
        const charExps = allExperiences[characterId] || [];
        
        const char = _worldCharactersCache?.find(c => c.id === characterId || c._id === characterId);
        const charName = char?.name || '角色';
        
        if (charExps.length === 0) {
            listEl.innerHTML = `<div style="color: rgba(255,255,255,0.3); font-size: 11px; text-align: center;">「${charName}」暂无经历</div>`;
        } else {
            const recentExps = charExps.slice(-5).reverse();
            listEl.innerHTML = recentExps.map(exp => {
                const importanceColors = { critical: '#ff1744', high: '#ff6b6d', normal: '#ffb347', low: '#9e9e9e' };
                const color = importanceColors[exp.importance] || '#9e9e9e';
                const gameDate = exp.gameDate || '';
                return `
                    <div style="padding: 6px 8px; margin-bottom: 4px; background: rgba(0,0,0,0.2); border-radius: 6px; border-left: 3px solid ${color};">
                        <div style="display: flex; justify-content: space-between; align-items: center;">
                            <div style="font-size: 12px; color: rgba(255,255,255,0.8); font-weight: bold;">${exp.title && exp.title !== '未命名经历' ? exp.title : (exp.description ? exp.description.split(/[。，；！？.,;!?]/)[0].trim().substring(0, 12) : '未命名经历')}</div>
                            ${gameDate ? `<div style="font-size: 9px; color: rgba(212,165,116,0.6); white-space: nowrap; margin-left: 8px;">🕐 ${gameDate}</div>` : ''}
                        </div>
                        <div style="font-size: 10px; color: rgba(255,255,255,0.4);">${exp.summary || exp.description?.slice(0, 30) || '暂无描述'}</div>
                    </div>
                `;
            }).join('');
        }
        
        container.style.display = 'block';
    }
    
    /**
     * 构建角色详细设定文本（用于注入 AI Prompt）
     */
    function buildCharacterProfile(character) {
        if (!character) return '';
        
        const parts = [];
        parts.push(`名称: ${character.name}`);
        
        if (character.prompt || character.core?.description || character.description) {
            parts.push(`角色设定: ${character.prompt || character.core?.description || character.description}`);
        }
        
        const favor = character.favor ?? character.relationship?.favor ?? 50;
        const trust = character.trust ?? character.relationship?.trust ?? 50;
        const mood = character.mood ?? character.initialState?.mood ?? '平静';
        parts.push(`当前状态: 好感度${favor}/100, 信任度${trust}/100, 心情${mood}`);
        
        if (character.personality || character.core?.personality) {
            parts.push(`性格: ${character.personality || character.core?.personality}`);
        }
        if (character.background || character.core?.background) {
            parts.push(`背景: ${character.background || character.core?.background}`);
        }
        
        return parts.join('\n');
    }
    
    // ---------- 经历生成手动操作（v2.4 批量生成）----------
    
    async function manualGenerateExperience() {
        const statusEl = document.getElementById('experience-action-status');
        const resultArea = document.getElementById('experience-result-area');
        const resultText = document.getElementById('experience-result-text');
        
        try {
            // 收集当前游戏状态
            const saveId = localStorage.getItem(STORAGE_KEYS.CURRENT_SAVE_ID);
            if (!saveId) throw new Error('未找到当前存档');
            
            // v2.4: 获取所有选中的角色
            const selectedIds = getSelectedCharacterIds();
            if (selectedIds.length === 0) {
                throw new Error('请至少选择一个目标角色（在上方角色列表中勾选）');
            }
            
            // v2.4-fix: 获取对话历史（多来源回退，解决刷新后丢失问题）
            let dialogueHistory = [];
            
            // 来源1: SessionManager.getChatHistory()（推荐方式）
            if (window.sessionManager && window.sessionManager.getChatHistory) {
                const history = window.sessionManager.getChatHistory();
                if (history && history.length > 0) {
                    dialogueHistory = history.map(m => ({
                        role: m.role,
                        content: m.content || m.text,
                        character: m.character
                    }));
                }
            }
            
            // 来源2: SessionManager.getSessionData().chatHistory（字段名是 chatHistory 不是 messages）
            if (dialogueHistory.length === 0 && window.sessionManager && window.sessionManager.getSessionData) {
                const sessionData = window.sessionManager.getSessionData();
                if (sessionData?.chatHistory && sessionData.chatHistory.length > 0) {
                    dialogueHistory = sessionData.chatHistory.map(m => ({
                        role: m.role,
                        content: m.content || m.text,
                        character: m.character
                    }));
                }
            }
            
            // 来源3: window.chatHistory（内存变量，页面刷新后可能为空）
            if (dialogueHistory.length === 0 && window.chatHistory && Array.isArray(window.chatHistory)) {
                dialogueHistory = window.chatHistory.map(m => ({
                    role: m.role,
                    content: m.text || m.content,
                    character: m.character
                }));
            }
            
            // 来源4: 从存档直接读取对话历史（最强后备）
            if (dialogueHistory.length === 0) {
                const saveId = localStorage.getItem(STORAGE_KEYS.CURRENT_SAVE_ID);
                if (saveId) {
                    // 尝试读取存档数据
                    const saveKey = `galgame_save_${saveId}`;
                    const saveRaw = localStorage.getItem(saveKey);
                    if (saveRaw) {
                        try {
                            const saveData = JSON.parse(saveRaw);
                            if (saveData.data?.dialogueHistory && saveData.data.dialogueHistory.length > 0) {
                                dialogueHistory = saveData.data.dialogueHistory.map(m => ({
                                    role: m.role,
                                    content: m.content || m.text,
                                    character: m.character
                                }));
                                console.log('[UserSettings] 从存档恢复对话历史:', dialogueHistory.length, '条');
                            }
                        } catch (e) {}
                    }
                    
                    // 尝试读取 SessionManager 的持久化存储
                    if (dialogueHistory.length === 0) {
                        const gameId = window.currentWorld?._id || window.currentWorld?.id;
                        const sessionKey = gameId 
                            ? `galgame_session_${saveId}_${gameId}` 
                            : `galgame_session_${saveId}`;
                        const sessionRaw = localStorage.getItem(sessionKey);
                        if (sessionRaw) {
                            try {
                                const sessionData = JSON.parse(sessionRaw);
                                if (sessionData.chatHistory && sessionData.chatHistory.length > 0) {
                                    dialogueHistory = sessionData.chatHistory.map(m => ({
                                        role: m.role,
                                        content: m.content || m.text,
                                        character: m.character
                                    }));
                                    console.log('[UserSettings] 从 SessionManager 存储恢复对话历史:', dialogueHistory.length, '条');
                                }
                            } catch (e) {}
                        }
                    }
                }
            }
            
            if (dialogueHistory.length === 0) {
                throw new Error('当前没有对话历史，无法进行经历生成。请至少进行一轮对话后再试。');
            }
            
            // 获取世界观上下文
            let worldContext = '';
            if (window.currentWorld) {
                worldContext = `${window.currentWorld.name || ''} - ${window.currentWorld.description || ''}`;
            }
            
            // v2.5: 获取当前时空信息（用于注入 Prompt 和填充 gameDate）
            let gameTime = '';
            let currentLocation = '';
            try {
                // v2.6-fix: 优先从 galgame_save_${saveId} 读取，回退到 galgame_current_save
                let ws = null;
                const saveKey = `galgame_save_${saveId}`;
                const saveRaw = localStorage.getItem(saveKey);
                if (saveRaw) {
                    const saveData = JSON.parse(saveRaw);
                    ws = saveData.data?.worldState || saveData.worldState;
                }
                if (!ws) {
                    const currentSaveRaw = localStorage.getItem('galgame_current_save');
                    if (currentSaveRaw) {
                        const currentSaveData = JSON.parse(currentSaveRaw);
                        ws = currentSaveData.data?.worldState || currentSaveData.worldState;
                    }
                }
                if (ws?.gameTime) {
                    const gt = ws.gameTime;
                    const timeStr = typeof SceneRenderer !== 'undefined' && SceneRenderer.formatGameTime
                        ? SceneRenderer.formatGameTime(gt)
                        : `${gt.year || '?'}年${gt.month || '?'}月${gt.day || '?'}日${gt.hourName || (gt.hour !== undefined ? gt.hour + '时' : '')}`;
                    gameTime = timeStr;
                }
                if (ws?.currentLocation) {
                    // GW-013 工序4/消费暗卫：展示名解析（拼音 sceneId 永不进 Prompt）
                    const locId = typeof ws.currentLocation === 'string' ? ws.currentLocation : (ws.currentLocation.sceneId || '');
                    const gid = window.currentWorld?._id || window.gameId || null;
                    const resolved = (typeof ws.currentLocation === 'object' && ws.currentLocation.sceneName)
                        || (window.SceneDisplayResolver ? await window.SceneDisplayResolver.resolve(gid, locId) : null);
                    currentLocation = resolved ? `地点：${resolved}` : '';
                }
            } catch (e) {
                console.warn('[UserSettings] 获取时空信息失败:', e);
            }
            
            const settings = window.ExperienceGeneratorUtils?.loadExperienceSettings?.() || {};
            const allResults = {}; // { characterId: { name, experiences: [] } }
            let totalCount = 0;
            let successCount = 0;
            let failCount = 0;
            
            // v2.4: 批量为每个选中的角色生成经历
            for (let i = 0; i < selectedIds.length; i++) {
                const charId = selectedIds[i];
                const character = _worldCharactersCache?.find(c => c.id === charId || c._id === charId);
                if (!character) continue;
                
                const characterName = character.name;
                const progress = `[${i + 1}/${selectedIds.length}]`;
                if (statusEl) statusEl.textContent = `${progress} ⏳ 正在为「${characterName}」生成经历...`;
                
                try {
                    // 构建角色状态
                    let characterState = {};
                    if (window.sessionManager) {
                        characterState = window.sessionManager.getCharacterState?.() || {};
                    }
                    characterState.favor = character.favor ?? character.relationship?.favor ?? 50;
                    characterState.trust = character.trust ?? character.relationship?.trust ?? 50;
                    characterState.mood = character.mood ?? character.initialState?.mood ?? '平静';
                    
                    // 构建角色详细设定
                    const characterProfile = buildCharacterProfile(character);
                    
                    // 为每个角色创建独立的生成器（避免状态干扰）
                    const generator = new window.ExperienceGenerator({
                        settings,
                        onProgress: () => {},
                        onComplete: () => {},
                        onError: () => {}
                    });
                    
                    const experiences = await generator.generate({
                        characterId: charId,
                        characterName,
                        dialogueHistory,
                        characterState,
                        worldContext,
                        characterProfile,
                        gameTime,
                        currentLocation
                    });
                    
                    if (experiences.length > 0) {
                        allResults[charId] = { name: characterName, experiences };
                        totalCount += experiences.length;
                        successCount++;
                        // 刷新该角色的已有经历显示
                        renderCharacterExperiences(charId);
                    }
                } catch (charError) {
                    console.warn(`[UserSettings] 为「${characterName}」生成经历失败:`, charError);
                    failCount++;
                }
            }
            
            if (totalCount === 0) {
                if (statusEl) statusEl.textContent = '⚠️ 未生成任何经历（内容可能太平淡或全部失败）';
                return;
            }
            
            // 显示合并结果
            if (resultArea) resultArea.style.display = 'block';
            
            // 构建显示格式：按角色分组
            const displayResults = [];
            for (const [cid, data] of Object.entries(allResults)) {
                data.experiences.forEach(exp => {
                    displayResults.push({ ...exp, _targetCharacterId: cid, _targetCharacterName: data.name });
                });
            }
            
            if (resultText) resultText.value = JSON.stringify(displayResults, null, 2);
            
            const summary = `✅ 已为 ${successCount}/${selectedIds.length} 个角色生成 ${totalCount} 条经历${failCount > 0 ? `（${failCount} 个失败）` : ''}`;
            if (statusEl) statusEl.textContent = summary;
            
            // 保存到临时变量（按角色分组）
            window._manualExperienceResults = allResults;
            
        } catch (error) {
            console.error('[UserSettings] 手动生成经历失败:', error);
            if (statusEl) statusEl.textContent = '❌ 生成失败: ' + error.message;
            alert('经历生成失败: ' + error.message);
        }
    }
    
    async function manualRegenerateExperience() {
        const statusEl = document.getElementById('experience-action-status');
        if (statusEl) statusEl.textContent = '⏳ 正在重新生成...';
        await manualGenerateExperience();
    }
    
    function saveManualExperience() {
        const resultText = document.getElementById('experience-result-text');
        const statusEl = document.getElementById('experience-action-status');
        
        if (!resultText || !resultText.value.trim()) {
            alert('没有可保存的经历内容');
            return;
        }
        
        try {
            const experiences = JSON.parse(resultText.value);
            if (!Array.isArray(experiences) || experiences.length === 0) {
                alert('经历格式不正确');
                return;
            }
            
            const saveId = localStorage.getItem(STORAGE_KEYS.CURRENT_SAVE_ID);
            const key = `galgame_save_${saveId}_experiences`;
            const allExperiences = JSON.parse(localStorage.getItem(key) || '{}');
            
            let totalSaved = 0;
            const savedByCharacter = [];
            
            // v2.4: 支持批量保存（按 _targetCharacterId 分组）
            const experiencesByChar = {};
            experiences.forEach(exp => {
                const cid = exp._targetCharacterId || window._manualExperienceCharacterId || 'default';
                if (!experiencesByChar[cid]) experiencesByChar[cid] = [];
                experiencesByChar[cid].push(exp);
            });
            
            for (const [characterId, charExps] of Object.entries(experiencesByChar)) {
                const character = _worldCharactersCache?.find(c => c.id === characterId || c._id === characterId);
                const characterName = character?.name || window._manualExperienceCharacterName || '角色';
                
                if (!allExperiences[characterId]) allExperiences[characterId] = [];
                
                // 去重：按 id 过滤掉已存在的
                const existingIds = new Set(allExperiences[characterId].map(e => e.id));
                const newExps = charExps.filter(exp => !existingIds.has(exp.id));
                
                const processed = newExps.map((exp, index) => ({
                    id: exp.id || `exp_manual_${Date.now()}_${index}_${Math.random().toString(36).substr(2, 4)}`,
                    origin: { type: 'ai-generated', refId: null },
                    title: exp.title || '未命名经历',
                    description: exp.description || '',
                    summary: exp.summary || exp.description || '',
                    category: exp.category || '日常',
                    importance: exp.importance || 'normal',
                    gameDate: exp.gameDate || '',
                    source: 'ai-generated',
                    generatedAt: new Date().toISOString(),
                    createdAt: new Date().toISOString(),
                    status: 'completed',
                    isRevealed: true,
                    revealed: true,
                    canDelete: true,
                    canRegenerate: true,
                    playerNote: exp.playerNote || '',
                    characterId: characterId,
                    characterName: characterName
                }));
                
                allExperiences[characterId] = [...allExperiences[characterId], ...processed];
                totalSaved += processed.length;
                savedByCharacter.push(`「${characterName}」${processed.length}条`);
                
                // 触发事件
                window.dispatchEvent(new CustomEvent('experiencesGenerated', {
                    detail: { characterId, characterName, experiences: processed, count: processed.length }
                }));
            }
            
            localStorage.setItem(key, JSON.stringify(allExperiences));
            
            if (statusEl) statusEl.textContent = `💾 已保存 ${totalSaved} 条经历`;
            
            // 刷新所有选中角色的经历显示
            const selectedIds = getSelectedCharacterIds();
            selectedIds.forEach(id => renderCharacterExperiences(id));
            
            // 清空结果区域
            const resultArea = document.getElementById('experience-result-area');
            if (resultArea) resultArea.style.display = 'none';
            if (resultText) resultText.value = '';
            window._manualExperienceResults = null;
            
            alert(`✅ 已保存 ${totalSaved} 条经历:\n${savedByCharacter.join('\n')}`);
            
        } catch (error) {
            console.error('[UserSettings] 保存经历失败:', error);
            alert('保存失败: ' + error.message);
        }
    }
    
    function cancelManualExperience() {
        const resultArea = document.getElementById('experience-result-area');
        const resultText = document.getElementById('experience-result-text');
        const statusEl = document.getElementById('experience-action-status');
        
        if (resultArea) resultArea.style.display = 'none';
        if (resultText) resultText.value = '';
        if (statusEl) statusEl.textContent = '';
        window._manualExperienceResult = null;
    }
    
    // ---------- 记忆整理手动操作 ----------
    
    async function manualSummarizeMemory(type) {
        const statusEl = document.getElementById('memory-action-status');
        const resultArea = document.getElementById('memory-result-area');
        const resultText = document.getElementById('memory-result-text');
        
        const typeLabel = type === 'short' ? '当前上下文→精炼摘要' : '精炼摘要→核心洞察';
        if (statusEl) statusEl.textContent = `⏳ 正在整理${typeLabel}...`;
        
        try {
            // 获取记忆数据
            let memories = [];
            if (window.MemoryPanel && window.MemoryPanel.getMemories) {
                memories = window.MemoryPanel.getMemories();
            } else {
                // 从 localStorage 读取
                const saveId = localStorage.getItem(STORAGE_KEYS.CURRENT_SAVE_ID);
                const raw = localStorage.getItem(`galgame_save_${saveId}_memories`);
                if (raw) memories = JSON.parse(raw);
            }
            
            if (!memories || memories.length === 0) {
                throw new Error('当前没有记忆数据');
            }
            
            // 筛选需要整理的记忆
            const sourceMemories = type === 'short' 
                ? memories.filter(m => m.type === 'short' || !m.type)
                : memories.filter(m => m.type === 'long');
            
            if (sourceMemories.length === 0) {
                throw new Error(`没有${type === 'short' ? '当前上下文' : '精炼摘要'}需要整理`);
            }
            
            // 构建内容字符串
            const contents = sourceMemories.map(m => m.content || m.text || '').join('\n---\n');
            
            // 调用 AI 整理
            let result = '';
            
            // 构建提示词
            const promptTemplates = (() => {
                try { return JSON.parse(localStorage.getItem('galgame_prompt_templates') || '{}'); } catch (e) { return {}; }
            })();
            
            const prompt = type === 'short' 
                ? (promptTemplates.memory_short_to_long || `请将以下当前上下文整理为精炼摘要，保留关键信息，去除冗余细节：\n\n{{contents}}`)
                : (promptTemplates.memory_long_to_core || `请将以下精炼摘要提炼为核心洞察，只保留最重要的信息：\n\n{{contents}}`);
            
            const finalPrompt = prompt.replace('{{contents}}', contents);
            
            // 调用 AI
            let requestBody;
            if (window.AIConfigStandard) {
                const config = window.AIConfigStandard.loadFromStorage();
                requestBody = window.AIConfigStandard.buildRequestPayload(config, 'memory', { message: finalPrompt });
                requestBody.isSummary = true;
            } else {
                requestBody = { message: finalPrompt, isSummary: true, moduleType: 'memory' };
            }
            
            if (window.AIRouter) {
                const router = new window.AIRouter({ endpoint: '/dialogues' });
                const response = await router.send(requestBody);
                if (response.success && response.data) {
                    result = Array.isArray(response.data) && response.data[0]?.content 
                        ? String(response.data[0].content) 
                        : String(response.data.text || response.data.content || response.data);
                }
            } else {
                const apiBase = window.API?.getBaseURL?.() || window.getAPIBase?.() || '';
                const headers = window.getAuthHeaders ? window.getAuthHeaders() : { 'Content-Type': 'application/json' };
                const resp = await fetch(`${apiBase}/dialogues`, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(requestBody)
                });
                if (resp.ok) {
                    const data = await resp.json();
                    if (data.success && data.data) {
                        result = Array.isArray(data.data) && data.data[0]?.content 
                            ? String(data.data[0].content) 
                            : String(data.data.text || data.data.content || data.data);
                    }
                }
            }
            
            if (!result) {
                throw new Error('AI 整理未返回结果');
            }
            
            // 显示结果
            if (resultArea) resultArea.style.display = 'block';
            if (resultText) resultText.value = result;
            if (statusEl) statusEl.textContent = `✅ ${typeLabel}整理完成`;
            
            // 保存临时变量
            window._manualMemoryResult = result;
            window._manualMemoryType = type;
            window._manualMemorySourceIds = sourceMemories.map(m => m.id || m._id).filter(Boolean);
            
        } catch (error) {
            console.error('[UserSettings] 手动整理记忆失败:', error);
            if (statusEl) statusEl.textContent = '❌ 整理失败: ' + error.message;
            alert('记忆整理失败: ' + error.message);
        }
    }
    
    function saveManualMemory() {
        const resultText = document.getElementById('memory-result-text');
        const statusEl = document.getElementById('memory-action-status');
        
        if (!resultText || !resultText.value.trim()) {
            alert('没有可保存的记忆内容');
            return;
        }
        
        try {
            const saveId = localStorage.getItem(STORAGE_KEYS.CURRENT_SAVE_ID);
            const key = `galgame_save_${saveId}_memories`;
            let memories = JSON.parse(localStorage.getItem(key) || '[]');
            
            const type = window._manualMemoryType === 'short' ? 'long' : 'core';
            const beadType = window._manualMemoryType === 'short' ? 'refined_summary' : 'insight';
            const typeLabel = window._manualMemoryType === 'short' ? '精炼摘要' : '核心洞察';
            
            const newMemory = {
                id: `mem_manual_${Date.now()}`,
                content: resultText.value.trim(),
                type: type,
                beadType: beadType,
                source: 'manual-edited',
                timestamp: new Date().toISOString(),
                createdAt: new Date().toISOString()
            };
            
            memories.push(newMemory);
            localStorage.setItem(key, JSON.stringify(memories));
            
            // 删除源珠子（可选 - 如果用户整理了上下文→摘要，可以删除源上下文）
            if (window._manualMemorySourceIds && window._manualMemorySourceIds.length > 0) {
                memories = memories.filter(m => !window._manualMemorySourceIds.includes(m.id || m._id));
                localStorage.setItem(key, JSON.stringify(memories));
            }
            
            if (statusEl) statusEl.textContent = `💾 已保存为${typeLabel}`;
            
            // 刷新记忆面板
            if (window.MemoryPanel && window.MemoryPanel.load) {
                window.MemoryPanel.load();
            }
            
            // 清空结果区域
            const resultArea = document.getElementById('memory-result-area');
            if (resultArea) resultArea.style.display = 'none';
            if (resultText) resultText.value = '';
            
            alert(`✅ 已保存为${type === 'long' ? '长期' : '核心'}记忆`);
            
        } catch (error) {
            console.error('[UserSettings] 保存记忆失败:', error);
            alert('保存失败: ' + error.message);
        }
    }
    
    function cancelManualMemory() {
        const resultArea = document.getElementById('memory-result-area');
        const resultText = document.getElementById('memory-result-text');
        const statusEl = document.getElementById('memory-action-status');
        
        if (resultArea) resultArea.style.display = 'none';
        if (resultText) resultText.value = '';
        if (statusEl) statusEl.textContent = '';
        window._manualMemoryResult = null;
    }
    
    // ---------- 对话重生成手动操作 ----------
    
    async function manualRegenerateDialogue() {
        const statusEl = document.getElementById('dialogue-action-status');
        const resultArea = document.getElementById('dialogue-result-area');
        const resultText = document.getElementById('dialogue-result-text');
        
        if (statusEl) statusEl.textContent = '⏳ 正在重新生成回复...';
        
        try {
            // 获取对话历史
            let messages = [];
            if (window.sessionManager) {
                const sessionData = window.sessionManager.getSessionData?.();
                messages = sessionData?.messages || [];
            }
            if (messages.length === 0 && window.chatHistory) {
                messages = window.chatHistory;
            }
            
            if (messages.length === 0) {
                throw new Error('当前没有对话历史');
            }
            
            // 找到最后一条用户消息
            let lastUserIndex = -1;
            for (let i = messages.length - 1; i >= 0; i--) {
                const role = messages[i].role || messages[i].type;
                if (role === 'user' || role === 'player') {
                    lastUserIndex = i;
                    break;
                }
            }
            
            if (lastUserIndex === -1) {
                throw new Error('未找到用户消息，无法重新生成');
            }
            
            const lastUserMessage = messages[lastUserIndex].content || messages[lastUserIndex].text || '';
            
            // 使用 AI 重新生成回复
            if (!window.generateAIResponse) {
                throw new Error('对话生成函数不可用');
            }
            
            // 先删除最后一条AI回复（如果存在）
            let hasAssistantMessage = false;
            if (lastUserIndex < messages.length - 1) {
                const nextRole = messages[lastUserIndex + 1].role || messages[lastUserIndex + 1].type;
                if (nextRole === 'assistant' || nextRole === 'ai') {
                    hasAssistantMessage = true;
                }
            }
            
            // 保存原始状态
            window._manualDialogueLastUserMessage = lastUserMessage;
            window._manualDialogueHasAssistant = hasAssistantMessage;
            
            // 调用 AI 生成回复
            // 注意：这里我们不直接修改对话历史，而是获取 AI 的回复供用户编辑
            let aiResponse = '';
            
            // 构建请求体直接调用 AI
            let requestBody;
            if (window.AIConfigStandard) {
                const config = window.AIConfigStandard.loadFromStorage();
                requestBody = window.AIConfigStandard.buildRequestPayload(config, 'dialogue', { 
                    message: lastUserMessage 
                });
            } else {
                requestBody = { message: lastUserMessage, moduleType: 'dialogue' };
            }
            
            // 获取世界和角色上下文
            const worldId = window.currentWorld?._id || window.currentWorld?.id;
            const characterId = window.currentCharacter?.id || window.currentCharacter?._id;
            if (worldId) requestBody.worldId = worldId;
            if (characterId) requestBody.characterId = characterId;
            
            if (window.AIRouter) {
                const router = new window.AIRouter({ endpoint: '/dialogues' });
                const result = await router.send(requestBody);
                if (result.success && result.data) {
                    aiResponse = Array.isArray(result.data) && result.data[0]?.content 
                        ? String(result.data[0].content) 
                        : String(result.data.text || result.data.content || result.data);
                }
            } else {
                const apiBase = window.API?.getBaseURL?.() || window.getAPIBase?.() || '';
                const headers = window.getAuthHeaders ? window.getAuthHeaders() : { 'Content-Type': 'application/json' };
                const resp = await fetch(`${apiBase}/dialogues`, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(requestBody)
                });
                if (resp.ok) {
                    const data = await resp.json();
                    if (data.success && data.data) {
                        aiResponse = Array.isArray(data.data) && data.data[0]?.content 
                            ? String(data.data[0].content) 
                            : String(data.data.text || data.data.content || data.data);
                    }
                }
            }
            
            if (!aiResponse) {
                throw new Error('AI 未返回回复内容');
            }
            
            // 显示结果
            if (resultArea) resultArea.style.display = 'block';
            if (resultText) resultText.value = aiResponse;
            if (statusEl) statusEl.textContent = '✅ 回复已生成，请编辑后使用';
            
        } catch (error) {
            console.error('[UserSettings] 重新生成回复失败:', error);
            if (statusEl) statusEl.textContent = '❌ 生成失败: ' + error.message;
            alert('重新生成回复失败: ' + error.message);
        }
    }
    
    function useManualDialogue() {
        const resultText = document.getElementById('dialogue-result-text');
        const statusEl = document.getElementById('dialogue-action-status');
        
        if (!resultText || !resultText.value.trim()) {
            alert('没有可使用的回复内容');
            return;
        }
        
        const newReply = resultText.value.trim();
        
        try {
            // 删除最后一条 AI 回复（如果存在）
            if (window.chatHistory && window.chatHistory.length > 0) {
                const lastMsg = window.chatHistory[window.chatHistory.length - 1];
                const lastRole = lastMsg.role || lastMsg.type;
                if (lastRole === 'assistant' || lastRole === 'ai') {
                    window.chatHistory.pop();
                }
            }
            
            // 添加新的 AI 回复到对话历史
            if (window.addMessageToChat) {
                window.addMessageToChat('assistant', newReply, { character: window.currentCharacter?.name });
            } else if (window.chatHistory) {
                window.chatHistory.push({
                    role: 'assistant',
                    content: newReply,
                    text: newReply,
                    character: window.currentCharacter?.name,
                    timestamp: Date.now()
                });
            }
            
            // 更新 sessionManager
            if (window.sessionManager && window.sessionManager.addMessage) {
                window.sessionManager.addMessage('assistant', newReply);
            }
            
            // 触发自动保存
            if (window.checkAutoSave) {
                window.checkAutoSave();
            }
            
            if (statusEl) statusEl.textContent = '💾 已应用到对话';
            
            // 清空结果区域
            const resultArea = document.getElementById('dialogue-result-area');
            if (resultArea) resultArea.style.display = 'none';
            if (resultText) resultText.value = '';
            
            alert('✅ 已使用新的回复');
            
        } catch (error) {
            console.error('[UserSettings] 应用回复失败:', error);
            alert('应用回复失败: ' + error.message);
        }
    }
    
    function cancelManualDialogue() {
        const resultArea = document.getElementById('dialogue-result-area');
        const resultText = document.getElementById('dialogue-result-text');
        const statusEl = document.getElementById('dialogue-action-status');
        
        if (resultArea) resultArea.style.display = 'none';
        if (resultText) resultText.value = '';
        if (statusEl) statusEl.textContent = '';
    }
    
    // 渲染用户世界书条目
    function renderUserWorldbookEntries() {
        // 兼容两个容器 ID：user-entries-list 和 user-player-entries-list
        const container = document.getElementById('user-entries-list') || document.getElementById('user-player-entries-list');
        if (!container) return;
        
        if (!userSettings.worldbook.entries || userSettings.worldbook.entries.length === 0) {
            container.innerHTML = '';
            return;
        }
        
        container.innerHTML = userSettings.worldbook.entries.map((entry, index) => `
            <div class="user-entry-item">
                <div class="user-entry-header">
                    <input type="text" class="entry-keyword" placeholder="关键词" value="${entry.keyword || ''}">
                    <button class="btn-remove-entry" onclick="removeUserEntry(${index})">删除</button>
                </div>
                <div class="user-entry-content">
                    <textarea class="entry-content" placeholder="内容...">${entry.content || ''}</textarea>
                </div>
            </div>
        `).join('');
    }
    
    // 添加条目（兼容 HTML 中的 addUserPlayerEntry 调用）
    function addUserPlayerEntry() {
        addUserWorldbookEntry();
    }
    
    // 添加条目
    function addUserWorldbookEntry() {
        if (!userSettings.worldbook.entries) userSettings.worldbook.entries = [];
        userSettings.worldbook.entries.push({ keyword: '', content: '' });
        renderUserWorldbookEntries();
    }
    
    // 删除条目
    function removeUserEntry(index) {
        if (!userSettings.worldbook.entries) return;
        userSettings.worldbook.entries.splice(index, 1);
        renderUserWorldbookEntries();
    }
    
    // 获取用于AI对话的完整提示词（合并用户设置）
    function getUserPromptAddon() {
        const parts = [];
        if (userSettings.worldbook.background) {
            parts.push(`【个人背景】${userSettings.worldbook.background}`);
        }
        if (userSettings.prompt.personality) {
            parts.push(`【性格强调】${userSettings.prompt.personality}`);
        }
        if (userSettings.prompt.dialogStyle) {
            parts.push(`【对话风格】${userSettings.prompt.dialogStyle}`);
        }
        if (userSettings.prompt.restrictions) {
            parts.push(`【限制条件】${userSettings.prompt.restrictions}`);
        }
        return parts.join('\n');
    }
    
    // 获取AI设置
    function getAISettings() {
        return userSettings.ai;
    }
    
    // 获取情感系统提示词
    function getEmotionSystemPrompt() {
        return `
【情感标签系统 - 必须遵守】
你必须在每句角色对话的末尾添加情感标签，格式如下：
[emotion:类型]或[emotion:类型:强度]

【情感类型说明】
- calm: 平静/日常/普通对话
- happy: 开心/笑/满足
- angry: 生气/怒/威严/命令
- sad: 悲伤/失落/沉默
- shy: 害羞/脸红/结巴/傲娇
- surprise: 惊讶/震惊/意外
- serious: 认真/严肃/战斗/责任
- hurt: 受伤/痛苦/脆弱

【强度等级】
- :1 轻微（略显）
- :2 中等（明显）← 默认
- :3 强烈（情绪爆发）

【示例】
玩家："你好"
你："嗯，找我何事？[emotion:calm:1]"

玩家："谢谢你"
你："（转过头）才、才不是为了你呢...[emotion:shy:2]"

玩家："你去哪了"
你："这不关你的事！[emotion:angry:2]"

玩家："再见"
你："保重...[emotion:sad:2]"

【规则】
1. 标签必须在文本最后，无空格
2. 根据对话内容选择最贴切的情感
3. 强度要符合语境，不要每句都用:3
4. 无强烈情绪时默认[emotion:calm:1]`;
    }
    
    // 打开用户设置面板
    async function openUserSettingsPanel() {
        console.log('[UserSettings] openUserSettingsPanel 被调用');
        initElements();
        console.log('[UserSettings] 开始调用 syncUserSettingsFromBackend');
        await syncUserSettingsFromBackend();
        console.log('[UserSettings] syncUserSettingsFromBackend 完成');
        loadUserSettings();
        renderDialogueConfigDisplay(); // v2.2
        renderMemoryConfigDisplay(); // v2.2
        loadExperienceSettings(); // v2.1: 改为从 v2 渲染只读显示
        await loadAIPresetsFromStorage();
        
        // 如果当前 AI 配置仍为空，尝试从上次选中的预设或第一个预设自动恢复
        const ai = userSettings.ai || {};
        const hasConfig = ai.apiKey || ai.provider || ai.model || ai.apiUrl;
        if (!hasConfig && aiPresets.length > 0) {
            const selectedPresetId = localStorage.getItem(STORAGE_KEYS.AI_SELECTED_PRESET);
            let targetPreset = aiPresets.find(p => p.id === selectedPresetId);
            if (!targetPreset) {
                targetPreset = aiPresets.find(p => !p.isBuiltin) || aiPresets[0];
            }
            if (targetPreset) {
                // ★G3：页面加载自动恢复 ≠ 用户选中 ⇒ 传 false（第三个参数 isUserAction 随之为 false）⇒ 不写 isDefault
                switchToSettingsPreset(targetPreset.id, false);
            }
        }
        
        if (elements.userSettingsPanel) {
            elements.userSettingsPanel.style.display = 'flex';
            
            // 绑定保存按钮事件（如果尚未绑定）
            const saveBtn = document.getElementById('save-user-settings');
            if (saveBtn && !saveBtn._eventBound) {
                saveBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    saveUserSettings();
                });
                saveBtn._eventBound = true;
            }
            
            // 绑定关闭按钮事件（如果尚未绑定）
            const closeBtn = document.getElementById('close-user-settings');
            if (closeBtn && !closeBtn._eventBound) {
                closeBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    closeUserSettingsPanel();
                });
                closeBtn._eventBound = true;
            }
            
            // 绑定点击背景关闭事件（如果尚未绑定）
            if (!elements.userSettingsPanel._clickBound) {
                elements.userSettingsPanel.addEventListener('click', (e) => {
                    if (e.target === elements.userSettingsPanel) {
                        closeUserSettingsPanel();
                    }
                });
                elements.userSettingsPanel._clickBound = true;
            }
            
            // 绑定标签切换事件
            document.querySelectorAll('.uset-tab').forEach(tab => {
                if (!tab._eventBound) {
                    tab.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const tabName = tab.dataset.tab;
                        
                        // 切换标签样式
                        document.querySelectorAll('.uset-tab').forEach(t => t.classList.remove('active'));
                        tab.classList.add('active');
                        
                        // 切换面板显示
                        document.querySelectorAll('.uset-panel').forEach(p => p.classList.remove('active'));
                        const panel = document.getElementById(`panel-${tabName}`);
                        if (panel) panel.classList.add('active');
                        
                        // v2.2: 切换到对应标签时重新渲染
                        if (tabName === 'dialogue') {
                            renderDialogueConfigDisplay();
                        }
                        if (tabName === 'memory') {
                            renderMemoryConfigDisplay();
                        }
                        if (tabName === 'experience') {
                            renderExperienceFromSettings();
                        }
                    });
                    tab._eventBound = true;
                }
            });
        }
    }
    
    // 显示保存通知（替代 alert）
    function showSaveNotification(message, type = 'success') {
        let notif = document.getElementById('user-settings-notification');
        if (!notif) {
            notif = document.createElement('div');
            notif.id = 'user-settings-notification';
            notif.style.cssText = 'position:fixed;top:20px;left:50%;transform:translateX(-50%);padding:12px 24px;border-radius:8px;font-size:14px;z-index:9999;transition:opacity 0.3s;opacity:0;pointer-events:none;box-shadow:0 4px 12px rgba(0,0,0,0.3);';
            document.body.appendChild(notif);
        }
        notif.textContent = message;
        notif.style.background = type === 'success' ? 'rgba(76,175,80,0.95)' : 'rgba(244,67,54,0.95)';
        notif.style.color = '#fff';
        notif.style.opacity = '1';
        
        setTimeout(() => { notif.style.opacity = '0'; }, 2000);
    }
    
    // 关闭用户设置面板
    function closeUserSettingsPanel() {
        if (elements.userSettingsPanel) elements.userSettingsPanel.style.display = 'none';
    }
    
    // 导出到全局
    window.UserSettings = {
        load: loadUserSettingsFromStorage,
        sync: syncUserSettingsFromBackend,
        loadForm: loadUserSettings,
        save: saveUserSettings,
        getPromptAddon: getUserPromptAddon,
        getAISettings: getAISettings,
        getEmotionPrompt: getEmotionSystemPrompt,
        addEntry: addUserWorldbookEntry,
        removeEntry: removeUserEntry,
        renderEntries: renderUserWorldbookEntries,
        loadPresets: loadAIPresetsFromStorage,
        loadPreset: loadAIPreset,
        saveAsPreset: saveAsNewPreset,
        deletePreset: deleteCurrentPreset,
        toggleApiInput: toggleApiUrlInput,
        updateRange: updateRangeValue,
        open: openUserSettingsPanel,
        close: closeUserSettingsPanel,
        // v2.1 新增导出
        renderAIConfig: renderCurrentAIConfigDisplay,
        renderModuleConfig: renderModuleConfigDisplay,
        renderPresetCards: renderAIPresetCards,
        renderExperience: renderExperienceFromSettings,
        // v2.2 新增导出
        renderDialogue: renderDialogueConfigDisplay,
        renderMemory: renderMemoryConfigDisplay,
        toggleSwitch: toggleModuleSwitch,
        getModuleSwitches: loadModuleSwitches,
        // v2.3 新增：手动操作函数
        manualGenerateExperience: manualGenerateExperience,
        manualRegenerateExperience: manualRegenerateExperience,
        saveManualExperience: saveManualExperience,
        cancelManualExperience: cancelManualExperience,
        manualSummarizeMemory: manualSummarizeMemory,
        saveManualMemory: saveManualMemory,
        cancelManualMemory: cancelManualMemory,
        manualRegenerateDialogue: manualRegenerateDialogue,
        useManualDialogue: useManualDialogue,
        cancelManualDialogue: cancelManualDialogue,
        // v2.4 新增：角色联动函数
        loadWorldCharactersForExperience: loadWorldCharactersForExperience,
        refreshWorldCharacters: refreshWorldCharacters,
        selectAllCharacters: selectAllCharacters,
        deselectAllCharacters: deselectAllCharacters,
        onCharacterCheckboxChange: onCharacterCheckboxChange
    };

    // ========== 全局函数供 HTML 调用 ==========
    
    /**
     * v2.1: 点击预设卡片切换配置
     * @param {string} presetId - 预设ID
     * @param {boolean} [saveToStorage=true] - 是否保存到 localStorage
     * @param {boolean} [isUserAction=saveToStorage] - ★G3：是否「用户显式启用」。
     *        预设卡点击 = true ⇒ 补调 POST setDefault:true（选中态落库）；
     *        页面加载自动恢复（:2217-2225 传 false）⇒ false ⇒ **不得**写 isDefault
     *        （那是"自动恢复"不是"用户选中"，混写会把默认档冒充成用户选择）。
     */
    window.switchToSettingsPreset = function(presetId, saveToStorage = true, isUserAction = saveToStorage) {
        if (!presetId) return;
        
        const preset = aiPresets.find(p => p.id === presetId);
        if (!preset) {
            console.warn('[UserSettings] 预设未找到:', presetId);
            return;
        }
        
        // 处理嵌套结构：优先取 config 字段，否则从预设根取
        const config = preset.config || preset;
        const model = config.model || {};
        const generation = config.generation || {};
        const streaming = config.streaming || {};
        const cot = config.chainOfThought || {};
        const persona = config.persona || {};
        
        const extracted = {
            apiKey: model.apiKey || config.apiKey || '',
            apiUrl: model.baseUrl || config.baseUrl || config.apiUrl || '',
            provider: model.provider || config.provider || 'siliconflow',
            model: model.name || config.modelName || config.model || '',
            customModel: model.customModelName || model.customModel || config.customModel || '',
            temperature: parseFloat(generation.temperature) || parseFloat(config.temperature) || 0.7,
            maxTokens: parseInt(generation.maxTokens) || parseInt(config.maxTokens) || 2000,
            topP: parseFloat(generation.topP) || parseFloat(config.topP) || 0.9,
            frequencyPenalty: parseFloat(generation.frequencyPenalty) || parseFloat(config.frequencyPenalty) || 0,
            presencePenalty: parseFloat(generation.presencePenalty) || parseFloat(config.presencePenalty) || 0,
            streaming: streaming.enabled !== undefined ? !!streaming.enabled : (config.streaming !== undefined ? !!config.streaming : true),
            thinkChain: cot.enabled !== undefined ? !!cot.enabled : (config.thinkChain !== undefined ? !!config.thinkChain : false),
            jsonMode: config.jsonMode || false,
            systemPrompt: persona.systemPrompt || config.systemPrompt || ''
        };
        
        // 应用到当前配置
        userSettings.ai = extracted;
        currentPresetId = presetId;
        
        if (saveToStorage) {
            try {
                localStorage.setItem('galgame_ai_settings', JSON.stringify(userSettings.ai));
                localStorage.setItem(STORAGE_KEYS.AI_SELECTED_PRESET, presetId);
            } catch (e) {
                console.warn('[UserSettings] Failed to save preset as current AI config:', e);
            }
        }
        
        // 同步到 v2 标准格式
        if (window.AIConfigStandard) {
            try {
                const existing = window.AIConfigStandard.loadFromStorage() || {};
                // 将 preset 中的 modules 一并传给 updateFromLegacy
                const legacyWithModules = {
                    ...extracted,
                    modules: config.modules || null
                };
                const updated = window.AIConfigStandard.updateFromLegacy(existing, legacyWithModules);
                window.AIConfigStandard.saveToStorage(updated);
            } catch (e) {
                console.warn('[UserSettings] 同步到 v2 失败:', e);
            }
        }
        
        // ★G3（TD-20261025-AICFG-G3 · 事2 / D6 · Lead 裁「显式启用」语义为准）：
        //   用户点预设卡 = 明确要它生效 ⇒ 补调既有 POST /user/ai-config/presets 带 setDefault:true，
        //   把选中态落库成 isDefault（唯一性由**服务端**重算，前端永不写 isDefault）。
        //   ★isUserAction=false（页面加载自动 restore）不调——那不是用户选中。
        //   ★失败不阻塞：本地已切换，落库失败只登记（下次显式切换会再写）。
        if (isUserAction && window.API) {
            try {
                const backendPreset = {
                    id: preset.id,
                    name: preset.name,
                    description: preset.description || '',
                    provider: config.model?.provider || preset.provider || '',
                    modelName: config.model?.name || preset.modelName || '',
                    apiKey: config.model?.apiKey || preset.apiKey || '',
                    apiUrl: config.model?.baseUrl || preset.apiUrl || '',
                    temperature: parseFloat(config.generation?.temperature) || parseFloat(preset.temperature) || 0.7,
                    topP: parseFloat(config.generation?.topP) || parseFloat(preset.topP) || 0.9,
                    maxTokens: parseInt(config.generation?.maxTokens) || parseInt(preset.maxTokens) || 2000,
                    presencePenalty: parseFloat(config.generation?.presencePenalty) || parseFloat(preset.presencePenalty) || 0,
                    // 保留完整的嵌套配置（含 modules 模块专属配置）
                    config: preset.config || null
                };
                window.API.post('/user/ai-config/presets', { preset: backendPreset, setDefault: true })
                    .catch(function(e) {
                        console.warn('[UserSettings] 选中态落库失败（不阻塞切换）:', e);
                    });
            } catch (e) {
                console.warn('[UserSettings] 选中态落库异常（不阻塞切换）:', e);
            }
        }
        
        // 刷新显示
        renderCurrentAIConfigDisplay();
        renderAIPresetCards();
        
        // 填充表单（向后兼容）
        if (elements.presetName) elements.presetName.value = preset.name || '';
        if (elements.userApiProvider) {
            elements.userApiProvider.value = extracted.provider;
            toggleApiUrlInput();
        }
        if (elements.userModel) elements.userModel.value = extracted.model;
        if (elements.userTemperature) {
            elements.userTemperature.value = extracted.temperature;
            updateRangeValue('temp-value', extracted.temperature);
        }
        if (elements.userTopP) {
            elements.userTopP.value = extracted.topP;
            updateRangeValue('top-p-value', extracted.topP);
        }
        if (elements.userMaxTokens) elements.userMaxTokens.value = extracted.maxTokens;
        if (elements.userPresencePenalty) {
            elements.userPresencePenalty.value = extracted.presencePenalty;
            updateRangeValue('presence-value', extracted.presencePenalty);
        }
        if (elements.userStreaming) elements.userStreaming.checked = extracted.streaming;
        if (elements.userThinkChain) elements.userThinkChain.checked = extracted.thinkChain;
        if (elements.userJsonMode) elements.userJsonMode.checked = extracted.jsonMode;
        if (elements.userSystemPrompt) elements.userSystemPrompt.value = extracted.systemPrompt;
        
        console.log('[UserSettings] 已切换到预设:', preset.name);
        window.dispatchEvent(new CustomEvent('ai-preset-changed', {
            detail: { preset: preset, extracted: extracted }
        }));
    };

    // 添加全局别名供 HTML onclick 调用
    window.addUserPlayerEntry = addUserPlayerEntry;
    window.removeUserEntry = removeUserEntry;
    
    // 导出其他可能被 HTML 调用的函数
    window.openSettingsPage = function() {
        window.open('settings.html', '_blank');
    };
})();
