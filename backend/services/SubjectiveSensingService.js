/**
 * SubjectiveSensingService — 角色主观感应服务
 *
 * 千目凝珠 Phase 0（TD-P1，2026-07-27 雷定音）：
 *   对话后为当前角色生成独立的主观感应珠子——她的四层共振 + 她的内心活动。
 *   哲学根基：docs/元册/19-千目凝珠·分布式叙事本体论.md §7.3 第一条
 *   "对话后的角色独白：用轻量级调用让角色写一段'她刚才在想什么'
 *    （不呈现给玩家，只存入 Chronicle 作为主观珠子）"
 *
 * 职责：
 *   1. 为指定角色运行独立的四层共振查询（xiangResonance，零 AI）
 *   2. 调用 AI 生成角色内心独白（轻量级 Prompt，不呈现给玩家）
 *   3. 写入 ChronicleV2 作为主观珠子（eventType='subjective_sensing'，DEBT-12 契约扩展）
 *
 * 边界：
 *   - 异步非阻塞：由 dialogueService 后台任务调用，失败静默降级，不影响主对话流程
 *   - AI 配置：显式使用用户 AI 设置（aiSettings），不走默认云端预设（DEBT-09 教训）
 *
 * @module services/SubjectiveSensingService
 */

'use strict';

const models = require('../models');
const { genderShort, buildPlayerAnchorLine } = require('../utils/genderPromptSupport');
const Logger = require('../utils/logger');
const ModelProvider = require('./modelProvider');
const normalizeCharacterData = require('../utils/normalizeCharacterData');
const { getEffectiveHexagram } = require('./dialoguePromptBuilder'); // TD-QMZ-1677FIX 问题A①：卦象兜底

// ★L-10 live 独白 taint 隔离（雷 2026-12-25 17:44 批准「live 独白也纳入」并要求先补架构图）
//   权威链路契约：docs/会典/声明审计与taint隔离链路架构.md §六
//   · 归属键 = 该段独白的「生成触发时刻」metadata.lastSenseTriggeredAt（不是异步落库 createdAt，防坑 3/坑 4）；
//   · 场景锚 = metadata.senseSceneId（本轮回应现场场景，不用写库时重读的可能已移动的位置）；
//   · 三通道闭环：封珠即刻 updateMany + 模块级短期窗口写时自查（兜在飞独白）+ 20s 幂等补扫（跨重启兜底）；
//   · 续写隔离：tainted 独白辰珠不再被选作 existingSense 续写，后续同辰干净独白另写干净珠（防坑 2）。
const LIVE_TAINT_WINDOW_TTL_MS = 15 * 60 * 1000;
const LIVE_TAINT_MAX_WINDOWS_PER_KEY = 20;
const LIVE_TAINT_SWEEP_DELAY_MS = 20 * 1000;
const _taintWindows = new Map();

function _pruneLiveTaintWindows(nowMs = Date.now()) {
  for (const [k, arr] of _taintWindows.entries()) {
    const alive = (Array.isArray(arr) ? arr : []).filter(w => w && Number.isFinite(w.expireAtMs) && w.expireAtMs > nowMs);
    if (alive.length) _taintWindows.set(k, alive.slice(-LIVE_TAINT_MAX_WINDOWS_PER_KEY));
    else _taintWindows.delete(k);
  }
}

class SubjectiveSensingService {

  /**
   * 为角色生成主观感应珠子
   * @param {Object} params
   * @param {String} params.gameId / saveId / characterId
   * @param {Object} params.character - 角色文档
   * @param {Object} params.sceneContext - 当前场景上下文 { locationName, atmosphere, currentScene, weather?, celestial? }
   *   98-雨谜 刀A（2026-08-30）契约扩形：weather=当前天气（中文值）；celestial=天象 composite
   *   （hexagram/element/atmosphere，与剧本师 sceneContext 同形）——dialogueService 调 sense() 处
   *   自 SharedContextBuilder sceneLayer 现成字段透传；两值皆可缺省（旧调用点零破，值空不硬造）
   * @param {String} params.playerMessage - 玩家最后一条消息
   * @param {String} params.aiResponse - AI 的回应文本
   * @param {String} [params.userId]
   * @param {Object} [params.aiSettings] - 用户 AI 设置（已解密）
   * @param {Number} [params.contextRounds] - 独白气血息数上限（Q6 复用用户 contextRounds；≤0/空=全量）
   * @returns {Object|null} 主观珠子（失败返回 null）
   */
  static async sense({ gameId, saveId, characterId, character, sceneContext, playerMessage, aiResponse, userId = null, aiSettings = null, contextRounds = null, currentTrip = null, sourceTimeRefByEntryId = {}, userCharacter = null, senseTriggeredAt = null }) {
    const { ChronicleV2 } = models;
    // L-10：本段独白的生成触发时刻（由 dialogueService 在回应完成、创建独白链时同步捕获；缺省退回当前时刻）
    const senseTrigMs = Number.isFinite(Number(senseTriggeredAt)) && Number(senseTriggeredAt) > 0
      ? Number(senseTriggeredAt) : Date.now();

    // 2026-08-09 P0：主观感知按辰去重（兜底最小改动）。
    // 依据：元册19 §7.3「每次对话后」轻量独白 + 辰为最小时间单位——一辰一角色至多一颗主观珠。
    // 原实现每息每角色无条件触发（无频率控制），同辰内最多 9 息 9 珠 9 次 AI 调用。
    // 张力门控（元册25 §9）/ 封珠聚合（TD-CB-P2 25-Q5）为后续收敛，此处先止住膨胀。
    // F3（2026-09-02 雷定音）：保留辰级去重，但改为"同辰续命"——不 return null 丢弃，
    // 而是找到同辰主观珠，把新独白 append 进该珠（逐息累加·对齐实时感知拼息·方便查询纠错）。
    // 新增 exaltExisting 携带该辰已有主观珠（若存在），供 _writeSubjectiveBead 走 append 分支。
    // ★L-10 续写隔离：只续写非 tainted 独白珠（tainted 珠封存不续写，防封珠后同辰新干净独白被旧 taint 标吞掉）。
    let existingSense = null;
    try {
      const { UserSave } = models;
      const save = await UserSave.findById(saveId).lean();
      const worldState = save?.data?.worldState;
      if (worldState?.gameTime?.hour != null) {
        const DialogueService = require('./dialogueService');
        const spacetime = DialogueService._extractSpacetimeFromWorldState(worldState);
        existingSense = await ChronicleV2.findOne({
          gameId, saveId,
          ownerType: 'character', ownerId: characterId,
          eventType: 'subjective_sensing',
          'metadata.claimsAudit.tainted': { $ne: true },
          'spacetime.year': spacetime.year,
          'spacetime.month': spacetime.month,
          'spacetime.day': spacetime.day,
          'spacetime.hour': spacetime.hour
        }).lean();
        if (existingSense) {
          Logger.debug(`[SubjectiveSensing] ${character?.name || characterId} 该辰已有主观珠，续命 append（F3·不丢弃）`);
        }
      }
    } catch (dedupErr) {
      // 按辰去重检查失败不阻断独白（放行，保持既有行为）
      Logger.warn('[SubjectiveSensing] 按辰去重检查失败（放行）:', dedupErr.message);
    }

    // 1. 查询角色最近的珠子（优先凝练层，含演化字段）
    // TD-QMZ-PRE2 竞态修复（雷定音 2026-08-10，方案甲）：独白生成与 dialogueService.saveMemory
    // 并行执行，latestBead 查询可能先于对话珠落库 → 命中空窗 → 无共振无卦象（问题 A 根因之一）。
    // 采用「空结果 → 300ms×2 短等待重试 → 仍空走卦象兜底」三级：等待仅作用于独白异步路径，
    // 毫秒级延迟不阻塞对话主流程（SubjectiveSensing 本就在 fire-and-forget 分支调用）。
    const _retryLatestBead = async (attempts = 0) => {
      const bead = await ChronicleV2.findOne({
        gameId, saveId,
        ownerType: 'character', ownerId: characterId,
        'yaoProfile.hexagram': { $exists: true },
        qianlong: { $ne: true }   // TD-QIANLONG-A T5 实测：潜龙珠（过去态）不进最近珠消费链·空壳 yaoProfile 劫持实证
      }).sort({ layer: -1, createdAt: -1 }).lean();
      if (bead || attempts >= 2) return bead;
      await new Promise(resolve => setTimeout(resolve, 300)); // 短等待 300ms，最多重试 2 次
      return _retryLatestBead(attempts + 1);
    };
    const latestBead = await _retryLatestBead();

    // 2. 运行四层共振（P0 修复后同卦可稳定通过 minScore 0.3）
    let resonance = null;
    if (latestBead) {
      const ChronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
      resonance = await ChronicleQueryEngineV2.xiangResonance({
        gameId, saveId, queryBead: latestBead,
        options: { maxResults: 5, minScore: 0.3, timeDecay: true, excludeBeadId: String(latestBead._id) }
      });
    }

    // 2.5 TD-P6C：强烈感应时下钻冷层，召回那个时辰的原始帧（非摘要，是她的五感）
    const drillTrigger = this._shouldDrillDown(resonance);
    let drillMemories = [];
    if (drillTrigger && latestBead?.condensedFrom?.length) {
      try {
        const ChronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
        drillMemories = await ChronicleQueryEngineV2.queryDrillDownBatch({
          gameId, saveId, condensedBead: latestBead
        });
        if (drillMemories.length) {
          Logger.info(`[SubjectiveSensing] 下钻召回 ${drillMemories.length} 帧，触发: ${drillTrigger.reason}`);
        }
      } catch (e) {
        Logger.warn('[SubjectiveSensing] 冷层下钻失败（降级为无冷层记忆）:', e.message);
        drillMemories = [];
      }
    }

    // 3. 生成角色内心独白（轻量级 AI 调用 ~200 tokens）
    const reasoning = await this._generateReasoning({
      character, sceneContext, playerMessage, aiResponse, resonance, latestBead, aiSettings,
      drillMemories, drillTrigger, gameId, saveId, contextRounds, userId, currentTrip, sourceTimeRefByEntryId, userCharacter
    });
    if (!reasoning) {
      Logger.warn('[SubjectiveSensing] 独白生成为空，跳过写珠:', character?.name || characterId);
      // 2026-07-30 WATCH-014：空独白也落盘（AI 返回空内容不抛错，是另一种失败形态）
      require('../utils/aiCallErrorLog').logAiCallError({
        source: 'SubjectiveSensing.sense',
        character: character?.name || characterId,
        saveId, gameId,
        error: 'AI 返回空独白（condense 成功但内容为空）'
      });
      return null;
    }

    // 4. 写入主观珠子（F3：existingSense 存在 → 走 append 续命分支·同辰逐息累加）
    return this._writeSubjectiveBead({
      gameId, saveId, characterId, character, latestBead, resonance, reasoning, sceneContext, userId,
      drillMemories, drillTrigger, existingSense, senseTriggeredAt: senseTrigMs
    });
  }

  /**
   * 检测是否需要下钻冷层（TD-P6C；DEBT-18 定音迁移后修订）
   *
   * 触发条件（23号原则三 + 千目凝珠增强）：
   *   1. 爻位深度触动：resonance 主导层为 yaoPosition 且帧数 ≥ 3
   *   2. 高共鸣：maxScore ≥ 0.6
   *
   * DEBT-18（2026-07-28 雷定音）：原条件「同卦+错卦共存 → cross_resonance」已移除——
   *   独白是单角色感知，历史珠子 100% 同本命卦，错卦层无候选，该条件在此语境不可达。
   *   错卦共振的冷层下钻由剧本师（ScriptwriterAgent）在跨角色语境承担。
   *
   * @param {Object|null} resonance - xiangResonance 结果
   * @returns {Object|false} { reason, score? } 或 false
   */
  static _shouldDrillDown(resonance) {
    if (!resonance?.resonanceScores?.length) return false;

    const meta = resonance.queryMeta || {};

    // 条件1：爻位深度触动
    if (meta.dominantLayer === 'yaoPosition' && resonance.resonanceScores.length >= 3) {
      return { reason: 'yaoPosition_deep' };
    }

    // 条件3：高共鸣
    const maxScore = Math.max(...resonance.resonanceScores.map(s => s.totalScore));
    if (maxScore >= 0.6) {
      return { reason: 'high_resonance', score: maxScore };
    }

    return false;
  }

  /**
   * 调用 AI 生成角色内心独白
   * Prompt 定位：角色以第一人称写一段内心活动——
   *   "我刚才在想什么，我感受到了什么，我的卦象发生了什么"
   * 与对话 Prompt 区分：不要台词、不要动作描写、不要导演编排，只有内心。
   * TD-P6C：强烈感应时追加【冷层记忆】段落——那个时辰的原始五感，非摘要。
   */
  /**
   * 独白读气血（TD-P39P0 起；TD-YAOENGINE-CONTEXT-AGG 2026-08-27 雷定音改造）：
   * 收集同场景全部对话珠（open+closed）的息序列原文——
   *   雷定音①「独白必须读 closed 珠」（否则因果链断）；
   *   雷定音③/Q6 钳制复用 contextRounds 用户配置（独白=内心自言自语，不再固定12息）。
   * 场景隔离：严格 sceneId（修复存量缺陷——旧查询无 ownerId，跨场景拿第一颗 open 珠）。
   *
   * 降级规则（任一不满足即返回空形状 { segments: [], territoryLine: '' }——TD-HUANGJI-GEO：空形状
   *   分支不携 geoLine 键，消费位 ?.geoLine || '' 兜底；调用方走原 latestBead 素材）：
   * - 无 sceneId / 同场景无对话珠 / 竞态空窗（sense 可能先于 appendRound 落库——
   *   聚合器 lean 快照容忍半写）
   * - 她不在场：跨珠 participants 与 segments 发言者都不含该角色（防把别人对话的气血读进她的独白）
   *
   * @param {String} [params.sceneId] - 场景 ID（空=降级空形状）
   * @param {Number} [params.contextRounds] - 息数上限（Q6；≤0/非正整数=全量）
   * @returns {Promise<{segments: Array, territoryLine: String, geoLine: String}>} 息序列原文 + 疆域归属行 + 地理包含链行
   *   （TD-TERRITORY-WC2 M-5 透传：territoryLine 随 builder agg 透出给【对话气血】段头；无归属=''
   *    TD-HUANGJI-GEO M-5 形状扩展：geoLine 同口径透出；派生失败=''零行）
   */
  static async _collectDialogueSegments({ gameId, saveId, characterId = null, sceneId = '', contextRounds = null, nowSpacetime = null }) {
    if (!gameId || !saveId || !sceneId) return { segments: [], territoryLine: '' };
    try {
      const { aggregateSceneDialogueSegments } = require('./sceneDialogueContextBuilder');
      const agg = await aggregateSceneDialogueSegments({
        gameId, saveId, sceneId,
        characterId,
        recentFull: (Number.isInteger(contextRounds) && contextRounds > 0) ? contextRounds : 0,
        nowSpacetime   // ★GW-029 now 锚透传（null=不判·向后兼容）
      });
      const beads = agg?.beads || [];
      if (!beads.length) return { segments: [], territoryLine: '' };
      if (characterId) {
        const cid = String(characterId);
        const present = beads.some(b => (b.participants || []).includes(cid));
        const spoke = beads.some(b => (b.segments || []).some(s => String(s.speakerId) === cid));
        if (!present && !spoke) return { segments: [], territoryLine: '' };
      }
      const segments = beads.flatMap(b => b.segments || []).filter(s => (s?.text || '').trim());
      if (!segments.length) return { segments: [], territoryLine: '' };
      try {
        const { probe } = require('../utils/probeLogger');
        // ★SURGE-20260920-B2 单位对齐：segment 数一律记「段数」，「息」只指 roundCount（round）——
        //   旧标签「钳制后=${segments.length}」把段当息（页脚 24/5 自相矛盾同源）。
        //   ★B1：聚合器已改「当前对话流」口径——数日前同场景息原文不再进气血（时空重叠修复）。
        probe('独白-气血跨珠', `场景=${sceneId} 珠数=${agg.beadCount} 聚合息=${agg.totalRounds} 段数=${segments.length} 角色=${characterId || '-'} 疆域=${agg?.territoryLine ? '有' : '无'}`);
      } catch (_) { /* 埋点静默 */ }
      try {
        const { trace } = require('../utils/contextTrace');
        trace(`独白气血 段数=${segments.length} 息数=${agg?.totalRounds ?? '?'} (当前流${agg?.beadCount ?? '?'}珠聚合${contextRounds > 0 ? ' 钳' + contextRounds + '息' : ' 全量'})`);
      } catch (_) { /* 追踪静默 */ }
      // TD-HUANGJI-GEO M1 咽喉（M-5 返回形状扩展）：geoLine 必随主路径透出——漏此键则独白消费位
      //   ?.geoLine 恒 undefined·地理行永不达独白链。空形状分支（上方各 early return）不携 geoLine 键，
      //   消费位 `|| ''` 兜底（形状自洽·施工者裁量存照）。
      return { segments, territoryLine: agg?.territoryLine || '', geoLine: agg?.geoLine || '' };
    } catch (e) {
      Logger.warn('[SubjectiveSensing] 对话气血收集失败（降级原素材）:', e.message);
      return { segments: [], territoryLine: '' };
    }
  }

  static _applySourceTimeRefs(beads, sourceTimeRefByEntryId = {}) {
    return (Array.isArray(beads) ? beads : []).map(bead => {
      const entryId = String(bead?.entryId || '');
      const beadId = String(bead?.beadId || '');
      const ref = (entryId && sourceTimeRefByEntryId[entryId]) || (beadId && sourceTimeRefByEntryId[beadId]) || null;
      return ref ? { ...bead, sourceTimeRef: ref } : bead;
    });
  }

  static async _generateReasoning({ character, sceneContext, playerMessage, aiResponse, resonance, latestBead, aiSettings, drillMemories = [], drillTrigger = null, gameId = null, saveId = null, contextRounds = null, userId = null, currentTrip = null, sourceTimeRefByEntryId = {}, userCharacter = null }) {
    const name = character?.name || character?.characterName || '角色';
    const _selfGender = genderShort(character?.gender);
    // 2026-12-25 P0：本函数原本就有多次相同 UserSave.findById 查询，合并为函数内惰性单次缓存，零新增查询
    let _saveDocCache = null;
    let _saveDocLoaded = false;
    const _getSaveDoc = async () => {
      if (_saveDocLoaded) return _saveDocCache;
      _saveDocLoaded = true;
      try { _saveDocCache = await models.UserSave.findById(saveId).lean(); } catch (_) { _saveDocCache = null; }
      return _saveDocCache;
    };
    // TD-QMZ-1677FIX 问题A①：卦象兜底——latestBead 与 saveMemory 并行竞态导致为空时，
    // 回退角色文档本命卦（对齐 `DialoguePromptBuilder.getEffectiveHexagram(character)` 回退·CharacterAgent.js 原 :145·今 :157 的做法），避免【共振】无 + system 无卦象双重裸奔
    const hexagram = latestBead?.yaoProfile?.hexagram || getEffectiveHexagram(character) || '';

    // TD-QMZ-1677FIX 问题A①：人设卡注入——主观感知链是唯一无人设约束的 AI 链路
    // 事故实证（2026-08-10 mem_1786335694314_9084）：仅「你是银蕊的内心」+ 空场景 + 无共振，
    // AI 零约束幻觉出整套源石/法杖世界观写入银蕊主观珠 → 凝练/导演/玩家三级扩散。
    // 注入身份锚点（所属/所在地/本命卦/说话风格），给 AI 一致性参照系。
    const norm = normalizeCharacterData(character) || {};
    const core = norm.core || {};
    const faction = core.worldConnection?.faction || '';
    const location = core.worldConnection?.location || '';
    const style = core.examples?.style || norm.examples?.style || '';
    // YAO-PROMPT-P2（2026-08-23 雷定音）：独白注入 NPC 角色卡全量内容——
    // 「角色卡按易经卦象设计，本身就是要让它能够被爻变触动和变化」——不裁剪、不删改，全量注入。
    // 旧四元组（势力·居所·本命卦·说话风格）降级为兜底（偏移感根因：四角色独白口吻趋同）。
    // 复用 standard 段11/13/15 同源构建器（identityCardBuilder——M-2 定音精神：不另起链路）。
    // U-09 哨点锚定【人设】标题保留。
    let identityCard = '';
    // ★TD-20261110-DEEPGOVERN-40A（事件珠共振臂·接线段）：由**既有**存档读取块捕获 `houtian` 与实算当前卦名
    //   （**不新增 DB 查询**；两处 `st` 均来自本方法既有 findById）——供「她的来路」事件块共振重排入参。
    let houtianSnapshot = null;
    let curHexagramName = '';
    try {
      const { buildIdentityCard } = require('./identityCardBuilder');
      // E3-PROMPT Step4b（2026-08-25）：独白链合成视图数据源——读档合并 houtian（九·显影）+
      // yaoLastChange（最近变卦）；注入粒度 medium（P1-④：独白吃得到变爻演进——束胸→略松→解开）
      let cardCharacter = character;
      if (saveId && models?.UserSave?.findById && character) {
        const cid = String(character?._id?.toString?.() || character?.id || '');
        const saveDoc = await models.UserSave.findById(saveId).lean();
        const st = saveDoc?.data?.characterStates?.[cid];
        // ★TD-20261110-DEEPGOVERN-40A：就地捕获（同一次既有查询·零新增查询）
        houtianSnapshot = st?.houtian || null;
        if (st?.houtian || (Array.isArray(st?.yaoHistory) && st.yaoHistory.length)) {
          cardCharacter = {
            ...character,
            houtian: st.houtian || undefined,
            yaoLastChange: Array.isArray(st.yaoHistory) && st.yaoHistory.length ? st.yaoHistory[st.yaoHistory.length - 1] : undefined
          };
        }
      }
      // ★2026-11-12 雷定音：恢复 full（会典70 2026-08-23 P-2 原设计=独白全量角色卡；2026-08-25 E3 改
      //   medium 防稀释/省 token；现按完整优先回 full，medium 理由保留备查）。
      identityCard = buildIdentityCard(cardCharacter, 'full');
      try {
        require('../utils/probeLogger').probe('身份卡-长度', `面=独白 角色=${cardCharacter?.name || ''} 粒度=full 卡长=${identityCard.length}`);
      } catch (_) { /* 埋点不阻塞 */ }
    } catch (cardErr) {
      Logger.warn('[Subjective] 身份卡构建失败（降级旧四元组）:', cardErr.message);
    }
    const personaParts = [];
    if (faction || location) personaParts.push(`${faction}${location ? '·' + location : ''}`);
    if (hexagram) personaParts.push(`本命卦 ${hexagram}`);
    if (style) personaParts.push(`说话风格：${style}`);
    const personaLine = identityCard
      ? `\n【人设】\n${identityCard}\n记住你的出身与性格，内心活动必须符合此人设。`
      : (personaParts.length ? `\n【人设】${name}，${personaParts.join('，')}。记住你的出身与性格，内心活动必须符合此人设。` : '');

    const resonanceLine = resonance?.queryMeta?.dominantLayer
      ? `主导共振：${resonance.queryMeta.dominantLayer}（${resonance.beads.length} 帧历史显影）`
      : '无显著共振';
    // YAO-DIR-01 批次B（2026-08-24）：独白爻位演化换存档级实算（口4）——
    // 旧读珠上快照 narrativeArc（新产珠恒空/旧口径假值）；新实算「本命→当前卦」（saveId 隔离不串档），
    // 与感知层同源（HoutianStateEngine.nameFromLines 全表反查），失败降级珠上快照。
    let evolutionLine = '';
    try {
      if (saveId && character?.congenital?.hexagram?.name && models?.UserSave?.findById) {
        // 观测面纪律：lean 直读（getCharacterState 带写副作用不碰）；mock 守卫降级
        const saveDoc = await models.UserSave.findById(saveId).lean();
        const st = saveDoc?.data?.characterStates?.[String(character?._id || character?.id || '')];
        const mb = st?.houtian?.manifestationBaseline;
        if (mb && Array.isArray(mb.lines) && mb.lines.length === 6) {
          const hexName = character.congenital.hexagram.name;
          let curName = hexName;
          try {
            const HoutianStateEngine = require('./houtianStateEngine');
            const derived = HoutianStateEngine.nameFromLines(mb.lines);
            if (derived) curName = derived;
          } catch (err) { /* 推导失败保持本命卦 */ }
          const arc = curName === hexName ? `${hexName}，振荡` : `${hexName}→${curName}`;
          // ★TD-20261110-DEEPGOVERN-40A：实算当前卦名（与 `yaoState.toHexagram` 同源 `HoutianStateEngine.nameFromLines`）
          curHexagramName = curName;
          evolutionLine = `\n【爻位演化】${arc}`;
        }
      }
    } catch (evErr) {
      // 降级：珠上快照（旧行为）
      evolutionLine = latestBead?.yaoProfile?.narrativeArc ? `\n【爻位演化】${latestBead.yaoProfile.narrativeArc}` : '';
    }

    // YAO-DIR-01 哨点先行（2026-08-23 雷定音）：独白层爻变证据事实源换存档级——
    // 珠上 narrativeArc 快照新产珠不产（净档角色恒空），U-05 cond 旧判据恒 false 无声。
    // 此处只换审计事实源（快照 || 存档级 houtian/yaoHistory），渲染行不动——
    // U-05 报「条件满足但段落缺失」=独白缺爻位演化素材的有声缺席，断流点 B 独白镜像接通后自然安静。
    let hasHoutianEvidence = false;
    try {
      // lean 直读不走 saveStateService.getCharacterState——读口带 _lazyRebuildHoutian 写副作用，观测面不碰；
      // models 顶部已导入（`require('../models')`·原 :24）；未挂 UserSave（mock 测试环境）时守卫降级
      if (saveId && character && models?.UserSave?.findById) {
        const saveDoc = await models.UserSave.findById(saveId).lean();
        const st = saveDoc?.data?.characterStates?.[character?._id?.toString?.() || character?.id];
        hasHoutianEvidence = !!(st && ((st.houtian?.manifestationBaseline?.version || 1) >= 2
          || (st.houtian?.driftHistory?.length || 0) > 0 || (st.yaoHistory || []).length > 0));
      }
    } catch (e) { /* 观测面静默 */ }

    // YAO-PROMPT-M1（2026-08-23 雷定音）：独白注入记忆长廊——
    // 雷的概念边界：独白=角色的内心活动，它该站在她的记忆之上。
    // 复用 recallByTimeWindow（M-2 定音：「按照召回珠子的思路和逻辑链路同步，不重新搞一套独立的逻辑链路」）——
    // 与感知层共享同一条召回链（窗口 V0 口径一致），独白吃到与感知相同的记忆长廊。
    // 失败静默降级（独白主链不阻塞）；渲染格式对齐剧本师「她的记忆」段（卦标+相对时标）。
    let memoryGalleryLine = '';
    try {
      if (saveId && character) {
        const { recallByTimeWindow } = require('./recallByTimeWindow');
        const charId = character?._id?.toString?.() || character?.id || '';
        let now = null;
        try {
          const saveDoc = await _getSaveDoc();
          now = saveDoc?.data?.worldState?.gameTime || null;
        } catch (_) { /* now 降级 null=宁召不漏 */ }
        const recalled = await recallByTimeWindow({
          gameId, saveId, characterId: charId,
          characterName: character?.name || character?.characterName || '',
          sceneId: sceneContext?.currentScene || '',
          now,
          // BATCH-E E-5 源头：`.map(... || '')` 会为"无 _id/beadId"的珠子产出空串，
          // 下游 `_id:{$in:['']}` 抛 Cast 并把整批穿透珠连坐丢掉 ⇒ 此处先滤掉空值。
          options: { silent: true, caller: 'monologue', resonanceBeadIds: (resonance?.beads || []).map(b => String(b._id || b.beadId || '')).filter(Boolean) }
        });
        const gallery = this._applySourceTimeRefs(recalled?.selfBeads || [], sourceTimeRefByEntryId)
          .filter(b => b.recalledByResonance || b.isMemory || (b.layer ?? 1) >= 2);
        if (gallery.length) {
          // ★★S2①（TD-20260916-QIANLONG-TIMEFIX）：行格式与口径**收回一处** ————
          //   `memoryGalleryFormatter` 三面共用（独白面/导演面/标准面）：框架珠走 `ageTag` + `distanceYears`，
          //   普通珠走卦名 + 相对日，**占位 `[]` 不再出现**，条目仍以 `  - [` 起头
          //   ⇒ 下方帧数审计 `match(/^  - \[/gm)`（`PromptAuditService.logFullPrompt` 审计·原 :510 附近·今 :514）口径不变。
          // ★N66（主会话 2026-09-16）：**渲染层同文去重**（唯一实现 `memoryGalleryFormatter.formatMemoryGalleryLines`）。
          //   本面当前**没有** `experience` 白名单 ⇒ 结构性不产生"同文两行"；与导演/标准两面**同源同治**
          //   （无重复时输出逐字不变），防同族病在任一面复发；去重必须留痕（probe），不许静默。
          const { formatMemoryGalleryLines } = require('./memoryGalleryFormatter');
          const { lines: galleryLines, dropped: galleryDropped } = formatMemoryGalleryLines(gallery);
          if (galleryDropped > 0) {
            try {
              const { probe } = require('../utils/probeLogger');
              probe('N66-记忆-同文去重', `面=独白 角色=${characterId} 渲染=${galleryLines.length} 去重=${galleryDropped}`);
            } catch (_) { /* 埋点静默·不阻塞主链 */ }
          }
          const items = galleryLines.join('\n');
          memoryGalleryLine = `\n【${name}的记忆】（时间由近及远）\n${items}`;
        }
      }
    } catch (galleryErr) {
      Logger.warn('[Subjective] 记忆长廊召回失败（降级无长廊）:', galleryErr.message);
    }

    // ★TD-20261115-VOICE-WM（令 §三之补①·独白面插）：当日工作记忆段【近日传音】——
    //   长廊门槛（本文件 :387 的 layer≥2‖isMemory‖共振）一字不动，传音珠恒 layer:1 全被挡 ⇒
    //   另开一段（工作记忆·不进长廊）。三面共用唯一 builder `voiceWorkingMemory`（本面不自己写查询）。
    //   R-10：gameTime 就地自取（`:373-377` 的 now 是长廊块内局部量·不跨块借用——照 :425-427 先例）。
    //   R-1：gameTime 取不到 ⇒ builder 返 null ⇒ 不落段不落针（无态不记·降级不阻塞独白主链）。
    // ★S1（2026-12-31 雷定音「输入指称用名法」· 会典135 §〇-6）：独白输入材料用名字指定谁是谁，
    //   不用反向「你/她」。仅独白面构造 labels 传给传音段 builder，其他面缺省行为不变。
    let voiceLabels = null;
    try {
      const ucDirectName = userCharacter && (userCharacter.name || userCharacter.characterName);
      const saveUcForLabel = (await _getSaveDoc())?.data?.userCharacter || null;
      const pNameForLabel = String(ucDirectName || (saveUcForLabel && (saveUcForLabel.name || saveUcForLabel.characterName)) || '').trim();
      const cNameForLabel = String(name || '').trim();
      if (pNameForLabel && cNameForLabel) voiceLabels = { charName: cNameForLabel, playerName: pNameForLabel };
    } catch (_) { voiceLabels = null; }

    let voiceWmLine = '';
    let voiceWmCount = 0;
    try {
      if (saveId && character) {
        const wmCharId = character?._id?.toString?.() || character?.id || '';
        let wmNow = null;
        try {
          const wmSaveDoc = await _getSaveDoc();
          wmNow = wmSaveDoc?.data?.worldState?.gameTime || null;
        } catch (_) { /* gameTime 取不到 ⇒ builder 降级 null（R-1：不落段不落针） */ }
        const voiceWm = await require('./voiceWorkingMemory').buildVoiceWorkingMemory({
          saveId, characterId: wmCharId, gameTime: wmNow, face: '独白', labels: voiceLabels
        });
        if (voiceWm) {
          voiceWmCount = voiceWm.count;
          voiceWmLine = `\n${voiceWm.section}\n${voiceWm.lines.join('\n')}`;
          // ★R-9 渲染针（三面组装点各打）：针+实词双验（针响证走到了，grep prompt 全文证长对了）
          try {
            const { probe } = require('../utils/probeLogger');
            probe('传音-工作记忆-渲染', `面=独白 段=近日传音 行数=${voiceWm.count}`);
          } catch (_) { /* 埋点静默 */ }
          // ★prompt-source-trace（总纲 §4.2·C 层）：section=voice_wm · source=voiceWorkingMemory
          try {
            require('../utils/promptSourceTrace').logPromptSource({
              saveId, gameId, characterId: wmCharId,
              surface: 'subjective', section: 'voice_wm', source: 'voiceWorkingMemory', count: voiceWm.count
            });
          } catch (_) { /* 追踪静默 */ }
        }
      }
    } catch (voiceWmErr) {
      Logger.warn('[Subjective] 近日传音工作记忆构建失败（降级无段）:', voiceWmErr.message);
    }

    // ★TD-20261228-VOICE-TIMESEQ-2（批2）：跨日传音日结【往日传音】——与 WM 同位紧接其后、互补不重叠；
    //   当面跨日见面（昨日传音今日赴约）时 WM 为空，本段独立承载近 8 日双方日结。builder 返 null ⇒ 不落段。
    let voicePastLine = '';
    let voicePastCount = 0;
    try {
      if (saveId && character) {
        const vpCharId = character?._id?.toString?.() || character?.id || '';
        let vpNow = null;
        try {
          const vpSaveDoc = await _getSaveDoc();
          vpNow = vpSaveDoc?.data?.worldState?.gameTime || null;
        } catch (_) { /* gameTime 取不到 ⇒ builder 降级 null */ }
        const voicePast = await require('./voiceDayDigest').buildVoiceDayDigest({
          saveId, characterId: vpCharId, gameTime: vpNow, gameId: gameId || '', face: '独白', labels: voiceLabels
        });
        if (voicePast && voicePast.count > 0) {
          voicePastCount = voicePast.count;
          voicePastLine = `\n${voicePast.section}\n${voicePast.lines.join('\n')}`;
          try {
            const { probe } = require('../utils/probeLogger');
            probe('传音-往日结-渲染', `面=独白 段=往日传音 行数=${voicePast.count}`);
          } catch (_) { /* 埋点静默 */ }
          try {
            require('../utils/promptSourceTrace').logPromptSource({
              saveId, gameId, characterId: vpCharId,
              surface: 'subjective', section: 'voice_day_digest', source: 'voiceDayDigest', count: voicePast.count
            });
          } catch (_) { /* 追踪静默 */ }
        }
      }
    } catch (voicePastErr) {
      Logger.warn('[Subjective] 往日传音日结构建失败（降级无段）:', voicePastErr.message);
    }

    // 她的来路（TD-QIANLONG-A V6·独白链独立钩子·M2）：潜龙珠=入场前历史，与记忆长廊
    // （近期窗口）语义分行；失败静默降级照记忆长廊 catch 降级先形（原 :374-375·今 :394-395）。条目 `  · ` 前缀与记忆长廊
    // `  - [` 可区分——`PromptAuditService.logFullPrompt` 帧数审计（原 :455·今 :514）match /^  - \[/gm 不串计（135 清单 §6.4 防串计条款）。
    // gameTime 就地自取（now 是长廊块内局部量·不跨块借用）。
    let qianlongRoadLine = '';
    try {
      if (saveId && character) {
        // ★TD-PLAYERGUARD2 P2-4（2026-09-12 小地道）：**取珠改走唯一适配口**
        //   `qianlongRoadService.fetchRoad`（ownerType 缺省 'character'·H-1）——
        //   四渲染面（standard/导演/感知/独白）共用同一取珠口（判例㉑·本文件不再直接调 `QianlongService.recall`）。
        const QianlongRoadService = require('./qianlongRoadService');
        const qCharId = character?._id?.toString?.() || character?.id || '';
        let qNow = null;
        try {
          const qSaveDoc = await _getSaveDoc();
          qNow = qSaveDoc?.data?.worldState?.gameTime || null;
        } catch (_) { /* now 降级 null=宁召不漏 */ }
        // ★TD-20261110-DEEPGOVERN-40A（事件珠共振臂·接线段）：此刻卦 = 实算当前卦（→ 兜底 :258 `hexagram`）
        //   + 触及爻集（`houtian.manifestations` 键 0..5）⇒ 事件块稳定重排入参（**零额外查询·零 token**）。
        //   有效（hexagram 非空 或 触及爻非空）才传；无效 ⇒ 不传（旧行为·天然回滚）。
        const _activeYao = Object.keys(houtianSnapshot?.manifestations || {})
          .filter(k => /^[0-5]$/.test(k)).map(Number);
        const _yaoHexagram = curHexagramName || hexagram || '';
        const yaoQuery = (_yaoHexagram || _activeYao.length)
          ? { hexagram: _yaoHexagram, activeYao: _activeYao, source: 'houtian.manifestations' }
          : null;
        const recalledRoad = await QianlongRoadService.fetchRoad({
          gameId, saveId, ownerId: qCharId,
          gameTime: qNow,
          // P2（2026-09-03 问句感知挑珠）：玩家输入作 queryText·潜龙珠向量语义检索·最相关珠提前
          queryText: playerMessage,
          userId,
          // ★有效才传（无效 ⇒ 缺省 null = 旧行为）
          ...(yaoQuery ? { yaoQuery } : {})
        });
        const road = this._applySourceTimeRefs(recalledRoad, sourceTimeRefByEntryId);
        if (road.length) {
          // F2（2026-09-02 雷定音）：标题+血肉各有用途·事件珠必带血肉——独白面来路同样渲染
          // 标题(ageTag·summary)+血肉(顶层flesh·string真肉)换行缩进；框架珠flesh空→仅标题。
          // TD-QIANLONG-YAOFACE-A（2026-09-06 雷定音·九为色·触及之爻+显影）：对齐普通经历珠
          // dialoguePromptBuilder:1289 "X爻·卦—summary"——只事件珠有 yaoAnchor.position / yaoChange.postManifest
          // 才出"（触及·X爻·显影：…）"行；框架珠爻色层空→零行。独白面·四渲染面之一。
          const qianlongRoadSvc = require('./qianlongRoadService');
          const qItems = road.map(b =>
            `  · ${qianlongRoadSvc.roadItemPrefix(b)}${qianlongRoadSvc.formatRoadLayerTag(b)}·${(b.summary || '').substring(0, 50000)}${qianlongRoadSvc.toldSourceNote(b)}${qianlongRoadSvc.roadRelationNote(b)}${(b.flesh && String(b.flesh).trim())
              ? `\n      ${String(b.flesh).replace(/\n/g, '\n      ').substring(0, 50000)}`
              : ''}${(b.yaoAnchor && typeof b.yaoAnchor.position === 'number')
                ? `\n      （触及·${b.yaoAnchor.name || ('第' + (b.yaoAnchor.position + 1) + '爻')}·显影：${String((b.yaoChange && b.yaoChange.postManifest) || '').replace(/\n/g, '\n      ') || '——'}）`
                : ''}`).join('\n');
          // ★S3：段头走**唯一来源** `qianlongRoadService.ROAD_SECTION_TITLE`（三处渲染面同字·判例㉑）
          qianlongRoadLine = `\n${qianlongRoadSvc.buildRoadSectionTitle(name)}\n${qItems}`;
        }
      }
    } catch (qianlongErr) {
      Logger.warn('[Subjective] 潜龙来路召回失败（降级无来路）:', qianlongErr.message);
    }

    // TD-P6C：冷层记忆段落（仅强烈感应触发时注入；2026-07-29 取消截断，统一上限 50000）
    let coldMemoryLine = '';
    if (drillMemories.length && drillTrigger) {
      const fragments = drillMemories
        .map(m => (m.rawText || '').substring(0, 50000))
        .filter(t => t.trim())
        .join('\n');
      if (fragments) {
        coldMemoryLine = `\n【冷层记忆】—— 那个时辰的原始感受\n以下是你当时亲身经历的原始片段。它们不是摘要，是你那一刻真实的五感。\n${fragments}\n（因为这次感应特别强烈（${drillTrigger.reason}），这些记忆片段被唤醒了）`;
      }
    }

    // 独白读气血（TD-P39P0，2026-08-12 雷定音）：独白生成补当前对话辰珠气血原文。
    // 此前只读 latestBead+共振——1-9 息气血不进独白（导演/standard 记忆断层实证的裂缝之一）。
    // 无开放对话珠 / 她不在场 / 竞态空窗 → 优雅降级走原素材（不报错）。
    const characterId = character?._id?.toString?.() || character?.id || null;
    // TD-YAOENGINE-CONTEXT-AGG：sceneId=sceneContext.currentScene（dialogueService:1481 契约）
    // WC2 M-5：返回形状 { segments, territoryLine }——疆域归属行随 builder agg 透传至此
    // ★GW-029 now 锚（goal-ef197432 R12）：取当前游戏时刻传聚合器——隔日旧流不进「独白读气血」
    let nowSt = null;
    try {
      const { UserSave: US } = models;
      const DialogueService = require('./dialogueService');
      const svDoc = await US.findById(saveId).lean();
      nowSt = DialogueService._extractSpacetimeFromWorldState(svDoc?.data?.worldState || {}) || null;
    } catch (_) { /* now 取不到=不判（向后兼容） */ }
    // ★2026-11-19（INV-20261119-RELPEER 乙-1/乙-2 · 雷裁「先乙后甲」）：NPC 认知面两段——
    //   【此刻在场】（同场者·presenceScene 人锚）+【她认识的人】（她自己 relationshipTags）。
    //   ★补两个洞：静默同场（无对话无事件时不知谁在身边）+ 身份不入段（名字在叙事里·身份是空）。
    //   ★只读不写·空则不出·失败降级为空段（单模块 `npcPeerSegmentService`·可回滚=摘掉本三行）。
    let peerSegment = '';
    try {
      peerSegment = await require('./npcPeerSegmentService').buildNpcPeerSegment({
        character, saveId, gameId,
        selfCharacterId: character?.characterId || character?._id?.toString?.() || '',
        sceneId: sceneContext?.currentScene || '',
        selfName: name,
      });
    } catch (e) { Logger.warn('[Subjective] 同场/关系段降级（空段·不阻塞）:', e.message); }
    // ★TD-INTELSPREAD-F2（名册按需载入·雷 2026-11-23 定音）：【同宗名册】——
    //   身份闸（成员可读·外人无名册）+ 相关闸（本论输入提及的在册人才给）+ 骨架闸（名册只载骨架）。
    //   ★只读不写·空则不出·失败降级空段·单模块可回滚（摘掉本三行即恢复·与 peerSegment 成法同族）。
    let rosterSegment = '';
    try {
      rosterSegment = await require('./rosterFactsService').buildRosterSegment({
        character, saveId,
        playerMessage: typeof playerMessage === 'string' ? playerMessage : ''
      });
    } catch (e) { Logger.warn('[Subjective] 名册段降级（空段·不阻塞）:', e.message); }

    const dialogueCollected = await this._collectDialogueSegments({
      gameId, saveId, characterId,
      sceneId: sceneContext?.currentScene || '',
      contextRounds,
      nowSpacetime: nowSt
    });
    const dialogueSegments = dialogueCollected?.segments || [];
    const dialogueTerritoryLine = dialogueCollected?.territoryLine || '';
    const dialogueGeoLine = dialogueCollected?.geoLine || ''; // TD-HUANGJI-GEO：地理包含链行随 M-5 形状透传至此
    const dialogueFleshLine = dialogueSegments.length
      ? `\n${dialogueTerritoryLine ? dialogueTerritoryLine + '\n' : ''}${dialogueGeoLine ? dialogueGeoLine + '\n' : ''}【对话气血】—— 这场对话你亲身经历的原文\n${dialogueSegments.map(s => {
        // 2026-12-25 雷定音配套：玩家段显示标签用玩家真名（仅在有已传入 userCharacter.name 时；不改原文与存储）
        const isPlayerSeg = s && (s.speakerId === 'player' || s.speakerName === '玩家');
        const ucName = userCharacter && (userCharacter.name || userCharacter.characterName);
        const label = (isPlayerSeg && ucName) ? ucName : (s.speakerName || s.speakerId || '???');
        return `${label}: ${(s.text || '').trim()}`;
      }).join('\n')}`
      : '';

    // 98-雨谜 刀A（2026-08-30）：独白链天气锚——【场景】行后注入天象/天气行（主断口修复）。
    // 98 档针2/针4：数据在库、剧本师主链渲染健康，主观链零天气消费（P3 失配族·渲染缺口族新成员）——
    // AI 写「她此刻的内心」时不知当前天气 → 记忆里的雨（1月2日 RAIN 珠）被写成现在时独白，
    // 经凝练回注循环放大（302 档雨字 1→5→4→7→13）。数据由 dialogueService 调 sense() 处自
    // SharedContextBuilder sceneLayer 现成字段透传；范式照 ScriptwriterAgent 天象/天气行 `if (celestialStr)` / `if (sceneContext.weather)` 值空不硬造（原 :230-231·今 :259-260）——
    // weather/celestial 任一缺省则对应行不渲染（【场景】行本身零改动，只增行不改 atmosphere 语义）。
    const _cel = sceneContext?.celestial || {};
    const _celStr = _cel.hexagram
      ? `${_cel.hexagram}${_cel.element ? '（' + _cel.element + '）' : ''}`
      : '';
    const weatherLines = `${_celStr ? `\n天象：${_celStr}${_cel.atmosphere ? ' · ' + _cel.atmosphere : ''}` : ''}${sceneContext?.weather ? `\n天气：${sceneContext.weather}` : ''}`;
    const currentTripText = require('./memoryGalleryFormatter').formatCurrentTripFact(currentTrip);
    const currentTripLine = currentTripText ? `\n${currentTripText}` : '';

    // S48 消费针（TD-QIANLONG-A V7·独白面·条件针：有段才记）
    try {
      if (qianlongRoadLine) {
        const { probe } = require('../utils/probeLogger');
        probe('S48-来路段-独白', `角色=${name} 珠数=${(qianlongRoadLine.match(/^  · /gm) || []).length} 行长=${qianlongRoadLine.length} 源=档内`);   // TD-B2·B2-13 源字段
      }
    } catch (_) { /* 针失败静默 */ }

    const _playerInfo = userCharacter || (await _getSaveDoc())?.data?.userCharacter || null;
    const _playerAnchorLine = buildPlayerAnchorLine(_playerInfo);
    const prompt = {
      // TD-P1C（2026-07-31 雷定音）：独白语义升级——「事后反思」→「实时感知」
      // AI 调用保留（SubjectiveSensingService→DeepSeek），只改 Prompt 语义，时序不变
      // 2026-07-29: 取消独白字数限制，统一上限 50000 字
      // TD-QMZ-1677FIX 问题A①：system 注入【人设】段（人设卡，U-09 哨点锚定）。
      // personaLine 置于 system 末尾——保持「的内心。以第一人称…只有内心感受。」锚点连续（U-01 不破坏）
      // E3-PROMPT-FIX Q5（2026-08-26 雷定音）：不硬截断，prompt 内教 AI 控制字数——
      // 独白是完整内心（非感知碎片），区间 300-500 字起步（待实测调平衡，候选 500-800）。
      // U-01 哨点锚点「的内心。以第一人称写一段内心活动」不受本改动影响（括号在其后）。
      system: `你是${name}${_selfGender ? `（${_selfGender}）` : ''}的内心。以第一人称写一段内心活动（输出控制在 300-500 字内）：我此刻在想什么、感受到了什么${hexagram ? `、我的卦象（${hexagram}）有何动静` : ''}。不要对话，不要动作描写，只有内心感受。${personaLine}`,
      // TD-P1C：去除【我刚才的回应】aiResponse 依赖——不反思我说了什么，只描述我此刻的内心状态
      // TD-P39P0：【对话气血】注入（有开放对话珠且她在场时）——她此刻的内心建立在刚经历的气血之上
      user: `【场景】${sceneContext?.locationName || ''} ${sceneContext?.atmosphere || ''}${weatherLines}${peerSegment}${rosterSegment}${currentTripLine}\n【共振】${resonanceLine}${evolutionLine}${qianlongRoadLine}${memoryGalleryLine}${voiceWmLine}${voicePastLine}${coldMemoryLine}${dialogueFleshLine}\n${_playerAnchorLine ? _playerAnchorLine + '\n' : ''}【玩家说】${playerMessage}\n【我此刻的感受】—— 不反思我说了什么，只描述我此刻的内心状态。`
    };

    // === SPRINT-30-SENTINEL: 独白 Prompt 哨点审计 + 全文日志（零 AI，静默降级） ===
    // 第三条 AI Prompt 链路此前无任何提示词追踪（雷定音 2026-07-30 补入）。
    // 全文：backend/logs/subjective-prompts.log；结构报告：prompt-audit.log（path=subjective）
    try {
      const PromptAuditService = require('./promptAuditService');
      const fullText = prompt.system + '\n' + prompt.user;
      PromptAuditService.logFullPrompt('subjective-prompts.log', {
        saveId, gameId,
        character: name,
        drillTrigger: drillTrigger?.reason || '无',
        drillFrames: drillMemories.length,
        // TD-QMZ-1677FIX 问题A③：上下文快照——审计可回溯「生成时缺了什么」
        hexagram: hexagram || '(无)',
        latestBeadFound: !!latestBead,
        sceneLocation: sceneContext?.locationName || '(空)',
        sceneAtmosphere: sceneContext?.atmosphere || '(空)',
        hasPersona: personaParts.length > 0,
        // TD-P39P0：对话气血注入帧数（0=降级走原素材，审计可回溯空窗命中率）
        dialogueFlesh: dialogueSegments.length,
        // YAO-PROMPT-M1：记忆长廊帧数（0=召回空窗/失败降级，审计可回溯）
        memoryGallery: (memoryGalleryLine.match(/^  - \[/gm) || []).length
      }, fullText);
      const report = PromptAuditService.audit({
        prompt: fullText,
        path: 'subjective',
        mode: 'scene',
        context: {
          saveId, gameId,
          hasNarrativeArc: !!latestBead?.yaoProfile?.narrativeArc || hasHoutianEvidence,
          hasDrillMemories: drillMemories.length > 0 && !!drillTrigger,
          // SPRINT-39-CONDBEAD（2026-08-12）：U-10 对话气血条件事实——与注入门同构
          // （dialogueSegments.length，`dialogueFleshLine` 注入门·SubjectiveSensingService.js 原 :266·今 :469）：有气血数据就该渲染
          // 【对话气血】段；竞态空窗降级（无开放珠/她不在场）时条件不满足 → skipped 不误报
          hasDialogueFlesh: dialogueSegments.length > 0,
          // ★TD-20261115-VOICE-WM（R-5 哨点数据门）：WM-近日传音 哨点 cond 键——
          //   与注入门同构（voiceWmCount = WM 段命中数；0=空线/降级 → skipped 不误报）
          hasVoiceWorkingMemory: voiceWmCount > 0,
          // ★TD-20261228-VOICE-TIMESEQ-2：往日传音段条件数据门（与注入门同构：voicePastCount>0 ⇒ 段必在）
          hasVoiceDayDigest: voicePastCount > 0,
          // 98-雨谜 刀A（2026-08-30）：U-11 天气行数据门——与注入门同构（weatherLines 值空不硬造），
          // weather 或 celestial 任一存在即应渲染天气族行；同 S-04/N-04 cond 键 hasCelestial
          hasCelestial: !!(sceneContext?.weather || sceneContext?.celestial?.hexagram)
        }
      });
      PromptAuditService.persist(report);
      if (report.verdict !== 'pass') {
        Logger.warn(`[PromptAudit] ${report.verdict} | subjective | ${name} | ⚠ ${report.warnings.join('；')}`);
      }
    } catch (auditErr) {
      Logger.warn('[PromptAudit] 独白审计失败（非阻塞）:', auditErr.message);
    }

    // 显式使用用户 AI 设置（DEBT-09 教训：不走默认云端预设）
    const aiConfig = aiSettings ? {
      apiKey: aiSettings.apiKey,
      apiUrl: aiSettings.apiUrl,
      model: aiSettings.modelName || aiSettings.model
    } : {};

    // TD-QMZ-1677FIX 问题A③：独白检查点——response 全文/延迟/成败落盘（此前只记 prompt 无 response，
    // 无法回溯「AI 到底输出了什么」；事故珠 chnv2_sub_1786335781237 即因此无法定位输出时刻）
    const startedAt = Date.now();
    let text = '';
    try {
      text = await ModelProvider.condense(prompt, {
        aiConfig,
        temperature: 0.7,
        // 2026-07-29: 取消 AI 输出截断，统一上限 50000 tokens
        maxTokens: 50000,
        // 2026-07-30 QMZ-20260730-015：独白超时 60s→180s——陆苍雪等大 prompt（冷层下钻）
        // 调用 60s 准时被 axios abort（stream has been aborted），后台任务不赶时间
        timeout: 180000
      });
    } catch (err) {
      this._logSubjectiveCheckpoint({ saveId, gameId, name, sceneContext, prompt, text: '', startedAt, ok: false, error: err, aiConfig, hexagram, latestBeadFound: !!latestBead, hasPersona: personaParts.length > 0 });
      throw err;
    }
    this._logSubjectiveCheckpoint({ saveId, gameId, name, sceneContext, prompt, text, startedAt, ok: true, aiConfig, hexagram, latestBeadFound: !!latestBead, hasPersona: personaParts.length > 0 });
    return (typeof text === 'string' ? text : '').trim();
  }

  /**
   * 独白检查点日志（TD-QMZ-1677FIX 问题A③ · 并入档案库）
   * 追加到 subjective-prompts.log——补 response 全文 + 上下文快照 + 延迟/成败/模型。
   * 落盘失败静默，不阻塞独白主链路。
   */
  static _logSubjectiveCheckpoint({ saveId, gameId, name, sceneContext, prompt, text, startedAt, ok, error = null, aiConfig = {}, hexagram = '', latestBeadFound = false, hasPersona = false }) {
    try {
      const fs = require('fs');
      const path = require('path');
      const logFile = path.join(__dirname, '../logs/subjective-prompts.log');
      const entry = {
        ts: new Date().toISOString(),
        saveId: saveId || null,
        gameId: gameId || null,
        character: name,
        latencyMs: Date.now() - startedAt,
        ok,
        error: error ? String(error.message || error) : null,
        model: aiConfig.model || null,
        hexagram: hexagram || null,
        latestBeadFound,
        hasPersona,
        scene: {
          locationName: sceneContext?.locationName || null,
          atmosphere: sceneContext?.atmosphere || null,
          currentScene: sceneContext?.currentScene || null
        },
        promptSnippet: (prompt.user || '').substring(0, 200),
        responseSnippet: (text || '').substring(0, 200)
      };
      // 2026-08-24 雷「log 排版混乱」钓出：检查点 JSON 与 prompt 块尾紧贴无分隔——
      // 写入前补空行分隔（prompt 全文块与 JSON 检查点可辨）
      fs.appendFileSync(logFile, '\n' + JSON.stringify(entry) + '\n');
    } catch (logErr) {
      /* 检查点日志落盘失败静默（不阻塞独白主链路） */
    }
  }

  /**
   * 写入 ChronicleV2 主观珠子
   * eventType='subjective_sensing'（DEBT-12），含 reasoning（内心活动）+ resonance（共振快照）
   * yaoProfile 继承 latestBead——她的卦象坐标，供后续共振召回（主观珠子即她的记忆）
   * TD-P6C：subjective.drillMemories / drillTrigger 落珠——冷层召回留痕，可观测可回溯
   */
  static async _writeSubjectiveBead({ gameId, saveId, characterId, character, latestBead, resonance, reasoning, sceneContext, userId, drillMemories = [], drillTrigger = null, existingSense = null, senseTriggeredAt = null }) {
    // lazy require：避免与 dialogueService 循环依赖
    const DialogueService = require('./dialogueService');
    const chronicleService = require('./chronicleService');

    const save = await models.UserSave.findById(saveId).lean();
    const spacetime = DialogueService._extractSpacetimeFromWorldState(save?.data?.worldState || {});

    // L-10：归属触发时刻与本轮现场场景锚（场景用回应现场的 sceneContext.currentScene，不用写库时可能已移动的存档位置）
    const senseTrigMs = Number.isFinite(Number(senseTriggeredAt)) && Number(senseTriggeredAt) > 0
      ? Number(senseTriggeredAt) : Date.now();
    const senseSceneId = SubjectiveSensingService._resolveSenseSceneId(sceneContext, spacetime);
    const liveHits = SubjectiveSensingService._matchTaintWindows({
      gameId, saveId, characterId, sceneId: senseSceneId, senseTriggeredAt: senseTrigMs
    });
    const liveClaimsAudit = liveHits.length
      ? SubjectiveSensingService._buildLiveClaimsAudit(liveHits[0].auditLike, liveHits[0].sharedEntryId)
      : null;
    if (liveClaimsAudit) {
      SubjectiveSensingService._probeLiveTaint(
        existingSense?.entryId || `chnv2_sub_${Date.now()}`, 1,
        existingSense?._id ? '在飞自查-append' : '在飞自查-新建', sceneIdSafeTail(senseSceneId)
      );
    }

    // F3（2026-09-02 雷定音）：existingSense 存在 → 同辰续命 append（逐息累加·对齐实时感知拼息）。
    // 主观珠仍 1 颗（辰级沉淀），但 flesh/subjective.reasoning 累加 `第N息\n{新独白}` 序列——
    // 方便查询/纠错/凝练；moodHint 由 F1 主读思考层（当下鲜活），不再依赖此辰珠逐息刷新。
    if (existingSense?._id) {
      try {
        const appendText = `\n\n${reasoning}`;
        const curFlesh = typeof existingSense.flesh === 'string' ? existingSense.flesh : '';
        // 'subjectiveVersions.<charId>.viewpoint' 动态键需先构造（对象字面量内不能用 + 拼接键名）
        const vpKey = `subjectiveVersions.${characterId}.viewpoint`;
        const updSet = {
          updatedAt: new Date(),
          // 逐息累加：flesh(顶层·string) 与 subjective.reasoning 同步（flesh 供渲染全文；reasoning 供摘要/凝练）
          flesh: `${curFlesh}${appendText}`,
          'subjective.reasoning': `${existingSense.subjective?.reasoning || ''}${appendText}`,
          // L-10：更新最近一次写入触发时刻（归属窗口判据用 lastSenseTriggeredAt，不用首段时刻）
          'metadata.lastSenseTriggeredAt': senseTrigMs
        };
        const prevSceneAnchor = existingSense.metadata?.senseSceneId;
        if (senseSceneId && (typeof prevSceneAnchor !== 'string' || !prevSceneAnchor.trim() || prevSceneAnchor === '[object Object]')) {
          updSet['metadata.senseSceneId'] = senseSceneId;
        }
        if (liveClaimsAudit) {
          // 点路径合入 claimsAudit 子键，不覆盖该珠其它 metadata/claimsAudit 字段
          for (const [k, v] of Object.entries(SubjectiveSensingService._claimsAuditDotSet(liveClaimsAudit))) {
            updSet[k] = v;
          }
        }
        updSet[vpKey] = reasoning.substring(0, 500); // 追加后取最新段（F1 主读思考层·moodHint 已改读思考层·viewpoint 语义可弱化）
        const upd = await models.ChronicleV2.updateOne(
          { _id: existingSense._id },
          { $set: updSet }
        );
        Logger.info(`[SubjectiveSensing] 主观珠续命 append: ${existingSense.entryId} (${character?.name || characterId}) 累加后=${curFlesh.length + appendText.length}字`);
        return existingSense;
      } catch (appendErr) {
        Logger.warn('[SubjectiveSensing] 同辰续命 append 失败，改走新建:', appendErr.message);
        // fallthrough 到新建（下方原路径）
      }
    }

    const resonanceSnapshot = resonance ? {
      dominantLayer: resonance.queryMeta?.dominantLayer || null,
      beadsCount: resonance.beads?.length || 0,
      topScores: (resonance.resonanceScores || []).slice(0, 3).map(s => ({
        beadId: s.beadId,
        totalScore: s.totalScore,
        feature: s.matchedFeature
      }))
    } : null;

    const bead = await chronicleService.record({
      gameId, saveId, userId,
      entryId: `chnv2_sub_${Date.now()}`,
      layer: 1,
      layerType: 'hour',
      spacetime,
      sceneId: spacetime.sceneId || sceneContext?.currentScene || '',
      ownerType: 'character',
      ownerId: characterId,
      narrativeDensity: 'flesh',
      // TD-P1C（2026-07-31）：实时感知语义（原「主观感应」为事后反思语义）
      // 2026-07-29: 取消主观珠子 summary 截断，统一上限 50000
      summary: `实时感知：${reasoning.substring(0, 50000)}`,
      flesh: reasoning,
      eventType: 'subjective_sensing',
      beadType: '',
      yaoProfile: latestBead?.yaoProfile || undefined,
      subjective: {
        reasoning,
        resonance: resonanceSnapshot,
        // 2026-07-29: 取消落库冷层记忆截断，统一上限 50000
        drillMemories: drillMemories.map(m => ({
          entryId: m.entryId,
          spacetime: m.spacetime,
          rawText: (m.rawText || '').substring(0, 50000)
        })),
        drillTrigger
      },
      // === 千目凝珠 Phase 3（TD-P3P1，2026-08-10 雷定音）：独白同时写主观版本 Map ===
      // Map key=characterId（契约 R3）；与 subjective 整珠并存不互斥（契约 R1 字段分离）
      // 【截断登记 P3-20260810】viewpoint=reasoning 摘要 500 字（M1，50000→500，见
      //   TD-P2-20260729 §Phase3 + QMZ-REGISTRY QMZ-20260810-001；P2 验收实测导演段）
      subjectiveVersions: {
        [characterId]: {
          viewpoint: reasoning.substring(0, 500), // 独白摘要即她的视角
          // QMZ-20260810-002（雷定音 2026-08-10）：emotion 字段映射修正——
          // 原取 resonanceSnapshot?.dominantEmotion（快照结构为 dominantLayer/beadsCount/topScores，
          // 字段名错位 → 恒空串，QMZ-20260810-001 实现细节 1 仅空串兜底未修正来源）。
          // 改为角色 mood（8 键中文枚举，与 65-基础表情CG 架构一致）；mood 缺失时空串。
          // 已核实：VRC/主窗口表情 CG 由 vrcLayer.base_emotion 独立推导（不经主观珠），
          // 修改主观珠 emotion 不影响表情 CG 链路。
          emotion: character?.mood || '',
          memoryTriggered: drillMemories?.map(m => m.entryId || m._id) || [],
          hexagramShift: latestBead?.yaoProfile?.hexagramShift || '',
          moodDelta: ''
        }
      },
      metadata: {
        lastSenseTriggeredAt: senseTrigMs,
        ...(senseSceneId ? { senseSceneId } : {}),
        ...(liveClaimsAudit ? { claimsAudit: liveClaimsAudit } : {})
      },
      source: 'system'
    });

    Logger.info(`[SubjectiveSensing] 主观珠子已写入: ${bead?.entryId} (${character?.name || characterId})`);
    return bead;
  }

  // ══════════════════════════════════════════════════════════════════════════════
  // L-10 live 独白 taint 隔离实现（雷 2026-12-25 17:44 批准）
  //   契约：docs/会典/声明审计与taint隔离链路架构.md §六。判据用生成触发时刻 lastSenseTriggeredAt，
  //   不猜 dialogueSharedBeadId、不做字符串切割、不删历史原文，写失败只打针/日志不阻断封珠。
  // ══════════════════════════════════════════════════════════════════════════════

  static _buildLiveClaimsAudit(auditLike = null, sharedEntryId = '') {
    let SOURCE_TAG = 'director_claims_audit';
    try { SOURCE_TAG = require('./directorClaimsAuditService').SOURCE_TAG || SOURCE_TAG; } catch (_) { /* 静默 */ }
    return {
      tainted: true,
      verdict: String(auditLike?.verdict || 'gap'),
      reasons: Array.isArray(auditLike?.reasons) ? auditLike.reasons.slice(0, 8) : ['live_sensing_window'],
      batchId: String(sharedEntryId || ''),
      source: SOURCE_TAG,
      liveSensingScope: 'scene_time_window'
    };
  }

  static _claimsAuditDotSet(claimsAuditObj = {}) {
    const out = {};
    for (const [k, v] of Object.entries(claimsAuditObj)) out[`metadata.claimsAudit.${k}`] = v;
    return out;
  }

  /**
   * 解析独白场景锚字符串（2026-12-26 真 E2E 实锤修复）：
   * 生产 standard 分支 buildPromptResult.currentScene = sc.currentScene 是 **Scene 文档对象**（含 sceneId 字段），
   * 直接 String(obj) 会写成 '[object Object]' 导致窗口场景匹配永远失配（mock 字符串测不出）。
   * 规则：非空字符串直用；对象取字符串 `.sceneId`；再回退字符串 `spacetime.sceneId`。
   */
  static _resolveSenseSceneId(sceneContext, spacetime) {
    const pick = (v) => {
      if (typeof v === 'string') return v.trim();
      if (v && typeof v === 'object' && typeof v.sceneId === 'string') return v.sceneId.trim();
      return '';
    };
    return pick(sceneContext?.currentScene) || pick(sceneContext?.sceneId) || pick(spacetime?.sceneId);
  }

  static _windowFilter({ gameId, saveId, sceneId = '', charIds = [], openMs, closeMs }) {
    const timeOr = [
      { 'metadata.lastSenseTriggeredAt': { $gte: openMs, $lte: closeMs } },
      { 'metadata.lastSenseTriggeredAt': { $exists: false }, updatedAt: { $gte: new Date(openMs), $lte: new Date(closeMs) } }
    ];
    const andClauses = [{ $or: timeOr }];
    if (Array.isArray(charIds) && charIds.length) {
      andClauses.push({ ownerId: { $in: charIds.map(String) } });
    }
    if (sceneId) {
      const sid = String(sceneId);
      // 场景锚优先 metadata.senseSceneId；兼容未写该键的存量珠回退 spacetime.sceneId / 顶层 sceneId
      andClauses.push({
        $or: [
          { 'metadata.senseSceneId': sid },
          { 'metadata.senseSceneId': { $in: [null, '', '[object Object]'] }, 'spacetime.sceneId': sid },
          { 'metadata.senseSceneId': { $in: [null, '', '[object Object]'] }, sceneId: sid }
        ]
      });
    }
    return {
      gameId: String(gameId), saveId: String(saveId),
      ownerType: 'character', eventType: 'subjective_sensing',
      $and: andClauses
    };
  }

  static _windowMatches(win, { characterId, sceneId, senseTriggeredAt }) {
    if (!win || !Array.isArray(win.charIds) || !win.charIds.includes(String(characterId))) return false;
    if (!(senseTriggeredAt >= win.openMs && senseTriggeredAt <= win.closeMs)) return false;
    if (win.sceneId) return !!sceneId && String(sceneId) === String(win.sceneId);
    return true;
  }

  static _matchTaintWindows({ gameId, saveId, characterId, sceneId, senseTriggeredAt }) {
    _pruneLiveTaintWindows();
    const arr = _taintWindows.get(`${gameId}|${saveId}`) || [];
    return arr.filter(w => SubjectiveSensingService._windowMatches(w, { characterId, sceneId, senseTriggeredAt }));
  }

  static _probeLiveTaint(entryIdOrTail, count, modeLabel, sceneTail = '') {
    try {
      const { probe } = require('../utils/probeLogger');
      probe('导演-声明-独白隔离',
        `珠=${String(entryIdOrTail || '-').slice(-8)} 模式=${modeLabel} 命中=${Number(count) || 0}` +
        ` 场景尾=${sceneTail || '-'} 结果=ok`);
    } catch (_) { /* 埋点失败静默 */ }
  }

  static async sweepLiveSensingTaintWindow({ gameId, saveId, sceneId = '', charIds = [], openMs, closeMs, auditLike = null, sharedEntryId = '' } = {}) {
    const o = Number(openMs);
    const c = Number(closeMs);
    if (!gameId || !saveId || !Number.isFinite(o) || !Number.isFinite(c) || o > c) {
      return { ok: true, matched: 0, skipped: true };
    }
    try {
      const filter = SubjectiveSensingService._windowFilter({
        gameId: String(gameId), saveId: String(saveId),
        sceneId: sceneId || '', charIds: Array.isArray(charIds) ? charIds : [], openMs: o, closeMs: c
      });
      const $set = SubjectiveSensingService._claimsAuditDotSet(
        SubjectiveSensingService._buildLiveClaimsAudit(auditLike, sharedEntryId)
      );
      const res = await models.ChronicleV2.updateMany(filter, { $set });
      const matched = Number((res && (res.matchedCount != null ? res.matchedCount : res.nModified)) || 0);
      SubjectiveSensingService._probeLiveTaint(sharedEntryId || '-', matched, '窗口扫描', sceneIdSafeTail(sceneId));
      return { ok: true, matched, filter };
    } catch (err) {
      try {
        const { probe } = require('../utils/probeLogger');
        probe('导演-声明-独白隔离', `珠=${String(sharedEntryId || '-').slice(-8)} 模式=窗口 结果=fail 原因=${String(err?.message || 'err').slice(0, 60)}`);
      } catch (_) { /* 静默 */ }
      Logger.warn('[SubjectiveSensing] live 独白窗口 taint 打标失败（不阻断封珠）:', err?.message);
      return { ok: false, matched: 0, error: err?.message || String(err) };
    }
  }

  static async markLiveSensingTaintedForDialogue({
    gameId, saveId, sceneId = '', charIds = [], openMs, closeMs,
    auditLike = null, sharedEntryId = '', registerWindow = true
  } = {}) {
    const o = Number(openMs);
    const c = Number(closeMs);
    if (registerWindow && gameId && saveId && Number.isFinite(o) && Number.isFinite(c) && o <= c) {
      _pruneLiveTaintWindows();
      const key = `${gameId}|${saveId}`;
      const list = _taintWindows.get(key) || [];
      const cleanIds = (Array.isArray(charIds) ? charIds : []).map(String);
      list.push({
        sceneId: sceneId ? String(sceneId) : '',
        charIds: cleanIds,
        openMs: o, closeMs: c,
        auditLike: auditLike || null,
        sharedEntryId: String(sharedEntryId || ''),
        expireAtMs: Date.now() + LIVE_TAINT_WINDOW_TTL_MS
      });
      _taintWindows.set(key, list.slice(-LIVE_TAINT_MAX_WINDOWS_PER_KEY));
    }
    return SubjectiveSensingService.sweepLiveSensingTaintWindow({
      gameId, saveId, sceneId, charIds, openMs, closeMs, auditLike, sharedEntryId
    });
  }

  /** 测试专用：清空在飞窗口注册表（模拟进程重启丢内存窗） */
  static _resetTaintWindowsForTest() {
    _taintWindows.clear();
  }
}

function sceneIdSafeTail(sceneId) {
  const s = String(sceneId || '');
  return s ? s.slice(-16) : '-';
}

SubjectiveSensingService.LIVE_TAINT_SWEEP_DELAY_MS = LIVE_TAINT_SWEEP_DELAY_MS;

module.exports = SubjectiveSensingService;
