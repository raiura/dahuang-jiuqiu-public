/**
 * 先天八字命盘排盘引擎（皇极历 v1.0）
 *
 * 职责：根据角色出生时间（皇极历）排八字四柱、命宫、身宫、大限
 * 原则：纯查表、纯函数、无AI调用、无外部依赖、单次 < 10ms
 * 限制：日柱为简化版（皇极历总天数 mod 60），不处理节气分界、闰月
 *        预留精确日柱接口，后续可接入节气系统升级
 * 
 * 审计增强（AUDIT-E01）：
 * - 全量导出函数增加 try-catch + 参数验证
 * - 非法参数记录 ERROR 日志并返回安全默认值，避免 NaN 污染下游
 * - 内部工具函数（deriveYearPillar 等）保持纯函数，由主入口统一守卫
 */

const { normalizeBirthTime, normalizeGameTime } = require('../utils/timeNormalizer');
const { diffInYears, fromTotalYears } = require('../config/time-hierarchy');
const Logger = require('../utils/logger');

// MIN_VALID_BIRTH_YEAR（TD-QIANLONG-EMB-6 防御·2026-09-03 雷定音防乱跳）：
// 大荒历合理出生年都在百万级（现有角色 1240000~1269800·历法起点 1270000）。允许 year=1/负数等
// 极小值会算出超龄（如 year=1 → totalYears=127万 → eraCount=4.2万世·框架爆掉乱跳）。
//
// ★TD-BEADGUARD P2（2026-09-10 小地道）**A4 接线**：本常量与 MAX_SANE_LEAD_YEARS 原本是
//   「**写下过却全仓零引用**」的死护栏（审计 §〇 铁证之二）。本幕做**接线**：
//   `services/birthTimeGuard.js` 以本常量为**唯一权威**，NPC 侧两条写路（characters.js POST/PUT）
//   与玩家侧三条写路（characterCard.js 存档级/全局 · userCharacters.js derive-bazi）**一律调用它**
//   ⇒ 本常量成为**真正生效**的那一个（口径收敛一处·判例㉑）。
//
//   ★不在本文件的 `getCharacterLifeStage` 里加**绝对年下限**：令 §二 A4 明确禁止——
//     会误伤 `qianlong.test.js` `generateFrameworkBeads` 靶②/靶⑪历法 mock（原 :32-59/268-288）（原 :562 · 该行已不存在·2026-09-21 P2 批核按最近语义锚定 `generateFrameworkBeads` 靶② mock）。
//     引擎侧兜底改用**相对跨度**护栏（`qianlongService.MAX_FRAMEWORK_AGE_YEARS`·不依赖历法起点）。
//
//   ★`MAX_SANE_LEAD_YEARS`（原 `:24`·出生年超前容差）**本幕删除**（A4「删除」形态）：
//     它需要「当前历法起点」才可判，而 `TimeEngine.getCalendar` 对同一 gameId 有**两条 calendarconfigs**
//     且 `findOne` 无排序（令 §五.1 双历法不确定）⇒ **无法接线**；留着只会是第二颗死护栏。
//     该耦合（绝对口径 × 双历法）已按令 §二 B3 登记，不属本幕修面。
const MIN_VALID_BIRTH_YEAR = 1000000;   // 大荒历合理出生年下限（百万级·非法如 year=1 被拦）
// 唯一消费者：services/birthTimeGuard.js（写入口三路共用）。见该文件头。测试：tests/beadguard-birthtime.test.js

// ★TD-BAZIGUARD P2（2026-09-11 小地道）——**上限解耦 + 兜底形态改造**
//   施工令：docs/运志/TD-BAZIGUARD-20260911_八字年柱兜底回归修复_施工令.md
//   病灶：`deriveYearPillar`/`deriveDayPillar`（原 :178/:221）的 `1e6` 是 3a6e2cf6（2026-07-04 全量错误处理改造）**随手取的数量级上限**，
//     而外层守 `deriveMingPan`（原 :481）在 86fd3033（EMB-6）被放宽到 `1e7` ⇒ **外宽内窄** ⇒ 真库 8 NPC（124 万级）
//     与玩家现役（1269700）**必然落进内层兜底**，f3c5fdd8 把兜底从 NaN 改成**语法合法、语义为假**的
//     `甲子` ⇒ "编辑即污染"（`mingPan` 整体替换时写入"干净的假值"，且 Schema 未声明 `error`
//     ⇒ 落库即抹掉证据 ⇒ **永远不可察觉**）。
//
//   A1 `MAX_VALID_BIRTH_YEAR = 1e7`（取值口径 = **纯数量级上限**·三条理由）：
//     ① 本守的语义只是"**year 是不是一个能进 `(year-4)%60` 的有限整数**"——判据是**数值健全性**，
//        不需要知道"当下是哪一年"；
//     ② **双历法不可通电**（同 gameId 两条 `calendarconfigs`：1270000 与 15；`getCalendar` = `findOne`
//        无排序）⇒ 任何"出生年 vs 历法起点"的比较都是掷骰子；
//     ③ "超前"语义**已有相对护栏**承担（`getCharacterLifeStage` 负龄拦截 + `qianlongService.MAX_FRAMEWORK_AGE_YEARS`）。
//     ★取 1e7 的好处 = 与既有外层守 `deriveMingPan`（原 :481）**对齐** ⇒ **消除"外宽内窄"裂缝本身·零行为回归**，
//       且仍能拦住 `1e9/1e12` 这类量纲错乱。★**不取**"1270000+容差"（＝重蹈 `MAX_SANE_LEAD_YEARS`
//       的覆辙：把业务/历法假设塞进纯函数 ⇒ 无法通电的死护栏）。
//   A2 `deriveYearPillar`（年柱·原 :178）/`deriveDayPillar`（日柱·原 :221）改为 `validateNumber(year, 'year', 1, MAX_VALID_BIRTH_YEAR)`——
//     ★**下界取 1（只改上限）**，不用 `MIN_VALID_BIRTH_YEAR`，四条理由：
//       ① **引擎层这个守只承担"数值健全性"**（year 能不能进 `(year-4)%60` 的有限数）；
//          **业务下限属写入口**，而那条已**五路收敛**到 `services/birthTimeGuard.js`
//          （characters.js POST/PUT · characterCard.js 存档级/全局 · userCharacters.js derive-bazi）
//          ⇒ **一个守只承担一个语义**；
//       ② ★**把业务假设塞进纯函数 = 重蹈 `MAX_SANE_LEAD_YEARS` 的覆辙**（那颗护栏因依赖业务/历法
//          口径而无法通电·已被 TD-BEADGUARD 删除）；
//       ③ **爆量问题已不需要引擎下限**（BEADGUARD 的相对跨度护栏 + 写入口守已在正确的层解决）；
//       ④ `3421 / 10 / 1` 是本仓历法/观测 mock 与 JSDoc 示例年的**合法取值**；让它们"排盘失败"是
//          **超出本 bug scope 的行为变更**，且会让 `baziEngine-error.test.js` `正常路径不受影响`（原 :131-140）「正常路径不受影响：
//          合法 birthTime 仍可正常排盘」这条**语义正确的既有断言**失真。
//   A3 `MAX_STEP_YEARS = 1e6`（**语义分行**）：`deriveDaXian`（原 :396）的同值 `1e6` 是其**大限步长**
//     （岁/步），**不是出生年** ⇒ **不许**跟着改成 `MAX_VALID_BIRTH_YEAR`（`REALM_STEP_YEARS` 最大 10000）。
//   A4 外层守 `deriveMingPan`（原 :481）改用两常量 ⇒ 代码面只剩**一处** `1e7` 与**一处** `1e6`（测试：baziguard-birthyear C4c）。
//   B1 六处**硬编码假干支**（年/月/日/时柱·命宫·身宫）改形态为 **`null`** = "**这一柱不存在**"，
//     而不是"这一柱是甲子"——`甲子` 是真实存在且高频的干支，与真值**不可区分** ⇒ 任何诚实性护栏对
//     "看起来正常的假值"都无效。
//   B2 `deriveMingPan` **主入口显式短路**：任一派生 `null` ⇒ `{ error:'排盘失败：<柱子> <原因>', bazi:null, … }`，
//     **绝不组装**（改前 `deriveMingPan` 组装段（原 :492-505）直接取 `.gan/.zhi` ⇒ 假值被照常组装进 `mingPan`）。
//   B3 **兜底不得静默**：`Logger.warn` + 观外实测针（`utils/probeLogger`·用名非ID·`try/catch` 只包埋点）。
const MAX_VALID_BIRTH_YEAR = 1e7;       // 出生年**数量级**上限（纯数值健全性·与 `deriveMingPan` 外层守同源）
const MAX_STEP_YEARS = 1e6;             // 大限**步长**上限（★语义不同域·非出生年）

const { probe } = require('../utils/probeLogger');

/** B3 观外实测针名（`<批次>-<环节>` 约定·见 utils/probeLogger.js `埋点命名约定`（原 :10）） */
const PROBE_POINT_FALLBACK = 'BAZIGUARD-排盘兜底';

/**
 * B3 · 兜底留痕（`Logger.warn` + 打针）——**兜底不得静默**是本批的核心命题。
 * 针文用**名/量**不用 ID（引擎层拿不到角色名 ⇒ 只出柱名 + 输入量 + 原因·零裸 id）。
 * `try/catch` **只包埋点**：埋点失败不得影响排盘主流程，也不得掩盖排盘自身的结果。
 * @param {String} scope - 兜底发生的柱子/环节（年柱/月柱/日柱/时柱/命宫/身宫/birthTime/异常）
 * @param {String} reason - 具体原因（含输入量·可复现）
 */
function traceFallback(scope, reason) {
  try {
    Logger.warn(`[BaziEngine] 八字兜底（${scope}）：${reason} ⇒ 该柱不存在（不再返回"甲子"假值）`);
    probe(PROBE_POINT_FALLBACK, `范围=${scope} 原因=${reason} 结果=不存在`);
  } catch (_) { /* B3：埋点失败静默，但绝不吞掉排盘结果 */ }
}

/**
 * B2 · 主入口短路体（**绝不组装**·失败即显式失败）
 * @param {String} scope - 失败的柱子
 * @param {String} reason - 原因
 * @returns {Object} 与既有失败体同形（`bazi/mingGong/shenGong/qiYun` 全 null·`daXian` 空数组）
 */
function failPan(scope, reason) {
  traceFallback(scope, reason);
  return {
    error: `排盘失败：${scope} ${reason}`,
    bazi: null, mingGong: null, shenGong: null, daXian: [], qiYun: null
  };
}

/**
 * ★TD-WRITEGUARD P2-5（2026-09-11 小地道）· **流年不可算**的独立留痕
 *
 * ── 为什么**必须另立**·不得复用 `traceFallback`（判例㉒ 归因必须诚实·不许说谎报）──────
 *   六柱（年/月/日/时/命宫/身宫）是 `birthTime`（**不可变**）的派生物 ⇒ 算不出 = **这一柱不存在**。
 *   流年           是 `gameTime.year`（**可变世界时间**）的派生物·**不是四柱之一** ⇒ 算不出 = **该年不可算 / 流年未知**。
 *   ⇒ `traceFallback` 的文案「… ⇒ 该柱不存在」对**流年**是**说谎报**（会把"世界时间没给对"说成"命盘缺一柱"）。
 *
 * ── 为什么针名也要独立（`WRITEGUARD-流年兜底` ≠ `BAZIGUARD-排盘兜底`）──────────
 *   两者混用会让 `实测` 无法单独过滤「流年兜底」——而这两类兜底的**处置动作完全不同**
 *   （排盘兜底 ⇒ 查角色 `birthTime`；流年兜底 ⇒ 查世界时间 `gameTime`）。
 *
 * 文案形状（与 `traceFallback` 同构·只换归因）：`… 流年不可算（<reason>）⇒ 流年未知（不再返回"甲子"假值）`
 * `try/catch` **只包埋点**：埋点失败不得影响流年计算结果，也不得掩盖它。
 * @param {String} reason - 具体原因（含输入量·可复现）
 */
const PROBE_POINT_LIUNIAN = 'WRITEGUARD-流年兜底';

function traceLiuNianUnavailable(reason) {
  try {
    Logger.warn(`[BaziEngine] 流年不可算（${reason}）⇒ 流年未知（不再返回"甲子"假值）`);
    probe(PROBE_POINT_LIUNIAN, `原因=${reason} 结果=未知`);
  } catch (_) { /* 埋点失败静默，但绝不吞掉流年结果 */ }
}

/**
 * ★TD-PLAYERGUARD P2-3（2026-09-11 小地道）· **修为未识别**的独立留痕
 *
 * ── 为什么**必须另立**·不得复用 `traceFallback` / `traceLiuNianUnavailable`（判例㉒ 归因必须诚实）──
 *   `traceFallback` 的处置动作是「查该角色的 `birthTime`」，`traceLiuNianUnavailable` 的是「查世界时间 `gameTime`」，
 *   而本针的处置动作是「**查玩家填的修为文本**」——三类兜底**处置不同 ⇒ 针名必须可单独过滤**
 *   （同 `traceLiuNianUnavailable` JSDoc（原 :122-126）为「流年兜底」另立针的理由·`utils/probeLogger.js` `埋点命名约定`（原 :10）的 `<批次>-<环节>` 约定）。
 *   ⇒ 针名**不复用** `BAZIGUARD-` / `WRITEGUARD-` 前缀，独立为 `PLAYERGUARD-修为未识别`。
 *
 * ── 归因诚实（判例㉒）────────────────────────────────────────────────────
 *   这条**不是**"排盘失败"：命盘照常推算、步长照常回落 100、玩家照常保存成功。
 *   它是"**我们没认出来你说的是什么**" ⇒ 文案必须说这一步，不许说成排盘失败。
 *
 * ── 边界（P0 A4-②③）─────────────────────────────────────────────────────
 *   针文用**名/量**不用 ID（引擎层拿不到玩家名 ⇒ 只出玩家填的修为原文·零裸 `_id`）；
 *   `try/catch` **只包埋点**：埋点失败不得影响步长结果，也不得掩盖它。
 * @param {String} rawRealm - 玩家填的修为原文（已 trim）
 */
const PROBE_POINT_REALM_UNKNOWN = 'PLAYERGUARD-修为未识别';

function traceRealmUnknown(rawRealm) {
  try {
    Logger.warn(`[BaziEngine] 修为未识别（修为=${rawRealm}）⇒ 步长按 100 年计（**不是排盘失败**：命盘照常推算、保存照常成功；请核对玩家填的修为文本是否为八大境界之一）`);
    probe(PROBE_POINT_REALM_UNKNOWN, `修为=${rawRealm} 结果=未识别·步长按100年计`);
  } catch (_) { /* 埋点失败静默，但绝不吞掉步长结果 */ }
}

// ═══════════════════════════════════════════
// 参数验证工具
// ═══════════════════════════════════════════

function validateNumber(value, name, min = -Infinity, max = Infinity) {
    if (value === null || value === undefined || Number.isNaN(value)) {
        Logger.error(`[BaziEngine] 参数 ${name} 无效`, { value, type: typeof value });
        return false;
    }
    const num = Number(value);
    if (Number.isNaN(num)) {
        Logger.error(`[BaziEngine] 参数 ${name} 无法转换为数字`, { value, type: typeof value });
        return false;
    }
    if (num < min || num > max) {
        Logger.warn(`[BaziEngine] 参数 ${name} 超出范围: ${num} (允许 ${min}~${max})`);
        return false;
    }
    return true;
}

function validateString(value, name, allowed = null) {
    if (typeof value !== 'string' || value.length === 0) {
        Logger.error(`[BaziEngine] 参数 ${name} 无效`, { value, type: typeof value });
        return false;
    }
    if (allowed && !allowed.includes(value)) {
        Logger.warn(`[BaziEngine] 参数 ${name} 非预期值: "${value}"`);
        return false;
    }
    return true;
}

function validateObject(value, name) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        Logger.error(`[BaziEngine] 参数 ${name} 无效`, { value, type: typeof value });
        return false;
    }
    return true;
}

// ═══════════════════════════════════════════
// 天干地支基础常量
// ═══════════════════════════════════════════

const TIANGAN = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
const DIZHI = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];

// 天干五行 & 阴阳
const TG_ELEMENT = {
  '甲': '木', '乙': '木', '丙': '火', '丁': '火', '戊': '土',
  '己': '土', '庚': '金', '辛': '金', '壬': '水', '癸': '水'
};
const TG_YINYANG = {
  '甲': '阳', '乙': '阴', '丙': '阳', '丁': '阴', '戊': '阳',
  '己': '阴', '庚': '阳', '辛': '阴', '壬': '阳', '癸': '阴'
};

// 地支五行
const DIZHI_ELEMENT = {
  '子': '水', '丑': '土', '寅': '木', '卯': '木', '辰': '土', '巳': '火',
  '午': '火', '未': '土', '申': '金', '酉': '金', '戌': '土', '亥': '水'
};

// 地支藏干
const DIZHI_CANGGAN = {
  '子': ['癸'],
  '丑': ['己', '癸', '辛'],
  '寅': ['甲', '丙', '戊'],
  '卯': ['乙'],
  '辰': ['戊', '乙', '癸'],
  '巳': ['丙', '庚', '戊'],
  '午': ['丁', '己'],
  '未': ['己', '丁', '乙'],
  '申': ['庚', '壬', '戊'],
  '酉': ['辛'],
  '戌': ['戊', '辛', '丁'],
  '亥': ['壬', '甲']
};

// 纳音表（60组完整硬编码）
const NAYIN_TABLE = {
  '甲子': '海中金', '乙丑': '海中金', '丙寅': '炉中火', '丁卯': '炉中火',
  '戊辰': '大林木', '己巳': '大林木', '庚午': '路旁土', '辛未': '路旁土',
  '壬申': '剑锋金', '癸酉': '剑锋金', '甲戌': '山头火', '乙亥': '山头火',
  '丙子': '涧下水', '丁丑': '涧下水', '戊寅': '城头土', '己卯': '城头土',
  '庚辰': '白蜡金', '辛巳': '白蜡金', '壬午': '杨柳木', '癸未': '杨柳木',
  '甲申': '泉中水', '乙酉': '泉中水', '丙戌': '屋上土', '丁亥': '屋上土',
  '戊子': '霹雳火', '己丑': '霹雳火', '庚寅': '松柏木', '辛卯': '松柏木',
  '壬辰': '长流水', '癸巳': '长流水', '甲午': '沙中金', '乙未': '沙中金',
  '丙申': '山下火', '丁酉': '山下火', '戊戌': '平地木', '己亥': '平地木',
  '庚子': '壁上土', '辛丑': '壁上土', '壬寅': '金箔金', '癸卯': '金箔金',
  '甲辰': '覆灯火', '乙巳': '覆灯火', '丙午': '天河水', '丁未': '天河水',
  '戊申': '大驿土', '己酉': '大驿土', '庚戌': '钗钏金', '辛亥': '钗钏金',
  '壬子': '桑柘木', '癸丑': '桑柘木', '甲寅': '大溪水', '乙卯': '大溪水',
  '丙辰': '沙中土', '丁巳': '沙中土', '戊午': '天上火', '己未': '天上火',
  '庚申': '石榴木', '辛酉': '石榴木', '壬戌': '大海水', '癸亥': '大海水'
};

// 五虎遁：年干 → 正月月干起首
const WUHU_DUN = {
  '甲': '丙', '乙': '戊', '丙': '庚', '丁': '壬', '戊': '甲',
  '己': '丙', '庚': '戊', '辛': '庚', '壬': '壬', '癸': '甲'
};

// 五鼠遁：日干 → 子时时干起首
const WUSHU_DUN = {
  '甲': '甲', '乙': '丙', '丙': '戊', '丁': '庚', '戊': '壬',
  '己': '甲', '庚': '丙', '辛': '戊', '壬': '庚', '癸': '壬'
};

// 月份 → 地支索引映射（正月寅=2，二月卯=3...十一月子=0，十二月丑=1）
const MONTH_TO_DZ_INDEX = {
  1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 6: 7,
  7: 8, 8: 9, 9: 10, 10: 11, 11: 0, 12: 1
};

// 地支 → 命宫卦象
const DZ_TO_HEXAGRAM = {
  '子': '坎', '丑': '艮', '寅': '艮', '卯': '震', '辰': '巽', '巳': '巽',
  '午': '离', '未': '坤', '申': '坤', '酉': '兑', '戌': '乾', '亥': '坎'
};

// 十二宫位名称
const TWELVE_HOUSES = [
  '命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄',
  '迁移', '仆役', '官禄', '田宅', '福德', '父母'
];

// ═══════════════════════════════════════════
// 四柱推导
// ═══════════════════════════════════════════

/**
 * 年柱：年份 mod 60 → 干支
 * 基准：公元4年为甲子年（(4-4)%60=0 → 甲子）
 * ★TD-BAZIGUARD A2：year ∈ [1, MAX_VALID_BIRTH_YEAR]（**只改上限**·下界仍为 1·理由见文件头）
 * ★TD-BAZIGUARD B1：非法 ⇒ `null`（"这一柱不存在"）·**不再**返回硬编码 `甲子` 假值
 */
function deriveYearPillar(year) {
  if (!validateNumber(year, 'year', 1, MAX_VALID_BIRTH_YEAR)) {
    traceFallback('年柱', `year=${year} 非法（允许 1~${MAX_VALID_BIRTH_YEAR}）`);
    return null;
  }
  const offset = ((year - 4) % 60 + 60) % 60;
  const gan = TIANGAN[offset % 10];
  const zhi = DIZHI[offset % 12];
  return {
    gan, zhi,
    element: TG_ELEMENT[gan],
    nayin: NAYIN_TABLE[gan + zhi] || ''
  };
}

/**
 * 月柱：年干 + 月份 → 月干支（五虎遁）
 * 正月起寅(索引2)，二月卯(3)...十二月丑(1)
 * ★TD-BAZIGUARD B1：非法 ⇒ `null`（**不再**返回硬编码 `丙寅` 假值）
 */
function deriveMonthPillar(yearGan, month) {
  if (!validateString(yearGan, 'yearGan', TIANGAN) || !validateNumber(month, 'month', 1, 12)) {
    traceFallback('月柱', `yearGan=${yearGan} month=${month} 非法（年干须十天干·月须 1~12）`);
    return null;
  }
  const monthZhiIndex = MONTH_TO_DZ_INDEX[month]; // 已校验 month，必在 1~12
  const monthZhi = DIZHI[monthZhiIndex];

  // 五虎遁：年干定正月天干
  const startGan = WUHU_DUN[yearGan] || '丙';
  const startIdx = TIANGAN.indexOf(startGan);
  const monthGan = TIANGAN[(startIdx + month - 1) % 10];

  return {
    gan: monthGan, zhi: monthZhi,
    element: TG_ELEMENT[monthGan],
    nayin: NAYIN_TABLE[monthGan + monthZhi] || ''
  };
}

/**
 * 日柱：简化版——皇极历总天数 mod 60
 * 【简化说明】不处理节气分界、闰月。皇极历：每年360日，每月30日
 * 【局限】年份不影响日柱（360%60=0），同月同日日柱相同
 * 【预留】接入节气系统后可升级 deriveDayPillarExact()
 * ★TD-BAZIGUARD A2：year ∈ [1, MAX_VALID_BIRTH_YEAR]（同款·两处必须同一对常量）
 * ★TD-BAZIGUARD B1：非法 ⇒ `null`（**不再**返回硬编码 `甲子` 假值）
 */
function deriveDayPillar(year, month, day) {
  if (!validateNumber(year, 'year', 1, MAX_VALID_BIRTH_YEAR) ||
      !validateNumber(month, 'month', 1, 12) ||
      !validateNumber(day, 'day', 1, 30)) {
    traceFallback('日柱', `year=${year} month=${month} day=${day} 非法（日须 1~30）`);
    return null;
  }
  const totalDays = (year * 360) + ((month - 1) * 30) + (day - 1);
  const offset = totalDays % 60;
  const gan = TIANGAN[offset % 10];
  const zhi = DIZHI[offset % 12];
  return {
    gan, zhi,
    element: TG_ELEMENT[gan],
    nayin: NAYIN_TABLE[gan + zhi] || '',
    _method: 'simplified' // 标记为简化算法
  };
}

/**
 * 【预留接口】精确日柱（需接入节气系统后实现）
 * 精确日柱需要知道：该年正月初一的日干支，然后按实际天数累加
 */
function deriveDayPillarExact(year, month, day, solarTermDate) {
  return { error: '[BaziEngine] 精确日柱需接入节气系统后实现' };
}

/**
 * 时柱：日干 + 时辰索引 → 时干支（五鼠遁）
 * hourIndex: 0-11（子时=0, 丑时=1...亥时=11）
 * ★TD-BAZIGUARD B1：非法 ⇒ `null`（**不再**返回硬编码 `甲子` 假值）
 */
function deriveHourPillar(dayGan, hourIndex) {
  if (!validateString(dayGan, 'dayGan', TIANGAN) || !validateNumber(hourIndex, 'hourIndex', 0, 11)) {
    traceFallback('时柱', `dayGan=${dayGan} hourIndex=${hourIndex} 非法（时索引须 0~11）`);
    return null;
  }
  const hourZhi = DIZHI[hourIndex % 12];

  // 五鼠遁：日干定时干
  const startGan = WUSHU_DUN[dayGan] || '甲';
  const startIdx = TIANGAN.indexOf(startGan);
  const hourGan = TIANGAN[(startIdx + hourIndex) % 10];

  return {
    gan: hourGan, zhi: hourZhi,
    element: TG_ELEMENT[hourGan],
    nayin: NAYIN_TABLE[hourGan + hourZhi] || ''
  };
}

// ═══════════════════════════════════════════
// 命宫 & 身宫推导
// ═══════════════════════════════════════════

/**
 * 命宫：生月 + 生时 → 命宫地支
 * 算法：命宫地支索引 = (生月地支索引 - 生时地支索引 + 12) % 12
 * 命宫天干：从寅宫起，顺数到命宫地支，按年干五虎遁定
 */
function deriveMingGong(month, hourIndex, yearGan) {
  if (!validateNumber(month, 'month', 1, 12) ||
      !validateNumber(hourIndex, 'hourIndex', 0, 11) ||
      !validateString(yearGan, 'yearGan', TIANGAN)) {
    traceFallback('命宫', `month=${month} hourIndex=${hourIndex} yearGan=${yearGan} 非法`);
    return null;   // B1：**不再**返回硬编码 `丙寅/艮` 假值
  }
  const monthIdx = MONTH_TO_DZ_INDEX[month];
  const mingIdx = (monthIdx - hourIndex + 12) % 12;
  const mingZhi = DIZHI[mingIdx];

  // 命宫天干：寅宫天干 = 年干五虎遁正月天干
  const yinGan = WUHU_DUN[yearGan] || '丙';
  const yinIdx = TIANGAN.indexOf(yinGan);
  const distance = (mingIdx - 2 + 12) % 12; // 寅宫索引为2
  const mingGan = TIANGAN[(yinIdx + distance) % 10];

  return {
    gan: mingGan, zhi: mingZhi,
    hexagram: DZ_TO_HEXAGRAM[mingZhi] || '坎',
    position: `命宫在${mingZhi}宫`,
    description: deriveMingGongDescription(mingZhi, mingGan)
  };
}

/**
 * 身宫：生月 + 生时 → 身宫地支
 * 算法：身宫地支索引 = (生月地支索引 + 生时地支索引) % 12
 */
function deriveShenGong(month, hourIndex, yearGan) {
  if (!validateNumber(month, 'month', 1, 12) ||
      !validateNumber(hourIndex, 'hourIndex', 0, 11) ||
      !validateString(yearGan, 'yearGan', TIANGAN)) {
    traceFallback('身宫', `month=${month} hourIndex=${hourIndex} yearGan=${yearGan} 非法`);
    return null;   // B1：**不再**返回硬编码 `丙寅/艮` 假值
  }
  const monthIdx = MONTH_TO_DZ_INDEX[month];
  const shenIdx = (monthIdx + hourIndex) % 12;
  const shenZhi = DIZHI[shenIdx];

  // 身宫天干：同命宫算法
  const yinGan = WUHU_DUN[yearGan] || '丙';
  const yinIdx = TIANGAN.indexOf(yinGan);
  const distance = (shenIdx - 2 + 12) % 12;
  const shenGan = TIANGAN[(yinIdx + distance) % 10];

  return {
    gan: shenGan, zhi: shenZhi,
    hexagram: DZ_TO_HEXAGRAM[shenZhi] || '坎',
    position: `身宫在${shenZhi}宫`,
    description: deriveShenGongDescription(shenZhi, shenGan)
  };
}

// ═══════════════════════════════════════════
// 命宫本义描述（硬编码模板）
// ═══════════════════════════════════════════

const MING_GONG_DESCRIPTIONS = {
  '子': (gan) => `${gan}子命宫，坎水之地，性陷多谋，宜藏不宜露，逢动则变`,
  '丑': (gan) => `${gan}丑命宫，艮土之基，性止厚重，宜守不宜攻，厚积薄发`,
  '寅': (gan) => `${gan}寅命宫，艮木之交，性动有止，动静相宜，遇机则发`,
  '卯': (gan) => `${gan}卯命宫，震木之正，性动如雷，宜行不宜停，雷厉风行`,
  '辰': (gan) => `${gan}辰命宫，巽土之库，性入能容，宜纳不宜拒，有容乃大`,
  '巳': (gan) => `${gan}巳命宫，巽火之化，性丽能入，宜化不宜抗，以柔克刚`,
  '午': (gan) => `${gan}午命宫，离火之正，性丽外显，宜明不宜暗，光明磊落`,
  '未': (gan) => `${gan}未命宫，坤土之厚，性顺能载，宜承不宜拒，厚德载物`,
  '申': (gan) => `${gan}申命宫，坤金之交，性顺能断，宜断不宜疑，当机立断`,
  '酉': (gan) => `${gan}酉命宫，兑金之正，性悦能言，宜言不宜默，口吐珠玑`,
  '戌': (gan) => `${gan}戌命宫，乾土之库，性健能藏，宜藏不宜露，潜龙勿用`,
  '亥': (gan) => `${gan}亥命宫，坎水之末，性陷能藏，宜隐不宜显，大智若愚`
};

function deriveMingGongDescription(zhi, gan) {
  const tmpl = MING_GONG_DESCRIPTIONS[zhi];
  return tmpl ? tmpl(gan) : `${gan}${zhi}命宫，天机初开`;
}

function deriveShenGongDescription(zhi, gan) {
  // 身宫描述与命宫类似，但侧重后天修为方向
  const tmpl = MING_GONG_DESCRIPTIONS[zhi];
  const base = tmpl ? tmpl(gan) : `${gan}${zhi}身宫`;
  return base.replace('命宫', '身宫').replace('性', '后天之').replace('宜', '宜修');
}

// ═══════════════════════════════════════════
// 起运方向 & 大限推导
// ═══════════════════════════════════════════

/**
 * 起运方向判定
 * 阳男/阴女 → 顺行；阴男/阳女 → 逆行
 * 未知性别 → 默认阳男（顺行）
 */
function determineQiYunDirection(yearGan, gender) {
  const yinYang = TG_YINYANG[yearGan]; // '阳' 或 '阴'

  if (!gender || gender === 'unknown') {
    return '顺行'; // 默认阳男顺行
  }

  // 阳男 或 阴女 → 顺行；阴男 或 阳女 → 逆行
  if ((yinYang === '阳' && gender === 'male') || (yinYang === '阴' && gender === 'female')) {
    return '顺行';
  }
  return '逆行';
}

/**
 * 大限：命宫起运，固定步长，阳男阴女顺行/阴男阳女逆行
 * @param {String} mingGongZhi - 命宫地支
 * @param {String} mingGan - 命宫天干
 * @param {String} gender - 性别
 * @param {String} yearGan - 年干
 * @param {Number} stepYears - 步长（默认100年）
 * @returns {Array} 12步大限
 */
function deriveDaXian(mingGongZhi, mingGan, gender, yearGan, stepYears = 100) {
  if (!validateString(mingGongZhi, 'mingGongZhi', DIZHI) ||
      !validateString(mingGan, 'mingGan', TIANGAN) ||
      !validateString(yearGan, 'yearGan', TIANGAN) ||
      !validateNumber(stepYears, 'stepYears', 1, MAX_STEP_YEARS)) {   // ★A3：步长上限（不同域·非出生年）
    return [];
  }
  const direction = determineQiYunDirection(yearGan, gender);
  const mingIdx = DIZHI.indexOf(mingGongZhi);
  const mingGanIdx = TIANGAN.indexOf(mingGan);
  const results = [];

  for (let step = 1; step <= 12; step++) {
    const startAge = (step - 1) * stepYears;
    const endAge = step * stepYears;

    let zhiIdx, ganIdx;
    if (direction === '顺行') {
      zhiIdx = (mingIdx + step - 1) % 12;
      ganIdx = (mingGanIdx + step - 1) % 10;
    } else {
      zhiIdx = (mingIdx - (step - 1) + 12) % 12;
      ganIdx = (mingGanIdx - (step - 1) + 10) % 10;
    }

    const zhi = DIZHI[zhiIdx];
    const gan = TIANGAN[ganIdx];

    results.push({
      step, startAge, endAge,
      gan, zhi,
      hexagram: DZ_TO_HEXAGRAM[zhi] || '坎',
      element: TG_ELEMENT[gan] || '水',
      nayin: NAYIN_TABLE[gan + zhi] || '',
      description: `第${step}步大运·${gan}${zhi}·${NAYIN_TABLE[gan + zhi] || ''}（${startAge}-${endAge}岁）`
    });
  }

  return results;
}

// ═══════════════════════════════════════════
// 修为境界 → 大限步长映射（修仙世界观）
// ═══════════════════════════════════════════

const REALM_STEP_YEARS = {
  '练气': 100,
  '筑基': 100,
  '金丹': 200,
  '元婴': 500,
  '化神': 1000,   // 寿命数千年
  '反虚': 5000,   // 寿命数万年
  '真仙': 10000,
  '金仙': 10000
};

/**
 * 根据修为境界获取大限步长
 *
 * ★TD-PLAYERGUARD P2-2（2026-09-11 小地道）· **别名归一化落在本函数体内·全仓唯一一处**
 *
 * ── 为什么必须是"唯一一处"（P0 A3 三条理由 + 判例㉑）────────────────────────────
 *   预览路径（`routes/userCharacterObservation.js` `deriveMingPan` 调用（原 :130））与**任何**落库路径（`models/character.js` 把门、
 *   `services/userMingPanGuard`）**都经过 `deriveMingPan → getStepYearsByRealm`** ⇒ 归一化落在这里，
 *   「**预览值 = 落库值**」是**结构性**成立的，不需要额外接线。
 *   若落在路由层 ⇒ 把门侧不归一化（分叉）；若落在把门层 ⇒ 预览侧不归一化（分叉）。
 *   ★红线 6：**不许**在路由/把门重复实现——重复即分叉（P0 B3-① 已证）。
 *
 * ── 规则（最小化·P0 A3 逐字）───────────────────────────────────────────────
 *   R0  falsy（`null`/`undefined`/`''`/`0`）⇒ **100 且不打针** —— `null` 是"**未设**"而不是"未识别"
 *       （`tests/user-character-observation.check.js` `B2`（原 :175）要求 `getStepYearsByRealm(null) === 100`）。
 *   R1  `String(v).trim()`（全角空格一并去）后**只剥结尾一个「期」**（`金丹期`→`金丹`）。
 *   R2  查**精确键表** `REALM_STEP_YEARS`；命中 ⇒ 返回该步长。
 *   R3  未命中 ⇒ **打针**（`PLAYERGUARD-修为未识别`）+ `Logger.warn`，**不硬失败**，仍返回 **100**。
 *
 * ── 明确"不做"（P0 A3·从宽会让"我们懂这个词"变成假承诺，且会静默改写玩家数据语义）──────
 *   初期/中期/后期 · 大小写 · 拼音 · 五行/同义词（`炼气`：异体字属数据清洗） · 64 卦式前缀/编辑距离/模糊匹配
 *   （★最危险：`realm` 是玩家自由文本，模糊匹配会把**自定义流派名**误吸附到某个境界）。
 *   ★**不写回** `cultivation`：归一化只用于**算步长**，玩家填的字原样保留（写回=替玩家改字且无交代）。
 *
 * ── 别名语义修正的爆炸半径（P0 A2 实测·必读）──────────────────────────────────
 *   `练气期`/`筑基期` 改前就是 100（**偶然正确**·行为不变）；`金丹期/元婴期/化神期/反虚期/真仙期/金仙期`
 *   改前是 **100（错值）**，改后为 **200/500/1000/5000/10000/10000** ⇒ 属**语义修正**。
 *   ★接受噪声（令 §三 P2-3.5）：一次保存可能打 2~3 行同值针（预览/把门/pre-save 各调一次）。
 *   **不做去重**——销账锚必须每次都真落，否则雷实测打不出来。
 *
 * @param {String} realm - 修为境界（玩家侧自由文本 / NPC 侧 `cultivation.realm`）
 * @returns {Number} 步长（年）——恒为 Number（`schemas/bazi.js` `DaXianStepSchema`（原 :64-66）的类型契约）
 */
function getStepYearsByRealm(realm) {
  // ── R0：「未设」不是「未识别」⇒ 100 且**不打针**（保持 `tests/user-character-observation.check.js` `B2`（原 :175））──
  if (!realm) return 100;

  // ── R1：去首尾空白（含全角）后**只剥结尾一个「期」**────────────────────────────
  const raw = String(realm).trim();
  if (!raw) return 100;                       // `'   '` / `'\u3000'` ⇒ 同 R0（未设）
  const key = raw.replace(/期$/, '');

  // ── R2：精确键表是**唯一权威**（别名只是"进表的入场券"）─────────────────────────
  //   ★用 `hasOwnProperty` 做**真·精确键**判定：`REALM_STEP_YEARS` 是对象字面量 ⇒ 裸取键会把
  //     原型链上的 `constructor`/`toString` 之类**当成命中**并返回一个**函数**（步长变成函数 ⇒
  //     `deriveDaXian` 校验失败 ⇒ 大限空数组 ⇒ 落库时 Number 转型失败 500）。玩家自由文本可达此处。
  const hit = Object.prototype.hasOwnProperty.call(REALM_STEP_YEARS, key) ? REALM_STEP_YEARS[key] : undefined;
  if (hit !== undefined) return hit;

  // ── R3：未识别 ⇒ 留痕（唯一副作用）·**不硬失败**·仍返回 100 ─────────────────────
  traceRealmUnknown(raw);
  return 100;
}

// ═══════════════════════════════════════════
// 主入口：八字排盘
// ═══════════════════════════════════════════

/**
 * 八字排盘主入口
 * @param {Object} birthTime - { year, month, day, hour }·★`hour` = **辰位 0..11**（雷定音 2026-09-13「用辰」）
 * @param {String} gender - 'male' | 'female' | 'unknown'
 * @param {Number} stepYears - 大限步长（默认100，或传入realm自动推导）
 * @param {String} realm - 修为境界（可选，优先于stepYears）
 * @returns {Object} 完整命盘 { bazi, mingGong, shenGong, daXian, qiYun }
 */
function deriveMingPan(birthTime, gender, stepYears = 100, realm = null) {
  try {
    if (!validateObject(birthTime, 'birthTime')) {
      traceFallback('birthTime', 'birthTime 非对象');
      return { error: 'birthTime 无效', bazi: null, mingGong: null, shenGong: null, daXian: [], qiYun: null };
    }

    // ★TD-PLAYERGUARD P2-8（修 N7·2026-09-11 小地道）：`realm` 为假值时把 **`null` 与 `undefined` 同待** ——
    //   形参默认（`stepYears = 100`）**只在 `undefined` 时生效**，而唯一传 `null` 的调用点
    //   （`routes/userCharacterObservation.js` `deriveMingPan(bt, gender, null, realm)`（原 :130））在玩家
    //   **修为留空**（`realm` 为 `null`/`''`）时会让 `effectiveStepYears` 停在 `null`
    //   ⇒ `deriveDaXian` 的 `validateNumber` 失败 ⇒ **预览侧 `stepYears:null` / `daXian:[]`**
    //   （且每次打一条 ERROR 日志），而落库侧（经把门 R3）**恒 100 / 12 步**
    //   ⇒ **"预览 ≠ 落库"**（P3 `BY-5` 实测·本批新开的分叉）。
    //   ⇒ 改在**引擎内**（不动 `deriveMingPan` 调用（原 :130）的传参形态）⇒ **对所有调用点同源**（判例㉑）。
    //   ★**不改变**「`realm` 有值 ⇒ 以 `realm` 为准」；★**不覆盖**调用方显式传入的合法 `stepYears`
    //     （`deriveMingPan(bt, g, 5000, null)` ⇒ 仍 5000）；★不加早退分支（红线 7）。
    const effectiveStepYears = realm ? getStepYearsByRealm(realm) : (stepYears == null ? 100 : stepYears);
    const normalizedBirthTime = normalizeBirthTime(birthTime);
    const { year, month, day, hour } = normalizedBirthTime;

    // 参数守卫（year 下限**保持 1**·TD-QIANLONG-EMB-6 防御在 getCharacterLifeStage 用相对校验·勿在此误伤测试 mock year）
    // ★TD-BAZIGUARD A4：上限改用 `MAX_VALID_BIRTH_YEAR`（与柱级同一常量 ⇒ **消除"外宽内窄"裂缝**；
    //   代码面因此只剩一处 `1e7` 字面量。见文件头 A1~A4 与测试 baziguard-birthyear C4c）
    // ★★TD-CALIBER C-2（HOURCHEN·2026-09-13 雷定音）hour 上限 24 ⇒ **11**：
    //   定音逐字「**birthtime.time ，用辰**」/「随意给就行，只要符合 12 时辰」⇒ `birthTime.hour` 的
    //   **单位 = 辰（0..11）**，不是 24 小时制小时。旧上限 `0..24` 是"按 24h 读"的残留（`24` 本身
    //   连 24 小时制都越界）⇒ 改后**越界值（12/14/20…）一律短路**而不是"折一次辰接着算"。
    if (!validateNumber(year, 'year', 1, MAX_VALID_BIRTH_YEAR) ||
        !validateNumber(month, 'month', 1, 12) ||
        !validateNumber(day, 'day', 1, 30) ||
        !validateNumber(hour, 'hour', 0, 11)) {
      traceFallback('birthTime', `year=${year} month=${month} day=${day} hour=${hour} 字段值无效`);
      return { error: 'birthTime 字段值无效', bazi: null, mingGong: null, shenGong: null, daXian: [], qiYun: null };
    }

    // 时辰索引（0-11）
    // ★★TD-CALIBER C-2（HOURCHEN）：**改前 = `Math.floor((hour||0)/2) % 12`**（把 24h 小时折成辰）
    //   ⇒ 与"hour 就是辰"的定音**冲突两次**：同一 hour 先被数据折一次、再被此处折一次
    //   （定音后 `20→10`，改前公式会把 10 再折成 5 ⇒ **比不改更错**，故数据与代码必须同批）。
    //   改后 = **辰位直取**：hour ∈ 0..11 即十二时辰下标，与 `HOUR_QI_TABLE` 同一坐标。
    //   ★验收锚：`hourIndex === birthTime.hour`（tests/hourchen-c2.test.js·反事实必红）。
    const hourIndex = (hour || 0) % 12;

    // 四柱（★TD-BAZIGUARD B2：**任一派生 null ⇒ 显式短路·绝不组装**——改前此处直接取 `.gan/.zhi`
    //   把硬编码假值照常组装进 mingPan，进而被写入口整体覆盖落库）
    const yearPillar = deriveYearPillar(year);
    if (!yearPillar) return failPan('年柱', `year=${year} 超出允许范围 1~${MAX_VALID_BIRTH_YEAR}`);
    const monthPillar = deriveMonthPillar(yearPillar.gan, month);
    if (!monthPillar) return failPan('月柱', `yearGan=${yearPillar.gan} month=${month} 非法`);
    const dayPillar = deriveDayPillar(year, month, day);
    if (!dayPillar) return failPan('日柱', `year=${year} month=${month} day=${day} 非法`);
    const hourPillar = deriveHourPillar(dayPillar.gan, hourIndex);
    if (!hourPillar) return failPan('时柱', `dayGan=${dayPillar.gan} hourIndex=${hourIndex} 非法`);

    // 命宫 / 身宫
    const mingGong = deriveMingGong(month, hourIndex, yearPillar.gan);
    if (!mingGong) return failPan('命宫', `month=${month} hourIndex=${hourIndex} yearGan=${yearPillar.gan} 非法`);
    const shenGong = deriveShenGong(month, hourIndex, yearPillar.gan);
    if (!shenGong) return failPan('身宫', `month=${month} hourIndex=${hourIndex} yearGan=${yearPillar.gan} 非法`);

    // 起运方向
    const direction = determineQiYunDirection(yearPillar.gan, gender);

    // 大限
    const daXian = deriveDaXian(mingGong.zhi, mingGong.gan, gender, yearPillar.gan, effectiveStepYears);

    return {
      birthTime: { ...normalizedBirthTime },
      bazi: {
        year: yearPillar,
        month: monthPillar,
        day: dayPillar,
        hour: hourPillar
      },
      mingGong,
      shenGong,
      daXian,
      qiYun: {
        direction,
        startAge: 0, // 简化版：出生即起运
        solarTerm: '', // 【预留】出生日所在节气
        daysToNextTerm: 0 // 【预留】到下一节气的天数
      },
      // ★TD-PLAYERGUARD P2-4（修③·2026-09-11 小地道）：**记"有效步长"而不是入参**。
      //   改前 `{ stepYears }` = 入参 —— 而唯一传 `null` 的调用点（`routes/userCharacterObservation.js` `deriveMingPan`（原 :130）
      //   `deriveMingPan(bt, gender, null, realm)`）会把 `null` 原样记进命盘 ⇒ 真库 2 份 UC 出现
      //   `daXianConfig.stepYears = null`（发现 3）⇒ 并让 `models/character.js` `currentStepYears`（原 :1279）的
      //   `if (currentStepYears && …)` **短路** ⇒ **修为变化重排护栏永久失效**（缺口 N1）。
      //   `effectiveStepYears`（原 :669）= `realm ? getStepYearsByRealm(realm) : (stepYears == null ? 100 : stepYears)`
      //   ⇒ 记它即记"这张盘实际是**按多少年一步**排出来的"。
      //   ★行为变更面**恰 1 处**（P0 C1 逐调用点穷举）：其余 5 处调用点的 `daXianConfig` 都是**显式覆盖**，
      //     与入参口径无关（红线 2：那 5 处覆盖是安全网·**不许删/不许改语义**）。
      //   ★`realm` 为 falsy 且 `stepYears` 是**数字**时结果仍 = 入参 ⇒ `baziguard-birthyear.test.js` `C4b 行为边界`/`C4c 源码钉`（原 :275-296）
      //     那张"不传 realm"的 8×8 矩阵**保持绿**；`stepYears == null` 时归 100（P2-8 修 N7·
      //     预览与落库同源 ⇒ 旧钉 `P5-1p` 的 `toBeNull()` 已按令改写为 `toBe(100)`）。
      daXianConfig: { stepYears: effectiveStepYears }
    };
  } catch (err) {
    traceFallback('异常', err.message);   // ★B3：连"抛异常"这条路也不静默（原仅 Logger.error）
    Logger.error('[BaziEngine] deriveMingPan 异常', err, { birthTime, gender });
    return { error: '排盘异常', bazi: null, mingGong: null, shenGong: null, daXian: [], qiYun: null };
  }
}

// ═══════════════════════════════════════════
// 运行时工具函数（带守卫）
// ═══════════════════════════════════════════

/**
 * 计算角色当前年龄（浮点数，含月）
 *
 * ★口径变更（2026-09-29·`PD-20260929-CAL-A2` 乙案·A-2 收尾登记）：上句的『**含月**』是**成文口径**，
 *   不是滞后字——`0af95c98` 提交信息「年龄计算精确到月」·`f4562b01` 头注·`d9bfcfbf` 同批行注再确认，
 *   且与会典 `18 §4.1`「含月日」那一行同源（考古档 `世录/爻变/遗迹回溯_2026-09-29_八字年龄含月疑点`）。
 *   ⇒ **本次起精度抬到含 `day`/`hour`**（委托权威 `diffInYears`）⇒ 现口径 = 浮点数·**含月/日/辰**。
 *   ★原口径**保留在案、不抹**（判例 `④-22`：原值不抹）；『含月/日/辰』四字取自 `toTotalYears`/轴家族
 *   措辞，**不是**本函数当年的设计用词。
 *
 * ★★TD-20260929-CAL-A2（乙案「改用正解」·负责人 2026-09-29 定音「A-2 可以开始」）——
 *   **承重行 = 函数体里那一行 `return diffInYears(gt, bt);`**（`⑤-19`：声明必须指得出承重行）。
 *   · 改前（五项式·`INV-20260929-CALENDAR §一 A-2` 逐字原式·**改前**位于本函数体 `:774-780`）：
 *     五项差 + `(gt.month - bt.month) / 12` ⇒ **丢 `day`/`hour` 两项** ⇒ 与正解 `|Δ| ≤ 0.083102 年`
 *     （≈30 游戏日·`INV-20260929-CALA2 §一.1.3(c)`）⇒ 年龄贴合 `stepYears` 边界时
 *     `getCurrentDaXian` 的 `Math.floor(age / stepYears)` 会**换一步**（`stepYears=100` 穷举
 *     160 组形态里 **60 组**翻转 ⇒ 改后 **0 组**）。
 *   · 为什么改（`PD-20260929-CAL-A2` §1.2 乙案）：两式 2026-06-25 **同日同批**出生（`d9bfcfbf`），
 *     且**同一笔里已写了正解**（同文件 `getCharacterLifeStage` 已用 `diffInYears(gt, bt)`）——
 *     不是设计取舍，是被落下的那一半。真档实测 **228/228 不翻** ⇒ 本次改动**当前零可观察变化**。
 *   · 改法要点（`INV-20260929-CALENDAR §5.2 F3` 给的委托式，逐字照办）：
 *     ① 参数序是（**后**, **早**）⇒ 必须 `diffInYears(gt, bt)`；反序喂入必得负
 *        （既有锚 `tests/batcha-visible-defects.test.js:149` A3-c）；
 *     ② **保留** `normalizeBirthTime`/`normalizeGameTime`（真库 2 档"平铺无元会运世"档靠其 `|| 1` 兜底）；
 *     ③ **保留**入口守卫与返回形状：非对象 ⇒ `null`；负龄 ⇒ **原样有限负数**
 *        （本函数从无"负龄 ⇒ null"分支——那是 `getCharacterLifeStage` 的行为，不外推）；
 *     ④ **不动**任何调用点、`getCurrentDaXian` 的 `stepYears` 缺省与 `Math.floor` 判据。
 *   · ★本注释内**只用符号引用、不写行号**（照 `59159ac9`（2026-09-21）「注释行号→符号引用」先例：
 *     行号会被注释自身的位移弄失真）。
 *   · 锚：`tests/cal-a2-age-parity.test.js`（A1-A3 逐样例相等 · A4 独立算术钉 · A5 行为记录 · A6 形状 · A7 真档读数）。
 *
 * @param {Object} birthTime - 出生时间（平铺 4 维亦可，缺项由 `normalizeBirthTime` 兜底）
 * @param {Object} gameTime - 当前游戏时间（**8 维**）
 *   `{ origin, epoch, cycle, era, year, month, day, hour }`（原写三维 `{ year, month, day }`·
 *   与 2026-05-15 设计稿同源·`④-22` 存原值）；平铺档缺高维时由 `normalizeGameTime` 兜底
 *   （`origin`~`day` 七项 `|| 1`·`hour` `|| 0`）。
 * @returns {Number|null}
 */
function getCharacterAge(birthTime, gameTime) {
  try {
    if (!validateObject(birthTime, 'birthTime') || !validateObject(gameTime, 'gameTime')) {
      return null;
    }
    const bt = normalizeBirthTime(birthTime);
    const gt = normalizeGameTime(gameTime);
    // ★承重行（TD-20260929-CAL-A2 乙案）：委托权威正解——年龄只此一个口径。
    return diffInYears(gt, bt);
  } catch (err) {
    Logger.error('[BaziEngine] getCharacterAge 异常', err, { birthTime, gameTime });
    return null;
  }
}

/**
 * ARC-01 · 获取角色生命阶段
 * 返回角色从出生到当前游戏时间所跨越的元/会/运/世，以及当前世中的年份
 * @param {Object} birthTime - 出生时间
 * @param {Object} gameTime - 当前游戏时间
 * @returns {Object|null} { originDelta, epochDelta, cycleDelta, eraDelta, yearInEra, totalYears }
 */
function getCharacterLifeStage(birthTime, gameTime) {
  try {
    if (!validateObject(birthTime, 'birthTime') || !validateObject(gameTime, 'gameTime')) {
      return null;
    }
    // TD-QIANLONG-EMB-6 防御（2026-09-03 雷定音·防 framework 乱跳）：
    // 只做【相对】校验——year 缺失/非数字 或 算出负龄（出生晚于当前）时拦截（返 null·不生成框架）。
    // 不用绝对下限（如<100万）：测试 mock 用 3421 等历法测试年·真实角色用百万级大荒历年——
    // 绝对阈值会误伤测试。真正的病灶是"year 缺失兜底成 1 导致超龄"与"负龄"，用相对校验捕获。
    const rawY = birthTime?.year;
    if (rawY === undefined || rawY === null || Number.isNaN(Number(rawY))) {
      Logger.warn(`[BaziEngine] getCharacterLifeStage 出生年缺失/非数字（疑似 year=1 兜底）:`, JSON.stringify({ year: rawY, hint: '请把 mingPan.birthTime.year 填大荒历绝对年(百万级·勿用1)' }));
      return null;
    }
    const bt = normalizeBirthTime(birthTime);
    const gt = normalizeGameTime(gameTime);
    const totalYears = diffInYears(gt, bt);
    // 负龄（出生晚于当前）不合理——防负龄零珠/异常
    if (totalYears < 0) {
      Logger.warn(`[BaziEngine] getCharacterLifeStage 负龄（出生晚于当前·${totalYears}）:`, JSON.stringify({ birthTime, gameTime }));
      return null;
    }
    const life = fromTotalYears(totalYears); // 当前所处阶段
    return {
      originDelta: life.origin - 1,
      epochDelta: life.epoch - 1,
      cycleDelta: life.cycle - 1,
      eraDelta: life.era - 1,
      yearInEra: life.year,
      totalYears
    };
  } catch (err) {
    Logger.error('[BaziEngine] getCharacterLifeStage 异常', err, { birthTime, gameTime });
    return null;
  }
}

/**
 * ARC-01 · 格式化出生时间显示
 * 仅当高阶层级 >1 时显示元/会/运/世
 * ★TD-CALIBER C-2（HOURCHEN·2026-09-13 雷定音）**同族核对**：本函数 `t.hour` **直读原值**渲染
 *   （`${t.hour}辰`），**从无 ÷2 折辰** ⇒ 它一直是"按辰读"的**正确**消费方；定音后与
 *   `deriveMingPan` 的 `hourIndex` **同坐标**（改前它才是唯一正确的那个，故此处**不改** ——
 *   若要把它当"24h 读"去折，反而是按来源打补丁）。
 * @param {Object} birthTime - 出生时间（`hour` = 辰位 0..11）
 * @returns {String}
 */
function formatBirthTime(birthTime) {
  try {
    if (!birthTime) return '未知时间';
    const t = normalizeBirthTime(birthTime);
    const parts = [];
    if (t.origin > 1) parts.push(`第${t.origin}元`);
    if (t.epoch > 1) parts.push(`第${t.epoch}会`);
    if (t.cycle > 1) parts.push(`第${t.cycle}运`);
    if (t.era > 1) parts.push(`第${t.era}世`);
    parts.push(`${t.year}年`);
    parts.push(`${t.month}月`);
    parts.push(`${t.day}日`);
    // ★★TD-20260917-BATCHB · E-3（雷定音 2026-09-17：「**渲染实际的时辰名**，避免再次出现混淆」）——
    //   改前 = `${t.hour}辰`（印的是**辰位下标**；24h 时代曾印出「20辰」这种不存在的时辰）。
    //   定音后 `birthTime.hour` = 辰位 0..11 ⇒ 直接查**本文件既有的地支派生表 `DIZHI`**
    //   （判例㉑ 唯一来源：不新造映射表）⇒ 印 `未时` / `子时`。
    //   ★越界值（理论不可达·0..11 由 `deriveMingPan` 与写入口双重把关）⇒ **回落到原始下标**
    //     并保留「辰」字（不静默改数、不抛）。
    const h = t.hour;
    parts.push((Number.isInteger(h) && h >= 0 && h <= 11 && DIZHI[h]) ? `${DIZHI[h]}时` : `${h}辰`);
    return parts.join('') || '未知时间';
  } catch (err) {
    Logger.error('[BaziEngine] formatBirthTime 异常', err, { birthTime });
    return '未知时间';
  }
}

/**
 * 查询角色当前处于哪一步大运
 * @param {Object} mingPan - 角色命盘
 * @param {Object} gameTime - 当前游戏时间
 * @returns {Object|null}
 */
function getCurrentDaXian(mingPan, gameTime) {
  try {
    if (!mingPan?.birthTime || !mingPan?.daXian) return null;
    const age = getCharacterAge(mingPan.birthTime, gameTime);
    if (age === null || !Number.isFinite(age)) return null;

    const stepYears = mingPan.daXianConfig?.stepYears ?? 100;
    if (!Number.isFinite(stepYears) || stepYears <= 0) return null;
    const stepIndex = Math.floor(age / stepYears);

    return mingPan.daXian[stepIndex] || null;
  } catch (err) {
    Logger.error('[BaziEngine] getCurrentDaXian 异常', err);
    return null;
  }
}

/**
 * 查询当前流年干支
 * ★TD-WRITEGUARD P2-5（2026-09-11 小地道）：不可算 ⇒ **`null`**（"该年不可算 / 流年未知"），
 *   **不再**返回硬编码 `{ gan:'甲', zhi:'子', element:'木', nayin:'海中金' }` —— 与 BAZIGUARD B1 同一命题：
 *   `甲子` 是真实存在且高频的干支，与真值**不可区分** ⇒ 假流年无法被任何诚实性护栏察觉，
 *   且 `element:'木'` 会连带把 `_buildAcquiredObservation` 的 `bias` 假报成 `震`（"由假变无"是预期变化）。
 * @param {Number} currentYear - 当前游戏年
 * @returns {Object|null} { gan, zhi, element, nayin }；不可算 ⇒ `null`
 */
function getCurrentLiuNian(currentYear) {
  try {
    if (!validateNumber(currentYear, 'currentYear')) {
      traceLiuNianUnavailable(`currentYear=${currentYear} 非法（须有限数）`);
      return null;
    }
    const offset = ((currentYear - 4) % 60 + 60) % 60;
    const gan = TIANGAN[offset % 10];
    const zhi = DIZHI[offset % 12];
    return {
      gan, zhi,
      element: TG_ELEMENT[gan],
      nayin: NAYIN_TABLE[gan + zhi] || ''
    };
  } catch (err) {
    Logger.error('[BaziEngine] getCurrentLiuNian 异常', err, { currentYear });
    traceLiuNianUnavailable(`currentYear=${currentYear} 异常：${err.message}`);
    return null;
  }
}

/**
 * 八字共振计算
 * @param {Object} mingPan - 角色命盘
 * @param {Object} celestial - 当前天象（来自 celestialEngine）
 * @returns {Object} { score, level, description }
 */
function calculateBaziResonance(mingPan, celestial) {
  try {
    if (!mingPan?.bazi?.day) {
      return { score: 0, level: 'neutral', description: '无命盘' };
    }

    const dayElement = mingPan.bazi.day.element; // 日主五行
    const celestialElement = celestial?.composite?.element || '水';

    // 五行生克关系
    const generates = { '木': '火', '火': '土', '土': '金', '金': '水', '水': '木' };
    const overcomes = { '木': '土', '土': '水', '水': '火', '火': '金', '金': '木' };

    let score = 0;
    const effects = [];

    if (generates[celestialElement] === dayElement) {
      score += 0.3;
      effects.push('天时生我，气运相助');
    } else if (overcomes[celestialElement] === dayElement) {
      score -= 0.3;
      effects.push('天时克我，气运受压');
    } else if (generates[dayElement] === celestialElement) {
      score -= 0.1;
      effects.push('我泄于天，需防耗散');
    } else if (overcomes[dayElement] === celestialElement) {
      score += 0.1;
      effects.push('我制于天，可掌主动');
    }

    return {
      score: Math.max(-1, Math.min(1, score)),
      level: score > 0.2 ? 'boost' : score < -0.2 ? 'suppress' : 'neutral',
      description: effects.join('，') || '天时平淡，无大起大落'
    };
  } catch (err) {
    Logger.error('[BaziEngine] calculateBaziResonance 异常', err, { mingPan, celestial });
    return { score: 0, level: 'neutral', description: '计算异常' };
  }
}

// ═══════════════════════════════════════════
// 导出
// ═══════════════════════════════════════════

/**
 * 八字 Prompt 行（NPC 与玩家统一标准——2026-08-03 雷定音）
 *
 * 此前 NPC 八字在 dialogueContextBuilder._buildSaveContext 内联构建，
 * 玩家八字全不注入（QMZ-20260803-002）。提取为唯一标准实现：
 * NPC 与玩家共用此函数，格式不得再分叉。
 *
 * @param {Object} mingPan - 命盘（含 bazi 四柱/mingGong/qiYun/birthTime）
 * @param {Object} gameTime - 当前游戏时间（算大运/流年）
 * @param {Object} [options]
 * @param {String} [options.header='【先天八字】'] - 段名（玩家侧用「【先天八字·玩家】」区分）
 * @returns {String[]} 空数组 = 无命盘
 */
function buildPromptLines(mingPan, gameTime, options = {}) {
  if (!mingPan?.bazi) return [];
  const header = options.header || '【先天八字】';
  const lines = [header];
  const bazi = mingPan.bazi;
  lines.push(`${bazi.year.gan}${bazi.year.zhi} ${bazi.month.gan}${bazi.month.zhi} ${bazi.day.gan}${bazi.day.zhi} ${bazi.hour.gan}${bazi.hour.zhi}`);
  if (mingPan.mingGong?.position) {
    lines.push(`命宫：${mingPan.mingGong.position}（${mingPan.mingGong.hexagram}）`);
  }
  if (mingPan.qiYun?.direction) {
    lines.push(`起运：${mingPan.qiYun.direction}`);
  }
  if (gameTime && mingPan.birthTime) {
    const age = getCharacterAge(mingPan.birthTime, gameTime);
    const currentDaXian = getCurrentDaXian(mingPan, gameTime);
    const currentLiuNian = getCurrentLiuNian(gameTime.year || 1);
    if (currentDaXian) {
      lines.push(`当前大运（${age?.toFixed(1) || '?'}岁）：${currentDaXian.gan}${currentDaXian.zhi}·${currentDaXian.nayin}（${currentDaXian.startAge}-${currentDaXian.endAge}岁）`);
    }
    // ★TD-WRITEGUARD P2-5：守卫照 `if (currentDaXian)`（原 :857）对 `currentDaXian` 的**既有先形**。
    //   `currentLiuNian`（原 :860）原为**无守卫直取** `.gan/.zhi/.nayin` ⇒ `getCurrentLiuNian` 改返 `null` 后会 `TypeError`；
    //   而本函数**无 try/catch**、调用方 `services/dialogueContextBuilder.js` `buildPromptLines` 调用（原 :290-297）**有** try/catch
    //   ⇒ 真后果是**整段【先天八字】从 prompt 里静默消失**（比"假流年"更隐蔽）⇒ 故与 P2-5.1 **必须同批**。
    if (currentLiuNian) {
      lines.push(`流年：${currentLiuNian.gan}${currentLiuNian.zhi}·${currentLiuNian.nayin}`);
    }
  }
  return lines;
}

module.exports = {
  buildPromptLines,
  deriveMingPan,
  deriveYearPillar,
  deriveMonthPillar,
  deriveDayPillar,
  deriveDayPillarExact, // 预留接口
  deriveHourPillar,
  deriveMingGong,
  deriveShenGong,
  deriveDaXian,
  determineQiYunDirection,
  getCharacterAge,
  getCharacterLifeStage,
  formatBirthTime,
  getCurrentDaXian,
  getCurrentLiuNian,
  calculateBaziResonance,
  getStepYearsByRealm,
  // ★TD-BEADGUARD P2·A4 接线：出生年下限常量的**唯一权威出口**（消费者 services/birthTimeGuard.js）
  MIN_VALID_BIRTH_YEAR,
  // ★TD-BAZIGUARD P2·A1/A3：出生年**数量级上限**（与入口外层守同源）·大限**步长**上限（不同域）
  MAX_VALID_BIRTH_YEAR,
  MAX_STEP_YEARS,
  // 常量导出（供测试和外部使用）
  CONSTANTS: {
    TIANGAN, DIZHI, TG_ELEMENT, TG_YINYANG, DIZHI_ELEMENT,
    DIZHI_CANGGAN, NAYIN_TABLE, WUHU_DUN, WUSHU_DUN,
    MONTH_TO_DZ_INDEX, DZ_TO_HEXAGRAM, TWELVE_HOUSES,
    REALM_STEP_YEARS
  }
};