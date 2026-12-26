/** P2.5B/P2.6 左侧六观／游境窄轨。六观点击只读已缓存公开观签；动作才调用 observe/explore/enter。 */

import { state } from './state.js?v=84';
import {
    availableRealms,
    readRealmSigns,
    observeRealm,
    exploreRealm
} from './terminal-realm-api.js?v=84';
import { enterRealm, getActiveRealm } from './realm-layer.js?v=84';

let bound = false;
let contextKey = '';
let loadedKey = '';
let entries = [];
let signs = [];
let loading = null;
let selectedDimension = '';
const exploreRequests = new Map();

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function currentContext() {
    return {
        saveId: state.saveId || '',
        parentSceneId: state.currentSceneId || state.save?.data?.worldState?.currentLocation || ''
    };
}

function publicViews() {
    return (Array.isArray(state.currentScene?.sixViews) ? state.currentScene.sixViews : [])
        .map(view => ({
            dimension: typeof view?.dimension === 'string' ? view.dimension : '',
            description: typeof view?.description === 'string' ? view.description : ''
        }))
        .filter(view => view.dimension.trim() || view.description.trim());
}

function fallbackSigns() {
    return publicViews().map(view => ({
        ...view,
        actions: entries.filter(entry => entry.dimension === view.dimension).map(entry => ({
            type: 'enter',
            passageKey: entry.passageKey,
            title: entry.title,
            dimension: entry.dimension,
            status: entry.status,
            hasSealedRealm: entry.hasSealedRealm,
            label: `${entry.hasSealedRealm ? '回访' : (entry.status === 'exploring' ? '续探' : '探入')}·${entry.title}`
        }))
    }));
}

export function renderRealmRail() {
    if (typeof document === 'undefined') return;
    const rail = document.getElementById('realm-rail');
    if (!rail) return;
    const context = currentContext();
    const views = publicViews();
    rail.hidden = !context.saveId || !context.parentSceneId;
    document.body?.classList.toggle('realm-rail-visible', !rail.hidden);
    document.body?.classList.toggle('realm-rail-has-entries', entries.length > 0);
    const viewHost = document.getElementById('realm-rail-views');
    const entryHost = document.getElementById('realm-rail-entries');
    if (!viewHost || !entryHost) return;
    viewHost.innerHTML = views.map(view => `
        <button type="button" class="realm-rail-sign" data-realm-view="${escapeHtml(view.dimension)}" title="${escapeHtml(view.dimension)}">
            ${escapeHtml(view.dimension || '未名')}
        </button>
    `).join('');
    const active = getActiveRealm();
    entryHost.innerHTML = entries.map(entry => `
        <button type="button"
            class="realm-rail-entry origin-${entry.origin === 'author' ? 'author' : 'ai'}${active?.passageKey === entry.passageKey && active?.parentSceneId === context.parentSceneId ? ' is-active' : ''}"
            data-realm-passage="${escapeHtml(entry.passageKey)}"
            data-origin="${escapeHtml(entry.origin)}"
            title="${escapeHtml(entry.title)} · ${entry.hasSealedRealm ? '回访' : (entry.status === 'exploring' ? '续探' : '探入')}">
            <span class="realm-rail-entry-title">◇ ${escapeHtml(entry.title)}</span>
            <span class="realm-rail-entry-mark">${entry.hasSealedRealm ? '回访' : (entry.status === 'exploring' ? '续探' : '探入')}</span>
        </button>
    `).join('');
}

export function showPublicView(dimension, { toggle = true } = {}) {
    const view = signs.find(item => item.dimension === dimension) || fallbackSigns().find(item => item.dimension === dimension);
    const detail = document.getElementById('realm-rail-detail');
    if (!detail || !view) return;
    if (toggle && selectedDimension === dimension && !detail.hidden) {
        hidePublicView();
        return;
    }
    selectedDimension = dimension;
    const actions = Array.isArray(view.actions) ? view.actions : [];
    detail.innerHTML = `
        <div class="realm-rail-detail-title"><span>${escapeHtml(view.dimension || '未名之观')}</span><button type="button" class="realm-rail-detail-close" data-realm-close aria-label="收起观签">收起</button></div>
        <div class="realm-rail-detail-text">${escapeHtml(view.description)}</div>
        <div class="realm-rail-detail-actions">
            ${actions.map(action => `
                <button type="button" class="realm-rail-detail-action" data-realm-action="${escapeHtml(action.type)}"
                    data-realm-dimension="${escapeHtml(view.dimension)}"
                    ${action.passageKey ? `data-realm-passage="${escapeHtml(action.passageKey)}"` : ''}>
                    ${escapeHtml(action.label || (action.type === 'enter' ? '探入' : '循此探寻'))}
                </button>
            `).join('')}
        </div>
        <div class="realm-rail-detail-status" aria-live="polite"></div>
    `;
    detail.hidden = false;
    document.dispatchEvent(new CustomEvent('realm:sign-selected', { detail: { dimension } }));
}

export function hidePublicView() {
    const detail = document.getElementById('realm-rail-detail');
    if (!detail) return;
    detail.hidden = true;
    detail.innerHTML = '';
    selectedDimension = '';
    document.dispatchEvent(new CustomEvent('realm:sign-selected', { detail: { dimension: '' } }));
}

function detailStatus(text, isError = false) {
    const status = document.querySelector('#realm-rail-detail .realm-rail-detail-status');
    if (status) {
        status.textContent = text;
        status.dataset.error = isError ? 'true' : 'false';
    }
}

function newRequestId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function runObserve(dimension) {
    const context = currentContext();
    detailStatus('正在读取此观的公开线索…');
    await observeRealm({ ...context, dimension });
    await refreshRealmRail({ force: true });
    showPublicView(dimension, { toggle: false });
    detailStatus('已发现；仍需你显式探入。');
}

async function runExplore(dimension) {
    const context = currentContext();
    const key = `${context.saveId}|${context.parentSceneId}|${dimension}`;
    const requestId = exploreRequests.get(key) || newRequestId();
    exploreRequests.set(key, requestId);
    for (let attempt = 0; attempt < 240; attempt += 1) {
        detailStatus(attempt ? '仍在续做同一次探寻…' : '正在探寻；不会自动进入。');
        const result = await exploreRealm({ ...context, dimension, requestId });
        if (result?.status !== 'generating') {
            exploreRequests.delete(key);
            await refreshRealmRail({ force: true });
            showPublicView(dimension, { toggle: false });
            detailStatus('已发现；请另行点击探入。');
            return result;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
    }
    detailStatus('探寻仍在进行，可稍后以同一请求续做。', true);
    return null;
}

function bindOnce() {
    if (bound || typeof document === 'undefined') return;
    const rail = document.getElementById('realm-rail');
    if (!rail) return;
    bound = true;
    rail.addEventListener('click', event => {
        if (event.target.closest('[data-realm-close]')) {
            event.stopPropagation();
            hidePublicView();
            return;
        }
        const view = event.target.closest('[data-realm-view]');
        if (view) {
            event.stopPropagation();
            showPublicView(view.getAttribute('data-realm-view'));
            return;
        }
        const action = event.target.closest('[data-realm-action]');
        if (action) {
            event.stopPropagation();
            const type = action.getAttribute('data-realm-action');
            const dimension = action.getAttribute('data-realm-dimension');
            const passageKey = action.getAttribute('data-realm-passage');
            if (type === 'enter') void enterRealm({ ...currentContext(), passageKey });
            if (type === 'observe') void runObserve(dimension).catch(error => detailStatus(error?.message || '观察失败', true));
            if (type === 'explore') void runExplore(dimension).catch(error => detailStatus(error?.message || '探寻失败', true));
            return;
        }
        const entry = event.target.closest('[data-realm-passage]');
        if (!entry) return;
        event.stopPropagation();
        void enterRealm({ ...currentContext(), passageKey: entry.getAttribute('data-realm-passage') });
    });
    document.addEventListener('realm:view-changed', () => {
        if (getActiveRealm()) {
            hidePublicView();
            const hint = document.getElementById('realm-interaction-hint');
            if (hint) { hint.hidden = true; hint.replaceChildren(); }
        }
        void refreshRealmRail({ force: true });
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !document.getElementById('realm-rail-detail')?.hidden) {
            event.stopPropagation();
            hidePublicView();
        }
    });
}

export async function refreshRealmRail({ force = false } = {}) {
    if (typeof document === 'undefined') return [];
    bindOnce();
    const context = currentContext();
    const nextKey = `${context.saveId}|${context.parentSceneId}`;
    if (!context.saveId || !context.parentSceneId) {
        entries = [];
        signs = [];
        contextKey = '';
        renderRealmRail();
        return [];
    }
    if (!force && nextKey === contextKey && loading) return loading;
    if (!force && nextKey === contextKey && nextKey === loadedKey) {
        renderRealmRail();
        return entries;
    }
    if (nextKey !== contextKey) {
        const detail = document.getElementById('realm-rail-detail');
        if (detail) {
            detail.hidden = true;
            detail.innerHTML = '';
        }
        selectedDimension = '';
        exploreRequests.clear();
    }
    contextKey = nextKey;
    loading = Promise.all([availableRealms(context), readRealmSigns(context)])
        .then(([available, publicSigns]) => {
            entries = Array.isArray(available) ? available.filter(item => item && item.passageKey) : [];
            signs = Array.isArray(publicSigns) ? publicSigns : fallbackSigns();
            loadedKey = nextKey;
            renderRealmRail();
            return entries;
        })
        .catch(error => {
            entries = [];
            signs = fallbackSigns();
            loadedKey = '';
            renderRealmRail();
            console.warn('[RealmRail] available/signs 读取失败:', error?.message || error);
            return [];
        })
        .finally(() => { loading = null; });
    return loading;
}

export async function initRealmRail() {
    bindOnce();
    renderRealmRail();
    return refreshRealmRail({ force: true });
}

export const __test = { renderRealmRail, refreshRealmRail, showPublicView, runObserve, runExplore };
