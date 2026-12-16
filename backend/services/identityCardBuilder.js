/**
 * 角色身份卡构建器（2026-08-23 雷定音批次：YAO-PROMPT-P1/P-2）
 *
 * 雷定音原文：
 *  - P1：感知层注入人设卡「你的思路是对的，可以定音」
 *  - P2：独白「需要输入 NPC 角色卡的全量内容……角色卡按易经卦象设计，本身就是要让它能够被爻变来触动和变化」
 *  - M2 精神延伸：「按照我们设计的召回珠子的思路和逻辑链路同步，而不是重新搞一套独立的逻辑链路」
 *    ——身份卡同理：复用 DialoguePromptBuilder 的权威构建器（standard 段11/13/15 同源），不另起链路。
 *
 * 组合：buildCharacterPromptCard（全量人设+卦象六爻，detailLevel 非 minimal 时已内嵌观法约束段）。
 * E3-PROMPT-FIX Q6（2026-08-26 雷定音）：删外层 buildObservationPromptCard 重复调用——
 * 观法段双注入根因即此处外层追加 + :165 内嵌各一次。
 * 消费方：感知层（CharacterAgent._generateThoughts）、独白层（SubjectiveSensingService）。
 * ★粒度沿革（2026-11-12 留痕）：2026-08-23 原设计=full（会典70 P-1/P-2）；
 *   2026-08-25 E3-PROMPT 改 medium（防稀释即时感知+省 token）；
 *   2026-11-12 雷定音回 full（完整优先）；medium 的防稀释理由保留备查，
 *   若实测感知被稀释，再按角色/面回退 medium。
 * 会典：docs/会典/70-角色身份与记忆注入完整性.md
 */

const DialoguePromptBuilder = require('./dialoguePromptBuilder');
const Logger = require('../utils/logger');

/**
 * 组装角色身份卡（全量人设+卦象+观法）。任何子卡失败降级跳过（不阻塞感知/独白主链）。
 * @param {Object} character 角色文档（完整字段——congenital/sixYao/observationProtocol/houtian/yaoLastChange 等）
 * @param {String} [detailLevel='full'] 注入粒度覆盖（'full'/'medium'/'minimal'）——
 *   E3-PROMPT Step4b（P1-④ 感知层 medium 机制）：感知/独白链传 'medium'（八为底九为色全卦合成视图，
 *   六爻 medium 精简+后天显影完整——哲学：感知/独白吃得到变爻演进）
 * @returns {String} 身份卡文本；无角色时返回空串
 */
function buildIdentityCard(character, detailLevel = 'full') {
  if (!character) return '';
  const sections = [];
  try {
    const card = DialoguePromptBuilder.buildCharacterPromptCard(character, detailLevel);
    if (card && card !== '（无详细设定）') sections.push(card);
  } catch (err) {
    Logger.warn('[IdentityCard] 人设卡构建失败（降级跳过）:', err.message);
  }
  return sections.join('\n');
}

module.exports = { buildIdentityCard };