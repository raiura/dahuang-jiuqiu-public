/**
 * TD-20261224-TERMINAL-REALM-P1 / TD-20261224-REALM-BLUEPRINT
 * 主场景六观公开读面 + live 显式入口 + AI 图纸候选/激活。
 *
 * 六观只读既有 Scene，不看 sixViewPrompt；live/图纸只在既有测试工具开关下探测。
 * 这里不保存 blueprintId/localRealmId/sealedText/sealed，不接自由文本或 NPC 文本，不写位置/公共珠。
 */

import { apiRequest } from './api.js?v=91';

const PASSAGE_ID = 'sword-rift';
const BLUEPRINT_PASSAGE_ID = 'sword-echo';
const POLICY_ID = 'xijianchi-terminal-v1';
const BLUEPRINT_PARENT_SCENE_ID = 'dahuang/jiuqiu/qingqiu/luoxing/xijianchi';
const TEST_HEADER = { 'x-test-tools': '1' };

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function testToolsEnabled() {
    try { return localStorage.getItem('galgame_test_tools') === '1'; } catch (_) { return false; }
}

/** 公开读面只认 Scene 的真实 dimension+description，off 也逐字展示。 */
export function renderPublicSixViews(scene) {
    const views = (Array.isArray(scene?.sixViews) ? scene.sixViews : [])
        .map(view => ({
            dimension: typeof view?.dimension === 'string' ? view.dimension : '',
            description: typeof view?.description === 'string' ? view.description : ''
        }))
        .filter(view => view.dimension.trim() || view.description.trim());
    if (!views.length) {
        return '<div class="panel-empty scene-six-views-empty">暂无可观材料</div>';
    }
    return views.map(view => `
        <div class="scene-six-view" data-dimension="${escapeHtml(view.dimension)}">
            <div class="scene-six-view-dimension">${escapeHtml(view.dimension || '未名之观')}</div>
            <div class="scene-six-view-description">${escapeHtml(view.description)}</div>
        </div>
    `).join('');
}

function contextFields(context) {
    return {
        saveId: context.saveId,
        parentSceneId: context.parentSceneId,
        passageId: context.passageId || PASSAGE_ID
    };
}

function queryString(context) {
    return new URLSearchParams(contextFields(context)).toString();
}

async function readState(context) {
    const result = await apiRequest(`/test/terminal-realm-live/state?${queryString(context)}`, {
        headers: TEST_HEADER
    });
    return result?.data || result;
}

async function postAction(action, context) {
    const result = await apiRequest(`/test/terminal-realm-live/${action}`, {
        method: 'POST',
        headers: TEST_HEADER,
        // 请求严格三件：无 userId、无 evidence、无 NPC/自由文本。
        body: JSON.stringify(contextFields(context))
    });
    return result?.data || result;
}

async function postBlueprint(action, payload) {
    const result = await apiRequest(`/test/terminal-realm-blueprint/${action}`, {
        method: 'POST',
        headers: TEST_HEADER,
        body: JSON.stringify(payload)
    });
    return result?.data || result;
}

function prototypeBadge() {
    return '<div class="terminal-realm-prototype" id="terminal-realm-prototype">测试原型，未持久化</div>';
}

function renderState(container, result) {
    const state = result || {};
    container.hidden = false;
    if (state.state === 'no_passage' || !state.passage) {
        container.innerHTML = `
            ${prototypeBadge()}
            <div class="panel-empty terminal-realm-no-passage" id="terminal-realm-no-passage">此刻未见可入之处</div>
        `;
        return;
    }

    const sealed = state.persistentState === 'sealed' && typeof state.sealedText === 'string';
    const parentView = state.view === 'parent';
    const showRealm = sealed && !parentView;
    const actionLabel = sealed ? '回访' : '进入';
    const errorHtml = state.failed
        ? `<div class="terminal-realm-error" id="terminal-realm-error">${escapeHtml(state.error || '生成失败，已回到 latent。')}</div>`
        : '';
    const realmHtml = showRealm ? `
        <div class="terminal-realm-sealed" id="terminal-realm-sealed">
            <div class="terminal-realm-meta">localRealmId：<code id="terminal-realm-id">${escapeHtml(state.localRealmId)}</code></div>
            <pre class="terminal-realm-sealed-text" id="terminal-realm-sealed-text">${escapeHtml(state.sealedText)}</pre>
            <div class="terminal-realm-machine-text" id="terminal-realm-machine-text">${escapeHtml(state.machineText || '')}</div>
        </div>
    ` : '';

    container.innerHTML = `
        ${prototypeBadge()}
        <div class="terminal-realm-passage" id="terminal-realm-passage">
            <span class="terminal-realm-passage-title">${escapeHtml(state.passage.title)}</span>
            <span class="terminal-realm-passage-dimension">${escapeHtml(state.passage.dimension)}</span>
        </div>
        <div class="terminal-realm-state" id="terminal-realm-state">状态：${escapeHtml(state.state || 'latent')}</div>
        ${errorHtml}
        <div class="terminal-realm-actions">
            <button type="button" class="terminal-realm-enter" id="terminal-realm-enter" data-realm-action="${sealed ? 'read' : 'enter'}">${actionLabel}</button>
            ${showRealm ? '<button type="button" id="terminal-realm-continue" data-realm-action="continue">终态继续探索</button>' : ''}
            ${showRealm ? '<button type="button" id="terminal-realm-leave" data-realm-action="leave">离开</button>' : ''}
        </div>
        ${realmHtml}
    `;
}

function renderRequestError(container, error) {
    container.hidden = false;
    container.innerHTML = `
        ${prototypeBadge()}
        <div class="terminal-realm-error" id="terminal-realm-error">入口读取失败：${escapeHtml(error?.message || '未知错误')}</div>
    `;
}

async function runAction(action, container, context) {
    const buttons = [...container.querySelectorAll('[data-realm-action]')];
    buttons.forEach(button => { button.disabled = true; });
    container.setAttribute('aria-busy', 'true');
    try {
        const result = await postAction(action, context);
        renderState(container, result);
        // renderState 会替换按钮 DOM；新按钮必须重新绑定，否则“回访/继续/离开”只是摆设。
        bindActions(container, context);
        return result;
    } catch (error) {
        renderRequestError(container, error);
        return null;
    } finally {
        container.removeAttribute('aria-busy');
    }
}

function bindActions(container, context) {
    container.querySelectorAll('[data-realm-action]').forEach(button => {
        button.addEventListener('click', () => {
            const action = button.getAttribute('data-realm-action');
            if (!['enter', 'read', 'continue', 'leave'].includes(action)) return;
            void runAction(action, container, context);
        });
    });
}

function renderBlueprintPanel(container, record = null, error = null) {
    const candidate = record?.candidate || null;
    const passage = record?.passage || null;
    const status = record?.status || 'idle';
    const candidateHtml = candidate ? `
        <div class="terminal-realm-passage" id="terminal-realm-blueprint-candidate">
            <span class="terminal-realm-passage-title">${escapeHtml(passage?.title || '未命名图纸')}</span>
            <span class="terminal-realm-passage-dimension">${escapeHtml(candidate.dimension)}</span>
        </div>
        <div class="terminal-realm-meta" id="terminal-realm-blueprint-id">blueprintId：<code>${escapeHtml(record.blueprintId)}</code></div>
        <div class="terminal-realm-meta">motifs：${escapeHtml((candidate.motifs || []).join('、'))} · atmosphere：${escapeHtml(candidate.atmosphere)}</div>
        <div class="terminal-realm-meta">evidenceDigest：<code>${escapeHtml(record.evidenceDigest)}</code></div>
    ` : '';
    container.innerHTML = `
        <div class="terminal-realm-state">AI 图纸 · 仅显式作者测试动作触发出图</div>
        <div class="terminal-realm-actions">
            <button type="button" id="terminal-realm-blueprint-generate" data-blueprint-action="generate">AI 出图</button>
            ${status === 'candidate' ? '<button type="button" id="terminal-realm-blueprint-activate" data-blueprint-action="activate">激活</button>' : ''}
        </div>
        <div class="terminal-realm-state" id="terminal-realm-blueprint-state">图纸状态：${escapeHtml(status)}</div>
        ${candidateHtml}
        <div class="terminal-realm-error" id="terminal-realm-blueprint-error">${escapeHtml(error?.message || '')}</div>
    `;
}

function bindBlueprintActions(container, realmContainer, context, state) {
    container.querySelectorAll('[data-blueprint-action]').forEach(button => {
        button.addEventListener('click', () => {
            const action = button.getAttribute('data-blueprint-action');
            if (action === 'generate') void runBlueprintGenerate(container, realmContainer, context, state);
            if (action === 'activate') void runBlueprintActivate(container, realmContainer, context, state);
        });
    });
}

async function refreshRealm(realmContainer, context) {
    const result = await readState(context);
    renderState(realmContainer, result);
    bindActions(realmContainer, context);
    return result;
}

async function runBlueprintGenerate(container, realmContainer, context, state) {
    container.setAttribute('aria-busy', 'true');
    container.querySelectorAll('[data-blueprint-action]').forEach(button => { button.disabled = true; });
    try {
        const record = await postBlueprint('generate', {
            saveId: context.saveId,
            parentSceneId: context.parentSceneId,
            policyId: POLICY_ID
        });
        state.record = record;
        renderBlueprintPanel(container, record);
        bindBlueprintActions(container, realmContainer, context, state);
        return record;
    } catch (error) {
        renderBlueprintPanel(container, state.record, error);
        bindBlueprintActions(container, realmContainer, context, state);
        return null;
    } finally {
        container.removeAttribute('aria-busy');
    }
}

async function runBlueprintActivate(container, realmContainer, context, state) {
    if (!state.record?.blueprintId) return null;
    container.setAttribute('aria-busy', 'true');
    container.querySelectorAll('[data-blueprint-action]').forEach(button => { button.disabled = true; });
    try {
        const record = await postBlueprint('activate', { blueprintId: state.record.blueprintId });
        state.record = record;
        context.passageId = record.passage.passageId;
        renderBlueprintPanel(container, record);
        await refreshRealm(realmContainer, context);
        bindBlueprintActions(container, realmContainer, context, state);
        return record;
    } catch (error) {
        renderBlueprintPanel(container, state.record, error);
        bindBlueprintActions(container, realmContainer, context, state);
        return null;
    } finally {
        container.removeAttribute('aria-busy');
    }
}

/**
 * live 初始不生成任何游境；图纸也只有点击“AI 出图”才调用 AI。
 * 页面刷新重取后端内存，sword-echo 在进程重启后为 no_passage，不能从浏览器存储复原。
 */
export async function mountTerminalRealmLive(container, context) {
    if (!container) return { available: false, reason: 'missing-container' };
    container.hidden = true;
    container.innerHTML = '';
    if (!testToolsEnabled()) return { available: false, reason: 'test-tools-off' };
    if (!context?.saveId || !context?.parentSceneId) {
        return { available: false, reason: 'missing-context' };
    }

    const blueprintParent = context.parentSceneId === BLUEPRINT_PARENT_SCENE_ID;
    container.innerHTML = `
        <div id="terminal-realm-blueprint" class="terminal-realm-blueprint" ${blueprintParent ? '' : 'hidden'}></div>
        <div id="terminal-realm-live-state"></div>
    `;
    const blueprintContainer = container.querySelector('#terminal-realm-blueprint');
    const realmContainer = container.querySelector('#terminal-realm-live-state');
    const blueprintState = { record: null };
    if (blueprintParent) {
        renderBlueprintPanel(blueprintContainer);
        bindBlueprintActions(blueprintContainer, realmContainer, context, blueprintState);
    }

    try {
        let result;
        if (blueprintParent) {
            const [fixed, dynamic] = await Promise.all([
                readState({ ...context, passageId: PASSAGE_ID }),
                readState({ ...context, passageId: BLUEPRINT_PASSAGE_ID })
            ]);
            if (dynamic.passage) {
                context.passageId = BLUEPRINT_PASSAGE_ID;
                result = dynamic;
            } else {
                context.passageId = PASSAGE_ID;
                result = fixed;
                if (dynamic.state === 'no_passage') {
                    blueprintState.record = { status: 'no_passage' };
                    renderBlueprintPanel(blueprintContainer, blueprintState.record);
                    bindBlueprintActions(blueprintContainer, realmContainer, context, blueprintState);
                }
            }
        } else {
            context.passageId = PASSAGE_ID;
            result = await readState(context);
        }
        renderState(realmContainer, result);
        bindActions(realmContainer, context);
        container.hidden = false;
        return { available: true, state: result, blueprint: blueprintState.record };
    } catch (error) {
        // 生产 404 / 未授权 / 服务不可用：不得留下可点击进入或出图的残件。
        container.hidden = true;
        container.innerHTML = '';
        return { available: false, error };
    }
}

export const __test = {
    contextFields,
    queryString,
    readState,
    postAction,
    postBlueprint,
    renderState,
    renderBlueprintPanel,
    runAction,
    runBlueprintGenerate,
    runBlueprintActivate
};
