/**
 * pendingState — ★「待定态」时效的**唯一口径模块**（TD-20261023-INV-TURN · T2 / INV-4）
 *
 * ## 做什么
 *   把「待定/覆盖态」的时效三件事收在一处：**① 怎么算到期 ② 怎么判过期 ③ 谁是清除者**。
 *   今天三态各自为政（幕间在 `dialogueBeadService` 里手算、待定去向没有时效、末拍话没有时效），
 *   本模块只提供**纯判据/纯形状**（不查库、不写库）；清除动作仍只有一处
 *   `DialogueBeadService.sweepExpiredPending`（见 B3 单一清除者）。
 *
 * ## ★C-1 定案（雷 2026-10-23 · 甲·同辰不变量）落成本模块的口径
 *   - 辰源**唯一** = `characterPositionAuthority.chenIndex(gameTime)`（`:54-57`；本模块不自己算 chen）。
 *   - **有效 = `nowChen < expiresAtChen`**；`nowChen === expiresAtChen` 即**首次失效**。
 *   - `expiresAtChen = createdAtChen + 1`（普通待定态：本辰内有效、跨辰失效）。
 *   - ★**闭珠产生的待定态**（`pendingDestination`）：`closeDialogue` 的既有铁律是**必推进 1 辰**
 *     才返回 ⇒ 它从「推进后那一辰」起才可读，故 `createdAtChen = 闭珠辰 + 1`、
 *     `expiresAtChen = createdAtChen + 1 = 闭珠辰 + 2`（与幕间 `:1157-1159` 的 +2 同一理由）。
 *
 * ## ★历史数据口径（红线要求「必须给出选择并说明依据」）
 *   **缺 `expiresAtChen`（旧数据）= 历史无时效 ⇒ 不过期、不回填、不碰。**
 *   依据：① 与既有幕间 sweep 的既定口径一致（`dialogueBeadService.js:1007` 逐字
 *   "只处理新字段 `expiresAtChen` 存在的幕间；旧数据无该字段 ⇒ 不碰"）；
 *   ② 令文红线「不回填历史数据」；③ 旧待定态寿命本就极短（同辰设计），会被下一次覆盖/消费自然收敛；
 *   ④ 不制造"升级即批量清档"的写放大与玩家可见打断。
 *   ⇒ INV-4 的"必带"判据**只约束新写入**；历史无时效在回执与 ANCHOR 里单列（与 T3"历史无来路"同族）。
 *   ★`isExpired` 对"缺字段"返回 `false`（不过期）；对"nowChen 不可判"也返回 `false`（不误清）。
 *
 * ## 不做什么
 *   - 不写库、不启动定时器、不碰 `TimeEngine`（令文红线：F-5 无到期挂载点 ⇒ 过期仍挂在请求入口判）。
 *
 * ## ★辰源收口（T2b · P3 条件③）
 *   本模块是**唯一**的"游戏辰序数"消费/换算口。`dialogueBeadService` 的幕间 `createdAtChen`
 *   曾**就地手算** `toTotalYears × chenPerYear`（与 `chenIndex` 公式等价、值不变；T2b 已用
 *   8 组 gameTime 实测两算法输出**逐值相等**）；T2b 起改调本模块 `chenOf`，该服务不再出现第二份辰换算。
 *   ★若将来别处再手算 chen ⇒ 视为"辰源第二处"，应改调本模块（不是"就地等价即可"）。
 */

'use strict';

const PositionAuthority = require('./characterPositionAuthority');

/** 三态登记表（★判据 B1「任何待定态必带 expiresAtChen」的**机械来源**；新增待定态必须先进这张表） */
const PENDING_STATES = Object.freeze([
  Object.freeze({
    key: 'companionInterlude',
    carrier: 'chronicle-v2',
    path: 'metadata.companionInterlude',
    writer: 'dialogueBeadService.closeDialogue',
    readPort: 'dialogueBeadService.resolveCompanionInterlude',
    clearer: 'dialogueBeadService.sweepExpiredPending'
  }),
  Object.freeze({
    key: 'pendingDestination',
    carrier: 'chronicle-v2',
    path: 'vrc.dialogue_meta.pendingDestination',
    writer: 'dialogueBeadService.closeDialogue',
    readPort: 'dialogueBeadService.resolvePendingDestinationDialogueBead',
    clearer: 'dialogueBeadService.sweepExpiredPending'
  }),
  Object.freeze({
    key: 'pendingPlayerUtterance',
    carrier: 'usersaves',
    path: 'data.worldState.pendingPlayerUtterance',   // Mixed（零 schema 改动；形状由本模块 + 锚钉住）
    writer: 'pendingUtterance.stash',
    readPort: 'pendingUtterance.read',
    clearer: 'dialogueBeadService.sweepExpiredPending'
  })
]);

/** 点路径常量（写/清/读共用；防散写三份漂移） */
const PENDING_DESTINATION_PATH = 'vrc.dialogue_meta.pendingDestination';
const COMPANION_INTERLUDE_PATH = 'metadata.companionInterlude';
const PENDING_UTTERANCE_FIELD = 'data.worldState.pendingPlayerUtterance';

/** `worldState.pendingPlayerUtterance` 的**声明形状**（Mixed 无强校验 ⇒ 注释/本常量即契约，锚会钉） */
const PENDING_UTTERANCE_SHAPE = Object.freeze({
  text: 'string',
  sourceBeadId: 'string|null',
  gameTime: 'object|null',
  at: 'ISO8601 string',
  createdAtChen: 'number|null',
  expiresAtChen: 'number|null'
});

/** 游戏辰序数（唯一辰源；不可判 ⇒ null，**不另算 chen**） */
function chenOf(gameTime) {
  try {
    const c = PositionAuthority.chenIndex(gameTime);
    return Number.isFinite(c) ? c : null;
  } catch (_) {
    return null;
  }
}

/**
 * 普通待定态的 deadline（同辰）：`createdAtChen = 本辰`、`expiresAtChen = 本辰 + 1`。
 * @returns {{createdAtChen:number|null, expiresAtChen:number|null}}
 */
function deadlineFrom(gameTime) {
  const c = chenOf(gameTime);
  return { createdAtChen: c, expiresAtChen: c == null ? null : c + 1 };
}

/**
 * 闭珠产生的待定态 deadline：闭珠必推进 1 辰 ⇒ 从"推进后那一辰"起可读（+1/+2）。
 * @returns {{createdAtChen:number|null, expiresAtChen:number|null}}
 */
function deadlineAfterClose(closeGameTime) {
  const c = chenOf(closeGameTime);
  return { createdAtChen: c == null ? null : c + 1, expiresAtChen: c == null ? null : c + 2 };
}

/**
 * 给 `pendingDestination` 补时效两格（**写入口唯一使用点** = `dialogueBeadService.closeDialogue`）。
 * ★不可判辰时两格写 `null`（键仍在）——`isExpired` 对 null 不判过期（宁可不清理，不误清理）。
 */
function withDeadlineAfterClose(pendingDestination, closeGameTime) {
  if (!pendingDestination || typeof pendingDestination !== 'object') return null;
  return { ...pendingDestination, ...deadlineAfterClose(closeGameTime) };
}

/**
 * 是否已过期（判据 B2 的核心）。
 * - `expiresAtChen` 是有限数 ⇒ `nowChen >= expiresAtChen` 即过期（**nowChen===expires 首次失效**）
 * - 缺字段/非数（历史无时效）⇒ **false（不过期）**
 * - `nowChen` 不可判 ⇒ false（不误清）
 */
function isExpired(state, nowChen) {
  if (!state || typeof state !== 'object') return false;
  const exp = Number(state.expiresAtChen);
  if (!Number.isFinite(exp)) return false;
  const now = Number(nowChen);
  if (!Number.isFinite(now)) return false;
  return now >= exp;
}

/** 有效 = 未过期（读口用；语义同 `!isExpired`） */
function isValid(state, nowChen) {
  return !isExpired(state, nowChen);
}

module.exports = {
  PENDING_STATES,
  PENDING_DESTINATION_PATH,
  COMPANION_INTERLUDE_PATH,
  PENDING_UTTERANCE_FIELD,
  PENDING_UTTERANCE_SHAPE,
  chenOf,
  deadlineFrom,
  deadlineAfterClose,
  withDeadlineAfterClose,
  isExpired,
  isValid
};
