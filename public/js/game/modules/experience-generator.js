/**
 * 经历生成器 (Experience Generator)
 * 
 * 功能：
 * 1. 根据对话历史自动生成角色经历
 * 2. 支持重新生成、合并经历
 * 3. 支持自定义提示词模板
 * 4. 错误处理和重试机制
 * 
 * 使用方式：
 * const generator = new ExperienceGenerator({ settings, onComplete, onError });
 * await generator.generate({ characterId, characterName, dialogueHistory, ... });
 */

(function() {
    'use strict';

    // ========== 默认提示词模板 ==========
    
    const DEFAULT_EXPERIENCE_PROMPT_TEMPLATE = `你是一位GalGame剧情分析助手。请根据以下角色对话内容，生成1-3条"角色经历"。

【当前时空】
{{gameTime}}
{{currentLocation}}

【角色信息】
角色名: {{characterName}}
角色当前状态: {{characterState}}
世界观背景: {{worldContext}}

【角色详细设定】（生成经历时必须充分考虑此角色的性格、背景和当前状态）
{{characterProfile}}

【最近对话历史】
{{dialogueHistory}}

【要求】
1. 每条经历应该是一个独立的"剧情节点"或"情感时刻"
2. 标题简洁有力（4-10字），描述生动具体（30-100字）
3. 根据对话内容判断经历的重要性（critical/high/normal/low）
4. 如果对话内容平淡无奇（只是日常寒暄），可以返回空数组 []
5. 避免生成与已有经历重复或过于相似的内容
6. 优先提取有情感张力、关系变化、重要决策的对话片段
7. gameDate 字段必须填写【当前时空】中提供的游戏内日期

【已有经历】（请勿重复）
{{existingExperiences}}

【输出格式】
请严格返回JSON数组，不要添加任何其他文字：
[
  {
    "title": "经历标题",
    "description": "详细描述（30-100字）",
    "summary": "一句话摘要（15-30字）",
    "category": "分类（相遇/冲突/亲密/秘密/日常/战斗/探索/剧情）",
    "importance": "重要性（critical/high/normal/low）",
    "quoteSnapshot": "一句代表性对话引用（可选）",
    "gameDate": "游戏内日期（必填，使用【当前时空】中的日期）"
  }
]`;

    // ========== 工具函数 ==========

    function getCurrentSaveId() {
        return localStorage.getItem('galgame_current_save_id');
    }

    function getExperiencesKey(saveId) {
        return `galgame_save_${saveId}_experiences`;
    }

    function loadExperiences(saveId) {
        try {
            const raw = localStorage.getItem(getExperiencesKey(saveId));
            return raw ? JSON.parse(raw) : {};
        } catch (e) {
            console.warn('[ExperienceGenerator] 读取经历失败:', e);
            return {};
        }
    }

    function saveExperiences(saveId, experiences) {
        localStorage.setItem(getExperiencesKey(saveId), JSON.stringify(experiences));
    }

    // ========== 触发条件判断 ==========

    const DEFAULT_SETTINGS = {
        enabled: true,
        mode: 'prompt',              // 'auto' | 'prompt' | 'manual'
        minRoundsBetween: 1,         // 最少间隔轮数（每轮都检查）
        minContentLength: 20,        // 最少内容字数（较短的对话也能触发）
        targetCharacters: 'current', // 'current' | 'all'
        maxExperiencesPerChar: 20,   // 每个角色最大经历数
        showGenerationToast: true,
        customPromptOverride: null
    };

    function loadExperienceSettings() {
        const saveId = getCurrentSaveId();
        // v2.2: 读取模块开关作为 enabled 状态
        const moduleSwitches = (() => {
            try { return JSON.parse(localStorage.getItem('galgame_module_switches') || '{}'); } catch (e) { return {}; }
        })();
        
        const settings = { ...DEFAULT_SETTINGS, enabled: moduleSwitches.experience !== false };
        
        if (!saveId) return settings;
        
        try {
            // 从存档 customData 中读取玩家设置
            const raw = localStorage.getItem(`galgame_save_${saveId}_customData`);
            if (raw) {
                const customData = JSON.parse(raw);
                if (customData.experienceSettings) {
                    return { ...settings, ...customData.experienceSettings };
                }
            }
        } catch (e) {
            console.warn('[ExperienceGenerator] 读取设置失败:', e);
        }
        
        return settings;
    }

    function shouldTriggerGeneration(dialogueHistory, settings, lastGenerationRound) {
        if (!settings.enabled) return false;
        if (settings.mode === 'manual') return false;
        
        const currentRound = dialogueHistory.length;
        const roundsSinceLast = currentRound - (lastGenerationRound || 0);
        
        // 条件1: 间隔轮数达标
        if (roundsSinceLast < settings.minRoundsBetween) return false;
        
        // 条件2: 最近对话内容足够丰富
        const recentContent = dialogueHistory.slice(-settings.minRoundsBetween)
            .map(d => d.content || d.message || d.text || '')
            .join('');
        if (recentContent.length < settings.minContentLength) return false;
        
        // 条件3: 不是第一轮（内容太少）
        if (currentRound < 1) return false;
        
        return true;
    }

    // ========== ExperienceGenerator 类 ==========

    class ExperienceGenerator {
        constructor(options = {}) {
            this.settings = options.settings || loadExperienceSettings();
            // v2.5: 优先使用 experience_generation 模板（从对话历史生成经历）
            // experience_summary 模板是用于"摘要单条经历"的，不应覆盖生成模板
            const promptTemplates = (() => {
                try { return JSON.parse(localStorage.getItem('galgame_prompt_templates') || '{}'); } catch (e) { return {}; }
            })();
            this.promptTemplate = options.promptTemplate
                || promptTemplates.experience_generation
                || promptTemplates.experience_summary
                || DEFAULT_EXPERIENCE_PROMPT_TEMPLATE;
            this.onProgress = options.onProgress || (() => {});
            this.onComplete = options.onComplete || (() => {});
            this.onError = options.onError || (() => {});
            
            // 记录每轮生成状态
            this.lastGenerationRound = 0;
            this.pendingGenerations = new Map(); // charId -> promise
        }

        /**
         * 核心生成方法
         */
        async generate(experienceContext) {
            const { 
                characterId, 
                characterName, 
                dialogueHistory,
                characterState = {},
                worldContext = '',
                characterProfile = '',
                gameTime = '',
                currentLocation = ''
            } = experienceContext;

            // v2.2: 检查模块开关
            const moduleSwitches = (() => {
                try { return JSON.parse(localStorage.getItem('galgame_module_switches') || '{}'); } catch (e) { return {}; }
            })();
            if (moduleSwitches.experience === false) {
                console.log('[ExperienceGenerator] 经历生成功能已禁用，跳过');
                return [];
            }

            const saveId = getCurrentSaveId();
            if (!saveId) {
                throw new Error('未找到当前存档ID');
            }

            // 1. 获取已有经历（用于去重）
            const allExperiences = loadExperiences(saveId);
            const existingExperiences = allExperiences[characterId] || [];

            // 2. 组装 Prompt（v2.5: 支持 gameTime/currentLocation 时空变量）
            const prompt = this.buildPrompt({
                characterName: characterName || '角色',
                characterState: JSON.stringify(characterState),
                characterProfile: characterProfile || '（未提供详细设定）',
                worldContext: worldContext || '',
                gameTime: gameTime || '（未知时间）',
                currentLocation: currentLocation || '（未知地点）',
                dialogueHistory: this.formatDialogueHistory(dialogueHistory),
                existingExperiences: existingExperiences.map(e => `• ${e.title}: ${e.summary || e.description || ''}`).join('\n') || '（无）'
            });

            // 3. 调用 AI
            this.onProgress({ status: 'generating', characterId });
            
            try {
                const aiResponse = await this.callAI(prompt, characterId);
                console.log('[ExperienceGenerator] AI原始响应:', typeof aiResponse === 'string' ? aiResponse.substring(0, 500) : JSON.stringify(aiResponse).substring(0, 500));
                
                const experiences = this.parseAIResponse(aiResponse);
                console.log('[ExperienceGenerator] 解析后经历数:', experiences.length, '首条:', experiences[0] ? JSON.stringify(experiences[0]).substring(0, 200) : '无');
                
                if (experiences.length === 0) {
                    this.onComplete({ status: 'empty', characterId, experiences: [] });
                    return [];
                }

                // 4. 后处理（统一为标准格式 v2.0）
                const processed = experiences.map((exp, index) => {
                    if (window.ExperienceSchema) {
                        return window.ExperienceSchema.fromAIGeneration(exp, {
                            generationRound: dialogueHistory.length,
                            memoryIds: []
                        });
                    }
                    // 回退旧逻辑
                    return {
                        ...exp,
                        origin: { type: 'ai-generated', refId: null },
                        source: 'ai-generated',
                        id: `exp_${Date.now()}_${index}_${Math.random().toString(36).substr(2, 5)}`,
                        generatedAt: new Date().toISOString(),
                        createdAt: new Date().toISOString(),
                        status: 'completed',
                        isTemplate: false,
                        isRevealed: true,
                        revealed: true,
                        canDelete: true,
                        canMerge: true,
                        canRegenerate: true,
                        generationRound: dialogueHistory.length,
                        playerNote: ''
                    };
                });

                // 5. 写入 localStorage
                const updated = { ...allExperiences };
                if (!updated[characterId]) updated[characterId] = [];
                updated[characterId] = [...updated[characterId], ...processed];
                
                // 限制每个角色的最大经历数
                if (updated[characterId].length > this.settings.maxExperiencesPerChar) {
                    updated[characterId] = updated[characterId].slice(-this.settings.maxExperiencesPerChar);
                }
                
                saveExperiences(saveId, updated);
                
                // 6. 更新最后生成轮数
                this.lastGenerationRound = dialogueHistory.length;

                this.onComplete({ status: 'completed', characterId, experiences: processed });
                
                // 7. 触发全局事件
                window.dispatchEvent(new CustomEvent('experiencesGenerated', {
                    detail: { characterId, experiences: processed, count: processed.length }
                }));

                return processed;

            } catch (error) {
                this.onError({ status: 'failed', characterId, error });
                throw error;
            }
        }

        /**
         * 重新生成单条经历
         */
        async regenerate(experienceId, characterId, experienceContext) {
            // 先移除旧经历
            const saveId = getCurrentSaveId();
            const allExperiences = loadExperiences(saveId);
            if (allExperiences[characterId]) {
                allExperiences[characterId] = allExperiences[characterId].filter(e => e.id !== experienceId);
                saveExperiences(saveId, allExperiences);
            }
            
            // 重新生成
            return this.generate(experienceContext);
        }

        /**
         * 合并多条经历
         */
        async merge(experienceIds, characterId, experienceContext) {
            const saveId = getCurrentSaveId();
            const allExperiences = loadExperiences(saveId);
            const charExps = allExperiences[characterId] || [];
            
            const toMerge = charExps.filter(e => experienceIds.includes(e.id));
            if (toMerge.length < 2) {
                throw new Error('至少需要两条经历才能合并');
            }

            const mergePrompt = `请将以下${toMerge.length}条角色经历合并为1条更精炼、更完整的经历：

${toMerge.map((e, i) => `${i + 1}. ${e.title}: ${e.description || e.summary || ''}`).join('\n')}

要求：
1. 保留所有核心信息和情感张力
2. 去除重复内容，整合为一条连贯的描述
3. 标题要能概括整体内容
4. 重要性取最高级别

输出格式与生成经历相同（JSON数组，包含1条经历）。`;

            const aiResponse = await this.callAI(mergePrompt, characterId);
            const merged = this.parseAIResponse(aiResponse);
            
            if (merged.length === 0) {
                throw new Error('合并失败，AI未返回有效内容');
            }

            const mergedExp = {
                ...merged[0],
                source: 'ai-generated',
                id: `exp_${Date.now()}_merged_${Math.random().toString(36).substr(2, 5)}`,
                generatedAt: new Date().toISOString(),
                createdAt: new Date().toISOString(),
                status: 'completed',
                isTemplate: false,
                isRevealed: true,
                revealed: true,
                canDelete: true,
                canMerge: true,
                canRegenerate: false,
                playerNote: `由 ${toMerge.length} 条经历合并而成`,
                mergedFrom: toMerge.map(e => e.id)
            };

            // 替换：移除旧经历，添加合并后的
            allExperiences[characterId] = charExps.filter(e => !experienceIds.includes(e.id));
            allExperiences[characterId].push(mergedExp);
            saveExperiences(saveId, allExperiences);

            window.dispatchEvent(new CustomEvent('experiencesMerged', {
                detail: { characterId, mergedExp, removedIds: experienceIds }
            }));

            return mergedExp;
        }

        /**
         * 删除经历
         */
        deleteExperience(experienceId, characterId) {
            const saveId = getCurrentSaveId();
            const allExperiences = loadExperiences(saveId);
            
            if (!allExperiences[characterId]) return false;
            
            const target = allExperiences[characterId].find(e => e.id === experienceId);
            if (!target || !target.canDelete) return false;
            
            allExperiences[characterId] = allExperiences[characterId].filter(e => e.id !== experienceId);
            saveExperiences(saveId, allExperiences);
            
            window.dispatchEvent(new CustomEvent('experienceDeleted', {
                detail: { characterId, experienceId }
            }));
            
            return true;
        }

        /**
         * 组装 Prompt
         */
        buildPrompt(variables) {
            const template = this.settings.customPromptOverride || this.promptTemplate;
            let prompt = template;
            for (const [key, value] of Object.entries(variables)) {
                prompt = prompt.replace(new RegExp(`{{${key}}}`, 'g'), value);
            }
            return prompt;
        }

        /**
         * 格式化对话历史
         */
        formatDialogueHistory(dialogueHistory) {
            if (!dialogueHistory || dialogueHistory.length === 0) return '（无对话历史）';
            
            return dialogueHistory.slice(-10).map((msg, index) => {
                const role = msg.role === 'user' ? '玩家' : (msg.character || msg.role || '角色');
                const content = msg.content || msg.message || msg.text || '';
                return `[${index + 1}] ${role}: ${content}`;
            }).join('\n');
        }

        /**
         * 调用 AI API
         */
        async callAI(prompt, characterId) {
            const API_BASE = window.API_BASE || (window.location.origin + '/api');
            const saveId = getCurrentSaveId() || '';
            const gameId = window.currentWorld?._id || 'default';
            
            // v2.0: 使用标准格式构建请求体
            let requestBody;
            if (window.AIConfigStandard) {
                const aiConfig = window.AIConfigStandard.normalize(
                    JSON.parse(localStorage.getItem('galgame_ai_settings') || '{}')
                );
                requestBody = window.AIConfigStandard.buildRequestPayload(
                    aiConfig,
                    'experience',
                    { message: prompt, characterId: characterId || 'default', gameId, saveId }
                );
            } else {
                // 后备兼容
                requestBody = {
                    message: prompt,
                    characterId: characterId || 'default',
                    gameId: gameId,
                    saveId: saveId,
                    isExperienceGeneration: true,
                    stream: false
                };
            }
            
            // 复用现有对话API（v2.0 使用 AIRouter 支持自动重试和fallback）
            if (window.AIRouter) {
                const router = new window.AIRouter({ endpoint: '/dialogues' });
                const fallbackPayload = window.AIConfigStandard?.buildFallbackPayload?.(requestBody);
                return await router.send(requestBody, { fallbackPayload });
            }
            
            // 回退旧逻辑
            const response = await fetch(`${API_BASE}/dialogues`, {
                method: 'POST',
                headers: getAuthHeaders(),
                body: JSON.stringify(requestBody)
            });
            if (!response.ok) {
                throw new Error(`API错误: ${response.status}`);
            }
            return await response.json();
        }

        /**
         * 从描述文本中智能提取标题
         */
        static _extractTitleFromDescription(description) {
            if (!description || typeof description !== 'string') return '未命名经历';
            const desc = description.trim();
            const firstClause = desc.split(/[。，；！？.,;!?]/)[0].trim();
            if (firstClause && firstClause.length >= 4 && firstClause.length <= 14) {
                return firstClause;
            }
            if (desc.length <= 12) return desc;
            const cut = desc.substring(0, 12);
            const lastPunct = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('，'));
            if (lastPunct > 4) return cut.substring(0, lastPunct) + '...';
            return cut + '...';
        }

        /**
         * 解析 AI 响应
         * 支持格式：
         * 1. 字符串（纯文本/JSON）
         * 2. OpenAI 原生格式：{ choices: [{ message: { content } }] }
         * 3. 后端标准响应包装：{ success, message, data: { data: [...], content, choices } }
         * 4. 直接数组：[...]
         */
        parseAIResponse(response) {
            // 0. 已经是数组，直接返回
            if (Array.isArray(response)) {
                console.log('[ExperienceGenerator] 响应已是数组，长度:', response.length);
                return response;
            }

            // 1. 解包后端标准响应格式 { success, data: {...} }
            let text = '';
            if (response && response.success === true && response.data !== undefined) {
                const innerData = response.data;
                console.log('[ExperienceGenerator] 解包后端响应, innerData类型:', typeof innerData);
                
                // 1a. innerData 是数组
                if (Array.isArray(innerData)) {
                    console.log('[ExperienceGenerator] innerData 是数组，直接返回');
                    return innerData;
                }
                // 1b. innerData.data 是数组
                if (innerData && Array.isArray(innerData.data)) {
                    console.log('[ExperienceGenerator] innerData.data 是数组，直接返回');
                    return innerData.data;
                }
                // 1c. innerData 是字符串
                if (typeof innerData === 'string') {
                    text = innerData;
                }
                // 1d. innerData.data 是字符串
                else if (innerData && typeof innerData.data === 'string') {
                    text = innerData.data;
                }
                // 1e. innerData.content 是字符串
                else if (innerData && typeof innerData.content === 'string') {
                    text = innerData.content;
                }
                else {
                    console.warn('[ExperienceGenerator] 无法识别的 innerData 格式:', innerData);
                    return [];
                }
            } else if (typeof response === 'string') {
                text = response;
            } else if (response.choices?.[0]?.message?.content) {
                text = response.choices[0].message.content;
            } else if (response.content) {
                text = response.content;
            } else {
                console.warn('[ExperienceGenerator] 无法解析响应格式:', response);
                return [];
            }

            if (!text) {
                console.warn('[ExperienceGenerator] 提取到的文本为空');
                return [];
            }

            console.log('[ExperienceGenerator] 提取到的文本长度:', text.length, '前200:', text.substring(0, 200));

            // 辅助：将数组元素规范化
            const normalizeItem = (item, idx) => {
                if (typeof item === 'string') {
                    const desc = item.trim();
                    const title = ExperienceGenerator._extractTitleFromDescription(desc);
                    const summary = desc.length > 30 ? desc.substring(0, 30) + '...' : desc;
                    console.log(`[ExperienceGenerator] 字符串[${idx}] → 标题:"${title}"`);
                    return {
                        title: title,
                        description: desc,
                        summary: summary,
                        category: '日常',
                        importance: 'normal',
                        quoteSnapshot: desc.substring(0, 50)
                    };
                }
                if (typeof item === 'object' && item !== null) {
                    const desc = item.description || item.desc || item.content || item.text || '';
                    const rawTitle = item.title || item.name || '';
                    const title = rawTitle && rawTitle !== '未命名经历' ? rawTitle : ExperienceGenerator._extractTitleFromDescription(desc);
                    return {
                        title: title,
                        description: desc,
                        summary: item.summary || desc,
                        category: item.category || '日常',
                        importance: item.importance || 'normal',
                        quoteSnapshot: item.quoteSnapshot || item.quote || '',
                        gameDate: item.gameDate || ''
                    };
                }
                return item;
            };

            // 尝试提取 JSON
            try {
                // 方法1: 直接解析（如果返回的是纯JSON）
                const parsed = JSON.parse(text);
                if (Array.isArray(parsed)) {
                    console.log('[ExperienceGenerator] 直接JSON解析成功，数组长度:', parsed.length);
                    return parsed.map(normalizeItem);
                }
            } catch (e) {
                console.log('[ExperienceGenerator] 直接JSON解析失败:', e.message);
            }

            // 方法2: 提取 JSON 代码块
            const jsonMatch = text.match(/```json\s*([\s\S]*?)```/) || 
                             text.match(/```\s*([\s\S]*?)```/) ||
                             text.match(/(\[[\s\S]*\])/);
            
            if (jsonMatch) {
                console.log('[ExperienceGenerator] 匹配到代码块，内容前100:', (jsonMatch[1] || jsonMatch[0]).substring(0, 100));
                try {
                    const parsed = JSON.parse(jsonMatch[1] || jsonMatch[0]);
                    if (Array.isArray(parsed)) {
                        console.log('[ExperienceGenerator] 代码块JSON解析成功，数组长度:', parsed.length);
                        const result = parsed.map(normalizeItem);
                        console.log('[ExperienceGenerator] 规范化后数组长度:', result.length, '首条:', result[0] ? JSON.stringify(result[0]).substring(0, 100) : '无');
                        return result;
                    } else {
                        console.log('[ExperienceGenerator] 代码块解析结果不是数组:', typeof parsed);
                    }
                } catch (e) {
                    console.warn('[ExperienceGenerator] JSON提取失败:', e.message);
                }
            }

            // 方法3: 尝试将整段文本作为单条经历处理
            const plainText = text.replace(/```[\s\S]*?```/g, '').trim();
            if (plainText.length > 10) {
                console.log('[ExperienceGenerator] 将纯文本作为单条经历处理');
                const title = ExperienceGenerator._extractTitleFromDescription(plainText);
                return [{
                    title: title,
                    description: plainText,
                    summary: plainText.length > 30 ? plainText.substring(0, 30) + '...' : plainText,
                    category: '日常',
                    importance: 'normal',
                    quoteSnapshot: plainText.substring(0, 50)
                }];
            }

            console.warn('[ExperienceGenerator] 无法从响应中提取经历:', text.substring(0, 300));
            return [];
        }
    }

    // ========== 便捷触发函数 ==========

    /**
     * 检查并触发经历生成（在对话完成后调用）
     */
    async function checkAndTriggerExperienceGeneration(dialogueHistory, characterInfo) {
        const settings = loadExperienceSettings();
        const generator = new ExperienceGenerator({ settings });
        
        if (!shouldTriggerGeneration(dialogueHistory, settings, generator.lastGenerationRound)) {
            return null;
        }

        // 获取角色信息
        const { characterId, characterName, characterState, worldContext, gameTime, currentLocation } = characterInfo;

        // prompt 模式：显示确认提示
        if (settings.mode === 'prompt') {
            showExperienceGenerationPrompt(generator, dialogueHistory, characterInfo);
            return null;
        }

        // auto 模式：直接生成
        return generator.generate({
            characterId,
            characterName,
            dialogueHistory,
            characterState,
            worldContext,
            gameTime: gameTime || '',
            currentLocation: currentLocation || ''
        });
    }

    /**
     * 显示经历生成确认提示
     */
    function showExperienceGenerationPrompt(generator, dialogueHistory, characterInfo) {
        // 使用全局 toast 系统
        if (typeof window.showToast === 'function') {
            const toastId = `exp-gen-${Date.now()}`;
            
            // 创建自定义 toast 内容
            const message = `📝 是否为本轮对话生成"${characterInfo.characterName || '角色'}"的经历？`;
            
            window.showToast(message, 'info', {
                duration: 10000,
                action: {
                    text: '✨ 生成',
                    onClick: async () => {
                        try {
                            window.showToast('⏳ 正在生成经历...', 'info', { duration: 3000 });
                            
                            const experiences = await generator.generate({
                                characterId: characterInfo.characterId,
                                characterName: characterInfo.characterName,
                                dialogueHistory,
                                characterState: characterInfo.characterState,
                                worldContext: characterInfo.worldContext,
                                gameTime: characterInfo.gameTime || '',
                                currentLocation: characterInfo.currentLocation || ''
                            });
                            
                            if (experiences.length > 0) {
                                window.showToast(`✅ 已生成 ${experiences.length} 条新经历！`, 'success');
                            } else {
                                window.showToast('💭 本轮对话暂无可记录的经历', 'info');
                            }
                        } catch (error) {
                            console.error('[ExperienceGenerator] 生成失败:', error);
                            window.showToast(`❌ 经历生成失败: ${error.message}`, 'error');
                        }
                    }
                }
            });
        }
    }

    // ========== 导出 ==========

    window.ExperienceGenerator = ExperienceGenerator;
    window.ExperienceGeneratorUtils = {
        DEFAULT_SETTINGS,
        DEFAULT_EXPERIENCE_PROMPT_TEMPLATE,
        loadExperienceSettings,
        shouldTriggerGeneration,
        checkAndTriggerExperienceGeneration,
        showExperienceGenerationPrompt
    };

})();
