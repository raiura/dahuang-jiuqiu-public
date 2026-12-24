/**
 * AI配置标准格式 (v2.0)
 * 统一所有AI配置入口的格式，消除扁平/嵌套/后端三种格式并存的问题
 *
 * 标准格式:
 * {
 *   version: '2.0',
 *   connection: { provider, apiKey, baseUrl },
 *   model: { name, provider, customModelName },
 *   generation: { temperature, maxTokens, topP, frequencyPenalty, presencePenalty },
 *   behavior: { streaming, thinkChain, jsonMode },
 *   modules: {
 *     dialogue:  { enabled, systemPrompt, outputAppendix, overrideConnection, overrideModel, overrideGeneration },
 *     memory:    { enabled, systemPrompt, overrideConnection, overrideModel, overrideGeneration },
 *     experience:{ enabled, systemPrompt, overrideConnection, overrideModel, overrideGeneration }
 *   }
 * }
 */

(function() {
    'use strict';

    const CONFIG_VERSION = '2.0';

    // 默认值 —— ★AICFG-UX B0（2026-12-22 雷定音）：默认推荐 DeepSeek。
    //   小白只需填 Key；OpenAI 等其它服务商退到进阶。旧值 OpenAI/gpt-4o 不再作默认。
    //   ⚠只改「默认值」，不改 schema 字段集；老用户已存的数据不会被这里改写。
    const DEFAULTS = {
        connection: {
            provider: 'deepseek',
            apiKey: '',
            baseUrl: 'https://api.deepseek.com/v1'
        },
        model: {
            name: 'deepseek-flash',
            provider: 'deepseek',
            customModelName: ''
        },
        generation: {
            temperature: 0.7,
            maxTokens: 2000,
            topP: 0.9,
            frequencyPenalty: 0,
            presencePenalty: 0
        },
        behavior: {
            streaming: true,
            thinkChain: false,
            jsonMode: false
        },
        // ★2c（D-1 甲案）：能力开关（与 modules 的专属配置语义分开；默认开）
        capabilities: {
            movementNarrative: { enabled: true }
        },
        modules: {
            dialogue: {
                enabled: true,
                systemPrompt: '',
                // SETTINGS-P2-2026-0722 方案A：输出要求补充，追加到输出要求段尾部
                outputAppendix: '',
                overrideConnection: null,
                overrideModel: null,
                overrideGeneration: null
            },
            memory: {
                enabled: true,
                systemPrompt: '',
                overrideConnection: null,
                overrideModel: null,
                overrideGeneration: { temperature: 0.3, maxTokens: 500 }
            },
            experience: {
                enabled: true,
                systemPrompt: '',
                overrideConnection: null,
                overrideModel: null,
                overrideGeneration: { temperature: 0.8, maxTokens: 1500 }
            }
        }
    };

    /** 数值兜底：0 是合法值，不能用 `|| fallback` 吞掉。 */
    function _num(v, fallback) {
        const n = parseFloat(v);
        return Number.isFinite(n) ? n : fallback;
    }

    /**
     * ★AICFG-UX B0：与服务端 aiConfigResolver ②a/②b/②c 同序的生效预设选择。
     *   只用于「读展示 / 编辑目标」；不得据此另写一套 isDefault。
     */
    function pickEffectivePreset(presets) {
        const list = Array.isArray(presets) ? presets : [];
        const keyOf = (p) => !!(p && p.apiKey);
        return list.find((p) => p && p.isDefault && keyOf(p))
            || list.find((p) => p && !p.isBuiltin && keyOf(p))
            || list.find(keyOf)
            || null;
    }

    /**
     * 深度合并对象
     */
    function deepMerge(target, source) {
        const result = { ...target };
        for (const key in source) {
            if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
                result[key] = deepMerge(result[key] || {}, source[key]);
            } else if (source[key] !== undefined) {
                result[key] = source[key];
            }
        }
        return result;
    }

    /**
     * 检测并迁移旧格式 → 标准格式
     * 支持：扁平格式(game-user-settings) / 嵌套格式(ai-config-editor) / 后端格式(dialogueService)
     */
    function migrateFromLegacy(raw) {
        if (!raw || typeof raw !== 'object') {
            return null;
        }

        // 如果已经是标准格式，直接返回
        if (raw.version === CONFIG_VERSION && raw.connection && raw.modules) {
            // ★2c：老标准档无 capabilities ⇒ 补默认（默认开），不写库
            if (!raw.capabilities) raw.capabilities = deepMerge({}, DEFAULTS.capabilities);
            return raw;
        }

        const result = {
            version: CONFIG_VERSION,
            connection: {},
            model: {},
            generation: {},
            behavior: {},
            capabilities: deepMerge({}, DEFAULTS.capabilities || {}),
            modules: deepMerge({}, DEFAULTS.modules)
        };
        // ★2c：透传能力开关（老档无 ⇒ 默认开）
        if (raw.capabilities && typeof raw.capabilities === 'object') {
            result.capabilities = deepMerge(result.capabilities, raw.capabilities);
        }

        // 检测格式类型
        const isNested = typeof raw.model === 'object' && raw.model !== null &&
                         (typeof raw.connection === 'object' || typeof raw.generation === 'object');

        const isBackendFormat = raw.parameters && typeof raw.parameters === 'object';

        if (isNested) {
            // === 嵌套格式 (ai-config-editor.js / settings.html) ===
            const conn = raw.connection || {};
            const model = raw.model || {};
            const gen = raw.generation || {};
            const stream = raw.streaming || {};
            const cot = raw.chainOfThought || {};

            result.connection = {
                provider: model.provider || conn.provider || DEFAULTS.connection.provider,
                apiKey: model.apiKey || conn.apiKey || DEFAULTS.connection.apiKey,
                baseUrl: model.baseUrl || conn.baseUrl || model.endpoint || DEFAULTS.connection.baseUrl
            };
            result.model = {
                name: model.name || DEFAULTS.model.name,
                provider: model.provider || conn.provider || DEFAULTS.model.provider,
                customModelName: model.customModelName || model.customModel || DEFAULTS.model.customModelName
            };
            result.generation = {
                temperature: _num(gen.temperature, DEFAULTS.generation.temperature),
                maxTokens: parseInt(gen.maxTokens, 10) || DEFAULTS.generation.maxTokens,
                topP: _num(gen.topP, DEFAULTS.generation.topP),
                frequencyPenalty: _num(gen.frequencyPenalty, DEFAULTS.generation.frequencyPenalty),
                presencePenalty: _num(gen.presencePenalty, DEFAULTS.generation.presencePenalty)
            };
            result.behavior = {
                streaming: stream.enabled !== undefined ? !!stream.enabled : DEFAULTS.behavior.streaming,
                thinkChain: cot.enabled !== undefined ? !!cot.enabled : DEFAULTS.behavior.thinkChain,
                jsonMode: !!raw.jsonMode || DEFAULTS.behavior.jsonMode
            };

            // 旧嵌套格式没有 modules，全部迁移到 dialogue
            if (raw.systemPrompt) {
                result.modules.dialogue.systemPrompt = raw.systemPrompt;
            }
            // v2.1: 如果嵌套格式中已包含 modules（如 settings.html 保存的），保留它们
            if (raw.modules && typeof raw.modules === 'object') {
                for (const moduleType of ['dialogue', 'memory', 'experience']) {
                    if (raw.modules[moduleType]) {
                        const mod = raw.modules[moduleType];
                        result.modules[moduleType] = {
                            enabled: mod.enabled !== undefined ? mod.enabled : result.modules[moduleType].enabled,
                            systemPrompt: mod.systemPrompt !== undefined ? mod.systemPrompt : result.modules[moduleType].systemPrompt,
                            // SETTINGS-P2-2026-0722 方案A：透传 dialogue.outputAppendix（其余模块该键回退 DEFAULTS/undefined）
                            outputAppendix: mod.outputAppendix !== undefined ? mod.outputAppendix : result.modules[moduleType].outputAppendix,
                            overrideConnection: mod.overrideConnection !== undefined ? mod.overrideConnection : result.modules[moduleType].overrideConnection,
                            overrideModel: mod.overrideModel !== undefined ? mod.overrideModel : result.modules[moduleType].overrideModel,
                            overrideGeneration: mod.overrideGeneration !== undefined ? mod.overrideGeneration : result.modules[moduleType].overrideGeneration,
                            promptTemplates: mod.promptTemplates !== undefined ? mod.promptTemplates : result.modules[moduleType].promptTemplates
                        };
                    }
                }
            }

        } else if (isBackendFormat) {
            // === 后端格式 ===
            result.connection = {
                provider: raw.provider || DEFAULTS.connection.provider,
                apiKey: raw.apiKey || DEFAULTS.connection.apiKey,
                baseUrl: raw.apiUrl || DEFAULTS.connection.baseUrl
            };
            result.model = {
                name: raw.modelName || raw.model || DEFAULTS.model.name,
                provider: raw.provider || DEFAULTS.model.provider,
                customModelName: raw.customModel || DEFAULTS.model.customModelName
            };
            const params = raw.parameters || {};
            result.generation = {
                temperature: _num(params.temperature, DEFAULTS.generation.temperature),
                maxTokens: parseInt(params.maxTokens, 10) || DEFAULTS.generation.maxTokens,
                topP: _num(params.topP, DEFAULTS.generation.topP),
                frequencyPenalty: _num(params.frequencyPenalty, DEFAULTS.generation.frequencyPenalty),
                presencePenalty: _num(params.presencePenalty, DEFAULTS.generation.presencePenalty)
            };
            result.behavior = {
                streaming: raw.streaming !== undefined ? !!raw.streaming : DEFAULTS.behavior.streaming,
                thinkChain: !!raw.thinkChain || DEFAULTS.behavior.thinkChain,
                jsonMode: !!raw.jsonMode || DEFAULTS.behavior.jsonMode
            };

        } else {
            // === 扁平格式 (game-user-settings.js) ===
            result.connection = {
                provider: raw.provider || DEFAULTS.connection.provider,
                apiKey: raw.apiKey || DEFAULTS.connection.apiKey,
                baseUrl: raw.apiUrl || DEFAULTS.connection.baseUrl
            };
            result.model = {
                name: raw.model || DEFAULTS.model.name,
                provider: raw.provider || DEFAULTS.model.provider,
                customModelName: raw.customModel || DEFAULTS.model.customModelName
            };
            result.generation = {
                temperature: _num(raw.temperature, DEFAULTS.generation.temperature),
                maxTokens: parseInt(raw.maxTokens, 10) || DEFAULTS.generation.maxTokens,
                topP: _num(raw.topP, DEFAULTS.generation.topP),
                frequencyPenalty: _num(raw.frequencyPenalty, DEFAULTS.generation.frequencyPenalty),
                presencePenalty: _num(raw.presencePenalty, DEFAULTS.generation.presencePenalty)
            };
            result.behavior = {
                streaming: raw.streaming !== undefined ? !!raw.streaming : DEFAULTS.behavior.streaming,
                thinkChain: raw.thinkChain !== undefined ? !!raw.thinkChain : DEFAULTS.behavior.thinkChain,
                jsonMode: raw.jsonMode !== undefined ? !!raw.jsonMode : DEFAULTS.behavior.jsonMode
            };

            // 扁平格式的 systemPrompt 迁移到 dialogue
            if (raw.systemPrompt) {
                result.modules.dialogue.systemPrompt = raw.systemPrompt;
            }
        }

        return result;
    }

    /**
     * 标准化AI配置
     * 入口函数：任何格式的原始配置 → 标准格式
     */
    function normalizeAIConfig(raw) {
        if (!raw || typeof raw !== 'object') {
            return deepMerge({}, DEFAULTS);
        }

        // 尝试迁移旧格式
        const migrated = migrateFromLegacy(raw);
        if (migrated) {
            // 用默认值填充缺失字段
            return deepMerge(deepMerge({}, DEFAULTS), migrated);
        }

        return deepMerge({}, DEFAULTS);
    }

    /**
     * 获取指定模块的完整配置（含覆盖合并）
     * @param {Object} config - 标准格式配置
     * @param {string} moduleType - 'dialogue' | 'memory' | 'experience'
     * @returns {Object} 模块专属配置（已合并全局+覆盖）
     */
    function getModuleConfig(config, moduleType) {
        if (!config || !config.modules) {
            return deepMerge({}, DEFAULTS);
        }

        const moduleConf = config.modules[moduleType];
        if (!moduleConf || !moduleConf.enabled) {
            // 模块未启用，返回全局配置
            return {
                connection: config.connection,
                model: config.model,
                generation: config.generation,
                behavior: config.behavior,
                systemPrompt: ''
            };
        }

        // 合并：全局配置 + 模块覆盖
        return {
            connection: moduleConf.overrideConnection || config.connection,
            model: moduleConf.overrideModel || config.model,
            generation: moduleConf.overrideGeneration || config.generation,
            behavior: config.behavior,
            systemPrompt: moduleConf.systemPrompt || ''
        };
    }

    /**
     * 构建后端请求体
     * 将标准格式转换为后端接受的格式
     */
    function buildRequestPayload(config, moduleType, context) {
        const modConfig = getModuleConfig(config, moduleType);

        return {
            moduleType: moduleType,
            message: context.message || '',
            characterId: context.characterId || null,
            gameId: context.gameId || null,
            saveId: context.saveId || null,
            aiSettings: {
                provider: modConfig.connection.provider,
                apiKey: modConfig.connection.apiKey,
                apiUrl: modConfig.connection.baseUrl,
                model: modConfig.model.name,
                customModel: modConfig.model.customModelName,
                temperature: modConfig.generation.temperature,
                maxTokens: modConfig.generation.maxTokens,
                topP: modConfig.generation.topP,
                frequencyPenalty: modConfig.generation.frequencyPenalty,
                presencePenalty: modConfig.generation.presencePenalty,
                streaming: modConfig.behavior.streaming,
                thinkChain: modConfig.behavior.thinkChain,
                jsonMode: modConfig.behavior.jsonMode,
                systemPrompt: modConfig.systemPrompt,
                context: {
                    // ★2026-12-23 雷定音：默认 36 轮 / 450000 tokens
                    rawDialogue: { enabled: true, rounds: 36 },
                    tokenBudget: 450000
                }
            },
            context: context
        };
    }

    const STORAGE_KEY = 'galgame_ai_settings_v2';

    function saveToStorage(config) {
        try {
            const normalized = normalizeAIConfig(config);
            localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
            return true;
        } catch (e) {
            console.error('[AIConfigStandard] 保存失败:', e);
            return false;
        }
    }

    function loadFromStorage() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            
            // 如果 v2 中 modules 全部禁用且旧格式有 modules，尝试从旧格式恢复
            const legacyRaw = localStorage.getItem('galgame_ai_settings');
            if (legacyRaw && parsed.modules) {
                const allDisabled = ['dialogue', 'memory', 'experience'].every(
                    mt => !parsed.modules[mt]?.enabled
                );
                if (allDisabled) {
                    try {
                        const legacy = JSON.parse(legacyRaw);
                        if (legacy.modules) {
                            for (const mt of ['dialogue', 'memory', 'experience']) {
                                if (legacy.modules[mt] && legacy.modules[mt].enabled !== undefined) {
                                    parsed.modules[mt] = {
                                        ...DEFAULTS.modules[mt],
                                        ...parsed.modules[mt],
                                        enabled: legacy.modules[mt].enabled,
                                        systemPrompt: legacy.modules[mt].systemPrompt || parsed.modules[mt]?.systemPrompt || ''
                                    };
                                }
                            }
                            console.log('[AIConfigStandard] 已从旧格式恢复 modules');
                        }
                    } catch (e) {}
                }
            }
            
            return normalizeAIConfig(parsed);
        } catch (e) {
            console.error('[AIConfigStandard] 读取失败:', e);
            return null;
        }
    }

    function flattenToLegacy(config) {
        /**
         * 将标准格式 → 扁平格式 (兼容 game-user-settings.js)
         */
        const c = normalizeAIConfig(config);
        return {
            apiKey: c.connection.apiKey,
            provider: c.connection.provider,
            apiUrl: c.connection.baseUrl,
            model: c.model.name,
            customModel: c.model.customModelName,
            temperature: c.generation.temperature,
            maxTokens: c.generation.maxTokens,
            topP: c.generation.topP,
            frequencyPenalty: c.generation.frequencyPenalty,
            presencePenalty: c.generation.presencePenalty,
            streaming: c.behavior.streaming,
            thinkChain: c.behavior.thinkChain,
            jsonMode: c.behavior.jsonMode,
            systemPrompt: c.modules.dialogue.systemPrompt
        };
    }

    function updateFromLegacy(config, legacy) {
        /**
         * 用扁平格式的值更新标准格式的全局部分
         * 同时支持从 preset.config.modules 更新模块专属配置
         */
        const c = normalizeAIConfig(config);
        if (legacy) {
            c.connection.provider = legacy.provider || c.connection.provider;
            c.connection.apiKey = legacy.apiKey || c.connection.apiKey;
            c.connection.baseUrl = legacy.apiUrl || c.connection.baseUrl;
            c.model.name = legacy.model || c.model.name;
            c.model.provider = legacy.provider || c.model.provider;
            c.model.customModelName = legacy.customModel || c.model.customModelName;
            c.generation.temperature = _num(legacy.temperature, c.generation.temperature);
            c.generation.maxTokens = parseInt(legacy.maxTokens, 10) || c.generation.maxTokens;
            c.generation.topP = _num(legacy.topP, c.generation.topP);
            c.generation.frequencyPenalty = _num(legacy.frequencyPenalty, c.generation.frequencyPenalty);
            c.generation.presencePenalty = _num(legacy.presencePenalty, c.generation.presencePenalty);
            c.behavior.streaming = legacy.streaming !== undefined ? !!legacy.streaming : c.behavior.streaming;
            c.behavior.thinkChain = legacy.thinkChain !== undefined ? !!legacy.thinkChain : c.behavior.thinkChain;
            c.behavior.jsonMode = legacy.jsonMode !== undefined ? !!legacy.jsonMode : c.behavior.jsonMode;
            if (legacy.systemPrompt) {
                c.modules.dialogue.systemPrompt = legacy.systemPrompt;
            }
            // 从 preset.config.modules 更新模块专属配置
            if (legacy.modules && typeof legacy.modules === 'object') {
                for (const moduleType of ['dialogue', 'memory', 'experience']) {
                    if (legacy.modules[moduleType]) {
                        c.modules[moduleType] = {
                            ...c.modules[moduleType],
                            ...legacy.modules[moduleType]
                        };
                    }
                }
            }
        }
        return c;
    }

    // 暴露到全局
    window.AIConfigStandard = {
        version: CONFIG_VERSION,
        defaults: DEFAULTS,
        normalize: normalizeAIConfig,
        getModuleConfig: getModuleConfig,
        buildRequestPayload: buildRequestPayload,
        migrateFromLegacy: migrateFromLegacy,
        saveToStorage: saveToStorage,
        loadFromStorage: loadFromStorage,
        flattenToLegacy: flattenToLegacy,
        updateFromLegacy: updateFromLegacy,
        pickEffectivePreset: pickEffectivePreset
    };

    console.log('[AIConfigStandard] v2.0 已加载');
})();
