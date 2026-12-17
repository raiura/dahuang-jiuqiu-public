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
function openStartPointPicker({ allScenes, candidates, recommendedId, selectedId, triggerEl, onSelect }) {
    const existingModal = document.getElementById('newgame-startpoint-map-modal');
    if (existingModal) {
        if (typeof existingModal._wgPickmapClose === 'function') existingModal._wgPickmapClose();
        else existingModal.remove();
    }
    const allList = Array.isArray(allScenes) ? allScenes : [];
    const candidateList = Array.isArray(candidates) ? candidates : [];
    const candidateIds = new Set(candidateList.map(c => c.sceneId).filter(Boolean));
    const candidateById = new Map(candidateList.map(c => [c.sceneId, c]));
    const allById = new Map(allList.map(s => [s.sceneId, s]));
    const rootScene = allList.find(s => !s.parentRef) || allList.find(s => s.depth === 1) || allList[0] || null;
    const fallbackCandidate = candidateById.get(selectedId)
        || candidateById.get(recommendedId)
        || candidateList.find(c => c.isStartScene)
        || candidateList[0]
        || null;
    const fallbackScene = fallbackCandidate ? allById.get(fallbackCandidate.sceneId) : null;
    let currentParentId = fallbackScene?.parentRef || fallbackCandidate?.parentPath || '';
    if (!currentParentId) currentParentId = rootScene?.sceneId || '';
    if (!allById.has(currentParentId)) currentParentId = rootScene?.sceneId || '';
    let pendingId = null;

    const hasCandidateDescendant = (scene) => candidateList.some(c =>
        c.sceneId && c.sceneId !== scene.sceneId && c.sceneId.startsWith(scene.sceneId + '/')
    );
    const isRelevant = (scene) => candidateIds.has(scene.sceneId) || hasCandidateDescendant(scene);

    const modal = document.createElement('div');
    modal.id = 'newgame-startpoint-map-modal';
    modal.className = 'wg-pickmap-modal';
    modal.innerHTML = `
        <div class="wg-pickmap-dialog" role="dialog" aria-modal="true" aria-labelledby="newgame-pickmap-title">
            <div class="wg-pickmap-header">
                <div>
                    <h3 class="wg-pickmap-title" id="newgame-pickmap-title">🗺 选择出生点</h3>
                    <div class="wg-pickmap-breadcrumb" id="newgame-pickmap-breadcrumb"></div>
                </div>
                <button type="button" class="wg-pickmap-close" id="newgame-pickmap-close" aria-label="关闭地图选点">✕</button>
            </div>
            <div class="wg-pickmap-canvas" id="newgame-pickmap-canvas"></div>
            <div class="wg-pickmap-footer">
                <div class="wg-pickmap-preview" id="newgame-pickmap-preview"></div>
                <div class="wg-pickmap-actions">
                    <button type="button" class="wg-btn-secondary" id="newgame-pickmap-up">← 返回上级</button>
                    <button type="button" class="wg-btn-primary" id="newgame-pickmap-confirm" disabled>✓ 选这里</button>
                </div>
            </div>
        </div>`;
    document.body.appendChild(modal);

    const breadcrumbEl = modal.querySelector('#newgame-pickmap-breadcrumb');
    const canvasEl = modal.querySelector('#newgame-pickmap-canvas');
    const previewEl = modal.querySelector('#newgame-pickmap-preview');
    const upBtn = modal.querySelector('#newgame-pickmap-up');
    const confirmBtn = modal.querySelector('#newgame-pickmap-confirm');
    const closeBtn = modal.querySelector('#newgame-pickmap-close');

    const close = () => {
        document.removeEventListener('keydown', onKey);
        modal.remove();
        triggerEl?.focus?.();
    };
    modal._wgPickmapClose = close;
    const onKey = (e) => {
        if (e.key === 'Escape') {
            e.stopPropagation();
            close();
        }
    };
    document.addEventListener('keydown', onKey);

    const renderPreview = () => {
        const pending = candidateById.get(pendingId);
        if (!pending) {
            previewEl.textContent = '点击地图上的可出生地点，再按「选这里」';
            confirmBtn.disabled = true;
            return;
        }
        previewEl.innerHTML = `
            <strong>${escapeHtml(pending.sceneName || pending.sceneId)}</strong>
            <span class="wg-pickmap-preview-path">${escapeHtml(pending.parentPath || '')}</span>
            <span class="wg-startpoint-badges">${renderStartPointBadges(pending, recommendedId)}</span>`;
        confirmBtn.disabled = false;
    };

    const render = () => {
        canvasEl.classList.remove('is-grid');
        canvasEl.scrollTop = 0;
        const chain = [];
        let cursor = allById.get(currentParentId);
        const seen = new Set();
        while (cursor && !seen.has(cursor.sceneId)) {
            seen.add(cursor.sceneId);
            chain.unshift(cursor);
            cursor = cursor.parentRef ? allById.get(cursor.parentRef) : null;
        }
        breadcrumbEl.innerHTML = chain.map((s, i) => {
            const sep = i > 0 ? '<span class="wg-pickmap-sep" aria-hidden="true">›</span>' : '';
            return i === chain.length - 1
                ? `${sep}<span class="wg-pickmap-crumb is-current" aria-current="location">${escapeHtml(s.sceneName || s.sceneId)}</span>`
                : `${sep}<button type="button" class="wg-pickmap-crumb" data-startpoint-crumb="${escapeAttr(s.sceneId)}">${escapeHtml(s.sceneName || s.sceneId)}</button>`;
        }).join('');

        const parentScene = allById.get(currentParentId);
        upBtn.disabled = !parentScene?.parentRef;
        const children = allList.filter(s => s.parentRef === currentParentId && isRelevant(s));
        if (children.length === 0) {
            canvasEl.innerHTML = '<div class="wg-pickmap-empty">这里没有可继续进入的地点</div>';
            renderPreview();
            return;
        }

        // local x/y 是同一父级画布坐标：每层按本层 min-max 归一，避免跨层混坐标；
        // 缺坐标/重合时退化为等距格，不阻断地图选择。
        const pts = children.map(s => ({ s, x: Number(s.x), y: Number(s.y) }));
        const numeric = pts.every(p => Number.isFinite(p.x) && Number.isFinite(p.y));
        const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
        const minX = Math.min(...xs), maxX = Math.max(...xs);
        const minY = Math.min(...ys), maxY = Math.max(...ys);
        const useCoords = numeric && (maxX > minX || maxY > minY);
        const at = (p, i) => {
            if (!useCoords) return { left: 12 + (i % 4) * 25, top: 18 + Math.floor(i / 4) * 25 };
            return {
                left: 8 + ((p.x - minX) / (maxX - minX || 1)) * 84,
                top: 8 + ((p.y - minY) / (maxY - minY || 1)) * 84
            };
        };
        canvasEl.innerHTML = pts.map((p, i) => {
            const s = p.s;
            const candidate = candidateById.get(s.sceneId);
            const isCandidate = !!candidate;
            const hasChildren = allList.some(c => c.parentRef === s.sceneId && isRelevant(c));
            const pos = at(p, i);
            const nodeCls = [
                'wg-pickmap-node',
                isCandidate ? 'is-candidate' : 'is-parent',
                s.sceneId === selectedId ? 'is-current' : '',
                s.sceneId === pendingId ? 'is-pending' : ''
            ].filter(Boolean).join(' ');
            const attr = isCandidate
                ? `data-startpoint-candidate="${escapeAttr(s.sceneId)}"`
                : `data-startpoint-parent="${escapeAttr(s.sceneId)}"`;
            const badges = isCandidate
                ? `<span class="wg-pickmap-node-badges">${renderStartPointBadges(candidate, recommendedId)}</span>`
                : '<span class="wg-pickmap-node-sub">进入此区域 →</span>';
            return `
                <div class="wg-pickmap-pin" style="left:${pos.left}%;top:${pos.top}%">
                    <button type="button" class="${nodeCls}" ${attr}>
                        <span class="wg-pickmap-node-name">${escapeHtml(s.sceneName || s.sceneId)}</span>
                        ${badges}
                    </button>
                    ${hasChildren && isCandidate ? `<button type="button" class="wg-pickmap-drill" data-startpoint-parent="${escapeAttr(s.sceneId)}">下级 →</button>` : ''}
                </div>`;
        }).join('');
        // 坐标型绝对定位会随窄屏/密集层出界或互相盖住（P3 首轮）：量真实 bbox，
        // 任一出界或重叠就退到可滚动的自适应网格（仍可逐层导航/选择，不牺牲可用性）。
        const c = canvasEl.getBoundingClientRect();
        const rects = [...canvasEl.querySelectorAll('.wg-pickmap-node, .wg-pickmap-drill')]
            .map(el => el.getBoundingClientRect());
        let needsGrid = rects.some(r =>
            r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5
        );
        if (!needsGrid) {
            for (let i = 0; i < rects.length && !needsGrid; i += 1) {
                for (let j = i + 1; j < rects.length; j += 1) {
                    const a = rects[i], b = rects[j];
                    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5
                        && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5) {
                        needsGrid = true;
                        break;
                    }
                }
            }
        }
        if (needsGrid) canvasEl.classList.add('is-grid');
        renderPreview();
    };

    canvasEl.addEventListener('click', (e) => {
        const candidateBtn = e.target.closest('[data-startpoint-candidate]');
        if (candidateBtn && canvasEl.contains(candidateBtn)) {
            const id = candidateBtn.dataset.startpointCandidate;
            if (candidateIds.has(id)) {
                pendingId = id;
                render();
            }
            return;
        }
        const parentBtn = e.target.closest('[data-startpoint-parent]');
        if (parentBtn && canvasEl.contains(parentBtn)) {
            currentParentId = parentBtn.dataset.startpointParent;
            pendingId = null;
            render();
        }
    });
    breadcrumbEl.addEventListener('click', (e) => {
        const crumb = e.target.closest('[data-startpoint-crumb]');
        if (crumb && breadcrumbEl.contains(crumb)) {
            currentParentId = crumb.dataset.startpointCrumb;
            pendingId = null;
            render();
        }
    });
    upBtn.addEventListener('click', () => {
        const parentId = allById.get(currentParentId)?.parentRef;
        if (parentId && allById.has(parentId)) {
            currentParentId = parentId;
            pendingId = null;
            render();
        }
    });
    confirmBtn.addEventListener('click', () => {
        if (!pendingId || !candidateIds.has(pendingId)) return;
        onSelect(pendingId);
        close();
    });
    closeBtn.addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    render();
    closeBtn.focus();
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
