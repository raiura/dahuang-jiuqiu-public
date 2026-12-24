/**
 * AIConfigEditor 数据与默认值扩展
 * 提供默认配置、模型列表、参数说明、预设加载。
 */

(function() {
    'use strict';

    if (typeof window === 'undefined' || !window.AIConfigEditor) {
        console.warn('[AIConfigEditorData] AIConfigEditor class not found');
        return;
    }

    const proto = window.AIConfigEditor.prototype;

    proto.getDefaultConfig = function() {
        return {
            version: '2.0',
            model: {
                // ★AICFG-UX B0：默认推荐 DeepSeek；只需填 Key 即可工作。
                provider: 'deepseek',
                name: 'deepseek-flash',
                contextWindow: 128000,
                customModelName: '',
                apiKey: '',
                baseUrl: 'https://api.deepseek.com/v1'
            },
            generation: {
                temperature: 0.7,
                maxTokens: 2000,
                topP: 0.9,
                frequencyPenalty: 0.0,
                presencePenalty: 0.0,
                stopSequences: []
            },
            streaming: {
                enabled: true,
                chunkSize: 10
            },
            retry: {
                maxAttempts: 3,
                timeout: 30000
            },
            chainOfThought: {
                enabled: false,
                effort: 'high',
                showThinking: true
            },
            safety: {
                filterLevel: 'standard',
                autoTruncate: true
            },
            // ★2c：能力开关（独立字段；默认开——不勾专属配置也走预设 AI）
            capabilities: {
                movementNarrative: { enabled: true }
            },
            modules: {
                dialogue: { enabled: false, systemPrompt: '', overrideConnection: null, overrideModel: null, overrideGeneration: null },
                memory: { enabled: false, systemPrompt: '', overrideConnection: null, overrideModel: null, overrideGeneration: null },
                experience: { enabled: false, systemPrompt: '', overrideConnection: null, overrideModel: null, overrideGeneration: null }
            }
        };
    };

    proto.getModelList = function() {
        return {
            openai: [
                { id: 'gpt-4o', name: 'GPT-4o', context: 128000, cost: '中' },
                { id: 'gpt-4o-mini', name: 'GPT-4o Mini', context: 128000, cost: '低' },
                { id: 'gpt-4-turbo', name: 'GPT-4 Turbo', context: 128000, cost: '高' },
                { id: 'gpt-4', name: 'GPT-4', context: 8192, cost: '高' },
                { id: 'gpt-3.5-turbo', name: 'GPT-3.5 Turbo', context: 16385, cost: '低' }
            ],
            anthropic: [
                { id: 'claude-3-5-sonnet-20240620', name: 'Claude 3.5 Sonnet', context: 200000, cost: '中' },
                { id: 'claude-3-opus-20240229', name: 'Claude 3 Opus', context: 200000, cost: '高' },
                { id: 'claude-3-sonnet-20240229', name: 'Claude 3 Sonnet', context: 200000, cost: '中' },
                { id: 'claude-3-haiku-20240307', name: 'Claude 3 Haiku', context: 200000, cost: '低' }
            ],
            google: [
                { id: 'gemini-1.5-pro', name: 'Gemini 1.5 Pro', context: 2000000, cost: '中' },
                { id: 'gemini-1.5-flash', name: 'Gemini 1.5 Flash', context: 1000000, cost: '低' },
                { id: 'gemini-1.0-pro', name: 'Gemini 1.0 Pro', context: 32768, cost: '低' }
            ],
            openrouter: [
                { id: 'openai/gpt-4o', name: 'OpenAI GPT-4o', context: 128000, cost: '中' },
                { id: 'anthropic/claude-3.5-sonnet', name: 'Claude 3.5 Sonnet', context: 200000, cost: '中' },
                { id: 'google/gemini-1.5-pro', name: 'Gemini 1.5 Pro', context: 2000000, cost: '中' },
                { id: 'meta-llama/llama-3.1-70b-instruct', name: 'Llama 3.1 70B', context: 131072, cost: '低' },
                { id: 'deepseek/deepseek-chat', name: 'DeepSeek V2.5', context: 64000, cost: '低' }
            ],
            deepseek: [
                { id: 'deepseek-flash', name: 'DeepSeek Flash', context: 128000, cost: '低' },
                { id: 'deepseek-chat', name: 'DeepSeek V3', context: 64000, cost: '低' },
                { id: 'deepseek-reasoner', name: 'DeepSeek R1', context: 64000, cost: '低' }
            ],
            moonshot: [
                { id: 'moonshot-v1-8k', name: 'Moonshot 8K', context: 8192, cost: '低' },
                { id: 'moonshot-v1-32k', name: 'Moonshot 32K', context: 32768, cost: '低' },
                { id: 'moonshot-v1-128k', name: 'Moonshot 128K', context: 128000, cost: '中' }
            ],
            siliconflow: [
                { id: 'deepseek-ai/DeepSeek-V3', name: 'DeepSeek V3', context: 64000, cost: '低' },
                { id: 'deepseek-ai/DeepSeek-R1', name: 'DeepSeek R1', context: 64000, cost: '低' },
                { id: 'Qwen/Qwen2.5-72B-Instruct', name: 'Qwen2.5 72B', context: 32768, cost: '低' },
                { id: 'meta-llama/Llama-3.3-70B-Instruct', name: 'Llama 3.3 70B', context: 32768, cost: '低' }
            ],
            aliyun: [
                { id: 'qwen-max', name: '通义千问 Max', context: 32768, cost: '中' },
                { id: 'qwen-plus', name: '通义千问 Plus', context: 131072, cost: '低' },
                { id: 'qwen-turbo', name: '通义千问 Turbo', context: 131072, cost: '低' }
            ],
            azure: [
                { id: 'gpt-4o', name: 'Azure GPT-4o', context: 128000, cost: '中' },
                { id: 'gpt-4', name: 'Azure GPT-4', context: 8192, cost: '高' },
                { id: 'gpt-35-turbo', name: 'Azure GPT-3.5', context: 16384, cost: '低' }
            ],
            local: [
                { id: 'local-llm', name: '本地模型', context: 4096, cost: '免费' }
            ],
            custom: [
                { id: '__custom__', name: '自定义模型', context: 8192, cost: '未知' }
            ]
        };
    };

    proto.paramDescriptions = {
        temperature: {
            title: 'Temperature',
            desc: '控制输出的随机性。值越低，回答越确定和保守；值越高，回答越随机和有创造性。',
            range: '0.0 - 2.0',
            recommended: '0.7-1.0 用于角色扮演'
        },
        topP: {
            title: 'Top P',
            desc: '核采样概率。只从累积概率前P%的词汇中选择，控制输出的多样性。',
            range: '0.0 - 1.0',
            recommended: '0.9 是较好的起点'
        },
        maxTokens: {
            title: 'Max Tokens',
            desc: '生成内容的最大长度。一个token约等于一个汉字或半个英文单词。',
            range: '100 - 8000',
            recommended: '2000 适合一般对话'
        },
        frequencyPenalty: {
            title: 'Frequency Penalty',
            desc: '降低重复用词的概率。值越高，越不容易重复使用相同的词汇。',
            range: '-2.0 - 2.0',
            recommended: '0.0-0.5 防止重复'
        },
        presencePenalty: {
            title: 'Presence Penalty',
            desc: '降低重复主题的概率。值越高，越容易引入新的话题。',
            range: '-2.0 - 2.0',
            recommended: '0.0-0.5 增加多样性'
        }
    };

    proto.loadPresets = function() {
        // 默认预设与本地/后端预设统一由 AIPresetManager 管理
        if (window.AIPresetManager) {
            return window.AIPresetManager.getPresets();
        }
        console.warn('[AIConfigEditorData] AIPresetManager not found, returning empty presets');
        return [];
    };

    /**
     * 从后端加载预设列表并与本地合并。
     * 后端为可信数据源，同名预设以后端为准。
     * 现在委托给 AIPresetManager.refreshPresets() 统一处理。
     */
    proto.loadPresetsFromBackend = async function() {
        if (window.AIPresetManager) {
            await window.AIPresetManager.refreshPresets();
        }
    };
})();
