/**
 * 世界引导页面 - 存档服务
 * 统一使用后端 /api/user/saves API
 * 
 * 替代：chapterSaveManager.js (localStorage 版本)
 * 更新：使用 GuideAPIClient 代替直接 fetch
 */

class GuideSaveService {
    constructor() {
        this.currentSlot = null;
        this.cache = new Map();
    }

    /**
     * 获取当前游戏ID
     */
    getGameId() {
        return window.APP_CONFIG?.utils?.getCurrentGameId?.() ||
               window.GuideAPIClient?.getCurrentWorld() || 
               new URLSearchParams(window.location.search).get('world') || 
               window.currentWorld?._id || 
               null;
    }

    // ==================== 经历初始化 ====================

    /**
     * 从章节模板构建默认经历数据（v2.0）
     * 将章节模板中的 defaultCharacters.experiences 解析为完整经历对象
     */
    buildDefaultExperiences(startChapterId) {
        const experiences = {};
        const chapter = window.ChapterDB?.get(startChapterId);
        
        if (!chapter?.defaultCharacters) {
            return experiences;
        }

        for (const [charId, charDef] of Object.entries(chapter.defaultCharacters)) {
            if (!charDef.experiences || charDef.experiences.length === 0) {
                continue;
            }

            experiences[charId] = charDef.experiences.map(expId => {
                const template = window.ExperienceDB?.get(expId);
                
                // 优先使用标准格式 v2.0
                if (window.ExperienceSchema && template) {
                    return window.ExperienceSchema.fromTemplate(template, startChapterId);
                }
                
                // 回退旧逻辑
                const now = new Date().toISOString();
                return {
                    source: 'template',
                    templateId: expId,
                    title: template?.title || expId,
                    description: template?.description || '',
                    summary: template?.description || '',
                    icon: template?.icon || '📝',
                    category: template?.category || '剧情',
                    impact: template?.impact || '',
                    chapter: template?.chapter || startChapterId,
                    isRevealed: true,
                    revealed: true,
                    isTemplate: true,
                    canDelete: false,
                    canMerge: false,
                    canRegenerate: false,
                    playerNote: '',
                    unlockedAt: now,
                    createdAt: now,
                    generatedAt: now
                };
            });
        }

        console.log(`[GuideSaveService] 为章节 ${startChapterId} 注入默认经历:`, 
            Object.entries(experiences).map(([k, v]) => `${k}: ${v.length}条`).join(', '));
        
        return experiences;
    }

    /**
     * 从章节模板构建默认角色状态数据（v2.0）
     */
    buildDefaultCharacterStates(startChapterId) {
        const characterStates = {};
        const chapter = window.ChapterDB?.get(startChapterId);
        
        if (!chapter?.defaultCharacters) {
            return characterStates;
        }

        for (const [charId, charDef] of Object.entries(chapter.defaultCharacters)) {
            characterStates[charId] = {
                name: charDef.name,
                favor: charDef.favor ?? 50,
                trust: charDef.trust ?? 50,
                mood: charDef.mood ?? '平静',
                intimacy: charDef.intimacy ?? 0,
                // SLG_RESERVED: location 字段保留但置空（v1.1 精简版暂停地点系统）
                location: '',
                activity: '',
                _source: 'chapter_template',
                _initializedAt: new Date().toISOString()
            };
        }

        console.log(`[GuideSaveService] 为章节 ${startChapterId} 注入默认角色状态:`, 
            Object.entries(characterStates).map(([k, v]) => `${k}: favor=${v.favor}, trust=${v.trust}`).join(', '));
        
        return characterStates;
    }

    /**
     * 将存档数据同步到 localStorage（供游戏页面读取）
     * @private
     */
    _syncSlotToLocalStorage(slotId, slot) {
        const gid = slot.gameId || this.getGameId();
        if (!gid) return;

        localStorage.setItem('galgame_current_save_id', slotId);
        localStorage.setItem('galgame_current_game_id', gid);

        if (window.memoryService) {
            window.memoryService.setGameId(gid);
            console.log('[GuideSaveService] 已通知 MemoryService 切换存档:', slotId);
        }

        // v2.0: 同步对话历史到 SessionManager（使用存档级隔离键）
        if (slot.dialogueHistory && window.sessionManager) {
            // 确保 SessionManager 切换到当前存档的 save-scoped 键
            window.sessionManager.saveId = slotId;
            window.sessionManager.clear(true);
            (slot.dialogueHistory || []).forEach(msg => {
                window.sessionManager.addMessage({
                    role: msg.role,
                    content: msg.content,
                    character: msg.character
                });
            });
        }

        // v2.0: 同步角色状态到 SessionManager
        const cid = slot.characterId || (slot.characterStates ? Object.keys(slot.characterStates)[0] : null);
        if (cid && slot.characterStates && slot.characterStates[cid] && window.sessionManager) {
            window.sessionManager.updateCharacterState({
                ...slot.characterStates[cid],
                absolute: true
            });
        }

        // v2.0: 同步本地存储键（供 MemoryService / ExperienceService / CharactersPanel 使用）
        if (slot.characterStates) {
            const csKey = `galgame_save_${slotId}_characterStates`;
            localStorage.setItem(csKey, JSON.stringify(slot.characterStates));
            console.log('[GuideSaveService] 角色状态已同步到 localStorage:', csKey);
        }
        if (slot.memories) {
            const memKey = `galgame_${slotId}_${gid}_memories`;
            const allMemories = [
                ...(slot.memories.short || []),
                ...(slot.memories.long || []),
                ...(slot.memories.core || [])
            ];
            localStorage.setItem(memKey, JSON.stringify(allMemories));
        }
        if (slot.experiences) {
            const expKey = `galgame_save_${slotId}_experiences`;
            localStorage.setItem(expKey, JSON.stringify(slot.experiences));
        }
        if (slot.worldbookOverrides) {
            const wbKey = `galgame_save_${slotId}_worldbooks`;
            localStorage.setItem(wbKey, JSON.stringify(slot.worldbookOverrides));
        }
    }

    // ==================== 存档CRUD ====================

    /**
     * 获取存档列表
     */
    async getAllSlots() {
        try {
            const slots = await window.GuideAPIClient.getAllSlots();
            // 转换格式以兼容旧接口
            return slots.map(save => this.convertFromBackend(save));
        } catch (error) {
            console.error('[GuideSaveService] 获取存档列表失败:', error);
            return [];
        }
    }

    /**
     * 创建新存档（v2.0 格式）
     */
    async createSlot(name, startChapterId, characterId) {
        try {
            const chapter = window.ChapterDB?.get(startChapterId);
            if (!chapter) {
                throw new Error(`章节未找到: ${startChapterId}`);
            }

            const gameId = this.getGameId();

            // ★TD-20261228-UC-ISO-P0：拔除「读取全局激活角色 /user-characters/active 复制到存档」旧逻辑——
            //   只在显式传入 characterId 时按该 UC 构建含完整先天与 characterId 的快照（不送 V1 死字段）；
            //   未传 characterId 则不塞任何全局角色（后端亦已去 isActive 回退）。
            let userCharacterPreset = null;
            if (characterId) {
                try {
                    const res = await window.API.get('/user-characters/' + encodeURIComponent(String(characterId)));
                    if (res && res.success && res.data) {
                        const char = res.data;
                        userCharacterPreset = {
                            characterId: String(char._id || characterId),
                            _schemaVersion: 3,
                            name: char.name,
                            title: char.title,
                            gender: char.gender,
                            age: char.age,
                            race: char.race,
                            origin: char.origin,
                            location: char.location,
                            cultivation: char.cultivation,
                            spiritRoot: char.spiritRoot,
                            cultivationMethod: char.cultivationMethod,
                            prompt: char.prompt || '',
                            avatar: char.avatar,
                            color: char.color,
                            factionId: char.factionId || null,
                            factionRole: char.factionRole,
                            factionTitle: char.factionTitle || '',
                            relationshipTags: char.relationshipTags || [],
                            core: char.core,
                            congenital: char.congenital,
                            observationProtocol: char.observationProtocol,
                            mingPan: char.mingPan
                        };
                        console.log('[GuideSaveService] 已按显式选定角色复制到存档预设:', char.name);
                    }
                } catch (e) {
                    console.warn('[GuideSaveService] 读取指定玩家角色失败（不落入全局角色）:', e);
                }
            }
            
            // v2.0: 统一使用 SaveManager v2.0 数据格式
            const saveData = {
                name: name || `${chapter.name} 新存档`,
                description: `从 ${chapter.name} 开始`,
                gameId: gameId,
                data: {
                    version: '2.0',
                    gameId: gameId,
                    collectedAt: new Date().toISOString(),
                    currentScene: startChapterId,
                    startChapter: startChapterId,
                    currentChapter: startChapterId,
                    characterId: null,
                    dialogueHistory: [],
                    characterStates: this.buildDefaultCharacterStates(startChapterId),
                    memories: { short: [], long: [], core: [] },
                    experiences: this.buildDefaultExperiences(startChapterId),
                    worldbookOverrides: {},
                    variables: {},
                    customData: {},
                    ...(userCharacterPreset ? { userCharacter: userCharacterPreset } : {}),
                    // SLG_RESERVED: worldState 字段保留但置空（v1.1 精简版暂停地图/时间引擎）
                    worldState: {
                        gameTime: { day: 1, hour: 8 },
                        currentLocation: '',
                        weather: '',
                        flags: {}
                    },
                    saveAIConfig: null,
                    // 向后兼容：保留旧字段供旧代码读取
                    player: {
                        memories: [],
                        shortTerm: [],
                        longTerm: [],
                        core: [],
                        bookmarks: [],
                        tags: []
                    }
                },
                isAutoSave: false
            };

            const result = await window.GuideAPIClient.post('/user/saves', saveData);
            if (result.success) {
                const slot = this.convertFromBackend(result.data);
                this.cache.set(slot.id, slot);
                this.currentSlot = slot;
                if (window.DataSync) window.DataSync.notify('saves', { gameId, action: 'create' });
                return slot;
            }
            throw new Error(result.message || '创建存档失败');
        } catch (error) {
            console.error('[GuideSaveService v2] 创建存档失败:', error);
            throw error;
        }
    }

    /**
     * 加载存档（v2.0 兼容）
     */
    async loadSlot(slotId) {
        try {
            // 先从缓存读取
            if (this.cache.has(slotId)) {
                const slot = this.cache.get(slotId);
                this.currentSlot = slot;
                this._syncSlotToLocalStorage(slotId, slot);
                return slot;
            }

            const result = await window.GuideAPIClient.loadSlot(slotId);
            if (result.success) {
                const slot = this.convertFromBackend(result.data);
                this.cache.set(slotId, slot);
                this.currentSlot = slot;
                this._syncSlotToLocalStorage(slotId, slot);

                if (window.DataSync) window.DataSync.notify('saves', { gameId: slot.gameId || this.getGameId(), action: 'load' });
                return slot;
            }
            return null;
        } catch (error) {
            console.error('[GuideSaveService v2] 加载存档失败:', error);
            return null;
        }
    }

    /**
     * 更新存档
     */
    async updateSlot(slotId, updates) {
        try {
            // 如果 updates 不是以 data 为根包装，自动包装进 data 字段，
            // 确保后端 userSaves.js 的 PUT /:id 能正确识别并合并 save.data
            const payload = updates.data ? updates : { data: updates };
            const result = await window.GuideAPIClient.put(`/user/saves/${slotId}`, payload);
            if (result.success) {
                const slot = this.convertFromBackend(result.data);
                this.cache.set(slotId, slot);
                if (this.currentSlot?.id === slotId) {
                    this.currentSlot = slot;
                }
                return slot;
            }
            return null;
        } catch (error) {
            console.error('[GuideSaveService] 更新存档失败:', error);
            return null;
        }
    }

    /**
     * 删除存档
     */
    async deleteSlot(slotId) {
        try {
            await window.GuideAPIClient.deleteSlot(slotId);
            this.cache.delete(slotId);
            if (this.currentSlot?.id === slotId) {
                this.currentSlot = null;
            }
            if (window.DataSync) window.DataSync.notify('saves', { gameId, action: 'delete' });
            return true;
        } catch (error) {
            console.error('[GuideSaveService] 删除存档失败:', error);
            return false;
        }
    }

    /**
     * 复制存档
     */
    async copySlot(slotId, newName) {
        try {
            const sourceSlot = await this.loadSlot(slotId);
            if (!sourceSlot) {
                throw new Error('源存档不存在');
            }

            const gameId = this.getGameId();
            const saveData = {
                name: newName || `${sourceSlot.name} 的副本`,
                description: sourceSlot.description,
                gameId: gameId,
                data: { ...sourceSlot.data },
                isAutoSave: false
            };

            const result = await window.GuideAPIClient.post('/user/saves', saveData);
            if (result.success) {
                if (window.DataSync) window.DataSync.notify('saves', { gameId, action: 'duplicate' });
                return this.convertFromBackend(result.data);
            }
            throw new Error(result.message || '复制存档失败');
        } catch (error) {
            console.error('[GuideSaveService] 复制存档失败:', error);
            throw error;
        }
    }

    // ==================== 数据转换 ====================

    /**
     * 从后端格式转换为前端格式（v2.0 + 旧格式兼容）
     */
    convertFromBackend(save) {
        const data = save.data || {};
        const isV2 = data.version === '2.0';

        // 基础字段
        const slot = {
            id: save._id || save.id,
            _id: save._id || save.id,
            name: save.name,
            description: save.description,
            gameId: save.gameId,
            createdAt: new Date(save.createdAt).getTime(),
            lastPlayed: new Date(save.updatedAt || save.createdAt).getTime(),
            isPinned: save.isPinned,
            isAutoSave: save.isAutoSave,
            raw: save
        };

        if (isV2) {
            // v2.0 格式：直接展开
            Object.assign(slot, data);
        } else {
            // 旧 Guide 格式：转换为 v2.0 兼容结构
            slot.version = '2.0';
            slot.currentScene = data.currentScene || data.startChapter;
            slot.startChapter = data.startChapter;
            slot.currentChapter = data.currentChapter;
            slot.characterId = data.characterId;
            slot.dialogueHistory = data.dialogueHistory || [];
            slot.variables = data.variables || {};
            slot.customData = data.customData || {};
            slot.saveAIConfig = data.saveAIConfig || null;

            // 旧格式 characters -> v2.0 characterStates + experiences
            slot.characterStates = {};
            slot.experiences = {};
            if (data.characters) {
                for (const [cid, charData] of Object.entries(data.characters)) {
                    slot.characterStates[cid] = {
                        favor: charData.favor ?? 50,
                        trust: charData.trust ?? 50,
                        mood: charData.mood ?? '平静'
                    };
                    if (charData.experiences) {
                        slot.experiences[cid] = charData.experiences;
                    }
                }
            }

            // 旧格式 player.memories -> v2.0 memories
            slot.memories = { short: [], long: [], core: [] };
            if (data.player) {
                slot.memories.short = data.player.shortTerm || [];
                slot.memories.long = data.player.longTerm || [];
                slot.memories.core = data.player.core || [];
            }

            // 旧格式 world -> v2.0 worldState (SLG_RESERVED: 清空SLG数据)
            slot.worldState = {
                gameTime: { day: 1, hour: 8 },
                currentLocation: '',
                weather: '',
                flags: {}
            };

            slot.worldbookOverrides = data.worldbookOverrides || {};

            // 保留旧字段向后兼容
            slot.characters = data.characters || {};
            slot.player = data.player || { memories: [], shortTerm: [], longTerm: [], core: [], bookmarks: [], tags: [] };
            slot.world = data.world || { gameTime: { day: 1, hour: 8 }, location: '', weather: '', flags: {} };
        }

        return slot;
    }

    // ==================== 兼容旧接口 ====================

    /**
     * 获取当前存档
     */
    getCurrentSlot() {
        return this.currentSlot;
    }

    /**
     * 设置当前存档
     */
    setCurrentSlot(slot) {
        this.currentSlot = slot;
    }
}

// 创建全局实例
window.guideSaveService = new GuideSaveService();
