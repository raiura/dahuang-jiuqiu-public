'use strict';

const mongoose = require('mongoose');

const reservationSchema = new mongoose.Schema({
  activationId: { type: String, required: true },
  passageKey: { type: String, required: true },
  realmId: { type: String, required: true },
  state: { type: String, required: true, enum: ['reserved', 'committed', 'released'], default: 'reserved' }
}, { _id: false });

/** activated+sealed 的 AI 动态 passage 数量与可恢复预占。 */
const terminalRealmQuotaSchema = new mongoose.Schema({
  saveId: { type: String, required: true },
  used: { type: Number, required: true, default: 0, min: 0 },
  policyId: { type: String, required: true },
  reservations: { type: [reservationSchema], default: [] }
}, { timestamps: true });

terminalRealmQuotaSchema.index({ saveId: 1 }, { unique: true });

module.exports = mongoose.model('TerminalRealmQuota', terminalRealmQuotaSchema, 'terminal_realm_quotas');
