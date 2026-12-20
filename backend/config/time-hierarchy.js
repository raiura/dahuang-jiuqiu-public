/**
 * 皇极经世书时间层级常量配置（ARC-01）
 *
 * 换算关系：
 *   1 元 = 12 会 = 129600 年
 *   1 会 = 30 运 = 10800 年
 *   1 运 = 12 世 = 360 年
 *   1 世 = 30 年
 *   1 年 = 12 月
 *   1 月 = 30 日
 *   1 日 = 12 辰
 *
 * 层级命名：
 *   origin → 元
 *   epoch  → 会
 *   cycle  → 运
 *   era    → 世
 *   year   → 年
 *   month  → 月
 *   day    → 日
 *   hour   → 辰
 */

const TIME_HIERARCHY = {
  // 高阶层级换算
  ERA_PER_CYCLE: 12,
  CYCLE_PER_EPOCH: 30,
  EPOCH_PER_ORIGIN: 12,

  // 低阶层级换算（与 CalendarConfig 默认值对齐）
  MONTH_PER_YEAR: 12,
  DAY_PER_MONTH: 30,
  HOUR_PER_DAY: 12,

  // 每层对应多少年（用于统一时间距离计算）
  YEARS_PER_ERA: 30,
  YEARS_PER_CYCLE: 360,
  YEARS_PER_EPOCH: 10800,
  YEARS_PER_ORIGIN: 129600,

  // ★权威声明（D-8 义①·2026-09-30 负责人已批）：★**本表是本仓「英文枚举名 → 中文单字」的唯一权威**。
  //   ★同族另一条根 = 下方 `LAYER_ORDER`（层序 8 元·英文枚举名的唯一来源）；两名**并列**，不可互代。
  //   ★声明处见 `docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1`（体例同 66-02 §3.1）。
  //   ★TD-20261001-D8SWEEP（歧义指针定案）：原写 `66-04 §3.1`。★**该档 `§3.1` = "worldState 结构化 Schema 草案"（`:80`）**，
  //     而"层名权威来源"是 **`§3.2.1`（`:187`）** ⇒ 本句"声明处"这一半原为**错指**；
  //     "**体例同 `66-02 §3.1`（`02-场景数据治理.md:85 字段权威来源表`）**"这一半**本就正确·一字未动**。
  //     ⇒ 两个 `§3.1` **指的是两层的不同东西**（前者=声明处、后者=体例先例），不是同一处歧义。
  //   ★本文件不 `require` 任何东西（零依赖叶子）；外部一律 `require` 本文件，**禁各写一份**。
  // 层级名称映射（中文）
  LAYER_NAMES: {
    origin: '元',
    epoch: '会',
    cycle: '运',
    era: '世',
    year: '年',
    month: '月',
    day: '日',
    hour: '辰'
  },

  // ★权威声明（D-8 义①）：本表是**层序的根·唯一权威**（大到小 8 元）；★与上方 `LAYER_NAMES` 并列，
  //   二者共同构成"层叫什名"的**两条并列根** —— 下方三张派生表全部由这两条 reduce 而成。
  //   层号 → 英文枚举名：此处**不写号**（号只出现在派生的 `LAYER_TYPE_BY_NUM`）。
  // 层级字段顺序（从大到小）
  LAYER_ORDER: ['origin', 'epoch', 'cycle', 'era', 'year', 'month', 'day', 'hour'],

  // 低层字段到上一层级的映射
  PARENT_LAYER: {
    hour: 'day',
    day: 'month',
    month: 'year',
    year: 'era',
    era: 'cycle',
    cycle: 'epoch',
    epoch: 'origin'
  }
};

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ★★TD-DEADBUCKET-3（2026-09-13 · D-3「链表与 span 表单一来源」·判例㉑ 单入口）
//
//   下面四张表**由同一来源派生**（`DRILL_PARENT_LAYER` 父层→首段层 ＋ `LAYER_ORDER` 层序
//   ＋ 上方换算常量）：
//     ① 钻取链   `DRILL_CHAIN_BY_LAYER`（珠层 → 可逐层下钻的层序列）
//     ② 宿主层集 `HOST_LAYER_TYPES`（＝链的键·能当"宿主/父层"的框架层）
//     ③ 宿主跨度 `HOST_SPAN_YEARS`（层 → 年数·与 ② 同源 ⇒ **集合与跨度不可能再对不上**）
//     ④ 各层段数 `LAYER_SEG_COUNT`（`era` 12 / `year` 30 / `month` 12 / `day` 30）
//
//   ── 病（改前形状）────────────────────────────────────────────────────────────────────────
//   这四张表在改前**各自手抄**：`routes/qianlong.js` 改前手抄的链表＋段数表（原 :921-929·该表已删）与宿主跨度表（原 :440·该表已删·今 routes/qianlong.js:510 起存照注释）、
//   `services/qianlongService.js` 又一份跨度三元式（原 :364·今 `buildDrillDownPath` JSDoc 区 :364-373/函数 :388）⇒ 链表说「`month` 珠可 `depth=day`」
//   而跨度表对 `month` 给 **0** ⇒ 校验放行(200) 而服务层早退(**空路径**)
//   ＝ **静默失败**（判例㉒：不许 200 空路径）。⇒ 本表一旦派生，`month` 不在链上 ⇒ **400 响亮**。
//
//   ── 为什么 `origin` 曾是宿主层之外（2026-09-13 定音 D2 更正·本栏原文曾是**倒果为因**）──────
//   ★旧注写「真库 0 颗元珠 ⇒ 排除 origin」——那是**拿"生成器不产元珠"的结果当理由**（元＝129600 年，
//     当前最年长角色 49700 年＝0.38 元 ⇒ 必为 0 颗，与设计无关）。一旦有角色跨过 12.96 万年，
//     元珠将**无处可落**（宿主集合与钻取父层集合必须同生同灭·设计如此）。
//   ⇒ 定音 D2：**同期零成本预留** `origin: 'epoch'`（元珠展开为会·当前仍 0 实例），
//     使 ②③ 由 ① 派生时自动纳入元级（判例㉑ 单入口派生·不另写白名单）。
//   ★会级（epoch）：真库**应当有**（设计口径 `{cycle, epoch, era, year}`），
//     2026-09-13 定音 D1 由生成器补齐（`generateFrameworkBeads` 的 epoch 循环）。
//     在此之前**会珠长期为 0**，故本表虽已含 `epoch`，下钻链顶层一度无实例可用。
// ══════════════════════════════════════════════════════════════════════════════════════════════

/** 钻取父层 → 该珠展开的**首段层**（`origin`/`cycle`/`epoch` 都从 `era` 起：**跟随既有约定·不发明新链形**） */
const DRILL_PARENT_LAYER = { origin: 'era', cycle: 'era', epoch: 'era', era: 'year', year: 'month' };
/** 钻取链的末层（`day`·`hour` 层无展开支路） */
const DRILL_LAST_LAYER = 'day';

/** 层 → 年跨度（**唯一一份**·由上方换算常量派生；`origin` 的 129600 只作显示/推算，不作宿主——见上注） */
const LAYER_SPAN_YEARS = {
  origin: TIME_HIERARCHY.YEARS_PER_ORIGIN,
  epoch: TIME_HIERARCHY.YEARS_PER_EPOCH,
  cycle: TIME_HIERARCHY.YEARS_PER_CYCLE,
  era: TIME_HIERARCHY.YEARS_PER_ERA,
  year: 1,
  month: 1 / TIME_HIERARCHY.MONTH_PER_YEAR,
  day: 1 / (TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH),
  hour: 1 / (TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH * TIME_HIERARCHY.HOUR_PER_DAY)
};

/** 层 → 子段数（`era` 12 世 / `year` 30 年 / `month` 12 月 / `day` 30 日） */
const LAYER_SEG_COUNT = {
  origin: TIME_HIERARCHY.EPOCH_PER_ORIGIN,
  epoch: TIME_HIERARCHY.CYCLE_PER_EPOCH,
  cycle: TIME_HIERARCHY.ERA_PER_CYCLE,
  era: TIME_HIERARCHY.YEARS_PER_ERA,
  year: TIME_HIERARCHY.MONTH_PER_YEAR,
  month: TIME_HIERARCHY.DAY_PER_MONTH,
  day: TIME_HIERARCHY.HOUR_PER_DAY
};
/**
 * 层 → **作为 `anchorPath` 锚点段时的合法序数上界**（= 该层在**父层**内的份数）。
 * ★★**与 `LAYER_SEG_COUNT` 不是同一张表**（易错点·改前手抄表写的正是本表的值）：
 *   `era` 有 **30** 个子段（30 年）——但在一颗 `cycle` 珠的 `anchorPath` 里只有 **12** 个合法序号
 *   （1 运 = 12 世）。⇒ 由 `PARENT_LAYER` ＋ `LAYER_SEG_COUNT` **派生**，不另抄一份数字。
 */
const DRILL_SEG_COUNT = ['era', 'year', 'month', 'day'].reduce((acc, lt) => {
  acc[lt] = LAYER_SEG_COUNT[TIME_HIERARCHY.PARENT_LAYER[lt]];
  return acc;
}, {});

/** 能当**宿主 / 钻取父层**的层（＝链表键·`origin` 不在内：真库 0 颗元珠·前端同判） */
const HOST_LAYER_TYPES = Object.keys(DRILL_PARENT_LAYER);
/** 层 → 宿主跨度（与 `HOST_LAYER_TYPES` 同源派生 ⇒ 二者不可能不一致） */
const HOST_SPAN_YEARS = HOST_LAYER_TYPES.reduce((acc, lt) => { acc[lt] = LAYER_SPAN_YEARS[lt]; return acc; }, {});

/** 某层的下钻链（`[]` = 该层不支持钻取 ⇒ 调用方须 fail-loud 而**不是**返回空路径） */
function drillChain(layerType) {
  const first = DRILL_PARENT_LAYER[layerType];
  if (!first) return [];
  const order = TIME_HIERARCHY.LAYER_ORDER;
  return order.slice(order.indexOf(first), order.indexOf(DRILL_LAST_LAYER) + 1);
}
/** 珠层 → 可下钻链（**唯一一份**：路由校验与前端 `drill.js` 的第一层都读它） */
const DRILL_CHAIN_BY_LAYER = HOST_LAYER_TYPES.reduce((acc, lt) => { acc[lt] = drillChain(lt); return acc; }, {});

/** 宿主跨度（非宿主层 ⇒ 0·前端 `QEAxis.hostSpanYears` 同判） */
function hostSpanYears(layerType) { return HOST_SPAN_YEARS[layerType] || 0; }
/** 某珠层钻取的第一层（非钻取层 ⇒ `null`·前端 `drill.js` 同判） */
function firstDrillDepth(layerType) { return DRILL_PARENT_LAYER[layerType] || null; }

/**
 * ★★TD-20260916-QIANLONG-TIMEFIX：**层号 ↔ 层级名 ↔ 中文标签** 的**唯一派生处**
 *   （判例㉑：不许各处手写 `layer === 3 ? '月' : layer >= 4 ? '年' : ''` 这类映射 ——
 *    旧式把**世/运/会/元**一律标成「年」＝误标，本批的 S2③ 病灶）。
 *   · `LAYER_TYPE_BY_NUM`：由 `LAYER_ORDER` **派生**（层号 1..8 = hour..origin 的逆序）；
 *     `0 = 'moment'（刻）`不在元会运世层级内（★同判者 = 本仓`chronicle-v2.js` 的 `chronicleV2Schema.statics.LAYER_TYPE_BY_NUM`，
 *     自 D-8 起**它就是本表本身**·不再是抄写），单独标注。
 *   · `LAYER_LABEL_BY_NUM`：中文单字（辰/日/月/年/世/运/会/元）——由 `TIME_HIERARCHY.LAYER_NAMES` 派生。
 *   · `LAYER_NUM_BY_TYPE`：反向（名 → 号），供按层名查号处使用。
 *   ★★D-8 义①（2026-09-30 负责人已批）——**派生·非权威**：
 *     ① 上列三表 + `LAYER_MAX_NUM` **全部由两条根 reduce 而成**，**不是手抄**，**外部不可写**；
 *     ② 消费方**一律 `require` 本文件的导出值**，**禁在别处再写一份号↔名映射**
 *        （D-8 前该映射在本仓另有 5 份逐字/同义的抄写：`models/chronicle-v2.js:1346`（已接本表）·
 *         `services/chronicleQueryEngineV2.js:43`（已接本表）·
 *         `services/condensationChainService.js:19`（已接 `LAYER_LABEL_BY_NUM`）·
 *         `services/promptAssembler.js:46`（★零消费死表·**已按 2026-10-01「清理 D8 的尾巴」授权删除**·
 *         同批见 TD-20261001-D8SWEEP；删它零行为变化，理由与零消费取证见该回执 §一-①）·
 *         `services/qianlongService.js:1608-1609`（5 键投影·已由两条根派生））；
 *     ③ 权威声明处 = `docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1`（体例照 66-02 §3.1「字段权威来源表」）；
 *     ④ 本文件的 `0 = 'moment'/'刻'` 兜底是**中文根表只 8 键**（`origin..hour`）所致的**唯一必要例外**，不是第二张权威。
 */
const LAYER_MAX_NUM = TIME_HIERARCHY.LAYER_ORDER.length;   // 8
const LAYER_TYPE_BY_NUM = TIME_HIERARCHY.LAYER_ORDER.reduce((acc, t, i) => {
  acc[LAYER_MAX_NUM - i] = t;
  return acc;
}, { 0: 'moment' });
const LAYER_NUM_BY_TYPE = Object.keys(LAYER_TYPE_BY_NUM).reduce((acc, n) => {
  acc[LAYER_TYPE_BY_NUM[n]] = Number(n);
  return acc;
}, {});
const LAYER_LABEL_BY_NUM = Object.keys(LAYER_TYPE_BY_NUM).reduce((acc, n) => {
  acc[n] = TIME_HIERARCHY.LAYER_NAMES[LAYER_TYPE_BY_NUM[n]] || (n === '0' ? '刻' : '');
  return acc;
}, {});

/**
 * 将 8 维游戏/出生时间换算为总年数（浮点）
 * 用于年龄计算、时间距离压缩等
 *
 * ★★D4-0 术语契约（雷 2026-09-13 定音）——**珠子算的是游戏的时间线，不是现实时间**：
 *   `hour` 的语义是「**辰**」（一日 **12** 辰·**零基辰位 0..11**），不是"小时"。
 *   ⇒ 权威除数 = `MONTH_PER_YEAR × DAY_PER_MONTH × HOUR_PER_DAY = 12 × 30 × 12 = **4320**`。
 *   ⇒ 一切差异/偏移一律用**游戏历单位**表述（辰／日／月／年／世／运／会／元）。
 *
 * ★★D4-1（TD-DEADBUCKET-4 · 必判分支选 **(b) 哨兵归零** · 判例㉑ 两侧对称）：
 *   `hour: -1` 是哨兵「**映**」（`generateFrameworkBeads` 给归一形态框架珠写的"无时刻"标记），
 *   **不是一个辰位**（辰位是 0..11）。在游戏历里让"映"参与排序（轴里含 `-1/4320` 年 = **1 辰**）
 *   语义不成立 ⇒ 本函数把 `hour < 0` **规整为 0**（唯一入口处·前后端**同口径同式**）。
 *   ★**同步改动**：`public/js/qianlong-editor/axis.js` 的 `toTotalYears` **同式同口径**
 *     （两侧必须同时改；只改一侧 ⇒ 前后端轴位差 1 辰 ⇒ 归属/警示两套判据）。
 *   ⇒ 连带位移：`hour:-1` 的珠/框架轴位**上移 1 辰**（前后端**同等**上移 ⇒ 相对关系不变）。
 *
 * @param {Object} time - { origin, epoch, cycle, era, year, month, day, hour }
 * @returns {Number} 总年数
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
  // ★`hour`（辰）= 零基辰位 0..11；哨兵「映」(-1) 归 0（见函数头 D4-1 注）。
  //   不做 `max(1)`：0 是合法辰位（子时），`max(1)` 会把它抬到 1（错）。
  // Y-12：先验合法十二辰，非法 12/字符串/小数不再原样混入数值轴；缺/null 的数值投影按日初0计（只用于
  // 连续轴差值，不把它当“该时刻是子时”的事实；展示/判定请看原 gameTime.hour）。
  const hour = time.hour === -1
    ? 0
    : (Number.isInteger(time.hour) && time.hour >= 0 && time.hour <= 11 ? time.hour : 0);

  return (
    (origin - 1) * TIME_HIERARCHY.YEARS_PER_ORIGIN +
    (epoch - 1) * TIME_HIERARCHY.YEARS_PER_EPOCH +
    (cycle - 1) * TIME_HIERARCHY.YEARS_PER_CYCLE +
    (era - 1) * TIME_HIERARCHY.YEARS_PER_ERA +
    (year - 1) +
    (month - 1) / TIME_HIERARCHY.MONTH_PER_YEAR +
    (day - 1) / (TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH) +
    hour / (TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH * TIME_HIERARCHY.HOUR_PER_DAY)
  );
}

/**
 * 计算两个 8 维时间之间的年数差
 * @param {Object} laterTime - 较晚的时间
 * @param {Object} earlierTime - 较早的时间
 * @returns {Number} 年数差（可为负数）
 */
function diffInYears(laterTime, earlierTime) {
  return toTotalYears(laterTime) - toTotalYears(earlierTime);
}

/** 一年 = 多少「游戏内天」（12 月 × 30 日·权威常量派生·**不写 12×30**） */
const DAYS_PER_YEAR = TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH;

/**
 * 8 维时间 → **游戏内天数轴**（BATCH F-2·**唯一来源**）
 *
 * ── 为什么需要它（雷 2026-09-17 定音）──────────────────────────────────────────
 *   「巩固度我们**按游戏时间内算**，**现实时间我们不要混入游戏内**。容易造成历法的混乱。」
 *   ⇒ 一切"距今多久"的衰减/距离计算，其轴必须是**游戏内天数**，而不是 `Date.now()` 的现实毫秒。
 *
 * ── 口径（自 `recallByTimeWindow.toDayAxis` 上收·判例㉑ 不新造第二套）───────────
 *   ① 「日」= `toTotalYears(...) × DAYS_PER_YEAR`；
 *   ② ★**辰不参与「日距」**（先把 `hour` 归零再换算）——辰级差异在"日距"粒度上不可表达；
 *   ③ 入参必须是**全名键**（`origin/epoch/cycle/era/year/month/day/hour`）——简写键会被 `toTotalYears`
 *      当缺省 ⇒ 得**假值**；
 *   ④ 取整（`Math.round`）回到**整数日域**：分桶判据（`dist === 0/1/2`）依赖整数，且 `toTotalYears`
 *      的 `(day-1)/360` 往返会产生 1e-16 级尾差。
 *
 * @param {Object} spacetime - 四维/八维坐标（缺高维 ⇒ `toTotalYears` 按 1 计，贡献 0）
 * @returns {Number} 总日数（无 `spacetime`/无 `year` ⇒ 0，交由调用方判"今日"）
 */
function toGameDayAxis(spacetime) {
  if (!spacetime || spacetime.year == null) return 0;
  const { hour, hourName, sceneId, ...coords } = spacetime; // eslint-disable-line no-unused-vars
  return Math.round(toTotalYears({ ...coords, hour: 0 }) * DAYS_PER_YEAR);
}

/**
 * 游戏内天差：`from` 距 `nowDays` 多少**游戏内天**（BATCH F-2）
 *
 * ★只用游戏时间轴——**不接受也不回退现实时间**（雷定音：现实时间不混入游戏内历法）。
 *
 * @param {Object} fromSpacetime - 起始时刻的 8 维坐标
 * @param {Number} nowDays - 此刻的游戏内天数轴（由 `toGameDayAxis` 得）
 * @returns {Number|null} 天差（可为负 ⇒ 未来珠）；`nowDays` 非法 ⇒ null（调用方须留痕/不衰减）
 */
function gameDaysAgo(fromSpacetime, nowDays) {
  if (!Number.isFinite(nowDays)) return null;
  if (!fromSpacetime || fromSpacetime.year == null) return null;
  return nowDays - toGameDayAxis(fromSpacetime);
}

/**
 * 将总年数还原为 8 维时间对象
 * 注意：仅用于从纯年数差反推阶段描述，不保证与历法完全一致
 *
 * @param {Number} totalYears - 总年数
 * @returns {Object} { origin, epoch, cycle, era, year, month, day, hour }
 */
function fromTotalYears(totalYears) {
  let remaining = totalYears;

  const origin = Math.floor(remaining / TIME_HIERARCHY.YEARS_PER_ORIGIN) + 1;
  remaining %= TIME_HIERARCHY.YEARS_PER_ORIGIN;

  const epoch = Math.floor(remaining / TIME_HIERARCHY.YEARS_PER_EPOCH) + 1;
  remaining %= TIME_HIERARCHY.YEARS_PER_EPOCH;

  const cycle = Math.floor(remaining / TIME_HIERARCHY.YEARS_PER_CYCLE) + 1;
  remaining %= TIME_HIERARCHY.YEARS_PER_CYCLE;

  const era = Math.floor(remaining / TIME_HIERARCHY.YEARS_PER_ERA) + 1;
  remaining %= TIME_HIERARCHY.YEARS_PER_ERA;

  const year = Math.floor(remaining) + 1;
  remaining -= (year - 1);

  const month = Math.floor(remaining * TIME_HIERARCHY.MONTH_PER_YEAR) + 1;
  remaining -= (month - 1) / TIME_HIERARCHY.MONTH_PER_YEAR;

  const day = Math.floor(remaining * TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH) + 1;
  remaining -= (day - 1) / (TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH);

  const hour = Math.floor(remaining * TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH * TIME_HIERARCHY.HOUR_PER_DAY);

  return { origin, epoch, cycle, era, year, month, day, hour };
}

/**
 * ★★形态判别（E-1 · TD-20260929-CALGUARD）：该 `spacetime` 是不是**层锚占位**（分解坐标惯例）？
 *
 * ── 语义（与原式**逐字等价**）──────────────────────────────────────────────────────────────
 *   实现即 `sp?.hour === -1`。`hour === -1` 是本仓**唯一的形态判别哨兵**：
 *     · `hour === -1` ⇒ **层锚占位**（`hourName: '映'`）——框架珠惯例，`spacetime` 是
 *       `fromTotalYears(...)` 产出的**父层内分解坐标**（见 D4-1 注 · `:185-191`）；
 *     · `hour >= 0`   ⇒ **实时刻**（0..11 辰位）——事件珠惯例，`spacetime` 是**平铺绝对年+具体月日**。
 *   ★真库验证（WATCH-20260929-CALENDAR §四 E-1）：`spacetime.hour = -1` 的 **87127** 颗与
 *     `source='qianlong_framework'` 的 **87127** 颗**完全重合**；且 `hour=-1 ∧ hourName≠'映' = 0`、
 *     `hour=-1 ∧ ageTag 空 = 0` ⇒ **哨兵→框架珠 是一一映射**（判别力 100%）。
 *
 * ── 为什么必须具名（本仓病史）──────────────────────────────────────────────────────────────
 *   同一个判别式曾在 **3 处各写一遍**（`promptAssembler` / `recallByTimeWindow` / `memoryGalleryFormatter`）
 *   ⇒ 任一处写错（漏 `?`、写成 `<= -1`、漏判 `ageTag`）都无人发现，且三处可以**悄悄漂开**。
 *
 * ── ★调用纪律（不具名会做坏的两件事）──────────────────────────────────────────────────────
 *   ① **`ageTag` 那半不许被本谓词吃掉**：`promptAssembler._formatBeadSummary` 的原判据是
 *      `bead.ageTag && bead.spacetime?.hour === -1` —— 本谓词**只替换后半**（`hour === -1`）。
 *      事件珠（`yaobian`）**也带 `ageTag`**，只认哨兵那一半就会把「平铺绝对年+具体月日」的事件珠
 *      误当框架珠（`:171-173` 的 2026-09-08 雷预警正是此病）。
 *   ② **`isFrameworkAnchor` 优先分支不许被替换**：`memoryGalleryFormatter.isFrameworkBead` 的
 *      `if (typeof bead.isFrameworkAnchor === 'boolean') return bead.isFrameworkAnchor;`
 *      是「**召回链透出优先**」语义（兼容"未经召回的直调/存量形状"）⇒ 本谓词只能做它的**兜底**那半。
 *
 * @param {Object|undefined|null} sp - `bead.spacetime`（或任何 `{hour}` 形状）
 * @returns {Boolean} `true` = 层锚占位（框架珠惯例）；`false` = 实时刻 / 缺 `spacetime` / 缺 `hour`
 */
function isLayerAnchorSpacetime(sp) {
  return sp?.hour === -1;
}

module.exports = {
  TIME_HIERARCHY,
  toTotalYears,
  diffInYears,
  fromTotalYears,
  // ★TD-20260929-CALGUARD（E-1）：层锚占位形态判别——**唯一入口**（原 3 处各写一遍）
  isLayerAnchorSpacetime,
  // ★TD-20260916-QIANLONG-TIMEFIX：层号/层级名/中文标签的**唯一派生表**（S2③ 用）
  LAYER_TYPE_BY_NUM,
  LAYER_NUM_BY_TYPE,
  LAYER_LABEL_BY_NUM,
  // ★TD-DEADBUCKET-3（D-3）：钻取链 / 宿主层集 / 宿主跨度 / 段数——**同源派生·唯一一处**
  DRILL_PARENT_LAYER,
  DRILL_LAST_LAYER,
  LAYER_SPAN_YEARS,
  LAYER_SEG_COUNT,
  DRILL_SEG_COUNT,
  HOST_LAYER_TYPES,
  HOST_SPAN_YEARS,
  DRILL_CHAIN_BY_LAYER,
  hostSpanYears,
  firstDrillDepth,
  // ★BATCH F-2：游戏内天数轴（衰减/日距的**唯一**轴·现实时间不混入）
  DAYS_PER_YEAR,
  toGameDayAxis,
  gameDaysAgo
};
