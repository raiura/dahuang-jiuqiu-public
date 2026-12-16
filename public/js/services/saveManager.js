/**
 * SaveManager - 存档管理器 v2.2
 *
 * 核心变化：
 * - _collectGameData() 不再调用后端 /memories /experiences API
 * - _restoreGameData() 不再向后端全局集合写入
 * - 所有动态状态通过 SaveStateBridge 从本地运行时收集/恢复
 * - 存档数据采用 v2.0 Schema（包含 characterStates, memories分层, worldbookOverrides 等）
 *
 * @version 2.2.0
 * @since 2026-05-07
 */

(function() {
    'use strict';

    // 配置常量
    const CONFIG = {
        AUTO_SAVE_INTERVAL: 5,
        MAX_SAVES: 50,
        MAX_AUTO_SAVES: 10,
        API_BASE: (typeof window !== 'undefined' && window.APP_CONFIG?.API_BASE)
          || window.API_BASE
          || (window.location.origin + '/api'),
        SCHEMA_VERSION: '2.0'
    };

    class SaveManager {
        constructor() {
            this.saves = [];
            this.currentSaveId = null;
            this.autoSaveCounter = 0;
            this.initialized = false;

            this.listeners = {
                onSaveCreated: [],
                onSaveLoaded: [],
                onSaveDeleted: [],
                onAutoSave: []
            };
        }

        async init() {
            console.log('[SaveManager v2] 初始化...');
            await this.loadSaveList();
            this.initialized = true;
            console.log('[SaveManager v2] 初始化完成，存档数:', this.saves.length);
            return true;
        }

        async createSave(options = {}) {
            const { name, description, isAutoSave = false, gameData } = options;

            // v2.0：从本地运行时收集数据（不再调用后端全局 API）
            const data = gameData || await this._collectGameData();
            if (!data) {
                throw new Error('无法收集游戏数据');
            }

            try {
                const result = await window.API.post('/user/saves', {
                    name: (name && name.trim()) ? name.trim() : this._generateSaveName(isAutoSave),
                    description: description || `对话轮数: ${data.dialogueHistory?.length || 0}`,
                    gameId: data.gameId,
                    data: data,
                    isAutoSave: isAutoSave
                });

                if (result.success) {
                    console.log('[SaveManager v2] 存档已创建:', result.data.name);
                    this.currentSaveId = result.data._id;
                    window.StateBridge.setCurrentSaveId(result.data._id);
                    await this.loadSaveList();
                    this._triggerEvent('onSaveCreated', result.data);
                    if (window.DataSync) window.DataSync.notify('saves', { gameId: data.gameId, action: 'create' });
                    return result.data;
                } else {
                    throw new Error(result.message || '创建存档失败');
                }
            } catch (error) {
                console.error('[SaveManager v2] 创建存档失败:', error);
                return await this._createLocalSave(options);
            }
        }

        async loadSave(saveId) {
            try {
                const result = await window.API.get(`/user/saves/${saveId}`);

                if (result.success) {
                    console.log('[SaveManager v2] 存档已加载:', result.data.name);
                    this.currentSaveId = saveId;

                    // v2.0：通过 SaveStateBridge 恢复到本地运行时
                    await this._restoreGameData(result.data.data, saveId);

                    this._triggerEvent('onSaveLoaded', result.data);
                    window.StateBridge.setCurrentSaveId(saveId);
                    if (result.data.gameId) {
                        window.APP_CONFIG?.utils?.setCurrentGameId?.(result.data.gameId);
                    }
                    if (window.DataSync) window.DataSync.notify('saves', { gameId: result.data.gameId, action: 'load' });

                    return result.data;
                } else {
                    throw new Error(result.message || '加载存档失败');
                }
            } catch (error) {
                console.error('[SaveManager v2] 加载存档失败:', error);
                throw error;
            }
        }

        async updateSave(saveId, updates) {
            try {
                const result = await window.API.put(`/user/saves/${saveId}`, updates);

                if (result.success) {
                    console.log('[SaveManager v2] 存档已更新:', result.data.name);
                    await this.loadSaveList();
                    return result.data;
                } else {
                    throw new Error(result.message || '更新存档失败');
                }
            } catch (error) {
                console.error('[SaveManager v2] 更新存档失败:', error);
                throw error;
            }
        }

        async deleteSave(saveId) {
            try {
                const result = await window.API.delete(`/user/saves/${saveId}`);

                if (result.success) {
                    console.log('[SaveManager v2] 存档已删除:', saveId);
                    this.saves = this.saves.filter(s => s._id !== saveId);
                    this._triggerEvent('onSaveDeleted', { saveId });
                    if (window.DataSync) window.DataSync.notify('saves', { action: 'delete' });
                    return true;
                } else {
                    throw new Error(result.message || '删除存档失败');
                }
            } catch (error) {
                console.error('[SaveManager v2] 删除存档失败:', error);
                throw error;
            }
        }

        async duplicateSave(saveId) {
            try {
                const result = await window.API.post(`/user/saves/${saveId}/duplicate`);

                if (result.success) {
                    console.log('[SaveManager v2] 存档已复制:', result.data.name);
                    await this.loadSaveList();
                    if (window.DataSync) window.DataSync.notify('saves', { gameId: result.data.gameId, action: 'duplicate' });
                    return result.data;
                } else {
                    throw new Error(result.message || '复制存档失败');
                }
            } catch (error) {
                console.error('[SaveManager v2] 复制存档失败:', error);
                throw error;
            }
        }

        async loadSaveList(gameId = null) {
            try {
                const params = gameId ? { gameId } : {};
                const result = await window.API.get('/user/saves', params);

                if (result.success) {
                    this.saves = result.data.saves || [];
                    console.log('[SaveManager v2] 存档列表已加载:', this.saves.length);
                    return this.saves;
                } else {
                    throw new Error(result.message || '加载存档列表失败');
                }
            } catch (error) {
                console.error('[SaveManager v2] 加载存档列表失败:', error);
                this.saves = [];
                return [];
            }
        }

        async checkAutoSave(turnCount) {
            if (turnCount % CONFIG.AUTO_SAVE_INTERVAL === 0) {
                console.log('[SaveManager v2] 触发自动存档，轮数:', turnCount);

                const autoSave = await this.createSave({
                    isAutoSave: true,
                    name: `自动存档 ${new Date().toLocaleString('zh-CN')}`
                });

                this._triggerEvent('onAutoSave', autoSave);
                return autoSave;
            }
            return null;
        }

        async exportSave(saveId) {
            try {
                const save = await this.loadSave(saveId);

                const exportData = {
                    version: CONFIG.SCHEMA_VERSION,
                    exportTime: new Date().toISOString(),
                    save: save
                };

                const blob = new Blob([JSON.stringify(exportData, null, 2)], {
                    type: 'application/json'
                });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `save_${save.name}_${Date.now()}.json`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);

                return true;
            } catch (error) {
                console.error('[SaveManager v2] 导出存档失败:', error);
                throw error;
            }
        }

        async importSave(file) {
            try {
                const text = await file.text();
                const importData = JSON.parse(text);

                if (!importData.save || !importData.save.data) {
                    throw new Error('无效的存档文件格式');
                }

                // 版本校验与迁移
                if (importData.version !== CONFIG.SCHEMA_VERSION) {
                    console.warn('[SaveManager v2] 导入存档版本不匹配:', importData.version, '->', CONFIG.SCHEMA_VERSION);
                }

                const newSave = await this.createSave({
                    name: `${importData.save.name} (导入)`,
                    description: importData.save.description,
                    gameData: importData.save.data
                });

                return newSave;
            } catch (error) {
                console.error('[SaveManager v2] 导入存档失败:', error);
                throw error;
            }
        }

        getSaves() {
            return [...this.saves];
        }

        getSavesByGameId(gameId) {
            return this.saves.filter(s => s.gameId === gameId);
        }

        getAutoSaves() {
            return this.saves.filter(s => s.isAutoSave);
        }

        getManualSaves() {
            return this.saves.filter(s => !s.isAutoSave);
        }

        on(event, callback) {
            if (this.listeners[event]) {
                this.listeners[event].push(callback);
            }
        }

        off(event, callback) {
            if (this.listeners[event]) {
                this.listeners[event] = this.listeners[event].filter(cb => cb !== callback);
            }
        }

        // ==================== 私有方法 ====================

        _triggerEvent(event, data) {
            if (this.listeners[event]) {
                this.listeners[event].forEach(callback => {
                    try {
                        callback(data);
                    } catch (e) {
                        console.error('[SaveManager v2] 事件处理错误:', e);
                    }
                });
            }
        }

        /**
         * v2.0 核心变更：通过 SaveStateBridge 从本地运行时收集数据
         * 不再调用后端 /memories /experiences 等全局 API
         */
        async _collectGameData() {
            const gameId = window.currentWorld?._id || null;
            const characterId = window.currentCharacter?.id || null;
            const saveId = this.currentSaveId;

            // 使用 SaveStateBridge 收集完整的本地状态
            if (window.saveStateBridge) {
                const data = window.saveStateBridge.dumpToSave({
                    gameId,
                    saveId,
                    characterId
                });
                return data;
            }

            // 降级：如果没有 SaveStateBridge，使用传统方式收集
            console.warn('[SaveManager v2] SaveStateBridge 不可用，使用降级收集方式');
            return this._legacyCollectGameData();
        }

        /**
         * v2.0 核心变更：通过 SaveStateBridge 恢复到本地运行时
         * 不再向后端全局集合写入
         */
        async _restoreGameData(data, saveId) {
            console.log('[SaveManager v2] 恢复游戏数据:', saveId);

            if (window.saveStateBridge) {
                window.saveStateBridge.loadFromSave(data, saveId);
            } else {
                console.warn('[SaveManager v2] SaveStateBridge 不可用，使用降级恢复方式');
                this._legacyRestoreGameData(data, saveId);
            }

            // 触发事件通知各模块刷新
            window.dispatchEvent(new CustomEvent('gameDataRestored', {
                detail: data
            }));
        }

        /**
         * 降级收集方式（当 SaveStateBridge 不可用时）
         */
        _legacyCollectGameData() {
            const gameId = window.currentWorld?._id || null;
            const characterId = window.currentCharacter?.id || null;

            let dialogueHistory = [];
            let characterState = {};

            if (window.sessionManager) {
                dialogueHistory = window.sessionManager.getChatHistory();
                characterState = window.sessionManager.getCharacterState();
            } else {
                dialogueHistory = window.chatHistory || [];
            }

            return {
                version: CONFIG.SCHEMA_VERSION,
                gameId,
                collectedAt: new Date().toISOString(),
                dialogueHistory: dialogueHistory.map(msg => ({
                    role: msg.role,
                    content: msg.text || msg.content,
                    character: msg.character || null,
                    timestamp: msg.timestamp
                })),
                currentScene: window.currentScene || null,
                characterStates: {
                    [characterId]: characterState
                },
                memories: { short: [], long: [], core: [] },
                experiences: {},
                worldbookOverrides: {},
                variables: window.gameVariables || {},
                // SLG_RESERVED: worldState 字段保留但置空（v1.1 精简版暂停地图/时间引擎）
                worldState: {
                    gameTime: { day: 1, hour: 8 },
                    currentLocation: '',
                    weather: ''
                },
                saveAIConfig: null
            };
        }

        /**
         * 降级恢复方式（当 SaveStateBridge 不可用时）
         */
        _legacyRestoreGameData(data, saveId) {
            if (window.sessionManager && data.dialogueHistory) {
                window.sessionManager.clear(true);

                const characterId = data.characterId;
                const characterState = data.characterStates?.[characterId] || {};

                window.sessionManager.updateCharacterState({
                    favor: characterState.favor || 50,
                    trust: characterState.trust || 50,
                    mood: characterState.mood || '平静',
                    absolute: true
                });

                data.dialogueHistory.forEach(msg => {
                    window.sessionManager.addMessage({
                        role: msg.role === 'narration' ? 'narration' : msg.role,
                        content: msg.content,
                        character: msg.character
                    });
                });

                if (typeof window.restoreChatHistory === 'function') {
                    window.restoreChatHistory();
                }
            }

            if (data.variables) {
                window.gameVariables = data.variables;
            }
        }

        _generateSaveName(isAutoSave) {
            const now = new Date();
            const timeStr = now.toLocaleString('zh-CN');
            const ms = now.getMilliseconds().toString().padStart(3, '0');
            if (isAutoSave) {
                return `自动存档 ${timeStr}.${ms}`;
            }
            return `手动存档 ${timeStr}.${ms}`;
        }

        _getLocalStorageUsage() {
            let total = 0;
            for (const key in localStorage) {
                if (localStorage.hasOwnProperty(key)) {
                    total += (localStorage[key].length + key.length) * 2; // UTF-16 = 2 bytes per char
                }
            }
            return total;
        }

        async _createLocalSave(options) {
            console.warn('[SaveManager v2] 使用降级方案：localStorage 存档');

            const data = options.gameData || await this._collectGameData();
            const saveKey = `galgame_local_save_${Date.now()}`;

            const localSave = {
                _id: saveKey,
                name: (options.name && options.name.trim()) ? options.name.trim() : this._generateSaveName(options.isAutoSave),
                description: options.description || '',
                gameId: data.gameId,
                isAutoSave: options.isAutoSave || false,
                isLocal: true,
                data: data,
                stats: {
                    createdAt: new Date(),
                    updatedAt: new Date()
                },
                createdAt: new Date().toISOString()
            };

            const localSaves = JSON.parse(localStorage.getItem('galgame_local_saves') || '[]');
            localSaves.push(localSave);

            try {
                localStorage.setItem('galgame_local_saves', JSON.stringify(localSaves));
            } catch (e) {
                if (e.name === 'QuotaExceededError' || e.code === 22) {
                    console.error('[SaveManager v2] localStorage 空间不足，建议删除旧存档');
                    throw new Error('本地存储空间不足，请删除一些旧存档后重试');
                }
                throw e;
            }

            return localSave;
        }

        _getAuthHeaders() {
            const token = localStorage.getItem('galgame_token');
            return {
                'Content-Type': 'application/json',
                'Authorization': token ? `Bearer ${token}` : ''
            };
        }
    }

    // 创建单例
    const saveManager = new SaveManager();

    // 暴露到全局
    if (typeof window !== 'undefined') {
        window.SaveManager = SaveManager;
        window.saveManager = saveManager;
    }

    // 模块导出
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = SaveManager;
    }

    console.log('[SaveManager v2] 模块已加载');
})();
