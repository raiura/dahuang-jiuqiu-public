/**
 * Settings Character Module
 * 负责角色管理、编辑、导入导出等功能
 */

// ==================== 角色管理核心函数 ====================

function renderCharacterList() {
    const container = document.getElementById('originalCharacterList');
    if (!container) {
        console.error('[Character] Container not found: originalCharacterList');
        return;
    }
    
    // 使用 window.characters 确保数据同步
    const displayCharacters = window.characters || characters || [];
    
    if (!displayCharacters || displayCharacters.length === 0) {
        container.innerHTML = '<p style="color: var(--text-secondary); text-align: center; padding: 40px;">暂无角色，点击"新建角色"添加</p>';
        return;
    }
    
    // 使用 world-guide.html 风格的角色卡片设计 (支持V2格式)
    container.innerHTML = displayCharacters.map((char, index) => {
        const charId = char._id || char.id || index;
        
        // V3 格式（V1 数据已全部丢弃）
        // ★2026-12-17 UI：展示完整角色 CG；visual.avatar 若是 .th.png 缩略图，改取高清 calm CG。
        const avatar = (window.DHCharacterDisplayImage?.resolveCharacterCardImage?.(char)) || char.visual?.avatar || '';
        const color = char.visual?.color || '#8a6d3b';
        const traits = char.activation?.keys || [];
        const personality = char.core?.personality || '';
        const scenario = char.core?.scenario || '';
        const description = char.core?.description || '';
        
        // 判断是否为V2角色（显示标识）
        const isV2 = char.core && char.visual;
        const v2Badge = isV2 ? `<span style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 2px 8px; border-radius: 4px; font-size: 11px; margin-left: 8px;">V2</span>` : '';

        // TD-FACTION-P2-2：势力徽标（entity 名称解析 → legacy 字符串回退 → 散修显式；首领带 👑）
        const _fcName = (char.factionId && window.FactionUI?.nameOf(char.factionId))
            || (() => { const lg = char.core?.worldConnection?.faction; return (lg && lg !== '无' && lg !== '散修') ? lg : ''; })();
        const fcBadge = char.factionRole === 'leader'
            ? `<span style="background:rgba(255,193,7,0.15);color:#ffc107;padding:2px 8px;border-radius:4px;font-size:11px;margin-left:6px;">👑 ${_fcName || '首领'}</span>`
            : `<span style="background:rgba(136,136,136,0.12);color:#aaa;padding:2px 8px;border-radius:4px;font-size:11px;margin-left:6px;">${_fcName || '散修'}</span>`;
        
        return `
        <div class="character-showcase-card" style="--char-color: ${color}" data-id="${charId}">
            <div class="character-showcase-image">
                ${avatar ? 
                    `<img src="${avatar}" alt="${char.name}" onerror="this.parentElement.innerHTML='<div class=&quot;character-showcase-placeholder&quot;>${char.name.charAt(0)}</div>'">` : 
                    `<div class="character-showcase-placeholder">${(char.name || '?').charAt(0)}</div>`
                }
            </div>
            <div class="character-showcase-info">
                <div class="character-showcase-header">
                    <div>
                        <div class="character-showcase-name">${char.name || '未命名'}${v2Badge}${fcBadge}</div>
                        <div class="character-showcase-title">${scenario.substring(0, 20) || '修仙者'}${scenario.length > 20 ? '...' : ''}</div>
                    </div>
                    <span class="character-showcase-type" style="background: ${color}">
                        ${personality ? personality.split(/[，,、]/)[0] : '角色'}
                    </span>
                </div>
                <div class="character-showcase-desc">${description.substring(0, 60) || personality.substring(0, 60) || ''}${(description.length > 60 || personality.length > 60) ? '...' : ''}</div>
                <div class="character-showcase-traits">
                    ${traits.slice(0, 4).map(t => `<span class="trait-tag">${t}</span>`).join('')}
                </div>
                <div class="character-showcase-actions admin-only">
                    <button class="btn btn-sm btn-secondary" data-character-action="edit" data-character-id="${charId}">编辑</button>
                    <button class="btn btn-sm btn-danger" data-character-action="delete" data-character-id="${charId}">删除</button>
                </div>
            </div>
        </div>
    `}).join('');
    
    // 初始化角色选择器（用于图库V2）
    if (typeof initCharacterSelector === 'function') {
        initCharacterSelector();
    }

    // TD-FACTION-P2-2：势力名为异步解析——首载后重渲一次补上徽标
    if (window.FactionUI && !window.FactionUI.list().length) {
        window.FactionUI.ensureLoaded().then(() => {
            if (window.FactionUI.list().length && !renderCharacterList.__fcRe) {
                renderCharacterList.__fcRe = true;
                renderCharacterList();
                renderCharacterList.__fcRe = false;
            }
        });
    }
}

// 基础openCharacterModal函数，会被V2编辑器覆盖
function openCharacterModal(id = null) {
    console.log('[Settings] Base openCharacterModal called, waiting for V2 override...');
    editingCharacterId = id;
    
    const overlay = document.getElementById('characterModalOverlay');
    if (overlay) {
        overlay.style.display = 'flex';
        overlay.classList.add('show');
    }
}

function closeCharacterModal() {
    const overlay = document.getElementById('characterModalOverlay');
    if (overlay) {
        overlay.classList.remove('show');
        setTimeout(() => {
            overlay.style.display = 'none';
        }, 300);
    }
}

async function deleteCharacter(id) {
    if (!confirm('确定要删除这个角色吗？')) return;
    
    // 从前端数组删除
    characters = characters.filter((c, i) => (c._id || i.toString()) !== id);
    window.characters = characters; // 同步到 window.characters
    renderCharacterList();
    
    // 保存到 localStorage
    if (gameId) {
        localStorage.setItem(STORAGE_KEYS.CHARACTERS(gameId), JSON.stringify(characters));
        
        // 记录已删除的角色ID
        const deletedIdsKey = `deleted_characters_${gameId}`;
        const deletedIds = JSON.parse(localStorage.getItem(deletedIdsKey) || '[]');
        if (!deletedIds.includes(id)) {
            deletedIds.push(id);
            localStorage.setItem(deletedIdsKey, JSON.stringify(deletedIds));
            console.log('[Settings] Added to deleted IDs list:', id);
        }
    }
    
    // 尝试同步到后端（包括临时ID）
    if (gameId && id) {
        try {
            await window.API.delete(`/characters/${id}`);
            console.log('[Settings] Character deleted from backend:', id);
            // 如果后端删除成功，从已删除列表中移除
            const deletedIdsKey = `deleted_characters_${gameId}`;
            const deletedIds = JSON.parse(localStorage.getItem(deletedIdsKey) || '[]');
            const updatedDeletedIds = deletedIds.filter(deletedId => deletedId !== id);
            localStorage.setItem(deletedIdsKey, JSON.stringify(updatedDeletedIds));
        } catch (err) {
            if (err.statusCode === 404 || err.statusCode === 503) {
                console.warn('[Settings] Backend not available, character deleted locally only');
            } else {
                console.warn('[Settings] Failed to delete from backend:', err);
            }
        }
    }
    
    showToast('角色已删除');
}

async function saveCharacter() {
    // 防御性守卫：若 V2 角色编辑器已加载，应使用 V2 的 saveCharacter，避免旧逻辑清空 emotionCGs 等字段
    if (window._v2EditorLoaded || window.CharacterEditor) {
        console.warn('[Settings] V2 editor is active, legacy saveCharacter should not be called. Delegating to V2 saveCharacter if available.');
        if (typeof window.saveCharacter === 'function' && window.saveCharacter !== saveCharacter) {
            return window.saveCharacter();
        }
        showToast('角色编辑器加载异常，请刷新页面重试', 'error');
        return;
    }

    // 收集所有字段
    const name = document.getElementById('charName')?.value.trim() || '';
    const color = document.getElementById('charColor')?.value.trim() || '#8a6d3b';
    const avatar = document.getElementById('charAvatar')?.value.trim() || '';
    const imageFit = document.getElementById('charImageFit')?.value || 'cover';
    const keysText = document.getElementById('charKeys')?.value.trim() || '';
    const priority = parseInt(document.getElementById('charPriority')?.value) || 100;
    const favor = parseInt(document.getElementById('charFavor')?.value) || 50;
    const trust = parseInt(document.getElementById('charTrust')?.value) || 50;
    const mood = document.getElementById('charMood')?.value || '平静';
    const appearance = document.getElementById('charAppearance')?.value.trim() || '';
    const personality = document.getElementById('charPersonality')?.value.trim() || '';
    const background = document.getElementById('charBackground')?.value.trim() || '';
    const physique = document.getElementById('charPhysique')?.value.trim() || '';
    const special = document.getElementById('charSpecial')?.value.trim() || '';
    
    if (!name) { showToast('请输入角色名称', 'error'); return; }
    
    // 解析关键词
    const keys = keysText.split(/[,，]/).map(k => k.trim()).filter(Boolean);
    
    // 构建V2格式角色对象
    const char = {
        name,
        visual: {
            avatar: avatar,
            cover: '',
            color: color,
            emotionCGs: {}
        },
        core: {
            description: [appearance, physique, special].filter(Boolean).join('\n\n'),
            personality: personality,
            scenario: background,
            firstMessage: '',
            worldConnection: { faction: '', location: '' }
        },
        activation: {
            keys: keys,
            priority: priority,
            enabled: true
        },
        examples: {
            style: '',
            dialogues: []
        },
        lorebook: {
            entries: [],
            linkMode: 'MANUAL',
            linkedEntryIds: []
        },
        injection: {
            characterNote: {
                content: '',
                depth: 0,
                frequency: 1,
                role: 'system'
            },
            postHistory: {
                content: '',
                enabled: false
            }
        },
        relationship: {
            favor: favor,
            trust: trust,
            mood: mood
        },
        meta: {
            description: '',
            tags: [],
            creator: '',
            version: '2.0.0',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        },
        gameId: gameId || null,
        _id: editingCharacterId || 'char_' + Date.now(),
        // 向后兼容字段
        _legacy: {
            appearance: appearance,
            personality: personality,
            physique: physique,
            background: background,
            special: special,
            prompt: buildCharacterPrompt({ name, appearance, personality, background, physique, special }),
            image: avatar,
            imageFit: imageFit,
            color: color,
            keys: keys,
            priority: priority,
            enabled: true
        }
    };
    
    if (editingCharacterId) {
        const idx = characters.findIndex(c => c._id === editingCharacterId || c.id === editingCharacterId);
        if (idx >= 0) {
            // 保留原有统计字段
            if (characters[idx].stats) {
                char.stats = characters[idx].stats;
            }
            characters[idx] = char;
        }
    } else {
        characters.push(char);
    }
    
    // 同步到 window.characters 确保全局可访问
    window.characters = characters;
    
    // 保存到localStorage
    if (gameId) {
        localStorage.setItem(STORAGE_KEYS.CHARACTERS(gameId), JSON.stringify(characters));
        
        // 同步到后端
        try {
            await saveCharactersToBackend(gameId, characters);
            console.log('[Settings] Character saved to backend:', char.name);
        } catch (err) {
            console.warn('[Settings] Failed to save character to backend:', err);
            // 后端保存失败不影响前端保存
        }
    }
    
    closeCharacterModal();
    renderCharacterList();
    showToast('角色已保存', 'success');
}

/**
 * 构建角色提示词
 */
function buildCharacterPrompt(data) {
    const parts = [];
    parts.push(`【角色名称】${data.name}`);
    
    if (data.appearance) {
        parts.push(`\n【外貌特征】${data.appearance}`);
    }
    if (data.personality) {
        parts.push(`\n【性格特点】${data.personality}`);
    }
    if (data.background) {
        parts.push(`\n【身世背景】${data.background}`);
    }
    if (data.physique) {
        parts.push(`\n【体质/修为】${data.physique}`);
    }
    if (data.special) {
        parts.push(`\n【特殊能力/秘密】${data.special}`);
    }
    
    return parts.join('\n');
}

/**
 * 生成角色提示词预览
 */
function generateCharacterPromptPreview() {
    const data = {
        name: document.getElementById('charName')?.value.trim() || '未命名',
        appearance: document.getElementById('charAppearance')?.value.trim() || '',
        personality: document.getElementById('charPersonality')?.value.trim() || '',
        background: document.getElementById('charBackground')?.value.trim() || '',
        physique: document.getElementById('charPhysique')?.value.trim() || '',
        special: document.getElementById('charSpecial')?.value.trim() || ''
    };
    
    const preview = buildCharacterPrompt(data);
    const previewEl = document.getElementById('charPromptPreview');
    if (previewEl) {
        previewEl.textContent = preview || '请填写角色信息生成预览...';
    }
}

function updateFavorLevel(value) {
    const favorValue = document.getElementById('favorValue');
    const favorBadge = document.getElementById('favorLevelBadge');
    if (favorValue) favorValue.textContent = value;
    
    if (favorBadge) {
        let level, color, emoji;
        if (value >= 80) { level = '热恋'; color = '#ff1744'; emoji = '💖'; }
        else if (value >= 60) { level = '友好'; color = '#ff6b9d'; emoji = '💕'; }
        else if (value >= 40) { level = '中立'; color = '#ffb347'; emoji = '💛'; }
        else if (value >= 20) { level = '冷淡'; color = '#9e9e9e'; emoji = '💚'; }
        else { level = '敌对'; color = '#616161'; emoji = '💀'; }
        
        favorBadge.textContent = emoji + ' ' + level;
        favorBadge.style.background = color;
    }
}

/**
 * 更新信任度等级显示
 */
function updateTrustLevel(value) {
    const trustValue = document.getElementById('trustValue');
    const trustBadge = document.getElementById('trustLevelBadge');
    if (trustValue) trustValue.textContent = value;
    
    if (trustBadge) {
        let level, color;
        if (value >= 80) { level = '托付'; color = '#e91e63'; }
        else if (value >= 60) { level = '信任'; color = '#9c27b0'; }
        else if (value >= 40) { level = '观察'; color = '#ff9800'; }
        else if (value >= 20) { level = '警惕'; color = '#795548'; }
        else { level = '防备'; color = '#ff5722'; }
        
        trustBadge.textContent = level;
        trustBadge.style.background = color;
    }
}

/**
 * 初始化角色编辑器事件
 */
function initCharacterEditorEvents() {
    // 颜色选择器联动
    const colorPicker = document.getElementById('charColorPicker');
    const colorInput = document.getElementById('charColor');
    
    if (colorPicker && colorInput) {
        colorPicker.addEventListener('input', (e) => {
            colorInput.value = e.target.value;
        });
        colorInput.addEventListener('input', (e) => {
            colorPicker.value = e.target.value;
        });
    }
    
    // 头像预览
    const avatarInput = document.getElementById('charAvatar');
    if (avatarInput) {
        avatarInput.addEventListener('input', (e) => {
            const previewEl = document.getElementById('charAvatarPreview');
            const imgEl = previewEl?.querySelector('img');
            if (previewEl && imgEl) {
                if (e.target.value) {
                    imgEl.src = e.target.value;
                    previewEl.style.display = 'block';
                } else {
                    previewEl.style.display = 'none';
                }
            }
        });
    }
    
    // 初始化好感度/信任度显示
    const favorInput = document.getElementById('charFavor');
    const trustInput = document.getElementById('charTrust');
    if (favorInput) updateFavorLevel(favorInput.value);
    if (trustInput) updateTrustLevel(trustInput.value);
}

// ==================== 角色编辑补充函数 ====================

function editCharacter(id) {
    // 确保 characters 数据同步到全局
    window.characters = characters;
    
    const char = characters.find((c, idx) => (c._id || c.id || String(idx)) === id);
    if (!char) {
        showToast('角色不存在', 'error');
        return;
    }
    
    console.log('[Settings] Editing character:', char.name, 'ID:', id, 'Total:', characters.length);

    // 同步到右侧属性面板
    if (window.settingsRightPanel && typeof window.settingsRightPanel.selectObject === 'function') {
        window.settingsRightPanel.selectObject({
            type: 'character',
            title: char.name || '未命名角色',
            icon: '👤',
            data: char
        });
    }

    // 使用V2编辑器打开（优先使用容器渲染 API）
    if (window.CharacterEditor && typeof window.CharacterEditor.open === 'function') {
        window.CharacterEditor.open({ characterId: id });
    } else {
        openCharacterModal(id);
    }
}

// ==================== 角色导入/导出/重置函数 ====================

let _pendingImportChars = null;

function exportCharactersOnly() {
    // 构建纯 V2 格式数据
    const v2Characters = characters.map(char => ({
        _id: char._id || char.id,
        name: char.name || '未命名角色',
        visual: {
            avatar: char.visual?.avatar || '',
            cover: char.visual?.cover || '',
            color: char.visual?.color || '#8a6d3b',
            emotionCGs: char.visual?.emotionCGs || {}
        },
        core: {
            description: char.core?.description || '',
            personality: char.core?.personality || '',
            scenario: char.core?.scenario || '',
            firstMessage: char.core?.firstMessage || '',
            worldConnection: {
                faction: char.core?.worldConnection?.faction || '',
                location: char.core?.worldConnection?.location || ''
            }
        },
        activation: {
            keys: char.activation?.keys || [],
            priority: char.activation?.priority ?? 100,
            enabled: char.activation?.enabled ?? true
        },
        examples: {
            style: char.examples?.style || '',
            dialogues: char.examples?.dialogues || []
        },
        lorebook: {
            entries: char.lorebook?.entries || [],
            linkMode: char.lorebook?.linkMode || 'MANUAL',
            linkedEntryIds: char.lorebook?.linkedEntryIds || []
        },
        injection: {
            characterNote: {
                content: char.injection?.characterNote?.content || '',
                depth: char.injection?.characterNote?.depth ?? 0,
                frequency: char.injection?.characterNote?.frequency ?? 1,
                role: char.injection?.characterNote?.role || 'system'
            },
            postHistory: {
                content: char.injection?.postHistory?.content || '',
                enabled: char.injection?.postHistory?.enabled ?? false
            }
        },
        relationship: {
            favor: char.relationship?.favor ?? 50,
            trust: char.relationship?.trust ?? 50,
            // P1-2026-0714-MOOD-DUAL-WRITE：顶层 char.mood 为权威路径
            mood: char.mood || char.relationship?.mood || '平静'
        },
        meta: {
            description: char.meta?.description || '',
            tags: char.meta?.tags || [],
            creator: char.meta?.creator || '',
            version: '2.0.0',
            createdAt: char.meta?.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString()
        },
        gameId: char.gameId || gameId || null
    }));
    
    const data = {
        characters: v2Characters,
        exportTime: new Date().toISOString(),
        format: 'CharacterCardV2',
        version: '2.0.0'
    };
    
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `characters-export-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${v2Characters.length} 个角色`);
}

function importCharactersBatch() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        
        try {
            const text = await file.text();
            const data = JSON.parse(text);
            
            console.log('[Import] File loaded:', file.name);
            console.log('[Import] Data keys:', Object.keys(data));
            console.log('[Import] Characters count:', data.characters?.length);
            
            if (!data.characters || !Array.isArray(data.characters)) {
                showToast('文件格式不正确，缺少 characters 数组', 'error');
                return;
            }
            
            // 同时保存到 _pendingImportChars 确保数据可用
            _pendingImportChars = data.characters;
            
            console.log('[Import] About to show modal, _pendingImportChars:', _pendingImportChars?.length);
            
            // 显示导入选项弹窗
            showImportOptionsModal(data.characters);
            
            console.log('[Import] Modal function called');
        } catch (err) {
            console.error('[Import] Error:', err);
            showToast('导入失败: ' + err.message, 'error');
        }
    };
    input.click();
}

function showImportOptionsModal(importedChars) {
    console.log('[Import] showImportOptionsModal called with', importedChars?.length, 'chars');
    
    // 保存到全局变量，避免通过HTML传递
    _pendingImportChars = importedChars;
    
    // 统计信息
    const newChars = importedChars.filter(ic => !characters.some(c => c.name === ic.name));
    const existingChars = importedChars.filter(ic => characters.some(c => c.name === ic.name));
    
    const modal = document.createElement('div');
    modal.className = 'modal-overlay show';
    modal.style.display = 'flex';
    modal.id = 'importOptionsModal';
    modal.innerHTML = `
        <div class="modal" style="max-width: 500px;">
            <div class="modal-header">
                <h3 class="modal-title">📥 导入选项</h3>
                <button class="modal-close" id="importModalClose">&times;</button>
            </div>
            <div class="modal-body">
                <div style="margin-bottom: 20px;">
                    <p>检测到 <strong>${importedChars.length}</strong> 个角色：</p>
                    <ul style="margin: 10px 0; padding-left: 20px; color: var(--text-secondary);">
                        <li>新增角色: <strong style="color: #4ade80;">${newChars.length}</strong></li>
                        <li>同名角色: <strong style="color: #fbbf24;">${existingChars.length}</strong></li>
                    </ul>
                </div>
                <div style="display: flex; flex-direction: column; gap: 10px;" id="importButtons">
                    <button class="btn btn-primary" data-mode="replace">
                        🔄 完全替换
                        <small style="display: block; font-weight: normal; opacity: 0.8;">删除现有角色，使用导入的角色</small>
                    </button>
                    <button class="btn btn-secondary" data-mode="merge">
                        🔀 智能合并
                        <small style="display: block; font-weight: normal; opacity: 0.8;">同名角色更新，其他角色追加</small>
                    </button>
                    <button class="btn btn-secondary" data-mode="append">
                        ➕ 仅追加新角色
                        <small style="display: block; font-weight: normal; opacity: 0.8;">只导入不存在的角色</small>
                    </button>
                    <button class="btn" id="importModalCancel">取消</button>
                </div>
                <div style="margin-top: 15px; padding-top: 15px; border-top: 1px solid rgba(138, 109, 59, 0.2);">
                    <button class="btn btn-warning" id="importDirectReplace" style="width: 100%;">
                        ⚡ 强制直接替换
                        <small style="display: block; font-weight: normal; opacity: 0.8;">如果上方按钮无效，点此强制替换</small>
                    </button>
                </div>
            </div>
        </div>
    `;
    
    // 绑定事件
    modal.querySelector('#importModalClose').onclick = () => {
        modal.remove();
        _pendingImportChars = null;
    };
    
    modal.querySelector('#importModalCancel').onclick = () => {
        modal.remove();
        _pendingImportChars = null;
    };
    
    modal.querySelectorAll('#importButtons button[data-mode]').forEach(btn => {
        btn.onclick = () => {
            const mode = btn.dataset.mode;
            confirmImportCharacters(mode);
        };
    });
    
    // 强制直接替换按钮
    const directBtn = modal.querySelector('#importDirectReplace');
    if (directBtn) {
        directBtn.onclick = () => {
            const chars = _pendingImportChars;
            modal.remove();
            importCharactersDirectReplace(chars);
        };
    }
    
    // 点击遮罩关闭
    modal.addEventListener('click', (e) => {
        if (e.target === modal) {
            modal.remove();
            _pendingImportChars = null;
        }
    });
    
    document.body.appendChild(modal);
    console.log('[Import] Modal appended to body, display:', modal.style.display);
}

function confirmImportCharacters(mode) {
    console.log('[Import] Button clicked, mode:', mode);
    
    // 关闭弹窗
    const modal = document.querySelector('#importOptionsModal');
    if (modal) modal.remove();
    
    // 从全局变量获取导入的角色
    const importedChars = _pendingImportChars;
    
    console.log('[Import] Mode:', mode, 'Imported chars:', importedChars?.length);
    console.log('[Import] Current characters before:', characters?.length);
    
    if (!importedChars || !Array.isArray(importedChars)) {
        showToast('导入数据无效', 'error');
        console.error('[Import] Invalid data:', importedChars);
        _pendingImportChars = null;
        return;
    }
    
    // 验证并处理导入的角色数据（纯V2格式）
    console.log('[Import] Processing', importedChars.length, 'imported characters');
    const processedChars = importedChars.map((char, idx) => {
        // 调试：记录原始 _id
        console.log(`[Import] Character ${idx}: name=${char.name}, _id=${char._id || char.id || 'NONE'}`);
        
        // 纯V2格式：直接使用导入的数据，确保必要字段存在
        return {
            _id: char._id || char.id,
            name: char.name || '未命名角色',
            visual: char.visual || { avatar: '', cover: '', color: '#8a6d3b', emotionCGs: {} },
            core: char.core || { description: '', personality: '', scenario: '', firstMessage: '', worldConnection: { faction: '', location: '' } },
            activation: char.activation || { keys: [], priority: 100, enabled: true },
            examples: char.examples || { style: '', dialogues: [] },
            lorebook: char.lorebook || { entries: [], linkMode: 'MANUAL', linkedEntryIds: [] },
            injection: char.injection || { characterNote: { content: '', depth: 0, frequency: 1, role: 'system' }, postHistory: { content: '', enabled: false } },
            relationship: char.relationship || { favor: 50, trust: 50, mood: '平静' },
            meta: {
                description: char.meta?.description || '',
                tags: char.meta?.tags || [],
                creator: char.meta?.creator || '',
                version: '2.0.0',
                createdAt: char.meta?.createdAt || new Date().toISOString(),
                updatedAt: new Date().toISOString()
            },
            gameId: char.gameId || gameId || null
        };
    });
    
    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    
    switch (mode) {
        case 'replace':
            // 完全替换
            characters = JSON.parse(JSON.stringify(processedChars));
            importedCount = processedChars.length;
            break;
            
        case 'merge':
            // 智能合并：同名更新，其他追加
            processedChars.forEach(importedChar => {
                const existingIndex = characters.findIndex(c => c.name === importedChar.name);
                if (existingIndex >= 0) {
                    // 更新现有角色
                    characters[existingIndex] = { ...importedChar };
                    updatedCount++;
                } else {
                    // 添加新角色
                    characters.push({ ...importedChar });
                    importedCount++;
                }
            });
            break;
            
        case 'append':
            // 仅追加不存在的角色
            processedChars.forEach(importedChar => {
                const exists = characters.some(c => c.name === importedChar.name);
                if (!exists) {
                    characters.push({ ...importedChar });
                    importedCount++;
                } else {
                    skippedCount++;
                }
            });
            break;
    }
    
    console.log('[Import] Result - imported:', importedCount, 'updated:', updatedCount, 'skipped:', skippedCount);
    console.log('[Import] Total characters now:', characters.length);
    
    // 调试：确认 characters 数组中的 _id
    console.log('[Import] Final characters array _ids:');
    characters.forEach((char, idx) => {
        console.log(`  [Import] Character ${idx}: name=${char.name}, _id=${char._id || char.id || 'NONE'}`);
    });
    
    renderCharacterList();
    
    // 保存到 localStorage（关键！确保刷新后数据不丢失）
    if (gameId) {
        localStorage.setItem(STORAGE_KEYS.CHARACTERS(gameId), JSON.stringify(characters));
        console.log('[Settings] Characters saved to localStorage after import:', characters.length);
    }
    
    // 显示结果
    let message = '';
    if (importedCount > 0) message += `导入 ${importedCount} 个`;
    if (updatedCount > 0) message += (message ? '，' : '') + `更新 ${updatedCount} 个`;
    if (skippedCount > 0) message += (message ? '，' : '') + `跳过 ${skippedCount} 个`;
    
    showToast(message || '导入完成', 'success');
    
    // 自动保存到后端
    if (gameId && characters.length > 0) {
        saveCharactersToBackend(gameId, characters).catch(err => {
            console.warn('[Settings] Auto-save after import failed:', err);
        });
    }
    
    // 清空临时数据
    _pendingImportChars = null;
}

// 直接替换角色（用于测试）
function importCharactersDirectReplace(importedChars) {
    console.log('[Import Direct] Replacing with', importedChars?.length, 'characters');
    
    if (!importedChars || !Array.isArray(importedChars)) {
        showToast('无效的角色数据', 'error');
        return;
    }
    
    // 构建纯V2格式数据
    const processedChars = importedChars.map(char => ({
        _id: char._id || char.id,
        name: char.name || '未命名角色',
        visual: char.visual || { avatar: '', cover: '', color: '#8a6d3b', emotionCGs: {} },
        core: char.core || { description: '', personality: '', scenario: '', firstMessage: '', worldConnection: { faction: '', location: '' } },
        activation: char.activation || { keys: [], priority: 100, enabled: true },
        examples: char.examples || { style: '', dialogues: [] },
        lorebook: char.lorebook || { entries: [], linkMode: 'MANUAL', linkedEntryIds: [] },
        injection: char.injection || { characterNote: { content: '', depth: 0, frequency: 1, role: 'system' }, postHistory: { content: '', enabled: false } },
        relationship: char.relationship || { favor: 50, trust: 50, mood: '平静' },
        meta: {
            description: char.meta?.description || '',
            tags: char.meta?.tags || [],
            creator: char.meta?.creator || '',
            version: '2.0.0',
            createdAt: char.meta?.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString()
        },
        gameId: char.gameId || gameId || null
    }));
    
    // 直接替换
    characters = JSON.parse(JSON.stringify(processedChars));
    
    // 保存到 localStorage
    if (gameId) {
        localStorage.setItem(STORAGE_KEYS.CHARACTERS(gameId), JSON.stringify(characters));
        console.log('[Settings] Characters saved to localStorage after direct import:', characters.length);
    }
    
    // 渲染
    renderCharacterList();
    
    showToast(`已替换为 ${characters.length} 个角色`, 'success');
    
    // 自动保存到后端
    if (gameId && characters.length > 0) {
        saveCharactersToBackend(gameId, characters).catch(err => {
            console.warn('[Settings] Auto-save after direct import failed:', err);
        });
    }
    
    console.log('[Import Direct] Done, now have', characters.length, 'characters');
}

function resetCharacters() {
    if (!confirm('确定要重置所有角色吗？这将恢复到默认角色。')) return;

    const now = new Date().toISOString();
    const createDefaultChar = (name, color) => ({
        _id: 'char_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        name: name,
        visual: { avatar: '', cover: '', color: color, emotionCGs: {} },
        core: { description: '', personality: '', scenario: '', firstMessage: '', worldConnection: { faction: '', location: '' } },
        activation: { keys: [], priority: 100, enabled: true },
        examples: { style: '', dialogues: [] },
        lorebook: { entries: [], linkMode: 'MANUAL', linkedEntryIds: [] },
        injection: {
            characterNote: { content: '', depth: 0, frequency: 1, role: 'system' },
            postHistory: { content: '', enabled: false }
        },
        relationship: { favor: 50, trust: 50, mood: '平静' },
        meta: { description: '', tags: [], creator: '', version: '2.0.0', createdAt: now, updatedAt: now },
        gameId: gameId || null,
        color: color,
        image: '',
        imageFit: 'cover',
        enabled: true,
        favor: 50,
        trust: 50,
        mood: '平静',
        prompt: `【角色名称】${name}`
    });

    characters = [
        createDefaultChar('向导', '#FF69B4'),
        createDefaultChar('伙伴', '#87CEFA')
    ];
    window.characters = characters;
    if (gameId) {
        localStorage.setItem(STORAGE_KEYS.CHARACTERS(gameId), JSON.stringify(characters));
    }
    renderCharacterList();
    showToast('角色已重置');
}

function fixCharacterImages(event) {
    if (event) event.preventDefault();
    showToast('正在检查图片地址...');

    let fixed = 0;
    characters.forEach(char => {
        const image = char.visual?.avatar || char.image || '';
        if (image && !image.startsWith('http')) {
            // 仅对以 /public/ 或 ./ 开头的相对路径补全为绝对路径
            let fixedUrl = image;
            if (image.startsWith('/')) {
                fixedUrl = window.location.origin + image;
            } else if (image.startsWith('./')) {
                fixedUrl = window.location.origin + image.slice(1);
            }
            if (fixedUrl !== image) {
                if (char.visual) char.visual.avatar = fixedUrl;
                char.image = fixedUrl;
                fixed++;
            }
        }
    });

    if (fixed > 0 && gameId) {
        localStorage.setItem(STORAGE_KEYS.CHARACTERS(gameId), JSON.stringify(characters));
    }

    showToast(`检查了 ${characters.length} 个角色，修复了 ${fixed} 个`, fixed > 0 ? 'success' : 'info');
}

// ==================== 动态角色卡片事件委托 ====================
function bindCharacterListDelegation() {
    if (typeof document === 'undefined') return;
    
    const container = document.getElementById('originalCharacterList');
    if (!container) return;
    
    container.addEventListener('click', (e) => {
        const actionBtn = e.target.closest('[data-character-action]');
        const card = e.target.closest('.character-showcase-card[data-id]');

        if (!actionBtn && card) {
            const charId = card.dataset.id;
            const char = (window.characters || characters || []).find((c, idx) => (c._id || c.id || String(idx)) === charId);
            if (char && window.settingsRightPanel && typeof window.settingsRightPanel.selectObject === 'function') {
                window.settingsRightPanel.selectObject({
                    type: 'character',
                    title: char.name || '角色',
                    icon: '👤',
                    data: char
                }, 'character');
            }
            return;
        }

        if (!actionBtn) return;

        const action = actionBtn.dataset.characterAction;
        const charId = actionBtn.dataset.characterId;

        if (action === 'edit' && typeof editCharacter === 'function') {
            editCharacter(charId);
        } else if (action === 'delete' && typeof deleteCharacter === 'function') {
            deleteCharacter(charId);
        }
    });
}

// ==================== 静态操作按钮绑定 ====================
function bindCharacterActionButtons() {
    if (typeof document === 'undefined') return;
    
    document.body.addEventListener('click', (e) => {
        const exportBtn = e.target.closest('[data-action="exportCharactersOnly"]');
        if (exportBtn && typeof exportCharactersOnly === 'function') {
            exportCharactersOnly();
            return;
        }
        
        const importBtn = e.target.closest('[data-action="importCharactersBatch"]');
        if (importBtn && typeof importCharactersBatch === 'function') {
            importCharactersBatch();
            return;
        }
        
        const resetBtn = e.target.closest('[data-action="resetCharacters"]');
        if (resetBtn && typeof resetCharacters === 'function') {
            resetCharacters();
            return;
        }
        
        const fixImagesBtn = e.target.closest('[data-action="fixCharacterImages"]');
        if (fixImagesBtn && typeof fixCharacterImages === 'function') {
            fixCharacterImages(e);
            return;
        }
    });
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            bindCharacterActionButtons();
            bindCharacterListDelegation();
        });
    } else {
        bindCharacterActionButtons();
        bindCharacterListDelegation();
    }
}

// ==================== 导出到全局 ====================
if (typeof window !== 'undefined') {
    window.renderCharacterList = renderCharacterList;
    window.openCharacterModal = openCharacterModal;
    window.closeCharacterModal = closeCharacterModal;
    window.saveCharacter = saveCharacter;
    window.editCharacter = editCharacter;
    window.deleteCharacter = deleteCharacter;
    window.updateFavorLevel = updateFavorLevel;
    window.updateTrustLevel = updateTrustLevel;
    window.initCharacterEditorEvents = initCharacterEditorEvents;
    window.generateCharacterPromptPreview = generateCharacterPromptPreview;
    window.exportCharactersOnly = exportCharactersOnly;
    window.importCharactersBatch = importCharactersBatch;
    window.showImportOptionsModal = showImportOptionsModal;
    window.confirmImportCharacters = confirmImportCharacters;
    window.importCharactersDirectReplace = importCharactersDirectReplace;
    window.resetCharacters = resetCharacters;
    window.fixCharacterImages = fixCharacterImages;
}
