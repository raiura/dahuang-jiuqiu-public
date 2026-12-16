/**
 * EXP 凝练提示词支持工具（TD-EXP-20260815 · 工序 EXP-4，2026-08-15 雷定音）
 *
 * 为凝练模板（日-A/月-A/年-A）提供基础设施：
 * - resolvePlayerIdentity(saveId)：玩家身份解析（名字/性别/本命卦）——模板【玩家身份】段数据源
 *   （EXP-014：凝练链路缺玩家身份导致「他/她」指代混乱；身份数据在存档 data.userCharacter）
 * - queryRecentDayViewpoints(...)：该角色近 N 日 layer=2 日珠 viewpoint（防重素材，EXP-009/012）
 * - queryDaySummary(...)：当日日珠 summary（事件骨架，日-A 模板【今日之事】数据源）
 *
 * 独立模块（不依赖 modelProvider/consolidationEngine）——后续角色日程/观外工作可复用。
 */

'use strict';

const models = require('../models');
const Logger = require('../utils/logger');

/**
 * 解析玩家身份（存档 data.userCharacter）
 * @param {String} saveId
 * @returns {Promise<{name:String, gender:String, hexagram:String}|null>} 解析失败返回 null（模板不注入玩家段）
 */
async function resolvePlayerIdentity(saveId) {
  if (!saveId) return null;
  try {
    const save = await models.UserSave.findById(saveId)
      .select('data.userCharacter')
      .lean();
    const uc = save?.data?.userCharacter;
    if (!uc || !uc.name) return null;
    return {
      name: String(uc.name),
      gender: uc.gender || 'unknown',
      hexagram: uc.hexagram
        || (uc.congenital?.hexagram && uc.congenital.hexagram.name)
        || ''
    };
  } catch (e) {
    Logger.warn('[ExpPromptSupport] 玩家身份解析失败（降级 null，不注入玩家段）:', e.message);
    return null;
  }
}

/**
 * 查询该角色近 N 日 layer=2 日珠 viewpoint（防重素材——「近日已写」段）
 * @param {Object} opts - { gameId, saveId, charId, beforeDay, n }
 * @returns {Promise<Array<{day:Number, viewpoint:String}>>} 按日序升序；无数据返回 []（不报错）
 */
async function queryRecentDayViewpoints({ gameId, saveId, charId, beforeDay, n = 5 }) {
  if (!gameId || !saveId || !charId) return [];
  try {
    const beads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'character', ownerId: charId,
      layer: 2,
      'spacetime.year': { $exists: true },
      'spacetime.month': { $exists: true },
      'spacetime.day': { $lt: beforeDay, $gte: 1 }
    })
      .sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1 })
      .limit(n)
      .select('spacetime subjectiveVersions')
      .lean();

    return beads
      .map(b => {
        const vp = b.subjectiveVersions?.[charId]?.viewpoint;
        return vp ? { day: b.spacetime?.day ?? null, viewpoint: vp } : null;
      })
      .filter(Boolean)
      .reverse(); // 升序（旧→新），模板按「第X日：」展示
  } catch (e) {
    Logger.warn('[ExpPromptSupport] 近 N 日视角查询失败（返回空，不阻塞凝练）:', e.message);
    return [];
  }
}

/**
 * 查询当日日珠 summary（事件骨架——日-A 模板【今日之事】段）
 * @param {Object} opts - { gameId, saveId, charId, year, month, day }
 * @returns {Promise<String>} 无日珠返回 ''（不报错）
 */
async function queryDaySummary({ gameId, saveId, charId, year, month, day }) {
  if (!gameId || !saveId || !charId || year == null || month == null || day == null) return '';
  try {
    const bead = await models.ChronicleV2.findOne({
      gameId, saveId,
      ownerType: 'character', ownerId: charId,
      layer: 2,
      'spacetime.year': year, 'spacetime.month': month, 'spacetime.day': day
    })
      .select('summary')
      .lean();
    return (bead && bead.summary) || '';
  } catch (e) {
    Logger.warn('[ExpPromptSupport] 当日 summary 查询失败（返回空，不阻塞凝练）:', e.message);
    return '';
  }
}

module.exports = {
  resolvePlayerIdentity,
  queryRecentDayViewpoints,
  queryDaySummary
};
