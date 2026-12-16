const mongoose = require('mongoose');

const settingSchema = new mongoose.Schema({
  _id: { type: String },
  apiKey: {
    type: String,
    required: true
  },
  apiUrl: {
    type: String,
    required: true
  },
  model: {
    type: String,
    required: true
  },
  // SETTINGS-P2-2026-0722: promptTemplates 字段已拆除（改由前端 localStorage 管理）
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

settingSchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'mem_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
});

module.exports = mongoose.model('Setting', settingSchema);