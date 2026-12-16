/**
 * ChronicleColdStorage — 冷层管理服务
 *
 * 职责：
 *   1. 凝练后将源珠子标记为冷层（layerStatus: 'hot' → 'cold'）
 *   2. 查询冷层珠子（按 entryId 或 recallToken）
 *
 * 设计原则：
 *   - 不迁移数据——复用现有 beadManifest.flesh 字段
 *   - 不改变 Schema——layerStatus 字段已存在于 BeadManifestSchema:62
 *   - 不引入新集合——冷热层共用 ChronicleV2
 *
 * 哲学根基：docs/会典/23-爻象珠串升维设计.md §六 原则三
 *   "日常不丢弃，血肉有冷层"——辰级珠子不删除，转入冷层归档。
 */
class ChronicleColdStorage {

  /**
   * 将指定珠子标记为冷层
   * @param {String|Array} entryIds - 珠子 entryId 或数组
   */
  static async markCold(entryIds) {
    const ids = Array.isArray(entryIds) ? entryIds : [entryIds];
    if (!ids.length) return { modifiedCount: 0 };
    const { ChronicleV2 } = require('../models');
    return ChronicleV2.updateMany(
      { entryId: { $in: ids } },
      {
        $set: {
          'beadManifest.flesh.layerStatus': 'cold',
          'beadManifest.flesh.archivedAt': new Date()
        }
      }
    );
  }

  /**
   * 按 entryId 查询冷层珠子
   * @returns {Object|null} - lean 文档
   */
  static async findByEntryId(entryId) {
    const { ChronicleV2 } = require('../models');
    return ChronicleV2.findOne({ entryId })
      .select('entryId flesh beadManifest.flesh.rawText beadManifest.flesh.layerStatus')
      .lean();
  }
}

module.exports = ChronicleColdStorage;
