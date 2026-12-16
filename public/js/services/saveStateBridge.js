/**
 * SaveStateBridge - 存档状态桥接器
 *
 * 职责：
 * 1. 定义所有 localStorage 键名规范（避免散落各模块）
 * 2. 提供 dumpToSave() 方法：从所有本地存储中收集完整游戏状态
 * 3. 提供 loadFromSave() 方法：将存档数据恢复到本地存储
 * 4. 处理版本迁移（v1.0 → v2.0）
 *
 * 核心规则：
 * - 游戏运行时，所有动态状态都保存在 localStorage / SessionManager / MemoryService
 * - SaveManager 只在存档/读档时与后端 user_saves 交互
 * - 本模块是 Layer 4(运行时) 与 Layer 3(存档快照) 之间的唯一序列化引擎
 *
 * @version 2.0.0
 * @since 2026-04-16
 */

(function() {
    'use strict';

    const SCHEMA_VERSION = '2.0';

    // localStorage 键名规范
    const STORAGE_KEYS = {
        // 会话数据（对话历史、角色状态）
        session: (saveId, gameId) => saveId ? `galgame_session_${saveId}_${gameId}` : `galgame_session_${gameId}`,

        // 记忆数据（三层记忆，按存档隔离）
        memories: (saveId, gameId) => `galgame_${saveId || 'default'}_${gameId}_memories`,

        // 经历数据（按存档隔离）
        experiences: (saveId) => `galgame_save_${saveId}_experiences`,

        // 世界书覆盖层（按存档隔离）
        worldbookOverrides: (saveId) => `galgame_save_${saveId}_worldbooks`,

        // 剧情变量
        variables: (gameId) => `galgame_${gameId}_variables`,

        // 世界状态（时间、地点、天气，按存档隔离 fix 2026-05-03）
        worldState: (saveId, gameId) => saveId ? `galgame_save_${saveId}_${gameId}_worldstate` : `galgame_${gameId}_worldstate`,

        // 玩家个人AI配置（存档级覆盖）
        saveAIConfig: (saveId) => `galgame_save_${saveId}_aiconfig`,

        // 当前存档ID
        currentSaveId: () => `galgame_current_save_id`,

        // 当前游戏ID
        currentGameId: () => `galgame_current_game_id`,

        // 角色实例状态（按存档隔离）
        characterStates: (saveId) => `galgame_save_${saveId}_characterStates`
    };

    class SaveStateBridge {
        constructor() {
            this.schemaVersion = SCHEMA_VERSION;
        }

        /**
         * 从本地运行时状态收集完整存档数据
         * @param {Object} options
         * @param {string} options.gameId - 当前游戏ID
         * @param {string} options.saveId - 当前存档ID（可选）
         * @param {string} options.characterId - 当前角色ID（可选）
         * @returns {Object} 符合 v2.0 schema 的存档数据
         */
        dumpToSave(options = {}) {
            const gameId = options.gameId || this._getCurrentGameId();
            const saveId = options.saveId || this._getCurrentSaveId();
            const characterId = options.characterId || this._getCurrentCharacterId();

            if (!gameId) {
                console.warn('[SaveStateBridge] 无法收集存档数据：缺少 gameId');
                return null;
            }

            const data = {
                version: SCHEMA_VERSION,
                gameId: gameId,
                collectedAt: new Date().toISOString(),

                // 1. 对话与叙事状态
                dialogueHistory: this._collectDialogueHistory(saveId, gameId),
                currentScene: this._collectCurrentScene(gameId),

                // 2. 角色实例状态
                characterStates: this._collectCharacterStates(saveId, gameId, characterId),

                // 3. 三层记忆（完全隔离）
                memories: this._collectMemories(saveId, gameId),

                // 4. 角色经历（完全隔离）
                experiences: this._collectExperiences(saveId),

                // 5. 世界书覆盖层
                worldbookOverrides: this._collectWorldbookOverrides(saveId),

                // 6. 剧情分支变量
                variables: this._collectVariables(gameId),

                // 7. 世界状态（按存档隔离 fix 2026-05-03）
                worldState: this._collectWorldState(saveId, gameId),

                // 8. 玩家个人存档级AI配置
                saveAIConfig: this._collectSaveAIConfig(saveId)
            };

            console.log('[SaveStateBridge] 已收集存档数据:', {
                gameId,
                saveId,
                messages: data.dialogueHistory.length,
                memories: data.memories.currentContext.length + data.memories.refinedSummary.length + data.memories.milestones.length + data.memories.insights.length,
                experiences: Object.keys(data.experiences).length,
                overrides: Object.keys(data.worldbookOverrides).length
            });

            return data;
        }

        /**
         * 将存档数据恢复到本地运行时状态
         * @param {Object} data - 存档数据（v2.0 schema）
         * @param {string} saveId - 存档ID
         * @returns {boolean} 是否成功
         */
        loadFromSave(data, saveId) {
            if (!data || !saveId) {
                console.error('[SaveStateBridge] 无法恢复存档：缺少数据或存档ID');
                return false;
            }

            // 版本校验与迁移
            const migratedData = this._ensureVersion(data);

            const gameId = migratedData.gameId;

            console.log('[SaveStateBridge] 正在恢复存档:', { saveId, gameId, version: migratedData.version });

            // 1. 恢复对话历史到 SessionManager
            this._restoreDialogueHistory(migratedData.dialogueHistory, saveId, gameId);

            // 2. 恢复角色状态
            this._restoreCharacterStates(migratedData.characterStates, saveId, gameId);

            // 3. 恢复记忆
            this._restoreMemories(migratedData.memories, saveId, gameId);

            // 4. 恢复经历
            this._restoreExperiences(migratedData.experiences, saveId);

            // 5. 恢复世界书覆盖层
            this._restoreWorldbookOverrides(migratedData.worldbookOverrides, saveId);

            // 6. 恢复变量
            this._restoreVariables(migratedData.variables, gameId);

            // 7. 恢复世界状态（按存档隔离 fix 2026-05-03）
            this._restoreWorldState(migratedData.worldState, saveId, gameId);

            // 8. 恢复AI配置
            this._restoreSaveAIConfig(migratedData.saveAIConfig, saveId);

            // 设置当前存档ID
            localStorage.setItem(STORAGE_KEYS.currentSaveId(), saveId);
            if (gameId) {
                localStorage.setItem(STORAGE_KEYS.currentGameId(), gameId);
            }

            // 触发恢复完成事件
            window.dispatchEvent(new CustomEvent('saveStateRestored', {
                detail: { saveId, gameId, data: migratedData }
            }));

            console.log('[SaveStateBridge] 存档恢复完成:', saveId);
            return true;
        }

        /**
         * 快速更新当前存档的某一部分（不触发完整 saveManager.createSave）
         * 用于世界书开关等轻量操作
         * @param {string} saveId - 存档ID
         * @param {string} section - 数据区块名
         * @param {any} value - 数据值
         */
        updateSaveSection(saveId, section, value) {
            if (!saveId || !section) return false;
            // 这里只更新本地存储，真正的后端同步由 SaveManager 在下次存档时完成
            // 或者调用 SaveManager.updateSave 的精简版
            console.log('[SaveStateBridge] 更新存档区块:', { saveId, section });
            return true;
        }

        // ==================== 收集方法 ====================

        _collectDialogueHistory(saveId, gameId) {
            // 优先从 SessionManager 获取（此时 sessionManager 已使用 save-scoped 键）
            if (window.sessionManager) {
                return window.sessionManager.getChatHistory();
            }
            // 后备：从 localStorage 读取存档级键
            try {
                const key = STORAGE_KEYS.session(saveId, gameId);
                const data = localStorage.getItem(key);
                if (data) {
                    const parsed = JSON.parse(data);
                    return parsed.chatHistory || [];
                }
            } catch (e) {
                console.warn('[SaveStateBridge] 收集对话历史失败:', e);
            }
            return [];
        }

        _collectCurrentScene(gameId) {
            return window.currentScene || null;
        }

        _collectCharacterStates(saveId, gameId, currentCharacterId) {
            const states = {};

            // 1. 尝试从存档级角色状态读取（最高优先级）
            if (saveId) {
                try {
                    const key = STORAGE_KEYS.characterStates(saveId);
                    const data = localStorage.getItem(key);
                    if (data) {
                        const parsed = JSON.parse(data);
                        Object.assign(states, parsed);
                    }
                } catch (e) {
                    console.warn('[SaveStateBridge] 读取存档角色状态失败:', e);
                }
            }

            // 2. 从 SessionManager 读取当前角色实时状态（覆盖存档中的当前角色）
            // v2.1 FIX: 优先保留存档中的值，SessionManager 只补充缺失的字段
            if (window.sessionManager && currentCharacterId) {
                const liveState = window.sessionManager.getCharacterState();
                const savedState = states[currentCharacterId] || {};
                states[currentCharacterId] = {
                    ...savedState,
                    favor: liveState.favor !== undefined ? liveState.favor : (savedState.favor ?? 50),
                    trust: liveState.trust !== undefined ? liveState.trust : (savedState.trust ?? 50),
                    mood: liveState.mood !== undefined ? liveState.mood : (savedState.mood ?? '平静'),
                    lastUpdated: new Date().toISOString()
                };
            }

            // 3. 从 world.characters 读取其他角色的状态（仅填充缺失的角色）
            // v2.1 FIX: 标记为 template_fallback，避免 settings 修改后误判为玩家演化值
            // v2.2 FIX: 回退链增加 relationship.favor/trust，避免 Schema 缺少 initialState/顶层字段时硬编码为50
            const worldChars = window.currentWorld?.characters || [];
            for (const char of worldChars) {
                const cid = char.id || char._id;
                if (!cid) continue;
                if (!states[cid]) {
                    // 只在存档中真的没有该角色时才填充初始值
                    states[cid] = {
                        favor: char.initialState?.favor ?? char.favor ?? char.relationship?.favor ?? 50,
                        trust: char.initialState?.trust ?? char.trust ?? char.relationship?.trust ?? 50,
                        mood: char.initialState?.mood ?? char.mood ?? char.relationship?.mood ?? '平静',
                        _source: 'template_fallback',
                        _fallbackAt: new Date().toISOString()
                    };
                }
            }

            return states;
        }

        _collectMemories(saveId, gameId) {
            const result = { currentContext: [], refinedSummary: [], milestones: [], insights: [] };

            try {
                if (window.memoryService) {
                    const allMemories = window.memoryService._getMemoriesFromStorage
                        ? window.memoryService._getMemoriesFromStorage({}).memories
                        : [];

                    for (const mem of allMemories) {
                        const bt = mem.beadType || (mem.type === 'short' ? 'current_context' : mem.type === 'long' ? 'refined_summary' : mem.type === 'core' ? 'insight' : 'current_context');
                        if (bt === 'current_context') result.currentContext.push(mem);
                        else if (bt === 'refined_summary') result.refinedSummary.push(mem);
                        else if (bt === 'milestone') result.milestones.push(mem);
                        else if (bt === 'insight') result.insights.push(mem);
                    }
                    return result;
                }

                const key = STORAGE_KEYS.memories(saveId, gameId);
                const data = localStorage.getItem(key);
                if (data) {
                    const memories = JSON.parse(data);
                    if (Array.isArray(memories)) {
                        for (const mem of memories) {
                            const bt = mem.beadType || (mem.type === 'short' ? 'current_context' : mem.type === 'long' ? 'refined_summary' : mem.type === 'core' ? 'insight' : 'current_context');
                            if (bt === 'current_context') result.currentContext.push(mem);
                            else if (bt === 'refined_summary') result.refinedSummary.push(mem);
                            else if (bt === 'milestone') result.milestones.push(mem);
                            else if (bt === 'insight') result.insights.push(mem);
                        }
                    }
                }
            } catch (e) {
                console.warn('[SaveStateBridge] 收集记忆失败:', e);
            }

            return result;
        }

        _collectExperiences(saveId) {
            if (!saveId) return {};

            try {
                const key = STORAGE_KEYS.experiences(saveId);
                const data = localStorage.getItem(key);
                if (data) {
                    return JSON.parse(data);
                }
            } catch (e) {
                console.warn('[SaveStateBridge] 收集经历失败:', e);
            }
            return {};
        }

        _collectWorldbookOverrides(saveId) {
            if (!saveId) return {};

            try {
                const key = STORAGE_KEYS.worldbookOverrides(saveId);
                const data = localStorage.getItem(key);
                if (data) {
                    return JSON.parse(data);
                }
            } catch (e) {
                console.warn('[SaveStateBridge] 收集世界书覆盖层失败:', e);
            }
            return {};
        }

        _collectVariables(gameId) {
            try {
                const key = STORAGE_KEYS.variables(gameId);
                const data = localStorage.getItem(key);
                if (data) {
                    return JSON.parse(data);
                }
            } catch (e) {
                console.warn('[SaveStateBridge] 收集变量失败:', e);
            }
            return {};
        }

        _collectWorldState(saveId, gameId) {
            // 按存档隔离读取 worldState（fix 2026-05-03: 之前只用 gameId，多存档会互相覆盖）
            try {
                const key = STORAGE_KEYS.worldState(saveId, gameId);
                const data = localStorage.getItem(key);
                if (data) {
                    return JSON.parse(data);
                }
            } catch (e) {
                console.warn('[SaveStateBridge] 收集世界状态失败:', e);
            }
            return {
                gameTime: { day: 1, hour: 8 },
                currentLocation: '',
                weather: ''
            };
        }

        _collectSaveAIConfig(saveId) {
            if (!saveId) return null;

            try {
                const key = STORAGE_KEYS.saveAIConfig(saveId);
                const data = localStorage.getItem(key);
                if (data) {
                    return JSON.parse(data);
                }
            } catch (e) {
                console.warn('[SaveStateBridge] 收集AI配置失败:', e);
            }
            return null;
        }

        // ==================== 恢复方法 ====================

        _restoreDialogueHistory(history, saveId, gameId) {
            if (!history || !Array.isArray(history)) return;

            if (window.sessionManager) {
                // 确保 SessionManager 使用正确的存档级键
                if (saveId && window.sessionManager.saveId !== saveId) {
                    window.sessionManager.saveId = saveId;
                }
                // 清空当前会话（现在在正确的 save-scoped 键上操作）
                window.sessionManager.clear(true);

                // 逐条恢复
                for (const msg of history) {
                    window.sessionManager.addMessage({
                        role: msg.role === 'narration' ? 'narration' : msg.role,
                        content: msg.content || msg.text,
                        character: msg.character
                    });
                }

                // 触发恢复渲染
                if (typeof window.restoreChatHistory === 'function') {
                    window.restoreChatHistory();
                }
            } else {
                // 后备：直接写入 localStorage 存档级键
                try {
                    const key = STORAGE_KEYS.session(saveId, gameId);
                    const data = localStorage.getItem(key);
                    const session = data ? JSON.parse(data) : {};
                    session.chatHistory = history;
                    localStorage.setItem(key, JSON.stringify(session));
                } catch (e) {
                    console.warn('[SaveStateBridge] 恢复对话历史到 localStorage 失败:', e);
                }
            }
        }

        _restoreCharacterStates(states, saveId, gameId) {
            if (!states) return;

            // 保存到存档级存储
            if (saveId) {
                try {
                    localStorage.setItem(
                        STORAGE_KEYS.characterStates(saveId),
                        JSON.stringify(states)
                    );
                } catch (e) {
                    console.warn('[SaveStateBridge] 保存角色状态到存档失败:', e);
                }
            }

            // 恢复当前角色状态到 SessionManager
            // v2.1 FIX: 尝试多种方式匹配 currentCharacterId（兼容旧格式ID和MongoDB _id）
            let currentCharacterId = this._getCurrentCharacterId();
            let matchedState = currentCharacterId ? states[currentCharacterId] : null;
            
            // 如果直接匹配失败，尝试按名称匹配
            if (!matchedState && window.currentCharacter && window.currentCharacter.name) {
                const byName = Object.entries(states).find(([_, s]) => s.name === window.currentCharacter.name);
                if (byName) {
                    matchedState = byName[1];
                    currentCharacterId = byName[0];
                    console.log(`[SaveStateBridge] ID不匹配，按名称回退匹配: ${window.currentCharacter.name} -> ${currentCharacterId}`);
                }
            }
            
            if (currentCharacterId && matchedState && window.sessionManager) {
                const s = matchedState;
                window.sessionManager.updateCharacterState({
                    favor: s.favor !== undefined ? s.favor : 50,
                    trust: s.trust !== undefined ? s.trust : 50,
                    mood: s.mood !== undefined ? s.mood : '平静',
                    absolute: true
                });
                console.log(`[SaveStateBridge] 恢复角色状态: ${currentCharacterId}, favor=${s.favor}, trust=${s.trust}`);
            } else if (currentCharacterId) {
                console.warn(`[SaveStateBridge] 无法恢复角色状态: currentId=${currentCharacterId}, statesKeys=${Object.keys(states).join(',')}`);
            }
        }

        _restoreMemories(memories, saveId, gameId) {
            if (!memories) return;

            const allMemories = [
                ...(memories.currentContext || memories.short || []),
                ...(memories.refinedSummary || memories.long || []),
                ...(memories.milestones || []),
                ...(memories.insights || memories.core || [])
            ];

            if (allMemories.length > 0) {
                const key = STORAGE_KEYS.memories(saveId, gameId);
                localStorage.setItem(key, JSON.stringify(allMemories));
                console.log('[SaveStateBridge] 已恢复珠子:', allMemories.length, '条');
            }

            if (window.memoryService) {
                window.memoryService.clearCache();
            }
        }

        _restoreExperiences(experiences, saveId) {
            if (!experiences || !saveId) return;

            try {
                localStorage.setItem(
                    STORAGE_KEYS.experiences(saveId),
                    JSON.stringify(experiences)
                );
                console.log('[SaveStateBridge] 已恢复经历:', Object.keys(experiences).length, '个角色');
            } catch (e) {
                console.warn('[SaveStateBridge] 恢复经历失败:', e);
            }
        }

        _restoreWorldbookOverrides(overrides, saveId) {
            if (!overrides || !saveId) return;

            try {
                localStorage.setItem(
                    STORAGE_KEYS.worldbookOverrides(saveId),
                    JSON.stringify(overrides)
                );
                console.log('[SaveStateBridge] 已恢复世界书覆盖层:', Object.keys(overrides).length, '条');
            } catch (e) {
                console.warn('[SaveStateBridge] 恢复世界书覆盖层失败:', e);
            }
        }

        _restoreVariables(variables, gameId) {
            if (!variables) return;

            try {
                localStorage.setItem(STORAGE_KEYS.variables(gameId), JSON.stringify(variables));
                window.gameVariables = variables;
            } catch (e) {
                console.warn('[SaveStateBridge] 恢复变量失败:', e);
            }
        }

        _restoreWorldState(worldState, saveId, gameId) {
            if (!worldState) return;

            try {
                localStorage.setItem(STORAGE_KEYS.worldState(saveId, gameId), JSON.stringify(worldState));
                window.gameWorldState = worldState;
            } catch (e) {
                console.warn('[SaveStateBridge] 恢复世界状态失败:', e);
            }
        }

        _restoreSaveAIConfig(config, saveId) {
            if (!config || !saveId) return;

            try {
                localStorage.setItem(STORAGE_KEYS.saveAIConfig(saveId), JSON.stringify(config));
            } catch (e) {
                console.warn('[SaveStateBridge] 恢复AI配置失败:', e);
            }
        }

        // ==================== 版本迁移 ====================

        /**
         * 确保数据为 v2.0 格式
         */
        _ensureVersion(data) {
            const version = data.version || '1.0';

            if (version === SCHEMA_VERSION) {
                return data;
            }

            console.log(`[SaveStateBridge] 数据迁移: ${version} -> ${SCHEMA_VERSION}`);

            // v1.0 -> v2.0 迁移
            if (version.startsWith('1.')) {
                return this._migrateV1ToV2(data);
            }

            // 未知版本，尝试尽可能保留数据
            console.warn('[SaveStateBridge] 未知数据版本:', version);
            return { ...data, version: SCHEMA_VERSION };
        }

        _migrateV1ToV2(data) {
            const migrated = {
                version: SCHEMA_VERSION,
                gameId: data.gameId,
                collectedAt: new Date().toISOString(),

                // 1. 对话历史
                dialogueHistory: data.dialogueHistory || [],
                currentScene: data.currentScene || null,

                // 2. 角色状态
                characterStates: {},

                // 3. 记忆珠子（v3.0 beadType 格式）
                memories: { currentContext: [], refinedSummary: [], milestones: [], insights: [] },

                // 4. 经历
                experiences: data.experiences || {},

                // 5. 世界书覆盖
                worldbookOverrides: {},

                // 6. 变量
                variables: data.variables || {},

                // 7. 世界状态
                worldState: {
                    gameTime: { day: 1, hour: 8 },
                    currentLocation: '',
                    weather: ''
                },

                // 8. AI配置
                saveAIConfig: null
            };

            // 迁移角色状态（v1.0 的 characterStates 是 {characterId: {...}}）
            if (data.characterStates) {
                for (const [cid, state] of Object.entries(data.characterStates)) {
                    migrated.characterStates[cid] = {
                        favor: state.favor ?? 50,
                        trust: state.trust ?? 50,
                        mood: state.mood ?? '平静',
                        isDead: state.isDead || false,
                        // SLG_RESERVED: location 字段保留但置空（v1.1 精简版暂停地点系统）
                        currentLocation: '',
                        activity: ''
                    };
                }
            }

            // 迁移 v1.0 的 characters 字段（如果有的话）
            if (data.characters) {
                for (const [cid, charData] of Object.entries(data.characters)) {
                    if (!migrated.characterStates[cid]) {
                        migrated.characterStates[cid] = {
                            favor: charData.favor ?? 50,
                            trust: charData.trust ?? 50,
                            mood: charData.mood ?? '平静'
                        };
                    }
                    // 经历已经在 data.experiences 中了
                }
            }

            // 迁移记忆（v1.0 的 memories 是扁平数组 → v3.0 beadType）
            if (Array.isArray(data.memories)) {
                const typeToBead = { 'short': 'current_context', 'long': 'refined_summary', 'core': 'insight' };
                for (const mem of data.memories) {
                    const beadType = typeToBead[mem.type] || 'current_context';
                    if (beadType === 'current_context') migrated.memories.currentContext.push(mem);
                    else if (beadType === 'refined_summary') migrated.memories.refinedSummary.push(mem);
                    else if (beadType === 'insight') migrated.memories.insights.push(mem);
                    else migrated.memories.currentContext.push(mem);
                }
            }

            return migrated;
        }

        // ==================== 辅助方法 ====================

        _getCurrentGameId() {
            if (window.currentWorld && window.currentWorld._id) {
                return window.currentWorld._id;
            }
            const worldData = localStorage.getItem('galgame_current_world');
            if (worldData) {
                try {
                    return JSON.parse(worldData)._id;
                } catch (e) {}
            }
            return localStorage.getItem(STORAGE_KEYS.currentGameId());
        }

        _getCurrentSaveId() {
            return localStorage.getItem(STORAGE_KEYS.currentSaveId());
        }

        _getCurrentCharacterId() {
            if (window.currentCharacter && window.currentCharacter.id) {
                return window.currentCharacter.id;
            }
            return localStorage.getItem('galgame_current_character_id');
        }

        /**
         * 获取所有存储键的规范定义
         */
        getStorageKeys() {
            return STORAGE_KEYS;
        }
    }

    // 创建单例
    const saveStateBridge = new SaveStateBridge();

    // 暴露到全局
    if (typeof window !== 'undefined') {
        window.SaveStateBridge = SaveStateBridge;
        window.saveStateBridge = saveStateBridge;
    }

    // 模块导出
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = SaveStateBridge;
    }

    console.log('[SaveStateBridge] 模块已加载，schema版本:', SCHEMA_VERSION);
})();
