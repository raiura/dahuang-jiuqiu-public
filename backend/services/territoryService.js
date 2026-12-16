/**
 * @file backend/services/territoryService.js
 * @description 疆域缓存物化服务 + W-D 玩法易帜统一触发入口/快照列级写回 —— TD-TERRITORY-WA-20260827
 *   （DEEPDIVE-TERRITORY 讨论稿 Q1 雷定音双轨）+ TD-HUANGJI-V2-WD-20260830 接口预留批（DESIGN-20260830-WD）
 *
 * 哲学锚：山水蒙·山下出泉——authority 在山（Faction.territory.nodes），泉水（Scene 缓存）随道而下、涸了可复涌。
 * 双轨纪律（边界暗卫）：authority 只在 Faction 侧写；Scene.factionOwnershipCache 永为派生缓存可重建——
 * 防「两处都能改归属」的多头治理。
 * 先例同构：factionOwnershipCache 之于 territory.nodes ≡ parentPath/depth 之于 parentRef。
 *
 * 消费暗卫注记：本服务只物化（写缓存），不承担任何查询语义；查询面归 W-C 消费批（观测台染色/编辑器）。
 *
 * W-D 职责扩注（TD-HUANGJI-V2-WD·离昭修正⑦）：玩法易帜统一触发入口 fireTerritoryChange + 快照列级
 * 写回 writeSnapshotOwnership 落本文件（D5 案A 单写口纪律·论证三链）——写读身份零触碰：
 * 开档全量写者 = worldSnapshotService.buildSnapshot 不动；resolver 恒纯读禁挂写不动（saveReadResolver.js `禁 require('./territoryService')` 硬约束（原 :13））；
 * 编辑器链（factions.js PUT / WorldLogService.recordFactionChange）不动·两域分立（models/worldLog.js 分流铁律（原 :7-8））。
 *
 * @module services/territoryService
 * @author 大荒九丘
 * @version 1.0.0
 */

const mongoose = require('mongoose');
const models = require('../models');
const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
const SaveReadResolver = require('./saveReadResolver'); // HJVP1-R3-1（DESIGN-20260828-HUANGJI-V2）：归属读口收敛单口 resolver（单向依赖·resolver 禁反向 require 本文件）

class TerritoryService {
  /**
   * 单入口幂等全量物化：Faction.territory.nodes(+root) → Scene.factionOwnershipCache
   *
   * 算法（现状规模 势力×场景 极小，全量重建最简且天然幂等；增量优化留 W-C 按需）：
   *   1. root 空自动对位 headquarters（总坛 sceneId 天然对位·一次性规范化写回 authority 侧）
   *   2. authority→归属映射：root + nodes(kind='scene'；'region' 层级树预留不物化)；冲突首认（两遍序·每遍按势力名序确定性，warn 记录）
   *   3. Scene bulkWrite：有属 $set 缓存 / 无属 $set null（悬挂缓存清理）
   *   4. 悬挂节点双向清理：nodes/root 指向已不存在场景 → $pull / 置空（删场景后自愈，满足验收「双向清理无悬挂」）
   *   5. 废弃场景（deprecated）不剪不隐——废弃不删除铁律，缓存保留展示层自隐
   *   6. 哨点 [疆域-缓存同步]
   *
   * @param {string} gameId
   * @returns {Promise<{scenes:number, owned:number, prunedNodes:number, prunedRoots:number, alignedRoots:number, conflicts:string[]}>} 同步统计（失败降级返回零值统计，不阻塞主流程）
   */
  static async syncTerritoryCache(gameId) {
    const stats = { scenes: 0, owned: 0, prunedNodes: 0, prunedRoots: 0, alignedRoots: 0, conflicts: [] };
    try {
      if (!gameId) return stats;

      // ── 1. authority 侧读取 + root 自动对位 ──
      const factions = (await models.Faction.find({ gameId }).lean()).sort((a, b) => String(a.name).localeCompare(String(b.name)));
      for (const f of factions) {
        const root = f.territory && f.territory.root;
        if (!root && f.headquarters) {
          await models.Faction.updateOne({ _id: f._id }, { $set: { 'territory.root': f.headquarters } });
          f.territory = f.territory || {};
          f.territory.root = f.headquarters;
          stats.alignedRoots += 1;
        }
      }

      // ── 2. authority→归属映射（两遍序：root 先、nodes 后；每遍按势力名序首到先得；冲突首认） ──
      // 契约暗卫 D1 归一（TD-TERRITORY-WA 实录）：缓存 factionId 统一 String 化——
      // 与 Character.factionId（String 惯例·factionLeaderService.js `factionId: String(faction._id)` 桥接先例（原 :116））同载体，W-C 消费批免严格相等失配坑
      // HJVP2.1 X2（W-C-1.5 雷定音 (c) 案）：映射扩 factionColor 一列（值取 Faction.color）——
      // 单写口物化进 factionOwnershipCache，前端染色/图例从已载场景 cache 取色·零新请求（C4-1 口径不动）
      // WA9 收编（雷 08-30 三闸定音·102 离昭清单）：内联映射换芯共享 helper 单实现——
      // 传 `syncTerritoryCache` 对位后的同一 factions 数组引用（原 :45-53·helper 内部 slice 排序不 mutate 原数组），
      // onConflict 收集器还原 stats.conflicts（label `${sceneId}(${kind}/${factionName})` 与旧内联
      // root/node 两路逐字节同形；分歧场景产出 idN→idR 行为变化随令生效·实录存照 103 号文档）
      const ownership = TerritoryService.buildOwnershipMap(factions, (sceneId, kind, factionName) => {
        stats.conflicts.push(`${sceneId}(${kind}/${factionName})`);
      });
      if (stats.conflicts.length) {
        Logger.warn(`[TerritoryService] 归属冲突首认（先到先得·按名序）: ${stats.conflicts.join('、')} @ game=${gameId}`);
      }

      // ── 3. Scene 侧读取 + 悬挂节点双向清理 ──
      const scenes = await models.Scene.find({ gameId }, { _id: 1, sceneId: 1 }).lean();
      stats.scenes = scenes.length;
      const sceneKeys = new Set();
      for (const s of scenes) {
        if (s._id) sceneKeys.add(String(s._id));
        if (s.sceneId) sceneKeys.add(String(s.sceneId));
      }
      for (const f of factions) {
        const nodes = (f.territory && f.territory.nodes) || [];
        const dangling = nodes.filter(n => n && n.sceneId && !sceneKeys.has(String(n.sceneId))).map(n => n.sceneId);
        const root = (f.territory && f.territory.root) || '';
        const upd = {};
        if (dangling.length) {
          upd.$pull = { 'territory.nodes': { sceneId: { $in: dangling } } };
          stats.prunedNodes += dangling.length;
        }
        if (root && !sceneKeys.has(String(root))) {
          upd.$set = Object.assign(upd.$set || {}, { 'territory.root': '' });
          stats.prunedRoots += 1;
        }
        if (Object.keys(upd).length) await models.Faction.updateOne({ _id: f._id }, upd);
      }

      // ── 4. Scene 侧幂等物化（bulkWrite 全量） ──
      const now = new Date();
      const ops = scenes.map(s => {
        const key = ownership.has(String(s.sceneId)) ? String(s.sceneId) : (ownership.has(String(s._id)) ? String(s._id) : null);
        const own = key ? ownership.get(key) : null;
        return {
          updateOne: {
            filter: { _id: s._id },
            update: { $set: { factionOwnershipCache: own ? { factionId: own.factionId, factionName: own.factionName, factionColor: own.factionColor || '', syncedAt: now } : null } }
          }
        };
      });
      if (ops.length) await models.Scene.bulkWrite(ops);
      stats.owned = ops.filter(o => o.updateOne.update.$set.factionOwnershipCache).length;

      probe('疆域-缓存同步', `game=${gameId} 场景=${stats.scenes} 挂靠=${stats.owned} 对位根=${stats.alignedRoots} 剪悬挂节点=${stats.prunedNodes} 剪悬挂根=${stats.prunedRoots} 冲突=${stats.conflicts.length}`);
      return stats;
    } catch (e) {
      Logger.error('[TerritoryService] 缓存同步失败（降级不阻塞）:', e.message);
      try { probe('疆域-缓存同步-失败', `game=${gameId || '?'} err=${e.message}`); } catch (_) { /* 埋点静默 */ }
      return stats;
    }
  }

  /**
   * 读侧便捷口：查场景归属（缓存直读，未物化时返回 null——调用方自判是否触发同步）
   * @param {string} gameId
   * @param {string} sceneId
   * @param {string} [saveId] - 可缺省（HJVP2·71 清单 §5.3 接线位）：传入时 resolver 快照步生效
   *   （P2 起真有内容）；缺省保持 (gameId, sceneId) 现役签名 → 恒模板 fallback，旧档语义零变（红线）。
   * @returns {Promise<{factionId, factionName, syncedAt}|null>}
   */
  static async getSceneOwnership(gameId, sceneId, saveId) {
    // HJVP1-R3-1（离昭清单 R1-2/M3 定案 B′）：内芯改走 SaveReadResolver.getOwnership——
    // 本签名 (gameId, sceneId) 保持不变、无 saveId 参 → 快照步恒跳过 → 恒模板 fallback（P1 行为零变）；
    // Scene.findOne 投影读（原 :130-131 · 该行已不存在·2026-09-21 P2 批核按最近语义锚定 `readTemplateOwnership`）已逐字节迁入 saveReadResolver.readTemplateOwnership 作 fallback。
    // HJVP2（71 清单 §5.3）：可选第三参 saveId 透传——`sceneDialogueContextBuilder` 玩法链读面第一口（归属行·原 :75）自此真走快照。
    return SaveReadResolver.getOwnership(gameId, sceneId, saveId);
  }

  /**
   * WC3 E2-11 共享 helper（TD-TERRITORY-WC3）：authority 侧归属映射——首认规则单点，防「多处独立生成同一个值」。
   * 规则：root 先 nodes 后（两遍序）、势力名 localeCompare 序、同景冲突首到先得（factionId 统一 String 化
   * 归一·契约暗卫 D1）。本 helper 内部自行排序，调用方传任意顺序的 lean Faction 数组均可得到确定性映射。
   *
   * 【WA9 收编存照（雷 08-30 三闸定音·102 离昭清单 §1.5/§10）】syncTerritoryCache 内联映射已换芯本 helper
   * （单实现·单写口身份仍归物化器），两遍序收编为唯一真相——「名序前者持 node、名序后者持 root」分歧场景
   * 产出 idN→idR 行为变化随令生效（PUT diff 链 WorldLog 易帜条漏记活盲斑同刀修复·实录存照 103 号文档）。
   * 误读考古（102 修正5）：两遍序系 W-C-3 批小天道基于对物化器遍历结构的误读引入（原注记「与物化 `syncTerritoryCache`（原 :58-63）
   * 严格同构」不成立——物化器自 d718ece5 开山即单遍逐势力且从未变更）；本收编后「与物化一致」复真。
   *
   * @param {Array<Object>} factions - Faction lean 文档数组（任意顺序）
   * @param {(sceneId: string, kind: 'root'|'node', factionName: string) => void} [onConflict] - 可选冲突回调
   *   （WA9 闸3）：同景冲突时以落选方实参调用，物化器经此还原 stats.conflicts；缺省静默跳过
   *   （签名向后兼容·factions.js `buildOwnershipMap` 两调用点（原 :156/:173）零改）。
   * @returns {Map<string, {factionId: string, factionName: string, factionColor: string}>} sceneId → 归属
   *   （HJVP2.1 令文必备行·WA9 闸1：factionColor 补列，值取 f.color || ''，''=未自定义照常物化非缺列）
   */
  static buildOwnershipMap(factions, onConflict) {
    const sorted = (factions || []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const ownership = new Map();
    // 第一遍：全部 root（root 全局先于 nodes——两遍序收编为唯一真相，见上 WA9 收编存照）
    for (const f of sorted) {
      const rootScene = (f.territory && f.territory.root) || '';
      if (rootScene) {
        if (ownership.has(rootScene)) {
          if (typeof onConflict === 'function') onConflict(rootScene, 'root', f.name);
        } else {
          ownership.set(rootScene, { factionId: String(f._id), factionName: f.name, factionColor: f.color || '' });
        }
      }
    }
    // 第二遍：全部 nodes（kind='region' 不物化）
    for (const f of sorted) {
      for (const n of ((f.territory && f.territory.nodes) || [])) {
        if (n && n.sceneId && (n.kind || 'scene') === 'scene') {
          if (ownership.has(n.sceneId)) {
            if (typeof onConflict === 'function') onConflict(n.sceneId, 'node', f.name);
          } else {
            ownership.set(n.sceneId, { factionId: String(f._id), factionName: f.name, factionColor: f.color || '' });
          }
        }
      }
    }
    return ownership;
  }

  /**
   * WC3 E2-10/E2-12（TD-TERRITORY-WC3）：前后归属映射 diff（纯函数·无 I/O）。
   * 幂等天性：重复 PUT 同 territory → diff 空 → 零珠。
   * @param {Map} beforeMap - 变化前映射（buildOwnershipMap 产物）
   * @param {Map} afterMap - 变化后映射
   * @returns {Array<{sceneId: string, from: {factionId, factionName}|null, to: {factionId, factionName}|null}>} 归属实际变化的场景集
   */
  static diffOwnershipChange(beforeMap, afterMap) {
    const fid = (m) => (m && m.factionId) || null;
    // WA9 闸2（Option A 剥色保形·雷 08-30 定音）：出口 from/to 剥为 {factionId, factionName}（null 保持 null）——
    // helper 补列 factionColor 后 WorldLog.from/to（Mixed 透传）落库形状零变、registry-worldlog.json `from`/`to` 字段（原 :15-16）/
    // models/worldLog.js `from`/`to`（原 :46）契约保形（registry diff 0·零文档面涟漪）；归属比对仍只看 factionId，纯换色不产易帜条
    const stripShape = (m) => (m ? { factionId: m.factionId, factionName: m.factionName } : null);
    const changes = [];
    const keys = new Set([...((beforeMap instanceof Map) ? beforeMap : new Map()).keys(), ...((afterMap instanceof Map) ? afterMap : new Map()).keys()]);
    for (const sceneId of keys) {
      const from = (beforeMap instanceof Map && beforeMap.get(sceneId)) || null;
      const to = (afterMap instanceof Map && afterMap.get(sceneId)) || null;
      if (fid(from) !== fid(to)) changes.push({ sceneId, from: stripShape(from), to: stripShape(to) });
    }
    return changes;
  }

  /**
   * WC3 E2（TD-TERRITORY-WC3·D2/B-1/B-2/B-3）：易帜珠落库——territory 写口归属变化 → faction_change 世界珠。
   *
   * 珠型（B-1 读法①）：eventType='faction_change' + metadata._factionTrigger='territory_change'，
   * 走世界珠专用口 chronicleService.recordWorldEvent（ownerType/ownerId 强制 'world'、metadata 契约
   * {_worldEvent,_source,_severity}+调用方标记合并、spacetime 缺失返回 null）——势力月珠聚合
   * （chronicleService.js `triggerMonthConsolidation`（原 :633-646）ownerType:'world'+eventType:'faction_change' 按 _factionName 分组、
   * TRIGGER_LABEL.territory_change='领地生变' 现成）与世界凝练权重（worldTrend WEIGHT_ORDER 含
   * faction_change）即刻接得住，零悬空消费面、零模型改动。
   * 粒度（B-3）：per-PUT 每变化场景一珠——UI 一次易帜（先释后挂两 PUT）=两珠：
   *   释珠 from=旧主→to=无主（挂名旧主）、挂珠 from=无主→to=新主（挂名新主）。
   * saveId（B-2）：调用方可选传入（PUT body.saveId，须真实存在防孤儿珠）；缺省/失效 → fallback
   *   「最新存档」（UserSave 按 createdAt 倒序 limit 1）——疆域属 game 层·珠落最近档。
   *   两路径皆无档（game 无任何存档）→ 零珠降级（saveId 为珠模型必填），PUT 主流程不受影响。
   * 降级（E2-12）：单珠失败记日志续写后续珠，整体异常由调用方 try/catch 兜底（同 _syncTerritory 惯例）。
   * POST/DELETE 两口本批不落珠（令文仅指 PUT，存照）。
   * @param {Object} p
   * @param {string} p.gameId
   * @param {string} [p.saveId] - 调用方显式存档（PUT body 可选 saveId）
   * @param {Array<{sceneId: string, from: Object|null, to: Object|null}>} p.changes - diffOwnershipChange 产物
   * @param {string} [p.triggerSource] - W-D 复活扩参（TD-HUANGJI-V2-WD D5 案A）：触发源标记，透传 metadata._factionTrigger（缺省回退 'territory_change'）
   * @param {string} [p.actorId] - W-D 复活扩参（离昭修正②）：触发主体可缺省（首领/军团/使节…·存照进珠 metadata.actorId）
   * @returns {Promise<{written: number, saveId: string|null, reason: string|undefined}>}
   *
   * 【HJVP2 决策点④存照（雷定音 2026-08-28·本批不拆）】本方法自 P2 起无现役调用方——编辑器易帜已切
   *   `WorldLogService.recordFactionChange`（game 级世界志·不占 save 珠，factions.js 换口（原 :152））；
   *   整体保留作 W-D 玩法易帜（leader_move 出境触发）预留：saveId 必填真档语义在其原生场景复活，
   *   per-PUT 双珠形状与本文件 S42 针届时复用（71 清单 §4.4）。
   */
  static async recordOwnershipChangeBeads({ gameId, saveId, changes, triggerSource, actorId }) {
    const result = { written: 0, saveId: null, reason: undefined };
    try {
      if (!gameId || !Array.isArray(changes) || !changes.length) { result.reason = 'no_changes'; return result; }

      // ── B-2：saveId 归属（显式优先，fallback 最新档——疆域属 game 层·珠落最近档）──
      let save = saveId ? (await models.UserSave.findById(saveId).lean()) : null;
      if (!save) {
        save = await models.UserSave.findOne({ gameId }).sort({ createdAt: -1 }).lean();
        if (save) Logger.info(`[TerritoryService] 易帜珠 saveId 缺省，fallback 最新存档: ${save._id} @ game=${gameId}`);
      }
      if (!save) { result.reason = 'no_save'; Logger.warn(`[TerritoryService] 易帜珠未落（game 无存档·saveId 必填）: game=${gameId}`); return result; }
      result.saveId = String(save._id);

      // ── 时系（saveStateService.js `spacetime` 构建（原 :638-646）同源）：gameTime 优先、顶层 worldState 字段兜底 ──
      const ws = (save.data && save.data.worldState) || {};
      const gt = ws.gameTime || {};
      const spacetimeBase = {
        year: gt.year || ws.year || 1,
        month: gt.month || ws.month || 1,
        day: gt.day || ws.day || 1,
        hour: gt.hour || ws.hour || 0
      };

      // ── 场景名一次取齐（针与 summary 用「名(ID)」格式——裸 ID 进针等于没打）──
      const sids = changes.map(c => c.sceneId);
      const scenes = await models.Scene.find({ gameId, $or: sids.map(sid => ({ $or: [{ sceneId: sid }, { _id: sid }] })) }).lean();
      const nameOf = {};
      for (const s of scenes) {
        const nm = s.sceneName || '';
        if (s.sceneId) nameOf[s.sceneId] = nm || s.sceneId;
        if (s._id) nameOf[String(s._id)] = nm || String(s._id);
      }

      // ── W-D S46 首领名取齐（名(ID) 格式对齐 D6 定音形状·「裸 ID 进针等于没打」同规·循环外一次取齐）──
      let actorLabel = '未知主体';
      if (actorId) {
        try {
          const actorDoc = await models.Character.findById(String(actorId)).lean();
          actorLabel = actorDoc ? `${actorDoc.name || String(actorId)}(${actorId})` : `${String(actorId)}(未注册)`;
        } catch (_) { actorLabel = String(actorId); }  // 取名失败 ID 兜底·埋点不阻塞主流程
      }

      // ── 现役写珠链（世界珠专用口——内部走 chronicleService.record 统一入口）──
      const chronicleService = require('./chronicleService');   // 懒加载防循环依赖（saveStateService.js `require('./chronicleService')`（原 :633）同款惯例）
      for (const c of changes) {
        const from = c.from, to = c.to;
        const acting = to || from;   // 释珠挂名旧主（失去方）/ 挂珠挂名新主（得到方）
        const fromName = (from && from.factionName) || '';
        const toName = (to && to.factionName) || '';
        const sceneLabel = `${nameOf[c.sceneId] || c.sceneId}(${c.sceneId})`;
        const summary = `疆域易帜：${sceneLabel} ${fromName || '无主'} → ${toName || '无主'}`;
        try {
          const bead = await chronicleService.recordWorldEvent({
            gameId,
            saveId: result.saveId,
            type: 'faction_change',                              // B-1 读法①（eventType 枚举 `faction_change` 现值（原 :112））
            summary,
            spacetime: Object.assign({}, spacetimeBase, { sceneId: c.sceneId }),
            metadata: {
              _factionChange: true,                              // 心跳珠契约（chronicleQueryEngineV2 `metadata._factionChange` 消费（原 :2689））
              _factionTrigger: triggerSource || 'territory_change', // W-D D5 案A 参数化：triggerSource 如实透传（缺省回退 'territory_change'·B-1 现值·TRIGGER_LABEL/CHANGE_TYPE_MAP 两表同议接住）
              _factionName: (acting && acting.factionName) || '', // 月珠聚合分组键（chronicleService.js `triggerMonthConsolidation` 分组（原 :642））
              sceneId: c.sceneId,                                // D2：记 sceneId/from/to/触发方
              fromFactionId: (from && from.factionId) || '',
              fromFactionName: fromName,
              toFactionId: (to && to.factionId) || '',
              toFactionName: toName,
              territoryChangeAffected: changes.length,           // 受影响节点数（diff 计数·可真知）
              actorId: actorId || ''                             // W-D 修正②：触发主体存照（首领/军团/使节…·键名对齐 sceneId 无下划线前缀·可缺省）
            },
            // 契约存照：不传 reflection——`recordWorldEvent` beadData 为固定形状（原 :1331-1349 无 reflection 透传，
            // world 心跳珠同无）；from/to 权威载体=上方 metadata（D2「记 sceneId/from/to/触发方」满足）。
            source: 'system',
            narrativeContext: { severity: 'minor' }
          });
          if (bead && bead.entryId) {
            result.written += 1;
            // ── S42 易帜针（E4）：珠落实证 sceneId/from/to/trigger + 受影响节点数
            //    （M-3 诚实拆法：后端只记可真知的 diff 计数，前端动效实证归 Playwright 断言+TEST-GUIDE 人眼锚）──
            try {
              probe('S42-易帜珠', `场景=${sceneLabel} from=${fromName || '无主'} to=${toName || '无主'} 触发=${triggerSource || 'territory_change'} 受影响节点=${changes.length} entryId=${bead.entryId}`);
            } catch (_) { /* 埋点静默 */ }
            // ── S46-leader-move 珠针（W-D D6 定音·写珠成功位 `if (bead && bead.entryId)`（原 :298-304）同位·条件针纪律=diff 空零针/无态不记）──
            //    打位张力存照（离昭修正④）：列级写回在统一入口内位于写珠之后，本针打位=珠落实证；
            //    「写回成功」由统一入口返回值 snapshotWritten + T3 DB 直查对账承接（双证不同时进针）。
            //    from/to 键语义存照：D6 形状「场景名(ID)」原为 D1 案B 首领移动轨迹双点语境产物——缩围后
            //    插座为单场景信号无轨迹数据，from/to 如实填变更场景 sceneLabel（名(ID) 格式）；
            //    轨迹双点待 SLG 深化批插头接线时随数据源定音补正（衍生·报离昭）。
            try {
              probe('S46-leader-move', `首领=${actorLabel} from=${sceneLabel} to=${sceneLabel} 触发=${triggerSource || 'territory_change'} 受影响节点=${changes.length} saveId=${result.saveId} entryId=${bead.entryId}`);
            } catch (_) { /* 埋点静默 */ }
          } else {
            Logger.warn(`[TerritoryService] 易帜珠 recordWorldEvent 返回空（未落库）: scene=${c.sceneId} @ game=${gameId}`);
          }
        } catch (beadErr) {
          Logger.error('[TerritoryService] 易帜珠写入失败（单珠降级续写）:', beadErr.message);
        }
      }
      return result;
    } catch (e) {
      Logger.error('[TerritoryService] 易帜珠落库失败（降级不阻塞）:', e.message);
      result.reason = result.reason || 'error';
      return result;
    }
  }

  /**
   * W-D 统一触发入口（TD-HUANGJI-V2-WD W1·DESIGN-20260830-WD §二之尾 雷定音·玩法侧唯一入口）。
   *
   * 【信号≠判定】入口只收「归属已变更」形状的信号，不判该不该变——为什么变（出境？战胜？条约？占领？）
   * 是插头的事（SLG 深化批）。判定规则缓行定音（DESIGN D1 雷定音栏）：本入口零判定分支、零规则源接线。
   *
   * 规则源清单（占位·插头挂点——接线属判定定音后随批，本批零接线）：
   *   - leader_move（首领移动）：信号位现役占位·判定缓行——move 链产出信号→本入口（本批不接·move 链零触碰）
   *   - war（战争）/ diplomacy（外交）/ occupation（占领）：占位——SLG 深化批
   *   - 编辑器易帜：现役独立链（`WorldLogService.recordFactionChange`·game 级世界志·factions.js 调用点（原 :176））——
   *     不并入本入口（编辑器/玩法两域分立·models/worldLog.js 分流铁律（原 :7-8）·决策点④）
   *
   * 内部链（diff 归一 → 复活珠口 → 列级写回）：
   *   1. 入口层同主短路（幂等主防线）：from/to factionId 同判（null 同判·String 化归一），语义同
   *      diffOwnershipChange `fid` 比对口径（原 :200）——纯换色（同主）不产易帜；
   *   2. 归一：单场景信号包装 changes 单元素数组（形状 = diffOwnershipChange 产物同形）直喂复活珠口
   *      recordOwnershipChangeBeads（珠口 `no_changes` 空守卫（原 :243）天然兜底）；
   *   3. 列级写回 writeSnapshotOwnership（D2 案A·一域一写者）——位于写珠之后（离昭修正④打位张力）：
   *      「写回成功」由返回值 snapshotWritten 承接，T3 DB 直查对账；
   *   4. 返回 {written, snapshotWritten, saveId}（设计稿 §二之尾 :243）——written/saveId 由珠口现行
   *      返回形状承接；写回降级原因以 'snapshot_<reason>' 前缀附注（不阻塞已落珠语义）。
   *
   * B-2 防御性保留注记（D5 定音栏）：saveId 显式传参为正源（真档语义）；珠口内 fallback 最新档分支
   * 保留作防御性降级（`saveId` fallback 分支（原 :245-252）逻辑不动）——写回 saveId 以珠口实落档为准（珠与写回同档一致性）。
   *
   * @param {Object} p
   * @param {string} p.gameId - string·必填
   * @param {string} p.saveId - string·必填（真档语义·B-2 fallback 最新档降为防御性保留）
   * @param {string} p.sceneId - string·变更场景 key（键直查→_id 扫描照 _snapshotOwnership 同款·含点守卫一行防御）
   * @param {{factionId: string, factionName: string}|null} p.from - 易帜前主（null=无主）
   * @param {{factionId: string, factionName: string}|null} p.to - 易帜后主（null=无主）
   * @param {string} [p.triggerSource] - 'leader_move'|'war'|'diplomacy'|'occupation'|…（本批现役只开 leader_move 信号位）
   * @param {string} [p.actorId] - string·触发主体可缺省（首领/军团/使节…·存照进珠 metadata）
   * @returns {Promise<{written: number, snapshotWritten: boolean, saveId: string|null, reason: string|undefined}>}
   */
  static async fireTerritoryChange({ gameId, saveId, sceneId, from, to, triggerSource, actorId }) {
    const result = { written: 0, snapshotWritten: false, saveId: null, reason: undefined };
    try {
      if (!gameId || !sceneId) { result.reason = 'bad_params'; return result; }
      // 1. 入口层同主短路（幂等主防线·fid 比对口径同 diffOwnershipChange `fid`（原 :200）·null 同判）
      const fidOf = (s) => (s && s.factionId != null) ? String(s.factionId) : null;
      if (fidOf(from) === fidOf(to)) { result.reason = 'same_owner'; return result; }
      // 2. 归一：单场景信号 → changes 单元素数组（diffOwnershipChange 产物同形）直喂复活珠口
      const beadResult = await TerritoryService.recordOwnershipChangeBeads({
        gameId, saveId,
        changes: [{
          sceneId,
          from: (from && from.factionId != null) ? { factionId: from.factionId, factionName: from.factionName } : null,
          to: (to && to.factionId != null) ? { factionId: to.factionId, factionName: to.factionName } : null
        }],
        triggerSource, actorId
      });
      result.written = beadResult.written;
      result.saveId = beadResult.saveId;
      if (beadResult.reason) result.reason = beadResult.reason;
      // 3. 列级写回（D2 案A·写珠之后·修正④）：易帜后主整列写回（to=null=无主整列写 null）
      const snapResult = await TerritoryService.writeSnapshotOwnership(
        beadResult.saveId || saveId, sceneId,
        (to && to.factionId != null) ? { factionId: to.factionId, factionName: to.factionName } : null
      );
      result.snapshotWritten = snapResult.snapshotWritten;
      if (!snapResult.snapshotWritten && snapResult.reason) result.reason = result.reason || `snapshot_${snapResult.reason}`;
      return result;
    } catch (e) {
      Logger.error('[TerritoryService] 统一触发入口失败（降级不阻塞）:', e.message);
      result.reason = result.reason || 'error';
      return result;
    }
  }

  /**
   * W-D 快照列级写回（TD-HUANGJI-V2-WD W3·DESIGN-20260830-WD D2 案A 定音）：玩法易帜唯一列级写者。
   *
   * 一域一写者四条（D2 写者唯一性论证·「写者唯一」宪法精细化非破）：
   *   ① 开档全量写者 = worldSnapshotService.buildSnapshot（唯一全量写者·本批零触碰）；
   *   ② 玩法列级唯一写者 = 本方法——仅动 data.worldSnapshot.scenes.<key>.factionOwnershipCache 一列
   *      + syncedAt 自记（写回时刻记在列上·D3 案A：worldVersion 不动）；
   *   ③ resolver 恒纯读禁挂写（saveReadResolver.js `书页一字不动`（原 :5-6）/`禁 require('./territoryService')`（原 :13）硬约束·本批零触碰）；
   *   ④ 模板侧 models.Scene / Faction 零触碰（authority 如山止·山水蒙双轨纪律：玩法写回不反写模板）。
   *
   * key 命中照 `_snapshotOwnership` 同款两步（saveReadResolver.js（原 :134-140））：scenes[sceneId] 键直查 →
   * 未中扫条目 String(e._id)===String(sceneId) 取该条目真实键名 k——$set 路径必须落真实键，
   * 直查失败即扫描，禁盲用 sceneId 拼 $set；扫描命中的 k 同过含点防御（开档键=sceneId 拼音规范无点·守卫防患）。
   *
   * 值形状（HJVP2.1 列语义对齐·四键）：{ factionId, factionName, factionColor, syncedAt: 写回时刻 }——
   * factionColor 取色查 models.Faction（color || '' 兜底·`buildOwnershipMap` factionColor 列（原 :163/:174）同款；插口 from/to 为 WA9 闸2 剥色
   * 形状无色·取色在写回侧补齐=离昭修正③ §9.3 推荐路径）。
   * 无主（ownership=null）整列写 null（syncTerritoryCache `ops` 无属 $set null（原 :103）同款语义·resolver `_snapshotOwnership`（原 :141-142）
   * 对 null cache 恒返 null 消费自洽）——禁 {factionId:null,…} 半截形状（离昭修正③）。
   * 档无快照/场景不在快照（旧档·未开档）→ snapshotWritten:false 降级不写（resolver 读序快照优先，
   * 旧档走 fallback 语义自洽·不造半截快照）。
   *
   * @param {string} saveId
   * @param {string} sceneId
   * @param {{factionId: string, factionName: string}|null} ownership - 易帜后主（null=无主·整列写 null）
   * @returns {Promise<{snapshotWritten: boolean, key: string|null, reason: string|undefined}>}
   */
  static async writeSnapshotOwnership(saveId, sceneId, ownership) {
    const out = { snapshotWritten: false, key: null, reason: undefined };
    try {
      // 含点守卫（一行防御）：Mongo 点路径语义防护——sceneId 含点会被解析为嵌套层级（设计稿 D2 论据·拼音规范无点）
      if (!saveId || !sceneId || typeof sceneId !== 'string' || sceneId.includes('.')) { out.reason = 'bad_sceneId'; return out; }
      const save = await models.UserSave.findById(saveId).lean();
      if (!save) { out.reason = 'no_save'; return out; }
      const scenes = (save.data && save.data.worldSnapshot && save.data.worldSnapshot.scenes) || {};
      // key 命中两步（_snapshotOwnership 同款）：键直查 → _id 扫描取真实键 k
      let key = null;
      if (Object.prototype.hasOwnProperty.call(scenes, sceneId)) key = sceneId;
      if (!key) {
        for (const k of Object.keys(scenes)) {
          const e = scenes[k];
          if (e && e._id !== undefined && String(e._id) === String(sceneId)) { key = k; break; }
        }
      }
      if (!key) { out.reason = 'scene_not_in_snapshot'; return out; }
      if (key.includes('.')) { out.reason = 'bad_key'; return out; }  // 扫描命中键含点防御（守卫防患·禁破点路径语义）
      // 值形状四键——无主整列 null；取色 Faction（'' 兜底·同款 `buildOwnershipMap`（原 :163/:174））
      let value = null;
      if (ownership && ownership.factionId != null) {
        let color = '';
        try {
          const f = await models.Faction.findById(ownership.factionId).lean();
          if (f) color = f.color || '';
        } catch (_) { color = ''; }  // 取色失败 '' 兜底（不阻塞写回）
        value = { factionId: String(ownership.factionId), factionName: ownership.factionName || '', factionColor: color, syncedAt: new Date() };
      }
      await models.UserSave.findOneAndUpdate(
        { _id: saveId },
        { $set: { [`data.worldSnapshot.scenes.${key}.factionOwnershipCache`]: value } }
      );
      out.snapshotWritten = true;
      out.key = key;
      return out;
    } catch (e) {
      Logger.error('[TerritoryService] 快照列级写回失败（降级不阻塞）:', e.message);
      out.reason = out.reason || 'error';
      return out;
    }
  }
}

module.exports = TerritoryService;
