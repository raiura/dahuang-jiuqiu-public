'use strict';

const mongoose = require('mongoose');

/**
 * P2.6：玩家“已发现”的元数据；不是 passage/realm 第二权威。
 * 不写 active view、sealedText、quota、claim 或许可。
 */
const terminalRealmDiscoverySchema = new mongoose.Schema({
  _id: { type: String },
  discoveryKey: { type: String, required: true },
  userId: { type: String, required: true },
  saveId: { type: String, required: true },
  gameId: { type: String, required: true },
  parentSceneId: { type: String, required: true },
  passageKey: { type: String, required: true },
  origin: { type: String, required: true, enum: ['author', 'ai_save'] },
  discoveredVia: { type: String, required: true, enum: ['view', 'explore', 'interaction'] },
  discoveredAt: { type: Date, required: true },
  lastDesignDigest: { type: String, default: '' }
}, { timestamps: true });

terminalRealmDiscoverySchema.index({ discoveryKey: 1 }, { unique: true });
terminalRealmDiscoverySchema.index(
  { userId: 1, saveId: 1, parentSceneId: 1, passageKey: 1, origin: 1 },
  { name: 'terminal_realm_discovery_unique', unique: true }
);
terminalRealmDiscoverySchema.index({ userId: 1, saveId: 1, parentSceneId: 1, origin: 1 });

module.exports = mongoose.model('TerminalRealmDiscovery', terminalRealmDiscoverySchema, 'terminal_realm_discoveries');
