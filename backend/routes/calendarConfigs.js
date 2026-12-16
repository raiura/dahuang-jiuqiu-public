const express = require('express');
const router = express.Router();
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { CalendarConfig } = require('../models');

/**
 * 校验历法配置数据
 * @param {Object} data
 * @returns {string[]} 错误信息数组
 */
function validateCalendarData(data) {
  const errors = [];

  if (!data || typeof data !== 'object') {
    errors.push('请求体不能为空');
    return errors;
  }

  if (!data.calendarName || typeof data.calendarName !== 'string' || data.calendarName.trim().length === 0) {
    errors.push('历法名称不能为空');
  } else if (data.calendarName.length > 50) {
    errors.push('历法名称不能超过 50 个字符');
  }

  const month = data.timeUnits?.month;
  if (month) {
    if (typeof month.daysPerMonth !== 'number' || !Number.isInteger(month.daysPerMonth) || month.daysPerMonth < 1 || month.daysPerMonth > 365) {
      errors.push('每月天数必须是 1-365 的整数');
    }
    if (Array.isArray(month.months)) {
      const indices = month.months.map(m => m.index);
      if (new Set(indices).size !== indices.length) {
        errors.push('月份索引不能重复');
      }
      const maxIndex = (month.daysPerMonth || 365) - 1;
      if (indices.some(i => typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i > maxIndex)) {
        errors.push('月份索引越界或不是整数');
      }
    }
  }

  const hour = data.timeUnits?.hour;
  if (hour) {
    if (typeof hour.hoursPerDay !== 'number' || !Number.isInteger(hour.hoursPerDay) || hour.hoursPerDay < 1 || hour.hoursPerDay > 48) {
      errors.push('每日时辰数必须是 1-48 的整数');
    }
    if (Array.isArray(hour.hours)) {
      const indices = hour.hours.map(h => h.index);
      if (new Set(indices).size !== indices.length) {
        errors.push('时辰索引不能重复');
      }
      const maxIndex = (hour.hoursPerDay || 48) - 1;
      if (indices.some(i => typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i > maxIndex)) {
        errors.push('时辰索引越界或不是整数');
      }
    }
  }

  const anchor = data.anchorTime || {};
  ['origin', 'epoch', 'cycle', 'era'].forEach(key => {
    const v = anchor[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 9999) {
      errors.push(`皇极锚点 ${key} 必须是 1-9999 的整数`);
    }
  });

  const start = data.startTime || {};
  if (typeof start.year !== 'number' || !Number.isInteger(start.year) ||
      typeof start.month !== 'number' || !Number.isInteger(start.month) ||
      typeof start.day !== 'number' || !Number.isInteger(start.day) ||
      typeof start.hour !== 'number' || !Number.isInteger(start.hour)) {
    errors.push('初始时间字段不完整或不是整数');
  }

  return errors;
}

/**
 * @GET /api/games/:gameId/calendar
 * 获取历法配置
 */
router.get('/:gameId/calendar', async (req, res) => {
  try {
    const { gameId } = req.params;
    const calendar = await CalendarConfig.findOne({ gameId });
    
    if (!calendar) {
      return ResponseUtil.error(res, '历法配置不存在', 404);
    }
    
    ResponseUtil.success(res, calendar);
  } catch (error) {
    Logger.error('获取历法配置失败:', error);
    ResponseUtil.error(res, '获取失败', 500);
  }
});

/**
 * @POST /api/games/:gameId/calendar
 * 创建或更新历法配置（创作者）
 */
router.post('/:gameId/calendar', async (req, res) => {
  try {
    const { gameId } = req.params;
    const data = req.body;

    const errors = validateCalendarData(data);
    if (errors.length > 0) {
      return ResponseUtil.error(res, errors.join('；'), 400);
    }

    // 查找是否已存在
    const existing = await CalendarConfig.findOne({ gameId });
    
    if (existing) {
      // 更新
      const updated = await CalendarConfig.findByIdAndUpdate(
        existing._id,
        { ...data, gameId },
        { new: true }
      );
      ResponseUtil.success(res, updated, '历法配置已更新');
    } else {
      // 创建
      const created = await CalendarConfig.create({ ...data, gameId });
      ResponseUtil.success(res, created, '历法配置已创建', 201);
    }
  } catch (error) {
    Logger.error('保存历法配置失败:', error);
    ResponseUtil.error(res, '保存失败', 500);
  }
});

/**
 * @DELETE /api/games/:gameId/calendar
 * 删除历法配置
 */
router.delete('/:gameId/calendar', async (req, res) => {
  try {
    const { gameId } = req.params;
    const calendar = await CalendarConfig.findOne({ gameId });
    
    if (!calendar) {
      return ResponseUtil.error(res, '历法配置不存在', 404);
    }
    
    await CalendarConfig.findByIdAndDelete(calendar._id);
    ResponseUtil.success(res, null, '历法配置已删除');
  } catch (error) {
    Logger.error('删除历法配置失败:', error);
    ResponseUtil.error(res, '删除失败', 500);
  }
});

module.exports = router;
module.exports.validateCalendarData = validateCalendarData;
