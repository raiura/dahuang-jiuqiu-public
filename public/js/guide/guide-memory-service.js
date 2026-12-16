/**
 * 世界引导页面 - 记忆服务 v2.0
 *
 * 核心变化：
 * - 所有 CRUD 操作不再调用后端 /memories API
 * - 数据完全保存在 localStorage 中，与 MemoryService 使用相同的存储键
 * - 只有 solidifyTimeline/solidifyMemory 会向后端提交（写入 Layer 2 世界模板层）
 *
 * 存储键格式：galgame_${gameId}_memories（与 MemoryService 一致）
 *
 * @version 2.0.0
 * @since 2026-04-16
 */

class GuideMemoryService {
    /**
     * 获取存储键
     */
    _getStorageKey(gameId) {
        return `galgame_${gameId}_memories`;
    }

    /**
     * 从 localStorage 读取所有记忆
     */
    _readMemories(gameId) {
        try {
            const data = localStorage.getItem(this._getStorageKey(gameId));
            if (data) {
                const parsed = JSON.parse(data);
                if (Array.isArray(parsed)) return parsed;
            }
        } catch (e) {
            console.warn('[GuideMemoryService v2] 读取本地记忆失败:', e);
        }
        return [];
    }

    /**
     * 写入 localStorage
     */
    _writeMemories(gameId, memories) {
        try {
            localStorage.setItem(this._getStorageKey(gameId), JSON.stringify(memories));
        } catch (e) {
            console.warn('[GuideMemoryService v2] 写入本地记忆失败:', e);
        }
    }

    /**
     * 获取游戏记忆列表（纯本地）
     */
    async getMemories(gameId, options = {}) {
        const { types = 'short,long,core', limit = 50 } = options;
        const typeList = types.split(',').map(t => t.trim());

        const allMemories = this._readMemories(gameId);
        let filtered = allMemories.filter(m => typeList.includes(m.type));

        if (limit && filtered.length > limit) {
            filtered = filtered.slice(0, limit);
        }

        return filtered;
    }

    /**
     * 创建记忆（纯本地）
     */
    async createMemory(gameId, memoryData) {
        const { content, type = 'short', tags = [], importance = 50 } = memoryData;

        if (!content) {
            throw new Error('记忆内容不能为空');
        }

        const memories = this._readMemories(gameId);

        const newMemory = {
            _id: 'mem_' + Date.now(),
            gameId: gameId,
            type: type,
            content: content,
            timestamp: new Date().toISOString(),
            turn: memories.length + 1,
            tags: tags,
            importance: importance,
            status: 'active',
            isSolidified: false
        };

        memories.push(newMemory);
        this._writeMemories(gameId, memories);

        if (window.DataSync) window.DataSync.notify('memories', { gameId, action: 'create', source: 'local' });
        return newMemory;
    }

    /**
     * 更新记忆（纯本地）
     */
    async updateMemory(memoryId, updates) {
        const gameId = this._inferGameId();
        const memories = this._readMemories(gameId);

        const index = memories.findIndex(m => m._id === memoryId || m.id === memoryId);
        if (index === -1) return null;

        memories[index] = { ...memories[index], ...updates, updatedAt: new Date().toISOString() };
        this._writeMemories(gameId, memories);

        if (window.DataSync) window.DataSync.notify('memories', { action: 'update' });
        return memories[index];
    }

    /**
     * 删除记忆（纯本地）
     */
    async deleteMemory(memoryId) {
        const gameId = this._inferGameId();
        const memories = this._readMemories(gameId);

        const filtered = memories.filter(m => m._id !== memoryId && m.id !== memoryId);
        this._writeMemories(gameId, filtered);

        if (window.DataSync) window.DataSync.notify('memories', { action: 'delete' });
        return true;
    }

    /**
     * 固化记忆到世界书（保留后端调用）
     */
    async solidifyMemory(memoryId) {
        try {
            const result = await window.GuideAPIClient.post(`/memories/${memoryId}/solidify`);
            return result.success ? result.data : null;
        } catch (error) {
            console.error('[GuideMemoryService v2] 固化记忆失败:', error);
            return null;
        }
    }

    /**
     * 固化时间线（保留后端调用）
     */
    async solidifyTimeline(gameId) {
        // v2.0: 先收集本地核心洞察，作为请求体提交
        const coreMemories = await this.getMemories(gameId, { types: 'core' });

        try {
            const result = await window.GuideAPIClient.post(`/memories/${gameId}/solidify`, {
                source: 'local',
                coreMemories: coreMemories.map(m => ({
                    content: m.content,
                    timestamp: m.timestamp,
                    tags: m.tags || []
                }))
            });
            if (result.success && window.DataSync) window.DataSync.notify('memories', { gameId, action: 'solidify' });
            return result.success ? result.data : null;
        } catch (error) {
            console.error('[GuideMemoryService v2] 固化时间线失败:', error);
            return null;
        }
    }

    /**
     * 自动检测并创建记忆（兼容旧版）
     */
    async autoDetectAndCreate(gameId, context) {
        const { type, title, description, importance = 5 } = context;
        const content = description || title || '未命名记忆';
        const memoryType = this.mapMemoryType(type);

        return await this.createMemory(gameId, {
            content,
            type: memoryType,
            importance: importance * 10
        });
    }

    /**
     * 映射旧版记忆类型到新版
     */
    mapMemoryType(oldType) {
        const typeMap = {
            'CHARACTER_FIRST_MEET': 'core',
            'IMPORTANT_DIALOGUE': 'long',
            'PLOT_EVENT': 'long',
            'DISCOVERY': 'short',
            'ACHIEVEMENT': 'core',
            'PLAYER_FEELING': 'short',
            'WORLD_STATE': 'long'
        };
        return typeMap[oldType] || 'short';
    }

    /**
     * 推断当前 gameId（用于 update/delete 时）
     */
    _inferGameId() {
        return window.currentWorld?._id ||
               localStorage.getItem('galgame_current_game_id') ||
               new URLSearchParams(window.location.search).get('world') ||
               'dahuang-jiuqiu';
    }
}

// 创建全局实例
window.guideMemoryService = new GuideMemoryService();
