/**
 * 心跳事件处理器
 * TD-20260703-01：处理 /time、/move 响应中的 heartbeatEvents，
 * 当角色按日程移动时刷新当前场景角色列表并给出聚合提示。
 */

import { state } from './state.js?v=78';
import { showToast } from './menu-panel.js?v=78';
// ★★TD-20260916-COMPANION-FIX S3（判例「唯一入口·不另造」）：心跳后的舞台刷新**不再内联第二份**
//   `sceneApi.characters → setState → renderCharacters`，改为复用 `panels.js` 的**唯一入口**
//   `refreshStageCharacters()`——位置权威（同行位移）上线后，"她已不在本场景"的变化
//   必须与场景切换/同行后刷新走**同一条**口径（否则三处必然漂移）。
//   ★模块环：`panels.js` 亦 import 本模块 ⇒ ESM 环；两侧都只在**函数内**互调（无顶层副作用）
//     ⇒ 环安全（`refreshStageCharacters` 是 function 声明·导入活绑定在调用时已求值）。
//   （本模块原 `sceneApi`/`renderCharacters` 直接依赖随之移除——它们的使用点已全部进唯一入口。）
import { refreshStageCharacters } from './panels.js?v=78';

// ===== Toast 聚合器 =====
const FLUSH_MS = 500;
let pendingArrivals = new Map();
let pendingDepartures = new Map();
let flushTimer = null;

function formatNames(names, max = 3) {
    if (names.length === 0) return '';
    if (names.length <= max) return names.join('、');
    return `${names.slice(0, max).join('、')} 等 ${names.length} 位`;
}

function flushMovementToast() {
    const arrivals = Array.from(pendingArrivals.values());
    const departures = Array.from(pendingDepartures.values());
    pendingArrivals = new Map();
    pendingDepartures = new Map();
    flushTimer = null;

    const parts = [];
    if (arrivals.length > 0) {
        parts.push(`${formatNames(arrivals)} 来到当前场景`);
    }
    if (departures.length > 0) {
        parts.push(`${formatNames(departures)} 离开了当前场景`);
    }
    if (parts.length === 0) return;

    const message = parts.join('，');
    showToast(message, 'info');
}

function queueMovementToast(arrivals, departures) {
    arrivals.forEach((name, id) => pendingArrivals.set(id, name));
    departures.forEach((name, id) => pendingDepartures.set(id, name));

    if (flushTimer) return;
    flushTimer = setTimeout(flushMovementToast, FLUSH_MS);
}

/**
 * 处理心跳事件数组
 * @param {Array} events - heartbeatEvents
 * @param {Object} options
 * @param {boolean} options.silent - 是否禁止 Toast 提示
 * @returns {Promise<Object>} { refreshed: boolean, movedCount: number }
 */
export async function handleHeartbeatEvents(events, options = {}) {
    if (!Array.isArray(events) || events.length === 0) {
        return { refreshed: false, movedCount: 0 };
    }

    const movedEvents = events.filter(e => e.eventType === 'characterMoved');
    const movements = movedEvents.flatMap(e => e.metadata?.movements || []);
    if (movements.length === 0) {
        return { refreshed: false, movedCount: 0 };
    }

    // 只有与当前场景相关的移动才需要刷新列表
    const currentSceneId = state.currentSceneId;
    const relevantMovements = movements.filter(m =>
        m.toLocation === currentSceneId || m.fromLocation === currentSceneId
    );

    let refreshed = false;
    if (relevantMovements.length > 0 && state.gameId && currentSceneId) {
        // ★S3：唯一入口（原内联 `sceneApi.characters → setState → renderCharacters` 已删）
        //   `refreshed` 语义不变 = "确实重取并重渲染了在场角色"（失败静默降级 ⇒ false）。
        refreshed = await refreshStageCharacters();
    }

    // 聚合 Toast：按到达/离开分组，500ms 窗口内合并
    if (!options.silent && relevantMovements.length > 0) {
        const arrivals = new Map();
        const departures = new Map();
        for (const m of relevantMovements) {
            const id = m.characterId || m.name;
            if (m.toLocation === currentSceneId && m.fromLocation !== currentSceneId) {
                arrivals.set(id, m.name || '无名角色');
            } else if (m.fromLocation === currentSceneId && m.toLocation !== currentSceneId) {
                departures.set(id, m.name || '无名角色');
            } else if (m.toLocation === currentSceneId && m.fromLocation === currentSceneId) {
                // 同场景活动变化，算作到达提示
                arrivals.set(id, m.name || '无名角色');
            }
        }
        queueMovementToast(arrivals, departures);
    }

    return { refreshed, movedCount: movements.length };
}
