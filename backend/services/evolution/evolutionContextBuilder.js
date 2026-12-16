/**
 * EvolutionContextBuilder — 演化上下文构建器
 *
 * 职责：把 evolve() 的原始参数组装为每个 NPC 在每个推演日的 EvolutionContext。
 */

const { Character, Scene, ChronicleV2 } = require('../../models');
const ScheduleService = require('../scheduleService');
const WorldEventActiveEventBridge = require('../worldEventActiveEventBridge');
const EvolutionTimeUtils = require('./evolutionTimeUtils');
const SceneTopologyService = require('../sceneTopologyService');
const chronicleService = require('../chronicleService');

class EvolutionContextBuilder {
  static async build({
    gameId, saveId, npcId, npc,
    gameTime, dayIndex, actualDays,
    worldEvents = [], playerContext = null,
    allImportantNPCs = []
  }) {
    const recentMove = await ChronicleV2.findOne({
      gameId,
      saveId,
      ownerType: 'character',
      ownerId: npcId,
      eventType: 'move'
    }).sort({
      'spacetime.year': -1,
      'spacetime.month': -1,
      'spacetime.day': -1,
      'spacetime.hour': -1
    }).lean();

    const recentHooks = await ChronicleV2.find({
      gameId,
      saveId,
      ownerType: 'character',
      ownerId: npcId,
      hooks: { $exists: true, $ne: [] }
    }).sort({
      'spacetime.year': -1,
      'spacetime.month': -1,
      'spacetime.day': -1,
      'spacetime.hour': -1
    }).limit(3).lean();

    const ctx = {
      gameId,
      saveId,
      npcId,
      npc,
      gameTime,
      dayIndex,
      actualDays,
      worldEvents,
      activeEvents: WorldEventActiveEventBridge.toActiveEventIds(worldEvents),
      playerContext: playerContext || (saveId
        ? await ScheduleService.buildPlayerContext(saveId, npcId)
        : null),
      recentMove,
      recentHooks,
      allImportantNPCs,
      Character,
      Scene,
      ChronicleV2,
      helpers: {
        addGameHours: EvolutionTimeUtils._addGameHours,
        addGameDays: EvolutionTimeUtils._addGameDays,
        groupWorldEventsByDay: EvolutionTimeUtils._groupWorldEventsByDay,
        querySchedule: (params) => ScheduleService.querySchedule(params),
        getNeighbors: (sceneId) => SceneTopologyService.getNeighbors(sceneId, gameId),
        recordBead: (fields) => chronicleService.record(fields)
      }
    };

    return ctx;
  }
}

module.exports = EvolutionContextBuilder;
