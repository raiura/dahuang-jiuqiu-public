/**
 * Settings Main Entry (V3 Refactor)
 * 职责：页面级初始化、DOMContentLoaded 阶段化编排、少量全局工具函数和 window 兜底暴露。
 * 各功能域已拆分至 public/js/settings/modules/*，并由 SettingsDomainManager 统一调度。
 */

(function (global) {
    'use strict';

    // ==================== 阶段化初始化 ====================

    /**
     * 运行一个初始化阶段。阶段内任务顺序执行；单个任务失败只记录 warning，不阻塞后续任务。
     * @param {string} phaseName 阶段名称
     * @param {Array<{name:string, fn:function, args?:Array, async?:boolean}>} tasks 任务列表
     * @returns {Promise<void>}
     */
    async function runPhase(phaseName, tasks) {
        console.log(`[Settings] Phase ${phaseName} started`);
        for (const task of tasks) {
            try {
                if (typeof task.fn !== 'function') {
                    // fn 为 null 通常表示条件性跳过（如非目标页面的渲染任务）或可选依赖未加载
                    console.log(`[Settings] ${phaseName}/${task.name}: skipped (no function)`);
                    continue;
                }
                const result = task.fn.apply(null, task.args || []);
                if (task.async && result && typeof result.then === 'function') {
                    await result;
                }
            } catch (err) {
                console.warn(`[Settings] ${phaseName}/${task.name} failed:`, err);
            }
        }
        console.log(`[Settings] Phase ${phaseName} completed`);
    }

    /**
     * 按顺序执行多个阶段。单个阶段失败不阻塞下一阶段。
     * @param {Array<{name:string, runner:function}>} phases
     */
    async function runPhases(phases) {
        for (const phase of phases) {
            try {
                await phase.runner();
            } catch (err) {
                console.error(`[Settings] Phase ${phase.name} error:`, err);
            }
        }
    }

    // ==================== Phase 0: 状态准备 ====================
    function phase0StatePrep() {
        gameId = new URLSearchParams(global.location.search).get('id');
        isEditMode = !!gameId;

        // 与 window 同步关键状态，供内联事件访问
        if (typeof global !== 'undefined') {
            global.gameId = global.gameId || gameId;
            global.characters = global.characters || characters;
            global.editingCharacterId = global.editingCharacterId || editingCharacterId;
        }
    }

    // ==================== Phase 1: 基础设施 ====================
    async function phase1Infrastructure() {
        let authCheckFn = null;

        // 优先使用 main-window/auth-helpers.js 提供的 AuthHelpers（V3 Phase 3 接入）
        if (typeof global.AuthHelpers === 'object' &&
            typeof global.AuthHelpers.isAuthenticated === 'function') {
            authCheckFn = function authHelpersCheckAuth() {
                if (!global.AuthHelpers.isAuthenticated()) {
                    console.warn('[Settings] Not authenticated (auth-helpers), redirecting to index.html');
                    global.location.href = 'index.html';
                    return;
                }
                // 保留 settings-core legacy checkAuth 的用户资料回填逻辑
                if (typeof global.__legacyCheckAuth === 'function') {
                    global.__legacyCheckAuth();
                }
            };
        } else if (typeof checkAuth === 'function') {
            // 向后兼容：回退到 settings-core / config.js 提供的 checkAuth
            authCheckFn = checkAuth;
        }

        const infraTasks = [
            { name: 'initParticles', fn: typeof initParticles === 'function' ? initParticles : null },
            { name: 'checkAuth', fn: authCheckFn },
            { name: 'setupNavigation', fn: typeof setupNavigation === 'function' ? setupNavigation : null },
            { name: 'setupTabs', fn: typeof setupTabs === 'function' ? setupTabs : null }
        ];
        await runPhase('1-Infrastructure', infraTasks);
    }

    // ==================== Phase 2: 域管理器六区骨架 ====================
    function phase2RegisterDomains() {
        if (typeof global.SettingsDomainManager === 'object' &&
            typeof global.SettingsDomainManager.registerV3Skeleton === 'function') {
            try {
                // Phase 1 的 setupNavigation 可能已注册过 V3 骨架，避免重复注册告警
                const registered = global.SettingsDomainManager.list();
                if (registered.length > 0) {
                    console.log(`[Settings] Phase 2-Domains: ${registered.length} domains already registered, skipping`);
                    return;
                }
                global.SettingsDomainManager.registerV3Skeleton();
                console.log('[Settings] Phase 2-Domains: V3 skeleton registered');
            } catch (err) {
                console.warn('[Settings] Phase 2-Domains: registerV3Skeleton failed:', err);
            }
        } else {
            console.warn('[Settings] Phase 2-Domains: SettingsDomainManager not available, skipped');
        }
    }

    // ==================== Phase 2.5: 工作台 UI 初始化 ====================
    async function phase2_5WorkbenchUI() {
        const tasks = [
            {
                name: 'initActivityBar',
                fn: typeof initActivityBar === 'function'
                    ? () => initActivityBar({ manager: global.SettingsDomainManager })
                    : null
            },
            {
                name: 'initPrimarySidebar',
                fn: typeof initPrimarySidebar === 'function'
                    ? () => initPrimarySidebar({ manager: global.SettingsDomainManager })
                    : null
            },
            {
                name: 'initRightPanel',
                fn: typeof initRightPanel === 'function'
                    ? () => initRightPanel({ containerId: 'rightPanel' })
                    : null
            },
            {
                name: 'initBottomPanel',
                fn: typeof initBottomPanel === 'function'
                    ? () => initBottomPanel({ containerId: 'bottomPanel' })
                    : null
            },
            {
                name: 'initStatusBar',
                fn: typeof initStatusBar === 'function'
                    ? () => initStatusBar({ containerId: 'statusBar' })
                    : null
            }
        ];
        await runPhase('2.5-WorkbenchUI', tasks);
    }

    // ==================== Phase 3: 各编辑器初始化 ====================
    async function phase3Editors() {
        const editorTasks = [
            {
                name: 'initWorldbookManager',
                fn: typeof initWorldbookManager === 'function' ? initWorldbookManager : null,
                async: true
            },
            {
                // SETTINGS-P3-2026-0723: world-overview 并入 dashboard——世界书初始化后刷新 dashboard 统计与预览卡
                name: 'renderDashboardOverview',
                fn: (() => {
                    const currentPage = new URLSearchParams(global.location.search).get('page');
                    if ((!currentPage || currentPage === 'dashboard') && typeof window.renderDashboardOverview === 'function') {
                        return () => {
                            console.log('[Settings] Re-rendering dashboard overview after worldbook init');
                            window.renderDashboardOverview();
                        };
                    }
                    return null;
                })()
            },
            {
                name: 'initCharacterEditorEvents',
                fn: typeof initCharacterEditorEvents === 'function' ? initCharacterEditorEvents : null
            },
            {
                name: 'initGalleryV2',
                fn: typeof initGalleryV2 === 'function' ? initGalleryV2 : null
            },
            {
                name: 'initPromptEditor',
                fn: typeof initPromptEditor === 'function'
                    ? () => initPromptEditor({
                        containerId: 'promptEditorContainer',
                        gameId: gameId,
                        onChange: (config) => console.log('[PromptEditor] Config changed:', config),
                        onSave: (config) => console.log('[PromptEditor] Config saved:', config)
                    })
                    : null
            },
            {
                name: 'initAIConfigEditor',
                // 2026-09-02 拆分残留修复：容器已随 572bb239 迁至 user-settings.html——
                // settings 页无 #aiConfigContainer 时跳过初始化（原为初始化照跑→render 自检报错刷屏）
                fn: (typeof initAIConfigEditor === 'function' && document.getElementById('aiConfigContainer'))
                    ? () => {
                        initAIConfigEditor({
                            containerId: 'aiConfigContainer',
                            onChange: (config) => console.log('[AIConfigEditor] Config changed:', config),
                            onSave: (config) => console.log('[AIConfigEditor] Config saved:', config)
                        });
                        // 加载保存的 AI 配置
                        if (typeof loadUserAIConfig === 'function') {
                            loadUserAIConfig();
                        }
                    }
                    : null
            },
            {
                name: 'initTimeSpaceModule',
                fn: typeof initTimeSpaceModule === 'function' ? initTimeSpaceModule : null
            }
        ];
        await runPhase('3-Editors', editorTasks);
    }

    // ==================== Phase 4: 数据加载 ====================
    async function phase4DataLoad() {
        if (isEditMode) {
            if (typeof loadGameData !== 'function') {
                console.warn('[Settings] Phase 4-Data: loadGameData not found');
                return;
            }
            try {
                await loadGameData();
                if (typeof restoreViewMode === 'function') restoreViewMode();
                if (typeof loadPromptConfig === 'function') loadPromptConfig();

                // 通知状态栏等监听者游戏数据已就绪
                try {
                    global.dispatchEvent(new CustomEvent('settings:gameDataLoaded'));
                } catch (e) {
                    // 忽略不支持 CustomEvent 的环境
                }
                if (global.settingsStatusBar && typeof global.settingsStatusBar.update === 'function') {
                    global.settingsStatusBar.update();
                }

                const page = new URLSearchParams(global.location.search).get('page');
                if (page === 'time-space' && typeof loadTimeSpaceData === 'function') {
                    console.log('[Settings] 游戏数据已加载，初始化时空配置页数据...');
                    loadTimeSpaceData();
                }
            } catch (err) {
                console.error('[Settings] Failed to load game data:', err);
                // API 失败时，尝试从 localStorage 加载迁移的角色
                const migratedChars = JSON.parse(localStorage.getItem(STORAGE_KEYS.CHARACTERS(gameId)) || '[]');
                if (migratedChars.length > 0) {
                    characters = migratedChars;
                    global.characters = characters;
                    if (typeof renderCharacterList === 'function') renderCharacterList();
                    console.log('[Settings] API 失败，从 localStorage 加载迁移角色:', characters.length);
                }
            }
        } else {
            // 创建模式 UI 调整
            // SETTINGS-P3-2026-0723: publish/unpublish/preview 按钮已随 V1 平台流删除，仅保留状态徽标与删除按钮精简
            const pageTitle = document.getElementById('pageTitle');
            const gameStatus = document.getElementById('gameStatus');
            const deleteBtn = document.getElementById('deleteBtn');

            if (pageTitle) pageTitle.textContent = '创建新世界';
            if (gameStatus) gameStatus.style.display = 'none';
            if (deleteBtn) deleteBtn.style.display = 'none';

            // 尝试加载迁移的角色数据（创建模式使用 'draft' 作为临时ID）
            const tempGameId = gameId || 'draft';
            const migratedChars = JSON.parse(localStorage.getItem(`game_${tempGameId}_characters`) || '[]');
            if (migratedChars.length > 0) {
                characters = migratedChars;
                global.characters = characters;
                console.log('[Settings] 加载迁移角色:', characters.length);
            } else {
                characters = [
                    { name: '向导', color: '#FF69B4', prompt: '陪伴玩家冒险的伙伴' },
                    { name: '伙伴', color: '#87CEFA', prompt: '陪伴玩家冒险的伙伴' }
                ];
                global.characters = characters;
            }
            if (typeof renderCharacterList === 'function') renderCharacterList();
            if (typeof restoreViewMode === 'function') restoreViewMode();
        }
    }

    // ==================== Phase 5: 域管理器 init 与自动保存 ====================
    async function phase5DomainInitAndAutosave() {
        const tasks = [
            {
                name: 'SettingsDomainManager.init',
                fn: (typeof global.SettingsDomainManager === 'object' &&
                     typeof global.SettingsDomainManager.init === 'function')
                    ? () => global.SettingsDomainManager.init()
                    : null,
                async: true
            },
            {
                name: 'switchToPageFromURL',
                fn: typeof switchToPageFromURL === 'function' ? switchToPageFromURL : null
            },
            {
                name: 'initAutoSave',
                fn: typeof initAutoSave === 'function' ? initAutoSave : null
            }
        ];
        await runPhase('5-DomainInitAndAutosave', tasks);
    }

    // ==================== DOMContentLoaded 编排 ====================
    document.addEventListener('DOMContentLoaded', async () => {
        console.log('[Settings] Initializing...');

        await runPhases([
            { name: '0-StatePrep', runner: phase0StatePrep },
            { name: '1-Infrastructure', runner: phase1Infrastructure },
            { name: '2-Domains', runner: phase2RegisterDomains },
            { name: '2.5-WorkbenchUI', runner: phase2_5WorkbenchUI },
            { name: '3-Editors', runner: phase3Editors },
            { name: '4-DataLoad', runner: phase4DataLoad },
            { name: '5-DomainInitAndAutosave', runner: phase5DomainInitAndAutosave }
        ]);

        console.log('[Settings] Initialized successfully');
    });

    // ==================== 全局工具函数 ====================

    function loadUserMemoryList() {
        console.warn('[Settings] loadUserMemoryList is not fully implemented');
    }

    function exportUserMemories() {
        console.warn('[Settings] exportUserMemories is not fully implemented');
        showToast('功能尚未实现', 'warning');
    }

    function clearAllUserMemories() {
        if (confirm('确定要清空所有用户记忆吗？此操作不可恢复。')) {
            console.warn('[Settings] clearAllUserMemories is not fully implemented');
            showToast('功能尚未实现', 'warning');
        }
    }

    // ==================== 全局暴露 ====================
    if (typeof global !== 'undefined') {
        // 真正的本地函数暴露
        global.loadUserMemoryList = loadUserMemoryList;
        global.exportUserMemories = exportUserMemories;
        global.clearAllUserMemories = clearAllUserMemories;
    }

    console.log('[SettingsMain] Main entry loaded');
})(typeof window !== 'undefined' ? window : this);
