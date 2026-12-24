'use strict';

/**
 * 场域照鉴 · P0 无应 presenter
 *
 * 只执行测试作者已经确定的无应真值，不识别意图、不判断场景、不查库、不调用 AI。
 * 无 marker / 非法 marker 一律回旧行为；绝不把 presentCharacters=[] 或空物件表误当无应。
 */

function readAuthorNoResponse(internalOptions) {
  try {
    const candidate = internalOptions && internalOptions.fieldResponse;
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
    if (candidate.state !== 'no_response' || candidate.basis !== 'author_oracle') return null;
    return { state: candidate.state, basis: candidate.basis };
  } catch (_) {
    return null;
  }
}

function buildNoResponseText({ locationName = '', atmosphere = '' } = {}) {
  const place = String(locationName || '').trim() || '此处';
  const moodSource = String(atmosphere || '').trim() || '此间如常';
  const mood = /[。！？；.!?；]$/.test(moodSource) ? moodSource : `${moodSource}。`;
  return `${mood}你试着向${place}探求回应，然而此处无人接应，也无可相感者。你的动作与话语停在此刻，未再添新的变化。`;
}

const FIELD_FRAME_KEYS = new Set([
  'frameState', 'actorMode', 'destinationSceneId', 'resetReason', 'basis'
]);
const FIELD_FRAME_RESET_REASONS = new Set([
  'seal', 'advance', 'actor_change', 'real_move', 'author_reset'
]);

/**
 * 只读取测试作者显式给出的场域帧。五键之外一律不信，读取失败一律回旧路。
 * 返回新对象；可选两键省略时归一为 null，不回写输入。
 */
function readAuthorFieldFrame(internalOptions) {
  try {
    const candidate = internalOptions && internalOptions.fieldFrame;
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
    if (Reflect.ownKeys(candidate).some(key => !FIELD_FRAME_KEYS.has(key))) return null;
    if (candidate.frameState !== 'open' && candidate.frameState !== 'closed') return null;
    if (candidate.actorMode !== 'background' && candidate.actorMode !== 'interactive') return null;
    if (candidate.basis !== 'author_oracle') return null;

    const hasDestination = Object.prototype.hasOwnProperty.call(candidate, 'destinationSceneId');
    const rawDestination = hasDestination ? candidate.destinationSceneId : null;
    if (rawDestination !== null
        && (typeof rawDestination !== 'string' || !rawDestination.trim())) return null;

    const hasResetReason = Object.prototype.hasOwnProperty.call(candidate, 'resetReason');
    const rawResetReason = hasResetReason ? candidate.resetReason : null;
    if (rawResetReason !== null && typeof rawResetReason !== 'string') return null;
    const resetReason = rawResetReason === null ? null : rawResetReason.trim();
    if (resetReason !== null && !FIELD_FRAME_RESET_REASONS.has(resetReason)) return null;
    if (candidate.frameState === 'open' && resetReason !== null) return null;

    return {
      frameState: candidate.frameState,
      actorMode: candidate.actorMode,
      destinationSceneId: rawDestination === null ? null : rawDestination.trim(),
      resetReason,
      basis: candidate.basis
    };
  } catch (_) {
    return null;
  }
}

function buildClosedFrameText({ locationName = '', atmosphere = '' } = {}) {
  const place = String(locationName || '').trim() || '此处';
  const moodSource = String(atmosphere || '').trim() || '此间如常';
  const mood = /[。！？；.!?；]$/.test(moodSource) ? moodSource : `${moodSource}。`;
  return `${mood}${place}，本帧已经收束，话语停在此刻，未再添新的变化。`;
}

function buildBackgroundText({ locationName = '', description = '' } = {}) {
  const place = String(locationName || '').trim() || '此处';
  const descriptionSource = String(description || '').trim() || '此处景象如旧';
  const detail = /[。！？；.!?；]$/.test(descriptionSource)
    ? descriptionSource : `${descriptionSource}。`;
  return `${place}：${detail}此处只呈现背景，不将背景人物升格为对话者、向导或交易方。`;
}

function resolveFieldFrameAction(frame) {
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return null;
  if (frame.frameState === 'closed') {
    if (frame.resetReason === null) return 'hold_closed';
    return FIELD_FRAME_RESET_REASONS.has(frame.resetReason) ? 'reopen' : null;
  }
  if (frame.frameState !== 'open' || frame.resetReason !== null) return null;
  if (frame.actorMode === 'background') return 'background';
  if (frame.actorMode === 'interactive') return 'sourced_required';
  return null;
}

module.exports = {
  readAuthorNoResponse,
  buildNoResponseText,
  readAuthorFieldFrame,
  buildClosedFrameText,
  buildBackgroundText,
  resolveFieldFrameAction
};
