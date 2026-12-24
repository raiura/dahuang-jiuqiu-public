/**
 * ★2026-12-23 轻量版 · 单次主回答的真实 token 用量归一（不做账本/不落库）
 *
 * 数据来源：provider 响应 `usage`（DeepSeek/OpenAI 兼容：prompt_tokens / completion_tokens /
 * total_tokens；DeepSeek 还有 prompt_cache_hit_tokens / prompt_cache_miss_tokens /
 * completion_tokens_details.reasoning_tokens）。
 *
 * 口径：
 *   - promptTokens = **入**（系统提示 + 本轮全部上下文）；completionTokens = **出**；
 *     totalTokens = **计**（含重试的每一次尝试之和）。
 *   - 一次主回答可能因截断/推理耗尽重试 → 每次 HTTP 尝试都计入；attempts 报次数。
 *   - provider 没给 usage 才用本地 tokenizer/启发式估算，标 source='estimate'；绝不冒充实测。
 *   - 这里只算「主回答」那一次 callAIAPI；不含判官、感知、后台凝练等其它 AI 调用。
 */
'use strict';

function _intOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.trunc(n);
}

/** 归一化单个 provider usage 对象；拿不到任何 token 字段时返回 null。 */
function normalizeProviderUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const promptTokens = _intOrNull(raw.prompt_tokens);
  const completionTokens = _intOrNull(raw.completion_tokens);
  const totalTokens = _intOrNull(raw.total_tokens) != null
    ? _intOrNull(raw.total_tokens)
    : ((promptTokens != null || completionTokens != null)
      ? (promptTokens || 0) + (completionTokens || 0)
      : null);
  if (promptTokens == null && completionTokens == null && totalTokens == null) return null;

  const cacheHitTokens = _intOrNull(
    raw.prompt_cache_hit_tokens != null
      ? raw.prompt_cache_hit_tokens
      : raw.prompt_tokens_details && raw.prompt_tokens_details.cached_tokens
  );
  let cacheMissTokens = _intOrNull(raw.prompt_cache_miss_tokens);
  if (cacheMissTokens == null && cacheHitTokens != null && promptTokens != null) {
    cacheMissTokens = Math.max(0, promptTokens - cacheHitTokens);
  }
  const reasoningTokens = _intOrNull(
    raw.completion_tokens_details && raw.completion_tokens_details.reasoning_tokens != null
      ? raw.completion_tokens_details.reasoning_tokens
      : raw.reasoning_tokens
  );

  return { promptTokens, completionTokens, totalTokens, cacheHitTokens, cacheMissTokens, reasoningTokens };
}

function _sumField(entries, field) {
  let any = false;
  let sum = 0;
  for (const e of entries) {
    if (e && e[field] != null) { any = true; sum += e[field]; }
  }
  return any ? sum : null;
}

/** 合并多次尝试的 usage（重试的每一次消耗都要算）。 */
function sumUsageEntries(entries) {
  const list = (entries || []).filter(Boolean);
  return {
    promptTokens: _sumField(list, 'promptTokens'),
    completionTokens: _sumField(list, 'completionTokens'),
    totalTokens: _sumField(list, 'totalTokens'),
    cacheHitTokens: _sumField(list, 'cacheHitTokens'),
    cacheMissTokens: _sumField(list, 'cacheMissTokens'),
    reasoningTokens: _sumField(list, 'reasoningTokens')
  };
}

function _estimateUsage({ promptText = '', completionText = '' }) {
  // 懒加载：只在 provider 未返回 usage 时才引入估算器（保留旧行为，正常路径不用它）
  // ★估算永远不得把已经成功的 AI 回答打挂：这里任何异常都退到最粗的字符启发式。
  try {
    const PromptAssembler = require('../services/promptAssembler');
    const promptTokens = PromptAssembler._estimateTokens(String(promptText || ''));
    const completionTokens = PromptAssembler._estimateTokens(String(completionText || ''));
    return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
  } catch (_) {
    const promptTokens = Math.ceil(String(promptText || '').length / 2);
    const completionTokens = Math.ceil(String(completionText || '').length / 2);
    return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
  }
}

/**
 * 生成「主回答」用量摘要。
 * @param {object} opts
 * @param {Array} opts.events provider usage 事件（每次 HTTP 尝试一个）
 * @param {number} opts.attempts HTTP 尝试次数
 * @param {string} [opts.promptText] 估算兜底用（system + user）
 * @param {string} [opts.completionText] 估算兜底用（采用的那次正文）
 * @param {string} [opts.model]
 * @returns {object}
 */
function buildMainAnswerUsage({ events = [], attempts = 0, promptText = '', completionText = '', model = '' } = {}) {
  const clean = (events || []).filter(Boolean);
  const source = clean.length > 0 ? 'provider' : 'estimate';
  const sums = source === 'provider'
    ? sumUsageEntries(clean)
    : _estimateUsage({ promptText, completionText });
  const out = {
    scope: 'main-answer',
    source,
    model: model || '',
    attempts: Number.isFinite(Number(attempts)) ? Number(attempts) : clean.length,
    promptTokens: sums.promptTokens,
    completionTokens: sums.completionTokens,
    totalTokens: sums.totalTokens,
    cacheHitTokens: sums.cacheHitTokens,
    cacheMissTokens: sums.cacheMissTokens,
    reasoningTokens: sums.reasoningTokens,
    partial: clean.length > 0 && clean.length < (Number(attempts) || 0),
    updatedAt: new Date().toISOString()
  };
  return out;
}

module.exports = {
  normalizeProviderUsage,
  sumUsageEntries,
  buildMainAnswerUsage
};
