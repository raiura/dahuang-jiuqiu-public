/**
 * 世界引导页面 - 角色创建模块
 * 处理角色模板、提示词生成和导出功能
 * 
 * 更新：使用 GuideAPIClient 代替直接 fetch
 */

const GuideCharacter = {
    // 当前选中的模板
    selectedTemplate: null,

    // 模板默认值
    templateDefaults: {
        disciple: {
            appearance: '穿着宗门制式道袍，腰挂令牌',
            personality: '遵守门规，敬重师长',
            faction: 'luoxing'
        },
        wanderer: {
            appearance: '穿着破旧但干净的衣服，行囊简单',
            personality: '性格不羁，不喜约束',
            faction: 'none'
        },
        merchant: {
            appearance: '穿着华丽的商人服饰，手戴金戒指',
            personality: '精明能干，善于交际',
            faction: 'sansan'
        }
    },

    // 势力名称映射
    factionNames: {
        luoxing: '落星剑宗',
        xuanxian: '玄仙门',
        yao: '十万大山妖族',
        sansan: '散仙联盟',
        mohuang: '魔荒殿',
        none: '无门无派'
    },

    /**
     * 初始化模板选择
     */
    initTemplateSelection() {
        document.querySelectorAll('.template-card').forEach(card => {
            card.addEventListener('click', () => {
                document.querySelectorAll('.template-card').forEach(c => c.classList.remove('selected'));
                card.classList.add('selected');
                this.selectedTemplate = card.dataset.template;
                this.fillTemplateDefaults(this.selectedTemplate);
            });
        });
    },

    /**
     * 填充模板默认值
     */
    fillTemplateDefaults(template) {
        const defaults = this.templateDefaults[template];
        if (!defaults) return;

        const appearanceInput = document.getElementById('char-appearance');
        const personalityInput = document.getElementById('char-personality');
        const factionInput = document.getElementById('char-faction');

        if (defaults.appearance && appearanceInput) appearanceInput.value = defaults.appearance;
        if (defaults.personality && personalityInput) personalityInput.value = defaults.personality;
        if (defaults.faction && factionInput) factionInput.value = defaults.faction;
    },

    /**
     * 生成角色提示词
     */
    generatePrompt() {
        const name = document.getElementById('char-name')?.value || '未命名';
        const appearance = document.getElementById('char-appearance')?.value || '';
        const personality = document.getElementById('char-personality')?.value || '';
        const background = document.getElementById('char-background')?.value || '';
        const ability = document.getElementById('char-ability')?.value || '';
        const secret = document.getElementById('char-secret')?.value || '';
        const faction = document.getElementById('char-faction')?.value || 'none';

        let prompt = `${name}是一个修仙者，具体设定如下：\n\n`;

        if (appearance) prompt += `【外貌特征】\n${appearance}\n\n`;
        if (personality) prompt += `【性格特点】\n${personality}\n\n`;
        if (background) prompt += `【身世背景】\n${background}\n\n`;
        if (ability) prompt += `【修为/能力】\n${ability}\n\n`;
        if (secret) prompt += `【秘密】\n${secret}\n\n`;
        if (faction && faction !== 'none') {
            prompt += `【所属势力】\n${this.factionNames[faction] || faction}\n\n`;
        }

        const previewEl = document.getElementById('preview-prompt');
        if (previewEl) previewEl.textContent = prompt.trim();
    },

    /**
     * 导出角色卡为JSON文件
     */
    exportCharacter() {
        const nameInput = document.getElementById('char-name');
        const triggerInput = document.getElementById('char-trigger');
        const tagsInput = document.getElementById('char-tags');
        const appearanceInput = document.getElementById('char-appearance');
        const personalityInput = document.getElementById('char-personality');
        const backgroundInput = document.getElementById('char-background');
        const abilityInput = document.getElementById('char-ability');
        const secretInput = document.getElementById('char-secret');
        const factionInput = document.getElementById('char-faction');
        const previewEl = document.getElementById('preview-prompt');

        const character = {
            name: nameInput?.value || '',
            keys: triggerInput?.value.split(/[,，]/).map(k => k.trim()).filter(k => k) || [],
            tags: tagsInput?.value.split(/[,，]/).map(k => k.trim()).filter(k => k) || [],
            appearance: appearanceInput?.value || '',
            personality: personalityInput?.value || '',
            background: backgroundInput?.value || '',
            ability: abilityInput?.value || '',
            secret: secretInput?.value || '',
            faction: factionInput?.value || 'none',
            prompt: previewEl?.textContent || '',
            enabled: true,
            priority: 100
        };

        if (!character.name) {
            window.GuideUI?.showNotification('请填写角色名称', 'error');
            return;
        }

        const blob = new Blob([JSON.stringify(character, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${character.name}.json`;
        a.click();
        URL.revokeObjectURL(url);

        window.GuideUI?.showNotification('角色卡已导出！', 'success');
    },

    /**
     * 保存角色到游戏
     */
    async saveToGame() {
        const nameInput = document.getElementById('char-name');
        const triggerInput = document.getElementById('char-trigger');
        const appearanceInput = document.getElementById('char-appearance');
        const personalityInput = document.getElementById('char-personality');
        const backgroundInput = document.getElementById('char-background');
        const previewEl = document.getElementById('preview-prompt');

        const character = {
            name: nameInput?.value || '',
            keys: triggerInput?.value.split(/[,，]/).map(k => k.trim()).filter(k => k) || [],
            appearance: appearanceInput?.value || '',
            personality: personalityInput?.value || '',
            background: backgroundInput?.value || '',
            prompt: previewEl?.textContent || '',
            enabled: true,
            priority: 100
        };

        if (!character.name) {
            window.GuideUI?.showNotification('请填写角色名称', 'error');
            return;
        }

        try {
            const result = await window.GuideAPIClient.createCharacter(character);
            if (result) {
                window.GuideUI?.showNotification('角色保存成功！', 'success');
                // 刷新角色列表
                window.GuideWorld?.loadCharacters();
            } else {
                window.GuideUI?.showNotification('保存失败，请重试', 'error');
            }
        } catch (error) {
            console.error('[GuideCharacter] saveToGame failed:', error);
            window.GuideUI?.showNotification('保存失败，请检查网络连接', 'error');
        }
    }
};

// 导出到全局
window.GuideCharacter = GuideCharacter;
