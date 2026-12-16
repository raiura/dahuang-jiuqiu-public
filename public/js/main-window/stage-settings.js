/**
 * 舞台设置面板
 * 将 prototypes/stage-prototype.html 中的设置面板迁移到生产代码
 * 通过菜单面板 (#panel-menu) 访问
 */

import { state, setState } from './state.js?v=69';
import { renderCharacters } from './renderer.js?v=69';
import { settingsApi } from './api.js?v=69';

const STAGE_SETTINGS_IDS = {
    layoutMode: 'stage-layout-mode',
    distanceScaler: 'stage-distance-scaler',
    zoomFactor: 'stage-zoom-factor',
    offsetX: 'stage-offset-x',
    offsetY: 'stage-offset-y',
    autoThreshold: 'stage-auto-threshold',
    autoMood: 'stage-auto-mood',
    focusToggle: 'stage-focus-toggle',
    focusIntensity: 'stage-focus-intensity',
    animToggle: 'stage-anim-toggle',
    suppressAuraToggle: 'stage-suppress-aura-toggle'
};

const STAGE_SETTINGS_STORAGE_KEY = 'dhjq.stageSettings';

export const DEFAULT_SETTINGS = {
    layoutMode: 'auto',
    distanceScaler: 1.0,
    zoomFactor: 1.0,
    autoThreshold: 5,
    autoSceneMood: 'none',
    focusEnabled: true,
    focusIntensity: 7,
    animEnabled: true,
    suppressAuraOnFocus: true,
    offsetX: 0,
    offsetY: 0
};

let saveTimeout = null;

function getSettings() {
    return { ...DEFAULT_SETTINGS, ...(state.stageSettings || {}) };
}

export function getStoredStageSettings() {
    try {
        const raw = localStorage.getItem(STAGE_SETTINGS_STORAGE_KEY);
        return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_SETTINGS };
    } catch (e) {
        console.warn('[StageSettings] 读取本地舞台设置失败:', e);
        return { ...DEFAULT_SETTINGS };
    }
}

function persistStageSettings(settings) {
    try {
        // 2026-07-08: 本地存储也排除 autoSceneMood，避免测试参数污染持久化设置
        const { autoSceneMood, ...persistSettings } = settings;
        localStorage.setItem(STAGE_SETTINGS_STORAGE_KEY, JSON.stringify(persistSettings));
    } catch (e) {
        console.warn('[StageSettings] 保存本地舞台设置失败:', e);
    }
}

async function syncStageSettingsToBackend(settings) {
    // 同步到后端时排除 autoSceneMood：该字段仅为本地测试，不应污染持久化设置
    const { autoSceneMood, ...persistSettings } = settings;
    try {
        await settingsApi.savePreferences({ stageSettings: persistSettings });
        console.log('[StageSettings] 已同步到后端:', persistSettings);
    } catch (error) {
        console.warn('[StageSettings] 同步到后端失败，已保留本地设置:', error.message);
    }
}

function setStageSettings(updates) {
    const next = { ...getSettings(), ...updates };
    setState({ stageSettings: next });
    // 应用到舞台：重新渲染当前角色以触发 StageManager 更新
    renderCharacters(state.characters);

    // 2026-07-08: 锁定设置：本地持久化 + 防抖同步后端
    persistStageSettings(next);
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => syncStageSettingsToBackend(next), 800);
}

function renderPanel(container) {
    const settings = getSettings();

    container.innerHTML = `
        <div class="stage-settings-panel">
            <div class="stage-settings-title">舞台设置</div>

            <div class="stage-setting-row">
                <div class="stage-setting-label">布局模式</div>
                <div class="stage-radio-group" id="${STAGE_SETTINGS_IDS.layoutMode}-group">
                    <label><input type="radio" name="stageLayoutMode" value="equal" ${settings.layoutMode === 'equal' ? 'checked' : ''}><span>等距</span></label>
                    <label><input type="radio" name="stageLayoutMode" value="weight" ${settings.layoutMode === 'weight' ? 'checked' : ''}><span>权重</span></label>
                    <label><input type="radio" name="stageLayoutMode" value="auto" ${settings.layoutMode === 'auto' ? 'checked' : ''}><span>自动</span></label>
                </div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-setting-label">人物距离</div>
                <div class="stage-setting-desc">调整角色之间的站位间距</div>
                <div class="stage-slider-row">
                    <span class="stage-slider-label">近</span>
                    <input type="range" id="${STAGE_SETTINGS_IDS.distanceScaler}" min="0.5" max="1.5" step="0.05" value="${settings.distanceScaler}">
                    <span class="stage-slider-label">远</span>
                    <span class="stage-slider-value" id="${STAGE_SETTINGS_IDS.distanceScaler}-val">${settings.distanceScaler.toFixed(2)}x</span>
                </div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-setting-label">镜头推近</div>
                <div class="stage-setting-desc">拉近/推远所有角色 CG（独立于站位间距）</div>
                <div class="stage-slider-row">
                    <span class="stage-slider-label">远</span>
                    <!-- 2026-07-08: 镜头推近上限从 1.2 放宽到 2.5，满足更近的特写需求 -->
                    <input type="range" id="${STAGE_SETTINGS_IDS.zoomFactor}" min="0.5" max="2.5" step="0.05" value="${settings.zoomFactor}">
                    <span class="stage-slider-label">近</span>
                    <span class="stage-slider-value" id="${STAGE_SETTINGS_IDS.zoomFactor}-val">${settings.zoomFactor.toFixed(2)}x</span>
                </div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-setting-label">水平偏移</div>
                <div class="stage-slider-row">
                    <span class="stage-slider-label">左</span>
                    <!-- [PROTOTYPE-v2.0] 世界坐标偏移范围从 ±500 扩大到 ±1500，匹配原型参数 -->
                    <input type="range" id="${STAGE_SETTINGS_IDS.offsetX}" min="-1500" max="1500" step="1" value="${settings.offsetX}">
                    <span class="stage-slider-label">右</span>
                    <span class="stage-slider-value" id="${STAGE_SETTINGS_IDS.offsetX}-val">${settings.offsetX}px</span>
                </div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-setting-label">垂直偏移</div>
                <div class="stage-slider-row">
                    <span class="stage-slider-label">上</span>
                    <!-- [PROTOTYPE-v2.0] 世界坐标偏移范围从 ±500 扩大到 ±1500，匹配原型参数 -->
                    <input type="range" id="${STAGE_SETTINGS_IDS.offsetY}" min="-1500" max="1500" step="1" value="${settings.offsetY}">
                    <span class="stage-slider-label">下</span>
                    <span class="stage-slider-value" id="${STAGE_SETTINGS_IDS.offsetY}-val">${settings.offsetY}px</span>
                </div>
            </div>

            <div class="stage-setting-row" id="${STAGE_SETTINGS_IDS.autoThreshold}-row" style="display: ${settings.layoutMode === 'auto' ? 'block' : 'none'};">
                <div class="stage-setting-label">自动切换人数阈值</div>
                <div class="stage-setting-desc">人数≥阈值时强制等距布局</div>
                <div class="stage-slider-row">
                    <span class="stage-slider-label">3</span>
                    <input type="range" id="${STAGE_SETTINGS_IDS.autoThreshold}" min="3" max="8" step="1" value="${settings.autoThreshold}">
                    <span class="stage-slider-label">8</span>
                    <span class="stage-slider-value" id="${STAGE_SETTINGS_IDS.autoThreshold}-val">${settings.autoThreshold}</span>
                </div>
            </div>

            <!-- 2026-07-08: 模拟场景氛围仅为内部测试功能，不再对玩家暴露，避免覆盖真实交互状态 -->
            <div class="stage-setting-row" id="${STAGE_SETTINGS_IDS.autoMood}-row" style="display: none;">
                <div class="stage-setting-label">模拟场景氛围（内部测试）</div>
                <div class="stage-radio-group" id="${STAGE_SETTINGS_IDS.autoMood}-group">
                    <label><input type="radio" name="stageAutoMood" value="none" checked><span>无</span></label>
                </div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-toggle-row">
                    <span class="stage-setting-label">发言聚焦效果</span>
                    <div class="stage-toggle-switch ${settings.focusEnabled ? 'active' : ''}" id="${STAGE_SETTINGS_IDS.focusToggle}"></div>
                </div>
                <div class="stage-setting-desc">发言时其他角色变暗并去色</div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-setting-label">聚焦强度</div>
                <div class="stage-slider-row">
                    <span class="stage-slider-label">轻</span>
                    <input type="range" id="${STAGE_SETTINGS_IDS.focusIntensity}" min="1" max="10" step="1" value="${settings.focusIntensity}">
                    <span class="stage-slider-label">重</span>
                    <span class="stage-slider-value" id="${STAGE_SETTINGS_IDS.focusIntensity}-val">${settings.focusIntensity}</span>
                </div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-toggle-row">
                    <span class="stage-setting-label">入场动画</span>
                    <div class="stage-toggle-switch ${settings.animEnabled ? 'active' : ''}" id="${STAGE_SETTINGS_IDS.animToggle}"></div>
                </div>
                <div class="stage-setting-desc">开启 fadeSlideIn / fadeSlideOut 过渡</div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-toggle-row">
                    <span class="stage-setting-label">聚焦压制光晕</span>
                    <div class="stage-toggle-switch ${settings.suppressAuraOnFocus ? 'active' : ''}" id="${STAGE_SETTINGS_IDS.suppressAuraToggle}"></div>
                </div>
                <div class="stage-setting-desc">聚焦时用金色辉光替换缘相光晕</div>
            </div>
        </div>
    `;
}

function bindEvents(container) {
    // 布局模式
    container.querySelectorAll(`input[name="stageLayoutMode"]`).forEach(radio => {
        radio.addEventListener('change', () => {
            const layoutMode = container.querySelector('input[name="stageLayoutMode"]:checked')?.value || 'auto';
            container.querySelector(`#${STAGE_SETTINGS_IDS.autoThreshold}-row`).style.display = layoutMode === 'auto' ? 'block' : 'none';
            // 2026-07-08: 模拟场景氛围行始终隐藏，不再响应布局模式切换
            setStageSettings({ layoutMode });
        });
    });

    // 滑杆
    bindSlider(container, STAGE_SETTINGS_IDS.distanceScaler, (v) => ({ distanceScaler: parseFloat(v) }), (v) => `${parseFloat(v).toFixed(2)}x`);
    bindSlider(container, STAGE_SETTINGS_IDS.zoomFactor, (v) => ({ zoomFactor: parseFloat(v) }), (v) => `${parseFloat(v).toFixed(2)}x`);
    bindSlider(container, STAGE_SETTINGS_IDS.offsetX, (v) => ({ offsetX: parseInt(v, 10) }), (v) => `${parseInt(v, 10)}px`);
    bindSlider(container, STAGE_SETTINGS_IDS.offsetY, (v) => ({ offsetY: parseInt(v, 10) }), (v) => `${parseInt(v, 10)}px`);
    bindSlider(container, STAGE_SETTINGS_IDS.autoThreshold, (v) => ({ autoThreshold: parseInt(v, 10) }), (v) => `${parseInt(v, 10)}`);
    bindSlider(container, STAGE_SETTINGS_IDS.focusIntensity, (v) => ({ focusIntensity: parseInt(v, 10) }), (v) => `${parseInt(v, 10)}`);

    // 2026-07-08: 模拟场景氛围事件绑定已移除，不再允许玩家修改该测试参数

    // 开关
    bindToggle(container, STAGE_SETTINGS_IDS.focusToggle, 'focusEnabled');
    bindToggle(container, STAGE_SETTINGS_IDS.animToggle, 'animEnabled');
    bindToggle(container, STAGE_SETTINGS_IDS.suppressAuraToggle, 'suppressAuraOnFocus');
}

function bindSlider(container, id, updater, formatter) {
    const slider = container.querySelector(`#${id}`);
    const valEl = container.querySelector(`#${id}-val`);
    if (!slider) return;

    slider.addEventListener('input', () => {
        if (valEl) valEl.textContent = formatter(slider.value);
    });

    slider.addEventListener('change', () => {
        setStageSettings(updater(slider.value));
    });
}

function bindToggle(container, id, key) {
    const toggle = container.querySelector(`#${id}`);
    if (!toggle) return;

    toggle.addEventListener('click', () => {
        toggle.classList.toggle('active');
        const active = toggle.classList.contains('active');
        setStageSettings({ [key]: active });
    });
}

/**
 * 加载舞台设置面板到菜单面板
 * @param {HTMLElement} panelElement - #panel-menu 元素
 */
export function loadStageSettingsPanel(panelElement) {
    // 支持直接传入容器（子页面模式）或带 .panel-body 的面板元素
    const container = panelElement?.querySelector('.panel-body') || panelElement;
    if (!container) return;

    // 2026-07-08: 若 state 尚未加载舞台设置，用本地存储兜底（实现参数锁定）
    if (!state.stageSettings) {
        const stored = getStoredStageSettings();
        setState({ stageSettings: stored });
        console.log('[StageSettings] 从本地存储恢复舞台设置:', stored);
    }

    renderPanel(container);
    bindEvents(container);
}

/**
 * 从 state.stageSettings 同步 UI（面板重新打开时调用）
 */
export function syncStageSettingsUI(panelElement) {
    loadStageSettingsPanel(panelElement);
}
