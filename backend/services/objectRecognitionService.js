/**
 * objectRecognitionService.js — ★认出闸（雷 2026-11-13 定音「A+B·信息传递的不对称性」）
 *
 * A 案（认出事件珠）：`recognizeObject` —— 某人认出了某物（首例：识破某人的秘密体质）。
 *   · 复用 `eventType:'yaobian'` + `source:'recognition'`（**不新增 eventType**·判例：新写口忘补枚举第四次复发的反面）；
 *   · 幂等：同一 (saveId, 认出者, 物) 只落一颗（同 firstMeetingService 先例）；
 *   · 珠形：`ownerType:'character'`, `ownerId=认出者`, `objectAnchor{objectId,objectName,hexagram,element}`,
 *     `eventActorIds:[认出者]`——**认出者集 = 知情证据链**（B 案的知情门槛读它）。
 *
 * B 案（秘密体质知情门槛）：`filterPrivateBindings` —— **群像共享 prompt** 渲染前过滤：
 *   · 只拦 `fameScope.kind==='private'` 的绑定；world（制度性闻名）/faction（门中判据在 [之名] 行）/未知 ⇒ 直通；
 *   · private ⇒ **在场者含认出者**（认出珠 ownerId/eventActorIds ∩ 在场集）才保留；否则剔除；
 *   · ★边界（判读 NOTE §四）：standard 链与感知链**不过闸**（她自己知自己——她的卡/她的感知是自视图）；
 *     群像（shared prompt）才过闸——受众是所有在场者，秘密必须等"被识破"。
 *   · 群像 holder 自知折衷（登记）：群像共享文本无法按行分受众 ⇒ 未认出时**连她自己的卡也隐去**
 *     （她的自知在 standard/感知两路仍在；scene 模式下她谈自己体质靠 perception 而非卡）。
 *
 * 判据单源（判例㉑）：认出珠查询/过滤只在本文件；针 `体质-认出`（A）/`体质-认出闸`（B·恒打含 0）。
 */
'use strict';

const Logger = require('../utils/logger');

/** 认出珠谓词（唯一处） */
function _recognitionQuery({ gameId, saveId, objectId, recognizerId }) {
  const q = {
    saveId,
    eventType: 'yaobian',
    source: 'recognition',
    'objectAnchor.objectId': String(objectId)
  };
  if (recognizerId) q.ownerId = String(recognizerId);
  if (gameId) q.gameId = gameId;
  return q;
}

class ObjectRecognitionService {
  /**
   * A 案：认出（幂等）。
   * @returns {Promise<{created:boolean, beadId:string|null, existing:boolean, reason?:string}>}
   */
  static async recognizeObject({ gameId, saveId, objectId, recognizerId, spacetime, isTestTool = false } = {}) {
    const probeOut = (text) => { try { require('../utils/probeLogger').probe('体质-认出', text); } catch (_) { /* 静默 */ } };
    try {
      if (!saveId || !objectId || !recognizerId) {
        probeOut(`物=${objectId || '-'} 认出者=${recognizerId || '-'} 结果=失败 原因=缺参`);
        return { created: false, beadId: null, existing: false, reason: 'missing_params' };
      }
      const models = require('../models');
      const object = await models.Object.findOne({ ...(gameId ? { gameId } : {}), objectId: String(objectId) })
        .select('objectId name congenital').lean();
      if (!object) {
        probeOut(`物=${objectId} 认出者=${recognizerId} 结果=失败 原因=物不存在`);
        return { created: false, beadId: null, existing: false, reason: 'object_not_found' };
      }
      // ★2026-11-14（⑤乙·雷定「认出者取玩家当前角色」）：玩家角色在 `usercharacters`，
      //   而本服务原先只认 `characters` ⇒ 荒逆这类玩家角色恒判 `recognizer_not_found`，端详必失败。
      //   回退：Character 未命中时查 UserCharacter（**只用来确认"这是个人物"+取显示名**），
      //   `recognizerId` 原样写入珠（ownerId/eventActorIds 仍为该角色 id·不替换成别的东西）。
      let recognizer = await models.Character.findOne({ _id: String(recognizerId) }).select('_id name characterName').lean();
      let recognizerKind = 'character';
      if (!recognizer && models.UserCharacter) {
        const uc = await models.UserCharacter.findOne({ _id: String(recognizerId) }).select('_id name').lean();
        if (uc) { recognizer = { _id: uc._id, name: uc.name, characterName: uc.name }; recognizerKind = 'usercharacter'; }
      }
      if (!recognizer) {
        probeOut(`物=${objectId} 认出者=${recognizerId} 结果=失败 原因=认出者非角色`);
        return { created: false, beadId: null, existing: false, reason: 'recognizer_not_found' };
      }

      const ChronicleV2 = models.ChronicleV2;
      const existing = await ChronicleV2.findOne(_recognitionQuery({ gameId, saveId, objectId, recognizerId })).select('_id').lean();
      if (existing) {
        probeOut(`物=${objectId} 认出者=${recognizerId} 结果=幂等`);
        return { created: false, beadId: String(existing._id), existing: true };
      }

      const save = await models.UserSave.findById(saveId).lean();
      const ws = (save && save.data && save.data.worldState) || {};
      const st = spacetime || {
        year: ws.year || 1, month: ws.month || 1, day: ws.day || 1, hour: ws.hour || 0,
        sceneId: ws.currentLocation || ''
      };
      const chronicleService = require('./chronicleService');
      const recName = recognizer.characterName || recognizer.name || recognizerId;
      const bead = await chronicleService.record({
        entryId: `chnv2_rec_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
        gameId: gameId || (save && save.gameId) || '',
        saveId,
        ownerType: 'character',
        ownerId: String(recognizerId),
        eventType: 'yaobian',
        source: 'recognition',
        layer: 1,
        layerType: 'hour',
        spacetime: st,
        sceneId: st.sceneId || '',
        summary: `${recName}认出了${object.name || objectId}`,
        objectAnchor: {
          objectId: object.objectId,
          objectName: object.name || '',
          hexagram: (object.congenital && object.congenital.hexagram && object.congenital.hexagram.name) || '',
          element: (object.congenital && object.congenital.element) || ''
        },
        eventActorIds: [String(recognizerId)],
        // ★2026-11-14：测试工具产物打标记 —— 凝练队列据 metadata.testTool **跳过**（防编造叙事复发）
        metadata: { gate: 'recognition', reason: '认出', ...(isTestTool ? { testTool: true } : {}) }
      });
      probeOut(`物=${objectId} 认出者=${recognizerId} 结果=新认 珠=${bead && (bead.entryId || bead._id) ? '落' : '空'}`);
      return { created: !!bead, beadId: bead ? String(bead._id || bead.entryId || '') : null, existing: false };
    } catch (e) {
      Logger.warn('[ObjectRecognition] recognizeObject 失败（不阻塞）:', e.message);
      probeOut(`物=${objectId || '-'} 认出者=${recognizerId || '-'} 结果=失败 原因=${e.message}`);
      return { created: false, beadId: null, existing: false, reason: e.message };
    }
  }

  /**
   * 认出者集（B 案读侧·唯一实现）：objectIds → Set<认出者 id>。
   * @returns {Promise<Map<string,Set<string>>>}
   */
  static async resolveRecognizers({ gameId, saveId, objectIds } = {}) {
    const map = new Map();
    const ids = [...new Set((Array.isArray(objectIds) ? objectIds : []).map(String).filter(Boolean))];
    if (!ids.length || !saveId) return map;
    try {
      const models = require('../models');
      const q = {
        saveId,
        eventType: 'yaobian',
        source: 'recognition',
        'objectAnchor.objectId': { $in: ids }
      };
      if (gameId) q.gameId = gameId;
      const beads = await models.ChronicleV2.find(q).select('ownerId eventActorIds objectAnchor.objectId').lean();
      for (const b of beads || []) {
        const oid = b && b.objectAnchor && b.objectAnchor.objectId;
        if (!oid) continue;
        if (!map.has(String(oid))) map.set(String(oid), new Set());
        const set = map.get(String(oid));
        if (b.ownerId) set.add(String(b.ownerId));
        for (const a of (Array.isArray(b.eventActorIds) ? b.eventActorIds : [])) set.add(String(a));
      }
    } catch (e) {
      Logger.warn('[ObjectRecognition] resolveRecognizers 降级（空集）:', e.message);
    }
    return map;
  }

  /**
   * B 案：群像渲染前过滤——private 绑定仅当在场者含认出者才保留。
   * @param {Object} p
   * @param {Object[]} p.bindings 角色 nearBodyBindings（含 objectId/fameScope）
   * @param {string[]} p.presentCharacterIds 在场角色 id 集
   * @returns {Promise<{bindings:Object[], removed:number, gated:string[]}>}
   */

  /**
   * B 案**同步应用**（供同步渲染链使用——dialoguePromptBuilder.build/_appendSceneCharacterContext
   *   是同步静态·其 16 处调用方不可改签名 ⇒ 认出者集在异步边界（dialogueService.buildPrompt）预取，
   *   此处只做纯过滤（判例㉑：query 与 apply 分离·query 唯一在 resolveRecognizers）。
   */
  static applyRecognitionGate({ bindings, presentCharacterIds, recognizersByObjectId, spreadByObjectId, probe = true } = {}) {
    const list = Array.isArray(bindings) ? bindings : [];
    const present = new Set((presentCharacterIds || []).map(String));
    const privateItems = list.filter((b) => b && b.fameScope && b.fameScope.kind === 'private');
    if (!privateItems.length) return { bindings: list, removed: 0, gated: [] };
    const recMap = recognizersByObjectId && typeof recognizersByObjectId === 'object' ? recognizersByObjectId : {};
    const kept = [];
    const gated = [];
    for (const b of list) {
      const isPrivate = b && b.fameScope && b.fameScope.kind === 'private';
      if (!isPrivate) { kept.push(b); continue; }
      const recs = recMap[String(b.objectId)] || [];
      const knownHere = recs.map(String).some((id) => present.has(id));
      // ★N-3（雷 2026-11-13 骨架联动）：大势收录/钦定命中 ⇒ 天下皆知 ⇒ 认出闸放行（不逆流）
      const spreadHere = !!(spreadByObjectId && spreadByObjectId[String(b.objectId)]);
      if (knownHere || spreadHere) kept.push(b);
      else gated.push(String(b.objectId || b.name || '?'));
    }
    if (probe) {
      try {
        require('../utils/probeLogger').probe('体质-认出闸', '件=' + list.length + ' 私密=' + privateItems.length + ' 过=' + kept.length + ' 拦=' + gated.length + (gated.length ? ' 拦件=' + gated.join(',') : ''));
      } catch (_) { /* 静默 */ }
    }
    return { bindings: kept, removed: list.length - kept.length, gated };
  }

  static async filterPrivateBindings({ gameId, saveId, bindings, presentCharacterIds } = {}) {
    const list = Array.isArray(bindings) ? bindings : [];
    const present = new Set((presentCharacterIds || []).map(String));
    const privateItems = list.filter((b) => b && b.fameScope && b.fameScope.kind === 'private');
    if (!privateItems.length) return { bindings: list, removed: 0, gated: [] };

    const recMap = await this.resolveRecognizers({
      gameId, saveId,
      objectIds: privateItems.map((b) => b.objectId)
    });
    const kept = [];
    const gated = [];
    for (const b of list) {
      const isPrivate = b && b.fameScope && b.fameScope.kind === 'private';
      if (!isPrivate) { kept.push(b); continue; }
      const recs = recMap.get(String(b.objectId)) || new Set();
      const knownHere = [...recs].some((id) => present.has(id));
      if (knownHere) kept.push(b);
      else gated.push(String(b.objectId || b.name || '?'));
    }
    try {
      const { probe } = require('../utils/probeLogger');
      probe('体质-认出闸', `件=${list.length} 私密=${privateItems.length} 过=${kept.length} 拦=${gated.length}${gated.length ? ' 拦件=' + gated.join(',') : ''}`);
    } catch (_) { /* 静默 */ }
    return { bindings: kept, removed: list.length - kept.length, gated };
  }
}

module.exports = ObjectRecognitionService;
