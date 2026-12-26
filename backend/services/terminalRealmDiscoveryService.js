'use strict';

const crypto = require('crypto');
const Logger = require('../utils/logger');

const DISCOVERY_COLLECTION = 'terminal_realm_discoveries';

function identityOf(input) {
  return {
    userId: input.userId,
    saveId: input.saveId,
    parentSceneId: input.parentSceneId,
    passageKey: input.passageKey,
    origin: input.origin
  };
}

function deriveDiscoveryKey(input) {
  const identity = identityOf(input);
  const digest = crypto.createHash('sha256')
    .update(JSON.stringify([identity.userId, identity.saveId, identity.parentSceneId, identity.passageKey, identity.origin]), 'utf8')
    .digest('hex');
  return `realm-discovery-${digest}`;
}

class TerminalRealmDiscoveryService {
  constructor(options = {}) {
    this.models = options.models || require('../models');
    this.markDirty = options.markDirty || (() => {});
    this.hooks = options.hooks || {};
  }

  async _mark() {
    try { await this.markDirty(DISCOVERY_COLLECTION); } catch (error) {
      Logger.warn(`[TerminalRealmDiscovery] dirty 标记失败: ${error.message}`);
    }
  }

  _identity(input) {
    const identity = identityOf(input);
    for (const [field, value] of Object.entries(identity)) {
      if (typeof value !== 'string' || !value.trim()) {
        const error = new Error(`${field} 必须是非空字符串`);
        error.code = 'INVALID_DISCOVERY_IDENTITY';
        error.status = 400;
        throw error;
      }
    }
    if (!['author', 'ai_save'].includes(identity.origin)) {
      const error = new Error('origin 必须为 author|ai_save');
      error.code = 'INVALID_DISCOVERY_ORIGIN';
      error.status = 400;
      throw error;
    }
    return identity;
  }

  async discover(input) {
    const identity = this._identity(input);
    const discoveredVia = input.discoveredVia;
    if (!['view', 'explore', 'interaction'].includes(discoveredVia)) {
      const error = new Error('discoveredVia 必须为 view|explore|interaction');
      error.code = 'INVALID_DISCOVERY_VIA';
      error.status = 400;
      throw error;
    }
    const discoveryKey = deriveDiscoveryKey(identity);
    const lastDesignDigest = typeof input.lastDesignDigest === 'string' ? input.lastDesignDigest : '';
    await this.hooks.beforeDiscovery?.({ ...identity, discoveryKey, discoveredVia });
    let record = await this.models.TerminalRealmDiscovery.findOne(identity).lean();
    let created = false;
    if (!record) {
      try {
        record = await this.models.TerminalRealmDiscovery.findOneAndUpdate(identity, {
          $setOnInsert: {
            _id: discoveryKey,
            discoveryKey,
            gameId: input.gameId,
            discoveredVia,
            discoveredAt: new Date()
          },
          $set: { lastDesignDigest }
        }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
        created = true;
        await this._mark();
      } catch (error) {
        if (error?.code !== 11000) throw error;
        record = await this.models.TerminalRealmDiscovery.findOne(identity).lean();
      }
    }
    if (!record) {
      const error = new Error('发现记录写入后读取失败');
      error.code = 'DISCOVERY_WRITE_FAILED';
      error.status = 500;
      throw error;
    }
    if (!created && (record.lastDesignDigest || '') !== lastDesignDigest) {
      record = await this.models.TerminalRealmDiscovery.findOneAndUpdate(identity, {
        $set: { lastDesignDigest }
      }, { new: true }).lean();
      await this._mark();
    }
    await this.hooks.afterDiscovery?.({ ...identity, discoveryKey, discoveredVia, record, created });
    try {
      require('../utils/probeLogger').probe('游境-发现',
        `档=${identity.saveId} 境=${identity.passageKey} 来源=${identity.origin} 方式=${discoveredVia} 结果=${created ? '首发现' : '继承'} 发现时刻=${record.discoveredAt?.toISOString?.() || ''}`);
    } catch (_) { /* 探针静默，不影响主流程 */ }
    return { record, created };
  }

  async list(input) {
    for (const field of ['userId', 'saveId', 'parentSceneId']) {
      if (typeof input[field] !== 'string' || !input[field].trim()) {
        const error = new Error(`${field} 必须是非空字符串`);
        error.code = 'INVALID_DISCOVERY_IDENTITY';
        error.status = 400;
        throw error;
      }
    }
    const query = {
      userId: input.userId,
      saveId: input.saveId,
      parentSceneId: input.parentSceneId,
      ...(input.origin ? { origin: input.origin } : {}),
      ...(Array.isArray(input.passageKeys) ? { passageKey: { $in: input.passageKeys } } : {})
    };
    return this.models.TerminalRealmDiscovery.find(query).lean();
  }
}

const shared = new TerminalRealmDiscoveryService();

module.exports = shared;
module.exports.TerminalRealmDiscoveryService = TerminalRealmDiscoveryService;
module.exports.DISCOVERY_COLLECTION = DISCOVERY_COLLECTION;
module.exports.deriveDiscoveryKey = deriveDiscoveryKey;
module.exports.identityOf = identityOf;
