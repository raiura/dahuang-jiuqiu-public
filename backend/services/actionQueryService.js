/**
 * @file backend/services/actionQueryService.js
 * @description 行动域**只读**查询口 —— TD-20261106-ACTION-DOMAIN-P0（令 §一 P0-5）· P3 读口接线（令 §一 P3-1）
 *
 * 边界（boundary 暗卫）：
 *   · ★**只读**：全部用 `find/lean`，无 update/insert/delete；★**唯一例外**是"缺场景"那条**探针**
 *     （P3-1 明令「两者皆缺 ⇒ 不覆盖 + 探针」）——探针不是写面，不影响"只读"这条边界；
 *   · ★**P0/P1 期不接任何读口**；P3 起接①②，CURRENTTRIP 定音 Q2 正式扩③：
 *     ① `characterPositionAuthority.resolveNpcFromScene` 的**行动层**（②→③ 之间）
 *     ② `routes/scenes.js` 的在场候选合并（`mapArrivedScene` 批次一次读）
 *     ③ CURRENTTRIP（TD-20261125-NPCTRAVEL-CURRENTTRIP · 雷定音 Q2）：
 *       `CharacterAgent._perceive` 仅为当前对话角色派生唯一 seek 的只读投影；
 *       不写 Action、不改状态机、不向旁人扩散。
 *   · ★「进行中」词表**只此一份**（`ACTIVE_STATUS`）——结算器与查询口**同源**，不各写一份
 *     （会典 113 §2.3 状态机：failed/cancelled 是终态，不参与"进行中"取数）；
 *     ★P3 起**终态词表也在此唯一登记**（`TERMINAL_STATUS`），`actionDomainService` 从本文件取用。
 *
 * @module services/actionQueryService
 * @author 大荒九丘
 * @version 1.1.0
 */

'use strict';

const models = require('../models');

/** ★探针（P3-1 的"缺场景不覆盖"用；埋点失败永不阻塞读口）
 *  ★经**模块对象在调用时**取（不在加载期解构）——与 `chronicleService._normalizeProvenance` 同纪律：
 *    解构后 `jest.spyOn(probeLogger,'probe')` 拦不住（本仓踩过）。 */
function safeProbe(point, message) {
  try {
    // eslint-disable-next-line global-require
    require('../utils/probeLogger').probe(point, message);
  } catch (_) { /* 埋点静默：读口不许因埋点瘫痪 */ }
}

/**
 * ★「进行中」状态词表（唯一来源）：pending 待行 · enroute 在途 · arrived 已到 · present 在场 · returning 归途。
 *   ★failed / cancelled 是**合法终态**（会典 113 §2.3「失败/取消是合法结局」）⇒ 不进本表。
 */
const ACTIVE_STATUS = Object.freeze(['pending', 'enroute', 'arrived', 'present', 'returning']);

/**
 * ★**终态**状态词表（P3 起唯一来源）：failed 失败 · cancelled 取消（会典 113 §2.3「失败/取消是合法结局」）。
 *   ★`actionDomainService` 的结算器**从本文件取用**（`TERMINAL_STATUS`）——不各写一份。
 */
const TERMINAL_STATUS = Object.freeze(['failed', 'cancelled']);

/** ★「已到」状态词表（P3-1 读口取数面）：arrived 已到 · present 在场 */
const ARRIVED_STATUS = Object.freeze(['arrived', 'present']);

/**
 * ★行动**到达场景**解析（**纯函数**·唯一口径）：`metadata.arrivedSceneId` → 缺则 `metadata.targetSceneId` → 皆缺 `''`。
 *   ★读口据此答"她在目标场景"；本函数是**唯一**解析处（`mapArrivedScene` 与 `resolveNpcFromScene` 共用，
 *     不许在别处再写一遍"arrivedSceneId 优先 targetSceneId"）。
 * @param {Object} action - 行动文档（lean 即可）
 * @returns {String} 场景 id；解析不到 ⇒ `''`（**不猜**）
 */
function arrivedSceneOf(action) {
  const md = (action && typeof action.metadata === 'object' && action.metadata) ? action.metadata : {};
  const arrived = (md.arrivedSceneId == null) ? '' : String(md.arrivedSceneId).trim();
  if (arrived) return arrived;
  const target = (md.targetSceneId == null) ? '' : String(md.targetSceneId).trim();
  return target || '';
}

function finiteChen(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function selectCurrentSeek({ actions = [], ownerId } = {}) {
  const owner = String(ownerId || '').trim();
  const rows = Array.isArray(actions) ? actions.filter(Boolean) : [];
  if (!rows.length) return { action: null, reason: 'no_active_action' };
  const owned = rows.filter(a => String(a.ownerId || '') === owner);
  if (!owned.length) return { action: null, reason: 'owner_mismatch' };
  const seeks = owned.filter(a => String(a.kind || '') === 'seek');
  if (!seeks.length) return { action: null, reason: 'unsupported_action' };
  const current = seeks.filter(a => ['enroute', 'arrived', 'present'].includes(String(a.status || '')));
  if (!current.length) {
    return { action: null, reason: seeks.some(a => String(a.status || '') === 'pending') ? 'pending_not_started' : 'no_current_action' };
  }
  const nonReturningActive = owned.filter(a => ACTIVE_STATUS.includes(String(a.status || '')) && String(a.status || '') !== 'returning');
  if (current.length !== 1 || nonReturningActive.length > 1) return { action: null, reason: 'ambiguous_actions' };
  return { action: current[0], reason: null };
}

/**
 * CURRENTTRIP · 当前角色唯一 seek 的纯只读投影。
 * 不落库、不选最新行动、不释放模板 segments；任何无法唯一裁决/窗口无效均 fail-closed。
 */
function deriveCurrentTrip({ actions = [], ownerId, ownerName = '', nowChen, movementBead = null, sceneNames = {} } = {}) {
  const selected = selectCurrentSeek({ actions, ownerId });
  if (!selected.action) return { fact: null, reason: selected.reason };
  const action = selected.action;
  const actionId = String(action.actionId || '').trim();
  const plannedChen = finiteChen(action.plannedChen);
  const arriveChen = finiteChen(action.arriveChen);
  const now = finiteChen(nowChen);
  const md = (action.metadata && typeof action.metadata === 'object') ? action.metadata : {};
  const mm = movementBead && movementBead.npcMovementMeta && typeof movementBead.npcMovementMeta === 'object'
    ? movementBead.npcMovementMeta : {};
  const linkedId = String(mm.actionId || String(movementBead?.clientRequestId || '').replace(/^npc-action:/, ''));
  const exact = !!(movementBead && actionId && linkedId === actionId);
  const arrivedChen = exact ? finiteChen(mm.arrivedChen) : null;
  const fromSceneId = String(md.herSceneId || (exact && movementBead.movementMeta?.startScene) || '').trim();
  const toSceneId = String(
    (exact && mm.arrivedSceneId) || arrivedSceneOf(action) || md.playerSceneId
    || (action.target?.type === 'scene' ? action.target.id : '')
    || (exact && movementBead.movementMeta?.endScene) || ''
  ).trim();
  const scheduledEnd = arrivedChen != null ? arrivedChen : arriveChen;
  const endChen = String(action.status || '') === 'enroute' && now != null && scheduledEnd != null
    ? Math.min(now, scheduledEnd) : scheduledEnd;
  if (plannedChen == null || endChen == null || endChen < plannedChen) return { fact: null, reason: 'invalid_window' };

  const degradations = exact ? [] : ['movement_missing'];
  const fromSceneName = String(sceneNames?.[fromSceneId] || '').trim();
  const toSceneName = String(sceneNames?.[toSceneId] || '').trim();
  const complete = !!(actionId && fromSceneId && toSceneId && fromSceneName && toSceneName && arriveChen != null);
  return {
    reason: null,
    fact: {
      actionId,
      ownerId: String(ownerId || ''),
      ownerName: String(ownerName || '').trim(),
      kind: 'seek',
      phase: String(action.status || ''),
      fromSceneId,
      fromSceneName,
      toSceneId,
      toSceneName,
      plannedChen,
      arriveChen,
      arrivedChen,
      movementEntryId: exact ? String(movementBead.entryId || movementBead._id || '') || null : null,
      window: { startChen: plannedChen, endChen, endBasis: arrivedChen != null ? 'actual' : 'scheduled' },
      detailState: complete ? '结构事实齐' : '数据缺口',
      degradations
    }
  };
}

class ActionQueryService {
  /**
   * 取某档（可选某角色）的**进行中**行动（只读）
   * @param {Object} p
   * @param {String} p.saveId
   * @param {String} [p.ownerId]
   * @returns {Promise<Array>} 按 `plannedChen → arriveChen → actionId` 升序的 lean 数组（空 ⇒ []）
   */
  static async listActive({ saveId, ownerId } = {}) {
    const sid = String(saveId || '').trim();
    if (!sid) return [];
    const query = { saveId: sid, status: { $in: ACTIVE_STATUS } };
    if (ownerId) query.ownerId = String(ownerId);
    return models.Action.find(query).sort({ plannedChen: 1, arriveChen: 1, actionId: 1 }).lean();
  }

  /**
   * 按状态取行动（只读）；`status` 缺省 = 进行中词表
   * @param {Object} p
   * @param {String} p.saveId
   * @param {String|String[]} [p.status]
   * @param {String} [p.ownerId]
   * @returns {Promise<Array>}
   */
  static async listByStatus({ saveId, status, ownerId } = {}) {
    const sid = String(saveId || '').trim();
    if (!sid) return [];
    const list = (Array.isArray(status) ? status : (status ? [status] : ACTIVE_STATUS))
      .map(s => String(s).trim()).filter(Boolean);
    const query = { saveId: sid };
    if (list.length) query.status = { $in: list };
    if (ownerId) query.ownerId = String(ownerId);
    return models.Action.find(query).sort({ plannedChen: 1, arriveChen: 1, actionId: 1 }).lean();
  }

  /**
   * ★**已到行动**（只读·P3-1 取数面）—— **批量一次查询**（`{saveId, status:{$in:['arrived','present']}}`
   *   + `ownerId` 投影）；★调用方**不得**在逐人循环里调它（那等于逐人查库）。
   * @param {Object} p
   * @param {String} p.saveId
   * @param {String[]} [p.characterIds] - 只取这些角色（缺省/空 ⇒ 本档全部已到者）
   * @returns {Promise<Array>} 按 `arriveChen → plannedChen` **降序**、`actionId` 升序（同角色取"最近一次到达"）
   */
  static async listArrived({ saveId, characterIds, nowChen = null } = {}) {
    const sid = String(saveId || '').trim();
    if (!sid) return [];
    const ids = (Array.isArray(characterIds) ? characterIds : [])
      .map(id => String(id == null ? '' : id).trim()).filter(Boolean);
    // ★★TD-20261124-NPCTRAVEL-S2 件③（治观察 A「读侧滞后一辰」）：
    //   `settleAndPersist` 只在辰推进后跑 ⇒ `arrive=辰10` 的动作要到辰11才变 arrived ⇒
    //   珠子记"她该到的辰"、玩家下一辰才看见。⇒ 读侧**按已到处理**：`pending/enroute` 且 `arriveChen <= now` 也算到达。
    //   ★不改状态机、不写库：这是**读时判定**；给出 nowChen 才启用（缺省保持旧行为，向后兼容）。
    const hasNow = nowChen != null && Number.isFinite(Number(nowChen));
    const statusFilter = hasNow
      ? { $or: [
          { status: { $in: ARRIVED_STATUS } },
          { status: { $in: ['pending', 'enroute'] }, arriveChen: { $ne: null, $lte: Number(nowChen) } }
        ] }
      : { status: { $in: ARRIVED_STATUS } };
    const query = { saveId: sid, ...statusFilter };
    if (ids.length) query.ownerId = { $in: ids };
    return models.Action.find(query)
      .select('actionId saveId ownerId status kind target metadata plannedChen arriveChen')
      .sort({ arriveChen: -1, plannedChen: -1, actionId: 1 })
      .lean();
  }

  /**
   * ★★**行动层读口**（令 §一 P3-1）：`Map<characterId, sceneId>` —— 一次批量查询，**逐人循环里禁止查库**。
   *
   *   · 取 `status ∈ {arrived, present}` 的行动；sceneId = `metadata.arrivedSceneId`（缺 ⇒ `metadata.targetSceneId`）；
   *   · ★两者皆缺 ⇒ **不覆盖**（不入 Map）+ 探针 `行动-读口-缺场景`（"不覆盖"= 该角色继续回落位移/日程，不许拿空值顶掉）；
   *   · 同角色多条已到 ⇒ 取**最近一次到达**（排序已保证；`Map` 先到先得 ⇒ 不入覆盖旧值）。
   *
   * @param {Object} p
   * @param {String} p.saveId
   * @param {String[]} [p.characterIds]
   * @returns {Promise<Map<String,String>>}
   */
  static async mapArrivedScene({ saveId, characterIds } = {}) {
    const out = new Map();
    const rows = await ActionQueryService.listArrived({ saveId, characterIds });
    for (const row of rows) {
      const cid = String((row && row.ownerId) || '').trim();
      if (!cid || out.has(cid)) continue;                 // 同角色只留最近一次到达
      const sceneId = arrivedSceneOf(row);
      if (!sceneId) {
        // ★P3-1：两者皆缺 ⇒ **不覆盖** + 探针（不静默、也不猜）
        safeProbe('行动-读口-缺场景', `角色=${cid} 行动id=${String((row && row.actionId) || '-')} `
          + `状态=${String((row && row.status) || '-')} 结果=不覆盖（metadata.arrivedSceneId/targetSceneId 皆缺）`);
        continue;
      }
      out.set(cid, sceneId);
    }
    return out;
  }

  /**
   * ★**终态待落珠**行动（只读·P3-8 终局落珠的取数面）：`failed/cancelled` 且**尚无** `metadata.actionBeadId`。
   *   ★为什么需要它：`settleActions`（纯函数）**不产终态**（终态不复活），失败/取消由别处写进 `actions`
   *     ⇒ 终局落珠必须**单独取一次**，否则"失败/取消也要落 1 颗行动珠"（令 §三 P3-8）在结构上不可能成立。
   * @param {Object} p
   * @param {String} p.saveId
   * @param {Number} [p.limit] - 一次最多补珠条数（缺省 50；防某档积压过多拖住时推进）
   * @returns {Promise<Array>} 按 `arriveChen → actionId` 升序
   */
  static async listTerminalUnbeaded({ saveId, limit = 50 } = {}) {
    const sid = String(saveId || '').trim();
    if (!sid) return [];
    const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 50;
    return models.Action.find({
      saveId: sid,
      status: { $in: TERMINAL_STATUS },
      'metadata.actionBeadId': { $exists: false }
    }).sort({ arriveChen: 1, actionId: 1 }).limit(cap).lean();
  }
}

module.exports = {
  ActionQueryService,
  ACTIVE_STATUS,
  TERMINAL_STATUS,
  ARRIVED_STATUS,
  arrivedSceneOf,
  selectCurrentSeek,
  deriveCurrentTrip
};
