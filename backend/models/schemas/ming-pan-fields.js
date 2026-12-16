// ═══════════════════════════════════════════
// 命盘 nested 字段定义工厂（N-4b · TD-20260918-BATCHN）
//   两处共引：`schemas/bazi.js` 的 `MingPanSchema`（NPC 壳经 `Character.mingPan`）
//   与 `UserCharacter.mingPan` 的 **nested** 子键。
//
//   ★为什么是**定义工厂**而不是 sub-schema（N-v2 定音一 · 形态②）：
//     UC 侧 `mingPan` 是 **nested**（`schema.path('mingPan')` **未定义**）
//     ⇒ 整块 `{ type: XxxSchema }` 会引入 nested → Embedded 拓扑变更 = 本批最高红线
//     （令 §6.2：深键赋值不再被 `isModified` 观测 ⇒ 命盘把门 fail-open）。
//   ★每次调用返回**新的字面量对象**（两个调用点各一份；mongoose 会就地改写定义对象）。
//
//   ★★`default` **一字不改**（逐字照本文件三个工厂 `birthTimeFields()`/`qiYunFields()`/`daXianConfigFields()` 的返回值）：
//     `origin/epoch/cycle/era/year/month/day = 1`、`hour = 0`、`direction = '顺行'`、
//     `startAge = 0`、`solarTerm = ''`、`daysToNextTerm = 0`、`stepYears = 100`。
//     ★不得"顺手"补/去任何 default：UC 真库存在 `stepYears: null`（**穿透 default** 的既有事实）
//       ——那是数据事实，不是形状定义，本批不动数据。
//   ★`min: 1`（元会运世四键）保留。
// ═══════════════════════════════════════════

/**
 * `mingPan.birthTime` 字段定义（工厂·新对象）。
 * @returns {Object}
 */
function birthTimeFields() {
  return {
    origin: { type: Number, default: 1, min: 1 },  // 元/L8 · ARC-01 新增
    epoch:  { type: Number, default: 1, min: 1 },  // 会/L7 · ARC-01 新增
    cycle:  { type: Number, default: 1, min: 1 },  // 运/L6 · ARC-01 新增
    era:    { type: Number, default: 1, min: 1 },  // 世/L5 · ARC-01 新增
    year:   { type: Number, default: 1 },
    month:  { type: Number, default: 1 },
    day:    { type: Number, default: 1 },
    hour:   { type: Number, default: 0 }
  };
}

/**
 * `mingPan.qiYun` 字段定义（工厂·新对象）。
 * @returns {Object}
 */
function qiYunFields() {
  return {
    direction: { type: String, default: '顺行' },
    startAge: { type: Number, default: 0 },
    solarTerm: { type: String, default: '' },
    daysToNextTerm: { type: Number, default: 0 }
  };
}

/**
 * `mingPan.daXianConfig` 字段定义（工厂·新对象）。
 * @returns {Object}
 */
function daXianConfigFields() {
  return {
    stepYears: { type: Number, default: 100 }
  };
}

module.exports = {
  birthTimeFields,
  qiYunFields,
  daXianConfigFields
};
