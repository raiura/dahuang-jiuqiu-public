/**
 * 存档更新写口守卫（TD-20261111-CHARACTERCARD-D4b · 2026-11-11）
 *
 * 背景：`PUT /api/user/saves/:id` 的 `data` 是**浅合并**。客户端若回传
 * `data.userCharacter`，会**整容器替换**存档副本（漏送键 = 抹掉），
 * 且副本唯一合法写口应是「开档快照（POST /user/saves）」与
 * 「角色卡存档分支（PUT /user/character-card?saveId）」。
 *
 * 本守卫只做一件事：**剥掉客户端提交的 userCharacter**，其余键原样保留。
 * 不改 `data` 其它字段、不写库、不抛错（保持 PUT 对旧前端的兼容）。
 *
 * ★为什么不是深合并：深合并需要逐键定义"哪些键允许改"，等于在副本上再开一个
 *   写口；而副本的档级后天（acquiredObservation）另有 `saveStateService` 管线。
 *   剥掉 + 保留库中现值，是最小、可回滚、不新增语义的收口（D4b 甲案）。
 */

const SAVE_COPY_KEY = 'userCharacter';

/**
 * @param {Object} clientData - 客户端提交的 `data`
 * @returns {{ data: Object, stripped: boolean }} 剥后的 data（新对象）与是否剥过
 */
function stripClientUserCharacter(clientData) {
  if (!clientData || typeof clientData !== 'object' || Array.isArray(clientData)) {
    return { data: clientData, stripped: false };
  }
  if (!Object.prototype.hasOwnProperty.call(clientData, SAVE_COPY_KEY)) {
    return { data: clientData, stripped: false };
  }
  const data = { ...clientData };
  delete data[SAVE_COPY_KEY];
  return { data, stripped: true };
}

module.exports = {
  SAVE_COPY_KEY,
  stripClientUserCharacter
};
