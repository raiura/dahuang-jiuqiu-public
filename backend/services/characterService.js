const config = require('../config');
const Logger = require('../utils/logger');
const normalizeCharacterData = require('../utils/normalizeCharacterData');

// 延迟加载模型与推导器，避免循环依赖
let Character = null;
let UserCharacter = null;
let HexagramDeriver = null;

function getHexagramDeriver() {
  if (!HexagramDeriver) {
    HexagramDeriver = require('./hexagramDeriver');
  }
  return HexagramDeriver;
}

function getCharacterModel() {
  if (!Character) {
    Character = require('../models/character');
  }
  return Character;
}

function getUserCharacterModel() {
  if (!UserCharacter) {
    UserCharacter = require('../models/userCharacter');
  }
  return UserCharacter;
}

/**
 * CharacterService - 角色查询服务（B07 从 dialogueService 提取）
 *
 * 职责：
 *   1. 获取角色信息（带默认值回退）
 *   2. 获取用户角色设定（从存档或全局）
 *   3. 获取游戏中的所有角色名称（用于动态解析）
 */
class CharacterService {
  /**
   * 获取角色信息（带默认值回退）
   *
   * @param {String} characterId
   * @returns {Object}
   */
  static async getCharacter(characterId) {
    try {
      const Character = getCharacterModel();
      let character = await Character.findById(characterId);

      if (character) {
        // P0: 自动推导观法七相。若角色有本命卦但缺少观法参数，实时推导并异步回写数据库。
        character = await CharacterService.ensureObservationProtocol(character);
        // 66-01 治理（TD-2026-0717-WDG-PHASE1 批次 G）：读取时 Schema Registry 完整性校验
        CharacterService._logGovernanceIssues(character);
        return character;
      }
    } catch (error) {
      Logger.warn('[CharacterService] 从数据库获取角色失败，使用默认角色:', error.message);
    }

    // 返回默认角色（林婉）
    const fallback = config.defaults.characters[0];
    Logger.warn('[CharacterService] 未找到指定角色，已降级到默认角色', {
      requestedCharacterId: characterId,
      fallbackCharacterId: fallback?._id || fallback?.characterId,
      fallbackName: fallback?.name
    });
    return fallback;
  }

  /**
   * 角色数据完整性分级日志（Schema Registry 驱动）
   *
   * 依据 66-01 §3.4 校验点设计：ERROR → Logger.error；WARN → Logger.warn；
   * 日志 + 指标计数（Phase 5 接 metrics，当前以 Logger 计数替代），继续返回不阻塞。
   *
   * @param {MongooseDocument} character
   */
  static _logGovernanceIssues(character) {
    try {
      const schemaRegistry = require('../schemas');
      const { errors, warns } = schemaRegistry.validateEntity('character', character);
      const ctx = {
        characterId: character?._id?.toString?.() || character?.characterId || 'unknown',
        name: character?.name || '未知'
      };
      if (errors.length > 0) {
        Logger.error('[CharacterGovernance] 角色数据完整性 ERROR（结构性缺陷）', { ...ctx, missing: errors });
      }
      if (warns.length > 0) {
        Logger.warn('[CharacterGovernance] 角色数据完整性 WARN', { ...ctx, missing: warns });
      }
    } catch (e) {
      Logger.warn('[CharacterGovernance] 完整性校验执行失败:', e.message);
    }
  }

  /**
   * 确保角色拥有观法七相（observationProtocol）。
   * 若已存在则直接返回；若缺失且可推导，则推导后异步保存。
   *
   * @param {MongooseDocument} character
   * @returns {MongooseDocument}
   */
  static async ensureObservationProtocol(character) {
    if (!character) return character;

    const op = character.observationProtocol;
    const hasProtocol = op && (
      op.language?.sentencePattern ||
      op.senses?.length ||
      op.timeSense
    );

    if (hasProtocol) return character;

    const data = normalizeCharacterData(character) || {};
    const congenital = data.congenital || {};
    if (!congenital?.hexagram?.name) {
      Logger.debug(`[CharacterService] 角色 ${character._id} 无本命卦，跳过观法推导`);
      return character;
    }

    try {
      const Deriver = getHexagramDeriver();
      const derived = Deriver.deriveObservationProtocol(congenital);
      if (!derived) return character;

      character.set('observationProtocol', derived);
      // 异步保存，不阻塞当前调用
      character.save().catch(err => {
        Logger.warn(`[CharacterService] 角色 ${character._id} 观法推导回写失败:`, err.message);
      });
      Logger.info(`[CharacterService] 角色 ${character._id} 自动推导观法完成:`, congenital.hexagram.name);
    } catch (err) {
      Logger.warn('[CharacterService] 观法推导失败:', err.message);
    }

    return character;
  }

  /**
   * 获取用户角色设定（从存档或全局）
   *
   * @param {String} userId
   * @param {String} saveId
   * @returns {Object|null}
   */
  static async getUserCharacter(userId, saveId = null) {
    try {
      if (!userId) {
        Logger.info('[CharacterService.getUserCharacter] userId 为空，返回 null');
        return null;
      }

      // 1. 优先从存档读取 userCharacter 存档级状态，再通过 characterId 回查完整角色定义
      //    学习世界角色做法：存档只存状态（acquiredObservation），角色定义从 UserCharacter 集合读取
      if (saveId) {
        const { UserSave } = require('../models');
        const save = await UserSave.findById(saveId);
        Logger.info('[CharacterService.getUserCharacter] 存档数据:', saveId, 'userCharacter:', save?.data?.userCharacter ? '存在' : '不存在');
        if (save?.data?.userCharacter) {
          const saveUc = save.data.userCharacter;
          Logger.info(`[CharacterService.getUserCharacter] 从存档加载用户角色状态: ${saveUc.name || '未命名'}`);

          const UserCharacter = getUserCharacterModel();
          let fullChar = null;
          if (saveUc.characterId) {
            fullChar = await UserCharacter.findById(saveUc.characterId);
          }

          if (fullChar) {
            // 合并存档级 acquiredObservation 到 Mongoose 文档（保留 generatePrompt 等实例方法）
            if (saveUc.acquiredObservation) {
              fullChar.acquiredObservation = saveUc.acquiredObservation;
            }
            Logger.info(`[CharacterService.getUserCharacter] 合并完整角色定义: ${fullChar.name}, congenital.hexagram: ${fullChar.congenital?.hexagram?.name || '无'}`);
            return fullChar;
          }

          // 存档角色卡已包含完整定义（name + congenital），直接返回存档数据。
          // 这支持 user-character.html 将完整角色卡同步到存档的场景，
          // 避免未激活角色被全局激活角色覆盖。
          const hasCompleteCharacter = saveUc.name && saveUc.congenital?.hexagram?.name;
          if (hasCompleteCharacter) {
            Logger.info(`[CharacterService.getUserCharacter] 存档角色卡完整，直接返回: ${saveUc.name}, congenital.hexagram: ${saveUc.congenital.hexagram.name}`);
            return saveUc;
          }

          if (saveUc.name) {
            // 回退：通过 userId + name + isActive 匹配
            fullChar = await UserCharacter.findOne({ userId, name: saveUc.name, isActive: true });
          }

          if (fullChar) {
            if (saveUc.acquiredObservation) {
              fullChar.acquiredObservation = saveUc.acquiredObservation;
            }
            Logger.info(`[CharacterService.getUserCharacter] 合并完整角色定义: ${fullChar.name}, congenital.hexagram: ${fullChar.congenital?.hexagram?.name || '无'}`);
            return fullChar;
          }

          // UserCharacter 集合找不到，降级返回存档数据
          Logger.warn(`[CharacterService.getUserCharacter] 存档引用的角色 "${saveUc.name}" 在 UserCharacter 集合中未找到，降级返回存档数据`);
          return saveUc;
        }
      }

      // 2. 回退到全局 UserCharacter
      const UserCharacter = getUserCharacterModel();
      let userChar = await UserCharacter.findOne({
        userId: userId,
        isActive: true
      });

      Logger.info('[CharacterService.getUserCharacter] 全局激活角色查询结果:', userChar ? userChar.name : '无');

      // 如果没有激活的角色，返回最近创建的角色
      if (!userChar) {
        const chars = await UserCharacter.find({ userId: userId })
          .sort({ createdAt: -1 }).limit(1);
        userChar = chars[0] || null;
        Logger.info('[CharacterService.getUserCharacter] 最近创建角色:', userChar ? userChar.name : '无');
      }

      if (userChar) {
        Logger.info(`[CharacterService.getUserCharacter] 使用用户角色: ${userChar.name}, isActive: ${userChar.isActive}, prompt长度: ${userChar.prompt?.length || 0}`);
        return userChar;
      }

      Logger.info('[CharacterService.getUserCharacter] 未找到任何用户角色，返回 null');
    } catch (error) {
      Logger.warn('[CharacterService.getUserCharacter] 获取用户角色失败:', error.message);
    }

    return null;
  }

  /**
   * 获取游戏中的所有角色名称
   *
   * @param {String} gameId
   * @returns {Array<String>}
   */
  static async getCharacterNames(gameId) {
    try {
      if (!gameId) {
        return config.defaults.characters.map(c => c.name);
      }

      const Character = getCharacterModel();
      const characters = await Character.find({ gameId }).select('name').lean();
      if (characters && characters.length > 0) {
        return characters.map(c => c.name);
      }
    } catch (error) {
      Logger.warn('[CharacterService] 获取角色名称失败:', error.message);
    }

    return config.defaults.characters.map(c => c.name);
  }
}

module.exports = CharacterService;
