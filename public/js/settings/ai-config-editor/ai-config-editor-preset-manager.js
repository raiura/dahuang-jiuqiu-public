/**
 * AI Preset Manager
 * AI 配置预设共享数据层：供 AI 配置编辑器与角色页 AI 推导共同使用。
 * 不依赖 DOM，可在任意上下文复用。
 */
(function(global) {
    'use strict';

    const STORAGE_KEYS = {
        PRESETS: 'galgame_ai_presets',
        SELECTED: 'ai_selected_preset',
        OLD_PRESETS: 'ai_config_presets'
    };

    // 内置默认预设（与 ai-config-editor-data.js 保持一致）
    const DEFAULT_PRESETS = [
        {
            id: 'balanced',
            name: '🎯 平衡模式',
            description: '适合大多数场景的平衡配置',
            config: {
                model: { provider: 'openai', name: 'gpt-4', contextWindow: 8192 },
                generation: { temperature: 0.7, maxTokens: 2000, topP: 0.9, frequencyPenalty: 0, presencePenalty: 0 }
            },
            isDefault: true,
            isBuiltin: true
        },
        {
            id: 'creative',
            name: '🎨 创意模式',
            description: '更具创造性和想象力的输出',
            config: {
                model: { provider: 'openai', name: 'gpt-4', contextWindow: 8192 },
                generation: { temperature: 1.2, maxTokens: 2000, topP: 0.95, frequencyPenalty: 0.2, presencePenalty: 0.2 }
            },
            isDefault: false,
            isBuiltin: true
        },
        {
            id: 'precise',
            name: '📚 精确模式',
            description: '更精确、一致的输出',
            config: {
                model: { provider: 'openai', name: 'gpt-4', contextWindow: 8192 },
                generation: { temperature: 0.3, maxTokens: 2000, topP: 0.9, frequencyPenalty: 0, presencePenalty: 0 }
            },
            isDefault: false,
            isBuiltin: true
        },
        {
            id: 'rp-xianxia',
            name: '🎭 修仙风格',
            description: '适合修仙角色扮演',
            config: {
                model: { provider: 'anthropic', name: 'claude-3-sonnet', contextWindow: 200000 },
                generation: { temperature: 0.85, maxTokens: 2500, topP: 0.92, frequencyPenalty: 0.3, presencePenalty: 0.1 }
            },
            isDefault: false,
            isBuiltin: true
        },
        {
            id: 'rp-romance',
            name: '💕 恋爱模式',
            description: '适合恋爱养成场景',
            config: {
                model: { provider: 'openai', name: 'gpt-4', contextWindow: 8192 },
                generation: { temperature: 0.9, maxTokens: 2000, topP: 0.9, frequencyPenalty: 0.1, presencePenalty: 0.1 }
            },
            isDefault: false,
            isBuiltin: true
        },
        {
            id: 'rp-battle',
            name: '⚔️ 战斗场景',
            description: '适合战斗和动作场景',
            config: {
                model: { provider: 'openai', name: 'gpt-4', contextWindow: 8192 },
                generation: { temperature: 1.0, maxTokens: 2500, topP: 0.95, frequencyPenalty: 0.2, presencePenalty: 0.2 }
            },
            isDefault: false,
            isBuiltin: true
        }
    ];

    // ===== 内部状态 =====
    let presets = [];
    let selectedPresetId = null;
    let backendLoaded = false;
    const listeners = [];

    function _loadLocalPresets() {
        let saved = [];
        const newData = localStorage.getItem(STORAGE_KEYS.PRESETS);
        if (newData) {
            try { saved = JSON.parse(newData); } catch (e) {}
        } else {
            const oldData = localStorage.getItem(STORAGE_KEYS.OLD_PRESETS);
            if (oldData) {
                try {
                    saved = JSON.parse(oldData);
                    localStorage.setItem(STORAGE_KEYS.PRESETS, oldData);
                    console.log('[AIPresetManager] Migrated presets from', STORAGE_KEYS.OLD_PRESETS, 'to', STORAGE_KEYS.PRESETS);
                } catch (e) {}
            }
        }
        return Array.isArray(saved) ? saved : [];
    }

    function _saveLocalPresets(userPresets) {
        localStorage.setItem(STORAGE_KEYS.PRESETS, JSON.stringify(userPresets));
    }

    function _rebuildPresets(userPresets) {
        const builtinMap = new Map();
        DEFAULT_PRESETS.forEach(p => builtinMap.set(p.id, p));
        const userMap = new Map();
        (userPresets || []).forEach(p => { if (p && p.id) userMap.set(p.id, p); });
        // 用户预设覆盖内置预设（同名时）
        return [...builtinMap.values(), ...userMap.values()];
    }

    function _notify(action, payload) {
        listeners.forEach(cb => {
            try { cb(action, payload); } catch (e) { console.warn('[AIPresetManager] listener error:', e); }
        });
        if (global.DataSync && typeof global.DataSync.notify === 'function') {
            global.DataSync.notify('ai_presets', { action, payload });
        }
    }

    function _loadSelectedId() {
        return localStorage.getItem(STORAGE_KEYS.SELECTED) || null;
    }

    function _saveSelectedId(id) {
        if (id) localStorage.setItem(STORAGE_KEYS.SELECTED, id);
        else localStorage.removeItem(STORAGE_KEYS.SELECTED);
    }

    // ===== 初始化 =====
    function _init() {
        const userPresets = _loadLocalPresets();
        presets = _rebuildPresets(userPresets);
        selectedPresetId = _loadSelectedId();
    }

    // ===== 公共 API =====
    const AIPresetManager = {
        /**
         * 获取当前完整预设列表（内置 + 用户自定义）
         */
        getPresets: function() {
            return presets;
        },

        /**
         * 获取当前选中的预设 ID
         */
        getSelectedPresetId: function() {
            return selectedPresetId;
        },

        /**
         * 获取当前选中的预设对象；若未选中则返回首个可用预设
         */
        getSelectedPreset: function() {
            if (selectedPresetId) {
                const found = presets.find(p => p.id === selectedPresetId);
                if (found) return found;
            }
            return presets.find(p => p.isDefault) || presets[0] || null;
        },

        /**
         * 设置当前选中的预设 ID
         */
        setSelectedPresetId: function(id) {
            selectedPresetId = id;
            _saveSelectedId(id);
            _notify('select', { id });
        },

        /**
         * 从后端刷新预设列表
         */
        refreshPresets: async function() {
            let backendPresets = [];
            try {
                if (global.API) {
                    const response = await global.API.get('/user/ai-config/presets');
                    backendPresets = response?.data || response || [];
                }
            } catch (e) {
                console.warn('[AIPresetManager] 从后端加载预设失败:', e);
            }

            if (!Array.isArray(backendPresets) || backendPresets.length === 0) {
                backendLoaded = true;
                return presets;
            }

            const backendMap = new Map();
            backendPresets.forEach(p => { if (p && p.id) backendMap.set(p.id, p); });

            const localOnly = _loadLocalPresets().filter(p => !backendMap.has(p.id));
            const userPresets = [...Array.from(backendMap.values()), ...localOnly];
            _saveLocalPresets(userPresets);

            presets = _rebuildPresets(userPresets);
            backendLoaded = true;
            _notify('refresh', { presets });
            return presets;
        },

        /**
         * 保存或更新一个预设
         */
        savePreset: function(preset) {
            if (!preset || !preset.id) return false;
            let userPresets = _loadLocalPresets();
            const idx = userPresets.findIndex(p => p.id === preset.id);
            if (idx >= 0) {
                userPresets[idx] = preset;
            } else {
                userPresets.push(preset);
            }
            _saveLocalPresets(userPresets);
            presets = _rebuildPresets(userPresets);
            _notify('save', { preset });
            return true;
        },

        /**
         * 删除一个预设
         */
        deletePreset: function(presetId) {
            let userPresets = _loadLocalPresets().filter(p => p.id !== presetId);
            _saveLocalPresets(userPresets);
            presets = _rebuildPresets(userPresets);
            if (selectedPresetId === presetId) {
                selectedPresetId = null;
                _saveSelectedId(null);
            }
            _notify('delete', { id: presetId });
            return true;
        },

        /**
         * 注册预设变更监听器
         */
        onPresetsChange: function(callback) {
            if (typeof callback === 'function') listeners.push(callback);
            return function unsubscribe() {
                const i = listeners.indexOf(callback);
                if (i >= 0) listeners.splice(i, 1);
            };
        },

        /**
         * 统一解析 preset，返回 AI 调用所需的标准字段
         */
        normalizePreset: function(preset) {
            if (!preset) return null;
            const config = preset.config || preset;
            const model = config.model || {};
            return {
                id: preset.id,
                name: preset.name,
                provider: model.provider || preset.provider || '',
                modelName: model.name || preset.modelName || config.modelName || '',
                apiKey: model.apiKey || config.apiKey || preset.apiKey || '',
                apiUrl: model.baseUrl || config.baseUrl || config.apiUrl || preset.apiUrl || preset.baseUrl || '',
                temperature: parseFloat(config.generation?.temperature) || parseFloat(config.temperature) || 0.7,
                maxTokens: parseInt(config.generation?.maxTokens) || parseInt(config.maxTokens) || 2000,
                topP: parseFloat(config.generation?.topP) || parseFloat(config.topP) || 0.9,
                frequencyPenalty: parseFloat(config.generation?.frequencyPenalty) || parseFloat(config.frequencyPenalty) || 0,
                presencePenalty: parseFloat(config.generation?.presencePenalty) || parseFloat(config.presencePenalty) || 0,
                streaming: config.streaming?.enabled !== undefined ? !!config.streaming.enabled : true,
                chainOfThought: config.chainOfThought?.enabled !== undefined ? !!config.chainOfThought.enabled : false
            };
        },

        /**
         * 是否已经尝试从后端加载过预设
         */
        isBackendLoaded: function() {
            return backendLoaded;
        },

        STORAGE_KEYS: STORAGE_KEYS
    };

    global.AIPresetManager = AIPresetManager;

    _init();
    console.log('[AIPresetManager] Initialized with', presets.length, 'presets');
})(typeof window !== 'undefined' ? window : this);
