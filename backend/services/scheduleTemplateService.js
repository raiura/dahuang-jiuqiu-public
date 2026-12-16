const fs = require('fs');
const path = require('path');
const Logger = require('../utils/logger');
const { CharacterSchedule, Character } = require('../models');

/**
 * 日程模板服务
 * 管理内置日程模板，提供模板查询与批量应用到角色日程的能力。
 */
class ScheduleTemplateService {
  constructor() {
    this._templates = new Map();
    this._templateList = [];
    this._loadTemplates();
  }

  /**
   * 加载所有内置模板
   * @private
   */
  _loadTemplates() {
    try {
      const templatesDir = path.join(__dirname, '..', 'config', 'schedule-templates');
      const indexPath = path.join(templatesDir, '_index.json');
      
      if (!fs.existsSync(indexPath)) {
        Logger.warn('[ScheduleTemplateService] 模板索引文件不存在:', indexPath);
        return;
      }

      const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      const templateIds = index.templates || [];

      for (const templateId of templateIds) {
        const templatePath = path.join(templatesDir, `${templateId}.json`);
        if (!fs.existsSync(templatePath)) {
          Logger.warn(`[ScheduleTemplateService] 模板文件不存在: ${templatePath}`);
          continue;
        }

        const template = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
        const validation = this._validateTemplateInternal(template);
        if (!validation.valid) {
          Logger.warn(`[ScheduleTemplateService] 模板 ${templateId} 校验失败: ${validation.reason}`);
          continue;
        }

        this._templates.set(template.templateId, template);
        this._templateList.push({
          templateId: template.templateId,
          name: template.name,
          description: template.description,
          tags: template.tags || []
        });
      }

      Logger.info(`[ScheduleTemplateService] 已加载 ${this._templates.size} 个内置模板`);
    } catch (error) {
      Logger.error('[ScheduleTemplateService] 加载模板失败:', error);
    }
  }

  /**
   * 内部校验模板格式
   * @private
   */
  _validateTemplateInternal(template) {
    if (!template || typeof template !== 'object') {
      return { valid: false, reason: '模板必须是一个对象' };
    }
    if (!template.templateId || typeof template.templateId !== 'string') {
      return { valid: false, reason: '缺少 templateId 或类型错误' };
    }
    if (!template.name || typeof template.name !== 'string') {
      return { valid: false, reason: '缺少 name 或类型错误' };
    }
    if (!template.baseSchedule || typeof template.baseSchedule !== 'object') {
      return { valid: false, reason: '缺少 baseSchedule 或类型错误' };
    }

    for (let hour = 0; hour < 12; hour++) {
      const hourKey = String(hour);
      const hourData = template.baseSchedule[hourKey];
      if (!hourData || typeof hourData !== 'object') {
        return { valid: false, reason: `baseSchedule[${hourKey}] 缺失或类型错误` };
      }
      if (!hourData.location || typeof hourData.location !== 'string') {
        return { valid: false, reason: `baseSchedule[${hourKey}].location 缺失或类型错误` };
      }
      if (!hourData.activity || typeof hourData.activity !== 'string') {
        return { valid: false, reason: `baseSchedule[${hourKey}].activity 缺失或类型错误` };
      }
    }

    return { valid: true };
  }

  /**
   * 获取所有内置模板元数据列表
   * @returns {Array<{templateId, name, description, tags}>}
   */
  static getTemplateList() {
    return ScheduleTemplateService._instance._templateList;
  }

  /**
   * 获取单个模板完整内容
   * @param {string} templateId
   * @returns {Object|null}
   */
  static getTemplate(templateId) {
    return ScheduleTemplateService._instance._templates.get(templateId) || null;
  }

  /**
   * 校验模板格式（外部调用）
   * @param {Object} template
   * @returns {Object} { valid: boolean, reason?: string }
   */
  static validateTemplate(template) {
    return ScheduleTemplateService._instance._validateTemplateInternal(template);
  }

  /**
   * 批量应用模板到多个角色
   * @param {Object} params
   * @param {string} params.gameId
   * @param {string|null} params.saveId
   * @param {string} params.templateId
   * @param {Array<string>} params.characterIds
   * @param {string} params.mode - 'fill_empty' | 'overwrite'
   * @param {Object} params.options
   * @returns {Object} { applied, skipped, details }
   */
  static async applyTemplate({ gameId, saveId, templateId, characterIds, mode = 'fill_empty', options = {} }) {
    const template = ScheduleTemplateService.getTemplate(templateId);
    if (!template) {
      throw new Error(`模板不存在: ${templateId}`);
    }

    const validation = ScheduleTemplateService.validateTemplate(template);
    if (!validation.valid) {
      throw new Error(`模板 ${templateId} 校验失败: ${validation.reason}`);
    }

    const {
      skipExistingBaseSchedule = true,
      preserveCreatorLocks = true,
      preserveSpecialSchedules = true,
      preserveRelationshipModifiers = true
    } = options;

    const normalizedSaveId = saveId || null;
    const details = [];
    let applied = 0;
    let skipped = 0;

    for (const characterId of characterIds) {
      try {
        // 校验角色是否存在于该游戏中
        const character = await Character.findOne({ _id: characterId, gameId });
        if (!character) {
          details.push({
            characterId,
            status: 'skipped',
            reason: '角色不存在或不属于该游戏',
            filledHours: 0,
            overwrittenHours: 0
          });
          skipped++;
          continue;
        }

        // 查询现有日程
        const existing = await CharacterSchedule.findOne({
          characterId,
          gameId,
          saveId: normalizedSaveId
        });

        // fill_empty 模式下：如果存在且 skipExistingBaseSchedule=true 且已有 baseSchedule，则跳过
        if (mode === 'fill_empty' && existing && skipExistingBaseSchedule && existing.baseSchedule && existing.baseSchedule.size > 0) {
          details.push({
            characterId,
            status: 'skipped',
            reason: '已有基础日程',
            filledHours: 0,
            overwrittenHours: 0
          });
          skipped++;
          continue;
        }

        // 合并模板与现有日程
        const merged = ScheduleTemplateService.mergeTemplateWithSchedule(
          template,
          existing,
          mode,
          { skipExistingBaseSchedule, preserveCreatorLocks, preserveSpecialSchedules, preserveRelationshipModifiers }
        );

        // 统计填充/覆盖数量
        let filledHours = 0;
        let overwrittenHours = 0;
        for (let hour = 0; hour < 12; hour++) {
          const hourKey = String(hour);
          const templateHour = template.baseSchedule[hourKey];
          if (!templateHour) continue;

          const existingHour = existing
            ? ScheduleTemplateService._getMapValue(existing.baseSchedule, hourKey)
            : undefined;

          if (existingHour) {
            if (mode === 'overwrite') {
              overwrittenHours++;
            }
          } else {
            filledHours++;
          }
        }

        // 保存或更新
        if (existing) {
          // Mongoose Map 不能直接赋值普通对象，需要清空后逐个 set
          existing.baseSchedule.clear();
          for (const [hour, data] of Object.entries(merged.baseSchedule)) {
            existing.baseSchedule.set(hour, data);
          }
          if (!preserveCreatorLocks) existing.creatorLocks = merged.creatorLocks;
          // ACT-B: specialSchedules 默认追加模板条目，合并结果即最终列表
          existing.specialSchedules = merged.specialSchedules;
          if (!preserveRelationshipModifiers) existing.relationshipModifiers = merged.relationshipModifiers;
          await existing.save();
        } else {
          await CharacterSchedule.create({
            _id: `sch_${Date.now()}_${Math.floor(Math.random() * 10000)}_${characterId.slice(-4)}`,
            characterId,
            gameId,
            saveId: normalizedSaveId,
            characterName: character.name || character.core?.name || '',
            baseSchedule: merged.baseSchedule,
            specialSchedules: merged.specialSchedules,
            creatorLocks: merged.creatorLocks,
            relationshipModifiers: merged.relationshipModifiers
          });
        }

        details.push({
          characterId,
          status: 'applied',
          filledHours,
          overwrittenHours
        });
        applied++;
      } catch (error) {
        Logger.error(`[ScheduleTemplateService] 应用模板到角色 ${characterId} 失败:`, error);
        details.push({
          characterId,
          status: 'error',
          reason: error.message,
          filledHours: 0,
          overwrittenHours: 0
        });
        skipped++;
      }
    }

    return { applied, skipped, details };
  }

  /**
   * 根据角色数据自动推断并应用合适的日程模板
   * @param {Object} params
   * @param {string} params.gameId
   * @param {string|null} params.saveId - 可选，null 表示全局日程
   * @param {Array<string>} params.characterIds - 角色ID列表
   * @param {string} params.mode - 'fill_empty' | 'overwrite'，默认 'fill_empty'
   * @returns {Promise<Object>} 应用结果 { applied, skipped, errors }
   */
  static async autoApplyByCharacter({ gameId, saveId = null, characterIds, mode = 'fill_empty' }) {
    const results = { applied: [], skipped: [], errors: [] };

    if (!gameId) {
      Logger.warn('[ScheduleTemplateService.autoApply] gameId 不能为空');
      return results;
    }
    if (!Array.isArray(characterIds) || characterIds.length === 0) {
      Logger.warn('[ScheduleTemplateService.autoApply] characterIds 不能为空');
      return results;
    }

    // 1. 逐个推断模板，并按模板ID分组
    const templateGroups = new Map();

    for (const characterId of characterIds) {
      try {
        const character = await Character.findOne({ _id: characterId, gameId });
        if (!character) {
          results.errors.push({ characterId, reason: '角色不存在或不属于该游戏' });
          continue;
        }

        const templateId = ScheduleTemplateService._inferTemplate(character);
        if (!templateId) {
          results.skipped.push({ characterId, name: character.name, reason: '无法推断模板' });
          continue;
        }

        if (!templateGroups.has(templateId)) {
          templateGroups.set(templateId, []);
        }
        templateGroups.get(templateId).push({ characterId, character });
      } catch (error) {
        results.errors.push({ characterId, reason: error.message });
      }
    }

    // 2. 按模板批量应用，减少 DB 往返
    for (const [templateId, entries] of templateGroups) {
      try {
        const ids = entries.map(e => e.characterId);
        const applyResult = await ScheduleTemplateService.applyTemplate({
          gameId, saveId, templateId, characterIds: ids, mode
        });

        const template = ScheduleTemplateService.getTemplate(templateId);
        const templateName = template?.name || templateId;

        for (const detail of applyResult.details || []) {
          const entry = entries.find(e => e.characterId === detail.characterId);
          const baseInfo = {
            characterId: detail.characterId,
            name: entry?.character?.name || detail.characterId,
            templateId,
            templateName
          };

          if (detail.status === 'applied') {
            results.applied.push({
              ...baseInfo,
              filledHours: detail.filledHours,
              overwrittenHours: detail.overwrittenHours
            });
          } else if (detail.status === 'skipped') {
            results.skipped.push({
              ...baseInfo,
              reason: detail.reason || '已有基础日程'
            });
          } else {
            results.errors.push({
              ...baseInfo,
              reason: detail.reason || '应用失败'
            });
          }
        }
      } catch (error) {
        for (const entry of entries) {
          results.errors.push({
            characterId: entry.characterId,
            name: entry.character?.name,
            templateId,
            reason: error.message
          });
        }
      }
    }

    Logger.info(
      `[ScheduleTemplateService.autoApply] 完成: ${results.applied.length} 应用, ${results.skipped.length} 跳过, ${results.errors.length} 错误`
    );
    return results;
  }

  /**
   * 根据角色数据推断最合适的模板ID
   * @private
   * @param {Object} character - Character 文档或普通对象
   * @returns {string|null}
   */
  static _inferTemplate(character) {
    if (!character) return null;

    const core = character.core || {};
    const wc = core.worldConnection || {};

    // 规则1: rank 精确匹配（outsider 视为未指定，继续后续规则）
    const rankMap = {
      'leader': 'faction_leader',
      'elder': 'sect_elder',
      'member': 'sect_disciple',
      'exile': 'wandering_cultivator'
    };
    if (wc.rank && wc.rank !== 'outsider' && rankMap[wc.rank]) {
      return rankMap[wc.rank];
    }

    // 规则2: faction 关键词匹配
    const faction = (wc.faction || '').toLowerCase();
    if (faction.includes('宗') || faction.includes('阁') || faction.includes('派') || faction.includes('门')) {
      return 'sect_disciple';
    }
    if (faction.includes('散修')) return 'wandering_cultivator';
    if (faction.includes('商') || faction.includes('市') || faction.includes('坊')) return 'merchant';
    if (faction.includes('隐') || faction.includes('谷') || faction.includes('林')) return 'hermit';

    // 规则3: scenario 关键词匹配
    const scenario = (core.scenario || '').toLowerCase();
    if (scenario.includes('凡人') || scenario.includes('村民')) return 'village_commoner';
    if (scenario.includes('首领') || scenario.includes('掌门')) return 'faction_leader';

    // 默认回退
    return 'village_commoner';
  }

  /**
   * 合并模板与现有日程
   * @param {Object} template
   * @param {Object|null} existingSchedule
   * @param {string} mode
   * @param {Object} options
   * @returns {Object}
   */
  static mergeTemplateWithSchedule(template, existingSchedule, mode = 'fill_empty', options = {}) {
    const {
      preserveCreatorLocks = true,
      preserveSpecialSchedules = true,
      preserveRelationshipModifiers = true
    } = options;

    const result = {
      characterId: existingSchedule?.characterId,
      gameId: existingSchedule?.gameId,
      saveId: existingSchedule?.saveId,
      characterName: existingSchedule?.characterName,
      baseSchedule: {},
      specialSchedules: [],
      creatorLocks: [],
      relationshipModifiers: {}
    };

    // 1. 复制已有字段
    if (existingSchedule) {
      result.baseSchedule = ScheduleTemplateService._copyMap(existingSchedule.baseSchedule);
      result.specialSchedules = [...(existingSchedule.specialSchedules || [])];
      result.creatorLocks = preserveCreatorLocks
        ? [...(existingSchedule.creatorLocks || [])]
        : [];
      result.relationshipModifiers = ScheduleTemplateService._copyMap(existingSchedule.relationshipModifiers);
    }

    // 2. 合并 baseSchedule
    for (let hour = 0; hour < 12; hour++) {
      const hourKey = String(hour);
      const templateHour = template.baseSchedule[hourKey];
      if (!templateHour) continue;

      const existingHour = ScheduleTemplateService._getMapValue(result.baseSchedule, hourKey);
      if (mode === 'overwrite' || !existingHour) {
        result.baseSchedule[hourKey] = { ...templateHour };
      }
    }

    // 3. 合并 specialSchedules
    // ACT-B: 模板可携带世界事件触发的特殊日程，默认按 scheduleId 去重追加
    if (!preserveSpecialSchedules) {
      result.specialSchedules = [...(template.specialSchedules || [])];
    } else {
      const existingIds = new Set((result.specialSchedules || []).map(s => s.scheduleId).filter(Boolean));
      const templateSpecials = (template.specialSchedules || []).filter(s => s.scheduleId && !existingIds.has(s.scheduleId));
      result.specialSchedules = [...(result.specialSchedules || []), ...templateSpecials];
    }

    // relationshipModifiers 暂不合并（V1.0 模板中为空）
    // 未来扩展时在此处理

    return result;
  }

  /**
   * 兼容 Object、Map 和 MongooseMap 的取值工具
   * @private
   */
  static _getMapValue(obj, key) {
    if (!obj) return undefined;
    if (typeof obj.get === 'function') return obj.get(key);
    if (obj instanceof Map) return obj.get(key);
    return obj[key];
  }

  /**
   * 复制 Map / Object
   * @private
   */
  static _copyMap(obj) {
    if (!obj) return {};
    if (typeof obj.toObject === 'function') {
      return obj.toObject();
    }
    if (obj instanceof Map) {
      return Object.fromEntries(obj.entries());
    }
    return { ...obj };
  }
}

// 初始化单例
ScheduleTemplateService._instance = new ScheduleTemplateService();

module.exports = ScheduleTemplateService;
