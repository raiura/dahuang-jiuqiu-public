'use strict';

const crypto = require('crypto');
const { evidenceDigest, validateCandidate } = require('./terminalRealmBlueprintService');

const DIMENSIONS = ['地底', '地表', '人境', '天际', '灵脉', '虚空'];
const TITLE_SUFFIXES = ['回音', '旧痕', '余光', '沉响'];
const ATMOSPHERES = ['寒', '幽', '静', '明', '空'];
const CONTRACT_VERSION = 2;

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function designDigest(realmDesign) {
  const normalized = clone(realmDesign);
  if (normalized?.aiPolicy?.interactionMode === 'terminal') delete normalized.aiPolicy.interactionMode;
  return evidenceDigest(normalized);
}

function stableInternalPolicyId({ gameId, parentSceneId }) {
  const digest = crypto.createHash('sha256')
    .update(JSON.stringify([gameId, parentSceneId]), 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `scene-realm-${digest}`;
}

function normalizeRealmDesign(realmDesign) {
  if (realmDesign == null) return null;
  const { realmDesignSchema } = require('../validators');
  const { error, value } = realmDesignSchema.validate(realmDesign, {
    abortEarly: false,
    stripUnknown: true
  });
  if (error) {
    const failure = new Error(`Scene.realmDesign 校验失败：${error.details.map(item => item.message).join('; ')}`);
    failure.code = 'REALM_DESIGN_INVALID';
    failure.status = 400;
    failure.details = error.details;
    throw failure;
  }
  if (value?.aiPolicy?.interactionMode === 'terminal') delete value.aiPolicy.interactionMode;
  return value;
}

function resolveDesign(scene, { gameId, parentSceneId } = {}) {
  const actualGameId = gameId || scene?.gameId;
  const actualParentSceneId = parentSceneId || scene?.sceneId;
  const rawDesign = scene?.realmDesign ?? null;
  const normalized = normalizeRealmDesign(rawDesign);
  if (!normalized) return null;
  // P2.6/P2.8 新字段的旧缺省=open/空串/空数组/terminal；不得因 Schema 加性默认值让旧 activated 的 digest 漂移。
  // 显式保存的新作者配置仍把字段纳入 designDigest；lean 读旧文档不会物化 default。
  const digestDesign = clone(normalized);
  for (let index = 0; index < (digestDesign.authorBlueprints || []).length; index += 1) {
    const raw = rawDesign?.authorBlueprints?.[index] || {};
    for (const field of ['displayName', 'discoveryMode', 'entryPrompt', 'interactionMode', 'clues']) {
      if (!Object.prototype.hasOwnProperty.call(raw, field)) delete digestDesign.authorBlueprints[index][field];
    }
  }
  const digest = designDigest(digestDesign);
  const policyId = stableInternalPolicyId({ gameId: actualGameId, parentSceneId: actualParentSceneId });
  return {
    gameId: actualGameId,
    parentSceneId: actualParentSceneId,
    design: normalized,
    designDigest: digest,
    policyId,
    contractVersion: CONTRACT_VERSION
  };
}

function aiPolicy(context) {
  const ai = context.design.aiPolicy;
  return {
    policyId: context.policyId,
    gameId: context.gameId,
    parentSceneId: context.parentSceneId,
    allowedDimensions: clone(ai.allowedDimensions),
    allowedThemes: clone(ai.allowedThemes),
    allowedMotifs: clone(ai.allowedMotifs),
    maxPassagesPerSave: ai.maxPassagesPerSave,
    ...(ai.interactionMode === 'explore' ? { interactionMode: 'explore' } : {}),
    scope: 'save',
    terminal: true,
    creationMode: ai.mode
  };
}

function authorCandidate(blueprint) {
  return {
    passageKey: blueprint.passageKey,
    theme: blueprint.theme,
    titleSuffix: blueprint.titleSuffix,
    parentSceneId: blueprint.parentSceneId,
    dimension: blueprint.dimension,
    scope: 'save',
    terminal: true,
    evidenceRefs: clone(blueprint.evidenceRefs),
    motifs: clone(blueprint.motifs),
    atmosphere: blueprint.atmosphere
  };
}

function machineTitle(blueprint) {
  return `${blueprint?.theme || '游境'}·${blueprint?.titleSuffix || '回音'}`;
}

function discoveryProfile(source = {}, fallback = {}) {
  const displayName = typeof source.displayName === 'string' ? source.displayName.trim() : '';
  return {
    displayName,
    title: displayName || source.title || machineTitle({ ...fallback, ...source }),
    discoveryMode: ['open', 'observe', 'explore'].includes(source.discoveryMode) ? source.discoveryMode : 'open',
    entryPrompt: typeof source.entryPrompt === 'string' ? source.entryPrompt.trim() : '',
    clues: Array.isArray(source.clues) ? clone(source.clues) : []
  };
}

function deriveAiDiscoveryProfile(candidate) {
  const clues = [...(candidate?.motifs || []), machineTitle(candidate || {}), candidate?.dimension || '']
    .map(value => String(value || '').trim())
    .filter(Boolean)
    .map(value => Array.from(value).slice(0, 12).join(''));
  return {
    displayName: '',
    title: machineTitle(candidate || {}),
    discoveryMode: 'explore',
    entryPrompt: '',
    clues: [...new Set(clues)].slice(0, 8)
  };
}

function decoratePassage(passage, source, fallback = {}) {
  const profile = discoveryProfile(source, { ...fallback, ...(passage || {}) });
  const interactionMode = ['terminal', 'explore'].includes(source?.interactionMode)
    ? source.interactionMode
    : (['terminal', 'explore'].includes(fallback?.interactionMode) ? fallback.interactionMode : 'terminal');
  return {
    ...(passage || {}),
    interactionMode,
    title: profile.title,
    displayName: profile.displayName,
    discoveryMode: profile.discoveryMode,
    entryPrompt: profile.entryPrompt,
    clues: clone(profile.clues)
  };
}

function authorPolicy(context, blueprint) {
  return {
    policyId: context.policyId,
    gameId: context.gameId,
    parentSceneId: context.parentSceneId,
    allowedDimensions: [blueprint.dimension],
    allowedThemes: [blueprint.theme],
    allowedMotifs: clone(blueprint.motifs),
    maxPassagesPerSave: 0,
    scope: 'save',
    terminal: true,
    creationMode: 'author'
  };
}

function validateAuthorBlueprint(context, blueprint, evidence) {
  const candidate = authorCandidate({ ...blueprint, parentSceneId: context.parentSceneId });
  const passage = decoratePassage(
    validateCandidate(candidate, authorPolicy(context, candidate), evidence),
    blueprint,
    candidate
  );
  return { candidate, passage };
}

function deterministicAuthorIds(context, saveId, passageKey) {
  const base = [saveId, context.parentSceneId, passageKey, context.designDigest];
  const blueprintHash = crypto.createHash('sha256')
    .update(JSON.stringify(['author', ...base]), 'utf8').digest('hex').slice(0, 32);
  const requestHash = crypto.createHash('sha256')
    .update(JSON.stringify(['author-template', ...base]), 'utf8').digest('hex').slice(0, 32);
  const activationHash = crypto.createHash('sha256')
    .update(JSON.stringify(['author-activation', ...base]), 'utf8').digest('hex').slice(0, 32);
  return {
    blueprintId: `blueprint-${blueprintHash}`,
    requestId: `author-template-${requestHash}`,
    activationId: `activation-${activationHash}`
  };
}

function originOf(record) {
  return record?.origin === 'author' ? 'author' : 'ai_save';
}

function isSceneContractRecord(record) {
  return Number(record?.contractVersion || 0) >= CONTRACT_VERSION || Boolean(record?.designDigest);
}

module.exports = {
  DIMENSIONS,
  TITLE_SUFFIXES,
  ATMOSPHERES,
  CONTRACT_VERSION,
  clone,
  designDigest,
  stableInternalPolicyId,
  normalizeRealmDesign,
  resolveDesign,
  aiPolicy,
  authorCandidate,
  machineTitle,
  discoveryProfile,
  deriveAiDiscoveryProfile,
  decoratePassage,
  authorPolicy,
  validateAuthorBlueprint,
  deterministicAuthorIds,
  originOf,
  isSceneContractRecord
};
