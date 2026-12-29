/**
 * 世界引导页面 - API 客户端
 * 基于 core/api.js 封装的 Guide 专用 API 客户端
 */

const GuideAPIClient = {
    /**
     * 获取 API_BASE
     */
    get BASE_URL() {
        return (typeof window !== 'undefined' && window.APP_CONFIG?.API_BASE) 
            || window.API_BASE 
            || (window.location.origin + '/api');
    },

    /**
     * 获取游戏ID/Slug（从URL或localStorage）
     */
    getGameIdOrSlug() {
        const urlParams = new URLSearchParams(window.location.search);
        return urlParams.get('id') || 
               urlParams.get('world') || 
               localStorage.getItem('galgame_current_world') ||
               'dahuang';
    },

    // 缓存的真实gameId
    _cachedGameId: null,

    /**
     * 获取真实gameId（从slug转换）
     */
    async getRealGameId() {
        if (this._cachedGameId) return this._cachedGameId;
        
        const idOrSlug = this.getGameIdOrSlug();
        
        // 如果已经是ID格式（包含_），直接返回
        if (idOrSlug.includes('_')) {
            this._cachedGameId = idOrSlug;
            return idOrSlug;
        }
        
        // 否则通过API从slug获取真实ID
        try {
            const game = await this.getGame(idOrSlug);
            if (game) {
                this._cachedGameId = game._id || game.id;
                return this._cachedGameId;
            }
        } catch (e) {
            console.error('[GuideAPIClient] Failed to get gameId from slug:', e);
        }
        
        // 失败时返回原始值
        return idOrSlug;
    },

    /**
     * 获取当前世界（slug）
     */
    getCurrentWorld() {
        return new URLSearchParams(window.location.search).get('world') || 
               localStorage.getItem('galgame_current_world') || 
               'dahuang';
    },

    /**
     * 清除 gameId 缓存（切换世界时调用）
     */
    clearCache() {
        this._cachedGameId = null;
    },

    // ==================== 游戏 API ====================

    /**
     * 获取游戏详情
     */
    async getGame(gameIdOrSlug) {
        try {
            const result = await window.API.get(`/games/${gameIdOrSlug}`);
            return result.success ? result.data : null;
        } catch (e) {
            console.error('[GuideAPIClient] getGame failed:', e);
            return null;
        }
    },

    /**
     * 获取游戏列表
     */
    async getGames() {
        try {
            const result = await window.API.get('/games');
            return result.success ? result.data : [];
        } catch (e) {
            console.error('[GuideAPIClient] getGames failed:', e);
            return [];
        }
    },

    // ==================== 角色 API ====================

    /**
     * 获取角色列表
     */
    async getCharacters(gameId) {
        try {
            const result = await window.API.get('/characters', { gameId });
            return result.success ? result.data : [];
        } catch (e) {
            console.error('[GuideAPIClient] getCharacters failed:', e);
            return [];
        }
    },

    /**
     * 获取角色详情
     */
    async getCharacter(characterId) {
        try {
            const result = await window.API.get(`/characters/${characterId}`);
            return result.success ? result.data : null;
        } catch (e) {
            console.error('[GuideAPIClient] getCharacter failed:', e);
            return null;
        }
    },

    /**
     * 创建角色
     */
    async createCharacter(characterData) {
        try {
            const result = await window.API.post('/characters', characterData);
            return result.success ? result.data : null;
        } catch (e) {
            console.error('[GuideAPIClient] createCharacter failed:', e);
            return null;
        }
    },

    /**
     * 更新角色
     */
    async updateCharacter(characterId, characterData) {
        try {
            const result = await window.API.put(`/characters/${characterId}`, characterData);
            return result.success ? result.data : null;
        } catch (e) {
            console.error('[GuideAPIClient] updateCharacter failed:', e);
            return null;
        }
    },

    /**
     * 批量保存角色
     */
    async batchSaveCharacters(characters) {
        try {
            const result = await window.API.post('/characters/batch', { characters });
            return result.success ? result.data : null;
        } catch (e) {
            console.error('[GuideAPIClient] batchSaveCharacters failed:', e);
            return null;
        }
    },

    // ==================== 世界书 API ====================

    /**
     * 获取世界书
     */
    async getWorldbook(gameId) {
        try {
            const result = await window.API.get(`/games/${gameId}/worldbook`);
            return result.success ? result.data : null;
        } catch (e) {
            console.error('[GuideAPIClient] getWorldbook failed:', e);
            return null;
        }
    },

    // ==================== 存档 API ====================

    /**
     * 获取所有存档槽
     */
    async getAllSlots() {
        try {
            const result = await window.API.get('/user/saves');
            return result.success ? (result.data?.saves || []) : [];
        } catch (e) {
            console.error('[GuideAPIClient] getAllSlots failed:', e);
            return [];
        }
    },

    /**
     * 创建存档槽
     */
    async createSlot(name, chapterId, characterId) {
        try {
            const gameId = await this.getRealGameId();
            const result = await window.API.post('/user/saves', {
                name,
                gameId,
                // ★TD-20261228-UC-ISO-P0：开档显式传选定扮演的玩家角色 characterId（不再依赖后端全局激活回退）
                ...(characterId ? { characterId: String(characterId) } : {}),
                data: { startChapter: chapterId }
            });
            return result;
        } catch (e) {
            console.error('[GuideAPIClient] createSlot failed:', e);
            throw e;
        }
    },

    /**
     * 加载存档槽
     */
    async loadSlot(slotId) {
        try {
            const result = await window.API.get(`/user/saves/${slotId}`);
            if (result.success && result.data) {
                // 保存到 localStorage 供游戏使用
                localStorage.setItem('galgame_current_save', JSON.stringify(result.data));
                localStorage.setItem('galgame_current_save_id', slotId);
            }
            return result;
        } catch (e) {
            console.error('[GuideAPIClient] loadSlot failed:', e);
            throw e;
        }
    },

    /**
     * 删除存档槽
     */
    async deleteSlot(slotId) {
        try {
            const result = await window.API.delete(`/user/saves/${slotId}`);
            return result;
        } catch (e) {
            console.error('[GuideAPIClient] deleteSlot failed:', e);
            throw e;
        }
    },

    /**
     * 复制存档槽
     */
    async copySlot(slotId, newName) {
        try {
            // 先获取原存档
            const source = await this.loadSlot(slotId);
            if (!source.success) throw new Error('读取原存档失败');

            // 创建新存档
            const result = await window.API.post('/user/saves', {
                name: newName,
                gameId: source.data.gameId,
                data: source.data.data
            });
            return result;
        } catch (e) {
            console.error('[GuideAPIClient] copySlot failed:', e);
            throw e;
        }
    },

    // ==================== 经历 API (已废弃) ====================
    // NOTE-20260622: 经历编辑器已废弃，以下方法仅保留供旧版参考。
    //   新架构使用 Chronicle V2 珠子体系替代经历系统。
    //   如需查询角色经历，请使用 Chronicle V2 查询 API：
    //   GET /api/games/:gameId/chronicle/experiences?saveId=&characterId=
    //   对应后端路由：backend/routes/chronicle.js:795

    /**
     * [已废弃] 获取角色经历
     * @deprecated 经历编辑器已废弃，使用 Chronicle V2 查询替代
     */
    async getExperiences(characterId) {
        try {
            const result = await window.API.get(`/experiences/${characterId}`);
            return result.success ? result.data : [];
        } catch (e) {
            console.error('[GuideAPIClient] getExperiences failed:', e);
            return [];
        }
    },

    /**
     * 创建经历
     */
    async createExperience(characterId, data) {
        try {
            const gameId = await this.getRealGameId();
            const result = await window.API.post(`/experiences/${characterId}`, {
                ...data,
                gameId
            });
            return result;
        } catch (e) {
            console.error('[GuideAPIClient] createExperience failed:', e);
            throw e;
        }
    },

    /**
     * 标记经历为已揭示
     */
    async revealExperience(experienceId) {
        try {
            const result = await window.API.post(`/experiences/${experienceId}/reveal`);
            return result;
        } catch (e) {
            console.error('[GuideAPIClient] revealExperience failed:', e);
            throw e;
        }
    },

    // ==================== 记忆 API ====================

    /**
     * 获取记忆
     */
    async getMemories(gameId, options = {}) {
        try {
            const params = {
                types: options.types || 'short,long,core',
                limit: options.limit || 50
            };
            const result = await window.API.get(`/memories/${gameId}`, params);
            return result.success ? result.data : [];
        } catch (e) {
            console.error('[GuideAPIClient] getMemories failed:', e);
            return [];
        }
    },

    /**
     * 添加记忆
     */
    async addMemory(gameId, content, type = 'short') {
        try {
            const result = await window.API.post(`/memories/${gameId}`, { content, type });
            return result;
        } catch (e) {
            console.error('[GuideAPIClient] addMemory failed:', e);
            throw e;
        }
    },

    /**
     * 更新记忆
     */
    async updateMemory(memoryId, data) {
        try {
            const result = await window.API.put(`/memories/${memoryId}`, data);
            return result;
        } catch (e) {
            console.error('[GuideAPIClient] updateMemory failed:', e);
            throw e;
        }
    },

    /**
     * 删除记忆
     */
    async deleteMemory(memoryId) {
        try {
            const result = await window.API.delete(`/memories/${memoryId}`);
            return result;
        } catch (e) {
            console.error('[GuideAPIClient] deleteMemory failed:', e);
            throw e;
        }
    },

    /**
     * 固化时间线
     */
    async solidifyTimeline(gameId) {
        try {
            const result = await window.API.post(`/memories/${gameId}/solidify`);
            return result;
        } catch (e) {
            console.error('[GuideAPIClient] solidifyTimeline failed:', e);
            throw e;
        }
    },

    // ==================== 通用请求方法（向后兼容） ====================

    /**
     * GET 请求
     */
    async get(endpoint, params = {}) {
        return window.API.get(endpoint, params);
    },

    /**
     * POST 请求
     */
    async post(endpoint, data) {
        return window.API.post(endpoint, data);
    },

    /**
     * PUT 请求
     */
    async put(endpoint, data) {
        return window.API.put(endpoint, data);
    },

    /**
     * DELETE 请求
     */
    async delete(endpoint) {
        return window.API.delete(endpoint);
    }
};

// 导出到全局
window.GuideAPIClient = GuideAPIClient;
