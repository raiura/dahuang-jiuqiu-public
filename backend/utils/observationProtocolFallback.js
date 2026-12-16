/**
 * 观法七相读时兜底（TD-20261111-CHARACTERCARD-D5 · 2026-11-11）
 *
 * 病：`observationProtocol` 的推导只挂在 `CharacterService.getCharacter` 单角色读口；
 *     群像在场走 `Character.find().lean()`（dialogueService:351）、对话珠生产用同一批
 *     `char`（dialogueBeadService）⇒ 空观法卡（4/9）在群像 prompt、珠上
 *     `characterAnchor.observationProtocol`、凝练 sensorySnapshot 全部为空。
 *
 * 治：纯函数兜底——**只读**（不写库、不回填历史珠）：
 *     缺 op 且 `congenital.hexagram.name` 存在 ⇒ 用 HexagramDeriver 现算一份返回；
 *     已有 op / 无本命卦 ⇒ 原样返回（同引用）。
 *
 * ★仅用于 plain object / lean 文档（Mongoose 文档请走 CharacterService.ensureObservationProtocol，
 *   它负责 set + 异步 save）。
 * ★不写库：4 空壳卡的 DB 回填、历史珠回填属 D5b（候裁），本函数不做。
 */

const HEXAGRAM_DERIVER_PATH = '../services/hexagramDeriver';

/** 判「真有观法」：与 CharacterService.ensureObservationProtocol 同口径 */
function hasObservationProtocol(op) {
  if (!op) return false;
  return !!(op.language?.sentencePattern || (Array.isArray(op.senses) && op.senses.length) || op.timeSense);
}

/**
 * @param {Object} character - plain object / lean 角色卡
 * @returns {Object} 原对象（已有观法/无可推导）或带 derived observationProtocol 的新对象
 */
function withDerivedObservationProtocol(character) {
  if (!character || typeof character !== 'object') return character;
  if (hasObservationProtocol(character.observationProtocol)) return character;

  const congenital = character.congenital || (character.data && character.data.congenital);
  if (!congenital?.hexagram?.name) return character;

  try {
    // 延迟 require：避免 utils ↔ services 顶层循环（dialogueService/beadService 都会引本文件）
    const HexagramDeriver = require(HEXAGRAM_DERIVER_PATH);
    const derived = HexagramDeriver.deriveObservationProtocol(congenital);
    if (!derived) return character;
    return { ...character, observationProtocol: derived };
  } catch (err) {
    return character;
  }
}

module.exports = {
  hasObservationProtocol,
  withDerivedObservationProtocol
};
