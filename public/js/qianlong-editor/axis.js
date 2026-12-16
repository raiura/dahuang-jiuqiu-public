/**
 * qianlong-editor/axis.js — ★★时间轴**唯一入口**（TD-DEADBUCKET-3 · D-1 · 判例㉑ 单入口）
 *
 * ── 为什么有这份文件（病根：**同一语义多份实现**·「族缺陷的『份数』比『层数』难数」）───────────
 *   改前"把八维 spacetime 压成一条连续年轴"这件事在前端有**三份独立实现**：
 *     · `tree-renderer.js:10  totalOf`   —— **年轴**（只算 origin/epoch/cycle/era/year）
 *     · `bead-editor.js:124   totalOf`   —— 同一份年轴的**第二份抄写**
 *     · `timeline.js:14-19     contYears` —— **分数轴**，但把 `hour:-1` 当 0（第三份·第三口径）
 *   而"层 → 跨度"表在前端有**四份**（`tree-renderer.js:73/:99/:148` 三处内联三元式 ＋ `bead-editor.js:126`）。
 *   ⇒ 后端轴（`backend/config/time-hierarchy.js:75-97 toTotalYears`·含月/日/辰小数）修好后，
 *     前端年轴**从没跟着改** ⇒ P3 全库穷举证伪：**前端年轴新越界 5,896 段**
 *     （536 颗非归一形态珠 × 末年 11 段：5,720 段挂「下一世」、**176 段落「未定位」**）
 *     ＋ C-2 漏报窗口 `∪后端 \ ∪前端 = 16.0164 年`（含 16 个整数坐标·与那 176 段逐字重合）。
 *
 * ── 本文件的口径（**后端是权威·前端迁就它**·施工令 D-1）────────────────────────────────────
 *   `toTotalYears` 与 `backend/config/time-hierarchy.js:75-97` **逐字同口径**：
 *     `(origin-1)*129600 + (epoch-1)*10800 + (cycle-1)*360 + (era-1)*30 + (year-1)
 *      + (month-1)/12 + (day-1)/360 + hour/4320`
 *   前七项各取 `Math.max(1, x || 1)`；★**`hour`（辰）项不做 `max(1)`** —— 辰位是**零基 0..11**，
 *   `max(1)` 会把"子时(0)"抬成 1（错）。
 *   ★**口径单位（D4-0 术语契约·雷定音「珠子算的是游戏的时间线」）**：`hour` 是「**辰**」
 *     （一日 12 辰·零基辰位 0..11），除数 = `12×30×12 = **4320**`。
 *     ★凡差异/偏移一律用**游戏历单位**表述（辰／日／月／年／世／运／会／元），**不得用现实时间单位**。
 *   ★★**D4-1 哨兵归零（雷定音选 (b)·判例㉑ 两侧对称）**：`hour: -1` 是哨兵「映」（归一形态框架珠的
 *     "无时刻"标记·`generateFrameworkBeads` 所写），**不是一个辰位** ⇒ 本函数把 `hour < 0` 规整为 `0`，
 *     与后端 `backend/config/time-hierarchy.js` 的 `toTotalYears` **同式同口径**（**两侧同时改**）。
 *     ★只改一侧 ⇒ 前后端轴位差 **1 辰** ⇒ 归属与警示两套判据（判例㉑ 禁止）。
 *     连带位移：`hour:-1` 的珠/框架轴位**上移 1 辰**（前后端**同等**上移 ⇒ 相对位置不变）。
 *   ★**后端 `toTotalYears` 本体的唯一改动 = D4-1 的 `hour < 0 ⇒ 0`（哨兵归零·两侧对称）**：
 *     其余算式与常量**一字未动**（判据由 jest 逐字比对钉住）。
 *
 * ── 与后端同源的两张表（D-3）──────────────────────────────────────────────────────────────
 *   `DRILL_CHAIN_BY_LAYER`（钻取链）与 `HOST_SPAN_YEARS`（宿主跨度）在**后端**由
 *   `config/time-hierarchy.js` 的 `DRILL_PARENT_LAYER` ＋ `LAYER_ORDER` 派生（单一来源）；
 *   本文件是**前端侧的同一张表**（浏览器静态文件不能 require 后端 ⇒ 两侧各一份**派生源**，
 *   但**同侧不再有第二份**：`tree-renderer`/`bead-editor`/`timeline`/`drill` 全读这里）。
 *   派生结果：`HOST_LAYER_TYPES = Object.keys(DRILL_PARENT_LAYER) = ['origin','cycle','epoch','era','year']`
 *   ★D2（2026-09-13 定音·DESIGN-20260913-QIANLONG-HIERARCHY）：`origin` **已纳入宿主层**（元珠展开为会）——
 *     旧注写「`origin` 不在内」是**倒果为因**（拿"生成器不产元珠"的结果当理由）；元＝129600 年，
 *     当前最年长角色仅 0.38 元 ⇒ 元珠**现在必为 0 颗**，但宿主位**预先留好**（有角色跨过 12.96 万年即用得上）。
 *   ⇒ `month` 层**不在链上、跨度 0** ⇒ 前端不再给出 `depth=day` 的第一层（后端 400 同理）。
 */
(function () {
  'use strict';

  // ── 换算常量（与 `backend/config/time-hierarchy.js` 的 TIME_HIERARCHY 逐字同值）──────────────
  const YEARS_PER_ORIGIN = 129600;      // 1 元 = 12 会 = 129600 年
  const YEARS_PER_EPOCH = 10800;        // 1 会 = 30 运 = 10800 年
  const YEARS_PER_CYCLE = 360;          // 1 运 = 12 世 = 360 年
  const YEARS_PER_ERA = 30;             // 1 世 = 30 年
  const MONTH_PER_YEAR = 12;
  const DAY_PER_MONTH = 30;
  const HOUR_PER_DAY = 12;
  const LAYER_ORDER = ['origin', 'epoch', 'cycle', 'era', 'year', 'month', 'day', 'hour'];

  /**
   * 八维 → 总年数（浮点）。★与后端 `toTotalYears` **逐字同口径**。
   * 与后端函数的唯一差异：后端 `TIME_HIERARCHY.X` 常量在此写作字面量（同一批数值·无第二套换算）。
   * ★除数 `MONTH_PER_YEAR × DAY_PER_MONTH × HOUR_PER_DAY = 12 × 30 × 12 = 4320`（`hour` = **辰**）。
   * ★`hour < 0`（哨兵「映」）归 0 ⇒ 与 `hour:0` 同轴位（见文件头 D4-1 注·**必须与后端同改**）。
   */
  function toTotalYears(time) {
    if (!time) return 0;

    const origin = Math.max(1, time.origin || 1);
    const epoch = Math.max(1, time.epoch || 1);
    const cycle = Math.max(1, time.cycle || 1);
    const era = Math.max(1, time.era || 1);
    const year = Math.max(1, time.year || 1);
    const month = Math.max(1, time.month || 1);
    const day = Math.max(1, time.day || 1);
    // ★`hour`（辰）= 零基辰位 0..11；哨兵「映」(-1) 归 0（与后端逐字同式·D4-1 选 (b)）。
    const hour = Math.max(0, time.hour || 0);

    return (
      (origin - 1) * YEARS_PER_ORIGIN +
      (epoch - 1) * YEARS_PER_EPOCH +
      (cycle - 1) * YEARS_PER_CYCLE +
      (era - 1) * YEARS_PER_ERA +
      (year - 1) +
      (month - 1) / MONTH_PER_YEAR +
      (day - 1) / (MONTH_PER_YEAR * DAY_PER_MONTH) +
      hour / (MONTH_PER_YEAR * DAY_PER_MONTH * HOUR_PER_DAY)
    );
  }

  /**
   * "有没有坐标"的**形态判据**——与后端 `routes/qianlong.js:448 axisOfYears` 同判。
   * ★为什么不能"不判形态直接取位"：`toTotalYears(null)` 与 `toTotalYears({})` **都返回 0**，
   *   而 0 是**大荒历元年这个合法轴位** ⇒ 不先判形态，"缺坐标的珠"会伪装成"覆盖 `[0, span)` 的宿主"。
   *   ⇒ 无坐标 / 空对象 ⇒ `null`（= 前端"没有宿主"枝的输入形态·与后端 `NaN` 同义）。
   */
  function hasSpacetime(sp) { return !!sp && typeof sp === 'object' && Object.keys(sp).length > 0; }

  /** 坐标取位（宿主判定/打点**唯一入口**）：无坐标 ⇒ `null`，否则分数轴值 */
  function totalOf(sp) { return hasSpacetime(sp) ? toTotalYears(sp) : null; }

  // ── 层表（D-3 同源派生·**唯一一份**）──────────────────────────────────────────────────────
  /** 钻取父层 → 首段层（`cycle`/`epoch` 都从 `era` 起·真库无运级链跳过设计；与后端同名常量同值） */
  const DRILL_PARENT_LAYER = { origin: 'era', cycle: 'era', epoch: 'era', era: 'year', year: 'month' };
  const DRILL_LAST_LAYER = 'day';

  /** 层 → 年跨度（显示/推算用·含不参与宿主判定的 `origin`/`month`/`day`/`hour`） */
  const LAYER_SPAN_YEARS = {
    origin: YEARS_PER_ORIGIN,
    epoch: YEARS_PER_EPOCH,
    cycle: YEARS_PER_CYCLE,
    era: YEARS_PER_ERA,
    year: 1,
    month: 1 / MONTH_PER_YEAR,
    day: 1 / (MONTH_PER_YEAR * DAY_PER_MONTH),
    hour: 1 / (MONTH_PER_YEAR * DAY_PER_MONTH * HOUR_PER_DAY)
  };
  /** 层 → 子段数（`timeline` 画刻度用） */
  const LAYER_SEG_COUNT = { origin: 12, epoch: 30, cycle: 12, era: 30, year: 12, month: 30, day: 12 };
  const PARENT_LAYER = { hour: 'day', day: 'month', month: 'year', year: 'era', era: 'cycle', cycle: 'epoch', epoch: 'origin' };
  /** 层 → 作为 `anchorPath` 锚点段时的合法序数上界（＝在父层内的份数·★与子段数**不是**同一张表） */
  const DRILL_SEG_COUNT = ['era', 'year', 'month', 'day'].reduce((acc, lt) => {
    acc[lt] = LAYER_SEG_COUNT[PARENT_LAYER[lt]];
    return acc;
  }, {});
  /** 能当**宿主**的层（＝链表键·含 `origin`（2026-09-13 D2 预留）⇒ 与后端 `HOST_LAYER_TYPES` 同判） */
  const HOST_LAYER_TYPES = Object.keys(DRILL_PARENT_LAYER);
  /** 层 → 宿主跨度（同源派生 ⇒ 与 `HOST_LAYER_TYPES` 不可能不一致） */
  const HOST_SPAN_YEARS = HOST_LAYER_TYPES.reduce((acc, lt) => { acc[lt] = LAYER_SPAN_YEARS[lt]; return acc; }, {});
  /** 珠层 → 可下钻链（`month` 不在键内 ⇒ 不支持钻取·与后端 `DRILL_CHAIN_BY_LAYER` 同源同值） */
  const DRILL_CHAIN_BY_LAYER = HOST_LAYER_TYPES.reduce((acc, lt) => {
    const first = DRILL_PARENT_LAYER[lt];
    acc[lt] = LAYER_ORDER.slice(LAYER_ORDER.indexOf(first), LAYER_ORDER.indexOf(DRILL_LAST_LAYER) + 1);
    return acc;
  }, {});

  /** 宿主跨度（非宿主层 ⇒ 0 —— 该珠**不能当宿主**） */
  function hostSpanYears(layerType) { return HOST_SPAN_YEARS[layerType] || 0; }
  /** 显示跨度（未知层兜底 1·`timeline` 画色带用） */
  function spanYears(layerType) { return LAYER_SPAN_YEARS[layerType] || 1; }
  function subCount(layerType) { return LAYER_SEG_COUNT[layerType] || 12; }
  function subName(layerType) {
    return { origin: '会', epoch: '运', cycle: '世', era: '年', year: '月', month: '日', day: '辰' }[layerType] || '';
  }
  /** 该珠层钻取的第一层（非钻取层 ⇒ `null` ⇒ 调用方须**响亮**·后端同层 400） */
  function firstDrillDepth(layerType) { return DRILL_PARENT_LAYER[layerType] || null; }
  /** 该层段的合法序数上界（后端 `DRILL_SEG_COUNT` 同源同值：era 12 / year 30 / month 12 / day 30） */
  function drillSegCount(layerType) { return DRILL_SEG_COUNT[layerType]; }

  window.QEAxis = {
    YEARS_PER_ORIGIN, YEARS_PER_EPOCH, YEARS_PER_CYCLE, YEARS_PER_ERA,
    MONTH_PER_YEAR, DAY_PER_MONTH, HOUR_PER_DAY, LAYER_ORDER,
    toTotalYears, hasSpacetime, totalOf,
    DRILL_PARENT_LAYER, DRILL_LAST_LAYER, LAYER_SPAN_YEARS, LAYER_SEG_COUNT, DRILL_SEG_COUNT,
    HOST_LAYER_TYPES, HOST_SPAN_YEARS, DRILL_CHAIN_BY_LAYER,
    hostSpanYears, spanYears, subCount, subName, firstDrillDepth, drillSegCount
  };
})();
