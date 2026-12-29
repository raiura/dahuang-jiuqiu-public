/**
 * npcPeerSegmentService —— NPC 认知面「同场者 + 她认识的人」两段（乙-1 / 乙-2）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 由来（2026-11-19 · INV-20261119-RELPEER · RELDATA 续）：
 *   雷实测「银蕊不知道林婉的身份」+ 追问「同场 NPC 能意识到对方么」⇒ 注入源体检两结论：
 *   ①**静默同场洞**：两人同场但无对话/无事件 ⇒ 各自独白里没有「谁在身边」（事件驱动的代价）；
 *   ②**身份不入段洞**：名字出现在叙事里，但**身份/关系**从不进 prompt。
 *   ⇒ 本模块补两段（**只读不写**·空则不出·照玩家关系网 PC-3 / playerRelationService 成法）：
 *     · 乙-1【此刻在场】——她所在场景（`presenceScene` 人锚·M18 每辰呼吸写）的其他角色 名（头衔）
 *     · 乙-2【她认识的人】——她自己的 `relationshipTags` → `tag→对方名：detail`（同构玩家关系行）
 *
 * 纪律：
 *   ★**零新造判定**：在场只用 `characterStates[cid].presenceScene` 现成权威（不重算日程/位移）。
 *   ★**用名非 ID**：未解析到名字的条目**丢弃不呈现**（同 playerRelationService:83「不裸输出 id」）。
 *   ★**空则不出**：两段各自无内容返回 []（L1 空段纪律·不写空壳）。
 *   ★**失败静默**：任何异常降级为空段 + 针（不阻塞主链·同族成法）。
 *   ★**排除自己与玩家角色**：玩家在场由【对话气血】/【玩家说】表达，不重复列。
 *   ★**可回滚**：本模块单口；摘掉两处调用即恢复原行为（调用方各一行）。
 * ═══════════════════════════════════════════════════════════════════════════
 */
'use strict';

const Logger = require('../utils/logger');

const LINE = '  · ';

function _probe(msg) {
  try { require('../utils/probeLogger').probe('同场-注入', msg); } catch (_) { /* 埋点静默 */ }
}

/**
 * 乙-2：她自己 relationshipTags → 关系行（同构 playerRelationService.buildLines）
 * @param {{character?:Object}} p
 * @returns {Promise<Array<String>>}
 */
async function buildRelationLines({ character } = {}) {
  const tags = Array.isArray(character?.relationshipTags) ? character.relationshipTags : [];
  if (!tags.length) return [];
  const ids = [...new Set(tags.map(t => String(t?.targetCharId || '')).filter(Boolean))];
  const nameMap = new Map();
  try {
    const resolver = require('./entityRefResolver');
    const refs = await resolver.resolveMany(ids);
    for (const [id, ref] of refs) { if (ref && ref.name) nameMap.set(String(id), ref.name); }
  } catch (e) {
    Logger.warn('[NpcPeer] 关系目标名解析失败（降级·未解析条目不呈现）:', e.message);
  }
  const lines = [];
  for (const t of tags) {
    const nm = nameMap.get(String(t?.targetCharId || ''));
    if (!nm) continue;                                   // 用名非 ID（同 PC-3 纪律）
    const tag = String(t.tag || '').trim();
    const detail = String(t.detail || '').trim();
    lines.push(`${LINE}${tag ? tag + '→' : ''}${nm}${detail ? '：' + detail : ''}`);
  }
  return lines;
}

/**
 * ★TD-20261228-REL-EVENT-FACTION-FLESH（件②a）：纯关系段（供导演/standard【角色感知】渲染）——
 *   与 buildRelationLines 同源；段头不带「她/他」代词（「你」指本角色块主人，与【同宗名册】同构）；
 *   不带【此刻在场】（导演已有在场角色块）。空则返回 ''。
 *   ★思考层已由修复后的 peerSegment 承载【她认识的人】，material 不再拼本段（防同 prompt 双份）。
 * @param {{character?:Object}} p
 * @returns {Promise<String>}
 */
async function buildRelationSegment({ character } = {}) {
  let rels = [];
  try { rels = await buildRelationLines({ character }); } catch (_) { rels = []; }
  if (!rels.length) return '';
  return `【认识的人】—— 你认识的人与你与他们的关系\n${rels.join('\n')}`;
}

/**
 * 乙-1：同场者行（presenceScene 人锚·排除自己与玩家角色·无场景/无同场者返回 []）
 * @param {{saveId:string, gameId?:string, selfCharacterId:string, sceneId?:string}} p
 * @returns {Promise<Array<String>>}
 */
async function buildPeerPresenceLines({ saveId, gameId, selfCharacterId, sceneId, presentCharacterIds = null } = {}) {
  if (!saveId || !selfCharacterId) return [];
  const hasExplicit = Array.isArray(presentCharacterIds) && presentCharacterIds.length > 0;
  if (!hasExplicit && !sceneId) return [];
  try {
    const { UserSave, Character } = require('../models');
    const sv = await UserSave.findById(saveId).select('data.characterStates data.userCharacter').lean();
    const states = (sv && sv.data && sv.data.characterStates) || {};
    const playerCharId = String((sv && sv.data && sv.data.userCharacter && sv.data.userCharacter.characterId) || '');
    const peerIds = [];
    if (hasExplicit) {
      // ★同源路径（2026-12-29）：调用方已按位置权威解析好的导演同批在场名单，零重算位置、不受人锚呼吸时差影响
      for (const rawId of presentCharacterIds) {
        const cid = String(rawId || '');
        if (!cid) continue;
        if (cid === String(selfCharacterId)) continue;
        if (playerCharId && cid === playerCharId) continue;
        if (!peerIds.includes(cid)) peerIds.push(cid);
      }
    } else {
      for (const [cid, st] of Object.entries(states)) {
        if (!st || typeof st !== 'object') continue;
        if (String(cid) === String(selfCharacterId)) continue;         // 排除自己
        if (playerCharId && String(cid) === playerCharId) continue;    // 排除玩家（另有段表达）
        if (String(st.presenceScene || '') !== String(sceneId)) continue;
        peerIds.push(String(cid));
      }
    }
    if (!peerIds.length) return [];
    const chars = await Character.find({ $or: [{ characterId: { $in: peerIds } }, { _id: { $in: peerIds } }] })
      .select('characterId name factionTitle')
      .lean().catch(() => []);
    const byId = new Map(chars.map(c => [String(c.characterId), c]));
    const lines = [];
    for (const cid of peerIds) {
      const c = byId.get(cid);
      if (!c || !c.name) continue;                                  // 未解析到名字 ⇒ 不裸 id
      const title = String(c.factionTitle || '').trim();
      lines.push(`${LINE}${c.name}${title ? '（' + title + '）' : ''}`);
    }
    return lines;
  } catch (e) {
    Logger.warn('[NpcPeer] 同场者读取失败（降级空段·不阻塞）:', e.message);
    return [];
  }
}

/**
 * 组装两段完整文本（供 prompt 拼接）
 * @param {{character?:Object, saveId?:string, gameId?:string, selfCharacterId?:string, sceneId?:string, selfName?:string}} p
 * @returns {Promise<string>} 两段各自空则不出；整体无内容返回 ''
 */
async function buildNpcPeerSegment({ character, saveId, gameId, selfCharacterId, sceneId, selfName = '', presentCharacterIds = null } = {}) {
  const hasExplicit = Array.isArray(presentCharacterIds) && presentCharacterIds.length > 0;
  let peers = [];
  let rels = [];
  try { peers = await buildPeerPresenceLines({ saveId, gameId, selfCharacterId, sceneId, presentCharacterIds }); } catch (_) { peers = []; }
  try { rels = await buildRelationLines({ character }); } catch (_) { rels = []; }
  const parts = [];
  if (peers.length) {
    let peerSec = `【此刻在场】—— 此刻与你同在一处的人\n${peers.join('\n')}`;
    // 仅在显式同源名单路径附加守界句（旧 presenceScene 路径与既有测试逐字不变）：
    // 治「名字不熟/不在 relationshipTags 里」被模型误判成「此人不在场/没这个人」
    if (hasExplicit) peerSec += '\n（以上名字都是你此刻确实看得见、正与你同处一地的人；对其中某个名字不熟只说明你与他未深交，绝不可因此说这里没有这个人。）';
    parts.push(peerSec);
  }
  if (rels.length) parts.push(`【她认识的人】—— 你认识的人与你与他们的关系\n${rels.join('\n')}`);
  // 针：段=出/不出 行数=…（谁会发现「有标签却不进 prompt」——本针）
  _probe(`角色=${selfName || selfCharacterId || '-'} 场景=${sceneId ? '有' : '无'} 同场=${peers.length} 关系=${rels.length} 段=${parts.length ? '出' : '不出'}`);
  return parts.length ? '\n' + parts.join('\n') : '';
}

module.exports = { buildPeerPresenceLines, buildRelationLines, buildRelationSegment, buildNpcPeerSegment };
