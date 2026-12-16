// relationNetService — 势力=关系网聚合（TD-20260908-FACTIONREL·S4·74宪法第六条·读侧零写）
// 哲学锚：势力的过去会记住角色的过去（会典74第六条·势力互补）——势力是各角色关系网的上层聚合（父层）。
// ★读侧派生视图：只读 Faction(relationalFlags/leaderId/memberIds) + Character(name/factionRole/relationshipTags)
//   · 不写任何新持久化字段 · 不建全局关系表 · 不编造关系（只汇聚已存在的）· 用名非ID（铁律）。
// ★单入口（R6）：观测台/路由聚合一律走本服务，禁旁路直查。
// 失败降级（宁缺勿破）：聚合失败/无数据 → 返回空数组 · 不阻塞调用方（观测台/路由）。
const Logger = require('../utils/logger');

/**
 * 势力关系网聚合（单入口·读侧）
 * @param {Object} p - { gameId, saveId? }
 * @returns {Promise<Array>} [{ factionId, factionName, factionType, leader:{name,role},
 *   members:[{name, role, relationshipTags:[{tag,targetCharName,detail}]}],
 *   identityBridges:[{name, bridgeFactionName}], relations:[relationalFlags] }]
 */
async function getFactionRelationNet({ gameId, saveId = null }) {
  try {
    if (!gameId) return [];
    const { Faction, Character } = require('../models');

    // ① 势力（relationalFlags/leaderId/memberIds/factionType/memberRoles 谱系）
    const factions = await Faction.find({ gameId }).select('_id name factionType leaderId memberIds relationalFlags memberRoles isRogueCollective').lean();
    if (!factions.length) return [];

    // ② 一次性取齐相关角色（用名非ID：targetCharId→targetCharName）
    const allCharIds = [];
    for (const f of factions) {
      if (f.leaderId) allCharIds.push(String(f.leaderId));
      for (const m of (f.memberIds || [])) allCharIds.push(String(m));
      for (const rel of (f.relationalFlags || [])) {
        // targetFactionId 是势力——目标角色若是 char_ 才收（关系对的目标是势力·不混入角色）
      }
    }
    const chars = await Character.find({ _id: { $in: allCharIds } })
      .select('_id name factionRole factionId relationshipTags factionTitle').lean();
    const charById = new Map(chars.map(c => [String(c._id), c]));

    // 身份桥：跨势力角色的启发式检出（该角色是一势力 leader/member，其 relationshipTags 目标属另一势力）
    // TD-FACTIONREL-RANK-OBS 增补（雷 2026-09-10「要带上桥因·不然后面还会产生误解」）：
    // 桥必须带**桥因**——viaTag(关系标签) + viaTargetName(指向的角色) + viaDetail(细节)，
    // 否则读者会误以为"这俩势力凭什么有桥？是不是数据残留？"（雷实测误解即此）。
    const factionNameOfId = new Map(factions.map(f => [String(f._id), f.name]));
    const bridgesByChar = new Map(); // charId -> [ {bridgeFactionName, viaTag, viaTargetName, viaDetail} ]
    for (const f of factions) {
      const myName = f.name;
      // 去重：首领常同时在 memberIds 里 → 同一角色只处理一次（防桥重复）
      const mids = [...new Set([String(f.leaderId || ''), ...(f.memberIds || []).map(String)].filter(Boolean))];
      for (const mid of mids) {
        const ch = charById.get(mid);
        if (!ch) continue;
        for (const rt of (ch.relationshipTags || [])) {
          const target = charById.get(String(rt.targetCharId || ''));
          if (target && target.factionId) {
            const targetFactionName = factionNameOfId.get(String(target.factionId));
            // 目标属另一势力 → 身份桥（此角色连通本势力与他势力）·携桥因
            if (targetFactionName && targetFactionName !== myName) {
              const list = bridgesByChar.get(mid) || [];
              const entry = {
                name: ch.name || '（角色已佚）',                                    // E 批·GAP-7：用名非ID 破口修复——禁 ID 片段兜底
                bridgeFactionName: targetFactionName,
                viaTag: rt.tag || '',                                              // 桥因·关系标签（用名非ID）
                viaTargetName: target.name || '（角色已佚）',                       // 桥因·指向的角色名
                viaDetail: String(rt.detail || '').slice(0, 80)                    // 桥因·关系细节（截断·可读）
              };
              // 同桥（同势力+同因+同目标）只记一次
              const dup = list.some((x) => x.bridgeFactionName === entry.bridgeFactionName && x.viaTag === entry.viaTag && x.viaTargetName === entry.viaTargetName);
              if (!dup) list.push(entry);
              bridgesByChar.set(mid, list);
            }
          }
        }
      }
    }

    // ③ 组装父层视图
    const result = factions.map((f) => {
      const leader = (() => {
        const c = f.leaderId ? charById.get(String(f.leaderId)) : null;
        return { name: c ? c.name : '', role: 'leader', title: c?.factionTitle || '' };  // TD-FACTIONREL-RANK-OBS：首领称号（用名非ID）
      })();
      const members = (f.memberIds || [])
        .filter((mid) => String(mid) !== String(f.leaderId || ''))
        .map((mid) => {
          const c = charById.get(String(mid));
          const relTags = (c && Array.isArray(c.relationshipTags)) ? c.relationshipTags.map((rt) => {
            const target = rt.targetCharId ? charById.get(String(rt.targetCharId)) : null;
            return {
              tag: rt.tag || '',
              targetCharName: (target && target.name) || '（角色已佚）', // 用名非ID（E 批·GAP-7：禁 ID 片段兜底）
              detail: rt.detail || ''
            };
          }) : [];
          return { name: c ? c.name : '（角色已佚）', role: c?.factionRole || 'member', title: c?.factionTitle || '', relationshipTags: relTags };
        });
      return {
        factionId: String(f._id),
        factionName: f.name,
        factionType: f.factionType || '',
        isRogueCollective: !!f.isRogueCollective,   // TD-FACTIONREL-A：散修=无中心势力（面板呈现用）
        leader,
        members,
        // TD-FACTIONREL-RANK-OBS：势力谱系（称号链·数组顺序即尊卑序·用名非ID）
        memberRoles: (f.memberRoles || []).map((r) => ({ name: r.name || '', meaning: r.meaning || '', ordinal: r.ordinal || '' })),
        identityBridges: (f.memberIds || []).map(String).filter((mid) => bridgesByChar.has(mid)).flatMap((mid) => bridgesByChar.get(mid)),
        relations: (f.relationalFlags || []).map((rel) => ({
          ...rel,
          targetFactionName: rel.targetFactionId ? (factionNameOfId.get(String(rel.targetFactionId)) || '（势力已佚）') : '' // 用名非ID（E 批·GAP-7：禁 ID 片段兜底）
        }))
      };
    });

    // 埋点（生产·用名非ID·静默·含谱系/称号数）
    try {
      const { probe } = require('../utils/probeLogger');
      const n = result.length;
      const info = result.map((f) => {
        const titled = (f.members || []).filter((m) => m.title).length + ((f.leader && f.leader.title) ? 1 : 0);
        return `${f.factionName}:成员${f.members.length} 关系${(f.relations || []).length} 桥${(f.identityBridges || []).length} 谱系${(f.memberRoles || []).length} 称号${titled}`;
      }).join(' ');
      probe('relationNet-聚合', `gameId=${gameId} 势力=${n} ${info}`);
    } catch (_) { /* 埋点静默 */ }

    return result;
  } catch (e) {
    Logger.warn('[RelationNet] 势力关系网聚合失败（降级·不阻塞）:', e.message);
    return [];
  }
}

module.exports = { getFactionRelationNet };
