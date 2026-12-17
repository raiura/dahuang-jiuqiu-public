/**
 * World-Entrance.js - 入口编排器
 * 职责：初始化、页签切换、全局事件绑定、错误边界
 */

import { saveApi, gameApi } from '../main-window/api.js';
import { getToken } from '../main-window/auth-helpers.js';
import { initSaveManager, initNewGameTab } from './save-manager.js';
import { initWorldLoader } from './world-loader.js';

// 全局状态（模块内闭包）
const state = {
    currentTab: 'saves',
    currentGameId: null,
    currentGame: null,
    saves: [],
    characters: [],
    scenes: [],
    startSceneRecommended: null,
    isLoading: false,
    error: null
};

/**
 * 初始化入口
 */
async function init() {
    const urlParams = new URLSearchParams(window.location.search);
    const gameId = urlParams.get('id') || urlParams.get('gameId') || 'dahuang-jiuqiu-v3';
    state.currentGameId = gameId;

    const token = getToken();
    if (!token) {
        redirectToLogin();
        return;
    }

    showLoading('tab-saves', '加载存档中...');

    try {
        // 必须先解析游戏对象，获取内部 _id（slug 与 _id 不一致）
        const gameRes = await loadGameInfo(gameId);
        const game = gameRes?.data || gameRes;
        if (!game) throw new Error('无法加载游戏信息');

        state.currentGame = game;
        state.currentGameId = gameId;

        // 后端角色/场景/存档均以 game._id 作为外键，而非 slug
        const dbGameId = game._id || game.id;

        const [savesRes, startScenesRes] = await Promise.all([
            loadSaves(dbGameId),
            loadStartScenes(dbGameId)
        ]);
        const saves = savesRes?.data || savesRes;
        state.saves = Array.isArray(saves) ? saves : [];
        // ★P3c：出生地候选单独一刀（可站 depth≥4 + opening 标记）⇒ 不与地理页全量 scenes 混用
        //   （world-loader 会用 worldApi.scenes 覆盖 state.scenes；故另存 startScenes）
        // ★B0（TD-20261217-WORLD-ENTRANCE-DEEP-P2）：推荐出生点也是同一接口的 data.recommended，
        //   旧 loadStartScenes 只回 scenes 把 recommended 丢了；现在连同 scenes 一起回。
        state.startScenes = Array.isArray(startScenesRes?.scenes) ? startScenesRes.scenes : [];
        state.startSceneRecommended = startScenesRes?.recommended || null;

        renderHeader(game);
        renderActions(game);
        initTabSwitching();
        initSaveManager(state);
        activateTab('saves');

        await initWorldLoader(state);
        initNewGameTab(state);
    } catch (err) {
        console.error('[WorldEntrance] init error:', err);
        showError('初始化失败：' + err.message);
    }
}

async function loadGameInfo(gameId) {
    try {
        const res = await gameApi.getBySlug(gameId);
        return res?.data || res;
    } catch (err) {
        try {
            const resolved = await gameApi.resolveId(gameId);
            const slug = resolved?.data?.slug || resolved?.slug;
            const res2 = await gameApi.getBySlug(slug);
            return res2?.data || res2;
        } catch (err2) {
            throw new Error('无法加载游戏信息：' + err.message);
        }
    }
}

async function loadSaves(gameId) {
    try {
        const res = await saveApi.list({ gameId });
        const data = res?.data || res;
        return Array.isArray(data) ? data : (data?.saves || []);
    } catch (err) {
        console.warn('[WorldEntrance] 存档加载失败:', err);
        return [];
    }
}

async function loadStartScenes(gameId) {
    try {
        // ★P3c：该 route 挂 verifyToken ⇒ 必须带 Bearer（旧实现裸 fetch ⇒ 恒 401 ⇒ 下拉恒空）
        const token = getToken();
        const base = window.APP_CONFIG?.API_BASE || '/api';
        const res = await fetch(`${base}/user/saves/start-scenes/${gameId}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
        const json = await res.json();
        const data = json?.data || {};
        return {
            scenes: Array.isArray(data.scenes) ? data.scenes : [],
            recommended: data.recommended || null
        };
    } catch (err) {
        console.warn('[WorldEntrance] 出生场景加载失败:', err);
        return { scenes: [], recommended: null };
    }
}

function activateTab(tabName) {
    document.querySelectorAll('.wg-tab-content').forEach(el => el.classList.add('hidden'));
    const target = document.getElementById(`tab-${tabName}`);
    if (target) {
        target.classList.remove('hidden');
        // 重置淡入动画：移除 → 强制重绘 → 添加
        target.style.animation = 'none';
        void target.offsetWidth; // 强制 reflow
        target.style.animation = '';
    }
    document.querySelectorAll('.wg-sidebar button').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    state.currentTab = tabName;
}

function initTabSwitching() {
    document.querySelectorAll('.wg-sidebar button').forEach(btn => {
        btn.addEventListener('click', () => activateTab(btn.dataset.tab));
    });
}

function renderHeader(game) {
    const header = document.getElementById('wg-header');
    if (!header || !game) return;

    // 优先使用最新存档的实时天象/场景数据
    const latestSave = state.saves.length > 0 ? state.saves[0] : null;
    const timeDisplay = latestSave?.currentTime?.display || '辰·巳刻';
    const scene = latestSave?.currentScene;
    const hexagramDisplay = scene?.hexagram?.symbol
        || scene?.hexagram
        || (scene?.name ? `📍 ${scene.name}` : '☰☳');

    header.innerHTML = `
        <div class="wg-hud-left">
            <span class="wg-world-name">🌍 ${escapeHtml(game.title || '未知世界')}</span>
        </div>
        <div class="wg-hud-center">
            <span class="wg-time-display">${escapeHtml(timeDisplay)}</span>
            <span class="wg-hexagram-display">${escapeHtml(hexagramDisplay)}</span>
        </div>
        <div class="wg-hud-right">
            <button class="wg-btn-icon" onclick="window.location.href='index.html'" title="返回书店">📚</button>
            <button class="wg-btn-icon" onclick="window.location.href='settings.html?id=${game._id || game.id}'" title="世界编辑器">⚙️</button>
        </div>
    `;
}

function renderActions(game) {
    const actions = document.getElementById('wg-actions');
    if (!actions) return;
    const latestSave = state.saves.length > 0 ? state.saves[0] : null;
    const continueBtn = document.getElementById('btn-continue');
    if (continueBtn) {
        if (latestSave) {
            continueBtn.disabled = false;
            continueBtn.dataset.saveId = latestSave._id;
            continueBtn.onclick = () => {
                window.location.href = `main-window.html?saveId=${latestSave._id}&world=${game._id || game.id || state.currentGameId}`;
            };
        } else {
            continueBtn.disabled = true;
        }
    }
    const newgameBtn = document.getElementById('btn-newgame');
    if (newgameBtn) {
        newgameBtn.onclick = () => activateTab('newgame');
    }
}

function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

function showError(msg) {
    const container = document.getElementById('wg-error-container');
    if (container) container.innerHTML = `<div class="wg-error">${escapeHtml(msg)}</div>`;
}

function showLoading(containerId, text) {
    const container = document.getElementById(containerId);
    if (container) {
        container.innerHTML = `<div class="wg-loading"><div class="wg-loading-spinner"></div><p>${escapeHtml(text)}</p></div>`;
    }
}

function redirectToLogin() {
    window.location.href = 'login.html?redirect=' + encodeURIComponent(window.location.href);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

export { init, activateTab, state };
