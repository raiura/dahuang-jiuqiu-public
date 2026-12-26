'use strict';

const crypto = require('crypto');

const TERMINAL_REPLY = '此处已到尽头。可回看旧痕，或沿原路返回。';
const PASSAGE_KEYS = ['passageId', 'parentSceneId', 'dimension', 'title', 'enabled', 'scope', 'terminal'];
const EVIDENCE_KEYS = ['gameId', 'description', 'sixViews', 'sixViewPrompt', 'history', 'children', 'unknowns', 'sourceRefs'];
const SIX_VIEW_DIMENSIONS = ['地底', '地表', '人境', '天际', '灵脉', '虚空'];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertExactKeys(value, allowed, label) {
  if (!isPlainObject(value)) {
    throw new TerminalRealmError(`${label} 必须是对象`, `INVALID_${label.toUpperCase()}`, 400);
  }
  const keys = Object.keys(value).sort();
  const expected = [...allowed].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new TerminalRealmError(`${label} 字段必须严格为 ${allowed.join(',')}`, `INVALID_${label.toUpperCase()}`, 400);
  }
}

function assertNonEmptyString(value, field, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TerminalRealmError(`${label}.${field} 必须是非空字符串`, `INVALID_${label.toUpperCase()}`, 400);
  }
}

function validatePassage(passage) {
  assertExactKeys(passage, passage.interactionMode === undefined ? PASSAGE_KEYS : [...PASSAGE_KEYS, 'interactionMode'], 'passage');
  for (const field of ['passageId', 'parentSceneId', 'dimension', 'title']) {
    assertNonEmptyString(passage[field], field, 'passage');
  }
  if (!SIX_VIEW_DIMENSIONS.includes(passage.dimension)) {
    throw new TerminalRealmError('passage.dimension 只接受六观维度', 'INVALID_PASSAGE', 400);
  }
  if (typeof passage.enabled !== 'boolean' || typeof passage.terminal !== 'boolean') {
    throw new TerminalRealmError('passage.enabled/terminal 必须是布尔值', 'INVALID_PASSAGE', 400);
  }
  if (passage.scope !== 'save' || passage.terminal !== true) {
    throw new TerminalRealmError('只接受 scope=save 且 terminal=true 的 passage', 'INVALID_PASSAGE', 400);
  }
  if (passage.interactionMode !== undefined && !['terminal', 'explore'].includes(passage.interactionMode)) {
    throw new TerminalRealmError('passage.interactionMode 只能为 terminal 或 explore', 'INVALID_PASSAGE', 400);
  }
  if (!passage.enabled) {
    throw new TerminalRealmError('passage 未启用', 'PASSAGE_DISABLED', 403);
  }
  return clone(passage);
}

function validateEvidence(evidence) {
  assertExactKeys(evidence, EVIDENCE_KEYS, 'evidence');
  for (const field of ['gameId', 'description', 'sixViewPrompt', 'history']) {
    if (typeof evidence[field] !== 'string') {
      throw new TerminalRealmError(`evidence.${field} 必须是字符串`, 'INVALID_EVIDENCE', 400);
    }
  }
  if (!['on', 'off'].includes(evidence.sixViewPrompt)) {
    throw new TerminalRealmError('evidence.sixViewPrompt 只接受 on/off', 'INVALID_EVIDENCE', 400);
  }
  for (const field of ['sixViews', 'children', 'unknowns', 'sourceRefs']) {
    if (!Array.isArray(evidence[field])) {
      throw new TerminalRealmError(`evidence.${field} 必须是数组`, 'INVALID_EVIDENCE', 400);
    }
  }
  if (evidence.sourceRefs.some(ref => typeof ref !== 'string' || !ref.trim())) {
    throw new TerminalRealmError('evidence.sourceRefs 只能含非空字符串', 'INVALID_EVIDENCE', 400);
  }
  return clone(evidence);
}

function stableKey({ saveId, parentSceneId, passageId }) {
  return JSON.stringify([saveId, parentSceneId, passageId]);
}

function deriveLocalRealmId(key) {
  return `local-realm-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
}

class TerminalRealmError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name = 'TerminalRealmError';
    this.code = code;
    this.status = status;
  }
}

/**
 * 测试内部原型的唯一存储适配器。
 * records 只保存 sealed；opened 永不落 records，inflight 仅保存在办 Promise。
 */
class TerminalRealmMemoryStore {
  constructor() {
    this.records = new Map();
    this.inflight = new Map();
  }

  async getSealed(key, { userId, saveId } = {}) {
    const record = this.records.get(key);
    if (!record || record.state !== 'sealed') return null;
    if (userId !== undefined && record.userId !== userId) return null;
    if (saveId !== undefined && record.saveId !== saveId) return null;
    return clone(record);
  }

  async putSealed(record) {
    if (!record || record.state !== 'sealed' || typeof record.sealedText !== 'string') {
      throw new TerminalRealmError('只允许写入完整 sealed 记录', 'INVALID_SEALED_RECORD', 500);
    }
    const existing = this.records.get(record.key);
    if (existing) {
      if (existing.localRealmId !== record.localRealmId || existing.sealedText !== record.sealedText) {
        throw new TerminalRealmError('同稳定键已有不同封存内容', 'SEALED_CONFLICT', 409);
      }
      return clone(existing);
    }
    this.records.set(record.key, clone(record));
    return clone(record);
  }

  async runInflight(key, work) {
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const promise = Promise.resolve().then(work);
    this.inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.inflight.get(key) === promise) this.inflight.delete(key);
    }
  }

  listSealed({ userId, saveId } = {}) {
    return [...this.records.values()]
      .filter(record => record.state === 'sealed')
      .filter(record => userId === undefined || record.userId === userId)
      .filter(record => saveId === undefined || record.saveId === saveId)
      .map(clone);
  }

  getState(key) {
    if (this.records.get(key)?.state === 'sealed') return 'sealed';
    if (this.inflight.has(key)) return 'opened';
    return 'latent';
  }

  getInflightCount() {
    return this.inflight.size;
  }

  clear() {
    this.records.clear();
    this.inflight.clear();
  }
}

class TerminalRealmService {
  constructor({ store, generator, resolveOwnedSave, resolvePassage, isPublicScene, saveAwarePassageResolver = false }) {
    if (!store || typeof store.getSealed !== 'function'
        || typeof store.putSealed !== 'function' || typeof store.runInflight !== 'function') {
      throw new TypeError('必须显式注入支持 sealed/inflight 的测试存储适配器');
    }
    for (const [name, fn] of Object.entries({ generator, resolveOwnedSave, resolvePassage, isPublicScene })) {
      if (typeof fn !== 'function') throw new TypeError(`必须显式注入 ${name}`);
    }
    this.store = store;
    this.generator = generator;
    this.resolveOwnedSave = resolveOwnedSave;
    this.resolvePassage = resolvePassage;
    this.isPublicScene = isPublicScene;
    // P0 固定夹具保留原 resolver 实参形状；live 显式启用档内 save-aware registry。
    this.saveAwarePassageResolver = saveAwarePassageResolver === true;
  }

  async _resolveContext(input) {
    if (!isPlainObject(input)) throw new TerminalRealmError('请求必须是对象', 'INVALID_REQUEST', 400);
    for (const field of ['userId', 'saveId', 'parentSceneId', 'passageId']) {
      assertNonEmptyString(input[field], field, 'request');
    }
    const { userId, saveId, parentSceneId, passageId } = input;
    const ownedSave = await this.resolveOwnedSave({ userId, saveId });
    if (!ownedSave || ownedSave.userId !== userId || ownedSave.saveId !== saveId
        || typeof ownedSave.gameId !== 'string' || !ownedSave.gameId) {
      throw new TerminalRealmError('存档不存在或不属于当前用户', 'OWNED_SAVE_NOT_FOUND', 404);
    }

    // gameId 唯一权威：owned-save 解析结果；请求和证据包均不能覆盖。
    const gameId = ownedSave.gameId;
    const passageQuery = { gameId, parentSceneId, passageId };
    if (this.saveAwarePassageResolver) passageQuery.saveId = saveId;
    const rawPassage = await this.resolvePassage(passageQuery);
    if (!rawPassage) throw new TerminalRealmError('passage 不存在', 'PASSAGE_NOT_FOUND', 404);
    const passage = validatePassage(rawPassage);
    if (passage.parentSceneId !== parentSceneId || passage.passageId !== passageId) {
      throw new TerminalRealmError('passage 定位不一致', 'PASSAGE_MISMATCH', 400);
    }
    if (parentSceneId.startsWith('local-realm-')
        || await this.isPublicScene({ gameId, parentSceneId }) !== true) {
      throw new TerminalRealmError('passage 父级必须是已解析的公共 Scene', 'INVALID_PARENT_SCENE', 400);
    }

    const key = stableKey({ saveId, parentSceneId, passageId });
    return {
      userId, saveId, gameId, parentSceneId, passageId, passage,
      key, localRealmId: deriveLocalRealmId(key)
    };
  }

  _result(record, action, mode, extra = {}) {
    return {
      action,
      mode,
      state: mode === 'revisit' ? 'revisit' : record.state,
      persistentState: record.state,
      localRealmId: record.localRealmId,
      saveId: record.saveId,
      userId: record.userId,
      gameId: record.gameId,
      parentSceneId: record.parentSceneId,
      passageId: record.passageId,
      sealedText: record.sealedText,
      sourceRefs: clone(record.sourceRefs),
      terminal: true,
      testTool: true,
      ...extra
    };
  }

  _latent(action, context, extra = {}) {
    return {
      action,
      mode: 'latent',
      state: 'latent',
      persistentState: 'latent',
      localRealmId: null,
      saveId: context.saveId,
      userId: context.userId,
      gameId: context.gameId,
      parentSceneId: context.parentSceneId,
      passageId: context.passageId,
      sealedText: null,
      sourceRefs: [],
      terminal: true,
      testTool: true,
      ...extra
    };
  }

  async enter(input) {
    const context = await this._resolveContext(input);
    const ownership = { userId: context.userId, saveId: context.saveId };
    const existing = await this.store.getSealed(context.key, ownership);
    if (existing) return this._result(existing, 'enter', 'revisit', { generated: false });

    const evidence = validateEvidence(input.evidence);
    const projectedEvidence = {
      ...evidence,
      gameId: context.gameId,
      sixViews: evidence.sixViewPrompt === 'on' ? clone(evidence.sixViews) : []
    };

    return this.store.runInflight(context.key, async () => {
      const sealed = await this.store.getSealed(context.key, ownership);
      if (sealed) return this._result(sealed, 'enter', 'revisit', { generated: false });

      let generated;
      try {
        generated = await this.generator({
          passage: clone(context.passage),
          evidence: clone(projectedEvidence),
          identity: {
            saveId: context.saveId,
            parentSceneId: context.parentSceneId,
            passageId: context.passageId,
            localRealmId: context.localRealmId
          }
        });
      } catch (_) {
        return this._latent('enter', context, {
          generated: false,
          failed: true,
          error: '生成失败，已回到 latent；只有新的显式 enter 才能重试。'
        });
      }

      const sealedText = typeof generated === 'string' ? generated : generated && generated.sealedText;
      if (typeof sealedText !== 'string') {
        return this._latent('enter', context, {
          generated: false,
          failed: true,
          error: '生成器未返回 sealedText，已回到 latent。'
        });
      }
      const record = {
        key: context.key,
        localRealmId: context.localRealmId,
        saveId: context.saveId,
        userId: context.userId,
        gameId: context.gameId,
        parentSceneId: context.parentSceneId,
        passageId: context.passageId,
        state: 'sealed',
        sealedText,
        sourceRefs: clone(projectedEvidence.sourceRefs),
        terminal: true,
        testTool: true
      };
      const saved = await this.store.putSealed(record);
      return this._result(saved, 'enter', 'sealed', { generated: true });
    });
  }

  async read(input) {
    const context = await this._resolveContext(input);
    const record = await this.store.getSealed(context.key, {
      userId: context.userId, saveId: context.saveId
    });
    if (!record) return this._latent('read', context);
    return this._result(record, 'read', 'revisit', { generated: false });
  }

  async continueExploration(input) {
    const context = await this._resolveContext(input);
    const record = await this.store.getSealed(context.key, {
      userId: context.userId, saveId: context.saveId
    });
    if (!record) return this._latent('continue', context, { machineText: TERMINAL_REPLY, generated: false });
    return this._result(record, 'continue', 'revisit', { machineText: TERMINAL_REPLY, generated: false });
  }

  async leave(input) {
    const context = await this._resolveContext(input);
    const record = await this.store.getSealed(context.key, {
      userId: context.userId, saveId: context.saveId
    });
    if (!record) {
      return this._latent('leave', context, { view: 'parent', left: true, generated: false });
    }
    return this._result(record, 'leave', 'sealed', { view: 'parent', left: true, generated: false });
  }
}

module.exports = {
  TerminalRealmService,
  TerminalRealmMemoryStore,
  TerminalRealmError,
  TERMINAL_REPLY,
  stableKey,
  deriveLocalRealmId,
  validatePassage,
  validateEvidence
};
