/**
 * ScriptwriterAgent — 剧本师（千目凝珠 Phase 0 · TD-P2，零 AI 调用）
 *
 * 职责：
 *   1. 接收所有在场角色的感知结果（CharacterAgent.perceive 产物）
 *   2. 检测跨角色错卦共振（陆苍雪的坎 vs 轩辕霓裳的离，纯位运算）
 *   3. 撰写剧本（导演 Prompt），供外层对话大模型执导
 *
 * 不做的事（边界，2026-07-27 雷定音澄清）：
 *   - 不调用 AI：无 modelProvider / callAIAPI，零新增 AI 配置依赖
 *   - 不决定发言：谁发言、节奏、冲突呈现由大模型读剧本后现场决定——大模型才是真正的导演
 *   - 感知不落库：本阶段感知结果仅返回观测台展示，主观记忆沉淀由 P1 独白珠子承担
 *
 * 哲学根基：docs/元册/19-千目凝珠·分布式叙事本体论.md §3.2 原则二
 *   "不创作内容，只统合呈现材料"
 *
 * @module services/ScriptwriterAgent
 */

'use strict';

const { getHexagramLineBits } = require('./celestialEngine');
const { genderShort, buildPronounMappingLine } = require('../utils/genderPromptSupport');
const SceneNameResolver = require('./sceneNameResolver');
// TD-20260915-MOVEMENT-PHASE 案C：对话珠相位词表单源化——引用 constants/beadExpansion 基座
const { DIALOGUE_PHASE } = require('../constants/beadExpansion');
// ★S2①：记忆长廊行格式**唯一来源**（三渲染面共用：独白/导演/标准）——★TD-20260916-QIANLONG-TIMEFIX S2③ 的
//   「层号 → 中文标签走唯一派生表（修「世/运/会/元一律标年」）」**由它承担**：
//   承重行 = `memoryGalleryFormatter.js:60` / `:73`（该文件 `:27` require `LAYER_LABEL_BY_NUM`）。
//   ★D-8 义①（2026-09-30 已批）：本文件此前的同名 require 是**假接线**（文件内对该符号零引用），已删——
//   注释不再宣称本文件直连派生表（判例 ③-7 声明不得超发 · ⑤-19 承重行须指名）。
const { formatMemoryGalleryLines, formatMemoryGalleryLine } = require('./memoryGalleryFormatter');
// M-1（TD-20260918-BATCHM·2026-09-18）：修为归一唯一一处（零依赖叶子 ⇒ 无环）
const { normalizeCultivation } = require('../models/schemas/cultivation');
// ★TD-20260926-COGGATE（N-1 认知闸）：认知注记文案**单源**（acquaintanceService·三渲染面同文·禁手抄）
const { cognitionNote, COGNITION_DISCIPLINE_LINE, playerRenownNote, _identityDisciplineLine } = require('./acquaintanceService');
// ★TD-20261003-NAMEECONOMY（§八.4）：纪律行改**条件函数** `_identityDisciplineLine()` 取用（缺省单句逐字不变）；
//   字面量单源仍锚 acquaintanceService.COGNITION_DISCIPLINE_LINE（import 留作 C11 源码钉锚点·本文件不再直用）。

// ★TD-20260916-QIANLONG-TIMEFIX S1/S2①：
//   · 本文件原先自带的 `relTimeLabel`（相对日标签）已**删除**——行格式收回 `memoryGalleryFormatter`；
//   · 本文件原先自带的 `totalDays`/`dayDistance`（第二套日距换算）已**删除**——统一走**游戏内日距权威**
//     `time-hierarchy.toGameDayAxis`（见下方 `coldMemoryDayDistance`；★D-7 甲案 2026-09-29 前此处还留着一份自算）。
const { toGameDayAxis } = require('../config/time-hierarchy');
// ★TD-20261010-AURARENDER P2（2026-10-10·小地道）：象层渲染口**复用**——不新造第二套格式。
//   `_appendSceneExperiences` = 象层唯一渲染口（标准路径调用点 = `dialoguePromptBuilder.js:496`）。
//   ★与上方 `memoryGalleryFormatter`（行格式唯一来源·三渲染面共用）**同型先例**：渲染器单源、多链复用。
//   ★依赖方向单向（`dialoguePromptBuilder` 不 require 本文件）⇒ 无循环依赖。
//   ★本文件对它的**唯一**引用点 = `_buildScriptPrompt` 的「象层渲染口」接点。
const DialoguePromptBuilder = require('./dialoguePromptBuilder');
// ★★F-42 批7 · C-lite 甲案（2026-11-27）：导演自由文本事实声明（声明契约文本 + 开关单源）。
//   ★契约文本只在 `directorClaimGate.buildPromptContract()` 一处（本文件不手抄第二份）；
//   ★`off`（含 NODE_ENV=test 缺省）⇒ 本文件**零增量**，旧 Prompt 逐字保留（既有 prompt 回归套护航）。
//   ★令源：TD-20261127-DIRECTOR-CLAIMS §八；DESIGN-20261126-OUTPUTPROVENANCE §七 C-lite。
const DirectorClaimGate = require('./directorClaimGate');

// 冷层场景记忆时间窗口（游戏内时间，对齐 recallByTimeWindow.WINDOW_V0.dayBeadMaxDistance）
// 皇极经世历法：一年十二月 / 一月三十日（与 ChronicleQueryEngineV2.DEFAULT_CALENDAR 一致）
const COLD_MEMORY_WINDOW_DAYS = 7;

/**
 * ★★TD-20261106-ACTDOM-P6b A-1（雷 2026-11-06 22:12「这个小修很有启发性」）：
 *   **行动珠预算保护上限 N = 3** —— 导演层「她的记忆」的 5000 字预算里，
 *   **按渲染顺序的前 N 条行动珠整行进保护组**（不受 budget 裁·但仍受 dedupe 裁）。
 *
 *   ── 病（真机 `行动-认知` 探针）：最近 1 条行动珠 `进记忆=是`，更早两条 `否 原因=budget`
 *     ⇒ 她"记得最近一次自己走过的路"，更早的**被普通历史行挤掉**。
 *   ── 判据：**记忆可以有限，但"我自己走过的路"要在最早被记住的那几件里**（象核 巽为风）。
 *   ── ★**写死·不读 env**（P6b 令 §五-4）；★不改 `MEMORY_RENDER_BUDGET`（总量仍 5000，保护组计入占用）。
 *   ── ★**只作用于导演层**：standard 面没有预算门（令 §二），本常量不参与 standard 面。
 */
const ACTION_MEMORY_PROTECT_MAX = 3;

/**
 * 冷层场景记忆的**日距**（★TD-20260916-QIANLONG-TIMEFIX S1：第二套换算已删除）
 *   旧实现自带 `COLD_MEMORY_CALENDAR + totalDays`（`year*360+month*30+day`，丢弃 origin/epoch/cycle/era）
 *   ⇒ 与 `recallByTimeWindow` 同族的塌缩病（判例㉑）。现一律经**权威**（八维全读）。
 *   · 「辰」不参与日距（与权威 `time-hierarchy.toGameDayAxis` **同口径**）
 *   · now 缺失 / 无坐标 ⇒ 0（视为今日·宁召不漏）
 *   ★D-7 甲案（INV-20260929-TIMEAXIS2 §七 Q-1 · FRONT1AXIS §四 · 2026-09-29 T0 批 · 零行为变化）：
 *     改前本处是**面 B 第二份自算**（`Math.round(toTotalYears({...coords, hour:0}) × DAYS_PER_YEAR)`），
 *     且注释把参照物写作**转发壳** `recallByTimeWindow.toDayAxis`（参照物过期）⇒ 现照判例㉑「不新造第二套」
 *     **收回唯一来源** `config/time-hierarchy.toGameDayAxis`（该函数体与本处旧式**逐字同式**）。
 *     ★旧值留痕（④-22）：改前逐字 `const axis = (s) => { … Math.round(toTotalYears({ ...coords, hour: 0 }) * DAYS_PER_YEAR); };`
 *     与本地派生 `const DAYS_PER_YEAR = …MONTH_PER_YEAR * …DAY_PER_MONTH;`（本批一并收回该派生）。
 */
function coldMemoryDayDistance(beadSpacetime, nowSpacetime) {
  if (!nowSpacetime || nowSpacetime.year == null || !beadSpacetime || beadSpacetime.year == null) return 0;
  return Math.max(0, toGameDayAxis(nowSpacetime) - toGameDayAxis(beadSpacetime));
}

class ScriptwriterAgent {

  /**
   * 撰写剧本
   * @param {Object} params
   * @param {Array} params.characterPerceptions - 各角色感知结果
   * @param {String} params.playerMessage
   * @param {Object} params.sceneContext - { sceneId, sceneName, atmosphere, sceneTags }
   * @param {String} [params.gameId] - TD-P6C 冷层场景记忆查询需要
   * @param {String} [params.saveId] - TD-P6C 冷层场景记忆查询需要
   * @returns {Object} { scriptPrompt, crossResonance }
   */
  static async writeScript({ characterPerceptions, playerMessage = '', sceneContext = {}, gameId = null, saveId = null, prevBeat = null, playerCharacter = null, ledger = null, sceneDialogueAgg = null, cognitionByCharId = null, playerRenown = null, sceneExperiences = null, mainDialogueCharacterId = null, withDirectorClaims = false, withDialogueOnDemandFacts = false, stayPrompt = null, invitePrompt = null, emergenceV2 = null }) {
    // 1. 检测跨角色错卦共振（纯位运算，确定性）
    const crossResonance = this._detectCrossResonance(characterPerceptions);

    // ★认出闸 B 案（雷 2026-11-13「standard 链封存·前端强制导演链」→ 导演链是体质主消费面）：
    //   认出者集在异步边界预取——_buildScriptPrompt 为同步静态（与 dialoguePromptBuilder.build 同构约束），
    //   故在此（writeScript·async）完成认出珠查询，渲染侧只做同步过滤（判例㉑ query/apply 分离）。
    //   数据源：characterPerceptions[].nearBodyBindings（dialogueService._getPresentCharacters 在场挂载·含 fameScope）。
    let __objectRecognizers = null;
    let __objectSpread = null;
    try {
      const __privateIds = [];
      for (const __p of (Array.isArray(characterPerceptions) ? characterPerceptions : [])) {
        const __bindings = (__p && (__p.nearBodyBindings || (__p.perception && __p.perception.nearBodyBindings))) || [];
        for (const __b of __bindings) {
          if (__b && __b.fameScope && __b.fameScope.kind === 'private' && __b.objectId) __privateIds.push(String(__b.objectId));
        }
      }
      if (__privateIds.length) {
        const ObjectRecognitionService = require('./objectRecognitionService');
        const __map = await ObjectRecognitionService.resolveRecognizers({
          gameId, saveId, objectIds: [...new Set(__privateIds)]
        });
        __objectRecognizers = Object.fromEntries([...__map].map(([k, v]) => [k, [...v]]));
        // ★N-3 联动：私密体质若已被大势收录/钦定 ⇒ 天下皆知 ⇒ 认出闸放行（不逆流）
        try {
          const ObjectModel2 = require('../models/object');
          const ObjectFameService = require('./objectFameService');
          const __objs = await ObjectModel2.find({ objectId: { $in: [...new Set(__privateIds)] }, gameId }).select('objectId name').lean();
          const __spreadSet = await ObjectFameService.resolveSpreadSet({
            gameId, saveId,
            objects: __objs,
            playerSceneId: sceneContext && sceneContext.sceneId,
            nowTotal: (sceneContext && sceneContext.gameTime) || null
          });
          if (__spreadSet.size) __objectSpread = Object.fromEntries([...__spreadSet].map((id) => [id, true]));
        } catch (__spErr) { /* 降级=无传播 */ }
      }
    } catch (__recErr) {
      // 预取失败 ⇒ =无认出（渲染侧按"无认出者"过滤·不阻塞导演主链）
      try { require('../utils/logger').warn('[Scriptwriter] 认出者集预取降级（=无认出）:', __recErr.message); } catch (_) { /* 静默 */ }
    }

    // 1.5 TD-P6C：错卦对存在时，下钻冷层场景记忆（她曾在此地的原始感受）
    let coldSceneMemory = '';
    if (crossResonance.length && gameId && saveId && sceneContext.sceneId) {
      try {
        coldSceneMemory = await this._injectColdSceneMemory({
          gameId, saveId, crossResonance, sceneId: sceneContext.sceneId,
          gameTime: sceneContext.gameTime || null
        });
      } catch (e) {
        // 冷层查询失败不阻塞剧本生成（降级为无冷层段落）
        coldSceneMemory = '';
      }
    }

    // ★TD-20261115-VOICE-WM（令 §三之补② R-2）：当日工作记忆段【近日传音】——
    //   主对话人 id 由 dialogueService 一路透传（照 `cognitionByCharId`/`playerRenown` 随参先例；
    //   **缺省 null ⇒ 该面不落段**——移动叙事链（`movementScriptBuilder`）不传 ⇒ 天然不落）。
    //   取数在异步边界预取（`_buildScriptPrompt` 为同步静态——照上方认出者集预取先例·判例㉑ query/apply 分离）；
    //   三面共用唯一 builder `voiceWorkingMemory`（N66 同族病防线：本面不自己写查询）。
    let __voiceWm = null;
    if (mainDialogueCharacterId && saveId) {
      try {
        __voiceWm = await require('./voiceWorkingMemory').buildVoiceWorkingMemory({
          saveId,
          characterId: String(mainDialogueCharacterId),
          gameTime: sceneContext?.gameTime || null,
          face: '剧本师'
        });
      } catch (__wmErr) {
        // 预取失败 ⇒ =无段（渲染侧按"无 WM"处理·不阻塞导演主链）
        try { require('../utils/logger').warn('[Scriptwriter] 近日传音工作记忆构建降级（=无段）:', __wmErr.message); } catch (_) { /* 静默 */ }
      }
    }

    // ★TD-20261228-VOICE-TIMESEQ-2（批2）：跨日传音日结【往日传音】——与 WM 互补（WM 管今日原话，本段管跨日近 8 日日结）。
    //   场景：传音在昨天、玩家今天赶到见面（3516 银霜 5/9→5/10）时 WM 为空，本段独立存在（不受 voiceWm 是否有值约束）。
    let __voicePast = null;
    if (mainDialogueCharacterId && saveId) {
      try {
        __voicePast = await require('./voiceDayDigest').buildVoiceDayDigest({
          saveId,
          characterId: String(mainDialogueCharacterId),
          gameTime: sceneContext?.gameTime || null,
          gameId: gameId || '',
          face: '剧本师'
        });
      } catch (__vdErr) {
        try { require('../utils/logger').warn('[Scriptwriter] 往日传音日结构建降级（=无段）:', __vdErr.message); } catch (_) { /* 静默 */ }
      }
    }

    // 2. 撰写剧本（字符串模板拼接，零 AI）
    const scriptPrompt = this._buildScriptPrompt({
      characterPerceptions, playerMessage, sceneContext, crossResonance, coldSceneMemory, playerCharacter, ledger, gameId, saveId,
      prevBeat,
      sceneDialogueAgg,  // TD-YAOENGINE-CONTEXT-AGG：本场景息序（跨珠拼接视图）
      cognitionByCharId,  // ★TD-20260926-COGGATE：认知表（上游 SharedContextBuilder 预算·本层只读拼行）
      playerRenown,       // ★TD-20261003-NAMEECONOMY（N-4 乙闸）：玩家闻名判定产物（null=无档/异常⇒零注记）
      // ★TD-20261010-AURARENDER P2（2026-10-10·小地道）：象层记录随参下发——上游
      //   `sharedCtx.standardCtx.saveContext.sceneExperiences`（`dialogueContextBuilder:1132` 吐出口）
      //   ⇒ 剧本师路径与标准路径**同源同一份**（不重跑召回·不新造取数口）。
      sceneExperiences, objectRecognizers: __objectRecognizers, objectSpread: __objectSpread,
      // ★TD-20261115-VOICE-WM（R-2）：主对话人 id + 异步边界预取产物随参下发（null ⇒ 不落段）
      mainDialogueCharacterId, voiceWm: __voiceWm, voicePast: __voicePast,
      emergenceV2,   // ★TD-20261228-EMERGENCE-DIRECTOR：A/B 显式拉绳透传（null 走总开关）
      // ★F-42 C-lite B5（2026-11-27 P3 返工）：声明契约**只给对话导演链**（dialogueService 传 true）。
      //   本参数缺省 false ⇒ `movementScriptBuilder` 共用 `_buildScriptPrompt` 时 Prompt 逐字不变
      //   （移动链无对应 Gate/剥块，不得被注入契约——否则 AI 会吐机器块而无人剥）。
      withDirectorClaims: withDirectorClaims === true,
      // ★★TD-20261218-KNOWLEDGE-BRIDGE：按需事实三族只归对白导演；缺省 false ⇒ 移动共用本函数时 prompt 逐字不变。
      withDialogueOnDemandFacts: withDialogueOnDemandFacts === true,
      // ★★P2B2-FIX S-1/S-3：收束轮机器锚 + 决断素材（`{isSealRound, roundIndex, maxRounds, material}`）。
      //   由 `dialogueService.buildPrompt` 在**异步边界**算好（本轮=既有 `isAtDialogueCeiling` 预读）；
      //   缺省 null ⇒ 逐字旧 Prompt（`DIALOGUE_STAY=off` 时调用方恒不传）。
      stayPrompt,
      // ★★P5J I-2：邀约判定素材 + 硬闸（`{material, gate}`；缺省 null ⇒ 逐字旧 Prompt）
      invitePrompt
    });

    return { scriptPrompt, crossResonance, hasColdMemory: !!coldSceneMemory, voiceWmCount: __voiceWm ? __voiceWm.count : 0, voicePastCount: __voicePast ? __voicePast.count : 0 };
  }

  /**
   * 冷层场景记忆注入（TD-P6C）
   *
   * 当检测到跨角色错卦对时：
   *   1. 查错卦双方角色在该场景的冷层珠子（layer=1 辰珠，layerStatus='cold'）
   *   2. 提取原始氛围描述（flesh.rawText / summary）
   *   3. 注入剧本，让大模型参考原始氛围生成错卦不安感
   *
   * @returns {String} 冷层记忆段落（无冷层珠子时返回空串）
   */
  /**
   * 2026-09-17 F-a（银蕊「前日思过崖」文体幻觉案）：场景时间标签（X月X日·辰名·今日/昨日/前日/N日前）
   * ——上一幕/旧事的时间锚。日距走 toGameDayAxis（游戏时间轴·辰不参与日距）；辰名走 hour-name 单一来源（E 批）。
   * 无时间数据 → 空串（调用方省略括注·宁缺勿编）。
   */
  static _formatSceneTimeLabel(sceneTime, gameTime) {
    if (!sceneTime || sceneTime.year === undefined || sceneTime.year === null) return '';
    const { toGameDayAxis } = require('../config/time-hierarchy');
    const { hourNameOf } = require('../utils/hour-name');
    let rel = '';
    if (gameTime && gameTime.year !== undefined && gameTime.year !== null) {
      const diff = Math.round(toGameDayAxis(gameTime) - toGameDayAxis(sceneTime));
      rel = diff <= 0 ? '今日' : diff === 1 ? '昨日' : diff === 2 ? '前日' : `${diff}日前`;
    }
    const md = (sceneTime.month !== undefined && sceneTime.day !== undefined) ? `${sceneTime.month}月${sceneTime.day}日` : '';
    const hn = (sceneTime.hour !== undefined && sceneTime.hour !== null && sceneTime.hour >= 0) ? hourNameOf(sceneTime.hour) : '';
    return [md, hn, rel].filter(Boolean).join('·');
  }

  static async _injectColdSceneMemory({ gameId, saveId, crossResonance, sceneId, gameTime = null }) {
    if (!crossResonance?.length) return '';

    const { ChronicleV2 } = require('../models');
    const charIds = new Set();
    crossResonance.forEach(cr => {
      if (cr.charA_id) charIds.add(cr.charA_id);
      if (cr.charB_id) charIds.add(cr.charB_id);
    });
    if (!charIds.size) return '';

    // 查错卦双方在该场景的冷层珠子（layer=1 即辰珠）
    // TD-P6C-fix: 不再用全局 .limit(6)，改为按角色平分，避免只抽到单角色的早期珠子
    const nameMap = new Map();
    crossResonance.forEach(cr => {
      if (cr.charA_id) nameMap.set(cr.charA_id, cr.charA);
      if (cr.charB_id) nameMap.set(cr.charB_id, cr.charB);
    });

    const allColdBeads = await ChronicleV2.find({
      gameId, saveId,
      ownerType: 'character',
      ownerId: { $in: [...charIds] },
      'spacetime.sceneId': sceneId,
      layer: 1,
      'beadManifest.flesh.layerStatus': 'cold'
    })
      .select('ownerId summary beadManifest.flesh.rawText createdAt spacetime')
      .sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1]])
      .lean();

    // 游戏内时间窗口过滤（QMZ-20260813-010）：只下钻「距当前游戏时间 ≤ 7 天」的冷层珠，
    // 避免跨多天的旧「原始感受」语境错位（超窗旧珠由日/月/年凝练层承载，不再逐帧下钻）。
    const inWindow = allColdBeads.filter(b => coldMemoryDayDistance(b.spacetime, gameTime) <= COLD_MEMORY_WINDOW_DAYS);

    // 每个角色最多取 10 条，保证错卦双方都能出现；总条数 = 角色数 × 10
    const PER_CHAR_LIMIT = 10;
    const byOwner = new Map();
    for (const b of inWindow) {
      const oid = b.ownerId;
      if (!byOwner.has(oid)) byOwner.set(oid, []);
      if (byOwner.get(oid).length < PER_CHAR_LIMIT) {
        byOwner.get(oid).push(b);
      }
    }
    const coldBeads = [...byOwner.values()].flat();

    if (!coldBeads.length) return '';

    // 组装冷层记忆段落（按角色分组呈现，便于导演识别“谁的原始感受”）
    const lines = [];
    for (const [oid, beads] of byOwner) {
      const name = nameMap.get(oid) || oid;
      lines.push(`◆ ${name} 在此地的原始感受：`);
      for (const b of beads) {
        const rawText = (b.beadManifest?.flesh?.rawText || b.summary || '');
        lines.push(`  [${b.createdAt ? new Date(b.createdAt).toISOString() : '某时'}] ${rawText.substring(0, 50000)}`);
      }
    }

    return `
【冷层场景记忆】—— 她曾在此地经历过的原始感受
${lines.join('\n')}

（这是她们曾经在这场景中的原始感受，可能影响她们此刻的潜意识）`;
  }

  /**
   * 检测跨角色错卦共振
   * 陆苍雪(坎为水) ↔ 轩辕霓裳(离为火) → 互为错卦（六爻全反）
   * TD-P6C：携带 characterId（charA_id/charB_id）供冷层场景记忆查询
   * @returns {Array} [{ charA, charB, hexA, hexB, charA_id, charB_id }]
   */
  static _detectCrossResonance(perceptions) {
    const pairs = [];
    for (let i = 0; i < perceptions.length; i++) {
      for (let j = i + 1; j < perceptions.length; j++) {
        const a = perceptions[i];
        const b = perceptions[j];
        if (this._areComplementary(a.hexagram, b.hexagram)) {
          pairs.push({
            charA: a.characterName, charB: b.characterName,
            hexA: a.hexagram, hexB: b.hexagram,
            charA_id: a.characterId, charB_id: b.characterId
          });
        }
      }
    }
    return pairs;
  }

  /**
   * 错卦判定：两卦六爻逐位异或全为 1（阴阳全反）
   */
  static _areComplementary(hexA, hexB) {
    if (!hexA || !hexB || hexA === hexB) return false;
    const arrA = getHexagramLineBits(hexA);
    const arrB = getHexagramLineBits(hexB);
    if (!arrA || !arrB || arrA.length !== 6 || arrB.length !== 6) return false;
    return arrA.every((bit, i) => (bit ^ arrB[i]) === 1);
  }

  /**
   * 剧本 Prompt（给大模型的导演指令）
   * 大模型读剧本后现场决定：谁发言、什么顺序、冲突如何呈现
   * TD-P6C：coldSceneMemory 非空时追加【冷层场景记忆】段落
   */
  /**
   * ★A-1（2026-10-29 PRESENCE-A · 雷令止血）：【当前对话息序】**按说话人**过滤。
   *   病：林婉已离场（附着=镇守使府衙），但息序把上一场与她的整段台词带进 prompt ⇒ AI 顺着写她。
   *   名单来源 = `characterPerceptions`（= dialogueService 用 `_getPresentCharacters` 构建的同一份在场名单；
   *   ★A 批不新造在场判定，一律复用）。旁白/玩家/在场者整段保留；离场角色 `名字:` 行剔除。
   *   空名单/取不到 ⇒ **不删任何行**（宁放过不误杀），只 probe。
   * @returns {{kept:Array, dropped:number, droppedNames:Array<string>, empty:boolean}}
   */
  static _filterSegmentsByPresent(segments = [], characterPerceptions = []) {
    const ids = new Set();
    const names = new Set();
    for (const p of Array.isArray(characterPerceptions) ? characterPerceptions : []) {
      const id = String((p && (p.characterId || p._id || p.id)) || '');
      const nm = String((p && (p.characterName || p.name)) || '');
      if (id) ids.add(id);
      if (nm) names.add(nm);
    }
    const empty = ids.size === 0 && names.size === 0;
    const kept = [];
    const droppedNames = [];
    for (const seg of Array.isArray(segments) ? segments : []) {
      const sid = String((seg && seg.speakerId) || '');
      const sname = String((seg && seg.speakerName) || '');
      if (empty) { kept.push(seg); continue; }
      // ★A-1 补（2026-10-29 雷自核漏点）：**无 sid 不等于旁白**——旧珠/异常数据里 `speakerId=null/undefined`
      //   但**有名字**的段（`chronicle-v2.js:574 speakerId default:null`；`routes/movement.js:246` 旧珠读回空）
      //   若按 `!sid` 直接判 public ⇒ 离场角色无名片也被当旁白保留（旧数据必踩）。
      //   收紧：真 public = 有公开 sid（player/旁白/npc）**或** `!sid && !sname`（既无 id 又无名字）；
      //   有 sname 无 sid ⇒ 走名字判定（在场名单 / 旁白·玩家名单），否则剔除。
      const isPublic = sid === 'player' || sid === '旁白' || sid === 'npc' || (!sid && !sname);
      const presentById = !!sid && ids.has(sid);
      const presentByName = !!sname && names.has(sname);
      const narrationName = sname === '旁白' || sname === '玩家' || sname === 'player';
      if (isPublic || presentById || presentByName || narrationName) kept.push(seg);
      else droppedNames.push(sname || sid || '?');
    }
    return { kept, dropped: droppedNames.length, droppedNames, empty };
  }
  /**
   * ★★TD-20261106-ACTDOM-P6 D-1：**行动认知判定（导演层入口 · 薄委托）**
   *
   *   ★**P6 追令（2026-11-06 20:0x）**：判定本体已**下沉**到 `memoryGalleryFormatter.actionCognitionOf`
   *     （纯函数·**唯一判定处**）——因为记忆渲染有**两个面**（① 导演层 ② standard 层
   *     `dialoguePromptBuilder._appendSaveContext`），判定挂在任一渲染面里都会"各判一套"（判例㉑ 单口径）。
   *   ★本名字 `_actionCognitionLines` **保留**（P6-5 锚不变），实现 = 直接委托给 shared 判定；
   *     参数/返回形状逐字不变（`{actionId, inMemory, reason}`）。
   *
   *   @param {Object} p - 见 `memoryGalleryFormatter.actionCognitionOf` 同签名
   *   @returns {Array<{actionId:String, inMemory:Boolean, reason:String|null}>}
   */
  static _actionCognitionLines(p = {}) {
    // ★薄委托：不在这里再写一份判定（唯一判定处 = memoryGalleryFormatter.actionCognitionOf）
    return require('./memoryGalleryFormatter').actionCognitionOf(p);
  }

  static _buildScriptPrompt({ characterPerceptions, playerMessage, sceneContext, crossResonance, coldSceneMemory = '', prevBeat = null, playerCharacter = null, ledger = null, gameId = null, saveId = null, sceneDialogueAgg = null, cognitionByCharId = null, playerRenown = null, sceneExperiences = null, objectRecognizers = null, objectSpread = null, mainDialogueCharacterId = null, voiceWm = null, voicePast = null, withDirectorClaims = false, withDialogueOnDemandFacts = false, stayPrompt = null, invitePrompt = null, emergenceV2 = null }) {
    const lines = [];
    // ★TD-20261228-EMERGENCE-DIRECTOR（元册 19 原则二归位）：导演拿草稿底意+神态素材、不代替角色编话。
    const _v2 = require('./emergenceContract').isEmergenceV2(emergenceV2);
    let _v2DraftCount = 0;
    let _v2MoodSuppressed = 0;
    // ★P2B2-FIX S-1：去留决断契约单源（本文件**唯一一次** require——S-1 前它是 gate 内局部 require；
    //   旧锚 b2-8 的"本文件 require 计数 =1"因此仍成立）。缺省 on 即注入；kill(off/0/false) ⇒ 下面各支都不注入（旧 prompt 逐字）。
    const StayMarker = require('./stayMarker');

    lines.push(`你是一位舞台导演。你面前有${characterPerceptions.length}位角色的感知结果。你的任务不是替他们说话，而是编排他们的呈现。`);
    lines.push('');

    // 【场景】—— 2026-07-29: 注入完整天象、时辰、天气、灵气与场景描述
    const gt = sceneContext.gameTime || {};
    // BATCH-E E-2：旧码 `gt.hour + '时'` 把**辰序号**当刻度印出（导演提示词出现 `4时`），
    // 而标准提示词同刻已是 `丑时`（E-3 定音：渲染实际时辰名）。改走时辰单一来源。
    const HourName = require('../utils/hour-name');
    const hourLabel = HourName.toDisplayHour(gt.hourName, gt.hour);
    const timeStr = (gt.year !== undefined)
      ? `${gt.year}年${gt.month || 1}月${gt.day || 1}日 ${hourLabel}${gt.shiKe || ''}`
      : '';
    const celestial = sceneContext.celestial || {};
    const celestialStr = celestial.hexagram
      ? `${celestial.hexagram}${celestial.element ? '（' + celestial.element + '）' : ''}`
      : '';
    lines.push(`【场景】${sceneContext.sceneName || ''}${sceneContext.atmosphere ? ' · ' + sceneContext.atmosphere : ''}`);
    if (timeStr) lines.push(`时辰：${timeStr}`);
    if (celestialStr) lines.push(`天象：${celestialStr}${celestial.atmosphere ? ' · ' + celestial.atmosphere : ''}`);
    if (sceneContext.weather) lines.push(`天气：${sceneContext.weather}`);
    if (sceneContext.spiritualEnergy !== null && sceneContext.spiritualEnergy !== undefined) {
      lines.push(`灵气浓度：${sceneContext.spiritualEnergy}`);
    }
    if (Array.isArray(sceneContext.sceneTags) && sceneContext.sceneTags.length) {
      lines.push(`场景气质：${sceneContext.sceneTags.join('、')}`);
    }
    if (sceneContext.description) {
      lines.push(`场景描述：${sceneContext.description}`);
    }
    // ★TD-20261010-GEOFIX B（2026-10-09 负责人批 P-3 候选 B）：**地理行 · 场景底座版**——
    //   「此地在哪」= 结构真值（sceneDialogueContextBuilder.js:115-118 设计注释逐字「必然在场·不触发」），
    //   而旧渲染位（下方 :499 守卫内·`M-4 有珠才镜`）把它关在「本场已有对话珠」之内
    //   ⇒ 每场对话第一息恒无【地理】行（INV-20261010-GEO §四唯一断点）。
    //   ★B 不动旧守卫**逐字**（旧口径保留），只在本场**无珠**时于【场景】段补一行 ⇒
    //   与息序段那行**互补（择一出行）**：一条 prompt 内【地理】恒 ≤1 行（零重复渲染）。
    //   ★取数口 = `sceneDialogueAgg.geoLine`（builder 现成顶层字段·与息序段同一源·不重算）
    //     ⇒ **不动 `deriveGeoLine` 的 exports 契约面**（builder:282-284 逐字「勿进 exports」照守）。
    //   ★抗变（负责人硬约束「场景地理的归属可能会变动·后续有 SLG 接口思路」）：本行**只述位置不述归属**
    //     （geoLine 生产端即不读 ownership），归属仍唯一走【疆域】行（其行本次零触碰）⇒ 归属一变只影响疆域面。
    //   ★位次：【场景】段内、`场景描述：` 之后（`lines.push('')` 段尾之前）——三链【场景】行本体零触碰
    //     （GEO 施工令 §语义边界「三链【场景】行拼法零触碰」）。
    if (!sceneDialogueAgg?.beads?.length && sceneDialogueAgg?.geoLine) {
      lines.push(sceneDialogueAgg.geoLine);
    }
    lines.push('');

    // 2026-08-24 雷定音「导演需要上下文（动作连续）」：上一息结局段——
    // 导演据此知道上一轮/上一息发生了什么，动作衔接不反复重写（prevBeat=共享珠末 1-2 息）。
    if (prevBeat?.lines?.length) {
      lines.push('【上一息结局】—— 上一轮发生了什么（动作衔接锚）');
      for (const l of prevBeat.lines) lines.push(`  ${l}`);
      lines.push('');
    }

    // === SPRINT-29-ALIGN P1：世界层注入（剧本师补世界） ===
    // TD-DUALPATH P0（2026-08-11）：世界层 7 段落收敛为 WorldLayerRenderer 唯一模板——
    // 数据来自 sceneContext.worldLayer（SharedContextBuilder 透出，dialogueService 挂载），
    // 与 standard 路径共用同一渲染器（worldLayerRenderer.js），消除双模板重复渲染。
    // 不截断——worldLayer 数据原样注入；无数据时优雅降级（跳过对应段落）。
    const worldLayer = sceneContext?.worldLayer || {};
    const WorldLayerRenderer = require('./WorldLayerRenderer');
    const worldLayerSections = WorldLayerRenderer.renderSections(worldLayer, { target: 'scriptwriter' });
    for (const section of worldLayerSections) {
      lines.push(section);
      lines.push('');
    }
    // ★TD-PLAYERGUARD2 P3（2026-09-12 小天道·反向核对**就地修正**）：世界层**已经**出了
    //   【玩家的来路】段 ⇒ 下方逐角色那次（P2-6 挂点）**不再重复推**。
    //   病灶（实测抓获）：两处挂点各自成立，但落在**同一条 prompt** 里 ⇒ 导演面同段出现
    //   **N+1 份**（N=在场角色数；实测 2 角色 ⇒ 3 份，段名与内容逐字相同 = 纯冗余）。
    //   判例⑯ 的「两处挂点」指的是**两条渲染链**（standard / scriptwriter）各一处，
    //   不是一条链内两份 ⇒ 本处去重即恢复判例⑯ 的原意。
    //   ★两条挂点都**保留**：世界层没有该段（调用方未挂 `worldLayer.playerRoadLines`）时，
    //   逐角色挂点照旧生效（P2-6 的"NPC 感知玩家过去"不受影响）。
    const playerRoadFromWorldLayer = worldLayerSections.some((s) => s.startsWith('【玩家的来路】'));

    // ═══════════════════════════════════════════════════════════════════════════════════
    // ★★★TD-20261010-AURARENDER P2（2026-10-10 · 小地道）· 象层渲染口（本批唯一新增接点）
    //
    // 病灶（第八版手顺 §零-40 查出·本批复验）：象层的**唯一渲染口** =
    //   `dialoguePromptBuilder._appendSceneExperiences`（调用点同文件 `:496`），**而它只挂在标准路径上**；
    //   生产一直强制走**导演模式（剧本师）** ⇒ 剧本师 prompt 里恒无 `【🏛️ 场景感应】`/`[场域触发]`。
    //   实测（★本批实读）：`scriptwriter-prompts.log` 全文件 37090 行 ⇒ 两串 **各 0 次**；
    //   两串全 `backend/logs` 只出现 2 次，且都在 `standard-prompts.log:1269/:2316`（末行 2026-10-03）。
    //
    // 甲案（**复用·不新造**·判例 ⑥-8「形状先行」）：本处**直接调用同一个静态方法**取段——
    //   · 不复制实现体、不另写一套格式 ⇒ **零格式漂移**（两条链逐字同形，判例 ⑯「两处挂点同形」）；
    //   · 段头 / 引导句 / `[场景触发]` / `[场域触发]` / `（场域共振 N%）` / `summary` 80 字截断
    //     **全部由被复用的方法承担** ⇒ 本文件**一个字面量都不新增**；
    //   · 本文件此前已有的同型先例 = `memoryGalleryFormatter.formatMemoryGalleryLines`（`:31`：
    //     记忆长廊行格式**唯一来源**·三渲染面共用）⇒ 复用渲染器是本仓既有做法，非新范式。
    //
    // 取数（**同源**·不重跑召回）：入参 `sceneExperiences` 由调用方 `dialogueService.buildPrompt`
    //   从 `sharedCtx.standardCtx.saveContext.sceneExperiences` 原样透传（吐出口
    //   `dialogueContextBuilder.js:1132`；生产端 `experienceContextBuilder.buildForScene`
    //   在 `dialogueContextBuilder.js:964` 已跑过**唯一一次**）⇒ 剧本师路径**零第二次召回**。
    //
    // 位次：「世界层 7 段」之后、「【上一幕】」之前——与标准路径同序
    //   （standard：世界书 `:473` → 场景感应 `:496` → 核心记忆 `:503`）。
    //
    // 门槛（**不新造门**）：`_appendSceneExperiences` 自身的空集守卫（`.experiences.length === 0 ⇒ return`）
    //   ⇒ 无象时**零行**（不落段头、不落空段）。★本处**不再写第二道 `.length` 判据**（免双门语义分叉）。
    //
    // 重复渲染（**判**）：不会。剧本师成功时 `dialogueService.buildPrompt` 在 `:607` **提前 return**，
    //   永不落到 `:760` 的 `DialoguePromptBuilder.build`；剧本师抛错则 `:663` catch 后只走标准路径
    //   ⇒ **二选一**（同一 prompt 内本段恒 ≤1 份·见锚①-补）。
    // ═══════════════════════════════════════════════════════════════════════════════════
    if (sceneExperiences) {
      // ★被复用方法自带段尾空行（`_appendSceneExperiences` 每个支块后 `parts.push('')`）⇒ 此处不再补空行。
      DialoguePromptBuilder._appendSceneExperiences(lines, sceneExperiences);
    }

    // SPRINT-33-P1：导演编排账本·上一幕段（TD-P1-20260806）
    // TD-20260810-S20FIX（雷定音 2026-08-10）：渲染条件与 S-20 哨点（hasLedger=!!ledger）对齐——
    // 原条件需 continuity.underplayed/overplayed 非空才渲染，对话进行中 ledger 无 continuity 时
    // S-20 误报「条件满足但段落缺失」（实测 mem_1786371350348_5014 10 次）。放宽为
    // ledger 有 scenes 即渲染【上一幕】（continuity 空时省略主导/冷落行，场景/息数照常）。
    if (ledger?.scenes?.length || (ledger?.continuity && (ledger.continuity.underplayed?.length || ledger.continuity.overplayed?.length))) {
      // YAO-DIR-EMOTION-A2（2026-08-24 雷定调「给数据没给鼓点节拍」）：角色 cid→中文名映射——
      // 被冷落/主导裸 ID 进导演 prompt 等于没给（导演不知是谁）；用本轮 characterPerceptions 建映射（零新依赖）。
      const nameById = new Map();
      for (const p of characterPerceptions || []) {
        const cid = String(p.characterId || '');
        if (cid && p.characterName) nameById.set(cid, p.characterName);
      }
      const fmtNames = (ids) => (ids || []).map(id => nameById.get(String(id)) || id).join('、');
      lines.push('【上一幕】—— 导演的记忆');
      if (ledger.continuity?.underplayed?.length) {
        lines.push(`  被冷落：${fmtNames(ledger.continuity.underplayed)} —— 可给她们开口的契机`);
      }
      if (ledger.continuity?.overplayed?.length) {
        lines.push(`  主导：${fmtNames(ledger.continuity.overplayed)} —— 可让她们退后半步`);
      }
      if (ledger.scenes?.length) {
        const last = ledger.scenes[ledger.scenes.length - 1];
        // GW-013 工序4/消费暗卫：展示名走 SceneNameResolver（拼音 sceneId 永不进剧本师 Prompt）
        // 本函数为同步构建（字符串模板零 AI）——用 resolveSync；冷缓存回退「某处」，
        // dialogueContextBuilder 已在标准路径 warm（b4437b6a），剧本师路径由调用方 warm 后命中
        const lastSceneName = last.sceneId ? SceneNameResolver.resolveSync(gameId, last.sceneId) : '未知场景';
        // 2026-09-17 F-a（银蕊「前日思过崖」案）：上一幕补时间锚——文体幻觉实测（模型为对仗把当日之事写成「前日」）；
        // 锚给足，修辞就没土壤。sceneTime 数据源=账本 scene 条目（dialogueBeadService 封珠时存·旧幕无则省略）
        const lastSceneTimeLabel = ScriptwriterAgent._formatSceneTimeLabel(last.sceneTime, sceneContext?.gameTime);
        lines.push(`  上一幕：${lastSceneName}${lastSceneTimeLabel ? `（${lastSceneTimeLabel}）` : ''}，四境至「${last.phase || 'exit'}」，${last.breath || 0}/9息`);
        // YAO-DIR-EMOTION-A1：climax（上一幕高潮）进导演记忆——账本有数据（last.climax 非空）此前未渲染
        if (last.climax?.type) {
          const climaxChar = last.climax.characterId ? nameById.get(String(last.climax.characterId)) : null;
          lines.push(`  上一幕高潮：${climaxChar ? climaxChar + '·' : ''}${last.climax.type}${last.climax.tension ? '（张力' + last.climax.tension + '）' : ''}`);
        }
      }
      lines.push('');
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ★★D 批 B-3（⑤叙事账本 · R-8）：【上一程】段
    //   · 位次：世界层 → 场景感应 → 【上一幕】→ **【上一程】** → 【角色感知】
    //   · 渲染门与哨点条件 `hasLedgerJourneys` **逐字同构**（S-20 误报血案，`:809-812`）；
    //     无程 ⇒ **零行零 token**（不占位、不出空标题）。
    //   · 预算：≤3 行、≤120 字（`buildLastJourneyLines` 整行装填/超限整行略去，不切半句）；
    //     只读账本结构、不读正文（E5）。
    // ══════════════════════════════════════════════════════════════════════════
    if (Array.isArray(ledger?.journeys) && ledger.journeys.length) {
      const NarrativeLedger = require('./narrativeLedger');
      const lastJourney = ledger.journeys[ledger.journeys.length - 1];
      const journeyLines = NarrativeLedger.buildLastJourneyLines(lastJourney);
      if (journeyLines.length) {
        lines.push('【上一程】—— 刚从路上回来');
        for (const line of journeyLines) lines.push('  ' + line);
        lines.push('');
      }
    }

    // 【角色感知】
    lines.push('【角色感知】');
    // ★TD-20260926-COGGATE（N-1 认知闸）：认知注记挂 `◆ 名（本命卦：…）` **行尾**——
    //   S-10-count 正则 `^◆ .+（本命卦：` 只认行首前缀，行尾追加不计数不失配（令 §八.4·P1 §四-4）；
    //   注记全角括号·禁【】（N-19 段界纪律）。认知表缺（无档/无玩家）⇒ 零注记（缺省诚实）。
    const _cogMap = (cognitionByCharId && typeof cognitionByCharId.get === 'function') ? cognitionByCharId : null;
    // ★N-2（TD-20260927-RENOWN §四-乙·detail 通道 = Map 附加属性）：具名/称号两级文案所需 detail。
    const _cogDetailOf = (id) => (_cogMap && _cogMap.details && typeof _cogMap.details.get === 'function')
      ? _cogMap.details.get(String(id || ''))
      : null;
    let _cogMatched = 0;
    // ★★MEMORY-SEG P2（M-4 · 2026-12-13）：跨角色 **整 prompt 预算**（480）的共享态。
    //   为什么在循环外：每个角色块各渲 ≤2 颗（≈214 字/块），5 人最坏 1070 ⇒ 必须按在场序"先到先得"，
    //   超出即整颗略去（§4.1 / W-6），并记 `她记得-预算裁 … 面=整prompt`。
    const __memorySeg = require('./memorySegmentService');
    const __memorySegBudget = { remaining: __memorySeg.PROMPT_BUDGET };
    for (const p of characterPerceptions) {
      const cogState = _cogMap ? _cogMap.get(String(p.characterId || '')) : null;
      const cogNote = cognitionNote(cogState, _cogDetailOf(p.characterId));
      if (cogState) _cogMatched++;
      lines.push(`◆ ${p.characterName}（本命卦：${p.hexagram || '未知'}）${cogNote}`);
      // 2026-12-25 P0：块头 `◆ 名（本命卦：…）` 原字保留（兼容 S-10-count 块计数正则），性别单独一行紧随块头
      // 兜底：未带 p.gender 但带了含 `【性别】` 的 identityCard 时，从卡面解析（同源数据，不二次猜性别）
      const _cardGMatch = !p.gender && p.identityCard ? String(p.identityCard).match(/【性别】\s*([男女])/) : null;
      const _blockGender = genderShort(p.gender || p.perception?.gender || (_cardGMatch ? _cardGMatch[1] : ''));
      if (_blockGender) lines.push(`  性别：${_blockGender}`);
      const currentTripText = require('./memoryGalleryFormatter').formatCurrentTripFact(p.perception?.currentTrip);
      if (currentTripText) lines.push(currentTripText);
      // ★D7b（Y-6 体质格）：感知已带体质行 ⇒ 导演可见（无则零行，不占位）。
      //   ★P3 证否后修正：生产形态是 `p.perception.constitution`（SharedContextBuilder 只透传 perception，
      //     不提升顶层键）；此处兼容顶层与嵌套两形态（判例：中间层白名单不许吃掉新段）。
      // ★认出闸 B 案（雷 2026-11-13）：**narrator 版体质行**——私密体质（fameScope.kind='private'）
      //   在**在场者含认出者**之前不进导演共享 prompt（导演=全知叙述者，它看到=所有角色可道）。
      //   ★边界：她的**自视图**（CharacterAgent._perceive/她自己的 prompt.system）不过闸——她自知；
      //   数据源 p.nearBodyBindings（在场挂载·含 fameScope）；判据唯一 = objectRecognitionService.applyRecognitionGate。
      const __bindings = (p && (p.nearBodyBindings || (p.perception && p.perception.nearBodyBindings))) || null;
      let __filteredOut = null;
      let constitutionLine;
      if (Array.isArray(__bindings) && __bindings.length) {
        const __presentIds = (Array.isArray(characterPerceptions) ? characterPerceptions : [])
          .map((pc) => String((pc && pc.characterId) || '')).filter(Boolean);
        __filteredOut = require('./objectRecognitionService').applyRecognitionGate({
          bindings: __bindings,
          presentCharacterIds: __presentIds,
          recognizersByObjectId: objectRecognizers || {},
          spreadByObjectId: objectSpread || {}
        });
        // 过滤后重渲（同源 = innateConstitutionService.renderNearFarText；无绑定被拦时与原文一致）
        constitutionLine = __filteredOut.bindings.length
          ? require('./innateConstitutionService').renderNearFarText(__filteredOut.bindings)
          : '';
      } else {
        constitutionLine = p.constitution || p.perception?.constitution;
      }
      if (constitutionLine) lines.push(`  ${constitutionLine}`);
      // ★旁路（2026-11-12）：身份卡（感知生成时已算好·不落珠）——导演可见；缺省零行
      // ★认出闸 B 案·identityCard narrator 版（雷 2026-11-13 队列杂修）：
      //   身份卡是感知生成时算好的文本（可能含体质名行），闸判不到文本内 ⇒
      //   按本角色被拦的私密物**名**剥行（__filteredOut.gated 是 id ⇒ 用 bindings 映射回名）。
      let __identityCardNarrator = p.identityCard ? String(p.identityCard) : '';
      if (__identityCardNarrator && __filteredOut && __filteredOut.removed > 0) {
        const __gatedNames = (__bindings || []).filter((b) => __filteredOut.gated.includes(String(b.objectId))).map((b) => String(b.name || '')).filter(Boolean);
        if (__gatedNames.length) {
          __identityCardNarrator = __identityCardNarrator.split('\n').filter((ln) => !__gatedNames.some((n) => ln.includes(n))).join('\n');
          try { require('../utils/probeLogger').probe('体质-认出闸', `面=身份卡 角色=${p.characterName || p.characterId} 剥行=${__gatedNames.join(',')}`); } catch (_) { /* 静默 */ }
        }
      }
      if (__identityCardNarrator) {
        lines.push(__identityCardNarrator.trim());
        try {
          const { probe } = require('../utils/probeLogger');
          probe('导演-身份卡', `角色=${p.characterName || p.characterId || '-'} 卡长=${String(p.identityCard).length}`);
        } catch (_) { /* 埋点静默 */ }
      }
      if (p.perception?.spatialCard) {
        lines.push(String(p.perception.spatialCard).trim());
        try {
          const { probe } = require('../utils/probeLogger');
          probe('P6-注入-导演', `角色=${p.characterName || p.characterId || '-'} 卡长=${String(p.perception.spatialCard).length}`);
        } catch (_) { /* 埋点不阻塞 */ }
      }
      // ★TD-INTELSPREAD-F2（名册按需载入·雷 2026-11-23 定音）：【同宗名册】——
      //   位次 = 空间卡之后（与 standard 面同族同位·条件段·空则不出）。
      if (p.perception?.rosterSegment) {
        lines.push(String(p.perception.rosterSegment).trim());
      }
      // ★TD-20261228-REL-EVENT-FACTION-FLESH（件②a/③）：【认识的人】纯关系段与势力内部纪事段——
      //   条件段（trim 非空才出），与 rosterSegment 同位次族（空间卡之后、此刻/内心之前），无提示词规则句。
      if (p.perception?.relationSegment && String(p.perception.relationSegment).trim()) {
        lines.push(String(p.perception.relationSegment).trim());
      }
      if (p.perception?.factionChronicleSegment && String(p.perception.factionChronicleSegment).trim()) {
        lines.push(String(p.perception.factionChronicleSegment).trim());
      }
      // ★★TD-20261218-KNOWLEDGE-BRIDGE：按需事实三族（对白专属闸；缺省 false ⇒ 移动叙事共用本函数时逐字不变）
      if (withDialogueOnDemandFacts === true) {
        const onDemandSegs = DialoguePromptBuilder._onDemandFactSections(p.perception);
        for (const seg of onDemandSegs) lines.push(seg);
        if (onDemandSegs.length) {
          try {
            const od = p.perception || {};
            require('../utils/probeLogger').probe('知识-注入-对白',
              `面=对白导演 角色=${p.characterName || p.characterId || '-'} 地点=${od.mentionedPlacesSection ? 1 : 0} 道路=${od.mentionedRouteSection ? 1 : 0} 势力天下=${od.mentionedWorldFactsSection ? 1 : 0} 段长=${onDemandSegs.join('\n').length}`);
          } catch (_) { /* 埋点不阻塞 */ }
        }
      }
      if (p.perception?.currentActivity) {
        lines.push(`  正在：${p.perception.currentActivity}`);
      }
      // SPRINT-34-THOUGHTS：方向B 角色实时感知碎片（draft 不渲染——导演自主权原则）
      // TD-QMZ-PRE2 S-21 排查（雷定音 2026-08-10）：首轮「此刻：」length=3 异常非空壳非失败，
      // 而是 AI 输出变体——① 把思考层材料【她的记忆】段原样反射进 present（scriptwriter-prompts.log:886）；
      // ② JSON.parse 失败时整串 JSON 塞入 present（原 :1084 · 该行已不存在（本文件今 677 行）·2026-09-21 P2 批核按最近语义锚定 `JSON.parse(rawText)` thoughts 解析（CharacterAgent.js:691））。此处做渲染防御：present 以【开头
      // （反射材料迹象）时跳过该行，由「她方才的内心」（moodHint）兜底——材料不呈现给导演（B2 原则）。
      if (!_v2) {
        if (p.perception?.thoughts?.present && !p.perception.thoughts.present.startsWith('【')) {
          lines.push(`  此刻：${p.perception.thoughts.present}`);
        }
        if (p.perception?.thoughts?.intention) {
          lines.push(`  心意：${p.perception.thoughts.intention}`);
        }
        if (p.perception?.moodHint) {
          lines.push(`  内心：${p.perception.moodHint}`);
        }
      } else {
        // ★Q1 甲案：恢复「对话草稿」为欲言底意（元册 19 原契约）；可润色/留白，不换题不加料。
        const _draftTxt = p.perception?.thoughts?.draft;
        if (_draftTxt && String(_draftTxt).trim() && !String(_draftTxt).startsWith('【')) {
          lines.push(`  欲言：${String(_draftTxt).trim()}（台词底意：可润色节奏、停顿或留白，不换题、不加草稿外物件与事实）`);
          _v2DraftCount += 1;
        }
        if (p.perception?.thoughts?.present && !p.perception.thoughts.present.startsWith('【')) {
          lines.push(`  神态：${p.perception.thoughts.present}（供动作神态取材·非台词·心理不直述）`);
        }
        if (p.perception?.thoughts?.intention) {
          lines.push(`  心意：${p.perception.thoughts.intention}`);
        }
        // ★Q2 甲案：导演面撤未标层 moodHint（旧月珠/事后独白不顶「上一息/内心」现在时；演员面 moodHint 不动）
        if (p.perception?.moodHint) _v2MoodSuppressed += 1;
      }
      // ★精准补丁透传给导演（由 `isPrecisePatchOn` 独立控制，OFF 零行输出）：同一份日历硬事实与源原句给导演，
      //   防演员草稿时间写对后导演又按近期珠子改数，或丢掉源暗号细节。
      const _emgPatchC = require('./emergenceContract');
      if (_emgPatchC.isPrecisePatchOn() || _emgPatchC.isContactAnchorOn() || _emgPatchC.isSourceEchoOn()) {
        if (_emgPatchC.isContactAnchorOn() && p.perception?.playerContactAnchorText) {
          const cleanAnchor = String(p.perception.playerContactAnchorText).replace(/^【时间日历硬锚·程序按接触珠计算】/, '');
          lines.push(`  时间硬事实（程序按接触珠计算，按问句分清当面见面与传音联络，勿用近期日常珠天数替代）：${cleanAnchor}`);
        }
        if (_emgPatchC.isSourceEchoOn() && Array.isArray(p.perception?.sourceEchoLines) && p.perception.sourceEchoLines.length) {
          lines.push('  旧话溯源（历史原对话原句，可引用其中真实细节，非今日发生之事）：');
          for (const sl of p.perception.sourceEchoLines.slice(0, 3)) lines.push(`    ${String(sl).trim()}`);
        }
      }
      // YAO-DIR-01 断流点B 接通（2026-08-24 批次B）：爻位演化行换存档级实算（perception.yaoState.narrativeArc
      // ——CharacterAgent 实算「本命→当前卦」，saveId 严格隔离不串档）；珠上快照退位为降级兜底。
      const yaoArc = p.perception?.yaoState?.narrativeArc || p.perception?.narrativeArc;
      if (yaoArc) {
        lines.push(`  爻位演化：${yaoArc}`);
      }
      // E3-PROMPT-FIX 方案①-1（2026-08-26 雷定音 Q1）：后天显影行——导演拿得到九为色实质（显影全文），
      // 不再是「离为火，振荡」空摘要。数据源=感知层透出的 manifestationSummary（CharacterAgent._perceive）。
      if (p.perception?.manifestationSummary) {
        lines.push(`  后天显影：${p.perception.manifestationSummary}`);
      }
      if (p.perception?.resonance) {
        lines.push(`  场域共振：主导层 ${p.perception.resonance.dominantLayer || '无'}，${p.perception.resonance.beadsCount} 帧历史显影`);
      }
      // 她的记忆（TD-P39P2，2026-08-13 修正）：
      // 忠实渲染召回结果，不做数量硬切——遗忘曲线由召回端窗口 V0 承担（当天12/昨6/前3/日/月/年），
      // 渲染端只做「排除当前对话实时珠」的语义清理（此刻归「此刻」S-21，记忆归「记忆」）。
      // ★R1（2026-10-22）：只加**渲染体量门**（整行 5000 字预算），不改召回窗口/不删数据；
      //   超预算整行略去并留探针，避免角色感知独占 prompt。
      // 时间标签用相对时间（今日/昨日/前日/X日前），让 AI 理解游戏内时间距离。
      if (p.perception?.selfBeads?.length) {
        try { require('../utils/promptSourceTrace').logPromptSource({ saveId, gameId, characterId: p.characterId, surface: 'director', section: 'her_memory', source: 'recall.selfBeads', beads: p.perception.selfBeads }); } catch (_) { /* 追踪静默 */ }
        lines.push('  （条目内「我」指本角色）');
        lines.push('  记忆：');
        const beads = p.perception.selfBeads;
        // 穿透珠优先（recalledByResonance「此刻想起」，S-24 标记不可被裁——QMZ-20260813-002）
        const penetrated = beads.filter(b => b.recalledByResonance);
        // 渲染：穿透珠 + 历史记忆（封珠即凝辰珠 isMemory / 日·月·年凝练珠 layer>=2）；
        // 排除：当前对话实时珠（layer 1 且 isMemory=false）
        // YAO-DIR-01 断流点D 接通（2026-08-24 批次B）：经历珠白名单——
        // 旧过滤（isMemory || layer>=2）排除 eventType='experience'（甲方案经历珠 L1 非辰凝）→
        // 她的爻被触动、卦变了，她自己没有这段记忆素材。放行经历珠（她的变爻经历=她自己的记忆）。
        // ★★N66（主会话 2026-09-16 雷实测抓获·同文重复行去重）：**同一个辰会被写两颗同文的珠子** ——
        //   ① `dialogue` 封珠记忆珠（`isMemory:true`，正文在 `subjectiveVersions[cid].memory.summary`）
        //   ② 甲方案**经历珠** `eventType:'experience'`（YAO-EXP-01 · 2026-08-22 雷定音 ·
        //      `dialogueBeadService._applyYaoVerdictDrift` 辰凝触动补落（原 :994）），其 `summary` 与 ① 的 memory.summary **逐字相同**，
        //      额外只带 `yaoAnchor`（触及之爻·如 九三/腰股）。
        //   而 YAO-DIR-01（2026-08-24）为"经历珠不进就丢爻素材"放行了 `eventType==='experience'`
        //   ⇒ ①（走 `isMemory`）+ ②（走 experience 白名单）**同一句话渲染两遍**
        //   （实测：`scriptwriter-prompts.log` 一处记忆段 41 行 / 39 唯一 · 重复的正是两颗经历珠）。
        //   ★更刺眼的是：**这个白名单没有兑现它的目的** —— `formatMemoryGalleryLine` 只出
        //     标题+时间+summary，**根本不含 `yaoAnchor`**（`formatMemoryGalleryLine`·memoryGalleryFormatter.js 原 :72-74）
        //     ⇒ 白名单带来的唯一增量是"同一句话第二遍"，爻素材**一行都没进**（待定音·见清单 §24.13）。
        //   ⇒ 本处只做**渲染层同文去重**（不改甲方案的数据设计：经历珠对"经历编辑器/`/experiences`"各面
        //     仍是必要的独立视图）；逐字相同 ⇒ 对 AI **零信息损失**，只是不再重复占预算。
        //   ★去重按**整行**（标题+时间+正文）：标题/时间不同的同文珠**不合并**（不越权改语义）。
        // ★★TD-20261106-ACTDOM-P6 A-1（雷 2026-11-06 19:55 定音·缺陷 `BUG-20261106-ACTDOM-ACTION-COGNITION`）：
        //   白名单**+1** `|| b.eventType === 'action'` —— **行动珠 = 她自己走过的路**（她自己来寻你、
        //   她走到了哪），与 `experience` 同族放行；★它**不是**"当前对话实时珠"（本注释上方第三条
        //   "排除当前对话实时珠（layer 1 且 isMemory=false）"的语义指的是对话上下文，不是她自己的行动）。
        //   病：行动珠 `layer=1 / isMemory=false / eventType='action'` 三条全不命中 ⇒ 被整条排除
        //   ⇒ 导演/台词 prompt 里她**看不到自己刚走过来**（把"我来找你"说成"你来找我"）。
        // ★C-1（本批·两读面口径登记）：行动珠的**两处消费面**是
        //   ① **导演层**「她的记忆」= 本节白名单（本批放行）；
        //   ② **思考层** `thought-prompts` 的【历史】段（`CharacterAgent` → `formatHistoryBeads`，既有已收、
        //      以**第三人称**呈现"（今日）她到了：…"）。
        //   ★两处**判据不同源于不同面**（导演=编排呈现 / 思考=内心历史），第三人称口径差异属**登记项**、
        //     不是病；登记在 `docs/会典/113-行动域_意图到在场架构章（草案）` §十二。
        //   ★思考层【历史】段本批**不改**（只登记·令 C-3）。
        const memoryBeads = beads.filter(b => !b.recalledByResonance && (b.isMemory || (b.layer ?? 1) >= 2 || b.eventType === 'experience' || b.eventType === 'action' || (Array.isArray(b.recallVia) && b.recallVia.includes('vec'))));
        // TD-P40P3（2026-08-13 雷定音——先做进去，效果需实测观察）：
        // 月/年层级渲染——素材来自 recallByTimeWindow selfChannel（TD-P40P2 单入口，
        // 月/年珠 summary 已是她的视角 viewpoint，legacy 存量珠 fallback 共享 summary）。
        // 月/年珠显式标层级（·月/·年），让 AI 区分「那一日」与「那一月/那一年」的粒度。
        // ⚠️ 备注（雷 2026-08-13）实测观察点：
        //   ①时间层级是否混淆（辰/日/月/年珠信息打架、重复、时序错乱）
        //   ②长窗视角是否与【此地旧事】段重复（同源去重后仍观察）
        //   ③信息量衰减是否影响叙事自然度
        //   若混淆 → 调整策略（如月/年视角只进长窗召回、或降级为仅年珠渲染），实测后定音
        // ★N66：**渲染层同文去重**（唯一实现在 `memoryGalleryFormatter.formatMemoryGalleryLines`；
        //   逐字相同的整行只出一次 · 见该模块长注与运志清单 §24.13）
        // ★R1（2026-10-22）：渲染体量门——不裁召回窗，只限制「她的记忆」在 prompt 里的字符预算。
        //   ★穿透珠（recalledByResonance）全部保留（S-24 不可裁），预算只作用于历史记忆行；
        //   历史按整行保留，超出预算整行丢弃，不切半句。
        const penetratedLines = formatMemoryGalleryLines(penetrated).lines;
        const historyLines = formatMemoryGalleryLines(memoryBeads).lines;
        const penetratedSet = new Set(penetratedLines);
        // ★★TD-20261106-ACTDOM-P6b A-2①（令 §一）：**行动珠保护组** —— 按**渲染顺序**取前
        //   `ACTION_MEMORY_PROTECT_MAX`（=3）条 `eventType==='action'` 的整行入 `protectedActionLineSet`。
        //   · 渲染顺序 = `memoryBeads` 顺序（`historyLines` 由它格式化而来；穿透珠自带更高优先级，另算）；
        //   · ★保护 = **不受 budget 裁**，但仍**受去重裁**（N66 同文去重是纪律，P6b 令 A-2②/Q5）；
        //   · ★第 N+1 条及以后**不进保护组** ⇒ 按普通历史行受预算（被裁时探针原因记 `cap`，见 `actionProtectMax`）。
        const protectedActionLineSet = new Set(
          memoryBeads
            .filter(b => b && b.eventType === 'action')
            .slice(0, ACTION_MEMORY_PROTECT_MAX)
            .map(b => formatMemoryGalleryLine(b))
        );
        const seenLines = new Set();
        const MEMORY_RENDER_BUDGET = 5000;
        const keptMemoryLines = [];
        let memoryUsed = 0;
        let droppedDuplicateLines = 0;
        let droppedByBudget = 0;
        // ★P6 D-1：被两道门丢弃的**整行**（供认知探针判"否"的原因：dedupe / budget）
        const droppedDuplicateLineSet = new Set();
        const droppedBudgetLineSet = new Set();
        for (const line of [...penetratedLines, ...historyLines]) {
          if (seenLines.has(line)) { droppedDuplicateLines += 1; droppedDuplicateLineSet.add(line); continue; }
          seenLines.add(line);
          const add = line.length + 1;
          // ★P6b A-2②：保护组 = 穿透珠 ∪ 前 N 条行动珠 —— **不受 budget 裁**（去重已在上一行裁过）
          const isProtected = penetratedSet.has(line) || protectedActionLineSet.has(line);
          if (!isProtected && keptMemoryLines.length > 0 && memoryUsed + add > MEMORY_RENDER_BUDGET) {
            droppedByBudget += 1;
            droppedBudgetLineSet.add(line);
            continue;
          }
          keptMemoryLines.push(line);
          memoryUsed += add;
        }
        for (const line of keptMemoryLines) lines.push(line);
        // ★★MEMORY-SEG P2（M-3/M-4/M-5/M-6 · 2026-12-13）：**她记得的事**（她自己的经历珠长程路）。
        //
        //   位次（设计 §5.2 位次钉 · P1 3-1/3-2）：`keptMemoryLines` 的 `for` 循环之后、
        //     【近日传音】if（`voiceWm`）之前 ⇒ 记忆两段连续（她的记忆 → 她记得的事），再接近日传音。
        //   前置（M-5 · P1 B-1 裁决**取 (a)**）：导演链承认「**自身记忆块非空**」为前置——本插入点
        //     在 `if (p.perception?.selfBeads?.length)` 闸内 ⇒ 无自身记忆块时本段整段不渲；
        //     故同批补**降级针** `记忆-降级 链=导演 原因=无自身记忆块`（降级不静默；改门的 (e) 留另批）。
        //   抑制（M-6）：判据 = `worldLayer.openingFacts.length > 0 ∨ worldLayer.prologueRecapText`
        //     （§7.2 导演链判据·与序章段渲染门同构）⇒ 布尔抑制 opening 类锚（接棒，不叠加）。
        //   预算（M-4/A-9）：`__memorySegBudget` 跨角色共享（循环外建），超出**整颗略去**。
        // ★零格式漂移：**直接调用同一个静态方法**（`_appendSceneExperiences` 的复用先形 :503-506）
        DialoguePromptBuilder._appendRememberedAnchors(
          lines,
          p.perception.rememberedAnchors,
          {
            characterName: p.characterName || p.characterId || '',
            suppressOpening: __memorySeg.hasPrologueSection(worldLayer),
            // 跨角色共享：同一对象依次递减（先到先得）
            budgetState: __memorySegBudget
          }
        );
        // ★TD-20261115-VOICE-WM（令 §三之补①·导演面插）：【近日传音】当日工作记忆段——
        //   ★R-2：只在「当前角色 === 主对话人」的块里插（多人场景只插主对话人一线，N 人各插一段 = 越令）；
        //   builder 返 null ⇒ voiceWm 缺 ⇒ 不落段（不写空壳）；取数已在 writeScript 异步边界预取（本面零查询）。
        if (voiceWm && mainDialogueCharacterId && String(p.characterId || '') === String(mainDialogueCharacterId)) {
          lines.push(`  ${voiceWm.section}`);
          for (const wmLine of voiceWm.lines) lines.push(wmLine);
          // ★R-9 渲染针（三面组装点各打）
          try {
            const { probe } = require('../utils/probeLogger');
            probe('传音-工作记忆-渲染', `面=剧本师 段=近日传音 行数=${voiceWm.count}`);
          } catch (_) { /* 埋点静默 */ }
          // ★prompt-source-trace（总纲 §4.2·C 层）：section=voice_wm · source=voiceWorkingMemory
          try {
            require('../utils/promptSourceTrace').logPromptSource({
              saveId, gameId, characterId: p.characterId,
              surface: 'director', section: 'voice_wm', source: 'voiceWorkingMemory', count: voiceWm.count
            });
          } catch (_) { /* 追踪静默 */ }
        }
        // ★N66·探针：去重**必留痕**（雷 2026-09-16 定音"降级不禁止·静默降级禁止"；去重同理）
        if (droppedDuplicateLines > 0) {
          try {
            const { probe } = require('../utils/probeLogger');
            probe('N66-记忆-同文去重', `角色=${p.characterName || p.characterId || '?'} 渲染=${keptMemoryLines.length} 去重=${droppedDuplicateLines}`);
          } catch (_) { /* 埋点静默·不阻塞主链 */ }
        }
        if (droppedByBudget > 0) {
          try {
            const { probe } = require('../utils/probeLogger');
            probe('记忆-体量门', `角色=${p.characterName || p.characterId || '?'} 收=${keptMemoryLines.length} 弃=${droppedByBudget} 字=${memoryUsed}/${MEMORY_RENDER_BUDGET}`);
          } catch (_) { /* 埋点静默 */ }
        }
        // ══════════════════════════════════════════════════════════════════════════════════════
        // ★★TD-20261106-ACTDOM-P6 D-1：**认知探针** —— "她知不知道她自己来过"，从此可观测
        //   · 正例（进了「她的记忆」渲染）⇒ `行动-认知 行动id=… 进记忆=是`
        //   · 反例（被排除）⇒ `行动id=… 进记忆=否 原因=filter|dedupe|budget|cap`
        //     （filter = 白名单没放行 / dedupe = 同文去重 / budget = 5000 字体量门 /
        //       **cap = P6b 保护名额之外（第 N+1 条起）又被预算裁掉**）
        //   · ★无行动珠 ⇒ **不打针**（零噪声）；探针 try/catch，绝不阻塞、绝不抛。
        //   ★判定本体 = `memoryGalleryFormatter.actionCognitionOf`（**唯一判定处**·导演层与 standard 层共用）；
        //     本处经 `_actionCognitionLines` **薄委托**调用（名字保留·P6-5 锚不变）。
        // ══════════════════════════════════════════════════════════════════════════════════════
        try {
          const verdicts = ScriptwriterAgent._actionCognitionLines({
            beads,
            memoryBeads,
            penetrated,
            keptMemoryLines,
            historyLines,
            penetratedLines,
            duplicateLines: droppedDuplicateLineSet,
            budgetLines: droppedBudgetLineSet,
            // ★P6b A-2③/A-3：告诉判定"保护 N=3 生效" —— 排在 N+1 位之后且被预算裁掉的行，原因记 `cap`
            actionProtectMax: ACTION_MEMORY_PROTECT_MAX,
            protectedActionLines: protectedActionLineSet
          });
          if (verdicts.length) {
            const { probe } = require('../utils/probeLogger');
            for (const v of verdicts) {
              probe('行动-认知', `行动id=${v.actionId || '-'} 进记忆=${v.inMemory ? '是' : '否'}${v.inMemory ? '' : ` 原因=${v.reason || 'filter'}`}`);
            }
          }
        } catch (_) { /* 埋点静默·不阻塞主链 */ }
      }
      // ★TD-20261228-VOICE-TIMESEQ-2：【往日传音】跨日传音日结——**放在 `selfBeads` 闸外独立成段**（无自身经历珠也能出），
      //   即使今日 voiceWm 为空也独立渲染；同守「只在主对话人块内插」纪律；builder 返 null ⇒ 整段不出（无空壳）。
      if (voicePast && mainDialogueCharacterId && String(p.characterId || '') === String(mainDialogueCharacterId)) {
        lines.push(`  ${voicePast.section}`);
        for (const vpLine of voicePast.lines) lines.push(vpLine);
        try {
          const { probe } = require('../utils/probeLogger');
          probe('传音-往日结-渲染', `面=剧本师 段=往日传音 行数=${voicePast.count}`);
        } catch (_) { /* 埋点静默 */ }
        try {
          require('../utils/promptSourceTrace').logPromptSource({
            saveId, gameId, characterId: p.characterId,
            surface: 'director', section: 'voice_day_digest', source: 'voiceDayDigest', count: voicePast.count
          });
        } catch (_) { /* 追踪静默 */ }
      }
      // ★★MEMORY-SEG P2（M-5 · P1 B-1 裁决 (a) · 2026-12-13）：**导演链降级针**——
      //   导演链插入点（`:770 后 / :774 前`）在 `if (p.perception?.selfBeads?.length)` 闸内（**无干净位**，
      //   P1 §三-3 已证）⇒ 本批**取 (a)**：承认「自身记忆块非空」为前置（改门的 (e) 留"导演链重构"另批）。
      //   有锚却无自身记忆块 ⇒ 本段整段不渲，但**降级不静默**：`记忆-降级 链=导演 原因=无自身记忆块 弃=N`。
      //   ★标准链不同解：用干净位（`:1519 后 / :1523 前`）⇒ 无自身记忆块时标准链**仍出段**。
      //   ★探针位置在 selfBeads 闸**外**、角色循环**内** ⇒ 正好覆盖"有锚但门未开"这一格。
      if (!(p.perception?.selfBeads?.length) && Array.isArray(p.perception?.rememberedAnchors) && p.perception.rememberedAnchors.length) {
        try {
          const { probe } = require('../utils/probeLogger');
          const dropped = __memorySeg.countRenderable(p.perception.rememberedAnchors, {
            suppressOpening: __memorySeg.hasPrologueSection(worldLayer)
          });
          probe('记忆-降级',
            `链=导演 角色=${p.characterName || p.characterId || '-'} 原因=无自身记忆块 弃=${dropped}`);
        } catch (_) { /* 埋点静默 */ }
      }
      // 场景通道（TD-P39P2 故地重游）：当前场景的共享珠客观记忆 + 近日珠
      // 2026-09-17 F-a：每珠带时间括注（X月X日·辰名·今日/昨日/N日前）——旧事的时间锚（同案）
      // ★R2（2026-10-22）：同一颗 scene 珠若已进 `[场景触发]`（sceneExperiences），
      //   不再重复进「此地旧事」；按 entryId 去重，旧数据无 entryId 时用同文 summary 兜底。
      //   只做渲染层同珠去重，不改召回、不改 eventType 语义。
      if (p.perception?.sceneBeads?.length) {
        const usedExpIds = new Set();
        const usedExpSummaries = new Set();
        for (const e of (sceneExperiences?.experiences || [])) {
          if (!e) continue;
          if (e.entryId) usedExpIds.add(String(e.entryId));
          const s = String(e.summary || '').trim();
          if (s) usedExpSummaries.add(s);
        }
        const oldNewsBeads = p.perception.sceneBeads.filter(b => {
          const id = String((b && (b.entryId || b.beadId)) || '');
          const s = String((b && b.summary) || '').trim();
          return !(id && usedExpIds.has(id)) && !(s && usedExpSummaries.has(s));
        });
        // ★Q6 / PR-14（令 B P2-3·2026-10-22 定音）：三面同源**只登记、不强行合并**。
        //   面 = 此地旧事（sceneBeads）/ 场景触发（sceneExperiences）/ 她的记忆（selfBeads）；
        //   以 entryId 交集计数，留探针 `场景旧事-三面同源`，不改渲染/不改召回。
        try {
          const idOf = (b) => String((b && (b.entryId || b.beadId)) || '');
          const oldIds = new Set(p.perception.sceneBeads.map(idOf).filter(Boolean));
          const expIds = new Set((sceneExperiences?.experiences || []).map(e => String(e?.entryId || '')).filter(Boolean));
          const memIds = new Set((p.perception.selfBeads || []).map(idOf).filter(Boolean));
          const inter = (a, b) => { const out = []; for (const x of a) if (b.has(x)) out.push(x); return out; };
          const oe = inter(oldIds, expIds);
          const om = inter(oldIds, memIds);
          const em = inter(expIds, memIds);
          if (oe.length || om.length || em.length) {
            const { probe } = require('../utils/probeLogger');
            const sample = [...oe, ...om, ...em].slice(0, 3).join(',');
            probe('场景旧事-三面同源', `角色=${p.characterName || p.characterId || '?'}`
              + ` 旧事(前R2)=${oldIds.size} 触发=${expIds.size} 记忆=${memIds.size}`
              + ` 旧×触=${oe.length} 旧×记=${om.length} 触×记=${em.length} 样本=${sample || '-'}`);
          }
        } catch (_) { /* 埋点静默：只登记，不阻断渲染 */ }
        if (oldNewsBeads.length) {
          // ★R1（2026-10-22）：300 字预算改为**整行装填**，不再 `substring(0,300)` 切半句；
          //   超预算的整条略去并留 `…`，首条允许超预算（不丢唯一旧事）。
          const OLD_NEWS_RENDER_BUDGET = 300;
          const oldNewsItems = [];
          let oldNewsUsed = 0;
          let oldNewsDropped = 0;
          // ★TD-20261228-VOICE-TIMESEQ-2：分句级去重——第一支 L1 对话共享珠与第二支 `degraded_scene_day_*`
          //   （把同一批 L1 珠按天拼接的降级摘要）会在 `oldNewsBeads` 内重叠，原只按 entryId 对 `sceneExperiences` 去重拦不住。
          //   按 `；` 拆句去重：已出过的句段不再重印，整句被吃空的条目直接不出（不丢唯一信息、不占预算）。
          const seenNewsSegs = new Set();
          // ★TD-20261228-VOICE-TIMESEQ-2 追补：去重键剥离「X先开口：」说话人前缀——否则同一句的「叶孤寒先开口：…」（改名后）
          //   与降级摘要里未改名的「她先开口：…」会被当成两句并排重印；先出现者（首支 L1 真名版）优先保留。
          const newsSegKey = (s) => s.replace(/^[^：]{1,16}先开口：/, '先开口:');
          for (const b of oldNewsBeads) {
            const tl = ScriptwriterAgent._formatSceneTimeLabel(b.spacetime, sceneContext?.gameTime);
            // ★TD-20261116-VR-RENDER（批③·雷裁甲案·WATCH-20261116-SCENEMAP 面③-③）：
            //   名册（月珠 metadata.visitRegister）透出到渲染面——月珠条目尾附注「（本月造访：…）」；
            //   **不新开段**（S-23 锚点不变）；visitors ≤5 截断（最坏形态坊市 3-4 人·实测 +11~12 字/珠）；
            //   附注长度计入 `add`（**条目整体参与整行预算**——名册与条目同去留·不截半句）。
            const vrVisitors = (b.visitRegister && Array.isArray(b.visitRegister.visitors)) ? b.visitRegister.visitors : [];
            const vrNote = vrVisitors.length
              ? `（本月造访：${vrVisitors.slice(0, 5).map(v => `${v.name}×${v.count}`).join('·')}）`
              : '';
            const segs = String(b.summary || '').split('；').map(s => s.trim()).filter(Boolean);
            const keptSegs = segs.filter(s => {
              const k = newsSegKey(s);
              if (seenNewsSegs.has(k)) return false;
              seenNewsSegs.add(k);
              return true;
            });
            if (!keptSegs.length) continue;   // 整句均为已出片段 ⇒ 不重复占行、不计 dropped
            const item = (tl ? `（${tl}）` : '') + keptSegs.join('；') + vrNote;
            const add = item.length + (oldNewsItems.length ? 1 : 0);
            if (oldNewsItems.length > 0 && oldNewsUsed + add > OLD_NEWS_RENDER_BUDGET) {
              oldNewsDropped += 1;
              continue;
            }
            oldNewsItems.push(item);
            oldNewsUsed += add;
          }
          if (oldNewsItems.length) {
            lines.push(`  此地旧事：${oldNewsItems.join('；')}${oldNewsDropped ? '…' : ''}`);
          }
          if (oldNewsDropped > 0) {
            try {
              const { probe } = require('../utils/probeLogger');
              probe('旧事-整行预算', `角色=${p.characterName || p.characterId || '?'} 收=${oldNewsItems.length} 弃=${oldNewsDropped} 字=${oldNewsUsed}/${OLD_NEWS_RENDER_BUDGET}`);
            } catch (_) { /* 埋点静默 */ }
          }
        }
        try {
          const { probe } = require('../utils/probeLogger');
          const dropped = p.perception.sceneBeads.length - oldNewsBeads.length;
          if (dropped > 0) probe('场景旧事-同珠去重', `角色=${p.characterName || p.characterId || '?'} 收=${oldNewsBeads.length} 去重=${dropped}`);
        } catch (_) { /* 埋点静默 */ }
      }
      // 她的来路（TD-QIANLONG-A V6·导演面·2026-08-31）：过去态珠串+指称——perception 单口搭车
      // （M2：CharacterAgent.perceive 生产），无珠零行（条件段）；条目 `  · ` 前缀与她的记忆 `  - [` 可区分
      // （防串计·135 清单 §6.4 同源纪律）；两空格缩进对齐 `formatMemoryGalleryLines` 她的记忆段位（原 :340·今 :417-418）。
      // TD-QIANLONG-EMB-3（2026-09-03 雷定音·导演面血肉缺失）：此前只渲染 b.summary 不渲染 b.flesh——
      // 导演面【她的来路】丢了"标题+血肉"两段式中的血肉（对照 CharacterAgent:466 标准面两段式）。补上：
      // 有 flesh（顶层 string 真肉·事件珠与有内容框架珠同）→ 换行缩进正文；仅骨架珠（flesh 空）→ 只标题。
      // TD-QIANLONG-YAOFACE-A（2026-09-06 雷定音·九为色·触及之爻+显影）：对齐普通经历珠
      // dialoguePromptBuilder:1289 "X爻·卦—summary"——只事件珠有 yaoAnchor.position / yaoChange.postManifest
      // 才出"（触及·X爻·显影：…）"行；框架珠爻色层空→零行。导演面·四渲染面之一。
      if (p.perception?.qianlongRoad?.length) {
        try { require('../utils/promptSourceTrace').logPromptSource({ saveId, gameId, characterId: p.characterId, surface: 'director', section: 'her_road', source: 'recall.qianlongRoad', beads: p.perception.qianlongRoad }); } catch (_) { /* 追踪静默 */ }
        // ★TD-INTELSPREAD-T2：告知注入观测（恒打含 0）——听说行进导演面 prompt 的可验证计数
        try {
          const { probe } = require('../utils/probeLogger');
          const road = p.perception.qianlongRoad;
          probe('告知-注入', `面=导演 角色=${p.characterName || p.characterId || '?'} 来路行数=${road.length} 听说行=${road.filter(x => x && x.source === 'told').length}`);
        } catch (_) { /* 探针静默 */ }
        lines.push('  来路：');
        for (const b of p.perception.qianlongRoad) {
          lines.push(`  · ${require('./qianlongRoadService').roadItemPrefix(b)}${require('./qianlongRoadService').formatRoadLayerTag(b)}·${b.summary}${require('./qianlongRoadService').toldSourceNote(b)}${require('./qianlongRoadService').roadRelationNote(b)}${(b.flesh && String(b.flesh).trim())
            ? `\n      ${String(b.flesh).replace(/\n/g, '\n      ')}`
            : ''}${(b.yaoAnchor && typeof b.yaoAnchor.position === 'number')
              ? `\n      （触及·${b.yaoAnchor.name || ('第' + (b.yaoAnchor.position + 1) + '爻')}·显影：${String((b.yaoChange && b.yaoChange.postManifest) || '').replace(/\n/g, '\n      ') || '——'}）`
              : ''}`);
        }
      }
      // ★TD-PLAYERGUARD2 P2-6（2026-09-12 小地道）：**玩家的来路**（导演面）——NPC 也能"感知"玩家角色的过去。
      //   整段走**单模板** `qianlongRoadService.buildPlayerRoadBlock`（与感知面 P2-6 同一模板·判例㉑）；
      //   无玩家珠 ⇒ 空串 ⇒ 一段不落（**差异只在新增内容**·既有行逐字不变）。
      //   ★P3 去重（小天道 2026-09-12）：本 prompt 的世界层**已**出该段时（`playerRoadFromWorldLayer`）
      //     跳过——否则同段在本条 prompt 里出现 N+1 份（见上方 P3 注记）。
      if (!playerRoadFromWorldLayer && p.perception?.crossBeads?.length) {
        const playerRoadBlock = require('./qianlongRoadService').buildPlayerRoadBlock({ beads: p.perception.crossBeads });
        if (playerRoadBlock) lines.push(playerRoadBlock);
      }
      lines.push('');
    }
    // ★TD-20260926-COGGATE：身份纪律硬约束行（【角色感知】**段尾**——★**不进【导演指令】编号序列**
    //   （rain-mystery-weather 位次锚：时态锚条目必须在【导演指令】段内第 5 条之后，本行在其外）·禁【】）
    //   ★TD-20261003-NAMEECONOMY（§八.4）：条件函数化——乙闸在场（playerRenown 已判）时追加玩家侧半句
    if (_cogMatched > 0) {
      lines.push(_identityDisciplineLine(!!playerRenown));
      lines.push('');
    }

    // ★★P2B2-FIX S-1：**收束轮机器锚**（头行「第N息/共M息 · 本幕收束」+ 契约明说"决了就写块"）。
    //   病（INV-20261213-STAY-MATERIAL §一 H-1）：封珠轮 prompt 只写「〔展开中·8息〕」——无上限、无"封珠"字样，
    //   而契约要求 AI 判"这一轮是不是本幕收束" ⇒ 她只能猜（第 5 息早块、第 9 息无块都是这条的代价）。
    //   药：头行改 `〔展开中·第N息/共M息〕`、收束轮追加 `本幕收束`；判据 = **既有** `isAtDialogueCeiling`
    //   （不新造"第几息"算法）。★`DIALOGUE_STAY=off` ⇒ 本块不执行 ⇒ 头行/契约**逐字旧文本**（回滚线不变）。
    let stayHeadRound = null;
    try {
      // ★用局部变量而非字面 `withDirectorClaims === true`：本文件下方【输出格式契约】的链门是全仓
      //   唯一"给对话链追加机器块契约"的判据点（旧锚 b2-10 按首次出现切片定位，保持它仍是首个）。
      const withClaimsForStay = withDirectorClaims === true;
      if (withClaimsForStay) {
        if (StayMarker.isEnabled()) {
          if (stayPrompt && Number.isFinite(Number(stayPrompt.roundIndex))) {
            stayHeadRound = {
              roundIndex: Number(stayPrompt.roundIndex),
              maxRounds: Number.isFinite(Number(stayPrompt.maxRounds)) ? Number(stayPrompt.maxRounds) : 9,
              sealed: stayPrompt.isSealRound === true,
              // ★★MANUALCLOSE（W-2）：收束来源（B3 起 `player_end` = 玩家主动结束对话，不是"起身告辞"）；缺省 null ⇒ 旧文本逐字
              sealOrigin: stayPrompt.sealOrigin == null ? null : String(stayPrompt.sealOrigin)
            };
          } else if (sceneDialogueAgg?.beads?.length) {
            // 兜底（直调 `_buildScriptPrompt` 的调用方不传 stayPrompt）：取最后一颗**展开中**的珠
            let openBead = null;
            for (const b of sceneDialogueAgg.beads) if (b.phase !== DIALOGUE_PHASE.CLOSED) openBead = b;
            if (openBead) {
              const ceiling = require('./dialogueBeadService').isAtDialogueCeiling(openBead.roundCount, openBead.maxRounds);
              stayHeadRound = { roundIndex: ceiling.roundIndex, maxRounds: ceiling.maxRounds, sealed: ceiling.sealed };
            }
          }
        }
      }
    } catch (_) { stayHeadRound = null; }

    // 【当前对话息序】（TD-YAOENGINE-CONTEXT-AGG，2026-08-27 雷定音 Q1/Q5 · ★SURGE-20260920-B1 refine）：
    // 聚合单位从「场景」改「当前对话流」（DESIGN-20260920-CONTINUITY-WINDOW A案·雷定音 2026-09-20）——
    // 只拼时空邻接（辰距≤2时辰）的对话珠，流外历史由凝练召回链承担（时空重叠缺陷修复：
    // 数日前的息原文不再冒充当前对话上下文）。Q5 保留：按珠分组（〔已封珠·N息〕/〔展开中·N息〕，
    // 封珠语义可见，各珠计数独立）。
    // 截断自提示（Q1「出问题自提示」·★SURGE-20260920-B2）：页脚两端同为「息=round」单位，
    // 超用户上限时明示；截断以珠为原子不拆轮。
    if (sceneDialogueAgg?.beads?.length) {
      // WC2 疆域归属行（TD-TERRITORY-WC2 D2：无归属零行；段头前一行=M-4 有珠才镜，无珠整个 if 不进入）
      if (sceneDialogueAgg.territoryLine) lines.push(sceneDialogueAgg.territoryLine);
      // 地理包含链行（TD-HUANGJI-GEO V3：段头前一行=M-4 有珠才镜；疆域行+地理行成对出列·地理行在疆域行后；
      //   geoLine='' 时零行不占位=消费侧降级语义同构）
      if (sceneDialogueAgg.geoLine) lines.push(sceneDialogueAgg.geoLine);
      // ★SURGE-20260920-B1 段名随语义改（D4 定音）：旧【本场景息序】暗示场景全史，新名锁定「当前对话流」口径
      lines.push('【当前对话息序】—— 当前对话流连续上下文（流内跨珠拼接，各珠计数独立）');
      // ★B-5/M1（2026-10-29）：阴性证据——**每次渲染都记一行快照**（剔除=0 也记），与条件针并存。
      let snapSegs = 0;
      let snapDropped = 0;
      const snapNames = [];
      for (const bead of sceneDialogueAgg.beads) {
        if (bead.phase === DIALOGUE_PHASE.CLOSED) {
          lines.push(`〔已封珠·${bead.roundCount}息〕`);
        } else if (stayHeadRound) {
          // ★S-1：机器锚 —— `第N息/共M息`（本轮=roundCount+1，既有封顶判据算出）；收束轮追加 `本幕收束`
          // ★★MANUALCLOSE：收束来源 = 玩家主动收束（B3 起语义，不是"起身"）⇒ 追加 `·来源=player_end`（可 grep；缺省不出）
          lines.push(`〔展开中·第${stayHeadRound.roundIndex}息/共${stayHeadRound.maxRounds}息${stayHeadRound.sealed ? '·本幕收束' : ''}${stayHeadRound.sealed && stayHeadRound.sealOrigin === 'player_end' ? '·来源=player_end' : ''}〕`);
        } else {
          lines.push(`〔展开中·${bead.roundCount}息〕`);
        }
        const filtered = this._filterSegmentsByPresent(bead.segments, characterPerceptions);
        if (filtered.dropped > 0 || filtered.empty) {
          try {
            require('../utils/probeLogger').probe('在场-息序-剔除',
              `珠=${String(bead.beadId || '').slice(-8)} 剔除=${filtered.dropped} 名=${filtered.empty ? '空名单跳过' : filtered.droppedNames.join('/')}`);
          } catch (_) { /* 埋点静默 */ }
        }
        snapSegs += filtered.kept.length;
        snapDropped += filtered.dropped;
        if (filtered.droppedNames.length) snapNames.push(...filtered.droppedNames);
        for (const seg of filtered.kept) {
          lines.push(`${seg.speakerName || seg.speakerId}: ${seg.text}`);
        }
      }
      try {
        require('../utils/probeLogger').probe('在场-息序-快照',
          `珠数=${sceneDialogueAgg.beads.length} 段数=${snapSegs} 剔除=${snapDropped} 名=${snapNames.length ? snapNames.join('/' ) : '-'}`);
      } catch (_) { /* 埋点静默 */ }
      if (sceneDialogueAgg.truncated) {
        lines.push(`（息序已截断：超出上限，仅显示最近 ${sceneDialogueAgg.returnedRounds} 息 / 共 ${sceneDialogueAgg.totalRounds} 息）`);
      }
      lines.push('');
    }

    // 【跨角色共鸣】
    if (crossResonance.length) {
      lines.push('【跨角色共鸣】');
      for (const c of crossResonance) {
        // YAO-DIR-EMOTION-C（2026-08-24 雷定调「给数据没给鼓点节拍」）：
    // 旧文「不必点破，让它渗进氛围」= 每场必现的隐喻化诱导源（AI 学到「不必点破」→ 全员隐喻打太极）。
    // 平衡写法：含蓄可以，但情绪真实度优先——隐喻服务情感，不替代情感。
    lines.push(`${c.charA}（${c.hexA}）与 ${c.charB}（${c.hexB}）互为错卦——阴阳全反，如镜相对。两人同处时，暗处有一层说不清的牵引与不安：可含蓄呈现，但情绪要有真实度——隐喻服务于情感，不替代情感。`);
      }
      lines.push('');
    }

    // 【角色生活】（B3 · TD-20261127-ACTORLIFE §十二.2-B：只留「来路」一行）
    //
    // ★B3 语义分家：
    //   · **来路**（`arrivalHints`，由 SharedContextBuilder._buildArrivalHints 产）——
    //     在场角色**只出这一行**「近程：{summary}」，且每角色每次入场一次；
    //   · **旧观外生活**（movements/couplings/activities）——B3 起**不再进在场导演**：
    //     08-17 扩展的「行事/缘遇」只留给未来 Q5「不在场背景层」（`present:false` 才渲染）。
    // 门 = `hasArrivalHints`，与审计 S-17 cond **同构**（不得"哨点报有、段不出"）。
    // `p.present === false` 旧 life 分支**保留**（未来 Q5 契约；当前无生产方，单测钉住）。
    const hasArrivalHints = characterPerceptions.some(p => p.arrivalHints?.summary);
    const hasLegacyOffstageLife = characterPerceptions.some(p =>
      p.present === false &&
      (p.offstageHints?.movements?.length || p.offstageHints?.couplings?.length || p.offstageHints?.activities?.length));
    if (hasArrivalHints || hasLegacyOffstageLife) {
      lines.push('【角色生活】—— 各自的来路');
      for (const p of characterPerceptions) {
        // B3①：来路只给导演——每角色只出「近程」一行
        if (p.arrivalHints?.summary) {
          lines.push(`◆ ${p.characterName}`);
          lines.push(`  近程：${p.arrivalHints.summary}`);
          continue;
        }
        // 未来 Q5：不在场层的旧观外生活（`present:false`；当前无生产方，不在场导演面未接）
        if (p.present !== false) continue;
        const oh = p.offstageHints;
        if (!oh || (!oh.movements?.length && !oh.couplings?.length && !oh.activities?.length)) continue;
        lines.push(`◆ ${p.characterName}`);
        for (const m of oh.movements || []) {
          lines.push(`  近程：${m}`);
        }
        for (const c of oh.couplings || []) {
          lines.push(`  缘遇：与 ${c.with} — ${c.what}`);
        }
        for (const a of oh.activities || []) {
          lines.push(`  行事：${a.summary || `正在${a.activity}`}`);
        }
      }
      lines.push('');
    }

    // 【冷层场景记忆】（TD-P6C：错卦对 + 冷层珠子同时存在时注入）
    if (coldSceneMemory) {
      lines.push(coldSceneMemory);
      lines.push('');
    }

    // 【玩家】（2026-08-03 修复：剧本师 Prompt 缺玩家身份——AI 不知玩家是谁，
    // 向在场角色借姓喊「陆师兄」。给导演明确的玩家身份锚点；同日扩充：
    // 基础身份 + 形貌 + 用户自定义设定文本，对齐标准路径 generatePrompt 的覆盖面）
    if (playerCharacter && (playerCharacter.name || playerCharacter.characterName)) {
      const pName = playerCharacter.characterName || playerCharacter.name;
      const pHex = playerCharacter.congenital?.hexagram?.name || '';
      // M-1（TD-20260918-BATCHM）：此链的 `playerCharacter` 来自 CharacterService.getUserCharacter
      //   ⇒ 可能是 UC 文档/存档副本（对象形）且**不经过** `normalizeCharacterData` ⇒ 必须就地取归一值
      //   （否则 `修为：[object Object]`；★用 `_realm && …` 而非 `cultivation && …`——空 realm 不得漏出"修为"二字）
      const _realm = normalizeCultivation(playerCharacter.cultivation).realm;
      const identity = [
        playerCharacter.title, genderShort(playerCharacter.gender), playerCharacter.age && `${playerCharacter.age}岁`,
        playerCharacter.race, playerCharacter.origin && `出身${playerCharacter.origin}`,
        _realm && `修为${_realm}`
      ].filter(Boolean).join('，');
      lines.push(`【玩家】${pName}${pHex ? `（本命卦：${pHex}）` : ''}`);
      if (identity) lines.push(`身份：${identity}`);
      // 形貌/人设（schema 无顶层 description 字段，只有 core.description）
      const pDesc = (playerCharacter.core?.description || '').trim();
      if (pDesc) lines.push(`形貌：${pDesc}`);
      // 用户自定义补充设定（≤3000 字，完整注入不截断——「要完整数据」原则）
      const pPrompt = (playerCharacter.prompt || '').trim();
      if (pPrompt) lines.push(`设定：${pPrompt}`);
      lines.push(`称呼规则：角色对玩家的称呼必须基于「${pName}」——不得向在场角色借姓或臆造称呼。`);
      // ★TD-20261003-NAMEECONOMY（N-4 乙闸·【玩家之名】注记）：renown+arrived ⇒ 名动一方；
      //   否则 ⇒ 来历未知；null ⇒ 零行（缺省诚实）。文案单源 playerRenownNote（全角括号·禁【】·禁手抄）。
      const _prNote = playerRenownNote(playerRenown);
      if (_prNote) lines.push(_prNote);
      lines.push('');
    }

    // 【玩家输入】
    lines.push(`【玩家输入】${playerMessage}`);
    lines.push('');

    // YAO-DIR-EMOTION-B（2026-08-24 雷定调「给数据没给鼓点节拍」）：本场节拍段（锣鼓经当前拍）——
    // 剧本师此前只给素材（感知块/记忆/账本），没给谱：导演指令纯流程、无节拍引导 → 导演即兴=全员隐喻打哈哈。
    // 零 AI 规则：①点名识别（玩家话头点名谁=本场拍点主角）②被点名者必须接拍（正面回应）③每轮话头定位戏剧功能
    // YAO-DIR-EMOTION-B2（2026-08-24 雷定音「点名人称兜底有用，先做+备注+埋点」）：
    // ①名字点名（专门来找X / X，你…）②人称兜底：在场仅 1 人且话头含「你」→ 默认点名=她
    // （单人场话头「我不怕你跑」无名字但明显对她说——08-24 09:27 实证）
    const _beatTargets = [];
    let _beatMode = 'none';
    const _all = characterPerceptions || [];
    for (const p of _all) {
      const nm = p.characterName || '';
      // 点名识别增强（2026-08-25 雷「银蕊抢话」钓出——话头「我是苍雪的跟屁虫」旧正则漏检）：
      // ①所属式 X的/语境指向(的向对给想抱亲搂唤念惦记)X ②**短名=character.keys**（雷维护的权威短名：苍雪/雪儿/寒雪剑仙——
      // 玩家称呼惯例；CharacterAgent 透出 nameAliases）③尾两字兜底（无 keys 时）
      const keyAliases = Array.isArray(p.nameAliases) ? p.nameAliases.filter(Boolean) : [];
      const alias = nm.length > 2 ? nm.slice(-2) : nm;
      const nameCands = [...new Set([nm, ...keyAliases, alias])];
      const beatRe = new RegExp('(专门|就是|特意|特地|专程)[^。？！]{0,8}?(找|寻|见|喊|叫|点)(' + nameCands.join('|') + ')|(' + nameCands.join('|') + ')[，,、\\s][^。？！]{0,12}?(你|我)|(的|向|对|给|想|抱|亲|搂|唤|念|惦记)(' + nameCands.join('|') + ')|(' + nameCands.join('|') + ')的');
      if (nm && beatRe.test(playerMessage || '')) {
        _beatTargets.push(nm);
        _beatMode = 'name';
      }
    }
    if (!_beatTargets.length && _all.length === 1 && /你/.test(playerMessage || '')) {
      const only = _all[0].characterName || '';
      if (only) { _beatTargets.push(only); _beatMode = 'pronoun'; }
    }
    // 埋点（雷定音：识别结果可见化）
    try {
      const { probe } = require('../utils/probeLogger');
      probe('节拍-识别', '模式=' + (_beatMode === 'name' ? '名字点名' : _beatMode === 'pronoun' ? '人称兜底(在场1人+你)' : '未命中') + ' 目标=' + (_beatTargets.join('、') || '-') + ' 在场=' + _all.length);
    } catch (_) { /* 埋点静默 */ }
    lines.push('【本场节拍】—— 锣鼓经当前拍（这轮话头的戏剧功能）');
    if (_beatTargets.length) {
      lines.push(`  · 玩家这轮话头点名了：${_beatTargets.join('、')}（识别方式：${_beatMode === 'name' ? '名字点名' : '人称兜底——话头含「你」且仅该角色在场'}）——这是「叫头」：被点名的角色必须正面接拍（回应玩家的话，可含蓄但必须是回应，不能只打隐喻擦边）；各角色的此刻/心意情绪要外化到对话与动作中。`);
    } else {
      lines.push(`  · 本轮话头没有点名——是氛围推进拍：谁的情绪被这轮话头触动（感知块「此刻」情绪浓度高者），就给谁戏份与直接回应。`);
    }
    lines.push('  · 每个角色被这轮话头触碰到的情绪（见感知块此刻/心意/内心）都要有落点——落在对话、动作或沉默里，避免全员用隐喻回避。');
    lines.push('');
    // 【导演指令】
    lines.push('【导演指令】');
    // 会典72 三分级（2026-08-25 雷定音结构性强化）：L3 硬性约束（玩家边界/引语格式/在场纪律）总声明——
    // 违反将导致解析失败（发言丢失）与玩家出戏——优先级高于叙事自由度。
    lines.push('0. 【体系级硬性】以下约束（5/7.5/8/8.5 条）违反将导致解析失败（发言丢失）与玩家出戏——优先级高于一切叙事自由度，必须无条件遵守：');
    lines.push('1. 判断这次对话中，哪些角色值得发言（不必所有角色都发言）');
    lines.push('2. 决定发言顺序和节奏');
    lines.push('3. 如果有跨角色错卦共振，在叙事中自然体现"隐隐不安"的氛围（不直接说"错卦"）');
    // QMZ-20260815-001（QMZ-011 导演变体）：输出仅含环境描写与在场 NPC 对话——
    // 玩家的台词由玩家自己在游戏内输入，导演不得替玩家发言，也不得回显/复述【玩家输入】原文
    lines.push('4. 输出最终叙事文本——仅包含环境描写与在场 NPC 角色的对话、动作描写，对话请明确标注角色名称；玩家的台词由玩家自己在游戏内输入，导演不得替玩家发言，也不得回显或复述【玩家输入】原文');
    // 2026-08-24 雷定音「堵不如疏」（银蕊乱入案例：AI 拉重要 NPC 缓冲擦边，但其内心感知剧本师未提供）：
    // 堵不住 AI 拉人——疏通：允许一次性路人缓冲（擦边场景第三方见证降直写强度），
    // 禁止拉名单外**有名有姓的重要 NPC**（过往共事者如银蕊/轩辕）——他们的内心剧本师未提供，
    // 硬拉=AI 编造其内心，污染角色一致性（拉人必须自洽=需要她突然在场的详细思考，拿不到就给路人）。
    lines.push('5. 在场纪律：本幕在场者=【角色感知】段列出的角色（他们的内心有感知数据支撑）。名单外的有名有姓重要 NPC（如过往共事者/核心角色）不得被拉入本幕——他们的内心剧本师未提供，硬拉会编造其内心、污染角色一致性，且**点出核心角色名字会出戏**（名单外任何有名有姓者即使身份贴合也不得点名上场）；若场景需要缓冲/见证/点缀（如亲密场景的第三方），**使用泛化身份**——「侍女」「弟子」「守门人」「过路者」等无名小角色——一用即走，不赋予内心、不留名、不参与剧情核心。私密互动场景，这类旁观者应自然退场（添完茶带门出去），不得在场见证亲密。');
    // 98-雨谜 刀C（2026-08-30）：导演时态锚——记忆雨/雪与当前天象去歧义。
    // 98 档针4 第三可能坐实：独白链此前零天气锚，AI 把 1月2日 的真实雨写成当下心理，
    // 经凝练回注每轮 prompt → 导演接写雨 → 循环放大（雨字 1→13）。历史珠不清洗（真实历史），
    // 靠本时态锚+刀A 天气锚区分「记忆中的雨」与「此刻的雨」。
    // 措辞纪律：不直呼「她的记忆/此地旧事」等段落锚原名（p39 契约负断言面——
    // 渲染门「无则不渲染」不得被指令散文击穿），以类别词指称记忆段。
    lines.push('6. 时态锚：【场景】段的天象/天气为当前实况——当前天象一律以该段为准；角色记忆（各记忆段、旧事段、方才内心段）中的雨/雪为过去之事，不得作为当前天象续写');
    // 2026-09-17 F-b（同案）：时间锚条款——往事指称以括注为准·同日不得称昨日/前日·禁为对仗改事实
    // （措辞纪律：不直呼段落锚原名——以「往事场景」类别词指称）
    lines.push('6.5 时间锚：往事场景中场景名后的括注为该事发生的游戏时间——指称往事一律以括注为准；同日之事不得称「昨日/前日」，昨日之事不得称「前日」；不得为对仗或修辞改动时间事实');
    if (_v2) {
      // ★TD-20261228-EMERGENCE-DIRECTOR：6.6 物件与凭据锚 + 6.7 内心不互通与台词归属（不动 0~6.5 既有行一字）
      lines.push('6.6 物件与凭据锚：台词中出现具体物件（食物/酒/礼品/凭证/兵器/信物）、盘查条件或先前约定时，须能在该角色的欲言、玩家输入或带日期的事实段中找到出处；无出处时不得凭空索要物件、设交易条件或捏造约定。场景职业设定（如哨卡盘查）只作氛围与动作背景，不自动构成对玩家的当下要求。');
      // ★A1（2026-12-31 雷定音 · ARCH-20261231-MONOLOGUE-ATTR §十四）：撤「神态可用于写台词」旧矛盾授权，
      //   使 6.7 与 733 行「非台词」尾标同向；保留 ED-1/ED-2 段首前缀与内心不互通/优先欲言余句，V1 不动。
      lines.push('6.7 内心不互通与台词归属：各角色的「欲言」「神态」只属于她本人（仅供她自己所用，其他角色不得据此读取其内心）：台词只以「欲言」为底本成句；「神态」仅作她的动作、神态与体感外化取材，严禁把「神态」里的心理原句或内心念头直接写进台词。其他角色只能对她已说出口的话和可见动作作反应，不得说出或做出明显读过她内心的表现。对话记录里她已说出口的话可以坚持、回避或收回，不自动等于世界规则已成立。你是编排者不是代笔作者——优先用她的欲言成句，不替她另起话题；她想沉默或只说半句时，允许用动作留白收住，不强行灌满台词。');
    }
    lines.push('');

    // ★甲案第 2 件（2027-01-01 · 去留叙事同源）：【去留素材】`stayPrompt.material` **只作判定器输入**，
    //   不再同推给导演——旧实现 `material`（含未核实原文地名/同场提示）与抹名后的 `fact` 同屏出现，
    //   架空了 `fact`「未中地名不得进正文」的安全闸（陆苍雪案例：fact 112 字无地名，导演仍从 material 抄了宗主大殿）。
    //   导演只收 `stayPrompt.fact`（程序核实后的去留事实段），确保叙事地名与兑现 sceneId 同源。
    if (withDirectorClaims === true && StayMarker.isEnabled() && stayPrompt) {
      if (stayPrompt.isSealRound === true) {
        const originNotice = StayMarker.buildSealOriginNotice(stayPrompt);
        if (originNotice) {
          lines.push(originNotice);
          lines.push('');
        }
        if (stayPrompt.fact) {
          lines.push(stayPrompt.fact);
          lines.push('');
        }
      }
    }
    // ★★P5J I-2：**收束轮【邀约判定素材】**（只在本轮有玩家邀约时给；`invitePrompt.material` 由
    //   `dialogueService._buildInviteMaterial` 在异步边界取数，单源文案 = `inviteAnswerMarker.buildMaterialBlock`）。
    //   ★gate 失败 ⇒ 调用方已置 material='' ⇒ 本段不落（D5：硬闸程序判、不进 AI）。
    if (withDirectorClaims === true && invitePrompt && invitePrompt.material) {
      lines.push(invitePrompt.material);
      lines.push('');
    }

    // 【输出格式契约】（TD-P8A · DEBT-22：角色发言必须可解析，否则 parseResponse 无法归属"谁在说"）
    lines.push('【输出格式契约】');
    lines.push('你必须以以下格式标注每个角色的发言：');
    lines.push('');
    lines.push('**角色名**：对话内容');
    lines.push('（旁白）');
    lines.push('');
    lines.push('规则：');
    lines.push('1. 每个角色的发言必须独占一个段落');
    lines.push('2. 必须使用"**角色名**：对话内容"的格式');
    lines.push('3. 旁白和氛围描写不要以角色发言的格式出现');
    lines.push('4. 如果某个角色本回合不发言，不需要提及该角色');
    // UX-001 / QMZ-20260813-009：补「人称/心理/边界」三约束——旁白人称混淆 + 心理直述 + 发言旁白混排
    lines.push('5. 旁白、动作、环境描写用第三人称，角色发言用第一人称（我）；旁白严禁用「我」');
    const _dirPronMap = buildPronounMappingLine({
      characters: (characterPerceptions || []).map(p => ({ name: p.characterName || p.name, gender: p.gender || p.perception?.gender })),
      player: playerCharacter ? { name: playerCharacter.name || playerCharacter.characterName, gender: playerCharacter.gender } : null
    });
    if (_dirPronMap) lines.push(`   ${_dirPronMap}`);
    lines.push('6. 角色的心理活动不要直述进旁白；内心的情绪与想法用对话或动作暗示，让读者自行体会');
    lines.push('7. 发言段（**角色名**：）只写对话内容，不要混入旁白或动作；旁白与动作单独成段');
    // GW-022 方案A：引语独立成段硬约束（导演路径同源缺陷）
    lines.push('7.5 【硬性】角色的每一句直接引语必须独立成段、以「**角色名**：」开头；严禁把角色的话以「某人说：『……』」形式嵌进旁白段——要说的话，让角色自己成段说；小说体引语即使能归属也会丢失动作连续性，视为不合格');
    // QMZ-20260815-001（QMZ-011 导演变体）：玩家边界——玩家的话只能由玩家自己说出；
    // 导演输出中不得出现玩家发言段（含裸文本回显玩家输入原文）；承接玩家的话用 NPC 回应，而非复述玩家台词
    lines.push('8. 玩家的话只能由玩家自己说出——导演输出中不得出现玩家发言段，也不得以裸文本回显或复述【玩家输入】原文；承接玩家的话时用 NPC 的回应，而非复述玩家台词');
    // 2026-08-24 雷实测「AI 代替玩家说话」钓出：AI 生成玩家台词（含「他开口说：『……』」小说体）——
    // 玩家是屏幕外的操作者，AI 不得生成玩家的台词/动作/内心；需要玩家反应时用旁白留白（如「他未语，只是掌心又紧了一分」）
    lines.push('8.5 【硬性】不得以任何形式生成玩家的台词、动作或内心（含小说体「他开口说：『……』」「他伸手……」「他想……」）——玩家的一切由玩家自己在游戏内输入；需要玩家反应时，用旁白留白收住，把话头递回给玩家');
    // ══════════════════════════════════════════════════════════════════════════════
    // ★★P2b-2 补正 #1（P3 F-1 / F-1b · lead 裁「invite 与 stay 一起修」）：
    //   **机器块契约只能给"有 Gate、有剥块"的链**。
    //   `_buildScriptPrompt` 被两条链共用：
    //     · 对话导演链（`dialogueService`，传 `withDirectorClaims:true`）——紧跟 claims gate
    //       + invite/stay 剥离 + `parseResponse`（机器块绝不进正文/segments/凝练素材）；
    //     · 移动叙事链（`movementScriptBuilder.js:364` **不传** ⇒ 缺省 false）——**无 Gate、无剥离器**
    //       （`movementNarrative._normalizeNarrative` 不认 `[[…]]`）⇒ 契约进 prompt 就是纯污染。
    //   ⇒ 两段契约一律挂到**既有那条链判据** `withDirectorClaims === true` 上（判据语义逐字沿用
    //     下面 F-42 B5 注释："`movementScriptBuilder` 共用本方法但无 Gate/剥块 ⇒ 移动链不得注入"）。
    //   ★F-1b（V-14 遗留，本批顺手收）：`DIALOGUE_INVITE` **缺省 on**，旧写法让移动链**已在生产**吃进
    //     邀请块（无消费方 ⇒ 纯污染）；本轮与 stay 同门一起收掉。
    //   ★为什么不并进下面 F-42 那个 `if`：那个 `if` 还耦合 `DIRECTOR_CLAIMS !== 'off'`——
    //     并进去会让 `DIRECTOR_CLAIMS=off`（**含 NODE_ENV=test 缺省**）时**对话链**同时丢掉
    //     invite/stay 契约 ⇒ V-14 与 stay 被静默关掉。故此处只共用**本条链判据**，不共用它的开关条件。
    // ══════════════════════════════════════════════════════════════════════════════
    if (withDirectorClaims === true) {
      // ★V-14 乙案 件1（令 §二 件1）：【输出格式契约】段追加**同一段**邀请机器块窄接口契约——
      //   单源 = inviteMarker.buildPromptContract()（与 dialoguePromptBuilder 两处共用，防三处漂移）；
      //   `DIALOGUE_INVITE=off` ⇒ 整段不追加（逐字旧 Prompt）。★不动导演指令 0~8.5 条与 examples。
      // ★★V-25 W-3（TD-20261214-V25-INVITEFIX）：**有 `inviteAsk`（本轮玩家邀她，`invitePrompt` 在场）⇒
      //   **不注入 V-14 她邀你契约**（`[[INVITE_BEGIN]]`）——同轮只留 `INVITE_ANSWER` 判块契约；
      //   两块同轮 = 模型一个都没写（真机 V-25 因①）。无 `inviteAsk`（`invitePrompt` 缺省 null）⇒ 逐字旧文本。
      try {
        const InviteMarker = require('./inviteMarker');
        if (InviteMarker.isEnabled() && !invitePrompt) lines.push(InviteMarker.buildPromptContract());
      } catch (_) { /* 契约段失败不阻断：旧 Prompt 逐字保留 */ }
      // ★V-19 P2b-2 件 b2（令 §六 b2）：同段追加**同一段**去留决断窄接口契约——
      //   单源 = stayMarker.buildPromptContract()（与 dialoguePromptBuilder 两处共用，防三处漂移）；
      //   `DIALOGUE_STAY` kill(off/0/false) ⇒ 整段不追加（逐字旧 Prompt；缺省 on 即追加）。
      // ★★P2B2-FIX S-1：把"本轮是否收束轮"（`stayHeadRound.sealed`，既有封顶判据）告诉契约——
      //   收束轮明说「决了就写块」；非收束轮逐字旧契约。
      // ★★P5J I-1（导演链同段）→ ★★V-26 J2/J3（2026-12-14 定音）：**不再注入 `[[INVITE_ANSWER_*]]` 契约**
      //   （正文模型不保证出块）；判定已由 `inviteJudgeService` 独立先行 ⇒ 只注【邀约·已定】已知事实段
      //   （单源 = `inviteAnswerMarker.buildDecidedFactBlock`，明确"不要输出任何机器块"）。
      //   ★同样挂 `withDirectorClaims===true` 链门（移动链无剥离器，不得注入）。
      try {
        const InviteAnswer = require('./inviteAnswerMarker');
        if (InviteAnswer.isEnabled() && invitePrompt && invitePrompt.material) {
          const decidedFact = InviteAnswer.buildDecidedFactBlock(invitePrompt.judge || null);
          if (decidedFact) lines.push(decidedFact);
        }
      } catch (_) { /* 事实段失败不阻断：旧 Prompt 逐字保留 */ }
    }
    lines.push('');
    // 示例角色名动态化（2026-08-24 雷疑虑「代码会不会写死 NPC」审计钓出）：
    // 旧固定示例（林婉/陆苍雪）每场注入——新角色档会被示例名字引导串味。
    // 取在场角色前两名；无在场角色用占位「甲/乙」（格式示例不绑定具体角色）。
    const exNames = (characterPerceptions || []).map(p => p.characterName || '').filter(Boolean);
    const [exA, exB] = exNames.length >= 2 ? exNames : ['甲', '乙'];
    lines.push('示例：');
    // 保原有行锚（rain-mystery / director-claim-gate 位次与文本锚），并在其后扩一组动作+纯台词样板
    lines.push(`**${exA}**：你来了。`);
    lines.push(`（${exB}没有回答，只是把茶盏推近了些）`);
    lines.push(`**${exB}**：我知道。`);

    // ★★F-42 批7 · C-lite 甲案（2026-11-27）：事实声明契约（仅 DIRECTOR_CLAIMS !== 'off'）。
    //   · 位次 = Prompt 末尾：导演先按既有格式自由写正文，再按本契约补机器块；
    //   · B5（P3 返工）：**必须 withDirectorClaims===true**（仅 dialogueService 对话导演链传 true）——
    //     `movementScriptBuilder` 共用本方法但无 Gate/剥块 ⇒ 移动链不得注入（Prompt 逐字不变）；
    //   · off（含 NODE_ENV=test 缺省）⇒ 不追加，旧 Prompt 逐字不变（令 §八.1 / 施工件 B）；
    //   · 契约内容单源 = directorClaimGate.buildPromptContract()（本文件零手抄）。
    if (withDirectorClaims === true && DirectorClaimGate.resolveMode() !== 'off') {
      lines.push(DirectorClaimGate.buildPromptContract());
    }

    // ★TD-20261228-EMERGENCE-DIRECTOR 探针：契约版本与关键喂入计数（每次组装恒打一行·带组标便于 A/B 干净 log 核查）
    try {
      const _mainChar = (characterPerceptions || []).find(x => String(x.characterId || '') === String(mainDialogueCharacterId || '')) || characterPerceptions?.[0] || {};
      require('../utils/probeLogger').probe('导演-输入契约',
        `契约=${_v2 ? 'V2' : 'V1'} 角色=${_mainChar.characterName || mainDialogueCharacterId || '-'} 欲言数=${_v2DraftCount} 撤旧内心=${_v2MoodSuppressed} 物件锚=${_v2 ? 1 : 0} 精准补丁=${require('./emergenceContract').isPrecisePatchOn() ? 1 : 0}`);
    } catch (_) { /* 埋点静默 */ }

    return lines.join('\n');
  }
}

module.exports = ScriptwriterAgent;
// ★P6b A-1：导出保护常量（写死 3·不读 env）——供锚 Q3 直调与对账读取
module.exports.ACTION_MEMORY_PROTECT_MAX = ACTION_MEMORY_PROTECT_MAX;
