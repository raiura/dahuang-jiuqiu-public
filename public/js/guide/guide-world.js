/**
 * 世界引导页面 - 世界/故事管理模块
 * 处理故事列表、角色、世界书等功能
 * 
 * 更新：使用 GuideAPIClient 代替直接 fetch
 */

const GuideWorld = {
    // 存储键名
    STORAGE_KEYS: {
        CHARACTERS: (gameId) => `galgame_${gameId}_characters`,
        WORLDBOOK: (gameId) => `galgame_${gameId}_worldbook`
    },

    /**
     * 显示故事列表弹窗
     */
    showList() {
        this.loadList();
        const modal = document.getElementById('world-list-modal');
        if (modal) modal.style.display = 'flex';
    },

    /**
     * 加载故事列表
     */
    async loadList() {
        const container = document.getElementById('world-list-container');
        if (!container) return;

        try {
            const worlds = await window.GuideAPIClient.getGames();
            this.renderList(worlds);
        } catch (error) {
            console.error('[GuideWorld] loadList failed:', error);
            container.innerHTML = '<p style="color: #ff6b6b; text-align: center; padding: 40px;">加载失败</p>';
        }
    },

    /**
     * 渲染故事列表
     */
    renderList(worlds) {
        const container = document.getElementById('world-list-container');
        if (!container) return;

        const currentWorld = window.GuideAPIClient?.getCurrentWorld() || 'dahuang';

        if (!worlds || worlds.length === 0) {
            container.innerHTML = '<p style="color: #888; text-align: center; padding: 40px;">暂无故事</p>';
            return;
        }

        container.innerHTML = worlds.map(world => {
            const isCurrent = world.slug === currentWorld;
            const cover = world.cover || 'data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%27100%27 height=%27100%27%3E%3Crect fill=%27%23333%27 width=%27100%27 height=%27100%27/%3E%3Ctext x=%2750%25%27 y=%2750%25%27 fill=%27%23666%27 font-size=%2730%27 text-anchor=%27middle%27%3E%3F%3C/text%3E%3C/svg%3E';

            return `
                <div style="display: flex; align-items: center; gap: 15px; padding: 15px; background: ${isCurrent ? 'rgba(138, 109, 59, 0.3)' : 'rgba(255,255,255,0.05)'}; border: 1px solid ${isCurrent ? '#8a6d3b' : 'rgba(255,255,255,0.1)'}; border-radius: 12px; cursor: pointer; transition: all 0.3s;" 
                     onclick="GuideWorld.switchTo('${world.slug}')"
                     onmouseover="this.style.background='rgba(138, 109, 59, 0.2)'"
                     onmouseout="this.style.background='${isCurrent ? 'rgba(138, 109, 59, 0.3)' : 'rgba(255,255,255,0.05)'}'">
                    <img src="${cover}" style="width: 70px; height: 90px; object-fit: cover; border-radius: 8px;" alt="${world.title}">
                    <div style="flex: 1;">
                        <div style="color: #fff; font-size: 16px; font-weight: bold; margin-bottom: 4px;">
                            ${isCurrent ? '📌 ' : ''}${world.title}
                        </div>
                        <div style="color: #888; font-size: 13px; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">
                            ${world.subtitle || world.description || '暂无描述'}
                        </div>
                    </div>
                    ${isCurrent ? '<span style="color: #8a6d3b; font-size: 12px; padding: 4px 8px; background: rgba(138, 109, 59, 0.2); border-radius: 4px;">当前</span>' : '<span style="color: #666; font-size: 20px;">›</span>'}
                </div>
            `;
        }).join('');
    },

    /**
     * 切换到指定故事
     */
    switchTo(slug) {
        localStorage.setItem('galgame_current_world', slug);
        // 清除缓存
        window.GuideAPIClient?.clearCache?.();
        // 切换故事时清除当前存档
        localStorage.removeItem('galgame_current_save');
        window.location.href = `world-entrance.html?gameId=${slug}`;
    },

    /**
     * 加载角色列表
     */
    async loadCharacters() {
        const gameId = await window.GuideAPIClient?.getRealGameId();
        if (!gameId) {
            console.error('[GuideWorld] 无法获取 gameId');
            return;
        }
        
        const storageKey = this.STORAGE_KEYS.CHARACTERS(gameId);

        try {
            // 优先从API获取
            const characters = await window.GuideAPIClient.getCharacters(gameId);
            
            if (characters && characters.length > 0) {
                // 保存到localStorage作为缓存
                localStorage.setItem(storageKey, JSON.stringify(characters));
                this.renderCharacters(characters);
            } else {
                // 回退到本地缓存
                const cached = localStorage.getItem(storageKey);
                if (cached) {
                    this.renderCharacters(JSON.parse(cached));
                } else {
                    this.renderCharacters([]);
                }
            }
        } catch (error) {
            console.error('[GuideWorld] loadCharacters failed:', error);
            // 回退到本地缓存
            const cached = localStorage.getItem(storageKey);
            if (cached) {
                this.renderCharacters(JSON.parse(cached));
            } else {
                this.renderCharacters([]);
            }
        }
    },

    /**
     * 渲染角色列表
     */
    renderCharacters(characters) {
        const container = document.getElementById('character-list');
        if (!container) return;

        if (!characters || characters.length === 0) {
            container.innerHTML = '<p style="color: #888; text-align: center; padding: 40px;">暂无角色</p>';
            return;
        }

        const defaultImage = 'data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'400\' height=\'300\'%3E%3Crect fill=\'%231a1a2e\' width=\'400\' height=\'300\'/%3E%3Ctext x=\'50%25\' y=\'50%25\' fill=\'%238a6d3b\' font-family=\'Microsoft YaHei\' font-size=\'20\' text-anchor=\'middle\'%3E';

        container.innerHTML = characters.map(char => `
            <div class="character-card">
                <img class="character-image" 
                     src="${char.image || defaultImage + encodeURIComponent(char.name) + '%3C/text%3E%3C/svg%3E'}" 
                     alt="${char.name}" 
                     onerror="this.src='${defaultImage + encodeURIComponent(char.name) + '%3C/text%3E%3C/svg%3E'}">
                <div class="character-info">
                    <div class="character-header">
                        <div>
                            <div class="character-name">${char.name}</div>
                            <div class="character-title">${char.background || '修仙者'}</div>
                        </div>
                        <span class="character-type">${char.enabled !== false ? '启用' : '禁用'}</span>
                    </div>
                    <div class="character-desc">${char.prompt ? char.prompt.substring(0, 100) + '...' : '暂无详细设定'}</div>
                    <div class="character-traits">
                        ${(char.keys || []).map(key => `<span class="trait">${key}</span>`).join('')}
                    </div>
                </div>
            </div>
        `).join('');
    },

    /**
     * 加载世界书
     */
    async loadWorldbook() {
        const gameId = await window.GuideAPIClient?.getRealGameId();
        if (!gameId) {
            console.error('[GuideWorld] 无法获取 gameId');
            return;
        }
        
        const storageKey = this.STORAGE_KEYS.WORLDBOOK(gameId);

        try {
            // 优先从API获取
            const data = await window.GuideAPIClient.getWorldbook(gameId);
            
            if (data) {
                // API返回的是 {entries: [...]} 结构
                const entries = data.entries || data;
                // 保存到localStorage（只保存entries数组）
                localStorage.setItem(storageKey, JSON.stringify(entries));
                this.renderWorldbook(entries);
            } else {
                // 回退到本地缓存
                const cached = localStorage.getItem(storageKey);
                if (cached) {
                    let entries = JSON.parse(cached);
                    // 兼容多种格式：可能是 {entries: [...]}、{books: [...]} 或直接是数组
                    if (entries && Array.isArray(entries.entries)) {
                        entries = entries.entries;
                    } else if (entries && Array.isArray(entries.books)) {
                        entries = entries.books;
                    } else if (!Array.isArray(entries)) {
                        entries = [];
                    }
                    this.renderWorldbook(entries);
                } else {
                    this.renderWorldbook([]);
                }
            }
        } catch (error) {
            console.error('[GuideWorld] loadWorldbook failed:', error);
            // 回退到本地缓存
            const cached = localStorage.getItem(storageKey);
            if (cached) {
                let entries = JSON.parse(cached);
                if (entries.entries) entries = entries.entries;
                this.renderWorldbook(entries);
            } else {
                this.renderWorldbook([]);
            }
        }
    },

    /**
     * 渲染世界书
     */
    renderWorldbook(entries) {
        const container = document.getElementById('worldbook-list');
        if (!container) return;

        // 确保 entries 是数组
        if (!Array.isArray(entries)) {
            console.error('[GuideWorld] entries is not an array:', entries);
            container.innerHTML = '<p style="color: #888; text-align: center; padding: 40px;">数据格式错误</p>';
            return;
        }

        if (entries.length === 0) {
            container.innerHTML = '<p style="color: #888; text-align: center; padding: 40px;">暂无世界书内容</p>';
            return;
        }

        container.innerHTML = entries.map(entry => `
            <div class="worldbook-item">
                <div class="worldbook-header">
                    <div class="worldbook-name">${entry.name}</div>
                    <div class="worldbook-keys">
                        ${(entry.keys || []).map(key => `<span class="key-tag">${key}</span>`).join('')}
                    </div>
                </div>
                <div class="worldbook-content">${entry.content}</div>
            </div>
        `).join('');
    }
};

// 导出到全局
window.GuideWorld = GuideWorld;
