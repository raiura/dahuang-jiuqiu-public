/**
 * Character Editor AI Derive + Preset Bar Module
 * AI 六爻推导与角色页 AI 预设切换栏。
 * 预设数据层统一委托给 window.AIPresetManager。
 */
(function(global) {
    'use strict';

    function getPM() {
        return global.AIPresetManager;
    }

    function init() {
        setTimeout(function(){ loadCharPresetBar(); }, 500);
    }

    // ========== AI 六爻推导 ==========
    function toggleAIDerive() {
        var panel = document.getElementById('aiYaoDerivePanel');
        if (!panel) return;
        panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
        if (panel.style.display === 'block') {
            var pm = getPM();
            var preset = pm ? pm.getSelectedPreset() : null;
            var nameEl = document.getElementById('aiYaoPresetName');
            if (nameEl) nameEl.textContent = preset ? preset.name : '未选择（请先在下方预设栏选择）';
        }
    }

    async function deriveSixYaoWithAI() {
        var desc = document.getElementById('aiYaoDescription')?.value.trim();
        if (!desc) { alert('请先输入角色描述'); return; }
        var statusEl = document.getElementById('aiYaoStatus');
        if (statusEl) statusEl.textContent = '⏳ AI 推导中...';
        var btn = document.querySelector('#aiYaoDerivePanel .btn-purple');
        if (btn) btn.disabled = true;

        var pm = getPM();
        var preset = pm ? pm.getSelectedPreset() : null;
        if (!preset) { alert('请先在下方 AI 预设栏选择预设'); if(btn)btn.disabled=false; return; }

        var norm = pm ? pm.normalizePreset(preset) : null;
        if (!norm) { alert('预设解析失败'); if(btn)btn.disabled=false; return; }

        if (!norm.apiKey) { alert('AI 预设缺少 API Key'); if(btn)btn.disabled=false; return; }
        if (!norm.apiUrl) { alert('AI 预设缺少 Base URL'); if(btn)btn.disabled=false; return; }
        if (!norm.modelName) { alert('AI 预设缺少模型名称'); if(btn)btn.disabled=false; return; }

        try {
            var sixYao = (global.CharacterEditorHexagram && global.CharacterEditorHexagram.currentSixYao) || [];
            var r = await global.API.post('/characters/hexagram/derive-yao', {
                description: desc,
                congenital: {
                    hexagram: {
                        name: document.getElementById('charHexagramName')?.value || '坎为水',
                        symbol: document.getElementById('charHexagramSymbol')?.value || ''
                    }
                },
                currentSixYao: sixYao,
                aiSettings: {
                    apiKey: norm.apiKey,
                    apiUrl: norm.apiUrl,
                    model: norm.modelName,
                    temperature: norm.temperature
                }
            }, { timeout: 90000 }); // AI 推导最长 90s（后端 axios 60s + 缓冲）
            var d = r;
            if (d.success && d.data) {
                if (global.CharacterEditorHexagram) {
                    global.CharacterEditorHexagram.currentSixYao = d.data;
                    global.CharacterEditorHexagram.renderSixYao();
                }
                // ★判例㉒：后端 complete=false（AI 只给部分爻·其余补位空爻）时不许报「✅ 推导完成」
                if (d.complete === false) {
                    if (statusEl) statusEl.textContent = '⚠ ' + (d.message || ('AI 只给出部分爻（' + (d.filledCount || 0) + '/6）·其余请手填或重试'));
                } else if (statusEl) statusEl.textContent = '✅ 推导完成，请审查并修改';
            } else {
                if (statusEl) statusEl.textContent = '❌ ' + (d.message || '推导失败');
            }
        } catch (e) {
            // ★不吞真原因：状态栏带 HTTP 状态码；console 留后端 code/detail（便于定位是 502 上游格式问题还是真 500）
            if (statusEl) statusEl.textContent = '❌ ' + (e.message || '推导失败') + (e.statusCode ? '（HTTP ' + e.statusCode + '）' : '');
            console.error('[ai-derive] 六爻推导失败', { statusCode: e.statusCode, message: e.message, data: e.data });
        }
        if (btn) btn.disabled = false;
    }

    // ========== 角色页 AI 预设切换栏 ==========
    async function loadCharPresetBar() {
        var bar = document.getElementById('charPresetBar');
        if (!bar) return;
        bar.style.display = 'block';
        var select = document.getElementById('charPresetSelect');
        if (!select) return;

        var pm = getPM();
        if (pm && !pm.isBackendLoaded()) {
            try { await pm.refreshPresets(); } catch (e) {}
        }

        var presets = pm ? pm.getPresets() : [];

        var hintEl = document.getElementById('charPresetHint');
        if (presets.length === 0) {
            select.innerHTML = '<option value="">-- 无可用预设 --</option>';
            if (hintEl) hintEl.style.display = 'inline';
            return;
        }
        if (hintEl) hintEl.style.display = 'none';
        select.innerHTML = '<option value="">-- 未选择 --</option>';
        presets.forEach(function(p) {
            var norm = pm ? pm.normalizePreset(p) : {};
            var provider = norm.provider || '';
            var modelName = norm.modelName || '';
            select.innerHTML += '<option value="' + p.id + '">' + p.name + ' (' + provider + '/' + modelName + ')</option>';
        });
        var currentId = pm ? pm.getSelectedPresetId() : null;
        if (currentId && presets.some(function(p){return p.id===currentId})) {
            select.value = currentId;
            updateCharPresetInfo(currentId);
        }
    }

    function onCharPresetChange() {
        var pm = getPM();
        if (!pm) return;
        var id = document.getElementById('charPresetSelect').value;
        if (id) { pm.setSelectedPresetId(id); updateCharPresetInfo(id); }
    }

    function updateCharPresetInfo(id) {
        var pm = getPM();
        if (!pm) return;
        var presets = pm.getPresets();
        var preset = presets.find(function(p){return p.id===id});
        if (preset) {
            var norm = pm.normalizePreset(preset);
            var el = document.getElementById('charPresetModel');
            if (el) el.textContent = (norm.provider||'') + '/' + (norm.modelName||'');
        }
    }

    function toggleCharPresetPrompt() {
        var div = document.getElementById('charPresetPrompt');
        if (!div) return;
        var willShow = div.style.display === 'none';
        div.style.display = willShow ? 'block' : 'none';
        if (willShow) {
            var ta = div.querySelector('textarea');
            if (ta) ta.value = getSixYaoDerivePrompt();
            var note = document.getElementById('charPresetPromptNote');
            if (note) {
                var upper = global.CharacterEditorHexagram ? global.CharacterEditorHexagram.selectedUpperTrigram : '坎';
                var lower = global.CharacterEditorHexagram ? global.CharacterEditorHexagram.selectedLowerTrigram : '坎';
                var hexName = global.deriveHexagramName(upper, lower) || '坎为水';
                note.innerHTML = '\u{d83d}\u{dccb} 以下为参考提示词预览，根据当前本命卦「' + hexName + '」动态生成，非固定模板';
            }
        }
    }

    function getSixYaoDerivePrompt() {
        var upper = global.CharacterEditorHexagram ? global.CharacterEditorHexagram.selectedUpperTrigram : '坎';
        var lower = global.CharacterEditorHexagram ? global.CharacterEditorHexagram.selectedLowerTrigram : '坎';
        var hexName = global.deriveHexagramName(upper, lower) || '坎为水';
        var yaoList = global.deriveDefaultSixYao(upper, lower);
        var coords = ['足/踵', '小腿/膝', '腰/股', '胸/背', '面/口', '首/顶'];
        var stages = ['童年·根基', '少年·立身', '青年·行事', '壮年·担当', '巅峰·主宰', '晚年·归宿'];
        var prompts = [
            '她如何接触世界？什么姿势最安全/最危险？',
            '她的支撑点。有什么旧伤？',
            '她的人生转折发生在何处，身体如何"扭转"？',
            '她用何种容器承接/给予？大门还是窗缝？',
            '她的窗口是开是闭？什么情况下会"盈"？',
            '她的终极天花板是什么？会触发什么形变？'
        ];
        var yaoLines = yaoList.map(function(y, i) {
            return '- ' + y.position + '（' + coords[i] + '·' + stages[i] + '）：' + prompts[i];
        }).join('\n');
        return '你是一位易经卦象与角色设计专家。请根据以下角色描述和本命卦，将角色的身体形相拆解为六爻。\n\n当前本命卦：' + hexName + '\n\n六爻坐标：\n' + yaoLines + '\n\n要求：\n1. physicalDetail 必须写具体的物理姿态、伤痕、习惯动作、器物\n2. spatialEvent 必须绑定时空事件（时间+地点+具体事件）\n3. 禁止心理描写，禁止性格标签\n4. 返回纯 JSON 数组，格式：[{"position":"' + yaoList[0].position + '","bodyCoordinate":"足/踵","physicalDetail":"...","spatialEvent":"..."}]\n5. 不要 markdown 代码块';
    }

    const CharacterEditorAIDerive = {
        init: init,
        loadCharPresetBar: loadCharPresetBar,
        deriveSixYaoWithAI: deriveSixYaoWithAI,
        toggleAIDerive: toggleAIDerive,
        onCharPresetChange: onCharPresetChange,
        updateCharPresetInfo: updateCharPresetInfo,
        toggleCharPresetPrompt: toggleCharPresetPrompt,
        getSixYaoDerivePrompt: getSixYaoDerivePrompt
    };

    global.CharacterEditorAIDerive = CharacterEditorAIDerive;

    // 兼容旧代码 / 测试：暴露全局 toggleAIDerive 与 toggleCharPresetPrompt
    global.toggleAIDerive = toggleAIDerive;
    global.toggleCharPresetPrompt = toggleCharPresetPrompt;

    // 订阅 AIPresetManager 变更，实现 AI 配置页与角色页预设状态同步
    if (global.AIPresetManager && typeof global.AIPresetManager.onPresetsChange === 'function') {
        global.AIPresetManager.onPresetsChange(function(action) {
            if (action === 'refresh' || action === 'save' || action === 'delete') {
                loadCharPresetBar();
            }
        });
    }

    // 页面加载后延迟初始化 AI 预设栏（保持与原文件行为一致）
    init();
})(typeof window !== 'undefined' ? window : this);
