/**
 * P2.5B · 主聊天共享层模式协调器。
 * 权威模式只有 dialogue|movement|realm；movement-layer 仅保留兼容包装。
 * active realm 的刷新事实来自后端 terminal_realms.view，本模块不碰浏览器持久化。
 */

import { state } from './state.js?v=91';

export const LAYER_MODES = Object.freeze(['dialogue', 'movement', 'realm']);

// 快照按模式分格，互不覆盖；realm 不读取 dialogueQueue/movementQueue。
const layerSnapshots = {
    dialogue: null,
    movement: null,
    realm: null
};

export function normalizeLayerMode(mode) {
    return LAYER_MODES.includes(mode) ? mode : 'dialogue';
}

export function canTransitionLayerMode(from, to) {
    if (!LAYER_MODES.includes(from) || !LAYER_MODES.includes(to)) return false;
    if (from === to) return true;
    // movement 与 realm 必须各自先回 dialogue/parent，不能直接抢层。
    if ((from === 'movement' && to === 'realm') || (from === 'realm' && to === 'movement')) return false;
    return true;
}

export function setLayerMode(mode) {
    const next = normalizeLayerMode(mode);
    const current = normalizeLayerMode(state.layerMode);
    if (!canTransitionLayerMode(current, next)) {
        const error = new Error(`禁止 ${current} ↔ ${next} 直切；请先回 dialogue/parent`);
        error.code = 'LAYER_MODE_DIRECT_SWITCH';
        throw error;
    }
    const layer = typeof document !== 'undefined' ? document.getElementById('dialogue-layer') : null;
    if (layer) layer.setAttribute('data-mode', next);
    state.layerMode = next;
    if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('realm-mode', next === 'realm');
    }
    if (typeof document !== 'undefined') {
        import('./hud.js?v=91').then(m => m.updateHUD()).catch(() => {});
    }
    return next;
}

export function writeLayerSnapshot(mode, snapshot, { overwrite = false } = {}) {
    const key = normalizeLayerMode(mode);
    if (layerSnapshots[key] && !overwrite) return layerSnapshots[key];
    layerSnapshots[key] = snapshot || null;
    return layerSnapshots[key];
}

export function readLayerSnapshot(mode) {
    return layerSnapshots[normalizeLayerMode(mode)] || null;
}

export function consumeLayerSnapshot(mode) {
    const key = normalizeLayerMode(mode);
    const snapshot = layerSnapshots[key];
    layerSnapshots[key] = null;
    return snapshot || null;
}

export function clearLayerSnapshots() {
    for (const key of LAYER_MODES) layerSnapshots[key] = null;
}

export const __test = { layerSnapshots };
