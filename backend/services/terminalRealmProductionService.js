'use strict';

const crypto = require('crypto');
const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
const blueprintLogger = require('./terminalRealmBlueprintLogger');
const {
  TerminalRealmBlueprintError,
  validateCandidate,
  evidenceDigest,
  callRealAi
} = require('./terminalRealmBlueprintService');
const { deriveLocalRealmId, stableKey, TERMINAL_REPLY } = require('./terminalRealmService');
const {
  CONTRACT_VERSION,
  resolveDesign,
  aiPolicy,
  authorPolicy,
  validateAuthorBlueprint,
  deterministicAuthorIds,
  originOf,
  isSceneContractRecord,
  discoveryProfile,
  deriveAiDiscoveryProfile,
  decoratePassage
} = require('./terminalRealmDesign');
const { TerminalRealmBeadService } = require('./terminalRealmBeadService');
const { deriveRealmBeadEntryId } = require('./terminalRealmNarrative');
const { TerminalRealmDiscoveryService, DISCOVERY_COLLECTION } = require('./terminalRealmDiscoveryService');
const { TerminalRealmExplorationService, MAX_EXPLORATION_TURNS } = require('./terminalRealmExplorationService');

const BLUEPRINT_COLLECTION = 'terminal_blueprints';
const REALM_COLLECTION = 'terminal_realms';
const QUOTA_COLLECTION = 'terminal_realm_quotas';
const SOURCE_REFS = ['description', 'sixViews', 'history', 'children'];
const GENERATE_FIELDS = ['userId', 'saveId', 'parentSceneId', 'requestId'];
const LEGACY_GENERATE_FIELDS = ['userId', 'saveId', 'parentSceneId', 'policyId', 'requestId'];
const REALM_INPUT_FIELDS = ['userId', 'saveId', 'parentSceneId', 'passageKey'];

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

function newId(prefix) {
  return `${prefix}-${crypto.randomBytes(12).toString('hex')}`;
}

function exploreTargetKey({ userId, saveId, parentSceneId, dimension, designDigest }) {
  return crypto.createHash('sha256')
    .update(JSON.stringify(['explore', CONTRACT_VERSION, userId, saveId, parentSceneId, dimension, designDigest || '']), 'utf8')
    .digest('hex');
}

function exploreTargetBlueprintId(targetKey) {
  return `blueprint-${crypto.createHash('sha256').update(targetKey, 'utf8').digest('hex').slice(0, 32)}`;
}

function assertExactKeys(value, allowed, label) {
  if (!isPlainObject(value)) throw new TerminalRealmProductionError(`${label} 必须是对象`, 'INVALID_REQUEST', 400);
  const keys = Object.keys(value).sort();
  const expected = [...allowed].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new TerminalRealmProductionError(`${label} 字段必须严格为 ${allowed.join(',')}`, 'INVALID_REQUEST_FIELDS', 400);
  }
}

function assertNonEmptyString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TerminalRealmProductionError(`${field} 必须是非空字符串`, 'INVALID_REQUEST', 400);
  }
}

class TerminalRealmProductionError extends Error {
  constructor(message, code, status = 400, details = {}) {
    super(message);
    this.name = 'TerminalRealmProductionError';
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

function asProductionError(error, fallbackMessage, fallbackCode, fallbackStatus = 500, details = {}) {
  if (error instanceof TerminalRealmProductionError) return error;
  if (error instanceof TerminalRealmBlueprintError) {
    return new TerminalRealmProductionError(error.message, error.code, error.status, {
      blueprintId: error.blueprintId,
      artifact: error.artifact,
      ...details
    });
  }
  return new TerminalRealmProductionError(
    fallbackMessage || error?.message || '终态游境服务失败',
    error?.code || fallbackCode,
    error?.status || fallbackStatus,
    details
  );
}

function legacyPolicyFor(policyId) {
  const policy = require('./terminalRealmBlueprintService').POLICIES.get(policyId);
  if (!policy) throw new TerminalRealmProductionError('未知作者授权 policy', 'POLICY_NOT_FOUND', 404);
  return clone(policy);
}

function digestForRequest(input, policy) {
  if (input.designDigest || policy.designDigest) {
    return evidenceDigest({
      ...(input.actionType ? { actionType: input.actionType } : {}),
      ...(input.dimension ? { dimension: input.dimension } : {}),
      saveId: input.saveId,
      parentSceneId: input.parentSceneId,
      designDigest: input.designDigest || policy.designDigest,
      authorization: policy
    });
  }
  return evidenceDigest({
    saveId: input.saveId,
    parentSceneId: input.parentSceneId,
    policyId: input.policyId,
    authorization: policy
  });
}

async function defaultResolveDesign(models, { gameId, parentSceneId }) {
  const scene = await models.Scene.findOne({
    gameId,
    sceneId: parentSceneId,
    deprecated: { $ne: true }
  }).select('sceneId gameId realmDesign').lean();
  if (!scene) throw new TerminalRealmProductionError('公共 Scene 不存在', 'PUBLIC_SCENE_NOT_FOUND', 404);
  return resolveDesign(scene, { gameId, parentSceneId });
}

function projectSixViews(scene) {
  return (Array.isArray(scene.sixViews) ? scene.sixViews : []).map(view => ({
    dimension: typeof view?.dimension === 'string' ? view.dimension : '',
    description: typeof view?.description === 'string' ? view.description : ''
  }));
}

async function defaultResolveOwnedSave(models, { userId, saveId }) {
  const owned = await models.UserSave.findOne({ _id: saveId, userId })
    .select('_id userId gameId')
    .lean();
  if (!owned || !owned.gameId) return null;
  return { saveId: String(owned._id), userId: owned.userId, gameId: owned.gameId };
}

async function defaultProjectEvidence(models, { gameId, parentSceneId }) {
  const scene = await models.Scene.findOne({
    gameId,
    sceneId: parentSceneId,
    deprecated: { $ne: true }
  }).select('description sixViews sixViewPrompt historicalAura').lean();
  if (!scene) throw new TerminalRealmProductionError('公共 Scene 不存在', 'PUBLIC_SCENE_NOT_FOUND', 404);
  const children = await models.Scene.find({
    gameId,
    parentRef: parentSceneId,
    deprecated: { $ne: true }
  }).select('sceneId sceneName -_id').sort({ sceneId: 1 }).lean();
  const sixViewPrompt = scene.sixViewPrompt === 'on' ? 'on' : 'off';
  const publicSixViews = projectSixViews(scene);
  return {
    gameId,
    description: typeof scene.description === 'string' ? scene.description : '',
    sixViews: sixViewPrompt === 'on' ? publicSixViews : [],
    sixViewPrompt,
    history: typeof scene.historicalAura?.description === 'string' ? scene.historicalAura.description : '',
    children: children.map(child => ({
      sceneId: typeof child.sceneId === 'string' ? child.sceneId : '',
      sceneName: typeof child.sceneName === 'string' ? child.sceneName : ''
    })),
    unknowns: [],
    sourceRefs: [...SOURCE_REFS]
  };
}

function publicBlueprint(record) {
  if (!record) return null;
  return {
    blueprintId: record.blueprintId,
    requestId: record.requestId,
    requestDigest: record.requestDigest,
    userId: record.userId,
    saveId: record.saveId,
    gameId: record.gameId,
    policyId: record.policyId,
    parentSceneId: record.parentSceneId,
    status: record.status,
    themeSource: record.themeSource || null,
    candidate: clone(record.candidate),
    passage: clone(record.passage),
    motifs: clone(record.motifs || []),
    atmosphere: record.atmosphere || null,
    evidenceDigest: record.evidenceDigest,
    origin: originOf(record),
    contractVersion: record.contractVersion || 1,
    designDigest: record.designDigest || '',
    realmId: record.realmId || null,
    activationId: record.activationId || null,
    activationState: record.activationState || 'none',
    createdAt: record.createdAt,
    activatedAt: record.activatedAt || null,
    rejectedReason: record.rejectedReason || null
  };
}

function publicRealm(record, action = 'read', extra = {}) {
  if (!record) return null;
  const sealed = record.status === 'sealed';
  const exploring = record.status === 'exploring';
  const passage = clone(record.passage);
  const interactionMode = exploring || passage?.interactionMode === 'explore' ? 'explore' : 'terminal';
  return {
    action,
    mode: sealed ? 'revisit' : (exploring ? 'realm' : 'latent'),
    state: sealed ? 'revisit' : (exploring ? 'exploring' : 'latent'),
    persistentState: record.status,
    localRealmId: record.localRealmId,
    saveId: record.saveId,
    userId: record.userId,
    gameId: record.gameId,
    parentSceneId: record.parentSceneId,
    passageKey: record.passageKey,
    passageId: record.passageKey,
    passage,
    blueprintId: record.blueprintId,
    activationId: record.activationId,
    sealedText: sealed ? record.sealedText : null,
    interactionMode,
    exploration: exploring ? clone(record.exploration || { openingText: '', turns: [], updatedAt: null }) : null,
    sourceRefs: clone(record.evidence?.sourceRefs || []),
    evidenceDigest: record.evidenceDigest,
    origin: originOf(record),
    contractVersion: record.contractVersion || 1,
    designDigest: record.designDigest || '',
    realmBeadStatus: record.realmBeadStatus || null,
    realmBeadEntryId: record.realmBeadEntryId || null,
    generationState: record.generationState,
    generationAttempt: record.generationAttempt || 0,
    lastGenerationError: record.lastGenerationError || null,
    terminal: true,
    ...extra
  };
}

function noPassage(input, action = 'read') {
  return {
    action,
    mode: 'no_passage',
    state: 'no_passage',
    persistentState: 'no_passage',
    localRealmId: null,
    saveId: input.saveId,
    userId: input.userId,
    parentSceneId: input.parentSceneId,
    passageKey: input.passageKey,
    passageId: input.passageKey,
    passage: null,
    sealedText: null,
    sourceRefs: [],
    terminal: true,
    view: 'parent'
  };
}

function buildSealedText({ passage, evidence, motifs = [], atmosphere = '' }) {
  // sealedText 只承载玩家叙事；blueprint/digest/motifs/activated 等技术字段留在内部记录。
  // 本函数只影响新封存；既有 sealed 记录永不回填改写。
  const lines = [`【${passage.title}】`, evidence.description || ''];
  if (evidence.history) lines.push(evidence.history);
  for (const view of evidence.sixViews || []) lines.push(`六观·${view.dimension}：${view.description}`);
  for (const child of evidence.children || []) lines.push(`旧迹相连：${child.sceneName}`);
  lines.push('此境已到终态；此后只读，不再增象。');
  return lines.join('\n');
}

function defaultDirtyMarker(collectionName) {
  // 自动测试不得把 memory Mongo 的内容写进生产 backend/data。
  if (process.env.NODE_ENV === 'test' || (require('mongoose').connection.name || '').endsWith('_test')) return;
  require('./backupService').markDirty(collectionName);
}

class TerminalRealmProductionService {
  constructor(options = {}) {
    this.models = options.models || require('../models');
    this.logger = options.logger || blueprintLogger;
    this.instanceId = options.instanceId || `${process.pid}:${crypto.randomBytes(6).toString('hex')}`;
    this.workLeaseMs = options.workLeaseMs ?? 90000;
    this.generationLeaseMs = options.generationLeaseMs ?? 30000;
    this.heartbeats = options.heartbeats !== false;
    this.resolveOwnedSave = options.resolveOwnedSave || (input => defaultResolveOwnedSave(this.models, input));
    this.projectEvidence = options.projectEvidence || (input => defaultProjectEvidence(this.models, input));
    this.resolveDesign = options.resolveDesign || (input => defaultResolveDesign(this.models, input));
    this.aiCaller = options.aiCaller || callRealAi;
    this.generator = options.generator || buildSealedText;
    this.exploration = options.exploration || new TerminalRealmExplorationService(options.explorationOptions);
    this.explorationAiCaller = options.explorationAiCaller || (args => this.exploration.generate(args));
    this.markDirty = options.markDirty || defaultDirtyMarker;
    this.hooks = options.hooks || {};
    this.realmBeads = options.realmBeads || new TerminalRealmBeadService({
      models: this.models,
      record: options.realmBeadRecord,
      markDirty: this.markDirty,
      hooks: this.hooks
    });
    this.discoveries = options.discoveries || new TerminalRealmDiscoveryService({
      models: this.models,
      markDirty: this.markDirty,
      hooks: this.hooks
    });
  }

  async _mark(...collections) {
    for (const collection of new Set(collections)) {
      try {
        await this.markDirty(collection);
      } catch (error) {
        Logger.warn(`[TerminalRealmProduction] dirty 标记失败 ${collection}: ${error.message}`);
      }
    }
  }

  _log(event) {
    try { return this.logger.append(event); } catch (_) { return false; }
  }

  async _ownedSave(input) {
    const owned = await this.resolveOwnedSave({ userId: input.userId, saveId: input.saveId });
    if (!owned || owned.userId !== input.userId || owned.saveId !== input.saveId || !owned.gameId) {
      throw new TerminalRealmProductionError('存档不存在或不属于当前用户', 'OWNED_SAVE_NOT_FOUND', 404);
    }
    return owned;
  }

  async _ownedBlueprint(blueprintId, userId) {
    assertNonEmptyString(blueprintId, 'blueprintId');
    const record = await this.models.TerminalBlueprint.findOne({ blueprintId }).lean();
    if (!record || record.userId !== userId) {
      throw new TerminalRealmProductionError('图纸不存在或不属于当前用户', 'BLUEPRINT_NOT_FOUND', 404);
    }
    const owned = await this._ownedSave({ userId, saveId: record.saveId });
    if (owned.gameId !== record.gameId) {
      throw new TerminalRealmProductionError('存档不存在或不属于当前用户', 'OWNED_SAVE_NOT_FOUND', 404);
    }
    return { record, owned };
  }

  _assertGenerateInput(input) {
    const fields = this._legacyRollback() ? LEGACY_GENERATE_FIELDS : GENERATE_FIELDS;
    assertExactKeys(input, fields, 'generate');
    for (const field of fields) assertNonEmptyString(input[field], field);
  }

  _legacyRollback() {
    return process.env.TERMINAL_REALM_LEGACY_POLICY_ROLLBACK === '1';
  }

  _assertRecordReadableByCurrentContract(record, { generating = false } = {}) {
    if (this._legacyRollback()) {
      if (isSceneContractRecord(record)) {
        throw new TerminalRealmProductionError(
          'Scene candidate 不得交给旧代码 POLICIES 服务；请再次前滚后续做',
          'SCENE_CANDIDATE_REQUIRES_CUTOVER',
          409,
          { blueprintId: record.blueprintId }
        );
      }
      return;
    }
    if (!isSceneContractRecord(record)) {
      throw new TerminalRealmProductionError(
        generating
          ? '旧 generating 已越过代码 POLICIES 切换点；旧 Worker 保持 fenced'
          : '跨切换的同 requestId 必须换新 requestId；可映射 legacy candidate 应先由迁移脚本补 designDigest',
        generating ? 'LEGACY_EXPLORE_CUTOVER' : 'LEGACY_REQUEST_REQUIRES_NEW_ID',
        409,
        { blueprintId: record.blueprintId }
      );
    }
  }

  _policyForRecord(record) {
    if (this._legacyRollback()) return legacyPolicyFor(record.policyId);
    this._assertRecordReadableByCurrentContract(record);
    if (!record.policySnapshot) {
      throw new TerminalRealmProductionError('Scene 图纸缺少服务端授权快照', 'LEGACY_POLICY_CUTOVER', 409);
    }
    return clone(record.policySnapshot);
  }

  async _markLegacyCandidateForExplore(record) {
    if (!record || this._legacyRollback() || isSceneContractRecord(record) || record.status === 'generating') return record;
    if (record.rejectedReason === 'LEGACY_EXPLORE_CUTOVER') return record;
    const updated = await this.models.TerminalBlueprint.findOneAndUpdate({
      _id: record._id,
      rejectedReason: { $ne: 'LEGACY_EXPLORE_CUTOVER' }
    }, {
      $set: { rejectedReason: 'LEGACY_EXPLORE_CUTOVER', lastWorkError: 'LEGACY_EXPLORE_CUTOVER' }
    }, { new: true }).lean();
    await this._mark(BLUEPRINT_COLLECTION);
    return updated || { ...record, rejectedReason: 'LEGACY_EXPLORE_CUTOVER', lastWorkError: 'LEGACY_EXPLORE_CUTOVER' };
  }

  async generate(input, internal = {}) {
    this._assertGenerateInput(input);
    const owned = await this._ownedSave(input);
    const prior = await this.models.TerminalBlueprint.findOne({
      userId: input.userId,
      requestId: input.requestId
    }).sort({ createdAt: 1 }).lean();
    if (prior) {
      await this._markLegacyCandidateForExplore(prior);
      this._assertRecordReadableByCurrentContract(prior, { generating: prior.status === 'generating' });
    }
    if (prior && (prior.saveId !== input.saveId
        || prior.parentSceneId !== input.parentSceneId
        || (this._legacyRollback() && prior.policyId !== input.policyId))) {
      throw new TerminalRealmProductionError(
        '同 requestId 的请求体或授权参数已变化',
        'IDEMPOTENCY_PAYLOAD_MISMATCH',
        409,
        { blueprintId: prior.blueprintId }
      );
    }
    let designContext = null;
    let policy;
    if (this._legacyRollback()) {
      policy = legacyPolicyFor(input.policyId);
    } else {
      designContext = await this.resolveDesign({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
      if (!designContext) {
        throw new TerminalRealmProductionError('Scene 未配置 realmDesign', 'REALM_DESIGN_NOT_CONFIGURED', 404);
      }
      if (designContext.design.aiPolicy.mode === 'assist') {
        throw new TerminalRealmProductionError('assist 只产作者预览候选，不得走 save_auto 激活', 'ASSIST_CANNOT_SAVE_AUTO', 409);
      }
      if (designContext.design.aiPolicy.mode !== 'save_auto') {
        throw new TerminalRealmProductionError('Scene.aiPolicy 未开启 save_auto', 'AI_POLICY_DISABLED', 403);
      }
      policy = { ...aiPolicy(designContext), designDigest: designContext.designDigest };
      if (internal.explore) {
        if (!designContext.design.aiPolicy.allowedDimensions.includes(internal.dimension)) {
          throw new TerminalRealmProductionError('探寻维度未获作者授权', 'DIMENSION_NOT_ALLOWED', 403);
        }
        // explore 的 dimension 只能收窄授权集合；AI candidate 必须逐字一致。
        policy.allowedDimensions = [internal.dimension];
      }
    }
    if (owned.gameId !== policy.gameId || input.parentSceneId !== policy.parentSceneId
        || input.parentSceneId.startsWith('local-realm-')) {
      throw new TerminalRealmProductionError('场景或书籍未获作者授权', 'PARENT_SCENE_NOT_AUTHORIZED', 403);
    }
    const requestDigest = digestForRequest({
      ...input,
      ...(internal.explore ? { actionType: 'explore', dimension: internal.dimension } : {}),
      designDigest: designContext?.designDigest || ''
    }, policy);
    const existing = prior;
    if (existing) {
      if (existing.requestDigest !== requestDigest) {
        throw new TerminalRealmProductionError(
          '同 requestId 的请求体或授权参数已变化',
          'IDEMPOTENCY_PAYLOAD_MISMATCH',
          409,
          { blueprintId: existing.blueprintId }
        );
      }
      return this._resumeGenerate(existing, policy);
    }

    const evidence = await this.projectEvidence({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
    const now = new Date();
    const targetKey = internal.explore
      ? exploreTargetKey({
        userId: input.userId,
        saveId: input.saveId,
        parentSceneId: input.parentSceneId,
        dimension: internal.dimension,
        designDigest: designContext?.designDigest || ''
      })
      : '';
    const base = {
      blueprintId: internal.explore ? exploreTargetBlueprintId(targetKey) : newId('blueprint'),
      requestId: input.requestId,
      requestDigest,
      userId: input.userId,
      saveId: input.saveId,
      gameId: owned.gameId,
      parentSceneId: input.parentSceneId,
      policyId: policy.policyId,
      origin: 'ai_save',
      themeSource: 'ai',
      contractVersion: designContext ? CONTRACT_VERSION : 1,
      designDigest: designContext?.designDigest || '',
      policySnapshot: clone(policy),
      designSnapshot: clone(designContext?.design || null),
      status: 'generating',
      candidate: null,
      passage: null,
      motifs: [],
      atmosphere: '',
      evidence: clone(evidence),
      evidenceDigest: evidenceDigest(evidence),
      realmId: null,
      rejectedReason: '',
      workOwner: this.instanceId,
      workLeaseUntil: new Date(now.getTime() + this.workLeaseMs),
      workClaimToken: newId('work'),
      exploreTargetKey: targetKey,
      exploreTargetActive: internal.explore === true,
      activationId: null,
      activationState: 'none',
      lastWorkError: '',
      activatedAt: null
    };
    let created;
    try {
      if (internal.explore) {
        // rejected 记录保留审计但允许新 requestId 原目标重开；不得让确定性 blueprintId 变成永久死锁。
        created = await this.models.TerminalBlueprint.findOneAndUpdate({
          blueprintId: base.blueprintId,
          exploreTargetKey: targetKey,
          exploreTargetActive: false,
          status: 'rejected'
        }, { $set: base }, { new: true });
      }
      if (!created) created = await this.models.TerminalBlueprint.create(base);
      await this._mark(BLUEPRINT_COLLECTION);
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const concurrent = await this.models.TerminalBlueprint.findOne({
        userId: input.userId,
        requestId: input.requestId
      }).sort({ createdAt: 1 }).lean();
      if (!concurrent && internal.explore) {
        throw new TerminalRealmProductionError(
          '同目标已有在办探索，加入既有结果而非重复出图',
          'EXPLORE_TARGET_BUSY',
          409,
          { exploreTargetKey: targetKey }
        );
      }
      if (!concurrent) throw error;
      if (concurrent.requestDigest !== requestDigest) {
        throw new TerminalRealmProductionError(
          '同 requestId 的请求体或授权参数已变化',
          'IDEMPOTENCY_PAYLOAD_MISMATCH',
          409,
          { blueprintId: concurrent.blueprintId }
        );
      }
      return this._resumeGenerate(concurrent, policy);
    }
    this._log({
      blueprintId: base.blueprintId,
      saveId: base.saveId,
      parentSceneId: base.parentSceneId,
      policyId: base.policyId,
      stage: '图纸-接收',
      result: 'started',
      reasonCode: null,
      durationMs: 0,
      evidenceDigest: base.evidenceDigest
    });
    probe('图纸-接收', `档=${base.saveId} 场景=${base.parentSceneId} policy=${base.policyId} 结果=started`);
    return this._runAiWorker(created.toObject(), policy);
  }

  async _resumeGenerate(record, policy) {
    this._assertRecordReadableByCurrentContract(record, { generating: record.status === 'generating' });
    if (record.status !== 'generating') return publicBlueprint(record);
    const now = new Date();
    const token = newId('work');
    const claimed = await this.models.TerminalBlueprint.findOneAndUpdate({
      _id: record._id,
      status: 'generating',
      $or: [
        { workClaimToken: { $in: ['', null] } },
        { workLeaseUntil: { $lte: now } }
      ]
    }, {
      $set: {
        workOwner: this.instanceId,
        workClaimToken: token,
        workLeaseUntil: new Date(now.getTime() + this.workLeaseMs),
        exploreTargetActive: Boolean(record.exploreTargetKey),
        lastWorkError: ''
      }
    }, { new: true }).lean();
    if (!claimed) {
      const current = await this.models.TerminalBlueprint.findById(record._id).lean();
      return publicBlueprint(current || record);
    }
    await this._mark(BLUEPRINT_COLLECTION);
    return this._runAiWorker(claimed, policy);
  }

  _startWorkHeartbeat(record) {
    if (!this.heartbeats) return () => {};
    const timer = setInterval(async () => {
      try {
        if (this.models.TerminalBlueprint.db.readyState !== 1) return;
        await this.models.TerminalBlueprint.updateOne({
          _id: record._id,
          status: 'generating',
          workClaimToken: record.workClaimToken
        }, {
          $set: { workLeaseUntil: new Date(Date.now() + this.workLeaseMs) }
        });
      } catch (error) {
        Logger.warn(`[TerminalRealmProduction] AI work lease 续期失败: ${error.message}`);
      }
    }, Math.max(20, Math.floor(this.workLeaseMs / 3)));
    timer.unref?.();
    return () => clearInterval(timer);
  }

  async _runAiWorker(record, policy) {
    this._assertRecordReadableByCurrentContract(record, { generating: true });
    const stopHeartbeat = this._startWorkHeartbeat(record);
    const startedAt = Date.now();
    let aiResult = null;
    let parsedResponse = null;
    let malformed = false;
    let outcomeError = null;
    try {
      aiResult = await this.aiCaller({
        userId: record.userId,
        policy,
        evidence: clone(record.evidence),
        blueprintId: record.blueprintId
      });
      const rawResponse = String(aiResult?.rawResponse ?? '');
      try {
        parsedResponse = JSON.parse(rawResponse);
      } catch (_) {
        malformed = true;
        outcomeError = new TerminalRealmProductionError('AI 图纸不是可解析 JSON', 'INVALID_AI_JSON', 400);
      }
    } catch (error) {
      outcomeError = asProductionError(error, '真实 AI 图纸调用失败', 'AI_CALL_FAILED', 502);
    }

    let passage = null;
    if (!outcomeError) {
      try {
        const validatedPassage = validateCandidate(parsedResponse, policy, record.evidence);
        // 只有正式观签 explore 的新 AI 图纸附 explore；旧 generate 内部回归保持 legacy open 兼容。
        passage = record.exploreTargetKey
          ? decoratePassage(validatedPassage, deriveAiDiscoveryProfile(parsedResponse), parsedResponse)
          : validatedPassage;
      } catch (error) {
        outcomeError = asProductionError(error, 'AI 图纸校验失败', 'BLUEPRINT_REJECTED', 400);
      }
    }

    const clearClaim = {
      workOwner: '',
      workClaimToken: '',
      workLeaseUntil: null
    };
    const update = outcomeError ? {
      status: 'rejected',
      exploreTargetActive: false,
      candidate: clone(parsedResponse),
      passage: null,
      motifs: [],
      atmosphere: '',
      rejectedReason: outcomeError.code || 'BLUEPRINT_REJECTED',
      lastWorkError: outcomeError.message,
      ...clearClaim
    } : {
      status: 'candidate',
      candidate: clone(parsedResponse),
      passage: clone(passage),
      motifs: clone(parsedResponse.motifs),
      atmosphere: parsedResponse.atmosphere,
      rejectedReason: '',
      lastWorkError: '',
      ...clearClaim
    };
    let saved;
    try {
      saved = await this.models.TerminalBlueprint.findOneAndUpdate({
        _id: record._id,
        status: 'generating',
        workClaimToken: record.workClaimToken
      }, { $set: update }, { new: true }).lean();
    } finally {
      stopHeartbeat();
    }
    if (!saved) {
      throw new TerminalRealmProductionError(
        '旧 AI Worker 的晚到结果已被 fencing 拒绝',
        'WORK_CLAIM_FENCED',
        409,
        { blueprintId: record.blueprintId }
      );
    }
    await this._mark(BLUEPRINT_COLLECTION);

    const rawResponse = String(aiResult?.rawResponse ?? outcomeError?.artifact?.rawResponse ?? '');
    const artifactInput = outcomeError?.artifact || {
      rawResponse,
      parsedResponse: malformed ? null : parsedResponse,
      malformed,
      provider: aiResult?.provider,
      model: aiResult?.model,
      requestedModel: aiResult?.requestedModel ?? aiResult?.model,
      timeoutMs: aiResult?.timeoutMs,
      finishReason: aiResult?.finishReason
    };
    const artifact = this.logger.writeArtifact({ blueprintId: record.blueprintId, ...artifactInput });
    const responseHash = blueprintLogger.responseHash(rawResponse);
    const responseBytes = blueprintLogger.responseBytes(rawResponse);
    this._log({
      blueprintId: record.blueprintId,
      saveId: record.saveId,
      parentSceneId: record.parentSceneId,
      policyId: record.policyId,
      stage: outcomeError ? '图纸-拒绝' : '图纸-校验',
      result: outcomeError ? 'rejected' : 'candidate',
      reasonCode: outcomeError?.code || null,
      durationMs: Date.now() - startedAt,
      evidenceDigest: record.evidenceDigest,
      passageKey: parsedResponse?.passageKey,
      responseHash,
      responseBytes,
      provider: aiResult?.provider,
      model: aiResult?.model,
      timeoutMs: aiResult?.timeoutMs,
      finishReason: aiResult?.finishReason
    });
    probe('图纸-校验', `档=${record.saveId} key=${parsedResponse?.passageKey || ''} 结果=${outcomeError ? 'rejected' : 'candidate'} theme=${parsedResponse?.theme || ''} 维度=${parsedResponse?.dimension || ''}`);
    if (!artifact.ok) {
      this._log({
        blueprintId: record.blueprintId,
        saveId: record.saveId,
        parentSceneId: record.parentSceneId,
        policyId: record.policyId,
        stage: '图纸-侦察',
        result: 'artifact_write_failed',
        reasonCode: artifact.reason,
        durationMs: Date.now() - startedAt,
        evidenceDigest: record.evidenceDigest,
        responseHash,
        responseBytes
      });
    }
    if (outcomeError) {
      outcomeError.blueprintId = record.blueprintId;
      throw outcomeError;
    }
    return publicBlueprint(saved);
  }

  async blueprintState({ blueprintId, userId }) {
    assertExactKeys({ blueprintId, userId }, ['blueprintId', 'userId'], 'state');
    const { record } = await this._ownedBlueprint(blueprintId, userId);
    if (this._legacyRollback()) this._assertRecordReadableByCurrentContract(record);
    return publicBlueprint(record);
  }

  _assertRealmInput(input) {
    assertExactKeys(input, REALM_INPUT_FIELDS, 'request');
    for (const field of REALM_INPUT_FIELDS) assertNonEmptyString(input[field], field);
  }

  async _ownedRealm(input, { allowMessage = false } = {}) {
    if (allowMessage) {
      const fields = Object.prototype.hasOwnProperty.call(input || {}, 'message')
        ? [...REALM_INPUT_FIELDS, 'message']
        : REALM_INPUT_FIELDS;
      assertExactKeys(input, fields, 'request');
      for (const field of REALM_INPUT_FIELDS) assertNonEmptyString(input[field], field);
      if (Object.prototype.hasOwnProperty.call(input, 'message') && typeof input.message !== 'string') {
        throw new TerminalRealmProductionError('message 必须是字符串', 'INVALID_REQUEST', 400);
      }
    } else {
      this._assertRealmInput(input);
    }
    const owned = await this._ownedSave(input);
    const realm = await this.models.TerminalRealm.findOne({
      saveId: input.saveId,
      userId: input.userId,
      parentSceneId: input.parentSceneId,
      passageKey: input.passageKey
    }).lean();
    return { owned, realm };
  }

  _realmNeedsDiscovery(realm) {
    return ['observe', 'explore'].includes(realm?.passage?.discoveryMode || 'open');
  }

  async _hasRealmDiscovery(realm) {
    if (!this._realmNeedsDiscovery(realm)) return true;
    const rows = await this.discoveries.list({
      userId: realm.userId,
      saveId: realm.saveId,
      parentSceneId: realm.parentSceneId,
      origin: originOf(realm),
      passageKeys: [realm.passageKey]
    });
    return rows.length > 0;
  }

  async _assertRealmDiscovered(realm) {
    if (!realm || !(await this._hasRealmDiscovery(realm))) {
      throw new TerminalRealmProductionError(
        '该游境尚未完成发现；请先补完成对应观察或探寻',
        'REALM_DISCOVERY_REQUIRED',
        409,
        { realmId: realm?.localRealmId }
      );
    }
  }

  async available(input) {
    assertExactKeys(input, ['userId', 'saveId', 'parentSceneId'], 'available');
    for (const field of ['userId', 'saveId', 'parentSceneId']) assertNonEmptyString(input[field], field);
    const owned = await this._ownedSave(input);
    const context = await this.resolveDesign({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
    const realms = await this.models.TerminalRealm.find({
      userId: input.userId,
      saveId: input.saveId,
      parentSceneId: input.parentSceneId,
      status: { $in: ['activated', 'exploring', 'sealed'] }
    }).lean();
    const byPassage = new Map();
    const realmDiscoveries = await this.discoveries.list({
      userId: input.userId,
      saveId: input.saveId,
      parentSceneId: input.parentSceneId
    });
    const discoveredRealms = new Set(realmDiscoveries.map(item => `${item.origin}|${item.passageKey}`));
    for (const realm of realms) {
      if (this._realmNeedsDiscovery(realm) && !discoveredRealms.has(`${originOf(realm)}|${realm.passageKey}`)) continue;
      byPassage.set(realm.passageKey, {
        passageKey: realm.passageKey,
        title: realm.passage?.title || realm.passageKey,
        dimension: realm.passage?.dimension || '',
        origin: originOf(realm),
        status: realm.status,
        hasSealedRealm: realm.status === 'sealed'
      });
    }
    const blueprints = (context?.design?.authorBlueprints || []).filter(item => item.enabled);
    const discoveries = realmDiscoveries.filter(item => item.origin === 'author');
    const discovered = new Set(discoveries.map(item => item.passageKey));
    for (const blueprint of blueprints) {
      if (byPassage.has(blueprint.passageKey)) continue;
      const profile = discoveryProfile(blueprint);
      if (profile.discoveryMode !== 'open' && !discovered.has(blueprint.passageKey)) continue;
      byPassage.set(blueprint.passageKey, {
        passageKey: blueprint.passageKey,
        title: profile.title,
        dimension: blueprint.dimension,
        origin: 'author',
        status: 'available',
        hasSealedRealm: false
      });
    }
    return [...byPassage.values()].sort((a, b) => a.passageKey.localeCompare(b.passageKey));
  }

  async _publicView({ gameId, parentSceneId, dimension }) {
    const scene = await this.models.Scene.findOne({
      gameId,
      sceneId: parentSceneId,
      deprecated: { $ne: true }
    }).select('sceneId gameId sixViewPrompt sixViews realmDesign').lean();
    if (!scene) throw new TerminalRealmProductionError('公共 Scene 不存在', 'PUBLIC_SCENE_NOT_FOUND', 404);
    const view = scene.sixViewPrompt === 'on'
      ? projectSixViews(scene).find(item => item.dimension === dimension)
      : null;
    if (!view || !view.description.trim()) {
      throw new TerminalRealmProductionError('维度不属于当前公开六观', 'PUBLIC_SIX_VIEW_NOT_FOUND', 404);
    }
    return { scene, view };
  }

  _safeEntryFromRealm(realm) {
    return {
      passageKey: realm.passageKey,
      title: realm.passage?.title || realm.passageKey,
      dimension: realm.passage?.dimension || '',
      origin: originOf(realm),
      status: realm.status,
      hasSealedRealm: realm.status === 'sealed'
    };
  }

  _safeEntryFromAuthor(blueprint) {
    const profile = discoveryProfile(blueprint);
    return {
      passageKey: blueprint.passageKey,
      title: profile.title,
      dimension: blueprint.dimension,
      origin: 'author',
      status: 'available',
      hasSealedRealm: false
    };
  }

  _signAction(entry) {
    return {
      type: 'enter',
      passageKey: entry.passageKey,
      title: entry.title,
      dimension: entry.dimension,
      status: entry.status,
      hasSealedRealm: entry.hasSealedRealm,
      label: `${entry.hasSealedRealm ? '回访' : (entry.status === 'exploring' ? '续探' : '探入')}·${entry.title}`
    };
  }

  async signs(input) {
    assertExactKeys(input, ['userId', 'saveId', 'parentSceneId'], 'signs');
    for (const field of ['userId', 'saveId', 'parentSceneId']) assertNonEmptyString(input[field], field);
    const owned = await this._ownedSave(input);
    const scene = await this.models.Scene.findOne({
      gameId: owned.gameId,
      sceneId: input.parentSceneId,
      deprecated: { $ne: true }
    }).select('sceneId sixViewPrompt sixViews realmDesign').lean();
    if (!scene) throw new TerminalRealmProductionError('公共 Scene 不存在', 'PUBLIC_SCENE_NOT_FOUND', 404);
    const context = await this.resolveDesign({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
    const [entries, realms, discoveries] = await Promise.all([
      this.available(input),
      this.models.TerminalRealm.find({
        userId: input.userId,
        saveId: input.saveId,
        parentSceneId: input.parentSceneId,
        status: { $in: ['activated', 'exploring', 'sealed'] }
      }).lean(),
      this.discoveries.list({
        userId: input.userId,
        saveId: input.saveId,
        parentSceneId: input.parentSceneId
      })
    ]);
    const discovered = new Set(discoveries.filter(item => item.origin === 'author').map(item => item.passageKey));
    const discoveredRealms = new Set(discoveries.map(item => `${item.origin}|${item.passageKey}`));
    const realmKeys = new Set(realms.map(item => item.passageKey));
    const publicViews = scene.sixViewPrompt === 'on' ? projectSixViews(scene) : [];
    return publicViews.map(view => {
      const dimensionEntries = entries.filter(item => item.dimension === view.dimension);
      const actions = dimensionEntries.map(item => this._signAction(item));
      const authors = (context?.design?.authorBlueprints || []).filter(item => (
        item.enabled && item.dimension === view.dimension && !realmKeys.has(item.passageKey)
      ));
      for (const mode of ['observe', 'explore']) {
        const pending = authors.some(item => (
          (item.discoveryMode || 'open') === mode && !discovered.has(item.passageKey)
        ));
        if (pending && !actions.some(action => action.type === mode)) {
          actions.push({
            type: mode,
            dimension: view.dimension,
            label: mode === 'observe' ? '观后可见' : '循此探寻'
          });
        }
      }
      const pendingExistingRealm = realms.some(realm => (
        realm.passage?.dimension === view.dimension && this._realmNeedsDiscovery(realm)
        && !discoveredRealms.has(`${originOf(realm)}|${realm.passageKey}`)
      ));
      if (pendingExistingRealm && !actions.some(action => action.type === 'explore')) {
        actions.push({ type: 'explore', dimension: view.dimension, label: '循此探寻' });
      }
      if (!authors.length && !dimensionEntries.length && context?.design?.aiPolicy?.mode === 'save_auto'
          && context.design.aiPolicy.allowedDimensions.includes(view.dimension)
          && !actions.some(action => action.type === 'explore')) {
        actions.push({ type: 'explore', dimension: view.dimension, label: '循此探寻' });
      }
      return {
        dimension: view.dimension,
        description: view.description,
        actions
      };
    });
  }

  async observe(input) {
    assertExactKeys(input, ['userId', 'saveId', 'parentSceneId', 'dimension'], 'observe');
    for (const field of ['userId', 'saveId', 'parentSceneId', 'dimension']) assertNonEmptyString(input[field], field);
    const owned = await this._ownedSave(input);
    await this._publicView({ gameId: owned.gameId, parentSceneId: input.parentSceneId, dimension: input.dimension });
    const context = await this.resolveDesign({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
    const targets = (context?.design?.authorBlueprints || []).filter(item => (
      item.enabled && item.dimension === input.dimension && (item.discoveryMode || 'open') === 'observe'
    ));
    for (const blueprint of targets) {
      await this.discoveries.discover({
        userId: input.userId,
        saveId: input.saveId,
        gameId: owned.gameId,
        parentSceneId: input.parentSceneId,
        passageKey: blueprint.passageKey,
        origin: 'author',
        discoveredVia: 'view',
        lastDesignDigest: context.designDigest
      });
    }
    const keys = new Set(targets.map(item => item.passageKey));
    const entries = (await this.available({
      userId: input.userId,
      saveId: input.saveId,
      parentSceneId: input.parentSceneId
    })).filter(item => keys.has(item.passageKey));
    return { status: 'discovered', discoveredCount: targets.length, entries };
  }

  async _exploreResult(input, passageKeys, extra = {}) {
    const keys = new Set(passageKeys);
    const entries = (await this.available({
      userId: input.userId,
      saveId: input.saveId,
      parentSceneId: input.parentSceneId
    })).filter(item => keys.has(item.passageKey));
    return {
      status: 'discovered',
      entries,
      entry: entries[0] || null,
      ...extra
    };
  }

  async _releaseExploreTarget(blueprintId) {
    if (!blueprintId) return false;
    const released = await this.models.TerminalBlueprint.updateOne({
      blueprintId,
      exploreTargetActive: true
    }, { $set: { exploreTargetActive: false } });
    if (released.modifiedCount) await this._mark(BLUEPRINT_COLLECTION);
    return released.modifiedCount > 0;
  }

  async _activateAndDiscoverAI(input, generated, owned, context, { reusedTarget = false } = {}) {
    if (generated.status === 'generating') {
      return {
        status: 'generating',
        requestId: input.requestId,
        dimension: input.dimension,
        entries: [],
        entry: null
      };
    }
    if (generated.candidate?.dimension !== input.dimension) {
      throw new TerminalRealmProductionError('AI candidate 维度与本次探寻不一致', 'EXPLORE_DIMENSION_MISMATCH', 409, {
        blueprintId: generated.blueprintId
      });
    }
    let activated;
    try {
      activated = generated.status === 'activated'
        ? generated
        : await this.activate({ blueprintId: generated.blueprintId, userId: input.userId });
    } catch (error) {
      await this._releaseExploreTarget(generated.blueprintId);
      throw error;
    }
    const realm = await this.models.TerminalRealm.findOne({
      userId: input.userId,
      saveId: input.saveId,
      parentSceneId: input.parentSceneId,
      blueprintId: activated.blueprintId,
      status: { $in: ['activated', 'exploring', 'sealed'] }
    }).lean();
    if (!realm) {
      throw new TerminalRealmProductionError('AI 激活成功但 activated passage 读取失败', 'ACTIVATED_PASSAGE_NOT_FOUND', 500, {
        blueprintId: activated.blueprintId
      });
    }
    if (realm.passage?.dimension !== input.dimension) {
      throw new TerminalRealmProductionError('activated passage 维度与本次探寻不一致', 'EXPLORE_DIMENSION_MISMATCH', 409, {
        blueprintId: activated.blueprintId,
        realmId: realm.localRealmId
      });
    }
    // 激活后 discovery/响应失败均不得删除 passage；重试只补发现与响应。
    await this.discoveries.discover({
      userId: input.userId,
      saveId: input.saveId,
      gameId: owned.gameId,
      parentSceneId: input.parentSceneId,
      passageKey: realm.passageKey,
      origin: 'ai_save',
      discoveredVia: 'explore',
      lastDesignDigest: realm.designDigest || context.designDigest
    });
    return this._exploreResult(input, [realm.passageKey], {
      aiCalled: !reusedTarget,
      quotaConsumed: !reusedTarget
    });
  }

  async _joinExploreTarget(input, owned, context) {
    const targetKey = exploreTargetKey({
      userId: input.userId,
      saveId: input.saveId,
      parentSceneId: input.parentSceneId,
      dimension: input.dimension,
      designDigest: context?.designDigest || ''
    });
    const record = await this.models.TerminalBlueprint.findOne({
      exploreTargetKey: targetKey,
      designDigest: context?.designDigest || ''
    }).sort({ createdAt: 1 }).lean();
    if (!record || record.requestId === input.requestId) return null;
    if (record.status === 'rejected') {
      await this._releaseExploreTarget(record.blueprintId);
      return null;
    }
    if (record.status === 'generating') {
      const leaseActive = record.workLeaseUntil && new Date(record.workLeaseUntil).getTime() > Date.now();
      if (leaseActive) {
        return {
          status: 'generating',
          requestId: input.requestId,
          dimension: input.dimension,
          entries: [],
          entry: null
        };
      }
      const resumed = await this._resumeGenerate(record, clone(record.policySnapshot));
      return this._activateAndDiscoverAI(input, resumed, owned, context, { reusedTarget: true });
    }
    if (['candidate', 'activated'].includes(record.status)) {
      return this._activateAndDiscoverAI(input, record, owned, context, { reusedTarget: true });
    }
    return null;
  }

  async _retireStaleExploreCandidates(input, context) {
    const retired = await this.models.TerminalBlueprint.updateMany({
      userId: input.userId,
      saveId: input.saveId,
      parentSceneId: input.parentSceneId,
      origin: 'ai_save',
      contractVersion: { $gte: CONTRACT_VERSION },
      exploreTargetKey: { $ne: '' },
      status: 'candidate',
      'candidate.dimension': input.dimension,
      designDigest: { $ne: context.designDigest },
      exploreTargetActive: false,
      realmId: { $in: [null, ''] }
    }, {
      $set: {
        status: 'rejected',
        rejectedReason: 'EXPLORE_DESIGN_CHANGED',
        lastWorkError: 'EXPLORE_DESIGN_CHANGED',
        exploreTargetActive: false
      }
    });
    if (retired.modifiedCount) await this._mark(BLUEPRINT_COLLECTION);
    return retired.modifiedCount || 0;
  }

  async explore(input) {
    assertExactKeys(input, ['userId', 'saveId', 'parentSceneId', 'dimension', 'requestId'], 'explore');
    for (const field of ['userId', 'saveId', 'parentSceneId', 'dimension', 'requestId']) assertNonEmptyString(input[field], field);
    const owned = await this._ownedSave(input);
    await this._publicView({ gameId: owned.gameId, parentSceneId: input.parentSceneId, dimension: input.dimension });
    const realms = await this.models.TerminalRealm.find({
      userId: input.userId,
      saveId: input.saveId,
      parentSceneId: input.parentSceneId,
      status: { $in: ['activated', 'exploring', 'sealed'] },
      'passage.dimension': input.dimension
    }).lean();
    if (realms.length) {
      for (const realm of realms) {
        await this.discoveries.discover({
          userId: input.userId,
          saveId: input.saveId,
          gameId: owned.gameId,
          parentSceneId: input.parentSceneId,
          passageKey: realm.passageKey,
          origin: originOf(realm),
          discoveredVia: 'explore',
          lastDesignDigest: realm.designDigest || ''
        });
      }
      return this._exploreResult(input, realms.map(item => item.passageKey), { aiCalled: false, quotaConsumed: false });
    }
    const context = await this.resolveDesign({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
    const authors = (context?.design?.authorBlueprints || []).filter(item => (
      item.enabled && item.dimension === input.dimension
    ));
    const revealKeys = [];
    for (const blueprint of authors) {
      const mode = blueprint.discoveryMode || 'open';
      if (mode === 'observe') continue;
      if (mode === 'explore') {
        await this.discoveries.discover({
          userId: input.userId,
          saveId: input.saveId,
          gameId: owned.gameId,
          parentSceneId: input.parentSceneId,
          passageKey: blueprint.passageKey,
          origin: 'author',
          discoveredVia: 'explore',
          lastDesignDigest: context.designDigest
        });
      }
      revealKeys.push(blueprint.passageKey);
    }
    if (authors.length && !revealKeys.length) {
      throw new TerminalRealmProductionError('此维度入口须先完成对应观察', 'REALM_DISCOVERY_REQUIRED', 409);
    }
    if (revealKeys.length) {
      return this._exploreResult(input, revealKeys, { aiCalled: false, quotaConsumed: false });
    }
    if (!context || context.design.aiPolicy.mode !== 'save_auto') {
      throw new TerminalRealmProductionError('此维度没有可探寻入口', 'PASSAGE_NOT_FOUND', 404);
    }
    // 只退役“无 activated realm + 非在办 + digest 已旧”的 candidate；运行中旧设计不得强删。
    await this._retireStaleExploreCandidates(input, context);
    const joined = await this._joinExploreTarget(input, owned, context);
    if (joined) return joined;
    try {
      const generated = await this.generate({
        userId: input.userId,
        saveId: input.saveId,
        parentSceneId: input.parentSceneId,
        requestId: input.requestId
      }, { explore: true, dimension: input.dimension });
      return await this._activateAndDiscoverAI(input, generated, owned, context);
    } catch (error) {
      if (error?.code !== 'EXPLORE_TARGET_BUSY') throw error;
      const raced = await this._joinExploreTarget(input, owned, context);
      if (raced) return raced;
      throw error;
    }
  }

  _hintProfileMatches(profile, text) {
    const tokens = [profile.entryPrompt, ...(profile.clues || []), profile.dimension]
      .map(value => String(value || '').trim().toLocaleLowerCase())
      .filter(Boolean);
    const haystack = String(text || '').toLocaleLowerCase();
    return tokens.some(token => haystack.includes(token));
  }

  async hint(input) {
    assertExactKeys(input, ['userId', 'saveId', 'parentSceneId', 'message', 'responseText', 'dimension'], 'hint');
    for (const field of ['userId', 'saveId', 'parentSceneId']) assertNonEmptyString(input[field], field);
    if (typeof input.message !== 'string' || typeof input.responseText !== 'string' || typeof input.dimension !== 'string') {
      throw new TerminalRealmProductionError('message/responseText/dimension 必须是字符串', 'INVALID_REQUEST', 400);
    }
    const owned = await this._ownedSave(input);
    const context = await this.resolveDesign({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
    const text = `${input.message}\n${input.responseText}`;
    const realms = await this.models.TerminalRealm.find({
      userId: input.userId,
      saveId: input.saveId,
      parentSceneId: input.parentSceneId,
      status: { $in: ['activated', 'exploring', 'sealed'] }
    }).lean();
    const realmDiscoveries = await this.discoveries.list({
      userId: input.userId,
      saveId: input.saveId,
      parentSceneId: input.parentSceneId
    });
    const discoveredRealms = new Set(realmDiscoveries.map(item => `${item.origin}|${item.passageKey}`));
    for (const realm of realms) {
      if (this._realmNeedsDiscovery(realm) && !discoveredRealms.has(`${originOf(realm)}|${realm.passageKey}`)) continue;
      const profile = { ...discoveryProfile(realm.passage || {}), dimension: realm.passage?.dimension || '' };
      if (input.dimension && profile.dimension !== input.dimension) continue;
      // 既有 activated/sealed AI 与旧境按 open 兼容；candidate/rejected/generating 从不在 TerminalRealm。
      if (!this._hintProfileMatches(profile, text)) continue;
      const entry = this._safeEntryFromRealm(realm);
      return {
        hint: {
          passageKey: entry.passageKey,
          title: entry.title,
          text: profile.entryPrompt || `${entry.title}似有旧痕可寻。`,
          entryAction: 'enter'
        }
      };
    }
    const blueprints = (context?.design?.authorBlueprints || []).filter(item => item.enabled);
    const discoveries = realmDiscoveries.filter(item => item.origin === 'author');
    const discovered = new Set(discoveries.map(item => item.passageKey));
    for (const blueprint of blueprints) {
      const profile = { ...discoveryProfile(blueprint), dimension: blueprint.dimension };
      if (input.dimension && profile.dimension !== input.dimension) continue;
      if (!this._hintProfileMatches(profile, text)) continue;
      const mode = blueprint.discoveryMode || 'open';
      if (mode === 'observe' && !discovered.has(blueprint.passageKey)) continue;
      if (mode === 'explore' && !discovered.has(blueprint.passageKey)) {
        try {
          await this.discoveries.discover({
            userId: input.userId,
            saveId: input.saveId,
            gameId: owned.gameId,
            parentSceneId: input.parentSceneId,
            passageKey: blueprint.passageKey,
            origin: 'author',
            discoveredVia: 'interaction',
            lastDesignDigest: context.designDigest
          });
        } catch (error) {
          Logger.warn(`[TerminalRealmHint] interaction discovery 写入失败，不展示具名提示: ${error.message}`);
          return { hint: null };
        }
      }
      return {
        hint: {
          passageKey: blueprint.passageKey,
          title: profile.title,
          text: profile.entryPrompt || `${profile.title}似有旧痕可寻。`,
          entryAction: 'enter'
        }
      };
    }
    return { hint: null };
  }

  async state(input) {
    if (Object.prototype.hasOwnProperty.call(input || {}, 'parentSceneId')
        || Object.prototype.hasOwnProperty.call(input || {}, 'passageKey')) {
      return this.read(input);
    }
    assertExactKeys(input, ['userId', 'saveId'], 'state');
    assertNonEmptyString(input.userId, 'userId');
    assertNonEmptyString(input.saveId, 'saveId');
    await this._ownedSave(input);
    const realm = await this.models.TerminalRealm.findOne({
      userId: input.userId,
      saveId: input.saveId,
      status: { $in: ['exploring', 'sealed'] },
      'view.active': true
    }).lean();
    if (!realm) {
      return {
        action: 'state', mode: 'parent', state: 'parent', persistentState: 'parent', view: 'parent',
        saveId: input.saveId, localRealmId: null, parentSceneId: null, passageKey: null,
        passage: null, sealedText: null, terminal: true
      };
    }
    await this._assertRealmDiscovered(realm);
    // saveId-only 是安全摘要，不复用含 blueprint/digest/快照的完整 triple 返回形状。
    return {
      action: 'state',
      mode: 'realm',
      state: realm.status === 'exploring' ? 'exploring' : 'revisit',
      persistentState: realm.status,
      view: 'realm',
      saveId: realm.saveId,
      localRealmId: realm.localRealmId,
      parentSceneId: realm.parentSceneId,
      passageKey: realm.passageKey,
      passageId: realm.passageKey,
      passage: {
        title: realm.passage?.title || realm.passageKey,
        dimension: realm.passage?.dimension || '',
        interactionMode: realm.status === 'exploring' ? 'explore' : (realm.passage?.interactionMode || 'terminal')
      },
      sealedText: realm.status === 'sealed' ? realm.sealedText : null,
      interactionMode: realm.status === 'exploring' || realm.passage?.interactionMode === 'explore' ? 'explore' : 'terminal',
      exploration: realm.status === 'exploring' ? clone(realm.exploration || { openingText: '', turns: [], updatedAt: null }) : null,
      origin: originOf(realm),
      activeAt: realm.view?.activeAt || null,
      terminal: true
    };
  }

  async _activateView(realm) {
    if (!realm || !['exploring', 'sealed'].includes(realm.status)) {
      throw new TerminalRealmProductionError(
        'activated 尚未进入 exploring/sealed，不得冒充已进入', 'REALM_VIEW_NOT_SEALED', 409,
        { realmId: realm?.localRealmId }
      );
    }
    const now = new Date();
    try {
      // 换境固定先清后设；第二步失败时允许无 active，但唯一索引绝不许双 active。
      const cleared = await this.models.TerminalRealm.updateMany({
        _id: { $ne: realm._id },
        userId: realm.userId,
        saveId: realm.saveId,
        'view.active': true
      }, {
        $set: { 'view.active': false, 'view.leftAt': now }
      });
      if (cleared.modifiedCount) await this._mark(REALM_COLLECTION);
      await this.hooks.beforeViewActivate?.({
        realmId: realm.localRealmId,
        saveId: realm.saveId,
        parentSceneId: realm.parentSceneId,
        passageKey: realm.passageKey
      });
      const updated = await this.models.TerminalRealm.findOneAndUpdate({
        _id: realm._id,
        status: realm.status
      }, {
        $set: {
          'view.active': true,
          'view.activeAt': realm.view?.active ? (realm.view.activeAt || now) : now,
          'view.leftAt': null
        }
      }, { new: true }).lean();
      if (!updated) {
        throw new TerminalRealmProductionError(
          'active view 写入未命中 sealed 记录', 'REALM_VIEW_WRITE_FAILED', 500,
          { realmId: realm.localRealmId }
        );
      }
      await this._mark(REALM_COLLECTION);
      return updated;
    } catch (error) {
      if (error instanceof TerminalRealmProductionError) throw error;
      throw new TerminalRealmProductionError(
        'active view 写入失败；既有 sealed 保持不变，可用 enter 重试补建',
        'REALM_VIEW_WRITE_FAILED',
        500,
        { realmId: realm.localRealmId }
      );
    }
  }

  async _enterSealed(realm, generated = false) {
    const active = await this._activateView(realm);
    return publicRealm(active, 'enter', { generated, view: 'realm' });
  }

  async _enterExploring(realm, generated = false) {
    const active = await this._activateView(realm);
    return publicRealm(active, 'enter', { generated, view: 'realm' });
  }

  async activate({ blueprintId, userId }, internal = {}) {
    assertExactKeys({ blueprintId, userId }, ['blueprintId', 'userId'], 'activate');
    const { record, owned } = await this._ownedBlueprint(blueprintId, userId);
    if (this._legacyRollback()) this._assertRecordReadableByCurrentContract(record);
    if (record.status === 'activated' && record.activationState === 'completed') {
      if (record.activationId) await this._commitReservation(record);
      return publicBlueprint(record);
    }
    if (!['candidate', 'activated'].includes(record.status) || !record.candidate) {
      throw new TerminalRealmProductionError('rejected 或未完成图纸不得激活', 'BLUEPRINT_REJECTED', 409, { blueprintId });
    }
    // 同一 activationId 已建 realm 时属于崩溃续做，不是新的激活请求。
    // 此时即使公共 Scene 后续变化，也只能完成既有 Saga，不能把已建境永久卡在 realm_created。
    if (record.activationId) {
      const existingForActivation = await this.models.TerminalRealm.findOne({
        saveId: record.saveId,
        activationId: record.activationId
      }).lean();
      if (existingForActivation) return this._completeActivation(record, existingForActivation);
    }
    this._assertRecordReadableByCurrentContract(record);
    const origin = originOf(record);
    let designContext = internal.authorContext || null;
    if (origin === 'author' && !designContext) {
      throw new TerminalRealmProductionError('作者模板只经显式 enter 物化', 'AUTHOR_TEMPLATE_REQUIRES_ENTER', 409);
    }
    if (!this._legacyRollback()) {
      designContext = designContext || await this.resolveDesign({
        gameId: owned.gameId,
        parentSceneId: record.parentSceneId
      });
      if (!designContext || record.designDigest !== designContext.designDigest) {
        throw new TerminalRealmProductionError('Scene 设计已变化，请显式刷新', 'DESIGN_CHANGED', 409, { blueprintId });
      }
      if (origin === 'ai_save' && designContext.design.aiPolicy.mode === 'assist') {
        throw new TerminalRealmProductionError('assist 不得走 save_auto 激活', 'ASSIST_CANNOT_SAVE_AUTO', 409);
      }
      if (origin === 'ai_save' && designContext.design.aiPolicy.mode !== 'save_auto') {
        throw new TerminalRealmProductionError('Scene.aiPolicy 未开启 save_auto', 'AI_POLICY_DISABLED', 403);
      }
    }
    const policy = designContext
      ? (origin === 'author'
        ? { ...authorPolicy(designContext, record.candidate), designDigest: designContext.designDigest }
        : { ...aiPolicy(designContext), designDigest: designContext.designDigest })
      : this._policyForRecord(record);
    const currentEvidence = await this.projectEvidence({ gameId: owned.gameId, parentSceneId: record.parentSceneId });
    if (evidenceDigest(currentEvidence) !== record.evidenceDigest) {
      throw new TerminalRealmProductionError('真实 Scene 证据已变化', 'EVIDENCE_CHANGED', 409, { blueprintId });
    }
    let passage;
    try {
      passage = decoratePassage(
        validateCandidate(record.candidate, policy, record.evidence),
        record.passage || {},
        record.candidate
      );
    } catch (error) {
      throw asProductionError(error, '图纸激活校验失败', 'ACTIVATION_FAILED', 400, { blueprintId });
    }

    const passageKey = record.candidate.passageKey;
    const realmQuery = {
      saveId: record.saveId,
      parentSceneId: record.parentSceneId,
      passageKey
    };
    const existingBeforeClaim = await this.models.TerminalRealm.findOne(realmQuery).lean();
    if (existingBeforeClaim && originOf(existingBeforeClaim) !== originOf(record)) {
      return this._rejectPassageOriginConflict(record, existingBeforeClaim);
    }
    let current = record;
    if (!current.activationId) {
      const activationId = newId('activation');
      current = await this.models.TerminalBlueprint.findOneAndUpdate({
        _id: record._id,
        status: 'candidate',
        activationId: { $in: [null, ''] }
      }, {
        $set: { activationId, activationState: 'activating', lastWorkError: '' }
      }, { new: true }).lean();
      if (!current) current = await this.models.TerminalBlueprint.findById(record._id).lean();
      if (!current?.activationId) {
        throw new TerminalRealmProductionError('无法建立 activationId', 'ACTIVATION_CONFLICT', 409, { blueprintId });
      }
      await this._mark(BLUEPRINT_COLLECTION);
    }

    const existing = await this.models.TerminalRealm.findOne(realmQuery).lean();
    if (existing?.activationId === current.activationId) {
      return this._completeActivation(current, existing);
    }
    if (existing) {
      return this._refreshExistingRealm(current, passage, currentEvidence, existing);
    }
    return this._activateNewRealm(current, passage, currentEvidence);
  }

  async _reserveQuota(record) {
    if (originOf(record) === 'author') return { state: 'author_bypass', activationId: record.activationId };
    const { saveId, activationId } = record;
    const passageKey = record.candidate.passageKey;
    const policy = this._policyForRecord(record);
    const realmId = deriveLocalRealmId(stableKey({
      saveId,
      parentSceneId: record.parentSceneId,
      passageId: passageKey
    }));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const existing = await this.models.TerminalRealmQuota.findOne({ saveId }).lean();
      const reservation = existing?.reservations?.find(item => item.activationId === activationId);
      if (reservation && ['reserved', 'committed'].includes(reservation.state)) return reservation;
      if (reservation?.state === 'released') {
        const resumed = await this.models.TerminalRealmQuota.findOneAndUpdate({
          saveId,
          used: { $lt: policy.maxPassagesPerSave },
          reservations: { $elemMatch: { activationId, state: 'released' } }
        }, {
          $inc: { used: 1 },
          $set: {
            'reservations.$.state': 'reserved',
            'reservations.$.realmId': realmId,
            'reservations.$.passageKey': passageKey,
            updatedAt: new Date()
          }
        }, { new: true }).lean();
        if (resumed) {
          await this._mark(QUOTA_COLLECTION);
          return resumed.reservations.find(item => item.activationId === activationId);
        }
      }
      try {
        const reserved = await this.models.TerminalRealmQuota.findOneAndUpdate({
          saveId,
          used: { $lt: policy.maxPassagesPerSave },
          'reservations.activationId': { $ne: activationId }
        }, {
          $inc: { used: 1 },
          $set: { policyId: record.policyId, updatedAt: new Date() },
          $push: { reservations: { activationId, passageKey, realmId, state: 'reserved' } }
        }, { upsert: true, new: true }).lean();
        if (reserved) {
          await this._mark(QUOTA_COLLECTION);
          return reserved.reservations.find(item => item.activationId === activationId);
        }
      } catch (error) {
        if (error?.code !== 11000) throw error;
        // 唯一 saveId upsert 并发冲突只重新读取；绝不借此释放他人额度。
      }
      const after = await this.models.TerminalRealmQuota.findOne({ saveId }).lean();
      const own = after?.reservations?.find(item => item.activationId === activationId);
      if (own && ['reserved', 'committed'].includes(own.state)) return own;
      if (attempt === 2) {
        throw new TerminalRealmProductionError(
          '本存档 AI 动态 passage 数量已达上限',
          'PASSAGE_LIMIT_REACHED',
          409,
          { blueprintId: record.blueprintId, activationId }
        );
      }
    }
    throw new TerminalRealmProductionError('数量预占失败', 'QUOTA_RESERVATION_FAILED', 500);
  }

  async _releaseReservation(record) {
    if (originOf(record) === 'author') return false;
    if (!record.activationId) return false;
    const passageKey = record.candidate?.passageKey;
    const realm = await this.models.TerminalRealm.findOne({
      saveId: record.saveId,
      parentSceneId: record.parentSceneId,
      passageKey,
      activationId: record.activationId
    }).select('_id').lean();
    if (realm) return false;
    const released = await this.models.TerminalRealmQuota.findOneAndUpdate({
      saveId: record.saveId,
      used: { $gt: 0 },
      reservations: { $elemMatch: { activationId: record.activationId, state: 'reserved' } }
    }, {
      $inc: { used: -1 },
      $set: { 'reservations.$.state': 'released', updatedAt: new Date() }
    }, { new: true }).lean();
    if (released) await this._mark(QUOTA_COLLECTION);
    return Boolean(released);
  }

  async _commitReservation(record) {
    if (originOf(record) === 'author') return;
    if (!record.activationId || !record.candidate?.passageKey) return;
    const realmId = record.realmId || deriveLocalRealmId(stableKey({
      saveId: record.saveId,
      parentSceneId: record.parentSceneId,
      passageId: record.candidate.passageKey
    }));
    const committed = await this.models.TerminalRealmQuota.findOneAndUpdate({
      saveId: record.saveId,
      reservations: { $elemMatch: { activationId: record.activationId, state: 'reserved' } }
    }, {
      $set: {
        'reservations.$.state': 'committed',
        'reservations.$.realmId': realmId,
        updatedAt: new Date()
      }
    }, { new: true }).lean();
    if (committed) await this._mark(QUOTA_COLLECTION);
  }

  async _activateNewRealm(record, passage, currentEvidence) {
    await this._reserveQuota(record);
    if (originOf(record) === 'ai_save' && ['activating', 'quota_reserved'].includes(record.activationState)) {
      await this.models.TerminalBlueprint.updateOne({
        _id: record._id,
        activationId: record.activationId,
        activationState: { $in: ['activating', 'quota_reserved'] }
      }, { $set: { activationState: 'quota_reserved' } });
      record.activationState = 'quota_reserved';
      await this._mark(BLUEPRINT_COLLECTION);
    }
    await this.hooks.afterQuotaReserved?.({
      blueprintId: record.blueprintId,
      activationId: record.activationId
    });

    const passageKey = record.candidate.passageKey;
    const localRealmId = deriveLocalRealmId(stableKey({
      saveId: record.saveId,
      parentSceneId: record.parentSceneId,
      passageId: passageKey
    }));
    const realmData = {
      saveId: record.saveId,
      userId: record.userId,
      gameId: record.gameId,
      parentSceneId: record.parentSceneId,
      passageKey,
      blueprintId: record.blueprintId,
      activationId: record.activationId,
      origin: originOf(record),
      contractVersion: record.contractVersion || 1,
      designDigest: record.designDigest || '',
      policySnapshot: clone(record.policySnapshot || null),
      designSnapshot: clone(record.designSnapshot || null),
      status: 'activated',
      passage: clone(passage),
      motifs: clone(record.candidate.motifs),
      atmosphere: record.candidate.atmosphere,
      evidence: clone(currentEvidence),
      evidenceDigest: record.evidenceDigest,
      localRealmId,
      sealedText: '',
      generationState: 'idle',
      generationOwner: '',
      generationLeaseUntil: null,
      generationClaimToken: '',
      claimEvidenceDigest: '',
      claimDesignDigest: '',
      generationAttempt: 0,
      lastGenerationError: '',
      sealedClaimToken: '',
      activatedAt: new Date(),
      sealedAt: null
    };
    let realm;
    try {
      realm = await this.models.TerminalRealm.create(realmData);
      await this._mark(REALM_COLLECTION);
    } catch (error) {
      if (error?.code !== 11000) {
        await this._releaseReservation(record);
        await this.models.TerminalBlueprint.updateOne({ _id: record._id, activationId: record.activationId }, {
          $set: { activationState: 'none', activationId: null, lastWorkError: error.message }
        });
        await this._mark(BLUEPRINT_COLLECTION);
        throw error;
      }
      const existing = await this.models.TerminalRealm.findOne({
        saveId: record.saveId,
        parentSceneId: record.parentSceneId,
        passageKey
      }).lean();
      if (!existing) throw error;
      if (existing.activationId !== record.activationId) await this._releaseReservation(record);
      if (existing.activationId === record.activationId) return this._completeActivation(record, existing);
      return this._refreshExistingRealm(record, passage, currentEvidence, existing);
    }

    await this.models.TerminalBlueprint.updateOne({
      _id: record._id,
      activationId: record.activationId
    }, {
      $set: { activationState: 'realm_created', realmId: localRealmId }
    });
    record.activationState = 'realm_created';
    record.realmId = localRealmId;
    await this._mark(BLUEPRINT_COLLECTION);
    await this.hooks.afterRealmCreated?.({
      blueprintId: record.blueprintId,
      activationId: record.activationId,
      realmId: localRealmId
    });
    return this._completeActivation(record, realm.toObject());
  }

  async _rejectPassageOriginConflict(record, existing) {
    await this._releaseReservation(record);
    await this.models.TerminalBlueprint.updateOne({
      _id: record._id,
      status: { $in: ['candidate', 'activated'] }
    }, {
      $set: {
        status: 'rejected',
        rejectedReason: 'PASSAGE_ORIGIN_CONFLICT',
        activationId: null,
        activationState: 'none',
        exploreTargetActive: false,
        realmId: null,
        workOwner: '',
        workLeaseUntil: null,
        workClaimToken: '',
        lastWorkError: 'PASSAGE_ORIGIN_CONFLICT'
      }
    });
    await this._mark(BLUEPRINT_COLLECTION);
    throw new TerminalRealmProductionError(
      '同一 realm 键已存在不同 origin，拒绝覆盖',
      'PASSAGE_ORIGIN_CONFLICT',
      409,
      { blueprintId: record.blueprintId, realmId: existing.localRealmId }
    );
  }

  async _refreshExistingRealm(record, passage, currentEvidence, existing) {
    if (originOf(existing) !== originOf(record)) {
      return this._rejectPassageOriginConflict(record, existing);
    }
    if (existing.status === 'sealed') {
      throw new TerminalRealmProductionError(
        'sealed 游境永不刷新；需要新境必须使用新 passageKey',
        'REALM_SEALED',
        409,
        { blueprintId: record.blueprintId, realmId: existing.localRealmId }
      );
    }
    if (existing.status === 'exploring') {
      throw new TerminalRealmProductionError(
        'exploring 游境不得被图纸刷新重置；续探沿用既有 opening/turns',
        'REALM_EXPLORING',
        409,
        { blueprintId: record.blueprintId, realmId: existing.localRealmId }
      );
    }
    const activeRunning = existing.generationState === 'running' && existing.generationLeaseUntil
      && new Date(existing.generationLeaseUntil).getTime() > Date.now();
    if (activeRunning) {
      throw new TerminalRealmProductionError(
        'generation running 时禁止刷新证据',
        'GENERATION_RUNNING',
        409,
        { blueprintId: record.blueprintId, realmId: existing.localRealmId }
      );
    }
    const refreshed = await this.models.TerminalRealm.findOneAndUpdate({
      _id: existing._id,
      status: 'activated',
      $or: [
        { generationState: { $ne: 'running' } },
        { generationLeaseUntil: { $lte: new Date() } },
        { generationLeaseUntil: null }
      ]
    }, {
      $set: {
        blueprintId: record.blueprintId,
        activationId: record.activationId,
        passage: clone(passage),
        motifs: clone(record.candidate.motifs),
        atmosphere: record.candidate.atmosphere,
        evidence: clone(currentEvidence),
        evidenceDigest: record.evidenceDigest,
        origin: originOf(record),
        contractVersion: record.contractVersion || 1,
        designDigest: record.designDigest || '',
        policySnapshot: clone(record.policySnapshot || null),
        designSnapshot: clone(record.designSnapshot || null),
        generationState: 'idle',
        generationOwner: '',
        generationLeaseUntil: null,
        generationClaimToken: '',
        claimEvidenceDigest: '',
        claimDesignDigest: '',
        lastGenerationError: ''
      }
    }, { new: true }).lean();
    if (!refreshed) {
      throw new TerminalRealmProductionError('游境状态已变化，证据刷新未执行', 'EVIDENCE_REFRESH_CONFLICT', 409);
    }
    await this._releaseReservation(record);
    await this._mark(REALM_COLLECTION);
    return this._completeActivation(record, refreshed);
  }

  async _completeActivation(record, realm) {
    const activatedAt = record.activatedAt || realm.activatedAt || new Date();
    const completed = await this.models.TerminalBlueprint.findOneAndUpdate({
      _id: record._id,
      activationId: record.activationId
    }, {
      $set: {
        status: 'activated',
        passage: clone(realm.passage),
        motifs: clone(realm.motifs || []),
        atmosphere: realm.atmosphere || '',
        realmId: realm.localRealmId,
        activationState: 'completed',
        exploreTargetActive: false,
        activatedAt,
        rejectedReason: '',
        lastWorkError: ''
      }
    }, { new: true }).lean();
    if (!completed) {
      throw new TerminalRealmProductionError('激活完成写回失败', 'ACTIVATION_COMPLETION_FAILED', 500);
    }
    await this._mark(BLUEPRINT_COLLECTION);
    await this._commitReservation(completed);
    probe('图纸-激活', `档=${completed.saveId} key=${realm.passageKey} 境=${realm.localRealmId} 结果=activated`);
    this._log({
      blueprintId: completed.blueprintId,
      saveId: completed.saveId,
      parentSceneId: completed.parentSceneId,
      policyId: completed.policyId,
      stage: '图纸-激活',
      result: 'activated',
      reasonCode: null,
      durationMs: 0,
      evidenceDigest: completed.evidenceDigest,
      passageKey: realm.passageKey,
      localRealmId: realm.localRealmId
    });
    return publicBlueprint(completed);
  }

  async recoverPendingActivations(filter = {}) {
    const query = {
      activationId: { $nin: [null, ''] },
      ...(filter.saveId ? { saveId: filter.saveId } : {}),
      ...(filter.blueprintId ? { blueprintId: filter.blueprintId } : {})
    };
    const pending = await this.models.TerminalBlueprint.find(query).lean();
    const result = { scanned: pending.length, resumed: 0, released: 0, failed: 0, errors: [] };
    for (const record of pending) {
      try {
        await this.activate({ blueprintId: record.blueprintId, userId: record.userId });
        result.resumed += 1;
      } catch (error) {
        const current = await this.models.TerminalBlueprint.findById(record._id).lean();
        const realm = await this.models.TerminalRealm.findOne({
          saveId: record.saveId,
          parentSceneId: record.parentSceneId,
          passageKey: record.candidate?.passageKey,
          activationId: record.activationId
        }).select('_id').lean();
        if (!realm && ['EVIDENCE_CHANGED', 'REALM_SEALED', 'BLUEPRINT_REJECTED'].includes(error.code)) {
          const released = await this._releaseReservation(current || record);
          if (current) {
            await this.models.TerminalBlueprint.updateOne({ _id: current._id }, {
              $set: { activationId: null, activationState: 'none', lastWorkError: error.message }
            });
            await this._mark(BLUEPRINT_COLLECTION);
          }
          if (released) result.released += 1;
        } else {
          result.failed += 1;
        }
        result.errors.push({ blueprintId: record.blueprintId, code: error.code || 'ACTIVATION_RECOVERY_FAILED' });
      }
    }
    return result;
  }

  async quotaState(saveId) {
    const legacyAiOrigin = {
      $or: [
        { origin: 'ai_save' },
        { origin: { $exists: false } },
        { origin: null },
        { origin: '' }
      ]
    };
    const [quota, aiRealmCount, authorRealmCount] = await Promise.all([
      this.models.TerminalRealmQuota.findOne({ saveId }).lean(),
      this.models.TerminalRealm.countDocuments({
        saveId,
        status: { $in: ['activated', 'exploring', 'sealed'] },
        ...legacyAiOrigin
      }),
      this.models.TerminalRealm.countDocuments({ saveId, status: { $in: ['activated', 'exploring', 'sealed'] }, origin: 'author' })
    ]);
    return {
      saveId,
      used: quota?.used || 0,
      realmCount: aiRealmCount,
      aiRealmCount,
      authorRealmCount,
      totalRealmCount: aiRealmCount + authorRealmCount,
      consistent: (quota?.used || 0) === aiRealmCount,
      reservations: clone(quota?.reservations || [])
    };
  }

  _startGenerationHeartbeat(claim) {
    if (!this.heartbeats) return () => {};
    const timer = setInterval(async () => {
      try {
        if (this.models.TerminalRealm.db.readyState !== 1) return;
        await this.models.TerminalRealm.updateOne({
          _id: claim._id,
          status: { $in: ['activated', 'exploring'] },
          generationState: 'running',
          generationClaimToken: claim.generationClaimToken
        }, {
          $set: { generationLeaseUntil: new Date(Date.now() + this.generationLeaseMs) }
        });
      } catch (error) {
        Logger.warn(`[TerminalRealmProduction] generation lease 续期失败: ${error.message}`);
      }
    }, Math.max(20, Math.floor(this.generationLeaseMs / 3)));
    timer.unref?.();
    return () => clearInterval(timer);
  }

  async _assertDesignCurrentForSeal(claim, owned) {
    if (this._legacyRollback() || !isSceneContractRecord(claim)) return;
    if (!claim.designDigest || claim.designDigest !== claim.claimDesignDigest) {
      throw new TerminalRealmProductionError(
        'realm 与 generation claim 的设计指纹不一致',
        'DESIGN_CHANGED',
        409,
        { realmId: claim.localRealmId, blueprintId: claim.blueprintId }
      );
    }
    const context = await this.resolveDesign({ gameId: owned.gameId, parentSceneId: claim.parentSceneId });
    if (originOf(claim) === 'author') {
      const enabled = context?.design?.authorBlueprints?.some(item => (
        item.enabled && item.passageKey === claim.passageKey
      ));
      // disable/delete 不阻断既有 activated；只有仍在启用的作者图纸才要求当前 digest 一致。
      if (!enabled) return;
    } else if (context?.design?.aiPolicy?.mode !== 'save_auto') {
      throw new TerminalRealmProductionError('Scene.aiPolicy 未开启 save_auto', 'AI_POLICY_DISABLED', 403);
    }
    if (!context || context.designDigest !== claim.designDigest) {
      throw new TerminalRealmProductionError(
        '封存提交前 Scene 设计已变化；保留 activated，等待显式刷新',
        'DESIGN_CHANGED',
        409,
        { realmId: claim.localRealmId, blueprintId: claim.blueprintId }
      );
    }
  }

  async _releaseClaimForDesignChange(claim, error) {
    await this.models.TerminalRealm.updateOne({
      _id: claim._id,
      status: 'activated',
      generationState: 'running',
      generationClaimToken: claim.generationClaimToken
    }, {
      $set: {
        generationState: 'idle', generationOwner: '', generationLeaseUntil: null,
        generationClaimToken: '', claimEvidenceDigest: '', claimDesignDigest: '',
        lastGenerationError: `${error.code || 'DESIGN_CHANGED'}: ${error.message}`
      }
    });
    await this._mark(REALM_COLLECTION);
  }

  async _createAuthorBlueprint(input, context, blueprint, currentEvidence) {
    let validated;
    try {
      validated = validateAuthorBlueprint(context, blueprint, currentEvidence);
    } catch (error) {
      throw asProductionError(error, '作者图纸校验失败', 'AUTHOR_BLUEPRINT_INVALID', 400);
    }
    const ids = deterministicAuthorIds(context, input.saveId, blueprint.passageKey);
    const policy = { ...authorPolicy(context, validated.candidate), designDigest: context.designDigest };
    const requestDigest = digestForRequest({
      saveId: input.saveId,
      parentSceneId: input.parentSceneId,
      designDigest: context.designDigest
    }, policy);
    const base = {
      ...ids,
      requestDigest,
      userId: input.userId,
      saveId: input.saveId,
      gameId: input.gameId || context.gameId,
      parentSceneId: input.parentSceneId,
      policyId: context.policyId,
      origin: 'author',
      contractVersion: CONTRACT_VERSION,
      designDigest: context.designDigest,
      policySnapshot: clone(policy),
      designSnapshot: clone(context.design),
      status: 'candidate',
      candidate: clone(validated.candidate),
      passage: clone(validated.passage),
      motifs: clone(validated.candidate.motifs),
      atmosphere: validated.candidate.atmosphere,
      evidence: clone(currentEvidence),
      evidenceDigest: evidenceDigest(currentEvidence),
      realmId: null,
      rejectedReason: '',
      workOwner: '',
      workLeaseUntil: null,
      workClaimToken: '',
      activationState: 'activating',
      lastWorkError: '',
      activatedAt: null
    };
    let record;
    try {
      const created = await this.models.TerminalBlueprint.create(base);
      record = created.toObject();
      await this._mark(BLUEPRINT_COLLECTION);
    } catch (error) {
      if (error?.code !== 11000) throw error;
      record = await this.models.TerminalBlueprint.findOne({ blueprintId: ids.blueprintId }).lean();
    }
    if (!record) throw new TerminalRealmProductionError('作者图纸创建失败', 'AUTHOR_BLUEPRINT_CREATE_FAILED', 500);
    if (record.origin !== 'author' || record.requestDigest !== requestDigest) {
      throw new TerminalRealmProductionError('确定性作者图纸发生冲突', 'AUTHOR_TEMPLATE_CONFLICT', 409, {
        blueprintId: ids.blueprintId
      });
    }
    return record;
  }

  async _prepareAuthorForEnter(input, realm, owned) {
    if (this._legacyRollback()) return realm;
    if (realm && originOf(realm) !== 'author') return realm;
    // exploring 是本境自己的持久快照；作者改图纸或离开回访都不得重置 opening/turns。
    if (realm?.status === 'exploring') return realm;
    const activeRunning = realm?.generationState === 'running' && realm.generationLeaseUntil
      && new Date(realm.generationLeaseUntil).getTime() > Date.now();
    if (activeRunning) return realm;
    const context = await this.resolveDesign({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
    const blueprint = context?.design?.authorBlueprints?.find(item => (
      item.enabled && item.passageKey === input.passageKey
    ));
    if (!blueprint) {
      if (realm) return realm;
      throw new TerminalRealmProductionError('passage 不存在或尚未激活', 'PASSAGE_NOT_FOUND', 404);
    }
    if (realm && realm.designDigest === context.designDigest) return realm;
    const currentEvidence = await this.projectEvidence({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
    const record = await this._createAuthorBlueprint({ ...input, gameId: owned.gameId }, context, blueprint, currentEvidence);
    await this.activate({ blueprintId: record.blueprintId, userId: input.userId }, { authorContext: context });
    const current = await this.models.TerminalRealm.findOne({
      saveId: input.saveId,
      userId: input.userId,
      parentSceneId: input.parentSceneId,
      passageKey: input.passageKey
    }).lean();
    if (!current) throw new TerminalRealmProductionError('作者模板物化未完成', 'AUTHOR_MATERIALIZATION_FAILED', 500);
    return current;
  }

  async _explorationBlueprint(realm) {
    return this.models.TerminalBlueprint.findOne({ blueprintId: realm.blueprintId }).lean();
  }

  async _callExplorationAI(kind, realm, input = '') {
    try {
      const blueprint = await this._explorationBlueprint(realm);
      return await this.explorationAiCaller({
        kind,
        userId: realm.userId,
        realm: clone(realm),
        blueprint: clone(blueprint),
        input
      });
    } catch (error) {
      throw asProductionError(error, null, 'AI_CALL_FAILED', 502, {
        realmId: realm.localRealmId
      });
    }
  }

  async _claimExploration(realm, { requireOpening = false } = {}) {
    const now = new Date();
    const token = newId('generation');
    const query = {
      _id: realm._id,
      status: requireOpening ? 'exploring' : { $in: ['activated', 'exploring'] },
      evidenceDigest: realm.evidenceDigest,
      designDigest: realm.designDigest,
      $or: [
        { generationState: { $ne: 'running' } },
        { generationLeaseUntil: { $lte: now } },
        { generationLeaseUntil: null }
      ]
    };
    if (requireOpening) query['exploration.openingText'] = realm.exploration.openingText;
    const claim = await this.models.TerminalRealm.findOneAndUpdate(query, {
      $set: {
        status: 'exploring',
        exploration: clone(realm.exploration || { openingText: '', turns: [], updatedAt: null }),
        generationState: 'running',
        generationOwner: this.instanceId,
        generationLeaseUntil: new Date(now.getTime() + this.generationLeaseMs),
        generationClaimToken: token,
        claimEvidenceDigest: realm.evidenceDigest,
        claimDesignDigest: realm.designDigest,
        lastGenerationError: ''
      }
    }, { new: true }).lean();
    if (claim) await this._mark(REALM_COLLECTION);
    return claim;
  }

  async _releaseExplorationClaim(claim, error) {
    const released = await this.models.TerminalRealm.findOneAndUpdate({
      _id: claim._id,
      status: 'exploring',
      generationState: 'running',
      generationClaimToken: claim.generationClaimToken
    }, {
      $set: {
        generationState: 'idle',
        generationOwner: '',
        generationLeaseUntil: null,
        generationClaimToken: '',
        claimEvidenceDigest: '',
        claimDesignDigest: '',
        lastGenerationError: error?.message || 'AI 游境互动失败'
      }
    }, { new: true }).lean();
    if (released) await this._mark(REALM_COLLECTION);
    return released;
  }

  async _enterExplore(realm, owned) {
    if (typeof realm.exploration?.openingText === 'string' && realm.exploration.openingText.trim()) {
      return this._enterExploring(realm, false);
    }
    const claim = await this._claimExploration(realm);
    if (!claim) {
      const current = await this.models.TerminalRealm.findById(realm._id).lean();
      if (current?.status === 'sealed') return this._enterSealed(current, false);
      if (current?.status === 'exploring' && current.exploration?.openingText?.trim()) {
        return this._enterExploring(current, false);
      }
      return publicRealm(current || realm, 'enter', { generated: false, view: 'parent', retryAfterMs: 250 });
    }
    const stopHeartbeat = this._startGenerationHeartbeat(claim);
    try {
      const openingText = await this._callExplorationAI('opening', claim);
      if (typeof openingText !== 'string' || !openingText.trim()) {
        throw new TerminalRealmProductionError('AI 未返回可用的游境开场', 'INVALID_AI_RESPONSE', 502);
      }
      const openedAt = new Date();
      const opened = await this.models.TerminalRealm.findOneAndUpdate({
        _id: claim._id,
        status: 'exploring',
        generationState: 'running',
        generationClaimToken: claim.generationClaimToken,
        $or: [{ 'exploration.openingText': '' }, { 'exploration.openingText': null }]
      }, {
        $set: {
          exploration: {
            openingText: openingText.trim(),
            turns: clone(claim.exploration?.turns || []),
            updatedAt: openedAt
          },
          generationState: 'idle',
          generationOwner: '',
          generationLeaseUntil: null,
          generationClaimToken: '',
          claimEvidenceDigest: '',
          claimDesignDigest: '',
          lastGenerationError: ''
        }
      }, { new: true }).lean();
      if (!opened) {
        const current = await this.models.TerminalRealm.findById(claim._id).lean();
        if (current?.status === 'exploring' && current.exploration?.openingText?.trim()) {
          return this._enterExploring(current, false);
        }
        throw new TerminalRealmProductionError('游境开场提交已被并发变更拒绝', 'GENERATION_CLAIM_FENCED', 409);
      }
      await this._mark(REALM_COLLECTION);
      try {
        require('../utils/probeLogger').probe('游境-互动持久化', `档=${opened.saveId} 境=${opened.localRealmId} 动作=opening 结果=exploring 轮=0`);
      } catch (_) { /* 探针静默 */ }
      return await this._enterExploring(opened, true);
    } catch (error) {
      if (error?.code === 'REALM_VIEW_WRITE_FAILED') throw error;
      const failure = asProductionError(error, 'AI 游境开场失败', 'AI_CALL_FAILED', 502);
      const released = await this._releaseExplorationClaim(claim, failure);
      if (!released) throw failure;
      return publicRealm(released, 'enter', {
        generated: false,
        failed: true,
        error: `AI 开场失败：${failure.message}`,
        errorCode: failure.code,
        view: 'parent'
      });
    } finally {
      stopHeartbeat();
    }
  }

  async enter(input) {
    let { owned, realm } = await this._ownedRealm(input);
    if (realm) await this._assertRealmDiscovered(realm);
    if (realm?.status === 'sealed') return this._enterSealed(realm, false);
    if (this._legacyRollback() && realm && isSceneContractRecord(realm)) {
      throw new TerminalRealmProductionError(
        'Scene candidate 不得交给旧代码 POLICIES 服务；请再次前滚后续做',
        'SCENE_CANDIDATE_REQUIRES_CUTOVER',
        409,
        { realmId: realm.localRealmId }
      );
    }
    if (!this._legacyRollback() && realm && !isSceneContractRecord(realm)) {
      throw new TerminalRealmProductionError(
        '旧 activated 未映射当前 Scene 设计，请显式刷新并使用新 requestId',
        'LEGACY_POLICY_CUTOVER',
        409,
        { realmId: realm.localRealmId, blueprintId: realm.blueprintId }
      );
    }
    if (!this._legacyRollback() && !realm) {
      const context = await this.resolveDesign({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
      const blueprint = context?.design?.authorBlueprints?.find(item => (
        item.enabled && item.passageKey === input.passageKey
      ));
      if (blueprint && (blueprint.discoveryMode || 'open') !== 'open') {
        const discovered = await this.discoveries.list({
          userId: input.userId,
          saveId: input.saveId,
          parentSceneId: input.parentSceneId,
          origin: 'author',
          passageKeys: [input.passageKey]
        });
        if (!discovered.length) {
          throw new TerminalRealmProductionError(
            '该游境尚未发现；请先完成对应观察或探寻',
            'REALM_DISCOVERY_REQUIRED',
            409
          );
        }
      }
    }
    realm = await this._prepareAuthorForEnter(input, realm, owned);
    if (!realm) throw new TerminalRealmProductionError('passage 不存在或尚未激活', 'PASSAGE_NOT_FOUND', 404);
    if (realm.status === 'sealed') return this._enterSealed(realm, false);
    if (realm.status === 'exploring' || realm.passage?.interactionMode === 'explore') {
      return this._enterExplore(realm, owned);
    }
    const evidence = await this.projectEvidence({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
    const digest = evidenceDigest(evidence);
    if (digest !== realm.evidenceDigest) {
      throw new TerminalRealmProductionError(
        '真实 Scene 证据已变化，禁止进入；请显式重新出图刷新证据',
        'EVIDENCE_CHANGED',
        409,
        { blueprintId: realm.blueprintId, realmId: realm.localRealmId }
      );
    }
    if (originOf(realm) === 'ai_save') {
      const context = await this.resolveDesign({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
      if (!context || context.designDigest !== realm.designDigest) {
        throw new TerminalRealmProductionError(
          'Scene 设计已变化，请显式重新出图刷新',
          'DESIGN_CHANGED',
          409,
          { blueprintId: realm.blueprintId, realmId: realm.localRealmId }
        );
      }
      if (context.design.aiPolicy.mode === 'assist') {
        throw new TerminalRealmProductionError('assist 不得走 save_auto 激活', 'ASSIST_CANNOT_SAVE_AUTO', 409);
      }
      if (context.design.aiPolicy.mode !== 'save_auto') {
        throw new TerminalRealmProductionError('Scene.aiPolicy 未开启 save_auto', 'AI_POLICY_DISABLED', 403);
      }
    }
    const now = new Date();
    const token = newId('generation');
    const claim = await this.models.TerminalRealm.findOneAndUpdate({
      _id: realm._id,
      status: 'activated',
      evidenceDigest: digest,
      designDigest: realm.designDigest,
      $or: [
        { generationState: { $ne: 'running' } },
        { generationLeaseUntil: { $lte: now } },
        { generationLeaseUntil: null }
      ]
    }, {
      $set: {
        generationState: 'running',
        generationOwner: this.instanceId,
        generationLeaseUntil: new Date(now.getTime() + this.generationLeaseMs),
        generationClaimToken: token,
        claimEvidenceDigest: digest,
        claimDesignDigest: realm.designDigest,
        lastGenerationError: ''
      },
      $inc: { generationAttempt: 1 }
    }, { new: true }).lean();
    if (!claim) {
      const current = await this.models.TerminalRealm.findById(realm._id).lean();
      if (current?.status === 'sealed') return this._enterSealed(current, false);
      return publicRealm(current || realm, 'enter', { generated: false, view: 'parent', retryAfterMs: 250 });
    }
    await this._mark(REALM_COLLECTION);
    await this.hooks.afterGenerationClaim?.({
      blueprintId: claim.blueprintId,
      activationId: claim.activationId,
      generationAttempt: claim.generationAttempt,
      realmId: claim.localRealmId
    });
    const stopHeartbeat = this._startGenerationHeartbeat(claim);
    let generated;
    let designFailureReleased = false;
    try {
      const blueprint = await this.models.TerminalBlueprint.findOne({ blueprintId: claim.blueprintId }).lean();
      generated = await this.generator({
        passage: clone(claim.passage),
        evidence: clone(claim.evidence),
        motifs: clone(claim.motifs || []),
        atmosphere: claim.atmosphere || '',
        blueprint: publicBlueprint(blueprint),
        identity: {
          saveId: claim.saveId,
          parentSceneId: claim.parentSceneId,
          passageKey: claim.passageKey,
          passageId: claim.passageKey,
          localRealmId: claim.localRealmId
        },
        generationAttempt: claim.generationAttempt,
        owner: this.instanceId
      });
      const sealedText = typeof generated === 'string' ? generated : generated?.sealedText;
      if (typeof sealedText !== 'string' || !sealedText.trim()) {
        throw new TerminalRealmProductionError('生成器未返回非空 sealedText', 'INVALID_SEALED_TEXT', 500);
      }
      try {
        await this._assertDesignCurrentForSeal(claim, owned);
      } catch (error) {
        await this._releaseClaimForDesignChange(claim, error);
        designFailureReleased = true;
        throw error;
      }
      const sealedAt = new Date();
      const sealed = await this.models.TerminalRealm.findOneAndUpdate({
        _id: claim._id,
        status: 'activated',
        generationState: 'running',
        generationClaimToken: claim.generationClaimToken,
        claimEvidenceDigest: claim.evidenceDigest,
        evidenceDigest: claim.claimEvidenceDigest,
        designDigest: claim.designDigest,
        claimDesignDigest: claim.designDigest
      }, {
        $set: {
          status: 'sealed',
          sealedText,
          sealedAt,
          sealedClaimToken: claim.generationClaimToken,
          generationState: 'idle',
          generationOwner: '',
          generationLeaseUntil: null,
          generationClaimToken: '',
          claimEvidenceDigest: '',
          claimDesignDigest: '',
          lastGenerationError: '',
          // 先提交 sealed 与 pending；随后派生写珠失败也只改派生态，绝不回滚封存。
          realmBeadStatus: 'pending',
          realmBeadEntryId: deriveRealmBeadEntryId(claim.localRealmId)
        }
      }, { new: true }).lean();
      if (!sealed) {
        const current = await this.models.TerminalRealm.findById(claim._id).lean();
        if (current?.status === 'sealed' && current.sealedClaimToken === claim.generationClaimToken) {
          return this._enterSealed(current, false);
        }
        throw new TerminalRealmProductionError(
          '旧 generation claim 的晚到提交已被 fencing 拒绝',
          'GENERATION_CLAIM_FENCED',
          409,
          { realmId: claim.localRealmId, blueprintId: claim.blueprintId }
        );
      }
      await this._mark(REALM_COLLECTION);
      this._log({
        blueprintId: sealed.blueprintId,
        saveId: sealed.saveId,
        parentSceneId: sealed.parentSceneId,
        stage: '游境-封存',
        result: 'sealed',
        reasonCode: null,
        durationMs: 0,
        evidenceDigest: sealed.evidenceDigest,
        passageKey: sealed.passageKey,
        localRealmId: sealed.localRealmId,
        generatorAttempt: sealed.generationAttempt
      });
      await this.hooks.afterSealed?.({
        blueprintId: sealed.blueprintId,
        activationId: sealed.activationId,
        generationAttempt: sealed.generationAttempt,
        realmId: sealed.localRealmId
      });
      await this._writeRealmBead(sealed);
      return this._enterSealed(sealed, true);
    } catch (error) {
      // 封存已成功后仅 active view 失败：不得进入生成失败释放分支，更不得重生成。
      if (error instanceof TerminalRealmProductionError && error.code === 'REALM_VIEW_WRITE_FAILED') throw error;
      if (designFailureReleased) throw error;
      if (error instanceof TerminalRealmProductionError && error.code === 'GENERATION_CLAIM_FENCED') throw error;
      const failure = asProductionError(error, '游境生成失败', 'GENERATION_FAILED', 500);
      const released = await this.models.TerminalRealm.findOneAndUpdate({
        _id: claim._id,
        status: 'activated',
        generationState: 'running',
        generationClaimToken: claim.generationClaimToken
      }, {
        $set: {
          generationState: 'idle',
          generationOwner: '',
          generationLeaseUntil: null,
          generationClaimToken: '',
          claimEvidenceDigest: '',
          claimDesignDigest: '',
          lastGenerationError: failure.message
        }
      }, { new: true }).lean();
      if (!released) {
        throw new TerminalRealmProductionError(
          '旧 generation claim 的失败释放已被 fencing 拒绝',
          'GENERATION_CLAIM_FENCED',
          409,
          { realmId: claim.localRealmId, blueprintId: claim.blueprintId }
        );
      }
      await this._mark(REALM_COLLECTION);
      return publicRealm(released, 'enter', {
        generated: false,
        failed: true,
        error: '生成失败，activated passage 已保留；只有新的显式 enter 才能重试。',
        view: 'parent'
      });
    } finally {
      stopHeartbeat();
    }
  }

  async read(input) {
    const { realm } = await this._ownedRealm(input);
    if (!realm) return noPassage(input);
    await this._assertRealmDiscovered(realm);
    return publicRealm(realm, 'read', {
      generated: false,
      view: ['exploring', 'sealed'].includes(realm.status) && realm.view?.active === true ? 'realm' : 'parent'
    });
  }

  async continueExploration(input) {
    const { realm } = await this._ownedRealm(input, { allowMessage: true });
    if (!realm) return noPassage(input, 'continue');
    await this._assertRealmDiscovered(realm);
    if (realm.status === 'sealed' || (realm.status !== 'exploring' && realm.passage?.interactionMode !== 'explore')) {
      return publicRealm(realm, 'continue', { generated: false, machineText: TERMINAL_REPLY, view: 'realm' });
    }
    const playerInput = typeof input.message === 'string' ? input.message.trim() : '';
    if (!playerInput) {
      throw new TerminalRealmProductionError('explore 续写需要非空 message', 'EXPLORATION_INPUT_REQUIRED', 400);
    }
    if (playerInput.length > 1000) {
      throw new TerminalRealmProductionError('单次探索输入最多 1000 字', 'EXPLORATION_INPUT_TOO_LONG', 400);
    }
    if (realm.status !== 'exploring' || typeof realm.exploration?.openingText !== 'string' || !realm.exploration.openingText.trim()) {
      throw new TerminalRealmProductionError('请先成功开启此境，再进行自由续写', 'EXPLORATION_OPENING_REQUIRED', 409);
    }
    if ((realm.exploration.turns || []).length >= MAX_EXPLORATION_TURNS) {
      throw new TerminalRealmProductionError('此境已完成 20 轮自由探索；请珍藏此境或离开', 'EXPLORATION_TURN_LIMIT', 409);
    }
    const claim = await this._claimExploration(realm, { requireOpening: true });
    if (!claim) {
      const current = await this.models.TerminalRealm.findById(realm._id).lean();
      if (current?.status === 'sealed') return publicRealm(current, 'continue', { generated: false, machineText: TERMINAL_REPLY, view: 'realm' });
      throw new TerminalRealmProductionError('上一段续写仍在进行，请稍后重试', 'EXPLORATION_BUSY', 409);
    }
    const stopHeartbeat = this._startGenerationHeartbeat(claim);
    try {
      const response = await this._callExplorationAI('turn', claim, playerInput);
      if (typeof response !== 'string' || !response.trim()) {
        throw new TerminalRealmProductionError('AI 未返回可用的续写正文', 'INVALID_AI_RESPONSE', 502);
      }
      const createdAt = new Date();
      const turn = { input: playerInput, response: response.trim(), createdAt };
      const updated = await this.models.TerminalRealm.findOneAndUpdate({
        _id: claim._id,
        status: 'exploring',
        generationState: 'running',
        generationClaimToken: claim.generationClaimToken,
        'exploration.turns.19': { $exists: false }
      }, {
        $push: { 'exploration.turns': turn },
        $set: {
          'exploration.updatedAt': createdAt,
          generationState: 'idle',
          generationOwner: '',
          generationLeaseUntil: null,
          generationClaimToken: '',
          claimEvidenceDigest: '',
          claimDesignDigest: '',
          lastGenerationError: ''
        }
      }, { new: true }).lean();
      if (!updated) {
        throw new TerminalRealmProductionError('续写提交已被并发变更或 20 轮上限拒绝', 'GENERATION_CLAIM_FENCED', 409);
      }
      await this._mark(REALM_COLLECTION);
      try {
        require('../utils/probeLogger').probe('游境-互动持久化', `档=${updated.saveId} 境=${updated.localRealmId} 动作=turn 结果=exploring 轮=${updated.exploration.turns.length}`);
      } catch (_) { /* 探针静默 */ }
      return publicRealm(updated, 'continue', { generated: true, machineText: turn.response, view: 'realm' });
    } catch (error) {
      const failure = asProductionError(error, 'AI 游境续写失败', 'AI_CALL_FAILED', 502);
      await this._releaseExplorationClaim(claim, failure);
      throw failure;
    } finally {
      stopHeartbeat();
    }
  }

  async sealExploration(input) {
    const { realm } = await this._ownedRealm(input);
    if (!realm) return noPassage(input, 'seal');
    await this._assertRealmDiscovered(realm);
    if (realm.status === 'sealed') return this._enterSealed(realm, false);
    if (realm.status !== 'exploring' || realm.passage?.interactionMode !== 'explore') {
      throw new TerminalRealmProductionError('只有 explore 游境可以主动珍藏', 'INTERACTION_MODE_NOT_EXPLORE', 409);
    }
    if (typeof realm.exploration?.openingText !== 'string' || !realm.exploration.openingText.trim()) {
      throw new TerminalRealmProductionError('开场尚未成功，不能珍藏此境', 'EXPLORATION_OPENING_REQUIRED', 409);
    }
    const claim = await this._claimExploration(realm, { requireOpening: true });
    if (!claim) {
      const current = await this.models.TerminalRealm.findById(realm._id).lean();
      if (current?.status === 'sealed') return this._enterSealed(current, false);
      throw new TerminalRealmProductionError('上一段互动仍在进行，请稍后珍藏', 'EXPLORATION_BUSY', 409);
    }
    const stopHeartbeat = this._startGenerationHeartbeat(claim);
    try {
      const sealedText = await this._callExplorationAI('seal', claim);
      if (typeof sealedText !== 'string' || !sealedText.trim()) {
        throw new TerminalRealmProductionError('AI 未返回可用的珍藏正文', 'INVALID_AI_RESPONSE', 502);
      }
      const sealedAt = new Date();
      const sealed = await this.models.TerminalRealm.findOneAndUpdate({
        _id: claim._id,
        status: 'exploring',
        generationState: 'running',
        generationClaimToken: claim.generationClaimToken
      }, {
        $set: {
          status: 'sealed',
          sealedText: sealedText.trim(),
          sealedAt,
          sealedClaimToken: claim.generationClaimToken,
          generationState: 'idle',
          generationOwner: '',
          generationLeaseUntil: null,
          generationClaimToken: '',
          claimEvidenceDigest: '',
          claimDesignDigest: '',
          lastGenerationError: '',
          realmBeadStatus: 'pending',
          realmBeadEntryId: deriveRealmBeadEntryId(claim.localRealmId)
        }
      }, { new: true }).lean();
      if (!sealed) {
        const current = await this.models.TerminalRealm.findById(claim._id).lean();
        if (current?.status === 'sealed') return this._enterSealed(current, false);
        throw new TerminalRealmProductionError('珍藏提交已被并发变更拒绝', 'GENERATION_CLAIM_FENCED', 409);
      }
      await this._mark(REALM_COLLECTION);
      try {
        require('../utils/probeLogger').probe('游境-互动持久化', `档=${sealed.saveId} 境=${sealed.localRealmId} 动作=seal 结果=sealed 轮=${sealed.exploration?.turns?.length || 0}`);
      } catch (_) { /* 探针静默 */ }
      await this._writeRealmBead(sealed);
      return this._enterSealed(sealed, true);
    } catch (error) {
      if (error?.code === 'REALM_VIEW_WRITE_FAILED') throw error;
      const failure = asProductionError(error, 'AI 珍藏此境失败', 'AI_CALL_FAILED', 502);
      await this._releaseExplorationClaim(claim, failure);
      throw failure;
    } finally {
      stopHeartbeat();
    }
  }

  async leave(input) {
    const { realm } = await this._ownedRealm(input);
    if (!realm) return noPassage(input, 'leave');
    try {
      const updated = await this.models.TerminalRealm.findOneAndUpdate({
        _id: realm._id,
        userId: input.userId,
        saveId: input.saveId
      }, {
        $set: { 'view.active': false, 'view.leftAt': new Date() }
      }, { new: true }).lean();
      if (!updated) {
        throw new TerminalRealmProductionError('leave 未命中既有游境', 'REALM_VIEW_WRITE_FAILED', 500, { realmId: realm.localRealmId });
      }
      await this._mark(REALM_COLLECTION);
      return publicRealm(updated, 'leave', { generated: false, view: 'parent', left: true });
    } catch (error) {
      if (error instanceof TerminalRealmProductionError) throw error;
      throw new TerminalRealmProductionError(
        '离开时的 active view 写入失败', 'REALM_VIEW_WRITE_FAILED', 500,
        { realmId: realm.localRealmId }
      );
    }
  }

  async _writeRealmBead(sealed) {
    if (process.env.TERMINAL_REALM_BEADS_ENABLED === '0') {
      return { status: 'disabled', entryId: deriveRealmBeadEntryId(sealed?.localRealmId) || null };
    }
    // 此写口只在 sealed 已提交后调用；revisit/read/continue/leave 不进入这里。
    const result = await this.realmBeads.ensureForRealm(sealed);
    probe('游境珠-派生', `档=${sealed.saveId} 境=${sealed.localRealmId} 结果=${result?.status || 'unknown'} entry=${result?.entryId || ''}`);
    return result;
  }

  async recoverPendingRealmBeads(filter = {}) {
    if (process.env.TERMINAL_REALM_BEADS_ENABLED === '0') {
      return { disabled: true, scanned: 0, written: 0, existing: 0, failed: 0, errors: [] };
    }
    return this.realmBeads.recover(filter);
  }

  validateRegistration() {
    const expected = [
      ['TerminalBlueprint', BLUEPRINT_COLLECTION, 'terminalBlueprint', ['blueprintId_1', 'userId_1_saveId_1_requestId_1', 'terminal_realm_explore_target_unique']],
      ['TerminalRealm', REALM_COLLECTION, 'terminalRealm', ['saveId_1_parentSceneId_1_passageKey_1', 'terminal_realm_one_active_view']],
      ['TerminalRealmQuota', QUOTA_COLLECTION, 'terminalRealmQuota', ['saveId_1']],
      ['TerminalRealmDiscovery', DISCOVERY_COLLECTION, 'terminalRealmDiscovery', ['discoveryKey_1', 'terminal_realm_discovery_unique']]
    ];
    const registries = require('../schemas');
    const problems = [];
    for (const [modelName, collectionName, entity, indexes] of expected) {
      const Model = this.models[modelName];
      if (!Model || Model.collection.collectionName !== collectionName) problems.push(`collection:${modelName}`);
      const declared = new Set((Model?.schema?.indexes() || []).map(([key, options]) => (
        options.name || Object.entries(key).map(([field, direction]) => `${field}_${direction}`).join('_')
      )));
      for (const index of indexes) {
        if (!declared.has(index)) problems.push(`index:${collectionName}:${index}`);
      }
      try {
        const registry = registries.loadRegistry(entity);
        if (registry?._meta?.collection !== collectionName) problems.push(`registry:${entity}`);
      } catch (_) {
        problems.push(`registry:${entity}`);
      }
    }
    // COLLECTION_TO_ENTITY 是世界模板保护面，三集合必须始终不在其中。
    for (const collection of [BLUEPRINT_COLLECTION, REALM_COLLECTION, QUOTA_COLLECTION, DISCOVERY_COLLECTION]) {
      if (registries.COLLECTION_TO_ENTITY[collection]) problems.push(`template-map:${collection}`);
    }
    return {
      ok: problems.length === 0,
      problems,
      collections: [BLUEPRINT_COLLECTION, REALM_COLLECTION, QUOTA_COLLECTION, DISCOVERY_COLLECTION],
      registries: ['terminalBlueprint', 'terminalRealm', 'terminalRealmQuota', 'terminalRealmDiscovery']
    };
  }
}

const sharedService = new TerminalRealmProductionService();

module.exports = sharedService;
module.exports.TerminalRealmProductionService = TerminalRealmProductionService;
module.exports.TerminalRealmProductionError = TerminalRealmProductionError;
module.exports.BLUEPRINT_COLLECTION = BLUEPRINT_COLLECTION;
module.exports.REALM_COLLECTION = REALM_COLLECTION;
module.exports.QUOTA_COLLECTION = QUOTA_COLLECTION;
module.exports.DISCOVERY_COLLECTION = DISCOVERY_COLLECTION;
module.exports.publicBlueprint = publicBlueprint;
module.exports.publicRealm = publicRealm;
module.exports.buildSealedText = buildSealedText;
module.exports.digestForRequest = digestForRequest;
module.exports.defaultProjectEvidence = defaultProjectEvidence;
module.exports.defaultResolveOwnedSave = defaultResolveOwnedSave;
module.exports.defaultResolveDesign = defaultResolveDesign;
module.exports.canonicalize = canonicalize;
module.exports.originOf = originOf;
module.exports.exploreTargetKey = exploreTargetKey;
module.exports.exploreTargetBlueprintId = exploreTargetBlueprintId;
