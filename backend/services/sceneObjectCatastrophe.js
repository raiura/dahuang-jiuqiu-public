const ObjectModel = require('../models/object');
const chronicleService = require('./chronicleService');
const Logger = require('../utils/logger');

/**
 * 灾难叙事描述模板
 * 根据灾难类型与应物先天属性生成意象化描述
 */
const CATASTROPHE_IMAGERY_TEMPLATES = {
  collapse: '{name}被坍塌的岩土埋没，{element}之质蒙尘，锋芒永寂',
  fire:   '{name}被烈焰吞噬，{element}之躯龟裂，归于焦埃',
  flood:  '{name}被洪流卷走，{element}之气消散，流于大荒'
};

/**
 * 获取默认元素描述
 * @param {String} element - 五行元素
 * @returns {String} 元素名称（回退为"元"）
 */
function _getElementName(element) {
  if (!element) return '元';
  const elementMap = {
    '金': '乾金', '木': '巽木', '水': '坎水', '火': '离火', '土': '坤土'
  };
  return elementMap[element] || element;
}

/**
 * 根据灾难类型生成应物毁灭意象描述
 * @param {Object} obj - 应物文档
 * @param {String} catastropheType - 灾难类型
 * @returns {String} 意象描述文本
 */
function generateCatastropheImagery(obj, catastropheType) {
  const name = obj.name || '无名应物';
  const element = _getElementName(obj.congenital?.element);

  const template = CATASTROPHE_IMAGERY_TEMPLATES[catastropheType];
  if (template) {
    return template.replace('{name}', name).replace('{element}', element);
  }

  return `${name}遭${catastropheType}之灾，炁散形消，归于元始`;
}

/**
 * 生成毁灭 reflection 珠子
 * @private
 */
function _buildDestructionBead(obj, catastropheType, spacetime, sceneId, gameId, saveId, oldState) {
  return {
    eventType: 'reflection',
    ownerType: 'object',
    ownerId: obj.objectId,
    layer: 1,
    layerType: 'hour',
    spacetime: spacetime,
    source: 'system',
    gameId: gameId,
    saveId: saveId,
    reflection: {
      observerType: 'world',
      observerId: 'world',
      sceneId: sceneId,
      perceivedImagery: generateCatastropheImagery(obj, catastropheType),
      stateTransition: {
        from: oldState,
        to: 6,
        reason: 'worldCatastrophe'
      }
    }
  };
}

/**
 * 场景灾难事件触发应物强制归态
 *
 * 当场景发生灾难（坍塌/火灾/洪水等）时，将场景内所有可见应物
 * 强制推进至"归"态（态值6），并生成毁灭性 reflection 珠子。
 *
 * @param {String} sceneId - 场景ID
 * @param {String} catastropheType - 灾难类型: 'collapse'|'fire'|'flood'|...
 * @param {Object} spacetime - 当前皇极坐标 {year, month, day, hour, hourName, sceneId, calendarName}
 * @param {String} gameId - 游戏ID
 * @param {String} saveId - 存档ID
 * @returns {Promise<{destroyed: Number, objects: Array}>}
 */
async function triggerObjectDestruction(sceneId, catastropheType, spacetime, gameId, saveId) {
  let destroyed = 0;
  const processedObjects = [];

  try {
    let objects;
    try {
      objects = gameId
        ? await ObjectModel.find({
            gameId,
            currentSceneId: sceneId,
            isVisible: true
          }).lean()
        : await ObjectModel.find({
            currentSceneId: sceneId,
            isVisible: true
          }).lean();
    } catch (queryErr) {
      Logger.warn('[SceneCatastrophe] 查询场景应物失败:', queryErr.message);
      return { destroyed: 0, objects: [] };
    }

    if (!objects || objects.length === 0) {
      Logger.info(`[SceneCatastrophe] 场景 ${sceneId} 无可效应物`);
      return { destroyed: 0, objects: [] };
    }

    for (const obj of objects) {
      try {
        // Task-OBJ-01: 无形之物跳过物理毁灭（传承、功法、体质不可被灾难消灭）
        if (obj.congenital?.formType === 'intangible') {
          continue;
        }

        const oldState = obj.sixStates?.current || 1;
        if (oldState === 6) continue;

        const bead = _buildDestructionBead(
          obj, catastropheType, spacetime, sceneId, gameId, saveId, oldState
        );

        let reflectionId = null;
        try {
          if (chronicleService && typeof chronicleService.record === 'function') {
            const recordResult = await chronicleService.record(bead);
            reflectionId = recordResult?.entryId || recordResult?._id || null;
          }
        } catch (recordErr) {
          Logger.warn(`[SceneCatastrophe] 应物 ${obj.objectId} reflection 写入失败:`, recordErr.message);
        }

        const historyEntry = {
          state: 6,
          reflectionId: reflectionId || '',
          timestamp: new Date(),
          reason: 'worldCatastrophe'
        };

        await ObjectModel.updateOne(
          gameId
            ? { gameId, objectId: obj.objectId }
            : { objectId: obj.objectId },
          {
            $set: { 'sixStates.current': 6 },
            $push: { 'sixStates.history': historyEntry }
          }
        );

        destroyed += 1;
        processedObjects.push(obj.objectId);
      } catch (objErr) {
        Logger.warn(`[SceneCatastrophe] 应物 ${obj.objectId} 强制归态失败，跳过:`, objErr.message);
      }
    }

    Logger.info(`[SceneCatastrophe] 场景灾难 ${catastropheType}: 场景 ${sceneId} 中 ${destroyed} 个应物强制归态`);

  } catch (err) {
    Logger.warn('[SceneCatastrophe] 场景灾难处理异常:', err.message);
  }

  return { destroyed, objects: processedObjects };
}

module.exports = {
  triggerObjectDestruction,
  generateCatastropheImagery
};
