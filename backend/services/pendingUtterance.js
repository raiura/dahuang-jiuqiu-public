/**
 * ★A-10（2026-10-20 雷定音甲）· 末拍输入接续：pendingPlayerUtterance 的唯一读写口
 *
 * 病：G2 把 5 息路线定成"第 5 息抵达即封"；第 5 息是 arrival 审计、没有生成点。
 *   玩家在最后一拍输入的话只能 `droppedAtBreath=5`，弹「这次没来得及回应」——话丢了。
 * 定音（雷 2026-10-20）：甲案——存到 `save.data.worldState.pendingPlayerUtterance`，
 *   落地拍/下一次对话以「你刚落脚，刚才说：…」接住；不丢话。
 *
 * ★为什么落在 worldState：它是 `Mixed`（零 schema 改动）；这是一次性交接便签，
 *   不是一颗珠（不满足"要参与召回/凝练"的立珠条件）。
 * ★为什么单独一个模块：读（dialogueService）/写（playerMovementBeadService）/清（dialogueService）
 *   三处必须同一条字段路径；散写三份必然漂。
 *
 * ★★INV-4 / T2（TD-20261023-INV-TURN · C-1 同辰不变量）：本便签是**待定态** ⇒ 必带时效两格。
 *   口径唯一来源 = `pendingState.js`（`createdAtChen` / `expiresAtChen = createdAtChen + 1`；
 *   有效 = `nowChen < expiresAtChen`）。`Mixed` 无强校验 ⇒ 形状由
 *   `pendingState.PENDING_UTTERANCE_SHAPE` **声明** + `frame-invariants` INV-4 锚**钉住**。
 *   ★旧档里无这两格的便签 = 历史无时效（不回填、不按过期清；读口放行一次）。
 */

const { UserSave } = require('../models');
const PendingState = require('./pendingState');

const FIELD = PendingState.PENDING_UTTERANCE_FIELD;

/** 存一句"未落定的玩家话"（覆盖式；同一档同时只保留最新一条）。★带同辰时效两格。 */
async function stash({ saveId, text, sourceBeadId = null, gameTime = null } = {}) {
  const clean = typeof text === 'string' ? text.replace(/\s*\n+\s*/g, ' ').trim() : '';
  if (!saveId || !clean) return false;
  const doc = {
    text: clean,
    sourceBeadId: sourceBeadId ? String(sourceBeadId) : null,
    gameTime: gameTime || null,
    at: new Date().toISOString(),
    // ★INV-4/T2：待定态必带时效（辰源唯一 = characterPositionAuthority.chenIndex）
    ...PendingState.deadlineFrom(gameTime)
  };
  const r = await UserSave.updateOne({ _id: saveId }, { $set: { [FIELD]: doc } });
  return r.matchedCount > 0;
}

/**
 * 读（不消费）；无则 null。
 * ★INV-4/T2 · B2 读口：给了 `gameTime` 就按时效判——**过期 ⇒ 返回 null，不返回旧值**。
 *   不给 `gameTime`（旧调用方/测试）⇒ 不判过期（读口不擅自定义"此刻"；过期清除由 sweep 单口做）。
 *   历史无时效（无 `expiresAtChen`）⇒ `isExpired=false` ⇒ 放行（历史无时效，不回填）。
 */
async function read(saveId, gameTime = null) {
  if (!saveId) return null;
  const save = await UserSave.findById(saveId).select('data.worldState').lean();
  const doc = save?.data?.worldState?.pendingPlayerUtterance;
  if (!doc || !doc.text) return null;
  if (gameTime) {
    const nowChen = PendingState.chenOf(gameTime);
    if (nowChen != null && PendingState.isExpired(doc, nowChen)) return null;
  }
  return doc;
}

/**
 * 消费后清（按 sourceBeadId 条件清，避免误清掉更新的一条）。
 * ★语义 ≠ 过期清：本函数是"这句话已经被接住/消费掉"；**过期清唯一入口** =
 *   `DialogueBeadService.sweepExpiredPending`（B3 单一清除者；两类清语义不同、各自单口）。
 */
async function clear(saveId, sourceBeadId = null) {
  if (!saveId) return false;
  const filter = { _id: saveId };
  if (sourceBeadId) filter[`${FIELD}.sourceBeadId`] = String(sourceBeadId);
  const r = await UserSave.updateOne(filter, { $unset: { [FIELD]: 1 } });
  return r.modifiedCount > 0;
}

module.exports = { stash, read, clear, FIELD, SHAPE: PendingState.PENDING_UTTERANCE_SHAPE };
