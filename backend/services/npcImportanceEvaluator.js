const Logger = require('../utils/logger');

/**
 * NPCImportanceEvaluator - 重要角色判定器
 *
 * 职责：判定哪些角色需要进入演化推演
 * 规则（可作者在 worldbook 中覆盖）：
 *   1. 与玩家有交叉点记录 → 重要
 *   2. 势力首领或核心配角 → 重要
 *   3. 角色经历档案中有未解锁/未揭示的条目 → 重要
 *   4. 作者手动标记 → 重要
 *
 * 说明（2026-07-23）：模型已统一为 ChronicleV2；重要角色判定失败不再静默降级，
 * 会显式抛错，由调用方（EvolutionEngine / TimeEngine）捕获并记录。
 *
 * 【GW-20260817-010 B方案落点】（2026-08-17 雷定音）
 *   Character.core.worldConnection.importance（core/important/background/auto）——
 *   作者显式标记的等级，本评估器优先读取：
 *   - importance !== 'auto'：直接采用作者标记（core/important → 重要；background → 不重要）
 *   - importance === 'auto'：按既有规则推导（rank/交叉点/tags）
 *   【A方案合成接口预留】未来合成逻辑 importance = f(rank, importance分数, 关系深度, 剧情地位)
 *   在本评估器实现，auto 由合成填充；NPC 晋升链路（rank 提升/关系深化 → 等级联动）见
 *   character.js worldConnection.importance 字段注释。
 */
class NPCImportanceEvaluator {

  /**
   * 获取角色显式重要性等级（core/important/background/auto）
   * 【B方案接口】供调度器/轨道/演化优先级消费（GW-20260817-010）
   * @param {Object} char - Character 文档（lean）
   * @returns {String} 'core' | 'important' | 'background' | 'auto'
   */
  static getImportanceLevel(char) {
    return char?.core?.worldConnection?.importance || 'auto';
  }

  /**
   * 获取所有重要角色 ID 列表
   * @param {String} gameId
   * @param {String} saveId
   * @returns {Array<String>} 重要角色 ID 列表
   */
  static async getImportantNPCs(gameId, saveId) {
    try {
      // NOTE(2026-07-08): 使用 ChronicleV2（合并后的统一集合），非 Chronicle
      const { Character, ChronicleV2 } = require('../models');

      // 获取游戏内所有角色
      const allCharacters = await Character.find({ gameId }).lean();
      const importantIds = [];

      for (const char of allCharacters) {
        const charId = char._id?.toString();
        if (!charId) continue;

        // 【B方案】显式 importance 标记优先（作者覆盖）：
        // core/important → 直接重要；background → 直接不重要；auto → 走规则推导
        const explicitLevel = this.getImportanceLevel(char);
        if (explicitLevel === 'background') continue;
        if (explicitLevel === 'core' || explicitLevel === 'important') {
          importantIds.push(charId);
          continue;
        }

        const isImportant = await this._evaluateCharacter(gameId, saveId, char, charId, ChronicleV2);
        if (isImportant) {
          importantIds.push(charId);
        }
      }

      Logger.info(`[NPCImportanceEvaluator] 重要角色: ${importantIds.length}/${allCharacters.length}`);
      return importantIds;

    } catch (error) {
      Logger.error('[NPCImportanceEvaluator] 获取重要角色失败:', error);
      throw error;
    }
  }

  /**
   * 判定单个角色是否重要
   * @param {String} gameId
   * @param {String} characterId
   * @param {String} saveId
   * @returns {Boolean}
   */
  static async isImportant(gameId, characterId, saveId) {
    try {
      // NOTE(2026-07-08): 使用 ChronicleV2（合并后的统一集合），非 Chronicle
      const { Character, ChronicleV2 } = require('../models');
      const char = await Character.findById(characterId).lean();
      if (!char) return false;

      return await this._evaluateCharacter(gameId, saveId, char, characterId, ChronicleV2);
    } catch (error) {
      Logger.error('[NPCImportanceEvaluator] 判定失败:', error);
      throw error;
    }
  }

  /**
   * 内部：评估角色重要性
   */
  static async _evaluateCharacter(gameId, saveId, char, charId, Chronicle) {
    // 规则1：与玩家有交叉点记录
    if (saveId) {
      const crossPoints = await Chronicle.countDocuments({
        gameId,
        ownerType: 'character',
        ownerId: charId,
        relatedEntries: { $exists: true, $ne: [] }
      });
      if (crossPoints > 0) return true;
    }

    // 规则2：势力首领或核心配角
    // TD-YAOTEST 实测抓获（2026-08-20 雷）：旧 rank 体系与新 factionRole 双修读——
    // 势力批次把首领身份迁到 factionRole，单读 rank=首领永盲=演化哑火（新档四 NPC 全被筛除实证）
    const faction = char.core?.worldConnection?.faction || char.factionId;
    const rank = char.core?.worldConnection?.rank;
    if (faction && (['leader', 'elder', 'core_disciple'].includes(rank) || char.factionRole === 'leader')) {
      return true;
    }

    // 规则3：角色经历档案中有未解锁/未揭示的条目（Experience 相关）
    // 注：此处暂不实现，待 Experience 系统接入后扩展

    // 规则4：作者手动标记（通过 character 标签或特殊字段）
    const tags = char.meta?.tags || char.tags || [];
    if (tags.includes('important') || tags.includes('protagonist') || tags.includes('core_npc')) {
      return true;
    }

    return false;
  }
}

module.exports = NPCImportanceEvaluator;
