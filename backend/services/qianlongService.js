/**
 * qianlongService — 潜龙珠服务（TD-QIANLONG-A V4·2026-08-31）
 *
 * 职责（定音⑥计数口径铁律：存储/计算一律完成数——toTotalYears/getCharacterLifeStage 直出；
 *       「第X运」序数词只在本服务 ageTag 渲染处出现=展示层产物）：
 *   1. computeAgeProfile      — 年龄剖面（薄封装 baziEngine.getCharacterLifeStage·禁重写换算）
 *   2. inferTopLayer          — 层级判定（阈值字面取 time-hierarchy 常量·防漂移·T3 边界转正式）
 *   3. generateFrameworkBeads — 框架珠生成（每层一颗骨架·零 AI 模板文案·M9 spacetime 形状）
 *   4. buildDrillDownPath     — 转折点下钻坐标路径（纯函数·定音①·TD-B 编辑器消费）
 *   5. recall                 — 潜龙珠旁路召回（M2：与 recallByTimeWindow 语义不合窗·独立小查询；
 *                               M3：签名含 gameId+saveId——存档隔离铁律）
 *   6. planFrameworkRegen     — 重建计划（纯函数·TD-A2）：pristine 骨架可拆、填肉框架与事件珠永不触碰、保肉不双生
 *   7. ensureFrameworkBeads(ForAllSaves) — 幂等确保/强制重建（TD-A2·创建时钩子+regenerate 端点共用）
 *
 * 红线：time-hierarchy.js / baziEngine.js 本体零改动（只调用）；零 AI；不查 Character 模型
 * （tags 合流归调用方·N5 分层纪律·照 recallByTimeWindow 不查 Character 先形）。
 *
 * TD-A2 拆骨纪律（2026-08-31·雷准补件）：force 重建只拆「 pristine 骨架珠」（summary 含
 * PRISTINE_MARKERS 模板语）——玩家填过血肉的框架珠与一切事件珠（yaobian）绝不在删除面。
 *
 * 分层取法常数（M7 三分支明文化先例·照 135 清单 §4.5）：
 *   ERA_FRAMEWORK_RECENT = 4  — 世级框架珠取最近 4 颗（含进行中世）
 *   EVENT_BEAD_RECENT    = 6  — 爻变事件珠取最近 6 颗（F4 变更：现事件珠全取·常量保留兼容导出）
 *   RECALL_HARD_LIMIT    = 12 — recall 总条目上限（内存裁剪最后一步）
 */
const { TIME_HIERARCHY, LAYER_NUM_BY_TYPE, toTotalYears, fromTotalYears, hostSpanYears } = require('../config/time-hierarchy');
const baziEngine = require('./baziEngine');
const Logger = require('../utils/logger');
const YaoProfileBuilder = require('./yaoProfileBuilder');
// TD-PLAYERGUARD2 P2-1（2026-09-12 小地道）：owner 语义的**唯一权威定义处**（两表分流在 ownerResolver 内）。
//   本文件只消费 `normalizeOwnerType`（默认值契约）+ 两个常量；**不**在此再写一套 ownerType 映射。
const ownerResolver = require('./ownerResolver');
const relationshipPairViewService = require('./relationshipPairViewService');   // ★TD-20261124-RELIDPAIR-RECALL：owner 直链跨 owner 解珠
// TD-QIANLONG P-1（快照写侧改造）：buildFrameworkBeads 建 birthSnapshot 用到本命卦六爻基线 + yaoArray 兜底。
// 无循环依赖（houtianStateEngine/nayiaEngine 不 require qianlongService·已验证）——故置顶部·与 baziEngine 同风格。
const HoutianStateEngine = require('./houtianStateEngine');
const nayiaEngine = require('./nayiaEngine');
const { getHexagramLineBits, CONSTANTS: CE_CONSTS } = require('./celestialEngine');

const ERA_FRAMEWORK_RECENT = 4;
const YEAR_FRAMEWORK_RECENT = 4;   // TD-B V0·B3：年框架珠取最近 4 颗（含进行中年·照 ERA 先形）
const EVENT_BEAD_RECENT = 6;
const RECALL_HARD_LIMIT = 12;

// ★TD-BEADGUARD P2·A1（2026-09-10 小地道）：框架珠**跨度上界护栏**（100 万年）。
//   病：`birthTime.year` 落成 1（页面默认值 / `year||1` 兜底 / 模型 `default:1` 三处来源）
//       ⇒ 跨度 1,269,998 年 ⇒ `generateFrameworkBeads` 运珠生成（原 :123）3,527 + 世珠生成（原 :145）42,334 = **45,861 颗**（纯函数层确定爆点）。
//   药：**相对跨度**（`profile.totalYears` = `baziEngine.getCharacterLifeStage` 产出）超上界即**拒产**。
//   ★为何用相对跨度而非绝对年下限：`time-hierarchy` 的「历法起点」**不可依赖**——
//     `TimeEngine.getCalendar` 对同一 gameId 有**两条 calendarconfigs**（大荒历 1270000 / 大荒轩辕历 15）
//     且 `findOne` **无排序**（令 §五.1）⇒ 若某次返回轩辕历那条，绝对年下限会**误拒一切**。
//   ★阈值依据（红线 3「不许砍合法万岁级」）：真库 NPC 出生年 122.03 万~126.98 万，产出跨度最大者
//     小十七 **49,699 年**（李长风 29,999 · 林婉 199 · 雷要的 300 岁）⇒ 100 万年的上界**只拦荒谬**，
//     对现存全部真实角色**零影响**（回归靶 T-2）。
const MAX_FRAMEWORK_AGE_YEARS = 1000000;

// TD-B2·B2-01（丙案·E1 定音）：模板层哨兵档——角色过去正源（作者写一次·众档物化汲取）。
// 全工程唯一权威常量，禁散写字面量；哨兵永不进真实档统计/召回/凝练（143 清单 §一①普查）。
const TEMPLATE_SAVE_ID = '__template__';

// ★TD-PLAYERGUARD2 P2-1（2026-09-12 小地道·判例㉓「默认值就是契约」）：
//   本服务全部 owner-agnostic 入口的 `ownerType` **缺省值 = 'character'**（H-1 的基石）
//   ⇒ **NPC 侧调用方一律不传** ⇒ 行为与参数化前**逐字相同**（硬验收见 P5-1 的 A/B 对照）。
const DEFAULT_OWNER_TYPE = ownerResolver.DEFAULT_OWNER_TYPE;      // 'character'
const PLAYER_OWNER_TYPE = ownerResolver.OWNER_TYPE_PLAYER_CHARACTER;   // 'playerCharacter'

/**
 * 1. 年龄剖面（薄封装证：换算全部来自 baziEngine/time-hierarchy·本函数零换算逻辑）
 * @param {Object} birthTime - 八维出生时间（mingPan.birthTime·year 允许绝对年序用法·T2 附带发现存照）
 * @param {Object} gameTime  - 当前八维游戏时间
 * @returns {Object|null} { totalYears, cycleCount(完成运), eraCountTotal(完成世·全局), yearCount(完成年·TD-B V0), birthTotal }
 */
function computeAgeProfile(birthTime, gameTime) {
  const life = baziEngine.getCharacterLifeStage(birthTime, gameTime);
  if (!life) return null;
  const totalYears = life.totalYears || 0;
  return {
    totalYears,
    // ★D1（2026-09-13 定音）：会数（完成会）——生成器补齐会级珠的唯一来源（判例㉑ 单入口·勿在别处再算）
    epochCount: Math.floor(totalYears / TIME_HIERARCHY.YEARS_PER_EPOCH),
    cycleCount: Math.floor(totalYears / TIME_HIERARCHY.YEARS_PER_CYCLE),   // 完成运数（定音⑥）
    eraCountTotal: Math.floor(totalYears / TIME_HIERARCHY.YEARS_PER_ERA),  // 完成世数·全局（135 清单 §4.3）
    yearCount: Math.floor(totalYears),                                     // 完成年数（TD-B V0·D4 改判「凡人之过去」）
    birthTotal: toTotalYears(birthTime)
  };
}

/**
 * 2. 层级判定（T3 实测边界转正式·阈值取 TIME_HIERARCHY 常量勿硬编码）
 * @param {Number} totalYears - 完成数年
 * @returns {{ top: String, label: String }}
 */
function inferTopLayer(totalYears) {
  if (totalYears >= TIME_HIERARCHY.YEARS_PER_EPOCH) return { top: 'epoch', label: '会/元级（万岁）' };
  if (totalYears >= TIME_HIERARCHY.YEARS_PER_CYCLE) return { top: 'cycle', label: '运/世级（千岁）' };
  if (totalYears >= TIME_HIERARCHY.YEARS_PER_ERA) return { top: 'era', label: '世/年级' };
  return { top: 'year', label: '年/月/日/辰级（凡人）' };
}

/**
 * 3. 框架珠生成（定音①④：每层一颗骨架·零 AI 模板·玩家/编辑器填血肉）
 * 完成数口径：运级珠=完成运（cycleCount 颗·无进行中运珠·135 清单 §9.2「201 岁→运级 0」实证）；
 *             世级珠=完成世（eraCountTotal 颗）+ 当前世进行中 1 颗（恒有——她总活在某一世里）。
 * M9 spacetime 形状：各珠=该层起点八维（toTotalYears/fromTotalYears 实算·birthTime.year
 *             绝对年序用法勿假设规范分布）·month/day=1·hour=-1·hourName:'映'
 *             （seed-world-beads.js `beads.push` 日/月/年珠现役先形（原 :215-283））。
 * @param {Object} p - { character, gameTime, gameId, saveId, ownerType?, origin? }
 *   ★`ownerType` 缺省 `'character'`（H-1·判例㉓）；`origin` 仅用于埋点归因（如 `'编辑器'`/`'开档'`）
 * @returns {Array} beadData 数组（每项可直接传 chronicleService.record）
 */
function generateFrameworkBeads({ character, gameTime, gameId, saveId, ownerType, origin = '' }) {
  // ★P2-1：owner-agnostic 参数化（默认 'character'）。★**禁止**在函数内按调用来源分支写 ownerType
  //   （= 按来源打补丁·判例㉑）——归属只由入参决定，分流只发生在 ownerResolver 内。
  const owner = ownerResolver.normalizeOwnerType(ownerType);
  const isPlayerOwner = owner === PLAYER_OWNER_TYPE;
  const birthTime = character?.mingPan?.birthTime;
  // ★TD-PLAYERGUARD2 P2-8·C-1（2026-09-12 小地道）：「**尚未排盘**」的判据（**只对玩家维度收窄**）。
  //
  // ── 为什么不能只看 `!birthTime`（实测抓获·非推测）─────────────────────────────────
  //   `models/userCharacter.js` `mingPan.birthTime`（原 :288-297）是**带默认值的嵌套路径**
  //   ⇒ `new UserCharacter({userId,name})`（玩家从没填过生辰）落库形态 = `birthTime.year = 1`
  //     + year/day 两柱干空（`bazi.year.gan === '' && bazi.day.gan === ''`）。
  //   实测：这种"从没填过生辰"的 UC 直接 `generateFrameworkBeads` ⇒ **124 颗珠**
  //   （跨度 3420 年 < 跨度护栏 100 万年 ⇒ 护栏**拦不住**，因为它拦的是"量纲错乱"不是"没排过盘"）。
  //   ⇒ 若只判 `!birthTime`，C-1「未排盘 ⇒ 零珠」在**真机可达的唯一形态**上**恒不成立**
  //     （模型默认值让"缺失"永不可达）⇒ TP-3 必红。
  //
  // ── 判据（三条·都要求"玩家维度"·判例㉒ 诚实归因）──────────────────────────────────
  //   ① `birthTime` 真缺失（裸写入/旧档形态）；
  //   ② `birthTime` 在、`year === 1`（**schema 默认值** = "从没填过"的落库签名）、且**year/day 两柱干空**
  //      （= 从没排过盘：填过生辰的玩家必被服务端把门 R3 现算 ⇒ year/day 两柱必非空）。
  //   ★②**不会**误伤"真·生于大荒历元年"的玩家：那种玩家一填生辰就把门就现算了盘 ⇒ year/day 两柱非空 ⇒ 正常产珠。
  //
  // ── ★P2-11（2026-09-12·P3 反核建议 + 主会话授权并入本轮）：为什么②必须补 `year === 1` 前置──────
  //   P3 猎到一条**真实可达的反例面**（`tmp-p3g-c1-probe2.txt` 靶 B·实测原文）：
  //     `birthTime.year = 3400`（**合法生年**）+ `bazi = {}`/`null`/缺键 ⇒ 加前置**之前**：
  //       玩家维度 **0 颗**（被判"尚未排盘"）｜同一份生辰当 NPC = **22 颗** ⇒ **该产珠却不产**（**假阴性**）。
  //   可达面 = 把门抛错被 `routes/userCharacters.js` `catch (guardErr)`（原 :311-314）的 `try/catch` 吞掉后 `findOneAndUpdate` 直透，
  //     以及把门（`2026-09-11` 才立）之前的裸集合写入/旧档。
  //   实读核实：真库 3 个 UC **均不在该形态**（生年 1269700/2/1296800·year/day 两柱皆非空）。
  //   ⇒ 「year/day 两柱干空」**单独不足以**判"未排盘"（它只是"没排过盘"的**必要**条件）；"schema 默认签名
  //      `year === 1`" 才是**充分**的那一半 ⇒ 两条同时满足才判零珠。
  //   ★本前置**只**收窄②：①（`birthTime` 真缺失）一字不动；`year === 1` 且 year/day 两柱**非空**（真·生于元年
  //     且已排盘）照旧正常产珠 ⇒ **不误伤**（P3 §2(d)① 已验证此格·本批保留其断言）。
  //   ★**NPC 维度一字不动**（H-1）：本条只对 `ownerType === 'playerCharacter'` 生效。
  const panYearGan = character?.mingPan?.bazi?.year?.gan;
  const panDayGan = character?.mingPan?.bazi?.day?.gan;
  /** `birthTime.year` 是否仍是 schema 默认值（`models/userCharacter.js` `birthTimeFields` 工厂（原 :293）`year: { type: Number, default: 1 }`） */
  const birthYearIsSchemaDefault = Number(birthTime?.year) === 1;
  const neverPanned = isPlayerOwner && !!birthTime && birthYearIsSchemaDefault && !(panYearGan || panDayGan);
  // ① 「**输入缺**」态（无 birthTime = 尚未排盘 / 无 gameTime = 未开档或调用方漏传）：
  //    ★这不是"拒产"，是"没有可产的输入" ⇒ 令 §二 A2 的针**不覆盖**此态（也不该覆盖：否则日志噪声）。
  if (!birthTime || !gameTime) {
    // ★TD-PLAYERGUARD2 P2-9·A3（2026-09-12）：C-1 判据的**销账锚**——`birthTime` 缺失 = 「尚未排盘」
    //   是**合法终态**（BEADGUARD 定音：八维生辰框不填就不送）⇒ 零珠是**正确行为**，不是失败。
    //   只在**玩家角色**维度的这个入口打针（判例㉒：把"合法终态"与"失败"在日志面分开；
    //   NPC 侧此态保持零噪音 = 行为零变化）。
    if (isPlayerOwner && !birthTime) {
      try {
        const { probe } = require('../utils/probeLogger');
        probe('PLAYERGUARD2-未排盘零珠', `玩家=${character?.name || character?.characterName || '(无名)'} 结果=尚未排盘·零珠（合法终态·非错误） 依据=birthTime 缺失`);
      } catch (_) { /* 埋点静默（只包埋点本身） */ }
    }
    return [];
  }
  // ② C-1 第二形态（真机可达态）：命盘仍是 schema 默认（生年=1 **且** year/day 两柱干空）= 从没排过盘 ⇒ 零珠（合法终态）
  if (neverPanned) {
    Logger.info(`[QianlongService] 尚未排盘：玩家 ${character?.name || '(无名)'} 的 mingPan year/day 两柱干空（生辰未填）→ 零珠（合法终态·非错误）`);
    try {
      const { probe } = require('../utils/probeLogger');
      // ★候-③ 定音（雷 2026-09-12·选 B「只改措辞」）：针文措辞必须与**实现**逐字对齐——
      //   实现是 `!(panYearGan || panDayGan)` = **year/day 两柱干空**（`month`/`hour` 有值仍判未排盘），
      //   旧针文写「四柱空」= **措辞宽于实现** ⇒ 下一个维护者按措辞改代码会悄悄改变行为（判例㉓ 家族）。
      probe('PLAYERGUARD2-未排盘零珠', `玩家=${character?.name || '(无名)'} 结果=尚未排盘·零珠（合法终态·非错误） 依据=year/day 两柱干空且生年=1（schema 默认签名·生辰未填）`);
    } catch (_) { /* 埋点静默（只包埋点本身） */ }
    return [];
  }
  const name = character.characterName || character.name || '';
  const profile = computeAgeProfile(birthTime, gameTime);

  // ② 「**输入在、但换算不出**」态 —— ★A2「拒产绝不静默」的**未覆盖支路**
  //    （TD-BEADGUARD P2 收尾补钉·据小天道 P3 反核 H 条·主会话 2026-09-10 裁定）：
  //    可达且**真实**的静默 0 珠 = 「**有限但超前于当下**」的生年（如 year=1270001 > 当下 1270000）——
  //    它**过写入口守**（`birthTimeGuard` 只管 100 万**下限**）⇒ 200 落库 ⇒ 此处**负龄** ⇒
  //    `computeAgeProfile` 返 null ⇒ 在 A1 跨度护栏**之前**就 `return []` ⇒ 0 珠·且此前**只有**
  //    `baziEngine.getCharacterLifeStage` 一行 `Logger.warn 负龄`、`S48-潜龙珠拒产` **不落**。
  //    ⇒ 与 ① 合成一个"含糊针"会丢掉判别力（"没填" vs "填了个未来年"是两种完全不同的病灶），
  //      故**单独立针** `S48-潜龙珠无龄可产`，针文含**原因**，与 ① 严格分离。
  if (!profile) {
    const rawYear = birthTime?.year;
    let reason = '换算不出（未知）';
    if (rawYear === undefined || rawYear === null || Number.isNaN(Number(rawYear))) {
      reason = '出生年缺失/非数字';
    } else if (toTotalYears(gameTime) < toTotalYears(birthTime)) {
      reason = '负龄（出生晚于当下）';
    }
    Logger.warn(`[QianlongService] 潜龙珠无龄可产：角色 ${name || '(无名)'} 原因 ${reason}`
      + ' → 本角色本档不生成框架珠（输入在但换算不出·与"输入缺"不同态）');
    try {
      const { probe } = require('../utils/probeLogger');
      probe('S48-潜龙珠无龄可产', `角色=${name || '(无名)'} 原因=${reason} 珠数=0`);
    } catch (_) { /* 埋点静默（只包埋点本身） */ }
    return [];
  }

  // ── ★TD-BEADGUARD P2·A1：跨度上界护栏（**权威兜底·owner-agnostic·不依赖历法**）──
  // 拒产**绝不静默**（A2）：必须 Logger.warn + `S48-潜龙珠拒产` 针（针文本用**名非ID**）。
  // 语义：`totalYears` 是**相对跨度**（当下 − 出生），与历法起点无关 ⇒ 双历法不确定（§五.1）打不到它。
  // 若这里拦下，说明生年量纲错乱（如落成 1）——正是 45,861 颗的入口，宁可零珠+留痕，不可爆量。
  if (profile.totalYears > MAX_FRAMEWORK_AGE_YEARS) {
    const span = Math.floor(profile.totalYears);
    Logger.warn(`[QianlongService] 潜龙珠拒产：角色 ${name || '(无名)'} 跨度 ${span} 年 > 阈值 ${MAX_FRAMEWORK_AGE_YEARS} 年`
      + '（疑 mingPan.birthTime.year 量纲错乱·如落成 1）→ 本角色本档不生成框架珠');
    try {
      const { probe } = require('../utils/probeLogger');
      probe('S48-潜龙珠拒产', `角色=${name || '(无名)'} 跨度=${span} 珠数=拒产 阈值=${MAX_FRAMEWORK_AGE_YEARS}`);
    } catch (_) { /* 埋点静默（只包埋点本身） */ }
    return [];
  }

  const ownerId = String(character._id || character.id || '');
  if (!ownerId) return [];
  const beads = [];

  // TD-QIANLONG P-1（P-1 快照写侧改造）：潜龙珠框架珠 yaoProfile（含本命卦先天快照 birthSnapshot）。
  // 三轨分离（Q1）：yaoProfile=该珠此刻滑动卦 / character.congenital=本命卦 / fieldHexagram=场域卦。
  // 框架珠此刻滑动卦（hexagram）由作者 Q4 补写（qianlong-flesh-fill 流程·先天卦定死·后天变爻卦作者补），
  // 故此处置 hexagram=''；birthSnapshot=本命卦先天快照（基础层·八定永不改·P-1 快照写侧根治）。
  // 独立构造 birthSnapshot（不依赖 fromCharacter 被改造后的 charState 逻辑·generateFrameworkBeads 无 charState）：
  //   HoutianStateEngine.congenitalLines(congenitalHex) → 本命卦六爻 0/1 基线；nayiaEngine.deriveHexagram 作 yaoArray 兜底。
  const congenitalHex = character?.congenital?.hexagram?.name;
  let frameworkYaoProfile;
  if (congenitalHex) {
    const congLines = HoutianStateEngine.congenitalLines(congenitalHex);
    const congYaoArray = congLines
      ? congLines
      : (nayiaEngine.deriveHexagram(congenitalHex)?.lines?.map(l => l.value ?? 0) || []);
    frameworkYaoProfile = {
      ...YaoProfileBuilder.createEmpty(owner),
      hexagram: '',
      birthSnapshot: {
        yaoArray: congYaoArray,
        yaoOffsets: [],
        lines: congYaoArray.map(v => (v === 1 ? '阳' : '阴')),
        version: 1,
        at: character?.mingPan?.birthTime ?? null   // 本命卦先天快照 at=出生时刻（mingPan.birthTime·权威源）
      }
    };
  }

  // ★D1（2026-09-13 雷定音·DESIGN-20260913-QIANLONG-HIERARCHY）：**会级框架珠补齐**。
  //   病：设计口径是 `{cycle, epoch, era, year}`（`time-hierarchy.js` 旧注与下钻链 `DRILL_PARENT_LAYER.epoch` 都以为有会），
  //       消费侧白名单（`FRAMEWORK_LAYERS`/`HOST_SPAN_YEARS`）**也早已含 `epoch`**，**唯独生成器不产** ⇒
  //       「有脚手架、无实例」：下钻链的顶层永远点不开（真机：李长风 3 万岁只有 83 运 + 1000 世，**0 颗会**）。
  //   药：照抄 `cycle` 循环形状，口径一致 = **完成会 + 当前会进行中**（凡龄角色 <10800 岁 ⇒ 恒 0 颗，
  //       与 `era`/`year` 的"按龄选层"既有逻辑同构）。
  //   序：高位在前（会 → 运 → 世 → 年），与层级高低一致（元级本批**只预留宿主**·不产珠·见 D2）。
  const epochTotal = profile.epochCount;
  for (let e = 1; epochTotal > 0 && e <= epochTotal + 1; e++) {
    const isCurrent = e === epochTotal + 1;
    const st = fromTotalYears(profile.birthTotal + (e - 1) * TIME_HIERARCHY.YEARS_PER_EPOCH);
    beads.push({
      gameId, saveId,
      layerType: 'epoch', layer: 7,
      spacetime: { ...st, month: 1, day: 1, hour: -1, hourName: '映' },
      ownerType: owner, ownerId,
      narrativeDensity: 'skeleton',
      summary: isCurrent
        ? `第${e}会（进行中）：${name}当前所处之会（10800年跨度·正在书写）`
        : `第${e}会框架：${name}的第${e}会（10800年跨度·此段待叙事填充）`,
      ageTag: isCurrent ? `第${e}会·进行中` : `第${e}会`,
      eventType: 'consolidated',
      qianlong: true,
      source: 'qianlong_framework',
      yaoProfile: frameworkYaoProfile ? { ...frameworkYaoProfile, birthSnapshot: frameworkYaoProfile.birthSnapshot } : undefined
    });
  }

  // 运级框架珠（完成运·i=1..cycleCount）
  for (let i = 1; i <= profile.cycleCount; i++) {
    const st = fromTotalYears(profile.birthTotal + (i - 1) * TIME_HIERARCHY.YEARS_PER_CYCLE);
    beads.push({
      gameId, saveId,
      layerType: 'cycle', layer: 6,
      spacetime: { ...st, month: 1, day: 1, hour: -1, hourName: '映' },
      ownerType: owner, ownerId,
      narrativeDensity: 'skeleton',
      summary: `第${i}运框架：${name}的第${i}运（360年跨度·此段待叙事填充）`,
      ageTag: `第${i}运`,
      eventType: 'consolidated',
      qianlong: true,
      source: 'qianlong_framework',
      yaoProfile: frameworkYaoProfile ? { ...frameworkYaoProfile, birthSnapshot: frameworkYaoProfile.birthSnapshot } : undefined
    });
  }

  // 世级框架珠（完成世·j=1..eraCountTotal）+ 当前世进行中（恒 1 颗）
  // TD-B V0 裁量存照 D-C2（139 清单 B2 注记与现地不符修正）：era 循环原状凡龄（eraTotal=0）时
  // 并非全空——恒产 1 颗「第1世·进行中」，与年级珠叠加成双锚冗余；凡龄跳过世循环，
  // 凡人框架=纯年珠（inferTopLayer「年/月/日/辰级（凡人）」语义+D4 改判一致）。
  const eraTotal = profile.eraCountTotal;
  for (let j = 1; eraTotal > 0 && j <= eraTotal + 1; j++) {
    const isCurrent = j === eraTotal + 1;
    const st = fromTotalYears(profile.birthTotal + (j - 1) * TIME_HIERARCHY.YEARS_PER_ERA);
    beads.push({
      gameId, saveId,
      layerType: 'era', layer: 5,
      spacetime: { ...st, month: 1, day: 1, hour: -1, hourName: '映' },
      ownerType: owner, ownerId,
      narrativeDensity: 'skeleton',
      summary: isCurrent
        ? `第${j}世（进行中）：${name}当前所处之世（30年跨度·正在书写）`
        : `第${j}世框架：${name}的第${j}世（30年跨度·此段待叙事填充）`,
      ageTag: isCurrent ? `第${j}世·进行中` : `第${j}世`,
      eventType: 'consolidated',
      qianlong: true,
      source: 'qianlong_framework',
      yaoProfile: frameworkYaoProfile ? { ...frameworkYaoProfile, birthSnapshot: frameworkYaoProfile.birthSnapshot } : undefined
    });
  }

  // 年级框架珠（TD-B V0·D4 改判「凡人之过去」）：凡龄角色（eraCountTotal=0·未满一世）产年框架珠——
  // 完成年数颗 + 当前年进行中 1 颗（她总活在某一年里）；≥30 岁面零变化（eraCountTotal>0 不走此支路）。
  // 30 岁生日珠形跳变（30 颗年珠→2 颗世珠）=层级判定边界·展示层自然现象（139 清单 M6 留观）。
  if (eraTotal === 0) {
    const yearTotal = profile.yearCount;
    for (let k = 1; k <= yearTotal + 1; k++) {
      const isCurrent = k === yearTotal + 1;
      const st = fromTotalYears(profile.birthTotal + (k - 1));
      beads.push({
        gameId, saveId,
        layerType: 'year', layer: 4,
        spacetime: { ...st, month: 1, day: 1, hour: -1, hourName: '映' },
        ownerType: owner, ownerId,
        narrativeDensity: 'skeleton',
        summary: isCurrent
          ? `第${k}年（进行中）：${name}当前所处之年（正在书写）`
          : `第${k}年框架：${name}的第${k}年（此段待叙事填充）`,
        ageTag: isCurrent ? `第${k}年·进行中` : `第${k}年`,
        eventType: 'consolidated',
        qianlong: true,
        source: 'qianlong_framework',
        yaoProfile: frameworkYaoProfile ? { ...frameworkYaoProfile, birthSnapshot: frameworkYaoProfile.birthSnapshot } : undefined
      });
    }
  }

  // S48 生产针（TD-QIANLONG-A V7·条件针·无生成不记）
  if (beads.length) {
    const { probe } = require('../utils/probeLogger');
    probe('S48-潜龙珠生成', `角色=${name} 层级=${inferTopLayer(profile.totalYears).top} 完成年=${Math.floor(profile.totalYears)} 珠数=${beads.length} gameId=${gameId} saveId=${saveId}`);
    // ★TD-PLAYERGUARD2 P2-9·A2（2026-09-12）：玩家珠生成的**销账锚**（本批 TP-2 免手工查库）。
    //   只在玩家维度打（NPC 侧零噪音=行为零变化）；层级分布用"名"表达（layerType 计数）。
    if (isPlayerOwner) {
      try {
        const byLayer = beads.reduce((m, b) => { m[b.layerType] = (m[b.layerType] || 0) + 1; return m; }, {});
        const layerText = Object.keys(byLayer).map(k => `${k}×${byLayer[k]}`).join('/');
        probe('PLAYERGUARD2-玩家珠生成', `玩家=${name || '(无名)'} 书=${gameId} 珠数=${beads.length} 层=${layerText} 来源=${origin || '未标'}`);
      } catch (_) { /* 埋点静默（只包埋点本身） */ }
    }
  }
  // ★SURGE-20260920-U4（GW-20260920-028 · goal-ef19432 R7 · 2026-09-21）：框架珠实体锚补齐。
  //   R3 普查实证：本函数（第三条凝练珠产珠路径·GW-023 当年只修了 condenserQueue 一条）从不填实体锚
  //   ⇒ 角色框架珠 50109/50147 缺 characterAnchor.characterId · 势力框架珠 factionAnchor 空壳
  //   19986/19986 ⇒ 观测台 characterId/factionId 过滤视图结构性查不到（API 实证：3516 银蕊锚路 6 vs
  //   主路 114=108 颗隐身）。治理语义 = GW-023 已定音先例（characterAnchor 补锚+回填）的框架珠面延伸：
  //   character/playerCharacter → characterAnchor{characterId, characterName}（ownerId 即角色 id·玩家 UC 同）；
  //   faction → factionAnchor{factionId, factionName}（factionType 实体侧另有权威·此处不填不编造）；
  //   world → 不补（无实体锚语义·阴性对照 tests/framework-anchor-fill.test.js ③）。
  //   锚先行：4 例（3 红 + 1 阴性绿）先落红基线再修本函数（施工律 dahuang-build-with-docs·锚先行）。
  // ★TD-20261108-YINGWU-Y3（件②·令 §2.4）：**object 支**——应物框架珠落 `objectAnchor{objectId,objectName}`
  //   （形状与 `models/chronicle-v2.js` 的 `objectAnchor`（原 :680-685）/`chronicleService.record`
  //    透传白名单（原 :225）一致）。
  //   ★**不得**落 `characterAnchor`：改前本段是 `else if (owner !== WORLD)` ⇒ object 会被"长成角色锚"
  //     （观测台按应物过滤永远查不到·语义错）。故 object 支必须**先于**该 else 落位。
  if (owner === ownerResolver.OWNER_TYPE_OBJECT) {
    beads.forEach(b => { b.objectAnchor = { objectId: ownerId, objectName: name }; });
  } else if (owner === ownerResolver.OWNER_TYPE_FACTION) {
    beads.forEach(b => { b.factionAnchor = { factionId: ownerId, factionName: name }; });
  } else if (owner !== ownerResolver.OWNER_TYPE_WORLD) {
    // character / playerCharacter（玩家 UC 框架珠 ownerId=UC._id·同为角色 id 语义）
    beads.forEach(b => { b.characterAnchor = { characterId: ownerId, characterName: name }; });
  }
  return beads;
}

/**
 * 4. 转折点下钻坐标路径（定音①：框架不动·钻取补肉——「某年成为宗主→深入该年之月、该月之日」）
 * 纯函数零查询零 AI。TD-B V3·B12（M3 落地）：month 模式升 anchorYear 选中年收敛。
 * @param {Object} p - { bead, targetDepth: 'year'|'month', anchorYear? }
 *   year  → 该珠覆盖区间逐年起点（上限保护 DRILL_MAX=40 段）
 *   month → anchorYear 选中年收敛：12 月起点。**anchorYear=珠内序数（1..spanYears）**——
 *   勿用历法年字段：fromTotalYears 分解的 year 在跨世 rollover 处回卷（era 珠后段 year 回 1..9），
 *   用 year 字段当锚会越界/错位（2026-09-02 雷实测抓获「anchorYear 越界（珠覆盖 10~39 年）」）。
 * 返回 [{ layerType, ageTag, spacetime }]——编辑器按此渲染下钻树。
 */
/**
 * ★C-1（TD-DEADBUCKET-2 2026-09-13）：**月/日段分解的 IEEE754 尾差补偿**（1e-9 年 ≈ 0.03 毫秒）。
 *
 * 为什么必须有它（**实测抓获·不是理论担忧**）：月/日段是"从 `layerTotal` 起按 1/12、1/360 年步长推进"
 * （`fromTotalYears(layerTotal + m/12)`），而 `fromTotalYears`（`config/time-hierarchy.js` 定义（原 :134））用
 * `Math.floor(remaining * 12)` 分解——当数学真值**正好落在月/日边界**上（归一形态珠的起点都是整数年，
 * 正是最常见形态），`layerTotal + m/12` 这个 double 常比真值**小 1 ULP** ⇒ `floor` **少一档**：
 *   `layerTotal = 1269699`（荒逆第1世珠）时月份塌成 `[1,1,3,4,4,6,7,7,9,10,10,12]`（**12 段只剩 8 个**）；
 *   `= 164` 时 `[1,2,2,4,5,5,7,8,8,10,11,11]` —— **正是 TD-B 当年"逐月浮点塌层（重复 1/4/7/10 月）"的老缺陷形态**
 *   （`backend/tests/qianlong.test.js` `buildDrillDownPath` 断言（原 :321-325）的旧兼容路就是为此改用"整数构造"的）。
 * 补 `1e-9` 年把分解推回边界内侧：**不改月/日/辰字段**（1e-9 年 ≪ 1/360 年 = 1 日），轴位与数学值差 0（实测）。
 */
const SEG_FLOAT_EPS = 1e-9;

function buildDrillDownPath({ bead, targetDepth, anchorYear, anchorPath }) {
  if (!bead?.spacetime) return [];
  const DRILL_MAX = 40;
  // P1（2026-09-03 雷定音 G3）：层级链下钻——元/会/运(cycle/epoch) → 世(era) → 年(year) → 月(month) → 日(day·保留接口)。
  // anchorPath=[{layer,index}] 逐层选择；targetDepth=下一层要展开的层。兼容旧 targetDepth+anchorYear。
  const L = TIME_HIERARCHY;
  // ★D-3（TD-DEADBUCKET-3 2026-09-13）：跨度改读**唯一来源** `config/time-hierarchy.js` 的
  //   `hostSpanYears`（由 `DRILL_PARENT_LAYER` 派生）。改前是本文件**第二份**手抄三元式
  //   ⇒ 与路由的 `DRILL_CHAIN_BY_LAYER` 可能不一致：`month` 珠在链上（校验 200）而此处得 0
  //   ⇒ 早退 `[]` = **200 + 空路径**（静默失败·判例㉒）。现链/跨度同源 ⇒ `month` 路由侧直接 400。
  //   值域与改前**逐字相同**（cycle 360 / epoch 10800 / era 30 / year 1 / 其余 0）。
  const spanYears = hostSpanYears(bead.layerType);
  if (!spanYears) return [];
  // ★★D4-1（TD-DEADBUCKET-4 2026-09-13 小地道）：**段起点与本珠 raw 轴位同口径**。
  //
  // ── 病（改前形状·P3 全库实测证伪的可见回归）────────────────────────────────────────
  //   改前是 `toTotalYears({ ...bead.spacetime, hour: 0 })` —— **强制把辰归 0**，而宿主归属的
  //   基准（前端 `QEAxis.totalOf` 与路由 `axisOfYears`）是 **raw**（原样含辰）⇒ 对 `hour > 0`
  //   的珠，段起点比本珠 raw 轴位低 `hour/4320` 年（真库 `hour:11` ⇒ **11 辰 = 0.917 日**；
  //   `hour` 是**辰**·一日 12 辰 ⇒ 除数 `12×30×12 = 4320`，**不是 8640**）。
  //   ★量级一律用**游戏历单位**表述（珠子算的是**游戏的时间线**·非现实时间）：`11/4320` 年 = **11 辰**。
  //   ⇒ 这些珠子（真库 536 颗）的**首月/首日段**落到**前一个框架节点**的区间里（或「未定位」）。
  //
  // ── 药（与宿主归属**同锚**·判例㉑ 对称）────────────────────────────────────────────
  //   起锚改为 `toTotalYears(bead.spacetime)`（raw）⇒ 段的坐标基准 = 珠自身的轴位 = 归属判据的基准。
  //   ★本行**不再需要**任何辰归零/哨兵分支：`hour: -1`（哨兵「映」）的规整已下沉到**唯一入口**
  //     `config/time-hierarchy.js` 的 `toTotalYears`（`hour < 0 ⇒ 0`·D4-1 选 **(b)**），
  //     前端 `public/js/qianlong-editor/axis.js` 的 `toTotalYears` **同式同口径**（两侧同时改）。
  const startTotal = toTotalYears(bead.spacetime);
  // ★★P1-0（TD-DEADBUCKET 2026-09-12 小地道）：**世锚**——本珠自身所在"世"的起点（= 珠自身起点）。
  //
  // ── 为什么必须有它（病根·令 §一 L2′）────────────────────────────────────────────
  //   框架珠的起点是**出生锚**（`generateFrameworkBeads`（原 :250/:273/:298）一律
  //   `fromTotalYears(birthTotal + 层序×跨度)`），而 `birthTotal` 的偏移 **mod 30 ≠ 0**
  //   （荒逆 `birthTotal = 1269699.9495` ⇒ 首世起点 `1269699`）。改前 `buildDrillDownPath` 两条路（原 :371/:398）**各自**
  //   用绝对 30 网格 `floor(t/30)*30` ⇒ 丢掉该偏移（荒逆丢 9.95 年）⇒ 钻取段落到出生之前
  //   ⇒ 事件珠坐标越出框架珠区间 ⇒ 前端挂不上宿主（死桶：写进一个**全仓无人读的空键桶**·左栏静默消失）。
  //
  // ── 为什么是"一个变量"而不是"两处各算一次"（判例㉑ 对称性）────────────────────────
  //   `buildDrillDownPath` 两条路「展开选年」（原 :371）与「逐层下沉」（原 :398）是**同一件事的两个入口**（同一 index 必须同坐标）。
  //   两处各算一次 = 两套坐标（这正是改前的形态）。⇒ 两处**共用** eraAnchorTotal：
  //     · 年层展开：`eraAnchorTotal + y`（本文件 subSegments 的 'year' 支路）
  //     · 年层下沉：`cursorTotal = eraAnchorTotal + idx`（anchorPath 的 'year' 支路）
  //     · 月层 ageTag 的序年：`layerTotal - eraAnchorTotal + 1`（标签与坐标同锚，不许半修）
  //   随 era 下沉同步位移（`+= idx * 30`）；随 year/month/day 下沉**不动**（年/月/日不改变"所在世"）。
  //   ★与旧兼容支路（`startTotal + y`（原 :408/:417））**同锚**⇒ 两条路对同一颗珠给出同一套坐标。
  let eraAnchorTotal = startTotal;
  const prefix = (bead.ageTag || '').replace(/·进行中$/, '');
  const tag = (tail) => (prefix ? `${prefix}·${tail}` : tail);
  const out = [];

  // 层间换算：给定某层起点 total，展开其下一层（era/year/month/day）
  const subSegments = (layerTotal, layer) => {
    const st = fromTotalYears(layerTotal);
    if (layer === 'era') {
      // 每运 12 世：era 1..12（从 layerTotal 所在运的第 1 世起）
      for (let e = 0; e < L.ERA_PER_CYCLE && out.length < DRILL_MAX; e++) {
        const es = fromTotalYears(layerTotal + e * L.YEARS_PER_ERA);
        out.push({ layerType: 'era', ageTag: tag(`第${e + 1}世`), spacetime: es });
      }
    } else if (layer === 'year') {
      // 每世 30 年：year 1..30——★P1-0：基准 = **世锚**（`eraAnchorTotal`），**不是**绝对 30 网格
      //   （改前 `Math.floor(layerTotal / 30) * 30` ⇒ 丢出生偏移 ⇒ 段落到世界之外·见函数头 eraAnchorTotal 注）
      for (let y = 0; y < L.YEARS_PER_ERA && out.length < DRILL_MAX; y++) {
        const ys = fromTotalYears(eraAnchorTotal + y);
        out.push({ layerType: 'year', ageTag: tag(`第${y + 1}年`), spacetime: ys });
      }
    } else if (layer === 'month') {
      // ★★C-1（TD-DEADBUCKET-2 2026-09-13 小地道）：**月层与年层同锚**——从 `layerTotal` 起按 1/12 年步长推进。
      //
      // ── 病（族缺陷逐层·年层已由 P1-0 治、**本层是同一族的下一层**）─────────────────────
      //   改前 `const yearSt = fromTotalYears(layerTotal); const st = { ...yearSt, month: m+1, day: 1, hour: 0 }`
      //   —— `fromTotalYears`（`config/time-hierarchy.js`（原 :131-140））**本已把年内小数编码进 `month/day/hour`**，
      //   此处把三者**覆盖掉** ⇒ **年内偏移被丢弃**。真库非归一形态珠
      //   （`chnv2_1788190859149_2460`·`{origin:10,epoch:10,cycle:17,era:8,year:8,month:12,day:30,hour:11}`）
      //   `layerTotal = 1269577.9972222224` ⇒ 首月段落到 `1269577` = **比本珠起点早 0.9972 年（≈364 天）**
      //   = 落到**本珠区间之外**（后端轴不变量①破）。★这与 P1-0 的年层病**同一手法**（取整/覆盖丢偏移）。
      // ── 药（与年层的 `eraAnchorTotal + y` 同一手法·判例㉑ 对称）────────────────────────
      //   `fromTotalYears(layerTotal + m / MONTH_PER_YEAR)`——**不再覆盖任何字段**：小数由分解式自带
      //   （`fromTotalYears` 会把 `m/12` 还原成 `month = m+1, day=1, hour=0` 的那一套坐标）。
      for (let m = 0; m < L.MONTH_PER_YEAR && out.length < DRILL_MAX; m++) {
        const st = fromTotalYears(layerTotal + m / L.MONTH_PER_YEAR + SEG_FLOAT_EPS);
        // ★P1-0：序年同用**世锚**（改前用绝对 30 网格 ⇒ 荒逆首年会被标成「第10年」——坐标对了标签错 = 半修）
        //   ★C-1：`Math.round` 只吸收 IEEE754 尾差（合法链上 `layerTotal - eraAnchorTotal` 恒为**精确整数**：
        //   下沉支路一律写成 `eraAnchorTotal + idx`）；改前的裸减法会产出「第5.0833…年」这类非整数标签。
        out.push({ layerType: 'month', ageTag: tag(`第${Math.round(layerTotal - eraAnchorTotal) + 1}年·第${m + 1}月`), spacetime: st });
      }
    } else if (layer === 'day') {
      // ★★C-1（同一族·**前批完全没提的一层**）：与月层**逐字同手法**——从 `layerTotal` 起按 1/360 年步长推进。
      //   改前 `const monthSt = fromTotalYears(layerTotal); const st = { ...monthSt, day: d+1, hour: 0 }`
      //   ⇒ 覆盖 `day/hour` = **丢掉月内偏移**（同一颗真库珠：第 3 月起点 `1269578.1638888891`
      //   ⇒ 改前首日段落到 `1269578.0833333333` = 早 29 天·出本层区间）。
      for (let d = 0; d < L.DAY_PER_MONTH && out.length < DRILL_MAX; d++) {
        const st = fromTotalYears(layerTotal + d / (L.MONTH_PER_YEAR * L.DAY_PER_MONTH) + SEG_FLOAT_EPS);
        out.push({ layerType: 'day', ageTag: tag(`第${d + 1}日`), spacetime: st });
      }
    }
  };

  // 层次推进：从 anchorPath 逐层下沉，得当前层起点 total
  let cursorTotal = startTotal;
  if (Array.isArray(anchorPath) && anchorPath.length) {
    // anchorPath=[{layer:'era',index:2},{layer:'year',index:5}]——从起始层按序下沉
    for (const seg of anchorPath) {
      const idx = Math.max(0, (Number(seg.index) || 1) - 1);
      // ★P1-0：era 下沉**世锚同步位移**；year 下沉**以世锚为基准**（改前是绝对 30 网格 ⇒ 与「展开选年」两套坐标）
      if (seg.layer === 'era') { cursorTotal += idx * L.YEARS_PER_ERA; eraAnchorTotal += idx * L.YEARS_PER_ERA; }
      else if (seg.layer === 'year') cursorTotal = eraAnchorTotal + idx;
      // ★C-1（2026-09-13）：月/日下沉**从光标本身推进**（判例㉑ 对称：与 `subSegments` 的步长同源）。
      //   改前月下沉是 `Math.floor(cursorTotal) + idx/12` —— `floor` 把 C-1 刚保住的**年内小数再丢一次**
      //   ⇒「展开月段」与「下沉到月」给出**两套坐标**（正是 P1-0 治过的那种"同一函数内两套锚点"）；
      //   改前日下沉是 `Math.floor(cursorTotal*12 + idx)/12` —— 步长 **1/12 年**，把"第 d 日"当"第 d 月"推
      //   （与 `subSegments('day')` 的 1/360 年步长**不同源**）。两处均为**对称性修正·不新增语义**。
      else if (seg.layer === 'month') cursorTotal = cursorTotal + idx / L.MONTH_PER_YEAR;
      else if (seg.layer === 'day') cursorTotal = cursorTotal + idx / (L.MONTH_PER_YEAR * L.DAY_PER_MONTH);
    }
  }

  // 旧兼容：深度 year/month 直供（anchorYear 为珠内序数/年偏移——事件落珠定点）
  if ((targetDepth === 'year' || targetDepth === 'month') && !anchorPath) {
    if (targetDepth === 'year') {
      for (let y = 0; y < spanYears && out.length < DRILL_MAX; y++) {
        const st = fromTotalYears(startTotal + y);
        out.push({ layerType: 'year', ageTag: tag(`第${y + 1}年`), spacetime: st });
      }
      return out;
    }
    // month（旧 anchorYear：珠内序数→年偏移·12 月起点·跨世回卷可达）
    const yearOffset = Number.isFinite(anchorYear)
      ? Math.max(0, Math.min(spanYears - 1, Math.round(anchorYear) - 1))
      : 0;
    // ★★C-1（2026-09-13·**对称性收口·判例㉑ 单入口**）：改前此处**又写了一遍**月段构造
    //   （`fromTotalYears(startTotal + yearOffset)` 再把 `month/day/hour` 覆盖成 1/1/0）⇒ **同族缺陷的第二份实现**
    //   （非归一形态珠上同样丢年内小数）。⇒ 直接复用 `subSegments('month')`：与 `anchorPath` 路**同一实现**，
    //   坐标/标签两路恒等（`eraAnchorTotal === startTotal` ⇒ 序年 = `yearOffset + 1`，与改前 ageTag 逐字相同）。
    subSegments(startTotal + yearOffset, 'month');
    return out;
  }

  // P1 层级链：根据 targetDepth 逐层展开（anchorPath 已把光标下沉到选定位置）
  if (targetDepth === 'era') subSegments(cursorTotal, 'era');
  else if (targetDepth === 'year') subSegments(cursorTotal, 'year');
  else if (targetDepth === 'month') subSegments(cursorTotal, 'month');
  else if (targetDepth === 'day') subSegments(cursorTotal, 'day');
  return out;
}

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ★TD-20261110-DEEPGOVERN-40A（雷 2026-11-09 23:27 定音·形态A「接线段」·2026-11-10 19:00「开启吧」）：
//   事件珠**共振臂**——`recall` 增可选 `yaoQuery`（此刻卦 + 触及爻），在**事件块内做稳定重排**。
//
//   病（INV-20261109-DEEPGOVERN-40 §B）：事件珠只有语义臂（queryText 向量 top3），**无象数/爻位臂**——
//     「她的来路」里与此刻卦象/爻位共振的事件珠不会因此提前。
//   药（§二契约面）：**只排序、不筛珠、不加性、不设阈值、τ 不参与、零 token**；
//     键 = 同卦(2) + 爻位(1)（加性：同卦且爻位命中=3 > 同卦=2 > 爻位=1 > 0）；
//     同键保原 `byStartAsc` 序（稳定排序）；**不传 `yaoQuery` ⇒ 逐字旧行为**（天然回滚）。
//   ★与 P0 A3「同分近者优先」的差异（令 §一登记）：改同分序会动**所有**事件珠渲染序（不只命中者），
//     属越界；本批保守取「同分保原序」，近者优先留另裁。
//   ★零额外 DB 查询：候选集只在 `recall` 内已取（`picked.eventPicked`）；本函数**纯函数·零 IO**。
// ══════════════════════════════════════════════════════════════════════════════════════════════

/**
 * yaoQuery 归一（**无效 ⇒ null**）。有效判据（令 §二/A4）：
 *   入参为对象 且（`hexagram` 去空白后非空 或 `activeYao` 归一后非空）。
 * `activeYao` 只认 **0..5 整数**（爻位口径·`yaoAnchor.position` 同域）；非法值静默剔除（不新造语义）。
 * @param {Object|null} yaoQuery `{ hexagram?: String, activeYao?: Number[], source?: String }`
 * @returns {{ hexagram: String, activeYao: Number[], source: String }|null}
 */
function normalizeYaoQuery(yaoQuery) {
  if (!yaoQuery || typeof yaoQuery !== 'object') return null;
  const hexagram = typeof yaoQuery.hexagram === 'string' ? yaoQuery.hexagram.trim() : '';
  // ★只认**真整数** 0..5（不做 Number() 强转：`null → 0` 会造出假爻位命中；字符串亦剔除）。
  const activeYao = Array.isArray(yaoQuery.activeYao)
    ? yaoQuery.activeYao.filter(n => Number.isInteger(n) && n >= 0 && n <= 5)
    : [];
  if (!hexagram && !activeYao.length) return null;
  return {
    hexagram,
    activeYao: [...new Set(activeYao)],
    source: typeof yaoQuery.source === 'string' ? yaoQuery.source : ''
  };
}

/**
 * 事件珠共振排序键：`同卦 2 + 爻位 1`（加性）。
 * — 同卦：`yaoProfile.hexagram === yaoQuery.hexagram`（两侧都非空）；
 * — 爻位：`yaoAnchor.position` 为 **0..5 整数**且 ∈ `activeYao`。
 * @param {Object} bead 事件珠（lean 形状）
 * @param {{hexagram:String, activeYao:Number[]}} q 已归一的 yaoQuery
 * @returns {Number} 0..3
 */
function eventResonanceKey(bead, q) {
  const sameHexagram = !!(q.hexagram && bead && bead.yaoProfile && bead.yaoProfile.hexagram
    && bead.yaoProfile.hexagram === q.hexagram);
  const pos = bead && bead.yaoAnchor ? bead.yaoAnchor.position : null;
  const yaoHit = Number.isInteger(pos) && q.activeYao.includes(pos);
  return (sameHexagram ? 2 : 0) + (yaoHit ? 1 : 0);
}

/**
 * ★**事件块稳定重排**（纯函数·免 mock 可测·照 `pickRecallLayers` 先形）：
 *   - 无效入参（无 yaoQuery / 无有效字段 / events<2 或非数组）⇒ **原样返回**（同引用·A4 零行为）；
 *   - 有效 ⇒ 返回**新数组**（元素同引用）：按 `eventResonanceKey` 降序，**同键按原 index 升序**；
 *   - **不删/不改任何珠对象**（红线 1：事件珠仍「全取」）。
 * @param {Array} events `picked.eventPicked`（原 `byStartAsc` 序）
 * @param {Object|null} yaoQuery `{ hexagram?, activeYao?, source? }`
 * @returns {Array} 重排后的**新数组**（无效时原数组）
 */
function rescoreEventBlock(events, yaoQuery) {
  const q = normalizeYaoQuery(yaoQuery);
  if (!q) return events;                              // 零上下文 ⇒ 短路（逐字旧行为）
  if (!Array.isArray(events) || events.length < 2) return events;
  const decorated = events.map((bead, index) => ({ bead, index, key: eventResonanceKey(bead, q) }));
  decorated.sort((a, b) => (b.key - a.key) || (a.index - b.index));   // 稳定：同键按原 index
  return decorated.map(d => d.bead);
}

/**
 * `事件-共振` 探针（**仅 `yaoQuery` 有效时调用·每 recall 恰 1 条·事件=0 也打**·令 §二.4）。
 * 口径：`档=`/`角色=` 取末 8 位（判例⑤带档标·禁裸全 ID）；`重排` = 位置发生变化的珠数
 * （按 entryId 前后 index 比较）；`同卦`/`爻位` = 命中计数（**只报材料数·不做验收结论**）。
 * @param {Object} p - `{ saveId, ownerId, beforeEvents, afterEvents, q }`（q = 已归一的 yaoQuery）
 */
function emitEventResonanceProbe({ saveId, ownerId, beforeEvents, afterEvents, q }) {
  // ★P3 非阻断②：埋点整体包静默（与同文件既有 probe 风格一致）——任何统计/落盘异常都不得阻塞召回主链。
  try {
    const tail8 = (v) => String(v == null ? '' : v).slice(-8);
    const before = Array.isArray(beforeEvents) ? beforeEvents : [];
    const after = Array.isArray(afterEvents) ? afterEvents : [];
    const beforeIds = before.map(b => String((b && b.entryId) || ''));
    const afterIds = after.map(b => String((b && b.entryId) || ''));
    const moved = beforeIds.reduce((n, id, i) => n + (id !== afterIds[i] ? 1 : 0), 0);
    const sameHexagram = q.hexagram
      ? before.filter(b => b && b.yaoProfile && b.yaoProfile.hexagram === q.hexagram).length
      : 0;
    const yaoHit = before.filter(b => b && b.yaoAnchor
      && Number.isInteger(b.yaoAnchor.position) && q.activeYao.includes(b.yaoAnchor.position)).length;
    const { probe } = require('../utils/probeLogger');
    probe('事件-共振',
      `档=${tail8(saveId)} 角色=${tail8(ownerId)} 事件=${before.length} `
      + `同卦=${sameHexagram} 爻位=${yaoHit} 重排=${moved} 源=${q.source}`);
  } catch (_) { /* 埋点静默·不阻塞主链 */ }
}

/**
 * 5. 潜龙珠旁路召回（M2/M3）
 * — 不调 recallByTimeWindow：时间窗=近期（入场后）·潜龙珠=入场前历史·语义不合窗（135 清单 §十二 M2）
 * — 签名含 gameId+saveId：存档隔离铁律（M3）
 * — 分层取法：运/会级框架珠全取 + 世级框架珠取最近 ERA_FRAMEWORK_RECENT + 爻变事件珠取最近 EVENT_BEAD_RECENT
 * — 返回渲染原料（tags 占位空数组·由调用方从 character.relationshipTags 合流·N5 分层纪律）
 * @param {Object} p - { gameId, saveId, ownerId, ownerType?, gameTime, limit }
 *   ★`ownerType` 缺省 `'character'`（H-1）——**唯一读口**参数化（P2-4）；消费侧一律经
 *     `services/qianlongRoadService`（取珠适配唯一口），勿在此之外各自组装 ownerType。
 *   ★`yaoQuery`（TD-20261110-DEEPGOVERN-40A·可选）：`{ hexagram?: String, activeYao?: Number[], source?: String }`
 *     —— 仅对**事件块**做稳定重排（同卦 2 + 爻位 1·同分保原序）；不传/无效 ⇒ 逐字旧行为。
 * @returns {Promise<Array>} [{ entryId, layerType, layer, ageTag, summary, isFramework, tags, spacetime }]
 */
async function recall({ gameId, saveId, ownerId, ownerType, gameTime, limit, queryText, userId, forgettingFn, yaoQuery = null } = {}) {
  if (!gameId || !saveId || !ownerId) return [];
  // ★P2-1：owner-agnostic 参数化（默认 'character'·判例㉓）
  const owner = ownerResolver.normalizeOwnerType(ownerType);
  // ★TD-20261110-DEEPGOVERN-40A：事件珠共振臂入参**归一**（纯函数·零 IO）；无效 ⇒ null ⇒ 全链短路 = 旧行为。
  //   放在取数之前，使「空档」分支也能打出唯一一条 `事件-共振`（令 §二.4「每 recall 调用 1 条」）。
  const yaoQ = normalizeYaoQuery(yaoQuery);
  // gameTime 本批不参与过滤（层级召回·不按时间窗）——签名保留供对账/将来压缩（M-注记）
  // TD-QIANLONG-EMB-2（2026-09-03 雷定音·留遗忘函数接口）：forgettingFn 可插拔遗忘函数——
  //   若提供（形如 recallByTimeWindow 的 dayDistance→窗口衰减），则用于对"骨架珠"做时效降权/过滤；
  //   未提供（默认 null）→ 不启用遗忘，仅保留"有内容框架珠+事件珠全量、骨架珠受限量"（去硬截断）。
  //   后续把普通珠遗忘曲线移植进来即在此槽位接入（shape 对齐 recallByTimeWindow）。
  const models = require('../models');
  // ★★TD-20261109-RECALL-ERA-FIX（雷 2026-11-09 13:29「微批：开」）：**候选池分路取**
  //   病（一手实测·LEDGER #32）：改前单查询 `sort({layer:-1, createdAt:-1}).limit(200)` 把
  //   framework 与 yaobian 事件珠**混排**、按**非时序的 createdAt** 截断 ⇒ 高珠量角色的世珠被大量截掉
  //   （李长风 1000 世只剩 114 进池，5 颗有肉世全丢）；再叠 `pickRecallLayers` 在倒序池上 `slice(-4)`
  //   ⇒ 小珠量取最早 4 世、大珠量取中段窗（12/12 主体世窗≠真最近 4）。
  //   药：① 原 200 池保留（事件珠/向量语义路/兜底）；② **另取全量 framework**（投影小·cap 5000）
  //       按 entryId 合并 ⇒ era/year 池不再被事件珠与 200 上限挤掉；③ 世/年窗排序在 pickRecallLayers 修。
  //   ★投影取舍：framework 支不取 auraField（框架珠极少有向量；语义路 top 仍来自原 200 池，行为不回退）。
  const FRAMEWORK_POOL_CAP = 5000;
  const EVENT_POOL_CAP = 200;
  // ★L-06 / P0-A 真机销账补（2026-12-28）：来路四池统一排除双污染键——与 memorySegmentService / rule-spatialAffinity 同口径。
  //   此前 recall 未滤 taint，导致声明审计已隔离的珠经 qianlongRoadService.fetchRoad 从来路段直进 prompt（前门隔离、侧窗泄漏）。
  const recentPool = await models.ChronicleV2.find({
    gameId, saveId, ownerType: owner, ownerId, qianlong: true,
    'metadata.tainted': { $ne: true },
    'metadata.claimsAudit.tainted': { $ne: true }
  }).sort({ layer: -1, createdAt: -1 }).limit(200).lean();
  const frameworkAll = await models.ChronicleV2.find({
    gameId, saveId, ownerType: owner, ownerId, qianlong: true, eventType: { $ne: 'yaobian' },
    'metadata.tainted': { $ne: true },
    'metadata.claimsAudit.tainted': { $ne: true }
  }).sort({ layer: -1, createdAt: -1 }).limit(FRAMEWORK_POOL_CAP)
    .select('entryId layerType layer ageTag summary flesh spacetime eventType source createdAt yaoAnchor yaoChange yaoProfile').lean();
  // ★★TD-20261109-RECALL-ERA-FIX-2（雷 2026-11-09 14:0x 定音「开锚」·召回口径对齐会典 75 §七 F-1/F-2）：
  //   事件珠**独立取数**（不再与框架珠抢 200 池·也不被框架池排除）——它有自己的召回链路（语义 emb/
  //   象数共振/爻位共振·会典 75 §二/P-2），本批先把"取数面"独立出来（语义臂沿用既有 queryText 路径），
  //   象数/爻位共振臂 = 后续 P-2（登记 #40）。
  const eventsAll = await models.ChronicleV2.find({
    gameId, saveId, ownerType: owner, ownerId, qianlong: true, eventType: 'yaobian',
    'metadata.tainted': { $ne: true },
    'metadata.claimsAudit.tainted': { $ne: true }
  }).sort({ layer: -1, createdAt: -1 }).limit(EVENT_POOL_CAP).lean();
  // ★★TD-20261124-RELIDPAIR-RECALL（⑦）：owner 自己 outgoing 标签的**直接链接池**。
  //   只跨 owner 解这些 yaobianBeadId（entryId/materializedFrom），不开放任意跨 owner 检索、不引入 incoming-only；
  //   当前档无物化珠就不补，不用模板兜底改变既有 recall 边界。
  const ownerDocument = await ownerResolver.resolveOwner({ ownerType: owner, ownerId, lean: true });
  const linkedIds = relationshipPairViewService.ownerLinkedBeadIds(ownerDocument);
  const linkedRaw = await relationshipPairViewService.loadOwnerLinkedBeads({ owner: ownerDocument, gameId, saveId });
  // ★2026-12-25 第1批（2d）：跨 owner 直链合流只放行「共享 yaobian 事件珠」或「本 owner 自己的珠」——
  //   防标签 yaobianBeadId 错链/跨主引用到他人框架自传珠（如小十七 epoch consolidated 珠）时，
  //   把他人第三人称自传混入框架桶并排在来路首位。loadOwnerLinkedBeads 查询本身不动（守 relidpair 契约）。
  const linkedAll = (Array.isArray(linkedRaw) ? linkedRaw : []).filter(b =>
    b && (b.eventType === 'yaobian' || (b.ownerType === owner && String(b.ownerId) === String(ownerId)))
  );
  const blockedLinkedCount = (Array.isArray(linkedRaw) ? linkedRaw.length : 0) - linkedAll.length;
  // ★★TD-INTELSPREAD-T2（雷 2026-11-23·Q-3 甲案·坑 B 三处修法①）：**转告珠独立小池**（照 eventsAll 成法）——
  //   坑 B（实读）：`pickRecallLayers` 只按 layerType∈{origin,epoch,cycle,era,year} 分桶，told 珠 layerType='hour'
  //   ⇒ **整颗不进 merged**（非"入池不上屏"）；且 recentPool sort({layer:-1})+limit(200) 下 layer 1 排最后。
  //   ⇒ 独立 find 池 + 直接并入 merged（绕开 pickRecallLayers·**不动层配额**·不影响既有召回）。
  const TOLD_POOL_CAP = 20;   // ★施工参数（转告珠稀疏·远小于 EVENT_POOL_CAP=200）
  const toldAll = await models.ChronicleV2.find({
    gameId, saveId, ownerType: owner, ownerId, qianlong: true, eventType: 'told',
    'metadata.tainted': { $ne: true },
    'metadata.claimsAudit.tainted': { $ne: true }
  }).sort({ layer: -1, createdAt: -1 }).limit(TOLD_POOL_CAP).lean();
  const _byEntry = new Map();
  for (const b of recentPool) _byEntry.set(String(b.entryId), b);
  for (const b of frameworkAll) { const k = String(b.entryId); if (!_byEntry.has(k)) _byEntry.set(k, b); }
  for (const b of eventsAll) { const k = String(b.entryId); if (!_byEntry.has(k)) _byEntry.set(k, b); }
  const linkedAdded = relationshipPairViewService.mergeLinkedBeads(_byEntry, linkedAll);
  for (const b of toldAll) { const k = String(b.entryId); if (!_byEntry.has(k)) _byEntry.set(k, b); }
  if (linkedIds.length) {
    try {
      const { probe } = require('../utils/probeLogger');
      probe('关系对-跨源召回', `角色=${ownerDocument?.name || ownerId} 档=${saveId} 标签=${linkedIds.length} 入池=${linkedAll.length} 新增=${linkedAdded}` + (blockedLinkedCount > 0 ? ` 拦非主框架=${blockedLinkedCount}` : ''));
    } catch (_) { /* 埋点静默 */ }
  }
  const all = [..._byEntry.values()];
  if (!all.length) {
    // ★TD-20261110-DEEPGOVERN-40A：空档（0 珠）也打 1 条共振针（`事件=0 同卦=0 爻位=0 重排=0`）——
    //   令 §二.4「仅 yaoQuery 有效时每 recall 调用 1 条」；此处尚未 pick，事件块恒空。
    if (yaoQ) emitEventResonanceProbe({ saveId, ownerId, beforeEvents: [], afterEvents: [], q: yaoQ });
    // TD-B2·B2-12：物化缺口警报针（条件针·仅空时双查成本有界）——档内 0 珠而模板有珠=
    // 物化链断=师兄现象回潮第一信号（143 清单特别核查④）
    try {
      const tplCount = await models.ChronicleV2.countDocuments({
        gameId, saveId: TEMPLATE_SAVE_ID, ownerType: owner, ownerId, qianlong: true
      });
      if (tplCount > 0) {
        const { probe } = require('../utils/probeLogger');
        probe('S51-物化缺口', `角色=${ownerId} 档=${saveId} 模板珠数=${tplCount} 档内=0`);
      }
    } catch (gapErr) {
      Logger.warn('[QianlongService] 物化缺口检查失败（非阻塞）:', gapErr.message);
    }
    return [];
  }

  const isEvent = b => b.eventType === 'yaobian';
  const isFramework = b => !isEvent(b);
  // ★TD-20261228-REL-EVENT-FACTION-FLESH（件②b）：关系事件珠读侧派生关系注——
  //   relationshipTags 是关系标签索引（yaobianBeadId 指模板正源），珠是展开事实；
  //   按 entryId（正源在本档）或 materializedFrom（档内副本回指模板正源）命中索引，
  //   给该条 yaobian 来路项附带 relationTag / relationTargetName 供渲染尾注（零写库、非关系珠零加键）。
  const relTagByBeadId = new Map();
  const rawRelTags = (ownerDocument && ownerDocument.doc && Array.isArray(ownerDocument.doc.relationshipTags))
    ? ownerDocument.doc.relationshipTags : [];
  for (const rt of rawRelTags) {
    const bid = String((rt && rt.yaobianBeadId) || '').trim();
    const tagText = String((rt && rt.tag) || '').trim();
    const tid = String((rt && rt.targetCharId) || '').trim();
    if (bid && tagText && tid) relTagByBeadId.set(bid, { tag: tagText, targetCharId: tid });
  }
  const relTargetNameMap = new Map();
  if (relTagByBeadId.size) {
    try {
      const targetIds = [...new Set([...relTagByBeadId.values()].map(v => v.targetCharId))];
      const refs = await require('./entityRefResolver').resolveMany(targetIds);
      if (refs && typeof refs.forEach === 'function') {
        refs.forEach((ref, k) => { if (ref && ref.name) relTargetNameMap.set(String(k), ref.name); });
      }
    } catch (_) { /* 目标名解析失败降级：无名不出尾注，不阻塞来路 */ }
  }
  const relNoteKeys = (b) => {
    if (!b || b.eventType !== 'yaobian') return {};
    const info = relTagByBeadId.get(String(b.entryId || '')) || relTagByBeadId.get(String(b.materializedFrom || ''));
    if (!info) return {};
    return { relationTag: info.tag, relationTargetName: relTargetNameMap.get(info.targetCharId) || '' };
  };
  const eraStart = b => toTotalYears(b.spacetime || {});
  const byStartAsc = arr => [...arr].sort((a, b) => eraStart(a) - eraStart(b));

  const picked = pickRecallLayers(all);   // TD-B V0·B3：分层抽取抽纯函数（免 mock 可测·139 清单 B5）
  // ★TD-20261110-DEEPGOVERN-40A（事件珠共振臂·接线段）：**事件块内稳定重排**（同卦 2 + 爻位 1·同分保原序）——
  //   ① `pickRecallLayers` 配额与 `byStartAsc` **一字不动**（红线 2），只对 `picked.eventPicked` 重排；
  //   ② 无效 `yaoQuery` ⇒ `rescoreEventBlock` 原样返回（A4 零上下文逐字旧行为）；
  //   ③ 不筛珠/不改 limit/不把共振分写进 score（红线 1）——事件珠仍「全取」。
  const eventOrdered = rescoreEventBlock(picked.eventPicked, yaoQ);
  if (yaoQ) {
    // ★probe（令 §二.4·仅 yaoQuery 有效时**每 recall 调用 1 条**·事件=0 也打）——
    //   无法验收的真档也如实认账（INV §G-5：用 probe material 计数认账）。
    emitEventResonanceProbe({ saveId, ownerId, beforeEvents: picked.eventPicked, afterEvents: eventOrdered, q: yaoQ });
  }
  const shape = (b, isEvt) => ({
    entryId: b.entryId || '',
    layerType: b.layerType || '',
    layer: b.layer ?? 0,
    ageTag: b.ageTag || '',
    summary: b.summary || '',
    isFramework: !isEvt,
    tags: [],
    spacetime: b.spacetime || null,
    // ★★TD-INTELSPREAD-T2（坑 B 三处修法③）：透传 `source/eventType/toldMeta`——
    //   渲染面靠 `source==='told'` 判「（听说）」前缀（`qianlongRoadService.roadItemPrefix` 唯一实现）；
    //   ★白名单加键（防脏透传成法）：toldMeta 仅在 metadata.toldFrom 存在时给（不给 ⇒ 出参无该键·照 provenance 成法）。
    source: b.source || '',
    eventType: b.eventType || '',
    ...(b.metadata && b.metadata.toldFrom ? {
      toldMeta: {
        toldBy: b.metadata.toldBy || '',
        toldByKind: b.metadata.toldByKind || 'character',
        toldFrom: b.metadata.toldFrom || '',
        toldHop: (typeof b.metadata.toldHop === 'number') ? b.metadata.toldHop : 1,
        // ★W-2（TD-20261226-CHAR-AND-INTEL-FIX）：听者态度非空才透传（旧珠无此键 ⇒ shape 输出逐字不变）
        ...(b.metadata.toldStance ? { toldStance: b.metadata.toldStance } : {})
      }
    } : {}),
    // F2（2026-09-02 雷定音）：潜龙珠真血肉=顶层 flesh(string 叙事·雷手写)——不是
    // beadManifest.flesh.rawText(摘要复刻·stub)。事件珠(yaobian)血肉齐(拜师16岁/剑心通明/炉鼎等)，
    // 框架珠(skeleton)顶层flesh空→回退 summary。判例：queryDrillDown 读 `rawText||flesh` 对普通辰珠对、
    // 对潜龙珠会读错(先拿stub)——故 F2 认顶层 flesh 真肉，不一味照抄下钻读取优先级。
    flesh: (typeof b.flesh === 'string' && b.flesh.trim()) ? b.flesh : '',
    // TD-QIANLONG-YAOFACE-A（2026-09-06 雷定音·爻色层进【她的来路】·消费暗卫深挖·shape 先前剥掉
    // yaoAnchor/yaoChange 致九为色不进 prompt）：补透 yaoProfile/yaoAnchor/yaoChange（仅事件珠有·框架珠 null）
    // —— 供 perception.qianlongRoad 七字段白名单之外的爻色层透传 → 四渲染面"触及之爻+显影"行。
    yaoProfile: b.yaoProfile || null,
    yaoAnchor: b.yaoAnchor || null,
    yaoChange: b.yaoChange || null,
    ...relNoteKeys(b)
  });

  // 渲染序：运/会框架（由远及近）→ 世框架 → 年框架（TD-B V0·紧贴世段后——凡人只有年段、千岁只有世段，同角色不混出）→ 事件珠
  // ★★TD-INTELSPREAD-T2（坑 B 三处修法②）：**转告块在事件块之后**——来路由远及近，"听说"是最近的事；
  //   toldPicked 直接取 toldAll（全文档·metadata 完整·不走 frameworkAll 的投影版）。
  const toldPicked = byStartAsc(toldAll);
  const merged = [
    ...picked.frameworkHigh.map(b => shape(b, false)),
    ...picked.eraPicked.map(b => shape(b, false)),
    ...picked.yearPicked.map(b => shape(b, false)),
    // ★TD-20261110-DEEPGOVERN-40A：事件块用**重排后**的 `eventOrdered`（无效 yaoQuery 时 = 原 `byStartAsc` 序）
    ...eventOrdered.map(b => shape(b, true)),
    ...toldPicked.map(b => shape(b, true))   // ★isFramework=false（told 不是框架·框架=她活过什么·判13）
  ];
  // ★TD-INTELSPREAD-T2：坑 B 长期观测（恒打含 0·MASTER §2.4）——入池（DB 取到）与上屏（并入 merged）双计数
  try {
    const { probe } = require('../utils/probeLogger');
    probe('听说-层配额', `角色=${ownerId} 入池=${toldAll.length} 上屏=${toldPicked.length} cap=${TOLD_POOL_CAP}`);
  } catch (_) { /* 探针失败静默 */ }

  // P2（2026-09-03 雷定音·问句感知挑珠）：queryText 存在时，查球向量语义检索——把最相关的珠提前。
  // 对齐普通召回"共振穿透/感应召回"（远历史靠感应唤回·非固定窗口）：问"童年"→村落珠(12岁)提前。
  // 用 queryText 经 EmbeddingUtil.getEmbedding→cosineSimilarity 对带向量珠排序·Top-N 前置。
  let ordered = merged;
  let hasQMatch = false;   // 问句命中状态位（保留：去硬截断后不再驱动 slice 分支·仍标记命中供遗忘函数/日志/将来扩展）
  if (queryText && String(queryText).trim()) {
    // TD-QIANLONG-EMB-4（2026-09-03 雷定音·S52 仍不响诊断）：入臂即记 queryText+userId+带向量珠数——
    // 供定位"链路断了（queryText 没进）/ getEmbedding 抛错（无 key）/ 带向量珠数=0（向量缺失）/ top 空（相似度低）"
    const vecCount = all.filter(b => Array.isArray(b.auraField?.embedding?.vector) && b.auraField.embedding.vector.length).length;
    try {
      const EmbeddingUtil = require('../utils/embedding');
      const qVec = await EmbeddingUtil.getEmbedding(String(queryText).trim(), null, userId);
      const { probe } = require('../utils/probeLogger');
      probe('S52-入臂', `角色=${ownerId} 问句=${String(queryText).slice(0, 10)} userId=${userId || 'null'} 带向量珠=${vecCount} queryVec=${qVec ? qVec.length : 'null'}`);
      if (Array.isArray(qVec) && qVec.length) {
        const scored = all
          .filter(b => Array.isArray(b.auraField?.embedding?.vector) && b.auraField.embedding.vector.length)
          .map(b => ({ b, score: EmbeddingUtil.cosineSimilarity(qVec, b.auraField.embedding.vector) }));
        scored.sort((a, b) => b.score - a.score);
        const top = scored.slice(0, 3).filter(s => s.score > 0.15);   // 阈值防噪声·低相关不前置
        if (top.length) {
          hasQMatch = true;
          const topKeys = new Set(top.map(s => String(s.b.entryId || '')));
          const topShaped = top.map(s => shape(s.b, s.b.eventType === 'yaobian'));
          // 已在前面的剔除（保序）·Top 置首——问句命中时取【前】limit（top 优先·不漏最相关）
          const rest = merged.filter(m => !topKeys.has(String(m.entryId || '')));
          ordered = [...topShaped, ...rest];
          probe('S52-问句感知', `角色=${ownerId} 问句=${String(queryText).slice(0, 12)} 命中=${top.length} top=${top.map(s => (s.b.ageTag || '')).join(',')} topScore=${top.map(s => s.score.toFixed(3)).join(',')}`);
        } else {
          probe('S52-入臂-空top', `角色=${ownerId} 问句=${String(queryText).slice(0, 10)} 带向量珠=${vecCount} top0得分=${scored[0] ? scored[0].score.toFixed(3) : 'n/a'}`);
        }
      }
    } catch (qErr) {
      Logger.warn(`[Qianlong] 问句感知召回失败（降级固定窗口）: ${qErr.message}`);
      const { probe } = require('../utils/probeLogger');
      probe('S52-入臂-炸', `角色=${ownerId} 问句=${String(queryText).slice(0, 10)} err=${String(qErr.message).slice(0, 60)}`);
      ordered = merged;
    }
  }

  Logger.debug(`[QianlongService] recall gameId=${gameId} saveId=${saveId} ownerId=${ownerId} 命中=${merged.length} forgetting=${!!forgettingFn}`);

  // TD-QIANLONG-EMB-2（2026-09-03 雷定音·去硬截断留接口）：
  // 不再 slice(-RECALL_HARD_LIMIT) 硬截——有内容框架珠+事件珠本就在 merged 全量（pickRecallLayers 只对骨架限量），
  // 问句命中时 Top 前置已保留。至此只剩两件收尾：
  //   ①遗忘函数可选：forgettingFn(bead, ctx) 返回 false 则该珠不入段（shape 对齐 recallByTimeWindow）——默认不启用；
  //   ②软上限护栏：防极端（万颗全有内容）爆 prompt，仅当超过 RECALL_HARD_LIMIT * 某上限才截（保留骨架限量语义）。
  let out = ordered;
  if (typeof forgettingFn === 'function') {
    out = out.filter(b => forgettingFn(b, { gameTime, saveId, ownerId }) !== false);
  }
  // ★★TD-20261109-RECALL-ERA-FIX-2（雷 2026-11-09 14:0x 定音）：**撤掉全局 `slice(-48)` 软上限**——
  //   召回预算改由 `pickRecallLayers` 的**按层分额**承担（会典 75 §七 F-1：元1/会2/运12 + 内容框架珠全取
  //   + 世③骨架省略 + 年4 + 事件珠独立池≤200）⇒「元含会运世、一级级往下」的层级语义回来了；
  //   高珠量主体不再被"尾 48 一刀切"砍掉早期元/会（#33 根因），也不会因框架珠挤掉事件珠（#37）。
  //   `RECALL_HARD_LIMIT` 常量保留导出（旧测试/兼容引用），不再在此处参与裁剪。
  // ★W-3（TD-20261226-CHAR-AND-INTEL-FIX）：给 told 行补来源人名（批量一次查、禁 N+1；失败自吞不阻断召回）
  try {
    await attachToldSpeakerNames(out);
  } catch (_) { /* 来源名解析失败不阻断召回 */ }
  return out;
}

/**
 * 批量给 told 条目的 toldMeta 补 `toldByName`（只读批量查询；解析不到不加键，留给渲染兜底）。
 * 设计要点：只补缺失值不覆盖已有名；无 told 待解析项零 DB 调用；注入 modelsOverride 时跳过缓存便于测试隔离。
 */
const _toldSpeakerNameCache = new Map();
const _TOLD_NAME_CACHE_TTL = 60 * 1000;
async function attachToldSpeakerNames(items, modelsOverride = null) {
  const list = Array.isArray(items) ? items : [];
  const todo = list.filter((it) => it && it.toldMeta && !it.toldMeta.toldByName
    && String(it.toldMeta.toldBy || '').trim() && String(it.toldMeta.toldBy).trim() !== 'player');
  if (!todo.length) return items;

  const useCache = !modelsOverride;
  const now = Date.now();
  const resolveGroup = async (ids, model, kind) => {
    const uniqueIds = [...new Set(ids.map((x) => String(x).trim()).filter(Boolean))];
    if (!uniqueIds.length || !model || typeof model.find !== 'function') return {};
    const map = {};
    const missing = [];
    for (const id of uniqueIds) {
      if (useCache) {
        const hit = _toldSpeakerNameCache.get(`${kind}:${id}`);
        if (hit && hit.exp > now) { if (hit.name) map[id] = hit.name; continue; }
      }
      missing.push(id);
    }
    if (missing.length) {
      let docs = [];
      try {
        docs = await model.find({ $or: [{ _id: { $in: missing } }, { characterId: { $in: missing } }] }).select('name').lean();
      } catch (_) { docs = []; }
      for (const d of Array.isArray(docs) ? docs : []) {
        if (!d || !d.name) continue;
        if (d._id != null) map[String(d._id)] = String(d.name);
        if (d.characterId != null && d.characterId !== '') map[String(d.characterId)] = String(d.name);
      }
      if (useCache) {
        for (const id of missing) _toldSpeakerNameCache.set(`${kind}:${id}`, { name: map[id] || '', exp: now + _TOLD_NAME_CACHE_TTL });
      }
    }
    return map;
  };

  const models = modelsOverride || require('../models');
  const charIds = todo.filter((it) => it.toldMeta.toldByKind !== 'player').map((it) => String(it.toldMeta.toldBy));
  const playerIds = todo.filter((it) => it.toldMeta.toldByKind === 'player').map((it) => String(it.toldMeta.toldBy));
  const [charMap, playerMap] = await Promise.all([
    resolveGroup(charIds, models.Character, 'character'),
    resolveGroup(playerIds, models.UserCharacter, 'player')
  ]);
  for (const it of todo) {
    const id = String(it.toldMeta.toldBy);
    const nm = it.toldMeta.toldByKind === 'player' ? playerMap[id] : charMap[id];
    if (nm) it.toldMeta.toldByName = nm;
  }
  return items;
}

/**
 * 5b. 分层抽取（TD-B V0·B3 纯函数——recall 的拣选逻辑抽出·jest 免 mock 直钉）
 * 凡龄角色只有 year 段、千岁只有 era 段（生成支路互斥·同角色不混出）。
 * TD-QIANLONG-EMB-2（2026-09-03 雷定音·去硬截断留接口）：
 *   不层层 slice(-RECENT) 硬截——而是**有内容的框架珠（非 pristine·flesh 或 summary 已填）全取**，
 *   只有骨架珠（pristine"待叙事填充"）才按 RECENT 截尾（防 72 颗全骨框架爆 prompt）。
 *   遗忘函数由调用方可插拔传入（forgettingFn·见 recall）——本层只做"有内容放行/骨架限量"。
 * @param {Array} all qianlong 珠数组（lean 形状·至少含 layerType/layer/eventType/spacetime/summary/flesh）
 * @returns {{ frameworkHigh, eraPicked, yearPicked, eventPicked }}
 */
function isContentFramework(b) {
  // 有内容 = flesh 非空 或 summary 非骨架语（非"待叙事填充/正在书写"）且非空。
  // 空 summary+空 flesh 的珠（纯骨架 shape·如免 mock 造的数据）→ 视作骨架走截尾（防误放行）。
  if (b.eventType === 'yaobian') return true;
  const fleshOK = typeof b.flesh === 'string' && b.flesh.trim().length > 0;
  if (fleshOK) return true;
  const summary = b.summary || '';
  if (!summary.trim()) return false;   // 无 summary 无 flesh = 无内容·骨架
  return !PRISTINE_MARKERS.some(m => summary.includes(m));
}
/** ★FIX-2：按层骨架配额（会典 75 §七 F-1·雷 2026-09-04 定音；与 `recallByTimeWindow.WINDOW_V0` 同值）
 *   元1 / 会2 / 运12 / 世0（③ 骨架世省略）/ 年4；**有内容框架珠各层全取**（判例⑳，不受配额）。 */
const LAYER_SKELETON_MAX = { origin: 1, epoch: 2, cycle: 12, era: 0, year: YEAR_FRAMEWORK_RECENT };

function pickRecallLayers(all) {
  const arr = Array.isArray(all) ? all : [];
  const isEvent = b => b.eventType === 'yaobian';
  const isFramework = b => !isEvent(b);
  const eraStart = b => toTotalYears(b.spacetime || {});
  const byStartAsc = a => [...a].sort((x, y) => eraStart(x) - eraStart(y));
  const ofLayer = (t) => arr.filter(b => isFramework(b) && b.layerType === t);
  const content = (a) => a.filter(isContentFramework);
  const skeletons = (a) => a.filter(b => !isContentFramework(b));
  /** 单层取法：内容全取 + 骨架按配额取「最近 N」（spacetime 升序后取尾·非 createdAt） */
  const pickLayer = (t) => {
    const cap = LAYER_SKELETON_MAX[t] ?? 0;
    const sk = cap > 0 ? byStartAsc(skeletons(ofLayer(t))).slice(-cap) : [];
    return byStartAsc([...content(ofLayer(t)), ...sk]);
  };
  // ★★TD-20261109-RECALL-ERA-FIX-2（雷 2026-11-09 14:0x「开锚」·召回口径对齐会典 75 §七 F-1/F-2）：
  //   病（#33 根因）：`recall` 把全部框架珠压成一个池 + 全局 `slice(-48)` ⇒ 高珠量主体的元/会/早期运被
  //     "尾 48 一刀切"（李长风 91→48、小十七 198→48）。
  //   药：**按层分额**（元1/会2/运12 + 内容框架珠全取 + 世③骨架省略 + 年4）——即「元含会运世、
  //     会含运世、一级级往下」的层级语义；每层用 spacetime 最近 N（不是 createdAt）。
  //   事件珠：**不在本函数限量**（F4 全取·独立池取数·见 recall 的 eventsAll）——它走自己的召回链路
  //     （语义 emb / 象数共振 / 爻位共振·会典 75 §二/P-2）。
  return {
    frameworkHigh: [...pickLayer('origin'), ...pickLayer('epoch'), ...pickLayer('cycle')],
    eraPicked: pickLayer('era'),          // ③：era 骨架配额=0 ⇒ 只余有内容世
    yearPicked: pickLayer('year'),
    // F4（2026-09-02 雷缉「问童年瞎编」）：事件珠全取（不再 slice(-EVENT_BEAD_RECENT)）——
    // 潜龙珠事件珠=身份成型史（村落12岁被灭被救/拜师16岁/金丹/论剑/传位/寒毒/反虚），本就少且全是关键，
    // 任一被"最近N颗"截断都会漏"最相关但最早"的（如问童年→村落珠被挤掉）。对齐普通召回"月/年全量"
    // （recallByTimeWindow layer≥3 全量取出·远历史不该被最近N截——FadeMem 深层=身份根基）。
    eventPicked: byStartAsc(arr.filter(isEvent))
  };
}

/**
 * 6. 重建计划（TD-A2·纯函数零 DB——jest 免 mock 直钉）
 * pristine 判定：source='qianlong_framework' 且 summary 含模板语（'此段待叙事填充'/'正在书写'）。
 * @param {Array} existingBeads  现存 qianlong 珠（lean·至少含 _id/layerType/ageTag/summary/source/eventType）
 * @param {Array} generatedList  generateFrameworkBeads 全量产物
 * @returns {{ toDeleteIds: String[], toCreate: Array, preservedCount: Number }}
 *   toDeleteIds=pristine 骨架；preserved=填过血肉的框架珠（留档）；toCreate=生成清单中未被保肉占位者（保肉不双生）；
 *   事件珠（yaobian/非 framework 源）永不出现在任何一面。
 */
const PRISTINE_MARKERS = ['此段待叙事填充', '正在书写'];
function isPristineFramework(bead) {
  return bead && bead.source === 'qianlong_framework' && bead.eventType !== 'yaobian'
    && PRISTINE_MARKERS.some(m => (bead.summary || '').includes(m));
}
function planFrameworkRegen(existingBeads, generatedList) {
  const existing = Array.isArray(existingBeads) ? existingBeads : [];
  const generated = Array.isArray(generatedList) ? generatedList : [];
  const framework = existing.filter(b => b && b.source === 'qianlong_framework' && b.eventType !== 'yaobian');
  const preserved = framework.filter(b => !isPristineFramework(b));
  const toDeleteIds = framework.filter(isPristineFramework).map(b => String(b._id || b.entryId));
  const preservedKeys = new Set(preserved.map(b => `${b.layerType}|${b.ageTag}`));
  const toCreate = generated.filter(g => !preservedKeys.has(`${g.layerType}|${g.ageTag}`));
  return { toDeleteIds, toCreate, preservedCount: preserved.length };
}

/**
 * 7. 幂等确保 / 强制重建（TD-A2·创建时钩子与 regenerate 端点共用单口）
 * force=false：已有框架珠即跳过（幂等护栏·迁移脚本同语义）；
 * force=true ：按 planFrameworkRegen 拆 pristine 骨架→按全量清单补缺（保肉不双生）。
 * @returns {Promise<{created, skipped, deleted?, preserved?, existing?, reason?}>}
 */
async function ensureFrameworkBeads({ character, gameId, saveId, gameTime, force = false, ownerType, origin = '' }) {
  const models = require('../models');
  const owner = ownerResolver.normalizeOwnerType(ownerType);   // ★P2-1：缺省 'character'（H-1）
  const ownerId = String(character?._id || character?.id || '');
  if (!ownerId || !gameId || !saveId) return { created: 0, skipped: true, reason: '缺参' };
  const baseQuery = { gameId, saveId, ownerType: owner, ownerId, qianlong: true };
  // ★TD-20261222-ROSTER-LEADER-TIME：名册珠也带 source=qianlong_framework 但 eventType=yaobian——
  //   它不是骨架珠。旧判据只看 source 会把名册误当“已有框架”，只剩名册时 force=false 会跳过产骨架。
  const existing = await models.ChronicleV2.find({ ...baseQuery, source: 'qianlong_framework', eventType: { $ne: 'yaobian' } })
    .select('_id entryId layerType ageTag summary source eventType').lean();
  if (existing.length && !force) return { created: 0, skipped: true, existing: existing.length };

  const generated = generateFrameworkBeads({ character, gameTime, gameId, saveId, ownerType: owner, origin });
  let toCreate = generated, toDeleteIds = [], preservedCount = 0;
  if (existing.length && force) {
    const plan = planFrameworkRegen(existing, generated);
    toDeleteIds = plan.toDeleteIds; toCreate = plan.toCreate; preservedCount = plan.preservedCount;
    if (toDeleteIds.length) await models.ChronicleV2.deleteMany({ _id: { $in: toDeleteIds } });
  }

  const ChronicleService = require('./chronicleService');
  let created = 0;
  for (const data of toCreate) { await ChronicleService.record(data); created++; }
  if (created || toDeleteIds.length) {
    const { probe } = require('../utils/probeLogger');
    const name = character.characterName || character.name || ownerId;
    probe('S48-框架确保', `角色=${name} saveId=${saveId} force=${force} 拆骨架=${toDeleteIds.length} 保血肉=${preservedCount} 新生=${created}`);
  }
  return { created, skipped: false, deleted: toDeleteIds.length, preserved: preservedCount };
}

/**
 * 7b. 逐档确保（创建钩子用·角色 gameId 下全部存档各生成一套——存档隔离铁律随行）
 * 单档失败不阻塞其他档（Logger.error 记账）。
 */
async function ensureFrameworkBeadsForAllSaves({ character, gameId, force = false }) {
  const models = require('../models');
  const gid = gameId || character?.gameId;
  if (!gid || !character) return { saves: 0, results: [] };
  const saves = await models.UserSave.find({ gameId: gid, isDeleted: { $ne: true } })
    .select('_id data.worldState.gameTime').lean();
  const results = [];
  for (const s of saves) {
    const saveId = String(s._id);
    try {
      const gameTime = s?.data?.worldState?.gameTime || null;
      results.push({ saveId, ...(await ensureFrameworkBeads({ character, gameId: gid, saveId, gameTime, force })) });
    } catch (e) {
      Logger.error(`[QianlongService] ensureFrameworkBeads 档=${saveId} 失败（非阻塞）: ${e.message}`);
      results.push({ saveId, error: e.message });
    }
  }
  return { saves: saves.length, results };
}

/**
 * 8. 模板层确保/重建（TD-B2·M2 改道：TD-A2 创建钩子与 birthTime 变更钩子自此产/重建**模板层**珠——
 *    旧档不动·self-contained（E1 哨兵档/E4 档内不回写）。语义=ensureFrameworkBeads 的模板态镜像。
 * @param {Object} p - { character, gameId, gameTime, force }——gameTime 缺省=大荒历故事起点（E5 修订·见下）
 *
 * E5 修订（2026-09-02 雷定音）：模板层时间锚=**世界历法起点**（calendar.startTime·与开档 initialTime
 * 同源 `initialTime`（userSaves.js·原 :164））——「她的过去=从出生到故事开场」，作品级常量，钟不随档摆/不随残档 400。
 * 参照档（referenceSaveId）降为编辑器显式工具（看「她在某档时刻的样子」），不再当缺省。
 * 双历法存照（候接通）：大荒历=主干游戏历（开钟/存档/prompt）；大荒轩辕历=玩家显示历
 * （anchorTime 现仅场景卦象推导消费·显示转换层未接线）——将来万岁级角色的 birthTime 高位
 * （元会运世）须与轩辕历 anchor 对表（当前游戏主钟未带高位·无冲突·候历法专项/TD-B3）。
 */
async function ensureTemplateBeads({ character, gameId, gameTime, force = false, ownerType, origin = '模板层' }) {
  const models = require('../models');
  const owner = ownerResolver.normalizeOwnerType(ownerType);   // ★P2-1：缺省 'character'（H-1）
  const ownerId = String(character?._id || character?.id || '');
  if (!ownerId || !gameId) return { created: 0, skipped: true, reason: '缺参' };
  // E5 修订：gameTime 未传→世界历法起点（calendar.startTime·与开档同源）；无历法配置→跳过
  if (!gameTime) {
    const TimeEngine = require('./timeEngine');
    const calendar = await TimeEngine.getCalendar(gameId);
    gameTime = calendar?.startTime || null;
    if (!gameTime) return { created: 0, skipped: true, reason: '无历法起点（calendar.startTime 缺失）' };
  }
  const baseQuery = { gameId, saveId: TEMPLATE_SAVE_ID, ownerType: owner, ownerId, qianlong: true };
  // ★TD-20261222-ROSTER-LEADER-TIME：同 ensureFrameworkBeads——名册（eventType=yaobian）不是骨架，
  //   不得被 existing 计数，否则模板只有名册时 force=false 误判“已有框架”而 skipped。
  const existing = await models.ChronicleV2.find({ ...baseQuery, source: 'qianlong_framework', eventType: { $ne: 'yaobian' } })
    .select('_id entryId layerType ageTag summary source eventType').lean();
  if (existing.length && !force) return { created: 0, skipped: true, existing: existing.length };

  const generated = generateFrameworkBeads({ character, gameTime, gameId, saveId: TEMPLATE_SAVE_ID, ownerType: owner, origin });
  let toCreate = generated, toDeleteIds = [], preservedCount = 0;
  if (existing.length && force) {
    const plan = planFrameworkRegen(existing, generated);
    toDeleteIds = plan.toDeleteIds; toCreate = plan.toCreate; preservedCount = plan.preservedCount;
    if (toDeleteIds.length) await models.ChronicleV2.deleteMany({ _id: { $in: toDeleteIds } });
  }
  const ChronicleService = require('./chronicleService');
  let created = 0;
  for (const data of toCreate) { await ChronicleService.record(data); created++; }
  if (created || toDeleteIds.length) {
    const { probe } = require('../utils/probeLogger');
    const name = character.characterName || character.name || ownerId;
    // ★TL-6（W3·雷 2026-09-19 六门定音）：faction 模板确保（ensureFactionTemplateBeads）共用本链——
    //   主语按 ownerType 诚实归因（判例㉒：对势力说「角色」是受众错位）；角色/玩家支针文**逐字不动**。
    const subject = owner === ownerResolver.OWNER_TYPE_FACTION
      ? `势力=${name} ownerType=faction`
      : (owner === ownerResolver.OWNER_TYPE_WORLD ? `天下=天下 ownerType=world`
        // ★TD-20261108-YINGWU-Y3（件②·令 §2.4）：object 支（否则针文写「角色=寒雪剑」= 受众错位·判例㉒。
        //   本支为**防御性**：应物模板层走 ensureObjectTemplateBeads（world/character 两档分派），不经本函数；
        //   若日后有人把 object 直接喂进 ensureTemplateBeads，针文仍诚实。）
        : (owner === ownerResolver.OWNER_TYPE_OBJECT ? `应物=${name} ownerType=object` : `角色=${name}`));
    probe('S51-模板写', `${subject} 珠数=${created} 拆骨架=${toDeleteIds.length} 保血肉=${preservedCount} 档=__template__`);
  }
  return { created, skipped: false, deleted: toDeleteIds.length, preserved: preservedCount };
}

/**
 * 9. 开档物化（TD-B2·B2-09·E2 定音）：新档建成后把模板珠串复制进档——
 *    ①查该 game 全角色模板珠 ②逐角色逐珠复制（新 entryId/saveId·materializedFrom=模板 entryId 溯源锚）
 *    ③双源兜底（M3）：某角色模板 0 珠→generateFrameworkBeads 现算直产（源=现算）
 *    ④幂等：档内该角色已有 qianlong 珠→跳过 ⑤失败语义交调用方（开档钩子 fire-and-forget）
 *
 *    ★TD-PLAYERGUARD2 P2-8（2026-09-12 小地道）：**候选面**由「该 game 全部 `Character`」扩为
 *      「该 game 全部 `Character` **+ 本档的玩家 `UserCharacter`**」，两类角色走**同一段循环体**
 *      （只以 `ownerType` 区分·判例㉑：不按来源另写一条物化链）。
 *      **D2 定音**：`gameId` 在**存档级**取（物化本就按存档发生·存档自带 `gameId`）——
 *      **不新增** `UserCharacter.gameId` 字段（零模型改动）。
 * @returns {Promise<{roles, materialized, computed, skipped}>}
 */
/**
 * 9a. 物化计划（TD-B2·B2-23 靶⑭纯函数——M3 双源判定抽出·免 mock 直钉）
 * ★TL-6（W4·雷 2026-09-19 T4 定音）：hasBirthTime 判据按 ownerType 分派——
 *   faction 锚=foundingTime（由调用方折算传入）·world 锚=世界原点**恒有**（只看 gameTime）。
 *   ★第 4 参缺省 'character'（判例㉓「默认值就是契约」）：既有三参调用（角色/玩家）行为**逐字不变**。
 * @returns {{mode: 'copy'|'compute'|'skip'}} copy=模板有珠 / compute=现算直产（M3）/ skip=无从产珠
 */
function planMaterializeRole(tplCount, hasAnchor, hasGameTime, ownerType) {
  if (tplCount > 0) return { mode: 'copy' };
  const ot = ownerResolver.normalizeOwnerType(ownerType);
  if (ot === ownerResolver.OWNER_TYPE_WORLD) {
    // world 恒可产（锚=世界原点·`generateWorldFrameworkBeads`（原 :1432）恒有）——缺 gameTime 仍无从算（skip·不 400）
    return hasGameTime ? { mode: 'compute' } : { mode: 'skip' };
  }
  // character/playerCharacter 锚=mingPan.birthTime（原判据逐字）；faction 锚=foundingTime（调用方折算传入）
  if (hasAnchor && hasGameTime) return { mode: 'compute' };
  return { mode: 'skip' };
}

/** 物化分组键（★P2-8：`ownerType|ownerId`——两类 owner 共用一张模板表，**不可**只用 ownerId 作键） */
function _ownerKey(ownerType, ownerId) {
  return `${ownerResolver.normalizeOwnerType(ownerType)}|${String(ownerId)}`;
}

/** ★TD-20261228-MAT-FAST-RESTORE：分片物化 core/rest 合并用 fwStat 暂存（WeakMap 防污染返回四键契约） */
const _matFwStatByResult = new WeakMap();

/** 从 schedule 条目里读某 hour 的排班 location（兼容 POJO / Mongoose Map / entries 数组三种 baseSchedule） */
function _scheduleLocAt(scheduleDoc, hour) {
  const bs = scheduleDoc && scheduleDoc.baseSchedule;
  if (!bs) return '';
  let item = null;
  if (typeof bs.get === 'function') item = bs.get(String(hour)) || bs.get(Number(hour)) || null;
  else if (Array.isArray(bs)) {
    const hit = bs.find(e => Array.isArray(e) && Number(e[0]) === Number(hour));
    item = hit ? hit[1] : null;
  } else item = bs[String(hour)] || bs[Number(hour)] || null;
  if (!item) return '';
  return String((typeof item === 'string' ? item : (item.location || item.sceneId || '')) || '').trim();
}

/**
 * 纯函数：计算「开局核心 owner key 集」（开档响应前 await 的核心小包范围）
 * 组成：本档玩家本人 UC + world 哨兵 + 开局位置前缀匹配的势力（及其成员角色）+ 开局 hour 排班恰在当前场景的角色。
 * 与 'rest' 差集严格互补（互斥、并集 = 全部 owner），零跨分片双写。
 */
function _computeCoreOwnerKeys({ roles, playerUcId, currentLocation, hour, schedules = [] }) {
  const loc = String(currentLocation || '').trim();
  const coreFactionIds = new Set();
  if (loc) {
    const cands = [];
    for (const r of (roles || [])) {
      if (r.ownerType !== ownerResolver.OWNER_TYPE_FACTION) continue;
      const hq = String(r.doc?.headquarters || '').trim();
      if (!hq || hq.length < 6) continue;
      if (loc === hq || loc.startsWith(hq + '/') || hq.startsWith(loc + '/')) cands.push({ id: String(r.doc._id), hqLen: hq.length });
    }
    // 多个候选势力只取最具体的（headquarters 最长者）所在势力群（同 hq 者一起收）
    if (cands.length) {
      const maxLen = Math.max(...cands.map(c => c.hqLen));
      for (const c of cands) if (c.hqLen === maxLen) coreFactionIds.add(c.id);
    }
  }
  const h = Number.isInteger(Number(hour)) ? Number(hour) : 0;
  const schedCharIds = new Set();
  for (const s of (Array.isArray(schedules) ? schedules : [])) {
    if (!s || !s.characterId) continue;
    if (loc && _scheduleLocAt(s, h) === loc) schedCharIds.add(String(s.characterId));
  }

  const keys = new Set();
  for (const r of (roles || [])) {
    const id = String(r.doc?._id || '');
    if (r.ownerType === ownerResolver.OWNER_TYPE_WORLD) keys.add(_ownerKey(r.ownerType, id));
    else if (r.ownerType === PLAYER_OWNER_TYPE && playerUcId && id === String(playerUcId)) keys.add(_ownerKey(r.ownerType, id));
    else if (r.ownerType === ownerResolver.OWNER_TYPE_FACTION && coreFactionIds.has(id)) keys.add(_ownerKey(r.ownerType, id));
    else if (r.ownerType === ownerResolver.OWNER_TYPE_CHARACTER && (coreFactionIds.has(String(r.doc?.factionId || '')) || schedCharIds.has(id))) keys.add(_ownerKey(r.ownerType, id));
  }
  return keys;
}

async function materializeTemplateForSave({ gameId, saveId, gameTime, materializeScope = 'all', priorResult = null }) {
  const models = require('../models');
  if (!gameId || !saveId || saveId === TEMPLATE_SAVE_ID) return { roles: 0, materialized: 0, computed: 0, skipped: 0 };
  // ★P2-8·D2：gameId 取**存档级**（存档自带 gameId；不新增 UserCharacter.gameId）+ 取玩家归属指针
  const save = await models.UserSave.findById(saveId).select('gameId userId data.userCharacter.characterId').lean();
  const saveGameId = save?.gameId || gameId;
  if (!saveGameId) return { roles: 0, materialized: 0, computed: 0, skipped: 0 };

  const templates = await models.ChronicleV2.find({ gameId: saveGameId, saveId: TEMPLATE_SAVE_ID, qianlong: true })
    .sort({ layer: -1, createdAt: 1 }).lean();
  const byOwner = new Map();
  for (const t of templates) {
    const key = _ownerKey(t.ownerType, t.ownerId);
    if (!byOwner.has(key)) byOwner.set(key, []);
    byOwner.get(key).push(t);
  }
  // 候选①：NPC（既有面·逐字零改变）
  const chars = await models.Character.find({ gameId: saveGameId }).select('_id name characterName mingPan factionId').lean();
  const roles = chars.map(ch => ({ ownerType: ownerResolver.OWNER_TYPE_CHARACTER, doc: ch }));
  // 候选②：★UC-ISO-P1 选项甲修订（雷 2026-12-28「按照甲走 P1」+ 10:51 三层模型，取代 P2-16·D6「与档内指针无关按书混物化」）：
  //   保留「按书隔离」（下方 templates 已按 saveGameId 本书过滤）与档属主 userId 守卫（ucQuery.userId 原样不动）；
  //   同书候选玩家 UC **只取本档选定玩家（save.data.userCharacter.characterId）**，未选角色（中性档）不物化任何玩家模板珠；
  //   其他玩家 UC 的模板珠留在 __template__ 正源各归各档，不再复制进本档桶。
  const playerUcId = save?.data?.userCharacter?.characterId;
  const tplPlayerIds = playerUcId ? [String(playerUcId)] : [];
  if (tplPlayerIds.length) {
    const ucQuery = { _id: { $in: tplPlayerIds } };
    if (save?.userId) ucQuery.userId = save.userId;
    const playerUcs = await models.UserCharacter.find(ucQuery).select('_id name mingPan cultivation').lean();
    for (const uc of playerUcs) roles.push({ ownerType: PLAYER_OWNER_TYPE, doc: uc });
  }
  // 候选③：★**本档归属指针**的玩家 UC —— **仅作 M3 双源兜底**（其在本书模板层**无珠**时"现算直产"）：
  //   保住 M3「模板无珠也不空来路」与「未排盘零珠（来源=开档）」销账锚；若该 UC 在本书模板层**有珠**
  //   ⇒ 已由候选②覆盖 ⇒ 由下方去重收口（同一 owner 只物化一次）。
  //   ★登记（诚实）：这仍是"按档"的一条候选，但**不再是玩家候选的来源**——按书集合为空时才由它补位，
  //     且只可能走 compute/skip（copy 要求模板有珠 ⇒ 必已被候选②取到）。若 P3-g 裁定须"纯按书"，
  //     删掉本块即可（影响面 = M3 双源与 A3 开档锚对玩家失效）。
  let playerUc = null;
  if (playerUcId) {
    //   ★P2-17：**同一道「档属主」守卫必须对称覆盖本候选**（判例㉑ 归一化必须对称·不许按来源打补丁）——
    //     否则"存档指向他人 UC"时，候选③ 仍会把他人的 UC **物化/现算**进我的档。实测（只加 `userId` 投影、
    //     不加本守卫）：靶① 仍落 2 颗、靶①b 现算 3 颗（证据 `tmp-p217-owner-guard.selectonly.txt`）。
    const ucByIdQuery = { _id: String(playerUcId) };
    if (save?.userId) ucByIdQuery.userId = save.userId;
    playerUc = await models.UserCharacter.findOne(ucByIdQuery).select('_id name mingPan cultivation').lean();
    if (playerUc) roles.push({ ownerType: PLAYER_OWNER_TYPE, doc: playerUc });
  }
  // 候选④：★TL-6（W4·雷 2026-09-19 T4 定音「保留逐档钩子+模板层并行·新档走物化」）——该书全部势力。
  //   散修（isRogueCollective）**豁免**（观众席无潜龙珠·TL-1 定音语义）；foundingTime/hexagram 随选
  //   （compute 支 ensureFactionFrameworkBeads 的锚与本命卦源）。幂等粒度不变：档内已有 faction 珠整 owner 跳
  //   （存量 19,986×6 档 faction 旧档天然跳过=self-contained·T4 旧档零扰动）。
  const factions = await models.Faction.find({ gameId: saveGameId, isRogueCollective: { $ne: true } })
    .select('_id name hexagram foundingTime headquarters').lean();
  for (const f of factions) roles.push({ ownerType: ownerResolver.OWNER_TYPE_FACTION, doc: f });
  // 候选⑤：★TL-6（W4）：world 合成 owner（照 ownerResolver.resolveOwner world 合成先形——
  //   哨兵归属无集合无文档·doc 恒 {_id:'world', name:'天下'}；`WORLD_OWNER_ID`（原 :1421）同值同源）。
  roles.push({ ownerType: ownerResolver.OWNER_TYPE_WORLD, doc: { _id: WORLD_OWNER_ID, name: '天下' } });
  // 候选⑥：★TD-20261108-YINGWU-Y3（件③·令 §三.2·P0 裁「`Object.find({ gameId })` 全书写物」）——
  //   该书全部应物（照候选④ faction「书的面」语义·**非按档**）：应物是 gameId 级实体、珠是 saveId 级存储
  //   ⇒ 每档各物化一套（存档隔离铁律随行·与 faction/world 同构）。
  //   ★档位（world/character/followBearer）在物化/现算内部分派（`ensureObjectFrameworkBeads` 单入口·
  //     判据只此一处·判例㉑），本处**不按档筛候选**（否则"候选面"会漂移成第二处判据）。
  const objects = await models.Object.find({ gameId: saveGameId }).lean();
  for (const o of objects) roles.push({ ownerType: ownerResolver.OWNER_TYPE_OBJECT, doc: o });
  // ★去重（候选②/③ 可能是同一个 UC·P2-16）：同一 `ownerType|ownerId` 只物化一次（判例㉑ 单入口）
  const seenRoleKeys = new Set();
  const dedupedRoles = roles.filter(r => {
    const k = _ownerKey(r.ownerType, r.doc._id);
    if (seenRoleKeys.has(k)) return false;
    seenRoleKeys.add(k);
    return true;
  });
  roles.length = 0;
  Array.prototype.push.apply(roles, dedupedRoles);
  const allRolesLen = roles.length;

  // ★TD-20261228-MAT-FAST-RESTORE：按需核心分片过滤（materializeScope 缺省 'all' 零改变原全量行为与针）
  if (materializeScope === 'core' || materializeScope === 'rest') {
    let currentLocation = '';
    let hour = 0;
    let schedules = [];
    try {
      const sCore = await models.UserSave.findById(saveId).select('data.worldState.currentLocation data.worldState.gameTime.hour').lean();
      currentLocation = sCore?.data?.worldState?.currentLocation || '';
      hour = sCore?.data?.worldState?.gameTime?.hour ?? 0;
    } catch (_) { /* 缺省诚实：拿不到位置则核心仅玩家+world */ }
    try {
      if (models.CharacterSchedule && typeof models.CharacterSchedule.find === 'function') {
        schedules = await models.CharacterSchedule.find({ gameId: saveGameId, $or: [{ saveId: String(saveId) }, { saveId: null }] }).lean();
      }
    } catch (_) { schedules = []; }
    const coreKeys = _computeCoreOwnerKeys({ roles, playerUcId, currentLocation, hour, schedules });
    const filtered = roles.filter(r => {
      const k = _ownerKey(r.ownerType, r.doc._id);
      return materializeScope === 'core' ? coreKeys.has(k) : !coreKeys.has(k);
    });
    roles.length = 0;
    Array.prototype.push.apply(roles, filtered);
  }

  const ChronicleService = require('./chronicleService');
  let materialized = 0, computed = 0, skipped = 0;
  // ★TL-6（W4·令 §四「S51 族全扩·带量 N=0 也打」）：faction/world 支分账（追加进 S51-开档物化针尾·
  //   带量口径：物化/现算按**珠数**计·跳按 owner 计——skip 无珠可计）
  const fwStat = { faction: { copy: 0, compute: 0, skip: 0 }, world: { copy: 0, compute: 0, skip: 0 }, object: { copy: 0, compute: 0, skip: 0 } };
  // ★TD-20261228-MAT-FAST-RESTORE 件①：copy 支收集入参后分批 insertMany（与单颗 record 同走 _buildBead 构造），
  //   消除 1.7 万颗逐颗串行单文档 insert 的 64~70s 网络往返瓶颈；计数在批量成功后按实插数累加。
  const copyBatchItems = [];
  let copyEntrySeq = 0;
  for (const role of roles) {
    const owner = role.ownerType;
    const ch = role.doc;
    // ★TD-20261108-YINGWU-Y3（件①·R1 收口·令 §一·案 1）：**唯一一处**不从入参来的 ownerId——
    //   应物的归属键是业务键 `objectId`（会典 21 §3.1：`_id` 不作归属键），其余 ownerType 取 `_id` 逐字不变。
    //   ★另三处（`generateFrameworkBeads`/`ensureFrameworkBeads`/`ensureTemplateBeads` 的
    //     `String(character._id …)`）**一字不动**：靠包装层伪角色 `_id = String(object.objectId)` 兜住（令 §〇.7）。
    //   ★红线：**禁止**把 objectId 写进 Object 文档的 `_id` 槽（本行只读不写）。
    const ownerId = owner === ownerResolver.OWNER_TYPE_OBJECT ? String(ch.objectId) : String(ch._id);
    const hasInSave = await models.ChronicleV2.countDocuments({ gameId: saveGameId, saveId, ownerType: owner, ownerId, qianlong: true });
    if (hasInSave > 0) { skipped++; if (fwStat[owner]) fwStat[owner].skip++; continue; }
    const tpl = byOwner.get(_ownerKey(owner, ownerId)) || [];
    // ★TL-6（W4）：锚判据按 ownerType 折算——faction=foundingTime·world=恒有（原点）·角色/玩家=mingPan.birthTime（原判据逐字）
    const hasBirthTime = !!(ch.mingPan?.birthTime);
    const hasAnchor = owner === ownerResolver.OWNER_TYPE_FACTION ? !!ch.foundingTime
      : (owner === ownerResolver.OWNER_TYPE_WORLD ? true
        // ★TD-20261108-YINGWU-Y3（件③·令 §三.2）：object 主锚=**object.birthTime**（皇极八层·
        //   与角色 mingPan.birthTime / 势力 foundingTime 同语义）；`_id`/`objectId` 都不是锚。
        : (owner === ownerResolver.OWNER_TYPE_OBJECT ? !!ch.birthTime : hasBirthTime));
    const plan = planMaterializeRole(tpl.length, hasAnchor, !!gameTime, owner);
    if (plan.mode === 'copy') {
      for (const t of tpl) {
        // 预生成全局序号唯一 entryId（entryId 为 unique:true；同毫秒生成 1 万随机空间必撞生日悖论）——
        // 保留 chnv2_<ts>_<seq>_<rand> 纯数字下划线段格式；_buildBead 优先采用 data.entryId。
        const payload = {
          entryId: `chnv2_${Date.now()}_${copyEntrySeq++}_${Math.floor(Math.random() * 100000)}`,
          gameId: saveGameId, saveId,
          layer: t.layer, layerType: t.layerType, spacetime: t.spacetime,
          ownerType: owner, ownerId,
          narrativeDensity: t.narrativeDensity || 'skeleton',
          summary: t.summary,
          flesh: t.flesh || undefined,
          eventType: t.eventType,
          qianlong: true,
          ageTag: t.ageTag,
          // ★TD-20261222-ROSTER-LEADER-TIME：metadata 是名册写口的种类/来历/role 载体；
          //   旧物化白名单漏它 ⇒ 副本丢 metadata.roster，listRoster 兜底成 kind='join'，变更被显示为入册。
          metadata: t.metadata || undefined,
          targetCharIds: (t.targetCharIds && t.targetCharIds.length) ? t.targetCharIds : undefined,
          materializedFrom: t.entryId,
          source: t.source || 'qianlong_framework',
          // TD-QIANLONG-EMB-5（2026-09-03 雷定音·物化丢向量）：此前物化复制字段白名单漏 auraField——
          // 模板珠有 18 颗带向量，物化副本全 0 向量 → 档内问句感知检索不到带向量珠 → S52 失效。
          // 修复：透传 auraField（含 embedding.vector·`ChronicleService.record`（原 :146）已支持）。
          auraField: t.auraField || undefined,
          // TD-QIANLONG-YAOFACE-Q3（2026-09-07 雷定音·物化漏爻色层·消费暗卫深挖）：
          // 模板珠有爻色(yaoAnchor.position+yaoChange.postManifest·作者设的"触及之爻+显影")·但物化复制字段白名单只到
          // auraField(EMB-5)·漏 yaoAnchor/yaoChange/yaoProfile → 档内珠剥爻色 → recall 到的档内珠 yaoAnchor=undefined
          // → 渲染面"（触及·X爻·显影）"行不出现(九为色进不了【她的来路】)。与 EMB-5 同型缺口·一次性补透传。
          // 现实依据：`ChronicleService.record` `yaoAnchor`（原 :137）/`yaoChange`（原 :139）/`yaoProfile`（原 :147）已支持(透传白名单·见 chronicleService.js)。
          yaoAnchor: t.yaoAnchor || undefined,
          yaoChange: t.yaoChange || undefined,
          yaoProfile: t.yaoProfile || undefined,
          // ★N-2 补修（2026-09-28·雷实测「此事必传勾了没随同步下发」）：物化复制白名单**再漏一字段**——
          //   与上方 EMB-5（auraField）/YAOFACE-Q3（yaoAnchor/yaoChange/yaoProfile）**同型第三例**：
          //   白名单逐字段复制 ⇒ 新增字段没人加进来就在档内静默丢失。
          //   实证：模板珠 renown=true，6 档副本 renown 全 false（`materializedFrom` 溯源一致·判例㉒ 形态）。
          renown: t.renown || undefined,
          // ★TD-20260928-ACTORS（N-2d·§四-甲 **第 8 段**·物化复制白名单）：`eventActorIds` 随复制下发
          //   （同 EMB-5/YAOFACE-Q3/renown 家族·**C-E1 锚守护**）——漏它 ⇒ 新档副本无"涉及人物"（静默丢弃）。
          //   ★非空才传（空/缺省交 schema `default: []`）；★T53 差集锚夹具已给**非空**值
          //     （空 vs 空时 T53 对 `[]` **眼睛看不见**·P1 §四-E-②）。
          eventActorIds: (t.eventActorIds && t.eventActorIds.length) ? t.eventActorIds : undefined
        };
        copyBatchItems.push({ ownerType: owner, payload });
      }
    } else if (plan.mode === 'compute') {
      // M3 双源兜底：模板无珠→现算直产（源=现算）——归并前新档不空来路
      // ★TL-6（W4·令 §一）：现算器按 ownerType 分派（faction→`ensureFactionFrameworkBeads`（原 :1325）·
      //   world→`ensureWorldFrameworkBeads`（原 :1475）恒可产）——守卫/幂等/B 案补差随各自 ensure 内建；
      //   角色/玩家支走原 generateFrameworkBeads 直产链（**逐字不动**）。
      if (owner === ownerResolver.OWNER_TYPE_FACTION) {
        const r = await ensureFactionFrameworkBeads({ faction: ch, gameId: saveGameId, saveId, gameTime, force: false, origin: '开档' });
        computed += (r && r.created) || 0;
        if (fwStat[owner]) fwStat[owner].compute += (r && r.created) || 0;
      } else if (owner === ownerResolver.OWNER_TYPE_WORLD) {
        const r = await ensureWorldFrameworkBeads({ gameId: saveGameId, saveId, gameTime, force: false, origin: '开档' });
        computed += (r && r.created) || 0;
        if (fwStat[owner]) fwStat[owner].compute += (r && r.created) || 0;
      } else if (owner === ownerResolver.OWNER_TYPE_OBJECT) {
        // ★TD-20261108-YINGWU-Y3（件③·令 §三.2）：object 现算**走单入口**（内部按档分派并喂伪角色）——
        //   ★**不得**裸喂文档给 `generateFrameworkBeads`：Object 文档无 `mingPan.birthTime`
        //     ⇒ 静默 0 珠（判例㉒ 静默失败·令文原话「不得裸喂文档」）。
        const r = await ensureObjectFrameworkBeads({ object: ch, gameId: saveGameId, saveId, gameTime, force: false, origin: '开档' });
        computed += (r && r.created) || 0;
        if (fwStat[owner]) fwStat[owner].compute += (r && r.created) || 0;
      } else {
        const gen = generateFrameworkBeads({ character: ch, gameTime, gameId: saveGameId, saveId, ownerType: owner, origin: '开档' });
        for (const data of gen) { await ChronicleService.record(data); computed++; }
      }
    } else {
      skipped++;
      if (fwStat[owner]) fwStat[owner].skip++;
      // ★P2-9·A3（C-1 判据的**开档路销账锚**）：玩家角色未排盘 ⇒ 零珠是**正确行为**（合法终态）。
      if (owner === PLAYER_OWNER_TYPE && !hasBirthTime) {
        try {
          const { probe } = require('../utils/probeLogger');
          probe('PLAYERGUARD2-未排盘零珠', `玩家=${ch.name || '(无名)'} 结果=尚未排盘·零珠（合法终态·非错误） 来源=开档`);
        } catch (_) { /* 埋点静默 */ }
      }
    }
  }
  // ★TD-20261228-MAT-FAST-RESTORE 件①：copy 候选统一分批落库（每批 1000 颗）。
  //   同构保证：_buildBead 与 record 为同一纯函数构造器（含 beadManifest/yaoProfile/experienceMeta/白名单清理），
  //   insertMany 默认 validateBeforeInsert 走同一 schema 校验；不用旧 recordBatch 因其会额外写 prevBeadId；
  //   qianlong:true 在 _scheduleCondensation 首行豁免，故逐颗 record 原本也无凝练侧链触发。
  const MAT_INSERT_CHUNK = 1000;
  for (let i = 0; i < copyBatchItems.length; i += MAT_INSERT_CHUNK) {
    const slice = copyBatchItems.slice(i, i + MAT_INSERT_CHUNK);
    const docs = slice.map(x => ChronicleService._buildBead(x.payload));
    const inserted = await models.ChronicleV2.insertMany(docs, { ordered: true });
    const nIns = Array.isArray(inserted) ? inserted.length : docs.length;
    materialized += nIns;
    const byOt = {};
    for (const x of slice) byOt[x.ownerType] = (byOt[x.ownerType] || 0) + 1;
    for (const ot of Object.keys(byOt)) {
      if (fwStat[ot]) fwStat[ot].copy += byOt[ot];
    }
  }

  const { probe } = require('../utils/probeLogger');
  const outStat = { roles: roles.length, materialized, computed, skipped };
  if (materializeScope === 'core') {
    // 核心小包阶段：只打核心就绪针，不打 S51-开档物化（保 S51 针「全量物化完成」原语义不误判）
    _matFwStatByResult.set(outStat, fwStat);
    if (materialized || computed) {
      probe('S51-核心物化就绪', `档=${saveId} 核心owner=${roles.length} 物化=${materialized} 现算=${computed} 跳过=${skipped}`);
    }
    return outStat;
  }
  if (materializeScope === 'rest') {
    const prev = priorResult || { roles: 0, materialized: 0, computed: 0, skipped: 0 };
    const pFw = _matFwStatByResult.get(prev) || null;
    const mTot = materialized + (prev.materialized || 0);
    const cTot = computed + (prev.computed || 0);
    const sTot = skipped + (prev.skipped || 0);
    const fwMerge = (k, field) => fwStat[k][field] + (pFw ? (pFw[k] ? pFw[k][field] : 0) : 0);
    if (mTot || cTot) {
      probe('S51-开档物化', `档=${saveId} 角色=${allRolesLen} 源=模板|现算 物化=${mTot} 现算=${cTot} 跳过=${sTot}`
        + ` 势力=物化${fwMerge('faction', 'copy')}/现算${fwMerge('faction', 'compute')}/跳${fwMerge('faction', 'skip')}`
        + ` 天下=物化${fwMerge('world', 'copy')}/现算${fwMerge('world', 'compute')}/跳${fwMerge('world', 'skip')}`
        + ` 应物=物化${fwMerge('object', 'copy')}/现算${fwMerge('object', 'compute')}/跳${fwMerge('object', 'skip')}`);
    }
    return outStat;
  }
  if (materialized || computed) {
    // ★TL-6（W4·令 §四 S51 族全扩）：针尾追加 faction/world 分账带量（0 也打·按 ownerType 可分解对账；
    //   角色/玩家支原针文逐字未动·仅追加字段）
    probe('S51-开档物化', `档=${saveId} 角色=${roles.length} 源=模板|现算 物化=${materialized} 现算=${computed} 跳过=${skipped}`
      + ` 势力=物化${fwStat.faction.copy}/现算${fwStat.faction.compute}/跳${fwStat.faction.skip}`
      + ` 天下=物化${fwStat.world.copy}/现算${fwStat.world.compute}/跳${fwStat.world.skip}`
      // ★TD-20261108-YINGWU-Y3（件③·令 §三.2）：应物支分账（破"恒打含 0"缺口·与 faction/world 同式）。
      + ` 应物=物化${fwStat.object.copy}/现算${fwStat.object.compute}/跳${fwStat.object.skip}`);
  }
  return outStat;
}

/**
 * 10. 模板→档内同步（TD-B2·B2-16/B2-22·E2 显式同步·施工定=新轻端点 sync-template）：
 *     对账语义——①补缺：模板有而档内无（按 materializedFrom 对账）→复制
 *     ②刷骨架：档内对应珠仍 pristine（source=qianlong_framework+模板语）→summary/spacetime/ageTag 刷到模板版
 *     ③保血肉：档内对应珠已填肉→保留不动（E4 档内自演化优先）
 *     ★④认亲（2026-09-24·雷实测抓获「sync 双份」）：materializedFrom 未命中的**框架珠**再按亲缘键
 *       （layerType|ageTag）兜底——命中 ⇒ 回写 materializedFrom 归谱 + 照②/③处置（生成器产的档内珠
 *       不再被当"缺"而双份）。事件珠不认亲（同层同标可有多颗不同事）。
 * @returns {Promise<{added, refreshed, preservedFlesh, adopted}>}
 */
async function syncTemplateToSave({ gameId, saveId, ownerId, ownerType, dryRun = false }) {
  const models = require('../models');
  const owner = ownerResolver.normalizeOwnerType(ownerType);   // ★P2-1：缺省 'character'（H-1）
  if (!gameId || !saveId || saveId === TEMPLATE_SAVE_ID || !ownerId) {
    return { added: 0, refreshed: 0, preservedFlesh: 0 };
  }
  const PRISTINE_MARKERS = ['此段待叙事填充', '正在书写'];
  const isPristine = b => b.source === 'qianlong_framework'
    && PRISTINE_MARKERS.some(m => (b.summary || '').includes(m));

  const templates = await models.ChronicleV2.find({
    gameId, saveId: TEMPLATE_SAVE_ID, ownerType: owner, ownerId, qianlong: true
  }).sort({ layer: -1, createdAt: 1 }).lean();
  const saveBeads = await models.ChronicleV2.find({
    gameId, saveId, ownerType: owner, ownerId, qianlong: true
  }).lean();
  const byMat = new Map();
  for (const b of saveBeads) {
    if (b.materializedFrom) byMat.set(b.materializedFrom, b);
  }
  // ★2026-09-24（雷实测抓获「sync 双份」·TRACK TL-6 候修登记）：**认亲支**——
  //   生成器产的档内珠（ensure/开档现算·entryId 与模板不同源）在 materializedFrom 对账里**永不命中**
  //   ⇒ 改前必走"补缺"全量 ⇒ 档内双份（雷实测 336=168×2）。
  //   ⇒ 框架珠加**亲缘键**（layerType|ageTag）兜底：命中 ⇒ **认亲**（回写 materializedFrom 归谱）
  //   再照 pristine 判据走刷骨架/保血肉——不再当"缺"。
  //   ★只认框架珠：事件珠同层同标可有多颗（不同事）⇒ 不认亲（事件珠仍按 materializedFrom 对账）。
  const KIN_FRAMEWORK_LAYERS = ['origin', 'epoch', 'cycle', 'era', 'year'];   // 与 routes/qianlong.js FRAMEWORK_LAYERS 同值
  const byKin = new Map();
  for (const b of saveBeads) {
    if (b.materializedFrom) continue;                       // 已归谱的不参与认亲
    if (b.eventType === 'yaobian') continue;                // 事件珠不认亲（见上注）
    if (!KIN_FRAMEWORK_LAYERS.includes(b.layerType)) continue;
    const k = b.layerType + '|' + (b.ageTag || '');
    if (!byKin.has(k)) byKin.set(k, b);                     // 同键多颗取先见（双份现场的存量由清理脚本收·本函数只防新增）
  }

  const ChronicleService = require('./chronicleService');
  let added = 0, refreshed = 0, preservedFlesh = 0, adopted = 0;
  for (const t of templates) {
    const twin = byMat.get(t.entryId);
    // ★认亲（仅框架珠）：materializedFrom 未命中 ⇒ 试亲缘键
    const kin = twin ? null
      : (KIN_FRAMEWORK_LAYERS.includes(t.layerType) && t.eventType !== 'yaobian'
        ? byKin.get(t.layerType + '|' + (t.ageTag || '')) : null);
    const match = twin || kin;
    if (!match) {
      if (!dryRun) await ChronicleService.record({
        gameId, saveId,
        layer: t.layer, layerType: t.layerType, spacetime: t.spacetime,
        ownerType: owner, ownerId,
        narrativeDensity: t.narrativeDensity || 'skeleton',
        summary: t.summary,
        flesh: t.flesh || undefined,
        eventType: t.eventType,
        qianlong: true,
        ageTag: t.ageTag,
        // ★TD-20261222-ROSTER-LEADER-TIME：S51 补缺同漏（与物化同白名单病）；名册副本必须保 metadata.roster。
        metadata: t.metadata || undefined,
        targetCharIds: (t.targetCharIds && t.targetCharIds.length) ? t.targetCharIds : undefined,
        materializedFrom: t.entryId,
        source: t.source || 'qianlong_framework',
        // TD-QIANLONG-EMB-5（2026-09-03 雷定音·同步丢向量）：同步补缺复制同样漏 auraField——补透传。
        auraField: t.auraField || undefined,
        // TD-QIANLONG-YAOFACE-Q3（2026-09-07 雷定音·同步补缺漏爻色层·消费暗卫深挖）：
        // 同步补缺与物化同型缺口(EMB-5)·模板珠爻色被白名单剥 → 档内珠补缺后仍无爻色。与 EMB-5 同型·补透传。
        yaoAnchor: t.yaoAnchor || undefined,
        yaoChange: t.yaoChange || undefined,
        yaoProfile: t.yaoProfile || undefined,
        // ★N-2 补修（2026-09-28）：同步补缺与物化**同型第三例**——renown（作者钦定「此事必传」）补透传，
        //   否则模板勾了、档内补出来的副本仍是 false ⇒ 闻名判据源③ 在档内永远不生效。
        renown: t.renown || undefined,
        // ★TD-20260928-ACTORS（N-2d·§四-甲 **第 9 段**·同步补缺白名单）：与物化同型（漏它 ⇒ 补出来的副本无涉人）。
        eventActorIds: (t.eventActorIds && t.eventActorIds.length) ? t.eventActorIds : undefined
      });
      added++;
      continue;
    }
    // ★认亲归谱（kin 命中 ⇒ 档内珠从此记 materializedFrom·下次同步走 byMat 主路）
    if (kin) {
      if (!dryRun) await models.ChronicleV2.updateOne({ _id: kin._id }, { $set: { materializedFrom: t.entryId } });
      adopted++;
    }
    // ★N-2 补修（2026-09-28·雷实测）：**作者声明 `renown` 随同步收敛**——但**只在实际不同时写**
    //   （`!!` 归一比较 ⇒ 两侧都无此字段时零写入 ⇒ 既有「副本逐字不变」锚零扰动）。
    //   ★语义裁定：`renown` 是**正源对"此事必传"的作者声明**，不属于"档内自演化血肉"（E4 保护的是**血肉文本**）
    //     ⇒ 下方**两个分支都要收敛**（pristine 支随 $set 刷；非 pristine 支只补 renown·血肉一字不动）。
    const renownPatch = (!!match.renown !== !!t.renown) ? { renown: !!t.renown } : {};
    // ★TD-20260928-ACTORS（N-2d·§四-甲 **第 10 段**·同步收敛·照 `renownPatch` 1:1 建 `actorPatch`）：
    //   「涉及人物」与 `renown` 同属**作者声明面**（E4 保护的是**血肉文本**，不是声明）
    //   ⇒ **pristine 与非 pristine 两个分支都要收敛**。
    //   ★★真库已有 **6 档副本**（`source='qianlong_api'` ⇒ **非 pristine**）⇒ 只改 pristine 支的话
    //     它们**永不收敛**（P1 §四-A-3）；A5「此事必传 + 涉及人物 ⇒ 该档该人转闻名」的真机反证正取材于它们。
    //   ★零差异不写（数组逐字比较·两侧皆 `[]`/缺省 ⇒ 空补丁）⇒ 既有「副本逐字不变」锚零扰动。
    const actorIdsKey = (v) => JSON.stringify(Array.isArray(v) ? v : []);
    const actorPatch = (actorIdsKey(match.eventActorIds) !== actorIdsKey(t.eventActorIds))
      ? { eventActorIds: Array.isArray(t.eventActorIds) ? t.eventActorIds : [] } : {};
    if (isPristine(match)) {
      // ★2026-09-24（认亲收口·同批抓出）：刷骨架**补带 flesh**——但只在档内珠**无血肉**时下发
      //   （match 在内存·直接判）：模板血肉下发到空血肉珠（否则模板层写的血肉永远到不了"已有骨架"的档——
      //   雷 09-24 实测「档内看不到血肉」的正因之一）；档内已有 flesh ⇒ 不动（E4 档内自演化优先不松）。
      const twinFleshless = !match.flesh || !String(match.flesh).trim();
      if (!dryRun) await models.ChronicleV2.updateOne({ _id: match._id }, {
        $set: {
          summary: t.summary, spacetime: t.spacetime, ageTag: t.ageTag, layer: t.layer,
          ...(twinFleshless && t.flesh ? { flesh: t.flesh } : {}),
          // TD-QIANLONG-YAOFACE-Q3（2026-09-07）：刷骨架同步带爻色——模板珠爻色(yaoAnchor/yaoChange)随骨架刷到档内·
          // 否则档内珠刷骨架后爻色仍缺(与补缺路径一致·防"补缺带·刷骨架缺"的不对称)。
          yaoAnchor: t.yaoAnchor || undefined,
          yaoChange: t.yaoChange || undefined,
          yaoProfile: t.yaoProfile || undefined,
          ...renownPatch,                     // ★N-2 补修：作者声明随刷骨架收敛（相等时为空 ⇒ 零写入）
          ...actorPatch                       // ★TD-20260928-ACTORS N-2d：涉及人物随刷骨架收敛（同上·零差异为空）
        }
      });
      refreshed++;
    } else {
      // ★N-2 补修（2026-09-28）：档内已改血肉 ⇒ **血肉不动**（E4 一字不刷），但**作者声明 renown 仍收敛**——
      //   否则模板里"取消必传"在活跃档永远撤不掉（与"必传"下发是同一枚硬币）。零差异时不写。
      // ★TD-20260928-ACTORS（N-2d·第 10 段·★**本支是存量 6 档副本的唯一出口**）：`actorPatch` 在此**必须**一并落，
      //   否则「涉及人物」在非 pristine 副本上永不收敛（只写 renownPatch 就是本批最贵的漏法·P1 §四-A-3）。
      const declarePatch = { ...renownPatch, ...actorPatch };
      if (!dryRun && Object.keys(declarePatch).length) {
        await models.ChronicleV2.updateOne({ _id: match._id }, { $set: declarePatch });
      }
      preservedFlesh++;   // E4：档内填肉优先·不刷
    }
  }
  const { probe } = require('../utils/probeLogger');
  if (!dryRun && (added || refreshed || preservedFlesh)) {
    // ★认亲带量（2026-09-24）：**仅在有认亲时追加**「 认亲=N」（缺省零回归·判例㉓——旧针文逐字不变）
    const adoptNote = adopted ? ` 认亲=${adopted}` : '';
    // ★TL-6（W5·令 §一「world 显示名炸点修复」）：`modelForOwnerType('world')` **无集合可查**（返 null·
    //   `modelForOwnerType`（ownerResolver.js·原 :86）哨兵归属设计如此）⇒ 裸 `.findById` 必 TypeError 500——显式同步对 world 此前
    //   一用即炸。world 显示名恒「天下」（`resolveOwner` 合成 doc 先形（原 :139））；faction 走 Faction 集合取名。
    if (owner === ownerResolver.OWNER_TYPE_WORLD) {
      // ★S51-同步对账 faction/world 支带量（令 §四：ownerType+档尾 8 位+珠数；珠数=本次写入/刷写量）
      probe('S51-同步对账', `ownerType=world 天下=天下 档=…${String(saveId).slice(-8)} 补缺=${added} 刷骨架=${refreshed} 保血肉=${preservedFlesh} 珠数=${added + refreshed}${adoptNote}`);
    } else if (owner === ownerResolver.OWNER_TYPE_FACTION) {
      const FactionModel = ownerResolver.modelForOwnerType(owner);
      const fac = FactionModel ? await FactionModel.findById(ownerId).select('name').lean() : null;
      // ★S51-同步对账 faction 支带量（同上·带量纪律）
      probe('S51-同步对账', `ownerType=faction 势力=${ownerResolver.displayNameOf(owner, fac) || ownerId} 档=…${String(saveId).slice(-8)} 补缺=${added} 刷骨架=${refreshed} 保血肉=${preservedFlesh} 珠数=${added + refreshed}${adoptNote}`);
    } else if (owner === ownerResolver.OWNER_TYPE_OBJECT) {
      // ★TD-20261109-YINGWU-FLESH-B3（2026-11-09 施工中发现·#30）：object 维度的显示名**不能走 `findById`**
      //   ——物主键是业务键 `objectId`（A 案），`findById('obj_xxx')` 会 `CastError: Cast to ObjectId failed`
      //   ⇒ 改前**只要本次同步有补缺/刷骨架（added||refreshed>0）就必抛**（写入已提交、函数却 reject，
      //   调用方以为同步失败）。修法同 Y-2 的 object 桥：按 `{gameId, objectId}` 联合键取。
      //   锚：`backend/tests/flesh-b3-sync-object-anchor.test.js`（改前抛 ⇒ 红）。
      const ObjectModel = ownerResolver.modelForOwnerType(owner);
      const obj = ObjectModel ? await ObjectModel.findOne({ gameId, objectId: ownerId }).select('name').lean() : null;
      probe('S51-同步对账', `ownerType=object 应物=${(obj && obj.name) || ownerId} 档=…${String(saveId).slice(-8)} 补缺=${added} 刷骨架=${refreshed} 保血肉=${preservedFlesh} 珠数=${added + refreshed}${adoptNote}`);
    } else {
      // ★P2-1：ownerType 落 'character' 时逐字等价改前（`Character.findById`）——玩家侧走同一段取显示名
      const ch = await ownerResolver.modelForOwnerType(owner).findById(ownerId).select('name characterName').lean();
      probe('S51-同步对账', `档=${saveId} 角色=${ownerResolver.displayNameOf(owner, ch) || ownerId} 补缺=${added} 刷骨架=${refreshed} 保血肉=${preservedFlesh}${adoptNote}`);
    }
  }
  return { added, refreshed, preservedFlesh, adopted, ...(dryRun ? { dryRun: true } : {}) };   // ★2026-09-24：adopted=认亲归谱数（可选键·旧消费方不读不受影响）
}

/**
 * 事件珠坐标归一（2026-09-02 雷问「以哪个为准」）：平铺为大荒历绝对年（高位恒 1）——
 * 事件珠唯一存储形态（框架珠分解坐标为只读骨架·不受影响；钻取段分解坐标在写入时归一）。
 * 纯函数·toTotalYears 溶剂；月日辰原样保留；空输入返回 null。
 */
function toFlatSpacetime(sp) {
  if (!sp || typeof sp !== 'object') return null;
  const flatYear = Math.floor(toTotalYears(sp)) + 1;
  return {
    origin: 1, epoch: 1, cycle: 1, era: 1,
    year: flatYear,
    month: sp.month ?? 1, day: sp.day ?? 1, hour: sp.hour ?? 0,
    // ★TD-20261018-EVENTSCENE（①c·P0 定夺=条件展开）：作者钦定的发生地透传——
    //   **有 sceneId 才带键·空不落键**（恒带 sceneId:'' 写法必红 `qianlong.test.js:422` 八键零容忍锚）
    ...(sp.sceneId ? { sceneId: String(sp.sceneId) } : {})
  };
}

/**
 * buildYaoProfileFromSelection — 作者选卦+点动爻 → 完整 yaoProfile 运算（YF-1·离昭锁位）
 * 作者不必易学专家：只传「彼时卦名」+「动爻偏移」，后台用 getHexagramLineBits 算六爻位。
 * birthSnapshot（先天本命卦快照）凡调用方已有则保留·本函数不触碰（先天定·不可编）。
 * @param {Object} p - { hexagramName, movingYaoOffsets }
 * @returns {{ hexagram: String, yaoArray: Number[], yaoOffsets: Number[] }}
 * @throws 非法卦名（非 64 卦·getHexagramLineBits 对非法不抛错返全0·须显式校验）／动爻越界
 */
function buildYaoProfileFromSelection({ hexagramName, movingYaoOffsets } = {}) {
  const name = String(hexagramName || '').trim();
  if (!name) throw new Error('hexagramName 必填（彼时卦·作者选定）');
  const allNames = new Set();
  for (const [shortName, info] of Object.entries(CE_CONSTS.HEXAGRAM_64_INFO || {})) {
    allNames.add(shortName);
    if (info && info.alias) allNames.add(info.alias);
  }
  if (!allNames.has(name)) throw new Error('hexagramName 非法（非六十四卦）: ' + name);
  const yaoArray = getHexagramLineBits(name);
  if (!Array.isArray(yaoArray) || yaoArray.length !== 6) throw new Error('hexagramName 六爻位运算失败: ' + name);
  // 动爻空占位归一：旧珠 Schema 默认 yaoOffsets=[0,0,0,0,0,0]（6个0=无动爻·非"6爻都动"）——归一为空
  const rawOffsets = Array.isArray(movingYaoOffsets) ? movingYaoOffsets : [];
  const offsets = (rawOffsets.length === 6 && rawOffsets.every(o => o === 0)) ? [] : rawOffsets;
  const seen = new Set();
  for (const o of offsets) {
    if (!Number.isInteger(o) || o < 0 || o > 5) throw new Error('movingYaoOffsets 越界（须 0..5 整数）: ' + o);
    if (seen.has(o)) throw new Error('movingYaoOffsets 重复: ' + o);
    seen.add(o);
  }
  return { hexagram: name, yaoArray, yaoOffsets: [...offsets] };
}

/**
 * P2（2026-09-03 雷定音·正向集成）：潜龙珠向量生成——对齐凝练珠（consolidationEngine Phase3·record 时生成）。
 * 用 flesh/summary 文本经 EmbeddingUtil.getEmbedding 生成向量，写回珠的 auraField.embedding.vector。
 * 调用者传 userId（req.userId）→ AIConfigResolver 解析该用户 embeddingConfig（管理员专用预设 key）。
 * 失败静默降级（不阻塞珠写入·编辑/保存主链零影响——向量只是召回增强）。
 * @param {Object} p - { gameId, saveId, beadId, text, userId }
 * @returns {Promise<Object|null>} 更新后的珠 或 null（嵌入失败降级）
 */
async function generateEmbeddingForBead({ gameId, saveId, beadId, text, userId }) {
  if (!text || !String(text).trim()) return null;
  try {
    const EmbeddingUtil = require('../utils/embedding');
    const models = require('../models');
    const vector = await EmbeddingUtil.getEmbedding(String(text).trim(), null, userId);
    if (!Array.isArray(vector) || !vector.length) return null;
    const config = require('../config');
    const bead = await models.ChronicleV2.findOneAndUpdate(
      { gameId, saveId, entryId: beadId },
      {
        $set: {
          'auraField.embedding.vector': vector,
          'auraField.embedding.model': config.embedding.model,
          'auraField.embedding.generatedAt': new Date()
        }
      },
      { new: true, lean: false }
    ).lean();
    return bead || null;
  } catch (e) {
    Logger.warn(`[Qianlong] 潜龙珠向量生成失败（降级·不影响珠写入）: ${e.message}`);
    return null;
  }
}

/**
 * ★TD-QIANLONG-BATCH-HOOK（2026-09-13·雷定音「收敛为唯一入口」）：角色写入后的**模板层框架珠同步**唯一入口。
 *
 * ── 病（血证·2026-09-13 轩辕烈金 0 珠案）──────────────────────────────────────────
 *   产珠钩子在 `POST /api/characters`、`PUT /api/characters/:id`、`PUT /:id/mingpan` **各写一份**，
 *   而 `POST /api/characters/batch`（第七写口·雷建档/改档实际走的就是它）**一份都没有**：
 *     · 建档 ⇒ 不产珠；
 *     · 改生年（1290000 → 1267800）⇒ 不重产 ⇒ 框架珠**永停 0 颗**。
 *   ★同型坑在 `PUT /api/characters/:id` 上**已踩过一次**（`routes/characters.js` `findByIdAndUpdate`（原 :627-629）的批注即当年病历：
 *     "此路改生年不触发重建→框架珠停在旧岁数"），batch 又漏 ⇒ 判例㉑「不许按来源打补丁」：
 *     **把判断收敛到一处，四处写口共调本函数**，而不是再抄第四份。
 *
 * ── 决策（纯函数·可单测）──────────────────────────────────────────────────────
 *   · 建档（`isCreate=true`）⇒ `force=false`：幂等（已有骨架则跳过·不拆已填血肉）
 *   · 改档（`isCreate=false`）⇒ `force = 生年真变了`（前后 JSON 逐字比对·与 PUT 原判据同法）
 *   · 显式 `force`（命盘专用端点：用户显式提交 birthTime ⇒ 恒重建）优先于上述两条
 *   · 无 `gameId` / 无 `birthTime` ⇒ **不动作**（合法终态·零珠·判例㉓「默认值就是契约」不编造）
 *
 * @param {Object} p - { character, gameId, prevBirthTime, isCreate?, force? }
 * @returns {{should: Boolean, force: Boolean, reason: String}}
 */
function planTemplateBeadSync({ character, gameId, prevBirthTime, isCreate = false, force } = {}) {
  const gid = gameId || character?.gameId;
  if (!character || !gid) return { should: false, force: false, reason: '缺 gameId（不动作）' };
  const birthTime = character?.mingPan?.birthTime;
  if (!birthTime) return { should: false, force: false, reason: '缺 birthTime（尚未排盘·合法终态）' };
  if (typeof force === 'boolean') return { should: true, force, reason: '显式指定 force' };
  if (isCreate) return { should: true, force: false, reason: '建档产珠（幂等·不拆血肉）' };
  const changed = JSON.stringify(prevBirthTime || null) !== JSON.stringify(birthTime);
  return { should: changed, force: changed, reason: changed ? '生年变更·重产' : '生年未变·不动作' };
}

/**
 * 依 `planTemplateBeadSync` 决策后执行模板层同步（唯一入口·四处写口共调）。
 * ★保持既有「异步不阻塞响应」语义：返回 Promise，调用方自行 `.catch` 记账（不 throw 同步异常）。
 * @param {Object} p - 同 {@link planTemplateBeadSync}
 * @returns {Promise<Object>} ensureTemplateBeads 结果，或 { skipped: true, reason }
 */
function syncTemplateBeadsAfterWrite({ character, gameId, prevBirthTime, isCreate = false, force } = {}) {
  let plan;
  try {
    plan = planTemplateBeadSync({ character, gameId, prevBirthTime, isCreate, force });
  } catch (err) {
    return Promise.reject(err);
  }
  if (!plan.should) return Promise.resolve({ created: 0, skipped: true, reason: plan.reason });
  return ensureTemplateBeads({
    character,
    gameId: gameId || character.gameId,
    force: plan.force,
    origin: isCreate ? '建档' : (plan.reason === '生年变更·重产' ? '生年变更' : '显式重建')
  });
}

/**
 * ★TD-QIANLONG-GAPS（2026-09-13·雷定音「先做基础的部分」）：潜龙珠**缺口盘点**（只读·纯函数·**判据唯一**）。
 *
 * ── 为什么要有它（研究结论·2026-09-13 实测）────────────────────────────────────
 *   模板层 **4931 颗**框架珠里 **4891 颗**仍是骨架，但按 `qianlong-flesh-fill` 的判例纪律
 *   「**只补有依据的层**·无事件依据的世级不编造·保持骨架张空」，真正可写的**只有有事件宿主的那几层**
 *   ——真机实测：全模板层**仅 10 层**有依据、事件珠**仅 12 颗** ⇒ 4,881 颗不是"欠账"，是**设计上该空着**。
 *   ⇒ 「该补哪些层」是这件事的**唯一判据**，而它此前**只活在 skill 正文的一段 JS 片段里**
 *     （每次补写都要人肉复刻前端换算函数）；工程内已有"同一张表手抄四份"的前科（deadbucket3-axis-unify）
 *     ⇒ 本函数把它**收敛为工程内唯一一处**（判例㉑「不许按来源打补丁」）。
 *
 * ── 复用什么（★不许另抄一张表）────────────────────────────────────────────────
 *   · 连续绝对年：`config/time-hierarchy.toTotalYears`（注释明写与前端 `QEAxis.toTotalYears` 同式同口径）
 *   · 宿主跨度：`config/time-hierarchy.hostSpanYears`（由 `HOST_LAYER_TYPES` 派生·非宿主层返 0 ⇒ 自动排除 `origin`）
 *   · 骨架判定：本文件既有 `isPristineFramework`（`PRISTINE_MARKERS` 唯一一处）
 *   ★**不用 `narrativeDensity` 当判据**：真机实测林婉 7 颗**已填血肉却仍标 `skeleton`**（写完未回改）
 *     ⇒ 该字段不可信；判据只能用「summary 含骨架语 ∨ flesh 空」。
 *
 * ── 判据（写进返回体·供 UI/agent/脚本共用）────────────────────────────────────
 *   每颗事件珠 → 取**能包住它的、跨度最小**的框架层为宿主；宿主 `pristine` ⇒ 进入 **`writableLayers`（可写面）**；
 *   找不到宿主的事件珠 → `orphanEvents`（**不吞**·判例㈡「不许静默」）；
 *   无依据层数 = 框架珠总数 − 有依据层数（**按纪律张空·不是欠账**）。
 *
 * @param {Object} p - { frameworkBeads, eventBeads }（lean·含 entryId/layerType/source/summary/flesh/spacetime）
 * @returns {Object} { counts, writableLayers, alreadyFilledLayers, orphanEvents, discipline }
 */
function computeQianlongGaps({ frameworkBeads, eventBeads } = {}) {
  const fw = (Array.isArray(frameworkBeads) ? frameworkBeads : [])
    .filter(b => b && hostSpanYears(b.layerType) > 0);          // 非宿主层（含 origin）自动排除
  const ev = (Array.isArray(eventBeads) ? eventBeads : []).filter(Boolean);

  const byHost = new Map();
  const orphanEvents = [];
  for (const e of ev) {
    // ★**先判"缺"再换算**：canonical `toTotalYears` 对**假值**静默 `return 0`（= 第1年1月1日）——
    //   若不先拦，一颗**没有时间**的事件珠会被静默当成"**第1年的依据**"（判例㉓「默认值就是契约」的镜像坑：
    //   默认值会替你把"不知道"说成"第一年"）⇒ 这里必须显式判缺，不许借道换算函数。
    if (!e.spacetime) {
      orphanEvents.push({ entryId: e.entryId, reason: '事件珠缺 spacetime（无从定位宿主层·勿按默认第1年落位）' });
      continue;
    }
    const t = toTotalYears(e.spacetime);
    if (!Number.isFinite(t)) {
      orphanEvents.push({ entryId: e.entryId, reason: '事件珠 spacetime 非法（算不出连续年）' });
      continue;
    }
    let host = null;
    let hostSpan = Infinity;
    for (const f of fw) {
      const s = toTotalYears(f.spacetime);
      if (!Number.isFinite(s)) continue;
      const span = hostSpanYears(f.layerType);
      if (t >= s && t < s + span && span < hostSpan) { host = f; hostSpan = span; }   // ★最细层胜
    }
    if (!host) {
      orphanEvents.push({ entryId: e.entryId, reason: '无宿主层（不在任何框架层区间内）' });
      continue;
    }
    const key = String(host.entryId);
    if (!byHost.has(key)) byHost.set(key, { bead: host, evidence: [] });
    byHost.get(key).evidence.push({ entryId: e.entryId, summary: e.summary || '', spacetime: e.spacetime || null });
  }

  const layers = [...byHost.values()].map(h => ({
    entryId: String(h.bead.entryId),
    layerType: h.bead.layerType,
    ageTag: h.bead.ageTag || '',
    // ★两个**不同**的问题，不许混用（本函数首版即在此处混过一次·特此分列）：
    //   ① `summarySkeleton`（= 既有 `isPristineFramework`）= summary 仍是骨架语 ⇒ **可安全重建**（planFrameworkRegen 用的就是它）
    //   ② `hasFlesh` = 顶层 flesh 非空 ⇒ **血肉已写**
    //   "还缺不缺" = ①∨②的**补**：summary 骨架语**或** flesh 空 ⇒ 需要补写（skill 的"有珠欠肉"）
    //   ★不可用 `narrativeDensity`：真机实测林婉 7 颗已填血肉却仍标 `skeleton`（写完未回改）⇒ 该字段不可信。
    summarySkeleton: isPristineFramework(h.bead),
    hasFlesh: !!(h.bead.flesh && String(h.bead.flesh).trim()),
    evidenceCount: h.evidence.length,
    evidence: h.evidence
  })).map(l => ({ ...l, needsFill: l.summarySkeleton || !l.hasFlesh }));
  const writableLayers = layers.filter(l => l.needsFill);
  const alreadyFilledLayers = layers.filter(l => !l.needsFill);
  return {
    counts: {
      frameworkTotal: fw.length,
      frameworkPristine: fw.filter(isPristineFramework).length,
      eventTotal: ev.length,
      evidenceLayers: layers.length,
      writableLayers: writableLayers.length,
      alreadyFilledLayers: alreadyFilledLayers.length,
      orphanEvents: orphanEvents.length,
      noEvidenceLayers: fw.length - layers.length               // ★按纪律张空·不是欠账
    },
    writableLayers,
    alreadyFilledLayers,
    orphanEvents,
    discipline: '只补有依据的层（evidenceCount>0）；无依据层按判例纪律保持骨架张空·不造具体事件；卦象由雷定'
  };
}

/**
 * 8. 势力侧框架珠确保（TD-FACTIONREL-TL1·雷 2026-09-17 定音：foundingTime「要——有了定位，才知道这个势力在游戏历法时空中的位置」）
 * 薄包装：势力 → 伪角色（foundingTime 充 birthTime·势力本命卦充先天快照源）→ 复用 ensureFrameworkBeads 全链
 * （owner-agnostic·判例㉑ 不按来源打补丁——归属只由入参 ownerType='faction' 决定）。
 * 豁免与终态：
 *   · 散修（isRogueCollective）→ 恒零珠（观众席无潜龙珠·会典74 第八条·观众不举旗）
 *   · 无 foundingTime → 零珠（合法终态·类比「未排盘零珠」）+ 探针 `潜龙-势力-无锚`（留痕不报警）
 * 探针：`潜龙-势力-产出`（势力名/珠数·设计稿 §五）。
 * @param {Object} p - { faction, gameId, saveId, gameTime, force?, origin? }
 */
async function ensureFactionFrameworkBeads({ faction, gameId, saveId, gameTime, force = false, origin = '势力潜龙珠' }) {
  if (!faction) return { created: 0, skipped: true, reason: '缺势力' };
  if (faction.isRogueCollective) return { created: 0, skipped: true, reason: '散修观众席无潜龙珠' };
  if (!faction.foundingTime || !gameTime) {
    try {
      const { probe } = require('../utils/probeLogger');
      probe('潜龙-势力-无锚', `势力=${faction.name || faction._id} 结果=无立宗时刻·零框架珠（合法终态·非错误）`);
    } catch (_) { /* 埋点静默 */ }
    return { created: 0, skipped: true, reason: '无立宗时刻' };
  }
  const pseudoChar = {
    _id: faction._id,
    name: faction.name,
    characterName: faction.name,
    mingPan: { birthTime: faction.foundingTime },
    // 势力本命卦（首领直取·会典42 §一）充先天快照源——框架珠 yaoProfile.birthSnapshot
    congenital: faction.hexagram ? { hexagram: { name: faction.hexagram } } : undefined
  };
  const r = await ensureFrameworkBeads({ character: pseudoChar, gameId, saveId, gameTime, force, ownerType: 'faction', origin });
  if (!r.skipped || r.created) {
    try {
      const { probe } = require('../utils/probeLogger');
      probe('潜龙-势力-产出', `势力=${faction.name} saveId=${saveId} force=${force} 珠数=${r.created || 0}${r.reason ? ' 因=' + r.reason : ''}`);
    } catch (_) { /* 埋点静默 */ }
  }
  return r;
}

/**
 * 8b. 势力框架珠·逐档确保（TD-FACTIONREL-TL1·照 ensureFrameworkBeadsForAllSaves 先形）
 * 存档隔离铁律随行：势力是 gameId 级实体，珠是 saveId 级存储——每档各产一套。
 */
async function ensureFactionFrameworkBeadsForAllSaves({ faction, gameId, force = false, origin = '' }) {
  const models = require('../models');
  const gid = gameId || faction?.gameId;
  if (!gid || !faction) return { saves: 0, results: [] };
  if (faction.isRogueCollective) return { saves: 0, results: [], reason: '散修观众席无潜龙珠' };
  const saves = await models.UserSave.find({ gameId: gid, isDeleted: { $ne: true } })
    .select('_id data.worldState.gameTime').lean();
  const results = [];
  for (const s of saves) {
    const saveId = String(s._id);
    try {
      const gameTime = s?.data?.worldState?.gameTime || null;
      results.push({ saveId, ...(await ensureFactionFrameworkBeads({ faction, gameId: gid, saveId, gameTime, force, origin })) });
    } catch (e) {
      Logger.error(`[QianlongService] ensureFactionFrameworkBeads 档=${saveId} 失败（非阻塞）: ${e.message}`);
      results.push({ saveId, error: e.message });
    }
  }
  return { saves: saves.length, results };
}

/**
 * 8c. 势力写入后框架珠同步·决策（TD-FACTIONREL-TL1·照 planTemplateBeadSync 先形·纯函数零 DB 可单测）
 * 判例㉑「不许按来源打补丁」：判断收敛于此一处，写口（POST/PUT）共调 syncFactionBeadsAfterWrite。
 *   · 建档（isCreate=true）⇒ force=false（幂等·已有骨架则跳过）
 *   · 改档 ⇒ force = foundingTime 真变了（前后 JSON 逐字比对）
 *   · 显式 force 优先；无 gameId / 无 foundingTime / 散修 ⇒ 不动作（合法终态·不编造）
 */
function planFactionBeadSync({ faction, gameId, prevFoundingTime, isCreate = false, force } = {}) {
  const gid = gameId || faction?.gameId;
  if (!faction || !gid) return { should: false, force: false, reason: '缺 gameId（不动作）' };
  if (faction.isRogueCollective) return { should: false, force: false, reason: '散修观众席无潜龙珠' };
  if (!faction.foundingTime) return { should: false, force: false, reason: '缺 foundingTime（无立宗锚·合法终态）' };
  if (typeof force === 'boolean') return { should: true, force, reason: '显式指定 force' };
  if (isCreate) return { should: true, force: false, reason: '建档产珠（幂等·不拆血肉）' };
  const changed = JSON.stringify(prevFoundingTime || null) !== JSON.stringify(faction.foundingTime);
  return { should: changed, force: changed, reason: changed ? '立宗时刻变更·重产' : '立宗时刻未变·不动作' };
}

/**
 * 依 planFactionBeadSync 决策执行（唯一入口·写口共调）。
 * ★异步不阻塞响应：返回 Promise，调用方自行 .catch 记账（不 throw 同步异常）。
 */
function syncFactionBeadsAfterWrite({ faction, gameId, prevFoundingTime, isCreate = false, force } = {}) {
  let plan;
  try {
    plan = planFactionBeadSync({ faction, gameId, prevFoundingTime, isCreate, force });
  } catch (err) {
    return Promise.reject(err);
  }
  if (!plan.should) return Promise.resolve({ created: 0, skipped: true, reason: plan.reason });
  return ensureFactionFrameworkBeadsForAllSaves({
    faction,
    gameId: gameId || faction.gameId,
    force: plan.force,
    origin: isCreate ? '建档' : (plan.reason === '立宗时刻变更·重产' ? '立宗变更' : '显式重建')
  });
}

/**
 * ★TL-6（W3·雷 2026-09-19 T1 定音）：势力**模板层**框架珠确保——「势力过去=从立宗到故事开场」。
 * 镜像先形：守卫语义照 `ensureFactionFrameworkBeads` 散修/无锚豁免（原 :1325）·机制链照 `ensureTemplateBeads`
 * （原 :813-846·E5 修订：gameTime 缺省=世界历法起点 calendar.startTime——T1「照 E5 修订同构」）。
 * ★实现=薄包装：伪角色（foundingTime 充 birthTime·照 `pseudoChar` 先形（原 :1335-1342））后**委托 ensureTemplateBeads**
 *   （ownerType='faction'）——不复制第二份 ensure 机制（判例㉑：单一机制链·幂等/plan 保肉/删除面全部同源）。
 * S51-模板写针：由 ensureTemplateBeads 内 faction 支落（势力=… ownerType=faction 珠数=… 档=__template__）。
 * @param {Object} p - { faction, gameId, gameTime?, force?, origin? }
 */
async function ensureFactionTemplateBeads({ faction, gameId, gameTime, force = false, origin = '模板层' }) {
  if (!faction) return { created: 0, skipped: true, reason: '缺势力' };
  if (faction.isRogueCollective) return { created: 0, skipped: true, reason: '散修观众席无潜龙珠' };
  if (!faction.foundingTime) {
    try {
      const { probe } = require('../utils/probeLogger');
      probe('潜龙-势力-无锚', `势力=${faction.name || faction._id} 结果=无立宗时刻·零模板珠（合法终态·非错误）`);
    } catch (_) { /* 埋点静默 */ }
    return { created: 0, skipped: true, reason: '无立宗时刻' };
  }
  const pseudoChar = {
    _id: faction._id,
    name: faction.name,
    characterName: faction.name,
    mingPan: { birthTime: faction.foundingTime },
    // 势力本命卦（首领直取·会典42 §一）充先天快照源——与 ensureFactionFrameworkBeads 同式
    congenital: faction.hexagram ? { hexagram: { name: faction.hexagram } } : undefined
  };
  return ensureTemplateBeads({ character: pseudoChar, gameId, gameTime, force, ownerType: 'faction', origin });
}

// ── 天下大势潜龙珠（TD-FACTIONREL-TL2·雷 2026-09-18 定音：「按照召回限额来·衰减同构」）──
// 世界现年百万级——皇极全展开=数万颗/档且超 BEADGUARD 百万年护栏（护栏拦角色量纲错乱，世界高龄是真实年龄）
// ⇒ 不走 generateFrameworkBeads，另立凝缩生成器：远者疏·近者密（元会也衰减）。
// 凝缩限额口径 = recallByTimeWindow.js `eraBeadMax`/`cycleBeadMax`/`epochBeadMax`/`originBeadMax`（原 :39-42）既存召回限额（元1/会2/运近12/世近24/年近4）。
// ★B 案高层补全（雷 2026-09-19 定音「高层补全+折叠」·TL-4 收口后补修）：元/会改**全造**——
//   世界现年百万级 ⇒ 元≈10·会≈110（随世界年龄缓增·每会 1.08 万年 +1）——远期高层无盲区；
//   运/世/年维持召回限额凝缩（近12/近24/近4·近密远疏的消费语义不动）。
//   全造落点：循环式 `Math.max(1, cur.X - cap + 1)` 在 cap=Infinity 时自然从 1 起 ⇒ 循环零改动。
//   消费侧无虞：recall 按层窗口限额采样（多珠只是候选池·取的仍是近窗）；BEADGUARD 量级 160±无感。
const WORLD_FRAMEWORK_CAPS = { origin: Infinity, epoch: Infinity, cycle: 12, era: 24, year: 4 };
const WORLD_OWNER_ID = 'world';   // TIER3QIANLONG §〇：天下大势潜龙珠 ownerType='world' ownerId='world'
// ★D-8 义①（2026-09-30 已批）：原为**手抄的 5 键投影**（`{origin:'元',…}` / `{origin:8,…}`）；
//   现由两条根**派生**（判例㉑ 单入口）——值 5/5 逐键同值（含 `typeof` = number）：
//   · `TIME_HIERARCHY.LAYER_ORDER`（层序根）＋ `TIME_HIERARCHY.LAYER_NAMES`（英文名→中文根）
//   · `LAYER_NUM_BY_TYPE`（号 ↔ 名的权威派生表·反向）
//   权威声明 = docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1。
const WORLD_LAYER_TYPES = TIME_HIERARCHY.LAYER_ORDER.slice(0, 5);   // ['origin','epoch','cycle','era','year']
const WORLD_LAYER_CN = WORLD_LAYER_TYPES.reduce((acc, lt) => { acc[lt] = TIME_HIERARCHY.LAYER_NAMES[lt]; return acc; }, {});
const WORLD_LAYER_NUM = WORLD_LAYER_TYPES.reduce((acc, lt) => { acc[lt] = LAYER_NUM_BY_TYPE[lt]; return acc; }, {});   // 层号=逆序（time-hierarchy LAYER_ORDER）

/**
 * 世界框架珠生成（凝缩·零 AI·模板文案）——世界过去态骨架
 * 世界原点 = 大荒历元年元辰（八维全 1·hour 0）——世界无"出生"，完成数=绝对序数
 * @param {Object} p - { gameTime, gameId, saveId, origin? }
 * @returns {Array} beadData 数组（可直接传 chronicleService.record）
 */
function generateWorldFrameworkBeads({
  gameTime, gameId, saveId, origin = '',
  // ★TD-20261108-YINGWU-Y3（件②·令 §2.3）：**只加可选入参**——默认值即世界侧契约（判例㉓）
  //   ⇒ 不传参数时本函数产出与改前**逐字相同**（反事实锚 A9-5：`sha256(JSON.stringify(全量珠))`
  //     改前/改后同值 `90f5f8bc…`）。
  //   `ownerType/ownerId`：归属（object 支传 'object'/objectId）；
  //   `anchorBirthTime`：**基点**（世界=原点·base=0；应物=object.birthTime 的皇极八层实算）；
  //   `subject`：文案主语（世界='天下'/'天下大势'·应物=物名，避免「荒古圣体的珠说天下」的受众错位）。
  ownerType = 'world', ownerId = WORLD_OWNER_ID, anchorBirthTime = null, subject = null,
  // ★Y-3 追加（令 §2.4 的**同一目的**在世界档上的落点）：实体锚。世界档无实体锚（阴性对照先例
  //   `framework-anchor-fill.test.js` ③）⇒ 默认 null；仅应物支传 `{objectId, objectName}`
  //   （否则 168 颗世界级应物珠在观测台按应物过滤时**结构性查不到**=§2.4 要治的那个病）。
  objectAnchor = null
}) {
  if (!gameTime) return [];
  const ot = ownerResolver.normalizeOwnerType(ownerType);
  const isWorldOwner = ot === ownerResolver.OWNER_TYPE_WORLD;
  // ★基点（令 §2.3「仅当传入 anchorBirthTime 时以它为基点算层位」）：
  //   世界 base=0（原点=大荒历元年元辰·完成数=绝对序数，改前语义逐字不变）；
  //   应物 base=toTotalYears(object.birthTime)（物之"出生"作为第 1 元的起点）。
  //   ★`0 + x` 与 `x` 在 IEEE754 下同值（含 x=0 的 +0）⇒ base=0 时算式与改前**逐位相同**。
  const base = anchorBirthTime ? toTotalYears(anchorBirthTime) : 0;
  const total = toTotalYears(gameTime) - base;   // 世界年龄/应物年龄（原点≈0）
  if (!(total > 0)) return [];
  const subjectLong = isWorldOwner ? '天下大势' : (subject || '天下');
  const subjectShort = isWorldOwner ? '天下' : (subject || '天下');
  const beads = [];
  const mk = (layerType, idx, spanYears, isCurrent) => ({
    gameId, saveId,
    layerType, layer: WORLD_LAYER_NUM[layerType],
    spacetime: { ...fromTotalYears(base + (idx - 1) * spanYears), month: 1, day: 1, hour: -1, hourName: '映' },
    ownerType: ot, ownerId: String(ownerId),
    narrativeDensity: 'skeleton',
    // ★条件展开（不是 `objectAnchor: null`）：默认 null 时**键完全不出现** ⇒ 世界档产出逐字不变（A9-5 哈希锚）
    ...(objectAnchor ? { objectAnchor } : {}),
    summary: isCurrent
      ? `第${idx}${WORLD_LAYER_CN[layerType]}（进行中）：${subjectLong}当前所处之${WORLD_LAYER_CN[layerType]}（${spanYears}年跨度·正在书写）`
      : `第${idx}${WORLD_LAYER_CN[layerType]}框架：${subjectShort}的第${idx}${WORLD_LAYER_CN[layerType]}（${spanYears}年跨度·此段待叙事填充）`,
    ageTag: isCurrent ? `第${idx}${WORLD_LAYER_CN[layerType]}·进行中` : `第${idx}${WORLD_LAYER_CN[layerType]}`,
    eventType: 'consolidated',
    qianlong: true,
    source: 'qianlong_framework'
  });
  // ══════════════════════════════════════════════════════════════════════════════════════════
  // ★★A-1 标注（TD-20260929-CALGUARD · 负责人 2026-09-29 定音「A-1 做好标注」）：
  //   **只加注释——算式一字不动、变量名也不改。**
  //
  //   **`cur` 是「全局序数」（ordinal），不是坐标。**
  //     · `ageTag`（上方 `:1631`）用它印「第 N 元/会/运/世/年」这种**大序数**；
  //     · **坐标那一半在 `:1625` 已由 `fromTotalYears` 产出**（`spacetime: {...fromTotalYears(...)}`）
  //       —— 同一个 `mk()` 里，两样东西**各归其位**：`spacetime` 走坐标、`ageTag` 走序数。
  //     · ★「同名异物」就在这里：`origin/epoch/cycle/era/year` 这套键名**同时**被当作坐标键名用，
  //       而 `cur` 装的是序数 ⇒ **键名撞车是全案唯一"名实不符"之处**，
  //       但这**不等于**本意是坐标（真库同一颗珠上 `ageTag` 的年 = 1270000、`spacetime.year` = 10，
  //       两个数不同**且都对**）。
  //
  //   ★★⚠ 施工禁区：**禁止**把它改成 `fromTotalYears(total).year`（或任何坐标式子）。改了的后果：
  //     ① `ageTag` 会从「第1270000年」**掉到「第10年」**（世界年标签塌成父层内坐标）；
  //     ② ★**`isCurrent` 不会"全灭"——结构上不可能全灭**（原写「全灭」是错的，已按 P3 复算更正）：
  //        下面五条循环的**上界都是 `cur.<层>` 本身**，而判据是 `i === cur.<层>`
  //        ⇒ 只要 `cur.<层> ≥ 1`，**每层恒有且仅有 1 颗**「进行中」⇒ **总恒 5 颗，与 `cur` 取什么值无关**
  //        （真档：改前 5 颗、改后 5 颗，同值）。
  //        ★**只改 `year:` 这一行**的实测后果：**颗数 168 不变 · era 层 24 不变 · 「进行中」5 不变**
  //        （只把年层 `ageTag` 文案由 `第1269997..1270000年` 改成 `第7..10年`）。
  //        ★「24 世 → 10 世」「168 → 46」是**整份 `cur` 换坐标**（`10/10/18/10/10`）的后果，
  //        **不是这一行的后果** —— 两件事不许混在一句里说（P3 反核 §五-(c) 复算纠正）。
  //     ③ ★**force 路径会把 7 档 × 168 = 1176 颗世界框架珠整体重写**（`planFrameworkRegen` 按新
  //        `ageTag` 拆建；非 force 路径因颗数不变会跳过，但**不构成安全保证**）。
  //
  //   ── 四条原文依据（逐字引）──────────────────────────────────────────────────────────────
  //     ① `docs/运志/TD-FACTIONREL-TL2_天下大势潜龙珠产出层_施工令.md:30`：
  //        「- ageTag：第N元/第N会/第N运/第N世/第N年（**绝对序数**·世界无"出生"故完成数=绝对数）·进行中标记同角色侧」
  //     ② ★**同令 `:21` 逐字预写出这三个大序数**：
  //        「世界现年 127 万岁——皇极全展开 = **9 元 + 117 会 + 3527 运 + 42333 世** ≈ 4.6 万颗/档……」
  //        —— ★按**真档 `gameTime`** 复算：`total = toTotalYears(gameTime) = 1269999`（浮点尾差，
  //        非 1270000）⇒ 下面这份 `cur` 恰得 **`10/118/3528/42334/1270000`**
  //        = `(9+1)/(117+1)/(3527+1)/(42333+1)/(1269999+1)` ⇒ **与施工令的四个大序数逐一 +1 对齐**，
  //        而 `year` 位 `1270000` **正是库内 `ageTag`「第1270000年·进行中」的年**（WATCH 探针逐字）。
  //        ⇒ 序数与施工令/真库双向对齐 ⇒ **它确实是"第几个"（序数），不是"层内第几"（坐标）**。
  //        （★口径注：若误把 `total=1270000` 当入参，`year` 会得 1270001——那是 `toTotalYears` 的
  //          尾差 + `Math.floor(total)+1` 口径所致，见下方"另注"；真档入参是 1269999。）
  //     ③ `docs/会典/74-潜龙之态与关系轴架构章.md:83`（章法第五条·完成数口径）：
  //        「时间深度的一切存储与计算用**完成数**（completed count，与 toTotalYears 天然一致）；
  //          「第 X 运第 X 世第 X 年」**序数词只允许出现在展示渲染层**。」
  //        ⇒ `cur` 正是"展示渲染层"的那半（`ageTag` 是展示串），故它是序数词载体，**合法**。
  //     ④ `d9268883` diff（乙的出生笔·2026-09-18）——**同一个 `mk()` 里两条路各走各的**：
  //        `+  spacetime: { ...fromTotalYears((idx - 1) * spanYears), month: 1, day: 1, hour: -1, hourName: '映' },`
  //        `+  ageTag: isCurrent ? \`第${idx}${WORLD_LAYER_CN[layerType]}·进行中\` : ...`（走 `idx`）
  //        `+  const cur = { origin: Math.floor(total / TIME_HIERARCHY.YEARS_PER_ORIGIN) + 1, ... }`
  //        ⇒ **`spacetime` 走 `fromTotalYears`、`ageTag` 走 `idx`（`cur`）** —— 分工是笔里写定的。
  //
  //   ── 另注 ──────────────────────────────────────────────────────────────────────────────
  //     · `cur` 同时承重**三件事**：① 循环上界（下方五条循环）② `isCurrent` 判定 ③ `ageTag` 文案
  //       ⇒ 任何"顺手统一"都会同时打坏三处，这就是它被列为**施工禁区**的原因。
  //       ★但三件的**承重强度不同**：`isCurrent` 那件**恒 5 颗、改前改后同值**（见上"施工禁区"②），
  //         真正的承重面是 ①（档位/颗数）与 ③（`ageTag` 的"年"位＝珠身份）。
  //     · `year: Math.floor(total) + 1` 的取整口径值得留意：`toTotalYears` 在 `year=1270000` 档
  //       实测返回 `1269999`（浮点尾差）⇒ `floor(1269999)+1 = 1270000` **恰好**对上库内 `ageTag`。
  //       若 `total` 的来源或尾差偏向另一侧，这一行会**差 1 年**——但那属另案（INV §七-11 未追到根），
  //       本批**不动**（只登记口径）。
  // ══════════════════════════════════════════════════════════════════════════════════════════
  const cur = {
    origin: Math.floor(total / TIME_HIERARCHY.YEARS_PER_ORIGIN) + 1,
    epoch: Math.floor(total / TIME_HIERARCHY.YEARS_PER_EPOCH) + 1,
    cycle: Math.floor(total / TIME_HIERARCHY.YEARS_PER_CYCLE) + 1,
    era: Math.floor(total / TIME_HIERARCHY.YEARS_PER_ERA) + 1,
    year: Math.floor(total) + 1
  };
  const span = { origin: TIME_HIERARCHY.YEARS_PER_ORIGIN, epoch: TIME_HIERARCHY.YEARS_PER_EPOCH, cycle: TIME_HIERARCHY.YEARS_PER_CYCLE, era: TIME_HIERARCHY.YEARS_PER_ERA, year: 1 };
  // 元：当前元（进行中）·会：当前会+上一会·运：近12·世：近24·年：近4
  for (let i = Math.max(1, cur.origin - WORLD_FRAMEWORK_CAPS.origin + 1); i <= cur.origin; i++) beads.push(mk('origin', i, span.origin, i === cur.origin));
  for (let i = Math.max(1, cur.epoch - WORLD_FRAMEWORK_CAPS.epoch + 1); i <= cur.epoch; i++) beads.push(mk('epoch', i, span.epoch, i === cur.epoch));
  for (let i = Math.max(1, cur.cycle - WORLD_FRAMEWORK_CAPS.cycle + 1); i <= cur.cycle; i++) beads.push(mk('cycle', i, span.cycle, i === cur.cycle));
  for (let i = Math.max(1, cur.era - WORLD_FRAMEWORK_CAPS.era + 1); i <= cur.era; i++) beads.push(mk('era', i, span.era, i === cur.era));
  for (let i = Math.max(1, cur.year - WORLD_FRAMEWORK_CAPS.year + 1); i <= cur.year; i++) beads.push(mk('year', i, span.year, i === cur.year));
  return beads;
}

/**
 * 世界框架珠·幂等确保（照 ensureFrameworkBeads 先形：已有即跳过·force 走 planFrameworkRegen 保血肉）
 */
async function ensureWorldFrameworkBeads({
  gameId, saveId, gameTime, force = false, origin = '世界潜龙珠',
  // ★TD-20261108-YINGWU-Y3（件②·令 §2.3）：可选入参（默认值 = 世界侧既有行为·逐字不变）
  ownerType = 'world', ownerId = WORLD_OWNER_ID, anchorBirthTime = null, subject = null, objectAnchor = null
}) {
  const models = require('../models');
  const ot = ownerResolver.normalizeOwnerType(ownerType);
  const oid = String(ownerId);
  if (!gameId || !saveId) {
    // ★令 §2.3「另在跳过分支也打一根」（修先例「提前 return 无针」的打折）：缺参跳过**也留痕**
    try {
      const { probe } = require('../utils/probeLogger');
      probe('潜龙-大势-产出', `saveId=${saveId || '-'} ownerType=${ot} 结果=跳过（缺参） 珠数=0 层=-`);
    } catch (_) { /* 埋点静默 */ }
    return { created: 0, skipped: true, reason: '缺参' };
  }
  const baseQuery = { gameId, saveId, ownerType: ot, ownerId: oid, qianlong: true };
  const existing = await models.ChronicleV2.find({ ...baseQuery, source: 'qianlong_framework' })
    .select('_id entryId layerType ageTag summary source eventType').lean();
  const generated = generateWorldFrameworkBeads({ gameTime, gameId, saveId, origin, ownerType: ot, ownerId: oid, anchorBirthTime, subject, objectAnchor });
  // ★B 案补全（雷 2026-09-19 定音「高层补全+折叠」）：非 force 不再一概跳过——
  //   存量 ≥ 生成（覆盖已足）⇒ 幂等跳过；存量 < 生成（旧口径 43 凝缩缺元/会高层）⇒ 走 plan 补差。
  //   ★缺 gameTime 安全语义原样保命：generated=[] ⇒ 0 ≥ 存量恒跳过（绝不拆骨架零产出·增-② 同族闸）。
  //   world 骨架全 pristine（无 flesh·narrativeDensity=skeleton）⇒ plan 全拆全建=诚实重建；
  //   编辑器事件珠 source='qianlong_api' ≠ 'qianlong_framework' ⇒ 不在拆列（force 拆骨架不伤事件珠）。
  const needsBackfill = existing.length > 0 && existing.length < generated.length;
  if (existing.length && !force && !needsBackfill) {
    // ★令 §2.3：幂等跳过分支**也打一根**（恒打含 0·"跳过"与"没跑"在日志面必须分得开·判例㉒）
    try {
      const { probe } = require('../utils/probeLogger');
      probe('潜龙-大势-产出', `saveId=${saveId} ownerType=${ot} 结果=跳过（已有骨架） 珠数=0 层=- 已有=${existing.length}`);
    } catch (_) { /* 埋点静默 */ }
    return { created: 0, skipped: true, existing: existing.length };
  }

  let toCreate = generated, toDeleteIds = [], preservedCount = 0;
  if (existing.length && (force || needsBackfill)) {
    const plan = planFrameworkRegen(existing, generated);
    toDeleteIds = plan.toDeleteIds; toCreate = plan.toCreate; preservedCount = plan.preservedCount;
    if (toDeleteIds.length) await models.ChronicleV2.deleteMany({ _id: { $in: toDeleteIds } });
  }
  const ChronicleService = require('./chronicleService');
  let created = 0;
  for (const data of toCreate) { await ChronicleService.record(data); created++; }
  try {
    const { probe } = require('../utils/probeLogger');
    const byLayer = {};
    for (const b of generated) byLayer[b.layerType] = (byLayer[b.layerType] || 0) + 1;
    probe('潜龙-大势-产出', `saveId=${saveId} ownerType=${ot} force=${force} 珠数=${created} 层=${Object.entries(byLayer).map(([k, v]) => `${k}:${v}`).join('/')}`);
  } catch (_) { /* 埋点静默 */ }
  return { created, skipped: false, deleted: toDeleteIds.length, preserved: preservedCount };
}

/**
 * ★TL-6（W3·雷 2026-09-19 T1/T5 定音）：天下大势**模板层**框架珠确保——「天下过去=从原点到开场」。
 * 锚=世界原点（恒有·`generateWorldFrameworkBeads`（原 :1432））·gameTime 缺省=**世界历法起点 calendar.startTime**（E5 修订同构）——
 * 模板珠=**开场种子**（startTime 时点·规模由历法配置决定——生产 startTime=1270000 岁（127 万年史前史）⇒ **168 颗**（origin:10/epoch:118/cycle:12/era:24/year:4·真活实测 2026-09-20）；测试 fixture startTime=3421 ⇒ 40 颗——勿混口径），档内自演化不动。
 * ★实现=薄包装委托 `ensureWorldFrameworkBeads`（原 :1475·saveId 已参数化）——**B 案 needsBackfill 补差语义
 *   （`needsBackfill` 补差段（原 :1487-1495））随委托免费继承**（判例㉑：不复制第二份补差机制）；哨兵档即「模板态对应物」。
 * S51-模板写针：ensureWorldFrameworkBeads 内在针是「潜龙-大势-产出」（saveId=__template__ 可辨）——
 *   为 S51 族对账一致（令 §四「S51 族 faction/world 支全扩·带量」），本包装在 created>0 时补落一根。
 * @param {Object} p - { gameId, gameTime?, force?, origin? }
 */
async function ensureWorldTemplateBeads({ gameId, gameTime, force = false, origin = '模板层' }) {
  if (!gameId) return { created: 0, skipped: true, reason: '缺参' };
  // E5 修订同构：gameTime 未传→世界历法起点（calendar.startTime）；无历法配置→跳过（合法终态·勿 400）
  if (!gameTime) {
    const TimeEngine = require('./timeEngine');
    const calendar = await TimeEngine.getCalendar(gameId);
    gameTime = calendar?.startTime || null;
    if (!gameTime) return { created: 0, skipped: true, reason: '无历法起点（calendar.startTime 缺失）' };
  }
  const r = await ensureWorldFrameworkBeads({ gameId, saveId: TEMPLATE_SAVE_ID, gameTime, force, origin });
  if (r && !r.skipped && (r.created || r.deleted)) {
    try {
      const { probe } = require('../utils/probeLogger');
      probe('S51-模板写', `天下=天下 ownerType=world 珠数=${r.created || 0} 拆骨架=${r.deleted || 0} 保血肉=${r.preserved || 0} 档=__template__`);
    } catch (_) { /* 埋点静默 */ }
  }
  return r;
}

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ★★TD-20261108-YINGWU-Y3（件②/③）——**应物潜龙珠**（第五 ownerType·来历珠·深度分档）
//
//   令：docs/运志/TD-20261108-YINGWU-Y3_应物潜龙珠生成器_施工令.md（dingyined 2026-11-08）
//   象：物有来历——**深度分档**决定长多密（世界级深史 / 角色级当代史 / 随剑不产）。
//   架构（照 faction 先形·判例㉑ 单入口不复制第二套机制）：
//     ① `objectDepthTier`（纯函数·唯一判据）→ 档位；
//     ② `ensureObjectFrameworkBeads`（薄包装）→ 按档**委托**既有生成器
//        （world ⇒ `ensureWorldFrameworkBeads`（参数化）/ character ⇒ 伪角色 + `ensureFrameworkBeads`）；
//     ③ `ensureObjectTemplateBeads`（模板层·`__template__`）→ 逐物确保（照势力 :1511 逐档形态）；
//     ④ 开档物化在 `materializeTemplateForSave` 候选⑥（见该函数）。
// ══════════════════════════════════════════════════════════════════════════════════════════════

/**
 * ★应物**深度分档**推导（唯一入口·纯函数零 IO·判例㉑）。
 *
 * 三档（令 §〇.2 / §2.1 / §四）：
 *   · `followBearer` —— **随剑**：无形之物由另一件物承载（剑种「霜天剑意」封于寒雪剑）⇒ **不产骨架珠**
 *     （它的"过去"随承载物走·自己在档内只可能是事件珠）；
 *   · `world`        —— **世界级深史**：无形且无承载者（荒古圣体「无初之象·每纪重现」）⇒ 走世界凝缩
 *     （元/会/运/世/年全谱·锚=物自身的皇极坐标）；
 *   · `character`    —— **角色级**：有形之物（寒雪剑）⇒ 当代史（与角色同构的框架珠族）。
 *
 * ★**与令 §2.1 代码块的偏差（P2 自首·必须留痕）**：
 *   令 §2.1 的代码顺序是「先判 `bearerHistory 含 object` ⇒ followBearer；再判 intangible ⇒ world；
 *   否则 character」。但 Y-2 建档时寒雪剑的 `bearerHistory` **就**含 `{bearerType:'object',
 *   bearerId:'obj_shuangtian_jianyi'}`（Y-2 令 §3.1 / A8-3「双向互指」·模板与真库同形·实读确认）——
 *   ⇒ 按 §2.1 的字面顺序，**寒雪剑也会被判 followBearer（0 颗）**，与令 §四「寒雪剑=character」、
 *   §九 验收、令 §6.2 A9-3（要求"寒雪剑角色级产珠 >0 且 objectAnchor 在"）、设计稿 §3.3
 *   「寒雪剑走角色级」**全部互斥**。
 *   ⇒ 本实现按令**整体一致读法**落：**先判有形/无形，再判承载者**——只把两条判断**调换顺序**，
 *     档位仍是三档、判据仍只用这两个字段（未加新字段、未改 Schema、未改数据）。三件实测：
 *     荒古圣体 world 168 / 寒雪剑 character 57 / 霜天剑意 followBearer 0+针（与令 §四 表逐行相符）。
 *   ★若雷日后要显式字段（`depthTier`），替换此函数即可（判据集中于此一处）。
 *
 * @param {Object} object - Object 文档（lean 或 mongoose 均可）
 * @returns {'followBearer'|'world'|'character'}
 */
function objectDepthTier(object) {
  // ★Y-3 P0 裁（2026-11-08）：判据按令 §2.1 字面顺序；此前的"互斥"是 **Y-2 建档数据方向有误**——
  //   寒雪剑的 bearerHistory 曾把「剑种封入此剑」记成 bearer=剑种（方向反了：bearer 语义=谁承载我），
  //   修数据（剑侧 bearerHistory=[]）后本判据不再误伤：剑种(bearer=剑)⇒followBearer·寒雪剑([])⇒character。
  const bh = Array.isArray(object?.bearerHistory) ? object.bearerHistory : [];
  if (bh.some(b => b && b.bearerType === 'object')) return 'followBearer';   // 剑种→随剑（bearer=寒雪剑）
  const formType = object?.congenital?.formType;
  if (formType === 'intangible') return 'world';                             // 荒古圣体→世界级深史
  return 'character';                                                        // 寒雪剑→角色级
}

/** 探针安全出口（埋点失败永不阻塞主链——本文件同族写法：try/catch 包埋点本身） */
function _safeProbe(point, message) {
  try {
    const { probe } = require('../utils/probeLogger');
    probe(point, message);
  } catch (_) { /* 埋点静默（只包埋点本身） */ }
}

/**
 * ★应物框架珠**薄包装**（照 `ensureFactionFrameworkBeads` 先形）：按档分派到既有生成器。
 *
 *   · followBearer ⇒ 0 颗 + `潜龙-应物-随剑` 针（恒打） + `潜龙-应物-产出`（结果=跳过 珠数=0）
 *   · 无锚（`!object.birthTime`）⇒ 0 颗 + `潜龙-应物-无锚` 针 + 产出针（合法终态·非错误）
 *   · world        ⇒ `ensureWorldFrameworkBeads({ownerType:'object', ownerId=objectId, anchorBirthTime})`
 *                    （参数化世界凝缩——元/会/运/世/年全谱）
 *   · character    ⇒ **伪角色**（`_id=String(object.objectId)`·`mingPan.birthTime=object.birthTime`）
 *                    + `ensureFrameworkBeads({ownerType:'object'})`（★R1 案 1：包装层造 id，生成器三处不动）
 *
 * ★探针族（令 §6.3·恒打含 0·含跳过分支）：
 *   `潜龙-应物-产出`（层分账·跳过也打）/ `潜龙-应物-无锚` / `潜龙-应物-随剑`。
 * @param {Object} p - { object, gameId, saveId, gameTime, force?, origin? }
 * @returns {Promise<{created:Number, skipped:Boolean, tier:String, reason?:String}>}
 */
async function ensureObjectFrameworkBeads({ object, gameId, saveId, gameTime, force = false, origin = '应物潜龙珠' }) {
  if (!object) return { created: 0, skipped: true, reason: '缺应物' };
  const objectId = String(object.objectId || object._id || '');
  const name = object.name || object.characterName || objectId || '(无名)';
  if (!objectId || !gameId || !saveId) {
    _safeProbe('潜龙-应物-产出', `应物=${name} objectId=${objectId || '-'} saveId=${saveId || '-'} 结果=跳过（缺参） 珠数=0 档位=-`);
    return { created: 0, skipped: true, reason: '缺参' };
  }
  const tier = objectDepthTier(object);
  // ── 档⓪：载体（carrier·甲案·雷 2026-11-13）——带 kind 指针 ⇒ **不产 L5+ 骨架珠** ──
  //   判据：object.kind 非空（类型层在 kind 档·载体只写 L1–L4 事件珠）；
  //   ★不放进 objectDepthTier（纯函数保持形态判据）——豁免在生成入口判（甲案语义属生产侧）。
  if (object.kind) {
    _safeProbe('潜龙-应物-载体', `应物=${name} objectId=${objectId} 类=${object.kind} 结果=跳过（载体不产骨架·L5+ 归 kind 档）`);
    _safeProbe('潜龙-应物-产出', `应物=${name} objectId=${objectId} saveId=${saveId} 档位=carrier 结果=跳过 珠数=0 层=-`);
    return { created: 0, skipped: true, reason: 'carrier', tier: 'carrier' };
  }
  // ── 档①：随剑（followBearer）——不产骨架珠（合法终态·非错误）──────────────────────────
  if (tier === 'followBearer') {
    const bearer = (Array.isArray(object.bearerHistory) ? object.bearerHistory : [])
      .filter(b => b && b.bearerType === 'object')
      .map(b => String(b.bearerId || '')).filter(Boolean).join(',') || '-';
    _safeProbe('潜龙-应物-随剑', `应物=${name} objectId=${objectId} 承载者=${bearer} 珠数=0 因=随剑（followBearer·来历随承载物走）`);
    _safeProbe('潜龙-应物-产出', `应物=${name} objectId=${objectId} saveId=${saveId} 档位=followBearer 结果=跳过 珠数=0 层=-`);
    return { created: 0, skipped: true, reason: 'followBearer', tier };
  }
  // ── 档②：无锚（无 birthTime）——零珠是**正确行为**（同「未排盘零珠」法理·判例㉒）────────
  if (!object.birthTime) {
    _safeProbe('潜龙-应物-无锚', `应物=${name} objectId=${objectId} 结果=无铸成之锚（birthTime 缺失）·零框架珠（合法终态·非错误）`);
    _safeProbe('潜龙-应物-产出', `应物=${name} objectId=${objectId} saveId=${saveId} 档位=${tier} 结果=跳过 珠数=0 层=-`);
    return { created: 0, skipped: true, reason: 'no-anchor', tier };
  }
  // ── 档③/④：委托既有生成器（单一机制链·不复制第二份 ensure）────────────────────────────
  let r;
  if (tier === 'world') {
    r = await ensureWorldFrameworkBeads({
      gameId, saveId, gameTime, force, origin,
      ownerType: 'object', ownerId: objectId,
      anchorBirthTime: object.birthTime,
      subject: name,
      // 实体锚（令 §2.4 目的：观测台按应物过滤可达）——世界档默认不落锚，应物支显式传
      objectAnchor: { objectId, objectName: name }
    });
  } else {
    // ★R1 案 1（令 §〇.7）：包装层造伪角色 `_id = String(object.objectId)` ⇒
    //   `generateFrameworkBeads`/`ensureFrameworkBeads`/`ensureTemplateBeads` 的
    //   `String(character._id)` **一字不动**，写出的 ownerId 天然就是 objectId（不是 Object._id）。
    const pseudoChar = {
      _id: objectId,
      name,
      characterName: name,
      mingPan: { birthTime: object.birthTime },
      congenital: object.congenital
    };
    r = await ensureFrameworkBeads({ character: pseudoChar, gameId, saveId, gameTime, force, ownerType: 'object', origin });
  }
  // ── 产出针（恒打·层分账；0 珠/跳过同样打——"跳过"与"没跑"在日志面必须分得开）──────────
  let layerText = '-';
  const created = (r && r.created) || 0;
  if (created > 0) {
    try {
      const models = require('../models');
      const rows = await models.ChronicleV2.find({
        gameId, saveId, ownerType: ownerResolver.OWNER_TYPE_OBJECT, ownerId: objectId, qianlong: true, source: 'qianlong_framework'
      }).select('layerType').lean();
      const byLayer = {};
      for (const b of rows) byLayer[b.layerType] = (byLayer[b.layerType] || 0) + 1;
      layerText = Object.keys(byLayer).map(k => `${k}:${byLayer[k]}`).join('/') || '-';
    } catch (_) { /* 层分账失败不阻塞（针里落 '-'）*/ }
  }
  _safeProbe('潜龙-应物-产出',
    `应物=${name} objectId=${objectId} saveId=${saveId} 档位=${tier} force=${force} `
    + `结果=${created ? '生成' : '跳过'} 珠数=${created} 层=${layerText}${r && r.reason ? ' 因=' + r.reason : ''}`);
  return { ...(r || {}), tier };
}

/**
 * ★应物**模板层**框架珠确保（令 §三.1）：「物之过去=从铸成到故事开场」。
 *   照 `ensureFactionTemplateBeads` → `ensureTemplateBeads` 的**委托形态**：本函数只做"逐物循环 + 锚缺省"，
 *   逐物的档位分派/幂等/拆建全部走 `ensureObjectFrameworkBeads`（判例㉑ 不复制第二份机制）。
 *   `saveId = TEMPLATE_SAVE_ID`（哨兵档）；gameTime 缺省=世界历法起点 `calendar.startTime`（E5 修订同构）。
 *   S51-模板写针：逐物在"确有产出/拆骨架"时落一根（与 faction/world 支同形·名字取物名不取内部 id）。
 * @param {Object} p - { gameId, gameTime?, force?, origin? }
 */
async function ensureObjectTemplateBeads({ gameId, gameTime, force = false, origin = '模板层' }) {
  if (!gameId) return { objects: 0, results: [], reason: '缺参' };
  const models = require('../models');
  if (!gameTime) {
    const TimeEngine = require('./timeEngine');
    const calendar = await TimeEngine.getCalendar(gameId);
    gameTime = calendar?.startTime || null;
    if (!gameTime) return { objects: 0, results: [], reason: '无历法起点（calendar.startTime 缺失）' };
  }
  const objects = await models.Object.find({ gameId }).lean();
  const results = [];
  for (const object of objects) {
    const objectId = String(object.objectId || object._id || '');
    try {
      const r = await ensureObjectFrameworkBeads({ object, gameId, saveId: TEMPLATE_SAVE_ID, gameTime, force, origin });
      results.push({ objectId, ...r });
      if (r && !r.skipped && (r.created || r.deleted)) {
        _safeProbe('S51-模板写',
          `应物=${object.name || objectId} ownerType=object 珠数=${r.created || 0} 拆骨架=${r.deleted || 0} `
          + `保血肉=${r.preserved || 0} 档位=${r.tier || '-'} 档=__template__`);
      }
    } catch (e) {
      // 逐物失败不阻塞其余（照 ensureFactionFrameworkBeadsForAllSaves 逐档形态）
      Logger.error(`[QianlongService] ensureObjectTemplateBeads 应物=${objectId} 失败（非阻塞）: ${e.message}`);
      results.push({ objectId, error: e.message });
    }
  }
  return { gameId, objects: objects.length, results };
}


/**
 * 只读盘点：某档内「模板有 qianlong 珠但档内 qianlong=0」的角色 owner 清单（四层史书喂法 v3 · B7）
 * 不查 players、不写库、不触发任何模板自动补齐（仅供作者面板预览后手动走 sync-template）。
 */
async function listOwnerMaterializationGaps({ gameId, saveId } = {}) {
  if (!gameId || !saveId || saveId === TEMPLATE_SAVE_ID) return { gameId, saveId, count: 0, rows: [] };
  const models = require('../models');
  const [tplAgg, saveAgg] = await Promise.all([
    models.ChronicleV2.aggregate([
      { $match: { gameId, saveId: TEMPLATE_SAVE_ID, ownerType: 'character', qianlong: true } },
      { $group: { _id: '$ownerId', n: { $sum: 1 }, yaobian: { $sum: { $cond: [{ $eq: ['$eventType', 'yaobian'] }, 1, 0] } } } }
    ]),
    models.ChronicleV2.aggregate([
      { $match: { gameId, saveId, ownerType: 'character', qianlong: true } },
      { $group: { _id: '$ownerId', n: { $sum: 1 } } }
    ])
  ]);
  const saveMap = new Map((Array.isArray(saveAgg) ? saveAgg : []).map(x => [String(x._id), Number(x.n) || 0]));
  const missing = (Array.isArray(tplAgg) ? tplAgg : []).filter(x => x && x._id && (saveMap.get(String(x._id)) || 0) === 0);
  const ids = missing.map(x => String(x._id));
  const docs = ids.length ? await models.Character.find({ _id: { $in: ids } }).select('name').lean() : [];
  const nameOf = new Map((Array.isArray(docs) ? docs : []).map(d => [String(d._id), d.name]));
  const rows = missing
    .map(x => ({ ownerId: String(x._id), name: nameOf.get(String(x._id)) || '', templateBeads: Number(x.n) || 0, templateYaobian: Number(x.yaobian) || 0, saveBeads: 0 }))
    .sort((a, b) => (a.name || a.ownerId).localeCompare(b.name || b.ownerId));
  return { gameId, saveId, count: rows.length, rows };
}

module.exports = {
  computeAgeProfile,
  inferTopLayer,
  generateFrameworkBeads,
  ensureFactionFrameworkBeads,
  ensureFactionFrameworkBeadsForAllSaves,
  planFactionBeadSync,
  syncFactionBeadsAfterWrite,
  generateWorldFrameworkBeads,
  ensureWorldFrameworkBeads,
  WORLD_FRAMEWORK_CAPS,
  WORLD_OWNER_ID,
  buildDrillDownPath,
  recall,
  attachToldSpeakerNames,
  // ★TD-20261110-DEEPGOVERN-40A（事件珠共振臂·接线段）：事件块稳定重排**纯函数**（导出供测试/P3 直钉）
  rescoreEventBlock,
  generateEmbeddingForBead,
  pickRecallLayers,
  planFrameworkRegen,
  ensureFrameworkBeads,
  ensureFrameworkBeadsForAllSaves,
  ensureTemplateBeads,
  // ★TL-6（W3·雷 2026-09-19 六门定音）：faction/world 模板层确保链（T1 锚=foundingTime/原点+calendar.startTime）
  ensureFactionTemplateBeads,
  ensureWorldTemplateBeads,
  // ★TD-20261109-YINGWU-FLESH-B2（雷 2026-11-09 定音·a 案）：应物「来历行」取珠需要
  //   「有内容」判据（summary 非骨架语 ∨ flesh 非空）——导出**消费侧判据单一源**，
  //   禁止消费侧另抄骨架词表（判例㉑）。★P3 回正：本文件 `syncTemplateToSave` 内另有一处
  //   既有局部副本（非消费面·本批未动），故措辞为「消费侧单一源」，不是「全文件唯一一份」。
  isContentFramework,
  PRISTINE_MARKERS,
  // ★TD-20261108-YINGWU-Y3（2026-11-08 小地道）：应物潜龙珠族（档位纯函数 + 薄包装 + 模板层）
  objectDepthTier,
  ensureObjectFrameworkBeads,
  ensureObjectTemplateBeads,
  // ★TD-QIANLONG-BATCH-HOOK（2026-09-13）：模板层框架珠同步**唯一入口**（判例㉑·四处写口共调）
  planTemplateBeadSync,
  syncTemplateBeadsAfterWrite,
  // ★TD-QIANLONG-GAPS（2026-09-13）：缺口盘点唯一判据（只读·纯函数）
  computeQianlongGaps,
  materializeTemplateForSave,
  _computeCoreOwnerKeys,
  planMaterializeRole,
  syncTemplateToSave,
  listOwnerMaterializationGaps,
  toFlatSpacetime,
  buildYaoProfileFromSelection,
  TEMPLATE_SAVE_ID,
  ERA_FRAMEWORK_RECENT,
  YEAR_FRAMEWORK_RECENT,
  EVENT_BEAD_RECENT,
  RECALL_HARD_LIMIT,
  // TD-BEADGUARD P2·A1：跨度上界护栏阈值（导出供测试与 P3 反向核对直接引用·禁在别处再写字面量）
  MAX_FRAMEWORK_AGE_YEARS,
  // ★TD-PLAYERGUARD2 P2-1：owner-agnostic 参数化的**默认值契约**（判例㉓·导出供测试直接引用）
  DEFAULT_OWNER_TYPE,
  PLAYER_OWNER_TYPE
};
