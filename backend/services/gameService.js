const Game = require('../models/game');

/**
 * 游戏查询服务
 * 统一通过 ID 或 slug 查找游戏，供路由层与 Service 层复用。
 * P1-22: 使用单次 $or 查询合并 ID 和 slug，减少一次 DB 往返。
 */
class GameService {
  /**
   * 通过 ID 或 slug 查找游戏
   * @param {string} idOrSlug - MongoDB _id 或 slug
   * @returns {Promise<Object|null>} 游戏文档或 null
   */
  static async findByIdOrSlug(idOrSlug) {
    if (!idOrSlug) return null;
    return await Game.findOne({ $or: [{ _id: idOrSlug }, { slug: idOrSlug }] });
  }
}

module.exports = GameService;
