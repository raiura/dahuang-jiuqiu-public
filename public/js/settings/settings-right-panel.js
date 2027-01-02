/**
 * Settings Right Panel
 * V3 六区工作台：右侧属性检查器，固定右侧、不可拖拽、可折叠。
 *
 * 职责：
 *   1. 根据当前功能域渲染域级上下文面板。
 *   2. 接收 `settings:rightPanel:selectObject` 事件或 `selectObject()` 调用，
 *      显示选中对象的属性编辑区（键值对形式）。
 *   3. 提供 collapse/expand/toggle 能力，并通过 `settings:rightPanel:visibilityChanged`
 *      通知布局自动调整。
 */
(function (global) {
    'use strict';

    const DOMAIN_ICONS = {
        world: '☰',
        character: '👤',
        worldbook: '📖',
        gallery: '🎨',
        object: '⚙️',
        'time-space': '🔮',
        prompt: '📜',
        'save-memory': '💾',
        'import-user': '🚪',
        system: '🌐',
        player: '🎮'
    };

    const DEFAULT_DOMAIN_CONTENT = {
        world() {
            const game = global.currentGame || {};
            return {
                title: '世界元信息',
                icon: '🌍',
                rows: [
                    { label: '世界名', value: game.name || '未命名世界' },
                    { label: '状态', value: game.status === 'published' ? '已发布' : '草稿' },
                    { label: '作者', value: game.authorName || game.author || '--' },
                    { label: '创建时间', value: formatDate(game.createdAt) },
                    { label: '更新时间', value: formatDate(game.updatedAt) }
                ]
            };
        },
        character() {
            const chars = global.characters || [];
            const editing = global.editingCharacterId ? chars.find(c => (c.id || c._id) === global.editingCharacterId) : null;
            if (editing) {
                return objectContent('角色属性', '👤', editing);
            }
            return {
                title: '角色域',
                icon: '👤',
                hint: '在左侧列表中选择角色，或进入角色编辑器以查看属性。',
                rows: [{ label: '已有角色', value: `${chars.length} 位` }]
            };
        },
        worldbook() {
            return {
                title: '世界书条目',
                icon: '📖',
                hint: '选择左侧条目以编辑关键词、匹配范围与内容。'
            };
        },
        gallery() {
            return {
                title: '图库资源',
                icon: '🖼️',
                hint: '选择 CG 资源以查看触发条件与元数据。'
            };
        },
        object() {
            return {
                title: '应物属性',
                icon: '⚙️',
                hint: '选择应物以查看六态、凝练进度与关联。'
            };
        },
        'time-space'() {
            return {
                title: '时空配置',
                icon: '🔮',
                hint: '时空配置直接在主编辑区完成（历法、场景、角色日程、天下大势）；该域不显示右侧属性面板。'
            };
        },
        prompt() {
            return {
                title: '提示词配置',
                icon: '📜',
                hint: '选择模板以查看变量、渲染范围与关联 AI 配置。'
            };
        },
        'save-memory'() {
            const save = getCurrentSave();
            return {
                title: '存档与记忆',
                icon: '💾',
                rows: [
                    { label: '当前存档', value: save ? (save.name || '未命名存档') : '未选择存档' },
                    { label: '记忆条目', value: '建设中' }
                ],
                hint: '管理玩家存档与记忆提示词。'
            };
        },
        'import-user'() {
            return {
                title: '导入与用户',
                icon: '🚪',
                rows: [
                    { label: '当前用户', value: global.currentUser?.username || global.user?.username || '--' }
                ],
                hint: '导入导出、数据迁移与用户认证相关设置。'
            };
        },
        player() {
            const save = getCurrentSave();
            return {
                title: '玩家与存档',
                icon: '🎮',
                rows: [
                    { label: '当前用户', value: global.currentUser?.username || global.user?.username || '--' },
                    { label: '当前存档', value: save ? (save.name || '未命名存档') : '未选择存档' },
                    { label: 'AI 配置', value: global.currentAIConfig?.name || '默认配置' }
                ]
            };
        },
        system() {
            return {
                title: '系统核心',
                icon: '🌐',
                hint: '基础设施与全局共享层，不在 Activity Bar 显示。'
            };
        }
    };

    function objectContent(title, icon, data) {
        const rows = Object.keys(data).slice(0, 8).map(key => ({
            label: key,
            value: formatValue(data[key])
        }));
        return { title, icon, rows };
    }

    function formatValue(value) {
        if (value === null || value === undefined) return '--';
        if (typeof value === 'object') {
            if (Array.isArray(value)) return `${value.length} 项`;
            return JSON.stringify(value).slice(0, 80);
        }
        return String(value).slice(0, 120);
    }

    function formatDate(date) {
        if (!date) return '--';
        try {
            return new Date(date).toLocaleString('zh-CN', {
                year: 'numeric', month: '2-digit', day: '2-digit',
                hour: '2-digit', minute: '2-digit'
            });
        } catch (err) {
            return '--';
        }
    }

    function getCurrentSave() {
        const selector = document.getElementById('saveSelector');
        if (!selector || !selector.value) return null;
        const saves = global.userSaves || [];
        return saves.find(s => (s.id || s._id) === selector.value) || null;
    }

    class RightPanel {
        constructor(containerId, options = {}) {
            this.container = document.getElementById(containerId || 'rightPanel');
            this.currentDomain = null;
            this.selectedObject = null;
            this.collapsed = true;
        }

        init() {
            if (!this.container) {
                console.warn('[RightPanel] Container not found');
                return;
            }
            this.collapsed = this.container.dataset.collapsed === 'true';
            this.render();
            this.attachEvents();
            this.syncFromDomainManager();
        }

        render() {
            if (!this.container) return;
            this.container.innerHTML = `
                <div class="right-panel__header">
                    <span class="right-panel__title" id="rightPanelTitle">属性检查器</span>
                    <button class="right-panel__toggle" id="rightPanelToggle" title="折叠/展开属性面板" aria-label="折叠/展开">
                        ${this.collapsed ? '◀' : '▶'}
                    </button>
                </div>
                <div class="right-panel__body" id="rightPanelBody"></div>
            `;
            this.elements = {
                title: this.container.querySelector('#rightPanelTitle'),
                body: this.container.querySelector('#rightPanelBody'),
                toggle: this.container.querySelector('#rightPanelToggle')
            };
            this.refresh();
        }

        refresh() {
            if (!this.elements || !this.elements.body) return;
            if (this.selectedObject) {
                this.renderObject(this.selectedObject);
            } else {
                this.renderDomainContext();
            }
        }

        renderDomainContext() {
            const name = this.currentDomain || this.getCurrentDomainName();
            const builder = DEFAULT_DOMAIN_CONTENT[name] || DEFAULT_DOMAIN_CONTENT.system;
            const content = typeof builder === 'function' ? builder() : builder;

            if (this.elements.title) {
                this.elements.title.textContent = `${content.icon || DOMAIN_ICONS[name] || '◈'} ${content.title || '属性检查器'}`;
            }

            let html = '';
            if (content.hint) {
                html += `<div class="right-panel__hint">${this.escapeHtml(content.hint)}</div>`;
            }
            if (content.rows && content.rows.length > 0) {
                html += `<div class="property-group">`;
                content.rows.forEach(row => {
                    html += `
                        <div class="property-row">
                            <span class="property-label">${this.escapeHtml(row.label)}</span>
                            <span class="property-value" title="${this.escapeHtml(row.value)}">${this.escapeHtml(row.value)}</span>
                        </div>
                    `;
                });
                html += `</div>`;
            }
            this.elements.body.innerHTML = html || '<div class="right-panel__empty">当前无选中对象</div>';
        }

        renderObject({ type, title, icon, data }) {
            if (this.elements.title) {
                this.elements.title.textContent = `${icon || '◈'} ${title || type || '对象属性'}`;
            }
            if (!data || typeof data !== 'object') {
                this.elements.body.innerHTML = '<div class="right-panel__empty">对象无属性数据</div>';
                return;
            }
            const rows = Object.keys(data).slice(0, 12).map(key => ({
                label: key,
                value: formatValue(data[key])
            }));
            let html = '<div class="property-group">';
            rows.forEach(row => {
                html += `
                    <div class="property-row">
                        <span class="property-label">${this.escapeHtml(row.label)}</span>
                        <span class="property-value" title="${this.escapeHtml(row.value)}">${this.escapeHtml(row.value)}</span>
                    </div>
                `;
            });
            html += '</div>';
            this.elements.body.innerHTML = html;
        }

        attachEvents() {
            if (!this.container) return;

            this.container.addEventListener('click', (e) => {
                const toggle = e.target.closest('#rightPanelToggle');
                if (toggle) {
                    this.toggle();
                }
            });

            global.addEventListener('settings:domainChanged', (e) => {
                this.currentDomain = e && e.detail && e.detail.domain ? e.detail.domain : null;
                this.selectedObject = null;
                this.refresh();
            });

            global.addEventListener('settings:rightPanel:selectObject', (e) => {
                const detail = e && e.detail ? e.detail : null;
                if (detail) this.selectObject(detail);
            });

            global.addEventListener('settings:gameDataLoaded', () => {
                this.refresh();
            });
        }

        getCurrentDomainName() {
            const manager = global.SettingsDomainManager;
            if (manager && typeof manager.getCurrent === 'function') {
                return manager.getCurrent();
            }
            return 'world';
        }

        selectObject(options) {
            if (!options || typeof options !== 'object') return;
            this.selectedObject = {
                type: options.type || 'object',
                title: options.title || '选中对象',
                icon: options.icon || '◈',
                data: options.data || {}
            };
            this.refresh();
            if (this.collapsed) {
                this.setCollapsed(false);
            }
        }

        clearSelection() {
            this.selectedObject = null;
            this.refresh();
        }

        toggle() {
            this.setCollapsed(!this.collapsed);
        }

        setCollapsed(collapsed) {
            this.collapsed = !!collapsed;
            if (this.container) {
                this.container.dataset.collapsed = String(this.collapsed);
            }
            if (this.elements && this.elements.toggle) {
                this.elements.toggle.textContent = this.collapsed ? '◀' : '▶';
                this.elements.toggle.title = this.collapsed ? '展开属性面板' : '折叠属性面板';
            }
            try {
                global.dispatchEvent(new CustomEvent('settings:rightPanel:visibilityChanged', {
                    detail: { collapsed: this.collapsed }
                }));
            } catch (err) {
                // ignore
            }
        }

        syncFromDomainManager() {
            this.currentDomain = this.getCurrentDomainName();
            this.refresh();
        }

        escapeHtml(text) {
            if (typeof text !== 'string') return text;
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }
    }

    function initRightPanel(options) {
        const panel = new RightPanel(options && options.containerId ? options.containerId : 'rightPanel', options);
        panel.init();
        global.settingsRightPanel = panel;
        console.log('[RightPanel] Initialized');
        return panel;
    }

    global.RightPanel = RightPanel;
    global.initRightPanel = initRightPanel;
})(typeof window !== 'undefined' ? window : this);
