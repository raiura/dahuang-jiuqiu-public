/**
 * @file backend/services/actionDomainService.js
 * @description 行动域服务（唯一写口 · 辰结算纯函数 · 影子结算 · P3 结算落地 · **P5 在场期与归**）—— TD-20261106-ACTION-DOMAIN-P0/P2/P3/P5（dingyined 2026-11-06）
 *
 * 本文件五件事（令 P0-3/P0-4 + P1-1 + P2-1/P2-2 + P3-4 + **P5 C-1/C-2**）：
 *   ① `ActionWriter.createAction` —— 行动**唯一写口**（幂等键 `basis+target.type+target.id`；只写 `actions` 集合）
 *   ② `settleActions`            —— **纯函数**辰结算器（无 IO / 无时钟 / 无随机；同输入必逐字同输出）
 *   ③ `shadowSettle`             —— 影子结算（读 `listActive` + `settleActions` + 位置在场读口 ⇒ **只打探针、零写库**）
 *      ★P3 起**保留但只作观测**（`timeEngine` 埋点改调 `settleAndPersist`；见 ⑤）
 *   ④ `buildShadowAction` / `promiseLooksLikeMove` / `shadowPromiseProbe`
 *      —— **P2 双写纯函数**（决断 → 影子行动 payload；承诺未落只记探针）
 *   ⑤ **`settleAndPersist`**（P3-4 + P5）—— 结算**落地**：写 `actions.status/updatedAt` + 转 arrived 写
 *      `metadata.arrivedSceneId`；到达/终局/归打探针；**终局落 1 颗行动珠**（`eventType='action'`，
 *      `metadata.actionBeadId` 回写 = 幂等键）★**不写 save**（usersaves/characters/characterschedules 一字不动）。
 *
 * ★★P5「来，也要会去」（C-0 甲案·雷定音：停留 1 辰 / 玩家离开提前归）：
 *   · 生命周期补全：`arrived →（下一辰）present →（停留到期 或 玩家离开）returning →（下一结算）closed`；
 *   · `closed` 是**终态**（`STATUS.CLOSED`）；读口覆盖集仍是 `{arrived,present}` ⇒ 归途/归毕**自然回落日程**；
 *   · `player_left` 判据 = `metadata.arrivedSceneId !== 玩家 currentLocation`（两侧都取到才判·缺侧不判）；
 *   · 常量 `STAY_CHEN = 1`（不新增 env 开关）。
 *
 * 边界（令 §六 红线·违令即返工）：
 *   · ★**读口**只接一处：`timeEngine.advance` 内 `_updateCharacterLocationsBySchedule` 之后那一处
 *     try/catch 埋点（P1-2/P3-5）；`shadowSettle` / `settleAndPersist` 的调用点**全仓唯一**。
 *   · ★**写口**唯一 = `ActionWriter.createAction`；P2 起新增**第二个写调用点** `decisionAutoWire`
 *     （决断双写·标 `metadata.phase='P2-shadow'`）——★这是令 §二 P2-3 明令的第二处，
 *     P0 锚 A3-1「生产代码只 timeEngine 一处」是 **P1 影子期判据**，需在 P4 对账时按本行改写。
 *   · ★**不接读口**（不改位置与在场/scenes 读口、不改 scheduleService 命中、不改 releaseIfNoInteraction）；
 *     ★P3 起读口接线在**别的文件**（`actionQueryService.mapArrivedScene` + `characterPositionAuthority`），
 *       本文件**仍不读位置读口做判定**（⑤ 只写 actions/珠，不裁决在场）。
 *   · ★**不写任何 save/角色/日程**（除新集合 `actions` 自身与**行动珠**——P3-8 明令的痕）；
 *   · ★**不加 env 开关**：回滚 = `git revert` + `scripts/action-p3-clean.js`。
 *   · ★**不解析 AI 自由文本**、不复制移动辰珠、不做寻路。
 *   · ★**行动珠不进凝练/经历**（令 §三 末）：落珠走 `ChronicleV2.create`（**不经** `chronicleService.record`
 *     ⇒ **不入 CondensationScheduler 队列**，P4 才谈白名单）。
 *
 * 口径（会典 113 §三 草案）：
 *   · 唯一写口 = `ActionWriter`；唯一结算点 = `settleActions`（P0/P1 只算不写，P3 起真接状态机写回）；
 *   · 到达判定「**位置权威同一口径**」（定音②）：实到取**既有权威字段**——
 *     位移层 `characterPositionAuthority.resolveRuntimeLocation` → 在场层 `presenceScene`（M18 人锚）；
 *     ★**不新造距离/相邻概念**，不加第二套位置判定（102/109「位置权威单一出处」）。
 *
 * 辰序数（定音③「逻辑独立·调度不独立造时钟」）：
 *   一律用 `characterPositionAuthority.chenIndex(gameTime)`（唯一定义：`toTotalYears × 辰/年` 取整）——
 *   本文件**不引入** `Date.now` / 任何新时钟。
 *
 * @module services/actionDomainService
 * @author 大荒九丘
 * @version 1.2.0
 */

'use strict';

const crypto = require('crypto');

const models = require('../models');
const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
const { chenIndex, resolveRuntimeLocation } = require('./characterPositionAuthority');
// ★G1C2A-REWORK 点③：对话珠相位词表**唯一来源**（不写字面量）
const { DIALOGUE_PHASE } = require('../constants/beadExpansion');
// ★P3-1/P3-4：终态词表**唯一来源**在查询口（本文件不再各写一份）；行动层读口/终态补珠取数也在那里
const { ActionQueryService, ACTIVE_STATUS, TERMINAL_STATUS } = require('./actionQueryService');

const LOG_PREFIX = '[ActionDomain]';
// ★TD-20261124-NPCTRAVEL 第0步：一日几辰（权威派生·不手写 12）
const { TIME_HIERARCHY } = require('../config/time-hierarchy');
const HOURS_PER_DAY = TIME_HIERARCHY.HOUR_PER_DAY;

// ══════════════════════════════════════════════════════════════════════
// 一 词表（★与 models/action.js 的 enum、registry-action.json 的 enum **同源**）
// ══════════════════════════════════════════════════════════════════════

/** 行动种类（会典 113 §2.2） */
const KINDS = Object.freeze(['seek', 'goto', 'errand', 'avoid', 'return', 'accompany']);
/** 目标类型（定音②：人优先、场景兜底） */
const TARGET_TYPES = Object.freeze(['character', 'scene']);
/** 生命周期状态（会典 113 §2.3） */
// ★★P5（TD-20261106-ACTION-DOMAIN-P5 C-1）：加 **closed = 归毕终态**（present→returning→closed）
const STATUS = Object.freeze({
  PENDING: 'pending',
  ENROUTE: 'enroute',
  ARRIVED: 'arrived',
  PRESENT: 'present',
  RETURNING: 'returning',
  CLOSED: 'closed',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
});
const STATUS_VALUES = Object.freeze(Object.values(STATUS));
/** 终态（不复活；会典 113 §2.3「失败/取消是合法结局」）
 *  ★P3 起词表**唯一来源** = `actionQueryService.TERMINAL_STATUS`（本文件只取用，不再各写一份）*/
/** ★状态机侧的**终态集合**（= 查询口终态词表 + P5 新增的 `closed`）
 *  ★为什么不在 `TERMINAL_STATUS` 里加 closed：那个词表是 `listTerminalUnbeaded` 的**补珠取数面**
 *    （failed/cancelled 要补"她未能成行"珠），而 `closed` 表示"到过、也回去了"——
 *    它的痕已由**到达珠**留下，**不该**再补一颗"未能成行"（会造假象）。⇒ 两个词表**各管一处**，此处显式并列。*/
const TERMINAL_FOR_MACHINE = Object.freeze([...TERMINAL_STATUS, STATUS.CLOSED]);
/** ★P5 C-4（C-0 甲案）：到场后的**停留辰数** —— 常量写死，不新增 env 开关 */
const STAY_CHEN = 1;

// ★★TD-20261124-NPCTRAVEL-S5B 件F（甲案·雷 2026-11-24「可以先裁F，可以走甲的思路」）：
//   **停留时长从决断已有的 `scope` 派生**（零新增决断字段·零新增 prompt 设计）。
//   · `chen`（缺省）⇒ 1 辰（旧行为不变）
//   · `event`（"这件事"）⇒ 3 辰【★缺省刻度·非世界真相·候真机校准】
//   · `permanent`（"留下守着"）⇒ 12 辰（一日上限·**防永久卡在场**）
//   ★三档都只是**缺省刻度**：她真想留更久，由她下一次决断重写（不是本常量说了算·会典 118 §六）。
const STAY_CHEN_EVENT = 3;
const STAY_CHEN_PERMANENT = 12;
const STAY_CHEN_BY_SCOPE = Object.freeze({ chen: STAY_CHEN, event: STAY_CHEN_EVENT, permanent: STAY_CHEN_PERMANENT });
/** 按决断 scope 派生停留辰数；未给/未知 scope ⇒ 缺省 1（向后兼容） */
function stayChenFromScope(scope) {
  const s = String(scope || '').trim();
  return Object.prototype.hasOwnProperty.call(STAY_CHEN_BY_SCOPE, s) ? STAY_CHEN_BY_SCOPE[s] : STAY_CHEN;
}
/** 已到场之后的状态（不再走 待行/在途 推算；归途/归毕由 P5 规则推进） */
const POST_ARRIVAL_STATUS = Object.freeze([STATUS.ARRIVED, STATUS.PRESENT, STATUS.RETURNING, STATUS.CLOSED]);

// ★★TD-20261125-GUANWAI-G1C2B（件② · 雷 2026-11-25「思路对，可以这么做」）：
//   **到达当面说的 TTL = 3 辰**（`openArrivalLine` 的唯一时间闸）。
//   · 语义：她到达那一辰起算，`nowChen − arriveChen <= 3` 才开口；**超期 ⇒ 不开口**（`因=过期`），
//     那句话仍留在 `action.metadata.intendedLine`（她若扑空，则随空等珠铸下来——话不丢）。
//   · ★**只用既有唯一辰轴**：`arriveChen`（行动自己的到达辰）与 `nowChen`（`settleAndPersist` 的
//     `chenIndex(gameTime)`）同源同尺 ⇒ **不引第二把时间尺**（令 §三-2）。
//   · ★只管"已在途未说"这一形；已扑空者不会再到本函数（空等珠已承载）。
const ARRIVAL_LINE_TTL_CHEN = 3;

// ══════════════════════════════════════════════════════════════════════
// 二 内部小工具（纯函数·无 IO）
// ══════════════════════════════════════════════════════════════════════

/**
 * 依据规范化：`{beadId?, scheduleId?}` → 两者都非空字符串或 null；**都空 ⇒ null**（不成立）
 * ★契约：basis 至少要有一半（否则幂等键退化成"同目标即同行动"·会吃掉合法的新行动）
 */
function normalizeBasis(basis) {
  if (!basis || typeof basis !== 'object') return null;
  const beadId = basis.beadId == null ? '' : String(basis.beadId).trim();
  const scheduleId = basis.scheduleId == null ? '' : String(basis.scheduleId).trim();
  if (!beadId && !scheduleId) return null;
  return { beadId: beadId || null, scheduleId: scheduleId || null };
}

/** 幂等键字面（探针/日志可读用；★不是判定源，判定源是唯一索引 + upsert filter） */
function basisLabel(basis) {
  if (!basis) return '-';
  const parts = [];
  if (basis.beadId) parts.push(`珠=${basis.beadId}`);
  if (basis.scheduleId) parts.push(`日程=${basis.scheduleId}`);
  return parts.length ? parts.join(',') : '-';
}

/**
 * `actionId` 确定性派生（`act_` 前缀）——★不用 `Date.now` / `Math.random`：
 *   同幂等键 ⇒ 同 actionId ⇒ 即便并发跑两次 upsert，也不可能得到两个不同 id 的行动。
 * ★★Q2 定音（雷 2026-11-06）：幂等键**含 `saveId`**（行动是档内实体）——
 *   否则两档同 basis+target 会派生**同一个 actionId**、并撞同一条唯一索引（跨档互吞）。
 */
function makeActionId({ saveId, basis, targetType, targetId }) {
  const key = `${saveId || ''}|${(basis && basis.beadId) || ''}|${(basis && basis.scheduleId) || ''}|${targetType}|${targetId}`;
  const digest = crypto.createHash('sha1').update(key, 'utf8').digest('hex').slice(0, 16);
  return `act_${digest}`;
}

/** 期望目标（纯函数产物）——★character 目标的 sceneId 由调用方（读口）解析，纯函数不猜 */
function expectedOf(target) {
  const type = String((target && target.type) || '');
  const id = String((target && target.id) || '');
  const name = String((target && target.name) || '');
  return { type, id, name, sceneId: type === 'scene' ? id : null };
}

/**
 * ★「玩家已离开她的到达场景」判据（**纯函数·P5 C-1 ②**）：
 *   · 两边都取到且**不等** ⇒ `'player_left'`（提前归）
 *   · 任一侧取不到（`''`）⇒ `''`（**不判**——不知道玩家在哪时，不许据此催她走；"降级可·静默不可"由上层探针承担）
 */
function playerLeftReason({ arrivedSceneId, playerSceneId }) {
  const arrived = String(arrivedSceneId || '').trim();
  const player = String(playerSceneId || '').trim();
  if (!arrived || !player) return '';
  return arrived === player ? '' : 'player_left';
}

/**
 * 状态推进（纯规则表·会典 113 §2.3 + **TD-20261106-ACTION-DOMAIN-P5 C-1**）——
 *
 *   终态不复活：`failed`/`cancelled`/**`closed`**（P5 新增终态）；
 *   刻度齐全时：`now < 计划辰 ⇒ 待行`，`计划辰 ≤ now < 到达辰 ⇒ 在途`，`now === 到达辰 ⇒ 已到`，
 *   `now > 到达辰 ⇒ 在场`（会典 113：「已到 → 在场」）。
 *
 * ★★P5 **在场期与归**（C-0 甲案：到场后停留 `STAY_CHEN`（1）辰；玩家离开则提前归）：
 *   · `present` 且**玩家已离开 `metadata.arrivedSceneId`** ⇒ `returning`（reason=`player_left`，**优先**判——提前归）
 *   · `present` 且 **`nowChen − arriveChen ≥ STAY_CHEN`** ⇒ `returning`（reason=`stay_expired`）
 *   · `returning` ⇒ **下一次结算** ⇒ `closed`（reason=`returned`）
 *   · `arrived`（到达那一辰）：玩家已离开 ⇒ 也提前归（同一判据）；否则留在 `arrived`；
 *     过了到达辰 ⇒ 进 `present`（★这一跳让"在场期"在**逐辰推进**下真的会出现；否则 arrived 会被永久 hold）
 *
 * ★**判据只读已存字段**（`arrivedSceneId` 由上层从 `metadata` 取、玩家位由上层读一次档传入）——
 *   本函数仍是**纯函数**：无 IO、无 `Date.now`、无随机、不改入参。
 *
 * @param {Object} p
 * @param {String} p.from - 当前状态
 * @param {Number} p.nowChen - 当前辰序数
 * @param {Number|null} p.plannedChen · p.arriveChen
 * @param {String} [p.arrivedSceneId] - 已存的到达场景快照（`metadata.arrivedSceneId`；缺 ⇒ 不判 player_left）
 * @param {String} [p.playerSceneId] - 玩家当前场景（上层一次批量读；缺 ⇒ 不判 player_left）
 * @param {Number} [p.stayChen] - 停留辰数（缺省 STAY_CHEN；测试可注入，不读 env）
 * @returns {{to:String, reason:String}}
 */
function nextStatusOf({
  from, nowChen, plannedChen, arriveChen,
  arrivedSceneId = '', playerSceneId = '', stayChen = STAY_CHEN
} = {}) {
  if (TERMINAL_FOR_MACHINE.includes(from)) return { to: from, reason: 'terminal' };
  // ③ 归途 ⇒ 下一次结算即归毕（closed 终态）
  if (from === STATUS.RETURNING) return { to: STATUS.CLOSED, reason: 'returned' };
  // 已到（到达那一辰）：玩家已离开 ⇒ 提前归；否则留在 arrived；过了到达辰 ⇒ 进 present
  if (from === STATUS.ARRIVED) {
    const leftEarly = playerLeftReason({ arrivedSceneId, playerSceneId });
    if (leftEarly) return { to: STATUS.RETURNING, reason: leftEarly };
    // ★★TD-20261124-NPCTRAVEL-S5B 件E（F-1）：**合并两跳** —— 原先把 `arrived→present` 与
    //   `present→returning` 分给两次结算，导致 `STAY_CHEN=1` 实际变成"到达辰 + 整一辰 present"
    //   （真机：封珠推进一辰后她仍显示停留在原地）。现在：**停留已到期就直接转归**，不再先跳 present。
    if (arriveChen != null && Number.isFinite(Number(arriveChen))
      && (nowChen - Number(arriveChen)) >= (stayChen == null ? STAY_CHEN : stayChen)) {
      return { to: STATUS.RETURNING, reason: 'stay_expired' };
    }
    if (arriveChen != null && nowChen > arriveChen) return { to: STATUS.PRESENT, reason: 'after_arrive' };
    return { to: STATUS.ARRIVED, reason: 'arrived_hold' };
  }
  // 在场：玩家离开（提前归，优先）→ 停留到期 → 继续在场
  if (from === STATUS.PRESENT) {
    const left = playerLeftReason({ arrivedSceneId, playerSceneId });
    if (left) return { to: STATUS.RETURNING, reason: left };
    if (arriveChen != null && (nowChen - arriveChen) >= stayChen) {
      return { to: STATUS.RETURNING, reason: 'stay_expired' };
    }
    return { to: STATUS.PRESENT, reason: 'present_hold' };
  }
  if (plannedChen == null && arriveChen == null) return { to: from, reason: 'no_scale' };

  if (plannedChen != null && nowChen < plannedChen) return { to: STATUS.PENDING, reason: 'before_plan' };
  if (arriveChen != null && nowChen >= arriveChen) {
    return nowChen === arriveChen
      ? { to: STATUS.ARRIVED, reason: 'at_arrive' }
      : { to: STATUS.PRESENT, reason: 'after_arrive' };
  }
  // 到这里只可能是"已动身但还没到"（含只有到达辰、无计划辰的形态）
  return { to: STATUS.ENROUTE, reason: 'on_the_way' };
}

// ══════════════════════════════════════════════════════════════════════
// 三 唯一写口：ActionWriter
// ══════════════════════════════════════════════════════════════════════

class ActionWriter {
  /**
   * 建一条行动（**幂等**：同 `basis + target.type + target.id` 只建一条）
   *
   * ★只写 `actions` 集合：不碰 save / Character / CharacterSchedule / chronicle。
   * ★本批**生产链零调用**（影子期）；P2 决断双写时才由决断链调用。
   *
   * @param {Object} p
   * @param {String} p.saveId
   * @param {String} p.ownerId - 行动者角色 id
   * @param {String} p.kind - seek|goto|errand|avoid|return|accompany
   * @param {{type:'character'|'scene', id:String, name?:String}} p.target
   * @param {{beadId?:String, scheduleId?:String}} p.basis - 至少要有一半
   * @param {Number} [p.plannedChen] - 计划辰（辰序数·缺省 null）
   * @param {Number} [p.arriveChen] - 到达辰（缺省 = plannedChen + 1 辰；★只作影子刻度，不作到达判定权威）
   * @param {{code?:String, text?:String}} [p.receipt]
   * @param {String} [p.visibility] - on_arrival|always
   * @param {Object} [p.metadata] - 扩展位（不预设键）
   * @returns {Promise<{created:Boolean, action:Object|null, reason:String|undefined}>}
   */
  static async createAction(p = {}) {
    const result = { created: false, action: null, reason: undefined };
    const { saveId, ownerId, kind, target, basis } = p;
    try {
      const sid = String(saveId || '').trim();
      const oid = String(ownerId || '').trim();
      const tType = String((target && target.type) || '').trim();
      const tId = String((target && target.id) || '').trim();
      const k = String(kind || '').trim();

      if (!sid || !oid) { result.reason = 'no_saveId_or_ownerId'; return result; }
      if (!TARGET_TYPES.includes(tType) || !tId) { result.reason = 'bad_target'; return result; }
      if (!KINDS.includes(k)) { result.reason = 'bad_kind'; return result; }
      const b = normalizeBasis(basis);
      if (!b) { result.reason = 'no_basis'; return result; }

      const planned = p.plannedChen == null ? null : Number(p.plannedChen);
      if (planned != null && !Number.isFinite(planned)) { result.reason = 'bad_plannedChen'; return result; }
      // ★★S8 件甲（**人级不变式**·雷 2026-11-24 22:59「甲+乙同批」·暗卫根因①）：
      //   幂等键（`saveId+basis+target`）只回答"同一颗珠不许重放"，
      //   这里回答**"同一个人不许同时在办两件事"**：同 owner + 同 target + 同 kind 且 active ⇒ **复用**。
      //   · `returning` 算 active（她还在路上，新命令应"改道"而非"再派一件"）；
      //   · 判据**含 kind**（"去 A 找人"与"去 A 打听"不合并）；
      //   · 复用不删账、不改幂等键 ⇒ 既有账全部保留；新依据珠追加到 `metadata.reissuedBasis`（审计可连）。
      try {
        const dup = await models.Action.findOne({
          saveId: sid, ownerId: oid, kind: k,
          'target.type': tType, 'target.id': tId,
          status: { $in: ACTIVE_STATUS }
        }).sort({ plannedChen: 1, _id: 1 }).lean();
        if (dup) {
          try {
            await models.Action.updateOne(
              { _id: dup._id },
              { $addToSet: { 'metadata.reissuedBasis': String((b && b.beadId) || '') } }
            );
          } catch (_) { /* 留痕失败不阻塞复用 */ }
          try {
            probe('行动域-重复目的地',
              `角色=${oid} 目标=${tType}:${tId} 既有行动id=${dup.actionId} 状态=${dup.status} 新依据珠=${(b && b.beadId) || '-'} 处置=复用`);
          } catch (_) { /* 埋点静默 */ }
          result.reason = 'dup-active';
          result.action = dup;
          return result;
        }
      } catch (_) { /* 查重失败 ⇒ 放行（宁可多落一件，也不许因查重而丢她的意思） */ }
      // ★到达到辰推法：显式优先；否则 plannedChen + 1 辰（P0 不引入行程时长模型·只作影子刻度）
      let arrive = null;
      if (p.arriveChen != null) {
        arrive = Number(p.arriveChen);
        if (!Number.isFinite(arrive)) { result.reason = 'bad_arriveChen'; return result; }
      } else if (planned != null) {
        arrive = planned + 1;
      }

      const doc = {
        actionId: makeActionId({ saveId: sid, basis: b, targetType: tType, targetId: tId }),
        saveId: sid,
        ownerId: oid,
        kind: k,
        target: { type: tType, id: tId, name: String((target && target.name) || '') },
        basis: b,
        plannedChen: planned,
        arriveChen: arrive,
        status: STATUS.PENDING,
        receipt: {
          code: String((p.receipt && p.receipt.code) || ''),
          text: String((p.receipt && p.receipt.text) || '')
        },
        visibility: String(p.visibility || 'on_arrival'),
        metadata: (p.metadata && typeof p.metadata === 'object') ? p.metadata : {}
      };

      // ── 幂等落库：filter = 幂等键**五元路径**（saveId + basis×2 + target×2；Q2 定音 2026-11-06 含 saveId）；
      //    $setOnInsert ⇒ 命中已有条则**一个字段都不改**
      const filter = {
        saveId: sid,
        'basis.beadId': b.beadId,
        'basis.scheduleId': b.scheduleId,
        'target.type': tType,
        'target.id': tId
      };
      const upRes = await models.Action.updateOne(filter, { $setOnInsert: doc }, { upsert: true });
      result.created = Number((upRes && upRes.upsertedCount) || 0) === 1;
      result.action = await models.Action.findOne(filter).lean();

      try {
        probe('行动域-写口', `角色=${oid} 行动id=${doc.actionId} 种类=${k} 目标=${tType}:${tId} `
          + `依据=${basisLabel(b)} 计划辰=${planned == null ? '-' : planned} 到达辰=${arrive == null ? '-' : arrive} `
          + `结果=${result.created ? '新建' : '已存在(幂等)'}`);
      } catch (_) { /* 埋点静默 */ }
      return result;
    } catch (e) {
      Logger.warn(`${LOG_PREFIX} 行动写入失败（不阻塞：本批生产链零调用）:`, e && e.message ? e.message : String(e));
      result.reason = 'error';
      try {
        probe('行动域-写口', `角色=${ownerId || '-'} 结果=失败 原因=${String((e && e.message) || e).slice(0, 60)}`);
      } catch (_) { /* 埋点静默 */ }
      return result;
    }
  }
}

// ══════════════════════════════════════════════════════════════════════
// 四 辰结算器（**纯函数**·令 P0-4）
// ══════════════════════════════════════════════════════════════════════

/**
 * 辰结算器（**纯函数**：无 IO、无 `Date.now`、无 `Math.random`、**不改入参**）
 *
 * 输入态 → 输出「本辰应到状态」：待行/在途/已到/在场（+ 终态保持），**不写库**。
 * ★本函数是**唯一结算点**的算法本体；影子期只把结果打探针（`shadowSettle`），P2 才真接状态机写回。
 * ★到达判定不在本函数内做：位置权威（实到）属读口，由 `shadowSettle` 用同一口径取——
 *   纯函数只算「按时辰刻度应当是什么状态」，避免"算法里塞读库"。
 *
 * @param {Object} p
 * @param {Object} p.gameTime - 游戏时间（辰序数由 chenIndex 派生）
 * @param {Array<Object>} p.actions - 进行中行动（lean 文档即可）
 * @param {String} [p.playerSceneId] - ★P5：玩家当前场景（`worldState.currentLocation`；上层**一次批量读**后传入）
 *   —— 只用于 `player_left` 判据；缺省 `''` ⇒ **不判**（影子路径/纯函数锚不受影响）
 * @param {Number} [p.stayChen] - ★P5：停留辰数（缺省 `STAY_CHEN`）
 * @returns {{transitions:Array<Object>, errors:Array<Object>}} 确定性输出（顺序 = 入参顺序）
 */
function settleActions({ gameTime, actions, playerSceneId = '', stayChen = STAY_CHEN } = {}) {
  const transitions = [];
  const errors = [];
  const nowChen = chenIndex(gameTime);
  if (nowChen == null) {
    errors.push({ code: 'no_gameTime', message: '缺 gameTime ⇒ 无法结算（不猜时辰）' });
    return { transitions, errors };
  }
  const list = Array.isArray(actions) ? actions : [];
  for (const action of list) {
    if (!action || typeof action !== 'object') {
      errors.push({ code: 'bad_action', message: '条目非对象' });
      continue;
    }
    const actionId = String(action.actionId || '');
    if (!actionId) { errors.push({ code: 'no_actionId', message: '缺 actionId' }); continue; }
    const from = String(action.status || '');
    if (!STATUS_VALUES.includes(from)) {
      errors.push({ code: 'bad_status', actionId, message: `未知状态 ${from}` });
      continue;
    }
    const expected = expectedOf(action.target);
    if (!TARGET_TYPES.includes(expected.type) || !expected.id) {
      errors.push({ code: 'bad_target', actionId, message: '目标缺 type/id' });
      continue;
    }
    const plannedChen = action.plannedChen == null ? null : Number(action.plannedChen);
    const arriveChen = action.arriveChen == null ? null : Number(action.arriveChen);
    if (plannedChen != null && !Number.isFinite(plannedChen)) {
      errors.push({ code: 'bad_plannedChen', actionId, message: '计划辰非数值' });
      continue;
    }
    if (arriveChen != null && !Number.isFinite(arriveChen)) {
      errors.push({ code: 'bad_arriveChen', actionId, message: '到达辰非数值' });
      continue;
    }
    const { to, reason } = nextStatusOf({
      from, nowChen, plannedChen, arriveChen,
      // ★P5 C-1：`player_left` 判据的两个入参（只读已存字段：到达快照 + 玩家当前场景）
      arrivedSceneId: String((action.metadata && action.metadata.arrivedSceneId) || ''),
      playerSceneId: String(playerSceneId || ''),
      // ★S5B 件F（甲）：**每条行动自带停留刻度**（决断 scope 派生·缺 ⇒ 全局缺省）
      stayChen: (action.metadata && Number.isFinite(Number(action.metadata.stayChen)) && action.metadata.stayChen != null)
        ? Number(action.metadata.stayChen)
        : stayChen
    });
    if (reason === 'no_scale') {
      // 无刻度不是"错"，但**必须可见**（不许静默当成"没事"）
      errors.push({ code: 'no_scale', actionId, message: '既无计划辰也无到达辰 ⇒ 状态不动' });
    }
    transitions.push({
      actionId,
      ownerId: String(action.ownerId || ''),
      kind: String(action.kind || ''),
      from,
      to,
      reason,
      plannedChen,
      arriveChen,
      nowChen,
      // ★P5：归途/归毕判据的两个读数（供探针与锚对账）
      arrivedSceneId: String((action.metadata && action.metadata.arrivedSceneId) || ''),
      playerSceneId: String(playerSceneId || ''),
      // 辰差：>0 = 已过到达辰几辰；<0 = 距到达辰还有几辰；null = 无到达辰
      deltaChen: arriveChen == null ? null : nowChen - arriveChen,
      expected
    });
  }
  return { transitions, errors };
}

// ══════════════════════════════════════════════════════════════════════
// 五 影子结算（令 P1-1：**只打探针、零写库、零 return 变更**）
// ══════════════════════════════════════════════════════════════════════

/**
 * 读「在场」位置（**只读**·位置权威同一口径）：
 *   ① 位移层 `resolveRuntimeLocation`（同行/决断位移·含到达门）
 *   ② 在场层 `data.characterStates[cid].presenceScene`（M18 人锚·每辰呼吸写）
 * ★两级都是**既有权威字段**，按"同场景"判等 ⇒ 不新造距离/相邻概念（定音②）。
 * @returns {{sceneId:String, via:String}}
 */
function readPresenceScene(saveData, characterId, gameTime) {
  const cid = String(characterId || '');
  if (!cid) return { sceneId: '', via: '无角色' };
  try {
    const disp = resolveRuntimeLocation({ saveData, characterId: cid, gameTime });
    if (disp) return { sceneId: String(disp), via: '位移' };
  } catch (_) { /* 读口异常降级到在场层（不阻塞影子） */ }
  const ps = saveData && saveData.characterStates && saveData.characterStates[cid]
    ? saveData.characterStates[cid].presenceScene
    : '';
  if (ps) return { sceneId: String(ps), via: '人锚' };
  return { sceneId: '', via: '未知' };
}

/**
 * 影子结算（时推进内**唯一**埋点调用；令 P1-1）
 *
 * 读 `listActive` → `settleActions` → 用位置权威读口取「实到」⇒ 只打探针：
 *   `行动域-影子 角色=… 状态=… 计划辰=… 应到=… 实到=… 差=…`
 * ★**零写库**（只有 find/select/lean 读）·★**零 return 变更**（返回摘要仅供测试/dev 观察，advance 忽略它）
 * ★非阻塞：本函数自己吞掉一切异常，调用点另有一层 try/catch（双保险·永不拖垮推进）。
 *
 * @param {Object} p
 * @param {String} p.saveId
 * @param {Object} p.gameTime
 * @returns {Promise<{saveId:String|null, nowChen:Number|null, active:Number, settled:Number, errors:Number}>}
 */
async function shadowSettle({ saveId, gameTime } = {}) {
  const summary = { saveId: saveId ? String(saveId) : null, nowChen: null, active: 0, settled: 0, errors: 0 };
  try {
    const sid = summary.saveId;
    if (!sid) return summary;
    summary.nowChen = chenIndex(gameTime);
    if (summary.nowChen == null) return summary;          // 无游戏时间 ⇒ 不结算（不猜）

    const actions = await ActionQueryService.listActive({ saveId: sid });
    summary.active = actions.length;
    // ★生产常态：`actions` 为空（本批无人写行动）⇒ 到此为止，**零额外读库**
    if (!actions.length) return summary;

    const { transitions, errors } = settleActions({ gameTime, actions });
    summary.errors = errors.length;

    // ── 只读：一次收窄读（位移层 + 在场层两个容器；不整档读）
    let saveData = null;
    try {
      const doc = await models.UserSave.findById(sid)
        .select('data.worldState.runtimeState.characterStates data.characterStates')
        .lean();
      saveData = (doc && doc.data) || null;
    } catch (readErr) {
      Logger.warn(`${LOG_PREFIX} 影子读档失败（降级：实到记未知）:`, readErr && readErr.message ? readErr.message : String(readErr));
    }

    // ── 只读：角色名一次取齐（仅当真有行动时才发生；取不到 ⇒ 探针退化为 id，不静默）
    const nameOf = {};
    try {
      const ids = Array.from(new Set(transitions.map(t => t.ownerId).filter(Boolean)));
      if (ids.length) {
        const chars = await models.Character.find({ _id: { $in: ids } }).select('name').lean();
        for (const c of chars) nameOf[String(c._id)] = c.name || '';
      }
    } catch (_) { /* 名字取不到不影响对账（用 id） */ }

    for (const t of transitions) {
      // 应到：场景目标 ⇒ target.id；人目标 ⇒ 该人此刻应在的场景（同一位置权威口径）
      const expectedScene = t.expected.type === 'scene'
        ? t.expected.sceneId
        : readPresenceScene(saveData, t.expected.id, gameTime).sceneId;
      const actual = readPresenceScene(saveData, t.ownerId, gameTime);
      // 差：0=已在应到场景；1=不在；?=任一侧未知（未知必须可见，不许记 0）
      const diff = (!expectedScene || !actual.sceneId) ? '?' : (expectedScene === actual.sceneId ? '0' : '1');
      try {
        probe('行动域-影子', `角色=${nameOf[t.ownerId] || t.ownerId} 状态=${t.to} `
          + `计划辰=${t.plannedChen == null ? '-' : t.plannedChen} `
          + `应到=${expectedScene || '-'} 实到=${actual.sceneId || '-'} 差=${diff}`);
      } catch (_) { /* 埋点静默 */ }
    }
    summary.settled = transitions.length;
    return summary;
  } catch (e) {
    // ★影子永不抛：这里是第一层保险，调用点 timeEngine 还有一层 try/catch
    try { Logger.warn(`${LOG_PREFIX} 影子结算异常（静默·不阻塞推进）:`, e && e.message ? e.message : String(e)); } catch (_) { /* 静默 */ }
    return summary;
  }
}

// ══════════════════════════════════════════════════════════════════════
// 六 双写（P2-1/P2-2：决断 → 影子行动 · **纯函数 + 只记探针**）
// ══════════════════════════════════════════════════════════════════════

/**
 * ★「动身承诺」的机械判据（正则·纯文本）——
 *   ★本批**只用于**「承诺未落」**只记探针**（令 §二 P2-2；§五-2 的"不解析自由文本"例外仅此一处）。
 *   三条动身语义（任一命中即"像承诺"）：
 *     ① 我 + (得/要/会/将/便/就/这就/立刻/即刻/马上/想) + (去/来/赶/奔/赴/往/动身/起身) —— "我去寻你"/"我就去"
 *     ② (去/来/赶/奔/赴/往) …≤10字 (寻/找) (你/他/她/您)                            —— "来寻你"/"去府衙找你"
 *     ③ (等/待)我 … (去/来/寻/找/过/见)                                            —— "等我来寻你"
 *   ★否定守卫：紧邻动身动词的否定（不去/别来/莫寻…）⇒ **不算承诺**（保守取舍：宁可少记，不误报）。
 */
const MOVE_PROMISE_RES = [
  /我(?:们)?(?:得|要|会|将|便|就|这就|立刻|即刻|马上|想)?(?:去|来|赶|奔|赴|往|动身|起身)/,
  /(?:去|来|赶|奔|赴|往)[^。！？]{0,10}(?:寻|找)(?:你|他|她|您)/,
  /(?:等|待)我[^。！？]{0,8}(?:去|来|寻|找|过|见)/
];
const MOVE_NEGATED_RE = /(?:不|别|莫|勿|没)[^。！？]{0,2}(?:去|来|寻|找|赴|往)/;
/** 过去时（"去过/来过"）不是承诺 —— 只记探针时**少误报**比多记重要 */
const MOVE_PAST_RE = /(?:去|来|赴)过/;

/**
 * 在 `send` 里找**第一句**"动身承诺"（纯函数·无 IO）
 * @param {Array<Object|String>|Object|String} sendContents - 决断的 `send`（对象取 `.content`）或纯字符串
 * @returns {String|null} 命中的原句；无 ⇒ `null`
 */
function findMovePromise(sendContents) {
  const list = Array.isArray(sendContents)
    ? sendContents
    : (sendContents == null ? [] : [sendContents]);
  for (const item of list) {
    const raw = typeof item === 'string' ? item : String((item && item.content) || '');
    const sentence = raw.trim();
    if (!sentence) continue;
    const compact = sentence.replace(/\s+/g, '');
    if (!MOVE_PROMISE_RES.some((re) => re.test(compact))) continue;
    if (MOVE_NEGATED_RE.test(compact)) continue;
    if (MOVE_PAST_RE.test(compact)) continue;
    return sentence;
  }
  return null;
}

/** 是否"像要动身"（J1d；仅布尔，供探针与测试） */
function promiseLooksLikeMove(sendContents) {
  return findMovePromise(sendContents) != null;
}

/**
 * ★影子行动 payload 构造（**纯函数**·令 §二 P2-1）——
 *   · 无 `action` / `action` 非对象 ⇒ `null`（只说话，不落）
 *   · `action` 非 `seek → character:player` ⇒ `null` + 探针 `行动域-意图-无效`（★只探针，不报错）
 *   · `hours` 空 ⇒ `null`（令 §一 铁律3："hours 空 ⇒ 不算动身"）
 *   · 合法 ⇒ payload（`saveId`/`ownerId` 由调用方补 —— 本函数不猜档、不猜人）
 * ★不改入参；无 `Date.now`/`Math.random`（同输入必逐字同输出）。
 * @param {Object} p
 * @param {Object} p.decision - 决断（含 `hours` / `action`）
 * @param {String} [p.beadId] - 依据珠（basis 的一半）
 * @param {String} [p.scheduleId] - 落档 id（basis 的另一半）
 * @param {String} [p.playerSceneId] - 玩家当时场景（只记 metadata，供对账）
 * @param {String} [p.herSceneId] - 她**当时所在场景**（位置权威·甲案 A 的判据；缺 ⇒ 不 clamp）
 * @param {Number} [p.nowChen] - 当前辰序数（`chenIndex(gameTime)`；缺 ⇒ 不 clamp）
 * @param {String} [p.ownerId] - 行动者（调用方补；缺 ⇒ ''，由 `createAction` 调用时覆盖）
 * @returns {Object|null}
 */
function buildShadowAction({ decision, beadId, scheduleId, playerSceneId, ownerId = '', herSceneId = '', nowChen = null, nowHour = null, moveCost = null } = {}) {
  const dec = (decision && typeof decision === 'object') ? decision : {};
  const rawHours = Array.isArray(dec.hours) ? dec.hours : [];
  const act = dec.action;
  if (!act || typeof act !== 'object') return null;
  const kind = String(act.kind || '');
  const target = (act.target && typeof act.target === 'object') ? act.target : {};
  const type = String(target.type || '');
  const id = String(target.id || '');
  // ★★F-22：放行 goto + scene（去某地）；seek + character:player 旧形不变。
  const isSeekPlayer = (kind === 'seek' && type === 'character' && id === 'player');
  const isGotoScene = (kind === 'goto' && type === 'scene' && !!id);
  if (!isSeekPlayer && !isGotoScene) {
    try {
      probe('行动域-意图-无效', `理由=kind=${kind || '-'} target=${type || '-'}:${id || '-'} `
        + '来源=buildShadowAction 处置=不落(只探针)');
    } catch (_) { /* 埋点静默 */ }
    return null;
  }
  const hours = rawHours.map(Number).filter((h) => Number.isFinite(h));
  if (!hours.length) return null;                       // hours 空 ⇒ 不算动身（铁律3）
  const basis = normalizeBasis({ beadId, scheduleId });
  if (!basis) return null;                              // 无依据 ⇒ 不落（否则幂等键退化）
  const her = String(herSceneId || '').trim();
  const tgt = String(playerSceneId || '').trim();
  const hasNow = nowChen != null && Number.isFinite(Number(nowChen));
  const nowN = hasNow ? Number(nowChen) : null;
  const hasHour = nowHour != null && Number.isFinite(Number(nowHour));
  const nowH = hasHour ? Number(nowHour) : null;
  const cost = (moveCost != null && Number.isFinite(Number(moveCost))) ? Number(moveCost) : null;   // ★null 不许被 Number(null)=0 混作'0 辰路程'
  let planned = Math.min(...hours);                      // ★旧语义：hours 当刻度原样存（无 nowChen/nowHour 时）
  let arrive = planned;
  let hoursToChen = 0;                                   // 0=旧语义（未换算）·1=已换算成绝对辰序
  if (hasNow && hasHour) {
    // ★★TD-20261124-NPCTRAVEL-S2b 件D（乙案·行动域同口径）：**路程未知且非同一场景 ⇒ 不落行动**。
    //   病：`cost == null` 时 `arrive = planned`（当零路程）⇒ 跨域（12 辰）也一辰到 = 瞬移。
    //   药：不知道多远就不假装动身（只留痕）；她下次位置可读/拓扑可用时再走。
    if (cost == null && her !== tgt) {
      try {
        probe('行动域-路程未知',
          `不落（乙案）角色=${String(ownerId || '-')} 目标=${tgt || '-'} 当前=${her || '-'} `
          + `当前辰=${nowN}（不猜距离 ⇒ 这辰不动身）`);
      } catch (_) { /* 埋点静默 */ }
      return null;
    }
    // ★★TD-20261124-NPCTRAVEL 第0步（雷 2026-11-24 定音 Q1）：**hours = 启程辰**（0-11）⇒ 换算成**绝对辰序**；
    //   `hour < nowHour` ⇒ 次日（+12）。这一步治的是"hour 7 被当成绝对辰序 5486396019"——`now>=arrive` 恒真的病。
    const h0 = Math.min(...hours);
    planned = nowN - nowH + h0 + (h0 < nowH ? HOURS_PER_DAY : 0);
    // ★★第1步（定音 Q2）：**到达 = 启程 + 路程**（`resolveMoveCost` 四档 0/1/12/360）；路程不可判定 ⇒ 不猜（arrive=planned）。
    arrive = cost == null ? planned : planned + Math.max(0, cost);
    // ★甲案口径兜底：跨场景时到达**不得早于次辰**（同场景仍可即刻）
    if (her && tgt && her !== tgt && arrive <= nowN) arrive = nowN + 1;
    hoursToChen = 1;
    try {
      probe('行动域-到达门',
        `启程=${planned} 路程=${cost == null ? '未知' : cost} 到达=${arrive}（当前辰=${nowN} 当前时=${nowH} `
        + `目标=${tgt || '-'} 当前=${her || '-'}）`);
    } catch (_) { /* 埋点静默 */ }
  }
  return {
    ownerId: String(ownerId || ''),
    // ★★F-22：kind/target **照她给的那一形**（`seek:player` 或 `goto:scene`），不再硬编码 seek。
    kind,
    target: { type, id },
    basis,
    plannedChen: planned,
    arriveChen: arrive,
    metadata: {
      phase: 'P2-shadow',
      decisionHours: hours.slice(),
      playerSceneId: tgt,
      source: 'decision',
      // ★新键**只在有值时出现**（老调用方/老锚的 metadata 形状逐字不变——J1a-1 对拍钉着）
      ...(her ? { herSceneId: her } : {}),
      ...(hasNow ? { nowChen: nowN } : {}),
      ...(hasHour ? { nowHour: nowH } : {}),
      ...(hoursToChen ? { hoursToChen } : {}),
      ...(cost == null ? {} : { moveCost: cost }),
      // ★S5B 件F（甲）：**停留刻度从决断 scope 派生**（event=3 / permanent=12；`chen` 与未给 ⇒ **不写键**，
      //   走全局缺省 1 ⇒ 老锚的 metadata 形状**逐字不变**（J1a-1 对拍钉着））
      ...(decision && decision.scope && STAY_CHEN_BY_SCOPE[String(decision.scope)] != null
        && stayChenFromScope(decision.scope) !== STAY_CHEN
        ? { stayChen: stayChenFromScope(decision.scope) }
        : {})
    }
  };
}

/**
 * 承诺未落探针（令 §二 P2-2）——`send` 像要动身 **但** 没给 `action` ⇒
 *   `行动域-承诺未落 角色=… 依据珠=… 句=…`（**只记不落**）
 * @returns {Boolean} 是否打了这条针
 */
function shadowPromiseProbe({ decision, characterName, beadId } = {}) {
  const dec = (decision && typeof decision === 'object') ? decision : {};
  if (dec.action) return false;                         // 有行动意图 ⇒ 不算"未落"
  const sentence = findMovePromise(dec.send);
  if (!sentence) return false;
  try {
    probe('行动域-承诺未落', `角色=${characterName || '-'} 依据珠=${beadId || '-'} 句=${sentence}`);
  } catch (_) { /* 埋点静默 */ }
  return true;
}

// ══════════════════════════════════════════════════════════════════════
// 七 结算落地（TD-20261106-ACTION-DOMAIN-P3 §二 P3-4 / §三 P3-7~P3-9）
//
// 与 ③ `shadowSettle` 的分工（★一句话）：
//   · `shadowSettle` = **观测**（只读 + 探针 `行动域-影子`，零写库）——P3 起保留、调用点让位；
//   · `settleAndPersist` = **落地**（写 `actions` + 终局落行动珠）——★**仍只写 `actions` 与行动珠**，
//     `usersaves`/`characters`/`characterschedules` **一字不动**（令 §二 末）。
//
// 顺序（令 P3-4 逐条）：
//   ① `listActive` + `settleActions` 得 transitions（★另有 `listTerminalUnbeaded`：终态不复活 ⇒ 失败/取消
//      不经结算产出，必须单独取一次才能落"终局珠"，见 `actionQueryService.listTerminalUnbeaded` 头注）
//   ② 每条 transition 写 `actions`：`status`、`updatedAt`；转 `arrived` 时写 `metadata.arrivedSceneId`
//   ③ 到达 ⇒ 探针 `行动域-到达`；失败/取消 ⇒ 探针 `行动域-终局`
//   ④ 终局（arrived/failed/cancelled）落 **1 颗行动珠**（`eventType='action'`）+ `metadata.actionBeadId` 回写（幂等）
//   ⑤ 返回 `{ transitions, arrivals }`（+ 观测摘要）
// ══════════════════════════════════════════════════════════════════════

/** 行动珠的 `metadata.phase`（清理脚本 `action-p3-clean.js` 的判据；★P4 事 = 凝练/经历白名单，本批不碰） */
const ACTION_BEAD_PHASE = 'P3';
/** 行动珠 `entryId` 前缀（★确定性 = 同 action 只可能有一颗珠 ⇒ 库层幂等的第二道腿） */
const ACTION_BEAD_ENTRY_PREFIX = 'actbead_';
/** 行动珠 summary 上限（令 P3-8：≤40 字；与传音珠同一档口径） */
const ACTION_BEAD_SUMMARY_MAX = 40;

/** 收窄到 ≤40 字（★不静默改写语义：只压空白+截断，超长时截断） */
function clipSummary(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return s.length > ACTION_BEAD_SUMMARY_MAX ? s.slice(0, ACTION_BEAD_SUMMARY_MAX) : s;
}

/** 场景 slug 的末段（珠 summary 没名字时的兜底可读名；★不猜场景含义） */
function sceneTail(sceneId) {
  return String(sceneId || '').split('/').filter(Boolean).pop() || '';
}

/**
 * 到达场景解析（P3-4 ②）：
 *   · 目标为 `scene` ⇒ 该场景（`target.id`，与 `expectedOf` 同一来源）；
 *   · 目标为 `character:player` ⇒ **玩家当前场景**（`data.worldState.currentLocation`，读一次批量给）；
 *   · 目标为其它角色 ⇒ **同一位置权威口径**（`readPresenceScene`：位移 → 人锚），不新造判定；
 *   · 解析不到 ⇒ `''`（★不猜；调用方打探针留痕）
 */
/**
 * ★★TD-20261124-NPCTRAVEL-S5 件③（抵达补全·2026-11-24 21:1x 并入）
 *
 * 启程时已落 1 颗行程珠（`beadType='movement'`·`ownerType='character'`·`npcMovementMeta.actionId`）；
 * **到达那一刻把同一颗补全**（`arrivedChen` / `phase='arrived'` / `arrivedSceneId`），**不新落第二颗**。
 * · 幂等：`$set` 同样的值，重放无副作用；
 * · 找不到行程珠（例如玩家移动珠 / 该行动没落珠）⇒ 静默返回 false（不猜、不建）。
 * @returns {Promise<Boolean>} 是否补全到一颗
 */
async function completeTripBead({ saveId, actionId, arrivedChen = null, arrivedSceneId = '' }) {
  const aid = String(actionId || '');
  const sid = String(saveId || '');
  if (!aid || !sid) return false;
  try {
    // ★真机实读（9856 · 21:1x）：引擎会把 `npcMovementMeta` **整块覆盖**成它自己的形状
    //   （`{isDeviation, reason, scheduledLocation, lastLocation}`）⇒ 我们用 `npcMovementMeta.actionId` 找不到珠（0 命中）。
    //   可靠链接 = `clientRequestId = 'npc-action:<actionId>'`（引擎原样落库·真机见 `clientRequestId=npc-action:`）。
    const bead = await models.ChronicleV2.findOne({
      saveId: sid, beadType: 'movement', ownerType: 'character',
      $or: [{ clientRequestId: `npc-action:${aid}` }, { 'npcMovementMeta.actionId': aid }]
    }).select('_id').lean();
    if (!bead) return false;
    await models.ChronicleV2.updateOne({ _id: bead._id }, {
      $set: {
        'npcMovementMeta.arrivedChen': arrivedChen == null ? null : Number(arrivedChen),
        'npcMovementMeta.phase': 'arrived',
        ...(arrivedSceneId ? { 'npcMovementMeta.arrivedSceneId': String(arrivedSceneId) } : {})
      }
    });
    try {
      probe('行程-抵达', `行动id=${aid} 珠=${String(bead._id)} 到达辰=${arrivedChen == null ? '-' : arrivedChen} 场景=${arrivedSceneId || '-'}`);
    } catch (_) { /* 埋点静默 */ }
    return true;
  } catch (e) {
    try {
      probe('行程-抵达', `失败 行动id=${aid} 原因=${String((e && e.message) || e).slice(0, 80)}`);
    } catch (_) { /* 埋点静默 */ }
    return false;
  }
}

function resolveArrivedScene({ transition, saveData, playerSceneId, gameTime, snapshotSceneId = '' }) {
  const expected = (transition && transition.expected) || {};
  const type = String(expected.type || '');
  const id = String(expected.id || '');
  if (type === 'scene') return String(expected.sceneId || id || '').trim();
  if (!id) return '';
  // ★★真机血案（9856 · 20:48 · 林婉"瞬移"）：目标=玩家时，到达场景原先取**玩家此刻位置** ⇒
  //   她走了 12 辰（arrive=planned+12 正常），到达却落在"你现在的地方"；你在途中换场景，她就跟着漂移
  //   ⇒ 看起来像瞬移。改为**优先用决断时快照**（`metadata.playerSceneId`·创建行动那一刻的玩家所在）；
  //   快照缺 ⇒ 才退"此刻玩家位置"（旧行为）。
  if (id === 'player') return String(snapshotSceneId || playerSceneId || '').trim();
  return String(readPresenceScene(saveData, id, gameTime).sceneId || '').trim();
}

/** 目标可读名（珠 summary/flesh 用）：`target.name` → 场景名（查一次 Scene）→ 场景 slug 末段 → '目的地' */
async function targetLabelOf({ action, arrivedSceneId, gameId }) {
  const target = (action && action.target) || {};
  const named = String(target.name || '').trim();
  if (named) return named;
  const sceneId = String(arrivedSceneId || (target.type === 'scene' ? target.id : '') || '').trim();
  if (!sceneId) return '目的地';
  try {
    const scene = await models.Scene.findOne({ gameId, sceneId }).select('sceneName').lean();
    const nm = String((scene && scene.sceneName) || '').trim();
    if (nm) return nm;
  } catch (_) { /* 名字取不到 ⇒ 退 slug 末段（不阻塞落珠） */ }
  return sceneTail(sceneId) || '目的地';
}

/**
 * ★**行动珠落珠**（令 §三 P3-7~P3-9）—— 幂等两道腿：
 *   ① `actions.metadata.actionBeadId` 已有 ⇒ `结果=已存在`（**重放跳过**，不再查库写珠）；
 *   ② `entryId` 确定性（`actbead_<actionId>`）+ 库上 `entryId` 唯一 ⇒ 即便"上次落珠成功但回写失败"，
 *      重放也只会**补回写**、不会再落第二颗（先 `findOne({entryId})` 探测）。
 * ★走 `ChronicleV2.create`（**既有写口**·同 `messageBeadService`）而不走 `chronicleService.record`：
 *   后者会自动 `_scheduleCondensation` 入队 ⇒ 行动珠就"接进凝练"了，与令 §三 末**禁止项**冲突。
 * ★失败**静默**（只探针 + Logger.warn，绝不阻塞结算/推进）。
 * @returns {Promise<Boolean>} 是否**本次真落了珠**
 */
async function writeActionBead({ action, saveId, gameId, gameTime, arrivedSceneId, outcome }) {
  const actionId = String((action && action.actionId) || '');
  try {
    if (!actionId) return false;
    if (!gameId) {                                     // 珠模型 gameId 必填 ⇒ 缺则落不了（留痕，不猜）
      probe('行动域-珠', `行动id=${actionId} 结果=跳过 原因=缺 gameId`);
      return false;
    }
    const known = action && action.metadata && action.metadata.actionBeadId
      ? String(action.metadata.actionBeadId) : '';
    if (known) {
      probe('行动域-珠', `行动id=${actionId} 结果=已存在`);
      return false;
    }
    const entryId = `${ACTION_BEAD_ENTRY_PREFIX}${actionId}`;
    const dup = await models.ChronicleV2.findOne({ entryId }).select('entryId').lean();
    if (dup) {
      // ★上次"落珠成功、回写失败"⇒ 只补回写（不许落第二颗）
      await models.Action.updateOne({ saveId, actionId }, { $set: { 'metadata.actionBeadId': entryId } });
      probe('行动域-珠', `行动id=${actionId} 结果=已存在`);
      return false;
    }
    const sold = String(outcome || '');
    const isArrival = sold === STATUS.ARRIVED || sold === STATUS.PRESENT;
    const target = (action && action.target) || {};
    const label = await targetLabelOf({ action, arrivedSceneId, gameId });
    const reasonParts = [
      String((action && action.receipt && action.receipt.text) || '').trim(),
      String((action && action.receipt && action.receipt.code) || '').trim()
    ].filter(Boolean);
    const reason = reasonParts.length ? reasonParts.join('/') : (sold || '未成行');
    // ★★TD-20261106-ACTDOM-P6 B-1（雷 2026-11-06 19:55 定音·缺陷 BUG-20261106-ACTDOM-ACTION-COGNITION 修法 2）：
    //   **行动珠带来意** —— 目标为 `character:player`（她为寻你而来）时，summary 记"（为寻你）"、flesh 补一句。
    //   ★不改 `targetLabelOf` 的取法（label 仍是"场景名"）；★`scene`/其它人目标**逐字不变**（对拍锚 P6-4）。
    //   ★只影响**本批之后的新珠**：旧珠不回填（B-3）。
    const wantsPlayer = String(target.type || '') === 'character' && String(target.id || '') === 'player';
    const summary = isArrival
      ? clipSummary(wantsPlayer ? `她到了：${label}（为寻你）` : `她到了：${label}`)
      : clipSummary(`她未能成行：${reason}`);
    const flesh = isArrival
      ? (wantsPlayer
        ? `她走到了「${label}」。为寻你而来。`
        : `她走到了「${label}」。`)
      : `她没能走到「${label}」：${reason}。`;
    await models.ChronicleV2.create({
      entryId,
      gameId,
      saveId,
      ownerType: 'character',
      ownerId: String((action && action.ownerId) || ''),
      eventType: 'action',
      summary,
      flesh,
      source: 'system',
      // 当前 gameTime（★同 `messageBeadService` 的写法：只落时空刻度，不另立时钟）
      spacetime: {
        year: gameTime && gameTime.year != null ? gameTime.year : 1,
        month: gameTime && gameTime.month != null ? gameTime.month : 1,
        day: gameTime && gameTime.day != null ? gameTime.day : 1,
        hour: gameTime && gameTime.hour != null ? gameTime.hour : 0
      },
      metadata: {
        actionId,
        kind: String((action && action.kind) || ''),
        target: {
          type: String(target.type || ''),
          id: String(target.id || ''),
          name: String(target.name || '')
        },
        ...(arrivedSceneId ? { arrivedSceneId } : {}),
        phase: ACTION_BEAD_PHASE
      }
    });
    // ★幂等键回写（同 `saveId`+`actionId` 定位到那一条行动；`updatedAt` 由框架维护）
    await models.Action.updateOne({ saveId, actionId }, { $set: { 'metadata.actionBeadId': entryId } });
    probe('行动域-珠', `行动id=${actionId} 结果=落珠`);
    return true;
  } catch (e) {
    try {
      Logger.warn(`${LOG_PREFIX} 行动珠落珠失败（静默·不影响结算）:`, e && e.message ? e.message : String(e));
      probe('行动域-珠', `行动id=${actionId || '-'} 结果=失败 原因=${String((e && e.message) || e).slice(0, 60)}`);
    } catch (_) { /* 埋点静默 */ }
    return false;
  }
}

/**
 * ★★TD-20261124-NPCTRAVEL-S3（雷定音 Q6~Q8）· **扑空「空等」经历珠**（规则生成·不经 AI）
 *
 *   · 只在 `player_left`（她到了、人不在）时由 `settleAndPersist` 调；`stay_expired` **不落**。
 *   · 落**她**名下（`ownerType='character'`）；`entryId` 确定性 ⇒ **幂等**（同行动同辰重放不重复）。
 *   · **独立于传音**：本函数不触发任何决断/传音。
 *   · 走 `ChronicleV2` 直接 upsert（**不经** `chronicleService.record` ⇒ 不入凝练队列·与行动珠同例）。
 *   · 失败静默（探针 + Logger.warn），绝不阻塞结算。
 *   · ★★TD-20261125-GUANWAI-G1C2B（件②）：**可选 `intendedLine`**（该死话）随珠铸下——
 *     她在决断里被闸拒、没送出去的那句话（`action.metadata.intendedLine`）不再丢：
 *     写进空等珠 `metadata.intendedLine`（`metadata` 为 Mixed ⇒ **零 schema 新增**），
 *     summary 末尾补「（话没说出口）」；无话 ⇒ **不写该键**（阴性形状逐字不变）。
 *     ★针：`扑空-铸话 角色= 行动id= 结果=写入|跳过 因=`。
 * @returns {Promise<Boolean>} 本次是否**新落**一颗
 */
async function writeEmptyWaitBead({
  saveId, gameId, gameTime, actionId, ownerId, arrivedSceneId = '', chen = null,
  intendedLine = ''
}) {
  const aid = String(actionId || '');
  try {
    if (!aid || !ownerId) return false;
    if (!gameId) {
      probe('空等-落珠', `行动id=${aid} 结果=跳过 原因=缺 gameId`);
      probe('扑空-铸话', `角色=${ownerId || '-'} 行动id=${aid} 结果=跳过 因=缺gameId`);
      return false;
    }
    // ★C2b 件②：只存**这一句**（上游 `decisionAutoWire` 已截 ≤120 字；此处只 trim，不二次改写内容）
    const line = String(intendedLine == null ? '' : intendedLine).trim();
    const entryId = `emptywait_${aid}_${chen == null ? '-' : chen}`;
    const doc = {
      entryId,
      gameId,
      saveId,
      ownerType: 'character',
      ownerId: String(ownerId),
      eventType: 'experience',
      source: 'system',
      // ★C2b 件②：有「没说出口的话」才附尾注（无话 ⇒ summary 与 S3 逐字一致）
      summary: '我来寻他，他不在。',
      flesh: '',
      spacetime: {
        year: gameTime && gameTime.year != null ? gameTime.year : 1,
        month: gameTime && gameTime.month != null ? gameTime.month : 1,
        day: gameTime && gameTime.day != null ? gameTime.day : 1,
        hour: gameTime && gameTime.hour != null ? gameTime.hour : 0
      },
      metadata: {
        phase: 'empty_wait',
        actionId: aid,
        // ★有值才落键（`metadata` Mixed ⇒ 零 schema；无话 ⇒ 无此键，供 T 阴性对照）
        ...(line ? { intendedLine: line } : {}),
        ...(arrivedSceneId ? { arrivedSceneId: String(arrivedSceneId) } : {})
      }
    };
    // ★C2b 件②：有「没说出口的话」⇒ summary 末尾附尾注（无话 ⇒ 逐字不变·S3 既有形状不回归）
    if (line) doc.summary = `${doc.summary}（话没说出口）`;
    const res = await models.ChronicleV2.updateOne(
      { entryId, gameId, saveId },
      { $setOnInsert: doc },
      { upsert: true }
    );
    const created = Number((res && (res.upsertedCount || (res.upsertedId ? 1 : 0))) || 0) === 1;
    try {
      probe('空等-落珠',
        `角色=${ownerId} 行动id=${aid} 场景=${arrivedSceneId || '-'} 辰=${chen == null ? '-' : chen} 结果=${created ? '落珠' : '已存在'}`);
    } catch (_) { /* 埋点静默 */ }
    try {
      // ★C2b 件② 针：写入=本次真铸下那句话；跳过=无话 / 已存在（幂等）——两态都不静默
      if (!line) probe('扑空-铸话', `角色=${ownerId} 行动id=${aid} 结果=跳过 因=无话`);
      else probe('扑空-铸话', `角色=${ownerId} 行动id=${aid} 结果=${created ? '写入' : '跳过'} 因=${created ? '-' : '已存在'}`);
    } catch (_) { /* 埋点静默 */ }
    return created;
  } catch (e) {
    try {
      Logger.warn(`${LOG_PREFIX} 空等珠落珠失败（静默·不影响结算）:`, e && e.message ? e.message : String(e));
      probe('空等-落珠', `行动id=${aid || '-'} 结果=失败 原因=${String((e && e.message) || e).slice(0, 60)}`);
      probe('扑空-铸话', `角色=${ownerId || '-'} 行动id=${aid || '-'} 结果=跳过 因=失败`);
    } catch (_) { /* 埋点静默 */ }
    return false;
  }
}

/**
 * ★★TD-20261125-GUANWAI-G1C2A（甲-1 · 件②）：**到达当面说**
 *
 * 病（F-32）：对话珠唯一写口 `openDialogue` 形状先天"玩家开场"（summary 用 `userMessage`、
 *   `source:'player'`）⇒ 把「她想说的话」塞进玩家链 = **角色反转**；而她的 `send[]` 被闸拒即丢。
 * 药（甲-1）：件① 已把被拒的那句留在 `action.metadata.intendedLine`；她**到达同场**时用它开一颗
 *   **她先开口**的对话珠（`openDialogue({initiator:'character', line})`）。
 *
 * ★四个条件（令 §二·件②，缺一不开口）：
 *   ① `target=character:player`（她来找你）**且玩家此刻同场**（到达场景 === 玩家当前场景）；
 *   ② 该行动 `metadata.intendedLine` 非空（**无话不开口**）；
 *   ③ 本辰**尚无**她↔玩家的对话珠（幂等；★G1C2A-REWORK 点③：**同档 open 共享珠（同场/同辰）**
 *      也算「已有珠」——否则同档同辰会叠出第 2 颗 open，另一颗成永不被封的孤儿）；
 *   ④ 该行动**不是复用**（无 `reissuedBasis`）。
 *   ★★G1C2B 件② 加**第五道（TTL）**：`nowChen − arriveChen <= ARRIVAL_LINE_TTL_CHEN(3)` 才开口；
 *     超期 ⇒ `因=过期`（话留在 `action.metadata.intendedLine`，扑空时归空等珠）。
 *     辰差只用 `chenIndex` 系（`transition.arriveChen` / `nowChen` 同一把尺），不引第二把时间尺。
 *
 * ★针（令逐字）：`到达-开口 角色= 场景= 结果=已开|跳过 因=不同场|已有珠|复用|无话|过期|异常`
 * ★永不抛（结算不许被"开口"拖垮）；失败留针 + Logger.warn（降级必留痕）。
 *
 * @returns {Promise<boolean>} 是否真开了一颗珠
 */
async function openArrivalLine({
  saveId, gameId, userId = '', gameTime, action = null, transition = null,
  arrivedSceneId = '', playerSceneId = '', nowChen = null, ownerId = ''
} = {}) {
  const charId = String(ownerId || '');
  const tgt = (action && action.target) || (transition && transition.expected) || {};
  // ★只在「她来找你」这一形上开口（goto:scene / 找别人 ⇒ 本件不管，也不留针）
  if (String(tgt.type || '') !== 'character' || String(tgt.id || '') !== 'player') return false;
  const scene = String(arrivedSceneId || '');
  const _probeOpen = (result, why) => {
    try {
      probe('到达-开口', `角色=${charId || '-'} 场景=${scene || '-'} 结果=${result} 因=${why}`);
    } catch (_) { /* 埋点静默 */ }
  };
  try {
    const line = String((action && action.metadata && action.metadata.intendedLine) || '').trim();
    // ★★G1C2B 件② TTL：到达辰取**行动自己的 `arriveChen`**（`settleActions` 同一读数；缺则退回行动文档）
    const arriveChen = (transition && transition.arriveChen != null)
      ? Number(transition.arriveChen)
      : ((action && action.arriveChen != null) ? Number(action.arriveChen) : null);
    const arrivedTooLongAgo = arriveChen != null && Number.isFinite(arriveChen) && nowChen != null
      && (Number(nowChen) - arriveChen) > ARRIVAL_LINE_TTL_CHEN;
    let why = '';
    if (!line) why = '无话';
    else if (!(scene && playerSceneId && scene === String(playerSceneId))) why = '不同场';
    else if (Array.isArray(action && action.metadata && action.metadata.reissuedBasis)
      && action.metadata.reissuedBasis.length > 0) why = '复用';
    // ★G1C2B 件②：逾期（>3 辰）⇒ 不开口；话**不从行动上抹掉**（她其后扑空 ⇒ writeEmptyWaitBead 铸下）
    else if (arrivedTooLongAgo) why = '过期';
      // ★P3 返工（2026-11-25）：**逾期同场不铸珠 ⇒ 话悬空**——行为不改（不铸假珠），
      //   但必须**可审计**：留一条痕，说明「这句说过的话此刻无主」，等她其后真扑空时随空等珠落地。
      try { require('../utils/probeLogger').probe('到达-开口-悬空', `角色=${ownerId || '-'} 场景=${scene || '-'} 字数=${line.length} 逾期辰=${nowChen == null || arriveChen == null ? '?' : (nowChen - arriveChen)} 处置=留待后扑空|作废待裁`); } catch (_) { /* 埋点静默 */ }
    if (!why && charId) {
      // ③-a 本辰已有她↔玩家的对话珠 ⇒ 幂等跳过（辰序走既有权威 `chenIndex`，不另造"同辰"判据）
      // ★F-42 P2b 窄核（P3 返工）：本查询是**存在性/幂等判定**（"本辰已有她↔玩家的对话珠 ⇒ 跳过"），
      //   不是正文消费。tainted 珠仍必须阻止同辰重开 openArrivalLine（否则玩家可感知重复开场）
      //   ⇒ **此处不加 tainted 过滤**；tainted 的内容消费过滤在 sceneDialogue/chronicleQuery 等读口。
      const herDialogueBeads = await models.ChronicleV2.find({
        gameId, saveId, eventType: 'dialogue', ownerType: 'character', ownerId: charId
      }).sort({ createdAt: -1 }).limit(50).select('spacetime').lean();
      if ((herDialogueBeads || []).some(b => chenIndex(b && b.spacetime) === nowChen)) why = '已有珠';
      // ③-b ★★G1C2A-REWORK（P3 打回·点③）：**同档 open 共享珠（同场/同辰）**同样算「已有珠」。
      //   · 病（上一轮）：只数**她名下**的角色珠 ⇒ 场里若已有一颗**没有她角色珠**的 open 共享珠
      //     （半截对话 / 上一轮的开场珠），本函数会再开一颗 ⇒ **同档同辰 2 颗 open**；
      //     而 `findOpenDialogueBeads` 只保留最后一颗共享珠 ⇒ 另一颗成**永不被封的孤儿**（账上永远"对话中"）。
      //   · 药：判据补"共享珠（ownerType='scene'）+ 未封 + 同场 + 同辰"——辰序仍走 `chenIndex`，不新造时钟。
      if (!why) {
        // ★F-42 P2b 窄核：同为**存在性/幂等判定** ⇒ 不加 tainted 过滤（见上方 ③-a 注释）。
        const openShared = await models.ChronicleV2.findOne({
          gameId,
          saveId,
          eventType: 'dialogue',
          ownerType: 'scene',
          'vrc.dialogue_meta.phase': { $ne: DIALOGUE_PHASE.CLOSED },
          sceneId: scene
        }).sort({ createdAt: -1 }).lean();
        if (openShared && chenIndex(openShared.spacetime) === nowChen) why = '已有珠';
      }
    }
    if (!why && !charId) why = '异常';
    if (why) { _probeOpen('跳过', why); return false; }

    // 她本人（`openDialogue` 要 presentCharacters ⇒ participants=[她] + 我们补的 'player'）
    const her = await models.Character.findById(charId).lean();
    if (!her) { _probeOpen('跳过', '异常'); return false; }
    const herName = String(her.name || '她');

    await require('./dialogueBeadService').openDialogue({
      gameId,
      saveId,
      userId: userId || null,
      // ★★G1C2A-REWORK（P3 打回·点④）：`spacetime` **必须带 `sceneId`**。
      //   她开场珠的「到达场」只在形参 `sceneId` 上，`spacetime` 若只带辰 ⇒
      //   `ChronicleQueryEngineV2.queryImmediate` 按 `spacetime.sceneId` **精确匹配**就命中不了
      //   （场景即时回忆读不到她刚说的那句）。⇒ 与顶层 `sceneId` 同源补进时空坐标。
      spacetime: { ...(gameTime || {}), sceneId: scene },
      sceneId: scene,
      presentCharacters: [her],
      // ★她先开口：`userMessage` 留空（玩家侧字段不许被塞）；她的话走 `line`
      userMessage: '',
      aiResponse: [{ type: herName, content: line }],
      speakers: [{ characterId: charId, name: herName }],
      initiator: 'character',
      line
    });
    _probeOpen('已开', '-');
    return true;
  } catch (e) {
    _probeOpen('跳过', '异常');
    try {
      Logger.warn(`${LOG_PREFIX} 到达-开口异常（不阻塞结算）:`, e && e.message ? e.message : String(e));
    } catch (_) { /* 静默 */ }
    return false;
  }
}

/**
 * ★★**结算落地**（令 §二 P3-4 / §三 P3-7~P3-9 + **P5 C-1/C-2/C-3**）—— 时推进里的**唯一**落地调用点（P3-5）。
 *
 * 只写 **`actions`** 与 **行动珠**（`chronicle-v2` 里 `eventType='action'`）；★**不写 save**。
 * 非阻塞：所有异常自吞（调用点 timeEngine 另有一层 try/catch·双保险·永拖不垮推进）。
 *
 * ★★P5 增量（「来，也要会去」）：
 *   · 结算前**多读一次玩家位置**（同一次收窄读，不额外查库）⇒ 供 `player_left` 判据；
 *   · 转 `returning`/`closed` ⇒ 探针 `行动域-归 角色=… 行动id=… 原因=…` + 摘要 `returns`；
 *   · `closed` **不写/不覆盖位置**（本函数从不写位置字段；到达快照保留作审计，读口按 {arrived,present} 覆盖）；
 *   · ★归途/归毕**不落珠**（她"到过"的痕已在到达那一辰落）；`closed` 也**不**补"未能成行"珠。
 *   · ★★G1C2A（件②）增量：**到达之后**若"她来找你 + 有话 + 同场 + 非复用 + 本辰无珠" ⇒ 调
 *     `openArrivalLine` 开一颗**她先开口**的对话珠（`source='character'`）——
 *     ★这是本函数**唯一**会写到 `actions`/行动珠之外的地方（对话珠 + 人锚·由 `openDialogue` 既有写口完成），
 *     仍不写 `characters`/`characterschedules`；失败静默只留针。
 *
 * @param {Object} p
 * @param {String} p.saveId
 * @param {Object} p.gameTime
 * @returns {Promise<{saveId:String|null, nowChen:Number|null, active:Number, settled:Number,
 *   transitions:Array, arrivals:Array, returns:Array, terminal:Number, beads:Number, errors:Number}>}
 */
async function settleAndPersist({ saveId, gameTime } = {}) {
  const summary = {
    saveId: saveId ? String(saveId) : null,
    nowChen: null,
    active: 0,
    settled: 0,
    transitions: [],
    arrivals: [],
    returns: [],                 // ★P5：归途/归毕（{actionId, ownerId, from, to, reason, chen}）
    terminal: 0,
    beads: 0,
    errors: 0
  };
  try {
    const sid = summary.saveId;
    if (!sid) return summary;
    summary.nowChen = chenIndex(gameTime);
    if (summary.nowChen == null) return summary;         // 无游戏时间 ⇒ 不结算（不猜时辰）

    // ── ① 取数：进行中（要结算）+ 终态待落珠（失败/取消也必须有痕·令 §三 P3-8）
    const [actions, terminalUnbeaded] = await Promise.all([
      ActionQueryService.listActive({ saveId: sid }),
      ActionQueryService.listTerminalUnbeaded({ saveId: sid })
    ]);
    summary.active = actions.length;
    summary.terminal = terminalUnbeaded.length;
    // ★生产常态：零行动 ⇒ 到此为止（**零额外读库**·不读档）
    if (!actions.length && !terminalUnbeaded.length) return summary;

    // ── 只读一次档：`gameId`（珠必填）+ 玩家当前场景（**P5 起也供 `player_left` 判据**）
    //    ★P5 顺序调整（C-1/C-2）：**结算前读**——`player_left` 判据要用玩家此刻场景；
    //      `gameId`/`arrivedSceneId` 解析仍同前。★仍是收窄 select（同 `shadowSettle` 的只读纪律：不整档读）。
    let saveDoc = null;
    try {
      saveDoc = await models.UserSave.findById(sid)
        .select('gameId userId data.worldState.currentLocation data.worldState.runtimeState.characterStates data.characterStates')
        .lean();
    } catch (readErr) {
      Logger.warn(`${LOG_PREFIX} 结算落地读档失败（降级：gameId/玩家场景记空）:`, readErr && readErr.message ? readErr.message : String(readErr));
    }
    const saveData = (saveDoc && saveDoc.data) || null;
    const gameId = String((saveDoc && saveDoc.gameId) || '');
    // ★G1C2A 件②：她先开口的对话珠要 `userId`（共享珠既有字段）——本函数此前不读它，故一并收窄带出
    const saveUserId = String((saveDoc && saveDoc.userId) || '');
    const playerSceneId = String(
      (saveData && saveData.worldState && saveData.worldState.currentLocation) || ''
    );

    const { transitions, errors } = settleActions({ gameTime, actions, playerSceneId });
    summary.transitions = transitions;
    summary.errors = errors.length;
    summary.settled = transitions.length;

    const byId = new Map(actions.map(a => [String(a.actionId), a]));

    // ── ②③ 写 actions + 到达/终局探针 + ④ 落珠
    for (const t of transitions) {
      const action = byId.get(String(t.actionId)) || null;
      // ★★P4 批期修正（P3 反核 Q1 · 2026-11-06）：「首达」可为 `present` ——
      //   `nextStatusOf` 在 `nowChen > arriveChen`（多辰 advance / 快进跨过到达辰）时**直接产 `present`**；
      //   原判定只认 `arrived` ⇒ 首达落 present 时不写 `arrivedSceneId`、不打到达探针、不落珠，
      //   且其后 `POST_ARRIVAL` 恒 hold ⇒ ★"她到了"在该路径**永远不可见**（P3 反核 Q1 实证）。
      //   ⇒ 修正：**首达（arrived 或 present）都算到达**；已到/在场之间的 hold 不算。
      const wasPostArrival = (t.from === STATUS.ARRIVED || t.from === STATUS.PRESENT);
      const isArrival = (t.to === STATUS.ARRIVED || t.to === STATUS.PRESENT) && !wasPostArrival;
      // ★★真机血案（9856 · 20:48 · 林婉"瞬移"）：到达场景**优先用决断时快照**（`metadata.playerSceneId`）。
      const _snapScene = String((action && action.metadata && action.metadata.playerSceneId) || '');
      const arrivedSceneId = isArrival
        ? resolveArrivedScene({ transition: t, saveData, playerSceneId, gameTime, snapshotSceneId: _snapScene })
        : '';
      if (isArrival && _snapScene && String(_snapScene) !== String(playerSceneId || '')) {
        try {
          probe('行动域-到达快照', `角色=${t.ownerId} 行动id=${t.actionId} 快照=${_snapScene} 当前=${playerSceneId || '-'} 处置=用快照（不跟人漂移）`);
        } catch (_) { /* 埋点静默 */ }
      }
      // ★S5 件③（抵达补全）：给**同一颗行程珠**补 arrivedChen/phase（不新落第二颗）
      if (isArrival && arrivedSceneId) {
        try {
          await completeTripBead({ saveId: sid, actionId: t.actionId, arrivedChen: summary.nowChen, arrivedSceneId });
        } catch (_) { /* 补全失败不阻塞结算 · completeTripBead 内已有针 */ }
      }
      const patch = { status: t.to, updatedAt: new Date() };
      if (arrivedSceneId) patch['metadata.arrivedSceneId'] = arrivedSceneId;
      try {
        await models.Action.updateOne({ saveId: sid, actionId: t.actionId }, { $set: patch });
      } catch (e) {
        summary.errors++;
        try {
          Logger.warn(`${LOG_PREFIX} 行动状态写回失败（不阻塞结算）:`, e && e.message ? e.message : String(e));
        } catch (_) { /* 静默 */ }
        continue;
      }
      if (!t.ownerId) continue;
      if (t.to === STATUS.RETURNING || t.to === STATUS.CLOSED) {
        // ★★P5 C-2：**归途/归毕探针**（令逐字 `行动域-归 角色=… 行动id=… 原因=…`）
        //   ★`closed` **不写/不覆盖位置**：本函数从不写位置字段（只写 `actions.status`）；
        //     `metadata.arrivedSceneId` 是**到达那一刻**的快照（审计用，保留不抹）——
        //     读口覆盖集是 `{arrived,present}` ⇒ 归途/归毕**自然回落日程**（C-3）。
        try {
          // ★WAVE3/P-7 丙（雷 2026-12-12「不改规矩，只加探针观察」）：
          //   在既有归途针上**加观测字段**（不改判据、不改 reason 词表）：
          //   `白跑=是` ⇔ `reason === 'player_left'`（她来了、他不在）；`当前辰=` 供与行动 `arriveChen` 对账。
          probe('行动域-归', `角色=${t.ownerId || '-'} 行动id=${t.actionId} 原因=${t.reason} `
            + `当前辰=${summary.nowChen == null ? '-' : summary.nowChen} 白跑=${t.reason === 'player_left' ? '是' : '否'}`);
        } catch (_) { /* 埋点静默 */ }
        summary.returns.push({
          actionId: t.actionId, ownerId: t.ownerId,
          from: t.from, to: t.to, reason: t.reason, chen: summary.nowChen
        });
        // ★★TD-20261124-NPCTRAVEL-S3（雷定音 Q6~Q8）：**扑空 ⇒ 落一颗"空等"经历珠**。
        //   · 只认 `reason === 'player_left'`（她来了、他不在）；`stay_expired` 不算（自己待够了）。
        //   · 落**她**名下（Q7）；与传音**独立**（Q8：本批不触发任何决断/传音）。
        //   · 规则生成·不经 AI；`entryId` 确定性 ⇒ 幂等；**不进凝练队列**（与行动珠同例·本批不改）。
        if (t.to === STATUS.RETURNING && t.reason === 'player_left') {
          const wroteEmpty = await writeEmptyWaitBead({
            saveId: sid, gameId, gameTime, actionId: t.actionId, ownerId: t.ownerId,
            arrivedSceneId: String((action && action.metadata && action.metadata.arrivedSceneId) || ''),
            chen: summary.nowChen,
            // ★G1C2B 件②：把「被闸拒、没说出口」的那句话随空等珠铸下（缺 ⇒ ''，形状不变）
            intendedLine: String((action && action.metadata && action.metadata.intendedLine) || '')
          });
          if (wroteEmpty) summary.beads++;
        }
        continue;                                  // 归途/归毕不是"到达"，不进到达/落珠支
      }
      if (isArrival) {
        if (!arrivedSceneId) {
          // ★不猜：解析不到到达场景必须可见（否则"她到了却没处可到"静默混过去）
          try {
            probe('行动域-到达', `角色=${t.ownerId} 行动id=${t.actionId} 场景=- 辰=${summary.nowChen}`
              + ' ★缺到达场景（目标为 player 但玩家位未知 / 非 player 人的位置权威取不到）');
          } catch (_) { /* 埋点静默 */ }
        } else {
          try {
            probe('行动域-到达', `角色=${t.ownerId} 行动id=${t.actionId} 场景=${arrivedSceneId} 辰=${summary.nowChen}`);
          } catch (_) { /* 埋点静默 */ }
        }
        summary.arrivals.push({
          actionId: t.actionId, ownerId: t.ownerId, sceneId: arrivedSceneId, chen: summary.nowChen
        });
        const wrote = await writeActionBead({
          action: {
            actionId: t.actionId, ownerId: t.ownerId, kind: t.kind,
            target: action ? action.target : t.expected,
            receipt: action ? action.receipt : null,
            metadata: action ? action.metadata : null
          },
          saveId: sid, gameId, gameTime, arrivedSceneId, outcome: t.to
        });
        if (wrote) summary.beads++;
        // ★★TD-20261125-GUANWAI-G1C2A（甲-1 · 件②）：**到达处理之后** ⇒ 当面说（件①留的话）
        //   四条件全在 `openArrivalLine` 内判（不同场/无话/复用/已有珠 ⇒ 只留针·不开口）；
        //   ★永不抛，也不改本函数既有的状态写回与摘要（开口是追加项）。
        await openArrivalLine({
          saveId: sid,
          gameId,
          userId: saveUserId,
          gameTime,
          action,
          transition: t,
          arrivedSceneId,
          playerSceneId,
          nowChen: summary.nowChen,
          ownerId: t.ownerId
        });
      } else if (t.to === STATUS.FAILED || t.to === STATUS.CANCELLED) {
        // ★结构性不可达（终态不复活 ⇒ 结算器不产终态）——保留分支以便将来终态由结算产出时同口径落痕
        try { probe('行动域-终局', `结果=${t.to} 行动id=${t.actionId} 角色=${t.ownerId}`); } catch (_) { /* 埋点静默 */ }
      }
    }

    // ── ④′ 终态补珠（failed/cancelled：`settleActions` 不产终态 ⇒ 单独补，否则 P3-8 在结构上不成立）
    for (const a of terminalUnbeaded) {
      if (!a || !a.actionId) continue;
      const sold = String(a.status || '');
      try {
        probe('行动域-终局', `结果=${sold} 行动id=${a.actionId} 角色=${a.ownerId || '-'}`);
      } catch (_) { /* 埋点静默 */ }
      const arrivedSceneId = String((a.metadata && a.metadata.arrivedSceneId) || '')
        || (a.target && a.target.type === 'scene' ? String(a.target.id || '') : '');
      const wrote = await writeActionBead({
        action: a, saveId: sid, gameId, gameTime, arrivedSceneId, outcome: sold
      });
      if (wrote) summary.beads++;
    }

    return summary;
  } catch (e) {
    // ★落地永不抛：这里是第一层保险，调用点 timeEngine 还有一层 try/catch
    try {
      Logger.warn(`${LOG_PREFIX} 结算落地异常（静默·不阻塞推进）:`, e && e.message ? e.message : String(e));
    } catch (_) { /* 静默 */ }
    return summary;
  }
}

module.exports = {
  ActionWriter,
  settleActions,
  shadowSettle,
  // ★P3 结算落地（写 actions + 终局行动珠；★不写 save）
  settleAndPersist,
  // ★P2 双写（纯函数 + 只记探针）
  buildShadowAction,
  promiseLooksLikeMove,
  findMovePromise,
  shadowPromiseProbe,
  // 词表/工具（供锚与 P2/P3/P5 复用：★单一来源，不在别处重写一份）
  KINDS,
  TARGET_TYPES,
  STATUS,
  STATUS_VALUES,
  ACTIVE_STATUS,
  TERMINAL_STATUS,
  // ★P5 在场期与归：停留辰数常量 + 状态机侧终态集合 + player_left 判据（纯函数·供锚直调）
  STAY_CHEN,
  STAY_CHEN_BY_SCOPE,
  stayChenFromScope,
  TERMINAL_FOR_MACHINE,
  playerLeftReason,
  ACTION_BEAD_PHASE,
  writeEmptyWaitBead,   // ★S3：扑空「空等」经历珠（供锚直调）
  openArrivalLine,      // ★G1C2A 件②：到达当面说（她先开口·供锚直调）
  ARRIVAL_LINE_TTL_CHEN, // ★G1C2B 件②：到达当面说的 TTL（3 辰·锚直读常量，不写死字面）
  completeTripBead,     // ★S5 件③：抵达补全（同一颗行程珠·幂等）
  normalizeBasis,
  makeActionId,
  nextStatusOf,
  expectedOf
};






