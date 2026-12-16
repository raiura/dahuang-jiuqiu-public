const mongoose = require('mongoose');

const gallerySchema = new mongoose.Schema({
  _id: { type: String },
  gameId: {
    type: String,
    required: true
  },
  name: {
    type: String,
    required: true
  },
  url: {
    type: String,
    required: true
  },
  type: {
    type: String,
    enum: ['background', 'character', 'expression', 'action', 'cg', 'item'],
    default: 'background'
  },
  // 角色绑定（用于角色立绘CG）
  characterId: {
    type: String,
    default: null
  },
  characterName: {
    type: String,
    default: ''
  },
  // 表情/动作类型标签
  variantTags: [{
    type: String
  }],
  tags: [{
    type: String
  }],
  description: {
    type: String,
    default: ''
  },
  // AI 生成的场景关联
  sceneTriggers: [{
    type: String
  }],
  createdAt: {
    type: Date,
    default: Date.now
  }
});

gallerySchema.index({ gameId: 1, type: 1 });
gallerySchema.index({ tags: 1 });

gallerySchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'mem_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
});

module.exports = mongoose.model('Gallery', gallerySchema);
