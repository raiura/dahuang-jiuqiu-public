/**
 * Character Editor Celestial Module
 * 管理命星系统与象物锚点（天文气象、近取诸身、远取诸物、地理方位）。
 */
(function(global) {
    'use strict';

    // ========== 命星系统常量（Agent-F/G 前端适配）==========
    const HEXAGRAM_TO_STAR_MAP = {
        '乾': { name: '北斗第二星·天璇', alias: '巨门', hexagram: '乾', element: '金', nature: '健', position: '西北', brightness: '恒亮' },
        '坤': { name: '北斗第一星·天枢', alias: '贪狼', hexagram: '坤', element: '土', nature: '顺', position: '中央', brightness: '恒亮' },
        '震': { name: '北斗第四星·天权', alias: '文曲', hexagram: '震', element: '木', nature: '动', position: '东方', brightness: '隐现' },
        '巽': { name: '北斗第四星·天权', alias: '文曲', hexagram: '震', element: '木', nature: '入', position: '东南', brightness: '隐现' },
        '坎': { name: '北斗第七星·摇光', alias: '破军', hexagram: '坎', element: '水', nature: '陷', position: '北方', brightness: '隐现' },
        '离': { name: '北斗第五星·玉衡', alias: '廉贞', hexagram: '离', element: '火', nature: '丽', position: '南方', brightness: '变星' },
        '艮': { name: '北斗第六星·开阳', alias: '武曲', hexagram: '艮', element: '土', nature: '止', position: '东北', brightness: '恒亮' },
        '兑': { name: '北斗第二星·天璇', alias: '巨门', hexagram: '乾', element: '金', nature: '悦', position: '西方', brightness: '恒亮' }
    };

    const ELEMENT_GENERATES_FRONTEND = { '金': '水', '水': '木', '木': '火', '火': '土', '土': '金' };
    const ELEMENT_OVERCOMES_FRONTEND = { '金': '木', '木': '土', '土': '水', '水': '火', '火': '金' };

    let currentObjectAnchors = { nearBody: '', farObject: '', celestial: '', geographic: '' };

    function getState() {
        return global.CharacterEditorState || {};
    }

    function syncToState() {
        const state = getState();
        if (state.currentObjectAnchors !== undefined) {
            state.currentObjectAnchors = currentObjectAnchors;
        }
    }

    function init() {
        reset();
    }

    function reset() {
        currentObjectAnchors = { nearBody: '', farObject: '', celestial: '', geographic: '' };
        syncToState();
    }

    function loadFromCharacter(char) {
        if (!char || !char.congenital) return;
        const c = char.congenital;
        if (c.objectAnchors) {
            const hexagramName = c.hexagram?.name || '坎';
            const upperTri = c.hexagram?.upperTrigram || hexagramName.charAt(0) || '坎';
            currentObjectAnchors = {
                nearBody: c.objectAnchors.nearBody || '',
                farObject: c.objectAnchors.farObject || '',
                celestial: normalizeCelestial(c.objectAnchors.celestial, upperTri),
                geographic: c.objectAnchors.geographic || ''
            };
            syncToState();
        }
    }

    function render() {
        renderObjectAnchors();
    }

    function getData() {
        return {
            objectAnchors: { ...currentObjectAnchors }
        };
    }

    /**
     * 根据本命卦推导默认命星对象
     */
    function deriveDefaultCelestial(hexagramName) {
        const fullName = (hexagramName || '坎').trim();
        const hexagram = HEXAGRAM_TO_STAR_MAP[fullName] ? fullName : fullName.charAt(0);
        const star = HEXAGRAM_TO_STAR_MAP[hexagram] || HEXAGRAM_TO_STAR_MAP['坎'];
        const myGen = ELEMENT_GENERATES_FRONTEND[star.element];
        const myOver = ELEMENT_OVERCOMES_FRONTEND[star.element];
        const genMe = Object.entries(ELEMENT_GENERATES_FRONTEND).find(([, v]) => v === star.element)?.[0];
        const overMe = Object.entries(ELEMENT_OVERCOMES_FRONTEND).find(([, v]) => v === star.element)?.[0];
        return {
            star: { ...star },
            bond: {
                acquiredAt: '出生时刻',
                manifestation: `${star.position}方星隐现，${star.name}(${star.alias})与${hexagram}卦遥相呼应`,
                strength: 0.5
            },
            resonance: {
                year:  {
                    boost: [genMe, myGen, hexagram, '太岁'].filter(Boolean),
                    suppress: [overMe, myOver].filter(Boolean),
                    description: `流年气运：${star.element}命逢${genMe ? genMe + '年则气势如虹' : '旺年则顺'}，${overMe ? '遇' + overMe + '年需藏锋守拙' : '衰年宜守不宜攻'}`
                },
                month: {
                    boost: [myGen, star.position, '月令'].filter(Boolean),
                    suppress: [overMe].filter(Boolean),
                    description: `流月节律：${star.position || ''}方来气时命星最亮，${star.element}气得令则诸事皆宜`
                },
                day:   {
                    boost: [star.element, hexagram].filter(Boolean),
                    suppress: [overMe].filter(Boolean),
                    description: `流日回响：日辰与${hexagram}卦相应时，命星共振增强`
                },
                hour:  {
                    boost: [genMe, '子时', '午时'].filter(Boolean),
                    suppress: ['亥时', '巳时'].filter(Boolean),
                    description: `时辰微光：${star.element}气旺之时（子/午）命星微明，可察天机`
                }
            },
            jupiter: { currentPosition: null, effect: null }
        };
    }

    /**
     * 确保 celestial 是对象格式（兼容旧版字符串）
     */
    function normalizeCelestial(celestial, hexagramName) {
        if (!celestial) return deriveDefaultCelestial(hexagramName);
        if (typeof celestial === 'string') {
            const hex = celestial.trim() || hexagramName || '坎';
            return deriveDefaultCelestial(hex);
        }
        if (typeof celestial === 'object' && !celestial.star) {
            const hex = celestial.hexagram || celestial.name || hexagramName || '坎';
            const derived = deriveDefaultCelestial(hex);
            return { ...derived, ...celestial };
        }
        return celestial;
    }

    function updateCelestialStar(field, value) {
        if (!currentObjectAnchors.celestial) currentObjectAnchors.celestial = deriveDefaultCelestial('坎');
        currentObjectAnchors.celestial.star[field] = value;
        syncToState();
    }

    function updateCelestialBond(field, value) {
        if (!currentObjectAnchors.celestial) currentObjectAnchors.celestial = deriveDefaultCelestial('坎');
        currentObjectAnchors.celestial.bond[field] = value;
        syncToState();
    }

    function updateCelestialResonance(dim, field, value) {
        if (!currentObjectAnchors.celestial) currentObjectAnchors.celestial = deriveDefaultCelestial('坎');
        if (!currentObjectAnchors.celestial.resonance[dim]) currentObjectAnchors.celestial.resonance[dim] = {};
        if (field === 'boost' || field === 'suppress') {
            currentObjectAnchors.celestial.resonance[dim][field] = value.split(',').map(s => s.trim()).filter(Boolean);
        } else {
            currentObjectAnchors.celestial.resonance[dim][field] = value;
        }
        syncToState();
    }

    function updateCelestialJupiter(field, value) {
        if (!currentObjectAnchors.celestial) currentObjectAnchors.celestial = deriveDefaultCelestial('坎');
        currentObjectAnchors.celestial.jupiter[field] = value || null;
        syncToState();
    }

    function autoDeriveCelestial() {
        const trigram = (global.CharacterEditorHexagram && global.CharacterEditorHexagram.selectedUpperTrigram)
            || document.getElementById('charHexagramUpper')?.value
            || '坎';
        currentObjectAnchors.celestial = deriveDefaultCelestial(trigram);
        syncToState();
        renderObjectAnchors();
    }

    function renderObjectAnchors() {
        const container = document.getElementById('objectAnchorsEditor');
        if (!container) return;

        const cel = currentObjectAnchors.celestial || {};
        const star = cel.star || {};
        const bond = cel.bond || {};
        const resonance = cel.resonance || {};
        const jupiter = cel.jupiter || {};

        const starCard = star.name ? `
            <div style="background:linear-gradient(135deg,rgba(138,109,59,0.2),rgba(79,70,229,0.1));border:1px solid rgba(138,109,59,0.4);border-radius:10px;padding:12px;margin-bottom:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                    <span style="font-weight:bold;color:var(--primary-light);font-size:14px;">⭐ ${escapeHtml(star.name)}</span>
                    <span style="font-size:11px;color:var(--text-secondary);">${escapeHtml(star.alias || '')} · ${escapeHtml(star.element || '')} · ${escapeHtml(star.position || '')}</span>
                </div>
                <div style="display:flex;gap:12px;font-size:11px;color:var(--text-secondary);flex-wrap:wrap;">
                    <span>卦：${escapeHtml(star.hexagram || '')}</span>
                    <span>性：${escapeHtml(star.nature || '')}</span>
                    <span>辉：${escapeHtml(star.brightness || '')}</span>
                </div>
            </div>
        ` : '<div style="color:var(--text-secondary);font-size:12px;margin-bottom:12px;">尚未设定命星，点击下方按钮根据本命卦自动推导</div>';

        const dimHtml = (dim, label) => {
            const cfg = resonance[dim] || {};
            return `
            <div style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;padding:8px;margin-bottom:6px;" data-celestial-resonance-dim="${dim}">
                <div style="font-size:11px;color:var(--primary-light);margin-bottom:4px;font-weight:500;">${label}</div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:4px;">
                    <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;"
                        value="${escapeHtml((cfg.boost || []).join(', '))}"
                        data-celestial-resonance-field="boost"
                        placeholder="增益标签，逗号分隔">
                    <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;"
                        value="${escapeHtml((cfg.suppress || []).join(', '))}"
                        data-celestial-resonance-field="suppress"
                        placeholder="压制标签，逗号分隔">
                </div>
                <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;"
                    value="${escapeHtml(cfg.description || '')}"
                    data-celestial-resonance-field="description"
                    placeholder="共振描述">
            </div>`;
        };

        container.innerHTML = `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px;">
                <div class="form-group">
                    <label style="font-size:11px;color:var(--text-secondary);">近取诸身</label>
                    <textarea class="form-textarea" rows="2" data-object-anchor-field="nearBody"
                        placeholder="耳能辨步频；脊柱微曲...">${escapeHtml(currentObjectAnchors.nearBody || '')}</textarea>
                </div>
                <div class="form-group">
                    <label style="font-size:11px;color:var(--text-secondary);">远取诸物</label>
                    <textarea class="form-textarea" rows="2" data-object-anchor-field="farObject"
                        placeholder="无水之缸；断剑；霜...">${escapeHtml(currentObjectAnchors.farObject || '')}</textarea>
                </div>
            </div>

            <!-- 命星系统 -->
            <div style="background:rgba(0,0,0,0.15);border:1px solid rgba(138,109,59,0.3);border-radius:12px;padding:16px;margin-bottom:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
                    <h5 style="color:var(--primary-light);margin:0;font-size:13px;">⭐ 命星系统（天文气象）</h5>
                    <button type="button" class="btn btn-sm btn-secondary" data-char-action="autoDeriveCelestial"
                        title="根据当前本命卦自动推导默认命星">🔮 根据本命卦推导</button>
                </div>

                ${starCard}

                <!-- 命星本体编辑 -->
                <details style="margin-bottom:10px;">
                    <summary style="cursor:pointer;color:var(--text-secondary);font-size:11px;padding:4px 0;">⚙️ 命星本体</summary>
                    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:6px;">
                        <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;" value="${escapeHtml(star.name || '')}"
                            data-celestial-star-field="name" placeholder="命星全称">
                        <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;" value="${escapeHtml(star.alias || '')}"
                            data-celestial-star-field="alias" placeholder="别名">
                        <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;" value="${escapeHtml(star.element || '')}"
                            data-celestial-star-field="element" placeholder="五行">
                        <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;" value="${escapeHtml(star.hexagram || '')}"
                            data-celestial-star-field="hexagram" placeholder="对应卦">
                        <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;" value="${escapeHtml(star.nature || '')}"
                            data-celestial-star-field="nature" placeholder="性">
                        <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;" value="${escapeHtml(star.position || '')}"
                            data-celestial-star-field="position" placeholder="方位">
                    </div>
                </details>

                <!-- 羁绊 -->
                <details style="margin-bottom:10px;">
                    <summary style="cursor:pointer;color:var(--text-secondary);font-size:11px;padding:4px 0;">🔗 结缘关系（bond）</summary>
                    <div style="display:grid;grid-template-columns:1fr 2fr;gap:6px;margin-top:6px;">
                        <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;" value="${escapeHtml(bond.acquiredAt || '')}"
                            data-celestial-bond-field="acquiredAt" placeholder="结缘时刻">
                        <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;" value="${escapeHtml(bond.manifestation || '')}"
                            data-celestial-bond-field="manifestation" placeholder="显化征兆">
                    </div>
                    <div style="margin-top:6px;">
                        <label style="font-size:11px;color:var(--text-secondary);">羁绊强度: <span id="bondStrengthLabel">${(bond.strength ?? 0.5).toFixed(2)}</span></label>
                        <input type="range" min="0" max="1" step="0.01" value="${bond.strength ?? 0.5}"
                            data-celestial-bond-field="strength" style="width:100%;">
                    </div>
                </details>

                <!-- 共振规则 -->
                <details style="margin-bottom:10px;">
                    <summary style="cursor:pointer;color:var(--text-secondary);font-size:11px;padding:4px 0;">📳 四柱共振规则</summary>
                    <div style="margin-top:6px;">
                        ${dimHtml('year', '年级共振')}
                        ${dimHtml('month', '月级共振')}
                        ${dimHtml('day', '日级共振')}
                        ${dimHtml('hour', '辰级共振')}
                    </div>
                </details>

                <!-- 岁星 -->
                <details>
                    <summary style="cursor:pointer;color:var(--text-secondary);font-size:11px;padding:4px 0;">🪐 岁星影响</summary>
                    <div style="display:grid;grid-template-columns:1fr 2fr;gap:6px;margin-top:6px;">
                        <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;" value="${escapeHtml(jupiter.currentPosition || '')}"
                            data-celestial-jupiter-field="currentPosition" placeholder="岁星位置">
                        <input type="text" class="form-input" style="font-size:11px;padding:4px 6px;" value="${escapeHtml(jupiter.effect || '')}"
                            data-celestial-jupiter-field="effect" placeholder="影响描述">
                    </div>
                </details>
            </div>

            <div class="form-group">
                <label style="font-size:11px;color:var(--text-secondary);">地理方位</label>
                <input type="text" class="form-input" value="${escapeHtml(currentObjectAnchors.geographic || '')}"
                    data-object-anchor-field="geographic" placeholder="第七峰大殿北角；暗处...">
            </div>
        `;
    }

    const CharacterEditorCelestial = {
        init: init,
        reset: reset,
        loadFromCharacter: loadFromCharacter,
        render: render,
        getData: getData,
        deriveDefaultCelestial: deriveDefaultCelestial,
        normalizeCelestial: normalizeCelestial,
        autoDeriveCelestial: autoDeriveCelestial,
        updateCelestialStar: updateCelestialStar,
        updateCelestialBond: updateCelestialBond,
        updateCelestialResonance: updateCelestialResonance,
        updateCelestialJupiter: updateCelestialJupiter,
        renderObjectAnchors: renderObjectAnchors,
        get currentObjectAnchors() { return currentObjectAnchors; },
        set currentObjectAnchors(v) { currentObjectAnchors = v; syncToState(); }
    };

    global.CharacterEditorCelestial = CharacterEditorCelestial;
})(typeof window !== 'undefined' ? window : this);
