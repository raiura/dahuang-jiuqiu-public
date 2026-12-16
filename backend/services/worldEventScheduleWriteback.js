/**
 * WorldEventScheduleWriteback — 世界事件 → 自动追加 specialSchedules
 *
 * 职责：把 TimeEngine.advance() 返回的 heartbeatEvents 翻译为需要自动追加的 specialSchedules。
 *       V1.0 仅处理 catastrophe 类型事件。
 */

const Logger = require('../utils/logger');
const { CharacterSchedule, UserSave } = require('../models');
const SaveStateService = require('./saveStateService');
// ★★E-01（T-11 / G4-1 · P1-20261021-G4）：**位置权威单读口**（位移 > 日程 > 兜底）。
//   旧实现读 `SaveStateService.getCharacterState` → `save.data.characterStates`（载体 C，真档全空）
//   ⇒ `!currentLocation` 恒真 ⇒ 天灾 specialSchedule 从不回写。
//   ⇒ 改读 `PositionAuthority.resolveNpcFromScene`（唯一位置权威文件；判例「影子权威」不许第二套）。
const PositionAuthority = require('./characterPositionAuthority');
const WorldEventActiveEventBridge = require('./worldEventActiveEventBridge');
const ScheduleWritebackService = require('./scheduleWritebackService');

class WorldEventScheduleWriteback {
  static async apply(worldEvents, gameId, saveId) {
    try {
      if (!worldEvents || !worldEvents.length || !gameId) return;

      // ★E-01：**一次载档**（位置权威需要 `save.data` + `worldState.gameTime`；不每 NPC 各查一次）
      let saveData = null;
      let gameTime = null;
      try {
        const save = saveId ? await UserSave.findById(saveId).lean() : null;
        saveData = save?.data || null;
        gameTime = saveData?.worldState?.gameTime || null;
      } catch (saveErr) {
        Logger.warn('[WorldEventScheduleWriteback] 载档失败（回退旧载体读位）:', saveErr.message);
        saveData = null;
      }

      for (const event of worldEvents) {
        if (event?.eventType !== 'catastrophe') continue;

        const affectedRegions = event.payload?.data?.affectedRegions || [];
        if (!affectedRegions.length) continue;

        const activeEventId = WorldEventActiveEventBridge._toId(event);
        const eventKey = event.payload?.triggerReason || event.eventId || 'unknown';
        const scheduleId = `auto_catastrophe_flee_${eventKey}`;

        // 查询该游戏下有日程的 NPC（优先匹配 saveId 特定日程，再匹配全局日程）
        const schedules = await CharacterSchedule.find({
          gameId,
          $or: [
            { saveId: saveId || null },
            { saveId: null }
          ]
        }).lean();

        for (const schedule of schedules) {
          const npcId = schedule.characterId;
          let currentLocation = '';
          try {
            // ★① 位置权威（位移 > 日程 > 兜底）——**不复制第二套位置算法**（P1 G4-1）
            if (saveData) {
              currentLocation = await PositionAuthority.resolveNpcFromScene({
                saveData,
                characterId: npcId,
                gameId,
                saveId,
                gameTime,
                fallback: ''
              });
            }
            // ★② 旧载体只作 **fallback**（兼容 A0 前旧档/旧写点）；权威读口有值时不再叠加
            if (!currentLocation) {
              const state = await SaveStateService.getCharacterState(saveId, npcId);
              currentLocation = state?.currentLocation || '';
            }
          } catch (e) {
            // 读取失败则跳过该 NPC
            continue;
          }

          if (!currentLocation || !affectedRegions.includes(currentLocation)) continue;

          const specialSchedule = {
            scheduleId,
            name: '天灾避险',
            condition: { mainEventId: activeEventId },
            priority: 95,
            override: this._buildOverride()
          };

          await ScheduleWritebackService.addSpecialSchedule({
            gameId,
            saveId,
            characterId: npcId,
            schedule: specialSchedule
          });
        }
      }
    } catch (error) {
      Logger.warn('[WorldEventScheduleWriteback] 世界事件日程回写失败（非阻塞）:', error.message);
    }
  }

  static _buildOverride() {
    const override = {};
    for (let h = 0; h < 12; h++) {
      override[String(h)] = {
        location: '',
        activity: '避难',
        interactable: true,
        dialogueContext: '天灾降临，暂避安全处'
      };
    }
    return override;
  }
}

module.exports = WorldEventScheduleWriteback;
