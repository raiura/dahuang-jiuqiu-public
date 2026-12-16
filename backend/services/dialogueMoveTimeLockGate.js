/**
 * dialogueMoveTimeLockGate — ★DLGLOCK「对话展开中锁住移动/推时」的**唯一前置闸**（同一份判据，三入口共用）
 *
 * 【来路】本函数原为 `routes/userSaves.js` 内的模块私有函数 `assertNoOpenDialogueForMoveTime`
 *   （`TD-20261214-DLGLOCK` L-1/L-2，只接 `/move`、`/time` 两入口）。
 *   V-22d（`TD-20261214-V22D-INVITEGATE`）要把它接进 `routes/movement.js` 的 `/invite` 入口——
 *   令明确「复用 `userSaves.js` 的同一函数/或抽到共用位置，**不新造第二套判据**」
 *   ⇒ 抽到本模块（route → service），三入口共用**同一份**判据/文案/code/fail-open。
 *   ★行为逐字：函数体原样迁出（判据 / 文案 / code / fail-open / 探针一字未改），
 *   只把 `entry` 的取值面从 `'move'|'time'` 扩到 `'invite'`（探针 `入口=invite`）。
 *
 * 【判据】`DialogueBeadService.hasOpenDialogue(gameId, saveId)` —— **既有单读口**（内部
 *   `findOpenDialogueBeads`：`eventType:'dialogue'` 且 `phase != closed`，与 `/open` 的
 *   `crossDomainGuard` C-1 **同源**）。不裸查 `phase==='open'`（会命中 12 万颗默认 open 的非对话珠）。
 *
 * 【fail-open（令 §三 LK-7）】查询失败 ⇒ **放行 + 探针**（`对话中锁-闸 结果=fail-open`）。
 *   与 `sealLock.js:19`「锁是体验闸，不是主链」同纪律：宁可不挡一次，也不因读库故障把玩家卡死。
 *
 * 【位次】各入口都在「所有权读之后、任何副作用之前」调用：
 *   `/move` 在 `SealLock` 之后（有 sealing 锁时优先回 `seal_pending`，P2B 锚 A3 保持绿）；
 *   `/time` 在补上的 `SealLock` 之后；
 *   `/invite` 在存档读之后、`CrossDomainGuard` 与 `releaseIfNoInteraction` 等任何副作用之前
 *   （V-22d：`/invite` 原接 `allowHandover:true`，即对话→路上的同请求交接 ⇒ 正是 DLGLOCK 要锁的口子）。
 *
 * @param {{entry:'move'|'time'|'invite', gameId:string|null, saveId:string}} p
 * @returns {Promise<{ok:boolean, code?:string, message?:string}>}
 */
'use strict';

const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');

async function assertNoOpenDialogueForMoveTime({ entry, gameId, saveId } = {}) {
  const tail = String(saveId || '').slice(-8);
  try {
    const DialogueBeadService = require('./dialogueBeadService');
    const open = await DialogueBeadService.hasOpenDialogue(gameId, saveId);
    if (!open) return { ok: true };
    try {
      probe('对话中锁-闸', `入口=${entry} 结果=拒 档=${tail}`);
    } catch (_) { /* 埋点静默 */ }
    return {
      ok: false,
      code: 'DIALOGUE_OPEN_EXISTS',   // ★复用既有 code（不新造；`/open` 同值）
      message: '对话中无法移动/推时，请先结束对话'
    };
  } catch (e) {
    // ★fail-open：读失败放行（锁是体验闸，不是主链）+ 留痕
    Logger.warn(`[DialogueMoveTimeLockGate] /${entry} 对话中锁闸查询失败（fail-open 放行）:`, e && e.message);
    try {
      probe('对话中锁-闸', `入口=${entry} 结果=fail-open 原因=${String((e && e.message) || '').slice(0, 80)} 档=${tail}`);
    } catch (_) { /* 埋点静默 */ }
    return { ok: true };
  }
}

module.exports = { assertNoOpenDialogueForMoveTime };
