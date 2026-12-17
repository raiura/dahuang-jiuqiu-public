/**
 * World-Loader.js - 世界数据加载器
 * 职责：游戏信息、地理、角色、世界书数据的动态加载与渲染
 */

import { gameApi, characterApi, userCharacterApi, worldApi } from '../main-window/api.js';

/**
 * 初始化世界加载器
 * @param {Object} globalState - 共享状态
 */
export async function initWorldLoader(globalState) {
    try {
        const [characters, scenes, worldbook] = await Promise.all([
            loadCharacters(globalState),
            loadScenes(globalState),
            loadWorldbook(globalState)
        ]);
        globalState.characters = characters;
        globalState.scenes = scenes;
        globalState.worldbook = worldbook;
        globalState.chapters = extractChapters(worldbook);
        renderCharacterTab(globalState);
        renderGeographyTab(globalState);
    } catch (err) {
        console.error('[WorldLoader] init error:', err);
    }
}

/**
 * 获取当前游戏的内部 _id（后端外键使用 _id，非 slug）
 */
function getDbGameId(globalState) {
    return globalState.currentGame?._id
        || globalState.currentGame?.id
        || globalState.currentGameId;
}

/**
 * 加载角色列表
 * 
 * FIX (2026-06-27): 同时查询 NPC (Character) 和玩家自定义角色 (UserCharacter)
 * 问题: world-entrance 之前只调用 characterApi.list()，只返回世界角色/NPC，
 *       不返回玩家自定义角色 (UserCharacter)，导致玩家自定义角色无法被选择。
 * 方案: 同时调用 characterApi.list() + userCharacterApi.list()，合并返回。
 * NOTE: UserCharacter 与 Character 数据结构不同，需统一字段名以兼容渲染。
 */
async function loadCharacters(globalState) {
    try {
        // 1. 查询世界角色 / NPC
        const npcRes = await characterApi.list({
            gameId: getDbGameId(globalState),
            saveId: ''
        });
        const npcs = (npcRes?.data || npcRes) || [];

        // 2. 查询玩家自定义角色 (UserCharacter)
        // UserCharacter 不按 gameId 过滤，按 userId 关联
        let players = [];
        try {
            const playerRes = await userCharacterApi.list();
            players = (playerRes?.data || playerRes) || [];
        } catch (playerErr) {
            // 玩家自定义角色接口失败不影响 NPC 显示
            console.warn('[WorldLoader] 玩家自定义角色加载失败:', playerErr.message);
        }

        // 3. 格式化玩家自定义角色，使其与 NPC 字段兼容
        // UserCharacter 字段: name, title, gender, age, race, origin, cultivation, avatar, color, core, congenital...
        // Character 字段: name, faction, description, visual.avatar, image, personality, scenario...
        // ★2026-12-17 UI：角色卡展示完整 CG。visual.avatar 若是 .th.png（160x160 裁切缩略），
        // 改用 visual.emotionCGs.calm 的高清原图；正常高清 avatar 保持原选图，玩家角色无 visual 走原 fallback。
        const normalizeAvatar = (c) =>
            (typeof window !== 'undefined' && window.DHCharacterDisplayImage?.resolveCharacterCardImage?.(c))
            || c.visual?.avatar || c.image || c.avatar || c.avatarUrl || c.portrait || '';

        const formattedPlayers = players.map(p => ({
            _id: p._id || p.id,
            id: p._id || p.id,
            name: p.name || '未命名',
            // 玩家自定义角色标记，供渲染区分
            _isUserCharacter: true,
            // 兼容字段
            avatarUrl: normalizeAvatar(p),
            // M-1（TD-20260918-BATCHM·P3 反核补漏）：UC 壳 `cultivation` 已收口为**对象形**
            //   ⇒ 直接 `||` 会把对象当 truthy 取走 ⇒ 卡片渲染 `[object Object]`（`:278 escapeHtml`）。
            //   取 `.realm`（`typeof` 兼容存量字符串文档）；语义仍照旧（origin 优先·cultivation 兜底）。
            faction: p.origin || (p.cultivation && typeof p.cultivation === 'object'
                ? p.cultivation.realm : p.cultivation) || '散修',
            description: p.core?.description || p.description || '',
            personality: p.core?.personality || p.personality || '',
            scenario: p.core?.scenario || p.scenario || '',
            // 保留原始字段，供详情页使用
            _raw: p
        }));

        const formattedNpcs = npcs.map(c => ({
            ...c,
            _id: c._id || c.id,
            id: c._id || c.id,
            avatarUrl: normalizeAvatar(c)
        }));

        // 4. 合并返回：玩家自定义角色在前，NPC 在后
        // 让玩家自定义角色优先展示，更容易被选择
        const merged = [...formattedPlayers, ...formattedNpcs];
        console.log('[WorldLoader] 角色加载完成:', {
            npcCount: npcs.length,
            playerCount: formattedPlayers.length,
            total: merged.length
        });
        return merged;
    } catch (err) {
        console.warn('[WorldLoader] 角色加载失败:', err);
        return [];
    }
}

/**
 * 加载场景列表
 */
async function loadScenes(globalState) {
    try {
        const res = await worldApi.scenes(getDbGameId(globalState));
        return (res?.data || res) || [];
    } catch (err) {
        console.warn('[WorldLoader] 场景加载失败:', err);
        return [];
    }
}

/**
 * 加载世界书条目
 */
async function loadWorldbook(globalState) {
    try {
        const res = await worldApi.worldbook(getDbGameId(globalState));
        const data = res?.data || res;
        return data?.entries || data || [];
    } catch (err) {
        console.warn('[WorldLoader] 世界书加载失败:', err);
        return [];
    }
}

/**
 * 从世界书条目中提取章节
 * 优先级：timeline 类型 > name/keys 匹配章节模式
 */
function extractChapters(worldbook) {
    if (!Array.isArray(worldbook) || worldbook.length === 0) return [];

    const timelineEntries = worldbook.filter(e => e.entryType === 'timeline');
    if (timelineEntries.length > 0) {
        return timelineEntries.map(e => ({
            _id: e._id,
            id: e._id,
            name: e.name,
            description: (e.content || '').substring(0, 100)
        }));
    }

    const chapterPattern = /^(第[一二三四五六七八九十百千万\d]+章|序章|终章|前言|引子)/;
    const matchedEntries = worldbook.filter(e =>
        chapterPattern.test(e.name || '') ||
        (e.keys || []).some(k => chapterPattern.test(k))
    );
    if (matchedEntries.length > 0) {
        return matchedEntries.map(e => ({
            _id: e._id,
            id: e._id,
            name: e.name,
            description: (e.content || '').substring(0, 100)
        }));
    }

    return [];
}

/**
 * 渲染角色页签
 * 
 * FIX (2026-06-27): 玩家自定义角色与 NPC 分开展示
 * - 玩家自定义角色默认展示
 * - NPC 默认折叠，通过 toggle 展开
 * - 避免玩家角色被淹没在大量 NPC 中
 */
function renderCharacterTab(globalState) {
    const container = document.getElementById('tab-characters');
    if (!container) return;

    const characters = globalState.characters || [];
    if (characters.length === 0) {
        container.innerHTML = `<div class="wg-empty-state"><p>暂无角色数据</p></div>`;
        return;
    }

    // 分离玩家自定义角色和 NPC
    const players = characters.filter(c => c._isUserCharacter);
    const npcs = characters.filter(c => !c._isUserCharacter);

    const renderCard = (c) => `
        <div class="wg-character-card ${c._isUserCharacter ? 'wg-character-player' : 'wg-character-npc'}" data-character-id="${c._id}">
            <div class="wg-character-image" style="background-image: url('${escapeHtml(c.avatarUrl || '/assets/placeholder-avatar.svg')}')"></div>
            <div class="wg-character-info">
                <h3>${c._isUserCharacter ? '👤 ' : '🎭 '}${escapeHtml(c.name)}</h3>
                <p class="wg-character-faction">${escapeHtml(c.faction || '无门派')}</p>
                <p class="wg-character-desc">${escapeHtml((c.description || '').substring(0, 100))}</p>
                <a href="settings.html?id=${globalState.currentGameId}&page=characters&char=${c._id}" class="wg-link">查看详情 →</a>
            </div>
        </div>
    `;

    container.innerHTML = `
        <div class="wg-character-tab">
            <!-- 玩家自定义角色 -->
            <div class="wg-character-section">
                <h3 class="wg-section-title">👤 我的角色 (${players.length})</h3>
                <div class="wg-character-grid">
                    ${players.length > 0 ? players.map(renderCard).join('') : '<p class="wg-empty">暂无自定义角色</p>'}
                </div>
            </div>

            <!-- NPC 折叠区 -->
            <div class="wg-character-section wg-npc-section">
                <button class="wg-npc-toggle" onclick="toggleNpcSection(this)">
                    🎭 世界角色 (NPC) <span class="wg-npc-count">${npcs.length}</span>
                    <span class="wg-toggle-icon">▶</span>
                </button>
                <div class="wg-npc-content" style="display: none;">
                    <div class="wg-character-grid">
                        ${npcs.length > 0 ? npcs.map(renderCard).join('') : '<p class="wg-empty">暂无世界角色</p>'}
                    </div>
                </div>
            </div>
        </div>
    `;
}

/**
 * NPC 区域展开/折叠 toggle
 * 注：内联 onclick 调用，需挂载到 window
 */
window.toggleNpcSection = function(btn) {
    const content = btn.nextElementSibling;
    const icon = btn.querySelector('.wg-toggle-icon');
    if (content.style.display === 'none') {
        content.style.display = 'block';
        icon.textContent = '▼';
    } else {
        content.style.display = 'none';
        icon.textContent = '▶';
    }
};

/**
 * 渲染地理页签
 */
function renderGeographyTab(globalState) {
    const container = document.getElementById('tab-geography');
    if (!container) return;

    const scenes = globalState.scenes || [];
    if (scenes.length === 0) {
        container.innerHTML = `<div class="wg-empty-state"><p>暂无场景数据</p></div>`;
        return;
    }

    container.innerHTML = `
        <div class="wg-scene-grid">
            ${scenes.map(s => {
                const sceneImage = s.backgroundCG?.thumbnail || s.backgroundCG?.default || s.image || s.background || '';
                const sceneIcon = s.icon || '📍';
                const imageStyle = sceneImage ? `background-image: url('${escapeHtml(sceneImage)}')` : '';
                return `
                    <div class="wg-scene-card" data-scene-id="${s._id}">
                        <div class="wg-scene-image" style="${imageStyle}">
                            ${sceneImage ? '' : `<div class="wg-scene-icon-large">${escapeHtml(sceneIcon)}</div>`}
                        </div>
                        <h3>${escapeHtml(s.name)}</h3>
                        <p>${escapeHtml((s.description || '').substring(0, 80))}</p>
                    </div>
                `;
            }).join('')}
        </div>
    `;
}

// 工具函数
function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}
