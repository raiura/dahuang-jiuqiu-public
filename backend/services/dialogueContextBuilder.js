const Logger = require('../utils/logger');
const YaoProfileBuilder = require('./yaoProfileBuilder');
const { normalizeGameTime, isValidChenIndex } = require('../utils/timeNormalizer');
const { probe } = require('../utils/probeLogger');

/**
 * I2b-OLDBUG-F4a：给 XiangshuField/fromCharacter 的时令 at 保留 raw hour 的「有/无」。
 * normalizeGameTime 的旧契约把 0/缺/null 都折成 0（全局另批，不改）；此处只看 raw：
 * 合法 int 0..11 才保留（0 是合法子时），否则 hour=undefined → 两源 + missing，不读钟。
 */
function _seasonAtForI2(rawWorldGameTime, normalizedGameTime) {
  const rawHour = rawWorldGameTime && rawWorldGameTime.hour;
  const valid = typeof rawHour === 'number' && Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 11;
  return valid ? normalizedGameTime : { ...normalizedGameTime, hour: undefined };
}

/** Y-12：currentDate 的 hour 不把未知(null)折成子时0；只有合法十二辰才有 hourName。 */
function _buildPromptCurrentDateForI2(gameTime) {
  const validHour = isValidChenIndex(gameTime?.hour);
  const PromptAssembler = validHour ? require('./promptAssembler') : null;
  return {
    origin: gameTime?.origin || 1,
    epoch: gameTime?.epoch || 1,
    cycle: gameTime?.cycle || 1,
    era: gameTime?.era || 1,
    year: gameTime?.year || 0,
    month: gameTime?.month || 0,
    day: gameTime?.day || 0,
    hour: validHour ? gameTime.hour : null,
    hourName: validHour ? (PromptAssembler.HOUR_NAMES?.[gameTime.hour] || '') : ''
  };
}

/**
 * DialogueContextBuilder
 *
 * 负责 dialogueService.buildPrompt() 中所有的异步工作：
 *   - 查询存档、场景、时间、天象、应物
 *   - 调用 ChronicleQueryEngineV2 / ExperienceContextBuilder
 *   - 组装 PromptAssembler 所需的复杂上下文对象
 *
 * 返回一个扁平的 context 对象，供 DialoguePromptBuilder 做纯同步字符串拼接。
 */
class DialogueContextBuilder {
  /**
   * 2026-12-25 L-06 补功课（读口执行漏洞修复）：只在 prompt 消费侧过滤六维场景上下文里的声明审计 tainted 珠
   * （含 `immediate` L1 直查与 `recentDays` 的 L1 降级支）。只改传入对象的各数组内容，不删对象键；观测台 API 不调它仍看原文。
   */
  static _filterClaimTaintedForPrompt(sceneContext) {
    if (!sceneContext || typeof sceneContext !== 'object') return sceneContext;
    for (const face of ['immediate', 'recentDays', 'monthLog', 'yearLog', 'essence', 'experiences']) {
      if (Array.isArray(sceneContext[face])) {
        sceneContext[face] = sceneContext[face].filter((b) => !(b && b.metadata && b.metadata.claimsAudit && b.metadata.claimsAudit.tainted === true));
      }
    }
    return sceneContext;
  }

  /**
   * ★PR-05（P3 反核修正 2026-10-22）：本场存在 open 对话珠 ⇒ 来路包已过“刚抵达第一轮”。
   *   不按 roundCount 判：对话珠在 AI 之后才写，第二轮 prompt 时 roundCount 仍是 0。
   * @param {Object|null} openDialogue
   * @returns {boolean}
   */
  static _shouldSuppressJourneyHandoff(openDialogue) {
    return !!openDialogue;
  }

  /**
   * 构建对话 Prompt 所需的全部异步上下文。
   *
   * @param {Object} options
   * @param {string} options.message
   * @param {Object} options.character
   * @param {string} options.worldbookContent
   * @param {Object|null} options.userCharacter
   * @param {string|null} options.gameId
   * @param {string|null} options.characterId
   * @param {string|null} options.saveId
   * @param {number} options.contextRounds
   * @param {string|null} options.userId
   * @param {Object|null} options.aiSettings
   * @returns {Object} 扁平上下文
   *   ★additive（TD-20261213-V20-ONESHOT · W-3）：`openingFactsInjected:Boolean`（本轮是否注入过开场
   *     既定事实·唯一读口）· `openingFactIds:String[]`（供一次性标记落 `factsInjectedIds`）。
   *     既有键/段一律未改；不透传不影响任何旧调用方。
   */
  static async build(options) {
    const {
      message,
      character,
      worldbookContent,
      userCharacter = null,
      gameId = null,
      characterId = null,
      saveId = null,
      contextRounds = 1,
      tokenBudget = null,
      userId = null,
      mode = 'single',
      presentCharacters = [],
      aiSettings = null
    } = options;

    // D2: 用户配置优先于路由参数
    const effectiveContextRounds = aiSettings?.context?.rawDialogue?.rounds ?? contextRounds;

    // 把生效的 contextRounds 回写到 options，确保下游 _buildSaveContext / _queryRawDialogue 使用同一值
    options.contextRounds = effectiveContextRounds;

    const ctx = {
      message,
      character,
      worldbookContent,
      userCharacter,
      gameId,
      characterId,
      saveId,
      contextRounds: effectiveContextRounds,
      tokenBudget,
      userId,
      mode,
      presentCharacters,
      // SETTINGS-P2-2026-0722 方案A：携带 aiSettings 供 DialoguePromptBuilder 读取用户世界口吻/输出补充
      aiSettings,

      timelineContent: '',
      timelineArchive: null,

      saveContext: null,

      playerHexagram: null
    };

    // ═══════════════════════════════════════════════════════
    // 1. 时间线存档查询
    // ═══════════════════════════════════════════════════════
    if (gameId) {
      try {
        const { WorldbookEntry } = require('../models');
        ctx.timelineArchive = await WorldbookEntry.getTimelineArchive(gameId);
        if (ctx.timelineArchive) {
          ctx.timelineContent = ctx.timelineArchive.getFormattedContent();
          Logger.info('[buildPrompt] 时间线存档内容长度:', ctx.timelineContent.length);
        }
      } catch (error) {
        Logger.warn('获取记忆或存档失败:', error.message);
      }
    }

    // ═══════════════════════════════════════════════════════
    // 2. 当前时空上下文（含天象、场域、命盘、六维上下文等）
    // ═══════════════════════════════════════════════════════
    if (saveId) {
      try {
        // DC-01 Phase 4: 透传 tokenBudget，PromptAssembler 内部使用 DEFAULT_TOKEN_BUDGET 兜底
        ctx.saveContext = await this._buildSaveContext(options);
      } catch (error) {
        Logger.warn('注入时空上下文失败:', error.message);
      }
    }

    // ★★TD-20261213-V20-ONESHOT · W-3（**锁位·唯一读口** · additive）：
    //   「本轮装配是否注入了开场既定事实」的唯一判据 = `_buildSaveContext` 产出的 `openingFacts[]`
    //   是否非空（与渲染门 `WorldLayerRenderer._renderPrologueRecap` 的 ① 支同源；`openingFactService`
    //   只把有正文的珠 push 进来 ⇒ 非空 ≡ 本段真的会落）。
    //   ★为什么在这里加：`generateResponse` 只拿得到 `buildPrompt` 的产物，`saveContext` 不外露
    //     ⇒ 在 `build()` 返回值加 additive 字段（**不改既有键、不改段**），由 `dialogueService.buildPrompt`
    //     原样透传到 `buildPromptResult`，`generateResponse` 回包成功后据此调唯一写口。
    //   ★只读 · 零写库（写口 = `openingBeadService.markFactsInjected`，不在装配期）。
    ctx.openingFactsInjected = !!(ctx.saveContext
      && Array.isArray(ctx.saveContext.openingFacts)
      && ctx.saveContext.openingFacts.length > 0);
    // additive：注入的 fact id 列表（供 `markFactsInjected` 落 `factsInjectedIds`；无 ⇒ 空数组）
    ctx.openingFactIds = ctx.openingFactsInjected
      ? ctx.saveContext.openingFacts
        .map((f) => String((f && f.id) || '')).filter(Boolean)
      : [];

    // ═══════════════════════════════════════════════════════
    // 3. 玩家角色有效卦象（用于缘相干涉）
    // ═══════════════════════════════════════════════════════
    const { getEffectiveHexagram } = require('./dialoguePromptBuilder');
    const effectiveHexagram = getEffectiveHexagram(userCharacter);
    if (effectiveHexagram) {
      ctx.playerHexagram = effectiveHexagram;
    }

    return ctx;
  }

  /**
   * 计算玩家与 NPC 的空间共位距离。
   */
  static async _computeProximity({ characterId, saveId, gameId, gameTime, worldState }) {
    const WorldLocationService = require('./worldLocationService');
    const SceneTopologyService = require('./sceneTopologyService');

    const playerLocation = worldState?.currentLocation || '';
    if (!playerLocation || !characterId || !gameTime) {
      return { proximity: 'distant', playerLocation, npcLocation: null };
    }

    try {
      const npcLocation = await WorldLocationService.queryLocation({
        entityId: characterId,
        entityType: 'character',
        gameId,
        saveId,
        gameTime
      });

      if (!npcLocation?.sceneId) {
        return { proximity: 'distant', playerLocation, npcLocation };
      }

      if (npcLocation.sceneId === playerLocation) {
        return { proximity: 'same_scene', playerLocation, npcLocation };
      }

      const edge = await SceneTopologyService.getEdge(npcLocation.sceneId, playerLocation, gameId);
      if (edge) {
        return { proximity: 'adjacent', playerLocation, npcLocation };
      }
    } catch (err) {
      Logger.warn('[DialogueContextBuilder] 空间共位计算失败，降级为 distant:', err.message);
    }

    return { proximity: 'distant', playerLocation, npcLocation: null };
  }

  /**
   * 构建与存档/场景/时间相关的全部异步上下文。
   *
   * 注意：ChronicleQueryEngineV2.queryWorldContext() 出于统计需要，会把
   * `recentDays` 和 `experiences` 包装成 `{ data: [...], count: N }` 对象。
   * 本方法在返回前会将这两个字段统一解包为裸数组，避免下游 VRC 层和
   * PromptAssembler 出现重复/遗漏的兼容判断，防止数据截断。
   *
   * @param {Object} options
   * @returns {Object} 扁平 saveContext，其中 worldContext.recentDays/experiences 为数组
   */
  /**
   * Y-P0 补（2026-08-20 实测钓出）：从 yaoHistory 回扫取末条「实值」变爻条目。
   * legacy 空壳条目（Y-P0 实值化前 schema 剥皮产物，不回填=定音）无 from/to，
   * 而段14 渲染闸要求 from||to——不回扫则 N-29 哨点 cond(hasYaoLastChange) 与
   * 渲染闸错位，旧档恒报「条件满足但段落缺失」。
   */
  static _pickLastRealYaoChange(hist) {
    if (!Array.isArray(hist)) return null;
    for (let i = hist.length - 1; i >= 0; i--) {
      if (hist[i]?.fromHexagram || hist[i]?.toHexagram) return hist[i];
    }
    return null;
  }

  /**
   * ★TD-20261030-RELATION-B（M4/M5）：关系近事行（纯函数·无 id·预算 每行≤80/每轮≤200）。
   *   @param {Array} docs - 最近 1~2 颗 relationship 珠（含 summary/metadata）
   *   @returns {{lines:Array<string>, count:Number}}
   */
  /**
   * ★M14-1：关系对 key 归一（同一对的无序 key；无 meta 回落 ownerId|targetCharIds）
   *   ① 优先 metadata.relationshipSubjectName + relationshipTargetName（名字无序排序）
   *   ② 缺 meta ⇒ ownerId + targetCharIds（ID 无序排序）——不编造名字
   */
  static _relationshipPairKey(doc) {
    // ★M17-4：key 优先用 id（防玩家与 NPC 重名被判同对）；名字只作兜底
    const owner = String((doc && doc.ownerId) || '').trim();
    const targets = (Array.isArray(doc && doc.targetCharIds) ? doc.targetCharIds : [])
      .map(String).map(s => s.trim()).filter(Boolean).sort();
    if (owner && targets.length) return [owner, ...targets].sort().join('|');
    const m = (doc && doc.metadata) || {};
    const a = String(m.relationshipSubjectName || '').trim();
    const b = String(m.relationshipTargetName || '').trim();
    if (a && b) return [a, b].sort().join('|');
    return owner;
  }

  /**
   * ★M14-2：旧口径过滤 + 同对去重（输入已按 createdAt desc 排序 ⇒ 每对保留最新 1 颗）
   *   @returns {{docs:Array, count:Number, filteredOld:Number}}  // count = 对数
   */
  static _dedupeRelationshipPairs(docs = [], maxPairs = 2) {
    const seen = new Set();
    const kept = [];
    let filteredOld = 0;
    for (const d of (Array.isArray(docs) ? docs : [])) {
      const ver = String((d && d.metadata && d.metadata.relationshipLabelVersion) || '');
      if (ver === 'v1-neutral') { filteredOld++; continue; }   // 旧口径不注入（不删数据）
      const key = this._relationshipPairKey(d);
      if (seen.has(key)) continue;
      seen.add(key);
      kept.push(d);
      if (kept.length >= maxPairs) break;
    }
    return { docs: kept, count: kept.length, filteredOld };
  }

  /** ★M14-1/2：取数选择（去重后按"对数"截断；旧口径过滤探针可见） */
  static _selectRelationshipRecent(docs = [], maxPairs = 2) {
    const { docs: kept, count, filteredOld } = this._dedupeRelationshipPairs(docs, maxPairs);
    const built = this._buildRelationshipRecentLines(kept);
    if (filteredOld > 0) {
      try {
        require('../utils/probeLogger').probe('关系-注入', `过滤旧口径=${filteredOld} 行数=${built.lines.length}`);
      } catch (_) { /* 埋点静默 */ }
    }
    return { lines: built.lines, count, filteredOld };
  }

  static _buildRelationshipRecentLines(docs = []) {
    const lines = [];
    let count = 0;
    try { count = Array.isArray(docs) ? docs.length : 0; } catch (_) { count = 0; }
    for (const d of Array.isArray(docs) ? docs : []) {
      const s = String((d && d.summary) || '').trim();
      if (!s) continue;
      const m = (d && d.metadata) || {};
      const a = String(m.relationshipSubjectName || '她');
      const b = String(m.relationshipTargetName || '对方');
      // ★用名非 ID（会典 80 §八.11）：只见 metadata 名，不拼 ownerId/targetCharIds
      const line = `${a}与${b}：${s}`.slice(0, 80);
      if (lines.join('').length + line.length > 200) break;
      lines.push(line);
    }
    return { lines, count };
  }
  static async _buildSaveContext(options) {
    const {
      message,
      character,
      userCharacter,
      gameId,
      characterId,
      saveId,
      userId,
      tokenBudget
    } = options;

    const { UserSave, Scene, ChronicleV2 } = require('../models');
    const TimeEngine = require('./timeEngine');

    const save = await UserSave.findById(saveId);
    if (!save?.data?.worldState) {
      return null;
    }

    const worldState = save.data.worldState;
    const gameTime = normalizeGameTime(worldState.gameTime);
    if (!gameTime) {
      return null;
    }

    const calendar = await TimeEngine.getCalendar(save.gameId);
    const timeDisplay = TimeEngine.formatGameTime(gameTime, calendar);

    let locationName = '未知地点';
    let atmosphere = '';
    let scene = null;

    if (worldState.currentLocation) {
      scene = await Scene.findOne({ sceneId: worldState.currentLocation });
      if (scene) {
        locationName = scene.sceneName;
        atmosphere = TimeEngine.getHourAtmosphere(scene, gameTime.hour, calendar);
      }
    }

    const currentSaveId = saveId || save._id?.toString();

    // ══════════════════════════════════════════════════════════════════════════
    // ★★TD-20260917-BATCHC1 · 甲案：**序章既定事实**（存档态驱动 · 不靠关键词召回）
    //   ★★TD-20261016-PROLOGUE-FRAME（P2 甲案·框架化）：**本处 70 行序章专用逻辑已抽成
    //     独立服务 `services/establishedFactsService.js`**（判例㉑：同一语义不许两处各算一次；
    //     通用上下文构建器里不再塞序章判据）。
    //   ★**搬迁不是改写**：门槛 / 查条 / 去重 / 留痕四段的代码与文案**逐字照搬**——
    //     见 `establishedFactsService.build()`；「搬家前后同输出」由
    //     `tests/prologue-framework.test.js`（搬运锚）+ 本模块既有 `tests/prologue-recap.test.js`（五态锚）双面守。
    //   ★下面**保留**外层 try/catch 与**逐字相同**的降级文案：服务内部异常已在服务里响亮留痕，
    //     但"**模块级**加载失败"（require 抛）仍须由此处兜住 ⇒ 两层文案一字不差。
    // ══════════════════════════════════════════════════════════════════════════
    let prologueRecapText = '';
    let prologueRecapSource = '';
    // ★TD-20261016-OPENING-ARCH（丙案）：开场既定事实**逐条**产出面（今天必 0/1 条）
    let openingFacts = [];
    try {
      const recap = await require('./establishedFactsService').build({
        save,
        worldState,
        presentCharacters: options.presentCharacters,
        worldbookContent: options.worldbookContent,
        saveId: currentSaveId
      });
      openingFacts = Array.isArray(recap.facts) ? recap.facts : [];
      // ★向后兼容面（**不许删**·哨点 S-49/N-49 与老调用点依赖）：= `facts[0]` 的同值
      prologueRecapText = recap.text;
      prologueRecapSource = recap.source;
    } catch (recapErr) {
      Logger.warn('[buildPrompt] 序章既定事实注入失败（跳过·不影响主链）:', recapErr.message);
    }

    // ── 天象 ──
    let celestial = null;
    let momentHexagram = null;
    try {
      const celestialEngine = require('./celestialEngine');
      let candidateCelestial = worldState.celestial;
      // ★A3-CELESTIAL（BUG-20261215-A3-CELESTIAL）：有对象≠形状完整。
      //   composite-only 等半缺省输入只补缺层；派生为底、现存值优先，不无端重写既有天象。
      if (!candidateCelestial?.composite || !candidateCelestial?.layers?.hour) {
        if (!isValidChenIndex(gameTime.hour)) {
          Logger.warn('[buildPrompt] 天象派生跳过：gameTime.hour 未知（非十二辰），不假设子时');
        } else {
        const regionPath = TimeEngine._resolveRegionPath(worldState);
        const celestialGameTime = {
          currentWeather: 'CLEAR',
          season: TimeEngine._deriveSeason(gameTime.month || 1),
          hourIndex: gameTime.hour,
          day: gameTime.day || 1,
          month: gameTime.month || 1,
          lunarDay: gameTime.day || 1
        };
        const derivedCelestial = celestialEngine.deriveCurrentCelestial(celestialGameTime, regionPath);
        candidateCelestial = candidateCelestial ? {
          ...derivedCelestial,
          ...candidateCelestial,
          composite: { ...derivedCelestial.composite, ...candidateCelestial.composite },
          layers: {
            ...derivedCelestial.layers,
            ...candidateCelestial.layers,
            hour: candidateCelestial.layers?.hour || derivedCelestial.layers?.hour
          }
        } : derivedCelestial;
        }
      }
      let candidateMoment = null;
      if (scene && candidateCelestial) {
        candidateMoment = celestialEngine.deriveMomentHexagram(scene, candidateCelestial);
      }
      // 全部成功后才写入返回值，保证与天象相关的段落要么完整注入、要么整体跳过
      if (candidateCelestial) {
        celestial = candidateCelestial;
        momentHexagram = candidateMoment;
        Logger.info('[buildPrompt] 天象注入完成:', celestial.composite.trigram, celestial.composite.hexagram);
      }
    } catch (celestialErr) {
      Logger.warn('[buildPrompt] 天象注入失败，跳过:', celestialErr.message);
    }

    // ── 场域·物位 ──
    // ★★TD-20261108-YINGWU-Y4a 件①-b（P0 并入本令）：**同型取数门·第二个入口**
    //   病（与应物志门同源·侦察 D-12）：改前 `find({ gameId, currentSceneId: worldState.currentLocation,
    //     isVisible: true })` —— 物侧 `currentSceneId` 真库全 `""`（模型 :233 已标 DEPRECATED），
    //     玩家侧是**场景 slug** ⇒ 两键错配 ⇒ 候选恒 0 ⇒ 【场域·物位】段从不出现
    //     （消费者 `dialoguePromptBuilder.js:1116` → `DialogueService._buildObjectField` 只拿到空数组）。
    //   药：**与件①同一份三层判据**（判据唯一入口 `_selectRecallObjects`·判例㉑：判据不许两处各算一次）：
    //     ① 档内 `instance.currentSceneId` 在场 → ② 承载者在场（Q5·ownership.ownerId ∈ 在场集）
    //     → ③ 模板 `defaultSceneId`/`currentSceneId` 兜底；上限 3 件（消费者 `_buildObjectField` 亦 3）。
    //   ★失败不抛（照旧：本段是"场域描摹"，取不到只留痕、不拦主链）；
    //   ★无物 ⇒ 空数组 ⇒ 消费者**不打空行**（`_buildObjectField` 空数组返 ''，调用方 null 守卫）；
    //   ★排序保留改前口径（`sceneOrder, _id`）：物位段要的是"此处的物"的**空间次序**，
    //     与应物志段的命中次序不同源 ⇒ 在命中集上补一次本地排序，不动判据本身。
    let visibleObjects = [];
    try {
      visibleObjects = await DialogueContextBuilder._selectRecallObjects({
        gameId: save.gameId || gameId,
        saveId: currentSaveId,
        worldState,
        presentCharacters: options.presentCharacters,
        objectInstances: save.data && save.data.objectInstances
      });
      if (Array.isArray(visibleObjects) && visibleObjects.length > 1) {
        visibleObjects = [...visibleObjects].sort((a, b) =>
          ((Number(a && a.sceneOrder) || 0) - (Number(b && b.sceneOrder) || 0))
          || String((a && a._id) || '').localeCompare(String((b && b._id) || '')));
      }
      // ★件①-b 针 `应物-物位`（**恒打含 0**）：与 `应物-注入`（应物志段·WorldLayerRenderer）**分针文**——
      //   物位段的消费者是 `dialoguePromptBuilder._appendSaveContext`，**不经** WorldLayerRenderer
      //   ⇒ 只看 `应物-注入` 会把"物位段没落"误读成"应物志段没落"（改前正是这段无针可读）。
      try {
        const { probe } = require('../utils/probeLogger');
        probe('应物-物位',
          `段=物位段 出=${visibleObjects.length ? '是' : '否'} 物数=${visibleObjects.length}`
          + ` 场=${DialogueContextBuilder._recallSceneIds(worldState).join(',') || '-'}`);
      } catch (_) { /* 埋点静默 */ }

      if (visibleObjects && visibleObjects.length > 0) {
        Logger.info('[buildPrompt] 场域·物位注入完成:', visibleObjects.map(o => o.name).join('、'));
      }
    } catch (objErr) {
      Logger.warn('[buildPrompt] 场域·物位注入失败，跳过:', objErr.message);
    }

    // ── 先天八字 ──
    // 2026-08-03：NPC 与玩家统一标准——baziEngine.buildPromptLines 唯一实现（QMZ-20260803-002）
    const baziEngine = require('./baziEngine');
    let baziLines = [];
    let playerBaziLines = [];
    try {
      baziLines = baziEngine.buildPromptLines(character?.mingPan, gameTime, { header: '【先天八字】' });
      if (baziLines.length) {
        Logger.info('[buildPrompt] 命盘注入完成:', character.name, '日主', character.mingPan.bazi.day.element);
      }
    } catch (baziErr) {
      Logger.warn('[buildPrompt] 命盘注入失败，跳过:', baziErr.message);
    }

    // ── 玩家八字（QMZ-20260803-002：此前全不注入；走玩家专用接口 PlayerPromptBuilder） ──
    try {
      const PlayerPromptBuilder = require('./playerPromptBuilder');
      playerBaziLines = PlayerPromptBuilder.buildPlayerWorldSections({ userCharacter, gameTime }).baziLines;
      if (playerBaziLines.length) {
        Logger.info('[buildPrompt] 玩家命盘注入完成:', userCharacter?.name, '日主', userCharacter.mingPan.bazi.day.element);
      }
    } catch (playerBaziErr) {
      Logger.warn('[buildPrompt] 玩家命盘注入失败，跳过:', playerBaziErr.message);
    }

    // ── 玩家关系网（PC-3·TD-PLAYERCHAR-PC3）：玩家角色 relationshipTags → 关系行 ──
    // 消费链唯一入口=playerRelationService（**用名非ID**：targetCharId → Character.name；
    // 未解析条目丢弃·不裸输出 id——照 SharedContextBuilder F4 先例）。
    // 渲染面=WorldLayerRenderer「【玩家关系】」段（standard/scriptwriter **两链共用**·单入口红利）；
    // 无标签 → 空数组 → 段省略（不硬造）。
    let playerRelationLines = [];
    try {
      const playerRelationService = require('./playerRelationService');
      const playerRelationTags = playerRelationService.toArray(userCharacter && userCharacter.relationshipTags);
      if (playerRelationTags.length) {
        const relationNameMap = await playerRelationService.resolveNameMap(playerRelationTags);
        playerRelationLines = playerRelationService.buildLines(playerRelationTags, relationNameMap);
        // 消费针（条件针·无态不记·用名非ID）
        playerRelationService.probeConsume({
          playerName: userCharacter?.name, relationshipTags: playerRelationTags, source: '玩家卡-世界层'
        });
        Logger.info('[buildPrompt] 玩家关系网注入完成:', userCharacter?.name, '关系数', playerRelationTags.length, '呈现', playerRelationLines.length);
      }
    } catch (playerRelErr) {
      Logger.warn('[buildPrompt] 玩家关系网解析失败，跳过:', playerRelErr.message);
    }

    // ── ★【关系近事】数据面（TD-20261030-RELATION-B M4/M5/M6）──────────────────────────
    //   取最近 1~2 颗 `eventType:'relationship'` 珠的 **summary**（V-b：只取点题，不取 flesh）；
    //   只取在场角色为主体的珠子（ownerId ∈ presentIds）⇒ 她只"记得"与自己有关的关系近事。
    //   无珠 ⇒ 空数组 ⇒ 渲染器整段不出（不写"暂无"）。两挂点共用同一份行（standard=sc / scriptwriter=worldLayer）。
    let relationshipRecentLines = [];
    let relationshipRecentCount = 0;
    // ★RELATION-B：数据组装见纯函数 `_buildRelationshipRecentLines`（便于锚/CF·不含 id）
    let relDocs = [];
    try {
      const presentIds = (options.presentCharacters || []).map(c => String((c && (c._id || c.id)) || '')).filter(Boolean);
      // ★M17-5：玩家 id 也进 presentIds（否则玩家侧 relationship 珠读不出）
      const playerId = String((options.userCharacter && (options.userCharacter.characterId || options.userCharacter._id)) || '').trim();
      if (playerId && !presentIds.includes(playerId)) presentIds.push(playerId);
      if (gameId && saveId && presentIds.length) {
        const { ChronicleV2 } = require('../models');
        relDocs = await ChronicleV2.find({
          gameId, saveId, eventType: 'relationship', ownerType: { $in: [require('./ownerResolver').OWNER_TYPE_CHARACTER, require('./ownerResolver').OWNER_TYPE_PLAYER_CHARACTER] }, ownerId: { $in: presentIds }
        }).sort({ createdAt: -1 }).limit(24).select('summary metadata').lean();
      }
    } catch (relErr) { Logger.warn('[buildPrompt] 关系近事读取失败（降级无段）:', relErr.message); }
    const relRecent = DialogueContextBuilder._selectRelationshipRecent(relDocs, 2);
    relationshipRecentLines = relRecent.lines;
    relationshipRecentCount = relRecent.count;   // ★M14：按"对数"计（去重后）
    // ── ★【玩家的来路】（TD-PLAYERGUARD2 P2-5·2026-09-12 小地道）──────────────────────────
    // 数据 = 玩家角色的潜龙珠（`ownerType='playerCharacter'`·`ownerId=UserCharacter._id`·D1 定音），
    // 归属按**存档级**推算（D2：不新增 `UserCharacter.gameId` 字段）；取珠走**唯一适配口**
    // `qianlongRoadService`（P2-4·判例㉑：不在四个渲染面各打补丁）。
    // 渲染面 = `WorldLayerRenderer` 「【玩家的来路】」段（standard/scriptwriter **两链共用**）；
    // 无玩家角色/无珠 → 空数组 → 段省略（**不硬造空段**·P2-5 逐字要求）。
    let playerRoadLines = [];
    try {
      const QianlongRoadService = require('./qianlongRoadService');
      playerRoadLines = await QianlongRoadService.buildPlayerRoadLines({ gameId, saveId, userCharacter });
      if (playerRoadLines.length) {
        QianlongRoadService._safeProbe('S48-来路段-玩家', `玩家=${userCharacter?.name || '未命名'} 珠数=${playerRoadLines.length} 源=档内`);
        Logger.info('[buildPrompt] 玩家来路注入完成:', userCharacter?.name, '行数', playerRoadLines.length);
      }
    } catch (playerRoadErr) {
      Logger.warn('[buildPrompt] 玩家来路解析失败，跳过:', playerRoadErr.message);
    }

    Logger.debug('[buildPrompt] V1 四段注入已废弃，跳过');

    // ── 皇极经世书 V2.0 六维上下文 ──
    let npcYaoProfile = null;
    let sceneYaoProfile = null;
    let chronicleContext = null;
    let sceneContext = null;
    let worldContext = null;
    let observationField = null;
    let playerFunnel = null;
    let assembledChroniclePrompt = '';
    let scenePromptText = '';
    let movementBead = null;
    // ★P2-D（P1 行5）：来路包（共享珠 metadata.journeyHandoff）——无 ⇒ null（不编/不落段）
    let journeyHandoff = null;
    let objectPrompts = [];
    let memoryContent = { core: '', long: '', short: '' };
    let chronicleV2Experiences = null;
    let sceneExperiences = null;
    let currentScene = null;
    let promptMeta = null;
    let scenePromptTokenCount = 0;

    try {
      const ChronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
      const PromptAssembler = require('./promptAssembler');
      const nayiaEng = require('./nayiaEngine');

      // ① currentDate（ARC-01：8 维）
      const currentDate = _buildPromptCurrentDateForI2(gameTime);

      // ② npcYaoProfile
      // ★TD-20260929-RESONANCE T-3=甲（单源取数）：本行 = **全仓唯一的 NPC 此刻卦象权威**
      //   （`YaoProfileBuilder.fromCharacter` ⇒ 此刻滑动卦 / charState.acquiredHexagram / getEffectiveHexagram）。
      //   下行 :687 的 `queryBead` 由**本对象包一层**得到，**不另造第二个 queryBead**、不另起一次查库。
      const charState = save?.data?.characterStates?.[character?._id?.toString()];
      const seasonAt = _seasonAtForI2(worldState?.gameTime, gameTime);
      npcYaoProfile = YaoProfileBuilder.fromCharacter(character, { charState, gameTime: seasonAt });

      // ③ sceneYaoProfile
      sceneYaoProfile = {
        sceneId: worldState?.currentLocation || '',
        hexagram: '',
        symbol: '',
        auraSignature: {}
      };

      let sceneHexName = '';
      let useDailyHexagram = false;

      const { Scene: SceneModel } = require('../models');
      currentScene = await SceneModel.findOne({ sceneId: worldState.currentLocation }).lean();
      // ★TD-20261026-S0A：六爻入叙事·生产侧探针
      //   ★只在"开关 on 或真有六观"时打（80/88 默认 off+无六观 ⇒ 不打，避免日志=对话轮次空转）
      {
        const _sv = Array.isArray(currentScene?.sixViews) ? currentScene.sixViews : [];
        const _nonEmpty = _sv.filter(v => v && String(v.description || '').trim());
        const _mode = currentScene?.sixViewPrompt === 'on' ? 'on' : 'off';
        if (_mode === 'on' || _nonEmpty.length > 0) {
          const _chars = _nonEmpty.reduce((n, v) => n + String(v.description || '').trim().length, 0);
          probe('场景-六爻-注入', `sceneId=${currentScene?.sceneId || worldState.currentLocation || ''} 开关=${_mode} 维数=${_nonEmpty.length} 字符=${_chars}`);
        }
      }
      if (currentScene?.hexagram?.name) {
        sceneHexName = currentScene.hexagram.name;
        sceneYaoProfile.hexagram = sceneHexName;
      } else {
        useDailyHexagram = true;
      }

      if (useDailyHexagram) {
        try {
          const celEng = require('./celestialEngine');
          const dailyResult = celEng.deriveDailyHexagram(currentDate);
          if (dailyResult) {
            sceneHexName = dailyResult.hexagramName || '';
            sceneYaoProfile.hexagram = sceneHexName;
            const upperSym = dailyResult.trigramPair?.upper?.symbol || '';
            const lowerSym = dailyResult.trigramPair?.lower?.symbol || '';
            sceneYaoProfile.symbol = upperSym + lowerSym;
            sceneYaoProfile.auraSignature = {
              element: dailyResult.element || '',
              qiField: dailyResult.qiField || ''
            };
          }
        } catch (e) {
          Logger.warn('[buildPrompt] sceneYaoProfile 日卦推导失败:', e.message);
        }
      }

      if (!useDailyHexagram && sceneHexName) {
        try {
          const hexResult = nayiaEng.deriveHexagram(sceneHexName);
          if (hexResult) {
            const upperSym = hexResult.trigrams?.upper?.symbol || '';
            const lowerSym = hexResult.trigrams?.lower?.symbol || '';
            sceneYaoProfile.symbol = upperSym + lowerSym;
            sceneYaoProfile.auraSignature = {
              // ★★TD-20261010-TPLSYNC-ELEM（`element` 取错键 · 2026-10-10 负责人裁「element bug 都要处理」）★
              //   旧值逐字留痕（判例 ④-22）：
              //     `element: hexResult.element || '',`
              //   病：`nayiaEngine.deriveHexagram` 的返回对象**没有顶层 `element` 键**（实读
              //     `nayiaEngine.js:354-361`：返回只有 `{hexagram, trigrams, lines, hostLine, guestLine,
              //     changedHexagram}`）⇒ 旧值恒 `undefined` ⇒ `|| ''` ⇒ `experienceContextBuilder.js:402`
              //     的 `[五行:…]` 段**恒空**（承 `docs/运志/TD-20261010-AURAREG_P2施工回执_小地道.md`
              //     §一-1.2-4 与 §七-停手①；本批实跑复现：`deriveHexagram('天泽履').element === undefined`）。
              //   改取 `trigrams.upper.element`（上卦五行）——依据三条（逐条可反核）：
              //     ① **真库实证**：`chronicle-v2` 里 `yaoProfile.wuxing.baseElement` 非空的 **162/162 颗**
              //        逐颗 == `deriveHexagram(卦名).trigrams.upper.element`（等于 lower 的 0 颗 · 两者都不等的
              //        0 颗）；判别例 `天水讼→金`（下卦坎=水）、`地风升→土`（下卦巽=木）、`天火同人→金`（下卦离=火）
              //        ⇒ 这是**已被写进库的既有口径**，不是本批新立的规矩。
              //     ② **同族正确写法**：`yaoProfileBuilder.js:206` 与同文件 `:424` 对**同一个** `deriveHexagram`
              //        返回值都取 `trigrams?.upper?.element`（★仓内**只有**这两处能产出非空 `baseElement`；
              //        `:129/:251/:301/:342` 四处同病取 `hexResult.element` ⇒ 那正是 88k 颗恒空的原因）。
              //     ③ **本调用点自证可取**：上方 `:521-522` 已分别读 `hexResult.trigrams?.upper?.symbol` /
              //        `.lower?.symbol` ⇒ `trigrams` 的形状在这一支里是已知可用的。
              //   ★未越界处置（登记·停手只报）：本字段经 `experienceContextBuilder.js:420/:743` 落成
              //     `xiangResonance` 的 `wuxing.baseElement`，而 `xiangResonance.js:87` 与
              //     `promptAssembler.js:1254` 把它当「**卦宫五行**」用 —— 上卦五行 ≠ 卦宫五行
              //     （如 `火地晋` 上卦离=火、卦宫乾宫=金）⇒ "要不要改取卦宫五行"属**契约面**，
              //     须先让 `deriveHexagram` 把内部算出的 `palaceElement`（`nayiaEngine.js:317-322`）**吐出来**，
              //     改动面出本批白名单 ⇒ **本批不动，只登记**。
              element: hexResult.trigrams?.upper?.element || '',
              hostLine: hexResult.hostLine ?? -1,
              guestLine: hexResult.guestLine ?? -1
            };
          }
        } catch (e) {
          Logger.warn('[buildPrompt] sceneYaoProfile nayiaEngine 推导失败:', e.message);
          if (currentScene?.hexagram?.symbol) {
            sceneYaoProfile.symbol = currentScene.hexagram.symbol;
          }
        }
      }

      // ── 六维上下文查询 ──
      chronicleContext = await ChronicleQueryEngineV2.queryContext({
        gameId: save.gameId,
        saveId: currentSaveId,
        sceneId: worldState.currentLocation,
        characterId: characterId,
        currentTime: {
          origin: gameTime.origin,
          epoch: gameTime.epoch,
          cycle: gameTime.cycle,
          era: gameTime.era,
          year: gameTime.year,
          month: gameTime.month,
          day: gameTime.day,
          hour: gameTime.hour
        }
      });

      // 场景视角
      try {
        sceneContext = await ChronicleQueryEngineV2.querySceneContext({
          gameId: save.gameId,
          saveId: currentSaveId,
          sceneId: worldState.currentLocation,
          currentTime: {
            year: gameTime.year,
            month: gameTime.month,
            day: gameTime.day,
            hour: gameTime.hour
          },
          // 2026-12-25 L-06 补功课：源头排除 tainted（含 recentDays 降级拼接前排除），下方 _filterClaimTaintedForPrompt 作双保险
          excludeTainted: true
        });
        // 2026-12-25 L-06 补功课（读口执行漏洞修复）：prompt 消费侧统一剔除声明审计 tainted 珠
        DialogueContextBuilder._filterClaimTaintedForPrompt(sceneContext);
        // TD-PRESENCE-20260822（雷定音：先得知道当前场景谁在，才能确定注入谁的数据）：
        // 在场过滤总闸——scene 模式下剔除不在场角色的角色珠（ownerType=character 且 ownerId∉presentIds），
        // 场景/玩家/世界珠保留（场景记得她，但她不出声）。single 模式不触发。
        if (options.mode === 'scene') {
          const { probe } = require('../utils/probeLogger');
          const presentIds = DialogueContextBuilder._presenceIds(options.presentCharacters);
          const dropped = {};
          for (const face of ['immediate', 'recentDays', 'monthLog', 'yearLog', 'essence', 'experiences']) {
            if (Array.isArray(sceneContext[face])) {
              const r = DialogueContextBuilder._filterBeadsByPresence(sceneContext[face], presentIds);
              sceneContext[face] = r.kept;
              if (r.dropped) dropped[face] = r.dropped;
            }
          }
          probe('在场-过滤', '面=场景志 sceneId=' + (worldState.currentLocation || '-') +
            ' 在场=' + presentIds.length + ' 剔除=' + (Object.keys(dropped).length ? JSON.stringify(dropped) : '0'));
          if (presentIds.length === 0) {
            probe('在场-空场景', 'saveId=' + (currentSaveId || '-') + ' sceneId=' + (worldState.currentLocation || '-') +
              ' 场景无人在场，角色珠全剥，仅场景/世界材料注入');
          }
        }
        Logger.info('[buildPrompt] 场景视角六维上下文查询成功:',
          `immediate=${sceneContext.immediate?.length || 0}, ` +
          `recentDays=${sceneContext.recentDays?.length || 0}, ` +
          `monthLog=${sceneContext.monthLog?.length || 0}`
        );
      } catch (sceneCtxError) {
        Logger.warn('[buildPrompt] 场景视角上下文查询失败，跳过:', {
          gameId: save.gameId,
          saveId: currentSaveId,
          sceneId: worldState.currentLocation,
          currentTime: gameTime,
          error: sceneCtxError.message
        });
      }

      // 世界视角
      try {
        worldContext = await ChronicleQueryEngineV2.queryWorldContext({
          gameId: save.gameId,
          saveId: currentSaveId,
          currentTime: {
            year: gameTime.year,
            month: gameTime.month,
            day: gameTime.day,
            hour: gameTime.hour
          }
        });
        Logger.info('[buildPrompt] 世界视角六维上下文查询成功:',
          `immediate=${worldContext.immediate?.count || 0}, ` +
          `celestialChanges=${worldContext.celestial?.changeCount || 0}, ` +
          `trends=${worldContext.trends?.dominantHexagram || '无'}`
        );
      } catch (worldCtxError) {
        Logger.warn('[buildPrompt] 世界视角上下文查询失败，跳过:', {
          gameId: save.gameId,
          saveId: currentSaveId,
          currentTime: gameTime,
          error: worldCtxError.message
        });
      }

      // 观法场域
      // BUG-2026-0721-GETEFFECTIVEHEXAGRAM-SCOPE: getEffectiveHexagram 的 require 在 build() 作用域内，
      // 本方法（_buildSaveContext）中未定义，触发 ReferenceError 导致整个六维上下文注入块被跳过
      const { getEffectiveHexagram } = require('./dialoguePromptBuilder');
      if (getEffectiveHexagram(userCharacter) && currentScene) {
        try {
          const ObservationFieldService = require('./observationFieldService');
          observationField = await ObservationFieldService.calculateFullField({
            userCharacter,
            scene: currentScene,
            npc: character,
            gameTime: gameTime || save.currentTime || save.data?.currentTime,
            includeMoment: false
          });
          Logger.info('[buildPrompt] 观法场域计算成功:', observationField?.playerHexagram?.name || '无');
        } catch (fieldErr) {
          Logger.warn('[buildPrompt] 场域计算失败，降级为空:', fieldErr.message);
        }
      }
      if (observationField && chronicleContext) {
        chronicleContext.observationField = observationField;
        // GW-021（2026-08-19 雷定音）：玩家观法段标签用自定义角色名（如「荒逆的观法」），
        // 不再统一叫「你的 xx」——第二人称在多人叙事里易混淆 AI 判断
        chronicleContext.playerName = userCharacter?.name || null;
      }

      // 玩家视角漏斗
      try {
        const ExperienceContextBuilder = require('./experienceContextBuilder');
        const playerSceneContext = {
          sceneId: worldState.currentLocation || '',
          sceneName: locationName,
          description: scene?.description || '',
          atmosphere: atmosphere,
          historicalAura: scene?.historicalAura || null,
          currentDate: gameTime,
          hour: gameTime.hour
        };
        const playerYaoProfile = save.data?.userCharacter?.yaoProfile || null;
        playerFunnel = await ExperienceContextBuilder.buildForPlayer(
          currentSaveId,
          playerSceneContext,
          message,
          userId,
          save.gameId,
          playerYaoProfile
        );
        Logger.info('[buildPrompt] 玩家视角漏斗:',
          `精确${playerFunnel.sources.exact.length}条 / ` +
          `场域${playerFunnel.sources.aura.length}条 / ` +
          `模式${playerFunnel.playerExperiences.patternsDetected}个 / ` +
          `象数${playerFunnel.sources.xiang.length}条`
        );
      } catch (playerFunnelErr) {
        Logger.warn('[buildPrompt] 玩家视角漏斗构建失败，跳过:', playerFunnelErr.message);
      }

      // PromptAssembler 组装
      if (chronicleContext) {
        // ★TD-20260929-RESONANCE T-2=甲 / T-3=甲（调用点显式传参 · 单源取数）：
        //   闸② `includeResonance` 与闸③ `queryBead` **只在此处显式传入**（`promptAssembler` 侧缺省仍为 false，
        //   不改成"默认开"⇒ 未来新增调用者不会无预期开闸）。
        //   `queryBead` 的权威 = 上方 `:472` 那一个 `npcYaoProfile`（NPC 此刻卦象），
        //   包成 `{ yaoProfile }` 以喂 `xiangResonance.normalizeYaoProfile`（它读 `bead.yaoProfile.hexagram`）；
        //   `spacetime` 复用手上已有的 `currentDate`（`xiangResonance:439` 的 FadeMem 回忆锚读它）。
        //   ★不传 `_id` ⇒ `excludeBeadId` 为 undefined：`queryBead` 是**由活体卦象包出的合成查询珠**、
        //     其 `_id` 不可能出现在库里，自排除语义不适用（不是"漏了一个参数"）。
        //   ★另一点名的调用点 `backend/routes/chronicle.js:210`（只读预览）**本次不开闸**：该作用域内
        //     没有 NPC 此刻卦象权威（只有 `context` 六维珠数组），若在彼处构造必然另造第二个 queryBead
        //     或另起一次角色查库 ⇒ 违 T-3 单源。已登记回执（需另批：让 `queryContext` 一并返回权威卦象）。
        const assembledPrompt = await PromptAssembler.assemble(chronicleContext, {
          npcName: character?.name || '',
          sceneName: locationName,
          playerFunnel: playerFunnel || null,
          totalBudget: tokenBudget || PromptAssembler.DEFAULT_TOKEN_BUDGET,
          currentDate,
          npcYaoProfile,
          sceneYaoProfile,
          worldContext,
          sceneType: currentScene?.type || 'DEFAULT',
          includeResonance: true,
          queryBead: { yaoProfile: npcYaoProfile, spacetime: currentDate }
        });

        if (assembledPrompt.promptText) {
          assembledChroniclePrompt = assembledPrompt.promptText;
          Logger.info('[buildPrompt] Chronicle V2.0 六维上下文注入成功, tokens:', assembledPrompt.tokenCount);
        }

        promptMeta = {
          totalBudget: assembledPrompt._meta?.totalBudget,
          tokenCount: assembledPrompt.tokenCount,
          truncatedSections: assembledPrompt._meta?.truncatedSections || []
        };

        if (assembledPrompt.sections?.world?.text) {
          Logger.info(`[天下大势] 段落已注入，长度: ${assembledPrompt.sections.world.text.length}`);
        } else {
          Logger.info('[天下大势] 段落为空，未注入');
        }
      }

      // 场景视角 Prompt
      if (sceneContext) {
        const scenePrompt = PromptAssembler.assembleScenePerspectiveV2(
          sceneContext,
          locationName,
          Math.floor((tokenBudget || PromptAssembler.DEFAULT_TOKEN_BUDGET) * 0.25)
        );
        if (scenePrompt) {
          scenePromptText = scenePrompt;
          scenePromptTokenCount = PromptAssembler._estimateTokens(scenePrompt);
          Logger.info('[buildPrompt] 场景视角 Prompt 注入成功');
        }
      }

      // ★★F-6（M3·2026-10-25）·【往程】—— 把"更早的程"接在旧事段（scenePromptText）之后。
      //   选点理由：dialoguePromptBuilder / promptAssembler 均为**同步渲染**，且 assemble 的 context 不含
      //   saveId/sceneId ⇒ 无法"每轮一次读"；本文件正是给对话 prompt 供 scenePromptText（【<场景>的往事】）
      //   的**异步装配点**，在这里读一次账本、失败整段不出现、不阻塞对话。
      //   去重：与【上一程】同 journeyId 的跳过（excludeJourneyId）。
      try {
        const NarrativeLedger = require('./narrativeLedger');
        const recallJourneys = await NarrativeLedger.readJourneysForScene({
          saveId: currentSaveId,
          sceneId: (worldState && worldState.currentLocation) || '',
          limit: 3
        });
        let lastJourneyId = null;
        try {
          const lastJ = await NarrativeLedger.readLastJourney({ saveId: currentSaveId });
          lastJourneyId = lastJ && lastJ.journeyId;
        } catch (_) { lastJourneyId = null; }
        scenePromptText = NarrativeLedger.appendRecallSection(scenePromptText, recallJourneys, { excludeJourneyId: lastJourneyId });
        scenePromptTokenCount = PromptAssembler._estimateTokens(scenePromptText);
        if (scenePromptText && scenePromptText.indexOf('【往程】') >= 0) {
          Logger.info('[buildPrompt] 往程召回段已注入');
        }
      } catch (e) {
        Logger.warn('[buildPrompt] 往程召回失败（整段不出现，不阻塞对话）:', e.message);
      }

      // 移动辰珠
      try {
        const DialogueService = require('./dialogueService');
        // ★★P2-D（P1 行11/K-10）：玩家 prompt **只读玩家珠**（A0 后共享珠/角色珠不得被读成"你刚完成一段移动"）
        movementBead = await DialogueService.getRecentMovementBead(
          save.gameId,
          currentSaveId,
          worldState.currentLocation,
          { ownerType: 'player', ownerId: userId, layer: 1 }
        );
        if (!movementBead) {
          Logger.info('[移动辰珠] 未找到最近移动辰珠，跳过注入');
        } else {
          // ★P2-D（P1 行5）：两跳取来路包（玩家珠 → 共享珠 → journeyHandoff）；无 ⇒ null
          journeyHandoff = await DialogueService.getJourneyHandoff({
            gameId: save.gameId,
            saveId: currentSaveId,
            movementBead
          });
          // ★PR-05（2026-10-22）：【同行来路】只下一轮。
          //   病：到达后的同一条来路行在连续对话轮次反复注入（14:37:50/14:38:32 同句两次）。
          //   修：本场**存在 open 对话珠** ⇒ 来路包已过「刚抵达的第一轮」⇒ 不再注入；
          //   不按 roundCount 判（对话珠在 AI 之后才写，第二轮 prompt 时仍 0，P3 实测）；
          //   保留 handoff 数据本身（不删珠），只控制渲染输入；新对话开珠前自然恢复。
          if (journeyHandoff) {
            try {
              const openDialogue = await ChronicleV2.findOne({
                gameId: save.gameId,
                saveId: currentSaveId,
                ownerType: 'scene',
                eventType: 'dialogue',
                'vrc.dialogue_meta.phase': 'open'
              }).select('vrc.dialogue_meta.roundCount').lean();
              const round = Number(openDialogue?.vrc?.dialogue_meta?.roundCount || 0);
              if (this._shouldSuppressJourneyHandoff(openDialogue)) {
                journeyHandoff = null;
                try {
                  const { probe } = require('../utils/probeLogger');
                  probe('同行来路-时效门', `档=${String(currentSaveId).slice(-8)} 场轮次=${round} 丢弃=是`);
                } catch (_) { /* 埋点静默 */ }
              }
            } catch (handoffGateErr) {
              Logger.warn('[buildPrompt] 同行来路时效门查询失败（保留注入·不阻断）:', handoffGateErr.message);
            }
          }
        }
      } catch (movementErr) {
        Logger.warn('[buildPrompt] 移动辰珠注入失败，跳过:', movementErr.message);
      }

      // GW-013 工序4/消费暗卫：预热场景展示名缓存——promptAssembler._formatBeadSummary
      // 与 movementBeadService.formatMovementBeadContent 为同步消费（resolveSync），此处统一 warm
      try {
        const SceneNameResolver = require('./sceneNameResolver');
        const sceneIds = [];
        for (const b of [...(chronicleContext?.immediate || []), ...(chronicleContext?.recentDays || []),
                         ...(sceneContext?.immediate || []), ...(sceneContext?.recentDays || [])]) {
          if (b?.spacetime?.sceneId) sceneIds.push(b.spacetime.sceneId);
        }
        if (movementBead?.movementMeta) {
          if (movementBead.movementMeta.startScene) sceneIds.push(movementBead.movementMeta.startScene);
          if (movementBead.movementMeta.endScene) sceneIds.push(movementBead.movementMeta.endScene);
        }
        // ★P2-D：来路包的 from/to（渲染器只读 handoff 里已存的展示名；这里 warm 是兜底）
        if (journeyHandoff) {
          if (journeyHandoff.fromScene) sceneIds.push(journeyHandoff.fromScene);
          if (journeyHandoff.toScene) sceneIds.push(journeyHandoff.toScene);
        }
        if (sceneIds.length) await SceneNameResolver.warm(save.gameId, sceneIds);
      } catch (warmErr) {
        Logger.warn('[buildPrompt] 场景展示名预热失败（不阻断）:', warmErr.message);
      }
    } catch (v2Error) {
      Logger.warn('[buildPrompt] Chronicle V2.0 六维上下文注入失败，跳过:', v2Error.message);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ── 应物视角六维上下文 ──
    // ★★TD-20261108-YINGWU-Y4a 件①（A0 取数门·三层判据·Q5 承载者场景）+ 件②（A1 来历入段·layer≥5）
    //   ★**两件同批绑死**（令 §一/§二 + 侦察档 R8）：只开取数不接来历 ⇒ 产出"只有【象】一行的
    //     **空壳段**"，比不开更坏 ⇒ 本块内两者一起交付，缺一即停手（令明文）。
    //   改前（恒闭）：`find({ gameId, currentSceneId: worldState.currentLocation, isVisible: true })`
    //     —— 物侧 `currentSceneId` 真库全 `""`（且模型已标 DEPRECATED），玩家侧是**场景 slug**
    //     ⇒ 两键比的不是同一种东西 ⇒ 候选恒 0，段从不出现（侦察 D-12 / 消费暗卫 §1.1）。
    //   取数判据**唯一入口** = `_selectRecallObjects`（静态·锚可直打·测试不重写第二份判据）；
    //   来历行**唯一入口** = `_buildObjectOriginLine`（≤40 字硬截断·无珠不打空行·针记 0）。
    // ══════════════════════════════════════════════════════════════════════════
    try {
      const ChronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
      const PromptAssembler = require('./promptAssembler');

      const visibleObjectsForRecall = await DialogueContextBuilder._selectRecallObjects({
        gameId: save.gameId || gameId,
        saveId: currentSaveId,
        worldState,
        presentCharacters: options.presentCharacters,
        objectInstances: save.data && save.data.objectInstances
      });

      if (visibleObjectsForRecall && visibleObjectsForRecall.length > 0) {
        for (const obj of visibleObjectsForRecall) {
          try {
            // ★#61（雷 2026-11-13：链 A 整卡 kind 合并·甲案）——
            //   载体档（carrier）只承载六态/位置/归属/L1–L4；【象】/【之名】/【来历】属 **kind 档**。
            //   ⇒ 展示与 fame 用 kind 合并视图；queryObjectContext（六维）仍按 **carrier objectId** 读。
            const displayObj = await DialogueContextBuilder._resolveKindMergedObject({
              gameId: save.gameId || gameId, obj
            });

            const objectCtx = await ChronicleQueryEngineV2.queryObjectContext({
              gameId: save.gameId,
              saveId: currentSaveId,
              objectId: obj.objectId,
              currentTime: {
                year: gameTime.year,
                month: gameTime.month,
                day: gameTime.day,
                hour: gameTime.hour
              }
            });

            let objectPrompt = PromptAssembler.assembleObjectPerspective(
              objectCtx,
              {
                name: displayObj.name || '此物',
                hexagram: displayObj.congenital?.hexagram?.name || displayObj.congenital?.hexagram || '',
                element: displayObj.congenital?.element || ''
              },
              80
            );

            // ★件②（A1）：来历行——**六维只查 L1~L4**（`queryObjectContext` 无 layer≥5 谓词），
            //   而应物来历珠在 L5+（模板层 152 颗 / 档内同量）⇒ 这里旁路取一层，压在【象】段之后。
            //   ★不改 `queryObjectContext` 既有六维查询（令 §二）；**无珠 ⇒ 不打空行**。
            const originLine = await DialogueContextBuilder._buildObjectOriginLine({
              gameId: save.gameId || gameId,
              saveId: currentSaveId,
              objectId: obj.objectId
            });
            if (objectPrompt && originLine) objectPrompt = objectPrompt + '\n' + originLine;

            // ★Y-4c【物之名】：fameScope=起点（作者声明的初始闻名域）⇒ 在 [来历] 之后压一行；
            //   · world 免传播闸；faction 按成员；private 仅持主；无 fameScope 不落行（不臆造）。
            //   · 语义：六态「名」是进程（照见多了才名），本字段是起点；不见其物而闻其名 = 闻名（≠isVisible）。
            try {
              const ObjectFameService = require('./objectFameService');
              const presentIdsForFame = DialogueContextBuilder._presenceIds
                ? DialogueContextBuilder._presenceIds(options.presentCharacters)
                : [];
              const instForFame = save && save.data && save.data.objectInstances
                ? save.data.objectInstances[obj.objectId]
                : null;
              const fameLine = await ObjectFameService.resolveObjectFameLine({
                gameId: save.gameId || gameId,
                saveId: currentSaveId,
                object: displayObj,
                presentCharacterIds: presentIdsForFame,
                instance: instForFame,
                worldState   // ★N-3：传播态判定需要玩家场景与当前时刻（大势收录/钦定过传播闸）
              });
              if (objectPrompt && fameLine) objectPrompt = objectPrompt + '\n' + fameLine;
            } catch (fameErr) {
              Logger.warn('[buildPrompt] 应物【之名】行构建失败（跳过·不阻塞）:', fameErr.message);
            }

            if (objectPrompt) {
              objectPrompts.push({
                title: '【皇极经世书·应物志 · ' + (displayObj.name || '此物') + '】',
                content: objectPrompt
              });
            }
          } catch (singleObjErr) {
            Logger.warn('[buildPrompt] 单个应物视角注入失败:', obj.objectId, singleObjErr.message);
          }
        }
        Logger.info('[buildPrompt] 应物视角注入完成:', visibleObjectsForRecall.map(o => o.name).join('、'));
      }
    } catch (objRecallErr) {
      Logger.warn('[buildPrompt] 应物视角六维上下文注入失败，跳过:', objRecallErr.message);
    }

    // ── ChronicleV2 记忆查询 ──
    try {
      const ChronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
      const ctx = await ChronicleQueryEngineV2.queryContext({
        gameId,
        saveId,
        characterId: character?._id?.toString() || characterId,
        currentTime: gameTime
      });

      // TD-PRESENCE-20260822：在场过滤总闸——scene 模式下 memoryContent 四面剔除不在场角色珠。
      // 空在场时 characterId 为空导致 queryContext 不做 ownerId 锚定（全角色珠召回=断层③），在此收口。
      if (options.mode === 'scene') {
        const { probe } = require('../utils/probeLogger');
        const presentIds = DialogueContextBuilder._presenceIds(options.presentCharacters);
        const dropped = {};
        for (const face of ['immediate', 'recentDays', 'monthLog', 'essence']) {
          if (Array.isArray(ctx[face])) {
            const r = DialogueContextBuilder._filterBeadsByPresence(ctx[face], presentIds);
            ctx[face] = r.kept;
            if (r.dropped) dropped[face] = r.dropped;
          }
        }
        if (Object.keys(dropped).length) {
          probe('在场-过滤', '面=记忆 在场=' + presentIds.length + ' 剔除=' + JSON.stringify(dropped));
        }
      }

      memoryContent = {
        timeline: ctx.timelineArchive || '',
        core: ctx.essence?.map(e => e.summary).slice(0, 5).join('\n') || '',
        long: [
          ctx.recentDays?.map(d => d.summary).slice(0, 5).join('\n'),
          ctx.monthLog?.map(m => m.summary).slice(0, 3).join('\n')
        ].filter(Boolean).join('\n'),
        short: ctx.immediate?.map(i => i.summary).slice(0, 3).join('\n') || ''
      };
      Logger.info('[buildPrompt] ChronicleV2 记忆内容 - core:', memoryContent.core?.length || 0, 'long:', memoryContent.long?.length || 0, 'short:', memoryContent.short?.length || 0);
    } catch (chronicleErr) {
      Logger.warn('[buildPrompt] ChronicleV2 记忆查询失败:', chronicleErr.message);
    }

    // ── 原始对话召回（DC-01 Phase 2）──
    // TD-P39P2（2026-08-12 雷定音）：raw 段降级为「仅当前场景当前对话的现场材料」——
    // 传入 sceneId 即生效场景过滤 + 轮数钳制 ≤3（跨场景记忆一律走角色珠，28 号原则一）
    // ★★A-16（2026-10-21 真机）：同场景**旧**对话的 Dialogue 原文不得冒充当前对话。
    //   raw 段必须按「当前场景最近一颗对话珠的 createdAt」裁切；最近对话珠超过 6h 视为
    //   没有当前会话 ⇒ 不注入 raw（宁缺勿串）；2min 余量覆盖“先写 Dialogue、后写珠”的时序。
    let rawDialogue = [];
    let rawSince = null;
    try {
      const { ChronicleV2 } = require('../models');
      const currentScene = worldState?.currentLocation || null;
      if (currentScene) {
        const cur = await ChronicleV2.findOne({
          gameId,
          saveId,
          ownerType: 'scene',
          eventType: 'dialogue',
          'spacetime.sceneId': currentScene
        }).sort({ createdAt: -1 }).select('createdAt').lean();
        if (cur?.createdAt) {
          const ageMs = Date.now() - new Date(cur.createdAt).getTime();
          if (ageMs >= 0 && ageMs <= 6 * 60 * 60 * 1000) {
            rawSince = new Date(new Date(cur.createdAt).getTime() - 2 * 60 * 1000);
          }
        }
      }
    } catch (rawSinceErr) {
      Logger.warn('[buildPrompt] raw 当前会话裁切失败（本轮不注入 raw）:', rawSinceErr.message);
    }
    try {
      if (rawSince) {
        rawDialogue = await this._queryRawDialogue({
          saveId,
          characterId: character?._id?.toString?.() || characterId,
          mode: options.mode || 'single',
          contextRounds: options.contextRounds || 1,
          presentCharacters: options.presentCharacters || [],
          sceneId: worldState?.currentLocation || null,
          since: rawSince
        });
      } else {
        Logger.info('[buildPrompt] 原始对话召回: 0 轮（无当前会话近 6h 对话珠，不注入旧 raw）');
      }
      Logger.info('[buildPrompt] 原始对话召回:', rawDialogue.length, '轮', 'since=', rawSince ? rawSince.toISOString() : '-');
    } catch (rawDialogueErr) {
      Logger.warn('[buildPrompt] 原始对话召回失败，跳过:', rawDialogueErr.message);
    }

    // ── 三层漏斗经历召回 ──
    try {
      const ExperienceContextBuilder = require('./experienceContextBuilder');
      const sceneContextForBuild = {
        sceneId: worldState.currentLocation || '',
        sceneName: locationName,
        description: scene?.description || '',
        atmosphere: atmosphere,
        historicalAura: scene?.historicalAura || null,
        currentDate: gameTime,
        hour: gameTime.hour
      };

      chronicleV2Experiences = await ExperienceContextBuilder.build(
        characterId,
        sceneContextForBuild,
        message,
        userId,
        save.gameId,
        currentSaveId,
        sceneYaoProfile
      );

      Logger.info('[buildPrompt] 象场感应:',
        `精确${chronicleV2Experiences.sources.exact.length}条 / ` +
        `象${chronicleV2Experiences.sources.aura.length}条 / ` +
        `兜底${chronicleV2Experiences.sources.fallback.length}条`
      );
    } catch (expError) {
      Logger.warn('[buildPrompt] 经历召回失败，跳过:', expError.message);
    }

    // ── 场景经历三层漏斗召回 ──
    try {
      const ExperienceContextBuilder = require('./experienceContextBuilder');
      const sceneCtxForBuild = {
        sceneId: worldState.currentLocation || '',
        sceneName: locationName,
        description: scene?.description || '',
        atmosphere: atmosphere,
        historicalAura: scene?.historicalAura || null,
        currentDate: gameTime,
        hour: gameTime.hour,
        sceneYaoProfile
      };

      sceneExperiences = await ExperienceContextBuilder.buildForScene(
        worldState.currentLocation,
        sceneCtxForBuild,
        message,
        userId,
        save.gameId,
        currentSaveId
      );

      // TD-PRESENCE-20260822：场景经历双保险——buildForScene 查询层已限定 ownerType='scene'，
      // 此处同闸兜底：若上游召回口径日后变化，不在场角色的角色珠仍不会越闸注入。
      if (options.mode === 'scene' && sceneExperiences && Array.isArray(sceneExperiences.experiences)) {
        const presentIds = DialogueContextBuilder._presenceIds(options.presentCharacters);
        const r = DialogueContextBuilder._filterBeadsByPresence(sceneExperiences.experiences, presentIds);
        sceneExperiences.experiences = r.kept;
      }

      Logger.info('[buildPrompt] 场景象场感应:',
        `精确${sceneExperiences.sources.exact.length}条 / ` +
        `象${sceneExperiences.sources.aura.length}条 / ` +
        `兜底${sceneExperiences.sources.fallback.length}条`
      );
    } catch (sceneExpError) {
      Logger.warn('[buildPrompt] 场景经历召回失败，跳过:', sceneExpError.message);
    }

    // 空间共位计算
    let proximityInfo = { proximity: 'distant', playerLocation: worldState?.currentLocation, npcLocation: null };
    try {
      proximityInfo = await this._computeProximity({
        characterId: character?._id?.toString?.() || characterId,
        saveId,
        gameId,
        gameTime,
        worldState
      });
    } catch (err) {
      Logger.warn('[buildPrompt] 空间共位计算失败:', err.message);
    }

    // 读取存档级关系标签（去数值化输入）
    // GW-014 方案 D：flags 为开放词表对象 {flagName: count}，统一走规整助手取键名
    let relationshipFlags = [];
    // TD-YAOCHAIN-P0（2026-08-20 雷定音）：fromYao/toYao 读者迁移——存档级 yaoHistory 末条透出，
    // Prompt 段14 不再读 deprecated character.acquired.trajectory（死链），改读 saveContext.charYaoLastChange
    let charYaoLastChange = null;
    // TD-YAOCHAIN-P3（2026-08-21）：houtian 形相层透出——段14 比例行消费（只注当前偏移+最近改写）
    let charHoutian = null;
    try {
      const SaveStateService = require('./saveStateService');
      const state = await SaveStateService.getCharacterState(saveId, characterId);
      relationshipFlags = SaveStateService.extractFlagNames(state?.relationshipFlags);
      const hist = state?.yaoHistory;
      charYaoLastChange = DialogueContextBuilder._pickLastRealYaoChange(hist);
      charHoutian = state?.houtian || null;
    } catch (err) {
      Logger.warn('[buildPrompt] 关系标签读取失败:', err.message);
    }

    // 统一解包 worldContext 中的包装格式，避免下游 VRC/PromptAssembler 出现兼容判断
    if (worldContext) {
      if (worldContext.recentDays && Array.isArray(worldContext.recentDays.data)) {
        worldContext.recentDays = worldContext.recentDays.data;
      }
      if (worldContext.experiences && Array.isArray(worldContext.experiences.data)) {
        worldContext.experiences = worldContext.experiences.data;
      }
    }

    // ── ★TD-20260926-COGGATE（N-1 认知闸·称呼闸）：在场/当前角色认知表**预算** ──────────
    //   `DialoguePromptBuilder.build` 是**同步**纯拼接 ⇒ 判定必须在本异步层预计算（令 §八.2 图纸第一前提），
    //   认知表 `{characterId → state}`（Map）挂进 saveContext 新键 `cognitionByCharId`，渲染面只读表拼行。
    //   批量形 `getCognitionStates`：玩家解析只跑一次·N 角色共享（照本文件「一场一次」先例）。
    //   缺省诚实：无玩家指针/判定失败 ⇒ null ⇒ 渲染面零注记（与无档同构·合法终态）。
    //   覆盖面对象：scene=在场全员（_presenceIds 归一）；single=当前角色一人。
    let cognitionByCharId = null;
    try {
      const AcquaintanceService = require('./acquaintanceService');
      const cogIds = options.mode === 'scene'
        ? DialogueContextBuilder._presenceIds(options.presentCharacters)
        : [character?._id?.toString?.() || characterId].filter(Boolean);
      if (cogIds.length) {
        cognitionByCharId = await AcquaintanceService.getCognitionStates({
          gameId: gameId || save.gameId,
          saveId: currentSaveId,
          characterIds: cogIds
        });
      }
    } catch (cogErr) {
      Logger.warn('[buildPrompt] 认知闸判定失败（降级不注入·不阻塞主链）:', cogErr.message);
      cognitionByCharId = null;
    }

    // ── ★TD-20261003-NAMEECONOMY（N-4 乙闸·玩家闻名判定·两链共此预算面）──────────
    //   getPlayerRenown：renown 珠含玩家 UC（N-2 ②c 同型判据·三锚）+ N-3 传播闸（renown 珠关联势力总坛）。
    //   standard 链挂 saveContext.playerRenown（builder 渲染面只读拼行）；导演链经 SharedContextBuilder
    //   `playerRenown` 透出随 writeScript 下发。缺省诚实：null ⇒ 渲染面零注记（与无档同构）。
    //   探针 `玩家闻名-注入`（档尾 6 位·renown=Y/N/null·arrival=Y/N/-·恒打含 0·两链各一次构建各打一根）。
    let playerRenown = null;
    try {
      if (currentSaveId) {
        const AcquaintanceService = require('./acquaintanceService');
        playerRenown = await AcquaintanceService.getPlayerRenown({
          gameId: gameId || save.gameId,
          saveId: currentSaveId
        });
        try {
          require('../utils/probeLogger').probe('玩家闻名-注入',
            `档=${String(currentSaveId).slice(-6)} 链=ctx(standard/导演共源) renown=${playerRenown ? (playerRenown.renown ? 'Y' : 'N') : 'null'} arrival=${playerRenown && playerRenown.renown ? (playerRenown.arrived ? 'Y' : 'N') : '-'}`);
        } catch (_) { /* 埋点静默 */ }
      }
    } catch (prErr) {
      Logger.warn('[buildPrompt] 玩家闻名判定失败（降级不注入·不阻塞主链）:', prErr.message);
      playerRenown = null;
    }

    // ★N-5 属地此刻态（2026-10-02·雷排批）：当前场景所属势力（factionOwnershipCache）
    //   ⇒ saveContext.territory → Prompt「属地：此处为XX辖地」行。
    let territory = null;
    if (currentScene?.factionOwnershipCache?.factionId) {
      try {
        const Faction = require('../models').Faction;
        const fac = await Faction.findById(currentScene.factionOwnershipCache.factionId).select('name').lean();
        if (fac) {
          territory = { factionId: String(currentScene.factionOwnershipCache.factionId), factionName: fac.name || '' };
          try { require('../utils/probeLogger').probe('属地-注入', `场景=${currentScene.sceneName || currentScene.sceneId} 势力=${fac.name}`); } catch (_) {}
        }
      } catch (_) { /* 属地判定失败不阻塞 */ }
    }

    return {
      save,
      currentSaveId,
      worldState,
      gameTime,
      calendar,
      timeDisplay,
      locationName,
      atmosphere,
      scene,
      currentScene,
      territory,
      celestial,
      momentHexagram,
      visibleObjects,
      baziLines,
      playerBaziLines,
      playerRelationLines,   // PC-3：玩家关系网行（【玩家关系】段·两链共用渲染）
      playerRoadLines,       // PG2 P2-5：玩家角色来路行（【玩家的来路】段·两链共用渲染）
      relationshipRecentLines,   // ★RELATION-B：关系近事行（【关系近事】段·两链共用渲染）
      relationshipRecentCount,   // 珠数（探针用；不渲染）
      // ★BATCHC1：序章既定事实（【序章既定事实】段·两链共用渲染）——空串=门槛未过/缺源（段不落）
      //   ★TD-20261016-OPENING-ARCH（丙案）：**保留** `prologueRecapText`（向后兼容·哨点依赖），
      //     并**新增** `openingFacts[]`（逐条：{id,title,text,source}）供渲染器逐段渲染。
      prologueRecapText,
      prologueRecapSource,
      openingFacts,
      npcYaoProfile,
      sceneYaoProfile,
      chronicleContext,
      sceneContext,
      worldContext,
      observationField,
      playerFunnel,
      assembledChroniclePrompt,
      scenePromptText,
      movementBead,
      // ★P2-D（P1 行5）：来路包（共享珠 metadata.journeyHandoff）——渲染器 `movementRoad` 的数据源；
      //   无 ⇒ null（段不落）。
      journeyHandoff,
      objectPrompts,
      memoryContent,
      rawDialogue,
      promptMeta,
      scenePromptTokenCount,
      chronicleV2Experiences,
      sceneExperiences,
      proximity: proximityInfo.proximity,
      playerLocation: proximityInfo.playerLocation,
      npcLocation: proximityInfo.npcLocation,
      relationshipFlags,
      charYaoLastChange,   // TD-YAOCHAIN-P0：存档级最近变爻透出（段14 消费）
      charHoutian,          // TD-YAOCHAIN-P3：houtian 形相层透出（段14 比例行）
      cognitionByCharId,   // ★TD-20260926-COGGATE：认知表 Map<characterId,state>（认知闸·渲染面只读表拼行）
      playerRenown         // ★TD-20261003-NAMEECONOMY（N-4 乙闸）：玩家闻名 {renown,arrived}|null（渲染面只读注记）
    };
  }

  /**
   * DC-01 Phase 2: 从 Dialogues 表召回最近 contextRounds 轮原始对话。
   *
   * @param {Object} options
   * @param {string} options.saveId - 存档 ID（必填）
   * @param {string|null} options.characterId - 单角色模式下的角色 ID
   * @param {string} options.mode - 'single' | 'scene'
   * @param {number} options.contextRounds - 召回轮数
   * @param {Array<string>} options.presentCharacters - 当前场景在场角色 ID 列表
   * @returns {Array<Object>} 按 createdAt 升序排列的对话回合（最旧在前）
   */
  static async _queryRawDialogue({ saveId, characterId = null, mode = 'single', contextRounds = 1, presentCharacters = [], sceneId = null, since = null }) {
    if (!saveId || contextRounds <= 0) return [];

    const { Dialogue } = require('../models');
    const query = { saveId };
    // ★A-16：只取当前会话起点之后的 Dialogue 原文；旧会话（同场景更早）不冒充当前对话。
    if (since) query.createdAt = { $gte: since };

    // TD-P39P2 raw 段降级（2026-08-12 雷定音）+ 2026-08-24 放宽×2（雷定音：轮数太保守，再放宽）：
    // ① 场景过滤：仅当前场景的对话（存量无 sceneId 数据天然排除，跨场景姿态不注入）
    // ② 轮数钳制：3（TD-P39P2 防膨胀）→12（08-24 首放）→**50（08-24 再放——用户 contextRounds 全效，
    //    仅防极端值失控；tokenBudget 硬预算兜底，context-trace 记录实际值）**。
    let effectiveRounds = contextRounds;
    if (sceneId) {
      query.sceneId = sceneId;
      effectiveRounds = Math.min(contextRounds, 50);
    }

    // 单角色模式：优先召回与该角色直接相关的对话
    if (mode === 'single' && characterId) {
      query.$or = [
        { characterId },
        { participants: characterId }
      ];
    }

    // scene 模式：按在场角色过滤，避免返回全存档无关对话
    // TD-PRESENCE-20260822：scene+无人在场 → 现场材料召回为空（先得知道谁在，才能注入谁的数据）。
    // 此前守卫要求 length>0，空在场时角色过滤静默失效=断层②（同场景所有角色历史全量召回）。
    if (mode === 'scene' && presentCharacters.length === 0) {
      return [];
    }
    if (mode === 'scene') {
      query.$or = [
        { characterId: { $in: presentCharacters } },
        { participants: { $in: presentCharacters } }
      ];
    }

    const rounds = await Dialogue.find(query, {
      _id: 1,
      userMessage: 1,
      aiResponse: 1,
      characterId: 1,
      participants: 1,
      clientMessageId: 1,
      createdAt: 1
    })
      .sort({ createdAt: -1 })
      .limit(effectiveRounds)
      .lean();

    // 反转顺序：按时间升序排列，最旧在前，与 prompt 阅读顺序一致
    // 2026-08-24 上下文追踪（context-trace.log）：rawDialogue 实际生效轮数——请求值 vs 钳制后
    try {
      const { trace } = require('../utils/contextTrace');
      trace(`rawDialogue 实际=${rounds.length} 轮 (请求 contextRounds=${contextRounds}, 钳制后=${effectiveRounds}, 场景过滤=${!!sceneId})`);
    } catch (_) { /* 追踪静默 */ }
    return rounds.reverse();
  }

  /**
   * TD-PRESENCE-20260822：在场角色 ID 归一——元素可能是角色对象（_getPresentCharacters 返回）或 ID 字符串。
   * @param {Array} presentCharacters
   * @returns {Array<string>}
   */
  static _presenceIds(presentCharacters) {
    if (!Array.isArray(presentCharacters)) return [];
    return presentCharacters
      .map(p => (p && typeof p === 'object') ? (p._id?.toString?.() || p.id || p.characterId) : p)
      .filter(Boolean)
      .map(String);
  }

  /**
   * TD-PRESENCE-20260822 在场过滤总闸（雷定音：先得知道当前场景谁在，才能确定注入谁的数据）。
   * 规则：ownerType='character' 且 ownerId∉presentIds → 剔除（她的珠是她的数据，人不在场不注入）；
   * 其余（scene/player/world/object/faction/无 owner）一律保留——场景记得她，但她不出声。
   * @param {Array} beads - 编年珠数组
   * @param {Array<string>} presentIds - 在场角色 ID（空数组=无人在场→角色珠全剥）
   * @returns {{ kept: Array, dropped: number }}
   */
  static _filterBeadsByPresence(beads, presentIds) {
    if (!Array.isArray(beads) || beads.length === 0) return { kept: Array.isArray(beads) ? beads : [], dropped: 0 };
    const presentSet = new Set((presentIds || []).map(String));
    const kept = [];
    let dropped = 0;
    for (const b of beads) {
      if (b && b.ownerType === 'character' && !presentSet.has(String(b.ownerId || ''))) {
        dropped++;
        continue;
      }
      kept.push(b);
    }
    return { kept, dropped };
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ★★TD-20261108-YINGWU-Y4a 件①：A0 应物取数门（三层判据 · Q5 承载者场景优先）
  //
  // 改前（恒闭·侦察 D-12 一手读数）：`find({ gameId, currentSceneId: worldState.currentLocation })`
  //   —— 物侧 `currentSceneId` 真库全 `""`（模型 :233 已标 DEPRECATED·权威位置在档内实例），
  //     玩家侧是场景 slug ⇒ 两键比的不是同一种东西 ⇒ 候选恒 0，应物段从不落。
  //
  // 三层判据（令 §一·命中即取，上限 3 件）：
  //   ① **档内实例在场**：`objectInstances[objectId].currentSceneId ∈ 当前场景集`
  //      （场景集 = `worldState.currentLocation` ∪ `worldState.sceneId`，两者都取·令明文）；
  //   ② **承载者在场**（Q5 主判据）：`instance.ownership.ownerType ∈ character|playerCharacter|player`
  //      且 `ownerId ∈ 当前在场角色集`（`presentCharacters`；拿不到就跳过此层）；
  //      ★`player` 一支是**两向扫**的产物：令文写 `playerCharacter`，而
  //        `models/userSave.js:167` 的 ownership 枚举是 `unowned|character|player|world`
  //        ⇒ 两写法都接，避免"令与 schema 各说一个词"造成静默漏判。
  //   ③ **模板回退**（作者面兜底·★Y-4a-c 件①）：
  //      **仅在该物本档无实例（`!inst`）时启用**；有实例 ⇒ 以实例为准（实例地址为空 = 该物不在场）。
  //      ★病（Y-4a P3 一手）：修前无 `!inst` 守卫 ⇒ 实例在 X、模板 A、查询场景=A 时**误命中**
  //        （跨场景假阳性）；Y-4a-hf 解冻后该假阳性即真实外显。
  //
  // ★undefined 守卫（暗卫 A-5）：当前场景为空 ⇒ **返回 0 件**（`[]`），
  //   绝不退化回"全书任意可见物前 3 件"——Mongoose 会把 `undefined` 条件**整键丢弃**
  //   （消费暗卫 §1.1 条件④ 现场实测 `getFilter()` 只剩 `{gameId,isVisible:true}`）。
  //
  // @param {{gameId?:string, saveId?:string, worldState?:Object, presentCharacters?:Array, objectInstances?:Map|Object}} p
  // @returns {Promise<Array>} 应物文档数组（lean）
  // ══════════════════════════════════════════════════════════════════════════
  static async _selectRecallObjects({ gameId, saveId, worldState, presentCharacters, objectInstances, limit = 3 } = {}) {
    const sceneIds = DialogueContextBuilder._recallSceneIds(worldState);
    // ★阴性对照面：空场景 ⇒ 0 件（不许退化成全书任意可见物）
    if (!sceneIds.length) return [];

    const presentSet = new Set(DialogueContextBuilder._presenceIds(presentCharacters));
    // ★档内实例只在"有档"时读（令 §一.1：`saveId` 存在 ⇒ 读 `UserSave.data.objectInstances`）
    const instOf = saveId
      ? (objectId) => DialogueContextBuilder._instanceOf(objectInstances, objectId)
      : () => null;

    const DahuangObject = require('../models/object');
    const query = gameId ? { gameId, isVisible: true } : { isVisible: true };
    const candidates = await DahuangObject.find(query).lean();
    if (!Array.isArray(candidates) || !candidates.length) return [];

    const hit = [];
    for (const obj of candidates) {
      if (hit.length >= limit) break;              // 上限 3 件（令 §一：不打爆 prompt）
      const inst = instOf(obj.objectId);
      // ① 档内实例在场（档级权威值·`saveStateService.setObjectLocation` 的落点）
      if (inst && typeof inst.currentSceneId === 'string' && inst.currentSceneId && sceneIds.includes(inst.currentSceneId)) {
        hit.push(obj);
        continue;
      }
      // ② 承载者在场（Q5：物的在场 = 承载者所在场景；承载者=角色/玩家角色，且此刻在场）
      const own = inst && inst.ownership;
      if (own && ['character', 'playerCharacter', 'player'].includes(own.ownerType)
        && own.ownerId && presentSet.has(String(own.ownerId))) {
        hit.push(obj);
        continue;
      }
      // ③ 模板回退（作者面兜底）——★仅在该物**本档无实例**时启用（Y-4a-c 件①）：
      //    有实例 ⇒ 以实例为准；实例地址为空 = 该物不在场，**不许拿模板再判一次**
      //    （否则"实例在 X、模板 A、查询场景 A"会借模板回退误命中 ⇒ 跨场景假阳性）。
      if (!inst) {
        const templateScenes = [obj.currentSceneId, obj.defaultSceneId]
          .filter(v => typeof v === 'string' && v.trim());
        if (templateScenes.some(s => sceneIds.includes(s))) hit.push(obj);
      }
    }
    return hit.slice(0, limit);
  }

  /** 当前场景集（`currentLocation` ∪ `sceneId`，令 §一.1 明文"两者都取"；空值一律不入集） */
  static _recallSceneIds(worldState) {
    const ids = [];
    for (const key of ['currentLocation', 'sceneId']) {
      const v = worldState && worldState[key];
      if (typeof v === 'string' && v.trim() && !ids.includes(v.trim())) ids.push(v.trim());
    }
    return ids;
  }

  /**
   * ★#61（雷 2026-11-13）：链 A 整卡 kind 合并——carrier 有 `kind` 时，取 kind 档的
   *   `name/congenital/fameScope` 作为展示与【之象/之名】来源；carrier 的 objectId/实例/六态/事件
   *   仍按自身读（queryObjectContext 不换 id）。
   *   · kind 为空 / kind=自身 / kind 档不存在 ⇒ 原样返回 carrier（零行为变更）；
   *   · 只读 objects 模板，不碰实例/珠。
   * @param {{gameId:string, obj:Object}} p
   * @returns {Promise<Object>} 合并视图（新对象·不修改原 obj）
   */
  static async _resolveKindMergedObject({ gameId, obj } = {}) {
    // ★#65（雷 2026-11-13「逐字段回落要做·也是地基」）：合并判据唯一实现 = services/objectKindMerge
    //   （语义单位级回落：hexagram/hexagramText 整组一个单位、sixYao/element/potential/formType 逐键、
    //   fameScope 逐键 + factionId 防残留；kind 薄值不再静默盖掉 carrier 的卦/五行/位势）。
    const { mergeKindIntoObject } = require('./objectKindMerge');
    return mergeKindIntoObject({ gameId, obj });
  }

  /** 档内实例取法（mongoose `Map` / 纯对象两形态；缺则 null——`getObjectInstance` 同语义） */
  static _instanceOf(objectInstances, objectId) {
    if (!objectInstances || !objectId) return null;
    if (typeof objectInstances.get === 'function') return objectInstances.get(objectId) || null;
    if (typeof objectInstances !== 'object') return null;
    return Object.prototype.hasOwnProperty.call(objectInstances, objectId) ? (objectInstances[objectId] || null) : null;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ★★TD-20261109-YINGWU-FLESH-B2（雷 2026-11-09 定音·a 案）：A1 应物来历行
  //    **取铸成层 + 优先 summary**（layer ≥ 5 · ≤40 字 · 全骨架不打行）
  //
  // 沿革：
  //   · Y-4a 件②（`TD-20261108-YINGWU-Y4a`）：六维查询只查 L1~L4，而应物来历珠在 L5+ ⇒
  //     复用 `qianlongService.recall({ownerType:'object'})`，**取「最近」1 条**（spacetime 最大）压成一行。
  //   · FLESH 批〇 一手实测（`LEDGER` #29）：最近珠其实是**当前运珠**（寒雪剑第4运 / 荒古第288运），
  //     显示的是「最近在做什么」，不是「它从哪来」；且骨架语 summary 会直出 prompt。
  //   · B2 定音（a 案）：改取**铸成层**（L5+ 按 spacetime 升序，最早在前）+ **优先 summary（点题一行）**。
  //
  // 判据（本函数是「应物来历行」的**唯一入口**，调用方只拼行不自算）：
  //   ① L5+ 珠按 spacetime **升序**排（铸成层最前；同坐标保持 recall 原序，稳定排序）；
  //   ② 取**最早一颗「有内容」珠**——`isContentFramework`（summary 非骨架语 ∨ flesh 非空）
  //      ★判据**单一源**：由 `qianlongService` 导出（不在此另抄骨架词表·判例㉑）；
  //   ③ 文本**优先 summary**（点题一行），summary 仍是骨架/空 ⇒ 回落 flesh（血肉兜底）；
  //   ④ **全骨架 ⇒ 返回 `''`（不打骨架语空行）**——血肉未写的，宁可没有来历行；
  //   ⑤ 层位以 `ageTag·` 作坐标前缀；文本自带 ageTag 时先剪掉（避免「第1世·第1世：」双写）；
  //   ⑥ `tokenBudget 80` 不动 ⇒ 硬截断 ≤40 字（R4 防爆）；无珠/无 L5+ ⇒ `''`（`应物-注入` 针如实记 0）。
  // 留痕：令 `docs/世录/施工令/TD-20261109-YINGWU-FLESH-B2…` §二；草稿 `DRAFT-…批一` §〇-3/§一 Q4(a)。
  // ★不改 `queryObjectContext` 既有六维查询（令 §二）。
  // ══════════════════════════════════════════════════════════════════════════
  static async _buildObjectOriginLine({ gameId, saveId, objectId, maxChars = 40 } = {}) {
    // ★TD-20261113-YINGWU-OBJECT-ORIGIN-CHAINB（雷 2026-11-13「链B 来历一行自然是要的」）：
    //   判据/文本生成已抽出 **唯一实现** = `services/objectOriginLine.buildObjectOriginLine`
    //   ——链 A【应物志】与本静态口、链 B【象物/近身】共用（判例㉑ 单口径，不许两处各算一次）。
    //   口径（FLESH-B2 a 案）：L5+ 铸成层优先 + summary 优先 + 全骨架不打行 + ≤40 字。
    const { buildObjectOriginLine } = require('./objectOriginLine');
    return buildObjectOriginLine({ gameId, saveId, objectId, maxChars });
  }
}

// I2b-OLDBUG-F4a：纯 helper 挂点（照同文件/测试挂点先例）；不另导出 module 形状。
DialogueContextBuilder._seasonAtForI2 = _seasonAtForI2;
DialogueContextBuilder._buildPromptCurrentDateForI2 = _buildPromptCurrentDateForI2;

module.exports = DialogueContextBuilder;
