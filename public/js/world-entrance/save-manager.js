/**
 * Save-Manager.js - 存档管理器
 * 职责：存档列表渲染、加载、删除、复制、新游戏创建
 */

import { saveApi, characterApi } from '../main-window/api.js';
import { showConfirm, showAlert } from '../common/custom-dialog.js';

// 模块级共享状态引用，供 loadSave 等无 globalState 参数的函数解析 canonical gameId
let smGlobalState = null;

// 存档分页状态（跨删除/改名/跨页重渲染保持当前页码，越界自动收敛）
const SAVE_PAGE_SIZE_OPTIONS = [10, 20, 50];
let saveListPage = 1;
let saveListPageSize = SAVE_PAGE_SIZE_OPTIONS[0];

/**
 * 初始化存档管理器
 * @param {Object} globalState - 共享状态
 */
export function initSaveManager(globalState) {
    smGlobalState = globalState;
    const container = document.getElementById('tab-saves');
    if (!container) return;

    renderSaveList(globalState.saves, container, globalState);

    container.addEventListener('click', handleSaveClick);
    container.addEventListener('change', handleSaveListChange);
    container.addEventListener('keydown', (e) => {
        if (e.target?.classList?.contains('wg-page-jump-input') && e.key === 'Enter') {
            e.preventDefault();
            applyPageJump(e.target.value);
        }
    });
}

/**
 * 初始化新游戏页签（应在 world-loader 完成后调用）
 */
export function initNewGameTab(globalState) {
    const newgameContainer = document.getElementById('tab-newgame');
    if (newgameContainer) {
        renderNewGameTab(globalState, newgameContainer);
    }
}

function getStartPointBadgeLabels(scene, recommendedId) {
    if (!scene) return [];
    const badges = [];
    if (scene.sceneId === recommendedId) badges.push('推荐');
    else if (scene.isStartScene) badges.push('默认出生点');
    const openingId = scene.opening?.instanceId || '';
    if (openingId === 'prologue') badges.push('序章');
    else if (openingId === 'generic') badges.push('通用开场');
    else if (openingId) badges.push('有开场');
    else badges.push('直入');
    return badges;
}

function renderStartPointBadges(scene, recommendedId) {
    return getStartPointBadgeLabels(scene, recommendedId)
        .map(text => `<span class="wg-startpoint-badge">${escapeHtml(text)}</span>`)
        .join('');
}

function escapeAttr(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/'/g, '&#39;');
}

/**
 * ★B1（TD-20261217-WORLD-ENTRANCE-B1）：只读的出生点地图选择器。
 * 数据完全来自 state.startScenes（候选 allowlist）+ state.scenes（全量 parentRef/x/y）；
 * 不调用 /world-map、不新造 API、不写库。确认仍只回填既有 #newgame-scene。
 */
/**
 * ★TD-20261230-SETTINGS-SCENE-PICKER（方案甲）：出生点选点改接公共组件 window.ScenePicker。
 * 本函数只做兼容薄包装：传入原 id / class / data 前缀 / 文案 / 徽章渲染 / 按钮类名，
 * 输出 DOM 结构、id、class、data 属性、文案与聚焦行为与抽取前一致；
 * 保留 modal._wgPickmapClose 语义与 #newgame-scene 回填契约（由调用方 onSelect 负责）。
 */
function openStartPointPicker({ allScenes, candidates, recommendedId, selectedId, triggerEl, onSelect }) {
    if (!window.ScenePicker || typeof window.ScenePicker.open !== 'function') {
        console.warn('[SaveManager] 通用场景选择器 ScenePicker 未加载');
        return null;
    }
    return window.ScenePicker.open({
        allScenes,
        candidates,
        recommendedId,
        selectedId,
        triggerEl,
        onConfirm: onSelect,
        modalId: 'newgame-startpoint-map-modal',
        idPrefix: 'newgame-pickmap',
        classPrefix: 'wg-pickmap',
        dataPrefix: 'startpoint',
        title: '🗺 选择出生点',
        closeLabel: '关闭地图选点',
        upText: '← 返回上级',
        confirmText: '✓ 选这里',
        hintText: '点击地图上的可出生地点，再按「选这里」',
        emptyText: '这里没有可继续进入的地点',
        parentSubText: '进入此区域 →',
        btnSecondaryClass: 'wg-btn-secondary',
        btnPrimaryClass: 'wg-btn-primary',
        badgeWrapClass: 'wg-startpoint-badges',
        renderBadges: (scene) => renderStartPointBadges(scene, recommendedId)
    });
}

/**
 * 渲染新游戏页签
 */
function renderNewGameTab(globalState, container) {
    const game = globalState.currentGame;
    const chapters = globalState.chapters || [];
    // ★world-entrance 甲（雷 2026-12-17）：新游戏只用玩家自定义角色，不混 NPC。
    //   `world-loader` 的 globalState.characters 同时装着 NPC 和玩家 UC（玩家标 _isUserCharacter）；
    //   角色页签会分组，新游戏下拉必须显式筛玩家，避免把「NPC 当主角」的旧后端路径带进新入口。
    const characters = (globalState.characters || []).filter(c => c && c._isUserCharacter);
    const scenes = globalState.startScenes || globalState.scenes || [];
    // ★B0（TD-20261217-WORLD-ENTRANCE-DEEP-P2）：loadStartScenes 此前只回 scenes，把接口的
    //   data.recommended 丢了。默认出生点优先 recommended；无推荐才退 isStartScene/第一候选。
    const recommendedId = globalState.startSceneRecommended || '';
    const defaultStartScene = scenes.find(s => s.sceneId === recommendedId)
        || scenes.find(s => s.isStartScene)
        || scenes[0]
        || null;
    const defaultStartSceneId = defaultStartScene?.sceneId || '';
    const createPlayerHref = `user-character.html?gameId=${encodeURIComponent(
        globalState.currentGame?._id || globalState.currentGameId || ''
    ).replace(/'/g, '%27')}`;

    let chapterHtml = '';
    if (chapters.length > 0) {
        chapterHtml = chapters.map((ch, i) => `
            <div class="wg-chapter-card" data-chapter-id="${ch._id || ch.id}">
                <div class="wg-chapter-number">第 ${i + 1} 章</div>
                <div class="wg-chapter-name">${escapeHtml(ch.name)}</div>
                <div class="wg-chapter-desc">${escapeHtml(ch.description || '')}</div>
            </div>
        `).join('');
    } else {
        chapterHtml = `
            <div class="wg-chapter-card" data-chapter-id="default">
                <div class="wg-chapter-number">序章</div>
                <div class="wg-chapter-name">初入九丘</div>
                <div class="wg-chapter-desc">灵气稀薄的时代，你踏上了修仙之路...</div>
            </div>
        `;
    }

    // 角色为空引导
    const characterOptions = characters.map(c => `
        <option value="${c._id}">${escapeHtml(c.name)}</option>
    `).join('');
    const characterSelectHtml = characters.length > 0
        ? `<select class="wg-select-world" id="newgame-character">
                <option value="">选择你的角色...</option>
                <optgroup label="玩家自定义角色">
                    ${characterOptions}
                </optgroup>
           </select>`
        : `<div class="wg-empty-state wg-empty-characters">
                <p>还没有可用的玩家自定义角色</p>
                <button class="wg-btn-primary" onclick="window.location.href='${createPlayerHref}'">
                    👤 创建玩家自定义角色
                </button>
           </div>`;

    container.innerHTML = `
        <div class="wg-newgame-section">
            <h3>选择起始章节</h3>
            <div class="wg-chapter-grid">${chapterHtml}</div>
            <h3>选择角色</h3>
            <div class="wg-character-select-wrapper">
                ${characterSelectHtml}
            </div>
            <h3>选择出生点</h3>
            <div class="wg-startpoint-card" id="newgame-startpoint-card">
                <div class="wg-startpoint-label">当前出生点</div>
                <div class="wg-startpoint-value">
                    <strong id="newgame-startpoint-name"></strong>
                    <span class="wg-startpoint-badges" id="newgame-startpoint-badges"></span>
                </div>
                <div class="wg-startpoint-path" id="newgame-startpoint-path"></div>
            </div>
            ${scenes.length > 0 ? `<button type="button" class="wg-btn-secondary wg-startpoint-map-btn" id="newgame-startpoint-map-btn" aria-haspopup="dialog">🗺 在地图上选择出生点</button>` : ''}
            <label class="wg-startpoint-select-label" for="newgame-scene">更换出生点（列表）</label>
            <select class="wg-select-world" id="newgame-scene">
                <option value="">自动选择...</option>
                ${scenes.map(s => `<option value="${escapeHtml(s.sceneId)}" ${s.sceneId === defaultStartSceneId ? 'selected' : ''}>${(s.sceneId === recommendedId || s.isStartScene) ? '⭐ ' : ''}${escapeHtml(s.sceneName)} ${s.parentPath ? '(' + escapeHtml(s.parentPath) + ')' : ''}</option>`).join('')}
            </select>
            <button class="wg-btn-primary wg-btn-start" id="btn-start-newgame" disabled>
                ▶ 开始游戏
            </button>
        </div>
    `;

    // 绑定章节选择
    container.querySelectorAll('.wg-chapter-card').forEach(card => {
        card.addEventListener('click', () => {
            container.querySelectorAll('.wg-chapter-card').forEach(c => c.classList.remove('selected'));
            card.classList.add('selected');
            checkStartEnabled(container);
        });
    });

    // 绑定角色选择
    container.querySelector('#newgame-character')?.addEventListener('change', () => checkStartEnabled(container));

    // B0：选择卡跟 select 的真实当前值同步；不改变 #newgame-scene / startNewGame 的契约。
    const sceneSelect = container.querySelector('#newgame-scene');
    const startpointName = container.querySelector('#newgame-startpoint-name');
    const startpointPath = container.querySelector('#newgame-startpoint-path');
    const startpointBadges = container.querySelector('#newgame-startpoint-badges');
    const updateStartpointCard = () => {
        if (!startpointName || !startpointPath || !startpointBadges) return;
        const selected = scenes.find(s => s.sceneId === sceneSelect?.value)
            // 值为“自动选择”时，展示后端会用的推荐/默认候选，避免空白误导。
            || (!sceneSelect?.value ? defaultStartScene : null);
        if (!selected) {
            startpointName.textContent = '未配置出生点';
            startpointPath.textContent = '';
            startpointBadges.innerHTML = '';
            return;
        }
        startpointName.textContent = selected.sceneName || selected.sceneId || '未命名地点';
        startpointPath.textContent = selected.parentPath ? `所属：${selected.parentPath}` : '';
        startpointBadges.innerHTML = renderStartPointBadges(selected, recommendedId);
    };
    sceneSelect?.addEventListener('change', updateStartpointCard);
    updateStartpointCard();

    // B1：地图选点。确认仍只写回既有 #newgame-scene 并派发 change，B0 选择卡与 startNewGame 共用它。
    container.querySelector('#newgame-startpoint-map-btn')?.addEventListener('click', (e) => {
        openStartPointPicker({
            allScenes: globalState.scenes || [],
            candidates: scenes,
            recommendedId,
            selectedId: sceneSelect?.value || '',
            triggerEl: e.currentTarget,
            onSelect: (sceneId) => {
                if (!sceneSelect) return;
                sceneSelect.value = sceneId;
                sceneSelect.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });
    });

    // 绑定开始按钮
    container.querySelector('#btn-start-newgame')?.addEventListener('click', () => startNewGame(globalState));
}

/**
 * 检查开始按钮是否可启用
 */
function checkStartEnabled(container) {
    const hasChapter = container.querySelector('.wg-chapter-card.selected');
    const hasCharacter = container.querySelector('#newgame-character')?.value;
    const btn = container.querySelector('#btn-start-newgame');
    if (btn) btn.disabled = !(hasChapter && hasCharacter);
}

/**
 * 开始新游戏
 */
async function startNewGame(globalState) {
    const selectedCard = document.querySelector('.wg-chapter-card.selected');
    const chapterId = selectedCard?.dataset.chapterId;
    const characterId = document.querySelector('#newgame-character')?.value;
    const startSceneId = document.querySelector('#newgame-scene')?.value || undefined;

    if (!chapterId || !characterId) {
        showError('请选择章节和角色');
        return;
    }
    const selectedCharacter = (globalState.characters || []).find(c => (c._id || c.id) === characterId);
    if (!selectedCharacter || !selectedCharacter._isUserCharacter) {
        showError('新游戏只能选择玩家自定义角色');
        return;
    }

    try {
        // 后端使用 game._id 作为外键，而非 slug
        const gameId = globalState.currentGame?._id
            || globalState.currentGame?.id
            || globalState.currentGameId;

        // 根据章节名与角色名生成存档名，避免全部显示为「新游戏」
        const chapterName = selectedCard?.querySelector('.wg-chapter-name')?.textContent?.trim() || '新游戏';
        const characterName = selectedCharacter.name || '';
        const saveName = characterName ? `${chapterName} · ${characterName}` : chapterName;

        const newSave = await saveApi.create({
            gameId: gameId,
            characterId: characterId,
            chapterId: chapterId,
            name: saveName,
            startSceneId: startSceneId
        });
        const saveId = newSave.data?._id || newSave.data?.id || newSave._id || newSave.id;
        window.location.href = `main-window.html?saveId=${saveId}&world=${globalState.currentGame?._id || globalState.currentGame?.id || globalState.currentGameId}`;
    } catch (err) {
        showError('创建存档失败：' + err.message);
    }
}

/**
 * 渲染存档列表（分页）
 */
function renderSaveList(saves, container, globalState) {
    const list = Array.isArray(saves) ? saves : [];
    if (list.length === 0) {
        saveListPage = 1;
        container.innerHTML = `
            <div class="wg-empty-state">
                <span class="wg-empty-icon">💾</span>
                <p>暂无存档</p>
                <button class="wg-btn-primary" onclick="document.querySelector('[data-tab=\'newgame\']').click()">
                    ➕ 创建新游戏
                </button>
            </div>
        `;
        return;
    }

    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / saveListPageSize));
    saveListPage = Math.min(Math.max(1, saveListPage), totalPages);
    const startIndex = (saveListPage - 1) * saveListPageSize;
    const pageSaves = list.slice(startIndex, startIndex + saveListPageSize);

    const html = pageSaves.map(save => {
        const scene = save.currentScene || {};
        const sceneImage = scene.image || scene.background || '';
        const sceneIcon = scene.icon || '📍';
        const sceneName = scene.name || '未知场景';
        const sceneThumb = sceneImage
            ? `<div class="wg-save-scene-thumb" style="background-image: url('${escapeHtml(sceneImage)}')"></div>`
            : `<div class="wg-save-scene-thumb wg-save-scene-icon">${escapeHtml(sceneIcon)}</div>`;
        // ★V-B（TD-20261217-WORLD-ENTRANCE-DEEP-P2）：worldVersion 是开档时的书本模板版本快照
        //   （0=未快照/1=首版），预留版本机制未上线前不显示≤1的噪声；仅 >1 显示，数据不动。
        const worldVersion = Number(save.worldVersion);
        const worldVersionChip = worldVersion > 1
            ? `<span class="wg-save-world-version" title="开档时的书本版本快照">📘 书本版本 v${worldVersion}</span>`
            : '';
        return `
        <div class="wg-save-card" data-save-id="${save._id}">
            ${sceneThumb}
            <div class="wg-save-info">
                <div class="wg-save-name">${escapeHtml(save.name || `存档 ${save._id.slice(-6)}`)}</div>
                <div class="wg-save-meta">
                    <span class="wg-save-time">📅 ${formatDate(save.createdAt)}</span>
                    <span class="wg-save-scene">📍 ${escapeHtml(sceneName)}</span>
                    <span class="wg-save-time-huangji">🕐 ${escapeHtml(save.currentTime?.display || '未知时辰')}</span>
                    ${worldVersionChip}
                </div>
            </div>
            <div class="wg-save-actions">
                <button class="wg-btn-continue" data-action="load">▶ 继续</button>
                <button class="wg-btn-secondary" data-action="rename">✏️ 改名</button>
                <button class="wg-btn-secondary" data-action="copy">📋 复制</button>
                <button class="wg-btn-danger" data-action="delete">🗑️ 删除</button>
            </div>
        </div>
    `}).join('');

    container.innerHTML = `
        <div class="wg-save-list-scroll">
            <div class="wg-save-list">${html}</div>
        </div>
        ${renderSavePagination(total, totalPages)}
    `;
}

/**
 * 计算页码按钮序列：页数少全显；页数多保留首尾与当前页前后各 1 页，中间省略号折叠
 */
function buildPageTokens(current, totalPages) {
    if (totalPages <= 7) {
        return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const pages = new Set([1, totalPages, current - 1, current, current + 1]);
    const sorted = [...pages].filter(n => n >= 1 && n <= totalPages).sort((a, b) => a - b);
    const tokens = [];
    for (let i = 0; i < sorted.length; i += 1) {
        if (i > 0 && sorted[i] - sorted[i - 1] > 1) tokens.push('ellipsis');
        tokens.push(sorted[i]);
    }
    return tokens;
}

function renderSavePagination(total, totalPages) {
    const tokens = buildPageTokens(saveListPage, totalPages);
    const pageButtons = tokens.map(token => token === 'ellipsis'
        ? '<span class="wg-page-ellipsis" aria-hidden="true">…</span>'
        : `<button type="button" class="wg-page-btn${token === saveListPage ? ' active' : ''}" data-page-action="goto" data-page="${token}" ${token === saveListPage ? 'aria-current="page"' : ''}>${token}</button>`
    ).join('');
    const sizeOptions = SAVE_PAGE_SIZE_OPTIONS.map(size =>
        `<option value="${size}" ${size === saveListPageSize ? 'selected' : ''}>${size} 条/页</option>`
    ).join('');

    return `
        <div class="wg-pagination" role="navigation" aria-label="存档分页">
            <div class="wg-pagination-info">
                <span>共 ${total} 个存档 · 第 ${saveListPage}/${totalPages} 页</span>
                <select class="wg-select-world wg-page-size-select" aria-label="每页显示存档数">${sizeOptions}</select>
            </div>
            <div class="wg-pagination-controls">
                <button type="button" class="wg-page-btn" data-page-action="prev" ${saveListPage <= 1 ? 'disabled' : ''}>上一页</button>
                ${pageButtons}
                <button type="button" class="wg-page-btn" data-page-action="next" ${saveListPage >= totalPages ? 'disabled' : ''}>下一页</button>
                <label class="wg-page-jump">跳至 <input type="number" class="wg-page-jump-input" min="1" max="${totalPages}" placeholder="${saveListPage}" aria-label="跳转页码"> 页</label>
            </div>
        </div>
    `;
}

function rerenderSaves() {
    const container = document.getElementById('tab-saves');
    if (container && smGlobalState) {
        renderSaveList(smGlobalState.saves, container, smGlobalState);
    }
}

function goToSavePage(page) {
    const total = Array.isArray(smGlobalState?.saves) ? smGlobalState.saves.length : 0;
    const totalPages = Math.max(1, Math.ceil(total / saveListPageSize));
    const next = Math.min(Math.max(1, Number(page) || 1), totalPages);
    if (next === saveListPage) {
        // 页码未变时仅重置滚动到本页顶部
        const scroller = document.querySelector('#tab-saves .wg-save-list-scroll');
        if (scroller) scroller.scrollTop = 0;
        return;
    }
    saveListPage = next;
    rerenderSaves();
}

function applyPageJump(rawValue) {
    const page = parseInt(String(rawValue).trim(), 10);
    if (!Number.isFinite(page)) return;
    goToSavePage(page);
}

function handlePageAction(action, pageStr) {
    if (action === 'prev') goToSavePage(saveListPage - 1);
    else if (action === 'next') goToSavePage(saveListPage + 1);
    else if (action === 'goto') goToSavePage(Number(pageStr));
}

function handleSaveListChange(e) {
    if (e.target.classList?.contains('wg-page-size-select')) {
        const size = Number(e.target.value);
        if (SAVE_PAGE_SIZE_OPTIONS.includes(size) && size !== saveListPageSize) {
            saveListPageSize = size;
            saveListPage = 1;
            rerenderSaves();
        }
    } else if (e.target.classList?.contains('wg-page-jump-input')) {
        applyPageJump(e.target.value);
    }
}

/**
 * 处理存档卡片与分页点击
 */
async function handleSaveClick(e) {
    const pageBtn = e.target.closest('[data-page-action]');
    if (pageBtn && !pageBtn.disabled) {
        handlePageAction(pageBtn.dataset.pageAction, pageBtn.dataset.page);
        return;
    }

    const card = e.target.closest('.wg-save-card');
    if (!card) return;

    const saveId = card.dataset.saveId;
    const action = e.target.closest('button')?.dataset.action;
    if (!action) return;

    switch (action) {
        case 'load':
            loadSave(saveId);
            break;
        case 'rename':
            renameSave(saveId, card);
            break;
        case 'copy':
            await copySave(saveId);
            break;
        case 'delete': {
            const confirmed = await showConfirm('确定删除此存档吗？删除后可点击「撤销删除」恢复。', {
                title: '🗑️ 删除存档',
                danger: true
            });
            if (confirmed) {
                await deleteSave(saveId, card);
            }
            break;
        }
        case 'restore':
            await restoreSave(saveId, card);
            break;
    }
}

/**
 * 加载存档（跳转主窗口）
 */
function loadSave(saveId) {
    const worldId = smGlobalState?.currentGame?._id
        || smGlobalState?.currentGame?.id
        || smGlobalState?.currentGameId
        || new URLSearchParams(window.location.search).get('id')
        || 'dahuang-jiuqiu-v3';
    window.location.href = `main-window.html?saveId=${saveId}&world=${worldId}`;
}

/**
 * 复制存档
 */
async function copySave(saveId) {
    try {
        await saveApi.duplicate(saveId);
        showNotification('存档已复制');
        saveListPage = 1;
        await refreshSavesFromServer();
    } catch (err) {
        showError('复制存档失败：' + err.message);
    }
}

/**
 * 不刷新整页重新拉取存档列表，原地更新共享数组并重渲染当前页
 */
async function refreshSavesFromServer() {
    if (!smGlobalState) {
        location.reload();
        return;
    }
    try {
        const gameId = smGlobalState.currentGame?._id
            || smGlobalState.currentGame?.id
            || smGlobalState.currentGameId;
        const res = await saveApi.list({ gameId });
        const data = res?.data || res;
        const next = Array.isArray(data) ? data : (data?.saves || []);
        if (!Array.isArray(next)) throw new Error('存档列表格式异常');
        if (Array.isArray(smGlobalState.saves)) {
            smGlobalState.saves.splice(0, smGlobalState.saves.length, ...next);
        } else {
            smGlobalState.saves = next;
        }
        rerenderSaves();
    } catch (err) {
        console.warn('[SaveManager] 刷新存档列表失败，回退整页刷新:', err);
        location.reload();
    }
}

/**
 * 删除存档（软删除，支持撤销）
 */
async function deleteSave(saveId, cardElement) {
    try {
        await saveApi.softDelete(saveId);
        setCardDeleted(cardElement, true);
        showNotification('存档已删除，可点击撤销恢复');
    } catch (err) {
        showError('删除存档失败：' + err.message);
    }
}

/**
 * 恢复已软删除的存档
 */
async function restoreSave(saveId, cardElement) {
    try {
        await saveApi.restore(saveId);
        setCardDeleted(cardElement, false);
        showNotification('已撤销删除');
    } catch (err) {
        showError('恢复存档失败：' + err.message);
    }
}

// 记录每个卡片的撤销倒计时器
const deleteTimers = new Map();

/**
 * 切换存档卡片删除/恢复状态
 * 删除后启动 5 秒倒计时，超时后执行硬删除
 */
function setCardDeleted(cardElement, deleted) {
    cardElement.classList.toggle('wg-save-card-deleted', deleted);
    const actions = cardElement.querySelector('.wg-save-actions');
    if (!actions) return;
    const saveId = cardElement.dataset.saveId;

    // 清除已有定时器
    if (deleteTimers.has(saveId)) {
        clearInterval(deleteTimers.get(saveId).interval);
        clearTimeout(deleteTimers.get(saveId).timeout);
        deleteTimers.delete(saveId);
    }

    if (deleted) {
        let remaining = 5;
        const updateButton = () => {
            actions.innerHTML = `
                <span class="wg-save-deleted-label">🗑️ 已删除</span>
                <button class="wg-btn-secondary" data-action="restore">↩️ 撤销删除 (${remaining}s)</button>
            `;
        };
        updateButton();

        const interval = setInterval(() => {
            remaining -= 1;
            updateButton();
        }, 1000);

        const timeout = setTimeout(async () => {
            clearInterval(interval);
            deleteTimers.delete(saveId);
            try {
                await saveApi.delete(saveId);
                const saves = smGlobalState?.saves;
                if (Array.isArray(saves)) {
                    const idx = saves.findIndex(s => (s._id || s.id) === saveId);
                    if (idx >= 0) saves.splice(idx, 1);
                }
                rerenderSaves();
                showNotification('存档已彻底删除');
            } catch (err) {
                showError('彻底删除存档失败：' + err.message);
                // 失败后保留撤销入口，允许用户继续操作
            }
        }, 5000);

        deleteTimers.set(saveId, { interval, timeout });
    } else {
        actions.innerHTML = `
            <button class="wg-btn-continue" data-action="load">▶ 继续</button>
            <button class="wg-btn-secondary" data-action="rename">✏️ 改名</button>
            <button class="wg-btn-secondary" data-action="copy">📋 复制</button>
            <button class="wg-btn-danger" data-action="delete">🗑️ 删除</button>
        `;
    }
}

/**
 * 存档改名（内联编辑：名称变输入框，Enter 保存 / Esc 或失焦取消）
 * 2026-07-31 QMZ-20260731-004：存档同名无法区分——后端 saveApi.update 现成，补入口。
 * 注意：本页（world-entrance）才是用户实际使用的存档管理界面；
 * public/js/game/modules/game-save-panel.js 的同款按钮为旧界面保留。
 */
function renameSave(saveId, cardElement) {
    const nameEl = cardElement.querySelector('.wg-save-name');
    if (!nameEl) return;
    const oldName = nameEl.textContent;

    const input = document.createElement('input');
    input.type = 'text';
    input.value = oldName;
    input.className = 'wg-save-name-input';
    input.style.cssText = 'font:inherit;color:inherit;background:rgba(0,0,0,0.4);border:1px solid rgba(138,109,59,0.6);border-radius:4px;padding:2px 6px;width:100%;';
    nameEl.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const cancel = () => {
        if (done) return;
        done = true;
        input.replaceWith(nameEl);
    };
    const submit = async () => {
        if (done) return;
        done = true;
        const newName = input.value.trim();
        if (!newName || newName === oldName) {
            input.replaceWith(nameEl);
            return;
        }
        try {
            await saveApi.update(saveId, { name: newName });
            const target = (smGlobalState?.saves || []).find(s => (s._id || s.id) === saveId);
            if (target) target.name = newName;
            input.replaceWith(nameEl);
            nameEl.textContent = newName;
            showNotification('存档已改名');
        } catch (err) {
            showError('改名失败：' + err.message);
            input.replaceWith(nameEl);
        }
    };

    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submit();
        if (e.key === 'Escape') cancel();
    });
    input.addEventListener('blur', cancel);
}

// 工具函数
function formatDate(dateStr) {
    if (!dateStr) return '未知';
    const d = new Date(dateStr);
    return `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}-${d.getDate().toString().padStart(2, '0')}`;
}

function showNotification(msg) {
    showAlert(msg, { title: '提示' });
}

function showError(msg) {
    console.error('[SaveManager]', msg);
    showAlert('错误：' + msg, { title: '❌ 错误' });
}

function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

// 导出（供新游戏页签使用）
export { renderSaveList };
