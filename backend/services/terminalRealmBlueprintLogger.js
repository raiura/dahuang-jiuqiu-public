'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_LOG_PATH = path.join(__dirname, '..', 'logs', 'terminal-realm-blueprint.jsonl');
const DEFAULT_ARTIFACT_DIR = path.join(__dirname, '..', 'logs', 'blueprint-live');
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_LOG_LINES = 1000;
const MAX_ARTIFACT_BYTES = 8 * 1024;
const COMMON_FIELDS = [
  'ts', 'blueprintId', 'saveId', 'parentSceneId', 'policyId',
  'stage', 'result', 'reasonCode', 'durationMs', 'evidenceDigest'
];
const EXTRA_FIELDS = [
  'passageKey', 'localRealmId', 'generatorAttempt', 'responseHash', 'responseBytes',
  'provider', 'model', 'timeoutMs', 'finishReason', 'error'
];

function logPath() {
  return process.env.TERMINAL_REALM_BLUEPRINT_LOG || DEFAULT_LOG_PATH;
}

function artifactDir() {
  return process.env.TERMINAL_REALM_BLUEPRINT_ARTIFACT_DIR || DEFAULT_ARTIFACT_DIR;
}

function redactText(value) {
  return String(value ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]+\b/g, '[REDACTED]')
    .replace(/("(?:apiKey|api_key|authorization|token|secret)"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2');
}

function redact(value, key = '') {
  if (/(?:apiKey|api_key|authorization|token|secret)/i.test(key)) return '[REDACTED]';
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(item => redact(item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      out[childKey] = redact(childValue, childKey);
    }
    return out;
  }
  return value;
}

function responseHash(rawResponse) {
  return crypto.createHash('sha256').update(String(rawResponse ?? ''), 'utf8').digest('hex');
}

function responseBytes(rawResponse) {
  return Buffer.byteLength(String(rawResponse ?? ''), 'utf8');
}

/**
 * 独立图纸侦察账：只写白名单元数据，不写 rawResponse、完整 Prompt 或凭据。
 * 任何写盘异常都返回 false，绝不阻塞图纸业务。
 */
function append(event = {}) {
  try {
    if (typeof event.blueprintId !== 'string' || !event.blueprintId) return false;
    const row = { ts: new Date().toISOString() };
    for (const field of [...COMMON_FIELDS, ...EXTRA_FIELDS]) {
      if (field === 'ts') continue;
      if (Object.prototype.hasOwnProperty.call(event, field)) row[field] = redact(event[field], field);
    }
    // 公共字段即使为 null 也保留，便于跨事件机械 join；rawResponse/prompt 永远不进此账。
    for (const field of COMMON_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(row, field)) row[field] = null;
    }
    const line = `${JSON.stringify(row)}\n`;
    const target = logPath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    let lines = 0;
    let bytes = 0;
    try {
      const stat = fs.statSync(target);
      bytes = stat.size;
      if (bytes <= MAX_LOG_BYTES) {
        lines = fs.readFileSync(target, 'utf8').split('\n').filter(Boolean).length;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (lines >= MAX_LOG_LINES || bytes + Buffer.byteLength(line, 'utf8') > MAX_LOG_BYTES) {
      fs.renameSync(target, `${target}.1`);
    }
    fs.appendFileSync(target, line, 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * 真 AI 工件与运行账分离。合法响应保留脱敏原文；malformed 仅留前 160 字。
 * parsedResponse 独立存放，绝不把剥字段后的 JSON 冒充 rawResponse。
 */
function writeArtifact({
  blueprintId,
  rawResponse,
  parsedResponse = null,
  malformed = false,
  provider = null,
  model = null,
  requestedModel = null,
  timeoutMs = null,
  finishReason = null,
  error = null
}) {
  try {
    if (typeof blueprintId !== 'string' || !/^blueprint-[a-f0-9]{24}$/.test(blueprintId)) {
      return { ok: false, reason: 'INVALID_BLUEPRINT_ID' };
    }
    const raw = String(rawResponse ?? '');
    const artifact = {
      blueprintId,
      createdAt: new Date().toISOString(),
      provider,
      model,
      requestedModel,
      timeoutMs,
      finishReason,
      malformed: Boolean(malformed),
      rawResponse: malformed ? redactText(raw).slice(0, 160) : redactText(raw),
      responseHash: responseHash(raw),
      responseBytes: responseBytes(raw),
      parsedResponse: malformed ? null : redact(parsedResponse),
      error: error ? redactText(error).slice(0, 300) : null
    };
    const serialized = `${JSON.stringify(artifact, null, 2)}\n`;
    if (Buffer.byteLength(serialized, 'utf8') > MAX_ARTIFACT_BYTES) {
      return { ok: false, reason: 'ARTIFACT_TOO_LARGE', responseHash: artifact.responseHash };
    }
    const dir = artifactDir();
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${blueprintId}.json`);
    fs.writeFileSync(target, serialized, { encoding: 'utf8', flag: 'wx' });
    return {
      ok: true,
      path: target,
      bytes: Buffer.byteLength(serialized, 'utf8'),
      responseHash: artifact.responseHash,
      responseBytes: artifact.responseBytes
    };
  } catch (error) {
    return { ok: false, reason: error.code || 'ARTIFACT_WRITE_FAILED' };
  }
}

module.exports = {
  append,
  writeArtifact,
  redact,
  redactText,
  responseHash,
  responseBytes,
  MAX_LOG_BYTES,
  MAX_LOG_LINES,
  MAX_ARTIFACT_BYTES,
  __test: { logPath, artifactDir }
};
