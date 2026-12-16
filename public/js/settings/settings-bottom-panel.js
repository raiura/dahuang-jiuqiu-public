/**
 * Settings Bottom Panel
 * V3 六区工作台：底部预览/日志/测试面板，默认折叠。
 *
 * 职责：
 *   1. 提供预览、日志、测试三个子页签。
 *   2. 预览页显示当前功能域上下文或选中对象摘要。
 *   3. 日志页作为 settings 内部日志缓冲区，支持 `settings:log` 事件与 `log()` API。
 *   4. 测试页提供 Prompt/API 连通性测试入口（当前为占位，后续接入具体模块）。
 */
(function (global) {
    'use strict';

    const TAB_CONFIG = [
        { id: 'preview', label: '预览', icon: '👁️' },
        { id: 'logs', label: '日志', icon: '📋' },
        { id: 'tests', label: '测试', icon: '🧪' }
    ];

    const MAX_LOGS = 200;

    class BottomPanel {
        constructor(containerId, options = {}) {
            this.container = document.getElementById(containerId || 'bottomPanel');
            this.currentDomain = null;
            this.selectedObject = null;
            this.activeTab = 'preview';
            this.collapsed = true;
            this.logs = [];
        }

        init() {
            if (!this.container) {
                console.warn('[BottomPanel] Container not found');
                return;
            }
            this.collapsed = this.container.dataset.collapsed === 'true';
            this.render();
            this.attachEvents();
            this.syncFromDomainManager();
            this.log('底部面板已就绪', 'info');
        }

        render() {
            if (!this.container) return;
            this.container.innerHTML = `
                <div class="bottom-panel__tabs" id="bottomPanelTabs"></div>
                <div class="bottom-panel__toolbar" id="bottomPanelToolbar"></div>
                <div class="bottom-panel__body" id="bottomPanelBody"></div>
            `;
            this.elements = {
                tabs: this.container.querySelector('#bottomPanelTabs'),
                toolbar: this.container.querySelector('#bottomPanelToolbar'),
                body: this.container.querySelector('#bottomPanelBody')
            };
            this.renderTabs();
            this.renderToolbar();
            this.renderBody();
        }

        renderTabs() {
            if (!this.elements.tabs) return;
            this.elements.tabs.innerHTML = TAB_CONFIG.map(tab => `
                <div class="bottom-panel__tab ${tab.id === this.activeTab ? 'active' : ''}" data-tab="${tab.id}" data-action="switchBottomTab">
                    <span style="margin-right: 4px;">${tab.icon}</span>${tab.label}
                </div>
            `).join('');
        }

        renderToolbar() {
            if (!this.elements.toolbar) return;
            let html = '';
            if (this.activeTab === 'logs') {
                html = `
                    <button class="bottom-panel__tool-btn" data-action="clearLogs">清空</button>
                    <button class="bottom-panel__tool-btn" data-action="copyLogs">复制</button>
                `;
            } else if (this.activeTab === 'tests') {
                html = `
                    <button class="bottom-panel__tool-btn" data-action="testApi">测试 API 连通</button>
                    <button class="bottom-panel__tool-btn" data-action="testPrompt">测试 Prompt 渲染</button>
                    <button class="bottom-panel__tool-btn" data-action="testWorldbookMatch">测试世界书匹配</button>
                `;
            } else {
                html = `
                    <button class="bottom-panel__tool-btn" data-action="refreshPreview">刷新</button>
                `;
            }
            // 始终显示折叠按钮
            html += `<button class="bottom-panel__tool-btn bottom-panel__collapse-btn" data-action="toggleBottomPanel" title="折叠面板">▼</button>`;
            this.elements.toolbar.innerHTML = html;
        }

        renderBody() {
            if (!this.elements.body) return;
            switch (this.activeTab) {
                case 'preview':
                    this.elements.body.innerHTML = this.buildPreviewHtml();
                    break;
                case 'logs':
                    this.elements.body.innerHTML = this.buildLogsHtml();
                    break;
                case 'tests':
                    this.elements.body.innerHTML = this.buildTestsHtml();
                    break;
                default:
                    this.elements.body.innerHTML = '';
            }
        }

        buildPreviewHtml() {
            const domain = this.currentDomain || 'world';
            const domainTitle = this.getDomainTitle(domain);
            const obj = this.selectedObject;
            let html = `<div class="bottom-panel__preview-header">当前域：${domainTitle}</div>`;
            if (obj) {
                html += `
                    <div class="bottom-panel__preview-card">
                        <div class="bottom-panel__preview-title">${obj.icon || '◈'} ${this.escapeHtml(obj.title || obj.type || '选中对象')}</div>
                        <pre class="bottom-panel__preview-json">${this.escapeHtml(JSON.stringify(obj.data || {}, null, 2)).slice(0, 1200)}</pre>
                    </div>
                `;
            } else {
                const hints = {
                    world: '在此处预览世界概览与统计信息。',
                    character: '选择角色后，将显示其对话预览与 prompt 摘要。',
                    worldbook: '选择世界书条目后，将显示匹配结果与渲染效果。',
                    gallery: '选择 CG 后，将显示缩略图与触发条件。',
                    object: '选择应物后，将显示六态可视化。',
                    'time-space': '选择场景或时辰后，将显示时空上下文。',
                    prompt: '选择提示词模板后，将显示变量替换结果。',
                    'save-memory': '选择存档或记忆后，将显示详情与关联数据。',
                    'import-user': '导入导出与用户认证的实时反馈。',
                    player: '玩家配置、AI 参数与玩家角色摘要。'
                };
                html += `<div class="bottom-panel__empty">${hints[domain] || '选择对象以查看预览。'}</div>`;
            }
            return html;
        }

        buildLogsHtml() {
            if (this.logs.length === 0) {
                return '<div class="bottom-panel__empty">暂无日志</div>';
            }
            return `
                <div class="bottom-panel__log-list">
                    ${this.logs.slice().reverse().map(entry => `
                        <div class="bottom-panel__log-entry bottom-panel__log-entry--${entry.level}">
                            <span class="bottom-panel__log-time">${entry.time}</span>
                            <span class="bottom-panel__log-level">${entry.level.toUpperCase()}</span>
                            <span class="bottom-panel__log-msg">${this.escapeHtml(entry.message)}</span>
                        </div>
                    `).join('')}
                </div>
            `;
        }

        buildTestsHtml() {
            return `
                <div class="bottom-panel__test-grid">
                    <div class="bottom-panel__test-card" data-action="testApi">
                        <div class="bottom-panel__test-title">🔌 API 连通</div>
                        <div class="bottom-panel__test-desc">检查当前 AI 后端是否可达。</div>
                    </div>
                    <div class="bottom-panel__test-card" data-action="testPrompt">
                        <div class="bottom-panel__test-title">📝 Prompt 渲染</div>
                        <div class="bottom-panel__test-desc">使用当前角色/世界书变量渲染模板。</div>
                    </div>
                    <div class="bottom-panel__test-card" data-action="testWorldbookMatch">
                        <div class="bottom-panel__test-title">📖 世界书匹配</div>
                        <div class="bottom-panel__test-desc">输入测试文本，查看命中的世界书条目。</div>
                    </div>
                </div>
                <div class="bottom-panel__test-output" id="bottomPanelTestOutput"></div>
            `;
        }

        attachEvents() {
            if (!this.container) return;

            this.container.addEventListener('click', (e) => {
                const actionEl = e.target.closest('[data-action]');
                if (!actionEl) return;
                const action = actionEl.dataset.action;
                switch (action) {
                    case 'switchBottomTab':
                        this.switchTab(actionEl.dataset.tab);
                        break;
                    case 'toggleBottomPanel':
                        this.toggle();
                        break;
                    case 'clearLogs':
                        this.clearLogs();
                        break;
                    case 'copyLogs':
                        this.copyLogs();
                        break;
                    case 'refreshPreview':
                        this.renderBody();
                        this.log('预览已刷新', 'info');
                        break;
                    case 'testApi':
                        this.runTest('API 连通性测试');
                        break;
                    case 'testPrompt':
                        this.runTest('Prompt 渲染测试');
                        break;
                    case 'testWorldbookMatch':
                        this.runWorldbookMatchTest();
                        break;
                    case 'runWorldbookMatchSubmit':
                        this.runWorldbookMatchSubmit();
                        break;
                }
            });

            global.addEventListener('settings:domainChanged', (e) => {
                this.currentDomain = e && e.detail && e.detail.domain ? e.detail.domain : null;
                this.selectedObject = null;
                if (!this.collapsed) {
                    this.renderBody();
                }
            });

            global.addEventListener('settings:rightPanel:selectObject', (e) => {
                const detail = e && e.detail ? e.detail : null;
                if (detail) {
                    this.selectedObject = {
                        type: detail.type,
                        title: detail.title,
                        icon: detail.icon,
                        data: detail.data
                    };
                    if (!this.collapsed) {
                        this.renderBody();
                    }
                }
            });

            global.addEventListener('settings:log', (e) => {
                const detail = e && e.detail ? e.detail : {};
                this.log(detail.message, detail.level, detail.source);
            });
        }

        switchTab(tabId) {
            if (!TAB_CONFIG.some(t => t.id === tabId)) return;
            this.activeTab = tabId;
            this.renderTabs();
            this.renderToolbar();
            this.renderBody();
        }

        log(message, level = 'info', source = 'settings') {
            if (typeof message !== 'string') {
                try {
                    message = JSON.stringify(message);
                } catch (err) {
                    message = String(message);
                }
            }
            const entry = {
                time: new Date().toLocaleTimeString('zh-CN'),
                message: `[${source}] ${message}`,
                level: level || 'info'
            };
            this.logs.push(entry);
            if (this.logs.length > MAX_LOGS) {
                this.logs.shift();
            }
            if (!this.collapsed && this.activeTab === 'logs') {
                this.renderBody();
            }
        }

        clearLogs() {
            this.logs = [];
            this.renderBody();
        }

        copyLogs() {
            const text = this.logs.map(l => `${l.time} [${l.level.toUpperCase()}] ${l.message}`).join('\n');
            if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(() => {
                    this.log('日志已复制到剪贴板', 'info');
                }).catch(() => {
                    this.log('复制失败', 'warning');
                });
            } else {
                this.log('当前环境不支持剪贴板复制', 'warning');
            }
        }

        async runApiConnectivityTest() {
            const output = this.container.querySelector('#bottomPanelTestOutput');
            if (output) output.innerHTML = '<div class="bottom-panel__test-running">正在测试后端连通性...</div>';
            this.log('开始 API 连通性测试', 'info');
            const start = performance.now();
            try {
                const baseOrigin = (typeof window !== 'undefined') ? window.location.origin : '';
                const res = await fetch(`${baseOrigin}/health`, { method: 'GET', cache: 'no-cache' });
                const data = await res.json().catch(() => ({}));
                const latency = Math.round(performance.now() - start);
                const status = res.ok ? 'success' : 'error';
                const db = data.database || 'unknown';
                const version = data.version || '--';
                const msg = res.ok
                    ? `后端连通正常 · 延迟 ${latency}ms · 数据库 ${db} · 版本 ${version}`
                    : `后端返回异常 HTTP ${res.status}`;
                if (output) {
                    output.innerHTML = `<div class="bottom-panel__test-result bottom-panel__test-result--${status}">${msg}</div>`;
                }
                this.log(msg, status);
            } catch (err) {
                if (output) {
                    output.innerHTML = `<div class="bottom-panel__test-result bottom-panel__test-result--error">连通失败: ${this.escapeHtml(err.message || '未知错误')}</div>`;
                }
                this.log(`API 连通失败: ${err.message || '未知错误'}`, 'error');
            }
        }

        async runPromptRenderTest() {
            const output = this.container.querySelector('#bottomPanelTestOutput');
            if (output) output.innerHTML = '<div class="bottom-panel__test-running">正在渲染当前提示词...</div>';
            this.log('开始 Prompt 渲染测试', 'info');
            try {
                let rendered = '';
                let source = '未找到提示词编辑器';
                const pe = (typeof window !== 'undefined' && window.promptEditor) ? window.promptEditor : null;
                if (pe && typeof pe.buildFinalPrompt === 'function') {
                    rendered = pe.buildFinalPrompt();
                    source = '当前提示词模板';
                } else {
                    // SETTINGS-P2-2026-0722 Phase4：V1 控件已删，改读三卡新文本域
                    const systemTa = document.getElementById('pe_dialogueSystemPrompt');
                    const appendixTa = document.getElementById('pe_dialogueOutputAppendix');
                    const parts = [];
                    if (systemTa && systemTa.value) parts.push('system: ' + systemTa.value);
                    if (appendixTa && appendixTa.value) parts.push('appendix: ' + appendixTa.value);
                    rendered = parts.join('\n---\n');
                    if (rendered) source = '页面内提示词输入框';
                }
                const selected = this.selectedObject;
                const contextHint = selected ? `（当前选中: ${selected.title || selected.type || '对象'}）` : '（未选中对象）';
                const summary = rendered ? rendered.substring(0, 600) + (rendered.length > 600 ? '...' : '') : '无可用内容';
                if (output) {
                    output.innerHTML = `
                        <div class="bottom-panel__test-result bottom-panel__test-result--success">
                            <div style="margin-bottom:8px;">来源: ${source} ${contextHint}</div>
                            <pre style="white-space:pre-wrap;word-break:break-word;background:rgba(0,0,0,0.2);padding:10px;border-radius:6px;">${this.escapeHtml(summary)}</pre>
                        </div>
                    `;
                }
                this.log(`Prompt 渲染完成（来源: ${source}）`, 'info');
            } catch (err) {
                if (output) {
                    output.innerHTML = `<div class="bottom-panel__test-result bottom-panel__test-result--error">渲染失败: ${this.escapeHtml(err.message || '未知错误')}</div>`;
                }
                this.log(`Prompt 渲染失败: ${err.message || '未知错误'}`, 'error');
            }
        }

        async runWorldbookMatchTest() {
            const output = this.container.querySelector('#bottomPanelTestOutput');
            if (output) {
                output.innerHTML = `
                    <div class="bottom-panel__test-row" style="display:flex;gap:8px;margin-bottom:12px;">
                        <input type="text" id="bottomPanelWbInput" class="form-control" placeholder="输入测试文本，查看命中世界书条目..." style="flex:1;">
                        <button class="btn btn-primary" data-action="runWorldbookMatchSubmit">开始匹配</button>
                    </div>
                    <div id="bottomPanelWbResults"></div>
                `;
            }
            this.log('世界书匹配测试已就绪，请输入测试文本', 'info');
        }

        async runWorldbookMatchSubmit() {
            const input = this.container.querySelector('#bottomPanelWbInput');
            const resultsEl = this.container.querySelector('#bottomPanelWbResults');
            const text = input ? input.value.trim() : '';
            if (!text) {
                if (resultsEl) resultsEl.innerHTML = '<div class="bottom-panel__test-result bottom-panel__test-result--warning">请输入测试文本</div>';
                return;
            }
            if (resultsEl) resultsEl.innerHTML = '<div class="bottom-panel__test-running">正在匹配...</div>';
            this.log(`开始世界书匹配测试: "${text.substring(0, 80)}"`, 'info');
            try {
                let matched = [];
                let source = '未知';
                if (typeof worldbookManager !== 'undefined' && worldbookManager && typeof worldbookManager.detectTriggers === 'function') {
                    matched = worldbookManager.detectTriggers(text);
                    source = 'worldbookManager';
                } else if (typeof worldbookEngine !== 'undefined' && worldbookEngine && typeof worldbookEngine.detectTriggers === 'function') {
                    matched = worldbookEngine.detectTriggers(text);
                    source = 'worldbookEngine';
                }
                if (!Array.isArray(matched)) matched = [];
                if (resultsEl) {
                    if (matched.length === 0) {
                        resultsEl.innerHTML = '<div class="bottom-panel__test-result bottom-panel__test-result--warning">未命中任何条目</div>';
                    } else {
                        resultsEl.innerHTML = `
                            <div class="bottom-panel__test-result bottom-panel__test-result--success">命中 ${matched.length} 条条目（来源: ${source}）</div>
                            <ul style="margin:8px 0 0 0;padding-left:18px;font-size:13px;">
                                ${matched.map(m => `<li>${this.escapeHtml(m.name || m.title || m.id || '未命名')}</li>`).join('')}
                            </ul>
                        `;
                    }
                }
                this.log(`世界书匹配完成: ${matched.length} 条命中`, matched.length > 0 ? 'info' : 'warning');
            } catch (err) {
                if (resultsEl) {
                    resultsEl.innerHTML = `<div class="bottom-panel__test-result bottom-panel__test-result--error">匹配失败: ${this.escapeHtml(err.message || '未知错误')}</div>`;
                }
                this.log(`世界书匹配失败: ${err.message || '未知错误'}`, 'error');
            }
        }

        runTest(name) {
            this.switchTab('tests');
            this.log(`开始 ${name}`, 'info');
            if (name.includes('API')) {
                this.runApiConnectivityTest();
            } else if (name.includes('Prompt')) {
                this.runPromptRenderTest();
            } else if (name.includes('世界书')) {
                this.runWorldbookMatchTest();
            } else {
                const output = this.container.querySelector('#bottomPanelTestOutput');
                if (output) output.innerHTML = `<div class="bottom-panel__test-result">${name} 完成（占位结果）</div>`;
                this.log(`${name} 完成（占位）`, 'info');
            }
        }

        toggle() {
            this.setCollapsed(!this.collapsed);
        }

        setCollapsed(collapsed) {
            this.collapsed = !!collapsed;
            if (this.container) {
                this.container.dataset.collapsed = String(this.collapsed);
            }
            try {
                global.dispatchEvent(new CustomEvent('settings:bottomPanel:visibilityChanged', {
                    detail: { collapsed: this.collapsed }
                }));
            } catch (err) {
                // ignore
            }
            if (!this.collapsed) {
                this.renderBody();
            }
        }

        getDomainTitle(domain) {
            const manager = global.SettingsDomainManager;
            if (manager && typeof manager.list === 'function') {
                const found = manager.list().find(d => d.name === domain);
                if (found) return found.title || found.name;
            }
            return domain;
        }

        syncFromDomainManager() {
            const manager = global.SettingsDomainManager;
            if (manager && typeof manager.getCurrent === 'function') {
                this.currentDomain = manager.getCurrent();
            }
            this.renderBody();
        }

        escapeHtml(text) {
            if (typeof text !== 'string') return text;
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }
    }

    function initBottomPanel(options) {
        const panel = new BottomPanel(options && options.containerId ? options.containerId : 'bottomPanel', options);
        panel.init();
        global.settingsBottomPanel = panel;
        console.log('[BottomPanel] Initialized');
        return panel;
    }

    global.BottomPanel = BottomPanel;
    global.initBottomPanel = initBottomPanel;
})(typeof window !== 'undefined' ? window : this);
