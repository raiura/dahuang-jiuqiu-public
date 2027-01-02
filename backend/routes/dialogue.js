const express = require('express');
const router = express.Router();
const DialogueService = require('../services/dialogueService');
const DialogueBeadService = require('../services/dialogueBeadService');
// ★T4/INV-1：**一辰一展开态** 跨域准入闸（唯一写口；本入口 = 场景内展开 `send_dialogue`）
const CrossDomainGuard = require('../services/crossDomainGuard');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const config = require('../config');
// ★★DIALOGSEAL-P2B（令 TD-20261212-DIALOGSEAL-P2B §一-6）：封珠等待期 sealing 锁唯一读写口。
const SealLock = require('../utils/sealLock');
// ★★MANUALCLOSE（令 TD-20261214-MANUALCLOSE §二之补 C-3/W-10）：收束轮 AI 在途的**进程内**
//   saveId 互斥（DB 的 SealLock 位次在收束轮之后，管不到这一段）。
const ManualSealMutex = require('../utils/manualSealMutex');
// ★2026-12-20：若刚完成 /move 或 /time 的回包，世界落定段可能仍在后台跑（演化/凝练）。
//   对话要读「最终」的在场与近事，先把这一段等完（仅在确有在途任务时等待，平常 0ms）。
const WorldSettlementService = require('../services/worldSettlementService');

// 使用统一的模型加载
const { Dialogue, Character, DialogueSnapshot } = require('../models');
const { validateBody } = require('../middleware/validator');
const { dialogueSchemas } = require('../validators');
const GameService = require('../services/gameService');
// ★DIALOGSEAL-P2A：对话珠相位词表单源（判例㉑：一律引用 constants/beadExpansion 基座，禁字面量）
const { DIALOGUE_PHASE } = require('../constants/beadExpansion');

/**
 * ★★DIALOGSEAL-P2A · B-3：`/api/dialogue` 回包**新增** `dialogue` 块（additive·旧字段逐字不动）。
 *
 * 数据来源 = 当前轮对话辰珠：`DialogueService.generateResponse` 返回的 `dialogueMeta`
 * （其值由 `DialogueBeadService.findOpenDialogueBeads` 对本轮共享珠预读得出 phase/roundCount/maxRounds）。
 * `sealed` 判据与 `appendRound` **同一封顶规则**：`roundIndex = prevRound + 1 >= maxRounds`
 * ⇒ 本轮由 9 息封顶自动封珠 ⇒ `sealed:true`，且 `phase` 正交化为 `'closed'`（前端 F-2' 据此退会话态）。
 * ★为何不直读 appendResult：写珠在 `saveMemory` 里**后台异步**（不阻塞响应），路由同步阶段拿不到
 * 实写结果；封顶判据与 appendRound 同源 ⇒ 预判确定（唯一偏差面 = 后台写珠失败，已在回执登记）。
 *
 * ★★DIALOGSEAL-V13 · 丙案（additive）：`sealedSettled`/`sealAwaitMs` —— 让前端/日志可判
 * 「这次回包是在封珠链落地之后发出的」。数据来源 = `generateResponse` 的 `dialogueMeta.sealSettled`
 * （封顶轮由 `DialogueService._settleSealRound` 真 await `saveMemory` 后给出；普通轮恒 false）。
 * 只有上游给了布尔信号才追加 ⇒ 旧形状（无该信号的桩/旧回包）逐字不变。
 *
 * @param {{phase?:string, roundCount?:number, maxRounds?:number, sealSettled?:boolean, sealAwaitMs?:number}|null} dialogueMeta
 * @returns {{phase:string|null, roundCount:number|null, maxRounds:number|null, sealed:boolean,
 *   sealedSettled?:boolean, sealAwaitMs?:number|null}|null}
 */
function buildDialogueBlock(dialogueMeta) {
  if (!dialogueMeta || typeof dialogueMeta !== 'object') return null;
  const roundCount = typeof dialogueMeta.roundCount === 'number' ? dialogueMeta.roundCount : null;
  const maxRounds = typeof dialogueMeta.maxRounds === 'number' ? dialogueMeta.maxRounds : null;
  // ★R-2 单口径：sealed 不由本函数另算，统一调 dialogueBeadService.isAtDialogueCeiling。
  //   注意入参是「已写进珠的 roundCount」，故传 roundCount-1 再让判据 +1，语义与 appendRound 真触发一致。
  const ceiling = (roundCount !== null && maxRounds !== null)
    ? require('../services/dialogueBeadService').isAtDialogueCeiling(roundCount - 1, maxRounds)
    : null;
  const sealed = !!(ceiling && ceiling.sealed);
  const block = {
    phase: sealed ? DIALOGUE_PHASE.CLOSED : (dialogueMeta.phase || null),
    roundCount,
    maxRounds,
    sealed
  };
  // ★★DIALOGSEAL-V13 丙案（additive·旧键不动）：仅当上游给出布尔信号才追加（旧回包/桩形状逐字不变）。
  if (typeof dialogueMeta.sealSettled === 'boolean') {
    block.sealedSettled = dialogueMeta.sealSettled;
    block.sealAwaitMs = typeof dialogueMeta.sealAwaitMs === 'number' ? dialogueMeta.sealAwaitMs : null;
  }
  return block;
}

/**
 * ★★DIALOGSEAL-P2B（令 §一-6 · 检查点①②）：封珠等待期 sealing 锁的 409 回包。
 *
 * 形状与前端手对表（body **顶层**，不包在 errors 里）：
 *   `{ success:false, code:'seal_pending', message, sealing:{ startedAt, beadEntryId }, timestamp }`
 * ⇒ 前端 `err.code==='seal_pending'` 进「封珠中…」等待态（TD 判据 §三-1/3），不误当普通失败。
 * ⚠例外：`/move` 入口保持其既有 `ResponseUtil.error(...errors)` 结构 + 同 code（令 §二-②）。
 *
 * @param {import('express').Response} res
 * @param {{code?:string, message?:string, sealing?:{startedAt:string|null, beadEntryId:string|null}}} gate
 */
function rejectSealPending(res, gate = {}) {
  return res.status(409).json({
    success: false,
    code: gate.code || 'seal_pending',
    message: gate.message || '封珠中，请稍候…',
    sealing: gate.sealing || { startedAt: null, beadEntryId: null },
    timestamp: new Date().toISOString()
  });
}

/**
 * ★★V-14 P5 W-1 / W-4（令 `TD-20261213-V14-P5_玩家邀她同行_施工令.md` §二）：
 *   `/close` 可选入参 `playerInvite:{ characterId, sceneId|null, toSceneName? }` 的**入口闸**。
 *
 * 做什么（只做校验与目的地归一，**不写库、不建幕间**）：
 *   ① 形状：`characterId` 真值；`sceneId` 字符串或 null；`toSceneName` 字符串（可缺）；
 *   ② **本场参与者校验**（P5-4）：`characterId` 必须 ∈ 封珠自己会读的那一批角色珠
 *      （`findOpenDialogueBeads` 单读口，**不新造第二套"本场"口径**）——否则 400 + 针；
 *   ③ **目的地**（W-4）：有 `toSceneName` ⇒ 复用 S2 唯一翻译口
 *      `DialogueService._resolveInviteDestination`（→ `_resolveDestinationSceneId`；唯一命中才用，
 *      多命/无命/域名 ⇒ 拒 + 针，**不猜 id、不回落到前端给的 sceneId**）；
 *      只有 `sceneId` ⇒ 权威目的地照用该 id；若它不是当前场景，用 `SceneNameResolver` 补一个展示名
 *      （供玩家邀约合成输入说「同往<地名>」）；同场不补、名称解析失败不阻断（合成句回落通用句）。
 *      ★同场归一（`sceneId===当前场景 ⇒ toScene:null`）在服务层做：那里才有幕间的 `fromScene`。
 *
 * 为什么闸在路由：`400 + 针` 需要 HTTP 面；且位次在 sealing 锁/任何写副作用之前（400 不留半截锁）。
 * ★缺省 `playerInvite == null` ⇒ 本函数**不被调用**（零查库、零打针、零行为）。
 *
 * 探针（单行键值）：`邀请-玩家 档= 珠= 角色= 去向= 结果=拒 原因=参数非法|非本场参与者|地名未命中`
 *   · `结果=建` 那一行在服务层（`closeDialogue`，W-2），本闸只出"拒"；
 *   · `DIALOGUE_INVITE=off` ⇒ 本闸跳过（与邀请线同开关；off = 旧行为逐字）。
 *
 * @param {{playerInvite:*, gameId:string, saveId:string}} p
 * @returns {Promise<{ok:boolean, playerInvite?:{characterId:string, sceneId:string|null, toSceneName:string|null},
 *   status?:number, reason?:string, message?:string}>}
 */
async function validatePlayerInvite({ playerInvite, gameId, saveId } = {}) {
  const slot = String(saveId || '').slice(-8);
  const charId = String((playerInvite && playerInvite.characterId) || '').trim();
  const rawSceneId = (playerInvite && playerInvite.sceneId != null) ? String(playerInvite.sceneId).trim() : '';
  const rawName = (playerInvite && playerInvite.toSceneName != null) ? String(playerInvite.toSceneName).trim() : '';
  const reject = (reason, message, extra = '') => {
    try {
      require('../utils/probeLogger').probe('邀请-玩家',
        `档=${slot} 珠=${extra.beadId || '-'} 角色=${charId || '-'}`
        + ` 去向=${rawSceneId || rawName || '同场'} 结果=拒 原因=${reason}`);
    } catch (_) { /* 埋点静默 */ }
    return { ok: false, status: 400, reason, message };
  };

  if (playerInvite == null || typeof playerInvite !== 'object' || Array.isArray(playerInvite)) {
    return reject('参数非法', '邀请参数不合法');
  }
  if (!charId) return reject('参数非法', '邀请参数不合法（缺少角色）');

  // ② 本场参与者校验（P5-4）：判据 = 封珠自己会读的那批角色珠（单读口，判例㉑）
  let open = null;
  try { open = await DialogueBeadService.findOpenDialogueBeads(gameId, saveId); } catch (_) { open = null; }
  const characterBeads = open && open.characterBeads;
  const sharedBead = (open && open.sharedBead) || null;
  if (!characterBeads || typeof characterBeads.has !== 'function' || !characterBeads.has(charId)) {
    return reject('非本场参与者', '你要邀的人不在此处', { beadId: sharedBead && sharedBead.entryId });
  }

  // ③ 目的地（W-4）：地名 ⇒ 复用 S2 唯一翻译口反查（唯一命中才用；多命/无命/域名 ⇒ 拒 + 针）
  let sceneId = rawSceneId || null;
  let toSceneName = null;
  if (rawName) {
    // ★用法与"她邀你"侧**同一处**（`_resolveInviteDestination` → `_resolveDestinationSceneId`）：
    //   探针 `邀请-反查 档= 珠=- 角色= 地名= 结果=命中|多命|无命|域名 场景=` 由那一处出，
    //   本闸不另写第二份反查、也不另立第二套探针（判例㉑ 一事一口）。
    let resolved = null;
    try {
      resolved = await DialogueService._resolveInviteDestination(
        { characterId: charId, sceneId: rawSceneId || null, toSceneName: rawName, reason: '' },
        {
          gameId,
          saveId,
          currentSceneId: (sharedBead && ((sharedBead.spacetime && sharedBead.spacetime.sceneId) || sharedBead.sceneId)) || ''
        }
      );
    } catch (_) { resolved = null; }
    if (!resolved || resolved.unresolved === true || !resolved.sceneId) {
      // ★不猜：多命/无命/域名一律拒（W-4 逐字"唯一命中才用"）
      return reject('地名未命中', `没找到「${rawName}」这个地方`, { beadId: sharedBead && sharedBead.entryId });
    }
    sceneId = String(resolved.sceneId);
    toSceneName = rawName;
  }
  // ★2026-12-17（玩家邀约输入正确性）：前端从可及列表选去处时只传 sceneId；
  //   合成玩家输入要能说「邀她同往<地名>」，所以在此补展示名（权威 id 仍是 sceneId）。
  //   同场（就在这儿）保持 null：本就不需要说“同往某处”，也避免把「同场」当专名。
  if (!toSceneName && sceneId) {
    const curSceneId = String((sharedBead && ((sharedBead.spacetime && sharedBead.spacetime.sceneId) || sharedBead.sceneId)) || '');
    if (String(sceneId) !== curSceneId) {
      try {
        const nm = await require('../services/sceneNameResolver').resolve(gameId, sceneId);
        if (nm && nm !== '某处') toSceneName = String(nm).trim() || null;
      } catch (_) { /* 名称解析失败不阻断邀请；合成输入回落通用句 */ }
    }
  }
  return { ok: true, playerInvite: { characterId: charId, sceneId: sceneId || null, toSceneName } };
}

/**
 * @POST /api/dialogue
 * 生成AI对话响应
 */
router.post('/', validateBody(dialogueSchemas.sendMessage), async (req, res) => {
  try {
    const { message, content, characterId, gameId, aiSettings, saveId, moduleType, isExperienceGeneration, contextRounds, mode, clientMessageId, useScriptwriterMode } = req.body;
    // 从认证中间件获取用户ID
    const userId = req.userId;

    // TRACK-2026-0722-WATCH: 统一解析 gameId（slug → _id），避免 Character.find({ gameId }) 等查询为空
    const resolvedGameId = gameId ? (await GameService.findByIdOrSlug(gameId))?._id?.toString?.() || gameId : null;

    const userMessage = message || content;
    if (!userMessage || !userMessage.trim()) {
      return ResponseUtil.error(res, '消息内容不能为空', 400);
    }

    // v2.0: 支持 moduleType 分发（dialogue/memory/experience）
    const type = moduleType || (isExperienceGeneration ? 'experience' : 'dialogue');

    // ★★DIALOGSEAL-P2B（令 §一-6 · 检查点①）：开新对话/续珠前查**服务端** sealing 锁。
    //   病：封珠链最坏 +8s（审计不压缩·雷定音），期间再开对话 = 同档两链并发写（熵增）。
    //   药：有锁 ⇒ 409 seal_pending（前端进等待态）；锁由封珠链 finally 清 + 60s TTL 兜底。
    //   · 只挡 dialogue 型且带 saveId（memory/experience 非开对话链不挡）；
    //   · 位次：validateBody/空消息 之后、CrossDomainGuard 与 AI 生成**之前**（零副作用）；
    //   · 不挡：GET 类 / 传音 / 观测台 / 催凝练（本处只此一处）。
    if (type === 'dialogue' && saveId) {
      const sealGate = await SealLock.assertNoSeal({ saveId });
      if (!sealGate.ok) return rejectSealPending(res, sealGate);
    }

    // ★T4/INV-1（D4）：**一辰一展开态** —— 路上展开（open 移动珠）未收口时不许在场景内开口。
    //   ★闸位：`validateBody` 之后、业务（AI 生成/落珠）之前（C-3）；仅对场景对话链生效。
    if (type === 'dialogue' && saveId) {
      const crossGate = await CrossDomainGuard.assertEntry({
        gameId: resolvedGameId, saveId, intent: 'send_dialogue'
      });
      if (!crossGate.ok) {
        return ResponseUtil.error(res, crossGate.message, crossGate.status, {
          code: crossGate.code,
          intent: 'send_dialogue',
          domain: crossGate.expansion ? crossGate.expansion.domain : null,
          beadId: crossGate.expansion ? crossGate.expansion.beadId : null
        });
      }
    }

    // ★2026-12-20 世界落定互斥（读口）：若此时有本档的演化/日凝练落定在途，等它完成再读历史/在场。
    //   位次：所有闸之后、generateResponse（读历史+调 AI）之前；不改任何闸的判据。
    if (type === 'dialogue' && saveId && WorldSettlementService.isSettling(String(saveId))) {
      await WorldSettlementService.waitForIdle(String(saveId));
    }

    // MULTI-DIALOGUE-P0: 透传 mode（single/scene），后端默认 single 保持兼容
    // TD-P2: 透传 useScriptwriterMode（千目凝珠剧本师路径，默认 false）
    const response = await DialogueService.generateResponse(userMessage, characterId, userId, resolvedGameId, aiSettings, saveId, type, contextRounds || 1, mode, clientMessageId, useScriptwriterMode);
    // ★W-0（TD-20261226-CHAR-AND-INTEL-FIX）：显式角色 ID 不存在 ⇒ 明确 404，拒绝静默用默认角色林婉顶替
    if (response && response.code === 'CHARACTER_NOT_FOUND') {
      return ResponseUtil.error(res, response.message || '目标角色不存在', 404);
    }
    // ★★DIALOGSEAL-P2A · B-3（additive）：新增 `dialogue:{phase,roundCount,maxRounds,sealed}`；
    //   **旧字段逐字不动**（旧前端天然忽略新键，新前端读它判"已封"）。无对话 ⇒ `dialogue:null`。
    if (response && typeof response === 'object') {
      response.dialogue = buildDialogueBlock(response.dialogueMeta);
    }
    ResponseUtil.success(res, response);
  } catch (error) {
    Logger.error('对话生成失败:', error);
    ResponseUtil.error(res, '对话生成失败: ' + error.message, 500);
  }
});

/**
 * @POST /api/dialogue/preview
 * 预览对话 Prompt（不调用 AI、不推进时间、不写记忆）
 * Body: { message, characterId, gameId, saveId, aiSettings?, contextRounds? }
 */
router.post('/preview', async (req, res) => {
  try {
    const { message, content, characterId, gameId, aiSettings, saveId, contextRounds, mode } = req.body;
    const userId = req.userId;
    const userMessage = message || content;

    // TRACK-2026-0722-WATCH: 统一解析 gameId（slug → _id）
    const resolvedGameId = gameId ? (await GameService.findByIdOrSlug(gameId))?._id?.toString?.() || gameId : null;

    if (!userMessage || !userMessage.trim()) {
      return ResponseUtil.error(res, '消息内容不能为空', 400);
    }

    // MULTI-DIALOGUE-P0: scene 模式下动态加载在场角色
    const effectiveMode = mode || 'single';
    let presentCharacters = [];
    let previewCharacter = null;
    let previewCharacterId = characterId;
    if (effectiveMode === 'scene' && saveId) {
      presentCharacters = await DialogueService._getPresentCharacters(saveId, resolvedGameId);
      previewCharacter = presentCharacters[0] || null;
      previewCharacterId = previewCharacter?._id?.toString() || characterId;
    } else {
      previewCharacter = await DialogueService.getCharacter(characterId);
      presentCharacters = previewCharacter ? [previewCharacter] : [];
    }

    // 并行获取所需数据（与 generateResponse 对齐，但跳过时间推进与 AI 调用）
    const [dbSettings, userCharacter, gameCharacters] = await Promise.all([
      DialogueService.getAISettings(userId),
      userId ? DialogueService.getUserCharacter(userId, saveId) : null,
      resolvedGameId ? Character.find({ gameId: resolvedGameId }) : Promise.resolve([])
    ]);

    const allCharacterNames = [
      ...config.defaults.characters.map(c => c.name),
      ...gameCharacters.map(c => c.name).filter(Boolean)
    ];
    const uniqueCharacterNames = [...new Set(allCharacterNames)];

    // ── ★TD-20261003-NAMEECONOMY（F-6 甲闸·预览链与实链同源收窄·SETTINGS-P2 先例）──
    //   注入名单 = 在场者 ∪ 无 _id 模板名 ∪ 相识/闻名已至；缺省诚实（null ⇒ 不收窄·旧行为）。
    let injectableCharacterNames = uniqueCharacterNames;
    try {
      if (saveId) {
        const AcquaintanceService = require('../services/acquaintanceService');
        const _kn = await AcquaintanceService.getKnowableNames({
          gameId: resolvedGameId, saveId,
          allCharacters: [...config.defaults.characters, ...gameCharacters]
        });
        injectableCharacterNames = AcquaintanceService.narrowRosterByCognition({
          uniqueCharacterNames,
          defaultCharacters: config.defaults.characters,
          gameCharacters,
          presentCharacters,
          knowable: _kn
        });
        // 探针 `可用名单-收窄`（档尾 6 位·恒打含 0·用名非 ID·构建处打）
        try {
          require('../utils/probeLogger').probe('可用名单-收窄',
            `档=${String(saveId).slice(-6)} 链=preview 全量=${uniqueCharacterNames.length} 收窄后=${injectableCharacterNames.length} 截去=${uniqueCharacterNames.length - injectableCharacterNames.length} 名单=${injectableCharacterNames.join('、') || '（空）'}${_kn ? '' : ' 判定=null(缺省诚实·未收窄)'}`);
        } catch (_) { /* 埋点静默 */ }
      }
    } catch (rosterErr) {
      Logger.warn('[dialogue/preview] 甲闸名单判定失败（降级不收窄·旧行为）:', rosterErr.message);
      injectableCharacterNames = uniqueCharacterNames;
    }

    const settings = aiSettings || dbSettings;
    // SETTINGS-P2-2026-0722 方案A：与 generateResponse 对齐，补挂 DB modules 并传入 buildPrompt，保证预览与实际链路双写同源
    if (settings && !settings.modules && dbSettings?.modules) {
      settings.modules = dbSettings.modules;
    }
    const matchingEntries = await DialogueService.getMatchingWorldbookEntries(userMessage);
    const worldbookContent = DialogueService.formatWorldbookContent(matchingEntries);

    // DC-01 Phase 4: 预览 Prompt 也应用用户自定义 tokenBudget
    const tokenBudget = settings?.context?.tokenBudget || null;

    const { promptResult, contextUsage } = await DialogueService.buildPrompt(
      userMessage, previewCharacter, worldbookContent, userCharacter, resolvedGameId,
      previewCharacterId, injectableCharacterNames, saveId, contextRounds || 1, userId,
      { mode: effectiveMode, presentCharacters, tokenBudget, aiSettings: settings }
    );
    const prompt = Array.isArray(promptResult) ? promptResult.join('\n') : promptResult;
    const promptSections = DialogueService.parsePromptSections(prompt);

    ResponseUtil.success(res, {
      prompt,
      promptLength: prompt.length,
      sections: promptSections,
      contextUsage,
      hasWorldSection: prompt.includes('【天下大势】')
    }, '对话 Prompt 预览成功');
  } catch (error) {
    Logger.error('对话预览失败:', error);
    ResponseUtil.error(res, '对话预览失败: ' + error.message, 500);
  }
});

/**
 * @GET /api/dialogue/history
 * 获取对话历史
 *
 * P1-F06 修复：必须按 saveId 过滤，避免多存档/多用户串数据。
 * 可选过滤：gameId、userId、characterId（characterId 同时匹配单条对话的 characterId
 * 与群像对话的 participants）。
 *
 * P1 历史归类增强：
 * - offset: 分页偏移（默认 0）
 * - date: 按 createdAt 日期过滤（YYYY-MM-DD）
 * - 默认返回轻量字段，不返回大字段
 */
router.get('/history', async (req, res) => {
  try {
    const { saveId, gameId, userId, characterId, date } = req.query;
    const limit = parseInt(req.query.limit) || 50;
    const offset = parseInt(req.query.offset) || 0;

    // saveId 为必填过滤条件：历史记录必须属于某个存档，禁止全表拉取
    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    const query = { saveId };
    if (gameId) query.gameId = gameId;
    if (userId) query.userId = userId;

    // characterId 同时匹配：
    // 1. 单角色对话的 characterId
    // 2. 群像对话 participants 列表中的角色
    if (characterId) {
      query.$or = [
        { characterId },
        { participants: characterId }
      ];
    }

    // P1: 按 createdAt 日期过滤（使用 UTC 日期边界，避免时区偏差）
    if (date) {
      const parts = date.split('-').map(Number);
      if (parts.length === 3 && parts.every(n => !isNaN(n))) {
        const [year, month, day] = parts;
        const start = new Date(Date.UTC(year, month - 1, day));
        const end = new Date(Date.UTC(year, month - 1, day + 1));
        query.createdAt = { $gte: start, $lt: end };
      }
    }

    // P1: 默认投影轻量字段，避免返回 aiResponse 中可能包含的大对象
    // BUG-2026-0721: 必须返回 clientMessageId，否则前端历史合并时无法与 localStorage 中的本地条目对齐，
    // 导致同一 round 的 user/assistant 全部显示为重复和"未同步"。
    const projection = {
      _id: 1,
      userMessage: 1,
      aiResponse: 1,
      characterId: 1,
      participants: 1,
      saveId: 1,
      gameId: 1,
      userId: 1,
      clientMessageId: 1,
      createdAt: 1
    };

    const history = await Dialogue.find(query, projection)
      .populate('characterId', 'name')
      .sort({ createdAt: -1 })
      .skip(offset)
      .limit(limit);

    // P1: 并行补充 gameTime（来自 dialogue_snapshots），用于前端日期分组
    const dialogueIds = history.map(h => h._id?.toString()).filter(Boolean);
    let snapshotMap = new Map();
    if (dialogueIds.length) {
      try {
        const snapshots = await DialogueSnapshot.find(
          { dialogueId: { $in: dialogueIds } },
          { dialogueId: 1, gameTime: 1 }
        ).lean();
        snapshots.forEach(s => snapshotMap.set(s.dialogueId?.toString(), s.gameTime));
      } catch (snapErr) {
        Logger.warn('[history] 读取快照失败（非阻塞）:', snapErr.message);
      }
    }

    const result = history.map(h => {
      const obj = h.toObject ? h.toObject() : h;
      const gameTime = snapshotMap.get(obj._id?.toString()) || null;
      return { ...obj, gameTime };
    });

    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('获取对话历史失败:', error);
    ResponseUtil.error(res, '获取对话历史失败', 500);
  }
});

/**
 * @GET /api/dialogue/history/dates
 * 按 createdAt 日期聚合对话数量（P1 用于前端日期导航）
 */
router.get('/history/dates', async (req, res) => {
  try {
    const { saveId, gameId, userId } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    const query = { saveId };
    if (gameId) query.gameId = gameId;
    if (userId) query.userId = userId;

    const pipeline = [
      { $match: query },
      {
        $group: {
          _id: {
            year: { $year: '$createdAt' },
            month: { $month: '$createdAt' },
            day: { $dayOfMonth: '$createdAt' }
          },
          count: { $sum: 1 }
        }
      },
      { $sort: { '_id.year': -1, '_id.month': -1, '_id.day': -1 } }
    ];

    const raw = await Dialogue.aggregate(pipeline);
    const data = raw.map(item => ({
      date: `${item._id.year}-${String(item._id.month).padStart(2, '0')}-${String(item._id.day).padStart(2, '0')}`,
      count: item.count
    }));

    ResponseUtil.success(res, data);
  } catch (error) {
    Logger.error('获取对话日期聚合失败:', error);
    ResponseUtil.error(res, '获取对话日期聚合失败', 500);
  }
});

// ══════════════════════════════════════════════════════════════════════
// ★★V-22f S-1（`TD-20261214-V22F-SYNC` §一 · additive）：`/active` 回包带
//   `recentClientMessageIds: string[]` —— 让前端能区分「后端已落库但 /history 首屏没载入」
//   与「真的只在本地」（历史三态化里「已落库未载入」这一态的数据源）。
//
// 口径（令 §一 S-1）：`Dialogue` 按 `saveId` 查、`createdAt` 倒序取最近 **N=20** 轮、只取
//   `clientMessageId`；每条只认非空字符串（空/非字符串滤掉，前端只按字符串 cid 对齐）。
//
// ★**fail-open**（逃生读口不许二次制造错误，与 `/active` 同纪律）：查询/投影任何异常 ⇒ `[]`
//   + warn 痕，**不 500、不改变 active 既有语义**（`recentClientMessageIds` 只是 additive 参考源）。
// ★无 open 珠的路径（`{active:false}`）回 `recentClientMessageIds: []`（令 §一 S-1 逐字）——
//   此时「发送中」由前端在途判据（`state._dialogueLoading` / 刚发窗口）覆盖，不靠 cids。
// ══════════════════════════════════════════════════════════════════════
const V22F_RECENT_CLIENT_MESSAGE_ID_LIMIT = 20;

async function readRecentClientMessageIds(saveId) {
  if (!saveId) return [];
  try {
    const query = Dialogue.find({ saveId, clientMessageId: { $nin: [null, ''] } })
      .sort({ createdAt: -1 })
      .limit(V22F_RECENT_CLIENT_MESSAGE_ID_LIMIT)
      .select('clientMessageId');
    const rows = await (query && typeof query.lean === 'function' ? query.lean() : query);
    if (!Array.isArray(rows)) return [];
    return rows
      .map((row) => (row && typeof row.clientMessageId === 'string' ? row.clientMessageId.trim() : ''))
      .filter(Boolean);
  } catch (readErr) {
    Logger.warn('[Dialogue] /active 读 recentClientMessageIds 失败（fail-open 按空）:', readErr && readErr.message);
    return [];
  }
}

/**
 * ★★DLGLOCK L-6（`TD-20261214-DLGLOCK` §一 · **逃生①**）：**当前 open 对话珠读口**（F5/重进恢复用）。
 *
 * 【病（`INV-20261214-DLG-MOVETIME` §2.4 一手）】前端 `dialogueMeta` **没有任何启动恢复路径**：
 *   刷新后 `phase=null`、结束按钮隐藏（`hud.js:229`）、即使可见点击也直接 return
 *   （`interactions.js:874 if (!state.dialogueMeta) return`）⇒ 乙案（后端锁 /move /time）一落地就是**硬软锁**：
 *   玩家只剩「打字把对话续上再点结束」或等 30~45min 超时。
 *
 * 【药（本读口）】按 `saveId` 读**当前唯一 open 共享珠**，返回恢复对话层与结束按钮所需五格。
 *   · 判据 = `DialogueBeadService.findOpenDialogueBeads`（**既有单读口**；`eventType:'dialogue'` 且
 *     `phase != closed`。**不新造**"第二套本场口径"，也不裸查 `phase==='open'`——C-1 注释同纪律）；
 *   · 返回 `entryId / phase / roundCount / maxRounds / participants / lastSegments`；
 *   · 无 open 珠 ⇒ `{ active:false }`（前端按"无会话"处理，零行为）。
 *
 * ★**fail-open**（逃生读口不许二次制造错误）：读口异常 ⇒ 一律 `{ active:false }` + warn 痕，
 *   **不 500**（锁已在前端/后端闸里；读口再报错会让玩家彻底没路）。★只读：不写库、不置锁、不推辰。
 *
 * 契约（additive 新端点，不改任何既有端点形状）：
 *   `GET /api/dialogue/active?saveId=…&gameId=…`（gameId 可选，缺省从存档反查）
 */
router.get('/active', async (req, res) => {
  try {
    const saveId = String(req.query.saveId || '').trim();
    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }
    let gameId = String(req.query.gameId || '').trim();
    // gameId 可选：缺省从存档反查（只读；读不到 ⇒ 按"无 open 珠"返回，宁空勿错）
    if (!gameId) {
      try {
        const { UserSave } = require('../models');
        let q = UserSave.findById(saveId);
        if (q && typeof q.select === 'function') q = q.select('gameId');
        if (q && typeof q.lean === 'function') q = q.lean();
        const saveDoc = await q;
        gameId = saveDoc && saveDoc.gameId ? String(saveDoc.gameId) : '';
      } catch (_) { gameId = ''; }
    }
    let open = null;
    try {
      open = await DialogueBeadService.findOpenDialogueBeads(gameId, saveId);
    } catch (readErr) {
      Logger.warn('[Dialogue] /active 读 open 珠失败（fail-open 按无会话）:', readErr && readErr.message);
      // ★V-22f S-1：无 open 珠路径也回 `recentClientMessageIds: []`（形状恒定，旧字段逐字不动）
      return ResponseUtil.success(res, { active: false, recentClientMessageIds: [] });
    }
    const shared = (open && open.sharedBead) || null;
    if (!shared || !shared.entryId) {
      return ResponseUtil.success(res, { active: false, recentClientMessageIds: [] });
    }
    const meta = (shared.vrc && shared.vrc.dialogue_meta) || {};
    const rawSegments = Array.isArray(meta.segments) ? meta.segments : [];
    // 只回最后 3 段（恢复对话层"她上一句"够用；不回整场，防响应体膨胀）
    const lastSegments = rawSegments.slice(-3).map((seg) => ({
      speakerId: (seg && (seg.speakerId || seg.characterId)) || null,
      speakerName: String((seg && (seg.speakerName || seg.type)) || ''),
      text: String((seg && (seg.text || seg.content)) || '')
    }));
    const participants = Array.isArray(shared.participants)
      ? shared.participants.map((p) => String((p && (p.id || p.characterId)) || p || '')).filter(Boolean)
      : [];
    // ★V-22f S-1：最近 N=20 轮已落库 cid（fail-open；只 additive，不影响上面任何既有字段）
    const recentClientMessageIds = await readRecentClientMessageIds(saveId);
    return ResponseUtil.success(res, {
      active: true,
      entryId: shared.entryId,
      phase: meta.phase || 'open',
      roundCount: (typeof meta.roundCount === 'number') ? meta.roundCount : null,
      maxRounds: (typeof meta.maxRounds === 'number') ? meta.maxRounds : 9,
      participants,
      lastSegments,
      recentClientMessageIds
    });
  } catch (error) {
    // 逃生读口：任何异常都**不 500**（见上 fail-open）
    Logger.warn('[Dialogue] /active 异常（fail-open 按无会话）:', error && error.message);
    try { return ResponseUtil.success(res, { active: false, recentClientMessageIds: [] }); } catch (_) { return res.status(204).end(); }
  }
});

/**
 * @POST /api/dialogue/close
 * P1-CB：显式关闭当前对话辰珠（封珠），推进 1 辰，跨天触发日凝练
 * P2-CB：支持 closeReason / pendingDestination / monologues
 * Body: { gameId, saveId, closeReason?, pendingDestination?, monologues? }
 */
/**
 * ★TD-20270102-CLOSING-FREE-INPUT（方案甲 · 纯只读预检）：从玩家自由结束输入解析明确异地目的地。
 * 零写库、零推辰、不调 AI、不置锁；供前端在点「结束」且输入非空时先确认是否需要「结束并前往」。
 */
router.post('/resolve-closing-destination', async (req, res) => {
  try {
    const { gameId, freeText, currentSceneId } = req.body || {};
    const resolvedGameId = gameId
      ? ((await GameService.findByIdOrSlug(gameId))?._id?.toString?.() || gameId)
      : null;
    const r = await DialogueService.resolveClosingFreeDestination(freeText, {
      gameId: resolvedGameId,
      currentSceneId: currentSceneId ? String(currentSceneId) : null
    });
    return ResponseUtil.success(res, r, 'ok');
  } catch (e) {
    Logger.warn('[Dialogue] /resolve-closing-destination 异常（按无匹配降级，不阻断结束）:', e && e.message);
    return ResponseUtil.success(res, { matched: false, sceneId: null, sceneName: '', extractedPlace: '', ambiguousPlace: '' }, 'ok');
  }
});

router.post('/close', async (req, res) => {
  // ★★DIALOGSEAL-P2B（令 §一-6）：封珠链开始前置锁 ⇒ 下方 `finally` 必清（异常路径也清）。
  let sealArmed = false;
  // ★★MANUALCLOSE（W-2）：手动收束轮在途互斥的释放句柄（finally 必放）
  let releaseManualRound = null;
  // ★★MANUALCLOSE T-6（令 §二之补2）：requestId 幂等登记（running/done；finally 结算）
  let manualRequestArmed = false;
  let manualRequestId = null;
  // T-6：只有"成功落地"才留 done（5xx 失败允许再试）；catch 里置 false
  let manualRequestSettledOk = true;
  try {
    // ★★V-14 P5 W-1（令 §二 W-1）：新增**可选** `playerInvite`；缺省 `undefined` ⇒ 老行为逐字
    //   （下方 `if (playerInvite != null)` 整段不执行：不查库、不打针、不进服务层新分支）。
    // ★★MANUALCLOSE W-1（令 §一）：新增**可选** `manualSealRound:true`（玩家点「结束」时带）；
    //   缺省 `undefined`/`false` ⇒ 下方收束轮整段不执行 ⇒ 旧行为**逐字**（不查库、不跑 AI、回包不加键）。
    //   `mode`/`characterId`/`useScriptwriterMode` = 收束轮的**同链上下文**（与 `/api/dialogue` 同源；
    //   仅在 `manualSealRound===true` 时被使用，缺省按 scene 派生/不启用剧本师）。
    //   `requestId` = ★T-6 幂等键（可选；前端每次点结束生成一次，重试/重发共用 ⇒ 封珠只发生一次）。
    //   ★★B3（TD-20261214-B3-CLOSELEAVE · B-3/B-5）`syntheticMessage` = 玩家所选/自定义的结束/邀约动作句
    //     （可选；缺省/空白/不合法/kill ⇒ 服务层 `resolveClosingSyntheticMessage` 回落默认；校验在服务层）。
    const {
      gameId, saveId, closeReason, pendingDestination, monologues, playerInvite,
      manualSealRound, mode, characterId, useScriptwriterMode, requestId,
      syntheticMessage, closingFreeText
    } = req.body;
    const userId = req.userId;
    const isManualSeal = manualSealRound === true;
    manualRequestId = (typeof requestId === 'string' && requestId.trim()) ? requestId.trim() : null;

    if (!gameId || !saveId) {
      return ResponseUtil.error(res, 'gameId 和 saveId 为必填参数', 400);
    }

    // ★TD-20270102-CLOSING-FREE-INPUT：现场自由结束输入前置闸（在任何锁/AI/写库前 400 明示原因，绝不静默回落默认句）
    if (closingFreeText != null && closingFreeText !== '') {
      if (typeof closingFreeText !== 'string') {
        return ResponseUtil.error(res, '结束输入格式不正确（应为文本）', 400, { code: 'CLOSING_FREE_INPUT_INVALID', maxLength: 80 });
      }
      if (closingFreeText.trim() !== '') {
        const chk = DialogueService.validateClosingFreeInput(closingFreeText);
        if (!chk || chk.ok !== true) {
          return ResponseUtil.error(res, (chk && chk.reason) || '结束输入未通过校验', 400, {
            code: 'CLOSING_FREE_INPUT_INVALID',
            reason: (chk && chk.reason) || '未通过校验',
            maxLength: (chk && chk.maxLength) || 80
          });
        }
      }
    }

    // ★★DIALOGSEAL-P2B（检查点②·再封珠）：已有 sealing 锁 ⇒ 409（同一时刻只许一条封珠链）。
    //   位次：在 D-6 地点闸与任何写副作用之前；锁的置/清全部经 SealLock 单写口。
    {
      const sealGate = await SealLock.assertNoSeal({ saveId });
      if (!sealGate.ok) return rejectSealPending(res, sealGate);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ★★MANUALCLOSE **T-6 幂等**（令 §二之补2）：同一 `requestId` 只封一次、只推一次辰。
    //   · `running`（重试中/在途）⇒ 409 `seal_pending`（与"封珠中"同形；前端进等待态，不当失败）
    //   · `done`（已成功落地过）⇒ 200 `alreadyClosed:true`，**不再跑收束轮/不再进封珠链**（零二次推辰）
    //   · 无 requestId（旧客户端）⇒ 不启用键，走既有"进程内互斥 + W-7 再读 + CAS"护栏
    // ══════════════════════════════════════════════════════════════════════════
    if (isManualSeal && manualRequestId) {
      const reqState = ManualSealMutex.requestState(manualRequestId);
      if (reqState === 'running') {
        return rejectSealPending(res, { message: '封珠中，请稍候…' });
      }
      if (reqState === 'done') {
        try {
          require('../utils/probeLogger').probe('封珠-回包',
            `分支=already_closed 档=${String(saveId).slice(-8)} 源=manual_seal_requestId 幂等=命中`);
        } catch (_) { /* 埋点静默 */ }
        return ResponseUtil.success(res, { alreadyClosed: true, phase: DIALOGUE_PHASE.CLOSED });
      }
      manualRequestArmed = ManualSealMutex.beginRequest(manualRequestId);
    }

    // ★★MANUALCLOSE（W-2/C-3）：**进程内 saveId 互斥** —— 收束轮是一次 AI 调用（最多 3×30s + 退避）且在
    //   `beginSeal` **之前**跑 ⇒ 期间没有 DB 锁；连点/重放必须在这里挡住（否则 = 双 AI 收束轮）。
    //   位次：既有 sealing 闸之后、任何收束/封珠副作用之前；`finally` 必放。
    if (isManualSeal) {
      releaseManualRound = ManualSealMutex.tryBegin(saveId);
      if (!releaseManualRound) {
        // 同档已有手动收束轮在途 ⇒ 与"封珠中"同形（前端进既有等待态，不是失败）
        return rejectSealPending(res, { message: '封珠中，请稍候…' });
      }
    }

    // TRACK-2026-0722-WATCH: 统一解析 gameId（slug → _id）
    const resolvedGameId = (await GameService.findByIdOrSlug(gameId))?._id?.toString?.() || gameId;

    // ★★D-6 · M5（TD-20261026-D6 · 雷 2026-10-26 定音）：
    //   `pendingDestination` 由客户端原样回传 ⇒ 这里补一道地点闸。
    //   · 非地点（域/未知）⇒ **只剥 `sceneId`（置 null）**，保留 summary/action/characterId/targetCharacterId；
    //     **不 400**（保客户端兼容），不迁 NPC；probe `D6-close-剥域`。
    //   · 为什么保留 summary：那是"她说的话"（intent 记录），不是"她到了"；
    //     "不把 intent 当已到达"由 M5b（modelProvider 日凝练展开条件）守。
    //   · `sceneId:null` 是既有合法态（AI 提取路径恒如此；前端/`/respond` 已有守卫）。
    let safePendingDestination = pendingDestination;
    try {
      if (pendingDestination && typeof pendingDestination === 'object' && pendingDestination.sceneId) {
        const SceneTopologyService = require('../services/sceneTopologyService');
        const placeCheck = (typeof SceneTopologyService.assertPlaceTarget === 'function')
          ? await SceneTopologyService.assertPlaceTarget({
            gameId: resolvedGameId, sceneId: pendingDestination.sceneId
          })
          : { ok: true, reason: 'place', sceneName: '' };   // 测试桩缺方法 ⇒ 跳过（生产恒有）
        if (!placeCheck.ok) {
          safePendingDestination = { ...pendingDestination, sceneId: null };
          try {
            const { probe } = require('../utils/probeLogger');
            probe('D6-close-剥域', `档=${String(saveId).slice(-8)} 目标=${pendingDestination.sceneId}`
              + ` 名称=${placeCheck.sceneName || '-'} 原因=${placeCheck.reason}`);
          } catch (_) { /* 埋点静默 */ }
        }
      }
    } catch (e) {
      // 闸本身失败：不阻断封珠（入口/落点另有守卫），但要留痕
      Logger.warn('[Dialogue] /close 地点闸失败（不阻断封珠）:', e && e.message);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ★★V-14 P5 W-1/W-4（令 §二）：玩家邀她同行 —— **可选入参**的入口闸。
    //   位次：D-6 地点闸之后、sealing 锁与任何写副作用**之前**（400 不推进辰、不建幕间、不留半截锁）。
    //   缺省 `playerInvite == null` ⇒ 整段不执行（旧客户端逐字零行为）。
    //   开关：`DIALOGUE_INVITE=off` ⇒ 与服务层同闸跳过（off = 旧行为逐字），只留一条 info 痕。
    // ══════════════════════════════════════════════════════════════════════════
    let safePlayerInvite = null;
    if (playerInvite != null) {
      let inviteLineOn = false;
      try { inviteLineOn = require('../services/inviteMarker').isEnabled(); } catch (_) { inviteLineOn = false; }
      if (!inviteLineOn) {
        Logger.info('[Dialogue] /close 收到 playerInvite 但 DIALOGUE_INVITE=off ⇒ 忽略（旧行为逐字）');
      } else {
        const p5Gate = await validatePlayerInvite({ playerInvite, gameId: resolvedGameId, saveId });
        if (!p5Gate.ok) {
          return ResponseUtil.error(res, p5Gate.message, p5Gate.status || 400, {
            code: 'PLAYER_INVITE_REJECTED',
            reason: p5Gate.reason || null
          });
        }
        safePlayerInvite = p5Gate.playerInvite;
      }
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ★★MANUALCLOSE **W-2 / W-7 / C-3**（令 §一 §二之补）：手动封珠 = 玩家主动收束的一轮收束
    //   ★★B3（TD-20261214-B3-CLOSELEAVE）：结束 = 纯收束，**不移动玩家**（位置仍只由 /move 或同行抵达写）；本路由不写位置。
    //
    //   顺序（硬约束·不可换）：
    //     ① 进程内 saveId 互斥（上面已取）→ ② **再读一次 open 共享珠**（W-7/C-5；
    //     已 closed / 不存在 ⇒ **不跑收束**、直接按"已封"回包）→ ③ 收束轮（8s 硬超时，
    //     不落珠 C-2）→ ④ 封珠（`beginSeal` 在下面，仍**在收束轮之后** = C-3）。
    //   ★失败/超时（W-4/W-8）：`runManualSealRound` 内部已降级为 `{ok:false}`（**不抛**）
    //     ⇒ 这里照常走既有 `beginSeal` + `closeDialogue`（早块/兜底语义逐字）；绝不出现"封不了"。
    // ══════════════════════════════════════════════════════════════════════════
    let sealRoundResult = null;
    if (isManualSeal) {
      // ② W-7/C-5：收束轮发起前**再读**一次 open 共享珠（同一判据 = `findOpenDialogueBeads`，不新造）。
      let openBeadNow = null;
      try {
        const nowRead = await DialogueBeadService.findOpenDialogueBeads(resolvedGameId, saveId);
        openBeadNow = (nowRead && nowRead.sharedBead) || null;
      } catch (readErr) {
        Logger.warn('[Dialogue] /close 收束轮前再读 open 珠失败（按无珠处置·不跑收束）:', readErr && readErr.message);
        openBeadNow = null;
      }
      if (!openBeadNow) {
        // 已 closed/不存在 ⇒ 不跑收束、不封珠（无珠可封）⇒ 按"已封"幂等回包（C-5/W-7）
        try {
          require('../utils/probeLogger').probe('封珠-回包',
            `分支=already_closed 档=${String(saveId).slice(-8)} 源=manual_seal_round 无 open 珠`);
        } catch (_) { /* 埋点静默 */ }
        return ResponseUtil.success(res, {
          alreadyClosed: true,
          phase: DIALOGUE_PHASE.CLOSED
        });
      }
      // ③ 收束轮（同 `generateResponse` 链；`mode/characterId/useScriptwriterMode` 由前端随请求带，
      //    缺省 scene（主窗口默认向）——单角色对话由前端显式带 single+characterId）。
      //    ★T-2：内部自带最多 3 次尝试/退避；★T-6：`requestId` 三次尝试共用（幂等键只在外层用）。
      //    ★★V-23 W-6（TD-20261214-V23-TIMEOUTSEAL）：`deferHistory:true` ⇒ 收束轮**不写史**，
      //      写史载荷随成功结果返回，由本路由在 `closeDialogue` **成功之后**写（手动+兜底同受益；
      //      防"珠没封、史里却有她告别"的孤儿史行）。
      sealRoundResult = await DialogueService.runManualSealRound({
        gameId: resolvedGameId,
        saveId,
        userId,
        characterId: characterId || null,
        mode: mode === 'single' ? 'single' : 'scene',
        useScriptwriterMode: useScriptwriterMode === true,
        requestId: manualRequestId,
        deferHistory: true,
        // ★V-24 P2 W-7/W-8：快捷动作替换合成输入（缺省逐字回落）；env kill（只关）⇒ 按缺省走
        syntheticMessage: config.features.dialogueQuickActionsKill ? null : syntheticMessage,
        // ★★P5J I-4（additive）：本轮玩家邀约（仅在入口闸放行后存在；缺省 null ⇒ 收束轮逐字旧行为）。
        //   `dialogueService.runManualSealRound` 只在 judge 开启且邀约在场时把它转成
        //   `internalOptions.inviteAsk`（仅邀约在场才加键 ⇒ M-1a 深比锚保绿）。
        playerInvite: safePlayerInvite,
        // ★TD-20270102-CLOSING-FREE-INPUT：仅非空字符串时条件传键，未传时入参对象逐字旧形状
        ...(typeof closingFreeText === 'string' && closingFreeText.trim() ? { closingFreeText } : {})
      });
    }

    // ★★DIALOGSEAL-P2B（令 §一-6 · 封珠链「开始前 beginSeal」）：手动 /close 与九息封顶轮
    //   走同一把服务端锁（刷新逃离不了）。beadEntryId/startedAtChen 取自**本次要封的那颗
    //   open 共享珠**（与 closeDialogue 同源预读，不新造判据；辰源唯一 = PendingState.chenOf）。
    //   · 无 open 珠 ⇒ 本次是 no_open_bead（不置锁：省掉无意义的置/清一对写）；
    //   · beginSeal 内部失败静默（锁是体验闸，不阻断封珠）⇒ sealArmed 保持 false，finally 不清。
    try {
      const { sharedBead: sealBead } = await DialogueBeadService.findOpenDialogueBeads(resolvedGameId, saveId);
      if (sealBead?.entryId) {
        const startedAtChen = require('../services/pendingState').chenOf(sealBead.spacetime || null);
        sealArmed = await SealLock.beginSeal({ saveId, beadEntryId: sealBead.entryId, startedAtChen });
      }
    } catch (sealBeginErr) {
      Logger.warn('[Dialogue] /close 置 sealing 锁失败（不阻断封珠）:', sealBeginErr && sealBeginErr.message);
    }

    const result = await DialogueBeadService.closeDialogue({
      gameId: resolvedGameId,
      saveId,
      userId,
      closeReason,
      pendingDestination: safePendingDestination,
      monologues,
      // ★V-14 P5 W-1：缺省 null ⇒ closeDialogue 段 2.7 之后不建玩家幕间（老行为逐字）
      playerInvite: safePlayerInvite,
      // ★★MANUALCLOSE（additive·缺省不传 ⇒ 旧行为逐字）：
      //   C-1 来源标（`closeReason` 保持 natural，另写 metadata.dialogueCloseOrigin='player_end'）；
      //   W-9 收束轮的决断/邀约意向透传（不落珠 ⇒ 只有这条内存通道能让冲突闸看见本轮 invite）。
      ...(isManualSeal ? {
        dialogueCloseOrigin: 'player_end',
        ...(sealRoundResult && sealRoundResult.ok ? {
          stayIntent: sealRoundResult.stayIntent,
          stayCharacterId: sealRoundResult.stayCharacterId,
          stayBlockStatus: sealRoundResult.stayBlockStatus,
          inviteIntent: sealRoundResult.inviteIntent,
          // ★FIX1-CLOSING（2027-01-01）：仅当收束轮真产出非空 AI 条目时透传给 closeDialogue 并珠；
          //   items 为空/失败回退 ⇒ 不传此键（closeDialogue 零新增写库，逐字旧行为）。
          ...(Array.isArray(sealRoundResult.items) && sealRoundResult.items.some(p => p && typeof p !== 'string' && String(p.content || '').trim())
            ? { closingRoundItems: sealRoundResult.items } : {}),
          // ★★P5J I-4（additive·缺省不传 ⇒ 旧行为逐字）：她的邀约判定（accept/decline/counter/缺块）。
          //   `closeDialogue` 只消费判定结果，不重判；kill/无邀约 ⇒ 本键不存在。
          ...(sealRoundResult.inviteAnswer ? { inviteAnswer: sealRoundResult.inviteAnswer } : {}),
          // ★TD-20270102-CLOSING-FREE-INPUT：玩家亲笔自由结束段一并透传给 FIX1 并珠块（仅非空才传，不带则旧形状逐字）
          ...(sealRoundResult.closingPlayerText ? {
            closingPlayerText: sealRoundResult.closingPlayerText,
            closingPlayerName: await (async () => {
              try {
                const CharacterService = require('../services/characterService');
                const uc = await CharacterService.getUserCharacter(userId, saveId);
                return String(uc && (uc.name || uc.characterName) || '').trim() || '玩家';
              } catch (_) { return '玩家'; }
            })()
          } : {})
        } : {})
      } : {})
    });

    // ★★DIALOGSEAL-P2A · R-3/R-4：封珠回包探针（消费 sealed/autoSealed/advanceResult，避免死字段；
    //   同时让三分支可归因：normal / already_closed / no_open_bead）。
    const _sealProbe = (branch, extra = '') => {
      try {
        require('../utils/probeLogger').probe('封珠-回包',
          `分支=${branch} 档=${String(saveId).slice(-8)} ${extra}`.trim());
      } catch (_) { /* 埋点静默 */ }
    };

    if (!result) {
      // ★★DIALOGSEAL-P2A · B-4 形状③（**真无会话**）：200 { closed:false, reason:'no_open_bead' }，
      //   不再 404。与"已封"（形状②·alreadyClosed）**必须区分**：前者=没开过会话，后者=已收口，
      //   前端对二者处置不同（前者可提示"当前无对话"，后者静默退场）。
      Logger.info(`[Dialogue] /close 未找到未关闭对话辰珠（no_open_bead）: game=${resolvedGameId} save=${saveId}`);
      _sealProbe('no_open_bead');
      return ResponseUtil.success(res, { closed: false, reason: 'no_open_bead' });
    }

    if (result.skipped === true) {
      // ★★DIALOGSEAL-P2A · B-4 形状②（**已封·幂等**）：服务返回 skipped:true（并发短路/9 息封顶已封）
      //   ⇒ 200 幂等成功，**不再 404/报错**（Q1=甲：玩家不该看到"冲突"）。前端据 alreadyClosed:true
      //   静默退场 + 一次性提示「此段已封珠」；旧前端忽略该键也不报错。
      _sealProbe('already_closed', `sealed=${result.sealed === true} 源=并发短路`);
      return ResponseUtil.success(res, {
        alreadyClosed: true,
        phase: DIALOGUE_PHASE.CLOSED
      });
    }

    // ★★V-23 W-6（TD-20261214-V23-TIMEOUTSEAL）：**收束话入史延后到封珠成功之后**——
    //   走到这里 `result` 必为「成功封珠」（无珠/已封两分支已在上方 return）⇒ 才写史；
    //   写史失败 ⇒ `historyWritten:false`，封珠照常成功（`_writeManualSealHistory` 内部不抛、探针 结果=败）。
    if (isManualSeal && sealRoundResult && sealRoundResult.ok === true && sealRoundResult.historyPayload) {
      let historyWritten = false;
      try {
        historyWritten = await DialogueService._writeManualSealHistory(sealRoundResult.historyPayload) === true;
      } catch (_) { historyWritten = false; }
      sealRoundResult.historyWritten = historyWritten;
    }

    // ★R-3：advanceResult 在此**真被消费**（回包 + 探针「已过辰」），不再是死字段。
    // ★★DIALOGSEAL-P2B · R-3（sealedSettled 失败态诚实化）：closeDialogue step4 把
    //   `timeEngine.advance`/写库异常吞在 `dialogueBeadService.js:1494-1496`（保封珠不回滚）
    //   ⇒ 仍返回 sealed:true，但 `advanceResult` 为 null = 「珠已闭、推进辰未落地」。
    //   旧回包不区分 ⇒ 前端把旧辰当新辰（甲案对表失效）。⇒ additive 补 `sealedSettled`，
    //   失败留针 `封珠-回包-时序 失败=是 原因=advance_not_settled`。
    const sealAdvanceSettled = !!result.advanceResult;
    if (!sealAdvanceSettled) {
      try {
        require('../utils/probeLogger').probe('封珠-回包-时序',
          `失败=是 原因=advance_not_settled 源=close 档=${String(saveId).slice(-8)}`);
      } catch (_) { /* 埋点静默 */ }
    }
    _sealProbe('normal', `sealed=${result.sealed === true} 自动=${result.autoSealed === true} 已过辰=${result.advanceResult ? '是' : '否'}`);
    ResponseUtil.success(res, {
      // ★★B-4 形状①（正常封珠）：既有成功字段**逐字保持**，只 additive 补 alreadyClosed:false。
      alreadyClosed: false,
      // TD-20260915-MOVEMENT-PHASE 案C：对话珠相位引用 constants/beadExpansion 基座
      phase: DIALOGUE_PHASE.CLOSED,
      closedEntryIds: result.closedEntryIds,
      crossedDay: result.crossedDay,
      // ★★P2B·R-3（additive）：false = 封珠已闭但「推进辰/落库」被吞 ⇒ 别把旧辰当新辰。
      sealedSettled: sealAdvanceSettled,
      advanceResult: {
        gameTime: result.advanceResult?.gameTime || null,
        crossedHours: result.advanceResult?.crossedHours || []
      },
      // ★★V-18-R1（令 §十一 · P3 R-1）：手动封珠后前端要弹「同行」→ 需要**珠上的有效去向**。
      //   病：`/close` 回包原来只到 advanceResult，前端 `dest = pinnedDestination || result.data.pendingDestination`
      //      **读不到** ⇒ 邀请不在封珠那一轮时手动封珠永远不弹（雷今天就是手动封的）。
      //   药：additive 补一格，值 = `closeDialogue` 已算好的 `pendingDestinationWrite`（invite 优先、
      //      空场景严格 `sceneId:null`、带时效）；**既有字段逐字不动**，旧前端忽略该键即可。
      pendingDestination: result.pendingDestination || null,
      // ★★V-19 P2c · X-5（TD-20261214-XUZHU-P2C · additive）：**可续信号**（前端"接着讲"提示留 V-24）。
      //   形状 `{ok, reason, prevEntryId}`，来源 = `closeDialogue` 的 `buildContinuableSignal`（只判本珠资格，
      //   **不自动开珠**）。★按**存在性** additive：桩/旧调用（无 `result.continuable`）⇒ **不出键**，
      //   既有回包形状逐字不变（v19-manual-close V22-4a / dialogseal-p2b-be B2 的逐字形状锚据此保绿）。
      ...(result.continuable ? { continuable: result.continuable } : {}),
      // ★★MANUALCLOSE（W-3/W-4 · additive）：**仅手动封珠**才出本块——
      //   ① 收束轮成功：`{ sealed:true, sealRound:{ text, stay, items } }`；前端在 `_afterSeal` **之前**上屏
      //      （C-4：不复用 `updateDialogueUI`，封珠后再置封珠态）；
      //   ② ★T-4（令 §二之补2）**失败必须明说**：最终失败 ⇒ `{ manualSealRound:{status:'failed',
      //      reason:'超时|网络|内容失败', attempts} }`（**封珠照常成功**=本回包 alreadyClosed:false）。
      //      前端提示「她没能接上话，已按原样封珠」+ 原因码（不弹错误弹窗压屏）。
      //   · 旧前端忽略该键即可；缺省（非手动）⇒ 旧回包形状**逐字**。
      ...(isManualSeal && sealRoundResult ? (sealRoundResult.ok ? {
        sealed: true,
        sealRound: {
          text: sealRoundResult.text,
          // HISTORY-UX H1b additive：只消费同一纯投影；旧后端/缺格仍为 null，不补 standard。
          ...DialogueService.resolveManualSealChainReceipt(sealRoundResult),
          stay: sealRoundResult.stayIntent ? sealRoundResult.stayIntent.stay === true : null,
          items: sealRoundResult.items,
          roundIndex: sealRoundResult.roundIndex,
          maxRounds: sealRoundResult.maxRounds,
          // ★★V-22（TD-20261214-V22-HISTORY · 令 H-3/H-4）：收束话是否已入史（**additive**）。
          //   true = 已写 Dialogue+快照（历史面板下次拉取可见）；false = 写史失败但**封珠照常成功**，
          //   归因看探针 `手动收束-史 结果=败 原因=`。旧前端忽略该键即可（缺省/非手动路不出本键）。
          historyWritten: sealRoundResult.historyWritten === true,
          // ★★P5J D2/I-4（additive）：回包 `line`（她拒绝/改期的那句话；accept/缺块时不强求）。
          //   只在本轮真跑过判定时出键（kill/无邀约 ⇒ 旧回包形状逐字）。
          ...(sealRoundResult.inviteAnswer ? {
            inviteAnswer: {
              decision: sealRoundResult.inviteAnswer.decision || null,
              line: sealRoundResult.inviteAnswer.line || ''
            }
          } : {})
        }
      } : {
        manualSealRound: {
          status: 'failed',
          reason: sealRoundResult.reason || '内容失败',
          attempts: sealRoundResult.attempts || 0
        }
      }) : {})
    });
  } catch (error) {
    Logger.error('关闭对话辰珠失败:', error);
    // ★T-6：5xx 真失败 ⇒ 不留 `done`（允许重试；否则一次失败会把 requestId 永久钉死）
    manualRequestSettledOk = false;
    ResponseUtil.error(res, '关闭对话辰珠失败: ' + error.message, 500);
  } finally {
    // ★★MANUALCLOSE T-6：requestId 幂等登记结算——成功落地 ⇒ `done`（重放不再封/不再推辰）；
    //   5xx 失败 ⇒ 删登记（可重试）。release 失败静默（不影响主链）。
    if (manualRequestArmed && manualRequestId) {
      try { ManualSealMutex.settleRequest(manualRequestId, manualRequestSettledOk); } catch (_) { /* 静默 */ }
    }
    // ★★MANUALCLOSE（W-2）：进程内收束轮互斥**必放**（正常返回 / already_closed 短路 /
    //   no_open_bead / 抛异常 都要放，否则该档"永远封珠中"）。
    if (releaseManualRound) {
      try { releaseManualRound(); } catch (_) { /* 释放幂等，静默 */ }
    }
    // ★★DIALOGSEAL-P2B（令 §一-6）：**finally 必须清锁**——正常返回 / no_open_bead /
    //   already_closed 幂等短路 / 抛异常（如 closeDialogue reject）都要清，否则半截锁
    //   只能等 60s TTL（玩家被封珠中卡住 = 体验事故）。endSeal 内部失败静默 + TTL 兜底。
    if (sealArmed) {
      try {
        await SealLock.endSeal({ saveId: req.body && req.body.saveId });
      } catch (sealEndErr) {
        Logger.warn('[Dialogue] /close 清 sealing 锁失败（TTL 60s 兜底）:', sealEndErr && sealEndErr.message);
      }
    }
  }
});

module.exports = router;
