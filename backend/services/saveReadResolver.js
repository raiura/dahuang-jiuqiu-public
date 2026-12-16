/**
 * @file backend/services/saveReadResolver.js
 * @description 存档读口裁决服务（单读口 resolver）—— TD-HUANGJI-V2-P1-20260828（DESIGN-20260828-HUANGJI-V2·雷定音）
 *
 * 哲学锚：水地比·水行地上——万读归一口，如水行地上各有其道。resolver 是「读哪本书」的裁决者，
 * 不是改书的人：P1 只立裁决席，书页一字不动（离昭清单 §八 落笔）。
 *
 * 读序（施工令 R1）：存档快照（P1 恒空 → 恒 fallback，行为零变的结构性保证）→ fallback 模板。
 * 上帝眼模式（设计稿 :31）：观测台/月势聚合等剧本师全局视角直读模板、不属任何档——
 * P1 该开关只服务「显式标记」，不改变任何现役行为。
 *
 * 硬约束（离昭清单 R1-2/M3 定案 B′）：
 *   - 本文件禁 require('./territoryService')（防循环依赖 + 防读口挂靠写口）；fallback 读自持，
 *     内芯为 territoryService 原 `Scene.findOne` 投影读（原 :130-131·现居 `readTemplateOwnership`）逐字节迁移（含投影与 factionId 非空判定）。
 *   - 分步降级（R1-3/R5-4·M4）：快照步独立 try/catch+存在性守卫——models.UserSave 缺失
 *     （builder jest.mock 场景）/查询失败 → 静默降级走 fallback；
 *     fallback 步拒绝语义（总指挥裁决·62-地道施工 §五.2 定音）：原 territoryService `Scene.findOne` 投影读（原 :130-131·现居 `readTemplateOwnership`）
 *     炸时抛出语义照旧，不吞不返 null——消费方既有降级承接（builder `aggregateSceneDialogueSegments` 疆域 try/catch（原 :73-78）catch→territoryLine=''）。
 *   - 坑册坑1（投影子字段）：只判投影内/读出对象内子字段（fallback 判 factionOwnershipCache.factionId，
 *     快照步判 worldSnapshot.scenes.*.factionOwnershipCache.factionId——同守）。
 *
 * 分层（后端规范 §2.1）：Resolver 横切辅助层——无状态、纯读，被多个 Service 调用；
 * Route 层不得直接调用（消费方全是 Service 内芯）。同构先例：sceneNameResolver.js。
 *
 * @module services/saveReadResolver
 * @author 大荒九丘
 * @version 1.0.0
 */

const models = require('../models');
const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger'); // S43 读面针（HJVP2·观外实测统一埋点）

const LOG_PREFIX = '[SaveReadResolver]';

class SaveReadResolver {
  /**
   * 归属读法（第一式）：读序 = 存档快照 → fallback 模板。
   *
   * @param {string} gameId
   * @param {string} sceneId
   * @param {string} [saveId] - 可缺省；缺省（含内芯委托现役签名 getSceneOwnership(gameId, sceneId)）
   *   跳过快照步，恒走模板 fallback——P1 行为零变的机制保证（离昭清单 R1-3）。
   * @returns {Promise<{factionId, factionName, syncedAt}|null>}
   */
  static async getOwnership(gameId, sceneId, saveId) {
    // ── 步1 · 存档快照（P1 恒空：worldSnapshot 只立字段无写者，save.data.worldSnapshot 恒 undefined）──
    if (saveId) {
      try {
        // M4 守卫：models.UserSave 缺失（builder jest.mock 只定义 ChronicleV2+Scene）→ 静默跳过快照步
        if (models.UserSave) {
          const save = await models.UserSave.findById(saveId).lean();
          if (save && save.data && save.data.worldSnapshot) {
            const cache = this._snapshotOwnership(save.data.worldSnapshot, sceneId);
            if (cache) {
              // S43-快照命中（PLAN :24 读面针·P2 起可证分流：快照优先读量在此打点；
              //   上帝眼 readTemplateOwnership 直读不入此针——不属任何档，71 清单 §5.2 边界存照）
              try { probe('S43-快照命中', `game=${gameId} scene=${sceneId} save=${saveId}`); } catch (_) { /* 埋点静默 */ }
              return cache; // 快照有 → 快照优先（P2 起生效）
            }
          }
          // 快照无该场景 / worldSnapshot 缺失 → 落入 fallback（决策点③：旧档永久保留 fallback）
        }
      } catch (e) {
        // 快照步失败 → 静默降级走 fallback（分步降级硬约束·R1-3）
        Logger.warn(`${LOG_PREFIX} 快照步读取失败，静默降级模板 fallback: saveId=${saveId} err=${e.message}`);
      }
    }

    // ── 步2 · 模板 fallback（上帝眼同义读）──
    // S43 分流对账（71 清单 §5.2）：fallback 侧=Logger.debug（旧档常态高频，probe 落盘会刷爆
    // guanwai-probes.log——builder `aggregateSceneDialogueSegments` 归属行拼装（原 :75）每次对话都走此路）；TEST-GUIDE 用 grep 双 pattern 对账。
    Logger.debug(`${LOG_PREFIX} fallback 分流: game=${gameId} scene=${sceneId} save=${saveId || '缺省'}`);
    return this.readTemplateOwnership(gameId, sceneId);
  }

  /**
   * 上帝眼模式开关：直读世界模板，不查任何存档快照。
   *
   * 设计稿 :31「上帝眼模式开关（观测台/月势聚合读模板——剧本师全局视角不属任何档）」。
   * P1 现役行为零改动——观测台/月势聚合的现役读点仅做注释级标记（施工令 R3），
   * P2 起显式切换到本方法。
   *
   * 内芯 = territoryService 原 `Scene.findOne` 投影读（原 :130-131·现居 `readTemplateOwnership`）逐字节迁移（离昭清单 R1-2 B′ 定案）。
   *
   * @param {string} gameId
   * @param {string} sceneId
   * @returns {Promise<{factionId, factionName, syncedAt}|null>} 未命中返回 null；模板读炸时拒绝
   *   （不吞不返 null·总指挥裁决拒绝语义，消费方既有降级承接）
   */
  static async readTemplateOwnership(gameId, sceneId) {
    // 总指挥裁决（62-地道施工 §五.2 定音·63-小天道落地）：fallback 步拒绝语义——
    // 原 territoryService `Scene.findOne` 投影读（原 :130-131·现居 `readTemplateOwnership`）炸时抛出语义照旧（消费方既有降级承接：builder `aggregateSceneDialogueSegments` 疆域 try/catch（原 :73-78）
    // 独立 try/catch 吞炸→territoryLine=''）；catch/守卫只保留快照步（M4·P1 恒空）。
    const s = await models.Scene.findOne({ gameId, $or: [{ sceneId }, { _id: sceneId }] }, { factionOwnershipCache: 1 }).lean();
    return (s && s.factionOwnershipCache && s.factionOwnershipCache.factionId) ? s.factionOwnershipCache : null;
  }

  /**
   * 场景读法（第二式）薄实现：模板直读场景设定文档。
   *
   * 离昭清单 R1-5：P1 只落方法签名+模板直读薄实现（Scene.findOne({ gameId, sceneId }) 原样语义），
   * 零消费方切换——现役场景设定读口已普查登记（清单附录三/四），P2 接入（快照恒空期提前切换=零收益+高爆炸半径）。
   *
   * @param {string} gameId
   * @param {string} sceneId
   * @returns {Promise<Object|null>} Scene lean 文档；未命中/读炸返回 null
   */
  static async getScene(gameId, sceneId) {
    try {
      return await models.Scene.findOne({ gameId, sceneId }).lean();
    } catch (e) {
      Logger.warn(`${LOG_PREFIX} 场景读法失败（返回 null）: game=${gameId} scene=${sceneId} err=${e.message}`);
      return null;
    }
  }

  /**
   * 快照内归属取值（P1 死分支·P2 起生效）。
   *
   * 快照形状契约（P2 manifest 预定·DESIGN 决策点①先窄后宽）：
   *   data.worldSnapshot.scenes = { [sceneId]: { _id, sceneId, factionOwnershipCache, ...场景快照 } }
   * 键命中语义与 fallback $or [{ sceneId }, { _id }] 对齐：键直查未中时按 _id 字段扫描一次。
   * 坑册坑1 同守：只判读出对象内 factionOwnershipCache.factionId 子字段非空，不做子字段投影聚合。
   *
   * @param {Object} worldSnapshot - save.data.worldSnapshot（Mixed）
   * @param {string} sceneId
   * @returns {{factionId, factionName, syncedAt}|null}
   * @private
   */
  static _snapshotOwnership(worldSnapshot, sceneId) {
    const scenes = (worldSnapshot && worldSnapshot.scenes) || {};
    let entry = null;
    if (Object.prototype.hasOwnProperty.call(scenes, sceneId)) entry = scenes[sceneId];
    if (!entry) {
      for (const k of Object.keys(scenes)) {
        const e = scenes[k];
        if (e && e._id !== undefined && String(e._id) === String(sceneId)) { entry = e; break; }
      }
    }
    const cache = entry && entry.factionOwnershipCache;
    return (cache && cache.factionId) ? cache : null;
  }
}

module.exports = SaveReadResolver;
