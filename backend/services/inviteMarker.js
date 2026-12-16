/**
 * inviteMarker —— V-14 乙案「邀请落对话珠」的机器块契约（单源：剥离 / 解析 / 开关 / 标记构造）
 *
 * ── 令源 ──────────────────────────────────────────────────────────────────────
 *   `docs/世录/施工令/TD-20261213-V14-YI_邀请落对话珠_施工令.md` 件2 / 件10
 *   `docs/世录/施工令/TD-20261213-V14-P3_邀请目的地补齐_施工令.md` W-1 / W-2 / W-6（P3）
 *   `docs/世录/施工令/DESIGN-20261213-V14-INVITE-YI_邀请落对话珠设计稿.md` §二 / §三 B-2 / §六
 *   `docs/会典/121-珠际交接协议.md` §4.1（产物字段纪律：窄接口 + 可剥离 fail-closed + 空值分类）
 *   `docs/运志/INV-20261213-SPACE-FOUNDATION_空间感知地基与邀请目的地对齐.md` §二.3 / §四 4.3/4.3b（甲案）
 *
 * ── 做什么（其余一律不做）──────────────────────────────────────────────────────
 *   ① `extract(rawText)`：剥离对话 AI 正文后的机器块 `[[INVITE_BEGIN]]…[[INVITE_END]]`，
 *      返回**干净正文** + 块状态（missing|parsed|bad|stripped）+ 邀约对象（parsed 才有）。
 *      块**绝不**留在正文里（fail-closed：坏块/半块也剥，绝不漏进正文/segments/凝练素材）。
 *   ② `buildMarker(...)`：`metadata.invite` 的唯一形状构造点（**`source:'dialogue'` 字面量只在本文件**，
 *      该值不在 `chronicle-v2` 的 source enum 内，写进 `dialogueBeadService.js` 会撞 `chronicle-source-enum` 锚）。
 *   ③ `resolveMode()` / `isEnabled()`：开关 `DIALOGUE_INVITE=on|off` 的单源（缺省 on）。
 *   ④ `buildPromptContract()`：三条 prompt 链共用的**同一段**窄接口契约（防三处漂移）。
 *
 * ── 天花板（与设计稿/会典同口径，不许含糊）────────────────────────────────────
 *   ★本文件**零 IO**：不查库、不写库、不打探针（探针由调用方打；与 `directorClaimGate.js` 同族体例）。
 *   ★不做"校验/放宽"：`extract` 只判形状（characterId 真值 / sceneId 字符串或 null / toSceneName 字符串或 null
 *     且 ≤60 字 / reason 截 200 字），是否本场角色、是否已消费、是否已有旧标记，全部归写口
 *     `dialogueBeadService._writeInviteMarker`；**地名 → sceneId 的反查也不在本文件**（W-3 在
 *     `dialogueService._resolveInviteDestination`，唯一翻译口 = 既有 S2 `_resolveDestinationSceneId`）。
 *   ★`sceneId:null` 是**合法语义**（跟着走），不是缺数据：键在、值 null（§2.3）。
 *   ★★**空值三分类（令 §二 · 唯一判据，工程内不许另立第二套）**：
 *     ① **键缺（老数据）**：`metadata.invite` 无 `toSceneName` 键 ⇒ 按旧行为：`sceneId` 有则用、null 则跟着走；
 *     ② **跟着走**：`sceneId:null` + `toSceneName:null/缺` ⇒ 建幕间 `toScene:null`（现状合法语义，不删）；
 *     ③ **有地名未解析**：`toSceneName` 非空 + 反查未中 ⇒ `unresolved:true` ⇒ **不建幕间**（不猜、不拿日程顶替）。
 *     ⇒ 本文件只负责"把 AI 给的地名原样收进 `toSceneName`"，**不判是哪一类**；分类由解析侧（W-3/W-4/W-5）落。
 *
 * ── 开关（单源在此）────────────────────────────────────────────────────────────
 *   `DIALOGUE_INVITE=off` ⇒ prompt 契约不追加、不剥不解析、不写不选源不合成 ⇒ **旧行为逐字**。
 *   非法显式值 ⇒ 回落缺省 `on`（本批不仿 claims 的 NODE_ENV=test 缺省 off：本批要 P4 真机观测）。
 *
 * @module services/inviteMarker
 */

'use strict';

const BLOCK_BEGIN = '[[INVITE_BEGIN]]';
const BLOCK_END = '[[INVITE_END]]';

/** 开关值（封闭）。 */
const INVITE_MODES = ['on', 'off'];
const MODE_ON = 'on';
const MODE_OFF = 'off';

/** `metadata.invite.source` 枚举（封闭）：本批只有 `'dialogue'` 生产者；`'seal-audit'` 仅登记（U-3 不实现）。 */
const INVITE_SOURCES = ['dialogue', 'seal-audit'];

/** 块状态（封闭）。 */
const BLOCK_STATUSES = ['missing', 'parsed', 'bad', 'stripped'];

/** `reason` 上限（设计稿 §2.2：≤200 字；只作演出与侦察，不承载指令）。 */
const REASON_MAX_CHARS = 200;

/**
 * `toSceneName` 上限（V-14 P3 W-2 逐字："trim、≤60 字、非字符串 ⇒ 形状坏"）。
 * 地名是**她话里的原文**（raw），只作 S2 反查的输入；它不是 id、更不是指令。
 */
const TO_SCENE_NAME_MAX_CHARS = 60;

/**
 * 读开关（唯一来源；三条 prompt 链 + 剥离 + 写口 + 选源 + 兑现全读它）。
 * @returns {'on'|'off'}
 */
function resolveMode() {
  const explicit = String(process.env.DIALOGUE_INVITE || '').trim().toLowerCase();
  if (INVITE_MODES.includes(explicit)) return explicit;
  return MODE_ON;
}

/** 本批邀请链是否启用（off ⇒ 全链跳过 ⇒ 旧行为逐字）。 */
function isEnabled() {
  return resolveMode() !== MODE_OFF;
}

/** 是否出现任一标记（两种都没有 ⇒ missing，正文原样，逐字旧行为）。 */
function hasAnyMarker(raw) {
  return raw.includes(BLOCK_BEGIN) || raw.includes(BLOCK_END);
}

/**
 * 剥离块接缝两侧的空白（照 `directorClaimGate.stripSeam` 成法）：
 * 只收拾接缝/首尾，不折叠正文内部空行（不改变 ResponseParser 的分段语义）。
 */
function stripSeam(text) {
  let out = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  out = out.replace(/^[ \t]*\n/, '');
  out = out.replace(/\n[ \t]*$/, '');
  out = out.replace(/\n{3,}/g, '\n\n');
  return out.trim();
}

/** `sceneId` 归一：`null`/缺省/空串 ⇒ null（跟着走 = 合法语义）；其余 ⇒ 去空白字符串。 */
function normalizeSceneId(value) {
  if (value == null) return null;
  const s = String(value).trim();
  return s === '' ? null : s;
}

/** `reason` 归一：去空白、截 200 字（不承载指令，只作演出与侦察）。 */
function normalizeReason(value) {
  return String(value == null ? '' : value).trim().slice(0, REASON_MAX_CHARS);
}

/**
 * `toSceneName` 归一（V-14 P3 W-2）：`null`/缺省/空串 ⇒ null（"没有地名"）；其余 ⇒ trim 后的原文。
 * ★**不去尾缀、不做别名、不猜**：这里只归一空白；"行辕里" 要不要变 "行辕" 是 S2 反查（`:3935`）的事，
 *   本文件若也剥一次 ⇒ 两处各剥一次 = 第二个翻译口（违 `107:60`「第 5 份不写」）。
 * ★超 60 字**不截断**：形状不合契约 ⇒ 由 `checkInviteShape` 判 `bad`（截断会产生"半个地名"去反查，宁缺不编）。
 */
function normalizeToSceneName(value) {
  if (value == null) return null;
  if (typeof value !== 'string') return null;
  const s = value.trim();
  return s === '' ? null : s;
}

/**
 * 校验 AI 块内 JSON 的邀约形状（只判形状；业务校验在写口）。
 *
 * ★V-14 P3 W-2（令 §一 W-2）：
 *   · `sceneId` 由"必填 id"改**可省**——AI 只给地名原文（`toSceneName`），id 由程序反查（D-b）；
 *     但**仍接受** AI 直给的 sceneId（老样本/注入兼容 ⇒ P3-7 走旧路，不强制要求 toSceneName）；
 *   · `toSceneName`：trim、≤60 字、**非字符串 ⇒ 形状坏**（`bad`）；空串/缺省 ⇒ null（合法：无地名）；
 *   · 两者都不给 ⇒ `sceneId:null` + `toSceneName:null` = 空值分类 ②（跟着走，合法）。
 *
 * @param {*} parsed JSON.parse 结果
 * @returns {{ok:Boolean, invite:Object|null}}
 */
function checkInviteShape(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, invite: null };
  const characterId = String(parsed.characterId == null ? '' : parsed.characterId).trim();
  if (!characterId) return { ok: false, invite: null };
  const rawScene = parsed.sceneId;
  if (rawScene != null && typeof rawScene !== 'string') return { ok: false, invite: null };
  // ★toSceneName：键可缺（⇒ null）；给了就必须是字符串且 ≤60 字（超长/非字符串 = 形状坏，不截断不猜）。
  const rawName = parsed.toSceneName;
  if (rawName != null && typeof rawName !== 'string') return { ok: false, invite: null };
  const toSceneName = normalizeToSceneName(rawName);
  if (toSceneName != null && toSceneName.length > TO_SCENE_NAME_MAX_CHARS) return { ok: false, invite: null };
  return {
    ok: true,
    invite: {
      characterId,
      sceneId: normalizeSceneId(rawScene),
      toSceneName,
      reason: normalizeReason(parsed.reason)
    }
  };
}

/**
 * 剥离 + 解析邀约机器块（fail-closed 四档）。
 *
 * @param {String} rawText AI 原始返回
 * @returns {{cleanText:String, invite:Object|null, blockStatus:'missing'|'parsed'|'bad'|'stripped'}}
 *   · missing  = 两种标记都没有 ⇒ cleanText 原样、invite=null（逐字旧行为）
 *   · parsed   = 成对标记 + JSON 合法 + characterId 非空 ⇒ 剥块、invite 出对象
 *   · bad      = 成对但 JSON 坏/形状坏/多块/剥后仍留孤立标记（畸形） ⇒ **块仍剥离**、invite=null
 *                （机器块绝不漏进正文；畸形块无法确定残块边界 ⇒ 正文 fail-closed 取空）
 *   · stripped = 只有半个标记且无其它孤立标记 ⇒ 剥掉可确定的标记/残块；只有 END ⇒ 正文取空
 */
function extract(rawText) {
  const raw = String(rawText == null ? '' : rawText);
  if (!hasAnyMarker(raw)) {
    return { cleanText: raw, invite: null, blockStatus: 'missing' };
  }
  /** 正文/残余里是否还有孤立标记（畸形块签名：无法确定残块边界）。 */
  const hasOrphan = (text) => text.includes(BLOCK_BEGIN) || text.includes(BLOCK_END);

  const beginAt = raw.indexOf(BLOCK_BEGIN);
  const endAt = beginAt >= 0 ? raw.indexOf(BLOCK_END, beginAt + BLOCK_BEGIN.length) : -1;

  // 只有 BEGIN（典型：生成被截断）⇒ BEGIN 之后全是残块，正文取 BEGIN 之前。
  // ★畸形（END 先于 BEGIN）：BEGIN 之前已有孤立 END ⇒ 残块边界不可确定 ⇒ fail-closed 取空判 bad。
  if (beginAt >= 0 && endAt < 0) {
    const before = raw.slice(0, beginAt);
    if (before.includes(BLOCK_END)) {
      return { cleanText: '', invite: null, blockStatus: 'bad' };
    }
    return { cleanText: stripSeam(before), invite: null, blockStatus: 'stripped' };
  }
  // 只有 END（BEGIN 丢失）⇒ 无法确定残块起于何处 ⇒ 与 claims 同法 fail-closed 到**空正文**。
  if (beginAt < 0) {
    return { cleanText: '', invite: null, blockStatus: 'stripped' };
  }

  // 成对块：先把**所有**成对块从正文剥掉（多块也不许留进正文），再按第一块判 JSON。
  const pairRe = /\[\[INVITE_BEGIN\]\]([\s\S]*?)\[\[INVITE_END\]\]/g;
  const pairs = [...raw.matchAll(pairRe)];
  const rawBody = String((pairs[0] && pairs[0][1]) || '').trim();
  // ★粘连处理（同 claims B7）：块与正文同行时直接删块会把两侧字符粘成一个词 ⇒ 两侧都非空白时补段落分隔。
  let strippedBody = raw.replace(pairRe, (match, _body, offset, whole) => {
    const before = String(whole || '').slice(offset - 1, offset);
    const after = String(whole || '').slice(offset + match.length, offset + match.length + 1);
    const glued = before && after && !/\s/.test(before) && !/\s/.test(after);
    return glued ? '\n\n' : '';
  });
  // ★成对剥离后若残余仍有孤立标记（畸形：多 BEGIN 截断 / END 先于 BEGIN 等）⇒ 残块边界不可确定，
  //   与「只有 END」同法 fail-closed 到**空正文**并判 bad（机器块/残块绝不漏进正文）。
  //   （旧实现此处静默删标记后把残余正文留下 ⇒ 截断残块漏出，P3 §四-1 直调实测抓到的两次泄漏。）
  if (hasOrphan(strippedBody)) {
    return { cleanText: '', invite: null, blockStatus: 'bad' };
  }
  const cleanText = stripSeam(strippedBody);

  // 多块 = 契约违规（同一轮不得出两份邀请）⇒ 判 bad（该信哪份不可猜），全部剥离、不写标记。
  if (pairs.length > 1) {
    return { cleanText, invite: null, blockStatus: 'bad' };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(rawBody);
  } catch (_) {
    return { cleanText, invite: null, blockStatus: 'bad' };
  }
  const shaped = checkInviteShape(parsed);
  if (!shaped.ok) return { cleanText, invite: null, blockStatus: 'bad' };
  return { cleanText, invite: shaped.invite, blockStatus: 'parsed' };
}

/**
 * `metadata.invite` 的唯一形状构造点（**`source:'dialogue'` 字面量只许出现在本文件**）。
 *
 * 形状（设计稿 §2.2 + V-14 P3 W-2/W-5）：`{kind:'invite', characterId, sceneId:<String|null>,
 *   toSceneName:<String|null>, unresolved:<Boolean>, reason, atChen, source, consumedBy?}`
 * · `sceneId:null` **键在值 null**（合法：跟着走，不是缺数据）；
 * · `toSceneName` = **她话里的地名原文**（raw；V-14 P3 additive）——没有就 null，**不是**从 reason 正文里抽的；
 * · `unresolved` = 有地名但反查未中（空值分类 ③；V-14 P3 additive）——老数据无此键 = ① 按旧行为；
 * · `atChen` = 邀请产生的辰序（辰源唯一 = `PendingState.chenOf(共享珠.spacetime)`，由调用方算好传入）；
 * · `consumedBy` 由 `closeDialogue` 建幕间成功时**同一 `$set`** 追加（本函数不写）。
 *
 * @param {Object} p
 * @param {String} p.characterId 邀请者 characterId（真值才返回对象）
 * @param {String|null} [p.sceneId] 明确目的地（AI 直给仅作老样本兼容；正经路径由 W-3 反查填）；null = 跟着走
 * @param {String|null} [p.toSceneName] 她话里的地名原文（无 ⇒ null；≤60 字）
 * @param {Boolean} [p.unresolved] 有地名但反查未中（缺省 false）
 * @param {String} [p.reason] 她的一句原话（≤200 字）
 * @param {Number|null} [p.atChen] 辰序
 * @param {String} [p.source] 'dialogue'（缺省）/ 'seal-audit'（仅登记）
 * @returns {Object|null} 形状合法 ⇒ marker；characterId 空 ⇒ null（不写）
 */
function buildMarker({
  characterId, sceneId = null, toSceneName = null, unresolved = false,
  reason = '', atChen = null, source = 'dialogue'
} = {}) {
  const cid = String(characterId == null ? '' : characterId).trim();
  if (!cid) return null;
  const src = INVITE_SOURCES.includes(String(source)) ? String(source) : 'dialogue';
  const chen = Number.isFinite(Number(atChen)) ? Number(atChen) : null;
  return {
    kind: 'invite',
    characterId: cid,
    sceneId: normalizeSceneId(sceneId),
    toSceneName: normalizeToSceneName(toSceneName),
    unresolved: unresolved === true,
    reason: normalizeReason(reason),
    atChen: chen,
    source: src
  };
}

/**
 * prompt 窄接口契约（单源：三条链只调它追加，禁止各手抄一份 ⇒ 防三处漂移）。
 * ★不许写成"你必须邀请""叙事上你应当…"这类软规训（会典 121 §4.1-2：prompt 是窄接口）。
 *
 * ★V-14 P3 W-1（令 §一 W-1 / D-b）：**AI 只给地名原文，id 由程序反查**——
 *   · 块 JSON 增 `"toSceneName":"<她话里的地名原文，没有就 null>"`（唯一定向字段）；
 *   · `sceneId` 从"必填 id"改为**可省**（契约里不再要求、并明说"你不必也不该编"）；
 *   · 规则 2 改「无明确地点 ⇒ `toSceneName:null`」（不再教 AI 写 `sceneId:null`）。
 *   ★解析侧仍**接受** `sceneId`（老样本/注入兼容 ⇒ P3-7 走旧路），只是不再向 AI 要它。
 * @returns {String}
 */
function buildPromptContract() {
  return [
    '',
    '【邀请同行机器块契约】（仅在下面这条成立时才输出）',
    `仅当**她邀你同行**（她开口邀请玩家跟她走、或随她去某处）时，在正文**之外**单独输出一块机器块：`,
    `${BLOCK_BEGIN}{"characterId":"<她的 characterId>","toSceneName":"<她话里的地名原文，没有就 null>","reason":"<她的一句原话，≤200字>"}${BLOCK_END}`,
    '规则：',
    '1. 没有邀请 ⇒ **不输出任何标记**（不要输出空块、不要输出占位符）；',
    '2. 每轮至多一块；块内必须是合法 JSON；**没有明确地点 ⇒ toSceneName 写 null**（表示"跟着走"）；',
    '3. 机器块不属于叙事正文：不得写进任何角色发言段或旁白段，不得用它替代或续写剧情，正文必须能独立成篇。',
    '4. toSceneName 只填**她话里说出的地点名原文**（照抄，如"行辕""听雪庐"），不要改写、不要解释、不要编不存在的地名；**不要输出 sceneId**——场景 id 由程序按 toSceneName 反查，你不必也不该编。'
  ].join('\n');
}

module.exports = {
  BLOCK_BEGIN,
  BLOCK_END,
  INVITE_MODES,
  INVITE_SOURCES,
  BLOCK_STATUSES,
  MODE_ON,
  MODE_OFF,
  REASON_MAX_CHARS,
  TO_SCENE_NAME_MAX_CHARS,
  resolveMode,
  isEnabled,
  extract,
  buildMarker,
  buildPromptContract,
  // ★V-21 W-1：`reason` 归一（trim + ≤200 字）单源外露——细化回写要用**同一条**规则，
  //   不许在写口另抄一份截断（否则首写/细化两个形状各按一套算）。
  normalizeReason
};
