'use strict';

const crypto = require('crypto');
const axios = require('axios');
const { validatePassage } = require('./terminalRealmService');
const blueprintLogger = require('./terminalRealmBlueprintLogger');
const { assertExternalAIAllowed } = require('../utils/testExternalAiGuard');

const POLICY_ID = 'xijianchi-terminal-v1';
const PARENT_SCENE_ID = 'dahuang/jiuqiu/qingqiu/luoxing/xijianchi';
const PASSAGE_KEY = 'sword-echo';
const RESERVED_PASSAGE_KEYS = new Set(['sword-rift']);
const TITLE_SUFFIXES = ['回音', '旧痕', '余光', '沉响'];
const ATMOSPHERES = ['寒', '幽', '静', '明', '空'];
const SIX_VIEW_DIMENSIONS = ['地底', '地表', '人境', '天际', '灵脉', '虚空'];
const CANDIDATE_KEYS = [
  'passageKey', 'theme', 'titleSuffix', 'parentSceneId', 'dimension',
  'scope', 'terminal', 'evidenceRefs', 'motifs', 'atmosphere'
];
const GENERATE_KEYS = ['saveId', 'parentSceneId', 'policyId'];

const POLICIES = new Map([
  [POLICY_ID, Object.freeze({
    policyId: POLICY_ID,
    gameId: 'dahuang-jiuqiu-v3',
    parentSceneId: PARENT_SCENE_ID,
    allowedDimensions: Object.freeze(['地底']),
    allowedThemes: Object.freeze(['沉剑']),
    allowedMotifs: Object.freeze(['断剑', '残刃', '剑气', '薄冰', '旧痕']),
    maxPassagesPerSave: 1,
    scope: 'save',
    terminal: true,
    creationMode: 'save_auto'
  })]
]);

class TerminalRealmBlueprintError extends Error {
  constructor(message, code, status = 400, details = {}) {
    super(message);
    this.name = 'TerminalRealmBlueprintError';
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertExactKeys(value, allowed, label, code = 'INVALID_REQUEST_FIELDS') {
  if (!isPlainObject(value)) throw new TerminalRealmBlueprintError(`${label} 必须是对象`, code, 400);
  const keys = Object.keys(value).sort();
  const expected = [...allowed].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new TerminalRealmBlueprintError(`${label} 字段必须严格为 ${allowed.join(',')}`, code, 400);
  }
}

function assertNonEmptyString(value, field, code = 'INVALID_REQUEST') {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TerminalRealmBlueprintError(`${field} 必须是非空字符串`, code, 400);
  }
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

function evidenceDigest(evidence) {
  return crypto.createHash('sha256').update(JSON.stringify(canonicalize(evidence)), 'utf8').digest('hex');
}

function newBlueprintId() {
  return `blueprint-${crypto.randomBytes(12).toString('hex')}`;
}

function stableKey({ saveId, parentSceneId, passageKey }) {
  return JSON.stringify([saveId, parentSceneId, passageKey]);
}

function policyFor(policyId) {
  const policy = POLICIES.get(policyId);
  if (!policy) throw new TerminalRealmBlueprintError('未知作者授权 policy', 'POLICY_NOT_FOUND', 404);
  return clone(policy);
}

function availableEvidenceRefs(evidence) {
  const refs = [];
  if (typeof evidence?.description === 'string' && evidence.description.trim()) refs.push('description');
  for (const view of Array.isArray(evidence?.sixViews) ? evidence.sixViews : []) {
    if (SIX_VIEW_DIMENSIONS.includes(view?.dimension)
        && typeof view?.description === 'string' && view.description.trim()) {
      refs.push(`sixViews.${view.dimension}`);
    }
  }
  if (typeof evidence?.history === 'string' && evidence.history.trim()) refs.push('historicalAura.description');
  if (Array.isArray(evidence?.children) && evidence.children.length) refs.push('children');
  return refs;
}

function textForEvidenceRef(evidence, ref) {
  if (ref === 'description') return evidence.description || '';
  if (ref === 'historicalAura.description') return evidence.history || '';
  if (ref === 'children') {
    return (evidence.children || []).map(child => `${child.sceneName || ''} ${child.sceneId || ''}`).join('\n');
  }
  if (ref.startsWith('sixViews.')) {
    const dimension = ref.slice('sixViews.'.length);
    const view = (evidence.sixViews || []).find(item => item.dimension === dimension);
    return view?.description || '';
  }
  return '';
}

function validateCandidate(candidate, policy, originalEvidence) {
  assertExactKeys(candidate, candidate.interactionMode === undefined ? CANDIDATE_KEYS : [...CANDIDATE_KEYS, 'interactionMode'], '图纸', 'INVALID_BLUEPRINT_SHAPE');
  if (!/^[a-z][a-z0-9-]{1,47}$/.test(candidate.passageKey)) {
    throw new TerminalRealmBlueprintError('passageKey 形状非法', 'INVALID_PASSAGE_KEY', 400);
  }
  if (RESERVED_PASSAGE_KEYS.has(candidate.passageKey)) {
    throw new TerminalRealmBlueprintError('该 passageKey 属于既有固定入口，禁止动态覆盖', 'RESERVED_PASSAGE_KEY', 409);
  }
  if (candidate.parentSceneId.startsWith('local-realm-')) {
    throw new TerminalRealmBlueprintError('localRealm 不得作为图纸父级', 'INVALID_PARENT_SCENE', 400);
  }
  if (candidate.parentSceneId !== policy.parentSceneId) {
    throw new TerminalRealmBlueprintError('parentSceneId 未获作者授权', 'PARENT_SCENE_NOT_AUTHORIZED', 403);
  }
  if (!SIX_VIEW_DIMENSIONS.includes(candidate.dimension)
      || !policy.allowedDimensions.includes(candidate.dimension)) {
    throw new TerminalRealmBlueprintError('dimension 非法或未获授权', 'DIMENSION_NOT_ALLOWED', 403);
  }
  if (!policy.allowedThemes.includes(candidate.theme)) {
    throw new TerminalRealmBlueprintError('theme 未获授权', 'THEME_NOT_ALLOWED', 403);
  }
  if (!TITLE_SUFFIXES.includes(candidate.titleSuffix)) {
    throw new TerminalRealmBlueprintError('titleSuffix 不在受控词表', 'INVALID_TITLE_SUFFIX', 400);
  }
  if (candidate.scope !== policy.scope || candidate.scope !== 'save') {
    throw new TerminalRealmBlueprintError('图纸 scope 只能为 save', 'INVALID_SCOPE', 400);
  }
  if (candidate.terminal !== true || policy.terminal !== true) {
    throw new TerminalRealmBlueprintError('图纸 terminal 只能为 true', 'INVALID_TERMINAL', 400);
  }
  if (candidate.interactionMode !== undefined && !['terminal', 'explore'].includes(candidate.interactionMode)) {
    throw new TerminalRealmBlueprintError('interactionMode 只能为 terminal 或 explore', 'INVALID_INTERACTION_MODE', 400);
  }
  const interactionMode = candidate.interactionMode || policy.interactionMode || 'terminal';
  if (candidate.interactionMode && policy.interactionMode && candidate.interactionMode !== policy.interactionMode) {
    throw new TerminalRealmBlueprintError('interactionMode 与 policy 不一致', 'INTERACTION_MODE_NOT_ALLOWED', 403);
  }
  if (!Array.isArray(candidate.evidenceRefs) || candidate.evidenceRefs.length < 1
      || candidate.evidenceRefs.length > 8
      || candidate.evidenceRefs.some(ref => typeof ref !== 'string' || !ref.trim())
      || new Set(candidate.evidenceRefs).size !== candidate.evidenceRefs.length) {
    throw new TerminalRealmBlueprintError('evidenceRefs 须为 1–8 条非空唯一引用', 'INVALID_EVIDENCE_REFS', 400);
  }
  const available = availableEvidenceRefs(originalEvidence);
  for (const ref of candidate.evidenceRefs) {
    if (!available.includes(ref) || !textForEvidenceRef(originalEvidence, ref).trim()) {
      throw new TerminalRealmBlueprintError(`evidenceRef 无法定位真实材料：${ref}`, 'EVIDENCE_REF_NOT_FOUND', 400);
    }
  }
  if (!Array.isArray(candidate.motifs) || candidate.motifs.length < 1 || candidate.motifs.length > 6
      || candidate.motifs.some(motif => typeof motif !== 'string' || !motif.trim() || motif.length > 12)
      || new Set(candidate.motifs).size !== candidate.motifs.length) {
    throw new TerminalRealmBlueprintError('motifs 须为 1–6 项、每项 1–12 字且唯一', 'INVALID_MOTIFS', 400);
  }
  const citedText = candidate.evidenceRefs.map(ref => textForEvidenceRef(originalEvidence, ref)).join('\n');
  for (const motif of candidate.motifs) {
    if (!policy.allowedMotifs.includes(motif)) {
      throw new TerminalRealmBlueprintError(`motif 未获授权：${motif}`, 'MOTIF_NOT_ALLOWED', 403);
    }
    if (!citedText.includes(motif)) {
      throw new TerminalRealmBlueprintError(`motif 未命中所引真实证据：${motif}`, 'MOTIF_NOT_IN_EVIDENCE', 400);
    }
  }
  if (!ATMOSPHERES.includes(candidate.atmosphere)) {
    throw new TerminalRealmBlueprintError('atmosphere 不在受控词表', 'INVALID_ATMOSPHERE', 400);
  }

  const passage = validatePassage({
    passageId: candidate.passageKey,
    parentSceneId: candidate.parentSceneId,
    dimension: candidate.dimension,
    title: `${candidate.theme}·${candidate.titleSuffix}`,
    enabled: true,
    scope: 'save',
    terminal: true,
    ...(interactionMode === 'explore' ? { interactionMode: 'explore' } : {})
  });
  return passage;
}

function publicRecord(record) {
  if (!record) return null;
  const {
    blueprintId, userId, saveId, gameId, policyId, parentSceneId,
    status, candidate, passage, motifs, atmosphere, evidenceDigest: digest,
    createdAt, activatedAt, rejectedReason, themeSource
  } = record;
  return {
    blueprintId, userId, saveId, gameId, policyId, parentSceneId,
    status,
    themeSource: themeSource || null,
    candidate: clone(candidate),
    passage: clone(passage),
    motifs: clone(motifs || []),
    atmosphere: atmosphere || null,
    evidenceDigest: digest,
    createdAt,
    activatedAt: activatedAt || null,
    rejectedReason: rejectedReason || null
  };
}

class TerminalRealmBlueprintRegistry {
  constructor() {
    this.records = new Map();
    this.stableKeys = new Map();
    this.generationInflight = new Map();
    this.activationInflight = new Map();
    this.saveLocks = new Map();
    this.generatorAttempts = new Map();
  }

  keyOf(record) {
    return stableKey({
      saveId: record.saveId,
      parentSceneId: record.parentSceneId,
      passageKey: record.candidate?.passageKey || record.passage?.passageId || ''
    });
  }

  put(record) {
    const key = this.keyOf(record);
    const existingId = this.stableKeys.get(key);
    const existing = existingId ? this.records.get(existingId) : null;
    if (record.status !== 'rejected' || !existing || existing.status === 'rejected') {
      this.stableKeys.set(key, record.blueprintId);
    }
    this.records.set(record.blueprintId, record);
    return record;
  }

  get(blueprintId) {
    return this.records.get(blueprintId) || null;
  }

  findByStableKey(key) {
    const id = this.stableKeys.get(key);
    return id ? this.get(id) : null;
  }

  getActivatedBlueprint({ saveId, parentSceneId, passageId }) {
    const record = this.findByStableKey(stableKey({ saveId, parentSceneId, passageKey: passageId }));
    return record?.status === 'activated' ? record : null;
  }

  getActivatedPassage(identity) {
    const record = this.getActivatedBlueprint(identity);
    return record ? clone(record.passage) : null;
  }

  countActivated(saveId) {
    return [...this.records.values()].filter(record => record.saveId === saveId && record.status === 'activated').length;
  }

  clear() {
    this.records.clear();
    this.stableKeys.clear();
    this.generationInflight.clear();
    this.activationInflight.clear();
    this.saveLocks.clear();
    this.generatorAttempts.clear();
  }
}

async function runSingleflight(map, key, work) {
  if (map.has(key)) return map.get(key);
  const promise = Promise.resolve().then(work);
  map.set(key, promise);
  try {
    return await promise;
  } finally {
    if (map.get(key) === promise) map.delete(key);
  }
}

async function callRealAi({ userId, policy, evidence, blueprintId }) {
  assertExternalAIAllowed('terminalRealmBlueprintService.generate');
  const AIConfigResolver = require('../utils/aiConfigResolver');
  const settings = await AIConfigResolver.getUserAISettings(userId);
  if (!settings?.apiKey) {
    throw new TerminalRealmBlueprintError('当前用户没有可用 AI 配置', 'AI_CONFIG_MISSING', 503, { blueprintId });
  }
  const timeoutMs = 60000;
  const model = settings.model;
  const apiUrl = String(settings.apiUrl || '').trim().replace(/\/$/, '');
  const endpoint = apiUrl.includes('/chat/completions')
    ? apiUrl
    : `${apiUrl}/chat/completions`;
  let provider = 'unknown';
  try { provider = new URL(endpoint).hostname.includes('deepseek') ? 'deepseek' : new URL(endpoint).hostname; } catch (_) { /* 保留 unknown */ }
  const system = [
    '你是终态游境图纸候选生成器。只输出一个 JSON 对象，不输出 Markdown 或解释。',
    `JSON 字段严格为：${CANDIDATE_KEYS.join(',')}；可选 interactionMode=terminal|explore。不得增加 title 或其它键。`,
    'passageKey 使用小写字母/数字/连字符；titleSuffix 只能选 回音/旧痕/余光/沉响；atmosphere 只能选 寒/幽/静/明/空。',
    'theme 必须逐字从 policy.allowedThemes 选择，不得自造；dimension 必须逐字从 policy.allowedDimensions 选择，不得改成其它六观。',
    'interactionMode 与 policy.interactionMode 一致；未指定时省略，运行时按 terminal。',
    'example.themeSource=example 只表示提示词示例，不是实际兜底产物；真实 candidate 的主题仍以 AI 输出为准并逐字校验。',
    'motifs 必须同时属于 policy.allowedMotifs，并逐字出现在你引用的 evidenceRefs 材料中。',
    'evidenceRefs 只能从 availableEvidenceRefs 选取；motifEvidenceRefs 给出各 motif 可承接的引用，选择与引用必须一致。',
    '本次作者测试正例 passageKey 只能逐字填写 sword-echo，不得添加 sceneId、xijianchi 或任何前后缀；scope=save，terminal=true。',
    'example 给出正例形状；passageKey 必须逐字等于 example.passageKey。'
  ].join('\n');
  const motifEvidenceRefs = {};
  for (const motif of policy.allowedMotifs) {
    motifEvidenceRefs[motif] = availableEvidenceRefs(evidence)
      .filter(ref => textForEvidenceRef(evidence, ref).includes(motif));
  }
  const user = JSON.stringify({
    blueprintId,
    policy,
    availableEvidenceRefs: availableEvidenceRefs(evidence),
    motifEvidenceRefs,
    example: {
      passageKey: 'sword-echo',
      theme: policy.allowedThemes[0],
      titleSuffix: '回音',
      parentSceneId: PARENT_SCENE_ID,
      dimension: policy.allowedDimensions[0],
      scope: 'save',
      terminal: true,
      interactionMode: policy.interactionMode || 'terminal',
      themeSource: 'example',
      evidenceRefs: availableEvidenceRefs(evidence).slice(0, 2),
      motifs: policy.allowedMotifs.slice(0, 3),
      atmosphere: '寒'
    },
    evidence
  });
  try {
    const response = await axios.post(endpoint, {
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0,
      max_tokens: 2000,
      response_format: { type: 'json_object' },
      thinking: { type: 'disabled' }
    }, {
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.apiKey}` },
      timeout: timeoutMs
    });
    const choice = response.data?.choices?.[0];
    const content = choice?.message?.content;
    if (typeof content !== 'string') {
      throw new TerminalRealmBlueprintError('AI 响应缺少字符串 content', 'INVALID_AI_RESPONSE', 502, { blueprintId });
    }
    return {
      rawResponse: content,
      provider,
      model: response.data?.model || model,
      requestedModel: model,
      timeoutMs,
      finishReason: choice?.finish_reason ?? null
    };
  } catch (error) {
    if (error instanceof TerminalRealmBlueprintError) throw error;
    const failure = new TerminalRealmBlueprintError('真实 AI 图纸调用失败', 'AI_CALL_FAILED', 502, { blueprintId });
    failure.artifact = {
      rawResponse: typeof error.response?.data === 'string'
        ? error.response.data
        : JSON.stringify(error.response?.data || { error: error.message }),
      provider,
      model,
      timeoutMs,
      finishReason: error.response?.data?.choices?.[0]?.finish_reason ?? null,
      malformed: true,
      parsedResponse: null,
      error: error.message
    };
    throw failure;
  }
}

class TerminalRealmBlueprintService {
  constructor({ registry, logger = blueprintLogger } = {}) {
    this.registry = registry || new TerminalRealmBlueprintRegistry();
    this.logger = logger;
  }

  _log(event) {
    return this.logger.append(event);
  }

  _reject(record, error, extra = {}) {
    if (record && !this.registry.get(record.blueprintId)) {
      record.status = 'rejected';
      record.rejectedReason = error.code || 'BLUEPRINT_REJECTED';
      record.candidate = clone(record.candidate || null);
      record.passage = null;
      this.registry.put(record);
    } else if (record) {
      const stored = this.registry.get(record.blueprintId);
      if (stored?.status !== 'activated') {
        stored.status = 'rejected';
        stored.rejectedReason = error.code || 'BLUEPRINT_REJECTED';
        stored.passage = null;
      }
    }
    this._log({
      blueprintId: record?.blueprintId || error.blueprintId,
      saveId: record?.saveId,
      parentSceneId: record?.parentSceneId,
      policyId: record?.policyId,
      stage: '图纸-拒绝',
      result: 'rejected',
      reasonCode: error.code || 'BLUEPRINT_REJECTED',
      durationMs: extra.durationMs ?? null,
      evidenceDigest: record?.evidenceDigest,
      passageKey: record?.candidate?.passageKey,
      responseHash: extra.responseHash,
      responseBytes: extra.responseBytes
    });
  }

  async generate(input, dependencies) {
    assertExactKeys(input, ['userId', ...GENERATE_KEYS], 'generate');
    for (const field of GENERATE_KEYS) assertNonEmptyString(input[field], field);
    const { resolveOwnedSave, projectEvidence, aiCaller = callRealAi } = dependencies;
    const owned = await resolveOwnedSave({ userId: input.userId, saveId: input.saveId });
    if (!owned) throw new TerminalRealmBlueprintError('存档不存在或不属于当前用户', 'OWNED_SAVE_NOT_FOUND', 404);
    const policy = policyFor(input.policyId);
    if (owned.gameId !== policy.gameId || input.parentSceneId !== policy.parentSceneId
        || input.parentSceneId.startsWith('local-realm-')) {
      throw new TerminalRealmBlueprintError('场景或书籍未获作者授权', 'PARENT_SCENE_NOT_AUTHORIZED', 403);
    }
    const generationKey = JSON.stringify([input.userId, input.saveId, input.parentSceneId, input.policyId]);
    return runSingleflight(this.registry.generationInflight, generationKey, async () => {
      const evidence = await projectEvidence({ gameId: owned.gameId, parentSceneId: input.parentSceneId });
      const digest = evidenceDigest(evidence);
      const blueprintId = newBlueprintId();
      const base = {
        blueprintId,
        userId: input.userId,
        saveId: input.saveId,
        gameId: owned.gameId,
        policyId: input.policyId,
        parentSceneId: input.parentSceneId,
        status: 'candidate',
        themeSource: 'ai',
        candidate: null,
        passage: null,
        motifs: [],
        atmosphere: null,
        evidence: clone(evidence),
        evidenceDigest: digest,
        createdAt: new Date().toISOString(),
        activatedAt: null,
        rejectedReason: null
      };
      const startedAt = Date.now();
      let responseHash;
      let responseBytes;
      let artifactWritten = false;
      this._log({
        blueprintId, saveId: input.saveId, parentSceneId: input.parentSceneId,
        policyId: input.policyId, stage: '图纸-接收', result: 'started',
        reasonCode: null, durationMs: 0, evidenceDigest: digest
      });
      try {
        const aiResult = await aiCaller({ userId: input.userId, policy, evidence, blueprintId });
        const rawResponse = String(aiResult?.rawResponse ?? '');
        responseHash = blueprintLogger.responseHash(rawResponse);
        responseBytes = blueprintLogger.responseBytes(rawResponse);
        let parsedResponse;
        let malformed = false;
        try {
          parsedResponse = JSON.parse(rawResponse);
        } catch (_) {
          malformed = true;
        }
        const artifact = this.logger.writeArtifact({
          blueprintId,
          rawResponse,
          parsedResponse: malformed ? null : parsedResponse,
          malformed,
          provider: aiResult.provider,
          model: aiResult.model,
          requestedModel: aiResult.requestedModel ?? aiResult.model,
          timeoutMs: aiResult.timeoutMs,
          finishReason: aiResult.finishReason
        });
        artifactWritten = true;
        if (!artifact.ok) {
          this._log({
            blueprintId, saveId: input.saveId, parentSceneId: input.parentSceneId,
            policyId: input.policyId, stage: '图纸-侦察', result: 'artifact_write_failed',
            reasonCode: artifact.reason, durationMs: Date.now() - startedAt, evidenceDigest: digest,
            responseHash, responseBytes
          });
        }
        if (malformed) throw new TerminalRealmBlueprintError('AI 图纸不是可解析 JSON', 'INVALID_AI_JSON', 400, { blueprintId });
        base.candidate = clone(parsedResponse);
        const passage = validateCandidate(parsedResponse, policy, evidence);
        base.passage = passage;
        base.motifs = clone(parsedResponse.motifs);
        base.atmosphere = parsedResponse.atmosphere;
        const key = this.registry.keyOf(base);
        const existing = this.registry.findByStableKey(key);
        if (existing && existing.status !== 'rejected') {
          if (existing.userId === input.userId && existing.policyId === input.policyId
              && existing.evidenceDigest === digest
              && JSON.stringify(existing.candidate) === JSON.stringify(parsedResponse)) {
            this._log({
              blueprintId: existing.blueprintId, saveId: input.saveId, parentSceneId: input.parentSceneId,
              policyId: input.policyId, stage: '图纸-校验', result: 'reused',
              reasonCode: null, durationMs: Date.now() - startedAt, evidenceDigest: digest,
              passageKey: parsedResponse.passageKey, responseHash, responseBytes
            });
            return publicRecord(existing);
          }
          throw new TerminalRealmBlueprintError('同稳定键已有不同图纸', 'STABLE_KEY_CONFLICT', 409, { blueprintId });
        }
        this.registry.put(base);
        this._log({
          blueprintId, saveId: input.saveId, parentSceneId: input.parentSceneId,
          policyId: input.policyId, stage: '图纸-校验', result: 'candidate',
          reasonCode: null, durationMs: Date.now() - startedAt, evidenceDigest: digest,
          passageKey: parsedResponse.passageKey, responseHash, responseBytes,
          provider: aiResult.provider, model: aiResult.model,
          timeoutMs: aiResult.timeoutMs, finishReason: aiResult.finishReason
        });
        return publicRecord(base);
      } catch (error) {
        if (error.artifact && !artifactWritten) {
          this.logger.writeArtifact({ blueprintId, ...error.artifact });
          artifactWritten = true;
        }
        if (!(error instanceof TerminalRealmBlueprintError)) {
          error = new TerminalRealmBlueprintError('AI 图纸生成失败', 'AI_CALL_FAILED', 502, { blueprintId });
        }
        if (!error.blueprintId) error.blueprintId = blueprintId;
        this._reject(base, error, { durationMs: Date.now() - startedAt, responseHash, responseBytes });
        throw error;
      }
    });
  }

  async _ownedRecord(blueprintId, userId, resolveOwnedSave) {
    assertNonEmptyString(blueprintId, 'blueprintId');
    const record = this.registry.get(blueprintId);
    if (!record || record.userId !== userId) {
      throw new TerminalRealmBlueprintError('图纸不存在或不属于当前用户', 'BLUEPRINT_NOT_FOUND', 404);
    }
    const owned = await resolveOwnedSave({ userId, saveId: record.saveId });
    if (!owned || owned.gameId !== record.gameId) {
      throw new TerminalRealmBlueprintError('存档不存在或不属于当前用户', 'OWNED_SAVE_NOT_FOUND', 404);
    }
    return { record, owned };
  }

  async state({ blueprintId, userId }, { resolveOwnedSave }) {
    assertExactKeys({ blueprintId }, ['blueprintId'], 'state');
    const { record } = await this._ownedRecord(blueprintId, userId, resolveOwnedSave);
    return publicRecord(record);
  }

  async activate({ blueprintId, userId }, dependencies) {
    assertExactKeys({ blueprintId }, ['blueprintId'], 'activate');
    const { record } = await this._ownedRecord(blueprintId, userId, dependencies.resolveOwnedSave);
    const key = this.registry.keyOf(record);
    return runSingleflight(this.registry.activationInflight, key, async () => {
      const previous = this.registry.saveLocks.get(record.saveId) || Promise.resolve();
      const run = previous.catch(() => {}).then(async () => {
        const current = this.registry.get(blueprintId);
        if (current.status === 'activated') return publicRecord(current);
        if (current.status !== 'candidate' || !current.candidate) {
          throw new TerminalRealmBlueprintError('rejected 图纸不得激活', 'BLUEPRINT_REJECTED', 409, { blueprintId });
        }
        const startedAt = Date.now();
        try {
          const policy = policyFor(current.policyId);
          const evidence = await dependencies.projectEvidence({
            gameId: current.gameId,
            parentSceneId: current.parentSceneId
          });
          const digest = evidenceDigest(evidence);
          if (digest !== current.evidenceDigest) {
            throw new TerminalRealmBlueprintError('真实 Scene 证据已变化', 'EVIDENCE_CHANGED', 409, { blueprintId });
          }
          const passage = validateCandidate(current.candidate, policy, current.evidence);
          if (this.registry.countActivated(current.saveId) >= policy.maxPassagesPerSave) {
            throw new TerminalRealmBlueprintError('本存档 AI 动态 passage 数量已达上限', 'PASSAGE_LIMIT_REACHED', 409, { blueprintId });
          }
          current.passage = passage;
          current.status = 'activated';
          current.activatedAt = new Date().toISOString();
          current.rejectedReason = null;
          this.registry.put(current);
          this._log({
            blueprintId, saveId: current.saveId, parentSceneId: current.parentSceneId,
            policyId: current.policyId, stage: '图纸-激活', result: 'activated',
            reasonCode: null, durationMs: Date.now() - startedAt, evidenceDigest: digest,
            passageKey: current.candidate.passageKey
          });
          return publicRecord(current);
        } catch (error) {
          if (!(error instanceof TerminalRealmBlueprintError)) {
            error = new TerminalRealmBlueprintError('图纸激活失败', 'ACTIVATION_FAILED', 500, { blueprintId });
          }
          this._reject(current, error, { durationMs: Date.now() - startedAt });
          throw error;
        }
      });
      this.registry.saveLocks.set(record.saveId, run);
      try {
        return await run;
      } finally {
        if (this.registry.saveLocks.get(record.saveId) === run) this.registry.saveLocks.delete(record.saveId);
      }
    });
  }

  resolvePassage({ saveId, parentSceneId, passageId }) {
    return this.registry.getActivatedPassage({ saveId, parentSceneId, passageId });
  }

  getBlueprintForPassage(identity) {
    return publicRecord(this.registry.getActivatedBlueprint(identity));
  }

  getEvidenceForPassage(identity) {
    const record = this.registry.getActivatedBlueprint(identity);
    return record ? clone(record.evidence) : null;
  }

  assertEvidenceForEnter(identity, currentEvidence) {
    const record = this.registry.getActivatedBlueprint(identity);
    if (!record) return null;
    if (evidenceDigest(currentEvidence) !== record.evidenceDigest) {
      const error = new TerminalRealmBlueprintError('真实 Scene 证据已变化，禁止进入', 'EVIDENCE_CHANGED', 409, { blueprintId: record.blueprintId });
      this._log({
        blueprintId: record.blueprintId, saveId: record.saveId, parentSceneId: record.parentSceneId,
        policyId: record.policyId, stage: '图纸-拒绝', result: 'rejected',
        reasonCode: error.code, durationMs: 0, evidenceDigest: record.evidenceDigest,
        passageKey: record.candidate.passageKey
      });
      throw error;
    }
    return publicRecord(record);
  }

  nextGeneratorAttempt(blueprintId) {
    const next = (this.registry.generatorAttempts.get(blueprintId) || 0) + 1;
    this.registry.generatorAttempts.set(blueprintId, next);
    return next;
  }
}

const sharedService = new TerminalRealmBlueprintService();

module.exports = sharedService;
module.exports.TerminalRealmBlueprintService = TerminalRealmBlueprintService;
module.exports.TerminalRealmBlueprintRegistry = TerminalRealmBlueprintRegistry;
module.exports.TerminalRealmBlueprintError = TerminalRealmBlueprintError;
module.exports.POLICIES = POLICIES;
module.exports.POLICY_ID = POLICY_ID;
module.exports.PARENT_SCENE_ID = PARENT_SCENE_ID;
module.exports.PASSAGE_KEY = PASSAGE_KEY;
module.exports.evidenceDigest = evidenceDigest;
module.exports.availableEvidenceRefs = availableEvidenceRefs;
module.exports.validateCandidate = validateCandidate;
module.exports.publicRecord = publicRecord;
module.exports.callRealAi = callRealAi;
module.exports.stableBlueprintKey = stableKey;
