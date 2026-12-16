const mongoose = require('mongoose');

const dialogueSchema = new mongoose.Schema({
  _id: { type: String },
  userMessage: {
    type: String,
    required: true
  },
  aiResponse: {
    type: Array,
    required: true
  },
  characterId: {
    type: String,
    ref: 'Character'
  },
  // P1 群像锚定：该轮对话实际参与/发言的角色 ID 列表
  participants: {
    type: [String],
    default: []
  },
  // 关联用户（用于按用户隔离查询）
  userId: {
    type: String,
    ref: 'User'
  },
  // 关联存档（用于按存档隔离查询）
  saveId: {
    type: String
  },
  // 关联游戏
  gameId: {
    type: String
  },
  // TD-P39P2（2026-08-12 雷定音）：对话发生场景——raw 段降级为「仅当前场景现场材料」的过滤键
  // 存量数据无此字段 → 天然被场景过滤排除（跨场景姿态污染即刻消失，QMZ-20260811-005 根愈路径）
  sceneId: {
    type: String,
    default: null
  },
  // DC-01 P2-6: 客户端消息唯一标识，用于前后端去重与幂等
  clientMessageId: {
    type: String,
    default: null
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

// 复合索引：按用户+存档查询对话历史
dialogueSchema.index({ userId: 1, saveId: 1, createdAt: -1 });
// P1 群像锚定：按参与者召回对话
dialogueSchema.index({ participants: 1 });

// DC-01 P2-6: clientMessageId 幂等索引（前后端去重）
// ★★N23 修正（TD-20260916-DCINDEX · 2026-09-16 雷定音 · P0 只读实测）：
//   原写法 `{ unique: true, sparse: true }` 的注释是「稀疏，兼容旧数据」——**错的口径：
//   它既不兼容，也没建成**（生产 `dialogues` 至今只有 `_id_` / `userId_1_saveId_1_createdAt_-1`
//   / `participants_1`，本索引**从未存在**）。
//   · 为什么没建成：**复合 `sparse` 不排除"字段缺失"的文档**（只有**单字段** sparse 才排除）。
//     `saveId` 恒存在 ⇒ `sparse` 对 `{saveId, clientMessageId}` **形同虚设** ⇒ 存量里
//     `clientMessageId: null`（实测 99 条）与键缺失（47 条）的文档**全被收录** ⇒ 这些文档的
//     `clientMessageId` 归一为 `null` ⇒ **多颗 null 互撞唯一键** ⇒ `createIndex` 抛错。
//   · 为什么静默：mongoose 把建索引失败发到**模型的 `'index'` 事件**上，而全仓**无人接**
//     （`grep "on('index'"` 零命中）⇒ 失败既不入库也不报警。⇒ 同批 S2 已在模型加载单点接线
//     （`utils/index-build-watch.js`），"建不起来"从此喊出声。
//   · 为什么改 partial：只索引"该键**确实是字符串**"的文档 ⇒ 790 个 string 键（实测**零重复**）
//     可干净建成；99 个 null / 47 个缺失**天然被排除**（这正是 partial 的语义）
//     ⇒ **存量数据零改动**。
//   · 同族先例：移动珠 `models/chronicle-v2.js` 的 `saveId_1_clientRequestId_1`（批三 `a746239c`）。
dialogueSchema.index(
  { saveId: 1, clientMessageId: 1 },
  { unique: true, partialFilterExpression: { clientMessageId: { $type: 'string' } } }
);

dialogueSchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'mem_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
});

module.exports = mongoose.model('Dialogue', dialogueSchema);