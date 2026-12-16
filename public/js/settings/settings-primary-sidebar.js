/**
 * Settings Primary Sidebar
 * V3 六区工作台：左侧页面列表/资源树，用于切换当前域内的页面
 */
(function (global) {
    'use strict';

    const PAGE_LABELS = {
        dashboard: '总览面板',
        // SETTINGS-P3-2026-0723: world-overview 页已并入 dashboard，标签与图标条目一并移除
        worldbook: '世界书',
        characters: '世界角色',
        objects: '应物管理',
        gallery: '图库管理',
        'time-space': '时空配置',
        prompts: '提示词设置',
        // SETTINGS-P2-2026-0722: 聊天界面/记忆管理/存档管理三页已删除，其标签与图标条目一并移除
        // TD-2026-0725: ai-settings / user-settings 已拆分至 user-settings.html
        'player-character': '玩家角色',
        'import-export': '导入导出'
    };

    const PAGE_ICONS = {
        dashboard: '📊',
        worldbook: '📚',
        characters: '👥',
        objects: '📦',
        gallery: '🖼️',
        'time-space': '⚡',
        prompts: '📝',
        'player-character': '👤',
        'import-export': '📤'
    };

    class PrimarySidebar {
        constructor(containerId, options = {}) {
            this.container = document.getElementById(containerId || 'primarySidebarContent');
            this.manager = options.manager || global.SettingsDomainManager;
            this.currentPage = null;
        }

        init() {
            if (!this.container) {
                console.warn('[PrimarySidebar] Container not found');
                return;
            }
            this.attachEvents();
            this.syncFromUrl();
        }

        render(domainName) {
            if (!this.manager || typeof this.manager.list !== 'function') {
                console.warn('[PrimarySidebar] SettingsDomainManager not available');
                return;
            }

            const domains = this.manager.list();
            const domain = domains.find(d => d.name === domainName);
            if (!domain) {
                this.container.innerHTML = '';
                return;
            }

            const title = domain.title || domain.name;
            const pages = domain.pages || [];

            const headerHtml = `<div class="primary-sidebar__header" id="primarySidebarDomainHeader">${title}</div>`;
            // SETTINGS-P2-2026-0722: 记忆管理页已删除，移出 adminOnlyPages
            const adminOnlyPages = new Set(['worldbook', 'prompts', 'time-space', 'import-export']);
            const listHtml = pages.map(page => {
                const label = PAGE_LABELS[page] || page;
                const icon = PAGE_ICONS[page] || '•';
                const adminClass = adminOnlyPages.has(page) ? 'admin-only' : '';
                return `
                    <div class="primary-sidebar__item ${adminClass}" data-page="${page}" data-action="switchPage">
                        <span style="margin-right: 8px;">${icon}</span>
                        <span>${label}</span>
                    </div>
                `;
            }).join('');

            this.container.innerHTML = headerHtml + '<div class="primary-sidebar__list">' + listHtml + '</div>';
            this.highlightPage(this.currentPage);
        }

        attachEvents() {
            if (!this.container) return;

            this.container.addEventListener('click', (e) => {
                const item = e.target.closest('[data-action="switchPage"]');
                if (!item) return;
                const pageId = item.dataset.page;
                this.switchToPage(pageId);
            });

            // 监听域变化
            if (global.settingsEventBus) {
                global.settingsEventBus.on('settings:domainChanged', (data) => {
                    this.render(data.domain);
                });
                global.settingsEventBus.on('settings:pageChanged', (data) => {
                    this.highlightPage(data.page);
                });
            }
            global.addEventListener && global.addEventListener('settings:pageChanged', (e) => {
                this.highlightPage(e.detail && e.detail.page);
            });
        }

        switchToPage(pageId) {
            if (typeof global.switchToPage === 'function') {
                global.switchToPage(pageId);
            } else {
                console.warn('[PrimarySidebar] global.switchToPage not available');
            }
        }

        highlightPage(pageId) {
            this.currentPage = pageId;
            if (!this.container) return;
            this.container.querySelectorAll('.primary-sidebar__item').forEach(item => {
                item.classList.toggle('active', item.dataset.page === pageId);
            });
        }

        syncFromUrl() {
            const pageParam = new URLSearchParams(global.location?.search || '').get('page');
            if (pageParam) {
                this.highlightPage(pageParam);
            }
            if (this.manager && typeof this.manager.getCurrent === 'function') {
                this.render(this.manager.getCurrent());
            }
        }
    }

    function initPrimarySidebar(options) {
        const sidebar = new PrimarySidebar('primarySidebarContent', options);
        sidebar.init();
        global.settingsPrimarySidebar = sidebar;
        return sidebar;
    }

    global.PrimarySidebar = PrimarySidebar;
    global.initPrimarySidebar = initPrimarySidebar;
})(window);
