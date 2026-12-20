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
        return;
    }
    
    const config = (typeof aiConfigEditor.getStandardConfig === 'function')
        ? aiConfigEditor.getStandardConfig()
        : aiConfigEditor.getConfig();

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
                    temperature: parseFloat(config.generation?.temperature) || 0.7,
                    maxTokens: parseInt(config.generation?.maxTokens) || 2000,
                    topP: parseFloat(config.generation?.topP) || 0.9,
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
            temperature: parseFloat(gen.temperature) || 0.7,
            maxTokens: parseInt(gen.maxTokens) || 2000,
            topP: parseFloat(gen.topP) || 1,
            frequencyPenalty: parseFloat(gen.frequencyPenalty) || 0,
            presencePenalty: parseFloat(gen.presencePenalty) || 0
        };

        // 补充 memory / context / modules，与后端 Schema 对齐
        // DC-01 Phase 3: memory.depth / memory.coreDepth 已废弃——★AICFG-G1（R-2）已摘除
        // 这两格的静默回写（前端无输入格、每次保存重写默认 10/5、后端 0 消费）；
        // 只保留 enabled/autoSummarize（schema 未废弃）。★不回填历史数据。
        backendConfig.memory = {
            enabled: config.memory?.enabled !== undefined ? !!config.memory.enabled : true,
            autoSummarize: config.memory?.autoSummarize !== undefined ? !!config.memory.autoSummarize : true
        };
        // DC-01 Phase 3: 同步上下文配置到后端；标准格式尚未提供 UI 时，使用默认值。
        backendConfig.context = standard.context || config.context || {
            rawDialogue: { enabled: true, rounds: 3 },
            tokenBudget: 100000
        };
        // ★AICFG-G1（R-3·Lead 追加裁）：retry 回写段已摘除——config.retry?.maxAttempts/timeout
        // 是标准对象里不存在的键（恒走默认值），且 retry 全仓后端 0 消费 ⇒ 死代码回写。
        if (standard.modules) {
            backendConfig.modules = standard.modules;
        }
        // ★2c：能力开关（独立字段）随保存链下发
        if (standard.capabilities) {
            backendConfig.capabilities = standard.capabilities;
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
    } catch (e) {
        console.warn('[Settings] Failed to save AI config to backend:', e);
        showToast('AI 配置保存失败: ' + (e.message || '未知错误'), 'error');
    }
}

// 加载AI配置
function loadUserAIConfig() {
    if (!aiConfigEditor) return;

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
    document.getElementById('embDimensions').value = config.dimensions || 768;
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
        dimensions: parseInt(document.getElementById('embDimensions').value) || 768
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
                'BAAI/bge-large-zh-v1.5': 768,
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
        if (el) el.addEventListener('click', handler);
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
    if (page) {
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
