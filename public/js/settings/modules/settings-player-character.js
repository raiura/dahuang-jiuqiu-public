/**
 * Settings Player Character Page Module
 * 👤 玩家域 · 玩家角色独立页面
 *
 * 职责：
 *   1. 在 #page-player-character 页面展示当前激活的玩家角色（UserCharacter）。
 *   2. 调用后端 /api/user-characters/active 获取数据。
 *   3. 若当前存档无玩家角色，提供创建入口占位。
 */
(function (global) {
    'use strict';

    const CONTAINER_ID = 'playerCharacterPageContainer';

    function getContainer() {
        return document.getElementById(CONTAINER_ID);
    }

    function escapeHtml(str) {
        if (str == null) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function formatDate(iso) {
        if (!iso) return '未知';
        try {
            return new Date(iso).toLocaleString('zh-CN');
        } catch (e) {
            return String(iso);
        }
    }

    function renderEmptyState() {
        return `
            <div class="card">
                <div class="card-body" style="text-align:center; padding: 40px; color: var(--text-secondary);">
                    <p>当前没有激活的玩家角色</p>
                    <p style="font-size: 12px; margin-top: 8px;">
                        玩家角色通常在开始游戏时由系统根据当前存档创建。开始体验后即可在此处查看。
                    </p>
                </div>
            </div>
        `;
    }

    function renderCharacterCard(character) {
        const name = escapeHtml(character.name || '未命名');
        const title = escapeHtml(character.title || '');
        const avatar = escapeHtml(character.visual?.avatar || '');
        const gender = escapeHtml(character.gender || '未知');
        const age = character.age != null ? String(character.age) : '未知';
        const personality = escapeHtml(character.core?.personality || '未设置');
        const background = escapeHtml(character.core?.scenario || '未设置');
        const createdAt = formatDate(character.createdAt);
        const hexagram = character.hexagram || character.本命卦 || character.bagua;
        const hexagramHtml = hexagram
            ? `<div style="margin-top: 12px; font-size: 12px; color: var(--text-secondary);">☯ 本命卦：${escapeHtml(hexagram)}</div>`
            : '';

        return `
            <div class="card player-character-card" data-player-char-id="${character._id || character.id || ''}" style="cursor: pointer;">
                <div class="card-header" style="display:flex; align-items:center; gap: 15px;">
                    ${avatar ? `<img src="${avatar}" alt="avatar" style="width: 64px; height: 64px; border-radius: 50%; object-fit: cover; border: 2px solid var(--primary);">` : '<div style="width:64px;height:64px;border-radius:50%;background:rgba(138,109,59,0.2);display:flex;align-items:center;justify-content:center;font-size:28px;">👤</div>'}
                    <div>
                        <h2 class="page-title" style="margin:0;">${name}</h2>
                        ${title ? `<div style="color: var(--text-secondary); font-size: 14px;">${title}</div>` : ''}
                        <button type="button" id="dh-player-constitution-btn" style="margin-top:8px;background:rgba(122,92,46,.25);color:#e6c98a;border:1px solid rgba(230,201,138,.45);border-radius:6px;padding:4px 10px;cursor:pointer;font-size:12px;">近身应物…</button>
                    </div>
                </div>
                <div class="card-body">
                    <div class="content-grid">
                        <div class="card">
                            <div class="card-header"><h3 class="card-title">📋 基础信息</h3></div>
                            <div class="card-body" style="font-size: 13px;">
                                <div>🚻 性别：${gender}</div>
                                <div>🎂 年龄：${age}</div>
                                <div>🕒 创建于：${createdAt}</div>
                                ${hexagramHtml}
                            </div>
                        </div>
                        <div class="card">
                            <div class="card-header"><h3 class="card-title">🎭 性格</h3></div>
                            <div class="card-body" style="font-size: 13px; color: var(--text-secondary);">
                                ${personality}
                            </div>
                        </div>
                    </div>
                    <div class="card" style="margin-top: 16px;">
                        <div class="card-header"><h3 class="card-title">📖 背景</h3></div>
                        <div class="card-body" style="font-size: 13px; color: var(--text-secondary); white-space: pre-wrap;">
                            ${background}
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    async function loadActivePlayerCharacter() {
        const container = getContainer();
        if (!container) return;

        container.innerHTML = `
            <div class="card">
                <div class="card-body" style="text-align:center; padding: 40px; color: var(--text-secondary);">
                    <p>正在加载玩家角色...</p>
                </div>
            </div>
        `;

        try {
            const result = await window.API.get('/user-characters/active');
            if (result.success && result.data) {
                container.innerHTML = renderCharacterCard(result.data);
                // ★D7d（Y-6 体质格·编辑三处之二）：玩家角色摘要页入口（档级编辑·内部可选存档）
                try {
                    const cBtn = container.querySelector('#dh-player-constitution-btn');
                    if (cBtn && window.DHConstitution) {
                        cBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            window.DHConstitution.open({
                                gameId: window.gameId || localStorage.getItem('galgame_current_game_id') || '',
                                characterName: result.data.name || '玩家角色'
                            });
                        });
                    }
                } catch (e) { console.warn('[SettingsPlayerCharacter] 体质格入口挂载失败:', e && e.message); }
                const card = container.querySelector('.player-character-card');
                if (card) {
                    card.addEventListener('click', () => {
                        if (window.settingsRightPanel && typeof window.settingsRightPanel.selectObject === 'function') {
                            window.settingsRightPanel.selectObject({
                                type: 'player-character',
                                title: result.data.name || '玩家角色',
                                icon: '👤',
                                data: result.data
                            }, 'player');
                        }
                    });
                }
            } else {
                container.innerHTML = renderEmptyState();
            }
        } catch (error) {
            console.error('[SettingsPlayerCharacter] 加载玩家角色失败:', error);
            container.innerHTML = renderEmptyState();
        }
    }

    function initPlayerCharacterPage() {
        loadActivePlayerCharacter();
    }

    function onPlayerCharacterPageShow() {
        initPlayerCharacterPage();
    }

    global.initPlayerCharacterPage = initPlayerCharacterPage;
    global.onPlayerCharacterPageShow = onPlayerCharacterPageShow;
})(typeof window !== 'undefined' ? window : this);
