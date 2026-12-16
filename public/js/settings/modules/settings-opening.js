/**
 * ★G-2 Settings Opening Editor Module
 * 职责：总览页「开场编排」卡——加载/编辑/预览/保存 config.opening（真库优先）。
 * 纪律：零内联事件（data-action + 本模块 bind）；不碰世界信息 4 字段保存链；无 game 静默空态。
 */
(function () {
    'use strict';

    const state = {
        gameId: null,
        opening: null,
        meta: null,
        selected: 0,
        preview: false
    };

    const SAMPLE_SCENE = '出生地示例';

    function $(sel, root) { return (root || document).querySelector(sel); }
    function $$(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function toast(msg, type) {
        if (typeof window.showToast === 'function') { window.showToast(msg, type || 'info'); return; }
        console.log('[OpeningEditor]', msg);
    }

    function sourceLabel(source) {
        return { live: '来源：本书', template: '来源：模板', legacy: '来源：旧配置（只读）', none: '来源：无' }[source] || '来源：未知';
    }

    function renderBadge() {
        const el = $('#openingSourceBadge');
        if (el && state.meta) el.textContent = sourceLabel(state.meta.source);
    }

    function instanceTitle(inst, idx) {
        const m = inst.match || {};
        let matchText = '未配匹配';
        if (m.any === true) matchText = '通用型（任何出生地）';
        else if (m.sceneId) matchText = m.sceneId;
        else if (Array.isArray(m.scenePrefixes) && m.scenePrefixes.length) matchText = '前缀：' + m.scenePrefixes.join(' / ');
        return `${idx + 1}. ${inst.id || '(无 id)'} · ${matchText}`;
    }

    function render() {
        const root = $('#openingEditorRoot');
        if (!root) return;
        if (!state.opening || !Array.isArray(state.opening.sequence) || !state.opening.sequence.length) {
            root.innerHTML = '<p class="form-hint">暂无开场配置（保存世界后可在本页编排开场）。</p>';
            return;
        }
        const list = state.opening.sequence.map((inst, idx) => (
            `<button type="button" class="btn btn-sm ${idx === state.selected ? 'btn-primary' : 'btn-secondary'}"
                data-inst="${idx}" style="margin:0 6px 6px 0;text-align:left;">${escapeHtml(instanceTitle(inst, idx))}</button>`
        )).join('');
        const inst = state.opening.sequence[state.selected] || {};
        const m = inst.match || {};
        const screens = Array.isArray(inst.screens) ? inst.screens : [];
        const beads = Array.isArray(inst.beads) ? inst.beads : [];
        const editable = !state.meta || state.meta.editable !== false;

        const screensHtml = screens.map((s, i) => `
            <div class="form-group" data-screen="${i}">
                <label class="form-label">屏 ${i + 1}（text）</label>
                <textarea class="form-textarea" data-screen-text="${i}" rows="3" ${editable ? '' : 'readonly'}>${escapeHtml(s.text || '')}</textarea>
                <div style="display:flex;gap:8px;margin-top:6px;">
                    <input class="form-input" data-screen-speaker="${i}" placeholder="speaker（可空）" value="${escapeHtml(s.speaker || '')}" ${editable ? '' : 'readonly'}>
                    <input class="form-input" data-screen-cg="${i}" placeholder="emotionCG（可空）" value="${escapeHtml(s.emotionCG || '')}" ${editable ? '' : 'readonly'}>
                </div>
            </div>`).join('');

        const beadsHtml = beads.map((b, i) => {
            const readonly = b.role !== 'scene';
            return `
            <div class="form-group" data-bead="${i}" style="border-top:1px dashed rgba(216,207,192,.2);padding-top:8px;">
                <label class="form-label">珠 ${i + 1} · ${escapeHtml(b.key || '')} · role=${escapeHtml(b.role || '')} · ${escapeHtml(b.eventType || '')}${readonly ? '（只读·依赖角色/初见）' : ''}</label>
                <input class="form-input" data-bead-title="${i}" placeholder="title" value="${escapeHtml(b.title || '')}" ${editable && !readonly ? '' : 'readonly'}>
                <input class="form-input" data-bead-summary="${i}" placeholder="summary" value="${escapeHtml(b.summary || '')}" style="margin-top:6px;" ${editable && !readonly ? '' : 'readonly'}>
                <textarea class="form-textarea" data-bead-flesh="${i}" rows="4" placeholder="flesh（注入正文；支持 {{startScene}}）" style="margin-top:6px;" ${editable && !readonly ? '' : 'readonly'}>${escapeHtml(b.flesh || '')}</textarea>
            </div>`;
        }).join('');

        const previewHtml = state.preview ? `
            <div class="card" style="margin-top:12px;"><div class="card-body">
                <div class="form-label">预览（示例出生地=${escapeHtml(SAMPLE_SCENE)}；权威变量替换在物化器/播放器）</div>
                <div style="white-space:pre-wrap;line-height:1.8;">${escapeHtml(screens.map((s) => String(s.text || '').replace(/\{\{\s*startScene\s*\}\}/g, SAMPLE_SCENE)).join('\n\n'))}</div>
            </div></div>` : '';

        root.innerHTML = `
            <div style="display:flex;flex-wrap:wrap;margin-bottom:12px;">${list}</div>
            <div class="form-group">
                <label class="form-label">匹配</label>
                <input class="form-input" data-match-sceneid placeholder="sceneId（精确）" value="${escapeHtml(m.sceneId || '')}" ${editable ? '' : 'readonly'}>
                <input class="form-input" data-match-prefixes placeholder="scenePrefixes（逗号分隔）" value="${escapeHtml((m.scenePrefixes || []).join(','))}" style="margin-top:6px;" ${editable ? '' : 'readonly'}>
                <label class="form-label" style="margin-top:6px;"><input type="checkbox" data-match-any ${m.any === true ? 'checked' : ''} ${editable ? '' : 'disabled'}> 通用型（match.any · 必须排末位）</label>
            </div>
            <div class="form-group">
                <label class="form-label">展示屏</label>
                ${screensHtml || '<p class="form-hint">无屏</p>'}
            </div>
            <div class="form-group">
                <label class="form-label">事实珠</label>
                ${beadsHtml || '<p class="form-hint">无珠</p>'}
            </div>
            ${previewHtml}`;
    }

    function collect() {
        if (!state.opening || !state.meta || state.meta.editable === false) return state.opening;
        const seq = JSON.parse(JSON.stringify(state.opening.sequence));
        const inst = seq[state.selected] || {};
        inst.match = inst.match || {};
        inst.match.sceneId = ($('[data-match-sceneid]') || {}).value || undefined;
        const prefixes = (($('[data-match-prefixes]') || {}).value || '').split(',').map((s) => s.trim()).filter(Boolean);
        inst.match.scenePrefixes = prefixes.length ? prefixes : undefined;
        inst.match.any = !!(($('[data-match-any]') || {}).checked);
        if (!inst.match.sceneId) delete inst.match.sceneId;
        if (!inst.match.scenePrefixes) delete inst.match.scenePrefixes;
        if (inst.match.any !== true) delete inst.match.any;
        (inst.screens || []).forEach((s, i) => {
            const text = $(`[data-screen-text="${i}"]`);
            const speaker = $(`[data-screen-speaker="${i}"]`);
            const cg = $(`[data-screen-cg="${i}"]`);
            if (text) s.text = text.value;
            if (speaker) s.speaker = speaker.value || null;
            if (cg) s.emotionCG = cg.value || null;
        });
        (inst.beads || []).forEach((b, i) => {
            if (b.role !== 'scene') return;
            const title = $(`[data-bead-title="${i}"]`);
            const summary = $(`[data-bead-summary="${i}"]`);
            const flesh = $(`[data-bead-flesh="${i}"]`);
            if (title) b.title = title.value;
            if (summary) b.summary = summary.value;
            if (flesh) b.flesh = flesh.value;
        });
        state.opening.sequence = seq;
        return state.opening;
    }

    async function save() {
        if (!state.gameId) { toast('先保存世界，再编排开场', 'error'); return; }
        if (!state.meta || state.meta.editable === false) { toast('当前开场来源不可编辑（' + sourceLabel(state.meta && state.meta.source) + '）', 'error'); return; }
        try {
            const body = collect();
            const resp = await window.API.put(`/games/${state.gameId}/opening`, {
                version: body.version || 2,
                sequence: body.sequence
            });
            if (resp && resp.success === false) throw new Error(resp.message || '保存失败');
            state.meta = { ...(state.meta || {}), source: 'live', editable: true };
            renderBadge();
            toast('开场编排已保存', 'success');
        } catch (e) {
            toast('保存开场失败：' + (e && e.message ? e.message : e), 'error');
        }
    }

    function preview() {
        collect();
        state.preview = !state.preview;
        render();
    }

    function bind() {
        document.addEventListener('click', (e) => {
            const t = e.target.closest('[data-action="openingSave"],[data-action="openingPreview"],[data-inst]');
            if (!t) return;
            const action = t.getAttribute('data-action');
            if (action === 'openingSave') { e.preventDefault(); save(); return; }
            if (action === 'openingPreview') { e.preventDefault(); preview(); return; }
            const idx = Number(t.getAttribute('data-inst'));
            if (Number.isInteger(idx)) {
                collect();
                state.selected = idx;
                state.preview = false;
                render();
            }
        });
    }

    /**
     * 唯一入口（settings-core.js 在 GET /games/:id/edit 后调用）
     * @param {{game?:Object, characters?:Array, openingMeta?:Object}} payload
     */
    window.initOpeningEditor = async function initOpeningEditor(payload) {
        try {
            const game = payload && payload.game;
            const meta = payload && payload.openingMeta;
            if (!game || !game._id) {
                // 创建模式/加载失败 ⇒ 明确空态（不留「加载中…」）
                const root = $('#openingEditorRoot');
                if (root) root.innerHTML = '<p class="form-hint">开场编排需先加载可编辑的世界（创建模式或加载失败时不显示编辑面）。</p>';
                const badge = $('#openingSourceBadge');
                if (badge) badge.textContent = '来源：未加载';
                return;
            }
            state.gameId = game._id;
            state.meta = meta || null;
            const opening = game.config && game.config.opening;
            if (!opening || !Array.isArray(opening.sequence) || !opening.sequence.length) {
                const root = $('#openingEditorRoot');
                if (root) root.innerHTML = '<p class="form-hint">暂无开场配置（模板未提供，或该书尚未保存开场）。</p>';
                renderBadge();
                return;
            }
            state.opening = opening;
            state.selected = 0;
            state.preview = false;
            renderBadge();
            render();
        } catch (e) {
            // 静默降级：不影响 settings 其它页（?id=test smoke 要求零致命错）
            console.warn('[OpeningEditor] 初始化失败（不影响其它页）:', e && e.message);
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }
})();
