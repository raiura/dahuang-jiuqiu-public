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
    let recognitionRecordStarted = false;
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
      const existing = await ChronicleV2.findOne(_recognitionQuery({ gameId, saveId, objectId, recognizerId }))
        .select('_id entryId metadata.coordTrace').lean();
      if (existing) {
        const oldTrace = existing.metadata?.coordTrace || null;
        probeOut(`物=${objectId} 认出者=${recognizerId} 档=${saveId} 书=${gameId || ''} 工具=${isTestTool ? '测试' : '接口'} isTestTool=${!!isTestTool}`
          + ` 结果=幂等 entryId=${existing.entryId || null} errorStage=null`
          + (oldTrace
            ? ` trace=${JSON.stringify(oldTrace)} writer=${oldTrace.writer || null} version=${oldTrace.version ?? null}`
              + ` asOf=${JSON.stringify(oldTrace.asOf || null)} timeSource=${oldTrace.timeSource || null}`
              + ` sceneSource=${oldTrace.sceneSource || null} missing=${JSON.stringify(oldTrace.missing || null)}`
              + ` invalid=${JSON.stringify(oldTrace.invalid || null)}`
            : ' trace=legacy-unattributed writer=legacy-unattributed version=null asOf=null timeSource=null sceneSource=null missing=null invalid=null'));
        return { created: false, beadId: String(existing._id), existing: true };
      }

      const save = await models.UserSave.findById(saveId).lean();
      const ws = (save && save.data && save.data.worldState) || {};
      const isCoordinateObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
      const cloneCoordinate = (value, seen = new Map()) => {
        if (value === null || typeof value !== 'object') return value;
        if (seen.has(value)) return '[Circular]';
        seen.set(value, true);
        if (Array.isArray(value)) return value.map((item) => cloneCoordinate(item, seen));
        const out = {};
        for (const key of Object.keys(value)) out[key] = cloneCoordinate(value[key], seen);
        return out;
      };
      const serializableInvalid = (value) => {
        if (typeof value === 'number' && !Number.isFinite(value)) {
          if (Number.isNaN(value)) return '[NaN]';
          return value > 0 ? '[Infinity]' : '[-Infinity]';
        }
        if (typeof value === 'bigint') return String(value);
        if (value && typeof value === 'object') return cloneCoordinate(value);
        return value;
      };
      // Mixed 默认 minimize 会剥空 POJO；非 POJO 空坐标对象落库仍为 {}，不改公共 Schema。
      class CoordTraceEmptyObject {}
      const preserveEmptyCoordinateObject = (value) => (
        isCoordinateObject(value) && Object.keys(value).length === 0 ? new CoordTraceEmptyObject() : value
      );
      // 先快照 caller 输入，再只在克隆输出上剥离非法键/补场景空值。
      const explicitSpacetime = isCoordinateObject(spacetime) ? cloneCoordinate(spacetime) : null;
      const saveGameTime = isCoordinateObject(ws.gameTime) ? cloneCoordinate(ws.gameTime) : null;
      const sourceReadAt = new Date().toISOString();
      const playerCharacterId = save?.data?.userCharacter?.characterId;
      const currentPlayerMatched = !!playerCharacterId && String(playerCharacterId) === String(recognizerId);
      const timeSource = explicitSpacetime
        ? 'explicit-spacetime'
        : (saveGameTime ? 'save-gameTime' : 'missing');
      const timeInput = timeSource === 'explicit-spacetime'
        ? explicitSpacetime
        : (timeSource === 'save-gameTime' ? saveGameTime : {});
      const st = {};
      for (const key of ['origin', 'epoch', 'cycle', 'era', 'moment', 'hourName', 'calendarName']) {
        if (Object.prototype.hasOwnProperty.call(timeInput, key)) st[key] = cloneCoordinate(timeInput[key]);
      }
      const missing = { time: [], scene: null };
      const invalid = { time: {}, scene: null };
      for (const key of ['year', 'month', 'day', 'hour']) {
        const value = timeInput[key];
        if (!Object.prototype.hasOwnProperty.call(timeInput, key) || value === null || value === undefined) {
          missing.time.push(key);
          continue;
        }
        const valid = key === 'hour'
          ? Number.isInteger(value) && value >= 0 && value <= 11
          : Number.isFinite(value) && Number.isInteger(value);
        if (!valid) {
          invalid.time[key] = serializableInvalid(value);
          continue;
        }
        st[key] = value;
      }

      let sceneCandidate;
      let sceneBasis;
      let emptySceneReason;
      if (explicitSpacetime) {
        sceneCandidate = explicitSpacetime.sceneId;
        sceneBasis = 'explicit-spacetime';
        emptySceneReason = 'explicit-scene-empty';
      } else if (currentPlayerMatched) {
        sceneCandidate = ws.currentLocation;
        sceneBasis = 'save-currentLocation';
        emptySceneReason = 'save-currentLocation-empty';
      } else {
        sceneCandidate = null;
        sceneBasis = 'missing';
        emptySceneReason = 'recognizer-location-unproven';
      }
      let selectedSceneId = '';
      let sceneSource = 'missing';
      if (typeof sceneCandidate === 'string' && sceneCandidate.trim()) {
        selectedSceneId = sceneCandidate;
        sceneSource = sceneBasis;
      } else if (sceneCandidate === null || sceneCandidate === undefined
        || (typeof sceneCandidate === 'string' && !sceneCandidate.trim())) {
        missing.scene = emptySceneReason;
      } else {
        invalid.scene = serializableInvalid(sceneCandidate);
      }
      st.sceneId = selectedSceneId;
      const coordTrace = {
        writer: 'objectRecognitionService.recognizeObject#recognition',
        version: 1,
        timeSource,
        sceneSource,
        missing,
        invalid,
        inputs: {
          explicitSpacetime: cloneCoordinate(explicitSpacetime),
          saveGameTime: cloneCoordinate(saveGameTime),
          saveCurrentLocation: ws.currentLocation === undefined ? null : cloneCoordinate(ws.currentLocation),
          currentPlayerMatched
        },
        asOf: { sourceReadAt, eventTimeRef: 'spacetime', persistedAtRef: 'createdAt' },
        links: {}
      };
      coordTrace.invalid.time = preserveEmptyCoordinateObject(coordTrace.invalid.time);
      coordTrace.inputs.explicitSpacetime = preserveEmptyCoordinateObject(coordTrace.inputs.explicitSpacetime);
      coordTrace.inputs.saveGameTime = preserveEmptyCoordinateObject(coordTrace.inputs.saveGameTime);
      coordTrace.links = preserveEmptyCoordinateObject(coordTrace.links);
      const chronicleService = require('./chronicleService');
      const recName = recognizer.characterName || recognizer.name || recognizerId;
      recognitionRecordStarted = true;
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
        sceneId: selectedSceneId,
        summary: `${recName}认出了${object.name || objectId}`,
        objectAnchor: {
          objectId: object.objectId,
          objectName: object.name || '',
          hexagram: (object.congenital && object.congenital.hexagram && object.congenital.hexagram.name) || '',
          element: (object.congenital && object.congenital.element) || ''
        },
        eventActorIds: [String(recognizerId)],
        // ★2026-11-14：测试工具产物打标记 —— 凝练队列据 metadata.testTool **跳过**（防编造叙事复发）
        metadata: { gate: 'recognition', reason: '认出', ...(isTestTool ? { testTool: true } : {}), coordTrace }
      });
      probeOut(`物=${objectId} 认出者=${recognizerId} 档=${saveId} 书=${gameId || (save && save.gameId) || ''}`
        + ` 工具=${isTestTool ? '测试' : '接口'} isTestTool=${!!isTestTool} 结果=新认`
        + ` entryId=${bead?.entryId || null} errorStage=null writer=${coordTrace.writer} version=1`
        + ` timeSource=${coordTrace.timeSource} sceneSource=${coordTrace.sceneSource}`
        + ` missing=${JSON.stringify(coordTrace.missing)} invalid=${JSON.stringify(coordTrace.invalid)}`
        + ` asOf=${JSON.stringify(coordTrace.asOf)}`);
      return { created: !!bead, beadId: bead ? String(bead._id || bead.entryId || '') : null, existing: false };
    } catch (e) {
      const errorStage = recognitionRecordStarted ? 'recognition-record' : null;
      Logger.warn('[ObjectRecognition] recognizeObject 失败（不阻塞）:', e.message);
      probeOut(`物=${objectId || '-'} 认出者=${recognizerId || '-'} 档=${saveId || '-'} 书=${gameId || '-'}`
        + ` 工具=${isTestTool ? '测试' : '接口'} isTestTool=${!!isTestTool} 结果=失败 原因=${e.message}`
        + ` entryId=null errorStage=${errorStage}`);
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
