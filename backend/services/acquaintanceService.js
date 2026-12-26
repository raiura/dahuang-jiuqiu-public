/**
 * acquaintanceService — 玩家×NPC「相识判定」单入口（2026-09-24）
 *
 * 缘起（雷）：「现在角色有着缘相的这一环的设计，还补了一个相识的标签，我觉得这个相识的标签
 *   估计是个死代码。现在其实可以用上了。」
 *
 * 主窗口缘相指示器/关系标签的病（DEEPDIVE-20260818 §1.4 早已登记）：前端读
 *   `character.resonance ?? yuanxiang ?? 0.5`，后端**从不输出**这两个字段（全后端 grep 零命中）
 *   ⇒ 恒走默认值 ⇒ 标签恒「相识」= **假活展示**（不是死代码——缘相的干涉计算/Prompt 注入/
 *   观测台面板都是活的，死的只是主窗口这个显示层的**数据源**）。
 *
 * v0.3 判据（2026-09-24·雷定音收窄）：**标签 = 身份锚（"是不是第一次见面"），不是关系计**。
 *   相识 = **玩家亲历的相遇**，双通道：
 *     ① **对话通道**：该档 `dialogues.participants` 含该 NPC（说过话=见过面·对话记录为凭）；
 *     ② **亲历珠通道**：玩家珠串中提及该 NPC 的**非潜龙/非作者笔**珠子（游玩中产生的真实经历；
 *        ★潜龙珠/作者笔排除——"档案里有她的名字"≠"见过她"·雷实测抓获陆苍雪误判）。
 *        ★初见珠（N-0·source='first_meeting'·qianlong=false·落玩家珠串）天然落入本通道——
 *          「相识 = 初见珠 ∨ 对话 ∨ 亲历珠」零新增查询接通（TD-20260924-FIRSTMEET 回执已证）。
 *   两态输出：
 *   · 双通道皆 0 → **初见**（素未谋面——这是你们的第一面）
 *   · 任一 > 0   → **相识**（有过一面之缘）
 *   ★「陌路」退役（歧义：素未谋面 vs 形同陌路——后者是关系状态·只能由经历表达）；
 *   ★「知己」退役（对话段数≠交情——去数值化：相见恨晚/形同陌路/莫逆于心是**经历的裁决**，
 *     由 AI 从经历珠/爻变自行读出，不进枚举标签）。
 *
 * ★N-1 认知闸（TD-20260926-COGGATE·dingyined·雷「先开 N-1」）：三态认知判定 `getCognitionStates`
 *   · **批量形**：`resolvePlayerOwnerForSave` **只跑一次**·N 角色共享（P1 §五-⑧ 提示·
 *     照 SharedContextBuilder「一场 prompt 只查一次库」先例——scene 群像 N 角色预计算专用）；
 *   · 相识 = 复用既有计数面（`_countAcquaintanceEvidence` **内部共用·不重查**——
 *     getAcquaintance 与 getCognitionStates 同一计数实现，v0.3 消费面零回归）；
 *   · 闻名 = 未相识 ∧ `Faction.find({ gameId, leaderId: { $in } })` 命中
 *     （首领=世人皆知·雷定音最小闻名面；生产实证 leaderId=char_ 字符串·P1 §二）；
 *   · 皆无 ⇒ 初见；缺省诚实照旧：无 saveId / 无玩家指针 ⇒ 返回 **null**（整体）。
 *   · 认知注记文案单源（`cognitionNote` / `COGNITION_DISCIPLINE_LINE`）——
 *     渲染三面（standard scene/single·导演链）同文，禁各自手抄（判例㉑）。
 *     ★文案纪律（令 §八.4）：全角括号（）·**禁【】**（段界识别锚）·行尾追加（名字前禁插）。
 *
 * ★N-3 传播闸（TD-20261002-PROPAGATE·dingyined 2026-10-02·Q-3 定音）：闻名支（源②大势收录/源③作者钦定）
 *   加 `propagationService.hasArrived` 判定——该大势消息**已传到玩家当前位置** ⇒ 才给「闻名」；
 *   未到 ⇒ 落「初见」（探针源标签 `大势·未至`——未到而落初见的对账标注）。
 *   ★首领面（源①）**不过闸**（制度性闻名·"落星剑宗的宗主是谁"是宗门常识体系·不依赖消息刚传到）；
 *   ★缺省诚实（令 §八.3·判例㉓ 同族）：无玩家场景（UserSave 无/缺 worldState.currentLocation）⇒ 不过闸
 *   （传播是增强不是义务）——既有 mock 套件无 UserSave ⇒ 护栏短路 ⇒ 全绿零回归（令 §八.4 承重支）。
 *
 * 缺省诚实（判例㉓）：无 saveId / 存档无玩家角色指针 ⇒ **返回 null**（前端回落旧行为·不构造假值）。
 */
'use strict';

const ownerResolver = require('./ownerResolver');
const { toTotalYears } = require('../config/time-hierarchy');   // ★N-3：珠 spacetime → 年轴（权威唯一换算口）

/** N-1 三态枚举（四态模型 v1 落地——「初见/不知」合并为一态·令 §二） */
const COGNITION_STATES = ['初见', '相识', '闻名'];

/**
 * 认知注记文案（★单源——standard scene/single/导演链三面同文·禁手抄）。
 * 全角括号·禁【】（N-19 段界识别纪律）；行尾追加用（名字前禁插·presence-filter 子串锚）。
 */
const COGNITION_NOTE_BY_STATE = {
  '相识': '（与玩家：相识）',
  '闻名': '（与玩家：闻名·未谋面）',
  '初见': '（与玩家：初见·她不知玩家，玩家不知她名——她不会主动报真名）'
};

/**
 * 身份纪律硬约束行（段尾·**不进【导演指令】编号序列**——rain-mystery 位次锚·令 §八.3-⑥）
 */
const COGNITION_DISCIPLINE_LINE = '身份纪律：对玩家未相识者，不得让玩家视角知晓其真名；对方自报姓名后方可直呼。';

/**
 * ★N-2 闻名分级文案（TD-20260927-RENOWN §三·两级命名 = 具名闻名 / 称号闻名）——
 *   ★「具名」逐字 = N-1 原文（守锚案·P0 修订③）：与硬约束行「未相识者不得知晓真名」零字面冲突，
 *     且 C7/C8 两锚零改动。
 *   ★「称号」两支 = I-6 甲层原话场景（「听说过合欢宗有个狐仙侍卫，但不知道是谁」）：
 *     称号可称·名字不可称；**「不知其名」是内容，不是缺陷**。
 *   ★`factionTitle` 为空者**不得静默丢弃**（P0 修订⑨）⇒ 走「只闻其事」支。
 * 全角括号·禁【】（N-19 段界识别纪律）·行尾追加（名字前禁插·presence-filter 子串锚）。
 */
const RENOWN_NAMED_NOTE = COGNITION_NOTE_BY_STATE['闻名'];
function renownTitleNote(title) {
  const t = (title === undefined || title === null) ? '' : String(title).trim();
  return t
    ? `（与玩家：闻名·未谋面·只知其称号「${t}」·不知其名）`
    : '（与玩家：闻名·未谋面·只闻其事·不知其名）';
}

/**
 * 认知态 → 注记文案（未知态/空 ⇒ ''·调用方零注记）
 * @param {String|null} state - '初见'|'相识'|'闻名'
 * @param {Object} [detail] - ★N-2 可选第二参：`{level:'具名'|'称号', title}`（detail 通道 = Map 附加属性）
 *   ★第二参**必须可选**（`cognitionNote('闻名')` 现被 C 系锚与新调用点混用）；
 *   ★detail 缺失 / 非法 / 非「称号」级 ⇒ **退化为具名文案·不抛错**（N2-8 钉死·旧调用零改）。
 * @returns {String}
 */
function cognitionNote(state, detail) {
  if (state === '闻名') {
    const level = detail && typeof detail === 'object' ? detail.level : null;
    if (level === '称号') return renownTitleNote(detail.title);
    return RENOWN_NAMED_NOTE;
  }
  return COGNITION_NOTE_BY_STATE[state] || '';
}

/**
 * 相识判据计数面（★内部共用——getAcquaintance / getCognitionStates 同一实现·不重查）。
 * ① 对话通道 + ② 亲历珠通道（初见珠天然落本通道：source='first_meeting'·qianlong=false）。
 * @returns {Promise<{sharedBeads:Number, dialogues:Number}>}
 */
async function _countAcquaintanceEvidence({ gameId, saveId, playerOwnerId, characterId }) {
  const models = require('../models');
  const npcId = String(characterId);
  // ② 亲历珠通道（★排除潜龙/作者笔：qianlong 珠=过去态作者安排·不算"见过面"）
  const beadQuery = {
    saveId,
    ownerType: 'playerCharacter',
    ownerId: String(playerOwnerId),
    targetCharIds: npcId,
    qianlong: { $ne: true }
  };
  if (gameId) beadQuery.gameId = gameId;
  const [sharedBeads, dialogues] = await Promise.all([
    models.ChronicleV2.countDocuments(beadQuery),
    models.Dialogue.countDocuments({ saveId, participants: npcId })   // ① 对话通道（dialogues 按 saveId 隔离·participants=NPC 角色 id 数组）
  ]);
  return { sharedBeads, dialogues };
}

/**
 * @param {Object} p
 * @param {String} p.gameId
 * @param {String} p.saveId
 * @param {String} p.characterId - NPC 的 _id（dialogues.participants 与经历珠 targetCharIds 的存储形态）
 * @returns {Promise<{tag:'初见'|'相识', sharedBeads:Number, dialogues:Number}|null>} null=无法判定（前端回落）
 */
async function getAcquaintance({ gameId, saveId, characterId }) {
  if (!saveId || !characterId) return null;
  const player = await ownerResolver.resolvePlayerOwnerForSave({ saveId });
  if (!player) return null;
  // ★N-1：计数面抽为 `_countAcquaintanceEvidence` 内部共用（getCognitionStates 同源）——
  //   查询形状/双通道/两态裁决**逐字不动**（v0.3 消费面零回归·acquaintance-tag Q1~Q3 锚守护）
  const { sharedBeads, dialogues } = await _countAcquaintanceEvidence({
    gameId, saveId, playerOwnerId: player.ownerId, characterId
  });
  const tag = (sharedBeads === 0 && dialogues === 0) ? '初见' : '相识';   // v0.3 两态（身份锚·非关系计）
  return { tag, sharedBeads, dialogues };
}

/**
 * ★N-1 认知闸·批量三态判定（TD-20260926-COGGATE §三-甲 + §八.3-⑧）。
 * ★N-2 闻名判据 v0（TD-20260927-RENOWN §三·三源一闸）——**只扩闻名面**，函数名/返回形状/相识面不动：
 *   · 源① 首领面（N-1 既有·不动）`Faction.leaderId` 命中 ⇒ 闻名·**具名**；
 *   · 源② 大势收录面（新）本档世界层珠**四键** `{gameId, saveId, ownerType:'world', ownerId:'world'}`
 *     文本含其**全名**（长度 ≥2 字·精确子串·用名非 ID）⇒ `summary` 命中 = 具名 / 仅 `flesh` 命中 = 称号；
 *   · 源③ 作者钦定面（新）事件珠 `renown:true` ∧ `targetCharIds`/`ownerId` 指向其人（**用 id 不用名**）⇒ 具名。
 *   ★四键铁律（P1 §四-⑦）：必须带 `saveId`——只按 gameId 收窄实测扫 1491 颗且**跨档泄名**（破存档隔离·N2-9）。
 *   ★护栏纪律（P1 §六-①）：新源一律走 `typeof models.X.find === 'function'` 先例护栏——否则既有 mock
 *     （只有 `countDocuments`）会 TypeError 炸红 C1/C2/C3/C5/C6；★护栏**不得**成为"绿而无覆盖"的遮羞布
 *     ⇒ 新锚另立文件 `tests/renown-criteria.test.js`（自带完整 mock）。
 *   ★新源必须排在 `:129-133` null 短路之后（否则 C4「缺省诚实」必红）。
 *
 * @param {Object} p
 * @param {String} [p.gameId]
 * @param {String} p.saveId
 * @param {Array<String>} p.characterIds - NPC _id 列表
 * @returns {Promise<Map<String, '初见'|'相识'|'闻名'>|null>}
 *   Map<characterId(String), state>；无 saveId / 无玩家指针 / 空名单 ⇒ **null**（整体·缺省诚实）
 *   ★`detail` 走 **Map 附加属性**（P1 荐 (d)）：`map.details = Map<id, {level, title}>`——
 *     同一 Map 引用经 std 链/导演链透传 ⇒ 两条链自动随行·零透传改动·零额外查询。
 *
 * 探针 `认知闸-判定`：批量判定收尾恒打一根（档尾 6 位·相识=N 闻名=N 初见=N·**恒打含 0**·
 *   闻名者**用名非 ID** 且带**源**：`闻名者=名(首领)` / 多源并列 `(首领+大势)`）；短路 null（未判定）不打。
 */
async function getCognitionStates({ gameId, saveId, characterIds }) {
  if (!saveId || !Array.isArray(characterIds) || !characterIds.length) return null;
  const ids = [...new Set(characterIds.map((c) => String(c || '')).filter(Boolean))];
  if (!ids.length) return null;
  const player = await ownerResolver.resolvePlayerOwnerForSave({ saveId });   // ★玩家解析只跑一次（N 角色共享）
  if (!player) return null;
  const models = require('../models');

  // ① 相识面（复用计数面——初见珠 ∨ 对话 ∨ 亲历珠）
  const knownSet = new Set();
  await Promise.all(ids.map(async (npcId) => {
    const { sharedBeads, dialogues } = await _countAcquaintanceEvidence({
      gameId, saveId, playerOwnerId: player.ownerId, characterId: npcId
    });
    if (sharedBeads > 0 || dialogues > 0) knownSet.add(npcId);
  }));

  // ② 闻名面（未相识 ∧ 某势力首领——`Faction.leaderId` 命中·生产实证 leaderId=char_ 字符串·
  //   String() 归一防 Mixed 漂移；gameId 收窄有现成复合索引 faction.js:121）
  const unknownIds = ids.filter((id) => !knownSet.has(id));
  const leaderSet = new Set();
  if (unknownIds.length && models.Faction && typeof models.Faction.find === 'function') {
    const factionQuery = { leaderId: { $in: unknownIds.map(String) } };
    if (gameId) factionQuery.gameId = gameId;
    const factions = await models.Faction.find(factionQuery).select('leaderId').lean();
    for (const f of factions || []) {
      if (f && f.leaderId) leaderSet.add(String(f.leaderId));
    }
  }

  // ②b 大势收录面（N-2 新源·★四键铁律 + 投影 + **禁 limit**——判据是全文提及扫描，截断=假阴性）
  //   ★只判**名字长度 ≥2 字**者（单字名/子串误升防线·N2-5-②）；★用名非 ID（判据源是文本收录）
  //   ★★P0-R7：候选集 = **`unknownIds` 全量（含首领）**——源②/③ 的前提是「**未相识**」；首领只要未相识，
  //     同样可能被大势收录、被作者钦定 ⇒ 多条源并存是**真实形态**（`(首领+大势)`／`(首领+作者)`）。
  //     ★改前 `filter(id => !leaderSet.has(id))` 把首领排除出候选集 ⇒ 真库里首领**永不进** `nameById`
  //     ⇒ 多源并列在生产**不可达**（P3 用忠实 mock 反证 N2-6 为**假绿**·本行即其修正）。
  //     ★注意：首领的 `detail` **仍不落表**（下方 `if (!isLeader)`）⇒ 渲染走具名文案（守锚案不变）。
  const candidateIds = unknownIds;
  const nameById = new Map();
  if (candidateIds.length && models.Character && typeof models.Character.find === 'function') {
    const candChars = await models.Character.find({ _id: { $in: candidateIds } }).select('name characterName').lean();
    for (const c of candChars || []) {
      if (!c) continue;
      const cid = String(c._id);
      const nm = String(c.characterName || c.name || '').trim();
      if (nm.length >= 2) nameById.set(cid, nm);
    }
  }
  const namedSet = new Set();     // 源②-summary 命中 ⇒ 具名闻名
  const titleSet = new Set();     // 源②-仅 flesh 命中 ⇒ 称号闻名
  const hitTimeById = new Map();  // ★N-3：最早提及/钦定珠时刻（年轴·传播闸的事件时刻——任一条消息传到即算闻名，取最早·宽侧）
  // ★TD-20260928-ACTORS（N-2d·§四-丙）：源② 的**结构面**——世界珠 `eventActorIds` 命中该 id ⇒ 具名闻名。
  //   与文本命中的区别：作者**明确标注**"此事涉及此人"（强于"文本里提了一嘴"）⇒ 源标签 `大势`（文本兜底标 `大势·提及`）。
  const actorIdSet = new Set();
  const namedIds = [...nameById.keys()];
  if (namedIds.length && models.ChronicleV2 && typeof models.ChronicleV2.find === 'function') {
    const worldQuery = { saveId, ownerType: 'world', ownerId: 'world' };
    if (gameId) worldQuery.gameId = gameId;
    // ★禁 limit（P1 §三-3）；投影 summary/flesh 是真实节省（本档 201 颗全量文档不止这两键）
    // ★TD-20260928-ACTORS（N-2d·§四-丙·**两处投影之①**）：投影加 `eventActorIds`——**同一次查询多取一键**
    //   ⇒ **零额外查询**（P1 §五）。★不点名此处 ⇒ 与 `renown` 读侧同型的**第五例**「库里好好的、就是过不去投影」。
    //   ★N-3：投影再加 `spacetime`（传播闸事件时刻）——同法零额外查询。
    const worldBeads = await models.ChronicleV2.find(worldQuery).select('summary flesh eventActorIds spacetime').lean();
    for (const id of namedIds) {
      const nm = nameById.get(id);
      let hitSummary = false;
      let hitFlesh = false;
      let hitActorId = false;
      for (const b of worldBeads || []) {
        if (!b) continue;
        // ★id 支（N-2d）：结构命中——与文本子串判据并列，但**具名判定优先级更高**（下方 `if (hitActorId)`）
        const hitActorNow = !hitActorId && Array.isArray(b.eventActorIds) && b.eventActorIds.map(String).includes(id);
        const hitSummaryNow = !hitSummary && String(b.summary || '').includes(nm);
        const hitFleshNow = !hitFlesh && String(b.flesh || '').includes(nm);
        if (hitActorNow) hitActorId = true;
        if (hitSummaryNow) hitSummary = true;
        if (hitFleshNow) hitFlesh = true;
        // ★N-3：本珠命中该 id ⇒ 其时刻入「最早提及」池（未打破既有 break/谓词语义·只加记账）
        if (hitActorNow || hitSummaryNow || hitFleshNow) {
          const t = toTotalYears(b.spacetime || {});
          const cur = hitTimeById.get(id);
          if (cur === undefined || t < cur) hitTimeById.set(id, t);
        }
        if (hitSummary && hitFlesh && hitActorId) break;
      }
      if (hitActorId) actorIdSet.add(id);        // 源②-id 命中 ⇒ 具名（源标签 `大势`）
      if (hitSummary) namedSet.add(id);
      else if (hitFlesh) titleSet.add(id);
    }
  }

  // ②c 作者钦定面（N-2 新源）：`{saveId, renown:true}` 先收窄（★partial 索引为硬前置），
  //   再**内存过滤** `targetCharIds`/`ownerId`（**用 id 不用名**——作者直指·`targetCharIds` 无索引）
  //   ★P0-R7 同源修正：候选集取自 **`unknownIds` 全量（含首领）**——首领未相识时同样可被作者钦定
  //     ⇒ `(首领+作者)` 是真实形态；改前用 `unknownIds.filter(...)` 漏首领（同 `candidateIds` 病灶）。
  //   ★★P0-R14-A（三段裁定·后果比归因重）：候选集**不得再排除已被源② 收录者**。改前
  //     `unknownIds.filter(id => !namedSet.has(id) && !titleSet.has(id))` 会把「大势 flesh 提及（称号级）」
  //     的人挡在源③ 之外 ⇒ 他**永不得具名**、`detail.level` 停在「称号」⇒ **作者勾了「此事必传」，
  //     AI 侧仍只给「只闻其事」＝作者意志被静默降级**（判例㉒ 形态）。
  //     ★语义：源③ 的前提与源② 同样是「**未相识**」，**不是**「未被源② 收录」——多源并列是真实形态。
  //     ★`detail` 判定中 `isAuthor` 本就参与 `(isNamed || isAuthor) ? 具名 : 称号` ⇒ 改后作者钦定**自然升具名**。
  const authorSet = new Set();
  const stillUnknown = unknownIds;
  if (stillUnknown.length && models.ChronicleV2 && typeof models.ChronicleV2.find === 'function') {
    const renownBeads = await models.ChronicleV2.find({ saveId, renown: true })
      // ★TD-20260928-ACTORS（N-2d·§四-丙·**两处投影之②**）：源③ 同样多取 `eventActorIds`——
      //   令原只点源②，此处不点即**第六例**（同一族：判据静默退化·界面无任何异常）。★零额外查询。
      //   ★N-3：投影再加 `spacetime`（钦定珠时刻=「此事必传」的源头消息时刻·传播闸用）。
      .select('targetCharIds ownerId eventActorIds spacetime').lean();
    const pending = new Set(stillUnknown);
    for (const b of renownBeads || []) {
      if (!b || !pending.size) continue;
      // ★N-4 v0（2026-10-02·雷排批）：renown 珠 targetCharIds 含玩家 UC ⇒ 玩家之名进世界叙事（探针留痕·对账锚）
      const playerInAnchors = Array.isArray(b.targetCharIds) && b.targetCharIds.map(String).includes(String(player.ownerId));
      if (playerInAnchors) {
        try { require('../utils/probeLogger').probe('N4-玩家闻名', `档…${String(saveId).slice(-6)} renown 珠提及玩家（${(b.summary || '').slice(0, 30)}）`); } catch (_) {}
      }
      const anchors = [];
      if (Array.isArray(b.targetCharIds)) for (const t of b.targetCharIds) anchors.push(String(t));
      if (b.ownerId) anchors.push(String(b.ownerId));
      // ★N-2d：钦定珠的「涉及人物」并入同一 `anchors` 数组（**用 id 不用名**）——
      //   世界珠勾「此事必传」+ 填涉及人物 ⇒ 那些角色转闻名·具名（填 5.4 的空转）。
      if (Array.isArray(b.eventActorIds)) for (const a of b.eventActorIds) anchors.push(String(a));
      for (const a of anchors) {
        if (pending.has(a)) {
          authorSet.add(a); pending.delete(a);
          // ★N-3：钦定珠时刻入「最早提及」池（与源② 同池取 min——多源命中任一传到即算闻名）
          const t = toTotalYears(b.spacetime || {});
          const cur = hitTimeById.get(a);
          if (cur === undefined || t < cur) hitTimeById.set(a, t);
        }
      }
    }
  }

  // ②d 传播闸（★N-3·TD-20261002-PROPAGATE·dingyined 2026-10-02·Q-3 定音）：源②/③ 命中 ⇒ 还须
  //   「该大势消息已传到玩家当前位置」才给「闻名」；未到 ⇒ 落「初见」（探针源标签 `大势·未至`）。
  //   ★首领面（源①）**不过闸**（制度性闻名·Q-3）——首领不在本闸候选集；
  //   ★缺省诚实（令 §八.3·判例㉓ 同族）：无玩家场景（UserSave 无 / 缺 worldState.currentLocation）⇒
  //     不过闸（传播是增强不是义务）——既有 mock 套件无 UserSave ⇒ 护栏短路 ⇒ 全绿零回归（令 §八.4 承重支）。
  //   发生地 = 该 NPC 所属**势力总坛**（`Faction.memberIds` 命中者的 headquarters·P1 §三；
  //     无所属势力 ⇒ 发生地缺 ⇒ 走缺省链末支 = 全域即时不过闸）。
  const unarrivedById = new Map();   // npcId -> true（②/③ 命中但消息未至 ⇒ 落初见·仅探针标注用）
  const gateCandidates = unknownIds.filter((id) =>
    !leaderSet.has(id) && (actorIdSet.has(id) || namedSet.has(id) || titleSet.has(id) || authorSet.has(id)));
  if (gateCandidates.length) {
    try {
      // 玩家场景/现在时刻：批量判定**预取一次**（P1 §三——getCognitionStates 是 N 角色共享玩家解析·
      //   照 observatoryNpcService 同法：worldState.currentLocation / worldState.gameTime）
      let playerSceneId = null;
      let nowTotal = null;
      if (models.UserSave && typeof models.UserSave.findById === 'function') {
        let save = null;
        try { save = await models.UserSave.findById(saveId).select('data.worldState').lean(); } catch (_) { save = null; }
        const ws = (save && save.data && save.data.worldState) || {};
        playerSceneId = String(ws.currentLocation || '').trim() || null;
        nowTotal = toTotalYears(ws.gameTime || { origin: 1, epoch: 1, cycle: 1, era: 1, year: 1, month: 1, day: 1, hour: 0 });
      }
      if (playerSceneId) {
        // 发生地：势力总坛批量取（一次 $or 查·首领支不进闸故只按 memberIds）
        const hqByNpc = new Map();
        if (models.Faction && typeof models.Faction.find === 'function') {
          let factionRows = null;
          try {
            factionRows = await models.Faction.find({
              ...(gameId ? { gameId } : {}),
              $or: gateCandidates.map((id) => ({ memberIds: id }))
            }).select('memberIds headquarters').lean();
          } catch (_) { factionRows = null; }
          for (const f of factionRows || []) {
            if (!f) continue;
            const hq = String(f.headquarters || '').trim();
            if (!hq) continue;
            for (const mid of (Array.isArray(f.memberIds) ? f.memberIds : []).map(String)) {
              if (gateCandidates.includes(mid)) hqByNpc.set(mid, hq);
            }
          }
        }
        // ★方法调用形（不解构——解构会解绑 this ⇒ hasArrived 内 this.distBetween 抛错被吞 ⇒ 闸恒失效）
        const propagationService = require('./propagationService');
        for (const id of gateCandidates) {
          const ok = await propagationService.hasArrived({
            gameId,
            eventSceneId: null,                            // ★v1 珠 0% 场景锚（令 §八.1）·sceneId 取法留接口
            factionHeadquarters: hqByNpc.get(id) || null,
            eventTimeTotal: hitTimeById.has(id) ? hitTimeById.get(id) : null,   // 最早提及/钦定珠时刻（年轴）
            playerSceneId,
            nowTotal
          });
          if (!ok) unarrivedById.set(id, true);            // 未到 ⇒ 落初见（③ 落表时兑现）
        }
      }
    } catch (_) { /* 传播闸异常 ⇒ 不过闸（缺省诚实·不阻断认知判定主链） */ }
  }

  // ③ 三态落表（★predicate 集合分置·探针源集合由它们派生·不改判定语义）
  const map = new Map();
  const detailById = new Map();
  const sourceById = new Map();
  for (const npcId of ids) {
    if (knownSet.has(npcId)) { map.set(npcId, '相识'); continue; }
    const isLeader = leaderSet.has(npcId);
    const isNamed = namedSet.has(npcId);
    const isTitle = titleSet.has(npcId);
    const isAuthor = authorSet.has(npcId);
    // ★TD-20260928-ACTORS（N-2d·§四-丙·**判据面 3 处之①**）：源②-id 命中也是"闻名"的一条源——
    //   ★只改标签行而不加此谓词 ⇒ id 命中的人直接落「初见」（可证伪·P1 §四-B-2）。
    const isActorId = actorIdSet.has(npcId);
    // ★N-3 传播闸（Q-3）：非首领的 ②/③ 命中者，大势消息未传到玩家当前位置 ⇒ 落「初见」不落闻名
    //   （首领面不过闸——isLeader 时 isUnarrived 恒 false）
    const isUnarrived = !isLeader && unarrivedById.has(npcId);
    if ((!isLeader && !isNamed && !isTitle && !isAuthor && !isActorId) || isUnarrived) { map.set(npcId, '初见'); continue; }
    map.set(npcId, '闻名');
    if (!isLeader) {
      // ★称号面素材（`factionTitle`）由紧随其后的 **③b 称号面补全** 用自己的 `Character.find` 取回
      //   （P0-R3：补全在判定面主体·**不放探针内**）；下方 title 先占位，③b 再填。
      // ★N-2d（**判据面 3 处之②**）：id 命中与文本具名/作者钦定同级 ⇒ 落「具名」。
      detailById.set(npcId, (isNamed || isActorId || isAuthor) ? { level: '具名' } : { level: '称号', title: '' });
    }
    const src = [];
    if (isLeader) src.push('首领');
    // ★N-2d（**判据面 3 处之③·标签拼装**·§3.2 源标签细化）：`大势`（**id 命中**·结构面）
    //   ｜`大势·提及`（**文本兜底**命中·存量珠/未填涉人者仍有收录面）。
    //   ★id 优先：两者皆中时只报 `大势`（不把同一源报两遍）；多源并列顺序不变（首领→大势→作者）。
    if (isActorId) src.push('大势');
    else if (isNamed || isTitle) src.push('大势·提及');
    if (isAuthor) src.push('作者');
    sourceById.set(npcId, src);
  }

  // ③b 称号面补全（★P0-R3：**在判定面主体、探针之前**执行——观测面不得决定契约面）
  //   病灶：原实现把 `detail.title` 的补全写在探针的 `try{}` 内 ⇒ 探针的静默 `catch` 一旦吞异常，
  //     Prompt 文案会**静默降级**成「只闻其事·不知其名」（契约面被埋点面污染）。
  //   ★查询账（**P0-R8 校正 + P0-R14-C 行号更正**·与实现逐条对齐）：`getCognitionStates` 内 `Character.find` 共 **3 处**——
  //     ① 源② 候选者取名（`:205`·以 N 为基数）② ③b 称号面补全（`:299`·**仅当确有「称号」级者**才发）
  //     ③ 探针拼 `名(源)`（`:315`·仅当 `闻名>0`；★N-3 起扩载为 `$in` 并集 = 闻名者 ∪ 未至者·**不加第四处**）。
  //     ★③b 相对改前是**判定面净增 1 次**（改前靠探针那次查询"顺手"补全——那正是 R3 的病灶）。
  //     ⇒ **口径**：「契约面与埋点**解耦**」**优先于**查询次数（观测面失败不得改变 Prompt）；
  //       可用性上三者都是 `_id` 等值查询、N 为在场人数级，成本可接受（`Character` 有 `_id` 索引）。
  //     探针自此**只读不写**。
  const titleIds = [...detailById.entries()].filter(([, d]) => d && d.level === '称号').map(([id]) => id);
  if (titleIds.length && models.Character && typeof models.Character.find === 'function') {
    const titleChars = await models.Character.find({ _id: { $in: titleIds } }).select('name characterName factionTitle').lean();
    for (const c of titleChars || []) {
      if (!c) continue;
      const d = detailById.get(String(c._id));
      if (d) d.title = String(c.factionTitle || '').trim();
    }
  }

  // ④ 探针（恒打含 0·用名非 ID——闻名者列名不列 ID·★N-2 带源：`名(首领)`·多源并列 `(首领+大势)`）
  //   ★**只读**：写（称号补全）已在 ③b 完成（P0-R3）。
  try {
    const tally = { '相识': 0, '闻名': 0, '初见': 0 };
    for (const s of map.values()) tally[s] = (tally[s] || 0) + 1;
    let renownedNames = '';
    let unarrivedNames = '';
    const renownedIds = [...map.entries()].filter(([, s]) => s === '闻名').map(([id]) => id);
    const unarrivedIds = [...unarrivedById.keys()];
    // ★N-3：闻名者与未至者**同一根探针查询**（$in 并集——查询账第③处扩载·不加第四处·本处只读）
    if ((renownedIds.length || unarrivedIds.length) && models.Character && typeof models.Character.find === 'function') {
      const chars = await models.Character.find({ _id: { $in: [...renownedIds, ...unarrivedIds] } }).select('name characterName factionTitle').lean();
      const nameOf = new Map();
      for (const c of chars || []) {
        if (!c) continue;
        nameOf.set(String(c._id), c.characterName || c.name);
      }
      // ★拼 `名(源)`（多源并列 `(首领+大势)`）——源集合来自判定面 `sourceById`（本处只读·不写）
      renownedNames = renownedIds.map((id) => {
        const nm = nameOf.get(id);
        if (!nm) return '';
        const src = sourceById.get(id) || [];
        return src.length ? `${nm}(${src.join('+')})` : nm;
      }).filter(Boolean).join('、');
      // ★N-3 未至者标注（令 §三：闻名源标签追加 `大势·未至`——未到而落初见者的对账锚·用名非 ID）
      unarrivedNames = unarrivedIds.map((id) => {
        const nm = nameOf.get(id);
        return nm ? `${nm}(大势·未至)` : '';
      }).filter(Boolean).join('、');
    }
    const tail = String(saveId).slice(-6);
    require('../utils/probeLogger').probe('认知闸-判定',
      `档=${tail} 相识=${tally['相识']} 闻名=${tally['闻名']} 初见=${tally['初见']}${renownedNames ? ` 闻名者=${renownedNames}` : ''}${unarrivedNames ? ` 未至者=${unarrivedNames}` : ''}`);
  } catch (_) { /* 埋点静默 */ }

  // ★detail 通道（P1 荐 (d)·Map 附加属性）：挂回**同一 Map 引用** ⇒ 两条链自动随行·零透传改动。
  //   ★键集/get() 语义逐字不变（C1~C11 的 `map.size`/`map.get` 全真）；无闻名 detail ⇒ 仍挂空 Map（形状稳定）。
  map.details = detailById;

  return map;
}

// ═══ ★TD-20261003-NAMEECONOMY（F-6 甲闸 + N-4 乙闸·名字经济·dingyined 2026-10-03 五门全按推荐）═══
//   甲闸 getKnowableNames：治「AI 知道得太多」——名单判定单入口（构建处调用·注入面收窄·解析面保全量·令 §八.2）；
//   乙闸 getPlayerRenown：补「NPC 对玩家知道得太少」——玩家 UC ∈ renown 珠（N-2 ②c 同型判据·三锚）+ N-3 传播闸；
//   纪律：不动 N-1 在场称呼 / N-3 传播机器 / N-2 判据（纯消费）·注记文案全角括号禁【】（N-19 同族）。

/**
 * 甲闸进程级 60s 缓存（Q-5 定音·saveId 键·键值=名单判定结果·照 sceneTopologyService._CACHE_TTL 先例族）。
 * 语义 =「名单内新相识最长延迟 1 分钟生效」；无失效器（同族先例）·测试清口 = `_clearCognitionCache()`（§八.3）。
 */
const _KNOWABLE_CACHE_TTL = 60 * 1000;
const _knowableCache = new Map();   // saveId -> { expiresAt, result:{ knowableIds, nameById } }

/** ★§八.3 测试清口（导出）：cognition-gate C1 同参 mock 翻转 / name-economy N2 缓存锚用 */
function _clearCognitionCache() {
  _knowableCache.clear();
}

/** `_id` 归一（ObjectId/string/无）——无 id ⇒ null（模板名·令 §八.5：不判定不收窄·原样保留） */
function _idStringOf(c) {
  if (!c || c._id === undefined || c._id === null) return null;
  const s = typeof c._id === 'string' ? c._id : String(c._id);
  return s || null;
}

/** 名字归一（characterName 优先·用名非 ID） */
function _nameOfChar(c) {
  const n = c && (c.characterName || c.name);
  return n ? String(n).trim() : '';
}

/**
 * ★F-6 甲闸·名单判定单入口（批量·构建处两链共用）。
 * 判定 = getCognitionStates（批量形）⇒ 收窄判据 = state ∈ {相识, 闻名}
 * （未至闻名已被 getCognitionStates 落初见 ⇒ 自动排除——零额外传播代码·令 §一）；
 * 无 _id 的模板名原样保留不判定（§八.5）；在场者除外（上游并集——本函数不识别在场面）。
 *
 * 缺省诚实（判例㉓ 同族）：无 saveId / 无可判定角色 / 判定 null（无玩家指针等）/ 异常 ⇒ **返回 null**
 * （上游不收窄·旧行为——null **不缓存**，每次诚实重判）。
 *
 * @param {Object} p
 * @param {String} [p.gameId]
 * @param {String} p.saveId
 * @param {Array<{_id?, name?, characterName?}>} p.allCharacters - 构建处握有的全量角色（模板名无 _id 原样保留）
 * @returns {Promise<{knowableIds:Set<String>, nameById:Map<String,String>}|null>}
 *   knowableIds = 相识 ∪ 闻名已至 的角色 id；nameById = 判定面覆盖角色 id→名（供构建处拼名单·用名非 ID）
 */
async function getKnowableNames({ gameId, saveId, allCharacters }) {
  try {
    if (!saveId || !Array.isArray(allCharacters)) return null;
    const judged = [];        // 有 _id 的真实角色（判定面覆盖）
    for (const c of allCharacters) {
      const id = _idStringOf(c);
      const nm = _nameOfChar(c);
      if (id && nm) judged.push({ id, nm });
    }
    if (!judged.length) return null;   // 全为模板名/空名 ⇒ 无判定面 ⇒ 缺省诚实不收窄
    const cacheKey = String(saveId);
    const cached = _knowableCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.result;
    // ★经 module.exports 调用（非闭包直引）——测试 spy（N2）可拦截计数
    const cogMap = await module.exports.getCognitionStates({
      gameId,
      saveId,
      characterIds: judged.map((c) => c.id)
    });
    if (!cogMap) return null;   // 无 saveId/无玩家指针/空名单 ⇒ null ⇒ 不收窄（旧行为）
    const knowableIds = new Set();
    const nameById = new Map();
    for (const { id, nm } of judged) {
      nameById.set(id, nm);
      const st = cogMap.get(id);
      if (st === '相识' || st === '闻名') knowableIds.add(id);
    }
    const result = { knowableIds, nameById };
    _knowableCache.set(cacheKey, { expiresAt: Date.now() + _KNOWABLE_CACHE_TTL, result });
    return result;
  } catch (_) {
    return null;   // 异常 ⇒ 不收窄（缺省诚实·不阻断对话主链）
  }
}

/**
 * ★F-6 甲闸·名单收窄纯函数（两链共用·零 mock 直测——P1 §一.4 可选加固采纳）。
 * 注入名单 = 在场者 ∪ 无 _id 模板名（不判定不收窄·§八.5） ∪ knowable（相识 ∪ 闻名已至）。
 * ★knowable=null ⇒ 返回原全量（缺省诚实·旧行为——这是收窄护栏短路的唯一通道）。
 */
function narrowRosterByCognition({
  uniqueCharacterNames, defaultCharacters = [], gameCharacters = [],
  presentCharacters = [], knowable = null
}) {
  if (!Array.isArray(uniqueCharacterNames) || !knowable) return uniqueCharacterNames;
  const allowed = new Set();
  for (const c of presentCharacters) { const n = _nameOfChar(c); if (n) allowed.add(n); }   // 在场者恒入
  for (const c of defaultCharacters) { const n = _nameOfChar(c); if (n) allowed.add(n); }   // 模板名（§八.5）
  for (const c of gameCharacters) {
    if (_idStringOf(c)) continue;   // 有 id 者走判定面（不在 knowable ⇒ 截）
    const n = _nameOfChar(c); if (n) allowed.add(n);   // 无 id 异常形态同模板处理
  }
  for (const [id, nm] of (knowable.nameById || new Map())) {
    if (knowable.knowableIds && knowable.knowableIds.has(id)) allowed.add(String(nm));   // 相识 ∪ 闻名已至
  }
  return uniqueCharacterNames.filter((n) => allowed.has(n));
}

/**
 * ★N-4 乙闸·玩家闻名判定（作者笔通消费面·独立读口——不经 getCognitionStates 的调用路径可达）。
 * 判定 = renown 珠（`{saveId, renown:true}` 的 targetCharIds ∪ ownerId ∪ eventActorIds 三锚——
 * N-2 ②c 同型判据·★现 v0 探针只判 targetCharIds，本函数扩足三锚）含玩家 UC；
 * 传播闸 = N-3 现成机器（`propagationService.hasArrived`·★方法调用形不解构——判例 :351）：
 *   发生地 = renown 珠关联势力总坛（珠 ownerType='faction' ⇒ ownerId→Faction.headquarters·②d 同法；
 *   world 作者钦定天下珠无势力归属 ⇒ 发生地缺省链末支 = 全域即时 true·P1 §二.4）；玩家场景 = worldState.currentLocation。
 * 缺省诚实（判例㉓ 同族）：无 renown 珠 ⇒ `{renown:false, arrived:false}`；异常/null ⇒ **null**（渲染面不注记）。
 *
 * @param {Object} p
 * @param {String} [p.gameId]
 * @param {String} p.saveId
 * @returns {Promise<{renown:Boolean, arrived:Boolean}|null>}
 */
async function getPlayerRenown({ gameId, saveId }) {
  try {
    if (!saveId) return null;
    const models = require('../models');
    if (!models.ChronicleV2 || typeof models.ChronicleV2.find !== 'function') return null;
    const player = await ownerResolver.resolvePlayerOwnerForSave({ saveId });
    if (!player || !player.ownerId) return null;
    const playerUC = String(player.ownerId);
    // ★四键铁律同源（N2-9）：saveId 硬前置；投影取三锚 + ownerType（发生地判定）+ spacetime（事件时刻）
    const renownBeads = await models.ChronicleV2.find({ saveId, renown: true })
      .select('targetCharIds ownerId ownerType eventActorIds spacetime').lean();
    // 最早钦定珠（任一锚命中即算·取最早时刻·与 ②c 同池语义——宽侧）
    let earliest = null;   // { timeTotal, factionId }
    for (const b of renownBeads || []) {
      if (!b) continue;
      const anchors = [];
      if (Array.isArray(b.targetCharIds)) for (const t of b.targetCharIds) anchors.push(String(t));
      if (b.ownerId) anchors.push(String(b.ownerId));
      if (Array.isArray(b.eventActorIds)) for (const a of b.eventActorIds) anchors.push(String(a));
      if (!anchors.includes(playerUC)) continue;
      const t = toTotalYears(b.spacetime || {});
      if (earliest === null) {
        earliest = { timeTotal: t, factionId: (String(b.ownerType || '') === 'faction' && b.ownerId) ? String(b.ownerId) : null };
      } else if (Number.isFinite(t) && (!Number.isFinite(earliest.timeTotal) || t < earliest.timeTotal)) {
        earliest = { timeTotal: t, factionId: (String(b.ownerType || '') === 'faction' && b.ownerId) ? String(b.ownerId) : null };
      }
    }
    if (!earliest) return { renown: false, arrived: false };   // 无 renown 珠 ⇒ 缺省诚实
    // 发生地：renown 珠关联势力总坛（world 珠 ⇒ null ⇒ hasArrived 末支 = 全域即时·P1 §二.4）
    let factionHeadquarters = null;
    if (earliest.factionId && models.Faction && typeof models.Faction.findById === 'function') {
      try {
        const f = await models.Faction.findById(earliest.factionId).select('headquarters').lean();
        factionHeadquarters = (f && String(f.headquarters || '').trim()) || null;
      } catch (_) { factionHeadquarters = null; }
    }
    // 玩家场景/现在时刻（observatoryNpcService:126 同法）
    let playerSceneId = null;
    let nowTotal = null;
    if (models.UserSave && typeof models.UserSave.findById === 'function') {
      try {
        const save = await models.UserSave.findById(saveId).select('data.worldState').lean();
        const ws = (save && save.data && save.data.worldState) || {};
        playerSceneId = String(ws.currentLocation || '').trim() || null;
        nowTotal = toTotalYears(ws.gameTime || { origin: 1, epoch: 1, cycle: 1, era: 1, year: 1, month: 1, day: 1, hour: 0 });
      } catch (_) { playerSceneId = null; nowTotal = null; }
    }
    // 传播闸（缺省不过闸——传播是增强不是义务·令 §八.3 同族）
    let arrived = true;
    try {
      const propagationService = require('./propagationService');
      arrived = await propagationService.hasArrived({
        gameId,
        eventSceneId: null,                                   // ★v1 珠 0% 场景锚·sceneId 取法留接口（②d 同形）
        factionHeadquarters,
        eventTimeTotal: Number.isFinite(earliest.timeTotal) ? earliest.timeTotal : null,
        playerSceneId,
        nowTotal
      });
    } catch (_) { arrived = true; }   // 闸异常 ⇒ 不过闸（缺省诚实·不注记错误态）
    return { renown: true, arrived: !!arrived };
  } catch (_) {
    return null;   // 异常 ⇒ null（不注记）
  }
}

/**
 * 身份纪律行条件函数（令 §八.4·P1 §二.2 候裁采纳）：缺省返回现行单句**逐字不变**（cognition-gate C7-C10 不红）；
 * 乙闸激活（hasPlayerRenownSupport=true——渲染链带玩家闻名判定产物）时追加玩家侧半句（同行尾追加）。
 */
function _identityDisciplineLine(hasPlayerRenownSupport) {
  if (!hasPlayerRenownSupport) return COGNITION_DISCIPLINE_LINE;
  return `${COGNITION_DISCIPLINE_LINE}对玩家未闻名者，NPC 不主动道出玩家名号；玩家闻名者，可依其事迹相称。`;
}

/**
 * ★N-4 乙闸【玩家之名】注记文案单源（P1 §二.1·两链同文禁手抄·判例㉑）。
 * renown+arrived ⇒ 名动一方；否则（未闻名/闻名未至）⇒ 江湖传闻未至；null/非法 ⇒ ''（缺省诚实零行）。
 * 全角括号·禁【】（N-19 段界识别纪律）。
 * ★C 轻量（雷 2026-12-26 A+C 定音）：旧文案「（此人来历未知·NPC 不知其名号）」把「名望传闻未至」误写成「不知名字」，
 *   与【玩家角色设定】的姓名行冲突致称谓摇摆（荒逆/您/殿下）；现改为准确的名望事实表述（只改事实标签，不加规则句）。
 */
function playerRenownNote(pr) {
  if (!pr || typeof pr !== 'object') return '';
  return (pr.renown && pr.arrived)
    ? '（此人名动一方：可提及其事迹·语气可带久仰）'
    : '（江湖传闻未至：NPC 尚未听闻此人行迹名声）';
}

module.exports = {
  getAcquaintance,
  getCognitionStates,
  cognitionNote,
  COGNITION_STATES,
  COGNITION_DISCIPLINE_LINE,
  // ★TD-20261003-NAMEECONOMY（F-6 甲闸 + N-4 乙闸）
  getKnowableNames,
  narrowRosterByCognition,
  getPlayerRenown,
  playerRenownNote,
  _identityDisciplineLine,
  _clearCognitionCache
};
