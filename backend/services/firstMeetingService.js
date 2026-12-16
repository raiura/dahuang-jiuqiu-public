/**
 * firstMeetingService — 初见珠（N-0·雷 2026-09-24 定音「继续」·INV-20260924-FIRSTMEET 调研落地）
 *
 * 哲学（会典 90 §三）：初见 = 身份锚的第一笔——玩家×NPC 第一次见（说）面，本身就是一次事件。
 *   落珠 ⇒ 「相识」有据；不落 ⇒ 「初见」。初见珠是认知闸（N-1）的查询源。
 *
 * 判据纪律（雷三连问沉淀·会典 90 §五）：
 *   · 锚**在场**（对话发生）不锚**提及**（背景珠/作者笔不算——陆苍雪误判案的教训）；
 *   · 幂等键 = (saveId, ownerId, targetCharId, source='first_meeting')——同档同人只见一次（不重复落珠）；
 *   · 素材只搬已有数据（NPC 名/场景名/时刻/玩家首句截 30）——**不编造情境**；
 *   · 缺省诚实：无 saveId / 存档无玩家角色指针 ⇒ 不动作（合法终态·静默——初见珠是增强不是义务）。
 *
 * 珠形（落玩家珠串·档级隔离）：
 *   { ownerType:'playerCharacter', ownerId:<UC>, eventType:'yaobian', qianlong:false,
 *     layerType:'hour', spacetime:<初见时刻>, summary:'初见<名>于<场景名>。…',
 *     targetCharIds:[<npcId>], source:'first_meeting' }
 * ★acquaintanceService 的亲历珠通道（qianlong≠true + targetCharIds）会自然把它计入——零改消费方。
 */
'use strict';

const Logger = require('../utils/logger');

const FIRST_MEETING_SOURCE = 'first_meeting';

/**
 * 初见判定与落珠（对话新建时由 dialogueService 单调·唯一写口）
 * @param {Object} p
 * @param {String} p.gameId
 * @param {String} p.saveId
 * @param {String[]} p.npcIds - 在场 NPC 角色 id 列表（dialogue participants）
 * @param {Object} [p.spacetime] - 初见时刻（worldState 惯例：层全 1 + year 绝对年）
 * @param {String} [p.sceneName] - 场景名（用名非 ID·已解析好）
 * @param {String} [p.userMessage] - 玩家首句（截 30 字入情境·可选）
 * @returns {Promise<{created:String[], skipped:String[], npcNames:Object}>}
 */
async function recordFirstMeetings({ gameId, saveId, npcIds, spacetime, sceneName, userMessage } = {}) {
  const result = { created: [], skipped: [], npcNames: {} };
  try {
    if (!saveId || !Array.isArray(npcIds) || !npcIds.length) return result;
    const ownerResolver = require('./ownerResolver');
    const player = await ownerResolver.resolvePlayerOwnerForSave({ saveId });
    if (!player) return result;   // 无玩家角色 ⇒ 不动作（合法终态）
    const models = require('../models');
    const ChronicleService = require('./chronicleService');

    // 名字解析（用名非 ID·一次 $in 查齐）
    const ids = [...new Set(npcIds.map(String).filter(Boolean))];
    const chars = await models.Character.find({ _id: { $in: ids } }).select('_id name characterName').lean();
    const nameOf = new Map(chars.map(c => [String(c._id), c.characterName || c.name || '']));
    for (const id of ids) result.npcNames[id] = nameOf.get(id) || '';

    for (const npcId of ids) {
      // 幂等：同档同人同 source 已有珠 ⇒ 跳过
      const exists = await models.ChronicleV2.findOne({
        saveId, ownerType: 'playerCharacter', ownerId: String(player.ownerId),
        targetCharIds: npcId, source: FIRST_MEETING_SOURCE
      }).select('_id').lean();
      if (exists) { result.skipped.push(npcId); continue; }
      const npcName = result.npcNames[npcId] || npcId;
      const where = sceneName ? `于${sceneName}` : '';
      const firstWords = (userMessage || '').trim().slice(0, 30);
      const summary = `初见${npcName}${where}。` + (firstWords ? `玩家道：「${firstWords}」` : '');
      await ChronicleService.record({
        gameId, saveId,
        layerType: 'hour',
        spacetime: spacetime || undefined,
        ownerType: 'playerCharacter',
        ownerId: String(player.ownerId),
        narrativeDensity: 'flesh',
        summary,
        eventType: 'yaobian',
        qianlong: false,
        targetCharIds: [npcId],
        source: FIRST_MEETING_SOURCE
      });
      result.created.push(npcId);
      try {
        const { probe } = require('../utils/probeLogger');
        probe('初见-落珠', `玩家初见 ${npcName}${where ? ' @' + sceneName : ''}（档…${String(saveId).slice(-6)}）`);
      } catch (_) { /* 埋点静默 */ }
    }
  } catch (e) {
    // 初见珠失败不阻塞对话主链（增强不是义务）·但要留痕（判例㉒）
    Logger.warn('[FirstMeeting] 初见珠落库失败（降级不阻塞）:', e.message);
    try {
      const { probe } = require('../utils/probeLogger');
      probe('初见-落珠失败', `档…${String(saveId || '').slice(-6)} ${String(e.message).slice(0, 60)}`);
    } catch (_) { /* 静默 */ }
  }
  return result;
}

module.exports = { recordFirstMeetings, FIRST_MEETING_SOURCE };
