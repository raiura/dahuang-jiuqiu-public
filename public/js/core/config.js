/**
 * 全局配置中心 - 统一API和存储配置
 * 
 * 设计原则：
 * 1. 单一数据源：所有配置项从此文件获取
 * 2. 优先级：全局变量 > localStorage > 默认配置
 * 3. 向后兼容：支持旧配置自动迁移
 * 
 * @module Core/Config
 * @version 1.0.0
 */

(function() {
    'use strict';

    /**
     * 配置版本号（用于迁移检测）
     * @constant {string}
     */
    const CONFIG_VERSION = '1.0.0';

    /**
     * 统一的localStorage键名定义
     * @constant {Object}
     */
    const STORAGE_KEYS = {
        // 认证相关
        TOKEN: 'galgame_token',
        USER: 'galgame_user',
        USER_ID: 'galgame_user_id',
        
        // 应用配置
        API_BASE: 'galgame_api_base',
        CONFIG_VERSION: 'galgame_config_version',
        
        // 当前游戏/世界
        CURRENT_WORLD: 'galgame_current_world',
        CURRENT_GAME_ID: 'galgame_current_game_id',

        // ★B-7 修（2026-11-14·AUDIT-LEGACY）：这两键此前**缺失** ⇒ `StateBridge.setCurrentSaveId`
        //   走到 `localStorage.setItem(undefined, id)`，落成字面键名 `"undefined"` 的幽灵项；
        //   而全仓 12+ 个模块读的是真实键 `galgame_current_save_id` ⇒ 设置页切档后游戏侧仍指向旧档（串档）。
        //   现补真键（与 settings-config.js:22 / game-user-settings.js:20 同一命名·全仓唯一真源归一）。
        CURRENT_SAVE_ID: 'galgame_current_save_id',
        CURRENT_CHARACTER_ID: 'galgame_current_character_id',
        
        // 用户设置
        USER_PREFERENCES: 'galgame_user_preferences',
        USER_BIO: 'galgame_user_bio',
        
        // AI设置
        AI_SETTINGS: 'galgame_ai_settings',
        AI_PRESETS: 'galgame_ai_presets',
        AI_SELECTED_PRESET: 'ai_selected_preset',
        
        // 视图模式
        SETTINGS_VIEW_MODE: 'galgame_settings_view_mode',
        
        // 同步通知
        SYNC_NOTIFY: 'galgame_sync_notify',
        
        // 旧版兼容（将被迁移）
        _LEGACY: {
            TOKEN: 'token',
            AUTH_TOKEN: 'auth_token',
            GAME_ID: 'game_id',
            USER_PREFERENCES: 'user_preferences',
            USER_BIO: 'user_bio',
            AI_SETTINGS: 'user_ai_config',
            GAME_MEMORIES: 'game_memories'
        }
    };

    // ★B-7 自愈（2026-11-14·AUDIT-LEGACY）：历史上 `setItem(undefined, …)` 在 localStorage 留下
    //   一个字面键名 `"undefined"` 的幽灵项（无害，但排查时极易误读成"存档 id 丢了"）⇒ 每次加载清一次。
    //   幂等：不存在 → no-op；不碰任何真键。
    try {
        if (typeof localStorage !== 'undefined' && localStorage.getItem('undefined') !== null) {
            localStorage.removeItem('undefined');
            if (typeof console !== 'undefined' && console.log) {
                console.log('[Config] 已清理历史幽灵键 localStorage["undefined"]（B-7 自愈）');
            }
        }
    } catch (_) { /* 隐私模式/禁用 storage ⇒ 静默 */ }

    /**
     * 生成游戏相关的存储键（带gameId前缀）
     * @param {string} gameId - 游戏ID
     * @param {string} type - 数据类型
     * @returns {string} 完整的存储键名
     */
    function getGameStorageKey(gameId, type) {
        if (!gameId) return `galgame_global_${type}`;
        return `galgame_${gameId}_${type}`;
    }

    /**
     * 获取API基础URL
     * 优先级：全局变量 > localStorage > 自动检测
     * @returns {string} API基础URL
     */
    function getAPIBase() {
        // 1. 全局变量（最高优先级）
        if (typeof window !== 'undefined' && window.API_BASE) {
            return window.API_BASE;
        }
        
        // 2. localStorage配置
        const storedBase = localStorage.getItem(STORAGE_KEYS.API_BASE);
        if (storedBase) {
            return storedBase;
        }
        
        // 3. 自动检测环境
        if (typeof window !== 'undefined') {
            const protocol = window.location.protocol;
            
            // 从文件系统打开 (file://) - 开发调试模式
            if (protocol === 'file:') {
                console.warn('[Config] 页面从文件系统打开，使用默认API地址: http://localhost:3000/api');
                console.warn('[Config] 建议通过HTTP服务器访问: http://localhost:3000');
                return 'http://localhost:3000/api';
            }
            
            // HTTP(S) 服务：同源 API（后端同时托管静态页与 API，端口跟随页面来源）
            // TRACK-2026-0720 问题5.4: 原硬编码 localhost:3000 导致测试环境（3001 端口）
            // 全部 API 请求 ERR_CONNECTION_REFUSED，被误判为"后端进程崩溃"
            return window.location.origin + '/api';
        }
        
        // 4. 默认回退
        return 'http://localhost:3000/api';
    }

    /**
     * 获取认证Token
     * @returns {string|null} JWT Token
     */
    function getToken() {
        // 优先使用标准key
        let token = localStorage.getItem(STORAGE_KEYS.TOKEN);
        
        // 兼容旧版key（token / auth_token）
        if (!token) {
            const legacyKeys = [STORAGE_KEYS._LEGACY.AUTH_TOKEN, STORAGE_KEYS._LEGACY.TOKEN];
            for (const legacyKey of legacyKeys) {
                token = localStorage.getItem(legacyKey);
                if (token) {
                    // 自动迁移到新版key（保留旧key 7天，给用户回退窗口）
                    localStorage.setItem(STORAGE_KEYS.TOKEN, token);
                    scheduleLegacyKeyRemoval(legacyKey);
                    console.log('[Config] Token migrated from', legacyKey, 'to', STORAGE_KEYS.TOKEN);
                    break;
                }
            }
        }
        
        return token;
    }

    /**
     * 设置认证Token
     * @param {string} token - JWT Token
     */
    function setToken(token) {
        if (token) {
            localStorage.setItem(STORAGE_KEYS.TOKEN, token);
        } else {
            localStorage.removeItem(STORAGE_KEYS.TOKEN);
        }
    }

    /**
     * 获取当前用户ID
     * @returns {string|null}
     */
    function getUserId() {
        return localStorage.getItem(STORAGE_KEYS.USER_ID) || null;
    }

    /**
     * 设置当前用户ID
     * @param {string} userId
     */
    function setUserId(userId) {
        if (userId) {
            localStorage.setItem(STORAGE_KEYS.USER_ID, userId);
        } else {
            localStorage.removeItem(STORAGE_KEYS.USER_ID);
        }
    }

    /**
     * 获取当前选中的AI预设ID
     * @returns {string|null}
     */
    function getAISelectedPreset() {
        return localStorage.getItem(STORAGE_KEYS.AI_SELECTED_PRESET) || null;
    }

    /**
     * 设置当前选中的AI预设ID
     * @param {string} presetId
     */
    function setAISelectedPreset(presetId) {
        if (presetId) {
            localStorage.setItem(STORAGE_KEYS.AI_SELECTED_PRESET, presetId);
        } else {
            localStorage.removeItem(STORAGE_KEYS.AI_SELECTED_PRESET);
        }
    }

    /**
     * 延迟删除旧版key（默认7天）
     * @param {string} oldKey
     */
    function scheduleLegacyKeyRemoval(oldKey) {
        if (!oldKey) return;
        const removalKey = 'galgame_legacy_removal_' + oldKey;
        const existing = localStorage.getItem(removalKey);
        if (!existing) {
            localStorage.setItem(removalKey, Date.now().toString());
        }
    }

    /**
     * 获取认证请求头
     * @returns {Object} 包含Authorization的请求头对象
     */
    function getAuthHeaders() {
        const headers = {
            'Content-Type': 'application/json'
        };
        
        const token = getToken();
        if (token) {
            headers['Authorization'] = `Bearer ${token}`;
        }
        
        return headers;
    }

    /**
     * 获取当前游戏ID
     * 优先级：URL参数 > 全局变量 > localStorage对象 > localStorage字符串 > 旧版key > 默认值
     * @returns {string} 游戏ID
     */
    function getCurrentGameId() {
        // 1. 从URL参数获取（最高优先级，因为用户可能通过链接切换游戏）
        if (typeof window !== 'undefined') {
            const urlParams = new URLSearchParams(window.location.search);
            const urlId = urlParams.get('id') || urlParams.get('world') || urlParams.get('gameId');
            if (urlId) {
                // 同时同步到 localStorage，供其他页面使用
                localStorage.setItem(STORAGE_KEYS.CURRENT_GAME_ID, urlId);
                return urlId;
            }
        }
        
        // 2. 从currentWorld对象获取
        if (typeof window !== 'undefined' && window.currentWorld && window.currentWorld._id) {
            return window.currentWorld._id;
        }
        
        // 3. 从localStorage获取（兼容对象和字符串格式）
        const worldData = localStorage.getItem(STORAGE_KEYS.CURRENT_WORLD);
        if (worldData) {
            try {
                const world = JSON.parse(worldData);
                if (world && world._id) return world._id;
                // 如果解析出来是字符串（某些页面的旧写法）
                if (typeof world === 'string') return world;
            } catch (e) {
                // 不是JSON，直接当作字符串ID
                return worldData;
            }
        }
        
        // 4. 读取已缓存的gameId
        const cachedId = localStorage.getItem(STORAGE_KEYS.CURRENT_GAME_ID);
        if (cachedId) return cachedId;
        
        // 5. 默认值
        return 'dahuang';
    }
    
    /**
     * 设置当前游戏ID
     * @param {string} gameId - 游戏ID
     */
    function setCurrentGameId(gameId) {
        if (gameId) {
            localStorage.setItem(STORAGE_KEYS.CURRENT_GAME_ID, gameId);
            // 触发自定义事件和跨页面同步
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('gameIdChanged', { detail: { gameId } }));
                DataSync.notify('gameId', { gameId });
            }
        }
    }

    /**
     * 获取游戏数据存储键
     * @param {string} type - 数据类型(characters/worldbook/memories等)
     * @param {string} [gameId] - 可选的游戏ID，默认使用当前游戏
     * @returns {string} 存储键名
     */
    function getGameDataKey(type, gameId) {
        const gid = gameId || getCurrentGameId();
        return getGameStorageKey(gid, type);
    }
    
    /**
     * 跨页面数据同步工具
     * 利用 localStorage 的 storage 事件实现多标签页通信
     */
    const DataSync = {
        notify(type, payload) {
            try {
                const notifyData = {
                    type,
                    payload,
                    timestamp: Date.now(),
                    source: typeof window !== 'undefined' ? window.location.href : 'unknown'
                };
                localStorage.setItem(STORAGE_KEYS.SYNC_NOTIFY, JSON.stringify(notifyData));
            } catch (e) {
                console.warn('[DataSync] Notify failed:', e);
            }
        },
        
        listen(callback) {
            if (typeof window === 'undefined') return;
            
            window.addEventListener('storage', (e) => {
                if (e.key === STORAGE_KEYS.SYNC_NOTIFY && e.newValue) {
                    try {
                        const data = JSON.parse(e.newValue);
                        // 忽略自己发出的通知（通过 source 判断不够可靠，通过 timestamp 近似的）
                        callback(data);
                    } catch (err) {
                        console.warn('[DataSync] Parse notify failed:', err);
                    }
                }
            });
        }
    };

    /**
     * 配置对象
     * @namespace
     */
    const CONFIG = {
        // 版本信息
        VERSION: CONFIG_VERSION,
        
        // API配置（使用getter实现动态计算）
        get API_BASE() { return getAPIBase(); },
        
        // 请求超时时间
        API_TIMEOUT: 30000,
        
        // 重试配置
        RETRY: {
            COUNT: 3,
            DELAY: 1000
        },
        
        // 缓存配置
        CACHE: {
            MEMORY_EXPIRY: 30000,  // 内存缓存30秒
            STORAGE_PREFIX: 'galgame_'
        },

        // 统一的存储键名
        KEYS: STORAGE_KEYS,
        
        // 工具方法
        utils: {
            getGameStorageKey,
            getGameDataKey,
            getToken,
            setToken,
            getUserId,
            setUserId,
            getAISelectedPreset,
            setAISelectedPreset,
            getAuthHeaders,
            getCurrentGameId,
            setCurrentGameId
        },
        
        // 跨页面同步
        DataSync
    };

    /**
     * 配置升级/迁移检查
     */
    function checkMigration() {
        const storedVersion = localStorage.getItem(STORAGE_KEYS.CONFIG_VERSION);
        
        if (storedVersion !== CONFIG_VERSION) {
            console.log('[Config] Migrating from version', storedVersion, 'to', CONFIG_VERSION);
            
            // 执行迁移
            getToken(); // 触发token迁移
            
            // 迁移旧版用户设置键名
            migrateLegacyKey(STORAGE_KEYS._LEGACY.USER_PREFERENCES, STORAGE_KEYS.USER_PREFERENCES);
            migrateLegacyKey(STORAGE_KEYS._LEGACY.USER_BIO, STORAGE_KEYS.USER_BIO);
            migrateLegacyKey(STORAGE_KEYS._LEGACY.AI_SETTINGS, STORAGE_KEYS.AI_SETTINGS);
            migrateLegacyKey(STORAGE_KEYS._LEGACY.GAME_MEMORIES, getGameDataKey('memories'));
            
            // 保存新版本号
            localStorage.setItem(STORAGE_KEYS.CONFIG_VERSION, CONFIG_VERSION);
        }
    }
    
    /**
     * 迁移单个旧版 localStorage 键
     */
    function migrateLegacyKey(oldKey, newKey) {
        if (!oldKey || !newKey) return;
        const oldData = localStorage.getItem(oldKey);
        if (oldData !== null) {
            // 只有新键不存在时才迁移，避免覆盖新数据
            if (localStorage.getItem(newKey) === null) {
                localStorage.setItem(newKey, oldData);
                console.log('[Config] Migrated key:', oldKey, '->', newKey);
            }
            // 可选：删除旧键（暂不删除，保留作为备份）
            // localStorage.removeItem(oldKey);
        }
    }

    // 执行迁移检查
    checkMigration();

    // 暴露到全局
    if (typeof window !== 'undefined') {
        window.APP_CONFIG = CONFIG;
        
        // 同时暴露常用的工具函数
        window.getAPIBase = getAPIBase;
        window.getAuthHeaders = getAuthHeaders;
        window.getToken = getToken;
        window.setToken = setToken;
        window.getUserId = getUserId;
        window.setUserId = setUserId;
        window.getAISelectedPreset = getAISelectedPreset;
        window.setAISelectedPreset = setAISelectedPreset;
        window.setCurrentGameId = setCurrentGameId;
        window.DataSync = DataSync;
    }

    // ========== 全局工具函数（统一放置，避免多文件重复定义） ==========

    /**
     * HTML转义（防止XSS）
     * @param {string} text - 原始文本
     * @returns {string} 转义后的HTML
     */
    function escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    /**
     * 显示提示消息
     * @param {string} message - 消息内容
     * @param {string} type - 类型: info/success/warning/error
     */
    function showToast(message, type = 'info') {
        // 如果页面已有toast容器，使用它
        let container = document.getElementById('toast-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'toast-container';
            container.style.cssText = `
                position: fixed;
                top: 20px;
                left: 50%;
                transform: translateX(-50%);
                z-index: 9999;
                display: flex;
                flex-direction: column;
                gap: 8px;
                pointer-events: none;
            `;
            document.body.appendChild(container);
        }

        const toast = document.createElement('div');
        const colors = {
            info: '#2196F3',
            success: '#4CAF50',
            warning: '#FF9800',
            error: '#F44336'
        };
        toast.style.cssText = `
            padding: 12px 24px;
            border-radius: 8px;
            color: #fff;
            background: ${colors[type] || colors.info};
            font-size: 14px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.3);
            animation: toastSlideIn 0.3s ease;
            pointer-events: auto;
            max-width: 400px;
            word-break: break-word;
        `;
        toast.textContent = message;
        container.appendChild(toast);

        setTimeout(() => {
            toast.style.animation = 'toastSlideOut 0.3s ease';
            setTimeout(() => toast.remove(), 300);
        }, 3000);
    }

    // 暴露工具函数到全局
    if (typeof window !== 'undefined') {
        window.escapeHtml = escapeHtml;
        window.showToast = showToast;
    }

    // === StateBridge：统一状态读写入口 ===
    const StateBridge = {
        // saveId
        getCurrentSaveId() {
            return localStorage.getItem(STORAGE_KEYS.CURRENT_SAVE_ID) || null;
        },
        setCurrentSaveId(saveId) {
            if (saveId) {
                localStorage.setItem(STORAGE_KEYS.CURRENT_SAVE_ID, saveId);
            } else {
                localStorage.removeItem(STORAGE_KEYS.CURRENT_SAVE_ID);
            }
            window.dispatchEvent(new CustomEvent('saveIdChanged', { detail: { saveId } }));
        },

        // characterId
        getCurrentCharacterId() {
            return localStorage.getItem(STORAGE_KEYS.CURRENT_CHARACTER_ID) || null;
        },
        setCurrentCharacterId(charId) {
            if (charId) {
                localStorage.setItem(STORAGE_KEYS.CURRENT_CHARACTER_ID, charId);
            } else {
                localStorage.removeItem(STORAGE_KEYS.CURRENT_CHARACTER_ID);
            }
            window.dispatchEvent(new CustomEvent('characterIdChanged', { detail: { charId } }));
        }
    };

    // 挂载到全局
    if (typeof window !== 'undefined') {
        window.StateBridge = StateBridge;
    }

    // 模块导出（支持ES6模块）
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { CONFIG, STORAGE_KEYS };
    }

    console.log('[Config] Configuration loaded, version:', CONFIG_VERSION);
})();
