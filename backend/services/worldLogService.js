/**
 * @file backend/services/worldLogService.js
 * @description 世界志写口（game 级轻量记档）—— TD-HUANGJI-V2-P2 决策点④案A（雷定音 2026-08-28）
 *
 * 哲学锚：编辑器易帜=世界模板事件（开发部改本体），不落任何玩家存档珠——chronicle-v2 saveId
 * required 三层锁死（模型 :47-52 / 服务层 :1269 / 写入层 :1337·71 清单 §4.2），哨兵变体语义破产
 * （附录A 两案对比）。归位口径（DESIGN 决策点④）：编辑器易帜→game 级世界志（本文件·WorldLog 集合），
 * 玩法易帜（W-D 起 leader_move 出境触发）→save 珠（territoryService.recordOwnershipChangeBeads 保留预留）。
 *
 * 纪律：
 *   - 唯一调用方=factions.js PUT /:id（:152 切口）；降级不阻塞主流程（同 _syncTerritory 惯例）。
 *   - per-PUT 每变化场景一条（B-3 粒度沿袭）；幂等天性：重复 PUT 同 territory → diff 空 → 零条。
 *   - 哨点 S42b（71 清单 §4.4）：与现 S42 同形（场景=名(ID) from=.. to=.. 触发=.. 受影响节点=..）。
 *   - 珠语义分离：不写 chronicleService（统一写入入口 §2.2 管「叙事珠」——世界志非珠，不占 save 珠）。
 *
 * @module services/worldLogService
 * @author 大荒九丘
 * @version 1.0.0
 */

const models = require('../models');
const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');

const LOG_PREFIX = '[WorldLogService]';

class WorldLogService {
  /**
   * 编辑器易帜 → game 级世界志落库（决策点④案A 写口）
   *
   * @param {Object} p
   * @param {string} p.gameId
   * @param {Array<{sceneId: string, from: {factionId, factionName}|null, to: {factionId, factionName}|null}>} p.changes - diffOwnershipChange 产物
   * @param {string} [p.source='editor'] - 来源标记（WC3 改形断言面）
   * @returns {Promise<{written: number, reason: string|undefined}>}
   */
  static async recordFactionChange({ gameId, changes, source = 'editor' }) {
    const result = { written: 0, reason: undefined };
    try {
      if (!gameId || !Array.isArray(changes) || !changes.length) { result.reason = 'no_changes'; return result; }

      // ── 场景名一次取齐（针用「名(ID)」格式——裸 ID 进针等于没打·S42 同形）──
      const sids = changes.map(c => c.sceneId);
      const nameOf = {};
      try {
        const scenes = await models.Scene.find({ gameId, $or: sids.map(sid => ({ $or: [{ sceneId: sid }, { _id: sid }] })) }).lean();
        for (const s of scenes) {
          const nm = s.sceneName || '';
          if (s.sceneId) nameOf[s.sceneId] = nm || s.sceneId;
          if (s._id) nameOf[String(s._id)] = nm || String(s._id);
        }
      } catch (_) { /* 场景名取齐失败降级——针退化为裸 sceneId，落库不受影响 */ }

      for (const c of changes) {
        const fromName = (c.from && c.from.factionName) || '';
        const toName = (c.to && c.to.factionName) || '';
        const sceneLabel = `${nameOf[c.sceneId] || c.sceneId}(${c.sceneId})`;
        try {
          const entry = await models.WorldLog.create({
            entryId: `wlog_${Date.now()}_${Math.floor(Math.random() * 100000)}`,
            gameId: String(gameId),
            sceneId: c.sceneId,
            from: c.from || null,
            to: c.to || null,
            trigger: 'territory_change',
            source,
            affected: changes.length
          });
          result.written += 1;
          // ── S42b 编辑器易帜针（71 清单 §4.4·与 S42 同形：sceneId/from/to/受影响节点数+entryId）──
          //    （M-3 诚实拆法沿袭：后端只记可真知的 diff 计数，前端动效实证归 Playwright 断言+TEST-GUIDE 人眼锚）
          try {
            probe('S42b-编辑器易帜-世界志', `场景=${sceneLabel} from=${fromName || '无主'} to=${toName || '无主'} 触发=territory_change 受影响节点=${changes.length} 来源=${source} entryId=${entry.entryId}`);
          } catch (_) { /* 埋点静默 */ }
        } catch (logErr) {
          Logger.error(`${LOG_PREFIX} 世界志写入失败（单条降级续写）: scene=${c.sceneId} @ game=${gameId} err=${logErr.message}`);
        }
      }
      return result;
    } catch (e) {
      Logger.error(`${LOG_PREFIX} 世界志落库失败（降级不阻塞）:`, e.message);
      result.reason = result.reason || 'error';
      return result;
    }
  }
}

module.exports = WorldLogService;
