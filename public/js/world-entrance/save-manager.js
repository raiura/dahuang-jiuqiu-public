/**
 * Save-Manager.js - 存档管理器
 * 职责：存档列表渲染、加载、删除、复制、新游戏创建
 */

import { saveApi, characterApi } from '../main-window/api.js';
import { showConfirm, showAlert } from '../common/custom-dialog.js';

// 模块级共享状态引用，供 loadSave 等无 globalState 参数的函数解析 canonical gameId
let smGlobalState = null;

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

/**
 * 渲染新游戏页签
 */
function renderNewGameTab(globalState, container) {
    const game = globalState.currentGame;
    const chapters = globalState.chapters || [];
    const characters = globalState.characters || [];
    const scenes = globalState.startScenes || globalState.scenes || [];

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
                ${characterOptions}
           </select>`
        : `<div class="wg-empty-state wg-empty-characters">
                <p>当前世界暂无可用角色</p>
                <button class="wg-btn-primary" onclick="window.location.href='settings.html?id=${globalState.currentGameId}&page=characters'">
                    ⚙️ 前往世界编辑器创建角色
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
            <select class="wg-select-world" id="newgame-scene">
                <option value="">自动选择...</option>
                ${scenes.map(s => `<option value="${s.sceneId}" ${s.isStartScene ? 'selected' : ''}>${s.isStartScene ? '⭐ ' : ''}${escapeHtml(s.sceneName)} ${s.parentPath ? '(' + s.parentPath + ')' : ''}</option>`).join('')}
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

    try {
        // 后端使用 game._id 作为外键，而非 slug
        const gameId = globalState.currentGame?._id
            || globalState.currentGame?.id
            || globalState.currentGameId;

        // 根据章节名与角色名生成存档名，避免全部显示为「新游戏」
        const chapterName = selectedCard?.querySelector('.wg-chapter-name')?.textContent?.trim() || '新游戏';
        const characterName = globalState.characters?.find(c => (c._id || c.id) === characterId)?.name || '';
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
 * 渲染存档列表
 */
function renderSaveList(saves, container, globalState) {
    if (!saves || saves.length === 0) {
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

    const html = saves.map(save => {
        const scene = save.currentScene || {};
        const sceneImage = scene.image || scene.background || '';
        const sceneIcon = scene.icon || '📍';
        const sceneName = scene.name || '未知场景';
        const sceneThumb = sceneImage
            ? `<div class="wg-save-scene-thumb" style="background-image: url('${escapeHtml(sceneImage)}')"></div>`
            : `<div class="wg-save-scene-thumb wg-save-scene-icon">${escapeHtml(sceneIcon)}</div>`;
        return `
        <div class="wg-save-card" data-save-id="${save._id}">
            ${sceneThumb}
            <div class="wg-save-info">
                <div class="wg-save-name">${escapeHtml(save.name || `存档 ${save._id.slice(-6)}`)}</div>
                <div class="wg-save-meta">
                    <span class="wg-save-time">📅 ${formatDate(save.createdAt)}</span>
                    <span class="wg-save-scene">📍 ${escapeHtml(sceneName)}</span>
                    <span class="wg-save-time-huangji">🕐 ${escapeHtml(save.currentTime?.display || '未知时辰')}</span>
                    <span class="wg-save-world-version">🌍 世界版本 v${save.worldVersion ?? '?'}</span>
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

    container.innerHTML = `<div class="wg-save-list">${html}</div>`;
}

/**
 * 处理存档卡片点击
 */
async function handleSaveClick(e) {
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
            await copySave(saveId, card);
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
async function copySave(saveId, cardElement) {
    try {
        await saveApi.duplicate(saveId);
        showNotification('存档已复制');
        // 刷新页面
        setTimeout(() => location.reload(), 500);
    } catch (err) {
        showError('复制存档失败：' + err.message);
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
                cardElement.remove();
                showNotification('存档已彻底删除');
                // 检查是否为空
                const list = document.querySelector('.wg-save-list');
                if (list && list.children.length === 0) {
                    location.reload();
                }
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
