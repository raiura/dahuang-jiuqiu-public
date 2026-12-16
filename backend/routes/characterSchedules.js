const express = require('express');
const router = express.Router();
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { CharacterSchedule, Character, UserSave } = require('../models');
// ★★写面守卫（2026-09-24 · `会典86 §十二-⑮` 治本）
//   ★**已上收为共享件** `middleware/saveWriteGuard`（`P2-20260924-T1h`）—— 因为同族写面**不止这一处**
//     （`routes/messages.js` 的发/读传音、`routes/scheduleTemplates.js` 的批量套用，同样挂 `optionalAuth`
//      且无 owner 校验）⇒ 守卫**只许有一份**（`会典85 形态①`：三处各写一遍就是"同一语义多处实现"）。
//   ★保留本地别名 ⇒ 本文件六处调用点**零改动**。
//   ★口径（硬门=必须登录 · 档存在则须属主 · 档不存在则放行+留痕）与"为什么"全写在共享件头注里。
const { guardSaveWrite: guardScheduleWrite } = require('../middleware/saveWriteGuard');


/**
 * SCENE-OPENING-2026-0723: 批量查询角色日程
 * @GET /api/characters/schedules/batch
 * Query: gameId, saveId（可选）, characterIds（逗号分隔）, hour（可选，默认0）
 * 返回简化格式，供开场旁白和场景入场使用。
 * 注意：此路由必须在 :characterId 参数路由之前，避免 'schedules' 被捕获为 characterId。
 */
router.get('/schedules/batch', async (req, res) => {
  try {
    const { gameId, saveId, characterIds, hour } = req.query;
    if (!gameId) return ResponseUtil.error(res, '需要 gameId', 400);
    if (!characterIds) return ResponseUtil.success(res, [], '无角色ID');

    const ids = characterIds.split(',').map(id => id.trim()).filter(Boolean);
    if (ids.length === 0) return ResponseUtil.success(res, [], '无有效角色ID');

    const currentHour = parseInt(hour, 10) || 0;

    // FIX-2026-0724: 批量回填角色真实姓名，避免 schedule.characterName 为空时前端只能显示“某人”
    let characterNameMap = new Map();
    try {
      const characters = await Character.find({ _id: { $in: ids }, gameId }).select('_id name').lean();
      characterNameMap = new Map(characters.map(c => [String(c._id), c.name || '']));
    } catch (e) {
      Logger.warn('[SchedulesBatch] 批量查询角色姓名失败:', e.message);
    }

    // 并行查询所有角色的日程
    const results = await Promise.all(ids.map(async (characterId) => {
      try {
        const query = { characterId, gameId };
        if (saveId) query.saveId = saveId;
        else query.saveId = null;
        const schedule = await CharacterSchedule.findOne(query);
        if (!schedule) {
          const fallbackName = characterNameMap.get(characterId) || '';
          return { characterId, characterName: fallbackName, activity: '', location: '', currentHour, source: 'none' };
        }
        const base = schedule.baseSchedule?.get?.(String(currentHour));
        const fallbackName = characterNameMap.get(characterId) || '';
        return {
          characterId,
          characterName: schedule.characterName || fallbackName || '',
          activity: base?.activity || '',
          location: base?.location || '',
          dialogueContext: base?.dialogueContext || '',
          currentHour,
          source: 'base'
        };
      } catch (e) {
        Logger.warn(`[SchedulesBatch] 查询 ${characterId} 失败:`, e.message);
        const fallbackName = characterNameMap.get(characterId) || '';
        return { characterId, characterName: fallbackName, activity: '', location: '', currentHour, source: 'error' };
      }
    }));

    ResponseUtil.success(res, results);
  } catch (error) {
    Logger.error('批量查询日程失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * @GET /api/characters/:characterId/schedule
 * 获取角色日程
 * Query: gameId, saveId（可选；不传则只返回全局日程 saveId=null）
 */
router.get('/:characterId/schedule', async (req, res) => {
  try {
    const { characterId } = req.params;
    const { gameId, saveId } = req.query;
    
    const query = { characterId };
    if (gameId) query.gameId = gameId;
    // P2-4：显式区分 saveId 查询；不传 saveId 时只匹配全局日程
    query.saveId = saveId || null;
    
    const schedule = await CharacterSchedule.findOne(query);
    if (!schedule) {
      // 无日程是正常状态，返回 200 + null，避免浏览器将 404 当作错误打印
      return ResponseUtil.success(res, null, '角色日程不存在');
    }
    
    ResponseUtil.success(res, schedule);
  } catch (error) {
    Logger.error('获取角色日程失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @POST /api/characters/:characterId/schedule
 * 创建或更新角色日程
 * Query: gameId, saveId（可选；不传则创建/更新全局日程 saveId=null）
 */
router.post('/:characterId/schedule', async (req, res) => {
  try {
    const { characterId } = req.params;
    const { gameId, saveId } = req.query;
    // ★★T1 变卦层·写面收口（2026-09-24 · P3 反核"旁路严重度升级"）：
    //   ── 病：本路由是 `optionalAuth`（`server.js:318`）+ **路由内无守卫/无 owner 校验**，
    //      且把 `req.body` **原样展开**进 `findByIdAndUpdate` ⇒ **未鉴权即可直写**
    //      `currentHexagram` / `hexagramHistory`（它们在 `models/characterSchedule.js` 里是**已声明路径**，
    //      `strict` 不会拦）⇒ **绕过 T1 的转正闸、卦级闸、撤层令牌与"体/用成对"**（实测 S9：
    //      把 `hex_seedhex/origin` 直接改成 `hex_injected/chen`）。
    //   ── 治本（2026-09-24 本批补）：**入口守卫** `guardScheduleWrite`（必须登录 + 档主一致）
    if (!(await guardScheduleWrite(req, res, { saveId }))) return;
    const data = { ...(req.body || {}) };
    const strippedT1 = [];
    for (const k of ['currentHexagram', 'hexagramHistory']) {
      if (data[k] !== undefined) { strippedT1.push(k); delete data[k]; }
    }

    if (!gameId) {
      return ResponseUtil.error(res, '需要 gameId 参数', 400);
    }
    if (strippedT1.length) {
      Logger.warn(`[characterSchedules] 已忽略 body 里的 ${strippedT1.join('/')}（只许 T1 写口写·角色=${characterId}）`);
    }
    
    const existingQuery = { characterId, gameId };
    existingQuery.saveId = saveId || null;
    const existing = await CharacterSchedule.findOne(existingQuery);
    
    if (existing) {
      const updated = await CharacterSchedule.findByIdAndUpdate(
        existing._id,
        { ...data, characterId, gameId, saveId: saveId || null },
        { new: true }
      );
      ResponseUtil.success(res, updated, '角色日程已更新');
    } else {
      const created = await CharacterSchedule.create({
        ...data,
        characterId,
        gameId,
        saveId: saveId || null
      });
      ResponseUtil.success(res, created, '角色日程已创建', 201);
    }
  } catch (error) {
    Logger.error('保存角色日程失败:', error);
    ResponseUtil.error(res, '保存失败', 500);
  }
});

/**
 * @DELETE /api/characters/:characterId/schedule
 * 删除角色日程
 * Query: gameId, saveId（可选；不传则只删除全局日程 saveId=null）
 */
router.delete('/:characterId/schedule', async (req, res) => {
  try {
    const { characterId } = req.params;
    const { gameId, saveId } = req.query;
    // ★★写面守卫（会典86 §十二-⑮ 治本）：删档是重写面动作 —— 必须登录 + 档主一致
    if (!(await guardScheduleWrite(req, res, { saveId }))) return;
    
    const query = { characterId };
    if (gameId) query.gameId = gameId;
    query.saveId = saveId || null;
    
    const schedule = await CharacterSchedule.findOne(query);
    if (!schedule) {
      return ResponseUtil.error(res, '角色日程不存在', 404);
    }
    
    await CharacterSchedule.findByIdAndDelete(schedule._id);
    ResponseUtil.success(res, null, '角色日程已删除');
  } catch (error) {
    Logger.error('删除角色日程失败:', error);
    ResponseUtil.error(res, '删除失败', 500);
  }
});

/**
 * @POST /api/characters/:characterId/schedule/writeback/special
 * 追加特殊日程（增量回写）
 */
router.post('/:characterId/schedule/writeback/special', async (req, res) => {
  try {
    const { characterId } = req.params;
    const { gameId, saveId } = req.query;
    const schedule = req.body;

    // ★★写面守卫（会典86 §十二-⑮ 治本）：回写是写面动作 —— 必须登录 + 档主一致
    if (!(await guardScheduleWrite(req, res, { saveId }))) return;
    if (!gameId || !schedule?.scheduleId) {
      return ResponseUtil.error(res, '需要 gameId 与 schedule.scheduleId', 400);
    }

    const ScheduleWritebackService = require('../services/scheduleWritebackService');
    const result = await ScheduleWritebackService.addSpecialSchedule({
      gameId, saveId, characterId, schedule
    });

    if (!result) {
      return ResponseUtil.error(res, '回写失败', 500);
    }
    ResponseUtil.success(res, result, '特殊日程已追加');
  } catch (error) {
    Logger.error('追加特殊日程失败:', error);
    ResponseUtil.error(res, '追加失败', 500);
  }
});

/**
 * @POST /api/characters/:characterId/schedule/writeback/relationship
 * 设置关系动态覆盖（增量回写）
 */
router.post('/:characterId/schedule/writeback/relationship', async (req, res) => {
  try {
    const { characterId } = req.params;
    const { gameId, saveId } = req.query;
    const { modifierType, threshold, modifier } = req.body;

    // ★★写面守卫（会典86 §十二-⑮ 治本）：写面动作 —— 必须登录 + 档主一致
    if (!(await guardScheduleWrite(req, res, { saveId }))) return;
    if (!gameId || !modifierType) {
      return ResponseUtil.error(res, '需要 gameId 与 modifierType', 400);
    }

    const ScheduleWritebackService = require('../services/scheduleWritebackService');
    const result = await ScheduleWritebackService.setRelationshipModifier({
      gameId, saveId, characterId, modifierType, threshold, modifier
    });

    if (!result) {
      return ResponseUtil.error(res, '回写失败', 500);
    }
    ResponseUtil.success(res, result, '关系动态覆盖已设置');
  } catch (error) {
    Logger.error('设置关系动态覆盖失败:', error);
    ResponseUtil.error(res, '设置失败', 500);
  }
});

/**
 * @DELETE /api/characters/:characterId/schedule/writeback/special/:scheduleId
 * 移除特殊日程
 */
router.delete('/:characterId/schedule/writeback/special/:scheduleId', async (req, res) => {
  try {
    const { characterId, scheduleId } = req.params;
    const { gameId, saveId } = req.query;

    // ★★写面守卫（会典86 §十二-⑮ 治本）：**本端点原先可被未鉴权者用来摘掉
    //   `dec_<本卦之珠>` 那条之卦行 ⇒ 破 T1 的"体/用成对"**（反核点名）⇒ 必须登录 + 档主一致
    if (!(await guardScheduleWrite(req, res, { saveId }))) return;
    if (!gameId) {
      return ResponseUtil.error(res, '需要 gameId', 400);
    }

    const ScheduleWritebackService = require('../services/scheduleWritebackService');
    const result = await ScheduleWritebackService.removeSpecialSchedule(gameId, saveId, characterId, scheduleId);

    ResponseUtil.success(res, result, '特殊日程已移除');
  } catch (error) {
    Logger.error('移除特殊日程失败:', error);
    ResponseUtil.error(res, '移除失败', 500);
  }
});

/**
 * @DELETE /api/characters/:characterId/schedule/writeback/relationship/:modifierType
 * 移除关系动态覆盖
 */
router.delete('/:characterId/schedule/writeback/relationship/:modifierType', async (req, res) => {
  try {
    const { characterId, modifierType } = req.params;
    const { gameId, saveId } = req.query;

    // ★★写面守卫（会典86 §十二-⑮ 治本）：写面动作 —— 必须登录 + 档主一致
    if (!(await guardScheduleWrite(req, res, { saveId }))) return;
    if (!gameId) {
      return ResponseUtil.error(res, '需要 gameId', 400);
    }

    const ScheduleWritebackService = require('../services/scheduleWritebackService');
    const result = await ScheduleWritebackService.removeRelationshipModifier(gameId, saveId, characterId, modifierType);

    ResponseUtil.success(res, result, '关系动态覆盖已移除');
  } catch (error) {
    Logger.error('移除关系动态覆盖失败:', error);
    ResponseUtil.error(res, '移除失败', 500);
  }
});

module.exports = router;
