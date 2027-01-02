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
// ★四层史书喂法 v3（2027-01-02 用户定音「在籍≠熟识」）：layered 模式专用段头与参数；legacy 段头逐字不动
const SEG_TITLE_LAYERED = '【同宗名册】—— 你所在势力的在册案卷（册载档案≠私下熟识；此处为总目与相关摘录，未单独列出不代表不在册）';
const LINE = '  · ';
const ROSTER_CAP = 5;   // 施工参数（防极端·溢出亮针）
const ROSTER_EXCERPT_CAP = 3;
const MIN_PERSON_SCORE = 2;
const ROSTER_NEGATIVE_LOOKUP = false;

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
async function buildLegacyRosterSegment({ character, saveId = null, playerMessage = '' } = {}) {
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
      // ★TD-20261222-ROSTER-LEADER-TIME：只认名册写口固定形状（与 listRoster/isRosterBead 同判据），
      //   排除普通作者事件（source=qianlong_api）恰好带了 targetCharIds 的情况。
      source: 'qianlong_framework', eventType: 'yaobian', layerType: 'era',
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
 * 名册时间输入的**唯一归一入口**（TD-20261222-ROSTER-LEADER-TIME）。
 * 只认日历年为正整数，月/日可缺（缺=null，不伪造）；非法输入返回 null，由调用方响亮失败。
 * 不在此处算 ageTag / layerType——那是势力轴与写口的职责，不许前端或路由代算。
 */
function normalizeRosterTime(sp) {
  if (!sp || typeof sp !== 'object') return null;
  const year = Number(sp.year);
  if (!Number.isInteger(year) || year <= 0) return null;
  const optInt = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isInteger(n) ? n : NaN;
  };
  const month = optInt(sp.month);
  const day = optInt(sp.day);
  const hour = optInt(sp.hour);
  if (Number.isNaN(month) || Number.isNaN(day) || Number.isNaN(hour)) return null;
  if (month !== null && (month < 1 || month > 12)) return null;
  // 大荒历主干：12 月 × 30 日 × 12 辰（零基 hour 0..11）；无月不能单给日。
  if (day !== null && (month === null || day < 1 || day > 30)) return null;
  if (hour !== null && (month === null || day === null || hour < 0 || hour > 11)) return null;
  return { year, month, day, ...(hour !== null ? { hour } : {}) };
}

/**
 * 模板正源（书级、跨档共享）的取时单口。
 *   · 作者显式给 spacetime ⇒ 用它（仍须合法；不静默改写成别的年）；
 *   · 未给 ⇒ 用主干历（无 rangeStart 的大荒历）startTime——与 E5 框架模板/开档初始钟同源；
 *   · 主干历消失/无起点 ⇒ fail-closed（time_anchor_missing），绝不回退 {1,1,1}。
 * 注意：`calendarDisplay._load` 已用同一 main 判据（rangeStart 缺者为主干历），这里不另选历法。
 */
async function resolveRosterTime({ gameId, explicit = null } = {}) {
  if (explicit !== undefined && explicit !== null) {
    const sp = normalizeRosterTime(explicit);
    return sp ? { ok: true, spacetime: sp } : { ok: false, reason: 'spacetime_invalid' };
  }
  if (!gameId) return { ok: false, reason: 'param_missing' };
  try {
    const CalendarDisplay = require('./calendarDisplay');
    const cal = await CalendarDisplay._load(gameId);
    const sp = normalizeRosterTime(cal?.startTime);
    return sp ? { ok: true, spacetime: sp } : { ok: false, reason: 'time_anchor_missing' };
  } catch (e) {
    Logger.warn('[RosterFacts] 模板正源取时失败（不回退造年）:', e.message);
    return { ok: false, reason: 'time_anchor_missing' };
  }
}

/** 名册珠稳定形状判据（与 listRoster/buildRosterSegment 同一键）：势力 qianlong + targetCharIds.0 存在。 */
function isRosterBead(b) {
  return !!(b && b.ownerType === 'faction' && b.qianlong === true
    && b.source === 'qianlong_framework' && b.eventType === 'yaobian' && b.layerType === 'era'
    && Array.isArray(b.targetCharIds) && b.targetCharIds.length > 0);
}

/** 纯公式：名册层标=势力的世（立宗年权威）。年份不足/缺失不得硬算，落「进行中」。 */
function rosterAgeTagFromFounding(foundingYear, year) {
  const fy = Number(foundingYear);
  const y = Number(year);
  if (Number.isFinite(fy) && fy > 0 && Number.isFinite(y) && y >= fy) {
    return `第${Math.floor((y - fy) / 30) + 1}世`;
  }
  return '进行中';
}

/** 名册层标机器算（势力轴）：唯一公式，写口与改时口共用。 */
async function computeRosterAgeTag(factionId, year) {
  try {
    const models = require('../models');
    const fac = await models.Faction.findById(factionId).select('foundingTime').lean();
    return rosterAgeTagFromFounding(fac?.foundingTime?.year, year);
  } catch (e) { /* 与写口原兜底一致：算不出落「进行中」，不编轴 */ }
  return '进行中';
}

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
 * @param {Object} p.spacetime - 时空（必给；调用方须先用 resolveRosterTime 取「显式年 ∨ 主干历起点」）
 * @param {String} [p.ageTag=null] - 层标（缺省=机器按势力 foundingTime 算的世）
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
  const isLeaderAppointment = saveId === '__template__' && kind === 'change' && String(role || '').trim() === '接任首领';
  // ★接任首领不能先走“按日期+层标”的旧日去重：A→B→A 同日接任时，旧A行会先命中而吞掉新任期；
  //   它改走下面基于“该势力最新接任行”的语义去重。
  if (!isLeaderAppointment) {
    try {
      const dup = await models.ChronicleV2.findOne(dedupQ).select('entryId').lean();
      if (dup) {
        _probe('名册-写口', `驱动=幂等 人=${personName} kind=${kind} 结=dup 既有=${dup.entryId}`);
        // 幂等重放也顺带做一次基线补齐（只补缺/更新仍旧模板副本；不产生新根珠；helper 自吞错不阻塞）。
        let dupSynced = null;
        if (saveId === '__template__' && dup.entryId) {
          dupSynced = await syncRosterEntryToSaves({ entryId: String(dup.entryId), previous: null });
        }
        return { ok: true, duplicate: true, entryId: String(dup.entryId), reason: 'duplicate', ...(dupSynced ? { synced: dupSynced } : {}) };
      }
    } catch (e) { /* 查重失败不阻塞（继续记·宁重复不丢——写口的诚实面） */ }
  }

  // ★2026-12-22 实测：首领先解除再重设同一人，旧“接任首领”行若被作者改过时间/层标，
  //   按日期+层标的日去重会漏，导致同一人同一职位多记一条，还被自动分发到所有存档。
  //   首领接任去重键改为**语义时点**：看该势力最近一条“接任首领”记录（createdAt），同人 ⇒ 幂等跳过；
  //   换成另一位首领时最近记录是别人 ⇒ 正常记（A→B→A 也能记回 A）。
  if (isLeaderAppointment) {
    try {
      const latestLeaderRow = await models.ChronicleV2.findOne({
        gameId, saveId, ownerType: 'faction', ownerId: String(factionId),
        qianlong: true, source: 'qianlong_framework', eventType: 'yaobian', layerType: 'era',
        'metadata.roster.kind': 'change', 'metadata.roster.role': '接任首领'
      }).sort({ createdAt: -1, _id: -1 }).select('entryId targetCharIds').lean();
      if (latestLeaderRow && String((latestLeaderRow.targetCharIds || [])[0] || '') === String(personId)) {
        _probe('名册-写口', `驱动=首领已接任 人=${personName} kind=change 结=dup 既有=${latestLeaderRow.entryId}`);
        let synced = null;
        synced = await syncRosterEntryToSaves({ entryId: String(latestLeaderRow.entryId), previous: null });
        return { ok: true, duplicate: true, entryId: String(latestLeaderRow.entryId), reason: 'leader_already_recorded', ...(synced ? { synced } : {}) };
      }
    } catch (e) { /* 语义去重查询失败不阻塞（按正常记珠继续） */ }
  }

  // ageTag 缺省 = ★势力的世（机器算·雷 2026-11-23 实抓「ageTag 写的是有问题的」）：
  //   初版用「框架珠顶层层标」（拿到运层（第9运）甚至手填角色个人轴（第2世）——名册珠是**势力的珠**（ownerType='faction'），
  //   它的层标=**势力的世**（ownerId 的轴·从立宗年算）——不得用角色个人轴（林婉的第2世是她珠串的·不是合欢宗的）。
  //   公式：`第${floor((year − Faction.foundingTime.year)/30)+1}世`（皇极：世=30 年·立宗=第1世）。
  const finalAgeTag = ageTag || await computeRosterAgeTag(factionId, sp.year);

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
        },
        // ★書级基线同步版本：每次模板修订 +1，副本按版本/旧内容指纹判断可否跟随（保护档内分叉）。
        rosterSyncRev: 1
      },
      userId
    });
    _probe('名册-写口', `驱动=落珠 人=${personName} kind=${kind} 结=ok 珠=${bead?.entryId || '-'} 档=${String(saveId).slice(-8)}`);
    let synced = null;
    // ★模板正源是书级基线：新记一颗后立即分发到该游戏的全部既有存档（不阻塞根珠已落库）。
    if (saveId === '__template__' && bead?.entryId) {
      synced = await syncRosterEntryToSaves({ entryId: String(bead.entryId), previous: null });
    }
    return { ok: true, entryId: String(bead?.entryId || ''), ...(synced ? { synced } : {}) };
  } catch (e) {
    Logger.warn('[RosterFacts] 名册珠落库失败（不阻塞调用方）:', e.message);
    return fail('record_error');
  }
}

/**
 * 名册副本内容指纹：只在「模板基线同步」时用于分辨副本是否仍是原样。
 * 不含 _id/entryId/saveId（按档不同）与展示无关字段；旧无 metadata 珠按默认值归一。
 */
function _rosterComparable(b) {
  const sp = b?.spacetime || {};
  const m = b?.metadata?.roster || {};
  return JSON.stringify({
    summary: String(b?.summary || '').trim(), ageTag: String(b?.ageTag || ''),
    year: sp.year ?? null, month: sp.month ?? null, day: sp.day ?? null, hour: sp.hour ?? null,
    kind: m.kind || 'join', broughtBy: m.broughtBy || '', origin: m.origin || '', role: m.role || ''
  });
}

/** 内容指纹（上次成功同步基线）：用于区分“上次同步失败留下的旧基线”与“档内自演化改写”。 */
function _rosterFingerprint(b) {
  return require('crypto').createHash('sha1').update(_rosterComparable(b)).digest('hex');
}

/**
 * ★TD-20261222-ROSTER-LEADER-TIME（实测追加）：书级模板名册 → **所有既有存档**的基线同步。
 *   · 只分发模板名册（materializedFrom 归谱）；新根珠/模板修订后调用。
 *   · 从不删改无物化锚的**档内条目**（将来游戏内变化走档内，天然不被覆盖）。
 *   · 已有副本若与旧模板内容不同 ⇒ 视为档内自演化，preserve 不覆盖；
 *     若仍是旧模板原样/刚认亲的旧无锚副本 ⇒ 同步；某档缺副本 ⇒ 补一颗（新 entryId + materializedFrom）。
 *   · 旧无锚但内容与模板一致的副本先认亲（37 条存量），不重复造珠。
 */
async function syncRosterEntryToSaves({ entryId, previous = null, saveIds = null } = {}) {
  if (!entryId) return { ok: false, reason: 'param_missing', added: 0, updated: 0, adopted: 0, preserved: 0 };
  const models = require('../models');
  let added = 0, updated = 0, adopted = 0, preserved = 0;
  try {
    const root = await models.ChronicleV2.findOne({
      entryId: String(entryId), saveId: '__template__', ownerType: 'faction', qianlong: true,
      source: 'qianlong_framework', eventType: 'yaobian', layerType: 'era', 'targetCharIds.0': { $exists: true }
    }).lean();
    if (!root) return { ok: false, reason: 'not_found', added: 0, updated: 0, adopted: 0, preserved: 0 };
    // ★只同步有效存档；软删档不补不回写（isDeleted:true 跳过）。
    let saves = await models.UserSave.find({ gameId: root.gameId, isDeleted: { $ne: true } }).select('_id').lean();
    // ★手动「填入所选存档」只动目标档；saveIds 为空数组=不写任何档（不是全部）。
    if (Array.isArray(saveIds)) {
      const allow = new Set(saveIds.map(String));
      saves = saves.filter(s => allow.has(String(s._id)));
    }
    const prevComparable = previous ? _rosterComparable(previous) : null;
    const prevRev = Number(previous?.metadata?.rosterSyncRev || 0);
    const rootRev = Number(root.metadata?.rosterSyncRev || 0);
    const rootComparable = _rosterComparable(root);
    const rootFingerprint = _rosterFingerprint(root);
    const rootRawText = `【对话】${String(root.summary || '')}`;
    const shape = {
      gameId: root.gameId, ownerType: 'faction', ownerId: String(root.ownerId),
      qianlong: true, source: 'qianlong_framework', eventType: 'yaobian', layerType: 'era'
    };
    const ChronicleService = require('./chronicleService');
    for (const s of saves) {
      const saveId = String(s._id || '');
      if (!saveId || saveId === '__template__') continue;
      let copy = await models.ChronicleV2.findOne({ ...shape, saveId, materializedFrom: root.entryId }).lean();
      let adoptedThis = false;
      if (!copy) {
        // 旧 F1/F3 存量副本可能没有 materializedFrom；仅**内容与模板基线一致**才敢认亲。
        const legacy = await models.ChronicleV2.find({
          ...shape, saveId,
          $or: [{ materializedFrom: { $exists: false } }, { materializedFrom: '' }, { materializedFrom: null }],
          'targetCharIds.0': String(root.targetCharIds[0])
        }).lean();
        const hit = legacy.find(c => _rosterComparable(c) === rootComparable
          || (prevComparable && _rosterComparable(c) === prevComparable));
        if (hit) {
          await models.ChronicleV2.updateOne({ _id: hit._id }, { $set: { materializedFrom: root.entryId } });
          copy = hit;
          adoptedThis = true;
          adopted++;
        }
      }
      if (!copy) {
        const copyMeta = { ...(root.metadata || {}), rosterBaselineHash: rootFingerprint };
        await ChronicleService.record({
          gameId: root.gameId, saveId,
          layer: root.layer, layerType: root.layerType, spacetime: root.spacetime,
          ownerType: 'faction', ownerId: String(root.ownerId),
          narrativeDensity: root.narrativeDensity || 'flesh', summary: root.summary,
          flesh: root.flesh || undefined, eventType: root.eventType, qianlong: true,
          ageTag: root.ageTag, targetCharIds: root.targetCharIds,
          materializedFrom: root.entryId, source: root.source || 'qianlong_framework',
          metadata: copyMeta
        });
        added++;
        continue;
      }
      // ★同步版本：copy.metadata.rosterSyncRev == 旧模板 rev 且内容仍等于旧模板 ⇒ 跟随更新；
      //   rev 落后于旧模板（上次半途失败留下的旧副本）⇒ 无论内容都补到新模板（自愈）；
      //   同 rev 且内容不等于旧模板 ⇒ 档内分叉，preserved 不覆盖。
      const copyComparable = _rosterComparable(copy);
      const copyRev = Number(copy.metadata?.rosterSyncRev || 0);
      const copyBaseline = copy.metadata?.rosterBaselineHash || null;
      const copyFingerprint = copyBaseline ? _rosterFingerprint(copy) : null;
      const sameAsRoot = copyComparable === rootComparable;
      const sameAsPrev = !!prevComparable && copyComparable === prevComparable;
      const staleCopy = previous ? copyRev < prevRev : copyRev < rootRev;
      const canFollow = adoptedThis || staleCopy || (!previous ? sameAsRoot : (copyRev === prevRev && sameAsPrev));
      // ★显式持久分叉标记优先于 stale 版本判断：哪怕之后的同步曾失败、版本差被拉大，
      //   已见分叉也永不再被当成“上次失败旧副本”覆盖。（标记由下面 preserved 分支首次落下。）
      if (copy.metadata?.rosterLocalFork === true) {
        if (!sameAsRoot) {
          if (copyRev !== rootRev) {
            await models.ChronicleV2.updateOne({ _id: copy._id }, { $set: { 'metadata.rosterSyncRev': rootRev } });
          }
          preserved++;
          continue;
        }
        // 若档内又改回与模板完全一致，则清掉分叉标记，重新归为基线镜像。
        await models.ChronicleV2.updateOne({ _id: copy._id }, { $unset: { 'metadata.rosterLocalFork': 1 }, $set: { 'metadata.rosterSyncRev': rootRev, 'metadata.rosterBaselineHash': rootFingerprint, 'beadManifest.flesh.rawText': rootRawText } });
        updated++;
        continue;
      }
      // ★上次成功同步的基线指纹：副本当前内容已改（哈希≠所记基线）即档内自演化，先于 stale 版本判断；
      //   即使同步从未成功、marker 尚未落下，首次失败重试也绝不会把已改副本覆盖。
      if (!sameAsRoot && copyBaseline && copyFingerprint !== copyBaseline) {
        await models.ChronicleV2.updateOne(
          { _id: copy._id },
          { $set: { 'metadata.rosterLocalFork': true, 'metadata.rosterSyncRev': rootRev } }
        );
        preserved++;
        continue;
      }
      if (!sameAsRoot && !canFollow) {
        // ★首次确认分叉：落持久 marker + 把副本版本标到 current rootRev；之后即使经历同步失败，
        //   上面的 marker 先判仍 preserved，绝不让 stale 版本差覆盖档内自演化。
        await models.ChronicleV2.updateOne(
          { _id: copy._id },
          { $set: { 'metadata.rosterLocalFork': true, 'metadata.rosterSyncRev': rootRev } }
        );
        preserved++;
        continue;
      }
      if (sameAsRoot && copy.beadManifest?.flesh?.rawText === rootRawText && copyRev === rootRev) continue;
      if (sameAsRoot && !adoptedThis && !staleCopy && copyRev === rootRev) {
        // 内容已经一致，仅旧 rawText 派生字段坏了：允许修派生文本（不改业务字段）。
        if (copy.beadManifest?.flesh?.rawText !== rootRawText) {
          await models.ChronicleV2.updateOne({ _id: copy._id }, { $set: { 'beadManifest.flesh.rawText': rootRawText } });
          updated++;
        }
        continue;
      }
      {
        const setCopy = {
          summary: root.summary, ageTag: root.ageTag, spacetime: root.spacetime,
          'beadManifest.flesh.rawText': rootRawText,
          'metadata.rosterSyncRev': rootRev,
          'metadata.rosterBaselineHash': rootFingerprint
        };
        if (root.metadata?.roster) setCopy['metadata.roster'] = root.metadata.roster;
        const r = await models.ChronicleV2.updateOne({ _id: copy._id }, { $set: setCopy });
        updated += Number(r?.modifiedCount) || 0;
      }
    }
    _probe('名册-同步', `根=${root.entryId} 档数=${saves.length} 新增=${added} 更新=${updated} 认亲=${adopted} 保留=${preserved}`);
    return { ok: true, added, updated, adopted, preserved };
  } catch (e) {
    Logger.warn('[RosterFacts] 名册模板→全档同步失败（不阻塞主写）:', e.message);
    return { ok: false, reason: 'sync_error', added, updated, adopted, preserved };
  }
}

/**
 * ★名册面板手动「填入」：模板正源的一整个势力名册 → 所选有效存档（saveId）或全部未软删有效存档（saveId=null）。
 *   沿用同一基线守卫：补缺副本；仍与上次同步基线同文的更新；档内分叉（localFork/baselineHash）保留；不删档内条目。
 *   只写档内副本，不改模板根。
 */
async function syncFactionRosterTemplate({ gameId, factionId, saveId = null } = {}) {
  const empty = { added: 0, updated: 0, adopted: 0, preserved: 0, failed: 0 };
  if (!gameId || !factionId) return { ok: false, reason: 'param_missing', roots: 0, saves: 0, ...empty };
  const models = require('../models');
  try {
    let targetIds = null;
    if (saveId !== null && saveId !== undefined && saveId !== '') {
      if (String(saveId) === '__template__') return { ok: false, reason: 'invalid_save', roots: 0, saves: 0, ...empty };
      const s = await models.UserSave.findOne({ _id: String(saveId), gameId, isDeleted: { $ne: true } }).select('_id').lean();
      if (!s) return { ok: false, reason: 'save_not_found', roots: 0, saves: 0, ...empty };
      targetIds = [String(s._id)];
    } else {
      const saves = await models.UserSave.find({ gameId, isDeleted: { $ne: true } }).select('_id').lean();
      targetIds = saves.map(s => String(s._id));
    }
    const roots = await models.ChronicleV2.find({
      gameId, saveId: '__template__', ownerType: 'faction', ownerId: String(factionId),
      qianlong: true, source: 'qianlong_framework', eventType: 'yaobian', layerType: 'era',
      'targetCharIds.0': { $exists: true }
    }).select('entryId').lean();
    const totals = { ...empty };
    for (const r of roots) {
      const res = await syncRosterEntryToSaves({ entryId: r.entryId, previous: null, saveIds: targetIds });
      if (res.ok) {
        totals.added += res.added || 0; totals.updated += res.updated || 0;
        totals.adopted += res.adopted || 0; totals.preserved += res.preserved || 0;
      } else totals.failed++;
    }
    const scope = saveId ? String(saveId) : '__all__';
    _probe('名册-填入', `势力=${String(factionId).slice(-6)} 目标=${saveId ? String(saveId).slice(-8) : '全部有效档'} 根=${roots.length} 档=${targetIds.length} 新增=${totals.added} 更新=${totals.updated} 认亲=${totals.adopted} 保留=${totals.preserved} 失败=${totals.failed}`);
    return { ok: totals.failed === 0, ...(totals.failed ? { reason: 'sync_error' } : {}), scope, roots: roots.length, saves: targetIds.length, ...totals };
  } catch (e) {
    Logger.warn('[RosterFacts] 手动名册填入失败:', e.message);
    return { ok: false, reason: 'sync_error', roots: 0, saves: 0, ...empty };
  }
}

/**
 * ★TD-20261222-ROSTER-LEADER-TIME · 名册专用修订写口（唯一入口，不走通用潜龙事件 PUT）。
 * 可改：summary（叙事主体）、kind、broughtBy/role/origin（轻标注）、spacetime（日历年→机器重算 ageTag）。
 * 不可改：layerType/flesh/source/targetCharIds/personType/ageTag 手填；模板原件修订后按
 * materializedFrom 同步其档内副本（同一条史实在各档应同一内容/时间）。
 */
async function updateRosterEntry(input = {}) {
  const { factionId, entryId } = input;
  if (!factionId || !entryId) return { ok: false, reason: 'param_missing' };
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined;
  const fields = ['summary', 'kind', 'broughtBy', 'role', 'origin', 'spacetime'];
  if (!fields.some(has)) return { ok: false, reason: 'param_missing' };
  const models = require('../models');
  const bead = await models.ChronicleV2.findOne({
    entryId: String(entryId), ownerType: 'faction', ownerId: String(factionId),
    qianlong: true, source: 'qianlong_framework', eventType: 'yaobian', layerType: 'era',
    'targetCharIds.0': { $exists: true }
  }).select('entryId saveId ageTag spacetime summary metadata.roster metadata.rosterSyncRev').lean();
  if (!bead) return { ok: false, reason: 'not_found' };
  // 模板正源是唯一可改写口：副本随 materializedFrom 同改，避免只改副本造成源与档分叉。
  if (bead.saveId !== '__template__') return { ok: false, reason: 'template_only' };

  const setRoot = {};
  if (has('kind') && !ROSTER_KINDS.includes(input.kind)) return { ok: false, reason: 'kind_invalid' };
  if (has('summary')) {
    const s = String(input.summary ?? '').trim();
    if (!s) return { ok: false, reason: 'summary_invalid' };
    if (s !== bead.summary) {
      setRoot.summary = s;
      // ★名册规范：summary 一改，beadManifest.flesh.rawText 必须同步成「【对话】+summary」。
      setRoot['beadManifest.flesh.rawText'] = `【对话】${s}`;
    }
  }

  const hadMeta = !!(bead.metadata && bead.metadata.roster);
  const baseMeta = hadMeta
    ? { ...bead.metadata.roster }
    : { kind: 'join', origin: '', broughtBy: '', role: '', personType: 'character' };
  const nextMeta = { ...baseMeta };
  if (has('kind')) nextMeta.kind = input.kind;
  for (const k of ['broughtBy', 'role', 'origin']) {
    if (has(k)) nextMeta[k] = String(input[k] ?? '');
  }
  // ★只有实际变了才写 metadata.roster（前端每次都会带 kind+broughtBy，同值不得冒充修订 → rev+1）。
  if (JSON.stringify(nextMeta) !== JSON.stringify(baseMeta)) {
    setRoot['metadata.roster'] = nextMeta;
  }

  let ageTag = bead.ageTag;
  let storedSpacetime = bead.spacetime;
  if (has('spacetime')) {
    const sp = normalizeRosterTime(input.spacetime);
    if (!sp) return { ok: false, reason: 'spacetime_invalid' };
    const oldSp = bead.spacetime || {};
    // ★前端表单只填年/月/日、不传 hour：未提供 hour 时保留原 hour（不能把预填 ymd 的保存当成清 hour）。
    const inputSp = input.spacetime || {};
    const hourProvided = Object.prototype.hasOwnProperty.call(inputSp, 'hour')
      && inputSp.hour !== undefined && inputSp.hour !== null && inputSp.hour !== '';
    storedSpacetime = {
      year: sp.year, month: sp.month ?? null, day: sp.day ?? null,
      hour: hourProvided ? sp.hour : (oldSp.hour ?? null)
    };
    ageTag = await computeRosterAgeTag(factionId, sp.year);
    const sameSpacetime = oldSp.year === storedSpacetime.year
      && (oldSp.month ?? null) === storedSpacetime.month
      && (oldSp.day ?? null) === storedSpacetime.day
      && (oldSp.hour ?? null) === storedSpacetime.hour;
    // ★真实前端每次保存都会回传预填的同一个 spacetime；同值不得冒充修订、不得升版。
    if (!sameSpacetime || ageTag !== bead.ageTag) {
      setRoot.spacetime = storedSpacetime;
      setRoot.ageTag = ageTag;
    }
  }

  let updatedCopies = 0;
  let syncResult = null;
  if (Object.keys(setRoot).length) {
    // ★每次模板实质性变更：同步版本 +1（用于“失败后自愈 vs 档内分叉保护”的区分）。
    setRoot['metadata.rosterSyncRev'] = Number(bead.metadata?.rosterSyncRev || 0) + 1;
    await models.ChronicleV2.updateOne({ _id: bead._id }, { $set: setRoot });
  }
  // ★无论本次是否有字段变化，都走全档基线同步：
  //   · 新/修订的模板基线条目收敛全部有效存档；缺副本补齐；旧无锚同文认亲；
  //   · 上次同步失败留下的旧基线副本（rev 落后、baselineHash 仍匹配）可被识别并自愈；
  //   · 档内分叉（localFork / baselineHash 不匹配）保留；无锚且不同文的档内新条目不被改。
  syncResult = await syncRosterEntryToSaves({ entryId, previous: bead });
  updatedCopies = (syncResult?.updated || 0) + (syncResult?.added || 0);
  return {
    ok: true,
    unchanged: !Object.keys(setRoot).length,
    entryId: String(entryId),
    summary: setRoot.summary !== undefined ? setRoot.summary : bead.summary,
    kind: nextMeta.kind || 'join',
    spacetime: storedSpacetime,
    ageTag,
    updatedCopies,
    ...(syncResult ? { syncedCopies: syncResult } : {})
  };
}

/**
 * ★2026-12-22 作者勘误：删除一条**模板正源**名册行，并同步删除其未分叉的 materializedFrom 副本。
 *   · 仅模板原件可删；副本直删 template_only（不能只删一个档的副本）。
 *   · 档内已分叉副本（rosterLocalFork）不删，改为 unset materializedFrom（保留为档内条目）。
 *   · 物理删除用于作者纠错（例如误触发的重复首领行）；正常名册流程仍以记离册为准。
 */
async function deleteRosterEntry({ factionId, entryId } = {}) {
  if (!factionId || !entryId) return { ok: false, reason: 'param_missing' };
  const models = require('../models');
  const bead = await models.ChronicleV2.findOne({
    entryId: String(entryId), ownerType: 'faction', ownerId: String(factionId),
    qianlong: true, source: 'qianlong_framework', eventType: 'yaobian', layerType: 'era',
    'targetCharIds.0': { $exists: true }
  }).lean();
  if (!bead) return { ok: false, reason: 'not_found' };
  if (bead.saveId !== '__template__') return { ok: false, reason: 'template_only' };
  const copies = await models.ChronicleV2.find({
    ownerType: 'faction', ownerId: String(factionId), qianlong: true,
    materializedFrom: String(entryId)
  }).lean();
  const rootComparable = _rosterComparable(bead);
  const isForkCopy = (c) => {
    if (c.metadata?.rosterLocalFork === true) return true;
    const baseline = c.metadata?.rosterBaselineHash;
    if (baseline) return _rosterFingerprint(c) !== baseline;
    // 无基线指纹时保守：内容已与当前根不同 → 当分叉保留，不能误删。
    return _rosterComparable(c) !== rootComparable;
  };
  const forks = copies.filter(isForkCopy);
  const baseline = copies.filter(c => !isForkCopy(c));
  await models.ChronicleV2.deleteMany({ _id: { $in: [bead._id, ...baseline.map(c => c._id)] } });
  if (forks.length) {
    await models.ChronicleV2.updateMany({ _id: { $in: forks.map(c => c._id) } }, { $unset: { materializedFrom: 1 } });
  }
  _probe('名册-删除', `势力=${String(factionId).slice(-6)} 根=${entryId} 删副本=${baseline.length} 留分叉=${forks.length}`);
  return { ok: true, entryId: String(entryId), deletedRoot: 1, deletedCopies: baseline.length, keptForks: forks.length };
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
    // ★TD-20261222-ROSTER-LEADER-TIME：与 isRosterBead/buildRosterSegment 同一形状判据；
    //   普通势力事件（qianlong_api + targetCharId）不得混进名册列，也不能被专用改时口改。
    const q = {
      gameId, ownerType: 'faction', ownerId: String(factionId), qianlong: true,
      source: 'qianlong_framework', eventType: 'yaobian', layerType: 'era',
      'targetCharIds.0': { $exists: true }
    };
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

// ═══════════════════════════════════════════════════════════════════════════
// ★四层史书喂法 v3 · B 层名册三段分层（mode='layered'·2027-01-02）
//   认识论：在籍 ≠ 私下熟识；没想到 ≠ 不在宗门。
//   B0 册籍总目（给在册数字不给未熟人名）+ B1 点名查册（报名字查客观档案）+ B2 类别软摘录（相关具名+余量计数）。
//   与 A 层关系骨架并轨：knownRelationPersonIds 中的人不单列长行，只写 mergeNoteByPersonId 尾注文本。
//   legacy 模式（缺省）一字不动，独白链与旧锚零回归。
// ═══════════════════════════════════════════════════════════════════════════

function _rosterRowYear(r) {
  return Number(r?.spacetime?.year) || 0;
}
function _cmpRosterAsc(a, b) {
  const pa = [a.spacetime?.year, a.spacetime?.month, a.spacetime?.day].map(v => Number(v) || 0);
  const pb = [b.spacetime?.year, b.spacetime?.month, b.spacetime?.day].map(v => Number(v) || 0);
  for (let i = 0; i < 3; i++) { if (pa[i] !== pb[i]) return pa[i] - pb[i]; }
  const ta = a._createdMs || 0, tb = b._createdMs || 0;
  return ta - tb;
}

/** 纯函数：按 personId 折叠时间线名册行，组内最新一条为该人当前状态代表行 */
function foldLatestByPerson(rows) {
  const byId = new Map();
  const arr = (Array.isArray(rows) ? rows : []).map((r, i) => ({
    ...r,
    personId: String(r.personId || (r.targetCharIds && r.targetCharIds[0]) || ''),
    personName: r.personName || '',
    role: r.role != null ? r.role : String(r.metadata?.roster?.role || ''),
    broughtBy: r.broughtBy != null ? r.broughtBy : String(r.metadata?.roster?.broughtBy || ''),
    kind: r.kind || String(r.metadata?.roster?.kind || 'join'),
    _createdMs: r.createdAt ? new Date(r.createdAt).getTime() : i
  }));
  arr.sort(_cmpRosterAsc);
  for (const r of arr) {
    if (!r.personId) continue;
    byId.set(r.personId, r); // 后写覆盖先写 ⇒ 保最新时间行
  }
  return [...byId.values()];
}

/** 结构化名册行读取（layered 专用·同时解析 Character 与 UserCharacter；不触碰 listRoster 原契约） */
async function _loadLayeredRosterRows({ factionId, gameId = '', saveId = null }) {
  const models = require('../models');
  const q = {
    ownerType: 'faction', ownerId: String(factionId), qianlong: true,
    source: 'qianlong_framework', eventType: 'yaobian', layerType: 'era',
    'targetCharIds.0': { $exists: true }
  };
  if (gameId) q.gameId = gameId;
  if (saveId) q.saveId = saveId;
  const beads = await models.ChronicleV2.find(q)
    .select('entryId summary ageTag spacetime targetCharIds metadata.roster createdAt')
    .sort({ 'spacetime.year': 1, 'spacetime.month': 1, 'spacetime.day': 1, createdAt: 1 })
    .limit(300).lean();
  const ids = [...new Set(beads.map(b => String((b.targetCharIds || [])[0] || '')).filter(Boolean))];
  const nameOf = new Map();
  if (ids.length) {
    const [chars, ucs] = await Promise.all([
      models.Character.find({ _id: { $in: ids } }).select('name').lean().catch(() => []),
      (models.UserCharacter ? models.UserCharacter.find({ _id: { $in: ids } }).select('name').lean().catch(() => []) : Promise.resolve([]))
    ]);
    for (const c of (Array.isArray(chars) ? chars : [])) if (c && c.name) nameOf.set(String(c._id), c.name);
    for (const u of (Array.isArray(ucs) ? ucs : [])) if (u && u.name) nameOf.set(String(u._id), u.name);
  }
  return beads.map(b => {
    const pid = String((b.targetCharIds || [])[0] || '');
    const r = b.metadata?.roster || {};
    return {
      entryId: String(b.entryId || ''), personId: pid,
      personName: nameOf.get(pid) || '',   // 用名非 ID：解析不到留空，渲染前丢弃
      origin: r.origin || '', broughtBy: r.broughtBy || '', role: r.role || '', kind: r.kind || 'join',
      ageTag: b.ageTag || '', spacetime: b.spacetime || null, summary: b.summary || ''
    };
  });
}

async function planRosterLayeredFeed({
  character = {}, gameId = '', saveId = null, playerMessage = '',
  relevanceSignals = null, knownRelationPersonIds = [], vectorScoreFn = null, nowYear: nowYearArg = null
} = {}) {
  const kr = require('./knowledgeRelevance');
  const emptyStats = { beads: 0, folded: 0, activeCount: 0, b0: 0, b1: 0, b2: 0, merged: 0, restCount: 0, capDropped: 0, vectorMode: vectorScoreFn ? 'ok' : 'off' };
  const selfName = character?.name || character?.characterName || '';
  const selfId = String(character?._id || character?.characterId || '');
  const factionId = String(character?.factionId || '').trim();
  if (!factionId) {
    _probe('名册-判定', `角色=${selfName || selfId || '-'} 势力=无 给=否（非成员·layered）`);
    return { segmentText: '', mergeNoteByPersonId: {}, stats: emptyStats };
  }
  try {
    const models = require('../models');
    const rows = await _loadLayeredRosterRows({ factionId, gameId, saveId });
    const foldedAll = foldLatestByPerson(rows);
    const knownSet = new Set((Array.isArray(knownRelationPersonIds) ? knownRelationPersonIds : [...(knownRelationPersonIds || [])]).map(String));

    let nowYear = Number(nowYearArg) || null;
    if (!nowYear && saveId && models.UserSave) {
      try {
        const sv = await models.UserSave.findById(saveId).select('data.worldState.gameTime').lean().catch(() => null);
        nowYear = Number(sv?.data?.worldState?.gameTime?.year) || null;
      } catch (_) { nowYear = null; }
    }
    const yearsAgoSuffix = (r) => {
      const y = _rosterRowYear(r);
      return (nowYear && y && nowYear > y) ? `（距今约 ${nowYear - y} 年）` : '';
    };

    const activeRows = foldedAll.filter(r => r.kind !== 'leave' && r.personName && String(r.summary || '').trim());
    const activeCount = activeRows.length;
    const activeById = new Map(activeRows.map(r => [r.personId, r]));

    const msg = String(playerMessage || '');
    const signals = relevanceSignals || kr.buildRelevanceSignals({ character, playerMessage: msg, recentTurns: [], personDirectory: foldedAll.filter(r => r.personName).map(r => ({ id: r.personId, name: r.personName })) });
    const relTags = Array.isArray(character?.relationshipTags) ? character.relationshipTags : [];

    const mergeNoteByPersonId = {};
    let merged = 0;
    const handledActive = new Set(); // 已在名册独立行或并轨尾注中提到的在册人

    // ── B1 点名查册（最高优先，不受 MIN_PERSON_SCORE 限制；排除自己避免与自己总目重复）──
    const b1Items = [];
    for (const r of foldedAll) {
      if (r.personId === selfId || !r.personName) continue;
      const named = (signals.explicitPersonIds && typeof signals.explicitPersonIds.has === 'function' && signals.explicitPersonIds.has(r.personId))
        || (r.personName.length >= 2 && msg.includes(r.personName));
      if (!named) continue;
      handledActive.add(r.personId);
      if (knownSet.has(r.personId)) {
        if (!mergeNoteByPersonId[r.personId]) { mergeNoteByPersonId[r.personId] = r.role || '在册'; merged++; }
        continue;
      }
      b1Items.push({ prio: 4, disp: 1, seq: b1Items.length, text: `${r.summary}${yearsAgoSuffix(r)}`, pid: r.personId });
    }

    // ── B2 类别/归属软摘录（active 在册、未被 B1 处理者，score≥MIN_PERSON_SCORE 取前 ROSTER_EXCERPT_CAP）──
    const scored = [];
    let vectorMode = vectorScoreFn ? 'ok' : 'off';
    for (const r of activeRows) {
      if (r.personId === selfId || handledActive.has(r.personId)) continue;
      let cos = 0;
      if (vectorScoreFn) {
        try { const v = await vectorScoreFn(r, signals); if (Number.isFinite(Number(v))) cos = Number(v); }
        catch (_) { vectorMode = 'down'; }
      }
      const s = kr.scorePersonCandidate({
        personId: r.personId, personName: r.personName, role: r.role, broughtBy: r.broughtBy,
        selfId, selfName, relationshipTags: relTags, signals, cosineSim: cos
      });
      if (s.total >= MIN_PERSON_SCORE) scored.push({ r, score: s.total });
    }
    scored.sort((a, b) => (b.score - a.score) || (_rosterRowYear(b.r) - _rosterRowYear(a.r)));
    const b2Picked = scored.slice(0, ROSTER_EXCERPT_CAP);
    const b2Items = [];
    for (const item of b2Picked) {
      const r = item.r;
      handledActive.add(r.personId);
      if (knownSet.has(r.personId)) {
        if (!mergeNoteByPersonId[r.personId]) { mergeNoteByPersonId[r.personId] = r.role || '在册'; merged++; }
        continue;
      }
      b2Items.push({ prio: 2, disp: 2, seq: b2Items.length, text: `${r.summary}${yearsAgoSuffix(r)}`, pid: r.personId });
    }

    // ── B0 总目行（在册人数 >0 才出）与 self 行与余量计数行 ──
    const b0Items = activeCount > 0
      ? [{ prio: 3, disp: 0, seq: 0, text: `册籍总目：本宗在册名录 ${activeCount} 人（在籍≠熟识）` }] : [];

    // self 行（她自己最新名册状态，仅在未被点名覆盖时补位，优先级低于 B1/B2）
    const selfRep = foldedAll.find(r => r.personId === selfId && r.personName && String(r.summary || '').trim());
    const selfItems = selfRep ? [{ prio: 1.5, disp: 3, seq: 0, text: `${selfRep.summary}${yearsAgoSuffix(selfRep)}` }] : [];

    // 余量计数：完全未在 prompt 任何 A/B 行里出现过的在册他人（不含 knownSet 已覆盖的 A 熟人）
    const restCount = activeRows.filter(r => r.personId !== selfId
      && !knownSet.has(r.personId)
      && !handledActive.has(r.personId)).length;
    const hasTopicRoster = (signals.topicHints && (signals.topicHints.has('sect_roster') || signals.topicHints.has('mentorship_down')));
    const extraItems = (restCount > 0 && (hasTopicRoster || b1Items.length > 0 || b2Items.length > 0 || merged > 0))
      ? [{ prio: 1, disp: 4, seq: 0, text: `册上另有在册人员 ${restCount} 人（名录在册，未逐一唤起）` }] : [];

    const allItems = [...b1Items, ...b0Items, ...b2Items, ...selfItems, ...extraItems];
    const chosen = [...allItems].sort((a, b) => (b.prio - a.prio) || (a.seq - b.seq)).slice(0, ROSTER_CAP);
    chosen.sort((a, b) => (a.disp - b.disp) || (a.seq - b.seq));
    const capDropped = Math.max(0, allItems.length - chosen.length);

    const lines = chosen.map(it => `${LINE}${it.text}`);
    const segmentText = lines.length ? `\n${SEG_TITLE_LAYERED}\n${lines.join('\n')}` : '';
    const stats = {
      beads: rows.length, folded: foldedAll.length, activeCount,
      b0: b0Items.length && chosen.some(c => c.disp === 0) ? 1 : 0,
      b1: chosen.filter(c => c.disp === 1).length,
      b2: chosen.filter(c => c.disp === 2).length,
      merged, restCount: chosen.some(c => c.disp === 4) ? restCount : 0,
      capDropped, vectorMode
    };
    _probe('名册-判定', `角色=${selfName || '-'} 势力=${factionId} 珠=${rows.length} 折叠人=${foldedAll.length} 在册=${activeCount} 模式=layered B1=${stats.b1} B2=${stats.b2} 并轨=${merged} 给=${segmentText ? '是' : '否'}`);
    if (segmentText) _probe('名册-注入', `角色=${selfName || '-'} 行数=${lines.length} 关系并轨=${merged} 向量=${vectorMode}`);
    return { segmentText, mergeNoteByPersonId, stats };
  } catch (e) {
    Logger.warn('[RosterFacts] layered 名册段构建失败（降级空段·不阻塞）:', e.message);
    _probe('名册-判定', `角色=${selfName || '-'} 给=否（layered异常降级）因=${String(e.message).slice(0, 60)}`);
    return { segmentText: '', mergeNoteByPersonId: {}, stats: emptyStats };
  }
}

async function buildRosterSegment(options = {}) {
  const p = options || {};
  if (p.mode === 'layered') {
    const plan = await planRosterLayeredFeed(p);
    return p.returnPlan === true ? plan : plan.segmentText;
  }
  return buildLegacyRosterSegment(p);
}

module.exports = {
  buildRosterSegment,
  planRosterLayeredFeed,
  foldLatestByPerson,
  recordRosterEntry,
  listRoster,
  updateRosterEntry,
  deleteRosterEntry,
  resolveRosterTime,
  normalizeRosterTime,
  isRosterBead,
  rosterAgeTagFromFounding,
  syncRosterEntryToSaves,
  syncFactionRosterTemplate,
  ROSTER_KINDS,
  SEG_TITLE,
  SEG_TITLE_LAYERED,
  ROSTER_CAP,
  ROSTER_EXCERPT_CAP,
  MIN_PERSON_SCORE,
  ROSTER_NEGATIVE_LOOKUP
};
