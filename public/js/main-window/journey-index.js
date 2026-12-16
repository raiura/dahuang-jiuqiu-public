/**
 * ★T-10 / G3 / G3 UX-01 · 行程回看（journey-index.js）
 *
 * ## 这是什么
 * 对话表头「📜 同行路程」入口 → 弹层列出**所有与 NPC 同行的路程**（时间倒序），
 * 顶部给一眼可读的摘要，每程是一张「行程卡」：时间 / 路线 / 卦与状态 / 同行头像与名 /
 * **各息叙事默认折叠**（展开复用 `movement-dialog.js` 的 `buildMovementSegmentsHtml`）。
 *
 * ## 铁律（P1-20261021-G3 §五 · TD-20261021-MAINLINE-REMAIN §三）
 *   · **只读**：不写对话历史（不 push 任何历史数组）、不另开行程历史状态、不调对话历史追加函数、
 *     不改重读（G3-8 / M-06 只登记不闭环）。
 *   · **不造第三份** `buildMovementSegmentsHtml`：直接 import `movement-dialog.js` 的 export；
 *     `map-window.js` 那份同形副本归 J0 锚守，本模块只消费 export。
 *   · **不缓存行程**（第二个权威）：每次打开弹层/切筛选都重拉一次 API（禁做 13）；
 *     同时用单调序号丢弃"晚到的旧请求"（防连点导致 A 结果盖掉 B 结果）。
 *   · **名字后端给**（`participants[].name`，解析不到后端已丢弃）；头像前端用
 *     `state.characters` 的 `visual.avatar/avatar`，取不到用 `PLACEHOLDER_AVATAR`（Y-G4：不加后端视觉契约）。
 *   · 所有插值字段 **escapeHtml**（XSS 锚）。
 *   · **不改后端 `/journeys` 契约**：本文件只消费既有 `{total, hasMore, journeys, companions}`。
 *
 * @module journey-index
 */

import { movementApi } from './api.js?v=69';
import { state } from './state.js?v=69';
import { PLACEHOLDER_AVATAR } from './config.js?v=69';
import { buildMovementSegmentsHtml } from './movement-dialog.js?v=69';

const OVERLAY_ID = 'journey-index-overlay';
const BTN_ID = 'dialogue-journey-index';
const BODY_SCROLL_CLASS = 'journey-index-body';

// ★F-17 止血（2026-10-23）：头像加载失败（如外链 `origin.picgo.net` 证书/CDN 不可达）时回退占位图，
//   否则 `<img>` 失败只剩 24px 圆环的 1px 金边 = 玩家看到的「空心圆」（INV-20261023-F17 定性）。
//   ★用**捕获阶段委托**（`img` 的 `error` 事件不冒泡），比逐处写 inline `onerror` 安全：
//     占位图是 data URI，内含引号，写进 HTML 属性需转义，易出错（同仓 `game-characters-panel.js:661` 用 inline，本处用委托）。
//   ★这是**兜底**，不是判据：取不到头像本来就应该显示占位图（`PLACEHOLDER_AVATAR` 口径，见上注 Y-G4）。
if (typeof document !== 'undefined' && typeof window !== 'undefined' && !window.__journeyAvatarFallbackBound) {
    window.__journeyAvatarFallbackBound = true;
    document.addEventListener('error', (ev) => {
        const el = ev && ev.target;
        if (!el || el.tagName !== 'IMG' || !el.classList
            || !el.classList.contains('journey-companion-avatar')) return;
        el.onerror = null;                       // 防占位图自身再失败时递归
        el.src = PLACEHOLDER_AVATAR;
        el.classList.add('journey-companion-avatar--fallback');
    }, true);
}

let initialized = false;
let escHandler = null;
let currentNpcId = null;
let currentCompanions = [];
let requestSeq = 0;
// ★F-15：分页状态（每次打开/切筛选归零；`loadedJourneys` 只追加，不缓存成第二权威）
let loadedJourneys = [];
let currentOffset = 0;
let currentTotal = 0;
let loadingMore = false;
const PAGE_SIZE = 20;

// ===== 纯函数区（Jest 切片 eval 用；`// ==JOURNEY_LIST_PURE_BEGIN/END==`）=====

// ==JOURNEY_LIST_PURE_BEGIN==
/** ★F-16 玩家可读错误文案（**固定文案，不拼接后端/注入 message**；技术细节只进 console） */
const JOURNEY_READ_ERROR_TEXT = '行程回看失败，请稍后重试';

function escapeHtml(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** 游戏时刻 → `Y年M月D日 H时`；缺字段不编（返回空串） */
function formatJourneyTime(gameTime) {
    if (!gameTime || gameTime.year == null || gameTime.month == null || gameTime.day == null) return '';
    const hour = gameTime.hour == null ? '' : String(gameTime.hour);
    return `${gameTime.year}年${gameTime.month}月${gameTime.day}日${hour ? ' ' + hour + '时' : ''}`;
}

/** 非负整数（后端计数缺省/脏值 ⇒ 0，不编 NaN） */
function toCount(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * 顶部摘要 HTML（**纯函数**）
 *   程数（后端 `total`，随 NPC 筛选变化）· 同行 NPC 数（`companions` 全档口径）· 最近一程时间。
 * @param {Object} params - `{ total, companions, journeys }`
 * @returns {String} 恒返回一段（三项各自缺省时显示 `—`，不留空壳）
 */
function buildJourneySummaryHtml(params) {
    const p = params || {};
    const companions = Array.isArray(p.companions) ? p.companions : [];
    const journeys = Array.isArray(p.journeys) ? p.journeys : [];
    const total = toCount(p.total != null ? p.total : journeys.length);
    const npcCount = companions.length;
    const latest = journeys.length ? formatJourneyTime(journeys[0].gameTime) : '';
    let html = '<div class="journey-summary">';
    html += '<div class="journey-summary-item">' +
        '<span class="journey-summary-num">' + total + '</span>' +
        '<span class="journey-summary-label">程</span></div>';
    html += '<div class="journey-summary-item">' +
        '<span class="journey-summary-num">' + npcCount + '</span>' +
        '<span class="journey-summary-label">位同行</span></div>';
    html += '<div class="journey-summary-item journey-summary-latest">' +
        '<span class="journey-summary-label">最近一程</span>' +
        '<span class="journey-summary-value">' + escapeHtml(latest || '—') + '</span></div>';
    html += '</div>';
    return html;
}

/**
 * 分页状态（**纯函数**）—— F-15：列表只拉一页时给"加载更多"用。
 * @param {Object} params `{ total, shown }`
 * @returns {{total:Number, shown:Number, hasMore:Boolean, remaining:Number}}
 */
function buildJourneyPaging(params) {
    const p = params || {};
    const total = toCount(p.total != null ? p.total : 0);
    const shown = toCount(p.shown != null ? p.shown : 0);
    const hasMore = shown < total;
    return { total, shown, hasMore, remaining: hasMore ? total - shown : 0 };
}

/** "加载更多"按钮 HTML（**纯函数**）：还有未加载才出；文案如实带"还有 N 程" */
function buildLoadMoreHtml(paging) {
    const p = paging || {};
    if (!p.hasMore) return '';
    return '<div class="journey-index-more journey-index-more--more">' +
        '<button type="button" class="journey-load-more">加载更多（还有 ' + toCount(p.remaining) + ' 程）</button>' +
        '</div>';
}

/**
 * 行程列表 HTML（**纯函数**：不读 DOM/不联网/不碰 state）
 * @param {Array} journeys - 后端 `listJourneys` 的 journeys[]
 * @param {Object} [options] - `{ avatarById, placeholderAvatar }`（头像映射由调用方解析）
 * @returns {String} 空数组/非法输入 ⇒ `''`（不产半截 HTML/不编占位）
 */
function buildJourneyListHtml(journeys, options) {
    const opts = options || {};
    if (!Array.isArray(journeys) || journeys.length === 0) return '';
    const avatarById = opts.avatarById || {};
    const placeholder = opts.placeholderAvatar || '';

    let html = '<div class="journey-list">';
    for (const j of journeys) {
        if (!j || typeof j !== 'object') continue;
        const participants = Array.isArray(j.participants) ? j.participants : [];
        const time = formatJourneyTime(j.gameTime);
        const breathCount = toCount(j.breathCount);
        const maxBreaths = toCount(j.maxBreaths);
        html += '<div class="journey-entry" data-entry-id="' + escapeHtml(j.entryId || '') + '">';
        html += '<div class="journey-entry-head">';
        if (time) html += '<span class="journey-entry-time">' + escapeHtml(time) + '</span>';
        html += '<span class="journey-entry-route">' +
            '<span class="journey-entry-scene">' + escapeHtml(j.fromSceneName || '某处') + '</span>' +
            '<span class="journey-entry-arrow" aria-hidden="true">→</span>' +
            '<span class="journey-entry-scene">' + escapeHtml(j.toSceneName || '彼处') + '</span>' +
            '</span>';
        html += '<span class="journey-entry-tags">';
        if (j.pathHexagram) {
            html += '<span class="journey-entry-hex">卦：' + escapeHtml(j.pathHexagram) + '</span>';
        }
        if (j.isIncomplete) html += '<span class="journey-entry-tag">未走完</span>';
        if (breathCount) {
            html += '<span class="journey-entry-meta">' +
                (maxBreaths ? breathCount + '/' + maxBreaths + ' 息' : breathCount + ' 息') + '</span>';
        }
        html += '</span>';
        html += '</div>';

        if (participants.length) {
            html += '<div class="journey-entry-companions">';
            for (const p of participants) {
                const id = String((p && p.id) || '');
                const name = String((p && p.name) || '');
                if (!name) continue;                       // ★名字缺失不裸 id（后端已丢弃；此处再保底）
                const avatar = avatarById[id] || placeholder;
                html += '<span class="journey-companion" data-companion-id="' + escapeHtml(id) + '">';
                if (avatar) {
                    html += '<img class="journey-companion-avatar" alt="" src="' + escapeHtml(avatar) + '">';
                }
                html += '<span class="journey-companion-name">' + escapeHtml(name) + '</span>';
                html += '</span>';
            }
            html += '</div>';
        }

        // ★各息默认折叠：形态由 buildMovementSegmentsHtml 的 <details> 决定（本模块不另造）
        const segmentsHtml = buildMovementSegmentsHtml(j.segments || []);
        if (segmentsHtml) html += '<div class="journey-entry-body">' + segmentsHtml + '</div>';
        html += '</div>';
    }
    html += '</div>';
    return html;
}
// ==JOURNEY_LIST_PURE_END==

// ===== 头像解析（前端；不引入后端视觉契约）=====

/** `state.characters` → `Map<id, avatar>`；取不到由渲染侧回退 PLACEHOLDER_AVATAR */
function buildAvatarMap() {
    const map = {};
    const list = Array.isArray(state.characters) ? state.characters : [];
    for (const c of list) {
        if (!c || typeof c !== 'object') continue;
        const id = String(c._id || c.id || c.characterId || '');
        if (!id) continue;
        const avatar = (c.visual && c.visual.avatar) || c.avatar || '';
        if (avatar) map[id] = avatar;
    }
    return map;
}

// ===== 弹层 =====

function closeJourneyIndex() {
    if (escHandler) {
        document.removeEventListener('keydown', escHandler, true);
        escHandler = null;
    }
    const el = document.getElementById(OVERLAY_ID);
    if (el && el.parentNode) el.parentNode.removeChild(el);
    const btn = document.getElementById(BTN_ID);
    if (btn && typeof btn.focus === 'function') btn.focus();
}

function shellHtml(title, bodyHtml, options) {
    const opts = options || {};
    let html = '<div class="journey-index-head">' +
        '<div class="journey-index-title">' + escapeHtml(title || '同行路程') + '</div>' +
        '<button type="button" class="journey-index-close" title="关闭" aria-label="关闭">×</button>' +
        '</div>';
    if (opts.sub) html += '<div class="journey-index-sub">' + escapeHtml(opts.sub) + '</div>';
    html += bodyHtml;
    return html;
}

function renderLoading(modal) {
    modal.innerHTML = shellHtml('同行路程',
        '<div class="' + BODY_SCROLL_CLASS + '"><div class="journey-empty journey-loading">加载中…</div></div>',
        { sub: '把与 NPC 同行的路程翻出来看' });
}

function renderError(modal, message) {
    modal.innerHTML = shellHtml('同行路程',
        '<div class="' + BODY_SCROLL_CLASS + '">' +
        '<div class="journey-empty journey-error" role="alert">' + escapeHtml(message || '读取失败，请稍后重试') + '</div>' +
        '<div class="journey-error-actions"><button type="button" class="journey-retry">重试</button></div>' +
        '</div>');
}

function renderEmpty(modal, companions, activeNpcId) {
    const active = activeNpcId
        ? (companions.find(c => String(c && c.id) === String(activeNpcId)) || null)
        : null;
    const tip = active && active.name
        ? '还没有与「' + active.name + '」同行的路程。'
        : '还没有同行路程——与人同行的路，会记在这里。';
    modal.innerHTML = shellHtml('同行路程',
        filterBarHtml(companions, activeNpcId) +
        '<div class="' + BODY_SCROLL_CLASS + '"><div class="journey-empty">' + escapeHtml(tip) + '</div></div>');
}

function filterBarHtml(companions, activeNpcId) {
    if (!Array.isArray(companions) || companions.length === 0) return '';
    let html = '<div class="journey-index-filters" role="group" aria-label="按同行 NPC 筛选">';
    html += '<button type="button" class="journey-filter-btn' + (activeNpcId ? '' : ' active') +
        '" data-npc-id="" aria-pressed="' + (activeNpcId ? 'false' : 'true') + '">全部</button>';
    for (const c of companions) {
        if (!c || !c.id || !c.name) continue;
        const active = String(activeNpcId || '') === String(c.id);
        html += '<button type="button" class="journey-filter-btn' + (active ? ' active' : '') +
            '" data-npc-id="' + escapeHtml(c.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
            escapeHtml(c.name) + '<span class="journey-filter-count">' + toCount(c.count) + '</span></button>';
    }
    html += '</div>';
    return html;
}

function renderJourneys(modal) {
    const journeys = Array.isArray(loadedJourneys) ? loadedJourneys : [];
    const companions = Array.isArray(currentCompanions) ? currentCompanions : [];

    if (!journeys.length) {
        renderEmpty(modal, companions, currentNpcId);
        return;
    }

    const listHtml = buildJourneyListHtml(journeys, {
        avatarById: buildAvatarMap(),
        placeholderAvatar: PLACEHOLDER_AVATAR
    });
    // ★F-15：摘要程数用后端 `total`（随筛选变化）；还能加载时给"加载更多（还有 N 程）"
    const paging = buildJourneyPaging({ total: currentTotal, shown: journeys.length });
    const moreHtml = buildLoadMoreHtml(paging);

    modal.innerHTML = shellHtml('同行路程',
        buildJourneySummaryHtml({ total: currentTotal, companions, journeys }) +
        filterBarHtml(companions, currentNpcId) +
        '<div class="' + BODY_SCROLL_CLASS + '">' + listHtml + moreHtml + '</div>');
}

/** 拉一页（页大小固定 20；后端默认/上限不变） */
async function fetchJourneyPage(npcId, offset) {
    const res = await movementApi.journeys({
        saveId: state.saveId, npcId, limit: PAGE_SIZE, offset
    });
    const data = (res && res.data) || res || {};
    data.journeys = Array.isArray(data.journeys) ? data.journeys : [];
    data.companions = Array.isArray(data.companions) ? data.companions : [];
    return data;
}

async function openJourneyIndex(npcId) {
    if (!state.saveId) return;
    currentNpcId = npcId || null;
    // ★F-15：打开/切筛选都**从第一页重来**（offset 归零、已加载清空——不缓存成第二权威）
    loadedJourneys = [];
    currentOffset = 0;
    currentTotal = 0;
    loadingMore = false;

    let overlayEl = document.getElementById(OVERLAY_ID);
    if (!overlayEl) {
        overlayEl = document.createElement('div');
        overlayEl.id = OVERLAY_ID;
        overlayEl.className = 'movement-dialog-overlay journey-index-overlay';
        overlayEl.innerHTML = '<div class="movement-dialog-modal journey-index-modal" role="dialog" aria-modal="true" aria-label="同行路程"></div>';
        document.body.appendChild(overlayEl);
        overlayEl.addEventListener('click', (e) => {
            if (e.target === overlayEl) closeJourneyIndex();
        });
        escHandler = (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); closeJourneyIndex(); }
        };
        document.addEventListener('keydown', escHandler, true);
    }
    const modal = overlayEl.querySelector('.journey-index-modal');
    if (!modal) return;
    renderLoading(modal);

    const seq = ++requestSeq;
    try {
        // ★每次（含切换 NPC）都重拉 API：不在前端过滤/缓存（第二个权威，禁做 13）
        const data = await fetchJourneyPage(currentNpcId, 0);
        if (seq !== requestSeq) return;                 // ★晚到的旧请求：丢弃，不覆盖新结果
        currentCompanions = data.companions;
        loadedJourneys = data.journeys;
        currentOffset = loadedJourneys.length;
        currentTotal = toCount(data.total != null ? data.total : loadedJourneys.length);
        renderJourneys(modal);
        bindActions(modal);
    } catch (err) {
        if (seq !== requestSeq) return;
        // ★F-16：上屏只说可读文案；原始 message 只进控制台（技术细节不上屏）
        console.warn('[JourneyIndex] 读取失败:', err && err.message ? err.message : err);
        renderError(modal, JOURNEY_READ_ERROR_TEXT);
        bindActions(modal);
    }
}

/** ★F-15：加载下一页（追加；失败只在原列表下给可读提示，不把列表整块换成错误态） */
async function loadMoreJourneys() {
    if (loadingMore) return;
    const overlayEl = document.getElementById(OVERLAY_ID);
    const modal = overlayEl ? overlayEl.querySelector('.journey-index-modal') : null;
    if (!modal) return;
    const seq = requestSeq;
    loadingMore = true;
    const btn = modal.querySelector('.journey-load-more');
    if (btn) { btn.disabled = true; btn.textContent = '加载中…'; }
    try {
        const data = await fetchJourneyPage(currentNpcId, currentOffset);
        if (seq !== requestSeq) return;                // 期间切了筛选/重开 ⇒ 丢弃本页
        const start = loadedJourneys.length;
        // 只追加 offset 之后的（后端 offset 已生效；这里再按 entryId 去重，防边界重投）
        const seen = new Set(loadedJourneys.map((j) => String((j && j.entryId) || '')));
        for (const j of data.journeys) {
            const id = String((j && j.entryId) || '');
            if (id && seen.has(id)) continue;
            seen.add(id);
            loadedJourneys.push(j);
        }
        currentOffset = start + data.journeys.length;
        if (data.total != null) currentTotal = toCount(data.total);
        renderJourneys(modal);
        bindActions(modal);
        // 焦点不跳出列表：滚到刚追加的第一条（若可滚）
        const body = modal.querySelector('.' + BODY_SCROLL_CLASS);
        if (body && start > 0) {
            const entries = body.querySelectorAll('.journey-entry');
            const target = entries[start];
            if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'nearest' });
        }
    } catch (err) {
        if (seq !== requestSeq) return;
        console.warn('[JourneyIndex] 加载更多失败:', err && err.message ? err.message : err);
        if (btn) { btn.disabled = false; btn.textContent = '加载更多（重试）'; }
        const host = modal.querySelector('.journey-index-more--more');
        if (host && !host.querySelector('.journey-more-error')) {
            const note = document.createElement('div');
            note.className = 'journey-more-error';
            note.setAttribute('role', 'alert');
            note.textContent = '加载更多失败，请稍后重试';
            host.appendChild(note);
        }
    } finally {
        loadingMore = false;
    }
}

/** 统一事件绑定（每次 render 后重挂；弹层重建即失效，不留全局监听） */
function bindActions(modal) {
    const closeBtn = modal.querySelector('.journey-index-close');
    if (closeBtn) closeBtn.addEventListener('click', closeJourneyIndex);
    const retryBtn = modal.querySelector('.journey-retry');
    if (retryBtn) retryBtn.addEventListener('click', () => {
        openJourneyIndex(currentNpcId).catch(() => { /* 内部已渲染错误态 */ });
    });
    // 按 NPC 筛选（第二档：重拉同一 API，不在前端缓存/过滤；★offset 随 open 归零）
    modal.querySelectorAll('.journey-filter-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-npc-id') || '';
            openJourneyIndex(id || null).catch(() => { /* 内部已渲染错误态 */ });
        });
    });
    // ★F-15：加载更多（每页 20；还有未加载才出按钮）
    const loadMoreBtn = modal.querySelector('.journey-load-more');
    if (loadMoreBtn) loadMoreBtn.addEventListener('click', () => { loadMoreJourneys().catch(() => { /* 内部已提示 */ }); });
    // 键盘可达：弹层内 Esc 已在 document 捕获；关闭后焦点回入口按钮
    const first = modal.querySelector('.journey-index-close');
    if (first && typeof first.focus === 'function') first.focus();
}

/** 初始化入口（main.js 调用；幂等） */
export function initJourneyIndex() {
    if (initialized) return;
    initialized = true;
    const btn = document.getElementById(BTN_ID);
    if (!btn) return;
    btn.addEventListener('click', () => {
        // ★每次打开都拉一次 API（不缓存——第二个权威，禁做 13）
        openJourneyIndex(null).catch(() => { /* open 内部已渲染错误态 */ });
    });
    // ★G3 就绪标记：按钮静态可见，但监听可能晚于 Playwright/用户的首次点击。
    //   只作为「入口已可用」的可观测信号，不参与业务判定。
    btn.dataset.journeyReady = '1';
}

/** 纯函数对外暴露（供 Jest 切片 eval 取用；浏览器侧不消费） */
export {
    buildJourneyListHtml, buildJourneySummaryHtml, buildJourneyPaging, buildLoadMoreHtml,
    formatJourneyTime, escapeHtml, JOURNEY_READ_ERROR_TEXT
};
