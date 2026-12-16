/**
 * AI 响应完整性校验（TD-QMZ-1677FIX FIX-3 · 雷定音 2026-08-10「重试代价可接受」）
 *
 * 目的：检测模型生成中途被服务端截断的响应——1677 实测第4息导演响应断于
 * 「（雾气在她话音落下时忽然浓了一重，将远处的山影吞没。她垂眸看着杯中自」：
 * 无收尾符 + 含未闭合（，axios 不报错，截断文本被当作成功响应写入珠子。
 *
 * 约定：两条 AI 链（callAIAPI / ModelProvider）共用此校验，防实现漂移。
 * 判定规则（保守——宁可多一次重试，不放过断句）：
 *   1. 空响应 / 非字符串 → 截断
 *   2. 未闭合括号（（数量 > ）数量）
 *   3. 以未完成的角色发言行结尾（`**角色名**：` 后无内容）
 *   4. 未以句子收尾符（。！？… 或闭合引号/括号）结束
 */

'use strict';

const CLOSING_PUNCT = /[。！？…」』""）]\s*$/;
const UNFINISHED_SPEAKER = /\*\*[^*]+\*\*：\s*$/;

function isTruncatedResponse(text) {
  if (typeof text !== 'string' || !text.trim()) return true;
  const trimmed = text.trim();

  // 未闭合括号（全角）
  const openParens = (trimmed.match(/（/g) || []).length;
  const closeParens = (trimmed.match(/）/g) || []).length;
  if (openParens > closeParens) return true;

  // 未完成角色行（**角色名**： 后无内容——角色发言被切断）
  if (UNFINISHED_SPEAKER.test(trimmed)) return true;

  // 未以句子收尾符结束
  if (!CLOSING_PUNCT.test(trimmed)) return true;

  return false;
}

module.exports = { isTruncatedResponse };
