/**
 * ming-pan-derivation — 命盘派生「决策层」同源基座（TD-20260920-BATCHL4a · P2 小地道 2026-09-20）
 *
 * 施工令：docs/运志/TD-20260920-BATCHL4a_派生决策层同源_施工令.md（§一 A/B1~B6）
 * P1 锁位：docs/运志/TD-20260918-BATCHL4_P1离昭清单.md（§一 两套派生实现逐字对照表）
 *
 * ── 为什么要这个模块（判例㉑「一个概念一个出口」·照 `schemas/cultivation.js` 范式）─────────
 *   ★**先纠一个前提**（令 §〇）：**排盘引擎早已唯一**（`services/baziEngine.deriveMingPan`），
 *   且纯确定性。真正分叉的是**决策层**——谁决定派生/不派生 · 判据是什么 · 结果落哪 · 拒绝怎么拒；
 *   而它今日是"**两份手抄体 + 共用常量**"：
 *     · 玩家壳 = `services/userMingPanGuard.sanitizeUserMingPanAuthority`
 *     · NPC 壳 = `models/character.sanitizeMingPanAuthority`（**手抄第二份**）
 *   ⇒ 本模块把"**判定阶梯**"收成一处（口径同源）；**落法按载体分形保留**（D3：两壳落法相反，
 *     强行统一会造出 DB 层事故 —— 玩家侧键级 `set('mingPan.<k>')`，NPC pre-save 整路径赋值）。
 *
 * ── 本模块的边界（三条硬约束）─────────────────────────────────────────────────────────
 *   1. **纯决策 + 纯函数 · 零 IO**：不连库、不查库、不写库；**连埋点都不做**（针文留在两壳：
 *      NPC 专属针文 `WRITEGUARD-命盘改写` 与 `data.name` 归因按令 §一 B4「原样保留」在
 *      `models/character.js`；玩家侧针文 `PLAYERGUARD-命盘把门` 留在 `services/userMingPanGuard.js`）。
 *   2. ★★**不得出现 `mingPan: { type: … }` 形态的定义**（N 批定音二：`nested → Embedded` 是最高红线）。
 *      本模块**不含任何 mongoose 拓扑**（连 `mongoose` 都不 require）。
 *   3. **不新增/不改任何持久字段**（`_needs*`、副本 `mingPan` 声明等全部不在本批）。
 *
 * ── 规则：R1 / R2′ / R2b′ / R3 / R3-failed（**判定阶梯唯一一处**）──────────────────────────
 *   | R1      | `mingPan` 为 falsy                       | 无命盘 ⇒ `null`（**不新建**·定音 6 不声明子 Schema） |
 *   | R2′     | 有 `mingPan` 但**无 `birthTime`**          | **忽略客户端派生键**（不打针·不重算·不删 `birthTime` 本身） |
 *   | R3      | 有 `birthTime` 且 `Number(year)` 是有限数  | **丢弃**客户端派生的 `bazi/mingGong/shenGong/daXian/qiYun`（含 `error`）⇒ **服务端现算** |
 *   | R2b′    | 有 `birthTime` 但 `year` **非有限数** / **非对象** | **忽略客户端派生键 + 打针**（不重算·**不 400**） |
 *   | R3-failed | 现算不出（`pan.bazi === null`）          | 照写**失败形态**（`bazi:null` + 其余全空 + `daXian:[]`）·**绝不回退客户端值**（判例㉒） |
 *
 * ── ★旧名 R2/R2b **已废除**（D9 / 令 §一 勘误 E2·防下一个读者按旧名改回漏洞）──────────────
 *   改前的 **R2/R2b** 语义是「无合法 `birthTime` ⇒ **原样透传**」⇒ **客户端可主动触发**：
 *     把 `mingPan.birthTime` 送成 `null` / `{}` / `{year:null}` / 字符串 ⇒ 把门**放弃清洗**
 *     ⇒ 同一次提交里的伪造 `bazi`/`daXian`/`daXianConfig` **原样落库**（P3 `BY-1` 实测写口 #1/#2/#6）。
 *   现行语义是 **R2′/R2b′**（"忽略客户端派生键"）。★**本仓现行代码与注释一律写 `R2′/R2b′`**；
 *   见到 `R2/R2b`（无撇）的地方，指的是**已废除**的旧语义，**不得**照它改回去。
 *
 * ── ★与 NPC 侧的**唯一**保留分叉：`realm` 的取法（**实证·不可统一**）────────────────────────
 *   玩家壳 `UserCharacter.cultivation` 是**对象** `{realm}`（收口后），取法 = `readRealm()`
 *   （= `normalizeCultivation(v).realm`，兼容存量**字符串**形）；
 *   NPC 壳 `Character.cultivation` 是**对象**，`models/character.js` 原取法 = `data.cultivation?.realm`
 *   （**纯属性取**，不做字符串兼容）。
 *   ★P1 ④.① 曾判断"两取法同值 ⇒ 由 `normalizeCultivation` 吸收"——**本批实测证伪**：
 *     `readRealm('金丹') === '金丹'`（⇒ `getStepYearsByRealm` = **200**）
 *     而 `'金丹'.realm === undefined`（⇒ **100**）。
 *     而 `ensureV2Structure(data)` 的入参 `data` 是**路由原始请求体**（cast 之前）⇒ NPC 侧
 *     `cultivation` 完全可能是字符串 ⇒ 统一取法 = **改行为**（违红线 1）。
 *   ⇒ 本模块**不自己取 realm**，由两壳各自取好后经 `opts.realm` 传入（**载体分形**·与落法同理）。
 *
 * ── 返回值契约（`decideMingPanDerivation`）─────────────────────────────────────────────
 *   `{ action, mingPan, realm, stepYears }` —— 与改前两壳各自的返回**逐字同形、逐键同序**：
 *     · `action ∈ 'R1-absent' | 'R2-ignore-derived' | 'R2b-ignore-derived' | 'R3-recompute' | 'R3-failed'`
 *     · `mingPan` = `null`（R1）｜剔净客户端派生键的浅拷贝（R2′/R2b′）｜现算/失败形态（R3*）
 *     · ★`R3*` 的 `mingPan` **键序逐字不变**（N §6.2③）：成功态
 *       `[birthTime, …引擎输出键序, daXianConfig]`；失败态
 *       `[birthTime, error, bazi, mingGong, shenGong, daXian, qiYun, daXianConfig]`
 *
 * @see services/userMingPanGuard.js （玩家壳·委托方 + 落法调用方 + 针文）
 * @see models/character.js          （NPC 壳·委托方 + 针文）
 */

'use strict';

/**
 * 受管键（= 服务端权威面）：把门**丢弃并重写**这 7 个键；`error` 另列在删除面
 * （成功态**不含** `error`·失败态显式 `error: pan.error`；`schemas/bazi.js` 未声明该路径 ⇒
 *  mongoose strict 会剥掉，但删除动作保证内存对象也干净——与 `models/character.js` 同形）。
 *
 * ★本清单**唯一一处定义**（判例㉑）——`services/userMingPanGuard` 改为**再导出**本常量。
 */
const MANAGED_MINGPAN_KEYS = ['birthTime', 'bazi', 'mingGong', 'shenGong', 'daXian', 'qiYun', 'daXianConfig'];
const STRIPPED_MINGPAN_KEYS = ['error'];

/**
 * ★**受管派生键**（= "由 `birthTime` 派生"的那一半受管面·不含 `birthTime` 本身）。
 *
 * R2′/R2b′ 的「忽略客户端派生键」就是忽略这 7 个键；它们**只许由服务端产生**
 * （R3 现算 / R3-failed 失败形态）。
 *
 * ★本清单**唯一一处定义**（判例㉑）：NPC 侧 `models/character.js` 与玩家侧
 *   `services/userMingPanGuard` 都**引用本文件这一份**（前者函数内惰性 require·后者再导出）
 *   ⇒ 两侧对称**结构性地**同形，不会漂移成两份清单。
 *   ★**不得**在本模块内新增 `mingPan: { type: … }` 形态的定义（N 定音二红线）。
 */
const IGNORED_DERIVED_KEYS = ['bazi', 'mingGong', 'shenGong', 'daXian', 'qiYun', 'daXianConfig', 'error'];

/**
 * ★★**「该路径不写」哨兵**（= R2′/R2b′ 在**整块写口**上的落地面·TD-CALIBER C-1·2026-09-13）。
 *
 * ── 为什么不能再用"剔除客户端派生键的浅拷贝"当 R2′/R2b′ 的返回值（C-1 病灶）──────────────
 *   NPC 侧 `ensureV2Structure` 把 `sanitizeMingPanAuthority` 的返回值**整块**写进新文档
 *   （`mingPan: cleanedMingPan`）。而 R2′/R2b′ 的输入形态就是"**没有合法 `birthTime` 的
 *   `mingPan`**"⇒ 剔净后的浅拷贝**同样没有 `birthTime`**。于是落库时：`mingPan` 是**声明式
 *   Embedded 子文档** ⇒ mongoose 对"缺 `birthTime` 的 `{}`"做 cast 会**补齐全部默认值**
 *   ⇒ 库内既有权威值被**整块覆盖**成 `{birthTime:{year:1,…}, bazi:{四柱全空串}, daXian:[], …}`。
 *   ★`year=1` **正是"框架珠爆量"的触发值**（判例㉓）。
 *
 * ── 本常量的语义（**不是**新的忽略面·是**同一条忽略面的正确落地面**）─────────────────────
 *   返回本哨兵 ⇒ 调用方**在落库指令那一份里删掉 `mingPan` 这个键**（不是写 `undefined`、
 *   不是写 `null`、更不是写剔净壳）⇒ `findByIdAndUpdate(v2Data)` 的 `$set` 里**没有 `mingPan`
 *   路径** ⇒ **库内既有值一字不动**。★`undefined` 与 `null` 都不行：mongoose 会把它们当作
 *   "要 unset 该路径"（写 `null` 更会被 cast 成默认壳）——本哨兵存在的唯一理由就是把这两者区分开。
 *
 * ★**唯一一处定义**（判例㉑）：两壳都**引用本文件这一个 Symbol**（NPC 惰性 require / 玩家侧再导出）
 *   ⇒ 不可能漂移成两个哨兵。
 */
const MINGPAN_WRITE_SKIPPED = Symbol('mingPan.write-skipped（R2′/R2b′ 该路径不写）');

/**
 * `mingPan.birthTime` 是否**合法**（= 可据此现算）：对象 · 且 `year` 是有限数。
 *
 * ★与 R2b′/R3 的判据**逐字同源**（`Number(rawYear)` 有限 ⇒ 合法；`Number(null) === 0` 是有限数
 *   ⇒ **必须显式判 `null`**，只靠 `Number.isFinite` 会漏判）。
 * @param {Object|null|undefined} pan - 命盘（含 `birthTime`）
 * @returns {Boolean}
 */
function isBirthTimeValid(pan) {
  const bt = pan ? pan.birthTime : null;
  if (!bt || typeof bt !== 'object') return false;      // 缺失 / null / 非对象（字符串·数字…）
  const y = bt.year;
  if (y === null || y === undefined) return false;
  return Number.isFinite(Number(y));
}

/** 剔除受管派生键的浅拷贝（`birthTime` 与其它非受管键原样保留·**键序保持**） */
function panWithoutDerivedKeys(pan) {
  const out = {};
  if (!pan || typeof pan !== 'object') return out;
  Object.keys(pan).forEach((k) => { if (!IGNORED_DERIVED_KEYS.includes(k)) out[k] = pan[k]; });
  return out;
}

/**
 * ★★**唯一决策**：R1 / R2′ / R2b′ / R3 / R3-failed —— **只回决策·不落库·不打针**。
 *
 * @param {Object} carrier - 载体：`{ cultivation, gender, mingPan, name }` 形状的普通对象 / 子文档 / mongoose 文档
 *   · 玩家壳传 `ucLike`（`UserCharacter` 文档或存档副本对象）
 *   · NPC 壳传 `data`（`ensureV2Structure` 的入参）
 * @param {Object} opts
 *   · `opts.shell`  `'player' | 'npc'` —— ★★**当前既不参与判定、也不参与输出**：
 *       实测 `'player'` / `'npc'` / **省略** 三者输出**逐字相同**；全树对 `opts.shell` 的消费命中 = **0**
 *       ⇒ 它是一个**预留位**（留给 L-4b 的"按壳分形判定"——两壳 400/200 政策差异）。
 *       ★**销账条件**：若 L-4b 仍无消费者 ⇒ 按判例 **①-1**（死参数）**删除**，不得长期挂着。
 *       ★（原文写"仅用于文档归因与自检"——**该行为不存在**（本模块零 IO）；已按 P3 反查 issue 2 更正。）
 *   · `opts.realm`  ★**由载体自己取好传入**（见文件头「唯一保留分叉」）：
 *       玩家 = `readRealm(cultivation)`；NPC = `cultivation?.realm`。
 *       ★**不得**在本模块内统一取法（字符串 `cultivation` 下两者不同值 ⇒ 会改 `stepYears`）。
 * @returns {{action:String, mingPan:Object|null, realm:*, stepYears:Number|null}}
 */
function decideMingPanDerivation(carrier, opts = {}) {
  const realm = opts.realm;
  const clientPan = carrier ? carrier.mingPan : null;

  // ── R1：无命盘 ⇒ 无（**不新建**·定音 6：不声明 `UserSave` 子 Schema 的 `mingPan`）────────────
  if (!clientPan) {
    return { action: 'R1-absent', mingPan: null, realm, stepYears: null };
  }

  const birthTime = clientPan.birthTime;

  // ── R2′：有命盘但**无 `birthTime`** ⇒ 忽略客户端派生键（**不打针**·只对 birthTime 本身透传）─────
  //   ★旧名 R2（"原样透传"）**已废除**（客户端可主动触发·见文件头 D9/E2）。
  //   ★不删除 `birthTime` 本身、不改其它键、不新增"抹掉"语义（令 §三 P2-7.2）。
  if (!birthTime) {
    return {
      action: 'R2-ignore-derived',
      mingPan: panWithoutDerivedKeys(clientPan),
      realm,
      stepYears: null
    };
  }

  const rawYear = birthTime.year;
  const yearNum = Number(rawYear);

  // ── R2b′：`birthTime` 在但 `year` 非有限数 / `birthTime` 非对象 ⇒ 忽略派生键（★针文在各壳）──────
  //   ★必须显式判 `null`：`Number(null) === 0` 是有限数，只靠 `Number.isFinite` 会漏判。
  //   ★同理 `'x'`/`123` 这类非对象 `birthTime`：`birthTime.year` 恒 `undefined` ⇒ 落本条
  //     （不重算·**不 400**；此类输入仍由路由层 `checkBirthYear` 负责 400）。
  if (rawYear === null || rawYear === undefined || !Number.isFinite(yearNum)) {
    return {
      action: 'R2b-ignore-derived',
      mingPan: panWithoutDerivedKeys(clientPan),
      realm,
      stepYears: null
    };
  }

  // ── R3：birthTime 健全 ⇒ **丢弃客户端派生值·服务端现算**（★`year=1` 也走这条·绝不 400）──────
  //   ★红线 1（玩家侧）：**绝不得调 `checkBirthYear`**——真库 10 份档的 `birthTime.year` 全是 1
  //     （`< MIN_VALID_BIRTH_YEAR = 1e6`）⇒ 一用就会让玩家每次「同步到当前存档」当场 400 断链。
  //     ⇒ 本模块对 `year = 1` 取 **R3 形态**（有限数 ⇒ 服务端现算），**永不产生新的 400**。
  //   ★模型层不置顶 require 服务层（照 `models/character.js` 先例）⇒ 函数内惰性 require。
  const baziEngine = require('../../services/baziEngine');
  const sy = baziEngine.getStepYearsByRealm(realm);   // ★归一化同源（唯一一处 = baziEngine.getStepYearsByRealm）
  const derived = baziEngine.deriveMingPan(birthTime, carrier.gender, sy, realm);

  if (derived.bazi === null) {
    // ★失败时必须照写失败形态（`bazi:null` + 其余全空 + `daXian:[]`）——**绝不回退客户端值**：
    //   回退 = 把"算不出来"说成"客户端那份是真的" = **说谎报**（判例㉒）。
    return {
      action: 'R3-failed',
      mingPan: {
        birthTime,
        error: derived.error,
        bazi: null,
        mingGong: null,
        shenGong: null,
        daXian: [],
        qiYun: null,
        daXianConfig: { stepYears: sy }
      },
      realm,
      stepYears: sy
    };
  }

  return {
    action: 'R3-recompute',
    mingPan: {
      // ★落库用 `derived.birthTime`（引擎的**归一化**结果）——库内形态与引擎输出同构
      birthTime: derived.birthTime ?? birthTime,
      ...derived,
      daXianConfig: { stepYears: sy }
    },
    realm,
    stepYears: sy
  };
}

/**
 * ★★**落法**（**唯一一处**·按载体分形）——把已定好的 `cleaned` 写进载体。
 *
 * ── 为什么必须分形（P5-2 实测·判例⑯ 的又一次兑现·★**不得强行统一**）────────────────────
 *   `delete target[k]` 只在**纯对象**（Mixed 存档副本 / `findOneAndUpdate` 的 update 对象）上安全
 *   ——那是 P0 B3-② 实测过的那一组形态（"键级原地写"确实落库）。
 *   但在 **mongoose 文档**的嵌套路径上，`delete doc.mingPan[k]` 之后即使再逐键赋值、
 *   即使 `markModified('mingPan')`，`$__delta` 也**收不到新值** ⇒ 落库**仍是客户端伪造值**
 *   （实测：`delete+assign+markModified` ⇒ DB `假假/999`；`assign` 或 `set('mingPan.k')` ⇒ DB `庚子/100`）。
 *   ⇒ mongoose 文档一律走 `set('mingPan.<k>')`（**仍是键级**·**不是**整路径赋值）；
 *     受管 7 键在 `cleaned` 里**恒齐**（成功态/失败态都齐）⇒ 逐键 set 即全量覆写。
 *
 * ★**玩家侧"禁止整路径赋值"红线仍成立**（`uc.mingPan = cleaned` 会被 mongoose **静默丢弃**
 *   ⇒ 变成最坏的空转："日志说把门了、库里没变"·判例⑯）。
 * ★**NPC 壳不走本函数**：NPC 的落法是 `models/character.js` 的 **pre-save 第三链整路径赋值**
 *   （`this.mingPan = {…}`·Embedded 子文档 + pre-save 内部）与 `ensureV2Structure` 的整块
 *   `mingPan: cleanedMingPan` —— 与玩家侧**相反**，本批**不动**（令 §一 B6 / 红线 3）。
 *
 * @param {Object} carrier - 载体（mongoose 文档 / 纯对象）；其 `mingPan` 必须已是 truthy
 * @param {Object} cleaned - 已定好的受管 7 键命盘（R3 成功/失败形态）
 * @returns {void}
 */
function applyMingPanDerivation(carrier, cleaned) {
  const target = carrier.mingPan;
  const isMongooseDoc = typeof carrier.set === 'function' && typeof carrier.markModified === 'function';

  if (isMongooseDoc) {
    MANAGED_MINGPAN_KEYS.forEach((k) => {
      try { carrier.set(`mingPan.${k}`, cleaned[k]); } catch (_) { /* 非声明路径 ⇒ strict 自会剥 */ }
    });
    // 成功态**不含** `error` ⇒ 显式置空（失败态遗留的 `error` 不得留在库里）
    STRIPPED_MINGPAN_KEYS.forEach((k) => {
      try { carrier.set(`mingPan.${k}`, undefined); } catch (_) { /* 忽略 */ }
    });
  } else {
    MANAGED_MINGPAN_KEYS.concat(STRIPPED_MINGPAN_KEYS).forEach((k) => {
      try { delete target[k]; } catch (_) { /* 非配置路径/不可删 ⇒ 忽略 */ }
    });
    Object.keys(cleaned).forEach((k) => { target[k] = cleaned[k]; });
  }

  // ★mongoose 文档需要显式标记（`mingPan` 是嵌套路径 ⇒ 深键赋值未必被追踪）；
  //   Mixed 路径由载体自己 `markModified('data')`。
  try {
    if (typeof carrier.markModified === 'function') carrier.markModified('mingPan');
  } catch (_) { /* 非 mongoose 对象 ⇒ 无需标记 */ }
}

module.exports = {
  isBirthTimeValid,
  decideMingPanDerivation,
  applyMingPanDerivation,
  IGNORED_DERIVED_KEYS,
  MANAGED_MINGPAN_KEYS,
  STRIPPED_MINGPAN_KEYS,
  MINGPAN_WRITE_SKIPPED
};
