/**
 * stayMarker —— V-19 P2b-2「B 去留决断」的机器块契约（单源：剥离 / 解析 / 形状 / 开关 / 契约段）
 *
 * ── 令源 ──────────────────────────────────────────────────────────────────────
 *   `docs/世录/施工令/TD-20261213-V19SCOPE-P2B_去留决断与段5显式化_施工令.md` §六 b1/b5 · §七 锚 1~6 · §八
 *   `docs/世录/施工令/DESIGN-20261213-V19-SCOPE_对话展开态scope与收束决断设计稿.md`
 *     §2.4（与 V-14 幕间的收束选源 + 冲突闸）· §3.1（谁产：封珠轮已有的 AI 调用，零增调用）
 *     §3.2（形状极窄 + 四条硬规矩）· §3.3（意向≠交接≠兑现）· §3.4（开关与旧路径零变化）
 *   `docs/会典/121-珠际交接协议.md` §4.1（窄接口 + 可剥离 fail-closed + 空值分类）
 *
 * ── 做什么（其余一律不做）──────────────────────────────────────────────────────
 *   ① `extract(rawText)`：剥离正文后的机器块 `[[STAY_BEGIN]]…[[STAY_END]]`，
 *      返回**干净正文** + 块状态（missing|parsed|bad|stripped）+ 决断（parsed 才有）。
 *      块**绝不**留在正文里（fail-closed：坏块/半块也剥，绝不漏进正文/segments/凝练素材）。
 *   ② `checkStayShape`（模块内私有 · **唯一形状构造点**）：解析后的唯一形状
 *      `{stay: Boolean, reason: String, toSceneName: String|null}` —— **别处不许再造一份**。
 *      （★P2B2-FIX S-4：去向键 = 地名原文 `toSceneName`；旧 `toSceneId` 只作手工调用兼容透出。）
 *      与 `inviteMarker.buildMarker` 的差别：本块**不落库**（只是一个随封珠链走的意向），
 *      故没有 buildMarker 那种"写口形状构造"，形状只由本文件的 `checkStayShape` 产出。
 *   ③ `adopt(extractResult, {isSealRound})`：**只认收束轮**的裁决（设计稿 §3.2-2/3）。
 *      块在非收束轮出现 ⇒ `blockLabel='早块'` + `stayIntent=null`（**剥离后丢弃**，不挂住不消费）；
 *      坏块/半块 ⇒ `'坏'` + null；无块 ⇒ `'无'` + null（合法默认：她不必每次都判）。
 *   ④ `isConflict(stayIntent, inviteIntent)`：冲突闸的**唯一判据**
 *      （`stay:true` 与 V-14 invite 同轮 ⇒ 视为无决断 ⇒ 按兜底 + `去留-冲突`；不许猜哪份为真）。
 *   ⑤ `blockLabel(stayIntent)`：探针 `块=` 的单源（无/留/走）。
 *   ⑥ `resolveMode()` / `isEnabled()`：开关 `DIALOGUE_STAY` 的单源。
 *   ⑦ `buildPromptContract({isSealRound})`：三条 prompt 链共用的**同一段**窄接口契约（防三处漂移）。
 *   ⑧ `buildMaterialBlock({…})`（**P2B2-FIX S-3**）：收束轮【去留素材】小段的**唯一文案格式点**
 *      （纯函数；取数在调用方 async 边界做，本文件仍零 IO）——下一辰 / 同当前 / 耗时 / 在办 / 玩家末句。
 *
 * ── ★P2B2-FIX（TD-20261213-STAY-P2B2-FIX_B补正）──────────────────────────────────
 *   S-1 契约在**收束轮**明说「决了就写块」（`buildPromptContract({isSealRound:true})`）；
 *   S-4 块形状由 `toSceneId` 改为 **`toSceneName`**（地名原文，可 null）——**禁止 AI 直接写 sceneId**
 *       （照 V-14 P3 invite 成法：id 由程序 `_resolveDestinationSceneId` 反查）；
 *   ★旧 `toSceneId` 键**仍被形状闸接受**（手工/历史调用兼容），只在输入里出现时原样透出，
 *     **不再生成该键** ⇒ 老调用方（含 P2b-2 直调用例）返回形状逐字不变（additive 兼容）。
 *
 * ── ★开关语义（产品常开行为 + kill switch · 与 DIALOGUE_SCOPE 同向）──────────────
 *   `DIALOGUE_STAY` 已按 会典 80 §八.10 §五之补·第二件（到期登记）**收口为 kill switch**
 *   （TD-20261214-SWITCHREG_B1 · 甲案定音：本线新能力 = **产品常开行为**，不升前端能力层）：
 *   **缺省 on**（不设本键 = 开）；env **只关**：`off` / `0` / `false` ⇒ off，
 *   `on` / 缺省 / 其余值 ⇒ on（env 不参与"开"的判定；非法值不回落 off）。
 *   ★**kill 语义** = 回到"**封珠段 2.7 恒走兜底**"的旧行为：不追加契约、不剥不解析、不消费、
 *     不打 `去留-*` 针 ⇒ **旧路径逐字不变**。
 *   ★三界归属：**产品常开·kill**（能力本体 = 常开行为，env 只作 kill）；逐键登记见 会典 122。
 *
 * ── 天花板 ────────────────────────────────────────────────────────────────────
 *   ★本文件**零 IO**：不查库、不写库、不打探针（探针由调用方打；与 `inviteMarker.js` 同族体例）。
 *   ★不做"校验/放宽"：`extract` 只判形状（stay 必须 boolean / toSceneId 字符串或 null / reason 截 200 字），
 *     「是否本场主对话对象」「是否收束轮」「与 invite 是否冲突」全归调用方（adopt / isConflict）。
 *   ★`toSceneId:null` 是**合法语义**（走但无明确去处 ≠ 缺数据）：键在、值 null。
 *   ★本块**不绑角色**（设计稿 §3.2-4：极窄，不写 characterId）；它只对本场**主对话对象**生效，
 *     其余在册角色一律走兜底 —— "谁算主对话对象"由调用方给（不猜）。
 *
 * @module services/stayMarker
 */

'use strict';

const BLOCK_BEGIN = '[[STAY_BEGIN]]';
const BLOCK_END = '[[STAY_END]]';

const ENV_KEY = 'DIALOGUE_STAY';

/** 开关值（封闭）。 */
const STAY_MODES = ['on', 'off'];
const MODE_ON = 'on';
const MODE_OFF = 'off';
/** 关语义（封闭）：显式 kill 只认这三值（不区分大小写/两侧空白）；其余（含缺省/空/`on`）⇒ on。 */
const STAY_OFF_VALUES = ['off', '0', 'false'];

/** 块状态（封闭 · 与 inviteMarker 同四档）。 */
const BLOCK_STATUSES = ['missing', 'parsed', 'bad', 'stripped'];

/** 探针 `块=` 的取值（封闭）：无 | 留 | 走 | 坏 | 早块。 */
const BLOCK_LABELS = ['无', '留', '走', '坏', '早块'];

/** 探针 `使用=` 的取值（封闭）：兜底（= P2a 行为）| 决断（= B 被采纳）。 */
const USES = ['兜底', '决断'];

/** `reason` 上限（设计稿 §3.2：≤200 字；只作演出与侦察，不承载指令）。 */
const REASON_MAX_CHARS = 200;

/**
 * 读开关（唯一来源；三条 prompt 链 + 剥离 + 消费 + 探针全读它）。
 * ★kill switch：**缺省 on**；**只有显式 `off`/`0`/`false` 才关**（env 只关、不可开，见文件头）。
 * @returns {'on'|'off'}
 */
function resolveMode() {
  const explicit = String(process.env[ENV_KEY] || '').trim().toLowerCase();
  if (STAY_OFF_VALUES.includes(explicit)) return MODE_OFF;
  return MODE_ON;
}

/** 本批去留决断链是否启用（off ⇒ 全链跳过 ⇒ 旧路径逐字）。 */
function isEnabled() {
  return resolveMode() === MODE_ON;
}

/** 是否出现任一标记（两种都没有 ⇒ missing，正文原样，逐字旧行为）。 */
function hasAnyMarker(raw) {
  return raw.includes(BLOCK_BEGIN) || raw.includes(BLOCK_END);
}

/**
 * 剥离块接缝两侧的空白（照 `inviteMarker.stripSeam` 成法）：
 * 只收拾接缝/首尾，不折叠正文内部空行（不改变 ResponseParser 的分段语义）。
 */
function stripSeam(text) {
  let out = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  out = out.replace(/^[ \t]*\n/, '');
  out = out.replace(/\n[ \t]*$/, '');
  out = out.replace(/\n{3,}/g, '\n\n');
  return out.trim();
}

/** `toSceneId` 归一：`null`/缺省/空串 ⇒ null（走但无明确去处 = 合法语义）；其余 ⇒ 去空白字符串。 */
function normalizeSceneId(value) {
  if (value == null) return null;
  const s = String(value).trim();
  return s === '' ? null : s;
}

/** `reason` 归一：去空白、截 200 字（不承载指令，只作演出与侦察）。 */
function normalizeReason(value) {
  return String(value == null ? '' : value).trim().slice(0, REASON_MAX_CHARS);
}

/** `toSceneName` 上限（AI 给的地名原文；只作反查输入，不承载指令）。 */
const SCENE_NAME_MAX_CHARS = 60;

/** `toSceneName` 归一：`null`/缺省/空串 ⇒ null（走但无明确去处 = 合法语义）；其余 ⇒ 去空白字符串。 */
function normalizeSceneName(value) {
  if (value == null) return null;
  const s = String(value).trim().slice(0, SCENE_NAME_MAX_CHARS);
  return s === '' ? null : s;
}

/**
 * 把"形状合法的决断"归一成唯一形状；不合法 ⇒ null（**fail-closed**：当没有决断，不猜）。
 * ★形状（P2B2-FIX S-4）：`{stay, reason, toSceneName}` —— `toSceneName` = 她话里的**地名原文**（可 null）；
 *   ★**缺键不发键**：`toSceneName` 只在输入对象带该键时出现在输出里（旧调用方/历史样本的返回形状逐字不变）；
 *   ★旧 `toSceneId`（手工/历史调用）仍接受并原样透出（**AI 契约已不再产出它**，生产链会由程序反查覆盖）。
 * ★与 `checkStayShape` 同源（后者就调它）；封珠链路上再校一次，防"链路中间层塞了别的东西"。
 * @param {*} value
 * @returns {{stay:Boolean, reason:String, toSceneName?:String|null, toSceneId?:String|null}|null}
 */
function normalizeIntent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  // `stay` 是唯一必填判据：不是 boolean ⇒ 当没有决断（不猜"true 的字符串"是不是真）
  if (typeof value.stay !== 'boolean') return null;
  const hasNameKey = Object.prototype.hasOwnProperty.call(value, 'toSceneName');
  if (hasNameKey && value.toSceneName != null && typeof value.toSceneName !== 'string') return null;
  const rawScene = value.toSceneId;
  if (rawScene != null && typeof rawScene !== 'string') return null;
  const out = {
    stay: value.stay,
    reason: normalizeReason(value.reason)
  };
  if (hasNameKey) out.toSceneName = normalizeSceneName(value.toSceneName);
  out.toSceneId = normalizeSceneId(rawScene);
  return out;
}

/**
 * 校验 AI 块内 JSON 的决断形状 —— ★**唯一形状构造点**（别处不许再拼一份）。
 *
 * 形状（设计稿 §3.2 · ★P2B2-FIX S-4 改去向键）：
 * ```js
 * { stay: true|false, reason: '<≤200 字>', toSceneName: '<她话里的地名原文>'|null }
 * ```
 * 四条形状规则：`stay` **必须是 boolean**（缺键/字符串/'true' 一律判坏）；
 * `toSceneName` 只收字符串或 null（**缺键合法** = 旧样本/AI 没给地名）；
 * 旧 `toSceneId` 只收字符串或 null（手工/历史调用兼容；AI 契约不产出）；`reason` 可选（缺省空串）；
 * 多余键**忽略**（不因 AI 多写一个键就把整块判坏）。
 *
 * @param {*} parsed JSON.parse 结果
 * @returns {{ok:Boolean, stay:Object|null}}
 */
function checkStayShape(parsed) {
  const stay = normalizeIntent(parsed);
  return stay ? { ok: true, stay } : { ok: false, stay: null };
}

/**
 * 剥离 + 解析去留决断机器块（fail-closed 四档，与 `inviteMarker.extract` 同法）。
 *
 * @param {String} rawText AI 原始返回
 * @returns {{cleanText:String, stay:Object|null, blockStatus:'missing'|'parsed'|'bad'|'stripped'}}
 *   · missing  = 两种标记都没有 ⇒ cleanText 原样、stay=null（逐字旧行为）
 *   · parsed   = 成对标记 + JSON 合法 + 形状合法 ⇒ 剥块、stay 出对象
 *   · bad      = 成对但 JSON 坏/形状坏/多块/剥后仍留孤立标记（畸形） ⇒ **块仍剥离**、stay=null
 *   · stripped = 只有半个标记且无其它孤立标记 ⇒ 剥掉可确定的标记/残块；只有 END ⇒ 正文取空
 */
function extract(rawText) {
  const raw = String(rawText == null ? '' : rawText);
  if (!hasAnyMarker(raw)) {
    return { cleanText: raw, stay: null, blockStatus: 'missing' };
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
      return { cleanText: '', stay: null, blockStatus: 'bad' };
    }
    return { cleanText: stripSeam(before), stay: null, blockStatus: 'stripped' };
  }
  // 只有 END（BEGIN 丢失）⇒ 无法确定残块起于何处 ⇒ 与 invite 同法 fail-closed 到**空正文**。
  if (beginAt < 0) {
    return { cleanText: '', stay: null, blockStatus: 'stripped' };
  }

  // 成对块：先把**所有**成对块从正文剥掉（多块也不许留进正文），再按第一块判 JSON。
  const pairRe = /\[\[STAY_BEGIN\]\]([\s\S]*?)\[\[STAY_END\]\]/g;
  const pairs = [...raw.matchAll(pairRe)];
  const rawBody = String((pairs[0] && pairs[0][1]) || '').trim();
  // ★粘连处理（同 inviteMarker / claims B7）：块与正文同行时直接删块会把两侧字符粘成一个词 ⇒ 补段落分隔。
  const strippedBody = raw.replace(pairRe, (match, _body, offset, whole) => {
    const before = String(whole || '').slice(offset - 1, offset);
    const after = String(whole || '').slice(offset + match.length, offset + match.length + 1);
    const glued = before && after && !/\s/.test(before) && !/\s/.test(after);
    return glued ? '\n\n' : '';
  });
  // ★成对剥离后若残余仍有孤立标记（畸形：多 BEGIN 截断 / END 先于 BEGIN 等）⇒ 残块边界不可确定，
  //   与「只有 END」同法 fail-closed 到**空正文**并判 bad（机器块/残块绝不漏进正文）。
  if (hasOrphan(strippedBody)) {
    return { cleanText: '', stay: null, blockStatus: 'bad' };
  }
  const cleanText = stripSeam(strippedBody);

  // 多块 = 契约违规（同一轮不得出两份决断）⇒ 判 bad（该信哪份不可猜），全部剥离、不出意向。
  if (pairs.length > 1) {
    return { cleanText, stay: null, blockStatus: 'bad' };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(rawBody);
  } catch (_) {
    return { cleanText, stay: null, blockStatus: 'bad' };
  }
  const shaped = checkStayShape(parsed);
  if (!shaped.ok) return { cleanText, stay: null, blockStatus: 'bad' };
  return { cleanText, stay: shaped.stay, blockStatus: 'parsed' };
}

/**
 * **只认收束轮**的裁决（设计稿 §3.2-2）：把 `extract` 的块状态翻成"本链要不要消费"。
 *
 * | 块状态 | 收束轮 | blockLabel | stayIntent | 含义 |
 * |:--|:--:|:--|:--|:--|
 * | missing | — | `无` | null | 合法默认：她不必每次都判 ⇒ 按日程区间兜底 |
 * | parsed | 是 | `留`/`走` | 决断对象 | 本场的唯一决断 |
 * | parsed | 否 | `早块` | **null** | 剥离后**丢弃**（第 3 息的留/走不得被用到第 9 息） |
 * | bad / stripped | — | `坏` | **null** | fail-closed：当"没有决断"（不猜、不默认走也不默认留） |
 *
 * @param {{stay:Object|null, blockStatus:String}} extracted `extract` 的返回值
 * @param {{isSealRound:Boolean}} p `isSealRound` = 本轮是否**真正触发封珠**的那一轮
 * @returns {{stayIntent:Object|null, blockLabel:String, discarded:Boolean, reason:String}}
 */
function adopt(extracted, { isSealRound } = {}) {
  const status = (extracted && extracted.blockStatus) ? String(extracted.blockStatus) : 'missing';
  const stay = (extracted && extracted.stay) || null;
  if (status === 'missing') {
    return { stayIntent: null, blockLabel: '无', discarded: false, reason: '无块' };
  }
  if (status !== 'parsed' || !stay) {
    return { stayIntent: null, blockLabel: '坏', discarded: true, reason: `状=${status}` };
  }
  if (isSealRound !== true) {
    // ★早块：块已被 `extract` 从正文剥掉（绝不许漏进正文/segments/凝练素材），这里只丢弃意向 + 留痕。
    return { stayIntent: null, blockLabel: '早块', discarded: true, reason: '非收束轮' };
  }
  return { stayIntent: stay, blockLabel: stay.stay === false ? '走' : '留', discarded: false, reason: '-' };
}

/**
 * 冲突闸的**唯一判据**（设计稿 §2.4）：同一封珠轮同时拿到 `stay:true` 与 V-14 invite
 * （她一边说留一边邀你走）⇒ **视为无决断**（按兜底 + `去留-冲突`）；**不许猜哪份为真**。
 *
 * ★只判 `stay === true`：`stay:false`（她要走）+ invite（她邀你走）**同向**，不是冲突 ——
 *   两者都指向"走"，由选源顺序（幕间 > B）决定兑现者，不构成歧义。
 *
 * @param {Object|null} stayIntent 本块的决断
 * @param {Object|null} inviteIntent 同轮可用的 V-14 邀约意向
 * @returns {Boolean}
 */
function isConflict(stayIntent, inviteIntent) {
  if (!stayIntent || stayIntent.stay !== true) return false;
  return !!inviteIntent;
}

/**
 * 探针 `块=` 的单源：无 | 留 | 走。
 * @param {Object|null} stayIntent
 * @returns {'无'|'留'|'走'}
 */
function blockLabel(stayIntent) {
  if (!stayIntent) return '无';
  return stayIntent.stay === false ? '走' : '留';
}

/** 链路块状态（封闭）：`extract` 的四档 + 调用方判出的 `early`（早块）。 */
const CHAIN_STATUSES = ['missing', 'parsed', 'bad', 'stripped', 'early'];

/**
 * 链路块状态 → 探针 `块=` 标签（★P2b-2 补正 #3 / P3 F-2：**单源**，段 2.7 不再靠"有没有 intent"猜）。
 *
 * | status | 块= | 说明 |
 * |:--|:--|:--|
 * | `early` | `早块` | 解析到块但本轮不是收束轮（剥离后丢弃） |
 * | `bad` / `stripped` | `坏` | fail-closed：当"没有决断" |
 * | `parsed` | `留`/`走` | 收束轮的成块 |
 * | `missing` / null | `无` | AI 没出块（合法默认） |
 *
 * ★`stayIntent` 存在但 `status` 缺省（手工调用/历史调用）⇒ 按意图报 `留`/`走`（不因缺状态就谎报"无块"）。
 * @param {String|null} status `missing|parsed|bad|stripped|early`
 * @param {Object|null} stayIntent
 * @returns {'无'|'留'|'走'|'坏'|'早块'}
 */
function labelOfStatus(status, stayIntent) {
  const s = status == null ? '' : String(status);
  if (s === 'early') return '早块';
  if (s === 'bad' || s === 'stripped') return '坏';
  if (s === 'parsed' || stayIntent) return blockLabel(stayIntent);
  return '无';
}

/**
 * prompt 窄接口契约（单源：三条链只调它追加，禁止各手抄一份 ⇒ 防三处漂移）。
 * ★不许写成"你必须判断去留""叙事上你应当…"这类软规训（会典 121 §4.1-2：prompt 是窄接口）；
 * ★`stay` 是**决断**，不是意向，也不是交接（设计稿 §3.3：意向≠交接≠兑现）。
 *
 * ★★P2B2-FIX S-1：`isSealRound === true` 时追加一句**机器锚**——
 *   「本轮就是本幕收束这一轮……**决了就写块**」（H-1 的病根：AI 看不到"这轮是封珠轮"）。
 *   非收束轮 / 缺省 ⇒ **逐字 = 旧契约**（含 S-4 的去向键改写，旧测试的 toSceneId 子串仍在规则里）。
 *
 * ★★P2B2-FIX S-4：块里要 **`toSceneName`（地名原文）**，**不要 sceneId**——
 *   照 V-14 P3 invite 成法（AI 只给名，id 由程序 `_resolveDestinationSceneId` 反查）。
 *
 * ★★MANUALCLOSE（W-2）：`sealOrigin === 'player_end'` 时追加**来源锚**（不是第 9 息上限）。
 *   ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-2）：**中性化**——`player_end` 语义重定义为「玩家主动结束对话」
 *   （结束与邀约共用 `player_end`）：正文按本轮玩家输入/行为收束；**不额外预设玩家去留**（不写"起身告辞/离开"）。
 *   缺省/旧调用 ⇒ 逐字旧契约（只有第 5 条或根本没有第 6 条）。
 *
 * @param {{isSealRound?:Boolean, sealOrigin?:String|null}} [p]
 * @returns {String}
 */
function buildPromptContract({ isSealRound = false, sealOrigin = null } = {}) {
  const lines = [
    '',
    '【去留决断机器块契约】（仅在本幕**收束**这一轮、且她对自己的去留有明确判断时才输出）',
    `仅当**这一轮就是本幕收束**（她与玩家这一段话到此为止）且她清楚自己是留下还是离开时，在正文**之外**单独输出一块机器块：`,
    `${BLOCK_BEGIN}{"stay":true,"reason":"<她的一句原话，≤200字>","toSceneName":null}${BLOCK_END}`,
    '规则：',
    '1. 拿不准去留、或这一轮不是本幕收束 ⇒ **不输出任何标记**（不要输出空块、不要输出占位符）；',
    '2. `stay` 必须是布尔值：`true`=她留下（本场不动）／`false`=她要走；'
      + '`toSceneName` 只在 `stay:false` 时有意义——有明确去处写她话里的**地名原文**（如「思过崖」），无明确去处写 `null`；'
      + '**不要输出场景 id**（`toSceneId` 字段已废弃，id 由程序按地名反查，AI 直给的一律不采信）；',
    '3. 每轮至多一块；块内必须是合法 JSON；',
    '4. 机器块不属于叙事正文：不得写进任何角色发言段或旁白段，不得用它替代或续写剧情，正文必须能独立成篇。'
  ];
  if (isSealRound === true) {
    // ★S-1：机器锚明说"此刻可收束、决了就写块"（不是"你必须判"——无块仍是合法默认）
    lines.push('5. **本轮就是本幕收束这一轮**（机器已到本幕末息）：若她对去留有明确判断，**决了就写块**；拿不准仍可不写。');
  }
  return lines.join('\n');
}

/**
 * V-28b / B3：收束来源的**独立中性段**。机器块契约全撤后，本段仍单独注入，
 * 只解释 player_end 的收束语义，不要求、不暗示任何 STAY 块，也不预设去留。
 */
function buildSealOriginNotice({ isSealRound = false, sealOrigin = null } = {}) {
  if (isSealRound !== true || String(sealOrigin || '') !== 'player_end') return '';
  return '【收束来源】本轮收束来源=`player_end`（**玩家主动结束对话**，不是第9息上限）：正文按本轮玩家输入/行为收束；不额外预设玩家去留。';
}

/**
 * ★★P2B2-FIX S-3：收束轮【去留素材】小段的**唯一文案格式点**（纯函数·零 IO）。
 *
 * 格式（令 §一 S-3 逐字）：
 * `【去留素材】下一辰：<sceneName>（同当前/≠当前）· 耗时=<N辰> · 在办=<动作或"无"> · 玩家最后一句：<≤60>`
 *
 * ★只给**事实**，不给"所以你应该走"（会典 121 §4.1-2 窄接口）；取数失败逐项降级为 `-`/`无`（不抛）。
 * @param {Object} p
 * @param {String} [p.nextSceneName] 下一辰场景中文名（取不到 ⇒ '-'）
 * @param {Boolean|null} [p.sameScene] 下一辰是否同当前场景（null = 判不了）
 * @param {Number|null} [p.costChen] 去下一辰场景的路程（辰；null = 不可判定）
 * @param {String} [p.activeText] 她正在办的事（'无' = 无在办）
 * @param {String} [p.playerMessage] 玩家最后一句（截 60 字）
 * @returns {String}
 */
function buildMaterialBlock({ nextSceneName = '', sameScene = null, costChen = null, activeText = '无', playerMessage = '' } = {}) {
  const name = String(nextSceneName || '').trim() || '-';
  const same = sameScene === true ? '同当前' : (sameScene === false ? '≠当前' : '-');
  // ★`costChen=null` 是"不可判定"（≠ 0 辰）——`Number(null)===0` 会把"判不了"印成"0 辰"（假值）
  const costN = Number(costChen);
  const cost = (costChen != null && Number.isFinite(costN)) ? `${costN}辰` : '-';
  const active = String(activeText || '').trim() || '无';
  const last = String(playerMessage == null ? '' : playerMessage).replace(/\s+/g, ' ').trim().slice(0, 60) || '-';
  return `【去留素材】下一辰：${name}（${same}）· 耗时=${cost} · 在办=${active} · 玩家最后一句：${last}`;
}

module.exports = {
  BLOCK_BEGIN,
  BLOCK_END,
  ENV_KEY,
  STAY_MODES,
  STAY_OFF_VALUES,
  BLOCK_STATUSES,
  BLOCK_LABELS,
  CHAIN_STATUSES,
  USES,
  MODE_ON,
  MODE_OFF,
  REASON_MAX_CHARS,
  SCENE_NAME_MAX_CHARS,
  resolveMode,
  isEnabled,
  extract,
  adopt,
  normalizeIntent,
  checkStayShape,
  normalizeSceneName,
  isConflict,
  blockLabel,
  labelOfStatus,
  buildPromptContract,
  buildSealOriginNotice,
  buildMaterialBlock
};
