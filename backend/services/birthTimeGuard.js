/**
 * birthTimeGuard — 出生年写入口守卫（TD-BEADGUARD · P2 小地道 2026-09-10）
 *
 * 缘起（施工令 §〇 审计结论）：**同一条口径被写在两三处，玩家侧却从未补**——
 *   - NPC 侧：`routes/characters.js`（POST `checkBirthYear` 拦截·原 :210-213·今 :215-217）/（PUT 拦截·原 :567-570·今 :620）各写了一遍 `<100万 → 400`（TD-QIANLONG-EMB-6）；
 *   - 玩家侧：`routes/userCharacters.js` / `routes/characterCard.js` **全文零 birthTime 校验**；
 *   - 且 `baziEngine.js` 曾有一对**写了却全仓零引用**的死常量 `MIN_VALID_BIRTH_YEAR`/`MAX_SANE_LEAD_YEARS`（原 :23-24·今：前者已 A4 接线生效·后者已删除·见 baziEngine.js:33 存照）（护栏被写下过·从未接线）。
 * ⇒ 玩家把生年填成 1 ⇒ 龄 1,269,999 年 ⇒ `qianlongService` 乘性展开 ⇒ **45,861 颗框架珠**。
 *
 * 本模块的职责（判例㉑「**不许按来源打补丁**」）：把该口径**收敛成唯一一处**——
 * NPC 侧两条路与玩家侧三条路（characterCard 存档级 / 全局模板 · userCharacters derive-bazi）
 * **一律调用本模块**，谁都不再自己写阈值、自己写文案。
 *
 * 唯一权威常量 = `baziEngine.MIN_VALID_BIRTH_YEAR`（A4「接线」形态：本幕让它从**死常量**变成
 * **真正生效**的那一个）。本模块自身**不重复任何魔数字面量**。
 *
 * ★本模块**只判 year 一项**，判据与既有 NPC 口径**逐字相同**（不擅自加严：`Number('abc')` 仍不作非法，
 *   与 `characters.js` 现成行为一致 ⇒ 见回执「残余风险」）。
 *
 * ★TD-PLAYERGUARD P2-7.6（2026-09-11 小地道）**新增第二个出口**：`checkBirthTimeCastError()`
 *   —— 把「`mingPan.birthTime*` 上的 mongoose `CastError`（转型失败）」翻译为 400（P3 `BY-4`）。
 *   两者**判据互不重叠**：`checkBirthYear` = **年下限**（绝对年 · 只在入口守）；
 *   `checkBirthTimeCastError` = **类型/转型**（只认 CastError · **不判下限**）⇒ 同一文件承载
 *   「`mingPan.birthTime` 写入口的两类 400」这一处口径（判例㉑）。
 *
 * ★已知耦合（令 §二 B3 · **登记不修**）：本口径是**绝对年**下限，依赖「本世界历法起点≈127 万」，
 *   而 `TimeEngine.getCalendar` 对同一 gameId 有**两条 calendarconfigs** 且 `findOne` 无排序
 *   （令 §五.1 双历法不确定）⇒ 若某日按轩辕历（`startTime.year=15`）运算，本守会误拒一切。
 *   ⇒ 引擎侧的**兜底**护栏**不用**本口径，改用**相对跨度**（`qianlongService.MAX_FRAMEWORK_AGE_YEARS`
 *     判 `profile.totalYears`）——二者**互补而非冗余**（一个早失败·一个不依赖历法）。
 */

const { MIN_VALID_BIRTH_YEAR } = require('./baziEngine');

/**
 * 唯一 400 文案（三条写路逐字同文 ⇒ T-4「同一处守」在行为面可见的证据）
 * 注：口径收敛后 PUT 侧不再带「如轩辕承 1266700·轩辕天帝 1257000」示例（原本 POST/PUT 两条文案还不一致）。
 */
const BIRTH_YEAR_GUARD_MESSAGE =
  'mingPan.birthTime.year 非法（<100万）：请填大荒历绝对年（百万级·勿用元年1/负数）';

/**
 * 校验 `mingPan.birthTime` 的出生年是否合法。
 *
 * ★TD-20261018-SCENEBORN：**文案参数化**（判据一字不动）。
 *   · 场景 `Scene.birthTime` 接入后是**第 8 路**（实测 `checkBirthYear(` 真调用 7 处：
 *     `characters.js:223/:328/:650/:1157` · `characterCard.js:262/:404` · `userCharacters.js:506`）。
 *   · 要参数化的只有**文案里的字段路径**（原文案写死 `mingPan.birthTime.year`，场景用会报错名）。
 *   · ★判据本体**不改**：只认 `.year`；`!birthTime ⇒ null`（= 未设 **合法**）——这正是
 *     「88 档不回填」不挨罚的依据（`birthTimeGuard.js:48`）。
 *
 * @param {Object|null|undefined} birthTime - 八维形状（缺省/空对象不算非法——由调用方决定是否必填）
 * @param {{label?: string, message?: string}} [options] `label` = 文案里的字段路径（默认 `mingPan.birthTime`）
 * @returns {String|null} 非法 → 400 文案；合法或未提供 → `null`
 */
function checkBirthYear(birthTime, options = {}) {
  if (!birthTime) return null;
  const year = birthTime.year;
  if (year === undefined || year === null || Number(year) < MIN_VALID_BIRTH_YEAR) {
    if (options && options.message) return options.message;
    if (options && options.label) {
      return `${options.label}.year 非法（<100万）：请填大荒历绝对年（百万级·勿用元年1/负数）`;
    }
    return BIRTH_YEAR_GUARD_MESSAGE;
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════════════
// ★TD-PLAYERGUARD P2-7.6（2026-09-11 小地道·P3 `BY-4`）：`mingPan.birthTime` 的**转型失败** → 400
// ═══════════════════════════════════════════════════════════════════════
//
// 【病灶】玩家写口送 `mingPan.birthTime = "x"` / `{year:'abc'}` ⇒ mongoose 在 `save()` 抛
//   `ValidationError: mingPan.birthTime: Cast to Object failed`（或 `…year: Cast to Number failed`）
//   ⇒ 路由 `catch` 兜成 **HTTP 500**。这是**客户端可控**的转型失败，报成服务端故障（且
//   `isStaleSaveResponse` 只认 404 ⇒ 玩家看不懂）。
//
// 【口径·唯一一处】判据**逐字**限定为「**路径在 `mingPan.birthTime` 上的 mongoose `CastError`**」：
//   · 只有 `CastError`（= 转型失败）才翻译；`ValidatorError` 等其它校验失败**不在此面**（登记·不扩张）；
//   · 路径必须是 `mingPan.birthTime` 或其子路径 ⇒ **其它字段**的 CastError 与一切非转型异常**维持 500**；
//   · ★**绝不含 `checkBirthYear`**：**不判年下限**（红线 1 —— 真库 10 份 `usersaves` 的
//     `birthTime.year` 全是 1，判下限会让「同步到当前存档」当场 400 断链）；
//   · `null` / 缺 `year` / `{}` / 缺 `birthTime` 都是**合法"未设"态**（属把门 R2′·**不是**转型失败·不 400）。
//
// 【为什么用"翻译异常"而不是"事前预测形状"】实测 mongoose 的转型规则与 `Number()` **不等价**
//   （`{year: []}`：`Number([]) === 0` 看似合法，实则 `Cast to Number failed`；`{year: ''}` 反而合法）
//   ⇒ 事前判形状必留裂缝；**从真异常里取路径**是判据的**唯一确定形态**（判例㉑「一处收口」）。
//
// 【接线】`routes/characterCard.js`（写口 #1 全局模板 / #2 存档副本·同一 catch）
//   · `routes/userCharacters.js`（写口 #3 建档 · 同一 catch）。

/** 转型失败的 400 文案（与 `BIRTH_YEAR_GUARD_MESSAGE` 同形：`<字段> 非法（<类型>）：<该怎么办>`） */
const BIRTH_TIME_SHAPE_GUARD_MESSAGE =
  'mingPan.birthTime 非法（类型/转型失败）：应为对象 { year, month, day, hour }，year 须为数字';

/**
 * 递归收集 mongoose 异常里的**叶子错误对象**（`ValidationError.errors` 在嵌套路径上可能仍是嵌套映射）。
 * @param {Object} error
 * @param {Number} [depth]
 * @returns {Object[]}
 */
function _collectLeafErrors(error, depth = 0) {
  const out = [];
  if (!error || depth > 4) return out;
  if (error.errors && typeof error.errors === 'object') {
    Object.keys(error.errors).forEach((k) => {
      out.push(..._collectLeafErrors(error.errors[k], depth + 1));
    });
  }
  out.push(error);
  return out;
}

/**
 * 把「`mingPan.birthTime*` 上的 mongoose `CastError`（转型失败）」翻译为 **400 文案**。
 *
 * @param {Error|Object} error - 路由 `catch` 捕获到的异常（真 mongoose 异常 / 其包装）
 * @returns {String|null} 需翻译为 400 时返回文案；否则 `null`（调用方继续按 500 处理）
 */
function checkBirthTimeCastError(error) {
  if (!error) return null;
  for (const e of _collectLeafErrors(error)) {
    if (!e || e.name !== 'CastError') continue;
    const p = typeof e.path === 'string' ? e.path : (e.properties && e.properties.path);
    if (typeof p === 'string' && (p === 'mingPan.birthTime' || p.indexOf('mingPan.birthTime.') === 0)) {
      return BIRTH_TIME_SHAPE_GUARD_MESSAGE;
    }
  }
  return null;
}

module.exports = {
  checkBirthYear,
  checkBirthTimeCastError,
  BIRTH_YEAR_GUARD_MESSAGE,
  BIRTH_TIME_SHAPE_GUARD_MESSAGE,
  MIN_VALID_BIRTH_YEAR
};
