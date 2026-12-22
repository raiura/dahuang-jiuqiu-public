/**
 * SETTINGS · DATAHEALTH 2026-12-21
 * 设置 → 导入导出 · 「故事包引用体检」只读可视化。
 *
 * 只调用 GET /api/book/story-health（verifyToken），把后端同源体检结果渲染成：
 *   状态徽标 / 四项指标 / 合法排除 / 按 owner 分组的阻断引用与样本。
 * 不提供清理写口、不改数据、不生成 ZIP。
 */
(function (global) {
    'use strict';

    var state = { loading: false, hasLoaded: false, lastData: null };

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function num(value) {
        var n = Number(value || 0);
        return Number.isFinite(n) ? n.toLocaleString('zh-CN') : '0';
    }

    function formatTime(iso) {
        if (!iso) return '—';
        var d = new Date(iso);
        return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-CN', { hour12: false });
    }

    function extractStoryHealthData(payload) {
        if (!payload || payload.success !== true || !payload.data) {
            var message = payload && payload.message ? payload.message : '返回形状不符';
            throw new Error(message);
        }
        var data = payload.data;
        if (data.format !== 'dhjq-story-health' || !data.summary || typeof data.summary.referenceChecked !== 'number' || !Array.isArray(data.groups)) {
            throw new Error('返回形状不符（不是故事包体检结果）');
        }
        return data;
    }

    function isStoryHealthReady(data) {
        var s = (data && data.summary) || {};
        return !!data && data.status === 'ready' && Number(s.unresolvedGroups || 0) === 0 && Number(s.unresolvedReferences || 0) === 0;
    }

    function renderStoryHealthHtml(data) {
        var s = data.summary || {};
        var ready = isStoryHealthReady(data);
        var scope = data.scope || {};
        var groups = Array.isArray(data.groups) ? data.groups : [];

        var html = '';
        html += '<div class="story-health-banner ' + (ready ? 'is-ready' : 'is-blocked') + '">';
        html += '<div class="story-health-banner__title">' + (ready ? '✅ 引用完整' : '⛔ 发现会阻断导出的未解析引用') + '</div>';
        html += '<div class="story-health-banner__desc">' + (ready
            ? '没有发现会阻断导出的未解析引用；完整导出预检与打包仍以导出器为准。'
            : '这些引用会让导出器 fail-closed。请先核对归属或处理孤儿引用，再重新导出。') + '</div>';
        html += '</div>';

        html += '<div class="story-health-metrics">';
        html += '<div class="story-health-metric"><span class="story-health-metric__label">引用检查</span><strong>' + num(s.referenceChecked) + '</strong><small>已解析 ' + num(s.referenceResolved) + ' · 未解析 ' + num(s.unresolvedReferences) + '</small></div>';
        html += '<div class="story-health-metric"><span class="story-health-metric__label">故事模板叙事</span><strong>' + num(s.chronicleTemplate) + '</strong><small>chronicle-v2 · saveId=__template__</small></div>';
        html += '<div class="story-health-metric ' + (ready ? '' : 'is-alert') + '"><span class="story-health-metric__label">阻断引用</span><strong>' + num(s.unresolvedGroups) + ' 组 / ' + num(s.unresolvedReferences) + ' 条</strong><small>涉及 ' + num(s.unresolvedDocs) + ' 条文档</small></div>';
        html += '<div class="story-health-metric"><span class="story-health-metric__label">合法排除（不阻断）</span><strong>' + num(s.excludedTestDocs) + ' / ' + num(s.excludedNonBookDocs) + '</strong><small>测试身份 / 非书归属（导出器既有规则）</small></div>';
        html += '</div>';

        if (!ready) {
            html += '<div class="story-health-groups">';
            if (groups.length === 0) {
                html += '<div class="story-health-empty">体检报告说被阻断，但没有返回分组明细；请重新体检。</div>';
            }
            groups.forEach(function (g) {
                var samples = Array.isArray(g.samples) ? g.samples : [];
                html += '<section class="story-health-group">';
                html += '<div class="story-health-group__head">';
                html += '<div class="story-health-group__main"><span class="story-health-chip">阻断</span>';
                html += '<span class="story-health-field">' + escapeHtml(g.field || '未知字段') + '</span>';
                html += '<code class="story-health-value">' + escapeHtml(g.value || '（空值）') + '</code></div>';
                html += '<span class="story-health-count">' + num(g.count) + ' 条</span>';
                html += '</div>';
                html += '<div class="story-health-group__meta">';
                html += 'collection: <code>' + escapeHtml(g.collection || '') + '</code>';
                if (g.ownerType) html += ' · ownerType: <code>' + escapeHtml(g.ownerType) + '</code>';
                if (g.ownerId) html += ' · ownerId: <code>' + escapeHtml(g.ownerId) + '</code>';
                html += '</div>';
                if (samples.length) {
                    html += '<ul class="story-health-samples">';
                    samples.forEach(function (sample) {
                        html += '<li>';
                        if (sample.ageTag) html += '<span class="story-health-age">' + escapeHtml(sample.ageTag) + '</span>';
                        html += '<span class="story-health-summary">' + escapeHtml(sample.summary || '（无摘要）') + '</span>';
                        html += '<code class="story-health-id">' + escapeHtml(sample.entryId || sample.id || '') + '</code>';
                        html += '</li>';
                    });
                    html += '</ul>';
                }
                html += '</section>';
            });
            html += '</div>';
            html += '<p class="story-health-readonly-note">当前为只读体检：本页不提供清理按钮，也不改数据。清理须另经确认/备份流程。</p>';
        }

        if (data.counts && typeof data.counts === 'object') {
            var countParts = Object.keys(data.counts).map(function (k) {
                return escapeHtml(k) + ' ' + num(data.counts[k]);
            });
            html += '<details class="story-health-counts"><summary>查看本次计入的集合计数</summary><div class="story-health-counts__grid">' + countParts.join('') + '</div></details>';
        }

        html += '<div class="story-health-meta">' +
            '范围 <code>' + escapeHtml(scope.gameId || '—') + '</code>' +
            ' · 书 <code>' + escapeHtml(scope.storyId || '—') + '</code>' +
            ' · <code>' + escapeHtml(scope.storyVersion || '—') + '</code>' +
            ' · 生成于 ' + escapeHtml(formatTime(data.generatedAt)) +
            '</div>';
        return html;
    }

    function setStatus(text, isError) {
        var el = document.getElementById('storyHealthStatus');
        if (!el) return;
        el.textContent = text || '';
        el.classList.toggle('is-error', !!isError);
    }

    function setBadge(text, kind) {
        var el = document.getElementById('storyHealthBadge');
        if (!el) return;
        el.textContent = text;
        el.className = 'story-health-badge ' + (kind || 'is-idle');
    }

    async function runStoryHealth() {
        if (state.loading) return state.lastData;
        var btn = document.getElementById('storyHealthRunBtn');
        var result = document.getElementById('storyHealthResult');
        var oldText = btn ? btn.textContent : '';
        state.loading = true;
        if (btn) { btn.disabled = true; btn.textContent = '⏳ 体检中…'; }
        setBadge('体检中', 'is-loading');
        setStatus('正在读取模板叙事与引用…', false);
        try {
            var base = (typeof global.getAPIBase === 'function' ? global.getAPIBase()
                : (global.APP_CONFIG && global.APP_CONFIG.API_BASE) || (global.location.origin + '/api')).replace(/\/$/, '');
            var headers = (typeof global.getAuthHeaders === 'function' ? global.getAuthHeaders() : {});
            var response = await fetch(base + '/book/story-health', { method: 'GET', headers: headers, cache: 'no-store' });
            var payload = null;
            try { payload = await response.json(); } catch (_) { payload = null; }
            if (!response.ok) throw new Error((payload && payload.message) || ('HTTP ' + response.status));
            var data = extractStoryHealthData(payload);
            state.hasLoaded = true;
            state.lastData = data;
            var isReady = isStoryHealthReady(data);
            if (result) {
                result.hidden = false;
                result.innerHTML = renderStoryHealthHtml(data);
            }
            setBadge(isReady ? '通过' : '有阻断', isReady ? 'is-ready' : 'is-blocked');
            setStatus('体检完成 · ' + formatTime(data.generatedAt), false);
            return data;
        } catch (error) {
            if (result) {
                result.hidden = false;
                result.innerHTML = '<div class="story-health-banner is-error"><div class="story-health-banner__title">体检失败</div><div class="story-health-banner__desc">' + escapeHtml(error && error.message ? error.message : '未知错误') + '</div></div>';
            }
            setBadge('体检失败', 'is-error');
            setStatus('故事包引用体检失败：' + (error && error.message ? error.message : '未知错误'), true);
            if (global.console && typeof global.console.error === 'function') global.console.error('[Settings] 故事包引用体检失败:', error);
            return null;
        } finally {
            state.loading = false;
            if (btn) { btn.disabled = false; btn.textContent = oldText || '🩺 开始体检'; }
        }
    }

    function initStoryHealth() {
        var btn = document.getElementById('storyHealthRunBtn');
        if (btn && !btn.__storyHealthBound) {
            btn.__storyHealthBound = true;
            btn.addEventListener('click', function (ev) {
                if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
                runStoryHealth();
            });
        }
        if (!state.pageListenerBound) {
            state.pageListenerBound = true;
            global.addEventListener('settings:pageChanged', function (ev) {
                var page = ev && ev.detail && ev.detail.page;
                if (page === 'import-export' && !state.hasLoaded && !state.loading) runStoryHealth();
            });
        }
        var page = document.getElementById('page-import-export');
        if (page && page.classList.contains('active') && !state.hasLoaded && !state.loading) runStoryHealth();
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initStoryHealth);
        else initStoryHealth();
    }

    var api = {
        runStoryHealth: runStoryHealth,
        renderStoryHealthHtml: renderStoryHealthHtml,
        extractStoryHealthData: extractStoryHealthData,
        isStoryHealthReady: isStoryHealthReady,
        escapeHtml: escapeHtml,
        state: state,
    };
    if (global) global.SettingsStoryHealth = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
