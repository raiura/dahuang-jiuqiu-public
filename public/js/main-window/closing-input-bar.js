/**
 * ★TD-20270102-CLOSING-FREE-INPUT · 结束对话「现场自由输入条」与方案甲编排
 *
 * 雷 2027-01-02 15:00/16:01 定音：
 *   · 保留快速自定义模板（设置/常用下拉），同时让玩家结束时能当场自由输入动作或话语（≤80字）；
 *   · 提示透明：不硬加 maxlength 吞键、不做无原因死按钮——实时字数徽标 N/80 与红字明示超几字/违规原因，
 *     点击结束时再拦截一次并红字高亮，已输入文本绝不静默丢弃、绝不静默换成默认句；
 *   · 方案甲：输入含程序可唯一反查的异地目的地 ⇒ 确认后「先封珠（用玩家原文）→ 后走原移动链真移动」；
 *     未唯一确认的目的地先弹明示「不会自动移动」，由玩家选「仍只结束（不移动）」或「返回修改」；
 *     无目的地的纯动作/道别只收束文字，绝不偷动玩家坐标。
 *   · 入珠：自由输入原文经后端 /close 作 closingFreeText 传进收束轮并作为玩家段写入封珠收束段最前。
 */

import {
    buildClosingActionCandidates,
    closingActionDefault,
    validateClosingFreeInput,
    MAX_CLOSING_FREE_INPUT_LEN
} from './closing-action.js?v=91';
import { dialogueApi } from './api.js?v=91';

const BAR_ID = 'closing-free-bar';
const INPUT_ID = 'closing-free-input';
const COUNT_ID = 'closing-free-count';
const ERR_ID = 'closing-free-err';
const HINT_ID = 'closing-free-hint';
const COMMON_BTN_ID = 'closing-free-common-btn';
const COMMON_MENU_ID = 'closing-free-common-menu';

/** 常驻规则提示文案（与字数徽标并排常显，不让玩家猜规则） */
export const CLOSING_FREE_HINT_TEXT = '结束附加（回车或点「结束对话」生效）· ≤80字 · 写明去处（如（回客栈））可结束并前往 · 只写你自己的言行';

/**
 * 实时字数与校验 UI 状态（纯函数）
 * @param {*} raw
 */
export function evaluateFreeInputUiState(raw) {
    const text = String(raw == null ? '' : raw).trim();
    const maxLength = MAX_CLOSING_FREE_INPUT_LEN;
    const length = text.length;
    const overBy = Math.max(0, length - maxLength);
    const over = overBy > 0;
    const countText = `${length}/${maxLength}`;
    if (!length) {
        return { ok: true, empty: true, over: false, overBy: 0, length, maxLength, countText, message: '', color: 'inherit' };
    }
    if (over) {
        return {
            ok: false, empty: false, over: true, overBy, length, maxLength, countText,
            message: `已超 ${maxLength} 字上限：当前 ${length} 字（超 ${overBy} 字），请删减后再结束`,
            color: '#d64545'
        };
    }
    const checked = validateClosingFreeInput(text);
    if (!checked.ok) {
        return { ok: false, empty: false, over: false, overBy: 0, length, maxLength, countText, message: checked.reason, color: '#d64545' };
    }
    return { ok: true, empty: false, over: false, overBy: 0, length, maxLength, countText, message: '', color: 'inherit' };
}

function _barEl(doc) {
    return doc && typeof doc.getElementById === 'function' ? doc.getElementById(BAR_ID) : null;
}
function _inputEl(doc) {
    return doc && typeof doc.getElementById === 'function' ? doc.getElementById(INPUT_ID) : null;
}

/** 刷新计数徽标与实时错误行（输入时即时调用，超了立刻看见红字） */
export function refreshClosingBarUi(doc = document) {
    const input = _inputEl(doc);
    const countEl = doc.getElementById(COUNT_ID);
    const errEl = doc.getElementById(ERR_ID);
    if (!input || !countEl) return evaluateFreeInputUiState('');
    const st = evaluateFreeInputUiState(input.value);
    countEl.textContent = st.countText;
    countEl.style.color = st.color;
    countEl.style.fontWeight = st.ok ? 'normal' : 'bold';
    if (errEl) {
        errEl.textContent = st.message || '';
        errEl.style.display = st.message ? 'block' : 'none';
    }
    const bar = _barEl(doc);
    if (bar) bar.dataset.invalid = st.ok ? '0' : '1';
    return st;
}

export function getClosingFreeInputText(doc = document) {
    const input = _inputEl(doc);
    return input ? String(input.value || '') : '';
}

export function clearClosingFreeInput(doc = document) {
    const input = _inputEl(doc);
    if (input) input.value = '';
    const errEl = doc.getElementById(ERR_ID);
    if (errEl) { errEl.textContent = ''; errEl.style.display = 'none'; }
    refreshClosingBarUi(doc);
}

export function showClosingFreeError(msg, doc = document) {
    const errEl = doc.getElementById(ERR_ID);
    if (errEl) {
        errEl.textContent = String(msg || '结束输入未通过校验');
        errEl.style.color = '#d64545';
        errEl.style.display = 'block';
    }
    const input = _inputEl(doc);
    if (input && typeof input.focus === 'function') {
        try { input.focus(); } catch (_) {}
    }
}

/**
 * 挂载结束输入条（幂等）：独立整行插在「结束对话」按钮所在行上方；
 * 用 MutationObserver 跟随 `#dialogue-close` 的 hidden/style 变化自动显隐，不侵入 hud.js。
 */
export function mountClosingInputBar(doc = document) {
    if (!doc || typeof doc.createElement !== 'function') return null;
    const closeBtn = doc.getElementById('dialogue-close');
    if (!closeBtn || !closeBtn.parentElement) return null;

    let bar = _barEl(doc);
    if (!bar) {
        bar = doc.createElement('div');
        bar.id = BAR_ID;
        bar.className = 'closing-free-bar';
        bar.style.cssText = 'box-sizing:border-box;width:100%;padding:4px 0 2px;display:none;';

        const row = doc.createElement('div');
        row.style.cssText = 'display:flex;gap:6px;align-items:center;position:relative;';

        const input = doc.createElement('input');
        input.type = 'text';
        input.id = INPUT_ID;
        // 不硬加 maxlength：用实时计数红字 + 明示超几字，避免吞键无提示
        input.placeholder = '临别动作或道别（留空则用默认模板；填这里后回车或点「结束对话」生效）…';
        input.style.cssText = 'flex:1;min-width:0;padding:4px 8px;border:1px solid rgba(150,120,80,0.45);border-radius:4px;font-size:12px;';

        const commonBtn = doc.createElement('button');
        commonBtn.type = 'button';
        commonBtn.id = COMMON_BTN_ID;
        commonBtn.textContent = '常用 ▾';
        commonBtn.title = '把默认句或快捷动作填入左侧输入框（可再修改，不直接发送）';
        commonBtn.style.cssText = 'padding:4px 8px;font-size:12px;white-space:nowrap;cursor:pointer;';

        const menu = doc.createElement('div');
        menu.id = COMMON_MENU_ID;
        menu.style.cssText = 'display:none;position:absolute;right:0;top:30px;z-index:9999;background:rgba(30,26,24,0.98);border:1px solid rgba(180,150,100,0.5);border-radius:4px;max-height:220px;overflow-y:auto;min-width:200px;';

        const renderMenuItems = () => {
            menu.innerHTML = '';
            const candidates = buildClosingActionCandidates('end').filter(c => c.value !== 'custom');
            for (const c of candidates) {
                const item = doc.createElement('button');
                item.type = 'button';
                const textToFill = c.value === 'default' ? closingActionDefault('end') : c.value.replace(/^quick:/, '');
                item.textContent = c.label;
                item.style.cssText = 'display:block;width:100%;text-align:left;padding:5px 10px;background:transparent;color:inherit;border:none;font-size:12px;cursor:pointer;';
                item.addEventListener('click', (ev) => {
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    input.value = textToFill;
                    menu.style.display = 'none';
                    refreshClosingBarUi(doc);
                    if (typeof input.focus === 'function') {
                        input.focus();
                        try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {}
                    }
                });
                menu.appendChild(item);
            }
        };
        commonBtn.addEventListener('click', (ev) => {
            if (ev && ev.stopPropagation) ev.stopPropagation();
            renderMenuItems();
            menu.style.display = menu.style.display === 'none' ? 'block' : 'none';
        });

        input.addEventListener('input', () => { refreshClosingBarUi(doc); });
        // 框内回车 = 点「结束对话」按钮（所有原有闸由按钮处理器自判；中文输入法组词中回车只上字不触发）
        input.addEventListener('keydown', (ev) => {
            if (ev && ev.stopPropagation) ev.stopPropagation();
            if (ev && ev.key === 'Enter' && !ev.isComposing) {
                if (ev.preventDefault) ev.preventDefault();
                if (closeBtn && typeof closeBtn.click === 'function') closeBtn.click();
            }
        });

        row.appendChild(input);
        row.appendChild(commonBtn);
        row.appendChild(menu);
        bar.appendChild(row);

        const metaRow = doc.createElement('div');
        metaRow.style.cssText = 'display:flex;gap:8px;align-items:center;font-size:11px;margin-top:2px;line-height:1.3;';

        const countEl = doc.createElement('span');
        countEl.id = COUNT_ID;
        countEl.textContent = '0/' + MAX_CLOSING_FREE_INPUT_LEN;
        countEl.style.cssText = 'flex:none;font-variant-numeric:tabular-nums;';

        const hintEl = doc.createElement('span');
        hintEl.id = HINT_ID;
        hintEl.textContent = CLOSING_FREE_HINT_TEXT;
        hintEl.style.cssText = 'opacity:0.78;';

        metaRow.appendChild(countEl);
        metaRow.appendChild(hintEl);
        bar.appendChild(metaRow);

        const errEl = doc.createElement('div');
        errEl.id = ERR_ID;
        errEl.style.cssText = 'display:none;color:#d64545;font-size:11px;margin-top:2px;font-weight:bold;';
        bar.appendChild(errEl);

        // 插到按钮行容器之前（独立整行）；外层容器异常时退回 closeBtn 前面
        const host = closeBtn.parentElement.parentElement || closeBtn.parentElement;
        if (closeBtn.parentElement.parentElement && typeof host.insertBefore === 'function') {
            host.insertBefore(bar, closeBtn.parentElement);
        } else if (typeof closeBtn.parentElement.insertBefore === 'function') {
            closeBtn.parentElement.insertBefore(bar, closeBtn);
        }
    }

    let prevHidden = null;
    const syncVisible = () => {
        const hidden = (closeBtn.classList && closeBtn.classList.contains('hidden'))
            || (closeBtn.style && closeBtn.style.display === 'none');
        // 对话由开转关（含自动封珠/切场景等不走按钮的路径）：清掉遗留自由结束输入，绝不串到下一场对话
        if (hidden && prevHidden !== true) {
            const inputNow = _inputEl(doc);
            if (inputNow && inputNow.value) clearClosingFreeInput(doc);
        }
        prevHidden = hidden;
        bar.style.display = hidden ? 'none' : 'block';
    };
    syncVisible();
    if (typeof MutationObserver !== 'undefined' && !bar.__observedCloseBtn) {
        try {
            const ob = new MutationObserver(syncVisible);
            ob.observe(closeBtn, { attributes: true, attributeFilter: ['class', 'style'] });
            bar.__observedCloseBtn = true;
        } catch (_) {}
    }
    return bar;
}

/** 默认确认弹窗（复用 movement-dialog.openMovementDialog，UI 体系统一） */
async function _defaultConfirmGoTo({ sceneName }) {
    try {
        const m = await import('./movement-dialog.js?v=91');
        if (!m || typeof m.openMovementDialog !== 'function') return false;
        return await new Promise((resolve) => {
            let settled = false;
            const done = (v) => { if (!settled) { settled = true; resolve(v); } };
            m.openMovementDialog({
                title: `结束对话并前往${sceneName}？`,
                message: `将按你的结束动作收束这段对话，封珠成功后移动前往「${sceneName}」。`,
                options: [
                    {
                        id: 'end-and-go', label: `结束并前往${sceneName}`,
                        hint: '先结束这段对话，再移动到该处',
                        onSelect: () => { done(true); if (typeof m.closeMovementDialog === 'function') m.closeMovementDialog(); }
                    },
                    { id: 'stay', label: '留下继续对话' }
                ],
                onClose: () => done(false)
            });
        });
    } catch (_) { return false; }
}

async function _defaultConfirmAmbiguous({ ambiguousPlace }) {
    try {
        const m = await import('./movement-dialog.js?v=91');
        if (!m || typeof m.openMovementDialog !== 'function') return false;
        return await new Promise((resolve) => {
            let settled = false;
            const done = (v) => { if (!settled) { settled = true; resolve(v); } };
            m.openMovementDialog({
                title: '目的地未唯一确认',
                message: `你写的去处「${ambiguousPlace}」没能唯一确认到具体房间（可能同名多处或暂不可达），本次不会自动移动位置。`,
                options: [
                    {
                        id: 'text-only', label: '仍只结束对话（不移动）',
                        hint: '只收束这段对话文字，人物位置不变',
                        onSelect: () => { done(true); if (typeof m.closeMovementDialog === 'function') m.closeMovementDialog(); }
                    },
                    { id: 'edit', label: '返回修改动作' }
                ],
                onClose: () => done(false)
            });
        });
    } catch (_) { return false; }
}

/**
 * 自由结束输入方案甲编排（纯依赖注入，便于单测与多入口复用）。
 * 返回 { handled, result, skipReport }：skipReport=true 时调用方不得再走 reportSealResult（防把拦截/取消/400 误报成「封珠失败」）。
 */
export async function runFreeClosingFlow({
    text, closeCurrentDialogue, api = dialogueApi,
    confirmDialog = _defaultConfirmGoTo, confirmAmbiguous = _defaultConfirmAmbiguous,
    goToScene, showToast, showError, clearInput,
    gameId = '', saveId = '', currentSceneId = ''
} = {}) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) return { handled: false, result: null, skipReport: false };

    const reportError = typeof showError === 'function' ? showError : ((m) => showClosingFreeError(m));
    const doClear = typeof clearInput === 'function' ? clearInput : (() => clearClosingFreeInput());

    // ① 本地即时校验（不过不请求、不丢文本、skipReport 防误弹封珠失败）
    const localChk = validateClosingFreeInput(raw);
    if (!localChk.ok) {
        reportError(localChk.reason);
        if (typeof showToast === 'function') showToast(localChk.reason, 'error');
        return { handled: true, result: { closingFreeInputRejected: true, reason: localChk.reason }, skipReport: true };
    }

    // ② 只读目的地预检（只读口失败降级为「无匹配只收束文字」，绝不因预检异常阻断玩家结束）
    let pre = { matched: false, ambiguousPlace: '' };
    try {
        if (api && typeof api.resolveClosingDestination === 'function') {
            const resp = await api.resolveClosingDestination({ gameId, saveId, freeText: raw, currentSceneId });
            const d = (resp && resp.data) || resp || {};
            pre = { matched: d.matched === true, sceneId: d.sceneId || null, sceneName: d.sceneName || '', ambiguousPlace: d.ambiguousPlace || '' };
        }
    } catch (_) { pre = { matched: false, ambiguousPlace: '' }; }

    // ③ 明确异地目的地 ⇒ 确认「结束并前往」→ 先封珠 → 后走原移动链
    if (pre.matched && pre.sceneId) {
        const okGo = await confirmDialog({ sceneId: pre.sceneId, sceneName: pre.sceneName || pre.sceneId });
        if (!okGo) return { handled: true, result: null, skipReport: true };
        const sealRes = await closeCurrentDialogue('natural', { playerInvite: null, closingFreeText: raw });
        const sealedOk = !!(sealRes && !sealRes.sealPending && !sealRes.playerInviteRejected && !sealRes.closingFreeInputRejected);
        if (!sealedOk) {
            if (sealRes && sealRes.closingFreeInputRejected) {
                reportError(sealRes.message || sealRes.reason || '结束输入未通过校验');
            }
            return { handled: true, result: sealRes || null, skipReport: true };
        }
        doClear();
        if (typeof goToScene === 'function') await goToScene(pre.sceneId);
        return { handled: true, result: sealRes, skipReport: false };
    }

    // ④ 明确写了地名但未唯一确认 ⇒ 弹明示（不自动移动），由玩家决定只结束还是返回改字
    if (pre.ambiguousPlace) {
        const stillSeal = await confirmAmbiguous({ ambiguousPlace: pre.ambiguousPlace });
        if (!stillSeal) return { handled: true, result: null, skipReport: true };
    }

    // ⑤ 普通只收束文字（绝不移动玩家坐标）
    const sealRes = await closeCurrentDialogue('natural', { playerInvite: null, closingFreeText: raw });
    if (sealRes && sealRes.closingFreeInputRejected) {
        const msg = sealRes.message || sealRes.reason || '结束输入未通过校验';
        reportError(msg);
        return { handled: true, result: sealRes, skipReport: true };
    }
    if (sealRes && !sealRes.sealPending) doClear();
    return { handled: true, result: sealRes || null, skipReport: !(sealRes && !sealRes.sealPending) };
}

/**
 * 供 `#dialogue-close` 按钮处理器一行调用的包装（从 DOM 读文本、接真实 toast 与移动链）。
 * 返回 { handled, result, skipReport }；无输入时 handled:false 由调用方走原默认模板路径。
 */
export async function runClosingButtonClick({ closeCurrentDialogue, doc = document } = {}) {
    const text = getClosingFreeInputText(doc);
    const raw = String(text || '').trim();
    if (!raw) return { handled: false, result: null, skipReport: false };

    let curSceneId = '';
    let gid = '';
    let sid = '';
    try {
        const stMod = await import('./state.js?v=91');
        const st = (stMod && stMod.state) || (stMod && stMod.default) || {};
        curSceneId = st.currentSceneId || (st.save && st.save.data && st.save.data.worldState && st.save.data.worldState.currentLocation) || '';
        gid = st.gameId || '';
        sid = st.saveId || '';
    } catch (_) {}

    const showToastSafe = (msg, type) => {
        import('./menu-panel.js?v=91').then(m => { if (m && typeof m.showToast === 'function') m.showToast(msg, type || 'info'); }).catch(() => {});
    };

    const out = await runFreeClosingFlow({
        text: raw,
        closeCurrentDialogue,
        api: dialogueApi,
        gameId: gid, saveId: sid, currentSceneId: curSceneId,
        showError: (m) => showClosingFreeError(m, doc),
        clearInput: () => clearClosingFreeInput(doc),
        showToast: showToastSafe,
        goToScene: async (sceneId) => {
            const pm = await import('./panels.js?v=91');
            if (pm && typeof pm.moveToScene === 'function') await pm.moveToScene(sceneId);
        }
    });
    if (out && out.handled && out.skipReport && out.result == null) {
        // 取消（玩家主动选择不结束）只静默返回，不弹任何失败提示
        return { handled: true, result: null, skipReport: true };
    }
    return out;
}
