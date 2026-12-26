/** P2.6 自由输入后的确定性非模态游境提示；发现权威只在后端 discovery 集合。 */

import { state } from './state.js?v=84';
import { requestRealmHint } from './terminal-realm-api.js?v=84';
import { enterRealm, getActiveRealm } from './realm-layer.js?v=84';

let sequence = 0;
let selectedDimension = '';
let listenerBound = false;

function bindListener() {
    if (listenerBound || typeof document === 'undefined') return;
    listenerBound = true;
    document.addEventListener('realm:sign-selected', event => {
        selectedDimension = event.detail?.dimension || '';
    });
    document.addEventListener('realm:view-changed', () => {
        if (getActiveRealm()) clearRealmHint();
    });
}

export function clearRealmHint() {
    sequence += 1;
    const host = document.getElementById('realm-interaction-hint');
    if (host) {
        host.hidden = true;
        host.replaceChildren();
    }
}

function renderHint(hint) {
    const host = document.getElementById('realm-interaction-hint');
    if (!host || !hint || state.layerMode === 'realm' || getActiveRealm()) return;
    // 非模态：不弹层、不调用 focus、不改输入值；仅在本节点内替换一条旧提示。
    const text = document.createElement('span');
    text.className = 'realm-interaction-hint-text';
    text.textContent = hint.text || '';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'realm-interaction-hint-button';
    button.textContent = '循迹探入';
    button.setAttribute('aria-label', `循迹探入·${hint.title || '游境'}`);
    button.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        void enterRealm({
            saveId: state.saveId,
            parentSceneId: state.currentSceneId || state.save?.data?.worldState?.currentLocation,
            passageKey: hint.passageKey
        });
    });
    const scrollHost = document.getElementById('dialogue-text');
    const scrollTop = scrollHost?.scrollTop ?? null;
    host.replaceChildren(text, button);
    host.hidden = false;
    // 若用户此刻没有自行滚动，只抵掉本节点插入可能造成的布局影响；绝不主动滚到底。
    if (scrollHost && scrollTop !== null && scrollHost.scrollTop !== scrollTop) scrollHost.scrollTop = scrollTop;
}

export async function refreshRealmHint({ message = '', responseText = '' } = {}) {
    if (typeof document === 'undefined' || state.layerMode === 'realm' || getActiveRealm()) return null;
    bindListener();
    const saveId = state.saveId;
    const parentSceneId = state.currentSceneId || state.save?.data?.worldState?.currentLocation;
    if (!saveId || !parentSceneId) return null;
    // 清理上一轮的时序与文案同步发生；不让异步 import 的清屏在成功回包后误杀新 hint。
    clearRealmHint();
    const ticket = ++sequence;
    try {
        const result = await requestRealmHint({ saveId, parentSceneId, message, responseText, dimension: selectedDimension });
        if (ticket !== sequence || state.layerMode === 'realm' || getActiveRealm()) return null;
        if (!result?.hint) {
            clearRealmHint();
            return null;
        }
        renderHint(result.hint);
        return result.hint;
    } catch (_) {
        if (ticket === sequence) clearRealmHint();
        return null;
    }
}

export const __test = { refreshRealmHint, renderHint, clearRealmHint };
