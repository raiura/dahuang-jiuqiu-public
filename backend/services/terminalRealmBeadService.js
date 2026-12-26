'use strict';

const Logger = require('../utils/logger');
const chronicleService = require('./chronicleService');
const ownerResolver = require('./ownerResolver');
const {
  deriveRealmBeadEntryId,
  buildRealmSummary,
  isNarrativeRealmSummary
} = require('./terminalRealmNarrative');

const CHRONICLE_COLLECTION = 'chronicle-v2';
const REALM_COLLECTION = 'terminal_realms';

class TerminalRealmBeadService {
  constructor(options = {}) {
    this.models = options.models || require('../models');
    this.record = options.record || (data => chronicleService.record(data));
    this.ownerResolver = options.ownerResolver || ownerResolver;
    this.markDirty = options.markDirty || (() => {});
    this.hooks = options.hooks || {};
  }

  deriveEntryId(localRealmId) {
    return deriveRealmBeadEntryId(localRealmId);
  }

  async _mark(...collections) {
    for (const collection of new Set(collections)) {
      try { await this.markDirty(collection); } catch (error) {
        Logger.warn(`[TerminalRealmBead] dirty 标记失败 ${collection}: ${error.message}`);
      }
    }
  }

  async _readExisting(entryId) {
    if (!entryId) return null;
    return this.models.ChronicleV2.findOne({ entryId }).lean();
  }

  _assertExistingMatches(existing, realm, entryId) {
    const match = existing
      && existing.entryId === entryId
      && existing.gameId === realm.gameId
      && existing.saveId === realm.saveId
      && existing.eventType === 'realm'
      && existing.beadType === 'realm'
      && existing.ownerType === 'playerCharacter'
      && existing.ownerId
      && existing.metadata?.realm?.localRealmId === realm.localRealmId;
    if (!match) {
      const error = new Error('确定性 realm entryId 已属于另一份内容，拒绝覆盖');
      error.code = 'REALM_BEAD_ENTRY_CONFLICT';
      throw error;
    }
    return existing;
  }

  async _markWritten(realm, entryId, bead, alreadyPresent) {
    await this.models.TerminalRealm.updateOne({ _id: realm._id }, {
      $set: { realmBeadStatus: 'written', realmBeadEntryId: entryId }
    });
    await this._mark(REALM_COLLECTION, CHRONICLE_COLLECTION);
    return { status: alreadyPresent ? 'existing' : 'written', entryId, bead };
  }

  async _markFailed(realm, entryId, error) {
    try {
      // 另一个并发写口已成功时，晚到的失败不得把 written 改回 failed。
      await this.models.TerminalRealm.updateOne({
        _id: realm._id,
        realmBeadStatus: { $ne: 'written' }
      }, {
        $set: { realmBeadStatus: 'failed', realmBeadEntryId: entryId }
      });
      await this._mark(REALM_COLLECTION);
    } catch (statusError) {
      // 派生态自身回写失败也不得把 sealed/生成主链拖回；pending 留待下一次恢复。
      Logger.warn(`[TerminalRealmBead] 派生态回写失败（sealed 不变）: ${statusError.message}`);
      return {
        status: 'failed',
        entryId,
        error: `${error?.message || String(error)}；realmBeadStatus 回写失败：${statusError.message}`,
        statusError: statusError.message
      };
    }
    return { status: 'failed', entryId, error: error?.message || String(error) };
  }

  async _buildBeadData(realm) {
    const resolved = await this.ownerResolver.resolvePlayerOwnerForSave({ saveId: realm.saveId });
    if (!resolved?.ownerId || resolved.ownerType !== 'playerCharacter') {
      const error = new Error('当前存档未解析到唯一 playerCharacter，游境珠保持待恢复');
      error.code = 'REALM_PLAYER_CHARACTER_NOT_FOUND';
      throw error;
    }
    const owner = await this.ownerResolver.resolveOwner({
      ownerType: 'playerCharacter', ownerId: resolved.ownerId, lean: true
    });
    if (!owner?.doc?._id) {
      const error = new Error('UserCharacter 不存在，游境珠保持待恢复');
      error.code = 'REALM_USER_CHARACTER_NOT_FOUND';
      throw error;
    }
    const save = await this.models.UserSave.findById(realm.saveId)
      .select('data.worldState.gameTime').lean();
    const summary = buildRealmSummary(realm);
    if (!isNarrativeRealmSummary(summary)) {
      const error = new Error('游境 summary 不是合格的叙事点题');
      error.code = 'REALM_SUMMARY_NOT_NARRATIVE';
      throw error;
    }
    return {
      entryId: this.deriveEntryId(realm.localRealmId),
      gameId: realm.gameId,
      saveId: realm.saveId,
      userId: realm.userId,
      layer: 1,
      layerType: 'hour',
      spacetime: { ...(save?.data?.worldState?.gameTime || {}), sceneId: realm.parentSceneId },
      sceneId: realm.parentSceneId,
      ownerType: 'playerCharacter',
      ownerId: String(owner.ownerId),
      characterAnchor: {
        characterId: String(owner.ownerId),
        characterName: owner.name || owner.doc.name || owner.doc.characterName || ''
      },
      eventType: 'realm',
      beadType: 'realm',
      source: realm.origin === 'author' ? 'author' : 'ai',
      summary,
      flesh: realm.sealedText,
      narrativeDensity: 'flesh',
      metadata: {
        realm: {
          localRealmId: realm.localRealmId,
          parentSceneId: realm.parentSceneId,
          passageKey: realm.passageKey,
          blueprintId: realm.blueprintId,
          origin: realm.origin,
          designDigest: realm.designDigest || '',
          evidenceDigest: realm.evidenceDigest || '',
          terminal: true
        }
      }
    };
  }

  async ensureForRealm(realm) {
    const entryId = this.deriveEntryId(realm?.localRealmId);
    if (!realm || realm.status !== 'sealed' || !entryId) {
      return { status: 'skipped', entryId: entryId || null, reason: 'not-sealed-or-missing-id' };
    }
    try {
      const existing = await this._readExisting(entryId);
      if (existing) {
        this._assertExistingMatches(existing, realm, entryId);
        return this._markWritten(realm, entryId, existing, true);
      }
      const data = await this._buildBeadData(realm);
      const created = await this.record(data);
      await this.hooks.afterRecord?.({ realm, bead: created, entryId });
      const persisted = created?.toObject ? created.toObject() : created;
      return this._markWritten(realm, entryId, persisted || await this._readExisting(entryId), false);
    } catch (error) {
      if (error?.code === 11000) {
        try {
          const existing = await this._readExisting(entryId);
          this._assertExistingMatches(existing, realm, entryId);
          return await this._markWritten(realm, entryId, existing, true);
        } catch (readbackError) {
          return this._markFailed(realm, entryId, readbackError);
        }
      }
      Logger.warn(`[TerminalRealmBead] sealed=${realm.localRealmId} 派生写珠失败（封存不变，待恢复）: ${error.message}`);
      try {
        require('../utils/probeLogger').probe('游境珠-派生', `档=${realm.saveId} 境=${realm.localRealmId} 结果=失败 因=${error.code || error.message}`);
      } catch (_) { /* 探针静默 */ }
      return this._markFailed(realm, entryId, error);
    }
  }

  /** 只扫 C 已标记的 sealed；无 realmBeadStatus 的历史 sealed 绝不批量回填。 */
  async recover(filter = {}) {
    const query = {
      status: 'sealed',
      realmBeadStatus: { $in: ['pending', 'failed', 'written'] },
      ...(filter.saveId ? { saveId: filter.saveId } : {}),
      ...(filter.localRealmId ? { localRealmId: filter.localRealmId } : {})
    };
    const pending = await this.models.TerminalRealm.find(query).sort({ sealedAt: 1, _id: 1 }).lean();
    const result = { scanned: pending.length, written: 0, existing: 0, failed: 0, errors: [] };
    for (const realm of pending) {
      const outcome = await this.ensureForRealm(realm);
      if (outcome.status === 'written') result.written += 1;
      else if (outcome.status === 'existing') result.existing += 1;
      else if (outcome.status === 'failed') {
        result.failed += 1;
        result.errors.push({ localRealmId: realm.localRealmId, error: outcome.error });
      }
    }
    return result;
  }
}

const shared = new TerminalRealmBeadService();

module.exports = shared;
module.exports.TerminalRealmBeadService = TerminalRealmBeadService;
module.exports.deriveRealmBeadEntryId = deriveRealmBeadEntryId;
