/**
 * CharacterAgent — 角色独立感知 Agent（千目凝珠 Phase 0 · TD-P2；Phase 1 · TD-P1A 框架化）
 *
 * 职责：
 *   1. 加载角色的独立上下文（她的记忆、她的卦象、她的独白）
 *   2. 运行四层共振（xiangResonance，零 AI）
 *   3. 输出她的感知结果（她看到了什么、感受到了什么）
 *
 * 不负责：
 *   - 生成对话台词（台词由大模型读剧本后现场决定——大模型才是导演）
 *   - 与其他角色交互（跨角色错卦由 ScriptwriterAgent 检测）
 *
 * TD-P1A 框架化（SPRINT-31，2026-07-31 雷定音）：
 *   静态类 → 可实例化 Agent：超时保护 + 有限重试 + 单角色失败降级为空感知
 *   （不再因一个角色的 DB 异常拖垮整场角色层构建）。
 *   调用方：SharedContextBuilder（唯一生产入口，ALIGN-02）。
 *
 * 哲学根基：docs/元册/19-千目凝珠·分布式叙事本体论.md §3.2 原则一
 *   "每个角色都在用自己的坐标系去解同一道题"——
 *   每个 Agent 的上下文只包含她的记忆，不注入其他角色的珠子。
 *
 * @module services/CharacterAgent
 */

'use strict';

const models = require('../models');
const { genderShort, buildPlayerAnchorLine } = require('../utils/genderPromptSupport');
const Logger = require('../utils/logger');
const DialoguePromptBuilder = require('./dialoguePromptBuilder');
const ModelProvider = require('./modelProvider');
const RecallByTimeWindow = require('./recallByTimeWindow');

/**
 * ★canonical prompt 指纹（**唯一来源**·判例㉑）：固定两键 + 固定键序 ⇒ 同一份 prompt 必得同一 sha1。
 * ★只取 `{system,user}` 两键（挂在该对象上的其它属性**不进指纹**）。
 */
function canonicalPromptDigest(prompt) {
  const p = (prompt && typeof prompt === 'object') ? prompt : { system: String(prompt || ''), user: '' };
  return require('crypto').createHash('sha1')
    .update(JSON.stringify({ system: String(p.system || ''), user: String(p.user || '') }))
    .digest('hex');
}

/** OUTPUTPROVENANCE：selfBeads/qianlongRoad 两层 map 共用的最小观外证明集。 */
function offstageMetadataField(metadata) {
  const md = metadata && typeof metadata === 'object' ? metadata : null;
  if (!md) return {};
  const out = {};
  if (md.offstage !== undefined) out.offstage = md.offstage;
  if (Array.isArray(md.coupledWith)) out.coupledWith = [...md.coupledWith];
  if (md.socialMeta?.relatedNPC) out.socialMeta = { relatedNPC: md.socialMeta.relatedNPC };
  if (md.relatedNPC) out.relatedNPC = md.relatedNPC;
  return Object.keys(out).length ? { metadata: out } : {};
}

function offstageParticipantsField(bead) {
  return Array.isArray(bead?.participants) ? { participants: [...bead.participants] } : {};
}

class CharacterAgent {

  /**
   * @param {Object} [options]
   * @param {Number} [options.timeout=10000] - 零 AI 感知组装超时（ms），超时按失败处理
   * @param {Number} [options.retries=1] - 零 AI 组装失败重试次数（不含首次）
   * @param {Number} [options.thoughtTimeout=20000] - 思考层超时（ms）——TD-QMZ-1677FIX 问题B①：
   *  8s→20s。契约暗卫侦察：DeepSeek 实测响应 17s（主对话 timeout=120s 同刻请求成功），
   *  8s 窗口必 abort（stream has been aborted = axios timeout abort，先例 `timeout: 180000` 的 axios abort 注释·SubjectiveSensingService.js 原 :246·今 :573）。
   *  思考层独立运行于外层 _withTimeout 之外，放宽不触发二次竞态。
   */
  constructor({ timeout = 10000, retries = 1, thoughtTimeout = 20000 } = {}) {
    this.timeout = timeout;
    this.retries = retries;
    this.thoughtTimeout = thoughtTimeout;
  }

  /**
   * 角色独立感知（带超时保护 + 重试 + 降级）
   * @param {Object} params
   * @param {String} params.gameId / saveId
   * @param {Object} params.character - 角色文档（在场角色）
   * @param {Object} params.sceneContext - 场景上下文
   * @param {String} params.playerMessage - 玩家输入
   * @param {Object} [params.aiSettings] - AI 配置（方向B 思考层使用）
   * @returns {Object} { characterId, characterName, hexagram, perception }
   *   失败降级时 perception.degraded = true，各字段为空安全值
   *
   * TD-QMZ-1677FIX FIX-1（雷定音 2026-08-10）：思考层解耦
   *   思考层（方向B AI 思考）原先运行在 _perceive 内部、外层 _withTimeout(10s) 之内，
   *   与 ModelProvider.condense 自身 10s 超时同秒竞态——思考一卡，外层超时先赢，
   *   整颗感知珠（零 AI 的记忆/共振/心境/卦象）被整体丢弃，违背「思考失败只回退 thoughts」。
   *   现改为：零 AI 组装在 _withTimeout 内（失败走重试/降级），思考层在超时与重试循环【之外】
   *   独立运行（自带较短超时，单次尝试不重试），失败只置空 thoughts。
   */
  async perceive(params = {}) {
    const character = params.character || {};
    const characterId = String(character._id || character.id || '');
    const characterName = character.characterName || character.name || '无名';

    // ★★TD-20261126-MULTIACTOR-PROBE（批0 · F-47）· 多体覆盖观测旁路上下文
    //   `sceneLayer.__multiActorObs` = `SharedContextBuilder` 挂的**非枚举**轮上下文
    //   （开关关 ⇒ 该键不存在 ⇒ 本方法只有一次属性读，零查询零写盘）。
    //   存在 ⇒ `perceive` 返回前落一行 `多体-覆盖`（用**最终** `base.perception`；失败静默）。
    const multiActorRoundCtx = params.sceneContext && params.sceneContext.__multiActorObs;
    const observePerception = async (perception, extras = {}) => {
      if (!multiActorRoundCtx) return;
      try {
        await require('./multiActorObserver').recordPerception({
          roundCtx: multiActorRoundCtx,
          actorId: characterId,
          actorName: characterName,
          perception,
          ...extras
        });
      } catch (_) { /* 观测静默：探针不是业务 */ }
    };

    // ① 零 AI 感知组装（DB 查询 + 四层共振 + 心境 + 历史）——外层超时保护 + 有限重试
    let lastErr = null;
    let base = null;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        base = await this._withTimeout(this._perceive(params), this.timeout);
        break;
      } catch (err) {
        lastErr = err;
        Logger.warn(`[CharacterAgent] ${characterName} 感知第 ${attempt + 1} 次失败:`, err.message);
      }
    }

    // 零 AI 组装失败 → 错误降级：空感知（TD-P1A——单角色失败不拖垮整场角色层构建）
    if (!base) {
      Logger.warn(`[CharacterAgent] ${characterName} 感知降级为空感知:`, lastErr?.message);
      const degradedResult = {
        characterId,
        characterName,
        hexagram: '',
        perception: {
          resonance: null,
          selfBeads: [],
          sceneBeads: [],   // TD-P39P1：降级态也显式补 sceneBeads:[]，两态契约一致
          crossBeads: [],
          moodHint: '',
          narrativeArc: '',
          currentActivity: character.currentActivity || '',
          thoughts: null,   // TD-QMZ-1677FIX FIX-1：降级态也显式补 thoughts:null，两态契约一致
          degraded: true
        }
      };
      // ★多体探针：降级也要落行（否则 MC-1 漏行；reason 给明确枚举 `perception_degraded`）
      await observePerception(degradedResult.perception, { degraded: true, gateStatus: 'not_activated' });
      return degradedResult;
    }

    // ② 思考层独立运行（_withTimeout 与 retry 循环之外）——自带较短超时，单次尝试不重试
    //    失败 → thoughts = null（方向A回退，下游无感）
    // ★多体探针旁路：thoughtObs = `_generateThoughts` 挂的 {platesCount, plateIds, ownerScoped,
    //   parseStatus, claimsTotal} 只读摘要；gateStatus = pass|reject|no_thoughts|not_activated。
    let thoughtObs = null;
    let gateStatus = 'not_activated';
    try {
      const thoughtResult = await CharacterAgent._withTimeoutImpl(
        CharacterAgent._generateThoughts({
          character,
          sceneContext: params.sceneContext || {},
          playerMessage: params.playerMessage || '',
          playerCharacter: params.userCharacter || params.playerCharacter || null,
          perception: base.perception,
          aiSettings: params.aiSettings || null,
          saveId: params.saveId || '',   // TD-QMZ-1677FIX FIX-4：检查点日志定位用
          gameId: params.gameId || '',
          userId: params.userId || null,  // ★2026-10-18 向量语义兜底（按需提取补充层）：embedding 走预设链（须 userId）
          presentCharacterIds: Array.isArray(params.presentCharacterIds) ? params.presentCharacterIds : null
        }),
        this.thoughtTimeout
      );
      // ★旁路（2026-11-12）：从 thoughts 摘出 identityCard，挂 perceive 顶层；不进 perception（避免落珠）
      // ★★TD-20261126-MULTIACTOR-PROBE：**先摘观测旁路键，再走 gate/赋值**——
      //   该键不得进入 `perception.thoughts`/珠/Prompt（摘除后与未挂时逐字同形）。
      thoughtObs = (thoughtResult && typeof thoughtResult === 'object' && thoughtResult.__multiActorObs) || null;
      if (thoughtResult && typeof thoughtResult === 'object') delete thoughtResult.__multiActorObs;
      base.identityCard = (thoughtResult && thoughtResult.__identityCard) || '';
      if (thoughtResult) delete thoughtResult.__identityCard;
      const gatedThoughtResult = CharacterAgent._gateCurrentTripThoughts({
        thoughts: thoughtResult, perception: base.perception, character, sceneContext: params.sceneContext || {}
      });
      // ★★F-44 数字/时间事实闸（甲-2 改模糊）：**CURRENTTRIP 总闸之后、perception 赋值之前**——
      //   从旁路键取当轮素材并摘除，只给 `present/draft` 里**素材无源**的硬数字前置「约」；
      //   不整条拒用（`would_reject` 只作观察）、不依赖 CURRENTTRIP、零 AI 调用。
      //   ★顺序含义：CURRENTTRIP 拒绝时 thoughts=null ⇒ 本闸原样透传（不引入新拒用路径）。
      const numberGatedThoughtResult = CharacterAgent._gateThoughtNumbers({
        thoughts: gatedThoughtResult, character
      });
      base.perception.thoughts = numberGatedThoughtResult;
      // ★多体探针：Q8 闸结果只读摘要（CURRENTTRIP 活跃才进闸；拒绝时 thoughts=null）
      if (base.perception.currentTrip) gateStatus = gatedThoughtResult ? 'pass' : 'reject';
      // F1（2026-09-02 雷定音·主观粒度下放息级）：moodHint 优先读思考层 thoughts.present——
      // 让【她方才的内心】与剧本师【此刻】同源、同息级（逐轮鲜活），不再被"辰级去重"锁死成首轮主观珠。
      // 思考层的语义（CharacterAgent :382 "碎片化感知，不是完整独白"）= 观→思 那一环；moodHint="她方才的内心"
      // 本就是息级。思考层为 null 时保留 _perceive 已算的 moodHint（=主观珠 viewport，辰级·双兼容兜底）。
      // ★F-44：读**软化后**的 present（否则 moodHint 带着硬数字回灌导演/独白，闸等于没接）。
      if (numberGatedThoughtResult?.present && String(numberGatedThoughtResult.present).trim()) {
        base.perception.moodHint = String(numberGatedThoughtResult.present).substring(0, 50000);
      }
    } catch (thoughtErr) {
      Logger.warn(`[CharacterAgent] ${characterName} 思考层失败（回退方向A）:`, thoughtErr.message);
      base.perception.thoughts = null;
      // ★多体探针：思考层失败/超时（claims 无法产出）与"gate 拒绝"可分
      if (base.perception.currentTrip) gateStatus = 'no_thoughts';
    }
    // ★旁路兜底（2026-11-12）：思考层超时/失败时 identityCard 未随结果返回——独立补建一次，
    //   只进内存旁路，不落 perception/珠。保证导演旁路不因思考失败而丢卡。
    if (!base.identityCard) {
      try {
        const { buildIdentityCard } = require('./identityCardBuilder');
        // ★半退役（2026-11-13 雷定音）：acquired.detailLevel 不驱动感知卡；固定 full，勿按后天默认回接（D13 修复不重复）
        base.identityCard = buildIdentityCard(character, 'full');
        try {
          require('../utils/probeLogger').probe('身份卡-长度', `面=感知(兜底) 角色=${characterName} 粒度=full 卡长=${base.identityCard.length}`);
        } catch (_) { /* 埋点静默 */ }
      } catch (cardErr) {
        Logger.warn(`[CharacterAgent] ${characterName} 身份卡兜底构建失败:`, cardErr.message);
      }
    }

    // ★★TD-20261126-MULTIACTOR-PROBE：多体覆盖行（用**最终** `base.perception`，含 currentTrip/thoughts/moodHint）
    //   只读搬运，不改 `base` 任何既有字段与顺序；失败静默（观测器内部 try/catch）。
    await observePerception(base.perception, { thoughtObs, gateStatus });

    // ★2026-12-25 P0：随感知层透出 gender（与 identityCard 同层旁路，不进 perception、不落珠），供导演块标性别
    if (!base.gender) base.gender = character?.gender || '';

    return base;
  }

  /** ★B-0：她自己的格（**只读在场权威**；账 D 不作依据） */
  static _placeGateSceneId(character, sceneContext) {
    // ★B-0 补（2026-10-29 雷自核）：令只禁「账 D 作在场依据」，**不砍**既有「与玩家同格」回落。
    //   优先链：①在场权威 presenceLocation → ②与玩家同格 sceneContext.sceneId（既有口径·保留）→ ③null（保守降级）。
    //   ★禁止回落 Character.runtimeState.currentLocation（账 D=计划镜像，滞后≥1辰）。
    const authority = String((character && character.presenceLocation) || '').trim();
    if (authority) return authority;
    const sameGrid = String((sceneContext && sceneContext.sceneId) || '').trim();
    if (sameGrid) return sameGrid;
    return null;
  }

  /** sceneId 尾段（探针可读） */
  static _sceneLeafOf(id) {
    const s = String(id || '').trim();
    if (!s) return '-';
    const parts = s.split('/').filter(Boolean);
    return parts[parts.length - 1] || s;
  }

  /**
   * ★B-0/M3：账 D 读取探针（**只作比较，不作判定**）。
   *   账 D = `Character.runtimeState.currentLocation`（计划镜像·滞后 ≥1 辰）；
   *   权威 = `presenceLocation`（对话链裁决）。不一致必报；一致不出（省噪声）。
   */
  static _probeAccountDUsage({ point = 'CharacterAgent', charName = '', character = null } = {}) {
    const legacy = String((character && character.runtimeState && character.runtimeState.currentLocation) || '').trim();
    if (!legacy) return;
    const authority = String((character && character.presenceLocation) || '').trim();
    if (authority && authority === legacy) return;
    try {
      require('../utils/probeLogger').probe('在场-账D-读取',
        `点=${point} 角色=${charName || '-'} 账D=${this._sceneLeafOf(legacy)} 权威=${authority ? this._sceneLeafOf(authority) : '-'} 一致=false`);
    } catch (_) { /* 埋点静默 */ }
  }
  static _withTimeoutImpl(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error(`perceive 超时（${ms}ms）`)), ms))
    ]);
  }

  _withTimeout(promise, ms) {
    return CharacterAgent._withTimeoutImpl(promise, ms);
  }

  /** CURRENTTRIP · 当前对话角色一次只读投影；无连接/异常均不出段，绝不拖垮对话。 */
  static async _loadCurrentTrip({ gameId, saveId, characterId, characterName, gameTime } = {}) {
    const emitProbe = (result, actionId = '-') => {
      if (!result?.fact && !['ambiguous_actions', 'invalid_window', 'projection_error'].includes(result?.reason)) return;
      try {
        require('../utils/probeLogger').probe('当前行程-投影',
          `角色=${characterName || characterId} 行动id=${actionId} 结果=${result.fact ? '出段' : '不出段'} 原因=${result.reason || '-'} 降级=${result.fact?.degradations?.join(',') || '-'}`);
      } catch (_) { /* 探针静默 */ }
    };
    try {
      const mongoose = require('mongoose');
      if (!gameId || !saveId || !characterId || mongoose.connection?.readyState !== 1) return { fact: null, reason: 'action_read_unavailable' };
      const { ActionQueryService, selectCurrentSeek, deriveCurrentTrip } = require('./actionQueryService');
      const actions = await ActionQueryService.listActive({ saveId, ownerId: String(characterId) });
      const selected = selectCurrentSeek({ actions, ownerId: String(characterId) });
      if (!selected.action) {
        const out = { fact: null, reason: selected.reason };
        emitProbe(out);
        return out;
      }
      const movementBead = await require('./movementBeadService').getTripBeadByActionId({
        gameId, saveId, ownerId: String(characterId), actionId: selected.action.actionId
      });
      const nowChen = require('./pendingState').chenOf(gameTime);
      const base = { actions: [selected.action], ownerId: String(characterId), ownerName: characterName, nowChen, movementBead };
      const provisional = deriveCurrentTrip({ ...base, sceneNames: {} });
      if (!provisional.fact) {
        emitProbe(provisional, selected.action.actionId);
        return provisional;
      }
      const ids = [...new Set([provisional.fact.fromSceneId, provisional.fact.toSceneId].filter(Boolean))];
      const names = ids.length ? await require('./sceneNameResolver').warm(gameId, ids) : new Map();
      const sceneNames = {};
      for (const id of ids) {
        const name = String(names?.get(id) || '').trim();
        sceneNames[id] = name === '某处' ? '' : name;
      }
      const projected = deriveCurrentTrip({ ...base, sceneNames });
      emitProbe(projected, selected.action.actionId);
      return projected;
    } catch (error) {
      Logger.warn('[CURRENTTRIP] 当前行程只读投影失败（降级不出段）:', error.message);
      const out = { fact: null, reason: 'projection_error' };
      emitProbe(out);
      return out;
    }
  }

  /** OUTPUTPROVENANCE：CURRENTTRIP 活跃时的封闭临时源牌；只读内存投影，零 AI/零回查。 */
  static _buildThoughtSourcePlates({ character, sceneContext = {}, perception = {} } = {}) {
    const trip = perception?.currentTrip;
    if (!trip) return [];
    const sources = [];
    const characterId = String(character?._id || character?.id || '');
    const tripText = require('./memoryGalleryFormatter').formatCurrentTripFact(trip);
    const add = (entry) => {
      if (!entry.refId) return;
      sources.push({ ...entry, sourceId: `S${sources.length + 1}`, materialText: String(entry.materialText || '') });
    };
    if (trip.actionId) add({ kind: 'currentTripAction', idType: 'actionId', refId: String(trip.actionId), allowedModes: ['亲历', '推断'], materialText: tripText });
    if (trip.movementEntryId) {
      const refId = String(trip.movementEntryId);
      const idType = /^[0-9a-f]{24}$/i.test(refId) ? 'mongoId' : 'entryId';
      add({ kind: 'currentTripMovement', idType, refId, allowedModes: ['亲历', '推断'], materialText: tripText });
    }
    const sceneId = String(sceneContext?.sceneId || sceneContext?.currentScene || '');
    if (sceneId) add({
      kind: 'scene', idType: 'sceneId', refId: sceneId, allowedModes: ['亲历', '推断'],
      materialText: [sceneContext?.sceneName, sceneContext?.locationName, sceneContext?.atmosphere, sceneContext?.weather, sceneContext?.description].filter(Boolean).join('\n')
    });
    const rows = [
      ...(Array.isArray(perception?.selfBeads) ? perception.selfBeads : []),
      ...(Array.isArray(perception?.qianlongRoad) ? perception.qianlongRoad : [])
    ];
    for (const bead of rows) {
      if (!bead || typeof bead !== 'object') continue;
      const source = String(bead.source || '');
      const toldMeta = bead.toldMeta || null;
      const isTold = source === 'told' || bead.eventType === 'told';
      if (!isTold && (source === 'ai' || source === 'ai_thought')) continue; // 旧 AI 自回声至多证明旧回复，不作亲历源。
      const refId = String(bead.entryId || bead.beadId || bead._id || '');
      if (!refId) continue;
      const idType = bead.entryId ? 'entryId' : 'mongoId';
      const materialText = [bead.summary, bead.flesh, bead.viewpoint].filter(Boolean).join('\n');
      if (isTold) {
        if (!toldMeta?.toldFrom || !Number.isFinite(Number(toldMeta?.toldHop))) continue;
        add({ kind: 'told', idType, refId, allowedModes: ['听说', '推断'], materialText, toldMeta: { ...toldMeta } });
        continue;
      }
      const metadata = bead.metadata || {};
      // EvolutionEngine 的 state_change/social/move/activity 等均属观外；即使证明字段缺失，也不得降级 directMemory。
      const isOffstage = source === 'EvolutionEngine' || metadata.offstage || metadata.socialMeta || Array.isArray(metadata.coupledWith);
      if (isOffstage) {
        const coupled = (Array.isArray(metadata.coupledWith) ? metadata.coupledWith : [metadata.socialMeta?.relatedNPC]).filter(Boolean).map(String);
        // 观外亲历只认珠上实有 participants；owner+coupledWith 不得合成参与证明。
        if (!characterId || String(bead.ownerId || '') !== characterId || !Array.isArray(bead.participants) || !coupled.length || !Number.isFinite(Number(bead.spacetime?.hour))) continue;
        const participants = bead.participants.map(String);
        if (!participants.includes(characterId)) continue;
      }
      const directEvent = isOffstage || (Number(bead.layer ?? 1) === 1 && bead.eventType !== 'consolidated' && !bead.isFramework);
      const timeVerdict = bead.sourceTimeRef?.timeVerdict || 'old';
      const isDialogueSpeech = source === 'player' || bead.eventType === 'dialogue';
      const allowedModes = isDialogueSpeech
        ? ['听说', '推断']
        : (directEvent && timeVerdict === 'current' ? ['亲历', '推断'] : ['推断']);
      add({
        kind: isOffstage ? 'offstageExperience' : 'directMemory', idType, refId,
        source, eventType: bead.eventType || '', allowedModes, materialText, timeVerdict
      });
    }
    return sources;
  }

  static _validateThoughtProvenance({ thoughts, sources, parseStatus = 'parsed' } = {}) {
    return require('./unsourcedDetailDetector').validateThoughtProvenance({ thoughts, sources, parseStatus });
  }

  /** 解析之后、perception.thoughts/moodHint 赋值之前的唯一 CURRENTTRIP 回灌总闸。 */
  static _gateCurrentTripThoughts({ thoughts, perception = {}, character, sceneContext = {} } = {}) {
    if (!perception?.currentTrip) return thoughts || null;
    const sources = this._buildThoughtSourcePlates({ character, sceneContext, perception });
    const parseStatus = thoughts?.__outputProvenanceParse || 'missing';
    let verdict;
    try {
      verdict = this._validateThoughtProvenance({ thoughts, sources, parseStatus });
    } catch (error) {
      verdict = { ok: false, reason: `audit_error:${error.message}`, audit: { parseRate: 0, claimTotal: 0, unsourcedRate: 1, uncoveredSegments: 0 } };
    }
    // 首版听说只保留既有 told 链；想象/推断不落 ai_thought。合法声明可过契约，但原文不回灌。
    const nonFactClaim = verdict.ok && (thoughts.claims || []).find(c => c.as !== '亲历');
    const accepted = verdict.ok && !nonFactClaim;
    const reason = verdict.ok ? (nonFactClaim ? 'non_fact_mode_no_replay' : '') : verdict.reason;
    const a = verdict.audit || {};
    try {
      require('../utils/probeLogger').probe('输出溯源-思考',
        `角色=${character?.characterName || character?.name || '-'} 域=CURRENTTRIP 结果=${accepted ? 'pass' : 'reject'} 原因=${reason || '-'}`
        + ` 可解析声明率=${Number(a.parseRate || 0).toFixed(3)} 无源声明率=${Number(a.unsourcedRate || 0).toFixed(3)}`
        + ` 未覆盖段数=${Number(a.uncoveredSegments || 0)} 声明数=${Number(a.claimTotal || 0)} 未覆盖高风险=${Number(a.uncoveredFindings || 0)}`);
    } catch (_) { /* 探针静默 */ }
    if (thoughts && typeof thoughts === 'object') delete thoughts.__outputProvenanceParse;
    return accepted ? thoughts : null;
  }

  /**
   * ★★F-44 数字/时间事实闸 · 甲-2「改模糊」（2026-11-27 雷定音）——**同域**：只治角色思考面 `present/draft`。
   *
   * 令旨（TD-20261127-NUMGATE §一/§四）：
   *   - 硬事实数字（精确年龄/年份/日期/比例）在**当轮素材**中找不到源时，**不整条拒用**（甲-1 只留观察），
   *     而是**在原文该数字前加「约」**（`三年前`→`约三年前`）——保留句法与叙事；
   *   - **约数/修辞豁免**（数字前 8 字窗口含约/近/左右/前后/数/几/余、或 `loose` 同数换冠词类量词）；
   *   - **不依赖 CURRENTTRIP**（3516 实证：该轮 Q8 未激活 ⇒ 旧闸不生效），也**不新增 AI 调用**。
   *
   * 旁路键：`thoughts.__materialText`（`_generateThoughts` 挂的 **非 prompt** 检测素材 = 思考 prompt 的 `user` 串）
   *   在本闸内**取出即删除** ⇒ 不落 `perception.thoughts`/珠/Prompt（同 `__identityCard`/`__multiActorObs` 范式）。
   * 失败静默：检测器异常 ⇒ 原样返回（闸不是业务，绝不拖垮思考层）；探针失败同样静默。
   *
   * @returns {Object|null} 软化后的 thoughts（present/draft 可能被加"约"）；`null` 原样透传。
   */
  static _gateThoughtNumbers({ thoughts, character = {} } = {}) {
    if (!thoughts || typeof thoughts !== 'object') return thoughts || null;
    // ★旁路键取出即删（无论有无素材）——它只用于本闸检测，不得随对象进 perception/珠
    const materialText = typeof thoughts.__materialText === 'string' ? thoughts.__materialText : '';
    delete thoughts.__materialText;
    let Detector = null;
    try { Detector = require('./unsourcedDetailDetector'); } catch (_) { return thoughts; }
    if (!Detector || typeof Detector.softenUnsourcedQuantities !== 'function') return thoughts;

    const hardTexts = [];
    let approximate = false;
    let changed = false;
    let fallbackKeep = false;
    for (const field of ['present', 'draft']) {         // ★只治思考面两字段（intention 无数字；导演/told 面零接触）
      const original = typeof thoughts[field] === 'string' ? thoughts[field] : '';
      if (!original) continue;
      let r = null;
      try {
        r = Detector.softenUnsourcedQuantities({ text: original, materialText });
      } catch (_) { continue; }                          // ★失败静默：该字段保留原文
      if (!r) continue;
      if (r.approximate) approximate = true;
      if (Array.isArray(r.hard)) for (const h of r.hard) hardTexts.push(h.text);
      if (r.changed) {
        thoughts[field] = r.text;
        changed = true;
      } else if (r.fallbackKeep) {
        fallbackKeep = true;
      }
    }
    const result = changed ? 'soften' : (fallbackKeep ? 'fallback_keep' : 'pass');
    // ★只读探针：每轮每角色至多 1 条（本方法在 perceive 每角色只调一次）；失败静默
    try {
      const name = character?.characterName || character?.name || '-';
      require('../utils/probeLogger').probe('数字闸',
        `角色=${name} 结果=${result} 数字=${hardTexts.length ? hardTexts.join('/') : '-'}`
        + ` 素材=${materialText.trim() ? '有' : '无'} 约数=${approximate ? '是' : '否'}`
        + ` would_reject=${hardTexts.length ? '是' : '否'}`);
    } catch (_) { /* 探针静默 */ }
    return thoughts;
  }

  /**
   * 角色独立感知（原始逻辑，零 AI——只有 DB 查询 + xiangResonance）
   * TD-QMZ-1677FIX FIX-1：思考层（方向B）已移至 perceive() 外层独立运行，本方法不再调 AI
   */
  async _perceive({ gameId, saveId, character, sceneContext = {}, playerMessage = '', userId = null, playerBeads, currentTripCharacterId = null, recallSwitches = null, presentCharacterIds = null }) {
    const { ChronicleV2 } = models;
    const characterId = String(character._id || character.id);
    const characterName = character.characterName || character.name || '无名';
    const hexagram = DialoguePromptBuilder.getEffectiveHexagram(character) || '';

    // 1. 查询角色最近的珠子（优先凝练层，含演化字段）
    const latestBead = await ChronicleV2.findOne({
      gameId, saveId,
      ownerType: 'character', ownerId: characterId,
      'yaoProfile.hexagram': { $exists: true },
      qianlong: { $ne: true }   // TD-QIANLONG-A T5 实测：潜龙珠（过去态）不进最近珠消费链·空壳 yaoProfile 劫持实证
    }).sort({ layer: -1, createdAt: -1 }).lean();

    // 1.5 YAO-DIR-01 哨点先行（2026-08-23 雷定音：先把哨点都埋好）：
    // 存档级爻变证据（E2 新口径 houtian/yaoHistory）vs 珠上快照（narrativeArc，新产珠不产）的缺口观测——
    // 只读不渲：数据挂 perception.houtianEvidence 供 auditFacts 聚合（S-29/S-30 条件事实）；
    // 有证据而无快照 → 针【爻变-感知缺口】（导演块爻位演化行静默缺失的 per 角色观测面）。
    // 修复落地（断流点 B 接通）后本针自然消失。
    let houtianEvidence = null;
    // E3-PROMPT-FIX 方案①-2（2026-08-26 雷定音 Q1）：最新动爻位显影全文透出（供剧本师渲染「后天显影」行，
    // 不进感知 prompt 本身——感知已有 medium 卡，避免重复注入）。先只取最新动爻，全量文本不硬截断。
    let manifestationSummary;
    // ★TD-20261110-DEEPGOVERN-40A（事件珠共振臂·接线段）：由**既有**存档读取块捕获 `houtian`（**不新增 DB 查询**），
    //   供下方 `yaoQuery` 的「触及爻集」= `houtian.manifestations` 键（0..5 爻位·saveStateService 写入口径）。
    let houtianSnapshot = null;
    try {
      if (saveId && models.UserSave?.findById) {
        // lean 直读不走 saveStateService.getCharacterState——该读口带 _lazyRebuildHoutian 写副作用，
        // 观测面不碰；mock 测试环境 UserSave 未定义时守卫降级（character-agent-thoughts 套件实证）
        const saveDoc = await models.UserSave.findById(saveId).lean();
        const st = saveDoc?.data?.characterStates?.[characterId];
        // ★TD-20261110-DEEPGOVERN-40A：**就地捕获**（同一次既有查询·零新增 DB 查询）
        houtianSnapshot = st?.houtian || null;
        const baselineVersion = st?.houtian?.manifestationBaseline?.version || 1;
        const drifted = baselineVersion >= 2 || (st?.houtian?.driftHistory?.length || 0) > 0;
        const changed = (st?.yaoHistory || []).length > 0;
        if (drifted || changed) {
          houtianEvidence = { drifted, changed, baselineVersion };
          if (!latestBead?.yaoProfile?.narrativeArc) {
            const { probe } = require('../utils/probeLogger');
            probe('爻变-感知缺口', '角色=' + characterName + '(' + characterId + ') 存档级证据=' + (changed ? 'yaoHistory' : 'houtian') + ' 基线v' + baselineVersion + ' 珠快照arc=空');
          }
        }
        // 最新动爻判定：manifestations 键为爻位数字（'0'~'5'，`manifestations[String(yao)] = manifestText`·saveStateService.js 原 :406 写入）；
        // 取最大键=最近覆写的爻。若后续需「最近 drift 的爻位」更精确语义，可改读 driftHistory 末条 yao（Q1 备注）。
        const _m = st?.houtian?.manifestations;
        if (_m && typeof _m === 'object') {
          const _keys = Object.keys(_m).filter(k => /^[0-5]$/.test(k) && typeof _m[k] === 'string' && _m[k]);
          if (_keys.length) {
            const _latest = _keys.map(Number).sort((a, b) => a - b).pop();
            manifestationSummary = `爻${_latest}：${_m[String(_latest)].replace(/\s+/g, ' ')}`;
          }
        }
      }
    } catch (e) { /* 观测面静默，不阻塞感知主链 */ }

    // 2. YAO-DIR-01 断流点B 接通（2026-08-24 批次B·雷定音「存档级实算，每档独立世界线不串档」）：
    // 爻位演化行换存档级实算「本命卦→当前卦」——旧读珠上快照 narrativeArc（fromCharacter 产珠不写恒空/
    // 旧口径假值），新实算：本命卦（character.congenital.hexagram.name）+ 基线 lines（manifestationBaseline，
    // saveId 严格隔离——usersaves 按 _id 直读，绝不跨档）。卦名推导用 nayiaEngine（与段14 同源）。
    // 渲染端（ScriptwriterAgent 感知块）读 perception.yaoState 而非珠上快照；S-29 转 C 级条件（修复后）。
    let yaoState = null;
    try {
      if (saveId && models.UserSave?.findById && character?.congenital?.hexagram?.name) {
        const saveDoc = await models.UserSave.findById(saveId).lean();
        const st = saveDoc?.data?.characterStates?.[characterId];
        const mb = st?.houtian?.manifestationBaseline;
        if (mb && Array.isArray(mb.lines) && mb.lines.length === 6) {
          const hexName = character.congenital.hexagram.name;
          let curName = hexName;
          try {
            // lines→卦名用 HoutianStateEngine.nameFromLines（跨临界基线反查全表，DBS:1039 同源——不另起链路）
            const HoutianStateEngine = require('./houtianStateEngine');
            const derived = HoutianStateEngine.nameFromLines(mb.lines);
            if (derived) curName = derived;
          } catch (err) { /* 推导失败保持本命卦（降级不阻塞） */ }
          yaoState = {
            fromHexagram: hexName,
            toHexagram: curName,
            narrativeArc: curName === hexName ? `${hexName}，振荡` : `${hexName}→${curName}`,
            baselineVersion: mb.version || 1
          };
          if (curName !== hexName) {
            const { probe } = require('../utils/probeLogger');
            probe('爻变-实算', '角色=' + characterName + '(' + characterId + ') 本命=' + hexName + ' 当前=' + curName + ' 基线v' + (mb.version || 1));
          }
        }
      }
    } catch (e2) { /* 实算失败降级：保持珠上快照（旧行为），不阻塞 */ }

    // 3. 卦象共振（2026-12-29 雷定音 B 组：以「当前此刻此地天象/场域卦」为主查询源 + 角色当前实算卦与最近非空卦珠为辅，空卦不抛 TypeError）
    let resonance = null;
    try {
      const XR = require('./xiangResonance');
      const charNowHex = yaoState?.toHexagram || hexagram || '';
      const ChronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
      const _frOn = (recallSwitches && recallSwitches.fieldResonance === true) || process.env.FIELD_RESONANCE === '1';
      if (_frOn) {
        // TD-20261229-FIELD-RESONANCE 实验分支（显式开关才进入，默认关闭走下方原代码路径）：
        let fieldHexName = XR.resolveFieldHexName(sceneContext?.sceneHexagram) || XR.resolveFieldHexName(sceneContext?.hexagram);
        if (!fieldHexName && sceneContext?.sceneId && models.Scene?.findOne) {
          try {
            const sc = await models.Scene.findOne({ sceneId: sceneContext.sceneId }).select('hexagram').lean();
            fieldHexName = XR.resolveFieldHexName(sc?.hexagram);
          } catch (_) { /* 降级不阻塞 */ }
        }
        let qOffsets = Array.isArray(recallSwitches?.queryYaoOffsets) ? recallSwitches.queryYaoOffsets
          : Object.keys(houtianSnapshot?.manifestations || {}).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 5);
        // TD-20261229-LIVE-YAO-RESONANCE（M1 · 默认 OFF）：实时动爻裁定桥接——只把数值爻位送进共振查询，
        // currentTurnYaoVerdict / rationale 绝不写入 prompt 或 thoughts。显式 queryYaoOffsets 优先级最高。
        if (!Array.isArray(recallSwitches?.queryYaoOffsets) && recallSwitches?.liveYaoResonance === true) {
          const _yv = sceneContext?.currentTurnYaoVerdict;
          if (_yv && _yv.touched !== false && Number.isInteger(_yv.yaoPosition) && _yv.yaoPosition >= 0 && _yv.yaoPosition <= 5) {
            qOffsets = [_yv.yaoPosition];
          } else if (recallSwitches?.liveYaoFallbackForce === true) {
            qOffsets = [];
            try {
              const HoutianStateEngine = require('./houtianStateEngine');
              const _nowDay = HoutianStateEngine.gameDayOf ? HoutianStateEngine.gameDayOf(sceneContext?.gameTime) : null;
              const _forces = HoutianStateEngine.readYaoForces(houtianSnapshot, { nowDay: _nowDay });
              let _best = null;
              for (const _f of (Array.isArray(_forces) ? _forces : [])) {
                if (_f && Number.isFinite(_f.force) && _f.force > 0 && (!_best || _f.force > _best.force)) _best = _f;
              }
              if (_best && Number.isInteger(_best.yao)) qOffsets = [_best.yao];
            } catch (_) { qOffsets = []; }
          } else {
            qOffsets = [];
          }
        }
        const fieldQ = XR.buildFieldQueryBead({
          fieldHexName, charHexName: charNowHex, gameTime: sceneContext?.gameTime || null, yaoOffsets: qOffsets
        });
        if (fieldQ && charNowHex) {
          const frWeights = recallSwitches?.fieldWeights || { fieldResonance: 0.30, sameHexagram: 0.25, yaoPosition: 0.20, generating: 0.15, complementary: 0.10 };
          const frLayers = Array.isArray(recallSwitches?.fieldLayers) ? recallSwitches.fieldLayers : ['fieldResonance', 'sameHexagram', 'yaoPosition', 'generating', 'complementary'];
          resonance = await ChronicleQueryEngineV2.xiangResonance({
            gameId, saveId, queryBead: fieldQ,
            options: {
              layers: frLayers, weights: frWeights,
              maxResults: Number(recallSwitches?.resMaxResults) || 12,
              minScore: recallSwitches?.resMinScore != null ? recallSwitches.resMinScore : 0.12,
              timeDecay: recallSwitches?.timeDecay != null ? recallSwitches.timeDecay : true,
              excludeBeadId: latestBead ? String(latestBead._id) : null
            }
          });
          resonance.queryMeta = { ...(resonance.queryMeta || {}), fieldHexName, queryYaoOffsets: qOffsets };
        } else {
          try { require('../utils/probeLogger').probe('共振-跳过', `角色=${characterName} 因=场域实验无有效卦(场域=${fieldHexName || '-'},角色=${charNowHex || '-'})`); } catch (_) {}
        }
      } else {
        const momentQ = XR.buildMomentHexQueryBead(sceneContext?.gameTime || null);
        const charQ = charNowHex ? { spacetime: sceneContext?.gameTime || null, yaoProfile: { hexagram: charNowHex } } : null;
        const latestQ = (latestBead && latestBead.yaoProfile && latestBead.yaoProfile.hexagram) ? latestBead : null;
        const allQ = [momentQ, charQ, latestQ].filter(Boolean);
        if (allQ.length) {
          const mainQ = allQ[0];
          const extraQ = allQ.slice(1);
          resonance = await ChronicleQueryEngineV2.xiangResonance({
            gameId, saveId, queryBead: mainQ,
            options: {
              maxResults: 8, minScore: 0.3, timeDecay: true,
              excludeBeadId: latestBead ? String(latestBead._id) : null,
              ...(extraQ.length ? { extraQueryBeads: extraQ } : {})
            }
          });
        } else {
          try { require('../utils/probeLogger').probe('共振-跳过', `角色=${characterName} 因=无有效查询卦(无天象卦亦无珠卦)`); } catch (_) {}
        }
      }
    } catch (err) {
      Logger.warn(`[CharacterAgent] ${characterName} 共振查询失败（降级）:`, err.message);
      try { require('../utils/probeLogger').probe('共振-失败降级', `角色=${characterName} 因=${String(err && err.message || '').slice(0, 50)}`); } catch (_) {}
    }

    // 潜龙珠召回（TD-QIANLONG-A V6·M2 生产单口）：旁路小查询——潜龙珠=入场前历史，
    // 与 recallByTimeWindow（近期窗口）语义不合窗，独立 recall 不挤窗口链（135 清单 §十二 M2）。
    // 照 `houtianEvidence` 透出先形（原 :338·今 :413）挂 perception.qianlongRoad——导演/standard 两渲染面经 perception 搭车。
    // M3：签名含 gameId+saveId（存档隔离铁律）。
    // ★TD-PLAYERGUARD2 P2-4（2026-09-12 小地道）：**取珠改走唯一适配口** `qianlongRoadService.fetchRoad`
    //   （判例㉑「不许按来源打补丁」）——四渲染面（standard/导演/感知/独白）共用同一取珠口，
    //   本文件与 `SubjectiveSensingService` 都不再直接调 `QianlongService.recall`。
    //   ownerType 缺省 `'character'`（H-1）⇒ NPC 侧产出逐字不变（P5-1 A/B 对照为证）。
    let qianlongRoad = [];
    // ★TD-20261110-DEEPGOVERN-40A（事件珠共振臂·接线段）：此刻卦（实算 `yaoState.toHexagram` → 兜底本命卦 `hexagram`）
    //   + 触及爻集（`houtian.manifestations` 键 0..5）⇒ 事件块共振重排入参（**零额外 DB 查询·零 token**）。
    //   有效（hexagram 非空 或 触及爻非空）才传；无效 ⇒ 不传（`recall` 逐字旧行为·天然回滚·A4）。
    const _activeYao = Object.keys(houtianSnapshot?.manifestations || {})
      .filter(k => /^[0-5]$/.test(k)).map(Number);
    const _yaoHexagram = yaoState?.toHexagram || hexagram || '';
    const yaoQuery = (_yaoHexagram || _activeYao.length)
      ? { hexagram: _yaoHexagram, activeYao: _activeYao, source: 'houtian.manifestations' }
      : null;
    try {
      const QianlongRoadService = require('./qianlongRoadService');
      qianlongRoad = await QianlongRoadService.fetchRoad({
        gameId,
        saveId,
        ownerId: characterId,
        gameTime: sceneContext?.gameTime || null,
        // P2（2026-09-03 问句感知挑珠）：玩家输入作 queryText → 潜龙珠向量语义检索·最相关珠提前
        queryText: playerMessage,
        // TD-QIANLONG-EMB-1 修正（2026-09-03）——_perceive 形参是解构的 { userId }（`_perceive` 解构形参·原 :153·无 params 对象），
        // 此前 `params.userId` 抛 ReferenceError: params is not defined → qianlong recall 降级为空来路
        // → 导演面 S-48 skipped。改直接用解构的 userId（EMB-1 在 SharedContextBuilder 已透传进来）。
        userId: userId || null,
        // ★有效才传（无效 ⇒ 缺省 null = 旧行为）
        ...(yaoQuery ? { yaoQuery } : {})
      });
    } catch (qianlongErr) {
      Logger.warn(`[CharacterAgent] ${characterName} 潜龙珠召回失败（降级为空来路）:`, qianlongErr.message);
    }

    // ★TD-PLAYERGUARD2 P2-6（2026-09-12 小地道）：`crossBeads` 不再是硬编码空数组——
    //   改前 `crossBeads: []` 写死 ⇒ **连 NPC 也感知不到玩家的过去**（设计稿 §1.3 末条）。
    //   本处取"本档玩家角色的过去"（ownerType='playerCharacter'·ownerId=UC._id），
    //   NPC 层携带它 ⇒ 感知/导演两面可渲染【玩家的来路】。
    //   ★两条路（**同源**·不是两套实现）：
    //     ① 上层（SharedContextBuilder）已预取 ⇒ 直接用（一次 prompt 只查一次·避免 N 个角色 N 次查询）
    //     ② 未预取（直接调本 Agent·如测试/自检脚本）⇒ 自己经**同一适配口**取
    //   失败一律降级为空（不影响感知主链）。
    let crossBeads = Array.isArray(playerBeads) ? playerBeads : null;
    if (crossBeads === null) {
      try {
        const QianlongRoadService = require('./qianlongRoadService');
        crossBeads = await QianlongRoadService.fetchCrossBeads({ gameId, saveId });
      } catch (crossErr) {
        Logger.warn(`[CharacterAgent] ${characterName} 玩家来路层取珠失败（降级为空）:`, crossErr.message);
        crossBeads = [];
      }
    }

    // 3. 她的记忆（TD-P39P1，2026-08-12 雷定音）：时间窗口召回单入口
    // 替换原 hexagram 直查（窗口 V0：今日辰珠全召/昨6/前3/日7/月2/年1 + 共振穿透合流）
    // 消费暗卫：selfBeads 无双路径——导演/standard 两消费端统一走 recallByTimeWindow
    let selfBeads = [];
    let sceneBeads = [];
    // ★★MEMORY-SEG P2（M-1/M-2 · 2026-12-13）：她自己的经历珠「长程只读路」的**取数出口**。
    //   只由感知侧开启（`options.memorySegment`）⇒ 同一 recallByTimeWindow 的独白/观测台调用方零行为变化。
    //   形状 = `[{ entryId, slot, dist, body, mode, timeLabel, openingInstanceId }]`；
    //   由 `perception.rememberedAnchors` 搭车到两链渲染端（零第二次查询·白名单 map 见下）。
    let rememberedAnchors = [];
    try {
      const recall = await RecallByTimeWindow.recallByTimeWindow({
        gameId,
        saveId,
        characterId,
        characterName: character?.name || character?.characterName || '',
        sceneId: sceneContext?.sceneId || '',
        now: sceneContext?.gameTime || null,
        options: {
          resonanceBeadIds: resonance?.beads || [],
          caller: 'perception',
          // ★MEMORY-SEG P2：长程只读路（每角色 ≤2 颗）；queryText = B 槽话题命中源
          memorySegment: true,
          queryText: playerMessage,
          userId: userId || null,
          ...(recallSwitches && typeof recallSwitches === 'object' ? recallSwitches : {})
        }
      });
      selfBeads = recall.selfBeads || [];
      sceneBeads = recall.sceneBeads || [];
      rememberedAnchors = Array.isArray(recall.rememberedAnchors) ? recall.rememberedAnchors : [];
    } catch (recallErr) {
      Logger.warn(`[CharacterAgent] ${characterName} 窗口召回失败（降级为空记忆）:`, recallErr.message);
    }

    // CURRENTTRIP：仅当前对话角色形成一份投影；其它在场角色不查、不注入旁人 currentTrip。
    let currentTrip = null;
    let currentTripDegradation = null;
    if (currentTripCharacterId && String(currentTripCharacterId) === characterId) {
      const projected = await CharacterAgent._loadCurrentTrip({
        gameId, saveId, characterId, characterName, gameTime: sceneContext?.gameTime || null
      });
      currentTrip = projected.fact || null;
      currentTripDegradation = projected.reason || null;
    }
    if (currentTrip) {
      try {
        const QianlongRoadService = require('./qianlongRoadService');
        const selfCount = selfBeads.length;
        const timed = await QianlongRoadService.attachSourceTimeRefs({
          gameId, saveId, beads: [...selfBeads, ...qianlongRoad], currentTrip
        });
        selfBeads = timed.slice(0, selfCount);
        qianlongRoad = timed.slice(selfCount);
      } catch (timeErr) {
        Logger.warn('[CURRENTTRIP] 来源时序分类失败（旧素材保持原段、不升格本程）:', timeErr.message);
      }
    }

    // 4. 她最近的主观独白（TD-P1 产物——她的内心活动成为感知材料）
    // TD-QMZ-1677FIX 问题A⑤：排除 tainted 污染珠（2026-08-10 源石幻觉事故标记），
    // 防止幻觉内容以 moodHint 身份再次注入导演 Prompt/思考层
    // === 千目凝珠 Phase 3（TD-P3P2 工序 P2-2，2026-08-10 雷定音）：散读迁单入口 ===
    // 迁移前：直查 subjective.reasoning（双路径）；迁移后：querySubjectiveVersion 读 subjectiveVersions
    // [charId].viewpoint（P1 写库已 500 字摘要化）。tainted 排除由单入口内置继承（excludeTainted=true）。
    // 存量兜底：旧珠无 subjectiveVersions → 单入口返回 null → fallback 直读 subjective.reasoning（双兼容）。
    // 【截断登记 P3-20260810】moodHint 信息量 50000→500 属有意摘要化，P2 验收实测导演段无感知劣化。
    const ChronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
    // ★M1（2027-01-01 主干治理总纲 · 根型 2 时间层位断点）：初值 moodHint 只取本人 L1（layer=1）且游戏时间 <= gameTime 的内心。
    //   原调用不传 layer → 单入口按 layer:-1 把 L3 月视角（含旧名「李命」/「这个月…」）排在 L1 独白前，再以「上一息感受」喂思考层。
    //   此处只改初值取数坐标，不改下方 prompt 模板字符串；sceneContext 缺有效 gameTime 的旧测试夹具保持旧路径逐字不变。
    const _moodGt = sceneContext?.gameTime || null;
    const _moodCeiling = ChronicleQueryEngineV2.buildGameTimeCeilingFilter(_moodGt);
    let moodHint = '';
    if (_moodCeiling) {
      const subjL1 = await ChronicleQueryEngineV2.querySubjectiveVersion({
        gameId, saveId, characterId,
        layer: 1, gameTime: _moodGt, includeMemorySummary: true
      });
      moodHint = (subjL1 && typeof subjL1.viewpoint === 'string' && subjL1.viewpoint.trim()) ? subjL1.viewpoint : '';
      if (!moodHint) {
        // 存量 L1 独白兼容兜底：同样只限 L1 subjective_sensing + 游戏时间上限 + 游戏时间排序，绝不跨层回月珠
        const fbL1 = await ChronicleV2.findOne({
          gameId, saveId,
          ownerType: 'character', ownerId: characterId,
          layer: 1, eventType: 'subjective_sensing',
          'metadata.tainted': { $ne: true },
          'metadata.claimsAudit.tainted': { $ne: true },
          ..._moodCeiling
        }).sort(ChronicleQueryEngineV2.GAME_TIME_DESC_SORT).select('subjective.reasoning createdAt spacetime').lean();
        moodHint = fbL1?.subjective?.reasoning?.substring(0, 50000) || '';
      }
    } else {
      const subjVersion = await ChronicleQueryEngineV2.querySubjectiveVersion({
        gameId, saveId, characterId
      });
      // 2026-07-29: 导演模式需要完整角色感知，取消人为截断（统一上限 50000）
      moodHint = subjVersion?.viewpoint
        || (await ChronicleV2.findOne({
          gameId, saveId,
          ownerType: 'character', ownerId: characterId,
          eventType: 'subjective_sensing',
          'metadata.tainted': { $ne: true },
          // 2026-12-25 L-06 补功课：兼容排除声明审计 tainted 键（与 querySubjectiveVersion 同口径）
          'metadata.claimsAudit.tainted': { $ne: true }
        }).sort({ createdAt: -1 }).select('subjective.reasoning createdAt').lean())
          ?.subjective?.reasoning?.substring(0, 50000)
        || '';
    }

    // 5. 组装感知结果（跨角色珠子不查询——由剧本师判断是否需要引入）
    const perception = {
      currentTrip,
      currentTripDegradation,
      resonance: resonance ? {
        dominantLayer: resonance.queryMeta?.dominantLayer || null,
        beadsCount: resonance.beads?.length || 0,
        topScores: (resonance.resonanceScores || []).slice(0, 3).map(s => ({
          beadId: s.beadId,
          totalScore: s.totalScore,
          feature: s.matchedFeature
        }))
      } : null,
      selfBeads: selfBeads.map(b => ({
        // TD-P39P1：条目升维——layer/gameDate/gameHour/recalledByResonance 透出供分层渲染
        beadId: b.beadId || '',
        entryId: b.entryId || '',
        ownerId: b.ownerId || '',
        ...offstageParticipantsField(b),
        ...offstageMetadataField(b.metadata),
        spacetime: b.spacetime || null,
        source: b.source || '',
        beadType: b.beadType || '',
        toldMeta: b.toldMeta || undefined,
        sourceTimeRef: b.sourceTimeRef || undefined,
        layer: b.layer ?? 1,
        gameDate: b.gameDate || '',
        gameHour: b.gameHour ?? null,
        hexagram: b.hexagram || '',
        // 2026-07-29: 取消自我记忆摘要截断，支撑完整导演 Prompt（统一上限 50000）
        summary: (b.summary || '').substring(0, 50000),
        eventType: b.eventType || '',
        // ★TD-20261026-RELATION-A（M2·2026-10-26）：关系标签放行——**必须列**，不列即被本白名单吃掉
        //   （同 :380-383 判例：召回链已在 recallByTimeWindow:531-533 拾取 relationLabel/relationMeta，
        //    中间 map 不列 ⇒ 渲染面拿不到 ⇒ "存了/取了 ≠ 知道"）。用名非 ID 由凝练侧保证（§八.11）。
        relationLabel: b.relationLabel || '',
        relationMeta: b.relationMeta || undefined,
        // TD-P39P2：dist（距今天几天）与 isMemory（封珠即凝记忆珠）透出，
        // 供渲染端相对时间标签（今日/昨日/前日/X日前）与「穿透/记忆/实时」分层（QMZ-20260813-003）
        dist: b.dist,
        isMemory: !!b.isMemory,
        // ★★TD-20260916-QIANLONG-TIMEFIX S2②：**邵雍层级三件套必须透出** ——
        //   这里是 `recallByTimeWindow → 四渲染面` 的**中间白名单**：召回链已按 DESIGN-20260907-QMZ004:86
        //   补透出 `ageTag`/`distanceYears`（+ 形态判别 `isFrameworkAnchor`），但**白名单不列即被吃掉**
        //   ⇒ 渲染面拿不到 ⇒ 记忆链照样印 `[]`/「N日前」（实测命中：GW-014 同族的"中间层静默丢弃"）。
        ageTag: b.ageTag || '',
        distanceYears: (typeof b.distanceYears === 'number') ? b.distanceYears : null,
        isFrameworkAnchor: !!b.isFrameworkAnchor,
        layerType: b.layerType || '',
        // TD-OBS-P0-5（雷方案 A 2026-08-14）：viewpoint 透传——S-27/N-27 哨点数据门
        // （dialogueService 读 selfBeads[].viewpoint 判定月/年视角渲染存在性）依赖此字段，
        // 丢弃即真对话链哨点恒 skipped（单测绿、真对话瞎）。layer≥3 她的月/年视角原文，
        // legacy 无视角为 undefined。
        viewpoint: b.viewpoint,
        // ★四路来源与原句摘录透传（白名单不列即被吃掉判例；recallVia 只供归因不渲染，fleshExcerpt 供共享 formatter 渲染）
        recallVia: Array.isArray(b.recallVia) ? b.recallVia : undefined,
        fleshExcerpt: b.fleshExcerpt || undefined,
        ...(b.recalledByResonance ? { recalledByResonance: true, recalledAt: b.recalledAt } : {})
      })),
      // ★★MEMORY-SEG P2（M-1/M-2 · 2026-12-13）：她记得的事——长程只读路的**中间白名单**。
      //   ★判例③-1（白名单不列即被吃掉）：本 map 不列字段 ⇒ 两链渲染端拿不到 ⇒ "存了/取了 ≠ 知道"
      //     （同 `selfBeads`/`qianlongRoad` 两道白名单的历史血案）。
      //   形状：`{ entryId, slot:'anchor'|'topic', dist, body, mode:'flesh'|'summary', timeLabel, openingInstanceId }`
      //   ★P4b 补正（§十八 P-1）：+ `placeName` / `placeLabel`（`在<sceneName>，`·≤8 字·
      //     反查失败为空串＝不猜）——**白名单不列即被吃掉**（同判例③-1），故同批列出。
      //   ★只透这九键（受控形状）：不把 metadata/整珠带出，减脏。
      rememberedAnchors: (Array.isArray(rememberedAnchors) ? rememberedAnchors : []).map(b => ({
        entryId: String(b.entryId || ''),
        slot: b.slot === 'topic' ? 'topic' : 'anchor',
        dist: (typeof b.dist === 'number') ? b.dist : 0,
        body: String(b.body || ''),
        mode: b.mode === 'summary' ? 'summary' : 'flesh',
        timeLabel: String(b.timeLabel || ''),
        openingInstanceId: String(b.openingInstanceId || ''),
        placeName: String(b.placeName || ''),
        placeLabel: String(b.placeLabel || '')
      })),
      // TD-P39P1：场景通道（故地重游——当前场景的共享珠客观记忆 + 近日珠）
      // 2026-09-17 F-a 补：spacetime 必须透出（否则下游【此地旧事】时间括注拿不到八维——白名单剥字段判例③-1 同族）
      sceneBeads: sceneBeads.map(b => ({
        beadId: b.beadId || '',
        // ★R2（2026-10-22）：透出 entryId，供剧本师渲染层与 sceneExperiences 做同珠去重
        entryId: b.entryId || '',
        layer: b.layer ?? 1,
        gameDate: b.gameDate || '',
        spacetime: b.spacetime || null,
        summary: (b.summary || '').substring(0, 50000),
        source: b.source || '',
        // ★TD-20261116-VR-RENDER（批③·白名单家族判例③-1 同族）：名册透出（白名单 map 不加 ⇒ 下游静默拿不到）
        visitRegister: b.visitRegister || null
      })),
      // ★TD-PLAYERGUARD2 P2-6（2026-09-12）：改前此处是 `crossBeads: []` **硬编码** ⇒
      //   "NPC 感知玩家的过去"这条链**结构性不存在**（写了也没人读）。现透出玩家来路层
      //   （形状受控白名单 map·照 `qianlongRoad` 白名单 map 先形·原 :373-388·今 :417）；无玩家珠 ⇒ 空数组（段不输出）。
      crossBeads: (crossBeads || []).map(b => ({
        entryId: b.entryId || '',
        layerType: b.layerType || '',
        layer: b.layer ?? 0,
        ageTag: b.ageTag || '',
        summary: (b.summary || '').substring(0, 50000),
        flesh: (typeof b.flesh === 'string' && b.flesh.trim()) ? b.flesh.substring(0, 50000) : '',
        isFramework: !!b.isFramework
      })),
      moodHint,
      narrativeArc: latestBead?.yaoProfile?.narrativeArc || '',
      // YAO-DIR-01 批次B（2026-08-24）：存档级实算爻位演化（本命→当前卦）——渲染端优先于此，珠上快照退位兜底
      yaoState: yaoState || undefined,
      // 2026-08-25 银蕊抢话排查：短名在 character.keys（激活关键词——雷维护的权威短名：苍雪/雪儿/寒雪剑仙）
      // 透出给点名识别（节拍段用）——玩家用短名称呼时能正确点名（非全名匹配漏检）
      nameAliases: Array.isArray(character?.keys) ? character.keys.filter(k => k && k !== (character.characterName || character.name)) : undefined,
      // YAO-DIR-01 哨点先行：存档级爻变证据透出（供 auditFacts.hasAnyHoutianEvidence 聚合，不进 prompt）
      houtianEvidence: houtianEvidence || undefined,
      // 潜龙珠来路（TD-QIANLONG-A V6·M2 单口）：条目升维照 `selfBeads: selfBeads.map(b => ({…})` 升维 map 先形（原 :300-320·今 :354）——
      // entryId/layerType/ageTag/summary/isFramework/tags 七字段（recall 出参形状受控·map 挑字段防脏）
      // F2（2026-09-02）：补透 flesh（顶层 string 真肉·事件珠）——供【她的来路】"标题+血肉"渲染
      qianlongRoad: (qianlongRoad || []).map(b => ({
        entryId: b.entryId || '',
        ownerId: b.ownerId || '',
        ...offstageParticipantsField(b),
        ...offstageMetadataField(b.metadata),
        spacetime: b.spacetime || null,
        sourceTimeRef: b.sourceTimeRef || undefined,
        layerType: b.layerType || '',
        layer: b.layer ?? 0,
        ageTag: b.ageTag || '',
        summary: (b.summary || '').substring(0, 50000),
        flesh: (typeof b.flesh === 'string' && b.flesh.trim()) ? b.flesh.substring(0, 50000) : '',
        isFramework: !!b.isFramework,
        tags: Array.isArray(b.tags) ? b.tags : [],
        // TD-QIANLONG-YAOFACE-A（2026-09-06 雷定音·爻色层进【她的来路】·消费暗卫深挖）：perception.
        // qianlongRoad 七字段白名单先前剥掉 yaoAnchor/yaoChange（连同 yaoProfile）——补透供四渲染面
        // "触及之爻+显影"行（仅事件珠有·框架珠零行）。对齐 qianlongService.shape 透传源。
        yaoProfile: b.yaoProfile || null,
        yaoAnchor: b.yaoAnchor || null,
        yaoChange: b.yaoChange || null,
        // ★TD-INTELSPREAD-T2（坑 B·白名单判例：不列即被吃掉·:515-517 同族）：
        //   放行 told 三键——渲染面靠 `source==='told'` 判「（听说）」（`roadItemPrefix` 唯一实现）
        source: b.source || '',
        eventType: b.eventType || '',
        toldMeta: b.toldMeta || undefined,
        // ★TD-20261228-REL-EVENT-FACTION-FLESH（件②b 白名单放行·条件展开）：仅关系事件珠携带两键，
        //   非关系珠输出键集与改前逐字一致（判例「map 白名单不列即被吃掉」）。
        ...(b.relationTag ? { relationTag: b.relationTag } : {}),
        ...(b.relationTargetName ? { relationTargetName: b.relationTargetName } : {})
      })),
      // E3-PROMPT-FIX 方案①-2：最新动爻显影全文（Q1 不硬截断）——消费端 ScriptwriterAgent「后天显影：」行
      manifestationSummary: manifestationSummary || undefined,
      currentActivity: character.currentActivity || ''
    };

    // TD-QMZ-1677FIX FIX-1：思考层已移至 perceive() 外层独立运行（超时/重试循环之外）。
    // 此处只做零 AI 感知组装；thoughts 由 perceive 阶段② 注入（失败为 null）。

    // ★P6-A（2026-10-28）：NPC 自己的空间认知卡（只读；不注入全图）。
    try {
      let spatialCharacter = character;
      // P0-1：单人对白路径若没有 presenceLocation，补读档内位移权威 + 档内日程位置；不再用玩家格猜。
      if (!spatialCharacter.presenceLocation && saveId && character && character._id) {
        const { UserSave, CharacterSchedule } = require('../models');
        const PositionAuthority = require('./characterPositionAuthority');
        const saveDoc = await UserSave.findById(saveId).lean();
        const gameTime = sceneContext?.gameTime || null;
        const authoritative = PositionAuthority.resolveRuntimeLocation({
          saveData: saveDoc && saveDoc.data,
          characterId: character._id,
          gameTime
        });
        // 档内日程：单人模式 Character.schedule 是预留空壳，真实排班在 CharacterSchedule.baseSchedule
        let scheduleDoc = null;
        let scheduledLocation = '';
        try {
          scheduleDoc = await CharacterSchedule.findOne({
            gameId, characterId: character._id, saveId
          }).lean();
          if (!scheduleDoc) {
            scheduleDoc = await CharacterSchedule.findOne({
              gameId, characterId: character._id, saveId: null
            }).lean();
          }
          const hour = gameTime && gameTime.hour !== undefined ? String(gameTime.hour) : '';
          const base = scheduleDoc && scheduleDoc.baseSchedule;
          if (base && hour) {
            const entry = typeof base.get === 'function' ? base.get(hour) : base[hour];
            if (entry && entry.location) scheduledLocation = String(entry.location).trim();
          }
        } catch (_) { /* 排班缺失不阻塞；无位置则卡不生成 */ }
        const effective = authoritative || scheduledLocation;
        if (effective) {
          const plain = typeof character.toObject === 'function' ? character.toObject() : { ...character };
          spatialCharacter = { ...plain, presenceLocation: effective };
          if (scheduleDoc) spatialCharacter.schedule = scheduleDoc;
        }
      }
      const NpcSpatial = require('./npcSpatialContextService');
      const spatial = await NpcSpatial.buildForNpc({ gameId, character: spatialCharacter, sceneContext });
      if (spatial && spatial.card) {
        perception.spatialCard = spatial.card;
      }
    } catch (spatialErr) {
      Logger.debug(`[CharacterAgent] ${characterName} 空间认知卡失败（降级零段）:`, spatialErr.message);
    }

    return { characterId, characterName, hexagram, perception };
  }

  /**
   * 方向B 思考层：AI 生成实时感知碎片（50-150字）+ 对话草稿 + 意愿方向
   * 哲学：元册19 §3.2 原则一「每个角色都在用自己的坐标系去解同一道题」
   * 边界：碎片化感知，不是完整独白——独白由 SubjectiveSensingService 事后生成
   * 兜底：无珠子数据时用场景+日程+玩家输入生成基础心理活动
   *
   * @param {Object} params
   * @param {Object} params.character - 角色文档
   * @param {Object} params.sceneContext - 场景上下文
   * @param {String} params.playerMessage - 玩家输入
   * @param {Object} params.perception - 已组装的感知结果
   * @param {Object} [params.aiSettings] - AI 配置
   * @returns {Object|null} { present, draft, intention, generatedAt }
   */
  static async _generateThoughts({ character, sceneContext, playerMessage, playerCharacter = null, perception, aiSettings = null, saveId = '', gameId = '', userId = null, presentCharacterIds = null }) {
    const name = character?.characterName || character?.name || '角色';
    const _selfGender = genderShort(character?.gender);
    // ★2026-12-25 雷定音配套修复：原读 `character?.hexagram`（顶层无此字段）恒空 ⇒ system 首行恒写「未知卦象」，
    //   与下方【角色身份】卡【本命卦】自相矛盾；改用与 :490 同源 `getEffectiveHexagram`（congenital/acquired 真卦名）。
    const hexagram = DialoguePromptBuilder.getEffectiveHexagram(character) || perception?.hexagram || '';
    const activity = perception?.currentActivity || '';

    // ★D7b（Y-6 体质格）：感知结果挂体质行（导演渲染面读 perception.constitution）。
    //   ★只用**在场链已挂**的 character.innateConstitutionText（群像/感知同一来源）；
    //     不在感知链内二次读库（测试 mock / 无 DB 环境会挂起；单角色路径暂不覆盖，登记 D7b 盲区）。
    if (character?.innateConstitutionText) {
      perception.constitution = character.innateConstitutionText;
    }

    // 【最近 N 息】（TD-YAOENGINE-CONTEXT-AGG，2026-08-27 雷定音 Q2：3-5 息 +
    // 消费「独白改造过的现实」）——感知此前完全拿不到息序列（因果链断裂点）。
    // N=5（Q2 区间 3-5 取上沿；实测后可调）。角色过滤由聚合器承担（她+玩家+旁白）。
    // 失败降级无息序段（思考层本就是可降级件，FIX-1 原则）。
    // ★ SURGE-20260920-B1/B2（雷定音 2026-09-20）：①聚合器改「当前对话流」口径——数日前的
    //   同场景息原文不再进感知（时空重叠修复·DESIGN-20260920-CONTINUITY-WINDOW A案）；
    //   ②「息=round」口径统一——recentFull=5 现在钳 5 息（旧实现钳 5 段≈1息，比 Q2 意图紧）；
    //     珠为原子不拆轮，单珠超 N 时整珠保留（至少最新一颗），标签按实际息数诚实显示。
    const PERCEPTION_RECENT_BEATS = 5; // Q2 定音区间 3-5；改 N 只动此处
    let recentSegs = [];
    let recentRounds = 0; // ★B2：实际返回息数（Σ整珠 roundCount）——标签/探针用，替代旧「段数冒充息数」
    // ★★TD-20261012-PLACEFACTS 甲案（2026-10-12 负责人批「先做甲」）：
    //   这两行的**渲染位次与门**已改 —— 原文逐字留痕（判例 ④-22）：
    //     `let recentTerritoryLine = ''; // WC2 疆域归属行（TD-TERRITORY-WC2：随 agg 透出，有珠才随【最近 N 息】段出行=M-4 有珠才镜）`
    //     `let recentGeoLine = ''; // 地理包含链行（TD-HUANGJI-GEO：随 agg 透出，疆域行+地理行成对出列·地理行在疆域行后）`
    //   ★病（2026-10-12 实取·两链对照）：**同一份聚合产物在两条链上的位次不一致** ——
    //     · 剧本师链（导演）：`ScriptwriterAgent.js:560-565` 把 `sceneDialogueAgg` 的疆域/地理行渲成
    //       **与【场景】同级、恒出**（实取 `scriptwriter-prompts.log`：`【场景】宗主书房 · 日正当中，骄阳似火` 之后即出疆域行）；
    //     · 演员链（本文件）：却把它们**塞进 `recentBeatsSection`**（`recentSegs.length ?` 门内）⇒
    //       ★**那格没有"对话珠/流"时整行归零**（实取：星落镇那一格 dialogue 珠 = 0 ⇒ 永不出行；
    //       而同一聚合器**带 saveId 直调**对同一格却给得出 `【疆域】此地为「落星剑宗」辖境`）。
    //   ★修法：**搬位次、不删门**（"无归属/派生失败 ⇒ 空串"这条零行语义**仍由聚合器保证**，一行未改）——
    //     把两行移出 `recentBeatsSection`，改由下方 `placeFactsSection` 与【场景】同级渲染（两分支共用）。
    //   ★红线遵守：**"只述归属，不述消长"**（`sceneDialogueContextBuilder.js:104` 逐字·三链铁律 §1.3）**未动**；
    //     ★本批**未引入任何新取数**（两行仍是同一次 `agg` 的产物）。
    let recentTerritoryLine = ''; // WC2 疆域归属行（TD-TERRITORY-WC2）——★TD-20261012-PLACEFACTS：**渲成与【场景】同级·恒出**
    let recentGeoLine = ''; // 地理包含链行（TD-HUANGJI-GEO）——★同上（成对出列·地理行在疆域行后）
    // ★此地近况行（TD-20261012-PLACEFACTS 乙-1）：`scenes.hourlyAtmosphere.default` 原句 ⇒ `【此地】…`
    //   ★为什么要单独出一行（而不是留给【场景】行的氛围）：`TimeEngine.getHourAtmosphere` 的态②把
    //     `${地利}；此刻${天时}` **合成进【场景】** ⇒ 那句话已经在 prompt 里，但**混在行内、不可裁剪**；
    //     独立成行后，"按需提取"才有**可整行加/减**的抓手（负责人批「先做乙-1 的推荐方法」）。
    //   ★已如实登记的代价：与【场景】行的氛围**有短重复**（实取星落镇 h7：地利 40 字 / 合成行 52 字）；
    //     ★拆轴（【场景】只留天时）= 乙-2，**留待"按需提取"落地后再评估**（本批不动 `getHourAtmosphere`）。
    let recentTerrainLine = '';
    try {
      const sceneId = sceneContext?.sceneId || '';
      const cid = String(character?._id || character?.id || '');
      if (sceneId && saveId && gameId && cid) {
        const { aggregateSceneDialogueSegments } = require('./sceneDialogueContextBuilder');
        const agg = await aggregateSceneDialogueSegments({
          gameId, saveId, sceneId, characterId: cid, recentFull: PERCEPTION_RECENT_BEATS,
          nowSpacetime: sceneContext?.gameTime || null   // ★GW-029 now 锚：隔日旧流不进「方才身处的对话」
        });
        recentSegs = (agg?.beads || []).flatMap(b => b.segments || []).filter(s => (s?.text || '').trim());
        recentRounds = (agg?.beads || []).reduce((n, b) => n + (b.roundCount || 0), 0); // ★B2 息=round
        recentTerritoryLine = agg?.territoryLine || '';
        recentGeoLine = agg?.geoLine || ''; // TD-HUANGJI-GEO：地理行随 agg 捕获（漏此则渲染位恒空）
        recentTerrainLine = agg?.terrainLine || ''; // ★TD-20261012-PLACEFACTS 乙-1：此地近况行随 agg 捕获（同纪律）
      }
      const { probe } = require('../utils/probeLogger');
      probe('感知-近N息', `${name} 实际息数=${recentRounds} 段数=${recentSegs.length} N=${PERCEPTION_RECENT_BEATS} 场景=${sceneContext?.sceneId || '-'} 疆域=${recentTerritoryLine ? '有' : '无'}`);
    } catch (beatErr) {
      Logger.debug(`[CharacterAgent] ${name} 近N息聚合失败（降级无息序段）:`, beatErr.message);
      recentSegs = [];
      recentRounds = 0;
      recentTerritoryLine = '';
      recentGeoLine = ''; // TD-HUANGJI-GEO：与 territoryLine 对称纪律同置（捕获单行原子·此处防御性兜底）
      recentTerrainLine = ''; // ★TD-20261012-PLACEFACTS 乙-1：同对称纪律（三行原子降级）
    }
    // 材料组装：有珠子用珠子，无珠子用基础材料（空壳兜底）
    const hasBeads = (perception?.selfBeads?.length > 0) || !!perception?.moodHint;
    // YAO-PROMPT-M2（2026-08-23 雷定音）：「全量放宽，按照召回珠子的思路和逻辑链路同步，不重新搞独立链路」
    // ——召回窗（recallByTimeWindow V0）选了什么，感知就吃什么；撤 slice(0,3) 渲染端硬切。
    // 雷定音②「感知消费独白改造过的现实」实现口径：moodHint（她上一息的完整内心独白）
    // 与【最近 N 息】客观原文并列同进 material——感知吃到的不是纯客观息序列，
    // 而是「客观息序 ⊕ 她的内心滤镜」（人只按内心感知世界，主观性哲学）。
    // 不改写息序列文本（保留客观锚，防双重主观漂移）；moodHint 锚另见 `moodHint = subjVersion?.viewpoint …` 回退链（原 :382-389·今 :333-341）。
    // ★SURGE-20260920-B2：标签息数=actualRounds（Σ整珠 roundCount·诚实显示），不再用段数冒充
    const recentBeatsSection = recentSegs.length
      ? `\n【最近 ${recentRounds} 息】—— 你方才身处的对话\n${recentSegs.map(s => {
        // 2026-12-25 雷定音配套：玩家段回喂标签用真名（消除「玩家」与旁白「荒逆」双轨符号；不改 s.text 与珠存储）
        const isPlayerSeg = s && (s.speakerId === 'player' || s.speakerName === '玩家');
        const pName = playerCharacter && (playerCharacter.name || playerCharacter.characterName);
        const label = (isPlayerSeg && pName) ? pName : (s.speakerName || s.speakerId);
        return `${label}: ${s.text}`;
      }).join('\n')}`
      : '';
    // HJVP2.2 消费补刀（2026-08-30，95 档 §4.1 修法锚）：场景行提为两分支共用——
    // 照上方 recentBeatsSection 疆域行「公共拼接」同范式。氛围=时空体感，与疆域=政治归属同属
    // 「此刻所在」感知底座；此前 atmosphere 被锁死在无珠兜底分支，成熟角色（moodHint/selfBeads
    // 在场=常态）【场景】+氛围行整体消失（thought-prompts.log 恒零「；此刻」根因）。
    // 位次=【她的记忆】之后，与独白链 SubjectiveSensingService【场景】行同段位语义（同一字段
    // 同一段位，防双源漂移）；空值时不硬造——atmosphere 空则行内值位空串（原兜底分支行为保持）。
    // 98-雨谜 刀B（2026-08-30）：sceneLine 追加天气尾段——感知链零天气消费同案修复（98 档针2 链3）。
    // 数据源=SharedContextBuilder sceneLayer.weather（perceive 既有透传，零新增链路）；值空不硬造
    // （weather 空=无尾段，原行逐字保持）；一行改动 hasBeads 两分支共享（单入口红利，同 HJVP2.2）。
    // ★★TD-20261013-PLACEDESC（**丙**·负责人 2026-10-13 定音）：**让"这地方是什么"进演员感知**。
    //   ★病（本会话实测根因链的最后一环）：演员链只吃 `sceneContext.{sceneName, atmosphere, weather}`
    //     ⇒ ★**她能感知到"此地此刻什么氛围"，却感知不到"这地方是什么"**；
    //     而 `description`（场景主描述）**只进导演侧**（`ScriptwriterAgent.js:284-285`「场景描述：…」）。
    //   ★实证（2026-10-13 新档·林婉）：她被问"星落镇如何"时**只讲地理**、**没用上**注入的"数万人…热闹"——
    //     因为注入的三段（【此地】地利句 /【疆域】/【地理】）**也都不含 `description`** ⇒ ★**两条路都没给"是什么"**。
    //   ★数据**本来就已到位**（零新增查询）：`SharedContextBuilder.js:68` 早已把
    //     `description: saveCtx.currentScene?.description || saveCtx.scene?.description || ''` 放进 `sceneLayer`，
    //     `:144` 正是把它当 `sceneContext` 传给演员 ⇒ ★**本批只是"把它渲出来"**。
    //   ★形状与导演侧同轴（两链可对读）：`场景描述：{description}`；★位次 = 【场景】之后、`placeFactsSection` 之前
    //     （"这是什么地方" → "此刻如何/归谁/在哪"）。
    //   ★零行语义：`description` 空/缺 ⇒ 该行不出（与【此地】/【疆域】/【地理】同纪律）。
    //   ★长度边界（如实登记）：新增约 `description` 长度（本 game 88 档·多在 40–90 字，模型上限 2000）
    //     ⇒ 用于**减少编造**；若实测 prompt 预算吃紧，可改为"仅当玩家输入含地名时才出"。
    const sceneDescLine = sceneContext?.description
      ? `\n场景描述：${String(sceneContext.description).trim()}`
      : '';
    const sceneLine = `【场景】${sceneContext?.sceneName || sceneContext?.locationName || ''} ${sceneContext?.atmosphere || ''}${sceneContext?.weather ? ` 天气：${sceneContext.weather}` : ''}`;
    // ★2026-11-19（INV-20261119-RELPEER 乙-1/乙-2 · 感知面）：同场者 + 她认识的人两段——
    //   与独白链（SubjectiveSensingService）同源同模块（`npcPeerSegmentService`·单口），
    //   位次 = 【场景】之后、【疆域/地理】之前（语义：「这是什么地方 → 此刻还有谁在 → 她与他们什么关系」）。
    //   ★只读不写·空则不出·失败降级空段（摘掉本块即回滚）。
    let peerSegment = '';
    let rosterSegment = '';
    let relationSegment = '';
    let factionChronicleSegment = '';
    let worldKnownSection = '';
    let nonExhaustiveNote = '';
    // ★四层史书喂法 v3：legacy 拼装原样收进局部闭包；KNOWLEDGE_FEED_V2=off 或 V2 预计算异常时整体回退 legacy
    const buildLegacySegments = async () => {
      peerSegment = '';
      try {
        peerSegment = await require('./npcPeerSegmentService').buildNpcPeerSegment({
          character, saveId, gameId,
          selfCharacterId: character?.characterId || character?._id?.toString?.() || '',
          sceneId: sceneContext?.currentScene || sceneContext?.sceneId || '',
          selfName: name,
          presentCharacterIds: Array.isArray(presentCharacterIds) ? presentCharacterIds : null,
        });
      } catch (e) {
        Logger.warn(`[CharacterAgent] ${name} 同场/关系段构建失败（降级空段）:`, e && e.message);
      }
      rosterSegment = '';
      try {
        rosterSegment = await require('./rosterFactsService').buildRosterSegment({
          character, saveId,
          playerMessage: typeof playerMessage === 'string' ? playerMessage : ''
        });
      } catch (e) { /* 降级空段·不阻塞感知 */ }
      relationSegment = '';
      try {
        relationSegment = await require('./npcPeerSegmentService').buildRelationSegment({ character });
      } catch (relSegErr) {
        Logger.warn(`[CharacterAgent] ${name} 关系段构建失败（降级空段）:`, relSegErr && relSegErr.message);
      }
      factionChronicleSegment = '';
      try {
        factionChronicleSegment = await require('./factionQianlongService').buildFactionChronicleSegment({ character, saveId, gameId });
      } catch (facSegErr) {
        Logger.warn(`[CharacterAgent] ${name} 势力纪事段构建失败（降级空段）:`, facSegErr && facSegErr.message);
      }
    };

    if (process.env.KNOWLEDGE_FEED_V2 === 'off') {
      await buildLegacySegments();
    } else {
      try {
        const models = require('../models');
        let recentTurns = [], personDirectory = [], entityNames = [];
        try {
          const sq = require('./knowledgeRelevance').softQuery;
          const dlgRows = await sq(() => models.Dialogue.find({ saveId }).sort({ createdAt: -1 }).limit(3).select('message userMessage createdAt').lean(), 150, []);
          recentTurns = (Array.isArray(dlgRows) ? dlgRows : []).slice().reverse().map(d => ({ text: String(d?.message || d?.userMessage || '') })).filter(x => x.text);
        } catch (_) { recentTurns = []; }
        try {
          const sq = require('./knowledgeRelevance').softQuery;
          const [charDocs, facDocs] = await Promise.all([
            sq(() => models.Character.find({ gameId }).select('_id name').limit(300).lean(), 150, []),
            sq(() => models.Faction.find({ gameId }).select('name').lean(), 150, [])
          ]);
          personDirectory = (Array.isArray(charDocs) ? charDocs : []).map(c => ({ id: String(c._id), name: c.name })).filter(x => x.name);
          entityNames = (Array.isArray(facDocs) ? facDocs : []).map(f => f.name).filter(Boolean);
        } catch (_) { personDirectory = []; entityNames = []; }

        const selfSceneId = sceneContext?.currentScene || sceneContext?.sceneId || '';
        const kf = await require('./knowledgeFeedComposer').composeKnowledgeFeed({
          character, gameId, saveId, gameTime: sceneContext?.gameTime || null, sceneContext,
          playerMessage: typeof playerMessage === 'string' ? playerMessage : '',
          recentTurns, personDirectory, entityNames,
          presentCharacterIds: Array.isArray(presentCharacterIds) ? presentCharacterIds : null,
          selfSceneId, qianlongRoad: Array.isArray(perception?.qianlongRoad) ? perception.qianlongRoad : []
        });
        peerSegment = kf.peerSegment;
        rosterSegment = kf.rosterSegment;
        relationSegment = kf.relationSegment;
        factionChronicleSegment = kf.factionChronicleSegment;
        worldKnownSection = kf.worldKnownSegment ? `\n${kf.worldKnownSegment}` : '';
        nonExhaustiveNote = kf.nonExhaustiveNote || '';
      } catch (kfErr) {
        Logger.warn(`[CharacterAgent] ${name} V2 知识预计算失败（回退 legacy 拼装）:`, kfErr && kfErr.message);
        await buildLegacySegments();
      }
    }
    perception.rosterSegment = rosterSegment || '';
    perception.relationSegment = relationSegment || '';
    perception.factionChronicleSegment = factionChronicleSegment || '';
    const factionChronicleSection = factionChronicleSegment ? `\n${factionChronicleSegment}` : '';
    // 潜龙珠来路段（TD-QIANLONG-A V6·感知面·四渲染面之一）：过去态在【历史】后——
    // 有珠用珠/无珠兜底两分支都出（她是谁不因当下无珠而失忆过去·135 清单 §6.2）；
    // 条目 `  · ` 前缀与她的记忆 `  - [` 可区分（防串计·135 清单 §6.4 同源纪律）。
    // F2（2026-09-02 雷定音）：标题+血肉各有用途·事件珠必带血肉——条目渲染 = 标题(ageTag·summary)
    // + 血肉(顶层flesh·string真肉)换行缩进；框架珠flesh空→仅标题(待叙事填充=骨架不加肉)。
    // TD-QIANLONG-YAOFACE-A（2026-09-06 雷定音·九为色·触及之爻+显影）：对齐普通经历珠
    // dialoguePromptBuilder:1289 "X爻·卦—summary"——只事件珠有 yaoAnchor.position / yaoChange.postManifest
    // 才出"（触及·X爻·显影：…）"行；框架珠爻色层空→零行。感知面·四渲染面之一。
    const qianlongRoadSection = (perception?.qianlongRoad || []).length
      ? `\n${require('./qianlongRoadService').buildRoadSectionTitle(name)}\n${perception.qianlongRoad.map(b =>
          `  · ${require('./qianlongRoadService').roadItemPrefix(b)}${require('./qianlongRoadService').formatRoadLayerTag(b)}·${b.summary}${require('./qianlongRoadService').toldSourceNote(b)}${require('./qianlongRoadService').roadRelationNote(b)}${(b.flesh && String(b.flesh).trim())
            ? `\n      ${String(b.flesh).replace(/\n/g, '\n      ')}`
            : ''}${(b.yaoAnchor && typeof b.yaoAnchor.position === 'number')
              ? `\n      （触及·${b.yaoAnchor.name || ('第' + (b.yaoAnchor.position + 1) + '爻')}·显影：${String((b.yaoChange && b.yaoChange.postManifest) || '').replace(/\n/g, '\n      ') || '——'}）`
              : ''}`).join('\n')}`
      : '';
    // ★TD-INTELSPREAD-T2：告知注入观测（恒打含 0·MASTER §2.4）——听说行进 prompt 的可验证计数
    try {
      const { probe } = require('../utils/probeLogger');
      const road = perception?.qianlongRoad || [];
      probe('告知-注入', `面=感知 角色=${name} 来路行数=${road.length} 听说行=${road.filter(x => x && x.source === 'told').length}`);
    } catch (_) { /* 探针静默 */ }
    // ★TD-PLAYERGUARD2 P2-6（2026-09-12 小地道）：**玩家的来路**（NPC 感知玩家的过去）——
    //   整段走**单模板** `qianlongRoadService.buildPlayerRoadBlock`（P2-5 与导演面共用同一模板）；
    //   无珠 ⇒ `''`（**不输出空段**·判例㉓ 条件段纪律）。★差异**只在新增内容**：既有段一字不动。
    // 注：【玩家的来路】段头为硬契约（去重/strip 工具锚定），保持原段名不动；
    //     玩家姓名与性别由下方 `【玩家】<名字>（性别，代词…）` 行承载。
    const crossBeadsSection = (perception?.crossBeads || []).length
      ? '\n' + require('./qianlongRoadService').buildPlayerRoadBlock({ beads: perception.crossBeads })
      : '';
    // ★★TD-20261012-PLACEFACTS 甲案：**"此地事实"段**（疆域归属 + 地理包含链）——
    //   位次 = **紧接【场景】之后**、【最近 N 息】之前 ⇒ 与剧本师链（导演）位次**对齐**
    //   （导演链见 `ScriptwriterAgent.js:560-565`；两链同源同形状，判例⑯"两链都要注意到"）。
    //   ★两行都是**条件串**（聚合器已保证无归属/派生失败=空串）⇒ 此处**不需要**再套一层门；
    //     ★零行语义因此**逐字保持**：没归属就不出【疆域】、派生失败就不出【地理】。
    //   ★为什么搬到这一层（而不是留在 `recentBeatsSection`）：那一层的门是 `recentSegs.length`
    //     ⇒ **安静地点（无对话流）会连"此地归谁/在哪"一起失明**；而"此地"是**感知底座**，
    //     与【场景】同级才符合 HJVP2.2 的既有口径（「氛围与疆域同属『此刻所在』感知底座」·原 :511-519 注）。
    //   ★★TD-20261012-PLACEFACTS 乙-1（同日·负责人批「先做乙-1」）：本段**再添首位一行【此地】** ——
    //     取 `scenes.hourlyAtmosphere.default`（该档"地利"原句），让"这地方现在什么光景"**独立成行**。
    //     ★位次：`【此地】`（此地此刻）→ `【疆域】`（此地归谁）→ `【地理】`（此地在哪）→ 息序 ——
    //       语义递进："这是什么地方 · 它归谁 · 它在哪 · 刚刚发生什么"。
    //     ★与【场景】的氛围**有短重复**（已登记·见上方 `recentTerrainLine` 注）；换来的正是"整行可裁剪"。
    //     ★零行语义逐字保持（`terrainLine=''` ⇒ 该行不出），故此段依旧是**条件串拼接、不套新门**。
    const placeFactsSection = `${recentTerrainLine ? '\n' + recentTerrainLine : ''}${recentTerritoryLine ? '\n' + recentTerritoryLine : ''}${recentGeoLine ? '\n' + recentGeoLine : ''}`;
    // ★★★TD-20261012-PLACE-SCAN **消费侧接线（解现演员段）** —— 2026-10-12 负责人批
    //   「按需提取**先解现演员段**」。
    //   ★它补的是**这一整个问题的正身**：玩家问「星落镇现在怎么样」时，演员手里**原本一条"别处"的事实都没有**
    //     ⇒ 只能拿【历史】里的"末法/劫灰"顶"现状" ⇒ **编造**（实取编造原文：「星落镇荒了二十年，户籍册上剩不到七户」）。
    //   ★判据与消费侧：`placeNameScanner`（长名优先 + 包含护栏 + 短名例外口）
    //     → `placeFactsService.buildOnDemandPlaceFacts`（拼 `【此地】/【疆域】/【地理】` 三段）。
    //   ★**按需**（负责人定形「不需要每时每刻都挂进去」）：**没提到地名 ⇒ section='' ⇒ 一行不加**。
    //   ★**排除当前格**（`excludeSceneId`）：当前格的三段**本来就在** `placeFactsSection` 里 ⇒ 再注入即同段重复。
    //   ★**降级纪律**：独立 try/catch ⇒ 失败只丢这一段，**绝不拖垮**感知组装（同 M-3/近N息先例）。
    //   ★**回滚口**：置 `false` 即刻关闭（用于观测/对照实验），不改判据与消费侧。
    const ENABLE_ONDEMAND_PLACE_FACTS = true;
    let mentionedPlacesSection = '';
    let mentionedRouteSection = '';   // ★P6-B2：道路事实（独立于三闸；只给名+辰）
    if (ENABLE_ONDEMAND_PLACE_FACTS && playerMessage && gameId && saveId) {
      try {
        const { buildOnDemandPlaceFacts } = require('./placeFactsService');
        // ★★TD-20261013-PLACEGATE 甲（三闸接线）：判"她有没有资格知道别处"需要**三个坐标** ——
        //   ① `characterId` = **她的珠串**（`chronicle-v2` ownerType='character'·ownerId=她）——
        //      ★照上方 `:499` 同式（`String(character?._id || character?.id || '')`；那个在 try 块内，出块即失效）；
        //   ② `currentSceneId` = ★**她自己的格**——**不是**玩家格（修7）；优先链见 `_placeGateSceneId`：
        //      ① `presenceLocation`（在场权威）→ ② `sceneContext.sceneId`（她与玩家同格时的既有口径·**保留**）
        //      → ③ null（⇒ 闸③ 读不到基准 ⇒ 保守降级）。★**禁止回落账 D**（`runtimeState.currentLocation`）。
        //   ③ `nowSpacetime` = **此刻**（`sceneContext.gameTime`·修4：与存档 `worldState.gameTime` 同钟·非第二套钟）。
        const characterId = String(character?._id || character?.id || '');
        // ★B-0（2026-10-29 雷令）· **账 D 禁作在场/位置依据**：
        //   ① 在场权威 = `presenceLocation`（A/B 批口径）；
        //   ② 权威缺失 ⇒ 保留既有「与玩家同格」回落 `sceneContext.sceneId`（**不是账 D**）；
        //   ③ 两者皆无 ⇒ `null`（保守降级）；
        //   ④ 账 D（`runtimeState.currentLocation`）**永不回落**，仅作比较（`_probeAccountDUsage`）→ 不一致仍报 `在场-账D-读取`。
        const currentSceneId = this._placeGateSceneId(character, sceneContext);
        try { this._probeAccountDUsage({ point: 'CharacterAgent按需地名', charName: name, character }); } catch (_) { /* 埋点静默 */ }
        const nowSpacetime = sceneContext?.gameTime || null;
        const r = await buildOnDemandPlaceFacts(playerMessage, {
          gameId, saveId,
          excludeSceneId: sceneContext?.sceneId || null,
          characterId, currentSceneId, nowSpacetime,
          characterName: name,
          userId                          // ★2026-10-18 向量语义兜底（关键词空时语义补一枪·预设链须 userId）
        });
        mentionedPlacesSection = r.section || '';
        mentionedRouteSection = r.routeSection || '';
        const { probe } = require('../utils/probeLogger');
        // ★判级分布（修10 探针的第二处落点）：`full/resident/none` 逐格可见——★none 的格**不进** `places`（零段），
        //   故此处读的是"**实际给了段的**那些格"的判级；被打回的格由 `placeFactsService` 的『按需-三闸』针留痕。
        probe('按需-地名事实', `${name} 命中=${r.places.length} 地点=${r.places.map(p => p.name).join('/') || '-'} 段长=${mentionedPlacesSection.length} 排除当前格=${sceneContext?.sceneId || '-'} 判级=${r.places.map(p => p.level).join('/') || '-'}`);
      } catch (pfErr) {
        mentionedPlacesSection = '';   // ★本段失败不影响感知其余材料
        mentionedRouteSection = '';
        Logger.debug(`[CharacterAgent] ${name} 按需地名事实失败（降级零段）:`, pfErr.message);
      }
    }
    // ★★★TD-20261017-WORLDFACTS 丙（2026-10-17 dingyined）：**"天下/势力现状"按需段** ——
    //   与【提到的地点】**并列**（同一段位·同纪律族）：
    //   ★判据与供给分离：`placeNameScanner.scanAndResolveFactions`（势力名）+ `WORLD_QUESTION_KEYS`（天下问法词表）
    //     只负责"认出"，`worldFactsService.buildWorldFacts` 负责"供给"（关系标签不过闸·近事过传播闸·
    //     自家势力 full 不过闸·fail-closed 零段——令 §二/§七）。
    //   ★传播基准 = `sceneContext.sceneId`（对话发生地·§七.5 P0 定夺「已在传·省一次读」）；
    //     现在时刻 = `sceneContext.gameTime` 经 `toTotalYears` 权威换算（与上方面三闸同一钟）。
    //   ★**双视角并存不合并**（Q-4）：本段是"她听说的"（NPC 侧），玩家侧【天下大势】是"书"——各管各的。
    //   ★**降级纪律**：独立开关 + 独立 try/catch ⇒ 失败只丢这一段，**绝不拖垮**感知组装（照 `:619/:644` 先例）。
    //   ★撞红预案（§七.6）：新段不含「（本命卦：」形 ⇒ 不撞 S-10-count；渲染 String 归一在供给面兜住（HEALTH-1）。
    const ENABLE_ONDEMAND_WORLD_FACTS = true;
    let mentionedWorldFactsSection = '';
    if (ENABLE_ONDEMAND_WORLD_FACTS && playerMessage && gameId && saveId) {
      try {
        const { buildWorldFacts } = require('./worldFactsService');
        const { toTotalYears } = require('../config/time-hierarchy');
        const nowSpacetimeWf = sceneContext?.gameTime || null;
        const wf = await buildWorldFacts({
          gameId, saveId,
          message: playerMessage,
          playerSceneId: sceneContext?.sceneId || null,                          // ★传播基准 = 对话发生地（§七.5）
          nowTotal: nowSpacetimeWf ? toTotalYears(nowSpacetimeWf) : null,        // ★缺时刻 ⇒ 闸缺省不过（N-3 缺省诚实）
          characterDoc: character,                                               // ★Q-3 自家势力判定（全局文档 factionId/factionTitle）
          characterName: name,
          userId                                                                 // ★2026-10-18 向量语义兜底（预设链须 userId）
        });
        mentionedWorldFactsSection =
          (wf.factionBlocks.length ? `\n【提到的势力】\n${wf.factionBlocks.join('\n')}` : '')
          + (wf.worldSection || '');
      } catch (wfErr) {
        mentionedWorldFactsSection = '';   // ★本段失败不影响感知其余材料（同地名段纪律）
        Logger.debug(`[CharacterAgent] ${name} 按需天下/势力事实失败（降级零段）:`, wfErr.message);
      }
    }
    // ★★TD-20261218-KNOWLEDGE-BRIDGE（雷 2026-12-18 甲案）：三族按需事实原本只拼进下面的 material（思考层），
    //   对白两链只从 perception 渲染【角色感知】⇒ 补挂同一个 perception 对象（同 rosterSegment 先例）。
    //   仅加法：空串照挂（渲染端 .trim() 后不出）；供给/三闸/段文字一字未改。
    //   对白导演受 withDialogueOnDemandFacts 闸（默认 false）；移动叙事 prompt 逐字不变。
    perception.mentionedPlacesSection = mentionedPlacesSection || '';
    perception.mentionedRouteSection = mentionedRouteSection || '';
    perception.mentionedWorldFactsSection = mentionedWorldFactsSection || '';
    const spatialCardSection = perception?.spatialCard ? '\n' + String(perception.spatialCard).trim() : '';
    if (perception?.spatialCard) {
      try {
        const { probe } = require('../utils/probeLogger');
        probe('P6-注入-思考', `角色=${name || character?.name || '-'} 卡长=${String(perception.spatialCard).length}`);
      } catch (_) { /* 埋点不阻塞 */ }
    }
    // ★S-3（P3 须修 B/C）：【历史】段条件出——全骨架时 formatHistoryBeads 返回 '' ⇒ **整段不出**（不打空头）；
    //   并把 saveId/owner 传给 formatter 打 `S-3-骨架语省略` 条件针（生产可观测）。
    const historyText = hasBeads
      ? require('./memoryGalleryFormatter').formatHistoryBeads(perception.selfBeads || [], { saveId, ownerId: character && character._id ? String(character._id) : '' })
      : '';
    const historySection = historyText ? `\n【历史】${historyText}` : '';
    const currentTripText = require('./memoryGalleryFormatter').formatCurrentTripFact(perception?.currentTrip);
    const currentTripPrefix = currentTripText ? `${currentTripText}\n` : '';
    // ★M1 配套：moodHint 初值非空时逐字节保持原模板；初值为空（如无 L1 内心的观外自转角色）不出孤立【XX的记忆】空头标题
    const _moodMemoryPrefix = (perception.moodHint || '').trim() ? `【${name}的记忆】${(perception.moodHint || '').substring(0, 50000)}\n` : '';
    const material = hasBeads
      ? `${currentTripPrefix}${_moodMemoryPrefix}${sceneLine}${sceneDescLine}${peerSegment}${rosterSegment}${factionChronicleSection}${spatialCardSection}${placeFactsSection}${mentionedPlacesSection}${mentionedRouteSection}${mentionedWorldFactsSection}${recentBeatsSection}${historySection}${qianlongRoadSection}${crossBeadsSection}${worldKnownSection}${nonExhaustiveNote}`
      : `${currentTripPrefix}${sceneLine}${sceneDescLine}${peerSegment}${rosterSegment}${factionChronicleSection}${spatialCardSection}${placeFactsSection}${mentionedPlacesSection}${mentionedRouteSection}${mentionedWorldFactsSection}${recentBeatsSection}
【${name}正在】${activity || '静立'}（当前日程）${qianlongRoadSection}${crossBeadsSection}${worldKnownSection}${nonExhaustiveNote}`;

    // S48 消费针（TD-QIANLONG-A V7·感知面·条件针：有段才记零噪音）
    try {
      if ((perception?.qianlongRoad || []).length) {
        const { probe } = require('../utils/probeLogger');
        const roadLen = perception.qianlongRoad.reduce((n, b) => n + (b.ageTag || '').length + (b.summary || '').length + (b.flesh || '').length, 0);
        probe('S48-来路段-感知', `角色=${name} 珠数=${perception.qianlongRoad.length} 标签数=${Array.isArray(character?.relationshipTags) ? character.relationshipTags.length : 0} 行长=${roadLen} 源=档内`);   // TD-B2·B2-13 源字段
      }
    } catch (_) { /* 针失败静默 */ }

    // 消费暗卫·「感知-氛围行」条件针（HJVP2.2 补刀·95 档 T2，2026-08-30）：atmosphere 非空才记
    // （零噪音纪律，与 S45-氛围合成针同款）；shape 与 S45 同构（场景/时辰/地利/天时/独占/长）——
    // 对账纪律：S45 到站针响（userSaves 低频到站）→ 下一场对话本针必响（同链跨面闭环）。
    // 地利/天时/独占由合成值形态判：含「；此刻」=态②双轴（连接词逐字=唯一合成签名⇒双有·独占否）；
    // 单值形态（态①override/态③仅地利/态④仅天时）——timeEngine 态④返回历法原值（`if (hourAtmo) return calendar…atmosphere`·原 :552·今 :557·无「此刻」
    // 前缀，历法氛围词实形如「夕阳西下，倦鸟归巢」），终串无从归属轴，三字段全记 ? 不硬造
    // （感知链无 scene/calendar 原始数据，S45 在 userSaves 有 scene 对象可真判；对账时 S45 记
    // 实值而感知针记 ?，即为可解释分歧。小天道核对修正 2026-08-30：原「此刻开头=态④」判据与
    // 态④实形不符，态④会双反误记地利/天时——单值形态改全 ? 不硬造）。
    // 末尾合成=是/否 供 thought-prompts.log「；此刻」实词锚 grep 对账（渲染实词审计法：
    // 针管走到没有，实词管走到后长什么样）。
    try {
      const { probe } = require('../utils/probeLogger');
      const atm = (sceneContext?.atmosphere || '').trim();
      if (atm) {
        const isSynth = atm.includes('；此刻');   // 连接词逐字纪律③：态②唯一签名
        probe('感知-氛围行', `${name} 场景=${sceneContext?.sceneId || '-'} 时辰=${sceneContext?.gameTime?.hour ?? '-'} 地利=${isSynth ? '有' : '?'} 天时=${isSynth ? '有' : '?'} 独占=${isSynth ? '否' : '?'} 长=${atm.length} 合成=${isSynth ? '是' : '否'}`);
      }
    } catch (_) { /* 针静默（埋点不是业务） */ }

    // 2026-08-24 雷定音「感知锚定防漂移」+ 08-24 放宽（雷：感知也该放宽试试）：
    // 锚从「末句」扩为「moodHint 全文（上一息内心完整，≤300 字）」——此刻感知建立在刚才的完整心绪之上，
    // 防漂移更强；截断防 prompt 膨胀（300 字内=可感知的完整一段）。
    let perceptionAnchorLine = '';
    try {
      const mood = (perception.moodHint || '').trim();
      if (mood) {
        const anchor = mood.split(/\n/).filter(Boolean).join('；').substring(0, 300);
        if (anchor) perceptionAnchorLine = `【你上一息的感受】${anchor}`;
      }
    } catch (_) { /* 锚失败降级无 */ }
    try {
      const { trace } = require('../utils/contextTrace');
      trace(`感知锚 ${perceptionAnchorLine ? '有(尾句' + perceptionAnchorLine.length + '字)' : '无(moodHint空)'} (${name})`);
    } catch (_) { /* 追踪静默 */ }

    // YAO-PROMPT-P1（2026-08-23 雷定音）：感知层注入角色身份卡（全量人设+卦象六爻+观法）——
    // 此前感知只有名字+本命卦，「此刻/心意」碎片不带性格纹理（多人场偏移感根因之一，会典70 §二）。
    // 复用 standard 段11/13/15 同源构建器（M-2 定音：不另起链路）。
    let identityCard = '';
    try {
      const { buildIdentityCard } = require('./identityCardBuilder');
      // E3-PROMPT Step4b（2026-08-25）：感知链合成视图数据源——读档合并 houtian（九·显影）+
      // yaoLastChange（最近变卦）；character 已带（场景链 present 挂载）则跳过读档；
      // 注入粒度 medium（P1-④：感知吃得到变爻演进，非全量人设）
      let cardCharacter = character;
      if (saveId && models?.UserSave?.findById && character) {
        const cid = String(character._id || character.id || '');
        const saveDoc = await models.UserSave.findById(saveId).lean();
        const st = saveDoc?.data?.characterStates?.[cid];
        if (st?.houtian || (Array.isArray(st?.yaoHistory) && st.yaoHistory.length)) {
          cardCharacter = {
            ...character,
            houtian: st.houtian || undefined,
            yaoLastChange: Array.isArray(st.yaoHistory) && st.yaoHistory.length ? st.yaoHistory[st.yaoHistory.length - 1] : undefined
          };
        }
      }
      // ★2026-11-12 雷定音：恢复 full（原始 2026-08-23 设计=P-1 感知注身份卡；2026-08-25 E3 曾改 medium
      //   “防稀释即时感知+省 token”，现按“百万上下文/资料完整优先”回 full；medium 的防稀释理由保留在
      //   identityCardBuilder 注释中，若实测感知被稀释再按角色回退 medium）。
      // ★半退役：同上，固定 full；作者显式控制另立
      identityCard = buildIdentityCard(cardCharacter, 'full');
      try {
        require('../utils/probeLogger').probe('身份卡-长度', `面=感知 角色=${name} 粒度=full 卡长=${identityCard.length}`);
      } catch (_) { /* 埋点不阻塞 */ }
    } catch (cardErr) {
      Logger.warn('[Thoughts] 身份卡构建失败（降级无卡）:', cardErr.message);
    }

    // E3-PROMPT-FIX Q5：感知是 50-150 字碎片 JSON（非完整内心），区间与独白分开治理——
    // present 维持 50-150 字硬规格；draft 补上限（原「可短可长」无界，实测漂移源）。
    // OUTPUTPROVENANCE：只给 CURRENTTRIP 活跃域加窄接口；legacy prompt 逐字保持。
    const provenanceActive = !!perception?.currentTrip;
    const thoughtSources = provenanceActive
      ? this._buildThoughtSourcePlates({ character, sceneContext, perception })
      : [];
    // ★★TD-20261126-MULTIACTOR-PROBE（批0 · F-47）· 多体观测旁路数据（**只搬运**，不重算投影）
    //   源牌计数/属主判定来自**上面同一次** `_buildThoughtSourcePlates`；claimsTotal/parseStatus 在
    //   `markParse` 时补。该数据只作 thoughts 对象上的非 prompt 键返回，由 `perceive` gate 前摘除
    //   ⇒ **不进 `perception.thoughts`、不落珠、不进 Prompt**（同 `__identityCard` 旁路范式）。
    const multiActorPlateMeta = (() => {
      try {
        if (!provenanceActive) return null;
        // 开关关 ⇒ 连旁路键都不挂（thoughts 对象与批前逐字同形——零行为证据的口径）
        if (!require('./multiActorObserver').enabled()) return null;
        const trip = perception?.currentTrip || null;
        const tripPlates = thoughtSources.filter(
          (s) => s && (s.kind === 'currentTripAction' || s.kind === 'currentTripMovement')
        );
        const characterKey = String(character?._id || character?.id || '');
        const tripOwner = String(trip?.ownerId || '');
        // I3 判据原料：action/movement 类源牌只许指向**她自己**那次行程（actionId/movementEntryId）
        const ownerOwned = tripPlates.every((s) => (s.kind === 'currentTripAction'
          ? s.refId === String(trip?.actionId || '')
          : s.refId === String(trip?.movementEntryId || '')));
        return {
          platesCount: thoughtSources.length,
          plateIds: thoughtSources.map((s) => `${s.kind}:${s.refId}`),
          ownerScoped: ownerOwned && (!tripOwner || tripOwner === characterKey)
        };
      } catch (_) { return null; }
    })();
    const sourceLines = thoughtSources.map(s =>
      `${s.sourceId}|idType=${s.idType}|kind=${s.kind}|可声明=${s.allowedModes.join('/')}`
      + `${s.toldMeta?.toldFrom ? `|toldFrom=${s.toldMeta.toldFrom}|toldHop=${s.toldMeta.toldHop}` : ''}`
      + `|摘要=${String(s.materialText || '').replace(/\s+/g, ' ').substring(0, 80)}`
    ).join('\n');
    const provenancePrompt = provenanceActive ? `4. claims：0-3条事实声明；纯情绪/寒暄/修辞=[]。每项只能是 {"target":"present|draft","text":"该字段中唯一精确出现一次的原文","as":"亲历|听说|推断|想象","sourceIds":["S1"]}。亲历/听说/推断必须选合法源牌，推断至少一据，想象空源；推断须明示“我猜/或许/想来”，想象须明示“我在想/若是”，unknown禁用。
不要解释，不要分段，严格按 JSON 输出：
{"present":"...","draft":"...","intention":"...","claims":[{"target":"present","text":"...","as":"亲历","sourceIds":["S1"]}]}
【声明源牌·只准选 sourceId，不得自造】\n${sourceLines}` : '';
    // ★★精准补丁（跨期实验断链实证后雷定音增设）：接触日历硬锚 + 源对话原句回溯。
    //   开关 `EMERGENCE_PRECISE_PATCH`（OFF ⇒ `precisePrefix=''`，user 串与改前逐字节一致；演员 `thoughts` 三键契约不变）。
    let precisePrefix = '';
    const _emgC = require('./emergenceContract');
    const _anchorOn = _emgC.isContactAnchorOn();
    const _echoOn = _emgC.isSourceEchoOn();
    if (_anchorOn || _echoOn) {
      try {
        const SDR = require('./sourceDialogueRecall');
        const gt = sceneContext?.gameTime || null;
        const pCharId = (playerCharacter && (playerCharacter.characterId || playerCharacter._id)) ? String(playerCharacter.characterId || playerCharacter._id) : '';
        // ★M2：取玩家真名供接触锚与源回溯标签用名（复用已有 playerCharacter，零新增查库）
        const pName = String(playerCharacter?.name || playerCharacter?.characterName || playerCharacter?.userName || '').trim();
        const charId = String(character?._id || character?.id || '');
        const [anchorRes, echoRes] = await Promise.all([
          _anchorOn ? SDR.buildPlayerContactAnchor({ saveId, characterId: charId, gameId, gameTime: gt, playerCharId: pCharId, playerName: pName }) : Promise.resolve({ text: '', daysSince: null }),
          _echoOn ? SDR.recallSourceDialogueByQuery({ saveId, characterId: charId, gameId, playerMessage, gameTime: gt, playerName: pName }) : Promise.resolve({ lines: [], matchedCount: 0, terms: [] })
        ]);
        if (anchorRes.text && perception) perception.playerContactAnchorText = anchorRes.text;
        if (echoRes.lines.length && perception) perception.sourceEchoLines = echoRes.lines;
        const echoSection = echoRes.lines.length ? `\n【旧事原话回溯（与你刚问的事直接相关的旧对话原文·只供还原真实细节）】\n${echoRes.lines.join('\n')}` : '';
        precisePrefix = `${anchorRes.text ? anchorRes.text + '\n' : ''}${echoSection ? echoSection + '\n' : ''}`;
        try {
          require('../utils/probeLogger').probe('精准补丁-感知锚',
            `角色=${name} 间隔日=${anchorRes.daysSince != null ? anchorRes.daysSince : '-'} 当面间隔=${anchorRes.faceDaysSince != null ? anchorRes.faceDaysSince : '-'} 传音间隔=${anchorRes.voiceDaysSince != null ? anchorRes.voiceDaysSince : '-'} 回溯原句=${echoRes.lines.length} 词=${(echoRes.terms || []).join('/')}`);
        } catch (_) { /* 埋点静默 */ }
      } catch (patchErr) {
        Logger.warn('[Thoughts] 精准补丁装配降级（不阻塞主链）:', patchErr.message);
      }
    }

    const prompt = {
      system: `你是${name}${_selfGender ? `（${_selfGender}）` : ''}的内心（${hexagram || '未知卦象'}）。此刻玩家说了话，你以第一人称写：
1. present：你此刻的实时感受（严格控制在 50-150 字碎片化感知——不是完整独白，是掠过心头的念头）
2. draft：你想说的话（一句对话草稿，控制在 100 字内）
3. intention：你此刻的意愿方向（一个词：靠近/回避/试探/沉默/好奇/警惕）
${provenancePrompt || '不要解释，不要分段，严格按 JSON 输出：\n{"present":"...","draft":"...","intention":"..."}'}`,
      user: `${precisePrefix}${material}${buildPlayerAnchorLine(playerCharacter) ? '\n' + buildPlayerAnchorLine(playerCharacter) : ''}\n【玩家说】${playerMessage || ''}${perceptionAnchorLine ? '\n' + perceptionAnchorLine : ''}`
    };
    // 身份卡挂 system 尾部——「你是谁」在前，「此刻材料」在后（对齐独白层人设段位置语义）
    if (identityCard) prompt.system = prompt.system + '\n【角色身份】\n' + identityCard;
    // ★D7b（Y-6 体质格）：身份卡已含体质行时零重复；无卡/未含时补一行（轻量模板路径）
    const constitutionText = character && character.innateConstitutionText;
    if (constitutionText && !String(identityCard || '').includes('【体质】')) {
      prompt.system = prompt.system + '\n' + constitutionText;
    }

    // ★★provenance 载荷（判10·会典 91 §3.3）：**只算指纹·不改 prompt 一个字节**。
    //   ★挂点 = 返回的 `thoughts` 对象上的**非 prompt 键** `promptDigest`：
    //     消费侧（`dialoguePromptBuilder`）只逐键取 `thoughts.present` / `thoughts.intention`（+ `moodHint`），
    //     ★不做整对象序列化（本批 ✦锚✦ 钉住）⇒ **该键不进 prompt**，故不构成"输入污染"。
    const promptDigest = canonicalPromptDigest(prompt);

    // E3-PROMPT-FIX 方案②（2026-08-26 雷定音 Q2）：感知链接入 SENTINEL 审计（第四链路 perception/T 组）——
    // 九为色主注入点此前裸奔（缺陷B），审计失败静默降级绝不阻塞感知主链（与独白链 `独白 Prompt 哨点审计` try/catch 同构·原 :397-436·今 SubjectiveSensingService.js:508-530）。
    try {
      const PromptAuditService = require('./promptAuditService');
      const report = PromptAuditService.audit({
        prompt: prompt.system + '\n' + prompt.user,
        path: 'perception',
        mode: 'scene',
        context: {
          saveId, gameId,
          // 数据门复用感知层已有 houtianEvidence（_perceive 挂载，零新逻辑）；
          // hasMoodHint 与渲染门同构（trim 后非空才算有锚）；
          // hasAtmosphere（HJVP2.2 补刀·95 档 T3）：T-08 氛围行条件哨点数据门，同构 trim 判
          hasHoutianEvidence: !!perception?.houtianEvidence,
          hasMoodHint: !!(perception?.moodHint || '').trim(),
          hasAtmosphere: !!(sceneContext?.atmosphere || '').trim()
        }
      });
      PromptAuditService.persist(report);
      if (report.verdict !== 'pass') {
        Logger.warn(`[PromptAudit] ${report.verdict} | perception | ${name} | ⚠ ${report.warnings.join('；')}`);
      }
    } catch (auditErr) {
      Logger.warn('[PromptAudit] 感知审计失败（非阻塞）:', auditErr.message);
    }

    // 显式使用用户 AI 设置（DEBT-09 教训：不走默认云端预设）
    // ★FIX3-COT（2027-01-01 主干问题3 · 根因修）：原 aiConfig 只拷 apiKey/apiUrl/model 漏传 chainOfThought ⇒
    //   ModelProvider 不发 thinking 参数、DeepSeek 服务端默认开启推理链：①推理链在沉重人设意象狂奔触发平台审核
    //   把正文置空（E4 AI_SAFETY_BLOCKED 误伤短对话）；②CoT 吃掉 500 maxTokens 致 JSON 截断（会典 135 伴生案）。
    //   口径（对齐 factionRelCondenseService 等短 JSON 任务关 CoT 成法，同时尊重用户显式开启）：仅显式 enabled===true 透传开，缺省一律关。
    //   注：E4 安全拦截判据本身（modelProvider content空+finish_reason=stop）为雷定音契约，本批不动。
    const _thoughtCot = (aiSettings?.chainOfThought && aiSettings.chainOfThought.enabled === true)
      ? { enabled: true, ...(aiSettings.chainOfThought.effort ? { effort: aiSettings.chainOfThought.effort } : {}) }
      : { enabled: false };
    const aiConfig = aiSettings ? {
      apiKey: aiSettings.apiKey,
      apiUrl: aiSettings.apiUrl,
      model: aiSettings.modelName || aiSettings.model,
      chainOfThought: _thoughtCot
    } : { chainOfThought: { enabled: false } };

    // TD-QMZ-1677FIX FIX-4：思考层检查点日志（并入档案库）——成功/失败/超时均落盘
    // 问题B②：补 aiConfig/timeout/errorCode/httpStatus——可区分「无 key fallback」vs「真请求失败」
    // vs「timeout abort」vs「HTTP 4xx」，不用再靠主对话日志旁证
    const startedAt = Date.now();
    let text = '';
    try {
      text = await ModelProvider.condense(prompt, {
        aiConfig,
        temperature: 0.7,
        maxTokens: 500,      // 碎片感知，轻量——非完整独白
        // ★★TD-AITRUNC-P2（2026-09-23 · INV-20260923-AITRUNC §五 修法4/5 二选一）：**本批选择"补检测"，
        //   **不动 500**。理由（写下来免得后来者再猜）：
        //   ① INV §八③明确**未证**「thought 82 字 100% 由 reasoning 吃额造成」——"模型自行提前收尾"未排除
        //      ⇒ 升到 1200 有可能只是**多花钱买同样的输出**（成本/延迟 INV §八④亦未压测）；
        //   ② 修法 4 的价值不依赖这个未证前提：**"截断"与"模型改说人话"必须可分辨**——本批已在下游
        //      `present-fallback-truncated` 留痕兑现（见该分支注释）；留痕跑一轮实测即可**反证/证实**是否真截断，
        //      届时再升 1200（有据可依）比现在猜一个数更符合雷的原则（不许写"找不到原因"的数）。
        //   ★若将来要升：改这一处（`condense` 的 options），并同步 `backend/tests/character-agent-thoughts.test.js`
        //      的 `maxTokens: 500` 断言（用例逐字钉着这个数——这是好事：改数必红，逼你写依据）。
        timeout: 35000,      // TD-QMZ-1677FIX 问题B①：8s→20s——DeepSeek 实测响应 17s，8s 窗口必 abort（契约暗卫侦察）
        // 2026-08-24 批次A 身份卡注入后感知 prompt 变大：实测 25.9s 响应撞 20s 超时（ERR_BAD_RESPONSE 空壳，09:27 单人场此刻行缺失根因）——20s→35s
        // 【老问题注记·2026-08-24 雷定音】AI 响应慢撞超时窗=老问题（8s→20s→35s 演进）：排查三问+参数纪律入 dahuang-field-test skill
        // （模型慢? latencyMs≈timeoutMs + ERR_BAD_RESPONSE / prompt 变大? fullPrompt 对比前场 / 解析方向? degraded 标记）
        jsonMode: true       // 稳定 JSON 契约输出
      });
    } catch (err) {
      this._logThoughtCheckpoint({ name, saveId, gameId, prompt, text: '', startedAt, ok: false, error: err, aiConfig, timeoutMs: 20000 });
      throw err;
    }

    // 解析 JSON（带容错）：非 JSON 时退化为整段文本作为 present
    const rawText = (typeof text === 'string' ? text : '').trim();
    const markParse = (result, status) => {
      // ★★F-44 数字闸旁路键（**非 prompt**）：本轮的检测素材 = 实收思考 prompt 的 user 串
      //   （material + 玩家输入 + 感知锚）。`perceive` 在 CURRENTTRIP 总闸后、赋值前取出并**删除** ⇒
      //   不进 `perception.thoughts`/珠/Prompt（与 `__identityCard`/`__multiActorObs` 同范式）。
      result.__materialText = String((prompt && prompt.user) || '');
      if (provenanceActive) {
        result.__outputProvenanceParse = status;
        // ★★★TD-20261126-MULTIACTOR-PROBE：多体观测旁路键（非 prompt 键）。
        //   `perceive` 在 gate 前摘除 ⇒ 不进 `perception.thoughts`/珠/Prompt（与 `__identityCard` 同范式）。
        if (multiActorPlateMeta) {
          result.__multiActorObs = {
            ...multiActorPlateMeta,
            parseStatus: status,
            claimsTotal: Array.isArray(result.claims) ? result.claims.length : 0
          };
        }
      }
      return result;
    };
    try {
      const parsed = JSON.parse(rawText);
      const result = {
        present: String(parsed.present || '').substring(0, 500),
        draft: String(parsed.draft || '').substring(0, 500),
        intention: String(parsed.intention || '').substring(0, 20),
        generatedAt: new Date(),
        promptDigest   // ★非 prompt 键（不进 system/user·见上方注释）
      };
      if (provenanceActive) result.claims = parsed.claims;
      result.__identityCard = identityCard; // ★旁路：只随 thoughts 返回，调用方摘除，不落 perception/珠
      this._logThoughtCheckpoint({ name, saveId, gameId, prompt, text: rawText, startedAt, ok: true, aiConfig, timeoutMs: 20000 });
      return markParse(result, 'parsed');
    } catch (e) {
      Logger.warn(`[CharacterAgent] ${name} thoughts JSON 解析失败，退化为 present 文本:`, e.message);
      // QMZ-20260811-006（2026-08-11 实测）：模型偶发复述任务指令而非输出内心 JSON
      // （银蕊/轩辕霓裳 07:56 输出「我们被问到以…输出JSON：present,draft,intention」），
      // 若把泄漏文本当 present 入库，会污染后续【角色感知】段与凝练召回上下文。
      // 判定为泄漏 → 返回空壳 thoughts（present=''），下游写珠点因 thoughts.present 为空
      // 回退 role_stub（不污染），与「思考失败只回退 thoughts」原则一致。
      // QMZ-20260811-006 扩展（2026-08-11 实测）：模型还可能回显 prompt 原文（echo 输入）——
      // 陆苍雪 17:03 输出「【场景】野味轩…【她正在】小酌独坐…【玩家说】…」，无任务指令
      // 特征（原检测漏过）→ present-fallback 把 prompt 复述当内心入库。补「prompt 结构标记
      // 回显」特征：含【场景】【她正在】【玩家说】等思考 prompt 段落标题 → 判泄漏置空。
      // PERS-JSONFIX（2026-08-24 雷实测钓出）：AI 在 present 文本内用了未转义引号（如「他说"专门来找苍雪"时」）
      // → JSON.parse 失败 → 旧 fallback 把整段 JSON 原文（含 {"present": 壳）当 present 注入导演 prompt「此刻」段
      // = 裸 JSON 泄漏（本场陆苍雪实证，scriptwriter-prompts「此刻：{"present":…」）。先剥壳抢救：
      // 以 "present":" 开头、","draft" 为终止锚（present 内部引号后必非 "draft"，锚稳定）。
      const SHELL_ANCHOR = /"present"\s*:\s*"([\s\S]*?)",\s*"draft"/;
      const shellMatch = rawText.match(SHELL_ANCHOR);
      if (shellMatch && shellMatch[1]) {
        const recovered = shellMatch[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').trim();
        Logger.warn(`[CharacterAgent] ${name} thoughts JSON 未转义引号，剥壳抢救成功（${recovered.length}字）`);
        this._logThoughtCheckpoint({ name, saveId, gameId, prompt, text: rawText, startedAt, ok: true, degraded: 'json-shell-recovered', aiConfig, timeoutMs: 20000 });
        return markParse({ present: recovered.substring(0, 500), draft: '', intention: '', generatedAt: new Date(), promptDigest, __identityCard: identityCard }, 'json-shell-recovered');
      }
      const LEAK_RE = /(输出JSON|被问到|以第一人称输出|不要解释，不要分段|严格按 JSON|present[、，,]\s*draft|第一人称写|【场景】|【[^】\n]{1,20}正在】|【[^】\n]{1,20}的记忆】|【玩家说】|【用户输入】)/;
      const isLeak = LEAK_RE.test(rawText);
      if (isLeak) {
        Logger.warn(`[CharacterAgent] ${name} thoughts 检测到任务指令泄漏，置空（写珠点回退 role_stub）`);
        this._logThoughtCheckpoint({ name, saveId, gameId, prompt, text: rawText, startedAt, ok: true, degraded: 'leak-empty', aiConfig, timeoutMs: 20000 });
        return markParse({ present: '', draft: '', intention: '', generatedAt: new Date(), promptDigest, __identityCard: identityCard }, 'leak-empty');
      }
      const result = {
        present: rawText.substring(0, 500),
        draft: '',
        intention: '',
        generatedAt: new Date()
      };
      // ★★TD-AITRUNC-P2（2026-09-23 · INV-20260923-AITRUNC §四 表「thought 内心」行 / §五 修法4）：
      //   ★**补检测**：thought 链此前**没有**截断检测——截断后 JSON 不闭合 ⇒ JSON.parse 失败 ⇒
      //   落进这里被静默记成 `present-fallback`（一种 `degraded`）⇒ ★**"模型改说人话"与"输出被截断"
      //   在留痕里长得一模一样，无法分辨**（INV §六② 判据缺口同族：陈年"疑似"无法升级为"确证"）。
      //   ★判据（**只用于留痕·不改行为**）：rawText 以 `{` 开头（=模型本意要出 JSON）却 parse 失败。
      //     `jsonMode: true` 下真·散文输出不会以 `{` 开头，故此判据**假阳性很低**；
      //     唯一可能误伤是"以 { 开头的散文"，那不是人话，仍值得标一格。
      //   ★为什么**只留痕不改行为**：改行为（如重试/升额）会动内心链 → 影响写珠 → 超出本批授权；
      //     本批只要求"让它可分辨"。留痕是 `thought-prompts.log` 的 `degraded` 字段（值不同即可区分）。
      //   ★实测依据（INV §四/§八③）：银蕊 raw 仅 82/75 字且**断在句中**，JSON 必然不闭合 ⇒ 本判据会命中。
      const looksJson = rawText.startsWith('{');
      const truncatedShell = looksJson && !/\}\s*$/.test(rawText);
      if (truncatedShell) {
        Logger.warn(`[CharacterAgent] ${name} thoughts 疑似**截断**（JSON 壳未闭合·${rawText.length}字·末20字=${rawText.slice(-20)}）`
          + '→ 按既有契约退化为 present（留痕 degraded=present-fallback-truncated，与"模型改说人话"可分辨）');
        try {
          const { probe } = require('../utils/probeLogger');
          probe('AI-截断', `thought链 角色=${name} JSON壳未闭合 字数=${rawText.length} 末20字=${rawText.slice(-20)}`
            + '（maxTokens=500 见 CharacterAgent 内注释·本批不动）');
        } catch (_) { /* 埋点静默 */ }
      }
      this._logThoughtCheckpoint({
        name, saveId, gameId, prompt, text: rawText, startedAt, ok: true,
        degraded: truncatedShell ? 'present-fallback-truncated' : 'present-fallback',
        aiConfig, timeoutMs: 20000
      });
      return markParse(result, truncatedShell ? 'present-fallback-truncated' : 'present-fallback');
    }
  }

  /**
   * 思考层检查点日志（TD-QMZ-1677FIX FIX-4 · 并入档案库）
   * 写入 backend/logs/thought-prompts.log（JSONL）——此前思考层失败只能从 ai-call-errors.log 间接看，
   * 无法看到 prompt/response/latency。落盘失败静默，不阻塞主链路。
   * 问题B②：补 model/apiUrl/hasApiKey/timeoutMs/errorCode/httpStatus。
   */
  static _logThoughtCheckpoint({ name, saveId, gameId, prompt, text, startedAt, ok, error = null, degraded = null, aiConfig = {}, timeoutMs = 0 }) {
    try {
      const fs = require('fs');
      const path = require('path');
      const logFile = require('../utils/logPath').logFilePath('thought-prompts.log'); // 支持 DAHUANG_LOG_DIR 干净目录
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      const entry = {
        ts: new Date().toISOString(),
        saveId: saveId || null,
        gameId: gameId || null,
        character: name,
        latencyMs: Date.now() - startedAt,
        ok,
        degraded,
        model: aiConfig.model || null,
        apiUrl: aiConfig.apiUrl || null,
        hasApiKey: !!(aiConfig.apiKey),
        timeoutMs,
        error: error ? String(error.message || error) : null,
        errorCode: error?.code || null,
        httpStatus: error?.response?.status || null,
        promptSnippet: (typeof prompt === 'object' ? prompt.user : prompt || '').substring(0, 200),
        responseSnippet: (text || '').substring(0, 200),
        // PERC-LOG（2026-08-23 雷问「感知埋点」补全）：全文落盘对齐独白规格——
        // 此前只有 200 字片段，排查「这个 NPC 的感知到底拿到了什么材料」要靠猜。
        // 感知 prompt 体量小（system 固定句式+user 材料），全文进 JSONL 无压力。
        fullPrompt: typeof prompt === 'object' ? { system: prompt.system || '', user: prompt.user || '' } : String(prompt || ''),
        // ★★弱引用自证（判10）：本行 `digest` 与珠上 `provenance.digest` **同一 canonical 函数**产出
        //   ⇒ 珠↔日志**可直接比对**（不必靠 `ts`+`saveId`+`character` 近似配时）。
        //   ★`digest` 是**轮级**键：同一轮多颗珠会共享它（判10 备注6）⇒ 反查须去重。
        digest: canonicalPromptDigest(prompt),
        fullResponse: text || ''
      };
      fs.appendFileSync(logFile, JSON.stringify(entry) + '\n');
    } catch (logErr) {
      /* 检查点日志落盘失败静默（不阻塞思考层主链路） */
    }
  }
}

module.exports = CharacterAgent;