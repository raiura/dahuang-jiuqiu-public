// intelSpreadService — 情报传播判定（TD-INTELSPREAD-A·通水批 v0·雷 2026-09-17 定音「通水试试」）
// 哲学锚：DESIGN-20260910-INTELSPREAD（dingyined I-1~I-6）+ 会典74 第七条「知无涯，言有闸」——
//   不做权限判断，做「情报传播」判定：可见性 = 世界传了没有 ∨ 你遇见过没有。
//   三闸门：世人皆知（被大势收录）/ 经历而知（玩家珠串里有过）/ 不知（两者皆无）。
// ★读侧零写：只读 ChronicleV2，不写任何集合。fail-closed：异常按「不知」处理（宁缺勿滥·误放行=泄世界底细）。
const Logger = require('../utils/logger');

function _esc(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/**
 * 情报闸门判定（单入口·读侧）
 * @param {Object} p - { gameId, saveId?, factionName, memberNames? }
 * @returns {Promise<{worldKnown:boolean, experienced:boolean}>}
 *   worldKnown  = 世人皆知：世界层珠（ownerType='world'）提及该势力（metadata._faction* 或 summary 含名——世界编年提及即闻名）
 *   experienced = 经历而知：本存档非世界层珠 summary 含该势力名或其成员名（玩家珠串里有过）
 */
async function getIntelGate({ gameId, saveId = null, factionName = '', memberNames = [] }) {
  const gate = { worldKnown: false, experienced: false };
  try {
    if (!gameId || !factionName) return gate;
    const { ChronicleV2 } = require('../models');

    // 世人皆知（不过滤 eventType——世界编年提及即被收录）
    const worldHit = await ChronicleV2.findOne({
      gameId,
      ownerType: 'world',
      $or: [
        { 'metadata._factionName': factionName },
        { 'metadata._factionTargetName': factionName },
        { summary: { $regex: _esc(factionName) } }
      ]
    }).select('_id').lean();
    gate.worldKnown = !!worldHit;

    // 经历而知（非世界层——世界珠属大势通道，不算玩家亲历）
    if (saveId) {
      const names = [factionName, ...(memberNames || [])].filter(Boolean).map(_esc);
      if (names.length) {
        const expHit = await ChronicleV2.findOne({
          saveId,
          ownerType: { $ne: 'world' },
          summary: { $regex: names.join('|') }
        }).select('_id').lean();
        gate.experienced = !!expHit;
      }
    }
    return gate;
  } catch (e) {
    Logger.warn('[IntelSpread] 闸门判定失败（fail-closed·按不知处理）:', e.message);
    return gate;
  }
}

module.exports = { getIntelGate };
