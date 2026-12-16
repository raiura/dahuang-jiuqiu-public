/**
 * VRC StateStore
 * 轻量级状态管理器 —— 接收VRC数据，分发给旧系统
 * 
 * 设计原则：
 * 1. 双轨兼容：优先消费VRC，缺失时自动fallback到旧版文本指令提取
 * 2. 旧系统零侵入：CG系统/角色面板/场景系统现有接口不变
 * 3. 观测台独立：不受VRCStateStore影响
 * 
 * 版本：Phase 1
 */
const VRCStateStore = {
    // 当前VRC状态
    state: {
        vrc: null,              // 当前对话的VRC数据
        lastVRC: null,          // 上一次VRC（用于diff）
        fallbackMode: false     // 是否处于fallback模式
    },

    /**
     * 初始化
     */
    init() {
        console.log('[VRCStateStore] 初始化');
        this.state.vrc = null;
        this.state.lastVRC = null;
        this.state.fallbackMode = false;
    },

    /**
     * 接收后端响应，提取VRC
     * 
     * @param {Object} response - 后端 /api/dialogues 响应
     * @param {String} aiRawText - AI原始文本（fallback用）
     * @param {String} characterId - 当前角色ID
     * @param {Object} context - 场景上下文
     */
    ingest(response, aiRawText, characterId, context) {
        // 保存上一次VRC用于diff
        this.state.lastVRC = this.state.vrc ? JSON.parse(JSON.stringify(this.state.vrc)) : null;
        
        if (response && response.vrc) {
            // === 正常路径：消费VRC ===
            this.state.vrc = response.vrc;
            this.state.fallbackMode = false;
            this._applyVRC(response.vrc, characterId, context);
            console.log('[VRCStateStore] VRC已应用:', response.vrc.vrc_version || 'unknown');
        } else {
            // === Fallback路径：回退到旧版文本指令 ===
            this.state.vrc = null;
            this.state.fallbackMode = true;
            this._applyFallback(aiRawText, characterId, context);
            console.log('[VRCStateStore] Fallback模式：使用旧版文本指令');
        }
    },

    /**
     * 应用VRC数据到各子系统
     */
    _applyVRC(vrc, characterId, context) {
        // 1. 场景系统
        this._applyScene(vrc.scene);
        
        // 2. CG系统（角色表情/立绘）
        this._applyCharacters(vrc.characters, characterId, context);
        
        // 3. 对话元数据（台词样式等）
        this._applyDialogueMeta(vrc.dialogue_meta);
        
        // 4. 触发事件（如有）
        if (vrc.event_cg && vrc.event_cg.id) {
            this._applyEventCG(vrc.event_cg);
        }
    },

    /**
     * Fallback：回退到旧版文本指令提取
     */
    _applyFallback(aiRawText, characterId, context) {
        // 调用现有CG系统的文本指令解析
        if (window.CGSystem && typeof window.CGSystem.handleAIResponse === 'function') {
            window.CGSystem.handleAIResponse(aiRawText, characterId, context);
        }
        
        // 解析 [emotion:xxx] 和 [cg_trigger:xxx]
        if (window.CGSystem && typeof window.CGSystem.parseCGTrigger === 'function') {
            const triggers = window.CGSystem.parseCGTrigger(aiRawText);
            console.log('[VRCStateStore] Fallback解析到指令:', triggers.length);
        }
    },

    // === 场景应用 ===
    _applyScene(scene) {
        if (!scene) return;
        
        // 场景CG切换
        if (scene.backdrop_cg) {
            this._setBackgroundCG(scene.backdrop_cg);
        }
        
        // 氛围色调（通过CSS filter应用到背景层）
        if (scene.atmosphere && scene.atmosphere.tint) {
            this._applyTint(scene.atmosphere.tint);
        }
        
        // 粒子效果（预留接口）
        if (scene.atmosphere && scene.atmosphere.particle) {
            this._applyParticle(scene.atmosphere.particle);
        }
        
        // 光照氛围（预留接口）
        if (scene.atmosphere && scene.atmosphere.lighting) {
            this._applyLighting(scene.atmosphere.lighting);
        }
        
        // 天象提示（显示在信息面板）
        if (scene.celestial_hint) {
            this._showCelestialHint(scene.celestial_hint);
        }
    },

    _setBackgroundCG(cgId) {
        // 通过现有场景系统切换背景
        if (typeof window.setBackgroundImage === 'function') {
            // 需要先将cgId解析为URL（查询Gallery V2或场景配置）
            const url = this._resolveCGUrl(cgId);
            if (url) {
                window.setBackgroundImage(url);
            }
        }
    },

    _applyTint(tint) {
        const bgLayer = document.getElementById('background-layer');
        if (!bgLayer || !tint) return;
        
        // 应用CSS filter色调偏移
        const hue = tint.hue || 0;
        const sat = tint.sat || 0;
        const light = tint.light || 0;
        const filter = `hue-rotate(${hue}deg) saturate(${100 + sat}%) brightness(${100 + light}%)`;
        bgLayer.style.filter = filter;
        console.log('[VRCStateStore] 应用色调:', filter);
    },

    _applyParticle(particleType) {
        // Phase 1：预留接口，记录到状态
        console.log('[VRCStateStore] 粒子效果预留:', particleType);
        // Phase 2：实现粒子DOM层
    },

    _applyLighting(lightingType) {
        // Phase 1：预留接口，记录到状态
        console.log('[VRCStateStore] 光照氛围预留:', lightingType);
        // Phase 2：实现光照叠加层
    },

    _showCelestialHint(hint) {
        // 显示在时空信息面板
        const hintEl = document.getElementById('celestial-hint');
        if (hintEl) {
            hintEl.textContent = hint;
            hintEl.style.display = 'block';
        } else {
            // 降级：显示在对话区域上方
            console.log('[VRCStateStore] 天象提示:', hint);
        }
    },

    _resolveCGUrl(cgId) {
        // 从Gallery V2或场景配置解析CG URL
        if (!cgId) return null;
        if (cgId.startsWith('http')) return cgId;

        // 优先查询 Gallery V2 已加载图库
        const worldGallery = window.CGSystem?.state?.worldGallery;
        if (worldGallery && worldGallery.length > 0) {
            const cg = worldGallery.find(item =>
                item._id === cgId || item.id === cgId || item.cgId === cgId
            );
            if (cg && cg.url) return cg.url;
        }

        // 回退：从场景配置查找
        if (window.currentWorld && window.currentWorld.scenes) {
            const scene = window.currentWorld.scenes.find(s => s.backgroundCG === cgId);
            if (scene && scene.backgroundUrl) return scene.backgroundUrl;
        }

        return null;
    },

    // === 角色应用 ===
    _applyCharacters(characters, currentCharacterId, context) {
        if (!characters || characters.length === 0) return;
        
        characters.forEach(char => {
            this._applySingleCharacter(char, currentCharacterId, context);
        });
    },

    _applySingleCharacter(char, currentCharacterId, context) {
        const { id, slot, base_emotion, cg_override, mood_intensity, dialogue_focus } = char;
        
        // 1. 站位调整（建议性）
        this._applySlot(id, slot);
        
        // 2. CG切换（优先cg_override，其次base_emotion）
        if (cg_override) {
            this._applyCGOverride(id, cg_override);
        } else if (base_emotion) {
            this._applyBaseEmotion(id, base_emotion, mood_intensity);
        }
        
        // 3. 对话焦点高亮
        if (dialogue_focus) {
            this._highlightCharacter(id);
        }
    },

    _applySlot(characterId, slot) {
        // 获取角色DOM元素
        const charEl = document.querySelector(`[data-character-id="${characterId}"]`);
        if (!charEl) return;
        
        // 当前DOM为固定三位置，slot为建议性
        // 仅当角色尚未分配到任何位置时，按建议分配
        const currentSlot = charEl.closest('[id^="character-"]')?.id;
        if (!currentSlot && slot !== 'hidden') {
            const targetSlot = document.getElementById(`character-${slot}`);
            if (targetSlot && !targetSlot.querySelector('[data-character-id]')) {
                targetSlot.appendChild(charEl);
                console.log('[VRCStateStore] 角色站位:', characterId, '→', slot);
            }
        }
    },

    _applyCGOverride(characterId, cgOverride) {
        // 调用CG系统按名称查找CG
        if (window.CGSystem && typeof window.CGSystem.findCGByName === 'function') {
            const cg = window.CGSystem.findCGByName(cgOverride);
            if (cg) {
                window.CGSystem.switchCG(characterId, cg);
                console.log('[VRCStateStore] CG覆盖:', characterId, '→', cgOverride);
            } else {
                console.warn('[VRCStateStore] 未找到CG:', cgOverride);
            }
        }
    },

    _applyBaseEmotion(characterId, emotion, intensity) {
        // 调用CG系统切换基础表情
        if (window.CGSystem && typeof window.CGSystem.switchToBaseEmotionCG === 'function') {
            window.CGSystem.switchToBaseEmotionCG(characterId, emotion);
            console.log('[VRCStateStore] 基础表情:', characterId, '→', emotion, '强度:', intensity);
        }
    },

    _highlightCharacter(characterId) {
        // 高亮当前发言角色
        if (typeof window.highlightCharacterSprite === 'function') {
            // 需要通过角色名查找（因为highlightCharacterSprite接收的是角色名）
            const char = window.characters?.find(c => (c._id || c.id) === characterId);
            if (char) {
                window.highlightCharacterSprite(char.name);
            }
        }
    },

    // === 对话元数据应用 ===
    _applyDialogueMeta(meta) {
        if (!meta) return;
        
        // 台词样式（预留）
        if (meta.text_style && meta.text_style !== 'normal') {
            this._applyTextStyle(meta.text_style);
        }
        
        // 角色状态变化（透传commands）
        if (meta.commands) {
            this._applyCommands(meta.commands);
        }
    },

    _applyTextStyle(style) {
        const textEl = document.getElementById('dialogue-text');
        if (!textEl) return;
        
        // 移除旧样式
        textEl.classList.remove('style-whisper', 'style-shout', 'style-tremble');
        
        // 应用新样式
        const styleMap = {
            'whisper': 'style-whisper',
            'shout': 'style-shout',
            'tremble': 'style-tremble'
        };
        
        if (styleMap[style]) {
            textEl.classList.add(styleMap[style]);
        }
    },

    _applyCommands(commands) {
        // 调用现有的 updateCharacterStatsUI
        if (typeof window.updateCharacterStatsUI === 'function') {
            window.updateCharacterStatsUI(commands);
        } else if (typeof updateCharacterStatsUI === 'function') {
            updateCharacterStatsUI(commands);
        }
    },

    // === 事件CG应用（预留）===
    _applyEventCG(eventCG) {
        console.log('[VRCStateStore] 事件CG预留:', eventCG.id);
        // Phase 2：实现全屏CG覆盖层
    },

    /**
     * 获取当前VRC状态（供调试面板使用）
     */
    getState() {
        return { ...this.state };
    },

    /**
     * 重置状态
     */
    reset() {
        this.state.vrc = null;
        this.state.lastVRC = null;
        this.state.fallbackMode = false;
    }
};

// 暴露到全局
window.VRCStateStore = VRCStateStore;
