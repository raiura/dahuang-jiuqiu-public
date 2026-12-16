/**
 * inviteAnswerMarker —— P5-判定「玩家邀她 ⇒ 由她判定（可拒）」的机器块契约
 * （单源：剥离 / 解析 / 形状 / 开关 / 契约段 / 素材文案）
 *
 * ── 令源 ──────────────────────────────────────────────────────────────────────
 *   `docs/世录/施工令/TD-20261214-P5JUDGE_邀约判定_施工令.md`
 *     〇之补（标记改名订正）· D1~D5 · I-1/I-2/I-3/I-7/I-8 · P5J-1~7
 *   `docs/运志/INV-20261214-P5JUDGE-P1_邀约判定锁位.md` §5.2-②（新块方案原名）
 *   `docs/会典/121-珠际交接协议.md` §4.1（窄接口 + 可剥离 fail-closed + 空值分类）
 *
 * ── ★★标记改名（P2 停手报 → lead 定音 4d9551d2）────────────────────────────────
 *   令文原写 `[[INVITE_BEGIN]]…[[INVITE_END]]`，但该对标记**已被 V-14「她邀你」占用**
 *   （`inviteMarker.js:42-43`；三处 prompt 注入；`dialogueService.js:3041-3058` 先剥）
 *   ⇒ 判块会被 `inviteMarker.extract` 判 bad 并剥掉（实测：judge-like 块 ⇒ blockStatus:bad）。
 *   **定音**：新块改名 `[[INVITE_ANSWER_BEGIN]]…[[INVITE_ANSWER_END]]`，其余 I-1~I-8 不变。
 *   ★两标记**互不认领**：本文件只认 INVITE_ANSWER_*，V-14 的 INVITE_* 归 `inviteMarker`；
 *     同轮共存时各自解析、互不剥（P5J 阴性锚）。
 *
 * ── ★★V-26 P5J-2 定音（2026-12-14 真机两次缺块后）：本文件的**块契约/块解析降级为工具** ─────────
 *   令源：`docs/世录/施工令/TD-20261214-V26-P5J2_独立判定先行_施工令.md` J3。
 *   判例：**正文生成模型不保证输出机器块**（09:10 / 09:51 两次 `结果=缺块`）⇒ 判定改由
 *   `inviteJudgeService` **独立调用先行**产出（一行 JSON），再作为【邀约·已定】已知事实注入正文。
 *   ⇒ 生产链**不再注入** `[[INVITE_ANSWER_*]]` 契约、**不再消费**块；本文件仅保留：
 *     · `checkAnswerShape`（判定的**唯一形状构造点**，独立判定层复用）；
 *     · `extract`/`adopt`/`buildPromptContract`（标 **@deprecated** 的工具，供残留块 fail-closed 剥离/兼容锚）；
 *     · `buildDecidedFactBlock`（V-26 J2 新段【邀约·已定】的**唯一文案格式点**）；
 *     · 素材/硬闸/开关/定性势等其余工具（逐字保留）。
 *
 * ── 做什么（其余一律不做）──────────────────────────────────────────────────────
 *   ① `extract(rawText)` **@deprecated（工具保留）**：剥离正文后的机器块
 *      `[[INVITE_ANSWER_BEGIN]]…[[INVITE_ANSWER_END]]`，返回**干净正文** + 块状态
 *      （missing|parsed|bad|stripped）+ 判定（parsed 才有）。生产链只用于"模型幻觉吐块时防漏正文"。
 *   ② `checkAnswerShape`（**唯一形状构造点**）：`{decision:'accept'|'decline'|'counter',
 *      line:String(≤200), reason:String(≤200)}` —— 别处不许再造一份（独立判定层复用）。
 *   ③ `adopt(extracted)` **@deprecated（工具保留）**：把 `extract` 的块状态翻成"要不要消费"。
 *   ④ `isEnabled()`：开关 `DIALOGUE_INVITE_JUDGE` 的**唯一来源**；env 只能**关**
 *      （`DIALOGUE_INVITE_JUDGE_KILL` 真值 ⇒ off），缺省 on。kill ⇒ 旧行为（必建幕间）。
 *   ⑤ `buildPromptContract()` **@deprecated（工具保留）**：机器块窄接口契约（V-26 起生产链不注入）。
 *   ⑥ `buildMaterialBlock({…})`：收束轮【邀约判定素材】小段的**唯一文案格式点**（纯函数；
 *      取数在调用方 async 边界做）——目的地 / 下一辰 / 在办 / 势 / 玩家邀约语。**零数值**。
 *   ⑦ `qualitativePower(forceRows)`：六爻净势 → **定性**一词（偏阳/偏阴/相持/未显）；
 *      `readYaoForces` 的 `force` 是内部数值，**不许进 prompt**（元册16 §3.1 红线）——本函数只读 `side`。
 *   ⑧ `buildDecidedFactBlock(judge)` **（V-26 J2 新）**：【邀约·已定】事实段的唯一文案格式点——
 *      把独立判定 `{decision, reason, line}` 翻成"已知事实 + 不要输出任何机器块"。
 *
 * ── 天花板 ────────────────────────────────────────────────────────────────────
 *   ★本文件**零 IO**：不查库、不写库、不打探针（探针由调用方打；与 `stayMarker.js`/`inviteMarker.js` 同族体例）。
 *   ★不做"校验/放宽"：`extract` 只判形状；「是否收束轮」「是否硬闸拒绝」「与 B 是否冲突」「是否建幕间」
 *     全归调用方（`dialogueService` 组装 / `dialogueBeadService` 消费）。
 *   ★`line` 允许空串（形状合法）：accept 时她可能不说话；decline/counter 的**台词要求**是契约面 +
 *     探针 `有台词=` 的观测面，由 prompt 契约与探针守，不在形状闸里"猜缺台词是不是坏块"。
 *   ★`decision` 三值封闭：`accept`（愿同行）/ `decline`（不去）/ `counter`（改日/换去处）——
 *     与老链 `COMPANION_DECISION`（agree/decline/counter）语义对齐，**不改老链词表**。
 *
 * ── 开关语义 ──────────────────────────────────────────────────────────────────
 *   `DIALOGUE_INVITE_JUDGE` 是**能力常量**（代码内固定标识，不读非 kill 的 env）；
 *   `DIALOGUE_INVITE_JUDGE_KILL` 是唯一 env 口，真值（`1|on|true|yes`）⇒ off ⇒
 *   **不调独立判定、不注事实段、不消费、不打 `邀约-*` 针、必建幕间**（旧行为逐字）。
 *
 * @module services/inviteAnswerMarker
 */

'use strict';

const BLOCK_BEGIN = '[[INVITE_ANSWER_BEGIN]]';
const BLOCK_END = '[[INVITE_ANSWER_END]]';

/** 能力常量（代码内标识；供探针/锚/日志引用，不参与开关计算）。 */
const FEATURE_KEY = 'DIALOGUE_INVITE_JUDGE';

/** 唯一 env 口：只关不开（kill switch）。 */
const ENV_KILL = 'DIALOGUE_INVITE_JUDGE_KILL';

/** 判定值（封闭）：accept | decline | counter。 */
const DECISIONS = ['accept', 'decline', 'counter'];

/** 块状态（封闭 · 与 stayMarker/inviteMarker 同四档）。 */
const BLOCK_STATUSES = ['missing', 'parsed', 'bad', 'stripped'];

/** `line` / `reason` 上限（D2：台词 ≤200 字；reason 只作演出与侦察，不承载指令）。 */
const LINE_MAX_CHARS = 200;
const REASON_MAX_CHARS = 200;

/** 目的地名上限（AI 只看名；与 stayMarker.SCENE_NAME_MAX_CHARS 同口径）。 */
const SCENE_NAME_MAX_CHARS = 60;

/** kill 真值集（显式开关只有"关"，缺省 on）。 */
const KILL_TRUTHY = ['1', 'on', 'true', 'yes'];

/**
 * 读开关（唯一来源）。
 * ★缺省 on；env 只能关（kill switch）。非法值 ⇒ on（不因拼错 env 静默降级）。
 * @returns {{enabled:Boolean, killed:Boolean, raw:String}}
 */
function resolveSwitch() {
  const raw = String(process.env[ENV_KILL] == null ? '' : process.env[ENV_KILL]).trim().toLowerCase();
  const killed = raw !== '' && KILL_TRUTHY.includes(raw);
  return { enabled: !killed, killed, raw };
}

/** 本批判定链是否启用（kill ⇒ 旧行为逐字）。 */
function isEnabled() {
  return resolveSwitch().enabled;
}

/** 是否出现任一标记（两种都没有 ⇒ missing，正文原样，逐字旧行为）。 */
function hasAnyMarker(raw) {
  return raw.includes(BLOCK_BEGIN) || raw.includes(BLOCK_END);
}

/**
 * 剥离块接缝两侧的空白（照 `stayMarker.stripSeam` 成法）：
 * 只收拾接缝/首尾，不折叠正文内部空行（不改变 ResponseParser 的分段语义）。
 */
function stripSeam(text) {
  let out = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  out = out.replace(/^[ \t]*\n/, '');
  out = out.replace(/\n[ \t]*$/, '');
  out = out.replace(/\n{3,}/g, '\n\n');
  return out.trim();
}

/** `line` 归一：去空白、截 200 字（不承载指令，只作演出与回包）。 */
function normalizeLine(value) {
  return String(value == null ? '' : value).trim().slice(0, LINE_MAX_CHARS);
}

/** `reason` 归一：去空白、截 200 字。 */
function normalizeReason(value) {
  return String(value == null ? '' : value).trim().slice(0, REASON_MAX_CHARS);
}

/**
 * 校验 AI 块内 JSON 的判定形状 —— ★**唯一形状构造点**（别处不许再拼一份）。
 *
 * 形状（TD I-1 / D2）：
 * ```js
 * { decision: 'accept'|'decline'|'counter', line: '<她的一句原话，≤200字>', reason: '<一句理由>' }
 * ```
 * 四条规则：`decision` 必须是三值之一（缺键/拼错/大写一律判坏）；`line` 只收字符串
 * （缺键合法 ⇒ 空串；超 200 截断，与 stayMarker.reason 同口径）；`reason` 可选（缺省空串）；
 * 多余键**忽略**（不因 AI 多写一个键就把整块判坏）。
 *
 * @param {*} parsed JSON.parse 结果
 * @returns {{ok:Boolean, answer:Object|null}}
 */
function checkAnswerShape(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, answer: null };
  const decision = String(parsed.decision == null ? '' : parsed.decision).trim().toLowerCase();
  if (!DECISIONS.includes(decision)) return { ok: false, answer: null };
  if (parsed.line != null && typeof parsed.line !== 'string') return { ok: false, answer: null };
  if (parsed.reason != null && typeof parsed.reason !== 'string') return { ok: false, answer: null };
  return {
    ok: true,
    answer: {
      decision,
      line: normalizeLine(parsed.line),
      reason: normalizeReason(parsed.reason)
    }
  };
}

/**
 * 剥离 + 解析邀约判定机器块（fail-closed 四档，与 `stayMarker.extract` 同法）。
 *
 * @param {String} rawText AI 原始返回
 * @returns {{cleanText:String, answer:Object|null, blockStatus:'missing'|'parsed'|'bad'|'stripped'}}
 *   · missing  = 两种标记都没有 ⇒ cleanText 原样、answer=null（逐字旧行为）
 *   · parsed   = 成对标记 + JSON 合法 + 形状合法 ⇒ 剥块、answer 出对象
 *   · bad      = 成对但 JSON 坏/形状坏/多块/剥后仍留孤立标记（畸形） ⇒ **块仍剥离**、answer=null
 *   · stripped = 只有半个标记且无其它孤立标记 ⇒ 剥掉可确定的标记/残块；只有 END ⇒ 正文取空
 *
 * ★@deprecated（V-26 J3·2026-12-14 定音）：**生产链不再消费本块**（判定改由 `inviteJudgeService`
 *   独立调用先行）。本工具保留，只用于「正文模型仍幻觉吐块」时的 fail-closed 剥离（防漏进正文/珠）。
 */
function extract(rawText) {
  const raw = String(rawText == null ? '' : rawText);
  if (!hasAnyMarker(raw)) {
    return { cleanText: raw, answer: null, blockStatus: 'missing' };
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
      return { cleanText: '', answer: null, blockStatus: 'bad' };
    }
    return { cleanText: stripSeam(before), answer: null, blockStatus: 'stripped' };
  }
  // 只有 END（BEGIN 丢失）⇒ 无法确定残块起于何处 ⇒ 与 invite/stay 同法 fail-closed 到**空正文**。
  if (beginAt < 0) {
    return { cleanText: '', answer: null, blockStatus: 'stripped' };
  }

  // 成对块：先把**所有**成对块从正文剥掉（多块也不许留进正文），再按第一块判 JSON。
  const pairRe = /\[\[INVITE_ANSWER_BEGIN\]\]([\s\S]*?)\[\[INVITE_ANSWER_END\]\]/g;
  const pairs = [...raw.matchAll(pairRe)];
  const rawBody = String((pairs[0] && pairs[0][1]) || '').trim();
  // ★粘连处理（同 stayMarker）：块与正文同行时直接删块会把两侧字符粘成一个词 ⇒ 补段落分隔。
  const strippedBody = raw.replace(pairRe, (match, _body, offset, whole) => {
    const before = String(whole || '').slice(offset - 1, offset);
    const after = String(whole || '').slice(offset + match.length, offset + match.length + 1);
    const glued = before && after && !/\s/.test(before) && !/\s/.test(after);
    return glued ? '\n\n' : '';
  });
  // ★成对剥离后若残余仍有孤立标记（畸形）⇒ 残块边界不可确定 ⇒ fail-closed 到空正文并判 bad。
  if (hasOrphan(strippedBody)) {
    return { cleanText: '', answer: null, blockStatus: 'bad' };
  }
  const cleanText = stripSeam(strippedBody);

  // 多块 = 契约违规（同一轮不得出两份判定）⇒ 判 bad（该信哪份不可猜），全部剥离、不出判定。
  if (pairs.length > 1) {
    return { cleanText, answer: null, blockStatus: 'bad' };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(rawBody);
  } catch (_) {
    return { cleanText, answer: null, blockStatus: 'bad' };
  }
  const shaped = checkAnswerShape(parsed);
  if (!shaped.ok) return { cleanText, answer: null, blockStatus: 'bad' };
  return { cleanText, answer: shaped.answer, blockStatus: 'parsed' };
}

/**
 * `extract` 的块状态 → "本链要不要消费"（**只做翻译，不做兜底决策**）。
 *
 * | 块状态 | answer | 含义 |
 * |:--|:--|:--|
 * | missing | null | AI 没出判块（I-3：调用方按**旧行为建幕间**兜底，不得静默拒） |
 * | parsed | 判定对象 | 本轮的判定 |
 * | bad / stripped | null | fail-closed：当没有判定（调用方同 missing 兜底） |
 *
 * @param {{answer:Object|null, blockStatus:String}} extracted `extract` 的返回值
 * @returns {{answer:Object|null, blockStatus:String, reason:String}}
 * @deprecated（V-26 J3）：生产链不再消费判块；保留为兼容工具。
 */
function adopt(extracted) {
  const status = (extracted && extracted.blockStatus) ? String(extracted.blockStatus) : 'missing';
  const answer = (extracted && extracted.answer) || null;
  if (status === 'missing') return { answer: null, blockStatus: status, reason: '无块' };
  if (status !== 'parsed' || !answer) return { answer: null, blockStatus: status, reason: `状=${status}` };
  return { answer, blockStatus: status, reason: '-' };
}

/**
 * 六爻净势 → **定性**一词（**禁止数值进 prompt**；只读 `side`，不读 `force`）。
 * @param {Array<{side:'阳'|'阴'|null}>} forceRows `HoutianStateEngine.readYaoForces` 的返回
 * @returns {String} 偏阳 | 偏阴 | 相持 | 未显
 */
function qualitativePower(forceRows) {
  const rows = Array.isArray(forceRows) ? forceRows : [];
  let yang = 0;
  let yin = 0;
  for (const row of rows) {
    const side = row && row.side;
    if (side === '阳') yang += 1;
    else if (side === '阴') yin += 1;
  }
  if (yang === 0 && yin === 0) return '未显';
  if (yang > yin) return '偏阳';
  if (yin > yang) return '偏阴';
  return '相持';
}

/**
 * prompt 窄接口契约（单源：三条链只调它追加，禁止各手抄一份 ⇒ 防三处漂移）。
 * ★不许写成"你必须接受""叙事上你应当…"这类软规训（会典 121 §4.1-2：prompt 是窄接口）；
 * ★D2：拒绝必须有一句台词（≤200 字）**落收束正文**，`line` 摘录正文中的那一句（不是新旁白段）。
 * @returns {String}
 * @deprecated（V-26 J3·2026-12-14 定音）：**生产 prompt 链不再注入本契约**（正文模型不保证出块）；
 *   判定改由 `inviteJudgeService` 独立调用先行，再以 `buildDecidedFactBlock` 注入已知事实。
 *   本工具保留供旧锚/兼容读取（勿再新增注入点）。
 */
function buildPromptContract() {
  return [
    '',
    '【邀约判定机器块契约】（仅在【邀约判定素材】在场时使用）',
    '玩家在本幕收尾时邀她同行（见【邀约判定素材】）。由你判断她愿不愿意跟玩家走，并在正文写出她的反应；',
    '在正文**之外**单独输出一块机器块：',
    `${BLOCK_BEGIN}{"decision":"accept","line":"<她的一句原话，≤200字>","reason":"<一句理由>"}${BLOCK_END}`,
    '规则：',
    '1. `decision` 只能是三值之一：`accept`=她愿意同行；`decline`=她不去；`counter`=她不去但改日或换个去处；',
    '2. 正文必须写出她的态度：`accept` 时正文自然应下；`decline`/`counter` 时正文必须有她**亲口说出**的一句拒绝或改期的话，'
      + '`line` 必须摘录正文中的这一句（≤200 字）——**不得只写在块里、正文却不写**；',
    '3. 判断依据见【邀约判定素材】（她自己在办的事 / 下一辰日程 / 势）：她手上有事、日程另有去向或眼下不宜同行，'
      + '就照实写 `decline`/`counter`；**不要为讨好玩家一律写 `accept`**；',
    '4. 拿不准时写 `decline` 或 `counter`，并在正文给出她能说出口的理由；',
    '5. 每轮至多一块；块内必须是合法 JSON；',
    '6. 机器块不属于叙事正文：不得写进任何角色发言段或旁白段，不得用它替代或续写剧情，正文必须能独立成篇；',
    '7. 不输出任何数值（不写「好感+3」这类标记）。'
  ].join('\n');
}

/**
 * ★收束轮【邀约判定素材】小段的**唯一文案格式点**（纯函数·零 IO·**零数值**）。
 *
 * 格式：`【邀约判定素材】玩家邀她同行：<目的地>（同当前/≠当前/同场）· 她下一辰：<名>（…）· 在办=<…> · 势=<偏阳|偏阴|相持|未显> · 玩家邀约语：（邀她同行）`
 *
 * ★只给**事实**，不给"所以你应该拒绝"（会典 121 §4.1-2 窄接口）；取数失败逐项降级为 `-`/`无`（不抛）。
 * ★硬闸结果**不进本段**（TD D5：硬闸程序判、不进 AI；gate 失败的拒绝由程序直判）。
 *
 * @param {Object} p
 * @param {String} [p.destName] 目的地名（'同场' ⇒ 就在此地）——取不到 ⇒ '-'
 * @param {Boolean|null} [p.sameScene] 目的地是否同当前场景（null = 判不了）
 * @param {String} [p.nextSceneName] 她下一辰场景中文名（取不到 ⇒ '-'）
 * @param {Boolean|null} [p.nextSameScene] 下一辰是否同当前场景
 * @param {String} [p.activeText] 她正在办的事（'无' = 无在办）
 * @param {String} [p.powerLabel] 势的定性词（偏阳/偏阴/相持/未显）
 * @param {String} [p.inviteUtterance] 玩家邀约语（D4 合成）
 * @returns {String}
 */
function buildMaterialBlock({
  destName = '', sameScene = null, nextSceneName = '', nextSameScene = null,
  activeText = '无', powerLabel = '未显', inviteUtterance = '（邀她同行）'
} = {}) {
  const dest = String(destName || '').trim() || '-';
  const destSame = sameScene === true ? '同当前' : (sameScene === false ? '≠当前' : '-');
  const next = String(nextSceneName || '').trim() || '-';
  const nextSame = nextSameScene === true ? '同当前' : (nextSameScene === false ? '≠当前' : '判不了');
  const active = String(activeText || '').trim() || '无';
  const power = String(powerLabel || '').trim() || '未显';
  const utterance = String(inviteUtterance || '').trim() || '（邀她同行）';
  return `【邀约判定素材】玩家邀她同行：${dest}（${destSame}）· 她下一辰：${next}（${nextSame}）`
    + ` · 在办=${active} · 势=${power} · 玩家邀约语：${utterance}`;
}

/**
 * ★★V-26 J2（TD-20261214-V26-P5J2 · 2026-12-14 雷定音）：**收束轮【邀约·已定】事实段的唯一文案格式点**。
 *
 * 病：正文模型不保证输出机器块（V-26 两次真机 `结果=缺块`）⇒ 判定必须**独立调用先行**；
 *   判定拿到后，作为**已知事实**喂回正文生成（串行），而不是再向正文模型要块。
 *
 * 形状（令 J2 逐字）：`【邀约·已定】` = "她已决定 accept/decline/counter，理由…；
 *   请在正文中如实写她的反应，**不要输出任何机器块**"。
 * ★只给**已定事实**（三值 + 理由 + 她的一句原话），不给叙事指令以外的软规训；
 *   决定值不在三值内（判定失败/未判定）⇒ 返回空串（调用方据此**不注入**，不留假事实）。
 *
 * @param {Object|null} judge 独立判定结果（`{decision,reason,line}`）
 * @returns {String} 事实段（无有效判定 ⇒ ''）
 */
function buildDecidedFactBlock(judge) {
  const j = (judge && typeof judge === 'object' && !Array.isArray(judge)) ? judge : null;
  const decision = j ? String(j.decision == null ? '' : j.decision).trim().toLowerCase() : '';
  if (!DECISIONS.includes(decision)) return '';
  const reason = normalizeReason(j.reason) || '-';
  const line = normalizeLine(j.line);
  const meaning = {
    accept: '愿意同行',
    decline: '不去（婉拒同行）',
    counter: '不去，但改日或换个去处（改期/换去处）'
  }[decision];
  const rows = [
    `【邀约·已定】她已决定 ${decision}（${meaning}），理由：${reason}。`,
    ...(line ? [`她已亲口说出口的一句：「${line}」。`] : []),
    '请在正文中如实写她的反应（与她上述决定一致，不要写成旁白说明）；**不要输出任何机器块**（不要写方括号标记或 JSON 块）。'
  ];
  return rows.join('\n');
}

/**
 * ★★R-P5J-1（P3 反核打回 · 雷 2026-12-14 定）：硬闸拒绝的**三档归因**（三值封闭）。
 *
 *   ① `creator_lock`     —— 作者锁死（`source==='creator_lock'`；非角色意愿）；
 *   ② `unconfigured`     —— **无日程配置**（`interactable===false` 且 `source==='default'`；
 *                          数据层遗漏，非角色意愿；见 DEFECT-BOARD `P5J-DATA-1`）；
 *   ③ `not_interactable` —— 有配置但当前不可交互（其余 `interactable===false`）。
 *
 * ★不改"拒"的语义（仍不建幕间、不放行给 AI）：只把"为什么拒"分层，供台词/探针/metadata 归因。
 */
const GATE_REASONS = ['creator_lock', 'unconfigured', 'not_interactable'];

/**
 * `ScheduleService.querySchedule` 结果 → 硬闸判定（**唯一形状构造点**，纯函数零 IO）。
 *
 * @param {Object|null} current 本辰日程结果（`{source, interactable, dialogueContext}`）
 * @returns {{ok:Boolean, reason:''|'creator_lock'|'unconfigured'|'not_interactable', source:String, dialogueContext:String}}
 */
function classifyGate(current) {
  const source = String((current && current.source) || '');
  const dialogueContext = String((current && current.dialogueContext) || '').trim();
  if (source === 'creator_lock') {
    return { ok: false, reason: 'creator_lock', source, dialogueContext };
  }
  if (current && current.interactable === false) {
    // ★source==='default' = `getDefaultResult`（无日程配置）⇒ 数据缺口档，不归角色意愿
    return {
      ok: false,
      reason: source === 'default' ? 'unconfigured' : 'not_interactable',
      source,
      dialogueContext
    };
  }
  return { ok: true, reason: '', source, dialogueContext };
}

/**
 * ★★R-P5J-2：硬闸拒绝的**台词模板**（三档各一句·**不得空**·≤200 字·零数值·单源）。
 *
 * 语气沿用老链 `playerMovementBeadService.judgeInvitation` 档① 的 response
 * （`{npcName}婉拒了同行的邀请（{dialogueContext || '此刻不便'}）。`）——**有人味、而不破第四墙**：
 *   · `creator_lock`：点出"由不得她做主"（非她不愿）；
 *   · `unconfigured`：点出"今日行程还没定准"（数据缺口的口语投影，**不说"没配置"**）；
 *   · `not_interactable`：点出"眼下脱不开身"（有配置但此刻不便）。
 *
 * @param {{reason:String, dialogueContext:String}} p
 * @returns {String}
 */
function buildGateDeclineLine({ reason = '', dialogueContext = '' } = {}) {
  const r = GATE_REASONS.includes(String(reason)) ? String(reason) : 'not_interactable';
  const ctx = String(dialogueContext || '').trim();
  if (r === 'creator_lock') {
    return `她婉拒了同行的邀请（${ctx || '此刻不便'}）——此间诸事，还由不得她做主。`;
  }
  if (r === 'unconfigured') {
    return '她怔了一下，婉拒了同行的邀请（今日的行程还没个定准）——她自己似乎也说不清接下来要去哪儿。';
  }
  return `她婉拒了同行的邀请（${ctx || '此刻不便'}）——眼下手上这事，实在脱不开身。`;
}

module.exports = {
  BLOCK_BEGIN,
  BLOCK_END,
  FEATURE_KEY,
  ENV_KILL,
  KILL_TRUTHY,
  DECISIONS,
  BLOCK_STATUSES,
  GATE_REASONS,
  LINE_MAX_CHARS,
  REASON_MAX_CHARS,
  SCENE_NAME_MAX_CHARS,
  resolveSwitch,
  isEnabled,
  extract,
  adopt,
  checkAnswerShape,
  classifyGate,
  buildGateDeclineLine,
  qualitativePower,
  buildPromptContract,
  buildDecidedFactBlock,
  buildMaterialBlock,
  normalizeLine,
  normalizeReason
};
