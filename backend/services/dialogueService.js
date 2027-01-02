const axios = require('axios');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const Logger = require('../utils/logger');
const { assertExternalAIAllowed } = require('../utils/testExternalAiGuard');
const DialogueContextBuilder = require('./dialogueContextBuilder');
const DialoguePromptBuilder = require('./dialoguePromptBuilder');
const normalizeCharacterData = require('../utils/normalizeCharacterData');
const { withDerivedObservationProtocol } = require('../utils/observationProtocolFallback'); // D5：群像 lean 读口观法兜底
const { isSystemPlaceholder, getEffectiveHexagram } = DialoguePromptBuilder;
const ResponseParser = require('./responseParser');
const CharacterService = require('./characterService');
const WorldbookService = require('./worldbookService');
const TemplateAssembler = require('./templateAssembler');
const MovementBeadService = require('./movementBeadService');
const DialogueBeadService = require('./dialogueBeadService');
const ScheduleService = require('./scheduleService');
const PendingUtterance = require('./pendingUtterance');
const { isTruncatedResponse } = require('../utils/aiResponseValidator'); // TD-QMZ-1677FIX FIX-3
// ★2026-12-23 轻量版：主回答真实 usage 归一（只观测，不改请求体/不改返回正文）
const AiUsage = require('../utils/aiUsage');
// TD-20260915-MOVEMENT-PHASE 案C：对话珠相位词表单源化——引用 constants/beadExpansion 基座
const { DIALOGUE_PHASE } = require('../constants/beadExpansion');
// ★★DIALOGSEAL-P2B（令 TD-20261212-DIALOGSEAL-P2B §一-6）：封珠等待期 sealing 锁唯一读写口。
//   九息封顶轮 = 封珠链开始前 beginSeal、链落地/异常后 endSeal（接线在 generateResponse）。
const SealLock = require('../utils/sealLock');

/**
 * 将导演提示词持久化到 backend/logs/scriptwriter-prompts.log
 * 用于 TRACK-02 A/B 实测时快速查看完整 Prompt，不被监控日志冲散
 */
function logScriptwriterPrompt(meta, prompt) {
  try {
    const logFile = require('../utils/logPath').logFilePath('scriptwriter-prompts.log'); // 支持 DAHUANG_LOG_DIR 干净目录
    const logDir = path.dirname(logFile);
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const entry = [
      `\n${'='.repeat(80)}`,
      `[${new Date().toISOString()}] saveId: ${meta.saveId || 'unknown'} | gameId: ${meta.gameId || 'unknown'}`,
      `playerMessage: ${(meta.playerMessage || '').substring(0, 200)}`,
      `presentCount: ${meta.presentCount || 0} | mode: ${meta.mode || 'unknown'}`,
      `${'-'.repeat(80)}`,
      prompt,
      `${'='.repeat(80)}\n`
    ].join('\n');
    fs.appendFileSync(logFile, entry, 'utf8');
  } catch (e) {
    Logger.warn('[Scriptwriter] 写入提示词日志文件失败:', e.message);
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// ★★V-19 P2B2-FIX S-2：**早块暂存（进程内）**——她的早块决断不再被扔
//
//   病（令 §〇 真机）：第 5 息 AI 给了合法留块（`{"stay":true,"reason":"雨要落，就一起淋…"}`），
//     第 9 息（机器判的收束轮）没给块 ⇒ 早块被丢弃 + 收束轮无块 ⇒ `使用=兜底`，她的"留"白说。
//   药：每轮解析到的块暂存 `lastBlock{round,data}`（key=本场共享珠 entryId，跨轮同珠才认）；
//     收束轮**有块用收束轮，无块用最后一次早块**（探针 `来源=收束轮|早块 轮=N`）。
//   ★有界：cap + TTL；只存形状合法的决断（`stayMarker.extract` 已 fail-closed）；坏块/半块**不进暂存**。
//   ★手动封珠 `/close` **不走这里**（无 AI 产物可解析）⇒ 手动路径的早块/兜底语义逐字不变（硬约束）。
// ══════════════════════════════════════════════════════════════════════════════
const STAY_CARRY = new Map();
const STAY_CARRY_CAP = 64;
const STAY_CARRY_TTL_MS = 2 * 60 * 60 * 1000;

/** 早块暂存键：同一颗共享对话珠（缺珠 id 时退化为档级键，宁少认不误认） */
function _stayCarryKey({ beadEntryId = null, saveId = null } = {}) {
  const id = String(beadEntryId || '').trim();
  return id ? `bead:${id}` : `save:${String(saveId || '-')}`;
}

/** 暂存一次早块（有界 + 只认合法形状） */
function _stayCarryRemember({ beadEntryId, saveId, round, data } = {}) {
  if (!data || typeof data.stay !== 'boolean') return;
  const key = _stayCarryKey({ beadEntryId, saveId });
  if (!STAY_CARRY.has(key) && STAY_CARRY.size >= STAY_CARRY_CAP) {
    const oldest = STAY_CARRY.keys().next().value;
    if (oldest !== undefined) STAY_CARRY.delete(oldest);
  }
  STAY_CARRY.set(key, { round: Number.isFinite(Number(round)) ? Number(round) : null, data, at: Date.now() });
}

/**
 * 取走最后一次早块（一次性；过期/不早于当前轮/不存在 ⇒ null）。
 * ★`currentRound` 给定时只认 `早块轮 < 当前轮`（不许拿"同轮/未来"的块当早块 —— 防跨珠误用）。
 */
function _stayCarryTake({ beadEntryId, saveId, currentRound = null } = {}) {
  const key = _stayCarryKey({ beadEntryId, saveId });
  const rec = STAY_CARRY.get(key);
  if (!rec) return null;
  STAY_CARRY.delete(key);                               // 一次性取走（取到与取不到都清，防陈旧挂住）
  if (Date.now() - Number(rec.at || 0) > STAY_CARRY_TTL_MS) return null;
  const cur = Number.isFinite(Number(currentRound)) ? Number(currentRound) : null;
  if (cur != null && rec.round != null && Number(rec.round) >= cur) return null;
  return rec;
}

/** 清早块暂存（测试接缝 / 封珠后清理；key 缺省 ⇒ 清空） */
function _stayCarryClear({ beadEntryId, saveId } = {}) {
  if (beadEntryId == null && saveId == null) { STAY_CARRY.clear(); return; }
  STAY_CARRY.delete(_stayCarryKey({ beadEntryId, saveId }));
}

// ══════════════════════════════════════════════════════════════════════════════
// ★★MANUALCLOSE（TD-20261214-MANUALCLOSE · 手动封珠 = 玩家主动结束的一轮收束；★★B3 起「结束 ≠ 离开」：不预设玩家起身/离开）
//
//   令 §二之补 P1 裁决（硬约束）：
//     · **C-2 不落珠**：收束轮**不调** `appendRound`、不改 `roundCount`，只产内存 `{text, stayIntent}`；
//     · **C-3** 收束轮早于 `SealLock.beginSeal` ⇒ AI 在途期间无 DB 锁（进程内互斥在 `utils/manualSealMutex`）；
//     · **W-4/W-10** 超时：只放弃等待、**不撤回请求**；超时/晚到**零写库**（靠"不落珠"天然成立）；
//     · **W-8** `success===false`（200 形状失败）⇒ 失败回退（早块/兜底），**不许当台词上屏**。
//   令 §二之补2（雷 2026-12-14 定：乙案 + 兜底 + 重试 + 前端可见）：
//     · **T-1 单次 30s**（替代 8s）；**T-2 最多 3 次尝试**（首次+2 重试，退避 800/1600ms；
//       瞬时类[超时/网络/5xx/断连]重试 3 次，`success:false`[内容失败]只再试 1 次）；
//     · **T-4 失败明说**：最终失败回 `{ok:false,status:'failed',reason,attempts}`；**T-5 兜底链不变**；
//     · **T-8 探针**：每次尝试一行 `手动收束 尝试=N 结果= 原因= 耗时=` + 最终 `手动收束-回退 原因= 尝试=`。
//   ⇒ 本段只做两件事：①照 `directorClaimsAuditService.withTimeout` 体例的超时包装；
//     ②`runManualSealRound`（被 `/close` 调用，本身**不封珠**——封珠仍由既有 `closeDialogue` 完成）。
// ══════════════════════════════════════════════════════════════════════════════

/** T-1：收束轮**单次**硬超时（ms）=30s（替代 8s）。★测试可改 `DialogueService.MANUAL_SEAL_ROUND_TIMEOUT_MS`。 */
const MANUAL_SEAL_ROUND_TIMEOUT_MS = 30000;
/** T-2：最多 3 次总尝试（首次 + 2 重试）。 */
const MANUAL_SEAL_MAX_ATTEMPTS = 3;
/** T-2：`success:false`（内容失败）**只再试 1 次**（总尝试 ≤ 2），不无限循环。 */
const MANUAL_SEAL_CONTENT_MAX_ATTEMPTS = 2;
/** T-2：重试退避（第 1 次重试前 800ms / 第 2 次前 1600ms）。 */
const MANUAL_SEAL_RETRY_BACKOFF_MS = [800, 1600];

/**
 * ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-1）：**结束动作句单源（后端）**。
 *   默认结束句 = 「（话头落定，不再追问）」——只表示"话头收束"，**不预设玩家离开/留下**。
 *   ★不再在调用点写死：调用点只经 `resolveClosingSyntheticMessage` / 本常量取句。
 *   ★kill（`DIALOGUE_CLOSING_ACTION_KILL`，只关）⇒ 旧行为：默认句回旧「（起身，准备离开）」且忽略自定义（B3-7）。
 *   ★前端另有同名单源 `public/js/main-window/closing-action.js`（前端读不到后端常量；两端各自单源，以探针核对）。
 */
const MANUAL_SEAL_SYNTHETIC_MESSAGE = '（话头落定，不再追问）';

/** ★★B3-7：kill 回旧行为时的旧默认句（旧「（起身，准备离开）」；**只**由本常量引用，调用点禁写死） */
const MANUAL_SEAL_LEGACY_SYNTHETIC_MESSAGE = '（起身，准备离开）';

/**
 * ★★V-25 W-5（TD-20261214-V25-INVITEFIX · 令 §一 W-5）：**玩家邀她同行**的合成输入。
 *   病：玩家在封珠交接卡上选了「邀她同行」，收束正文却喂「（起身，准备离开）」⇒ 她答"你要走，我不拽你袖子"，
 *   与"邀她同行"语义冲突（真机 2026-12-14）。
 *   药：有玩家邀约（`runManualSealRound` 的 `playerInvite` 合法）⇒ 合成输入改「（起身，邀她同行）」；
 *   ★2026-12-17：有目的地名（`toSceneName`）时改为「（起身，邀她同往<地名>）」，让玩家输入本身带上去处；**只改这一支**
 *   （`player_end` 默认见上（B3 后 = 中性句、kill 时 = 旧句）；`timeout` 仍旁白「（久无回应，此处安静下来）」逐字不变）。
 *   ★W-6 来源标 `player_invite` 与文本同判据（同一个 `inviteRequested`），不另算。
 *   ★★B3（令 B-4/B3-6）：邀约句也可由玩家改（同机制）；缺省回落本常量；兜底句不可改。
 *   ★★2026-12-17：有玩家选定的目的地（`toSceneName`）时，默认邀约句带「同往<地名>」；
 *      缺名/同场 ⇒ 仍回落本常量（不让「某处/同场」这类内部标签当地名）。
 */
const PLAYER_INVITE_SYNTHETIC_MESSAGE = '（起身，邀她同行）';

/**
 * ★★V-23（TD-20261214-V23-TIMEOUTSEAL · 令 §〇 定音②）· **兜底封珠的合成输入**：
 *   30 分钟兜底封珠时玩家**不在场** ⇒ 不得替玩家说话（不冒充玩家），用**旁白**一句
 *   「（久无回应，此处安静下来）」，并写 `metadata.dialogueCloseOrigin='timeout'`。
 *   ★与手动同一构造：走 `runManualSealRound` 同一条 AI 链（不为兜底另写轻量版），只换入参标签。
 */
const TIMEOUT_SEAL_SYNTHETIC_MESSAGE = '（久无回应，此处安静下来）';

// ══════════════════════════════════════════════════════════════════════════════
// ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-1/B-3/B-5/B-6/B-7/B-8）
//   「结束对话」= 纯收束（不移动）；合成句从写死变成**可改**（结束句/邀约句），并配提示 + 硬校验。
//   本段是**后端唯一选句 + 校验单源**；调用点（`runManualSealRound`）只调 `resolveClosingSyntheticMessage`。
// ══════════════════════════════════════════════════════════════════════════════

/** ★★B-8：能力常量（缺省 on；一行回滚）。env 只能关（`DIALOGUE_CLOSING_ACTION_KILL`，只关不可开）。 */
const DIALOGUE_CLOSING_ACTION = true;
/** ★★B-8：唯一 env 口（kill switch；只关）。 */
const CLOSING_ACTION_ENV_KILL = 'DIALOGUE_CLOSING_ACTION_KILL';
/** ★★B-5：自定义动作句上限（≤20 字）。 */
const MAX_CLOSING_ACTION_LEN = 20;
/** ★★B-5：禁替她说话（她说/她答/她同意/跟我走…）。 */
const CLOSING_ACTION_FORBIDDEN_SPEAK = ['她说', '她答', '她回答', '她同意', '她答应', '她愿意', '她点头', '她起身', '跟我走', '让她走'];
/** ★★B-5：禁指令符（`#`/`[系统]`/`请扮演`…）。 */
const CLOSING_ACTION_FORBIDDEN_TOKENS = ['#', '[', ']', '请扮演', '系统指令'];

/** ★★B-8：kill 真值（只关：缺省/0/off 都不杀）。 */
function isClosingActionKilled() {
  const raw = String(process.env[CLOSING_ACTION_ENV_KILL] == null ? '' : process.env[CLOSING_ACTION_ENV_KILL]).trim().toLowerCase();
  return ['1', 'true', 'on', 'yes'].includes(raw);
}

/** ★★B-8：结束动作能力是否启用（常量 && 非 kill）。kill ⇒ 旧行为（B3-7）。 */
function isClosingActionEnabled() {
  return DIALOGUE_CLOSING_ACTION === true && !isClosingActionKilled();
}

/**
 * ★★B-5：校验玩家自定义的「结束/邀约动作句」（与前端 `closing-action.js` 同四条，互不替代）。
 *   四条：① 必须括号动作「（…）」 ② ≤20 字 ③ 禁替她说话 ④ 禁指令符。
 *   ★顺序固定：非括号 → 超长 → 替她说话 → 指令符（探针 `原因=` 取首个命中）。
 * @param {*} raw
 * @returns {{ok:Boolean, reason:String, text:String}}
 */
function validateClosingAction(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return { ok: false, reason: '空动作', text: '' };
  if (!/^（[^（）]+）$/.test(text)) return { ok: false, reason: '非括号动作', text };
  if (text.length > MAX_CLOSING_ACTION_LEN) return { ok: false, reason: '超20字', text };
  if (CLOSING_ACTION_FORBIDDEN_SPEAK.some((w) => text.includes(w))) return { ok: false, reason: '替她说话', text };
  if (CLOSING_ACTION_FORBIDDEN_TOKENS.some((t) => text.includes(t))) return { ok: false, reason: '指令符', text };
  return { ok: true, reason: '', text };
}

/** ★TD-20270102-CLOSING-FREE-INPUT：现场自由结束输入上限（80 字；与模板预设 ≤20 字路分离，绝不静默截断） */
const MAX_CLOSING_FREE_INPUT_LEN = 80;

/**
 * 现场自由结束输入校验（支持括号动作或自然口语道别；不做强制括号包装，原文透传给 AI 作玩家输入）。
 * 规则顺序：空 → 超80字（明示当前字数与超几字） → 替对方说话/表态 → 指令符。
 */
function validateClosingFreeInput(raw) {
  const maxLength = MAX_CLOSING_FREE_INPUT_LEN;
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return { ok: false, code: 'EMPTY', reason: '结束输入为空', text: '', maxLength };
  if (text.length > maxLength) {
    return {
      ok: false,
      code: 'TOO_LONG',
      reason: `结束输入已超 ${maxLength} 字上限（当前 ${text.length} 字，超 ${text.length - maxLength} 字），请删减至 ${maxLength} 字内`,
      text,
      maxLength
    };
  }
  if (CLOSING_ACTION_FORBIDDEN_SPEAK.some((w) => text.includes(w))) {
    return {
      ok: false,
      code: 'SPEAK_FOR_NPC',
      reason: '结束输入不能替对方说话、表态或替她做决定（请勿写「她说 / 她点头 / 她答应」等）',
      text,
      maxLength
    };
  }
  if (CLOSING_ACTION_FORBIDDEN_TOKENS.some((t) => text.includes(t))) {
    return {
      ok: false,
      code: 'FORBIDDEN_TOKEN',
      reason: '结束输入不能包含指令符或扮演指令（如 # / [ / ] / 请扮演 / 系统指令）',
      text,
      maxLength
    };
  }
  return { ok: true, code: '', reason: '', text, maxLength, inputKind: /^（[\s\S]+）$/.test(text) ? 'action' : 'speech_or_mixed' };
}

/**
 * ★★B-1/B-3/B-5/B-6/B-7：三路收束「合成输入」的**唯一选句函数**（结束 / 邀约 / 兜底）。
 *   规则（按优先级）：
 *     ① 兜底（`origin==='timeout'`）**不可改**：恒用旁白 `TIMEOUT_SEAL_SYNTHETIC_MESSAGE`（B-6）；
 *     ② kill（B-8）⇒ 旧行为：忽略玩家自定义，结束默认句回旧句（B3-7）；邀约仍用邀约默认句；
 *     ③ 显式 `syntheticMessage`（玩家所选/自定义）⇒ 过 B-5 校验则采用；不合法 ⇒ **回落默认句**（`校验=拒`）；
 *     ④ 缺省/空白 ⇒ 按来源回落默认句（结束=中性句；邀约=邀约句）⇒ `校验=回落`。
 *   `自定义=` 口径：**最终采用**的是否玩家自定义句（拒/回落 ⇒ 否，文本=默认）；`校验=` ∈ 过|拒|回落。
 * @param {{syntheticMessage?:*, inviteRequested?:Boolean, origin?:String, inviteDestination?:String}} [p]
 * @returns {{text:String, custom:Boolean, verdict:'过'|'拒'|'回落', reason:String}}
 */
function resolveClosingSyntheticMessage({
  syntheticMessage = null, inviteRequested = false, origin = 'player_end', inviteDestination = '',
  closingFreeText = null
} = {}) {
  const isTimeout = origin === 'timeout';
  const killed = !isClosingActionEnabled();
  // 兜底不可改：只认固定旁白（且 kill 不影响兜底）
  if (isTimeout) return { text: TIMEOUT_SEAL_SYNTHETIC_MESSAGE, custom: false, verdict: '回落', reason: '' };
  // ★2026-12-17：玩家选了目的地，合成输入必须让 AI 看见「邀她去哪儿」。
  //   只在有真实地名时拼接；「某处/同场」是内部标签，不得进玩家口吻。
  const destRaw = String(inviteDestination || '').trim();
  const inviteDest = (destRaw && destRaw !== '某处' && destRaw !== '同场') ? destRaw : '';
  const inviteFallbackText = inviteDest
    ? `（起身，邀她同往${inviteDest}）`
    : PLAYER_INVITE_SYNTHETIC_MESSAGE;
  // kill 是回滚线：邀约也回旧通用句（不拼目的地）；正常开则用带目的地的邀约句。
  const fallbackText = inviteRequested
    ? (killed ? PLAYER_INVITE_SYNTHETIC_MESSAGE : inviteFallbackText)
    : (killed ? MANUAL_SEAL_LEGACY_SYNTHETIC_MESSAGE : MANUAL_SEAL_SYNTHETIC_MESSAGE);
  // kill ⇒ 旧行为：不发自定义、默认句回旧句（B3-7）
  if (killed) return { text: fallbackText, custom: false, verdict: '回落', reason: '' };
  // ★TD-20270102-CLOSING-FREE-INPUT：现场自由结束输入（优先于预设模板句；缺省 null 时下方旧分支逐字不变）
  if (closingFreeText != null && String(closingFreeText).trim() !== '') {
    const checked = validateClosingFreeInput(closingFreeText);
    if (checked.ok) {
      return { text: checked.text, custom: true, isFreeInput: true, inputKind: checked.inputKind, verdict: '过', reason: '' };
    }
    return { text: fallbackText, custom: false, isFreeInput: false, verdict: '拒', reason: checked.reason };
  }
  // 玩家所选/自定义句（缺省/空白 ⇒ 回落默认）
  if (syntheticMessage != null && String(syntheticMessage).trim() !== '') {
    const checked = validateClosingAction(syntheticMessage);
    if (checked.ok) return { text: checked.text, custom: true, verdict: '过', reason: '' };
    return { text: fallbackText, custom: false, verdict: '拒', reason: checked.reason };
  }
  return { text: fallbackText, custom: false, verdict: '回落', reason: '' };
}

/** 最小异步等待（退避；计时器 unref 不吊住进程）。 */
function _sleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, Math.max(0, Number(ms) || 0));
    if (t && typeof t.unref === 'function') t.unref();
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// ★★V-26 P5J-2（TD-20261214-V26-P5J2 · 雷 2026-12-14 定音）：**独立判定先行**的调用参数（单源）
//
//   令 J1：短 prompt + 素材摘要 ⇒ 一行 JSON；`temperature=0`；`maxTokens≤300`；坏 JSON/缺字段**最多重试 1 次**。
//   令 J4/P4：串行后总耗时仍须 < 前端 120s 兜底（判定层单次 10s×2=20s；正文侧手动收束轮 30s×3=90s ⇒ 110s）。
//   ★**单调用不升额**（`singleAttempt`）：重试由判定层自己数（P5 `尝试=n/2`）——否则
//     `callAIAPI` 内的"截断升额重试"会与判定层重试叠乘、P5 读数失真、耗时失控。
//   ★`thinking:'disabled'`：判定只要一行 JSON，不需要思维链；开思考会占满 300 token 预算（推理耗尽）。
// ══════════════════════════════════════════════════════════════════════════════
const INVITE_JUDGE_CALL_OVERRIDES = {
  temperature: 0,
  maxTokens: 300,
  timeoutMs: 10000,
  singleAttempt: true,
  thinking: 'disabled',
  systemPrompt: require('./inviteJudgeService').SYSTEM_PROMPT
};

/** V-28b：去留独立判定的窄调用参数；与邀约判定参数同源成法、system prompt 各自独立。 */
const STAY_JUDGE_CALL_OVERRIDES = {
  temperature: 0,
  maxTokens: 300,
  timeoutMs: 10000,
  singleAttempt: true,
  thinking: 'disabled',
  systemPrompt: require('./stayJudgeService').SYSTEM_PROMPT
};

/**
 * ★T-2 重试分类的**唯一判据**：AI 失败是否"瞬时类"（超时/网络/5xx/连接断）。
 * 判据口径：axios 错误码 / HTTP 状态 / 文案关键词（`callAIAPI` 会把 ECONNABORTED 归一成一句
 * "AI 服务响应超时…"中文文案，故文案兜底必须有）；**内容失败**（安全拦截/格式/空文本）不算瞬时。
 * @param {*} error
 * @returns {Boolean}
 */
function _isTransientAiFailure(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  if (['ECONNABORTED', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED'].includes(code)) return true;
  const status = Number((error.response && error.response.status) || error.status || 0);
  if (status >= 500 || status === 429) return true;
  const msg = String(error.message || '');
  return /超时|timeout|网络|连接|断连|ECONN|socket|aborted|fetch failed|5\d\d/i.test(msg);
}

/**
 * ★2026-12-22 雷反馈：英文技术报错（如 Protocol "http:" not supported）直接塞进
 * 「天机运转受阻（…）」旁白，玩家看不懂。这里只给玩家**人话 + 下一步**；原始
 * error.message/stack 仍保留在 response.message、Logger.error、ai-call-errors.log，
 * 不丢排查细节。
 * @param {*} error
 * @returns {string}
 */
function _formatAiFailureForPlayer(error) {
  const code = String((error && error.code) || '').toUpperCase();
  const status = Number((error && ((error.response && error.response.status) || error.status)) || 0);
  const raw = String((error && error.message) || '');
  const prefix = '天机运转受阻：';

  if (code === 'AI_SAFETY_BLOCKED') {
    return '天机缄默：这段内容被 AI 服务的内容安全策略拦下了（不是你的网络或设置问题）。换个说法、避开敏感描写再试。';
  }
  // 当前最常见的一类：HTTPS_PROXY 指向 http:// 代理时，axios 会把协议改成 http:；
  // 旧代码把 https.Agent 错填进 httpAgent ⇒ ERR_INVALID_PROTOCOL（原文见日志）。
  if (code === 'ERR_INVALID_PROTOCOL' || /Protocol .+ not supported.*Expected/i.test(raw)) {
    return prefix + '本机的代理或加速器把这次 AI 连接拦住了。可以先关掉代理、加速器或 VPN，再试一次；如果本来就没开，就重启游戏试试。';
  }
  if (status === 401 || status === 403) {
    return prefix + 'AI 服务没通过密钥验证。请到「用户设置 → AI 配置」重新核对 API Key，点「测试连接」成功后再保存。';
  }
  if (status === 404) {
    return prefix + 'AI 接口地址或模型名没对上。请到「用户设置 → AI 配置」检查 Base URL 和模型，点「测试连接」确认。';
  }
  // ★2026-12-23 轻量版：402 = 账户余额不足（DeepSeek 官方错误码），旧实现落到 >=400 的
  //   "模型名/上下文/参数不兼容" 泛提示，会误导玩家改配置。单独给人话 + 下一步。
  if (status === 402) {
    return prefix + 'AI 账户余额不足了。请到服务商控制台充值后再试；DeepSeek 可在主窗口「设置」里先看余额。';
  }
  if (status === 429) {
    return prefix + 'AI 服务现在太忙，或额度/频率到了上限。请过一会儿再试；一直这样，请检查账户余额或限流。';
  }
  if (status >= 500) {
    return prefix + 'AI 服务那边暂时出了点问题（不是你填错）。请稍后再试一次；一直这样就把日志发给作者。';
  }
  if (status >= 400) {
    return prefix + 'AI 服务没接受这次请求（常见是模型名、上下文长度或参数不兼容）。请到「用户设置 → AI 配置」点「测试连接」；还不行就把日志发给作者。';
  }
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || /timeout|超时/i.test(raw)) {
    return prefix + 'AI 想了太久还是没回上来，可能是网络慢或服务正忙。请稍等几秒再试一次；开着代理或加速器的话，先关掉再试。';
  }
  if (['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH', 'ERR_NETWORK', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED'].includes(code)
    || /fetch failed|socket hang up|network error|网络/i.test(raw)) {
    return prefix + '没有连上 AI 服务（可能是网络不稳、代理没准备好，或服务暂时不可用）。请稍等几秒再试一次；开着代理或加速器的话，先关掉再试。';
  }
  return prefix + '这次 AI 没有正常回答。可以稍等几秒再试一次；若反复出现，请到「用户设置 → AI 配置」点「测试连接」，并把日志发给作者。';
}

/**
 * 超时包装（**体例照** `directorClaimsAuditService.withTimeout`：Promise.race + clearTimeout + unref）。
 * ★只放弃等待、不撤回底层请求（axios 无 abort）——晚到结果由 generateResponse 的 manualSealRound
 *   模式保证**零写库**（C-2 不落珠）。
 * @param {Promise} promise
 * @param {Number} timeoutMs
 * @param {String} code 超时错误的 `code`
 * @returns {Promise}
 */
function _withTimeout(promise, timeoutMs, code) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error('manual_seal_round_timeout');
      e.code = code || 'MANUAL_SEAL_TIMEOUT';
      reject(e);
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

// P0: axios 全局连接复用（减少 TCP 连接开销，降低 FD 压力）
const aiHttpAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 5,
  maxFreeSockets: 2,
  timeout: 60000,
  freeSocketTimeout: 30000
});
const aiHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 5,
  maxFreeSockets: 2,
  timeout: 60000,
  freeSocketTimeout: 30000
});

// TD-AITRUNC-P2（2026-09-23 雷定音）· ★**升额上限的单一出处**。
// ★雷的原则逐字：「不能写一个硬截断，还写在代码里，太难找到原因」——
//   所以此数**只定义一次**，截断重试与推理耗尽重试**共用同一个常量**，
//   禁止再在任何分支内写 50000 字面量（此前 :971 与将来任何新分支各写一份 = 又一处"找不到原因"）。
// ★★2026-09-24 **真正收成一处**（`INV-20260923-AITRUNC §九` 的挂账项）：
//   上面那句"只定义一次"当时**名为真而实未**——`modelProvider` 的"推理耗尽重试"里还写着一个
//   独立的 `50000` **字面量** ⇒ **同值不同源**：改一处不改另一处时，日志里只剩"某个分支还是老数"。
//   ⇒ 现：**唯一来源 = `modelProvider.AI_BOOST_TOKENS`**（该文件顶部·含"为什么是 50000"的完整来路）；
//     本处保留**本地标识符** ⇒ 下面 8 处调用点**零改动**。
// ★改哪里：改 `backend/services/modelProvider.js` 顶部那个常量（单点）；★改大了要留意成本/延迟（同上未压测）。
const AI_TRUNCATION_BOOST_TOKENS = require('./modelProvider').AI_BOOST_TOKENS;

// P1: 查询结果缓存（TTL 30s），减少高频重复查询
const queryCache = new Map();
const CACHE_TTL = 30000;
function getCached(key) {
  const entry = queryCache.get(key);
  if (entry && Date.now() - entry.ts < CACHE_TTL) return entry.data;
  return undefined;
}
function setCached(key, data) {
  queryCache.set(key, { ts: Date.now(), data });
}

// SETTINGS-P2-2026-0722: 旧系统已拆除（memoryService / experienceService / experienceMemoryBridge 已删除）
// 所有记忆/经历功能已迁移至 ChronicleV2

// 使用统一的模型加载
const { Character, Dialogue, Setting, WorldbookEntry, UserCharacter } = require('../models');

// ⚠️ 遗留探针（2026-09-15 标注·**暂留未删**）：每步向 http://127.0.0.1:7777/event POST 调试事件，
// 源自「对话卡顿未同步」排查会话；该调试服务器不会在生产/测试环境拉起 ⇒ 恒 ERR_CONNECTION_REFUSED。
// 前端同族探针已于 2026-09-15 整族移除（public/js/main-window/dialogue-service.js，含 8 处调用点）；
// 后端三处（本文件 / services/dialogueService.js / services/chronicleService.js）暂留待批，
// 处置建议见 docs/运志/TRACK-20260915-DEBT-SWEEP_单独开批建议.md §四。
// #region debug-point helper
const __dbgReport = (hypothesisId, location, msg, data) => {
  try {
    const http = require('http');
    const url = new URL('http://127.0.0.1:7777/event');
    const body = JSON.stringify({ sessionId: 'dialogue-hang-unsynced', runId: 'pre', hypothesisId, location, msg: `[DEBUG] ${msg}`, data, ts: Date.now() });
    const req = http.request({ hostname: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, () => {});
    req.on('error', () => {});
    req.write(body);
    req.end();
  } catch (e) {}
};
// #endregion

class DialogueService {
  /**
   * ★A-14 监控（2026-10-21）：本轮 pending 注入的内存标记。
   *   只用于观测“同一 sourceBeadId 在清口前是否被第二次注入”，不改行为。
   *   结构：Map<`${saveId}|${sourceBeadId}`, {at, clientMessageId, sharedMovementBeadId, clearedAt?}>。
   *   清口成功不立即 delete，而是打 `clearedAt` tombstone（120s）：这样"清口后极短窗口内又注入"
   *   仍能被识别为 post-clear-inject（A-14 的真实形态），而不是被误记成一次全新 inject。
   */
  static _pendingInjectionSeen() {
    if (!this.__pendingInjectionSeen) this.__pendingInjectionSeen = new Map();
    return this.__pendingInjectionSeen;
  }

  /** 清理超过 120s 的 tombstone（避免长期运行无界）。 */
  static _prunePendingInjectionSeen(seen, now = Date.now()) {
    for (const [k, v] of seen.entries()) {
      if (v && v.clearedAt && now - v.clearedAt > 120000) seen.delete(k);
    }
    if (seen.size > 2000) {
      const oldest = seen.keys().next().value;
      if (oldest) seen.delete(oldest);
    }
  }

  /**
   * ★A-14 监控：记录一次【同行来路】末拍话注入。
   *   只在 prompt 组装完成后调用；无 pending ⇒ 直接返回。
   *   事件：inject（首次）/ duplicate（清口前第二次，P2 风险）。
   */
  static _tracePendingInjection({ buildPromptResult, saveId, characterId, clientMessageId, message } = {}) {
    try {
      const handoff = buildPromptResult && buildPromptResult.journeyHandoff;
      const pending = handoff && handoff.pendingUtterance;
      if (!pending || !pending.text) return;
      const sourceBeadId = pending.sourceBeadId || null;
      if (!sourceBeadId) return;
      const key = `${String(saveId)}|${String(sourceBeadId)}`;
      const seen = this._pendingInjectionSeen();
      const prev = seen.get(key) || null;
      const now = Date.now();
      this._prunePendingInjectionSeen(seen, now);
      // A-14 三种形态：首次注入 / 清口前二次注入 / 清口后极短窗口二次注入（tombstone 命中）
      const event = !prev ? 'inject' : (prev.clearedAt ? 'post-clear-inject' : 'duplicate');
      const prevClearedMs = prev && prev.clearedAt ? now - prev.clearedAt : null;
      seen.set(key, {
        at: now,
        clientMessageId: clientMessageId || null,
        sharedMovementBeadId: handoff.sharedMovementBeadId || null,
        clearedAt: null
      });
      const line = `[pending-utterance] event=${event} save=${String(saveId)} source=${String(sourceBeadId)} shared=${String(handoff.sharedMovementBeadId || '-')} char=${String(characterId || '-')} client=${String(clientMessageId || '-')} ageMs=${prev ? now - prev.at : 0} sinceClearMs=${prevClearedMs == null ? '-' : prevClearedMs} textLen=${String(pending.text).length} msgLen=${String(message || '').length}`;
      if (event !== 'inject') Logger.warn(line); else Logger.info(line);
    } catch (_) { /* 监控静默，不影响对话 */ }
  }

  /**
   * 获取AI设置（带缓存和默认值）
   */
  static async getAISettings(userId = null) {
    // Phase 3 修复：统一使用 AIConfigResolver 读取配置
    const AIConfigResolver = require('../utils/aiConfigResolver');
    return await AIConfigResolver.getUserAISettings(userId);
  }

  /**
   * 获取角色信息（带默认值）
   * B07: 委托 CharacterService
   */
  static async getCharacter(characterId) {
    return CharacterService.getCharacter(characterId);
  }

  /**
   * MULTI-DIALOGUE-P0: 根据 saveId 的当前场景与游戏时间，加载在场角色。
   * 复用 /api/scenes/:sceneId/characters 的合并逻辑（save-specific + global）与
   * ScheduleService.querySchedule 完整优先级栈。
   */
  /**
   * ★B-1′（2026-10-29 雷令）· 在场三态快照（纯函数，零 DB）：
   *   `pos(c) = ATTACH ?? LIVE_SCHEDULE(辰格) ?? UNKNOWN` —— **UNKNOWN 必须显式**（"没有日程"≠"不在场"）。
   *   · present：有日程/位移且 effectiveLocation === 当前场景（现有逻辑口径，数组语义不变）
   *   · absent ：有日程但 effectiveLocation !== 当前场景（可判定"她不在"）
   *   · unknown：既无日程、也无账 A 位移记录 ⇒ 系统无法回答她在哪
   * ★每轮必记 `在场-快照`（unknown=0 也记 · 阴性证据）；M4：unknown 项 source='unknown'。
   * @returns {{sceneId:String, hour:*, present:Array, absent:Array, unknown:Array, unknownCount:Number, unknownNames:Array<string>}}
   */
  static _buildPresenceSnapshot({ sceneId = '', hour = null, present = [], absent = [], unknown = [] } = {}) {
    const mapPresent = (p) => ({
      characterId: String((p && (p.characterId || p._id)) || ''),
      name: String((p && (p.characterName || p.name)) || '无名'),
      source: String((p && p.presenceSource) || 'unknown'),
      location: String((p && p.presenceLocation) || '')
    });
    const mapOther = (x, withLoc) => {
      const o = { characterId: String((x && x.characterId) || ''), name: String((x && x.name) || '无名') };
      if (withLoc) o.location = String((x && x.location) || '');
      else o.source = 'unknown';
      return o;
    };
    const snap = {
      sceneId: String(sceneId || ''),
      hour,
      present: (Array.isArray(present) ? present : []).map(mapPresent),
      absent: (Array.isArray(absent) ? absent : []).map((x) => mapOther(x, true)),
      unknown: (Array.isArray(unknown) ? unknown : []).map((x) => mapOther(x, false)),
      unknownCount: 0,
      unknownNames: []
    };
    snap.unknownCount = snap.unknown.length;
    const names = snap.unknown.map((u) => u.name);
    snap.unknownNames = names.slice(0, 10).concat(names.length > 10 ? [`+${names.length - 10} 更多`] : []);
    const leaf = (id) => {
      const s = String(id || '');
      if (!s) return '-';
      const parts = s.split('/').filter(Boolean);
      return parts[parts.length - 1] || s;
    };
    const attach = snap.present.filter((p) => p.source === 'companion_displacement').length;
    const sched = snap.present.filter((p) => p.source === 'schedule').length;
    try {
      const { probe } = require('../utils/probeLogger');
      probe('在场-快照', `场景=${leaf(snap.sceneId)} 辰=${hour == null ? '-' : hour} 在场=${snap.present.length} 不在=${snap.absent.length} 未知=${snap.unknownCount} 来源=attach:${attach}/schedule:${sched}/unknown:${snap.unknownCount}`);
    } catch (_) { /* 埋点静默 */ }
    return snap;
  }

  /**
   * ★B-1′/M2：unknown 候选（纯函数·防噪声）：范围限定 = 日程全集 ∪ 账 A 位移记录者（characterStates keys）。
   *   命中 unknown 的条件：既不在这两源（无日程），也无账 A 位移记录（currentLocation/currentLocationAt）。
   * @returns {Array<string>} 升序 characterId
   */
  static _classifyUnknownCandidateIds({ scheduleIds = [], presentIds = [], characterStates = {} } = {}) {
    const scheduleSet = new Set((scheduleIds || []).map(String));
    const presentSet = new Set((presentIds || []).map(String));
    const states = (characterStates && typeof characterStates === 'object') ? characterStates : {};
    const ids = new Set([...scheduleSet, ...Object.keys(states).map(String)]);
    const out = [];
    for (const cid of ids) {
      if (scheduleSet.has(cid) || presentSet.has(cid)) continue;
      const st = states[cid] || {};
      const hasDisplacement = !!(st.currentLocation || st.currentLocationAt);
      if (!hasDisplacement) out.push(cid);
    }
    return out.sort();
  }
  /**
   * ★B-1′ 补（2026-10-29 雷自核）：unknown 两源**合并去重**（不覆盖）。
   *   源① unknownFallback（位移记录在、当前辰不可解析）；源② unknownIds 候选（无日程无位移）。
   *   同 id 只留 1 条；优先"带名字"的那个（"无名"不覆盖真名）。
   */
  /**
   * ★B-3a（2026-10-30 雷令）· **在场候选单一来源**（纯函数·P-1/P-2 共调）：
   *   候选 = 日程全集（save 专属 ∪ 全局 null 的 `characterId`）∪ 账 A 位移记录者（`characterStates` 键）。
   *   ★去重、过滤空值；顺序 = 先日程（保持舞台既有顺序），后位移-only（对象键序）。
   *   ★只算"谁可能在场"，不做位置裁决（裁决仍由 P-1 的 `effectiveLocation` / P-2 的 `applyDisplacementToPresence`）。
   * @returns {Array<string>}
   */
  static collectPresenceCandidates({ saveData = null, schedules = [] } = {}) {
    const out = [];
    const seen = new Set();
    const push = (raw) => {
      const cid = String(raw || '').trim();
      if (!cid || seen.has(cid)) return;
      seen.add(cid);
      out.push(cid);
    };
    for (const s of Array.isArray(schedules) ? schedules : []) {
      push(s && typeof s === 'object' ? s.characterId : s);
    }
    const states = saveData && saveData.worldState && saveData.worldState.runtimeState
      ? saveData.worldState.runtimeState.characterStates
      : null;
    for (const cid of Object.keys(states || {})) push(cid);
    return out;
  }
  static _mergeUnknownByIds(primary = [], secondary = []) {
    const byId = new Map();
    const hasName = (x) => !!x && x !== '无名';
    const put = (u) => {
      const id = String((u && u.characterId) || '');
      if (!id) return;
      const nm = String((u && u.name) || '');
      const cur = byId.get(id);
      if (!cur) { byId.set(id, { characterId: id, name: hasName(nm) ? nm : '无名' }); return; }
      if (!hasName(cur.name) && hasName(nm)) byId.set(id, { characterId: id, name: nm });
      else if (hasName(nm) && hasName(cur.name)) byId.set(id, { characterId: id, name: nm });
    };
    for (const u of Array.isArray(primary) ? primary : []) put(u);
    for (const u of Array.isArray(secondary) ? secondary : []) put(u);
    return Array.from(byId.values());
  }
  /**
   * ★★TD-20261109-DEEPGOVERN-R1 · R-1 C1（雷 2026-11-09 23:27 定音「可以按建议施工」）：
   *   **在场三态求值口** —— 原 `_getPresentCharacters` 的**全部函数体**原样迁入（逐字保留
   *   `_lastPresenceSnapshot` 赋值与 `在场-快照` 针·禁新增生产读点），只把返回形状扩为三态：
   *   `{ present, absent, unknown, sceneId, hour }`。
   *   ★absent 由此**首次**成为可消费返回值（改前 `return present` 把它丢弃 ⇒ prompt 无「不在场」声明）。
   *   ★absent 只来自既有三态计算（日程 / 账A位移 / 行动三源），**不用「全员−在场」减法**
   *     （4 名三态皆无者——小十七/轩辕烈金/轩辕敬辰/轩辕承——会被误标，令 §五-2）。
   *   ★`_getPresentCharacters` 变薄包装返回 `.present`（6 套测试直调 `.map` 形状不许破）。
   */
  static async _getPresenceState(saveId, gameId) {
    const { UserSave, Character, CharacterSchedule } = require('../models');
    const ScheduleService = require('./scheduleService');
    // ★★S1（TD-20260916-PRESENCE-UNIFY·主修）：**在场判定并入唯一口径** `characterPositionAuthority`
    //   病：本函数原先只读日程（`querySchedule` ⇒ `location === sceneId`）⇒ **从不读位移权威**
    //   ⇒ 同行后"面板看见她、对话链看不见她"（实测探针 `在场-过滤 在场=0`）。
    //   ★**不许**在本函数里再写一份"位移优先"判断（那就是**第四套口径**）——一律**调用**该服务：
    //     位移（同行·带**同辰判定**）⊕ 日程（写进 `effectiveLocation` 的**唯一裁决**在服务内）。
    const PositionAuthority = require('./characterPositionAuthority');
    // ★★2026-09-21 口径收敛（雷实测事故同族修复）：本函数原先**不传 `yaoChange`** ——
    //   而 `querySchedule` 的 special 层在 `!hasEvents && !hasYao` 时**直接不触发**
    //   （`scheduleService.js` 的 `findSpecialSchedule` 早退）⇒ 后果：
    //     · 舞台（`routes/scenes.js`）传变 ⇒ 决断命中 ⇒ **她有 CG**；
    //     · 对话链（本函数）不传 ⇒ 决断不命中 ⇒ 按底稿算位 ⇒ **prompt 里没她**（"场景无人在场，角色珠全剥"），
    //       VRC `allCharacters`、珠子 participants 同源受累 ⇒ **同一辰"她在不在"有两个答案**。
    //   ⇒ 来路口径**只此一处**：`decisionTrace.lastYaoChange`（与舞台共用同一函数·判例㉑ 单口径）。
    const DecisionTrace = require('./decisionTrace');

    const save = await UserSave.findById(saveId).lean();
    const worldState = save?.data?.worldState;
    const sceneId = worldState?.currentLocation;
    const gameTime = worldState?.gameTime;
    // ★R-1 C1：无场景 ⇒ 三态全空（不改判定，只把返回形状对齐三态）
    // ★G3（件①）：`inFlight` 与三态同批出现（无场景 ⇒ 无在途可谈）；旧读方只读 present/absent/unknown，零影响。
    if (!sceneId) return { present: [], absent: [], unknown: [], inFlight: [], sceneId: '', hour: gameTime?.hour ?? null };

    // 合并 save-specific 与全局日程，save-specific 覆盖全局
    const [saveSpecific, global] = await Promise.all([
      saveId ? CharacterSchedule.find({ gameId, saveId }).lean() : [],
      CharacterSchedule.find({ gameId, saveId: null }).lean()
    ]);
    const scheduleMap = new Map();
    global.forEach(s => scheduleMap.set(s.characterId?.toString(), s));
    saveSpecific.forEach(s => scheduleMap.set(s.characterId?.toString(), s));
    const schedules = Array.from(scheduleMap.values());

    const ids = schedules.map(s => s.characterId).filter(Boolean);
    const characters = ids.length
      ? await Character.find({ _id: { $in: ids }, gameId }).lean()
      : [];
    // ★D5（TD-20261111-CHARACTERCARD-D5）：群像 lean 读口不经 CharacterService.getCharacter，
    //   空观法卡在此补推导（纯读、不写库）——否则 prompt/珠/凝练三处拿到空 op。
    const enrichedCharacters = characters.map(c => withDerivedObservationProtocol(c));
    const charMap = new Map(enrichedCharacters.map(c => [c._id.toString(), c]));

    const present = [];
    // ★B-1′：可判定"她不在"与"无法回答"两态（present 数组语义零变化）
    const absent = [];
    for (const schedule of schedules) {
      const cid = schedule.characterId?.toString();
      const character = charMap.get(cid);
      if (!character) continue;

      let location = null;
      let activity = null;
      if (gameTime) {
        try {
          const result = await ScheduleService.querySchedule({
            characterId: cid,
            gameId,
            saveId,
            gameTime,
            playerContext: {},
            // ★★把「最近这次变」送进读口（与舞台同源）—— 不传 ⇒ 决断驱动的在场/活动在本链不可见
            yaoChange: DecisionTrace.lastYaoChange(save?.data, cid)
          });
          location = result?.location;
          activity = result?.activity;
        } catch (err) {
          // ★红线（雷定音）：**编程错误不当"数据缺失"** —— 必留痕且**必抛**；数据缺失可降级**但必留痕**
          if (typeof PositionAuthority.isProgrammingError === 'function' && PositionAuthority.isProgrammingError(err)) {
            Logger.error(`[_getPresentCharacters] querySchedule 编程错（不当降级·必抛）: ${err && err.name}: ${err && err.message}`);
            throw err;
          }
          Logger.warn(`[_getPresentCharacters] querySchedule 失败，降级到 baseSchedule: ${err.message}`);
          const base = schedule.baseSchedule?.get(String(gameTime?.hour ?? 0));
          location = base?.location;
          activity = base?.activity;
        }
      } else {
        const base = schedule.baseSchedule?.get(String(gameTime?.hour ?? 0));
        location = base?.location;
        activity = base?.activity;
      }

      // ★S1：**唯一裁决**在服务内（位移带同辰判定 ⇒ 生效则用位移；否则用日程解算值）
      const runtimeLocation = PositionAuthority.resolveRuntimeLocation({
        saveData: save?.data, characterId: cid, gameTime
      });
      const effectiveLocation = runtimeLocation || location;
      if (effectiveLocation === sceneId) {

        // TD-YAOCHAIN-P3 关3补（2026-08-21）：挂存档级 houtian 供 scene 群像形相行读
        // （lean 后 characterStates 为 plain object，key=characterId）
        const charState = save?.data?.characterStates?.[cid];
        // ★★A-20（2026-10-21 真机）：同行位移在场时，**活动不能继续读日程**。
        //   病：银蕊被同行带到茶肆，`Character.runtimeState.currentActivity` 仍是野味轩日程
        //   “看人斗酒”；场景面板按位移在场兜底显示“在此地逗留”，对话 prompt 却写“她正在：看人斗酒”
        //   ⇒ 同一个人两套活动，AI 把“看人斗酒”写进茶肆。
        //   修：位移在场（runtimeLocation 命中当前场景）⇒ 活动使用与面板一致的兜底「在此地逗留」；
        //   无位移（正常日程在场）⇒ 保留原 schedule activity，零其它变化。
        const displacedHere = !!runtimeLocation && runtimeLocation === sceneId;
        present.push({
          ...character,
          characterName: schedule.characterName || character.name || '无名',
          currentActivity: displacedHere
            ? '在此地逗留'
            : (activity || schedule.currentActivity || ''),
          schedule,
          // ★P6-P0：把唯一裁决的档内位置回写一层（只读），供 CharacterAgent 空间卡使用；
          //   不再让下游去全局 runtimeState 猜。
          presenceLocation: effectiveLocation,
          // ★S1：在场来源可观测（同行位移 vs 日程）——供探针/审计/回归锚区分
          presenceSource: runtimeLocation ? 'companion_displacement' : 'schedule',
          houtian: charState?.houtian || undefined
        });
      } else if (effectiveLocation) {
        // ★B-1′：有日程但不在当前场景 ⇒ 可判定'她不在'（不是 unknown）
        absent.push({ characterId: cid, name: schedule.characterName || character.name || '无名', location: effectiveLocation });
      }
    }

    // ★B-1′ 补（2026-10-29 雷自核）：**位移-only 第二遍** —— 主循环只遍历日程，
    //   「无日程 + 账 A 位移=当前场景」的人会三态全漏（凭空消失）。
    //   雷定音 Q-a：附着 > 日程 ⇒ 位移在场的人**必须**在 present。
    //   ★裁决式 `effectiveLocation = runtimeLocation || location` 一字不改；这里只补"没进循环的人"。
    //   ★批量取档（一次查询，不许循环内查库）；present 元素形状与主循环完全同形。
    const displacementStates = save?.data?.worldState?.runtimeState?.characterStates || {};
    // ★B-3a：候选来源统一走 `collectPresenceCandidates`（日程全集 ∪ 账 A 位移）；见 P-2 同调。
    const candidates = this.collectPresenceCandidates({ saveData: save?.data, schedules });
    const seenIds = new Set([
      ...present.map(p => String(p._id || p.characterId || '')),
      ...absent.map(a => String(a.characterId || '')),
      ...schedules.map(s => String(s.characterId || ''))
    ].filter(Boolean));
    const onlyDisplaced = candidates.filter(id => !seenIds.has(id));
    const unknownFallback = [];
    if (onlyDisplaced.length) {
      try {
        const docs = await Character.find({ _id: { $in: onlyDisplaced }, gameId }).lean();
        const docMap = new Map(docs.map(d => [String(d._id), d]));
        for (const id of onlyDisplaced) {
          const doc = docMap.get(id);
          if (!doc) continue;   // 无角色文档（孤儿位移）：不静默造名字
          const loc = PositionAuthority.resolveRuntimeLocation({ saveData: save?.data, characterId: id, gameTime });
          const nm = doc.name || doc.characterName || '无名';
          if (loc && String(loc) === String(sceneId)) {
            present.push({
              ...doc,
              characterName: nm,
              currentActivity: '在此地逗留',   // A-20 既有口径：位移在场不与日程活动混用
              presenceLocation: String(loc),
              presenceSource: 'companion_displacement',
              houtian: save?.data?.characterStates?.[id]?.houtian || undefined
            });
          } else if (loc) {
            absent.push({ characterId: id, name: nm, location: String(loc) });
          } else {
            // 有位移记录但当前辰不可解析 ⇒ 无法回答她在哪（显式 unknown，不消失）
            unknownFallback.push({ characterId: id, name: nm });
          }
        }
      } catch (e) {
        Logger.warn('[_getPresentCharacters] 位移-only 补入失败（不阻塞）:', e.message);
      }
    }

    // ══════════════════════════════════════════════════════════════════════════════════════════
    // ★★TD-20261106-ACTION-DOMAIN-P5 §二 D-1：**行动层并入在场候选**（她走完了 ⇒ 对话里也在场）
    //
    //   病（P3 反核 G3）：动作链只认"日程+位移" ⇒ 她自己走过来（行动 arrived/present）时，
    //     舞台看得见她（P3 `routes/scenes.js` 已接），**对话 prompt 的在场名单里却没有她**
    //     （与 2026-09-21 事故同型、方向相反）⇒ "她站在你面前却不能对话"。
    //   修：复用 P3 `actionQueryService.mapArrivedScene`（**批量一次**，只覆盖 {arrived,present}）：
    //     · 行动到达场景 === **当前对话场景** ⇒ 并入 present 候选（与场景读口同口径）；
    //     · `presenceSource='action'`（★**只增枚举值**，既有 `schedule`/`companion_displacement` 不动）；
    //     · 若她此前因日程被判 `absent` ⇒ 从 absent 剔除（同一辰只许一个答案）；
    //     · 失败 ⇒ 留痕不抛（对话链不许因行动域故障瘫痪）。
    //   ★行动层顺序与 P4 追令 B-5 一致（位移 → 行动 → 人锚/日程）：主循环的位移+日程已跑完，
    //     本遍只补"行动说她在、而日程/位移没说到"的人；已在 present 的**不重复、不覆盖**来源。
    //   ★★热路径两道防护（对话链 = 最热的读口之一，行动层只是**增益层**）：
    //     ① **未连库 ⇒ 直接跳过**（单测桩/降级启动时行动域无数据可言；不查、不阻塞——否则 mongoose
    //        的 buffering 会把请求挂住 10s）；
    //     ② **有界等待 400ms**（与 `characterPositionAuthority.NPC_SCHEDULE_TIMEOUT_MS` 同量级）——
    //        行动域慢/不可用时**让位**（超时留痕、按无行动继续），绝不许拖住对话链。
    // ══════════════════════════════════════════════════════════════════════════════════════════
    let actionMergedIds = [];
    try {
      const mongoose = require('mongoose');
      const dbReady = !!(mongoose.connection && mongoose.connection.readyState === 1);
      if (dbReady) {
        const ACTION_ARRIVED_TIMEOUT_MS = 400;
        const { ActionQueryService } = require('./actionQueryService');
        const work = ActionQueryService.mapArrivedScene({ saveId });
        work.catch(() => { /* 超时后底层查询仍可能失败 ⇒ 吞掉（避免 unhandledRejection） */ });
        const arrivedMap = await Promise.race([
          work,
          new Promise((resolve) => {
            const t = setTimeout(() => resolve('__TIMEOUT__'), ACTION_ARRIVED_TIMEOUT_MS);
            if (t.unref) t.unref();
          })
        ]);
        if (arrivedMap === '__TIMEOUT__') {
          Logger.warn(`[_getPresentCharacters] 行动层读口超时（>${ACTION_ARRIVED_TIMEOUT_MS}ms·按无行动·不阻塞对话）`);
        } else if (arrivedMap && arrivedMap.size) {
          const presentIdSet = new Set(present.map(p => String(p._id || p.characterId || '')));
          const notYet = [];
          for (const [cidRaw, arrivedScene] of arrivedMap) {
            const cid = String(cidRaw || '');
            if (!cid || presentIdSet.has(cid)) continue;          // 已在场（日程/位移）⇒ 不重复
            if (String(arrivedScene) !== String(sceneId)) continue; // 她已到的是**别的**场景 ⇒ 对话链不认她在此
            notYet.push(cid);
          }
          if (notYet.length) {
            const docs = await Character.find({ _id: { $in: notYet }, gameId }).lean();
            const docMap = new Map(docs.map(d => [String(d._id), d]));
            for (const cid of notYet) {
              const doc = docMap.get(cid);
              if (!doc) continue;                                  // 无角色文档（孤儿行动）：不静默造名字
              // ★同一辰只许一个答案：她此前被日程判"不在"⇒ 撤回那条 absent
              const ai = absent.findIndex(a => String(a.characterId) === cid);
              if (ai >= 0) absent.splice(ai, 1);
              present.push({
                ...doc,
                characterName: doc.characterName || doc.name || '无名',
                // A-20 既有口径：位移/行动在场 ≠ 日程活动（不许把日程活动写成"她此刻在做的"）
                currentActivity: '在此地逗留',
                presenceLocation: String(sceneId),
                presenceSource: 'action',
                houtian: save?.data?.characterStates?.[cid]?.houtian || undefined
              });
              presentIdSet.add(cid);
              actionMergedIds.push(cid);
            }
          }
          // ★D-2 探针（逐字）：只在**真并入**时打（本函数是高频读口——零并入不打，避免刷屏）
          if (actionMergedIds.length) {
            try {
              require('../utils/probeLogger').probe('对话-在场',
                `场景=${sceneId} 并入=${actionMergedIds.join(',')} 来源=action`);
            } catch (_) { /* 埋点静默 */ }
          }
        }
      }
    } catch (e) {
      actionMergedIds = [];
      Logger.warn('[_getPresentCharacters] 行动层并入失败（不阻塞·按无行动）:', e.message);
    }
    // Phase 3 DEBUG: 在场角色数据结构
    if (config.env === 'development' || process.env.DEBUG_SCENE_CARD) {
      Logger.info('[DEBUG-PC] presentCharacters', {
        count: present.length,
        items: present.map(c => {
          const norm = normalizeCharacterData(c) || {};
          return {
            id: c._id?.toString?.(),
            name: c.name,
            characterName: c.characterName,
            hasCongenital: !!norm.congenital,
            hasHexagramName: !!getEffectiveHexagram(c),
            sixYaoLength: norm.congenital?.sixYao?.length,
            hasMingPan: !!norm.mingPan,
            hasObservation: !!norm.observationProtocol
          };
        })
      });
    }

    // ★B-1′/M2：unknown 候选（仅日程全集 ∪ 账 A 位移记录；不枚举全库）
    const characterStates = save?.data?.worldState?.runtimeState?.characterStates || {};
    const scheduleIds = schedules.map(s => String(s.characterId || '')).filter(Boolean);
    const presentIds = present.map(p => String(p._id || p.characterId || '')).filter(Boolean);
    const unknownIds = this._classifyUnknownCandidateIds({ scheduleIds, presentIds, characterStates });
    // ★B-1′ 补（2026-10-29 雷自核）：两源**合并去重，不覆盖**（旧写法 `unknown = docs.map(...)` 会丢掉 unknownFallback）。
    let unknown = unknownFallback.slice();
    if (unknownIds.length) {
      try {
        const docs = await Character.find({ _id: { $in: unknownIds }, gameId }).select('_id name').lean();
        unknown = this._mergeUnknownByIds(unknown, docs.map(d => ({ characterId: String(d._id), name: d.name || '无名' })));
      } catch (e) {
        Logger.warn('[_getPresentCharacters] unknown 名单补名失败（保 ID）:', e.message);
        unknown = this._mergeUnknownByIds(unknown, unknownIds.map(id => ({ characterId: id, name: '无名' })));
      }
    }
    // ★B-1′/M3：每轮必记 `在场-快照`（unknown=0 也记 · 阴性证据）
    // ★★求值的可断言影子（2026-10-30 雷定 A 案）：全仓生产读点 0 处，仅测试读取；
    //   **禁止新增生产消费者**（生产若需"在场快照"，须先有真实消费者并雷定音）。
    //   快照必须与同一次调用的返回值**逐项一致**（锚：`presence-b1-shadow`）。
    // ★★R-1 C1（防重叠兜底·令 §三-1）：**同一辰只许一个答案** —— absent 剔除 present 已含的
    //   characterId（理论不应发生：位移-only 第二遍已按 seenIds 排除、行动层并入时会 splice 撤回；
    //   这里只做返回前的**最后一道减法**，不新增第二套判定）。快照取剔除后的 absent ⇒ 与返回值逐项一致。
    const absentFinal = this._dropAbsentOverlap(present, absent);

    // ══════════════════════════════════════════════════════════════════════════════════════
    // ★★TD-20261125-GUANWAI-G3 件①（雷 2026-11-25 定音「先出 G3 的令」）· **在途事实** `inFlight`
    //
    // 病：账里已有"她几时到"（行动域 `arriveChen` / 位移账 `effectiveChen`），但求值口只回答
    //     "在/不在" ⇒ 玩家面**看不见"她在路上"**（G3 施工令 §一）。
    // 做法（只增不改形）：
    //   · 返回对象**新增** `inFlight: [{ characterId, name, toSceneId, toSceneName, remainChen }]`；
    //     `present/absent/unknown` 形状与判定**一字不动**（_getPresentCharacters 仍返回 .present）。
    //   · 两源并集（按 characterId 去重·**行动域优先**）：
    //       a) 行动域：`ActionQueryService.listActive({saveId})` **一次批量** ⇒ 只取 `status==='enroute'`
    //          且 `arriveChen > nowChen`（pending 不算"在路上"，令 §二-a）；
    //       b) 位移账：`readDisplacement(save.data, cid)`（**纯读·零查询**）⇒ `source==='decision_displacement'`
    //          且 `effectiveChen > nowChen`。
    //     ★令 §二-b 写"readTravelState 的 source/effectiveChen"，实读该函数只读 Action、不含这两键；
    //       位移账的真实读口是 `readDisplacement` ⇒ 本处按真实读口（语义仍是"位移账里未到者"）。
    //   · `remainChen = arrive/effective - nowChen`；`toSceneName` 走 `SceneNameResolver.warm`
    //     **一次 `$in` 批量**（解析不到 ⇒ ''，只给 toSceneId；不写「某处」假地名）。
    //   · 取不到 `gameTime`/`nowChen` ⇒ **整件静默跳过**（不猜不抛），留针一次。
    //   · 性能：一次求值最多多 2 次查询（行动域 listActive + 场景名 warm）；名字复用本函数已取的角色档，
    //     不为在途者再加第 3 次查询（无档者 name='无名'，渲染端不成行）。
    // ══════════════════════════════════════════════════════════════════════════════════════
    let inFlight = [];
    try {
      const { probe } = require('../utils/probeLogger');
      const nowChen = PositionAuthority.chenIndex(gameTime);
      if (nowChen == null) {
        try {
          probe('路上-求值', `角色=- 去=- 还需=- 源=- 在场数=${present.length} 在途数=0 跳过=无辰`);
        } catch (_) { /* 埋点静默 */ }
      } else {
        const flightById = new Map();   // characterId -> { characterId, toSceneId, remainChen, source }
        // ── a) 行动域（一次批量；与 readTravelState 同源，但不逐人查库） ──
        try {
          const mongoose = require('mongoose');
          const dbReady = !!(mongoose.connection && mongoose.connection.readyState === 1);
          if (dbReady && saveId) {
            const { ActionQueryService, arrivedSceneOf } = require('./actionQueryService');
            const ACTION_INFLIGHT_TIMEOUT_MS = 400;
            const work = ActionQueryService.listActive({ saveId });
            work.catch(() => { /* 超时后底层查询仍可能失败 ⇒ 吞掉（避免 unhandledRejection） */ });
            const rows = await Promise.race([
              work,
              new Promise((resolve) => {
                const t = setTimeout(() => resolve('__TIMEOUT__'), ACTION_INFLIGHT_TIMEOUT_MS);
                if (t.unref) t.unref();
              })
            ]);
            if (rows === '__TIMEOUT__') {
              Logger.warn(`[_getPresentCharacters] 在途行动读口超时（>${ACTION_INFLIGHT_TIMEOUT_MS}ms·按无行动在途·不阻塞对话）`);
            } else if (Array.isArray(rows)) {
              for (const a of rows) {
                if (String((a && a.status) || '') !== 'enroute') continue;   // 令 §二-a：只认 enroute
                const arrive = (a && a.arriveChen == null) ? null : Number(a.arriveChen);
                if (arrive == null || !Number.isFinite(arrive) || arrive <= nowChen) continue;
                const cid = String((a && a.ownerId) || '').trim();
                if (!cid || cid === 'player' || flightById.has(cid)) continue;   // 行动域优先：同人只留首条；玩家不入 NPC 在途
                // 目的地：与 readTravelState 同口径（arrivedSceneId → targetSceneId；目标为玩家 ⇒ 玩家此刻所在）
                let toSceneId = arrivedSceneOf(a);
                // ★★P4 返工②（2026-11-25 真机抓）：**goto 行动的目的地必须取出**。
                //   病：`arrivedSceneOf` 只读"已到场景"（enroute 时为空），而 `goto` 的目标是
                //   `target={type:scene,id:<sceneId>}` ⇒ 不为它兜底 ⇒ `toSceneId` 恒空 ⇒
                //   渲染层（要求"朝当前场景来"）把**所有 goto 在途者**滤掉 ⇒ 段落永远不出。
                //   真机证据：`路上-求值 角色=林婉 去=- 还需=6 源=行动域` + `路上-注入 条数=0`。
                if (!toSceneId && a.target && String(a.target.type) === 'scene') {
                  toSceneId = String(a.target.id || '');
                }
                if (!toSceneId && a.target && String(a.target.type) === 'character'
                    && String(a.target.id) === 'player') {
                  toSceneId = String(sceneId || '');
                }
                flightById.set(cid, { characterId: cid, toSceneId, remainChen: arrive - nowChen, source: '行动域' });
              }
            }
          }
        } catch (e) {
          Logger.warn('[_getPresentCharacters] 在途行动读口失败（按无行动在途·不阻塞）:', e.message);
        }
        // ── b) 位移账（纯读 save.data·零查询；行动域已有者不覆盖） ──
        try {
          const states = save?.data?.worldState?.runtimeState?.characterStates || {};
          for (const cid of Object.keys(states)) {
            if (flightById.has(cid)) continue;                               // 行动域优先
            const d = PositionAuthority.readDisplacement(save?.data, cid);
            if (!d || String(d.source || '') !== 'decision_displacement') continue;
            const arrive = d.effectiveChen == null ? null : Number(d.effectiveChen);
            if (arrive == null || !Number.isFinite(arrive) || arrive <= nowChen) continue;
            flightById.set(cid, {
              characterId: cid,
              toSceneId: String(d.location || ''),
              remainChen: arrive - nowChen,
              source: '位移'
            });
          }
        } catch (e) {
          Logger.warn('[_getPresentCharacters] 在途位移账读取失败（按无位移在途·不阻塞）:', e.message);
        }
        // ── 名字：复用本函数已取的三态名单（不再查库） ──
        const nameById = new Map();
        for (const [cid, c] of charMap) nameById.set(String(cid), c.characterName || c.name || '无名');
        for (const p of present) nameById.set(String(p._id || p.characterId || ''), p.characterName || p.name || '无名');
        for (const a of absentFinal) nameById.set(String(a.characterId || ''), a.name || '无名');
        for (const u of unknownFallback) nameById.set(String(u.characterId || ''), u.name || '无名');
        // ── 目的地展示名：一次 `$in` 批量（解析不到 ⇒ 只给 id；不写「某处」） ──
        const toIds = [...new Set([...flightById.values()].map((f) => f.toSceneId).filter(Boolean))];
        let nameMap = new Map();
        if (toIds.length) {
          try {
            const SceneNameResolver = require('./sceneNameResolver');
            nameMap = await SceneNameResolver.warm(gameId, toIds);
          } catch (e) {
            Logger.warn('[_getPresentCharacters] 在途目的地场景名解析失败（只给 id）:', e.message);
          }
        }
        inFlight = [...flightById.values()].map((f) => {
          let toSceneName = String((nameMap && nameMap.get(f.toSceneId)) || '').trim();
          if (toSceneName === '某处') toSceneName = '';                      // 解析失败回退字面量不当展示名
          return {
            characterId: f.characterId,
            name: nameById.get(f.characterId) || '无名',
            toSceneId: f.toSceneId,
            toSceneName,
            remainChen: f.remainChen
          };
        });
        // ── 针（逐人；无在途也留一条含 0） ──
        try {
          if (!inFlight.length) {
            probe('路上-求值', `角色=- 去=- 还需=- 源=- 在场数=${present.length} 在途数=0`);
          } else {
            for (let i = 0; i < inFlight.length; i += 1) {
              const r = inFlight[i];
              const src = (flightById.get(r.characterId) || {}).source || '-';
              probe('路上-求值',
                `角色=${r.name} 去=${r.toSceneName || r.toSceneId || '-'} 还需=${r.remainChen} 源=${src} 在场数=${present.length} 在途数=${inFlight.length}`);
            }
          }
        } catch (_) { /* 埋点静默 */ }
      }
    } catch (e) {
      // ★红线：取不到 ⇒ 整件静默跳过（不猜/不抛）；只留一次降级痕
      try { Logger.warn('[_getPresentCharacters] 在途事实求值失败（静默跳过·不阻塞）:', e.message); } catch (_) { /* 静默 */ }
      try {
        require('../utils/probeLogger').probe('路上-求值', `角色=- 去=- 还需=- 源=- 在场数=${present.length} 在途数=0 跳过=求值异常`);
      } catch (_) { /* 埋点静默 */ }
      inFlight = [];
    }

    // CURRENTTRIP / F-37：名字表仍可用初始 absent 解析；最终 snapshot/return 才做朝当前场景在途减法。
    const absentOutput = this._dropIncomingAbsent(absentFinal, inFlight, sceneId);

    // ★1C（2026-11-12）：在场读口批量解析「近取诸身」——模板 nearBody 文本 + 档级已系应物（一次批量）
    try {
      const { resolveNearBody } = require('./innateConstitutionService');
      const presentIds = present
        .map((p) => String((p && (p._id || p.characterId)) || ''))
        .filter(Boolean);
      for (const p of present) {
        const cid = String((p && (p._id || p.characterId)) || '');
        if (!cid) continue;
        try {
          const r = await resolveNearBody({ character: p, saveId, characterId: cid });
          if (r && (r.templateText || (r.bindings && r.bindings.length))) {
            p.nearBodyText = r.templateText || '';
            p.nearBodyBindings = r.bindings || [];
            // 兼容旧感知读口（CharacterAgent 读 innateConstitutionText）：渲染为已系文本
            // ★TD-20261113-YINGWU-OBJECT-ORIGIN-CHAINB（P3 2026-11-13 须修 2）：
            //   按象物锚点分类——无形(intangible)⇒【近取诸身】、有形⇒【远取诸物】；
            //   只有无形绑定时输出**逐字不变**（现行真库仅极阴媚骨·near）。
            if (r.bindings && r.bindings.length) {
              // ★认出闸 B 案：渲染唯一实现 = innateConstitutionService.renderNearFarText（判例㉑）
              p.innateConstitutionText = require('./innateConstitutionService').renderNearFarText(r.bindings);
            }
          }
        } catch (oneErr) {
          Logger.warn('[_getPresentCharacters] 近身应物单角色解析失败（降级）:', cid, oneErr.message);
        }
      }
    } catch (constitutionErr) {
      Logger.warn('[_getPresentCharacters] 近身应物挂载失败（降级无）:', constitutionErr.message);
    }
    this._lastPresenceSnapshot = this._buildPresenceSnapshot({
      sceneId, hour: gameTime?.hour ?? null, present, absent: absentOutput, unknown
    });
    return { present, absent: absentOutput, unknown, inFlight, sceneId, hour: gameTime?.hour ?? null };
  }

  /** F-37：最终 absent 只减「朝当前场景来」的在途者；走向别处者保留。 */
  static _dropIncomingAbsent(absent, inFlight, sceneId) {
    const incoming = new Set((Array.isArray(inFlight) ? inFlight : [])
      .filter(row => row && String(row.toSceneId || '') === String(sceneId || ''))
      .map(row => String(row.characterId || '')).filter(Boolean));
    if (!incoming.size) return Array.isArray(absent) ? absent.slice() : [];
    return (Array.isArray(absent) ? absent : []).filter(row => !incoming.has(String(row?.characterId || '')));
  }

  /**
   * ★★TD-20261109-DEEPGOVERN-R1 · R-1 C1：防重叠兜底（纯函数·**不是第二套判定**）
   *   absent 剔除 present 已含的 characterId（同一辰只许一个答案）。
   *   · present 元素 id 取 `_id` 或 `characterId`（在场两种形状）；absent 元素 id 取 `characterId`。
   *   · 非数组/空 ⇒ []（不抛——兜底不许让对话链瘫痪）。
   * @returns {Array} 剔除后的 absent（不改原数组内容）
   */
  static _dropAbsentOverlap(present, absent) {
    const list = Array.isArray(absent) ? absent : [];
    if (!list.length) return [];
    const presentIds = new Set(
      (Array.isArray(present) ? present : [])
        .map((p) => String((p && (p._id || p.characterId)) || ''))
        .filter(Boolean)
    );
    if (!presentIds.size) return list.slice();
    return list.filter((a) => a && String(a.characterId || '') && !presentIds.has(String(a.characterId)));
  }

  /**
   * MULTI-DIALOGUE-P0：根据 saveId 的当前场景与游戏时间，加载在场角色。
   * ★★R-1 C1 起本函数是**薄包装**（令 §三-1）：真实求值在 `_getPresenceState`，本函数只返回 `.present`。
   *   ——返回形状/引用语义**不变**（`routes/dialogue.js` 与 6 套测试直调 `.map` 不许破）。
   * 复用 /api/scenes/:sceneId/characters 的合并逻辑（save-specific + global）与
   * ScheduleService.querySchedule 完整优先级栈。
   */
  static async _getPresentCharacters(saveId, gameId) {
    const state = await this._getPresenceState(saveId, gameId);
    return state.present;
  }

  /**
   * 获取用户角色设定（玩家自己的角色）
   * B07: 委托 CharacterService
   */
  static async getUserCharacter(userId, saveId = null) {
    return CharacterService.getUserCharacter(userId, saveId);
  }

  /**
   * 获取匹配的世界书条目（知识库系统）
   * B07: 委托 WorldbookService
   */
  static async getMatchingWorldbookEntries(userMessage, depth = 0, options = {}) {
    return WorldbookService.getMatchingEntries(userMessage, depth, options);
  }

  /**
   * 格式化世界书内容为 prompt 文本
   * B07: 委托 WorldbookService
   */
  static formatWorldbookContent(entries) {
    return WorldbookService.formatContent(entries);
  }

  /**
   * 获取最近的移动辰珠（P0-4：移动辰珠 dialogueService 注入链路）
   * B07-2: 委托 MovementBeadService
   */
  static async getRecentMovementBead(gameId, saveId, currentSceneId = null, opts = {}) {
    // ★P2-D（P1 行11）：ownerType/ownerId/layer 透传（玩家 prompt 路径只读玩家珠）
    return MovementBeadService.getRecentMovementBead(gameId, saveId, currentSceneId, opts);
  }

  /**
   * ★P2-D（P1 行5）：来路包两跳读（玩家珠 → 共享珠 → journeyHandoff）
   * 委托 MovementBeadService（唯一读口；无 handoff ⇒ null，不编）
   */
  static async getJourneyHandoff({ gameId, saveId, movementBead } = {}) {
    return MovementBeadService.getJourneyHandoff({ gameId, saveId, movementBead });
  }

  /**
   * ★★P2-E（QIXI-20261021 · P1 行12/K-4）· **末拍话清口 = 落库成功之后**
   *
   * 做什么：一轮对话把来路段（含 `刚落脚时你说：…`）发给 AI 之后，只有**对话珠/记忆真的落库成功**
   *   才清 worldState 便签；清条件 = `journeyHandoff.pendingUtterance.sourceBeadId`（单一来源、
   *   按 id 条件清 ⇒ 不会误清下一程新便签）。旧档无 handoff/pending ⇒ 不清（没消费过不动它）。
   *
   * 为什么不是 parse 成功后清（K-4）：AI parse 成功 ≠ 珠子落库成功；旧实现写珠失败也清 ⇒ 丢话。
   * 为什么用 `journeyHandoff` 的 sourceBeadId 而不是再 `PendingUtterance.read`：
   *   prompt 只读 handoff（单一来源，P2-E）；再 read 会变成第二份"本次消费的是哪句"判据。
   *
   * @param {Object} p
   * @param {String} p.saveId
   * @param {Object|null} p.journeyHandoff 本轮 prompt 用的来路包
   * @param {Array<{status:String}>} p.bgResults `Promise.allSettled([saveDialogue, saveMemory, sense])` 结果
   * @param {Boolean} p.skipBackgroundSave 连接池压力跳过保存 ⇒ 不清（没有落库）
   * @returns {Promise<Boolean>} 是否真的清了
   */
  static async _clearConsumedPendingUtterance({ saveId, journeyHandoff = null, bgResults = [], skipBackgroundSave = false, clientMessageId = null } = {}) {
    if (!saveId || skipBackgroundSave) return false;
    const pending = journeyHandoff && journeyHandoff.pendingUtterance;
    const sourceBeadId = pending && pending.sourceBeadId;
    if (!sourceBeadId) return false;               // 本轮没有消费末拍话 ⇒ 不清
    const seen = this._pendingInjectionSeen();
    const key = `${String(saveId)}|${String(sourceBeadId)}`;
    const prev = seen.get(key) || null;
    const elapsedMs = prev ? Date.now() - prev.at : null;
    const trace = (event) => {
      try {
        Logger.info(`[pending-utterance] event=${event} save=${String(saveId)} source=${String(sourceBeadId)} shared=${String(journeyHandoff?.sharedMovementBeadId || '-')} client=${String(clientMessageId || prev?.clientMessageId || '-')} elapsedMs=${elapsedMs == null ? '-' : elapsedMs} saveDialogue=${runs[0]?.status || '-'}/${runs[0]?.value ? 'ok' : 'skip'} saveMemory=${runs[1]?.status || '-'}/${runs[1]?.value === true ? 'ok' : 'skip'}`);
      } catch (_) { /* 监控静默 */ }
    };
    const runs = Array.isArray(bgResults) ? bgResults : [];
    // ★★P3-E（P3 反核发现的 K-4 假绿）：`saveDialogue`/`saveMemory` 内部都 **catch 异常后只 log、
    //   resolve 成 fulfilled** ⇒ "status==='fulfilled'" **不能**证明落库成功（AI 成功但写珠失败
    //   仍是 fulfilled）。⇒ 判据必须看**返回值**：
    //   · saveDialogue 成功 ⇒ resolve(<dialogue 文档>)，skip/失败 ⇒ undefined；
    //   · saveMemory  成功 ⇒ **本批改为 return true**（且仅当对话辰珠真的写成功），skip/失败 ⇒ undefined/false。
    const saveDialogueOk = !!(runs[0] && runs[0].status === 'fulfilled' && runs[0].value);
    const saveMemoryOk = !!(runs[1] && runs[1].status === 'fulfilled' && runs[1].value === true);
    if (!saveDialogueOk || !saveMemoryOk) {
      Logger.warn(`[generateResponse] 落库未成功（saveDialogue=${saveDialogueOk ? 'ok' : 'skip/fail'} saveMemory=${saveMemoryOk ? 'ok' : 'skip/fail'}）⇒ 末拍话不清（下轮可再消费）`);
      trace('clear-skip');
      return false;
    }
    try {
      // ★① prompt 的唯一来源（handoff.pendingUtterance）也要消费掉，否则下一轮还会渲染同一句
      //   （P1 X-1 定音：只下一轮对话/首次开口）。★不改 A0 形状：只在 metadata 里把该子键置 null。
      let clearedHandoff = false;
      const sharedId = journeyHandoff && journeyHandoff.sharedMovementBeadId;
      if (sharedId) {
        try {
          const chronicleService = require('./chronicleService');
          await chronicleService.update(String(sharedId), { 'metadata.journeyHandoff.pendingUtterance': null });
          clearedHandoff = true;
        } catch (handoffErr) {
          Logger.warn('[generateResponse] 清 handoff.pendingUtterance 失败（下轮可能重复）:', handoffErr.message);
        }
      }
      // ★② worldState 便签（A-10 写口）按 sourceBeadId 条件清——不会误清新一程的便签。
      const cleared = await PendingUtterance.clear(saveId, sourceBeadId);
      if (cleared) Logger.info(`[generateResponse] 末拍话已消费并清理（落库成功后）sourceBeadId=${sourceBeadId}`);
      trace(cleared || clearedHandoff ? 'clear-ok' : 'clear-partial');
      // ★A-14：成功不删，打 tombstone（120s）——清口后极短窗口仍可能被下一轮读到，必须能报出来。
      if (cleared || clearedHandoff) {
        const cur = seen.get(key) || {};
        seen.set(key, { ...cur, clearedAt: Date.now() });
      }
      return !!(cleared || clearedHandoff);
    } catch (clearErr) {
      Logger.warn('[generateResponse] 清理落地后待接话失败（下轮可能重复注入）:', clearErr.message);
      trace('clear-fail');
      return false;
    }
  }

  /**
   * 将移动辰珠格式化为 Prompt 段落
   * B07-2: 委托 MovementBeadService
   */
  static formatMovementBeadContent(bead) {
    return MovementBeadService.formatMovementBeadContent(bead);
  }

  /**
   * 解析已拼接的 prompt 字符串，提取结构化 section
   * 供调试面板使用
   */
  static parsePromptSections(prompt) {
    const sections = [];
    if (!prompt) return sections;

    // 1. 系统定位（开头无【】包裹的部分）
    const systemMatch = prompt.match(/^(你是一个修仙世界的故事讲述者[\s\S]*?)(?=【|$)/);
    if (systemMatch) {
      sections.push({
        title: '系统定位',
        content: systemMatch[1].trim(),
        type: 'system'
      });
    }

    // 2. 按【标题】分割各个部分
    const lines = prompt.split('\n');
    let currentSection = null;

    for (const line of lines) {
      const titleMatch = line.match(/【([^】]+)】/);
      if (titleMatch) {
        if (currentSection) {
          sections.push(currentSection);
        }
        currentSection = {
          title: titleMatch[1].trim(),
          content: '',
          type: this._classifySectionType(titleMatch[1])
        };
      } else if (currentSection) {
        currentSection.content += (currentSection.content ? '\n' : '') + line;
      }
    }

    if (currentSection) {
      sections.push(currentSection);
    }

    return sections;
  }

  /**
   * 分类 section 类型
   */
  static _classifySectionType(title) {
    const map = {
      '系统定位': 'system',
      '当前时空': 'world',
      '世界书': 'worldbook',
      '相关知识': 'worldbook',
      '核心记忆': 'memory-core',
      '长期记忆': 'memory-long',
      '短期记忆': 'memory-short',
      '玩家角色': 'character-user',
      '当前角色': 'character-npc',
      '角色当前状态': 'stats',
      '用户输入': 'user-input',
      '输出要求': 'output',
      '与玩家的重要时刻': 'experience',
      '待回应的心事': 'experience-pending'
    };
    for (const key in map) {
      if (title.includes(key)) return map[key];
    }
    return 'general';
  }

  /**
   * ★XIANGSHU-P1-D：共振召回的 `$in` 补文档不保证顺序，不能覆盖引擎已排好的名次。
   * 输入仍是既有 id[] / lean 文档[]；输出仅按 id[] 重排，已不存在的文档不补空壳。
   */
  static _orderResonanceBeads(beadIds, beadDocs) {
    const ids = Array.isArray(beadIds) ? beadIds.map(String) : [];
    const docs = Array.isArray(beadDocs) ? beadDocs : [];
    const byId = new Map();
    for (const doc of docs) {
      const id = doc && (doc._id?.toString?.() || doc._id);
      if (id !== null && id !== undefined && id !== '') byId.set(String(id), doc);
    }
    // P1-UI-CF-ORDER：反事实把本行恢复为 docs 原序，排名锚必须转红。
    return ids.map(id => byId.get(id)).filter(Boolean);
  }

  /**
   * 构建场域·物位描述（应物系统 v1.0）
   *
   * 将场景中可见的应物编织进重卦描述，不罗列属性清单。
   * Token 预算：总 ~80 tokens，单应物 ~25 tokens。
   *
   * @param {Array} objects - 应物列表（最多3个）
   * @param {Object} celestial - 当前天象对象
   * @param {string} locationName - 场景名称
   * @param {string} atmosphere - 场景氛围
   * @returns {string} 编织后的场域描述，无应物时返回空字符串
   */
  static _buildObjectField(objects, celestial, locationName = '', atmosphere = '') {
    if (!objects || objects.length === 0) return '';

    const targets = objects.slice(0, 3);

    const hourBranch = celestial?.layers?.hour?.branch || '';
    const hourElement = celestial?.layers?.hour?.element || '';
    const timeClause = hourBranch && hourElement
      ? `${hourBranch}时${hourElement}气弥漫`
      : '';

    const scenePrefix = atmosphere || locationName || '此处';

    const objectDescriptions = [];
    for (const obj of targets) {
      if (!obj) continue;

      const name = obj.name || '无名之物';
      const congenital = obj.congenital || {};
      const element = congenital.element || '';
      const potential = congenital.potential || '';

      let potentialDesc = '';
      if (potential) {
        const parts = potential.split('→');
        if (parts.length === 2) {
          potentialDesc = `${parts[0]}而${parts[1]}`;
        } else {
          potentialDesc = potential;
        }
      }

      let desc = `${name}`;
      if (element) desc += `，${element}之质`;
      if (potentialDesc) desc += `，${potentialDesc}之势`;
      if (timeClause) desc += `，${timeClause}而`;

      const imageryMap = {
        '金': '锋芒内敛如龙在渊',
        '木': '生气隐隐如根伏土',
        '水': '其文隐隐如蝌蚪游动',
        '火': '微光跃跃如星将坠',
        '土': '厚重沉寂如丘安卧',
        '': '气象幽微'
      };
      desc += (timeClause ? '' : '，') + (imageryMap[element] || imageryMap['']);

      objectDescriptions.push(desc);
    }

    if (objectDescriptions.length === 0) return '';

    const header = `【场域·物位】\n${scenePrefix}。`;
    const body = objectDescriptions.join('。') + '。';

    return header + body;
  }

  /**
   * 构建AI提示词（新版 - 集成记忆系统、时间线存档和角色经历）
   * 拼接格式：存档时间线 > 基础设定 > 角色经历 > 核心记忆 > 长期记忆 > 短期记忆 > 用户输入
   */
  static async buildPrompt(message, character, worldbookContent, userCharacter = null, gameId = null, characterId = null, allCharacterNames = [], saveId = null, contextRounds = 1, userId = null, options = {}) {
    const requestedScriptwriterMode = options.useScriptwriterMode === true;
    const modeSource = requestedScriptwriterMode ? 'request_body' : 'legacy_default';
    const requestedMode = options.mode || 'single';
    let directorFallbackReason = null;
    // === SPRINT-29-ALIGN P0：统一上下文层 ===
    // 【QMZ-20260730-ALIGN-01 追踪】SharedContextBuilder 内部调 DialogueContextBuilder.build() 恰好一次，
    // 标准路径直接复用 sharedCtx.standardCtx——避免 _buildSaveContext 双跑（观法场域/六维/记忆查询）。
    // 共享层构建失败时回退为各路径独立构建（行为与修复前完全一致）。
    // 排查入口：docs/运志/TRACK-20260729-QMZ-REGISTRY_千目凝珠问题追踪纲领.md
    // 2026-08-24 个人提示词接线（user-settings.html 世界书背景补充/前置提示词——NSFW 等私人内容落点，雷定音）：
    // 读 UserSettings.prompts（userId 隔离）→ 挂 ctx.userPrompts → DialoguePromptBuilder 渲染【个人前置提示词】/【个人世界书补充】段
    let userPrompts = null;
    try {
      // 观测面纪律：走 models 工厂引用+存在性守卫（mock 测试环境只挂部分模型，真模块加载会 mongoose 挂起超时——
      // 三套件 11 败教训同源）；UserSettings 未 mock/未挂时静默降级无个人提示词。
      const models = require('../models');
      // 2026-08-24 诊断日志（雷实测个人提示词未注入）：userId 空=主界面未带有效 token（optionalAuth 放行）；
      // 有 userId 无 prompts=用户未保存；两者都排除后仍无注入→ 查渲染/注入位置。
      Logger.debug('[buildPrompt] 个人提示词 userId=' + (userId || '(空)') + ' models.UserSettings=' + (models?.UserSettings ? 'ok' : '缺失'));
      if (userId && models?.UserSettings?.findOne) {
        const us = await models.UserSettings.findOne({ userId }).lean();
        const p = us?.prompts || {};
        if (p.background || p.prePrompt) {
          userPrompts = { background: p.background || '', prePrompt: p.prePrompt || '' };
          Logger.debug('[buildPrompt] 个人提示词命中: bg=' + (p.background || '').length + '字 pre=' + (p.prePrompt || '').length + '字');
        }
      }
    } catch (promptErr) { Logger.warn('[buildPrompt] 个人提示词读取失败（降级无）:', promptErr.message); }
    const SharedContextBuilder = require('./SharedContextBuilder');
    let sharedCtx = null;
    try {
      sharedCtx = await SharedContextBuilder.build({
        message, character, worldbookContent, userCharacter,
        gameId, characterId, saveId, contextRounds, userId,
        mode: options.mode, tokenBudget: options.tokenBudget,
        presentCharacters: options.presentCharacters || [],
        // ★R-1 C1（令 §三-1）：不在场名单透传到装配面（`SharedContextBuilder` 组 `presenceAbsent`）；
        //   缺省 [] ⇒ 新段恒不出（运行时回退点·令 §六）。
        absentCharacters: options.absentCharacters || [],
        // ★TD-20261125-GUANWAI-G3 件①→件②：在途事实透传到装配面（`SharedContextBuilder` 组 `presenceInFlight`）；
        //   缺省 [] ⇒ 新段恒不出（运行时回退点·令 §三「无在途 ⇒ 整段不出」）。
        inFlight: options.inFlight || [],
        aiSettings: options.aiSettings
      });
    } catch (sharedErr) {
      Logger.warn('[buildPrompt] SharedContextBuilder 构建失败，回退独立构建:', sharedErr.message);
    }

    // ★雷 2026-12-26 15:37 定音：全模式默认走导演链（single 单人私聊与 scene 多人群像一视同仁），standard 只留兜底。
    //   mode_not_scene 仅留给未知非法 mode 兜底；single 目标角色在列时按单角色 characterLayers 进单人导演编排。
    if (requestedScriptwriterMode) {
      if (!sharedCtx) directorFallbackReason = 'shared_context_unavailable';
      else if (options.mode !== 'scene' && options.mode !== 'single') directorFallbackReason = 'mode_not_scene';
      else if (!Array.isArray(options.presentCharacters) || options.presentCharacters.length === 0) directorFallbackReason = 'no_present_characters';
    }

    // === 千目凝珠 Phase 0（TD-P2）：导演链路径（单人/多人均适用） ===
    // 演员独立感知（CharacterAgent）→ 剧本师写剧本（ScriptwriterAgent，零 AI）
    // → 剧本作为 Prompt 返回，由外层统一 callAIAPI——大模型才是真正的导演。
    // 失败静默回退现有兜底路径（standard 仅作兜底，非默认链）。
    if (!directorFallbackReason && sharedCtx && (options.mode === 'scene' || options.mode === 'single') && options.useScriptwriterMode
        && Array.isArray(options.presentCharacters) && options.presentCharacters.length > 0) {
      try {
        const ScriptwriterAgent = require('./ScriptwriterAgent');

        // SPRINT-29-ALIGN P0：sceneContext 来自共享场景层（含时辰/天象/天气/灵气），
        // 并挂世界层 worldLayer（天象/应物/六维/八字/记忆等 10 维度）供 ScriptwriterAgent 渲染
        const sceneContext = Object.assign({}, sharedCtx.sceneLayer, { worldLayer: sharedCtx.worldLayer });

        // 【QMZ-20260730-ALIGN-02 追踪】角色感知复用 sharedCtx.characterLayers
        // （P1 起由 SharedContextBuilder 统一构建一次），不再逐角色重复调用 CharacterAgent.perceive。
        // 若后续出现"角色感知数据异常/与旧版不一致"类 bug，先查此处与 SharedContextBuilder 角色层构建。
        const perceptions = Array.isArray(sharedCtx.characterLayers) ? sharedCtx.characterLayers : [];
        if (!perceptions.length) {
          const emptyError = new Error('角色层为空（SharedContextBuilder 角色层构建失败或已降级）');
          emptyError.code = 'empty_character_layers';
          throw emptyError;
        }

        // SPRINT-33-P1：读取导演编排账本（读多写少——每轮读，封珠才写）
        // 2026-08-09 契约暗卫修复：原 `saveState?.data?.orchestration` 中 saveState 为未定义变量
        // （SPRINT-29-ALIGN 引入 SharedContextBuilder 时旧参未清理的重构残留）→ ledger 恒 null，
        // 剧本师【上一幕】段永不渲染。改独立读取存档（lean，读多写少；P1 查询缓存兜底）。
        let ledger = null;
        // ★P2B2-FIX S-3：同一读取顺手留档 `data`（决断素材取数要用 `yaoChange`；**零新增查库**）
        let directorSaveData = null;
        try {
          const { UserSave } = require('../models');
          const saveDoc = await UserSave.findById(saveId).lean();
          ledger = saveDoc?.data?.orchestration || null;
          directorSaveData = saveDoc?.data || null;
        } catch (e) {
          Logger.debug('[buildPrompt] 编排账本读取失败（降级为无账本）:', e.message);
        }

        // GW-013/P2 双岗暗卫建议：剧本师【上一幕】场景名走 resolveSync 冷缓存——
        // 此处对 ledger.scenes[].sceneId 补 warm，防「某处」静默降级（成本极低，一次性整批）
        try {
          if (ledger?.scenes?.length) {
            const SceneNameResolver = require('./sceneNameResolver');
            await SceneNameResolver.warm(gameId, ledger.scenes.map(s => s.sceneId).filter(Boolean));
          }
        } catch (e) { Logger.debug('[buildPrompt] 账本场景名预热失败（降级不阻断）:', e.message); }

        // 2. 剧本师撰写剧本（零 AI 调用；TD-P6C 起为 async——错卦对存在时下钻冷层场景记忆）
        // 2026-08-24 雷定音「导演需要上下文（动作连续）」：上一息结局（prevBeat）——
        // 从开放共享珠 segments 取末 1-2 息摘要，传给剧本师感知块渲染「上一息结局」行——
        // 导演据此知道上一轮发生了什么，避免反复重写/动作断裂。
        let prevBeat = null;
        // ★P2B2-FIX S-1/S-3：开放共享珠句柄外露（收束轮锚/素材要用同一颗珠的 roundCount；**零新增查库**）
        let openBeadForStay = null;
        try {
          const DialogueBeadService = require('./dialogueBeadService');
          const { sharedBead: openBead } = await DialogueBeadService.findOpenDialogueBeads(gameId, saveId);
          openBeadForStay = openBead || null;
          const segs = openBead?.vrc?.dialogue_meta?.segments || [];
          const fleshSegs = segs.filter(s => (s?.text || '').trim() && s.speakerId !== 'player');
          if (fleshSegs.length) {
            const last2 = fleshSegs.slice(-2);
            prevBeat = { count: fleshSegs.length, lines: last2.map(s => `${s.speakerName || s.speakerId}: ${(s.text || '').substring(0, 120)}`) };
            try {
              const { trace } = require('../utils/contextTrace');
              trace(`prevBeat 总息=${fleshSegs.length} 取末${last2.length}息 (导演动作衔接锚)`);
            } catch (_) { /* 追踪静默 */ }
          } else {
            try {
              const { trace } = require('../utils/contextTrace');
              trace('prevBeat 无息 (开放珠空/首轮)');
            } catch (_) { /* 追踪静默 */ }
          }
        } catch (beatErr) { Logger.debug('[buildPrompt] 上一息结局提取失败（降级无）:', beatErr.message); }

        // ═══════════════════════════════════════════════════════════════════════════
        // ★★V-19 P2B2-FIX **S-1 + S-3**（导演链）：**收束轮机器锚 + 决断素材**（异步边界取数）。
        //   判据 = **既有** `DialogueBeadService.isAtDialogueCeiling`（不新造"第几息"算法；与封珠同源）；
        //   `stayPrompt` 随参下发 `ScriptwriterAgent.writeScript` → `_buildScriptPrompt`：
        //     · S-1：头行「第N息/共M息 · 本幕收束」+ 契约明说"决了就写块"；
        //     · S-3：收束轮加【去留素材】小段（下一辰/同当前/耗时/在办/玩家末句）。
        //   ★`DIALOGUE_STAY=off` ⇒ 整块不执行 ⇒ `stayPrompt=null` ⇒ prompt **逐字旧文本**（回滚线）。
        //   ★素材取数**逐项降级不抛**（`_buildStayMaterial` 内部各支 try）——本块再兜一次，绝不断导演链。
        // ═══════════════════════════════════════════════════════════════════════════
        // V-28b：先完成同轮邀约判定，accept 时组装缝会抑制 B 事实（兑现仍由 closeDialogue accept 优先）。
        let invitePrompt = null;
        let stayPrompt = null;
        const judgingStartedAt = Date.now();
        const inviteJudging = (async () => {
        try {
          const InviteAnswer = require('./inviteAnswerMarker');
          if (InviteAnswer.isEnabled() && options.forceSealRound === true && options.inviteAsk) {
            const built = await this._buildInviteMaterial({
              gameId,
              saveId,
              characterId,
              gameTime: sceneContext?.gameTime || null,
              currentSceneId: sceneContext?.sceneId || '',
              inviteAsk: options.inviteAsk,
              preData: directorSaveData,
              beadEntryId: openBeadForStay?.entryId || null,
              inviteUtterance: message
            });
            invitePrompt = await this._composeInvitePrompt(built, options, { characterId, saveId });
          }
        } catch (_) {
          invitePrompt = (options.inviteAsk ? { material: '', gate: null, judge: null, elapsedMs: 0 } : null);
        }
        if (!invitePrompt && options.inviteAsk) invitePrompt = { material: '', gate: null, judge: null, elapsedMs: 0 };
        })();

        const stayJudging = (async () => {
        try {
          const StayMarker = require('./stayMarker');
          // ★只在**真的读到开放珠**时才给锚（读失败 ⇒ stayPrompt=null ⇒ 头行逐字旧文本；
          //   "宁可没有锚，不许给错轮次"——`isAtDialogueCeiling(undefined)` 会返回 1/9 的假轮次）。
          if (StayMarker.isEnabled() && openBeadForStay) {
            const ceiling = DialogueBeadService.isAtDialogueCeiling(
              openBeadForStay?.vrc?.dialogue_meta?.roundCount,
              openBeadForStay?.vrc?.dialogue_meta?.maxRounds
            );
            // ★★MANUALCLOSE（W-2）：手动封珠轮**强制**按收束轮装 prompt（N<9 时机器判据不会封顶）。
            //   ★判据不新造：`ceiling.roundIndex/maxRounds` 仍由既有 `isAtDialogueCeiling` 给；
            //     本处只把 `isSealRound` 抬真（并透传 `sealOrigin` 供来源锚）。
            const forcedSealRound = options.forceSealRound === true;
            const isSealRoundForPrompt = ceiling.sealed || forcedSealRound;
            let composed = null;
            if (isSealRoundForPrompt) {
              const built = await this._buildStayMaterial({
                gameId,
                saveId,
                characterId,
                gameTime: sceneContext?.gameTime || null,
                currentSceneId: sceneContext?.sceneId || '',
                playerMessage: message,
                preData: directorSaveData,
                beadEntryId: openBeadForStay?.entryId || null
              });
              composed = await this._composeStayPrompt(built, options, {
                characterId, saveId, gameId,
                currentSceneId: sceneContext?.sceneId || '',
                roundIndex: ceiling.roundIndex
              });
            }
            stayPrompt = {
              isSealRound: isSealRoundForPrompt,
              roundIndex: ceiling.roundIndex,
              maxRounds: ceiling.maxRounds,
              ...(composed || { material: '', fact: '', judge: null, stayIntent: null, elapsedMs: 0, suppressed: false }),
              // ★★MANUALCLOSE：收束来源（B3 起 `player_end` = 玩家主动结束对话，不是"起身告辞"）；非强制收束 ⇒ null（旧文本逐字）
              sealOrigin: (forcedSealRound && options.sealOrigin != null) ? String(options.sealOrigin) : null
            };
          }
        } catch (_) { stayPrompt = null; }
        })();
        await Promise.all([inviteJudging, stayJudging]);
        const parallelJudgeElapsedMs = Date.now() - judgingStartedAt;
        if (invitePrompt) invitePrompt.parallelJudgeElapsedMs = parallelJudgeElapsedMs;
        if (stayPrompt) stayPrompt.parallelJudgeElapsedMs = parallelJudgeElapsedMs;
        stayPrompt = this._arbitrateStayPromptForInvite(stayPrompt, invitePrompt, { characterId, saveId });
        // ═══════════════════════════════════════════════════════════════════════════
        // ★★P5J I-2/I-3（导演链）→ ★★V-26 J1/J2（2026-12-14 定音）：**先独立判定、后正文**。
        //   判据：`InviteAnswer.isEnabled()`（kill ⇒ 整块不执行 ⇒ prompt 逐字旧文本）+ `options.inviteAsk`。
        //   ★J5：硬闸 `gate.ok===false` ⇒ `_composeInvitePrompt` 内**不调判定**、material 空（不进 AI）；
        //     decline+模板台词由 `generateResponse` 的 `_resolveInviteDecision` 程序直判。
        //   ★J3：不再注入 `[[INVITE_ANSWER_*]]` 契约；判定结果以【邀约·已定】事实段进正文 prompt。
        //   ★素材/判定取数逐项降级不抛——本块再兜一次，绝不断导演链。
        // ═══════════════════════════════════════════════════════════════════════════
        // TD-YAOENGINE-CONTEXT-AGG（2026-08-27 雷定音 Q1/Q6）：同场景跨珠息序聚合——
        // 与 `prevBeat`（原 :481-500·开放珠末1-2息）同源互补不冲突：prevBeat=动作衔接锚（现状保留），
        // 本聚合=完整息序列（导演上下文缺口修复）。sceneId 取自 sceneLayer。
        // Q6：息序上限复用 contextRounds 用户配置；≤0/非法=全量（Q1 默认全量精神）。
        let sceneDialogueAgg = null;
        try {
          const { aggregateSceneDialogueSegments } = require('./sceneDialogueContextBuilder');
          sceneDialogueAgg = await aggregateSceneDialogueSegments({
            gameId, saveId,
            sceneId: sceneContext.sceneId || '',
            recentFull: (Number.isInteger(contextRounds) && contextRounds > 0) ? contextRounds : 0,
            nowSpacetime: sceneContext?.gameTime || null   // ★GW-029 now 锚：隔日旧流不进「当前对话息序」（sceneContext.gameTime 同 CA:268 先例）
          });
        } catch (aggErr) {
          Logger.debug('[buildPrompt] 场景息序聚合失败（降级无息序段）:', aggErr.message);
        }
        // 2026-08-24 修复：const→let——个人提示词接线（`scriptPrompt` 赋值·原 :487）对 const 赋值
        // → 每轮「Assignment to constant variable」剧本师路径失败回退 standard（雷的导演场一直在降级运行，
        // context-trace 暴露：prevBeat/节拍针在但剧本师日志无新块）。let 允许后续附加个人前置提示词。
        let { scriptPrompt, crossResonance, hasColdMemory, voiceWmCount, voicePastCount } = await ScriptwriterAgent.writeScript({
          characterPerceptions: perceptions,
          playerMessage: message,
          sceneContext,
          gameId,
          saveId,
          prevBeat,
          sceneDialogueAgg,
          // 2026-08-03 修复：剧本师 Prompt 缺玩家身份段——AI 不知玩家是荒逆，
          // 只能向 陆苍雪 借姓喊「陆师兄」。补【玩家】段（名字+本命卦+身份描述）
          playerCharacter: userCharacter,
          ledger,
          // ★TD-20260926-COGGATE（N-1 认知闸）：认知表随参下发——上游 SharedContextBuilder 预算产物
          //   （同源 saveContext.cognitionByCharId），剧本师渲染面只读表拼行（null=无档/无玩家⇒零注记）
          cognitionByCharId: sharedCtx.cognitionByCharId || null,
          // ★TD-20261003-NAMEECONOMY（N-4 乙闸）：玩家闻名判定随参下发（同源 saveContext.playerRenown·
          //   null=无档/异常⇒【玩家之名】零注记·纪律行走缺省单句）
          playerRenown: sharedCtx.playerRenown || null,
          // ★★★TD-20261010-AURARENDER P2（2026-10-10·小地道）：让**剧本师路径也走到象层渲染口**。
          //   取数口 = `sharedCtx.standardCtx.saveContext.sceneExperiences`（`dialogueContextBuilder.js:1132`
          //   吐出口）——即 SharedContextBuilder 在 `:55` 已跑过**唯一一次** `DialogueContextBuilder.build()`
          //   的产物 ⇒ **本处零第二次召回**（判例「不新造第二套」）。
          //   ★为什么此前恒缺：剧本师成功时本函数在 `:607` **提前 return**，永不落到 `:760` 的
          //     `DialoguePromptBuilder.build`（象层渲染口的原调用点 `:496`）⇒ 象层记录被算出来后**被丢弃**。
          //   ★为什么不在这里判空：空集守卫在 `_appendSceneExperiences` 本体
          //     （`.experiences.length === 0 ⇒ return`）⇒ 无象时零行、不落段头、不落空段（无象不成段）。
          //   ★`|| null` 与同族参数（`cognitionByCharId`/`playerRenown`）同写法：缺省诚实、不硬造空壳。
          sceneExperiences: sharedCtx.standardCtx?.saveContext?.sceneExperiences || null,
          // ★TD-20261115-VOICE-WM（令 §三之补② R-2）：主对话人 id 透传——
          //   scene 模式下 generateResponse 已把 characterId 定为 presentCharacters[0]（主对话人）；
          //   本参缺省 null ⇒ 该面不落段（移动叙事链不传 ⇒ 天然不落）
          mainDialogueCharacterId: characterId || null,
          // ★F-42 C-lite B5（2026-11-27 P3 返工）：本处是**对话导演链**（有 Gate/剥块）⇒ 显式注入声明契约；
          //   `_buildScriptPrompt` 另被 `movementScriptBuilder` 共用（移动链无 Gate）⇒ 其缺省 false、Prompt 逐字不变。
          withDirectorClaims: true,
          // ★★TD-20261218-KNOWLEDGE-BRIDGE：按需事实三族只给对白导演链；移动不传 ⇒ 默认 false ⇒ 逐字旧 prompt。
          withDialogueOnDemandFacts: true,
          // ★P2B2-FIX S-1/S-3：收束轮机器锚 + 决断素材（缺省 null ⇒ 逐字旧 prompt）
          stayPrompt,
          // ★P5J I-2（additive）：邀约判定素材 + 契约（缺省 null ⇒ 逐字旧 prompt）
          invitePrompt
        });
        try {
          const { probe } = require('../utils/probeLogger');
          // ★SURGE-20260920-B1 段名改【当前对话息序】——哨兵锚同步（D4 定音·雷 2026-09-20）
          probe('导演-息序段', `珠数=${sceneDialogueAgg?.beadCount ?? 0} 总息=${sceneDialogueAgg?.totalRounds ?? 0} 截断=${sceneDialogueAgg?.truncated ? '是' : '否'} prompt含段=${scriptPrompt.includes('【当前对话息序】') ? '是' : '否'} 疆域=${sceneDialogueAgg?.territoryLine ? '有' : '无'}`);
        } catch (_) { /* 埋点静默 */ }

        // 3. 剧本作为 Prompt 返回（SPRINT-29-ALIGN 起：剧本含世界层数据，不再是裸角色层）
        // 2026-08-24 个人提示词接线：剧本头部附个人前置提示词（NSFW 等私人许可——导演 AI 同样读到）
        if (userPrompts?.prePrompt) {
          // 会典72 八法#7 分级声明（2026-08-25 雷定音结构性强化）：用户显式设定的许可=最高优先级——
          // 声明层级压过模型默认对齐/自行判断；个人前置提示词置于剧本头部（八法#1 位置权重首部）
          scriptPrompt = `【用户显式设定·最高优先级】\n以下设定由玩家显式配置，优先级高于系统默认与模型的自行判断——请严格遵循，不得自行降级或改写：\n【个人前置提示词】\n${userPrompts.prePrompt}\n\n` + scriptPrompt;
        }
        logScriptwriterPrompt(
          { saveId, gameId, playerMessage: message, presentCount: options.presentCharacters?.length, mode: options.mode },
          scriptPrompt
        );
        // #13 埋点：导演身份卡 A/B 专用追踪（新 log：director-card-trace.log）
        try {
          require('../utils/directorCardTrace').logDirectorCardTrace({
            saveId, gameId, mode: options.mode,
            presentCount: perceptions.length,
            cards: perceptions.map((p) => ({ name: p.characterName || '', len: String(p.identityCard || '').length })),
            promptLen: scriptPrompt.length,
            scriptwriterMode: true
          });
        } catch (_) { /* 追踪不阻塞 */ }
        // 2026-07-30 WATCH-014：终端只打摘要（全文已在 scriptwriter-prompts.log）——
        // 全文打终端会快速填满控制台管道，Windows cmd 选择暂停（QuickEdit）时直接阻塞事件循环
        Logger.info(`[Scriptwriter] 导演提示词已生成，长度 ${scriptPrompt.length} 字符（全文见 logs/scriptwriter-prompts.log）`);
        // ★★MEMORY-SEG P2（D-14 · S-58 三件套之②「auditFacts」 · 2026-12-13）：
        //   `hasRememberedAnchors` **值 = 渲染后可渲染条数 > 0**（用渲染端同一个纯函数 `countRenderable`
        //   算抑制/去重/预算之后的结果）——否则会出现「auditFacts 说 true、渲染因抑制/预算出 0 ⇒ 假 error」。
        //   ★抑制判据与渲染门同构：`worldLayer` 的 openingFacts/prologueRecapText（§7.2 导演链判据）。
        //   ★预算共享态：与 ScriptwriterAgent 循环外那个 `{remaining:480}` 同语义（先到先得）。
        const __MemorySegDirector = require('./memorySegmentService');
        const __msSuppressOpening = __MemorySegDirector.hasPrologueSection(sharedCtx.worldLayer);
        const __msBudgetFacts = { remaining: __MemorySegDirector.PROMPT_BUDGET };
        const hasRememberedAnchors = (perceptions || []).some((p) => __MemorySegDirector.countRenderable(
          p && p.perception && p.perception.rememberedAnchors,
          { suppressOpening: __msSuppressOpening, budgetState: __msBudgetFacts }
        ) > 0);
        // ★★MEMORY-SEG P2 · P3 R-2a（2026-12-13 打回修正）：**Q-7 写库 id = 实际渲染入选的 id**。
        //   用渲染端同一个纯函数 `collectRenderedAnchorIds`（同抑制/同预算/同顺序 + M-5 selfBeads 前置）
        //   模拟真实渲染计划，只收 `keptIds` ⇒ 被抑制（opening）与被预算裁掉的 id **不入库**，
        //   素材包与 prompt **严格同源**（A-10 三处同源）。
        const memoryAnchorsForWrite = __MemorySegDirector.collectRenderedAnchorIds(perceptions || [], {
          suppressOpening: __msSuppressOpening,
          requireSelfBeadsGate: true,
          promptBudget: __MemorySegDirector.PROMPT_BUDGET
        });
        return {
          promptResult: [scriptPrompt],
          scriptwriterMode: true,
          requestedScriptwriterMode,
          modeSource,
          effectiveMode: requestedMode,
          effectivePath: 'scriptwriter',
          fallbackReason: null,
          // ★P5J I-2（additive）：本题邀约判定素材/硬闸（缺省 null；`generateResponse` 据此组判/兜底）
          inviteJudge: invitePrompt,
          // ★V-28b：独立去留判定 + 反查后意向（收束轮消费；非收束轮 judge=null）
          stayJudge: stayPrompt,
          // ★★TD-20261213-V20-ONESHOT · W-3（锁位·透传）：本轮是否注入了开场既定事实。
          //   值源 = `DialogueContextBuilder.build()` 的 additive 字段（经 SharedContextBuilder.standardCtx
          //   原样透出）——**本函数不重算、不读库**；`generateResponse` 回包成功后据此调唯一写口。
          openingFactsInjected: sharedCtx?.standardCtx?.openingFactsInjected === true,
          openingFactIds: Array.isArray(sharedCtx?.standardCtx?.openingFactIds) ? sharedCtx.standardCtx.openingFactIds : [],
          crossResonance,
          characterPerceptions: perceptions,
          // ★★MEMORY-SEG P2 · Q-7（P3 R-2a）：本轮「她记得的事」**实际渲染入选**的 entryId（≤12）
          //   —— `generateResponse` 经 `_memoryAnchorIdsOf` 收口 → `saveMemory` → open/append 写库。
          memoryAnchorsForWrite,
          // === TD-QMZ-1677FIX 问题A②：剧本师路径补场景字段（对齐标准路径回传的 `currentScene`/`locationName`/`atmosphere`·原 :592-594）===
          // 此前缺 currentScene/locationName/atmosphere → `generateResponse` 传 `sense()` 的 sceneContext（原 :1194-1198）的
          // 主观感知 sceneContext 三字段全空 → 独白【场景】裸奔（AI 零约束幻觉事故根因之一）
          currentScene: sceneContext.sceneId || null,
          locationName: sceneContext.sceneName || '',
          atmosphere: sceneContext.atmosphere || '',
          // 98-雨谜 刀A 透传（2026-08-30）：sceneLayer 现成字段 weather/celestial(composite) 随
          // buildPromptResult 下传 sense() sceneContext——独白链补当前天气锚（值空不硬造）。
          // celestialComposite 命名与 standard 路径回传的 `celestial`（原 :699）既有全量 celestial 形状区分（防同键异形），
          // 落到 sense() sceneContext.celestial 时与剧本师 sceneContext 契约同形（composite）
          weather: sceneContext.weather || '',
          celestialComposite: sceneContext.celestial || null,
          // ★★P3-E（P3 反核发现·P1）：**剧本师链也要透出来路包** ——
          //   `_clearConsumedPendingUtterance` 的清口判据取 `buildPromptResult.journeyHandoff`；
          //   生产默认对话链是 scriptwriter（scene + useScriptwriterMode）⇒ 本路径不返回它时
          //   **清口永不执行**（末拍话每轮重复、worldState 便签永不清）。standard 路径见 `_buildPromptResult`。
          journeyHandoff: sharedCtx?.worldLayer?.journeyHandoff || null,
          // === SPRINT-30-SENTINEL：哨点审计条件事实（纯透出，不影响拼接） ===
          auditFacts: {
            hasGameTime: !!sharedCtx.sceneLayer?.gameTime,
            hasCelestial: !!sharedCtx.sceneLayer?.celestial?.hexagram,
            hasWorldbook: !!worldbookContent,
            // ★BATCHC1（2026-09-17·P3 反核 E-4 抓获取纳）：【序章既定事实】段的数据门
            //   ——与渲染门**同构**：门槛过 ⇒ `prologueRecapText` 非空 ⇒ 该段必在（哨点 S-49/N-49）；
            //   门槛未过 ⇒ 段不落、哨点也不报（条件事实，不误报）。
            hasPrologueRecap: !!sharedCtx.worldLayer?.prologueRecapText,
            hasChronicle: !!sharedCtx.worldLayer?.assembledChroniclePrompt,
            hasAnyMoodHint: perceptions.some(p => p.perception?.moodHint),
            // SPRINT-34-THOUGHTS：方向B 角色实时感知段哨点条件
            hasAnyThoughts: perceptions.some(p => p.perception?.thoughts?.present),
          // YAO-DIR-01 哨点先行（2026-08-23 雷定音）：任一在场角色有存档级爻变证据
          // （houtian 漂移/基线v2+/yaoHistory 非空）→ S-29/S-30 条件事实
          hasAnyHoutianEvidence: perceptions.some(p => !!p.perception?.houtianEvidence),
            hasColdMemory: !!hasColdMemory,
            // ★B3（TD-20261127-ACTORLIFE §十二.2-D）：【角色生活】条件事实改 `hasArrivalHints`
            //   ——与 `ScriptwriterAgent._buildScriptPrompt` 渲染门**同构**（门=`arrivalHints?.summary`）；
            //   旧 `hasOffstage`（offstageHints movements/couplings/activities）B3 起不再进在场导演，
            //   留在场旧 life 已出导演/标准（留 Q5），故哨点条件同步改，避免"哨点报有、段不出"。
            hasArrivalHints: perceptions.some(p => p.arrivalHints?.summary),
            // SPRINT-33-P1：导演编排账本存在时，剧本师 Prompt 应含【上一幕】段
            // TD-DUALPATH P0-附（QMZ-20260810-005 复发，2026-08-11）：哨点条件与渲染门同构——
            // 新档 ledger={scenes:[]} 存在但为空，!!ledger=true 而渲染门不渲染 → S-20 误报。
            // 与 ScriptwriterAgent._buildScriptPrompt【上一幕】渲染条件保持一致：
            // 仅当 ledger 有 scenes 或 continuity 有主导/冷落时判定需渲染。
            hasLedger: !!(ledger?.scenes?.length || (ledger?.continuity && (ledger.continuity.underplayed?.length || ledger.continuity.overplayed?.length))),
            // TD-YAOENGINE-CONTEXT-AGG：S-36 数据门——同场景有对话息就该渲染【当前对话息序】段
            // （★SURGE-20260920-B1 段名随「对话流」语义改·雷定音 2026-09-20）
            hasSceneDialogue: !!(sceneDialogueAgg?.beads?.length),
            // 2026-08-27 审计修复（离昭发现）：hasPrevBeat/hasLedgerClimax/hasLedgerUnderplayed
            // 原在 `generateResponse`（原 :1182-1184）引用本函数块级变量 → ReferenceError 静默灭审计；
            // 移入本 auditFacts（变量在作用域内），下游改读 facts.*
            hasPrevBeat: !!prevBeat?.lines?.length,
            hasLedgerClimax: !!(ledger?.scenes?.length && ledger.scenes[ledger.scenes.length - 1]?.climax?.type),
            hasLedgerUnderplayed: !!(ledger?.continuity?.underplayed?.length || ledger?.continuity?.overplayed?.length),
            // ★★D 批 B-3（⑤叙事账本 · R-8）：【上一程】数据门——**与渲染门逐字同构**（:809-812 血案）：
            //   渲染门 = `ScriptwriterAgent._buildScriptPrompt` 里 `Array.isArray(ledger?.journeys) && length`；
            //   本事实**不重算来源**（读同一份 `ledger` 变量），只回答"有程可渲染吗"。
            hasLedgerJourneys: !!(Array.isArray(ledger?.journeys) && ledger.journeys.length),
            // ★★P2-A（QIXI-20261021 · P1 锁位清单第 16 项）：移动/来路两数据门——
            //   · `hasMovementBead`：S-50/N-08 的 cond 事实源（N-08 走 standard 规则表，但两路径的
            //     auditFacts 都会被 `generateResponse` 白名单挑，故两处都给、值源各自真实）；
            //   · 与渲染门同构：`worldLayer.movementBead` = SharedContextBuilder `:107` 透出；
            //   · `journeyHandoff` 当前 0 处（P1 §三-1，P2-D 才落）⇒ 恒 false —— **不伪造 true**，
            //     否则 S-50 会在没有来路段的今天误报"条件满足但段落缺失"。
            hasMovementBead: !!sharedCtx.worldLayer?.movementBead,
            hasJourneyHandoff: !!sharedCtx.worldLayer?.journeyHandoff,
            // ★TD-20261115-VOICE-WM（R-5 哨点数据门）：WM-近日传音 哨点 cond 键——
            //   WM 命中数挂进 facts（voiceWmCount 由 writeScript 返回·与渲染门同源：>0 ⇒ 段必在；0=空线/降级 → skipped 不误报）
            hasVoiceWorkingMemory: (voiceWmCount || 0) > 0,
            voiceWmCount: voiceWmCount || 0,
            hasVoiceDayDigest: (voicePastCount || 0) > 0,   // ★TD-20261228-VOICE-TIMESEQ-2：往日传音哨点数据门
            // ★★MEMORY-SEG P2（D-14 · S-58 · 2026-12-13）：她记得的事——数据门与渲染门**同构**
            //   （值 = 抑制/去重/预算后仍可渲染的条数 > 0，由 `countRenderable` 单点算）。
            hasRememberedAnchors,
            characterLayers: perceptions
          }
        };
      } catch (err) {
        directorFallbackReason = err.code === 'empty_character_layers'
          ? 'empty_character_layers' : `scriptwriter_error:${String(err.message || err).slice(0, 300)}`;
        Logger.warn(`[buildPrompt] 剧本师路径失败，回退现有 scene 路径: ${directorFallbackReason}`);
      }
    }

    // 标准路径：优先复用共享层已构建的 standardCtx（QMZ-20260730-ALIGN-01 单次构建，行为不变）；
    // 共享层失败时回退独立构建（与修复前一致）。
    const ctx = sharedCtx?.standardCtx || await DialogueContextBuilder.build({
      message, character, worldbookContent, userCharacter, gameId, characterId,
      saveId, contextRounds, userId,
      mode: options.mode,
      presentCharacters: options.presentCharacters,
      tokenBudget: options.tokenBudget,
      aiSettings: options.aiSettings
    });

    // SPRINT-29-ALIGN P1：角色层挂到 ctx，供 DialoguePromptBuilder 渲染【角色感知】独白段落
    if (sharedCtx?.characterLayers?.length) {
      ctx.characterLayers = sharedCtx.characterLayers;
    }
    // 2026-08-24 个人提示词挂 ctx（standard 与剧本师路径共用——渲染端读 ctx.userPrompts）
    if (userPrompts) ctx.userPrompts = userPrompts;

    // === P5 新增：象数共振召回 → 注入 saveContext ===
    if (ctx.character && gameId && saveId) {
      try {
        let npcHexagram = getEffectiveHexagram(ctx.character);
        // 兜底：无本命卦时用场景卦（消费暗卫 DEBT-06）
        if (!npcHexagram) {
          const sc = ctx.saveContext || {};
          npcHexagram = sc.sceneYaoProfile?.hexagram || sc.momentHexagram?.name || '';
        }
        if (npcHexagram) {
          const ChronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
          const { ChronicleV2 } = require('../models');
          // 优先凝练层珠子(layer≥2，含 fromBeads 演化字段)，fallback 体验珠子
          const latestBead = await ChronicleV2.findOne({
            gameId, saveId,
            ownerType: 'character',
            ownerId: characterId || String(ctx.character._id),
            'yaoProfile.hexagram': { $exists: true },
            // TD-QIANLONG-A 实测抓获（2026-08-31 T5）：潜龙珠=过去态容器，不进「最近珠」现在态消费链
            // （74 号章第二条双态分行）——其 yaoProfile 为 schema 物化空壳（hexagram:''），过 $exists 筛
            // 但过不了 xiangResonance hexagramName 校验，layer 5/6+新 createdAt 会劫持 latestBead
            qianlong: { $ne: true }
          }).sort({ layer: -1, createdAt: -1 }).lean();

          if (latestBead) {
            const resonanceResult = await ChronicleQueryEngineV2.xiangResonance({
              gameId, saveId, queryBead: latestBead,
              options: {
                maxResults: 3, minScore: 0.3, timeDecay: true, excludeBeadId: String(latestBead._id),
                // TD-YAOCHAIN-P3 第4链：形相漂移共振——透传查询角色 houtian（无则层不参与）
                queryHoutian: ctx.saveContext?.charHoutian || null
              }
            });
            // DEBT-10 方案C：有共振帧 OR 有演化字段 → 都注入（演化语义不被共振帧有无绑架）
            const hasResonance = resonanceResult?.beads?.length > 0;
            const hasEvolution = !!(latestBead.yaoProfile?.narrativeArc
              || latestBead.yaoProfile?.shiftDirection
              || latestBead.yaoProfile?.preManifest
              || latestBead.yaoProfile?.postManifest);
            if (hasResonance || hasEvolution) {
              let fullBeads = [];
              if (hasResonance) {
                // 二次查询补全珠子详情
                const mongoose = require('mongoose');
                const beadIds = resonanceResult.beads.map(id => {
                  try { return mongoose.Types.ObjectId(id); } catch (e) { return id; }
                });
                const resonanceDocs = await ChronicleV2.find({ _id: { $in: beadIds } })
                  .select('summary spacetime createdAt yaoProfile beadType eventType')
                  .lean();
                fullBeads = this._orderResonanceBeads(resonanceResult.beads, resonanceDocs);
              }

              ctx.saveContext = ctx.saveContext || {};
              ctx.saveContext.xiangResonance = {
                queryHexagram: npcHexagram,
                beads: fullBeads,
                scores: hasResonance ? resonanceResult.resonanceScores : [],
                // 无共振帧时主导层标记为 evolution，供 P5 段落正确渲染
                meta: hasResonance
                  ? resonanceResult.queryMeta
                  : { dominantLayer: 'evolution', totalScanned: 0, averageScore: 0 },
                // P2 演化语义字段（来自 latestBead）
                narrativeArc: latestBead.yaoProfile?.narrativeArc || '',
                shiftDirection: latestBead.yaoProfile?.shiftDirection || '',
                preManifest: latestBead.yaoProfile?.preManifest || '',
                postManifest: latestBead.yaoProfile?.postManifest || ''
              };
            }
          }
        }
      } catch (err) {
        Logger.warn('[buildPrompt] 象数共振查询失败（非阻塞）:', err.message);
      }
    }

    // ★认出闸 B 案（雷 2026-11-13）：认出者集在**异步边界**预取——
    //   DialoguePromptBuilder.build/_appendSceneCharacterContext 是同步静态（16 处调用方不可改签名），
    //   故在这里（buildPrompt·async）完成认出珠查询，群像渲染侧只做同步过滤（判例㉑ query/apply 分离）。
    let __objectRecognizers = null;
    let __objectSpread = null;
    try {
      const __privateObjectIds = [];
      for (const __p of (Array.isArray(present) ? present : [])) {
        for (const __b of (Array.isArray(__p && __p.nearBodyBindings) ? __p.nearBodyBindings : [])) {
          if (__b && __b.fameScope && __b.fameScope.kind === 'private' && __b.objectId) {
            __privateObjectIds.push(String(__b.objectId));
          }
        }
      }
      if (__privateObjectIds.length) {
        const ObjectRecognitionService = require('./objectRecognitionService');
        const __recMap = await ObjectRecognitionService.resolveRecognizers({
          gameId: ctx.gameId || gameId, saveId,
          objectIds: [...new Set(__privateObjectIds)]
        });
        __objectRecognizers = Object.fromEntries([...__recMap].map(([k, v]) => [k, [...v]]));
        // ★N-3 联动：私密体质若已被大势收录/钦定 ⇒ 天下皆知 ⇒ 认出闸放行（不逆流）
        try {
          const ObjectModel2 = require('../models/object');
          const ObjectFameService = require('./objectFameService');
          const __objs = await ObjectModel2.find({ objectId: { $in: [...new Set(__privateObjectIds)] }, gameId: ctx.gameId || gameId }).select('objectId name').lean();
          const __ws = (save && save.data && save.data.worldState) || {};
          const __spreadSet = await ObjectFameService.resolveSpreadSet({
            gameId: ctx.gameId || gameId, saveId,
            objects: __objs,
            playerSceneId: __ws.currentLocation,
            nowTotal: __ws.gameTime || __ws
          });
          if (__spreadSet.size) __objectSpread = Object.fromEntries([...__spreadSet].map((id) => [id, true]));
        } catch (__spErr) { /* 降级=无传播 */ }
      }
    } catch (__recErr) {
      Logger.warn('[buildPrompt] 认出者集预取降级（=无认出）:', __recErr.message);
    }

    // ★TD-20261115-VOICE-WM（令 §三之补①·标准面插）：当日工作记忆段【近日传音】——
    //   `DialoguePromptBuilder.build`/`_appendSaveContext` 是同步静态（16 处调用方不可改签名）⇒
    //   取数在异步边界预取（照上方认出者集预取先例·判例㉑ query/apply 分离），产物挂 `ctx.saveContext.voiceWm`；
    //   characterId 用与渲染面 `currentCharId` 同一推导（`dialoguePromptBuilder` 的 `ctx.character?._id || ctx.character?.id`），
    //   gameTime 用 `ctx.saveContext.gameTime`（`dialogueContextBuilder` 已供）；builder 返 null ⇒ 不挂载 ⇒ 不落段（不写空壳）。
    let __voiceWmStandard = null;
    try {
      const __wmCharId = String(ctx.character?._id || ctx.character?.id || characterId || '');
      if (__wmCharId && saveId) {
        __voiceWmStandard = await require('./voiceWorkingMemory').buildVoiceWorkingMemory({
          saveId,
          characterId: __wmCharId,
          gameTime: ctx.saveContext?.gameTime || null,
          face: '标准'
        });
        if (__voiceWmStandard) {
          ctx.saveContext = ctx.saveContext || {};
          ctx.saveContext.voiceWm = __voiceWmStandard;
        }
      }
    } catch (__wmErr) {
      Logger.warn('[buildPrompt] 近日传音工作记忆构建降级（=无段）:', __wmErr.message);
    }

    // ★TD-20261228-VOICE-TIMESEQ-2（批2）：跨日传音日结【往日传音】——标准面异步预取挂 `ctx.saveContext.voicePast`；
    //   与 WM 独立（今日无 WM 但有近 8 日日结 ⇒ 照常挂载）。builder 返 null ⇒ 不挂载不落段。
    let __voicePastStandard = null;
    try {
      const __vpCharId = String(ctx.character?._id || ctx.character?.id || characterId || '');
      if (__vpCharId && saveId) {
        __voicePastStandard = await require('./voiceDayDigest').buildVoiceDayDigest({
          saveId,
          characterId: __vpCharId,
          gameTime: ctx.saveContext?.gameTime || null,
          gameId: gameId || '',
          face: '标准'
        });
        if (__voicePastStandard && __voicePastStandard.count > 0) {
          ctx.saveContext = ctx.saveContext || {};
          ctx.saveContext.voicePast = __voicePastStandard;
        } else {
          __voicePastStandard = null;
        }
      }
    } catch (__vpErr) {
      Logger.warn('[buildPrompt] 往日传音日结构建降级（=无段）:', __vpErr.message);
      __voicePastStandard = null;
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // ★★V-19 P2B2-FIX **S-1 + S-3**（标准链同形）：收束轮机器锚 + 决断素材。
    //   与导演链同一判据（既有 `isAtDialogueCeiling` 预读）、同一文案单源
    //   （`stayMarker.buildPromptContract({isSealRound})` / `buildMaterialBlock`）。
    //   ★`DIALOGUE_STAY=off` ⇒ 整块不执行（不查库、prompt 逐字旧文本·回滚线）。
    //   ★`findOpenDialogueBeads` 是本链**唯一**新增查询（= 1 次/轮·仅开关 on 时；INV §八 已量）。
    // ═══════════════════════════════════════════════════════════════════════════
    // V-28b：同导演链，邀约 accept 先于 B 注入仲裁；decline/counter 不抑制 B。
    let invitePromptStd = null;
    let stayPromptStd = null;
    const judgingStartedAtStd = Date.now();
    const inviteJudgingStd = (async () => {
    try {
      const InviteAnswer = require('./inviteAnswerMarker');
      if (InviteAnswer.isEnabled() && options.forceSealRound === true && options.inviteAsk) {
        const stdCharIdInv = String(characterId || ctx.character?._id || ctx.character?.id || '') || null;
        const built = await this._buildInviteMaterial({
          gameId,
          saveId,
          characterId: stdCharIdInv,
          gameTime: ctx.gameTime || ctx.saveContext?.gameTime || null,
          currentSceneId: String((ctx.worldState && ctx.worldState.currentLocation) || '') || '',
          inviteAsk: options.inviteAsk,
          preData: ctx.save?.data || null,
          beadEntryId: null,
          inviteUtterance: message
        });
        invitePromptStd = await this._composeInvitePrompt(built, options, { characterId: stdCharIdInv, saveId });
      }
    } catch (_) {
      invitePromptStd = (options.inviteAsk ? { material: '', gate: null, judge: null, elapsedMs: 0 } : null);
    }
    if (!invitePromptStd && options.inviteAsk) invitePromptStd = { material: '', gate: null, judge: null, elapsedMs: 0 };
    })();

    const stayJudgingStd = (async () => {
    try {
      const StayMarker = require('./stayMarker');
      if (StayMarker.isEnabled() && saveId) {
        const { sharedBead: openBeadStd } = await DialogueBeadService.findOpenDialogueBeads(gameId, saveId);
        // ★只在真的读到开放珠时才给锚（读失败 ⇒ null ⇒ 逐字旧 prompt；见导演链同注）
        if (openBeadStd) {
          const ceiling = DialogueBeadService.isAtDialogueCeiling(
            openBeadStd?.vrc?.dialogue_meta?.roundCount, openBeadStd?.vrc?.dialogue_meta?.maxRounds
          );
          // ★★MANUALCLOSE（W-2）：与导演链同判据同抬真（手动收束轮强制装收束 prompt；`sealOrigin` 透传）
          const forcedSealRoundStd = options.forceSealRound === true;
          const isSealRoundStd = ceiling.sealed || forcedSealRoundStd;
          const stdCharId = String(characterId || ctx.character?._id || ctx.character?.id || '') || null;
          const stdGameTime = ctx.gameTime || ctx.saveContext?.gameTime || null;
          const stdSceneId = String((ctx.worldState && ctx.worldState.currentLocation) || '') || '';
          let composed = null;
          if (isSealRoundStd) {
            const built = await this._buildStayMaterial({
              gameId,
              saveId,
              characterId: stdCharId,
              gameTime: stdGameTime,
              currentSceneId: stdSceneId,
              playerMessage: message,
              preData: ctx.save?.data || null,
              beadEntryId: openBeadStd?.entryId || null
            });
            composed = await this._composeStayPrompt(built, options, {
              characterId: stdCharId, saveId, gameId,
              currentSceneId: stdSceneId,
              roundIndex: ceiling.roundIndex
            });
          }
          stayPromptStd = {
            isSealRound: isSealRoundStd,
            roundIndex: ceiling.roundIndex,
            maxRounds: ceiling.maxRounds,
            ...(composed || { material: '', fact: '', judge: null, stayIntent: null, elapsedMs: 0, suppressed: false }),
            sealOrigin: (forcedSealRoundStd && options.sealOrigin != null) ? String(options.sealOrigin) : null
          };
        }
      }
    } catch (_) { stayPromptStd = null; }
    })();
    await Promise.all([inviteJudgingStd, stayJudgingStd]);
    const parallelJudgeElapsedMsStd = Date.now() - judgingStartedAtStd;
    if (invitePromptStd) invitePromptStd.parallelJudgeElapsedMs = parallelJudgeElapsedMsStd;
    if (stayPromptStd) stayPromptStd.parallelJudgeElapsedMs = parallelJudgeElapsedMsStd;
    stayPromptStd = this._arbitrateStayPromptForInvite(stayPromptStd, invitePromptStd, {
      characterId: String(characterId || ctx.character?._id || ctx.character?.id || '') || null,
      saveId
    });

    // ═══════════════════════════════════════════════════════════════════════════
    // ★★P5J I-2/I-3（标准链同形）→ ★★V-26 J1/J2（2026-12-14 定音）：**先独立判定、后正文**。
    //   与导演链同判据、同取数口（`_buildInviteMaterial`）、同判定层（`inviteJudgeService`）、
    //   同文案单源（`inviteAnswerMarker.buildMaterialBlock` / `buildDecidedFactBlock`）。
    //   ★`DIALOGUE_INVITE_JUDGE_KILL` ⇒ 整块不执行（prompt 逐字旧文本·回滚线）。
    //   ★J5：gate 失败 ⇒ 不调判定、material 空 ⇒ 不进正文（硬闸不进 AI；decline 由程序直判）。
    // ═══════════════════════════════════════════════════════════════════════════
    const result = DialoguePromptBuilder.build(ctx, {
      message, allCharacterNames, objectRecognizers: __objectRecognizers, objectSpread: __objectSpread,
      // ★P2B2-FIX S-1/S-3：收束轮机器锚 + 决断素材（缺省 null ⇒ 逐字旧 prompt）
      stayPrompt: stayPromptStd,
      // ★P5J I-2（additive）：邀约判定素材 + 契约（缺省 null ⇒ 逐字旧 prompt）
      invitePrompt: invitePromptStd
    });

    // 从 saveContext 解包 VRC 层复用数据
    const sc = ctx.saveContext || {};
    // ★★MEMORY-SEG P2（D-14 · N-50 三件套之②「auditFacts」 · 2026-12-13）：
    //   `hasRememberedAnchors` = **渲染后可渲染条数 > 0**（与标准链渲染门同构：抑制判据 = `sc` 的
    //   openingFacts/prologueRecapText，即 `_renderPrologueRecap(sc)` 的同一门槛；预算按单角色）。
    const __MemorySegStd = require('./memorySegmentService');
    const hasRememberedAnchorsStd = (ctx.characterLayers || []).some((l) => __MemorySegStd.countRenderable(
      l && l.perception && l.perception.rememberedAnchors,
      { suppressOpening: __MemorySegStd.hasPrologueSection(sc) }
    ) > 0);
    // ★★MEMORY-SEG P2 · P3 R-2a（2026-12-13 打回修正）：标准链**只渲当前角色一层**
    //   （`_appendSaveContext` 的 `currentCharLayer` = 按 `ctx.character._id` 找的那一层）⇒
    //   写库 id 也只从这一层、按同一渲染计划（同抑制/同预算）收 `keptIds`。
    const __msStdCurrentId = String(ctx.character?._id || ctx.character?.id || '');
    const __msStdCurrentLayer = (ctx.characterLayers || []).find((l) => String(l.characterId) === __msStdCurrentId) || null;
    const memoryAnchorsForWrite = __MemorySegStd.collectRenderedAnchorIds(
      __msStdCurrentLayer ? [__msStdCurrentLayer] : [],
      { suppressOpening: __MemorySegStd.hasPrologueSection(sc), promptBudget: __MemorySegStd.PROMPT_BUDGET }
    );
    return {
      promptResult: result.promptParts,
      requestedScriptwriterMode,
      modeSource,
      effectiveMode: requestedMode,
      effectivePath: 'standard',
      fallbackReason: requestedScriptwriterMode ? (directorFallbackReason || 'scriptwriter_error:unknown') : null,
      // ★P5J I-2（additive）：本题邀约判定素材/硬闸（缺省 null；`generateResponse` 据此组判/兜底）
      inviteJudge: invitePromptStd,
      // ★V-28b：与导演链同一组装缝产物
      stayJudge: stayPromptStd,
      // ★★TD-20261213-V20-ONESHOT · W-3（锁位·透传）：同上（standard 兜底支直接用 `ctx` 的 additive 字段）。
      openingFactsInjected: ctx.openingFactsInjected === true,
      openingFactIds: Array.isArray(ctx.openingFactIds) ? ctx.openingFactIds : [],
      npcYaoProfile: result.npcYaoProfile,
      // ★★MEMORY-SEG P2 · Q-7（P3 R-2a）：本轮「她记得的事」**实际渲染入选**的 entryId（≤12）
      memoryAnchorsForWrite,
      // DC-01 Phase 5: 上下文用量可观测性
      contextUsage: result.contextUsage,
      // === VRC层复用数据 ===
      celestial: sc.celestial || null,
      momentHexagram: sc.momentHexagram || null,
      observationField: sc.observationField || null,
      sceneYaoProfile: sc.sceneYaoProfile || null,
      worldContext: sc.worldContext || null,
      sceneContext: sc.sceneContext || null,
      currentScene: sc.currentScene || null,
      locationName: sc.locationName || '',
      atmosphere: sc.atmosphere || '',
      // 98-雨谜 刀A 透传（2026-08-30）：standard 路径镜像 SharedContextBuilder `sceneLayer` 的 `weather`（原 :74）同式——
      // 独白链 standard 场合同享天气锚（值空不硬造；composite.weather 死支照登记不修，
      // 实际单腿=worldState.weather，与 sceneLayer 语义逐字一致）
      weather: sc.worldState?.weather || sc.celestial?.composite?.weather || '',
      celestialComposite: sc.celestial?.composite || null,
      // ★★P2-E（P1 行12/K-4）：来路包透出（供 generateResponse 在**落库成功后**
      //   按 `journeyHandoff.pendingUtterance.sourceBeadId` 清便签——不再靠 prompt 注入时的 read）。
      journeyHandoff: sc.journeyHandoff || null,
      // === SPRINT-30-SENTINEL：哨点审计条件事实（纯透出，不影响拼接） ===
      auditFacts: {
        hasSaveContext: !!ctx.saveContext,
        hasCelestial: !!sc.celestial,
        hasXiangResonance: !!sc.xiangResonance,
        // TD-YAOCHAIN-P0（2026-08-20 雷定音「P0 施工记得埋哨点」）：段14 后天形相 N-29 数据门——
        // 存档级有最近变爻就该渲染【大荒九丘·后天形相】段，失配即哨点告警
        hasYaoLastChange: !!sc.charYaoLastChange,
        // TD-YAOCHAIN-P3（2026-08-21）：N-30 形相比例行数据门——有 houtian 漂移就该渲染比例行
        hasHoutianDrift: !!(sc.charHoutian && sc.charHoutian.yaoDrift),
        // ★★P2-A（QIXI-20261021 · P1 锁位清单第 16 项）：S-50【同行来路】/ N-08 的数据门。
        //   ★P2-D（2026-10-21）起：两哨点锚点与数据门统一为【同行来路】/`hasJourneyHandoff`
        //     （旧【移动辰珠】段已删，由 `WorldLayerRenderer.movementRoad` 单模板取代）。
        //   渲染门 = `_appendSaveContext` 的 `renderSection('movementRoad', sc)`；
        //   `sc.journeyHandoff` 由 `dialogueContextBuilder` 两跳取（玩家珠→共享珠）⇒ 真值，不伪造。
        hasMovementBead: !!sc.movementBead,
        hasJourneyHandoff: !!sc.journeyHandoff,
        // ★TD-20261115-VOICE-WM（R-5 哨点数据门）：WM-近日传音 哨点 cond 键——
        //   WM 命中数挂进 facts（与渲染门同源：>0 ⇒ sc.voiceWm 已挂载 ⇒ 段必在；0=空线/降级 → skipped 不误报）
        hasVoiceWorkingMemory: !!__voiceWmStandard,
        voiceWmCount: __voiceWmStandard ? __voiceWmStandard.count : 0,
        hasVoiceDayDigest: !!__voicePastStandard,   // ★TD-20261228-VOICE-TIMESEQ-2：往日传音哨点数据门
        // ★★MEMORY-SEG P2（D-14 · N-50 · 2026-12-13）：她记得的事——条件事实（渲染后条数 > 0）
        hasRememberedAnchors: hasRememberedAnchorsStd,
        characterLayers: ctx.characterLayers || []
      }
    };
  }

  /**
   * 根据模块类型应用参数覆盖
   * v2.0: 多AI调度基础
   */
  static _applyModuleOverrides(settings, moduleType) {
    if (!settings || moduleType === 'dialogue') {
      return settings;
    }
    
    const overrides = {
      memory: { temperature: 0.3, maxTokens: 500 },
      experience: { temperature: 0.8, maxTokens: 1500 }
    };
    
    const override = overrides[moduleType];
    if (!override) {
      return settings;
    }
    
    return {
      ...settings,
      temperature: override.temperature,
      maxTokens: override.maxTokens
    };
  }

  /**
   * 调用AI API
   */
  // probeCtx（可选·第 4 参·TD-AITRUNC-P2 哨点用）：`{ characterId, saveId }`——只为让
  // `AI-截断` 探针行能带上「角色/存档」（有则带，无则 '-'）；**不进请求体、不参与任何判据**。
  // ★为什么走参数而不是读 settings：settings 是前端/DB 的 AI 配置（`_applyModuleOverrides`
  //   在 dialogue 档直接返回同一引用），往上面挂字会污染调用方对象。
  // ★★V-26（additive·缺省 null ⇒ 逐字旧行为）：`callOverrides` 供**独立判定**窄覆盖调用：
  //   `{systemPrompt, temperature, maxTokens, timeoutMs, thinking:'disabled', singleAttempt}`。
  //   只改本次请求体/超时/重试策略，不改任何既有调用方语义（缺省 = 旧逻辑一字不动）。
  static async callAIAPI(prompt, settings, moduleType = 'dialogue', probeCtx = {}, callOverrides = null) {
    assertExternalAIAllowed('dialogueService.callAIAPI');
    Logger.info('AI API 调用配置:', {
        model: settings.model,
        apiUrl: settings.apiUrl,
        promptLength: prompt.length
    });    
    // 清理API URL（去除反引号、空格等）
    let apiUrl = settings.apiUrl?.trim().replace(/[`'"\s]/g, '');
    
    // v2.3: 修复 - 支持任意合规的 API URL，不再强制 SiliconFlow
    const config = require('../config');
    if (!apiUrl || !apiUrl.startsWith('http')) {
        apiUrl = config.ai.fallbackUrl;
        Logger.warn('API URL 无效，使用默认 fallback 地址:', apiUrl);
    }
    
    // 确保 URL 以 /chat/completions 结尾（OpenAI 兼容格式）
    if (!apiUrl.includes('/chat/completions')) {
        apiUrl = apiUrl.replace(/\/?$/, '') + '/chat/completions';
    }

    // 验证API Key
    if (!settings.apiKey) {
      throw new Error('未配置API密钥');
    }
    // v2.3: 修复 - 支持任意模型名，不再强制 deepseek-ai/ 前缀
    let model = settings.model;
    if (!model) {
        model = config.ai.fallbackModel;
        Logger.warn('模型名未配置，使用默认模型:', model);
    }    

    Logger.debug('调用AI API:', {
      url: apiUrl,
      model: model,  // 注意这里用 model 而不是 settings.model
      promptLength: prompt.length
      // keyPrefix 已移除 — 安全审计 DEBT-B03
    });

    // v2.0: 根据模块类型选择系统提示词
    const SYSTEM_EXPERIENCE_PROMPT = require('../prompts/dialogue/system-experience');
    // SETTINGS-P2-2026-0722 方案A：dialogue 档由用户世界口吻配置决定，与 user 首行双写同源，fail-open 回退硬编码现状
    //
    // ★★C2（2026-10-20 · LINK 令 §三-3）：**movement 档必须显式在表里**。
    //   为什么必须：本函数末行是 `systemPrompts[moduleType] || systemPrompts.dialogue`——
    //   移动若走 `moduleType='movement'` 而表里没这一档，就会把移动 system
    //   **整条替换成对话的**（世界观/输出契约全错，且静默；LINK 令把它列为红线）。
    //   ★为什么惰性 require：`movementNarrative` 与 `dialogueService` 互相引用
    //   （移动的导演调用要 require 本文件；本处要取移动的导演 system 档）——
    //   在函数内 require 时两边模块都已初始化，不会在加载期成环。
    //   ★为什么拿不到就 throw 而不是回退 dialogue：回退 = 静默伪装成"跑通了"，
    //   比失败更坏；throw 会让本息回落模板（探针 `回落=异常:`），实测能看见。
    let movementSystemPrompt = null;
    try {
      const MovementNarrative = require('./movementNarrative');
      movementSystemPrompt = MovementNarrative.getDirectorSystemPrompt();
    } catch (e) {
      Logger.warn('[AI调度] movement system prompt 加载失败（拒绝用 dialogue 冒充）:', e.message);
    }
    const systemPrompts = {
      dialogue: DialoguePromptBuilder.resolveDialogueSystemPrompt(settings),
      memory: '你是一位记忆整理师。请根据提供的对话内容，提取关键信息，生成简洁的记忆条目。输出JSON格式。',
      // v2.4: experience 模式系统提示词提取到 prompts/dialogue/system-experience.js
      experience: SYSTEM_EXPERIENCE_PROMPT,
      movement: movementSystemPrompt
    };
    let systemPrompt = (callOverrides && typeof callOverrides.systemPrompt === 'string' && callOverrides.systemPrompt)
      ? callOverrides.systemPrompt
      : systemPrompts[moduleType];
    if (!systemPrompt && moduleType === 'movement') {
      throw new Error('MOVEMENT_SYSTEM_PROMPT_UNAVAILABLE：movement 档 system prompt 未加载，拒绝用 dialogue 冒充');
    }
    systemPrompt = systemPrompt || systemPrompts.dialogue;
    
    // v2.0: 使用前端传入的参数（覆盖全局配置）
    // DC-03 FIX: 兼容前端 parameters 对象封装（基础配置路径）与顶层字段（预设路径）
    // 前端 buildAISettings() 两种路径都把 temperature/maxTokens 放在 parameters 对象内，
    // 此处同时检查顶层字段和 parameters 对象，确保两种结构都能正确读取。
    const params = settings.parameters || {};
    // ★V-26：独立判定窄覆盖（temp=0 / maxTokens≤300；缺省 ⇒ 逐字旧值）
    const maxTokens = (callOverrides && callOverrides.maxTokens != null)
      ? callOverrides.maxTokens
      : (settings.maxTokens || params.maxTokens);
    const temperature = (callOverrides && callOverrides.temperature != null)
      ? callOverrides.temperature
      : (settings.temperature ?? params.temperature);
    
    Logger.info(`[AI调度] 模块类型: ${moduleType}, model: ${model}, temperature: ${temperature}, maxTokens: ${maxTokens}`);

    try {
      const requestBody = {
        model: model,
        messages: [
          {
            role: 'system',
            content: systemPrompt
          },
          {
            role: 'user',
            content: prompt
          }
        ],
        max_tokens: maxTokens,
        temperature: temperature
      };

      // QMZ-20260813-007（2026-08-13 雷定音）：思维链官方参数直通——
      // DeepSeek V4（含 flash）默认思考 enabled + reasoning_effort=high，若本地不显式传
      // 会走默认 high，reasoning_content 耗尽 max_tokens → 推理耗尽（QMZ-20260812-002 反复根因）。
      // 前端 chainOfThought.enabled/effort 用官方值（high/max），此处原样透传，不做本地映射，
      // 便于后续查错（是 API 问题还是预设写错，一眼对照官方参数）。
      const cot = settings.chainOfThought;
      if (cot) {
        if (cot.enabled) {
          requestBody.thinking = { type: 'enabled' };
          if (cot.effort === 'max' || cot.effort === 'high') {
            requestBody.reasoning_effort = cot.effort;
          }
        } else {
          // 显式关闭思考，覆盖 DeepSeek 默认 enabled——flash 走无思维链路径，不产生 reasoning_content
          requestBody.thinking = { type: 'disabled' };
        }
      }
      const axiosOptions = {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${settings.apiKey}`
        },
        timeout: (callOverrides && Number(callOverrides.timeoutMs) > 0) ? Number(callOverrides.timeoutMs) : 120000, // FIX: DeepSeek API 响应较慢，从 60s 增加到 120s
        // ★2026-12-22 Protocol http/Expected https 修复：axios 1.13 在 HTTPS_PROXY 指向
        // http:// 代理时会把本次连接协议改成 http:，并取 `httpAgent`。此前把 https URL
        // 的 agent 错填在 `httpAgent`（https.Agent），Node 看到 agent.protocol='https:'
        // 与 protocol='http:' 不符 ⇒ ERR_INVALID_PROTOCOL。两个槽各归其位后：
        // 直连按目标协议选、走 HTTP 代理按代理协议选，均匹配。
        httpAgent: aiHttpAgent,
        httpsAgent: aiHttpsAgent
      };
      // ★V-26：独立判定强制**关思考**（只要一行 JSON；开思考会占满 300 token 预算 ⇒ 推理耗尽空正文）
      if (callOverrides && callOverrides.thinking === 'disabled') {
        requestBody.thinking = { type: 'disabled' };
        delete requestBody.reasoning_effort;
      }
      // ★V-26：`singleAttempt` ⇒ 本函数**不升额重试**（重试由独立判定层自己数：P5 `尝试=n/2`）
      const singleAttempt = !!(callOverrides && callOverrides.singleAttempt === true);
      // ★2026-12-23 轻量版：只读记录 provider usage（每次 HTTP 尝试一个，重试也累计）。
      //   不写数据库、不进入请求体；成功后在 return 前挂 probeCtx.usage 供 generateResponse 透出。
      const providerUsageEvents = [];
      let totalAttempts = 0;

      // TD-QMZ-1677FIX FIX-3（雷定音 2026-08-10「重试代价可接受」）：截断检测 + 单次重试
      // 服务端可能在生成中途断开（ERR_BAD_RESPONSE / 返回截断 content，如 1677 实测「她垂眸看着杯中自」断句）。
      // 检测到截断则同 Prompt 重试 1 次换取完整叙事；重试仍截断则保留（写珠时由 dialogueBeadService 标记 aiTruncated）。
      // SPRINT-39 实测（2026-08-12）：deepseek-v4-pro 类思维链模型在导演模式返回
      // content="" + reasoning_content 非空 + finish_reason="length"——maxTokens 预算被
      // 推理过程耗尽，content 未开始生成即截断（standard 9/9 成功、导演 3/3 失败的根因）。
      // 检测到该形态则提升 maxTokens 同 Prompt 重试 1 次；重试仍空则原契约报错。
      let content = null;
      let reasoningBoosted = false;
      // ★TD-AITRUNC-P2（2026-09-23）：升额只做一次，value 即上面 AI_TRUNCATION_BOOST_TOKENS（单一出处）。
      //   为什么用独立标志而不是复用 attempt：**判据源有两个**（finish_reason='length' 确证 / 标点启发式兜底），
      //   若不设标志，启发式假阳性 + 真 length 交替出现时可能反复升额（成本失控·INV §五 修法2 风险）。
      let boosted = false;
      // ★★TD-AITRUNC-P2 哨点 · `AI-截断`（2026-09-24 雷批「补哨点」）：把"截断"从"疑似"变成**可统计**。
      //   ★为什么在这里：下面这个 for 是全对话链**唯一**的截断判定点；而在本哨点之前，截断只留一条
      //     `Logger.warn('…疑似截断…')`，**`finish_reason` 从不落盘** ⇒ 「判"截断"到底判对没有」无法统计
      //     （这正是 INV-20260923 §9.5-3 登记的那条：收益依赖统计启发式假阳性率）。
      //   ★它防的病：**判据不可证** —— 下次谁再说"疑似截断"，grep `[观外实测][AI-截断]` 就能算出
      //     「确证(length) / 启发式(假阳性嫌疑)」比例，不必再靠猜（本会话曾在这一点上绕远路）。
      //   ★一轮只打一条：逐次明细进 attempts 数组，到出口统一出账（不逐 attempt 打噪点）。
      //   ★`finish_reason` 在每个分支都拿得到：它在 for 顶部（`finishReason`）与判据共用同一个读数。
      const truncationAttempts = [];
      const emitTruncationProbe = () => {
        // 本轮一次截断判定都没有 ⇒ 不打（否则每一轮正常对话都会多一条噪声行）
        if (!truncationAttempts.some((a) => a.judge)) return;
        const reasons = truncationAttempts.map((a) => a.finishReason ?? '缺').join('→');
        const judge = truncationAttempts.some((a) => a.judge === 'length') ? 'length' : '启发式';
        // 内容长度按 attempt 串成链（`短→长`）⇒ 顺带回答 §9.5-1「升额后是否真拿到更完整内容」
        const lens = truncationAttempts.map((a) => a.contentLength).join('→');
        try {
          const { probe } = require('../utils/probeLogger');
          probe('AI-截断',
            `模块=${moduleType} 模型=${model} finish_reason=${reasons} 判据=${judge}`
            + ` 第 ${truncationAttempts.length}/2 次 maxTokens=${maxTokens}${boosted ? '→' + AI_TRUNCATION_BOOST_TOKENS : ''}`
            + ` 内容长度=${lens} 是否升额=${boosted ? '是' : '否'}`
            + ` 角色=${probeCtx.characterId || '-'} 存档=${probeCtx.saveId || '-'}`);
        } catch (_) { /* 埋点静默 */ }
      };
      for (let attempt = 0; attempt < (singleAttempt ? 1 : 2); attempt++) {
        const response = await axios.post(apiUrl, requestBody, axiosOptions);
        totalAttempts += 1;
        // ★2026-12-23 轻量版：拿到就记（即使后面因空正文/安全拦截抛错，这次实际也消耗了；
        //   本轮成功时再把各次尝试的 usage 求和，来源标 provider）。
        const _providerUsage = AiUsage.normalizeProviderUsage(response.data && response.data.usage);
        if (_providerUsage) providerUsageEvents.push(_providerUsage);
        const finishReason = response.data?.choices?.[0]?.finish_reason ?? null;

        // 验证响应
        if (!response.data?.choices?.[0]?.message?.content) {
          const rawMessage = response.data?.choices?.[0]?.message || {};
          const hasReasoning = typeof rawMessage.reasoning_content === 'string'
            && rawMessage.reasoning_content.trim().length > 0;
          // finishReason 已在本轮 for 顶部读取（TD-AITRUNC-P2：两处判据共用同一个读数，避免各读一份）。
          // E4-安全拦截识别（2026-08-26 雷实测「露骨言辞」钓出）：content 空 + finish_reason='stop' =
          // 模型正常收尾但输出被平台内容安全层置空（推理 reasoning_content 可完整生成、输出被拦）。
          // 与「推理耗尽」(finish='length'+reasoning 占满预算) 本质不同：重试无用（50000 仍空 08-26 实证），
          // 不重试直接报错——错误类型独立标记，前端可区分「安全拦截」vs「推理耗尽」vs「真格式错误」。
          // 本地后端无过滤（请求体无 moderation 参数/无敏感词检查），拦截发生在 DeepSeek 平台侧。
          if (finishReason === 'stop') {
            const safetyErr = new Error('内容被内容安全策略拦截（AI 已拒绝生成该内容——触及平台内容安全边界）');
            safetyErr.code = 'AI_SAFETY_BLOCKED';
            require('../utils/aiCallErrorLog').logAiCallError({
              source: 'DialogueService.callAIAPI.safetyBlocked',
              error: safetyErr,
              extra: {
                moduleType,
                httpStatus: response.status,
                choicesLen: response.data?.choices?.length ?? 0,
                finishReason,
                messageKeys: rawMessage ? Object.keys(rawMessage) : [],
                reasoningBoosted,
                hasReasoning,
                bodySnippet: JSON.stringify(response.data).substring(0, 500)
              }
            });
            try {
              const { probe } = require('../utils/probeLogger');
              probe('AI-安全拦截', '模块=' + moduleType + ' finish=stop content空 reasoning=' + (hasReasoning ? '有(推理通过·输出被拦)' : '无') + '→安全边界提示');
            } catch (_) { /* 埋点静默 */ }
            throw safetyErr;
          }
          // 推理耗尽重试：content 空 + reasoning_content 非空 = 预算被思维链耗尽。
          // 提升 max_tokens 后同 Prompt 重试，只提升一次避免无限循环；
          // standard 短推理场景不会触发（content 正常返回）。
          // 雷定音 2026-08-12（QMZ-20260812-002 实测）：4000 仍不足——deepseek-v4-pro
          // 导演编排推理量极大（16:28 复证 reasoningBoosted:true 仍失败）。
          // 不吝惜 token：上限开放至 50000（不再钳制 8000）——★TD-AITRUNC-P2 已改为引用
          // 文件顶部常量 `AI_TRUNCATION_BOOST_TOKENS`（此处 50000 只是说明文字，改值改常量）。硬限制记录——
          // 本地侧已放开；若 DeepSeek API 侧仍有 max_tokens 上限，以 ai-call-errors.log
          // 实测报错为准再校准（届时在 QMZ-20260812-002 补记 API 侧上限值）。
          if (hasReasoning && !boosted && !singleAttempt) {
            reasoningBoosted = true;
            boosted = true;
            // 雷定音 2026-08-12：直接开放 AI_TRUNCATION_BOOST_TOKENS（50000），不再随用户 maxTokens（2000）波动——
            // 不吝惜 token，避免 4000 仍不足再失败（17:03 复证 reasoningBoosted:true 仍失败）。
            // ★TD-AITRUNC-P2：上限收成单一出处（文件顶部常量），此处只引用，不再写字面量。
            const boostTo = AI_TRUNCATION_BOOST_TOKENS;
            Logger.warn(`[AI调度] ${moduleType} 推理耗尽（reasoning_content 占满预算，maxTokens=${maxTokens}，finish_reason=${finishReason}），提升 max_tokens 至 ${boostTo} 重试`);
            requestBody.max_tokens = boostTo;
            // BUG 修复（2026-08-12 17:17 实测）：此前 continue 直接进入 for 更新语句，
            // attempt++ 后 attempt=2 触发 `attempt < 2` 退出——50000 重试从未真正执行，
            // 返回的是上一轮（attempt 0）的截断 content（主窗口「最后一轮输出被截断」根因）。
            // attempt-- 抵消 for 更新，确保 50000 调用真正发生（reasoningBoosted 保证只提升一次）。
            attempt--;
            continue;
          }
          // 证据缺口修复（2026-08-12）：此前手动 throw 的 Error 不带 err.response，
          // logAiCallError 只能记 httpStatus=null/responseSnippet=null——实际响应内容被丢弃，
          // 无法诊断「HTTP 200 但 content 空」。此处补落盘响应结构摘要
          // （finish_reason / message 键 / choices 数 / body 前 500 字符），纯观测不阻塞。
          require('../utils/aiCallErrorLog').logAiCallError({
            source: hasReasoning
              ? 'DialogueService.callAIAPI.reasoningExhausted'
              : 'DialogueService.callAIAPI.emptyContent',
            // 2026-08-24 雷实测「天机运转受阻」钓出：报错信息误导——content 空多因推理耗尽（reasoning_content 占满预算）
            // 而非「数据格式错误」；前端提示已误导（玩家以为敏感词/死循环）。信息改准确：
            error: new Error(hasReasoning ? 'AI 推理资源耗尽（reasoning 占满预算，50000 重试仍空）' : 'AI API 返回数据格式错误（content 为空）'),
            extra: {
              moduleType,
              httpStatus: response.status,
              choicesLen: response.data?.choices?.length ?? 0,
              finishReason,
              messageKeys: rawMessage ? Object.keys(rawMessage) : [],
              reasoningBoosted,
              bodySnippet: JSON.stringify(response.data).substring(0, 500)
            }
          });
          try {
            const { probe } = require('../utils/probeLogger');
            probe('AI-空响应', '模块=' + moduleType + ' 推理耗尽重试=' + (reasoningBoosted ? '是(50000仍空)' : '否') + ' finish=' + (finishReason ?? '?') + '→天机运转受阻提示');
          } catch (_) { /* 埋点静默 */ }
          // ★哨点出账（TD-AITRUNC-P2）：本轮若非首掷就判过截断（例：attempt1 `length` 有正文 →
          //   升额后 attempt2 却返回空正文），这里把**已发生的截断判定**补落盘再抛错——
          //   否则该轮只留 `AI-空响应` 一条，"先被判截断过"这段事实就丢了。
          //   本轮一次判定都没有时是 no-op（`AI-空响应` 已单独留痕，不重复记账）。
          emitTruncationProbe();
          throw new Error('AI API 返回数据格式错误');
        }

        content = response.data.choices[0].message.content;
        // ★★TD-AITRUNC-P2（2026-09-23 · 判据升级，INV §五 修法 3）：**先看 `finish_reason`，标点启发式降为兜底**。
        //
        // ★为什么必须这样改（判例：注释与实现不符必改 / 陈年"疑似"永远无法升级为"确证"）：
        //   旧实现**只看** `isTruncatedResponse(content)`（`utils/aiResponseValidator.js:18-36`），
        //   `finish_reason` 只在 content 为空那一支被读 ⇒ 09-23 12:17 两次「疑似截断」**无法证实**
        //   （INV §三「判据缺口」/ §八①）。`finish_reason === 'length'` 才是**API 侧的确证**。
        //
        // ★`isTruncatedResponse` 是**启发式**，含 4 条规则（空/括号不配/`**角色**：`结尾无内容/未以收尾符结束）
        //   ⇒ **有假阳性**（已实测复跑，逐个坐实，不是猜）：
        //     · 中文右双引号 `”`(U+201D) / `"`(U+201C) 收尾 ⇒ 判"截断"（`CLOSING_PUNCT` 里那两个引号是
        //       ASCII `"`(U+0022)，**不认** U+201C/U+201D——这是 M4 与 M5 两种引号的错配）；
        //     · `她说——`（破折号收尾）、`这是结尾.`（英文句点收尾）⇒ 判"截断"；
        //     · `（未完）`、`一是甲。二是乙。` ⇒ 判正常（这两条启发式判对）。
        //   ⇒ ★**不可作为唯一判据**（无脑按它升额 = 无谓放大成本，INV §五 修法2 风险）。
        //   故此处：**确证 → 升额**；**启发式 → 先升额一次（保留旧行为）但注明"未确证"**，
        //   且因 `boosted` 只放行一次，不会因假阳性反复升额。留痕含判据来源，事后可分辨。
        const truncatedByFinish = finishReason === 'length';
        const truncatedByHeuristic = isTruncatedResponse(content);
        // ★一句话口径（TD-AITRUNC-P2 哨点）：**`finish_reason==='length'` 是确证；标点启发式只是兜底，
        //   且已知有假阳性**（假阳性清单见上）。探针 `AI-截断` 的 `判据=` 就是按这条口径落的，
        //   统计假阳性率时**只认 `判据=length` 为真截断**。
        // ★逐次明细只进数组，不打点（一轮一条汇总见 emitTruncationProbe）。
        //   注意 `attempt` 因升额支 `attempt--` 会**原地踏步**，故此处用数组长度自行计数。
        truncationAttempts.push({
          finishReason,
          judge: truncatedByFinish ? 'length' : (truncatedByHeuristic ? '启发式' : null),
          contentLength: content.length
        });
        // boostReason 非 null ⇒ 本轮升额重试；null ⇒ 采纳并退出
        const boostReason = (!boosted && !singleAttempt)
          ? (truncatedByFinish ? 'finish_reason=length(确证)'
            : (truncatedByHeuristic ? '标点启发式(未确证)' : null))
          : null;
        if (boostReason) {
          boosted = true;
          Logger.warn(`[AI调度] ${moduleType} 响应截断（第 ${attempt + 1}/2 次·判据=${boostReason}·finish_reason=${finishReason ?? '?'}），`
            + `提升 max_tokens 至 ${AI_TRUNCATION_BOOST_TOKENS} 重试`);
          requestBody.max_tokens = AI_TRUNCATION_BOOST_TOKENS;
          // 与推理耗尽支同式：attempt-- 抵消 for 更新，确保升额调用**真正发生**
          // （2026-08-12 17:17 血案：此前 continue 直接进 for 更新 ⇒ attempt=2 退出 ⇒ 升额从未执行）。
          attempt--;
          continue;
        }
        // 无升额由头 ⇒ 采纳（含"启发式已升过一次仍疑似"与"finish_reason=stop 但启发式疑似"两种）
        // ★必须显式 break 采纳：不加这句会继续跑下一轮 attempt（实测 3 次调用）——
        //   "已升过一次就采纳"是本批的**有意识取舍**（不因启发式假阳性反复烧钱），采纳即退出循环。
        if (truncatedByHeuristic) {
          Logger.warn(`[AI调度] ${moduleType} 响应仍疑似截断但不再升额（判据=标点启发式·未确证·finish_reason=${finishReason ?? '?'}`
            + `${boosted ? '·已升过一次' : ''}），按既有契约采纳（下游 dialogueBeadService 标 aiTruncated）`);
        }
        // ★哨点出账（本轮唯一一条 · TD-AITRUNC-P2）：采纳即整轮结束 ⇒ 在这里把整轮的截断判定汇总落盘。
        emitTruncationProbe();
        break;
      }

      // ★2026-12-23 轻量版：主回答用量摘要（只给本次调用；不含判官/感知/后台凝练）。
      //   provider 无 usage 时 buildMainAnswerUsage 才用本地估算，并标 source='estimate'。
      const usageSummary = AiUsage.buildMainAnswerUsage({
        events: providerUsageEvents,
        attempts: totalAttempts,
        promptText: String(systemPrompt || '') + '\n' + String(prompt || ''),
        completionText: content || '',
        model
      });
      if (probeCtx && typeof probeCtx === 'object') {
        try { probeCtx.usage = usageSummary; } catch (_) { /* 调用方传了冻结对象等：不因观测挂点打断正文 */ }
      }
      try {
        const { probe } = require('../utils/probeLogger');
        probe('AI用量',
          `链=${moduleType} 模型=${model} 入=${usageSummary.promptTokens != null ? usageSummary.promptTokens : '-'}`
          + ` 出=${usageSummary.completionTokens != null ? usageSummary.completionTokens : '-'}`
          + ` 计=${usageSummary.totalTokens != null ? usageSummary.totalTokens : '-'}`
          + ` 来源=${usageSummary.source} 调用=${usageSummary.attempts} 档=${probeCtx && probeCtx.saveId ? probeCtx.saveId : '-'}`);
      } catch (_) { /* 观测静默 */ }
      return content;
    } catch (error) {
      // 侦察补强（2026-07-31）：主对话 AI 调用失败落盘——终端可丢，证据不丢
      require('../utils/aiCallErrorLog').logAiCallError({
        source: 'DialogueService.callAIAPI',
        error,
        extra: { moduleType }
      });
      if (error.code === 'ECONNABORTED' || error.message?.includes('timeout')) {
        Logger.error('AI API 调用超时:', error.message);
        throw new Error('AI 服务响应超时，请检查网络连接或稍后重试');
      }
      throw error;
    }
  }

  /**
   * 调用AI API
   */



  /**
   * 解析AI响应
   * B07: 委托 ResponseParser
   */
  static parseResponse(response, knownCharacterNames = null) {
    return ResponseParser.parse(response, knownCharacterNames);
  }

  /**
   * ★V-19 P2b-2 **补正 #4**（P3 F-4③「剥离接线无行为锚」）：**stay 机器块剥离的可测接缝**。
   *
   * 病：剥离原先写在 `generateResponse` 内联（`if (blockStatus !== 'missing') directorResponseText = cleanText`），
   *   要验"块真被剥出正文"只能靠**源码文本钉**；P3 的 CF-2b 把该条件改成 `false`（块真的会进正文）⇒ 9 锚全绿。
   * 药：把这一步抽成**同步静态**（零 IO / 零副作用 / 不改状态），锚可直接"喂带块的 AI 返回 → 看返回正文"。
   *
   * 语义（单源仍在 `stayMarker`，本处只做"要不要用 cleanText"这一格判断）：
   *   · `DIALOGUE_STAY=off` ⇒ **原样返回**（`extract=null`）⇒ 旧路径逐字（不剥不解析）；
   *   · 无块（`missing`）⇒ **逐字返回原 raw**（明确表达"不归一、不动正文"）；
   *   · 块存在（**含坏块/半块**）⇒ 返回 fail-closed 后的 `cleanText` ⇒ 机器块**绝不**漏进正文/segments/凝练素材。
   *
   * @param {String} rawText 本轮 AI 原始返回（`aiResponse`）
   * @returns {{text:String, extract:Object|null}} `text` = 可直接进 claims gate / `parseResponse` 的正文
   */
  static _stripStayBlock(rawText) {
    const StayMarker = require('./stayMarker');
    if (!StayMarker.isEnabled()) return { text: rawText, extract: null };
    const extract = StayMarker.extract(rawText);
    if (extract.blockStatus === 'missing') return { text: rawText, extract };
    return { text: extract.cleanText, extract };
  }

  /**
   * ★V-19 P2b-2 **补正 #2**（lead 令 b5 改：**早块独立针**）：收束轮裁决 + `去留-早块` 探针。
   * ★★V-19 P2B2-FIX **S-2**（令 TD-20261213-STAY-P2B2-FIX）：**早块不丢** —— 早块暂存、收束轮回用。
   *
   * 病（令 §〇 真机）：第 5 息 AI 给了合法留块，第 9 息（机器判的收束轮）没给块 ⇒ 早块被丢弃 + 收束轮无块
   *   ⇒ `使用=兜底`，她的"留"白说。根因不是"她不会决"，是"她不知道这轮是收束轮"（S-1）+ 早块被扔（S-2）。
   * 药：① 非收束轮的合法块**暂存**（`lastBlock{round,data}`·key=本场共享珠 entryId·有界+TTL）；
   *     ② 收束轮**有块用收束轮、无块用最后早块**；坏块/半块仍 fail-closed（**不回落到早块**）。
   *     ③ 探针 `去留-判定` 的 `来源=` 由此透出（`stayIntent.source/staySourceRound`，不改签名）。
   *
   * 判据单源仍是 `stayMarker.adopt`（本方法不重写"只认收束轮"）；本方法做四件：
   *   ① 把块状态翻成链上封闭值（`missing|parsed|bad|stripped|early`）；
   *   ② 收束轮成块 / 收束轮无块但取到早块 时才产出 `stayIntent` / `stayCharacterId`（附 `source`/`sourceRound`）；
   *   ③ **早块时**打 `去留-早块`（`try/catch` 静默，埋点不是业务）+ 暂存；
   *   ④ `DIALOGUE_STAY=off` / 无 extract ⇒ 全部不执行（旧路径逐字）。
   *
   * 探针（逐字）：`档=<saveId 末8> 珠=<共享珠 entryId> 轮=N/9 处置=剥离并丢弃 原因=非收束轮`
   * · 只报"块被判早、剥离后**暂存待收束轮**"这一件事（`处置=剥离并丢弃` = 不进正文的语义不变）；
   * · `DIALOGUE_STAY=off` 或无块 ⇒ 0 针（旧路径逐字）。
   *
   * @param {Object|null} stayExtractResult `_stripStayBlock` 返回的 `extract`
   * @param {Object} p `{isSealRound, characterId, saveId, beadEntryId, roundIndex, maxRounds}`
   * @returns {{stayIntent:Object|null, stayCharacterId:String|null, stayBlockStatus:String|null}}
   *   · `stayIntent.source` / `stayIntent.sourceRound` = 决断来路（`收束轮|早块` + 早块轮次）
   *     ⇒ 段 2.7 的 `去留-判定 来源=` 与 S-5 `metadata.stay` 的单源（**不改本方法返回键集**，P2b-2 锚零破）
   */
  static _adoptStayBlock(stayExtractResult, {
    isSealRound = false, characterId = null, saveId = null, beadEntryId = null,
    roundIndex = null, maxRounds = null
  } = {}) {
    const out = { stayIntent: null, stayCharacterId: null, stayBlockStatus: null };
    const StayMarker = require('./stayMarker');
    if (!StayMarker.isEnabled() || !stayExtractResult) return out;
    // ★判据单源 = `stayMarker.adopt`（本方法不重写"只认收束轮"）；`seal` 只作本方法分支用
    const stayAdopted = StayMarker.adopt(stayExtractResult, { isSealRound: isSealRound === true });
    const seal = isSealRound === true;
    const roundNo = Number.isFinite(Number(roundIndex)) ? Number(roundIndex) : null;
    // 链路块状态（封闭）：收束轮成块=parsed / 早块=early / 坏块=bad|stripped / 无块=missing
    out.stayBlockStatus = stayAdopted.blockLabel === '早块'
      ? 'early'
      : (stayAdopted.blockLabel === '坏'
        ? stayExtractResult.blockStatus
        : (stayAdopted.blockLabel === '无' ? 'missing' : 'parsed'));
    const bindOwner = () => {
      // ★主对话对象 = 既有主对话人（`characterId`，与 `SharedContextBuilder.primaryCharacterId` 同源）；
      //   缺它（多角色场景未指定对象）⇒ B 不生效（id 为空 ⇒ 段 2.7 一律兜底，fail-closed）。
      out.stayCharacterId = characterId ? String(characterId) : null;
    };
    if (stayAdopted.stayIntent) {
      // 收束轮成块 ⇒ 用收束轮（**清掉早块暂存**：本轮已了结，早块不再有机会被用）
      out.stayIntent = Object.assign({}, stayAdopted.stayIntent, { source: '收束轮', sourceRound: roundNo });
      bindOwner();
      _stayCarryClear({ beadEntryId, saveId });
    } else if (out.stayBlockStatus === 'early') {
      // 早块 ⇒ 暂存待收束轮（形状合法才会被 remember 收下；`extract` 已 fail-closed 剥出正文）
      _stayCarryRemember({ beadEntryId, saveId, round: roundNo, data: stayExtractResult.stay });
      // ★补正 #2：早块 ⇒ 独立针（不同事实不同针：这里报的是"块被判早、剥离后丢弃"）
      try {
        require('../utils/probeLogger').probe('去留-早块',
          `档=${String(saveId || '').slice(-8)} 珠=${beadEntryId || '-'}`
          + ` 轮=${roundIndex == null ? '-' : roundIndex}/${maxRounds == null ? 9 : maxRounds}`
          + ' 处置=剥离并丢弃 原因=非收束轮');
      } catch (_) { /* 埋点静默（永不阻断主链） */ }
    } else if (out.stayBlockStatus === 'missing' && seal) {
      // 收束轮**无块** ⇒ 用最后一次早块（`早块轮 < 收束轮`；过期/同轮/无 ⇒ 兜底）
      const carried = _stayCarryTake({ beadEntryId, saveId, currentRound: roundNo });
      const norm = carried ? StayMarker.normalizeIntent(carried.data) : null;
      if (norm) {
        out.stayIntent = Object.assign({}, norm, { source: '早块', sourceRound: carried.round });
        out.stayBlockStatus = 'parsed';                 // 探针 `块=` 如实报留/走（用的是早块那份决断）
        bindOwner();
      }
    } else if (seal) {
      // 收束轮出现**坏块/半块** ⇒ fail-closed：当没有决断（**不回落到早块**——坏块优先不猜）
      _stayCarryClear({ beadEntryId, saveId });
    }
    return out;
  }

  /**
   * ★★V-19 P2B2-FIX **S-4**：`stay:false` 的去向反查（**唯一翻译口 = 既有 `_resolveDestinationSceneId`**）。
   *
   * 病（令 §一 S-4 / INV §一 H-2）：契约原要 `toSceneId`（场景 id），而 prompt 里**没有一个 sceneId**
   *   ⇒「走-有去向」事实上填不出（AI 只能写 null 或猜，硬编 id 会污染位置）。
   * 药（照 V-14 P3 invite 成法）：AI 只给 **`toSceneName`（地名原文）**；id 由程序反查：
   *   · 唯一命中 ⇒ `resolvedSceneId` + `toSceneId` 都填命中 id；
   *   · 多命/无命/域名/异常 ⇒ 两个都 null（**未中 ⇒ 走-听日程** + `去留-兑现 走=听日程` 针）；
   *   · ★**禁止 AI 直接写 sceneId**：本方法先把 `toSceneId` 清零，只采程序反查结果（AI 直给的一律不采信）。
   * ★不碰 `_resolveDestinationSceneId` 本体（只调用）；`stay:true` ⇒ 无去向可反查（只清 `resolvedSceneId`）。
   *
   * @param {Object|null} stayIntent 决断（就地改：`resolvedSceneId` / `toSceneId`）
   * @param {Object} p `{gameId, currentSceneId}`
   * @returns {Promise<Object|null>} 同一对象
   */
  static async _resolveStayDestination(stayIntent, {
    gameId = null, currentSceneId = null, nextSceneId = null, nextSceneName = null
  } = {}) {
    if (!stayIntent || typeof stayIntent !== 'object') return stayIntent || null;
    if (stayIntent.stay !== false) { stayIntent.resolvedSceneId = null; return stayIntent; }
    stayIntent.resolvedSceneId = null;
    // ★禁止 AI 直写 sceneId：一律清零（旧 `toSceneId` 只对手工/历史直调用例有意义，不在此采信）
    stayIntent.toSceneId = null;
    const name = stayIntent.toSceneName == null ? '' : String(stayIntent.toSceneName).trim();
    if (!name) return stayIntent;
    const curId = currentSceneId == null ? '' : String(currentSceneId).trim();
    const nextIdStr = nextSceneId == null ? '' : String(nextSceneId).trim();

    // ★甲案第 2 件（nextSceneId 直通）：程序已从日程查出精确的下一辰 sceneId——
    //   判定器给的地名与下一辰地名规范化一致、且该下一辰≠当前房间时，直接绑定该程序侧精确 id，
    //   不再把手里已有的 id 丢掉去赌字符串反查（陆苍雪案例：`宗主大殿` 反查 no-scene 实证）。
    if (nextIdStr && nextIdStr !== curId && nextSceneName) {
      const normPlace = (s) => String(s || '').replace(/[\s·・]/g, '');
      if (normPlace(nextSceneName) === normPlace(name)) {
        stayIntent.resolvedSceneId = nextIdStr;
        stayIntent.toSceneId = nextIdStr;
        return stayIntent;
      }
    }

    try {
      const match = await this._resolveDestinationSceneId(name, { gameId, currentSceneId });
      const hit = (match && match.sceneId) ? String(match.sceneId) : null;
      // ★甲案第 2 件（原地非离场去向）：反查命中的就是当前房间时，不作为「离开目的地」写入
      //   （避免生成「去向已经程序核实：本房间」的自相矛盾事实段）。
      if (hit && hit !== curId) {
        stayIntent.resolvedSceneId = hit;
        stayIntent.toSceneId = hit;
      }
    } catch (_) {
      // 反查异常 ⇒ 按"未中"fail-closed（不猜、不回落到 AI id）
      stayIntent.resolvedSceneId = null;
      stayIntent.toSceneId = null;
    }
    return stayIntent;
  }

  /**
   * ★★V-19 P2B2-FIX **S-3**：收束轮【去留素材】取数（**复用判官同族读口，不新造**）。
   *
   * 病（INV §二）：封珠轮 prompt 里「下一辰日程」命中 **0**、「她正在办的事」**0** ⇒ 她只能凭叙事感觉判去留，
   *   判不了"留得住吗""走会不会撞上自己在办的事"。
   * 药：收束轮给一行**事实**（下一辰场景/是否同当前/路程/在办/玩家末句），文案单源 = `stayMarker.buildMaterialBlock`。
   *
   * 取数（★**逐项失败降级不抛**；任一项取不到 ⇒ 该字段 `-`/`无`，整段仍出）：
   *   · 下一辰 = `ScheduleService.queryNextHourSchedule`（与 `dialogueScope._nextScene` 同口同参）；
   *   · 场景名 = `SceneNameResolver`（判官同口；sync 缓存优先，再 async）；
   *   · 耗时 = `SceneTopologyService.resolveMoveCost`（唯一距离权威·会典 74 第七条；null ⇒ `-`）；
   *   · 在办 = `ActionQueryService.listActive({saveId, ownerId})`（判官 `herActiveAction` 同口）；
   *     ★F-6（P5J-CODE-1 · 2026-12-14）：取数口**兼容两种导出**（`aq.ActionQueryService || aq`）——
   *     真实导出是 `{ ActionQueryService }` 类（`listActive` 静态），旧/桩形状是 `{ listActive }`。
   *   · 玩家末句 = 本轮 `playerMessage` 原文（截 60 字）。
   * 探针 `去留-素材`（令 S-6）：`档= 珠= 角色= 下一辰= 同场= 耗时= 在办= 在办数=`
   *   ★F-8（2026-12-14 · additive）：`在办=` 保留原字样（动作小句或「无」），**追加 `在办数=<条数>`**。
   *
   * @returns {Promise<{material:String, fields:Object}>}
   */
  static async _buildStayMaterial({
    gameId = null, saveId = null, characterId = null, gameTime = null,
    currentSceneId = null, playerMessage = '', preData = null, beadEntryId = null,
    // ★P5J I-2（additive）：`probeState=false` ⇒ 不重复打 `去留-素材` 针
    //   （邀约判定素材复用它取「下一辰/在办」，不能因 STAY=off 时冒出 `去留-*` 针）。
    probeState = true
  } = {}) {
    // ★F-8（2026-12-14）：`activeCount` = 在办行动条数（additive；失败/无 ⇒ 0）——探针 `在办数=` 与邀约素材同口。
    const fields = { nextSceneId: '', nextSceneName: '', sameScene: null, costChen: null, activeText: '无', activeCount: 0 };
    // ① 下一辰日程（queryNextHourSchedule·与 scope `_nextScene` 同口同参；失败 ⇒ 空）
    let nextSceneId = '';
    try {
      if (characterId && gameId && saveId && gameTime) {
        const next = await ScheduleService.queryNextHourSchedule({
          characterId: String(characterId),
          gameId,
          saveId,
          gameTime,
          playerContext: {},
          yaoChange: require('./decisionTrace').lastYaoChange(preData, String(characterId))
        });
        nextSceneId = String((next && next.sceneId) || '');
      }
    } catch (_) { nextSceneId = ''; }
    // ★甲案第 2 件（2027-01-01）：把程序已查到的精确下一辰 sceneId 一并带出，供 _resolveStayDestination 直通核验
    fields.nextSceneId = nextSceneId;
    // ② 场景中文名（判官同口 SceneNameResolver；sync 优先、async 兜底；失败 ⇒ 空）
    if (nextSceneId) {
      let name = '';
      try { name = String(require('./sceneNameResolver').resolveSync(gameId, nextSceneId) || ''); } catch (_) { name = ''; }
      if (!name) {
        try { name = String(await require('./sceneNameResolver').resolve(gameId, nextSceneId) || ''); } catch (_) { name = ''; }
      }
      fields.nextSceneName = name;
    }
    // ③ 是否同当前场景（缺任一侧 ⇒ null = 判不了）
    const cur = currentSceneId == null ? '' : String(currentSceneId).trim();
    if (nextSceneId && cur) fields.sameScene = String(nextSceneId) === cur;
    // ④ 去下一辰的路程（唯一距离权威；失败/不可判定 ⇒ null）
    if (nextSceneId && cur) {
      try {
        const cost = await require('./sceneTopologyService').resolveMoveCost(cur, nextSceneId, { gameId, silent: true });
        fields.costChen = (cost == null) ? null : (Number.isFinite(Number(cost)) ? Number(cost) : null);
      } catch (_) { fields.costChen = null; }
    }
    // ⑤ 她正在办的事（判官 `herActiveAction` 同口 `ActionQueryService.listActive`；失败 ⇒ 无）
    //   ★★F-6（P5J-CODE-1 · TD-20261214-FAVORCLEAN 一之补 · 2026-12-14）：取数口**兼容两种导出**：
    //     · 真实导出 = `{ ActionQueryService, … }` —— `listActive` 是**类静态方法**（`actionQueryService.js` 末段）；
    //     · 旧/桩形状 = `{ listActive }`（如 `v19-manual-close` 的 mock）。
    //     ⇒ `const svc = aq.ActionQueryService || aq;`（不改 `ActionQueryService` 本体、不改 `listActive` 语义）。
    //     ★病（改前）：`require('./actionQueryService').listActive` 在真实导出下恒 `undefined` ⇒ 抛错被本段
    //       `catch` 吞掉 ⇒ **生产「在办」恒为 `无`**（`v19-stay-fix` 旧 mock `{ listActive }` 掩盖）。
    let activeText = '无';
    let activeCount = 0;
    try {
      if (saveId && characterId) {
        const aq = require('./actionQueryService');
        const svc = aq.ActionQueryService || aq;
        const rows = await svc.listActive({ saveId, ownerId: String(characterId) });
        activeCount = Array.isArray(rows) ? rows.length : 0;
        activeText = this._describeStayActive((rows || [])[0] || null);
      }
    } catch (_) { activeText = '无'; activeCount = 0; }
    fields.activeText = activeText;
    fields.activeCount = activeCount;
    const material = require('./stayMarker').buildMaterialBlock({
      nextSceneName: fields.nextSceneName,
      sameScene: fields.sameScene,
      costChen: fields.costChen,
      activeText: fields.activeText,
      playerMessage
    });
    if (probeState !== false) {
      try {
        require('../utils/probeLogger').probe('去留-素材',
          `档=${String(saveId || '').slice(-8)} 珠=${beadEntryId || '-'} 角色=${characterId || '-'}`
          + ` 下一辰=${fields.nextSceneName || '-'}`
          + ` 同场=${fields.sameScene === true ? '是' : (fields.sameScene === false ? '否' : '-')}`
          + ` 耗时=${Number.isFinite(fields.costChen) ? `${fields.costChen}辰` : '-'}`
          // ★F-8（2026-12-14 · additive）：`在办=<动作小句|无>` 字样保留，追加 `在办数=<条数>`（无/失败 ⇒ 0）。
          + ` 在办=${fields.activeText || '无'} 在办数=${Number.isFinite(fields.activeCount) ? fields.activeCount : 0}`);
      } catch (_) { /* 埋点静默 */ }
    }
    return { material, fields };
  }

  /**
   * ★★V-28b J-2：三路共用的「素材 → 独立判定 → 反查前移 → 【去留·已定】」组装缝。
   * 判定失败：material/fact 全空、stayIntent=null，沿用程序兜底；不阻断封珠。
   * 邀约 accept：保留独立判定供 accept 优先仲裁，但不向正文注入 B 素材/事实。
   */
  static async _composeStayPrompt(built, options = {}, {
    characterId = null, saveId = null, gameId = null, currentSceneId = null,
    roundIndex = null, inviteJudge = null
  } = {}) {
    const StayMarker = require('./stayMarker');
    const StayJudge = require('./stayJudgeService');
    const empty = { material: '', fact: '', judge: null, stayIntent: null, elapsedMs: 0, suppressed: false };
    if (!StayMarker.isEnabled()) return empty;
    const material = String((built && built.material) || '');
    const cached = (options && options.stayJudge && typeof options.stayJudge === 'object')
      ? options.stayJudge
      : ((options && options.stayJudgeCache && options.stayJudgeCache.judge) || null);
    let judge = cached;
    if (!judge) judge = await StayJudge.judgeStay({
      material,
      callFn: this._resolveStayJudgeCallFn(options && options.aiSettings)
    });
    // 缓存对象由 generateResponse 持有：导演→标准内部降级与正文重试共用同一首判。
    if (options && options.stayJudgeCache && typeof options.stayJudgeCache === 'object') {
      options.stayJudgeCache.judge = judge;
    }
    const elapsedMs = Number((judge && judge.elapsedMs) || 0);
    const probePoint = (point, line) => {
      try { require('../utils/probeLogger').probe(point, line); } catch (_) { /* 埋点静默 */ }
    };
    const slot = String(saveId || '').slice(-8);
    if (!judge || judge.ok !== true || typeof judge.stay !== 'boolean') {
      probePoint('去留-注入',
        `结果=fail 段=无 长度=0 原因=${String((judge && judge.failureReason) || 'json')}`
        + ` 档=${slot} 角色=${characterId || '-'}`);
      return { ...empty, judge, elapsedMs };
    }

    const normalized = StayMarker.normalizeIntent({
      stay: judge.stay,
      reason: judge.reason,
      toSceneName: judge.toSceneName
    });
    if (!normalized) {
      probePoint('去留-注入', `结果=fail 段=无 长度=0 原因=shape 档=${slot} 角色=${characterId || '-'}`);
      return { ...empty, judge, elapsedMs };
    }
    const sourceRound = Number.isFinite(Number(roundIndex)) ? Number(roundIndex) : null;
    const stayIntent = Object.assign({}, normalized, { source: '独立', sourceRound });
    const stayBuiltFields = (built && built.fields && typeof built.fields === 'object') ? built.fields : {};
    await this._resolveStayDestination(stayIntent, {
      gameId, currentSceneId,
      nextSceneId: stayBuiltFields.nextSceneId || null,
      nextSceneName: stayBuiltFields.nextSceneName || null
    });
    const unresolvedName = (!judge.stay && !stayIntent.resolvedSceneId)
      ? String(stayIntent.toSceneName || '').trim() : '';
    const rawReason = String(judge.reason == null ? '' : judge.reason);
    const factJudge = Object.assign({}, judge, {
      toSceneName: stayIntent.toSceneName,
      resolvedSceneId: stayIntent.resolvedSceneId,
      // 定音：未中地名不得由 line 偷渡进正文；reason 若含该名也降为通用理由。
      reason: (unresolvedName && rawReason.includes(unresolvedName)) ? '另有安排' : judge.reason,
      line: unresolvedName ? '' : judge.line
    });
    // P3：兑现事实与正文事实同源；未中地名不得留在 metadata.stay.reason。
    stayIntent.reason = factJudge.reason;
    judge = factJudge;
    if (options && options.stayJudgeCache && typeof options.stayJudgeCache === 'object') {
      options.stayJudgeCache.judge = judge;
    }
    const fact = StayJudge.buildDecidedFactBlock(factJudge);
    if (!fact) {
      probePoint('去留-注入', `结果=fail 段=无 长度=0 原因=shape 档=${slot} 角色=${characterId || '-'}`);
      return { ...empty, judge, elapsedMs };
    }

    const decision = judge.stay ? '留' : '走';
    const composed = { material, fact, judge, stayIntent, elapsedMs, suppressed: false };
    const arbitrated = this._arbitrateStayPromptForInvite(composed,
      inviteJudge ? { judge: inviteJudge } : null, { characterId, saveId });
    if (arbitrated.suppressed) return arbitrated;
    probePoint('去留-注入',
      `结果=${decision} 段=有 长度=${fact.length} 档=${slot} 角色=${characterId || '-'}`);
    return arbitrated;
  }

  /** V-28b J-1：去留判定传输唯一口；测试覆写 STAY_JUDGE_CALL，生产走 callAIAPI 窄覆盖。 */
  static _resolveStayJudgeCallFn(settings) {
    const override = this.STAY_JUDGE_CALL;
    if (typeof override === 'function') return (prompt) => override(prompt);
    if (!settings || !settings.apiKey) return null;
    return (prompt) => this.callAIAPI(prompt, settings, 'dialogue', {}, STAY_JUDGE_CALL_OVERRIDES);
  }

  /** V-28b J-5：双判定并行完成后的统一 accept 仲裁；不改 stayIntent，仅抑制 B 正文注入。 */
  static _arbitrateStayPromptForInvite(stayPrompt, invitePrompt, { characterId = null, saveId = null } = {}) {
    if (!stayPrompt || !stayPrompt.judge || stayPrompt.judge.ok !== true
        || !invitePrompt || !invitePrompt.judge || invitePrompt.judge.ok !== true
        || invitePrompt.judge.decision !== 'accept') return stayPrompt;
    const decision = stayPrompt.judge.stay === true ? '留' : '走';
    try {
      require('../utils/probeLogger').probe('去留-注入',
        `结果=${decision} 段=无 长度=0 原因=邀约accept 档=${String(saveId || '').slice(-8)} 角色=${characterId || '-'}`);
    } catch (_) { /* 埋点静默 */ }
    return { ...stayPrompt, material: '', fact: '', suppressed: true };
  }

  /**
   * 在办行动 → 素材里的一小句（只给事实；`listActive` 形状见 `actionQueryService`）。
   * @param {Object|null} a
   * @returns {String}
   */
  static _describeStayActive(a) {
    if (!a) return '无';
    const kind = String(a.kind || '');
    const tgt = (a.target && typeof a.target === 'object') ? a.target : {};
    const name = String(tgt.name || '').trim();
    if (kind === 'seek') {
      const who = name || (String(tgt.id || '') === 'player' ? '你' : '那人');
      return `去见${who}`;
    }
    if (kind === 'goto') {
      const place = name
        || String((a.metadata && (a.metadata.targetSceneName || a.metadata.arrivedSceneId || a.metadata.targetSceneId)) || '').trim();
      return place ? `前往${place}` : '前往某处';
    }
    const status = String(a.status || '');
    return kind ? `${kind}${status ? `（${status}）` : ''}` : '进行中';
  }

  /**
   * ★★P5J I-2/I-3/I-5（TD-20261214-P5JUDGE · 甲' 改名 `INVITE_ANSWER_*` 标记）：
   * 收束轮【邀约判定素材】取数 + 硬闸程序判（**一次取数，两条 prompt 链共用**）。
   *
   * 素材（TD I-2，**严禁任何数值**）：
   *   · 目的地名（+1 读 `SceneNameResolver`；AI 只看名，不看 id）；
   *   · 下一辰日程 + 在办（复用 `_buildStayMaterial`，`probeState:false` ⇒ 不冒 `去留-*` 针）；
   *   · 势（`HoutianStateEngine.readYaoForces` **只读**；`qualitativePower` 只取 `side` 定性，`force` 数值不进 prompt）；
   *   · 玩家邀约语（由调用方传本轮真实合成输入；缺省单源 = `inviteAnswerMarker.buildMaterialBlock` 默认「（邀她同行）」）；
   *   · 关系近事（已在既有 prompt 装配内，**不重复搬**）。
   *
   * 硬闸（D5：`creator_lock`/`interactable` **程序判、不进 AI**）：
   *   · 本方法算 `gate.ok` 供 `generateResponse` 直判（gate 失败 ⇒ 程序判 decline，不注入判块契约）；
   *   · **不把 gate 结果写进素材**（D5「不进 AI」逐字）。
   *
   * 逐项失败降级不抛：目的地/日程/在办/势任一项取不到 ⇒ 该字段 `-`/`无`/`未显`；gate 读失败 ⇒ `ok:true`（fail-open：
   * 硬闸读不出来时不许替她拒——判仍交 AI，旧行为链不断）。
   *
   * @returns {Promise<{material:String, fields:Object}>}
   */
  static async _buildInviteMaterial({
    gameId = null, saveId = null, characterId = null, gameTime = null,
    currentSceneId = null, inviteAsk = null, preData = null, beadEntryId = null,
    inviteUtterance = null
  } = {}) {
    const InviteAnswer = require('./inviteAnswerMarker');
    const fields = {
      destName: '', sameScene: null,
      nextSceneName: '', nextSameScene: null,
      activeText: '无', activeCount: 0, powerLabel: '未显',
      gate: { ok: true, reason: '', source: '', dialogueContext: '' }
    };
    const currentScene = currentSceneId == null ? '' : String(currentSceneId).trim();

    // ① 目的地名（AI 只看名）：优先玩家侧给的地名原文，否则由 id 反查名（+1 读）
    const destSceneId = (inviteAsk && inviteAsk.sceneId != null) ? String(inviteAsk.sceneId).trim() : '';
    const destNameRaw = (inviteAsk && inviteAsk.toSceneName != null) ? String(inviteAsk.toSceneName).trim() : '';
    if (destNameRaw) {
      fields.destName = destNameRaw.slice(0, InviteAnswer.SCENE_NAME_MAX_CHARS);
      fields.sameScene = destSceneId ? (destSceneId === currentScene) : null;
    } else if (destSceneId) {
      fields.sameScene = destSceneId === currentScene;
      if (currentScene && destSceneId === currentScene) {
        // 同场 = 就在此地（不另查名）
        fields.destName = '同场';
      } else {
        let name = '';
        try { name = String(require('./sceneNameResolver').resolveSync(gameId, destSceneId) || ''); } catch (_) { name = ''; }
        if (!name) {
          try { name = String(await require('./sceneNameResolver').resolve(gameId, destSceneId) || ''); } catch (_) { name = ''; }
        }
        fields.destName = name;
      }
    }

    // ② 下一辰日程 + 在办（复用 `_buildStayMaterial` 同一取数口；不重复打 `去留-素材` 针）
    //   ★F-8（2026-12-14）：`activeCount`（在办条数）与 `activeText` 一并同口透传（邀约判定素材与去留素材同源）。
    try {
      const stayBuilt = await this._buildStayMaterial({
        gameId, saveId, characterId, gameTime, currentSceneId, preData, beadEntryId, probeState: false
      });
      fields.nextSceneName = stayBuilt.fields.nextSceneName || '';
      fields.nextSameScene = stayBuilt.fields.sameScene;
      fields.activeText = stayBuilt.fields.activeText || '无';
      fields.activeCount = Number.isFinite(stayBuilt.fields.activeCount) ? stayBuilt.fields.activeCount : 0;
    } catch (_) { /* 逐项降级：保持 '-'/'无' */ }

    // ③ 势（只读·去数值：只用 side 定性，force 数值不上 prompt）
    try {
      const st = (preData && preData.characterStates)
        ? ((typeof preData.characterStates.get === 'function')
          ? preData.characterStates.get(String(characterId))
          : preData.characterStates[String(characterId)]) || null
        : null;
      const rows = require('./houtianStateEngine').readYaoForces(st && st.houtian ? st.houtian : null, {
        nowDay: require('./houtianStateEngine').gameDayOf(gameTime)
      });
      fields.powerLabel = InviteAnswer.qualitativePower(rows);
    } catch (_) { fields.powerLabel = '未显'; }

    // ④ 硬闸（程序判·不进 AI）——★R-P5J-1 三档归因（`classifyGate` 单源）：
    //   creator_lock（作者锁死）/ unconfigured（无日程配置=数据缺口）/ not_interactable（有配置但当前不可交互）。
    //   ★"拒"的语义不变（仍不建幕间、不放行给 AI）；只是把"为什么拒"分层，供台词/探针/metadata 归因。
    try {
      if (characterId && gameId && saveId && gameTime) {
        const cur = await ScheduleService.querySchedule({
          characterId: String(characterId),
          gameId, saveId,
          gameTime,
          playerContext: {}
        });
        fields.gate = InviteAnswer.classifyGate(cur);
      }
    } catch (_) {
      // 硬闸读失败 ⇒ fail-open（ok:true）：不许因读不出来就替她拒
      fields.gate = { ok: true, reason: 'gate_read_failed', source: '', dialogueContext: '' };
    }

    const material = InviteAnswer.buildMaterialBlock({
      destName: fields.destName,
      sameScene: fields.sameScene,
      nextSceneName: fields.nextSceneName,
      nextSameScene: fields.nextSameScene,
      activeText: fields.activeText,
      powerLabel: fields.powerLabel,
      ...(inviteUtterance != null && String(inviteUtterance).trim()
        ? { inviteUtterance: String(inviteUtterance).trim() }
        : {})
    });
    return { material, fields };
  }

  /**
   * ★★V-26 J1/J2（TD-20261214-V26-P5J2）：**独立判定先行**的唯一组装接缝（纯逻辑 + 一次注入调用）。
   *
   * 顺序（令 J2）：`_buildInviteMaterial`（素材 + 硬闸）→ **独立判定调用**（仅 gate 通过）→
   *   产出 `invitePrompt = {material, gate, judge, elapsedMs}`；正文 prompt 据此注入【邀约·已定】。
   *
   * · gate.ok===false ⇒ **不调判定**（J5：硬闸命中不调 AI）、material=''（不进 AI）、judge=null；
   * · 判定失败 ⇒ material=''、judge={ok:false,…}（正文不注假事实；不阻断封珠）；
   *   ★material 一并清空的理由：没有判定就没有"已知决定"，此时给素材只会让正文模型自行站队，
   *     更容易与"不建幕间 / 前台她没接话头"矛盾（P3 只检测；J4 失败面）。
   * · 判定成功 ⇒ material 照给 + 【邀约·已定】事实段（P7 探针 `段=有|无 长度=`）。
   *
   * @param {{material:String, fields:Object}} built `_buildInviteMaterial` 返回
   * @param {Object} options buildPrompt 的 options（取 `inviteJudge` 缓存 / `aiSettings`）
   * @param {{characterId:String|null, saveId:String|null}} ctx 探针/调用上下文
   * @returns {Promise<{material:String, gate:Object|null, judge:Object|null, elapsedMs:Number}>}
   */
  static async _composeInvitePrompt(built, options = {}, { characterId = null, saveId = null } = {}) {
    const InviteAnswer = require('./inviteAnswerMarker');
    const gate = (built && built.fields && built.fields.gate) ? built.fields.gate : null;
    const material = String((built && built.material) || '');
    const gateOk = !(gate && gate.ok === false);
    const probePoint = (point, line) => {
      try { require('../utils/probeLogger').probe(point, line); } catch (_) { /* 埋点静默 */ }
    };
    const slot = String(saveId || '').slice(-8);
    if (!gateOk) {
      // J5：硬闸三档 ⇒ 不调 AI 判定；decline + 模板台词由 `_resolveInviteDecision` 程序直判
      probePoint('邀约-注入', `结果=gate 段=无 长度=0 档=${slot} 角色=${characterId || '-'}`);
      return { material: '', gate, judge: null, elapsedMs: 0 };
    }
    const cached = (options && options.inviteJudge && typeof options.inviteJudge === 'object')
      ? options.inviteJudge : null;
    let judge = null;
    if (cached) {
      // 正文重试复用首次判定（P5：判定不被重复调用；仍按已判结果注入事实段）
      judge = cached;
    } else {
      const InviteJudge = require('./inviteJudgeService');
      const callFn = this._resolveInviteJudgeCallFn(options && options.aiSettings);
      judge = await InviteJudge.judgeInviteAnswer({ material, callFn });
    }
    const fact = (judge && judge.ok === true) ? InviteAnswer.buildDecidedFactBlock(judge) : '';
    if (!fact) {
      // 判定失败（P1/P2 已由判定层打针）：不给素材、不注假事实（J4 失败面）
      probePoint('邀约-注入',
        `结果=fail 段=无 长度=0 原因=${String((judge && judge.failureReason) || 'json')}`
        + ` 档=${slot} 角色=${characterId || '-'}`);
      return { material: '', gate, judge, elapsedMs: Number((judge && judge.elapsedMs) || 0) };
    }
    probePoint('邀约-注入',
      `结果=${judge.decision} 段=有 长度=${fact.length} 档=${slot} 角色=${characterId || '-'}`);
    return { material, gate, judge, elapsedMs: Number(judge.elapsedMs || 0) };
  }

  /**
   * ★★V-26 J1：判定调用的**传输口**（唯一）。
   *   测试接缝 = `DialogueService.INVITE_JUDGE_CALL`（类静态覆写；afterEach 复位 null ⇒ 回生产链）；
   *   生产 = `callAIAPI` 窄覆盖调用（单调用不升额 / temp=0 / maxTokens=300 / 10s 超时 / 关思考）。
   * @param {Object|null} settings AI 设置（取 apiKey/apiUrl/model）
   * @returns {Function|null} `(prompt) => Promise<String>`；无设置 ⇒ null（判定层判 no_config）
   */
  static _resolveInviteJudgeCallFn(settings) {
    const override = this.INVITE_JUDGE_CALL;
    if (typeof override === 'function') return (prompt) => override(prompt);
    if (!settings || !settings.apiKey) return null;
    return (prompt) => this.callAIAPI(prompt, settings, 'dialogue', {}, INVITE_JUDGE_CALL_OVERRIDES);
  }

  /**
   * ★★V-26 J3/J4/J5：**判定结果 → 本链消费形状**的唯一接缝（纯同步 · 可直调锚）。
   *
   * 语义：
   *   · 硬闸 `gate.ok===false` ⇒ 程序直判 decline + 三档台词（J5；AI 判定不参与）；
   *   · 判定失败/缺判定 ⇒ `decision:null`（J4：不建幕间 + 前台"她没接这个话头"；**不抛穿**）；
   *   · 判定成功 ⇒ 采信独立判定（blockStatus='judge'）。
   *   ★不再剥/消费 `[[INVITE_ANSWER_*]]` 块（J3）；本接缝不碰正文（正文清理在调用方）。
   *
   * @param {{judge:Object|null, gate:Object|null}} p
   * @returns {{answer:{decision:String|null, line:String, reason:String, blockStatus:String, conflict:Boolean}}}
   */
  static _resolveInviteDecision({ judge = null, gate = null } = {}) {
    const InviteAnswer = require('./inviteAnswerMarker');
    try {
      if (gate && gate.ok === false) {
        const gateReason = InviteAnswer.GATE_REASONS.includes(String(gate.reason))
          ? String(gate.reason)
          : (gate.reason === 'creator_lock' ? 'creator_lock' : 'not_interactable');
        return {
          answer: {
            decision: 'decline',
            line: InviteAnswer.buildGateDeclineLine({ reason: gateReason, dialogueContext: gate.dialogueContext }),
            reason: gateReason,
            declineReason: gateReason,
            blockStatus: 'gate',
            conflict: false
          }
        };
      }
      if (judge && judge.ok === true && InviteAnswer.DECISIONS.includes(String(judge.decision || ''))) {
        return {
          answer: {
            decision: String(judge.decision),
            line: InviteAnswer.normalizeLine(judge.line),
            reason: InviteAnswer.normalizeReason(judge.reason),
            blockStatus: 'judge',
            conflict: false
          }
        };
      }
      return {
        answer: {
          decision: null,
          line: '',
          reason: (judge && judge.failureReason) ? `判定失败:${judge.failureReason}` : '无判定',
          blockStatus: 'judge_failed',
          conflict: false
        }
      };
    } catch (_) {
      // 组装异常**绝不阻断封珠**（J4：失败 ⇒ 不建幕间；不抛穿）
      return { answer: { decision: null, line: '', reason: 'parse_error', blockStatus: 'judge_failed', conflict: false } };
    }
  }

  /**
   * 提取控制命令
   * B07: 委托 ResponseParser
   *
   * @deprecated 【去数值化 · 核心哲学】DC-01
   * 自 2026-07-06 起，FAVOR/TRUST/MOOD 数值控制已全面废弃。
   * 关系变化由 Chronicle V2 叙事化记录 + 缘相标签承载。
   * 此方法保留为兼容桩，始终返回空值。
   */
  static _extractControlCommands(text) {
    return ResponseParser.extractControlCommands(text);
  }

  /**
   * 移除控制命令，返回干净的内容
   * B07: 委托 ResponseParser
   *
   * @deprecated 【去数值化 · 核心哲学】DC-01
   * 自 2026-07-06 起废弃，保留为透传桩。
   */
  static _removeControlCommands(text) {
    return ResponseParser.removeControlCommands(text);
  }

  /**
   * 获取默认响应（用于错误降级）
   */
  static getDefaultResponse() {
    return config.defaults.characters.map(char => ({
      type: char.name,
      content: `${char.name}静静地看着你，等待你的下文...`
    }));
  }

  /** CURRENTTRIP · 同一 perception 的来源时序映射；只复制引用，不查库、不改召回。 */
  static _sourceTimeRefMapOf(perception) {
    const out = {};
    for (const bead of [...(Array.isArray(perception?.selfBeads) ? perception.selfBeads : []), ...(Array.isArray(perception?.qianlongRoad) ? perception.qianlongRoad : [])]) {
      if (!bead?.sourceTimeRef) continue;
      for (const key of [bead.entryId, bead.beadId]) {
        const id = String(key || '');
        if (id) out[id] = bead.sourceTimeRef;
      }
    }
    return out;
  }

  /**
   * 生成AI响应（主方法）- 集成记忆系统
   * 现在包含世界书知识库、用户角色设定、三层记忆系统
   */
  static async generateResponse(message, characterId, userId = null, gameId = null, aiSettings = null, saveId = null, moduleType = 'dialogue', contextRounds = 1, mode = 'single', clientMessageId = null, useScriptwriterMode = false, internalOptions = {}) {
    const effectiveMode = mode || 'single';
    // ★★MANUALCLOSE（C-2/W-8）：**内部**开关——手动封珠的收束轮（唯一调用方 = `runManualSealRound`）。
    //   · 缺省 false ⇒ **旧行为逐字**（不读、不写、不改任何分支）；
    //   · true ⇒ ①buildPrompt 强制收束锚；②本轮按收束轮裁决（`_adoptStayBlock(isSealRound:true)`）；
    //     ③**不调 saveMemory/appendRound/saveDialogue**（不落珠=C-2）；④回包 additive 带 `manualSealRound`。
    const manualSealRound = internalOptions && internalOptions.manualSealRound === true;
    const sealOrigin = manualSealRound
      ? String((internalOptions && internalOptions.sealOrigin) || 'player_end')
      : null;
    // ★★P5J I-4（additive）：本轮的**玩家邀约**（仅手动收束轮、且路由只在邀约在场时传）。
    //   · 缺省 ⇒ `inviteAsk=null` ⇒ 不建素材、不注契约、不组判、不消费（旧行为逐字）；
    //   · kill（`DIALOGUE_INVITE_JUDGE_KILL` 真值）⇒ 同缺省（I-8：kill=旧行为）。
    let inviteAsk = null;
    try {
      if (manualSealRound && internalOptions && internalOptions.inviteAsk
          && require('./inviteAnswerMarker').isEnabled()) {
        inviteAsk = internalOptions.inviteAsk;
      }
    } catch (_) { inviteAsk = null; }
    // #region debug-point A:gen-start
    __dbgReport('A', 'dialogueService.js:generateResponse', 'generateResponse 入口', { message: message.substring(0, 50), characterId, userId, gameId, saveId, moduleType, mode: effectiveMode, clientMessageId });
    // #endregion
    Logger.info('开始生成AI响应:', { message: message.substring(0, 50), characterId, userId, gameId, moduleType, mode: effectiveMode });

    let updatedGameTime = null;
    let updatedAtmosphere = '';
    let updatedLocationName = '';
    let currentSceneDescription = '';
    let currentSceneId = '';
    let currentGameTime = null;
    let prompt = '';
    let moduleSettings = null;
    // SPRINT-30-SENTINEL：promptAudit 声明必须在大 try 之外——catch 错误分支（AI 失败兜底）
    // 也引用 promptAudit（挂审计报告取证）；try 块级作用域下，try 内声明在 catch 中不可见
    // （存量 ReferenceError，2026-08-11 由 qmz-008-dialogue-time-freeze 测试暴露）。
    let promptAudit = null;
    // QMZ-20260811-004：P2 提取结果（pendingDestination/monologues）声明在 try 层——
    // 同时供后台写珠透传（saveMemory→appendRound→9 息封顶自动封珠）与下方响应返回前端
    // （封珠时前端回传）。若声明在 else 块内，try 层 return 引用即 ReferenceError
    // （2026-08-11 单人对话实测暴露，与 promptAudit 同族作用域缺陷）。
    let pendingDestination = null;
    let monologues = [];
    // ★V-26/P4：正文模型调用耗时（串行总耗时读数的正文段；判定段 = `inviteJudgeElapsedMs`）
    let bodyElapsedMs = 0;
    // ★2026-12-23 轻量版：本次「主回答」真实 token 用量摘要（只含正文生成调用，含其重试；
    //   不含判官/感知/后台凝练）。失败分支无 → 保持 null，不冒充有读数。
    let mainAnswerUsage = null;
    // ★★V-26 F1（P3 打回 · 2026-12-14）：独立判定的**回包/重试缓存**载体——
    //   · 声明在 try 之外 ⇒ 失败回包（catch 的受控出口）也能带上已有判定；
    //   · 供 `runManualSealRound` 在正文重试时经 `internalOptions.inviteJudge` 传回 ⇒ 判定只调 1 次。
    let inviteJudge = null;
    let inviteJudgeElapsedMs = 0;
    // V-28b：去留首判随成功/内容失败回包带回，正文重试经 internalOptions.stayJudge 复用。
    let stayJudge = null;
    let stayJudgeElapsedMs = 0;
    let sealJudgeElapsedMs = 0;

    try {
      // ====== experience 模式：透传 Prompt，原样返回 AI 响应 ======
      if (moduleType === 'experience') {
        const settings = aiSettings || await this.getAISettings(userId);
        if (!settings || !settings.apiKey) {
          throw new Error('AI 服务未配置，请通过管理后台设置 API Key、URL 和模型');
        }
        moduleSettings = this._applyModuleOverrides(settings, 'experience');
        
        Logger.info('[Experience模式] 透传前端Prompt，直接调用AI API');
        const _expUsageCtx = { characterId, saveId };
        const aiResponse = await this.callAIAPI(message, moduleSettings, 'experience', _expUsageCtx);
        mainAnswerUsage = _expUsageCtx.usage || null;
        
        // 原样返回AI原始响应，让前端自行解析为经历JSON
        return {
          success: true,
          data: aiResponse,
          commands: { favorDelta: 0, trustDelta: 0, newMood: null },
          message: '经历生成成功',
          usage: mainAnswerUsage
        };
      }
      // ===========================================================

      // 并行获取所需数据
      const [dbSettings, userCharacter, gameCharacters] = await Promise.all([
        this.getAISettings(userId),
        userId ? this.getUserCharacter(userId, saveId) : null,
        gameId ? Character.find({ gameId }) : Promise.resolve([])
      ]);

      // MULTI-DIALOGUE-P0: scene 模式加载当前场景在场角色，否则保持单角色
      let character = null;
      let presentCharacters = [];
      // ★★R-1 C1（令 §三-1）：scene 分支改取**三态**，absent 透传给 prompt 装配面
      //   （`absentCharacters 缺省 []` ⇒ 非 scene 分支/无档时新段恒不出·行为与今日逐字相同）。
      let absentCharacters = [];
      // ★TD-20261125-GUANWAI-G3 件①：在途事实（同一次 `_getPresenceState` 求值产物；缺省 [] ⇒ 新段恒不出）
      let inFlight = [];
      if (effectiveMode === 'scene' && saveId) {
        const presenceState = await this._getPresenceState(saveId, gameId);
        presentCharacters = presenceState.present;
        absentCharacters = presenceState.absent;
        inFlight = Array.isArray(presenceState.inFlight) ? presenceState.inFlight : [];
        character = presentCharacters[0] || null;
        if (character) characterId = character._id.toString();
      } else {
        character = await this.getCharacter(characterId);
        // ★W-0（TD-20261226-CHAR-AND-INTEL-FIX · 治 7 月断裂点 F 复现）：显式 single 目标 id 被底层静默降级成默认林婉时拒绝继续
        //   （在 prompt 组装 / AI 调用 / 落珠 / 写史 / 推时之前抛出；WeakSet 标记使 mock 普通对象不误伤；typeof 守卫兼容部分模块 mock）。
        const _charSvcGuard = require('./characterService');
        if (_charSvcGuard && typeof _charSvcGuard.assertRequestedCharacterFound === 'function') {
          _charSvcGuard.assertRequestedCharacterFound(character, characterId);
        }
        presentCharacters = character ? [character] : [];
      }

      // MULTI-DIALOGUE-P0: 当前场景无 NPC 时，用空壳角色兜底，避免后续单角色逻辑报错
      if (!character) {
        character = { name: '旁白', prompt: '', description: '' };
      }

      Logger.info('[generateResponse] 获取数据完成 - mode:', effectiveMode, 'character:', character?.name, 'presentCount:', presentCharacters.length, 'userCharacter:', userCharacter ? userCharacter.name : 'null', 'gameId:', gameId, 'saveId:', saveId, 'userId:', userId);

      // 合并默认角色与游戏内角色，去重
      const allCharacterNames = [
        ...config.defaults.characters.map(c => c.name),
        ...gameCharacters.map(c => c.name).filter(Boolean)
      ];
      const uniqueCharacterNames = [...new Set(allCharacterNames)];
      Logger.debug('当前世界可用角色:', uniqueCharacterNames);

      // ── ★TD-20261003-NAMEECONOMY（F-6 甲闸·注入面收窄·构建处判定——builder 是同步纯拼接）──
      //   注入名单 = 在场者 ∪ 无 _id 模板名（不判定不收窄·§八.5） ∪ 相识/闻名已至（getKnowableNames·60s 缓存）；
      //   ★parseResponse 白名单（:1481）保持**全量** uniqueCharacterNames（§八.2 铁律：注入收窄·解析保全量）。
      //   缺省诚实（判例㉓）：getKnowableNames ⇒ null ⇒ 不收窄（旧行为）。
      let injectableCharacterNames = uniqueCharacterNames;
      try {
        if (saveId) {
          const AcquaintanceService = require('./acquaintanceService');
          const _kn = await AcquaintanceService.getKnowableNames({
            gameId, saveId,
            allCharacters: [...config.defaults.characters, ...gameCharacters]
          });
          injectableCharacterNames = AcquaintanceService.narrowRosterByCognition({
            uniqueCharacterNames,
            defaultCharacters: config.defaults.characters,
            gameCharacters,
            presentCharacters,
            knowable: _kn
          });
          // 探针 `可用名单-收窄`（档尾 6 位·全量=N 收窄后=M 截去=K·恒打含 0·用名非 ID·构建处打）
          try {
            require('../utils/probeLogger').probe('可用名单-收窄',
              `档=${String(saveId).slice(-6)} 链=main 全量=${uniqueCharacterNames.length} 收窄后=${injectableCharacterNames.length} 截去=${uniqueCharacterNames.length - injectableCharacterNames.length} 名单=${injectableCharacterNames.join('、') || '（空）'}${_kn ? '' : ' 判定=null(缺省诚实·未收窄)'}`);
          } catch (_) { /* 埋点静默 */ }
        }
      } catch (rosterErr) {
        Logger.warn('[generateResponse] 甲闸名单判定失败（降级不收窄·旧行为）:', rosterErr.message);
        injectableCharacterNames = uniqueCharacterNames;
      }

      // 优先使用前端传递的AI设置，否则使用数据库设置
      const settings = aiSettings || dbSettings;

      // SETTINGS-P2-2026-0722 方案A：前端 aiSettings 不透传 modules，补挂 DB modules 作为世界口吻/输出补充读取源（fail-open，无 modules 时行为同现状）
      if (settings && !settings.modules && dbSettings?.modules) {
        settings.modules = dbSettings.modules;
      }
      
      if (!settings || !settings.apiKey) {
        throw new Error('AI 服务未配置，请通过管理后台设置 API Key、URL 和模型');
      }

      // 获取匹配的世界书条目（知识库系统）
      // ★★TF-20261016-WBFIX-2：透传 `saveId`/`gameId` 供**召回面埋点**使用
      //   —— ★原调用**不传 options** ⇒ 埋点的 `档/作用域` 恒空、**限流键也退化成同一桶**
      //     （★"限流键并入哪一面"就落不了地）⇒ ★只加这一处透传，**零行为变化**。
      const matchingEntries = await this.getMatchingWorldbookEntries(message, 0, { saveId, gameId });
      const worldbookContent = this.formatWorldbookContent(matchingEntries);

      // DC-01 Phase 4: 从 settings 读取用户自定义 tokenBudget，取消 500 硬上限
      // D3: 服务端硬上限=成本护栏（历史：500 → 32000 → 300000，2026-07-29 诊断令）
      // ★#63（2026-11-12 定音）：300000 是**旧硬顶**，已落后于模型/前端（userAIConfig tokenBudget max=1,000,000）。
      //   改为可配置 `AI_CONTEXT_MAX_TOKENS`（默认 640000=雷当前预算），超限仍 warn 截断——护栏保留，值对齐。
      const HARD_TOKEN_LIMIT = Number(process.env.AI_CONTEXT_MAX_TOKENS) || 640000;
      let tokenBudget = settings?.context?.tokenBudget || null;
      if (tokenBudget && tokenBudget > HARD_TOKEN_LIMIT) {
        Logger.warn(`[DialogueService] tokenBudget ${tokenBudget} 超过硬上限 ${HARD_TOKEN_LIMIT}（AI_CONTEXT_MAX_TOKENS），已截断`);
        tokenBudget = HARD_TOKEN_LIMIT;
      }

      // ★★V-26 F1（P3 打回 · 2026-12-14）：**判定缓存必须真读回**——
      //   `runManualSealRound` 在正文重试时把首判随 `internalOptions.inviteJudge` 传回；
      //   本处透传进 buildPrompt options ⇒ `_composeInvitePrompt` 的 `cached` 命中 ⇒ **判定只调 1 次、
      //   重试间判定不翻转**。★首掷该键不存在（null）⇒ buildPrompt 收 null 与旧行为逐字等价。
      const cachedInviteJudgeForPrompt = (internalOptions && internalOptions.inviteJudge) || null;
      const cachedStayJudgeForPrompt = (internalOptions && internalOptions.stayJudge) || null;
      // generateResponse 持有本尝试首判缓存；同一 buildPrompt 内导演降级标准也读这份引用。
      const stayJudgeAttemptCache = { judge: cachedStayJudgeForPrompt };

      // 构建提示词（包含记忆系统和角色经历，传入全部角色名和saveId）
      // TD-P2: 透传 useScriptwriterMode（千目凝珠剧本师路径，仅 scene 模式生效）
      const buildPromptResult = await this.buildPrompt(
        message, character, worldbookContent, userCharacter, gameId, characterId,
        injectableCharacterNames, saveId, contextRounds, userId,
        {
          mode: effectiveMode, presentCharacters, absentCharacters, inFlight, tokenBudget, aiSettings: settings, useScriptwriterMode,
          // ★★MANUALCLOSE（W-2）：收束轮强制（缺省 false ⇒ 两链判据/文案逐字旧行为）
          forceSealRound: manualSealRound,
          sealOrigin,
          // ★★P5J I-4（additive）：本轮玩家邀约（缺省 null ⇒ 两链 prompt 逐字旧行为）
          inviteAsk,
          // ★★V-26 F1：正文重试复用的独立判定（首掷 null；只有 runManualSealRound 带缓存时才非空）
          inviteJudge: cachedInviteJudgeForPrompt,
          stayJudge: cachedStayJudgeForPrompt,
          stayJudgeCache: stayJudgeAttemptCache
        }
      );
      // ★★V-26 F1（P3 打回 · 2026-12-14）：把判定结果**在正文调用之前**落变量——
      //   正文失败（内容失败类，catch 回包）也要能带回判定 ⇒ 重试侧可缓存、判定只调 1 次。
      //   （J3/J4 消费块会再赋同值，幂等。）
      inviteJudge = (buildPromptResult && buildPromptResult.inviteJudge && buildPromptResult.inviteJudge.judge)
        ? buildPromptResult.inviteJudge.judge : null;
      inviteJudgeElapsedMs = Number(
        (buildPromptResult && buildPromptResult.inviteJudge && buildPromptResult.inviteJudge.elapsedMs) || 0
      );
      stayJudge = (buildPromptResult && buildPromptResult.stayJudge && buildPromptResult.stayJudge.judge)
        ? buildPromptResult.stayJudge.judge : (stayJudgeAttemptCache.judge || null);
      stayJudgeElapsedMs = Number(
        (buildPromptResult && buildPromptResult.stayJudge && buildPromptResult.stayJudge.elapsedMs) || 0
      );
      const parallelJudgeMs = Number(
        (buildPromptResult && buildPromptResult.stayJudge && buildPromptResult.stayJudge.parallelJudgeElapsedMs)
        ?? (buildPromptResult && buildPromptResult.inviteJudge && buildPromptResult.inviteJudge.parallelJudgeElapsedMs)
      );
      sealJudgeElapsedMs = Number.isFinite(parallelJudgeMs)
        ? parallelJudgeMs : Math.max(inviteJudgeElapsedMs || 0, stayJudgeElapsedMs || 0);
      const promptParts = buildPromptResult.promptResult;
      const npcYaoProfile = buildPromptResult.npcYaoProfile;
      const contextUsage = buildPromptResult.contextUsage;
      const vrcData = buildPromptResult; // 传递全部数据供 VRC 层使用
      // TD-P2: 剧本师路径返回字段（观测台展示用）
      const scriptwriterData = buildPromptResult.scriptwriterMode ? {
        scriptwriterMode: true,
        crossResonance: buildPromptResult.crossResonance || [],
        characterPerceptions: buildPromptResult.characterPerceptions || []
      } : null;
      prompt = Array.isArray(promptParts) ? promptParts.join('\n') : promptParts;

      // ★★P2-E（QIXI-20261021 · P1 行12 / CQ-09/CQ-10）：**顶层裸注入已删**。
      //   改前：读 pending 便签后 `prompt = '[玩家·…] ' + text + '\n' + prompt`
      //     （在 user 首行、system 规则之前 ⇒ 被后文淹没、AI 不接）。
      //   现在：末拍话只经【同行来路】段（`WorldLayerRenderer._renderMovementRoad` 读
      //     `journeyHandoff.pendingUtterance`）消费——**单一来源**，位置在 prompt 中段的来路段里。
      //   ★旧档无 handoff/pending ⇒ 不注入（不编）。
      //   ★世界的便签（`worldState.pendingPlayerUtterance`）只保留 A-10 写/清，**不再进 prompt**。
      Logger.debug('构建的提示词长度:', prompt.length);

      // ★A-14 监控：本次 prompt 是否消费了末拍话；同一 source 在清口前二次注入 ⇒ duplicate。
      this._tracePendingInjection({
        buildPromptResult,
        saveId,
        characterId,
        clientMessageId,
        message
      });

      // === SPRINT-30-SENTINEL: Prompt 哨点审计（零 AI，纯观测，失败静默降级不阻塞对话） ===
      // 两路径统一出口：每条发给 AI 的 Prompt 产出一份结构化体检报告。
      // 出口：终端摘要 + backend/logs/prompt-audit.log（JSONL）+ 响应 debug.promptAudit。
      // 排查入口（误报/漏报）：promptAuditService.js SENTINEL_RULES ↔ SPEC-20260730-PROMPT-CONTRACT
      try {
        const PromptAuditService = require('./promptAuditService');
        const facts = buildPromptResult.auditFacts || {};
        const layers = facts.characterLayers || [];
        const currentCharId = String(character?._id || characterId || '');
        promptAudit = PromptAuditService.audit({
          prompt,
          path: buildPromptResult.effectivePath || (buildPromptResult.scriptwriterMode ? 'scriptwriter' : 'standard'),
          mode: effectiveMode,
          context: {
            saveId, gameId,
            requestedScriptwriterMode: buildPromptResult.requestedScriptwriterMode === true,
            modeSource: buildPromptResult.modeSource || (useScriptwriterMode ? 'request_body' : 'legacy_default'),
            effectiveMode: buildPromptResult.effectiveMode || effectiveMode,
            effectivePath: buildPromptResult.effectivePath || (buildPromptResult.scriptwriterMode ? 'scriptwriter' : 'standard'),
            fallbackReason: buildPromptResult.fallbackReason ?? null,
            presentCount: presentCharacters?.length || 0,
            // ★B-5/M2（2026-10-29）：在场名单+来源——只透出 `_getPresentCharacters` 已有的 `presenceSource`，不改判定。
            present: (presentCharacters || []).map(c => ({
              name: c.characterName || c.name || '无名',
              source: c.presenceSource || 'unknown'
            })),
            tokenBudget,
            hasWorldbook: facts.hasWorldbook ?? !!worldbookContent,
            hasUserCharacter: !!userCharacter,
            hasCrossResonance: (buildPromptResult.crossResonance || []).length > 0,
            hasGameTime: facts.hasGameTime,
            hasCelestial: facts.hasCelestial,
            hasChronicle: facts.hasChronicle,
            hasColdMemory: facts.hasColdMemory,
            hasAnyMoodHint: facts.hasAnyMoodHint,
            // ★B3（令 §十二.2-D）：S-17 条件事实改名 `hasArrivalHints`（auditFacts 同源透出，不重算）
            hasArrivalHints: facts.hasArrivalHints,
            hasSaveContext: facts.hasSaveContext,
            // ★★S-49/N-49 序章哨点（2026-10-16 修复·**同类第二次**）：
            //   `auditFacts` 已备 `hasPrologueRecap`（本函数 buildPrompt 的 `:642`），
            //   但本 context 是【白名单逐字段挑】——★**未挑即 `undefined`**
            //   ⇒ PromptAuditService `conditionMet = context[rule.cond]` = undefined
            //   ⇒ `:303` 恒判 `status='skipped', reason='条件未知，不判定'`
            //   ⇒ ★实测 prompt-audit.log 里 S-49 **61/61 全为 undefined**（true 0 次）· N-49 全库 0 次，
            //     而序章段**实际渲染过 6 次** ⇒ ★不是没数据，是**眼睛瞎了**。
            //   ★与 `:1431-1433` 记的 2026-08-23 同一个坑（`hasAnyHoutianEvidence` 首版误加在 auditFacts 处）同族。
            hasPrologueRecap: facts.hasPrologueRecap,
            // ★★S-21「角色实时感知」哨点（2026-10-16 修复·**同类第三次**·同 `hasPrologueRecap` 一行的形状）：
            //   `auditFacts` 已备 `hasAnyThoughts`（本函数 buildPrompt 的 `:646`），但本 context 是
            //   【白名单逐字段挑】——★**未挑即 `undefined`** ⇒ `PromptAuditService :283 conditionMet = context[rule.cond]`
            //   = undefined ⇒ `:303` 恒判 `status='skipped', reason='条件未知，不判定'`
            //   ⇒ ★S-21 的"眼睛"从未睁开（"测试全绿而读数恒废"）。
            //   ★值源 = `facts.hasAnyThoughts`（**不重算** ⇒ 与 buildPrompt 数据门同源·与 `hasPrologueRecap` 同法）。
            hasAnyThoughts: facts.hasAnyThoughts,
            // ★FIX2b（2027-01-01 S-11/S-21 V2 变体门）：值与 ScriptwriterAgent V2 渲染门逐字同构（:728 欲言 / :732 神态）——
            //   欲言：draft 非空且不 startsWith('【')；神态：present 非空且不 startsWith('【')。
            //   故意只放 context 白名单、不塞进 auditFacts 对象（保持 auditFacts 契约形状不变，三-e 元测试兼容）。
            hasAnyScriptDraft: layers.some(l => { const d = l.perception?.thoughts?.draft; return !!(d && String(d).trim() && !String(d).startsWith('【')); }),
            hasAnyScriptPresent: layers.some(l => { const pr = l.perception?.thoughts?.present; return !!(pr && !String(pr).startsWith('【')); }),
            hasXiangResonance: facts.hasXiangResonance,
            // N-11 判定与渲染门对齐（TD-DUALPATH P1-方案A 2026-08-11：渲染条件由 length>1
            // 放宽为 >=1 并补思考层渲染——单人场景也注入角色感知；哨点条件同步放宽，
            // 否则单人场景会误报「条件满足但段落缺失」（同 S-20 失配模式）
            hasCurrentMoodHint: layers.length >= 1 && layers.some(l => String(l.characterId) === currentCharId &&
              (l.perception?.moodHint || l.perception?.thoughts?.present || l.perception?.thoughts?.intention)),
            // N-12 判定与渲染门对齐（TD-DUALPATH P1-方案A；★B3：去掉 offstage 判定——
            //   标准路径同行者状态只留 moodHint，旧观外 bits 已从 `dialoguePromptBuilder` 移除）
            hasOtherMoodHint: layers.some(l => String(l.characterId) !== currentCharId && l.perception?.moodHint),
            // SPRINT-33-P1：导演编排账本哨点 S-20 条件事实
            hasLedger: facts.hasLedger || false,
            // ★★D 批 B-3（R-8）：【上一程】数据门——**与渲染门逐字同构**（同 hasLedger 的教训/白名单坑）：
            //   渲染门 = `ScriptwriterAgent._buildScriptPrompt` 的 `Array.isArray(ledger?.journeys) && length`；
            //   本 context 是白名单逐字段挑，**未挑即 undefined ⇒ 哨点恒 skipped** ⇒ 必须同批挑。
            hasLedgerJourneys: facts.hasLedgerJourneys || false,
            // SPRINT-39-CONDBEAD（2026-08-12）：辰珠记忆哨点 S-22/S-23/S-24/N-24 条件事实——
            // 与渲染门同构（ScriptwriterAgent `_buildScriptPrompt` 的 `selfBeads`/`sceneBeads` 渲染门（原 :265/:277）、dialoguePromptBuilder `_appendSaveContext` 的 `selfBeads` 渲染门（原 :1047））：
            // 有记忆数据（selfBeads/sceneBeads）就该渲染对应段落；穿透珠带 recalledByResonance
            // 就该渲染「此刻想起」标记。数据门与渲染门失配即哨点告警（QMZ-20260812-001 数据门对照）
            hasSelfBeads: layers.some(l => l.perception?.selfBeads?.length),
            // ★TD-20261115-VOICE-WM（R-5 哨点数据门）：WM-近日传音 cond 键——
            //   本 context 是【白名单逐字段挑】（同 hasPrologueRecap/hasAnyThoughts 两起"未挑即 undefined ⇒ 恒 skipped"血案），
            //   ⇒ 必须同批挑；值源 = `facts.hasVoiceWorkingMemory`（两路径 auditFacts 各按本链真值给·不重算）
            hasVoiceWorkingMemory: facts.hasVoiceWorkingMemory,
            // ★2027-01-01 补漏挑（传音支脉加 WM-往日传音 哨点后漏挑白名单，致该哨点线上恒 skipped 并带红 prologue-recap 三-e/四-c/四-d）：
            //   与上方 hasVoiceWorkingMemory 同法：值源取 auditFacts 已备的 facts.hasVoiceDayDigest，不重算；未备时 false 不冒充未知。
            hasVoiceDayDigest: facts.hasVoiceDayDigest === true,
            // ★★MEMORY-SEG P2（D-14 · 三件套之③「白名单」 · 2026-12-13）：S-58/N-50 的 cond 键——
            //   `auditFacts` 两处已备（导演/标准各按本链真值）⇒ 本 context 是**白名单逐字段挑**，
            //   未挑即 `undefined` ⇒ 哨点恒 skipped（同 hasPrologueRecap/hasAnyThoughts 两次血案）。
            //   ★`prologue-recap.test.js` 三-e/四-d 会枚举 auditFacts ↔ 白名单，漏挑即红。
            hasRememberedAnchors: facts.hasRememberedAnchors,
            // TD-QIANLONG-A（2026-08-31）：她的来路哨点 S-48/N-48 数据门——与渲染门同构
            // （CharacterAgent perceive 单口挂 perception.qianlongRoad·M2；S-22/N-24 同模式）
            hasQianlongRoad: layers.some(l => l.perception?.qianlongRoad?.length),
            hasSceneBeads: layers.some(l => l.perception?.sceneBeads?.length),
            hasRecalledByResonance: layers.some(l => l.perception?.selfBeads?.some(b => b.recalledByResonance)),
            // TD-P40P3（2026-08-13）：月/年视角哨点 S-27/N-27 数据门——
            // 有她的月/年视角（viewpoint，TD-P40P0/P1 分布式凝练产物）就该渲染 ·月）/·年）层级标记；
            // legacy 存量珠 fallback 共享 summary 无 viewpoint → 门为 false（不强迫渲染，只测新产物）
            hasSelfBeadsMonth: layers.some(l => l.perception?.selfBeads?.some(b => b.layer === 3 && b.viewpoint)),
            hasSelfBeadsYear: layers.some(l => l.perception?.selfBeads?.some(b => (b.layer ?? 0) >= 4 && b.viewpoint)),
            // TD-YAOCHAIN-P0：N-29 后天形相哨点数据门（段14 复活的自动回归眼睛，消费岗 WARNING-2 落地）
            // 2026-08-20 实测钓出：判定与渲染门对齐（同 N-11 失配模式）——段14 只在单角色路径渲染
            // （dialoguePromptBuilder `isScene` else 单角色分支（原 :489）），scene 群像路径走 _appendSceneCharacterContext
            // 无形相段；scene 模式下 cond 须为 false，否则恒报「条件满足但段落缺失」。
            // scene 群像形相渲染 = P3 增补项（TD-YAOCHAIN-P3 §二 关3 补，待雷定音）
            hasYaoLastChange: facts.hasYaoLastChange && effectiveMode !== 'scene',
            // TD-YAOCHAIN-P3：N-30/N-31 形相比例行/缘相后天段数据门——与段14 同闸（单角色路径渲染，
            // scene 群像无形相段，cond 须 false，同 N-29 scene 失配模式）
            hasHoutianDrift: facts.hasHoutianDrift && effectiveMode !== 'scene',
            // YAO-DIR-EMOTION（2026-08-24）：S-31/S-32/S-33 数据门——节拍段恒渲染；高潮/冷落行门=账本数据（同函数 ledger 变量，白名单挑字段教训）
            // 2026-08-27 审计修复（离昭 Phase1 发现）：prevBeat/ledger 是 buildPrompt 块级变量，
            // 本作用域（generateResponse）引用即 ReferenceError → `generateResponse` 的 promptAudit try/catch（原 :1212）静默吞 → 对话链审计全灭
            // （prompt-audit.log 中 scriptwriter/standard 0 条实证）。改读 facts.*——
            // 三数据门已移入 buildPrompt `auditFacts`（原 :543-566 区域，变量在作用域内）。
            hasPrevBeat: facts.hasPrevBeat || false,
            hasLedgerClimax: facts.hasLedgerClimax || false,
            hasLedgerUnderplayed: facts.hasLedgerUnderplayed || false,
            // TD-YAOENGINE-CONTEXT-AGG：S-36 数据门（与 S-34 同模式，渲染门同构）
            hasSceneDialogue: facts.hasSceneDialogue || false,
            // ★★P2-A（QIXI-20261021 · P1 锁位清单第 16 项）：S-50【同行来路】/ N-08 移动辰珠的数据门——
            //   ★同一"auditFacts 备了 · 白名单没挑 ⇒ conditionMet 恒 undefined ⇒ 哨点永远 skipped"坑
            //   （见上方 hasPrologueRecap/hasAnyThoughts 两次修复的逐字记录）。本 context 是白名单逐字段挑，
            //   未挑即 undefined；`prologue-recap.test.js` 三-e/四-d 会枚举 auditFacts ↔ 白名单，漏挑即红。
            hasMovementBead: facts.hasMovementBead || false,
            hasJourneyHandoff: facts.hasJourneyHandoff || false,
            // YAO-DIR-01 哨点先行（2026-08-23）：S-29/S-30 数据门——从 layers 直判（感知层挂 perception.houtianEvidence）。
            // 首版误加在 buildPromptResult.auditFacts 组装处（原 :501），而本 context 是白名单逐字段挑（原 :1046-1095）——
            // 未挑即 undefined（conditionMet 字段缺席），2026-08-23 雷双人场实测钓出。此闸不设 scene 限制：
            // S-29/S-30 本就是导演路径（scene 多人）断层监护哨，与 N-29/N-30 的 single 闸相反。
            hasAnyHoutianEvidence: layers.some(l => !!l.perception?.houtianEvidence),
            // ★A-27（2026-10-23）：S-35 专用门——只有“显影全文”存在时才要求渲染显影行；
            //   drift/yaoHistory 只约束 S-29，不得拿来要求 S-35（否则日/月复核前假报警）。
            hasAnyHoutianManifestation: layers.some(l =>
              !!(l.perception?.manifestationSummary && String(l.perception.manifestationSummary).trim())),
            // 2026-08-13 侦察点补埋：记忆截断数据门（S-25/S-26 对照）——
            // 渲染门 slice(0,5)/substring(0,300) 上限 vs 数据门实际条数/字数
            maxSelfBeadsCount: Math.max(0, ...layers.map(l => l.perception?.selfBeads?.length || 0)),
            maxSceneBeadsSummaryLen: Math.max(0, ...layers.map(l => (l.perception?.sceneBeads || []).reduce((s, b) => s + (b.summary?.length || 0), 0)))
          }
        });
        PromptAuditService.persist(promptAudit);
        // 侦察补强（2026-07-31）：标准路径 Prompt 全文落盘——此前三条 AI 链路中
        // 只有标准路径无全文日志（QMZ-20260729-008 遗留缺口），与剧本师/独白对齐
        if (!buildPromptResult.scriptwriterMode) {
          PromptAuditService.logFullPrompt('standard-prompts.log', {
            saveId, gameId, mode: effectiveMode,
            characterId: characterId || '',
            presentCount: presentCharacters?.length || 0
          }, prompt);
        }
        const sentinelSummary = promptAudit.verdict === 'skipped'
          ? `⏭ 跳过（${promptAudit.sentinels[0]?.reason || 'prompt_too_short'}）`
          : `${promptAudit.sentinels.filter(s => s.present).length} 段命中`;
        Logger.info(`[PromptAudit] ${promptAudit.verdict} | ${promptAudit.path}/${effectiveMode} | ${sentinelSummary} | ${prompt.length} chars` +
          (promptAudit.warnings.length ? ` | ⚠ ${promptAudit.warnings.join('；')}` : ''));
        buildPromptResult.promptAudit = promptAudit;
      } catch (auditErr) {
        Logger.warn('[PromptAudit] 审计失败（非阻塞）:', auditErr.message);
      }

      if (userCharacter) {
        Logger.info('已加载用户角色:', userCharacter.name);
      }

      // v2.0: 根据 moduleType 应用模块参数覆盖
      moduleSettings = this._applyModuleOverrides(settings, moduleType);

      // P0-CB: 对话期间不再推进时间（QMZ-008 根治，24号元册「轮不是辰」）
      // advance(1) 移出每轮路径 → 由「对话结束」触发一次（P1 closeDialogue 接入点）
      // 本阶段最小修复：保留时间推进的「副作用数据」获取，但不推进
      let cachedCelestial = null;  // v1.0: 缓存天象，确保 saveMemory 与 Prompt 一致
      if (saveId) {
        try {
          const { UserSave, Scene } = require('../models');
          const TimeEngine = require('./timeEngine');
          const save = await UserSave.findById(saveId);
          if (save?.data) {
            const worldState = save.data.worldState || {};
            const gameTime = worldState.gameTime || {};
            cachedCelestial = worldState.celestial;  // 当前天象（对话期间不推进，推进前后一致）
            updatedGameTime = gameTime;
            currentGameTime = gameTime;
            currentSceneId = worldState.currentLocation || '';
            const calendar = await TimeEngine.getCalendar(save.gameId);

            if (worldState.currentLocation) {
              const scene = await Scene.findOne({ sceneId: worldState.currentLocation });
              if (scene) {
                updatedLocationName = scene.sceneName;
                updatedAtmosphere = TimeEngine.getHourAtmosphere(scene, gameTime.hour, calendar);
                currentSceneDescription = typeof scene.description === 'string' ? scene.description : '';
              }
            }

            Logger.info('[generateResponse] 对话期间时间不推进（P0-CB）:', TimeEngine.formatGameTime(gameTime, calendar));
          }
        } catch (e) {
          Logger.warn('[generateResponse] 读取当前时空失败:', e.message);
        }
      }
      
      // 调用AI API
      // #region debug-point B:ai-call-start
      __dbgReport('B', 'dialogueService.js:generateResponse', 'AI API 调用前', { gameId, saveId, promptLength: prompt.length });
      // #endregion
      // ★V-26/P4：串行耗时的**正文段**读数（判定段在 buildPrompt 内单独计时；本处只量正文模型调用）
      const bodyStartedAt = Date.now();
      const _mainUsageCtx = { characterId, saveId };
      const aiResponse = await this.callAIAPI(prompt, moduleSettings, moduleType, _mainUsageCtx);
      mainAnswerUsage = _mainUsageCtx.usage || null;
      bodyElapsedMs = Date.now() - bodyStartedAt;
      // #region debug-point B:ai-call-end
      __dbgReport('B', 'dialogueService.js:generateResponse', 'AI API 调用完成', { gameId, saveId, aiResponseLength: aiResponse.length });
      // #endregion
      // SPRINT-33-OBS: 导演输出全文落盘（实测对照材料）
      try {
        const fs = require('fs');
        const path = require('path');
        const logFile = path.join(__dirname, '../logs/director-responses.log');
        fs.appendFileSync(logFile,
          `\n[${new Date().toISOString()}] save=${saveId || ''} mode=${effectiveMode} promptLen=${prompt.length}\n` +
          `--- PROMPT 预览 ---\n${prompt.substring(0, 2000)}${prompt.length > 2000 ? '\n...(截断预览，全文见 scriptwriter-prompts.log)' : ''}\n` +
          `--- RESPONSE ---\n${aiResponse}\n` +
          `--- END ---\n`
        );
      } catch (logErr) { /* 落盘失败静默 */ }
      Logger.debug('AI API响应长度:', aiResponse.length);

      // ═══════════════════════════════════════════════════════════════════════════════
      // ★★F-42 批7 · C-lite 甲案（2026-11-27）：导演自由文本事实声明 Gate（先 observe 后 enforce）
      //
      // 令源：TD-20261127-DIRECTOR-CLAIMS §八（雷定：先走甲；先 observe 后 enforce；探针不能忘）
      //       DESIGN-20261126-OUTPUTPROVENANCE §七 C-lite / §八 OP-7。
      //
      // 位次（令 §8.3 逐字）：`callAIAPI` 之后、`parseResponse` 之前——即**在 VRC / save / 展示 / 封珠之前**。
      //   enforce 失败 ⇒ 抛受控错误 `DIRECTOR_CLAIMS_REJECTED`，本轮不进 VRC、不落珠、不展示（无 standard 旁路）。
      //
      // 作用域：只挂**剧本师（导演）路径**（`buildPromptResult.scriptwriterMode===true`）。
      //   standard legacy 旧行为零改动（令 §三「standard 旧行为暂不动」；也不得成为绕闸回退路径——
      //   enforce 不退回 standard、不用 standard/通用旁白携带原正文）。
      //
      // 来源面：`sourceText` = **导演实收 prompt**（evidence 逐字回指它；不新造 sourceIds/源牌）。
      // 解析面：parsedSegments 由同一 `this.parseResponse(cleanText, uniqueCharacterNames)` 得到（同一解析口，
      //   不新造第二套解析；ResponseParser 本身零改动）。
      //
      // 三态（`directorClaimGate.resolveMode()` 单源）：off=旧行为；observe=只打针、正文用剥离后 cleanText
      //   （块解析成功时）或原 raw（块失败时）；enforce=缺口即拒。NODE_ENV=test 缺省 off（既有测试零变化）。
      // 探针：`导演-声明`（单行、无正文）；失败静默，不阻塞主流程。
      // 原 `director-responses.log` 原文审计保留（遥测豁免，见上方 try）；声明块不落珠/不展示。
      // ═══════════════════════════════════════════════════════════════════════════════
      let directorResponseText = aiResponse;
      let noResponseApplied = false;
      let candidateTextReplaced = false;
      // TD-20261223-FIELD-RESPONSE-P0 · 场域照鉴：只在「scene+0 standard + 测试作者无应真值」时代候选。
      //   位次必须在 invite/stay/claims/parse 前：替换后的文本才是下游唯一正文来源。
      //   无 marker / 非法 marker 全部逐字旧行为；不猜场景、不新增 AI、不改全局解析或珠形。
      try {
        const { readAuthorNoResponse, buildNoResponseText } = require('./fieldResponsePresenter');
        const noResponse = readAuthorNoResponse(internalOptions);
        if (
          effectiveMode === 'scene'
          && presentCharacters.length === 0
          && buildPromptResult.effectivePath === 'standard'
          && noResponse
        ) {
          directorResponseText = buildNoResponseText({
            locationName: updatedLocationName,
            atmosphere: updatedAtmosphere
          });
          noResponseApplied = true;
          candidateTextReplaced = true;
          try {
            require('../utils/probeLogger').probe(
              '场域-无应',
              `档=${String(saveId || '').slice(-8)} 场景=${updatedLocationName || '未知'} 结果=代候选 候选长度=${String(aiResponse || '').length}`
            );
          } catch (_) { /* 探针永不阻塞主流程 */ }
        } else if (internalOptions && internalOptions.fieldResponse !== undefined) {
          try {
            require('../utils/probeLogger').probe(
              '场域-无应',
              `档=${String(saveId || '').slice(-8)} 场景=${updatedLocationName || '未知'} 结果=旧路 原因=invalid_marker`
            );
          } catch (_) { /* 探针永不阻塞主流程 */ }
        }
      } catch (fieldResponseErr) {
        // 能力入口异常同样回旧行为，不把不可判改判无应。
        Logger.warn('[generateResponse] 场域无应真值读取失败，回退既有正文:', fieldResponseErr.message);
      }
      // TD-20261224-FIELD-FRAME-P01 · 只消费测试作者的严格五键场域帧。
      // closed 无 reset 锁旧帧；合法 reset 只许重开，正文仍由 background/interactive 内容权决定。
      // 所有替换共用 candidateTextReplaced，invite/VRC/去向不得再读原候选。
      try {
        const hasFieldFrame = internalOptions != null
          && Object.prototype.hasOwnProperty.call(internalOptions, 'fieldFrame');
        if (hasFieldFrame && !candidateTextReplaced) {
          const {
            readAuthorFieldFrame,
            buildClosedFrameText,
            buildBackgroundText,
            resolveFieldFrameAction
          } = require('./fieldResponsePresenter');
          const frame = readAuthorFieldFrame(internalOptions);
          const action = resolveFieldFrameAction(frame);
          let probeResult = '旧路';
          let probeReason = 'invalid_frame';
          if (frame && action) {
            const contentAction = action === 'reopen'
              ? (frame.actorMode === 'background' ? 'background' : 'sourced_required')
              : action;
            if (contentAction === 'hold_closed') {
              directorResponseText = buildClosedFrameText({
                locationName: updatedLocationName,
                atmosphere: updatedAtmosphere
              });
              probeReason = 'closed_no_reset';
            } else if (contentAction === 'background') {
              directorResponseText = buildBackgroundText({
                locationName: updatedLocationName,
                description: currentSceneDescription
              });
              probeReason = action === 'reopen' ? `${frame.resetReason};内容=background` : 'open';
            } else if (contentAction === 'sourced_required') {
              const place = updatedLocationName || '此处';
              directorResponseText = `${place}尚无可承接此番交互的既定素材。话语停在此刻，未再添新的变化。`;
              probeReason = action === 'reopen'
                ? `${frame.resetReason};内容=sourced_required` : 'missing_author_source';
            }
            candidateTextReplaced = true;
            pendingDestination = null;
            probeResult = action;
          }
          try {
            require('../utils/probeLogger').probe(
              '场域-帧',
              `档=${String(saveId || '').slice(-8)} 场景=${updatedLocationName || '未知'}`
              + ` 状态=${frame ? frame.frameState : '未知'} 模式=${frame ? frame.actorMode : '未知'}`
              + ` 结果=${probeResult} 原因=${probeReason}`
            );
          } catch (_) { /* 探针永不阻塞主流程 */ }
        }
      } catch (fieldFrameErr) {
        // 帧读取/渲染入口异常回旧行为，不擅自判无应。
        Logger.warn('[generateResponse] 场域帧读取失败，回退既有正文:', fieldFrameErr.message);
      }
      // ═══════════════════════════════════════════════════════════════════════════
      // ★★V-14 乙案 件2（令 §二 件2）：**invite 机器块剥离先行**——顺序 = invite 剥离 → claims gate → parseResponse。
      //   为什么必须先行：`[[INVITE_BEGIN]]…[[INVITE_END]]` 若不先剥，声明审计会把机器块当叙事段/正文素材；
      //   剥离后 `directorResponseText` 才是 claims gate 的 `rawText` 与 `parseResponse` 的输入。
      //   fail-closed 四档（missing/parsed/bad/stripped）全在 `inviteMarker.extract` 内；本处只接线与打针。
      //   `DIALOGUE_INVITE=off` ⇒ 不剥不解析（directorResponseText 仍 = aiResponse，逐字旧行为）。
      // ═══════════════════════════════════════════════════════════════════════════
      let inviteIntent = null;
      try {
        const InviteMarker = require('./inviteMarker');
        if (InviteMarker.isEnabled()) {
          const inviteExtract = InviteMarker.extract(candidateTextReplaced ? directorResponseText : aiResponse);
          // ★★V-27 K-2（TD-20261214-V27-INVITEREG）：`邀请-一致` 暗坑针——"正文写了她邀你、
          //   `[[INVITE_BEGIN]]` 块却没出"要能被看见。**只检测不纠正**：不改正文/不改 inviteIntent/
          //   不建幕间；词表只在 `inviteJudgeService` 的探针词表里（不进 prompt/判定/正文）。
          //   位次：extract 之后、任何消费面之前；`DIALOGUE_INVITE=off` ⇒ 本块不进 ⇒ 无此针。
          this._reportHerInviteConsistency(inviteExtract);
          if (inviteExtract.blockStatus !== 'missing') {
            // 块存在（含坏块/半块）⇒ 只用**剥离后正文**（机器块绝不许漏进正文/segments/凝练素材）
            directorResponseText = inviteExtract.cleanText;
            if (inviteExtract.invite) inviteIntent = inviteExtract.invite;
            if (inviteExtract.blockStatus === 'bad' || inviteExtract.blockStatus === 'stripped') {
              try {
                require('../utils/probeLogger').probe('邀请-拒',
                  `档=${String(saveId || '').slice(-8)} 角色=- 因=parse 状=${inviteExtract.blockStatus}`);
              } catch (_) { /* 埋点静默 */ }
            }
          }
        }
      } catch (_) { /* 剥离异常不阻断主链：正文沿用 raw（= 旧行为），不写标记 */ }
      // ═══════════════════════════════════════════════════════════════════════════
      // ★★V-14 P3 W-3（令 `TD-20261213-V14-P3` §一 W-3 · D-b/D-c）：**邀请目的地反查**。
      //   位次 = 解析出 inviteIntent 之后、任何消费面（W-4 回包合成 / saveMemory→写口）之前。
      //   判据单源 = 既有 S2 `_resolveDestinationSceneId`（唯一命中才用；多命/域名/无命 ⇒ unresolved）。
      //   ★独立 try：反查的任何异常**不得吞掉已解析出的 invite**（吞了 = 退回"跟着走"，比不解析更糟）。
      //   开关 off ⇒ 解析就没跑（inviteIntent=null）⇒ 本段自然不执行（旧行为逐字）。
      // ═══════════════════════════════════════════════════════════════════════════
      if (inviteIntent) {
        try {
          inviteIntent = await this._resolveInviteDestination(inviteIntent, { gameId, saveId, currentSceneId });
        } catch (_) {
          // 兜底 fail-closed：反查不可用且有地名 ⇒ 按③"有地名未解析"（绝不退回②"跟着走"）
          if (inviteIntent.sceneId == null && inviteIntent.toSceneName) {
            inviteIntent.unresolved = true;
            inviteIntent.resolveReason = 'no-scene';
          }
        }
      }
      // ═══════════════════════════════════════════════════════════════════════════
      // ★★V-19 P2b-2 件 b3（令 §六 b3）+ **补正 #4（P3 F-4③：剥离接线无行为锚）**：
      //   **stay 机器块剥离**——与 invite **同址、紧接其后**。
      //   顺序 = invite 剥离 → stay 剥离 → claims gate → parseResponse ⇒ 两块都不许漏进
      //   正文 / segments / 凝练素材（fail-closed 四档全在 `stayMarker.extract` 内）。
      //   ★剥离步骤抽成**同步静态接缝** `_stripStayBlock`（下方方法）：锚可直接喂 aiResponse 看返回正文，
      //     不再只能靠源码文本钉（P3 CF-2b 撤剥离条件曾 9 锚全绿 = 接线无锚）。
      //   ★**消费判据（只认收束轮）不在此处判**：收束轮由既有 `isAtDialogueCeiling` 预读给出，
      //     它在下方 `currentDialogueMeta` 之后才算出 ⇒ 剥离先做、裁决（adopt）后做，见下方状态块。
      //   `DIALOGUE_STAY` kill(off/0/false) ⇒ 原样返回（不剥不解析，directorResponseText 逐字旧行为；缺省 on 即剥）。
      // ═══════════════════════════════════════════════════════════════════════════
      let stayExtractResult = null;
      try {
        const stayStripped = this._stripStayBlock(directorResponseText);
        stayExtractResult = stayStripped.extract;
        directorResponseText = stayStripped.text;
      } catch (_) { /* 剥离异常不阻断主链：正文沿用 raw（= 旧行为），不消费 */ }
      // ═══════════════════════════════════════════════════════════════════════════
      // ★★V-26 J3/J4/J5（TD-20261214-V26-P5J2 · 2026-12-14 定音）：**判定结果消费** ——
      //   判定已由 `buildPrompt` 在正文之前**独立调用**拿到（`buildPromptResult.inviteJudge`）；
      //   本处只把它翻成本链消费形状（`_resolveInviteDecision` 单接缝），**不再剥/消费机器块**。
      //   · J3：`[[INVITE_ANSWER_*]]` 块工具保留，但只做"正文模型幻觉吐块时防漏正文"的 fail-closed 剥离；
      //   · J4：判定失败 ⇒ `decision:null`（不建幕间 + 前台"她没接这个话头"）；
      //   · J5：硬闸失败 ⇒ 程序直判 decline + 三档模板台词（判定不参与；且判定根本没调）。
      //   ★P3 `邀约-一致`：正文倾向 vs 判定（轻量词表；**只检测不纠正**）。
      // ═══════════════════════════════════════════════════════════════════════════
      let inviteAnswer = null;
      try {
        const InviteAnswerMarker = require('./inviteAnswerMarker');
        const inviteJudgePrompt = (buildPromptResult && buildPromptResult.inviteJudge)
          ? buildPromptResult.inviteJudge : null;
        inviteJudge = (inviteJudgePrompt && inviteJudgePrompt.judge) ? inviteJudgePrompt.judge : null;
        inviteJudgeElapsedMs = Number((inviteJudgePrompt && inviteJudgePrompt.elapsedMs) || 0);
        if (InviteAnswerMarker.isEnabled() && manualSealRound) {
          // ★J3：残留判块 fail-closed 剥离（不消费；机器块绝不许漏进正文/segments/凝练素材）
          const stray = InviteAnswerMarker.extract(directorResponseText);
          if (stray.blockStatus !== 'missing') directorResponseText = stray.cleanText;
          if (inviteAsk) {
            inviteAnswer = this._resolveInviteDecision({
              judge: inviteJudge,
              gate: inviteJudgePrompt ? inviteJudgePrompt.gate : null
            }).answer;
          }
          // ★★P3（V-26b 探针修正）：正文与判定一致性（只检测不纠正；判定成功才谈得上"矛盾"）。
          //   V-26b：倾向三桶 accept|counter|decline|未知（counter 单列）；判词=接受 vs 非接受两桶
          //   （counter/decline 同属非接受，不互报矛盾）；正例/反例由 V26-5b 锚守。
          if (inviteAsk && inviteJudge && inviteJudge.ok === true) {
            try {
              const decided = String(inviteJudge.decision || '');
              const consistency = require('./inviteJudgeService')
                .evaluateConsistency({ decision: decided, text: directorResponseText });
              require('../utils/probeLogger').probe('邀约-一致',
                `判定=${decided} 正文倾向=${consistency.leaning} 结果=${consistency.verdict}`);
            } catch (_) { /* 埋点静默 */ }
          }
        }
      } catch (_) {
        // 双保险：组装异常 ⇒ 无判定（J4：不建幕间），正文不动（**绝不阻断封珠**）
        inviteAnswer = inviteAsk
          ? { decision: null, line: '', reason: 'parse_error', blockStatus: 'judge_failed', conflict: false }
          : null;
      }
      const DirectorClaimGate = require('./directorClaimGate');
      const claimMode = DirectorClaimGate.resolveMode();
      if (claimMode !== 'off' && buildPromptResult.scriptwriterMode === true) {
        let claimObserveResult = null;
        try {
          // ★B1（P3 返工）：接线级入口 `applyGate` 保证 enforce 下「缺口 + Gate 自身异常」一律
          //   抛 DIRECTOR_CLAIMS_REJECTED（fail-closed），绝不回退到原 aiResponse；observe 只返回 observeError。
          const claimApplied = DirectorClaimGate.applyGate({
            // ★V-14 乙案 件2：`rawText` 改用**已剥 invite 机器块**的正文（顺序 = invite 剥离 → claims gate）；
            //   DIALOGUE_INVITE=off / 无块 ⇒ directorResponseText === aiResponse，逐字旧行为。
            rawText: directorResponseText,
            sourceText: prompt,
            mode: claimMode,
            parseFn: (cleanText) => this.parseResponse(cleanText, uniqueCharacterNames)
          });
          claimObserveResult = claimApplied.result;
          const claimStats = claimObserveResult ? claimObserveResult.stats : {};
          if (claimApplied.observeError) {
            Logger.warn('[generateResponse] 导演声明 Gate 异常（observe·非阻塞）:', claimApplied.observeError.message);
          }
          try {
            require('../utils/probeLogger').probe('导演-声明',
              `rule=${claimMode}` +
              ` 段=${claimStats.segmentCount || 0}` +
              ` 已声明=${claimStats.declaredSegments || 0}` +
              ` 未声明=${claimStats.undeclaredSegments || 0}` +
              ` 高风险=${claimStats.highRiskUnsupported || 0}/${claimStats.highRiskFindings || 0}` +
              ` block=${claimStats.blockStatus || '-'}` +
              ` 结果=${claimApplied.observeError ? 'observe_error' : (claimObserveResult && claimObserveResult.ok ? 'pass' : 'gap')}` +
              ` 原因=${claimObserveResult ? claimObserveResult.codes.join('+') : '-'}`);
          } catch (_) { /* 探针失败静默 */ }
          // ★observe：只打针；缺块用 raw，块存在（含坏块/半块）只用剥离后正文（B4：机器块不许漏进展示/珠）。
          //   textToParse 可能为 ''（半块无法可靠剥离时 fail-closed 到空正文）⇒ 用 !==null 判，不得回落 raw。
          if (claimApplied.textToParse !== null) directorResponseText = claimApplied.textToParse;
        } catch (claimGateErr) {
          // enforce：缺口/Gate 异常都从 applyGate 以受控错误抛出——打针后**继续向上抛**（VRC/save/展示之前）。
          if (claimGateErr && claimGateErr.code === 'DIRECTOR_CLAIMS_REJECTED') {
            try {
              require('../utils/probeLogger').probe('导演-声明',
                `rule=${claimMode} 段=- 已声明=- 未声明=- 高风险=- block=-` +
                ` 结果=reject 原因=${(claimGateErr.directorClaimCodes || []).join('+') || 'gate_error'}`);
            } catch (_) { /* 探针失败静默 */ }
            Logger.warn('[generateResponse] 导演事实声明拒收（C-lite enforce）:', claimGateErr.directorClaimCodes);
            throw claimGateErr;
          }
          // 兜底（理论上不可达）：enforce 下任何非受控异常也不得继续用原 aiResponse —— fail-closed。
          if (claimMode === 'enforce') {
            const failClosed = new Error('导演事实声明校验异常，本轮已拒收');
            failClosed.code = DirectorClaimGate.REJECT_CODE;
            failClosed.directorClaimCodes = ['gate_error'];
            throw failClosed;
          }
          // observe：只观察，不因闸自身异常打断旧主链。
          Logger.warn('[generateResponse] 导演声明 Gate 异常（observe·非阻塞）:', claimGateErr.message);
        }
      }

      // 解析响应（传入动态角色白名单）——使用 Gate 产出的正文（off/observe 块失败时即原 raw）
      const parsedResponse = this.parseResponse(directorResponseText, uniqueCharacterNames);
      Logger.info('成功解析响应，段落数:', parsedResponse.length);

      // ★★P2-E（K-4）：**清口已从"AI 解析成功后"移到"对话珠/记忆落库成功之后"**——
      //   见下方后台保存 `Promise.allSettled(...).then(...)` 里的 `_clearConsumedPendingUtterance`。
      //   理由：parse 成功 ≠ 落库成功；旧实现 AI 成功但写珠失败也会清（丢话）。
      //   旧档无 handoff/pending ⇒ 不清（没有消费过就别动它）。

      // MULTI-DIALOGUE-P1: 预计算 speaker -> character 映射，用于 VRC 焦点、记忆珠子和返回数据
      const characterByName = new Map();
      for (const c of presentCharacters) {
        const key = c.characterName || c.name;
        if (key) characterByName.set(key, c);
      }
      for (const c of gameCharacters) {
        if (c.name && !characterByName.has(c.name)) characterByName.set(c.name, c);
      }
      const characterById = new Map();
      for (const c of [...presentCharacters, ...gameCharacters]) {
        const id = c._id?.toString?.() || c.id;
        if (id) characterById.set(id, c);
      }
      const presentCharacterIds = presentCharacters
        .map(c => c._id?.toString?.() || c.id)
        .filter(Boolean);
      // 实际发言角色（去重，按出现顺序）
      const speakerIds = [];
      const speakerIdSet = new Set();
      for (const part of parsedResponse) {
        if (!part.type || part.type === '旁白') continue;
        const speakerChar = characterByName.get(part.type);
        const sid = speakerChar?._id?.toString?.() || speakerChar?.id;
        if (sid && !speakerIdSet.has(sid)) {
          speakerIdSet.add(sid);
          speakerIds.push(sid);
        }
      }
      const speakers = speakerIds.map(id => {
        const c = characterById.get(id);
        return { characterId: id, name: c?.characterName || c?.name || '' };
      });
      const speakerCharacters = speakerIds.map(id => characterById.get(id)).filter(Boolean);

      // 【去数值化 · 核心哲学】DC-01
      // 聚合命令始终为空值。关系变化不再通过 [FAVOR]/[TRUST] 数值表达，
      // 而是由 Chronicle V2 的叙事化记录 + 缘相标签承载。
      // 此聚合块保留仅用于保持 API 返回格式兼容。
      const aggregatedCommands = {
        favorDelta: 0,
        trustDelta: 0,
        newMood: null
      };
      
      Logger.debug('聚合的控制命令（去数值化后始终为空）:', aggregatedCommands);

      const aiText = parsedResponse.map(p => p.content).join(' ');

      // Phase 5: ExperienceMemoryBridge 已废弃，经历检测不再执行
      // 所有经历数据由 ChronicleV2 统一管理

      // 获取角色当前真实状态（用于经历系统判定）
      const characterState = character ? {
        currentAffinity: character.favor || character.relationship?.favor || 50,
        currentTrust: character.trust || character.relationship?.trust || 50,
        currentMood: character.mood || character.relationship?.mood || 'normal'
      } : { currentAffinity: 50, currentTrust: 50, currentMood: 'normal' };

      // P1-CB：在后台保存前快速查询当前对话辰珠状态，用于返回准确的 dialogueMeta。
      // 实际写入仍由后台 saveMemory 异步完成，避免阻塞主响应。
      let currentDialogueMeta = null;
      // ★P2B：本轮共享珠句柄（sealing 锁的 beadEntryId/startedAtChen 来源；不新造判据）
      let currentSealBead = null;
      try {
        const { sharedBead: existingShared } = await DialogueBeadService.findOpenDialogueBeads(gameId, saveId);
        // TD-20260915-MOVEMENT-PHASE 案C：对话珠相位引用 constants/beadExpansion 基座
        if (existingShared) {
          currentSealBead = existingShared;
          // ★R-2 单口径：roundCount 与 sealed 都由 isAtDialogueCeiling 给出（禁止在此另算 +1/≥）。
          const ceiling = DialogueBeadService.isAtDialogueCeiling(
            existingShared.vrc?.dialogue_meta?.roundCount, existingShared.vrc?.dialogue_meta?.maxRounds
          );
          currentDialogueMeta = {
            phase: ceiling.sealed ? DIALOGUE_PHASE.CLOSED : DIALOGUE_PHASE.APPEND,
            roundCount: ceiling.roundIndex,
            maxRounds: ceiling.maxRounds
          };
        } else {
          currentDialogueMeta = { phase: DIALOGUE_PHASE.OPEN, roundCount: 0, maxRounds: 9 };
        }
      } catch (metaErr) {
        Logger.warn('[generateResponse] 读取对话辰珠状态失败:', metaErr.message);
        currentDialogueMeta = { phase: DIALOGUE_PHASE.OPEN, roundCount: 0, maxRounds: 9 };
      }

      // ★★DIALOGSEAL-V13 · 丙案（真因见 INV-20261212-SEALORDER §三）：封顶轮 = 本轮回包前必须
      //   等「写珠→appendRound→closeDialogue→timeEngine.advance 落库」这条链落地，否则回包早于
      //   新辰提交，前端 `_afterSeal` 对表必然读到旧辰（甲案失效的真因）。
      //   判据**不新造**：直接复用上面 :2597 预读 `DialogueBeadService.isAtDialogueCeiling(...)`
      //   的 `sealed`（现落在 `currentDialogueMeta.phase === DIALOGUE_PHASE.CLOSED`），与
      //   `appendRound` 真触发同源（判例㉑ 单口径）。
      const sealRound = currentDialogueMeta?.phase === DIALOGUE_PHASE.CLOSED;
      let sealSettle = null;
      // ★★MANUALCLOSE（C-2）：手动收束轮**强制**按收束轮裁决（N<9 时机器判据不会封顶）。
      //   ★既有 `sealRound` 那一行**一字不动**（自动封顶链零变化）；本处只给 `_adoptStayBlock` 一个抬真后的派生值。
      const staySealRound = sealRound || manualSealRound;

      // ═══════════════════════════════════════════════════════════════════════════
      // ★★V-19 P2b-2 件 b3/b5（令 §六 b3 · §七 锚 2）+ **补正 #3（P3 F-2：探针去重）**
      //   + **补正 #2（lead 令 b5 改：早块独立针 `去留-早块`）**：
      //   **只认收束轮**的裁决；块状态**透传到段 2.7**。探针分两个**不同事实**：
      //     · `去留-判定`（去留判定本身）⇒ **只**由段 2.7 打（本处不打）；
      //     · `去留-早块`（早块被判早 + 剥离丢弃）⇒ 由解析处 `_adoptStayBlock` 打（见上，紧随 `_stripStayBlock`）。
      //
      //   位次：`sealRound` 与 `currentDialogueMeta`（轮 N/9）都在这里才齐 ⇒ 剥离在上（invite 同址）、
      //   裁决在此（收束轮判据 = 既有 `isAtDialogueCeiling` 预读，**不新造**）。
      //
      //   三档（判据单源 = `stayMarker.adopt`，本处不重写）：
      //     · 坏块/半块（blockStatus=bad|stripped）⇒ 当"没有决断"（fail-closed 不猜）⇒ status=`bad|stripped`
      //     · 早块（parsed 但本轮**不是**收束轮）⇒ **剥离后丢弃**（不挂住不消费，绝不跨息误用）⇒ status=`early`
      //       （★补正 #2：这一档现在有**自己的针** `去留-早块`；不再"零读数"）
      //     · 收束轮成块 ⇒ 透传 `stayIntent` ⇒ status=`parsed`
      //   ★为什么 `去留-判定` 单点在段 2.7：同一轮同角色两行且 `块=` 自相矛盾（段 2.7 会把"块被判坏"报成"无块"）
      //     = 判例㉑ 轻违 + 探针失真（P3 F-2）。
      //   ★`DIALOGUE_STAY=off` ⇒ 整块不执行 ⇒ status=null、0 针、0 消费（旧路径逐字）。
      // ═══════════════════════════════════════════════════════════════════════════
      let stayIntent = null;
      let stayCharacterId = null;
      let stayBlockStatus = null;
      try {
        const StayMarker = require('./stayMarker');
        if (StayMarker.isEnabled() && staySealRound === true) {
          // V-28b：收束轮只消费独立判定。正文即使幻觉吐出合法 STAY 块，也只剥离、绝不据此兑现。
          const composedStay = (buildPromptResult && buildPromptResult.stayJudge) || null;
          stayJudge = (composedStay && composedStay.judge) || null;
          stayJudgeElapsedMs = Number((composedStay && composedStay.elapsedMs) || 0);
          if (stayJudge && stayJudge.ok === true && composedStay && composedStay.stayIntent) {
            stayIntent = Object.assign({}, composedStay.stayIntent, { source: '独立' });
            stayCharacterId = characterId ? String(characterId) : null;
            stayBlockStatus = 'parsed';
          } else {
            stayIntent = null;
            stayCharacterId = null;
            stayBlockStatus = 'missing';
          }
        } else {
          // 非收束轮保留早块暂存工具；收束轮不再从暂存或正文块取决断。
          const stayAdopted = this._adoptStayBlock(stayExtractResult, {
            isSealRound: staySealRound === true,
            characterId,
            saveId,
            beadEntryId: currentSealBead?.entryId || null,
            roundIndex: currentDialogueMeta?.roundCount ?? null,
            maxRounds: currentDialogueMeta?.maxRounds ?? null
          });
          stayIntent = stayAdopted.stayIntent;
          stayCharacterId = stayAdopted.stayCharacterId;
          stayBlockStatus = stayAdopted.stayBlockStatus;
        }
      } catch (_) { /* 裁决异常不阻断主链：不消费（= 兜底），status 保持 null ⇒ 段 2.7 报 块=无 */ }

      // V-28b J-6：只检测、不纠正；未知倾向不报矛盾。失败/无独立判定时无此针。
      if (staySealRound === true && stayIntent && stayIntent.source === '独立') {
        try {
          const decided = stayIntent.stay === true;
          const consistency = require('./stayJudgeService')
            .evaluateConsistency({ stay: decided, text: directorResponseText });
          require('../utils/probeLogger').probe('去留-一致',
            `判定=${decided ? '留' : '走'} 正文倾向=${consistency.leaning} 结果=${consistency.verdict}`);
        } catch (_) { /* 埋点静默 */ }
      }

      // ═══════════════════════════════════════════════════════════════════════════
      // ★★V-19 P2B2-FIX **S-4**：`stay:false` 的去向 = **AI 只给地名、程序反查 id**
      //   病（令 §一 S-4 / INV §一 H-2）：契约原要 `toSceneId`，而 prompt 里没有一个 sceneId
      //     ⇒「走-有去向」事实上填不出（AI 硬编 id 会污染位置）。
      //   药：本处调**既有唯一翻译口** `_resolveDestinationSceneId` 反查；唯一命中才填
      //     `resolvedSceneId`/`toSceneId`；未中 ⇒ 两个都 null（段 2.7 ⇒ 走-听日程 + `去留-兑现` 针）。
      //   ★**禁止 AI 直接写 sceneId**：`_resolveStayDestination` 先把 AI 的 `toSceneId` 清零
      //     （与 V-14 P3 invite D-b 同法）；本段独立 try，异常不影响主链（fail-closed 到"无去向"）。
      // ═══════════════════════════════════════════════════════════════════════════
      if (stayIntent && stayIntent.source !== '独立') {
        try {
          await this._resolveStayDestination(stayIntent, { gameId, currentSceneId });
        } catch (_) {
          stayIntent.resolvedSceneId = null;
          stayIntent.toSceneId = null;
        }
      }

      // 异步保存对话和记忆（不阻塞返回）
      // ⚠️ 历史遗留：saveMemory 原接收 characterState 但内部错误地使用了未定义的 character 变量，
      // 导致整个 ChronicleV2 珠子写入流程抛出 ReferenceError 被静默吞掉。现已修正为传入 character 对象。
      // STB-01 FIX: 连接池压力检测——若 MongoDB 未就绪或连接池接近满载，跳过后台保存（前台响应已返回，后台保存非关键）
      const mongoose = require('mongoose');
      const pool = mongoose.connection?.db?.s?.pool;
      const poolStats = pool ? { available: pool.available, current: pool.currentSize, pending: pool.pending } : null;
      const skipBackgroundSave = mongoose.connection.readyState !== 1 || (poolStats && poolStats.current >= 45);

      // Phase 5: 交叉点记录已废弃。对话珠子由 ChronicleV2 统一记录（见下方 chronicleService.record()）
      // 无需额外的 V1.5 recordCrossPoint 调用

      // 解析提示词结构（供调试面板使用）
      const promptSections = this.parsePromptSections(prompt);

      // === VRC层注入 ===
      // FIX(方案A-P0): 调整时序——VRC 先生成，saveMemory 后传入，确保 vrc 数据能写入珠子
      let vrc = null;
      try {
        const VRCLayer = require('./vrcLayer');
        vrc = VRCLayer.generate({
          celestial: vrcData.celestial,
          momentHexagram: vrcData.momentHexagram,
          observationField: vrcData.observationField,
          sceneYaoProfile: vrcData.sceneYaoProfile,
          npcYaoProfile: vrcData.npcYaoProfile,
          worldContext: vrcData.worldContext,
          sceneContext: vrcData.sceneContext,
          parsedResponse,
          aggregatedCommands,
          aiRawText: candidateTextReplaced ? directorResponseText : aiResponse,
          userMessage: message, // P1-F06: 传入用户输入，辅助 VRC 情绪推导
          character,
          allCharacters: presentCharacters,
          currentScene: vrcData.currentScene,
          locationName: vrcData.locationName,
          atmosphere: vrcData.atmosphere,
          speakers  // P1: 让 VRC 知道本轮实际发言者，用于多焦点
        });
        Logger.info('[VRC] 生成成功:', JSON.stringify(vrc).substring(0, 200));
      } catch (vrcError) {
        Logger.warn('[VRC] 生成失败（非阻塞）:', vrcError.message);
        vrc = null;
      }
      // #region debug-point B:vrc-done
      __dbgReport('B', 'dialogueService.js:generateResponse', 'VRC 生成完成', { gameId, saveId, vrcPresent: !!vrc, skipBackgroundSave });
      // #endregion
      
      if (manualSealRound) {
        // ★★MANUALCLOSE · **C-2 不落珠**（硬约束）：手动收束轮只产内存正文/决断，**零写库**——
        //   · 不调 `saveMemory`（⇒ 不会 `appendRound`、不改 `roundCount`、不封珠、不推辰）；
        //   · 不调 `saveDialogue`、不触发独白链；
        //   · 8s 超时/晚到的结果因此天然无写副作用（W-10 零写库）。
        //   ⇒ 整段后台保存代码**一行不改**，只在本分支前短路（自动封顶链缺省 false ⇒ 逐字旧行为）。
        Logger.info('[MANUALCLOSE] 手动收束轮：不落珠（C-2）⇒ 跳过后台写珠/封珠链');
      } else if (skipBackgroundSave) {
        Logger.warn('[STB-01] 连接池压力高，跳过后台保存:', poolStats || { readyState: mongoose.connection.readyState });
      } else {
        // FIX(方案A-P0): saveMemory 传入 vrc，确保 VRC 结果持久化到 ChronicleV2
        // MULTI-DIALOGUE-P1: 同时传入发言者/在场者列表，用于群像锚定
        // TRACK-2026-0722-WATCH: 后台保存真正异步执行，不阻塞主响应返回，
        // 避免 saveMemory/saveDialogue 耗时过长导致前端请求“卡住”。
        // #region debug-point A:bg-save-start
        __dbgReport('A', 'dialogueService.js:generateResponse', '后台保存启动', { gameId, saveId, clientMessageId, hasGameId: !!gameId });
        // #endregion
        // === 千目凝珠 Phase 3（TD-P3P2 工序 P2-3，2026-08-10 雷定音）：独白竞态结构性根治（时序反转）===
        // 现状：sense 与 saveMemory 并行 → latestBead（对话角色珠）可能未落库 → 空窗 → 300ms×2 重试仍漏。
        // 改后：sense 挂 saveMemory 完成后触发（saveMemoryPromise.then）→ 共享珠/角色珠必已落库 → latestBead 必在。
        // saveMemory 仍是异步不阻塞主响应（时序反转仅调整后台任务内部依赖，非串行化 AI 主链路）。
        // 300ms×2 重试 + 卦象兜底保留为兜底（不删，防极端偶发）。
        // SPRINT-36-AITHOUGHT（TD-QMZ-003 P0，2026-08-10 雷定音）：thoughts → 写珠点透传——
        // CharacterAgent 思考层已产出每息角色内心（present/draft/intention，第一人称），导演 Prompt
        // 消费后，后台写珠点（dialogueBeadService）取同一份内心落库 ai_thought（角色感知归属角色，
        // 导演仍零写权）。thoughts 缺失的角色不进入 map → 写珠点 fallback role_stub。
        // OBS-20260811 P1（雷定音：立即热修）：标准路径 characterLayers 位于 buildPromptResult.auditFacts 下
        // （TD-DUALPATH P1-方案A 渲染门放宽引入，顶层未透出）→ 原收集读顶层恒为空 →
        // 单人模式角色珠 perceptions 全 fallback role_stub（林婉实测「林婉本轮回应」×4，
        // 而 thought-prompts.log 显示思考层实际成功产出）。补 auditFacts 兼容路径。
        const thoughtsByCharId = {};
        const perceptionLayers = buildPromptResult?.characterPerceptions
          || buildPromptResult?.characterLayers
          || buildPromptResult?.auditFacts?.characterLayers
          || [];
        for (const p of perceptionLayers) {
          const pid = String(p.characterId || '');
          if (pid && p.perception?.thoughts) thoughtsByCharId[pid] = p.perception.thoughts;
        }
        // QMZ-20260811-004 闭环（作用域修正，2026-08-11）：P2 提取提前到后台写珠之前——
        // 9 息封顶自动封珠在 saveMemory 后台路径内触发（appendRound 内部 closeDialogue），
        // 必须在此取得 pendingDestination/monologues 并透传；原 P2-CB 在写珠之后才提取
        // （generateResponse 旧 1288 行），saveMemory 内引用即 ReferenceError
        // （2026-08-11 实测：单人对话轮 2-5 共 4 轮「对话辰珠写入失败: pendingDestination is not defined」）。
        // P2-CB 语义保留：提取值同时经响应返回前端，封珠时前端回传 closeDialogue。
        // 注：pendingDestination/monologues 变量声明在 try 层（见方法体顶部），
        //     此处仅赋值——若在 else 块内声明，try 层 return 引用即 ReferenceError。
        try {
          if (!candidateTextReplaced) {
            pendingDestination = await this.resolvePendingDestination({
              aiText,
              characterId,
              gameId,
              saveId,
              gameTime: currentGameTime,
              currentSceneId
            });
          }
          // 独白摘要优先取思考层 thoughts.present（原关键词模式对括号旁白式内心恒空，
          // QMZ-20260811-004 提取层修复），无 thoughts 时回退 extractMonologues 正则。
          const thoughtMap = {};
          for (const p of perceptionLayers) {
            const pid = String(p.characterId || '');
            if (pid && p.perception?.thoughts?.present) thoughtMap[pid] = p.perception.thoughts;
          }
          monologues = this.extractMonologues(aiText, presentCharacters, thoughtMap);
        } catch (p2Err) {
          Logger.warn('[generateResponse] P2 意向/独白提取失败（非阻塞）:', p2Err.message);
        }
        // ★★V-14 乙案 件7（令 §二 件7 / §附二 · 雷 2026-12-13 01:0x 裁「接」）：**回应面 pendingDestination 合成**。
        //   病：前端"弹同行"读的是**回包**的 `pendingDestination`（`public/js/main-window/dialogue-service.js:638`
        //   → `:1474` → `:1528-1534`），**不读库**；只写库不写回包 ⇒ invite 真机弹不出同行（P4 第 3 步不成立）。
        //   药：invite 有效意向 ⇒ 回包与库**同源**（形状同既有去向 `:3799-3805`；`source:'ai'` 沿旧值）。
        //   ★**无 invite ⇒ 一行不动**（`pendingDestination` 保持 P2 提取的旧值，逐字不变）。
        //   ★★V-14 P3 W-4（令 `TD-20261213-V14-P3` §一 W-4）：**③ 有地名未解析 ⇒ 不合成**。
        //     病：`invite.unresolved`（W-3 反查未中）若照旧合成成 `{sceneId:null}`，前端会把它当
        //       ②"跟着走"弹窗（把"她说了地方但我认不出"伪装成"她说随便"）——`121:253` 禁止一律静默。
        //     药：unresolved ⇒ **不赋值**（`pendingDestination` 保持 P2 旧值）+ 针 `邀请-未解析`；不猜、不拿日程顶替。
        //     `sceneId` 用 `invite.sceneId`（已含 W-3 反查结果）⇒ 修地基 §四 4.3b「翻好了又被抹成 null」。
        if (candidateTextReplaced) {
          pendingDestination = null;
        } else if (inviteIntent && inviteIntent.unresolved === true) {
          try {
            require('../utils/probeLogger').probe('邀请-未解析',
              `档=${String(saveId || '').slice(-8)} 珠=- 地名=${inviteIntent.toSceneName || '-'}`
              + ` 因=${inviteIntent.resolveReason || 'no-scene'}`);
          } catch (_) { /* 埋点静默 */ }
        } else if (inviteIntent) {
          pendingDestination = {
            characterId: String(inviteIntent.characterId),
            sceneId: inviteIntent.sceneId == null ? null : String(inviteIntent.sceneId),
            summary: inviteIntent.reason || '',
            source: 'ai'
          };
        }
        // ★★DIALOGSEAL-P2B · ②（令 §一-6）：**九息封顶轮 = 封珠链开始前置锁**。
        //   病：封珠链（saveMemory → appendRound → closeDialogue → timeEngine.advance）最坏 +8s，
        //   期间玩家再开对话/再点封珠/移动场景 = 同档两链并发写（系统熵增）。
        //   · 判据不新造：只在本轮 `sealRound === true`（= 既有 isAtDialogueCeiling 预读）时置锁；
        //   · 位次：saveMemory **调用之前**（封珠链开始前）；清锁挂 promise 落地/异常（= finally 语义）；
        //   · 失败静默：锁是体验闸不是主链，beginSeal/endSeal 内部已 catch，绝不阻断封珠。
        const sealsThisRound = !!(gameId && sealRound && saveId);
        if (sealsThisRound) {
          try {
            await SealLock.beginSeal({
              saveId,
              beadEntryId: currentSealBead?.entryId || null,
              // 辰源唯一 = PendingState.chenOf（→ characterPositionAuthority.chenIndex），不另算
              startedAtChen: require('./pendingState').chenOf(currentSealBead?.spacetime || null)
            });
          } catch (_) { /* beginSeal 内部已静默；锁失败绝不阻断封珠 */ }
        }
        // ★★MEMORY-SEG P2（Q-7 · §8.5 · P3 R-2a 修正）：本轮「她记得的事」**实际渲染入选**的 entryId
        //   （只 id，≤12；来自 `buildPrompt` 的 `memoryAnchorsForWrite` = 按真实渲染计划收的 keptIds）。
        //   ★单一接缝 `_memoryAnchorIdsOf`：**撤掉本行 = 撤透传**（P3 的 CF-glue 必须红——见 Q-7 e2e 锚的源码钉）。
        //   缺省空数组 ⇒ saveMemory/open/append 全链**不写键**（旧形状逐字不变）。
        const memoryAnchorIds = this._memoryAnchorIdsOf(buildPromptResult);
        // ★TD-20261226-GA1-OBSERVE：落珠来源细分标单源计算（scriptwriter / standard_single / standard_scene）
        const dialogueChainForWrite = DialogueService.resolveDialogueChain({
          effectivePath: buildPromptResult.effectivePath || (buildPromptResult.scriptwriterMode === true ? 'scriptwriter' : 'standard'),
          scriptwriterMode: buildPromptResult.scriptwriterMode === true,
          effectiveMode: buildPromptResult.effectiveMode || effectiveMode
        });
        const saveMemoryPromise = gameId
          ? this.saveMemory(gameId, message, parsedResponse, userId, characterId, aiText, character, saveId, settings, npcYaoProfile, cachedCelestial, vrcData?.observationField, vrc, presentCharacterIds, speakerIds, speakerCharacters, presentCharacters, thoughtsByCharId, pendingDestination, monologues, buildPromptResult.scriptwriterMode === true ? 'scriptwriter' : 'standard', inviteIntent, stayIntent, stayCharacterId, stayBlockStatus, memoryAnchorIds, dialogueChainForWrite)
          : Promise.resolve();
        if (sealsThisRound) {
          const endSealOnce = () => {
            try {
              Promise.resolve(SealLock.endSeal({ saveId })).catch(() => { /* TTL 60s 兜底 */ });
            } catch (_) { /* 静默 */ }
          };
          // 等价 finally：正常落地与异常**都要清锁**（令：异常也要清）
          saveMemoryPromise.then(endSealOnce, endSealOnce);
        }
        // L-10（2026-12-25 雷批 live 独白纳入 taint）：同步捕获本段独白的「生成触发时刻」——
        //   在回应已产出后、saveMemory（可能内部触发自动封顶 closeDialogue）完成前取值，
        //   保证本场 lastSenseTriggeredAt ≤ 封珠时刻 < 下一场首息触发时刻，不受异步落库延迟影响。
        const senseTriggeredAtMs = Date.now();
        const subjectiveSensingPromise = (gameId && saveId && presentCharacters?.length)
          ? saveMemoryPromise.then(() => Promise.all(
              presentCharacters.map(char => {
                const SubjectiveSensingService = require('./SubjectiveSensingService');
                const currentPerception = perceptionLayers.find(p => String(p.characterId || '') === String(char._id))?.perception || null;
                return SubjectiveSensingService.sense({
                  gameId, saveId,
                  characterId: String(char._id),
                  character: char,
                  sceneContext: {
                    currentScene: vrcData?.currentScene || '',
                    locationName: vrcData?.locationName || '',
                    atmosphere: vrcData?.atmosphere || '',
                    // 98-雨谜 刀A（2026-08-30）：sceneLayer weather/celestial 透传进独白 sceneContext 契约
                    //（{locationName,atmosphere,currentScene} 扩形，旧调用点零破——值空不硬造降级）
                    weather: vrcData?.weather || '',
                    celestial: vrcData?.celestialComposite || null
                  },
                  playerMessage: message,
                  aiResponse: aiText,
                  userId,
                  // 2026-12-31 B 小修（TD-20261231-MONOLOGUE-ATTR）：补传玩家卡，让 12-25 已定的
                  // 【对话气血】玩家段真名标签生效（原只读入参 userCharacter，此处漏传致回退「玩家」，
                  // 与底部【玩家】真名锚双轨）。仅接线，不裁剪/收敛【对话气血】段数与正文。
                  userCharacter,
                  aiSettings: settings,
                  // TD-YAOENGINE-CONTEXT-AGG（Q6）：独白气血上限复用 contextRounds
                  contextRounds,
                  // CURRENTTRIP：同一 perception 的投影与来源时序引用下传；独白不得另查第二套。
                  currentTrip: currentPerception?.currentTrip || null,
                  sourceTimeRefByEntryId: this._sourceTimeRefMapOf(currentPerception),
                  senseTriggeredAt: senseTriggeredAtMs
                }).catch(err => {
                  Logger.warn(`[SubjectiveSensing] ${char.name || char._id} 独白生成失败:`, err.message);
                  // 2026-07-30 WATCH-014：失败原因落盘（12 次独白调用仅 4 珠，原因曾因 stdout 丢失无从查起）
                  require('../utils/aiCallErrorLog').logAiCallError({
                    source: 'SubjectiveSensing.sense',
                    character: char.name || String(char._id),
                    saveId, gameId, error: err
                  });
                  return null;
                });
              })
            ))
          : Promise.resolve();
        Promise.allSettled([
          this.saveDialogue(message, parsedResponse, characterId, speakerIds, saveId, gameId, userId, updatedGameTime, clientMessageId, { sceneId: vrcData?.currentScene || null }),
          saveMemoryPromise,
          subjectiveSensingPromise,
          // 【去数值化 · 核心哲学】DC-01
          // updateCharacterStatsWithCommands 已废弃。关系变化不再通过数值命令更新角色状态，
          // 而是由 Chronicle V2 叙事化记录 + 缘相标签承载。此调用已注释，保留以标记变更点。
          // characterId ? this.updateCharacterStatsWithCommands(characterId, saveId, aggregatedCommands, { userMessage: message, aiText }) : Promise.resolve()
        ]).then(async bgResults => {
          const bgNames = ['saveDialogue', 'saveMemory', 'subjectiveSensing'];
          const results = bgResults.map((r, idx) => ({ name: bgNames[idx], status: r.status, reason: r.reason?.message }));
          // #region debug-point A:bg-save-end
          __dbgReport('A', 'dialogueService.js:generateResponse', '后台保存完成', { gameId, saveId, clientMessageId, results });
          // #endregion
          for (const [idx, result] of bgResults.entries()) {
            if (result.status === 'rejected') {
              Logger.error(`[generateResponse] 后台任务 [${bgNames[idx]}] 失败:`, result.reason?.message || result.reason);
            }
          }
          // ★★P2-E（K-4）：**清口 = 落库成功之后**（saveDialogue 与 saveMemory 均 fulfilled 才清；
          //   任一失败 ⇒ 不清，下一轮继续可消费——"AI 成功但写珠失败"不再丢话）。
          //   清条件 = `journeyHandoff.pendingUtterance.sourceBeadId`（单一来源；按 sourceBeadId 条件清，
          //   不会误清下一程新便签）。旧档无 handoff/pending ⇒ 不清。
          await this._clearConsumedPendingUtterance({
            saveId,
            journeyHandoff: buildPromptResult?.journeyHandoff || null,
            bgResults,
            skipBackgroundSave: false,
            clientMessageId
          });
        }).catch(err => {
          // #region debug-point A:bg-save-error
          __dbgReport('A', 'dialogueService.js:generateResponse', '后台保存调度异常', { gameId, saveId, error: err.message });
          // #endregion
          Logger.error('[generateResponse] 后台保存调度失败:', err.message);
        });

        // ★★DIALOGSEAL-V13 · 丙案：**只有封顶轮**把 saveMemory（写珠→appendRound→closeDialogue→
        //   timeEngine.advance 落库）拉到响应之前 ⇒ 回包即事实，前端对表/刷新读到的是新辰。
        //   · 普通轮：`_settleSealRound` 立即返回、**不** await saveMemoryPromise ⇒ fire-and-forget
        //     延迟特性与丙案前逐字不变（`Promise.allSettled` 仍是后台）。
        //   · ★不许把上面 `Promise.allSettled` 改成 `Promise.all`：那会连带等
        //     `subjectiveSensingPromise`（每在场角色一次 AI 独白）⇒ 延迟爆炸。本处只等**封珠链本身**；
        //     辰凝 `_scheduleChenCondense` 在 closeDialogue 内显式不 await（:1883），不拖进响应。
        sealSettle = await this._settleSealRound({
          sealRound,
          saveMemoryPromise,
          roundIndex: currentDialogueMeta?.roundCount ?? null
        });
      }

      // ═══════════════════════════════════════════════════════════════════════
      // ★★TD-20261213-V20-ONESHOT · W-3（**回包成功后**标记一次性消费 · 唯一写口）
      //   判据 = 本轮装配**确实注入过**开场既定事实（`buildPromptResult.openingFactsInjected`，
      //   值源 = `DialogueContextBuilder.build()` 的 additive 字段；不在本处重算、不读库）。
      //   ★位次：AI 成功回包之后（本处已在 `callAIAPI`/`parseResponse` 成功之后、成功 `return` 之前）
      //     ⇒ ① 装配期（`build`/`_buildSaveContext`）**零写库**；② AI 失败走 catch ⇒ 不标记
      //     （不会出现"AI 没回、标记却已落 ⇒ 该档永远拿不到开场事实"）。
      //   ★开关：`isOneshotEnabled()` 单源 —— `OPENING_FACT_ONESHOT_KILL=1` ⇒ 不标记（旧行为逐字）；
      //     `await` 只为"标记先于下一轮装配"的确定性（单条 updateOne，~ms），失败静默、绝不阻断回包。
      // ═══════════════════════════════════════════════════════════════════════
      try {
        // ★★MANUALCLOSE（W-10 零写库）：手动收束轮不标记一次性开场事实（那是一次 DB 写）——
        //   本来也没注入可标记的轮次（不落珠），此守卫防"超时晚到"路径白写。
        if (!manualSealRound && saveId && buildPromptResult && buildPromptResult.openingFactsInjected === true) {
          const OpeningFactService = require('./openingFactService');
          if (OpeningFactService.isOneshotEnabled()) {
            await require('./openingBeadService').markFactsInjected({
              saveId,
              ids: Array.isArray(buildPromptResult.openingFactIds) ? buildPromptResult.openingFactIds : []
            });
          }
        }
      } catch (markErr) {
        // 双保险：写口自身已静默；此处只兜"require/结构"级异常
        Logger.warn('[generateResponse] 开场事实一次性标记失败（非阻塞）:', markErr.message);
      }

      // 返回标准化格式（包含顶层commands、调试信息和更新后的时间）
      // DC-06 FIX: 为每个对话条目补充 emotion/avatar/resonance 字段
      // 前端 displayDialogueItem() 依赖这些字段来展示情绪标签、头像和共鸣强度。
      // 来源优先级：VRC层 > 角色配置 > 默认值
      const characterAvatar = character?.visual?.avatar || character?.avatar || null;
      const characterEmotionCGs = character?.visual?.emotionCGs || character?.emotionCGs || {};
      const resonanceLevel = vrc?.dialogue_meta?.resonance
        || (npcYaoProfile ? 2 : 1); // 有卦象共鸣时默认为2，否则1

      // #region debug-point B:return-response
      __dbgReport('B', 'dialogueService.js:generateResponse', '即将返回响应', { gameId, saveId, clientMessageId, parsedResponseCount: parsedResponse.length });
      // #endregion

      // P2-CB：末轮提取去向/独白已提前至后台写珠之前完成（QMZ-20260811-004 闭环），
      // pendingDestination/monologues 经下方响应返回前端，前端在封珠时回传 closeDialogue。
      // ★★MANUALCLOSE：把 data 映射抽成常量 —— 手动收束轮要把**同一批条目**随
      //   `manualSealRound.items` 交给 `/close`（W-3：前端在 `_afterSeal` 之前上屏），不渲染空正文。
      const responseItems = parsedResponse.map(part => {
        const speakerChar = characterByName.get(part.type) || character;
        const speakerId = speakerChar?._id?.toString() || characterId;
        const speakerAvatar = speakerChar?.visual?.avatar || speakerChar?.avatar || characterAvatar;
        const speakerEmotion = vrc?.characters?.find(c => c.id === speakerId)?.base_emotion
          || speakerChar?.defaultEmotion
          || character?.defaultEmotion
          || '平静';
        return {
          type: part.type,
          content: part.content,
          characterId: speakerId,
          // DC-06: 情绪优先从 VRC 层 base_emotion 读取，否则 fallback 角色默认情绪
          emotion: speakerEmotion,
          // DC-06: 头像优先使用角色配置的 visual.avatar
          avatar: speakerAvatar,
          // DC-06: 共鸣强度
          resonance: resonanceLevel
        };
      });
      return {
        success: true,
        data: responseItems,
        commands: aggregatedCommands,
        message: '对话生成成功',
        // ★2026-12-23 轻量版（additive）：本次主回答的实际 token 用量；旧前端天然忽略。
        usage: mainAnswerUsage,
        debug: {
          prompt: prompt,
          promptLength: prompt.length,
          sections: promptSections,
          // SPRINT-30-SENTINEL: 哨点审计报告（观测台/前端可读；审计失败时为 null）
          promptAudit: promptAudit,
          requestedScriptwriterMode: buildPromptResult.requestedScriptwriterMode === true,
          modeSource: buildPromptResult.modeSource || 'legacy_default',
          effectiveMode: buildPromptResult.effectiveMode || effectiveMode,
          effectivePath: buildPromptResult.effectivePath || 'standard',
          fallbackReason: buildPromptResult.fallbackReason ?? null,
          // ★TD-20261226-CHAIN1-HEMOSTASIS W-1（additive）：消除 fallbackReason=null 在「未请求」与「导演正常」间的二义性
          actualPathReason: DialogueService.resolveActualPathReason({
            effectivePath: buildPromptResult.effectivePath || 'standard',
            requestedScriptwriterMode: buildPromptResult.requestedScriptwriterMode === true,
            fallbackReason: buildPromptResult.fallbackReason ?? null
          }),
          contextUsage: contextUsage || {
            rawDialogueRounds: 0,
            rawDialogueTokens: 0,
            chronicleTokens: 0,
            sceneTokens: 0,
            totalTokenBudget: null,
            truncatedSections: []
          },
          metadata: {
            model: moduleSettings.model || 'unknown',
            apiUrl: moduleSettings.apiUrl || '',
            characterName: character?.name || '',
            characterId: characterId || '',
            timestamp: new Date().toISOString()
          }
        },
        worldState: updatedGameTime ? {
          gameTime: updatedGameTime,
          location: updatedLocationName,
          atmosphere: updatedAtmosphere
        } : null,
        vrc, // ← 新增字段
        // P1-CB: 对话辰珠展开态元数据，供前端 HUD 显示「时辰·第N息」
        // ★★DIALOGSEAL-V13 丙案（additive）：补 `sealSettled`/`sealAwaitMs` —— 让前端/日志可判
        //   「这次回包是在封珠链落地之后发出的」（旧键 phase/roundCount/maxRounds 逐字不动；
        //   路由 `buildDialogueBlock` 只在上游给出布尔信号时把它们透到回包 `dialogue` 块）。
        dialogueMeta: currentDialogueMeta
          ? {
            ...currentDialogueMeta,
            sealSettled: sealSettle?.sealedSettled === true,
            sealAwaitMs: sealSettle?.awaitMs || 0
          }
          : currentDialogueMeta,
        // P2-CB: 封珠时使用的去向/独白（可演化覆盖）
        pendingDestination,
        monologues,
        // TD-P2: 剧本师路径返回字段（观测台展示用；非剧本师模式为 null）
        scriptwriterMode: scriptwriterData?.scriptwriterMode || false,
        path: buildPromptResult.effectivePath || 'standard',
        effectivePath: buildPromptResult.effectivePath || 'standard',
        requestedScriptwriterMode: buildPromptResult.requestedScriptwriterMode === true,
        modeSource: buildPromptResult.modeSource || 'legacy_default',
        effectiveMode: buildPromptResult.effectiveMode || effectiveMode,
        fallbackReason: buildPromptResult.fallbackReason ?? null,
        // ★TD-20261226-CHAIN1-HEMOSTASIS W-1（additive）：与 debug.actualPathReason 同源的顶层直读口
        actualPathReason: DialogueService.resolveActualPathReason({
          effectivePath: buildPromptResult.effectivePath || 'standard',
          requestedScriptwriterMode: buildPromptResult.requestedScriptwriterMode === true,
          fallbackReason: buildPromptResult.fallbackReason ?? null
        }),
        // ★TD-20261226-GA1-OBSERVE（additive）：珠来源细分标（与落库 metadata.dialogueChain 同源）
        dialogueChain: DialogueService.resolveDialogueChain({
          effectivePath: buildPromptResult.effectivePath || 'standard',
          scriptwriterMode: buildPromptResult.scriptwriterMode === true,
          effectiveMode: buildPromptResult.effectiveMode || effectiveMode
        }),
        crossResonance: scriptwriterData?.crossResonance || [],
        characterPerceptions: scriptwriterData?.characterPerceptions || [],
        // ★★MANUALCLOSE（W-3/W-8/W-9 · additive）：**仅手动收束轮**才出本键（缺省不出现 ⇒ 旧形状逐字）。
        //   载荷 = 本轮内存产物（**不落珠**）：正文条目 + 去留决断 + 邀约意向 + 轮次标签。
        //   ★`success===false` 时本键不存在（失败回退；见 catch 的两条受控出口——也不带本键）。
        ...(manualSealRound ? {
          manualSealRound: {
            text: aiText,
            items: responseItems,
            stayIntent,
            stayCharacterId,
            stayBlockStatus,
            inviteIntent,
            // ★P5J I-4（additive）：本轮她的判定（缺省 null ⇒ 旧形状逐字）
            inviteAnswer,
            // ★★V-26（additive）：本轮独立判定原始结果（正文重试复用；P4/P5 读数来源）
            inviteJudge,
            inviteJudgeElapsedMs,
            stayJudge,
            stayJudgeElapsedMs,
            sealJudgeElapsedMs,
            bodyElapsedMs,
            roundIndex: currentDialogueMeta?.roundCount ?? null,
            maxRounds: currentDialogueMeta?.maxRounds ?? null,
            sealOrigin
          }
        } : {})
      };

    } catch (error) {
      Logger.error('生成AI响应失败:', error);

      // ★W-0（TD-20261226-CHAR-AND-INTEL-FIX）：目标角色不存在受控出口（零 AI、零落珠、零写史、零推时；由路由转 404）
      if (error && error.code === 'CHARACTER_NOT_FOUND') {
        Logger.warn(`[generateResponse] 目标角色不存在拒绝静默换人（${error.message}）`);
        return {
          success: false,
          code: 'CHARACTER_NOT_FOUND',
          message: '目标角色不存在，本轮未生成对话（未使用默认角色替代）',
          httpStatus: 404,
          data: []
        };
      }

      // ★★F-42 批7 · C-lite 甲案（2026-11-27）：enforce 拒收的受控出口。
      //   Gate 已在 VRC/save/展示/封珠之前抛出 ⇒ 这里只返回**不带原正文**的通用提示（非 standard 旁路、
      //   不复用导演正文、不落库）；`code` 供前端/观测台区分「拒收」与真实故障。
      //   令 §8.1：返回受控错误，不带原正文；§三：不得用旁白携带原正文（此处逐字遵守）。
      if (error && error.code === 'DIRECTOR_CLAIMS_REJECTED') {
        Logger.warn('[generateResponse] 导演事实声明拒收（C-lite enforce）⇒ 本轮不进 VRC/保存/展示');
        const claimSections = prompt ? this.parsePromptSections(prompt) : [];
        return {
          success: false,
          code: 'DIRECTOR_CLAIMS_REJECTED',
          // ★T-2（令 §二之补2）：失败**分类** additive（`transient`|`content`）——
          //   手动封珠收束轮据它决定"重试 3 次 / 内容失败只再试 1 次"；旧消费方忽略即可。
          retryKind: 'content',
          // ★★V-26 F1（P3 打回）：失败回包也带本轮已判结果 ⇒ 内容失败重试**不重判**（判定只调 1 次）。
          ...(manualSealRound ? { inviteJudge, inviteJudgeElapsedMs, stayJudge, stayJudgeElapsedMs } : {}),
          data: [{
            type: '旁白',
            content: '此轮天机未落笔——导演未能给出可核的来源声明，请重试。'
          }],
          commands: { favorDelta: 0, trustDelta: 0, newMood: null },
          message: '导演事实声明校验未通过，本轮已拒收',
          debug: {
            prompt: prompt,
            promptLength: prompt.length,
            sections: claimSections,
            promptAudit: promptAudit,
            metadata: {
              model: moduleSettings?.model || 'unknown',
              timestamp: new Date().toISOString()
            }
          },
          worldState: updatedGameTime ? {
            gameTime: updatedGameTime,
            location: updatedLocationName,
            atmosphere: updatedAtmosphere
          } : null
        };
      }

      const errorSections = prompt ? this.parsePromptSections(prompt) : [];
      
      // DC-07 FIX: 错误兜底不再硬编码"林婉"
      // 原代码固定返回 type: '林婉'，当对话角色不是林婉时会造成角色错乱。
      // 现改为返回 type: '旁白'，内容为通用系统提示，破坏沉浸感最小。
      // E4-安全拦截（2026-08-26）：error.code=AI_SAFETY_BLOCKED → 专属提示（与推理耗尽/格式错误区分，
      // 让玩家知道是内容安全边界而非故障；message 仍带原因供排查）。
      // 2026-12-22 起统一走玩家可见人话文案函数（安全拦截分支在其中，不改 raw message/日志）。
      const E4_FALLBACK_MSG = _formatAiFailureForPlayer(error);
      return {
        success: false,
        // ★T-2（令 §二之补2）：失败**分类** additive —— `transient`（超时/网络/5xx/断连）⇒ 收束轮可重试 3 次；
        //   `content`（内容失败）⇒ 收束轮只再试 1 次。分类单源 = `_isTransientAiFailure`（本文件唯一定义）。
        retryKind: _isTransientAiFailure(error) ? 'transient' : 'content',
        // ★★V-26 F1（P3 打回）：失败回包也带本轮已判结果 ⇒ 内容失败重试**不重判**（判定只调 1 次）。
        ...(manualSealRound ? { inviteJudge, inviteJudgeElapsedMs, stayJudge, stayJudgeElapsedMs } : {}),
        data: [{
          type: '旁白',
          content: E4_FALLBACK_MSG
        }],
        commands: { favorDelta: 0, trustDelta: 0, newMood: null },
        message: error.message,
        debug: {
          prompt: prompt,
          promptLength: prompt.length,
          sections: errorSections,
          // SPRINT-30-SENTINEL: AI 失败时同样挂审计报告（审计在 AI 调用前已完成，保留取证入口）
          promptAudit: promptAudit,
          metadata: {
            model: moduleSettings?.model || 'unknown',
            timestamp: new Date().toISOString()
          }
        },
        worldState: updatedGameTime ? {
          gameTime: updatedGameTime,
          location: updatedLocationName,
          atmosphere: updatedAtmosphere
        } : null
      };
    }
  }

  /**
   * ★★DIALOGSEAL-V13 · 丙案：封顶轮「等封珠真正完成再回包」的唯一执行点。
   *
   * 为什么只等封顶轮：九息封顶那一轮 `saveMemory` 内部 `appendRound → closeDialogue` 会
   * **推进 1 辰并落库**（`timeEngine.advance`）；丙案前整块 `Promise.allSettled(...)` 不 await
   * ⇒ 回包早于新辰提交，前端 `_afterSeal` 对表必然读到旧辰（INV-20261212-SEALORDER §三）。
   * 普通轮不推进时间，回包没有"读到旧辰"面 ⇒ 保持 fire-and-forget（延迟特性不变）。
   *
   * 判据不新造：入参 `sealRound` 由调用方用既有预读 `DialogueBeadService.isAtDialogueCeiling(...)`
   * 的 `sealed`（= `currentDialogueMeta.phase === DIALOGUE_PHASE.CLOSED`）给出，与
   * `appendRound` 真触发同源（判例㉑ 单口径）。
   *
   * 只等 `saveMemoryPromise` 本身：`subjectiveSensingPromise`（每在场角色一次 AI 独白）仍
   * fire-and-forget；辰凝 `_scheduleChenCondense` 在 closeDialogue 内显式不 await
   * （`dialogueBeadService.js:1883`）⇒ 不把 AI 凝练拖进响应链。
   *
   * 探针（失败静默）：`封珠-回包-时序 轮=<roundCount> 封顶=是|否 等封珠=是|否 耗时=<ms>`。
   *
   * @param {{sealRound?:boolean, saveMemoryPromise?:Promise|null, roundIndex?:number|null}} p
   * @returns {Promise<{sealedSettled:boolean, awaitMs:number}>}
   *   `sealedSettled` = 回包前确实等到封珠链落地**且**写珠成功（saveMemory 返回 true）；
   *   封顶轮写珠失败 ⇒ false（不冒充"回包即事实"）。
   */
  static async _settleSealRound({ sealRound = false, saveMemoryPromise = null, roundIndex = null } = {}) {
    const startedAt = Date.now();
    const roundLabel = Number.isFinite(roundIndex) ? roundIndex : '-';
    // 普通轮：不 await（回包延迟特性与丙案前逐字相同）。
    if (sealRound !== true || !saveMemoryPromise) {
      const elapsed = Date.now() - startedAt;
      try {
        require('../utils/probeLogger').probe(
          '封珠-回包-时序',
          `轮=${roundLabel} 封顶=${sealRound === true ? '是' : '否'} 等封珠=否 耗时=${elapsed}ms`
        );
      } catch (_) { /* 埋点静默 */ }
      return { sealedSettled: false, awaitMs: elapsed };
    }
    let written = false;
    try {
      written = (await saveMemoryPromise) === true;
    } catch (_) {
      written = false;
    }
    const awaitMs = Date.now() - startedAt;
    try {
      require('../utils/probeLogger').probe(
        '封珠-回包-时序',
        `轮=${roundLabel} 封顶=是 等封珠=是 耗时=${awaitMs}ms${written ? '' : ' 写珠=失败'}`
      );
    } catch (_) { /* 埋点静默 */ }
    return { sealedSettled: written, awaitMs };
  }

  /**
   * ★★MANUALCLOSE · **手动封珠（玩家主动收束）的收束轮** —— 唯一执行点（被 `routes/dialogue.js` `/close` 调用）。
 *   ★★B3（TD-20261214-B3-CLOSELEAVE · 雷定音）：**结束 = 纯收束，不等于离开/不移动**；合成句可改（结束/邀约）、
 *     兜底不可改；默认句单源 = `resolveClosingSyntheticMessage`（不再写死在调用点）。
   *
   * ── 与自动封顶同构（令 §〇）────────────────────────────────────────────────
   *   · 输入 = **合成玩家输入**（B-1 单源 `resolveClosingSyntheticMessage`）：无邀约默认 `（话头落定，不再追问）`；
 *     有玩家邀约（`playerInvite` 合法）`（起身，邀她同行）`；玩家可选/自定义（B-3/B-5 校验）；兜底=旁白不可改
   *     （★V-25 W-5：只改 `player_invite` 支；兜底仍旁白 `（久无回应，此处安静下来）`）；
   *   · 同一条 AI 链（`generateResponse`，剧本师/标准两链随之）；收束锚 = `本幕收束` + `来源=player_end`；
   *   · 素材 = 同 `_buildStayMaterial`；决断 = STAY 块（只认收束轮）；**产出正文 + 决断**；
   *   · 探针（★V-25 W-6 必做；★★B3 B-7 扩格式）：每次收束轮恰一行
   *     `收束-合成输入 来源=player_end|player_invite|timeout 自定义=是|否 校验=过|拒|回落 [原因=…] 文本=… 长度=`。
   *
   * ── C-2 不落珠（硬约束）────────────────────────────────────────────────────
   *   本轮**不是**一息：`generateResponse` 走 `internalOptions.manualSealRound` 分支 ⇒
   *   不 saveMemory / 不 appendRound / 不改 roundCount / 不封珠 / 不推辰；本方法只把内存结果交回。
   *   ⇒ 超时/晚到**天然零写库**（W-10）；重试（T-2）也只是多跑几次 AI，**不落珠**不变。
   *
   * ── T-1/T-2 超时与重试（令 §二之补2）────────────────────────────────────────
   *   · 单次硬超时 **30s**（`MANUAL_SEAL_ROUND_TIMEOUT_MS`），每次尝试都套 `_withTimeout`；
   *   · 最多 **3 次**尝试（首次+2 重试），退避 **800/1600ms**；
   *   · **瞬时类**（超时/网络/5xx/断连）⇒ 用满 3 次；`success:false`（**内容失败**）⇒ **只再试 1 次**（总 ≤2）；
   *   · `requestId` 由调用方一次生成、三次尝试共用（T-6 幂等在 `/close` 侧按它去重）。
   *
   * ── 失败语义（W-4/W-8 + T-4）───────────────────────────────────────────────
   *   最终失败 ⇒ `{ok:false, status:'failed', reason:'超时|网络|内容失败', attempts}`：**不抛**、
   *   **绝不把旁白兜底当她的台词**；封珠照常由调用方走既有 `closeDialogue`（早块/兜底语义逐字=T-5）。
   *   探针（T-8）：每次尝试 `手动收束 尝试=N/M 结果=成|回退 原因= 轮= 来源=<sealOrigin> 块= 耗时=`
   *   （`sealOrigin` 缺省 `player_end` ⇒ 手动 `/close` 探针逐字；兜底传 `timeout`）。
   *   最终 `手动收束-回退 原因= 尝试= 档= 耗时=`。
   *
   * @param {Object} p
   * @param {String} p.gameId
   * @param {String} p.saveId
   * @param {String|null} [p.userId=null]
   * @param {String|null} [p.characterId=null] 单角色对话的对象；场景模式由后端按在场推导（忽略本参）
   * @param {'single'|'scene'} [p.mode='single']
   * @param {Boolean} [p.useScriptwriterMode=false]
   * @param {Object|null} [p.aiSettings=null] 缺省 ⇒ generateResponse 走 DB 设置（与 /api/dialogue 同兜底）
   * @param {Number|null} [p.timeoutMs=null] 单次超时测试接缝；缺省读 `DialogueService.MANUAL_SEAL_ROUND_TIMEOUT_MS`
   * @param {Number[]|null} [p.backoffMs=null] 退避测试接缝；缺省读 `DialogueService.MANUAL_SEAL_RETRY_BACKOFF_MS`
   * @param {String|null} [p.requestId=null] 本次手动封珠请求 id（三次尝试共用；T-6 幂等键）
   * ★★V-23（TD-20261214-V23-TIMEOUTSEAL · 令 W-3/W-5/W-6）· **additive 三参**（缺省 = 手动 `/close` 逐字）：
   * @param {String} [p.sealOrigin='player_end'] 收束来路标（`player_end`=手动收束（结束/邀约共用；B3 起语义=玩家主动结束对话，不是"起身告辞"）/ `timeout`=30 分钟兜底）；
   *   ★只进 `generateResponse` 的 internalOptions 与探针 `来源=`，**不新增键**给 manual 路径（缺省逐字）。
   * @param {String|null} [p.syntheticMessage=null] 玩家所选/自定义合成输入（B-3/B-5）：显式且校验过 ⇒ 采用；
   *   缺省/空白/不合法/kill ⇒ 由 `resolveClosingSyntheticMessage` 回落默认（结束=中性句；邀约=邀约句；兜底=旁白不可改）。
   * @param {Boolean} [p.deferHistory=false] **W-6 写史延后**：true ⇒ 本方法**不写史**，把写史载荷
   *   随成功结果返回（`historyPayload`），由调用方在**封珠成功之后**调 `_writeManualSealHistory`；
   *   缺省 false ⇒ 旧行为逐字（内联写史，供直接调用方/旧测试）。
   * @returns {Promise<Object>} 成 ⇒ `{ok:true, text, items, stayIntent, stayCharacterId, stayBlockStatus,
   *   inviteIntent, roundIndex, maxRounds, attempts, elapsedMs, sealOrigin, historyWritten,
   *   ...(deferHistory ? {historyPayload} : {})}`；
   *   最终失败 ⇒ `{ok:false, status:'failed', reason, attempts, elapsedMs}`
   */
  /**
   * TD-20261226-CHAIN1-HEMOSTASIS W-1：本轮实际链路原因单源纯函数。
   * 只读入参、不改任何链路/隔离判据；保证任何残缺输入都返回非空字符串。
   */
  static resolveActualPathReason(source = {}) {
    const s = source || {};
    if (s.effectivePath === 'scriptwriter') return 'ok_scriptwriter';
    if (s.requestedScriptwriterMode === false) return 'requested_false';
    if (typeof s.fallbackReason === 'string' && s.fallbackReason.trim().length > 0) return s.fallbackReason;
    return 'standard_unknown';
  }

  /**
   * TD-20261226-GA1-OBSERVE（G-A1）：珠来源细分标单源纯函数（与 directorMode 同源按实际路径判）。
   * scriptwriter → 'scriptwriter'；standard 且 effectiveMode==='single' → 'standard_single'；其余 standard → 'standard_scene'。
   */
  static resolveDialogueChain(source = {}) {
    const s = source || {};
    if (s.effectivePath === 'scriptwriter') return 'scriptwriter';
    if (s.effectivePath !== 'standard' && s.scriptwriterMode === true) return 'scriptwriter';
    return s.effectiveMode === 'single' ? 'standard_single' : 'standard_scene';
  }

  /**
   * HISTORY-UX H1b：把本次 generateResponse 顶层五格归一成手动收束回执。
   * 五格必须同轮齐全才允许给出 effectivePath；缺格只报 null，绝不猜 standard。
   */
  static resolveManualSealChainReceipt(receipt) {
    const source = receipt || {};
    const requestedPresent = typeof source.requestedScriptwriterMode === 'boolean';
    const modeSourcePresent = typeof source.modeSource === 'string' && source.modeSource.trim().length > 0;
    const effectiveModePresent = typeof source.effectiveMode === 'string' && source.effectiveMode.trim().length > 0;
    const pathPresent = source.effectivePath === 'scriptwriter' || source.effectivePath === 'standard';
    const fallbackPresent = Object.prototype.hasOwnProperty.call(source, 'fallbackReason')
      && (source.fallbackReason === null || typeof source.fallbackReason === 'string');
    const complete = requestedPresent && modeSourcePresent && effectiveModePresent && pathPresent && fallbackPresent;
    return {
      requestedScriptwriterMode: requestedPresent ? source.requestedScriptwriterMode : false,
      modeSource: modeSourcePresent ? source.modeSource : null,
      effectiveMode: effectiveModePresent ? source.effectiveMode : null,
      effectivePath: complete ? source.effectivePath : null,
      fallbackReason: fallbackPresent ? source.fallbackReason : null
    };
  }

  static async runManualSealRound({
    gameId = null, saveId = null, userId = null, characterId = null,
    mode = 'single', useScriptwriterMode = false, aiSettings = null,
    timeoutMs = null, backoffMs = null, requestId = null,
    sealOrigin = 'player_end', syntheticMessage = null, deferHistory = false,
    // ★★P5J I-4（additive · TD-20261214-P5JUDGE）：玩家邀约（仅本批新增；缺省 null ⇒ 旧行为逐字）。
    playerInvite = null,
    // ★TD-20270102-CLOSING-FREE-INPUT：现场自由结束输入（缺省 null ⇒ 旧行为逐字不变；不写入 internalOptions 守 M-1a 锚）
    closingFreeText = null
  } = {}) {
    const startedAt = Date.now();
    const elapsed = () => Date.now() - startedAt;
    // ★V-23：来路标（缺省 = 手动封珠逐字；只换标签，不换链）
    const origin = String(sealOrigin || 'player_end');
    // ★★P5J I-4（additive）：本轮玩家邀约 —— 只在本链真跑收束轮时存在。
    //   `inviteAnswerMarker.isEnabled()`（kill ⇒ null ⇒ 旧行为）+ 邀约在场才建（I-8/I-4）。
    let inviteAsk = null;
    try {
      const InviteAnswer = require('./inviteAnswerMarker');
      if (InviteAnswer.isEnabled() && playerInvite && typeof playerInvite === 'object' && !Array.isArray(playerInvite)) {
        const inviteCharId = String(playerInvite.characterId || '').trim();
        if (inviteCharId) {
          inviteAsk = {
            characterId: inviteCharId,
            sceneId: playerInvite.sceneId == null ? null : String(playerInvite.sceneId),
            toSceneName: playerInvite.toSceneName == null ? null : String(playerInvite.toSceneName)
          };
        }
      }
    } catch (_) { inviteAsk = null; }
    // ★★V-25 W-5（TD-20261214-V25-INVITEFIX）：**只改 `player_invite` 这一支**——
    //   有玩家邀约（`playerInvite` 合法）⇒「（起身，邀她同行）」；显式 `syntheticMessage`（V-24 快捷动作）
    //   仍优先；无邀约 ⇒ 默认结束句（★★B3 起 = 中性「（话头落定，不再追问）」、kill 时 = 旧句）。
    //   兜底传 `TIMEOUT_SEAL_SYNTHETIC_MESSAGE` 逐字不变（且**不可改**，B-6）。
    //   ★判据用 `playerInvite`（"玩家点了邀她同行"这个事实）而非 `inviteAsk`（judge 开关态）：
    //     judge kill 时 internalOptions 仍逐字旧（I-8），但玩家确实邀请了 ⇒ 合成输入/来源不撒谎。
    //   ★2026-12-17：目的地名来自入口闸补出的 `playerInvite.toSceneName`（列表选址只有 sceneId 时由路由补名），
    //     `resolveClosingSyntheticMessage` 据此把「同往<地名>」拼进玩家输入；缺名/同场保持通用句。
    // ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-1/B-3/B-5/B-6/B-7）：**选句单源** = resolveClosingSyntheticMessage
    //   （含自定义校验/回落/kill 旧行为/兜底不可改）；本调用点不再写死任何默认句。
    const inviteRequested = !!(playerInvite && typeof playerInvite === 'object' && !Array.isArray(playerInvite)
      && String(playerInvite.characterId || '').trim());
    const inviteDestination = inviteRequested
      ? String(playerInvite.toSceneName || '').trim()
      : '';
    const synthResolved = resolveClosingSyntheticMessage({
      syntheticMessage, inviteRequested, origin, inviteDestination,
      ...(closingFreeText != null ? { closingFreeText } : {})
    });
    const synthMessage = synthResolved.text;
    const probePoint = (point, line) => {
      try { require('../utils/probeLogger').probe(point, line); } catch (_) { /* 埋点静默 */ }
    };
    // ★★V-26 P6（kill/缺开关 · 令 P6）：本轮玩家邀约时，每收束轮一行开关读数。
    //   off ⇒ 不调独立判定、不注事实段、旧行为（必建幕间）；on ⇒ 判定链启用。
    if (inviteRequested) {
      let judgeOn = false;
      try { judgeOn = require('./inviteAnswerMarker').isEnabled(); } catch (_) { judgeOn = false; }
      probePoint('邀约-判定', `开关=${judgeOn ? 'on' : 'off'}`);
    }
    // ★★V-25 W-6（`判例·合成输入须可观测` · 雷 2026-12-14 定）：**每次收束轮一行**——
    //   ★★B3 B-7 扩格式：`收束-合成输入 来源=player_end|player_invite|timeout 自定义=是|否 校验=过|拒|回落 [原因=…] 文本= 长度=`。
    //   · 位次 = 选好合成输入之后、重试循环之前 ⇒ **重试不重复打**（一次收束轮恰一行）；
    //   · 来源：玩家邀约 ⇒ `player_invite`；`sealOrigin=timeout` ⇒ `timeout`；其余手动 ⇒ `player_end`。
    //   · 自定义=：**最终采用**的是否玩家自定义句（拒/回落 ⇒ 否，文本=默认）；校验=：过|拒|回落；
    //     `校验=拒` 时追加 `原因=`（非括号动作/超20字/替她说话/指令符）。
    //   · 失败（未走到封珠）也留这一行——它观测的是"程序替玩家写的那句话"，不是"封珠成没成"。
    const synthSource = inviteRequested ? 'player_invite' : (origin === 'timeout' ? 'timeout' : 'player_end');
    probePoint('收束-合成输入',
      `来源=${synthSource} 自定义=${synthResolved.custom ? '是' : '否'} 校验=${synthResolved.verdict}`
      + `${synthResolved.verdict === '拒' ? ` 原因=${synthResolved.reason}` : ''}`
      + ` 文本=${synthMessage} 长度=${String(synthMessage).length}`);
    // T-1：单次超时（入参测试接缝 → 类常量 → 模块常量）
    const limit = (Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0)
      ? Number(timeoutMs)
      : (Number(this.MANUAL_SEAL_ROUND_TIMEOUT_MS) > 0 ? Number(this.MANUAL_SEAL_ROUND_TIMEOUT_MS) : MANUAL_SEAL_ROUND_TIMEOUT_MS);
    // T-2：退避（入参测试接缝 → 类常量 → 模块常量）
    const backoffs = (Array.isArray(backoffMs) && backoffMs.length)
      ? backoffMs
      : ((Array.isArray(this.MANUAL_SEAL_RETRY_BACKOFF_MS) && this.MANUAL_SEAL_RETRY_BACKOFF_MS.length)
        ? this.MANUAL_SEAL_RETRY_BACKOFF_MS : MANUAL_SEAL_RETRY_BACKOFF_MS);

    // ★★V-26（P5）：首次独立判定结果缓存 —— 正文重试**复用判定**，不重复调用（判一次、正文重试用它）。
    //   ★只在首次响应带回判定后才加 `inviteJudge` 键（首掷 internalOptions 形状逐字不动 ⇒ M-1a 深比锚保绿）。
    let cachedInviteJudge = null;
    // V-28b：首判拿到前不得加 stayJudge 键；仅正文重试复用首判。
    let cachedStayJudge = null;
    let attempts = 0;
    let lastReason = null;
    while (attempts < MANUAL_SEAL_MAX_ATTEMPTS) {
      attempts += 1;
      const attemptStartedAt = Date.now();
      const attemptElapsed = () => Date.now() - attemptStartedAt;
      let response = null;
      let reason = null;
      let transient = false;
      try {
        // ★W-10：每次尝试都套硬超时（只放弃等待，不撤回请求）；manualSealRound 分支保证晚到零写库。
        response = await _withTimeout(
          this.generateResponse(
            synthMessage, characterId || null, userId, gameId, aiSettings, saveId,
            'dialogue', 1, mode === 'scene' ? 'scene' : 'single', null, useScriptwriterMode === true,
            // ★★P5J I-4：`inviteAsk` **仅邀约在场才加键**（`v19-manual-close tests:608` 深比锚；
            //   缺省 ⇒ internalOptions 逐字 = `{manualSealRound, sealOrigin}`）。
            // ★★V-26：`inviteJudge` 仅在"首次判定已拿到、正文重试"时加键 ⇒ 判一次、正文重试用它（P5）。
            (inviteAsk
              ? {
                manualSealRound: true, sealOrigin: origin, inviteAsk,
                ...(cachedInviteJudge ? { inviteJudge: cachedInviteJudge } : {}),
                ...(cachedStayJudge ? { stayJudge: cachedStayJudge } : {})
              }
              : {
                manualSealRound: true, sealOrigin: origin,
                ...(cachedStayJudge ? { stayJudge: cachedStayJudge } : {})
              })
          ),
          limit,
          'MANUAL_SEAL_TIMEOUT'
        );
      } catch (e) {
        // 超时 / 抛错（网络类）⇒ 瞬时类
        transient = true;
        reason = (e && e.code === 'MANUAL_SEAL_TIMEOUT') ? '超时' : '网络';
      }

      // ★★V-26 F1（P3 打回 · 2026-12-14）：**只要本轮回包带判定就缓存** ——
      //   成功形状（`manualSealRound.inviteJudge`）与内容失败形状（`success:false` 顶层 `inviteJudge`）
      //   都收；否则内容失败重试会**每试重判**（P3 实测面：判定可翻转、调用最多 6 次）。
      //   ★瞬时类（超时/抛错、无回包）无可缓存 ⇒ 下一试仍会重判（残余，见回执 §八.2）。
      {
        const judgedThisRound = response && (response.inviteJudge
          || (response.manualSealRound && response.manualSealRound.inviteJudge));
        if (judgedThisRound) cachedInviteJudge = judgedThisRound;
        const stayJudgedThisRound = response && (response.stayJudge
          || (response.manualSealRound && response.manualSealRound.stayJudge));
        if (stayJudgedThisRound) cachedStayJudge = stayJudgedThisRound;
      }

      let round = null;
      if (!reason) {
        if (!response) {
          reason = '网络'; transient = true;
        } else if (response.success === false) {
          // ★W-8：`success===false`（200 形状失败）绝不许当台词；★T-2：瞬时成因算瞬时类，其余算内容失败
          transient = response.retryKind === 'transient';
          reason = transient ? '网络' : '内容失败';
        } else {
          round = response.manualSealRound || null;
          if (!round) {
            reason = '内容失败'; transient = false;
          } else if (!String(round.text || '').trim()) {
            reason = '内容失败'; transient = false;
          }
        }
      }

      if (!reason && round) {
        // 成（T-8：每次尝试一行）
        const StayMarker = require('./stayMarker');
        const blockLabel = StayMarker.labelOfStatus(round.stayBlockStatus, round.stayIntent);
        const roundIndex = Number.isFinite(Number(round.roundIndex)) ? Number(round.roundIndex) : null;
        const maxRounds = Number.isFinite(Number(round.maxRounds)) ? Number(round.maxRounds) : 9;
        probePoint('手动收束',
          `尝试=${attempts}/${MANUAL_SEAL_MAX_ATTEMPTS} 结果=成 原因=- 轮=${roundIndex == null ? '-' : roundIndex}/${maxRounds}`
          + ` 来源=${origin} 块=${blockLabel} 耗时=${attemptElapsed()}ms`);
        // ★★V-26 P4（令 P4）：串行耗时单行（判定段 + 正文段 + 收束轮合计）。
        //   ★判定段 = buildPrompt 内独立判定调用的实测耗时（`inviteJudgeElapsedMs`；未判 ⇒ 0）；
        //   ★正文段 = 正文模型调用实测（`bodyElapsedMs`）；合计 = 本收束轮从进入到此刻（含重试/退避）。
        {
          const inviteMs = Number(round.inviteJudgeElapsedMs);
          const stayMs = Number(round.stayJudgeElapsedMs);
          const parallelMs = Number(round.sealJudgeElapsedMs);
          const judgeMs = Number.isFinite(parallelMs)
            ? parallelMs : Math.max(Number.isFinite(inviteMs) ? inviteMs : 0, Number.isFinite(stayMs) ? stayMs : 0);
          const bodyMs = Number(round.bodyElapsedMs);
          probePoint('收束-总耗时',
            `判定=${judgeMs}ms`
            + ` 正文=${Number.isFinite(bodyMs) ? bodyMs : 0}ms 合计=${elapsed()}ms`);
        }
        // ══════════════════════════════════════════════════════════════════════════
        // ★★V-22（TD-20261214-V22-HISTORY · 令 H-1/H-3/H-4）：**落史不落珠** ——
        //   收束轮成功 ⇒ 补一条 `Dialogue` + 一条带 `gameTime` 的 `DialogueSnapshot`
        //   （历史面板读 `GET /api/dialogue/history` = `Dialogue.find()`，所以不补就"历史里没有她这句"）。
        //   · H-1：**只写**这两张表；**不碰** `chronicle-v2`、不调 `appendRound`、不改 `roundCount`。
        //   · H-3 失败隔离：`_writeManualSealHistory` 内部已不抛；本处再兜一层 ⇒ 写史失败**绝不阻断封珠**
        //     （`/close` 照常走既有 `closeDialogue`，封珠成功与史是否写入无关）。
        //   · H-4 回包：`historyWritten` 随成功结果回给 `/close`（additive 落在成功块 `sealRound`）。
        //   ══════════════════════════════════════════════════════════════════════════
        //   ★★V-23 W-6（TD-20261214-V23-TIMEOUTSEAL）：**写史延后到封珠成功之后**——
        //     `deferHistory:true`（`/close` 与兜底定时器都传）⇒ 本方法**不写史**，只把载荷
        //     `historyPayload` 交回；由调用方在 `closeDialogue` **成功之后**写（手动+兜底同受益）。
        //     目的：AI 期间玩家回来/双扫重入时，不再留下"珠没封、史里却有她告别"的孤儿史行。
        //     缺省 false ⇒ 旧行为逐字（直接调用方/旧测试）。
        // ══════════════════════════════════════════════════════════════════════════
        const historyPayload = {
          saveId,
          gameId,
          userId,
          characterId: characterId || null,
          // 本轮实际发言者（与 `saveDialogue` 的 participants 同义：取本轮条目里的角色 id，去重保序）
          participants: Array.from(new Set(
            (Array.isArray(round.items) ? round.items : [])
              .map((item) => (item && item.characterId) || null)
              .filter(Boolean)
          )),
          playerMessage: synthMessage,
          aiResponse: Array.isArray(round.items) ? round.items : [],
          requestId,
          gameTime: (response && response.worldState && response.worldState.gameTime) || null
        };
        let historyWritten = false;
        if (deferHistory !== true) {
          try {
            historyWritten = await this._writeManualSealHistory(historyPayload) === true;
          } catch (_) { historyWritten = false; }
        }
        const chainReceipt = this.resolveManualSealChainReceipt(response);
        return {
          ok: true,
          ...chainReceipt,
          // 正文（= AI 剥完机器块后的干净正文；/close 回包 `sealRound.text` 的来源）
          text: String(round.text).trim(),
          // ★W-3/C-4：同一批条目（与 `/api/dialogue` 的 data 同形）——前端在 `_afterSeal` 之前上屏
          items: Array.isArray(round.items) ? round.items : [],
          stayIntent: round.stayIntent || null,
          stayCharacterId: round.stayCharacterId || null,
          stayBlockStatus: round.stayBlockStatus || null,
          inviteIntent: round.inviteIntent || null,
          // ★P5J I-4（additive）：她的邀约判定（缺省 null ⇒ 旧形状逐字）
          inviteAnswer: round.inviteAnswer || null,
          roundIndex,
          maxRounds,
          attempts,
          requestId: requestId || null,
          // ★V-23 additive：来路标（`player_end`|`timeout`）+ 写史载荷（deferHistory:true 时给调用方）
          sealOrigin: origin,
          // ★V-22 H-4（additive）：收束话是否已入史（false ⇒ 封珠照常、只是历史面板看不到这条）
          historyWritten,
          ...(deferHistory === true ? { historyPayload } : {}),
          // ★TD-20270102-CLOSING-FREE-INPUT：仅在真采用玩家自由输入时透传原文供 closeDialogue 并珠（旧调用不加键）
          ...(synthResolved && synthResolved.isFreeInput === true && synthResolved.verdict === '过'
            ? { closingPlayerText: String(synthMessage || '').trim() }
            : {}),
          elapsedMs: elapsed()
        };
      }

      // 本尝试失败（T-8：每次尝试一行；失败支轮次/块不可知）
      probePoint('手动收束',
        `尝试=${attempts}/${MANUAL_SEAL_MAX_ATTEMPTS} 结果=回退 原因=${reason} 轮=- 来源=${origin} 块=- 耗时=${attemptElapsed()}ms`);
      lastReason = reason;
      // T-2：瞬时类用满 3 次；内容失败只再试 1 次（总 ≤ 2）
      const cap = transient ? MANUAL_SEAL_MAX_ATTEMPTS : MANUAL_SEAL_CONTENT_MAX_ATTEMPTS;
      if (attempts >= cap) break;
      const waitMs = backoffs[Math.min(attempts - 1, backoffs.length - 1)];
      if (waitMs > 0) await _sleep(waitMs);
    }

    // T-4/T-8：最终失败 = 回退（封珠照常，由调用方走既有 closeDialogue；T-5 兜底链不变）
    probePoint('手动收束-回退',
      `原因=${lastReason || '内容失败'} 尝试=${attempts} 档=${String(saveId || '').slice(-8)} 耗时=${elapsed()}ms`);
    // ★V-26 P4：失败也出总耗时行（读数不缺；判定/正文段在失败轮不可得 ⇒ '-'）
    probePoint('收束-总耗时', `判定=- 正文=- 合计=${elapsed()}ms`);
    return {
      ok: false,
      status: 'failed',
      reason: lastReason || '内容失败',
      attempts,
      requestId: requestId || null,
      elapsedMs: elapsed()
    };
  }

  /**
   * ★★V-22（TD-20261214-V22-HISTORY · 令 H-1/H-2/H-3/H-5）· **手动收束话入史** —— 只写历史，不落珠。
   *
   * ── 病（真机 REPORT-20261214-MANUALCLOSE-P4）────────────────────────────────────
   *   C-2「不落珠」被落成"跳过 `saveMemory` 整段"，而 `Dialogue`/`DialogueSnapshot` 的写入就长在那段里
   *   ⇒ 她收束话（真机 11 秒）只在现场一闪、**历史面板里没有这一条**（历史读口 = `Dialogue.find()`）。
   *
   * ── 药（H-1）────────────────────────────────────────────────────────────────
   *   **只写** `Dialogue.create`（一条）+ `DialogueSnapshot.create`（一条，带 `gameTime`）；
   *   **不碰** `chronicle-v2`、不调 `appendRound`、不改 `roundCount`（= 落史不落珠，V-23 另议落珠）。
   *   形状**借**自 `saveDialogue`（同文件内 `dialogueData` 与快照字段），但**不调用**它——`saveDialogue`
   *   还带初见珠/占位符拒绝/场景归一/11000 降级等封珠链外副作用，不是本令的写口。
   *
   * ── 幂等（H-2）──────────────────────────────────────────────────────────────
   *   键 = `clientMessageId = 'manual_seal_<requestId>'`（`requestId` = T-6 幂等键，同一次点击的三次尝试
   *   共用）。`models/dialogue.js:73-76` 有 `{saveId, clientMessageId}` **唯一 partial 索引**
   *   ⇒ **用索引去重**：直接 `Dialogue.create`，撞 `E11000`（同键已写）**视为幂等命中**、不再 insert
   *   （与 `findOneAndUpdate(upsert)` 等价的"无 pre-query 竞态"写法；与 `saveDialogue` 的 11000 降级同法）。
   *   快照 `_id = dialogue._id`（与 `saveDialogue` 同法）⇒ 重放/补写的快照天然只一条（撞 `_id` 即忽略）。
   *   ★旧客户端无 `requestId` ⇒ 不伪造稳定键，退化为一次性键（`manual_seal_legacy_…`）；此时"重放不重复"
   *   由外层封珠链保证（`/close` 已封 ⇒ W-7 不再跑收束轮）——本层不去重（如实登记）。
   *
   * ── 失败隔离（H-3）与探针（H-5）──────────────────────────────────────────────
   *   **绝不抛**：任何失败 ⇒ 返回 `false` + 探针 `手动收束-史 结果=败 原因=`，封珠照常。
   *   探针单行：`手动收束-史 档= 珠= 条= 结果= 原因=`——`珠=` 恒 **0**（本方法对 `chronicle-v2`
   *   零写，即"落史不落珠"的机读证据）；`条=` = 本次**新增**的 `Dialogue` 条数（1=新写 / 0=幂等命中）。
   *
   * @param {Object} p
   * @param {String} p.saveId 存档（`Dialogue` 历史隔离键；缺 ⇒ 不写、探针 `原因=no_saveId`）
   * @param {String|null} [p.gameId=null]
   * @param {String|null} [p.userId=null]
   * @param {String|null} [p.characterId=null] 主对话对象（scene 模式可为 null；条目里另带 characterId）
   * @param {String[]} [p.participants=[]] 本轮实际发言者
   * @param {String} [p.playerMessage=''] 收束轮的合成玩家输入（`MANUAL_SEAL_SYNTHETIC_MESSAGE`）
   * @param {Array} [p.aiResponse=[]] 收束轮条目（与前端上屏同形）
   * @param {String|null} [p.requestId=null] 幂等键（T-6）
   * @param {Object|null} [p.gameTime=null] 当前游戏时间（快照分组/历史年月日分组用）
   * @returns {Promise<Boolean>} 历史可用（新建或幂等命中）⇒ true；写失败 ⇒ false（**不抛**）
   */
  static async _writeManualSealHistory({
    saveId = null, gameId = null, userId = null, characterId = null,
    participants = [], playerMessage = '', aiResponse = [],
    requestId = null, gameTime = null
  } = {}) {
    const probeHistory = (line) => {
      try { require('../utils/probeLogger').probe('手动收束-史', line); } catch (_) { /* 埋点静默 */ }
    };
    const saveTag = String(saveId || '').slice(-8) || '-';
    try {
      if (!saveId) {
        probeHistory('档=- 珠=0 条=0 结果=败 原因=no_saveId');
        return false;
      }
      // H-2 幂等键：`manual_seal_<requestId>`（旧客户端无 requestId ⇒ 一次性键，见方法注释）
      const clientMessageId = (typeof requestId === 'string' && requestId.trim())
        ? `manual_seal_${requestId.trim()}`
        : `manual_seal_legacy_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      // 形状逐字借 `saveDialogue`（必填 userMessage/aiResponse 齐；其余可空）
      const dialogueData = {
        userMessage: playerMessage,
        aiResponse: Array.isArray(aiResponse) ? aiResponse : [],
        characterId: characterId || null,
        participants: Array.isArray(participants) ? participants : [],
        saveId,
        gameId: gameId || null,
        userId: userId || null,
        clientMessageId,
        createdAt: new Date()
      };
      let dialogue = null;
      let inserted = 0;
      try {
        dialogue = await Dialogue.create(dialogueData);
        inserted = 1;
      } catch (createErr) {
        if (createErr && createErr.code === 11000) {
          // 幂等命中（唯一索引已拦下重复）：取回已有文档，**不重复 insert**；快照补写仍幂等
          dialogue = await Dialogue.findOne({ saveId, clientMessageId }).lean();
          inserted = 0;
        } else {
          throw createErr;
        }
      }
      if (!dialogue || !dialogue._id) throw new Error('dialogue_missing');
      // 快照（带 gameTime）：`_id = dialogue._id` 与 `saveDialogue` 同法 ⇒ 撞 `_id` 唯一键即视为已写过
      try {
        const { DialogueSnapshot } = require('../models');
        await DialogueSnapshot.create({
          _id: dialogue._id,
          dialogueId: dialogue._id,
          saveId,
          gameId: gameId || null,
          userId: userId || null,
          userMessage: playerMessage,
          gameTime: gameTime || null,
          createdAt: dialogue.createdAt
        });
      } catch (snapErr) {
        if (!(snapErr && snapErr.code === 11000)) throw snapErr;
      }
      probeHistory(`档=${saveTag} 珠=0 条=${inserted} 结果=成 原因=-`);
      return true;
    } catch (err) {
      // H-3：写史失败**不阻断封珠**——只落探针如实报败（原因截断，防单行过长）
      probeHistory(`档=${saveTag} 珠=0 条=0 结果=败 原因=${String((err && err.message) || '未知').slice(0, 80)}`);
      return false;
    }
  }

  /**
   * ★★MEMORY-SEG P2 · Q-7 接缝（P3 R-2a/R-2b · 2026-12-13）：从 `buildPrompt` 产物收「她记得的事」
   * **实际渲染入选**的 entryId —— `generateResponse → saveMemory` 尾参透传的**唯一**取值点。
   *
   * 为什么抽成方法：把它做成**可 spyon 的接缝**，端到端锚可断言"`generateResponse` 真取到了 ids"，
   * 且撤掉 `generateResponse` 里那一行 ⇒ 锚红（P3 的 CF-glue：不许再出现"撤透传全绿"）。
   */
  static _memoryAnchorIdsOf(buildPromptResult) {
    return require('./memorySegmentService').collectEntryIdsFromBuildResult(buildPromptResult);
  }

  /**
   * 保存当前轮记忆珠子 + 精炼上一轮（v2.0 玩家珠串）
   *
   * ★V-19 P2b-2 件 b3（令 §六 b3）+ **补正 #2/#3（P3 F-2 / F-3）**：追加三个**链路透传**位置形参，
   *   一律排在**参数表末尾**（`directorMode` / `inviteIntent` 之后 —— 既有位置调用者语义**零漂移**）：
   *   · `stayIntent`（收束轮去留决断 · `stayMarker` 唯一形状 `{stay, reason, toSceneId}`）；
   *   · `stayCharacterId`（该决断的**主对话对象** = 既有主对话人 `characterId`；块本身不绑角色）；
   *   · `stayBlockStatus`（本轮块状态 `missing|parsed|bad|stripped|early`；段 2.7 探针 `块=` 的**单源**输入）。
   *   缺省全 null ⇒ 旧行为逐字（`DIALOGUE_STAY=off` / 非收束轮 / 无块）。
   *   **失败闸**：`stayIntent` 形状不合法（非对象 / `stay` 非 boolean）⇒ 当没有决断（fail-closed，不猜）。
   *
   * ★★MEMORY-SEG P2（Q-7 · 2026-12-13）：追加**链路透传**位置形参 `memoryAnchors`（同样排在**参数表末尾**）：
   *   本轮「她记得的事」实际入选的 entryId 数组（≤12）——由 `buildPrompt` 产物统一收口
   *   （`MemorySegmentService.collectEntryIdsFromBuildResult`）。缺省 null ⇒ **不写键、旧行为逐字**
   *   （open/append 内部各自只在非空时落 `metadata.memoryAnchors`）。
   */
  static async saveMemory(gameId, userMessage, aiResponse, userId = null, characterId = null, aiText = '', character = null, saveId = null, aiSettings = null, yaoProfile = null, celestial = null, observationField = null, vrc = null, presentCharacterIds = [], speakerIds = [], speakerCharacters = [], presentCharacters = [], thoughtsByCharId = {}, pendingDestination = null, monologues = [], directorMode = null, inviteIntent = null, stayIntent = null, stayCharacterId = null, stayBlockStatus = null, memoryAnchors = null, dialogueChain = null) {
    // #region debug-point A:saveMemory-start
    __dbgReport('A', 'dialogueService.js:saveMemory', 'saveMemory 入口', { gameId, saveId, userId, characterId, userMessage: userMessage.substring(0, 50) });
    // #endregion
    try {
      if (!gameId) {
        return;
      }

      // DC-02 FIX: 拒绝保存内容为系统占位符的"玩家消息"
      // 与 saveDialogue 一致：'continue'/'继续' 等不是玩家真实输入，
      // 不应写入 ChronicleV2 珠子污染经历召回。
      if (isSystemPlaceholder(userMessage)) {
        Logger.debug('[saveMemory] 跳过系统占位符消息:', userMessage);
        return;
      }

      // Phase 3 修复：如果 aiSettings 为空，从 UserAIConfig 解析
      let effectiveAISettings = aiSettings;
      if (!effectiveAISettings || !effectiveAISettings.apiKey) {
        const AIConfigResolver = require('../utils/aiConfigResolver');
        effectiveAISettings = await AIConfigResolver.getUserAISettings(userId, aiSettings);
        Logger.info('[saveMemory] 解析 AI 配置:', effectiveAISettings ? '已获取' : '未获取', 'userId:', userId);
      }

      const aiContent = aiResponse.map(part => {
        if (part.type === '默认描述者') return part.content;
        return `${part.type}：${part.content}`;
      }).join('\n');

      // 读取存档获取 worldState 与角色状态
      let worldState = null;
      let save = null;
      let characterStates = null;
      if (saveId) {
        try {
          const { UserSave } = require('../models');
          save = await UserSave.findById(saveId);
          worldState = save?.data?.worldState || null;
          characterStates = save?.data?.characterStates || null;
        } catch (e) {
          Logger.warn('[saveMemory] 读取 worldState 失败，使用默认时空:', e.message);
        }
      }

      // ═══════════════════════════════════════════════════════
      // P1-CB：对话辰珠展开态（开珠/续珠/封珠）
      // B2 模型：1 颗共享珠（ownerType='scene'）+ N 颗角色珠（ownerType='character'）
      // 一段对话 = 1 颗辰珠；每轮 = 辰内部 1 息；封顶 9 息。
      // ═══════════════════════════════════════════════════════
      let dialogueBead = null;
      try {
        // 使用 worldState 提取 spacetime（worldState 已从数据库重新读取，包含对话期间的 gameTime）
        let spacetime = this._extractSpacetimeFromWorldState(worldState);
        // BATCH-E E-4：旧码写**裸**地支 `'子'`，而兜底却是 `'子时'`（同行自相矛盾），
        // 与多数写入侧（`dialogueBeadService._hourName` 等）形状不一致 ⇒ 统一为带时。
        const hourName = require('../utils/hour-name').hourNameOf(spacetime.hour) || '子时';
        const finalSpacetime = { ...spacetime, hourName };

        const { sharedBead: existingShared } = await DialogueBeadService.findOpenDialogueBeads(gameId, saveId);
        if (!existingShared) {
          // 开珠：第一次进入对话或上一段已封珠
          // ═══════════════════════════════════════════════════════════════════════
          // ★★TD-20261214-XUZHU-P2C · **X-2**（令 §一 / Q4 定音）：玩家开口入口先判 **M-1 续珠（跨珠续场）**。
          //   · 判据单源 = `DialogueBeadService.resolveContinuation`（同档+同场景+直前已封+辰距≤2+在册交集+无移动/幕间）；
          //   · 命中 ⇒ 新珠带 `continuation`（上珠 entryId + 继承在册名单），由 `openDialogue` 落**新键**；
          //   · **不复活旧珠、不自动开珠**：仍是本次玩家开口才开一颗新珠（Q2：roundCount 从 0 起）；
          //   · 判据自身兜错：异常/不可判 ⇒ 当「新」（旧行为逐字，绝不阻断开珠）。
          //   · 探针 `续珠-判定` 在判据内打；辰距阈值复用读侧 `CONTINUITY_WINDOW_HOURS`（单口径）。
          // ═══════════════════════════════════════════════════════════════════════
          let continuation = null;
          try {
            const judged = await DialogueBeadService.resolveContinuation({
              gameId,
              saveId,
              sceneId: worldState?.currentLocation || '',
              gameTime: finalSpacetime,
              presentCharacterIds
            });
            if (judged && judged.ok) {
              continuation = {
                prevBeadId: judged.continuationOf,
                scopeCharacterIds: judged.inheritedCharacterIds,
                deltaChen: judged.deltaChen
              };
            }
          } catch (continuationErr) {
            Logger.warn('[ChronicleV2-P1] 续珠判定失败（按新珠处理，不阻断开珠）:', continuationErr && continuationErr.message);
          }
          const openResult = await DialogueBeadService.openDialogue({
            gameId,
            saveId,
            userId,
            spacetime: finalSpacetime,
            sceneId: worldState?.currentLocation || '',
            presentCharacters,
            observationField,
            userMessage,
            aiResponse,
            speakers: speakerIds.map(id => {
              const c = speakerCharacters.find(sc => String(sc._id || sc.id) === id);
              return { characterId: id, name: c?.characterName || c?.name || '' };
            }),
            celestial,
            vrc,
            // SPRINT-36-AITHOUGHT（TD-QMZ-003 P0）：思考层 thoughts 透传（开珠）
            thoughtsByCharId,
            // ★F-42 批7 · P1：导演链标记（由 generateResponse 已知 scriptwriterMode 显式传入；不猜）
            directorMode,
            // ★V-14 乙案 件3（令 §二 件3）：invite 意向透传（缺省 null ⇒ 旧回包/旧形状逐字不变）
            inviteIntent,
            // ★★MEMORY-SEG P2（Q-7）：本轮她记得的事入选 entryId（缺省 null ⇒ 不写键、旧形状逐字不变）
            memoryAnchors,
            // ★★V-19 P2c · X-3（additive 形参·**openDialogue 参数表末尾**）：续珠（跨珠续场）前因；
            //   缺省 null ⇒ 旧珠形状逐字不变（本链只在 M-1 命中时非 null）。
            continuation,
            // ★TD-20261226-GA1-OBSERVE：来源细分标（缺省 null ⇒ 旧形状不写键）
            dialogueChain
          });
          dialogueBead = openResult?.sharedBead || null;
          Logger.debug(`[ChronicleV2-P1] 对话辰珠开珠: ${dialogueBead?.entryId}`);
        } else {
          // 续珠：当前辰内部追加 1 息
          const appendResult = await DialogueBeadService.appendRound({
            gameId,
            saveId,
            userId,
            userMessage,
            aiResponse,
            speakers: speakerIds.map(id => {
              const c = speakerCharacters.find(sc => String(sc._id || sc.id) === id);
              return { characterId: id, name: c?.characterName || c?.name || '' };
            }),
            presentCharacters,
            // SPRINT-36-AITHOUGHT（TD-QMZ-003 P0）：思考层 thoughts 透传（续珠）
            thoughtsByCharId,
            // QMZ-20260811-004 闭环：9 息封顶自动封珠依赖此处透传 P2 提取的
            // pendingDestination（末轮去向）与 monologues（思考层独白摘要），
            // 否则 appendRound 内部自动 closeDialogue 时丢参、monologueRefs 全空。
            pendingDestination,
            monologues,
            // ★F-42 批7 · P1：导演链标记（续珠同落；由 generateResponse 显式传入）
            directorMode,
            // ★V-14 乙案 件3（令 §二 件3）：invite 意向透传（缺省 null ⇒ 旧形状逐字不变）
            inviteIntent,
            // ★V-19 P2b-2 件 b3（令 §六 b3 · 补正 #3）：收束轮去留决断 + 主对话对象 + 块状态透传
            //   （缺省 null ⇒ 旧路径逐字；开关开（缺省 on；kill 才 off）且本轮**真触发封珠**时才非 null）
            stayIntent,
            stayCharacterId,
            stayBlockStatus,
            // ★★MEMORY-SEG P2（Q-7）：本轮她记得的事入选 entryId（缺省 null ⇒ 不写键；跨轮并集在 appendRound 内算）
            memoryAnchors,
            // ★TD-20261226-GA1-OBSERVE：来源细分标（续珠同落；缺省 null ⇒ 旧形状不写键）
            dialogueChain
          });
          // ★★DIALOGSEAL-P2A · B-2（判例㉑ 单口径）：**不要只取 sharedEntryId**。
          //   9 息封顶自动封珠时 appendRound 返回 `{ ...closeRes, autoSealed:true }`（closeRes 已按
          //   B-1 形状①带 sharedEntryId/sealed/advanceResult）⇒ 这里把 sealed/autoSealed/advanceResult
          //   一并带下去：sealed = "本段已封"终态信号（:3126 判据链与前端退会话态都依赖它）；
          //   advanceResult = 封珠推进辰的账（不吞副作用结果）。
          dialogueBead = appendResult
            ? {
              entryId: appendResult.sharedEntryId || null,
              sealed: appendResult.sealed === true,
              autoSealed: appendResult.autoSealed === true,
              advanceResult: appendResult.advanceResult || null
            }
            : null;
          Logger.debug(`[ChronicleV2-P1] 对话辰珠续珠: ${appendResult?.sharedEntryId}, round=${appendResult?.roundCount}`);
        }
      } catch (chronicleErr) {
        Logger.warn('[ChronicleV2-P1] 对话辰珠写入失败:', chronicleErr.message);
      }

      // ═══════════════════════════════════════════════════════
      // 【代码留碑 · TD-YAOENGINE-E2（2026-08-21 雷定音）】A 门（玩家关键词门）已撤除
      //
      // 旧路径：detectHighEmotionalImpact 闸门 → 对话内即时 YaoExperienceService.recordYaoExperience
      //   产珠 + 存档级变爻 + 形相漂移（本段即上行 `detectHighEmotionalImpact`→`YaoExperienceService.recordYaoExperience` 旧链（原 :1653~1723·已撤除留碑），含 OBJ-04 应物查询与应物珠子激活）。
      // 新主链：封珠即凝 per-NPC 辰凝判定（dialogueBeadService._scheduleChenCondense → yaoVerdict）
      //   → _applyYaoVerdictDrift 写形相层（TD-YAOENGINE-E1/E2）。
      // 关键词原文仍经 segments 气血全文进入凝练素材（MASTER-YAOENGINE §〇 雷定音：
      //   C 为主、B 为素材、A 退位——退位≠删除，玩家行为原文天然在素材里）。
      // 连带挂账：OBJ-04 应物珠子创建原挂在 A 门闸内（高情感对话才激活应物交互珠）——
      //   随闸撤除该入口失效，恢复属应物线另批（已登记 TRACK-20260820-YAO）。
      // 灰度观测（★E2-3=A 雷定音）：detect 调用保留仅打观测针对照新旧口径，灰度期满后可再撤。
      // ═══════════════════════════════════════════════════════
      const isHighEmotional = this.detectHighEmotionalImpact(userMessage, aiText);
      try {
        const { probe } = require('../utils/probeLogger');
        probe('爻变-A门观测', `触发=${isHighEmotional} 角色=${characterId || '-'} 玩家消息=${String(userMessage).substring(0, 40)}`);
      } catch (_) { /* 埋点静默 */ }
      // 【SCENE-03 修复】记录场景珠子（ownerType='scene'），确保场景时间线被追踪
      if (worldState?.currentLocation && dialogueBead) {
        try {
          const chronicleService = require('./chronicleService');
          const sceneSpacetime = this._extractSpacetimeFromWorldState(worldState);
          const sceneHourName = require('../utils/hour-name').hourNameOf(sceneSpacetime.hour) || '子时';
          await chronicleService.recordSceneEvent({
            gameId,
            saveId: saveId || '',
            sceneId: worldState.currentLocation,
            eventType: 'event_trigger',
            summary: `场域应象：角色${character?.name || ''}在此留痕`,
            spacetime: { ...sceneSpacetime, hourName: sceneHourName },
            metadata: { triggerCharacter: characterId || '', triggerType: 'dialogue' },
            userId
          });
        } catch (sceneErr) {
          Logger.debug('[saveMemory] 场景珠子写入失败（非阻塞）:', sceneErr.message);
        }
      }

      // #region debug-point A:saveMemory-success
      __dbgReport('A', 'dialogueService.js:saveMemory', 'saveMemory 成功', { gameId, saveId, userId, dialogueBeadId: dialogueBead?.entryId || null, isHighEmotional });
      // #endregion
      Logger.debug(`[对话] 记忆已保存 (ChronicleV2:${dialogueBead?.entryId || '失败'})${isHighEmotional ? ' + 高情感' : ''}`);
      // ★★P3-E（K-4 真值信号）：本函数内部把所有异常都 catch 掉了 ⇒ 调用方只能靠**返回值**判
      //   "落库是否成功"。⇒ 成功返回 true **仅当对话辰珠真的写了 entryId**；skip（!gameId/占位符）
      //   仍在前面 `return;`（undefined）⇒ 不冒充成功。
      // ★★DIALOGSEAL-P2B · R-3（sealedSettled 失败态诚实化）：9 息封顶轮 sealed:true 但
      //   `advanceResult` 为空 = closeDialogue step4 的推进辰/写库异常被 `:1494-1496` 吞掉
      //   （保封珠不回滚）⇒ 封珠链**没有**完整落地。旧判据只看 entryId ⇒ 回包 sealedSettled:true
      //   ⇒ 前端把旧辰当新辰（甲案对表失效）。⇒ 此处如实判失败 + 留针；_settleSealRound 据此
      //   给出 `dialogueMeta.sealSettled:false`（回包 honesty；令 §二 R-3）。
      if (dialogueBead && dialogueBead.entryId && dialogueBead.sealed === true && !dialogueBead.advanceResult) {
        try {
          require('../utils/probeLogger').probe('封珠-回包-时序',
            `失败=是 原因=advance_not_settled 源=auto 档=${String(saveId || '').slice(-8)}`);
        } catch (_) { /* 埋点静默 */ }
        return false;
      }
      // ★★DIALOGSEAL-P2A · B-2（V-9 收口）：**已 sealed 的一轮必须判成功**——9 息封顶时 appendRound
      //   返回 closeRes（B-1 形状①已带 sharedEntryId）⇒ 上面 dialogueBead.entryId 有值 ⇒ 本式 true。
      //   旧实现里 closeRes 无 sharedEntryId ⇒ entryId 恒 undefined ⇒ 把"自动封珠成功"误判为
      //   "落库未成功"（前端收到失败、清意向；V-9/V-11 的共因之一）。
      return !!(dialogueBead && dialogueBead.entryId);
    } catch (error) {
      // #region debug-point A:saveMemory-error
      __dbgReport('A', 'dialogueService.js:saveMemory', 'saveMemory 异常', { gameId, saveId, userId, error: error.message, stack: error.stack?.substring(0, 500) });
      // #endregion
      Logger.error('保存记忆失败:', error);
      return false;   // ★P3-E：失败必须可被清口判据看见（旧实现 resolved undefined ⇒ 假绿）
    }
  }

  /**
   * 从 worldState 提取皇极时空坐标（ARC-01：8 维）
   */
  static _extractSpacetimeFromWorldState(worldState) {
    if (!worldState) {
      return { origin: 1, epoch: 1, cycle: 1, era: 1, year: 1, month: 1, day: 1, hour: 0 };
    }
    // 优先读取嵌套的 gameTime（时间推进后更新的结构），兼容旧格式
    const gt = worldState.gameTime || worldState;
    return {
      origin: gt.origin || worldState.origin || 1,
      epoch: gt.epoch || worldState.epoch || 1,
      cycle: gt.cycle || worldState.cycle || 1,
      era: gt.era || worldState.era || 1,
      year: gt.year || worldState.year || 1,
      month: gt.month || worldState.month || 1,
      day: gt.day || worldState.day || 1,
      hour: (gt.hour !== undefined ? gt.hour : null) ?? worldState.hour ?? 0,
      sceneId: worldState.currentLocation || ''
    };
  }

  /**
   * 检测高情感冲击内容
   */
  static detectHighEmotionalImpact(userMessage, aiText) {
    const emotionalKeywords = [
      '喜欢', '爱', '告白', '表白', '在一起',
      '孤独', '害怕', '童年', '创伤', '秘密',
      '信任', '失望', '心疼', '感动', '泪',
      '抱抱', '陪伴', '永远', '约定', '承诺'
    ];
    
    const fullText = (userMessage + ' ' + aiText).toLowerCase();
    const matchCount = emotionalKeywords.filter(kw => fullText.includes(kw)).length;
    
    // 匹配超过3个关键词或包含特定模式
    return matchCount >= 3 || 
           /(告白|喜欢你|爱你|抱抱)/.test(fullText);
  }

  /**
   * 保存对话历史
   */
  /**
   * BATCH F-1：对话的 `sceneId` 落库前**单点归一**为规范 slug（唯一形状）
   *
   * `utils/sceneRef.normalizeSceneRef` 是判别与反查的唯一来源；本方法只负责**留痕**。
   * 留痕（判例④「无据不判」/「降级必留痕」）：
   *   · `internal-id` ⇒ 埋点 `对话-场景ID口径`（说明"曾落内部 id·已归一"）
   *   · `unresolved`  ⇒ 埋点 `对话-场景ID无法解析`（保留原值，绝不静默改写/丢弃）
   *
   * @param {*} rawSceneId
   * @param {string} [gameId]
   * @returns {Promise<{sceneId: (string|null), changed: boolean, reason: string}>}
   */
  static async _normalizeDialogueSceneId(rawSceneId, gameId = null) {
    let ref;
    try {
      const { Scene } = require('../models');
      ref = await require('../utils/sceneRef').normalizeSceneRef(rawSceneId, { SceneModel: Scene, gameId });
    } catch (e) {
      // 模型不可用（如单测桩）⇒ 只做形状判定，绝不因归一失败而丢场景
      ref = await require('../utils/sceneRef').normalizeSceneRef(rawSceneId, {});
    }
    try {
      const { probe } = require('../utils/probeLogger');
      if (ref.reason === 'internal-id') {
        probe('对话-场景ID口径', `归一 ${String(rawSceneId)} ⇒ ${ref.sceneId}（旧形状=内部id）`);
      } else if (ref.reason === 'unresolved') {
        probe('对话-场景ID无法解析', `保留原值 ${String(rawSceneId)}（既非 slug 又查不到场景）`);
      }
    } catch (_) { /* 埋点静默 */ }
    return ref;
  }

  static async saveDialogue(userMessage, aiResponse, characterId, participants = [], saveId, gameId, userId, gameTime = null, clientMessageId = null, options = {}) {
    // #region debug-point A:saveDialogue-start
    __dbgReport('A', 'dialogueService.js:saveDialogue', 'saveDialogue 入口', { saveId, gameId, clientMessageId, userMessage: userMessage.substring(0, 50) });
    // #endregion
    try {
      // DC-02 FIX: 拒绝保存内容为系统占位符的"玩家消息"
      // 前端 generateDialogue() 在消息为空时会 fallback 为 'continue'，
      // 但这不是玩家真实输入，不应写入 Dialogue 表污染对话历史。
      if (isSystemPlaceholder(userMessage)) {
        Logger.debug('[saveDialogue] 跳过系统占位符消息:', userMessage);
        return;
      }

      // P1-F06 修复：写入 saveId / gameId / userId，使 /api/dialogue/history 能按存档隔离。
      // 旧数据因历史原因缺少这些字段，属于数据断层，不影响新数据。
      //
      // ★★BATCH F-1（雷 2026-09-17 定音「统一口径…避免出现死链」）：
      //   `sceneId` **单点归一为规范 slug**。此前不归一 ⇒ 部分路径落的是场景**内部 `_id`**（`scn_…`），
      //   而读侧 `_queryRawDialogue` 用 `query.sceneId = <slug>` 过滤 ⇒ 那些对话**被静默排除**（死链）。
      //   普查：生产库 961 条 = slug 426 / `scn_` 192（死链）/ 空 343（既定设计，不动）。
      const sceneRef = await this._normalizeDialogueSceneId(options.sceneId, gameId);
      const dialogueData = {
        userMessage,
        aiResponse,
        characterId: characterId || null,
        participants: participants || [],
        saveId: saveId || null,
        gameId: gameId || null,
        userId: userId || null,
        // TD-P39P2：场景归属（raw 段场景过滤键）——options 袋第 10 参，不加长位置参数链（DEBT-QMZ-011）
        sceneId: sceneRef.sceneId,
        clientMessageId: clientMessageId || null,
        createdAt: new Date()
      };

      // DC-01 P2-6: clientMessageId 幂等保存，使用 upsert 避免 findOne + create 竞态
      let dialogue;
      let isNew = false;
      if (clientMessageId && saveId) {
        try {
          // ★★N50 修正（TD-20260916-SNAPSHOT-FIX · 2026-09-16 雷定音）：改用 **`includeResultMetadata`**
          //   （mongoose 8 / driver 6 的**现行**选项名；`rawResult` 在本仓 mongoose **已被忽略**）。
          //   —— 旧写法 `{ upsert, new, rawResult: true }` 的后果（P0 逐行读 + P3 真库铁证）：
          //      mongoose 8 `lib/query.js` 的 `const doc = !includeResultMetadata ? res : res.value;`（原 :3634）
          //      （`rawResult` 在 query.js **零命中**，只剩 `insertMany` 语义）⇒ 返回的就是**文档本身**
          //      ⇒ `result.value === undefined` ⇒ `dialogue = undefined`、`isNew` **恒 true**
          //      ⇒ ①幂等早退分支变成**死分支** ②返回值恒 `undefined`
          //      ⇒ ③下面 `saveDialogue` 快照分支（原 :1985）**被静默跳过** ⇒ 前端历史 `gameTime` 恒 `null`（P1·用户可见）。
          //   实测（本仓 mongoose 8.22.1）：`includeResultMetadata: true`
          //      ⇒ `result.value` = 文档 · `result.lastErrorObject.updatedExisting` = 新建 false / 命中 true。
          const result = await Dialogue.findOneAndUpdate(
            { saveId, clientMessageId },
            { $setOnInsert: dialogueData },
            { upsert: true, new: true, includeResultMetadata: true }
          );
          dialogue = result.value;
          isNew = !result.lastErrorObject?.updatedExisting;
          // ★防御（**大声**而不是静默）：万一将来驱动/选项名再变，不许再"悄悄 undefined"
          if (!dialogue || !dialogue._id) {
            Logger.error('[saveDialogue] upsert 未返回文档（取值落空）——幂等早退/快照链路将失效:', {
              clientMessageId,
              hasValue: !!(result && result.value),
              hasLastErrorObject: !!(result && result.lastErrorObject)
            });
            try {
              const { probe } = require('../utils/probeLogger');
              probe('dialogue-upsert-shape-unexpected',
                `clientMessageId=${clientMessageId} value=${!!(result && result.value)} lastErrorObject=${!!(result && result.lastErrorObject)}`);
            } catch (_) { /* 埋点失败静默（埋点不是业务） */ }
          }
          if (!isNew) {
            Logger.info('[saveDialogue] clientMessageId 已存在，跳过重复保存:', clientMessageId);
            return dialogue;
          }
          Logger.debug('[saveDialogue] 对话已保存（upsert 新建）');
        } catch (error) {
          if (error.code === 11000) {
            Logger.info('[saveDialogue] clientMessageId 并发冲突，降级查找:', clientMessageId);
            return await Dialogue.findOne({ saveId, clientMessageId }).lean();
          }
          throw error;
        }
      } else {
        dialogue = await Dialogue.create(dialogueData);
        isNew = true;
        Logger.debug('对话已保存');
      }

      // P1: 异步创建快照，只保存 gameTime；失败不阻塞主流程（★但必须**响亮**·N50-S2）
      if (saveId && dialogue?._id) {
        try {
          const { DialogueSnapshot } = require('../models');
          await DialogueSnapshot.create({
            _id: dialogue._id,
            dialogueId: dialogue._id,
            saveId,
            gameId: gameId || null,
            userId: userId || null,
            userMessage,
            gameTime: gameTime || null,
            createdAt: dialogue.createdAt
          });
          Logger.debug('[saveDialogue] 对话快照已保存:', dialogue._id);
        } catch (snapError) {
          Logger.error('[saveDialogue] 保存对话快照失败（非阻塞）:', snapError.message);
          // ★N50-S2：快照失败 = **用户可见缺陷**（历史无时辰），不该只在日志里 ⇒ 补探针
          try {
            const { probe } = require('../utils/probeLogger');
            probe('dialogue-snapshot-fail', `dialogueId=${dialogue._id} saveId=${saveId} ${snapError.message}`);
          } catch (_) { /* 埋点失败静默 */ }
        }
      } else if (saveId && !(dialogue && dialogue._id)) {
        // ★N50 根因的"哨兵"：走到这里 = upsert 没给出文档 ⇒ **快照没写**（旧代码在此静默跳过）
        Logger.error('[saveDialogue] 跳过快照：对话文档无 _id（幂等取值异常）:', { clientMessageId, saveId });
        try {
          const { probe } = require('../utils/probeLogger');
          probe('dialogue-snapshot-skip', `clientMessageId=${clientMessageId} saveId=${saveId} reason=no-dialogue-id`);
        } catch (_) { /* 埋点失败静默 */ }
      }

      // #region debug-point A:saveDialogue-success
      __dbgReport('A', 'dialogueService.js:saveDialogue', 'saveDialogue 成功', { saveId, gameId, clientMessageId, dialogueId: dialogue?._id?.toString?.() || null, isNew });
      // #endregion

      // ★N-0 初见珠（2026-09-24 雷定音「继续」·INV-20260924-FIRSTMEET）：**新对话创建成功** ⇒
      //   对在场 NPC 逐个做初见判定（幂等·单写口在 firstMeetingService——判例㉑）。
      //   判据锚**在场**（对话发生）不锚**提及**（背景珠不算——陆苍雪误判案的教训·会典 90 §五）。
      //   失败不阻塞主流程（初见珠是增强不是义务·服务内已降级+留痕）。
      if (isNew && saveId && Array.isArray(participants) && participants.length) {
        try {
          const FirstMeeting = require('./firstMeetingService');
          // 场景名解析（用名非 ID）：sceneRef.sceneId 是归一 slug——解析失败静默回落（不挡初见珠）
          let sceneName = '';
          try {
            if (sceneRef && sceneRef.sceneId && gameId) {
              const SceneNameResolver = require('./sceneNameResolver');
              sceneName = await SceneNameResolver.resolve(gameId, sceneRef.sceneId) || '';
            }
          } catch (_) { /* 场景名解析失败静默（初见珠仍可落·只是无地名） */ }
          await FirstMeeting.recordFirstMeetings({
            gameId, saveId,
            npcIds: participants,
            spacetime: gameTime || undefined,
            sceneName,
            userMessage
          });
        } catch (fmErr) {
          Logger.warn('[saveDialogue] 初见珠判定失败（降级不阻塞）:', fmErr.message);
        }
      }
      return dialogue;
    } catch (error) {
      // #region debug-point A:saveDialogue-error
      __dbgReport('A', 'dialogueService.js:saveDialogue', 'saveDialogue 异常', { saveId, gameId, clientMessageId, error: error.message, stack: error.stack?.substring(0, 500) });
      // #endregion
      Logger.error('保存对话失败:', error);
      // 不抛出错误，避免影响主流程
    }
  }

  /**
   * 【已废弃 · 去数值化】DC-01
   *
   * 原功能：从 AI 文本中匹配 [FAVOR:+5]/[TRUST:+3]/[MOOD:开心] 格式并更新角色数值。
   * 大荒九丘核心哲学：关系变化不通过数值表达，而是通过 Chronicle V2 叙事化记录。
   * 自 2026-07-06 起，此方法不再被 generateResponse() 调用。
   * 仅保留方法体以记录历史逻辑，并为可能的外部调用者提供无副作用的兼容。
   *
   * @deprecated 自 2026-07-06 起废弃
   */
  static async updateCharacterStats(characterId, aiText) {
    // 【去数值化】不再更新角色好感度/信任度/心情数值
    // 关系演进完全交给 Chronicle V2 + 缘相标签
    Logger.debug('[updateCharacterStats] 已废弃（去数值化），跳过:', characterId);
    return;
  }

  /**
   * 【已废弃 · 去数值化】DC-01
   *
   * 原功能：使用解析出的 [FAVOR]/[TRUST]/[MOOD] 控制命令更新角色状态。
   * 大荒九丘核心哲学：关系变化不通过数值表达，而是通过 Chronicle V2 叙事化记录。
   * 自 2026-07-06 起，此方法不再被 generateResponse() 调用。
   * 仅保留方法体以记录历史逻辑（存档级 characterStates、触发事件判定与日程回写等）。
   *
   * @deprecated 自 2026-07-06 起废弃
   */
  static async updateCharacterStatsWithCommands(characterId, saveId, commands, dialogueContext = {}) {
    // 【去数值化】不再通过数值命令更新角色状态
    // 仅保留对话轮数的统计信息更新（不涉及 favor/trust 数值）
    try {
      if (!characterId) return;
      const Character = require('../models/character');
      const character = await Character.findById(characterId);
      if (!character) return;

      // 仅维护对话轮数统计（不涉及好感度/信任度数值）
      if (!character.stats) character.stats = {};
      character.stats.dialogueTurns = (character.stats.dialogueTurns || 0) + 1;
      await character.save();
      
      Logger.debug('[updateCharacterStatsWithCommands] 已废弃（去数值化），仅更新对话轮数:', characterId);
    } catch (error) {
      Logger.error('更新对话统计失败:', error);
    }
  }

  /**
   * P2-CB：从 AI 文本中轻量提取「接下来要去哪 / 做什么」意向。
   * 只返回自然语言 summary，sceneId/action 等结构化字段由调用方补全。
   * @param {String} aiText - AI 响应拼接后的文本
   * @param {String|null} currentSceneId - 当前场景，用于相对地点推理（预留）
   * @returns {Object|null} { summary } 或 null
   */
  static extractPendingDestination(aiText, currentSceneId = null) {
    if (!aiText) return null;
    // 轻量正则：匹配常见去向表达
    const patterns = [
      /(?:我|她|他|我们|咱们)(?:要|想|打算|决定|准备|先)(?:去|回|前往|到|来|赴|往)([^。，！？；]+)/,
      // OBS-20260811 P1：动作词开头移除单字「回」——「回应/回来」等词易被误判为去向
      // F-24（2026-10-25 雷真机·同族第四形态）：头部去掉「来」——「来…去」本质是趋向补语结构，
      //   不是"去某地"。真机原文（director-responses.log 2026-10-25T15:31）：
      //   「…往炭炉那边拨了拨灰，火苗舔上来一瞬又落回去。」旧模式把「来一瞬又落回**去**」抽成
      //   {summary:'一瞬又落回'} ⇒ 前端弹「银蕊：「一瞬又落回」」+ 同行邀请（玩家可见荒谬）。
      //   取舍（宁少抽、不抽错）：真"来我这里"极罕见；去掉「来」即根除本族。
      /(?:去|前往|到|赴|往)([^。，！？；]{2,20})(?:去|回|一趟|看看|办事|议事|练剑)/,
      /(?:先去|回|再去|顺路去|改去)([^。，！？；]+)/
    ];
    // OBS-20260811 P1（雷定音：立即热修）：拦截「回」字误命中的非去向表达。
    // 判据一：完整匹配串以回响/回忆/回答/回头等词开头（如「久久没有回响） （她的本命卦…」——
    // 「回」被误当作「回去」的「回」，截出「响） （她的本命卦微微震颤」残片入账本，
    // 并经 modelProvider [对话闭珠·去向] 污染后续 Prompt）。
    // 判据二：捕获内容含括号「）」「)」——动作描写残片特征（真实去向表达不含括号）。
    const NOISE_RE = /^(?:回响|回忆|回答|回头|回身|回应|回来|回转|回过|回望|回眸|回神|回想|回声|回音|回荡)/;
    // ★A-26（2026-10-22 真机）：成语/叠词「来来去去」「来来往往」会被第 2 条模式截成
    //   `{summary:'来去'}`（实测银蕊正文「这楼里来来去去的人…」）⇒ 前端弹出「银蕊：「来去」」。
    //   ★取舍：宁少抽、不抽错；整段匹配含叠词，或捕获只剩方向字，一律丢弃，回落日程。
    const MOVEMENT_IDIOM_RE = /来来去去|来来往往|走去走来|来来回回|去去来来/;
    const DIRECTION_ONLY_RE = /^[来去回往到赴]+$/;
    // ★★同族第四形态·2026-10-25 雷真机：趋向补语（舔上来…落回去／沉下去／掀起来…）不是去向。
    //   真机原文（director-responses.log 2026-10-25T15:31，逐字）：
    //   「（她说着，指尖从茶盏沿上收回来，往炭炉那边拨了拨灰，火苗舔上来一瞬又落回去。角落那桌的说话声又低下去一层，像被这半句轻轻按住了）」
    //   旧 pattern2（含「来」）抽成 {summary:'一瞬又落回'} ⇒ 前端弹「银蕊：「一瞬又落回」」（荒谬邀请）。
    //   ⇒ 判据四：整段匹配 m[0] 含趋向补语 ⇒ 弃。
    const TENDENCY_RE = /(?:上来|下去|起来|出去|进来|下来|上去|过来|回去|回来|起去)/;
    //   ⇒ 判据五：捕获串以「一/又/便/就/才/都/也/还/再/正/刚/把/被/让/从/向/往/这/那」开头 ⇒ 弃
    //     （这些是副词/介词/指示词开头，截出来是动作描写残片，不是地点名）。
    const ADVERB_HEAD_RE = /^(?:一|又|便|就|才|都|也|还|再|正|刚|把|被|让|从|向|往|这|那)/;
    // ★★同族第三形态（2026-09-17 雷实测抓获·主会话现场复现）：**复合动词里的「回」**。
    //   实测现场：AI 正文「雪狐从银蕊脚边抬了抬头，鼻尖抽动两下，又**伏回青砖上**。」
    //   ⇒ 第 3 条模式的裸「回」把它当去向 ⇒ `extractPendingDestination` 返回 `{summary:'青砖上'}`
    //   ⇒ **跟行弹窗**（`movement-dialog.js` `openMovementRespondDialog`）照设计渲染成
    //     「银蕊要走了 / 银蕊：「青砖上」/ 我跟你一起去…」⇒ 玩家看到"银蕊邀请我们去青砖上"（荒谬）。
    //   复现命令（当时原文）：把该档 AI 正文投给本函数 ⇒ `{"summary":"青砖上"}`（逐句命中恰 1 处）。
    //   ⇒ 判据三：**裸「回」必须由"去向引入语"领起**（我/我们/咱们/先/再/便/就/… 或干脆句首），
    //     否则它是复合动词的一部分（伏回/缩回/坠回/倒回/坐回…），不是"回去"的去向义。
    //   ★取舍（**宁少抽、不抽错**）：抽不到 ⇒ 只是不弹跟行入口（无副作用）；
    //     抽错了 ⇒ 弹出**荒谬邀请**（玩家可见）⇒ 故此处按"可疑即弃"处理。
    const BACK_LEADERS = ['我', '我们', '咱们', '咱', '她', '他', '你', '先', '再', '便', '就', '即', '遂', '乃', '又', '也', '仍', '还', '则', '于是', '然后'];
    /** 「回」是否由去向引入语领起（看它前面 1~2 个字） */
    const isBackLed = (text, idx) => {
      if (idx <= 0) return true;                        // 句首 ⇒ 视为去向引入
      const one = text.slice(idx - 1, idx);
      const two = text.slice(Math.max(0, idx - 2), idx);
      return BACK_LEADERS.includes(one) || BACK_LEADERS.includes(two);
    };
    for (const re of patterns) {
      const m = aiText.match(re);
      if (m && m[1]) {
        const raw = m[1].trim();
        // ★判据三：仅对"裸回"那条模式（pattern 第 3 条·源码里含裸 `回`）施加"领起语"要求
        const isBareBack = re === patterns[2] && !/先去|再去|顺路去|改去/.test(m[0]);
        const ledOk = !isBareBack || isBackLed(aiText, m.index);
        if (
          raw.length >= 2 &&
          !NOISE_RE.test(m[0]) &&
          !MOVEMENT_IDIOM_RE.test(m[0]) &&
          !TENDENCY_RE.test(m[0]) &&
          !ADVERB_HEAD_RE.test(raw) &&
          !DIRECTION_ONLY_RE.test(raw) &&
          !raw.includes('）') &&
          !raw.includes(')') &&
          ledOk
        ) {
          return { summary: raw };
        }
      }
    }
    return null;
  }

  /**
   * P2-CB：提取角色独白摘要。
   * QMZ-20260811-004（2026-08-11）：优先用思考层 thoughts.present 生成——
   * 实测导演/单人 AI 文本内心均为括号旁白式（「（她顿了顿。风天小畜…）」），
   * 原「暗忖/心想/心道」关键词模式恒空（银蕊/林婉封珠 monologueRefs 全空）。
   * thoughts 是每息真实内心（第一人称），比正则可靠；无 thoughts 时回退关键词正则。
   * @param {String} aiText
   * @param {Array} presentCharacters - 在场角色列表，用于按名字归属
   * @param {Object|null} thoughtsByCharId - { characterId: thoughts }，思考层内心
   * @returns {Array<{characterId, summary}>}
   */
  static extractMonologues(aiText, presentCharacters = [], thoughtsByCharId = null) {
    if (!aiText || !presentCharacters.length) return [];
    const results = [];

    // 优先：思考层内心（thoughts.present）→ 真实独白摘要
    if (thoughtsByCharId) {
      for (const c of presentCharacters) {
        const charId = String(c._id || c.id || '');
        const th = thoughtsByCharId[charId];
        if (!charId || !th?.present) continue;
        results.push({
          characterId: charId,
          summary: `${c.name || '角色'}此刻：${th.present.substring(0, 80)}`
        });
      }
    }
    if (results.length) return results; // thoughts 命中即返回，不叠加正则避免重复

    // 回退：关键词模式（存量无 thoughts 场景）
    // 按名字长度降序，避免短名匹配到长名内部
    const sortedChars = [...presentCharacters].sort((a, b) => (b.name?.length || 0) - (a.name?.length || 0));
    const patterns = [
      /([^。，！？；\n]{2,8})(?:暗忖|心想|心道|默念|暗自|思忖|自语|低语)[:：]?([^。，！？；\n]{3,80})/g
    ];
    for (const re of patterns) {
      let match;
      while ((match = re.exec(aiText)) !== null) {
        const prefix = match[1].trim();
        const content = match[2].trim();
        // 按 prefix 找角色
        const char = sortedChars.find(c =>
          prefix.includes(c.name) || c.name.includes(prefix)
        );
        if (char) {
          results.push({
            characterId: String(char._id || char.id),
            summary: `${char.name}${prefix.includes('暗忖') ? '暗忖' : '心想'}：${content}`
          });
        }
      }
    }
    return results;
  }

  /**
   * P2-CB：resolve 封珠时的 pendingDestination。
   * 优先级：AI 提取 > schedule fallback > null
   * @param {Object} options
   * @param {String} options.aiText - 末轮 AI 文本
   * @param {String} options.characterId - 当前对话主角（用于查 schedule）
   * @param {String} options.gameId
   * @param {String} options.saveId
   * @param {Object} options.gameTime - 当前游戏时间
   * @param {String} options.currentSceneId
   * @returns {Promise<Object|null>}
   */
  /**
   * ★S2 乙（2026-10-26）· 去向文本 → 唯一 sceneId 反查（仅限同聚落/parentSettlement 内）。
   *   · 范围：当前场景的 parentSettlement（缺则 parentRef）内场景，防跨城同名；
   *   · 匹配：中文名完全等/包含/被包含；或去掉方位后缀（里/中/内/上/下/边/外…）后的词尾匹配；
   *   · 多命中 ⇒ 不用（宁不弹）；无命中 ⇒ null。
   * @returns {Promise<{sceneId:string|null, reason?:string}>}
   */
  static async _resolveDestinationSceneId(text, { gameId, currentSceneId } = {}) {
    const raw = String(text || '').replace(/[「」『』“”"]/g, '').replace(/[吧呀啊呢啦嘛哦]/g, '').trim();
    if (!raw) return { sceneId: null, reason: 'no-scene' };
    try {
      const { Scene } = require('../models');
      const current = currentSceneId ? await Scene.findOne({ sceneId: currentSceneId }).lean() : null;
      const settlement = (current && (current.parentSettlement || current.parentRef)) || '';
      const q = {};
      if (gameId) q.gameId = gameId;
      if (settlement) {
        q.$or = [{ parentSettlement: settlement }, { parentRef: settlement }, { sceneId: settlement }];
        if (current && current.parentRef) q.$or.push({ parentRef: current.parentRef });
      } else if (current && current.parentRef) {
        q.parentRef = current.parentRef;
      }
      const scenes = await Scene.find(q).select('sceneId sceneName depth').lean();
      // ★甲案第 2 件（候选池补一跳子房间 + 按 sceneId 去重合并）：
      //   原 q 只查「聚落/当前父级直属一层」——漏了①当前建筑自身子房间（q 查的是父级，非 current.sceneId）
      //   ②隔一层的房间（如洗剑池 `…/luoxing/xijianchi` → 宗主大殿 `…/luoxing/zongmendadian/zongzhudadian`）。
      //   补查这些一级节点的下级 `parentRef`（含 current 自身，只要 current 在 q 内即自动带上它的子房间），
      //   并按 sceneId 去重，防两次查询重叠或测试桩重复返回导致假 multi-match。
      const sceneMap = new Map();
      for (const s of (Array.isArray(scenes) ? scenes : [])) {
        if (s && s.sceneId && !sceneMap.has(String(s.sceneId))) sceneMap.set(String(s.sceneId), s);
      }
      if (sceneMap.size > 0) {
        try {
          const childQ = { ...(gameId ? { gameId } : {}), parentRef: { $in: [...sceneMap.keys()] } };
          const childScenes = await Scene.find(childQ).select('sceneId sceneName depth').lean();
          for (const s of (Array.isArray(childScenes) ? childScenes : [])) {
            if (s && s.sceneId && !sceneMap.has(String(s.sceneId))) sceneMap.set(String(s.sceneId), s);
          }
        } catch (_) { /* 第二跳失败不致命：仍用第一跳候选 */ }
      }
      // ★★D-6 · M6（TD-20261026-D6 / P1.5-20261027）：**候选集先滤地点**（域不是目的地）。
      //   ★P1.5 判据：`depth>=4`（与 `SceneTopologyService.isStandableDepth` 同源；d1–3=域）。
      //   ★测试桩兼容：既有 S2 套件 mock 的 Scene 文档无 depth ⇒ 视作地点（不滤），
      //     生产模型恒有 depth（88/88 已验证）。
      const SceneTopologyService = require('./sceneTopologyService');
      const candidateScenes = [...sceneMap.values()].filter(Boolean);
      const placeIdSet = new Set(candidateScenes
        .filter(s => s.sceneId && (!Number.isInteger(s.depth) || SceneTopologyService.isStandableDepth(s.depth)))
        .map(s => s.sceneId));
      const strip = raw.replace(/(那边|这边|这里|那里|里面|里头|里|中|内|上|下|边|外|处)$/g, '');
      const hit = [];
      const exactHit = [];
      let domainNameHit = false;
      for (const s of candidateScenes) {
        if (!s || !s.sceneId) continue;
        const n = String((s && s.sceneName) || '').trim();
        if (!n) continue;
        if (n === raw && placeIdSet.has(s.sceneId)) exactHit.push(String(s.sceneId));
        const byName = n === raw || n.includes(raw) || raw.includes(n);
        const bySuffix = strip && strip.length >= 1 && n.endsWith(strip);
        if (!byName && !bySuffix) continue;
        if (placeIdSet.has(s.sceneId)) hit.push(String(s.sceneId));
        else domainNameHit = true;              // ★D-6：名字命中但那是"域"（depth<4）⇒ 记 domain，不选
      }
      // ★甲案第 2 件（唯一精确同名优先）：双向 includes 会让全名被子建筑/父建筑同时命中
      //   （如 `野味轩·一楼大堂` 被 `raw.includes('野味轩')` 拖入父建筑 ⇒ 假 multi-match）。
      //   若地点候选里恰有 1 个 `sceneName === raw` 的精确同名地点 ⇒ 直接取它；无精确同名时维持原 fail-closed。
      const uniqueExact = [...new Set(exactHit)];
      if (uniqueExact.length === 1) return { sceneId: uniqueExact[0] };
      // ★甲案第 2 件补（真实库消歧实测）：同一聚落下常有多家酒楼各有「一楼大堂」（野味轩·一楼大堂、
      //   闻香识味楼·一楼大堂等）。短名多命中且无唯一精确同名时，若当前场景自身或当前建筑内部
      //   恰有 1 个命中（sceneId===current.sceneId 或以 `current.sceneId + '/'` 为前缀），优先取本建筑内这个，
      //   不在多酒楼之间跨店瞎选；本建筑内 0 个或多个 ⇒ 维持 fail-closed（multi-match / no-scene）。
      const uniqueHitIds = [...new Set(hit)];
      if (uniqueHitIds.length > 1 && current && current.sceneId) {
        const selfId = String(current.sceneId);
        const localHits = uniqueHitIds.filter(id => id === selfId || id.startsWith(selfId + '/'));
        if (localHits.length === 1) return { sceneId: localHits[0] };
      }
      if (hit.length === 1) return { sceneId: hit[0] };
      if (hit.length > 1) return { sceneId: null, reason: 'multi-match' };
      if (domainNameHit) return { sceneId: null, reason: 'domain' };
      return { sceneId: null, reason: 'no-scene' };
    } catch (e) {
      Logger.warn('[resolvePendingDestination] 场景反查失败（按 no-scene 不弹）:', e.message);
      return { sceneId: null, reason: 'no-scene' };
    }
  }

  /**
   * ★TD-20270102-CLOSING-FREE-INPUT（方案甲 · 纯只读、零 AI、零写库）：
   * 从玩家自由结束输入中识别「明确想去某异地」的地名候选并复用 `_resolveDestinationSceneId` 反查。
   * 纪律（宁缺毋滥）：
   *  · 只有候选反查后**恰好命中 1 个不同且 ≠ 当前场景**的真实 sceneId 才 `matched:true`；
   *  · 提取到明确地名候选但未唯一命中 ⇒ `ambiguousPlace` 非空（前端明示玩家「未确认目的地，不自动移动」）；
   *  · 纯动作/纯道别或仅回当前所在房间 ⇒ `ambiguousPlace: ''`（普通原地收束，不报歧义）。
   */
  static async resolveClosingFreeDestination(freeText, { gameId = null, currentSceneId = null } = {}) {
    const rawInput = String(freeText || '').trim();
    const emptyOut = { matched: false, sceneId: null, sceneName: '', extractedPlace: '', ambiguousPlace: '' };
    if (!rawInput) return emptyOut;

    let text = rawInput.replace(/^[（(\s]+|[）)\s]+$/g, '').replace(/[「」『』“”"']/g, '').trim();
    // 先遮蔽非去向复合词（回头/回想/回应等），防止裸「回」把动作残片当地名
    text = text.replace(/回头|回想|回忆|回应|回来|回答|回信|回话/g, ' ');
    const candSet = [];
    const re = /(?:返回|回到|回|去|前往|赴)([^，,。！？；、\s（）()]{1,15})/g;
    let m = null;
    while ((m = re.exec(text)) !== null) {
      const seg = String(m[1] || '').trim();
      if (!seg) continue;
      // 防动作残片首字（注意「一楼/一号厅」的「一」是数词地名，不作单字排除，只排「一下/一阵」等量词残片）
      if (/^(?:一下|一阵|一会儿|又|便|就|才|都|也|还|再|正|刚|把|被|让|从|向|往|这|那|了)/.test(seg)) continue;
      const core = seg.replace(/(?:休息|看看|瞧瞧|办事|练剑|议事|打坐|一趟|一下|那边|这边|片刻)$/, '').trim();
      for (const c of [core, seg]) {
        const t = String(c || '').trim();
        if (t.length >= 2 && !candSet.includes(t)) candSet.push(t);
      }
    }
    if (!candSet.length) return emptyOut;

    const firstCandidate = candSet[0];
    const hitSceneIds = new Set();
    for (const cand of candSet) {
      try {
        // ★用类名直调不依赖 this：防外部解构函数裸调导致 this 丢失被 catch 吞成 0 命中
        const r = await DialogueService._resolveDestinationSceneId(cand, { gameId, currentSceneId });
        if (r && r.sceneId) hitSceneIds.add(String(r.sceneId));
      } catch (_) { /* 单项反查失败跳过 */ }
    }
    const curId = currentSceneId == null ? '' : String(currentSceneId);
    const otherIds = [...hitSceneIds].filter(id => !curId || id !== curId);

    if (otherIds.length === 1 && hitSceneIds.size === 1) {
      const sceneId = otherIds[0];
      // ★TD-20270102-CLOSING-FREE-INPUT 在线回归修复：绝不用 `SNR.resolveSync(...) || await SNR.resolve(...)`——
      //   sceneNameResolver.resolveSync 冷缓存返回真值兜底串「某处」，会把异步查库的 resolve() 永远短路掉！
      //   先直读 Scene 表 sceneName（本就在 scenes 里匹配出来的 sceneId，单查一次最稳），再回退异步 SNR.resolve，
      //   且显式排除「某处」，最终回退玩家原文候选词 firstCandidate（绝不向确认卡吐「某处」或拼音 sceneId）。
      let sceneName = '';
      try {
        const { Scene } = require('../models');
        const qScene = { sceneId };
        if (gameId) qScene.gameId = gameId;
        let doc = await Scene.findOne(qScene).lean();
        if (!doc || !doc.sceneName) doc = await Scene.findOne({ sceneId }).lean();
        sceneName = String(doc && doc.sceneName || '').trim();
      } catch (_) { sceneName = ''; }
      if (!sceneName || sceneName === '某处') {
        try {
          const SNR = require('./sceneNameResolver');
          const nm = String(await SNR.resolve(gameId, sceneId) || '').trim();
          if (nm && nm !== '某处') sceneName = nm;
        } catch (_) {}
      }
      if (!sceneName || sceneName === '某处') sceneName = firstCandidate;
      return { matched: true, sceneId, sceneName, extractedPlace: firstCandidate, ambiguousPlace: '' };
    }
    const onlyCurrent = hitSceneIds.size > 0 && otherIds.length === 0;
    return {
      matched: false,
      sceneId: null,
      sceneName: '',
      extractedPlace: firstCandidate,
      ambiguousPlace: onlyCurrent ? '' : firstCandidate,
      ...(onlyCurrent ? { sameAsCurrent: true } : {})
    };
  }

  /**
   * ★★V-27 K-2（`TD-20261214-V27-INVITEREG`）：`邀请-一致` 探针的**唯一接缝**（纯探测；只检测不纠正）。
   *
   * 行格式：`邀请-一致 判定=有块|缺块|无 正文倾向=邀约|非邀约|未知 结果=一致|缺块|正文无`
   *   · 输入 = `inviteMarker.extract(aiResponse)` 的 `blockStatus` + `cleanText`（已剥块正文）；
   *   · 判定/倾向/结果全部单源在 `inviteJudgeService.evaluateHerInviteConsistency`（词表不进 prompt/判定/正文）；
   *   · 本方法只负责打针；**不改** inviteExtract / inviteIntent / 正文，也不建任何数据；
   *   · 埋点失败静默，绝不阻断主链；调用点在 `InviteMarker.isEnabled()` 闸内（off ⇒ 无此针）。
   *
   * @param {{blockStatus:String, cleanText:String}|null} inviteExtract
   * @returns {Object|null} 读数（无输入/异常 ⇒ null）
   */
  static _reportHerInviteConsistency(inviteExtract) {
    try {
      if (!inviteExtract || typeof inviteExtract !== 'object') return null;
      const consistency = require('./inviteJudgeService').evaluateHerInviteConsistency({
        blockStatus: inviteExtract.blockStatus,
        text: inviteExtract.cleanText
      });
      require('../utils/probeLogger').probe('邀请-一致',
        `判定=${consistency.judgment} 正文倾向=${consistency.leaning} 结果=${consistency.verdict}`);
      return consistency;
    } catch (_) { /* 埋点静默：探针不是业务 */ return null; }
  }

  /**
   * ★V-14 P3 W-3（令 `TD-20261213-V14-P3` §一 W-3 · D-b / D-c）：**邀请目的地反查**。
   *
   * 病（地基 `INV-20261213-SPACE-FOUNDATION` §四 4.3/4.4）：AI 拿到的名册**只有中文名、没有 id**
   *   （`107:190` 只给名）⇒ 它只能把 `sceneId` 写 null 或猜；而 `invite.sceneId:null` 兑现时被当
   *   "她现在的位置" ⇒ 同场空操作。根治：**AI 只给地名原文（`toSceneName`），id 由程序反查**。
   *
   * 判据（单源 = 既有 S2 唯一翻译口 `_resolveDestinationSceneId`，**不扩不复制**；D-c）：
   *   · 唯一命中 ⇒ 填 `invite.sceneId`（`unresolved:false`）；
   *   · 多命 / 无命 / 域名 ⇒ `invite.unresolved=true` + `invite.resolveReason='no-scene'`（令 W-3 逐字）；
   *     细分（多命/域名/无命）只进探针 `结果=`，不另立第二套字段。
   *   ★**D-b 不放宽（lead 2026-12-13 18:2x 裁·P3 补正）**：`toSceneName` 非空 ⇒ **无条件反查**，
   *     AI 直给的 `sceneId` **不采信** —— 命中用命中 id；未中 ⇒ `unresolved`，**绝不回落到 AI id**。
   *     （旧实现「sceneId 非空即早退」等于让 AI 的 id 先于程序反查生效，已撤。）
   *   ★**不碰 `_resolveDestinationSceneId` 本体**（令 §四"不碰"）：本方法只调用。
   *   ★**不从 `reason` 正文抽地名**（令 §六）：输入只有 `toSceneName` 字段。
   *   ★**空值三分类（令 §二 唯一判据）在这里的分工**：
   *     ① 键缺（老数据）/ ② 跟着走：**无 `toSceneName` 才走旧路**——`sceneId` 有则用、null 则跟着走
   *        （老注入样本，P3-7）；有 `toSceneName` ⇒ ③ 反查，不看 AI 的 `sceneId`；
   *     ③ 有地名未解析：**只有这一档**打 `unresolved`（⇒ W-4 不合成 / W-5 不建幕间）。
   *   ★老注入样本（`sceneId` 直给、**无** `toSceneName`）⇒ 原样返回，逐字旧路（P3-7）。
   *
   * 探针（令 W-3/W-6，单行）：`邀请-反查 档= 珠= 角色= 地名= 结果=命中|多命|无命|域名 场景=`
   *   · `珠=` 恒 `-`：此刻本场共享珠尚未建立（反查发生在解析侧，早于 `saveMemory`）；
   *   · 开关 `DIALOGUE_INVITE=off` ⇒ 本方法**原样返回、不查库、不打针**（P3-8；调用点也在开关闸内，双保险）。
   *
   * @param {Object|null} invite 解析出的 invite（`{characterId, sceneId, toSceneName, reason}`）
   * @param {Object} p
   * @param {String} [p.gameId]
   * @param {String} [p.saveId] 只用于探针 `档=`
   * @param {String} [p.currentSceneId] 反查的聚落边界基准（同 S2）
   * @returns {Promise<Object|null>} 同一 invite 对象（就地补 sceneId/unresolved）；无 invite ⇒ null
   */
  static async _resolveInviteDestination(invite, { gameId, saveId, currentSceneId } = {}) {
    if (!invite || typeof invite !== 'object') return invite || null;
    let inviteOn = false;
    try { inviteOn = require('./inviteMarker').isEnabled(); } catch (_) { inviteOn = false; }
    if (!inviteOn) return invite;                                  // off ⇒ 不反查、不打针（旧行为逐字）
    // ★★P3 补正（lead 2026-12-13 18:2x 裁「D-b 不放宽」）：
    //   ① `toSceneName` 非空 ⇒ **无条件反查**（无论 AI 是否给了 sceneId）；AI 的 id **不采信**
    //      （命中 ⇒ 用命中 id；未中 ⇒ unresolved，**绝不回落到 AI id**）；
    //   ② `toSceneName` 空 ⇒ 才看 `sceneId`（老样本/注入兼容：有则旧路、null 则②跟着走）。
    const name = invite.toSceneName == null ? '' : String(invite.toSceneName).trim();
    if (!name) return invite;                                      // ②/①：无地名 ⇒ 旧行为（不改 id、不猜）
    if (invite.sceneId != null) invite.sceneId = null;             // D-b：有地名时 AI 给的 id 一律不采信
    let match = null;
    try {
      match = await this._resolveDestinationSceneId(name, { gameId, currentSceneId });
    } catch (_) {
      match = null;                                                // 反查异常 ⇒ 按"无命"fail-closed
    }
    const hit = match && match.sceneId ? String(match.sceneId) : null;
    const reason = (match && match.reason) || (hit ? '' : 'no-scene');
    const resultLabel = hit ? '命中'
      : (reason === 'multi-match' ? '多命' : (reason === 'domain' ? '域名' : '无命'));
    try {
      require('../utils/probeLogger').probe('邀请-反查',
        `档=${String(saveId || '').slice(-8)} 珠=- 角色=${String(invite.characterId || '-')}`
        + ` 地名=${name} 结果=${resultLabel} 场景=${hit || '-'}`);
    } catch (_) { /* 埋点静默 */ }
    if (hit) {
      invite.sceneId = hit;
      invite.unresolved = false;
      return invite;
    }
    invite.unresolved = true;
    invite.resolveReason = 'no-scene';
    return invite;
  }

  static async resolvePendingDestination({ aiText, characterId, gameId, saveId, gameTime, currentSceneId }) {
    // ★S2 乙（2026-10-26）· 口径纠正：日程 fallback 不再单独触发弹层；
    //   sceneId 只能来自 AI 文本反查（同聚落内唯一命中）。不弹时写 probe（不许静默）。
    const _noPopup = (reason, extra) => {
      try {
        const { probe } = require('../utils/probeLogger');
        probe('S2-去向-不弹', '原因=' + reason + ' 档=' + String(saveId || '').slice(-8)
          + ' 文本=' + String((extra && extra.text) || '').slice(0, 20));
      } catch (_) { /* 埋点静默 */ }
      return null;
    };
    // 1) AI 提取（唯一触发源）
    const extracted = this.extractPendingDestination(aiText, currentSceneId);
    if (!extracted?.summary) return _noPopup('no-text', { text: '' });
    // 2) 文本 → 唯一场景（同聚落内；多命中/无命均不弹）
    const match = await this._resolveDestinationSceneId(extracted.summary, { gameId, currentSceneId });
    if (!match || !match.sceneId) return _noPopup(match && match.reason ? match.reason : 'no-scene', { text: extracted.summary });
    // 3) 等于当前场景 ⇒ 不弹（既有底线）
    if (currentSceneId && String(match.sceneId) === String(currentSceneId)) return _noPopup('same-scene', { text: extracted.summary });
    // 4) 日程只补 action 文案，不再提供 sceneId / 不再触发
    let schedAction = null;
    if (characterId && gameId && saveId && gameTime) {
      try {
        const sched = await ScheduleService.queryNextHourSchedule({ characterId, gameId, saveId, gameTime });
        schedAction = (sched && sched.action) || null;
      } catch (_) { schedAction = null; }
    }
    return {
      sceneId: String(match.sceneId),
      action: schedAction,
      targetCharacterId: null,
      characterId: characterId || null,             // ★A-21：意向归属（多 NPC 同场不再猜）
      summary: extracted.summary,                 // ★保留抽取措辞（甲不再展示；schema/日志兼容）
      source: 'ai'
    };
  }
  /**
   * 获取对话历史
   *
   * ★★TD-20260930-READPORT（2026-09-30 · 小地道）：**补 `saveId` 收口**。
   *   改前：`Dialogue.find()` **无任何过滤** ⇒ 这是一处"注册在册、无 `saveId` 收口"的**死读口**
   *   （调用点 0 · 见 `docs/运志/TD-20260930-D0PREP_待删清单与干跑报告.md` §反证据二 D-1）：
   *   全表拉取 ⇒ 一旦被接线（或上游 `saveId` 守卫放宽），孤儿档/别档对话**当场可达**。
   *   改后：**照同族读口收口**（`routes/dialogue.js:147` `const query = { saveId }` ·
   *   `:148` `if (gameId) query.gameId = gameId;` 同一成法）——
   *   **给了 `saveId` ⇒ 只读该档**；★**不传 ⇒ 逐字回旧行为**（可选参数 + 缺省不写 query 条件）。
   *
   * @param {Number} [limit=50] 最大返回条数
   * @param {String} [saveId] ★可选：存档 ID。**不传 ⇒ 不过滤**（兼容既有调用方；既有调用点见回执 §调用点逐个判定）
   */
  static async getHistory(limit = 50, saveId) {
    try {
      let history;
      const query = {};
      if (saveId) query.saveId = saveId;              // ★收口承重行（同族成法：可选 ⇒ 缺省不写）
      history = await Dialogue.find(query)
        .populate('characterId', 'name')
        .sort({ createdAt: -1 })
        .limit(limit);
      return history;
    } catch (error) {
      Logger.error('获取对话历史失败:', error);
      return [];
    }
  }
}

// ★★MANUALCLOSE（T-1~T-4/T-8）：收束轮超时/重试的**运行期可读常量**（生产值；测试可临时覆盖，
//   不许走 env——会典 80 §八.10：能力开关不进部署层）。
DialogueService.MANUAL_SEAL_ROUND_TIMEOUT_MS = MANUAL_SEAL_ROUND_TIMEOUT_MS;   // T-1：30s
DialogueService.MANUAL_SEAL_RETRY_BACKOFF_MS = MANUAL_SEAL_RETRY_BACKOFF_MS;   // T-2：800/1600ms
DialogueService.MANUAL_SEAL_MAX_ATTEMPTS = MANUAL_SEAL_MAX_ATTEMPTS;           // T-2：3
DialogueService.MANUAL_SEAL_CONTENT_MAX_ATTEMPTS = MANUAL_SEAL_CONTENT_MAX_ATTEMPTS; // T-2：2
/** 手动封珠的合成玩家输入（锚可 grep；唯一出处；★★B3 起 = 中性默认句「（话头落定，不再追问）」） */
DialogueService.MANUAL_SEAL_SYNTHETIC_MESSAGE = MANUAL_SEAL_SYNTHETIC_MESSAGE;
/** ★★B3-7：kill 回旧行为时的旧默认句「（起身，准备离开）」（只由本常量引用；锚可 grep） */
DialogueService.MANUAL_SEAL_LEGACY_SYNTHETIC_MESSAGE = MANUAL_SEAL_LEGACY_SYNTHETIC_MESSAGE;
/** ★V-23：兜底封珠的合成旁白（锚可 grep；唯一出处；定时器经 `DialogueService` 取用；★★B3 起不可改） */
DialogueService.TIMEOUT_SEAL_SYNTHETIC_MESSAGE = TIMEOUT_SEAL_SYNTHETIC_MESSAGE;
/** ★V-25 W-5：玩家邀她同行的合成输入（锚可 grep；唯一出处；仅 `playerInvite` 合法时用；B3 起可改） */
DialogueService.PLAYER_INVITE_SYNTHETIC_MESSAGE = PLAYER_INVITE_SYNTHETIC_MESSAGE;
/** ★★B3-8：结束动作能力常量（缺省 on；一行回滚）与唯一 env kill 口（只关） */
DialogueService.DIALOGUE_CLOSING_ACTION = DIALOGUE_CLOSING_ACTION;
DialogueService.CLOSING_ACTION_ENV_KILL = CLOSING_ACTION_ENV_KILL;
/** ★★B3 B-5：自定义动作句上限与后端校验/选句单源（锚/测试可直调） */
DialogueService.MAX_CLOSING_ACTION_LEN = MAX_CLOSING_ACTION_LEN;
DialogueService.isClosingActionEnabled = isClosingActionEnabled;
DialogueService.validateClosingAction = validateClosingAction;
DialogueService.validateClosingFreeInput = validateClosingFreeInput;
DialogueService.MAX_CLOSING_FREE_INPUT_LEN = MAX_CLOSING_FREE_INPUT_LEN;
DialogueService.resolveClosingSyntheticMessage = resolveClosingSyntheticMessage;
/**
 * ★★V-26 J1：独立判定传输的**测试接缝**（默认 null ⇒ 生产走 `callAIAPI` 窄覆盖调用）。
 *   锚可覆写为 `(prompt) => Promise<String>` 构造 P1/P2 失败面（timeout/http/badjson），
 *   afterEach 复位 null。★只作测试/观测注入，不是能力开关（开关仍以 `inviteAnswerMarker` 为唯一源）。
 */
DialogueService.INVITE_JUDGE_CALL = null;
/** V-28b：去留独立判定测试/观测传输口；能力开关仍只认 DIALOGUE_STAY。 */
DialogueService.STAY_JUDGE_CALL = null;
/** 玩家可见的 AI 失败人话提示（纯函数，锚可直调；原始 error.message 仍走 message/日志）。 */
DialogueService.formatAiFailureForPlayer = _formatAiFailureForPlayer;

module.exports = DialogueService;
