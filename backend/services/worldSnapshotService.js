/**
 * @file backend/services/worldSnapshotService.js
 * @description 开档世界快照构建服务 —— TD-HUANGJI-V2-P2（DESIGN-20260828-HUANGJI-V2 决策点①②）
 *
 * 哲学锚：坤为地·厚德载物——开档一瞬将当前世界模板整体封入档内，此后写口唯一=玩法；
 * 编辑器（开发部）改本体重建世界不碰它（DLC 形状共同词汇表）。
 *
 * 职责红线（71 清单 §九.2）：只服务开档流程的快照「构建」；快照写者唯一=开档流程（userSaves POST /），
 * 本文件不落 saveReadResolver（resolver :5-6/:13 自述「裁决者不是改书的人」+禁挂写口硬约束）。
 * 读侧消费形状由 saveReadResolver._snapshotOwnership 承接（scenes 键直查+_id 扫描对齐）。
 *
 * 快照形状（P1 测试+resolver 双向锁死·71 清单 §2.1 裁定非开放题）：
 *   data.worldSnapshot.scenes   = { [sceneId]: { _id, sceneId, factionOwnershipCache, ...场景快照 } }
 *     —— Map keyed by sceneId，条目保留 _id+sceneId 双字段（异键命中语义对齐 fallback $or [{sceneId},{_id}]）；
 *        Scene 原样全拷（2.3：设计稿 :39 存储估算 65 场景×~KB/档安全，P2 最简=原样全拷，保留 factionOwnershipCache）。
 *   data.worldSnapshot.factions = { [String(_id)]: { _id, name, territory, headquarters, factionType } }
 *     —— 同构 Map keyed by String(_id)（2.2 键归一惯例=D1 契约「缓存 factionId 统一 String 化」）；
 *        manifest 先窄后宽（决策点①）：name/territory(root+nodes)/headquarters/factionType 必入，
 *        memberIds/dynamics 等内务不入（归属/疆域消费面用不到，KB 纪律）。
 *
 * 版本凝固语义（2.3）：拷贝即封档——syncedAt 等派生字段随拷贝冻结（模板侧 syncedAt 唯一写者
 * syncTerritoryCache 只写 models.Scene，不触快照）；拓扑类派生大字段剥离属后续批（存照不施工）。
 *
 * @module services/worldSnapshotService
 * @author 大荒九丘
 * @version 1.0.0
 */

const models = require('../models');

class WorldSnapshotService {
  /**
   * 构建当前世界快照（决策点① manifest：Scene 全量 + Faction(territory)）
   *
   * 失败语义=写侧 fail-loud：本方法不吞异常——构建失败由开档流程承接为开档失败 500
   * （71 清单 §1.2 离昭裁定：新档生而无快照=读侧恒 fallback=随模板漂移，正打穿决策点③隔离语义；
   *   读侧分步降级纪律（saveReadResolver :58-61）不适用于写侧）。
   *
   * @param {string} gameId
   * @returns {Promise<{scenes: Object, factions: Object}>} worldSnapshot（0 场景/0 势力空 game → 双空对象，版本仍在档）
   */
  static async buildSnapshot(gameId) {
    const snapshot = { scenes: {}, factions: {} };
    if (!gameId) return snapshot; // 守卫一行防御（71 清单 §1.1：POST 建档 validator 必有 gameId，此处仅防御）

    const [scenes, factions] = await Promise.all([
      models.Scene.find({ gameId }).lean(),
      models.Faction.find({ gameId }).lean()
    ]);

    // scenes：Map keyed by sceneId（P1 锁形）——条目=原样全拷（含 _id+sceneId 双字段+factionOwnershipCache）
    for (const s of scenes) {
      const key = String(s.sceneId || s._id);
      snapshot.scenes[key] = Object.assign({}, s);
    }

    // factions：同构 Map keyed by String(_id)——manifest 先窄后宽（决策点①·2.2 KB 纪律）
    for (const f of factions) {
      snapshot.factions[String(f._id)] = {
        _id: String(f._id),
        name: f.name,
        territory: f.territory || { nodes: [], root: '' },
        headquarters: f.headquarters || '',
        factionType: f.factionType || ''
      };
    }
    return snapshot;
  }
}

module.exports = WorldSnapshotService;
