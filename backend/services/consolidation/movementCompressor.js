/**
 * G·移动辰珠压缩（工序五）
 * ─────────────────────────────────────────────────────────────
 * 凝练引擎拆分件（DEEPDIVE-20260827-CENGINESPLIT 案A·批次 S1）
 * 源出：backend/services/consolidationEngine.js 第 3148~3370 行（基线 662c9f79（W1 后体检版·3373 行））
 * 门面：../consolidationEngine.js（单例出口不变，constructor 内 Object.assign 装配）
 * ─── 边界暗卫备注（雷 2026-08-27 施工令：哨点+注释防溯源断链）───
 * · 本文件只导出方法表（含 __meta 溯源），禁止 require 其他 consolidation/* 文件（防循环依赖）
 * · 依赖面仅限：models（同源延迟加载块）+ utils + 引擎既有内联 require
 * · this.* 一律经门面单例解析；跨桶互调（如 _consolidateToMonth→_generateMonthSubjectiveVersions）
 *   由门面装配后天然可用——任何桶内禁止缓存 this 引用到模块作用域
 * · 探针针名冻结（观测口径连续性）；新增逻辑先埋 [引擎-<域>-] 前缀探针再动手
 */
const Logger = require('../../utils/logger');
const modelProvider = require('../modelProvider');
const EmbeddingUtil = require('../../utils/embedding');
const nayiaEngine = require('../nayiaEngine');
const celestialEngine = require('../celestialEngine');
const YaoProfileBuilder = require('../yaoProfileBuilder');
const config = require('../../config');
// TD-20260915-MOVEMENT-PHASE 案C：phase 词表单源化——一律引用 constants/beadExpansion 基座，禁止字面量
const { MOVEMENT_PHASE } = require('../../constants/beadExpansion');

// B08: 从统一配置读取 embedding 模型，避免硬编码
const EMBEDDING_MODEL = config.embedding.model;

// ═══════════════════════════════════════════════════════════
// 应物六态凝练推进（Agent-O4 v1.0）
// 注：ObjectModel 在 O1 部署后可用；若未部署，consolidateObjectState 会优雅降级
// ═══════════════════════════════════════════════════════════
let ObjectModel = null;
let ChronicleV2 = null;
let chronicleService = null;
try { ObjectModel = require('../../models/object'); } catch (e) { Logger.warn('[ConsolidationEngine] ObjectModel 延迟加载失败（首次部署预期）:', e.message); }
try { ChronicleV2 = require('../../models/chronicle-v2'); } catch (e) { Logger.warn('[ConsolidationEngine] ChronicleV2 延迟加载失败（首次部署预期）:', e.message); }
try { chronicleService = require('../chronicleService'); } catch (e) { Logger.warn('[ConsolidationEngine] chronicleService 延迟加载失败（首次部署预期）:', e.message); }
module.exports = {
  /**
   * 移动辰珠凝练（按 phase 分级压缩 + 结构保真度校验）
   * 原则：保留结构，不是压缩文本。按 phase 分级压缩，爻变段落保留。
   *
   * @param {Array} movementBeads - beadType='movement' 的珠子数组
   * @param {String} userId - 用户 ID（预留，供后续 AI 压缩）
   * @returns {Object} 凝练后的珠子数据
   */
  _condenseMovementBeads(movementBeads, userId = null) {
    if (!movementBeads || movementBeads.length === 0) return null;

    // ★★G2.5-B1（T-04 · P1 §一 B1-6）：变爻态珠**不进压缩**（血肉永久保留在冷层）。
    //   必须放在 owner 分组**之前**——否则分组里还带着 blocked 珠，
    //   `condensedFrom` 会把它算进"已凝练"，C1 日任务就会给它写 `condensedTo`/标冷（语义反了）。
    //   全被滤空 ⇒ 返回 null（防直接调用/将来跨 owner 汇总；不按"首组"整批 return，避免误伤其它 owner 组）。
    const eligibleBeads = movementBeads.filter(
      b => !(b && b.metadata && b.metadata.consolidationBlocked === true)
    );
    if (eligibleBeads.length === 0) {
      Logger.debug('[ConsolidationEngine] 移动凝练：全部为变爻态珠（blocked）⇒ 跳过，不产日珠');
      return null;
    }

    // ═══════════════════════════════════════════════════════════════════════
    // ★★C1（QIXI-B2 · 行14 · A0 三面珠不得并成一颗）· **按 ownerType+ownerId 分组**
    //
    // 病（P1 行14 实读）：旧实现 `movementBeads[0]` 只取首颗、`condensedFrom` 却写全量
    //   ⇒ 若一次调用里混了 player/scene/character 三面珠（A0），会把"三个人各自的这一程"
    //   并成一颗凝练珠，且 `ownerType/ownerId` 取首颗（`ownerType 取 first`）——另两面被吞。
    // 修：先分组，**每组一颗**、`condensedFrom` **只含本组**。
    // ★生产面的组数恒为 1：`condenserQueue._handleConsolidateDay` 的查询已按
    //   `ownerType+ownerId` 过滤（`condenserQueue.js:793-803`）⇒ 一次日任务只含一个 owner。
    //   多组只会出现在"直接调用/将来跨 owner 汇总"——此处**不并珠**（那正是病），
    //   只凝第 1 组（= 一次调用一个 owner 的语义），其余组留痕、交给各自 owner 的日任务。
    // ═══════════════════════════════════════════════════════════════════════
    const groups = new Map();
    for (const b of eligibleBeads) {
      const key = `${String((b && b.ownerType) || 'player')}\u0000${String((b && b.ownerId) || '')}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(b);
    }
    const groupEntries = [...groups.entries()];
    if (groupEntries.length > 1) {
      Logger.warn(`[ConsolidationEngine] 移动凝练输入含 ${groupEntries.length} 个 owner 组（生产日任务应恒为 1）`
        + ` ⇒ 只凝第 1 组 ${groupEntries[0][0].replace('\u0000', '/')}，其余不并珠、留给各自 owner 任务`);
    }
    const groupBeads = groupEntries[0][1];   // ★本组（condensedFrom 只许含本组）
    const bead = groupBeads[0]; // ★本组首颗 = 这一程的结构样本（同组多颗由 condensedFrom 记全）
    const { movementMeta } = bead;
    if (!movementMeta || !movementMeta.segments) {
      return this._condenseStandard(bead); // 回退到标准凝练
    }

    const { segments, isIncomplete, pathHexagram, breathCount, startScene, endScene } = movementMeta;

    // 1. 按 phase 分级压缩
    const condensedSegments = segments.map(seg => {
      const compressionRatios = {
        [MOVEMENT_PHASE.DEPARTURE]: 0.6,   // 保留出发动机和初始爻位状态
        [MOVEMENT_PHASE.JOURNEY]: 0.4,     // 保留叙事转折点
        [MOVEMENT_PHASE.ARRIVAL]: 0.5,     // 保留最终场域卦和爻位落定
        [MOVEMENT_PHASE.MUTATION]: 0.8     // 突变段落几乎不压缩
        // ★C-5 乙（雷 2026-10-23）：原 `[MOVEMENT_PHASE.REDIRECT]: 0.7    // 改道段落轻度压缩` 已退役
      };

      const ratio = compressionRatios[seg.phase] || 0.5;

      // 爻变触发段落：几乎不压缩（压缩比 > 80%，即保留率 > 80%）
      if (seg.yaoTrigger?.triggered) {
        return {
          ...seg,
          compressedText: this._compressText(seg.text, { ratio: 0.8 }),
          isYaoPreserved: true
        };
      }

      // 特殊语义标签：保留关键细节
      if (['bond', 'combat', 'intimate'].includes(seg.semanticTag)) {
        return {
          ...seg,
          compressedText: this._compressText(seg.text, { ratio: 0.6 }),
          isSemanticPreserved: true
        };
      }

      // 普通段落：按 phase 压缩率
      return {
        ...seg,
        compressedText: this._compressText(seg.text, { ratio })
      };
    });

    // 2. 结构保真度校验（非阻塞，仅日志警告）
    try {
      this._validateStructureFidelity({ original: segments, condensed: condensedSegments });
      this._validateTagTransition(condensedSegments);
    } catch (e) {
      Logger.warn('[ConsolidationEngine] 移动辰珠结构保真度校验失败:', e.message);
    }

    // 3. 生成路途摘要
    const summary = this._generateMovementSummary({
      bead, condensedSegments, isIncomplete, pathHexagram, breathCount, startScene, endScene
    });

    const compressedTexts = condensedSegments
      .map(s => s.compressedText || s.text)
      .filter(Boolean);

    // 从摘要/压缩文本提取 100 字以内的氛围摘要（OBS-01）
    function extractAura(summary, flesh, maxLength) {
      const text = (summary || flesh || '').replace(/\n/g, ' ').trim();
      return text.length > maxLength ? text.substring(0, maxLength) + '...' : text;
    }

    const first = groupBeads[0];
    const yaoProfile = this._aggregateYaoProfile(groupBeads, 2);
    const beadManifest = this._aggregateBeadManifest(groupBeads);
    // ★★Y-C7（T-05 · P1-20261021-C2 §七 Y-C7「补」）：C1 flow 子集源珠的**多 owner 回链**。
    //   来源 = 源珠 `metadata.sharedMovementBeadId`（玩家珠→共享珠 / 共享珠自指 / 角色珠回链）；
    //   additive、去重去空；旧源无该键 ⇒ **omit**（不写空数组、不编幽灵 id）。
    const sharedMovementBeadIds = [];
    for (const b of groupBeads) {
      const id = b && b.metadata && b.metadata.sharedMovementBeadId;
      if (id && !sharedMovementBeadIds.includes(String(id))) sharedMovementBeadIds.push(String(id));
    }

    return {
      entryId: `chnv2_mov_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
      layer: 2, // 日 L2
      layerType: 'day',
      eventType: 'consolidated',
      beadType: 'movement',
      condensed: true,
      summary,
      narrativeArc: summary,
      flesh: compressedTexts.join('\n'),
      aura: extractAura(summary, compressedTexts.join('\n'), 100),
      spacetime: {
        year: first.spacetime?.year || 1,
        month: first.spacetime?.month || 1,
        day: first.spacetime?.day || 1,
        hour: null,
        hourName: null,
        sceneId: endScene || ''
      },
      gameId: first.gameId || '',
      saveId: first.saveId || '',
      ownerType: first.ownerType || 'player',
      ownerId: first.ownerId || '',
      movementMeta: {
        ...movementMeta,
        isCondensed: true,
        condensedAt: new Date()
      },
      condensedFrom: groupBeads.map(b => b.entryId),
      // ★Y-C7：仅在有回链时写键（旧源无键 ⇒ omit，读侧不编）
      ...(sharedMovementBeadIds.length ? { sharedMovementBeadIds } : {}),
      yaoProfile: yaoProfile || undefined,
      beadManifest: beadManifest || undefined
    };
  },
  /**
   * 结构保真度校验
   * - 标签保留率 100%
   * - 爻位拓扑同构（爻变触发段落的爻位标识保留）
   * - 爻变段落压缩比 > 80%（即保留率 > 80%）
   */
  _validateStructureFidelity({ original, condensed }) {
    // 标签保留率
    const originalTags = original.map(s => s.semanticTag);
    const condensedTags = condensed.map(s => s.semanticTag);
    const tagRetention = originalTags.every(tag => condensedTags.includes(tag));
    if (!tagRetention) {
      Logger.warn('[ConsolidationEngine] 标签保留率未达 100%');
    }

    // 爻位拓扑同构
    const triggeredOriginal = original.filter(s => s.yaoTrigger?.triggered);
    triggeredOriginal.forEach(origSeg => {
      const condSeg = condensed.find(c => c.breathIndex === origSeg.breathIndex);
      if (condSeg && condSeg.yaoTrigger?.yaoPosition !== origSeg.yaoTrigger.yaoPosition) {
        Logger.warn(`[ConsolidationEngine] 爻位标识不一致：breathIndex ${origSeg.breathIndex}`);
      }
    });

    // 爻变段落压缩比（简化：检查文本长度是否过短）
    triggeredOriginal.forEach(origSeg => {
      const condSeg = condensed.find(c => c.breathIndex === origSeg.breathIndex);
      if (condSeg && condSeg.compressedText) {
        const origLen = origSeg.text?.length || 1;
        const condLen = condSeg.compressedText.length;
        const compressionRatio = condLen / origLen;
        if (compressionRatio < 0.2) { // 压缩掉 80% 以上，保留率 < 20%
          Logger.warn(`[ConsolidationEngine] 爻变段落压缩比过低：${compressionRatio.toFixed(2)}（要求保留率 > 80%）`);
        }
      }
    });
  },
  /**
   * 标签突变检测
   * 若相邻 segment 语义距离 > 阈值，中间必须有过渡段或 mutationReason
   */
  _validateTagTransition(segments) {
    const semanticDistance = {
      'move→bond': 1, 'move→combat': 2, 'move→explore': 1,
      'bond→combat': 3, 'bond→intimate': 2, 'combat→intimate': 3,
      'tension→bond': 2, 'tension→combat': 1
    };

    for (let i = 0; i < segments.length - 1; i++) {
      const from = segments[i].semanticTag;
      const to = segments[i + 1].semanticTag;
      const distance = semanticDistance[`${from}→${to}`] || 0;

      if (distance > 2) {
        const hasTransition = segments[i + 1].phase === MOVEMENT_PHASE.MUTATION ||
                              segments[i + 1].mutationReason;
        if (!hasTransition) {
          Logger.warn(`[ConsolidationEngine] 标签突变无过渡：${from}→${to}（breathIndex ${i + 1}）`);
        }
      }
    }
  },
  /**
   * 生成路途摘要（含截断弧标记）
   */
  _generateMovementSummary({ bead, condensedSegments, isIncomplete, pathHexagram, breathCount, startScene, endScene }) {
    const triggeredCount = condensedSegments.filter(s => s.yaoTrigger?.triggered).length;

    // ★PR-06（2026-10-22）：展示名一律走 SceneNameResolver（GW-013：拼音 sceneId 永不进文案）；
    //   同步缓存未命中回退「某处」，宁缺不写拼音。路径本身仍保留 sceneId 在其它结构字段。
    let startName = '某处';
    let endName = '某处';
    try {
      const SceneNameResolver = require('../sceneNameResolver');
      const gameId = bead?.gameId || null;
      startName = SceneNameResolver.resolveSync(gameId, startScene) || '某处';
      endName = SceneNameResolver.resolveSync(gameId, endScene) || '某处';
    } catch (_) { /* 展示名失败不阻断凝练 */ }

    let summary = '';
    if (breathCount === 1) {
      summary = `凝缩态移动：一息之间从「${startName}」至「${endName}」${pathHexagram ? '，卦象「' + pathHexagram + '」' : ''}。`;
    } else {
      summary = `流动态移动：历时 ${breathCount} 息，从「${startName}」至「${endName}」${pathHexagram ? '，途经卦象「' + pathHexagram + '」' : ''}`;
      if (triggeredCount > 0) {
        summary += `，途中触发 ${triggeredCount} 次爻变。`;
      } else {
        summary += '，途中无爻变触发。';
      }
    }

    if (isIncomplete) {
      summary += ' [叙事未自然收束，后续可能补完]';
    }

    return summary;
  },
  /**
   * 文本压缩（简化版：保留前 ratio 比例的文本，后续截断）
   * MVP 阶段：不使用 AI，简单截断。后续可升级为 AI 压缩。
   */
  _compressText(text, { ratio = 0.5 } = {}) {
    if (!text || text.length < 50) return text; // 短文本不压缩
    const keepLength = Math.max(Math.floor(text.length * ratio), 30);
    return text.substring(0, keepLength) + '…';
  },
  /**
   * 标准凝练回退（当 movementMeta 缺失时）
   */
  _condenseStandard(bead) {
    return {
      entryId: bead.entryId,
      layer: bead.layer || 2,
      layerType: bead.layerType || 'day',
      eventType: 'consolidated',
      condensed: true,
      summary: bead.summary || '移动凝练',
      flesh: bead.flesh || '',
      condensedFrom: [bead.entryId]
    };
  },

  /**
   * ★★G2.5-C2-0（T-07 · P1-20261021-C2 §一 C2-1/C2-4/C2-9）· **`metadata.moveCondensed` 日级行迹 bundle**
   *
   * 纯格式化（零 DB 查询；展示名走 `SceneNameResolver`——缓存命中即无 DB，冷缓存才回查，
   *   失败回退「某处/彼处」，**禁拼音**）。**不写库**：写口唯一在 `condenserQueue._handleConsolidateDay`。
   *
   * 形状（P1 目标；`journeys[]` 每程一条，不每程一颗珠）：
   *   `{ version, day:{year,month,day}, ownerType, ownerId, journeys[], count, endedAt, flow }`
   *   `journeys[] = { fromScene,toScene,fromSceneName,toSceneName,text,pathHexagram,arrivalHexagram,
   *                   gameTime,at,hostBeadEntryId,ownerType,ownerId,clientRequestId, source:'trail' }`
   *
   * ★**不假写** `participants / breathCount / sharedMovementBeadId`：trail 条目无这三个字段
   *   （P1 §四 停手三项）⇒ 本函数不产它们（`null/omit`），待 Y-C3/C4/C7 定音。
   * ★`flowCondensed`（C1 的 `metadata.movementCondensed`）若给：**只引用其字段、不改其形状**，
   *   放 `flow:{condensedFrom,summary,ownerType,ownerId}`；无则 `flow:null`、`journeys` 只来自 trail。
   * ★旧日条目不补（只按传入 gameTime 的**同一游戏日**过滤）。
   *
   * @param {Object} p
   * @param {String} [p.gameId] 展示名解析用（缺 ⇒ 回退「某处/彼处」）
   * @param {'player'|'character'} p.ownerType
   * @param {String} p.ownerId
   * @param {Object} p.gameTime 目标日（y/m/d 必填；缺 ⇒ 抛/返回 null）
   * @param {Array<Object>} [p.trail] `worldState.positionTrail`
   * @param {Object|null} [p.flowCondensed] C1 `metadata.movementCondensed`
   * @returns {Promise<Object|null>} bundle；无合法日/无本 owner 当日行程 ⇒ null（不产空记录）
   */
  async buildMoveCondensedDayRecord({ gameId = null, ownerType, ownerId, gameTime = null, trail = [], flowCondensed = null } = {}) {
    if (!gameTime || gameTime.year == null || gameTime.month == null || gameTime.day == null) return null;
    if (!ownerType || ownerId == null || ownerId === '') return null;
    const day = { year: Number(gameTime.year), month: Number(gameTime.month), day: Number(gameTime.day) };
    const ownerIdStr = String(ownerId);
    const sameOwnerDay = (Array.isArray(trail) ? trail : []).filter(e => {
      if (!e || typeof e !== 'object') return false;
      if (String(e.ownerType || '') !== String(ownerType)) return false;
      if (String(e.ownerId == null ? '' : e.ownerId) !== ownerIdStr) return false;
      const gt = e.gameTime;
      if (!gt || gt.year == null || gt.month == null || gt.day == null) return false;   // 无时刻 ⇒ 不能归日（不编）
      return Number(gt.year) === day.year && Number(gt.month) === day.month && Number(gt.day) === day.day;
    });

    // 展示名：同一 scene 只解析一次（resolve 内部有缓存；失败回退不写拼音）
    const nameCache = new Map();
    const resolveName = async (sceneId, fallback) => {
      const sid = String(sceneId || '');
      if (!sid) return fallback;
      if (!nameCache.has(sid)) {
        let name = '';
        try {
          const SceneNameResolver = require('../sceneNameResolver');
          name = await SceneNameResolver.resolve(gameId, sid);
        } catch (_) { name = ''; }
        const ok = name && name !== '某处' ? name : fallback;
        nameCache.set(sid, ok);
      }
      return nameCache.get(sid);
    };

    const journeys = [];
    for (const e of sameOwnerDay) {
      const fromSceneName = await resolveName(e.fromScene, '某处');
      const toSceneName = await resolveName(e.toScene, '彼处');
      journeys.push({
        fromScene: String(e.fromScene || ''),
        toScene: String(e.toScene || ''),
        fromSceneName,
        toSceneName,
        text: String(e.text || ''),
        pathHexagram: String(e.pathHexagram || ''),
        arrivalHexagram: String(e.arrivalHexagram || ''),
        // 原样引用 trail 的八维时刻（逐字），`at` 序列化为 ISO（存 Mixed 可 JSON 化）
        gameTime: e.gameTime ? { ...e.gameTime } : null,
        at: e.at instanceof Date ? e.at.toISOString() : (e.at ? String(e.at) : null),
        hostBeadEntryId: e.hostBeadEntryId || null,
        ownerType: String(e.ownerType || ownerType),
        ownerId: String(e.ownerId == null ? ownerIdStr : e.ownerId),
        clientRequestId: e.clientRequestId || null,
        source: 'trail',
        // ★C2-2/Y-C3：trail 若带同行者（新条目才有）⇒ additive 抄进 journey；旧条目无键 ⇒ **omit**（不编）
        ...(Array.isArray(e.participants) && e.participants.length
          ? { participants: e.participants.map(p => String(p || '')).filter(Boolean) }
          : {}),
        ...(e.characterNames && typeof e.characterNames === 'object'
          ? { characterNames: { ...e.characterNames } }
          : {})
      });
    }
    if (journeys.length === 0) return null;   // 无行程 ⇒ 不产空记录（阴性锚）

    // ★Y-C7：flow 引用形状抽到唯一实现 `_buildFlowRef`（C2 与混合日补 flow 共用）
    const flow = this._buildFlowRef(flowCondensed, ownerType, ownerIdStr);

    return {
      version: 1,
      day,
      ownerType: String(ownerType),
      ownerId: ownerIdStr,
      journeys,
      count: journeys.length,
      endedAt: journeys[journeys.length - 1].at || null,
      flow
      // ★不产 participants/breathCount/sharedMovementBeadId（trail 无来源，待 Y-C3/C4/C7）
    };
  },

  /**
   * ★Y-C7 / C2-5b：C1 的 flow 引用形状（唯一实现）。
   * `buildMoveCondensedDayRecord` 与"混合日正常任务补 flow"共用，不写第二份抄写逻辑。
   * 只引用 C1 字段；`sharedMovementBeadIds` 去重去空、缺省 omit。
   */
  _buildFlowRef(flowCondensed, ownerType, ownerIdStr) {
    if (!flowCondensed || typeof flowCondensed !== 'object') return null;
    return {
      // ★只引用字段、不复制其整段形状（C1 段仍由 C1 独立维护）
      condensedFrom: Array.isArray(flowCondensed.condensedFrom) ? flowCondensed.condensedFrom.slice() : [],
      summary: flowCondensed.summary || '',
      ownerType: flowCondensed.ownerType || ownerType,
      ownerId: flowCondensed.ownerId || ownerIdStr,
      // ★★Y-C7：C2 flow 段 additive 抄 C1 的多 owner 回链（去重去空；旧缺省 ⇒ omit，不编）
      ...(Array.isArray(flowCondensed.sharedMovementBeadIds) && flowCondensed.sharedMovementBeadIds.length
        ? { sharedMovementBeadIds: [...new Set(flowCondensed.sharedMovementBeadIds.map(String).filter(Boolean))] }
        : {})
    };
  },

  /**
   * ★收口补齐（P3 条件 B）：混合日正常任务完成后，把 C1 的 `movementCondensed` 作为
   * C2 snapshot 的 `flow` 引用补上（含 `sharedMovementBeadIds`）；不改 snapshot 其它字段。
   * @returns {Object} 新 snapshot（无可引用 flow ⇒ 原 snapshot 原样）
   */
  attachFlowToMoveCondensedSnapshot(snapshot, flowCondensed, { ownerType = null, ownerId = null } = {}) {
    if (!snapshot || typeof snapshot !== 'object') return snapshot;
    const flow = this._buildFlowRef(flowCondensed, ownerType, ownerId == null ? '' : String(ownerId));
    if (!flow) return snapshot;
    return { ...snapshot, flow };
  },

  __meta: { domain: 'G·移动辰珠压缩（工序五）', source: 'consolidationEngine.js#3148~3370', baseline: '662c9f79（W1 后体检版·3373 行）', batch: 'S1+C2', methods: 7 }
};
