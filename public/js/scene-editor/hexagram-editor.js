// =====================================================================
const HexagramEditor = {
    bearingOptions: [],
    dimensions: [],
    initialized: false,

    async init() {
        if (this.initialized) return;
        try {
            const [bearingRes, dimRes] = await Promise.all([
                EditorAPI.getHexagramBearingOptions(),
                EditorAPI.getHexagramDimensions()
            ]);
            if (bearingRes.success) this.bearingOptions = bearingRes.data;
            if (dimRes.success) this.dimensions = dimRes.data;
            this.initialized = true;
        } catch (e) {
            console.warn('[HexagramEditor] 初始化失败:', e);
        }
    },

    renderHTML(scene) {
        // 确保已初始化（异步，但首次渲染时可能还未完成）
        if (!this.initialized) this.init();

        const hex = scene.hexagram || {};
        const sixViews = scene.sixViews || [];
        const bearing = scene.bearing || '';
        const parentYao = scene.parentYao;
        const isCutoff = scene.isCutoff || false;
        // ★TD-20261026-S0A：六爻入叙事（作者裁量·默认关）
        const sixViewPrompt = scene.sixViewPrompt === 'on';

        // 卦象摘要
        const hasHexagram = hex.name && hex.upperTrigram && hex.lowerTrigram;
        const hexSummary = hasHexagram ? `
            <div class="hexagram-summary">
                <div class="hexagram-symbol">${hex.symbol || '☯'}</div>
                <div class="hexagram-name">${hex.name || '未指定'}</div>
                <div class="hexagram-note">${hex.upperNote || '上卦：待推导；下卦：待选择方位'}</div>
                ${hex.primordialNumber ? `<div class="hexagram-meta"><span>先天数：${hex.primordialNumber}</span>${hex.shaoYongPosition ? `<span>· ${hex.shaoYongPosition}</span>` : ''}</div>` : ''}
            </div>
        ` : `
            <div class="hexagram-summary">
                <div class="hexagram-symbol">☯</div>
                <div class="hexagram-name">未指定卦象</div>
                <div class="hexagram-note">选择方位后自动推导上下卦</div>
            </div>
        `;

        // 方位选择
        const bearingSelect = this._renderBearingSelect(bearing);

        // 父爻选择
        const parentYaoSelect = `
            <select class="form-input" id="propParentYao" style="width:100%;">
                <option value="">-- 无所属父爻 --</option>
                ${[0,1,2,3,4,5].map(i => {
                    const dim = this.dimensions[i];
                    const label = dim ? `${dim.yaoName}·${dim.key}` : `爻位 ${i}`;
                    return `<option value="${i}" ${parentYao === i ? 'selected' : ''}>${label}</option>`;
                }).join('')}
            </select>
        `;

        // 六观编辑
        const viewsHTML = this._renderSixViews(sixViews);

        return `
            <div class="hexagram-section" id="hexagramSection">
                <div class="hexagram-header" onclick="HexagramEditor.toggle()">
                    <span class="hexagram-title">☯ 场景卦象</span>
                    <span class="hexagram-toggle" id="hexagramToggle">▼</span>
                </div>
                <div class="hexagram-content" id="hexagramContent" style="display: none;">
                    ${hexSummary}
                    <div class="hexagram-control-row">
                        <label class="form-label" style="margin:0;white-space:nowrap;">方位</label>
                        ${bearingSelect}
                    </div>
                    <div class="hexagram-control-row">
                        <label class="form-label" style="margin:0;white-space:nowrap;">父爻</label>
                        ${parentYaoSelect}
                    </div>
                    <div class="hexagram-actions">
                        <button class="btn btn-sm btn-secondary" onclick="HexagramEditor.deriveUpperTrigram('${(scene._id || '').replace(/'/g,"\\'")}')">🔮 推导上卦</button>
                        <button class="btn btn-sm btn-secondary" onclick="HexagramEditor.deriveFullHexagram('${(scene._id || '').replace(/'/g,"\\'")}')">☯ 推导全卦</button>
                        <button class="btn btn-sm btn-primary" onclick="HexagramEditor.deriveSixViews('${(scene._id || '').replace(/'/g,"\\'")}')">🤖 AI 六观</button>
                    </div>
                    <div class="hexagram-ai-status" id="hexagramAIStatus"></div>
                    <!-- 隐藏字段：存储推导的卦象数据 -->
                    <input type="hidden" id="propHexUpperTrigram" value="${hex.upperTrigram || ''}">
                    <input type="hidden" id="propHexLowerTrigram" value="${hex.lowerTrigram || ''}">
                    <input type="hidden" id="propHexName" value="${hex.name || ''}">
                    <input type="hidden" id="propHexSymbol" value="${hex.symbol || ''}">
                    <input type="hidden" id="propHexPrimordialNumber" value="${hex.primordialNumber || 0}">
                    <input type="hidden" id="propHexUpperNote" value="${hex.upperNote || ''}">
                    <div class="hexagram-views-list" id="hexagramViewsList">
                        ${viewsHTML}
                    </div>
                    <div class="hexagram-cutoff-row">
                        <input type="checkbox" id="propIsCutoff" ${isCutoff ? 'checked' : ''}>
                        <label for="propIsCutoff">终止层标记（此场景不再向下裂变卦象）</label>
                        <span class="hint">适合 venue/room 层级</span>
                    </div>
                    <div class="hexagram-cutoff-row">
                        <input type="checkbox" id="propSixViewPrompt" ${sixViewPrompt ? 'checked' : ''}>
                        <label for="propSixViewPrompt">六爻入叙事（把本场景六观按维注入对话 Prompt）</label>
                        <span class="hint">默认关 · 作者裁量</span>
                    </div>
                </div>
            </div>
        `;
    },

    _renderBearingSelect(selected) {
        const options = this.bearingOptions.length > 0
            ? this.bearingOptions.map(opt =>
                `<option value="${opt.value}" ${selected === opt.value ? 'selected' : ''}>${opt.label}</option>`
              ).join('')
            : ['北','南','东','西','东北','东南','西南','西北'].map(b => {
                const selectedAttr = selected === b ? 'selected' : '';
                return `<option value="${b}" ${selectedAttr}>${b}</option>`;
              }).join('');
        return `<select class="form-input" id="propBearing" style="flex:1;"><option value="">-- 选择方位 --</option>${options}</select>`;
    },

    _renderSixViews(sixViews) {
        const defaultViews = this.dimensions.length > 0 ? this.dimensions : [
            { key: '地底', yaoName: '初爻' }, { key: '地表', yaoName: '二爻' },
            { key: '人境', yaoName: '三爻' }, { key: '天际', yaoName: '四爻' },
            { key: '灵脉', yaoName: '五爻' }, { key: '虚空', yaoName: '上爻' }
        ];
        return defaultViews.map((dim, i) => {
            const view = sixViews.find(v => v.dimension === dim.key) || {};
            return `
                <div class="hexagram-view-item">
                    <div class="hexagram-view-header">
                        <span class="hexagram-view-yao">${dim.yaoName}</span>
                        <span class="hexagram-view-dim">${dim.key}</span>
                    </div>
                    <textarea class="hexagram-view-desc" id="propSixView_${dim.key}" rows="2" placeholder="${dim.desc || '请输入该维度的空间描写...'}">${view.description || ''}</textarea>
                </div>
            `;
        }).join('');
    },

    toggle() {
        const content = document.getElementById('hexagramContent');
        const toggle = document.getElementById('hexagramToggle');
        if (!content || !toggle) return;
        const isHidden = content.style.display === 'none';
        content.style.display = isHidden ? 'block' : 'none';
        toggle.style.transform = isHidden ? 'rotate(180deg)' : 'rotate(0deg)';
    },

    async deriveUpperTrigram(sceneId) {
        const statusEl = document.getElementById('hexagramAIStatus');
        if (statusEl) statusEl.textContent = '⏳ 推导上卦中...';
        try {
            const result = await EditorAPI.deriveUpperTrigram(sceneId);
            if (result.success && result.data) {
                const upper = result.data.upperTrigram;
                // 更新上卦输入（如果存在）
                const summary = document.querySelector('.hexagram-summary');
                if (summary) {
                    summary.innerHTML = `
                        <div class="hexagram-symbol">${upper.symbol || '☯'}</div>
                        <div class="hexagram-name">上卦：${upper.trigram}${upper.symbol || ''}</div>
                        <div class="hexagram-note">${upper.note || ''}</div>
                    `;
                }
                // W-B-0 R3（F-B5）：推导上卦后同步隐藏字段——否则保存时 collectData() 读旧值丢上卦
                //（对照 deriveFullHexagram :197-203 六连；此处只写上卦两键，name/symbol/下卦/先天数待全卦推导，防单上卦覆写污染）
                const setHidden = (id, val) => { const el = document.getElementById(id); if (el) el.value = val || ''; };
                setHidden('propHexUpperTrigram', upper.trigram);
                setHidden('propHexUpperNote', upper.note);
                if (statusEl) statusEl.textContent = '✅ 上卦推导完成：' + upper.trigram + upper.symbol;
            } else {
                if (statusEl) statusEl.textContent = '❌ ' + (result.message || '推导失败');
            }
        } catch (e) {
            if (statusEl) statusEl.textContent = '❌ ' + e.message;
        }
    },

    async deriveFullHexagram(sceneId) {
        const statusEl = document.getElementById('hexagramAIStatus');
        const bearingSelect = document.getElementById('propBearing');
        const bearing = bearingSelect ? bearingSelect.value : '';
        if (!bearing) {
            if (statusEl) statusEl.textContent = '❌ 请先选择方位（下卦）';
            return;
        }
        if (statusEl) statusEl.textContent = '⏳ 推导完整卦象中...';
        try {
            const result = await EditorAPI.deriveFullHexagram(sceneId, bearing);
            if (result.success && result.data) {
                const hex = result.data.hexagram;
                const summary = document.querySelector('.hexagram-summary');
                if (summary && hex) {
                    summary.innerHTML = `
                        <div class="hexagram-symbol">${hex.symbol || '☯'}</div>
                        <div class="hexagram-name">${hex.name || '未命名'}</div>
                        <div class="hexagram-note">${hex.upperNote || ''}</div>
                        ${hex.primordialNumber ? `<div class="hexagram-meta"><span>先天数：${hex.primordialNumber}</span>${hex.shaoYongPosition ? `<span>· ${hex.shaoYongPosition}</span>` : ''}</div>` : ''}
                    `;
                    // 更新隐藏字段
                    const setHidden = (id, val) => { const el = document.getElementById(id); if (el) el.value = val || ''; };
                    setHidden('propHexUpperTrigram', hex.upperTrigram);
                    setHidden('propHexLowerTrigram', hex.lowerTrigram);
                    setHidden('propHexName', hex.name);
                    setHidden('propHexSymbol', hex.symbol);
                    setHidden('propHexPrimordialNumber', hex.primordialNumber);
                    setHidden('propHexUpperNote', hex.upperNote);
                }
                if (statusEl) statusEl.textContent = '✅ 卦象推导完成：' + (hex.name || '');
            } else {
                if (statusEl) statusEl.textContent = '❌ ' + (result.message || '推导失败');
            }
        } catch (e) {
            if (statusEl) statusEl.textContent = '❌ ' + e.message;
        }
    },

    async deriveSixViews(sceneId) {
        const statusEl = document.getElementById('hexagramAIStatus');
        const descInput = document.getElementById('propSceneAtmosphere');
        const description = descInput ? descInput.value.trim() : '';

        // 获取 AI 预设
        var presets = JSON.parse(localStorage.getItem(_SCENE_STORAGE_KEYS.AI_PRESETS) || '[]');
        var pid = localStorage.getItem(_SCENE_STORAGE_KEYS.AI_SELECTED_PRESET);
        var preset = pid ? presets.find(function(p){return p.id===pid}) : (presets[0] || null);
        if (!preset) {
            if (statusEl) statusEl.textContent = '❌ 请先在下方 AI 预设栏选择预设';
            return;
        }
        var config = preset.config || preset; var m = config.model || {};
        var aiSettings = {
            apiKey: m.apiKey || config.apiKey || '',
            apiUrl: m.baseUrl || config.baseUrl || config.apiUrl || '',
            model: m.name || config.modelName || config.model || '',
            temperature: parseFloat(config.generation?.temperature) || 0.7,
            maxTokens: parseInt(config.generation?.maxTokens) || 2000
        };
        if (!aiSettings.apiKey) { if(statusEl) statusEl.textContent = '❌ AI 预设缺少 API Key'; return; }
        if (!aiSettings.apiUrl) { if(statusEl) statusEl.textContent = '❌ AI 预设缺少 Base URL'; return; }
        if (!aiSettings.model) { if(statusEl) statusEl.textContent = '❌ AI 预设缺少模型名称'; return; }

        if (statusEl) statusEl.textContent = '⏳ AI 推导六观中...';
        try {
            const hexNameEl = document.querySelector('.hexagram-summary .hexagram-name');
            const hexagramName = hexNameEl ? hexNameEl.textContent.replace(/^(卦象：|上卦：)/, '').trim() : '';
            const result = await EditorAPI.deriveSixViews(sceneId, {
                description: description,
                hexagramName: hexagramName,
                aiSettings: aiSettings
            });
            if (result.success && result.data && result.data.sixViews) {
                const views = result.data.sixViews;
                views.forEach(v => {
                    const textarea = document.getElementById('propSixView_' + v.dimension);
                    if (textarea) textarea.value = v.description || '';
                });
                if (statusEl) statusEl.textContent = '✅ 六观推导完成';
            } else {
                if (statusEl) statusEl.textContent = '❌ ' + (result.message || '推导失败');
            }
        } catch (e) {
            if (statusEl) statusEl.textContent = '❌ ' + e.message;
        }
    },

    collectData() {
        const bearing = document.getElementById('propBearing')?.value || '';
        const parentYaoStr = document.getElementById('propParentYao')?.value;
        const parentYao = parentYaoStr === '' ? null : parseInt(parentYaoStr);
        const isCutoff = document.getElementById('propIsCutoff')?.checked || false;

        const sixViews = [];
        const dimKeys = this.dimensions.length > 0 ? this.dimensions.map(d => d.key) : ['地底','地表','人境','天际','灵脉','虚空'];
        dimKeys.forEach(key => {
            const desc = document.getElementById('propSixView_' + key)?.value?.trim() || '';
            if (desc) {
                sixViews.push({ dimension: key, description: desc });
            }
        });

        // 读取隐藏字段中的卦象数据
        const hexagram = {
            upperTrigram: document.getElementById('propHexUpperTrigram')?.value || '',
            lowerTrigram: document.getElementById('propHexLowerTrigram')?.value || '',
            name: document.getElementById('propHexName')?.value || '',
            symbol: document.getElementById('propHexSymbol')?.value || '',
            primordialNumber: parseInt(document.getElementById('propHexPrimordialNumber')?.value) || 0,
            upperNote: document.getElementById('propHexUpperNote')?.value || ''
        };

        // ★TD-20261026-S0A：六爻入叙事开关——
        //   ★「框存在才提交」（判例 ⑯）：面板未渲染/分支未加载时**整个键不出现**，
        //     否则一次普通保存会把已开场景静默改回 off（同 historicalAura 会典 91 #15b 病灶）。
        const sixViewPromptEl = document.getElementById('propSixViewPrompt');
        const sixViewPromptPatch = sixViewPromptEl
            ? { sixViewPrompt: sixViewPromptEl.checked ? 'on' : 'off' }
            : {};

        return {
            bearing,
            parentYao,
            isCutoff,
            ...sixViewPromptPatch,
            hexagram: hexagram.name ? hexagram : undefined,
            sixViews: sixViews.length > 0 ? sixViews : undefined
        };
    }
};

