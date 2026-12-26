'use strict';

const mongoose = require('mongoose');

const explorationTurnSchema = new mongoose.Schema({
  input: { type: String, required: true, maxlength: 1000 },
  response: { type: String, required: true, maxlength: 3000 },
  createdAt: { type: Date, required: true }
}, { _id: false });

const explorationSchema = new mongoose.Schema({
  openingText: { type: String, default: '', maxlength: 4000 },
  turns: {
    type: [explorationTurnSchema],
    default: [],
    validate: {
      validator: value => Array.isArray(value) && value.length <= 20,
      message: 'exploration.turns 最多 20 轮'
    }
  },
  updatedAt: { type: Date, default: null }
}, { _id: false });

/** 正式档内终态游境；只保存 activated/exploring/sealed，不保存 candidate/rejected。 */
const terminalRealmSchema = new mongoose.Schema({
  saveId: { type: String, required: true },
  userId: { type: String, required: true },
  gameId: { type: String, required: true },
  parentSceneId: { type: String, required: true },
  passageKey: { type: String, required: true },
  blueprintId: { type: String, required: true },
  activationId: { type: String, required: true },
  origin: { type: String, required: true, enum: ['author', 'ai_save'], default: 'ai_save' },
  contractVersion: { type: Number, required: true, min: 1, max: 2, default: 1 },
  designDigest: { type: String, default: '' },
  policySnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
  designSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
  status: { type: String, required: true, enum: ['activated', 'exploring', 'sealed'], default: 'activated' },
  passage: { type: mongoose.Schema.Types.Mixed, required: true },
  motifs: { type: [String], default: [] },
  atmosphere: { type: String, default: '' },
  evidence: { type: mongoose.Schema.Types.Mixed, required: true },
  evidenceDigest: { type: String, required: true },
  localRealmId: { type: String, required: true },
  sealedText: { type: String, default: '' },
  // P2.8：explore 的持久互动正文；terminal 始终为 null，sealed 后保留供审计，不再续写。
  exploration: { type: explorationSchema, default: null },
  generationState: { type: String, required: true, enum: ['idle', 'running'], default: 'idle' },
  generationOwner: { type: String, default: '' },
  generationLeaseUntil: { type: Date, default: null },
  generationClaimToken: { type: String, default: '' },
  claimEvidenceDigest: { type: String, default: '' },
  claimDesignDigest: { type: String, default: '' },
  generationAttempt: { type: Number, default: 0, min: 0 },
  lastGenerationError: { type: String, default: '' },
  // 仅供同 token 的“已提交、响应前崩溃”重试识别；不出现在公开 API。
  sealedClaimToken: { type: String, default: '' },
  // P2.5C：sealed 的派生游境珠状态；珠不是 active view/sealedText 的反控权威。
  realmBeadStatus: { type: String, required: true, enum: ['pending', 'written', 'failed'], default: 'pending' },
  realmBeadEntryId: { type: String, default: '' },
  // active view 是唯一“玩家正在此境”的载体；不写 UserSave/currentLocation，也不入珠。
  view: {
    active: { type: Boolean, default: false },
    activeAt: { type: Date, default: null },
    leftAt: { type: Date, default: null }
  },
  activatedAt: { type: Date, default: null },
  sealedAt: { type: Date, default: null }
}, { timestamps: true });

terminalRealmSchema.index({ saveId: 1, parentSceneId: 1, passageKey: 1 }, { unique: true });
terminalRealmSchema.index({ saveId: 1, status: 1 });
terminalRealmSchema.index({ userId: 1, saveId: 1 });
terminalRealmSchema.index({ blueprintId: 1 });
terminalRealmSchema.index(
  { userId: 1, saveId: 1, 'view.active': 1 },
  {
    name: 'terminal_realm_one_active_view',
    unique: true,
    partialFilterExpression: { 'view.active': true }
  }
);

module.exports = mongoose.model('TerminalRealm', terminalRealmSchema, 'terminal_realms');
