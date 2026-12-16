/**
 * ObservatoryNpcService — 观测台 NPC 位置/关系面板服务层
 *
 * 定位：只读聚合，为观测台「NPC 位置/关系」页签提供数据。
 * 原则：
 *   - 不修改任何角色状态或关系算法；
 *   - 复用 WorldLocationService、SceneTopologyService、RelationalService、SaveStateService；
 *   - 去数值化：返回 proximity / relationshipFlags / resonance / recentSharedBeads，不暴露 favor/trust。
 */

const mongoose = require('mongoose');
const WorldLocationService = require('./worldLocationService');
const SceneTopologyService = require('./sceneTopologyService');
const SceneNameResolver = require('./sceneNameResolver');
const RelationalService = require('./relationalService');
const SaveStateService = require('./saveStateService');
const { getEffectiveHexagram } = require('./dialoguePromptBuilder');
const RELATIONSHIP_FLAG_SUMMARIES = require('../config/relationship-flag-summaries.json');

const getCharacterModel = () => mongoose.model('Character');
const getSceneModel = () => mongoose.model('Scene');
const getUserSaveModel = () => mongoose.model('UserSave');
const getChronicleV2Model = () => mongoose.model('ChronicleV2');

class ObservatoryNpcService {
  /**
   * 查询世界 NPC 分布（按场景分组）
   *
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {Object} params.gameTime - { year, month, day, hour }
   * @returns {Promise<{ gameTime: Object, distribution: Object }>}
   *
   * distribution 结构：
   * {
   *   [sceneId]: { sceneName: String, characters: [{ characterId, name, source, confidence }] },
   *   _unknown: { sceneName: '行踪不明', characters: [...] }
   * }
   */
  static async getWorldDistribution({ gameId, saveId, gameTime }) {
    const Character = getCharacterModel();
    const Scene = getSceneModel();

    // 1. 拉取该游戏下所有角色作为查询目标
    const characters = await Character.find({ gameId }).lean();
    const entityIds = characters.map(c => c._id.toString());

    // 2. 调用 WorldLocationService 按场景分组聚合位置
    const grouped = await WorldLocationService.queryWorldState({
      gameId, saveId, gameTime, entityIds
    });

    // 3. 批量查询场景名，建立 sceneId -> sceneName 映射
    const sceneIds = Object.keys(grouped).filter(k => k !== '_unknown');
    // [上帝眼] 直读模板——观测台全局视角不属任何档（HJVP1-R3 上帝眼标记·SaveReadResolver.readTemplateOwnership 同义·P2 接入）
    const scenes = await Scene.find({ gameId, sceneId: { $in: sceneIds } }).lean();
    const sceneNameMap = {};
    scenes.forEach(s => {
      const key = s.sceneId || s._id.toString();
      sceneNameMap[key] = s.sceneName || s.name || key;
    });

    // 4. 组装前端需要的分布结构
    const distribution = {};
    for (const sceneId of Object.keys(grouped)) {
      distribution[sceneId] = {
        sceneName: sceneId === '_unknown'
          ? '行踪不明'
          : (sceneNameMap[sceneId] || sceneId),
        characters: grouped[sceneId].map(item => {
          const char = characters.find(c => c._id.toString() === item.entityId);
          return {
            characterId: item.entityId,
            name: char?.name || '未命名',
            source: item.source,
            confidence: item.confidence
          };
        })
      };
    }

    return { gameTime, distribution };
  }

  /**
   * 查询单个 NPC 与玩家的关系侧写
   *
   * @param {Object} params
   * @param {String} params.saveId
   * @param {String} params.characterId
   * @returns {Promise<Object>}
   *
   * 返回结构：
   * {
   *   characterId, name, faction,
   *   proximity: { value, label, icon },
   *   resonance: { hexagramName, level, constraint } | null,
   *   relationshipFlags: [{ name, count, summary }],
   *   recentSharedBeads: [{ beadId, eventType, summary, createdAt }]
   * }
   */
  static async getRelationshipProfile({ saveId, characterId }) {
    const Character = getCharacterModel();
    const UserSave = getUserSaveModel();
    const ChronicleV2 = getChronicleV2Model();

    // 并行查询角色、存档、存档级状态
    // Character 存在 _id 与 characterId 双字段：先按 _id 查，未命中则按 characterId 查
    const [characterById, characterByBizId, save] = await Promise.all([
      Character.findById(characterId).lean(),
      Character.findOne({ characterId }).lean(),
      UserSave.findById(saveId).lean()
    ]);
    const character = characterById || characterByBizId;

    if (!character) throw new Error('角色不存在');
    if (!save) throw new Error('存档不存在');

    // 存档中的 characterStates 以 _id 为 key，因此用 character._id 查询后天状态
    const state = await SaveStateService.getCharacterState(saveId, character._id.toString());

    const gameId = character.gameId;
    const worldState = save.data?.worldState || {};
    const gameTime = worldState.gameTime || { year: 1, month: 1, day: 1, hour: 0 };
    const playerLocation = worldState.currentLocation || save.data?.currentScene || '';

    // 预取玩家当前场景名，用于 proximity 文案展示
    const Scene = getSceneModel();
    // [上帝眼] 直读模板——观测台全局视角不属任何档（HJVP1-R3 上帝眼标记·SaveReadResolver.readTemplateOwnership 同义·P2 接入）
    const playerScene = playerLocation
      ? await Scene.findOne({ gameId, sceneId: playerLocation }).lean()
      : null;

    // 统一使用角色 _id（存档中的 characterStates / WorldLocationService 均以 _id 为 key）
    const characterObjectId = character._id.toString();

    // ── proximity：玩家当前位置 vs NPC 当前位置 ──
    let proximity = { value: 'distant', label: '相隔甚远', icon: '⚪' };
    if (playerLocation) {
      const npcLoc = await WorldLocationService.queryLocation({
        entityId: characterObjectId,
        entityType: 'character',
        gameId,
        saveId,
        gameTime
      });

      if (npcLoc?.sceneId) {
        if (npcLoc.sceneId === playerLocation) {
          // GW-013 工序4：展示名统一走 SceneNameResolver（拼音尾段永不进文案）
          const sceneName = playerScene?.sceneName
            || await SceneNameResolver.resolve(gameId, playerLocation);
          proximity = {
            value: 'same_scene',
            label: `同处${sceneName}`,
            icon: '🟢'
          };
        } else {
          // [上帝眼] 直读模板——观测台全局视角不属任何档（HJVP1-R3 上帝眼标记·SaveReadResolver.readTemplateOwnership 同义·P2 接入）
          const npcScene = await Scene.findOne({ gameId, sceneId: npcLoc.sceneId }).lean();
          const edge = await SceneTopologyService.getEdge(npcLoc.sceneId, playerLocation, gameId);
          const npcSceneName = npcScene?.sceneName
            || await SceneNameResolver.resolve(gameId, npcLoc.sceneId);
          proximity = edge
            ? { value: 'adjacent', label: `在${npcSceneName}附近`, icon: '🟡' }
            : { value: 'distant', label: '相隔甚远', icon: '⚪' };
        }
      }
    }

    // ── resonance：先天卦象缘相合冲 ──
    const userCharacter = save.data?.userCharacter || {};
    const playerHexagram = userCharacter.congenital?.hexagram?.name
      || userCharacter.hexagram?.name;
    const npcHexagram = getEffectiveHexagram(character);
    const resonance = (playerHexagram && npcHexagram)
      ? RelationalService.calculateResonance(playerHexagram, npcHexagram)
      : null;

    // ── relationshipFlags：关系标记云 ──
    const rawFlags = state?.relationshipFlags || {};
    const flags = this._normalizeFlags(rawFlags);
    const relationshipFlags = Object.entries(flags).map(([name, count]) => ({
      name,
      count,
      summary: (RELATIONSHIP_FLAG_SUMMARIES[name]?.summary) || '一种关系标记。'
    }));

    // ── recentSharedBeads：最近涉及该角色的珠子 ──
    // 命中规则：珠子 owner / 角色锚 / 缘相遇观测者 / 群像参与者任一匹配当前角色
    // 注：珠子中存储的角色标识为 _id（见 dialogueService.js 写入逻辑），因此用 characterObjectId 查询
    const recentSharedBeads = await ChronicleV2.find({
      gameId,
      saveId,
      $or: [
        { ownerId: characterObjectId },
        { 'characterAnchor.characterId': characterObjectId },
        { 'encounter.observerId': characterObjectId },
        { participants: characterObjectId }
      ]
    })
      .sort({ createdAt: -1 })
      .limit(5)
      .lean();

    // ── ★TD-20260926-COGGATE（N-1 认知闸·P0 定夺⑦）：cognition 对账键 ──
    //   观测台=上帝视角对账面（会典74 第七条）——加 `cognition` 键让雷直接对账三态判定
    //   （与「认知闸-判定」探针互补）。缺省诚实：无玩家指针/判定失败 ⇒ null（不构造假值）。
    let cognition = null;
    try {
      const Acq = require('./acquaintanceService');
      const cogMap = await Acq.getCognitionStates({ gameId, saveId, characterIds: [characterObjectId] });
      const cogState = cogMap ? cogMap.get(characterObjectId) : null;
      if (cogState) cognition = { state: cogState };
    } catch (cogErr) { /* 认知判定失败降级 null·不阻塞关系侧写 */ }

    return {
      characterId: characterObjectId,
      name: character.name,
      faction: character.core?.worldConnection?.faction || null,
      cognition,
      proximity,
      resonance: resonance
        ? {
            hexagramName: resonance.type,
            level: this._mapResonanceLevel(resonance.mood),
            constraint: resonance.mood || '中平'
          }
        : null,
      relationshipFlags,
      recentSharedBeads: recentSharedBeads.map(b => ({
        beadId: b._id,
        eventType: b.eventType,
        summary: b.summary || b.content?.slice(0, 40) || '无摘要',
        createdAt: b.createdAt
      }))
    };
  }

  /**
   * 规范化 relationshipFlags
   * - 兼容 Object / Map / null 等多种形态
   * - 过滤掉空键与 0 值
   */
  static _normalizeFlags(rawFlags) {
    if (!rawFlags) return {};
    if (rawFlags instanceof Map) {
      rawFlags = Object.fromEntries(rawFlags.entries());
    }
    if (typeof rawFlags !== 'object' || Array.isArray(rawFlags)) return {};

    const result = {};
    for (const [key, value] of Object.entries(rawFlags)) {
      if (!key || value === 0 || value === false) continue;
      result[key] = typeof value === 'number' ? value : 1;
    }
    return result;
  }

  /**
   * 把 RelationalService 返回的 mood 字符串映射为展示 level
   * 临时映射：待 RelationalService 输出更细粒度 level 后替换
   */
  static _mapResonanceLevel(mood) {
    if (!mood) return '中平';
    if (/克制|试探|沉默|回避/.test(mood)) return '克制';
    if (/共鸣|燃烧|亲近|温暖/.test(mood)) return '亲近';
    return '中平';
  }
}

module.exports = ObservatoryNpcService;
