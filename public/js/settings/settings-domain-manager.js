/**
 * Settings Domain Manager
 * V3 八宫骨架核心域控制器
 *
 * 职责：
 *   1. 为 乾·总览 / 兑·角色 / 离·世界书 / 震·图库 / 巽·应物 / 坎·时空 / 艮·提示词 / 坤·系统 / 👤 玩家
 *      九宫提供统一的注册、激活、懒加载、停用入口。
 *   2. 兼容现有 settings-navigation.js 的 switchToPage(pageName) 机制。
 *   3. 不破坏现有 settings-main.js 初始化流程，允许两者逐步迁移。
 *
 * 加载方式：
 *   全局脚本（无 ES Module），在 settings.html 中通过 <script> 标签加载，
 *   建议放在 settings-main.js 之前。
 */
(function (global) {
    'use strict';

    // ==================== 内部状态 ====================
    const DOMAINS = new Map();
    const PAGE_TO_DOMAIN = new Map();
    const INITIALIZED = new Set();
    let currentDomain = null;

    // V3 九宫骨架（定音后拆分：原坤·系统拆为 💾 存档·记忆 + 🚪 导入·用户 + ⚙️ 系统核心）
    // 系统核心（config/api/loader 等基础设施）不显示在 Activity Bar，不注册为可见域。
    const V3_DOMAIN_PAGES = {
        // SETTINGS-P3-2026-0723: world-overview 已并入 dashboard，world 域仅剩一页
        world: { title: '乾·总览', pages: ['dashboard'], defaultPage: 'dashboard' },
        character: { title: '兑·角色', pages: ['characters'], defaultPage: 'characters' },
        worldbook: { title: '离·世界书', pages: ['worldbook'], defaultPage: 'worldbook' },
        gallery: { title: '震·图库', pages: ['gallery'], defaultPage: 'gallery' },
        object: { title: '巽·应物', pages: ['objects'], defaultPage: 'objects' },
        faction: { title: '坤·势力', pages: ['factions'], defaultPage: 'factions' },
        'time-space': { title: '坎·时空', pages: ['time-space'], defaultPage: 'time-space' },
        prompt: { title: '艮·提示词', pages: ['prompts'], defaultPage: 'prompts' },
        // TD-2026-0725: user-settings 已拆分至 user-settings.html
        'import-user': { title: '📤 导入导出', pages: ['import-export'], defaultPage: 'import-export' },
        player: { title: '👤 玩家', pages: ['player-character'], defaultPage: 'player-character' }
    };
    const DEFAULT_DOMAIN = 'world';

    // ==================== 日志工具 ====================
    function log(...args) {
        console.log('[SettingsDomainManager]', ...args);
    }

    function warn(...args) {
        console.warn('[SettingsDomainManager]', ...args);
    }

    function emitDomainChanged(domainName, domain) {
        const payload = { domain: domainName, title: domain && domain.title };
        // B3（2026-12-30）：把当前域写到 body，供工作台壳按域隐藏右/下面板（仅 time-space 生效）
        try {
            if (typeof document !== 'undefined' && document.body) {
                document.body.dataset.settingsDomain = domainName || '';
            }
        } catch (err) {
            // 忽略
        }
        if (global.settingsEventBus && typeof global.settingsEventBus.emit === 'function') {
            global.settingsEventBus.emit('settings:domainChanged', payload);
        }
        try {
            global.dispatchEvent(new CustomEvent('settings:domainChanged', { detail: payload }));
        } catch (err) {
            // CustomEvent 可能在某些环境不可用，忽略
        }
    }

    // ==================== 校验 ====================
    function validateOptions(name, options) {
        if (!options || typeof options !== 'object') {
            throw new TypeError(`Domain "${name}" options must be an object`);
        }
        if (!options.id || typeof options.id !== 'string') {
            throw new TypeError(`Domain "${name}" options.id is required and must be a string`);
        }
        if (!options.title || typeof options.title !== 'string') {
            throw new TypeError(`Domain "${name}" options.title is required and must be a string`);
        }
    }

    function assertFunction(name, field, value) {
        if (value == null) return null;
        if (typeof value !== 'function') {
            throw new TypeError(`Domain "${name}" options.${field} must be a function`);
        }
        return value;
    }

    // ==================== 生命周期 ====================
    function initDomain(domain) {
        if (domain.initialized) return Promise.resolve();
        if (domain._initPromise) return domain._initPromise;
        if (!domain.init) {
            domain.initialized = true;
            INITIALIZED.add(domain.name);
            return Promise.resolve();
        }

        domain._initPromise = new Promise((resolve) => {
            log(`Initializing domain "${domain.name}"...`);
            try {
                const result = domain.init();
                if (result && typeof result.then === 'function') {
                    result
                        .then(() => {
                            domain.initialized = true;
                            INITIALIZED.add(domain.name);
                            log(`Domain "${domain.name}" initialized (async).`);
                        })
                        .catch((err) => {
                            warn(`Async init failed for domain "${domain.name}":`, err);
                        })
                        .finally(resolve);
                } else {
                    domain.initialized = true;
                    INITIALIZED.add(domain.name);
                    log(`Domain "${domain.name}" initialized.`);
                    resolve();
                }
            } catch (err) {
                warn(`Init failed for domain "${domain.name}":`, err);
                resolve();
            }
        });

        return domain._initPromise;
    }

    function activateDomain(domain) {
        if (!domain.activate) return;
        try {
            log(`Activating domain "${domain.name}"...`);
            domain.activate();
        } catch (err) {
            warn(`Activate failed for domain "${domain.name}":`, err);
        }
    }

    function deactivateDomain(domain) {
        if (!domain.deactivate) return;
        try {
            log(`Deactivating domain "${domain.name}"...`);
            domain.deactivate();
        } catch (err) {
            warn(`Deactivate failed for domain "${domain.name}":`, err);
        }
    }

    // ==================== 公共接口 ====================

    /**
     * 注册一个区域。
     * @param {string} name - 区域唯一标识（如 'world'）
     * @param {object} options - 区域配置
     * @param {string} options.id - 区域 ID（通常与 name 相同）
     * @param {string} options.title - 区域显示名称
     * @param {function} [options.init] - 初始化回调（仅首次激活或 init() 时调用）
     * @param {function} [options.activate] - 激活回调
     * @param {function} [options.deactivate] - 停用回调
     * @param {boolean} [options.lazy=true] - 是否懒加载；false 会在 init() 时立即初始化
     * @param {string[]} [options.pages] - 该区域包含的 page-section 页面名
     * @param {string} [options.defaultPage] - 切换区域时默认跳转的页面
     * @returns {boolean} 是否注册成功
     */
    function register(name, options) {
        if (typeof name !== 'string' || !name) {
            throw new TypeError('Domain name must be a non-empty string');
        }
        validateOptions(name, options);

        if (DOMAINS.has(name)) {
            warn(`Domain "${name}" is already registered, skipping duplicate registration.`);
            return false;
        }

        const pages = Array.isArray(options.pages)
            ? options.pages.slice()
            : [name];
        const defaultPage = options.defaultPage || pages[0] || name;

        const domain = {
            name,
            id: options.id,
            title: options.title,
            lazy: options.lazy !== false, // 默认懒加载
            initialized: false,
            _initPromise: null,
            init: assertFunction(name, 'init', options.init),
            activate: assertFunction(name, 'activate', options.activate),
            deactivate: assertFunction(name, 'deactivate', options.deactivate),
            pages,
            defaultPage
        };

        DOMAINS.set(name, domain);
        pages.forEach((page) => {
            if (!PAGE_TO_DOMAIN.has(page)) {
                PAGE_TO_DOMAIN.set(page, name);
            }
        });

        log(`Registered domain "${name}" (${domain.title}) with pages: [${pages.join(', ')}], defaultPage: "${defaultPage}"`);
        return true;
    }

    /**
     * 切换到指定区域。
     * @param {string} name - 区域名
     * @returns {Promise<boolean>} 是否切换成功
     */
    async function switchTo(name, { skipPageSwitch = false } = {}) {
        if (!DOMAINS.has(name)) {
            warn(`Cannot switch to unregistered domain "${name}".`);
            return false;
        }

        if (currentDomain === name) {
            log(`Already on domain "${name}".`);
            return true;
        }

        const oldDomain = currentDomain ? DOMAINS.get(currentDomain) : null;
        const newDomain = DOMAINS.get(name);

        if (oldDomain) {
            deactivateDomain(oldDomain);
        }

        currentDomain = name;
        await initDomain(newDomain);
        activateDomain(newDomain);

        // 通知工作台组件
        emitDomainChanged(name, newDomain);

        // 兼容现有 switchToPage(pageName) 机制
        // 注意：当从 syncDomainState / init URL 参数处理调用时，skipPageSwitch=true 避免循环覆盖
        if (typeof global.switchToPage === 'function' && newDomain.defaultPage && !skipPageSwitch) {
            try {
                global.switchToPage(newDomain.defaultPage);
            } catch (err) {
                warn(`switchToPage("${newDomain.defaultPage}") failed:`, err);
            }
        }

        return true;
    }

    /**
     * 获取当前区域名。
     * @returns {string|null}
     */
    function getCurrent() {
        return currentDomain;
    }

    /**
     * 列出所有已注册区域。
     * @returns {object[]}
     */
    function list() {
        return Array.from(DOMAINS.values()).map((d) => ({
            name: d.name,
            id: d.id,
            title: d.title,
            lazy: d.lazy,
            initialized: d.initialized,
            pages: d.pages.slice(),
            defaultPage: d.defaultPage
        }));
    }

    /**
     * 初始化所有非懒加载区域；若 URL 携带 ?page=xxx，自动激活对应区域。
     * 应在 settings-main.js 中显式调用。
     * @returns {boolean}
     */
    function init() {
        log('Initializing domain manager...');

        const initPromises = [];
        DOMAINS.forEach((domain) => {
            if (!domain.lazy) {
                initPromises.push(initDomain(domain));
            }
        });

        return Promise.all(initPromises).then(() => {
            const pageParam = new URLSearchParams(global.location?.search || '').get('page');
            if (pageParam) {
                const domainName = PAGE_TO_DOMAIN.get(pageParam);
                if (domainName) {
                    log(`URL page="${pageParam}" maps to domain "${domainName}".`);
                    // skipPageSwitch: true — 避免 switchTo 内部调用 global.switchToPage(defaultPage)
                    // 覆盖 URL 指定的页面；后续再手动切换到 pageParam 指定页面
                    return switchTo(domainName, { skipPageSwitch: true }).then(() => {
                        if (typeof global.switchToPage === 'function') {
                            try {
                                global.switchToPage(pageParam);
                            } catch (err) {
                                warn(`switchToPage("${pageParam}") failed:`, err);
                            }
                        }
                    });
                } else {
                    warn(`URL page="${pageParam}" has no registered domain.`);
                }
            } else if (DOMAINS.has(DEFAULT_DOMAIN)) {
                return switchTo(DEFAULT_DOMAIN);
            }
        });
    }

    /**
     * 根据页面名切换对应区域（兼容 switchToPage 的封装）。
     * 注意：从 syncDomainState 调用时 skipPageSwitch=true，避免循环覆盖。
     * @param {string} pageName
     * @returns {Promise<boolean>}
     */
    async function switchToPage(pageName) {
        const domainName = PAGE_TO_DOMAIN.get(pageName);
        if (!domainName) {
            warn(`No domain registered for page "${pageName}".`);
            return false;
        }
        return switchTo(domainName, { skipPageSwitch: true });
    }

    /**
     * 注册 V3 八宫默认骨架（stub）。
     * 不自动调用，供 settings-main.js 或其他迁移脚本按需启用。
     * @returns {boolean[]}
     */
    function registerV3Skeleton() {
        return Object.entries(V3_DOMAIN_PAGES).map(([name, config]) => {
            if (DOMAINS.has(name)) {
                warn(`V3 skeleton domain "${name}" already registered, skipping.`);
                return false;
            }
            return register(name, {
                id: name,
                title: config.title,
                lazy: true,
                pages: config.pages,
                defaultPage: config.defaultPage,
                init: () => log(`[V3 Skeleton] Domain "${name}" initialized.`),
                activate: () => log(`[V3 Skeleton] Domain "${name}" activated.`),
                deactivate: () => log(`[V3 Skeleton] Domain "${name}" deactivated.`)
            });
        });
    }

    // ==================== 全局暴露 ====================
    const SettingsDomainManager = {
        register,
        switchTo,
        getCurrent,
        list,
        init,
        switchToPage,
        registerV3Skeleton
    };

    if (typeof global !== 'undefined') {
        global.SettingsDomainManager = SettingsDomainManager;
    }
})(typeof window !== 'undefined' ? window : this);
