// factionQianlongService — 势力过去态聚合（TD-FACTIONREL-TL1·读侧零写·单入口）
// 势力潜龙珠 = 存储框架珠（ownerType='faction'·由 ensureFactionFrameworkBeads 产出）
//   + faction_change 世界珠的**读侧投影**（事件珠归位 B 案·雷 2026-09-17 定音——零写零迁移）。
// 召回哲学 = 非全知三闸门（INTELSPREAD/会典74 第七条）：本服务出**全量**（观测台/作者面·上帝视角）；
//   玩家视角的闸门过滤由消费方叠加（面板/Prompt 侧）——本服务不做闸门。
// 失败降级（宁缺勿破）：异常 → 空结构 · 不阻塞调用方。
const Logger = require('../utils/logger');

const TRIGGER_LABEL = {
  // ★M19-3：leader_move 为旧口径（按位置变化），存量珠只读标注；新易主=leader_change
  leader_move: '首领异动（旧口径·按位置变化）',
  leader_change: '首领易位',
  leader_travel: '首领出行',
  member_gather: '成员汇聚',
  conflict_spark: '同场冲突',
  territory_change: '疆域易帜',
  faction_rel: '势力交涉',
  war: '征战',
  alliance_shift: '盟约之变'
};

// P1-FACTION：事件证据是读侧加性投影，不改 eventProjection.source='projection' 与 digest.events 旧形状。
// 这四个字段共用一份选择清单：查询漏选时必须报 projectionField，不得反咬旧珠缺值。
const EVENT_EVIDENCE_FIELDS = Object.freeze(['entryId', 'source', 'spacetime', 'yaoProfile']);
const EVENT_EVIDENCE_SELECT = EVENT_EVIDENCE_FIELDS.join(' ');

function _plain(value) {
  return value == null ? null : JSON.parse(JSON.stringify(value));
}

function _hasFactionEventEvidence(bead) {
  // 持久珠必有 entryId/source；纯文本 duck-type 夹具不因此获得新可选键。
  return !!(bead && (bead.entryId || bead.source || bead.yaoProfile));
}

function _projectFactionEventEvidence(bead, { summary = '', triggerLabel = '', selectedFields = EVENT_EVIDENCE_FIELDS } = {}) {
  const b = bead || {};
  const selected = new Set(selectedFields);
  const missing = [];
  const canRead = (field) => selected.has(field);
  const hexagram = canRead('yaoProfile') && b.yaoProfile && typeof b.yaoProfile.hexagram === 'string'
    ? b.yaoProfile.hexagram.trim() : '';

  if (!canRead('yaoProfile')) missing.push('projectionField:yaoProfile');
  else {
    if (b.yaoProfile == null) missing.push('eventYaoProfile');
    if (!hexagram) missing.push('eventHexagram');
  }
  if (!canRead('source')) missing.push('projectionField:source');
  else if (typeof b.source !== 'string' || !b.source.trim()) missing.push('eventSource');
  if (!canRead('entryId')) missing.push('projectionField:entryId');
  else if (typeof b.entryId !== 'string' || !b.entryId.trim()) missing.push('eventEntryId');

  let asOf = null;
  if (!canRead('spacetime')) missing.push('projectionField:spacetime');
  else if (!b.spacetime || typeof b.spacetime !== 'object') missing.push('eventAsOf');
  else {
    asOf = { at: _plain(b.spacetime), timeBasis: 'event' };
    for (const key of ['year', 'month', 'day', 'hour']) {
      if (b.spacetime[key] == null) missing.push(`eventAsOf.${key}`);
    }
  }

  return {
    summary: String(summary || ''),
    triggerLabel: String(triggerLabel || ''),
    yaoProfile: canRead('yaoProfile') ? _plain(b.yaoProfile) : null,
    source: canRead('source') && typeof b.source === 'string' && b.source.trim() ? b.source : null,
    entryId: canRead('entryId') && typeof b.entryId === 'string' && b.entryId.trim() ? b.entryId : null,
    asOf,
    missing
  };
}

function _probeFactionEventProjection({ surface, saveId = null, records = [], error = null }) {
  try {
    const { probe } = require('../utils/probeLogger');
    const saveTag = String(saveId || '').slice(-6) || '全档';
    if (error) {
      probe('象数-势力-事件投影', `读=失败 面=${surface} 档=${saveTag}`);
      return;
    }
    const list = Array.isArray(records) ? records.filter((x) => x && x.evidence) : [];
    const hexOf = (x) => String(x.evidence.yaoProfile?.hexagram || '').trim();
    const currentOf = (x) => String(x.currentHexagram || '').trim();
    const withHex = list.filter((x) => hexOf(x)).length;
    const missingHex = list.filter((x) => x.evidence.missing.includes('eventHexagram')).length;
    const different = list.filter((x) => hexOf(x) && currentOf(x) && hexOf(x) !== currentOf(x));
    const differentNames = [...new Set(different.map((x) => x.factionName).filter(Boolean))];
    const unselected = [...new Set(list.flatMap((x) => x.evidence.missing
      .filter((code) => code.startsWith('projectionField:'))
      .map((code) => code.slice('projectionField:'.length))))];
    const missing = [...new Set(list.flatMap((x) => x.evidence.missing
      .filter((code) => !code.startsWith('projectionField:'))))];
    probe('象数-势力-事件投影',
      `读=成功 面=${surface} 档=${saveTag} 事件=${list.length} 有卦=${withHex} 缺卦=${missingHex}`
      + ` 当前异卦=${different.length} 异卦势力=${differentNames.join('、') || '无'}`
      + ` 未选=${unselected.join(',') || '无'} 缺=${missing.join(',') || '无'}`);
  } catch (_) { /* 埋点静默 */ }
}

/**
 * 势力过去态（框架珠 + 事件珠投影）
 * @param {Object} p - { gameId, factionId, saveId?, eventLimit? }
 * @returns {Promise<{faction:{id,name}, frameworkBeads:Array, eventProjection:Array, eventEvidence?:Array}>}
 */
async function getFactionPast({ gameId, factionId, saveId = null, eventLimit = 20 }) {
  const empty = { faction: null, frameworkBeads: [], eventProjection: [] };
  try {
    if (!gameId || !factionId) return empty;
    const { Faction, ChronicleV2 } = require('../models');
    const faction = await Faction.findById(factionId).select('_id name factionType hexagram foundingTime isRogueCollective').lean();
    if (!faction) return empty;

    // ① 存储框架珠（势力潜龙珠本体·TL-1a 产物）
    const fq = { gameId, ownerType: 'faction', ownerId: String(faction._id), qianlong: true };
    if (saveId) fq.saveId = saveId;
    const frameworkBeads = await ChronicleV2.find(fq)
      .select('entryId layerType ageTag summary flesh spacetime source narrativeDensity')
      .sort({ layer: -1 })
      .limit(500)
      .lean();

    // ② 事件珠读侧投影（faction_change 世界珠·用名匹配主/对两侧·最新 N 条）
    const evQ = {
      gameId,
      ownerType: 'world',
      eventType: 'faction_change',
      $or: [
        { 'metadata._factionName': faction.name },
        { 'metadata._factionTargetName': faction.name }
      ]
    };
    if (saveId) evQ.saveId = saveId;
    const evBeads = await ChronicleV2.find(evQ)
      .select(`summary metadata._factionTrigger metadata._factionTargetName metadata._factionRelationEvent createdAt ${EVENT_EVIDENCE_SELECT}`)
      .sort({ createdAt: -1 })
      .limit(eventLimit)
      .lean();
    const eventProjection = evBeads.map((b) => ({
      entryId: b.entryId,
      summary: b.summary || '',
      spacetime: b.spacetime || null,
      trigger: b.metadata?._factionTrigger || '',
      triggerLabel: TRIGGER_LABEL[b.metadata?._factionTrigger] || b.metadata?._factionTrigger || '变化',
      relationEvent: b.metadata?._factionRelationEvent || '',
      targetFactionName: b.metadata?._factionTargetName || '',
      source: 'projection'   // 读侧投影标记（非存储势力珠）
    }));
    const eventEvidence = evBeads.filter(_hasFactionEventEvidence).map((b) => _projectFactionEventEvidence(b, {
      summary: b.summary || '',
      triggerLabel: TRIGGER_LABEL[b.metadata?._factionTrigger] || b.metadata?._factionTrigger || '变化'
    }));

    // 探针（消费侧·用名非ID·静默）
    try {
      const { probe } = require('../utils/probeLogger');
      probe('潜龙-势力-读取', `势力=${faction.name} 框架珠=${frameworkBeads.length} 事件投影=${eventProjection.length}`);
    } catch (_) { /* 埋点静默 */ }

    const result = {
      faction: { id: String(faction._id), name: faction.name, factionType: faction.factionType || '', hexagram: faction.hexagram || '', foundingTime: faction.foundingTime || null, isRogueCollective: !!faction.isRogueCollective },
      frameworkBeads,
      eventProjection
    };
    if (eventEvidence.length) result.eventEvidence = eventEvidence;
    _probeFactionEventProjection({
      surface: 'past', saveId,
      records: eventEvidence.map((evidence) => ({ factionName: faction.name, currentHexagram: faction.hexagram, evidence }))
    });
    return result;
  } catch (e) {
    _probeFactionEventProjection({ surface: 'past', saveId, error: e });
    Logger.warn('[FactionQianlong] 势力过去态读取失败（降级·不阻塞）:', e.message);
    return empty;
  }
}

/**
 * ★D-3(i)（`TD-20260930-D3`·负责人 2026-09-30 裁「**(i)+(iii) 打包·(ii) 缓**」·源 `INV-20260929-P01 §七 Q-2` /
 *   `TD-20260929-DING4 §三`）：`fwQ`（框架珠高层池·见 `getFactionPastDigest` ①）的 **`source` 白名单**
 *   —— **只认产出层骨架珠**（`qianlong_framework`）。
 *
 * ── 为什么必须具名（不把常量写死在查询里）────────────────────────────────────────────
 *   ① 这个池判的是「**每势力当前进行层**」：`topAgeTag` 经 `:251` → `chronicleQueryEngineV2._getFactionRel`
 *      → `promptAssembler.js:735` **渲入 AI 段**（`立宗于大荒历N年（第N会·进行中）`）⇒ 它取的必须是
 *      **产出层框架珠**的 `ageTag`（由 `qianlongService.js:270/288/313/338` 渲染的**序数**），
 *      **不是**编辑器里作者手写的自由文本（`routes/qianlong.js:771` `ageTag: ageTag || ''` 原样落库）。
 *   ② 病（`P01 §五 R-a`）：`fwQ` 原本**不筛 `source`**，而 validator `createEventBead.layerType`
 *      枚举**含 `cycle`**（`validators/index.js:928`·**不含 `epoch`**）⇒ 作者只要把某颗势力珠的层级选成
 *      「运」，该珠即进池；而它的 `ageTag`（如「大荒历1268000年」）**正则解析返 0**（见 `:143` 的 (iii) 告警）
 *      ⇒ 同层恒排最后；**若该 (势力, 档) 在 `{epoch,cycle}` 层本无框架珠**（真库实取 2026-09-30：
 *      4 势力 × 19 活档 = **76 组里 52 组**是此形态），作者笔珠**就成了 `topAgeTag`** ⇒ 自由文本进 AI 段。
 *   ③ ★取值口径（我实取·库 `galgame` · 集合 `chronicle-v2` · 条件 = `fwQ` 逐字）：
 *      池 **2,828** 颗 **100% `qianlong_framework`**（`source` 缺/空 = **0**）· 全库同形池（不限 gameId）亦 100%
 *      ⇒ **白名单只收这一个值**：今天**一颗不挡**（收窄前后逐 (ownerId,saveId) 28 组 `topAgeTag` 全同），
 *      也不放（非产出层的珠一律不进）——多收任何值都是把「作者手笔」重新请回这个池。
 *   ④ 珠种**二值不新增第五值**（本文件 `:182` 旁注 · `chronicleQueryEngineV2.js:2532`）：
 *      `qianlong_framework` = 产出层骨架珠（本池）/ `qianlong_api` = 编辑器作者笔珠（**事件**面·走 `:183` `edQ`）。
 *      ★不许把 `qianlong_api` 加进本白名单——那正是本行要挡的那颗（其合法出口是「近事」行，不是「源流」行）。
 *   ⑤ ★同型面（`N2G §五 副触发` / `§六 丁`：血肉池 `flQ` `:206` 同样不筛 `source`）**不在本批**
 *      （D-3 只裁 `fwQ`）⇒ **只报不改**，见本批回执 §九-2。
 *
 * @type {ReadonlyArray<string>} `fwQ` 的 `source` 白名单（收窄用；**不是**全库 source 枚举）
 */
const FWQ_FRAMEWORK_SOURCES = Object.freeze(['qianlong_framework']);

/**
 * 势力过去态·叙事摘要（TD-FACTIONREL-TL5·读侧零写·简明口径）
 * 每势力 { factionId, foundingYear, topAgeTag, events:[{summary, triggerLabel}], eventEvidence?:Array }
 * 三条查询：① 框架珠高层（epoch/cycle·按 ownerId 取最高层 ageTag·同层取序数最大）
 *   + ② faction_change 世界珠近 60 条（按主名归组取 2）
 *   + ③ 编辑器事件珠近 60 条（★TL-5b·雷 2026-09-19 定音：source='qianlong_api'·按 ownerId 归组取 2·排 ② 后·跨②③按 summary 去重）
 * 失败降级空数组（宁缺勿破·不阻塞主链）。
 */
async function getFactionPastDigest({ gameId, saveId = null }) {
  try {
    if (!gameId) return [];
    // ★UserSave（N-3 传播闸·TD-20261002-PROPAGATE）：saveId 在参时取玩家当前场景/现在时刻——
    //   既有 mock（无 UserSave 键）⇒ undefined ⇒ 护栏短路 ⇒ 不过闸（缺省诚实·令 §八.4 撞红预案承重支）
    const { Faction, ChronicleV2, UserSave } = require('../models');
    const { toTotalYears } = require('../config/time-hierarchy');
    // ★headquarters（N-3 传播闸）：势力总坛 = 近事发生地（P1 §一：势力珠 0% 场景锚 ⇒ dist 从总坛出发）
    const factions = await Faction.find({ gameId }).select('_id name foundingTime isRogueCollective headquarters hexagram').lean();
    if (!factions.length) return [];
    // ★★令 B P2-2 / Q4（雷 2026-10-22 定音）：faction ownerId 先认 `_id`；旧 name 值域只登记、归一，
    //   不把 name 当作另一个势力去混算。③ 编辑器事件珠按 ownerId 归组时，先查 _id，命不中再按 name→_id 归一。
    const factionById = new Map((Array.isArray(factions) ? factions : []).map((f) => [String(f._id), f]));
    const factionByName = new Map((Array.isArray(factions) ? factions : []).map((f) => [String(f.name || ''), f]));
    const legacyOwnerNames = new Set();

    // ① 框架珠高层 ageTag（epoch/cycle·取每势力层级最高者·同层取序数最大=当前层）
    //   ★D-3(i)：`source` 白名单（具名常量见本文件 `FWQ_FRAMEWORK_SOURCES` 的理由注释）——只认产出层骨架珠
    const fwQ = { gameId, ownerType: 'faction', qianlong: true, layerType: { $in: ['epoch', 'cycle'] }, source: { $in: FWQ_FRAMEWORK_SOURCES } };
    if (saveId) fwQ.saveId = saveId;
    const fwBeads = await ChronicleV2.find(fwQ).select('ownerId layer ageTag').lean();
    // ★D-3(iii)：`ord=0` **不再静默**——解析失败即响亮告警（判据 + 档标 + 珠标）。
    //   ★**取值/排序语义一字未改**：下面那行正则字面量与 `return m ? Number(m[1]) : 0;` **逐字保留**
    //   （`D-2乙` 明令禁止动排序键：`P01 §四` 的「层优先 + 同层时间键」**不在本批**）⇒ 本处只多一条
    //   `if (!m)` 告警分支（**加性**·不改返回值、不改 `:151` 消费点的调用式）。
    //   ★告警读数口径：真库今天 `ord=0` = **0**（池 2,828 / 2,828 命中）⇒ 本告警**今天 0 次触发**；
    //     它的"会响"由反事实形态证（把某珠层级选成「运」⇒ `ageTag` 为「大荒历N年」形态 ⇒ 必响）。
    const ordOf = (tag) => {
      const m = /第(\d+)(会|运|世|年)/.exec(tag || '');
      if (!m) {
        Logger.warn(`[FactionQianlong] ★ord=0 告警（D-3(iii)·ageTag 不可解析）：判据=/第(\\d+)(会|运|世|年)/ 档=${saveId || '全档'} ageTag=${tag ? `'${tag}'` : '(空)'} —— 该珠在「当前进行层」排序中恒排最后；若本(势力,档)在 {epoch,cycle} 层无框架珠，它就会顶成 topAgeTag 并渲入 AI 段（源 P01 §五 R-a/R-c）`);
      }
      return m ? Number(m[1]) : 0;
    };
    const topByFaction = new Map();   // ownerId -> { layer, ord, ageTag }
    for (const b of fwBeads) {
      const k = String(b.ownerId);
      const cur = topByFaction.get(k);
      const ord = ordOf(b.ageTag);
      // 层级高者优先；同层取序数大者（当前进行层=最大序数）——★TL5 首验修正：同层取先见会把「第1会」顶掉「第7会」
      if (!cur || (b.layer ?? 0) > cur.layer || ((b.layer ?? 0) === cur.layer && ord > cur.ord)) {
        topByFaction.set(k, { layer: b.layer ?? 0, ord, ageTag: b.ageTag || '' });
      }
    }

    // ② 近事件（faction_change 世界珠·按主名归组取最新 2·同 summary 去重——★TL5 首验修正：同文重复进段）
    //   ★N-3：投影加 `spacetime`（传播闸的事件时刻·toTotalYears 权威换算）——只多取一键·零额外查询
    const evQ = { gameId, ownerType: 'world', eventType: 'faction_change' };
    if (saveId) evQ.saveId = saveId;
    const evBeads = await ChronicleV2.find(evQ)
      .select(`summary metadata._factionName metadata._factionTargetName metadata._factionTrigger createdAt ${EVENT_EVIDENCE_SELECT}`)
      .sort({ createdAt: -1 }).limit(60).lean();
    const evByName = new Map();   // factionName -> [{summary, triggerLabel}]
    for (const b of evBeads) {
      const names = [b.metadata?._factionName, b.metadata?._factionTargetName].filter(Boolean);
      for (const n of names) {
        const list = evByName.get(n) || [];
        if (list.length >= 2) continue;
        const sm = String(b.summary || '').slice(0, 60);
        if (list.some((x) => x.summary === sm)) continue;   // 同文去重
        const triggerLabel = TRIGGER_LABEL[b.metadata?._factionTrigger] || b.metadata?._factionTrigger || '变化';
        list.push({
          summary: sm,
          triggerLabel,
          _t: toTotalYears(b.spacetime || {}),   // ★N-3 内部键：事件时刻（年轴）·出段前必删（不外泄）
          _evidence: _hasFactionEventEvidence(b) ? _projectFactionEventEvidence(b, { summary: sm, triggerLabel }) : null
        });
        evByName.set(n, list);
      }
    }

    // ③ 编辑器事件珠（★TL-5b·雷 2026-09-19 定音：势力编辑器所建事件珠 source='qianlong_api' 此前完全不在查询里——
    //   「编辑器里写了，AI 永远看不见」收口。saveId 有则带（档内物化语义与 TL-4 Q-5 同口径）·空 summary 不进（进近事行=渲染垃圾）。
    //   source 判据对偶（§六 旁注）：qianlong_framework=产出层骨架珠 / qianlong_api=编辑器作者笔珠——珠种二值不新增第五值。
    const edQ = { gameId, ownerType: 'faction', source: 'qianlong_api', qianlong: true, summary: { $exists: true, $ne: '' } };
    if (saveId) edQ.saveId = saveId;
    const edBeads = await ChronicleV2.find(edQ)
      .select(`ownerId summary ageTag labels createdAt ${EVENT_EVIDENCE_SELECT}`)
      .sort({ createdAt: -1 }).limit(60).lean();
    const evByOwner = new Map();   // ownerId（势力 _id 串·比 ② 按名归组更直接）-> [{summary, triggerLabel}]
    for (const b of edBeads) {
      // ★Q4：本查询面只含**编辑器事件珠**（source=qianlong_api, qianlong=true）。
      //   真库 6 颗 ownerId=势力名 属 faction_month/system/qianlong:false，不在本查询面、由月报通道按名消费，
      //   无需也不应在此归一；编辑器历史名值今日 0，出现时先 _id、命不中再 name→_id 归一/留痕。
      const rawOwner = String(b.ownerId || '');
      if (!rawOwner) continue;
      let k = rawOwner;
      if (!factionById.has(k) && factionByName.has(rawOwner)) {
        k = String(factionByName.get(rawOwner)._id);
        legacyOwnerNames.add(rawOwner);
      }
      if (!factionById.has(k)) continue;   // 既非 _id 也非本档势力名 ⇒ 不硬造
      const list = evByOwner.get(k) || [];
      if (list.length >= 2) continue;
      const sm = String(b.summary || '').slice(0, 60);
      if (!sm) continue;   // 空串兜底不进（查询已滤·防御双保险——渲染垃圾防线）
      if (list.some((x) => x.summary === sm)) continue;   // ③ 内同文去重
      // ★N-3：`_t` = 事件时刻（年轴·传播闸用）——同 ② 内部键·出段前必删
      const triggerLabel = b.ageTag || '作者笔';
      list.push({
        summary: sm,
        triggerLabel,
        _t: toTotalYears(b.spacetime || {}),
        _evidence: _hasFactionEventEvidence(b) ? _projectFactionEventEvidence(b, { summary: sm, triggerLabel }) : null
      });   // ageTag 区分作者手笔·缺省「作者笔」
      evByOwner.set(k, list);
    }
    // ★Q4 留痕：旧 name 值域只登记，不静默改库、不混算；用名非 ID。
    if (legacyOwnerNames.size > 0) {
      try {
        const { probe } = require('../utils/probeLogger');
        probe('潜龙-势力-ownerId', `档=${saveId || '全档'} 旧名=${legacyOwnerNames.size}`
          + ` 名=${Array.from(legacyOwnerNames).join('、')} 归一=_id`);
      } catch (_) { /* 埋点静默 */ }
    }

    // ④ 血肉框架珠（★TL-7·雷 2026-09-22 定音「甲案先这么用着」；★TD-20261228-REL-EVENT-FACTION-FLESH 修订公共口径）：
    //   ★新边界（雷 2026-12-28 00:51 / 01:28 定音）：势力内部源流血肉（`renown !== true`）属「势力内部过去」，本族人自然知道、
    //     **外部人不可能从公共段拿到** ⇒ 从公共【势力局势】`血脉：` 行撤下，改由 `buildFactionChronicleSegment` 按成员 factionId 供给。
    //     本处公共 `fleshLines` **只收作者钦定「此事必传 / 天下皆知」（`renown === true`）** 的血肉，并在下方过 `hasArrived`
    //     场景传播梯度闸（必传 ≠ 已经人人知道，object.js:340；`renown:true` 公开珠不进成员内部段以免双份）。
    //   去重与排序沿用 T2A：判据取全文 `_fm`（不取截 120 渲染串）、由远及近（toTotalYears 升序）。
    //   `bead` 全文锚保留（供 promptAssembler A8 全文去重），`_t`/`_fm`/`_evSceneId` 为内部键，在下方过闸凑满 ≤2 后删除、绝不外泄。
    const flQ = { gameId, ownerType: 'faction', qianlong: true, layerType: { $in: ['epoch', 'cycle', 'era'] }, flesh: { $exists: true, $nin: ['', null] } };
    if (saveId) flQ.saveId = saveId;
    const flBeads = await ChronicleV2.find(flQ)
      .select('ownerId layerType ageTag flesh spacetime renown')
      .lean();
    const fleshByOwner = new Map();   // ownerId -> [{bead, ageTag, flesh, _fm, _t, _evSceneId}]（仅 renown:true 公共候选池）
    for (const b of flBeads) {
      if (b.renown !== true) continue;   // ★内部血肉不进公共段（默认 false / 缺省均视为内部）
      const k = String(b.ownerId || '');
      if (!k) continue;
      const list = fleshByOwner.get(k) || [];
      const fm = String(b.flesh || '').trim();
      if (!fm) continue;   // 空串兜底不进（查询已滤·防御双保险）
      if (list.some((x) => x._fm === fm)) continue;   // ④ 内同文去重（判据=全文）
      list.push({
        bead: b, ageTag: b.ageTag || '', flesh: fm.slice(0, 120), _fm: fm,
        _t: toTotalYears(b.spacetime || {}),
        _evSceneId: (b.spacetime && b.spacetime.sceneId) || null
      });
      fleshByOwner.set(k, list);
    }
    for (const [, list] of fleshByOwner) {
      list.sort((a, z) => a._t - z._t);   // 由远及近（截断推迟至下方 hasArrived 过闸之后，前 2 被拦时第 3 可递补）
    }

    // ── ★N-3 传播闸预取（TD-20261002-PROPAGATE·读侧零写）：玩家当前位置 + 现在时刻 ──
    //   一次 UserSave 查（saveId 在参才有闸）；缺省诚实（令 §八.3）：无 saveId / 无玩家场景 ⇒ 不过闸
    //   （观测台/作者面上帝视角照旧全量；既有 mock 无 UserSave ⇒ 护栏短路全绿·令 §八.4 撞红预案承重支）。
    let playerSceneId = null;
    let nowTotal = null;
    if (saveId && UserSave && typeof UserSave.findById === 'function') {
      const save = await UserSave.findById(saveId).select('data.worldState').lean().catch(() => null);
      const ws = (save && save.data && save.data.worldState) || {};
      playerSceneId = String(ws.currentLocation || '').trim() || null;
      // 现在时刻（年轴·与事件时刻同源 toTotalYears；缺 gameTime 按皇极元年起算=0——observatoryNpcService 同法）
      nowTotal = toTotalYears(ws.gameTime || { origin: 1, epoch: 1, cycle: 1, era: 1, year: 1, month: 1, day: 1, hour: 0 });
    }
    const propagationService = require('./propagationService');
    let inCount = 0;               // 探针：进过滤段的近事候选数（恒打含 0）
    let gatedCount = 0;            // 探针：被传播闸拦下数
    const gatedFactionNames = [];  // 探针：被拦势力名单（用名非 ID）
    const rows = [];
    for (const f of factions) {
      // ★跨②③同文去重（P1 修订·暗渊 N-2）：渲染端 seenEvents 键=summary|triggerLabel，②走 TRIGGER_LABEL 映射、
      //   ③走 ageTag/作者笔——同文不同 label 会漏重 ⇒ 去重必须在 digest 层按 summary 做；③ 排 ② 后（自动流优先·作者笔补位），总数不破每势力 ≤2
      const seen = new Set();
      const events = [];
      const eventEvidence = [];
      for (const x of (evByName.get(f.name) || []).concat(evByOwner.get(String(f._id)) || [])) {
        if (events.length >= 2) break;
        inCount += 1;
        // ★N-3 传播闸：发生地 = 该势力总坛（v1 近事珠 0% 场景锚·eventSceneId 取法留接口·令 §八.1）；
        //   未到 ⇒ 不进近事行（**不丢**——等传播到位自动出现）。缺玩家场景 ⇒ 短路不过闸（零传播查询）。
        if (playerSceneId && !(await propagationService.hasArrived({
          gameId,
          eventSceneId: null,
          factionHeadquarters: f.headquarters || null,
          eventTimeTotal: (x && typeof x._t === 'number') ? x._t : null,
          playerSceneId,
          nowTotal
        }))) {
          gatedCount += 1;
          if (!gatedFactionNames.includes(f.name)) gatedFactionNames.push(f.name);
          continue;
        }
        if (seen.has(x.summary)) continue;
        seen.add(x.summary);
        // ★重建干净行（`_t` 内部键不外泄——qianlong-faction 逐键 toEqual 锚 / A6 键集锚安全）
        events.push({ summary: x.summary, triggerLabel: x.triggerLabel });
        if (x._evidence) eventEvidence.push(x._evidence);
      }
      // ★公共血脉行（仅 renown:true 天下皆知血肉）过 N-3 传播梯度闸（与上方近事 events 同口径：无 playerSceneId 不过闸）
      const fleshCandidates = fleshByOwner.get(String(f._id)) || [];
      const fleshLines = [];
      for (const x of fleshCandidates) {
        if (fleshLines.length >= 2) break;
        if (playerSceneId && !(await propagationService.hasArrived({
          gameId,
          eventSceneId: x._evSceneId || null,
          factionHeadquarters: f.headquarters || null,
          eventTimeTotal: (x && typeof x._t === 'number') ? x._t : null,
          playerSceneId,
          nowTotal
        }))) {
          continue;   // 消息未传播到达本地 ⇒ 不进公共血脉行（不丢，等到达自动出现）
        }
        // 干净三键（bead/ageTag/flesh）与改前出段形状逐键一致，`_t`/`_fm`/`_evSceneId` 一律不外泄
        fleshLines.push({ bead: x.bead, ageTag: x.ageTag, flesh: x.flesh });
      }
      const row = {
        factionId: String(f._id),
        foundingYear: f.foundingTime?.year ?? null,
        topAgeTag: topByFaction.get(String(f._id))?.ageTag || '',
        events,
        fleshLines   // ★公共血脉行只含 renown:true 且已到站的公开血肉（键名保留、可选键不形变）
      };
      if (eventEvidence.length) row.eventEvidence = eventEvidence;
      rows.push(row);
    }
    // 探针 `传播-判定`（消费面·不只判定处）：档尾 6 位·近事入=N 闸=M·恒打含 0·闸名单用名非 ID
    try {
      const { probe } = require('../utils/probeLogger');
      probe('传播-判定',
        `档=${String(saveId || '').slice(-6)} 近事入=${inCount} 闸=${gatedCount}${gatedFactionNames.length ? ` 闸于=${gatedFactionNames.join('、')}` : ''}`);
    } catch (_) { /* 埋点静默 */ }
    _probeFactionEventProjection({
      surface: 'digest', saveId,
      records: rows.flatMap((row) => {
        const faction = factionById.get(String(row.factionId));
        return (row.eventEvidence || []).map((evidence) => ({
          factionName: faction?.name || '', currentHexagram: faction?.hexagram || '', evidence
        }));
      })
    });
    return rows;
  } catch (e) {
    _probeFactionEventProjection({ surface: 'digest', saveId, error: e });
    Logger.warn('[FactionQianlong] 过去态摘要失败（降级空数组）:', e.message);
    return [];
  }
}

/**
 * ★TD-20261228-REL-EVENT-FACTION-FLESH（件③·成员内部纪事读口·只读零写）：
 *   取某势力「非公开钦定」（renown !== true）的 epoch/cycle/era 血肉框架珠——本族人自然知道的内部源流与旧史。
 *   · renown:true（作者钦定天下皆知/此事必传）**不收**，由公共 digest 血脉行过 hasArrived 传播面承载（防双份）；
 *   · 全文 trim 去重（不拿截断串比对·判例④-43）、按 toTotalYears 由远及近排序、取前 cap 条（默认 3，非负整数，0 合法返回 []）；
 *   · 每条 flesh 截 clip 字（默认 120），返回纯 `{ ageTag, flesh }` 键（不外泄内部比对键）。
 * @param {{gameId:String, saveId?:String|null, factionId:String, cap?:Number, clip?:Number}} p
 * @returns {Promise<Array<{ageTag:String, flesh:String}>>}
 */
async function getFactionInternalFlesh({ gameId, saveId = null, factionId, cap = 3, clip = 120 } = {}) {
  if (!gameId || !factionId) return [];
  const capN = Number.isInteger(cap) && cap >= 0 ? cap : 3;
  const clipN = Number.isInteger(clip) && clip > 0 ? clip : 120;
  if (capN === 0) return [];
  const { ChronicleV2 } = require('../models');
  const { toTotalYears } = require('../config/time-hierarchy');
  const q = {
    gameId,
    ownerType: 'faction',
    ownerId: String(factionId),
    qianlong: true,
    layerType: { $in: ['epoch', 'cycle', 'era'] },
    flesh: { $exists: true, $nin: ['', null] },
    renown: { $ne: true }
  };
  if (saveId) q.saveId = saveId;
  const beads = await ChronicleV2.find(q).select('ageTag flesh spacetime').lean();
  const list = [];
  const seen = new Set();
  for (const b of (Array.isArray(beads) ? beads : [])) {
    const fm = String((b && b.flesh) || '').trim();
    if (!fm || seen.has(fm)) continue;
    seen.add(fm);
    list.push({ ageTag: (b && b.ageTag) || '', flesh: fm.slice(0, clipN), _t: toTotalYears((b && b.spacetime) || {}) });
  }
  list.sort((a, z) => a._t - z._t);
  return list.slice(0, capN).map(x => ({ ageTag: x.ageTag, flesh: x.flesh }));
}

/**
 * C 层两槽纯选槽（四层史书喂法 v3 · B4）：
 *   源流槽 sourceCap 条（时间最早代表）+ 相关槽 relatedCap 条（scoreFn ≥ minScore，同分时间近优先）；
 *   返回展示序由远及近，总数 ≤ cap（超 cap 优先保源流与高分相关）。
 */
function selectFactionExcerpt(items, { cap = 3, sourceCap = 1, relatedCap = 2, minScore = 2, scoreFn = null } = {}) {
  const list = (Array.isArray(items) ? items : []).filter(x => x && String(x.flesh || '').trim());
  const sorted = [...list].sort((a, b) => (Number(a._t) || 0) - (Number(b._t) || 0));
  const src = sorted.slice(0, Math.max(0, sourceCap));
  const used = new Set(src.map(x => x.flesh.trim()));
  const scored = [];
  for (const it of sorted) {
    if (used.has(it.flesh.trim())) continue;
    let sc = 0;
    try { sc = scoreFn ? Number(scoreFn(it)) || 0 : 0; } catch (_) { sc = 0; }
    if (sc >= minScore) scored.push({ it, sc });
  }
  scored.sort((a, b) => (b.sc - a.sc) || ((Number(b.it._t) || 0) - (Number(a.it._t) || 0)));
  const rel = scored.slice(0, Math.max(0, relatedCap)).map(x => x.it).sort((a, b) => (Number(a._t) || 0) - (Number(b._t) || 0));
  const merged = [...src, ...rel];
  return merged.slice(0, Math.max(0, cap));
}

/**
 * ★TD-20261228-REL-EVENT-FACTION-FLESH（件③·成员感知段单源拼装）：
 *   按 character.factionId 身份闸取本族内部纪事拼段（【<势力名>·势力纪事】）。
 * ★四层史书喂法 v3（B4）：显式传 relevanceSignals 时改走“未截断候选池 + 源流1/相关≤2 软选槽”；
 *   不传 relevanceSignals 时保持原 getFactionInternalFlesh(cap:3) 行为逐字不变（保护既有测试与未接线调用）。
 */
async function buildFactionChronicleSegment({ character, saveId = '', gameId = '', relevanceSignals = null } = {}) {
  const factionId = String((character && character.factionId) || '').trim();
  const selfName = (character && (character.name || character.characterName)) || '';
  let lines = [];
  let factionName = '';
  let srcCount = 0, relCount = 0;
  try {
    if (factionId && gameId) {
      const models = require('../models');
      const Faction = models && models.Faction;
      const f = (Faction && typeof Faction.findById === 'function')
        ? await Faction.findById(factionId).select('name isRogueCollective').lean()
        : null;
      if (f && !f.isRogueCollective && f.name) {
        factionName = String(f.name);
        if (!relevanceSignals) {
          lines = await getFactionInternalFlesh({ gameId, saveId, factionId, cap: 3, clip: 120 });
        } else {
          const { toTotalYears } = require('../config/time-hierarchy');
          const kr = require('./knowledgeRelevance');
          const q = {
            gameId,
            ownerType: 'faction',
            ownerId: String(factionId),
            qianlong: true,
            layerType: { $in: ['epoch', 'cycle', 'era'] },
            flesh: { $exists: true, $nin: ['', null] },
            renown: { $ne: true }
          };
          if (saveId) q.saveId = saveId;
          const rawPool = await models.ChronicleV2.find(q).select('summary flesh spacetime').limit(100).lean();
          const seen = new Set();
          const pool = [];
          for (const b of (Array.isArray(rawPool) ? rawPool : [])) {
            const fm = String((b && b.flesh) || '').trim();
            if (!fm || seen.has(fm)) continue;
            seen.add(fm);
            pool.push({ ageTag: b.ageTag || '', flesh: fm.slice(0, 120), summary: b.summary || '', _fm: fm, _t: toTotalYears(b.spacetime || {}) });
          }
          const personNames = Array.isArray(relevanceSignals.personNames) ? relevanceSignals.personNames : [];
          const sel = selectFactionExcerpt(pool, {
            cap: 3, sourceCap: 1, relatedCap: 2, minScore: 2,
            scoreFn: (it) => kr.scoreTextCandidate({ text: `${it.summary || ''} ${it._fm || it.flesh}`, signals: relevanceSignals, personNames }).total
          });
          srcCount = sel.length && sel[0]._t === (pool.length ? Math.min(...pool.map(p => Number(p._t) || 0)) : 0) ? 1 : 0;
          relCount = Math.max(0, sel.length - srcCount);
          lines = sel.map(x => ({ ageTag: x.ageTag, flesh: x.flesh }));
        }
      }
    }
  } catch (e) {
    Logger.warn('[FactionQianlong] 成员势力纪事读取失败（降级空段）:', e.message);
    lines = [];
    factionName = '';
  }
  try {
    const { probe } = require('../utils/probeLogger');
    probe('势力纪事-注入', `角色=${selfName || '-'} 势力=${factionName || '-'} 行数=${lines.length}${relevanceSignals ? ` 源流=${srcCount} 相关=${relCount}` : ''}`);
  } catch (_) { /* 探针静默 */ }
  if (!factionName || !lines.length) return '';
  const body = lines.map(l => `  · ${l.ageTag ? `${l.ageTag}·` : ''}${l.flesh}`).join('\n');
  return `【${factionName}·势力纪事】—— 你所在势力的源流与旧史记载\n${body}`;
}

module.exports = {
  getFactionPast,
  getFactionPastDigest,
  getFactionInternalFlesh,
  selectFactionExcerpt,
  buildFactionChronicleSegment,
  TRIGGER_LABEL,   // ★TRIGGER_LABEL 加性导出（TD-20261017-WORLDFACTS：worldFactsService 近事渲染复用·判例㉑ 单入口·行为零变化）
  _projectFactionEventEvidence,
  _probeFactionEventProjection
};
