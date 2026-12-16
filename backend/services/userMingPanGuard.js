/**
 * userMingPanGuard — 玩家侧命盘权威把门（TD-PLAYERGUARD · P2-5 小地道 2026-09-11）
 *
 * 施工令：docs/运志/TD-PLAYERGUARD-20260911_玩家页命盘根基归位与玩家侧写口把门_施工令.md（§三 P2-5）
 * P0 依据：docs/运志/TD-PLAYERGUARD-20260911_P0链路审计_离昭.md（§二 B1 六条写口 / B2 收口点设计 / B3-② 落法铁律 / B4）
 *
 * ── 为什么要这个模块（判例㉑「一处收口」·`services/birthTimeGuard.js` 文件头的「唯一权威常量 = `baziEngine.MIN_VALID_BIRTH_YEAR`」逐字先例）──────────
 *   NPC 侧早在 `models/character.js` 的 `sanitizeMingPanAuthority`（WRITEGUARD 把门）就有把门，
 *   **玩家侧一条都没有**：P0 B1 实测 **6 条**玩家侧写口，**6/6** 都能写入伪造 `bazi`/`daXianConfig`
 *   （发现 3 的真凶就是写口 #1：客户端把 `daXianConfig.stepYears` 从 100 回写成 `null`）。
 *   本模块 = 把"命盘权威归服务端"这条口径**收敛成唯一一处实现**，由两处载体调用：
 *     ① `models/userCharacter.js` pre-save 钩子（覆盖 `create`/`save` ⇒ 写口 #1/#3）
 *     ② **存档级**写路在 service 层显式调（`routes/characterCard.js` 两分支 · `routes/userSaves.js` 两处）
 *        —— 存档副本 `UserSave.data.userCharacter` 是 `strict:false` 的 Mixed 路径，模型钩子**摸不到**。
 *
 * ── 规则：R1 / R2′ / R2b′ / R3 ────────────────────────────────────────────────────────────
 *   | R1   | `mingPan` 为 falsy            | 无命盘 ⇒ 打针 `PLAYERGUARD-命盘缺席` 且**不新建**（缺口 N5·定音 6 不声明子 Schema） |
 *   | R2′  | 有 `mingPan` 但**无 `birthTime`** | **忽略客户端派生键**（不打针·不重算·不删除 `birthTime` 本身） |
 *   | R3   | 有 `birthTime` 且 `Number(year)` 是有限数 | **丢弃**客户端派生的 `bazi/mingGong/shenGong/daXian/qiYun`（含 `error`）⇒ **服务端现算** |
 *   | R2b′ | 有 `birthTime` 但 `year` **非有限数** / **非对象** | **忽略客户端派生键 + 打针**（不重算·不 400） |
 *
 * ── ★R2/R2b ⇒ R2′/R2b′ 的**唯一**语义变更（TD-PLAYERGUARD P2-7·2026-09-11·P3 `BY-1` 反核改判）──
 *   **病灶**：改前的 R2/R2b 是「无合法 `birthTime` ⇒ **原样透传**」⇒ **客户端可主动触发**：
 *     把 `mingPan.birthTime` 送成 `null` / `{}` / `{year:null}` / 字符串 ⇒ 把门**放弃清洗**
 *     ⇒ 同一次提交里的伪造 `bazi`/`daXian`/`daXianConfig` **原样落库**（P3 实测写口 #1/#2/#6 读回库命中）。
 *   **改法**：`mingPan` 存在但**无合法 `birthTime`** ⇒ **只对 `birthTime` 本身透传**，
 *     **忽略客户端提供的受管派生键**（`IGNORED_DERIVED_KEYS` = `bazi`/`mingGong`/`shenGong`/
 *     `daXian`/`qiYun`/`daXianConfig`/`error`）。
 *   ★**"忽略"在两类载体上含义不同（务必分清·别做成"抹除"）**：
 *     · **键级写口**（`routes/characterCard.js` 两分支的 `uc.mingPan[key] = …` 合并环）⇒ 合并点先用
 *       `selectClientMingPanKeys()` 过滤 ⇒ 这 7 个键**根本没被合并进载体** = **完全非破坏**
 *       （DB 既有值一字不动 ⇒ 本函数只需**跳过**·见 `opts.keyLevelWrite`）。
 *     · **整块写口**（建档 `create` / `findOneAndUpdate` 的 update 对象 / 存档副本整块提交 / NPC
 *       `ensureV2Structure` 的入参）⇒ 载体**就是将被写入的那一份** ⇒ 直接把客户端派生键从载体上剔除
 *       （纯对象 `delete` · 本载体 `set('mingPan.<k>', null)`）；"落 null"是令 §三 P2-7.2 明写的两种形态之一。
 *   ★**不新增"抹掉"语义**（令 §三 P2-7.2 原文仍然有效）：R2′/R2b′ **不得**把「本来没有 `mingPan`」
 *     变成有、**不得**删 `birthTime` 本身、**不得**触碰 `IGNORED_DERIVED_KEYS` 之外的任何键
 *     （⇒ BY-3 的"客户端残留键"面**未扩张也未收窄**·仍按令只登记）。
 *
 * ── ★与 NPC 侧的**唯一**必要分叉：`realm` 的取法 ──────────────────────────────────────────
 *   `Character.cultivation` 与 `UserCharacter.cultivation` 现在**同源**为对象 `{realm}`（`CultivationSchema`·
 *   `models/schemas/cultivation.js`）；**M-1 前 `UserCharacter.cultivation` 是纯 String**（这就是当初必须分叉的原因）。
 *   ⇒ 当时照抄 `character.js` 的 `sanitizeMingPanAuthority` 里 `data.cultivation?.realm` 会取到
 *   `undefined` ⇒ 步长恒 100 ⇒ **归一化静默失效**（P0 A5-b 点名的"最可能翻车的一行"）。
 *   本模块用 `readRealm()`：`typeof cultivation === 'string' ? cultivation : cultivation?.realm`（两形兼容）。
 *   ★M-1（TD-20260918-BATCHM·2026-09-18）：两壳外形已收口为同一 sub-schema（`models/schemas/cultivation.js`），
 *     本处两形兼容**改为委托** `normalizeCultivation()`（判例㉑·行为逐字不变）——上段"唯一必要分叉"已成历史。
 *
 * ── ★红线（违反即返工）──────────────────────────────────────────────────────────────
 *   1. **绝不得调 `checkBirthYear`**：真库 **10 份 `usersaves` 的 `birthTime.year` 全是 1**
 *      （`< MIN_VALID_BIRTH_YEAR = 1e6`）+ UC#2 是 2 ⇒ 一用就会让玩家每次「同步到当前存档」**当场 400
 *      断链**（且 `isStaleSaveResponse` 只认 404 ⇒ 玩家看不懂）。出生年下限的 400 面**已五路收敛**
 *      在 `services/birthTimeGuard`，本批**不扩张**（`baziEngine.js` 的 `MIN_VALID_BIRTH_YEAR` 上方注释逐字记录）。
 *      ⇒ 本模块对 `year = 1` 取 **R3 形态**（有限数 ⇒ 服务端现算），**永不产生新的 400**。
 *   2. **落法必须是"键级原地写"**：`uc.mingPan = uc.mingPan || {}` 之后 **delete 受管键 + 逐键赋值
 *      + `markModified('mingPan')`**；**禁止**整路径赋值 `uc.mingPan = cleaned`（P0 B3-② 六种语句形态实测：
 *      整路径赋值会被 mongoose **静默丢弃** ⇒ 变成最坏的空转："日志说把门了、库里没变"·判例⑯）。
 *      ★**P5-2 实测补正（本批新增·两种载体必须分形）**：`delete` 只在**纯对象**（Mixed 存档副本 /
 *      `findOneAndUpdate` 的 update 对象）上安全；在 **mongoose 文档**的嵌套路径上，`delete` 之后
 *      即使逐键赋值 + `markModified` 也**收不到**（落库仍是客户端伪造值）⇒ 文档一律走
 *      `set('mingPan.<k>')`（**仍是键级**）。两组对照的原始数据见施工回执 §变异探针/§读回库。
 *   3. **处理面逐字限定为 `mingPan` 一个键**：不碰 `congenital` / `observationProtocol` /
 *      **`acquiredObservation`**（后天数据·`routes/characterCard.js` 的「acquiredObservation 为只读字段，不接受 PUT 修改」明写不接受 PUT）。
 *   4. **纯函数·零 IO·无 DB**：本模块不连库、不查库、不写库（唯一副作用是埋点）。
 *
 * ★已知边界（诚实标注·见回执）：`UserCharacter` 的 `mingPan` 是**带默认值的嵌套路径** ⇒
 *   `new UserCharacter({})` 时它**已经是对象**（`birthTime.year = 1`）⇒ 模型层**不存在**"mingPan 缺席"态；
 *   "缺席"只存在于存档副本（Mixed）⇒ 载体①（pre-save）必须**只在本次存盘真的动过 `mingPan` 时**把门
 *   （否则会把 schema 默认噪声当成"客户端提交了 birthTime"⇒ 给每个角色凭空排一张盘·并让 BEADGUARD
 *   「留空=不排盘」失效）。判据见 `models/userCharacter.js` pre-save 的 `_mingPanTouched`。
 */

// ★本 require **刻意保留**：判定体下沉基座后，本文件已不直接调用 `baziEngine`（现由基座在 R3 分支
//   内**惰性 require**）。保留它 = **不改模块加载图**（零行为变化优先·见回执 §六「已知保留」）。
const baziEngine = require('./baziEngine');
// M-1（TD-20260918-BATCHM·2026-09-18）：修为归一唯一一处（零依赖叶子 ⇒ 无环）
const { normalizeCultivation } = require('../models/schemas/cultivation');

/** 针名（`<批次>-<环节>` 约定·`utils/probeLogger.js` 文件头的「埋点命名约定」）——两类**处置动作不同** ⇒ 两个独立可过滤针 */
const PROBE_POINT_GATE = 'PLAYERGUARD-命盘把门';          // 真改写了客户端派生值（幂等不打针）
const PROBE_POINT_PAN_ABSENT = 'PLAYERGUARD-命盘缺席';    // mingPan 缺席 ⇒ 把门无从下手（缺口 N5 的显性化）

/**
 * ★★**决策层同源基座**（TD-20260920-BATCHL4a·2026-09-20 小地道）─────────────────────────────
 *
 * R1/R2′/R2b′/R3/R3-failed 的**判定阶梯**与**受管键常量**、以及 `isBirthTimeValid` 判据，
 * 全部下沉到 `models/schemas/ming-pan-derivation.js`（判例㉑：一个概念一个出口）。
 * 本模块改为**委托 + 再导出**：
 *   · **对外导出表一字不改**（`module.exports` 仍是原先 13 个键）⇒ 既有 5 套锚零改动；
 *   · `IGNORED_DERIVED_KEYS` / `MINGPAN_WRITE_SKIPPED` / `MANAGED_MINGPAN_KEYS` / `STRIPPED_MINGPAN_KEYS`
 *     经**解构再导出** ⇒ 仍是**同一引用对象**（NPC 壳与玩家壳必然同一份）；
 *   · 本文件**只保留**：针名与针文（`PLAYERGUARD-命盘把门`/`命盘缺席`）、键级写口采纳判据、
 *     `readRealm`、以及**载体内侧**的键级/浅拷贝工具（这些是玩家壳载体面的东西）。
 *
 * ★**为什么不置顶 require 服务层**：本基座**零依赖叶子**（顶层不 require 任何模块，
 *   `baziEngine` 在 R3 分支内**惰性 require**）⇒ 模型层 require 它不构成"模型→服务"倒置。
 */
const {
  isBirthTimeValid,
  decideMingPanDerivation,
  applyMingPanDerivation,
  IGNORED_DERIVED_KEYS,
  MANAGED_MINGPAN_KEYS,
  STRIPPED_MINGPAN_KEYS,
  MINGPAN_WRITE_SKIPPED
} = require('../models/schemas/ming-pan-derivation');
// ★模块对象引用（供"决策/落法"以属性读取方式调用 ⇒ 判例㉑ 的可替换性 + L4a-1 反事实实测）
const mingPanDerivation = require('../models/schemas/ming-pan-derivation');

// ★★「该路径不写」哨兵 `MINGPAN_WRITE_SKIPPED` 的**定义与全部机制注释**已按令 §一 B3 下沉到
//   `models/schemas/ming-pan-derivation.js`（唯一一处定义·判例㉑）；本模块经上方解构**再导出**
//   ⇒ 仍是**同一 Symbol 引用对象**（`models/character.js` 惰性 require 的也是同一个）。
//   ★语义速记（详见基座注释）：R2′/R2b′ 在**整块写口**上返回本哨兵 ⇒ 调用方从落库指令那一份里
//     **删掉 `mingPan` 键** ⇒ `$set` 里没有该路径 ⇒ 库内既有值一字不动（不写 `null`/不写空壳）。

// ★`isBirthTimeValid`（唯一判据）已按令 §一 A/B3 下沉到基座（逐字搬移），上方解构再导出。


/**
 * ★★**键级写口的采纳判据**（判据**唯一一处**·判例㉑）——**P3-d 补正**（2026-09-11 小天道）。
 *
 * ★与 `selectClientMingPanKeys` 的**唯一且关键**的区别：本函数判的是**载体上已被 mongoose cast 过的
 *   `birthTime`**（`carrierPan.birthTime`），而不是客户端原始 JSON。
 *
 * 为什么要这样（P3-d 实测的残留绕过口）：
 *   写口 `routes/characterCard.js` 的合并环节发生在**声明式 schema 载体**（`UserCharacter` /
 *   `Character` 的 `mingPan` 是 SingleNested）上 —— 给 `carrierPan.birthTime` 赋值时 mongoose
 *   **同步完成 cast**。而把门 `sanitizeUserMingPanAuthority` 读的是**cast 之后**的值。
 *   实测分歧：客户端送 `birthTime = { year: '' }` ⇒ `Number('') === 0` 是有限数（判原始 JSON 会认它"合法"）
 *   而 mongoose 对 Number 路径把 `''` **cast 成 `null`** ⇒ 把门读到 `year = null` ⇒ 走 R2b′
 *   ⇒ `keyLevelWrite` 又让 `_ignoreClientDerivedKeys` "只跳过不剔除" ⇒ **伪造四柱/`stepYears:999` 原样落库**。
 *   ⇒ 判据必须取**载体真状态**（与 BY-4「从真异常的 path 取判据」同一教训）。
 *
 * 语义（与改前的 `selectClientMingPanKeys` 在**其余全部形态上逐字等价**，只收掉上述分歧口）：
 *   1. 客户端**没送** `birthTime` 键 ⇒ 返回 `[]`（一个键都不合并 —— "连 birthTime 都没送" 的老口径，
 *      ★**不扩张** BY-3 的"客户端残留键"面）；
 *   2. 客户端送了，但**载体上 cast 后**的 `birthTime` 不合法 ⇒ 返回 `[]`
 *      （`birthTime` 本身由调用方在**赋值时**已透传；派生键一律不采纳）；
 *   3. 客户端送了且**载体上 cast 后**合法 ⇒ 返回客户端 `pan` 的全部键**除 `birthTime`**（交原流程：
 *      R3 会丢弃派生键并现算 ⇒ 行为与改前完全一致）。
 *
 * @param {Object} carrierPan - **载体**的 `mingPan`（其 `birthTime` 必须是**已被 mongoose cast 过**的那一个）
 * @param {Object} clientPan - 客户端提交的 `updates.mingPan`
 * @returns {String[]} 允许合并进载体的键名（**不含 `birthTime`**）
 */
function acceptedClientMingPanKeys(carrierPan, clientPan) {
  if (!clientPan || typeof clientPan !== 'object') return [];
  // ① 客户端本次没送 birthTime ⇒ 一个键都不合并（老口径·BY-3 面不扩张）
  if (!Object.prototype.hasOwnProperty.call(clientPan, 'birthTime')) return [];
  // ② 判据取**载体真状态**（cast 后）—— 这是 P3-d 补正的核心
  if (!isBirthTimeValid(carrierPan)) return [];
  // ③ 合法 ⇒ 采纳客户端全键（birthTime 已由调用方在赋值时透传）
  return Object.keys(clientPan).filter((k) => k !== 'birthTime');
}

/**
 * ★**键级写口**用：本次**允许从客户端 `mingPan` 采纳**的键清单（R2′ 的"不写"落地形态）。
 *
 * ★★★**P3-d 警告（2026-09-11 小天道·读回库实测）——已被 `acceptedClientMingPanKeys` 取代**：
 *   本函数判的是**客户端原始 JSON**，与"载体上 cast 后的值"**不等价**（实测分歧见
 *   `acceptedClientMingPanKeys` 的注释）。**新调用点一律用 `acceptedClientMingPanKeys(载体, 客户端)`**。
 *   ⇒ 落库判据必须取**载体真状态**（与 BY-4「从真异常的 path 取判据」同一教训）。
 *   本函数保留导出仅为**纯函数面契约**（`playerguard-by1-r2prime.test.js` BY1-6 钉其行为）。
 *
 * @param {Object} pan - 客户端提交的 `updates.mingPan`
 * @returns {String[]} 允许合并的键名
 * @deprecated 不得用于写口合并点的落库判据（判原始 JSON ≠ 判 cast 后的载体）⇒ 用 `acceptedClientMingPanKeys`
 */
function selectClientMingPanKeys(pan) {
  if (!pan || typeof pan !== 'object') return [];
  if (isBirthTimeValid(pan)) return Object.keys(pan);
  return Object.prototype.hasOwnProperty.call(pan, 'birthTime') ? ['birthTime'] : [];
}

/**
 * `selectClientMingPanKeys` 的**整块形态**（返回过滤后的浅拷贝·键序保持）。
 * 供"客户端整块提交一个 `mingPan` 对象"的写口使用（如 `create` 前的入参）。
 * @param {Object} pan
 * @returns {Object}
 */
function pickClientMingPan(pan) {
  const out = {};
  if (!pan || typeof pan !== 'object') return out;
  selectClientMingPanKeys(pan).forEach((k) => { out[k] = pan[k]; });
  return out;
}

/**
 * ★realm 取法（**兼容 String 与对象两形**）——**委托** `normalizeCultivation()`（判例㉑ 唯一一处）。
 *   M-1（TD-20260918-BATCHM）前是本模块自带的两形判断；收口后改为委托，行为逐字不变
 *   （测试钉：`readRealm('金丹期')→'金丹期'` / `readRealm({realm:'金丹'})→'金丹'` / `readRealm(undefined)→null`）。
 * @param {String|Object|null|undefined} cultivation - `UserCharacter.cultivation`（对象；**存量档可能仍是 String**）或 `Character.cultivation`（{realm}）
 * @returns {String|null} 修为境界原文（**不归一化**·归一化只落 `baziEngine.getStepYearsByRealm` 唯一一处）
 */
function readRealm(cultivation) {
  const r = normalizeCultivation(cultivation).realm;
  return r === undefined ? null : r;
}

/** 命盘签名的**比对面**（与 `models/character.js` 的 `_mingPanRewriteSignature` 逐字同口径：四柱 + 两宫 + 起运方向 + 12 步干支） */
function _mingPanSignature(pan) {
  if (!pan) return '无命盘';
  const gz = (p) => (p && p.gan && p.zhi ? `${p.gan}${p.zhi}` : '—');
  const b = pan.bazi || {};
  const four = [b.year, b.month, b.day, b.hour].map(gz).join('');
  const steps = Array.isArray(pan.daXian) ? pan.daXian.map(gz).join('') : '—';
  return `${four}|命宫${gz(pan.mingGong)}|身宫${gz(pan.shenGong)}|${pan.qiYun?.direction || '—'}|${steps}`;
}

/** 埋点（失败静默——埋点不是业务） */
function _safeProbe(point, message) {
  try {
    const { probe } = require('../utils/probeLogger');
    probe(point, message);
  } catch (_) { /* 埋点失败不得影响写入（判例：埋点不是业务） */ }
}

/**
 * 命盘权威值清洗（**纯函数·零 IO·无 DB**）
 *
 * ★TD-20260920-BATCHL4a（P2 小地道·令 §一 B5）：判定阶梯**改为委托**唯一基座
 *   `models/schemas/ming-pan-derivation.decideMingPanDerivation`。
 *   行为**逐字不变**（R1/R2′/R2b′/R3/R3-failed 的判据、输出对象及其**键序**全部由基座逐字搬移）。
 *   ★本函数只保留**玩家壳独有的两处针文**（R2b′ 的"忽略派生键"针 + R3-failed 的"失败"针）——
 *     针名 `PLAYERGUARD-命盘把门` 与针文逐字未改（销账锚靠它）。
 *   ★旧名 R2/R2b（"原样透传"）**已废除**（客户端可主动触发·见基座文件头 D9/E2）——
 *     现行是 **R2′/R2b′**，别按旧名改回去。
 *
 * @param {Object} ucLike - `{ cultivation, gender, mingPan, name }` 形状的普通对象 / 子文档 / mongoose 文档
 * @returns {{action:String, mingPan:Object|null, realm:String|null, stepYears:Number|null}}
 *   action ∈ `R1-absent` | `R2-ignore-derived` | `R2b-ignore-derived` | `R3-recompute` | `R3-failed`
 */
function sanitizeUserMingPanAuthority(ucLike) {
  // ★`realm` **由本壳取好传入**（基座不自己取·见基座文件头「唯一保留分叉」）：
  //   `readRealm` 兼容存量**字符串** `cultivation`，而 NPC 壳是纯属性取 ⇒ 字符串形态下**不同值**
  //   （实测：`readRealm('金丹')`='金丹' ⇒ 步长 **200**；`'金丹'.realm`=undefined ⇒ **100**）
  //   ⇒ 取法**不得统一**（统一即改行为·违红线 1）。
  //   ★`ucLike && ucLike.cultivation` 与改前 R1 分支逐字一致（`ucLike` 为 null 时取 `null`）。
  const decision = mingPanDerivation.decideMingPanDerivation(ucLike, {
    shell: 'player',
    realm: readRealm(ucLike && ucLike.cultivation)
  });

  // ── R2b′：**针文原样保留**（`clientPan.birthTime.year` ≡ 基座判据读到的 `rawYear`·逐字等价）──────
  if (decision.action === 'R2b-ignore-derived') {
    const clientPan = ucLike.mingPan;
    _safeProbe(PROBE_POINT_GATE,
      `玩家=${ucLike.name || '未命名'} 客户端=${_mingPanSignature(clientPan)}` +
      ` 服务端=忽略派生键（birthTime.year 非有限数：${String(clientPan.birthTime.year)}·只透传 birthTime 本身·**不 400**）`);
  }

  // ── R3-failed：**针文原样保留**（原因串 = 基座失败形态里的 `error`）────────────────────────────
  if (decision.action === 'R3-failed') {
    _safeProbe(PROBE_POINT_GATE, `玩家=${ucLike.name || '未命名'} 结果=失败 原因=${decision.mingPan.error}`);
  }

  return decision;
}

/**
 * ★Q-BASE-4（2026-11-27）：撤销“原无 mingPan”载体上的空壳键。
 *
 * 为什么不能只用 `delete`：D4a 起 `mingPan` 在 `UserCharacterDataSchema` 是**显式声明的 Mixed**；
 * 此时 `ucLike` 是 mongoose 子文档，`delete ucLike.mingPan` 只删实例自有属性，
 * 路径访问器仍返回文档里的旧值/伪造值 ⇒ 客户端伪造 pan 仍会随 `save()` 落库。
 *
 * 载体分形：
 * - mongoose 文档/子文档（有 set+markModified）⇒ `set('mingPan', undefined)` + markModified；
 * - 纯对象 ⇒ 保留 delete（无 mongoose 路径访问器）。
 *
 * @param {Object} ucLike
 * @returns {Boolean} 是否执行了撤销
 */
function _resetAbsentMingPan(ucLike) {
  if (!ucLike) return false;
  try {
    if (typeof ucLike.set === 'function' && typeof ucLike.markModified === 'function') {
      ucLike.set('mingPan', undefined);
      ucLike.markModified('mingPan');
      return true;
    }
    delete ucLike.mingPan;
    return true;
  } catch (_) {
    // 不可删/不可设 ⇒ 保持旧行为，不把把门变成抛错源；上层仍会打“缺席”针。
    return false;
  }
}

/**
 * 把门**落法**（键级原地写）——载体调用它，而不是自己写赋值语句。
 *
 * ★为什么必须由本模块统一落（而不是各载体自己 `uc.mingPan = …`）：P0 B3-② 实测六种语句形态 ⇒
 *   存档级（Mixed）只有"键级原地写 + `markModified('data')`"落库；**整路径赋值必被静默丢弃**。
 *   一处实现 ⇒ 6 条写口不可能各自漂移成六种落法（判例㉑/⑲）。
 *
 * @param {Object} ucLike - 含 `{ cultivation, gender, mingPan, name }` 的对象/子文档/文档（**会被原地修改**）
 * @param {Object} [opts] - `{ where: String, hadPanPath: Boolean, keyLevelWrite: Boolean }`
 *   `where` 仅用于针文归因（如 `存档副本` / `全局模板` / `文档pre-save`）；
 *   ★`hadPanPath: false` = **本次请求开始时该载体的库内/内存对象尚无 `mingPan` 路径**
 *     （★只能由载体在**改动之前**采样：`routes/characterCard.js` 里那句 `uc.mingPan = uc.mingPan || {}`
 *     会**抢先把空壳建起来** ⇒ 把门若只看当下状态，永远看不到"缺席"这件事·缺口 N5 就永远不显性）。
 *     此时 ⇒ 打针 `PLAYERGUARD-命盘缺席` + **撤销那个空壳键**（"不新建"在**数据面**成立）+ 不写权威值。
 *   ★`keyLevelWrite: true` = 本载体的 `mingPan` 是**键级合并**而成的（合并点已用
 *     `selectClientMingPanKeys()` 过滤过客户端受管键）⇒ R2′/R2b′ **只跳过、不剔除**
 *     （剔除 = 抹掉库内既有权威值 ⇒ 与令 §三 P2-7.2「键级写口完全非破坏」相反）。
 * @returns {{action:String, mingPan:Object|null, realm:String|null, stepYears:Number|null, rewritten:Boolean}}
 */
function applyUserMingPanAuthority(ucLike, opts = {}) {
  const where = opts.where ? String(opts.where) : '未声明载体';
  const decision = sanitizeUserMingPanAuthority(ucLike);
  const who = (ucLike && ucLike.name) || '未命名';

  // ── R1 / hadPanPath=false：缺席 ⇒ **打针 + 不新建**（缺口 N5：原先是"静默无效"= 把门空转）────
  //   ★定音 6：**不声明** `UserSave` 子 Schema 的 `mingPan`（声明会同时救活客户端伪造路，且反转
  //   `beadguard-birthtime.test.js` 的 T-6b「存档级 birthTime 写路是**死写**（`UserCharacterDataSchema` 未声明 `mingPan`）」钉）
  //   ⇒ 这条写路本就"条件生效"⇒ 必须让它**可察觉**而不是假装把住了。
  if (decision.action === 'R1-absent' || opts.hadPanPath === false) {
    _safeProbe(PROBE_POINT_PAN_ABSENT,
      `玩家=${who} 载体=${where} 结果=跳过·原无命盘路径（不新建·定音6 未声明 UserSave 子 Schema）`);
    // ★撤销"为接客户端 pan 而就地建起的空壳键"：令"不新建"在**数据面**成立。
    //   （若只打针不撤，客户端伪造键会**搭上这班车**——把门的语义变成"给伪造值开路"。）
    if (opts.hadPanPath === false && ucLike && ucLike.mingPan) {
      _resetAbsentMingPan(ucLike);
    }
    return { ...decision, action: 'R1-absent', mingPan: null, rewritten: false };
  }

  // ── R2′ / R2b′：**忽略客户端派生键**（R2b′ 的针已在 `sanitizeUserMingPanAuthority` 内打过）──────
  //   ★"忽略"的落地形态**按载体分形**（见文件头）：键级写口已在合并点"不写"（⇒ 本函数跳过）；
  //     整块写口（载体就是将被写入的那一份）⇒ 从载体上剔除客户端派生键。
  if (decision.action === 'R2-ignore-derived' || decision.action === 'R2b-ignore-derived') {
    const stripped = _ignoreClientDerivedKeys(ucLike, opts);
    return { ...decision, rewritten: stripped > 0, ignoredDerivedKeys: stripped };
  }

  // ── R3：**键级原地写**（红线 2）——★TD-20260920-BATCHL4a（令 §一 B6）：落法**函数体搬入基座**
  //   `models/schemas/ming-pan-derivation.applyMingPanDerivation`（**唯一一处**·按载体分形）。
  //   ★"禁止整路径赋值"红线仍成立：玩家侧一律**键级**（mongoose 文档 `set('mingPan.<k>')` /
  //     纯对象 `delete` 后逐键赋值），**绝无** `ucLike.mingPan = cleaned`。
  //   ★该落法**只服务玩家壳**：NPC 壳的落法是 `models/character.js` 的 pre-save 第三链整路径赋值
  //     与 `ensureV2Structure` 的整块写 —— 与玩家侧**相反**，本批不动（令红线 3）。
  const before = _mingPanSignature(ucLike.mingPan);   // 已确认为 truthy（R1 已分流）
  const cleaned = decision.mingPan;

  mingPanDerivation.applyMingPanDerivation(ucLike, cleaned);

  const after = _mingPanSignature(cleaned);
  if (before !== after) {
    _safeProbe(PROBE_POINT_GATE, `玩家=${who} 载体=${where} 客户端=${before} 服务端=${after}`);
  }
  return { ...decision, rewritten: true, signatureBefore: before, signatureAfter: after };
}

/**
 * ★R2′/R2b′ 的**"忽略"落地面**：把客户端受管派生键从载体上剔除（**只剔除这 7 个键**·其它键一字不动）。
 *
 * 三种载体的形态（`opts.keyLevelWrite` ⇒ 直接跳过，见下）：
 * | 载体 | 形态 | 动作 |
 * |:--|:--|:--|
 * | **纯对象**（`findOneAndUpdate` 的 update 对象 · 前端直供的存档副本对象） | 对象**就是将被写入的那一份** | `delete target[k]`（P0 B3-② 实测形态） |
 * | **mongoose 文档 · 新建**（建档 `create`·`isNew === true`） | 库里没有既有权威值可破坏 | 逐键 `set('mingPan.<k>', null)`（"落 null"） |
 * | **mongoose 文档 · 已存在**（键级合并后的 pre-save / 全局模板写口） | 派生值来自**库内权威值** | **跳过**（剔除 = 破坏既有权威值 ⇒ 与令 §三 P2-7.2 相反） |
 *
 * ★`opts.keyLevelWrite === true`（=`routes/characterCard.js` 两分支：**键级写口**）⇒ **恒跳过**：
 *   合并点已用 `selectClientMingPanKeys()` 把客户端受管键挡在载体之外 ⇒ 这里"什么都不做"才是
 *   "DB 既有值一字不动"（完全非破坏）。若此处再剔除，反而会把库内**本来正确**的命盘抹掉。
 *
 * @param {Object} ucLike - 载体
 * @param {Object} opts - `{ keyLevelWrite }`
 * @returns {Number} 被剔除的键数（0 = 无客户端派生键可忽略 ⇒ 幂等）
 */
function _ignoreClientDerivedKeys(ucLike, opts) {
  if (!ucLike || !ucLike.mingPan) return 0;
  // ★键级写口：合并点已"不写"客户端派生键 ⇒ 本函数**不得**动载体（动 = 抹掉库内既有权威值）
  if (opts && opts.keyLevelWrite === true) return 0;

  const isMongooseDoc = typeof ucLike.set === 'function' && typeof ucLike.markModified === 'function';
  // ★已存在的 mongoose 文档：其派生值 = 库内权威值（客户端伪造键在键级写口已被挡）⇒ 跳过
  if (isMongooseDoc && ucLike.isNew !== true) return 0;

  const target = ucLike.mingPan;
  let stripped = 0;

  IGNORED_DERIVED_KEYS.forEach((k) => {
    try {
      if (isMongooseDoc) {
        const cur = ucLike.get(`mingPan.${k}`);
        if (cur === undefined || cur === null) return;          // 无客户端数据 ⇒ 不标记该路径（保持幂等）
        ucLike.set(`mingPan.${k}`, null);                       // 「落 null」（令 §三 P2-7.2 明写的两种形态之一）
        stripped += 1;
      } else if (target && Object.prototype.hasOwnProperty.call(target, k)) {
        delete target[k];                                       // 纯对象：直接删（P0 B3-② 实测形态）
        stripped += 1;
      }
    } catch (_) { /* 非声明路径/不可删/不可设 ⇒ 跳过该键（不阻断写入） */ }
  });

  if (stripped > 0 && isMongooseDoc) {
    try { ucLike.markModified('mingPan'); } catch (_) { /* 非 mongoose 对象 ⇒ 无需标记 */ }
  }
  return stripped;
}

module.exports = {
  sanitizeUserMingPanAuthority,
  applyUserMingPanAuthority,
  readRealm,
  isBirthTimeValid,
  selectClientMingPanKeys,
  acceptedClientMingPanKeys,
  pickClientMingPan,
  MANAGED_MINGPAN_KEYS,
  STRIPPED_MINGPAN_KEYS,
  IGNORED_DERIVED_KEYS,
  MINGPAN_WRITE_SKIPPED,
  PROBE_POINT_GATE,
  PROBE_POINT_PAN_ABSENT
};
