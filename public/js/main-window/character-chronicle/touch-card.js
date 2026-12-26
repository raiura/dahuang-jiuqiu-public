/**
 * 触动提示卡（character-chronicle/touch-card.js）
 *
 * 职责：封珠后的一句「刚才的话，触动了她」——浮卡 D O M 自建 · 可叠加 · 自动消退 · 失败静默。
 * 依据：DESIGN-20260915-CHARCHRONICLE §四.2 · MASTER-20260915-CHARCHRONICLE §二·批三
 *
 * 三个已被定音的机制选择（改前先读）：
 *   ① **有界轮询，不用推送**（CC-1）：封珠即凝是 fire-and-forget（`dialogueBeadService.js:804` 刻意不 await，
 *      每角色一次 AI 调用 30~60s）⇒ close 响应天然不含触动结果，项目亦无 SSE/WebSocket
 *      ⇒ 每 10s × 最多 6 次（封顶 60s），命中即弹卡，超出即停。
 *   ② **卡片只报信，不搬 rationale**（CC-2）：卦象事实行（角色 · 爻动 · 卦变）+ 一句叙事；
 *      深读去角色志（「查看 ›」一键到位）。
 *   ③ **失败静默**：取数失败/无命中 ⇒ 不弹不报错（珠子仍在角色志可查，玩家无信息损失）。
 *
 * 边界：卡片不持久化（`shownEntryIds` 仅本会话内存）——不为细微功能引入状态持久化面（雷 2026-09-15 定音）。
 * 层级：`z-index: 8900`（低于角色志弹窗 9000 ⇒ 弹窗开着时不抢层）。
 */

import { chronicleApi, characterApi } from '../api.js?v=84';
import { openCharacterChronicle } from './index.js?v=84';

const ROOT_ID = 'char-chron-touch-root';
const NAV_ITEM_ID = 'nav-character';        // 未读小点的落点（底部导航「角色」）
const UNREAD_CLASS = 'has-touch-unread';
// 2026-09-15 雷实测后定音（A 案）：实测封珠即凝**只需约 3 秒**（原假设 30~60s）⇒ 首查提前；
// 卡片原 6.5s 一闪而过且去重后不再重弹 ⇒ 雷整场错过（数据链路其实全通，见 probe 6 次全命中）。
const POLL_FIRST_DELAY_MS = 3000;   // 首查 3s（实测辰凝 3s 完成，早查才有意义）
const POLL_INTERVAL_MS = 9000;      // 之后每 9s
const POLL_MAX_TRIES = 7;           // 3s + 9s×6 = 57s 封顶（覆盖 60s 窗口）
const CARD_DISMISS_MS = 12000;      // 单卡停留 6.5s → 12s（并支持悬停暂停）
const CARD_MAX_LIFE_MS = 30000;     // ★硬上限：悬停只"延命"不"续命无限"——光标若恰好停在卡片落点，
                                    //   否则卡片永不消退（Playwright ★2A-4 实测钓出：点完「查看」光标留在角落）
const MAX_VISIBLE_CARDS = 3;        // 同时最多 3 张（超出丢最旧，防刷屏）

let rootEl = null;
let pollTimer = null;
let pollWatch = null;             // 当前轮询上下文（新封珠取代旧轮询）
let cardTimers = new Map();       // entryId -> { soft, hard }（soft=12s 可被悬停暂停；hard=30s 兜底）
// 已弹过的珠 id（去重：同一颗不重复弹，含「合并不改 id」的二次触动）
const shownEntryIds = new Set();

// ── 未读小点（A 案：卡片是"瞬间"，小点是"错过后的落点"）──
/** 标未读：底部导航「角色」图标上点一个小金点 */
function markTouchUnread() {
    const nav = document.getElementById(NAV_ITEM_ID);
    if (nav) nav.classList.add(UNREAD_CLASS);
}

/** 清未读（打开角色志即视为"已看到"） */
export function clearTouchUnread() {
    const nav = document.getElementById(NAV_ITEM_ID);
    if (nav) nav.classList.remove(UNREAD_CLASS);
}

// 角色志打开 ⇒ 清未读。用 DOM 事件单向解耦（index.js 只 dispatch，不反向 import 本模块 ⇒ 无循环依赖）
document.addEventListener('char-chron:opened', clearTouchUnread);

/** 取 YAO 短名：「三爻·心口」→「三爻」（无「·」则原样；空则空串） */
// ==CHARCHRON_TOUCH_PURE_BEGIN==
function yaoShortName(yaoName) {
    const s = String(yaoName || '');
    return s.includes('·') ? s.split('·')[0] : s;
}

function escapeHtml(text) {
    if (text == null) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** 组装单卡 HTML（纯字符串·便于测试与阅读；文案 = CC-2 定音：卦象事实行 + 一句叙事，不带 rationale） */
function buildCardHtml(touch) {
    const name = touch.characterName || '有人';
    const yao = yaoShortName(touch.yaoName);
    const hexPair = (touch.fromHexagram && touch.toHexagram && touch.fromHexagram !== touch.toHexagram)
        ? `${touch.fromHexagram} → ${touch.toHexagram}`
        : '';
    const facts = [yao ? `${yao}动` : '', hexPair].filter(Boolean).join(' · ');
    const version = (touch.updateCount > 1) ? `（第${touch.updateCount}版）` : '';
    return `
        <div class="touch-card-title">${escapeHtml(name)}</div>
        ${facts ? `<div class="touch-card-facts">${escapeHtml(facts + version)}</div>` : ''}
        <div class="touch-card-sub">刚才的话，似乎触动了她</div>
        <button class="touch-card-view" type="button">查看 ›</button>
    `;
}
// ==CHARCHRON_TOUCH_PURE_END==

function ensureRoot() {
    if (rootEl && rootEl.parentNode) return rootEl;
    rootEl = document.createElement('div');
    rootEl.id = ROOT_ID;
    rootEl.className = 'char-chron-touch-root';
    document.body.appendChild(rootEl);
    return rootEl;
}

/**
 * 弹出一批触动卡
 * @param {Array} touches experience-touch 返回的 touches
 */
export function showTouchCards(touches = []) {
    const list = (Array.isArray(touches) ? touches : []).filter(t => t && t.entryId);
    if (!list.length) return 0;

    const root = ensureRoot();
    for (const t of list) {
        const card = document.createElement('div');
        card.className = 'touch-card';
        card.dataset.entryId = t.entryId;
        card.innerHTML = buildCardHtml(t);

        const viewBtn = card.querySelector('.touch-card-view');
        if (viewBtn) {
            viewBtn.addEventListener('click', () => {
                removeCard(t.entryId);
                openChronicleFor(t.characterId).catch(() => {});
            });
        }
        root.appendChild(card);

        // 12s 自动消退（soft）；**鼠标悬停暂停 soft**，但 hard 上限 30s 仍在 ⇒ 不会被"停在角落的光标"续命无限
        cardTimers.set(t.entryId, {
            soft: setTimeout(() => removeCard(t.entryId), CARD_DISMISS_MS),
            hard: setTimeout(() => removeCard(t.entryId), CARD_MAX_LIFE_MS)
        });
        card.addEventListener('mouseenter', () => {
            const timers = cardTimers.get(t.entryId);
            if (timers && timers.soft) { clearTimeout(timers.soft); timers.soft = null; }
        });
        card.addEventListener('mouseleave', () => {
            const timers = cardTimers.get(t.entryId);
            if (timers && !timers.soft) {
                timers.soft = setTimeout(() => removeCard(t.entryId), CARD_DISMISS_MS);
            }
        });
    }

    markTouchUnread();   // 错过的兜底：底部导航「角色」留一个小金点（开角色志即清）

    // 超出上限：丢最旧
    const cards = root.querySelectorAll('.touch-card');
    for (let i = 0; i < cards.length - MAX_VISIBLE_CARDS; i++) {
        const id = cards[i].dataset.entryId;
        removeCard(id);
    }
    return list.length;
}

function removeCard(entryId) {
    const timers = cardTimers.get(entryId);
    if (timers) {
        if (timers.soft) clearTimeout(timers.soft);
        if (timers.hard) clearTimeout(timers.hard);
        cardTimers.delete(entryId);
    }
    const card = document.querySelector(`#${ROOT_ID} .touch-card[data-entry-id="${entryId}"]`);
    if (card && card.parentNode) card.parentNode.removeChild(card);
    if (rootEl && !rootEl.querySelector('.touch-card') && rootEl.parentNode) {
        rootEl.parentNode.removeChild(rootEl);
        rootEl = null;
    }
}

/** 「查看 ›」→ 拉角色详情 → 开角色志并直接落在「变爻」页签（数据零重复：详情自带 acquired） */
async function openChronicleFor(characterId) {
    if (!characterId || !pollWatch) return;
    const { gameId, saveId } = pollWatch;
    const result = await characterApi.get(characterId, { saveId });
    const detail = result?.data || result || {};
    openCharacterChronicle({
        character: detail,
        panelData: {},
        hexagramName: detail?.congenital?.hexagram?.name || detail?.hexagram || '',
        gameId,
        saveId,
        initialTab: 'yao'
    });
}

/**
 * 封珠后启动有界轮询（见文件头 ①）
 * @param {Object} params { gameId, saveId, since(ISO·建议=封珠时刻-5s) }
 */
export function startTouchWatch({ gameId, saveId, since } = {}) {
    if (!gameId || !saveId || !since) return;
    stopTouchWatch();                       // 单例：新封珠取代旧轮询
    pollWatch = { gameId, saveId, since };
    let tries = 0;

    const tick = async () => {
        tries += 1;
        const w = pollWatch;
        if (!w) return;                     // 期间被 stop
        try {
            const r = await chronicleApi.experienceTouch(w.gameId, { saveId: w.saveId, since: w.since, limit: 20 });
            const fresh = (r?.data?.touches || [])
                .filter(t => t && t.entryId && !shownEntryIds.has(t.entryId));
            if (fresh.length) {
                fresh.forEach(t => shownEntryIds.add(t.entryId));
                showTouchCards(fresh);
            }
        } catch (e) {
            // 失败静默（设计稿 §四.2）：不弹不报错，珠子仍在角色志可查
            console.warn('[TouchCard] 触动取数失败（静默）:', e.message);
        }
        if (tries < POLL_MAX_TRIES && pollWatch === w) {
            pollTimer = setTimeout(tick, POLL_INTERVAL_MS);
        } else {
            pollTimer = null;
        }
    };

    // 首查 3s（实测封珠即凝约 3s 完成），之后每 9s、共 7 次（覆盖到 ~57s）
    pollTimer = setTimeout(tick, POLL_FIRST_DELAY_MS);
}

/** 停止轮询（不清理已弹出的卡片；供测试与关闭场景用） */
export function stopTouchWatch() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    pollWatch = null;
}

/** 清空所有卡片与去重集（测试用；生产不调用——去重集按会话存活） */
export function clearTouchCards() {
    stopTouchWatch();
    for (const timers of cardTimers.values()) {
        if (timers.soft) clearTimeout(timers.soft);
        if (timers.hard) clearTimeout(timers.hard);
    }
    cardTimers.clear();
    shownEntryIds.clear();
    if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    rootEl = null;
}

/** 已弹过的珠数（测试用） */
export function _shownCount() {
    return shownEntryIds.size;
}
