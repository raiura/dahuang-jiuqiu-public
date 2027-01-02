/**
 * P2.5B · realm 只复用主聊天呈现壳。
 * enter/revisit/leave/continue/seal 均不调普通 dialogue AI/开珠/封珠/续珠。
 * terminal 自由输入只到固定 continue；explore 只走自己的真实 AI opening/turn/seal。
 */

import { state, setState } from './state.js?v=91';
import { displayDialogueItem, advanceDialogue } from './dialogue-service.js?v=91';
import { setLayerMode } from './layer-mode.js?v=91';
import {
    postRealmAction,
    readActiveRealm,
    readRealmState,
    realmContextFields
} from './terminal-realm-api.js?v=91';
import {
    snapshotDialogueLayer,
    restoreDialogueLayer
} from './movement-layer.js?v=91';

export const REALM_TERMINAL_REPLY = '此处已到尽头。可回看旧痕，或沿原路返回。';

let activeRealm = null;
let realmBusy = false;

function announceChange() {
    if (typeof document === 'undefined') return;
    document.dispatchEvent(new CustomEvent('realm:view-changed', {
        detail: { active: !!activeRealm, localRealmId: activeRealm?.localRealmId || null }
    }));
}

function showText(text, speaker = '旁白', type = '旁白') {
    displayDialogueItem({
        type,
        speaker,
        content: String(text || ''),
        resonance: 0
    }, null, -1, { silentVoice: true });
}

function explorationPages(exploration) {
    const pages = [];
    const pushText = (text, type = '旁白', speaker = '旁白') => {
        for (const content of paginateText(text)) pages.push({ type, speaker, content });
    };
    pushText(exploration?.openingText);
    for (const turn of exploration?.turns || []) {
        pages.push({ type: '玩家', speaker: '你', content: String(turn.input || '') });
        pushText(turn.response);
    }
    return pages.filter(page => page.content);
}

const REALM_PAGE_MAX = 220;

function takeGraphemes(text, limit) {
    if (typeof Intl?.Segmenter !== 'function') return String(text).slice(0, limit);
    const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
    return Array.from(segmenter.segment(String(text))).slice(0, limit).map(item => item.segment).join('');
}

function paginateText(text) {
    const lines = String(text || '').split(/\n+/).map(line => line.trim()).filter(Boolean);
    const pages = [];
    for (const line of lines) {
        let rest = line;
        while (rest.length > REALM_PAGE_MAX) {
            const head = takeGraphemes(rest, REALM_PAGE_MAX);
            const punctuation = Math.max(
                head.lastIndexOf('。'), head.lastIndexOf('！'), head.lastIndexOf('？'), head.lastIndexOf('；')
            );
            const cut = punctuation >= 60 ? punctuation + 1 : head.length;
            pages.push(rest.slice(0, cut).trim());
            rest = rest.slice(cut).trim();
        }
        if (rest) pages.push(rest);
    }
    return pages;
}

function sealedPages(text) {
    return paginateText(text).map(content => ({ type: '旁白', speaker: '旁白', content }));
}

function currentRealmPages() {
    return activeRealm?.persistentState === 'exploring'
        ? explorationPages(activeRealm.exploration)
        : sealedPages(activeRealm?.sealedText);
}

function queueCurrentRealmPage(startIndex = 0) {
    const pages = currentRealmPages().slice(Math.max(0, startIndex));
    const items = pages.map(page => ({ ...page, resonance: 0 }));
    if (items.length) {
        displayDialogueItem(items[0], null, -1, { silentVoice: false });
        setState({ realmQueue: items.slice(1) });
    } else {
        setState({ realmQueue: [] });
    }
}

function showRealmError(message) {
    const text = String(message || '游境互动失败，请稍后重试');
    import('./menu-panel.js?v=91').then(m => m.showToast(text, 'error')).catch(() => {});
}

function applyRealmControls() {
    if (!activeRealm || state.layerMode !== 'realm') return;
    const closeBtn = document.getElementById('dialogue-close');
    const sendBtn = document.getElementById('dialogue-send');
    const input = document.getElementById('dialogue-input');
    const exploring = activeRealm?.persistentState === 'exploring';
    const turnLimit = exploring && (activeRealm?.exploration?.turns || []).length >= 20;
    const hasMorePages = state.realmQueue.length > 0;
    if (closeBtn) {
        closeBtn.textContent = '离开游境';
        closeBtn.title = exploring ? '离开游境（保留探索，不自动珍藏、不推辰）' : '离开游境（只回父场景，不封珠、不推辰）';
    }
    if (sendBtn) sendBtn.textContent = hasMorePages ? '继续' : exploring ? '续写' : '继续';
    if (input) {
        input.placeholder = exploring
            ? (turnLimit ? '已探索 20 轮；请珍藏此境或离开' : '在此境自由行动或言说，由真实 AI 续写（至多 20 轮）')
            : '可自由输入；终态只回以固定旧痕提示';
        input.disabled = realmBusy || turnLimit || hasMorePages;
    }
    if (sendBtn) sendBtn.disabled = realmBusy || turnLimit;
    if (closeBtn) closeBtn.disabled = realmBusy;
    const sealBtn = document.getElementById('realm-seal');
    if (sealBtn) {
        sealBtn.hidden = !exploring;
        sealBtn.classList.toggle('hidden', !exploring);
        sealBtn.disabled = realmBusy;
        sealBtn.title = '把开场与全部互动凝为固定终章；首次封存只产一颗游境珠';
    }
}

function setBusy(on) {
    realmBusy = !!on;
    setState({ _realmLoading: realmBusy });
    applyRealmControls();
    import('./hud.js?v=91').then(m => m.updateHUD()).catch(() => {});
}

export function getActiveRealm() {
    return activeRealm;
}

export function showRealmParentToast() {
    import('./menu-panel.js?v=91')
        .then(m => m.showToast('游境中请先离开，再移动或推进时辰', 'info'))
        .catch(() => {});
}

/** 将 sealedText 或同一 exploration 放入主聊天；NPC 不因父场景在场而自动进入。 */
export function presentRealm(result, { revealLatestTurn = false, force = false } = {}) {
    const sealed = result?.persistentState === 'sealed' && typeof result?.sealedText === 'string';
    const exploring = result?.persistentState === 'exploring' && typeof result?.exploration?.openingText === 'string';
    if (!result || (!sealed && !exploring)) return false;
    if (state.layerMode === 'movement' || (state._dialogueLoading && !force)) return false;
    if (state.layerMode !== 'realm') {
        snapshotDialogueLayer();
        setLayerMode('realm');
    }
    activeRealm = {
        ...realmContextFields({
            saveId: result.saveId || state.saveId,
            parentSceneId: result.parentSceneId,
            passageKey: result.passageKey || result.passageId
        }),
        localRealmId: result.localRealmId,
        sealedText: result.sealedText,
        persistentState: result.persistentState,
        interactionMode: result.interactionMode || result.passage?.interactionMode || (exploring ? 'explore' : 'terminal'),
        exploration: result.exploration || null,
        origin: result.origin || '',
        passage: result.passage || null
    };
    const pages = explorationPages(activeRealm.exploration);
    const latestPlayerIndex = pages.reduce((found, page, index) => page.type === '玩家' ? index : found, -1);
    queueCurrentRealmPage(revealLatestTurn && latestPlayerIndex >= 0 ? latestPlayerIndex : 0);
    applyRealmControls();
    setBusy(false);
    announceChange();
    return true;
}

function finishLocalLeave() {
    activeRealm = null;
    setState({ realmQueue: [] });
    if (state.layerMode === 'realm') setLayerMode('dialogue');
    restoreDialogueLayer();
    const sealBtn = document.getElementById('realm-seal');
    if (sealBtn) { sealBtn.hidden = true; sealBtn.classList.add('hidden'); }
    const input = document.getElementById('dialogue-input');
    if (input) input.value = '';
    setBusy(false);
    announceChange();
}

/** 供既有场景面板与左轨共用同一个回包分流口。 */
export async function adoptRealmActionResult(action, result) {
    if (!result) return false;
    if (result.failed) {
        showRealmError(result.error || 'AI 游境互动失败');
        return true;
    }
    if (['enter', 'read', 'seal'].includes(action) && ['sealed', 'exploring'].includes(result.persistentState)) {
        return presentRealm(result);
    }
    if (action === 'continue') {
        if (state.layerMode !== 'realm') return false;
        if (result.persistentState === 'exploring') return presentRealm(result, { revealLatestTurn: true });
        showText(result.machineText || REALM_TERMINAL_REPLY);
        return true;
    }
    if (action === 'leave') {
        finishLocalLeave();
        return true;
    }
    return false;
}

export async function enterRealm(context) {
    if (state.layerMode === 'movement') {
        showRealmParentToast();
        return null;
    }
    if (state._dialogueLoading || realmBusy) return null;
    setBusy(true);
    try {
        let result = await postRealmAction('enter', context);
        // running 只轮询既有完整 triple；exploring/sealed 才进入主聊天，不重跑生成器或重开互动。
        for (let attempt = 0; ['activated', 'exploring'].includes(result?.persistentState) && result?.generationState === 'running' && attempt < 240; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 250));
            result = await readRealmState(context);
        }
        await adoptRealmActionResult('enter', result);
        return result;
    } catch (error) {
        showRealmError(error?.message || '进入游境失败');
        return null;
    } finally {
        setBusy(false);
    }
}

export async function continueRealmFromInput(_freeText = '') {
    if (state.layerMode !== 'realm' || !activeRealm || realmBusy) return null;
    const exploring = activeRealm.persistentState === 'exploring';
    if (state.realmQueue.length) {
        await advanceDialogue();
        applyRealmControls();
        return { action: 'page', persistentState: activeRealm.persistentState };
    }
    if (exploring && !String(_freeText || '').trim()) {
        showRealmError('请输入这一轮的言行，再由 AI 续写。');
        return null;
    }
    const input = document.getElementById('dialogue-input');
    if (input && !exploring) input.value = '';
    setBusy(true);
    try {
        // terminal 自由文本仍被忽略；explore 只把文本交给自己 continue 的真实 AI。
        const result = await postRealmAction('continue', {
            ...activeRealm,
            ...(exploring ? { message: String(_freeText || '').trim() } : {})
        });
        await adoptRealmActionResult('continue', result);
        if (exploring && input) input.value = '';
        return result;
    } catch (error) {
        showRealmError(`续写失败，既有探索已保留：${error?.message || '请稍后重试'}`);
        return null;
    } finally {
        setBusy(false);
    }
}

export async function leaveRealm() {
    if (state.layerMode !== 'realm' || !activeRealm || realmBusy) return null;
    setBusy(true);
    try {
        const result = await postRealmAction('leave', activeRealm);
        await adoptRealmActionResult('leave', result);
        return result;
    } catch (error) {
        showRealmError(error?.message || '离开游境失败');
        return null;
    } finally {
        setBusy(false);
    }
}

export async function sealRealm() {
    if (state.layerMode !== 'realm' || activeRealm?.persistentState !== 'exploring' || realmBusy) return null;
    setBusy(true);
    try {
        const result = await postRealmAction('seal', activeRealm);
        await adoptRealmActionResult('seal', result);
        return result;
    } catch (error) {
        showRealmError(`珍藏失败，仍保留探索，可离开或重试：${error?.message || '请稍后重试'}`);
        return null;
    } finally {
        setBusy(false);
    }
}

/** 刷新仅凭 saveId 主动发现；不读 layerSnapshot，也不读 localStorage。 */
export async function restoreActiveRealmFromServer(saveId = state.saveId) {
    if (!saveId) return null;
    const result = await readActiveRealm(saveId);
    if (result?.mode === 'realm' && ['sealed', 'exploring'].includes(result?.persistentState)) {
        presentRealm(result, { force: true });
        return result;
    }
    if (state.layerMode === 'realm') {
        activeRealm = null;
        setLayerMode('dialogue');
        restoreDialogueLayer();
        announceChange();
    }
    return result;
}

export const __test = {
    paginateText,
    presentRealm,
    adoptRealmActionResult,
    continueRealmFromInput,
    leaveRealm,
    sealRealm,
    restoreActiveRealmFromServer,
    getActiveRealm
};
