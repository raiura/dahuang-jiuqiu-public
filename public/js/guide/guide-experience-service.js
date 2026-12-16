/**
 * 世界引导页面 - 经历服务 v2.0
 *
 * 核心变化：
 * - 不再调用后端 /experiences API 进行读取/创建
 * - 经历数据完全从存档本地存储读取：galgame_save_${saveId}_experiences
 * - 数据格式统一为 SaveManager v2.0: experiences[characterId] = ExperienceItem[]
 *
 * @version 2.0.0
 * @since 2026-04-16
 */

class GuideExperienceService {
    /**
     * 获取存档经历存储键
     */
    _getStorageKey(saveId) {
        return `galgame_save_${saveId}_experiences`;
    }

    /**
     * 获取当前存档ID
     */
    _getSaveId() {
        return localStorage.getItem('galgame_current_save_id');
    }

    /**
     * 读取所有存档经历
     */
    _readExperiences(saveId) {
        if (!saveId) return {};
        try {
            const data = localStorage.getItem(this._getStorageKey(saveId));
            if (data) return JSON.parse(data);
        } catch (e) {
            console.warn('[GuideExperienceService v2] 读取本地经历失败:', e);
        }
        return {};
    }

    /**
     * 写入存档经历
     */
    _writeExperiences(saveId, experiences) {
        if (!saveId) return;
        try {
            localStorage.setItem(this._getStorageKey(saveId), JSON.stringify(experiences));
        } catch (e) {
            console.warn('[GuideExperienceService v2] 写入本地经历失败:', e);
        }
    }

    /**
     * 获取角色经历档案（纯本地，按存档隔离）
     */
    async getCharacterArchive(characterId, options = {}) {
        const { includeLocked = false, limit = 50 } = options;
        const saveId = this._getSaveId();
        const allExperiences = this._readExperiences(saveId);
        let experiences = allExperiences[characterId] || [];

        if (!includeLocked) {
            experiences = experiences.filter(e => e.isRevealed !== false && e.revealed !== false);
        }
        if (limit && experiences.length > limit) {
            experiences = experiences.slice(0, limit);
        }

        return {
            characterId,
            experiences,
            totalCount: experiences.length
        };
    }

    /**
     * 获取角色完整档案（经历+记忆，纯本地）
     */
    async getFullArchive(characterId, gameId) {
        const saveId = this._getSaveId();
        const allExperiences = this._readExperiences(saveId);
        const experiences = allExperiences[characterId] || [];

        return {
            characterId,
            gameId,
            experiences,
            totalCount: experiences.length
        };
    }

    /**
     * 创建经历（纯本地，写入当前存档）
     */
    async createExperience(characterId, experienceData) {
        const {
            gameId,
            title,
            summary,
            type = 'daily',
            gameDate,
            affinityAtCreation = 0,
            tags = [],
            isImportant = false,
            isSecret = false
        } = experienceData;

        if (!title || !summary) {
            throw new Error('缺少必要参数: title, summary');
        }

        const saveId = this._getSaveId();
        const allExperiences = this._readExperiences(saveId);

        if (!allExperiences[characterId]) {
            allExperiences[characterId] = [];
        }

        const newExperience = {
            _id: 'exp_' + Date.now(),
            templateId: experienceData.templateId || null,
            title,
            summary,
            description: summary,
            type,
            gameDate: gameDate || new Date().toISOString(),
            affinityAtCreation,
            tags,
            isImportant,
            isSecret,
            isRevealed: true,
            revealed: true,
            playerNote: '',
            createdAt: new Date().toISOString()
        };

        allExperiences[characterId].push(newExperience);
        this._writeExperiences(saveId, allExperiences);

        if (window.DataSync) window.DataSync.notify('experiences', { characterId, action: 'create' });
        return newExperience;
    }

    /**
     * 标记经历为已揭示（纯本地）
     */
    async revealExperience(experienceId, dialogueId = null) {
        const saveId = this._getSaveId();
        const allExperiences = this._readExperiences(saveId);

        for (const charId in allExperiences) {
            const exp = allExperiences[charId].find(e => e._id === experienceId || e.id === experienceId);
            if (exp) {
                exp.isRevealed = true;
                exp.revealed = true;
                this._writeExperiences(saveId, allExperiences);
                return exp;
            }
        }
        return null;
    }

    /**
     * 检测对话中的经历提及（降级为本地匹配）
     */
    async detectMentions(dialogueText, characterId) {
        if (!dialogueText || !characterId) return [];

        const saveId = this._getSaveId();
        const allExperiences = this._readExperiences(saveId);
        const experiences = allExperiences[characterId] || [];

        // 简单的关键词匹配
        const mentioned = experiences.filter(exp => {
            const keywords = [exp.title, ...(exp.tags || [])];
            return keywords.some(kw => kw && dialogueText.includes(kw));
        });

        return mentioned;
    }

    /**
     * 初始化角色经历档案（纯本地）
     */
    async initCharacterArchive(characterId, gameId) {
        const saveId = this._getSaveId();
        const allExperiences = this._readExperiences(saveId);

        if (!allExperiences[characterId]) {
            allExperiences[characterId] = [];
            this._writeExperiences(saveId, allExperiences);
        }

        return { characterId, gameId, experiences: allExperiences[characterId] };
    }

    // ==================== 兼容旧接口 ====================

    /**
     * 生成经历（兼容旧版）
     */
    async generate(trigger, context) {
        const {
            characterId,
            gameId,
            title,
            description,
            type = 'daily',
            emotionalImpact = 5
        } = context;

        return await this.createExperience(characterId, {
            gameId,
            title: title || trigger.title || '未命名经历',
            summary: description || trigger.description || '',
            type,
            affinityAtCreation: emotionalImpact
        });
    }
}

// 创建全局实例
window.guideExperienceService = new GuideExperienceService();
