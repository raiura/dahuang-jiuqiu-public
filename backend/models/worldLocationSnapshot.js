const mongoose = require('mongoose');

/**
 * 世界位置快照模型
 * 每次时间推进后自动记录所有实体位置
 */
const worldLocationSnapshotSchema = new mongoose.Schema({
  gameId: { type: String, required: true, index: true },
  saveId: { type: String, index: true },

  // 真实时间戳
  timestamp: { type: Date, default: Date.now, index: true },

  // 游戏时间
  gameTime: {
    year: Number,
    month: Number,
    day: Number,
    hour: Number,
    elapsedHours: Number
  },

  // 位置列表
  locations: [{
    entityId: { type: String, required: true },
    entityType: { type: String, enum: ['character', 'player', 'object'], default: 'character' },
    sceneId: { type: String, default: '' },
    source: { type: String, default: 'unknown' },
    confidence: { type: Number, min: 0, max: 1, default: 0 }
  }]
}, {
  timestamps: true
});

// 索引
worldLocationSnapshotSchema.index({ gameId: 1, saveId: 1, timestamp: -1 });
worldLocationSnapshotSchema.index({ 'locations.entityId': 1, timestamp: -1 });

module.exports = mongoose.model('WorldLocationSnapshot', worldLocationSnapshotSchema);
