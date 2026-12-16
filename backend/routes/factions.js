/**
 * @file backend/routes/factions.js
 * @description 势力系统路由 —— TD-FACTION-P0-2（MASTER-20260819-FACTION 总纲雷定音）
 *
 * 哲学锚：水地比·亲附。势力 CRUD 是「壳子」的配置通路。
 * 铁律：首领设定/变更只允许走 factionLeaderService.ensureSingleLeader（单一入口，边界暗卫）；
 *       删除势力 = 解散（成员 factionId 置 null + factionRole='rogue'，雷定音处置策略）。
 *
 * 端点（7）：
 *   GET    /api/factions?gameId=            列表（含首领名/成员数）
 *   POST   /api/factions                    新建（name+gameId 必填；首领可空）
 *   GET    /api/factions/:id                详情（含关联角色列表）
 *   PUT    /api/factions/:id                编辑（desc/headquarters/territory/factionType；首领变更走 /leader）
 *   DELETE /api/factions/:id                解散（成员转散修）
 *   GET    /api/factions/:id/members        成员列表
 *   PUT    /api/factions/:id/leader         设首领（ensureSingleLeader；null 解除）
 */

const express = require('express');
const router = express.Router();
const models = require('../models');
const Logger = require('../utils/logger');
const ResponseUtil = require('../utils/response');
const FactionLeaderService = require('../services/factionLeaderService');
const TerritoryService = require('../services/territoryService');
const WorldLogService = require('../services/worldLogService'); // HJVP2 决策点④案A：编辑器易帜→game 级世界志（不占 save 珠）

/** 疆域缓存同步（TD-TERRITORY-WA：写口后自愈物化，降级不阻塞主流程） */
async function _syncTerritory(gameId) {
  try { await TerritoryService.syncTerritoryCache(gameId); } catch (_) { /* 服务内已降级 */ }
}

/** 势力自定义色轻校验（HJVP2.1 X2 W-C-1.5）：#rrggbb 六位 hex 或 ''（空=清除自定义·前端散列兜底）。
 *  存照：faction 路由零 validateBody 中间件（userSaves.js `validateBody(userSaveSchemas.createSave)` 挂载惯例·原 :133·今 :138 对照）——color 无 Joi 闸门，内联轻校验顶上。 */
function _validColor(c) {
  return c === '' || /^#[0-9a-fA-F]{6}$/.test(String(c));
}

/** 列表输出整形（首领名/成员数聚合） */
async function _shapeFaction(f) {
  let leaderName = '';
  if (f.leaderId) {
    const c = await models.Character.findById(f.leaderId).select('name').lean();
    leaderName = c?.name || '';
  }
  return {
    _id: f._id, gameId: f.gameId, name: f.name, desc: f.desc,
    factionType: f.factionType, color: f.color || '', headquarters: f.headquarters,
    leaderId: f.leaderId || null, leaderName,
    memberCount: (f.memberIds || []).length,
    hexagram: f.hexagram || '', dynamics: f.dynamics, territory: f.territory,
    aggregationHint: f.aggregationHint, memberRoles: f.memberRoles,
    // TD-20260908-FACTIONREL：势力关系(开放多维标签·只增不删·用名非ID)——settings/观测台用
    relationalFlags: f.relationalFlags || [],
    // TD-FACTIONREL-A/TL1：散修标记 + 立宗时刻（前端编辑面预填依赖·判例㉙：在用的字段必须在整形里，否则静默剥离）
    isRogueCollective: !!f.isRogueCollective,
    foundingTime: f.foundingTime || null,
    createdAt: f.createdAt, updatedAt: f.updatedAt
  };
}

// GET /api/factions?gameId= —— 列表
router.get('/', async (req, res) => {
  try {
    const { gameId } = req.query;
    const query = gameId ? { gameId } : {};
    const factions = await models.Faction.find(query).sort({ createdAt: 1 }).lean();
    const data = await Promise.all(factions.map(_shapeFaction));
    // TD-FACTION 消费针：势力面板/API 消费点（卦象直取+态势可被核对）
    try {
      const { probe } = require('../utils/probeLogger');
      probe('势力-消费-面板', `gameId=${gameId || '全部'} 返回${data.length}势力 [${data.map(f => `${f.name}:${f.hexagram || '待定'}/${f.dynamics?.trend || '-'}`).join(' ')}]`);
      // HJVP2.1 X4-2 S44-生效针（读面·与消费针同点位）：自定义色分发面 name:color 对清单——
      // 生效人证终审=X5-1/TEST-GUIDE T2 地图边框视觉锚
      probe('S44-势力取色-生效', `gameId=${gameId || '全部'} 色面=[${data.map(f => `${f.name}:${f.color || '散列'}`).join(' ')}]`);
    } catch (_) { /* 埋点静默 */ }
    return ResponseUtil.success(res, data);
  } catch (e) {
    Logger.error('[Factions] 列表失败:', e.message);
    return ResponseUtil.error(res, '势力列表获取失败', 500);
  }
});

// GET /api/factions/relation-net —— 势力=关系网聚合视图（TD-20260908-FACTIONREL·S4·74宪法第六条·读侧零写·单入口）
// 数据源：relationNetService（R6 单入口·只读 Faction.relationalFlags/memberIds/leaderId + Character.relationshipTags）
// 规则：势力=关系网聚合（成员人物网 + 势力间关系对 + 身份桥）·用名非ID·不建全局表·不编造关系·失败降级空数组。
// 埋点：消费侧 势力关系-聚合（渲染成功即打点）
router.get('/relation-net', async (req, res) => {
  try {
    const { gameId } = req.query;
    const { getFactionRelationNet } = require('../services/relationNetService'); // 单入口·禁旁路
    const data = await getFactionRelationNet({ gameId });
    try {
      const { probe } = require('../utils/probeLogger');
      probe('势力关系-聚合', `gameId=${gameId || ''} 势力数=${Array.isArray(data) ? data.length : 0} 网=${Array.isArray(data) && data.length ? '有' : '无'}`);
    } catch (_) { /* 埋点静默 */ }
    return ResponseUtil.success(res, data);
  } catch (e) {
    Logger.error('[Factions] 势力关系网聚合失败:', e.message);
    return ResponseUtil.error(res, '势力关系网聚合获取失败', 500);
  }
});

// GET /api/factions/panel —— 主页面势力面板（TD-MAINFACTION-20260910·玩家视角三闸门·接口优先）
// 数据源：factionPanelService（内部复用 relationNetService 单入口·R6 禁旁路·读侧零写）
// 三闸门（INTELSPREAD）：甲·世界公开全给 / 乙·我方全给·他方走情报闸门（TD-INTELSPREAD-A 已落闸：谱系=闻名∨经历·称号=经历） / 丙·经历关系 view=player 不给；
//   view=god → 全量（同 /relation-net·观测台对照用）。
// 埋点：消费侧 势力-主页面（响应即打·用名非ID）
router.get('/panel', async (req, res) => {
  try {
    const { gameId, saveId = null, view = 'player' } = req.query;
    if (!gameId) return ResponseUtil.error(res, 'gameId 必填', 400);
    const { getFactionPanel } = require('../services/factionPanelService'); // 单入口·禁旁路
    const data = await getFactionPanel({ gameId, saveId, view });
    try {
      const { probe } = require('../utils/probeLogger');
      const myName = (data.factions.find((f) => f.factionId === data.myFactionId) || {}).factionName || '无';
      probe('势力-主页面', `gameId=${gameId} 面板势力数=${data.factions.length} 我方=${myName}`);
    } catch (_) { /* 埋点静默 */ }
    return ResponseUtil.success(res, data);
  } catch (e) {
    Logger.error('[Factions] 势力面板生成失败:', e.message);
    return ResponseUtil.error(res, '势力面板获取失败', 500);
  }
});

// GET /api/factions/:id/past —— 势力过去态（TD-FACTIONREL-TL1·读侧零写·单入口 factionQianlongService）
// 返回 { faction, frameworkBeads（存储框架珠·势力潜龙珠本体）, eventProjection（faction_change 世界珠读侧投影） }
// 视角：本端点为全量（观测台/作者面）；玩家视角闸门在面板/Prompt 消费侧叠加（会典74 第七条）。
// ★★TD-20261012-DUPSC0PE（2026-10-12 负责人批「B 可以改了」）——**防误读的回显**：
//   病（实取·本批）：本端点 `saveId` 缺省时 = **跨档并列**（`getFactionPast` 内 `if (saveId) fq.saveId = saveId`）
//     ⇒ ★**同一 `ageTag` 会在返回体里出现 N 次**（N = 该 game 的存档桶数），
//       ★**P0 本批就因此把「星落镇 54 颗」误读成「档内重复 7 份」**（实为 54 颗 × 7 个存档桶，档内比值恒 1.000）。
//   修法：**不改取数语义**（跨档并列本身是作者面设计），只在响应体加 `data.saveIdScope` **把作用域明说出来**：
//     · `saveId` 原样回显（缺省 = null ⇒ 即"跨档并列"）
//     · `sameAgeTagAcrossSaves: true` 仅当 `saveId` 缺省且确有珠时置真 ⇒ ★**"同一标题在多档各一份"不是重复物化**
//     · `activeSaveCount` = 该 game `isDeleted:false` 的存档数（跨档时的桶数参考）
//   ★纯加性键（`data` 内新增字段）；★已核：全仓**无任何消费者**在调本端点（`grep '/past'` 仅本路由自身）
//     ⇒ 不会造成契约破坏（面板/观测台将来接它时，可直接读 `saveIdScope` 判作用域）。
router.get('/:id/past', async (req, res) => {
  try {
    const { saveId = null, eventLimit } = req.query;
    const { getFactionPast } = require('../services/factionQianlongService');
    const gameId = req.query.gameId || (await models.Faction.findById(req.params.id).select('gameId').lean())?.gameId;
    const data = await getFactionPast({
      gameId,
      factionId: req.params.id,
      saveId,
      eventLimit: Math.min(Number(eventLimit) || 20, 50)
    });
    if (!data.faction) return ResponseUtil.error(res, '势力不存在', 404);
    // ★作用域回显（见上方注释）：只在真有珠时给出跨档提示，避免空结果也挂"跨档"字样
    let activeSaveCount = null;
    try { activeSaveCount = await models.UserSave.countDocuments({ gameId, isDeleted: false }); } catch (_) { /* 计数失败不阻塞 */ }
    const crossSave = !saveId && (data.frameworkBeads || []).length > 0;
    return ResponseUtil.success(res, {
      ...data,
      saveIdScope: {
        saveId: saveId || null,
        crossSave,
        sameAgeTagAcrossSaves: crossSave,
        activeSaveCount
      }
    });
  } catch (e) {
    Logger.error('[Factions] 势力过去态读取失败:', e.message);
    return ResponseUtil.error(res, '势力过去态读取失败', 500);
  }
});

// POST /api/factions —— 新建
router.post('/', async (req, res) => {
  try {
    const { gameId, name, desc = '', factionType = '', headquarters = '', leaderId = null, territory, color = '', foundingTime } = req.body || {};
    if (!gameId || !name) return ResponseUtil.error(res, 'gameId 与 name 必填', 400);
    if (!_validColor(color)) return ResponseUtil.error(res, 'color 须为 #rrggbb 六位十六进制或空串（空=散列兜底）', 400);
    // TD-FACTIONREL-TL1：立宗时刻（可选·八维时空对象·year 必为数字）
    if (foundingTime !== undefined && foundingTime !== null && (typeof foundingTime !== 'object' || !Number.isFinite(Number(foundingTime.year)))) {
      return ResponseUtil.error(res, 'foundingTime 须为八维时空对象（含 year）或缺省', 400);
    }
    const dup = await models.Faction.findOne({ gameId, name }).lean();
    if (dup) return ResponseUtil.error(res, `势力「${name}」已存在`, 409);

    const faction = new models.Faction({ gameId, name, desc, factionType, headquarters, color, territory: territory || undefined, foundingTime: foundingTime || undefined });
    await faction.save();

    // 首领可空；非空走单一入口校验（顺带填 hexagram/memberIds/角色侧同步）
    if (leaderId) {
      const r = await FactionLeaderService.ensureSingleLeader(String(faction._id), leaderId);
      if (!r.ok) {
        await models.Faction.deleteOne({ _id: faction._id });   // 校验失败回滚新建
        return ResponseUtil.error(res, r.error, 400);
      }
    }
    Logger.info(`[Factions] 新建势力: ${name} (${faction._id})`);
    try {
      const { probe } = require('../utils/probeLogger');
      probe('势力-新建', `势力=${name} 类型=${factionType || '未指定'} 总坛=${headquarters || '无'} 首领=${leaderId || '待定'}`);
    } catch (_) { /* 埋点静默 */ }
    await _syncTerritory(faction.gameId);  // TD-TERRITORY-WA：新建带 territory 时缓存即物化
    // TD-FACTIONREL-TL1：势力潜龙珠框架珠同步（唯一入口·异步不阻塞响应·散修/无立宗锚内建不动作）
    try {
      const QianlongService = require('../services/qianlongService');
      QianlongService.syncFactionBeadsAfterWrite({ faction: faction.toObject(), gameId, isCreate: true })
        .catch((e) => Logger.warn('[Factions] 势力框架珠建档同步失败（降级不阻塞）:', e.message));
    } catch (_) { /* 接线失败不阻塞建档 */ }
    return ResponseUtil.success(res, await _shapeFaction((await models.Faction.findById(faction._id).lean()) || faction));
  } catch (e) {
    Logger.error('[Factions] 新建失败:', e.message);
    return ResponseUtil.error(res, '势力创建失败', 500);
  }
});

// GET /api/factions/:id —— 详情（含关联角色列表）
router.get('/:id', async (req, res) => {
  try {
    const f = await models.Faction.findById(req.params.id).lean();
    if (!f) return ResponseUtil.error(res, '势力不存在', 404);
    const members = f.memberIds?.length
      ? await models.Character.find({ _id: { $in: f.memberIds } }).select('_id name factionRole').lean()
      : [];
    return ResponseUtil.success(res, { ...(await _shapeFaction(f)), members });
  } catch (e) {
    Logger.error('[Factions] 详情失败:', e.message);
    return ResponseUtil.error(res, '势力详情获取失败', 500);
  }
});

// PUT /api/factions/:id —— 编辑（首领变更禁止走此端点，走 /leader）
router.put('/:id', async (req, res) => {
  try {
    const f = await models.Faction.findById(req.params.id);
    if (!f) return ResponseUtil.error(res, '势力不存在', 404);
    const { name, desc, factionType, headquarters, territory, leaderId, color, relationalFlags, memberRoles, foundingTime } = req.body || {};
    if (leaderId !== undefined) {
      return ResponseUtil.error(res, '首领变更请走 PUT /:id/leader（ensureSingleLeader 单一入口）', 400);
    }
    if (name !== undefined) {
      const dup = await models.Faction.findOne({ gameId: f.gameId, name, _id: { $ne: f._id } }).lean();
      if (dup) return ResponseUtil.error(res, `势力「${name}」已存在`, 409);
      f.name = name;
    }
    if (desc !== undefined) f.desc = desc;
    if (factionType !== undefined) f.factionType = factionType;
    if (headquarters !== undefined) f.headquarters = headquarters;
    // TD-FACTIONREL-TL1（雷 2026-09-17 定音）：立宗时刻（八维 spacetime·year 允绝对年序）——势力潜龙珠框架珠起点
    // ★快照先于赋值（生年变更判据·照角色侧 prevBirthTime 先形）
    const _prevFoundingTime = f.foundingTime ? JSON.parse(JSON.stringify(f.foundingTime)) : null;
    if (foundingTime !== undefined) {
      if (foundingTime !== null && (typeof foundingTime !== 'object' || !Number.isFinite(Number(foundingTime.year)))) {
        return ResponseUtil.error(res, 'foundingTime 须为八维时空对象（含 year）或 null（清除）', 400);
      }
      const before = f.foundingTime ? '有' : '无';
      f.foundingTime = foundingTime;
      f.markModified('foundingTime');   // Mixed 类型·显式标改（防静默不写）
      try {
        const { probe } = require('../utils/probeLogger');
        probe('势力-立宗时刻', `势力=${f.name} ${before}→${foundingTime ? 'year=' + foundingTime.year : '清除'}`);
      } catch (_) { /* 埋点静默 */ }
    }
    // HJVP2.1 X2（M-2 写口门·W-C-1.5）：color 白名单解构+内联轻校验——''=清除自定义（回散列兜底）
    if (color !== undefined) {
      if (!_validColor(color)) return ResponseUtil.error(res, 'color 须为 #rrggbb 六位十六进制或空串（空=清除自定义回散列色）', 400);
      f.color = color;
    }
    // TD-20260908-FACTIONREL（S3·势力关系编辑）：relationalFlags 开放多维标签·只增不删·用名非ID·PUT 接受编辑
    if (relationalFlags !== undefined) {
      if (!Array.isArray(relationalFlags)) return ResponseUtil.error(res, 'relationalFlags 须为数组', 400);
      const relBefore = (f.relationalFlags || []).length;
      f.relationalFlags = relationalFlags;
      // 埋点（生产·势力关系编辑·用名非ID·观测台/对账）——后端无 _fcRelName·只记势力+关系数（省 target 名查询）
      try {
        const { probe } = require('../utils/probeLogger');
        probe('势力关系-编辑', `势力=${f.name} 关系数=${relBefore}→${relationalFlags.length}`);
      } catch (_) { /* 埋点静默 */ }
    }
    // TD-20260908-FACTIONREL-RANK（势力谱系·称号体系·身份层）：memberRoles 谱系节点编辑·只增不删·用名非ID·PUT 接受
    // ★尊卑序 = 数组顺序（memberRoles[0] 最尊·末位最卑）——零固定 enum（雷 2026-09-10 修正·固定码装不下各势力谱系）
    if (memberRoles !== undefined) {
      if (!Array.isArray(memberRoles)) return ResponseUtil.error(res, 'memberRoles 须为数组（谱系称号·宗主/长老/内门/外门）', 400);
      // 校验谱系节点（name 必填·同宗内 name 唯一）——无 rank enum（数组顺序即序）
      const seenNames = new Set();
      for (const r of memberRoles) {
        if (!r || typeof r.name !== 'string' || !r.name.trim()) return ResponseUtil.error(res, '谱系称号 name 必填', 400);
        if (seenNames.has(r.name.trim())) return ResponseUtil.error(res, `称号「${r.name}」重复（同宗内唯一）`, 409);
        seenNames.add(r.name.trim());
      }
      const roleBefore = Array.isArray(f.memberRoles) ? f.memberRoles.length : 0;
      f.memberRoles = memberRoles;
      // 埋点（生产·谱系编辑·用名非ID·数组顺序即序）
      try {
        const { probe } = require('../utils/probeLogger');
        probe('谱系-编辑', `势力=${f.name} 称号数=${roleBefore}→${memberRoles.length} 序=[${memberRoles.map((r, i) => `${i + 1}.${r.name}`).join(' ')}]`);
      } catch (_) { /* 埋点静默 */ }
    }
    // WC3 E2（TD-TERRITORY-WC3）：易帜前置快照——赋值前取全势力 authority 快照
    //（E2-11 离昭推荐法：不走 factionOwnershipCache 缓存对比——缓存仅 _syncTerritory 后翻转且可能 stale）。
    // 契约存照（HJVP2 决策点④）：旧 B-2「PUT body 可选 saveId 疆域珠归属档」口径随编辑器易帜切世界志
    // （WorldLogService）失效——玩法易帜（W-D 起）方走 save 珠（recordOwnershipChangeBeads 预留）。
    let _beforeOwnershipMap = null;
    if (territory !== undefined) {
      try {
        _beforeOwnershipMap = TerritoryService.buildOwnershipMap(await models.Faction.find({ gameId: f.gameId }).lean());
      } catch (_) { /* 快照失败=零珠降级，不影响 PUT 主流程 */ }
    }
    if (territory !== undefined) f.territory = territory;
    await f.save();
    await _syncTerritory(f.gameId);  // TD-TERRITORY-WA：nodes 变更后缓存自愈（HJVP2.1 X2 起：factionColor 同批物化）
    // TD-FACTIONREL-TL1：势力框架珠同步（唯一入口·立宗时刻真变才重产·异步不阻塞）
    try {
      const QianlongService = require('../services/qianlongService');
      QianlongService.syncFactionBeadsAfterWrite({ faction: f.toObject(), gameId: f.gameId, prevFoundingTime: _prevFoundingTime, isCreate: false })
        .catch((e) => Logger.warn('[Factions] 势力框架珠改档同步失败（降级不阻塞）:', e.message));
    } catch (_) { /* 接线失败不阻塞编辑 */ }
    // HJVP2.1 X4-1 S44-设定针（写口·照 `probe('势力-新建', …)` 先例样态·原 :92·今 :175）：设定/清除自定义色实证
    try {
      const { probe } = require('../utils/probeLogger');
      probe('S44-势力取色-设定', `faction=${f.name} color=${f.color || '清除(散列兜底)'}`);
    } catch (_) { /* 埋点静默 */ }
    // WC3 E2（HJVP2 决策点④案A 改形）：编辑器易帜→game 级世界志落库（per-PUT 每变化场景一条——
    // 释条 from=旧主→无主 + 挂条 无主→新主；diff 空零条天然幂等；POST `router.post('/')`（原 :93·今 :149）/ DELETE 两口不落·令文仅指 PUT 存照）。
    // 不占 save 珠（chronicle-v2 saveId required 三层锁死·71 清单 §4.2）——WC3 saveId fallback 拧结就此归位。
    // 世界志写失败降级不阻塞（同 _syncTerritory 惯例）。
    if (_beforeOwnershipMap) {
      try {
        const afterOwnershipMap = TerritoryService.buildOwnershipMap(await models.Faction.find({ gameId: f.gameId }).lean());
        const ownershipChanges = TerritoryService.diffOwnershipChange(_beforeOwnershipMap, afterOwnershipMap);
        if (ownershipChanges.length) {
          await WorldLogService.recordFactionChange({ gameId: f.gameId, changes: ownershipChanges, source: 'editor' }); // `WorldLogService.recordFactionChange` 切口（原 :152·今本行）·HJVP2·雷定音 2026-08-28
        }
      } catch (beadErr) {
        Logger.error('[Factions] 易帜世界志落库失败（降级不阻塞）:', beadErr.message);
      }
    }
    return ResponseUtil.success(res, await _shapeFaction(f.toObject()));
  } catch (e) {
    Logger.error('[Factions] 编辑失败:', e.message);
    return ResponseUtil.error(res, '势力编辑失败', 500);
  }
});

// DELETE /api/factions/:id —— 解散（雷定音处置策略：成员全部转散修）
router.delete('/:id', async (req, res) => {
  try {
    const f = await models.Faction.findById(req.params.id).lean();
    if (!f) return ResponseUtil.error(res, '势力不存在', 404);
    if (f.memberIds?.length) {
      await models.Character.updateMany(
        { _id: { $in: f.memberIds } },
        { $set: { factionId: null, factionRole: 'rogue' } }
      );
    }
    await models.Faction.deleteOne({ _id: f._id });
    Logger.info(`[Factions] 势力解散: ${f.name}（${(f.memberIds || []).length} 名成员转散修）`);
    await _syncTerritory(f.gameId);  // TD-TERRITORY-WA：解散后悬挂缓存自愈清空
    try {
      const { probe } = require('../utils/probeLogger');
      probe('势力-解散', `势力=${f.name} 成员${(f.memberIds || []).length}人转散修 首领=${f.leaderId || '无'}`);
    } catch (_) { /* 埋点静默 */ }
    return ResponseUtil.success(res, { dissolved: f.name, memberCount: (f.memberIds || []).length });
  } catch (e) {
    Logger.error('[Factions] 解散失败:', e.message);
    return ResponseUtil.error(res, '势力解散失败', 500);
  }
});

// GET /api/factions/:id/members —— 成员列表
router.get('/:id/members', async (req, res) => {
  try {
    const f = await models.Faction.findById(req.params.id).select('memberIds').lean();
    if (!f) return ResponseUtil.error(res, '势力不存在', 404);
    const members = f.memberIds?.length
      ? await models.Character.find({ _id: { $in: f.memberIds } }).select('_id name factionRole congenital.hexagram').lean()
      : [];
    return ResponseUtil.success(res, members);
  } catch (e) {
    Logger.error('[Factions] 成员列表失败:', e.message);
    return ResponseUtil.error(res, '势力成员获取失败', 500);
  }
});

// PUT /api/factions/:id/leader —— 设首领（ensureSingleLeader 单一入口；body.leaderId=null 解除）
router.put('/:id/leader', async (req, res) => {
  try {
    const { leaderId } = req.body || {};
    const r = await FactionLeaderService.ensureSingleLeader(req.params.id, leaderId ?? null);
    if (!r.ok) {
      const code = r.error === 'faction_not_found' ? 404 : 400;
      try {
        const { probe } = require('../utils/probeLogger');
        probe('势力-首领拒绝', `faction=${req.params.id} leaderId=${leaderId ?? 'null'} 原因=${r.error}`);
      } catch (_) { /* 埋点静默 */ }
      return ResponseUtil.error(res, r.error, code);
    }
    // ★TD-20261014-PLAYRENOWN（雷 2026-10-14 哲学勘误）：**settings 作者面不触发自动闻名珠**——
    //   在势力面板改首领 = 改**书籍设定**（gameId 级实体·跨档共享的配置面），不是"这个档里发生了接任事件"。
    //   存档珠只记录**该档世界里发生的事**（会典 90 §五之二：作者面 ≠ 事件面）。
    //   自动闻名的正确触发面 = **游戏内接任**（玩法路径·候雷另辟写口）——届时经
    //   `playerRenownService.fireRenownRules`（唯一入口·注册表判据）落珠。
    // ★TD-INTELSPREAD-F4（名册档内联动·雷 2026-11-23 批准）：首领交接 = 职位变更（kind:'change'）——
    //   名册自动沉淀（副作用异步不阻塞·失败只留针·记模板正源（书的面·改首领=书籍设定非档内事件·同 PLAYRENOWN 勘误））。
    if (leaderId) {
      try {
        const fDoc = await models.Faction.findById(req.params.id).select('gameId').lean();
        const tpl = await models.UserSave.findById('__template__').select('data.worldState.gameTime').lean().catch(() => null);
        const gt = tpl?.data?.worldState?.gameTime || {};
        const spacetime = Number.isFinite(Number(gt.year)) ? { year: gt.year, month: gt.month ?? 1, day: gt.day ?? 1 } : { year: 1, month: 1, day: 1 };
        const rosterFacts = require('../services/rosterFactsService');
        await rosterFacts.recordRosterEntry({
          gameId: fDoc?.gameId, factionId: String(req.params.id), personId: String(leaderId),
          kind: 'change', role: '接任首领', spacetime, saveId: '__template__', userId: req.userId || null
        });
        try {
          const { probe } = require('../utils/probeLogger');
          probe('名册-联动', `首领交接 leader=${leaderId} 记名册=change 档=__template__`);
        } catch (_) { /* 埋点静默 */ }
      } catch (rosterErr) {
        Logger.warn('[Factions] 名册联动（首领交接）失败（不阻塞）:', rosterErr.message);
      }
    }
    return ResponseUtil.success(res, await _shapeFaction(r.faction.toObject()));
  } catch (e) {
    Logger.error('[Factions] 首领设定失败:', e.message);
    return ResponseUtil.error(res, '首领设定失败', 500);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★名册（TD-INTELSPREAD-F4 · 2026-11-23 · 雷批准乙案）——名册读/写两路
//   名册 = 势力的在册案卷（`ownerType='faction'` 的潜龙珠·`metadata.roster` 标记）。
//   ★与事件珠**不同语义**（名册是档案·不走事件珠契约（件B 一字不动））；
//   ★写口唯一 = `rosterFactsService.recordRosterEntry`（形状内建 12 键·幂等·fail-closed）。
// ═══════════════════════════════════════════════════════════════════════════

// GET /api/factions/:id/roster?saveId= —— 名册列表（时间线·spacetime 升序·缺省全档）
router.get('/:id/roster', async (req, res) => {
  try {
    const f = await models.Faction.findById(req.params.id).select('gameId name').lean();
    if (!f) return ResponseUtil.error(res, '势力不存在', 404);
    const rosterFacts = require('../services/rosterFactsService');
    const rows = await rosterFacts.listRoster({
      gameId: f.gameId, factionId: String(f._id),
      saveId: req.query.saveId ? String(req.query.saveId) : null
    });
    return ResponseUtil.success(res, { factionId: String(f._id), factionName: f.name, count: rows.length, rows });
  } catch (e) {
    Logger.error('[Factions] 名册列表失败:', e.message);
    return ResponseUtil.error(res, '名册列表获取失败', 500);
  }
});

// POST /api/factions/:id/roster —— 记名册行（四语义字段·机器补齐形状·幂等）
//   body: { personId, personType?, origin?, broughtBy?, role?, kind?, spacetime?, ageTag?, saveId }
//   ★saveId 必填（名册必按档记·模板正源传 `__template__`）
//   ★spacetime 可空 ⇒ 服务端取**模板档 worldState.gameTime**（书的面·作者不手填时间轴）
router.post('/:id/roster', async (req, res) => {
  try {
    const f = await models.Faction.findById(req.params.id).select('gameId name').lean();
    if (!f) return ResponseUtil.error(res, '势力不存在', 404);
    const { personId, personType, summary, origin, broughtBy, role, kind, spacetime, ageTag, saveId } = req.body || {};
    if (!personId) return ResponseUtil.error(res, 'personId 必填（在册人）', 400);
    if (!saveId) return ResponseUtil.error(res, 'saveId 必填（名册必按档记·模板正源传 __template__）', 400);
    let sp = spacetime;
    if (!sp || !Number.isFinite(Number(sp.year))) {
      const tpl = await models.UserSave.findById('__template__').select('data.worldState.gameTime').lean().catch(() => null);
      const gt = tpl?.data?.worldState?.gameTime || {};
      if (!Number.isFinite(Number(gt.year))) return ResponseUtil.error(res, 'spacetime 缺省且模板档无游戏钟——请显式传 spacetime.year', 400);
      sp = { year: gt.year, month: gt.month ?? 1, day: gt.day ?? 1, ...(gt.hour != null ? { hour: gt.hour } : {}) };
    }
    const rosterFacts = require('../services/rosterFactsService');
    const r = await rosterFacts.recordRosterEntry({
      gameId: f.gameId, factionId: String(f._id),
      personId: String(personId),
      personType: personType === 'playerCharacter' ? 'playerCharacter' : 'character',
      summary: String(summary || ''),   // ★千目凝珠的思路：作者的原文就是珠的话（直给优先）
      origin: String(origin || ''), broughtBy: String(broughtBy || ''), role: String(role || ''),
      kind: kind || 'join', spacetime: sp, ageTag: ageTag || null,
      saveId: String(saveId), userId: req.userId || null
    });
    if (!r.ok) return ResponseUtil.error(res, `名册记录失败：${r.reason}`, r.reason === 'kind_invalid' ? 400 : 500);
    return ResponseUtil.success(res, { entryId: r.entryId, duplicate: !!r.duplicate, spacetime: sp });
  } catch (e) {
    Logger.error('[Factions] 名册记录失败:', e.message);
    return ResponseUtil.error(res, '名册记录失败', 500);
  }
});

module.exports = router;
