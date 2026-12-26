'use strict';

const mongoose = require('mongoose');

/**
 * AI 图纸请求、候选与激活 Saga。运行时档内记录，无世界模板权威。
 * 唯一写口：services/terminalRealmProductionService.js。
 */
const terminalBlueprintSchema = new mongoose.Schema({
  blueprintId: { type: String, required: true },
  requestId: { type: String, required: true },
  requestDigest: { type: String, required: true },
  userId: { type: String, required: true },
  saveId: { type: String, required: true },
  gameId: { type: String, required: true },
  parentSceneId: { type: String, required: true },
  policyId: { type: String, required: true },
  origin: { type: String, required: true, enum: ['author', 'ai_save'], default: 'ai_save' },
  contractVersion: { type: Number, required: true, min: 1, max: 2, default: 1 },
  designDigest: { type: String, default: '' },
  policySnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
  designSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
  status: {
    type: String,
    required: true,
    enum: ['generating', 'candidate', 'activated', 'rejected'],
    default: 'generating'
  },
  candidate: { type: mongoose.Schema.Types.Mixed, default: null },
  themeSource: { type: String, default: null, enum: ['ai', 'fallback', null] },
  passage: { type: mongoose.Schema.Types.Mixed, default: null },
  motifs: { type: [String], default: [] },
  atmosphere: { type: String, default: '' },
  evidence: { type: mongoose.Schema.Types.Mixed, default: null },
  evidenceDigest: { type: String, default: '' },
  realmId: { type: String, default: null },
  rejectedReason: { type: String, default: '' },
  workOwner: { type: String, default: '' },
  workLeaseUntil: { type: Date, default: null },
  workClaimToken: { type: String, default: '' },
  // P2.6 D2：AI explore 同 user/save/parent/dimension 的目标级在办锁；requestId 只负责请求幂等。
  exploreTargetKey: { type: String, default: '' },
  exploreTargetActive: { type: Boolean, default: false },
  activationId: { type: String, default: null },
  activationState: {
    type: String,
    required: true,
    enum: ['none', 'activating', 'quota_reserved', 'realm_created', 'completed'],
    default: 'none'
  },
  lastWorkError: { type: String, default: '' },
  activatedAt: { type: Date, default: null }
}, { timestamps: true });

terminalBlueprintSchema.index({ blueprintId: 1 }, { unique: true });
terminalBlueprintSchema.index({ userId: 1, saveId: 1, requestId: 1 }, { unique: true });
terminalBlueprintSchema.index({ saveId: 1, parentSceneId: 1, status: 1 });
terminalBlueprintSchema.index(
  { exploreTargetKey: 1, exploreTargetActive: 1 },
  {
    name: 'terminal_realm_explore_target_unique',
    unique: true,
    partialFilterExpression: { exploreTargetActive: true }
  }
);

module.exports = mongoose.model('TerminalBlueprint', terminalBlueprintSchema, 'terminal_blueprints');
