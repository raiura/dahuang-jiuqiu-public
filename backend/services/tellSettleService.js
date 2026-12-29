/**
 * tellSettleService — 告知支路 **told 珠唯一结算口**（TD-INTELSPREAD-T3 · 2026-11-23 · 判例㉑ 单源）
 *
 * 法源：MASTER-20261121-INTELSPREAD §四（Q-2 toldHop 3 手衰减·Q-5 玩家口）+
 *       DESIGN-20261123-TELLGATE v1.2（dingyined·可追溯三件套）。
 *
 * 两挂点共用（语义 AI 判·一次凝练·零新增调用）：
 *   ① 日复盘观（观外路·`consolidation/yaoReviewChain._generateCharacterPerspective`）——结算镜像珠候选；
 *   ② 辰凝（玩家在场路·`dialogueBeadService._scheduleChenCondense`）——玩家口告知成珠。
 *
 * 机器判定序列（★全封闭集·判13：结构机器判）：
 *   ① 幂等（同 ownerId+toldFrom+toldByKind 不记两遍）；
 *   ② 候选封闭集校验（offeredFrom 提供时 toldFrom 必须在场——AI 只能选给出的候选·防幻觉）；
 *   ③ 源珠校验（新旧污染键均拒）+ hop 复算（源珠是 told 则 源hop+1·否则 1；超 3 手不落珠·Q-2 乙案）；
 *   ④ 落珠（`chronicleService.record` 唯一写口·§TOLD-META 八键契约）；
 *   ⑤ 镜像回写（`metadata.tellResult`——结算双向回链·可追溯三件套之③）。
 */
const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');

/** 机器固定：玩家亲口=一手（Q-5·heardHint 路） */
const PLAYER_HOP = 1;
/** Q-2 乙案：3 手内衰减·超 3 手不进事实面（不落珠） */
const MAX_TOLD_HOP = 3;

/**
 * 结算一颗 told 珠（成功落珠+回写；拒绝只留针与回执·不落珠）。
 *
 * @param {Object} p
 * @param {String} p.gameId / p.saveId / p.ownerId（接收方 B）
 * @param {Object} p.spacetime（落珠时空——复盘观路取镜像珠的·辰凝路取当日当辰）
 * @param {String} [p.sceneId]
 * @param {String} [p.userId=null]
 * @param {String} p.toldBy（说话人·角色 _id 或玩家角色 id）
 * @param {String} [p.toldByKind='character'] - `'character'|'player'`
 * @param {String} p.toldFrom（知识源珠 entryId·hop 复算与追溯的锚）
 * @param {String} [p.toldVia='']（镜像珠/交互珠/对话共享珠 entryId）
 * @param {String} p.what（AI 写的"她记住的一句"·≤80 字·本函数再截一次防逾约）
 * @param {String} [p.stance=null] - 听者态度（封闭集 '信'|'半信'|'疑'；W-2 条件非空才落 metadata.toldStance，旧五键不污染）
 * @param {String} [p.mirrorEntryId=null]（提供时结算后回写 tellResult）
 * @param {Array<String>} [p.offeredFrom=null]（候选封闭集·提供时强制校验）
 * @returns {Promise<{settled:Boolean, beadId?:String, hop?:Number, reason?:String}>}
 */
async function settleTold(p = {}) {
  const {
    gameId, saveId, ownerId, spacetime, sceneId = '', userId = null,
    toldBy, toldByKind = 'character', toldFrom, toldVia = '',
    what, mirrorEntryId = null, offeredFrom = null, stance = null
  } = p;
  // ★W-2（TD-20261226-CHAR-AND-INTEL-FIX）：stance 封闭集机器归一；非法/空 ⇒ 不写键（保持旧五键契约零漂移）
  const _sRaw = String(stance || '').trim();
  const stanceVal = _sRaw === '半信半疑' ? '半信' : ((_sRaw === '信' || _sRaw === '半信' || _sRaw === '疑') ? _sRaw : '');
  const fail = (reason, extra = '') => {
    try { probe('告知-结算', `拒 B=${ownerId} 因=${reason}${extra ? ' ' + extra : ''}`); } catch (_) { /* 探针静默 */ }
    return { settled: false, reason };
  };
  if (!gameId || !saveId || !ownerId || !toldBy || !toldFrom || !what || !String(what).trim()) {
    return fail('param_missing');
  }
  const models = require('../models');

  // ① 幂等：同一件事不记两遍（retry/跨天重凝同族防护）
  try {
    const dup = await models.ChronicleV2.findOne({
      gameId, saveId, ownerType: 'character', ownerId,
      eventType: 'told', 'metadata.toldFrom': String(toldFrom), 'metadata.toldByKind': String(toldByKind)
    }).select('entryId').lean();
    if (dup) return fail('duplicate', `已有=${dup.entryId}`);
  } catch (e) {
    Logger.warn('[TellSettle] 幂等查询失败（按不重复继续·宁缺勿滥反转=不结）:', e.message);
    return fail('dup_check_error');
  }

  // ② 候选封闭集校验（AI 只能选给出的候选）
  if (Array.isArray(offeredFrom) && offeredFrom.length && !offeredFrom.map(String).includes(String(toldFrom))) {
    return fail('not_offered', `toldFrom=${toldFrom}`);
  }

  // ③ 源珠校验 + hop 复算（★不自报·从链上算）
  let sourceBead = null;
  try {
    sourceBead = await models.ChronicleV2.findOne({ gameId, saveId, entryId: String(toldFrom) })
      .select('entryId ownerId source metadata').lean();
  } catch (e) {
    Logger.warn('[TellSettle] 源珠查询失败（不落珠）:', e.message);
    return fail('source_query_error');
  }
  if (!sourceBead) return fail('source_missing', `toldFrom=${toldFrom}`);
  if (sourceBead.metadata?.claimsAudit?.tainted === true || sourceBead.metadata?.tainted === true) {
    return fail('source_tainted', `toldFrom=${toldFrom}`);
  }
  const hop = sourceBead.source === 'told'
    ? ((typeof sourceBead.metadata?.toldHop === 'number' ? sourceBead.metadata.toldHop : 1) + 1)
    : 1;
  if (hop > MAX_TOLD_HOP) {
    try { probe('告知-衰减', `拒绝（hop=${hop}）源=${toldFrom} B=${ownerId}`); } catch (_) { /* 探针静默 */ }
    return fail('hop_exceeded', `hop=${hop}`);
  }

  // ④ 落珠（record 唯一写口·§TOLD-META 八键）
  let bead = null;
  try {
    const chronicleService = require('./chronicleService');
    bead = await chronicleService.record({
      gameId, saveId,
      layer: 1, layerType: 'hour',
      spacetime: spacetime || {},
      ...(sceneId ? { sceneId } : {}),
      ownerType: 'character', ownerId,
      eventType: 'told', source: 'told',
      qianlong: true, narrativeDensity: 'flesh',
      summary: String(what).trim().slice(0, 80),
      metadata: {
        toldBy: String(toldBy),
        toldByKind: String(toldByKind),
        toldFrom: String(toldFrom),
        toldVia: String(toldVia || ''),
        toldHop: hop,
        ...(stanceVal ? { toldStance: stanceVal } : {})
      },
      userId
    });
  } catch (e) {
    Logger.warn('[TellSettle] told 珠落库失败（不落·宁缺勿滥）:', e.message);
    return fail('record_error', String(e.message || '').slice(0, 60));
  }

  // ⑤ 镜像回写（结算双向回链：镜像珠 → tellResult.settled=true + toldBeadId）
  let mirrorOk = false;
  if (mirrorEntryId) {
    try {
      const res = await models.ChronicleV2.updateOne(
        { gameId, saveId, entryId: String(mirrorEntryId) },
        { $set: { 'metadata.tellResult': { settled: true, toldBeadId: String(bead?.entryId || '') } } }
      );
      mirrorOk = !!(res && (res.matchedCount || res.n));
      if (!mirrorOk) Logger.warn('[TellSettle] 镜像回写未命中（珠已落·回执记此）:', mirrorEntryId);
    } catch (e) {
      Logger.warn('[TellSettle] 镜像回写失败（珠已落·非阻塞）:', e.message);
    }
  }
  try {
    probe('告知-结算', `B=${ownerId} 珠=${bead?.entryId || '-'} toldFrom=${toldFrom} hop=${hop} 镜像回写=${mirrorEntryId ? (mirrorOk ? 'ok' : 'miss') : '无'}`);
  } catch (_) { /* 探针静默 */ }
  return { settled: true, beadId: String(bead?.entryId || ''), hop };
}

/**
 * 复盘观判「不值得记」时的镜像终态回写（镜像不悬空·明日不再复判同一颗）。
 * @param {Object} p - { gameId, saveId, mirrorEntryId, reason='not_worth' }
 */
async function settleMirrorReject({ gameId, saveId, mirrorEntryId, reason = 'not_worth' } = {}) {
  if (!mirrorEntryId) return { ok: false };
  try {
    const models = require('../models');
    const res = await models.ChronicleV2.updateOne(
      { gameId, saveId, entryId: String(mirrorEntryId) },
      { $set: { 'metadata.tellResult': { settled: false, reason: String(reason) } } }
    );
    return { ok: !!(res && (res.matchedCount || res.n)) };
  } catch (e) {
    Logger.warn('[TellSettle] 镜像拒写失败（非阻塞）:', e.message);
    return { ok: false };
  }
}

module.exports = {
  settleTold,
  settleMirrorReject,
  PLAYER_HOP,
  MAX_TOLD_HOP
};
