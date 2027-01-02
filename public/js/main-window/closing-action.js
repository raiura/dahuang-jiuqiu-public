/**
 * ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-1/B-4/B-5/B-6/B-8）· **结束/邀约动作句**（可改 + 提示 + 校验）
 *
 * 定音（雷 2026-12-14）：点「结束对话」= 纯收束（**不移动**）；合成句从写死变成**玩家的默认动作模板**：
 *   · 默认结束句 = 「（话头落定，不再追问）」（中性：不预设玩家离开/留下）；
 *   · 邀约句默认 = 「（起身，邀她同行）」；**同样可改**；
 *   · 兜底句 = 「（久无回应，此处安静下来）」——**旁白、不可改**（B-6）；
 *   · 玩家可从快捷动作里**指定一条** or **自定义**（localStorage，与 V-24 快捷动作同体例：不进存档）。
 *
 * 校验（B-5 · 硬校验四条；后端 `dialogueService.validateClosingAction` 同四条互不替代）：
 *   ① 必须括号动作「（…）」 ② ≤20 字 ③ 禁替她说话（她说/她答/她同意/跟我走…） ④ 禁指令符（`#`/`[系统]`/`请扮演`…）。
 *   前端不合法 ⇒ 设置处提示（不落盘）；后端仍会兜底（后端回落默认句 + 探针 `校验=拒 原因=`）。
 *
 * 开关（B-8）：能力常量 `DIALOGUE_CLOSING_ACTION=true`（一行回滚）；env 只关 `DIALOGUE_CLOSING_ACTION_KILL`
 *   （前端读不到 env ⇒ 本模块另有运行时调试口 `globalThis.__DHJQ_CLOSING_ACTION_KILL__=true`，与 quick-actions 同体例）。
 *   kill ⇒ 旧行为（B3-7）：结束默认句回旧「（起身，准备离开）」、忽略自定义（不发 syntheticMessage）。
 *
 * ★边界：本模块只管"收束时替玩家说的那一句"；**不移动位置**（位置仍只由 /move 或同行抵达写）。
 * ★默认句单源：本文件是前端唯一出处；调用点（interactions / ui-settings / dialogue-service / api）**不得写死字面**。
 */

import { getQuickActions } from './quick-actions.js?v=91';

// ══════════════════════════════════════════════════════════════════════════
// 开关（B-8）：能力常量（一行回滚）+ 运行时只关调试口（无 env 可读）
// ══════════════════════════════════════════════════════════════════════════
export const DIALOGUE_CLOSING_ACTION = true;
export const CLOSING_ACTION_KILL_ENV = 'DIALOGUE_CLOSING_ACTION_KILL';

/** localStorage 键（Q4 同体例：前端本地设置、不进存档） */
export const CLOSING_ACTION_STORAGE_KEY = 'dialogueClosingAction';

/** 自定义动作句上限（B-5：≤20 字；含括号） */
export const MAX_CLOSING_ACTION_LEN = 20;

/** 默认/旧/邀约/兜底四句（**前端唯一出处**；调用点禁写死） */
export const DEFAULT_END_ACTION = '（话头落定，不再追问）';
export const LEGACY_END_ACTION = '（起身，准备离开）';
export const DEFAULT_INVITE_ACTION = '（起身，邀她同行）';
export const FALLBACK_ACTION = '（久无回应，此处安静下来）';

/** 可改的两个位（兜底不在此列 ⇒ 不可改） */
export const CLOSING_ACTION_KINDS = ['end', 'invite'];

/** 禁替她说话（B-5；含「跟我走」这类把玩家意愿强加给她的指令） */
export const CLOSING_ACTION_FORBIDDEN_SPEAK = ['她说', '她答', '她回答', '她同意', '她答应', '她愿意', '她点头', '她起身', '跟我走', '让她走'];

/** 禁指令符（B-5；`#`/`[系统]`/`请扮演`…） */
export const CLOSING_ACTION_FORBIDDEN_TOKENS = ['#', '[', ']', '请扮演', '系统指令'];

/** 提示文案（B-5 ①；设置/输入处唯一出处；示例句取默认句单源） */
export const CLOSING_ACTION_HINT = `写你自己的动作（括号短句），如「${DEFAULT_END_ACTION}」——不写她的话、不写结果`;

/**
 * 能力是否开启（唯一判据）：常量 + 运行时只关调试口（kill 不可被 env 强制开）。
 * @returns {Boolean}
 */
export function isClosingActionEnabled() {
    if (DIALOGUE_CLOSING_ACTION !== true) return false;
    if (typeof globalThis !== 'undefined' && globalThis.__DHJQ_CLOSING_ACTION_KILL__ === true) return false;
    return true;
}

/**
 * 某位的**默认句**（不动存储；kill 时结束位回旧句）。
 * @param {'end'|'invite'|'timeout'} kind
 * @returns {String}
 */
export function closingActionDefault(kind) {
    if (kind === 'invite') return DEFAULT_INVITE_ACTION;
    if (kind === 'timeout') return FALLBACK_ACTION;
    return isClosingActionEnabled() ? DEFAULT_END_ACTION : LEGACY_END_ACTION;
}

/**
 * ★B-5 硬校验（前端；与后端 `dialogueService.validateClosingAction` 同四条）。
 * 顺序固定：非括号动作 → 超20字 → 替她说话 → 指令符。
 * @param {*} raw
 * @returns {{ok:Boolean, reason:String, text:String}}
 */
export function validateClosingAction(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text) return { ok: false, reason: '空动作', text: '' };
    if (!/^（[^（）]+）$/.test(text)) return { ok: false, reason: '非括号动作', text };
    if (text.length > MAX_CLOSING_ACTION_LEN) return { ok: false, reason: '超20字', text };
    if (CLOSING_ACTION_FORBIDDEN_SPEAK.some((w) => text.includes(w))) return { ok: false, reason: '替她说话', text };
    if (CLOSING_ACTION_FORBIDDEN_TOKENS.some((t) => text.includes(t))) return { ok: false, reason: '指令符', text };
    return { ok: true, reason: '', text };
}

/** 归一存储形状：只认 `{end, invite}`；每项 `{source:'quick'|'custom', text}`；坏值忽略（宽容读、严格写） */
export function normalizeClosingActionSettings(raw) {
    const out = { end: null, invite: null };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const kind of CLOSING_ACTION_KINDS) {
        const item = raw[kind];
        if (!item || typeof item !== 'object') continue;
        const text = typeof item.text === 'string' ? item.text.trim() : '';
        if (!text) continue;
        out[kind] = { source: item.source === 'quick' ? 'quick' : 'custom', text };
    }
    return out;
}

/** 读本地动作句设置（坏 JSON / 读失败 ⇒ 两个都空 ⇒ 默认） */
export function getClosingActionSettings() {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CLOSING_ACTION_STORAGE_KEY) : null;
        if (!raw) return { end: null, invite: null };
        return normalizeClosingActionSettings(JSON.parse(raw));
    } catch (e) {
        console.warn('[ClosingAction] 读取本地动作句失败（回退默认）:', e && e.message);
        return { end: null, invite: null };
    }
}

/** 写本地动作句设置（先归一；失败静默返回 false——提示不是业务） */
export function persistClosingActionSettings(settings) {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(CLOSING_ACTION_STORAGE_KEY, JSON.stringify(normalizeClosingActionSettings(settings)));
        }
        return true;
    } catch (e) {
        console.warn('[ClosingAction] 保存本地动作句失败:', e && e.message);
        return false;
    }
}

/** 读某位的覆盖项（无/非法位 ⇒ null） */
export function getClosingActionOverride(kind) {
    if (!CLOSING_ACTION_KINDS.includes(kind)) return null;
    return getClosingActionSettings()[kind] || null;
}

/**
 * 保存某位的动作句（B-4/B-5）：`null` = 恢复默认；`{source,text}` 或纯字符串 = 覆盖。
 * ★校验不过 ⇒ **不落盘**（返回 `{ok:false, reason}`，由设置面板提示）。
 * @param {'end'|'invite'} kind
 * @param {null|{source?:String,text:String}|String} value
 * @returns {{ok:Boolean, reason:String, text:String}}
 */
export function setClosingActionSetting(kind, value) {
    if (!CLOSING_ACTION_KINDS.includes(kind)) return { ok: false, reason: '未知动作位', text: '' };
    const settings = getClosingActionSettings();
    if (value == null) {
        settings[kind] = null;
        persistClosingActionSettings(settings);
        return { ok: true, reason: '', text: '' };
    }
    const rawText = (value && typeof value === 'object') ? value.text : value;
    const checked = validateClosingAction(rawText);
    if (!checked.ok) return { ok: false, reason: checked.reason, text: checked.text };
    const source = (value && typeof value === 'object' && value.source === 'quick') ? 'quick' : 'custom';
    settings[kind] = { source, text: checked.text };
    persistClosingActionSettings(settings);
    return { ok: true, reason: '', text: checked.text };
}

/** 恢复某位为默认（= 删覆盖项） */
export function resetClosingActionSetting(kind) {
    return setClosingActionSetting(kind, null);
}

/**
 * ★B-4/B-5/B-6：解析某一位最终该用的动作句。
 *   · 兜底（timeout）**不可改**：恒 FALLBACK_ACTION；
 *   · kill ⇒ 旧行为：结束位回旧句、邀约位回邀约默认句，忽略覆盖；
 *   · 覆盖项经 B-5 校验：过 ⇒ custom；不合法 ⇒ 回落默认（verdict=拒，供提示）；无覆盖 ⇒ 回落默认。
 * @param {'end'|'invite'|'timeout'} kind
 * @returns {{text:String, custom:Boolean, verdict:'过'|'拒'|'回落', reason:String}}
 */
export function resolveClosingAction(kind) {
    const isEditable = CLOSING_ACTION_KINDS.includes(kind);
    const fallback = isEditable
        ? (kind === 'invite' ? DEFAULT_INVITE_ACTION : (isClosingActionEnabled() ? DEFAULT_END_ACTION : LEGACY_END_ACTION))
        : closingActionDefault(kind);
    if (!isEditable || !isClosingActionEnabled()) return { text: fallback, custom: false, verdict: '回落', reason: '' };
    const override = getClosingActionOverride(kind);
    if (!override) return { text: fallback, custom: false, verdict: '回落', reason: '' };
    const checked = validateClosingAction(override.text);
    if (!checked.ok) return { text: fallback, custom: false, verdict: '拒', reason: checked.reason };
    return { text: checked.text, custom: true, verdict: '过', reason: '' };
}

/**
 * ★B-4：发给 `/close` 的 `syntheticMessage`（缺省/默认/被杀/非法 ⇒ null ⇒ **不发键**，由后端回落默认）。
 * @param {'end'|'invite'} kind
 * @returns {String|null}
 */
export function getClosingActionForSend(kind) {
    const resolved = resolveClosingAction(kind);
    return resolved.custom ? resolved.text : null;
}

/**
 * ★B-5 ②：设置面板的候选表 = **默认 + 快捷动作（当前列表；默认四条可被玩家改） + 自定义**。
 * @param {'end'|'invite'} kind
 * @param {String[]} [quickActions] 缺省从 quick-actions 读（同一份本地设置，不另存第二份）
 * @returns {{value:String, label:String}[]}
 */
export function buildClosingActionCandidates(kind, quickActions) {
    const list = Array.isArray(quickActions)
        ? quickActions.filter((t) => typeof t === 'string' && t.trim())
        : getQuickActions();
    const defaultText = kind === 'invite' ? DEFAULT_INVITE_ACTION : closingActionDefault('end');
    return [
        { value: 'default', label: `默认：${defaultText}` },
        ...list.map((text) => ({ value: `quick:${text}`, label: text })),
        { value: 'custom', label: '自定义…' }
    ];
}

/** ★TD-20270102-CLOSING-FREE-INPUT：现场自由结束输入上限（80 字；与后端单源同值） */
export const MAX_CLOSING_FREE_INPUT_LEN = 80;

/**
 * ★现场自由结束输入校验（与后端 validateClosingFreeInput 同规则同顺序）：
 *   支持括号动作或自然口语；上限 80 字且明示超几字；禁替对方说话/表态；禁指令符。绝不静默截断。
 */
export function validateClosingFreeInput(raw) {
    const maxLength = MAX_CLOSING_FREE_INPUT_LEN;
    const text = String(raw == null ? '' : raw).trim();
    if (!text) return { ok: false, code: 'EMPTY', reason: '结束输入为空', text: '', maxLength };
    if (text.length > maxLength) {
        return {
            ok: false,
            code: 'TOO_LONG',
            reason: `结束输入已超 ${maxLength} 字上限（当前 ${text.length} 字，超 ${text.length - maxLength} 字），请删减至 ${maxLength} 字内`,
            text,
            maxLength
        };
    }
    if (CLOSING_ACTION_FORBIDDEN_SPEAK.some((w) => text.includes(w))) {
        return {
            ok: false,
            code: 'SPEAK_FOR_NPC',
            reason: '结束输入不能替对方说话、表态或替她做决定（请勿写「她说 / 她点头 / 她答应」等）',
            text,
            maxLength
        };
    }
    if (CLOSING_ACTION_FORBIDDEN_TOKENS.some((t) => text.includes(t))) {
        return {
            ok: false,
            code: 'FORBIDDEN_TOKEN',
            reason: '结束输入不能包含指令符或扮演指令（如 # / [ / ] / 请扮演 / 系统指令）',
            text,
            maxLength
        };
    }
    return { ok: true, code: '', reason: '', text, maxLength, inputKind: /^（[\s\S]+）$/.test(text) ? 'action' : 'speech_or_mixed' };
}
