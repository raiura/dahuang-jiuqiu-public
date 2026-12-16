/**
 * P6-A/B · NPC 空间认知卡（只读）
 *
 * 目标（雷 2026-10-28 定音）：
 *   · 用 NPC 自己的 currentLocation（不是玩家格）；
 *   · 【所在】地址链；
 *   · 【近处】0/1 邻接，limit 8；
 *   · 【本丘】12 辰常驻；
 *   · 目标成本 0/1/12/360 按需；
 *   · 不注入全 77。
 *
 * 数据源全部已有：SceneTopologyService.parentRefChain / buildAdjacentPlaces /
 * getReachableByCost / resolveMoveCost。无 Schema/数据写。
 */
const SceneTopologyService = require('./sceneTopologyService');

// ★M13（2026-11-01 雷定音）：同丘改名为【本丘】——"同丘"听着像"附近"，实际该档 100% 是 12 辰（跨镇=约一日）。
//   ★选"本丘"不选含时间词的名的理由：①该行还要按档分组打"约一日："，名字带"一日"会重复 ②"丘"是大荒真实层级（九丘）。
//   ★改名只需改这一处（生产侧唯一落点）；消费侧 regex 与测试断言同步（见 dialoguePromptBuilder + 三个测试档）。
const HILL_LABEL = '【本丘】';
const { probe } = require('../utils/probeLogger');

const NEAR_LIMIT = 8;
const SAME_HILL_COST = 12;

function _leafId(id) {
  const s = String(id || '').trim();
  if (!s) return '-';
  const parts = s.split('/').filter(Boolean);
  return parts[parts.length - 1] || s;
}
function isEnabled() {
  return String(process.env.P6_SPATIAL_COGNITION || '1') !== '0';
}

function nameOf(doc, fallbackId) {
  return String((doc && (doc.sceneName || doc.sceneId)) || fallbackId || '').trim();
}

/** ★M11-甲：探针用名（纯内存，零查询）——`名（尾段）`；无 idx 名 ⇒ `?（尾段）`；无 idx ⇒ 仅尾段 */
function sceneLabel(id, idx) {
  const tail = _leafId(id);
  const doc = idx && typeof idx.get === 'function' ? idx.get(String(id || '')) : null;
  const nm = doc && String(doc.sceneName || '').trim();
  return nm ? `${nm}（${tail}）` : (idx ? `?（${tail}）` : tail);
}

function fmtItem(item) {
  // ★TD-20261030-SPACE-B2（M3）：时档认知词（0→几步路/1→约一辰/12→约一日/360→月余）；null ⇒ 整条不出
  const cost = (item && (item.totalTimeCost ?? item.cost));
  const text = SceneTopologyService.costText(cost);
  if (!text) return '';
  return `${item.sceneName || item.sceneId}（${text}）`;
}
/** ★M8-1（2026-10-31）：【本丘】按档分组压缩（雷选甲案）
 *  档序 几步路→约一辰→半日→约一日→月余；组内「、」组间「｜」；
 *  每组 >6 ⇒ 前 6 名 + 「…等 N 处」（N=该组总数·计数守恒）；≤6 全列；costText null ⇒ 该条不出。
 */
function fmtHillGroups(items) {
  const order = ['几步路', '约一辰', '半日', '约一日', '月余'];
  const groups = new Map();
  for (const it of (Array.isArray(items) ? items : [])) {
    const text = SceneTopologyService.costText(it && (it.totalTimeCost ?? it.cost));
    if (!text) continue;   // 保持 fmtItem 的 '' 语义：无认知词 ⇒ 整条不出
    const name = String((it && (it.sceneName || it.sceneId)) || '').trim();
    if (!name) continue;
    if (!groups.has(text)) groups.set(text, []);
    groups.get(text).push(name);
  }
  const parts = [];
  for (const text of order) {
    const names = groups.get(text);
    if (!names || !names.length) continue;
    const n = names.length;
    parts.push(`${text}：${n > 6 ? `${names.slice(0, 6).join('、')}…等 ${n} 处` : names.join('、')}`);
  }
  return parts.join('｜');
}

/**
 * @param {Object} p
 * @param {String} p.gameId
 * @param {Object} p.character - Character lean/doc；读 runtimeState.currentLocation
 * @param {Object} [p.sceneContext] - 玩家场景上下文（只作 fallback）
 * @param {Map} [p.index] - 测试注入；缺省走 SceneTopologyService
 * @returns {Promise<{sceneId:String, address:String, near:Array, sameHill:Array, scheduleTarget:Object|null, card:String}|null>}
 */
async function buildForNpc({ gameId, character, sceneContext = {}, index = null, scheduleTarget = null } = {}) {
  if (!isEnabled() || !gameId || !character) return null;
  // ★P0-1：优先用对话链已裁决的 presenceLocation（档内位移权威）；不再回落玩家格。
  // ★B-0（2026-10-29）：**非在场依据**（账D=计划镜像，滞后≥1辰）——下方 runtimeState.currentLocation
  //   只作 presenceLocation 缺失时的**展示兜底**（空间认知卡），不得拿它判"此刻在不在场"。
  const npcSceneId = String(
    character.presenceLocation ||
    (character.runtimeState && character.runtimeState.currentLocation) || ''
  ).trim();
  if (!npcSceneId) {
    try { probe('P6-到她', `角色=${character.characterName || character.name || character._id || '-'} 她格=- 玩家格=${_leafId(sceneContext && sceneContext.sceneId)} 辰=- 给=false 原因=unknown`); } catch (_) { /* 埋点静默 */ }
    return null;
  }

  let idx = index;
  try {
    idx = idx || await SceneTopologyService._loadSceneIndex(gameId);
  } catch (_) { idx = null; }
  if (!idx || typeof idx.get !== 'function') return null;
  const selfDoc = idx.get(npcSceneId);
  if (!selfDoc || !Number.isInteger(selfDoc.depth) || selfDoc.depth < 4) return null;

  const chain = SceneTopologyService.parentRefChain(npcSceneId, idx);
  const address = chain && chain.length
    ? chain.slice().reverse().map(d => nameOf(d, d.sceneId)).join(' · ')
    : nameOf(selfDoc, npcSceneId);

  // ★M7（2026-10-30）：近处/同丘统一走 `buildReachScope`（投影那一半）；
  //   卡形状/段位/顺序不变；【近处】仍 NEAR_LIMIT=8 截断；【本丘】= nearby − near（不重复）。
  let near = [];
  const nearScopeIds = new Set();
  try {
    const nearScope = await SceneTopologyService.buildReachScope({ gameId, sceneId: npcSceneId, tier: 'near', index: idx });
    // ★M8-2（雷选甲案）：【近处】排除**祖先链本尊**（保留后代）；★排除必须在 slice 之前；
    //   ★nearScopeIds 保持 nearScope.places **全量**（不随排除变化）⇒ 祖先不会掉进【本丘】。
    const selfDepth = Number.isInteger(selfDoc.depth) ? selfDoc.depth : null;
    const ancestorIds = new Set((chain || [])
      .filter(d => d && Number.isInteger(d.depth) && (selfDepth === null || d.depth < selfDepth))
      .map(d => String(d.sceneId)));
    for (const p of nearScope.places) nearScopeIds.add(String(p.sceneId));
    near = nearScope.places
      .filter(p => !ancestorIds.has(String(p.sceneId)))
      .slice(0, NEAR_LIMIT)
      .map(p => ({
        sceneId: p.sceneId,
        sceneName: p.sceneName,
        totalTimeCost: p.costChen,
      }));
  } catch (_) { near = []; }

  // 同丘：nearby − near（★不重复出现；不含 360）
  let sameHill = [];
  try {
    const nearbyScope = await SceneTopologyService.buildReachScope({ gameId, sceneId: npcSceneId, tier: 'nearby', index: idx });
    sameHill = nearbyScope.places
      .filter(p => !nearScopeIds.has(String(p.sceneId)))
      .map(p => ({
        sceneId: p.sceneId,
        sceneName: p.sceneName,
        totalTimeCost: p.costChen,
        costText: p.costText
      }));
  } catch (_) { sameHill = []; }

  // P6-B：NPC 日程/意图目标（优先 caller 传入；生产形状 = CharacterSchedule.baseSchedule[hour]）
  let target = null;
  try {
    if (scheduleTarget && idx.get(String(scheduleTarget))) {
      target = String(scheduleTarget);
    } else {
      const hour = sceneContext?.gameTime?.hour;
      const base = character.schedule && character.schedule.baseSchedule;
      if (base) {
        const entry = typeof base.get === 'function' ? base.get(String(hour)) : base[String(hour)];
        if (entry && entry.location) target = String(entry.location).trim();
      } else {
        // 仅测试/旧形状：Character.schedule.entries（生产为空，P3 已证实）
        const entries = character.schedule && Array.isArray(character.schedule.entries) ? character.schedule.entries : [];
        const entry = entries.find(e => Number(e.hour) === Number(hour) && e.location);
        if (entry) target = String(entry.location || '').trim();
      }
      // 意图口：nextScheduledAction 无生产写入者，仅在它本身就是可解析 sceneId 时用
      if (!target) {
        const nextAction = character.runtimeState && character.runtimeState.nextScheduledAction
          ? String(character.runtimeState.nextScheduledAction).trim() : '';
        if (nextAction && idx.get(nextAction)) target = nextAction;
      }
    }
    if (target && target !== npcSceneId) {
      const cost = await SceneTopologyService.resolveMoveCost(npcSceneId, target, { gameId, index: idx, silent: true });
      if (cost !== null && cost !== undefined) {
        scheduleTarget = {
          sceneId: target,
          sceneName: nameOf(idx.get(target), target),
          totalTimeCost: cost
        };
      } else {
        scheduleTarget = null;
      }
    } else {
      scheduleTarget = null;
    }
  } catch (_) { scheduleTarget = null; }

  const lines = [`【所在】${address}`];
  const nearItems = near.map(fmtItem).filter(Boolean);
  if (nearItems.length) lines.push(`【近处】${nearItems.join('｜')}`);
  // ★M8-1：分组压缩（单行）；无条目/无认知词 ⇒ 整段不出
  const hillText = fmtHillGroups(sameHill);
  if (hillText) lines.push(`${HILL_LABEL}${hillText}`);
  if (scheduleTarget) lines.push(`【日程去向】${scheduleTarget.sceneName}（${scheduleTarget.totalTimeCost}辰）`);
  // ★B-4（2026-10-30 雷令）· **可及注入**：让"她"知道"你到她那里要几辰"——新增一行 `【到你那】<N>辰`。
  //   六条全满足才出（缺一 ⇒ 整行不出，宁缺不编）：
  //   ①她位置已知（本函数既有取法·不改）②玩家场景已知（sceneContext.sceneId）
  //   ③两者不同（同场景不出）④resolveMoveCost(她格→玩家格) 可解析
  //   ⑤cost ≤ 12（近处/同丘级）；★cost=360 跨丘不出（会典 74 第七条「知无涯言有闸」：跨丘她不该知道你在哪）
  //   ⑥任一不满足 ⇒ 不出行。计价复用既有 SceneTopologyService.resolveMoveCost（不改其语义）。
  const playerSceneId = String((sceneContext && sceneContext.sceneId) || '').trim();
  let toYouCost = null;
  let toYouReason = 'unknown';
  if (npcSceneId && playerSceneId) {
    if (String(npcSceneId) === String(playerSceneId)) {
      toYouReason = 'same-scene';
    } else {
      try {
        const cost = await SceneTopologyService.resolveMoveCost(npcSceneId, playerSceneId, { gameId, index: idx, silent: true });
        if (cost === null || cost === undefined) toYouReason = 'unresolved';
        else if (Number(cost) > 12 || Number(cost) === 360) toYouReason = 'too-far';
        else { toYouCost = Number(cost); toYouReason = 'ok'; }
      } catch (_) { toYouReason = 'unresolved'; }
    }
  }
  if (toYouCost !== null) {
    const toYouText = SceneTopologyService.costText(toYouCost);
    if (toYouText) lines.push(`【到你那】${toYouText}`);
  }
  // ★M11-乙：归属（仅当"地址链不含归属"才补；factionId 非空才算有主；无 ⇒ 不出行）
  try {
    const own = selfDoc && selfDoc.factionOwnershipCache;
    const fId = own && String(own.factionId || '').trim();
    const fName = own && String(own.factionName || '').trim();
    if (fId && fName && !(chain || []).some(d => String(d && d.sceneName) === fName)) {
      lines.push(`【归属】${fName}`);   // ★M11 裁决5：加在末尾（不插【所在】后）
    }
  } catch (_) { /* 归属读取失败不阻塞 */ }
  try {
    probe('P6-到她', `角色=${character.characterName || character.name || character._id || '-'} 她格=${sceneLabel(npcSceneId, idx)} 玩家格=${sceneLabel(playerSceneId, idx)} 辰=${toYouCost === null ? '-' : toYouCost} 给=${toYouCost !== null} 原因=${toYouReason}`);
  } catch (_) { /* 埋点静默 */ }
  const card = lines.join('\n');
  try {
    probe('P6-空间卡', `角色=${character.characterName || character.name || character._id || '-'} 场景=${sceneLabel(npcSceneId, idx)} 来源=${character.presenceLocation ? 'presence' : 'runtime'} 近处=${near.length} 同丘=${sameHill.length} 日程=${scheduleTarget ? '有' : '无'} 卡长=${card.length}`);
  } catch (_) { /* 埋点不阻塞 */ }

  return { sceneId: npcSceneId, address, near, sameHill, scheduleTarget, card };
}

/** 目标格路程（P6-B 用；玩家话/日程/意图给出的 target） */
async function buildTargetCostLine({ gameId, npcSceneId, targetSceneId, index = null, characterName = '' } = {}) {
  if (!isEnabled() || !gameId || !npcSceneId || !targetSceneId || npcSceneId === targetSceneId) return '';
  let idx = index;
  try { idx = idx || await SceneTopologyService._loadSceneIndex(gameId); } catch (_) { idx = null; }
  if (!idx || !idx.get(targetSceneId)) return '';
  const cost = await SceneTopologyService.resolveMoveCost(npcSceneId, targetSceneId, { gameId, index: idx, silent: true });
  if (cost === null || cost === undefined) return '';
  const fromName = nameOf(idx.get(npcSceneId), npcSceneId);
  const toName = nameOf(idx.get(targetSceneId), targetSceneId);
  try {
    probe('P6-路程', `角色=${characterName || '-'} 从=${fromName}（${_leafId(npcSceneId)}） 到=${toName}（${_leafId(targetSceneId)}） 辰=${cost}`);
  } catch (_) { /* 埋点不阻塞 */ }
  return `【路程】从${fromName}→${toName}：${cost}辰`;
}

module.exports = {
  HILL_LABEL,
  isEnabled,
  buildForNpc,
  buildTargetCostLine,
  NEAR_LIMIT,
  SAME_HILL_COST
};