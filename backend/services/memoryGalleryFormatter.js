/**
 * 记忆长廊**条目渲染**（唯一来源）
 * （TD-20260916-QIANLONG-TIMEFIX S2① · DESIGN-20260907-QMZ004-SHAOYONG:86）
 *
 * ── 为什么要有它 ──────────────────────────────────────────────────────────
 *   「她的记忆」在**三个渲染面**各写了一遍同样的行格式
 *   （`SubjectiveSensingService` 独白面 · `ScriptwriterAgent` 导演面 · `dialoguePromptBuilder` 标准面），
 *   而三处都犯了同一个病：
 *     ① 标题取 `yaoProfile.hexagram`，**框架珠设计上就置空**（`frameworkYaoProfile` 的 `hexagram: ''`·qianlongService.js 原 :239）⇒ 印成 `[]` 空壳；
 *     ② 时间印「N日前」——框架珠的日距是**百万日**级（元会运世坐标），印出来与来路链/导演链**同珠两值**；
 *     ③ 层级标签 `layer===3?'月':layer>=4?'年'` 把**世/运/会/元一律标成年**（S2③ 误标）。
 *   ⇒ 判例㉑（同一语义两处各算一次 ⇒ 必有两套坐标）：行格式与口径**收回一处**，三面共用。
 *
 * ── 口径（与来路链/导演链一致）────────────────────────────────────────────
 *   · **框架珠**（层锚占位 `hour === -1` 且带 `ageTag`）：标题 `皇极·第N运/第N世`，
 *     时间 `（距现在约 N 年）`（`distanceYears`，与 `promptAssembler._formatQianlongLabel` 同式）。
 *   · **事件珠/普通珠**（`hour ≥ 0`）：标题用**卦名**（无卦退到**层级名**），时间用相对日 `（X日前）`。
 *   · ★占位 `[]` **不再出现**（无卦无 ageTag ⇒ 退层级名单字），且条目仍以 `  - [` 起头
 *     ⇒ 独白帧数审计 `match(/^  - \[/gm)` 口径**不变**。
 *
 * @module services/memoryGalleryFormatter
 */

'use strict';

// ★TD-20260929-CALGUARD（E-1）：`isLayerAnchorSpacetime` = 层锚占位形态判别唯一入口（兜底那半）
const { LAYER_LABEL_BY_NUM, isLayerAnchorSpacetime } = require('../config/time-hierarchy');

/** 相对日标签（游戏历·非现实 24h；与 `ScriptwriterAgent.relTimeLabel` 同式） */
function relTimeLabel(dist) {
  if (dist == null) return '';
  if (dist === 0) return '（今日）';
  if (dist === 1) return '（昨日）';
  if (dist === 2) return '（前日）';
  return `（${dist}日前）`;
}

/**
 * ★★TD-20261109-S3-SKELETON-FILTER（雷 2026-11-09 18:16 定「S-3 归属段骨架语可以在本对话中治理」）
 *   **骨架语不进 prompt**（与 ③「世窗骨架珠整行省略」同口径）——本函数收口**普通链**的骨架语：
 *   病（FIELDTEST-3516 · S-3）：`她的记忆`/`【历史】`/`【核心记忆】` 三面仍渲染框架珠骨架行
 *   （「皇极·第N世 … 此段待叙事填充」），实测 407 次/17 轮（38 字×24 行/轮级别）；③ 只治了【她的来路】。
 *   判据与 `qianlongService.isContentFramework` 同源：**flesh 非空 ∨ summary 非骨架语** ⇒ 有内容；
 *   否则若又是**框架珠**（层锚占位）⇒ 判为骨架占位，**整行不渲染**（条件行纪律：无内容不出行，不打空行）。
 *   ★不改数据、不改召回取数（仅渲染层过滤）；事件珠/普通珠/有内容框架珠**逐字不变**。
 */
const PRISTINE_MARKERS = ['此段待叙事填充', '正在书写'];
function isSkeletonFrameworkBead(bead) {
  if (!bead) return false;
  // ★F2 判例（雷 2026-09-02）：潜龙珠**真血肉=顶层 flesh**；`beadManifest.flesh.rawText` 是**摘要复刻 stub**
  //   ⇒ 判"有没有肉"只认顶层 flesh（否则 stub 会把骨架误判成有肉）。
  const flesh = (typeof bead.flesh === 'string' && bead.flesh.trim()) ? bead.flesh : '';
  if (flesh) return false;                                         // 有肉 ⇒ 不是骨架
  const summary = String(bead.summary || '');
  if (!PRISTINE_MARKERS.some(m => summary.includes(m))) return false;   // 无骨架语 ⇒ 不是骨架
  // ★判定收口（判例㉑：与写侧 `qianlongService.isContentFramework` 同义——「flesh 空 ∧ summary 骨架语 ⇒ 骨架」）：
  //   不再强依赖 `isFrameworkBead`（原始 DB 珠无 isFrameworkAnchor、spacetime 未必带 hour=-1；直读/旧档形状会漏判）。
  //   骨架语是**生成器默认文案**，只有框架珠会带 ⇒ 以文案为唯一判据足够（有肉已前置排除）。
  return true;
}

/**
 * **形态判别**：是否框架珠（层锚占位）
 * ★与导演链 `promptAssembler._formatBeadSummary`（原 :170）**同式**：`ageTag && spacetime.hour === -1`。
 *   · `isFrameworkAnchor`（召回链透出）优先；
 *   · 兜底再看原始哨兵 `spacetime?.hour === -1`（兼容未经召回的直调/存量形状）。
 *   ★事件珠（`hour >= 0`·平铺绝对年）**绝不**走邵雍标签（本批 V5 的核心判据）。
 */
function isFrameworkBead(bead) {
  if (!bead) return false;
  // ★★TD-20260929-CALGUARD（E-1）：★★**本前置分支必须原样保留**（不许被谓词替换掉）——
  //   它是「**召回链透出优先**」语义：召回链已在 `recallByTimeWindow` 判过一次并把结果透出为
  //   `isFrameworkAnchor`；此处优先采纳它，才能兼容"未经召回的直调/存量形状"。
  //   `isLayerAnchorSpacetime` 只做它**后面的兜底**那一半。
  if (typeof bead.isFrameworkAnchor === 'boolean') return bead.isFrameworkAnchor;
  // 兜底：原始哨兵（与导演链 `promptAssembler._formatBeadSummary` 同式·现走同一谓词函数）
  return isLayerAnchorSpacetime(bead.spacetime);
}

/** 标题：框架珠 ⇒ `皇极·ageTag`；否则卦名；都无 ⇒ 层级名单字（**永不空壳**） */
function beadLabel(bead) {
  if (!bead) return '';
  if (isFrameworkBead(bead) && bead.ageTag) return `皇极·${bead.ageTag}`;
  return bead.hexagram || LAYER_LABEL_BY_NUM[bead.layer] || '';
}

/** 时间：框架珠 ⇒ 年距；共振穿透 ⇒ 此刻想起；其余 ⇒ 相对日（**保留层级标签** `（X日前·年）`） */
function beadWhen(bead) {
  if (!bead) return '';
  if (bead.recalledByResonance) return `（此刻想起 ${bead.recalledAt?.distance ?? '?'} 日前）`;
  if (isFrameworkBead(bead) && bead.ageTag && typeof bead.distanceYears === 'number') {
    return bead.distanceYears > 0 ? `（距现在约 ${bead.distanceYears} 年）` : '';
  }
  const rel = relTimeLabel(bead.dist);
  // ★层级标签：月/年（3/4）与既有渲染**逐字一致**（`（34日前·年）`·`（9日前·月）`⇒ p39 契约与
  //   `promptAuditService` S-27/N-27 锚点不变）；世/运/会/元（5~8）原先被误标「年」，现按**唯一派生表**给名。
  const layerTag = (bead.layer ?? 1) >= 3 ? (LAYER_LABEL_BY_NUM[bead.layer] || '') : '';
  return layerTag ? (rel ? `${rel.slice(0, -1)}·${layerTag}）` : `（${layerTag}）`) : rel;
}

/** ★TD-20261026-RELATION-A（M2·2026-10-26）：关系标签后缀——单口渲染（有则出·空则逐字不变）
 *  来源：珠子 `relationLabel`（AI 凝练·用名非 ID）；闸与落库侧同口径（2~40 字·禁 ID）。
 *  ★不新增行、不改既有行格式：只在行尾追加 `（关系：…）`；无 label ⇒ 返回 ''（阴性对照逐字不变）。 */
function relationSuffix(bead) {
  const label = String((bead && bead.relationLabel) || '').trim();
  if (!label || label.length < 2 || label.length > 40) return '';
  if (/char_\d{3,}|chnv2_\d+|mem_\d+/.test(label)) return '';
  return `（关系：${label}）`;
}

/**
 * ★★TD-20261115-VOICE-DAYSEC（步② L2 往来节·消费面 · 令 §一-1.2）：传音往来节后缀——
 *   单口渲染（有则出 · 无则 **'' 逐字不变** · additive only · 照 `relationSuffix` 先例）。
 *   来源：日/月/年珠 `metadata.messageCondensed.threads`（规则压缩专槽·生产侧 `coreChain._condenseMessageBeads`）。
 *   形状：每线一段 `与<谁> N 条·<谁>起头·要紧一句「…」`，多线 `；` 连，外层 `（<何时>传音：…）`；
 *     · N = herCount + yourCount（往来总条数）；<谁>起头 = startedBy（'她'/'你'）；
 *     · `keyLine: null`（她当期没说话）⇒ 只出条数与起头（不出「要紧一句」）；
 *     · <谁> = `thread.peerName`（生产侧快照自存档 `data.userCharacter.name/characterName`——
 *       本文件是同步纯函数读不了库）；**缺键/空串 ⇒ 「你」（★不许编造名字）**。
 *   ★★TD-20261125-VOICE-L3（令 §5.2-3）：**文案分层**——`（昨日传音：…）` 只是**日**层口径；
 *     月/年节照抄会**错层**（月珠说"昨日"）。故按专槽里的 `scope`（生产侧 `_condenseMessageBeads`
 *     回包写入 `day|month|year`）取 `昨日 / 本月 / 本年`；缺 `scope`（框架珠/旧珠）⇒ 按 `bead.layer`
 *     （3=月·4=年·其余=日）回落。**日层输出逐字不变**（红线①）。
 */
const VOICE_SUFFIX_LABEL_BY_SCOPE = { day: '昨日', month: '本月', year: '本年' };

function voiceSuffix(bead, seenVoice = null) {
  const mc = bead && bead.metadata && bead.metadata.messageCondensed;
  const threads = mc && mc.threads;
  if (!Array.isArray(threads) || !threads.length) return '';
  const parts = [];
  for (const t of threads) {
    if (!t || typeof t !== 'object') continue;
    const total = (Number(t.herCount) || 0) + (Number(t.yourCount) || 0);
    if (total <= 0) continue;
    // ★S6 件②：同一线同一句若已在**更细层**出现过 ⇒ 粗层跳过（去重只在渲染侧）
    const kl0 = t.keyLine;
    if (seenVoice) {
      const key = `${String(t.threadId || '')}|${(kl0 && typeof kl0.text === 'string') ? kl0.text : ''}`;
      if (seenVoice.has(key)) continue;
      seenVoice.add(key);
    }
    const who = (typeof t.peerName === 'string' && t.peerName.trim()) ? t.peerName.trim() : '你';
    let seg = `与${who} ${total} 条·${t.startedBy || '你'}起头`;
    const kl = t.keyLine;
    if (kl && typeof kl.text === 'string' && kl.text) seg += `·要紧一句「${kl.text}」`;
    // ★TD-20261228-VOICE-TIMESEQ（P1）：additive 追加「你说的末句」（旧专槽无此键或为 null ⇒ 逐字不变）
    const ykl = t.yourKeyLine;
    if (ykl && typeof ykl.text === 'string' && ykl.text) seg += `·你说「${ykl.text}」`;
    parts.push(seg);
  }
  if (!parts.length) return '';
  // ★TD-20261125-VOICE-L3：何时 = 专槽 `scope` 优先；缺键 ⇒ 按 `bead.layer` 回落（3=月·4=年·其余=日）。
  // ★TD-20261228-VOICE-TIMESEQ（Q5 甲案）：日层仅当 `dist==1`（或未注入 `dist` 的直调兼容）写「昨日」；
  //   有真实 `dist` 且非 1 ⇒ 按真实相对日（前日/N日前），杜绝非昨日日珠被误标「昨日传音」。
  const _scope = String((mc && mc.scope) || '');
  const _layer = Number(bead && bead.layer);
  const _isDayScope = _scope ? _scope === 'day' : !(_layer >= 4 || _layer === 3);
  let _when;
  if (_isDayScope) {
    const _d = Number(bead && bead.dist);
    if (bead && bead.dist != null && Number.isFinite(_d) && _d !== 1) {
      _when = _d <= 0 ? '今日' : (_d === 2 ? '前日' : `${_d}日前`);
    } else {
      _when = '昨日';
    }
  } else {
    _when = VOICE_SUFFIX_LABEL_BY_SCOPE[_scope]
      || (_layer >= 4 ? '本年' : '本月');
  }
  return `（${_when}传音：${parts.join('；')}）`;
}

/**
 * ★TD-20261228-VOICE-TIMESEQ（P0-1）：事件时间标签（供判官面与跨日传音日结共用·零嵌套括号）
 *   日轴唯一来源：`config/time-hierarchy.toGameDayAxis`（与 `recallByTimeWindow.dayDistance` 同一根轴）；
 *   相对日词复用本文件 `relTimeLabel`；时辰名复用 `utils/hour-name.hourNameOf`（判例㉑·不造第二套）。
 * @returns {String|null} 无时钟（gameTime 缺年月日）⇒ null（调用方降级不猜）；条目时间缺 ⇒ ''；正常 ⇒ '今日·午时' / '3月2日·67日前'
 */
function formatEventWhen(spacetime, gameTime) {
  if (!gameTime || gameTime.year == null || gameTime.month == null || gameTime.day == null) return null;
  if (!spacetime || spacetime.year == null || spacetime.month == null || spacetime.day == null) return '';
  const { toGameDayAxis } = require('../config/time-hierarchy');
  const { hourNameOf } = require('../utils/hour-name');
  const dist = toGameDayAxis(gameTime) - toGameDayAxis(spacetime);
  const hourName = hourNameOf(spacetime.hour);
  if (dist === 0) return hourName ? `今日·${hourName}` : '今日';
  if (dist === 1) return hourName ? `昨日·${hourName}` : '昨日';
  if (dist === 2) return hourName ? `前日·${hourName}` : '前日';
  const md = `${Number(spacetime.month)}月${Number(spacetime.day)}日`;
  if (dist < 0) return `${md}·未来坐标`;
  return `${md}·${relTimeLabel(dist).slice(1, -1)}`;
}

/** CURRENTTRIP · 来源时序标签（无 ref ⇒ ''，legacy 行逐字不变）。 */
function formatSourceTimeSuffix(ref) {
  if (!ref || !['current', 'old', 'unknown'].includes(ref.timeVerdict)) return '';
  if (ref.timeVerdict === 'current') return '（本程）';
  if (ref.timeVerdict === 'unknown') return '（时序未详）';
  return ref.learnedInCurrentTrip ? '（本程得知·原事旧日）' : '（旧日）';
}

/** CURRENTTRIP · 四面共享的当前事实段；审计 id 与模板 segments 永不进正文。 */
function formatCurrentTripFact(currentTrip) {
  if (!currentTrip || currentTrip.detailState !== '结构事实齐' || !currentTrip.window) return '';
  const phase = String(currentTrip.phase || '');
  if (!['enroute', 'arrived', 'present'].includes(phase)) return '';
  const state = phase === 'present' ? '此刻已在场' : '此刻已到';
  const factLine = phase === 'enroute'
    ? `${currentTrip.ownerName || '她'}：${currentTrip.fromSceneName} → ${currentTrip.toSceneName}；已行${Math.max(0, currentTrip.window.endChen - currentTrip.plannedChen)}辰，预计还需${Math.max(0, currentTrip.arriveChen - currentTrip.window.endChen)}辰，此刻在途。`
    : `${currentTrip.ownerName || '她'}：${currentTrip.fromSceneName} → ${currentTrip.toSceneName}；路程${currentTrip.arriveChen - currentTrip.plannedChen}辰，${state}。`;
  return [
    '【当前行程事实】',
    factLine,
    '途中细节：首版不释放模板段，无可确认的本程实况正文。',
    '本程材料边界：只有本段及程序判为“本程”的材料可称为“这一次/这一路”；旧日只能明示作对照，时序未详不得称为本程。'
  ].join('\n');
}

/** 单条记忆行（`  - [` 前缀=帧数审计锚·勿改）；★S-3：骨架占位 ⇒ 整行不出（返回 ''） */
/** 向量召回原句摘录后缀（共享纯后缀：无 `fleshExcerpt` ⇒ ''，所有既有渲染逐字不变；思考与导演同源） */
function fleshExcerptSuffix(b) {
  if (!b || !b.fleshExcerpt) return '';
  return `（原句：「${String(b.fleshExcerpt).slice(0, 160)}」）`;
}

function formatMemoryGalleryLine(bead, seenVoice = null) {
  if (isSkeletonFrameworkBead(bead)) return '';
  // ★TD-20261115-VOICE-DAYSEC：`voiceSuffix` 接在 `relationSuffix` 之后（additive·令 §一-1.2）
  return `  - [${beadLabel(bead)}]${beadWhen(bead)} ${(bead && bead.summary) || ''}${fleshExcerptSuffix(bead)}${formatSourceTimeSuffix(bead && bead.sourceTimeRef)}${relationSuffix(bead)}${voiceSuffix(bead, seenVoice)}`;
}

/**
 * S-3 条件针（P3 须修 B·判例⑤针文带档标）：骨架省略量>0 才打，零噪声。
 * @param {Object} ctx {saveId, ownerId, face}
 * @param {Number} skeletonSkipped
 * @param {Number} lines
 */
function probeSkeletonSkipped(ctx, skeletonSkipped, lines) {
  try {
    if (!skeletonSkipped) return;
    const { probe } = require('../utils/probeLogger');
    probe('S-3-骨架语省略',
      `档=${String((ctx && ctx.saveId) || '').slice(-8) || '-'} owner=${String((ctx && ctx.ownerId) || '-').slice(-8)}`
      + ` 面=${(ctx && ctx.face) || '记忆长廊'} 骨架=${skeletonSkipped} 行=${lines}`);
  } catch (_) { /* 埋点静默·永不阻塞 */ }
}

/** 整段记忆长廊（多条）；★S-3：骨架占位整行省略（不发空行） */
function formatMemoryGallery(beads) {
  return (Array.isArray(beads) ? beads : []).filter(b => !isSkeletonFrameworkBead(b)).map(formatMemoryGalleryLine).join('\n');
}

/**
 * ★GW-20260920-029 第二批（goal-ef197432 R14·2026-09-24）：【历史】段条目渲染（日期标签单口）
 *
 * ── 病（1/10 7辰 银蕊对话珠·段26「今天你来了跨门槛」+「三天前踩进野味轩」同珠自相矛盾）──
 *   CharacterAgent:545【历史】`${selfBeads.map(b => b.summary).join('；')}`——**只用 summary**，
 *   把 :354 升维白名单透出的 dist/gameDate/ageTag（TD-P39P2 注释明写「供渲染端相对时间标签」·
 *   QMZ-20260813-003 定音）**静默丢弃**（GW-014 同族「中间层备好·渲染端没用」）。
 *   ⇒ 1/7 孤雪崖珠全文（含 1/7 时点计数「会回来搁了三天没往下拨」）与 1/8 跨门槛雨珠全文
 *   无日期平铺 → AI 失锚字面搬用 → 旧事被说成「今天/三天前」。
 *
 * ── 药 ─────────────────────────────────────────────────────────────────────
 *   与记忆长廊**同口径同源**：每条前缀 `beadWhen(bead)`（（今日/昨日/前日/N日前）/框架珠
 *   （距现在约N年）·distanceYears=0 无标签）——日期标签逻辑收回本单口（判例㉑·防双源漂移）。
 *   语义=执行 P39P2/QMZ-20260813-003 已定音的「渲染端相对时间标签」，非新语义。
 *   连接符保持 CA:545 旧「；」不动；null/空 ⇒ 空串（不输出空段·判例㉓ 条件段纪律）。
 *
 * @param {Array<Object>} beads - CharacterAgent perception.selfBeads（升维后形状·含 dist/layer/ageTag）
 * @returns {String} 【历史】段条目串（不含段头）
 */
function formatHistoryBeads(beads, ctx = {}) {
  if (!Array.isArray(beads) || !beads.length) return '';
  // ★S-3：骨架占位（框架珠·无内容）整行省略——【历史】段实测 S-3 主源之一
  const kept = beads.filter(b => !isSkeletonFrameworkBead(b));
  probeSkeletonSkipped({ ...ctx, face: ctx.face || '历史' }, beads.length - kept.length, kept.length);
  return kept.map(b => {
    const when = beadWhen(b) || '';
    const summary = (b && b.summary) || '';
    // ★TD-20261026-RELATION-A（M2）：关系标签同口追加（空 ⇒ 逐字不变）
    // ★TD-20261115-VOICE-DAYSEC：往来节同位追加（additive·空 ⇒ 逐字不变·令 §一-1.2）
    return (when ? `${when}${summary}` : summary) + fleshExcerptSuffix(b) + formatSourceTimeSuffix(b && b.sourceTimeRef) + relationSuffix(b) + voiceSuffix(b);
  }).join('；');
}

/**
 * 整段记忆长廊 + **同文去重**（★N66 · 主会话 2026-09-16 雷实测抓获）
 *
 * ── 病 ─────────────────────────────────────────────────────────────────────
 *   同一个辰会被写**两颗同文珠**：① `dialogue` 封珠记忆珠（`isMemory:true`，正文在
 *   `subjectiveVersions[cid].memory.summary`）；② 甲方案**经历珠** `eventType:'experience'`
 *   （YAO-EXP-01 · 2026-08-22 雷定音 · `dialogueBeadService._applyYaoVerdictDrift` 辰凝触动补落·原 :994），其 `summary` 与 ① **逐字相同**，
 *   额外只带 `yaoAnchor`。
 *   导演面的渲染白名单（YAO-DIR-01 · 2026-08-24）为"经历珠不进就丢爻素材"放行了 `experience`
 *   ⇒ ①（走 `isMemory`）+ ②（走白名单）**同一句话被渲染两遍**
 *   （实测 `scriptwriter-prompts.log`：一处记忆段 **41 行 / 39 唯一**，重复的正是两颗经历珠）。
 *
 * ── 药 ─────────────────────────────────────────────────────────────────────
 *   **渲染层按整行去重**：逐字相同的行只输出一次（标题/时间不同者**不合并**——不越权改语义）。
 *   逐字相同 ⇒ 对 AI **零信息损失**，只是不再重复占预算。
 *   ★**不去数据**：经历珠对「经历编辑器 / `/experiences/panel`」等面仍是必要的独立视图，
 *     甲方案的数据设计不动（是否让经历珠在记忆长廊里**兑现爻素材**＝待定音·见运志清单 §24.13）。
 *
 * @returns {{ lines: string[], dropped: number }} `dropped` = 被去重的重复行数（**必须留痕**）
 */
function formatMemoryGalleryLines(beads, ctx = {}) {
  const seen = new Set();
  // ★★TD-20261124-NPCTRAVEL-S6 件②（定音 Q11）：**渲染侧跨层去重**——同一 `threadId + keyLine.text`
  //   若已在**更细层**（先渲染的那条珠）出现，则粗层不再重复上屏（保留更细层的表述）。
  //   ★只在渲染侧去重：不改任何珠、不改 `voiceSuffix` 的单珠语义（无 ctx ⇒ 逐字不变）。
  const seenVoice = new Set();
  const lines = [];
  let dropped = 0;
  let skeletonSkipped = 0;   // ★S-3：骨架占位整行省略计数（不混入同文去重 dropped）
  for (const b of Array.isArray(beads) ? beads : []) {
    if (isSkeletonFrameworkBead(b)) { skeletonSkipped += 1; continue; }
    const line = formatMemoryGalleryLine(b, seenVoice);
    if (seen.has(line)) { dropped += 1; continue; }
    seen.add(line);
    lines.push(line);
  }
  probeSkeletonSkipped({ ...ctx, face: ctx.face || '记忆长廊' }, skeletonSkipped, lines.length);
  return { lines, dropped, skeletonSkipped };
}

/**
 * ★★TD-20261106-ACTDOM-P6 D-1 / **P6 追令（2026-11-06 20:0x）**：**行动认知判定（纯函数 · 唯一判定处）**
 *
 *   回答一件事：`selfBeads` 里的**行动珠**（`eventType==='action'`）**有没有真的进到「她的记忆」渲染**？
 *   ★**为什么必须在 memoryGalleryFormatter**（而不是 `ScriptwriterAgent`）：记忆渲染有**两个面** ——
 *     ① 导演层 `ScriptwriterAgent._buildScriptPrompt`（P6-A 首修）
 *     ② standard 层 `dialoguePromptBuilder._appendSaveContext`（真机实际走的那条·P6 追令补）
 *     ⇒ 判定若挂在任一渲染面里，另一面就会"各自判一套"（本仓判例㉑ 单口径）。本函数即两面共用的**唯一判定处**；
 *       `ScriptwriterAgent._actionCognitionLines` 只是它的**薄委托**（名字保留，P6-5 锚不变）。
 *
 *   判据（逐条）：
 *   · `inMemory=true` ⇒ 该珠的渲染行**存活于 `keptMemoryLines`**（穿透珠也算——`penetrated` 一并计入渲染面）；
 *   · `inMemory=false` ⇒ `reason` 三选一：
 *     `filter`（白名单没放行）· `dedupe`（同文去重整行被丢）· `budget`（体量门整行丢弃·仅导演层有预算门）。
 *   ★**无行动珠 ⇒ 返回空数组**（调用方据此不打针·零噪声）。
 *   ★判序：**budget 先于 dedupe** —— 被体量门丢的行同时在候选行集合（`historyLines`）里，
 *     若先判 dedupe 会把 budget 误标成 dedupe。
 *
 * @param {Object} p
 * @param {Array} p.beads - `perception.selfBeads` 原文（含 action/其它）
 * @param {Array} [p.memoryBeads] - 通过白名单的历史记忆珠（= 该渲染面的 gate 结果）
 * @param {Array} [p.penetrated] - 穿透珠（`recalledByResonance`）
 * @param {Array<String>} [p.keptMemoryLines] - 最终进入渲染的行
 * @param {Array<String>} [p.historyLines] - 历史记忆的**候选行**（渲染前去重前）
 * @param {Array<String>} [p.penetratedLines] - 穿透珠候选行
 * @param {Set<String>} [p.duplicateLines] - 被同文去重丢掉的行
 * @param {Set<String>} [p.budgetLines] - 被体量门丢掉的行
 * @param {Number} [p.actionProtectMax] - ★P6b：行动珠预算保护名额 N（**仅导演层传**；缺省 0 ⇒ 无 cap 语义）
 * @param {Set<String>} [p.protectedActionLines] - ★P6b：实际进入保护组的**整行**（与 budgetLines 联合判 cap）
 * @returns {Array<{actionId:String, inMemory:Boolean, reason:String|null}>}
 */
function actionCognitionOf({
  beads = [], memoryBeads = [], penetrated = [], keptMemoryLines = [],
  historyLines = [], penetratedLines = [], duplicateLines = null, budgetLines = null,
  actionProtectMax = 0, protectedActionLines = null
} = {}) {
  const actions = (Array.isArray(beads) ? beads : []).filter(b => b && b.eventType === 'action');
  if (!actions.length) return [];                       // ★无行动珠 ⇒ 不打针
  const idOf = (b) => String((b && (b.beadId || b.entryId)) || '');
  const memSet = new Set((Array.isArray(memoryBeads) ? memoryBeads : []).map(idOf).filter(Boolean));
  const penSet = new Set((Array.isArray(penetrated) ? penetrated : []).map(idOf).filter(Boolean));
  const keptSet = new Set((Array.isArray(keptMemoryLines) ? keptMemoryLines : []).map(String));
  const histSet = new Set((Array.isArray(historyLines) ? historyLines : []).map(String));
  const penLineSet = new Set((Array.isArray(penetratedLines) ? penetratedLines : []).map(String));
  const dupSet = (duplicateLines instanceof Set) ? duplicateLines : new Set(duplicateLines || []);
  const budSet = (budgetLines instanceof Set) ? budgetLines : new Set(budgetLines || []);
  // ★★P6b A-3：**保护名额**语义 —— `actionProtectMax>0` 才启用 `cap` 判词（只有导演层传；standard 面无预算门）。
  //   `cap` = 「该行动行**不在保护组内**（第 N+1 位起）**且**被体量门裁掉」；
  //   普通历史行被裁仍记 `budget`；直接调用方（P6-5d 等）不传 ⇒ 保持旧语义 `budget`（向后兼容）。
  const protectMax = Number.isFinite(Number(actionProtectMax)) ? Math.max(0, Math.floor(Number(actionProtectMax))) : 0;
  const protSet = (protectedActionLines instanceof Set) ? protectedActionLines : null;
  // ★同文去重是**按整行**的（N66）：同文多颗时只有**第一颗**的行存活 ⇒ 用"可用行配额"逐颗消费，
  //   否则第二颗也会看到"这一行在 kept 里"而被误判成"是"。
  const keptQuota = new Map();
  for (const l of keptSet) keptQuota.set(l, 1);
  const out = [];
  for (const b of actions) {
    const actionId = idOf(b);
    // ① 白名单渲染面：历史记忆珠 或 穿透珠（两者都真的会渲染）
    const inGate = memSet.has(actionId) || penSet.has(actionId);
    if (!inGate) { out.push({ actionId, inMemory: false, reason: 'filter' }); continue; }
    // ② 渲染行是否存活（行格式**就在本文件**·不另写拼法）
    let line = '';
    try { line = formatMemoryGalleryLine(b); } catch (_) { line = ''; }
    const quota = line ? (keptQuota.get(line) || 0) : 0;
    if (quota > 0) {
      keptQuota.set(line, quota - 1);
      out.push({ actionId, inMemory: true, reason: null });
      continue;
    }
    let reason;
    if (line && budSet.has(line)) {
      // ★P6b A-3：保护名额内被裁（理论不可达：保护行不入 budget 集）⇒ budget；
      //   保护名额**外**被裁 ⇒ **cap**（她"走过第 4 次及更早的路"没进最早记忆）
      const inProtect = protSet ? protSet.has(line) : false;
      reason = (protectMax > 0 && !inProtect) ? 'cap' : 'budget';
    } else if (line && dupSet.has(line)) reason = 'dedupe';
    else if (line && (histSet.has(line) || penLineSet.has(line))) reason = 'dedupe';
    else reason = 'filter';
    out.push({ actionId, inMemory: false, reason });
  }
  return out;
}

module.exports = {
  relTimeLabel,
  formatEventWhen,
  voiceSuffix,   // ★TD-20261228-VOICE-TIMESEQ：导出供锚测直接断言后缀（`formatMemoryGalleryLine` 内部仍同源调用）
  isFrameworkBead,
  isSkeletonFrameworkBead,   // ★S-3：骨架占位谓词（渲染层/取数层共用）
  beadLabel,
  beadWhen,
  formatMemoryGalleryLine,
  formatMemoryGallery,
  formatMemoryGalleryLines,
  formatHistoryBeads,
  formatCurrentTripFact,
  formatSourceTimeSuffix,
  // ★TD-20261106-ACTDOM-P6 D-1 / P6 追令：行动认知判定**唯一处**（导演层 + standard 层共用）
  actionCognitionOf
};

