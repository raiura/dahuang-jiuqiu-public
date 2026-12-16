/**
 * 经历数据标准格式 (v2.0)
 * 统一模板经历、AI生成经历、玩家手动经历的格式
 *
 * 标准格式:
 * {
 *   id: string,                    // 唯一ID
 *   origin: {                      // 来源信息
 *     type: 'template'|'ai-generated'|'manual',
 *     refId: string|null           // 模板ID或AI生成批次ID
 *   },
 *   title: string,                 // 标题（4-10字）
 *   description: string,           // 详细描述（30-100字）
 *   summary: string,               // 一句话摘要（15-30字）
 *   category: string,              // 分类: 相遇/冲突/亲密/秘密/日常/战斗/探索/剧情
 *   importance: string,            // 重要性: critical/high/normal/low
 *   chapter: string,               // 所属章节ID（如 'ch1'）
 *   gameDate: string,              // 游戏内日期（可选）
 *   createdAt: string,             // ISO 创建时间
 *   updatedAt: string,             // ISO 更新时间
 *   derivedFrom: {                 // 溯源信息
 *     memoryIds: string[],         // 关联记忆ID
 *     quoteSnapshot: string        // 代表性对话引用
 *   },
 *   isRevealed: boolean,           // 是否已揭示
 *   canDelete: boolean,            // 是否可删除
 *   canEdit: boolean,              // 是否可编辑
 *   playerNote: string,            // 玩家备注
 *   icon: string,                  // 图标emoji
 *   color: string                  // 主题色（如 '#ff6b6b'）
 * }
 */

(function() {
    'use strict';

    const DEFAULTS = {
        origin: { type: 'manual', refId: null },
        title: '',
        description: '',
        summary: '',
        category: '日常',
        importance: 'normal',
        chapter: '',
        gameDate: '',
        createdAt: '',
        updatedAt: '',
        derivedFrom: { memoryIds: [], quoteSnapshot: '' },
        isRevealed: true,
        canDelete: true,
        canEdit: true,
        playerNote: '',
        icon: '📝',
        color: ''
    };

    const CATEGORY_MAP = {
        '相遇': '相遇', 'meet': '相遇',
        '冲突': '冲突', 'conflict': '冲突',
        '亲密': '亲密', 'intimate': '亲密',
        '秘密': '秘密', 'secret': '秘密',
        '日常': '日常', 'daily': '日常',
        '战斗': '战斗', 'battle': '战斗',
        '探索': '探索', 'explore': '探索',
        '剧情': '剧情', 'plot': '剧情',
        '互动': '日常'
    };

    const IMPORTANCE_MAP = {
        'critical': 'critical', '极高': 'critical', '重大': 'critical',
        'high': 'high', '高': 'high', '重要': 'high',
        'normal': 'normal', '普通': 'normal', '一般': 'normal',
        'low': 'low', '低': 'low', '轻微': 'low'
    };

    function nowISO() {
        return new Date().toISOString();
    }

    function generateId(prefix = 'exp') {
        return `${prefix}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }

    /**
     * 标准化单条经历
     * @param {Object} raw — 原始经历数据（任何格式）
     * @param {string} sourceType — 强制来源类型（可选，如 'template'）
     * @returns {Object} 标准格式经历
     */
    function normalizeExperience(raw, sourceType) {
        if (!raw || typeof raw !== 'object') {
            return { ...DEFAULTS, id: generateId(), createdAt: nowISO(), updatedAt: nowISO() };
        }

        // 1. 确定来源类型
        let type = sourceType || 'manual';
        if (!sourceType) {
            if (raw.source === 'ai-generated' || raw.source === 'ai' || raw.isTemplate === false) {
                type = 'ai-generated';
            } else if (raw.source === 'template' || raw.isTemplate === true || raw.impact !== undefined) {
                type = 'template';
            } else if (raw.source === 'manual' || raw.source === 'player') {
                type = 'manual';
            }
        }

        // 2. 规范化字段
        const category = CATEGORY_MAP[raw.category] || raw.category || DEFAULTS.category;
        const importance = IMPORTANCE_MAP[raw.importance] || raw.importance || DEFAULTS.importance;

        // 3. 构建标准格式
        const result = {
            id: raw.id || generateId(),
            origin: {
                type: type,
                refId: raw.origin?.refId || raw.refId || (type === 'template' ? raw.id : null)
            },
            title: raw.title || DEFAULTS.title,
            description: raw.description || DEFAULTS.description,
            summary: raw.summary || raw.description?.substring(0, 30) || DEFAULTS.summary,
            category: category,
            importance: importance,
            chapter: raw.chapter || DEFAULTS.chapter,
            gameDate: raw.gameDate || DEFAULTS.gameDate,
            createdAt: raw.createdAt || raw.generatedAt || nowISO(),
            updatedAt: raw.updatedAt || nowISO(),
            derivedFrom: {
                memoryIds: raw.derivedFrom?.memoryIds || raw.memoryIds || [],
                quoteSnapshot: raw.derivedFrom?.quoteSnapshot || raw.quoteSnapshot || ''
            },
            isRevealed: raw.isRevealed !== undefined ? !!raw.isRevealed : raw.revealed !== undefined ? !!raw.revealed : DEFAULTS.isRevealed,
            canDelete: raw.canDelete !== undefined ? !!raw.canDelete : (type === 'template' ? false : DEFAULTS.canDelete),
            canEdit: raw.canEdit !== undefined ? !!raw.canEdit : (type === 'template' ? false : DEFAULTS.canEdit),
            playerNote: raw.playerNote || '',
            icon: raw.icon || DEFAULTS.icon,
            color: raw.color || DEFAULTS.color
        };

        // 4. 保留向后兼容的顶层字段（v1.x 代码直接读取这些字段）
        result.source = type;
        result.isTemplate = type === 'template';
        result.canMerge = type !== 'template' && raw.canMerge !== false;
        result.canRegenerate = type !== 'template' && raw.canRegenerate !== false;
        result.impact = raw.impact || '';
        result.status = raw.status || 'completed';
        result.generationRound = raw.generationRound || 0;

        // 5. 内部标记 deprecated 字段（供调试和迁移使用）
        result._legacy = {
            _note: '这些字段已迁移到标准格式，请使用 origin.type / canDelete / canEdit 等'
        };

        return result;
    }

    /**
     * 批量标准化经历列表
     * @param {Array} list — 经历数组
     * @param {string} sourceType — 强制来源类型
     * @returns {Array} 标准格式经历数组
     */
    function normalizeExperienceList(list, sourceType) {
        if (!Array.isArray(list)) return [];
        return list.map(e => normalizeExperience(e, sourceType));
    }

    /**
     * 标准化存档级经历数据
     * @param {Object} experiences — { characterId: [experiences] }
     * @returns {Object} 标准化后的经历数据
     */
    function normalizeSaveExperiences(experiences) {
        if (!experiences || typeof experiences !== 'object') return {};
        const result = {};
        for (const [charId, list] of Object.entries(experiences)) {
            if (Array.isArray(list)) {
                result[charId] = list.map(e => normalizeExperience(e));
            }
        }
        return result;
    }

    /**
     * 从模板经历创建标准格式
     * @param {Object} template — ChapterExperienceTemplates 中的模板
     * @param {string} chapterId — 章节ID
     * @returns {Object} 标准格式经历
     */
    function fromTemplate(template, chapterId) {
        return normalizeExperience({
            ...template,
            chapter: chapterId || template.chapter,
            summary: template.impact || template.description?.substring(0, 30) || ''
        }, 'template');
    }

    /**
     * 从AI生成结果创建标准格式
     * @param {Object} aiExp — AI返回的经历对象
     * @param {Object} meta — 元数据 { characterId, generationRound, dialogueHistory }
     * @returns {Object} 标准格式经历
     */
    function fromAIGeneration(aiExp, meta = {}) {
        return normalizeExperience({
            ...aiExp,
            id: generateId('exp_ai'),
            generatedAt: nowISO(),
            status: 'completed',
            generationRound: meta.generationRound,
            derivedFrom: {
                memoryIds: meta.memoryIds || [],
                quoteSnapshot: aiExp.quoteSnapshot || ''
            }
        }, 'ai-generated');
    }

    /**
     * 判断经历是否可以删除
     */
    function canDelete(exp) {
        if (!exp) return false;
        return exp.origin?.type !== 'template' && exp.canDelete !== false;
    }

    /**
     * 判断经历是否可以编辑
     */
    function canEdit(exp) {
        if (!exp) return false;
        return exp.origin?.type !== 'template' && exp.canEdit !== false;
    }

    // 暴露到全局
    window.ExperienceSchema = {
        version: '2.0',
        defaults: DEFAULTS,
        normalize: normalizeExperience,
        normalizeList: normalizeExperienceList,
        normalizeSave: normalizeSaveExperiences,
        fromTemplate: fromTemplate,
        fromAIGeneration: fromAIGeneration,
        canDelete: canDelete,
        canEdit: canEdit,
        generateId: generateId
    };

    /**
     * 【Phase 2 新增】将 ChronicleV2 升维珠子标准化为前端可用格式
     * 用于 experience-editor-v2.html 的数据源转换
     * @param {Object} bead — ChronicleV2 升维珠子
     * @returns {Object} 前端标准格式经历
     */
    function fromChronicleV2Bead(bead) {
        if (!bead || typeof bead !== 'object') {
            return normalizeExperience({}, 'manual');
        }

        // 判断是否为升维珠子（schemaVersion >= 2）
        const isUpgraded = (bead.schemaVersion || 0) >= 2;

        // 时空坐标解析
        const spacetime = bead.spacetime || {};
        const timeLabel = spacetime.year
            ? `${spacetime.year}年${spacetime.month || ''}月${spacetime.day || ''}日·${spacetime.hourName || ''}`
            : (bead.createdAt ? new Date(bead.createdAt).toLocaleDateString('zh-CN') : '');

        // 爻位信息
        const yaoAnchor = bead.yaoAnchor || {};
        const yaoLabel = yaoAnchor.name
            ? `${yaoAnchor.name}（${yaoAnchor.bodyCoordinate || ''}）`
            : '';

        // 缘相遇信息
        const encounter = bead.encounter || {};
        const encounterLabel = encounter.observerName
            ? `缘：${encounter.observerName}${encounter.congenitalRelation ? '（' + encounter.congenitalRelation + '）' : ''}`
            : '';

        // 凝练文本作为标题/描述
        const condensedText = bead.yaoChange?.condensedText || bead.summary || '';

        const result = {
            id: bead.entryId || generateId('chnv2'),
            origin: { type: bead.source || 'system', refId: bead.entryId },
            title: condensedText.substring(0, 20) + (condensedText.length > 20 ? '...' : ''),
            description: condensedText,
            summary: bead.summary || condensedText.substring(0, 30),
            category: bead.eventType === 'experience' ? '剧情' : '日常',
            importance: (bead.experienceMeta?.impactScore || 0) > 0.7 ? 'high' : 'normal',
            chapter: '',
            gameDate: timeLabel,
            createdAt: bead.createdAt || nowISO(),
            updatedAt: bead.updatedAt || nowISO(),
            derivedFrom: { memoryIds: [], quoteSnapshot: '' },
            isRevealed: true,  // 观法重构后状态机已丢弃，全部可见
            canDelete: true,
            canEdit: bead.source !== 'ai',  // AI 生成的不可直接编辑
            playerNote: '',
            icon: bead.eventType === 'experience' ? '⚡' : '📝',
            color: '',

            // 升维字段（前端展示用，直接透传）
            _chronicleV2: {
                isUpgraded: isUpgraded,
                schemaVersion: bead.schemaVersion || 1,
                spacetime: spacetime,
                layer: bead.layer,
                layerType: bead.layerType,
                characterAnchor: bead.characterAnchor,
                yaoAnchor: yaoAnchor,
                encounter: encounter,
                yaoChange: bead.yaoChange,
                versionHistory: bead.versionHistory,
                auraField: bead.auraField,
                experienceMeta: bead.experienceMeta
            }
        };

        // 保留向后兼容字段
        result.source = bead.source || 'system';
        result.status = 'completed';
        result.generationRound = 0;

        return result;
    }

    /**
     * 【Phase 2 新增】批量转换 ChronicleV2 珠子列表
     * @param {Array} beads — ChronicleV2 珠子数组
     * @returns {Array} 前端标准格式经历数组
     */
    function fromChronicleV2BeadList(beads) {
        if (!Array.isArray(beads)) return [];
        return beads.map(b => fromChronicleV2Bead(b));
    }

    /**
     * 【Phase 2 新增】按爻位分组 ChronicleV2 经历珠子
     * @param {Array} beads — fromChronicleV2BeadList 转换后的经历数组
     * @returns {Object} { 0: [...], 1: [...], ..., 5: [...], unassigned: [...] }
     */
    function groupByYaoPosition(beads) {
        const groups = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], unassigned: [] };
        for (const bead of beads) {
            const pos = bead._chronicleV2?.yaoAnchor?.position;
            if (pos !== undefined && pos >= 0 && pos <= 5) {
                groups[pos].push(bead);
            } else {
                groups.unassigned.push(bead);
            }
        }
        return groups;
    }

    // 暴露到全局
    window.ExperienceSchema = {
        version: '2.1',
        defaults: DEFAULTS,
        normalize: normalizeExperience,
        normalizeList: normalizeExperienceList,
        normalizeSave: normalizeSaveExperiences,
        fromTemplate: fromTemplate,
        fromAIGeneration: fromAIGeneration,
        fromChronicleV2Bead: fromChronicleV2Bead,
        fromChronicleV2BeadList: fromChronicleV2BeadList,
        groupByYaoPosition: groupByYaoPosition,
        canDelete: canDelete,
        canEdit: canEdit,
        generateId: generateId
    };

    console.log('[ExperienceSchema] v2.1 已加载（观法升维兼容）');
})();
