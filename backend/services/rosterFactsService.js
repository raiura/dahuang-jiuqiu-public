/**
 * rosterFactsService —— 名册事实服务（TD-INTELSPREAD-F2 · 2026-11-23 · 判例㉑ 单源）
 *
 * 法源：MASTER-20261121-INTELSPREAD §4.6（名册分层定音·雷 2026-11-23）——
 *   名册只记关键骨架（谁带来的/来自哪里/职位或大变更·势力不可能记录一切）；
 *   银蕊（该身份的人）知道**势力里的记录**·霓裳知亲手挑选·只有本人知详细过去——不违反非全知。
 *
 * 「按需正确载入」三闸（全机器·封闭集·判13）：
 *   ①身份闸：她的 factionId ∈ 名册势力 ⇒ 成员可读（**外人无名册**·非全知）；
 *   ②相关闸：本论输入**提及**某在册人的名字 ⇒ 只给被涉及的（名单收窄由对话内容天然完成——
 *     角色再多也只给被提及的·scalability 成立；同 `placeFactsService` 地名按需同族）；
 *   ③骨架闸：每人一行 = 名册珠 summary（名册内容本身只有骨架·详情只在本⼈珠串·不存在于名册）。
 *
 * 纪律（照 npcPeerSegmentService / placeFactsService 成法）：
 *   ★只读不写·**空则不出**（L1 空段纪律）·**失败降级空段**（不阻塞主链）·用名非 ID（解析不到丢弃不裸 id）；
 *   ★可回滚：本模块单口·摘掉两处调用（CharacterAgent / SubjectiveSensingService）即恢复原行为。
 */
'use strict';

const Logger = require('../utils/logger');

const SEG_TITLE = '【同宗名册】—— 你所在势力的在册案卷（只载骨架：谁带来的/来自哪里/职位或大变更）';
const LINE = '  · ';
const ROSTER_CAP = 5;   // 施工参数（防极端·溢出亮针）

function _probe(point, msg) {
  try { require('../utils/probeLogger').probe(point, msg); } catch (_) { /* 埋点静默 */ }
}

/**
 * 组装【同宗名册】段（两闸同过才出·无相关不出）。
 *
 * @param {Object} p
 * @param {Object} p.character - 角色文档（需 factionId/name/factionTitle）
 * @param {String} [p.saveId] - 档（名册珠按档取·缺省全档）
 * @param {String} [p.playerMessage] - 本论用户输入（相关闸的判定面）
 * @returns {Promise<String>} 段文本（含段头）·空串 = 不出
 */
async function buildRosterSegment({ character, saveId = null, playerMessage = '' } = {}) {
  const selfName = character?.name || character?.characterName || String(character?._id || '');
  try {
    // ① 身份闸：非成员 ⇒ 外人无名册（非全知）
    const factionId = String(character?.factionId || '').trim();
    if (!factionId) {
      _probe('名册-判定', `角色=${selfName} 势力=无 给=否（非成员）`);
      return '';
    }

    const models = require('../models');
    // ② 供给：名册骨架珠（ownerType='faction'·ownerId=她的势力·targetCharIds 锚）
    const beadQ = {
      ownerType: 'faction', ownerId: factionId, qianlong: true,
      'targetCharIds.0': { $exists: true }
    };
    if (saveId) beadQ.saveId = saveId;
    const beads = await models.ChronicleV2.find(beadQ)
      .select('summary targetCharIds spacetime ageTag')
      .sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1 })
      .limit(50).lean();
    if (!beads.length) {
      _probe('名册-判定', `角色=${selfName} 势力=${factionId} 在册=0 给=否（无册）`);
      return '';
    }
    // 人名解析（用名非 ID·解析不到丢弃）
    const ids = [...new Set(beads.map(b => String((b.targetCharIds || [])[0] || '')).filter(Boolean))];
    const docs = await models.Character.find({ _id: { $in: ids } }).select('name factionTitle').lean().catch(() => []);
    const nameOf = new Map(docs.map(c => [String(c._id), c.name]));
    const roster = [];   // [{name, summary, year}]
    for (const b of beads) {
      const cid = String((b.targetCharIds || [])[0] || '');
      const nm = nameOf.get(cid);
      if (!nm) continue;                                  // 用名非 ID（丢弃·同 PC-3 纪律）
      const sm = String(b.summary || '').trim();
      if (!sm) continue;
      roster.push({ name: nm, summary: sm, year: Number(b.spacetime?.year) || null });
    }

    // ③ 相关闸：本论输入提及谁（精确子串·只给被涉及的）
    const msg = String(playerMessage || '');
    const hits = msg ? roster.filter(r => r.name && msg.includes(r.name)) : [];
    // ★「自己恒涉及」（雷 2026-11-23 定音）：玩家问的是她——她自然该知道**自己在势力里的位置和名册**
    //   （名册给她"势力怎么看她"·她自己的珠串给她"她自己知道什么"·说不说/说哪些是她自己的判断）。
    //   ⇒ 她自己的名册行**恒在**（若有）——他人仍走"提及才给"（相关闸原样）。
    const selfId = String(character?._id || character?.characterId || '');
    const selfEntry = selfId
      ? (function () {
          const selfBead = beads.find(b => String((b.targetCharIds || [])[0] || '') === selfId);
          if (!selfBead) return null;
          const nm = nameOf.get(selfId) || selfName;
          const sm = String(selfBead.summary || '').trim();
          return sm ? { name: nm, summary: sm, year: Number(selfBead.spacetime?.year) || null } : null;
        })()
      : null;
    const allHits = selfEntry && !hits.some(h => h.summary === selfEntry.summary)
      ? [selfEntry, ...hits]
      : hits;
    if (!allHits.length) {
      _probe('名册-判定', `角色=${selfName} 势力=${factionId} 在册=${roster.length} 涉及=0 给=否`);
      return '';
    }

    // ④ 骨架闸：每人一行（cap≤5·溢出亮针）——★远年口径（雷 2026-11-23：名册行**机器附换算**·
    //   不依赖 AI 换算远年（实测 1267500→「一千多年前」毛边）：取档内当前年与名册年机器相减。
    //   ★挂账修正（同日）：roster 条目必须带 `year`（名册年）——初版 roster 只带 {name, summary}，
    //   换算拿不到年份恒空（jest 抓）⇒ 条目加 `year`（源珠 spacetime.year·机器键·防裸漂）。
    let nowYear = null;
    try {
      if (saveId && models.UserSave) {
        const sv = await models.UserSave.findById(saveId).select('data.worldState.gameTime').lean().catch(() => null);
        nowYear = Number(sv?.data?.worldState?.gameTime?.year) || null;
      }
    } catch (_) { nowYear = null; }
    const yearsAgo = (r) => {
      const y = Number(r.year);
      return (Number.isFinite(nowYear) && Number.isFinite(y) && nowYear > y) ? `（距今约 ${nowYear - y} 年）` : '';
    };
    const over = allHits.length > ROSTER_CAP ? allHits.length - ROSTER_CAP : 0;
    const lines = allHits.slice(0, ROSTER_CAP).map(r => `${LINE}${r.summary}${yearsAgo(r)}`);
    _probe('名册-判定', `角色=${selfName} 势力=${factionId} 在册=${roster.length} 涉及=${allHits.length}${selfEntry ? '（含自己·恒）' : ''} 给=是${over ? ' cap溢出=' + over : ''}`);
    _probe('名册-注入', `角色=${selfName} 行数=${lines.length}`);
    return `\n${SEG_TITLE}\n${lines.join('\n')}`;
  } catch (e) {
    Logger.warn('[RosterFacts] 名册段构建失败（降级空段·不阻塞）:', e.message);
    try { require('../utils/probeLogger').probe('名册-判定', `角色=${selfName} 给=否（异常降级）因=${String(e.message).slice(0, 60)}`); } catch (_) { /* 静默 */ }
    return '';
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ★名册写口（TD-INTELSPREAD-F4 · 2026-11-23 · 雷批准乙案 · 判例㉑ 名册域单服务读写同口）
//   法源：MASTER-20261121-INTELSPREAD §4.8——名册是**作者写过去、世界写现在**：
//   唯一名册写口（一处写口、三种驱动：①作者面板 ②档内手动 ③档内联动（成员变化自动沉淀））。
//   形状纪律**内建于写口·不靠人记**（§4.6-4）：作者只给四语义字段（人/来自哪里/谁带来的/职位变更·kind），
//   其余 12 键机器补齐（ownerType='faction'·source='qianlong_framework'·layerType='era'·flesh 空·targetCharIds）。
//   删除纪律：不物理删珠——离册=记一颗离册变更珠（kind:'leave'·名册成时间线：入册→变更→离册）。
// ═══════════════════════════════════════════════════════════════════════════

const ROSTER_KINDS = ['join', 'change', 'leave'];

/**
 * 记一颗名册珠（唯一写口·形状内建·幂等查重·fail-closed）。
 *
 * ★千目凝珠的思路（雷 2026-11-23 定音「子架构都站在千目凝珠的骨架上」）：
 *   **`summary` 直给优先**——作者的原文就是珠的话（**事件形式记录内容细节**·像写一颗珠：
 *   「林婉，东海散仙丘人氏，家族获罪收录入宗。初列为侍……」——作者手写的一句档案）；
 *   缺省才机器拼（联动（memberIds 变化）没有叙事源·机器拼"X 加入势力 Y"的档案句）。
 *   形状纪律**内建于写口**（作者只给叙事+指称锚+kind·其余 12 键机器补齐）。
 *
 * @param {Object} p
 * @param {String} p.gameId - 书（默认 dahuang-jiuqiu-v3 由调用方传）
 * @param {String} p.factionId - 势力 _id
 * @param {String} p.personId - 在册人（Character._id 或 UserCharacter._id）
 * @param {String} [p.personType='character'] - `'character'|'playerCharacter'`（名字解析的双集合路由）
 * @param {String} [p.summary=''] - **一句档案叙事**（直给时优先用·作者的原文就是珠的话·不机器拼）
 * @param {String} [p.origin=''] - 来自哪里（缺省 machine拼 的要素·直给叙事时融在 summary 里·不强制拆）
 * @param {String} [p.broughtBy=''] - 谁带来的（软标注·直给叙事时可选（融在句子里）·缺省 machine拼 的要素）
 * @param {String} [p.role=''] - 职位/变更说明（join=职位·change=新职位·leave=离册备注·缺省 machine拼 的要素）
 * @param {String} [p.kind='join'] - `'join'|'change'|'leave'`（入册/变更/离册——名册成时间线）
 * @param {Object} p.spacetime - 时空（必给·机器附「距今约 N 年」的数据源）
 * @param {String} [p.ageTag=null] - 层标（缺省=该势力**当前进行层**（框架珠顶层层标·与名册"当前档案"语义一致））
 * @param {String} p.saveId - 档（**名册必按档记**·模板正源传 `__template__`）
 * @param {String} [p.userId=null]
 * @returns {Promise<{ok:Boolean, entryId?:String, reason?:String, duplicate?:Boolean}>}
 */
async function recordRosterEntry({
  gameId, factionId, personId, personType = 'character',
  summary: givenSummary = '', origin = '', broughtBy = '', role = '', kind = 'join',
  spacetime, ageTag = null, yearApprox = false, saveId, userId = null
} = {}) {
  const fail = (reason) => {
    _probe('名册-写口', `驱动=入参 人=${personId || '-'} kind=${kind || '-'} 结=err 因=${reason}`);
    return { ok: false, reason };
  };
  if (!gameId || !factionId || !personId || !saveId) return fail('param_missing');
  if (!ROSTER_KINDS.includes(kind)) return fail('kind_invalid');
  // ★名册时间=层标权威 + 年必填（雷 2026-11-23 二连定音：「入册时间一律按层标权威·不用精确到月和日」
  //   +「不要写 0 年·会出问题·哪怕拍脑袋也可以·写一个」——null 在排序/换算/「距今约」消费面会炸）。
  //   ⇒ spacetime.year **必填**（入册行·过去史·年不详 ⇒ **给一个推算年 + `yearApprox:true` 标注**（渲染显示「大荒历约 N 年」））；
  //   ageTag 仍给（层标权威·名册的时间轴在层标上）；变更行/联动行 = 档内钟（精确·联动自动给）。
  if (!spacetime || !Number.isFinite(Number(spacetime.year))) return fail('spacetime_missing');
  const hasYear = true;

  const models = require('../models');
  // 名字解析（summary 用人名·用名非 ID·解析不到降级「佚名」并留针）
  let personName = '佚名';
  try {
    if (personType === 'playerCharacter') {
      const uc = await models.UserCharacter.findById(personId).select('name').lean().catch(() => null);
      personName = uc?.name || personName;
    } else {
      const c = await models.Character.findById(personId).select('name').lean().catch(() => null);
      personName = c?.name || personName;
    }
  } catch (e) { /* 名字解析降级（用「佚名」） */ }
  if (personName === '佚名') {
    _probe('名册-写口', `驱动=名字解析 人=${personId} type=${personType} 结=degrade 因=未找到（按「佚名」记）`);
  }

  // 幂等查重（同一档同一势力同一人同一 kind 同一日 ⇒ 不记两遍·重放安全）
  //   ★层标权威（雷定音）：入册行 spacetime.year 可空——查重键含 ageTag（层标·时间轴权威）
  //   （同日同事判据=（year,month,day 全匹配·或同为空）+ageTag 同·不再硬要 year）
  const sp = spacetime || {};
  const dedupQ = {
    gameId, saveId, ownerType: 'faction', ownerId: factionId,
    targetCharIds: String(personId), 'metadata.roster.kind': String(kind),
    'spacetime.year': hasYear ? sp.year : null,
    'spacetime.month': hasYear ? (sp.month ?? null) : null,
    'spacetime.day': hasYear ? (sp.day ?? null) : null
  };
  if (ageTag) dedupQ.ageTag = ageTag;
  try {
    const dup = await models.ChronicleV2.findOne(dedupQ).select('entryId').lean();
    if (dup) {
      _probe('名册-写口', `驱动=幂等 人=${personName} kind=${kind} 结=dup 既有=${dup.entryId}`);
      return { ok: true, duplicate: true, entryId: String(dup.entryId), reason: 'duplicate' };
    }
  } catch (e) { /* 查重失败不阻塞（继续记·宁重复不丢——写口的诚实面） */ }

  // ageTag 缺省 = ★势力的世（机器算·雷 2026-11-23 实抓「ageTag 写的是有问题的」）：
  //   初版用「框架珠顶层层标」（拿到运层（第9运）甚至手填角色个人轴（第2世）——名册珠是**势力的珠**（ownerType='faction'），
  //   它的层标=**势力的世**（ownerId 的轴·从立宗年算）——不得用角色个人轴（林婉的第2世是她珠串的·不是合欢宗的）。
  //   公式：`第${floor((year − Faction.foundingTime.year)/30)+1}世`（皇极：世=30 年·立宗=第1世）。
  let finalAgeTag = ageTag;
  if (!finalAgeTag) {
    try {
      const fac = await models.Faction.findById(factionId).select('foundingTime').lean();
      const foundingYear = Number(fac?.foundingTime?.year);
      if (Number.isFinite(foundingYear) && foundingYear > 0 && sp.year >= foundingYear) {
        finalAgeTag = `第${Math.floor((sp.year - foundingYear) / 30) + 1}世`;
      } else {
        finalAgeTag = '进行中';
      }
    } catch (e) { finalAgeTag = '进行中'; }
  }

  // summary：★千目凝珠的思路——**直给优先**（作者的原文就是珠的话·事件形式记录内容细节）·
  //   缺省才机器拼（联动（memberIds 变化）没有叙事源·机器拼"X 加入势力 Y"的档案句）。
  const originText = String(origin || '').trim() || '来历待考';
  const roleText = String(role || '').trim();
  const byText = String(broughtBy || '').trim();
  const given = String(givenSummary || '').trim();
  let summary;
  if (given) {
    summary = given;   // ★作者手写的一句档案（不机器拼·不二次加工）
  } else if (kind === 'join') {
    summary = `${personName}，${originText}。${byText ? `由${byText}带入，` : ''}收录入册，职位：${roleText || '在侍'}。`;
  } else if (kind === 'change') {
    summary = `${personName}，职位变更：${roleText || '（未注明）'}。`;
  } else {
    summary = `${personName}，离册。${roleText ? `（${roleText}）` : ''}`;
  }

  try {
    const chronicleService = require('./chronicleService');
    const bead = await chronicleService.record({
      gameId, saveId,
      layer: 5, layerType: 'era',
      ageTag: finalAgeTag,
      spacetime: {
        year: sp.year, month: sp.month ?? null, day: sp.day ?? null,
        hour: sp.hour ?? null,
        ...(sp.sceneId ? { sceneId: sp.sceneId } : {})
      },
      ownerType: 'faction', ownerId: String(factionId),
      eventType: 'yaobian', source: 'qianlong_framework',
      qianlong: true, narrativeDensity: 'flesh',
      summary,
      flesh: '',   // ★④血肉面阴性边界（名册珠必须空·F-1 成法）
      targetCharIds: [String(personId)],
      metadata: {
        roster: {
          kind, origin: originText, broughtBy: byText, role: roleText, personType: String(personType),
          ...(yearApprox ? { yearApprox: true } : {})   // ★年不详⇒推算年+约标注（雷：不要写 0 年·拍脑袋写一个）
        }
      },
      userId
    });
    _probe('名册-写口', `驱动=落珠 人=${personName} kind=${kind} 结=ok 珠=${bead?.entryId || '-'} 档=${String(saveId).slice(-8)}`);
    return { ok: true, entryId: String(bead?.entryId || '') };
  } catch (e) {
    Logger.warn('[RosterFacts] 名册珠落库失败（不阻塞调用方）:', e.message);
    return fail('record_error');
  }
}

/**
 * 名册读面（API/面板共用）——列名册（时间线·按 spacetime 升序）。
 * @param {Object} p - { gameId, factionId, saveId? }
 * @returns {Promise<Array<{entryId, personName, origin, broughtBy, role, kind, ageTag, spacetime, summary}>>}
 */
async function listRoster({ gameId, factionId, saveId = null } = {}) {
  if (!gameId || !factionId) return [];
  try {
    const models = require('../models');
    // ★查询键=名册供给键（与 buildRosterSegment 一致：targetCharIds.0 存在）——
    //   ★2026-11-23 修复（雷实抓「名册面板空」）：初版用 `metadata.roster.kind` 存在（F-4 写口才加的标记）
    //     ⇒ F-1/F-3 的旧珠（手写形状·无 metadata.roster）被排除 ⇒ 面板空。
    //     名册=带指称锚（targetCharIds）的势力 qianlong 珠（与读面同键·才是一回事）；
    //     kind/origin/broughtBy/role 从 metadata.roster 读（F-4 新珠有）·旧珠兜底 kind='join'（它们本就是入册行）。
    const q = { gameId, ownerType: 'faction', ownerId: String(factionId), qianlong: true, 'targetCharIds.0': { $exists: true } };
    if (saveId) q.saveId = saveId;
    const beads = await models.ChronicleV2.find(q)
      .select('entryId summary ageTag spacetime targetCharIds metadata.roster')
      .sort({ 'spacetime.year': 1, 'spacetime.month': 1, 'spacetime.day': 1, 'spacetime.hour': 1, createdAt: 1 })
      .limit(200).lean();
    const ids = [...new Set(beads.map(b => String((b.targetCharIds || [])[0] || '')).filter(Boolean))];
    const chars = await models.Character.find({ _id: { $in: ids } }).select('name').lean().catch(() => []);
    const ucs = await models.UserCharacter.find({ _id: { $in: ids } }).select('name').lean().catch(() => []);
    const nameOf = new Map([...chars, ...ucs].map(c => [String(c._id), c.name]));
    return beads.map(b => {
      const pid = String((b.targetCharIds || [])[0] || '');
      const r = b.metadata?.roster || {};
      return {
        entryId: String(b.entryId || ''),
        personId: pid,
        personName: nameOf.get(pid) || '佚名',
        origin: r.origin || '', broughtBy: r.broughtBy || '', role: r.role || '',
        kind: r.kind || 'join', personType: r.personType || 'character',
        yearApprox: !!r.yearApprox,   // ★年不详⇒推算年（约标注·渲染「大荒历约 N 年」）
        ageTag: b.ageTag || '', spacetime: b.spacetime || null,
        summary: b.summary || ''
      };
    });
  } catch (e) {
    Logger.warn('[RosterFacts] 名册列表读取失败（降级空列）:', e.message);
    return [];
  }
}

module.exports = {
  buildRosterSegment,
  recordRosterEntry,
  listRoster,
  ROSTER_KINDS,
  SEG_TITLE,
  ROSTER_CAP
};
