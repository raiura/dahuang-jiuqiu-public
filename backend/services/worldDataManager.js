/**
 * WorldDataManager —— 世界数据生命周期管理器
 *
 * 施工令：TD-2026-0717-WDG-PHASE2 批次 A
 * 依据：66-00 总纲 §六 Phase 2、66-01 §3.3（dingyined 2026-07-17）
 *
 * 职责：
 *   1. syncFromTemplate：服务启动时从世界模板同步实体（overwrite 语义——
 *      authority:template 字段以模板为准整体覆盖，runtime 字段不动）
 *   2. reconcileDoc：patch-missing 语义的单文档对账（供 initDefaultCharacters 复用）
 *   3. verifyIntegrity：按 Schema Registry 全量校验，单条汇总日志，不阻塞启动
 *   4. stampVersion：写入 _schemaVersion 治理元字段
 *
 * 边界（Phase 2）：
 *   - 仅覆盖 character / scene / object；worldState / UserSave 容器不在本服务
 *   - 覆盖行为逐实体输出 diff 日志（实体 + 字段清单），全程可观测
 */

const fs = require('fs');
const path = require('path');
const Logger = require('../utils/logger');
const schemaRegistry = require('../schemas');

const LOG_PREFIX = '[worldDataManager]';

// ═══════════════════════════════════════════════════════════
//  实体配置（批次 B/C/D 通过 enabled 分阶段启用）
// ═══════════════════════════════════════════════════════════

const ENTITY_CONFIG = {
  character: {
    model: () => require('../models/character'),
    templatePath: 'data/world/characters.json',
    keyField: '_id',
    gameIdField: 'gameId',
    enabled: true, // 批次 B 启用
    /**
     * upsert 前钩子：基于模板数据重生成完整 V3 prompt
     * （保留 bbb0c63 临时机制的 P0 行为；prompt 为 computed 字段）
     */
    beforeUpsert: (doc) => {
      const CharacterModel = require('../models/character');
      const detailLevel = doc.acquired?.detailLevel?.type || 'full';
      const fullPrompt = CharacterModel.buildPromptFromData(doc, detailLevel);
      doc.prompt = fullPrompt;
      doc._legacy = { ...(doc._legacy || {}), prompt: fullPrompt };
      return doc;
    }
  },
  scene: {
    model: () => require('../models/scene'),
    templatePath: 'data/world/scenes.json',
    keyField: 'sceneId',
    gameIdField: 'gameId',
    enabled: true, // 批次 C 启用
  },
  object: {
    model: () => require('../models/object'),
    templatePath: 'data/world/objects.json',
    keyField: 'objectId',
    gameIdField: 'gameId',
    enabled: true // 批次 D 启用
  }
};

// ═══════════════════════════════════════════════════════════
//  工具函数
// ═══════════════════════════════════════════════════════════

/**
 * 缺失判定（与 bbb0c63 / initDefaultCharacters 语义一致）
 */
function isMissing(v) {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string' && v.length === 0) return true;
  if (Array.isArray(v) && v.length === 0) return true;
  if (typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && Object.keys(v).length === 0) return true;
  return false;
}

// ═══════════════════════════════════════════════════════════
//  WorldDataManager
// ═══════════════════════════════════════════════════════════

class WorldDataManager {

  /**
   * 读取世界模板（data.docs || data 导出约定）
   * @param {string} entity
   * @returns {Array|null} 模板文档数组；文件缺失/为空时返回 null
   */
  loadTemplate(entity) {
    const cfg = ENTITY_CONFIG[entity];
    if (!cfg) throw new Error(`${LOG_PREFIX} 未知实体: ${entity}`);
    const filePath = path.join(__dirname, '..', '..', cfg.templatePath);
    if (!fs.existsSync(filePath)) {
      Logger.warn(`${LOG_PREFIX} ${cfg.templatePath} 不存在，跳过同步`);
      return null;
    }
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const docs = data.docs || data;
    if (!Array.isArray(docs) || docs.length === 0) {
      Logger.warn(`${LOG_PREFIX} ${entity} 模板为空或不存在，跳过同步`);
      return null;
    }
    return docs;
  }

  /**
   * 从 Schema Registry 派生 authority=template 的顶层字段组（带缓存）
   * @param {string} entity
   * @returns {string[]}
   */
  getTemplateTopFields(entity) {
    if (!this._topFieldsCache) this._topFieldsCache = {};
    if (this._topFieldsCache[entity]) return this._topFieldsCache[entity];
    const fields = schemaRegistry.getFieldsMap(entity) || {};
    const tops = new Set();
    for (const [fieldPath, meta] of Object.entries(fields)) {
      if (meta.authority !== 'template') continue;
      if (meta.planned) continue;
      tops.add(fieldPath.split('.')[0].replace(/\[\]$/, ''));
    }
    const result = [...tops];
    this._topFieldsCache[entity] = result;
    return result;
  }

  /**
   * 启动同步：missing-only 语义（DS-2026-0723-DATA-POLLUTION 定音）
   *
   * DB 已有字段一律不动，仅补齐缺失字段（isMissing 语义：undefined/null/空串/空数组/空对象）；
   * computed 字段（prompt/_legacy）仅在 insert 分支由钩子写入，update 分支不再重算覆盖。
   * 单实体失败计入 skipped 并 Logger.error，不中断整批。
   *
   * @param {string} entity
   * @param {string} [gameId] - 可选，仅处理该游戏的模板文档
   * @returns {Promise<object>} { inserted, updated, stamped, unchanged, skipped, total, changes }
   */
  async syncFromTemplate(entity, gameId) {
    const cfg = ENTITY_CONFIG[entity];
    const report = { inserted: 0, updated: 0, stamped: 0, unchanged: 0, skipped: 0, total: 0, changes: [] };

    const docs = this.loadTemplate(entity);
    if (!docs) return report;

    const Model = cfg.model();
    const registryEntity = cfg.registryEntity || entity;
    const registryVersion = schemaRegistry.loadRegistry(registryEntity)._schemaVersion;

    const filtered = gameId ? docs.filter(d => d[cfg.gameIdField] === gameId) : docs;
    report.total = filtered.length;

    for (const rawTmpl of filtered) {
      try {
        let tmpl = { ...rawTmpl };
        if (typeof cfg.beforeUpsert === 'function') tmpl = cfg.beforeUpsert(tmpl);

        const query = { [cfg.keyField]: tmpl[cfg.keyField] };
        if (entity !== 'character' && tmpl[cfg.gameIdField]) {
          query[cfg.gameIdField] = tmpl[cfg.gameIdField];
        }

        const existing = await Model.findOne(query);
        if (!existing) {
          tmpl._schemaVersion = registryVersion;
          await Model.create(tmpl);
          report.inserted++;
          continue;
        }

        // missing-only 模式：复用 reconcileDoc / isMissing，禁止覆盖 DB 已有值
        const existingPlain = existing.toObject();
        const { patches, addedFields } = this.reconcileDoc(entity, tmpl, existingPlain);

        const versionBehind = existingPlain._schemaVersion !== registryVersion;
        if (addedFields.length === 0 && !versionBehind) {
          report.unchanged++;
          continue;
        }

        for (const field of addedFields) existing.set(field, patches[field]);
        if (versionBehind) existing.set('_schemaVersion', registryVersion);
        await existing.save();

        if (addedFields.length > 0) {
          report.updated++;
          report.changes.push({ key: tmpl[cfg.keyField], fields: addedFields });
          Logger.info(`${LOG_PREFIX} ${entity} 补缺更新 ${tmpl[cfg.keyField]}: ${addedFields.join(', ')}`);
        } else {
          report.stamped++;
        }
      } catch (err) {
        report.skipped++;
        Logger.error(`${LOG_PREFIX} ${entity} 同步单实体失败: ${rawTmpl?.[cfg.keyField]}`, err.message);
      }
    }

    return report;
  }

  /**
   * patch-missing 语义的单文档对账（纯函数，供 initDefaultCharacters 复用）
   *
   * @param {string} entity
   * @param {object} templateDoc - 模板文档
   * @param {object} existingDoc - 数据库现有文档（plain object）
   * @param {object} [options] - { fields?: string[] } 自定义字段集（默认 Registry 模板权威顶层字段组）
   * @returns {{ patches: object, addedFields: string[] }}
   */
  reconcileDoc(entity, templateDoc, existingDoc, options = {}) {
    const cfg = ENTITY_CONFIG[entity];
    const registryEntity = (cfg && cfg.registryEntity) || entity;
    const fields = options.fields || this.getTemplateTopFields(registryEntity);
    const patches = {};
    const addedFields = [];
    for (const field of fields) {
      const tmplValue = templateDoc[field];
      if (tmplValue === undefined) continue;
      if (isMissing(existingDoc?.[field])) {
        patches[field] = tmplValue;
        addedFields.push(field);
      }
    }
    return { patches, addedFields };
  }

  /**
   * 全量完整性校验（按 Registry 分级，单条汇总，不阻塞）
   *
   * @param {string} entity
   * @param {string} [gameId]
   * @returns {Promise<object>} { scanned, errorCount, warnCount, errorKeys, warnKeys }
   */
  async verifyIntegrity(entity, gameId) {
    const cfg = ENTITY_CONFIG[entity];
    const registryEntity = (cfg && cfg.registryEntity) || entity;
    const Model = cfg.model();
    const query = gameId ? { [cfg.gameIdField]: gameId } : {};
    const docs = await Model.find(query).lean();

    const report = { scanned: docs.length, errorCount: 0, warnCount: 0, errorKeys: [], warnKeys: [] };
    for (const doc of docs) {
      const { errors, warns } = schemaRegistry.validateEntity(registryEntity, doc);
      if (errors.length > 0) {
        report.errorCount++;
        report.errorKeys.push({ key: doc[cfg.keyField] || doc._id, missing: errors });
      }
      if (warns.length > 0) {
        report.warnCount++;
        report.warnKeys.push({ key: doc[cfg.keyField] || doc._id, missing: warns });
      }
    }
    return report;
  }

  /**
   * 写入 _schemaVersion 治理元字段
   * @param {string} entity
   * @param {string} key - 实体匹配键值
   */
  async stampVersion(entity, key) {
    const cfg = ENTITY_CONFIG[entity];
    const Model = cfg.model();
    const registryEntity = cfg.registryEntity || entity;
    const registryVersion = schemaRegistry.loadRegistry(registryEntity)._schemaVersion;
    await Model.updateOne({ [cfg.keyField]: key }, { $set: { _schemaVersion: registryVersion } });
  }

  /**
   * 遍历已启用实体执行启动同步，逐实体输出汇总日志
   * @param {string} [gameId]
   */
  async syncAll(gameId) {
    Logger.info(`${LOG_PREFIX} 模式: missing-only（DS-2026-0723-DATA-POLLUTION 定音：只补缺不覆盖）`);
    for (const [entity, cfg] of Object.entries(ENTITY_CONFIG)) {
      if (!cfg.enabled) continue;
      const report = await this.syncFromTemplate(entity, gameId);
      if (report.total === 0 && report.inserted === 0) continue; // loadTemplate 已输出 warn
      Logger.info(
        `${LOG_PREFIX} ${entity} 同步完成: 新增 ${report.inserted}, 补缺更新 ${report.updated}, ` +
        `版本标记 ${report.stamped}, 一致 ${report.unchanged}, 跳过 ${report.skipped}, 模板总数 ${report.total}`
      );
    }
  }

  /**
   * 遍历已启用实体执行完整性校验，逐实体输出单条汇总日志
   * @param {string} [gameId]
   */
  async verifyAll(gameId) {
    for (const [entity, cfg] of Object.entries(ENTITY_CONFIG)) {
      if (!cfg.enabled) continue;
      const report = await this.verifyIntegrity(entity, gameId);
      Logger.info(
        `${LOG_PREFIX} ${entity} 校验: 扫描 ${report.scanned}, ERROR ${report.errorCount}, WARN ${report.warnCount}`
      );
      if (report.errorCount > 0) {
        Logger.error(`${LOG_PREFIX} ${entity} 完整性 ERROR 清单`, report.errorKeys);
      }
      if (report.warnCount > 0) {
        Logger.warn(`${LOG_PREFIX} ${entity} 完整性 WARN 清单`, report.warnKeys);
      }
    }
  }
}

module.exports = new WorldDataManager();
module.exports.ENTITY_CONFIG = ENTITY_CONFIG;
module.exports.isMissing = isMissing;
