/**
 * Character Editor Hexagram Module
 * 管理先天定命卦象、上下卦选择器、六爻编辑器、观法协议。
 * 依赖 window.TrigramCore 与 window.API。
 */
(function(global) {
    'use strict';

    let currentHexagramOptions = [];
    let currentTrigramOptions = [];
    let currentSixYao = [];
    let currentObservationProtocol = null;
    let currentAcquiredDetailLevel = 'full';
    let selectedUpperTrigram = '坎';
    let selectedLowerTrigram = '坎';

    function getState() {
        return global.CharacterEditorState || {};
    }

    function syncToState() {
        const state = getState();
        if (state.currentHexagramOptions !== undefined) {
            state.currentHexagramOptions = currentHexagramOptions;
            state.currentTrigramOptions = currentTrigramOptions;
            state.currentSixYao = currentSixYao;
            state.currentObservationProtocol = currentObservationProtocol;
            state.currentAcquiredDetailLevel = currentAcquiredDetailLevel;
            state.selectedUpperTrigram = selectedUpperTrigram;
            state.selectedLowerTrigram = selectedLowerTrigram;
        }
    }

    function readFromState() {
        const state = getState();
        if (state.selectedUpperTrigram !== undefined) selectedUpperTrigram = state.selectedUpperTrigram;
        if (state.selectedLowerTrigram !== undefined) selectedLowerTrigram = state.selectedLowerTrigram;
        if (state.currentSixYao !== undefined) currentSixYao = state.currentSixYao;
        if (state.currentObservationProtocol !== undefined) currentObservationProtocol = state.currentObservationProtocol;
        if (state.currentAcquiredDetailLevel !== undefined) currentAcquiredDetailLevel = state.currentAcquiredDetailLevel;
        if (state.currentHexagramOptions !== undefined) currentHexagramOptions = state.currentHexagramOptions;
        if (state.currentTrigramOptions !== undefined) currentTrigramOptions = state.currentTrigramOptions;
    }

    function init() {
        reset();
    }

    function reset() {
        currentHexagramOptions = [];
        currentTrigramOptions = [];
        currentSixYao = [];
        currentObservationProtocol = null;
        currentAcquiredDetailLevel = 'full';
        selectedUpperTrigram = '坎';
        selectedLowerTrigram = '坎';
        syncToState();
    }

    function loadFromCharacter(char) {
        if (!char) return;
        if (char.congenital) {
            const c = char.congenital;
            if (c.hexagram) {
                if (c.hexagram.upperTrigram) {
                    selectedUpperTrigram = c.hexagram.upperTrigram;
                }
                if (c.hexagram.lowerTrigram) {
                    selectedLowerTrigram = c.hexagram.lowerTrigram;
                }
                // 兜底：旧数据没有 upperTrigram/lowerTrigram → 从卦名反向解析
                if (!c.hexagram.upperTrigram && c.hexagram.name) {
                    const parsed = global.HEXAGRAM_NAME_TO_TRIGRAMS && global.HEXAGRAM_NAME_TO_TRIGRAMS[c.hexagram.name];
                    if (parsed) {
                        selectedUpperTrigram = parsed[0];
                        selectedLowerTrigram = parsed[1];
                    }
                }
            }
            if (c.sixYao && c.sixYao.length > 0) {
                currentSixYao = JSON.parse(JSON.stringify(c.sixYao));
            } else {
                initSixYao();
            }
        } else {
            initSixYao();
        }

        if (char.observationProtocol) {
            currentObservationProtocol = JSON.parse(JSON.stringify(char.observationProtocol));
        }

        if (char.acquired && char.acquired.detailLevel) {
            currentAcquiredDetailLevel = char.acquired.detailLevel.type || 'full';
        }
        syncToState();
    }

    function render() {
        renderTrigramSelectors();
        updateHexagramDisplay();
        renderSixYao();
        renderObservationProtocol();
        loadHexagramOptions();
    }

    function getData() {
        return {
            congenital: {
                hexagram: {
                    name: document.getElementById('charHexagramName')?.value.trim() || '',
                    symbol: document.getElementById('charHexagramSymbol')?.value.trim() || '',
                    primordialNumber: parseInt(document.getElementById('charHexagramNumber')?.value) || 6,
                    shaoYongPosition: document.getElementById('charHexagramPosition')?.value.trim() || '',
                    upperTrigram: selectedUpperTrigram || document.getElementById('charHexagramUpper')?.value || '坎',
                    lowerTrigram: selectedLowerTrigram || document.getElementById('charHexagramLower')?.value || '坎'
                },
                hexagramText: {
                    original: document.getElementById('charHexagramOriginal')?.value.trim() || '',
                    translation: document.getElementById('charHexagramTranslation')?.value.trim() || '',
                    qiAnchor: document.getElementById('charHexagramQiAnchor')?.value.trim() || '',
                    xinAnchor: document.getElementById('charHexagramXinAnchor')?.value.trim() || '',
                    xingAnchor: document.getElementById('charHexagramXingAnchor')?.value.trim() || ''
                },
                sixYao: currentSixYao
            },
            sixYao: currentSixYao,
            observationProtocol: currentObservationProtocol,
            acquired: {
                detailLevel: {
                    type: currentAcquiredDetailLevel
                }
            }
        };
    }

    // V3: 渲染上下卦选择器
    async function loadHexagramOptions() {
        try {
            const result = await global.API.get('/characters/hexagram/options');
            if (result.success) {
                currentHexagramOptions = result.data;
                syncToState();
                renderTrigramSelectors();
                updateHexagramDisplay();
            }
        } catch (err) {
            console.warn('[Hexagram] 加载失败:', err.message);
            currentTrigramOptions = global.TRIGRAM_BASE || [];
            syncToState();
            renderTrigramSelectors();
            updateHexagramDisplay();
        }
    }

    function renderTrigramSelectors() {
        const upperContainer = document.getElementById('upperTrigramSelector');
        const lowerContainer = document.getElementById('lowerTrigramSelector');
        if (!upperContainer || !lowerContainer) return;

        const base = global.TRIGRAM_BASE || [];
        const renderTrigram = (container, selected, position) => {
            container.innerHTML = base.map(t => `
                <div data-trigram-name="${t.name}" data-trigram-position="${position}" style="display:inline-block;padding:6px 10px;margin:2px;border:2px solid ${t.name===selected?'var(--primary)':'var(--border)'};border-radius:8px;cursor:pointer;text-align:center;min-width:60px;background:${t.name===selected?'rgba(138,109,59,0.2)':'transparent'};">
                    <div style="font-size:20px;">${t.symbol}</div>
                    <div style="font-size:10px;color:${t.name===selected?'var(--primary-light)':'var(--text-secondary)'};">${t.name}</div>
                </div>
            `).join('');
        };

        renderTrigram(upperContainer, selectedUpperTrigram, 'upper');
        renderTrigram(lowerContainer, selectedLowerTrigram, 'lower');
    }

    function _shouldResetSixYao() {
        if (!currentSixYao || currentSixYao.length === 0) return true;
        return currentSixYao.every(function(y) { return !y.physicalDetail || !y.physicalDetail.trim(); });
    }

    function syncSixYaoPositions() {
        const newYao = global.deriveDefaultSixYao(selectedUpperTrigram, selectedLowerTrigram);
        if (!currentSixYao || currentSixYao.length === 0) {
            currentSixYao = newYao;
            syncToState();
            return;
        }
        currentSixYao = newYao.map(function(newY, i) {
            var oldY = currentSixYao[i] || {};
            return {
                position: newY.position,
                bodyCoordinate: newY.bodyCoordinate,
                lifeStage: newY.lifeStage,
                physicalDetail: oldY.physicalDetail || '',
                spatialEvent: oldY.spatialEvent || '',
                systemXin: oldY.systemXin || '',
                systemXing: oldY.systemXing || ''
            };
        });
        syncToState();
    }

    global._selectUpper = function(name) {
        selectedUpperTrigram = name;
        syncSixYaoPositions();
        updateHexagramDisplay();
        renderTrigramSelectors();
        renderSixYao();
        autoDeriveObservation();
    };

    global._selectLower = function(name) {
        selectedLowerTrigram = name;
        syncSixYaoPositions();
        updateHexagramDisplay();
        renderTrigramSelectors();
        renderSixYao();
        autoDeriveObservation();
    };

    function updateHexagramDisplay() {
        const base = global.TRIGRAM_BASE || [];
        const u = base.find(t => t.name === selectedUpperTrigram);
        const l = base.find(t => t.name === selectedLowerTrigram);
        const hexName = global.deriveHexagramName(selectedUpperTrigram, selectedLowerTrigram);
        var display = document.getElementById('v3HexagramDisplay');
        var nameDisplay = document.getElementById('v3HexagramNameDisplay');
        var numDisplay = document.getElementById('v3HexagramNum');
        if (display) display.textContent = (u?.symbol||'?') + (l?.symbol||'?');
        if (nameDisplay) nameDisplay.textContent = hexName;
        if (numDisplay) numDisplay.textContent = l?.number || 6;
        var nameEl = document.getElementById('charHexagramName');
        if (nameEl) nameEl.value = hexName;
        var symEl = document.getElementById('charHexagramSymbol');
        if (symEl) symEl.value = (u?.symbol||'?') + (l?.symbol||'?');
        var upEl = document.getElementById('charHexagramUpper');
        if (upEl) upEl.value = selectedUpperTrigram;
        var lowEl = document.getElementById('charHexagramLower');
        if (lowEl) lowEl.value = selectedLowerTrigram;
        var numEl = document.getElementById('charHexagramNumber');
        if (numEl) numEl.value = l?.number || 6;
        var posEl = document.getElementById('charHexagramPosition');
        if (posEl && l) posEl.value = l.position;

        var opt = currentHexagramOptions && currentHexagramOptions.find(function(o){ return o.name === hexName; });
        if (opt) {
            if (opt.original) {
                var origEl = document.getElementById('charHexagramOriginal');
                if (origEl) origEl.value = opt.original;
            }
            if (opt.translation) {
                var transEl = document.getElementById('charHexagramTranslation');
                if (transEl) transEl.value = opt.translation;
            }
            if (opt.primordialNumber) {
                var pnEl = document.getElementById('charHexagramNumber');
                if (pnEl) pnEl.value = opt.primordialNumber;
            }
            if (opt.shaoYongPosition) {
                var spEl = document.getElementById('charHexagramPosition');
                if (spEl) spEl.value = opt.shaoYongPosition;
            }
        }
    }

    function refreshHexagramFromServer() {
        loadHexagramOptions().then(function(){ updateHexagramDisplay(); autoDeriveObservation(); });
    }

    function syncTrigrams() {
        selectedLowerTrigram = selectedUpperTrigram;
        updateHexagramDisplay();
        renderTrigramSelectors();
        autoDeriveObservation();
    }

    function randomTrigrams() {
        const base = global.TRIGRAM_BASE || [];
        var i = Math.floor(Math.random() * base.length), j = Math.floor(Math.random() * base.length);
        selectedUpperTrigram = base[i].name;
        selectedLowerTrigram = base[j].name;
        updateHexagramDisplay();
        renderTrigramSelectors();
        autoDeriveObservation();
    }

    async function autoDeriveObservation() {
        const hexagramName = document.getElementById('charHexagramName')?.value;
        if (!hexagramName) return;

        if (!currentSixYao || currentSixYao.length === 0) {
            initSixYao();
        }

        const congenital = {
            hexagram: {
                name: hexagramName,
                symbol: document.getElementById('charHexagramSymbol')?.value || '',
                primordialNumber: parseInt(document.getElementById('charHexagramNumber')?.value) || 0,
                shaoYongPosition: document.getElementById('charHexagramPosition')?.value || ''
            },
            sixYao: currentSixYao
        };

        try {
            const result = await global.API.post('/characters/hexagram/derive', { congenital });
            if (result.success && result.data) {
                currentObservationProtocol = result.data;
                syncToState();
                renderObservationProtocol();
            }
        } catch (err) {
            console.warn('[Hexagram] 观法推导失败:', err.message);
        }
    }

    function renderObservationProtocol() {
        const container = document.getElementById('observationProtocolDisplay');
        if (!container) return;

        const op = currentObservationProtocol;
        if (!op) {
            container.innerHTML = '<div style="color:var(--text-secondary);font-size:13px;">选择本命卦后自动推导观法参数</div>';
            return;
        }

        container.innerHTML = (function buildCards() {
            var html = '';
            html += '<div style="background:rgba(0,0,0,0.2);border:1px solid var(--border);border-radius:8px;padding:14px;">';
            html += '<div style="font-size:13px;font-weight:600;color:var(--primary-light);margin-bottom:4px;">📜 语言肌理</div>';
            html += '<div style="font-size:11px;color:var(--text-secondary);margin-bottom:8px;">句式习惯、标点节奏和修辞规则。AI写台词时靠这个控制"语气"。</div>';
            html += '<div style="font-size:12px;line-height:1.8;">句式：' + escapeHtml(op.language?.sentencePattern||'') + '</div>';
            html += '<div style="font-size:12px;line-height:1.8;">标点：' + escapeHtml(op.language?.punctuation||'') + '</div>';
            html += '<div style="font-size:12px;line-height:1.8;">修辞：' + escapeHtml(op.language?.metaphor||'') + '</div></div>';
            html += '<div style="background:rgba(0,0,0,0.2);border:1px solid var(--border);border-radius:8px;padding:14px;">';
            html += '<div style="font-size:13px;font-weight:600;color:var(--primary-light);margin-bottom:4px;">👂 感官排序</div>';
            html += '<div style="font-size:11px;color:var(--text-secondary);margin-bottom:8px;">角色优先用哪些感官感知世界。排第一位的是她最信任的真相来源。</div>';
            html += '<div style="font-size:12px;">' + escapeHtml((op.senses||[]).join(' → ')) + '</div></div>';
            html += '<div style="background:rgba(0,0,0,0.2);border:1px solid var(--border);border-radius:8px;padding:14px;">';
            html += '<div style="font-size:13px;font-weight:600;color:var(--primary-light);margin-bottom:4px;">⏳ 时间感</div>';
            html += '<div style="font-size:11px;color:var(--text-secondary);margin-bottom:8px;">角色对时间的感知方式——快、慢、延迟。决定她是急性子还是慢半拍。</div>';
            html += '<div style="font-size:12px;">' + escapeHtml(op.timeSense||'') + '</div></div>';
            html += '<div style="background:rgba(0,0,0,0.2);border:1px solid var(--border);border-radius:8px;padding:14px;">';
            html += '<div style="font-size:13px;font-weight:600;color:var(--primary-light);margin-bottom:4px;">🎵 叙事节奏</div>';
            html += '<div style="font-size:11px;color:var(--text-secondary);margin-bottom:8px;">角色说话和行动的内在韵律。如坎卦"节奏下沉，渐入深处"，说话会越来越轻。</div>';
            html += '<div style="font-size:12px;">' + escapeHtml(op.narrativeRhythm||'') + '</div></div>';
            if (op.heatLeak?.point) { html += '<div style="background:rgba(0,0,0,0.2);border:1px solid var(--border);border-radius:8px;padding:14px;">';
                html += '<div style="font-size:13px;font-weight:600;color:#e94560;margin-bottom:4px;">🔥 热力泄露</div>';
                html += '<div style="font-size:11px;color:var(--text-secondary);margin-bottom:8px;">角色在何种情况下会暴露真实情绪。是"破绽"，也是角色最动人的地方。</div>';
                html += '<div style="font-size:12px;">' + escapeHtml(op.heatLeak.point) + ' · ' + escapeHtml(op.heatLeak.channel||'') + '（' + escapeHtml(op.heatLeak.trigger||'') + '）</div></div>'; }
            if (op.coldShell?.point) { html += '<div style="background:rgba(0,0,0,0.2);border:1px solid var(--border);border-radius:8px;padding:14px;">';
                html += '<div style="font-size:13px;font-weight:600;color:#3498db;margin-bottom:4px;">🧊 寒壳防御</div>';
                html += '<div style="font-size:11px;color:var(--text-secondary);margin-bottom:8px;">角色的情绪自我保护机制。取六爻中第一个阴爻的位置——那里是她藏得最深处。</div>';
                html += '<div style="font-size:12px;">' + escapeHtml(op.coldShell.point) + ' · ' + escapeHtml(op.coldShell.channel||'') + '</div></div>'; }
            if (op.oppositeAlert?.name) { html += '<div style="background:rgba(0,0,0,0.2);border:1px solid rgba(241,196,15,0.3);border-radius:8px;padding:14px;">';
                html += '<div style="font-size:13px;font-weight:600;color:#f1c40f;margin-bottom:4px;">⚠️ 错卦预警 → ' + escapeHtml(op.oppositeAlert.name) + '</div>';
                html += '<div style="font-size:11px;color:var(--text-secondary);margin-bottom:8px;">角色在极端压力下会滑向的异常状态。如坎卦错向离火，平时冰冷的人突然话多、眼神过亮。</div>';
                html += '<div style="font-size:11px;">' + escapeHtml((op.oppositeAlert.symptoms||[]).join('、')) + '</div></div>'; }
            return html;
        })();
    }

    function initSixYao() {
        currentSixYao = global.deriveDefaultSixYao(selectedUpperTrigram, selectedLowerTrigram);
        syncToState();
    }

    function renderSixYao() {
        const container = document.getElementById('sixYaoEditor');
        if (!container) return;

        if (!currentSixYao || currentSixYao.length === 0) {
            initSixYao();
        }

        var headerHtml = '<div style=\'display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px;\'>';
        headerHtml += '<span style=\'font-size:12px;color:var(--text-secondary);\'>六爻 = 角色身体的时间轴。每一爻对应一个生命阶段 + 身体部位。</span>';
        headerHtml += '<button type=\'button\' data-char-action="resetSixYao" style=\'padding:4px 10px;border:1px solid var(--primary);background:transparent;color:var(--primary);border-radius:6px;font-size:11px;cursor:pointer;\'>🔄 根据先天卦重置六爻</button>';
        headerHtml += '</div>';

        container.innerHTML = headerHtml + currentSixYao.map((yao, index) => `
            <div style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:8px;" data-yao-index="${index}">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                    <span style="font-weight:500;color:var(--primary-light);">${escapeHtml(yao.position)} · ${escapeHtml(yao.bodyCoordinate || '')}</span>
                    <span style="font-size:11px;color:var(--text-secondary);">${escapeHtml(yao.lifeStage || '')}</span>
                </div>
                <div class="form-group" style="margin-bottom:6px;">
                    <label style="font-size:11px;color:var(--text-secondary);">物理细节</label>
                    <textarea class="form-textarea" rows="2" data-yao-input="true" data-yao-index="${index}" data-yao-field="physicalDetail"
                        placeholder="灭族夜赤足踩过血泊，此后终生只穿软底鞋...">${escapeHtml(yao.physicalDetail || '')}</textarea>
                </div>
                <div class="form-group" style="margin-bottom:6px;">
                    <label style="font-size:11px;color:var(--text-secondary);">时空事件</label>
                    <input type="text" class="form-input" value="${escapeHtml(yao.spatialEvent || '')}"
                        data-yao-input="true" data-yao-index="${index}" data-yao-field="spatialEvent" placeholder="哪一年、哪一夜、哪个时辰...">
                </div>
                <div style="display:flex;gap:8px;">
                    <div class="form-group" style="flex:1;margin-bottom:0;">
                        <label style="font-size:11px;color:var(--text-secondary);">心相显影</label>
                        <input type="text" class="form-input" value="${escapeHtml(yao.systemXin || '')}"
                            data-yao-input="true" data-yao-index="${index}" data-yao-field="systemXin" placeholder="系统推导...">
                    </div>
                    <div class="form-group" style="flex:1;margin-bottom:0;">
                        <label style="font-size:11px;color:var(--text-secondary);">形相显影</label>
                        <input type="text" class="form-input" value="${escapeHtml(yao.systemXing || '')}"
                            data-yao-input="true" data-yao-index="${index}" data-yao-field="systemXing" placeholder="系统推导...">
                    </div>
                </div>
            </div>
        `).join('');
    }

    function updateYao(index, field, value) {
        if (currentSixYao[index]) {
            currentSixYao[index][field] = value;
            syncToState();
        }
    }

    const CharacterEditorHexagram = {
        init: init,
        reset: reset,
        loadFromCharacter: loadFromCharacter,
        render: render,
        getData: getData,
        loadHexagramOptions: loadHexagramOptions,
        renderTrigramSelectors: renderTrigramSelectors,
        updateHexagramDisplay: updateHexagramDisplay,
        initSixYao: initSixYao,
        renderSixYao: renderSixYao,
        updateYao: updateYao,
        syncSixYaoPositions: syncSixYaoPositions,
        autoDeriveObservation: autoDeriveObservation,
        renderObservationProtocol: renderObservationProtocol,
        refreshHexagramFromServer: refreshHexagramFromServer,
        syncTrigrams: syncTrigrams,
        randomTrigrams: randomTrigrams,
        get selectedUpperTrigram() { return selectedUpperTrigram; },
        set selectedUpperTrigram(v) { selectedUpperTrigram = v; syncToState(); },
        get selectedLowerTrigram() { return selectedLowerTrigram; },
        set selectedLowerTrigram(v) { selectedLowerTrigram = v; syncToState(); },
        get currentSixYao() { return currentSixYao; },
        set currentSixYao(v) { currentSixYao = v; syncToState(); },
        get currentObservationProtocol() { return currentObservationProtocol; },
        set currentObservationProtocol(v) { currentObservationProtocol = v; syncToState(); },
        get currentAcquiredDetailLevel() { return currentAcquiredDetailLevel; },
        set currentAcquiredDetailLevel(v) { currentAcquiredDetailLevel = v; syncToState(); }
    };

    global.CharacterEditorHexagram = CharacterEditorHexagram;

    // 兼容旧代码 / 测试：暴露全局 currentSixYao 与 renderSixYao
    Object.defineProperty(global, 'currentSixYao', {
        get: function() { return currentSixYao; },
        set: function(v) { currentSixYao = v; syncToState(); },
        configurable: true
    });
    global.renderSixYao = renderSixYao;
})(typeof window !== 'undefined' ? window : this);
