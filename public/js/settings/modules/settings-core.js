/**
 * Settings Core Module
 * 负责全局初始化、游戏数据加载、页面状态更新
 */

(function() {
    'use strict';

    /**
     * 从后端加载游戏数据，并同步到 localStorage
     */
    async function loadGameData() {
        try {
            const result = await window.API.get(`/games/${gameId}/edit`);

            if (result.success) {
                currentGame = result.data.game;
                const backendChars = result.data.characters || [];

                console.log('[Settings] Load characters - Backend:', backendChars.length);

                // 检查是否有已删除的角色ID列表
                const deletedIdsKey = `deleted_characters_${gameId}`;
                const deletedIds = JSON.parse(localStorage.getItem(deletedIdsKey) || '[]');

                if (backendChars.length > 0) {
                    const filteredBackendChars = backendChars.filter(char =>
                        !deletedIds.includes(char._id?.toString() || char.id?.toString())
                    );
                    characters = filteredBackendChars;
                    window.characters = characters;
                    localStorage.setItem(STORAGE_KEYS.CHARACTERS(gameId), JSON.stringify(characters));
                    console.log('[Settings] >>> 从后端加载角色:', characters.length, '已同步到 localStorage，已过滤', deletedIds.length, '个已删除角色');
                } else {
                    const localChars = JSON.parse(localStorage.getItem(STORAGE_KEYS.CHARACTERS(gameId)) || '[]');
                    if (localChars.length > 0) {
                        characters = localChars;
                        window.characters = characters;
                        console.log('[Settings] >>> 后端无数据，从 localStorage 加载角色:', characters.length);
                    } else {
                        characters = [];
                        window.characters = characters;
                        console.log('[Settings] >>> 无角色数据');
                    }
                }

                fillGameInfo(currentGame);
                // ★G-4a：编辑模式下显示「进入世界」并带当前世界 id（无内联事件）
                const enterBtn = document.getElementById('enterWorldBtn');
                if (enterBtn && currentGame && currentGame._id) {
                    enterBtn.href = `world-entrance.html?id=${encodeURIComponent(currentGame._id)}`;
                    enterBtn.style.display = '';
                }
                updateStatusUI(currentGame.status);
                renderCharacterList();
                // SETTINGS-P3-2026-0723: world-overview 并入 dashboard，统计与预览卡随数据加载刷新
                renderDashboardOverview();
                // ★G-2：开场编排接线（可选全局函数；内部自行判 openingMeta/无 game 降级）
                if (typeof window.initOpeningEditor === 'function') {
                    try {
                        await window.initOpeningEditor(result.data);
                    } catch (e) {
                        console.warn('[Settings] 开场编排初始化失败（不影响其它页）:', e);
                    }
                }
                if (typeof loadGallery === 'function') {
                    await loadGallery();
                }
            } else {
                showToast(result.message || '加载失败', 'error');
                if (typeof window.initOpeningEditor === 'function') {
                    try { await window.initOpeningEditor(null); } catch (_) { /* 空态静默 */ }
                }
                const migratedChars = JSON.parse(localStorage.getItem(STORAGE_KEYS.CHARACTERS(gameId)) || '[]');
                if (migratedChars.length > 0) {
                    characters = migratedChars;
                    window.characters = characters;
                    renderCharacterList();
                    console.log('[Settings] 后端返回失败，从 localStorage 加载迁移角色:', characters.length);
                }
            }
        } catch (error) {
            console.error('加载游戏数据失败:', error);
            showToast('加载失败: ' + error.message, 'error');
            if (typeof window.initOpeningEditor === 'function') {
                try { await window.initOpeningEditor(null); } catch (_) { /* 空态静默 */ }
            }
            const migratedChars = JSON.parse(localStorage.getItem(STORAGE_KEYS.CHARACTERS(gameId)) || '[]');
            if (migratedChars.length > 0) {
                characters = migratedChars;
                window.characters = characters;
                renderCharacterList();
                console.log('[Settings] API 异常，从 localStorage 加载迁移角色:', characters.length);
            }
        }
    }

    /**
     * 将游戏信息填充到表单
     */
    function fillGameInfo(game) {
        // SETTINGS-P3-2026-0723: 假字段 gameSlug/gameGenre/gameOpening 与死字段 gameCover/gameBackground 已随 dashboard 重置删除
        const titleEl = document.getElementById('gameTitle');
        if (titleEl) titleEl.value = game.title || '';
        const subtitleEl = document.getElementById('gameSubtitle');
        if (subtitleEl) subtitleEl.value = game.subtitle || '';
        const objectIdEl = document.getElementById('gameObjectId');
        if (objectIdEl) objectIdEl.value = game._id;
        const descEl = document.getElementById('gameDescription');
        if (descEl) descEl.value = game.description || '';
        const worldSettingEl = document.getElementById('gameWorldSetting');
        if (worldSettingEl) worldSettingEl.value = game.worldSetting || '';
        const pageTitleEl = document.getElementById('pageTitle');
        if (pageTitleEl) pageTitleEl.textContent = `编辑：${game.title}`;
        const headerTitleEl = document.getElementById('headerTitle');
        if (headerTitleEl) headerTitleEl.textContent = game.title;
        window.gameId = game._id;
        gameId = game._id;
    }

    // ==================== SETTINGS-P3-2026-0723: 乾·总览合并（world-overview 迁入 dashboard） ====================
    // 真实统计（角色数/世界书计数）与角色/世界书预览卡，迁移自已删除的 settings-world.js
    function renderDashboardOverview() {
        // 如果characters为空，尝试从存储加载
        if (!characters || characters.length === 0) {
            const saved = localStorage.getItem(STORAGE_KEYS.CHARACTERS(gameId));
            if (saved) {
                try {
                    characters = JSON.parse(saved);
                    window.characters = characters; // 同步到 window.characters
                } catch (e) {
                    console.error('[Dashboard] 加载角色失败:', e);
                }
            }
        }

        // 更新统计数据
        const charCountEl = document.getElementById('statCharacterCount');
        const wbCountEl = document.getElementById('statWorldbookCount');
        if (charCountEl) {
            charCountEl.textContent = characters?.length || 0;
        }
        if (wbCountEl) {
            const wbCount = worldbookManager?.getAllEntriesForDisplay()?.length ||
                            worldbookLibrary?.getAllActiveEntries()?.length || 0;
            wbCountEl.textContent = wbCount;
        }

        // 渲染角色预览（前3）
        const charContainer = document.getElementById('worldOverviewCharacters');
        if (charContainer && characters && characters.length > 0) {
            charContainer.innerHTML = `
                <div class="character-showcase">
                    ${characters.slice(0, 3).map(char => {
                        const avatar = (window.DHCharacterDisplayImage?.resolveCharacterCardImage?.(char)) || char.visual?.avatar || '';
                        return `
                        <div class="character-showcase-card" data-char-id="${char.id || char._id || ''}" style="--char-color: ${char.visual?.color || '#8a6d3b'}; cursor: pointer;">
                            <div class="character-showcase-image" style="height: 280px;">
                                ${avatar ?
                                    `<img src="${avatar}" alt="${char.name}" onerror="this.parentElement.innerHTML='<div class=&quot;character-showcase-placeholder&quot;>${char.name.charAt(0)}</div>'">` :
                                    `<div class="character-showcase-placeholder">${char.name.charAt(0)}</div>`
                                }
                            </div>
                            <div class="character-showcase-info" style="padding: 16px;">
                                <div class="character-showcase-name" style="font-size: 18px;">${char.name}</div>
                                <div class="character-showcase-title">${char.core?.scenario || char.title || '修仙者'}</div>
                                <div class="character-showcase-desc" style="font-size: 13px; margin-top: 8px;">${char.prompt?.substring(0, 60) || ''}...</div>
                            </div>
                        </div>
                    `;
                    }).join('')}
                </div>
            `;
        }

        // 渲染世界书预览（前3）
        const wbContainer = document.getElementById('worldOverviewWorldbook');
        if (wbContainer && worldbookManager) {
            const entries = worldbookManager.getAllEntriesForDisplay().slice(0, 3);
            if (entries.length > 0) {
                wbContainer.innerHTML = entries.map(entry => `
                    <div class="worldbook-entry-card" data-wb-entry-id="${entry.id || entry._id || ''}" style="--entry-color: ${entry.groupColor || '#888'}; margin-bottom: 12px; cursor: pointer;">
                        <div class="worldbook-entry-header">
                            <span class="worldbook-entry-title">${entry.name}</span>
                            <span class="worldbook-entry-group">${entry.group}</span>
                        </div>
                        <div class="worldbook-entry-content" style="max-height: 60px;">
                            ${entry.content.substring(0, 100)}...
                        </div>
                    </div>
                `).join('');
            }
        }
    }

    // 预览卡点击同步到 Right Panel（迁移自 settings-world.js initWorldOverviewSelection）
    function initDashboardOverviewSelection() {
        const charContainer = document.getElementById('worldOverviewCharacters');
        if (charContainer) {
            charContainer.addEventListener('click', (e) => {
                const card = e.target.closest('.character-showcase-card[data-char-id]');
                if (!card) return;
                const charId = card.dataset.charId;
                const char = (typeof characters !== 'undefined' ? characters : []).find(c => (c.id || c._id) === charId);
                if (char && window.settingsRightPanel && typeof window.settingsRightPanel.selectObject === 'function') {
                    window.settingsRightPanel.selectObject({
                        type: 'character',
                        title: char.name || '角色',
                        icon: '👤',
                        data: char
                    }, 'world');
                }
            });
        }

        const wbContainer = document.getElementById('worldOverviewWorldbook');
        if (wbContainer) {
            wbContainer.addEventListener('click', (e) => {
                const card = e.target.closest('.worldbook-entry-card[data-wb-entry-id]');
                if (!card) return;
                const entryId = card.dataset.wbEntryId;
                let entry = null;
                if (typeof worldbookManager !== 'undefined' && worldbookManager && typeof worldbookManager.getAllEntriesForDisplay === 'function') {
                    entry = worldbookManager.getAllEntriesForDisplay().find(en => (en.id || en._id) === entryId);
                }
                if (entry && window.settingsRightPanel && typeof window.settingsRightPanel.selectObject === 'function') {
                    window.settingsRightPanel.selectObject({
                        type: 'worldbook-entry',
                        title: entry.name || '世界书条目',
                        icon: '📖',
                        data: entry
                    }, 'world');
                }
            });
        }
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initDashboardOverviewSelection);
        } else {
            initDashboardOverviewSelection();
        }
    }

    /**
     * 根据发布状态更新顶部 UI
     */
    function updateStatusUI(status) {
        // SETTINGS-P3-2026-0723: publishBtn/unpublishBtn 已随 V1 平台流删除，仅保留状态徽标与删除按钮显隐
        const badge = document.getElementById('gameStatus');
        const deleteBtn = document.getElementById('deleteBtn');

        if (!badge) return;

        if (status === 'published') {
            badge.textContent = '已发布';
            badge.className = 'status-badge status-published';
            if (deleteBtn) deleteBtn.style.display = 'none';
        } else {
            badge.textContent = '草稿';
            badge.className = 'status-badge status-draft';
            if (deleteBtn) deleteBtn.style.display = 'inline-flex';
        }
    }

    /**
     * 初始化粒子背景
     */
    function initParticles() {
        const container = document.getElementById('particles');
        if (!container) return;
        for (let i = 0; i < 20; i++) {
            const particle = document.createElement('div');
            particle.className = 'particle';
            particle.style.left = Math.random() * 100 + '%';
            particle.style.animationDelay = Math.random() * 15 + 's';
            particle.style.animationDuration = (15 + Math.random() * 10) + 's';
            container.appendChild(particle);
        }
    }

    /**
     * 检查登录态
     */
    function checkAuth() {
        const token = typeof getToken === 'function' ? getToken() : localStorage.getItem('galgame_token');
        const userStr = localStorage.getItem('galgame_user');

        if (!token || !userStr) {
            window.location.href = 'login.html';
            return;
        }

        currentUser = JSON.parse(userStr);
        const usernameEl = document.getElementById('currentUsername');
        if (usernameEl) usernameEl.textContent = currentUser.nickname || currentUser.username;
    }

    // 暴露到全局
    if (typeof window !== 'undefined') {
        window.loadGameData = loadGameData;
        window.fillGameInfo = fillGameInfo;
        window.updateStatusUI = updateStatusUI;
        window.initParticles = initParticles;
        window.checkAuth = checkAuth;
        // SETTINGS-P3-2026-0723: world-overview 并入 dashboard
        window.renderDashboardOverview = renderDashboardOverview;
    }

    console.log('[SettingsCore] Core module loaded');
})();
