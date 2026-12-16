/**
 * messageBeadService —— **传音**（定向消息）· 唯一写口 + 唯一收件箱
 *
 * ── 定音（雷 2026-09-22 逐字）────────────────────────────────────────────────
 *   「**留痕，这个才是核心**……还是需要**告诉用户和玩家**，有人在某处等他，或者曾经去找过他，
 *     这就是一个新的思考，我们是否可以开启一个新的思路，那就是**传音系统**？」
 *   「现阶段可以把**框架搭起来**，先当作一个**简单的通知系统**来用，**留好接口**，然后后续拓展。
 *     **传音肯定不能是所有人都能够随时随地传音**，而是要**角色和用户交换了传音的信物**，
 *     其实这个反而简单，**大量的成熟的游戏聊天窗口可以借鉴**。」
 *   令：`docs/运志/TD-20260922-RENDEZVOUS_相遇不必同场景_施工令.md` §八
 *
 * ── 本批范围（★框架先行·留接口）────────────────────────────────────────────
 *   ✅ 写口唯一（判例㉑）· ✅ **信物闸**（无信物不许传音）· ✅ **到达门**（未到不可见）
 *   ✅ 未读/已读 · ✅ **防刷屏**（同角色同辰至多一条）· ✅ 来路（`originYaoChange` 可选）
 *   ⏸ **未做（留接口）**：路由与玩家可见面（聊天窗口形态）· AI/决断接线（`send{content,channel}`）·
 *      信物的**获得路径**（"交换信物"的交互）· 信道枚举表（灵物/自然/托人）
 *
 * ── 与"留痕"的分工（★同一珠子底座，两个消费面）──────────────────────────────
 *   留痕 = **地点定向**（无收件人·谁到那个场景谁看见）；传音 = **人定向**（信到之时即可见·不必同场景）
 *   ⇒ ★传音是"追及问题"的正面解：**她不必追上他，她只需让话追上他**。
 *
 * ── 时间语义（★与位移同一套）────────────────────────────────────────────────
 *   `arriveAtChen`（消息到达辰）≡ 位移的 `effectiveChen`（到达门）——
 *   ★**她走过来要一辰，传一句话也要一辰**（`characterPositionAuthority.chenIndex` 同源换算）。
 */

'use strict';

const ChronicleV2 = require('../models/chronicle-v2');
const Character = require('../models/character');
const { probe } = require('../utils/probeLogger');
const PositionAuthority = require('./characterPositionAuthority');

/** 默认信道（★信道必须绑人设或场景；`token` = 交换过的**传音信物**） */
const DEFAULT_CHANNEL = 'token';

/**
 * ★★**信道表**（2026-09-22 · 雷「把框架搭好，让这个架构可以承载后续的深入设计」）
 *
 * ★**这是延时的唯一权威**：`arriveAtChen` 缺省时由**信道的 `delayChen`** 决定 ——
 *   调用方（作者/AI）给的值只作**覆盖**（向后兼容）。
 *   ⇒ 承载力在此：**将来加一种信道 = 加一行**（不必改调用方、不必改契约）。
 * ★`requires` = 开通条件（本批只实现 `token`；其余是**留位**，实现时填闸）：
 *   `token` 互换传音号 · `item` 持有信物 · `scene` 同场景 · `trust` 关系到位。
 * ★`boundTo` = 是否**绑人设**（雷的纪律：信道必须绑人设或场景，不许凭空传音）。
 */
const CHANNELS = {
  token: { id: 'token', label: '传音号（互换信物）', delayChen: 0, requires: 'token', boundTo: 'character',
           usable: true,
           note: '本批唯一实现：互换过传音号即可传音·即到' },
  // ── 以下为**留位**（未实现·实现时补闸与延时；★不得先开通再补闸）──
  //   ★★2026-10-08（`TD-20261008-VOICE-BEAD` B4）：`usable: false` = **本信道尚未开闸**。
  //     未开闸 ⇒ `sendMessage` 一律**拒绝**（code `channel-not-ready`）。
  //     ★为什么必须拒绝而不能"先放着"：`delayChen: null` 原先被 `Number.isFinite` 静默折成 **0**
  //       ⇒ ★**`relay`/`trace` 本来就能发、而且"即到"** —— 这正是"先开通再补闸"的现形
  //       （`relay` 该按**那个人的位移**算延时；`trace` 的"到达"根本不是辰，见下）。
  item:  { id: 'item',  label: '灵物（铃/符/玉简）', delayChen: 1, requires: 'item', boundTo: 'character',
           usable: false,
           note: '留位（未开闸）：绑她的灵物（如银蕊的封蜡铃舌）·需持物·延一辰。★开闸条件 = 物面（她持物与否）可判' },
  // ── ★★`nature`：**未设计的留位**（2026-10-08 雷裁「先挂起」）────────────────────────
  //   ★**先看这里，别看别的** —— 后人最容易在此困惑，故把答案写全：
  //   · **它不是"做过又废弃的遗留"**，而是 **2026-09-23 立表时特意留的空位**。
  //     来源：commit `3863b515`「会典89 立章 + 框架承载位」提交信息逐字 ——
  //     雷定音：「**不是内部的细节**，而是**把框架搭好，让这个架构可以承载后续的深入设计**」，
  //     并明列「已留位 item(灵物·延1)/**nature(自然·延2)**/relay(托人·按位移)/trace(留痕)」。
  //   · **它从来没有被实现过**（全仓 `requires`/`boundTo` 零读取方；无闸、无读口、无消费面）。
  //   · **`label`/`delayChen`/`requires` 都是立表时的占位文字**，**不是设计**——
  //     ★不要从"风/鸟/水"三个字反推任何世界观（那样只会推出矛盾）。
  //   · ★**为什么挂起而不是作废**：雷 2026-10-08 裁「**当初为了做更丰富的传音系统预留的空位**」
  //     ⇒ 位置留着，**等将来真有"借自然物传话"的世界观设计时再填**。
  //   · ★**绝不为了消除困惑而临时编一套设定**（那比留一个空位贵得多）。
  //   ─────────────────────────────────────────────────────────────────
  //   ★★另：**我（施工者）曾在此写错一句话，一并更正**——
  //     我先前写「其 `requires:'scene'`（同场景）与定音 2 冲突，永远不可能合法可用」= ★**误读**。
  //     **反证就在同一张表里**：`trace` 也是 `requires:'scene'`，却**不需要双方同场景**
  //     ⇒ ★该字段的实义是「**这个信道需要一个场景/自然物当载体**」，**不是「双方同场景」**。
  //     ⇒ **不存在那个矛盾**。★"双方同场景"由 `_isSameScene`（发送辰判）单独负责，与 `requires` 无关。
  nature:{ id: 'nature',label: '自然物（风/鸟/水）', delayChen: 2, requires: 'scene', boundTo: 'scene',
           usable: false,
           note: '★**未设计的留位（2026-10-08 雷裁：先挂起）**——不是遗留、不是未完成，是当初特意留的空位。' +
                 '来源：commit `3863b515`（雷：「把框架搭好，让这个架构可以承载后续的深入设计」·「已留位…nature(自然·延2)…」）。' +
                 '★`label`/`delayChen`/`requires` 均为立表时的**占位文字，非设计**；★**勿从"风/鸟/水"反推世界观**（会推出矛盾）。' +
                 '★现行无消费面（`trace` 有"按 `spacetime.sceneId` 查珠"的读口，本信道无对应读口）。' +
                 '★**裁前不得私自开闸**（`usable:false`；已锚化：`usable` 改 `true` 必红）。' +
                 '★将来要开闸，须先补两件：① 它的**消费面/读口** ② 它与 `token`/`item` 的**机制差异**（否则只是"更慢的信"）。' },
  relay: { id: 'relay', label: '托人带话', delayChen: null, requires: 'character', boundTo: 'character',
           usable: false,
           note: '留位（未开闸）：延时**按那个人的位移算**（= 她得先求人）⇒ 天然长出 NPC 关系网。★`delayChen: null` = **不可用有限数表达**（须由"那人位移"推导）⇒ 决不允许折成 0' },
  trace: { id: 'trace', label: '留痕（他回来才看见）', delayChen: null, requires: 'scene', boundTo: 'scene',
           usable: true,
           note: '★**已开闸**（定音 3「信道与留痕合并」）：落 `spacetime.sceneId` ⇒ 消费面 = 场景读口（谁到谁看见）。' +
                 '★其 `delayChen: null` 的语义 = **"到达不由辰决定"** ⇒ 到达辰取**发出辰**（场景读口不读到达门），' +
                 '★这与 `relay` 的 `null`（"由那人位移推导"）**同名异义** ⇒ 故本表用 `usable` 区分二者' }
};

/** 未知信道的兜底延时（0=即到）；★信道必须来自 `CHANNELS`，否则拒绝（见 `sendMessage` 校验） */
const DEFAULT_DELAY_CHEN = 0;

/**
 * ★**传音内容长度上限**（2026-10-08 · 治 P3 点名的 R9）
 *
 * ★**为什么传音要设限、而叙事不设限**：
 *   · `chronicle-v2` 的 `summary`/`flesh` 是 `String` 无上限 —— ★**那是对的**（叙事体量本就无界）；
 *   · `content` **不是叙事**，是 **"她要说的一句话"** ⇒ 长度有自然上限；无界只可能来自
 *     **AI 跑飞** 或 **异常调用方**。
 * ★**处置**：**显式拒绝**（不 `slice`、不静默截断）—— 宁可不发，也不落一条被截断的信。
 * ★数值 **2000**：★**这不是我拍的** —— 本仓**既有契约**即 2000：
 *   `validators/index.js` 的 `dialogueSchemas.sendMessage` = `message: Joi.string().min(1).max(2000)`
 *   （那正是"她/玩家**说的一句话**"的契约）· `userSettings:71/72` = 2000 · `game.js:51` = 2000。
 *   ⇒ ★取与**说话契约**一致的 2000（P3 第十三轮指出这条先例，比我原先的理由硬）。
 *   ★**口径可调**（此处一处实现·`会典85 形态①`）。
 */
const MAX_CONTENT_CHARS = 2000;

/**
 * ★★**meta 面三条上限**（2026-10-08 · 治 P3 第十三轮的**核心**发现）
 *
 * ★**为什么还要这三条**：`content` 加了上限**只关了"叙事字段"**这一路；
 *   P3 实测同一颗珠的 **`payload` / `threadId` / `toId` 仍无界** ——
 *   ★**20 万字符的 `payload` ⇒ 203KB 文档原样落库**。
 *   而 `payload` 恰恰是 **AI 直通**（`decisionJudge.parseDecision` 原样拷贝）+ **HTTP 路由转发**的字段
 *   ⇒ ★**"AI 跑飞 / 异常调用方"这两个动机来源，经 `payload` 仍然完全畅通**。
 *   ⇒ 即"**把 5000 变成 2001**"的另一种形态：**换了个字段继续无界**。
 *
 * ★**处置与 `content` 同口径**：**显式拒绝**（不截断、不静默丢弃）。
 *
 * ★**为什么 `payload` 限"序列化字节"而不限"键"**：
 *   它在 schema 里是 `Mixed`、**零约束**，设计本意是"**加种类不必改契约**"（`会典 89 §二-2`）
 *   ⇒ ★**限键就违背了那个设计**；而"体积"不是契约的一部分、只是**资源约束** ⇒ 限体积**不伤承载力**。
 * ★**数值依据**：`payload` 是**信物/物件的结构化说明**（量级同"一句话"）⇒ 取 **2000 字节**；
 *   `threadId`/`toId` 是**标识**（非内容）⇒ 取 **200**（比"用户名 20"宽一个量级，够用且不至于被撑爆）。
 *   ★两值均可调（一处实现）。
 */
const MAX_PAYLOAD_BYTES = 2000;
const MAX_ID_CHARS = 200;

/**
 * ★序列化字节数（用于 `payload` 体积闸）
 * ★**宽容但不失真**：`JSON.stringify` 可能抛（**循环引用**）⇒ 抛则返回 `Infinity`（**当超限处置**），
 *   而不是静默放行 —— 否则"循环引用"会变成绕过体积闸的后门。
 */
function _jsonBytes(v) {
  try {
    const s = JSON.stringify(v);
    if (typeof s !== 'string') return Infinity;   // undefined/函数 等 ⇒ 视作异常
    return Buffer.byteLength(s, 'utf8');
  } catch (_) {
    return Infinity;                              // 循环引用 ⇒ 超限
  }
}

/**
 * ★★**只接受 plain 对象 / 数组**（2026-10-08 · 治 P3 第十四轮的两个绕法）
 *
 * ── 病灶：**"量的是序列化投影，存的是实体"** ────────────────────────────────
 *   P3 实测（我也独立复现）两条绕过 `MAX_PAYLOAD_BYTES` 的路：
 *     · **`{toJSON: () => ({x:1}), big: 'B'×200000}`** ⇒ `JSON.stringify` **只量到 6~7 字节**
 *       （`toJSON` 是**投影**），而 mongoose 落库的是**实体属性**（`big`）⇒ **落库约 200KB**；
 *     · **`new Map([['k','V'×200000]])`**（非 JSON 原生）⇒ `JSON.stringify` = **2 字节**（`{}`），
 *       而 mongoose 把它**物化成普通对象**存下 ⇒ **落库约 200KB**。
 *   ★**共性**：闸量的是"**JSON 投影**"，落库的是"**实体**"；两者**不等价**时闸就失效。
 *
 * ── 处置：**非 plain 一律拒**（一刀同封上两条） ──────────────────────────────
 *   · `Map`/`Set`/`Date`/类实例 ⇒ `constructor !== Object` ⇒ 拒；
 *   · 带自定义 `toJSON` ⇒ 自有属性里有**函数** ⇒ 拒；
 *   ⇒ ★**拒绝**（不是"剥原型后再量"）—— 因为**"她的信物说明"没有理由需要一个非 plain 对象**：
 *     本仓 `payload` 的消费者（前端 `payloadSummary`）只读**若干字符串键**。
 *   ★**边界（防过严）**：`Object.create(null)` 的**无原型对象**视为 plain（它没有 `toJSON`，
 *     也不会被 mongoose 特殊物化）；★`Array` 允许（其元素递归校验）。
 *   ★**递归**校验（防"楼上 plain、楼下 Map"）。
 */
function _isPlainPayload(v, depth = 0) {
  if (depth > 20) return false;                       // ★深度上限（防超深结构，与体积闸互为兜底）
  if (v === null) return true;
  const t = typeof v;
  if (t === 'string' || t === 'number' || t === 'boolean') return true;
  if (t !== 'object') return false;                   // function/undefined/symbol/bigint ⇒ 拒
  const proto = Object.getPrototypeOf(v);
  const ctor = v.constructor;
  const isArray = Array.isArray(v);
  // ★允许：数组 / 无原型对象 / 真 Object 实例
  const plain = isArray
    || proto === null
    || ctor === Object;
  if (!plain) return false;                           // Map/Set/Date/类实例/带 toJSON 的自定义类 ⇒ 拒
  // ★自有属性里不得有**函数**（`toJSON`/`valueOf` 等自定义投影 ⇒ 拒）
  for (const k of Object.keys(v)) {
    const val = v[k];
    if (typeof val === 'function') return false;
    if (val !== null && typeof val === 'object' && !_isPlainPayload(val, depth + 1)) return false;
  }
  return true;
}

/** ★防刷屏：同一角色在同一辰内至多一条（`1` = 严格同辰）—— 没有它，传音=推送系统（令 §8.3） */
const RATE_LIMIT_CHEN = 1;

function _chen(gameTime) { return PositionAuthority.chenIndex(gameTime); }

/**
 * ★只读：取存档上下文（`userId` 判定归属 · `characterStates` 读信物面 · `saveData` 供位置判定）—— **一次查档，多处共用**
 * ★为什么要 `userId`：对话珠写它（凝练/Embedding 取 AI 配置用）；传音珠原先**零写入** ⇒ 只能靠兜底。
 * ★为什么要 `saveData`：定音 2「**同场景不传音**」需要读**双方位置**（`worldState.currentLocation` +
 *   她的位置权威 `resolveNpcFromScene`）⇒ 顺手带出，避免为同一件事再查一次档。
 * @returns {Promise<{userId:String, states:Object|Map, saveData:Object}>} 查不到 ⇒ 空值
 */
async function _saveCtx(saveId) {
  try {
    const { UserSave } = require('../models');
    const s = await UserSave.findById(saveId).select('userId data').lean();
    const data = s?.data || {};
    return { userId: s?.userId ? String(s.userId) : '', states: data.characterStates || {}, saveData: data };
  } catch (e) {
    probe('传音-信物', `存档上下文读取降级（按空）saveId=${saveId} 因=${e.message}`);
    return { userId: '', states: {}, saveData: {} };
  }
}

/** ★从 `characterStates` 取某角色的开放词表旗（兼容 Map 与普通对象两种存储形态） */
function _stateOf(states, characterId) {
  if (!states) return null;
  const cid = String(characterId);
  return (states instanceof Map ? states.get(cid) : states[cid]) || null;
}

/**
 * ★★「**她在不在玩家所在之处**」——定音 2「同场景不传音」的判据（2026-10-08 · B5）
 *
 * ── 位置权威（★**不自己算**·判例㉑）────────────────────────────────────────────
 *   · **她的位置**：`PositionAuthority.resolveNpcFromScene`（位移（同行）优先 → 日程回落）
 *     ★它是既有唯一入口；本处**绝不**自己查日程或自己读位移。
 *   · **玩家位置**：`saveData.worldState.currentLocation`（存档世界态里的玩家当前位置）。
 *
 * ── 判定与降级（★宁可不挡 · 不错挡）────────────────────────────────────────────
 *   · 两侧都取到**非空**且**相等** ⇒ 返回该场景 id（⇒ 调用方**拒绝**传音）。
 *   · 任一侧取不到（空/未知/她还没落位）⇒ 返回 `null`（⇒ **放行**）。
 *     ★依据：`元册 30 非全知` —— 她**不知道**玩家在哪时本就允许"送错/送不到"，
 *     那是**叙事**而不是**故障**；反之若把"未知"当"同场景"而拒发，会**错挡**真实分离。
 *   · ★降级**留痕**（`传音-同场景`）：既报"判到了什么"，也报"没判定成"（可观测盲区）。
 * @returns {Promise<String|null>} 同场景 ⇒ 场景 id；否则 / 不可判定 ⇒ `null`
 */
/**
 * ★同场景判据（发送辰判）：★**两侧都是「地点」且位置相等** ⇒ 同场景 ⇒ 拒；其余一律放行。
 *
 * ★★2026-10-26（`TD-20261026-VOICE-D6ALIGN` · 雷裁问一取甲）· 对齐 D-6 域/地点语义：
 *   · ★会典 107 §2.6：「**域不是可站立的地点**」（落星剑宗是域，听雪庐是地点）——
 *     ⇒ 两侧都是占位（`dahuang`）⇒ ★**那不是"在一起"，是"一起不知道在哪"** ⇒ **放行**（不拒）；
 *   · ★一侧是域、一侧是域内地点 ⇒ id 不等 ⇒ 放行（★方向对，但属巧合非设计 ⇒ 写明）。
 *   · ★**只有两侧都是地点且 id 相等** ⇒ 才是真的"同场景" ⇒ 拒。
 *   ★复用 `SceneTopologyService.isPlaceScene`（会典 107 §七之补：一处判据，不许复制）。
 */
/**
 * ★TD-20261117-POSTIME（丙）：同场景判定的**对照针文**（纯函数·唯一一处组装→锚可直接咬）
 *   并排四件：玩家场景（实时）· 她场景（**实时**）· 她场景（**决策时快照**）· 是否在对话中/在对话内。
 *   ★判据仍是 `same`（实时位置）；快照与对话态**只作对照**，不参与判决。
 */
function _sameSceneProbeLine({ characterId, saveId, playerScene, herScene, snapshotHerSceneId, same, dlgOn, dlgIn } = {}) {
  return `判定 角色=${characterId || '-'} 档=…${String(saveId || '').slice(-8)} `
    + `玩家=${playerScene || '-'} 她实时=${herScene || '-'} 她决策时=${snapshotHerSceneId || '-'} `
    + `同=${same ? '是' : '否'} 对话中=${dlgOn || '未判'} 在对话内=${dlgIn || '未判'}`;
}

/**
 * ★★TD-20261124-POSTIME-B（乙案·雷 2026-11-24「先走乙案」）：取"本辰是否有对话珠展开中"与
 *   "该角色是否在本场对话里"。**唯一取数口** = 对话珠参与者快照（`findOpenDialogueBeads`）——
 *   不新造在场判定（判例㉑ 单口径）。
 * ★为什么需要这一格：位置是**实时**的、对话在场是**开珠快照**；雷 2026-11-17 真机（3516）：
 *   他正与银蕊/林婉对话（未封珠），霓裳的传音被"同场景"拒 —— 而霓裳**不在那一场对话里**（插不进）。
 * ★不判定/取数失败 ⇒ `judged:false`，调用方**保持旧行为**（宁可不改语义）。
 * @returns {Promise<{on:Boolean, in:Boolean, judged:Boolean}>}
 */
async function _openDialogueInvolvement({ gameId, saveId, characterId }) {
  try {
    const DBS = require('./dialogueBeadService');
    const open = await DBS.findOpenDialogueBeads(gameId, saveId);
    const shared = open && open.sharedBead;
    const chars = (open && open.characterBeads) || new Map();
    const on = !!(shared || (chars && chars.size));
    if (!on) return { on: false, in: false, judged: true };
    const ids = new Set();
    const addBead = (b) => {
      if (!b) return;
      for (const p of (Array.isArray(b.participants) ? b.participants : [])) {
        ids.add(String((p && (p.id || p._id)) || p || ''));
      }
      if (b.ownerId) ids.add(String(b.ownerId));
    };
    addBead(shared);
    for (const b of chars.values()) addBead(b);
    return { on: true, in: ids.has(String(characterId)), judged: true };
  } catch (_) {
    return { on: false, in: false, judged: false };
  }
}

async function _isSameScene({ saveData, characterId, gameId, saveId, gameTime, snapshotHerSceneId = '' }) {
  try {
    // ★P1.5 回滚开关：D6_ENFORCE_PLACE_TARGETS=false ⇒ 本闸整体旁路
    //   （返回 null = "不判定为同场景" ⇒ 放行；不能靠 isPlaceScene 返回 true 旁路，
    //    因为本闸是 false 才放行）。
    if (String(process.env.D6_ENFORCE_PLACE_TARGETS || '').toLowerCase() === 'false') return null;
    const playerScene = String(saveData?.worldState?.currentLocation || '').trim();
    if (!playerScene) return null;                       // 玩家位置未知 ⇒ 不可判定 ⇒ 放行（留痕在调用侧打）
    const PositionAuthority = require('./characterPositionAuthority');
    const herScene = String(await PositionAuthority.resolveNpcFromScene({
      saveData, characterId: String(characterId), gameId, saveId, gameTime, fallback: '',
      purpose: 'decision', wantEnroute: true   // ★S4：决策链超时 + 在途形态（在途 ⇒ 判不同场·放行）
    }) || '').trim();
    if (!herScene) return null;                          // 她的位置未知 ⇒ 不可判定 ⇒ 放行
    // ★域/地点判据（一处收口）：两侧都是地点才往下比 id
    //   ★导出形状：`module.exports = SceneTopologyService`（类本身·静态方法）——**不是解构**。
    const SceneTopologyService = require('./sceneTopologyService');
    const playerIsPlace = await SceneTopologyService.isPlaceScene(gameId, playerScene);
    const herIsPlace = await SceneTopologyService.isPlaceScene(gameId, herScene);
    if (!playerIsPlace || !herIsPlace) return null;      // 任一侧是域/占位/未知 ⇒ 不可判定 ⇒ 放行
    // ★★乙案（TD-20261124-POSTIME-B）：**对话展开中、位置同、而她不在本场对话参与者里**
    //   ⇒ 她插不进这一场（对话珠占着这一辰的展开态）⇒ 判"不同场"，**放行传音**。
    //   ★只在取数成功时改判；取到的是**开珠快照**（不是实时位置）——这正是雷指的"在场快照"。
    const dlg = await _openDialogueInvolvement({ gameId, saveId, characterId: String(characterId) });
    const byDialogue = !!(dlg.judged && dlg.on && !dlg.in);
    const same = herScene === playerScene ? (byDialogue ? null : playerScene) : null;
    if (byDialogue && herScene === playerScene) {
      try {
        probe('传音-同场景-对话排除',
          `乙案放行 角色=${characterId} 档=${saveId} 同场景=${playerScene} 对话中=是 她在本场对话=否`);
      } catch (_) { /* 埋点静默 */ }
    }
    // ★★TD-20261117-POSTIME（丙·留痕补全）：**每一次判定都留一行对照**（不只降级时）。
    //   要对照的四件：①玩家场景（实时）②她场景（**实时**位置权威）③她场景（**决策时快照**）
    //   ④此刻是否在对话展开中、她是否在本场对话参与者里。
    //   ★为什么这行是"架构补全"而不是普通埋点：位置与在场是**两个时间切片**——
    //     对话期间辰不推进（封珠才 +1 辰），但"决断落地=场景"会在**同辰**把位置写过去
    //     ⇒ 只读位置会判"当面"，只读在场会判"不在"，**两个读数都不假，但它们说的不是同一刻**。
    //     把这四个读数并排打出来，"同辰瞬移/在场快照不一致"才第一次**可观测**（甲案候定音）。
    try {
      const dlgOn = dlg.judged ? (dlg.on ? '是' : '否') : '未判';
      const dlgIn = dlg.judged ? (dlg.on ? (dlg.in ? '是' : '否') : '—') : '未判';
      probe('传音-同场景', _sameSceneProbeLine({
        characterId, saveId, playerScene, herScene, snapshotHerSceneId, same, dlgOn, dlgIn
      }));
    } catch (_) { /* 埋点静默 */ }
    return same;
  } catch (e) {
    // ★编程错误不许静默吞（本仓 P1-1 同族）：先出声，再按"不可判定 ⇒ 放行"降级
    probe('传音-同场景', `判定降级（按"不同场景"放行）角色=${characterId} 因=${e.message}`);
    return null;
  }
}

/**
 * ★**信物闸**（本框架的核心门槛）：她与玩家**交换过传音信物**才可传音
 *
 * ★存储（留接口·零 schema 改动）：存档级 `data.characterStates[<她>].relationshipFlags['传音信物']`
 *   （`relationshipFlags` 是既有的**开放词表** `{flagName: count}`·`models/userSave.js`）
 * ⇒ ★**获得路径 = 未来"交换信物"的交互**（本批不做）；作者/事件可先写入以跑通框架。
 * ★与 `relationalService.baseConstraints`（先天卦象推出的**相性基调**）**不同源**：
 *   相性是"天生"，信物是"**发生过**"——★雷要的门槛是后者。
 * @returns {Promise<Boolean>}
 */
async function hasVoiceToken({ saveId, characterId }) {
  try {
    const { states } = await _saveCtx(saveId);
    const v = _stateOf(states, characterId)?.relationshipFlags?.['传音信物'];
    return !!(v && Number(v) > 0);
  } catch (e) {
    probe('传音-信物', `信物闸读取失败（按"无信物"处理·宁可不发）角色=${characterId} 因=${e.message}`);
    return false;
  }
}

/**
 * 发一条传音（★**唯一写口**）
 * @param {Object} p
 * @param {String} p.gameId · p.saveId · p.fromCharacterId
 * @param {String} p.content - 她的话（必填·非空）
 * @param {Object} p.gameTime - **发出**的辰
 * @param {Number} [p.arriveAtChen] - **到达门**；缺省 = 立即到达
 * @param {String} [p.channel] - 信道（缺省 `token`）
 * @param {Object} [p.originYaoChange] - 来路（若由"变"触发）
 * @param {String} [p.experienceLayer] - ★`plot`（事）|`life`（生活）——**由决断形状判**
 *        （`decisionAutoWire.resolveExperienceLayer`）；本服务**只如实落库** `metadata.experienceLayer`
 *        （`Mixed`·零 schema），缺省 / 非法值 ⇒ **不写**（不冒充）。
 * @returns {Promise<{ok:Boolean, code?:String, entryId?:String, arriveAtChen?:Number}>}
 */
async function sendMessage({ gameId, saveId, fromCharacterId, content, gameTime, arriveAtChen, channel, originYaoChange, kind, threadId, payload, toType, toId, source, fromSceneId, experienceLayer }) {
  const cid = String(fromCharacterId || '');
  const text = String(content || '').trim();
  if (!saveId || !cid || !text) {
    probe('传音-发出', `拒绝（缺参）角色=${cid || '-'} 内容=${text ? '有' : '无'}`);
    return { ok: false, code: 'missing-args' };
  }
  // ★★① 上限闸（2026-10-08 · 治 P3 点名的 **R9**：`content` 原**无任何上限**）
  //   ── 为什么需要它（★先划清"为什么传音要设限、而叙事不该设限"）──────
  //     · `chronicle-v2` 的 `summary`/`flesh` 是 **`String` 无上限**（模型层未设 `maxlength`）——
  //       ★那是对的：**叙事体量本就无界**（一场大战可以写很长）；
  //     · ★但 `content` **不是叙事**：它是 **"她要说的一句话"**（传送内容），
  //       长度**有自然上限**；一条无界的 `content` 只可能来自**AI 跑飞**或**异常调用方**。
  //   ⇒ **不用 `schema` 设限**（那会连叙事一起限）、也**不静默 `slice`**（那会**悄悄截断她的话**），
  //     ★而是在**服务层显式拒绝**：宁可不发，也不落一条**被截断/畸形**的信。
  //   ★数值取 **2000**：本仓既有"短文本"档位为 100/200（`game.js`/`user.js` 等），
  //     而 `content` 是**说话**（可含数个自然段）⇒ 取比"名称/标语"档**宽一个量级**、
  //     又远低于 `game.js` 的 `10000`（那是"描述/正文"档）。★口径可随时由雷调。
  if (text.length > MAX_CONTENT_CHARS) {
    probe('传音-发出', `拒绝（内容过长）角色=${cid} 字数=${text.length} 上限=${MAX_CONTENT_CHARS}`);
    return { ok: false, code: 'content-too-long', limit: MAX_CONTENT_CHARS, length: text.length };
  }
  // ★★①′ **meta 面三条上限**（2026-10-08 · 治 P3 第十三轮的**核心**）
  //   ── 为什么 ──────────────────────────────────────────────────────────────
  //     只限 `content` **只关了叙事字段**；P3 实测 **20 万字符 `payload` ⇒ 203KB 文档落库**，
  //     而 `payload` 正是 **AI 直通 + 路由转发**的字段 ⇒ ★**"AI 跑飞 / 异常调用方"仍完全畅通**。
  //     同族还有 `threadId` / `toId`（各 5 万字符 ⇒ 53KB 文档）。
  //   ── 处置 ────────────────────────────────────────────────────────────────
  //     ★**显式拒绝**（同 `content` 口径）：不截断、不静默丢弃。
  //     ★`payload` 限**序列化字节**而**不限键** —— 它是 `Mixed`/零约束，限键会违背
  //       "加种类不必改契约"（`会典 89 §二-2`）；体积不是契约、只是资源约束。
  if (payload !== undefined && payload !== null) {
    // ★★①′a **非 plain 一律拒**（治"量的是投影、存的是实体"—— `toJSON` / `Map` 同封）
    if (!_isPlainPayload(payload)) {
      probe('传音-发出', `拒绝（载荷含非 plain 值/函数/自定义 toJSON）角色=${cid} 类型=${Object.prototype.toString.call(payload)}`);
      return { ok: false, code: 'payload-not-plain' };
    }
    const bytes = _jsonBytes(payload);
    if (bytes > MAX_PAYLOAD_BYTES) {
      probe('传音-发出', `拒绝（载荷过大）角色=${cid} 字节=${bytes} 上限=${MAX_PAYLOAD_BYTES}`);
      return { ok: false, code: 'payload-too-large', limit: MAX_PAYLOAD_BYTES, bytes };
    }
  }
  if (threadId != null && String(threadId).length > MAX_ID_CHARS) {
    probe('传音-发出', `拒绝（会话线过长）角色=${cid} 长度=${String(threadId).length} 上限=${MAX_ID_CHARS}`);
    return { ok: false, code: 'threadid-too-long', limit: MAX_ID_CHARS, length: String(threadId).length };
  }
  if (toId != null && String(toId).length > MAX_ID_CHARS) {
    probe('传音-发出', `拒绝（收件人过长）角色=${cid} 长度=${String(toId).length} 上限=${MAX_ID_CHARS}`);
    return { ok: false, code: 'toid-too-long', limit: MAX_ID_CHARS, length: String(toId).length };
  }
  const nowChen = _chen(gameTime);
  if (nowChen == null) {
    probe('传音-发出', `拒绝（无游戏时间）角色=${cid}`);
    return { ok: false, code: 'no-gametime' };
  }
  // ① ★信物闸：**不是所有人都能随时随地传音**（雷定音）
  //   ★2026-10-08：改为**一次查档**同时取 `userId`（判定归属）与 `characterStates`（读信物面），避免两次查档。
  const { userId, states, saveData } = await _saveCtx(saveId);
  const tokenVal = _stateOf(states, cid)?.relationshipFlags?.['传音信物'];
  if (!(tokenVal && Number(tokenVal) > 0)) {
    probe('传音-发出', `拒绝（无信物）角色=${cid} —— ★须先与玩家交换传音信物`);
    return { ok: false, code: 'no-token' };
  }
  // ①b ★信道闸（2026-09-22 承载力）：**信道必须来自信道表** —— 不许自造信道名（否则延时/代价无处定义）
  const chId = String(channel || DEFAULT_CHANNEL);
  const chDef = CHANNELS[chId] || null;
  if (!chDef) {
    probe('传音-发出', `拒绝（未知信道）角色=${cid} 信道=${chId} —— ★可用信道=${Object.keys(CHANNELS).join('/')}`);
    return { ok: false, code: 'unknown-channel' };
  }
  // ①b-2 ★★**未开闸的信道一律拒绝**（`TD-20261008-VOICE-BEAD` B4 · 治"先开通再补闸"）
  //   ★2026-10-08 实况：`relay` / `trace` 的 `delayChen: null` 被下面的 `Number.isFinite` 静默折成 **0**
  //     ⇒ ★它们**本来就能发、且"即到"** —— 而 `relay` 的语义是"**按那个人的位移算**"、
  //     `trace` 的"到达"根本不是辰 ⇒ ★**两种未实现信道的语义都是反的，却已对调用方开放**。
  //   ⇒ 本闸把它们**显式挡住**：宁可不发，也不发一条**语义是错的**的信（同信物闸"宁可不发"口径）。
  //   ★开闸 = 在 `CHANNELS` 把该行 `usable: true`，**并且**同时补上它的 `requires` 闸（两件事必须同批）。
  const chUsable = chDef.usable !== false;
  if (!chUsable) {
    probe('传音-发出', `拒绝（信道未开闸）角色=${cid} 信道=${chId} —— ★须先补 requires 闸与到达语义，再置 usable:true`);
    return { ok: false, code: 'channel-not-ready' };
  }
  // ①c ★**留痕必须有"留下之处"**（2026-10-08·信道与留痕合并）：`trace` 的消费面 = 按 `spacetime.sceneId` 查珠
  //   （`routes/chronicle.js:382`）⇒ 无场景 ⇒ 永不可达 ⇒ **拒绝**（不许落一颗谁也看不见的珠）。
  const sceneOf = String(fromSceneId || '').trim();
  if (chId === 'trace' && !sceneOf) {
    probe('传音-发出', `拒绝（留痕无场景）角色=${cid} —— ★trace 的消费面是按 spacetime.sceneId 查，无场景则永不可达`);
    return { ok: false, code: 'trace-needs-scene' };
  }
  // ①d ★★**同场景不传音**（雷 2026-10-08 定音第 2 条）——
  //   ★口径：「**同场景 ⇒ 该说话，不该传音**」。传音的前提是**分开**（异步 或 异场景）。
  //   ★为什么是**闸**而不是"记一笔"：若同场景也允许传音，传音就退化为"当着她面发消息"
  //     ——而玩家正看着她的立绘、对话框就在下面（`会典 89 红线 8`）。
  //   ★**位置权威单一出处**：她的位置 = `PositionAuthority.resolveNpcFromScene`
  //     （位移优先 → 日程回落）；玩家位置 = `saveData.worldState.currentLocation`。
  //     本处**不自己算日程**（判例㉑：不新造第二套位置判定）。
  //   ★**只挡非留痕信道**：留痕（`trace`）本义是"他回来才看见"，与"此刻同场景"不冲突。
  //   ★**取不到位置 ⇒ 放行**（`元册 30 非全知`·宁可不挡也不错挡）：她不知你在哪时本就
  //     允许"送错/送不到"，那是**叙事**而不是**故障**。
  if (chId !== 'trace') {
    // ★TD-20261117-POSTIME（丙）：把**决策时快照**（`fromSceneId`·她决定说话那一刻的场景）一并交给闸，
    //   仅供**对照留痕**（判据仍读实时位置·红线 8 不动）。两值并排 ⇒ "同辰瞬移"可观测。
    const same = await _isSameScene({
      saveData, characterId: cid, gameId, saveId, gameTime, snapshotHerSceneId: sceneOf
    });
    if (same) {
      probe('传音-发出', `拒绝（同场景）角色=${cid} 场景=${same} 她决策时=${sceneOf || '-'} —— ★定音：同场景该说话，不该传音`);
      return { ok: false, code: 'same-scene' };
    }
  }
  // ② ★防刷屏：同角色同辰至多一条（否则传音退化为推送系统）
  //   ★2026-09-22 锚 M8 钓出的修正：判据用**发出辰**（`sentAtChen`）**不是到达辰** ——
  //     信道有延时时（如 `item` 延 1 辰），用到达辰会把"还在路上"当成"刚发过"⇒ 她被多封数辰。
  //   ★★2026-11-05（TD-20261104-VOICE-B2 · 雷裁乙）：**玩家消息跳过防刷屏闸** ——
  //     ★防刷屏是给 NPC 的（防她刷屏）· ★玩家是人（他自己控制节奏）·
  //     ★若把玩家的话记成她的 ⇒ ★她回话时闸一看"她刚发过" ⇒ 拒（★2026-11-05 实测抓获）。
  //   ★★2026-11-05 第二刀（实机终验抓获·b7cb0ed6 之后）：**查数也要剔除玩家珠** ——
  //     ★玩家珠与她的话**同落 `ownerId=她` 这条线** ⇒ 光"跳过闸"不够：闸的 `recent` 查询
  //       照样把玩家刚发的话算作"她刚发过" ⇒ ★她的回话在**同辰必被拦**（17:09 实测：
  //       `拒绝（防刷屏·同辰已发）上次发出辰=玩家发话辰`）⇒ ★回应路形同虚设。
  //   ★★2026-11-05 第三刀（雷 18:42 定音：「同辰限一条解除 · 这个思路其实是对的」）：
  //     ★**回应路不受「同辰限一条」** —— 判据 = **她线程里最新一条是玩家说的话**（`source='player'`）
  //       ⇒ 这一条是**应答**（玩家发起节奏），防刷屏本义是防**她主动连发**（会典 89 红线 4）。
  //     ★**只放宽"应答"一种**：最新一条是她的话（ai/author/system）⇒ 仍按同辰闸拦（M4 锚不动）。
  if (source !== 'player') {
    // ★★2026-11-15（甲·雷定「限流走甲」）：判据改按**会话线**取最新一条 —— `messageMeta.threadId`
    //   （缺省 `char:<她>`·两端共享）⇒ **不再依赖"玩家珠挂她名下"**。
    //   为什么改：2026-11-14 修传音方向污染时，玩家珠迁到 `playerCharacter` 名下 ⇒
    //     旧判据（按 `ownerType:'character', ownerId:她` 取 latest）**永远看不到玩家的话**
    //     ⇒ 「回应路放宽」恒失效（实测 `拒绝（防刷屏·同辰已发）`·她的话被丢、行动却照落）。
    //   ★兜底（显式登记·非静默降级）：会话线无珠（历史/外部写入缺 threadId）⇒ 回落旧判据。
    //   ★仍只放宽"已知是应答"一种：最新为玩家的话 ⇒ 放行；最新是她的话 ⇒ 照旧拦（M4 不动）。
    const tid = `char:${cid}`;
    let latest = await ChronicleV2.findOne({ saveId, eventType: 'message', 'messageMeta.threadId': tid })
      .sort({ 'messageMeta.sentAtChen': -1, _id: -1 }).select('source messageMeta ownerType ownerId').lean();
    if (!latest) {
      // 兜底：旧判据（会话线缺失的历史数据）
      latest = await ChronicleV2.findOne({ saveId, ownerType: 'character', ownerId: cid, eventType: 'message' })
        .sort({ 'messageMeta.sentAtChen': -1, _id: -1 }).select('source messageMeta ownerType ownerId').lean();
    }
    const isReplyToPlayer = !!latest && latest.source === 'player';
    const lastSent = latest?.messageMeta?.sentAtChen;
    if (!isReplyToPlayer && lastSent != null && nowChen - Number(lastSent) < RATE_LIMIT_CHEN) {
      probe('传音-发出', `拒绝（防刷屏·同辰已发）角色=${cid} 上次发出辰=${lastSent} 当前辰=${nowChen}`);
      return { ok: false, code: 'rate-limited' };
    }
  }
  // ③ ★延时归**信道**（承载力：将来加信道=加一行；调用方给的值只作覆盖）
  //   ★★2026-10-08（B4）：`delayChen` 为 `null` 时**不再静默折 0**（那是"先开通再补闸"的温床）。
  //     · `trace`：`null` 的语义 = **到达不由辰决定**（场景读口不读到达门）⇒ 到达辰取**发出辰**，
  //       即"此刻它就留在那里了，谁到谁看见"。
  //     · `relay`：`null` 的语义 = **由那人位移推导** ⇒ 该信道 `usable:false`，**上面已被拒**
  //       （故此处 `null` 只可能是 `trace` ⇒ 兜底与 `trace` 同义，并留痕）。
  let chDelay;
  if (Number.isFinite(Number(chDef.delayChen))) {
    chDelay = Number(chDef.delayChen);
  } else if (chId === 'trace') {
    chDelay = 0;                                   // ★到达不由辰决定 ⇒ 以发出辰为到达辰
  } else {
    // ★走到这里说明表里又有 `null` 却 `usable:true` 的信道 ⇒ **出声**（不许静默兜底）
    probe('传音-发出', `★信道延时未定义且非 trace：信道=${chId} ⇒ 按 DEFAULT_DELAY_CHEN 兜底（★请补表）`);
    chDelay = DEFAULT_DELAY_CHEN;
  }
  const arrive = (arriveAtChen == null || !Number.isFinite(Number(arriveAtChen))) ? nowChen + chDelay : Math.round(Number(arriveAtChen));
  let name = '';
  try { name = (await Character.findById(cid).select('name').lean())?.name || ''; } catch (_) { /* 名字降级不阻塞 */ }
  // ★2026-11-14 修（实测判例：**玩家说的话被记成了"她说"**）：
  //   原先无论方向，珠一律 `ownerType:'character', ownerId:cid` + 题头「`${她}传来：`」。
  //   后果（9856 实测·7 颗珠）：玩家说的「详细说说，这味药。」落成「陆苍雪传来：详细说说，这味药。」
  //   ⇒ 召回链按 `ownerType+ownerId` 召她的记忆 ⇒ **她的"最近珠"里混入玩家的话且署名是她**
  //   ⇒ 她会把自己的记忆当成对方的话（角色反转·"前言不搭后语"的根因）。
  //   修法：**方向决定归属与题头**——`source==='player'` ⇒ 挂玩家角色名下 + 题头「你说：」；
  //   其余（author/ai/system）⇒ 仍挂她名下 + 「她传来：」。★只改这两处，不动收件人键（toType/toId 已表方向）。
  const isPlayerOut = String(source || '') === 'player';
  let ownerTypeOut = 'character';
  let ownerIdOut = cid;
  let prefixOut = name ? `${name}传来：` : '传来：';
  if (isPlayerOut) {
    let playerCharId = '';
    try {
      const { UserSave } = require('../models');
      const sv = await UserSave.findById(saveId).select('data.userCharacter').lean();
      playerCharId = String((sv && sv.data && sv.data.userCharacter && sv.data.userCharacter.characterId) || '');
    } catch (_) { /* 降级：无玩家角色 ⇒ 落到 player/userId 维度 */ }
    ownerTypeOut = playerCharId ? 'playerCharacter' : 'player';
    ownerIdOut = playerCharId || String(userId || 'player');
    prefixOut = '你说：';
  }
  // ★★TD-20261125-GUANWAI-G1C3（闲聊分层 · 雷 2026-11-25）：**经验层只落库、不重判**。
  //   判据在决断链一处（`decisionAutoWire.resolveExperienceLayer`：`action`/`changes`/同辰第 N 条）；
  //   本服务若再判一遍，就是"同一语义两处各算一次"（判例㉑）。
  //   ★承载走 `metadata`（Mixed·`chronicle-v2.js` 已声明）⇒ 零 schema、零剥皮风险；
  //   ★缺省 / 非法值 ⇒ **不写该键**（作者口/玩家口/无决断的经历没有"层"，不冒充 plot/life）。
  const expLayer = (experienceLayer === 'plot' || experienceLayer === 'life') ? experienceLayer : '';
  const doc = await ChronicleV2.create({
    gameId, saveId,
    ...(userId ? { userId } : {}),
    entryId: `msg_${cid}_${nowChen}_${Date.now()}`,
    ownerType: ownerTypeOut, ownerId: ownerIdOut,
    eventType: 'message', beadType: 'message',
    // ★2026-10-08（`TD-20261008-VOICE-BEAD`）：★**不再写 `eventTypeTag`** ——
    //   该字段 `chronicle-v2.js` 从未声明 ⇒ mongoose strict **静默剥皮** ⇒ 自 2026-09-22 落地起
    //   **从未落库**，且全仓**零读方**。留一句写就是留一个"写了却没有"的假象（判例③-1 同族）。
    // ★来源可辨（会典 89 §四-5「传音不是推送·必须源起于她自己的决断」的**可验证前提**）：
    //   作者/系统口 ✓ · AI 决线接线后由决断链给 `'ai'`。★原先零写入 ⇒ 恒 schema 默认 `'system'`。
    source: String(source || 'author'),
    // ★★2026-10-26（`TD-20261026-VOICE-D6ALIGN` · 雷裁问二取甲）：summary 收窄到 **≤40 字**
    //   （会典 80 §八.9.1 V-a：「可召回点题 · ≤40 字 · 不编造」）。
    //   ★前缀固定 3 字「传来：」（旧前缀 8 字"传来一句话："信息量低且占额度）；
    //   ★正文额度 = 40 − 前缀实长（含名字实长）⇒ **名字再长也不超线**。
    summary: (() => {
      const prefix = prefixOut;                       // ★方向化题头（玩家 ⇒「你说：」/ 她 ⇒「她传来：」）
      const budget = Math.max(0, 40 - prefix.length);
      return prefix + text.slice(0, budget);
    })(),
    flesh: text,
    // ★发生地双写（2026-10-08）：顶层 `sceneId`（`:86` index）+ `spacetime.sceneId`（全部场景读口的判据，
    //   如 `routes/chronicle.js:382` / `chronicleQueryEngineV2.js:207,936`）—— 与对话珠同构（后者亦双写）。
    ...(sceneOf ? { sceneId: sceneOf } : {}),
    spacetime: {
      year: gameTime?.year ?? 1, month: gameTime?.month ?? 1, day: gameTime?.day ?? 1, hour: gameTime?.hour ?? 0,
      ...(sceneOf ? { sceneId: sceneOf } : {})
    },
    // ★扩展位（kind/threadId/payload）一次落位 ⇒ 将来"物件/邀约/回执/语音""群聊/一事一线"不必改契约
    messageMeta: {
      arriveAtChen: arrive, read: false, channel: chId,
      // ★2026-10-08：收件人**不再硬编码**（会典 89 §二-4 留位给角色↔角色；原先签名无此参 ⇒ 纸面留位）
      toType: String(toType || 'player'), toId: String(toId || 'player'),
      kind: String(kind || 'text'),
      threadId: String(threadId || `char:${cid}`),
      sentAtChen: nowChen,
      ...(sceneOf ? { fromSceneId: sceneOf } : {}),
      ...(payload ? { payload } : {})
    },
    ...(originYaoChange ? { originYaoChange } : {}),
    // ★★TD-20261125-GUANWAI-G1C3：`metadata` 是 Mixed（零 schema）⇒ 经验层原样落库、不被 strict 剥；
    //   ★无层 ⇒ **连 `metadata` 都不物化**（不留空壳·与 `provenance` 的"不给就无该键"同族口径）。
    ...(expLayer ? { metadata: { experienceLayer: expLayer } } : {})
  });
  probe('传音-发出', `角色=${name || cid}(${cid}) 信道=${chId} 到达辰=${arrive}（当前辰=${nowChen}·${arrive > nowChen ? '在路上' : '即达'}）种类=${kind || 'text'} 线=${threadId || `char:${cid}`} 来源=${source || 'author'} 场景=${sceneOf || '-'} 内容=${text.slice(0, 30)}`);
  // ★传音链专用日志（`voice-chain.log` · 一条信 = 一条线）
  try {
    require('./voiceChainLogger').logSend({
      entryId: doc.entryId, source: source || 'author', channel: chId,
      fromCharacterId: cid, fromName: name || cid, content: text,
      arriveAtChen: arrive, nowChen
    });
  } catch (_) { /* 日志失败不许拖垮主流程 */ }
  // ★★2026-11-05（TD-20261104-VOICE-B2 · 雷裁乙）：**玩家消息直接触发她的决断**（回应路）
  //   ★`source='player'` 且 `toType='character'` ⇒ ★**玩家发消息给她** ⇒ ★**直接触发她的决断**（不等势跨门槛）
  if (source === 'player' && toType === 'character') {
    try {
      require('./decisionAutoWire').onPlayerMessage({
        saveId, characterId: toId, gameId,
        messageContent: text, messageEntryId: doc.entryId
      });
    } catch (e) {
      Logger.warn('[MessageBeadService] 回应触发失败（静默·不阻塞主链）:', e.message);
    }
  }
  return { ok: true, entryId: doc.entryId, arriveAtChen: arrive, channel: chId };
}

/** ★名字解析（批量·一次查库）：id → name（查不到 ⇒ 空串，前端回退通信录/编号） */
async function _namesOf(ids) {
  const out = new Map();
  const list = [...new Set((ids || []).map(String).filter(Boolean))];
  if (!list.length) return out;
  try {
    const chars = await Character.find({ _id: { $in: list } }).select('name').lean();
    for (const c of chars) out.set(String(c._id), c.name || '');
  } catch (e) { probe('传音-信物', `名字解析降级（空）因=${e.message}`); }
  return out;
}

/**
 * 收件箱（**玩家可见面**的唯一查询口）
 * @param {Object} p · {saveId, gameTime, includeUnarrived}
 * @returns {Promise<Array>} 未到者**默认不返回**（★到达门：未到 ⇒ 玩家看不见）
 * ★2026-09-22 补 `fromName`（雷实测「怎么显示的是编号？」⇒ 后端回名字，前端不再显示 `char_xxx`）
 */
async function listInbox({ saveId, gameTime, includeUnarrived = false }) {
  const nowChen = _chen(gameTime);
  const rows = await ChronicleV2.find({
    saveId, eventType: 'message', 'messageMeta.toType': 'player',
    // ★★2026-10-08（信道与留痕合并）：**留痕（trace）不进收件箱** ——
    //   它的消费面是"**他到那个场景就看见**"（按 `spacetime.sceneId` 查珠·`routes/chronicle.js:382`），
    //   而 `trace` 信道**零时延**、收件人仍是 player ⇒ 若不排除，每颗留痕都会以"已到"的身分
    //   永远挂在收件箱里（且出现在**她完全没想过要通知你**的会话里）⇒ 会话列表长出幽灵会话。
    //   ★排除是**按消费面分工**，不是按信道名歧视：将来若加"场景定向"的收件箱，应在那个读口再纳入。
    'messageMeta.channel': { $ne: 'trace' }
  }).sort({ 'messageMeta.arriveAtChen': 1, _id: 1 }).lean();
  const visible = rows.filter(r => includeUnarrived || (nowChen != null && Number(r.messageMeta?.arriveAtChen ?? 0) <= nowChen));
  const names = await _namesOf(visible.map(r => r.ownerId));
  return visible.map(r => ({
    entryId: r.entryId,
    fromCharacterId: r.ownerId,
    fromName: names.get(String(r.ownerId)) || '',        // ★她的名字（空 ⇒ 前端回退）
    content: r.flesh || r.summary || '',
    arriveAtChen: r.messageMeta?.arriveAtChen ?? null, read: !!r.messageMeta?.read,
    channel: r.messageMeta?.channel || '', originYaoChange: r.originYaoChange || null,
    // ★★2026-10-08 扩展位出口（否则 `会典 89 §二-2`「加种类不必改契约」是**空话**：
    //   原先投影只有 8 键 ⇒ "她送来一件物"的物名、回执、一事一线**永远到不了玩家眼前**）。
    kind: r.messageMeta?.kind || 'text',
    payload: r.messageMeta?.payload ?? null,
    threadId: r.messageMeta?.threadId || '',
    fromSceneId: r.messageMeta?.fromSceneId || r.spacetime?.sceneId || '',
    sentAtChen: r.messageMeta?.sentAtChen ?? null,
    readAtChen: r.messageMeta?.readAtChen ?? null,
    toType: r.messageMeta?.toType || 'player'
  }));
}

/**
 * ★★2026-11-05（实机反馈 · 雷：「我们发出的消息的字似乎也没被显示在传音框」）：
 *   **玩家已发出的话**（双向会话的右侧）——`listInbox` 只返回"她发来的"，
 *   双向聊天窗口还需要"我说过的"这一侧。
 *   ★**只读旁路**：不回包进收件箱语义（角标/未读不数它），只给会话详情合并展示。
 *   ★按**发出辰**升序（同 line 内与她的话按时间交织）；不含 `trace`（留痕不是会话线）。
 * @returns {Promise<Array>} `{ entryId, direction:'out', toCharacterId, toName, content, sentAtChen, arriveAtChen, channel, kind, threadId }`
 */
async function listSent({ saveId, limit = 300 }) {
  const rows = await ChronicleV2.find({
    saveId, eventType: 'message', source: 'player', 'messageMeta.toType': 'character'
  }).sort({ 'messageMeta.sentAtChen': 1, _id: 1 }).limit(limit).lean();
  // ★2026-11-14：收件人改读 **`messageMeta.toId`**（真正表方向的键）——
  //   旧实现用 `r.ownerId` 当收件人 ⇒ 与"珠的归属"绑成一件事；方向化之后
  //   玩家发出的柱挂**玩家角色**名下（ownerId≠她）⇒ 必须改读 toId，否则 `toCharacterId` 会变成玩家自己。
  const toIds = rows.map(r => String((r.messageMeta && r.messageMeta.toId) || '')).filter(Boolean);
  const names = await _namesOf(toIds);
  return rows.map(r => ({
    entryId: r.entryId,
    direction: 'out',
    toCharacterId: String((r.messageMeta && r.messageMeta.toId) || ''),
    toName: names.get(String((r.messageMeta && r.messageMeta.toId) || '')) || '',
    content: r.flesh || r.summary || '',
    sentAtChen: r.messageMeta?.sentAtChen ?? null,
    arriveAtChen: r.messageMeta?.arriveAtChen ?? null,
    channel: r.messageMeta?.channel || '',
    kind: r.messageMeta?.kind || 'text',
    threadId: r.messageMeta?.threadId || ''
  }));
}

/**
 * ★**通信录**：与她**互换过传音号**的人（雷：「信物，其实就是类似**给个 QQ 号**的性质，
 *   像是**开个聊天窗口**」）⇒ 这张表就是"能给你传音的人"。
 * @returns {Promise<Array<{characterId:String, name:String}>>}
 */
async function listContacts({ saveId }) {
  try {
    const { states } = await _saveCtx(saveId);
    const ids = states instanceof Map ? [...states.keys()] : Object.keys(states || {});
    const withToken = ids.filter((cid) => {
      const v = _stateOf(states, cid)?.relationshipFlags?.['传音信物'];
      return !!(v && Number(v) > 0);
    });
    if (!withToken.length) return [];
    const chars = await Character.find({ _id: { $in: withToken } }).select('name').lean();
    const nameOf = new Map(chars.map(c => [String(c._id), c.name || '']));
    return withToken.map(cid => ({ characterId: String(cid), name: nameOf.get(String(cid)) || '' }));
  } catch (e) {
    probe('传音-信物', `通信录读取降级（按空）因=${e.message}`);
    return [];
  }
}

/**
 * ★**互换传音号**（= 信道建立/解除）—— 唯一写口
 * ★**正式的"交换信物"交互（对话里给号）留待接线**；本函数是其接口（作者/事件亦可调用）。
 * @returns {Promise<Boolean>}
 */
async function setVoiceToken({ saveId, characterId, on = true, characterName = '' }) {
  const { UserSave } = require('../models');
  const cid = String(characterId || '');
  if (!saveId || !cid) return false;
  const path = `data.characterStates.${cid}.relationshipFlags.传音信物`;
  await UserSave.updateOne({ _id: saveId }, on ? { $set: { [path]: 1 } } : { $unset: { [path]: '' } });
  probe('传音-信物', `${on ? '建立' : '解除'}信道（互换传音号）角色=${characterName || cid}(${cid})`);
  return true;
}

/** ★标记已读（★幂等：已读再读不改变 `readAtChen`） */
async function markRead({ saveId, entryId, gameTime }) {
  const nowChen = _chen(gameTime);
  const r = await ChronicleV2.updateOne(
    { saveId, entryId, eventType: 'message', 'messageMeta.read': { $ne: true } },
    { $set: { 'messageMeta.read': true, 'messageMeta.readAtChen': nowChen } }
  );
  probe('传音-已读', `entry=${entryId} 命中=${r.modifiedCount || 0}（0=已读幂等）`);
  // ★传音链专用日志（`voice-chain.log` · 一条信 = 一条线）
  try {
    require('./voiceChainLogger').logRead({ entryId, readAtChen: nowChen, nowChen });
  } catch (_) { /* 日志失败不许拖垮主流程 */ }
  return { ok: true, changed: (r.modifiedCount || 0) > 0 };
}

module.exports = { hasVoiceToken, setVoiceToken, listContacts, sendMessage, listInbox, listSent, markRead, CHANNELS, DEFAULT_CHANNEL, DEFAULT_DELAY_CHEN, RATE_LIMIT_CHEN, MAX_CONTENT_CHARS, MAX_PAYLOAD_BYTES, MAX_ID_CHARS,
  // ★TD-20261117-POSTIME（丙）：同场景闸的内部判据导出**仅供锚**（`_isSameScene` / `_sameSceneProbeLine`）——
  //   本文件对外写口仍是 `sendMessage`（唯一写口不变）。
  _isSameScene, _sameSceneProbeLine };
