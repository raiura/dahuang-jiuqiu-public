/**
 * @file backend/services/factionLeaderService.js
 * @description 势力首领校验服务 —— TD-FACTION-P0-3（MASTER-20260819-FACTION 总纲雷定音）
 *
 * 职责（单一入口铁律）：势力首领的设定/变更**只允许**走 ensureSingleLeader，
 * 路由/服务不得自行写 faction.leaderId（边界暗卫）。
 *
 * 雷定音（CW-20260819-FACTION-DESIGN §二）：
 *   - 势力本命卦 = 首领本命卦直取（congenital.hexagram，GW-024 兜底模式同源：
 *     固有属性从档案权威直取，不走素材聚合）
 *   - 新首领已是别势力首领 → 报错（不自动解除，防误操作静默吞并）
 *   - 首领变更 → dynamics 更新（lastShiftAt=游戏内时间，对齐 GW-015 定音）
 *
 * @module services/factionLeaderService
 * @author 大荒九丘
 * @version 1.0.0
 */

const models = require('../models');
const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');

class FactionLeaderService {
  /**
   * 取角色本命卦名（固有属性直取——GW-024 congenital 兜底模式；TD-FACTION-P3-1 补 yaoProfile 兜底链）
   * 链：congenital.hexagram.name → core.congenital.hexagram.name → yaoProfile.hexagram.name / yaoProfile.hexagramName → ''
   * @param {Object} characterDoc 角色文档
   * @returns {string} 卦名（无则空串）
   */
  static _leaderHexagramName(characterDoc) {
    return characterDoc?.congenital?.hexagram?.name
      || characterDoc?.core?.congenital?.hexagram?.name
      || characterDoc?.yaoProfile?.hexagram?.name
      || characterDoc?.yaoProfile?.hexagramName
      || '';
  }

  /**
   * 首领唯一性校验 + 首领设定/变更（单一入口）
   * @param {string} factionId 势力 _id
   * @param {string|null} newLeaderId 新首领角色 _id（null = 解除首领位）
   * @param {Object} [opts]
   * @param {Date} [opts.gameTime] 游戏内时间（lastShiftAt 用，缺省回退真实时间）
   * @returns {Promise<{ok:boolean, faction?:Object, error?:string}>}
   */
  static async ensureSingleLeader(factionId, newLeaderId, opts = {}) {
    const faction = await models.Faction.findById(factionId);
    if (!faction) return { ok: false, error: 'faction_not_found' };

    // 解除首领位（null）
    if (newLeaderId == null) {
      const oldLeaderId = faction.leaderId;
      faction.leaderId = null;
      faction.hexagram = '';
      // TD-FACTION-P3-1：解除也记 dynamics（shiftReason='leader_removed'）
      faction.dynamics = {
        trend: faction.dynamics?.trend || 'stable',
        lastShiftAt: new Date(),
        shiftReason: 'leader_removed',
        gameTime: opts.gameTime || faction.dynamics?.gameTime || null
      };
      if (oldLeaderId) {
        // ★TD-20261014-PLAYRENOWN：旧首领可能是玩家 UC（两表分流降级）
        const r1 = await models.Character.updateOne(
          { _id: oldLeaderId, factionRole: 'leader' },
          { $set: { factionRole: 'member' } }
        );
        if (!(r1 && r1.matchedCount)) {
          await models.UserCharacter.updateOne(
            { _id: oldLeaderId, factionRole: 'leader' },
            { $set: { factionRole: 'member' } }
          );
        }
      }
      await faction.save();
      Logger.info(`[FactionLeader] 势力 ${faction.name} 首领位解除`);
      probe('势力-首领解除', `势力=${faction.name} 旧首领=${oldLeaderId || '无'} hexagram清空 shiftReason=leader_removed`);
      return { ok: true, faction };
    }

    // 1. 新首领存在（★TD-20261014-PLAYRENOWN：两表分流——玩家自定义角色（UserCharacter·`mem_*`）
    //   也可接任首领（雷定音 N-4 S-1「玩家接任首领」）；`mem_*` 在 usercharacters 集合，旧版只查
    //   characters 恒 not_found ⇒ 玩家永远当不上首领。分流只在模型层发生，下游 congenital/factionRole
    //   字段两模型同形（userCharacter.js:104-106/176）。
    const newLeader = (await models.Character.findById(newLeaderId).lean())
      || (await models.UserCharacter.findById(newLeaderId).lean());
    if (!newLeader) return { ok: false, error: 'leader_character_not_found' };
    // ★leaderKind 供路由层触发 N-4 自动闻名规则（玩家接任才触发·NPC 不触发）
    const leaderKind = newLeader.userId ? 'playerCharacter' : 'character';

    // 2. 新首领不得是其他势力的首领（报错，不自动解除——雷定音）
    const other = await models.Faction.findOne({ leaderId: newLeaderId, _id: { $ne: faction._id } }).lean();
    if (other) {
      return { ok: false, error: `leader_conflict: 该角色已是势力「${other.name}」的首领` };
    }

    // 2.5 同首领重复提交 → 幂等跳过（雷实测抓获：lastShiftAt/shiftReason 只在真变化时动，契约守护）
    if (String(faction.leaderId) === String(newLeaderId)) {
      return { ok: true, faction, unchanged: true };
    }

    // 3. 旧首领降级（leader → member·★TD-20261014-PLAYRENOWN：两表分流）
    const oldLeaderId = faction.leaderId;
    if (oldLeaderId && String(oldLeaderId) !== String(newLeaderId)) {
      const r2 = await models.Character.updateOne(
        { _id: oldLeaderId, factionRole: 'leader' },
        { $set: { factionRole: 'member' } }
      );
      if (!(r2 && r2.matchedCount)) {
        await models.UserCharacter.updateOne(
          { _id: oldLeaderId, factionRole: 'leader' },
          { $set: { factionRole: 'member' } }
        );
      }
    }

    // 4. 写入首领位 + 5. 卦象重算（首领本命卦直取）+ 6. dynamics 更新
    faction.leaderId = newLeaderId;
    faction.hexagram = this._leaderHexagramName(newLeader);
    faction.dynamics = {
      trend: faction.dynamics?.trend || 'stable',   // 引擎批次推演，本批保持
      lastShiftAt: opts.gameTime instanceof Date ? opts.gameTime : new Date(),
      shiftReason: 'leader_change',
      gameTime: (opts.gameTime && !(opts.gameTime instanceof Date)) ? opts.gameTime : null   // TD-FACTION-P3：游戏内时间快照（GW-015；Date 传入不算游戏时间）
    };
    // 首领必为成员（memberIds 双向同步）
    if (!faction.memberIds.some(id => String(id) === String(newLeaderId))) {
      faction.memberIds.push(newLeaderId);
    }
    await faction.save();

    // 新首领角色侧同步（factionId 归属 + factionRole='leader'·★TD-20261014-PLAYRENOWN：按 leaderKind 写对集合）
    if (leaderKind === 'playerCharacter') {
      await models.UserCharacter.updateOne(
        { _id: newLeaderId },
        { $set: { factionId: String(faction._id), factionRole: 'leader' } }
      );
    } else {
      await models.Character.updateOne(
        { _id: newLeaderId },
        { $set: { factionId: String(faction._id), factionRole: 'leader' } }
      );
    }

    Logger.info(`[FactionLeader] 势力 ${faction.name} 首领变更: ${oldLeaderId || '无'} → ${newLeaderId}（hexagram=${faction.hexagram || '待定'}·kind=${leaderKind}）`);
    probe('势力-卦象重算', `势力=${faction.name} 首领=${oldLeaderId || '无'}→${newLeaderId} hexagram=${faction.hexagram || '待定'} shiftReason=leader_change gameTime=${JSON.stringify(faction.dynamics.gameTime || null)}`);
    // ★TD-20261014-PLAYRENOWN：回传 leaderKind/leaderDoc（路由层触发 N-4 自动闻名规则用·加性不形变）
    return { ok: true, faction, leaderKind, leaderDoc: newLeader };
  }

  /**
   * TD-FACTION-P2-3：角色势力归属双向同步（编辑器/批量保存通路）
   * 入势力 → memberIds addToSet + factionRole='member'；离势力 → pull + factionRole='rogue'
   * 首领离开防御（边界暗卫）：首领位只能经 ensureSingleLeader 交接，编辑通路带首领跳槽 → 拒绝
   * @param {string} characterId
   * @param {string|null} prevFactionId 变更前 factionId
   * @param {string|null} newFactionId 变更后 factionId（null=散修）
   * @returns {Promise<{changed:boolean, error?:string}>}
   */
  static async syncFactionMembership(characterId, prevFactionId, newFactionId) {
    const prev = prevFactionId ? String(prevFactionId) : null;
    const next = newFactionId ? String(newFactionId) : null;
    // TD-FACTION-P2-3 修复（2026-09-09·雷抓获·角色进势力但 memberIds 漂移·轩辕承案）：
    // prev===next 不再直接短路——仍做幂等 addToSet 自愈（成员可能从创建/历史路径漏进 memberIds），
    // 仅当实际补进才回报 changed:true；首领位仍由 ensureSingleLeader 管。
    if (prev === next) {
      if (next) {
        const nextF = await models.Faction.findById(next).lean();
        if (!nextF) return { changed: false, error: 'faction_not_found' };
        // 幂等自愈：角色已被标记进该势力但 memberIds 缺失 → 补进（$addToSet 幂等·防首领位误读）
        const upd = await models.Faction.updateOne({ _id: next, memberIds: { $ne: characterId } }, { $addToSet: { memberIds: characterId } });
        if (upd.modifiedCount > 0) {
          probe('势力-成员同步', `角色=${characterId} 自愈补进成员 ${prev || '散修'} changed=true`);
          return { changed: true };
        }
      }
      return { changed: false };
    }

    if (prev) {
      const prevF = await models.Faction.findById(prev).lean();
      if (prevF && String(prevF.leaderId) === String(characterId)) {
        return { changed: false, error: `leader_cannot_move: 该角色是势力「${prevF.name}」的首领，请先在势力面板交接首领位` };
      }
      await models.Faction.updateOne({ _id: prev }, { $pull: { memberIds: characterId } });
    }
    if (next) {
      const nextF = await models.Faction.findById(next).lean();
      if (!nextF) return { changed: false, error: 'faction_not_found' };
      await models.Faction.updateOne({ _id: next }, { $addToSet: { memberIds: characterId } });
    }
    // 角色侧 factionRole 同步（不动首领位——首领变更只走 ensureSingleLeader）
    const ch = await models.Character.findById(characterId).select('factionRole').lean();
    if (ch && ch.factionRole !== 'leader') {
      await models.Character.updateOne({ _id: characterId }, { $set: { factionRole: next ? 'member' : 'rogue' } });
    }
    Logger.info(`[FactionLeader] 成员同步: ${characterId} ${prev || '散修'} → ${next || '散修'}`);
    probe('势力-成员同步', `角色=${characterId} ${prev || '散修'}→${next || '散修'} changed=true`);
    // ★TD-INTELSPREAD-F4（名册档内联动·雷 2026-11-23 批准）：成员变化自动沉淀名册行——
    //   「两面分工」活性面：memberIds（当前态·写）的每次变化，自动留一道档案痕迹（名册成时间线）。
    //   ★副作用异步不阻塞：名册写失败只留针，不影响成员同步的返回值（成员变化已经发生）。
    //   ★saveId=模板正源（名册的"书的面"·成员变化是书籍设定（gameId 级·跨档共享）——
    //     与 TD-20261014-PLAYRENOWN 勘误同族：作者面改成员 ≠ 档内事件，故记模板档不记某个具体档；
    //     档内世界事件驱动的名册写入（剧情拜宗）是更后一层，届时换 saveId 即可（写口已参数化）。
    try {
      await FactionLeaderService._rosterRecordMembership({ characterId, prev, next });
    } catch (rosterErr) {
      try { probe('名册-联动', `角色=${characterId} 记名册失败（不阻塞·已留针）因=${String(rosterErr.message).slice(0, 60)}`); } catch (_) { /* 静默 */ }
    }
    return { changed: true };
  }

  /**
   * ★TD-INTELSPREAD-F4 · 名册档内联动（成员变化 → 名册行·副作用·fail-open）
   *   prev=null→next=X：join X；prev=X→next=null：leave X；prev=X→next=Y：leave X + join Y（转投）。
   *   ★TD-20261222-ROSTER-LEADER-TIME：时空取**主干历 startTime**（书级模板正源锚，经
   *   rosterFacts.resolveRosterTime 单口）。旧路查不存在的 UserSave('__template__') 并回退
   *   {1,1,1}，会让所有成员联动落“大荒历1年1月1日 / 进行中”。无历法起点时跳过并留针，不造年。
   * @param {Object} p - { characterId:String, prev:String|null, next:String|null }
   */
  static async _rosterRecordMembership({ characterId, prev, next }) {
    if (prev === next) return;
    const rosterFacts = require('./rosterFactsService');
    const models = require('../models');
    const jobs = [];
    if (prev) {
      jobs.push(async () => {
        const f = await models.Faction.findById(prev).select('gameId').lean();
        if (!f) return;
        const timeRes = await rosterFacts.resolveRosterTime({ gameId: f.gameId });
        if (!timeRes.ok) return { ok: false, reason: timeRes.reason };
        return rosterFacts.recordRosterEntry({
          gameId: f.gameId, factionId: String(prev), personId: String(characterId),
          kind: 'leave', spacetime: timeRes.spacetime, saveId: '__template__'
        });
      });
    }
    if (next) {
      jobs.push(async () => {
        const f = await models.Faction.findById(next).select('gameId').lean();
        if (!f) return;
        const timeRes = await rosterFacts.resolveRosterTime({ gameId: f.gameId });
        if (!timeRes.ok) return { ok: false, reason: timeRes.reason };
        return rosterFacts.recordRosterEntry({
          gameId: f.gameId, factionId: String(next), personId: String(characterId),
          kind: 'join', spacetime: timeRes.spacetime, saveId: '__template__'
        });
      });
    }
    const results = await Promise.allSettled(jobs.map(j => j()));
    const okCount = results.filter(r => r.status === 'fulfilled' && r.value && r.value.ok).length;
    try {
      probe('名册-联动', `角色=${characterId} ${prev || '散修'}→${next || '散修'} 记名册=${okCount}/${jobs.length} 档=__template__`);
    } catch (_) { /* 静默 */ }
  }

  /**
   * 角色统一势力读取入口（P0-4 契约）：
   * factionId 实体优先 → worldConnection.faction 字符串回退 → 散修
   * @param {Object} characterDoc 角色文档（lean 或 mongoose doc）
   * @returns {Promise<{mode:'entity'|'legacy'|'rogue', factionId?:string, name:string}>}
   */
  static async getCharacterFaction(characterDoc) {
    if (!characterDoc) return { mode: 'rogue', name: '散修' };
    const fid = characterDoc.factionId;
    if (fid) {
      const f = await models.Faction.findById(fid).lean();
      if (f) return { mode: 'entity', factionId: String(f._id), name: f.name };
    }
    const legacy = characterDoc.core?.worldConnection?.faction;
    if (legacy && legacy !== '无' && legacy !== '散修') {
      return { mode: 'legacy', name: legacy };
    }
    return { mode: 'rogue', name: '散修' };
  }
}

module.exports = FactionLeaderService;
