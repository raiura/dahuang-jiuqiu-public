/**
 * @file backend/services/factionPanelService.js
 * @description 主页面势力面板·玩家视角三闸门（TD-MAINFACTION-20260910·雷 2026-09-10 定音·接口优先）
 *
 * 哲学锚：DESIGN-20260910-INTELSPREAD（情报传播与三层潜龙珠·dingyined）——
 *   **不做权限判断，做「情报传播」判定**（未被告知者不知·未闻名者无名）：
 *     甲·世界公开（世人皆知）：势力名 / 类型 / 首领名号 / 明面关系（relationType + targetFactionName）
 *     乙·组织细节（我方全给·他方仅一般结构）：谱系 memberRoles / 成员称号 title
 *     丙·经历关系（须经历·被告知）：关系内情 constraints / 身份桥 identityBridges
 *   —— 主页面=玩家视角（非全知）；观测台=上帝视角（view=god·全量对照）。
 *
 * 单入口（R6）：内部一律复用 relationNetService.getFactionRelationNet()，**禁旁路直查**；
 *   本服务只在其输出之上做**视角过滤包装**（不改其既有输出形状·只增不删）。
 * 读侧零写：只读 UserSave（判「我方」）+ Faction/Character（经 relationNetService），不写任何集合。
 * 失败降级（宁缺勿破）：无 gameId / 无玩家角色 / 聚合失败 → 空面板或全公开层·不阻塞调用方。
 */
const Logger = require('../utils/logger');

/** 甲层·明面关系允许外露的字段（丙层 constraints 不在其中·见 _visibleRelations 的 TODO 扩展口） */
const PUBLIC_RELATION_KEYS = ['relationType', 'targetFactionName', 'strength'];

/**
 * PC-1（TD-PLAYERCHAR-PC1）消费针：`玩家-势力落档-读`
 *   用途：**实证乙层 self 生产可达**（针响即证·沿实测 skill「条件针·无态不记」）。
 *   纪律：用名非ID（factionId → Faction.name）·失败静默·命中才记（散修/未命中=无态不记）。
 * @param {Object} p - { saveId, level(1|2), factionId }
 */
async function _probeResolveHit({ saveId, level, factionId }) {
  try {
    const { Faction } = require('../models');
    const f = await Faction.findById(factionId).select('name').lean();
    const { probe } = require('../utils/probeLogger');
    probe('玩家-势力落档-读', `saveId=${saveId} 命中级=${level} 我方=${(f && f.name) || '无'}`);
  } catch (_) { /* 埋点静默 */ }
}

/**
 * 我方势力判定：saveId → 玩家角色 factionId（用名非ID·读侧零写）
 *
 * 判定链（宁缺勿滥：判错=误授谱系/称号·违非全知律，故**不按角色名猜测**）：
 *   ① UserSave.data.userCharacter.factionId（V3 存档角色卡·Schema strict:false 可承载）
 *   ② 回退：data.userCharacter.characterId → Character.factionId（玩家角色若镜像进 Character 集合）
 *   ③ 皆无（散修/未入势力）→ null
 *
 * PC-1（2026-09-10）后 ① 生产可达：UserCharacter 具 factionId 三字段 + toV3Format 透传 + 建档/编辑白名单透传。
 *
 * @param {Object} p - { gameId, saveId }
 * @returns {Promise<string|null>} 我方势力 _id（String 化）或 null
 */
async function _resolveMyFactionId({ gameId, saveId = null }) {
  if (!saveId) return null;
  try {
    const { UserSave, Character } = require('../models');
    const save = await UserSave.findById(saveId).select('gameId data.userCharacter').lean();
    if (!save) return null;
    // 存档与面板 gameId 不一致（跨书档案）→ 不给「我方」（防错认他界势力）
    if (gameId && save.gameId && String(save.gameId) !== String(gameId)) return null;

    const uc = (save.data && save.data.userCharacter) || null;
    if (!uc) return null;

    if (uc.factionId) {                              // ① 存档角色卡直载（PC-1 后为主径）
      const fid = String(uc.factionId);
      await _probeResolveHit({ saveId, level: 1, factionId: fid });
      return fid;
    }

    if (uc.characterId) {                            // ② 回查角色集合（镜像态）
      const c = await Character.findById(uc.characterId).select('factionId').lean();
      if (c && c.factionId) {
        const fid = String(c.factionId);
        await _probeResolveHit({ saveId, level: 2, factionId: fid });
        return fid;
      }
    }
    return null;                                     // ③ 散修/未入势力（无态不记针）
  } catch (e) {
    Logger.warn('[FactionPanel] 我方势力判定失败（降级·按全公开层处理）:', e.message);
    return null;
  }
}

/**
 * 甲层·明面关系整形（世人皆知部分）
 * 只保留 甲层 三键；**丙层 constraints（关系内情·如「碍于大荒神朝」）在 view=player 下一律剥离**。
 */
function _visibleRelations(relations = []) {
  return (relations || []).map((rel) => {
    const out = {};
    for (const k of PUBLIC_RELATION_KEYS) out[k] = (rel && rel[k] !== undefined) ? rel[k] : (k === 'strength' ? 0 : '');
    return out;
  });
}

/**
 * 三闸门整形（单势力）
 * @param {Object} net - relationNetService 输出条目（原样·不改）
 * @param {Object} p - { myFactionId, isGod, gate? } —— gate = intelSpreadService.getIntelGate 输出（TD-INTELSPREAD-A 通水·乙层判定源）
 */
function _shapePanelFaction(net, { myFactionId, isGod, gate = null }) {
  const isSelf = !!myFactionId && net.factionId === String(myFactionId);
  const visibility = isSelf ? 'self' : 'public';

  // view=god（观测台对照）→ **全量透传**（同 /api/factions/relation-net·含 identityBridges 与 constraints）
  if (isGod) return { ...net, visibility };

  // 乙层闸门（TD-INTELSPREAD-A·INTELSPREAD §三）：他方放行条件 = 世人皆知（大势收录）∨ 经历而知（玩家珠串有过）
  const worldKnown = !!(gate && gate.worldKnown);
  const experienced = !!(gate && gate.experienced);

  // ── view=player：玩家视角三闸门 ──
  return {
    factionId: net.factionId,
    factionName: net.factionName,          // 甲·世界公开
    factionType: net.factionType,          // 甲
    isRogueCollective: !!net.isRogueCollective,   // 甲·散修标记（前端呈现「观众席」空态用）
    leader: {                              // 甲·首领名号（世人皆知）
      name: (net.leader && net.leader.name) || '',
      title: (net.leader && net.leader.title) || ''
    },
    // 乙·组织细节·谱系：
    //  我方势力 → 全给（visibility:'self'·数组顺序即尊卑序）
    //  他方势力 → 乙层闸门（TD-INTELSPREAD-A 落闸）：worldKnown ∨ experienced → 放行（称号存在可传闻）；
    //    两者皆无 → 保持 []（未闻名者无名）。
    memberRoles: isSelf ? (net.memberRoles || []) : ((worldKnown || experienced) ? (net.memberRoles || []) : []),
    // 乙·成员称号：我方给 {name,title}；他方**身份绑定须经历**（甲乙两层分离·INTELSPREAD I-6）——
    //  experienced → 给 title；否则只给 name（听说过有这个人，不知道是谁）。
    members: (net.members || []).map((m) => (isSelf
      ? { name: m.name, title: m.title || '' }
      : (experienced ? { name: m.name, title: m.title || '' } : { name: m.name }))),
    // 甲·明面关系（丙层 constraints 在此剥离；members 的 relationshipTags 同属丙层经历关系·面板形状不含）
    relations: _visibleRelations(net.relations),
    // 丙·经历关系：identityBridges（身份桥·谁和谁有旧）view=player 下**整键不给**
    //  ★TODO 扩展口②（丙层·经历闸门·等三层潜龙珠 TL 批接入）：按「玩家是否经历过该桥」
    //    逐桥放行——入参形如 _gateBridges({ net, playerBeads }) → identityBridges[]（默认 []）。
    visibility
  };
}

/**
 * 主页面势力面板（玩家视角三闸门·单入口聚合 + 视角过滤）
 * @param {Object} p - { gameId, saveId?, view? }
 * @param {String} p.gameId - 世界 id（必填）
 * @param {String} [p.saveId] - 存档 id（判「我方」；缺省=全公开层）
 * @param {String} [p.view] - 'player'（默认·三闸门）| 'god'（全量·观测台对照）
 * @returns {Promise<{myFactionId: string|null, factions: Array}>}
 */
async function getFactionPanel({ gameId, saveId = null, view = 'player' } = {}) {
  const empty = { myFactionId: null, factions: [] };
  try {
    if (!gameId) return empty;

    const isGod = String(view).toLowerCase() === 'god';

    // ★单入口（R6·禁旁路）：聚合一律走 relationNetService
    const { getFactionRelationNet } = require('./relationNetService');
    const net = await getFactionRelationNet({ gameId, saveId });
    if (!Array.isArray(net) || !net.length) return empty;

    // 我方势力判定（god 亦标出·便于观测台对照；god 不过闸门）
    const myFactionId = await _resolveMyFactionId({ gameId, saveId });

    // TD-INTELSPREAD-A：他方势力的情报闸门判定源（乙层落闸·god 不过闸不查）
    let gates = {};
    if (!isGod) {
      const { getIntelGate } = require('./intelSpreadService');
      const others = net.filter((x) => String(x.factionId) !== String(myFactionId || ''));
      const results = await Promise.all(others.map((x) => getIntelGate({
        gameId,
        saveId,
        factionName: x.factionName,
        memberNames: (x.members || []).map((m) => m.name).filter(Boolean)
      })));
      others.forEach((x, i) => { gates[String(x.factionId)] = results[i]; });
    }

    const factions = net.map((f) => _shapePanelFaction(f, { myFactionId, isGod, gate: gates[String(f.factionId)] || null }));

    // 埋点（生产·用名非ID·静默）：gameId=.. view=.. 我方=<势力名> 势力=N 自势力=n 公开=n
    try {
      const { probe } = require('../utils/probeLogger');
      const selfCount = factions.filter((f) => f.visibility === 'self').length;
      const myName = (factions.find((f) => f.visibility === 'self') || {}).factionName || '无';
      probe('势力-面板', `gameId=${gameId} view=${isGod ? 'god' : 'player'} 我方=${myName} 势力=${factions.length} 自势力=${selfCount} 公开=${factions.length - selfCount}`);
      // TD-INTELSPREAD-A 消费侧针：情报闸门读数（他方=N 闻名放行=n 经历放行=n）
      if (!isGod) {
        const gateVals = Object.values(gates);
        const wk = gateVals.filter((g) => g && g.worldKnown).length;
        const ex = gateVals.filter((g) => g && g.experienced).length;
        probe('情报-闸门', `gameId=${gameId} 他方=${gateVals.length} 闻名=${wk} 经历=${ex}`);
      }
    } catch (_) { /* 埋点静默 */ }

    return { myFactionId: myFactionId || null, factions };
  } catch (e) {
    Logger.warn('[FactionPanel] 势力面板生成失败（降级·不阻塞）:', e.message);
    return empty;
  }
}

// PC-1（TD-PLAYERCHAR-PC1）：_resolveMyFactionId 一并导出供测试直调（断言"命中第一级"）——
// 只增导出·判定逻辑零改动（getFactionPanel 仍是唯一生产入口）
module.exports = { getFactionPanel, _resolveMyFactionId };
