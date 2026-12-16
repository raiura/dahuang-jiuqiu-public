/**
 * @file backend/models/worldLog.js
 * @description 世界志（game 级轻量记档）—— TD-HUANGJI-V2-P2 决策点④案A（雷定音 2026-08-28）
 *
 * 哲学锚：编辑器易帜=世界模板事件（开发部改本体），不落任何玩家存档珠——chronicle-v2 saveId
 * required 三层锁死（71 清单 §4.2），哨兵变体语义破产（附录A 两案对比）。归位口径（DESIGN 决策点④）：
 * 编辑器易帜→game 级世界志（本集合·不占 save 珠）；玩法易帜（W-D 起 leader_move 出境触发）→save 珠
 * （territoryService.recordOwnershipChangeBeads 保留预留）。
 *
 * 边界（boundary 暗卫）：唯一写口=WorldLogService.recordFactionChange（services/worldLogService.js）；
 * 备份自动覆盖（backupService fullBackup 遍历 mongoose.models，注册即纳管，零额外登记——71 清单 §4.3）。
 *
 * 最小契约（71 清单 §四锚+§7.3 同批补登 registry-worldlog.json）：
 *   entryId/gameId/sceneId/from/to/trigger/source/affected（createdAt=框架 timestamps）；
 *   不落 spacetime/summary 叙事肉——game 层轻量记档非珠。
 *
 * @module models/worldLog
 * @author 大荒九丘
 * @version 1.0.0
 */

const mongoose = require('mongoose');

const worldLogSchema = new mongoose.Schema({
  // === 唯一标识 ===
  entryId: {
    type: String,
    required: true,
    unique: true,
    index: true
  },

  gameId: {
    type: String,
    required: true,
    index: true
  },

  // 易帜场景（sceneId 权威——与归属行/染色同源）
  sceneId: {
    type: String,
    required: true,
    index: true
  },

  // 易帜前后归属 { factionId, factionName }（null=无主·与 diffOwnershipChange from/to 同形状）
  from: { type: mongoose.Schema.Types.Mixed, default: null },
  to: { type: mongoose.Schema.Types.Mixed, default: null },

  // 触发口径（对齐 chronicle TRIGGER_LABEL.territory_change='领地生变'）
  trigger: { type: String, default: 'territory_change', index: true },

  // 来源（'editor'=编辑器易帜；W-D 玩法易帜届时扩值）
  source: { type: String, default: 'editor' },

  // 受影响节点数（per-PUT diff 计数·可真知）
  affected: { type: Number, default: 0 }
}, { timestamps: true });

worldLogSchema.index({ gameId: 1, trigger: 1 });

module.exports = mongoose.model('WorldLog', worldLogSchema);
