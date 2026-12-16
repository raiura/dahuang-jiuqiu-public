/**
 * decisionAutoWire —— 决断「自动连线」（★★P3b）：**「变」落账之后**，异步判定 + 落日程
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 缘起：`TD-20260921-DECISION-P3_AI决断判定_施工令.md` **§四 P3b**（雷 2026-09-21「P3b 可以开始连线了」）
 *
 * ── 它只做一件事 ─────────────────────────────────────────────────────────
 *   `recordYaoChange`（「变」的唯一落账处·P0 已核）之后：
 *     **异步**跑 `decisionJudge.judge(...)`（AI 判"怎么改"） ⇒ 成功则交给
 *     `decisionScheduleWriter.applyDecision(...)`（P2 已实测通过的写口）落档。
 *
 * ── ★★四条硬纪律 ─────────────────────────────────────────────────────────
 *   ① **异步 / fire-and-forget**：首跑实测单次 **11.4s ~ 46.9s**（同一 prompt 波动 4 倍）
 *      ⇒ ★**绝不许**在封珠/复核主链上同步等 —— 本模块**只提供 `void onYaoChange(...)`**，
 *      内部 `setImmediate` 后 catch-all ⇒ 失败不影响、也不阻塞主链。
 *   ② **默认关**（`DECISION_AUTOWIRE=1` 才开）：AI 调用**花钱** ⇒ 常开须雷明示（成本纪律）。
 *   ③ **幂等 + 省一次调用**：该 `beadId` 已有决断（`dec_<beadId>`）⇒ **直接跳过**（连 AI 都不调）。
 *   ④ **可回退**：写出的条目带 `originYaoChange`，可用 `apply-decision.js --revert` 一键撤。
 *
 * ── 与既有件的关系（判例㉑ 单入口）────────────────────────────────────────
 *   · 判定：`services/decisionJudge.js`（不在此重写 prompt/解析）
 *   · 写口：`services/decisionScheduleWriter.js`（不在此重写落库）
 *   · 本模块只负责**触发时机 + 开关 + 幂等 + 埋点**。
 *
 * ── 本批追加（TD-20261106-ACTION-DOMAIN-P2 · 令 §二 P2-3：**非阻塞双写**）────────
 *   ★`_run` 末尾（`落档` 探针之后、`return` 之前）加 try/catch 双写块：
 *     ① `shadowPromiseProbe`（承诺未落·只记不落）② `buildShadowAction` 非空 ⇒ `ActionWriter.createAction`
 *     （标 `metadata.phase='P2-shadow'`·幂等）。
 *   ★不改返回值、失败静默、**不接读口**（影子行动无任何下游消费）；
 *   ★回滚 = 删该 try/catch 块 + 跑 `scripts/action-shadow-p2-clean.js`。
 * ═══════════════════════════════════════════════════════════════════════════
 */

'use strict';

const Logger = require('../utils/logger');

/** ★ENV 兜底（开发用·**不是**玩家可见面）：`DECISION_AUTOWIRE=1` 直接放行 */
function isEnvOn() {
  return String(process.env.DECISION_AUTOWIRE || '') === '1';
}

/**
 * ★★设置读取（**链路侦察第三段：后端到底读到了什么**）
 *   来源优先级：**用户设置**（`UserSettings.features.characterAutonomy`·玩家在设置中心可改）∨ **ENV 兜底**。
 *   ★探针 `决断-设置` 会**逐次记下"读到的值 + 来源 + userId"** ——
 *     这正是防「设置改了、后端没读到」的那道闸（该项目有过前科：提示词只存前端、后端零消费）。
 * @returns {Promise<{on:boolean, source:string, userId:string}>}
 */
async function resolveEnabled({ saveId, userId: givenUserId = null } = {}) {
  let userId = givenUserId ? String(givenUserId) : '';
  try {
    const { UserSave, UserSettings } = require('../models');
    if (!userId && saveId) {
      const sv = await UserSave.findById(saveId).select('userId').lean();
      userId = String(sv?.userId || '');
    }
    if (userId) {
      const us = await UserSettings.findOne({ userId }).select('features.characterAutonomy').lean();
      const on = us?.features?.characterAutonomy === true;
      if (on) return { on: true, source: '用户设置', userId };
      if (isEnvOn()) return { on: true, source: 'env兜底', userId };
      return { on: false, source: '用户设置', userId };
    }
  } catch (e) {
    Logger.warn('[DecisionAutoWire] 读用户设置失败（降级看 ENV）:', e.message);
  }
  return { on: isEnvOn(), source: isEnvOn() ? 'env兜底' : '无来源', userId };
}

/** 兼容旧签名的同步判据（**只看 ENV**）——真正的门在 `_run` 里的 `resolveEnabled` */
function isEnabled() {
  return isEnvOn();
}

/** ★S7 件①：同辰决断上限（第 1 次决断 + 第 2 次改主意；第 3 次起只准回话） */
const SAMECHEN_DECISION_CAP = 2;
/**
 * ★★TD-20261125-GUANWAI-G1C2A（甲-1 · 件①）：`metadata.intendedLine` 的字数上限。
 *   令 §二·件①：「只存一句·取被拒的第一条·超过 120 字截断」⇒ 常量取出，锚可读。
 */
const INTENDED_LINE_MAX = 120;
/** 进程内计数（键 = saveId|characterId|chenIndex）——**不落库**：这是降噪闸，不是账 */
const _sameChenCounters = new Map();
/**
 * ★S7 件①：同辰计数 +1 并返回本辰第几次。
 *   取不到辰 ⇒ 返回 1（**不闸**·宁可少拦也不错拦）。
 */
function _sameChenCapIncrement(saveId, characterId, gameTime) {
  let chen = null;
  try { chen = require('./characterPositionAuthority').chenIndex(gameTime); } catch (_) { chen = null; }
  if (chen == null) return 1;
  const key = `${String(saveId || '')}|${String(characterId || '')}|${chen}`;
  const n = (_sameChenCounters.get(key) || 0) + 1;
  _sameChenCounters.set(key, n);
  if (_sameChenCounters.size > 500) {
    const first = _sameChenCounters.keys().next().value;
    if (first) _sameChenCounters.delete(first);
  }
  return n;
}

/**
 * ★★TD-20261125-GUANWAI-G1C3（闲聊分层 · 雷 2026-11-25 定音）· **经验层判据**（纯函数·可锚）
 *
 * 口径：**留痕的经历都该被千目凝珠架构所知** ⇒ **分层不做排除**，只作月/年节**取材优先级**。
 *   · `plot`（事）= 该决断带 `action`（她为此动了身）**或**带 `changes`（她改了作息/日程）；
 *   · `life`（生活）= **纯 `send`**（无 action、无 changes）；
 *   · 加严：**同一辰第 3 条起** ⇒ 一律 `life`（与 `SAMECHEN_DECISION_CAP` 同源——上限之外她只剩回话）。
 *
 * ★**只读决断形状·不解析文本**（本函数里没有一句自然语言判据）。
 * ★`changes` 的"有内容"与写侧 `decisionScheduleWriter.js:144` **同口径**（`location || activity`）：
 *   避免"同一语义两处各算一次"（判例㉑）；且 `changes:{interactable:true}` 这类没有 location/activity
 *   的不算"改了作息"——否则几乎每条决断都会被标成 plot，分层就失真了。
 * ★**必须在同辰降级之前取**（降级会清掉 `action/changes`；在其后算会把"她本来动了身"读丢，
 *   因也会从 `同辰第N条` 退化成 `纯send`）。
 *
 * @param {Object} decision - `decisionJudge.parseDecision` 的产物（`action`/`changes`/`send`）
 * @param {Number} sameChenIndex - 本辰第几次决断（`_sameChenCapIncrement` 的读数）
 * @returns {{layer:'plot'|'life', cause:'有action'|'有changes'|'纯send'|String}}
 */
function resolveExperienceLayer(decision, sameChenIndex = 1) {
  const n = Number(sameChenIndex) || 1;
  if (n > SAMECHEN_DECISION_CAP) return { layer: 'life', cause: `同辰第${n}条` };
  const d = decision || {};
  const act = d.action;
  if (act && typeof act === 'object' && Object.keys(act).length > 0) {
    return { layer: 'plot', cause: '有action' };
  }
  const ch = (d.changes && typeof d.changes === 'object') ? d.changes : null;
  const changedSchedule = !!(ch && (String(ch.location || '').trim() || String(ch.activity || '').trim()));
  if (changedSchedule) return { layer: 'plot', cause: '有changes' };
  return { layer: 'life', cause: '纯send' };
}

/**
 * ★S7 件③（话-契约检测针·雷 2026-11-24「做完吧」）：**只统计、不阻断**。
 *
 * 病（F-20b）：真机 13:36 她说「**不去**销魂蚀骨楼了」，而同一批 `changes.location` 仍是销魂蚀骨楼
 * ⇒ 玩家读到"说不去却去了"。本件**不判对错、不改行为**，只把这种"话与契约打对台"的样本记下来，
 * 供 S7B 撤回判据校准。
 *
 * ★为什么用**纯函数**判：可锚测（不连库）；且判据是**否定词 + 该场景名同句**，不涉语义理解。
 * @param {{text:String, sceneName:String, sceneId:String}} p
 * @returns {{conflict:Boolean, hitWord:String}}
 */
const VERBAL_NEG_RE = /(不去|不到|别去|不往|先不|算了|不去那|不过去|不来了|不去了)/;
function detectVerbalConflict({ text = '', sceneName = '', sceneId = '' } = {}) {
  const t = String(text || '');
  const nm = String(sceneName || '').trim();
  if (!t || !nm) return { conflict: false, hitWord: '' };
  const neg = t.match(VERBAL_NEG_RE);
  if (!neg) return { conflict: false, hitWord: '' };
  // 否定词与场景名"同句"（不跨句号/换行）且距离 ≤ 20 字
  const i = t.indexOf(nm);
  if (i < 0) return { conflict: false, hitWord: '' };
  const around = t.slice(Math.max(0, i - 20), Math.min(t.length, i + nm.length + 8));
  const m = around.match(VERBAL_NEG_RE);
  return m ? { conflict: true, hitWord: m[1] } : { conflict: false, hitWord: '' };
}

/**
 * ★★TD-20261125-GUANWAI-G1C1（令 §二）：**出发地兜底**（纯函数·可锚测）。
 *
 *  病（F-25）：`_run` 取她位置（`resolveNpcFromScene`）拿不到 ⇒ `herSceneId=''`
 *    ⇒ `actionDomainService` 乙案「路程未知不落」⇒ 无珠 seek 真落行动 **0/5**。
 *  药：判面读数为空时，用**本辰日程位置**兜底（不猜、不新增查询）：
 *    ① `inputs.herSceneId`（`collectInputs` 已算过·零新增查询）
 *    ② 仍空 ⇒ `inputs.nowSchedule` 本辰位置（同源·同一次判定）
 *    ③ 都空 ⇒ 保持空（''）
 *  ★判面有值 ⇒ **原样返回（不得被日程覆盖）**；`source` 只三值：判面/日程/无。
 *  ★为什么不传 `wantEnroute`：它在途时返回哨兵串（`__enroute__:to:remain`）**不是场景 id**
 *    ⇒ `resolveMoveCost` 解析失败 ⇒ 仍是"路程未知"。
 *
 * @param {{judgedSceneId?:String, herSceneId?:String, nowScheduleLocation?:String}} p
 *   · `judgedSceneId` = 位置权威读数（`resolveNpcFromScene` 结果）
 *   · `herSceneId` = 判面快照（`inputs.herSceneId`）
 *   · `nowScheduleLocation` = 本辰日程位置（`inputs.nowSchedule` 当前辰）
 * @returns {{sceneId:String, source:('判面'|'日程'|'无'), judgeEmpty:Boolean}}
 */
function _pickDepartureScene({ judgedSceneId = '', herSceneId = '', nowScheduleLocation = '' } = {}) {
  const _clean = (v) => String(v == null ? '' : v).trim();
  const primary = _clean(judgedSceneId);
  if (primary) return { sceneId: primary, source: '判面', judgeEmpty: false };
  const snapshot = _clean(herSceneId);
  if (snapshot) return { sceneId: snapshot, source: '日程', judgeEmpty: true };
  const scheduled = _clean(nowScheduleLocation);
  if (scheduled) return { sceneId: scheduled, source: '日程', judgeEmpty: true };
  return { sceneId: '', source: '无', judgeEmpty: true };          // ★不猜
}

/**
 * 本辰日程位置（**只读判面输入·不另算**）：
 *   真实形状 = 12 辰数组（`decisionJudge.collectInputs` 的 `nowSchedule[hour].sceneId`）；
 *   兼容对象形状（`{location, activity}`·老锚/旧调用）。
 */
function _nowScheduleLocationOf(inputs) {
  const ns = inputs && inputs.nowSchedule;
  if (!ns) return '';
  if (Array.isArray(ns)) {
    const hour = Number(inputs && inputs.hour);
    const row = Number.isFinite(hour) ? ns[hour] : null;
    return row ? (row.location || row.sceneId || '') : '';
  }
  if (typeof ns === 'object') return ns.location || ns.sceneId || '';
  return '';
}

/** 取她这批 send 里的全部话（去空） */
function _sendTextOf(decision) {
  const arr = Array.isArray(decision && decision.send) ? decision.send : [];
  return arr.map((s) => (s && typeof s === 'object' ? String(s.content || '') : '')).filter(Boolean).join(' ');
}

/** ★S7 件③ 包装：查一次场景名（只在"她给了 location 且说了话"时才查）→ 判 → 只打针 */
async function probeVerbalConflict({ characterId, characterName = '', decision }) {
  try {
    const loc = String((decision && decision.changes && decision.changes.location) || '');
    const text = _sendTextOf(decision);
    if (!loc || !text) return false;
    const { Scene } = require('../models');
    const sc = await Scene.findOne({ sceneId: loc }).select('sceneName').lean();
    const nm = String((sc && sc.sceneName) || '').trim();
    if (!nm) return false;
    const r = detectVerbalConflict({ text, sceneName: nm, sceneId: loc });
    if (!r.conflict) return false;
    try {
      require('../utils/probeLogger').probe('决断-言行冲突',
        `角色=${characterName || characterId} 否定词=${r.hitWord} 场景=${nm} 落地=${loc} 话=${text.slice(0, 60)}`);
    } catch (_) { /* 埋点静默 */ }
    return true;
  } catch (_) { return false; }
}

function _probe(msg) {  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') probe('决断-自动连线', msg);
  } catch (_) { /* 埋点不许成为故障源 */ }
}
function _probeSetting(msg) {
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') probe('决断-设置', msg);
  } catch (_) { /* 静默 */ }
}

/**
 * ★「变」落账后的钩子（**同步返回、异步执行**·fire-and-forget）
 *   ★开关判定**移进异步体**（要读用户设置 ⇒ 必须异步）；此处**不读库、不阻塞**。
 * ★★2026-09-23（`TD-20260923-MAINLINE-A` 第2步①）：新增 `forceStrength` 透传。
 *   ★**为什么必须在这里收**：写侧闸（`decisionScheduleWriter.applyDecision`）要读
 *   「新变级别 vs 既有 `reopenLevel`」，且 `originYaoChange` 要写**势快照**——
 *   而**两个键的生产者曾经都是 0**：
 *     · `level` 收到了却只进探针（旧 `_run:137`）⇒ **丢掉**；
 *     · `forceStrength` **根本没人传**（`recordYaoChange` 侧收，见 `:299`）。
 *   ⇒ 不补这一段，闸与两键**静默失效**（锁位表 §三-1）。★所有键都进 `yaoChange`（**结构侧**），
 *     **不新增任何 AI 输出键**（`decisionJudge.parseDecision` 白名单仍是四键）。
 * ★★2026-10-08 更正（B6 · 雷裁 `send` 进契约）：
 *   ★上一段里「**白名单仍是四键**」**已过时** —— `parseDecision` 现为**五键**（+★`send`）。
 *   ★但要分清**两类键**（这是那句话当初的本意，仍然成立）：
 *     · `level` / `forceStrength` = **结构侧键**（来自"变"，**不是 AI 说出来的**）⇒ 不许进 AI 输出；
 *     · `send` = ★**AI 输出键**（她主动要说的话）⇒ **经雷裁后**才进。
 *   ⇒ ★**准确说法**：**结构侧键一律不许进 AI 输出**；AI 输出键的**增删必须经雷裁**。
 */
function onYaoChange({ saveId, gameId, characterId, beadId, changedYao = [], level = '', forceStrength = undefined } = {}) {
  // ★★2026-10-10（`TD-20261010-YAOCHANGE-WIRE` · 雷裁「问一取甲」）：
  //   ★**`beadId` 从"参数闸"改为"可选来路锚"**。
  //   ★根因（四条 `file:line` 实读）：★"**日/月复核**"这条路径**按设计没有珠**
  //     （`models/userSave.js:116-117` 本仓自记：「`beadId` 在日/月复核路径恒为空串」）
  //     ⇒ 旧闸 `!beadId` 把它判成"参数不全"**直接跳过** ⇒ ★★**她的自主行动在这条路上永不可能发生**。
  //   ★★而这里**最坏的不是跳过**：★是**跳过发生在 `resolveEnabled`（自主开关）之前**
  //     ⇒ ★**开关开不开都一样** ⇒ 一个"没有珠"的合法状态，伪装成了"参数错了"。
  //   ⇒ 现：闸只留**真缺参数**（`saveId` / `characterId`）；★`beadId` 空 ⇒ 走**无珠分支**（`_run` 内派生幂等键）。
  //   ★`beadId` 仍是**来路锚**（进 `dec_*` 记录与 `originYaoChange.beadId`）⇒ 有值必须透传，**不丢**。
  if (!saveId || !characterId) {
    _probe(`跳过=参数不全 档=${saveId || '-'} 角色=${characterId || '-'} 珠=${beadId || '-'}`);
    return;
  }
  setImmediate(() => {
    _run({ saveId, gameId, characterId, beadId, changedYao, level, forceStrength })
      .catch((e) => Logger.warn('[DecisionAutoWire] 连线失败（静默·不阻塞主链）:', e.message));
  });
}

/**
 * ★★2026-11-05（TD-20261104-VOICE-B2 · 雷裁乙）：**玩家消息直接触发她的决断**（回应路）。
 * ★与 `onYaoChange` 的分工：★`onYaoChange` = **自主路**（势跨门槛 ⇒ 她自己想做）；
 *   ★`onPlayerMessage` = **回应路**（玩家发消息 ⇒ 她收到了 ⇒ 她决定回不回）。
 * ★**两条路分开** —— ★自主 ≠ 回应（会典 110 §二 · 雷 2026-11-04 裁乙）。
 * @param {Object} p
 * @param {String} p.saveId
 * @param {String} p.characterId
 * @param {String} p.messageContent 玩家说的话（★进 prompt 的"她收到了你的话"段）
 * @param {String} p.messageEntryId 玩家消息的 entryId（★来路锚）
 * @param {String} [p.gameId]
 */
function onPlayerMessage({ saveId, gameId, characterId, messageContent = '', messageEntryId = '' }) {
  if (!saveId || !characterId) {
    _probe(`跳过=参数不全 档=${saveId || '-'} 角色=${characterId || '-'} 玩家消息=${messageContent ? '有' : '无'}`);
    return;
  }
  // ★回应路：玩家消息直接触发决断（不走势门槛 · 走"她收到了你的话"）
  setImmediate(() => {
    _run({
      saveId, gameId, characterId,
      beadId: messageEntryId,           // ★来路锚 = 玩家的消息珠
      changedYao: [],                   // ★回应路没有爻变（★不是"她自己想做"，是"你说了她回"）
      level: 'chen',                    // ★回应路 = 辰级（即时）
      playerMessage: messageContent     // ★玩家说的话（进 prompt 的"她收到了你的话"段）
    }).catch((e) => Logger.warn('[DecisionAutoWire] 回应连线失败（静默·不阻塞主链）:', e.message));
  });
}

/** 实际执行体（可被测试独立调用·**不再依赖调用方是否先查开关**）
 *
 * ★★2026-10-08（P3 第十轮 M5 抓获）：**新增可注入依赖缝 `deps`**。
 *   ── 为什么必须加 ──────────────────────────────────────────────────────────
 *     P3 实测：把本函数里的 `if (sends.length) {` 改成 `if (false && sends.length) {`
 *     （**摘掉整条 AI 接线**）⇒ **12 套 / 119 例全绿** ⇒ ★**"接线被写上了"这件事当时没有任何锚**。
 *     ★这与第六轮 `M10`（`P9` 只钉被调函数、漏了调用方）**同族**：
 *       **行为锚必须钉到"接线的调用点"**，而不只钉两端各自的能力。
 *   ── 缝怎么用 ─────────────────────────────────────────────────────────────
 *     默认 `deps = null` ⇒ 全部走真实 `require`（**生产行为零变化**）；
 *     测试可注入 `{ Judge, Writer, Exec }` 桩 ⇒ ★**不需要 AI、不需要写库**即可验证接线。
 *   ★**生产路径不传 `deps`** ⇒ 本改动对生产**零影响**（不是"为测试而改生产行为"）。
 */
async function _run({ saveId, gameId, characterId, beadId, changedYao = [], level = '', forceStrength = undefined, playerMessage = '', deps = null } = {}) {
  const { CharacterSchedule, UserSave } = require('../models');

  // ★★2026-11-16（INV-DECISION-BLACKBOX §五 残留黑盒补齐）：**触发源三分**——
  //   「哪条路触发的」此前只能事后考古（按 beadId 有无/级推断）⇒ 现在**进针文**。
  //   三分：回应路（玩家消息·onPlayerMessage）/ 辰变路（有珠·封珠爻变落账）/ 复核路（无珠·日/月复核）。
  const src = playerMessage ? '回应' : (beadId ? '辰变' : '复核');

  // ★★P-3b（2026-12-12 雷定音）：**background 档不参与自主决断**（含 seek/goto 行动）。
  //   · 只拦"自主"两路（辰变 / 复核）；**回应路保留**（玩家说话她要能回应）。
  //   · 失败按放行（importanceTier 读不到 ⇒ null ⇒ 不拦）。
  if (src !== '回应') {
    const importanceTier = require('./importanceTier');
    if (await importanceTier.isBackground(characterId)) {
      _probe(`跳过=background 面=决断 角色=${characterId} 路=${src}`);
      try { require('../utils/probeLogger').probe('分层-跳过', `面=决断 角色=${characterId} 路=${src} 档=background`); } catch (_) { /* 埋点静默 */ }
      return { skipped: 'background-tier', source: src };
    }
  }

  // ★★第一道门：**读设置**（并留痕"读到了什么"）
  const gate = await resolveEnabled({ saveId });
  _probeSetting(`读到=${gate.on ? 'on' : 'off'} 来源=${gate.source} userId=${gate.userId || '-'} 角色=${characterId} 依据珠=${beadId || '-'} 级=${level || '-'}`);
  if (!gate.on) return { skipped: 'setting-off', source: gate.source };

  // ★gameId 反查（写口不传它）：从存档取，而不是猜
  //   ★2026-10-10（本令）：★**无珠时同时取 `worldState.gameTime`** —— 派生幂等键要用它
  let gid = gameId;
  let saveGameTime = null;
  if (!gid || !beadId) {
    const save = await UserSave.findById(saveId).select('gameId data.worldState.gameTime').lean();
    gid = gid || save?.gameId || '';
    saveGameTime = save?.data?.worldState?.gameTime || null;
  }
  if (!gid) { _probe(`跳过=取不到 gameId 档=${saveId} 依据珠=${beadId || '-'}`); return { skipped: 'no-gameId' }; }

  // ★★幂等键（`TD-20261010-YAOCHANGE-WIRE` · 雷裁「问一取甲」）：
  //   · **有珠**（辰级路）⇒ ★**逐字仍是 `dec_<beadId>`**（★既有账一条都不动）；
  //   · **无珠**（日/月复核路）⇒ ★**派生键**，粒度**跟 `level` 走**：
  //       辰级 ⇒ 辰序 · 日级 ⇒ 日 · 月级 ⇒ 月；★取不到时间 ⇒ 退 `nodate`（**仍幂等**，不炸）。
  //   ★为什么不取乙案"同辰同角色只跑一次"作**唯一**判据：★那会把"无珠"与"有珠"**混成一格**，
  //     丢掉"哪一级的复核跑过了"这层信息；★派生键**自陈出身**（`nobead` / 级 / 时间片）。
  let slot = 'nodate';
  if (!beadId) {
    const gt = saveGameTime || {};
    const d = Number(gt.day), m = Number(gt.month), h = Number(gt.hour);
    if (Number.isFinite(h)) slot = (level === 'month') ? `m${m || 0}` : (level === 'day' ? `d${d || 0}` : `h${h}`);
  }
  const scheduleId = beadId ? `dec_${beadId}` : `dec_nobead_${level || 'unknown'}_${slot}`;
  // ★★**无珠分支必须留痕** —— 否则"派生键生效"与"从来没跑到"在日志上**同形**
  //   （`TEST-GUIDE §4.1` 第四律：★"看不到某针"不许直接读成"没发生"）
  if (!beadId) {
    _probe(`无珠分支 角色=${characterId} 级=${level || '-'} 幂等键=${scheduleId} 存档时间=${JSON.stringify(saveGameTime)}`);
  }

  // ③ 幂等 + 省一次 AI 调用：已有该决断 ⇒ 跳过
  const existing = await CharacterSchedule.findOne({ characterId: String(characterId), gameId: gid, saveId })
    .select('specialSchedules.scheduleId').lean();
  if ((existing?.specialSchedules || []).some(s => s.scheduleId === scheduleId)) {
    _probe(`跳过=已存在 角色=${characterId} 依据珠=${beadId} id=${scheduleId}`);
    return { skipped: 'exists', scheduleId };
  }

  const Judge = (deps && deps.Judge) || require('./decisionJudge');
  // ★★2026-10-26（判官层甲·雷裁）：把 `changedYao`/`level` 传给判官 ——
  //   无珠复核路的"来路"不是珠，是**这次变本身**（`yaoHistory` 里的 entry）；
  //   ★不传它 ⇒ 判官连"发生了什么变"都看不见 ⇒ 必拒。
  // ★★2026-11-05（TD-20261104-VOICE-B2 · 雷裁乙）：回应路把 `playerMessage` 传给判官
//   —— ★"她收到了你的话"进 prompt（★不是"她自己想做"，是"你说了她回"）。
const judgeRes = await Judge.judge({ gameId: gid, saveId, characterId, beadId, changedYao, level, playerMessage, timeoutMs: 120000 });
  if (!judgeRes.ok || !judgeRes.decision) {
    _probe(`判定未通过 角色=${characterId} 依据珠=${beadId || '-'} 理由=${judgeRes.why || judgeRes.degraded}`);
    // ★★2026-10-26（判官层甲·雷裁）：无珠复核路**已不再被闸**（`decisionJudge.js` 的守恒律已改为
    //   "无珠但有变 ⇒ 放行"）⇒ ★此处仍见"未通过" ⇒ ★是**别的原因**（AI 配置 / 判定失败 / 空改）⇒ 如实报。
    if (!beadId) {
      _probe(`★无珠复核路·判官通过但未通过 角色=${characterId} 级=${level || '-'} 理由=${judgeRes.why || judgeRes.degraded} —— ★判官层甲已裁（见 TD-20261010-YAOCHANGE-WIRE）`);
    }
    return { skipped: 'judge', why: judgeRes.why || judgeRes.degraded };
  }

  // ★★S7 件①（同辰决断闸·雷 2026-11-24「现在可以继续同辰决断闸」）：
  //   病（F-20a）：同一辰内她可以因**多条不同传音**连续决断（真机 13:35:07 与 13:36:11 相隔 64 秒），
  //   结果"一分钟改两次口"——**不是不能改主意**（改主意是合法的，由 S7B 位移撤回承接），
  //   而是"同一辰里只准改一次"。
  //   药：同辰同角色回应路决断**上限 2 次**（第 1 次决断 + 第 2 次改主意）；第 3 次起**只准回话**：
  //      清掉 `changes/action/hours`（不再改日程、不再动身），只保留 `send`（她仍会回你一句）。
  //   ★口径：改主意**不需要新能力**，只需要**次数上限**；上限耗尽后她仍能说话 ⇒ 不会"突然不理人"。
  const _chenCap = _sameChenCapIncrement(saveId, characterId, (judgeRes.inputs && judgeRes.inputs.gameTime) || null);
  // ★★TD-20261125-GUANWAI-G1C3（闲聊分层）：**经验层在这里定**（只读决断形状·不解析文本）——
  //   ★必须在下面"同辰超限降级"**之前**取：降级会清 `action/changes`，在其后算就会
  //     把"她本来动了身"读丢（因也会从 `同辰第N条` 退化成 `纯send`）。
  const _expLayer = resolveExperienceLayer(judgeRes.decision, _chenCap);
  // ★S7 件③：话-契约冲突**只统计不阻断**（不去改她的决定，只把样本记下来）
  await probeVerbalConflict({ characterId, characterName: judgeRes.inputs && judgeRes.inputs.characterName, decision: judgeRes.decision });
  if (_chenCap > SAMECHEN_DECISION_CAP) {
    try {
      const d = judgeRes.decision || {};
      if (d.changes && typeof d.changes === 'object') d.changes = {};
      d.action = null;
      d.hours = [];
      _probe(`决断-同辰闸 降级=只回话 角色=${characterId} 依据珠=${beadId || '-'} 本辰第=${_chenCap} 次 上限=${SAMECHEN_DECISION_CAP}`);
    } catch (_) { /* 埋点静默 */ }
  }

  if (!beadId) {
    _probe(`★无珠复核路·判官通过 角色=${characterId} 级=${level || '-'} 依据=变本身 —— ★判官层甲已裁（见 TD-20261010-YAOCHANGE-WIRE）`);
  }

  // ★★★B6「AI 接线」（2026-10-08 · 雷裁：`send{content,channel}` **进决断契约** + **可以先只发传音**）──
  //   ★**写口唯一**：本文件**不自己写珠子**，只调 `decisionSendExecutor`（它只调 `messageBeadService`）
  //     ⇒ 信物闸 / 信道开闸闸 / 同场景闸 / 到达门 / 防刷屏 **全由服务层统一把守**。
  //   ★**失败不拖垮别的事**：传音失败**只如实回传**，不改变日程/位置结果（两件事）。
  //
  // ★★2026-11-17（TD-20261117-DECISION-SEND-ORDER·雷裁甲·真机抓获）——**传音必须在"落地写位置"之前**：
  //   病（3516 档 08:38:53 真机）：她的决断落地=`<玩家所在场景>` 且**无 seek action** ⇒ `applyDecision`
  //   当场把她的位置写成玩家场景；随后 `executeSends` 过**同场景闸**（判据读**实时位置**）⇒ 必拒
  //   `same-scene` ⇒ 「她明明回了一句话，却被自己的脚步吃掉」。
  //   ★对照：同日 银蕊/林婉 的决断是 `action=seek/character:player`（位置归行动域·**不立即写**）
  //     ⇒ 同一辰里传音**照常发出**。⇒ 不是偶发，是**顺序×两种落地形态**的必然差。
  //   ★药（甲案·最小）：**先说话，后动身** —— 发信那一刻她还在原场景，同场景闸判据**不用改**（定音②不动）；
  //     位置随后由 `applyDecision` 照旧写。★`message-only` 决断仍会走到这里（与旧注释担心的"早返回"无关：
  //     传音块本来就与 `applyRes` 无依赖）。
  //   ★乙案（更严谨·候后续）：同场景闸改用**决策时快照**（`inputs.herSceneId` + `player.sceneId`）——
  //     本批不做，因为它改的是**定音② 的判据口径**（发送时 → 决策时）。
  const sends = Array.isArray(judgeRes.decision.send) ? judgeRes.decision.send : [];
  let sendRes = { results: [], sent: 0, failed: 0 };
  if (sends.length) {
    // ★★TD-20261125-GUANWAI-G1C3（闲聊分层·令 §三-1 针）：**一条决断一层** ⇒ 本条决断的全部传音珠同层。
    //   ★针文口径逐字：`传音-分层 角色= 依据珠= 层=plot|life 因=有action|有changes|纯send|同辰第N条`
    _probe(`传音-分层 角色=${judgeRes.inputs?.characterName || characterId} 依据珠=${beadId || '-'} `
      + `层=${_expLayer.layer} 因=${_expLayer.cause}`);
    const Exec = (deps && deps.Exec) || require('./decisionSendExecutor');
    sendRes = await Exec.executeSends({
      gameId: gid, saveId, characterId,
      gameTime: judgeRes.inputs?.gameTime || undefined,
      // ★★TD-20261117-POSTIME（丙）：改传**她的决策时场景快照** `inputs.herSceneId`。
      //   改前写的是 `inputs.sceneId` —— 而 `collectInputs` **从来没有这个键** ⇒ `fromSceneId` 恒 undefined
      //   ⇒ `messageMeta.fromSceneId` 一直空（`trace` 留痕信道缺场景；同场景闸也只能读实时位置）。
      fromSceneId: judgeRes.inputs?.herSceneId || undefined,
      // ★★TD-20261125-GUANWAI-G1C3：经验层**只下传**（判据在上面一处；执行器不重判）
      experienceLayer: _expLayer.layer,
      sends
    });
    // ★消费针（与上面那条同族）：说清"她这次说了几句话、成了几条"
    //   ★注意：本文件的 `_probe(msg)` **只收一个参数**（首版我写成两参 ⇒ 第二个会丢）
    //   ★2026-11-16（残留黑盒③补齐）：补 `源=` 与 `话=`（首条摘要·单行纪律·去换行）
    const _preview = String((sends[0] && sends[0].content) || '').replace(/\s+/g, ' ').slice(0, 30);
    _probe(`传音-决断-被消费 角色=${judgeRes.inputs?.characterName || characterId} 依据珠=${beadId} `
      + `共=${sends.length} 成=${sendRes.sent} 败=${sendRes.failed} 源=${src} 话=${_preview || '-'}`);
  }

  const Writer = (deps && deps.Writer) || require('./decisionScheduleWriter');
  const applyRes = await Writer.applyDecision({
    gameId: gid, saveId, characterId,
    characterName: judgeRes.inputs?.characterName || '',
    // ★★2026-09-23 第2步②：两键**从结构侧 `yaoChange` 进写口**（此前 `level` 只进下面那行探针 ⇒ 丢掉；
    //   `forceStrength` 从未被传）。★写口据此写 `originYaoChange.reopenLevel`/`forceStrength`
    //   + 过「再动级别」闸。★不新增 AI 输出键。
    yaoChange: {
      beadId,
      changedYao: judgeRes.inputs?.yaoChange?.changedYao || changedYao,
      at: new Date(),
      level: level || '',                     // ★缺 ⇒ ''（写侧按"缺失"处置：不写 reopenLevel + fail-open）
      forceStrength: (typeof forceStrength === 'number' && Number.isFinite(forceStrength)) ? forceStrength : undefined
    },
    decision: judgeRes.decision
  });

  // ★2026-11-16（残留黑盒①②补齐）：`源=`（触发源三分）+ `耗时=`（judgeRes.latencyMs·成本可聚合）
  _probe(`落档 角色=${judgeRes.inputs?.characterName || characterId} 依据珠=${beadId} 级别=${level || '-'} `
    + `势=${(typeof forceStrength === 'number' && Number.isFinite(forceStrength)) ? forceStrength.toFixed(3) : '-'} `
    + `时辰=${JSON.stringify(judgeRes.decision.hours)} 范围=${judgeRes.decision.scope} applied=${applyRes.applied} 模式=${applyRes.mode} 源=${src} 耗时=${judgeRes.latencyMs ?? '-'}ms`);

  // ══════════════════════════════════════════════════════════════════════════════
  // ★★TD-20261106-ACTION-DOMAIN-P2（令 §二 P2-3）：**非阻塞双写** —— 决断 → 影子行动
  //   ★位置：`Writer.applyDecision` 与「落档」探针**之后**、`return` **之前**。
  //   ★纪律（令 §二 总约束）：
  //     · **不改** `applyRes` / `sendRes` / 返回值（日程与传音各按各的如实回传，行动是第三件事）；
  //     · **异常一律静默**（只探针）——双写失败**不许**影响已落账的日程与已发出的传音；
  //     · ★本批**不接读口**：影子行动只落 `actions`，没有任何下游消费（令 §五-6）。
  //   ★流程：① 承诺未落（无论有无 action 都跑·只记不落）
  //           ② 合法 `seek→player` 且 hours 非空 ⇒ `ActionWriter.createAction`（幂等·失败静默）
  // ══════════════════════════════════════════════════════════════════════════════
  try {
    const { ActionWriter, buildShadowAction, shadowPromiseProbe } = require('./actionDomainService');
    const wireCharacterName = judgeRes.inputs?.characterName || characterId;
    // ① 承诺未落（只记不落）
    shadowPromiseProbe({ decision: judgeRes.decision, characterName: wireCharacterName, beadId });
    // ② 影子行动（无 action / hours 空 / 非 seek→player ⇒ payload=null ⇒ 不写）
    // ★★TD-20261124-POSTIME-A（甲案 A·行动域 clamp）：把**她当前场景**与**当前辰**交给生成处
    //   ——`buildShadowAction` 据此判"跨场景 ⇒ 至少次辰"（与位移支同一口径）。
    //   ★取数用**位置权威**（判例㉑·不另算日程）；任一取不到 ⇒ 传空 ⇒ 生成处不 clamp（保持旧语义）。
    let herSceneId = '';
    let nowChen = null;
    let nowHour = null;
    let moveCost = null;
    // ★★TD-20261125-GUANWAI-G1C1：出发地针的局部状态（**每次决断恰好一条**·成功/失败都打）
    let _departureProbed = false;
    let _departureSource = '';
    let _departureJudgeEmpty = true;
    const _probeDeparture = () => {
      if (_departureProbed) return;
      _departureProbed = true;
      const tail = String(herSceneId || '').split('/').filter(Boolean).pop() || '';
      _probe(`内驱-出发地 角色=${judgeRes.inputs?.characterName || characterId} `
        + `来源=${_departureSource || '无'} 值=${tail} 判面空=${_departureJudgeEmpty ? '是' : '否'}`);
    };
    try {
      const PA = require('./characterPositionAuthority');
      const { UserSave } = require('../models');
      const sv = await UserSave.findById(saveId).select('data').lean();
      const gt = judgeRes.inputs?.gameTime || null;
      nowChen = gt ? PA.chenIndex(gt) : null;
      nowHour = gt && gt.hour != null ? Number(gt.hour) : null;
      if (gt) {
        herSceneId = String(await PA.resolveNpcFromScene({
          // ★★F-31b（2026-12-12 · 令 TD-20261212-F31B · 暗卫 P1）：原写 `gameId`（入参），
          //   复核路调用方不传 ⇒ `scheduleService.js:354` 的 `!gameId` 0ms 短路 ⇒ 位置权威恒空
          //   ⇒ 起点走日程兜底（真机 05:10:49.115 `companion-npc-from 起点=FALLBACK`）。
          //   `gid` 在 :361 有非空保证 ⇒ 与 action 写口同源。
          gameId: gid, saveId, gameTime: gt, fallback: '',
          saveData: (sv && sv.data) || null, characterId,
          purpose: 'decision'          // ★S4 件A：决策链专用超时（1200ms·宁可等也不许读成空）
        }) || '');
      }
      // ★★TD-20261125-GUANWAI-G1C1（令 §二）：**取她位置这一处的兜底** ——
      //   判面读数（`resolveNpcFromScene`）为空时，用**本辰日程位置**兜底：
      //     ① `judgeRes.inputs.herSceneId`（`collectInputs` 已算·零新增查询）
      //     ② 仍空 ⇒ `judgeRes.inputs.nowSchedule` 本辰位置（同源·同一次判定）
      //     ③ 都空 ⇒ **保持空**（不猜 ⇒ 乙案「路程未知不落」照旧）。
      //   ★不改调用点语义：判面有值 ⇒ 原样用之（**不许被日程覆盖**）；不传 `wantEnroute`（哨兵串不是场景 id）。
      _departureJudgeEmpty = !String(herSceneId || '').trim();
      const _dep = _pickDepartureScene({
        judgedSceneId: herSceneId,
        herSceneId: judgeRes.inputs?.herSceneId || '',
        nowScheduleLocation: _nowScheduleLocationOf(judgeRes.inputs)
      });
      herSceneId = _dep.sceneId;
      _departureSource = _dep.source;
      // ★★TD-20261124-NPCTRAVEL 第1步（定音 Q2）：路程 = `resolveMoveCost` 四档（0/1/12/360）——不另造模型。
      //   取不到 ⇒ null ⇒ 生成处**不猜**（arrive=planned·旧语义）。
      const tgtScene = String(judgeRes.inputs?.player?.sceneId || '').trim();
      if (herSceneId && tgtScene) {
        const SceneTopologyService = require('./sceneTopologyService');
        // ★★F-31b：同上——原写 `gameId` ⇒ `_loadSceneIndex(undefined)` 载全库索引（口径+性能双错）。
        moveCost = await SceneTopologyService.resolveMoveCost(herSceneId, tgtScene, { gameId: gid, silent: true });
        // ★★F-31b 留痕：出发地/路程一次读全（成功也打；`来源` 与 `内驱-出发地` 同源不重复计算）
        _probe(`行程-取数 角色=${judgeRes.inputs?.characterName || characterId} `
          + `来源=${_departureSource || '-'} 起点=${String(herSceneId).split('/').pop() || '-'} `
          + `目标=${String(tgtScene).split('/').pop() || '-'} 路程=${moveCost == null ? '未知' : moveCost} `
          + `gameId源=gid 同场=${String(herSceneId) === String(tgtScene) ? '是' : '否'}`);
      }
      _probeDeparture();          // ★C1-5：本辰决断的出发地落针（成功也留一行）
    } catch (e) {
      // ★★TD-20261124-NPCTRAVEL-S2b（遗留点·雷 2026-11-24「挤出了一个之前没发现的遗留点」）：
      //   原先是**静默**清空（`catch (_) {...}`）⇒ 位置/路程取不到时无人知道 ⇒ 下游"路程未知"兜底看起来像瞬移。
      //   纪律：降级必留痕（本仓既定）。★真机血案：林婉 `companion-npc-from 起点=FALLBACK(日程超时>400ms)` ⇒ herSceneId='' ⇒ 路程未知。
      herSceneId = ''; nowChen = null; nowHour = null; moveCost = null;
      _departureSource = '';     // 降级已清空位置 ⇒ 来源如实记为"无"（判面空保留降级前的读数）
      try {
        require('../utils/probeLogger').probe('决断-取数',
          `降级（位置/路程取不到 ⇒ 路程未知）角色=${characterId || '-'} 依据珠=${beadId || '-'} 因=${e && e.name}: ${String((e && e.message) || '').slice(0, 60)}`);
      } catch (_) { /* 埋点静默 */ }
      _probeDeparture();          // ★C1-5：失败也打（恰好一条·来源=无）
    }
    const payload = buildShadowAction({
      decision: judgeRes.decision,
      beadId,
      scheduleId: applyRes.scheduleId,
      playerSceneId: judgeRes.inputs?.player?.sceneId,
      herSceneId,
      nowChen,
      nowHour,
      moveCost
    });
    if (payload) {
      const writeRes = await ActionWriter.createAction({ ...payload, saveId, ownerId: characterId });
      // ★★TD-20261106-ACTION-DOMAIN-P4 §一 A-4：行尾补 `位置归行动域=1`
      //   —— 有合法 action ⇒ `applyDecision` 已**不写 location / 不写即时位移**（A-1/A-2）
      //      ⇒ 位置由此行动按辰结算。★本行只是把"这两件事是配对的"钉在探针上（不改任何写行为）。
      _probe(`行动域-双写 角色=${wireCharacterName} 依据珠=${beadId || '-'} `
        + `结果=${(writeRes && writeRes.created) ? '新建' : '已存在(幂等)'} `
        + `目标=${payload.target.type}:${payload.target.id} 计划辰=${payload.plannedChen} 位置归行动域=1`);
      // ★★TD-20261124-NPCTRAVEL-S5（件②·Q5）：**长途行程珠**——启程那一刻落 1 颗 `beadType='movement'`
      //   （`ownerType='character'` · 复用既有 `MovementBeadEngine.recordMovement`，**不另造形态**）。
      //   · 只在"真动了"（有位移且路程可解析）时落；同场景/路程未知（S2b 不写）⇒ 不落。
      //   · 幂等靠 `clientRequestId = npc-action:<actionId>`（引擎侧既有幂等口径）。
      //   · 失败只留探针，不许拖垮决断链。
      if (writeRes && writeRes.created && payload && payload.plannedChen != null) {
        try {
          // ★★F-31b 补裁①（2026-12-12 雷「两条都做」）：`toScene` 原**未 trim**、`fromScene` 已 trim
          //   ⇒ 纯空白差异会被误判成"不同场"而多落一颗（P3 反核 A2）。两侧统一 trim。
          const fromScene = String(herSceneId || '').trim();
          // ★★真机血案（2026-11-24 20:19 · 9856）：这里原写 `playerSceneId`——该变量在本作用域**不存在**
          //   ⇒ ReferenceError 被 catch 吞掉 ⇒ 三次行程珠全部「失败 原因=playerSceneId is not defined」。
          //   正确取法 = 判面输入里的玩家快照（与本函数其它处同源）。
          const toScene = String((judgeRes.inputs && judgeRes.inputs.player && judgeRes.inputs.player.sceneId) || '').trim();
          if (fromScene && toScene && String(fromScene) !== toScene) {
            const MovementBeadEngine = require('./movementBeadEngine');
            // ★真机 9856 · 20:47：行程-落珠 已成功但 `行动id=-` ⇒ 幂等键退化成 `npc-action:`。
            //   `createAction` 返回的是 `{created, action, reason}`（actionId 在 `action` 里）。
            const _tripActionId = String((writeRes && writeRes.action && writeRes.action.actionId) || payload.actionId || '');
            await MovementBeadEngine.recordMovement({
              fromScene: String(fromScene),
              toScene,
              // ★★F-31（2026-12-12）：原写 `gameId`——那是**入参**，本路（`onYaoChange` 无珠/复核路）
              //   调用方根本不传 ⇒ `ChronicleV2 validation failed: gameId is required`，
              //   被下面的 catch 吞成一行「行程-落珠 失败」（真机 9856 · 12-11 05:10:49 李长风）。
              //   本函数上方已反查出 `gid`（含 `saveId` 反查）⇒ 与 action 写口同源取 `gid`。
              gameId: gid,
              saveId,
              // ★F-11（真机 9856 · 20:41/20:43）：原写 `gt`——它在**上方的 try 块里**声明，
              //   本处（`if (payload)` 之后）**不可见** ⇒ ReferenceError 被 catch 吞成「行程-落珠 失败 原因=gt is not defined」。
              //   统一改走判面输入（与本段其它取数同源）。
              gameTime: (judgeRes.inputs && judgeRes.inputs.gameTime) || null,
              ownerType: 'character',
              ownerId: String(characterId),
              clientRequestId: `npc-action:${_tripActionId}`,
              npcMovementMeta: {
                actionId: _tripActionId,
                moveCost: payload.metadata && payload.metadata.moveCost != null ? payload.metadata.moveCost : null,
                plannedChen: payload.plannedChen,
                arriveChen: payload.arriveChen == null ? null : payload.arriveChen
              }
            });
            _probe(`行程-落珠 角色=${wireCharacterName} 行动id=${_tripActionId || '-'} `
              + `从=${String(fromScene).split('/').pop()} 至=${toScene.split('/').pop()} `
              + `路程=${payload.metadata && payload.metadata.moveCost != null ? payload.metadata.moveCost : '-'} `
              + `到达辰=${payload.arriveChen == null ? '-' : payload.arriveChen}`);
          } else {
            // ★★F-31b 留痕（雷 2026-12-12「留下探针和留痕，避免后续发现影响找不到记录」）：
            //   起点/目标取到后**同场**不再落珠 —— 修好取数后会出现"行程珠数量下降"，
            //   必须能一眼看出它是"同场不落"而不是"又失败了"。
            // ★★F-31b 补裁②（雷「两条都做」）：P3 指出「双空」边路（`her===''&&player===''` 时
            //   `buildShadowAction:671` 不早退）会被误标成 `原因=同场` ⇒ 细分三态，不再混读。
            const _tripSkipReason = (!fromScene && !toScene) ? '双空'
              : (!fromScene || !toScene) ? '缺一端' : '同场';
            _probe(`行程-落珠 跳过 角色=${wireCharacterName} 原因=${_tripSkipReason} 起点=${String(fromScene || '-').split('/').pop()} `
              + `目标=${String(toScene || '-').split('/').pop()} 动作id=${(writeRes && writeRes.action && writeRes.action.actionId) || '-'}`);
          }
        } catch (mvErr) {
          _probe(`行程-落珠 失败 角色=${wireCharacterName} 原因=${String((mvErr && mvErr.message) || mvErr).slice(0, 80)}`);
        }
      }

      // ══════════════════════════════════════════════════════════════════════════════
      // ★★TD-20261125-GUANWAI-G1C2A（甲-1 · 件①）：**留住那句话**（F-32 的前半腿）
      //   病（台账 §二十七·27.1 第4条）：她的 `send[]` 落库唯一路径是传音珠；**被任一闸拒即永久丢弃**
      //     （`decisionSendExecutor.js:71-82` 只透传 code，无落地补偿）。同场景 send 是**拒绝**
      //     ⇒ 「她走到你面前想说的那句话」在到达时**根本不存在**。
      //   药（最小·甲-1）：她来找你（`target=character:player`）这一趟，若那句话被拒 ⇒ 留在
      //     `action.metadata.intendedLine`（**只存被拒的第一条**·≤120 字），等**到达同场**时当面说
      //     （件②在 `actionDomainService.settleAndPersist` 的到达处理之后消费）。
      //   ★纪律（令 §二·红线）：**不改闸**（同场景仍拒）、**不新增珠型/字段**（`metadata` 是 Mixed）、
      //     **不新建 action、不改 status**（只用既有 `models.Action.updateOne` 补一个 metadata 键）。
      //   ★失败静默（只留针）——不许拖垮决断链（日程/传音已各按各的回传）。
      // ══════════════════════════════════════════════════════════════════════════════
      try {
        const _isSeekPlayer = !!(payload && payload.target
          && payload.target.type === 'character' && payload.target.id === 'player');
        const _sendResults = Array.isArray(sendRes && sendRes.results) ? sendRes.results : [];
        const _rejIdx = _sendResults.findIndex(r => r && r.ok === false);
        if (_isSeekPlayer && _rejIdx >= 0) {
          const _rejContent = String((sends[_rejIdx] && sends[_rejIdx].content) || '').trim();
          const _rejCode = String((_sendResults[_rejIdx] && _sendResults[_rejIdx].code) || 'unknown');
          const _rowId = String((writeRes && writeRes.action && writeRes.action.actionId) || '');
          if (_rejContent) {
            const _intended = _rejContent.length > INTENDED_LINE_MAX
              ? _rejContent.slice(0, INTENDED_LINE_MAX)
              : _rejContent;
            // ★★G1C2A-REWORK（P3 打回·点⑥）：**只写"本辰新建的那一行"**。
            //   · 病（上一轮）：`dup-active`（复用：同人同目标同 kind 已有 active 行）时
            //     `writeRes.action` 是**旧行**，`updateOne` 会拿**这一次**被拒的话**覆盖旧话**
            //     ⇒ 旧话（也许是更早、更真的那句）永久丢失，且探针还报"留话"。
            //   · 药：`writeRes.created === true` 才写；复用路径只留「跳过·复用行」针（不改旧账）。
            //   · 盲区登记（不修）：`buildShadowAction` 返回 null（无合法 action）⇒ 整块不进，
            //     那句话仍无处可留——本批不动（需另立件，不许在无 action 处造第二写口）。
            const _created = !!(writeRes && writeRes.created === true);
            if (_rowId && _created) {
              const { Action } = require('../models');
              await Action.updateOne(
                { saveId, actionId: _rowId },
                { $set: { 'metadata.intendedLine': _intended } }
              );
              _probe(`行程-留话 角色=${wireCharacterName} 行id=${_rowId} `
                + `字数=${_intended.length} 因=${_rejCode}`);
            } else {
              _probe(`行程-留话 跳过 角色=${wireCharacterName} 行id=${_rowId || '-'} `
                + `字数=${_intended.length} 因=${_rowId ? '复用行' : '无行'}`);
            }
          }
        }
      } catch (e) {
        _probe(`行程-留话 失败 角色=${wireCharacterName} 原因=${String((e && e.message) || e).slice(0, 60)}`);
      }
    }
  } catch (e) {
    // ★双写失败只探针（不许拖垮决断链：日程/传音已落，行动是追加项）
    _probe(`行动域-双写 失败 角色=${judgeRes.inputs?.characterName || characterId} `
      + `依据珠=${beadId || '-'} 原因=${String((e && e.message) || e).slice(0, 80)}`);
  }

  // ★消费针（这条判定被"连线"消费了）
  Judge.probeConsumed({ characterName: judgeRes.inputs?.characterName, beadId, decision: judgeRes.decision, consumer: 'autowire' });
  return {
    applied: applyRes.applied, mode: applyRes.mode, scheduleId: applyRes.scheduleId,
    // ★★如实回传传音结果（★"只发传音"时 `applied:false` 但 `sent>0` —— 两件事，不许混成一个布尔）
    sent: sendRes.sent, sendFailed: sendRes.failed, sendResults: sendRes.results
  };
}

module.exports = { isEnabled, isEnvOn, resolveEnabled, onYaoChange, onPlayerMessage, _run, SAMECHEN_DECISION_CAP, _sameChenCapIncrement, _sameChenCounters, detectVerbalConflict, probeVerbalConflict, resolveExperienceLayer, _pickDepartureScene, _nowScheduleLocationOf };


