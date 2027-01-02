/**
 * 对话服务
 * 封装 AI 对话生成、历史记录管理与 VRC 渲染
 */

import { dialogueApi } from './api.js?v=91';
import { state, setState, isSealingLocked } from './state.js?v=91';
import { renderDialogue, triggerYaoChangeBlink, updateStageFocus } from './renderer.js?v=91';
import { ingestVRC, getVRCSegmentSpeaker } from './vrc-adapter.js?v=91';
import { getEmotionCGUrl } from './gallery-service.js?v=91';
// ENABLE_MULTI_DIALOGUE_QUEUE：控制多句对话队列推进；PLACEHOLDER_AVATAR：旁白/无 CG 时的兜底头像
import { PLACEHOLDER_AVATAR, ENABLE_MULTI_DIALOGUE_QUEUE, TYPEWRITER_SPEEDS } from './config.js?v=91';
// DESIGN-20260922-TOUCHMOOD 批1（锚 C）：情绪「唯一出处」——对话标签与舞台心境徽记**共用**，勿再内联回退
import { resolveVisibleEmotion } from './emotion-source.js?v=91';
// ★★V-24 P2（TD-20261214-V24-P2 W-5）：类别提示渲染/清理。
//   ★只挂 `typewriteText`（显影收尾 + 瞬间档）与 `updateDialogueUI`（起始先清旧提示）**两处**，
//     **禁进 `advanceDialogue`**（两套根由测试用 `new Function` 抽该函数体真跑、绑定清单固定 ⇒
//     体内新增自由标识符必然 ReferenceError = v22b/p3 一起红；见 INV-V24-P1 R-a）。
//   ★本模块 → quick-actions → movement-dialog → api/state，静态图无环；发送口仍由 interactions 注入。
import { renderCategoryHints, hideCategoryHints } from './quick-actions.js?v=91';
// ★2026-12-23 轻量版：最近一次主回答的 token 用量（只 UI 展示缓存，不参与业务）
import { saveLastAiUsage } from './ai-usage-store.js?v=91';
// ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-4/B-3）：结束/邀约动作句（可改）。默认句单源住 `closing-action.js`；
//   本文件**不写死任何动作句字面**：缺省（默认）⇒ 不发 `syntheticMessage`，由后端回落默认句。
import { getClosingActionForSend } from './closing-action.js?v=91';
import { renderDialogueChainTrace } from './ui-settings.js?v=91';

// 【遗留探针已清理 · 2026-09-15】
// 此处原有 `__dbgReport` 调试探针：#region debug-point helper + 8 处调用点，
// 每步对话向 `http://127.0.0.1:7777/event` POST 一条调试事件（源自「对话卡顿未同步」排查会话）。
// 该调试服务器只在本机手动拉起，生产/玩家侧恒为 ERR_CONNECTION_REFUSED（控制台噪音 + 无谓请求），
// 且封珠/独白链路已由 backend/logs/*.log 与 probe 针覆盖 ⇒ 整族移除（player-facing 面优先清）。
// 后端同族探针（services/dialogueService.js / services/chronicleService.js / server.js）暂留并已标注，
// 见 docs/运志/TRACK-20260915-DEBT-SWEEP_单独开批建议.md。


// 关键象数词高亮配置（前端渲染层处理，不修改原文）
const XIANGSHU_WORDS = [
    '雷天大壮', '水雷屯', '乾', '坤', '坎', '离', '震', '巽', '艮', '兑',
    '辰刻', '子时', '丑时', '寅时', '卯时', '辰时', '巳时', '午时', '未时', '申时', '酉时', '戌时', '亥时',
    '命星', '元会', '运世', '荒古圣体', '皇极历', '灵脉', '分灵', '天狐'
];

const XIANGSHU_REGEX = new RegExp(`(${XIANGSHU_WORDS.map(escapeRegExp).join('|')})`, 'g');

function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeHtml(text) {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function highlightXiangshuWords(text) {
    if (!text) return '';
    // 先转义 HTML，再替换象数词为带 class 的 span
    const safe = escapeHtml(text);
    return safe.replace(XIANGSHU_REGEX, '<span class="xiang-highlight">$1</span>');
}

/**
 * P1: 把文本拆分为普通文本段与象数词高亮段，用于逐字显影时保持高亮
 */
function parseTypewriterSegments(text) {
    const safe = escapeHtml(text);
    const segments = [];
    let lastIndex = 0;
    const matches = [...safe.matchAll(XIANGSHU_REGEX)];
    for (const match of matches) {
        if (match.index > lastIndex) {
            segments.push({ type: 'plain', text: safe.slice(lastIndex, match.index) });
        }
        segments.push({ type: 'xiangshu', text: match[1] });
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < safe.length) {
        segments.push({ type: 'plain', text: safe.slice(lastIndex) });
    }
    return segments;
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// P1: 逐字显影世代计数器，用于在新对话到来时取消旧的动画
let typewriterGeneration = 0;

// P1: 生成请求并发锁，防止重复提交 /api/dialogue
let isGenerating = false;

// ══════════════════════════════════════════════════════════════════════════
// ★★TD-20261212-DIALOGSEAL-P2B（甲案前端五件 + 刷新恢复）· sealing 等待态
//
// 【令】docs/世录/施工令/TD-20261212-DIALOGSEAL-P2B_sealing锁_施工令.md §一 #1~#7（已定音）
//   雷 2026-12-12：「不压缩审计（8s 保留），改为**限制用户操作**——避免系统熵增，优先链路通畅，
//   接受体验不流畅」；「刷新逃逸问题必须解——锁放服务端」。
//
// 【唯一出处】`state.dialogueMeta.phase === 'sealing'`（**复用 P2A 的会话态那一格**，不新造开关）。
//   本文件是 sealing 生命周期**唯一写方**；hud.js 只读它算显隐/禁用+等待文案，
//   interactions.js 只读它算四类点击闸。判据纯函数 = state.js `isSealingLocked()`。
//
// 【四条进入路】
//   ① 封珠候选轮：请求发出前（下一息到九息封顶 ⇒ 回包前即 sealed 语境内）  source='sealing_round'
//   ② 手动封珠：`/close` 请求在途                                        source='manual_close'
//   ③ 任一请求收到后端 409 `seal_pending`（服务端 sealing 标记挡下）     source='seal_pending' ⇒ 起轮询
//   ④ 页面启动时存档 `data.worldState.sealing` 仍有效（刷新逃逸恢复）    source='restore' ⇒ 起轮询
//
// 【四条退出路】① 回包归一写入 phase；② `_afterSeal` 封珠收口；③④ 标记清除（2s 轮询读存档）
//   或本地 TTL 兜底；真失败（网络/5xx）⇒ 解锁回原态（保留可重试入口）。
//
// ★不用 localStorage 当锁（施工令 §四 明令）：锁只认「state 会话态 + 后端存档标记」；
//   localStorage 至多可做提示，本批连提示都不用（避免第二权威）。
// ══════════════════════════════════════════════════════════════════════════

// 轮询间隔（施工令 §一 #7：2s 读存档，最多到标记清除）
export const SEALING_POLL_MS = 2000;
// 15s 提示（施工令 §一 #4：**只提示不解除锁**）
export const SEALING_WARN_MS = 15000;
// 60s TTL 兜底（与后端 `ttlSec:60` 同口径；本地仅防"存档接口一直失败 ⇒ 永远等"）
export const SEALING_TTL_MS = 60000;
// ★★MANUALCLOSE T-7（令 §二之补2）：手动封珠 `/close` 请求超时 = **120s**
//   （覆盖后端「最多 3 次 × 30s + 退避 800/1600ms」≈ 92s 的最坏链）；仅手动封这一条传，
//   其余请求不传 ⇒ `apiRequest` 仍是旧行为（裸 fetch 无超时）。
export const MANUAL_CLOSE_TIMEOUT_MS = 120000;
// ★★V-22b Q-6（TD-20261214-V22B-QUEUE §一 · 定音门①已裁）：收束正文"读完"的**阅读上限** = 120s
//   **无操作**（不是总时长）：玩家每次点击/按键都重置；到点自动把剩余条目标已读并放行封珠（防软锁）。
//   与 `MANUAL_CLOSE_TIMEOUT_MS` 同口径（覆盖手动 `/close` 的最坏链），但**不同常量**：
//   前者管"等后端"，本常量管"等她说完"，两者的锚互不牵连（v19 M-16c 钉的是 MANUAL_CLOSE_TIMEOUT_MS）。
export const MANUAL_SEAL_READ_MAX_MS = 120000;

// ★V-22b Q-6 锚（"计时器注入"）：阅读等待只经本端口取计时器——生产 = 全局计时器；
//   锚测试传入假计时器即可跑"120s 无操作"而**不真等**（不新造第二套计时器/队列）。
export const manualSealReadClock = {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    now: () => Date.now()
};

let sealingPollTimer = null;
let sealingWarnTimer = null;
let sealingClockTimer = null;  // 1s 刷新「已等毫秒」文案（HUD 文本归 hud.js 拥有，这里只驱动重算）
let sealingPrevPhase = null;   // 进入等待前的 phase（解锁时还原；不"假定 appending"）
let sealingStartedAt = 0;      // 本地计时起点（毫秒）

/**
 * 纯函数：从存档里读 `worldState.sealing` 标记。
 * 兼容两种形状：`save.data.worldState.sealing`（saveApi.get 回包 data）与 `save.worldState.sealing`。
 * @param {object|null} save
 * @returns {object|null}
 */
export function readSealingMarker(save) {
    if (!save) return null;
    const worldState = (save.data && save.data.worldState) || save.worldState || null;
    const marker = worldState && worldState.sealing ? worldState.sealing : null;
    return (marker && typeof marker === 'object') ? marker : null;
}

/**
 * 纯函数：标记 `startedAt` → 毫秒。Date / ISO 字符串 / 数字时间戳都吃；解析失败返回 null。
 * @param {object|null} marker
 * @returns {number|null}
 */
export function sealingMarkerStartedAt(marker) {
    if (!marker) return null;
    const raw = marker.startedAt;
    if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.getTime() : null;
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    if (typeof raw === 'string' && raw) {
        const t = Date.parse(raw);
        return Number.isFinite(t) ? t : null;
    }
    return null;
}

/**
 * 纯函数：标记是否仍在有效期内（TTL 兜底 60s；`ttlSec` 缺省 60）。
 * @param {object|null} marker
 * @param {number} [now]
 * @returns {boolean}
 */
export function isSealingMarkerLive(marker, now = Date.now()) {
    if (!marker) return false;
    const started = sealingMarkerStartedAt(marker);
    if (!Number.isFinite(started)) return false;
    const ttlSec = (typeof marker.ttlSec === 'number' && marker.ttlSec > 0) ? marker.ttlSec : 60;
    return (now - started) < ttlSec * 1000;
}

/**
 * 纯函数：本轮是否"封珠候选轮"（下一息即到九息封顶 ⇒ 本轮请求一旦发出，回包前就在 sealed 语境内）。
 * 后端 `dialogueMeta.roundCount` 是写珠前的乐观值（min(prev+1, 9)），故 `roundCount + 1 >= maxRounds`。
 * @param {object|null} meta
 * @returns {boolean}
 */
export function willSealThisRound(meta) {
    if (!meta || meta.phase === 'sealed' || meta.phase === 'sealing') return false;
    const maxRounds = (typeof meta.maxRounds === 'number' && meta.maxRounds > 0) ? meta.maxRounds : 9;
    const roundCount = (typeof meta.roundCount === 'number') ? meta.roundCount : 0;
    return (roundCount + 1) >= maxRounds;
}

function refreshHUD() {
    import('./hud.js?v=91').then(m => m.updateHUD()).catch(() => {});
}

function showSealingToast(text, type = 'info') {
    import('./menu-panel.js?v=91').then(m => m.showToast(text, type)).catch(() => {});
}

/**
 * 普通与主动手动唯一的导演请求判据（纯函数）。
 * ★雷 2026-12-26 15:37 全模式默认导演定音：默认都是走千目凝珠导演链，无论单人还是多人；standard 保留只作兜底。
 * ready 下 auto 与 on 在 single/scene 均请求 true（不再看 mode 或前端估计人数）；off 显式 false；非 ready 兜底 false。
 */
export function resolveScriptwriterRequest(options = {}) {
    const selectedMode = ['auto', 'on', 'off'].includes(options.selectedMode) ? options.selectedMode : 'unknown';
    const settingStatus = options.settingStatus || 'loading';
    let useScriptwriterMode = false;
    if (settingStatus === 'ready') {
        if (selectedMode === 'on' || selectedMode === 'auto') useScriptwriterMode = true;
    }
    return { selectedMode, settingStatus, useScriptwriterMode };
}

/** 同一轮 trace 的纯归一：只有五格齐全才 success；其余一律 unknown，不沿用旧 actualPath。 */
export function resolveDialogueChainTrace(request, status = 'pending', receipt = null) {
    const selectedMode = request?.selectedMode || 'unknown';
    const requested = request?.useScriptwriterMode === true || request?.requested === true;
    const base = {
        selectedMode,
        requested,
        actualStatus: status,
        effectivePath: null,
        fallbackReason: null,
        requestedScriptwriterMode: null,
        modeSource: null,
        effectiveMode: null
    };
    if (status !== 'success') return base;
    const source = receipt || {};
    const complete = typeof source.requestedScriptwriterMode === 'boolean'
        && typeof source.modeSource === 'string' && source.modeSource.trim().length > 0
        && typeof source.effectiveMode === 'string' && source.effectiveMode.trim().length > 0
        && ['scriptwriter', 'standard'].includes(source.effectivePath)
        && Object.prototype.hasOwnProperty.call(source, 'fallbackReason')
        && (source.fallbackReason === null || typeof source.fallbackReason === 'string');
    if (!complete) return { ...base, actualStatus: 'unknown' };
    return {
        ...base,
        effectivePath: source.effectivePath,
        fallbackReason: source.fallbackReason,
        requestedScriptwriterMode: source.requestedScriptwriterMode,
        modeSource: source.modeSource,
        effectiveMode: source.effectiveMode
    };
}

/** 普通 / close 共用的唯一写入口；只动独立 trace，不碰 dialogueMeta 或封珠意向。 */
export function writeDialogueChainTrace(trace) {
    const next = { ...trace };
    setState({ dialogueChainTrace: next });
    renderDialogueChainTrace(next);
    return next;
}

/**
 * 进入 sealing 等待态（**唯一写点**：把 phase 落成 'sealing'，四类操作随之禁用）。
 * @param {{startedAt?: string|Date|number|null, beadEntryId?: string|null, sealAwaitMs?: number|null,
 *          poll?: boolean, source?: string}} [options]
 */
export function enterSealingWait({ startedAt = null, beadEntryId = null, sealAwaitMs = null, poll = false, source = '-' } = {}) {
    const prev = state.dialogueMeta || null;
    sealingPrevPhase = (prev && prev.phase && prev.phase !== 'sealing')
        ? prev.phase
        : (sealingPrevPhase || 'appending');
    const prevSealing = (prev && prev.sealing) || {};
    const startedMs = sealingMarkerStartedAt({ startedAt }) ?? Date.now();
    sealingStartedAt = startedMs;

    setState({
        dialogueMeta: {
            ...(prev || {}),
            phase: 'sealing',
            sealing: {
                beadEntryId: beadEntryId || prevSealing.beadEntryId || null,
                // 起点只认后端标记/本次进入（不继承上一轮等待的旧起点）
                startedAt: (typeof startedAt === 'string' || startedAt instanceof Date || typeof startedAt === 'number')
                    ? startedAt
                    : new Date(startedMs).toISOString(),
                sealAwaitMs: (typeof sealAwaitMs === 'number' && sealAwaitMs >= 0)
                    ? sealAwaitMs
                    : (typeof prevSealing.sealAwaitMs === 'number' ? prevSealing.sealAwaitMs : null),
                // ★T-3（令 §二之补2）：等待**来源**（HUD 文案单源由此翻面：manual_close ⇒ "她正在回应…"轮换）。
                //   纯前端展示用；不进后端契约、不参与会话态判据（phase 仍是唯一判据）。
                source: source || '-'
            }
        }
    });

    stopSealingTimers();
    // 施工令 §一 #4：15s **只提示不解除锁** —— 本回调只弹提示，不 stop / 不 leave / 不改 phase。
    // ★T-3（令 §二之补2）：手动封珠的等待提示同样用人话（不暴露"封珠/锁"这类技术词）。
    sealingWarnTimer = setTimeout(() => {
        sealingWarnTimer = null;
        showSealingToast(source === 'manual_close' ? '她还在那边…再等她一下' : '仍在封珠，请稍候', 'info');
    }, SEALING_WARN_MS);

    // 施工令 §一 #3：等待态显示「封珠中…」+ 已等毫秒 ⇒ 每秒请 HUD 重算（文案归 hud.js 单一持有）
    sealingClockTimer = setInterval(refreshHUD, 1000);

    if (poll) startSealingPoll();
    refreshHUD();
    console.info(`[DialogueService] 封珠锁 置 source=${source} 起点=${new Date(sealingStartedAt).toISOString()} 轮询=${poll ? '开' : '关'}`);
}

/**
 * 退出 sealing 等待态（真失败/回包未带新 phase 时用）：还原进入前的 phase 并清计时。
 * ★封珠成功路不走这里（走 `_afterSeal` 的封珠墓碑 phase='sealed'）。
 */
export function leaveSealingWait() {
    const meta = state.dialogueMeta;
    const restorePhase = sealingPrevPhase || 'appending';
    stopSealingTimers();
    sealingPrevPhase = null;
    sealingStartedAt = 0;
    if (meta && meta.phase === 'sealing') {
        const { sealing, ...rest } = meta;
        setState({ dialogueMeta: { ...rest, phase: restorePhase } });
        refreshHUD();
    }
}

function stopSealingTimers() {
    if (sealingPollTimer) {
        clearInterval(sealingPollTimer);
        sealingPollTimer = null;
    }
    if (sealingWarnTimer) {
        clearTimeout(sealingWarnTimer);
        sealingWarnTimer = null;
    }
    if (sealingClockTimer) {
        clearInterval(sealingClockTimer);
        sealingClockTimer = null;
    }
}

/** 只停轮询（15s 提示计时保留——`leaveSealingWait`/`enterSealingWait` 会统一清理） */
export function stopSealingPoll() {
    if (sealingPollTimer) {
        clearInterval(sealingPollTimer);
        sealingPollTimer = null;
    }
}

/**
 * 起 sealing 轮询（施工令 §一 #6/#7）：每 2s 读**既有** save 拉取的 `worldState.sealing`，
 * 标记清除 ⇒ 走封珠统一出口 `_afterSeal`（对表 + 刷舞台 + 同行判定 + HUD），最多到标记清除。
 * 本地 TTL 兜底：即便存档接口一直失败，60s + 5s 后也停（不死锁）。
 * @param {{intervalMs?: number}} [options]
 */
export function startSealingPoll({ intervalMs = SEALING_POLL_MS } = {}) {
    stopSealingPoll();
    const tick = async () => {
        if (sealingStartedAt && (Date.now() - sealingStartedAt) > (SEALING_TTL_MS + 5000)) {
            await finishSealingWait('ttl_timeout');
            return;
        }
        if (!state.saveId) return;
        try {
            const { saveApi } = await import('./api.js?v=91');
            const result = await saveApi.get(state.saveId); // 读存档（既有端点，不新增请求）
            const freshSave = result?.data || result;
            if (freshSave) setState({ save: freshSave });
            const marker = readSealingMarker(freshSave);
            if (!isSealingMarkerLive(marker)) {
                await finishSealingWait('marker_cleared');
            }
        } catch (e) {
            console.warn('[DialogueService] 封珠锁轮询读存档失败（下拍重试）:', e.message);
        }
    };
    sealingPollTimer = setInterval(tick, intervalMs);
    console.info(`[DialogueService] 封珠锁 轮询开 每${intervalMs}ms（读存档 data.worldState.sealing）`);
}

async function finishSealingWait(reason) {
    stopSealingTimers();
    sealingPrevPhase = null;
    sealingStartedAt = 0;
    console.info(`[DialogueService] 封珠锁 清 reason=${reason}`);
    // 标记清除 = 后端封珠已完成（或 TTL 兜底清锁）⇒ 走封珠统一出口，不另写一套"恢复动作"。
    await _afterSeal(reason === 'ttl_timeout' ? 'sealing_timeout' : 'sealing_cleared');
}

/**
 * ★刷新恢复（施工令 §一 #7）：页面启动时读**既有**存档拉取里的 `data.worldState.sealing`。
 * 有锁且未过期 ⇒ 还原「封珠中」等待态 + 2s 轮询（最多到标记清除）；无锁/已过期 ⇒ 正常（返回 false）。
 * ★不新增请求：调用方（hud.js updateHUD 的启动钩子）传的是 main.js 已拉好的 state.save。
 * @param {object|null} [save]
 * @returns {boolean} 是否还原了等待态
 */
export function restoreSealingFromSave(save = state.save) {
    const marker = readSealingMarker(save);
    if (!isSealingMarkerLive(marker)) return false;
    enterSealingWait({
        startedAt: marker.startedAt,
        beadEntryId: marker.beadEntryId || null,
        poll: true,
        source: 'restore'
    });
    console.info('[DialogueService] 封珠锁 刷新恢复：存档 sealing 标记仍在有效期，已还原「封珠中」并轮询 2s');
    return true;
}

/**
 * ★TD-20261212-DIALOGSEAL-P2A（F-1'）：后端 phase → 前端 phase **归一**（纯函数）。
 *
 * 后端 `constants/beadExpansion` 的 DIALOGUE_PHASE = `open` / `append` / `closed`；
 * 前端 `state.dialogueMeta.phase` 只用 `open` / `appending` / `sealed`（`sealed` 是前端"已封"口径）。
 * 取"就宽"策略：`closed`/`sealed` 一律视为已封 ⇒ 封珠按钮隐藏、点击闸关闭（旧后端兼容）。
 *
 * @param {string|null|undefined} phase
 * @returns {'open'|'appending'|'sealed'}
 */
function normalizeDialoguePhase(phase) {
    if (phase === 'sealed' || phase === 'closed') return 'sealed';
    if (phase === 'append' || phase === 'appending') return 'appending';
    return 'open';
}

/**
 * ★★DLGLOCK L-6（`TD-20261214-DLGLOCK` §一 · **逃生①**）：`GET /api/dialogue/active` 回包 →
 * 前端恢复所需的 `dialogueMeta`（**纯函数**，供锚 `new Function` 真跑）。
 *
 * 判据（与 P2A 的 phase 归一同一口径，不新造第二套）：
 *   · `active !== true` ⇒ null（无会话 ⇒ 零行为，不写 state）；
 *   · `phase ∈ {closed, sealed}` ⇒ null（后端"已封"不作会话态恢复）；
 *   · 其余 ⇒ `{ phase: normalizeDialoguePhase(...), roundCount, maxRounds, restored: true }`
 *     —— `restored:true` 只作诊断标记（不参与任何判据，闸与显隐一律读 `isDialogueOpen()`）。
 *   · ★V-22f S-2（additive）：回包有 `entryId` 时**原样保留**进 meta（纯诊断，不进判据；
 *     无 `entryId` 的旧回包/旧锚形状逐字不变）。
 *
 * @param {{data?:object}|object|null} activeData `dialogueApi.active` 的回包（`{success,data}` 或裸 data）
 * @returns {object|null}
 */
export function buildRestoredDialogueMeta(activeData) {
    const data = (activeData && activeData.data) || activeData || null;
    if (!data || data.active !== true) return null;
    if (data.phase === 'closed' || data.phase === 'sealed') return null;
    const meta = {
        phase: normalizeDialoguePhase(data.phase),
        roundCount: (typeof data.roundCount === 'number') ? data.roundCount : null,
        maxRounds: (typeof data.maxRounds === 'number') ? data.maxRounds : 9,
        restored: true
    };
    // ★★V-22f S-2（令 TD-20261214-V22F-SYNC §一）：保留 `/active` 回的 `entryId`。
    //   · 病（普查 §2.2 一手）：此归一此前**丢掉** `entryId` ⇒ 恢复后前端手里没有任何"本段珠"标识，
    //     后续要做"本地历史 ↔ 珠"对齐/诊断时无法取证。
    //   · 边界：**纯诊断/后续对齐用**，不进任何 UI 判据、不参与 isDialogueOpen/isSealingLocked
    //     （会话态仍只有 `dialogueMeta.phase` 一个判据 —— P2A 纪律）。
    //   · additive：只在真有 entryId 时加键 ⇒ 旧回包/旧锚（如 LK-5f 的 toEqual 形状）逐字不变。
    if (typeof data.entryId === 'string' && data.entryId) meta.entryId = data.entryId;
    return meta;
}

/**
 * ★★DLGLOCK L-6/L-7（**逃生 ① 恢复读口 + ② 结束按钮常显**）：F5/重进后从服务端恢复 open 对话态。
 *
 * 【为什么必须存在（普查 §2.4 / §四 4.1④）】`dialogueMeta` 此前无任何启动读口 ⇒ 刷新后再上乙案锁 =
 *   硬软锁：结束按钮隐藏、点击 return，只剩"打字自救"或 30~45min 超时。
 *
 * 【做什么】
 *   ① 调 `GET /api/dialogue/active`（唯一 open 读口）→ `buildRestoredDialogueMeta` 归一；
 *   ② 写 `state.dialogueMeta`（**仍走 P2A 立格的唯一会话态格**；不另造开关）；
 *      ⇒ `hud.js updateHUD` 据 `isDialogueOpen()` 让结束按钮**可见可点**（L-7）；
 *   ③ 恢复对话层：只回显 `lastSegments` 最后一段（**静音**、不冒充新的一轮）；
 *   ④ 刷新 HUD（结束按钮立即出现，不等 30s 定时刷新）。
 *
 * 【护栏】本会话已有 `dialogueMeta`（正在聊 / 已封墓碑）⇒ **不覆盖**（唯一写点纪律）；
 *   `await` 期间玩家可能已"打字自救"开/续了新会话 ⇒ `await` 后再查一次，让新态赢。
 * 【不阻断】任何失败都只 warn + return false（恢复是**逃生**，不许把页面拖垮）。
 *
 * @param {string} [saveId]
 * @returns {Promise<boolean>} 是否恢复了 open 对话态
 */
export async function restoreActiveDialogueFromServer(saveId = state.saveId) {
    if (!saveId) return false;
    if (state.dialogueMeta) return false;      // 本会话已有会话态 ⇒ 恢复读口让位
    let result = null;
    try {
        result = await dialogueApi.active(saveId, { gameId: state.gameId });
    } catch (e) {
        console.warn('[DialogueService] 恢复 open 对话失败（逃生读口·不阻断）:', e && e.message);
        return false;
    }
    const restored = buildRestoredDialogueMeta(result);
    if (!restored) return false;               // 无 open 珠 ⇒ 零行为
    if (state.dialogueMeta) return false;      // await 期间已有新会话 ⇒ 新态赢，不覆盖
    setState({ dialogueMeta: restored });
    // ③ 恢复对话层：只回显最后一段（不冒充新的一轮；silentVoice 防 F5 重放配音）
    try {
        const data = (result && result.data) || result || {};
        const segs = Array.isArray(data.lastSegments) ? data.lastSegments : [];
        const last = segs[segs.length - 1];
        if (last && (last.text || last.content)) {
            const isNarration = String(last.speakerName || '') === '旁白';
            displayDialogueItem({
                type: isNarration ? '旁白' : (last.speakerName || '她'),
                speaker: last.speakerName || '',
                characterId: last.speakerId || null,
                content: last.text || last.content
            }, null, -1, { silentVoice: true });
        }
    } catch (e) {
        console.warn('[DialogueService] 恢复对话层回显失败（不阻断逃生按钮）:', e && e.message);
    }
    // ④ 立即刷新 HUD：结束按钮常显可点（L-7；不等 30s 定时刷新）
    try {
        const hudMod = await import('./hud.js?v=91');
        if (hudMod && typeof hudMod.updateHUD === 'function') hudMod.updateHUD();
    } catch (_) { /* 刷新失败静默：下一拍 HUD 自刷 */ }
    console.info(`[DialogueService] 逃生① 恢复 open 对话 phase=${restored.phase} 息=${restored.roundCount == null ? '-' : restored.roundCount} 入口=active`);
    return true;
}



/**
 * ★TD-20261212-DIALOGSEAL-P2A（F-2'）：`/api/dialogue/close` 回包 → 封珠出口 source（纯函数·供锚单测）。
 *
 * 后端新契约（另一手并行实现）：
 *   · 已封 ⇒ `200 { alreadyClosed: true, phase: 'closed' }`（幂等成功，不再是 404）
 *   · 真无会话 ⇒ `200 { closed: false, reason: 'no_open_bead' }`（前端同样按"已无会话"静默退场）
 *   · 正常成功 ⇒ 200 既有字段 + `alreadyClosed: false`
 * ⇒ 只有"真失败"（网络/5xx，apiRequest 抛错）才走 catch，不得在此清末轮意向。
 *
 * @param {object|null} response - `dialogueApi.closeDialogue` 的返回（`{success,data}` 或裸 data）
 * @returns {'already_closed'|'manual'}
 */
export function resolveCloseSealSource(response) {
    const data = (response && response.data) || response || {};
    const alreadyClosed = data.alreadyClosed === true || data.closed === false;
    return alreadyClosed ? 'already_closed' : 'manual';
}

/**
 * 旁白文本净化：去掉「旁白：」「【旁白】」前缀与首尾空白（逐字显影前用）
 */
export function normalizeNarrationText(text) {
    return String(text || '').replace(/^\s*(?:旁白\s*[:：]|【旁白】)\s*/, '').trim();
}

export function scrollDialogueToBottom(element) {
    if (element) element.scrollTop = element.scrollHeight;
}

/**
 * P1: 逐字显影（★全站唯一一份——移动辰珠也调它，别再自己写一套）
 *
 * ★2026-10-19 乙-3 补（移动辰珠接入本函数）：
 *   第 4 参 `continueEl` = 调用方自己的「▼ 点击继续」标记。**不传 = 旧行为**（全页第一枚
 *   `.continue-indicator`，即对话层那枚）⇒ 对话珠既有接线零变化。
 *   ★C1.5（层合并）之后：移动模式与对话模式**共用同一枚**标记（全页只剩一枚），
 *     故移动侧也**不传**第 4 参 —— 两个模式"显影期隐、完成恢复"走的是同一条代码路径，
 *     这正是"不用自己搞一套"的落点。参数保留：将来若真有第二枚（如战斗珠）仍可用。
 *   ★显影期隐藏的**真正生效**靠调用方再挂一个 class（`.is-revealing`）：本文件的
 *   `style.opacity` 属"普通内联声明"，而 `.continue-indicator` 带 `breathe` **动画**——
 *   按 CSS 级联，动画声明高于普通内联 ⇒ 只设 opacity 在真机上盖不住呼吸动画（见 CSS 注释）。
 *   ★登记（C1.5 未治）：这是**对话珠自己也有的**既有小瑕（`▼` 在显影期仍会呼吸）。
 *     本批只做"合并"，不顺手改对话层的观感契约 ⇒ 留给专批。
 *
 * @param {HTMLElement} element - 目标元素
 * @param {string} text - 原始文本
 * @param {string} speedKey - slow / medium / fast / instant
 * @param {HTMLElement|null} [continueEl] - 可选：本调用方要联动的那枚「▼ 点击继续」
 * @returns {Promise<void>}
 */
export async function typewriteText(element, text, speedKey = state.typewriterSpeed, continueEl = undefined) {
    if (!element) return;

    const speedMs = TYPEWRITER_SPEEDS[speedKey] ?? TYPEWRITER_SPEEDS.medium;
    // ★不传 ⇒ 旧行为（全页第一枚 · 对话层那枚）；传 null ⇒ 明确"本调用方不联动任何标记"
    const indicator = continueEl === undefined
        ? document.querySelector('.continue-indicator')
        : continueEl;

    if (speedMs <= 0 || state.typewriterSpeed === 'instant') {
        element.innerHTML = highlightXiangshuWords(text);
        scrollDialogueToBottom(element);
        setState({ typewriterActive: false, typewriterSkip: false });
        if (indicator) indicator.style.opacity = '';
        // ★★V-24 P2 W-5：瞬间档不会走到下面的收尾块 ⇒ 这里必须单独挂一次类别提示
        renderCategoryHints();
        return;
    }

    const gen = ++typewriterGeneration;
    setState({ typewriterActive: true, typewriterSkip: false });
    if (indicator) indicator.style.opacity = '0';

    const segments = parseTypewriterSegments(text);
    // position: { segmentIndex, charIndex }
    let pos = { segmentIndex: 0, charIndex: 0 };

    const buildHtml = () => {
        let html = '';
        for (let i = 0; i < segments.length; i++) {
            const seg = segments[i];
            if (i < pos.segmentIndex) {
                // 已完成的段：完整显示
                html += seg.type === 'xiangshu'
                    ? `<span class="xiang-highlight">${seg.text}</span>`
                    : seg.text;
            } else if (i === pos.segmentIndex) {
                // 正在输入的段：仅显示已 reveal 的部分
                const revealed = seg.text.slice(0, pos.charIndex);
                if (seg.type === 'xiangshu' && revealed) {
                    html += `<span class="xiang-highlight">${revealed}</span>`;
                } else {
                    html += revealed;
                }
            }
            // 未开始的段不显示
        }
        return html;
    };

    element.innerHTML = buildHtml();
    scrollDialogueToBottom(element);

    while (pos.segmentIndex < segments.length) {
        // 世代不匹配：新对话已到达，终止旧动画（不清理状态，由新动画接管）
        if (typewriterGeneration !== gen) {
            return;
        }
        // 当前动画被请求跳过：瞬间显示完整文本
        if (state.typewriterSkip) {
            element.innerHTML = highlightXiangshuWords(text);
            scrollDialogueToBottom(element);
            break;
        }

        const seg = segments[pos.segmentIndex];
        if (pos.charIndex < seg.text.length) {
            pos.charIndex += 1;
            element.innerHTML = buildHtml();
            scrollDialogueToBottom(element);
            await sleep(speedMs);
        } else {
            pos.segmentIndex += 1;
            pos.charIndex = 0;
        }
    }

    // 仅当本世代仍是当前最新动画时，才清理状态
    if (typewriterGeneration === gen) {
        scrollDialogueToBottom(element);
        setState({ typewriterActive: false, typewriterSkip: false });
        if (indicator) indicator.style.opacity = '';
        // ★★V-24 P2 W-5：显影收尾 = "她说完后"的唯一可靠时机（没有显影完成事件，P1 §6.2）
        renderCategoryHints();
    }
}

/**
 * P1: 请求跳过当前逐字显影
 */
export function skipTypewriter() {
    if (state.typewriterActive) {
        setState({ typewriterSkip: true });
        // AIVOICE · 打字机 skip 同步停声
        // ★★P3-3（2026-10-20 · P3 推翻清单③）：**移动模式下不在这里停声**。
        //   理由（P3 当时的形态）：移动的配音由它自己那条串行链派，本函数的 `dialogue:voice-stop`
        //   会 `stopVoice()` 打断正在播的那一段，而 `stopVoice` 的 `pause` 被 `waitPlaybackSettled`
        //   当作"落地" ⇒ 那条链**当场跳到下一段**（"玩家只想把字看完，结果把这一段的声音切了"）。
        //   ★★P5（2026-10-20 晚）：串行链已删，**上面那条机制性理由消失了**，但这道模式闸**仍然要**——
        //   现在移动侧的声音也是一段一句（`displayDialogueItem` 派），点正文跳显影同样**没有任何理由
        //   把正在念的这一句掐断**。★判据不变、原因少了一个：别因为"链没了"就把这行顺手删掉。
        if (typeof document !== 'undefined' && state.layerMode !== 'movement') {
            document.dispatchEvent(new CustomEvent('dialogue:voice-stop'));
        }
        return true;
    }
    return false;
}

/**
 * ★P3-2（2026-10-20）· 取消在途的逐字显影（**不写任何正文**）
 *
 * 【为什么需要】收层还原对话层时（`movement-layer.js` 的 `restoreDialogueLayer`），移动那一段的
 *   显影可能**还在跑**（抵达前 900ms 留屏 ≠ 显影结束；长段在 slow 档要十几秒）。
 *   它下一拍会把**移动正文**写回 `#dialogue-text`，把刚还原的对话正文盖掉 —— "还回去"就白还了。
 * 【为什么不用 `skipTypewriter()`】那个会先 `innerHTML = highlightXiangshuWords(全文)` ——
 *   正是要避免的那次写入；这里只要"让在途世代作废"：`typewriterGeneration += 1`
 *   ⇒ 循环下一拍发现世代不匹配直接 `return`，一个字符都不写。
 * 【边界】只清显影状态，不碰配音（配音的停/续归调用方：移动由 `finishArrival` 派 voice-stop）。
 *
 * @returns {boolean} 是否真的取消了一个在途显影
 */
export function cancelTypewriter() {
    const active = !!state.typewriterActive;
    typewriterGeneration += 1;
    setState({ typewriterActive: false, typewriterSkip: false });
    // ★「▼ 点击继续」标记：`typewriteText` 在显影期把它压到 0，正常收尾才恢复；
    //   世代被作废时它不会走收尾分支 ⇒ 这里补一次恢复（否则还原后的对话层一直看不到那枚 ▼）。
    if (typeof document !== 'undefined') {
        const indicator = document.querySelector('.continue-indicator');
        if (indicator) indicator.style.opacity = '';
    }
    return active;
}

/**
 * 生成下一句对话
 * @param {string} message - 用户输入消息；为空时表示"点击继续"
 * @param {string} characterId - 目标角色 ID
 */
export async function generateDialogue(message = '', characterId = state.currentCharacterId, clientMessageId = null) {
    // realm 自由输入由 interactions 显式转正式 continue；这里再兜一道，绝不误进普通对话 AI。
    if (state.layerMode === 'realm') return null;
    if (!state.gameId || !state.saveId) {
        console.warn('[DialogueService] 缺少 gameId/saveId，无法生成对话');
        return null;
    }

    if (isGenerating) {
        console.warn('[DialogueService] 已有请求进行中，忽略重复调用');
        return null;
    }

    const userMessage = message.trim() || 'continue';
    isGenerating = true;
    setDialogueLoading(true);

    const aiSettings = buildAISettings();

    // DC-01 P2-6: 优先使用调用方传入的 clientMessageId，否则从 history 回溯兜底
    const lastUserMessage = !clientMessageId
        ? [...state.dialogueHistory].reverse().find(h => h.role === 'user')
        : null;
    const effectiveClientMessageId = clientMessageId || lastUserMessage?.clientMessageId || null;

    // MULTI-DIALOGUE-P0: 场景模式下不传 characterId，由后端根据 saveId 推导在场角色
    const isScene = state.dialogueMode === 'scene';
    // DC-01 Phase 2: 复活 contextRounds，默认 3；Phase 3 将从 UserAIConfig.context.rawDialogue.rounds 读取
        const contextRounds = state.aiSettings?.context?.rawDialogue?.rounds ?? 36;

    // HISTORY-UX H1b：普通路与主动手动共用唯一纯判据；未知来源临时 standard。
    const participantCount = Array.isArray(state.currentParticipants) ? state.currentParticipants.length : 0;
    const scriptwriterRequest = resolveScriptwriterRequest({
        selectedMode: state.uiSettings?.scriptwriterMode,
        mode: state.dialogueMode,
        participantCount,
        settingStatus: state.scriptwriterModeStatus
    });
    const useScriptwriterMode = scriptwriterRequest.useScriptwriterMode;

    const payload = {
        message: userMessage,
        gameId: state.gameId,
        saveId: state.saveId,
        mode: state.dialogueMode || 'single',
        useScriptwriterMode,
        aiSettings,
        clientMessageId: effectiveClientMessageId,
        contextRounds,
        history: state.dialogueHistory.slice(-20), // DC-05 NOTE: 发送但后端未独立消费；后端上下文由 DialogueContextBuilder → ChronicleV2 召回构建，此字段保留以备后续对接
    };
    if (!isScene && characterId) {
        payload.characterId = characterId;
    }
    writeDialogueChainTrace(resolveDialogueChainTrace(scriptwriterRequest, 'pending', null));

    // ★P2B 进入路①：**封珠候选轮**——下一息即到九息封顶（V-13 丙案：该轮回包 waits for 封珠完成），
    //   故请求一发出（尚未回包）就进入 sealing 等待态：四类操作禁用、HUD 显示「封珠中…」。
    //   ★non-sealing 轮**不进入**（普通轮的输入/发送禁用由既有 setDialogueLoading 负责，不冒充封珠）。
    const sealingRound = willSealThisRound(state.dialogueMeta);
    if (sealingRound) {
        enterSealingWait({ source: 'sealing_round', poll: false });
    }

    try {
        const result = await dialogueApi.generate(payload);
        const response = result?.data || result;

        if (response) {
            writeDialogueChainTrace(resolveDialogueChainTrace(scriptwriterRequest, 'success', response));
            // ★2026-12-23 轻量版：后端回包 additive `usage`（仅主回答生成调用）→ 设置面板可见。
            //   旧后端无该键 ⇒ 返回 null，不显示伪数值。
            const usageRecord = saveLastAiUsage(response.usage, state.saveId);
            if (usageRecord) setState({ lastAiUsage: usageRecord });
            ingestVRC(response);
            updateDialogueUI(response);
            if (response.success !== false) {
                const responseText = extractDialogueItems(response).map(item => item?.content || item?.text || '').join('\n');
                void import('./realm-hint.js?v=91')
                    .then(m => m.refreshRealmHint({ message: userMessage, responseText }))
                    .catch(() => {});
            }
            // P1-CB: 写入对话辰珠展开态元数据，供 HUD 显示「时辰·第N息」
            // ★★TD-20261212-DIALOGSEAL-P2A（F-1'）：这里是**会话态的唯一写点**。
            //   后端新契约在回包里加 `dialogue:{phase,roundCount,maxRounds,sealed}`（additive）；
            //   此处把 `dialogue.phase` 归一进 `state.dialogueMeta.phase`（open/appending/sealed），
            //   不另造会话开关。★旧后端兼容：无 `dialogue` 块时按回包 `dialogueMeta`/上一格旧值兜底。
            const dialogue = response.dialogue || null;
            const rawPhase = dialogue && dialogue.phase ? dialogue.phase : null;
            const sealedNow = !!dialogue && (dialogue.sealed === true || normalizeDialoguePhase(rawPhase) === 'sealed');
            if (response.dialogueMeta || dialogue) {
                const prevMeta = state.dialogueMeta || null;
                const legacy = response.dialogueMeta || {};
                setState({
                    dialogueMeta: {
                        ...legacy,
                        phase: sealedNow ? 'sealed' : normalizeDialoguePhase(rawPhase || legacy.phase || prevMeta?.phase),
                        roundCount: (dialogue && typeof dialogue.roundCount === 'number')
                            ? dialogue.roundCount
                            : (legacy.roundCount ?? prevMeta?.roundCount ?? 0),
                        maxRounds: (dialogue && typeof dialogue.maxRounds === 'number')
                            ? dialogue.maxRounds
                            : (legacy.maxRounds ?? prevMeta?.maxRounds ?? 9),
                        // ★P2B #3/#5：回包 `sealAwaitMs`（P2-甲 B-3 additive）落格，供等待态显示已等毫秒
                        sealAwaitMs: (dialogue && typeof dialogue.sealAwaitMs === 'number')
                            ? dialogue.sealAwaitMs
                            : (sealedNow ? null : (prevMeta?.sealAwaitMs ?? null))
                    }
                });
                // ★★DLGLOCK L-4：会话态一成真就刷 HUD ⇒ 时间轴三按钮禁用在**当拍**生效
                //   （否则只能等 30s 定时刷新，期间玩家仍可点 +1辰/相邻场景）。
                refreshHUD();
            }

            // ★P2B 出口①：回包即事实 ⇒ 封珠候选轮的等待结束（phase 已被上面归一写入；
            //   已封则随后走 _afterSeal 落封珠墓碑，这里只清计时/轮询，不覆盖 phase）。
            leaveSealingWait();

            // P2-CB: 缓存末轮去向/独白，封珠时回传后端
            // ★F-2'：这两格必须在 _afterSeal 之前写——自动封珠时它到 _afterSeal **尾部**才清，
            //   且同行判定读的就是这两格（Q2 甲：保留到同行弹层判定完成）。
            setState({
                pendingDestination: response.pendingDestination || null,
                monologues: Array.isArray(response.monologues) ? response.monologues : []
            });
            // ★★V-25 W-2（TD-20261214-V25-INVITEFIX）：**当拍刷新 HUD** ——
            //   她本轮邀你（回包 `pendingDestination.characterId` 非空）⇒「邀她同行」立即隐藏（她的邀请优先）。
            //   上面 `refreshHUD()` 在 `setState(pendingDestination)` 之前跑 ⇒ 不能靠它；这里补一拍（轻量、不查库）。
            refreshHUD();

            // ★F-2'/F-3'：九息封顶：后端已在本轮回包里自动封珠（sealed=true / phase=closed）
            //   ⇒ 前端退出会话态，并走**同一个封珠出口** _afterSeal('auto')（舞台刷新 + 同行入口 + 触动轮询）。
            //   原实现把这段动作挂在"手动封珠成功"的 try 尾 ⇒ 自动封珠路永不走（F-4）。
            if (sealedNow) {
                // ★TD-20261225-AUTOSEAL-READ-GATE：自动封顶也沿用“读完再离场”。
                //   判据是本轮回包确有正文，不是 queue.length（单条 instant 的 queue 本来就是空）。
                const autoSealItems = extractDialogueItems(response);
                if (!autoSealItems.length) {
                    await _afterSeal('auto');
                } else {
                    // 只快照本轮 auto 条目引用；退场时按引用定点移除，别动等待期并入的其它条目。
                    const autoSealQueueSnapshot = Array.isArray(state.dialogueQueue)
                        ? state.dialogueQueue.slice()
                        : [];
                    // 逐字未完时只隐藏遮罩，continue 交还 typewriter 自恢复，不提前亮；
                    // instant/已显影完才一并恢复继续指示（typewriter 不写 pointerEvents）。
                    // 不传 controls、不碰 _dialogueLoading：isGenerating 与原 finally 的防重入保持原样。
                    const autoSealLoadingLayer = {
                        loadingEl: document.getElementById('dialogue-loading')
                    };
                    if (!state.typewriterActive) {
                        autoSealLoadingLayer.continueEl = document.querySelector('#dialogue-layer .continue-indicator');
                    }
                    setLayerLoading(autoSealLoadingLayer, false);
                    let autoSealReadOutcome = null;
                    try {
                        autoSealReadOutcome = await waitManualSealRoundRead();
                    } catch (e) {
                        // 后端已封珠：等待器异常不得把统一出口拖死。
                        console.warn('[DialogueService] 自动封珠阅读等待异常（不阻断封珠）:', e && e.message);
                    }
                    // 等待器的非 point 清理只认手动标记；auto 残余在这里按快照补清，且不打手动标记。
                    if (!autoSealReadOutcome || autoSealReadOutcome.reason !== 'point') {
                        const autoSealQueueItems = new Set(autoSealQueueSnapshot);
                        const queue = Array.isArray(state.dialogueQueue) ? state.dialogueQueue : [];
                        setState({ dialogueQueue: queue.filter((item) => !autoSealQueueItems.has(item)) });
                    }
                    await _afterSeal('auto');
                }
            }
        } else {
            // 无回包（极少见）：封珠候选轮不得停在 sealing（否则四类操作永久禁用）
            writeDialogueChainTrace(resolveDialogueChainTrace(scriptwriterRequest, 'unknown', null));
            leaveSealingWait();
        }

        return response;
    } catch (error) {
        // ★P2B 进入路③（生成侧）：后端 sealing 标记挡下开对话 ⇒ 409 `seal_pending`。
        //   **不是失败**：进入「封珠中」等待态并轮询直到标记清除；不弹「封珠失败」。
        if (error && error.code === 'seal_pending') {
            writeDialogueChainTrace(resolveDialogueChainTrace(scriptwriterRequest, 'unknown', null));
            enterSealingWait({
                startedAt: (error.sealing && error.sealing.startedAt) || null,
                beadEntryId: (error.sealing && error.sealing.beadEntryId) || null,
                poll: true,
                source: 'seal_pending'
            });
            showSealingToast('封珠中，请稍候', 'info');
            return null;
        }
        // 真失败（网络/5xx）：解锁回原态，保留可重试入口
        writeDialogueChainTrace(resolveDialogueChainTrace(scriptwriterRequest, 'error', null));
        leaveSealingWait();
        console.error('[DialogueService] 生成对话失败:', error);
        return null;
    } finally {
        isGenerating = false;
        setDialogueLoading(false);
    }
}

function isValidApiKey(key) {
    return key && typeof key === 'string' && key.trim() !== '' && key !== '***';
}

function buildAISettings() {
    const presets = state.aiPresets || [];
    const config = state.aiSettings || {};

    // ★AICFG-UX B0（TD-20261222-AICFG-UX · 雷定音「单一真源」）：
    //   主对话链不再以 localStorage `ai_selected_preset` 为先——那条路会与 resolver 的
    //   isDefault 预设优先口径分叉（主窗口下拉切 isDefault 后对话仍可能走旧 selected）。
    //   此处逐级镜像 aiConfigResolver ②a/②b/②c：
    //     isDefault 且有 key ＞ 非内置且有 key ＞ 任意有 key。
    const hasKey = (p) => !!(p && isValidApiKey(p.apiKey));
    const preset = presets.find((p) => p && p.isDefault && hasKey(p))
        || presets.find((p) => p && !p.isBuiltin && hasKey(p))
        || presets.find((p) => hasKey(p));

    // 第二级：预设都没命中时，才回落到顶层配置（resolver 新序 ③）。
    if (preset) {
        return {
            apiKey: preset.apiKey,
            apiUrl: preset.apiUrl,
            model: preset.modelName || preset.model,
            parameters: {
                temperature: preset.temperature,
                maxTokens: preset.maxTokens,
                topP: preset.topP,
                presencePenalty: preset.presencePenalty
            },
            // resolver：context 顶层优先、预设 config 兜底；与后台链同口径。
                context: config.context || preset.config?.context || { rawDialogue: { enabled: true, rounds: 36 }, tokenBudget: 450000 },
            chainOfThought: preset.config?.chainOfThought || null
        };
    }

    if (isValidApiKey(config.apiKey)) {
        return {
            apiKey: config.apiKey,
            apiUrl: config.apiUrl,
            model: config.model || config.customModel,
            parameters: config.parameters || {},
            memory: config.memory || {},
            context: config.context || { rawDialogue: { enabled: true, rounds: 36 }, tokenBudget: 450000 },
            chainOfThought: config.chainOfThought || null
        };
    }

    // 没有有效配置时不传 aiSettings，让后端读取数据库配置
    return undefined;
}

/**
 * 从后端响应中解包对话条目数组
 * 原因：/api/dialogue 返回结构可能是 response.data 或 response.data.data，
 * 且当后端一次返回多条对话时 data 为数组，需要统一解包后再处理。
 */
function extractDialogueItems(response) {
    if (!response) return [];

    // P1: 直接传入数组也支持（兼容 mock 与不同后端封装）
    if (Array.isArray(response)) return response;

    let data = response.data;
    if (data && !Array.isArray(data) && Array.isArray(data.data)) {
        data = data.data;
    }

    if (Array.isArray(data)) return data;
    if (data && typeof data === 'object') return [data];

    return [];
}

/**
 * 把单条对话渲染到 UI
 *
 * @param {object} item - 单条对话数据
 * @param {object} sourceResponse - 原始响应（用于刷新 HUD）
 * @param {number} segmentIndex - 在 VRC dialogue_meta.segments 中的索引，用于 P1 群像锚定校准发言人
 * @param {object} [opts] - ★C1.6 展示选项（**默认全关 = 改前逐字同行为**）
 * @param {boolean} [opts.silentVoice=false] - 本函数**不派** `dialogue:voice`（配音由调用方自己负责）
 * @param {string} [opts.utteranceId=''] - 派配音时带上的回执凭据（`voice-service` 原样回传）
 * @param {string} [opts.speedKey=''] - 显影档位覆盖（空 = 照玩家设置 `state.typewriterSpeed`）
 *
 * 【为什么需要第 4 参（C1.6 前置② · ★P5 之后**没有生产调用方**了，但契约留着）】
 *   `silentVoice:true` = 本函数**只显示、不派** `dialogue:voice`（声音由调用方自己负责）。
 *   ★改前的调用方是移动辰珠（它当时有一条自己的配音串行链，一息 N 段自动连播）。
 *   ★P5 把那条链删了，移动侧改为**不传**本参 ⇒ 与其说是"没人用"，不如说**它现在正是"默认值"
 *     在起作用**：本函数派、一次一条、翻页才出下一声。
 *   ★保留这个开关的两个理由（不是"以后可能用得上"的空话）：
 *     ① 它是**显示与发声分离**的接口契约：将来"只显示不出声"的形态（静读/回看/战斗珠的过场）
 *       要的是同一个口，而不是在调用方再写一套显示；
 *     ② 反事实锚需要一个**能被装回去**的开关（`tests/movement-voice-perflip-anchors.test.js` V6：
 *       把 `silentVoice:true` 装回去 ⇒ "一次翻页只派一次"必红）——没有这个开关，那条反事实
 *       只能改测试自己的桩，等于自证。
 *   ★判据只有 opts 一格：不读 `state.layerMode`（那是第二份"谁在说话"的判据，必然漂移）。
 *   `utteranceId` 原样透传：给"调用方自己派、但要能认回执"的将来留一条口（现在无人传）。
 *
 * 【为什么 speedKey 也走 opts（C1.6 前置④）】移动模式有"长段降档"（`movementTypewriterSpeedKey`：
 *   220 字照 slow 档要 17.6s ⇒ 按字数封顶到 medium/fast）。那是**移动的判据**（表与档位都在
 *   movement-layer），本函数不该知道；但显影入口在本函数 ⇒ 由调用方把结论递进来，
 *   判据仍只有一份（★不在这里再写一遍"多长算长"）。空值 = 旧行为。
 */
export function displayDialogueItem(item, sourceResponse = null, segmentIndex = -1, opts = {}) {
    const silentVoice = opts.silentVoice === true;
    const speedKey = typeof opts.speedKey === 'string' && opts.speedKey ? opts.speedKey : state.typewriterSpeed;
    const speakerEl = document.querySelector('.speaker-name');
    const emotionEl = document.getElementById('dialogue-emotion');
    const textEl = document.getElementById('dialogue-text');
    const avatarEl = document.getElementById('speaker-avatar-img');
    const dots = document.querySelectorAll('#dialogue-layer .resonance-dot');

    // P1 群像锚定：优先用 VRC segment 校准发言人；无法校准时 fallback 到 item 自带字段
    const vrcSpeaker = segmentIndex >= 0 ? getVRCSegmentSpeaker(segmentIndex) : null;
    const isNarration = vrcSpeaker?.speakerName === '旁白'
        || vrcSpeaker?.speakerId == null && item?.type === '旁白';
    let speaker = isNarration
        ? '旁白'
        : (vrcSpeaker?.speakerName
            || item?.speaker
            || item?.characterName
            || item?.type
            || '角色');
    // 旁白段不聚焦任何角色，也不回落到 item.characterId
    let focusCharacterId = isNarration ? null : (vrcSpeaker?.speakerId || item?.characterId || null);

    // P1-F05 兜底：如果 VRC segment 发言人和 item 自带的不一致，优先相信 VRC（后端 VRC 从 parsedResponse 直接映射）
    if (vrcSpeaker && vrcSpeaker.speakerName && vrcSpeaker.speakerName !== item?.type) {
        console.log('[DialogueService] VRC segment 校准发言人:', item?.type, '->', vrcSpeaker.speakerName);
    }

    const rawText = item?.content || item?.text || item?.dialogue || '';
    const text = isNarration ? normalizeNarrationText(rawText) : rawText;
    // 旁白段情绪统一为“叙述”，避免显示某个角色的情绪
    // DESIGN-20260922-TOUCHMOOD 批1：改用情绪「唯一出处」（原内联三级回退已迁入 emotion-source.js·值零变化）
    const emotion = resolveVisibleEmotion(item, isNarration);

    // 先用 characterId 找角色，找不到再按名字找
    let char = focusCharacterId
        ? state.characters.find(c => (c._id || c.id || c.characterId) === focusCharacterId)
        : null;
    if (!char && !isNarration) {
        char = state.characters.find(c => c.name === speaker);
    }

    const avatar = isNarration
        ? PLACEHOLDER_AVATAR
        : (item?.avatar || item?.cgUrl ||
            getEmotionCGUrl(char?.id || char?._id || focusCharacterId, emotion) ||
            char?.avatar || PLACEHOLDER_AVATAR);
    const resonance = item?.resonance ?? 2;

    if (speakerEl) speakerEl.textContent = speaker;
    if (emotionEl) emotionEl.textContent = '情绪：' + emotion;

    // P1: 使用逐字显影渲染对话文本；瞬间档位直接全量渲染
    if (textEl) {
        // 重置跳过标志，避免上一条的跳过影响本条
        setState({ typewriterSkip: false });
        // ★C1.6：档位由调用方经 opts.speedKey 递进来（移动的"长段降档"）；空 ⇒ 照玩家设置（旧行为）
        typewriteText(textEl, text, speedKey);
    }

    // AIVOICE · 段播放挂钩：渲染后派发配音事件（voice-service 消费·解耦）
    // 旁白段文本已净化（normalizeNarrationText·Y7）；emotion 为 display 串（H2·后端映射 MiMo 标签）
    //
    // ★C1.6 前置②：`silentVoice` ⇒ **本函数不派**（声音由调用方自己负责）。
    //   ★P5 之后没有生产调用方传它（移动侧改成不传 = 走默认派发），契约与理由见函数头注。
    //   判据只有 opts 一格：不读 `state.layerMode`（那是第二份"谁在说话"的判据，必然漂移）。
    //   `utteranceId` 原样透传：给"调用方自己派、但要能认回执"的将来留一条口（现在无人传）。
    //
    // ★★P5 主判据就在下面这一行：**一条正文 ⇔ 一次 `dialogue:voice`**
    //   `advanceDialogue` 一次只 `shift` 一条 ⇒ 玩家翻一页，这里才响一声（雷：「理论上要翻页
    //   才会播放下一条语音」）。别把它挪进循环、也别在调用方再补派一次（那正是已删的串行链）。
    if (typeof document !== 'undefined' && !silentVoice) {
        document.dispatchEvent(new CustomEvent('dialogue:voice', {
            detail: {
                speakerId: isNarration ? null : (focusCharacterId || (char && (char.id || char._id))),
                speakerName: speaker,
                text,
                emotion,
                segmentIndex,
                isNarration,
                // ★C1.6：回执凭据（`voice-service` 原样回传；空串 = 改前行为）
                utteranceId: typeof opts.utteranceId === 'string' ? opts.utteranceId : ''
            }
        }));
    }

    if (avatarEl) {
        avatarEl.src = avatar;
        avatarEl.alt = speaker;
    }

    dots.forEach((dot, i) => {
        dot.classList.toggle('active', i < resonance);
    });

    // 聚焦当前说话者：旁白段清空焦点
    if (isNarration) {
        updateStageFocus(null);
    } else if (focusCharacterId || char) {
        updateStageFocus(speaker, focusCharacterId || char?.id || char?._id);
    } else {
        updateStageFocus(speaker);
    }

    // 若后端返回了 worldState，刷新 HUD
    const worldState = sourceResponse?.worldState || sourceResponse?.data?.worldState || item?.worldState;
    if (worldState && typeof window.__mainWindowState !== 'undefined') {
        const oldHex = window.__mainWindowState.save.data.worldState?.celestial?.composite?.hexagram;
        const newHex = worldState?.celestial?.composite?.hexagram;
        window.__mainWindowState.save.data.worldState = worldState;
        import('./hud.js?v=91').then(m => m.updateHUD());
        // P1-2: 卦象变化时触发角色头顶卦象角标闪烁
        if (newHex && newHex !== oldHex) {
            triggerYaoChangeBlink();
        }
    }
}

function getDialogueHistoryKey(saveId) {
    return `dhjq_dialogue_history_${saveId}`;
}

export function saveDialogueHistory() {
    if (!state.saveId || !Array.isArray(state.dialogueHistory)) return;
    try {
        localStorage.setItem(
            getDialogueHistoryKey(state.saveId),
            JSON.stringify(state.dialogueHistory.slice(-100))
        );
    } catch (e) {
        console.warn('[DialogueService] 保存对话历史到本地失败:', e.message);
    }
}

export function loadDialogueHistory(saveId) {
    if (!saveId) return [];
    try {
        const raw = localStorage.getItem(getDialogueHistoryKey(saveId));
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) return parsed;
        }
    } catch (e) {
        console.warn('[DialogueService] 从本地读取对话历史失败:', e.message);
    }
    return [];
}

/**
 * P1: 把后端 /api/dialogue/history 返回的"回合"数据展开为前端"条"格式。
 * 后端保存的是一次 AI 响应对应的完整回合；前端历史按 user/assistant 单条展示。
 */
function backendHistoryToFrontend(backendHistory) {
    const result = [];
    if (!Array.isArray(backendHistory)) return result;

    for (const round of backendHistory) {
        if (!round) continue;
        const parsedCreatedAt = round.createdAt == null || round.createdAt === '' ? NaN : Date.parse(round.createdAt);
        const hasValidCreatedAt = Number.isFinite(parsedCreatedAt);
        const createdAt = hasValidCreatedAt ? round.createdAt : null;
        // timestamp 只供合并/稳定排序；缺坏原始落库时间明确归 0，不冒充“现在”。
        const baseTime = hasValidCreatedAt ? parsedCreatedAt : 0;
        const gameTime = round.gameTime || null;
        const worldState = gameTime ? { gameTime } : null;
        const roundId = round._id || null;
        const clientMessageId = round.clientMessageId || null;

        // user 消息
        if (round.userMessage) {
            result.push({
                role: 'user',
                speaker: '你',
                text: round.userMessage,
                createdAt,
                timestamp: baseTime,
                offline: false,
                source: 'backend',
                worldState,
                _id: roundId,
                clientMessageId
            });
        }

        // assistant 消息（一个回合可能包含多句）
        // BUG-2026-0721: 同一 round 内多句 assistant 共用 clientMessageId 会导致去重折叠，
        // 因此为每句生成带序号的 clientMessageId；timestamp 做微偏移保证排序稳定。
        const responses = Array.isArray(round.aiResponse) ? round.aiResponse : [];
        responses.forEach((item, idx) => {
            if (!item || !item.content) return;
            result.push({
                role: 'assistant',
                speaker: item.type || '角色',
                characterId: item.characterId || round.characterId || null,
                text: item.content,
                createdAt,
                timestamp: baseTime + idx,
                offline: false,
                source: 'backend',
                worldState,
                _id: roundId,
                clientMessageId: clientMessageId
                    ? `${clientMessageId}_assistant_${idx}`
                    : null
            });
        });
    }
    return result;
}

/**
 * P1: 从后端拉取指定范围历史并转换为前端格式。
 * 不合并本地缓存；供初始化/懒加载/日期筛选单独使用。
 * 返回 { items: 展开后的前端条目[], roundsCount: 后端回合数 }。
 */
export async function fetchBackendHistory(saveId, gameId, { limit = 50, offset = 0, date } = {}) {
    if (!saveId) return { items: [], roundsCount: 0 };
    const res = await dialogueApi.getHistory(saveId, { gameId, limit, offset, date });
    const backendList = res?.data || res || [];
    const rounds = Array.isArray(backendList) ? backendList : [];
    return {
        items: backendHistoryToFrontend(rounds),
        roundsCount: rounds.length
    };
}

// ══════════════════════════════════════════════════════════════════════
// ★★V-22f S-3（`TD-20261214-V22F-SYNC` §一）：历史「未同步」三态化的判据基座
//   · pending（发送中·中性）：请求在途（`state._dialogueLoading`）或"刚发"窗口内，且后端 cids 没命中；
//   · syncedNotLoaded（已落库未载入·不标）：cid 命中 `/active` 的 recentClientMessageIds；
//   · offline（未同步·警示）：既不命中又超出在途窗口 ⇒ 才敢怀疑真丢。
// 窗口口径：在途时放宽（慢模型 + 后台 saveDialogue 可能拖很久）；无在途只认"刚发"
//   （AI 回包 → 落库 → 一次合并之间的窗口）。超窗后本地-only 条目才会落「未同步」。
// ══════════════════════════════════════════════════════════════════════
const V22F_PENDING_GRACE_LOADING_MS = 10 * 60 * 1000;
const V22F_PENDING_GRACE_IDLE_MS = 2 * 60 * 1000;

/** 本地 assistant 条目的 cid 是 `${userCid}_assistant_${idx}`；`/active` 的 cids 存 user 级 cid。 */
function stripAssistantClientMessageId(clientMessageId) {
    return String(clientMessageId || '').replace(/_assistant_\d+$/, '');
}

/**
 * ★V-22f S-1 前端读口：`GET /api/dialogue/active` 的 additive `recentClientMessageIds`。
 * **fail-open**（与 /active 逃生读口同纪律）：任何异常/形状不符 ⇒ `[]`，绝不让历史合并因它失败。
 *
 * @param {string} saveId
 * @param {string} [gameId]
 * @returns {Promise<string[]>}
 */
async function readBackendRecentClientMessageIds(saveId, gameId) {
    try {
        const res = await dialogueApi.active(saveId, { gameId: gameId || state.gameId });
        const data = (res && res.data) || res || {};
        const list = Array.isArray(data.recentClientMessageIds) ? data.recentClientMessageIds : [];
        return list.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean);
    } catch (e) {
        console.warn('[DialogueService] 读 recentClientMessageIds 失败（fail-open 按空）:', e && e.message);
        return [];
    }
}

/**
 * P1: 合并后端历史与本地缓存。
 * - 服务端数据优先，避免本地覆盖后端。
 * - 本地-only 记录保留并标记 offline: true。
 * - 返回按时间升序排列（与现有本地历史顺序一致）。
 *
 * ★★V-22f S-3（`TD-20261214-V22F-SYNC` §一 · 三态化）：本地-only 条目**不再一律** `offline:true`，
 *   而是按③态判定（`/active` 的 additive `recentClientMessageIds` 提供第二证据源）：
 *   ② `syncedNotLoaded`（已落库未载入）：cid 命中后端最近 cids ⇒ 后端已有、只是 /history 首屏
 *      （limit:50, offset:0）没取到 ⇒ **不标"未同步"**（本来就是正常的）；
 *   ① `pending`（发送中）：本地条目"刚发"（在途窗口内）且 cids 没命中 ⇒ 在途，中性徽标；
 *   ③ `offline`（未同步）：既不命中 cids 又超出在途窗口 ⇒ 才可能是真丢。
 * ★只改展示判定：不动落库时序、不清本地历史、不动 100 条 trim。
 */
export async function fetchAndMergeDialogueHistory(saveId, gameId) {
    if (!saveId) return [];
    // ★V-22f S-3②：先取后端"最近已落库 cid"（additive 读口；失败 fail-open 按空 = 旧行为）
    const recentClientMessageIds = await readBackendRecentClientMessageIds(saveId, gameId);
    const recentClientMessageIdSet = new Set(recentClientMessageIds);
    const { items: backendItems } = await fetchBackendHistory(saveId, gameId, { limit: 50, offset: 0 });
    const localItems = loadDialogueHistory(saveId);

    const seenKeys = new Set();
    const merged = [];

    function makeKey(item) {
        // DC-01 P2-6: 优先使用 clientMessageId 或后端 _id 精确去重
        // BUG-2026-0721: key 必须包含 role，否则同一 round 的 user 和 assistant 会被折叠成一条
        if (item.clientMessageId) return `cid:${item.role}:${item.clientMessageId}`;
        if (item._id) return `id:${item.role}:${item._id}`;
        // fallback：旧数据无精确 id 时，用 role+timestamp+text 模糊匹配
        return `legacy:${item.role}_${item.timestamp}_${(item.text || '').slice(0, 50)}`;
    }

    for (const item of backendItems) {
        const key = makeKey(item);
        if (!seenKeys.has(key)) {
            seenKeys.add(key);
            merged.push(item);
        }
    }

    // ★V-22f S-3：在途窗口——请求在途时放宽（慢模型/重试可能拖很久）；无在途只认"刚发"
    //   （AI 回包 → 后台 saveDialogue 落库 → 一次合并之间的窗口）。
    const now = Date.now();
    const pendingGraceMs = state._dialogueLoading
        ? V22F_PENDING_GRACE_LOADING_MS
        : V22F_PENDING_GRACE_IDLE_MS;

    for (const item of localItems) {
        const key = makeKey(item);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        // ② 后端已有该 cid（已落库未载入）⇒ 正常同步过，只是首屏没取到 ⇒ 不标"未同步"
        const localCid = (item && typeof item.clientMessageId === 'string')
            ? stripAssistantClientMessageId(item.clientMessageId)
            : '';
        if (localCid && recentClientMessageIdSet.has(localCid)) {
            merged.push({ ...item, offline: false, pending: false, source: 'local', syncedNotLoaded: true });
            continue;
        }
        // ① 在途（发送中）：中性徽标，不算异常（AI 还在写 / 后台 saveDialogue 未完成）
        const ts = (item && typeof item.timestamp === 'number' && item.timestamp > 0) ? item.timestamp : 0;
        if (ts && (now - ts) <= pendingGraceMs) {
            merged.push({ ...item, offline: false, pending: true, source: 'local' });
            continue;
        }
        // ③ 既不命中又非在途 ⇒ 才「未同步」（真丢嫌疑：发送后 F5/关页/后端重启/落库失败）
        merged.push({ ...item, offline: true, pending: false, source: 'local' });
    }

    merged.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    return merged;
}

/**
 * DC-01 P2-6 / TRACK-2026-0722-WATCH: 生成客户端消息唯一标识，用于前后端精确去重。
 * 优先使用 crypto.randomUUID()；降级方案增加多段随机熵，降低快速连发时的冲突概率。
 */
function generateClientMessageId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `cm_${crypto.randomUUID()}`;
    }
    const seg = () => Math.random().toString(36).slice(2, 11);
    return `cm_${Date.now()}_${seg()}_${seg()}`;
}

function appendUserMessage(message, characterId) {
    const clientMessageId = generateClientMessageId();
    state.dialogueHistory.push({
        role: 'user',
        speaker: '你',
        // MULTI-DIALOGUE-P0: 场景模式下用户消息不归属单一角色
        characterId: state.dialogueMode === 'scene' ? null : characterId,
        text: message,
        timestamp: Date.now(),
        clientMessageId
    });
    trimHistory();
    saveDialogueHistory();
    return clientMessageId;
}

// BUG-2026-0721: 为同一 round 内的每句 assistant 生成带序号的 clientMessageId，
// 使其与 backendHistoryToFrontend 的展开 key 对齐，避免刷新后本地/后端 assistant 互相重复。
function buildAssistantClientMessageId(userClientMessageId) {
    if (!userClientMessageId) return null;
    const prefix = `${userClientMessageId}_assistant_`;
    let idx = 0;
    for (const h of state.dialogueHistory) {
        if (h.role === 'assistant' && h.clientMessageId && h.clientMessageId.startsWith(prefix)) {
            const n = parseInt(h.clientMessageId.slice(prefix.length), 10);
            if (!isNaN(n) && n >= idx) idx = n + 1;
        }
    }
    return `${prefix}${idx}`;
}

function appendAssistantHistory(item, characterId, userClientMessageId = null) {
    const isNarration = item?.type === '旁白';
    const text = item?.content || item?.text || item?.dialogue || '';
    const speaker = isNarration ? '旁白' : (item?.speaker || item?.type || item?.characterName || '角色');
    const charId = isNarration ? null : (item?.characterId || item?.character_id || characterId);
    // BUG-2026-0721: assistant 的 clientMessageId 必须与后端展开时的 {cid}_assistant_{idx} 对齐
    const clientMessageId = buildAssistantClientMessageId(userClientMessageId);

    state.dialogueHistory.push({
        role: 'assistant',
        speaker,
        characterId: charId,
        text,
        emotion: item?.emotion,
        avatar: item?.avatar || item?.cgUrl || null,
        resonance: item?.resonance ?? 2,
        worldState: item?.worldState || null,
        timestamp: Date.now(),
        clientMessageId
    });
    trimHistory();
    saveDialogueHistory();
}

function trimHistory() {
    if (state.dialogueHistory.length > 100) {
        setState({ dialogueHistory: state.dialogueHistory.slice(-100) });
    }
}

/**
 * 推进对话：
 * - 用户输入：清空队列并请求 AI（用户新输入优先于缓存的多句队列）
 * - 队列非空：直接显示下一条缓存对话，不重复请求 AI
 * - 队列为空：不再主动请求 AI，等待玩家输入
 * 原因：配合 ENABLE_MULTI_DIALOGUE_QUEUE 开关与 galgame 经典推进语义，点击/空格只消费已返回队列。
 */

// AIVOICE · 构建预取配音负载（与 displayDialogueItem 同口径·轻量·供下段预取）
function buildVoicePrefetchPayload(item, segmentIndex = -1) {
    if (!item) return null;
    const vrcSpeaker = segmentIndex >= 0 ? getVRCSegmentSpeaker(segmentIndex) : null;
    const isNarration = vrcSpeaker?.speakerName === '旁白'
        || (vrcSpeaker?.speakerId == null && item?.type === '旁白');
    const speaker = isNarration ? '旁白'
        : (vrcSpeaker?.speakerName || item?.speaker || item?.characterName || item?.type || '角色');
    const rawText = item?.content || item?.text || item?.dialogue || '';
    const text = isNarration ? normalizeNarrationText(rawText) : rawText;
    // DESIGN-20260922-TOUCHMOOD 批1：改用情绪「唯一出处」（原内联三级回退已迁入 emotion-source.js·值零变化）
    const emotion = resolveVisibleEmotion(item, isNarration);
    const speakerId = isNarration ? null : (vrcSpeaker?.speakerId || item?.characterId || null);
    return { speakerId, speakerName: speaker, text, emotion };
}

function dispatchVoicePrefetch(item, segmentIndex) {
    if (typeof document === 'undefined') return;
    const payload = buildVoicePrefetchPayload(item, segmentIndex);
    if (payload && payload.text) {
        document.dispatchEvent(new CustomEvent('dialogue:voice-prefetch', { detail: payload }));
    }
}

export async function advanceDialogue(message = '') {
    // realm 正文也走本推进器：realmQueue 独立，绝不消费旧 dialogueQueue/movementQueue。
    // ★★C1.6（MASTER-20261019-MOVEFLOW-QMZ §8.5.3-③）· **从"拦死推进器"改为"按模式取队列"**
    //
    // 【删掉了什么】改前这里是一道**总闸**：
    //     if (state.layerMode === 'movement') return;
    //   它当时是"怕串台"的临时护栏（MASTER §8.3 自省：**这是"另建一套"的最后堡垒**）。
    //   ★雷的分工定音：「前端是展现的形态和体验」——移动辰珠的正文**就该**由这个推进器出，
    //   拦死它等于强迫移动自己再写一套显影/队列（= 本批要终止的那件事）。
    //
    // 【串台的真实机制（P1 普查 §9.2，不是"队列混"）】玩家聊到一半动身 ⇒ 队列里还有上一段
    //   对话的 item ⇒ 点正文/空格 → 本函数 `shift()` 取到**对白的 item** 铺进"这一程"的正文。
    //   ⇒ 正解是**队列隔离**（state.movementQueue），不是把推进器拦死。
    //
    // 【为什么是"取局部变量"而不是"改三个调用点"】`:785/:795/:807` 三处都要指向"当前模式的队列"：
    //   取一次局部 `queue` ⇒ 一处判据、三处同源；散成三处 `state.layerMode === 'movement' ? … : …`
    //   就是三份模式判据（改一处漏两处是这仓最常见的事故形态）。
    //   ★`dialogueQueue` **不被清、不被搬**：退出移动后玩家聊到一半的下一句还在（同 C1.5
    //     `layerSnapshot` 的"顶掉 + 还回"哲学；被否的备选 = 单队列 + 闸）。
    const queue = state.layerMode === 'realm'
        ? state.realmQueue
        : state.layerMode === 'movement' ? state.movementQueue : state.dialogueQueue;
    const userMessage = message.trim();

    if (userMessage) {
        if (state.layerMode === 'realm') return;
        // ★"新输入优先于缓存队列"这条语义**两种模式同一条**：清的是**当前模式**的队列
        //   （移动模式下玩家新输入同样该压过还没读完的段）。
        queue.length = 0;
        const cid = appendUserMessage(userMessage, state.currentCharacterId);
        const response = await generateDialogue(userMessage, state.currentCharacterId, cid);
        if (response) {
            state.dialogueIndex += 1;
        }
        return;
    }

    if (queue.length > 0) {
        const next = queue.shift();
        // P1 群像锚定：使用 item 绑定的 segment 索引，确保与 VRC segments 一一对应
        const nextSegmentIndex = next.__vrcSegmentIndex ?? ((state._vrcSegmentIndex ?? -1) + 1);
        setState({ _vrcSegmentIndex: nextSegmentIndex });
        // ★★P5（2026-10-20 晚 · 雷实测问题2）· **移动侧不再传 `silentVoice:true`** —— 派发权交回本函数
        //
        // 【雷的原话】「我发现**语音会自动往下播放，像是默认开启了 auto 一样**，看下是不是代码耦合了。
        //   ★**理论上要翻页才会播放下一条语音**。」
        // 【病根】不是本文件的耦合，是**移动层自己**有一条串行链（C1.5 加的）：它把"一息"的
        //   parts 排成队逐段念完 ⇒ 玩家不翻页，整息也被念完 = 雷听到的 auto。
        //   改前移动侧传 `silentVoice:true`（"显示归这里、声音归移动那条链"）正是为了让开那条链。
        // 【正解】**把派发权交回本函数**：本函数一次只为**一条**派一次 `dialogue:voice`
        //   ⇒ **一次翻页 = 一段 = 一次配音**，与对话珠**逐字同一条路**；那条串行链已整条删除
        //   （`movement-layer.js` 的 P5 墓碑段）。
        // 【为什么不是在移动侧"给链加个闸"】加闸 = 两条派发路继续并存，"哪条在响"随翻页/收层/
        //   审计各自漂移（判例：单一出处）。★这是**减法**：删一套派发，不是给两套加互斥。
        //
        // ★`speedKey` 一格**必须留着**：它是移动的"长段降档"判据（`movementTypewriterSpeedKey`），
        //   而显影入口在本函数 ⇒ 只能由调用方把结论递进来。判据仍只有一份（★不在这里再写
        //   "多长算长"）。删了它，220 字的长段会照 slow 档显影 17s（V3 锚钉住这一格）。
        // ★对话的条目没有 `__typewriterSpeed` ⇒ 空串 ⇒ 照玩家设置（旧行为逐字不变）。
        const displayOpts = { speedKey: next.__typewriterSpeed || '', silentVoice: false };
        displayDialogueItem(next, null, nextSegmentIndex, displayOpts);
        // MULTI-DIALOGUE-P0: 使用每一段自带的 characterId；场景模式下可能为 null
        // ★★P3-5（2026-10-20 · P3 推翻清单"移动段进历史是真污染"）：**移动段不写对话历史**。
        //   改前这里无条件 `appendAssistantHistory` ⇒ ①历史面板混入行程正文；②100 条上限
        //   会挤掉真对白；③继承上一轮 user cid 生成 `_assistant_N`，刷新后与后端展开条目不互
        //   去重；④出层后"重读"能把行程当对白重放（P3 判真污染，不是待定音）。
        //   ★裁定：**不写**，也**不另开** `state.movementHistory`——
        //     · 这一程的正文后端珠子里已有（`movementMeta.segments[]`），「经历」/地图/观测台
        //       是它唯一的回看处；前端再存一份就是第二个权威（判例㉑ 单一出处）。
        //     · `state.dialogueHistory` 还会作为 `history` 随对话请求上行（`generateDialogue`），
        //       写进来就是把行程喂给下一轮对白的上下文。
        //   ★历史面板的表现：移动模式下只显示对话条目（本函数不再喂它）；行程回看走「经历」。
        //   ★锚 F5（`tests/movement-p3-fix-anchors.test.js`）：移动推进 N 段 ⇒
        //     `state.dialogueHistory` 长度不变、`appendAssistantHistory` 一次都没调。
        // ★★V-22b Q-4（TD-20261214-V22B-QUEUE §一）：**收束轮条目不再写本地对话历史**。
        //   病：V-22 已把同一段收束话写进后端历史（clientMessageId=`manual_seal_<requestId>`）；
        //   现在收束 items 走**普通轮队列**被本函数消费 ⇒ 会再 `appendAssistantHistory` 写一份，
        //   而 `fetchAndMergeDialogueHistory` 按 clientMessageId 去重、两者 key 不同 ⇒ 历史面板出现
        //   `offline:true` 重复条（P1 §5-2 情形4）。判据只有一格 `__sealRound`（`renderManualSealRound` 打）。
        //   ★为什么放**内层**而不是合并进外层条件：外层那行 `if (state.layerMode !== 'movement') {`
        //     是 `tests/movement-p3-fix-anchors.test.js` F5c 反事实的桩点（"把历史闸拆成恒真 ⇒ 必红"），
        //     改它就要动 movement 锚口径；本批只取最小改，锚面零变化。
        if (state.layerMode === 'dialogue') {
            if (!next.__sealRound) {
                // BUG-2026-0720: 从当前对话回合的最后一条玩家消息继承 clientMessageId，避免刷新后 assistant 条目被误判为未同步
                const lastUserMessage = [...state.dialogueHistory].reverse().find(h => h.role === 'user');
                const cid = lastUserMessage?.clientMessageId || null;
                appendAssistantHistory(next, next?.characterId || state.currentCharacterId, cid);
            }
        }
        // AIVOICE · 预取下下段配音（减少切换滞后）
        const nextAfter = queue[0];
        if (nextAfter) {
            dispatchVoicePrefetch(nextAfter, nextAfter.__vrcSegmentIndex ?? -1);
        }
        state.dialogueIndex += 1;
        return;
    }

    // 队列为空且无用户输入时，不再主动请求 AI
    // galgame 经典逻辑：点击/空格只消费已返回的多句队列，请求 AI 只能通过输入+发送/Enter
    console.log('[DialogueService] 队列为空，等待玩家输入');
}

/**
 * 更新对话框显示
 * 默认只取第一条（兼容原行为）；开启 ENABLE_MULTI_DIALOGUE_QUEUE 后，会把剩余条目写入队列。
 * 原因：解决 updateDialogueUI 只取对话数组第一条的问题，同时用开关控制，避免默认行为突变。
 */
export function updateDialogueUI(response) {
    // ★★V-24 P2 W-5：新回包到达 ⇒ 先清掉上一轮的类别提示（P1 §6.2 挂钩②）。
    //   ★为什么在这里、不在 advanceDialogue：见文件头 import 处注释（那两处被 new Function 真跑）。
    hideCategoryHints();
    const items = extractDialogueItems(response);
    if (items.length === 0) return;

    // P1 群像锚定：为每条 item 绑定对应的 VRC segment 索引，保证队列推进时不偏移
    const segments = state._vrcCurrent?.dialogue_meta?.segments || [];
    items.forEach((item, idx) => {
        item.__vrcSegmentIndex = idx < segments.length ? idx : -1;
    });

    if (ENABLE_MULTI_DIALOGUE_QUEUE && items.length > 1) {
        setState({ dialogueQueue: items.slice(1) });
    } else {
        setState({ dialogueQueue: [] });
    }

    // P1 群像锚定：第一段对应 VRC segment 索引 0
    setState({ _vrcSegmentIndex: items[0].__vrcSegmentIndex });
    displayDialogueItem(items[0], response, items[0].__vrcSegmentIndex);
    // MULTI-DIALOGUE-P0: 优先使用该段自身的 characterId；旁白段不归属任何角色
    // BUG-2026-0720: 从当前对话回合的最后一条玩家消息继承 clientMessageId，避免刷新后 assistant 条目被误判为未同步
    const lastUserMessage = [...state.dialogueHistory].reverse().find(h => h.role === 'user');
    const cid = lastUserMessage?.clientMessageId || null;
    appendAssistantHistory(items[0], items[0]?.characterId || state.currentCharacterId, cid);
    // AIVOICE · 预取下一段配音（多段时减少切换滞后）
    if (items.length > 1) {
        dispatchVoicePrefetch(items[1], items[1].__vrcSegmentIndex ?? 1);
    }
}

/**
 * ★层加载态（公用）—— 2026-10-19 乙-3：从私有 `setDialogueLoading` 抽出
 *
 * 【为什么抽】移动辰珠的展开态层也要"AI 正在写"的等待反馈，而原实现把对话层的 4 个 id
 *   写死在函数里 ⇒ 移动层只能**重写一份**（首版就是这么退步的，还带了个累积 `...` 的 bug）。
 *   这里只认"调用方递进来的元素"，不认任何 id ⇒ 哪一层都能用，且**只有一份实现**。
 *
 * 【本函数不做什么（边界）】不新建、不 append 任何节点 —— 这正是旧实现那个 bug 的根：
 *   旧代码 `label.textContent = text` 会先抹掉标记里的 `<span class="loading-dots">`，
 *   再用 `createElement` 造一个 `<span>` 补上 ⇒ **每调用一次就多一层 `...`**（反复推进累积多个）。
 *   现在文字只写进调用方指定的 `labelEl`（移动层是 `.movement-loading-label`），呼吸点留在 HTML 里不动。
 *
 * @param {{loadingEl?:HTMLElement|null, labelEl?:HTMLElement|null, labelText?:string,
 *          continueEl?:HTMLElement|null, controls?:HTMLElement[]}} layer
 *        loadingEl = 整块遮罩；labelEl = 只承载"正在写"文字的那个元素；
 *        continueEl = 要跟着隐/亮的那枚「▼ 点击继续」；controls = 请求期间要 disable 的控件
 * @param {boolean} isLoading
 */
export function setLayerLoading(layer, isLoading) {
    const l = layer || {};
    const on = !!isLoading;

    if (l.loadingEl) l.loadingEl.classList.toggle('hidden', !on);

    if (l.labelEl && typeof l.labelText === 'string' && l.labelText) {
        l.labelEl.textContent = l.labelText;
    }

    if (l.continueEl) {
        l.continueEl.style.opacity = on ? '0' : '';
        l.continueEl.style.pointerEvents = on ? 'none' : '';
    }

    (Array.isArray(l.controls) ? l.controls : []).forEach((el) => {
        // ★P2B：请求在途（on）与封珠等待（sealing）任一成立即禁用；
        //   否则 30s HUD 刷新/loading 收尾会把 sealing 期间刚禁掉的输入框重新放行。
        if (el) el.disabled = on || isSealingLocked();
    });
}

/**
 * 对话区加载态（= `setLayerLoading` 的对话层接线；行为与抽公用前逐项相同）
 * 原因：AI 响应耗时 30-60s，前端需要给用户明确的等待反馈，并防止重复提交。
 * ★对话层的"正在思考…"是 HTML 里的静态文案 ⇒ 不传 labelEl/labelText（文字不动，呼吸点照旧）。
 */
function setDialogueLoading(isLoading) {
    // ★P2B：把"请求在途"落一格 state，供 hud.js 的禁用清单做组合
    //   （sealing 解除时不得把 loading 中的禁用一起解掉）。
    setState({ _dialogueLoading: !!isLoading });
    setLayerLoading({
        loadingEl: document.getElementById('dialogue-loading'),
        continueEl: document.querySelector('#dialogue-layer .continue-indicator'),
        controls: [
            document.getElementById('dialogue-input'),
            document.getElementById('dialogue-send')
        ]
    }, isLoading);
}

/**
 * ★★MANUALCLOSE（TD-20261214-MANUALCLOSE · 令 §一 W-1/W-2）：手动收束轮的**同链上下文**。
 *
 * 为什么要有：`/close` 的收束轮走后端同一条 `generateResponse` 链（剧本师/标准），它需要知道
 * 「这次是场景群像还是单角色、对象是谁、剧本师开关怎么算」——这三样与 `/api/dialogue` 的算法**同源**
 * （见 `generateDialogue` 里的同一纯函数），不在这里另造判据。
 * 缺省/异常 ⇒ `{ mode: 'scene', characterId: null, useScriptwriterMode: false }`（后端 scene 派生在场）。
 * @returns {{mode:string, characterId:string|null, useScriptwriterMode:boolean}}
 */
function buildManualSealRoundContext() {
    const isScene = state.dialogueMode === 'scene';
    const participantCount = Array.isArray(state.currentParticipants) ? state.currentParticipants.length : 0;
    const scriptwriterRequest = resolveScriptwriterRequest({
        selectedMode: state.uiSettings?.scriptwriterMode,
        mode: state.dialogueMode,
        participantCount,
        settingStatus: state.scriptwriterModeStatus
    });
    const context = {
        mode: isScene ? 'scene' : 'single',
        characterId: isScene ? null : (state.currentCharacterId || null),
        useScriptwriterMode: scriptwriterRequest.useScriptwriterMode
    };
    // 非枚举回调不会进入 JSON；既有关闭链源码抽取锚可继续注入无回调的窄桩。
    Object.defineProperty(context, 'recordDialogueChainTrace', {
        enumerable: false,
        value: (status, receipt = null) => writeDialogueChainTrace(
            resolveDialogueChainTrace(scriptwriterRequest, status, receipt)
        )
    });
    context.recordDialogueChainTrace('pending');
    return context;
}

/**
 * ★★MANUALCLOSE T-6（令 §二之补2）：手动封珠的**幂等请求 id**（每次点「结束」生成一次）。
 * 用途：本次 `/close` 内后端 3 次尝试共用同一 id；客户端重发/重放同 id ⇒ 后端按 `done` 短路
 * （不跑收束、不二次封珠、不二次推辰）。生成失败降级为时间戳+随机串（不阻塞封珠）。
 * @returns {string}
 */
export function newManualSealRequestId() {
    try {
        if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') {
            return `ms-${crypto.randomUUID()}`;
        }
    } catch (_) { /* 降级 */ }
    return `ms-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * ★★V-22b Q-5（TD-20261214-V22B-QUEUE §一 · 定音门②已裁）：阅读等待期把 `sealing.reading` 翻面。
 *
 * 【为什么不新增 phase】定音门②的裁决是"**保持 `sealing`**"——后端此刻确实已封珠，前端只是还没收口；
 *   新增 phase 会牵动 `state.js`/`hud.js`/`dialogseal-p2b-fe` 三处锚（越出本令边界）。
 *   ⇒ 只往既有的 `dialogueMeta.sealing` 里加一格 `reading`（纯展示用；**不参与** `isSealingLocked` 判据）。
 * 【谁读】`hud.js formatSealingWaitText`：`reading===true` ⇒「她的话还没说完（读完后封珠）」。
 *
 * @param {boolean} reading
 */
function markManualSealReading(reading) {
    const meta = state.dialogueMeta;
    if (!meta || meta.phase !== 'sealing') return;
    const sealing = meta.sealing || {};
    const next = !!reading;
    if ((sealing.reading === true) === next) return;   // 值没变 ⇒ 不白刷 HUD
    setState({ dialogueMeta: { ...meta, sealing: { ...sealing, reading: next } } });
    refreshHUD();
}

/**
 * ★★V-22b Q-6（定音门①）：到点/页面退场时把**剩余**收束条目标"已读"并移出普通轮队列。
 *
 * 【为什么必须移出】`_afterSeal` 不清 `state.dialogueQueue`（P1 §1-4 一手：它只清计时/phase/意向）
 *   ⇒ 若把没读的条目留在队列里，**封珠之后**玩家再点正文就会被 `advanceDialogue` 翻出来
 *   = 封珠后播旧话（C-4 "正文在封珠前上屏"的口径被绕过）。故"标已读"= 标记 + 出队，同一步。
 *
 * @returns {number} 被标已读的条数
 */
function markManualSealRoundRemainingRead() {
    const queue = Array.isArray(state.dialogueQueue) ? state.dialogueQueue : [];
    const rest = queue.filter((item) => item && item.__sealRound === true);
    if (!rest.length) return 0;
    rest.forEach((item) => { item.__sealRoundRead = true; });
    setState({ dialogueQueue: queue.filter((item) => !(item && item.__sealRound === true)) });
    console.info(`[DialogueService] 收束正文阅读结束（超时/退场）：剩余 ${rest.length} 条已标已读并移出队列`);
    return rest.length;
}

/**
 * ★★V-22b Q-2/Q-6：等"这一轮收束正文**读完**"（`_afterSeal` 之前 await 的唯一等待口）。
 *
 * 【读完的判据（沿用普通轮节奏）】
 *   ① `state.dialogueQueue` 空；② `state.typewriterActive` 落回 false（P1 §1-1⑨：唯一真状态）；
 *   ③ **玩家再点一下**——普通轮就是"点正文/空格/→ 翻页"，最后一下点了才算"读完了，继续"。
 *   为什么必须有 ③：显影结束 ≠ 读完（玩家还在看）；一显影完就 `_afterSeal` 会立刻置 `sealed`、
 *   弹同行卡，把最后一条压在弹层下面（= C-4 要治的那个抢屏病换个时序再来一次）。
 *
 * 【只观察、不消费输入】click 监听挂 `#dialogue-layer`（与 `interactions.js:675` **同一条手势**），
 *   keydown 只认空格/→（`:918`）；**不** preventDefault / 不 stopPropagation——翻页仍归 interactions.js。
 *   ★注册在同相位的**后面**（该层 click 处理器在 bindEvents 就已注册）⇒ 本观察者看到的是"翻页后"状态；
 *   用"点击前队列长度 vs 点击后"判这一下是不是翻页：翻页会 `shift()` 掉一条 ⇒ 那一下**不算**读完。
 *
 * 【兜底（Q-6）】120s **无操作**（任何点击/按键重置）⇒ 剩余条目标已读 + 放行（防软锁）；
 *   页面不可见 / pagehide / beforeunload ⇒ 立刻不再等（不把封珠收口挂在后台标签页上）。
 *
 * @param {{clock?: object, maxMs?: number, document?: object, window?: object}} [options]
 *        计时器/文档/窗口可注入（生产不传；锚测试传假件，不真等 120s）
 * @returns {Promise<{reason: string, waitedMs: number}>} reason=point|idle_timeout|page_hidden|page_unload|no_document
 */
export function waitManualSealRoundRead(options = {}) {
    const clock = (options && options.clock) || manualSealReadClock;
    const maxMs = (options && typeof options.maxMs === 'number' && options.maxMs > 0)
        ? options.maxMs
        : MANUAL_SEAL_READ_MAX_MS;
    const doc = (options && options.document)
        || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.addEventListener !== 'function') {
        return Promise.resolve({ reason: 'no_document', waitedMs: 0 });
    }
    const win = (options && options.window)
        || (typeof window !== 'undefined' ? window : null);

    return new Promise((resolve) => {
        let settled = false;
        let idleTimer = null;
        let lastQueueLen = Array.isArray(state.dialogueQueue) ? state.dialogueQueue.length : 0;
        const startedAt = clock.now();
        const layer = typeof doc.getElementById === 'function' ? doc.getElementById('dialogue-layer') : null;
        const queueLen = () => (Array.isArray(state.dialogueQueue) ? state.dialogueQueue.length : 0);
        const readDone = () => queueLen() === 0 && !state.typewriterActive;

        const cleanup = () => {
            if (idleTimer) { clock.clearTimeout(idleTimer); idleTimer = null; }
            if (layer && typeof layer.removeEventListener === 'function') {
                layer.removeEventListener('click', onPoint);
            }
            doc.removeEventListener('click', onActivity, true);
            doc.removeEventListener('click', onPoint, true);
            doc.removeEventListener('keydown', onPoint, true);
            doc.removeEventListener('keydown', onActivity, true);
            doc.removeEventListener('visibilitychange', onHide);
            if (win && typeof win.removeEventListener === 'function') {
                win.removeEventListener('pagehide', onUnload);
                win.removeEventListener('beforeunload', onUnload);
            }
        };

        const finish = (reason) => {
            if (settled) return;
            settled = true;
            cleanup();
            // 定音门①：超时/退场路径 ⇒ 剩余条目按"已读"处置（标记 + 出队，不留到封珠后翻出来）
            if (reason !== 'point') markManualSealRoundRemainingRead();
            resolve({ reason, waitedMs: Math.max(0, clock.now() - startedAt) });
        };

        const resetIdle = () => {
            if (idleTimer) clock.clearTimeout(idleTimer);
            // Q-6：**无操作** 120s（每次操作重置）；到点自动放行
            idleTimer = clock.setTimeout(() => finish('idle_timeout'), maxMs);
        };

        // 任意点击/按键 = 一次"操作" ⇒ 只重置 120s 计时（不参与读完判定；点击重置的唯一落点）
        function onActivity() { resetIdle(); }

        // 点正文 / 空格·→：翻页手势本体在 interactions.js；这里只观察，不消费
        function onPoint(event) {
            if (event && event.type === 'keydown') {
                if (event.key !== ' ' && event.key !== 'ArrowRight') return;
                // interactions.js 只在**真正处理**空格/→ 时 preventDefault（输入框聚焦/面板打开时不会）
                if (event.defaultPrevented !== true) return;
            }
            resetIdle();
            const len = queueLen();
            // 这一下把队列翻掉了一条 ⇒ 是"翻页"，不是"读完"（普通轮节奏：再点一次才继续）
            if (len < lastQueueLen) {
                lastQueueLen = len;
                return;
            }
            lastQueueLen = len;
            if (readDone()) finish('point');
        }

        function onHide() { if (doc.hidden === true) finish('page_hidden'); }
        function onUnload() { finish('page_unload'); }

        if (layer && typeof layer.addEventListener === 'function') {
            layer.addEventListener('click', onPoint);
        } else {
            doc.addEventListener('click', onPoint, true);
        }
        doc.addEventListener('click', onActivity, true);
        doc.addEventListener('keydown', onPoint, true);
        doc.addEventListener('keydown', onActivity, true);
        doc.addEventListener('visibilitychange', onHide);
        if (win && typeof win.addEventListener === 'function') {
            win.addEventListener('pagehide', onUnload);
            win.addEventListener('beforeunload', onUnload);
        }
        resetIdle();
    });
}

/**
 * ★★MANUALCLOSE C-4/W-3：把封珠回包里的**收束正文**上屏（`_afterSeal` 之前调用）。
 *
 * 数据来源 = `/close` 回包 additive `data.sealRound`（`{ text, stay, items }`）：
 *   · `items` 优先（与 `/api/dialogue` 的 data 同形：type/content/characterId/emotion/avatar/resonance）
 *     ⇒ 逐条 `displayDialogueItem`（**不复用 `updateDialogueUI`**：回包里没有可喂它的响应形状）。
 *   · 无 items 但有 text ⇒ 造一条**旁白**（不冒充她的台词；与 C-4 同口径）。
 *   · 收束轮失败/超时 ⇒ 回包无 `sealRound` ⇒ 本函数**什么都不做**（后端已回退早块/兜底并照常封珠）。
 * 全函数 try/catch：上屏失败**绝不阻断封珠**（封珠已由后端落地）。
 *
 * ★★V-22b（TD-20261214-V22B-QUEUE §一 Q-1/Q-2/Q-3）：**不再自己 `for` 循环塞 N 条**——
 *   首条直接 `displayDialogueItem`，其余进**普通轮队列** `state.dialogueQueue`，玩家点一下出一条；
 *   等"读完"（Q-2）才 resolve，调用方（`closeCurrentDialogue`）随后才 `_afterSeal`。
 *   函数**保 `export function`**（v19-manual-close:1064 钉它；返回 Promise 即可，不是 `async function`）。
 *
 * @param {object|null} result `dialogueApi.closeDialogue` 的返回（`{success,data}` 或裸 data）
 * @param {{clock?: object, maxMs?: number, document?: object, window?: object}} [options]
 *        Q-6 计时器/文档注入口（生产不传；锚测试传假件，不真等 120s）
 * @returns {Promise<boolean>} 是否"上屏并读完"（false = 无正文/失败 ⇒ 立即放行封珠，旧行为逐字）
 */
export function renderManualSealRound(result, options = {}) {
    try {
        const data = (result && result.data) || result || null;
        const sealRound = data && data.sealRound;
        if (!sealRound || typeof sealRound !== 'object') return Promise.resolve(false);
        const items = (Array.isArray(sealRound.items) && sealRound.items.length)
            ? sealRound.items
            : (sealRound.text ? [{ type: '旁白', content: String(sealRound.text) }] : []);
        if (!items.length) return Promise.resolve(false);
        // ★Q-1：每条标两格 —— `__vrcSegmentIndex=-1` 防串上一轮 VRC（P1 §二 P3：收束轮没有 VRC 段），
        //   `__sealRound` 供 `advanceDialogue` 挡"V-22 已入史"的重复（Q-4）。
        for (const item of items) {
            item.__vrcSegmentIndex = -1;
            item.__sealRound = true;
        }
        // ★P1 P8：阅读期先停 15s「她还在那边…」提示与 1s HUD 钟（否则正常读完却像卡住）。
        stopSealingTimers();
        // ★Q-5：阅读期 HUD 文案（`sealing.reading` 一格；不新增 phase）。
        markManualSealReading(true);
        // ★Q-1：首条直接上屏（v19:1068 钉的就是 `displayDialogueItem(item` 这个前缀），
        //   其余进**普通轮队列**——翻页仍由 interactions.js 的手势 + `advanceDialogue` 那条既有链完成。
        const item = items[0];
        setState({ dialogueQueue: items.slice(1) });
        displayDialogueItem(item, null);
        console.info(`[DialogueService] 手动收束正文已上屏（_afterSeal 之前·逐条等待读完）条数=${items.length}`);
        // ★Q-2/Q-6：等"队列空 + 显影停 + 玩家再点一下"；120s 无操作/页面退场 ⇒ 立即放行。
        //   ★失败绝不阻断封珠：等待器只 resolve 不 reject，另挂 onRejected 兜一道保险。
        return waitManualSealRoundRead(options).then((outcome) => {
            markManualSealReading(false);
            if (outcome && outcome.reason === 'point') {
                console.info(`[DialogueService] 收束正文已读完（${outcome.waitedMs}ms）⇒ 放行封珠`);
            }
            return true;
        }, () => {
            markManualSealReading(false);
            return true;
        });
    } catch (e) {
        markManualSealReading(false);
        console.warn('[DialogueService] 收束正文上屏失败（不阻断封珠）:', e && e.message);
        return Promise.resolve(false);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// ★★DLGLOCK L-4 / L-5（`TD-20261214-DLGLOCK` §一）：对话展开中「移动/推时」的**统一文案**
//   与「**结束并前往**」硬顺序（预检 → 确认 → 封珠 → 原动作）。
//
// 为什么收在一处：四个前端入口（时间轴三按钮 / time-control / panels.moveToScene /
//   interactions.navMap）若各写一份提示与判据，必然漂移（P2A/P2B 立格纪律）。
//   ★判据本身仍只在 `state.js` 的 `isDialogueOpen()`（本文件不新造第二判据）。
// ══════════════════════════════════════════════════════════════════════════

/** L-4 统一提示文案（唯一出处；四个入口都引这一处） */
export const DIALOGUE_MOVE_TIME_LOCK_TIP = '对话中无法移动/推时，请先结束对话';

/** L-4 统一提示出口（time-control / panels / interactions 共用；失败静默——提示不是业务） */
export function showDialogueMoveTimeLockToast() {
    import('./menu-panel.js?v=91')
        .then((m) => { if (m && typeof m.showToast === 'function') m.showToast(DIALOGUE_MOVE_TIME_LOCK_TIP, 'info'); })
        .catch(() => { /* 提示失败静默 */ });
}

/**
 * 丙案探针（前端唯一可 grep 的收口行；与后端 `probe` 族无关——前端无 probe 通道，走 console.info）。
 * 结果 ∈ {成, 预检败, 封珠败, 封珠成-移动败}（后者 = **不可逆点**：对话已封、原动作失败）。
 * @param {string} result
 * @param {string} [extra]
 */
function _reportEndDialogueAndGo(result, extra = '') {
    try {
        console.info(`[DialogueGate] 结束并前往 结果=${result} ${extra}`.trim());
    } catch (_) { /* 埋点静默 */ }
}

/**
 * 丙案确认弹层（**复用**既有 movement-dialog 通用弹层，不新造 UI 组件/不新造弹层文件）。
 * 返回：true = 玩家选「结束并前往」；false = 取消/Esc/点背景/弹层不可用（**不封珠、不移动**）。
 * ★失败不阻断语义：弹层加载失败 ⇒ false + 统一提示（玩家仍可点「结束对话」手动封珠后自己走）。
 * ★丙案只接**移动入口**（施工令 L-5「移动入口在被禁用时改为结束并前往」；INV §5.3 定音：
 *   推时直接按乙案锁死、无引导必要）。
 * @returns {Promise<boolean>}
 */
function _confirmEndDialogueAndGo() {
    return new Promise((resolve) => {
        let settled = false;
        const done = (v) => { if (settled) return; settled = true; resolve(v); };
        import('./movement-dialog.js?v=91').then((m) => {
            if (!m || typeof m.openMovementDialog !== 'function') {
                showDialogueMoveTimeLockToast();
                done(false);
                return;
            }
            m.openMovementDialog({
                title: '先结束这段对话？',
                message: DIALOGUE_MOVE_TIME_LOCK_TIP,
                options: [
                    {
                        id: 'end-and-go',
                        label: '结束并前往',
                        // ★★B3（令 B-6）：收束轮默认=中性句（不声称"道别/离开"）；"离开"仍由封珠后的 /move 兑现。
                        hint: '先结束这段对话，再出发去目的地',
                        onSelect: () => {
                            // ★先落 true 再关弹层：closeMovementDialog 会触发 onClose ⇒ 若顺序反了会被当成"取消"
                            done(true);
                            if (typeof m.closeMovementDialog === 'function') m.closeMovementDialog();
                        }
                    },
                    { id: 'stay', label: '留下继续对话' }
                ],
                onClose: () => done(false)
            });
        }).catch(() => { done(false); });
    });
}

/**
 * ★★DLGLOCK L-5 / LK-8（丙案 · **硬顺序，不可换**）：**预检 → 确认 → 封珠 → 原移动**。
 *
 * 【为什么是这个顺序（防不可逆）】
 *   ① 先**只读预检**移动是否可执行（目的地能解析、不是"域"、存档/位置/时辰齐）——**不落库**；
 *      预检失败 ⇒ **不封珠、不移动**，直接提示原因（LK-8：`closeDialogue` 零调用、对话仍开、无辰推进）。
 *   ② 预检通过 ⇒ 才让玩家确认；确认（取消不封珠）。
 *   ③ 封珠 = 走**手动收束轮同一条路** `closeCurrentDialogue('natural')`（含收束轮/入史/读完再封）；
 *      封珠失败 ⇒ **不移动**（对话仍开，可重试）。
 *   ④ ★封珠成功后**才**执行原移动（复用调用方传入的 `panels.moveToScene` 原函数，不新造第二条移动链）。
 *
 * 【不可逆点（必须在回执写明）】④ 的移动若失败：对话**已封**（收束轮已跑、封珠内已推 1 辰），而移动未发生
 *   ——这是丙案固有的不可逆边界（先封后走）。此处**如实明示**「对话已结束，但移动失败」+ 探针
 *   `结束并前往 结果=封珠成-移动败`，并返回 `{ok:false, stage:'proceed'}`（重试走普通移动，
 *   不会再封第二次珠，也不会二次推辰）。
 *
 * ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-6）：本路径**最小接受中性句**——默认收束轮=中性默认句/玩家设置句
 *   （不再声称"道别"）；若调用方仍要"离开"语义，可另传 `options.syntheticMessage`（离开句）并在此注明：
 *   **本函数不声称已离开**——玩家位置仍只由封珠后的 `proceed()`（`/move`）兑现；封珠成而移动败的不可逆点不变。
 *
 * @param {{precheck?:Function, proceed?:Function, syntheticMessage?:String}} [options]
 *   precheck: 只读预检 `() => Promise<{ok:boolean, reason?:string}>`（调用方提供，禁写库）
 *   proceed : 原移动 `() => Promise<void>`（调用方复用**原函数**）
 *   syntheticMessage: 可选"离开句"（如旧离开句 `LEGACY_END_ACTION`，见 `closing-action.js`）；不传 ⇒ 中性默认/玩家设置句
 * @returns {Promise<{ok:boolean, stage:'precheck'|'cancel'|'seal'|'proceed'|'done'|'sealed', reason?:string}>}
 */
export async function endDialogueAndGo(options = {}) {
    const opts = options || {};
    const precheck = (typeof opts.precheck === 'function') ? opts.precheck : null;
    const proceed = (typeof opts.proceed === 'function') ? opts.proceed : null;

    // ① 只读预检（不落库）—— 失败 ⇒ **不封珠、不移动**
    let pc = { ok: true };
    try {
        pc = precheck ? await precheck() : { ok: true };
    } catch (e) {
        pc = { ok: false, reason: `预检异常：${(e && e.message) || '未知'}` };
    }
    if (!pc || pc.ok !== true) {
        const reason = (pc && pc.reason) || '目的地未通过校验';
        _reportEndDialogueAndGo('预检败', `原因=${reason}`);
        showDialogueMoveTimeLockToast();
        return { ok: false, stage: 'precheck', reason };
    }

    // ② 玩家确认（取消/关闭 ⇒ 不封珠、不移动）
    let confirmed = false;
    try {
        confirmed = await _confirmEndDialogueAndGo();
    } catch (_) {
        confirmed = false;
    }
    if (!confirmed) return { ok: false, stage: 'cancel' };

    // ③ 封珠（手动收束轮同一条路）
    //   ★★B3（令 B-6）：默认走中性句/玩家设置句（`closeCurrentDialogue` 内部按设置选句）；若要保留"离开"语义，
    //     调用方可另传 `options.syntheticMessage`（离开句）——**位置仍由 ④ 的 proceed() 兑现，本函数不迁位**。
    const closingOverride = (opts && typeof opts.syntheticMessage === 'string' && opts.syntheticMessage.trim())
        ? opts.syntheticMessage.trim()
        : null;
    let sealResult = null;
    try {
        sealResult = await closeCurrentDialogue('natural', closingOverride ? { syntheticMessage: closingOverride } : undefined);
    } catch (e) {
        sealResult = null;
    }
    const sealOk = !!(sealResult && sealResult.sealPending !== true && sealResult.playerInviteRejected !== true);
    if (!sealOk) {
        _reportEndDialogueAndGo('封珠败');
        showDialogueMoveTimeLockToast();
        return { ok: false, stage: 'seal' };
    }

    // ④ 封珠成功后才执行原移动（复用原函数）
    if (!proceed) return { ok: true, stage: 'sealed' };
    try {
        await proceed();
        _reportEndDialogueAndGo('成');
        return { ok: true, stage: 'done' };
    } catch (e) {
        // ★不可逆点：对话已封（收束轮已跑、封珠内已推 1 辰），移动失败 ⇒ 如实明示 + 可重试（普通移动）
        _reportEndDialogueAndGo('封珠成-移动败', `原因=${(e && e.message) || '未知'}`);
        import('./menu-panel.js?v=91')
            .then((m) => {
                if (m && typeof m.showToast === 'function') {
                    m.showToast(`对话已结束，但移动失败：${(e && e.message) || '未知'}`, 'error');
                }
            })
            .catch(() => { /* 提示失败静默 */ });
        return { ok: false, stage: 'proceed' };
    }
}

/**
 * P1-CB：显式关闭当前对话辰珠（封珠），推进 1 辰并清除前端对话辰珠状态。
 * P2-CB：支持传入 closeReason 并回传末轮去向/独白。
 * 供「结束对话」按钮或超时兜底调用。
 *
 * ★★TD-20261212-DIALOGSEAL-P2A（F-2'）：成功与"已封幂等"都走**同一个出口** `_afterSeal`；
 *   只有**真失败**（网络/5xx，apiRequest 抛错）才进 catch，且 catch **不碰**会话态与末轮意向
 *   （清态只在 `_afterSeal` 尾部发生；真失败要保留"可重试的封珠入口"与末轮 pendingDestination/monologues）。
 */
export async function closeCurrentDialogue(closeReason = 'natural', options = {}) {
    // realm 的同一枚按钮是 leave；即使别路误调，也不许封/续普通 dialogue 珠。
    if (state.layerMode === 'realm') return null;
    const gameId = state.gameId;
    const saveId = state.saveId;
    if (!gameId || !saveId) {
        console.warn('[DialogueService] closeCurrentDialogue 缺少 gameId/saveId');
        return null;
    }
    // TD-20260915-MOVEMENT-UI S2-1：**清 state 之前**捕获封珠判定所需的三样
    // ① 去向意向（state 随后即被清空）② 前端所在场景（判 sceneId 是否真变化）
    // ③ 封珠回执（closedEntryIds / advanceResult.gameTime：提示"已过一辰"）
    const pinnedDestination = state.pendingDestination || null;
    const frontSceneId = state.currentSceneId
        || state.save?.data?.worldState?.currentLocation
        || '';
    // ★V-14 P5 W-6：玩家邀她同行的意向（可选）。缺省 null ⇒ 请求体里**不出现**该键（旧形状逐字）。
    //   ★只做透传：本函数不判"该不该邀"（卡位在 interactions 的封珠交接卡，判据在后端 W-1/W-3/W-4）。
    const playerInvite = (options && options.playerInvite) ? options.playerInvite : null;
    // ★★MANUALCLOSE（TD-20261214-MANUALCLOSE · 令 §一 W-1/W-2 + §二之补2 T-3/T-6/T-7）：点「结束」=
    //   **玩家起身的一轮收束**。请求带 `manualSealRound:true`；收束轮走与 `/api/dialogue` **同一条链**
    //   ⇒ 同步带上同一套上下文（mode / characterId / useScriptwriterMode），否则后端无从知道"对谁、哪条链"。
    //   ★T-6：`requestId` 每次点击生成一次（本次请求内后端 3 次尝试共用；客户端重发同 id ⇒ 不二次封珠）；
    //   ★T-7：`timeoutMs=120s`（覆盖后端最多 3×30s+退避；仅手动封这条）。
    //   ★只在手动路带上；缺省/旧行为不受影响（api.js 里 false/null ⇒ 请求体逐字旧形状）。
    const sealRoundContext = buildManualSealRoundContext();
    const manualSealRequestId = newManualSealRequestId();
    // ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-4/B-3/B3-4）：结束/邀约动作句（可改）——
    //   · 位别：有 `playerInvite` ⇒ 邀约句；否则 ⇒ 结束句（两处同机制、各存各的）；
    //   · `options.syntheticMessage` 显式覆写优先（供 `endDialogueAndGo` 另传"离开句"，B-6）；
    //   · 缺省（未自定义/未选）⇒ `getClosingActionForSend` 回 null ⇒ 请求体**不带**该键，由后端回落默认（B-3）；
    //   · 前端 kill ⇒ 同样 null（不发自定义；旧行为，B3-7）。
    const closingActionKind = playerInvite ? 'invite' : 'end';
    // ★TD-20270102-CLOSING-FREE-INPUT：现场自由结束输入（非空时优先走 closingFreeText 键，后端校验并原样入珠）
    const closingFreeTextOpt = (options && typeof options.closingFreeText === 'string' && options.closingFreeText.trim())
        ? options.closingFreeText.trim()
        : null;
    const closingOverride = (options && typeof options.syntheticMessage === 'string' && options.syntheticMessage.trim())
        ? options.syntheticMessage.trim()
        : null;
    const closingActionText = closingOverride || getClosingActionForSend(closingActionKind);
    // ★P2B 进入路②：手动封珠请求在途 ⇒ sealing 等待态（四类操作禁用）。
    //   ★T-3：source=manual_close ⇒ HUD 文案翻面成「她正在回应…」轮换（不暴露技术细节、不白屏）。
    //   失败/已封的分流在下方 catch 与 _afterSeal 里收口；成功由 _afterSeal 尾部落封珠墓碑。
    enterSealingWait({ source: 'manual_close', poll: false });
    try {
        const result = await dialogueApi.closeDialogue({
            gameId,
            saveId,
            closeReason,
            pendingDestination: state.pendingDestination,
            monologues: state.monologues,
            playerInvite,
            manualSealRound: true,
            sealRoundContext,
            requestId: manualSealRequestId,
            timeoutMs: MANUAL_CLOSE_TIMEOUT_MS,
            // ★★B3（令 B-4）：仅玩家自定义/所选时带；缺省省略键（`buildCloseDialogueBody` 兜底）
            // ★TD-20270102-CLOSING-FREE-INPUT：有自由输入时只带 closingFreeText 键
            ...(closingFreeTextOpt ? { closingFreeText: closingFreeTextOpt } : (closingActionText ? { syntheticMessage: closingActionText } : {}))
        });
        // ★F-2'：`/close` 对"已封"是**幂等成功**（后端契约：已封 200 alreadyClosed:true /
        //   真无会话 200 closed:false）⇒ 与手动封珠成功走**同一个出口**；source 仅供注释/探针。
        const sealSource = resolveCloseSealSource(result);
        const sealRoundReceipt = result?.data?.sealRound || null;
        sealRoundContext.recordDialogueChainTrace?.(
            sealSource === 'manual' && sealRoundReceipt ? 'success' : 'unknown',
            sealRoundReceipt
        );
        // ★★MANUALCLOSE C-4/W-3：**收束正文在 `_afterSeal` 之前单独上屏**——
        //   `_afterSeal` 尾部会把 phase 收成 'sealed'（封珠态）；在那之后上屏会与墓碑/同行卡抢屏。
        //   ★不复用 `updateDialogueUI`（回包里没有可喂它的 parsedResponse/VRC 形状）⇒ 手工喂单条 item。
        // ★★V-22b Q-3：`await` 这条"读完"等待——**读完再封珠**（Q-1 返回 Promise；首条已上屏、其余在队列）。
        //   无 items / 上屏失败 / 120s 超时都**立即放行** ⇒ `_afterSeal` 照走（旧行为逐字），绝不阻断封珠。
        try {
            await renderManualSealRound(result);
        } catch (e) {
            console.warn('[DialogueService] 收束正文等待异常（不阻断封珠）:', e && e.message);
        }
        await _afterSeal(sealSource, { result, pinnedDestination, frontSceneId });
        // ★★V-14 P5 W-6（令 §三）：玩家在封珠交接卡上确认的邀请 —— **当场兑现**。
        //   为什么不再弹一张卡：玩家已经在本幕里做过"邀谁 / 去哪"的决定（D3 一份意向一个兑现者）；
        //   再问一次 = 同一份意向两次确认，且旧卡的文案（"她要走了"）对"你邀她"是假话。
        //   ★只有"这颗幕间确是玩家发起"才自动跟：`pendingDestination.initiator === 'player'` 是
        //     `closeDialogue` 的 additive 投影；若本轮兑现者是**她**（W-3 冲突闸以她邀为准），
        //     这条不触发 ⇒ 照旧弹她邀你的卡（`maybeOpenMovementRespondDialog` 只跳过玩家幕间）。
        //   ★兑现走**唯一** respond 调用点（`movement-dialog.runRespondChoice`，V1 锚），不另造通道。
        const p5Dest = result && result.data && result.data.pendingDestination;
        if (p5Dest && p5Dest.initiator === 'player') {
            try {
                const m = await import('./movement-dialog.js?v=91');
                if (m && typeof m.followPlayerInvite === 'function') {
                    await m.followPlayerInvite({
                        toScene: p5Dest.sceneId == null ? null : p5Dest.sceneId,
                        npcId: p5Dest.characterId || ''
                    });
                }
            } catch (e) {
                // 封珠已完成；兑现失败只留痕（响亮文案由 runRespondChoice 自己弹）
                console.warn('[DialogueService] 玩家邀约兑现失败（封珠已完成）:', e && e.message);
            }
        }
        return result;
    } catch (error) {
        // ★P2B 进入路③（封珠侧）：后端 sealing 标记挡下 /close ⇒ 409 `seal_pending`。
        //   **不是失败**：进入「封珠中」等待态并轮询直到标记清除；返回哨兵供 interactions 分流
        //   （不弹「封珠失败」、不清可重试入口之外的任何东西）。
        if (error && error.code === 'seal_pending') {
            sealRoundContext.recordDialogueChainTrace?.('unknown');
            enterSealingWait({
                startedAt: (error.sealing && error.sealing.startedAt) || null,
                beadEntryId: (error.sealing && error.sealing.beadEntryId) || null,
                poll: true,
                source: 'seal_pending'
            });
            return { sealPending: true, sealing: error.sealing || null };
        }
        // ★F-2'（反事实锚点）：**真失败**才到这里 —— 不清 dialogueMeta、不清末轮意向
        //   （清态只在 _afterSeal 尾部发生）。保留封珠入口 ⇒ 玩家可重试，末轮去向不丢。
        //   ★P2B：真失败同时解锁：sealing 回原态（否则四类操作永久禁用）。
        // ★★V-14 P5 W-6：玩家邀约被入口闸拒（400 `PLAYER_INVITE_REJECTED`）⇒ **文案 + 收手**：
        //   封珠根本没发生（不许冒充「封珠失败」、不许清会话态）；文案用后端给的原句。
        if (error && error.code === 'PLAYER_INVITE_REJECTED') {
            sealRoundContext.recordDialogueChainTrace?.('error');
            leaveSealingWait();
            console.warn('[DialogueService] 玩家邀约未成立（封珠未发生）:', error.message);
            return { playerInviteRejected: true, message: error.message || '这次邀约没成立' };
        }
        // ★TD-20270102-CLOSING-FREE-INPUT：自由结束输入 400 被拒（封珠未发生）⇒ 解锁等待态、返回原原因由输入框红字展示，
        //   返回哨兵而非 null ⇒ 外层不会走 reportSealResult 弹「封珠失败」，会话态与玩家输入文本均保留。
        if (error && error.code === 'CLOSING_FREE_INPUT_INVALID') {
            sealRoundContext.recordDialogueChainTrace?.('error');
            leaveSealingWait();
            console.warn('[DialogueService] 结束自由输入未通过校验（封珠未发生）:', error.message);
            return { closingFreeInputRejected: true, reason: error.message || '结束输入未通过校验', message: error.message || '结束输入未通过校验' };
        }
        sealRoundContext.recordDialogueChainTrace?.('error');
        leaveSealingWait();
        console.error('[DialogueService] 关闭对话辰珠失败:', error);
        return null;
    }
}

/**
 * ★★TD-20261212-DIALOGSEAL-P2A（F-3'）：封珠**统一出口** `_afterSeal(source)`。
 *
 * 病根（F-4）：原实现把那串"封珠后动作"（刷 HUD / 刷舞台 / 同行入口 / 触动轮询）**写死在
 *   closeCurrentDialogue 的 try 尾** ⇒ 只有"玩家手动封珠成功"这一条回调会走；九息封顶自动封珠、
 *   `/close` 已封幂等这两条路**永不走** ⇒ 后端把幕间建好、前端也不弹同行。
 *
 * 现在三条路全部收敛到本函数（source **仅用于注释与探针，不参与任何分支**）：
 *   ① 手动封珠成功（玩家点「结束对话」）            ⇒ `_afterSeal('manual')`
 *   ② 九息封顶自动封珠（回包含 dialogue.sealed）     ⇒ `_afterSeal('auto')`
 *   ③ `/close` 已封幂等（alreadyClosed/closed:false）⇒ `_afterSeal('already_closed')`
 *   ★TD-20261212-DIALOGSEAL-P2B 追加两条（同样只走本出口，不另写一套"恢复动作"）：
 *   ④ 刷新恢复/seal_pending 轮询发现服务端 `worldState.sealing` 标记清除 ⇒ `_afterSeal('sealing_cleared')`
 *   ⑤ 本地 TTL 兜底停等（标记仍在但存档接口一直失败）              ⇒ `_afterSeal('sealing_timeout')`
 *
 * @param {'manual'|'auto'|'already_closed'|'sealing_cleared'|'sealing_timeout'} source 仅用于注释与探针
 * @param {{result?: object|null, pinnedDestination?: object|null, frontSceneId?: string}} [options]
 *   pinnedDestination/frontSceneId：手动路在请求前从 state 捕获（清态后仍要用）；自动/已封路不传 ⇒ 现读 state。
 */
export async function _afterSeal(source, options = {}) {
    const result = options.result || null;
    // ① 封珠判定所需三样：去向意向 / 前端所在场景（先捕获，尾部才清 state）
    const pinnedDestination = options.pinnedDestination !== undefined
        ? options.pinnedDestination
        : (state.pendingDestination || null);
    const frontSceneId = options.frontSceneId
        || state.currentSceneId
        || state.save?.data?.worldState?.currentLocation
        || '';

    // ② ★★V-13 甲案（2026-12-12 · 雷定音）：**刷新前先对表**。
    //   病：`state.save` 是封珠**前**的那份（封珠推进的新辰只进了 toast/探针，从未写回 state）
    //   ⇒ 舞台刷新按旧辰问后端（routes/scenes.js 参数优先）⇒ 后端如实答"她还在"
    //   ⇒ 画面里她站着、对话链读 DB 新辰说无人 = **两时钟**。
    //   药：先 `saveApi.get` 取回封珠后的存档（照 panels.js 同行后刷新先例），再刷新舞台。
    //   三路（手动 / 九息自动 / 已封幂等）都经本函数 ⇒ 一处覆盖三路。
    let sealSaveSynced = false;
    try {
        const { saveApi } = await import('./api.js?v=91');
        const { setState } = await import('./state.js?v=91');
        if (state.saveId) {
            const saveResult = await saveApi.get(state.saveId);
            const freshSave = saveResult?.data || saveResult;
            if (freshSave) {
                setState({ save: freshSave });
                sealSaveSynced = true;
            }
        }
    } catch (e) {
        console.warn('[DialogueService] 封珠后存档对表失败（继续按旧 save 刷新）:', e.message);
    }
    // 留痕（雷「记得留痕验证」）：一条可 grep 的行，标明对表结果与来源
    console.info(`[DialogueService] _afterSeal 对表 source=${source || '-'} 对表=${sealSaveSynced ? 'ok' : 'skip'} 辰=${state.save?.data?.worldState?.gameTime ? [state.save.data.worldState.gameTime.year, state.save.data.worldState.gameTime.month, state.save.data.worldState.gameTime.day, state.save.data.worldState.gameTime.hour].join('/') : '-'}`);

    // ②-1 封珠后刷新舞台/在场：封珠带位置变更（positionChanged）时 NPC 的去向可能把人**带离本场景**
    //    ⇒ 必须重取在场角色（**唯一入口** panels.refreshStageCharacters；动态 import 防与 panels.js 成环；
    //    失败静默，绝不整页 reload）。★必须在对表**之后**（await 保序），否则仍按旧辰取在场。
    try {
        const panelsMod = await import('./panels.js?v=91');
        await panelsMod.refreshStageCharacters();
    } catch (e) {
        console.warn('[DialogueService] 封珠后刷新舞台角色失败（静默）:', e.message);
    }

    // ③ 同行入口：三条路统一从这里判定（自动封珠后也能弹；判据见 maybeOpenMovementRespondDialog）
    maybeOpenMovementRespondDialog({ result, pinnedDestination, frontSceneId });

    // ④ 触动提示卡有界轮询：封珠即凝是 fire-and-forget（AI 30~60s）⇒ 只能事后拉取。
    //    since 取封珠时刻 -5s 冗余（防客户端/服务端时钟微差）；失败静默。
    try {
        const { startTouchWatch } = await import('./character-chronicle/touch-card.js?v=91');
        startTouchWatch({
            gameId: state.gameId,
            saveId: state.saveId,
            since: new Date(Date.now() - 5000).toISOString()
        });
    } catch (e) {
        console.warn('[DialogueService] 触动轮询启动失败（静默）:', e.message);
    }

    // ⑤ ★★尾部才清会话态与末轮意向（Q2 甲）：phase='sealed' 与 pendingDestination 必须留到
    //    同行判定/弹层触发之后。dialogueMeta 收成"封珠墓碑"一格（phase='sealed'，单一出处不换地方）：
    //    供 hud.js 隐藏封珠按钮并回显「此段已封珠」；下一次 /api/dialogue 回包写入 open 态即自然覆盖。
    //    ★P2B：封珠收口即停 sealing 计时/轮询（等待态到此结束；phase 由下面显式写 'sealed'，
    //      不走 leaveSealingWait 的"还原原 phase"）。
    stopSealingTimers();
    sealingPrevPhase = null;
    sealingStartedAt = 0;
    const prevMeta = state.dialogueMeta || null;
    setState({
        dialogueMeta: {
            phase: 'sealed',
            roundCount: (prevMeta && typeof prevMeta.roundCount === 'number') ? prevMeta.roundCount : null,
            maxRounds: (prevMeta && typeof prevMeta.maxRounds === 'number') ? prevMeta.maxRounds : null
        },
        pendingDestination: null,
        monologues: []
    });

    // ⑥ 刷新 HUD（清态之后再刷：按钮隐藏 + 「此段已封珠」回显；不等 30s 定时刷新）
    import('./hud.js?v=91').then(m => m.updateHUD()).catch(() => {});

    // 探针（source 的唯一用途）：三条路各报一次，P4 真机据此核对"自动封珠也走了出口"。
    console.info(`[DialogueService] 封珠出口 _afterSeal(${source})：舞台刷新+同行判定+触动轮询已触发`);
}

/**
 * TD-20260915-MOVEMENT-UI S2：封珠后的 NPC 主动入口（交接给 movement-dialog.js）
 *
 * 判定（施工令 S2-2/S2-4 · ★V-18 修定）：
 *   - 无去向意向 ⇒ 不弹，但**补一条 info 针**（V-18：原来静默 ⇒ P4 无法归因"没弹"）
 *   - **空场景邀约（`sceneId === null`）= 「跟着走」**（V-14 件5/6a 定音）⇒ **弹**，文案不说地名
 *   - 有 summary 但**无 sceneId**（AI 提取路径恒如此·§零）⇒ **不弹**，但**不静默**：
 *     写 `console.info` 级探针说明原因（不许用 error 冒充）
 *   - 有 sceneId 但 = 当前场景 ⇒ 不弹（同行到原地是假的·与后端 closeDialogue step 5 守卫同口径），同写 info 探针
 *   - 有 sceneId 且 ≠ 当前场景 ⇒ 弹对话框（选项 ①follow ②stay ③custom 驱动 POST /api/movement/respond）
 *
 * 注：本函数**不传**任何内部珠子标识给后端（S2-3 非全知——缺省由后端自解析）；
 *     回执里的 `closedEntryIds` 只用于探针取证，不参与任何判定（前端无从判别多颗中的哪一颗）。
 */
function maybeOpenMovementRespondDialog({ result, pinnedDestination, frontSceneId }) {
    // ★V-18（INV §三-10）：dest 的两个来源 = 手动/已封路的 pin（调用方在清态前捕获 state）
    //   或本轮回包 `result.data.pendingDestination`（后端件7 合成，与库同源）。
    //   ★P1-1 未治（超出本令 A/B 后端面）：若邀请不出在封珠那一轮，`/close` 回包**不含** pendingDestination
    //     ⇒ 手动封珠路 dest 为 null。根治 = `/close` additive 带回珠上的有效意向（已进回执自首）。
    const dest = pinnedDestination || result?.data?.pendingDestination || null;
    if (!dest) {
        // ★V-18（INV §三-9 / P2-6）：原来这里**静默** ⇒ P4 真机"没弹"分不清三种原因
        //   （真无邀约 / 有邀约但前端 dest 丢 / 有 dest 但被早退门挡）。补 info 针，不改行为。
        console.info('[DialogueService] 无去向意向（pendingDestination 为空），跳过同行弹窗');
        return;
    }
    // ★★V-14 P5（令 §三 W-5/W-6）：玩家发起的幕间**不弹"她邀你"卡**——
    //   那份意向是玩家自己刚在封珠交接卡上给的，兑现由 `closeCurrentDialogue` 在封珠收口后
    //   自动走同一条 `/respond follow`（V1 唯一调用点）。她发起的幕间（`initiator` 缺省）**一字不动**。
    if (dest.initiator === 'player') {
        console.info('[DialogueService] 玩家发起的幕间（initiator=player）：跳过「她邀你」卡，改由封珠收口兑现');
        return;
    }
    // ★★V-18（INV §三-1 / 令 §九-C）：**空场景邀约 = 「跟着走」**（V-14 件5/6a 定音）。
    //   `sceneId === null` 是**显式合法值**（后端件7 回包原样保留 null），不是缺数据 ⇒ 必须弹。
    //   ★严格 `=== null` 而非 `!sceneId`：AI 提取路径常是`sceneId`缺键/空串（没有具体去向），
    //     那些仍走下方旧早退（不弹但打针）—— 两种「没有 sceneId」语义不同，不能合并。
    const emptyScene = dest.sceneId === null;
    if (!emptyScene && !dest.sceneId) {
        // 有去向无场景：无可同行之地
        console.info('[DialogueService] 有去向意向但无 sceneId（AI 提取路径），跳过同行弹窗:', dest.summary || '');
        return;
    }
    if (!emptyScene && frontSceneId && dest.sceneId === frontSceneId) {
        // ★V18-5（阴性）：有 sceneId 且 = 当前场景 ⇒ **仍不弹**（同行到原地是假的）
        console.info('[DialogueService] 去向与当前场景相同，跳过同行弹窗:', dest.sceneId);
        return;
    }
    const gameTime = result?.data?.advanceResult?.gameTime || null;
    const closedCount = Array.isArray(result?.data?.closedEntryIds) ? result.data.closedEntryIds.length : 0;
    import('./movement-dialog.js?v=91')
        .then(m => {
            // ★不传 `variant` 形参：弹层按 `pendingDestination.sceneId == null` 自判（INV §三-5）
            //   ⇒ `reopen()` /「继续想想」重开时自动保持空场景文案（形参在 reopen 路会丢）。
            const opened = m.openMovementRespondDialog({ pendingDestination: dest });
            if (opened) {
                console.info(`[DialogueService] 封珠后弹出同行对话框：去向=${emptyScene ? '空（跟着走）' : dest.sceneId}`);
            } else {
                console.info(`[DialogueService] 同行弹窗未打开：去向=${emptyScene ? '空（跟着走）' : dest.sceneId}`);
            }
        })
        .catch(e => {
            // 弹层模块加载失败：**响亮**记录（玩家本可选同行，却看不到按钮）
            console.error('[DialogueService] 同行对话框加载失败:', e);
        });
    console.info(`[DialogueService] 封珠回执：closedEntryIds=${closedCount} 颗 · gameTime=${gameTime ? `${gameTime.hour}时` : '-'}`);
}
