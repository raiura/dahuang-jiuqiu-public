/**
 * 游戏 API 模块
 * 封装所有后端 API 调用
 */

// 加载世界配置
async function loadWorldConfig() {
    const slug = getWorldSlugFromUrl();
    
    if (!slug) {
        console.log('使用默认世界配置');
        return null;
    }
    
    try {
        const response = await fetch(`${API_BASE}/games/${slug}`, {
            headers: getAuthHeaders()
        });
        const data = await response.json();
        
        if (data.success) {
            currentWorld = data.data;
            window.currentWorld = currentWorld; // 导出到全局
            console.log('加载世界:', currentWorld.title);
            
            if (typeof applyWorldConfig === 'function') {
                applyWorldConfig(currentWorld);
            }
            return currentWorld;
        } else {
            console.warn('世界加载失败:', data.message);
            return null;
        }
    } catch (error) {
        console.error('加载世界配置失败:', error);
        return null;
    }
}

// 加载游戏列表
async function loadGameList() {
    try {
        const response = await fetch(`${API_BASE}/games`, {
            headers: getAuthHeaders()
        });
        
        const data = await response.json();
        const container = document.getElementById('game-list-container');
        if (!container) return;
        
        if (data.success && data.data && data.data.length > 0) {
            const currentSlug = getWorldSlugFromUrl();
            
            container.innerHTML = data.data.map(game => {
                const isCurrent = game.slug === currentSlug;
                const cover = game.cover || 'data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%27100%27 height=%27100%27%3E%3Crect fill=%27%23333%27 width=%27100%27 height=%27100%27/%3E%3Ctext x=%2750%25%27 y=%2750%25%27 fill=%27%23666%27 font-size=%2730%27 text-anchor=%27middle%27%3E%3F%3C/text%3E%3C/svg%3E';
                
                return `
                    <div style="display: flex; align-items: center; gap: 15px; padding: 15px; background: ${isCurrent ? 'rgba(138, 109, 59, 0.3)' : 'rgba(255,255,255,0.05)'}; border: 1px solid ${isCurrent ? '#8a6d3b' : 'rgba(255,255,255,0.1)'}; border-radius: 12px; cursor: pointer; transition: all 0.3s;" 
                         onclick="switchToGame('${game.slug}')"
                         onmouseover="this.style.background='rgba(138, 109, 59, 0.2)'"
                         onmouseout="this.style.background='${isCurrent ? 'rgba(138, 109, 59, 0.3)' : 'rgba(255,255,255,0.05)'}'">
                        <img src="${cover}" style="width: 60px; height: 60px; object-fit: cover; border-radius: 8px;" alt="${game.title}">
                        <div style="flex: 1;">
                            <div style="color: #fff; font-size: 16px; font-weight: bold; margin-bottom: 4px;">
                                ${isCurrent ? '📌 ' : ''}${game.title}
                            </div>
                            <div style="color: #888; font-size: 13px; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">
                                ${game.subtitle || game.description || '无副标题'}
                            </div>
                        </div>
                        ${isCurrent ? '<span style="color: #8a6d3b; font-size: 12px; padding: 4px 8px; background: rgba(138, 109, 59, 0.2); border-radius: 4px;">当前</span>' : '<span style="color: #666; font-size: 20px;">›</span>'}
                    </div>
                `;
            }).join('');
        } else {
            container.innerHTML = '<p style="color: #888; text-align: center; padding: 40px;">暂无游戏</p>';
        }
    } catch (error) {
        console.error('加载游戏列表失败:', error);
        const container = document.getElementById('game-list-container');
        if (container) {
            container.innerHTML = '<p style="color: #ff6b6b; text-align: center; padding: 40px;">加载失败</p>';
        }
    }
}

// 加载世界图库
async function loadWorldGallery(gameId) {
    if (!gameId) return;
    
    try {
        const response = await fetch(`${API_BASE}/gallery/${gameId}`, {
            headers: getAuthHeaders()
        });
        
        const data = await response.json();
        
        if (data.success) {
            worldGallery = data.data || [];
            console.log(`加载图库: ${worldGallery.length} 张图片`);
        }
    } catch (error) {
        console.error('加载图库失败:', error);
    }
}

// 根据场景匹配背景图
async function matchBackgroundForScene(sceneText) {
    if (!currentWorld || !currentWorld._id || worldGallery.length === 0) {
        return null;
    }

    try {
        const response = await fetch(`${API_BASE}/gallery/${currentWorld._id}/match`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...getAuthHeaders()
            },
            body: JSON.stringify({ scene: sceneText })
        });

        const data = await response.json();

        if (data.success && data.data.length > 0) {
            return data.data[0];
        }

        return localMatchBackground ? localMatchBackground(sceneText) : null;
    } catch (error) {
        console.error('匹配背景图失败:', error);
        return localMatchBackground ? localMatchBackground(sceneText) : null;
    }
}

// 默认角色数据（作为fallback）
const DEFAULT_CHARACTERS = [
    {
        name: '默认描述者',
        color: '#999999',
        prompt: ''
    },
    {
        name: 'AI',
        color: '#4CAF50',
        prompt: ''
    },
    {
        name: 'You',
        color: '#2196F3',
        prompt: ''
    }
];

// 从后端获取角色数据并初始化
async function initCharacterData() {
    try {
        const API_BASE = window.APP_CONFIG?.API_BASE || (window.location.origin + '/api');
        const token = window.APP_CONFIG?.utils?.getToken ? window.APP_CONFIG.utils.getToken() : localStorage.getItem('galgame_token');
        const currentWorld = window.currentWorld || {};
        const gameId = currentWorld._id;
        
        // 初始化 MemoryService
        if (typeof MemoryService !== 'undefined') {
            if (!window.memoryService) {
                window.memoryService = new MemoryService({ apiBase: API_BASE });
            }
            if (gameId) {
                window.memoryService.setGameId(gameId);
                console.log('MemoryService 已初始化, gameId:', gameId);
            }
            if (typeof MemoryPanel !== 'undefined' && MemoryPanel.init) {
                MemoryPanel.init();
            }
        }
        
        const url = gameId ? 
            `${API_BASE}/characters?gameId=${gameId}` : 
            `${API_BASE}/characters`;
        
        const response = await fetch(url, {
            headers: {
                'Authorization': token ? `Bearer ${token}` : ''
            }
        });
        
        if (response.ok) {
            const result = await response.json();
            if (result.success && result.data && result.data.length > 0) {
                buildCharacterData(result.data);
                console.log('角色数据已从后端加载:', result.data.length, '个角色');
                // 初始化角色经历档案（注册触发规则）
                for (const char of result.data) {
                    if (char._id && gameId) {
                        // [已废弃 2026-06-22] 经历编辑器初始化
                        // NOTE: 经历编辑器已废弃，经历系统由 Chronicle V2 珠子体系替代。
                        // 如需初始化角色经历，请使用 Chronicle V2 写入 API。
                        // 保留此处仅作为旧版兼容标记，不影响新架构运行。
                        // TODO-ARCH: 新版角色初始化应接入 Chronicle V2 record() 流程
                        /* DEPRECATED-ExperienceInit
                        await fetch(`${API_BASE}/experiences/${char._id}/init`, {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': token ? `Bearer ${token}` : ''
                            },
                            body: JSON.stringify({ gameId })
                        });
                        console.log('[Experience] 初始化角色档案:', char._id);
                        */
                        console.log('[Experience-DEPRECATED] 经历编辑器已废弃，角色档案由 Chronicle V2 接管:', char._id);
                    }
                }
            } else {
                buildCharacterData(DEFAULT_CHARACTERS);
                console.log('使用默认角色数据');
            }
        } else {
            buildCharacterData(DEFAULT_CHARACTERS);
            console.log('后端API调用失败，使用默认角色数据');
        }
    } catch (error) {
        console.error('获取角色数据失败:', error);
        buildCharacterData(DEFAULT_CHARACTERS);
    }
}

// 构建角色颜色和提示词数据，并渲染立绘
function buildCharacterData(characters) {
    window.characters = characters || [];
    window.characterColors = window.characterColors || {};
    window.characterPrompts = window.characterPrompts || {};
    
    DEFAULT_CHARACTERS.forEach(char => {
        window.characterColors[char.name] = char.color;
        if (char.prompt) {
            window.characterPrompts[char.name] = char.prompt;
        }
    });
    
    characters.forEach(char => {
        const name = char.name || char._legacy?.name;
        if (!name) return;
        
        const color = char.visual?.color || char.color || char._legacy?.color || '#8a6d3b';
        const prompt = char.core?.description || char.prompt || char._legacy?.prompt || '';
        
        window.characterColors[name] = color;
        if (prompt) {
            window.characterPrompts[name] = prompt;
        }
    });
    
    renderCharacterSprites(characters);
}

// 渲染角色立绘到游戏界面
function renderCharacterSprites(characters) {
    const slots = [
        document.getElementById('character-left'),
        document.getElementById('character-center'),
        document.getElementById('character-right')
    ];
    
    slots.forEach((slot, index) => {
        if (!slot) return;
        const img = slot.querySelector('.character-image');
        const char = characters[index];
        
        if (char) {
            const name = char.name || char._legacy?.name || '';
            const avatar = char.visual?.avatar || char.image || char._legacy?.image || '';
            const charId = char._id || char.id || `char_${index}`;
            
            slot.classList.add('show');
            slot.dataset.characterId = charId;
            slot.dataset.characterName = name;
            if (img) {
                img.src = avatar;
                img.alt = name;
            }
            console.log(`[RenderSprite] ${name} -> slot ${index}, avatar=${avatar}`);
        } else {
            slot.classList.remove('show');
            delete slot.dataset.characterId;
            delete slot.dataset.characterName;
            if (img) {
                img.src = '';
                img.alt = index === 0 ? '左侧角色' : index === 1 ? '中央角色' : '右侧角色';
            }
        }
    });
}

// 应用世界配置到游戏页面
function applyWorldConfig(world) {
    if (!world) return;
    
    // 更新标题
    if (world.title) {
        document.title = `${world.title} - 大荒书店`;
    }
    
    // 更新背景图
    if (world.background) {
        const bgImg = document.getElementById('background-image');
        if (bgImg) bgImg.src = world.background;
        currentBackground = world.background;
    }
    
    // 更新开场白
    if (world.config && world.config.openingMessage) {
        const dialogueText = document.getElementById('dialogue-text');
        const characterName = document.getElementById('character-name');
        if (dialogueText && characterName) {
            characterName.textContent = '系统';
            dialogueText.textContent = world.config.openingMessage;
        }
    }
    
    // 加载图库
    if (world._id && typeof loadWorldGallery === 'function') {
        loadWorldGallery(world._id);
    }
}

// 导出到全局
if (typeof window !== 'undefined') {
    window.loadWorldConfig = loadWorldConfig;
    window.loadGameList = loadGameList;
    window.loadWorldGallery = loadWorldGallery;
    window.matchBackgroundForScene = matchBackgroundForScene;
    window.initCharacterData = initCharacterData;
    window.buildCharacterData = buildCharacterData;
    window.renderCharacterSprites = renderCharacterSprites;
    window.applyWorldConfig = applyWorldConfig;
}
