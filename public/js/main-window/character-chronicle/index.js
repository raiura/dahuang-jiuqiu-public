/**
 * 角色志 · 弹窗主体（character-chronicle/index.js）
 *
 * 职责：主窗口角色面板的**深读层**——居中弹窗 + 页签（批一：变爻 / 经历；批二接入：独白）。
 * 设计依据：docs/运志/DESIGN-20260915-CHARCHRONICLE_角色志_角色面板深读层重构.md
 * 施工依据：docs/运志/MASTER-20260915-CHARCHRONICLE_角色志施工总纲.md（批一）
 *
 * 架构约定：
 *   - DOM 自建自管（照 prologue.js 先例：模块建遮罩、自管 z-index、关闭即整体移除），
 *     不往 main-window.html 里塞静态结构、不改 panels.js 之外的任何模块。
 *   - 单向依赖：本模块 import render.js（叶子）。**禁止**反向 import panels.js。
 *   - 页签级懒加载：变爻页签用**在手数据**（panels.js 已取的 experiences/panel + 角色详情）渲染，
 *     零新增请求；经历页签批一同样用在手数据（批二改为 limit=30 的单次懒加载）。
 *   - 关闭路径三条：✕ / 点遮罩 / Esc——三条都必须走 closeCharacterChronicle()，随手摘监听。
 */

import {
    escapeHtml,
    renderAcquiredHexagramSection,
    renderHoutianSummary,
    renderManifestations,
    renderYaoHistoryList,
    renderChronicleEmpty,
    renderYaoBeadItem,
    renderMonologueItem
} from './render.js?v=69';
// 批二：经历/独白页签懒加载需自行取数（变爻页签仍用 panels.js 透传的在手数据·零请求）
import { chronicleApi } from '../api.js?v=69';

const OVERLAY_ID = 'char-chron-overlay';

// 页签定义（批二：第三枚「独白」随封珠闸同批落地——两端同批，不制造"前端已接后端未建"）
const TAB_DEFS = [
    { key: 'yao', label: '变爻' },
    { key: 'experience', label: '经历' },
    { key: 'monologue', label: '独白' }
];

let overlayEl = null;
let ctx = null;
let escHandler = null;

export function isCharacterChronicleOpen() {
    return !!overlayEl;
}

/**
 * 独白可见性判定（缘相分层的**接口位**·v0 恒 'full'）
 *
 * 缘相（yuanxiang）目前是纯前端派生值、后端零落地（2026-09-15 实证：全仓 `yuanxiang` 零命中）
 * ⇒ 分层闸门建成整条后端关系状态写链之前不实装。接口先立，缘相落地后**只改此函数**：
 *   ★2026-09-24 口径修订（雷定音·身份锚两态化）：初见 → 'hint'（"她似有思虑"·不给字）/
 *   相识 → 'summary'（viewpoint 摘要）；★更深档位（"知己"）不再枚举——
 *   关系深浅由经历珠/爻变裁决（去数值化·独白可见性若再分层须走经历判据而非标签档）。
 * @param {Object} character 角色详情（v0 未用；留给缘相闸）
 * @returns {'full'|'summary'|'hint'}
 */
export function resolveMonologueVisibility(/* character */) {
    return 'full';
}

/**
 * 打开角色志
 * @param {Object} params
 * @param {Object} params.character  - 角色详情（characterApi.get 结果，含 acquired.houtian/manifestations/yaoHistory）
 * @param {Object} params.panelData  - experiences/panel 响应（含 experiences[] / houtian / acquiredHexagram）
 * @param {String} params.hexagramName - 本命卦名（角色面板已算好，避免模块内重算）
 * @param {String} params.gameId     - 游戏ID（批二：经历/独白页签懒加载用）
 * @param {String} params.saveId     - 存档ID（同上）
 * @param {String} params.initialTab - 初始页签（批三：触动卡「查看」直达 'yao'）；缺失/非法则回 'yao'
 */
export function openCharacterChronicle({ character, panelData, hexagramName, gameId, saveId, initialTab } = {}) {
    closeCharacterChronicle();   // 幂等：重复点击先关旧层，防叠层
    ctx = {
        character: character || {},
        panelData: panelData || {},
        hexagramName: hexagramName || '',
        // 批二：懒加载取数所需的定位三元组（panels.js 透传，模块不读全局 state）
        gameId: gameId || '',
        saveId: saveId || '',
        characterId: (character && (character._id || character.id)) || '',
        // 懒加载缓存（null=未取；[]=取过但空）
        experiences: null,
        monologues: null
    };

    overlayEl = document.createElement('div');
    overlayEl.id = OVERLAY_ID;
    overlayEl.className = 'char-chron-overlay';
    overlayEl.innerHTML = buildShellHtml();
    document.body.appendChild(overlayEl);

    bindEvents();
    // 首屏页签：默认「变爻」零请求（同步路径）；批三起支持 initialTab（触动卡「查看」直达）
    // 注：switchTab 批二起为 async，吞掉 rejection
    const firstTab = TAB_DEFS.some(t => t.key === initialTab) ? initialTab : 'yao';
    switchTab(firstTab).catch(() => {});

    const focusTarget = overlayEl.querySelector('.char-chron-close');
    if (focusTarget && typeof focusTarget.focus === 'function') focusTarget.focus();

    // 通知触动卡模块「角色志已打开」⇒ 清未读小点（A 案）。
    // 用 DOM 事件单向解耦：本模块**不 import** touch-card.js（否则成环：touch-card 需要本模块的 open）
    try { document.dispatchEvent(new CustomEvent('char-chron:opened')); } catch (_) { /* 静默 */ }
}

export function closeCharacterChronicle() {
    if (escHandler) {
        document.removeEventListener('keydown', escHandler);
        escHandler = null;
    }
    if (overlayEl && overlayEl.parentNode) {
        overlayEl.parentNode.removeChild(overlayEl);
    }
    overlayEl = null;
    ctx = null;
}

// ===== 内部 =====

function buildShellHtml() {
    const c = ctx.character || {};
    const name = c.name || '无名';
    const currentHex = c.acquired?.currentHexagram || '';
    const subParts = [name];
    if (ctx.hexagramName && currentHex && ctx.hexagramName !== currentHex) {
        subParts.push(`${ctx.hexagramName} → ${currentHex}`);
    } else if (currentHex) {
        subParts.push(currentHex);
    }

    return `
        <div class="char-chron-modal" role="dialog" aria-modal="true" aria-label="角色志">
            <header class="char-chron-head">
                <div class="char-chron-head-main">
                    <div class="char-chron-title">角色志</div>
                    <div class="char-chron-sub">${escapeHtml(subParts.join(' · '))}</div>
                </div>
                <button class="char-chron-close" type="button" aria-label="关闭">✕</button>
            </header>
            <nav class="char-chron-tabs" role="tablist">
                ${TAB_DEFS.map(t => `<button class="char-chron-tab" type="button" role="tab" data-tab="${t.key}">${t.label}</button>`).join('')}
            </nav>
            <div class="char-chron-body">
                ${TAB_DEFS.map(t => `<section class="char-chron-pane" role="tabpanel" data-pane="${t.key}" hidden></section>`).join('')}
            </div>
        </div>
    `;
}

function bindEvents() {
    const closeBtn = overlayEl.querySelector('.char-chron-close');
    if (closeBtn) closeBtn.addEventListener('click', closeCharacterChronicle);

    // 点遮罩关闭（点弹窗本体不关）
    overlayEl.addEventListener('click', (e) => {
        if (e.target === overlayEl) closeCharacterChronicle();
    });

    // 长文折叠：展/收切换（纯 class 切换·零重渲染——全文一直在 DOM 里，可选中复制/可 Ctrl+F 搜）
    overlayEl.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('.char-chron-toggle') : null;
        if (!btn) return;
        const fold = btn.closest('.char-chron-fold');
        if (!fold) return;
        const expanded = fold.classList.toggle('is-expanded');
        fold.classList.toggle('is-collapsed', !expanded);
        btn.textContent = expanded ? '收 ⌃' : '展 ›';
        btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    });

    overlayEl.querySelectorAll('.char-chron-tab').forEach(btn => {
        // 批二起 switchTab 为异步（懒加载取数）：吞掉 rejection，避免 unhandledrejection
        btn.addEventListener('click', () => { switchTab(btn.dataset.tab).catch(() => {}); });
    });

    escHandler = (e) => {
        if (e.key === 'Escape') closeCharacterChronicle();
    };
    document.addEventListener('keydown', escHandler);
}

/**
 * 切页签（批二起为异步：经历/独白首次进入才取数——开弹窗只打 0 次额外请求）
 * 关闭后 ctx 为 null ⇒ 异步回来时须再查在途守卫（见 ensurePaneData）。
 */
async function switchTab(key) {
    if (!overlayEl || !TAB_DEFS.some(t => t.key === key)) return;

    overlayEl.querySelectorAll('.char-chron-tab').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === key);
    });

    const pane = overlayEl.querySelector(`.char-chron-pane[data-pane="${key}"]`);
    if (!pane) return;
    overlayEl.querySelectorAll('.char-chron-pane').forEach(p => { p.hidden = p !== pane; });

    // 首屏（变爻）零请求直接渲染；经历/独白按需取数
    if (key === 'experience' && ctx.experiences === null) {
        pane.innerHTML = '<div class="char-chron-loading">加载经历中…</div>';
        await ensurePaneData('experience');
        if (!overlayEl || !ctx) return;   // 等待期间被关闭
    }
    if (key === 'monologue' && ctx.monologues === null) {
        pane.innerHTML = '<div class="char-chron-loading">加载独白中…</div>';
        await ensurePaneData('monologue');
        if (!overlayEl || !ctx) return;
    }
    pane.innerHTML = paneHtml(key);
}

/** 取数并缓存（失败降级为空数组 + console.warn；不弹错、不阻断阅读；在途 Promise 去重防连点重复请求） */
function ensurePaneData(kind) {
    const c = ctx;
    const cacheKey = kind === 'experience' ? 'experiences' : 'monologues';
    const inflightKey = `${cacheKey}Inflight`;
    if (!c) return Promise.resolve();
    if (c[cacheKey] !== null) return Promise.resolve();
    if (c[inflightKey]) return c[inflightKey];

    c[inflightKey] = (async () => {
        if (!c.gameId || !c.saveId || !c.characterId) {
            c[cacheKey] = [];   // 缺参（理论上不会：panels.js 必传）——给空数组，避免重复请求
            return;
        }
        try {
            if (kind === 'experience') {
                const r = await chronicleApi.experiencesPanel(c.gameId, {
                    saveId: c.saveId, characterId: c.characterId, limit: 30   // 批二 CC-5：深读层 30 条
                });
                c.experiences = r?.data?.experiences || [];
            } else {
                const r = await chronicleApi.subjectiveBeads(c.gameId, {
                    saveId: c.saveId, characterId: c.characterId, limit: 20
                });
                c.monologues = r?.data?.beads || [];
            }
        } catch (e) {
            console.warn(`[CharacterChronicle] ${kind === 'experience' ? '经历' : '独白'}加载失败:`, e.message);
            c[cacheKey] = [];
        } finally {
            c[inflightKey] = null;
        }
    })();
    return c[inflightKey];
}

function paneHtml(key) {
    if (key === 'yao') return buildYaoPaneHtml();
    if (key === 'experience') return buildExperiencePaneHtml();
    if (key === 'monologue') return buildMonologuePaneHtml();
    return '';
}

// 变爻页签：卦变可视化 + 后天形相 + 显影爻辞全文 + 变爻史（全部来自在手数据·零请求）
function buildYaoPaneHtml() {
    const acquired = ctx.character?.acquired || {};
    const houtian = ctx.panelData?.houtian || acquired.houtian || null;
    const manifestations = acquired.manifestations || houtian?.manifestations || {};
    const yaoHistory = acquired.yaoHistory || [];

    const hexSection = renderAcquiredHexagramSection(acquired, ctx.hexagramName);
    const driftHtml = renderHoutianSummary(houtian);
    // 显影爻辞：长文折叠（首条＝爻位序首条展开·其余 3 行）——雷 2026-09-15 目检后定音 A 案
    const manifestHtml = renderManifestations(manifestations, { expandedFirst: true });
    const historyHtml = renderYaoHistoryList(yaoHistory);

    return `
        <div class="char-chron-block">
            <div class="section-label">本命 → 当前</div>
            ${hexSection || renderChronicleEmpty('卦象未动')}
        </div>
        <div class="char-chron-block">
            <div class="section-label">后天形相</div>
            ${driftHtml || renderChronicleEmpty('形相未动')}
        </div>
        <div class="char-chron-block">
            <div class="section-label">显影爻辞</div>
            ${manifestHtml || renderChronicleEmpty('尚无显影')}
        </div>
        <div class="char-chron-block">
            <div class="section-label">变爻史</div>
            ${historyHtml || renderChronicleEmpty('卦象未动')}
        </div>
    `;
}

// 经历页签（批二：首次进入以 limit=30 懒加载一次并缓存；面板概要链仍用 10 条计数）
// 折叠：首条（最新）展开、其余 3 行——避免长珠成屏（雷 2026-09-15 目检定音）
function buildExperiencePaneHtml() {
    const experiences = ctx.experiences || [];
    if (!experiences.length) return renderChronicleEmpty('尚无经历落珠');
    const over = experiences.length >= 30 ? '<div class="char-chron-note">仅显示最近 30 珠</div>' : '';
    const list = experiences.map((b, i) => renderYaoBeadItem(b, { expanded: i === 0 })).join('');
    return `<div class="char-chron-block"><div class="section-label">经历珠</div>${over}${list}</div>`;
}

// 独白页签（批二：封珠闸后的独白；可见性由 resolveMonologueVisibility 决定，v0 恒 full）
// 折叠：首条（最新一辰）展开、其余 3 行——独白单颗可达千字，全文直铺一屏只放 1~2 条
function buildMonologuePaneHtml() {
    const beads = ctx.monologues || [];
    if (!beads.length) return renderChronicleEmpty('她的心境尚不可知');
    const visibility = resolveMonologueVisibility(ctx.character);
    const note = visibility === 'full'
        ? '<div class="char-chron-note">心事已落定（对话封珠后方可翻阅）· 最新一辰展开，其余点「展」看全文</div>'
        : '';
    const list = beads.map((b, i) => renderMonologueItem(b, visibility, { expanded: i === 0 })).join('');
    return `<div class="char-chron-block"><div class="section-label">独白</div>${note}${list}</div>`;
}
