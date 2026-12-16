/**
 * SessionManager - 会话管理器
 * 
 * 功能：
 * 1. 自动保存对话历史、角色状态到 localStorage
 * 2. 页面加载时自动恢复会话数据
 * 3. 防抖保存机制，避免频繁写入
 * 4. 数据完整性校验
 * 
 * 修复问题：
 * - P0-1: 对话历史丢失
 * - P0-2: 角色状态丢失
 * - P0-3: 当前角色丢失
 * 
 * @version 1.0.0
 * @since 2026-04-08
 */

(function() {
    'use strict';

    // 配置常量
    const CONFIG = {
        // localStorage 键名前缀
        STORAGE_KEY_PREFIX: 'galgame_session_',
        
        // 防抖延迟 (ms)
        SAVE_DEBOUNCE: 500,
        
        // 自动保存触发间隔 (轮)
        AUTO_SAVE_INTERVAL: 1,
        
        // 最大历史记录数
        MAX_HISTORY: 200,
        
        // 数据版本号 (用于迁移)
        DATA_VERSION: '1.0.0'
    };

    class SessionManager {
        constructor() {
            this.gameId = null;
            this.saveId = null;
            this.characterId = null;
            this.userId = null;
            
            // 会话数据
            this.sessionData = {
                version: CONFIG.DATA_VERSION,
                gameId: null,
                characterId: null,
                characterName: null,
                characterState: {
                    favor: 50,
                    trust: 50,
                    mood: '平静'
                },
                chatHistory: [],
                memoryStats: {
                    short: 0,
                    long: 0,
                    core: 0
                },
                lastSaveTime: null,
                saveCount: 0
            };
            
            // 防抖定时器
            this.saveTimer = null;
            
            // 是否已初始化
            this.initialized = false;
            
            // 监听页面关闭事件
            this._setupBeforeUnload();
        }

        /**
         * 初始化会话管理器
         * @param {Object} options - 配置选项
         * @param {string} options.gameId - 游戏ID
         * @param {string} options.characterId - 角色ID
         * @param {string} options.userId - 用户ID (可选)
         */
        init(options = {}) {
            console.log('[SessionManager] 初始化...', options);
            
            this.gameId = options.gameId || this._getCurrentGameId();
            this.saveId = options.saveId || this._getCurrentSaveId();
            this.characterId = options.characterId || this._getCurrentCharacterId();
            this.userId = options.userId || this._getCurrentUserId();
            
            if (!this.gameId) {
                console.warn('[SessionManager] 未找到 gameId，使用内存模式');
                this.gameId = 'memory_' + Date.now();
                this.memoryMode = true; // 标记为内存模式，不持久化到 localStorage
            } else {
                this.memoryMode = false;
            }
            
            // 尝试恢复已有会话
            const restored = this.restore();
            
            // 如果有角色ID但未恢复，则更新角色ID
            if (this.characterId && !restored) {
                this.sessionData.characterId = this.characterId;
            }
            
            this.initialized = true;
            console.log('[SessionManager] 初始化完成', { restored, gameId: this.gameId, saveId: this.saveId });
            
            return restored;
        }

        /**
         * 添加对话消息
         * @param {Object} message - 消息对象
         * @param {string} message.role - 角色: 'user' | 'ai' | 'narration'
         * @param {string} message.content - 消息内容
         * @param {string} message.character - AI角色名称 (role='ai'时)
         * @param {Object} message.state - 角色状态变化 (可选)
         */
        addMessage(message) {
            if (!this.initialized) {
                console.warn('[SessionManager] 未初始化，无法添加消息');
                return false;
            }
            
            // 构建消息记录
            const record = {
                id: `msg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
                role: message.role,
                content: message.content,
                character: message.character || null,
                timestamp: new Date().toISOString(),
                turn: this.sessionData.chatHistory.length + 1
            };
            
            // 如果有状态变化，更新角色状态
            if (message.state) {
                this.updateCharacterState(message.state);
            }
            
            // 添加到历史记录
            this.sessionData.chatHistory.push(record);
            
            // 限制历史记录数量
            if (this.sessionData.chatHistory.length > CONFIG.MAX_HISTORY) {
                this.sessionData.chatHistory = this.sessionData.chatHistory.slice(-CONFIG.MAX_HISTORY);
            }
            
            // 防抖保存
            this._debouncedSave();
            
            return record;
        }

        /**
         * 更新角色状态
         * @param {Object} state - 状态对象
         * @param {number} state.favor - 好感度变化
         * @param {number} state.trust - 信任度变化
         * @param {string} state.mood - 心情
         * @param {boolean} state.absolute - 是否为绝对值 (默认false表示增量)
         */
        updateCharacterState(state) {
            if (!state) return;
            
            const currentState = this.sessionData.characterState;
            
            if (state.absolute) {
                // 直接设置绝对值
                if (state.favor !== undefined) currentState.favor = this._clamp(state.favor, 0, 100);
                if (state.trust !== undefined) currentState.trust = this._clamp(state.trust, 0, 100);
                if (state.mood !== undefined) currentState.mood = state.mood;
            } else {
                // 增量更新
                if (state.favor !== undefined) {
                    currentState.favor = this._clamp(currentState.favor + state.favor, 0, 100);
                }
                if (state.trust !== undefined) {
                    currentState.trust = this._clamp(currentState.trust + state.trust, 0, 100);
                }
                if (state.mood !== undefined) currentState.mood = state.mood;
            }
            
            console.log('[SessionManager] 角色状态更新:', currentState);
            
            // 防抖保存
            this._debouncedSave();
        }

        /**
         * 设置当前角色
         * @param {Object} character - 角色对象
         * @param {string} character.id - 角色ID
         * @param {string} character.name - 角色名称
         * @param {Object} character.state - 角色初始状态
         */
        setCharacter(character) {
            if (!character) return;
            
            this.characterId = character.id;
            this.sessionData.characterId = character.id;
            this.sessionData.characterName = character.name;
            
            // 如果提供了状态，更新状态
            if (character.state) {
                this.sessionData.characterState = {
                    ...this.sessionData.characterState,
                    ...character.state
                };
            }
            
            console.log('[SessionManager] 设置角色:', character.name);
            
            // 立即保存
            this.save();
        }

        /**
         * 保存会话到 localStorage
         */
        save() {
            if (!this.gameId) {
                console.warn('[SessionManager] 无 gameId，无法保存');
                return false;
            }
            
            // 内存模式下不持久化到 localStorage
            if (this.memoryMode) {
                console.log('[SessionManager] 内存模式，跳过持久化');
                return true;
            }
            
            try {
                // 更新元数据
                this.sessionData.lastSaveTime = new Date().toISOString();
                this.sessionData.saveCount++;
                this.sessionData.gameId = this.gameId;
                
                // 序列化并存储
                const key = this._getStorageKey();
                const data = JSON.stringify(this.sessionData);
                localStorage.setItem(key, data);
                
                console.log('[SessionManager] 会话已保存', {
                    gameId: this.gameId,
                    messages: this.sessionData.chatHistory.length,
                    saveTime: this.sessionData.lastSaveTime
                });
                
                // 触发自定义事件，通知其他页面
                this._notifyOtherPages();
                
                return true;
            } catch (error) {
                console.error('[SessionManager] 保存失败:', error);
                return false;
            }
        }

        /**
         * 从 localStorage 恢复会话
         */
        restore() {
            if (!this.gameId) {
                console.warn('[SessionManager] 无 gameId，无法恢复');
                return false;
            }
            
            try {
                const key = this._getStorageKey();
                const data = localStorage.getItem(key);
                
                if (!data) {
                    console.log('[SessionManager] 无历史会话，开始新会话');
                    return false;
                }
                
                const parsed = JSON.parse(data);
                
                // 版本校验
                if (parsed.version !== CONFIG.DATA_VERSION) {
                    console.warn('[SessionManager] 数据版本不匹配，尝试迁移');
                    const migrated = this._migrateData(parsed);
                    if (migrated) {
                        this.sessionData = migrated;
                    } else {
                        return false;
                    }
                } else {
                    this.sessionData = parsed;
                }
                
                // 恢复角色ID
                this.characterId = this.sessionData.characterId;
                
                console.log('[SessionManager] 会话已恢复', {
                    gameId: this.sessionData.gameId,
                    characterId: this.characterId,
                    messages: this.sessionData.chatHistory.length,
                    lastSaveTime: this.sessionData.lastSaveTime
                });
                
                return true;
            } catch (error) {
                console.error('[SessionManager] 恢复失败:', error);
                return false;
            }
        }

        /**
         * 获取会话数据
         */
        getSessionData() {
            return { ...this.sessionData };
        }

        /**
         * 获取对话历史
         */
        getChatHistory() {
            return [...this.sessionData.chatHistory];
        }

        /**
         * 获取角色状态
         */
        getCharacterState() {
            return { ...this.sessionData.characterState };
        }

        /**
         * 清空会话数据
         * @param {boolean} keepCharacter - 是否保留角色信息
         */
        clear(keepCharacter = false) {
            const characterInfo = keepCharacter ? {
                characterId: this.sessionData.characterId,
                characterName: this.sessionData.characterName,
                characterState: this.sessionData.characterState
            } : {};
            
            this.sessionData = {
                version: CONFIG.DATA_VERSION,
                gameId: this.gameId,
                chatHistory: [],
                memoryStats: { short: 0, long: 0, core: 0 },
                lastSaveTime: new Date().toISOString(),
                saveCount: 0,
                ...characterInfo
            };
            
            this.save();
            console.log('[SessionManager] 会话已清空', { keepCharacter });
        }

        /**
         * 导出会话数据 (用于存档功能)
         */
        export() {
            return {
                ...this.sessionData,
                exportTime: new Date().toISOString()
            };
        }

        /**
         * 导入会话数据
         */
        import(data) {
            if (!data || !data.chatHistory) {
                console.error('[SessionManager] 无效的数据格式');
                return false;
            }
            
            this.sessionData = {
                ...this.sessionData,
                chatHistory: data.chatHistory || [],
                characterState: data.characterState || this.sessionData.characterState,
                memoryStats: data.memoryStats || { short: 0, long: 0, core: 0 }
            };
            
            this.save();
            console.log('[SessionManager] 会话已导入');
            return true;
        }

        /**
         * 防抖保存
         * @private
         */
        _debouncedSave() {
            if (this.saveTimer) {
                clearTimeout(this.saveTimer);
            }
            
            this.saveTimer = setTimeout(() => {
                this.save();
            }, CONFIG.SAVE_DEBOUNCE);
        }

        /**
         * 获取 storage key
         * @private
         */
        _getStorageKey() {
            return this.saveId
                ? `${CONFIG.STORAGE_KEY_PREFIX}${this.saveId}_${this.gameId}`
                : `${CONFIG.STORAGE_KEY_PREFIX}${this.gameId}`;
        }

        /**
         * 获取当前存档ID
         * @private
         */
        _getCurrentSaveId() {
            return localStorage.getItem('galgame_current_save_id') || null;
        }

        /**
         * 获取当前游戏ID
         * @private
         */
        _getCurrentGameId() {
            // 从全局变量获取
            if (window.currentWorld && window.currentWorld._id) {
                return window.currentWorld._id;
            }
            
            // 从 localStorage 获取
            const worldData = localStorage.getItem('galgame_current_world');
            if (worldData) {
                try {
                    const world = JSON.parse(worldData);
                    return world._id;
                } catch (e) {
                    console.warn('[SessionManager] 解析 world 数据失败');
                }
            }
            
            // 从 URL 参数获取
            const urlParams = new URLSearchParams(window.location.search);
            return urlParams.get('gameId');
        }

        /**
         * 获取当前角色ID
         * @private
         */
        _getCurrentCharacterId() {
            if (window.currentCharacter && window.currentCharacter.id) {
                return window.currentCharacter.id;
            }
            return localStorage.getItem('galgame_current_character_id');
        }

        /**
         * 获取当前用户ID
         * @private
         */
        _getCurrentUserId() {
            const userData = localStorage.getItem('galgame_user');
            if (userData) {
                try {
                    const user = JSON.parse(userData);
                    return user.id || user._id;
                } catch (e) {
                    console.warn('[SessionManager] 解析 user 数据失败');
                }
            }
            return null;
        }

        /**
         * 数值范围限制
         * @private
         */
        _clamp(value, min, max) {
            return Math.min(Math.max(value, min), max);
        }

        /**
         * 数据迁移 (版本升级时使用)
         * @private
         */
        _migrateData(oldData) {
            // 这里可以实现数据迁移逻辑
            // 例如从旧版本格式转换为新版本格式
            console.log('[SessionManager] 数据迁移:', oldData.version, '->', CONFIG.DATA_VERSION);
            
            // 简单迁移：保留核心数据，重置版本号
            return {
                version: CONFIG.DATA_VERSION,
                gameId: oldData.gameId,
                characterId: oldData.characterId,
                characterName: oldData.characterName,
                characterState: oldData.characterState || { favor: 50, trust: 50, mood: '平静' },
                chatHistory: oldData.chatHistory || [],
                memoryStats: oldData.memoryStats || { short: 0, long: 0, core: 0 },
                lastSaveTime: oldData.lastSaveTime,
                saveCount: oldData.saveCount || 0
            };
        }

        /**
         * 设置页面关闭监听
         * @private
         */
        _setupBeforeUnload() {
            window.addEventListener('beforeunload', () => {
                // 页面关闭前立即保存
                if (this.initialized) {
                    this.save();
                }
            });
        }

        /**
         * 通知其他页面数据变化
         * @private
         */
        _notifyOtherPages() {
            // 使用 localStorage 事件进行跨页面通信
            const notifyKey = `${CONFIG.STORAGE_KEY_PREFIX}notify`;
            const notifyData = {
                gameId: this.gameId,
                timestamp: Date.now(),
                action: 'update'
            };
            
            try {
                localStorage.setItem(notifyKey, JSON.stringify(notifyData));
            } catch (e) {
                // 忽略错误
            }
        }
    }

    // 创建单例实例
    const sessionManager = new SessionManager();

    // 暴露到全局
    if (typeof window !== 'undefined') {
        window.SessionManager = SessionManager;
        window.sessionManager = sessionManager;
    }

    // 模块导出
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = SessionManager;
    }

    console.log('[SessionManager] 模块已加载');
})();
