/**
 * observationFieldService.js — 观法场域叠加计算服务
 *
 * 核心定位：玩家卦象 × 场景卦象 × NPC卦象 × 时辰天象 = 观法场域
 * 技术约束：纯查表计算，零外部依赖（除 hexagramDeriver / nayiaEngine / celestialEngine）
 * 设计来源：45号文档 Phase D 施工计划
 *
 * 合成规则（设计约定）：
 *   场域合成：上卦 = 玩家上卦（观法之眼），下卦 = 场景上卦（场景之天盘）
 *   缘相合成：上卦 = 玩家上卦（观者之眼），下卦 = NPC上卦（被观者天盘）
 *   时辰叠加：合成卦上卦 × 时辰卦上卦（按位异或），合成卦下卦 × 时辰卦下卦
 */

const Logger = require('../utils/logger');
const HexagramDeriver = require('./hexagramDeriver');
const nayiaEngine = require('./nayiaEngine');
const celestialEngine = require('./celestialEngine');

class ObservationFieldService {

  // ═══════════════════════════════════════════
  // 公共 API
  // ═══════════════════════════════════════════

  /**
   * 计算完整观法场域（供路由层 / dialogueService 调用）
   *
   * @param {Object} params
   * @param {Object} params.userCharacter - V3 UserCharacter 实例或 plain object
   * @param {Object} params.scene - Scene 文档（需含 hexagram 或 terrain/type）
   * @param {Object} [params.npc] - NPC Character 文档（可选）
   * @param {Object} [params.gameTime] - 游戏时间对象（可选，用于时辰叠加）
   * @param {Boolean} [params.includeMoment=false] - 是否叠加时辰天象
   * @returns {Object|null} 完整场域结构
   */
  static async calculateFullField({ userCharacter, scene, npc = null, gameTime = null, includeMoment = false }) {
    if (!userCharacter) {
      Logger.warn('[ObservationFieldService] userCharacter 为空，跳过场域计算');
      return null;
    }

    // 1. 解析玩家当前观法卦（后天优先，先天回退）
    const playerHexagram = this._resolvePlayerHexagram(userCharacter);
    if (!playerHexagram) {
      Logger.warn('[ObservationFieldService] 无法解析玩家观法卦');
      return null;
    }

    // 2. 解析场景卦象
    const sceneHexagram = this._resolveSceneHexagram(scene);
    if (!sceneHexagram) {
      Logger.warn('[ObservationFieldService] 无法解析场景卦象');
    }

    // 3. 计算场景场域
    let celestialMoment = null;
    if (includeMoment && gameTime && sceneHexagram) {
      try {
        celestialMoment = celestialEngine.deriveMomentHexagram(scene, { composite: { trigram: playerHexagram.lowerTrigram } });
      } catch (err) {
        Logger.warn('[ObservationFieldService] 时辰推导失败:', err.message);
      }
    }

    const sceneField = this.calculateSceneField(playerHexagram, sceneHexagram, celestialMoment);

    // 4. 计算缘相干涉（若提供 NPC）
    let npcField = null;
    if (npc) {
      const npcHexagram = this._resolveNPCHexagram(npc);
      if (npcHexagram) {
        npcField = this.calculateNPCField(
          playerHexagram,
          npcHexagram,
          userCharacter.observationProtocol,
          npc.name
        );
      }
    }

    return {
      playerHexagram,
      sceneField,
      npcField,
      celestialMoment: celestialMoment ? {
        momentHexagram: {
          name: celestialMoment.name,
          symbol: celestialMoment.symbol,
          primordialNumber: celestialMoment.primordialNumber,
          upperTrigram: celestialMoment.upperTrigram,
          lowerTrigram: celestialMoment.lowerTrigram
        }
      } : null
    };
  }

  /**
   * 计算观法场域：玩家卦 × 场景卦
   *
   * @param {Object} playerHexagram - { name, symbol, upperTrigram, lowerTrigram, primordialNumber }
   * @param {Object} sceneHexagram - 同上
   * @param {Object} [celestialMoment] - celestialEngine.deriveMomentHexagram 返回值（可选）
   * @returns {Object} sceneField
   */
  static calculateSceneField(playerHexagram, sceneHexagram, celestialMoment = null) {
    if (!playerHexagram || !sceneHexagram) {
      return { sceneHexagram, composite: null, atmosphere: '', effectOnDescription: '' };
    }

    // 合成规则：上卦 = 玩家上卦，下卦 = 场景上卦
    const composite = this._compositeHexagram(playerHexagram.upperTrigram, sceneHexagram.upperTrigram);

    // 时辰叠加（可选）
    let finalComposite = composite;
    if (celestialMoment && composite) {
      finalComposite = this._overlayWithMoment(composite, celestialMoment);
    }

    const observationProtocol = null; // 由调用方传入，此处仅做结构占位
    const atmosphere = this._generateAtmosphere(finalComposite, observationProtocol, playerHexagram, sceneHexagram);
    const effectOnDescription = this._generateSceneEffect(finalComposite, playerHexagram);

    return {
      sceneHexagram,
      composite: finalComposite,
      atmosphere,
      effectOnDescription
    };
  }

  /**
   * 计算缘相干涉：玩家卦 × NPC卦
   *
   * @param {Object} playerHexagram - 同上
   * @param {Object} npcHexagram - NPC 的 congenital.hexagram
   * @param {Object} [playerObservationProtocol] - 玩家观法协议（language/senses/heatLeak/coldShell）
   * @param {String} [npcName] - NPC 名称
   * @returns {Object} npcField
   */
  static calculateNPCField(playerHexagram, npcHexagram, playerObservationProtocol = null, npcName = 'NPC') {
    if (!playerHexagram || !npcHexagram) {
      return { npcHexagram, npcName, composite: null, interaction: '', dialogueBias: '', nayiaRelation: null };
    }

    // 合成规则：上卦 = 玩家上卦，下卦 = NPC上卦
    const composite = this._compositeHexagram(playerHexagram.upperTrigram, npcHexagram.upperTrigram);

    // 六亲关系（nayiaEngine）
    const nayiaRelation = nayiaEngine.getRelationBetweenHexagrams(
      playerHexagram.name,
      npcHexagram.name
    );

    const interaction = this._generateInteraction(composite, nayiaRelation, playerHexagram, npcHexagram, npcName);
    const dialogueBias = this._generateDialogueBias(nayiaRelation, playerHexagram, npcHexagram, npcName);

    return {
      npcHexagram,
      npcName,
      composite,
      interaction,
      dialogueBias,
      nayiaRelation: nayiaRelation ? {
        playerAsSelf: nayiaRelation.playerAsSelf,
        npcAsOther: nayiaRelation.npcAsOther,
        summary: nayiaRelation.summary
      } : null
    };
  }

  // ═══════════════════════════════════════════
  // 私有方法：解析与合成
  // ═══════════════════════════════════════════

  /**
   * 解析玩家当前观法卦（后天优先，先天回退）
   * @private
   */
  static _resolvePlayerHexagram(userCharacter) {
    if (!userCharacter) return null;

    // 先提取先天六爻（无论后天是否已形成，六爻是角色固有属性）
    const congenital = userCharacter.congenital;
    const sixYao = congenital?.sixYao || [];

    // 优先使用后天观法（若已形成）
    const acquired = userCharacter.acquiredObservation;
    if (acquired?.dominantHexagram) {
      const looked = this._lookupHexagramByName(acquired.dominantHexagram);
      if (looked) {
        looked.sixYao = sixYao;
        return looked;
      }
    }

    // 回退到先天观法
    if (congenital?.hexagram?.name) {
      const h = congenital.hexagram;
      return {
        name: h.name,
        symbol: h.symbol || '',
        upperTrigram: h.upperTrigram || HexagramDeriver.extractUpperTrigram(h.name),
        lowerTrigram: h.lowerTrigram || HexagramDeriver.extractLowerTrigram(h.name),
        primordialNumber: h.primordialNumber || 6,
        sixYao
      };
    }

    return null;
  }

  /**
   * 解析场景卦象
   * @private
   */
  static _resolveSceneHexagram(scene) {
    if (!scene) return null;

    // 场景已有卦象
    if (scene.hexagram?.name) {
      const h = scene.hexagram;
      return {
        name: h.name,
        symbol: h.symbol || '',
        upperTrigram: h.upperTrigram || HexagramDeriver.extractUpperTrigram(h.name),
        lowerTrigram: h.lowerTrigram || HexagramDeriver.extractLowerTrigram(h.name),
        primordialNumber: h.primordialNumber || 6
      };
    }

    // 从 terrain/type 推导（celestialEngine 风格）
    const SCENE_TYPE_TRIGRAM = { '战斗': '乾', '探索': '巽', '对话': '兑', '修炼': '艮', '交易': '坤', '疗伤': '坎', '炼丹': '离', '赶路': '震' };
    const SCENE_TERRAIN_TRIGRAM = { '山地': '艮', '泽畔': '兑', '林中': '巽', '平原': '坤', '河川': '坎', '火山': '离', '荒原': '乾', '沼泽': '坎', '雪峰': '艮', '洞窟': '坤', '城池': '坤', '古道': '震' };
    const upper = SCENE_TERRAIN_TRIGRAM[scene.terrain] || SCENE_TYPE_TRIGRAM[scene.type] || '乾';
    const lower = '坤'; // 场景下卦默认为地
    return HexagramDeriver.lookupHexagram(upper, lower);
  }

  /**
   * 解析 NPC 卦象
   * @private
   */
  static _resolveNPCHexagram(npc) {
    const { getEffectiveHexagram } = require('./dialoguePromptBuilder');
    const hexName = getEffectiveHexagram(npc);
    if (!hexName) return null;
    return this._lookupHexagramByName(hexName);
  }

  /**
   * 合成卦（上下卦查表）
   * @private
   */
  static _compositeHexagram(upperTrigram, lowerTrigram) {
    if (!upperTrigram || !lowerTrigram) return null;
    const result = HexagramDeriver.lookupHexagram(upperTrigram, lowerTrigram);
    if (result) return result;

    // 未命中：返回组合名 + isUnnamed 标记
    const { EIGHT_TRIGRAMS } = require('../constants/trigram-core');
    const upperInfo = EIGHT_TRIGRAMS[upperTrigram] || {};
    const lowerInfo = EIGHT_TRIGRAMS[lowerTrigram] || {};
    return {
      name: upperTrigram + lowerTrigram,
      symbol: (upperInfo.symbol || '') + (lowerInfo.symbol || ''),
      primordialNumber: upperInfo.primordialNumber || 6,
      upperTrigram,
      lowerTrigram,
      shaoYongPosition: '',
      isUnnamed: true
    };
  }

  /**
   * 时辰叠加：合成卦 × 时辰卦
   * @private
   */
  static _overlayWithMoment(composite, celestialMoment) {
    if (!composite || !celestialMoment) return composite;

    // 位运算叠加：上卦编码异或，下卦编码异或
    const TRIGRAM_CODE = { '乾': 0b111, '兑': 0b011, '离': 0b101, '震': 0b001, '巽': 0b110, '坎': 0b010, '艮': 0b100, '坤': 0b000 };
    const CODE_TO_TRIGRAM = { 7:'乾', 3:'兑', 5:'离', 1:'震', 6:'巽', 2:'坎', 4:'艮', 0:'坤' };

    const compUpperCode = TRIGRAM_CODE[composite.upperTrigram];
    const compLowerCode = TRIGRAM_CODE[composite.lowerTrigram];
    const momentUpperCode = TRIGRAM_CODE[celestialMoment.upperTrigram];
    const momentLowerCode = TRIGRAM_CODE[celestialMoment.lowerTrigram];

    if (compUpperCode === undefined || compLowerCode === undefined) return composite;

    const newUpper = CODE_TO_TRIGRAM[compUpperCode ^ (momentUpperCode || 0)];
    const newLower = CODE_TO_TRIGRAM[compLowerCode ^ (momentLowerCode || 0)];

    return this._compositeHexagram(newUpper, newLower);
  }

  /**
   * 按卦名查表（hexagramDeriver 没有 lookupHexagramByName，自建缓存）
   * @private
   */
  static _lookupHexagramByName(name) {
    if (!name) return null;
    if (!this._hexagramOptionsCache) {
      this._hexagramOptionsCache = HexagramDeriver.getHexagramOptions();
    }
    const found = this._hexagramOptionsCache.find(o => o.name === name);
    if (!found) return null;
    return {
      name: found.name,
      symbol: found.symbol,
      upperTrigram: found.upperTrigram,
      lowerTrigram: found.lowerTrigram,
      primordialNumber: found.primordialNumber
    };
  }

  // ═══════════════════════════════════════════
  // 私有方法：自然语言生成
  // ═══════════════════════════════════════════

  /**
   * 生成场域氛围描述
   * @private
   */
  static _generateAtmosphere(composite, observationProtocol, playerHexagram, sceneHexagram) {
    if (!composite || !playerHexagram || !sceneHexagram) return '';

    const parts = [];
    parts.push(`${playerHexagram.name}之目观${sceneHexagram.name}之境`);
    if (!composite.isUnnamed) {
      parts.push(`——${composite.name}`);
    }

    if (observationProtocol?.senses?.length) {
      parts.push(`。${observationProtocol.senses.join('、')}尤为敏感`);
    }

    if (observationProtocol?.heatLeak?.point) {
      const hl = observationProtocol.heatLeak;
      parts.push(`。${hl.point}处热力泄露：${hl.trigger}时，${hl.channel}`);
    }

    return parts.join('') + '。';
  }

  /**
   * 生成场景效果描述（供 Prompt 使用）
   * @private
   */
  static _generateSceneEffect(composite, playerHexagram) {
    if (!composite || !playerHexagram) return '';

    const effectMap = {
      '乾': '应强调宏大叙事、权力结构、金属质感',
      '兑': '应强调言语交锋、情感缺口、泽畔湿润',
      '离': '应强调光线对比、裂缝细节、火焰跳动',
      '震': '应强调震动余波、突发声响、木质纹理',
      '巽': '应强调气流变化、缝隙渗透、织物飘动',
      '坎': '应强调水深暗涌、镜面反射、寒凉触感',
      '艮': '应强调山石纹理、阻挡感、静止张力',
      '坤': '应强调大地厚重、包容感、土腥气息'
    };

    const upperEffect = effectMap[playerHexagram.upperTrigram] || '';
    const lowerEffect = effectMap[composite.lowerTrigram] || '';

    if (upperEffect && lowerEffect) {
      return `场景描述中${upperEffect}；同时${lowerEffect}。`;
    }
    return upperEffect || lowerEffect || '';
  }

  /**
   * 生成缘相干涉叙事
   * @private
   */
  static _generateInteraction(composite, nayiaRelation, playerHexagram, npcHexagram, npcName) {
    if (!composite || !playerHexagram || !npcHexagram) return '';

    const parts = [];
    parts.push(`${playerHexagram.name}遇${npcHexagram.name}`);
    if (!composite.isUnnamed) {
      parts.push(`——${composite.name}`);
    }
    parts.push(`。`);

    const playerUpper = this._trigramToNature(playerHexagram.upperTrigram);
    const npcUpper = this._trigramToNature(npcHexagram.upperTrigram);
    parts.push(`以${playerUpper}观之目观${npcName}之${npcUpper}相。`);

    if (nayiaRelation?.summary) {
      parts.push(nayiaRelation.summary);
    }

    return parts.join('');
  }

  /**
   * 生成对话偏向提示
   * @private
   */
  static _generateDialogueBias(nayiaRelation, playerHexagram, npcHexagram, npcName) {
    if (!nayiaRelation || !playerHexagram) return '';

    const biasMap = {
      '官鬼': `在${npcName}的对话中，应更多呈现'被审视后的紧张与防御'`,
      '妻财': `在${npcName}的对话中，应更多呈现'被占有欲着色后的自我意识'`,
      '父母': `在${npcName}的对话中，应更多呈现'被关照后的依赖或反抗'`,
      '子孙': `在${npcName}的对话中，应更多呈现'被保护后的松弛与天真'`,
      '兄弟': `在${npcName}的对话中，应更多呈现'平等相交时的竞争或共鸣'`
    };

    return biasMap[nayiaRelation.playerAsSelf] || '';
  }

  /**
   * 八卦名 → 自然属性
   * @private
   */
  static _trigramToNature(trigram) {
    const map = { '乾': '天', '兑': '泽', '离': '火', '震': '雷', '巽': '风', '坎': '水', '艮': '山', '坤': '地' };
    return map[trigram] || trigram;
  }
}

module.exports = ObservationFieldService;
