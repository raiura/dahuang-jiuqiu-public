// relationLabelService — 关系标签 AI 凝练（TD-20260908-RELATIONLABEL·dingyined·2026-09-08）
// 独立异步侧链：读经历珠/爻变珠 → AI 提炼可读关系标签(relationLabel"李长风成为陆苍雪的师父")
// ★铁律(雷)：凝练/标签一律用可读名字 charName·绝不把乱序 char_xxx ID 丢进凝练/标签·targetCharIds(ID)仅数据关联。
// 失败降级(宁缺勿破)：凝练失败/无关系 → null·珠无 relationLabel 照常·不阻塞主链(record/六爻流转/召回)。
// ★★TD-20261026-RELATION-A（M1/M3·2026-10-26）：①**接回活链**（唯一调用点从死函数 recordYaoExperience 移到
//   活链 recordCondenseExperience，见 yaoExperienceService._fireRelationLabelCondense）②**失败/跳过不再静默**：
//   每个 return null 点打同一探针 `关系标签-凝练`（结果=skip|fail|ok，原因可区分）③落库前三道闸：
//   长度 2~40 / 禁 ID（§八.11）/ 禁无叙事结构语——宁缺勿塞。
// ★★M12（2026-11-01 雷定音·信封原则）：
//   **A2-C3（2026-10-29）已废止** —— 原口径「标签必须是第三人称关系称谓/性质，不是事件摘要」
//   与 元册38 §6.4② / 会典74 第三条 / 元册06 §5.3「关系=事件/叙事」方向相反，已于 2026-11-01 由雷定音推翻。
//   原实现中的 `event_sentence` 动词穷举表（一剑/挥剑/斩/杀/…）**已删除**（穷举不可穷尽，且方向反）；
//   ★此处保留 `A2-C3` / `event_sentence` 字样仅为**留痕可检索**（后人 grep 可知"这里曾经是什么、为什么变"），
//   不是现行规则。现行口径 = **信封原则**：正向开放集交 AI（relationEvent/eventKind），
//   机器只守**负向封闭集**（整句中性状态）+ 结构性硬约（长度/ID/代词主语/双方名）。
const Logger = require('../utils/logger');

/**
 * 探针（恒不抛）·针名与成功针同一支，靠 `结果=` 字段区分
 * ★M12 裁决7：`调=yao|pair` 区分入口（同一套 AI 口径 / 两个入口）
 */
function _probe(line, origin = '-') {
  try { require('../utils/probeLogger').probe('关系标签-凝练', `调=${origin} ${line}`); } catch (_) { /* 埋点静默 */ }
}

/**
 * 标签闸（M12 信封原则）：返回 null = 可落库；字符串 = 拒绝原因
 * 保留：长度 / ID / 结构语 / 代词主语
 * 新增：负向封闭集（整句中性状态）+ 含双方名 ⇒ 拒
 * ★A2-C3（2026-10-29）已废止：此处**不再**有 event_sentence 动词穷举（仅注释留痕见文件头）
 */
function _labelGate(label, { names = [] } = {}) {
  const s = String(label || '').trim();
  if (!s) return 'empty_label';
  if (s.length < 2) return 'too_short';
  if (s.length > 40) return 'too_long';                 // 不截断（宁缺勿塞·V-a ≤40 口径）
  if (/char_\d{3,}|chnv2_\d+|mem_\d+/.test(s)) return 'id_in_label';   // §八.11 名字不用 ID
  if (/^(关系|有关系|无关系|相识|初见)$/.test(s)) return 'structural_only';
  if (/^(我|我们|他|他们|她|她们|这|那|其|本人|对方)/.test(s)) return 'pronoun_subject';
  // ★M12-1′：负向封闭集（**整句全等**，不做子串匹配——防误伤"她为他挡箭后同场"）
  //   词表含真机三变体（同场 / 同场共处 / 同场对话 / 同场交谈）——P1 实测原名单漏放
  if (/^(同场|同场共处|同场对话|同场交谈|同处|共处|同在|同坐|同行|对话|交谈|见面|相遇)$/.test(s)) return 'neutral_state';
  // ★M12-2/裁决6：`relationLabel` 与 `relationEvent` 都不得含双方名（注入侧已给「主体与对方：」）
  const hit = (Array.isArray(names) ? names : [])
    .map(n => String(n || '').trim())
    .filter(Boolean)
    .some(n => s.includes(n));
  if (hit) return 'name_in_summary';
  return null;
}

/**
 * 关系性事件凝练（独立异步侧链·fire-and-forget·不阻塞主链）
 * @param {Object} p - { gameId, saveId, bead, userId, origin='yao', subjectName=null }
 * @returns {Promise<{relationLabel,relationEvent,eventKind,relationMeta}|null>}
 */
async function condenseRelationLabel({ gameId, saveId, bead, userId = null, origin = 'yao', subjectName = null, dryRun = false }) {
  // ★M15（2026-11-01）：`dryRun` 是**显式**"不写标签库"契约（pair 链传 true）；
  //   只跳最后的 updateOne，**AI 调用/五道门/relationEvent/relationLabel/relationMeta 一律照旧**（裁决2/6）。
  // ★M13（2026-11-01 · 雷定音甲案同批）：假 entryId（pair 链传 '__relationship_pair__'）不得截尾冒充真珠 ID
  //   旧实现 slice(-12) 打成 `珠=nship_pair__`，排障时会去找一颗不存在的珠（会典 85 §十一之补三 判例④ 同族）
  const _rawEntryId = String((bead && bead.entryId) || '');
  const tag = ' 珠=' + (_rawEntryId ? (/^__/.test(_rawEntryId) ? '(pair·非真珠)' : _rawEntryId.slice(-12)) : '-');
  const _p = (line) => _probe(line, origin);
  try {
    if (!bead || !bead.entryId || !bead.summary) { _p('结果=skip 原因=no_bead_or_summary' + tag); return null; }
    const { ChronicleV2, Character } = require('../models');

    // ① targetCharIds → charNames（用名非 ID·铁律）
    const ids = Array.isArray(bead.targetCharIds) ? bead.targetCharIds : [];
    let names = [];
    if (ids.length) {
      const chars = await Character.find({ _id: { $in: ids } }).select('_id name').lean();
      const nm = new Map(chars.map(c => [String(c._id), c.name || '']));
      names = ids.map(String).map(id => nm.get(id) || '').filter(Boolean);
    }

    // ② AI 裁决（正向开放集：这是不是一次关系性事件；机器只守负向封闭集）
    const AIConfigResolver = require('../utils/aiConfigResolver');
    const settings = await AIConfigResolver.getUserAISettings(userId);
    if (!settings || !settings.apiKey) { _p('结果=skip 原因=no_ai' + tag); return null; }
    const mp = require('./modelProvider');
    const prompt = {
      system: '你是大荒九丘的关系凝练师。读一段角色经历，判断其中**有没有发生一次关系性事件**——即是否**建立/改变/解除/承担**了两人之间的关系（如拜师、收徒、相救、护卫、结盟、决裂、托付、引荐、替她挡下……）。**关系本身就是事件**：如「替对方挡下一剑」「拜入其门下，成为记名弟子」「救下对方」。铁律：①**不写双方名字**（注入侧已给主体与对方）；②只写**这件事**（动宾式：发生了什么），不写「同场/同处/对话」这类中性状态；★**relationEvent 一律写动宾式一句话**：**句首不得用「她/他/我/他们/她们/对方/这/那」**（否则会被既有代词主语门拒）；不得写双方名字；用「对方」指称另一方（**不作句首**）；不写场景/天气/情绪描写，只写发生了什么；③不编造经历里没有的关系；④≤40字；⑤纯自身/日常/无关系事件输出 {"has_relation":false,"eventKind":"无"}。',
      user: '经历：' + String(bead.summary).slice(0, 300) + (names.length ? '\n相关角色(参考·以内容为准)：' + names.join('、') : '') + '\n输出 JSON: {"has_relation":bool,"relationEvent":"<一句·动宾式·句首非代词·不写名>","eventKind":"建立|变更|解除|承担|无","relationLabel":"<可选·由事件派生的称谓·不写名>","relationType":"...","targetCharName":"...","involved":["名1","名2"]}'
    };
    const res = await mp.condenseEx(prompt, { aiConfig: { ...settings, chainOfThought: { enabled: false } }, temperature: 0.2, maxTokens: 300, chain: 'relation-label' });
    const text = (res && res.text) || '';
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) { _p('结果=skip 原因=no_json' + tag); return null; }
    const j = JSON.parse(m[0]);
    // ★M12 裁决5：`eventKind` 可选（缺省 ⇒ 沿用旧 `has_relation`）⇒ 8 处旧 mock 不失效
    const eventKind = String(j.eventKind || '').trim();
    if (!j.has_relation) { _p('结果=skip 原因=no_relation' + tag); return null; }
    // ★M12-3′：AI 明判 eventKind='无' ⇒ 不写珠（与机器拒 neutral_state 可区分）
    if (eventKind === '无') { _p('结果=skip 原因=ai_judged_none' + tag); return null; }
    // ★A2-C3 后处理保留（只清洗外壳，不改语义）
    const clean = (v) => String(v || '')
      .trim()
      .replace(/^[「『"“'【]+|[」』"”'】]+$/g, '')
      .replace(/[。．.!！?？；;，,]+$/, '')
      .trim();
    const relationEvent = clean(j.relationEvent);
    const relationLabelRaw = clean(j.relationLabel);
    const primary = relationEvent || relationLabelRaw;
    if (!primary) { _p('结果=skip 原因=empty_label' + tag); return null; }
    // ★M12-2/裁决6：双方名（target names + 主体名）不得出现在 label/event
    const forbiddenNames = [...names, subjectName, bead.characterAnchor && bead.characterAnchor.characterName]
      .map(n => String(n || '').trim()).filter(Boolean);
    const gateEvent = relationEvent ? _labelGate(relationEvent, { names: forbiddenNames }) : null;
    if (gateEvent) { _p('结果=skip 原因=' + gateEvent + tag); return null; }
    const gateLabel = relationLabelRaw ? _labelGate(relationLabelRaw, { names: forbiddenNames }) : null;
    if (gateLabel) { _p('结果=skip 原因=' + gateLabel + tag); return null; }
    // 物化：label 可选（event 派生）；旧口径只给 label ⇒ 用 label 作为 event 的兼容值
    const relationLabel = relationLabelRaw || relationEvent;

    // ★A2-C2：targetCharId 反查（AI 给名 → Character.name → id；取不到留空·不编造）
    let targetCharId = ids[0] || '';
    const targetCharName = String(j.targetCharName || names[0] || '').trim();
    let backfilled = false;
    if (!targetCharId && targetCharName) {
      try {
        const t = await Character.findOne({ name: targetCharName }).select('_id').lean();
        if (t && t._id) { targetCharId = String(t._id); backfilled = true; }
      } catch (_) { /* 反查失败留空 */ }
    }
    const relationMeta = {
      targetCharId,
      targetCharName,
      relationType: String(j.relationType || ''),
      relationEvent,
      eventKind: eventKind || '未标'
    };
    // ③ 挂珠（只增 relationLabel/relationMeta·不动 summary/爻变链）
    // ★M15-1：pair 链是显式 dryRun（不是靠"假 entryId 匹配 0"）；dryRun 时**不调用** updateOne
    if (!dryRun) {
      await ChronicleV2.updateOne({ gameId, saveId, entryId: bead.entryId }, { $set: { relationLabel, relationMeta } });
    }
    // 埋点（生产·名非ID；★M12 裁决7：调= 区分入口）
    _p('结果=ok label=' + relationLabel.slice(0, 24) + ' event=' + (relationEvent || '-').slice(0, 24) + ' kind=' + (eventKind || '未标')
      + ' 落库=' + (dryRun ? '否(dryRun)' : '是') + ' target=' + targetCharName + (backfilled ? '(id回填)' : '') + ' type=' + relationMeta.relationType + tag);
    return { relationLabel, relationEvent, eventKind, relationMeta };
  } catch (e) {
    Logger.warn('[RelationLabel] 凝练失败（降级·不阻塞主链）:', e.message);
    _p('结果=fail 原因=' + String(e.message || 'err').slice(0, 40) + tag);
    return null;
  }
}

module.exports = { condenseRelationLabel };