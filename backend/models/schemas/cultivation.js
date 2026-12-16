const mongoose = require('mongoose');

// ═══════════════════════════════════════════
// 修为子 Schema + 归一函数（M-1 · TD-20260918-BATCHM）
//   判例㉑「一个概念一个出口」：两壳（`Character` NPC 壳 / `UserCharacter` 玩家壳）
//   的 `cultivation` 声明**同源本文件**，归一函数与 sub-schema 同放一处。
//   先例 = 同目录 `celestial.js` 的 `StarSchema`（`character.js` 与 `userCharacter.js` 双引）。
//   本文件是**零依赖叶子**（只 require mongoose）⇒ 从 models/services/routes 引用均无环。
// ═══════════════════════════════════════════

/**
 * NPC 侧封闭境界枚举（**原 `Character` 基座 `cultivation` 内联**·M-1 移出基座）。
 *
 * ★为什么不留在基座里：`CultivationSchema.realm` 是**玩家壳**的自由文本
 *   （仓库根 `user-character.html` 的 `<datalist id="cultivationRealmOptions">` + `formCultivation` 用 `list` 绑定，
 *   玩家可填自定义流派名如「剑修」）⇒ 基座带 enum 会把玩家自由输入判为非法值。
 *   ⇒ 封闭枚举**只在 NPC 写口校验**（`routes/characters.js` 命盘端点的 `NPC_REALM_ENUM.includes`·fail-loud 拒绝，不做静默钳制）。
 *   ★本常量是**唯一一处**枚举定义（判例㉑）——新增/修改境界只改这里。
 */
const NPC_REALM_ENUM = ['凡人', '练气', '筑基', '金丹', '元婴', '化神', '反虚', '真仙', '金仙'];

/**
 * 修为形状（两壳同源）。
 *
 * ── ★**延迟构造**（P2 施工实测修正·必须保留）──────────────────────────────────
 *   本模块同时承载「**纯归一函数**」与「mongoose sub-schema」。纯消费方
 *   （`utils/normalizeCharacterData.js` 经 `services/celestialEngine` → `dialogueService`）
 *   会在若干套件的 `jest.mock('mongoose', () => ({ connection: … }))` 环境里被 require
 *   ——那类 mock **没有 `Schema`** ⇒ 若在模块顶层 `new mongoose.Schema(...)`，
 *   这些套件当场 `TypeError: mongoose.Schema is not a constructor`
 *   （真实测：`tests/qmz-008-dialogue-time-freeze.test.js` · `tests/dialogueService-tokenBudget.test.js`）。
 *   ⇒ 构造**延迟到首次取用**（唯一取用方 = `Character`/`UserCharacter` 两个模型 + 锚测试，
 *     它们都跑在真 mongoose 下）；实例仍**只构造一次**（缓存）⇒ M-a 的"同一实例"锚不受影响。
 *
 * ── 三个**硬约束**（P0 定音 D-1 / 判例㉒，改动即破锚）──────────────────────────
 *  ① `realm` **保留 `default: '凡人'`**：`Character.pre('save')` 自动排盘钩判 `this.cultivation?.realm`
 *     **是否存在**——去掉默认值会让"`new Character({})` 恒有 realm='凡人'"这一既有行为消失。
 *  ② `realm` **不带 `enum`**：玩家壳 realm 是自由文本（见 `NPC_REALM_ENUM` 上方）。
 *  ③ `stage`/`stageProgress` **不给 `default`**：字符串形归一后必须是 `null` 而**不是** `1`/`0`
 *     —— 否则"玩家没填阶段"会被 cast 成"玩家在初期" = 判例㉒「把没有说成有」（M-b 判别锚）。
 *  ④ `stage`/`stageProgress` 的 `min`/`max` **保留 NPC 侧既有约束**（原 `Character` 基座 `cultivation` 内联）：
 *     「对象胜」= 以 NPC 现役形状为准 ⇒ 只把与玩家壳**冲突**的约束（enum）移出，其余一字不动。
 *  ⑤ **不设 `trim`**（trim 属**静默文本变化**·P0 定音 存疑 9）；保留 `maxlength: 100`。
 *     ★★**依据勘误（2026-09-20 · BATCH P 倒查）**：原文称"原 UC 侧 `UserCharacter.cultivationMethod`
 *       即有 `maxlength: 100`"——**该依据两条都不成立**：实测 `cultivationMethod` 是
 *       **`maxlength: 200`（且 `trim: true`）**；真正 `maxlength: 100` 的是**另一个字段 `spiritRoot`**。
 *     ⇒ ★★**BATCH O 勘察闭环（2026-09-21·git 考古实证）**：`maxlength: 100` 系 **BATCH M（e4f49dc4
 *       2026-09-18）收口时新引入**——batchM **之前**玩家壳 `character.js` 的 `cultivation.realm` 是
 *       **enum 封闭枚举（9 值）·无 maxlength**（enum 本身按 M-1 移到 NPC 写口）；三处候选先例
 *       （UC cultivationMethod=200+trim / spiritRoot / NPC schema 侧）**全部不成立** ⇒
 *       **来源 = M 施工者参照写惯例（同日 celestial.js currentPosition maxlength:100 同款）**，
 *       无定音依据。**处置（登记 O 闭环·雷 2026-09-21「继续施工」批内）：数值保留**——
 *       100 字符对 9 枚举值（≤2 字）与玩家自创境界名均绰绰有余·存量零触碰风险·且自由文本
 *       防溢出有真实价值；「该不该是 100」涉校验行为变更仍候雷，**本批只补溯源不改数值**。
 *       ★拓展锚：若雷日后改 maxlength，此处+routes/characters.js NPC 写口（enum.includes）
 *       +用户侧 user-character.html formCultivation 三面同查。
 */
let _cultivationSchema = null;

function cultivationSchema() {
  if (!_cultivationSchema) {
    _cultivationSchema = new mongoose.Schema({
      realm: { type: String, default: '凡人', maxlength: 100 },
      stage: { type: Number, min: 0 },
      stageProgress: { type: Number, min: 0, max: 100 }
    }, { _id: false });
  }
  return _cultivationSchema;
}

/**
 * 修为归一（**全仓唯一一处**·判例㉑）：两壳异形 ⇒ 兼容读。
 *
 * ── 行为（P0 定音逐字）────────────────────────────────────────────────────
 *   字符串            ⇒ `{ realm: <原字>, stage: null, stageProgress: null }`
 *                       ★**不得**回落 sub-schema 默认值 `1`/`0`（判例㉒·M-b 判别锚）
 *   对象              ⇒ 取 `realm`/`stage`/`stageProgress` 三键，**缺键补 `null`**
 *   `null`/`undefined`/`''` ⇒ `{ realm: null, stage: null, stageProgress: null }`（**不抛**）
 *   其它（number/boolean 等异形） ⇒ 同"未设"三 `null`（不抛·`readRealm` 旧行为对 number 也是 null）
 *
 * ── ★**不得 `trim`**（P0 定音 存疑 9）──────────────────────────────────────
 *   必须与 `services/userMingPanGuard.js` 原 `readRealm` 现状**逐字一致**
 *   （原实现 `typeof === 'string' ? 原样返回 : cultivation.realm`）——
 *   加 `trim` 会把 `'  练气  '` 静默改成 `'练气'`（玩家填的字被改写且无交代）。
 *
 * @param {String|Object|null|undefined} value - `cultivation` 任意形态（mongoose 子文档 / lean / 存档副本 / 字符串）
 * @returns {{realm:String|null, stage:Number|null, stageProgress:Number|null}}
 */
function normalizeCultivation(value) {
  if (value === null || value === undefined || value === '') {
    return { realm: null, stage: null, stageProgress: null };
  }
  if (typeof value === 'string') {
    return { realm: value, stage: null, stageProgress: null };
  }
  if (typeof value !== 'object') {
    return { realm: null, stage: null, stageProgress: null };
  }
  const pick = (v) => (v === undefined || v === null ? null : v);
  return {
    realm: pick(value.realm),
    stage: pick(value.stage),
    stageProgress: pick(value.stageProgress)
  };
}

module.exports = {
  // ★取值即构造（**首次**取用时建·只建一次）——见上方"延迟构造"注释
  get CultivationSchema() { return cultivationSchema(); },
  cultivationSchema,
  normalizeCultivation,
  NPC_REALM_ENUM
};
