/**
 * ★2026-12-23 轻量版 · 「最近一次主回答」用量本地展示缓存
 *
 * 只是 UI 展示缓存（localStorage），不是账本、不参与任何业务判据；没有记录就显示“还没有记录”。
 * 真正的数值来源 = 后端 /api/dialogue 回包（additive）`usage`，其中 source='provider' 来自
 * DeepSeek/OpenAI 兼容响应 usage；source='estimate' 仅当 provider 未返回 usage 时的本地估算（标 ≈）。
 */
export const LAST_AI_USAGE_KEY = 'galgame_last_ai_usage_v1';

function _int(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

/** 归一化后端 usage → 前端安全记录；缺总数与输入输出则返回 null。 */
export function normalizeMainUsage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const promptTokens = _int(raw.promptTokens);
    const completionTokens = _int(raw.completionTokens);
    let totalTokens = _int(raw.totalTokens);
    if (totalTokens == null && (promptTokens != null || completionTokens != null)) {
        totalTokens = (promptTokens || 0) + (completionTokens || 0);
    }
    if (totalTokens == null) return null;
    return {
        scope: 'main-answer',
        source: raw.source === 'estimate' ? 'estimate' : 'provider',
        model: typeof raw.model === 'string' ? raw.model : '',
        attempts: _int(raw.attempts) || 0,
        promptTokens,
        completionTokens,
        totalTokens,
        cacheHitTokens: _int(raw.cacheHitTokens),
        cacheMissTokens: _int(raw.cacheMissTokens),
        reasoningTokens: _int(raw.reasoningTokens),
        partial: raw.partial === true
    };
}

/** 写入 localStorage（失败静默，绝不影响对话主链）；返回落下的记录或 null。 */
export function saveLastAiUsage(raw, saveId) {
    const usage = normalizeMainUsage(raw);
    if (!usage) return null;
    const record = {
        ...usage,
        saveId: saveId || '',
        at: new Date().toISOString()
    };
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_AI_USAGE_KEY, JSON.stringify(record));
    } catch (_) { /* 隐私模式/配额满：只是没有历史记录，不影响对话 */ }
    return record;
}

/** 读取最近一次记录；不同存档不串显示。 */
export function readLastAiUsage(saveId) {
    try {
        if (typeof localStorage === 'undefined') return null;
        const raw = localStorage.getItem(LAST_AI_USAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        if (saveId && parsed.saveId && parsed.saveId !== saveId) return null;
        return normalizeMainUsage(parsed) ? parsed : null;
    } catch (_) {
        return null;
    }
}
