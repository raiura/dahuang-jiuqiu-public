/**
 * 主窗口顶部菜单面板（分层游戏菜单）
 * 先展示功能列表，点击“舞台设置”等再进入细节页
 */

import { state, setState } from './state.js?v=70';
import { closeAllPanels, togglePanel } from './interactions.js?v=70';
import { loadStageSettingsPanel } from './stage-settings.js?v=70';
import { loadUISettingsPanel } from './ui-settings.js?v=70';
import { loadSceneEffectsPanel } from './scene-effects-settings.js?v=70';
import { loadCharacterAutonomyPanel } from './character-autonomy-settings.js?v=70';
// ★2026-09-22 传音窗口（`TD-20260922-RENDEZVOUS` §九 未做项 1）——像"开个聊天窗口"
import { loadMessagePanel } from './message-window.js?v=70';
import { saveApi } from './api.js?v=70';

const MENU_ITEMS = [
    { id: 'resume', label: '▶ 继续游戏', icon: '▶', desc: '关闭菜单，回到对话' },
    { id: 'quick-save', label: '💾 快速保存', icon: '💾', desc: '保存当前进度' },
    { id: 'stage-settings', label: '🎭 舞台设置', icon: '🎭', desc: '调整角色站位、镜头、聚焦效果' },
    { id: 'ui-settings', label: '🖼️ 界面设置', icon: '🖼️', desc: '调整对话栏透明度、音频开关' },
    { id: 'scene-effects', label: '✨ 场景特效', icon: '✨', desc: '开关背景色调、光照、天气粒子' },
    // ★2026-09-21（雷定音「设置项要在主窗口的设置中开放出来」）：角色自主开关
    //   ★与「场景特效」的区别：特效是**前端渲染**偏好；本项是**后端行为**开关
    //     （决定爻变后是否由 AI 判定她的行动）⇒ 权威只在后端，面板每次现取后端并**写后回读核对**。
    { id: 'character-autonomy', label: '🧠 角色自主', icon: '🧠', desc: '让她在爻变后自己决定怎么走（由 AI 判定）' },
    // ★2026-09-22 雷定音「信物就是类似给个 QQ 号的性质，像是开个聊天窗口」⇒ 传音窗口
    { id: 'messages', label: '📨 传音', icon: '📨', desc: '收她传来的话（只收不发；换过传音号的人才传得来）' },
    { id: 'system-settings', label: '⚙️ 系统设置', icon: '⚙️', desc: '前往完整设置页面' },
    { id: 'world-entrance', label: '🌍 返回世界入口', icon: '🌍', desc: '返回故事选择界面' },
    { id: 'logout', label: '🚪 退出到标题', icon: '🚪', desc: '重新登录' }
];

let currentMenuView = 'main'; // 'main' | 'stage-settings' | 'ui-settings' | 'scene-effects' | 'character-autonomy'

function getContainer() {
    return document.querySelector('#panel-menu .panel-body');
}

function getHeaderTitle() {
    return document.querySelector('#panel-menu .panel-title');
}

export function showToast(message, type = 'info') {
    // 优先使用自定义弹窗，回退到简单 toast
    if (typeof window.showToast === 'function') {
        window.showToast(message, type);
        return;
    }
    const toast = document.createElement('div');
    toast.className = `game-menu-toast ${type}`;
    toast.textContent = message;
    toast.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);padding:10px 20px;background:rgba(20,20,35,0.95);border:1px solid rgba(138,109,59,0.4);border-radius:8px;color:#f5f2eb;z-index:10001;font-size:14px;';
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 2500);
}

export function renderMainMenu() {
    currentMenuView = 'main';
    const container = getContainer();
    const title = getHeaderTitle();
    if (!container) return;
    if (title) title.textContent = '☰ 菜单';

    const saveName = state.save?.name || '当前存档';

    container.innerHTML = `
        <div class="game-menu">
            <div class="game-menu-header">
                <div class="game-menu-save">${escapeHtml(saveName)}</div>
                <div class="game-menu-hint">选择一项功能</div>
            </div>
            <div class="game-menu-list">
                ${MENU_ITEMS.map(item => `
                    <button class="game-menu-item" data-menu-id="${item.id}">
                        <span class="game-menu-icon">${item.icon}</span>
                        <span class="game-menu-label">${item.label}</span>
                        <span class="game-menu-desc">${item.desc}</span>
                    </button>
                `).join('')}
            </div>
        </div>
    `;

    container.querySelectorAll('.game-menu-item').forEach(btn => {
        btn.addEventListener('click', () => handleMenuAction(btn.dataset.menuId));
    });
}

export function renderStageSettingsSubmenu() {
    currentMenuView = 'stage-settings';
    const container = getContainer();
    const title = getHeaderTitle();
    if (!container) return;
    if (title) title.textContent = '← 舞台设置';

    container.innerHTML = '';

    // 返回按钮
    const backBtn = document.createElement('button');
    backBtn.className = 'game-menu-back';
    backBtn.innerHTML = '<span>←</span> 返回菜单';
    backBtn.addEventListener('click', () => renderMainMenu());
    container.appendChild(backBtn);

    // 独立容器渲染舞台设置细节，避免覆盖返回按钮
    const settingsWrapper = document.createElement('div');
    settingsWrapper.className = 'stage-settings-wrapper';
    container.appendChild(settingsWrapper);

    loadStageSettingsPanel(settingsWrapper);
}

export function renderUISettingsSubmenu() {
    currentMenuView = 'ui-settings';
    const container = getContainer();
    const title = getHeaderTitle();
    if (!container) return;
    if (title) title.textContent = '← 界面设置';

    container.innerHTML = '';

    const backBtn = document.createElement('button');
    backBtn.className = 'game-menu-back';
    backBtn.innerHTML = '<span>←</span> 返回菜单';
    backBtn.addEventListener('click', () => renderMainMenu());
    container.appendChild(backBtn);

    const settingsWrapper = document.createElement('div');
    settingsWrapper.className = 'stage-settings-wrapper';
    container.appendChild(settingsWrapper);

    loadUISettingsPanel(settingsWrapper);
}

export function renderSceneEffectsSubmenu() {
    currentMenuView = 'scene-effects';
    const container = getContainer();
    const title = getHeaderTitle();
    if (!container) return;
    if (title) title.textContent = '← 场景特效';

    container.innerHTML = '';

    const backBtn = document.createElement('button');
    backBtn.className = 'game-menu-back';
    backBtn.innerHTML = '<span>←</span> 返回菜单';
    backBtn.addEventListener('click', () => renderMainMenu());
    container.appendChild(backBtn);

    const settingsWrapper = document.createElement('div');
    settingsWrapper.className = 'stage-settings-wrapper';
    container.appendChild(settingsWrapper);

    loadSceneEffectsPanel(settingsWrapper);
}

/**
 * 「角色自主」子菜单（2026-09-21 · 雷定音开放为玩家可设）
 * ★与 `renderSceneEffectsSubmenu` 同构；差别只在挂载的面板模块与标题。
 */
export function renderCharacterAutonomySubmenu() {
    currentMenuView = 'character-autonomy';
    const container = getContainer();
    const title = getHeaderTitle();
    if (!container) return;
    if (title) title.textContent = '← 角色自主';

    container.innerHTML = '';

    const backBtn = document.createElement('button');
    backBtn.className = 'game-menu-back';
    backBtn.innerHTML = '<span>←</span> 返回菜单';
    backBtn.addEventListener('click', () => renderMainMenu());
    container.appendChild(backBtn);

    const settingsWrapper = document.createElement('div');
    settingsWrapper.className = 'stage-settings-wrapper';
    container.appendChild(settingsWrapper);

    // ★异步：面板打开时**现取后端**并做回读核对（见该模块头注）
    loadCharacterAutonomyPanel(settingsWrapper);
}

/**
 * 「传音」子菜单（2026-09-22 · 雷定音「像是开个聊天窗口」）
 * ★与 `renderCharacterAutonomySubmenu` 同构（同 class 复用 ⇒ 零新样式面）。
 */
export function renderMessageSubmenu() {
    currentMenuView = 'messages';
    const container = getContainer();
    const title = getHeaderTitle();
    if (!container) return;
    if (title) title.textContent = '← 传音';

    container.innerHTML = '';

    const backBtn = document.createElement('button');
    backBtn.className = 'game-menu-back';
    backBtn.innerHTML = '<span>←</span> 返回菜单';
    backBtn.addEventListener('click', () => renderMainMenu());
    container.appendChild(backBtn);

    const wrapper = document.createElement('div');
    wrapper.className = 'stage-settings-wrapper';
    container.appendChild(wrapper);

    // ★异步：面板打开时**现取后端**（未到的信后端就不返回）
    loadMessagePanel(wrapper);
}

async function handleMenuAction(id) {
    switch (id) {
        case 'resume':
            closeAllPanels();
            break;
        case 'quick-save':
            await handleQuickSave();
            break;
        case 'stage-settings':
            renderStageSettingsSubmenu();
            break;
        case 'ui-settings':
            renderUISettingsSubmenu();
            break;
        case 'scene-effects':
            renderSceneEffectsSubmenu();
            break;
        case 'character-autonomy':
            renderCharacterAutonomySubmenu();
            break;
        case 'messages':
            renderMessageSubmenu();
            break;
        case 'system-settings': {
            // ★G-4a：游戏内「系统设置」必须带当前世界 id（旧 V1 直达 settings.html 无 id ⇒ 落到「创建新世界」）
            //   权威：settings-core 用 ?id= 走 GET /games/:id/edit（_id 或 slug 均可）；优先 gameId，退回 gameSlug
            const gid = state.gameId || state.gameSlug || '';
            // ★绝对路径：main-window 在 /public/ 下，相对 settings.html 会落到 /public/settings.html（404）
            window.location.href = '/settings.html' + (gid ? '?id=' + encodeURIComponent(gid) : '');
            break;
        }
        case 'world-entrance':
            window.location.href = 'world-entrance.html?id=' + encodeURIComponent(state.gameSlug || state.gameId || 'dahuang');
            break;
        case 'logout':
            localStorage.removeItem('galgame_token');
            localStorage.removeItem('galgame_user_id');
            window.location.href = 'login.html';
            break;
    }
}

async function handleQuickSave() {
    if (!state.saveId || !state.save) {
        showToast('当前没有可保存的存档', 'error');
        return;
    }
    try {
        await saveApi.update(state.saveId, { data: state.save.data });
        showToast('💾 已快速保存', 'success');
    } catch (err) {
        console.error('[MenuPanel] 快速保存失败:', err);
        showToast('快速保存失败：' + (err.message || '未知错误'), 'error');
    }
}

function escapeHtml(text) {
    if (text == null) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * 重置菜单视图：每次打开菜单时回到主列表
 */
export function resetMenuView() {
    currentMenuView = 'main';
}
