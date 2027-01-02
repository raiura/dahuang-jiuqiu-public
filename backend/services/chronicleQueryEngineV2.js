const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
const models = require('../models');
const scenePath = require('../utils/scenePath');
const SaveStateService = require('./saveStateService');
// ★D-8 义①（2026-09-30 已批）：号 → 英文枚举名**不再自带一份**，一律接权威派生表
//   （权威声明 = docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1；根 = config/time-hierarchy.js LAYER_ORDER）
const { LAYER_TYPE_BY_NUM: LAYER_TYPE_BY_NUM_TABLE } = require('../config/time-hierarchy');

/**
 * ChronicleQueryEngine V2.0 - 皇极经世书六维上下文查询引擎
 *
 * 职责：查询 ChronicleV2 模型，提供六维上下文（immediate/recentDays/monthLog/yearLog/essence/experiences）
 * 原则：纯数据库查询，零 AI 参与，返回 lean 对象
 *
 * V2.0 核心设计：
 *   - queryContext: 六维上下文聚合查询（核心入口）
 *   - queryImmediate: L1 辰层级原始对话
 *   - queryRecentDays: L2 日层级摘要（带降级查询）
 *   - queryMonthLog: L3 月层级志
 *   - queryYearLog: L4 年层级表
 *   - queryEssence: 核心洞察（L5+）
 *   - queryExperiences: 高情感冲击经历
 */
class ChronicleQueryEngineV2 {

  static DEFAULT_CALENDAR = {
    timeUnits: {
      hour: { hoursPerDay: 12 },
      month: { daysPerMonth: 30, months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }
    }
  };

  // ★TD-20260930-D8TAIL（2026-09-30 · 义① 面的"名→号"收敛）：原 `static LAYER_MAP`（名→号·9 键）
  //   与权威派生表 `config/time-hierarchy.js` 的 `LAYER_NUM_BY_TYPE` **逐键同值**（9/9·我实取对拍）。
  //   全仓对它的引用 = **0**（唯一读者是遗档 `tests/test-chronicle-v2-unit.js:140-150` 的断言；
  //   该遗档**不在 jest 面**——`package.json` `testMatch=**/*.test.js` ⇒ 名字叫 `test-…-unit.js` 不匹配
  //   ——且它今天**本来就跑不起来**：`describe is not defined` ＋ 从工程根 `require('mongoose')` 不可解）
  //   ⇒ 按判例㉑ 单入口删除本副本，"名→号"在本仓**只剩权威一处**。
  //   ★同族：`models/chronicle-v2.js` 的 `statics.LAYER_TYPES`（**有真消费面** ⇒ 只"接权威"、未删）。

  // ★D-8 义①：本名（`LAYER_NAMES`）已撤 —— 值一字未变（D-8 前本表与 `LAYER_TYPE_BY_NUM` **9/9 逐键同值**），
  //   只是不再自带一份：定义改指文件头 require 的权威派生表（判例㉑ 单入口）。
  static LAYER_TYPE_BY_NUM = LAYER_TYPE_BY_NUM_TABLE;

  // ══════════════════════════════════════════════════════════════════════════════
  // ★TL-9 骨架走势行选取参数（乙案·雷 2026-09-28 定音「这种调试定然有一个平衡值」）
  //   ★调平衡值**只改这里**（一处集中·改完须同步 §3.1 表与探针读数）。
  //   ★怎么调·调了会怎样（雷两次交代"注释要写清"）：
  //
  //   TREND_SOURCE_LAYERS —— 走势**候选层域**·按"由宏观到当下"排列：
  //       origin(元·129600 年尺度) → epoch(会·10800) → cycle(运·360) → era(世·30) → year(年·1)。
  //     ★R1（雷 2026-09-28「year 层盲区，这些自然也是要纳入」）：**`year` 已纳入**——它虽与血脉行
  //       不同层域（血脉行只用 origin/epoch/cycle/era·见 `FLESH_LAYERS`），但走势行是"如今往哪走"，
  //       **年的走向也是走向**；纳入即消除 P1 登记的 **D10 盲区**（本档全层「进行中」共 5 条·原覆盖 4）。
  //       ★P3-S1 更正（2026-09-28）：本档 `year` 那条（第1270000年·**36 字**）flesh 为
  //         「只有极少数残卷知道：」＋`era` 全文（26 字）——两者是**包含**关系（`year.includes(era)=true`），
  //         但 **`year !== era`**。而"与血脉行去重"用的是 **`keptFull.includes(fm)`（等式判据·判例 ④-43）**，
  //         **不吃包含** ⇒ `era_year` 案真档**取满 2 条 = 62 字**（世 26 ＋ 年 36），不是"只进其一"。
  //         ⚠凡涉"同文/重复"的判断，必须分清「**等式去重**」与「**包含**」——前者是本实现的判据。
  //       注：扩层域后 `flQ` 的 `$in` 同步扩一位（**同一处查询·非新增查询**·A12 不变）。
  //
  //   TREND_FILTER —— 判据 = `ageTag` 含该串（与源流行 originTag/epochTag 同判据·判例㉑ 一处）。
  //       ★**不得**改用 `worldState.gameTime.origin/epoch/cycle/era` 交叉校验"进行中"——
  //         该四个层字段**恒为 1**（P1 D13 实测：档 5434 判定实际由 toTotalYears 折算 1269999.01）。
  //
  //   TREND_PICK —— ★R1 改**显式层表**（原为"首/尾·最高两层"的位置式；纳 year 后"尾"会飘成 year·把世挤掉）：
  //       一个键 = 一条可调方案，值 = **要取哪两层**（按书写序渲染·每层 ≤1 条）。
  //       —— 怎么调：改 `TREND_SELECT` 一个串；或在这里**加一行新案**（不加新代码）。
  //       —— 调了会怎样（各案真库档 5434 读数·P1 逐条实测；括号内=该层进行中血肉字数）：
  //         'origin_era'   ['origin','era']   ⇒ 元(81) + 世(26) = **107 字** ← **默认**
  //                        两端尺度：最高层"大势往哪走" × 最低层"眼下什么样"（两轴不同）·token 居中
  //         'origin_year'  ['origin','year']  ⇒ 元(81) + 年(36) = **117 字**
  //                        宏观 + 最细当下（★真档实测取满 2·year 与 era 非等文·见上「P3-S1 更正」）
  //         'era_year'     ['era','year']     ⇒ 世(26) + 年(36) = **62 字**（★真档实测**取满 2**·P3 §三）
  //                        当下断面（世+年）·最省

  //         'cycle_era'    ['cycle','era']   ⇒ 运(31) + 世(26) = **57 字**（最贴近当下·无宏观轴）
  //         'origin_epoch' ['origin','epoch'] ⇒ 元(81) + 会(130) = **211 字**
  //                        最宏观·最贵·但**没有"眼下"**（会↔运 Dice 0.302 有措辞相袭）
  //       ★`ends` 留作 **`origin_era` 的同义别名**（TL-9 原口径名·改前调过它的不必改）。
  //       ★**这是可调起点·不是结论**——雷「定然有一个平衡值」。
  //   TREND_MAX —— 上限（条）。各案 2 层×每层 ≤1 条 ⇒ 可达上限 = `min(TREND_MAX, 表长)` = 2。
  //       ★**单向旋钮**（P3 §一-4 实测）：**调大不承重**（=4 ⇒ 0 红·因表长恒 2 ⇒ 不可达）；
  //         **调小承重**（=1 ⇒ `W18` 单红·`era_year` 期望取满 2 条而实得 1）。
  //   TREND_TRUNC —— 每条截断（字）。★R2（雷原话「**现在写得少不代表以后写得少**」）：由 160 放宽到 **320**
  //       ⇒ **给将来的形式上界·不是当前需要**：真档今日最长仅 130 字（P1 实测：flQ 56 条 flesh max=130·
  //       四条进行中 81/130/31/26）⇒ 320 在今日真档**不可达**。
  //       ★既有口径并列（本批**不动**它们·候后续统一议）：**血脉行 120**（`flQ` 侧·真档真触发 1 次）
  //       / **详述行 160**（`eventFleshLines` 侧）——走势行是**唯一放宽**的一行。
  //   ★R3（P0 裁定）：本常量是走势行字数的**唯一旋钮**——digest 截断与渲染侧上限**同取它**
  //     （`promptAssembler` 侧懒加载本模块·见其注释）。**双保险必须等长**：不等长＝第二个政策。
  // ══════════════════════════════════════════════════════════════════════════════
  static TREND_SOURCE_LAYERS = ['origin', 'epoch', 'cycle', 'era', 'year'];
  static TREND_FILTER = '进行中';
  static TREND_PICK = {
    origin_era: ['origin', 'era'],
    origin_year: ['origin', 'year'],
    era_year: ['era', 'year'],
    origin_epoch: ['origin', 'epoch'],
    cycle_era: ['cycle', 'era'],       // 近端两层（运+世·无宏观轴）·TL-9 原 'nearest' 的显式形态
    cycle_year: ['cycle', 'year'],     // 近端 + 最细当下（运+年）
    ends: ['origin', 'era']            // ★别名（TL-9 原默认名 'ends' = 元+世）
  };
  static TREND_SELECT = 'origin_era';
  static TREND_MAX = 2;
  static TREND_TRUNC = 320;

  /**
   * 热层查询过滤条件 — 排除冷层珠子（TD-P6A 工序 P6A-3；P7 施工期语义修正）
   * 三态语义：hot=热层源珠 / cold=冷层归档源珠 / active=凝练产物珠（consolidationEngine 写入）
   * 「日常查询走热层」= 排除 cold 归档；active 凝练产物必须保留（日/月/年珠查询依赖）。
   * 旧珠子无 layerStatus 字段 → $ne:'cold' 天然兼容。
   * 注意：不强制所有查询加此过滤——仅在新查询需要时使用（现有查询已按 layer 过滤，不会命中冷层源珠）。
   */
  static _hotLayerFilter() {
    return { 'beadManifest.flesh.layerStatus': { $ne: 'cold' } };
  }

  /**
   * 计算回溯 N 个时辰后的时间边界
   * @param {Object} currentTime - { year, month, day, hour }
   * @param {Number} lookbackHours - 回溯时辰数
   * @param {Object} calendar - 历法配置（含 hoursPerDay, daysPerMonth, monthsPerYear）
   * @returns {Object} { year, month, day, hour } 边界时间
   */
  static _calculateTimeBoundary(currentTime, lookbackHours, calendar = null) {
    const cal = calendar || this.DEFAULT_CALENDAR;
    const hoursPerDay = cal?.timeUnits?.hour?.hoursPerDay || 12;
    const daysPerMonth = cal?.timeUnits?.month?.daysPerMonth || 30;
    const monthsPerYear = cal?.timeUnits?.month?.months?.length || 12;

    let { year, month, day, hour } = { ...currentTime };
    let remaining = lookbackHours;

    while (remaining > 0) {
      if (hour > 0) {
        hour--;
      } else {
        hour = hoursPerDay - 1;
        if (day > 1) {
          day--;
        } else {
          day = daysPerMonth;
          if (month > 1) {
            month--;
          } else {
            month = monthsPerYear;
            year--;
          }
        }
      }
      remaining--;
    }

    return { year, month, day, hour };
  }

  /**
   * 构建时间范围查询条件（包含边界）
   * @param {Object} startTime - 起始时间
   * @param {Object} endTime - 结束时间
   * @returns {Object} MongoDB 查询条件
   */
  static _buildTimeRangeCondition(startTime, endTime) {
    // P1-19: 简化为两个 $or 条件分别表示">= startTime"和"<= endTime"
    // 避免原代码中对象字面量键重复覆盖的 bug
    const gteStart = [
      { 'spacetime.year': { $gt: startTime.year } },
      { 'spacetime.year': startTime.year, 'spacetime.month': { $gt: startTime.month } },
      { 'spacetime.year': startTime.year, 'spacetime.month': startTime.month, 'spacetime.day': { $gt: startTime.day } },
      { 'spacetime.year': startTime.year, 'spacetime.month': startTime.month, 'spacetime.day': startTime.day, 'spacetime.hour': { $gte: startTime.hour } }
    ];
    const lteEnd = [
      { 'spacetime.year': { $lt: endTime.year } },
      { 'spacetime.year': endTime.year, 'spacetime.month': { $lt: endTime.month } },
      { 'spacetime.year': endTime.year, 'spacetime.month': endTime.month, 'spacetime.day': { $lt: endTime.day } },
      { 'spacetime.year': endTime.year, 'spacetime.month': endTime.month, 'spacetime.day': endTime.day, 'spacetime.hour': { $lte: endTime.hour } }
    ];
    return { $and: [{ $or: gteStart }, { $or: lteEnd }] };
  }

  /**
   * 查询当前时辰及前 N 个时辰的 L1 辰层级原始对话珠子
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.sceneId - 当前场景（可选，不传则查所有场景）
   * @param {Object} params.currentTime - { year, month, day, hour }
   * @param {Number} params.lookbackHours - 回溯时辰数，默认 2
   * @param {Number} params.limit - 默认 10
   * @returns {Array} L1 珠子数组
   */
  static async queryImmediate({ gameId, saveId, sceneId, currentTime, lookbackHours = 2, limit = 10 }) {
    try {
      const startTime = this._calculateTimeBoundary(currentTime, lookbackHours);

      const query = {
        gameId,
        saveId,
        layer: 1,
        layerType: 'hour',
        eventType: 'dialogue',
        // ★F-42 P2b：封珠声明审计 tainted ⇒ 不进即时召回复盘（不删历史，只是不消费）
        'metadata.claimsAudit.tainted': { $ne: true }
      };

      if (sceneId) {
        query['spacetime.sceneId'] = sceneId;
      }

      const entries = await models.ChronicleV2.find(query)
        .sort([
          ['spacetime.year', -1],
          ['spacetime.month', -1],
          ['spacetime.day', -1],
          ['spacetime.hour', -1]
        ])
        .limit(parseInt(limit))
        .lean();

      Logger.debug(`[ChronicleQueryEngineV2] queryImmediate: gameId=${gameId}, sceneId=${sceneId || '(all)'}, lookback=${lookbackHours}h, results=${entries.length}`);
      return entries;

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryImmediate 查询失败:', error);
      return [];
    }
  }

  /**
   * 查询最近 N 天的 L2 日层级摘要珠子
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {Object} params.currentTime - { year, month, day, hour }
   * @param {Number} params.recentDays - 最近天数，默认 3
   * @param {Number} params.limit - 默认 5
   * @returns {Object} { data: [], degraded: Boolean, degradedFrom: Number }
   */
  static async queryRecentDays({ gameId, saveId, currentTime, recentDays = 3, limit = 5 }) {
    try {
      const hoursPerDay = this.DEFAULT_CALENDAR?.timeUnits?.hour?.hoursPerDay || 12;
      const lookbackHours = recentDays * hoursPerDay;
      const startTime = this._calculateTimeBoundary(currentTime, lookbackHours);

      const baseQuery = {
        gameId,
        saveId,
        layer: 2,
        layerType: 'day'
      };

      let entries = await models.ChronicleV2.find(baseQuery)
        .sort([
          ['spacetime.year', -1],
          ['spacetime.month', -1],
          ['spacetime.day', -1]
        ])
        .limit(parseInt(limit))
        .lean();

      if (entries.length > 0) {
        return { data: entries, degraded: false };
      }

      const fallbackQuery = {
        gameId,
        saveId,
        layer: 1,
        layerType: 'hour',
        'spacetime.year': { $gte: startTime.year },
        'spacetime.month': { $gte: startTime.month > (currentTime.month || 1) ? startTime.month : currentTime.month },
        'spacetime.day': { $gte: startTime.day }
      };

      let fallbackEntries = await models.ChronicleV2.find(fallbackQuery)
        .sort([
          ['spacetime.year', -1],
          ['spacetime.month', -1],
          ['spacetime.day', -1],
          ['spacetime.hour', -1]
        ])
        .limit(parseInt(limit) * 2)
        .lean();

      if (fallbackEntries.length === 0) {
        return { data: [], degraded: false };
      }

      const grouped = new Map();
      for (const entry of fallbackEntries) {
        const key = `${entry.spacetime.year}-${entry.spacetime.month}-${entry.spacetime.day}`;
        if (!grouped.has(key)) {
          grouped.set(key, []);
        }
        grouped.get(key).push(entry);
      }

      const degradedSummaries = [];
      for (const [dayKey, dayEntries] of grouped) {
        const daySummaries = dayEntries.slice(0, 2).map(e => e.summary).join('；');
        degradedSummaries.push({
          entryId: `degraded_day_${dayKey}`,
          spacetime: dayEntries[0].spacetime,
          summary: daySummaries,
          condensedFrom: dayEntries.map(e => e.entryId),
          _degraded: true,
          _sourceLayer: 1
        });
      }

      degradedSummaries.sort((a, b) => {
        if (b.spacetime.year !== a.spacetime.year) return b.spacetime.year - a.spacetime.year;
        if (b.spacetime.month !== a.spacetime.month) return b.spacetime.month - a.spacetime.month;
        return b.spacetime.day - a.spacetime.day;
      });

      Logger.debug(`[ChronicleQueryEngineV2] queryRecentDays: gameId=${gameId}, L2 缺失，降级 L1，返回 ${degradedSummaries.length} 条`);
      return {
        data: degradedSummaries.slice(0, parseInt(limit)),
        degraded: true,
        degradedFrom: 1
      };

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryRecentDays 查询失败:', error);
      return { data: [], degraded: false };
    }
  }

  /**
   * 查询当月的 L3 月层级志珠子
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {Object} params.currentTime - { year, month, day, hour }
   * @param {Number} params.limit - 默认 1
   * @returns {Object} { data: [], degraded: Boolean, degradedFrom: Number }
   */
  static async queryMonthLog({ gameId, saveId, currentTime, limit = 1 }) {
    try {
      const baseQuery = {
        gameId,
        saveId,
        layer: 3,
        layerType: 'month',
        'spacetime.year': currentTime.year,
        'spacetime.month': currentTime.month,
        'metadata.escalationType': { $exists: false },   // ★WAVE2/P-4（甲）：esc 上达副本不入叙事面
      };

      let entries = await models.ChronicleV2.find(baseQuery)
        .sort([['spacetime.day', -1]])
        .limit(parseInt(limit))
        .lean();

      if (entries.length > 0) {
        return { data: entries, degraded: false };
      }

      const fallbackQuery = {
        gameId,
        saveId,
        layer: 2,
        layerType: 'day',
        'spacetime.year': currentTime.year,
        'spacetime.month': currentTime.month,
        'metadata.escalationType': { $exists: false },   // ★WAVE2/P-4（甲）：esc 上达副本不入叙事面
      };

      let fallbackEntries = await models.ChronicleV2.find(fallbackQuery)
        .sort([['spacetime.day', -1]])
        .limit(10)
        .lean();

      if (fallbackEntries.length === 0) {
        return { data: [], degraded: false };
      }

      const degradedSummary = fallbackEntries.map(e => e.summary).join('；');

      return {
        data: [{
          entryId: `degraded_month_${currentTime.year}_${currentTime.month}`,
          spacetime: { year: currentTime.year, month: currentTime.month, day: 1, hour: 0 },
          summary: degradedSummary,
          condensedFrom: fallbackEntries.map(e => e.entryId),
          _degraded: true,
          _sourceLayer: 2
        }],
        degraded: true,
        degradedFrom: 2
      };

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryMonthLog 查询失败:', error);
      return { data: [], degraded: false };
    }
  }

  /**
   * 查询当年的 L4 年层级表珠子
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {Object} params.currentTime - { year, month, day, hour }
   * @param {Number} params.limit - 默认 1
   * @returns {Object} { data: [], degraded: Boolean, degradedFrom: Number }
   */
  static async queryYearLog({ gameId, saveId, currentTime, limit = 1 }) {
    try {
      const baseQuery = {
        gameId,
        saveId,
        layer: 4,
        layerType: 'year',
        'spacetime.year': currentTime.year,
        'metadata.escalationType': { $exists: false },   // ★WAVE2/P-4（甲）：esc 上达副本不入叙事面
      };

      let entries = await models.ChronicleV2.find(baseQuery)
        .sort([['spacetime.year', -1]])
        .limit(parseInt(limit))
        .lean();

      if (entries.length > 0) {
        return { data: entries, degraded: false };
      }

      const fallbackQuery = {
        gameId,
        saveId,
        layer: 3,
        layerType: 'month',
        'spacetime.year': currentTime.year,
        'metadata.escalationType': { $exists: false },   // ★WAVE2/P-4（甲）：esc 上达副本不入叙事面
      };

      let fallbackEntries = await models.ChronicleV2.find(fallbackQuery)
        .sort([['spacetime.month', -1]])
        .limit(12)
        .lean();

      if (fallbackEntries.length === 0) {
        return { data: [], degraded: false };
      }

      const degradedSummary = fallbackEntries.map(e => e.summary).join('；');

      return {
        data: [{
          entryId: `degraded_year_${currentTime.year}`,
          spacetime: { year: currentTime.year, month: 1, day: 1, hour: 0 },
          summary: degradedSummary,
          condensedFrom: fallbackEntries.map(e => e.entryId),
          _degraded: true,
          _sourceLayer: 3
        }],
        degraded: true,
        degradedFrom: 3
      };

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryYearLog 查询失败:', error);
      return { data: [], degraded: false };
    }
  }

  /**
   * 查询指定角色的核心洞察珠子
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.characterId - 角色 ID
   * @param {Number} params.limit - 默认 3
   * @returns {Array} 核心洞察珠子数组
   */
  static async queryEssence({ gameId, saveId, characterId, limit = 3 }) {
    try {
      // ★★TD-20261109-S3-SKELETON-FILTER（雷 2026-11-09 18:16 定「S-3 在本对话中治理」）：
      //   病（FIELDTEST-3516 S-3）：核心记忆取 `layer>=4` 的珠，**框架珠骨架行**（「皇极·第N世…
      //   此段待叙事填充」）也会进 essence ⇒ 印进【核心记忆】段（实测 16/200 次）。
      //   ★P3 须修 A（2026-11-09 18:5x）：首版「取 limit×4 再 JS 过滤」在「top-4×limit 全骨架、
      //     更深有真珠」的组会返回 0（全库 4 组 0 返/31 组少返）⇒ 改为**查询级过滤**（与渲染层谓词同义：
      //     summary 含骨架语 ∧ flesh 空/缺失 ⇒ 排除），再按 impact 取 want 条；JS 过滤留作兜底（形状异常）。
      const SKELETON_RE = /此段待叙事填充|正在书写/;
      const query = {
        gameId,
        saveId,
        ownerType: 'character',
        ownerId: characterId,
        layer: { $gte: 4 },
        $nor: [{
          $and: [
            { summary: SKELETON_RE },
            { flesh: { $not: /\S/ } }        // flesh 空串/缺省 ⇒ $not 匹配（与"只认顶层 flesh"同义）
          ]
        }]
      };

      const { isSkeletonFrameworkBead } = require('./memoryGalleryFormatter');
      const want = Math.max(1, parseInt(limit) || 3);
      const entries = await models.ChronicleV2.find(query)
        .sort([['experienceMeta.impactScore', -1]])
        .limit(want)
        .lean();
      const kept = entries.filter(b => !isSkeletonFrameworkBead(b)).slice(0, want);

      Logger.debug(`[ChronicleQueryEngineV2] queryEssence: gameId=${gameId}, characterId=${characterId}, results=${kept.length}`);
      return kept;

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryEssence 查询失败:', error);
      return [];
    }
  }

  /**
   * 查询指定角色的高情感冲击经历
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.characterId - 角色 ID
   * @param {Number} params.minImpact - 最低冲击分数，默认 0.5
   * @param {Number} params.limit - 默认 5
   * @returns {Array} 经历珠子数组
   */
  static async queryExperiences({ gameId, saveId, characterId, minImpact = 0.5, limit = 5 }) {
    try {
      const query = {
        gameId,
        saveId,
        ownerType: 'character',
        ownerId: characterId,
        'experienceMeta.impactScore': { $gte: minImpact }
      };

      const entries = await models.ChronicleV2.find(query)
        .sort({
          'experienceMeta.isCoreMoment': -1,
          'experienceMeta.impactScore': -1,
          'spacetime.year': -1,
          'spacetime.month': -1,
          'spacetime.day': -1
        })
        .limit(parseInt(limit))
        .lean();

      Logger.debug(`[ChronicleQueryEngineV2] queryExperiences: gameId=${gameId}, characterId=${characterId}, minImpact=${minImpact}, results=${entries.length}`);
      return entries;

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryExperiences 查询失败:', error);
      return [];
    }
  }

  /**
   * 六维上下文聚合查询（核心入口）
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.sceneId - 当前场景
   * @param {String} params.characterId - 当前对话 NPC
   * @param {Object} params.currentTime - { year, month, day, hour }
   * @returns {Object} 六维上下文结构
   */
  /**
   * FadeMem 回写（TD-P1A，2026-07-31 雷定音 · ★BATCH F-2 改游戏时间轴）
   * 查询/下钻命中的珠子 → accessStats.count+1 + **游戏回忆锚**。
   * 异步 fire-and-forget，不阻塞主查询；失败仅记日志。
   * 【FadeMem-20260730】接入计划见 docs/会典/FadeMem_珠子记忆消退协议.md
   *
   * ★BATCH F-2（雷 2026-09-17 定音「巩固度按游戏时间内算·现实时间不混入」）：
   *   同批写 `accessStats.lastAccessedGameDays`（**游戏内天数** = 读侧巩固度唯一依据）；
   *   `lastAccessed`（现实戳）**降级为诊断专用·不参与计算**。
   *   ★拿不到游戏钟 ⇒ **不写锚** + 埋点 `FadeMem-无游戏钟`（该珠退化为"按自身游戏时间 + 层曲线"，
   *     仍**不含现实时间**；宁可不给"复习重置"，也不混历法）。
   *
   * @param {Array} beadRefs - 命中珠子（lean 对象取 _id，无 _id 取 entryId，字符串按 entryId）
   * @param {Object} [opts]
   * @param {Object|null} [opts.nowSpacetime] - 此刻的**游戏时间**坐标（优先）
   * @param {string|null} [opts.saveId] - 未给 `nowSpacetime` 时据此读存档 gameTime（仍**只取游戏时间**）
   */
  static _recordFadeMemAccess(beadRefs, opts = {}) {
    try {
      const ids = [];
      const entryIds = [];
      for (const b of beadRefs || []) {
        if (!b) continue;
        if (b._id) ids.push(b._id);
        else if (b.entryId) entryIds.push(b.entryId);
        else if (typeof b === 'string') entryIds.push(b);
      }
      if (!ids.length && !entryIds.length) return;
      const conditions = [];
      if (ids.length) conditions.push({ _id: { $in: ids } });
      if (entryIds.length) conditions.push({ entryId: { $in: entryIds } });
      const filter = conditions.length > 1 ? { $or: conditions } : conditions[0];

      const finish = (nowSpacetime) => {
        const setFields = {
          'accessStats.lastAccessed': new Date(),   // 诊断专用（人读"何时被回忆"）
          'accessStats.decayFactor': 1.0
        };
        let hasAnchor = false;
        try {
          const TH = require('../config/time-hierarchy');
          if (nowSpacetime && nowSpacetime.year != null) {
            const axis = TH.toGameDayAxis(nowSpacetime);
            if (Number.isFinite(axis)) { setFields['accessStats.lastAccessedGameDays'] = axis; hasAnchor = true; }
          }
        } catch (_) { /* 落到无锚分支 */ }
        if (!hasAnchor) {
          try { require('../utils/probeLogger').probe('FadeMem-无游戏钟', 'chronicleQuery 回写缺游戏钟 ⇒ 不写回忆锚'); } catch (_) { /* 静默 */ }
        }
        models.ChronicleV2.updateMany(
          filter,
          { $inc: { 'accessStats.count': 1 }, $set: setFields }
        ).catch(err => Logger.warn('[FadeMem] 查询回写 accessStats 失败（非阻塞）:', err.message));
      };

      if (opts.nowSpacetime) { finish(opts.nowSpacetime); return; }
      if (opts.saveId) {
        models.UserSave.findOne({ _id: opts.saveId })
          .select('data.worldState.gameTime')
          .lean()
          .then(save => finish(save?.data?.worldState?.gameTime || null))
          .catch(() => finish(null));
        return;
      }
      finish(null);
    } catch (e) {
      // 静默——回写绝不影响主查询
    }
  }

  static async queryContext({ gameId, saveId, sceneId, characterId, currentTime }) {
    const startTime = Date.now();
    const degradedLayers = [];

    try {
      const [
        immediateResult,
        recentDaysResult,
        monthLogResult,
        yearLogResult,
        essenceResult,
        experiencesResult
      ] = await Promise.all([
        this.queryImmediate({ gameId, saveId, sceneId, currentTime, characterId }),
        this.queryRecentDays({ gameId, saveId, currentTime, characterId }),
        this.queryMonthLog({ gameId, saveId, currentTime, characterId }),
        this.queryYearLog({ gameId, saveId, currentTime, characterId }),
        characterId ? this.queryEssence({ gameId, saveId, characterId }) : Promise.resolve([]),
        characterId ? this.queryExperiences({ gameId, saveId, characterId }) : Promise.resolve([])
      ]);

      if (recentDaysResult.degraded) degradedLayers.push('recentDays');
      if (monthLogResult.degraded) degradedLayers.push('monthLog');
      if (yearLogResult.degraded) degradedLayers.push('yearLog');

      // v1.0 新增：天象维（可选，不阻塞主查询）
      let celestialDimension = null;
      try {
        celestialDimension = await this._queryCurrentCelestial(gameId, saveId, currentTime);
      } catch (ce) {
        Logger.warn('[ChronicleQueryEngineV2] 天象维查询失败（非阻塞）:', ce.message);
      }

      // QMZ-20260907-004（邵雍层级距离·draft 定案）：给 essence/experiences 珠注入 distanceYears。
      // 框架珠/凝练珠 spacetime 是 fromTotalYears(出生+偏移) 反解的元会运世坐标，经 toTotalYears 归一后
      // 与 currentTime（世界大年·平铺）同源可比（实测轩辕霓裳「北寒被毁」=1,268,079 vs now=1,269,999 → 1920 年）。
      // 距离在数据层算好（渲染层只读），纯增量字段不破坏既有消费。
      // 注（Q2·候推）：目前用「整数年」对比；元会运世换算的最终形态（分层对比 vs 年对比）后续标记推进。
      // 注（Q4·本次不动）：SpacetimeSchema 暂不加 timeMode/判别字段，仅此处做坐标归一，后续批次再思考。
      let essenceOut = essenceResult || [];
      let experiencesOut = experiencesResult || [];
      try {
        if (currentTime) {
          const { toTotalYears } = require('../config/time-hierarchy');
          const nowTotal = toTotalYears(currentTime);
          // ★D-10（INV-20260929-FORMSHAPE §四/§八·2026-09-29 T0 批·零行为变化）：
          //   本字段**只对框架珠有渲染语义**——本注入的唯一条件是「有 `year`」，故**事件珠也会带 `distanceYears`**；
          //   ★消费端须先判 `isFrameworkBead`（今日两端均如此：`promptAssembler.js:208-211` · `memoryGalleryFormatter.js:67-68`）
          //   ⇒ **不得**拿事件珠的年距去印「皇极·距现在约 N 年」（GW-014「中间层备好·渲染端误用」同族温床）。
          const injectDistance = (beads) => (beads || []).map(b => {
            if (!b || !b.spacetime || b.spacetime.year == null) return b;
            const d = nowTotal - toTotalYears(b.spacetime);
            return d === 0 ? b : { ...b, distanceYears: Math.round(d) };
          });
          essenceOut = injectDistance(essenceResult);
          experiencesOut = injectDistance(experiencesResult);
        }
      } catch (_) { /* 距离注入失败降级：admit 仅 ageTag·不影响主查询 */ }

      const result = {
        immediate: immediateResult,
        recentDays: recentDaysResult.data,
        monthLog: monthLogResult.data,
        yearLog: yearLogResult.data,
        essence: essenceOut,
        experiences: experiencesOut,
        celestial: celestialDimension,
        _meta: {
          degradedLayers,
          queryTimeMs: Date.now() - startTime
        }
      };

      Logger.info(`[ChronicleQueryEngineV2] queryContext: gameId=${gameId}, sceneId=${sceneId}, characterId=${characterId}, degraded=${degradedLayers.join(',') || 'none'}, timeMs=${result._meta.queryTimeMs}`);

      // FadeMem 回写（TD-P1A）：queryContext 六维命中珠子统一回写 accessStats
      // ★BATCH F-2：带上**游戏时间**作回忆锚（`currentTime` 即本方法入参的游戏时刻）
      this._recordFadeMemAccess([
        ...(immediateResult || []),
        ...(recentDaysResult.data || []),
        ...(monthLogResult.data || []),
        ...(yearLogResult.data || []),
        ...(essenceResult || []),
        ...(experiencesResult || [])
      ], { nowSpacetime: currentTime || null, saveId });

      return result;

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryContext 查询失败:', error);
      return {
        immediate: [],
        recentDays: [],
        monthLog: [],
        yearLog: [],
        essence: [],
        experiences: [],
        _meta: {
          degradedLayers: ['immediate', 'recentDays', 'monthLog', 'yearLog', 'essence', 'experiences'],
          queryTimeMs: Date.now() - startTime,
          error: error.message
        }
      };
    }
  }

  /**
   * 时间线查询（按层级和时间范围）
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {Number} params.layer - 层级 1-4
   * @param {String} params.ownerType - player|character|scene|world|faction|object
   * @param {String} params.ownerId - 视角 ID
   * @param {Object} params.timeRange - { year, month, day }
   * @param {Number} params.limit - 默认 20
   * @param {String} params.sort - time-asc|time-desc，默认 time-desc
   * @returns {Object} { timeline: [], total, hasMore }
   */
  static async queryTimeline({ gameId, saveId, layer = null, ownerType = null, ownerId = null, timeRange = null, limit = 20, sort = 'time-desc', excludeEmpty = false }) {
    try {
      const query = { gameId, saveId };

      if (layer !== null) query.layer = layer;
      if (ownerType) query.ownerType = ownerType;
      if (ownerId) query.ownerId = ownerId;

      if (timeRange) {
        if (timeRange.year) query['spacetime.year'] = timeRange.year;
        if (timeRange.month) query['spacetime.month'] = timeRange.month;
        if (timeRange.day) query['spacetime.day'] = timeRange.day;
      }

      const sortOrder = sort === 'time-asc' ? 1 : -1;

      let entries = await models.ChronicleV2.find(query)
        .sort([
          ['spacetime.year', sortOrder],
          ['spacetime.month', sortOrder],
          ['spacetime.day', sortOrder],
          ['spacetime.hour', sortOrder]
        ])
        .limit(parseInt(limit) + 1)
        .lean();

      // Task-OBJ-02: 可选过滤静默珠子
      if (excludeEmpty) {
        entries = entries.filter(b => !b.metadata?._emptyBead);
      }

      const hasMore = entries.length > limit;
      const timeline = entries.slice(0, limit);

      return { timeline, total: timeline.length, hasMore };

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryTimeline 查询失败:', error);
      return { timeline: [], total: 0, hasMore: false };
    }
  }

  /**
   * 悬钩查询
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.characterId - 角色 ID（可选，不传查所有）
   * @param {String} params.status - active|resolved|all，默认 active
   * @param {String} params.urgency - immediate|high|medium|low
   * @param {Number} params.limit - 默认 10
   * @returns {Object} { hooks: [] }
   */
  static async queryHooks({ gameId, saveId, characterId = null, status = 'active', urgency = null, limit = 10 }) {
    try {
      const query = {
        gameId,
        saveId,
        hooks: { $exists: true, $ne: [] }
      };

      if (characterId) query.ownerId = characterId;

      const entries = await models.ChronicleV2.find(query)
        .sort([
          ['spacetime.year', -1],
          ['spacetime.month', -1],
          ['spacetime.day', -1],
          ['spacetime.hour', -1]
        ])
        .limit(parseInt(limit) * 3)
        .lean();

      const hooks = [];
      const urgencyOrder = { immediate: 0, high: 1, medium: 2, low: 3 };

      for (const entry of entries) {
        for (const hook of (entry.hooks || [])) {
          if (status !== 'all' && hook.status !== status) continue;
          if (urgency && hook.urgency !== urgency) continue;

          hooks.push({
            hookId: hook.hookId,
            description: hook.description,
            status: hook.status,
            urgency: hook.urgency,
            sourceBead: {
              entryId: entry.entryId,
              summary: entry.summary,
              spacetime: entry.spacetime
            }
          });
        }
      }

      hooks.sort((a, b) => (urgencyOrder[a.urgency] || 2) - (urgencyOrder[b.urgency] || 2));

      const result = hooks.slice(0, parseInt(limit));
      Logger.debug(`[ChronicleQueryEngineV2] queryHooks: gameId=${gameId}, characterId=${characterId || '(all)'}, status=${status}, results=${result.length}`);
      return { hooks: result };

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryHooks 查询失败:', error);
      return { hooks: [] };
    }
  }

  /**
   * 高光时刻查询
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.characterId - 角色 ID（可选）
   * @param {Number} params.minImpact - 最低冲击分数，默认 0.8
   * @param {Number} params.limit - 默认 10
   * @returns {Object} { coreMoments: [] }
   */
  static async queryCoreMoments({ gameId, saveId, characterId = null, minImpact = 0.8, limit = 10 }) {
    try {
      const query = {
        gameId,
        saveId,
        'experienceMeta.isCoreMoment': true,
        'experienceMeta.impactScore': { $gte: minImpact }
      };

      if (characterId) query.ownerId = characterId;

      const entries = await models.ChronicleV2.find(query)
        .sort([['experienceMeta.impactScore', -1]])
        .limit(parseInt(limit))
        .lean();

      Logger.debug(`[ChronicleQueryEngineV2] queryCoreMoments: gameId=${gameId}, characterId=${characterId || '(all)'}, minImpact=${minImpact}, results=${entries.length}`);
      return { coreMoments: entries };

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryCoreMoments 查询失败:', error);
      return { coreMoments: [] };
    }
  }

  // ═══════════════════════════════════════════════════════════
  // Task-SCENE-02 新增：场景珠子召回层
  // ═══════════════════════════════════════════════════════════

  /**
   * ★TD-20261007-SCENEAURA-BING2（丙-2·读侧按"发生地/子树"聚合）：场景志三支的**共同取数轴解析**
   *
   * 为什么要有这一步（★逐字给依据，勿凭直觉改）：
   * - 珠上带着**两个**场景轴：`ownerId` = **归档层**（`condenserQueue._escalateToParentScene`
   *   会把凝练产物抬到祖先层，承 `INV-20261005-SCENEHEX2 §5.3`）；`spacetime.sceneId` = **发生地**
   *   （`condenserQueue.js:508` 原样照抄 ⇒ 恒等于事件真正发生的那个场景）。真库 **11/94** 颗二者不同。
   * - 场景志问的是「**此地近日/当月/当年发生了什么**」⇒ 该轴是**发生地**，不是归档层。
   * - ★**上界照本档已有活样本** `queryImmediateWithChildren`（`:910`）：`'spacetime.sceneId': { $in: allSceneIds }`
   *   且 `allSceneIds = [sceneId, ...直接子场景]`（`:901-902`）。**不递归到孙场景**，依据是
   *   `docs/归藏/早期施工方案/Task-SCENE-02-场景珠子召回层施工方案.md:114` 逐字：
   *   「只聚合**直接子场景**（depth+1），不递归到孙子场景——避免查询爆炸」+ `:115`「递归聚合由"上达机制"保证」。
   *   ⇒ **深度递归会与"上达"重复喂料**，故**只收自身 + 直接子**（同一 save 内）。
   * - `getChildSceneIds` 内部已吞错返回 `[]`（`utils/scenePath.js:143-146`）⇒ 解析失败时
   *   `scopeIds` 收窄为 `[sceneId]`，**与"仅按发生地等值"同形**：不抛、不扩大，只少收（保守向）。
   *
   * @param {String} gameId
   * @param {String} sceneId - 玩家当前所在场景（= 问的人脚下）
   * @returns {Promise<String[]>} `[sceneId, ...直接子场景]`（去重后保序）
   */
  static async _sceneLogScopeIds(gameId, sceneId) {
    if (!sceneId) return [];
    const childSceneIds = await scenePath.getChildSceneIds(models.Scene, gameId, sceneId);
    return [sceneId, ...(childSceneIds || []).filter(id => id && id !== sceneId)];
  }

  /**
   * 查询当前场景及所有子场景的 L1 辰层级珠子
   *
   * 与 queryImmediate 的区别：
   * - queryImmediate: 精确匹配 spacetime.sceneId（单个场景），仅查 dialogue
   * - queryImmediateWithChildren: 聚合 sceneId 及其所有直接子场景的珠子，不限 eventType
   *
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.sceneId - 当前场景
   * @param {Object} params.currentTime - { year, month, day, hour }
   * @param {Number} params.lookbackHours - 回溯时辰数，默认 2
   * @param {Number} params.limit - 默认 15（聚合后数据量更大）
   * @returns {Array} L1 珠子数组
   */
  static async queryImmediateWithChildren({ gameId, saveId, sceneId, currentTime, lookbackHours = 2, limit = 15 }) {
    try {
      // 1. 获取子场景列表（depth+1 直接子场景）
      const childSceneIds = await scenePath.getChildSceneIds(models.Scene, gameId, sceneId);
      const allSceneIds = [sceneId, ...childSceneIds];

      // 2. $in 查询（场景珠子 eventType 多样，不限 dialogue）
      // ★★QIXI-P2-D（2026-10-21 · P1 行13 / Y-9）：**排除 movement 珠**——
      //   普通「此地旧事」不再收玩家/NPC/共享移动珠（到过≠同行；A0 后三颗珠会三行重复）。
      //   ★Y-9 默认"不入此地旧事"：连共享 scene 珠也排除；共享珠只进专用段 `movementRoad`
      //     （数据走 `journeyHandoff`，不靠场景旧事通道）。反事实：撤本行 ⇒「此地旧事：从 X 前往 Y」现红。
      const query = {
        gameId,
        saveId,
        layer: 1,
        layerType: 'hour',
        beadType: { $ne: 'movement' },
        'spacetime.sceneId': { $in: allSceneIds }
      };

      const entries = await models.ChronicleV2.find(query)
        .sort([
          ['spacetime.year', -1],
          ['spacetime.month', -1],
          ['spacetime.day', -1],
          ['spacetime.hour', -1]
        ])
        .limit(parseInt(limit))
        .lean();

      // 3. 溯源标记：非当前场景的珠子标记 childSceneId
      for (const entry of entries) {
        if (entry.spacetime?.sceneId && entry.spacetime.sceneId !== sceneId) {
          entry.metadata = entry.metadata || {};
          entry.metadata.childSceneId = entry.spacetime.sceneId;
        }
      }

      Logger.debug(`[ChronicleQueryEngineV2] queryImmediateWithChildren: gameId=${gameId}, sceneId=${sceneId}, children=${childSceneIds.length}, results=${entries.length}`);
      return entries;

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryImmediateWithChildren 查询失败:', error);
      return [];
    }
  }

  /**
   * 查询场景视角的最近 N 天 L2 日层级摘要珠子
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.sceneId
   * @param {Object} params.currentTime
   * @param {Number} params.recentDays - 默认 3
   * @param {Number} params.limit - 默认 5
   * @returns {Object} { data: [], degraded: Boolean, degradedFrom: Number }
   */
  static async queryRecentDaysForScene({ gameId, saveId, sceneId, currentTime, recentDays = 3, limit = 5, excludeTainted = false }) {
    try {
      const baseQuery = {
        gameId,
        saveId,
        ownerType: 'scene',
        // ★TD-20261007-SCENEAURA-BING2（丙-2）：按**发生地**轴取数（自身 + 直接子场景），
        //   不再是 `ownerId: sceneId`（归档层）。上界与 `queryImmediateWithChildren` 同形；
        //   理由与出处在 `_sceneLogScopeIds` 的 JSDoc（Task-SCENE-02:114「只聚合直接子场景」）。
        'spacetime.sceneId': { $in: await this._sceneLogScopeIds(gameId, sceneId) },
        layer: 2,
        layerType: 'day',
        // ★★G-2/P0（TD-20261116-ESC-CLEAN·雷裁·WATCH-20261116-SCENEMAP 面③）：
        //   esc 上达副本（保持子珠原层·Q3-1 落锤）与原件**同 spacetime.sceneId 同池**——
        //   双计 + `[上达] <拼音路径>` 垃圾文本进 prompt；**读侧排除副本·原件仍在（零内容损失）**；
        //   生产侧 `_escalateToParentScene` 不动·珠不删（观测台可回看）。
        'metadata.escalationType': { $exists: false },
        // ★★QIXI-P2-D（P1 行13/Y-9）：L2 凝练珠里的 movement（C1 纯移动日/混合日子集）
        //   同样**不进**普通「此地旧事」；共享/角色/玩家一致排除（专用段见 `movementRoad`）。
        beadType: { $ne: 'movement' }
      };
      // 2026-12-25 L-06 补功课（读口源头漏闸修复）：excludeTainted 时 L2 主查询即排除声明审计 tainted 珠，
      //   且下方 L1 降级拼接同样排除——防 tainted 摘要被拼进无 metadata 的 degraded_scene_day_* 文本对象漏回 prompt。
      if (excludeTainted) baseQuery['metadata.claimsAudit.tainted'] = { $ne: true };

      let entries = await models.ChronicleV2.find(baseQuery)
        .sort([
          ['spacetime.year', -1],
          ['spacetime.month', -1],
          ['spacetime.day', -1]
        ])
        .limit(parseInt(limit))
        .lean();

      if (entries.length > 0) {
        return { data: entries, degraded: false };
      }

      // 降级：聚合子场景的 L1 珠子按天分组
      const hoursPerDay = this.DEFAULT_CALENDAR?.timeUnits?.hour?.hoursPerDay || 12;
      const lookbackHours = recentDays * hoursPerDay;
      const fallbackRaw = await this.queryImmediateWithChildren({
        gameId, saveId, sceneId, currentTime, lookbackHours, limit: parseInt(limit) * 2
      });

      // ★★PR-03（2026-10-22 定音）：**「此地旧事」只收客观场景记录**。
      //   病：queryImmediateWithChildren 不限 ownerType，降级时把角色珠（“林婉此刻：…”）、
      //   实时感知珠（eventType='subjective_sensing'，“实时感知：…”）也聚合进场景旧事，
      //   与导演“名单外角色不得拉入”冲突，并挤掉真正客观旧事。
      //   修：降级面只保留 ownerType='scene' 的客观载体；剔除 character/subjective 与 movement；
      //   主观/实时感知仍走角色感知/她的记忆通道（不改那些通道）。
      const SUBJECTIVE_SUMMARY_RE = /^(?:实时感知：|.{1,16}(?:此刻|观法)：)/;
      const fallbackEntries = (fallbackRaw || []).filter(e => {
        if (!e) return false;
        // 2026-12-25 L-06 补功课：降级拼接前排除 tainted L1（它们在合成对象里没有 metadata，事后过滤不到）
        if (excludeTainted && e.metadata && e.metadata.claimsAudit && e.metadata.claimsAudit.tainted === true) return false;
        if (e.ownerType !== 'scene') return false;
        if (e.beadType === 'movement') return false;
        if (e.eventType === 'subjective_sensing' || e.eventType === 'thought') return false;
        return !SUBJECTIVE_SUMMARY_RE.test(String(e.summary || '').trim());
      });
      try {
        const { probe } = require('../utils/probeLogger');
        if (typeof probe === 'function' && fallbackRaw.length !== fallbackEntries.length) {
          probe('场景旧事-客观过滤', `档=${String(saveId).slice(-8)} 收=${fallbackEntries.length} 弃=${fallbackRaw.length - fallbackEntries.length}`);
        }
      } catch (_) { /* 探针不是业务 */ }

      if (fallbackEntries.length === 0) {
        return { data: [], degraded: false };
      }

      const grouped = new Map();
      for (const entry of fallbackEntries) {
        const key = `${entry.spacetime.year}-${entry.spacetime.month}-${entry.spacetime.day}`;
        if (!grouped.has(key)) {
          grouped.set(key, []);
        }
        grouped.get(key).push(entry);
      }

      const degradedSummaries = [];
      for (const [dayKey, dayEntries] of grouped) {
        const daySummaries = dayEntries.slice(0, 2).map(e => e.summary || e.flesh || '').filter(s => s.trim()).join('；');
        degradedSummaries.push({
          entryId: `degraded_scene_day_${dayKey}`,
          spacetime: dayEntries[0].spacetime,
          summary: daySummaries || `[场景日志] ${dayKey}`,
          condensedFrom: dayEntries.map(e => e.entryId),
          _degraded: true,
          _sourceLayer: 1,
          ownerType: 'scene',
          ownerId: sceneId
        });
      }

      degradedSummaries.sort((a, b) => {
        if (b.spacetime.year !== a.spacetime.year) return b.spacetime.year - a.spacetime.year;
        if (b.spacetime.month !== a.spacetime.month) return b.spacetime.month - a.spacetime.month;
        return b.spacetime.day - a.spacetime.day;
      });

      Logger.debug(`[ChronicleQueryEngineV2] queryRecentDaysForScene: gameId=${gameId}, sceneId=${sceneId}, L2 缺失，降级 L1 聚合，返回 ${degradedSummaries.length} 条`);
      return {
        data: degradedSummaries.slice(0, parseInt(limit)),
        degraded: true,
        degradedFrom: 1
      };

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryRecentDaysForScene 查询失败:', error);
      return { data: [], degraded: false };
    }
  }

  /**
   * 查询场景视角的当月 L3 月层级志珠子
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.sceneId
   * @param {Object} params.currentTime
   * @param {Number} params.limit - 默认 1
   * @returns {Object} { data: [], degraded: Boolean, degradedFrom: Number }
   */
  static async queryMonthLogForScene({ gameId, saveId, sceneId, currentTime, limit = 1, excludeTainted = false }) {
    try {
      const baseQuery = {
        gameId,
        saveId,
        ownerType: 'scene',
        // ★TD-20261007-SCENEAURA-BING2（丙-2）：按**发生地**轴取数（自身 + 直接子场景）。见 `_sceneLogScopeIds`。
        'spacetime.sceneId': { $in: await this._sceneLogScopeIds(gameId, sceneId) },
        layer: 3,
        layerType: 'month',
        // ★★G-2/P0（TD-20261116-ESC-CLEAN·雷裁·WATCH-20261116-SCENEMAP 面③）：esc 上达副本与原件同池——
        //   双计+拼音垃圾进 prompt；读侧排除副本·原件仍在（零内容损失）。
        'metadata.escalationType': { $exists: false },
        'spacetime.year': currentTime.year,
        'spacetime.month': currentTime.month
      };
      if (excludeTainted) baseQuery['metadata.claimsAudit.tainted'] = { $ne: true };

      let entries = await models.ChronicleV2.find(baseQuery)
        .sort([['spacetime.day', -1]])
        .limit(parseInt(limit))
        .lean();

      if (entries.length > 0) {
        return { data: entries, degraded: false };
      }

      // 降级：场景 L2 日珠子聚合（★同轴：发生地）
      const fallbackQuery = {
        gameId,
        saveId,
        ownerType: 'scene',
        'spacetime.sceneId': { $in: await this._sceneLogScopeIds(gameId, sceneId) },
        layer: 2,
        layerType: 'day',
        // ★★G-2/P0（TD-20261116-ESC-CLEAN·雷裁·WATCH-20261116-SCENEMAP 面③）：esc 上达副本与原件同池——
        //   双计+拼音垃圾进 prompt；读侧排除副本·原件仍在（零内容损失）。
        'metadata.escalationType': { $exists: false },
        'spacetime.year': currentTime.year,
        'spacetime.month': currentTime.month
      };
      if (excludeTainted) fallbackQuery['metadata.claimsAudit.tainted'] = { $ne: true };

      let fallbackEntries = await models.ChronicleV2.find(fallbackQuery)
        .sort([['spacetime.day', -1]])
        .limit(10)
        .lean();

      if (fallbackEntries.length === 0) {
        return { data: [], degraded: false };
      }

      const degradedSummary = fallbackEntries.map(e => e.summary || e.flesh || '').filter(s => s.trim()).join('；');

      return {
        data: [{
          entryId: `degraded_scene_month_${currentTime.year}_${currentTime.month}`,
          spacetime: { year: currentTime.year, month: currentTime.month, day: 1, hour: 0 },
          summary: degradedSummary || `[场景月志] ${currentTime.year}年${currentTime.month}月`,
          condensedFrom: fallbackEntries.map(e => e.entryId),
          _degraded: true,
          _sourceLayer: 2,
          ownerType: 'scene',
          ownerId: sceneId
        }],
        degraded: true,
        degradedFrom: 2
      };

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryMonthLogForScene 查询失败:', error);
      return { data: [], degraded: false };
    }
  }

  /**
   * 查询场景视角的当年 L4 年层级表珠子
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.sceneId
   * @param {Object} params.currentTime
   * @param {Number} params.limit - 默认 1
   * @returns {Object} { data: [], degraded: Boolean, degradedFrom: Number }
   */
  static async queryYearLogForScene({ gameId, saveId, sceneId, currentTime, limit = 1, excludeTainted = false }) {
    try {
      const baseQuery = {
        gameId,
        saveId,
        ownerType: 'scene',
        // ★TD-20261007-SCENEAURA-BING2（丙-2）：按**发生地**轴取数（自身 + 直接子场景）。见 `_sceneLogScopeIds`。
        'spacetime.sceneId': { $in: await this._sceneLogScopeIds(gameId, sceneId) },
        layer: 4,
        layerType: 'year',
        'spacetime.year': currentTime.year,
        'metadata.escalationType': { $exists: false },   // ★WAVE2/P-4（甲）：esc 上达副本不入叙事面
      };
      if (excludeTainted) baseQuery['metadata.claimsAudit.tainted'] = { $ne: true };

      let entries = await models.ChronicleV2.find(baseQuery)
        .sort([['spacetime.year', -1]])
        .limit(parseInt(limit))
        .lean();

      if (entries.length > 0) {
        return { data: entries, degraded: false };
      }

      // 降级：场景 L3 月珠子聚合（★同轴：发生地）
      const fallbackQuery = {
        gameId,
        saveId,
        ownerType: 'scene',
        'spacetime.sceneId': { $in: await this._sceneLogScopeIds(gameId, sceneId) },
        layer: 3,
        layerType: 'month',
        'spacetime.year': currentTime.year,
        'metadata.escalationType': { $exists: false },   // ★WAVE2/P-4（甲）：esc 上达副本不入叙事面
      };
      if (excludeTainted) fallbackQuery['metadata.claimsAudit.tainted'] = { $ne: true };

      let fallbackEntries = await models.ChronicleV2.find(fallbackQuery)
        .sort([['spacetime.month', -1]])
        .limit(12)
        .lean();

      if (fallbackEntries.length === 0) {
        return { data: [], degraded: false };
      }

      const degradedSummary = fallbackEntries.map(e => e.summary || e.flesh || '').filter(s => s.trim()).join('；');

      return {
        data: [{
          entryId: `degraded_scene_year_${currentTime.year}`,
          spacetime: { year: currentTime.year, month: 1, day: 1, hour: 0 },
          summary: degradedSummary || `[场景年志] ${currentTime.year}年`,
          condensedFrom: fallbackEntries.map(e => e.entryId),
          _degraded: true,
          _sourceLayer: 3,
          ownerType: 'scene',
          ownerId: sceneId
        }],
        degraded: true,
        degradedFrom: 3
      };

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryYearLogForScene 查询失败:', error);
      return { data: [], degraded: false };
    }
  }

  /**
   * 查询场景的核心洞察珠子（高影响事件）
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.sceneId
   * @param {Number} params.limit - 默认 3
   * @returns {Array}
   */
  static async querySceneEssence({ gameId, saveId, sceneId, limit = 3, excludeTainted = false }) {
    try {
      const query = {
        gameId,
        saveId,
        ownerType: 'scene',
        ownerId: sceneId,
        layer: { $gte: 4 }
      };
      if (excludeTainted) query['metadata.claimsAudit.tainted'] = { $ne: true };

      const entries = await models.ChronicleV2.find(query)
        .sort([['experienceMeta.impactScore', -1]])
        .limit(parseInt(limit))
        .lean();

      Logger.debug(`[ChronicleQueryEngineV2] querySceneEssence: gameId=${gameId}, sceneId=${sceneId}, results=${entries.length}`);
      return entries;

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] querySceneEssence 查询失败:', error);
      return [];
    }
  }

  /**
   * 查询场景的高情感冲击经历
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.sceneId
   * @param {Number} params.minImpact - 默认 0.5
   * @param {Number} params.limit - 默认 5
   * @returns {Array}
   */
  static async querySceneExperiences({ gameId, saveId, sceneId, minImpact = 0.5, limit = 5, currentTime = null, excludeTainted = false }) {
    try {
      const query = {
        gameId,
        saveId,
        ownerType: 'scene',
        ownerId: sceneId,
        'experienceMeta.impactScore': { $gte: minImpact }
      };
      if (excludeTainted) query['metadata.claimsAudit.tainted'] = { $ne: true };

      // 游戏内时间窗口过滤（QMZ-20260813-010）：只召回「距当前游戏时间 ≤ 7 天」的场景经历，
      // 避免跨多天的旧场景感受语境错位。currentTime 缺失时跳过（宁召不漏）。
      if (currentTime && currentTime.year != null) {
        const hoursPerDay = this.DEFAULT_CALENDAR?.timeUnits?.hour?.hoursPerDay || 12;
        const boundary = this._calculateTimeBoundary(currentTime, 7 * hoursPerDay);
        Object.assign(query, this._buildTimeRangeCondition(boundary, currentTime));
      }

      const entries = await models.ChronicleV2.find(query)
        .sort({
          'experienceMeta.isCoreMoment': -1,
          'experienceMeta.impactScore': -1,
          'spacetime.year': -1,
          'spacetime.month': -1,
          'spacetime.day': -1
        })
        .limit(parseInt(limit))
        .lean();

      Logger.debug(`[ChronicleQueryEngineV2] querySceneExperiences: gameId=${gameId}, sceneId=${sceneId}, minImpact=${minImpact}, results=${entries.length}`);
      return entries;

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] querySceneExperiences 查询失败:', error);
      return [];
    }
  }

  /**
   * 场景视角六维上下文查询（与 queryContext 一一对应）
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.sceneId
   * @param {Object} params.currentTime
   * @returns {Object} 六维上下文结构
   */
  static async querySceneContext({ gameId, saveId, sceneId, currentTime, excludeTainted = false }) {
    const startTime = Date.now();
    const degradedLayers = [];

    try {
      const [
        immediateResult,
        recentDaysResult,
        monthLogResult,
        yearLogResult,
        essenceResult,
        experiencesResult
      ] = await Promise.all([
        this.queryImmediateWithChildren({ gameId, saveId, sceneId, currentTime }),
        this.queryRecentDaysForScene({ gameId, saveId, sceneId, currentTime, excludeTainted }),
        this.queryMonthLogForScene({ gameId, saveId, sceneId, currentTime, excludeTainted }),
        this.queryYearLogForScene({ gameId, saveId, sceneId, currentTime, excludeTainted }),
        this.querySceneEssence({ gameId, saveId, sceneId, excludeTainted }),
        this.querySceneExperiences({ gameId, saveId, sceneId, currentTime, excludeTainted })
      ]);

      if (recentDaysResult.degraded) degradedLayers.push('recentDays');
      if (monthLogResult.degraded) degradedLayers.push('monthLog');
      if (yearLogResult.degraded) degradedLayers.push('yearLog');

      const result = {
        // queryImmediateWithChildren 返回完整 lean 珠（含 metadata），excludeTainted 时在源头结果上过滤；
        //   观测台 /v2/context/scene 与 /v2/timeline/scene 不传 excludeTainted（默认 false），仍看未过滤原文。
        immediate: excludeTainted
          ? (immediateResult || []).filter((b) => !(b && b.metadata && b.metadata.claimsAudit && b.metadata.claimsAudit.tainted === true))
          : immediateResult,
        recentDays: recentDaysResult.data,
        monthLog: monthLogResult.data,
        yearLog: yearLogResult.data,
        essence: essenceResult,
        experiences: experiencesResult,
        _meta: {
          degradedLayers,
          queryTimeMs: Date.now() - startTime,
          perspective: 'scene'
        }
      };

      Logger.info(`[ChronicleQueryEngineV2] querySceneContext: gameId=${gameId}, sceneId=${sceneId}, degraded=${degradedLayers.join(',') || 'none'}, timeMs=${result._meta.queryTimeMs}`);
      return result;

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] querySceneContext 查询失败:', error);
      return {
        immediate: [],
        recentDays: [],
        monthLog: [],
        yearLog: [],
        essence: [],
        experiences: [],
        _meta: {
          degradedLayers: ['immediate', 'recentDays', 'monthLog', 'yearLog', 'essence', 'experiences'],
          queryTimeMs: Date.now() - startTime,
          error: error.message,
          perspective: 'scene'
        }
      };
    }
  }

  /**
   * 按皇极层级查询珠子
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {Number} params.layer - 层级 1-4
   * @param {Object} params.timeRange - { year, month, day }（可选）
   * @param {Number} params.limit - 默认 20
   * @returns {Object} { beads: [], layer, layerType, total }
   */
  static async queryByLayer({ gameId, saveId, layer, timeRange = null, limit = 20 }) {
    try {
      const query = {
        gameId,
        saveId,
        layer
      };

      if (timeRange) {
        if (timeRange.year) query['spacetime.year'] = timeRange.year;
        if (timeRange.month) query['spacetime.month'] = timeRange.month;
        if (timeRange.day) query['spacetime.day'] = timeRange.day;
      }

      const entries = await models.ChronicleV2.find(query)
        .sort([
          ['spacetime.year', -1],
          ['spacetime.month', -1],
          ['spacetime.day', -1],
          ['spacetime.hour', -1]
        ])
        .limit(parseInt(limit))
        .lean();

      return {
        beads: entries,
        layer,
        layerType: this.LAYER_TYPE_BY_NUM[layer] || 'unknown',
        total: entries.length
      };

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryByLayer 查询失败:', error);
      return { beads: [], layer, layerType: this.LAYER_TYPE_BY_NUM[layer] || 'unknown', total: 0 };
    }
  }

  /**
   * 统计数据（用于设置面板）
   * @param {String} gameId
   * @param {String} saveId
   * @returns {Object} 统计数据
   */
  static async getStats(gameId, saveId) {
    try {
      const [l1Count, l2Count, l3Count, l4Count, coreMomentsCount, hooksCount] = await Promise.all([
        models.ChronicleV2.countDocuments({ gameId, saveId, layer: 1 }),
        models.ChronicleV2.countDocuments({ gameId, saveId, layer: 2 }),
        models.ChronicleV2.countDocuments({ gameId, saveId, layer: 3 }),
        models.ChronicleV2.countDocuments({ gameId, saveId, layer: 4 }),
        models.ChronicleV2.countDocuments({ gameId, saveId, 'experienceMeta.isCoreMoment': true }),
        models.ChronicleV2.countDocuments({
          gameId,
          saveId,
          'hooks.status': 'active'
        })
      ]);

      return {
        layers: {
          L1: l1Count,
          L2: l2Count,
          L3: l3Count,
          L4: l4Count
        },
        coreMoments: coreMomentsCount,
        activeHooks: hooksCount
      };

    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] getStats 查询失败:', error);
      return {
        layers: { L1: 0, L2: 0, L3: 0, L4: 0 },
        coreMoments: 0,
        activeHooks: 0
      };
    }
  }

  // ═══════════════════════════════════════════════════════════
  // Task-OBJ-03: 应物映照经历查询（支持归属过滤）
  // ═══════════════════════════════════════════════════════════

  /**
   * 查询应物映照经历（支持归属类型过滤）
   * @param {Object} params
   * @param {string} params.objectId
   * @param {string} params.saveId
   * @param {string} params.ownerType — 可选，过滤特定归属类型的映照
   * @param {number} params.limit — 默认 20
   */
  static async queryObjectExperiences({ objectId, saveId, ownerType, limit = 20 }) {
    try {
      const query = {
        ownerType: 'object',
        ownerId: objectId,
        saveId
      };

      // 如果指定了归属类型过滤，追加条件（reflection.observerType 对应归属类型）
      if (ownerType) {
        query['reflection.observerType'] = ownerType;
      }

      const entries = await models.ChronicleV2.find(query)
        .sort([
          ['spacetime.year', -1],
          ['spacetime.month', -1],
          ['spacetime.day', -1],
          ['spacetime.hour', -1]
        ])
        .limit(parseInt(limit))
        .lean();

      Logger.debug(`[ChronicleQueryEngineV2] queryObjectExperiences: objectId=${objectId}, ownerType=${ownerType || '(all)'}, results=${entries.length}`);
      return entries;
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryObjectExperiences 查询失败:', error);
      return [];
    }
  }

  // ═══════════════════════════════════════════════════════════
  // v1.0 新增：天象维度查询
  // ═══════════════════════════════════════════════════════════

  /**
   * 按天象条件查询珠子
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} [params.hexagram] - 主卦名（如'雷天大壮'）
   * @param {String} [params.element] - 元素（如'木'）
   * @param {String} [params.weatherCode] - 天气代码（如'RAIN'）
   * @param {String} [params.branch] - 时辰地支（如'子'）
   * @param {String} [params.resonanceLevel] - 共振等级（strong/weak/neutral/suppressed）
   * @param {Object} [params.qiFieldRange] - 气场范围过滤，如 { danger: { min: 30 } }
   * @param {String} [params.ownerType] - 珠子类型过滤
   * @param {Number} [params.limit=50]
   * @returns {Array} 匹配的珠子数组
   */
  static async queryByCelestial({
    gameId, saveId,
    hexagram, element, weatherCode, branch,
    resonanceLevel, qiFieldRange,
    ownerType,
    limit = 50
  }) {
    try {
      if (!gameId || !saveId) {
        Logger.warn('[ChronicleQueryEngineV2] queryByCelestial: gameId/saveId 缺失');
        return [];
      }

      const query = {
        gameId,
        saveId
      };

      if (hexagram) {
        query['celestial.composite.hexagram'] = hexagram;
      }
      if (element) {
        query['celestial.composite.element'] = element;
      }
      if (weatherCode) {
        query['celestial.layers.day.weatherCode'] = weatherCode;
      }
      if (branch) {
        query['celestial.layers.hour.branch'] = branch;
      }
      if (resonanceLevel) {
        query['celestial.resonance.level'] = resonanceLevel;
      }
      if (qiFieldRange && typeof qiFieldRange === 'object') {
        for (const [field, range] of Object.entries(qiFieldRange)) {
          if (range.min !== undefined || range.max !== undefined) {
            const mongoRange = {};
            if (range.min !== undefined) mongoRange.$gte = range.min;
            if (range.max !== undefined) mongoRange.$lte = range.max;
            query[`celestial.qiField.${field}`] = mongoRange;
          }
        }
      }
      if (ownerType) {
        query.ownerType = ownerType;
      }

      const entries = await models.ChronicleV2.find(query)
        .sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1]])
        .limit(parseInt(limit))
        .lean();

      Logger.debug(`[ChronicleQueryEngineV2] queryByCelestial: gameId=${gameId}, filters=${JSON.stringify({ hexagram, element, weatherCode, branch, resonanceLevel })}, results=${entries.length}`);
      return entries;
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryByCelestial 查询失败:', error);
      return [];
    }
  }

  /**
   * 查询当前天象（最近的 celestial_change 珠子）
   * @private
   */
  static async _queryCurrentCelestial(gameId, saveId, currentTime) {
    try {
      const entry = await models.ChronicleV2.findOne({
        gameId,
        saveId,
        eventType: 'celestial_change'
      })
        .sort([['spacetime.year', -1], ['spacetime.month', -1], ['spacetime.day', -1], ['spacetime.hour', -1]])
        .lean();

      return entry?.celestial || null;
    } catch (error) {
      Logger.warn('[ChronicleQueryEngineV2] _queryCurrentCelestial 失败:', error.message);
      return null;
    }
  }

  // ═══════════════════════════════════════════════════════════
  // 应物视角六维上下文查询（OBJ-RECALL v1.0）
  // 文档：docs/归藏/离昭/应物视角六维上下文设计文档_v1.0.md
  // ═══════════════════════════════════════════════════════════

  /**
   * L1 辰级：最近映照事件（最近2时辰）
   */
  static async queryObjectImmediate({ gameId, saveId, objectId, currentTime, limit = 10 }) {
    try {
      const query = {
        gameId,
        saveId,
        ownerType: 'object',
        ownerId: objectId,
        layer: 1,
        layerType: 'hour',
        eventType: 'reflection'
      };

      const entries = await models.ChronicleV2.find(query)
        .sort([
          ['spacetime.year', -1],
          ['spacetime.month', -1],
          ['spacetime.day', -1],
          ['spacetime.hour', -1]
        ])
        .limit(parseInt(limit))
        .lean();

      // 归属变迁标记：如果某颗珠子是归属变更后的第一颗，标记 ownershipChangeMarker
      const result = entries.map(bead => ({
        ...bead,
        _ownershipChangeMarker: bead.metadata?._ownershipChangeAfter || false
      }));

      Logger.debug(`[ChronicleQueryEngineV2] queryObjectImmediate: objectId=${objectId}, results=${result.length}`);
      return result;
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryObjectImmediate 查询失败:', error);
      return [];
    }
  }

  /**
   * L2 日级：近日映照摘要（含降级聚合）
   */
  static async queryObjectRecentDays({ gameId, saveId, objectId, currentTime, limit = 3 }) {
    try {
      // 先查L2日级珠子
      const dayBeads = await models.ChronicleV2.find({
        gameId, saveId,
        ownerType: 'object',
        ownerId: objectId,
        layer: 2,
        layerType: 'day'
      }).sort({
        'spacetime.year': -1,
        'spacetime.month': -1,
        'spacetime.day': -1
      }).limit(parseInt(limit)).lean();

      if (dayBeads.length >= limit) {
        return { data: dayBeads, degraded: false };
      }

      // 降级：聚合L1辰级珠子生成日摘要
      const needDays = limit - dayBeads.length;
      const hoursPerDay = this.DEFAULT_CALENDAR?.timeUnits?.hour?.hoursPerDay || 12;
      const lookbackHours = needDays * hoursPerDay;
      const startTime = this._calculateTimeBoundary(currentTime, lookbackHours);

      const hourBeads = await models.ChronicleV2.find({
        gameId, saveId,
        ownerType: 'object',
        ownerId: objectId,
        layer: 1,
        'spacetime.year': { $gte: startTime.year },
        'spacetime.month': { $gte: startTime.month },
        'spacetime.day': { $gte: startTime.day }
      }).sort({
        'spacetime.year': -1,
        'spacetime.month': -1,
        'spacetime.day': -1,
        'spacetime.hour': -1
      }).lean();

      if (hourBeads.length === 0) {
        return { data: dayBeads, degraded: false };
      }

      // 按天分组
      const dayGroups = this._groupByDay(hourBeads);
      const degradedDays = [];

      for (const [dayKey, beads] of Object.entries(dayGroups)) {
        const normalBeads = beads.filter(b => !b.metadata?._emptyBead);
        const emptyBeads = beads.filter(b => b.metadata?._emptyBead);
        const effectiveCount = normalBeads.length + emptyBeads.length * 0.1;

        // 归属变迁检测
        const ownershipChanges = beads.filter(b =>
          b.reflection?.observerType === 'ownership_change' ||
          b.reflection?.eventType === 'OWNER_CHANGE'
        );

        const summary = this._generateDaySummary(normalBeads, emptyBeads, ownershipChanges);
        const [year, month, day] = dayKey.split('-').map(Number);

        degradedDays.push({
          entryId: `degraded_obj_day_${dayKey}_${objectId}`,
          layer: 2,
          layerType: 'day',
          spacetime: { year, month, day, hour: null, hourName: null, sceneId: beads[0]?.spacetime?.sceneId || '' },
          summary,
          ownerType: 'object',
          ownerId: objectId,
          metadata: {
            _degraded: true,
            _degradedFrom: 'L1',
            _sourceBeads: beads.map(b => b.entryId),
            _emptyBeadCount: emptyBeads.length,
            _ownershipChangeCount: ownershipChanges.length,
            _effectiveCount: effectiveCount
          }
        });
      }

      // 合并并排序
      const allDays = [...dayBeads, ...degradedDays];
      allDays.sort((a, b) => {
        if (b.spacetime.year !== a.spacetime.year) return b.spacetime.year - a.spacetime.year;
        if (b.spacetime.month !== a.spacetime.month) return b.spacetime.month - a.spacetime.month;
        return b.spacetime.day - a.spacetime.day;
      });

      return {
        data: allDays.slice(0, parseInt(limit)),
        degraded: true,
        degradedFrom: 1
      };
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryObjectRecentDays 查询失败:', error);
      return { data: [], degraded: false };
    }
  }

  /**
   * L3 月级：当月映照志（含降级聚合）
   */
  static async queryObjectMonthLog({ gameId, saveId, objectId, currentTime, limit = 1 }) {
    try {
      const baseQuery = {
        gameId, saveId,
        ownerType: 'object',
        ownerId: objectId,
        layer: 3,
        layerType: 'month',
        'spacetime.year': currentTime.year,
        'spacetime.month': currentTime.month
      };

      let entries = await models.ChronicleV2.find(baseQuery)
        .sort([['spacetime.day', -1]])
        .limit(parseInt(limit))
        .lean();

      if (entries.length > 0) {
        return { data: entries, degraded: false };
      }

      // 降级：聚合L2日级
      const fallbackQuery = {
        gameId, saveId,
        ownerType: 'object',
        ownerId: objectId,
        layer: 2,
        layerType: 'day',
        'spacetime.year': currentTime.year,
        'spacetime.month': currentTime.month
      };

      let fallbackEntries = await models.ChronicleV2.find(fallbackQuery)
        .sort([['spacetime.day', -1]])
        .limit(10)
        .lean();

      if (fallbackEntries.length === 0) {
        return { data: [], degraded: false };
      }

      // 六态推进节点标记
      const stateTransitionNodes = fallbackEntries.filter(b =>
        b.reflection?.stateTransition?.from !== undefined &&
        b.reflection?.stateTransition?.to !== undefined &&
        b.reflection.stateTransition.from !== b.reflection.stateTransition.to
      );

      const summary = this._generateMonthSummary(fallbackEntries, stateTransitionNodes);

      return {
        data: [{
          entryId: `degraded_obj_month_${currentTime.year}_${currentTime.month}_${objectId}`,
          layer: 3,
          layerType: 'month',
          spacetime: { year: currentTime.year, month: currentTime.month, day: 1, hour: 0 },
          summary,
          ownerType: 'object',
          ownerId: objectId,
          metadata: {
            _degraded: true,
            _degradedFrom: 'L2',
            _stateTransitionNodes: stateTransitionNodes.map(b => ({
              day: b.spacetime.day,
              from: b.reflection.stateTransition.from,
              to: b.reflection.stateTransition.to
            }))
          }
        }],
        degraded: true,
        degradedFrom: 2
      };
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryObjectMonthLog 查询失败:', error);
      return { data: [], degraded: false };
    }
  }

  /**
   * L4 年级：当年映照表（含降级聚合）
   */
  static async queryObjectYearLog({ gameId, saveId, objectId, currentTime, limit = 1 }) {
    try {
      const baseQuery = {
        gameId, saveId,
        ownerType: 'object',
        ownerId: objectId,
        layer: 4,
        layerType: 'year',
        'spacetime.year': currentTime.year
      };

      let entries = await models.ChronicleV2.find(baseQuery)
        .sort([['spacetime.year', -1]])
        .limit(parseInt(limit))
        .lean();

      if (entries.length > 0) {
        return { data: entries, degraded: false };
      }

      // 降级：聚合L3月级
      const fallbackQuery = {
        gameId, saveId,
        ownerType: 'object',
        ownerId: objectId,
        layer: 3,
        'spacetime.year': currentTime.year
      };

      let fallbackEntries = await models.ChronicleV2.find(fallbackQuery)
        .sort([['spacetime.month', -1]])
        .limit(12)
        .lean();

      if (fallbackEntries.length === 0) {
        return { data: [], degraded: false };
      }

      const summary = this._generateYearSummary(fallbackEntries);

      // 提取年度态变总览
      const annualTransitions = [];
      for (const bead of fallbackEntries) {
        if (bead.metadata?._stateTransitionNodes?.length > 0) {
          annualTransitions.push(...bead.metadata._stateTransitionNodes);
        }
      }

      return {
        data: [{
          entryId: `degraded_obj_year_${currentTime.year}_${objectId}`,
          layer: 4,
          layerType: 'year',
          spacetime: { year: currentTime.year, month: 1, day: 1, hour: 0 },
          summary,
          ownerType: 'object',
          ownerId: objectId,
          metadata: {
            _degraded: true,
            _degradedFrom: 'L3',
            _annualStateTransitions: annualTransitions
          }
        }],
        degraded: true,
        degradedFrom: 3
      };
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryObjectYearLog 查询失败:', error);
      return { data: [], degraded: false };
    }
  }

  /**
   * 核心映照：高impact + 态变 + 归属变更
   */
  static async queryObjectEssence({ gameId, saveId, objectId, limit = 3 }) {
    try {
      const query = {
        gameId, saveId,
        ownerType: 'object',
        ownerId: objectId,
        $or: [
          { 'experienceMeta.impactScore': { $gte: 0.7 } },
          { 'reflection.stateTransition': { $exists: true, $ne: null } },
          { 'metadata._ownershipChange': true }
        ]
      };

      const entries = await models.ChronicleV2.find(query)
        .sort({ 'experienceMeta.impactScore': -1 })
        .limit(parseInt(limit))
        .lean();

      Logger.debug(`[ChronicleQueryEngineV2] queryObjectEssence: objectId=${objectId}, results=${entries.length}`);
      return entries;
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryObjectEssence 查询失败:', error);
      return [];
    }
  }

  /**
   * 高情感冲击映照
   */
  static async queryObjectExperiences({ gameId, saveId, objectId, minImpact = 0.5, limit = 5 }) {
    try {
      const query = {
        gameId, saveId,
        ownerType: 'object',
        ownerId: objectId,
        'experienceMeta.impactScore': { $gte: minImpact },
        'experienceMeta.isCoreMoment': true
      };

      const entries = await models.ChronicleV2.find(query)
        .sort({
          'experienceMeta.isCoreMoment': -1,
          'experienceMeta.impactScore': -1,
          'spacetime.year': -1,
          'spacetime.month': -1,
          'spacetime.day': -1
        })
        .limit(parseInt(limit))
        .lean();

      Logger.debug(`[ChronicleQueryEngineV2] queryObjectExperiences: objectId=${objectId}, minImpact=${minImpact}, results=${entries.length}`);
      return entries;
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryObjectExperiences 查询失败:', error);
      return [];
    }
  }

  /**
   * 归属变迁链
   * 数据源：SaveStateService（存档级 objectInstances）
   */
  static async queryObjectOwnershipHistory({ saveId, objectId }) {
    try {
      const instance = await SaveStateService.getObjectInstance(saveId, objectId);
      if (!instance?.ownershipHistory || instance.ownershipHistory.length === 0) {
        return [];
      }

      // FIX-DEBT-01: 批量预查归属者名称，避免 N+1 查询耗尽连接池
      const ownerTuples = instance.ownershipHistory
        .filter(r => r.ownerType && r.ownerId)
        .map(r => ({ ownerType: r.ownerType, ownerId: r.ownerId }));
      const nameMap = await this._resolveOwnerNamesBatch(ownerTuples, saveId);

      const history = [];
      for (let i = 0; i < instance.ownershipHistory.length; i++) {
        const record = instance.ownershipHistory[i];

        const ownerName = nameMap.get(`${record.ownerType}:${record.ownerId}`)
          || record.ownerId || '未知';

        // 计算持有时长
        let duration = { days: 0, months: 0, years: 0 };
        if (i < instance.ownershipHistory.length - 1) {
          const nextRecord = instance.ownershipHistory[i + 1];
          duration = this._calculateDuration(record.timestamp, nextRecord.timestamp);
        } else {
          // 当前持有：从 acquiredAt 算到此刻
          duration = this._calculateDuration(record.timestamp, new Date());
        }

        history.push({
          ownerType: record.ownerType || 'unowned',
          ownerId: record.ownerId || '',
          ownerName,
          acquiredAt: record.timestamp,
          reason: record.reason || 'transfer',
          reflectionId: record.reflectionId || '',
          previousOwner: record.previousOwner || null,
          duration
        });
      }

      Logger.debug(`[ChronicleQueryEngineV2] queryObjectOwnershipHistory: objectId=${objectId}, records=${history.length}`);
      return history;
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryObjectOwnershipHistory 查询失败:', error);
      return [];
    }
  }

  /**
   * 六态推进轨迹
   * 数据源：ChronicleV2（含完整 from/to + spacetime 皇极坐标）
   * 说明：设计文档原写"从 saveStateService 读取"，但 saveStateService 中 sixStates.history
   *      仅存 {state, reflectionId, timestamp}，无 from 且无皇极坐标。ChronicleV2 的 STATE_CHANGE
   *      珠子自带 reflection.stateTransition.from/to + spacetime，更符合皇极经世时空管理体系。
   */
  static async queryObjectStateTransitions({ gameId, saveId, objectId }) {
    try {
      const beads = await models.ChronicleV2.find({
        gameId, saveId,
        ownerType: 'object',
        ownerId: objectId,
        'reflection.stateTransition': { $exists: true, $ne: null }
      }).sort({
        'spacetime.year': 1,
        'spacetime.month': 1,
        'spacetime.day': 1,
        'spacetime.hour': 1
      }).lean();

      const history = beads.map(b => ({
        from: b.reflection.stateTransition.from,
        to: b.reflection.stateTransition.to,
        at: `${b.spacetime.year}-${String(b.spacetime.month).padStart(2, '0')}-${String(b.spacetime.day).padStart(2, '0')}`,
        reason: b.reflection.stateTransition.reason || 'observerUsed',
        reflectionId: b.entryId
      }));

      // 从 chronicle 历史推导当前态（chronicle 为态变真相源，SaveStateService 仅作 fallback）
      let current = 1;
      if (history.length > 0) {
        const lastTransition = history[history.length - 1];
        current = lastTransition.to;
      } else {
        const instance = await SaveStateService.getObjectInstance(saveId, objectId);
        current = instance?.sixStates?.current || 1;
      }

      Logger.debug(`[ChronicleQueryEngineV2] queryObjectStateTransitions: objectId=${objectId}, transitions=${history.length}, current=${current}`);
      return { current, history };
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryObjectStateTransitions 查询失败:', error);
      return { current: 1, history: [] };
    }
  }

  /**
   * 六维上下文聚合查询（应物视角核心入口）
   */
  static async queryObjectContext({ gameId, saveId, objectId, currentTime, includeEmptyBeads = false }) {
    const startTime = Date.now();
    const degradedLayers = [];

    try {
      // Phase 1: 核心六维查询并行（MongoDB 查询，限制并发数）
      const [
        immediateResult,
        recentDaysResult,
        monthLogResult,
        yearLogResult,
        essenceResult,
        experiencesResult
      ] = await Promise.all([
        this.queryObjectImmediate({ gameId, saveId, objectId, currentTime }),
        this.queryObjectRecentDays({ gameId, saveId, objectId, currentTime }),
        this.queryObjectMonthLog({ gameId, saveId, objectId, currentTime }),
        this.queryObjectYearLog({ gameId, saveId, objectId, currentTime }),
        this.queryObjectEssence({ gameId, saveId, objectId }),
        this.queryObjectExperiences({ gameId, saveId, objectId })
      ]);

      // Phase 2: 归属与态变查询串行（减少连接池压力，避免 _resolveOwnerName 循环查询耗尽连接）
      let ownershipHistory = [];
      let stateTransitions = { current: 1, history: [] };
      try {
        ownershipHistory = await this.queryObjectOwnershipHistory({ saveId, objectId });
      } catch (ohErr) {
        Logger.warn('[ChronicleQueryEngineV2] queryObjectOwnershipHistory 降级:', ohErr.message);
      }
      try {
        stateTransitions = await this.queryObjectStateTransitions({ gameId, saveId, objectId });
      } catch (stErr) {
        Logger.warn('[ChronicleQueryEngineV2] queryObjectStateTransitions 降级:', stErr.message);
      }

      if (recentDaysResult.degraded) degradedLayers.push('recentDays');
      if (monthLogResult.degraded) degradedLayers.push('monthLog');
      if (yearLogResult.degraded) degradedLayers.push('yearLog');

      // 当前归属
      const instance = await SaveStateService.getObjectInstance(saveId, objectId);
      const currentOwnerName = await this._resolveOwnerName(
        instance?.ownership?.ownerType,
        instance?.ownership?.ownerId,
        saveId
      );

      // 静默珠子统计
      const emptyBeadCount = immediateResult.filter(b => b.metadata?._emptyBead).length +
        recentDaysResult.data.reduce((sum, d) => sum + (d.metadata?._emptyBeadCount || 0), 0);

      // 归属变迁统计
      const ownershipChangeCount = ownershipHistory.length > 0 ? ownershipHistory.length - 1 : 0;

      const result = {
        immediate: {
          data: immediateResult,
          count: immediateResult.length,
          hasOwnershipChange: immediateResult.some(b => b._ownershipChangeMarker)
        },
        recentDays: {
          data: recentDaysResult.data,
          degraded: recentDaysResult.degraded,
          degradedFrom: recentDaysResult.degradedFrom || null,
          emptyBeadRatio: immediateResult.length > 0 ? emptyBeadCount / immediateResult.length : 0
        },
        monthLog: {
          data: monthLogResult.data,
          degraded: monthLogResult.degraded,
          stateTransitionNodes: monthLogResult.data[0]?.metadata?._stateTransitionNodes || []
        },
        yearLog: {
          data: yearLogResult.data,
          degraded: yearLogResult.degraded,
          annualTransitions: yearLogResult.data[0]?.metadata?._annualStateTransitions || []
        },
        essence: {
          data: essenceResult,
          count: essenceResult.length
        },
        experiences: {
          data: experiencesResult,
          count: experiencesResult.length
        },
        ownership: {
          current: {
            ownerType: instance?.ownership?.ownerType || 'unowned',
            ownerId: instance?.ownership?.ownerId || '',
            ownerName: currentOwnerName,
            acquiredAt: instance?.ownership?.acquiredAt || null
          },
          history: ownershipHistory,
          totalTransfers: ownershipChangeCount
        },
        stateTransitions,
        _meta: {
          degradedLayers,
          emptyBeadCount,
          ownershipChangeCount,
          stateTransitionCount: stateTransitions.history.length,
          queryTimeMs: Date.now() - startTime
        }
      };

      Logger.info(`[ChronicleQueryEngineV2] queryObjectContext: objectId=${objectId}, degraded=${degradedLayers.join(',') || 'none'}, timeMs=${result._meta.queryTimeMs}`);
      return result;
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryObjectContext 查询失败:', error);
      return {
        immediate: { data: [], count: 0, hasOwnershipChange: false },
        recentDays: { data: [], degraded: false, degradedFrom: null, emptyBeadRatio: 0 },
        monthLog: { data: [], degraded: false, stateTransitionNodes: [] },
        yearLog: { data: [], degraded: false, annualTransitions: [] },
        essence: { data: [], count: 0 },
        experiences: { data: [], count: 0 },
        ownership: { current: null, history: [], totalTransfers: 0 },
        stateTransitions: { current: 1, history: [] },
        _meta: {
          degradedLayers: ['immediate', 'recentDays', 'monthLog', 'yearLog', 'essence', 'experiences'],
          emptyBeadCount: 0,
          ownershipChangeCount: 0,
          stateTransitionCount: 0,
          queryTimeMs: Date.now() - startTime,
          error: error.message
        }
      };
    }
  }

  // ═══════════════════════════════════════════════════════════
  // 应物视角工具方法
  // ═══════════════════════════════════════════════════════════

  /**
   * 按天分组（降级聚合用）
   */
  static _groupByDay(beads) {
    const groups = {};
    for (const bead of beads) {
      const key = `${bead.spacetime.year}-${bead.spacetime.month}-${bead.spacetime.day}`;
      if (!groups[key]) groups[key] = [];
      groups[key].push(bead);
    }
    return groups;
  }

  /**
   * 降级日摘要生成
   */
  static _generateDaySummary(normalBeads, emptyBeads, ownershipChanges) {
    const parts = [];

    // 归属变更单独成句
    if (ownershipChanges.length > 0) {
      const lastChange = ownershipChanges[ownershipChanges.length - 1];
      const oldOwner = lastChange.reflection?.oldOwnerId || '无主';
      const newOwner = lastChange.reflection?.newOwnerId || '无主';
      parts.push(`此日，此物易主于${newOwner}（原属${oldOwner}）`);
    }

    // 正常珠子优先摘要（按impact排序）
    const sortedNormals = [...normalBeads].sort((a, b) =>
      (b.experienceMeta?.impactScore || 0) - (a.experienceMeta?.impactScore || 0)
    );

    if (sortedNormals.length > 0) {
      const summaries = sortedNormals.slice(0, 2).map(b => b.summary).filter(Boolean);
      if (summaries.length > 0) {
        parts.push(summaries.join('；'));
      }
    }

    // 静默珠子简化为"余日静默"
    if (emptyBeads.length > 0 && sortedNormals.length > 0) {
      parts.push(`余${emptyBeads.length}时辰静默`);
    }

    // 兜底
    if (parts.length === 0) {
      return '是日，此物静置于某处，未得观照';
    }

    return parts.join('，') + '。';
  }

  /**
   * 降级月摘要生成
   */
  static _generateMonthSummary(dayBeads, stateTransitionNodes) {
    const parts = [];

    // 态变节点优先
    if (stateTransitionNodes.length > 0) {
      const uniqueTransitions = [...new Map(
        stateTransitionNodes.map(t => [
          `${t.reflection.stateTransition.from}->${t.reflection.stateTransition.to}`,
          t
        ])
      ).values()];
      const transStr = uniqueTransitions.map(t =>
        `${t.spacetime.day}日自${this._stateName(t.reflection.stateTransition.from)}入${this._stateName(t.reflection.stateTransition.to)}`
      ).join('、');
      parts.push(`本月此物${transStr}`);
    }

    // 归属变更汇总
    const ownerChanges = dayBeads.filter(b => b.metadata?._ownershipChangeCount > 0);
    const totalOwnerChanges = ownerChanges.reduce((sum, b) => sum + (b.metadata._ownershipChangeCount || 0), 0);
    if (totalOwnerChanges > 0) {
      parts.push(`易主${totalOwnerChanges}次`);
    }

    // 高密度映照日摘要
    const activeDays = dayBeads.filter(b => !b.metadata?._degraded && !b.metadata?.isStaticInterval);
    if (activeDays.length > 0) {
      const dayStr = activeDays.map(b => `${b.spacetime.day}日`).join('、');
      parts.push(`于${dayStr}得诸映照`);
    }

    // 静默期压缩
    const silentDays = dayBeads.filter(b => b.metadata?.isStaticInterval);
    if (silentDays.length > 0 && activeDays.length > 0) {
      const silentTotal = silentDays.reduce((sum, b) => sum + (b.metadata?.intervalDays || 1), 0);
      parts.push(`余${silentTotal}日多静默`);
    }

    if (parts.length === 0) {
      return '本月此物静置于世，未得观照。';
    }

    return parts.join('，') + '。';
  }

  /**
   * 降级年摘要生成
   * 规则来源：设计文档 §2.2.4（施工时类推补全）
   * 参照实现：consolidationEngine._consolidateObjectToYear（原 :1838 · 该行已不存在·2026-09-21 P2 批核：`_consolidateObjectToYear` 全仓已无定义（consolidationEngine.js 今 147 行·凝练链已拆分至 services/consolidation/*））
   */
  static _generateYearSummary(monthBeads) {
    const parts = [];

    // 态变节点优先
    const stateTransitions = [];
    for (const bead of monthBeads) {
      if (bead.metadata?._stateTransitionNodes?.length > 0) {
        stateTransitions.push(...bead.metadata._stateTransitionNodes);
      }
    }
    if (stateTransitions.length > 0) {
      const uniqueTransitions = [...new Map(
        stateTransitions.map(t => [`${t.from}->${t.to}`, t])
      ).values()];
      parts.push(`是年，此物六态更迭${uniqueTransitions.length}次`);
    }

    // 归属变更汇总
    const ownerChanges = monthBeads.filter(b => b.metadata?._ownershipChangeCount > 0);
    const totalOwnerChanges = ownerChanges.reduce((sum, b) => sum + (b.metadata._ownershipChangeCount || 0), 0);
    if (totalOwnerChanges > 0) {
      parts.push(`易主${totalOwnerChanges}次`);
    }

    // 高密度映照月
    const activeMonths = monthBeads.filter(b => !b.metadata?._degraded && !b.metadata?.isStaticInterval);
    if (activeMonths.length > 0) {
      const monthStr = activeMonths.map(b => `${b.spacetime.month}月`).join('、');
      parts.push(`于${monthStr}得诸观照`);
    }

    // 静默期压缩
    const silentMonths = monthBeads.filter(b => b.metadata?.isStaticInterval);
    if (silentMonths.length > 0 && activeMonths.length > 0) {
      const silentTotal = silentMonths.reduce((sum, b) => sum + (b.metadata?.intervalDays || 30), 0);
      parts.push(`余${silentTotal}日多静默`);
    }

    // 兜底
    if (parts.length === 0) {
      return '是年，此物静置于世，未得观照，归于沉寂。';
    }

    return parts.join('，') + '。';
  }

  /**
   * 批量解析归属者名称（解决 _resolveOwnerName N+1 问题）
   * @param {Array<{ownerType, ownerId}>} ownerTuples
   * @param {String} saveId
   * @returns {Map<String, String>} key="ownerType:ownerId", value=name
   */
  static async _resolveOwnerNamesBatch(ownerTuples, saveId) {
    const result = new Map();
    if (!ownerTuples || ownerTuples.length === 0) return result;

    // 1. 去重并按 ownerType 分组
    const byType = new Map();
    for (const { ownerType, ownerId } of ownerTuples) {
      if (!ownerId || ownerType === 'unowned' || ownerType === 'world') {
        const key = `${ownerType}:${ownerId}`;
        result.set(key, ownerType === 'unowned' ? '无主' : '天地');
        continue;
      }
      if (!byType.has(ownerType)) byType.set(ownerType, new Set());
      byType.get(ownerType).add(ownerId);
    }

    // 2. 批量查询 character
    if (byType.has('character')) {
      try {
        const Character = require('../models/character');
        const ids = Array.from(byType.get('character'));
        const chars = await Character.find({
          $or: [
            { _id: { $in: ids } },
            { characterId: { $in: ids } }
          ]
        }).select('_id characterId name').lean();

        const nameMap = new Map();
        for (const c of chars) {
          const displayName = c.name || c.characterName || '无名角色';
          if (c._id) nameMap.set(c._id.toString(), displayName);
          if (c.characterId) nameMap.set(c.characterId, displayName);
        }

        for (const id of ids) {
          const key = `character:${id}`;
          result.set(key, nameMap.get(id) || '无名角色');
        }
      } catch (e) {
        Logger.warn('[ChronicleQueryEngineV2] 批量查询 character 失败:', e.message);
        for (const id of byType.get('character')) {
          result.set(`character:${id}`, '无名角色');
        }
      }
    }

    // 3. 批量查询 player（saveId 相同，只需查一次）
    if (byType.has('player') && saveId) {
      try {
        const { UserSave } = require('../models');
        const save = await UserSave.findById(saveId).select('data.playerName').lean();
        const playerName = save?.data?.playerName || '玩家';
        for (const id of byType.get('player')) {
          result.set(`player:${id}`, playerName);
        }
      } catch (e) {
        Logger.warn('[ChronicleQueryEngineV2] 批量查询 player 失败:', e.message);
        for (const id of byType.get('player')) {
          result.set(`player:${id}`, '玩家');
        }
      }
    }

    // 4. 批量查询 object
    if (byType.has('object')) {
      try {
        const ObjectModel = require('../models/object');
        const ids = Array.from(byType.get('object'));
        const objects = await ObjectModel.find({ objectId: { $in: ids } })
          .select('objectId name').lean();
        const nameMap = new Map();
        for (const o of objects) {
          const displayName = o.name || o.objectName || '无名应物';
          if (o.objectId) nameMap.set(o.objectId, displayName);
        }
        for (const id of ids) {
          result.set(`object:${id}`, nameMap.get(id) || '无名应物');
        }
      } catch (e) {
        Logger.warn('[ChronicleQueryEngineV2] 批量查询 object 失败:', e.message);
        for (const id of byType.get('object')) {
          result.set(`object:${id}`, '无名应物');
        }
      }
    }

    // 5. 批量查询 scene
    if (byType.has('scene')) {
      try {
        const Scene = require('../models/scene');
        const ids = Array.from(byType.get('scene'));
        const scenes = await Scene.find({ sceneId: { $in: ids } })
          .select('sceneId sceneName').lean();
        const nameMap = new Map();
        for (const s of scenes) {
          if (s.sceneId) nameMap.set(s.sceneId, s.sceneName || s.sceneId);
        }
        for (const id of ids) {
          result.set(`scene:${id}`, nameMap.get(id) || id);
        }
      } catch (e) {
        Logger.warn('[ChronicleQueryEngineV2] 批量查询 scene 失败:', e.message);
        for (const id of byType.get('scene')) {
          result.set(`scene:${id}`, id);
        }
      }
    }

    // 6. faction：暂留硬编码，待模型接入后替换为批量查询
    if (byType.has('faction')) {
      for (const id of byType.get('faction')) {
        result.set(`faction:${id}`, id || '某势力');
      }
    }

    // 7. 兜底：未识别的类型返回 ownerId
    for (const [type, ids] of byType) {
      if (['character', 'player', 'object', 'scene', 'faction'].includes(type)) continue;
      for (const id of ids) {
        result.set(`${type}:${id}`, id || '未知');
      }
    }

    return result;
  }

  /**
   * 解析归属者名称（基于批量的代理，保持接口兼容）
   */
  static async _resolveOwnerName(ownerType, ownerId, saveId) {
    const batch = await this._resolveOwnerNamesBatch([{ ownerType, ownerId }], saveId);
    return batch.get(`${ownerType}:${ownerId}`) || ownerId || '未知';
  }

  /**
   * 计算持有时长
   */
  static _calculateDuration(fromDate, toDate) {
    const from = new Date(fromDate);
    const to = new Date(toDate);
    const diffMs = to - from;
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    return {
      days: diffDays,
      months: Math.floor(diffDays / 30),
      years: Math.floor(diffDays / 365)
    };
  }

  /**
   * 六态名称映射
   */
  static _stateName(state) {
    const names = { 1: '源', 2: '缘', 3: '用', 4: '转', 5: '名', 6: '归' };
    return names[state] || '未知';
  }

  // ═══════════════════════════════════════════════════════════
  // 世界视角六维上下文（v2.1 新增）
  // ═══════════════════════════════════════════════════════════

  /**
   * 世界视角六维上下文聚合查询
   */
  /**
   * 势力关系（TD-20260908-FACTIONREL·S3）——fetch 各势力 relationalFlags（开放多维标签·用名非ID）
   * TD-FACTIONREL-TL5：附 `past`（势力过去态摘要·factionQianlongService.getFactionPastDigest·读侧零写·可选键不形变）
   * @returns {Promise<Array>} [{ _id, name, relationalFlags, past? }]
   */
  static async _getFactionRel(gameId, saveId = null) {
    try {
      const factions = await models.Faction.find({ gameId }).select('_id name relationalFlags foundingTime hexagram isRogueCollective').lean();
      if (!factions.length) return factions;
      try {
        const { getFactionPastDigest } = require('./factionQianlongService');
        const digests = await getFactionPastDigest({ gameId, saveId });
        const byId = new Map(digests.map((d) => [d.factionId, d]));
        return factions.map((f) => ({ ...f, past: byId.get(String(f._id)) || null }));
      } catch (_) {
        return factions;   // digest 失败降级：关系行照常（宁缺勿破）
      }
    } catch (_) { return []; }
  }

  /**
   * 天下大势潜龙珠·过去态摘要（TD-FACTIONREL-TL2·读侧零写）
   * TD-FACTIONREL-TL5b（雷 2026-09-19 定音）：扩列 recentEvents——编辑器事件珠（source='qianlong_api'）进【天下大势】，
   *   TL-2「世界源流」有骨无肉收口。框架珠缺而事件珠有 ⇒ 返回 {originTag:'', epochTag:'', recentEvents:[...]} 而非 null
   *   （暗渊 N-1：有无判定下沉到渲染端扩判）。无事件珠 ⇒ recentEvents:[]（向后兼容·消费方仅装配点 `return { originTag, epochTag, recentEvents }`（原 :2549·今 :2476）+ 渲染点 promptAssembler）。
   * ★TL-8（2026-09-28）：增 `eventFleshLines`（事件珠**正文**·由近及远·≤2·每条截 160·与血脉行正文去重）——供渲染端「大事详述：」行。
   * ★TL-9（2026-09-28·乙案）：增 `trendLines`（骨架四层 `ageTag` 含「进行中」的血肉·**复用 flQ 结果内存筛·零额外查询**·
   *   按 `TREND_SELECT` 取层·每层 ≤1·合计 ≤TREND_MAX·每条 ≤TREND_TRUNC·与血脉行**全文**去重）——供渲染端「走势：」行。
   * @returns {Promise<{originTag:String, epochTag:String, recentEvents:Array<{summary:String, ageTag:String}>, fleshLines:Array<{ageTag:String, flesh:String}>, eventFleshLines:Array<{ageTag:String, flesh:String}>, trendLines:Array<{ageTag:String, flesh:String}>}|null>}
   */
  static async _getWorldPast(gameId, saveId = null) {
    try {
      const q = { gameId, ownerType: 'world', ownerId: 'world', qianlong: true, layerType: { $in: ['origin', 'epoch'] } };
      if (saveId) q.saveId = saveId;
      const beads = await models.ChronicleV2.find(q).select('layerType ageTag').lean();
      // ★TL-5b 编辑器事件珠（saveId 同口径带上·qianlong:true 与原框架珠查询同口径·空 summary 不进——渲染垃圾防线）
      //   source 判据对偶（§六 旁注）：qianlong_framework=产出层骨架珠（上查询）/ qianlong_api=编辑器作者笔珠（本查询）
      const evQ = { gameId, ownerType: 'world', ownerId: 'world', source: 'qianlong_api', qianlong: true, summary: { $exists: true, $ne: '' } };
      if (saveId) evQ.saveId = saveId;
      // ★TL-8：`flesh` 必须进投影——白名单家族（写侧八段/物化/同步/读侧 GET 投影/digest 投影）第五例：
      //   .select 是 mongoose 的**读侧白名单**，不取=读不回（frame 里有 flesh≠查回来有 flesh）。
      //   limit 3→6 只为"取最近有血肉者"放宽取数面；近事条数语义由下方**循环内硬闸**（`recentEvents.length >= 3` ⇒ `break`）钉住（不随 limit 变）。
      //   ★T2A（2026-09-29）订正：改前该硬闸是句末 `.slice(0, 3)`；件一补同文去重时改为循环内硬闸（承重行换形·判例 ⑤-19）。
      const evBeads = await models.ChronicleV2.find(evQ).select('summary ageTag createdAt flesh spacetime').sort({ createdAt: -1 }).limit(6).lean();
      // ★★令 B P2-1（2026-10-22 雷定音 Q3/Q5）：world 近事也过 N-3 传播闸。
      //   · 有玩家场景 + 现在时刻 ⇒ 逐条 hasArrived；未到 ⇒ 不注入（等传播到位自动出现）。
      //   · **缺 sceneId 锚** ⇒ 不把“缺锚”硬编成即时（Q5）：只进观测台，不进近事/大事详述。
      //   · 无 saveId / 无 UserSave 读口 / 无玩家场景 ⇒ 保持旧行为（测试/全档观测面零回归）。
      const { toTotalYears } = require('../config/time-hierarchy');
      let gatedEvBeads = evBeads;
      let gateDropped = 0;
      let gateNoAnchor = 0;
      let gateChecked = 0;
      if (saveId && models.UserSave && typeof models.UserSave.findById === 'function') {
        try {
          const saveDoc = await models.UserSave.findById(saveId)
            .select('data.worldState.currentLocation data.worldState.gameTime').lean();
          const playerSceneId = saveDoc?.data?.worldState?.currentLocation || null;
          const nowTotal = toTotalYears(saveDoc?.data?.worldState?.gameTime || {});
          if (playerSceneId && Number.isFinite(nowTotal)) {
            const propagationService = require('./propagationService');
            const arrivedBeads = [];
            for (const b of gatedEvBeads) {
              const eventSceneId = b?.spacetime?.sceneId || null;
              if (!eventSceneId) { gateNoAnchor += 1; continue; }   // Q5：缺锚不硬编即时
              gateChecked += 1;
              const arrived = await propagationService.hasArrived({
                gameId,
                eventSceneId,
                eventTimeTotal: toTotalYears(b?.spacetime || {}),
                playerSceneId,
                nowTotal
              });
              if (!arrived) { gateDropped += 1; continue; }
              arrivedBeads.push(b);
            }
            gatedEvBeads = arrivedBeads;
            try {
              const { probe } = require('../utils/probeLogger');
              probe('潜龙-传播闸', `档=${String(saveId).slice(-8)} 候选=${evBeads.length}`
                + ` 过闸=${arrivedBeads.length} 未到=${gateDropped} 缺锚=${gateNoAnchor} 检查=${gateChecked}`);
            } catch (_) { /* 埋点静默 */ }
          }
        } catch (gateErr) {
          // 读档/拓扑失败 ⇒ 不回退到“全放行”假装已到；保持 evBeads 原样，仅留痕（不阻塞主链）。
          try {
            const { probe } = require('../utils/probeLogger');
            probe('潜龙-传播闸-异常', `档=${String(saveId).slice(-8)} 保留旧口径 因=${gateErr.message}`);
          } catch (_) { /* 埋点静默 */ }
        }
      }
      // ★T2A（TD-20260929-READJUDGE **件一**·2026-09-29·判例 ④-43 + `INV-20260929-FACTIONEV §3.2`）：
      //   世界段「天下近事」行**补同文去重**——去重**挪到 `.map()` 之前**：`evBeads` 处的 `b.summary` 是
      //   **未截全文**（原文在手边 ⇒ `FACTIONEV §3.2`：**无需新增字段**）。判据取**全文**而**不是**渲染串：
      //   截断串会把"前 60 字相同、之后不同"的两条不同事件误判同文 ⇒ **静默丢一条**（④-43）。
      //   ⇒ 渲出的仍是 60 字（**渲染面零变化**）；改前逐字形态 = `.map(→slice(0,60)).filter(非空).slice(0,3)`（无去重）。
      //   ★与令 §二 的字面顺序（先去重后滤空）**在输出上等价**；此处**先判空**，以免空串污染 `seenEv`/`dropped`。
      const seenEv = new Set();
      const recentEvents = [];
      let recentDropped = 0;
      for (const b of gatedEvBeads) {
        const full = String(b.summary || '');
        if (!full) continue;                       // 空串兜底不进（查询已滤·防御双保险）
        if (seenEv.has(full)) { recentDropped += 1; continue; }   // ★同文去重（判据=全文·不是渲染串）
        seenEv.add(full);
        // ★TL-8（P1 阻断①）：限 3 条·与上方 limit(6) 解耦——近事语义「最近 3 条 summary 非空者」不随查询放宽而变。
        //   ★本行（循环内硬闸）是「近事恒 ≤3」的**承重行**（⑤-19 指名承重行）：改前由句末 `.slice(0, 3)` 承重，
        //     改后由本行承重 ⇒ 摘掉它，近事即从 3 条变最多 6 条（`qianlong-world.test.js ⑤①` `toHaveLength(3)` 必红）。
        //   ★另：**不是** `seenEv` 在守条数（它只管同文）——两者各钉各的（`≤6` 那条硬闸在 `promptAssembler.js:755`，那是**势力段**血脉行，勿混）。
        if (recentEvents.length >= 3) break;
        recentEvents.push({ summary: full.slice(0, 60), ageTag: b.ageTag || '' });
      }
      // ★`dropped` 留痕（照本仓先例 N66 `formatMemoryGalleryLines`·`INV-UNIFY §3.2`「dropped 必须留痕」·**不去数据**）：
      //   落点 = **条件针**（`dropped>0` 才落·「条件针·无态不记」）——★本函数返回体**不加键**：
      //   `:2694` 逐字记着该对象另有 **HTTP 消费方直返**（`routes/chronicle.js:1470`）⇒ 加键＝扩对外契约面，
      //   而本件的边界是"只补判据那一格、契约面逐字不动"。针文按纪律带**档标**。
      if (recentDropped > 0) {
        try {
          probe('潜龙-去重-近事', `档=${saveId || '全档'} 窗口=${evBeads.length} 渲出=${recentEvents.length} 去重丢=${recentDropped}`);
        } catch (_) { /* 埋点静默（不许成为故障源） */ }
      }
      let originTag = '', epochTag = '';
      for (const b of beads) {
        // ★2026-09-24（D-1 真库首验抓获）：originTag 与会级同判据——**优先「进行中」**；
        //   改前取首见 ⇒ B 案高层补全（元级全造 10 颗）后无序 find 恒返回「第1元」（源流退位 bug·
        //   此前凝缩期只有 1 颗元珠掩盖了它）。与会级判据同行同式（判例㉑）。
        if (b.layerType === 'origin' && ((b.ageTag || '').includes('进行中') || !originTag)) originTag = b.ageTag || '';
        if (b.layerType === 'epoch' && ((b.ageTag || '').includes('进行中') || !epochTag)) epochTag = b.ageTag || '';
      }
      // ★TL-7 world 侧血脉（2026-09-24·雷排批 D-1）：天下框架珠血肉进叙事——纪律跨 owner 同构
      //   （factionQianlongService ④ 先形：**有血肉的珠进·由远及近·同文去重·每条截 120·≤2**）。
      //   world 侧层域比 faction 多含 `origin`（元级断代史是天下血肉的头部——"大荒无初"从这里讲起）。
      //   ★TL-9 R1：`$in` **扩一位 `year`**——走势行候选层域含 `year`（见类头 `TREND_SOURCE_LAYERS`），
      //     而**本查询是唯一取回骨架血肉的通道**（A12 零额外查询）⇒ 候选层必须同时取回，否则 year 层"无通道"。
      const flQ = { gameId, ownerType: 'world', ownerId: 'world', qianlong: true, layerType: { $in: ['origin', 'epoch', 'cycle', 'era', 'year'] }, flesh: { $exists: true, $nin: ['', null] } };
      if (saveId) flQ.saveId = saveId;
      const flBeads = await models.ChronicleV2.find(flQ).select('layerType ageTag flesh spacetime').lean();
      // ★TL-9 R1：血脉行**层域不变**（仍 origin/epoch/cycle/era）——`flBeads` 已含 `year`（供走势行用），
      //   此处**显式排除** ⇒ 血脉行逐字不动（与走势行"是否纳入 year"解耦·两者各钉各的层域）。
      //   ★不依赖"`year` 的 `_t` 最大所以天然排在末尾"这种巧合（换个档/换个轴位就变）。
      const FLESH_LAYERS = ['origin', 'epoch', 'cycle', 'era'];
      const fleshLines = [];
      const seenFlesh = new Set();
      for (const b of flBeads) {
        if (!FLESH_LAYERS.includes(b.layerType)) continue;
        const fm = String(b.flesh || '').trim();
        if (!fm) continue;                          // 空串兜底不进（查询已滤·防御双保险）
        if (seenFlesh.has(fm)) continue;            // 同文去重（骨架语同文常见——重复进段=渲染垃圾）
        seenFlesh.add(fm);
        // `_fm`=全文（供 TL-8 与事件珠正文比对·比对须用未截全文·不应期后删）
        fleshLines.push({ ageTag: b.ageTag || '', flesh: fm.slice(0, 120), _fm: fm, _t: toTotalYears(b.spacetime || {}) });
      }
      fleshLines.sort((a, z) => a._t - z._t);       // 由远及近（从原点开天讲起）
      for (const x of fleshLines) delete x._t;
      if (fleshLines.length > 2) fleshLines.length = 2;   // ≤2（由远及近保前 2·与势力侧同口径）
      // ★TL-8 天下大事血肉进叙事（乙案·雷 2026-09-28 定音）：编辑器事件珠（source='qianlong_api'）的**正文**
      //   进【天下大势】段（渲染端「大事详述：」行）。与血脉行对偶而**顺序相反**——本行**由近及远**：血脉讲"从哪来"，
      //   详述讲"最近发生了什么"（evBeads 已是 createdAt:-1，免再排序）。
      //   规则：flesh 非空非空白者进 · 同文去重 · ≤2 · 每条截 160（digest 截 + 渲染再截=双保险）。
      //   ★去重落点（P1 勘·D11）：**不可**复用上方 `seenFlesh`——它在 ≤2 截断（上一行）**之前**填充，
      //   复用会让"被血脉行让位掉"的正文在详述侧**连坐去重**⇒该文字整段彻底消失（静默丢内容）。
      //   故在此（截断完成之后）按**血脉行最终留下的正文**重建判定依据。
      //   ★判据取**全文**（下 `keptFull`）而非渲染串——两步，缺一即静默失守：
      //     ① 渲染串先筛（快路·覆盖绝大多数真同文）；
      //     ② 命中的再比**全文**：血脉行 `:2500` 已截 120 ⇒ 两条"前 120 字相同、之后不同"的**不同**血肉
      //        会被渲染串误判成同文（正文静默丢一条）；反过来"全文相同但渲染串不同"（一条 200 字、
      //        一条恰好 120 字）又会漏判。故判定式 = `血脉全文 === fm`，与视图长短无关。
      //   ⚠它守的是一行极易被"简化"回去的代码：谁把判定改回 `x.flesh`（渲染串），
      //     anchor W15(a)（区分"用原文比对"/"用渲染串比对"）即红——见 `tests/world-past-flesh.test.js`。
      //   判定依据**不是一个静态集·而是随事件珠逐步长大的一份"全文"清单**：
      //     血脉行全文（起点）＋ **已进详述行的事件珠全文**（`keptFull.push`）。
      //   ★P3-G7 修（真缺陷·已实测复现）：初版**只 push 渲染串** ⇒ 第一合取项永不含事件侧自身，
      //     第二合取项 `keptFull.includes(fm)` 又只认血脉行 ⇒ **事件侧自身同文去重完全失效**
      //     （同档两条 49 字逐字相同的事件珠**双双进段**·违反令 §2.2 规则①与 A1「同文只进一次」）。
      //   `keptRendered` 的诚实身份 = **快路（prefix 预筛）**，不是判定的替代品：
      //     血脉 `:2500` 已截 120 ⇒ `keptRendered` 里的值恒等于各血脉全文的前 120 字
      //     ⇒ 它只是"前 120 字都不同就一定不同"的免费早期否决；**判定的真身始终是 `keptFull.includes(fm)`**。
      const keptRendered = new Set(fleshLines.map((x) => x.flesh));   // 快路（prefix 预筛）
      const keptFull = fleshLines.map((x) => x._fm);                  // ★判定真身（全文清单·会随事件珠长大）

      // ★`_fm` 仅用于比对·不得外泄（返回体形状不变）。★TL-9：其**唯一消费者已不止事件珠**——
      //   下一行的走势选取亦读 `keptFull`（全文）⇒ 本行 `delete` 必须**早于**两者（勿上移）。
      for (const x of fleshLines) delete x._fm;

      // ★TL-9 骨架走势（乙案·雷 2026-09-28 定音）：「走势：」行的 digest 侧选取——血脉讲"我们从哪来"，
      //   走势讲"如今往哪走"（骨架的**进行中断面**·不同于近事/详述讲的"最近发生了什么"）。
      //   ★零额外查询（A12 源码钉）：**复用上方 `flBeads`**——`flQ` 投影逐字已含 `layerType ageTag flesh spacetime`
      //     （=本函数内**唯一**骨架血肉查询·`$in` 含 `year`）⇒ 筛「进行中」所需字段本来就在，**本函数内不得再出现第二处骨架血肉 `find`**。
      //   ★落点（A10·P1 D7 锁位）：**必须**在 `delete _fm`（上一行）**之后**、`eventFleshLines` 构建（下一行）**之前**——
      //     ① 用**此刻的** `keptFull` 做"与血脉行全文比对"（血脉行 `:2534` 已截 120 ⇒ 渲染串不足以判定·
      //        必须用全文·TL-8 判例 ④-43/W15）；此刻 `keptFull` 仍**纯是血脉行全文**。
      //     ② ★**不得**落在下方事件珠循环**之后**（等价于串用事件珠域的 `keptFull`）——那会变成
      //        "与事件珠也去重"⇒**跨域连坐去重**：一条与某事件珠同文的走势会被整条吞掉（超出本行定义域）。
      //   ★缺层退化（A11）：某层无「进行中」⇒ 跳过该层（不报错·**不补空串**）；只有 1 条 ⇒ 取 1 条；
      //     0 条 ⇒ `trendLines=[]` ⇒ 渲染侧整行不出（诚实空态）。
      const trendLines = [];
      const trendSeen = new Set();                 // trendLines **自身**同文去重（与血脉行去重是两道独立闸）
      // ★选取规则 = **显式层表查表**（R1 改·见类头 `TREND_PICK` 常量区「怎么调·调了会怎样」）：
      //   `TREND_SELECT` 只做**一次查表**——`TREND_PICK[TREND_SELECT]` 即"取哪两层"。
      //   ★为什么不用"首/尾·最高两层"的位置式：纳入 `year` 后"尾"会飘成 `year`（把 `era/世` 挤掉）——
      //     显式层表**语义不飘**，且加一条新案＝在常量表里加一行（不动本处代码）。
      //   未知 `TREND_SELECT` ⇒ 回落 `origin_era`（默认案·不抛错·不静默取空）。
      const tPick = ChronicleQueryEngineV2.TREND_PICK[ChronicleQueryEngineV2.TREND_SELECT]
        || ChronicleQueryEngineV2.TREND_PICK.origin_era;
      for (const layer of tPick) {
        if (trendLines.length >= ChronicleQueryEngineV2.TREND_MAX) break;
        // 每层 ≤1 条：同层多条「进行中」时取**最先见到**者（无额外排序口径·真档每层恰 1 条）
        const b = flBeads.find((x) => x.layerType === layer
          && String(x.ageTag || '').includes(ChronicleQueryEngineV2.TREND_FILTER)
          && String(x.flesh || '').trim());
        if (!b) continue;                          // 缺层/该层无进行中 ⇒ 跳过（不补空串·A11）
        const fm = String(b.flesh || '').trim();
        if (trendSeen.has(fm)) continue;           // 走势自身同文去重
        if (keptFull.includes(fm)) continue;       // ★与血脉行**全文**比对（非截断串·TL-8 判例 ④-43）
        trendSeen.add(fm);
        // ★走势选出的文字进"已渲清单" ⇒ 事件珠（下方循环）不会把**同一段文字**再渲进「大事详述：」
        //   （守 TL-8 §2.2①"同一段文字不得在同一段里出现两次"）。
        //   ★两件套与血脉行/事件珠**同式**：`keptFull`（全文·判定真身）+ `keptRendered`（120 字 prefix·快路）。
        //     只登记 `keptFull` 会漏（事件侧的快路先否 ⇒ 走不到全文核对）⇒ 同文会在走势行与详述行**各出一次**。
        //     ★走势**自身**的去重（上一行 `keptFull.includes`）不看快路 ⇒ A10「不受事件珠/快路影响」成立。
        //     ⚠快路登记只在"事件侧单向否决"这一层生效：前 120 相同而全文不同者，仍会被全文核对判为**不同**
        //       （下方 `&& keptFull.includes(fm)` 是合取）⇒ **不会过杀**（与血脉行的 120 字快路同纪律）。
        keptFull.push(fm);
        keptRendered.add(fm.slice(0, 120));
        trendLines.push({ ageTag: b.ageTag || '', flesh: fm.slice(0, ChronicleQueryEngineV2.TREND_TRUNC) });
      }

      const eventFleshLines = [];
      for (const b of gatedEvBeads) {
        const fm = String(b.flesh || '').trim();
        if (!fm) continue;                 // 空/纯空白血肉不进（渲染垃圾防线·与 flQ 同式）
        // ② 去重（同一段文字不得在一段里出现两次）：快路先否 ⇒ 命中者再与「血脉行 + 已选事件珠」比**全文**
        if (keptRendered.has(fm.slice(0, 120)) && keptFull.includes(fm)) continue;
        keptRendered.add(fm.slice(0, 120));   // 快路同步生长（覆盖短同文）
        keptFull.push(fm);                    // ★① 事件侧自身去重：让后续事件珠能与**已进详述行的事件珠**比对
        eventFleshLines.push({ ageTag: b.ageTag || '', flesh: fm.slice(0, 160) });
        if (eventFleshLines.length >= 2) break;   // ≤2（由近及远保最近 2·token 卫生）
      }
      // 全空才静默（TL-5b 收窄口径延展·★TL-8 扩一位：框架+事件+血肉全空才 null——
      //   只写血肉的档血脉行仍出；只有详情血肉的档亦不得被判成空）
      //   ★TL-9 不扩该判据（P1 Q5 判"逻辑不可达"）：`trendLines ⊆ flBeads` 且走势要求 flesh 非空
      //     ⇒ 有走势必有血脉行（`fleshLines.length ≥ 1`）⇒ 加 `!trendLines.length` **永不单独改变判定**；
      //     写它＝一段永不生效的分支＝假兑现（判例 ⑤-19）。故此处**明写不动**。
      if (!originTag && !epochTag && !recentEvents.length && !fleshLines.length && !eventFleshLines.length) return null;
      // eventFleshLines / trendLines = 可选键（空数组·旧消费方零感知；另有 HTTP 消费方 routes/chronicle.js:1470 context/world 直返·加性键）
      return { originTag, epochTag, recentEvents, fleshLines, eventFleshLines, trendLines };
    } catch (_) { return null; }
  }

  static async queryWorldContext({ gameId, saveId, currentTime, includeEmptyPeriods = false }) {
    const startTime = Date.now();
    const degradedLayers = [];

    try {
      const [
        immediateResult,
        recentDaysResult,
        monthLogResult,
        yearLogResult,
        essenceResult,
        experiencesResult,
        celestialHistory,
        trends
      ] = await Promise.all([
        this.queryWorldImmediate({ gameId, saveId, currentTime, includeEmptyPeriods }),
        this.queryWorldRecentDays({ gameId, saveId, currentTime }),
        this.queryWorldMonthLog({ gameId, saveId, currentTime }),
        this.queryWorldYearLog({ gameId, saveId, currentTime }),
        this.queryWorldEssence({ gameId, saveId }),
        this.queryWorldExperiences({ gameId, saveId }),
        this.queryWorldCelestialHistory({ gameId, saveId }),
        this.queryWorldTrends({ gameId, saveId, currentTime })
      ]);

      if (recentDaysResult.degraded) degradedLayers.push('recentDays');
      if (monthLogResult.degraded) degradedLayers.push('monthLog');
      if (yearLogResult.degraded) degradedLayers.push('yearLog');

      // 当前天象（非阻塞）
      let currentCelestial = null;
      try {
        currentCelestial = await this._queryCurrentCelestial(gameId, saveId, currentTime);
      } catch (ce) {
        Logger.warn('[ChronicleQueryEngineV2] 世界视角天象查询失败（非阻塞）:', ce.message);
      }

      const emptyPeriodCount = immediateResult.filter(b => b.metadata?._emptyPeriod).length;
      const celestialChangeCount = immediateResult.filter(b => b.eventType === 'celestial_change').length;

      const result = {
        immediate: {
          data: immediateResult,
          count: immediateResult.length,
          hasCelestialChange: immediateResult.some(b => b.eventType === 'celestial_change')
        },
        recentDays: {
          data: recentDaysResult.data,
          degraded: recentDaysResult.degraded,
          degradedFrom: recentDaysResult.degradedFrom || null,
          emptyPeriodRatio: immediateResult.length > 0 ? emptyPeriodCount / immediateResult.length : 0
        },
        monthLog: {
          data: monthLogResult.data,
          degraded: monthLogResult.degraded,
          celestialChangeNodes: monthLogResult.data[0]?.metadata?._celestialChangeNodes || []
        },
        yearLog: {
          data: yearLogResult.data,
          degraded: yearLogResult.degraded,
          annualCelestialChanges: yearLogResult.data[0]?.metadata?._annualCelestialChanges || []
        },
        essence: {
          data: essenceResult,
          count: essenceResult.length
        },
        experiences: {
          data: experiencesResult,
          count: experiencesResult.length
        },
        celestial: {
          current: currentCelestial,
          history: celestialHistory,
          changeCount: celestialHistory.length
        },
        trends,
        // TD-20260908-FACTIONREL（S3·势力关系进叙事·独立【势力局势】段·简明·用名非ID）：各势力 relationalFlags
        // TD-FACTIONREL-TL5：saveId 透传（势力过去态摘要按档取·无档退化全档）
        factionRel: await this._getFactionRel(gameId, saveId),
        // TD-FACTIONREL-TL2：世界过去态（天下大势潜龙珠摘要·无珠 null 静默）
        worldPast: await this._getWorldPast(gameId, saveId),
        _meta: {
          degradedLayers,
          emptyPeriodCount,
          celestialChangeCount,
          queryTimeMs: Date.now() - startTime
        }
      };

      Logger.info(`[ChronicleQueryEngineV2] queryWorldContext: gameId=${gameId}, saveId=${saveId}, degraded=${degradedLayers.join(',') || 'none'}, timeMs=${result._meta.queryTimeMs}`);
      return result;
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryWorldContext 查询失败:', error);
      // 增强诊断：记录完整错误对象和上下文
      Logger.error('[ChronicleQueryEngineV2] 诊断详情:', {
        errorName: error?.name || 'Unknown',
        errorMessage: error?.message || String(error),
        errorCode: error?.code || null,
        errorStack: error?.stack?.substring(0, 2000) || 'no stack',
        gameId: gameId || 'undefined',
        saveId: saveId || 'undefined',
        currentTime: currentTime ? { year: currentTime.year, month: currentTime.month, day: currentTime.day, hour: currentTime.hour } : 'undefined',
        degradedLayers: degradedLayers,
        queryTimeMs: Date.now() - startTime
      });
      return {
        immediate: { data: [], count: 0, hasCelestialChange: false },
        recentDays: { data: [], degraded: false, degradedFrom: null, emptyPeriodRatio: 0 },
        monthLog: { data: [], degraded: false, celestialChangeNodes: [] },
        yearLog: { data: [], degraded: false, annualCelestialChanges: [] },
        essence: { data: [], count: 0 },
        experiences: { data: [], count: 0 },
        celestial: { current: null, history: [], changeCount: 0 },
        trends: { year: currentTime?.year || 1, dominantHexagram: '未知', dominantElement: '未知', totalEvents: 0, celestialChanges: 0, factionChanges: 0 },
        _meta: {
          degradedLayers: ['immediate', 'recentDays', 'monthLog', 'yearLog', 'essence', 'experiences'],
          emptyPeriodCount: 0,
          celestialChangeCount: 0,
          queryTimeMs: Date.now() - startTime,
          error: error.message
        }
      };
    }
  }

  // ═══════════════════════════════════════════════════════════
  // 玩家视角六维上下文（PLAYER-PERSPECTIVE v1.0）
  // ═══════════════════════════════════════════════════════════

  /**
   * 玩家行为六维上下文查询（轻量版）
   * 对齐 queryWorldContext 的接口风格
   *
   * 六维定义（玩家视角）：
   * - immediate: 最近辰级玩家行为记录
   * - recentDays: 最近日级玩家行为摘要
   * - acquiredObservation: 后天观法状态（玩家视角独有）
   */
  static async queryPlayerContext({ gameId, saveId, currentTime }) {
    const startTime = Date.now();

    try {
      const [immediateResult, recentDaysResult] = await Promise.all([
        this.queryPlayerImmediate({ gameId, saveId, currentTime }),
        this.queryPlayerRecentDays({ gameId, saveId, currentTime })
      ]);

      // 获取玩家后天观法状态
      let acquiredObservation = null;
      let changeCount = 0;
      try {
        const AcquiredObservationTracker = require('./acquiredObservationTracker');
        acquiredObservation = await AcquiredObservationTracker.getCurrentState(saveId);
        changeCount = acquiredObservation?.trajectory?.length || 0;
      } catch (e) {
        Logger.warn('[ChronicleQueryEngineV2] 玩家后天观法状态获取失败:', e.message);
      }

      const result = {
        immediate: {
          data: immediateResult,
          count: immediateResult.length
        },
        recentDays: recentDaysResult,
        acquiredObservation: {
          current: acquiredObservation,
          changeCount
        },
        _meta: {
          queryTimeMs: Date.now() - startTime
        }
      };

      Logger.info(`[ChronicleQueryEngineV2] queryPlayerContext: gameId=${gameId}, saveId=${saveId}, immediate=${result.immediate.count}, timeMs=${result._meta.queryTimeMs}`);
      return result;
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryPlayerContext 查询失败:', error);
      return {
        immediate: { data: [], count: 0 },
        recentDays: { data: [], degraded: false },
        acquiredObservation: { current: null, changeCount: 0 },
        _meta: {
          queryTimeMs: Date.now() - startTime,
          error: error.message
        }
      };
    }
  }

  /**
   * L1 辰级：最近玩家行为记录
   */
  static async queryPlayerImmediate({ gameId, saveId, currentTime, limit = 10 }) {
    const conditions = {
      gameId, saveId,
      ownerType: 'player'
    };

    if (!includeEmptyPeriods) {
      conditions.$or = [
        { eventType: { $ne: 'empty_period' } },
        { eventType: { $exists: false } }
      ];
    }

    const beads = await models.ChronicleV2.find(conditions)
      .sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1 })
      .limit(limit)
      .lean();

    return beads;
  }

  /**
   * L2 日级：近日玩家行为摘要
   */
  static async queryPlayerRecentDays({ gameId, saveId, currentTime, limit = 3 }) {
    const dayBeads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'player',
      layer: 2,
      layerType: 'day'
    }).sort({ 'spacetime.day': -1 }).limit(limit).lean();

    if (dayBeads.length >= limit) {
      return { data: dayBeads, degraded: false };
    }

    // 降级：聚合L1辰级珠子生成日摘要
    const needDays = limit - dayBeads.length;
    const startDay = Math.max(1, currentTime.day - needDays + 1);
    const hoursPerDay = this.DEFAULT_CALENDAR.timeUnits.hour.hoursPerDay;

    const hourBeads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'player',
      layer: 1,
      'spacetime.day': { $gte: startDay }
    }).sort({ 'spacetime.day': -1, 'spacetime.hour': -1 })
      .limit(needDays * hoursPerDay * 2)
      .lean();

    const dayGroups = this._groupByDay(hourBeads);
    const degradedDays = Object.entries(dayGroups).map(([day, beads]) => {
      const normalBeads = beads.filter(b => !b.metadata?._emptyPeriod);
      const emptyBeads = beads.filter(b => b.metadata?._emptyPeriod);

      return {
        layer: 2,
        layerType: 'day',
        spacetime: { year: currentTime.year, month: currentTime.month, day: parseInt(day) },
        summary: this._generateWorldDaySummary(normalBeads, emptyBeads, [], []),
        metadata: {
          _degraded: true,
          _degradedFrom: 'L1',
          _sourceBeads: beads.map(b => b.entryId),
          _emptyPeriodCount: emptyBeads.length
        }
      };
    });

    return {
      data: [...dayBeads, ...degradedDays].slice(0, limit),
      degraded: degradedDays.length > 0
    };
  }

  /**
   * L1 辰级：最近世界事件（最近2时辰）
   */
  static async queryWorldImmediate({ gameId, saveId, currentTime, limit = 10, includeEmptyPeriods = false }) {
    const conditions = {
      gameId, saveId,
      ownerType: 'world',
      layer: 1,
      layerType: 'hour',
      'spacetime.year': currentTime.year,
      'spacetime.month': currentTime.month,
      'spacetime.day': currentTime.day,
      'spacetime.hour': { $gte: Math.max(0, currentTime.hour - 2) }
    };

    if (!includeEmptyPeriods) {
      conditions['metadata._emptyPeriod'] = { $ne: true };
    }

    const beads = await models.ChronicleV2.find(conditions)
      .sort({ 'spacetime.hour': -1 })
      .limit(limit)
      .lean();

    return beads;
  }

  /**
   * L2 日级：近日世界摘要
   */
  static async queryWorldRecentDays({ gameId, saveId, currentTime, limit = 3 }) {
    const dayBeads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'world',
      layer: 2,
      layerType: 'day'
    }).sort({ 'spacetime.day': -1 }).limit(limit).lean();

    if (dayBeads.length >= limit) {
      return { data: dayBeads, degraded: false };
    }

    // 降级：聚合L1辰级珠子生成日摘要
    const needDays = limit - dayBeads.length;
    const startDay = Math.max(1, currentTime.day - needDays + 1);

    const hoursPerDay = this.DEFAULT_CALENDAR?.timeUnits?.hour?.hoursPerDay || 12;
    const hourBeads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'world',
      layer: 1,
      'spacetime.day': { $gte: startDay }
    }).sort({ 'spacetime.day': -1, 'spacetime.hour': -1 })
      .limit(needDays * hoursPerDay * 2)
      .lean();

    const dayGroups = this._groupByDay(hourBeads);
    const degradedDays = Object.entries(dayGroups).map(([day, beads]) => {
      const normalBeads = beads.filter(b => !b.metadata?._emptyPeriod);
      const emptyBeads = beads.filter(b => b.metadata?._emptyPeriod);
      const celestialChanges = beads.filter(b => b.eventType === 'celestial_change');
      const factionChanges = beads.filter(b => b.metadata?._factionChange);

      return {
        layer: 2,
        layerType: 'day',
        spacetime: { year: currentTime.year, month: currentTime.month, day: parseInt(day) },
        summary: this._generateWorldDaySummary(normalBeads, emptyBeads, celestialChanges, factionChanges),
        metadata: {
          _degraded: true,
          _degradedFrom: 'L1',
          _sourceBeads: beads.map(b => b.entryId),
          _emptyPeriodCount: emptyBeads.length,
          _celestialChangeCount: celestialChanges.length,
          _factionChangeCount: factionChanges.length
        }
      };
    });

    return {
      data: [...dayBeads, ...degradedDays].slice(0, limit),
      degraded: true,
      degradedFrom: 'L1'
    };
  }

  /**
   * L3 月级：当月世界志
   */
  static async queryWorldMonthLog({ gameId, saveId, currentTime }) {
    const monthBeads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'world',
      layer: 3,
      layerType: 'month',
      'spacetime.year': currentTime.year,
      'spacetime.month': currentTime.month
    }).lean();

    if (monthBeads.length > 0) {
      probe('P3-消费-月珠', `当月真珠命中: ${currentTime.year}年${currentTime.month}月 ×${monthBeads.length}`);
      return { data: monthBeads, degraded: false };
    }

    // 观外 P3 消费修复（2026-08-18 消费暗卫必修）：跨月触发产出的世界月珠
    // spacetime 标「刚完结的上月」——当月无真珠时回退「最近已完结月」真珠，
    // 否则真月珠对本通路结构性不可达（时间只进不退，当月永不等于上月）。
    const prevMonthBeads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'world',
      layer: 3,
      layerType: 'month',
      $or: [
        { 'spacetime.year': { $lt: currentTime.year } },
        { 'spacetime.year': currentTime.year, 'spacetime.month': { $lt: currentTime.month } }
      ]
    })
      .sort([['spacetime.year', -1], ['spacetime.month', -1]])
      .limit(1)
      .lean();

    if (prevMonthBeads.length > 0) {
      probe('P3-消费-月珠', `最近已完结月回退命中: ${prevMonthBeads[0].spacetime?.year}年${prevMonthBeads[0].spacetime?.month}月珠（当前 ${currentTime.year}年${currentTime.month}月）| ${prevMonthBeads[0].entryId}`);
      return { data: prevMonthBeads, degraded: false, recentMonth: true };
    }

    // 降级：聚合L2日级
    const dayBeads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'world',
      layer: 2,
      'spacetime.year': currentTime.year,
      'spacetime.month': currentTime.month
    }).lean();

    const celestialChangeNodes = dayBeads.filter(b =>
      b.metadata?._celestialChangeCount > 0
    );

    const degradedMonth = {
      layer: 3,
      layerType: 'month',
      spacetime: { ...currentTime },
      summary: this._generateWorldMonthSummary(dayBeads, celestialChangeNodes),
      metadata: {
        _degraded: true,
        _degradedFrom: 'L2',
        _celestialChangeNodes: celestialChangeNodes.map(b => ({
          day: b.spacetime.day,
          changes: b.metadata._celestialChangeCount
        }))
      }
    };

    return { data: [degradedMonth], degraded: true, degradedFrom: 'L2' };
  }

  /**
   * L4 年级：当年世界表
   */
  static async queryWorldYearLog({ gameId, saveId, currentTime }) {
    const yearBeads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'world',
      layer: 4,
      layerType: 'year',
      'spacetime.year': currentTime.year
    }).lean();

    if (yearBeads.length > 0) {
      probe('消费-年珠', `当年命中: ${currentTime.year}年 ×${yearBeads.length} | ${(yearBeads[0].summary || '').slice(0, 50)}`);
      return { data: yearBeads, degraded: false };
    }
    probe('消费-年珠', `当年无年珠 → 回退 L3 聚合 (${currentTime.year}年)`);

    // 降级：聚合L3月级
    const monthBeads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'world',
      layer: 3,
      'spacetime.year': currentTime.year
    }).lean();

    const degradedYear = {
      layer: 4,
      layerType: 'year',
      spacetime: { ...currentTime },
      summary: this._generateWorldYearSummary(monthBeads),
      metadata: {
        _degraded: true,
        _degradedFrom: 'L3',
        _annualCelestialChanges: this._extractAnnualCelestialChanges(monthBeads)
      }
    };

    return { data: [degradedYear], degraded: true, degradedFrom: 'L3' };
  }

  /**
   * 核心世界事件
   */
  static async queryWorldEssence({ gameId, saveId, limit = 3 }) {
    const conditions = {
      gameId, saveId,
      ownerType: 'world',
      $or: [
        { 'experienceMeta.impactScore': { $gte: 0.7 } },
        { eventType: 'celestial_change' },
        { eventType: 'catastrophe' },
        { 'metadata._celestialChange': true }
      ]
    };

    return models.ChronicleV2.find(conditions)
      .sort({ 'experienceMeta.impactScore': -1 })
      .limit(limit)
      .lean();
  }

  /**
   * 高情感冲击世界事件
   */
  static async queryWorldExperiences({ gameId, saveId, limit = 5 }) {
    return models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'world',
      'experienceMeta.impactScore': { $gte: 0.5 }
    })
    .sort({ 'experienceMeta.isCoreMoment': -1, 'experienceMeta.impactScore': -1 })
    .limit(limit)
    .lean();
  }

  /**
   * 天象变迁链
   */
  static async queryWorldCelestialHistory({ gameId, saveId, limit = 10 }) {
    const celestialBeads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'world',
      eventType: 'celestial_change'
    }).sort({
      'spacetime.year': -1,
      'spacetime.month': -1,
      'spacetime.day': -1,
      'spacetime.hour': -1
    }).limit(limit).lean();

    return celestialBeads.map(b => ({
      entryId: b.entryId,
      spacetime: b.spacetime,
      celestial: b.celestial,
      summary: b.summary,
      trigger: b.metadata?.trigger || 'trigram'
    }));
  }

  /**
   * 趋势洞察
   */
  static async queryWorldTrends({ gameId, saveId, currentTime }) {
    const yearBeads = await models.ChronicleV2.find({
      gameId, saveId,
      ownerType: 'world',
      'spacetime.year': currentTime.year
    }).lean();

    const hexagramDistribution = {};
    const elementDistribution = {};
    const weatherDistribution = {};

    for (const bead of yearBeads) {
      if (bead.celestial?.composite?.hexagram) {
        const h = bead.celestial.composite.hexagram;
        hexagramDistribution[h] = (hexagramDistribution[h] || 0) + 1;
      }
      if (bead.celestial?.composite?.element) {
        const e = bead.celestial.composite.element;
        elementDistribution[e] = (elementDistribution[e] || 0) + 1;
      }
      if (bead.celestial?.layers?.day?.weatherCode) {
        const w = bead.celestial.layers.day.weatherCode;
        weatherDistribution[w] = (weatherDistribution[w] || 0) + 1;
      }
    }

    const dominantHexagram = Object.entries(hexagramDistribution).sort((a, b) => b[1] - a[1])[0]?.[0] || '未知';
    const dominantElement = Object.entries(elementDistribution).sort((a, b) => b[1] - a[1])[0]?.[0] || '未知';
    const dominantWeather = Object.entries(weatherDistribution).sort((a, b) => b[1] - a[1])[0]?.[0] || '未知';

    return {
      year: currentTime.year,
      hexagramDistribution,
      elementDistribution,
      weatherDistribution,
      dominantHexagram,
      dominantElement,
      dominantWeather,
      totalEvents: yearBeads.length,
      celestialChanges: yearBeads.filter(b => b.eventType === 'celestial_change').length,
      factionChanges: yearBeads.filter(b => b.metadata?._factionChange).length
    };
  }

  /**
   * 降级日摘要生成（世界视角）
   */
  static _generateWorldDaySummary(normalBeads, emptyBeads, celestialChanges, factionChanges) {
    const parts = [];

    if (celestialChanges.length > 0) {
      const c = celestialChanges[0];
      parts.push(`今日天象：${c.celestial?.composite?.hexagram || '异变'}，${c.celestial?.composite?.atmosphere || '气场异动'}`);
    }

    if (factionChanges.length > 0) {
      parts.push('今日势力格局变动');
    }

    const sortedNormals = [...normalBeads].sort((a, b) =>
      (b.experienceMeta?.impactScore || 0) - (a.experienceMeta?.impactScore || 0)
    );
    if (sortedNormals.length > 0) {
      const summaries = sortedNormals.slice(0, 2).map(b => b.summary).filter(Boolean);
      if (summaries.length > 0) parts.push(summaries.join('；'));
    }

    if (emptyBeads.length > 0 && sortedNormals.length > 0) {
      parts.push(`余${emptyBeads.length}时辰静穆`);
    }

    if (parts.length === 0) {
      return '是日，天地静穆，万象寂然';
    }
    return parts.join('，') + '。';
  }

  /**
   * 降级月摘要生成（世界视角）
   */
  static _generateWorldMonthSummary(dayBeads, celestialChangeNodes) {
    const parts = [];

    if (celestialChangeNodes.length > 0) {
      parts.push(`本月天象异动${celestialChangeNodes.length}次`);
    }

    const activeDays = dayBeads.filter(b => !b.metadata?._degraded && !b.metadata?._emptyPeriod);
    if (activeDays.length > 0) {
      const dayStr = activeDays.slice(0, 3).map(b => `${b.spacetime.day}日`).join('、');
      parts.push(`${dayStr}有大事`);
    }

    const silentDays = dayBeads.filter(b => b.metadata?._emptyPeriod);
    if (silentDays.length > 0 && activeDays.length > 0) {
      parts.push(`余日静穆`);
    }

    if (parts.length === 0) {
      return '本月天地静穆，大势未变';
    }
    return parts.join('，') + '。';
  }

  /**
   * 降级年摘要生成（世界视角）
   */
  static _generateWorldYearSummary(monthBeads) {
    const parts = [];

    const celestialChanges = monthBeads.filter(b => b.metadata?._celestialChangeCount > 0);
    if (celestialChanges.length > 0) {
      parts.push(`是年，天象异动${celestialChanges.length}次`);
    }

    const activeMonths = monthBeads.filter(b => !b.metadata?._degraded);
    if (activeMonths.length > 0) {
      parts.push(`${activeMonths.length}月有大事`);
    }

    if (parts.length === 0) {
      return '是年，天地静穆，大势未变';
    }
    return parts.join('，') + '。';
  }

  /**
   * 提取年度天象变化总览
   */
  static _extractAnnualCelestialChanges(monthBeads) {
    const changes = [];
    for (const bead of monthBeads) {
      if (bead.metadata?._celestialChangeNodes?.length > 0) {
        changes.push(...bead.metadata._celestialChangeNodes);
      }
    }
    return changes;
  }

  // ═══════════════════════════════════════════════════════════
  // TD-P6B：冷层下钻召回
  // ═══════════════════════════════════════════════════════════

  /**
   * 下钻召回 — 按 beadId 查找珠子，返回完整原始文本（flesh.rawText）
   *
   * 使用场景：
   *   - 角色独白检测到"强烈感应" → 召回相关辰珠的原始对话
   *   - 剧本师检测到跨角色错卦 → 召回场景原始氛围
   *
   * 不限 layerStatus——冷热层珠子均可召回（未凝练的热层珠子同样需要原始帧）。
   *
   * @param {Object} params
   * @param {String} params.gameId / saveId / beadId
   * @returns {Object|null} { entryId, rawText, spacetime, yaoProfile, layerStatus }
   */
  static async queryDrillDown({ gameId, saveId, beadId }) {
    try {
      // beadId 兼容 entryId 与 ObjectId 两种格式：
      // 仅当为合法 ObjectId 时才加入 _id 条件，避免 Mongoose CastError
      const mongoose = require('mongoose');
      const idConditions = [{ entryId: beadId }];
      if (mongoose.Types.ObjectId.isValid(beadId)) {
        idConditions.push({ _id: beadId });
      }

      const bead = await models.ChronicleV2.findOne({
        gameId, saveId,
        $or: idConditions
      })
        .select('entryId spacetime yaoProfile flesh beadManifest.flesh')
        .lean();

      if (!bead) return null;

      // FadeMem 回写（TD-P1A）：下钻命中
      // ★BATCH F-2：本方法入参无游戏时间 ⇒ 传 `saveId` 由存档取 gameTime（仍**只取游戏时间**）
      this._recordFadeMemAccess([bead], { saveId });

      return {
        entryId: bead.entryId,
        rawText: bead.beadManifest?.flesh?.rawText || bead.flesh || '',
        spacetime: bead.spacetime,
        yaoProfile: bead.yaoProfile,
        layerStatus: bead.beadManifest?.flesh?.layerStatus || 'hot'
      };
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryDrillDown 查询失败:', error);
      return null;
    }
  }

  /**
   * 批量下钻 — 按凝练珠子的 condensedFrom 列表，召回所有源辰珠
   *
   * @param {Object} params
   * @param {String} params.gameId / saveId
   * @param {Object} params.condensedBead — 凝练珠子（含 condensedFrom 数组）
   * @returns {Array} 源辰珠的 rawText 列表（按 spacetime.hour 时间顺序）
   */
  static async queryDrillDownBatch({ gameId, saveId, condensedBead }) {
    try {
      if (!condensedBead?.condensedFrom?.length) return [];

      const sourceBeads = await models.ChronicleV2.find({
        gameId, saveId,
        entryId: { $in: condensedBead.condensedFrom }
      })
        .select('entryId beadManifest.flesh.rawText beadManifest.flesh.layerStatus flesh spacetime yaoProfile')
        .sort({ 'spacetime.hour': 1 })
        .lean();

      // FadeMem 回写（TD-P1A）：批量下钻命中
      // ★BATCH F-2：同 queryDrillDown ⇒ 由 `saveId` 取游戏时间作回忆锚
      this._recordFadeMemAccess(sourceBeads, { saveId });

      return sourceBeads.map(b => ({
        entryId: b.entryId,
        rawText: b.beadManifest?.flesh?.rawText || b.flesh || '',
        spacetime: b.spacetime,
        yaoProfile: b.yaoProfile,
        layerStatus: b.beadManifest?.flesh?.layerStatus || 'hot'
      }));
    } catch (error) {
      Logger.error('[ChronicleQueryEngineV2] queryDrillDownBatch 查询失败:', error);
      return [];
    }
  }

  /**
   * 按所有者查询纪世珠子（代理到 chronicleService.queryByOwner）
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.ownerType
   * @param {String} params.ownerId
   * @param {Number} [params.layer=null]
   * @param {String} [params.layerType=null]
   * @param {Number} [params.limit=50]
   * @returns {Array<ChronicleV2>}
   */
  static async queryByOwner(params) {
    const chronicleService = require('./chronicleService');
    return chronicleService.queryByOwner(params);
  }

  /**
   * Phase 3: 按角色查她眼中的版本（多版本检索，TD-P3P2 工序 P2-1，2026-08-10 雷定音）
   *
   * 不重复六维召回——只查主观版本维度（subjectiveVersions Map，key=characterId，契约 R3）。
   * 写入端（TD-P3P1 三写点）：hour 珠独白（SubjectiveSensingService）+ day 珠凝练合并（consolidationEngine）。
   * 消费端（TD-P3P2 工序 P2-2）：CharacterAgent moodHint 与 consolidationEngine perCharacter 的散读
   * `subjective.reasoning` 全部迁到本入口——双路径灭，单入口立（暗卫反审）。
   * 存量兜底：旧珠无 subjectiveVersions 时返回 null，调用方 fallback 读 subjective.reasoning（双兼容）。
   *
   * @param {Object} params
   * @param {String} params.gameId
   * @param {String} params.saveId
   * @param {String} params.characterId
   * @param {Number} [params.layer=null] 限定层（1=hour 独白 / 2=day 凝练），不传取最新
   * @param {Boolean} [params.excludeTainted=true] 排除 tainted 污染珠（TD-QMZ-1677FIX 问题A⑤
   *   源石幻觉安全策略——迁移前散读均有 tainted 排除，单入口必须继承，防幻觉再注入）
   * @param {Object} [params.gameTime=null] ★M1（2027-01-01 主干治理总纲）：可选游戏时钟上限。
   *   缺省（null 或年月日非有限数字）时查询条件与排序**逐字保持旧行为**；传入有效 gameTime 时：
   *   仅取 `spacetime` 不晚于该游戏时刻（年/月/日/时辰数值比较）且视角非空的珠，并按 `spacetime` 游戏时间倒序。
   * @param {Boolean} [params.includeMemorySummary=false] 仅在 gameTime 有效模式下生效：当珠无 `viewpoint`
   *   但有非空 `memory.summary`（L1 对话珠的第一人称记忆形态）时以 `memory.summary` 补作 `viewpoint` 返回，
   *   并在返回值标 `sourceField`；默认 false 不补。
   * @returns {Promise<Object|null>} { viewpoint, emotion, memoryTriggered, hexagramShift, moodDelta, layer, createdAt } | null
   */

  /** M1 共享：游戏时间轴倒序排序（与 buildGameTimeCeilingFilter 配套，单一真源防两份排序漂移） */
  static get GAME_TIME_DESC_SORT() {
    return { 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1, createdAt: -1 };
  }

  /**
   * M1 共享：构建「spacetime 不晚于 gameTime」的 Mongo 过滤片段（{ $or: [...] } | null）。
   * 返回 null 表示 gameTime 缺/年月日非有限数字（调用方须走旧行为分支）。
   * 数值范围条件自带 BSON 类型分桶：非数字/缺字段的 spacetime 不会误命中未来或空壳珠。
   */
  static buildGameTimeCeilingFilter(gameTime) {
    if (!gameTime || gameTime.year == null || gameTime.month == null || gameTime.day == null) return null;
    const y = Number(gameTime.year), m = Number(gameTime.month), d = Number(gameTime.day);
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
    const h = gameTime.hour != null ? Number(gameTime.hour) : NaN;
    const branches = [
      { 'spacetime.year': { $lt: y } },
      { 'spacetime.year': y, 'spacetime.month': { $lt: m } },
      { 'spacetime.year': y, 'spacetime.month': m, 'spacetime.day': { $lt: d } }
    ];
    if (Number.isFinite(h)) {
      branches.push({ 'spacetime.year': y, 'spacetime.month': m, 'spacetime.day': d, 'spacetime.hour': { $lte: h } });
    } else {
      branches.push({ 'spacetime.year': y, 'spacetime.month': m, 'spacetime.day': d });
    }
    return { $or: branches };
  }

  static async querySubjectiveVersion({ gameId, saveId, characterId, layer = null, excludeTainted = true, gameTime = null, includeMemorySummary = false } = {}) {
    if (!gameId || !saveId || !characterId) {
      Logger.warn('[ChronicleQueryEngineV2.querySubjectiveVersion] 缺少 gameId/saveId/characterId');
      return null;
    }

    const query = {
      gameId,
      saveId,
      ownerType: 'character',
      ownerId: characterId,
      [`subjectiveVersions.${characterId}`]: { $exists: true }
    };
    if (layer) query.layer = layer;
    if (excludeTainted) {
      query['metadata.tainted'] = { $ne: true };
      // 2026-12-25 L-06 补功课：原只排旧键 metadata.tainted，漏排声明审计 metadata.claimsAudit.tainted（两键并存兼容）
      query['metadata.claimsAudit.tainted'] = { $ne: true };
    }

    // ★M1：gameTime 模式（思考层「上一息」初值专用）——层位由调用方 layer 参数限定（思考层传 1），
    //   加游戏时间上限门与非空视角门，按游戏时间倒序；缺省不传 gameTime 时以下两分支与旧版逐字一致。
    const ceilingFrag = ChronicleQueryEngineV2.buildGameTimeCeilingFilter(gameTime);
    const chain = (q, sortSpec, selectStr) => models.ChronicleV2.findOne(q).sort(sortSpec).select(selectStr).lean();
    if (ceilingFrag) {
      const vpPath = `subjectiveVersions.${characterId}.viewpoint`;
      const nonEmptyBranches = [{ [vpPath]: { $type: 'string', $ne: '' } }];
      if (includeMemorySummary) {
        nonEmptyBranches.push({ [`subjectiveVersions.${characterId}.memory.summary`]: { $type: 'string', $ne: '' } });
      }
      query.$and = [ceilingFrag, { $or: nonEmptyBranches }];
      const bead = await chain(query, ChronicleQueryEngineV2.GAME_TIME_DESC_SORT, `subjectiveVersions.${characterId} createdAt layer spacetime`);
      if (!bead?.subjectiveVersions?.[characterId]) return null;
      const sv = bead.subjectiveVersions[characterId];
      let viewpoint = typeof sv.viewpoint === 'string' ? sv.viewpoint : '';
      let sourceField = 'viewpoint';
      if (!viewpoint.trim() && includeMemorySummary && sv.memory && typeof sv.memory.summary === 'string') {
        viewpoint = sv.memory.summary;
        sourceField = 'memory.summary';
      }
      return {
        ...sv,
        viewpoint,
        sourceField,
        layer: bead.layer,
        createdAt: bead.createdAt,
        spacetime: bead.spacetime || null
      };
    }

    const bead = await chain(query, { layer: -1, createdAt: -1 }, `subjectiveVersions.${characterId} createdAt layer`);
    if (!bead?.subjectiveVersions?.[characterId]) return null;

    // 组装返回：版本对象 + 来源珠定位（layer/createdAt 供调用方判断新旧混读）
    return {
      ...bead.subjectiveVersions[characterId],
      layer: bead.layer,
      createdAt: bead.createdAt
    };
  }
}

// ═══════════════════════════════════════════
// v2.0 新增：象数关联检索
// ═══════════════════════════════════════════
ChronicleQueryEngineV2.xiangResonance = require('./xiangResonance');

module.exports = ChronicleQueryEngineV2;
