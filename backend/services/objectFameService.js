/**
 * objectFameService.js — ★Y-4c 物之名（fameScope）读侧唯一判据
 *
 * 定音（雷 2026-11-09）：
 *   · fameScope = **起点**（作者声明的初始闻名域）：private / faction / world（region 刻意不设）；
 *   · world ⇒ 直接「天下闻名」，**免传播闸**（同源①首领“制度性闻名”处置）；
 *   · faction ⇒ 命中 `Faction.memberIds` 的在场者知；
 *   · private ⇒ 仅持主（档级 ownership.ownerId）知；
 *   · **无 fameScope.kind ⇒ 不落行**（不臆造）。
 * 语义划界（防 AI 自相矛盾）：
 *   · 六态第 5 态「名」= **进程**（被照见得多了才名），本字段=起点；六态不得反推 fameScope；
 *   · ≠ isVisible（显象·不分人）：不见其物而闻其名正是“闻名”；
 *   · ≠ 珠 renown（旨意·作者钦定必传）：必传 ≠ 已人人知道。
 *
 * 只读、零写库（除 Faction 读取）；失败静默（不影响 prompt），针 `应物-闻名` 恒打含 0。
 *
 * ★N-3（雷 2026-11-13「按侦察骨架开」）：起点 + **传播态**——
 *   · 源② 大势收录：世界珠（ownerType=world）summary/flesh 含物名（≥2 字）∨ eventActorIds 含 objectId；
 *   · 源③ 钦定：renown:true 珠 targetCharIds/ownerId/eventActorIds 含 objectId（「此事必传」）；
 *   · 两源命中均过 hasArrived（珠 spacetime/sceneId → 玩家场景）；全未到 ⇒ 未传；
 *   · 行注记：world+传 ⇒ 「天下闻名·其事已载天下」；faction+传 ⇒ 「·其名已传于外」；private+传 ⇒ 「声名已传于外」（大势泄秘）；
 *   · 红线：不写回 fameScope（起点=作者定·进程=推导）；不造 knownBy；不改 N-2。
 */
'use strict';

class ObjectFameService {
  /**
   * 单件应物的【之名】行。
   * @param {Object} p
   * @param {string} p.gameId
   * @param {Array<string>} p.presentCharacterIds 在场角色 id（player UC/char_ 均可）
   * @param {Object} p.object 模板 Object（含 fameScope）
   * @param {Object} [p.instance] 档级实例（private 判持主用）
   * @returns {Promise<string>} '' 表示不落行（无 fameScope / 异常 / 未知 kind）
   */
  static async resolveObjectFameLine({ gameId, saveId, object, presentCharacterIds, instance, worldState } = {}) {
    const scope = object && object.fameScope;
    const kind = scope && scope.kind;
    if (!kind) return '';
    const ids = [...new Set((presentCharacterIds || []).map((x) => String(x || '')).filter(Boolean))];
    try {
      // ★N-3：传播态（大势收录/钦定）——先算 spread，再按起点分层
      let spread = false;
      if (saveId) {
        spread = await this.resolveObjectSpread({
          gameId, saveId, object,
          playerSceneId: worldState && worldState.currentLocation,
          nowTotal: worldState && worldState.gameTime ? worldState.gameTime : worldState
        });
      }
      // ★⑤ 源①「在场亲历者知」（2026-11-14·雷批「先做甲方案」）：米源 = 认出珠
      //   （`eventType:'yaobian'` + `source:'recognition'` + `eventActorIds:[认出者]`；写口既有
      //   `objectRecognitionService.recognizeObject`）。**本处只读不写**：不写回 fameScope、不造 knownBy。
      let recognizedByPresent = false;
      if (saveId && object && object.objectId && ids.length) {
        recognizedByPresent = await this.resolveRecognitionKnowers({
          saveId, objectId: object.objectId, presentCharacterIds: ids,
        });
      }
      let line = '';
      if (kind === 'world') {
        // ★⑧六级 六/五（雷 2026-11-14 裁：「共知的程度更高——所有人都了解细节；
        //   闻名是所有人都听过但不清楚其中的更多细节」）
        line = spread ? '[之名] 天下共知·其事已载天下' : '[之名] 天下闻名';
      } else if (kind === 'faction') {
        const faction = await this._loadFaction(scope.factionId);
        const fname = (faction && faction.name) || '其门';
        const members = new Set(((faction && faction.memberIds) || []).map(String));
        const known = ids.filter((id) => members.has(id));
        if (!ids.length) line = spread
          ? `[之名] 一方传名·${fname}门中知其名`     // ★⑧六级 四（无在场细分）
          : `[之名] ${fname}门中知其名`;            // ★⑧六级 二
        else if (spread) line = `[之名] 一方传名·${fname}之外亦有人闻`;   // ★⑧六级 四：传播命中 ⇒ 注记优先于在场细分
        else if (known.length === ids.length) line = `[之名] ${fname}门中皆知`;   // ★⑧六级 三
        else if (recognizedByPresent) line = '[之名] 亲历者知其名';   // ★⑤ 源①：非门人亦可因亲历而知（弱于"门中皆知"·强于"知其名"）
        else if (known.length > 0) line = `[之名] ${fname}门中知其名（在场有未识者）`;   // ★⑧六级 二
        else line = `[之名] 不闻其名（非${fname}门人）`;   // ★⑧六级 外
      } else if (kind === 'private') {
        const ownerId = instance && instance.ownership && instance.ownership.ownerType === 'character'
          ? String(instance.ownership.ownerId || '') : '';
        if (spread) line = '[之名] 声名已传于外';   // ★N-3：大势泄秘（收录/钦定命中 ⇒ 秘密不再私密）
        else if (recognizedByPresent) line = '[之名] 亲历者知其名';   // ★⑤ 源①：私密物，在场者亲历过 ⇒ 知其名
        else if (ownerId && ids.includes(ownerId)) line = '[之名] 唯持主知';   // ★⑧六级 一
        else line = '[之名] 声名未传';
      } else {
        return '';
      }
      try {
        const { probe } = require('../utils/probeLogger');
        probe('应物-闻名', `物=${object.objectId || object.name || '?'} 范围=${kind} 在场=${ids.length} 大势=${spread ? '传' : '未传'} 亲历=${recognizedByPresent ? '是' : '否'} 行=${line ? '出' : '不出'}`);
      } catch (_) { /* 埋点静默 */ }
      return line;
    } catch (err) {
      try {
        const { probe } = require('../utils/probeLogger');
        probe('应物-闻名', `物=${object && (object.objectId || object.name)} 范围=${kind} 错误=${err.message}`);
      } catch (_) { /* 静默 */ }
      return '';
    }
  }


  /**
   * ★N-3 源②+源③：传播态判定（唯一判据·判例㉑）。
   *   大势收录：世界珠 summary/flesh 含物名（名字≥2 字·同 N-2 防误升）∨ eventActorIds 含 objectId；
   *   钦定：renown:true 珠 targetCharIds/ownerId/eventActorIds 含 objectId；
   *   命中珠逐颗过 hasArrived（传播闸·珠 spacetime/sceneId → 玩家场景）；全未到 ⇒ false。
   *   ★禁 limit（N-2 判例：截断=假阴性）；投影只取 summary/flesh/eventActorIds/spacetime/sceneId/targetCharIds/ownerId。
   * @returns {Promise<boolean>}
   */
  /**
   * ★N-3 源②+源③：传播态判定（唯一判据·判例㉑）——单件委托批量（查询不复读）。
   *   大势收录：世界珠 summary/flesh 含物名（名字≥2 字·同 N-2 防误升）∨ eventActorIds 含 objectId；
   *   钦定：renown:true 珠 targetCharIds/ownerId/eventActorIds 含 objectId；
   *   命中珠逐颗过 hasArrived（传播闸·珠 spacetime/sceneId → 玩家场景）；全未到 ⇒ false。
   */
  static async resolveObjectSpread({ gameId, saveId, object, playerSceneId, nowTotal } = {}) {
    const set = await this.resolveSpreadSet({
      gameId, saveId,
      objects: object ? [object] : [],
      playerSceneId, nowTotal
    });
    return !!(object && object.objectId && set.has(String(object.objectId)));
  }

  /**
   * ★⑤ 源①「在场亲历者知」判据（唯一处·只读）。
   *
   * 米源 = **认出珠**：`eventType:'yaobian'` ∧ `source:'recognition'` ∧ `objectAnchor.objectId=本物`
   *        ∧ `eventActorIds ∩ 在场者`（写口既有 `objectRecognitionService.recognizeObject`）。
   * ★纪律：只判"在场者中是否有人亲历过"——**不写回 fameScope、不造 knownBy、不碰 N-2**；
   *       用 `exists` 即可（只判有无），**禁 limit**（截断=假阴性）。
   * @returns {Promise<boolean>}
   */
  static async resolveRecognitionKnowers({ saveId, objectId, presentCharacterIds } = {}) {
    try {
      const ids = [...new Set((presentCharacterIds || []).map((x) => String(x || '')).filter(Boolean))];
      if (!saveId || !objectId || !ids.length) return false;
      const { ChronicleV2 } = require('../models');
      const hit = await ChronicleV2.exists({
        saveId,
        source: 'recognition',
        'objectAnchor.objectId': String(objectId),
        eventActorIds: { $in: ids },
      });
      return !!hit;
    } catch (_) {
      return false; // 读失败 ⇒ 退回原行为（不升级、不报错）
    }
  }

  /**
   * 批量传播态（一次世界珠+一次钦定珠查询，逐物判命中）——认出闸预取/多处消费共用。
   * @param {Object[]} objects [{objectId, name}]
   * @returns {Promise<Set<string>>} spread 命中的 objectId 集
   */
  static async resolveSpreadSet({ gameId, saveId, objects, playerSceneId, nowTotal } = {}) {
    const out = new Set();
    try {
      const list = (Array.isArray(objects) ? objects : [])
        .map((o) => ({ objectId: String(o && o.objectId || ''), name: String(o && o.name || '').trim() }))
        .filter((o) => o.objectId);
      if (!list.length || !saveId) return out;
      const models = require('../models');
      const PropagationService = require('./propagationService');
      const { toTotalYears } = require('../config/time-hierarchy');
      const arrivedOf = async (b) => {
        if (!b) return false;
        return await PropagationService.hasArrived({
          gameId, eventSceneId: b.sceneId || '', factionHeadquarters: null,
          eventTimeTotal: toTotalYears(b.spacetime || {}),
          playerSceneId, nowTotal: toTotalYears(nowTotal || {})
        });
      };
      const hitOf = (b, o) => {
        const hitActor = Array.isArray(b.eventActorIds) && b.eventActorIds.map(String).includes(o.objectId);
        const hitText = o.name.length >= 2 && (String(b.summary || '').includes(o.name) || String(b.flesh || '').includes(o.name));
        return hitActor || hitText;
      };

      // 源② 大势收录（世界珠·禁 limit·投影收窄）
      const worldQuery = { saveId, ownerType: 'world', ownerId: 'world' };
      if (gameId) worldQuery.gameId = gameId;
      const worldBeads = await models.ChronicleV2.find(worldQuery)
        .select('summary flesh eventActorIds spacetime sceneId').lean();
      for (const b of worldBeads || []) {
        const hits = list.filter((o) => !out.has(o.objectId) && hitOf(b, o));
        if (!hits.length) continue;
        if (await arrivedOf(b)) hits.forEach((o) => out.add(o.objectId));
      }

      // 源③ 钦定（renown 珠·用 id 不用名）
      const renownQuery = { saveId, renown: true };
      if (gameId) renownQuery.gameId = gameId;
      const renownBeads = await models.ChronicleV2.find(renownQuery)
        .select('targetCharIds ownerId eventActorIds spacetime sceneId').lean();
      for (const b of renownBeads || []) {
        const anchors = [];
        if (Array.isArray(b.targetCharIds)) for (const x of b.targetCharIds) anchors.push(String(x));
        if (b.ownerId) anchors.push(String(b.ownerId));
        if (Array.isArray(b.eventActorIds)) for (const x of b.eventActorIds) anchors.push(String(x));
        const hits = list.filter((o) => !out.has(o.objectId) && anchors.includes(o.objectId));
        if (!hits.length) continue;
        if (await arrivedOf(b)) hits.forEach((o) => out.add(o.objectId));
      }
    } catch (_) { /* 读侧降级=未传 */ }
    return out;
  }

  /** 势力读取（缓存一次·单请求内） */
  static async _loadFaction(factionId) {
    if (!factionId) return null;
    try {
      const models = require('../models');
      if (!models.Faction || typeof models.Faction.findById !== 'function') return null;
      if (!/^[a-f0-9]{24}$/i.test(String(factionId))) return null;
      return await models.Faction.findById(factionId).select('name memberIds').lean();
    } catch (_) {
      return null;
    }
  }
}

module.exports = ObjectFameService;
