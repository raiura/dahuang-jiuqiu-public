/**
 * Settings User Module
 * 负责用户个性化设置功能
 */

// 2026-08-24 修复（既有 bug）：user-settings.html 未加载 settings-config.js（TD-2026-0725 拆分注释明说）——
// 但其定义 userPersonalSettings（let 顶层）被 settings-user.js 引用 → 恒 ReferenceError。
// 本地兜底挂 window（默认结构与 settings-config 对齐），保存/回显共用。
if (typeof window !== 'undefined') {
    window.userPersonalSettings = window.userPersonalSettings || {
        worldbook: { background: '', entries: [] },
        prompts: { prePrompt: '', background: '', postPrompt: '', exampleDialogue: '', dialogStyle: '', restrictions: '' },
        characters: []
    };
    var userPersonalSettings = window.userPersonalSettings;
}

// 2026-08-24 修复（同族既有 bug）：saveUserPersonalSettings 定义在 settings-navigation.js（:361 挂 window）——
// user-settings.html 未加载该模块 → 恒 ReferenceError；且其实现按 gameId 存存档级键（user-settings 独立页无 gameId）。
// 本地兜底：用户级键（个人提示词与用户绑定非存档）。
function saveUserPersonalSettings() {
    try {
        localStorage.setItem('user_personal_settings', JSON.stringify(window.userPersonalSettings || {}));
    } catch (e) { console.warn('[UserSettings] 本地保存失败', e); }
}

// ==================== ★AICFG-UX B0：单一真源读回 / 写回 ====================
// 2026-12-22 雷定音：服务端 resolver 为唯一权威。本页不再把 localStorage 当数据源；
// 读 = GET /user/ai-config（完整文档，含 presets），按 resolver 同序选出生效预设；
// 写 = 既写顶层（capabilities/modules 等只有顶层被读），也更新生效预设（连接/参数真源）。
let activeUserAIPreset = null;

function _unwrapUserAIDoc(resp) {
    if (!resp || typeof resp !== 'object') return null;
    if (resp.data && typeof resp.data === 'object') return resp.data;
    return resp;
}

function _inferProviderFromBaseUrl(url) {
    const u = String(url || '').toLowerCase();
    if (u.includes('deepseek')) return 'deepseek';
    if (u.includes('siliconflow')) return 'siliconflow';
    if (u.includes('openrouter')) return 'openrouter';
    if (u.includes('anthropic')) return 'anthropic';
    if (u.includes('generativelanguage') || u.includes('googleapis')) return 'google';
    if (u.includes('moonshot')) return 'moonshot';
    if (u.includes('dashscope') || u.includes('aliyun')) return 'aliyun';
    if (u.includes('openai.azure')) return 'azure';
    if (u.includes('openai')) return 'openai';
    if (u.includes('localhost') || u.includes('127.0.0.1')) return 'local';
    return u ? 'custom' : 'deepseek';
}

function _pickUserAIActivePreset(presets) {
    if (window.AIConfigStandard && typeof window.AIConfigStandard.pickEffectivePreset === 'function') {
        return window.AIConfigStandard.pickEffectivePreset(presets);
    }
    const list = Array.isArray(presets) ? presets : [];
    const keyOf = (p) => !!(p && p.apiKey);
    return list.find((p) => p && p.isDefault && keyOf(p))
        || list.find((p) => p && !p.isBuiltin && keyOf(p))
        || list.find(keyOf)
        || null;
}

/**
 * 把「后端完整文档 + 生效预设」转成 AIConfigStandard 标准形状。
 * 与服务端 resolver 同取值：预设优先（isDefault>非内置>有key）→ 顶层兜底；
 * 但 modules/capabilities 始终取顶层（resolver 也是这么返回后台链的）。
 */
function _buildStandardFromUserAIDoc(doc, preset) {
    const baseCfg = (preset && preset.config) || {};
    const modelSrc = baseCfg.model || {};
    const genSrc = baseCfg.generation || baseCfg.parameters || doc.parameters || {};
    const apiUrl = preset ? (preset.apiUrl || modelSrc.baseUrl || baseCfg.connection?.baseUrl || '') : (doc.apiUrl || '');
    const apiKey = preset ? (preset.apiKey || modelSrc.apiKey || baseCfg.connection?.apiKey || '') : (doc.apiKey || '');
    const modelName = preset
        ? (preset.modelName || modelSrc.name || modelSrc.customModelName || '')
        : (doc.model || doc.customModel || '');
    const provider = preset
        ? (preset.provider || modelSrc.provider || baseCfg.connection?.provider || _inferProviderFromBaseUrl(apiUrl))
        : _inferProviderFromBaseUrl(apiUrl);
    const generation = { ...genSrc };
    if (preset) {
        // 预设顶层的标量是 resolver/对话链实际消费的参数；以它们覆盖 config.generation 的旧值。
        if (preset.temperature !== undefined) generation.temperature = preset.temperature;
        if (preset.maxTokens !== undefined) generation.maxTokens = preset.maxTokens;
        if (preset.topP !== undefined) generation.topP = preset.topP;
        if (preset.presencePenalty !== undefined) generation.presencePenalty = preset.presencePenalty;
        if (preset.frequencyPenalty !== undefined) generation.frequencyPenalty = preset.frequencyPenalty;
    }
    const nested = {
        model: {
            ...modelSrc,
            provider,
            name: modelName,
            // 自定义模型显示名：模型名不在内置目录时 loadData 会用 customModelName 回填输入框。
            customModelName: modelSrc.customModelName || '',
            apiKey,
            baseUrl: apiUrl
        },
        generation,
        streaming: baseCfg.streaming || { enabled: true, chunkSize: 10 },
        chainOfThought: preset ? (baseCfg.chainOfThought || {}) : (doc.chainOfThought || {}),
        modules: (doc.modules && typeof doc.modules === 'object') ? doc.modules : (baseCfg.modules || undefined),
        capabilities: (doc.capabilities && typeof doc.capabilities === 'object') ? doc.capabilities : (baseCfg.capabilities || undefined)
    };
    let std;
    if (window.AIConfigStandard && typeof window.AIConfigStandard.normalize === 'function') {
        std = window.AIConfigStandard.normalize(nested);
    } else {
        std = nested;
    }
    return std;
}

// ==================== 用户个性化功能 ====================
function saveUserPrompt() {
    const prompt = {
        background: document.getElementById('userPersonalBackground')?.value,
        prePrompt: document.getElementById('userPrePrompt')?.value
    };
    
    userPersonalSettings.prompts = { ...userPersonalSettings.prompts, ...prompt };
    saveUserPersonalSettings();
    // 2026-08-24 个人提示词接线：localStorage 保留 + 同步 PUT 后端（注入 AI 链路的真实数据源）
    if (window.API && window.currentUser) {
        window.API.put('/user/settings/preferences', { prompts: prompt })
            .then(function (data) {
                if (data && data.success) {
                    showToast('个人提示词已保存', 'success');
                } else {
                    console.warn('[UserSettings] 后端保存 prompts 未确认', data);
                    showToast('已存本地，后端同步失败', 'warning');
                }
            })
            .catch(function (err) {
                console.warn('[UserSettings] 后端保存 prompts 失败:', err && err.message);
                showToast('已存本地，后端同步失败', 'warning');
            });
    } else {
        showToast('个人提示词已保存', 'success');
    }
}

async function testUserAIConnection() {
    if (typeof window === 'undefined' || !window.API) {
        showToast('API 客户端未初始化', 'error');
        return;
    }

    showToast('正在通过后端代理测试连接...');

    try {
        // ★G4b（2026-10-25）：测「当前填写」——从编辑器取表单值（model.name/baseUrl/apiKey）；
        //   apiKey 为脱敏占位 '***' 或空 ⇒ 不带 body，回落测库值（并在结果里说明）。
        //   旧实现恒发 {} ⇒ 只测库里已保存配置 ⇒ 雷填错模型名点测试仍绿灯（2026-10-25 实测踩到）。
        let testBody = {};
        let testedSaved = true;
        try {
            const cfg = (typeof aiConfigEditor !== 'undefined' && aiConfigEditor && typeof aiConfigEditor.collectData === 'function')
                ? aiConfigEditor.collectData()
                : null;
            const model = cfg && cfg.model ? cfg.model : null;
            const formKey = model && typeof model.apiKey === 'string' ? model.apiKey.trim() : '';
            const baseUrl = model && typeof model.baseUrl === 'string' ? model.baseUrl.replace(/[\u200B-\u200D\uFEFF\u3000\n\r\t]/g, '').trim() : '';
            if (formKey && formKey !== '***' && baseUrl) {
                testBody = { apiKey: formKey, apiUrl: baseUrl, model: (model.name || '').trim() };
                testedSaved = false;
            }
        } catch (e) {
            console.warn('[Settings] 取编辑器表单值失败，回落测已保存配置:', e);
        }

        const data = await window.API.post('/user/settings/ai-config/test', testBody);
        const hintSuffix = testedSaved ? '（测试的是已保存配置）' : '（测试的是当前填写）';

        // ★G4b：判**内层** data.data.success ——外层 success 仅表示请求到了后端。
        if (data.success && data.data?.success === true) {
            const responseTime = data.data?.responseTime ? ` (${data.data.responseTime}ms)` : '';
            showToast(`连接成功！API 可用${responseTime}${hintSuffix}`, 'success');
        } else {
            const err = data.data?.error || data.message || '未知错误';
            showToast('连接失败: ' + String(err).slice(0, 200) + hintSuffix, 'error');
        }
    } catch (error) {
        showToast('连接失败: ' + (error.message || '请求异常'), 'error');
    }
}

async function saveUserAIConfig() {
    if (!aiConfigEditor) {
        showToast('AI配置编辑器未初始化', 'error');
        return false;
    }
    
    const config = (typeof aiConfigEditor.getStandardConfig === 'function')
        ? aiConfigEditor.getStandardConfig()
        : aiConfigEditor.getConfig();
    // 同一个编辑器当前快照（含 chainOfThought 等标准格式不带的结构）；供本页装配与预设同步复用。
    const editorConfig = (typeof aiConfigEditor.getConfig === 'function')
        ? aiConfigEditor.getConfig()
        : config;

    userPersonalSettings.config = config;
    saveUserPersonalSettings();
    
    // 同时保存到 localStorage 作为全局默认（统一使用标准格式 v2.0）
    localStorage.setItem('galgame_ai_settings_v2', JSON.stringify(config));
    // 保留旧键兼容性，避免其他未迁移模块读取失败
    localStorage.setItem('galgame_ai_settings', JSON.stringify(config));
    
    // 尝试同步到后端（统一使用 AIConfigStandard 转换为后端可接受的扁平结构）
    try {
        const standard = window.AIConfigStandard
            ? window.AIConfigStandard.normalize(config)
            : config;
        const backendConfig = window.AIConfigStandard
            ? window.AIConfigStandard.flattenToLegacy(standard)
            : {
                apiKey: config.model?.apiKey || '',
                apiUrl: config.model?.baseUrl || '',
                model: config.model?.name || '',
                customModel: config.model?.customModelName || '',
                parameters: {
                    temperature: Number.isFinite(parseFloat(config.generation?.temperature))
                        ? parseFloat(config.generation?.temperature) : 0.7,
                    maxTokens: parseInt(config.generation?.maxTokens) || 2000,
                    topP: Number.isFinite(parseFloat(config.generation?.topP))
                        ? parseFloat(config.generation?.topP) : 0.9,
                    frequencyPenalty: parseFloat(config.generation?.frequencyPenalty) || 0,
                    presencePenalty: parseFloat(config.generation?.presencePenalty) || 0
                }
            };

        // ★AICFG-G1（TD-20261024-AICFG-G1 事1·D9 保存链丢格修复）：
        // flattenToLegacy 只产平铺键，而 PUT /user/settings/ai-config 只解构嵌套
        // parameters（routes/userSettings.js:174/:180）⇒ 生成参数五格过去半路全丢；
        // 此处按 standard.generation 补嵌套格，缺失用 schema 默认兜底
        // （与 models/userAIConfig.js:41-45 对齐：0.7/2000/1/0/0）。
        // ★flattenToLegacy 本体的平铺输出一个键未改（它另有消费方 game-user-settings.js）。
        // ★Lead 裁 a（2026-10-24）：chainOfThought 本批不写——standard 对象无 chainOfThought/cot
        //   键（CoT 唯一载体是 behavior.thinkChain；effort/showThinking 前端发不出），
        //   写 null 会清掉 applyPreset 链已落库的 CoT 格 ⇒ CoT 仍只走 applyPreset 链落库。
        const gen = standard.generation || {};
        backendConfig.parameters = {
            // ★AICFG-UX B0：0 是合法采样值，不能被 `|| 0.7` 吞掉。
            temperature: Number.isFinite(parseFloat(gen.temperature)) ? parseFloat(gen.temperature) : 0.7,
            maxTokens: parseInt(gen.maxTokens) || 2000,
            topP: Number.isFinite(parseFloat(gen.topP)) ? parseFloat(gen.topP) : 1,
            frequencyPenalty: parseFloat(gen.frequencyPenalty) || 0,
            presencePenalty: parseFloat(gen.presencePenalty) || 0
        };

        // ★AICFG-UX B0：CoT 现在真可编辑、真落库。
        //   旧 G1「保存链永不写 chainOfThought」是为了不把旧 UI 的默认 false 清掉已存 true；
        //   现在本页先从后端生效预设回填完整 CoT 再保存，并同步当前预设 config.chainOfThought
        //   （resolver/对话链对预设读的是 config.chainOfThought），因此可安全写回。
        const cot = editorConfig.chainOfThought || {};
        backendConfig.chainOfThought = {
            enabled: !!cot.enabled,
            effort: cot.effort === 'max' ? 'max' : 'high',
            showThinking: cot.showThinking !== false
        };

        // ★AICFG-UX B0（2026-12-22）：本页没有 memory / context 编辑口。
        //   旧代码每次保存都用默认 3 轮 / 100000 覆盖主窗口调好的 context（G1 时只摘了
        //   depth/coreDepth，仍留下 context 默认回写）。现在：
        //   - 不传就由后端局部更新保留原值（PUT 只解构 undefined 跳过）；
        //   - 若要恢复编辑，必须提供真回填+真控件，而不是默认值。
        //   memory.enabled/autoSummarize 同样无消费口，停止静默重写。
        // ★AICFG-G1（R-3·Lead 追加裁）：retry 回写段已摘除——config.retry?.maxAttempts/timeout
        // 是标准对象里不存在的键（恒走默认值），且 retry 全仓后端 0 消费 ⇒ 死代码回写。
        if (standard.modules) {
            backendConfig.modules = standard.modules;
        }
        // ★2c：能力开关（独立字段）随保存链下发
        if (standard.capabilities) {
            backendConfig.capabilities = standard.capabilities;
        }

        // ★AICFG-UX B0：本页编辑的是「当前生效连接」。若存在生效预设，必须同步更新它，
        //   否则只在顶层写、resolver 仍按旧预设取 → 又是「保存了但不生效」。
        //   顶层仍写（capabilities/modules 等只有顶层被 resolver 读取；同时作为兜底镜像）。
        let active = null;
        try {
            const resp = await window.API.get('/user/ai-config');
            const doc = _unwrapUserAIDoc(resp);
            active = _pickUserAIActivePreset(doc?.presets || []);
        } catch (e) {
            console.warn('[Settings] 读取当前生效预设失败，只写顶层:', e && e.message);
        }
        let nextPresetCfg = null;
        if (active) {
            // 保留预设 config 里本页不编辑的旧字段（如 context）；并用当前表单连接覆盖
            // connection 镜像，避免 toBackendPreset 优先取旧的 connection.apiKey/baseUrl 把新值盖回去。
            const prevPresetCfg = (active && active.config) || {};
            nextPresetCfg = JSON.parse(JSON.stringify(editorConfig));
            nextPresetCfg.connection = {
                ...(prevPresetCfg.connection || {}),
                provider: nextPresetCfg.model?.provider || '',
                apiKey: nextPresetCfg.model?.apiKey || '',
                baseUrl: nextPresetCfg.model?.baseUrl || ''
            };
            if (!nextPresetCfg.context && prevPresetCfg.context) {
                nextPresetCfg.context = JSON.parse(JSON.stringify(prevPresetCfg.context));
            }
        }
        if (active && nextPresetCfg && window.API && typeof window.API.post === 'function'
            && window.AIConfigPresetBridge && typeof window.AIConfigPresetBridge.toBackendPreset === 'function') {
            const backendPreset = window.AIConfigPresetBridge.toBackendPreset({
                ...active,
                config: nextPresetCfg
            });
            // ★必须带 setDefault:true：服务端 upsert 是整条替换；不带会把既有 isDefault 丢成 false
            //   （B0 E2E 实测：保存后 isDefault false，resolver 回退错误连接）。唯一写口仍由服务端重算。
            await window.API.post('/user/ai-config/presets', { preset: backendPreset, setDefault: true });
            activeUserAIPreset = { id: active.id, name: active.name };
        } else if (active && nextPresetCfg && typeof aiConfigEditor.syncPresetToBackend === 'function') {
            // 旧兼容兜底（极端环境无 API 桥）：只 upsert，不保证保持选中态
            await aiConfigEditor.syncPresetToBackend({ ...active, config: nextPresetCfg });
        }

        if (window.userSettingsService?.saveAIConfig) {
            const result = await window.userSettingsService.saveAIConfig(backendConfig);
            if (result === null) {
                throw new Error('后端同步失败，请检查登录状态或网络连接');
            }
            console.log('[Settings] AI config saved to backend');
        }
        // 通知其他页面
        if (window.DataSync) {
            window.DataSync.notify('ai_settings', { action: 'save' });
        }
        showToast('AI 配置已保存', 'success');
        return true;
    } catch (e) {
        console.warn('[Settings] Failed to save AI config to backend:', e);
        showToast('AI 配置保存失败: ' + (e.message || '未知错误'), 'error');
        return false;
    }
}

// 加载AI配置 —— ★AICFG-UX B0：先读后端（唯一真源；按 resolver 同序选生效预设），
// 网络/未登录失败时才回落旧 localStorage，避免「页面显示旧 OpenAI、实际跑 DeepSeek」。
async function loadUserAIConfig() {
    if (!aiConfigEditor) return;

    try {
        if (window.API && typeof window.API.get === 'function') {
            // 新用户首屏可能与 /user/settings 的“懒建默认档”并发 → userId 唯一键 500；
            // 短暂重试一次即可读到刚建好的档（也可避免第一次显示退回旧本地缓存）。
            let resp = null;
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    resp = await window.API.get('/user/ai-config');
                    break;
                } catch (e) {
                    if (attempt === 0) { await new Promise((r) => setTimeout(r, 300)); continue; }
                    throw e;
                }
            }
            const doc = _unwrapUserAIDoc(resp);
            if (doc && typeof doc === 'object') {
                const presets = Array.isArray(doc.presets) ? doc.presets : [];
                const active = _pickUserAIActivePreset(presets);
                const std = _buildStandardFromUserAIDoc(doc, active);
                // ★AICFG-UX B0：未配置（无有效预设、无顶层 key）时，别沿用旧 schema 默认的
                //   OpenAI/gpt-4o（老库/旧进程创建的默认档就是它）；用推荐 DeepSeek 默认作为
                //   新手起点（modules/capabilities 等其它已存字段仍保留在 std 里）。
                if (!active && !doc.apiKey && window.AIConfigStandard?.defaults) {
                    const d = window.AIConfigStandard.defaults;
                    std.connection = { ...(std.connection || {}), ...d.connection };
                    std.model = { ...(std.model || {}), name: d.model.name, provider: d.model.provider };
                }
                const editorCfg = (typeof aiConfigEditor.fromStandardConfig === 'function')
                    ? aiConfigEditor.fromStandardConfig(std)
                    : std;
                // fromStandardConfig 只映射 behavior.thinkChain（boolean）；effort/showThinking 会被默认值盖回。
                // B0 起 CoT effort 可真编辑，必须保留源值（否则 UI 显示 high、库中实为 max → 再保存改回 high）。
                const cotSrc = active ? active.config?.chainOfThought : doc.chainOfThought;
                if (cotSrc && typeof cotSrc === 'object' && editorCfg.chainOfThought) {
                    editorCfg.chainOfThought = {
                        ...editorCfg.chainOfThought,
                        ...(cotSrc.enabled !== undefined ? { enabled: !!cotSrc.enabled } : {}),
                        ...(cotSrc.effort ? { effort: cotSrc.effort } : {}),
                        ...(cotSrc.showThinking !== undefined ? { showThinking: !!cotSrc.showThinking } : {})
                    };
                }
                activeUserAIPreset = active ? { id: active.id, name: active.name } : null;
                aiConfigEditor.loadData(editorCfg);
                if (active && window.AIPresetManager && typeof window.AIPresetManager.setSelectedPresetId === 'function') {
                    try { window.AIPresetManager.setSelectedPresetId(active.id); } catch (e) {}
                }
                try {
                    const listEl = document.getElementById('ai_presetsList');
                    if (listEl && typeof aiConfigEditor.renderPresetsList === 'function') {
                        listEl.innerHTML = aiConfigEditor.renderPresetsList();
                    }
                } catch (e) {}
                console.log('[Settings] Loaded effective AI config from backend:',
                    active ? ('preset=' + active.name) : 'top-level/default');
                return;
            }
        }
    } catch (e) {
        console.warn('[Settings] 从后端读取 AI 配置失败，回落本地缓存:', e && e.message);
    }

    // 优先从标准格式 v2.0 加载
    if (window.AIConfigStandard) {
        const stdConfig = window.AIConfigStandard.loadFromStorage();
        if (stdConfig) {
            try {
                aiConfigEditor.loadData(stdConfig);
                console.log('[Settings] Loaded AI config from standard v2.0 storage');
                return;
            } catch (e) {
                console.error('[Settings] Failed to load standard AI config:', e);
            }
        }
    }

    // 回退旧格式
    const saved = localStorage.getItem('galgame_ai_settings');
    if (saved) {
        try {
            const config = JSON.parse(saved);
            aiConfigEditor.loadData(config);
            console.log('[Settings] Loaded AI config from localStorage');
        } catch (e) {
            console.error('[Settings] Failed to load AI config:', e);
        }
    } else if (userPersonalSettings?.config) {
        // 从用户设置加载
        aiConfigEditor.loadData(userPersonalSettings.config);
        console.log('[Settings] Loaded AI config from user settings');
    }
}

// ==================== 向量模型配置（Embedding）====================

function loadEmbeddingConfigUI(config) {
    if (!config) return;
    document.getElementById('embEnabled').checked = config.enabled !== false;
    document.getElementById('embProvider').value = config.provider || 'siliconflow';
    document.getElementById('embModel').value = config.model || 'BAAI/bge-large-zh-v1.5';
    document.getElementById('embApiUrl').value = config.apiUrl || 'https://api.siliconflow.cn/v1/embeddings';
    document.getElementById('embApiKey').value = config.apiKey || '';
    document.getElementById('embDimensions').value = config.dimensions || 1024;
}

function getEmbeddingConfigFromUI() {
    const modelSelect = document.getElementById('embModel');
    let model = modelSelect.value;
    if (model === 'custom') {
        model = document.getElementById('embModelCustom').value.trim();
    }
    return {
        enabled: document.getElementById('embEnabled').checked,
        provider: document.getElementById('embProvider').value,
        model: model,
        apiUrl: document.getElementById('embApiUrl').value.trim(),
        apiKey: document.getElementById('embApiKey').value.trim(),
        dimensions: parseInt(document.getElementById('embDimensions').value) || 1024
    };
}

async function saveEmbeddingConfig() {
    const config = getEmbeddingConfigFromUI();
    
    // 保存到 localStorage（前端本地）
    localStorage.setItem('galgame_embedding_config', JSON.stringify(config));
    
    // 同步到后端
    try {
        if (window.API) {
            await window.API.put('/user/settings/embedding-config', config);
            console.log('[Settings] Embedding config saved to backend');
        }
        showToast('向量模型配置已保存', 'success');
    } catch (e) {
        console.warn('[Settings] Failed to save embedding config to backend:', e);
        showToast('向量模型配置保存失败: ' + (e.message || '未知错误'), 'error');
    }
}

async function testEmbeddingConnection() {
    const resultEl = document.getElementById('embTestResult');
    resultEl.innerHTML = '<span style="color: #888;">测试中...</span>';

    // ★G4（R-4·TD-20261024-AICFG-G4）：测「填的」——当前表单值（apiKey/apiUrl/model）进 body；
    // apiKey 空或为脱敏占位 '***' ⇒ 不放进 body，空 body 回落测库值并提示。
    const form = getEmbeddingConfigFromUI();
    const formKey = (form.apiKey || '').trim();
    const useFormValues = !!(formKey && formKey !== '***' && form.apiUrl);
    const testBody = useFormValues ? { apiKey: formKey, apiUrl: form.apiUrl, model: form.model } : {};
    const fallbackHint = useFormValues ? '' : '<br><span style="font-size: 12px;">💡 未修改密钥，测试的是已保存配置</span>';

    try {
        const data = await window.API.post('/user/settings/embedding-config/test', testBody);
        if (data.success && data.data?.success) {
            resultEl.innerHTML = `<span style="color: #51cf66;">✅ 连接成功！返回向量维度：${data.data.dimensions}，耗时：${data.data.responseTime}ms${fallbackHint}</span>`;
        } else {
            const err = data.data?.error || data.message || '未知错误';
            resultEl.innerHTML = `<span style="color: #ff6b6b;">❌ 连接失败：${err}${fallbackHint}</span>`;
        }
    } catch (e) {
        resultEl.innerHTML = `<span style="color: #ff6b6b;">❌ 请求异常：${e.message}</span>`;
    }
}

// 模型选择切换
document.addEventListener('DOMContentLoaded', function() {
    const embModel = document.getElementById('embModel');
    const embModelCustom = document.getElementById('embModelCustom');
    if (embModel && embModelCustom) {
        embModel.addEventListener('change', function() {
            embModelCustom.style.display = this.value === 'custom' ? 'block' : 'none';
            // 自动填充推荐维度
            const dims = {
                'BAAI/bge-large-zh-v1.5': 1024,
                'BAAI/bge-m3': 1024,
                'text-embedding-3-small': 1536,
                'text-embedding-3-large': 3072
            };
            if (dims[this.value]) {
                document.getElementById('embDimensions').value = dims[this.value];
            }
        });
    }
    
    // 加载本地保存的 embedding 配置
    const saved = localStorage.getItem('galgame_embedding_config');
    if (saved) {
        try {
            loadEmbeddingConfigUI(JSON.parse(saved));
        } catch (e) {}
    }
});

// ==================== 语音配置（TTS·VoiceConfig·AIVOICE）====================
// key 走后端代理存储（encrypt 加密·脱敏 '***' 回显），前端不落 localStorage 明文。

function loadVoiceConfigUI(config) {
    if (!config) return;
    if (document.getElementById('voiceEnabled')) document.getElementById('voiceEnabled').checked = config.enabled !== false;
    if (document.getElementById('voiceProvider')) document.getElementById('voiceProvider').value = config.provider || 'mimo';
    if (document.getElementById('voiceModel')) document.getElementById('voiceModel').value = config.model || 'mimo-v2.5-tts';
    if (document.getElementById('voiceApiUrl')) document.getElementById('voiceApiUrl').value = config.apiUrl || 'https://api.xiaomimimo.com/v1';
    if (document.getElementById('voiceApiKey')) document.getElementById('voiceApiKey').value = config.apiKey || '';
    if (document.getElementById('voiceDefaultVoice')) document.getElementById('voiceDefaultVoice').value = config.defaultVoice || '白桦';
}

function getVoiceConfigFromUI() {
    return {
        enabled: document.getElementById('voiceEnabled')?.checked ?? false,
        provider: document.getElementById('voiceProvider')?.value || 'mimo',
        model: document.getElementById('voiceModel')?.value || 'mimo-v2.5-tts',
        apiUrl: document.getElementById('voiceApiUrl')?.value.trim() || 'https://api.xiaomimimo.com/v1',
        // apiKey 填 '***' 表示未修改（后端保留数据库原值）；传明文则后端加密存储
        apiKey: document.getElementById('voiceApiKey')?.value.trim() || '',
        defaultVoice: document.getElementById('voiceDefaultVoice')?.value || '白桦'
    };
}

async function saveVoiceConfig() {
    const config = getVoiceConfigFromUI();
    try {
        if (!window.API) {
            showToast('API 客户端未初始化', 'error');
            return;
        }
        // 后端 encrypt 存 key，脱敏返回；前端不明文落 localStorage
        const data = await window.API.put('/user/settings/voice-config', config);
        console.log('[Settings] Voice config saved to backend', data);
        // 回填脱敏后的 key 占位
        if (document.getElementById('voiceApiKey')) document.getElementById('voiceApiKey').value = data?.data?.apiKey || '***';
        showToast('语音配置已保存', 'success');
    } catch (e) {
        console.warn('[Settings] Failed to save voice config to backend:', e);
        showToast('语音配置保存失败: ' + (e.message || '未知错误'), 'error');
    }
}

async function testVoiceConnection() {
    const resultEl = document.getElementById('voiceTestResult');
    if (resultEl) resultEl.innerHTML = '<span style="color: #888;">测试中...</span>';
    try {
        if (!window.API) {
            if (resultEl) resultEl.innerHTML = '<span style="color: #ff6b6b;">API 客户端未初始化</span>';
            return;
        }
        // ★G4（R-4·TD-20261024-AICFG-G4）：测「填的」——当前表单值（apiKey/apiUrl/model/defaultVoice）进 body；
        // apiKey 空或为脱敏占位 '***'（保存后回填的掩码）⇒ 不放进 body，空 body 回落测库值（resolver 含 env 兜底）并提示。
        const form = getVoiceConfigFromUI();
        const formKey = (form.apiKey || '').trim();
        const useFormValues = !!(formKey && formKey !== '***' && form.apiUrl);
        const testBody = useFormValues
            ? { apiKey: formKey, apiUrl: form.apiUrl, model: form.model, defaultVoice: form.defaultVoice }
            : {};
        const fallbackHint = useFormValues ? '' : '<br><span style="font-size: 12px;">💡 未修改密钥，测试的是已保存配置</span>';
        const data = await window.API.post('/user/settings/voice-config/test', testBody);
        if (data.success && data.data?.success) {
            const ms = data.data?.responseTime ? `，耗时：${data.data.responseTime}ms` : '';
            if (resultEl) resultEl.innerHTML = `<span style="color: #51cf66;">✅ 语音连接成功！返回 ${data.data.byteLength || '?'} 字节音频${ms}${fallbackHint}</span>`;
        } else {
            const err = data.data?.error || data.message || '未知错误';
            if (resultEl) resultEl.innerHTML = `<span style="color: #ff6b6b;">❌ 连接失败：${err}${fallbackHint}</span>`;
        }
    } catch (e) {
        if (resultEl) resultEl.innerHTML = `<span style="color: #ff6b6b;">❌ 请求异常：${e.message}</span>`;
    }
}

function logout() {
    localStorage.removeItem('galgame_token');
    localStorage.removeItem('galgame_user');
    window.location.href = 'login.html';
}

function getUserRoleLabel(user) {
    if (!user) return '';
    return (user.isAdmin === true || user.role === 'admin') ? '管理员' : '用户';
}

// ==================== 用户设置页初始化 ====================
function initUserSettingsPage() {
    if (typeof document === 'undefined') return;

    const usernameEl = document.getElementById('userSettingsUsername');
    const roleEl = document.getElementById('userSettingsRole');
    const bgEl = document.getElementById('userPersonalBackground');
    const preEl = document.getElementById('userPrePrompt');

    if (usernameEl) {
        usernameEl.value = (window.currentUser && window.currentUser.username) || '';
    }
    if (roleEl) {
        roleEl.value = getUserRoleLabel(window.currentUser);
    }
    if (bgEl) {
        bgEl.value = (window.userPersonalSettings && window.userPersonalSettings.prompts && window.userPersonalSettings.prompts.background) || '';
    }
    if (preEl) {
        preEl.value = (window.userPersonalSettings && window.userPersonalSettings.prompts && window.userPersonalSettings.prompts.prePrompt) || '';
    }
    // 2026-08-24 后端回填：保存已同步 PUT /user/settings/preferences——加载时 GET 拉取 prompts 回填（后端=权威源）
    if (window.API && window.currentUser) {
        window.API.get('/user/settings')
            .then(function (data) {
                var prompts = data && data.data && data.data.prompts;
                if (prompts) {
                    if (bgEl && typeof prompts.background === 'string') bgEl.value = prompts.background;
                    if (preEl && typeof prompts.prePrompt === 'string') preEl.value = prompts.prePrompt;
                }
                // AIVOICE：回填语音配置（key 服务端持有·脱敏 '***'）
                var vc = data && data.data && data.data.voiceConfig;
                if (vc && typeof loadVoiceConfigUI === 'function') {
                    loadVoiceConfigUI(vc);
                }
            })
            .catch(function (err) { console.warn('[UserSettings] 拉取个人提示词失败:', err && err.message); });
    }
}

// ==================== 用户操作按钮绑定 ====================
function bindUserActionButtons() {
    if (typeof document === 'undefined') return;

    const bind = function (selector, handler) {
        const el = document.querySelector(selector);
        if (!el || el.__userSettingsBound) return;
        el.__userSettingsBound = true;
        el.addEventListener('click', handler);
    };

    bind('[data-action="logout"]', logout);
    bind('[data-action="saveUserAIConfig"]', saveUserAIConfig);
    bind('[data-action="testEmbeddingConnection"]', testEmbeddingConnection);
    bind('[data-action="saveEmbeddingConfig"]', saveEmbeddingConfig);
    bind('[data-action="testVoiceConnection"]', testVoiceConnection);
    bind('[data-action="saveVoiceConfig"]', saveVoiceConfig);

    // TD-2026-0725: 用户设置已拆分至 user-settings.html
    // 事件委托挂在 .user-settings-page 容器上（兼容新旧页面）
    const page = document.querySelector('.user-settings-page') || document.getElementById('page-user-settings');
    if (page && !page.__userSettingsActionsBound) {
        page.__userSettingsActionsBound = true;
        page.addEventListener('click', function (e) {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;
            const action = btn.dataset.action;
            if (action === 'saveUserPrompt' && typeof saveUserPrompt === 'function') {
                e.preventDefault();
                saveUserPrompt();
            } else if (action === 'testUserAIConnection' && typeof testUserAIConnection === 'function') {
                e.preventDefault();
                testUserAIConnection();
            }
        });
    }
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindUserActionButtons);
    } else {
        bindUserActionButtons();
    }
}

// ==================== 导出到全局 ====================
if (typeof window !== 'undefined') {
    window.saveUserPrompt = saveUserPrompt;
    window.testUserAIConnection = testUserAIConnection;
    window.saveUserAIConfig = saveUserAIConfig;
    window.loadUserAIConfig = loadUserAIConfig;
    window.saveEmbeddingConfig = saveEmbeddingConfig;
    window.testEmbeddingConnection = testEmbeddingConnection;
    window.loadEmbeddingConfigUI = loadEmbeddingConfigUI;
    window.saveVoiceConfig = saveVoiceConfig;
    window.testVoiceConnection = testVoiceConnection;
    window.loadVoiceConfigUI = loadVoiceConfigUI;
    window.logout = logout;
    window.initUserSettingsPage = initUserSettingsPage;
}
