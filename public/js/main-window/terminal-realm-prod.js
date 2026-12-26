/**
 * TD-20261224-TERMINAL-REALM-PROD · 正式终态游境前端。
 * 认证 API 独立、无测试工具闸；正式状态只存 Mongo，刷新后重新读取。
 */
import { apiRequest } from './api.js?v=84';
import { state } from './state.js?v=84';
import {
    readRealmState,
    postRealmAction
} from './terminal-realm-api.js?v=84';

const BLUEPRINT_PARENT_SCENE_ID = 'dahuang/jiuqiu/qingqiu/luoxing/xijianchi';
const DEFAULT_PASSAGE_KEY = 'sword-echo';
const mountTokens = new WeakMap();

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function newRequestId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function contextFields(context) {
    return {
        saveId: context.saveId,
        parentSceneId: context.parentSceneId,
        passageKey: context.passageKey || DEFAULT_PASSAGE_KEY
    };
}

function queryString(context) {
    return new URLSearchParams(contextFields(context)).toString();
}

async function readState(context) {
    return readRealmState(context);
}

async function postRealm(action, context) {
    return postRealmAction(action, context);
}

async function postBlueprint(action, payload) {
    const call = () => apiRequest(`/terminal-realms/blueprint/${action}`, {
        method: 'POST',
        body: JSON.stringify(payload)
    });
    try {
        const result = await call();
        return result?.data || result;
    } catch (error) {
        // 仅传输层失败自动补一次；HTTP 业务拒绝不重试。请求体与 requestId 逐字不变。
        if (action !== 'generate' || error?.status) throw error;
        const result = await call();
        return result?.data || result;
    }
}

async function readBlueprintState(blueprintId) {
    const result = await apiRequest(`/terminal-realms/blueprint/state?blueprintId=${encodeURIComponent(blueprintId)}`);
    return result?.data || result;
}

function renderBlueprintPanel(container, record = null, error = null) {
    const candidate = record?.candidate || null;
    const passage = record?.passage || null;
    const status = record?.status || 'idle';
    const rejected = status === 'rejected';
    const candidateHtml = candidate ? `
        <div class="terminal-realm-passage" id="terminal-realm-prod-blueprint-candidate">
            <span class="terminal-realm-passage-title">${escapeHtml(passage?.title || '未命名图纸')}</span>
            <span class="terminal-realm-passage-dimension">${escapeHtml(candidate.dimension)}</span>
        </div>
        <div class="terminal-realm-meta" id="terminal-realm-prod-blueprint-id">blueprintId：<code>${escapeHtml(record.blueprintId)}</code></div>
        <div class="terminal-realm-meta">motifs：${escapeHtml((candidate.motifs || []).join('、'))} · atmosphere：${escapeHtml(candidate.atmosphere)}</div>
        <div class="terminal-realm-meta">evidenceDigest：<code>${escapeHtml(record.evidenceDigest)}</code></div>
    ` : '';
    const generateLabel = status === 'generating' ? '出图中…' : (status === 'activated' || rejected ? '重新出图' : 'AI 出图');
    container.innerHTML = `
        <div class="terminal-realm-state">AI 图纸 · 显式出图，机器核源后激活</div>
        <div class="terminal-realm-actions">
            <button type="button" id="terminal-realm-prod-blueprint-generate" data-prod-blueprint-action="generate" ${status === 'generating' ? 'disabled' : ''}>${generateLabel}</button>
            ${status === 'candidate' ? '<button type="button" id="terminal-realm-prod-blueprint-activate" data-prod-blueprint-action="activate">激活</button>' : ''}
        </div>
        <div class="terminal-realm-state" id="terminal-realm-prod-blueprint-state">图纸状态：${escapeHtml(status)}</div>
        ${rejected ? `<div class="terminal-realm-error">拒绝原因：${escapeHtml(record.rejectedReason || 'BLUEPRINT_REJECTED')}</div>` : ''}
        ${candidateHtml}
        <div class="terminal-realm-error" id="terminal-realm-prod-blueprint-error">${escapeHtml(error?.message || '')}</div>
    `;
}

function renderRealm(container, result) {
    const current = result || {};
    container.hidden = false;
    if (current.state === 'no_passage' || !current.passage) {
        container.innerHTML = '<div class="panel-empty terminal-realm-no-passage" id="terminal-realm-prod-no-passage">此刻未见可入之处</div>';
        container.hidden = true;
        return;
    }
    const sealed = current.persistentState === 'sealed' && typeof current.sealedText === 'string';
    const running = current.persistentState === 'activated' && current.generationState === 'running';
    const showRealm = sealed && current.view !== 'parent';
    const actionLabel = sealed ? '回访' : (current.failed ? '重试进入' : '进入');
    const errorHtml = current.failed
        ? `<div class="terminal-realm-error" id="terminal-realm-prod-error">${escapeHtml(current.error || current.lastGenerationError || '生成失败，activated passage 已保留。')}</div>`
        : '';
    const runningHtml = running
        ? '<div class="terminal-realm-state" id="terminal-realm-prod-generating">正在生成并封存，请稍后读取；不会重复调用生成器。</div>'
        : '';
    const realmHtml = showRealm ? `
        <div class="terminal-realm-sealed" id="terminal-realm-prod-sealed">
            <div class="terminal-realm-meta">localRealmId：<code id="terminal-realm-prod-id">${escapeHtml(current.localRealmId)}</code></div>
            <pre class="terminal-realm-sealed-text" id="terminal-realm-prod-sealed-text">${escapeHtml(current.sealedText)}</pre>
            <div class="terminal-realm-machine-text" id="terminal-realm-prod-machine-text">${escapeHtml(current.machineText || '')}</div>
        </div>
    ` : '';
    container.innerHTML = `
        <div class="terminal-realm-passage" id="terminal-realm-prod-passage">
            <span class="terminal-realm-passage-title">${escapeHtml(current.passage.title)}</span>
            <span class="terminal-realm-passage-dimension">${escapeHtml(current.passage.dimension)}</span>
        </div>
        <div class="terminal-realm-state" id="terminal-realm-prod-state">状态：${escapeHtml(current.state || current.persistentState || 'activated')}</div>
        ${errorHtml}
        ${runningHtml}
        <div class="terminal-realm-actions">
            ${running ? '' : `<button type="button" id="terminal-realm-prod-enter" data-prod-realm-action="enter">${actionLabel}</button>`}
            ${showRealm ? '<button type="button" id="terminal-realm-prod-continue" data-prod-realm-action="continue">终态继续探索</button>' : ''}
            ${showRealm ? '<button type="button" id="terminal-realm-prod-leave" data-prod-realm-action="leave">离开</button>' : ''}
        </div>
        ${realmHtml}
    `;
}

function renderRealmError(container, error) {
    container.hidden = false;
    container.innerHTML = `
        <div class="terminal-realm-error" id="terminal-realm-prod-error">入口读取失败：${escapeHtml(error?.message || '未知错误')}</div>
    `;
}

function bindRealmActions(container, context, runtime) {
    container.querySelectorAll('[data-prod-realm-action]').forEach(button => {
        button.addEventListener('click', () => {
            const action = button.getAttribute('data-prod-realm-action');
            if (['enter', 'read', 'continue', 'leave'].includes(action)) {
                void runRealmAction(action, container, context, runtime);
            }
        });
    });
}

function bindBlueprintActions(container, realmContainer, context, runtime) {
    container.querySelectorAll('[data-prod-blueprint-action]').forEach(button => {
        button.addEventListener('click', () => {
            const action = button.getAttribute('data-prod-blueprint-action');
            if (action === 'generate') void runBlueprintGenerate(container, realmContainer, context, runtime);
            if (action === 'activate') void runBlueprintActivate(container, realmContainer, context, runtime);
        });
    });
}

async function runRealmAction(action, container, context, runtime) {
    container.setAttribute('aria-busy', 'true');
    container.querySelectorAll('[data-prod-realm-action]').forEach(button => { button.disabled = true; });
    try {
        const result = await postRealm(action, context);
        renderRealm(container, result);
        bindRealmActions(container, context, runtime);
        await import('./realm-layer.js?v=84')
            .then(m => m.adoptRealmActionResult(action, result));
        if (action === 'enter' && result.persistentState === 'activated' && result.generationState === 'running') {
            void pollRealm(container, context, runtime);
        }
        return result;
    } catch (error) {
        renderRealmError(container, error);
        return null;
    } finally {
        container.removeAttribute('aria-busy');
    }
}

async function pollRealm(container, context, runtime) {
    const token = runtime.realmPoll = (runtime.realmPoll || 0) + 1;
    for (let attempt = 0; attempt < 240; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 250));
        if (runtime.realmPoll !== token || !container.isConnected) return null;
        const result = await readState(context);
        if (result.persistentState === 'sealed' || result.generationState !== 'running') {
            renderRealm(container, result);
            bindRealmActions(container, context, runtime);
            if (result.persistentState === 'sealed') {
                await import('./realm-layer.js?v=84')
                    .then(m => m.adoptRealmActionResult('enter', result));
            }
            return result;
        }
    }
    return null;
}

async function pollBlueprint(container, realmContainer, context, runtime, blueprintId) {
    const token = runtime.blueprintPoll = (runtime.blueprintPoll || 0) + 1;
    for (let attempt = 0; attempt < 240; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 250));
        if (runtime.blueprintPoll !== token || !container.isConnected) return null;
        const record = await readBlueprintState(blueprintId);
        runtime.record = record;
        renderBlueprintPanel(container, record);
        bindBlueprintActions(container, realmContainer, context, runtime);
        if (record.status !== 'generating') return record;
    }
    return null;
}

async function runBlueprintGenerate(container, realmContainer, context, runtime) {
    const previous = runtime.record;
    if (!runtime.requestId || ['candidate', 'activated', 'rejected'].includes(previous?.status)) {
        runtime.requestId = newRequestId();
    }
    const requestId = runtime.requestId;
    container.setAttribute('aria-busy', 'true');
    renderBlueprintPanel(container, { status: 'generating' });
    try {
        const record = await postBlueprint('generate', {
            saveId: context.saveId,
            parentSceneId: context.parentSceneId,
            requestId
        });
        runtime.record = record;
        if (record.candidate?.passageKey) context.passageKey = record.candidate.passageKey;
        renderBlueprintPanel(container, record);
        bindBlueprintActions(container, realmContainer, context, runtime);
        if (record.status === 'generating') {
            return await pollBlueprint(container, realmContainer, context, runtime, record.blueprintId);
        }
        return record;
    } catch (error) {
        if (error?.status && error.status < 500) runtime.record = { status: 'rejected', rejectedReason: error.code || 'REQUEST_REJECTED' };
        else runtime.record = previous || null;
        renderBlueprintPanel(container, runtime.record, error);
        bindBlueprintActions(container, realmContainer, context, runtime);
        return null;
    } finally {
        container.removeAttribute('aria-busy');
    }
}

async function runBlueprintActivate(container, realmContainer, context, runtime) {
    if (!runtime.record?.blueprintId) return null;
    container.setAttribute('aria-busy', 'true');
    try {
        const record = await postBlueprint('activate', { blueprintId: runtime.record.blueprintId });
        runtime.record = record;
        context.passageKey = record.candidate?.passageKey || record.passage?.passageId || context.passageKey;
        renderBlueprintPanel(container, record);
        bindBlueprintActions(container, realmContainer, context, runtime);
        const realm = await readState(context);
        renderRealm(realmContainer, realm);
        bindRealmActions(realmContainer, context, runtime);
        await import('./realm-rail.js?v=84')
            .then(m => m.refreshRealmRail({ force: true }));
        return record;
    } catch (error) {
        renderBlueprintPanel(container, runtime.record, error);
        bindBlueprintActions(container, realmContainer, context, runtime);
        return null;
    } finally {
        container.removeAttribute('aria-busy');
    }
}

export async function mountTerminalRealmProd(container, context) {
    if (!container || !context?.saveId || !context?.parentSceneId) return { available: false, reason: 'missing-context' };
    const token = (mountTokens.get(container) || 0) + 1;
    mountTokens.set(container, token);
    const actualContext = { ...context, passageKey: context.passageKey || DEFAULT_PASSAGE_KEY };
    const runtime = { record: null, requestId: null, realmPoll: 0, blueprintPoll: 0 };
    container.hidden = false;
    // P2.6：旧“AI 出图／激活”面板退出玩家 UI；观签是唯一玩家 AI 发现入口。
    container.innerHTML = '<div id="terminal-realm-prod-state-view"></div>';
    const realmContainer = container.querySelector('#terminal-realm-prod-state-view');
    try {
        const result = await readState(actualContext);
        if (mountTokens.get(container) !== token) return { available: false, reason: 'superseded' };
        renderRealm(realmContainer, result);
        bindRealmActions(realmContainer, actualContext, runtime);
        // 非图纸场景的无入口态不保留技术空面板；公开六观与左轨仍照常。
        if (result.state === 'no_passage') {
            container.hidden = true;
        }
        return { available: true, state: result, blueprint: runtime.record };
    } catch (error) {
        renderRealmError(realmContainer, error);
        return { available: false, error };
    }
}

function currentContext() {
    return {
        saveId: state.saveId,
        parentSceneId: state.currentSceneId || state.save?.data?.worldState?.currentLocation || ''
    };
}

function scanMainWindow() {
    const legacy = document.querySelector('#terminal-realm-live');
    if (!legacy) return;
    let container = document.querySelector('#terminal-realm-prod');
    if (!container) {
        container = document.createElement('div');
        container.id = 'terminal-realm-prod';
        container.className = 'terminal-realm-live terminal-realm-prod';
        legacy.parentNode.insertBefore(container, legacy);
    }
    const context = currentContext();
    const key = `${context.saveId || ''}|${context.parentSceneId || ''}`;
    if (!context.saveId || !context.parentSceneId || container.dataset.contextKey === key) return;
    container.dataset.contextKey = key;
    void mountTerminalRealmProd(container, context);
}

if (typeof document !== 'undefined') {
    const observer = new MutationObserver(scanMainWindow);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanMainWindow, { once: true });
    else scanMainWindow();
}

export const __test = {
    contextFields,
    queryString,
    readState,
    postRealm,
    postBlueprint,
    readBlueprintState,
    renderBlueprintPanel,
    renderRealm,
    runBlueprintGenerate,
    runBlueprintActivate,
    runRealmAction
};
