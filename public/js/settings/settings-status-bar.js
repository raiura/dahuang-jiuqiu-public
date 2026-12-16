/**
 * Settings Status Bar
 * V3 工作台底部状态栏，仅显示已有数据，不引入新 API 或设计决策。
 *
 * 显示内容：
 * - 左侧：世界名 + 发布状态徽章
 * - 中间：当前功能域名称
 * - 右侧：当前存档名 + 最近更新时间
 */
(function (global) {
    'use strict';

    const SELECTORS = {
        container: '#statusBar',
        left: '.status-bar__left',
        center: '.status-bar__center',
        right: '.status-bar__right'
    };

    const HEAVENLY_STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
    const EARTHLY_BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
    const MONTH_BRANCHES = ['寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥', '子', '丑'];
    const SHICHEN_NAMES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
    const KE_NAMES = ['初刻', '一刻', '二刻', '三刻', '四刻', '五刻', '六刻', '七刻'];

    /**
     * 本地模拟的世界时钟。
     * 以设计基线「甲子年·巳月·丙午日·未时·初刻」为起点，每 1 秒推进一刻。
     */
    class WorldClock {
        constructor() {
            // 基线索引：甲子=0, 巳月=4, 丙午日=42, 未时=7, 初刻=0
            this.yearIndex = 0;
            this.monthIndex = 4;
            this.dayIndex = 42;
            this.hourIndex = 7;
            this.keIndex = 0;
            this.tickMs = 1000;
            this.timer = null;
        }

        start(onTick) {
            if (this.timer) return;
            this.timer = setInterval(() => {
                this.advance();
                if (typeof onTick === 'function') onTick(this);
            }, this.tickMs);
        }

        stop() {
            if (this.timer) {
                clearInterval(this.timer);
                this.timer = null;
            }
        }

        advance() {
            this.keIndex++;
            if (this.keIndex >= KE_NAMES.length) {
                this.keIndex = 0;
                this.hourIndex++;
                if (this.hourIndex >= SHICHEN_NAMES.length) {
                    this.hourIndex = 0;
                    this.dayIndex++;
                    if (this.dayIndex >= 60) {
                        this.dayIndex = 0;
                        this.monthIndex++;
                        if (this.monthIndex >= MONTH_BRANCHES.length) {
                            this.monthIndex = 0;
                            this.yearIndex++;
                            if (this.yearIndex >= 60) {
                                this.yearIndex = 0;
                            }
                        }
                    }
                }
            }
        }

        getYearName() {
            return HEAVENLY_STEMS[this.yearIndex % 10] + EARTHLY_BRANCHES[this.yearIndex % 12];
        }

        getMonthName() {
            return MONTH_BRANCHES[this.monthIndex] + '月';
        }

        getDayName() {
            return HEAVENLY_STEMS[this.dayIndex % 10] + EARTHLY_BRANCHES[this.dayIndex % 12];
        }

        getHourName() {
            return SHICHEN_NAMES[this.hourIndex] + '时';
        }

        getKeName() {
            return KE_NAMES[this.keIndex];
        }

        toString() {
            return `${this.getYearName()}年 · ${this.getMonthName()} · ${this.getDayName()}日 · ${this.getHourName()} · ${this.getKeName()}`;
        }
    }

    class StatusBar {
        constructor(containerId) {
            this.container = document.getElementById(containerId || 'statusBar');
            this.elements = {};
            this.currentDomain = null;
            this.worldClock = new WorldClock();
        }

        render() {
            if (!this.container) {
                console.warn('[StatusBar] Container not found');
                return;
            }
            this.container.innerHTML = `
                <div class="status-bar__section status-bar__left"></div>
                <div class="status-bar__section status-bar__center"></div>
                <div class="status-bar__section status-bar__right"></div>
            `;
            this.elements.left = this.container.querySelector(SELECTORS.left);
            this.elements.center = this.container.querySelector(SELECTORS.center);
            this.elements.right = this.container.querySelector(SELECTORS.right);
            this.update();
        }

        update() {
            this.renderLeft();
            this.renderCenter();
            this.renderRight();
        }

        renderLeft() {
            const game = global.currentGame || {};
            const name = game.title || game.name || '未命名世界';
            const status = game.status || 'draft';
            const isPublished = status === 'published';
            const badgeClass = isPublished ? 'status-badge status-published' : 'status-badge status-draft';
            const badgeText = isPublished ? '已发布' : '草稿';

            if (this.elements.left) {
                this.elements.left.innerHTML = `
                    <span class="status-bar__item status-bar__world" title="世界名称">
                        🌍 ${this.escapeHtml(name)}
                    </span>
                    <span class="status-bar__item">
                        <span class="${badgeClass}">${badgeText}</span>
                    </span>
                `;
            }
        }

        renderCenter() {
            const manager = global.SettingsDomainManager;
            let name = null;
            let title = '总览';
            let icon = '◈';

            if (this.currentDomain && this.currentDomain.domain) {
                name = this.currentDomain.domain;
                title = this.currentDomain.title || name;
                icon = this.currentDomain.icon || '◈';
            } else if (manager && typeof manager.getCurrent === 'function') {
                name = manager.getCurrent();
                if (manager.list && typeof manager.list === 'function') {
                    const found = manager.list().find(d => d.name === name);
                    if (found) {
                        title = found.title || found.name;
                        icon = found.icon || '◈';
                    }
                }
            }

            if (this.elements.center) {
                this.elements.center.innerHTML = `
                    <span class="status-bar__item status-bar__domain" title="当前功能域">
                        ${icon} ${this.escapeHtml(title)}
                    </span>
                    <span class="status-bar__item status-bar__time" title="世界辰刻（本地模拟）" id="statusBarWorldTime">
                        ⏳ --
                    </span>
                `;
            }
            this.updateWorldTime();
        }

        updateWorldTime() {
            const el = this.elements.center && this.elements.center.querySelector('#statusBarWorldTime');
            if (el) {
                el.textContent = '⏳ ' + this.worldClock.toString();
            }
        }

        renderRight() {
            const save = this.getCurrentSaveData();
            let html = '';
            if (save) {
                const updated = save.updatedAt
                    ? new Date(save.updatedAt).toLocaleString('zh-CN', { hour: '2-digit', minute: '2-digit' })
                    : '--:--';
                html = `
                    <span class="status-bar__item" title="当前存档">
                        💾 ${this.escapeHtml(save.name || '未命名存档')}
                    </span>
                    <span class="status-bar__item" title="上次更新">
                        🕐 ${updated}
                    </span>
                `;
            } else {
                html = `<span class="status-bar__item">💾 未选择存档</span>`;
            }

            if (this.elements.right) {
                this.elements.right.innerHTML = html;
            }
        }

        getCurrentSaveData() {
            const selector = document.getElementById('saveSelector');
            if (!selector || !selector.value) return null;
            const saves = this.getSaves();
            return saves.find(s => (s.id || s._id) === selector.value) || null;
        }

        getSaves() {
            if (global.userSaves && Array.isArray(global.userSaves)) return global.userSaves;
            try {
                const raw = localStorage.getItem('galgame_saves');
                return raw ? JSON.parse(raw) : [];
            } catch (err) {
                return [];
            }
        }

        escapeHtml(text) {
            if (typeof text !== 'string') return text;
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }

        bindEvents() {
            const self = this;
            // 监听域切换
            global.addEventListener('settings:domainChanged', function (e) {
                self.currentDomain = e && e.detail ? e.detail : null;
                self.update();
            });

            // 监听存档切换
            const selector = document.getElementById('saveSelector');
            if (selector) {
                selector.addEventListener('change', () => this.update());
            }

            // 监听游戏数据加载完成（发布后状态可能变化）
            global.addEventListener('settings:gameDataLoaded', () => this.update());

            // 启动本地模拟世界时钟
            this.worldClock.start(() => {
                self.updateWorldTime();
            });

            // 页面不可见时暂停时钟以节省资源
            if (typeof document !== 'undefined') {
                document.addEventListener('visibilitychange', () => {
                    if (document.hidden) {
                        self.worldClock.stop();
                    } else {
                        self.worldClock.start(() => self.updateWorldTime());
                        self.updateWorldTime();
                    }
                });
            }
        }
    }

    function initStatusBar(options) {
        const containerId = options && options.containerId ? options.containerId : 'statusBar';
        const bar = new StatusBar(containerId);
        bar.render();
        bar.bindEvents();
        global.settingsStatusBar = bar;
        console.log('[StatusBar] Initialized');
    }

    global.StatusBar = StatusBar;
    global.initStatusBar = initStatusBar;
})(typeof window !== 'undefined' ? window : this);
