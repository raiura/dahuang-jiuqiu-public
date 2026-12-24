'use strict';

/**
 * 显式测试实例的外部 AI kill switch。
 *
 * 只认进程环境中的精确字符串 `DHJQ_DISABLE_EXTERNAL_AI=1`；缺省、其他值和
 * NODE_ENV 均不得开启。判据在每次调用时读取，不读取业务 AI 配置，也不提供“开”能力。
 */
const EXTERNAL_AI_DISABLE_ENV = 'DHJQ_DISABLE_EXTERNAL_AI';
const EXTERNAL_AI_DISABLED_CODE = 'DHJQ_EXTERNAL_AI_DISABLED';

function isExternalAIDisabled(env = process.env) {
  return !!env && env[EXTERNAL_AI_DISABLE_ENV] === '1';
}

function createExternalAIDisabledError(surface = 'unknown') {
  const safeSurface = String(surface || 'unknown');
  const error = new Error(`外部 AI 已由 ${EXTERNAL_AI_DISABLE_ENV}=1 禁用（${safeSurface}）`);
  error.code = EXTERNAL_AI_DISABLED_CODE;
  error.disabled = true;
  error.surface = safeSurface;
  return error;
}

/** 命中显式 kill switch 时诚实失败；调用方不得改用 prompt 回声或伪造成果。 */
function assertExternalAIAllowed(surface) {
  if (!isExternalAIDisabled()) return;
  throw createExternalAIDisabledError(surface);
}

module.exports = {
  EXTERNAL_AI_DISABLE_ENV,
  EXTERNAL_AI_DISABLED_CODE,
  isExternalAIDisabled,
  createExternalAIDisabledError,
  assertExternalAIAllowed
};
