/**
 * 界面设置面板
 * 菜单面板子页面：对话栏透明度、音频占位开关
 * 参考 stage-settings.js 模式
 */

import { state, setState } from './state.js?v=91';
// ★TD-20261019-MOVE-QMZ C1.5：旁白档的**最后一段接线**。
//   现状：`voice-service.js` 的档位变量在 `init()` 时读一次 `state.uiSettings`
//   （旁白档 `voiceNarratorEnabled` 早已被读、也早已在 `playSegment` 里分流）⇒
//   ★缺的不是"档位没有"，而是"翻转开关后没人通知播放器"：旧行为要刷新页面才生效。
//   ⇒ 这里在 `applyUISettings` 末尾调一次既有的 `refreshSettings()`（本来就 export 的），
//     不新建通道、不改 voice-service 的判定逻辑。
import { refreshSettings as refreshVoiceSettings } from './voice-service.js?v=91';
// ★★V-24 P2 W-6（TD-20261214-V24-P2）：快捷动作编辑器 —— 增删改四条（Q4 定音：localStorage，不进存档）。
//   本面板此前四份全是"开关/滑杆"，这是**第一个列表编辑器**（INV-V24-P1 §5.3 / §八 B-10）；
//   编辑后立即 `setQuickActions` ⇒ 落盘 + 重绘主窗口动作条（同一份数据，不另存第二份）。
import {
    getQuickActions, setQuickActions, DEFAULT_QUICK_ACTIONS, MAX_QUICK_ACTIONS, MAX_QUICK_ACTION_LEN
} from './quick-actions.js?v=91';
// ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-4/B-5）：结束/邀约动作句编辑器（localStorage 同 V-24 体例：指定快捷动作一条 or 自定义）。
//   · 提示文案/候选/硬校验/默认句全部住 `closing-action.js`（单源；本文件不写死任何动作句字面）；
//   · 兜底句不在可编辑面（只在说明里只读列出）。
import {
    CLOSING_ACTION_HINT, FALLBACK_ACTION, MAX_CLOSING_ACTION_LEN,
    buildClosingActionCandidates, getClosingActionSettings, resolveClosingAction,
    setClosingActionSetting, resetClosingActionSetting
} from './closing-action.js?v=91';
import { settingsApi } from './api.js?v=91';

const UI_STORAGE_KEY = 'dhjq.uiSettings';
let scriptwriterSaveOperation = 0;
let scriptwriterSaveInFlight = false;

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
    scriptwriterSource: 'ui-scriptwriter-source',
    scriptwriterSelection: 'ui-scriptwriter-selection',
    scriptwriterActual: 'ui-scriptwriter-actual',
    scriptwriterFallback: 'ui-scriptwriter-fallback',
    scriptwriterError: 'ui-scriptwriter-error',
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
        const stored = raw ? { ...DEFAULT_UI_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_UI_SETTINGS };
        // 旧浏览器里的导演选择只作遗留数据处理：读取侧剥掉，不迁移、不覆盖服务端。
        delete stored.scriptwriterMode;
        return stored;
    } catch (e) {
        console.warn('[UISettings] 读取本地设置失败:', e);
        return { ...DEFAULT_UI_SETTINGS };
    }
}

function persistUISettings(settings) {
    try {
        const localOnly = { ...settings };
        // 写回侧同样剥键：其它开关调用 setUISettings 时也不得把导演选择夹带回本地。
        delete localOnly.scriptwriterMode;
        localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(localOnly));
    } catch (e) {
        console.warn('[UISettings] 保存本地设置失败:', e);
    }
}

/** 设置来源 / 当前选择（与本轮实际分栏，绝不合成一个“已开启”）。 */
export function describeScriptwriterSetting(status = state.scriptwriterModeStatus, confirmed = state.scriptwriterModeConfirmed) {
    const labels = {
        auto: '导演优先（推荐）',
        on: '始终请求导演',
        off: '标准兼容（旧链）'
    };
    const sources = {
        loading: '设置来源未知：尚未载入；本轮临时走标准兼容链',
        source_unavailable: '设置来源未知：读取失败；本轮临时走标准兼容链',
        invalid: '设置来源未知：回读无效；本轮临时走标准兼容链',
        ready: '设置来源：用户级服务端设置'
    };
    const hasConfirmed = Object.prototype.hasOwnProperty.call(labels, confirmed);
    return {
        sourceText: sources[status] || sources.source_unavailable,
        selectedText: hasConfirmed
            ? `当前选择：${labels[confirmed]}${status === 'ready' ? '' : '（最后一次服务端确认值）'}`
            : '当前选择：未确认'
    };
}

/** 本轮实际链与人话回退；纯函数供普通 / close 与反事实锚共用。 */
export function describeDialogueChainTrace(trace) {
    if (!trace) return { actualText: '本轮实际：尚未发起对话', fallbackText: '', tone: 'normal', detail: '' };
    const status = trace.actualStatus || 'unknown';
    if (status === 'pending') {
        return { actualText: '本轮实际：等待链路回执…', fallbackText: '', tone: 'pending', detail: '' };
    }
    if (status !== 'success' || !['scriptwriter', 'standard'].includes(trace.effectivePath)) {
        return {
            actualText: '本轮实际：本次实际链路未知',
            fallbackText: '本次未收到链路回执，实际链路未知',
            tone: status === 'error' ? 'error' : 'unknown',
            detail: status
        };
    }
    const actualText = trace.effectivePath === 'scriptwriter' ? '本轮实际：导演编排链' : '本轮实际：标准兼容链';
    const reason = trace.fallbackReason || '';
    const human = {
        no_present_characters: '这一幕暂时没有能回应你的角色，先用标准兼容链',
        mode_not_scene: '当前是单人兼容对话，本次使用标准兼容链',
        shared_context_unavailable: '场景材料没准备齐，本次改用标准兼容链',
        empty_character_layers: '角色感知没准备齐，本次改用标准兼容链'
    };
    let fallbackText = human[reason] || '';
    if (!fallbackText && reason.startsWith('scriptwriter_error:')) {
        fallbackText = '导演这次没能完成编排，已改用标准兼容链';
    }
    if (!fallbackText && reason) fallbackText = '本次改用标准兼容链';
    const legalAutoFallback = trace.selectedMode === 'auto'
        && ['no_present_characters', 'mode_not_scene'].includes(reason);
    const tone = trace.selectedMode === 'off'
        ? 'normal'
        : (reason ? (legalAutoFallback ? 'info' : 'warning') : 'normal');
    if (trace.selectedMode === 'off') fallbackText = '';
    return { actualText, fallbackText, tone, detail: reason };
}

/**
 * TD-20261226-CHAIN1-HEMOSTASIS W-2：主聊天区实时链路徽标纯函数。
 * 只读现有 dialogueChainTrace 字段计算展示，不扩 trace 键、不动 prompt 与链路行为。
 */
export function describeMainChatChainBadge(trace) {
    const t = trace || {};
    const reason = typeof t.fallbackReason === 'string' ? t.fallbackReason : '';
    const title = [
        `effectivePath=${t.effectivePath || '-'}`,
        `requestedScriptwriterMode=${String(t.requestedScriptwriterMode)}`,
        `fallbackReason=${reason || 'null（未请求时不填）'}`,
        `effectiveMode=${t.effectiveMode || '-'}`,
        `modeSource=${t.modeSource || '-'}`,
        `selectedMode=${t.selectedMode || '-'}`
    ].join('；');
    const palette = {
        pending: { color: '#cfe3ff', backgroundColor: 'rgba(52, 76, 110, 0.88)', borderColor: 'rgba(130, 170, 230, 0.65)' },
        scriptwriter: { color: '#d8f7e3', backgroundColor: 'rgba(28, 96, 58, 0.9)', borderColor: 'rgba(96, 210, 140, 0.75)' },
        unrequested: { color: '#f1e6cf', backgroundColor: 'rgba(98, 80, 42, 0.88)', borderColor: 'rgba(200, 170, 100, 0.65)' },
        fallback: { color: '#ffe4c7', backgroundColor: 'rgba(138, 72, 22, 0.92)', borderColor: 'rgba(240, 150, 70, 0.85)' },
        unknown: { color: '#ffd7d7', backgroundColor: 'rgba(120, 38, 38, 0.92)', borderColor: 'rgba(230, 100, 100, 0.8)' }
    };
    if (!trace || t.actualStatus === 'pending') {
        return { text: '链路确认中…', tone: 'pending', title, ...palette.pending };
    }
    if (t.actualStatus === 'success' && t.effectivePath === 'scriptwriter') {
        return { text: '链路：导演链', tone: 'scriptwriter', title: `${title}（前置导演编排链）`, ...palette.scriptwriter };
    }
    if (t.actualStatus === 'success' && t.effectivePath === 'standard') {
        if (t.requestedScriptwriterMode === false || t.selectedMode === 'off') {
            return { text: '链路：标准链·未请求导演', tone: 'unrequested', title: `${title}（未走封珠声明审计）`, ...palette.unrequested };
        }
        const shortMap = {
            mode_not_scene: '单聊非群像',
            no_present_characters: '当前场景无人',
            shared_context_unavailable: '场景材料未就绪',
            empty_character_layers: '角色感知未就绪'
        };
        let shortName = shortMap[reason] || '';
        if (!shortName && reason.startsWith('scriptwriter_error')) shortName = '导演报错回退';
        if (!shortName) shortName = reason ? reason.slice(0, 16) : '未知原因';
        return { text: `链路：标准链·回退：${shortName}`, tone: 'fallback', title: `${title}（未走封珠声明审计）`, ...palette.fallback };
    }
    return { text: '链路：状态未知（未收到完整回执）', tone: 'unknown', title, ...palette.unknown };
}

/** 主聊天区徽标 DOM 渲染（幂等单节点；无 DOM/残缺 document 桩安全返回 null，绝不抛错）。 */
export function renderMainChatChainBadge(trace = state.dialogueChainTrace) {
    if (typeof document === 'undefined' || !document || typeof document.getElementById !== 'function') return null;
    const model = describeMainChatChainBadge(trace);
    let badge = document.getElementById('main-chat-chain-badge');
    const qs = (sel) => (typeof document.querySelector === 'function' ? document.querySelector(sel) : null);
    const speakerName = qs('#dialogue-layer .dialogue-header .speaker-name');
    const header = qs('#dialogue-layer .dialogue-header');

    if (!badge) {
        if (typeof document.createElement !== 'function') return null;
        badge = document.createElement('span');
        badge.id = 'main-chat-chain-badge';
    }
    // 挂载：优先说话人名右侧同行；否则对话头部首位；再否则 body 右上角固定兜底
    const attachToHeader = () => {
        if (speakerName && speakerName.parentNode && typeof speakerName.parentNode.insertBefore === 'function') {
            if (badge.parentNode !== speakerName.parentNode || speakerName.nextSibling !== badge) {
                speakerName.parentNode.insertBefore(badge, speakerName.nextSibling);
            }
            return true;
        }
        if (header && typeof header.insertBefore === 'function') {
            if (badge.parentNode !== header) header.insertBefore(badge, header.children ? (header.children[0] || null) : null);
            return true;
        }
        return false;
    };
    const attached = attachToHeader();
    if (!attached && badge.parentNode !== document.body) {
        if (document.body && typeof document.body.appendChild === 'function') {
            document.body.appendChild(badge);
        }
    }

    Object.assign(badge.style, {
        display: 'inline-block',
        flex: '0 0 auto',
        alignSelf: 'center',
        marginLeft: '8px',
        fontSize: '11px',
        lineHeight: '1.6',
        padding: '0 8px',
        borderRadius: '10px',
        border: '1px solid transparent',
        cursor: 'help',
        whiteSpace: 'nowrap',
        verticalAlign: 'middle',
        position: attached ? '' : 'fixed',
        top: attached ? '' : '8px',
        right: attached ? '' : '16px',
        zIndex: attached ? '' : '9999',
        color: model.color,
        backgroundColor: model.backgroundColor,
        borderColor: model.borderColor
    });
    badge.textContent = model.text;
    badge.title = model.title;
    if (badge.dataset) badge.dataset.tone = model.tone;
    return badge;
}

function setText(id, text) {
    const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
    if (el) el.textContent = text;
}

export function renderDialogueChainTrace(trace = state.dialogueChainTrace) {
    const model = describeDialogueChainTrace(trace);
    setText(UI_SETTINGS_IDS.scriptwriterActual, model.actualText);
    const fallback = typeof document !== 'undefined' ? document.getElementById(UI_SETTINGS_IDS.scriptwriterFallback) : null;
    if (fallback) {
        fallback.textContent = model.fallbackText
            ? `${model.fallbackText}${model.detail ? `（详情：${model.detail}）` : ''}`
            : '';
        fallback.dataset.tone = model.tone;
    }
    // ★TD-20261226-CHAIN1-HEMOSTASIS W-2：普通轮/手动封珠轮写 trace 均经此函数 ⇒ 同步刷新主聊天区徽标
    renderMainChatChainBadge(trace);
    return model;
}

function renderScriptwriterSettingStatus() {
    const model = describeScriptwriterSetting();
    setText(UI_SETTINGS_IDS.scriptwriterSource, model.sourceText);
    setText(UI_SETTINGS_IDS.scriptwriterSelection, model.selectedText);
    setText(UI_SETTINGS_IDS.scriptwriterError, state.scriptwriterModeError || '');
    const select = typeof document !== 'undefined' ? document.getElementById(UI_SETTINGS_IDS.scriptwriterMode) : null;
    if (select) {
        const mode = state.scriptwriterModeConfirmed || state.uiSettings?.scriptwriterMode;
        if (['auto', 'on', 'off'].includes(mode)) select.value = mode;
        select.disabled = scriptwriterSaveInFlight;
    }
    renderDialogueChainTrace();
}

/**
 * 导演设置独立保存口：PUT → GET → 所选项一致才确认。
 * 每次 await 后查操作号；失败恢复最后确认值，并把来源置为非 ready（本轮临时 standard）。
 */
export async function saveScriptwriterMode(next) {
    if (!['auto', 'on', 'off'].includes(next)) return { ok: false, message: '未知导演设置值' };
    const operation = ++scriptwriterSaveOperation;
    scriptwriterSaveInFlight = true;
    setState({ scriptwriterModeError: '' });
    renderScriptwriterSettingStatus();
    try {
        await settingsApi.savePreferences({ features: { scriptwriterMode: next } });
        if (operation !== scriptwriterSaveOperation) return { ok: false, stale: true };
        const result = await settingsApi.get();
        if (operation !== scriptwriterSaveOperation) return { ok: false, stale: true };
        const settings = result?.data || result || {};
        const readback = settings.features?.scriptwriterMode;
        if (!['auto', 'on', 'off'].includes(readback) || readback !== next) {
            const error = new Error(`导演设置回读不一致：选择 ${next}，服务端返回 ${String(readback)}`);
            error.code = 'readback_mismatch';
            throw error;
        }
        if (operation !== scriptwriterSaveOperation) return { ok: false, stale: true };
        setState({
            uiSettings: { ...state.uiSettings, scriptwriterMode: readback },
            scriptwriterModeStatus: 'ready',
            scriptwriterModeConfirmed: readback,
            scriptwriterModeError: ''
        });
        return { ok: true, mode: readback };
    } catch (error) {
        if (operation !== scriptwriterSaveOperation) return { ok: false, stale: true };
        const confirmed = state.scriptwriterModeConfirmed;
        setState({
            uiSettings: ['auto', 'on', 'off'].includes(confirmed)
                ? { ...state.uiSettings, scriptwriterMode: confirmed }
                : state.uiSettings,
            scriptwriterModeStatus: error.code === 'readback_mismatch' ? 'invalid' : 'source_unavailable',
            scriptwriterModeError: `导演设置未保存：${error.message || '请求失败'}；已恢复最后一次服务端确认值，本轮临时走标准兼容链`
        });
        return { ok: false, error, message: error.message || '请求失败' };
    } finally {
        if (operation === scriptwriterSaveOperation) {
            scriptwriterSaveInFlight = false;
            renderScriptwriterSettingStatus();
        }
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
            <!-- ★TD-20261231-UI-FINAL 批 1：外层 #panel-menu .panel-title 已渲染「← 界面设置」，
                 内层再写同名标题造成双层重复 ⇒ 去内层（stage-settings-title），与其他菜单子面板层级一致。 -->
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
                    默认导演链：单人私聊与多人同场都走千目凝珠导演链，仅导演不可用/异常时兜底回标准链并明示原因；始终请求：同默认导演（兼容旧设置项）；标准兼容：显式关闭导演走旧对照链（仅留兜底/对照）。旧浏览器里的导演选择不会随迁，请在此确认一次。
                </div>
                <select id="${UI_SETTINGS_IDS.scriptwriterMode}" style="width:100%;margin-top:6px;padding:5px 8px;background:rgba(0,0,0,0.25);border:1px solid rgba(138,109,59,0.25);border-radius:6px;color:var(--text-primary);font-family:inherit;font-size:12px;">
                    <option value="auto" ${settings.scriptwriterMode === 'auto' ? 'selected' : ''}>默认导演链（推荐）</option>
                    <option value="on" ${settings.scriptwriterMode === 'on' ? 'selected' : ''}>始终请求导演</option>
                    <option value="off" ${settings.scriptwriterMode === 'off' ? 'selected' : ''}>标准兼容（旧链）</option>
                </select>
                <div class="stage-setting-desc" id="${UI_SETTINGS_IDS.scriptwriterSource}"></div>
                <div class="stage-setting-desc" id="${UI_SETTINGS_IDS.scriptwriterSelection}"></div>
                <div class="stage-setting-desc" id="${UI_SETTINGS_IDS.scriptwriterActual}"></div>
                <div class="stage-setting-desc" id="${UI_SETTINGS_IDS.scriptwriterFallback}" data-tone="normal"></div>
                <div class="stage-setting-desc" id="${UI_SETTINGS_IDS.scriptwriterError}"></div>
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
    renderScriptwriterSettingStatus();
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
        scriptwriterSelect.addEventListener('change', async () => {
            const mode = scriptwriterSelect.value;
            if (['auto', 'on', 'off'].includes(mode)) {
                await saveScriptwriterMode(mode);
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
