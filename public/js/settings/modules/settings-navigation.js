/**
 * Settings Navigation Module
 * 负责页面导航、视图切换和权限管理
 *
 * V3 重构阶段 2：与 SettingsDomainManager 协同工作。
 * - switchToPage 保持完全向后兼容，并在切换页面后同步域状态。
 * - 通过 window.__settingsNavSyncing 防止域管理器内部回调造成循环跳转。
 * - 通过 window.__settingsManagerInitInProgress 避免 manager.init 期间 switchToPage 触发递归同步。
 */

// ==================== 视图切换 ====================
let isUserView = false;

function isAdmin() {
    return currentUser && (currentUser.role === 'admin' || currentUser.isAdmin);
}

function isAuthor() {
    if (!currentUser) return false;
    if (!currentGame) return true;
    return (currentGame.creator || currentGame.authorId) === currentUser._id;
}

function hasFullEditPermission() {
    return isAdmin() || isAuthor();
}

function restoreViewMode() {
    console.log('[Settings] Restoring view mode...');
    const savedMode = localStorage.getItem('settings_view_mode');
    const text = document.getElementById('viewModeText');
    
    if (!hasFullEditPermission()) {
        // 普通用户：强制用户视图
        isUserView = true;
        document.body.classList.add('user-view');
        if (typeof loadUserPersonalSettings === 'function') {
            loadUserPersonalSettings();
        }
    } else {
        // 作者/管理员：可以切换视图
        if (savedMode === 'user') {
            isUserView = true;
            document.body.classList.add('user-view');
            if (text) text.textContent = '用户视图';
        } else {
            isUserView = false;
            document.body.classList.remove('user-view');
            if (text) text.textContent = '管理员视图';
        }
        if (typeof loadUserPersonalSettings === 'function') {
            loadUserPersonalSettings();
        }
    }
    if (typeof initSaveSelector === 'function') {
        initSaveSelector();
    }
    
    // SETTINGS-P2-2026-0722: 记忆管理页已删除，移出 adminOnlyPages
    const adminOnlyPages = ['worldbook', 'prompts', 'import-export'];
    if (isUserView) {
        const currentPage = new URLSearchParams(window.location.search).get('page') || 'dashboard';
        if (adminOnlyPages.includes(currentPage)) {
            switchToPage('dashboard');
        }
    }
    
    console.log('[Settings] View mode restored:', isUserView ? 'user' : 'admin');
}

function loadUserPersonalSettings() {
    // 简化版本 - 从 localStorage 加载
    if (!gameId) return;
    const storageKey = `user_settings_${gameId}`;
    const saved = localStorage.getItem(storageKey);
    if (saved) {
        try { 
            userPersonalSettings = JSON.parse(saved); 
        } catch (e) {}
    }
    if (typeof fillUserPersonalSettings === 'function') {
        fillUserPersonalSettings();
    }
}

function fillUserPersonalSettings() {
    const bgEl = document.getElementById('userPersonalBackground');
    if (bgEl) bgEl.value = userPersonalSettings.worldbook.background || '';
}

function saveUserPersonalSettings() {
    if (!gameId) return;
    const storageKey = `user_settings_${gameId}`;
    localStorage.setItem(storageKey, JSON.stringify(userPersonalSettings));
}

// ==================== 与 SettingsDomainManager 协同 ====================

/**
 * 将现有 page-section 映射到 V3 九宫骨架。
 * 先调用 registerV3Skeleton 注册默认九宫；若页面中仍有未映射的 page-section
 * （如未来新增页面），则为它们注册独立的兼容 stub 域，保证所有现有页面都有域归属。
 */
function registerV3SkeletonIfNeeded() {
    const manager = window.SettingsDomainManager;
    if (!manager || typeof manager.registerV3Skeleton !== 'function') {
        return;
    }

    try {
        // 1. 注册 V3 默认九宫
        manager.registerV3Skeleton();

        // 2. 收集 DOM 中真实存在的 page-section
        const existingPages = Array.from(new Set(
            Array.from(document.querySelectorAll('.page-section'))
                .map(function (section) { return section.id.replace(/^page-/, ''); })
                .filter(Boolean)
        ));

        // 3. 找出尚未映射的页面
        const mappedPages = new Set();
        if (typeof manager.list === 'function') {
            manager.list().forEach(function (domain) {
                (domain.pages || []).forEach(function (page) { mappedPages.add(page); });
            });
        }

        const unmapped = existingPages.filter(function (page) { return !mappedPages.has(page); });

        // 4. 为未映射页面注册兼容域
        unmapped.forEach(function (pageName) {
            const domainName = pageName + '-domain';
            if (mappedPages.has(domainName)) return;
            manager.register(domainName, {
                id: domainName,
                title: pageName,
                lazy: true,
                pages: [pageName],
                defaultPage: pageName,
                init: function () { console.log('[Settings] Domain "' + domainName + '" initialized.'); },
                activate: function () { console.log('[Settings] Domain "' + domainName + '" activated.'); },
                deactivate: function () { console.log('[Settings] Domain "' + domainName + '" deactivated.'); }
            });
        });

        console.log('[Settings] V3 skeleton registered via navigation');
    } catch (err) {
        console.warn('[Settings] Failed to register V3 skeleton:', err);
    }
}

/**
 * 为 SettingsDomainManager.init 打补丁：在初始化阶段阻止其内部的
 * switchToPage 回调覆盖 URL 指定的页面。导航模块本身已经负责根据 URL 激活页面。
 */
function patchDomainManagerInit() {
    const manager = window.SettingsDomainManager;
    if (!manager || typeof manager.init !== 'function' || manager.__navInitPatched) {
        return;
    }

    const originalInit = manager.init;
    manager.init = function () {
        // init 期间允许 switchToPage 正常激活页面，但禁止 syncDomainState
        // 反向调用 manager.switchToPage 造成循环。
        window.__settingsManagerInitInProgress = true;
        const result = originalInit.apply(this, arguments);
        Promise.resolve(result).finally(function () {
            window.__settingsManagerInitInProgress = false;
        });
        return result;
    };

    manager.__navInitPatched = true;
}

/**
 * 通知 SettingsDomainManager 同步当前页面所属区域。
 * 使用 window.__settingsNavSyncing 避免与域管理器内部的 switchToPage 回调循环。
 */
function syncDomainState(pageId) {
    const manager = window.SettingsDomainManager;
    if (!manager || typeof manager.switchToPage !== 'function') {
        return;
    }
    if (window.__settingsNavSyncing) {
        return;
    }
    if (window.__settingsManagerInitInProgress) {
        // 域管理器初始化期间，其内部 switchTo 已经决定目标域；
        // 导航模块只需完成页面激活，不要反向同步避免循环。
        return;
    }

    window.__settingsNavSyncing = true;
    try {
        manager.switchToPage(pageId)
            .catch(function (err) {
                console.warn('[Settings] Domain manager switchToPage failed:', err);
            })
            .finally(function () {
                window.__settingsNavSyncing = false;
            });
    } catch (err) {
        console.warn('[Settings] Domain manager switchToPage failed:', err);
        window.__settingsNavSyncing = false;
    }
}

// ==================== 导航 ====================
function setupNavigation() {
    // 在绑定事件前完成域骨架注册与初始化补丁
    registerV3SkeletonIfNeeded();
    patchDomainManagerInit();

    // data-page 全局委托（处理世界概览卡片按钮、Primary Sidebar 列表项等非导航项）
    document.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-page]');
        if (!btn) return;
        const page = btn.dataset.page;
        if (page && typeof switchToPage === 'function') switchToPage(page);
    });
}

function switchToPage(pageId) {
    // 防止域管理器内部回调导致循环跳转
    if (window.__settingsNavSyncing) {
        console.log('[Settings] switchToPage skipped during domain sync:', pageId);
        return;
    }

    document.querySelectorAll('.page-section').forEach(function (s) { s.classList.remove('active'); });
    // HTML 中的 section ID 格式是 'page-xxx'
    const targetSection = document.getElementById('page-' + pageId);
    if (targetSection) {
        targetSection.classList.add('active');
        console.log('[Settings] Switched to page:', pageId);
        
        // SETTINGS-P3-2026-0723: world-overview 刷新分支已随页删除；切回 dashboard 时刷新合并后的统计与预览卡
        if (pageId === 'dashboard' && typeof window.renderDashboardOverview === 'function') {
            window.renderDashboardOverview();
        }

        // SETTINGS-P2-2026-0722: 记忆管理页已删除，原页面切换初始化分支随页整删

        // 如果切换到用户设置页面，初始化账户信息与个人提示词
        if (pageId === 'user-settings' && typeof initUserSettingsPage === 'function') {
            initUserSettingsPage();
        }
    } else {
        console.error('[Settings] Page section not found:', 'page-' + pageId);
    }
    // B3 返工（2026-12-30）：时空页切换/启动重写 URL 时保留既有查询参数（如 tab），
    // 其余页面维持原有 URL 形态不变（避免把时空页签参数带到其它页面）。
    let pageUrl = `?page=${pageId}${window.gameId ? '&id=' + window.gameId : ''}`;
    if (pageId === 'time-space') {
        try {
            const url = new URL(window.location.href);
            url.searchParams.set('page', pageId);
            if (window.gameId) url.searchParams.set('id', window.gameId);
            pageUrl = url.pathname + url.search + url.hash;
        } catch (err) {
            // URL 解析失败时退回原有形态
        }
    }
    window.history.replaceState(null, null, pageUrl);

    // 通知工作台组件当前页面变化
    emitPageChanged(pageId);

    // 如果切换到时空配置页面，加载数据（必须在URL更新之后）
    if (pageId === 'time-space') {
        if (window.settingsEventBus) {
            window.settingsEventBus.emit('page:switch:time-space');
        } else if (typeof loadTimeSpaceData === 'function') {
            loadTimeSpaceData();
        }
    }

    // 如果切换到应物管理页面，初始化应物编辑器
    if (pageId === 'objects' && typeof initObjectsPanel === 'function') {
        initObjectsPanel();
    }

    // 同步 V3 区域状态（try/catch 已在 syncDomainState 内部处理）
    syncDomainState(pageId);
}

function switchToPageFromURL() {
    const page = new URLSearchParams(window.location.search).get('page') || 'dashboard';
    switchToPage(page);
}

function emitPageChanged(pageId) {
    if (window.settingsEventBus && typeof window.settingsEventBus.emit === 'function') {
        window.settingsEventBus.emit('settings:pageChanged', { page: pageId });
    }
    try {
        window.dispatchEvent(new CustomEvent('settings:pageChanged', { detail: { page: pageId } }));
    } catch (err) {
        // CustomEvent 可能在某些环境不可用，忽略
    }
}

function setupTabs() {
    // Tab setup logic if needed
}

// ==================== 导出到全局 ====================
if (typeof window !== 'undefined') {
    window.isAdmin = isAdmin;
    window.isAuthor = isAuthor;
    window.hasFullEditPermission = hasFullEditPermission;
    window.restoreViewMode = restoreViewMode;
    window.loadUserPersonalSettings = loadUserPersonalSettings;
    window.fillUserPersonalSettings = fillUserPersonalSettings;
    window.saveUserPersonalSettings = saveUserPersonalSettings;
    window.setupNavigation = setupNavigation;
    window.switchToPage = switchToPage;
    window.switchToPageFromURL = switchToPageFromURL;
    window.setupTabs = setupTabs;
    window.isUserView = isUserView;
}
