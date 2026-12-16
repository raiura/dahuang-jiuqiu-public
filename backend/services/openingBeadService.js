/**
 * openingBeadService —— 开场珠物化（唯一写口 · P3b）
 *
 * 依据：DESIGN-20261112-OPENING-ARCH §四/§五 / MASTER-20261112-OPENING-ARCH §2.3
 *
 * ── 职责 ────────────────────────────────────────────────────────────────
 *   ① 开档后（`POST /api/user/saves` 保存成功）按**实际出生地**选中开场实例，把
 *   `config.opening.sequence[].beads[]` 物化为 chronicle-v2 珠组，并写档级账本
 *   `data.opening = {version, instanceId, startSceneId, playedAt, factsInjectedAt, beads}`。
 *   ② ★TD-20261213-V20-ONESHOT（W-2）：`markFactsInjected({saveId, ...})` —— 一次性消费标记
 *   **唯一写口**（`factsInjectedAt` + additive `factsInjectedIds`；幂等；失败静默+针）。
 *   写口由 `dialogueService.generateResponse` **回包成功后**调（装配期零写库）。
 *
 * ── 不变量（DESIGN §四）─────────────────────────────────────────────────
 *   · 一档一实例一组珠；幂等键 = saveId + instanceId + key（重复物化 0 新增）
 *   · 珠文本 = 作者脚本逐字；不编设定；`metadata.opening` 标记（凝练豁免、读口取数用）
 *   · 未命中实例（未配开场的出生地）⇒ `instanceId:null`、0 珠（诚实直入）
 *   · 失败**不阻断开档**：逐颗降级 + 探针留痕，账本仍记账
 *   · **不新增 eventType/ownerType/source 值**（Q3/Q9 定音）
 *
 * @module services/openingBeadService
 */
'use strict';

const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');

/** 档级账本版本（DESIGN §七） */
const OPENING_LEDGER_VERSION = 2;

/**
 * 开档时刻时空（worldState.gameTime → 珠 spacetime）。
 * @param {Object} gameTime
 * @returns {Object|undefined}
 */
function _spacetimeOf(gameTime) {
  if (!gameTime || typeof gameTime !== 'object') return undefined;
  return {
    year: gameTime.year,
    month: gameTime.month,
    day: gameTime.day,
    hour: gameTime.hour,
    elapsedHours: gameTime.elapsedHours || 0
  };
}

/**
 * 按 `companionRef`（角色名）解析世界角色（本书优先，缺则全局按名）。
 * @param {String} gameId
 * @param {String} ref
 * @returns {Promise<Object|null>}
 */
async function _resolveCompanion(gameId, ref) {
  const name = typeof ref === 'string' ? ref.trim() : '';
  if (!name) return null;
  const { Character } = require('../models');
  const or = [{ name }, { characterName: name }];
  if (gameId) {
    const scoped = await Character.findOne({ gameId, $or: or })
      .sort({ _id: 1 })                                   // 确定性：同名多条取 _id 升序
      .select('_id name characterName').lean();
    if (scoped) return scoped;
  }
  return Character.findOne({ $or: or }).sort({ _id: 1 }).select('_id name characterName').lean();
}

/**
 * 账本（无实例 / 失败时的诚实形状）。
 * @param {String} startSceneId
 * @param {String|null} instanceId
 * @returns {Object}
 */
function _emptyLedger(startSceneId, instanceId = null) {
  return {
    version: OPENING_LEDGER_VERSION,
    instanceId,
    startSceneId: String(startSceneId || ''),
    startSceneName: '',
    playedAt: null,
    factsInjectedAt: null,
    beads: {}
  };
}

/**
 * 作者脚本变量替换（v1 白名单：`{{startScene}}`）。
 * 缺值 ⇒ 回落「此地」（不抛错、不留占位符）。
 * @param {String} text
 * @param {{startScene?:String}} vars
 * @returns {String}
 */
function _applyVars(text, vars = {}) {
  const s = text == null ? '' : String(text);
  const startScene = String(vars.startScene || '').trim() || '此地';
  return s.replace(/\{\{\s*startScene\s*\}\}/g, startScene);
}

/**
 * 取出生地场景名（变量替换用；查不到 ⇒ ''，由 _applyVars 回落「此地」）。
 * @param {String} gameId
 * @param {String} sceneId
 * @returns {Promise<String>}
 */
async function _resolveSceneName(gameId, sceneId) {
  if (!gameId || !sceneId) return '';
  try {
    const { Scene } = require('../models');
    const s = await Scene.findOne({ gameId, sceneId }).select('sceneName').lean();
    return (s && s.sceneName) || '';
  } catch (_) {
    return '';
  }
}

/**
 * 物化开场珠组（幂等写口）。
 *
 * @param {Object} p
 * @param {Object} p.save - 已保存的 UserSave 文档（需 `_id`/`gameId`）
 * @param {Object} [p.saveData] - 建档用的 data 对象（可含 worldState；缺省取 save.data）
 * @param {String|Object} p.gameId
 * @param {Object} p.gameDoc - Game 文档（lean 亦可）；用于 `getOpeningConfig` 的 slug 精确匹配
 * @returns {Promise<Object|null>} 账本（null = 无 saveId，未动作）
 */
async function materialize({ save, saveData, gameId, gameDoc } = {}) {
  const saveId = save && save._id ? String(save._id) : '';
  if (!saveId) return null;
  const data = saveData || (save && save.data) || {};
  const startSceneId = String((data.worldState && data.worldState.currentLocation) || '').trim();
  const gameIdStr = String((gameId || (save && save.gameId) || ''));

  let ledger = _emptyLedger(startSceneId);
  try {
    // 1) 取开场配置（真库 → 模板 → 旧 prologue 合成；唯一入口）
    const PrologueConfig = require('./prologueConfigService');
    const cfg = gameDoc ? PrologueConfig.getOpeningConfig(gameDoc, gameDoc.slug) : null;

    // 2) 按实际出生地选实例（唯一选择器）
    const { selectOpeningInstance } = require('./openingSelector');
    const picked = selectOpeningInstance(cfg, startSceneId);
    const instance = picked.instance;
    if (!instance) {
      // 未配开场 / 无出生地 ⇒ 诚实直入（0 珠）
      ledger = _emptyLedger(startSceneId, null);
      await _persistLedger(saveId, data, ledger);
      probe('开场-物化', `档=…${saveId.slice(-6)} 出生地=${startSceneId || '-'} 实例=无 匹配=${picked.matchType} 珠=0/0 失败=0`);
      return ledger;
    }

    ledger.instanceId = String(instance.id).trim();
    const specs = Array.isArray(instance.beads) ? instance.beads : [];
    const spacetime = _spacetimeOf(data.worldState && data.worldState.gameTime);
    // ★G-1/B 案：出生地场景名（变量 {{startScene}} 替换；缺 ⇒ 「此地」）
    const startSceneName = await _resolveSceneName(gameIdStr, startSceneId);
    ledger.startSceneName = startSceneName;

    // 3) 角色解析（companion / player）
    const companion = instance.companionRef ? await _resolveCompanion(gameIdStr, instance.companionRef) : null;
    if (instance.companionRef && !companion) {
      probe('开场-companion缺', `档=…${saveId.slice(-6)} 伴=${instance.companionRef} 因=书内无同名角色`);
    }
    let playerOwnerId = '';
    try {
      const player = await require('./ownerResolver').resolvePlayerOwnerForSave({ saveId });
      // ★P1 D-13：ownerResolver 不做属主校验；`playerCharacter` 必须落在 usercharacters 集合
      //   （NPC 转主角时 characterId 可能是 Character._id ⇒ ownerType/集合错配）⇒ 轻闸一次（只读）
      if (player && player.ownerId) {
        const { UserCharacter } = require('../models');
        const uc = await UserCharacter.findOne({ _id: player.ownerId, userId: save.userId })
          .select('_id').lean();
        if (uc) playerOwnerId = String(player.ownerId);
        else probe('开场-玩家珠跳过', `档=…${saveId.slice(-6)} 因=UC归属/类型不符 ownerId=${player.ownerId}`);
      }
    } catch (e) {
      Logger.warn('[OpeningBead] 玩家归属解析失败（降级不写玩家珠）:', e.message);
    }

    // 4) 逐颗物化（幂等：账本已有 entryId / 库内已有同 instance+key ⇒ 复用）
    const { ChronicleV2 } = require('../models');
    const ChronicleService = require('./chronicleService');
    let created = 0;
    let reused = 0;
    const failed = [];

    for (const spec of specs) {
      const key = spec && typeof spec.key === 'string' ? spec.key.trim() : '';
      if (!key) continue;
      const role = spec.role;
      if (role !== 'scene' && role !== 'companion' && role !== 'player') continue;

      // 依赖缺失 ⇒ 跳过（诚实降级）
      if (role === 'companion' && !companion) { failed.push(`${key}:缺companion`); continue; }
      if (role === 'player' && !playerOwnerId) { failed.push(`${key}:缺player`); continue; }

      // 幂等（账本 / 库内双判）
      let entryId = (ledger.beads && ledger.beads[key]) || '';
      if (!entryId) {
        const exists = await ChronicleV2.findOne({
          saveId,
          'metadata.opening.instanceId': ledger.instanceId,
          'metadata.opening.key': key
        }).select('entryId').lean();
        if (exists && exists.entryId) entryId = exists.entryId;
      }
      if (entryId) { ledger.beads[key] = entryId; reused += 1; continue; }

      const bead = {
        gameId: gameIdStr,
        saveId,
        layerType: 'hour',
        spacetime,
        narrativeDensity: 'flesh',
        summary: _applyVars(String(spec.summary || '').trim() || String(spec.title || '').trim() || key, { startScene: startSceneName }),
        flesh: spec.flesh != null ? _applyVars(String(spec.flesh), { startScene: startSceneName }) : undefined,
        beadType: spec.beadType != null ? String(spec.beadType) : '',
        eventType: String(spec.eventType || '').trim() || 'event_trigger',
        source: role === 'player' ? 'first_meeting' : 'author',
        qianlong: role === 'player' ? false : undefined,
        metadata: {
          opening: {
            version: OPENING_LEDGER_VERSION,
            instanceId: ledger.instanceId,
            key,
            title: String(spec.title || '').trim(),     // ★chronicle 无 title 字段；标题随 metadata 落（P1 D-1）
            startSceneId
          }
        }
      };

      if (role === 'scene') {
        bead.ownerType = 'scene';
        bead.ownerId = startSceneId;                     // 出生地即开场地（sceneRef:'start'）
      } else if (role === 'companion') {
        bead.ownerType = 'character';
        bead.ownerId = String(companion._id);
        bead.targetCharIds = playerOwnerId ? [playerOwnerId] : undefined;
      } else {
        bead.ownerType = 'playerCharacter';
        bead.ownerId = playerOwnerId;
        bead.targetCharIds = companion ? [String(companion._id)] : undefined;
      }

      try {
        const createdBead = await ChronicleService.record(bead);
        entryId = createdBead && createdBead.entryId ? createdBead.entryId : '';
        if (entryId) { ledger.beads[key] = entryId; created += 1; }
      } catch (e) {
        failed.push(`${key}:${String(e.message || e).slice(0, 40)}`);
        Logger.warn(`[OpeningBead] 珠「${key}」写入失败（降级继续）:`, e.message);
      }
    }

    await _persistLedger(saveId, data, ledger);
    probe('开场-物化',
      `档=…${saveId.slice(-6)} 出生地=${startSceneId || '-'} 实例=${ledger.instanceId} 匹配=${picked.matchType} 珠=${created}新/${reused}复用 失败=${failed.length}${failed.length ? ' [' + failed.join('|') + ']' : ''}`);
    return ledger;
  } catch (e) {
    // 兜底：物化失败不阻断开档（DESIGN §五）
    Logger.error('[OpeningBead] 开场物化失败（非阻塞）:', e.message);
    try {
      probe('开场-物化失败', `档=…${saveId.slice(-6)} 出生地=${startSceneId || '-'} 因=${String(e.message || '').slice(0, 80)}`);
    } catch (_) { /* 埋点静默 */ }
    await _persistLedger(saveId, data, ledger);
    return ledger;
  }
}

/**
 * 一次性消费标记（★TD-20261213-V20-ONESHOT · W-2 · **唯一写口**）
 *
 * 语义：本轮开场既定事实**确实注入过**（`openingFactsInjected === true`）⇒ 记账，之后
 *   `openingFactService.build()` 的读闸（W-1）见到该标记即返回空 ⇒ 交给召回（记忆段 + 凝练）。
 *
 * 位次：由 `dialogueService.generateResponse` 在 **AI 回包成功之后**调用（**不在装配期**：
 *   `build`/`_buildSaveContext` 内零写库 —— MASTER:98 / DESIGN:157）。
 *
 * 形状（additive · 零 Schema 改动；`data.opening` 是 Mixed）：
 *   · `data.opening.factsInjectedAt`：首次注入时刻（**幂等**：已非空不覆盖）
 *   · `data.opening.factsInjectedIds`：本轮注入的 fact id 列表（可选 additive；无 id 不写空壳）
 *
 * 失败语义：**静默 + 针**，绝不阻断回包（下一轮自然重注；最坏代价 = 多注一次）。
 *
 * @param {Object} p
 * @param {String} p.saveId - 档 ID（缺失 ⇒ 不动作返回 false）
 * @param {Array}  [p.facts] - 注入的 facts（元素 `{id}` 或裸 id；与 `ids` 二选一）
 * @param {Array}  [p.ids] - 注入的 fact id 列表（优先；`buildPromptResult.openingFactIds` 直传）
 * @returns {Promise<Boolean>} true = 本次写入成功；false = 幂等跳过 / 无档 / 失败（均不抛）
 */
async function markFactsInjected({ saveId, facts = null, ids = null } = {}) {
  const sid = saveId ? String(saveId) : '';
  if (!sid) return false;
  const idList = Array.isArray(ids)
    ? ids.map((x) => String(x == null ? '' : x)).filter(Boolean)
    : (Array.isArray(facts)
      ? facts.map((f) => String((f && typeof f === 'object') ? (f.id || '') : (f == null ? '' : f))).filter(Boolean)
      : []);
  const set = { 'data.opening.factsInjectedAt': new Date() };
  // additive：无 id 不写空数组（诚实缺省，不造空壳）
  if (idList.length) set['data.opening.factsInjectedIds'] = idList;
  try {
    const { UserSave } = require('../models');
    // ★幂等（"首写即挂住"）：只有槽位仍空（null / 缺键）且账本实例在册时才写 ⇒ 已非空不覆盖。
    const r = await UserSave.updateOne(
      {
        _id: sid,
        'data.opening.instanceId': { $exists: true, $ne: null },
        'data.opening.factsInjectedAt': null
      },
      { $set: set }
    );
    const written = !!(r && ((r.modifiedCount || 0) > 0 || (r.nModified || 0) > 0));
    try {
      probe('序章-既定事实-一次性', `档=…${sid.slice(-6)} 标记=${written ? '写' : '跳过'} ids=${idList.length}`);
    } catch (_) { /* 埋点静默 */ }
    return written;
  } catch (e) {
    Logger.warn('[OpeningBead] 一次性标记写入失败（静默·不阻断回包）:', e.message);
    try {
      probe('序章-既定事实-一次性', `档=…${sid.slice(-6)} 标记=失败 因=${String(e.message || '').slice(0, 60)}`);
    } catch (_) { /* 埋点静默 */ }
    return false;
  }
}

/**
 * 写账本：库 + 内存 data（供 POST 响应回带）。
 * @param {String} saveId
 * @param {Object} data
 * @param {Object} ledger
 */
async function _persistLedger(saveId, data, ledger) {
  try {
    const { UserSave } = require('../models');
    await UserSave.updateOne({ _id: saveId }, { $set: { 'data.opening': ledger } });
  } catch (e) {
    Logger.warn('[OpeningBead] 账本落库失败（响应仍回带内存账本）:', e.message);
  }
  if (data && typeof data === 'object') data.opening = ledger;
}

module.exports = { materialize, markFactsInjected, OPENING_LEDGER_VERSION };
