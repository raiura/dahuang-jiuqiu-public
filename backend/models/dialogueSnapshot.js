const mongoose = require('mongoose');

/**
 * 对话回合快照（Replay Snapshot）
 *
 * P1: 只保存 worldState.gameTime，用于历史按年月日分组与后续重播定位。
 * P2: 再扩展 worldState / vrc / segments 字段，实现 galgame 式重播。
 *
 * 设计为独立集合的原因（参见 DESIGN-2026-0713-DIALOGUE-HISTORY v1.2）：
 * 1. 保持 dialogues 集合轻量，避免内嵌大字段放大历史列表查询。
 * 2. 快照可独立归档、清理、按需投影。
 * 3. 便于问题定位，数据边界清晰。
 */
const dialogueSnapshotSchema = new mongoose.Schema({
  _id: {
    type: String
  },
  // 关联 dialogue._id，便于反向查询与重播时一一对应
  dialogueId: {
    type: String,
    index: true
  },
  // 关联存档（必须），用于按存档隔离查询
  saveId: {
    type: String,
    required: true,
    index: true
  },
  // 关联用户
  userId: {
    type: String,
    ref: 'User'
  },
  // 关联游戏
  gameId: {
    type: String
  },
  // 玩家输入（冗余，便于快照自解释）
  userMessage: {
    type: String
  },
  // P1: 只保存游戏时间；P2 再扩展完整 worldState
  gameTime: {
    type: Object
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

// 复合索引：按存档+时间查询快照
dialogueSnapshotSchema.index({ saveId: 1, createdAt: -1 });
// 按日期聚合时需要 createdAt 索引支持
dialogueSnapshotSchema.index({ saveId: 1, createdAt: 1 });

dialogueSnapshotSchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'mem_snap_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
});

module.exports = mongoose.model('DialogueSnapshot', dialogueSnapshotSchema);
