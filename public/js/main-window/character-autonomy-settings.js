/**
 * 「角色自主」设置面板（主窗口菜单 → 角色自主）
 *
 * ★缘起（雷 2026-09-21 定音）：「设置项…要在主窗口的设置中开放出来，方便玩家自行设置」
 *   + ★「记得做好链路侦察，之前就出现过设置改了，结果后端没读到的事情」
 *
 * ── 它与「场景特效」面板的**本质区别**（★别把两者搞混）─────────────────────
 *   · 场景特效：纯**前端渲染**偏好 ⇒ 前端 localStorage 即可为主，后端同步只是备份；
 *   · ★角色自主：**后端行为开关** —— 开 = 每次「爻变」后由 AI 判定她这一辰的行动
 *     （`services/decisionAutoWire` 读 `features.characterAutonomy`）。
 *     ⇒ ★**权威只在后端**：前端 localStorage 不作数，且**不能**用它兜底显示
 *       （否则会出现"面板显示开、后端其实是关"——正是雷说的那类事故的镜像形态）。
 *
 * ── 本面板的三条纪律 ──────────────────────────────────────────────────────
 *   ① **读**：打开面板时**现取后端**（`settingsApi.get()`），不信任何缓存；
 *   ② **写**：切换即写（**不防抖**·设置项不该"过一会儿才生效"）；
 *   ③ ★**写后回读核对**：写一次 ⇒ **再读一次后端**，把读回的值显示给玩家；
 *      不一致 ⇒ **面板上直接报红**（把链路侦察做进 UI，而不是只写在施工文档里）。
 *
 * ── 语义提示（★照实写，不美化）────────────────────────────────────────────
 *   · 默认**关**；开了**只有"出了爻变"才可能改**（无变不动 —— 第二组守恒律：无变不许出行）；
 *   · `scope='chen'` ⇒ **只改那一辰**，时辰一过她照旧回自己的规律（不是永久改人设）；
 *   · ★开它会**消耗 AI 调用**（每次爻变触发一次判定）。
 */

import { settingsApi } from './api.js?v=69';

/** ★后端权威字段名（与 `backend/models/userSettings.js` 的 `features.characterAutonomy` 逐字一致） */
const FEATURE_KEY = 'characterAutonomy';

/** 面板状态（仅本面板 UI 用，**不是**权威） */
let busy = false;

/** 从后端回包里取该开关的**真值**（缺失 ⇒ 关） */
function readFeatureFrom(settingsPayload) {
    const settings = settingsPayload?.data || settingsPayload || {};
    const features = settings.features || {};
    return features[FEATURE_KEY] === true;
}

function renderPanel(container, { enabled, note, noteKind }) {
    const noteColor = noteKind === 'error' ? '#e06c75' : (noteKind === 'ok' ? '#98c379' : '#8a8d93');
    container.innerHTML = `
        <div class="stage-settings-panel">
            <div class="stage-settings-title">角色自主</div>
            <div class="stage-setting-desc" style="margin-bottom: 16px;">
                让她在「爻变」之后自己决定怎么走 —— 由 AI 判定她这一辰的行动，而不是照日程底稿。
            </div>

            <div class="stage-setting-row" data-effect-key="${FEATURE_KEY}">
                <div class="stage-toggle-row">
                    <span class="stage-setting-label">让她自己改主意</span>
                    <div class="stage-toggle-switch ${enabled ? 'active' : ''}"
                         id="char-autonomy-toggle"
                         data-enabled="${enabled ? '1' : '0'}"
                         style="cursor:pointer;"></div>
            </div>
            <div class="stage-setting-desc">
                ${enabled
                    ? '★已开启：每次爻变后，AI 会判定她这一辰的行动（<b>会消耗 AI 调用</b>）。'
                    : '当前关闭：她照日程规律行动（底稿），不额外调用 AI。'}
            </div>
        </div>

        <div class="stage-settings-panel" style="margin-top: 14px;">
            <div class="stage-settings-title" style="font-size: 13px;">它到底改什么</div>
            <div class="stage-setting-desc" style="line-height: 1.7;">
                · 只有<b>出了爻变</b>才可能改 —— 没有变，她不动（无变不许出行）；<br>
                · 只改<b>那一个时辰</b> —— 时辰一过，她照旧回到自己的规律（不是改人设）；<br>
                · 改的是<b>她的活动与位置</b>，并在日程条目里记下<b>来路</b>（哪一次变、哪颗珠）。<br>
                <span style="opacity:.75;">（★说明：本条"来路"目前<b>只在后台记录</b>，界面上还看不到"她为什么改了主意"；
                要查需用命令行 <code>node backend/scripts/check-decision-trace.js --allow-db</code>。此处如实写，不承诺未做之功能。）</span>
            </div>
        </div>

        <div class="stage-settings-panel" style="margin-top: 14px;">
            <div class="stage-settings-title" style="font-size: 13px;">★链路核对（后端到底读到了吗）</div>
            <div class="stage-setting-desc" id="char-autonomy-note" style="color:${noteColor}; line-height: 1.6;">
                ${note || '　'}
            </div>
        </div>
    `;
}

function setNote(container, text, kind) {
    const el = container.querySelector('#char-autonomy-note');
    if (!el) return;
    el.textContent = text;
    el.style.color = kind === 'error' ? '#e06c75' : (kind === 'ok' ? '#98c379' : '#8a8d93');
}

/**
 * ★写 + **回读核对**（本面板的核心动作）
 * @returns {Promise<boolean>} 是否"写进去且后端确实读得到"
 */
async function applyAndVerify(container, nextValue) {
    if (busy) return false;
    busy = true;
    const toggle = container.querySelector('#char-autonomy-toggle');
    try {
        setNote(container, '正在写入…', 'info');
        await settingsApi.savePreferences({ features: { [FEATURE_KEY]: nextValue } });

        // ★★回读：不信写回包，直接再读一次后端
        const back = await settingsApi.get();
        const actual = readFeatureFrom(back);

        if (actual === nextValue) {
            if (toggle) {
                toggle.classList.toggle('active', actual);
                toggle.dataset.enabled = actual ? '1' : '0';
            }
            setNote(container,
                `✅ 已写入，并回读确认：后端 features.${FEATURE_KEY} = ${actual}`
                + `（${actual ? '开' : '关'}）· 下一辰起生效`,
                'ok');
            return true;
        }

        // ★不一致 ⇒ 当场报红（这就是"设置改了后端没读到"）
        if (toggle) {
            toggle.classList.toggle('active', actual);
            toggle.dataset.enabled = actual ? '1' : '0';
        }
        setNote(container,
            `❌ 写入后回读不一致：期望 ${nextValue}，后端实际 ${actual}`
            + ' —— ★这是"设置改了后端读不到"，请把这行原文报给开发者（可能是后端 schema 未声明该路径）',
            'error');
        console.error('[CharacterAutonomy] ★写入回读不一致', { expected: nextValue, actual, back });
        return false;
    } catch (err) {
        setNote(container, `❌ 写入失败：${err.message}`, 'error');
        console.error('[CharacterAutonomy] 写入失败', err);
        return false;
    } finally {
        busy = false;
    }
}

function bindEvents(container) {
    const toggle = container.querySelector('#char-autonomy-toggle');
    if (!toggle) return;
    toggle.addEventListener('click', () => {
        const current = toggle.dataset.enabled === '1';
        applyAndVerify(container, !current);
    });
}

/**
 * 挂载面板（菜单入口调用）
 * @param {HTMLElement} panelElement
 */
export async function loadCharacterAutonomyPanel(panelElement) {
    const container = panelElement?.querySelector('.panel-body') || panelElement;
    if (!container) return;

    // 先渲染"读取中"骨架，避免面板空白
    renderPanel(container, { enabled: false, note: '正在读取后端设置…', noteKind: 'info' });

    try {
        // ★① 现取后端（不信 localStorage / 不信 state 缓存）
        const res = await settingsApi.get();
        const enabled = readFeatureFrom(res);
        renderPanel(container, {
            enabled,
            note: `读自后端：features.${FEATURE_KEY} = ${enabled}（${enabled ? '开' : '关'}）`,
            noteKind: 'ok'
        });
        bindEvents(container);
    } catch (err) {
        renderPanel(container, {
            enabled: false,
            note: `❌ 读取后端设置失败：${err.message}（★开关状态未知，请勿凭面板判断）`,
            noteKind: 'error'
        });
        bindEvents(container);
    }
}
