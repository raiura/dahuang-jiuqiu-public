/**
 * Settings Activity Bar
 * V3 六区工作台：左侧图标栏，用于切换功能域
 */
(function (global) {
    'use strict';

    const DOMAIN_LABELS = {
        world: '乾·总览',
        character: '兑·角色',
        worldbook: '离·世界书',
        gallery: '震·图库',
        object: '巽·应物',
        faction: '坤·势力',
        'time-space': '坎·时空',
        prompt: '艮·提示词',
        'save-memory': '存档·记忆',
        'import-user': '导入·用户',
        player: '玩家'
    };

    function svgWrapper(content, className = 'activity-bar__icon') {
        return `<svg viewBox="0 0 24 24" class="${className}" fill="currentColor" aria-hidden="true">${content}</svg>`;
    }

    function yangLine(y) {
        return `<rect x="4" y="${y}" width="16" height="2" rx="1"/>`;
    }

    function yinLine(y) {
        return `<rect x="4" y="${y}" width="7" height="2" rx="1"/><rect x="13" y="${y}" width="7" height="2" rx="1"/>`;
    }

    const TRIGRAM_PATTERNS = {
        qian: [yangLine(5), yangLine(11), yangLine(17)],
        dui: [yinLine(5), yangLine(11), yangLine(17)],
        li: [yangLine(5), yinLine(11), yangLine(17)],
        zhen: [yinLine(5), yinLine(11), yangLine(17)],
        xun: [yangLine(5), yangLine(11), yinLine(17)],
        kan: [yinLine(5), yangLine(11), yinLine(17)],
        gen: [yangLine(5), yinLine(11), yinLine(17)],
        kun: [yinLine(5), yinLine(11), yinLine(17)]
    };

    function trigramIcon(name) {
        const pattern = TRIGRAM_PATTERNS[name];
        if (!pattern) return svgWrapper('<circle cx="12" cy="12" r="2"/>');
        return svgWrapper(pattern.join(''));
    }

    function saveMemoryIcon() {
        // 存档盒：盒子带盖
        return svgWrapper(`
            <rect x="5" y="7" width="14" height="12" rx="2" opacity="0.85"/>
            <rect x="7" y="5" width="10" height="3" rx="1"/>
            <rect x="9" y="11" width="6" height="2" rx="1" fill="rgba(0,0,0,0.4)"/>
        `);
    }

    function importUserIcon() {
        // 门户/入口：门框 + 箭头
        return svgWrapper(`
            <path d="M5 5h8v14H5z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
            <path d="M13 12h6M16 9l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        `);
    }

    function playerIcon() {
        // 人形：头 + 肩
        return svgWrapper(`
            <circle cx="12" cy="9" r="3.5"/>
            <path d="M6 19c0-3.5 2.5-6 6-6s6 2.5 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        `);
    }

    function exitIcon() {
        // 返回世界入口：门 + 向外箭头
        return svgWrapper(`
            <path d="M5 5h8v14H5z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
            <path d="M13 12h6M16 9l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        `);
    }

    function getDomainIcon(domain) {
        switch (domain) {
            case 'world': return trigramIcon('qian');
            case 'character': return trigramIcon('dui');
            case 'worldbook': return trigramIcon('li');
            case 'gallery': return trigramIcon('zhen');
            case 'object': return trigramIcon('xun');
            case 'faction': return trigramIcon('kun');
            case 'time-space': return trigramIcon('kan');
            case 'prompt': return trigramIcon('gen');
            case 'save-memory': return saveMemoryIcon();
            case 'import-user': return importUserIcon();
            case 'player': return playerIcon();
            default: return svgWrapper('<circle cx="12" cy="12" r="2"/>');
        }
    }

    class ActivityBar {
        constructor(containerId, options = {}) {
            this.container = document.getElementById(containerId || 'activityBar');
            this.manager = options.manager || global.SettingsDomainManager;
            this.hiddenDomains = new Set(options.hiddenDomains || []);
            this.items = [];
        }

        init() {
            if (!this.container) {
                console.warn('[ActivityBar] Container not found');
                return;
            }
            this.render();
            this.attachEvents();
            this.syncActiveState();
        }

        render() {
            if (!this.manager || typeof this.manager.list !== 'function') {
                console.warn('[ActivityBar] SettingsDomainManager not available');
                return;
            }

            const domains = this.manager.list().filter(d => !this.hiddenDomains.has(d.name));
            const html = domains.map(domain => {
                const icon = getDomainIcon(domain.name);
                const label = DOMAIN_LABELS[domain.name] || domain.title || domain.name;
                return `
                    <div class="activity-bar__item" data-domain="${domain.name}" data-action="switchDomain" title="${label}">
                        ${icon}
                        <div class="activity-bar__tooltip">${label}</div>
                    </div>
                `;
            }).join('');

            const gameId = global.gameId || global.currentGame?._id || global.currentGame?.id || '';
            const backHtml = `
                <div class="activity-bar__spacer"></div>
                <div class="activity-bar__item activity-bar__item--exit" data-action="backToWorldEntrance" title="返回世界入口">
                    ${exitIcon()}
                    <div class="activity-bar__tooltip">返回世界入口</div>
                </div>
            `;

            this.container.innerHTML = html + backHtml;
            this.items = Array.from(this.container.querySelectorAll('.activity-bar__item'));
        }

        attachEvents() {
            if (!this.container) return;

            this.container.addEventListener('click', (e) => {
                const item = e.target.closest('[data-action]');
                if (!item) return;
                const action = item.dataset.action;
                if (action === 'switchDomain') {
                    const domain = item.dataset.domain;
                    this.switchTo(domain);
                } else if (action === 'backToWorldEntrance') {
                    this.backToWorldEntrance();
                }
            });

            // 监听域变化以同步高亮
            if (global.settingsEventBus) {
                global.settingsEventBus.on('settings:domainChanged', (data) => {
                    this.highlightDomain(data.domain);
                });
            }
        }

        switchTo(domainName) {
            if (!this.manager || typeof this.manager.switchTo !== 'function') {
                console.warn('[ActivityBar] SettingsDomainManager not available');
                return;
            }
            this.manager.switchTo(domainName).catch(err => {
                console.warn('[ActivityBar] Failed to switch domain:', err);
            });
        }

        highlightDomain(domainName) {
            this.items.forEach(item => {
                item.classList.toggle('active', item.dataset.domain === domainName);
            });
        }

        backToWorldEntrance() {
            const gameId = global.gameId || global.currentGame?._id || global.currentGame?.id || '';
            const url = gameId ? `world-entrance.html?id=${gameId}` : 'world-entrance.html';
            window.location.href = url;
        }

        syncActiveState() {
            const current = this.manager && typeof this.manager.getCurrent === 'function'
                ? this.manager.getCurrent()
                : null;
            if (current) this.highlightDomain(current);
        }
    }

    function initActivityBar(options) {
        const bar = new ActivityBar('activityBar', options);
        bar.init();
        global.settingsActivityBar = bar;
        return bar;
    }

    global.ActivityBar = ActivityBar;
    global.initActivityBar = initActivityBar;
})(window);
