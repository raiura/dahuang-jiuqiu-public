const express = require('express');
const router = express.Router({ mergeParams: true });
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const ScheduleTemplateService = require('../services/scheduleTemplateService');
// ★★写面守卫（2026-09-24 · `会典86 §十二-⑮` 同族治本）：`POST /apply` 是**批量写日程**的口，
//   原先挂 `optionalAuth` 且无 owner 校验 ⇒ 未鉴权即可把模板套进**别人的档**。★读口不动。
const { guardSaveWrite } = require('../middleware/saveWriteGuard');

/**
 * @GET /api/games/:gameId/schedule-templates
 * 获取当前可用的日程模板列表（元数据，不含完整 baseSchedule）
 */
router.get('/', async (req, res) => {
  try {
    const templates = ScheduleTemplateService.getTemplateList();
    ResponseUtil.success(res, { templates });
  } catch (error) {
    Logger.error('获取日程模板列表失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @GET /api/games/:gameId/schedule-templates/:templateId
 * 获取指定模板的完整内容
 */
router.get('/:templateId', async (req, res) => {
  try {
    const { templateId } = req.params;
    const template = ScheduleTemplateService.getTemplate(templateId);
    if (!template) {
      return ResponseUtil.error(res, `模板不存在: ${templateId}`, 404);
    }
    ResponseUtil.success(res, { template });
  } catch (error) {
    Logger.error('获取日程模板失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @POST /api/games/:gameId/schedule-templates/apply
 * 批量应用模板到多个角色
 * Body: { templateId, characterIds, saveId?, mode?, skipExistingBaseSchedule?, preserveCreatorLocks?, preserveSpecialSchedules?, preserveRelationshipModifiers? }
 */
router.post('/apply', async (req, res) => {
  try {
    const { gameId } = req.params;
    const {
      templateId,
      characterIds,
      saveId,
      mode = 'fill_empty',
      skipExistingBaseSchedule = true,
      preserveCreatorLocks = true,
      preserveSpecialSchedules = true,
      preserveRelationshipModifiers = true
    } = req.body;

    // ★★写面守卫（2026-09-24 · `会典86 §十二-⑮` 同族 · `P2-20260924-T1h`）：
    //   本端点**批量写 `CharacterSchedule`** —— 而模板套用在
    //   `preserveSpecialSchedules=false` 时会**整块覆盖 `specialSchedules`**（可抹掉 `dec_<本卦之珠>`
    //   ⇒ 破 T1 的"体/用成对"）⇒ ★**未鉴权者不该能对别人的档做这件事**。
    //   ★`saveId` 缺省（全局模板面）= 作者动作 ⇒ 只要求登录（守门口径③）。
    if (!(await guardSaveWrite(req, res, { saveId }))) return;

    if (!templateId || typeof templateId !== 'string') {
      return ResponseUtil.error(res, '需要 templateId 参数', 400);
    }

    if (!Array.isArray(characterIds) || characterIds.length === 0) {
      return ResponseUtil.error(res, '需要 characterIds 数组参数', 400);
    }

    if (mode !== 'fill_empty' && mode !== 'overwrite') {
      return ResponseUtil.error(res, "mode 必须是 'fill_empty' 或 'overwrite'", 400);
    }

    const result = await ScheduleTemplateService.applyTemplate({
      gameId,
      saveId,
      templateId,
      characterIds,
      mode,
      options: {
        skipExistingBaseSchedule,
        preserveCreatorLocks,
        preserveSpecialSchedules,
        preserveRelationshipModifiers
      }
    });

    ResponseUtil.success(res, result, '日程模板已批量应用');
  } catch (error) {
    Logger.error('应用日程模板失败:', error);
    ResponseUtil.error(res, error.message || '应用失败', 500);
  }
});

module.exports = router;
