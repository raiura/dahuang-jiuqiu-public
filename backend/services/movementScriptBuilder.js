/**
 * TD-20261020-MOVE-QMZ-LINK · C2 · 移动辰珠 → 剧本师（千目凝珠导演链路）适配器
 *
 * ## 一句话
 * ★**把"这一息在移动珠里的上下文"翻译成剧本师能读的 prompt**，让移动的正文由
 *   `ScriptwriterAgent.writeScript`（零 AI 编排）+ 大模型执导产出，而不是
 *   `movementNarrative` 自己拼 prompt 走 `condenseEx`（凝练层）。
 *
 * ## 为什么必须是"适配器"而不是"重写剧本师"
 * ★变体纪律（`dahuang-variant-discipline`）：移动珠**唯一不同的轴是"位置在变"**；
 *   生成叙事的方式必须长在对话珠的骨架上 —— 剧本师拼 prompt → 大模型执导 → 可归属多段。
 *   本文件只做三件"移动特有"的事，其余全部交给 `ScriptwriterAgent.writeScript`：
 *     ① **途中头**（起止 / 第 N/M 息 / 此刻在途中 / 同行者 / 玩家本息是否开口）；
 *     ② `prevBeat` 取**移动珠上一息**（不是对话珠末息）；
 *     ③ `sceneContext` 用**出发场景**做真实位（甲方案：不动 `worldState.currentLocation`，
 *        封珠才迁位 —— 雷 2026-10-20 定音）。
 *
 * ## 显式隔离（LINK 令 §三-2）
 * `ledger: null` / `sceneDialogueAgg: null` / `screenExperiences: null` 等**必须显式给 null**：
 * 剧本师默认会读"上一幕账本 / 当前对话息序"，那是**上一场对话**的鼓点；
 * 移动若不带隔离地复用，会把上一场对话的编排串进这一程（语义错位）。
 *
 * ## 甲方案（雷 2026-10-20 定音）
 * ★`worldState.currentLocation` **不动**（封珠才迁）；导演输入只读移动珠自己的上下文。
 * 角色感知的 `sceneId` = **出发场景**（NPC 随行时 `npcLocation=fromScene` 的既有口径）；
 * 抵达相位只在 **prompt 语汇**上切到目标场景（"抵达/落定"），**不伪造** `sceneId=toScene`
 * 去查库 —— 那会让在场者/场景记忆错位。
 *
 * ## 被放弃的方案（留痕，防下一位重走）
 * - ★**在 `movementNarrative` 里自己拼一段"导演 prompt"**：等于第二套剧本师模板，
 *   格式契约会随对话珠演进漂移（判例㉑"单一出处"）。
 * - ★**让 `sceneId = toScene` 去"看起来到了"**：DB 查询（角色感知/场景珠）会按终点算，
 *   而玩家此刻还没到 —— 静默错归属，比缺数据更坏。
 * - ★**改 `ScriptwriterAgent` 本体加"移动模式"分支**：剧本师是对话珠/所有变体共用的成熟件，
 *   为一个形态加分支会让它的空参渲染门多一层判断；适配器在外层做，边界更清。
 *
 * ## 已知限制（诚实登记）
 * - ★同行者感知**每珠只取一次**（成本），后续息的新玩家输入不会重跑 perceive；
 *   但"本息玩家原话"仍会通过 `writeScript(playerMessage)` 进入导演 prompt。
 * - ★`writeScript` 的 prompt 内含【输出格式契约】，导演 system prompt 也含一份
 *   （`movementNarrative.getDirectorSystemPrompt`）—— 两份逐字同源，属"重复但一致"；
 *   若将来只保留一份，必须同批改两处与锚。
 */

'use strict';

const PHASE_LABEL = Object.freeze({
  departure: '启程',
  journey: '途中',
  mutation: '途中突变',
  // ★C-5 乙（雷 2026-10-23）：原 `redirect: '改道',` 已退役。
  //   原文照引与反向补丁见 docs/世录/施工令/TD-20261023-REDIRECT-RETIRE_改道相位退役登记.md
  arrival: '抵达'
});

/** 场景名兜底（与 `movementNarrative` 的「此处/彼处」同口径；不写拼音） */
function _fromName(sceneCtx) {
  return String((sceneCtx && sceneCtx.fromName) || '此处');
}
function _toName(sceneCtx) {
  return String((sceneCtx && sceneCtx.toName) || '彼处');
}

function _participantNames(sceneCtx) {
  const speakers = (sceneCtx && Array.isArray(sceneCtx.speakers)) ? sceneCtx.speakers : [];
  const names = speakers.map(s => String((s && s.name) || '').trim()).filter(Boolean);
  if (names.length) return [...new Set(names)];
  const participants = (sceneCtx && Array.isArray(sceneCtx.participants)) ? sceneCtx.participants : [];
  return [...new Set(participants.map(n => String(n == null ? '' : n).trim()).filter(Boolean))];
}

function _pctText(progress) {
  const r = Number(progress && progress.ratio);
  if (!Number.isFinite(r)) return '';
  return `，已行约 ${Math.max(0, Math.min(100, Math.round(r * 100)))}%`;
}

/**
 * ★移动特有的"途中头"。
 *
 * 为什么需要：剧本师的 prompt 是"舞台导演在**某个场景**里排一幕"的语气（【场景】= 一个
 * sceneId），而移动的此刻**不在任何场景内**。不说明这一点，导演会按"出发地/终点"的
 * 在场关系写，出现"已经抵达/进门/落座"这类越位描写（甲方案下 DB 里的位置仍是出发地）。
 *
 * ★为什么参数写进"输入上下文"而不是要求模型输出：`[移动·途中]` 是给导演的**输入**；
 * 正文里禁止复述参数（`movementNarrative.SYSTEM_PROMPT` 的输出约束第 4 条）。
 *
 * @param {Object} params
 * @param {Object} params.sceneCtx    `movementNarrative.buildSceneContext()` 快照
 * @param {Number} params.breathIndex 本息息号
 * @param {Number} params.totalBreaths 本珠估算总息数
 * @param {String} params.phase       `BreathController.determinePhase()` 的产物
 * @param {Object} [params.progress]  `computeProgress()` 产物（ratio/total）
 * @param {String|null} [params.playerMessage] 本息玩家原话（空 ⇒ 沉默=继续）
 * @returns {string}
 */
function buildMovementHeader({
  sceneCtx,
  breathIndex,
  totalBreaths,
  phase,
  progress = null,
  playerMessage = null,
  // ★P2-C（行3）：出发锚（来自 `buildSceneContext.departureAnchor`，纯渲染）
  departureAnchor = null,
  // ★P2-C（行7/CQ-04）：收束指令（唯一算法 = `BreathController.getContractionPrompt`）。
  //   ★生产由 `buildMovementScript` 追加到 **scriptPrompt 尾部**（靠生成点）；
  //   本形参主要供单测/将来复用同一条渲染（`buildContractionLine` 是唯一文本构造）。
  contraction = null,
  // ★A-13 刀二（甲·2026-10-25）：上一程 QiPacket（跨珠来路；只取 handoff 中文名/结构，**严禁 summary**）。
  lastJourney = null
} = {}) {
  const fromName = _fromName(sceneCtx);
  const toName = _toName(sceneCtx);
  const idx = Math.max(1, Number(breathIndex) || Number(progress && progress.index) || 1);
  const total = Math.max(idx, Number(totalBreaths) || Number(progress && progress.total) || idx);
  const label = PHASE_LABEL[String(phase || '')] || PHASE_LABEL.journey;
  const names = _participantNames(sceneCtx);

  const lines = [
    '【移动·途中】（以下是本息的编排上下文，不是正文；不要复述这些参数）',
    `此程：从「${fromName}」前往「${toName}」；本息第 ${idx}/${total} 息（${label}）${_pctText(progress)}。`,
    '位置：此刻在途中，不在任何场景内。'
  ];

  // ★P2-C（行3/Y-16）：出发锚——「刚在哪儿聊完、和谁动身」。
  //   ★fromScene 取自**对话珠**（不是本程 movementMeta.startScene）；无锚 ⇒ 整行不出现。
  const da = (departureAnchor && typeof departureAnchor === 'object') ? departureAnchor : null;
  if (da && da.fromSceneName) {
    const daBits = [`刚从「${String(da.fromSceneName)}」聊完动身`];
    const summary = String(da.lastDialogueSummary || '').replace(/\s*\n+\s*/g, ' ').trim();
    if (summary) daBits.push(`上一场话头：${summary.slice(0, 120)}`);
    lines.push(`出发锚：${daBits.join(' · ')}。`);
  }

  // ★A-13 刀二（甲）：「来路」一行（上一程 = 刚一起动身的那一程）。无结构 ⇒ 整行不出现。
  {
    const originLine = buildJourneyOriginLine(lastJourney);
    if (originLine) lines.push(originLine);
  }

  if (String(phase) === 'arrival') {
    lines.push('边界：本息是抵达的一息——可写抵达与落定；仍不得替玩家说话或行动。');
  } else {
    lines.push('边界：不要写"已经抵达/进门/落座/在此地停留"；这一息仍在路上。');
  }

  lines.push(
    names.length
      ? `同行者：${names.join('、')}（只有名单内的人可以说台词）。`
      : '同行者：无（本息是独行，正文不出现角色台词）。'
  );
  lines.push(
    playerMessage
      ? `本息玩家：开口说了「${String(playerMessage).slice(0, 200)}」。`
      : '本息玩家：没有开口——沉默即继续前行。'
  );
  lines.push('边界：只写这一息（这一小段路），不写下一息；不替玩家行动；不输出参数/息数/卦名/JSON。');
  const contractionLine = buildContractionLine(contraction);
  if (contractionLine) lines.push(contractionLine);

  return lines.join('\n');
}

/**
 * ★P2-C（行7/CQ-04）· `[收束指令]` 的**唯一文本构造**
 *
 * 为什么单独成一个函数：导演链（追加到 `directorPrompt` 尾部）与 header 复用同一份文本，
 * 两处不许各拼一套（判例⑳"同一段话两处实现"）。`contraction` 为 null ⇒ 返回 `''`。
 *
 * @param {Object|null} contraction `BreathController.getContractionPrompt()` 产物
 * @returns {string}
 */
/**
 * ★A-13 刀二（甲）· 纯函数：跨珠「来路」一行（**≤1 行**，无结构 ⇒ null）。
 *
 * ★数据只取 `lastJourney.handoff` 的中文名与结构：
 *   ① fromSceneName + toSceneName ⇒ `来路：从「A」到「B」`
 *   ② 只有 fromSceneName ⇒ `来路：从「A」动身`；只有 toSceneName ⇒ `来路：至「B」`
 *   ③ 无中文名、有 lastDialogueBeadId ⇒ `来路：承自对话`
 *   ④ 再否则有 phasesSeen ⇒ `来路：同行一程（departure→journey→arrival）`
 *   ⑤ 全无 ⇒ **null（整行不出现，不编）**
 * ★**严禁注入 `journey.summary`**：P1 实测 summary 用英文 sceneId 尾段（如 `自yeweixuan至chasi`），
 *   灌进 prompt = 英文泄漏。★也不取 `pendingUtterance`（玩家正文归珠）。
 * ★participants 有则补「（同行N人）」：N = length - 1（排除玩家）；N<=0 不写。
 * @param {Object|null} lastJourney
 * @returns {string|null}
 */
function buildJourneyOriginLine(lastJourney) {
  if (!lastJourney || typeof lastJourney !== 'object') return null;
  const h = lastJourney.handoff && typeof lastJourney.handoff === 'object' ? lastJourney.handoff : null;
  if (!h) {
    const phases = Array.isArray(lastJourney.phasesSeen) ? lastJourney.phasesSeen.filter(Boolean) : [];
    return phases.length ? `来路：同行一程（${phases.join('→')}）` : null;
  }
  const fromName = String(h.fromSceneName || '').trim();
  const toName = String(h.toSceneName || '').trim();
  const beadId = h.lastDialogueBeadId ? String(h.lastDialogueBeadId) : '';
  let text = '';
  if (fromName && toName) text = `来路：从「${fromName}」到「${toName}」`;
  else if (fromName) text = `来路：从「${fromName}」动身`;
  else if (toName) text = `来路：至「${toName}」`;
  else if (beadId) text = '来路：承自对话';
  else {
    const phases = Array.isArray(lastJourney.phasesSeen) ? lastJourney.phasesSeen.filter(Boolean) : [];
    if (phases.length) text = `来路：同行一程（${phases.join('→')}）`;
  }
  if (!text) return null;
  const N = Array.isArray(h.participants) ? h.participants.length - 1 : 0;
  if (N > 0) text = text.replace(/\。?$/, '') + `（同行${N}人）`;
  return text;
}

function buildContractionLine(contraction) {
  if (!contraction || typeof contraction !== 'object') return '';
  const text = String(contraction.text || '').trim();
  const instruction = String(contraction.instruction || '').trim();
  if (!text && !instruction) return '';
  return `[收束指令] ${[text, instruction].filter(Boolean).join(' ')}`;
}

/**
 * ★P2-C（行4/Y-4）· 【途中锚】——**靠近生成点**的途中强约束块（导演链尾部）
 *
 * 为什么不能只在顶部 header：G2 实测第 4 息写出"肩胛贴着廊柱没动"（到了的语气），
 *   而 header 在最前、被后文（感知/玩家/格式契约）稀释。⇒ 在 prompt **尾部**再压一段
 *   输入约束（from/to、与谁同行、仍在路上、玩家话是途中对话、不引入到达后描写）。
 * ★不写任何"输出格式"要求（那由【输出格式契约】唯一负责，避免两处格式指令冲突）。
 */
function buildJourneyAnchorBlock({ sceneCtx, turn = {}, playerMessage = null } = {}) {
  const fromName = _fromName(sceneCtx);
  const toName = _toName(sceneCtx);
  const idx = Math.max(1, Number(turn && turn.progress && turn.progress.index) || 1);
  const total = Math.max(idx, Number(turn && turn.progress && turn.progress.total) || idx);
  const phase = String((turn && turn.phase) || '');
  const label = PHASE_LABEL[phase] || PHASE_LABEL.journey;
  const names = _participantNames(sceneCtx);
  const input = playerMessage == null ? '' : String(playerMessage).trim();

  const lines = [
    '【途中锚】（以下是本息的输入约束，不是输出格式；不复述这些参数）',
    `此程：从「${fromName}」前往「${toName}」；本息第 ${idx}/${total} 息（${label}）。`,
    names.length
      ? `同行者：${names.join('、')}（只有名单内的人可以说台词）。`
      : '同行者：无（本息是独行，正文不出现角色台词）。'
  ];
  if (phase === 'arrival') {
    lines.push('位置：本息是抵达的一息，可以写抵达与落定；仍不得替玩家说话或行动。');
  } else {
    lines.push('位置：此刻仍在路上，不在任何场景内；不写"已经抵达/进门/落座/在此地停留"。');
    lines.push('玩家这句话是**途中对话**（边走边说），不是到达后的寒暄。');
    lines.push('不引入到达后才可能出现的场景描写/人物位置；抵达与新场景只留到抵达的那一息。');
  }
  void input;
  return lines.join('\n');
}

/**
 * ★移动的"上一息结局"（剧本师【上一息结局】段的输入）。
 *
 * 为什么不用对话珠的 prevBeat：移动的连续性在**移动珠自己的 segments** 里；
 * 对话珠的末息是上一场对话（可能已过去很久、也可能正在剧本里）。
 * 只取末 2 息、单行截 120 字 —— 与 `dialogueService` 给剧本师的同一口径
 * （动作衔接锚，不把整段历史灌进 prompt）。
 */
function buildPrevBeat(history) {
  const list = (Array.isArray(history) ? history : [])
    .filter(h => h && h.text != null && String(h.text).trim());
  if (!list.length) return null;
  const last2 = list.slice(-2);
  return {
    count: list.length,
    lines: last2.map(h =>
      `第${h.breathIndex}息：${String(h.text).replace(/\s+/g, ' ').slice(0, 120)}`)
  };
}

/**
 * 给 `writeScript` 的 `sceneContext`。
 *
 * ★`sceneId` 必须是**真实位**（出发场景）：剧本师用它做冷层场景记忆查询
 *   （`_injectColdSceneMemory`）；给 `toScene` 会查到"她还没到过的地方"。
 * ★`sceneName` 允许是"从A到B·途中"这种展示名：它只进 prompt 的【场景】行，不做查询。
 */
function buildDirectorSceneContext(sceneCtx, phase = null) {
  // ★A-13 刀三（丙-1）：按相位给场景描写 —— 途中不给具体场景资料（"走在路上写廊柱"的根因）。
  //   departure ⇒ fromDesc（启程那一息可以有出发地描写）；arrival ⇒ toDesc；journey/其余 ⇒ ''。
  //   ★sceneId 仍必须取 fromScene（剧本师用它查冷层场景记忆；给 toScene 会查到"她还没到过的地方"）。
  const ph = String(phase || '');
  let description = '';
  if (ph === 'departure') description = String((sceneCtx && sceneCtx.fromDesc) || '');
  else if (ph === 'arrival') description = String((sceneCtx && sceneCtx.toDesc) || '');
  return {
    sceneId: String((sceneCtx && sceneCtx.fromScene) || ''),
    sceneName: `${_fromName(sceneCtx)}→${_toName(sceneCtx)}·途中`,
    atmosphere: '',
    description,
    gameTime: (sceneCtx && sceneCtx.gameTime) || null,
    weather: String((sceneCtx && sceneCtx.weather) || ''),
    // ★不伪造 celestial 结构：移动快照里的 celestial 是**中文字符串**，
    //   剧本师要的是 `{hexagram, element, atmosphere}` 对象；给假对象 = 伪造推导输入。
    celestial: null,
    sceneTags: []
  };
}

/**
 * ★C2 主入口：构建剧本师 user prompt（零 AI）。
 *
 * @param {Object} params
 * @param {Object} params.sceneCtx             `buildSceneContext()` 快照（必须有 fromScene）
 * @param {Array}  params.characterPerceptions `CharacterAgent.perceive()` 产物数组（空 ⇒ null）
 * @param {Object} [params.turn]               `_buildBreath` 的 turn（history/progress/playerInput/phase）
 * @param {string|null} [params.playerMessage] 本息玩家原话
 * @param {Object|null} [params.playerCharacter] 玩家角色档（【玩家】段；null ⇒ 省略）
 * @param {string|null} [params.gameId]
 * @param {string|null} [params.saveId]
 * @returns {Promise<{scriptPrompt:string, header:string, prevBeat:Object|null, sceneContext:Object}|null>}
 */
async function buildMovementScript({
  sceneCtx = null,
  characterPerceptions = [],
  turn = {},
  playerMessage = null,
  playerCharacter = null,
  gameId = null,
  saveId = null
} = {}) {
  // ★没有同行者 ⇒ 不硬造"空气感知"（剧本师第一行就要 `characterPerceptions.length`）。
  //   调用方据此回落旧凝练层；探针会写 `感知=0`（诚实：不是导演不可用，是无人可编排）。
  if (!Array.isArray(characterPerceptions) || !characterPerceptions.length) return null;
  if (!sceneCtx || !sceneCtx.fromScene) return null;

  const ScriptwriterAgent = require('./ScriptwriterAgent');
  const departureAnchor = (sceneCtx && sceneCtx.departureAnchor) || null;
  const header = buildMovementHeader({
    sceneCtx,
    breathIndex: (turn && turn.progress && turn.progress.index) || 0,
    totalBreaths: (turn && turn.progress && turn.progress.total) || 0,
    phase: turn && turn.phase,
    progress: (turn && turn.progress) || null,
    playerMessage,
    departureAnchor,
    // ★A-13 刀二（甲）：跨珠来路（来自快照；无程 ⇒ null ⇒ 整行不出现）
    lastJourney: (sceneCtx && sceneCtx.lastJourney) || null
  });
  const prevBeat = buildPrevBeat(turn && turn.history);
  // ★A-13 刀三（丙-1）：相位随 sceneContext 走（departure/arrival/journey 决定 description）
  const directorSceneContext = buildDirectorSceneContext(sceneCtx, turn && turn.phase);

  // ★★P2-C（CQ-04 假绿根治 · 行7/Y-4）：**收束与途中强约束放在 prompt 尾部**（靠生成点）。
  //   为什么尾部：G2 实测第 4 息写"到了"的语气，而 header 在最前会被后文稀释；
  //   尾部是模型落笔前最后读到的输入约束（`movement-prompts.log` 可全文验）。
  //   ★`[收束指令]` 来源 = `turn.contraction`（本息在服务层由 `getContractionPrompt` 算出，
  //     导演层不重算 —— 判例㉑）；缺省/该息无收束 ⇒ 整块不出现（不伪造"永远注入"）。
  const journeyAnchorBlock = buildJourneyAnchorBlock({ sceneCtx, turn: turn || {}, playerMessage });
  const contractionLine = buildContractionLine(turn && turn.contraction);
  const tailBlocks = [journeyAnchorBlock, contractionLine].filter(Boolean);
  const tail = tailBlocks.length ? `\n\n${tailBlocks.join('\n\n')}` : '';

  // ★复用现成剧本师（零 AI 编排）。显式 null 是**隔离**不是缺省：
  //   ledger/sceneDialogueAgg 为空 ⇒ 不串上一场对话的鼓点；cognition/playerRenown/sceneExperiences
  //   在移动这一程没有同源取数口 ⇒ 显式 null（缺省诚实，不硬造空壳）。
  const { scriptPrompt } = await ScriptwriterAgent.writeScript({
    characterPerceptions,
    playerMessage: playerMessage == null ? '' : String(playerMessage),
    sceneContext: directorSceneContext,
    gameId,
    saveId,
    prevBeat,
    playerCharacter: playerCharacter || null,
    ledger: null,
    sceneDialogueAgg: null,
    cognitionByCharId: null,
    playerRenown: null,
    sceneExperiences: null
  });

  return { scriptPrompt: `${header}\n\n${scriptPrompt}${tail}`, header, prevBeat, sceneContext: directorSceneContext };
}

module.exports = {
  buildMovementScript,
  // 供锚单测（★不承诺对外稳定）
  buildMovementHeader,
  buildPrevBeat,
  buildDirectorSceneContext,
  buildJourneyOriginLine,
  // ★P2-C 新增：收束/途中锚的唯一文本构造（供纯函数锚直测）
  buildContractionLine,
  buildJourneyAnchorBlock,
  PHASE_LABEL
};
