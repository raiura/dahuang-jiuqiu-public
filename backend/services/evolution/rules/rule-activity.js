/**
 * rule-activity.js — 日程活动规则插件（SPRINT-GUANWAI-P1，TD-GUANWAI-P1-20260817）
 *
 * 定位（GW-2 定音：rule-move 扩展为主 + rule-activity 为补充）：
 *   补 rule-move L109 缺口——日程 activity 变化但位置不变时不产珠的问题。
 *   位置变化的日子由 rule-move 移动珠携带 activityMeta（同构写入），本规则静默。
 *
 * 契约（58 号会典 §11.2，GW-D4 定音）：
 *   eventType 复用 state_change（不新增枚举）
 *   metadata.activityMeta: { activity, location, dialogueContext, source }
 *   metadata.offstage: true（潜龙之态，坍缩层 offstageHints.activities 解压）
 *
 * 象数判定（XS-1 B+C 定音）：xiangshuJudgmentService 零 AI 纯查表，
 *   判定结果（judgmentTendency/judgmentRelation/judgmentStance）作素材透传入
 *   activityMeta 与 summary 模板选择；卦象数据缺失时 fail-open 降级（前置核查
 *   实证 65 场景仅部分持有 hexagram——判定是增强不是门槛）。
 *
 * 铁律：观外生产零 AI——判定=象数规则运算，summary=结构化拼接（模板+变量）。
 */

const Logger = require('../../../utils/logger');
const { probe } = require('../../../utils/probeLogger');
const XiangshuJudgmentService = require('../../xiangshuJudgmentService');
const celestialEngine = require('../../celestialEngine');

/**
 * C1(a) 承重判据（TD-20261009-GAPFIX · 负责人 2026-10-09 裁「按推荐 C1 的 a 方案来修」）：
 *   「rule-activity 仅在 rule-move 真会行动时才让位」——★让位是为了校准·不是因为懒得判。
 *
 * 让位方（本规则 3b 的「锚点错位闸」= 原 `if (lastMeta.location !== location) return null;`）的隐含前提
 * = 「rule-move 本 tick 会产 move 珠，
 * 且该珠承载本 tick 的 activityMeta（锚点）」；该前提只在「遵循日程」支成立
 * （rule-move:167——偏离支按 FINDING-A 明确不携带 activityMeta）。
 * 而 rule-move 的承重行是 :118 `if (lastLocation === targetSceneId) return null;`：
 *   ⇒ ★当「最近 move 珠的到达地 === 本时辰日程地」时，无论 :73 掷中遵循（target=日程地）
 *     还是掷中偏离（target 取自 getNeighbors，拓扑邻居不含自身 ⇒ target ≠ 当前地），
 *     `:118` 必然命中 ⇒ rule-move **必不产珠** ⇒ 让位前提落空。
 *   ⇒ 此时继续让位 = 「互为前提的两次让位」⇒ 该日零珠（根因档
 *     `INV-20261009-SCHEDULE-GAP` §三.2/§三.3「deadlock-by-deference」·林婉 day14 实锤）。
 *
 * ★判据（两个入参与 rule-move :65/:74 逐字同源，不新增查询、不改移动规则）：
 *   lastLocation     = ctx.recentMove?.spacetime?.sceneId（= rule-move:65 同一表达式）
 *   scheduledLocation = schedule.location（= rule-move:74 同一取值）
 * 返回 true（= 让位）：① 无日程地 ⇒ rule-move 无 target ⇒ null；② 日程地 ≠ 最近到达地
 *   ⇒ rule-move 会行动并（遵循支）刷新锚点。返回 false（= 放行驻留/变化珠）：同地。
 *
 * ★范围与残留（如实登记，不改移动语义）：本判据只消除「同地」这一格死锁；
 *   若 rule-move 掷中「偏离」（不携带 activityMeta），rule-move 那一步的「锚点未获批」
 *   仍存在（下一 tick 由 todayMove 闸或本判据再收口）——★该格不属本次裁定的 a 方案范围。
 */
function moveWillAct(lastLocation, scheduledLocation) {
  if (!scheduledLocation) return true;              // rule-move: target 恒 null（:73 假）或 fallback 改道
  return scheduledLocation !== lastLocation;        // 同地 ⇒ rule-move:118 同地闸必然 null
}

class ActivityRule {
  static get meta() {
    return {
      ruleId: 'activity',
      name: '日程活动',
      version: '1.0.0',
      description: '日程 activity 变化但位置不变时产活动珠（补 rule-move 缺口）',
      author: 'system',
      priority: 110,
      enabled: true,
      eventTypes: ['day_tick']
    };
  }

  static async isEligible(ctx) {
    const cfg = ActivityRule.config?.rule;
    if (cfg && cfg.enabled === false) return false;
    if (!ctx.saveId || !ctx.gameTime) return false;
    return true;
  }

  static async execute(ctx) {
    try {
      const { gameId, saveId, npcId, npc, gameTime, playerContext, activeEvents } = ctx;
      const cfg = ActivityRule.config || {};
      const ignoreActivities = cfg.ignoreActivities || ['休息', '放松', '睡眠'];
      // ★★C2(b) 撤回设计意图（TD-20261009-GAPFIX · 负责人 2026-10-09 裁「C2 可以先用 b 方案」）——
      //   ★本闸（配合下方 `ignoreActivities.includes(activity)` 的**逐字相等**比较）**从未在生产生效**：
      //   生产日程活动名是**自足短语**（林婉 h0「入睡休息」· 陆苍雪「静坐休息」· 霓裳「放松休憩」·
      //   林婉 h8「庐中配药」· 银蕊「闲逛游览」… —— 见 `characterSchedule.baseSchedule.*.activity`
      //   与 `activity.json:7` 注释自陈），而 `Array.prototype.includes` 是**逐字相等**：
      //   `['休息','放松','睡眠'].includes('入睡休息') === false` ⇒ **永不命中**。
      //   ⇒ ★「休息类活动不成珠」这条意图在数据上**不存在**（不是被绕过，是测不到目标）。
      //   ⇒ ★负责人 2026-10-09 裁：**撤回该意图 · 不修匹配**——
      //     不改 `includes` 为包含/前缀匹配（那会一并改变林婉/陆苍雪/霓裳的驻留珠产出 = 行为变更）。
      //   ⇒ ★本常量**保留原样**（不改值、不删）：它仍是 `cfg.ignoreActivities` 缺省兜底；
      //     删掉会让「配置无该键」时退化为空数组（行为变更），故**只加注最安全**。
      //   溯源：`docs/运志/INV-20261009-SCHEDULE-GAP_…根因档 §3.5 / §四 D5 / §五 C2`。

      // === 1. 查询日程（与 rule-move 同源优先级栈） ===
      let schedule = null;
      try {
        schedule = await ctx.helpers.querySchedule({
          characterId: npcId,
          gameId,
          saveId,
          gameTime,
          playerContext,
          activeEvents
        });
      } catch (scheduleErr) {
        Logger.warn('[ActivityRule] 日程查询失败，降级不产珠:', scheduleErr.message);
        return null;
      }

      const activity = schedule?.activity || '';
      const location = schedule?.location || '';
      if (!activity || !location) return null;
      // 静态休整类活动不成珠（防填充式稀释——「她在休息」不是可考行迹）
      if (ignoreActivities.includes(activity)) return null;

      // === 2. 上一颗携带 activityMeta 的珠（move 扩展珠 或 活动珠——变化判定锚点） ===
      // 边界暗卫 FINDING-B：eventType 限定 move/state_change——防 P2 交互珠（social）
      // 未来若携带 activityMeta 时污染本锚点
      const lastBead = await ctx.ChronicleV2.findOne({
        gameId,
        saveId,
        ownerType: 'character',
        ownerId: npcId,
        eventType: { $in: ['move', 'state_change'] },
        'metadata.activityMeta.activity': { $exists: true, $nin: ['', null] }
      }).sort({
        'spacetime.year': -1,
        'spacetime.month': -1,
        'spacetime.day': -1,
        'spacetime.hour': -1
      }).lean();

      const lastMeta = lastBead?.metadata?.activityMeta || null;

      // === 3. 变化判定 ===
      // 3a. 本日已有移动珠 → rule-move 本 tick 已行动（遵循=已携带 activityMeta；
      //     偏离=她的真实行迹是移动珠本身，日程活动未发生，不成珠）——
      //     边界暗卫 FINDING-A 配套：防偏离日锚点陈旧导致「她在 L 做 B」假珠。
      //     注意必须查库而非 ctx.recentMove（recentMove 在规则执行前构建，看不到
      //     本 tick rule-move 刚写入的珠）
      const todayMove = await ctx.ChronicleV2.findOne({
        gameId,
        saveId,
        ownerType: 'character',
        ownerId: npcId,
        eventType: 'move',
        'spacetime.year': gameTime.year,
        'spacetime.month': gameTime.month,
        'spacetime.day': gameTime.day
      }).lean();
      if (todayMove) return null;

      // ★ SURGE-20260920-C1 驻留珠日幂等闸（GW-20260920-025 · 雷定音 2026-09-20）：
      //   本日已有 state_change+activityMeta 珠（驻留珠或活动变化珠）→ 不再产。
      //   正常调度下本规则每 NPC 每日一 tick；此闸防调度重试/并发 tick 重复灌珠
      //   （每游戏日每 NPC 至多一颗活动规则珠——驻留珠的意义是「让驻留日在日凝练时有素材」，
      //   一天一颗即足）。
      const todayActivity = await ctx.ChronicleV2.findOne({
        gameId,
        saveId,
        ownerType: 'character',
        ownerId: npcId,
        eventType: 'state_change',
        'spacetime.year': gameTime.year,
        'spacetime.month': gameTime.month,
        'spacetime.day': gameTime.day,
        'metadata.activityMeta.activity': { $exists: true, $nin: ['', null] }
      }).lean();
      if (todayActivity) return null;

      // 3b. 位置未变日（rule-move L109 静默）：锚点比较
      // ★ SURGE-20260920-C1 驻留兜底（GW-20260920-025 · 雷定音 2026-09-20）：
      //   旧行为：活动与位置均未变 → return null（「只记变化不记延续」）——与单辰采样叠加后
      //   驻留日整日零辰珠 ⇒ 日凝练空白（3516 档银蕊 1/4·1/5 实锤·G-AXIOM-1「必运转」公理缝）。
      //   新行为：置 stayPut=true 继续走产珠，产「驻留珠」（state_change+activityMeta.stayPut=true·
      //   每游戏日至多一颗·summary 用照常模板不暗示新事）。
      //   ★拓展锚：调驻留语义（如休整类活动放行/驻留连续计数）只动本节+config.templates.stayPut；
      //   单测 rule-activity-stay-bead.test.js。
      let stayPut = false;
      if (lastMeta) {
        // 锚点位置与当前日程地不符 → 行迹链与日程错位（如昨日偏离），
        // 让位 rule-move 后续 tick 校准位置，本规则不凭空补珠（含驻留珠——错位日不写「她在 X」）
        //
        // ★★C1(a) 让位条件收口（TD-20261009-GAPFIX · 承重判据 = moveWillAct）：
        //   原判据只有「锚点地 ≠ 日程地 ⇒ 让位」，**未判让位对象会不会动** ⇒ 与
        //   rule-move:118 同地闸叠成死锁（互为前提的两次让位 ⇒ 该日零珠）。
        //   现改为「仅在 rule-move 真会行动时才让位」：同地时 rule-move 必 null（见 moveWillAct），
        //   此时放行本规则（错位日写驻留珠 = 与 G-AXIOM-1「必运转」同旨，锚点由本珠自身刷新为日程地）。
        //   ★两处入参与 rule-move 逐字同源：lastLocation = ctx.recentMove?.spacetime?.sceneId
        //     （rule-move:65 同一表达式）· scheduledLocation = schedule?.location（rule-move:74 同一取值）。
        const lastLocation = ctx.recentMove?.spacetime?.sceneId || '';
        const scheduledLocation = location;
        if (lastMeta.location !== location && moveWillAct(lastLocation, scheduledLocation)) return null;
        // 活动与位置均未变 → 驻留兜底珠（旧行为 return null——本批改判·雷定音）
        if (lastMeta.activity === activity) stayPut = true;
        // 活动变·位置未变 → 落到下方正常变化珠（既有行为）
      }
      // 无 lastMeta = 首次观测（G-AXIOM-1 有日程必有行迹）——产首颗活动珠

      // === 4. 象数判定（零 AI 纯查表，fail-open） ===
      let sceneName = '某处'; // GW-013 工序4：展示名默认「某处」，拼音尾段永不进文案
      let judgment = null;
      try {
        const scene = await ctx.Scene.findOne({ gameId, sceneId: location }).lean();
        if (scene?.sceneName) sceneName = scene.sceneName;
        // 时辰五行（单位：时辰序数 0~11，DEBT-24 约定——非现实小时）
        const hourIndex = Number.isInteger(gameTime.hour) && gameTime.hour >= 0 && gameTime.hour <= 11
          ? gameTime.hour
          : null;
        const hourElement = hourIndex !== null
          ? celestialEngine.deriveHourHexagram(hourIndex).element
          : null;
        judgment = XiangshuJudgmentService.judgeInteraction({
          npcHexagram: npc?.congenital?.hexagram,
          sceneHexagram: scene?.hexagram,
          hourElement
        });
      } catch (judgeErr) {
        Logger.warn('[ActivityRule] 象数判定失败（降级为无判定素材）:', judgeErr.message);
      }

      // === 5. summary 结构化拼接（D7 定音：模板+变量，零 AI） ===
      // ★ SURGE-20260920-C1：驻留珠走 stayPut 模板（默认「{npcName}照常{activity}」）——
      //   语义=「日程如旧·无新事」，防止日凝练 AI 把驻留珠当新事件扩写；模板可由 config.templates.stayPut 覆盖
      const npcName = npc?.name || npcId;
      const templates = cfg.templates || {};
      const template = stayPut
        ? (templates.stayPut || '{npcName}照常{activity}')
        : ((judgment && templates[judgment.templateKey]) || templates.default || '{npcName}在{locationName}{activity}');
      const summary = template
        .replace(/{npcName}/g, npcName)
        .replace(/{locationName}/g, sceneName)
        .replace(/{activity}/g, activity);

      // === 6. 产珠（GW-D4：state_change + activityMeta + offstage） ===
      const outputs = cfg.outputs || {};
      const bead = await ctx.helpers.recordBead({
        gameId,
        saveId,
        layer: 1,
        layerType: 'hour',
        spacetime: {
          year: gameTime.year,
          month: gameTime.month,
          day: gameTime.day,
          hour: gameTime.hour || 0,
          sceneId: location   // 与 rule-move GW-008 修复同契约：场景可回溯
        },
        ownerType: 'character',
        ownerId: npcId,
        eventType: outputs.eventType || 'state_change',
        narrativeDensity: outputs.narrativeDensity || 'flesh',
        summary,
        metadata: {
          offstage: true,
          source: 'EvolutionEngine',
          activityMeta: {
            activity,
            location,
            dialogueContext: schedule.dialogueContext || '',
            source: schedule.source || 'base',
            // ★ SURGE-20260920-C1：驻留标记（机器可读）——日凝练/召回消费可据此识别
            //   「延续日」素材（已在 schema 注释块 chronicle-v2.js metadata 约定区登记）
            ...(stayPut ? { stayPut: true } : {}),
            // XS-1 B+C：象数判定素材透传（判定免费，叙事化留给观内 AI）
            ...(judgment ? {
              judgmentTendency: judgment.tendency,
              judgmentRelation: judgment.relation,
              judgmentStance: judgment.modifiers?.stance || null
            } : {})
          }
        },
        userId: null
      });

      if (bead) {
        // ★ SURGE-20260920-C1：驻留珠独立探针（观测台/实测 grep「P1-驻留珠」即对账驻留日覆盖）
        if (stayPut) {
          Logger.info(`[ActivityRule] 驻留珠: ${summary}`);
          probe('P1-驻留珠', `${npc?.name || npcId} | ${summary}`);
        } else {
          Logger.info(`[ActivityRule] 活动珠: ${summary}${judgment ? `（${judgment.relation}·${judgment.tendency}${judgment.modifiers ? `·${judgment.modifiers.stance}` : ''}）` : '（无象数判定）'}`);
          probe('P1-活动珠', `${npc?.name || npcId} | ${summary}${judgment ? `（${judgment.relation}·${judgment.tendency}）` : '（无象数判定）'}`);
        }
      }
      return bead;
    } catch (e) {
      Logger.warn('[ActivityRule] 活动检测失败:', e.message);
      return null;
    }
  }
}

// 默认空配置；EvolutionRuleRegistry 加载时会从 activity.json 覆盖
ActivityRule.config = {};

module.exports = ActivityRule;
