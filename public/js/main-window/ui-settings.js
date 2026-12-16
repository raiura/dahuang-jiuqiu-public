/**
 * 界面设置面板
 * 菜单面板子页面：对话栏透明度、音频占位开关
 * 参考 stage-settings.js 模式
 */

import { state, setState } from './state.js?v=69';
// ★TD-20261019-MOVE-QMZ C1.5：旁白档的**最后一段接线**。
//   现状：`voice-service.js` 的档位变量在 `init()` 时读一次 `state.uiSettings`
//   （旁白档 `voiceNarratorEnabled` 早已被读、也早已在 `playSegment` 里分流）⇒
//   ★缺的不是"档位没有"，而是"翻转开关后没人通知播放器"：旧行为要刷新页面才生效。
//   ⇒ 这里在 `applyUISettings` 末尾调一次既有的 `refreshSettings()`（本来就 export 的），
//     不新建通道、不改 voice-service 的判定逻辑。
import { refreshSettings as refreshVoiceSettings } from './voice-service.js?v=69';
// ★★V-24 P2 W-6（TD-20261214-V24-P2）：快捷动作编辑器 —— 增删改四条（Q4 定音：localStorage，不进存档）。
//   本面板此前四份全是"开关/滑杆"，这是**第一个列表编辑器**（INV-V24-P1 §5.3 / §八 B-10）；
//   编辑后立即 `setQuickActions` ⇒ 落盘 + 重绘主窗口动作条（同一份数据，不另存第二份）。
import {
    getQuickActions, setQuickActions, DEFAULT_QUICK_ACTIONS, MAX_QUICK_ACTIONS, MAX_QUICK_ACTION_LEN
} from './quick-actions.js?v=69';
// ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-4/B-5）：结束/邀约动作句编辑器（localStorage 同 V-24 体例：指定快捷动作一条 or 自定义）。
//   · 提示文案/候选/硬校验/默认句全部住 `closing-action.js`（单源；本文件不写死任何动作句字面）；
//   · 兜底句不在可编辑面（只在说明里只读列出）。
import {
    CLOSING_ACTION_HINT, FALLBACK_ACTION, MAX_CLOSING_ACTION_LEN,
    buildClosingActionCandidates, getClosingActionSettings, resolveClosingAction,
    setClosingActionSetting, resetClosingActionSetting
} from './closing-action.js?v=69';

const UI_STORAGE_KEY = 'dhjq.uiSettings';

// ══════════════════════════════════════════════════════════════════════════
// ★★P2-A（2026-10-19 雷实测）· 开关的**视觉状态**同步
//
// 【雷的原话】「前端显示是**被关掉了，而且我点击没反应好像还打不开了**。」
//
// 【真因（真浏览器实测，不是猜）】点击链路本身是**通的** ——
//   `click ⇒ setUISettings ⇒ state.uiSettings / localStorage 都翻`，配音也随之生效。
//   坏的是**画面**：`active` 类只在 `renderPanel()` 里写一次（= 打开面板那一刻），
//   点击之后**没有任何地方**再改它 ⇒ 开关永远停在上次渲染时的样子：
//     · 先前翻过一次（值变 false）⇒ 再打开面板时画成"关"，之后怎么点都还是"关"；
//     · 玩家看到的就是"点了没反应 / 打不开"，而库里其实已经翻了好几轮。
//   ⇒ 这不是"开关没接线"，是**没有回显**（写多读少：状态写了，DOM 没读）。
//
// 【修法】把"状态 → 画面"收成**一处**（`applyToggleVisual`），
//   由 `applyUISettings`（设置变化的唯一汇合点）统一调用 —— 启动读档、面板点击、
//   将来任何新入口都会经过这里，不会出现"某个入口忘了同步"。
//   ★不给每个开关的 click 里各写一遍：那是第二份判据，早晚漏一处。
//
// 【放弃了什么】"点击后重渲染整个面板"（`renderPanel(container)`）——
//   能顺手修好画面，但会重建 DOM ⇒ 焦点/滚动位置/滑块的拖拽中状态全丢
//   （玩家正在拖透明度时点一下别处就跳回顶）。故只改那一枚开关自己的类与 aria。
// ══════════════════════════════════════════════════════════════════════════
// ==UI_SETTINGS_PURE_BEGIN==
/**
 * 把"开/关"贴到一枚开关元素上（★本模块唯一的"状态 → 画面"实现）
 *
 * @param {HTMLElement|null} el  `.stage-toggle-switch` 元素（可能不存在：面板没开）
 * @param {boolean} enabled     权威状态（来自 `getSettings()`）
 * @returns {boolean} 实际贴上去的值（元素不存在时只回值，不改画面）
 */
function applyToggleVisual(el, enabled) {
    const on = enabled !== false;      // 缺省 = 开（与 DEFAULT_UI_SETTINGS 同口径）
    if (!el || typeof el !== 'object') return on;
    if (el.classList && typeof el.classList.toggle === 'function') {
        el.classList.toggle('active', on);
    }
    if (typeof el.setAttribute === 'function') {
        el.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    // 悬停提示也要跟着变：标题写着"已开启"而灯是关的，是另一种"自相矛盾"
    el.title = on ? '已开启（点击关闭）' : '已关闭（点击开启）';
    return on;
}
// ==UI_SETTINGS_PURE_END==

const UI_SETTINGS_IDS = {
    dialogueOpacity: 'ui-dialogue-opacity',
    scriptwriterMode: 'ui-scriptwriter-mode',
    bgmToggle: 'ui-bgm-toggle',
    seToggle: 'ui-se-toggle',
    voiceToggle: 'ui-voice-toggle',
    voiceNarratorToggle: 'ui-voice-narrator-toggle',
    // ★V-24 P2 W-6：快捷动作编辑器（列表）
    quickActionsEditor: 'ui-quick-actions-editor',
    quickActionsAdd: 'ui-quick-actions-add',
    quickActionsReset: 'ui-quick-actions-reset',
    // ★★B3（令 B-4）：结束/邀约动作句编辑器（可指定快捷动作一条 or 自定义；兜底不可改）
    closingActionEndSelect: 'ui-closing-action-end-select',
    closingActionEndInput: 'ui-closing-action-end-input',
    closingActionEndError: 'ui-closing-action-end-error',
    closingActionInviteSelect: 'ui-closing-action-invite-select',
    closingActionInviteInput: 'ui-closing-action-invite-input',
    closingActionInviteError: 'ui-closing-action-invite-error'
};

export const DEFAULT_UI_SETTINGS = {
    dialogueOpacity: 0.72,
    scriptwriterMode: 'auto',
    bgmEnabled: true,
    seEnabled: true,
    voiceEnabled: true,
    voiceNarratorEnabled: true
};

function getSettings() {
    return { ...DEFAULT_UI_SETTINGS, ...(state.uiSettings || {}) };
}

export function setUISettings(updates) {
    const next = { ...getSettings(), ...updates };
    setState({ uiSettings: next });
    persistUISettings(next);
    applyUISettings(next);
}

export function getStoredUISettings() {
    try {
        const raw = localStorage.getItem(UI_STORAGE_KEY);
        return raw ? { ...DEFAULT_UI_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_UI_SETTINGS };
    } catch (e) {
        console.warn('[UISettings] 读取本地设置失败:', e);
        return { ...DEFAULT_UI_SETTINGS };
    }
}

function persistUISettings(settings) {
    try {
        localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(settings));
    } catch (e) {
        console.warn('[UISettings] 保存本地设置失败:', e);
    }
}

export function applyUISettings(settings = getSettings()) {
    const layer = document.getElementById('dialogue-layer');
    if (layer) {
        layer.style.setProperty('--dialogue-bg-opacity', String(settings.dialogueOpacity));
        // 直接设置内联背景色，绕过 CSS 变量重计算延迟与 backdrop-filter 的视觉稀释
        // 颜色值与 public/css/main-window/variables.css 中的 --dialogue-bg-base 保持一致
        layer.style.backgroundColor = `rgba(5, 5, 15, ${settings.dialogueOpacity})`;
    }
    // 音频占位：未来在此处读取 settings.bgmEnabled / seEnabled / voiceEnabled
    // ★C1.5：配音两档（角色 / 旁白）**当即生效** —— 翻转开关不必再刷新页面。
    //   为什么放在 applyUISettings 而不是各个开关的 click 里：applyUISettings 是"设置变了"的
    //   唯一汇合点（启动读档、面板点击、将来更多入口都走这里）⇒ 在这里接线不会漏掉入口。
    try {
        refreshVoiceSettings();
    } catch (e) {
        console.warn('[UISettings] 刷新配音档位失败（静默降级）:', e && e.message);
    }
    // ★★P2-A：**画面**也必须在这里跟着翻（见本文件上方 `applyToggleVisual` 头注）。
    //   与上一行同一个理由：这是唯一汇合点。★面板没开时元素不存在 ⇒ 静默跳过（不是错误）。
    try {
        syncVoiceToggleVisuals(settings);
    } catch (e) {
        console.warn('[UISettings] 同步开关外观失败（静默降级）:', e && e.message);
    }
}

/**
 * ★P2-A · 把两档配音开关的**外观**对齐到当前设置（导出：供探针/测试直接调用）
 *
 * 为什么只同步配音两档、不同步 BGM/SE：那两枚在 HTML 里带 `disabled`（开发中占位），
 *   本来就不接受点击，也没有"状态变了画面没变"的问题 —— 不顺手改它们，是"只治这次的病"。
 */
export function syncVoiceToggleVisuals(settings = getSettings()) {
    const byId = typeof document !== 'undefined' ? (id) => document.getElementById(id) : () => null;
    applyToggleVisual(byId(UI_SETTINGS_IDS.voiceToggle), settings.voiceEnabled);
    applyToggleVisual(byId(UI_SETTINGS_IDS.voiceNarratorToggle), settings.voiceNarratorEnabled);
}

// ══════════════════════════════════════════════════════════════════════════
// ★★V-24 P2 W-6：快捷动作编辑器（本面板第一个"列表编辑器"）
//   · 形状：每行「文本框 + ✕」，底部「＋ 增加一条 / 恢复默认四条」；
//   · 约束：**不复用**既有开关那套可访问性字面量（role / tabindex / aria 三样）与
//     `.stage-toggle-switch` / `.dev-badge` 类名 —— `ui-settings-narrator-toggle-anchors` A3c
//     对 renderPanel 体内这三类字面量的计数各 = 2，Playwright TC-UI-05 对那两个类名计数 = 3（会红清单 R-i）；
//     ★本注释按仓例**刻意不写字面量**（写了也会被上述计数算进去）。
//   · 落盘走 `setQuickActions`（内部 sanitize：空/超长截断/占位符丢/去重/上限 6），回退默认四条由它兜。
// ══════════════════════════════════════════════════════════════════════════

/** 转义成 HTML 属性值（玩家自设动作文本会进 `value` 属性，必须转义；调色板其余格都是数字/枚举） */
function escapeSettingText(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** 动作行 HTML（`data-quick-action-index` 是**本面板内**的编辑序号，不是存档索引） */
function renderQuickActionRows(list) {
    return list.map((text, index) => `
        <div class="quick-action-row">
            <input type="text" class="quick-action-input" data-quick-action-index="${index}"
                maxlength="${MAX_QUICK_ACTION_LEN}" value="${escapeSettingText(text)}">
            <button type="button" class="quick-action-del" data-quick-action-del="${index}" title="删除这条">✕</button>
        </div>
    `).join('');
}

// ══════════════════════════════════════════════════════════════════════════
// ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-4/B-5）：结束/邀约动作句编辑器
//   · 候选 = 默认 + 当前快捷动作（默认四条可被玩家改）+ 自定义（`buildClosingActionCandidates` 单源）；
//   · 只读说明里列出兜底句（**不可改**，B-6）；不新增任何可编辑兜底控件；
//   · 校验不过 ⇒ 错误行显示（`不合法：<原因>。` + 提示文案），且 `setClosingActionSetting` **不落盘**；
//   · 类名一律 `closing-action-*`（不碰 `.quick-action-input`，避免被快捷动作编辑器的 change 监听误绑；
//     也不新增 role/tabindex/aria 字面量——既有 UI 锚按计数守）。
// ══════════════════════════════════════════════════════════════════════════

/** 某位的 DOM id 三件（select / input / error） */
function closingActionIds(kind) {
    const suffix = kind === 'invite' ? 'Invite' : 'End';
    return {
        select: UI_SETTINGS_IDS[`closingAction${suffix}Select`],
        input: UI_SETTINGS_IDS[`closingAction${suffix}Input`],
        error: UI_SETTINGS_IDS[`closingAction${suffix}Error`]
    };
}

/** 单行编辑器 HTML（结束/邀约共用；内容由存储 + 解析单源给） */
function renderClosingActionEditor(kind) {
    const ids = closingActionIds(kind);
    const override = getClosingActionSettings()[kind] || null;
    const resolved = resolveClosingAction(kind);
    const quickActions = getQuickActions();
    const candidates = buildClosingActionCandidates(kind, quickActions);
    const selectedValue = (!override || !override.text)
        ? 'default'
        : (override.source === 'quick' && quickActions.includes(override.text) ? `quick:${override.text}` : 'custom');
    const inputValue = (override && override.text) ? override.text : resolved.text;
    const errorText = resolved.verdict === '拒'
        ? `已保存的动作句不合法（${resolved.reason}），当前按默认句。`
        : '';
    return `
        <div class="closing-action-editor" data-closing-action-kind="${kind}">
            <select class="closing-action-select" id="${ids.select}">
                ${candidates.map((c) => `<option value="${escapeSettingText(c.value)}"${c.value === selectedValue ? ' selected' : ''}>${escapeSettingText(c.label)}</option>`).join('')}
            </select>
            <input type="text" class="closing-action-input" id="${ids.input}"
                maxlength="${MAX_CLOSING_ACTION_LEN}" value="${escapeSettingText(inputValue)}"
                placeholder="自定义动作（括号短句）">
            <div class="closing-action-error" id="${ids.error}">${escapeSettingText(errorText)}</div>
        </div>
    `;
}

function renderPanel(container) {
    const settings = getSettings();
    container.innerHTML = `
        <div class="stage-settings-panel">
            <div class="stage-settings-title">界面设置</div>

            <div class="stage-setting-row">
                <div class="stage-setting-label">对话栏透明度</div>
                <div class="stage-setting-desc">调整对话框背景不透明度</div>
                <div class="stage-slider-row">
                    <span class="stage-slider-label">透</span>
                    <input type="range" id="${UI_SETTINGS_IDS.dialogueOpacity}"
                        min="0.2" max="1.0" step="0.01" value="${settings.dialogueOpacity}">
                    <span class="stage-slider-label">实</span>
                    <span class="stage-slider-value" id="${UI_SETTINGS_IDS.dialogueOpacity}-val">
                        ${Math.round(settings.dialogueOpacity * 100)}%
                    </span>
                </div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-setting-label">千目凝珠 · 导演模式</div>
                <div class="stage-setting-desc">
                    自动：多角色场景启用导演编排；强制启用：始终走导演路径；强制关闭：始终标准路径
                </div>
                <select id="${UI_SETTINGS_IDS.scriptwriterMode}" style="width:100%;margin-top:6px;padding:5px 8px;background:rgba(0,0,0,0.25);border:1px solid rgba(138,109,59,0.25);border-radius:6px;color:var(--text-primary);font-family:inherit;font-size:12px;">
                    <option value="auto" ${settings.scriptwriterMode === 'auto' ? 'selected' : ''}>自动（≥2角色启用）</option>
                    <option value="on" ${settings.scriptwriterMode === 'on' ? 'selected' : ''}>强制启用</option>
                    <option value="off" ${settings.scriptwriterMode === 'off' ? 'selected' : ''}>强制关闭</option>
                </select>
            </div>

            <div class="stage-setting-row">
                <div class="stage-toggle-row">
                    <span class="stage-setting-label">背景音乐 BGM</span>
                    <div class="stage-toggle-switch disabled ${settings.bgmEnabled ? 'active' : ''}"
                         id="${UI_SETTINGS_IDS.bgmToggle}"></div>
                </div>
                <div class="stage-setting-desc">
                    <span class="dev-badge">开发中</span> 未来将控制背景音乐播放
                </div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-toggle-row">
                    <span class="stage-setting-label">音效 SE</span>
                    <div class="stage-toggle-switch disabled ${settings.seEnabled ? 'active' : ''}"
                         id="${UI_SETTINGS_IDS.seToggle}"></div>
                </div>
                <div class="stage-setting-desc">
                    <span class="dev-badge">开发中</span> 未来将控制界面/动作音效
                </div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-toggle-row">
                    <span class="stage-setting-label">配音 · 角色</span>
                    <div class="stage-toggle-switch ${settings.voiceEnabled ? 'active' : ''}"
                         id="${UI_SETTINGS_IDS.voiceToggle}" role="switch" tabindex="0"
                         aria-checked="${settings.voiceEnabled ? 'true' : 'false'}"
                         aria-label="配音 · 角色"></div>
                </div>
                <div class="stage-setting-desc">角色台词的专属音色配音（AIVOICE）</div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-toggle-row">
                    <span class="stage-setting-label">配音 · 旁白</span>
                    <div class="stage-toggle-switch ${settings.voiceNarratorEnabled ? 'active' : ''}"
                         id="${UI_SETTINGS_IDS.voiceNarratorToggle}" role="switch" tabindex="0"
                         aria-checked="${settings.voiceNarratorEnabled ? 'true' : 'false'}"
                         aria-label="配音 · 旁白"></div>
                </div>
                <div class="stage-setting-desc">旁白段的叙述音色配音（AIVOICE）</div>
            </div>

            <div class="stage-setting-row">
                <div class="stage-setting-label">快捷动作（对话输入框上方）</div>
                <div class="stage-setting-desc">
                    点一下即发送一次动作（正常算一息、正常落史）；空输入发送时触发第一条。
                    可增删改，最多 ${MAX_QUICK_ACTIONS} 条、每条 ≤${MAX_QUICK_ACTION_LEN} 字；占位符（继续 / next / …）会被忽略。
                </div>
                <div class="quick-actions-editor" id="${UI_SETTINGS_IDS.quickActionsEditor}">
                    ${renderQuickActionRows(getQuickActions())}
                </div>
                <div class="quick-actions-editor-tools">
                    <button type="button" class="quick-actions-add" id="${UI_SETTINGS_IDS.quickActionsAdd}">＋ 增加一条</button>
                    <button type="button" class="quick-actions-reset" id="${UI_SETTINGS_IDS.quickActionsReset}">恢复默认四条</button>
                </div>
            </div>

            <!-- ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-4/B-5/B-6）：结束/邀约动作句可改；兜底不可改 -->
            <div class="stage-setting-row">
                <div class="stage-setting-label">结束时的动作句</div>
                <div class="stage-setting-desc">
                    「结束对话」只收束话头，不移动位置。${escapeSettingText(CLOSING_ACTION_HINT)}。
                    可从快捷动作里指定一条，或自定义；兜底句「${escapeSettingText(FALLBACK_ACTION)}」不可改。
                </div>
                ${renderClosingActionEditor('end')}
            </div>

            <div class="stage-setting-row">
                <div class="stage-setting-label">邀约时的动作句</div>
                <div class="stage-setting-desc">
                    点「邀她同行」时替你说的那一句。${escapeSettingText(CLOSING_ACTION_HINT)}。
                    同样可从快捷动作里指定一条，或自定义。
                </div>
                ${renderClosingActionEditor('invite')}
            </div>
        </div>
    `;
}

function bindEvents(container) {
    const opacitySlider = container.querySelector(`#${UI_SETTINGS_IDS.dialogueOpacity}`);
    const opacityVal = container.querySelector(`#${UI_SETTINGS_IDS.dialogueOpacity}-val`);
    if (opacitySlider) {
        opacitySlider.addEventListener('input', () => {
            const v = parseFloat(opacitySlider.value);
            if (opacityVal) opacityVal.textContent = `${Math.round(v * 100)}%`;
            applyUISettings({ ...getSettings(), dialogueOpacity: v });
        });
        opacitySlider.addEventListener('change', () => {
            setUISettings({ dialogueOpacity: parseFloat(opacitySlider.value) });
        });
    }

    const scriptwriterSelect = container.querySelector(`#${UI_SETTINGS_IDS.scriptwriterMode}`);
    if (scriptwriterSelect) {
        scriptwriterSelect.addEventListener('change', () => {
            const mode = scriptwriterSelect.value;
            if (['auto', 'on', 'off'].includes(mode)) {
                setUISettings({ scriptwriterMode: mode });
            }
        });
    }
    // AIVOICE · 配音开关接线（角色/旁白两档；点击即翻转并持久化）
    // ★★P2-A：**两种输入**（鼠标点 / 键盘 Enter·空格）走**同一个** flip ——
    //   只绑 click 的话，键盘用户与"读屏/自动化"都点不动（本批顺手补齐，不新增行为）。
    //   ★画面同步不在这里写：`setUISettings → applyUISettings → syncVoiceToggleVisuals`，
    //     一处权威（否则"点击入口"与"启动读档"会各写一份类名）。
    const bindToggle = (el, key) => {
        if (!el) return;
        const flip = () => setUISettings({ [key]: !getSettings()[key] });
        el.addEventListener('click', flip);
        el.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
                e.preventDefault();
                flip();
            }
        });
    };
    bindToggle(container.querySelector(`#${UI_SETTINGS_IDS.voiceToggle}`), 'voiceEnabled');
    bindToggle(container.querySelector(`#${UI_SETTINGS_IDS.voiceNarratorToggle}`), 'voiceNarratorEnabled');
    // 占位开关（BGM/SE）仍 disabled，不绑定点击事件

    // ★★V-24 P2 W-6：快捷动作列表编辑器（增 / 删 / 改 / 恢复默认）。
    //   ★为什么改完走 `rerenderQuickActionsPanel` 而不是只改那一行 DOM：
    //     增/删会改行数 ⇒ 序号（data-quick-action-index）必须整体重排；重排后旧节点上的监听也一并作废。
    //     面板本身很小，重渲染的代价可忽略；**不**用"局部拼 DOM + 手工重绑"，那会留两份行构造逻辑。
    container.querySelectorAll('.quick-action-input').forEach((el) => {
        el.addEventListener('change', () => {
            const index = parseInt(el.getAttribute('data-quick-action-index'), 10);
            const list = getQuickActions();
            if (!(index >= 0 && index < list.length)) return;
            const next = list.slice();
            next[index] = el.value;
            setQuickActions(next);
            rerenderQuickActionsPanel(container);
        });
    });
    container.querySelectorAll('.quick-action-del').forEach((btn) => {
        btn.addEventListener('click', () => {
            const index = parseInt(btn.getAttribute('data-quick-action-del'), 10);
            const list = getQuickActions();
            if (!(index >= 0 && index < list.length)) return;
            setQuickActions(list.filter((_, i) => i !== index));
            rerenderQuickActionsPanel(container);
        });
    });
    const addQuickActionBtn = container.querySelector(`#${UI_SETTINGS_IDS.quickActionsAdd}`);
    if (addQuickActionBtn) {
        addQuickActionBtn.addEventListener('click', () => {
            const list = getQuickActions();
            if (list.length >= MAX_QUICK_ACTIONS) return;   // 上限：按令"增删改四条"，不做无限长
            setQuickActions([...list, '（新动作）']);
            rerenderQuickActionsPanel(container);
        });
    }
    const resetQuickActionsBtn = container.querySelector(`#${UI_SETTINGS_IDS.quickActionsReset}`);
    if (resetQuickActionsBtn) {
        resetQuickActionsBtn.addEventListener('click', () => {
            setQuickActions(DEFAULT_QUICK_ACTIONS.slice());
            rerenderQuickActionsPanel(container);
        });
    }

    // ★★B3（令 B-4/B-5）：结束/邀约动作句编辑器。
    //   · 选「默认」⇒ 清覆盖项；选快捷动作 ⇒ 立即以该文本存（source=quick）；选「自定义」⇒ 聚焦输入框；
    //   · 输入框 change/Enter ⇒ 校验并保存；不合法 ⇒ 提示行显示原因（不落盘）。
    //   · 不整面板重渲染（同 V-24 快捷动作编辑"改文本不重排"的思路；此处无行数变化）。
    ['end', 'invite'].forEach((kind) => {
        const ids = closingActionIds(kind);
        const select = container.querySelector(`#${ids.select}`);
        const input = container.querySelector(`#${ids.input}`);
        const errEl = container.querySelector(`#${ids.error}`);
        if (!select || !input) return;
        const showError = (msg) => { if (errEl) errEl.textContent = msg || ''; };
        const commitCustom = () => {
            const res = setClosingActionSetting(kind, { source: 'custom', text: input.value });
            if (res.ok) {
                input.value = res.text;
                showError('');
            } else {
                showError(`不合法：${res.reason}。${CLOSING_ACTION_HINT}`);
            }
        };
        select.addEventListener('change', () => {
            const value = select.value;
            if (value === 'default') {
                resetClosingActionSetting(kind);
                input.value = resolveClosingAction(kind).text;
                showError('');
                return;
            }
            if (value === 'custom') {
                if (typeof input.focus === 'function') input.focus();
                return;
            }
            if (value.startsWith('quick:')) {
                const text = value.slice('quick:'.length);
                const res = setClosingActionSetting(kind, { source: 'quick', text });
                if (res.ok) {
                    input.value = res.text;
                    showError('');
                } else {
                    showError(`不合法：${res.reason}。${CLOSING_ACTION_HINT}`);
                }
            }
        });
        input.addEventListener('change', commitCustom);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                commitCustom();
            }
        });
    });
}

/** 编辑后重渲染本面板（含配音两档外观同步；与 `loadUISettingsPanel` 同一套三件，不新造入口） */
function rerenderQuickActionsPanel(container) {
    renderPanel(container);
    syncVoiceToggleVisuals(getSettings());
    bindEvents(container);
}

export function loadUISettingsPanel(panelElement) {
    const container = panelElement?.querySelector('.panel-body') || panelElement;
    if (!container) return;
    renderPanel(container);
    // ★P2-A：渲染出来的类只覆盖"开/关"，标题（"已开启/已关闭"）由同一处补上 ——
    //   两处各写一份就会出现"灯亮着、悬停写着已关闭"这种自相矛盾。
    syncVoiceToggleVisuals(getSettings());
    bindEvents(container);
}
