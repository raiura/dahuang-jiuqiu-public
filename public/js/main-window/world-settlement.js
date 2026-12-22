/**
 * 世界落定 watcher —— 2026-12-20 长距 /move 黑屏修复（两段式·前端半）
 *
 * 后端 /move、/time 现在在「核心提交」后立即回包（回包带 worldSettling:true），
 * 其后后台按存档串行跑 EvolutionEngine + 日/月/年凝练（WorldSettlementService）。
 * 本模块只做两件事：
 *   ① 在等待期间显示一个**不遮屏、不拦点击**的进度徽标「天时推演中…」；
 *   ② 轮询既有 GET /user/saves/:id/world-state 的 additive 字段 worldSettling；
 *      落定后调用调用方给的 onSettled（panels 用它重取在场/场景；time-control 用它刷新）。
 *
 * 边界：本模块不替代后端结算；不写库；网络错误重试到总预算耗尽后仅告警、不判成功回调。
 * 无 SSE/WebSocket（项目现状）；轮询间隔 800ms，总预算 180s。
 */

import { apiRequest } from './api.js?v=70';

const POLL_MS = 800;
const REQUEST_TIMEOUT_MS = 15000;
// ★2026-12-20 真机实测（两次 30 日）：第一次 96.8s；第二次因前段凝练队列余波并行，实际 267.3s。
//   原 180s 总预算会把「世界仍在 evolving」的徽标提前撤掉、停轮询（用户以为已落定）⇒ 提到 30min。
//   到点仍只告警、不判成功（settled 只在 worldSettling===false 时置 true）。
const TOTAL_TIMEOUT_MS = 1800000;

let activeWatch = null;

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function createBadge() {
    if (typeof document === 'undefined' || !document.body) return null;
    const old = document.getElementById('world-settling-indicator');
    if (old) old.remove();
    const el = document.createElement('div');
    el.id = 'world-settling-indicator';
    el.className = 'world-settling-indicator';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.textContent = '天时推演中…';
    document.body.appendChild(el);
    return el;
}

function fmtElapsed(startedAt) {
    const sec = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
    return sec > 0 ? `天时推演中… ${sec}s` : '天时推演中…';
}

/**
 * 开始（或复用一个）世界落定 watcher。
 * @param {string} saveId
 * @param {{onSettled?: Function}} [options] 落定确认后的回调（可 async）
 * @returns {Promise<void>} 落定或超时后 resolve（不 reject）
 */
export function watchWorldSettling(saveId, options = {}) {
    const key = String(saveId || '');
    if (!key) return Promise.resolve();
    if (activeWatch) {
        if (activeWatch.saveId === key && typeof options.onSettled === 'function') {
            activeWatch.callbacks.add(options.onSettled);
        }
        return activeWatch.promise;
    }

    const startedAt = Date.now();
    const callbacks = new Set();
    if (typeof options.onSettled === 'function') callbacks.add(options.onSettled);
    const badge = createBadge();
    const timer = setInterval(() => {
        if (badge) badge.textContent = fmtElapsed(startedAt);
    }, 1000);

    const promise = (async () => {
        let settled = false;
        try {
            while (true) {
                if (Date.now() - startedAt > TOTAL_TIMEOUT_MS) {
                    console.warn('[WorldSettling] 等待世界落定超时，停止轮询（不判成功）');
                    break;
                }
                let result = null;
                try {
                    result = await apiRequest(`/user/saves/${encodeURIComponent(key)}/world-state`, {
                        timeoutMs: REQUEST_TIMEOUT_MS
                    });
                } catch (e) {
                    console.warn('[WorldSettling] 查询落定态失败，稍后重试:', e && e.message);
                    await sleep(POLL_MS);
                    continue;
                }
                const data = result?.data || result || {};
                if (!data.worldSettling) { settled = true; break; }
                await sleep(POLL_MS);
            }
            if (settled) {
                for (const cb of Array.from(callbacks)) {
                    try { await cb(); } catch (e) { console.warn('[WorldSettling] onSettled 回调失败:', e && e.message); }
                }
            }
        } finally {
            clearInterval(timer);
            if (badge) badge.remove();
            activeWatch = null;
        }
    })();

    activeWatch = { saveId: key, promise, callbacks };
    return promise;
}

/** 落定期判据（只读；不在落定时不要阻塞常规 UI）。 */
export function isWorldSettling(saveId) {
    return !!(activeWatch && activeWatch.saveId === String(saveId || ''));
}
