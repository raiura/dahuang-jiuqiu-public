/**
 * AIConfigEditor 预设管理扩展
 * 负责预设列表渲染、应用、保存、更新、删除以及与后端同步。
 * 数据层统一委托给 window.AIPresetManager。
 */

(function() {
    'use strict';

    if (typeof window === 'undefined' || !window.AIConfigEditor) {
        console.warn('[AIConfigEditorPresets] AIConfigEditor class not found');
        return;
    }

    const proto = window.AIConfigEditor.prototype;

    function getPM() {
        return window.AIPresetManager;
    }

    /**
     * 预设（编辑器 shape）→ 后端 POST /user/ai-config/presets 的 preset 形状。
     * ★G3（TD-20261025-AICFG-G3）：从 syncPresetToBackend 内联装配原样提出（逐键不变），
     *   供「保存/更新预设」与「应用预设的选中态落库」两处共用（一处映射，不复制第二份）。
     *   ★本函数**不得**带 isDefault：isDefault 的唯一写口在服务端（POST 的 setDefault 参数）。
     *   ★扁平字段兜底（preset.apiKey/apiUrl/modelName…）：refreshPresets 从后端取回的档是扁平形状，
     *     config 可能为空——没有兜底会把 apiKey 用 '' 覆盖掉真实密钥。
     */
    function toBackendPreset(preset) {
        const conn = preset.config?.connection || {};
        const model = preset.config?.model || {};
        const gen = preset.config?.generation || {};
        const stream = preset.config?.streaming || {};
        const cot = preset.config?.chainOfThought || {};

        return {
            id: preset.id,
            name: preset.name,
            description: preset.description || '',
            provider: model.provider || conn.provider || preset.provider || '',
            modelName: model.name || preset.modelName || '',
            apiKey: conn.apiKey || model.apiKey || preset.apiKey || '',
            apiUrl: conn.baseUrl || model.baseUrl || preset.apiUrl || '',
            temperature: parseFloat(gen.temperature) || parseFloat(preset.temperature) || 0.7,
            topP: parseFloat(gen.topP) || parseFloat(preset.topP) || 0.9,
            maxTokens: parseInt(gen.maxTokens) || parseInt(preset.maxTokens) || 2000,
            presencePenalty: parseFloat(gen.presencePenalty) || parseFloat(preset.presencePenalty) || 0,
            streaming: stream.enabled !== undefined ? !!stream.enabled : true,
            thinkChain: cot.enabled !== undefined ? !!cot.enabled : false,
            jsonMode: false,
            systemPrompt: '',
            config: preset.config || null
        };
    }

    /** 深拷贝（preset/config 都是可 JSON 化的纯数据） */
    function cloneJson(value) {
        return value ? JSON.parse(JSON.stringify(value)) : value;
    }

    /** 取某预设自带的 apiKey（后端库内档在顶层；本地/模板档可能落在 config 里） */
    function presetApiKeyOf(preset) {
        if (!preset) return '';
        const cfg = preset.config || {};
        return preset.apiKey
            || (cfg.connection && cfg.connection.apiKey)
            || (cfg.model && cfg.model.apiKey)
            || '';
    }

    /** 数字优先序：`pickNumber(默认值, 候选1, 候选2, …)`——首个能解析的值胜出（空串/NaN 视为未给） */
    function pickNumber() {
        const fallback = arguments[0];
        for (let i = 1; i < arguments.length; i++) {
            const n = parseFloat(arguments[i]);
            if (!Number.isNaN(n)) return n;
        }
        return fallback;
    }
    function pickInt() {
        const fallback = arguments[0];
        for (let i = 1; i < arguments.length; i++) {
            const n = parseInt(arguments[i], 10);
            if (!Number.isNaN(n)) return n;
        }
        return fallback;
    }

    /**
     * ★G3b（TD-20261025-AICFG-G3b · 事2）：取「当前生效预设」候选（**只认后端库内档**）。
     * 优先级与 resolver ② **逐级同序**：②a isDefault（且有 key）＞ ②b 非内置（且有 key）＞ ②c 任意有 key。
     * 数据源优先**真读** GET /user/ai-config/presets（与弹层下拉同源）；请求失败/未登录时回落本地镜像
     * （AIPresetManager 本地档里含上一次 refresh 落下的后端档）；仍无 ⇒ null（走路径 B）。
     * ★内置模板本身不是库内记录、也永不带 key ⇒ 它永远不是"当前生效预设"。
     */
    async function fetchEffectivePresetCandidate() {
        let list = null;
        if (window.API) {
            try {
                const resp = await window.API.get('/user/ai-config/presets');
                const data = (resp && resp.data !== undefined) ? resp.data : resp;
                if (Array.isArray(data)) list = data;
            } catch (e) {
                console.warn('[AIConfigEditor] 读取后端预设失败（回落本地镜像）:', e);
            }
        }
        if (!list) {
            const pm = getPM();
            list = pm ? pm.getPresets().filter(p => !p.isBuiltin) : [];
        }
        return list.find(p => p.isDefault && presetApiKeyOf(p))
            || list.find(p => !p.isBuiltin && presetApiKeyOf(p))
            || list.find(p => presetApiKeyOf(p))
            || null;
    }

    /** 读「编辑器当前填的 apiKey」：以 DOM 为准（用户可能刚输入还没触发 change），缺失再读 this.config */
    function readEditorApiKey(editor) {
        let raw = '';
        const el = (typeof document !== 'undefined') ? document.getElementById('ai_apiKey') : null;
        if (el && typeof el.value === 'string') raw = el.value;
        else if (editor && editor.config && editor.config.model) raw = editor.config.model.apiKey || '';
        return (editor && typeof editor.sanitizeApiKey === 'function')
            ? editor.sanitizeApiKey(raw)
            : String(raw || '').trim();
    }

    /** 应用成功后：真读后端刷新本地预设镜像 + 重绘列表 + 记住当前选中项（失败不阻塞） */
    async function refreshPresetsAfterApply(editor, selectedId) {
        try {
            if (typeof editor.loadPresetsFromBackend === 'function') {
                await editor.loadPresetsFromBackend();
            }
        } catch (e) {
            console.warn('[AIConfigEditor] 应用后刷新预设列表失败（不阻塞）:', e);
        }
        const pm = getPM();
        if (pm && selectedId) pm.setSelectedPresetId(selectedId);
        const listEl = (typeof document !== 'undefined') ? document.getElementById('ai_presetsList') : null;
        if (listEl && typeof editor.renderPresetsList === 'function') {
            listEl.innerHTML = editor.renderPresetsList();
        }
    }

    /**
     * ★G3b 事2 路径 A：把内置模板参数**合并进当前生效预设**（保留基底 id/name/apiKey）。
     * ★AICFG-UX B0（2026-12-22 雷定音）：内置模板是「风格/参数模板」，**不得改连接三键**。
     *   旧写法把模板的 `model.name` / `connection.baseUrl` 合并进基底 ⇒ DeepSeek 预设被
     *   「创意模式」改成 `model=gpt-4` + DeepSeek URL 的错配（库中实际发生）。
     *   现在合并面仅：generation 参数 · chainOfThought · context · modules；model/connection/
     *   provider/apiUrl 一律保留基底。用户「应用」只换风格参数，不换模型/地址/密钥、不多造一条。
     * ★必须**扁平字段与 config 双写同源**：resolver ②a 真吃的是扁平 `modelName/apiUrl/apiKey`，
     *   而 CoT/context/modules 的载体是 `config.*`（`aiConfigResolver.js`:284/:286/:288）——只写一边就是新错位。
     */
    function buildMergedPreset(base, template) {
        const baseDoc = base || {};
        const tplCfg = cloneJson(template.config || {}) || {};
        const baseCfg = cloneJson(baseDoc.config || {}) || {};
        const tplGen = tplCfg.generation || tplCfg.parameters || {};

        const mergedCfg = {
            ...baseCfg,
            // ★AICFG-UX B0：连接（model/provider/baseUrl/apiKey）只认基底，模板只供风格参数。
            model: { ...(baseCfg.model || {}) },
            connection: { ...(baseCfg.connection || {}) },
            generation: { ...(baseCfg.generation || {}), ...tplGen }
        };
        if (tplCfg.chainOfThought) mergedCfg.chainOfThought = { ...(baseCfg.chainOfThought || {}), ...tplCfg.chainOfThought };
        if (tplCfg.context) mergedCfg.context = cloneJson(tplCfg.context);
        if (tplCfg.modules) mergedCfg.modules = cloneJson(tplCfg.modules);

        const baseRest = { ...baseDoc };   // 基底整档（含 description/provider/streaming/thinkChain 等）
        delete baseRest._id;               // 子文档 _id 不回传（避免"替换已有条目"时夹带旧 _id）
        const gen = mergedCfg.generation || {};
        const streaming = (mergedCfg.streaming && mergedCfg.streaming.enabled !== undefined)
            ? !!mergedCfg.streaming.enabled
            : (baseDoc.streaming !== undefined ? !!baseDoc.streaming : true);
        const thinkChain = (mergedCfg.chainOfThought && mergedCfg.chainOfThought.enabled !== undefined)
            ? !!mergedCfg.chainOfThought.enabled
            : (baseDoc.thinkChain !== undefined ? !!baseDoc.thinkChain : false);

        return {
            ...baseRest,
            provider: baseDoc.provider || mergedCfg.model.provider || mergedCfg.connection.provider || '',
            modelName: baseDoc.modelName || mergedCfg.model.name || baseDoc.model || '',
            apiUrl: baseDoc.apiUrl || mergedCfg.connection.baseUrl || mergedCfg.model.baseUrl || '',
            apiKey: presetApiKeyOf(baseDoc),   // ★保留基底 apiKey（明文入 body，服务端加密入库）
            temperature: pickNumber(0.7, gen.temperature, baseDoc.temperature),
            topP: pickNumber(0.9, gen.topP, baseDoc.topP),
            maxTokens: pickInt(2000, gen.maxTokens, baseDoc.maxTokens),
            presencePenalty: pickNumber(0, gen.presencePenalty, baseDoc.presencePenalty),
            streaming: streaming,
            thinkChain: thinkChain,
            config: mergedCfg
        };
    }

    /**
     * ★G3b 事2 路径 B：以模板 config + 编辑器当前 apiKey **新建**预设（name = 「模板：<名>」）。
     * 调用方保证 apiKey 非空——无 key 时**不许**走本函数（否则正好造出「无 apiKey 的 isDefault 假档」）。
     * ★AICFG-UX B0：若编辑器当前有完整的连接（provider + model），新预设的连接取「当前表单」，
     *   模板只提供风格参数；避免新用户只填了 DeepSeek Key 却被模板带去 OpenAI/gpt-4。
     *   （旧调用/测试没有 connectionCfg 时，仍按模板连接向后兼容。）
     */
    function buildPresetFromTemplate(template, apiKey, connectionCfg) {
        const tplCfg = cloneJson(template.config || {}) || {};
        const tplModel = tplCfg.model || {};
        const tplConn = tplCfg.connection || {};
        const tplGen = tplCfg.generation || tplCfg.parameters || {};
        const curModel = (connectionCfg && connectionCfg.model) || {};
        const useCurrent = !!(curModel.provider && (curModel.name || curModel.customModelName));
        const provider = useCurrent ? curModel.provider : (tplModel.provider || tplConn.provider || '');
        const modelName = useCurrent ? (curModel.name || curModel.customModelName) : (tplModel.name || '');
        const baseUrl = useCurrent
            ? (curModel.baseUrl || connectionCfg.connection?.baseUrl || '')
            : (tplConn.baseUrl || tplModel.baseUrl || '');
        const mergedCfg = {
            ...tplCfg,
            model: useCurrent
                ? { ...tplModel, ...curModel, provider, name: modelName }
                : { ...tplModel },
            connection: useCurrent
                ? { ...tplConn, provider, baseUrl }
                : { ...tplConn }
        };
        return {
            id: 'preset_' + Date.now(),
            name: '模板：' + template.name,
            description: template.description || `由内置模板「${template.name}」创建`,
            provider,
            modelName,
            apiKey: apiKey,
            apiUrl: baseUrl,
            temperature: pickNumber(0.7, tplGen.temperature),
            topP: pickNumber(0.9, tplGen.topP),
            maxTokens: pickInt(2000, tplGen.maxTokens),
            presencePenalty: pickNumber(0, tplGen.presencePenalty),
            streaming: (tplCfg.streaming && tplCfg.streaming.enabled !== undefined) ? !!tplCfg.streaming.enabled : true,
            thinkChain: (tplCfg.chainOfThought && tplCfg.chainOfThought.enabled !== undefined) ? !!tplCfg.chainOfThought.enabled : false,
            jsonMode: false,
            systemPrompt: '',
            config: mergedCfg,
            isBuiltin: false
        };
    }

    proto.renderPresetsList = function() {
        const pm = getPM();
        const presets = pm ? pm.getPresets() : [];
        const selectedId = pm ? pm.getSelectedPresetId() : null;
        return presets.map(preset => `
            <div class="preset-item ${preset.isDefault ? 'default' : ''} ${preset.isBuiltin ? 'builtin' : ''} ${preset.id === selectedId ? 'selected' : ''}"
                 data-preset="${preset.id}">
                <div class="preset-info">
                    <div class="preset-name">${preset.name}</div>
                    <div class="preset-desc">${preset.description || ''}</div>
                </div>
                <div class="preset-actions">
                    <button class="btn-text" data-ai-action="applyPreset" data-ai-preset-id="${preset.id}">应用</button>
                    ${!preset.isBuiltin ? `
                        <button class="btn-text" data-ai-action="renamePreset" data-ai-preset-id="${preset.id}" title="改名">改名</button>
                        <button class="btn-icon" data-ai-action="updatePreset" data-ai-preset-id="${preset.id}" title="更新">🔄</button>
                        <button class="btn-icon" data-ai-action="deletePreset" data-ai-preset-id="${preset.id}" title="删除">🗑</button>
                    ` : ''}
                </div>
            </div>
        `).join('');
    };

    proto.selectPreset = function(presetId) {
        const pm = getPM();
        if (!pm) return;
        pm.setSelectedPresetId(presetId);
        document.getElementById('ai_presetsList').innerHTML = this.renderPresetsList();

        const preset = pm.getPresets().find(p => p.id === presetId);
        if (preset) {
            showToast(`已选中预设: ${preset.name}`, 'info');
        }
    };

    proto.applyPreset = async function(presetId) {
        const pm = getPM();
        if (!pm) return;
        const preset = pm.getPresets().find(p => p.id === presetId);
        if (!preset) {
            console.warn('[AIConfigEditor] Preset not found:', presetId);
            return;
        }

        // ★G3b（TD-20261025-AICFG-G3b · 事2）：内置模板「应用」从「只写顶层」改为「合并/新建 + setDefault」。
        //   病（P3 反核 §H-2 复现）：G5 换位（预设为准）后，内置模板只写顶层 ⇒ 库里只要有带 key 的预设，
        //   顶层改动就被压住 ⇒ 用户点了「应用」、toast 说已同步、实际连接没变。
        //   两个判定必须在 loadData **之前**取：
        //     ① loadData(模板 config) 会把 key 输入框刷成模板值（内置模板无 key ⇒ 空），
        //        之后再读 this.config.model.apiKey 拿到的是"模板值"而不是"用户刚填的 key"；
        //     ② builtinBase 只认后端库内档（内置模板本身不是库内记录 ⇒ 永不是"当前生效预设"）。
        const editorApiKey = readEditorApiKey(this);
        const builtinBase = preset.isBuiltin ? await fetchEffectivePresetCandidate() : null;
        // ★路径 B 无 key：拒绝写库（不 POST、不写顶层、不造"无 apiKey 的 isDefault 假档"），
        //   只把模板载入编辑器让用户先填 key（toast 说实情）。
        if (preset.isBuiltin && !builtinBase && !editorApiKey) {
            try { this.loadData(preset.config); } catch (e) { /* 预览失败不阻塞提示 */ }
            pm.setSelectedPresetId(presetId);
            showToast('请先填写 API Key 再应用此模板', 'error');
            return;
        }

        // FIX: 移除 confirm() 弹窗——它在自动化环境中默认返回 false，且用户点击"应用"已表明意图
        // 改为 Toast 提示，体验更流畅
        try {
            this.loadData(preset.config);
            pm.setSelectedPresetId(presetId);
            // 2026-08-12 根治（QMZ-20260812-003）：应用预设不仅写 localStorage 选中，
            // 同时同步到后端顶层配置（PUT /user/settings/ai-config）——主窗口 buildAISettings
            // 读后端顶层 /user/ai-config，不依赖浏览器 localStorage 与缓存版本，切换即刻全局生效。
            // ★AICFG-UX B0：内置模板是风格模板，只更新「当前生效预设」（下面的 G3b 分支）。
            //   不再把模板里的旧 model/apiUrl 镜像写进顶层（那正是 DeepSeek 错配/顶层被清空的来源）。
            //   非内置用户预设仍按旧路径写顶层（其连接来自用户自己的选择）。
            if (!preset.isBuiltin && window.userSettingsService && typeof window.userSettingsService.saveAIConfig === 'function') {
                const conn = preset.config?.connection || {};
                const model = preset.config?.model || {};
                const gen = preset.config?.generation || {};
                const params = preset.config?.parameters || {};
                await window.userSettingsService.saveAIConfig({
                    model: model.name || preset.modelName || '',
                    apiUrl: conn.baseUrl || model.baseUrl || preset.apiUrl || '',
                    parameters: {
                        temperature: parseFloat(gen.temperature) || parseFloat(params.temperature) || 0.7,
                        maxTokens: parseInt(gen.maxTokens) || parseInt(params.maxTokens) || 2000,
                        topP: parseFloat(gen.topP) || parseFloat(params.topP) || 0.9,
                        frequencyPenalty: parseFloat(gen.frequencyPenalty) || parseFloat(params.frequencyPenalty) || 0,
                        presencePenalty: parseFloat(gen.presencePenalty) || parseFloat(params.presencePenalty) || 0
                    },
                    context: preset.config?.context || undefined,
                    modules: preset.config?.modules || undefined,
                    // QMZ-20260813-007：思维链配置透传到后端——enabled/effort 用官方值（high/max），
                    // 后端 callAIAPI 原样透传 reasoning_effort/thinking，不做本地映射。
                    chainOfThought: preset.config?.chainOfThought || undefined,
                    // undefined 或缺省 = 后端保留原密钥（userSettings.js:143 只在显式传值时才更新）
                    apiKey: conn.apiKey || model.apiKey || preset.apiKey || undefined
                });
            }

            // ★G3b 事2：内置模板 = 路径 A 合并进「当前生效预设」/ 路径 B 新建「模板：X」，并 setDefault:true。
            //   ★失败不阻塞：应用本身已完成；落库失败只登记，toast 说实情（**不再说"已同步"**）。
            if (preset.isBuiltin) {
                const targetPreset = builtinBase
                    ? buildMergedPreset(builtinBase, preset)                  // 路径 A（有生效预设）
                    : buildPresetFromTemplate(preset, editorApiKey, this.config); // 路径 B（无生效预设·有 key；连接取当前表单）
                let synced = false;
                if (window.API) {
                    try {
                        await window.API.post('/user/ai-config/presets', {
                            preset: targetPreset,
                            setDefault: true
                        });
                        synced = true;
                    } catch (e) {
                        console.warn('[AIConfigEditor] 选中态落库失败（不阻塞应用）:', e);
                    }
                }
                await refreshPresetsAfterApply(this, targetPreset.id);
                // ★AICFG-UX B0：上面 `loadData(preset.config)` 曾把模板的旧 model 载入表单；
                //   实际保存/生效的是保留基底连接的 targetPreset。回填它，避免「表单显示 gpt-4、
                //   实际仍是 DeepSeek」的新错位（也是再次点保存时复发的入口）。
                if (targetPreset && targetPreset.config) {
                    try { this.loadData(targetPreset.config); } catch (e) { /* 预览失败不阻塞提示 */ }
                }
                showToast(synced
                    ? `已应用模板「${preset.name}」（已启用）`
                    : `已应用模板「${preset.name}」，但启用状态未能写入服务器（实际生效可能未变）`,
                    synced ? 'success' : 'error');
            } else {
                // ★G3（TD-20261025-AICFG-G3 · 事2 / D6 · Lead 裁「显式启用」语义为准）：
                //   「应用」= 用户**明确要它生效** ⇒ 补调既有 POST /user/ai-config/presets 带 setDefault:true，
                //   把"用户在用的预设"落库成 isDefault（唯一性由**服务端**重算，前端永不写 isDefault）。
                //   ★失败不阻塞：应用本身已完成，落库失败只登记（下次应用/切预设会再写）。
                let synced = false;
                if (window.API) {
                    try {
                        await window.API.post('/user/ai-config/presets', {
                            preset: toBackendPreset(preset),
                            setDefault: true
                        });
                        synced = true;
                    } catch (e) {
                        console.warn('[AIConfigEditor] 选中态落库失败（不阻塞应用）:', e);
                    }
                }
                showToast(window.API
                    ? (synced ? `已应用预设「${preset.name}」（已启用）` : `已应用预设「${preset.name}」，但启用状态未能写入服务器`)
                    : `已应用预设「${preset.name}」`,
                    synced ? 'success' : (window.API ? 'error' : 'success'));
            }
        } catch (err) {
            console.error('[AIConfigEditor] applyPreset failed:', err);
            showToast('应用预设失败: ' + err.message, 'error');
        }
    };

    proto.saveCurrentAsPreset = function() {
        const pm = getPM();
        if (!pm) return;
        const selectedId = pm.getSelectedPresetId();
        if (selectedId) {
            const selectedPreset = pm.getPresets().find(p => p.id === selectedId);
            if (selectedPreset && !selectedPreset.isBuiltin) {
                if (confirm(`当前选中了预设「${selectedPreset.name}」，是否直接更新它？

如果想创建新预设，请点击取消。`)) {
                    this.updatePreset(selectedId);
                    return;
                }
            }
        }

        document.getElementById('ai_presetModal').style.display = 'flex';
    };

    proto.openNewPresetModal = function() {
        const modal = document.getElementById('ai_presetModal');
        if (!modal) return;
        const nameInput = document.getElementById('ai_presetName');
        const descInput = document.getElementById('ai_presetDesc');
        if (nameInput) nameInput.value = '';
        if (descInput) descInput.value = '';
        modal.style.display = 'flex';
    };

    proto.renamePreset = async function(presetId) {
        const pm = getPM();
        if (!pm) return;
        const preset = pm.getPresets().find(p => p.id === presetId);
        if (!preset) return;

        if (preset.isBuiltin) {
            showToast('内置风格模板不能改名', 'error');
            return;
        }

        const input = window.prompt(`为预设「${preset.name}」输入新名称`, preset.name);
        if (input === null) return;
        const newName = String(input).trim();
        if (!newName) {
            showToast('预设名称不能为空', 'error');
            return;
        }

        const duplicated = pm.getPresets().find(p => p.id !== preset.id && p.name === newName);
        if (duplicated) {
            showToast(`已存在同名预设「${newName}」，请换一个名称`, 'error');
            return;
        }
        if (newName === preset.name) return;

        const updated = { ...preset, name: newName };
        const backendPreset = toBackendPreset(updated);
        if (preset.jsonMode !== undefined) backendPreset.jsonMode = preset.jsonMode;
        if (preset.systemPrompt !== undefined) backendPreset.systemPrompt = preset.systemPrompt;
        if (!backendPreset.apiKey) backendPreset.apiKey = presetApiKeyOf(preset);

        if (window.API) {
            try {
                const payload = { preset: backendPreset };
                if (preset.isDefault === true) payload.setDefault = true;
                await window.API.post('/user/ai-config/presets', payload);
            } catch (e) {
                console.warn('[AIConfigEditor] 预设改名同步后端失败:', e);
                showToast('改名失败：' + ((e && e.message) || '后端同步失败'), 'error');
                return;
            }
        }

        pm.savePreset(updated);
        try {
            if (typeof this.loadPresetsFromBackend === 'function') await this.loadPresetsFromBackend();
        } catch (e) {
            console.warn('[AIConfigEditor] 改名后刷新预设列表失败（不阻塞）:', e);
        }
        const listEl = document.getElementById('ai_presetsList');
        if (listEl) listEl.innerHTML = this.renderPresetsList();
        showToast(`预设已改名为「${newName}」`, 'success');
    };

    proto.closePresetModal = function() {
        document.getElementById('ai_presetModal').style.display = 'none';
        document.getElementById('ai_presetName').value = '';
        document.getElementById('ai_presetDesc').value = '';
    };

    proto.confirmSavePreset = function() {
        const pm = getPM();
        if (!pm) return;

        const name = document.getElementById('ai_presetName').value.trim();
        const desc = document.getElementById('ai_presetDesc').value.trim();

        if (!name) {
            showToast('请输入预设名称', 'error');
            return;
        }

        const existingPreset = pm.getPresets().find(p => p.name === name && !p.isBuiltin);
        let targetPreset = null;
        if (existingPreset) {
            if (confirm(`预设「${name}」已存在，是否要更新它？`)) {
                targetPreset = {
                    ...existingPreset,
                    config: JSON.parse(JSON.stringify(this.config)),
                    description: desc || existingPreset.description
                };
                pm.savePreset(targetPreset);
                this.syncPresetToBackend(targetPreset);
                this.closePresetModal();
                showToast(`预设「${name}」已更新`, 'success');
                return;
            }
        }

        targetPreset = {
            id: 'preset_' + Date.now(),
            name: name,
            description: desc || '用户自定义预设',
            config: JSON.parse(JSON.stringify(this.config)),
            isDefault: false,
            isBuiltin: false
        };

        pm.savePreset(targetPreset);
        pm.setSelectedPresetId(targetPreset.id);
        this.syncPresetToBackend(targetPreset);
        document.getElementById('ai_presetsList').innerHTML = this.renderPresetsList();

        this.closePresetModal();
        showToast('预设已保存', 'success');
    };

    proto.deletePreset = function(presetId) {
        const pm = getPM();
        if (!pm) return;
        if (!confirm('确定要删除这个预设吗？')) return;

        pm.deletePreset(presetId);

        try {
            if (window.API) {
                window.API.delete(`/user/ai-config/presets/${presetId}`).catch(e => {
                    console.warn('[AIConfigEditor] Failed to delete preset from backend:', e);
                });
            }
        } catch (e) {
            console.warn('[AIConfigEditor] Failed to sync preset deletion:', e);
        }

        document.getElementById('ai_presetsList').innerHTML = this.renderPresetsList();
        showToast('预设已删除', 'success');
    };

    proto.updatePreset = function(presetId) {
        const pm = getPM();
        if (!pm) return;
        const preset = pm.getPresets().find(p => p.id === presetId);
        if (!preset) return;

        if (preset.isBuiltin) {
            showToast('内置预设不能修改，请先"应用"后再"保存当前"创建新预设', 'error');
            return;
        }

        if (confirm(`确定要更新预设「${preset.name}」为当前配置吗？`)) {
            const updated = {
                ...preset,
                config: JSON.parse(JSON.stringify(this.config))
            };
            pm.savePreset(updated);
            this.syncPresetToBackend(updated);
            showToast(`预设「${preset.name}」已更新`, 'success');
        }
    };

    proto.savePresetsToStorage = function() {
        const pm = getPM();
        if (!pm) return;
        const userPresets = pm.getPresets().filter(p => !p.isBuiltin);
        userPresets.forEach(p => pm.savePreset(p));
    };

    proto.syncPresetToBackend = async function(preset) {
        try {
            if (!window.API) return;

            // ★G3：装配逻辑统一到 toBackendPreset（与「应用预设的选中态落库」共用一处映射）；
            //   本口**只 upsert、不带 isDefault**——isDefault 唯一写口 = 服务端 setDefault 参数。
            const backendPreset = toBackendPreset(preset);

            await window.API.post('/user/ai-config/presets', { preset: backendPreset });
            console.log('[AIConfigEditor] Preset synced to backend:', preset.name);
        } catch (e) {
            console.warn('[AIConfigEditor] Failed to sync preset to backend:', e);
            showToast(`预设「${preset?.name || ''}」同步到后端失败`, 'error');
            throw e; // 让调用方感知失败
        }
    };

    // 导入/导出功能已拆分到 ai-config-editor-import-export.js

    // ★AICFG-UX B0：把既有 toBackendPreset 暴露给用户设置页做「保存当前生效预设」，
    //   不改 syncPresetToBackend 的「不写 isDefault」纪律（唯一写口仍是服务端 setDefault:true）。
    //   同时复用一份映射，避免 settings-user 另抄字段。
    if (window && typeof window === 'object') {
        window.AIConfigPresetBridge = {
            toBackendPreset: toBackendPreset
        };
    }

    // 订阅 AIPresetManager 变更，统一刷新 AI 配置页预设列表
    if (window.AIPresetManager && typeof window.AIPresetManager.onPresetsChange === 'function') {
        window.AIPresetManager.onPresetsChange(function(action) {
            if (action === 'refresh' || action === 'save' || action === 'delete') {
                const listEl = document.getElementById('ai_presetsList');
                if (listEl && typeof proto.renderPresetsList === 'function') {
                    listEl.innerHTML = proto.renderPresetsList();
                }
            }
        });
    }
})();
