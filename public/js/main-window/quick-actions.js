/**
 * V-24 P2 · 快捷动作条与类别提示（`TD-20261214-V24-P2` W-2 / W-5 / W-8）
 *
 * 设计已定音（`DESIGN-20261214-V24-QUICKACTION` Q1~Q5）：
 *   · 快捷动作 = **玩家的一次动作输入**（点一下 = 发送一次真实文本 ⇒ 正常一息、正常落史）；
 *   · 类别提示 **只给类别词**（≤4 个、每词 ≤4 字），点击**只填输入框**、不发送；
 *   · **永远不做 AI 推荐整句**（雷定音：不适合我们）。
 *
 * 本模块的边界（防串台的三条铁律）：
 *   ① **不 import dialogue-service**（那会与它的 `typewriteText`/`updateDialogueUI` 钩子成环）：
 *      "发送"由 `interactions.js` 经 `initQuickActions({ onSend })` 注入，发送链仍只有一条；
 *   ② **不新造翻页**：本模块任何 handler 都不调 `advanceDialogue()`（空输入触发由 interactions 调
 *      `firstQuickActionText()` 后走同一发送链）；点击一律 `stopPropagation`
 *      + `interactions.js` 的翻页排除清单（`#quick-actions` / `#category-hints`）⇒ 一次点击只做一件事；
 *   ③ 在场判据只读 `presentCharacters()`（movement-dialog 的唯一实现），不自拼第二份"谁在场"。
 *
 * 落点（W-3）：`#quick-actions` 在 `.dialogue-input-row` 之前、`#category-hints` 在 `#presence-hint` 之后，
 *   两者都在 `.dialogue-box` 内（收起态跟着 `.dialogue-box` 一起隐）。
 */

import { state, isSealingLocked, isDialogueOpen } from './state.js?v=84';
import { presentCharacters } from './movement-dialog.js?v=84';

// ══════════════════════════════════════════════════════════════════════════
// 开关（W-8）：能力本体住**代码常量**（一行回滚）+ **env 只关**
//   · `DIALOGUE_QUICK_ACTIONS` = 能力本体。置 false ⇒ 空输入回 no-op（**不发 'continue'**）、
//     动作条隐藏、类别提示不出（V24-6 的"kill"语义）。
//   · `DIALOGUE_QUICK_ACTIONS_KILL` = 运维 kill switch（**只关、不可开**），登记在
//     `backend/.env.example`；后端半（W-7 收束期合成输入替换）由 `config.features.dialogueQuickActionsKill`
//     单独门（前端读不到 process.env ⇒ 前端半由上面的常量一行关；运行时调试可置
//     `globalThis.__DHJQ_QUICK_ACTIONS_KILL__ = true`）。
// ══════════════════════════════════════════════════════════════════════════
export const DIALOGUE_QUICK_ACTIONS = true;
export const DIALOGUE_QUICK_ACTIONS_KILL_ENV = 'DIALOGUE_QUICK_ACTIONS_KILL';

/** localStorage 键（Q4 定音：前端本地设置，**不进存档**；键名按令 W-2 = `dialogueQuickActions`） */
export const QUICK_ACTIONS_STORAGE_KEY = 'dialogueQuickActions';

/** 默认四条（设计 §2.1 字面） */
export const DEFAULT_QUICK_ACTIONS = ['（沉默）', '（点头）', '（看着她）', '（起身）'];

/** 列表上限（默认四条；玩家可增删改，留两条余量，防面板/输入行被撑爆） */
export const MAX_QUICK_ACTIONS = 6;

/** 单条最大长度（中文动作习语；超过即截断，防"一句话整段"混进动作条） */
export const MAX_QUICK_ACTION_LEN = 12;

/**
 * 后端 `isSystemPlaceholder` 的占位符族（`dialoguePromptBuilder.js:24-28`）。
 * ★前端**只用于编辑期 sanitize**（禁玩家把动作设成这些串 ⇒ 否则后端静默不落史 = V-22g 同形）；
 *   **不改**后端旧拦截表（设计 §七 定音）。
 */
export const PLACEHOLDER_ACTION_TEXTS = ['continue', '继续', 'next', '下一步', 'go on', '...', '…'];

/** 类别提示：最多几个词 / 每词最多几个字（设计 §2.3 硬口径） */
export const CATEGORY_HINT_MAX_WORDS = 4;
export const CATEGORY_HINT_MAX_LEN = 4;

/**
 * 能力是否开启（纯函数·唯一判据）。
 * ★只做"可强制关"：常量 false 或运行时 kill 标志 ⇒ 关；**没有"可强制开"的入口**。
 */
export function isQuickActionsEnabled() {
    if (DIALOGUE_QUICK_ACTIONS !== true) return false;
    if (typeof globalThis !== 'undefined' && globalThis.__DHJQ_QUICK_ACTIONS_KILL__ === true) return false;
    return true;
}

/**
 * 把任意来源的值归一为"合法动作列表"（W-2：坏/空 ⇒ 回退默认；V24-3 的被测函数）。
 *
 * 收的形状（宽容读取、严格输出）：
 *   · `string[]`（本轮写入形状）；
 *   · `{ items: string[] }`（将来若扩形状也不炸）；
 *   · 其它（对象/数字/坏 JSON 已在上游 catch）⇒ 默认四条。
 * 逐条规则：trim → 空丢 → 超长截断 → 占位符丢（否则玩家发了话但历史没有）→ 去重 → 上限 6。
 * @param {*} raw
 * @returns {string[]} 至少一条（空结果回默认四条）
 */
export function sanitizeQuickActions(raw) {
    const out = [];
    const take = (value) => {
        if (typeof value !== 'string') return;
        let text = value.trim();
        if (!text) return;
        if (text.length > MAX_QUICK_ACTION_LEN) text = text.slice(0, MAX_QUICK_ACTION_LEN);
        if (PLACEHOLDER_ACTION_TEXTS.includes(text.toLowerCase())) return;
        if (out.includes(text)) return;
        if (out.length >= MAX_QUICK_ACTIONS) return;
        out.push(text);
    };
    if (Array.isArray(raw)) raw.forEach(take);
    else if (raw && typeof raw === 'object' && Array.isArray(raw.items)) raw.items.forEach(take);
    return out.length ? out : DEFAULT_QUICK_ACTIONS.slice();
}

/** 读本地动作集（坏 JSON / 读失败 ⇒ 默认四条；V24-3） */
export function getQuickActions() {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(QUICK_ACTIONS_STORAGE_KEY) : null;
        if (!raw) return DEFAULT_QUICK_ACTIONS.slice();
        return sanitizeQuickActions(JSON.parse(raw));
    } catch (e) {
        console.warn('[QuickActions] 读取本地快捷动作失败（回退默认四条）:', e && e.message);
        return DEFAULT_QUICK_ACTIONS.slice();
    }
}

/** 写本地动作集（先 sanitize 再落盘；落盘后重绘动作条） */
export function setQuickActions(items) {
    const clean = sanitizeQuickActions(items);
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(QUICK_ACTIONS_STORAGE_KEY, JSON.stringify(clean));
        }
    } catch (e) {
        console.warn('[QuickActions] 保存本地快捷动作失败:', e && e.message);
    }
    renderQuickActionBar();
    return clean;
}

/**
 * W-1 的取词口：**空输入提交 ⇒ 触发第一条快捷动作**。
 * 关闭（kill / 常量 false）⇒ 返回 `null`（调用方据此回 no-op，**不是**发 `'continue'`）。
 * @returns {string|null}
 */
export function firstQuickActionText() {
    if (!isQuickActionsEnabled()) return null;
    const list = getQuickActions();
    return list.length ? list[0] : null;
}

// ══════════════════════════════════════════════════════════════════════════
// 类别提示（W-5）：**静态规则表**（Q2 定音"静态优先"；AI 只产类别词的可选开关本批不做）
//   口径：最多 4 词、每词 ≤4 字、**不出整句**；点击只填输入框（Q3）。
// ══════════════════════════════════════════════════════════════════════════

/**
 * 静态规则表（纯函数·被测函数，V24-4）。
 *
 * 规则（按令 W-5 / 设计 §2.3 / P1 §6.3 R1~R4）：
 *   R1 恒有「沉默」；
 *   R2 在场有人 ⇒ 「看着她」（判据由调用方用 `presentCharacters()` 算好传进来）；
 *   R3 有 `pendingDestination`（她提过去向）⇒ 「追问去向」；
 *   R4 在场景内 ⇒ 「离开」；
 *   R5 封珠等待期 ⇒ 只给「沉默 / 留下」（此时别的动作都发不出去）。
 *   ★"队列空才提示"由渲染守卫负责（`shouldShowCategoryHints`），不在本表内混入。
 *
 * @param {{presentCount?:number, pendingDestination?:boolean, inScene?:boolean, sealing?:boolean}} ctx
 * @returns {string[]} ≤4 词，每词 ≤4 字
 */
export function buildCategoryHints(ctx = {}) {
    const words = [];
    const add = (word) => {
        if (typeof word !== 'string') return;
        if (!word || word.length > CATEGORY_HINT_MAX_LEN) return;
        if (words.includes(word)) return;
        if (words.length >= CATEGORY_HINT_MAX_WORDS) return;
        words.push(word);
    };
    if (ctx.sealing) {
        add('沉默');
        add('留下');
        return words;
    }
    add('沉默');
    if (Number(ctx.presentCount) > 0) add('看着她');
    if (ctx.pendingDestination) add('追问去向');
    if (ctx.inScene) add('离开');
    return words;
}

/** 从 `state` 收集静态规则表要用的四格（判据一律读既有出处，不自拼） */
export function collectCategoryContext() {
    let presentCount = 0;
    try {
        presentCount = presentCharacters().length;
    } catch (e) {
        presentCount = Array.isArray(state.characters) ? state.characters.length : 0;
    }
    return {
        presentCount,
        pendingDestination: !!(state.pendingDestination && Object.keys(state.pendingDestination).length),
        inScene: !!(state.currentSceneId || (state.save && state.save.data && state.save.data.worldState
            && state.save.data.worldState.currentLocation)),
        sealing: isSealingLocked()
    };
}

/** 是否该显示类别提示（"她说完后"的守卫：对话模式 + 会话开着 + 非封珠 + 非显影 + 队列空） */
export function shouldShowCategoryHints() {
    if (!isQuickActionsEnabled()) return false;
    if (typeof document === 'undefined') return false;
    if (state.layerMode === 'movement') return false;
    if (state.layerMode === 'realm') return false;
    if (isSealingLocked()) return false;
    if (!isDialogueOpen()) return false;
    if (state.typewriterActive) return false;
    const queue = Array.isArray(state.dialogueQueue) ? state.dialogueQueue : [];
    return queue.length === 0;
}

/**
 * 点击类别词 = **只填输入框**（Q3 定音；V24-4 的被测函数）。
 * ★本函数体内**没有任何发送调用**（不碰 `advanceDialogue` / `generateDialogue`）——只写 value + focus。
 * @param {string} word
 * @returns {string} 实际填入的文本（空/非法 ⇒ ''）
 */
export function fillInputWithCategoryHint(word) {
    if (typeof document === 'undefined') return '';
    const text = typeof word === 'string' ? word.trim() : '';
    if (!text) return '';
    const input = document.getElementById('dialogue-input');
    if (!input) return '';
    input.value = text;
    if (typeof input.focus === 'function') input.focus();
    return text;
}

/** 清空/隐藏类别提示（`updateDialogueUI` 起始先藏旧提示；P1 §6.2 挂钩②） */
export function hideCategoryHints() {
    if (typeof document === 'undefined') return;
    const el = document.getElementById('category-hints');
    if (!el) return;
    el.innerHTML = '';
    el.classList.add('hidden');
}

/** 渲染类别提示（P1 §6.2 挂钩①：显影收尾/瞬间档；V24-4/V24-6） */
export function renderCategoryHints() {
    if (typeof document === 'undefined') return [];
    const el = document.getElementById('category-hints');
    if (!el) return [];
    const show = shouldShowCategoryHints();
    const words = show ? buildCategoryHints(collectCategoryContext()) : [];
    el.innerHTML = '';
    if (!words.length) {
        el.classList.add('hidden');
        syncQuickActionsVisibility();
        return [];
    }
    words.forEach((word) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'category-hint';
        btn.setAttribute('data-category-hint', word);
        btn.textContent = word;
        el.appendChild(btn);
    });
    el.classList.remove('hidden');
    syncQuickActionsVisibility();
    return words;
}

// ══════════════════════════════════════════════════════════════════════════
// 动作条渲染 / 显隐
// ══════════════════════════════════════════════════════════════════════════

/**
 * 动作条是否该隐藏（kill / 移动模式 / 封珠等待期）。
 * 移动模式另有一道 CSS 闸（`#dialogue-layer[data-mode="movement"] #quick-actions`）防"样式没加载"。
 */
export function shouldHideQuickActions() {
    if (!isQuickActionsEnabled()) return true;
    if (state.layerMode === 'movement') return true;
    if (state.layerMode === 'realm') return true;
    if (isSealingLocked()) return true;
    return false;
}

/** 只同步显隐（不重建按钮；重绘会丢焦点/闪一下） */
export function syncQuickActionsVisibility() {
    if (typeof document === 'undefined') return;
    const bar = document.getElementById('quick-actions');
    if (!bar) return;
    bar.classList.toggle('hidden', shouldHideQuickActions());
}

/**
 * 重绘动作条（V24-3 编辑生效 / V24-6 kill ⇒ 条隐藏）。
 * 按钮用 `textContent` 写（玩家自设文本 ⇒ 不拼 HTML，防注入）。
 * @returns {string[]} 实际画出的动作列表
 */
export function renderQuickActionBar() {
    if (typeof document === 'undefined') return [];
    const el = document.getElementById('quick-actions');
    if (!el) return [];
    if (!isQuickActionsEnabled()) {
        el.innerHTML = '';
        el.classList.add('hidden');
        return [];
    }
    const list = getQuickActions();
    el.innerHTML = '';
    list.forEach((text) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quick-action-btn';
        btn.setAttribute('data-quick-action', text);
        btn.textContent = text;
        el.appendChild(btn);
    });
    syncQuickActionsVisibility();
    return list;
}

/**
 * 接线（由 `interactions.js` 的 `bindEvents` 调一次）。
 *
 * @param {{onSend?:(text:string)=>void}} [options]
 *   `onSend` = interactions 注入的**唯一发送口**（`pushInputHistory` + `advanceDialogue(text)`）；
 *   本模块不自己发送（否则就有了第二条发送链）。
 * @returns {boolean}
 */
export function initQuickActions(options = {}) {
    const onSend = (options && typeof options.onSend === 'function') ? options.onSend : null;
    const bar = typeof document !== 'undefined' ? document.getElementById('quick-actions') : null;
    if (bar && !bar.__quickActionsBound) {
        bar.__quickActionsBound = true;
        bar.addEventListener('click', (e) => {
            // ★★W-4：一次点击只做一件事 —— 先断冒泡（翻页 handler 与封珠阅读观察器都不该看见它）
            if (typeof e.stopPropagation === 'function') e.stopPropagation();
            if (shouldHideQuickActions()) return;
            const btn = (e.target && typeof e.target.closest === 'function')
                ? e.target.closest('[data-quick-action]')
                : null;
            if (!btn || typeof btn.getAttribute !== 'function') return;
            const text = btn.getAttribute('data-quick-action');
            if (!text || !onSend) return;
            onSend(text);
        });
    }
    const hints = typeof document !== 'undefined' ? document.getElementById('category-hints') : null;
    if (hints && !hints.__quickActionsBound) {
        hints.__quickActionsBound = true;
        hints.addEventListener('click', (e) => {
            // ★W-4 同理：填词这一下不该顺带翻一页
            if (typeof e.stopPropagation === 'function') e.stopPropagation();
            const btn = (e.target && typeof e.target.closest === 'function')
                ? e.target.closest('[data-category-hint]')
                : null;
            if (!btn || typeof btn.getAttribute !== 'function') return;
            fillInputWithCategoryHint(btn.getAttribute('data-category-hint'));
        });
    }
    renderQuickActionBar();
    return true;
}
