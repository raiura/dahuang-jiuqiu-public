/** P2.5B/P2.6 正式游境窄 API；认证只由 apiRequest 注入，无测试头与浏览器持久化。 */

import { apiRequest } from './api.js?v=84';

function unwrap(result) {
    return result?.data || result;
}

export function realmContextFields(context = {}) {
    return {
        saveId: context.saveId,
        parentSceneId: context.parentSceneId,
        passageKey: context.passageKey
    };
}

export async function availableRealms({ saveId, parentSceneId } = {}) {
    const query = new URLSearchParams({ saveId, parentSceneId }).toString();
    return unwrap(await apiRequest(`/terminal-realms/available?${query}`));
}

export async function readRealmSigns({ saveId, parentSceneId } = {}) {
    const query = new URLSearchParams({ saveId, parentSceneId }).toString();
    return unwrap(await apiRequest(`/terminal-realms/signs?${query}`));
}

export async function observeRealm({ saveId, parentSceneId, dimension } = {}) {
    return unwrap(await apiRequest('/terminal-realms/observe', {
        method: 'POST',
        body: JSON.stringify({ saveId, parentSceneId, dimension })
    }));
}

export async function exploreRealm({ saveId, parentSceneId, dimension, requestId } = {}) {
    return unwrap(await apiRequest('/terminal-realms/explore', {
        method: 'POST',
        body: JSON.stringify({ saveId, parentSceneId, dimension, requestId })
    }));
}

export async function requestRealmHint({ saveId, parentSceneId, message, responseText, dimension = '' } = {}) {
    return unwrap(await apiRequest('/terminal-realms/hint', {
        method: 'POST',
        body: JSON.stringify({ saveId, parentSceneId, message, responseText, dimension })
    }));
}

export async function readActiveRealm(saveId) {
    const query = new URLSearchParams({ saveId }).toString();
    return unwrap(await apiRequest(`/terminal-realms/state?${query}`));
}

export async function readRealmState(context) {
    const query = new URLSearchParams(realmContextFields(context)).toString();
    return unwrap(await apiRequest(`/terminal-realms/state?${query}`));
}

export async function postRealmAction(action, context) {
    const body = realmContextFields(context);
    if (action === 'continue' && typeof context?.message === 'string') body.message = context.message;
    return unwrap(await apiRequest(`/terminal-realms/${action}`, {
        method: 'POST',
        body: JSON.stringify(body)
    }));
}
