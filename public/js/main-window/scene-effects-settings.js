/**
 * 场景交互特效快速设置面板
 * 从主窗口菜单进入，可实时切换背景色调偏移、环境光照、天气粒子
 * 2026-07-08: 新增，支持游戏内快速调整
 */

import { state, setState } from './state.js?v=70';
import { settingsApi } from './api.js?v=70';
import { renderParticles } from './particle-background.js?v=70';

const SCENE_EFFECTS_STORAGE_KEY = 'dhjq.sceneEffects';

export const DEFAULT_SCENE_EFFECTS = {
    sceneTint: false,      // 背景色调偏移默认关闭（易被视为 bug）
    sceneLighting: true,   // 环境光照默认开启
    sceneParticles: true   // 天气粒子默认开启
};

const EFFECTS_META = [
    { key: 'sceneTint', label: '背景色调偏移', desc: '根据天象/气脉对背景 CG 应用色调偏移' },
    { key: 'sceneLighting', label: '环境光照效果', desc: '根据时辰模拟环境光覆盖' },
    { key: 'sceneParticles', label: '天气粒子效果', desc: '显示雨、雪、雾等天气粒子' }
];

let saveTimeout = null;

function getSceneEffects() {
    return { ...DEFAULT_SCENE_EFFECTS, ...(state.uiSettings?.sceneEffects || {}) };
}

export function getStoredSceneEffects() {
    try {
        const raw = localStorage.getItem(SCENE_EFFECTS_STORAGE_KEY);
        return raw ? { ...DEFAULT_SCENE_EFFECTS, ...JSON.parse(raw) } : { ...DEFAULT_SCENE_EFFECTS };
    } catch (e) {
        console.warn('[SceneEffectsSettings] 读取本地设置失败:', e);
        return { ...DEFAULT_SCENE_EFFECTS };
    }
}

function persistSceneEffects(effects) {
    try {
        localStorage.setItem(SCENE_EFFECTS_STORAGE_KEY, JSON.stringify(effects));
    } catch (e) {
        console.warn('[SceneEffectsSettings] 保存本地设置失败:', e);
    }
}

export function setSceneEffects(updates) {
    const next = { ...getSceneEffects(), ...updates };

    // 1. 更新 state，VRC 适配器会立即读取
    setState({
        uiSettings: {
            ...state.uiSettings,
            sceneEffects: next
        }
    });

    // 2. 立即生效：关闭的特效立刻清理，避免等下一条消息
    applySceneEffectsImmediately(next);

    // 3. 本地持久化
    persistSceneEffects(next);

    // 4. 防抖同步到后端
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => syncToBackend(next), 800);
}

function applySceneEffectsImmediately(effects) {
    const bgLayer = document.getElementById('background-layer');
    if (!bgLayer) return;

    if (!effects.sceneTint) {
        bgLayer.style.filter = 'none';
    }
    if (!effects.sceneLighting) {
        bgLayer.style.boxShadow = 'none';
    }
    if (!effects.sceneParticles) {
        renderParticles('clear');
    }
}

async function syncToBackend(effects) {
    try {
        await settingsApi.savePreferences({ features: effects });
        console.log('[SceneEffectsSettings] 已同步到后端:', effects);
    } catch (error) {
        console.warn('[SceneEffectsSettings] 同步到后端失败，已保留本地设置:', error.message);
    }
}

function renderPanel(container) {
    const effects = getSceneEffects();

    container.innerHTML = `
        <div class="stage-settings-panel">
            <div class="stage-settings-title">场景交互特效</div>
            <div class="stage-setting-desc" style="margin-bottom: 16px;">
                实时控制场景氛围效果，关闭后立即生效
            </div>

            ${EFFECTS_META.map(meta => `
                <div class="stage-setting-row" data-effect-key="${meta.key}">
                    <div class="stage-toggle-row">
                        <span class="stage-setting-label">${meta.label}</span>
                        <div class="stage-toggle-switch ${effects[meta.key] ? 'active' : ''}"
                             id="scene-effect-${meta.key}"></div>
                    </div>
                    <div class="stage-setting-desc">${meta.desc}</div>
                </div>
            `).join('')}
        </div>
    `;
}

function bindEvents(container) {
    EFFECTS_META.forEach(meta => {
        const toggle = container.querySelector(`#scene-effect-${meta.key}`);
        if (!toggle) return;

        toggle.addEventListener('click', () => {
            const current = getSceneEffects();
            const nextValue = !current[meta.key];
            toggle.classList.toggle('active', nextValue);
            setSceneEffects({ [meta.key]: nextValue });
        });
    });
}

export function loadSceneEffectsPanel(panelElement) {
    const container = panelElement?.querySelector('.panel-body') || panelElement;
    if (!container) return;

    // 若 state 尚未加载 sceneEffects，先用本地存储兜底
    const stored = getStoredSceneEffects();
    if (!state.uiSettings?.sceneEffects) {
        setState({
            uiSettings: {
                ...state.uiSettings,
                sceneEffects: stored
            }
        });
    }

    renderPanel(container);
    bindEvents(container);
}
