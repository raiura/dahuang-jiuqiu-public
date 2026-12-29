/**
 * SharedContextBuilder — 统一上下文构建器（SPRINT-29-ALIGN · TD-P0/P1）
 *
 * 职责：构建两条 Prompt 路径共享的上下文基础
 *   - 世界层 worldLayer：天象/应物/八字/观法/六维/世界书/记忆/缘相等 10+ 维度
 *   - 场景层 sceneLayer：统一时空快照（时辰/天象/天气/灵气），两条路径共用
 *   - 角色层 characterLayers：N 个在场角色的感知结果（CharacterAgent.perceive 产物）
 *
 * 设计原则：不替换现有代码，加壳复用。
 *   - 世界层/标准上下文：复用 DialogueContextBuilder.build() 的完整产物
 *   - 角色层：复用 CharacterAgent.perceive()（零 AI）
 *
 * 【追踪 QMZ-20260730-ALIGN-01 · 雷定音 2026-07-30】单次构建复用：
 *   本类内部调用 DialogueContextBuilder.build() 恰好一次，standardCtx 直接透出给
 *   标准路径复用，避免 _buildSaveContext 双跑（观法场域计算/六维查询/记忆查询等重活）。
 *   若后续出现"标准路径上下文内容与旧版不一致"类 bug，排查入口在此处与
 *   dialogueService.buildPrompt 的 ctx 复用点。
 *   登记：docs/运志/TRACK-20260729-QMZ-REGISTRY_千目凝珠问题追踪纲领.md
 *
 * 【追踪 QMZ-20260730-ALIGN-02 · 雷定音 2026-07-30】角色层复用：
 *   characterLayers 在此统一构建一次，剧本师分支不再重复调用 CharacterAgent.perceive。
 *   若后续出现"角色感知数据异常/与旧版不一致"类 bug，排查入口在此处。
 *
 * @module services/SharedContextBuilder
 */

'use strict';

const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');

/**
 * ★B3（TD-20261127-ACTORLIFE §十二.2-A）入场首轮"来路"窗（单位：**辰**）
 *
 * 口径：最近一段「终点 = 当前场」的 move 珠，其 `spacetime` 与当前 `gameTime` 的辰差 ≤ 2
 * 才算"刚走到这里"的来路；超窗 ⇒ 不是来路（她早已在场，旧 move 不得冒充"从何处走来"）。
 * 2 辰 = 场景内短途的合理上限（3516 实证：move hour=3 → 当前 hour=4，差 1 辰）。
 */
const ARRIVAL_WINDOW_CHEN = 2;

/**
 * 到达 action 的 lookback 条数（B3.1 长程锚）。
 * 长途 move 的 `spacetime` 是**启程时刻**；到达由 action 的
 * `metadata.arrivedSceneId=当前场 + phase='P3'` 记录，`spacetime` 为到达时辰。
 */
const ARRIVAL_ACTION_LOOKBACK = 5;

/**
 * 来路候选 move 珠的 lookback 条数。
 * 不按 createdAt 单条认定最新——观外回溯/补录珠的 createdAt 与游戏时序可能不一致，
 * 故取最近写入的一小批再按**游戏时辰**选最新（B3 §十二.1：「来路」取最终一段入场景 move）。
 */
const ARRIVAL_MOVE_LOOKBACK = 8;

class SharedContextBuilder {

  /**
   * ★★TD-20261127-MULTIACTOR-EXPAND（批6 · F-47 · 甲案，雷 2026-11-27 定音）· CURRENTTRIP 扩面开关
   *
   * 语义（与 `multiActorObserver.enabled()` 同构，但**独立开关**，互不影响）：
   *   - `MULTIACTOR_TRIP` 显式 `'0'` / `'false'` ⇒ **关**：恢复单值主对话人语义 = 原行为（唯一回滚路径）；
   *   - `NODE_ENV === 'test'`：**默认关**（既有套件零语义变化），显式 `'1'` / `'true'` 才开；
   *   - 其余（非测试环境、未显式关闭）⇒ **默认开**（甲案：全量在场当事人）。
   *
   * @returns {Boolean}
   */
  static multiActorTripEnabled() {
    const raw = process.env.MULTIACTOR_TRIP;
    const flag = raw == null ? '' : String(raw).trim().toLowerCase();
    if (flag === '0' || flag === 'false') return false;
    if (process.env.NODE_ENV === 'test') return flag === '1' || flag === 'true';
    return true;
  }

  /**
   * ★★TD-20261127-MULTIACTOR-EXPAND · **每角色 CURRENTTRIP 归属 id**（唯一实现·单测直接驱动）
   *
   * 开 ⇒ `String(char._id || char.id)`：每个在场角色只读**自己的** active action 投影
   *   （读闸/`_loadCurrentTrip`/Q8 源牌代码一行不改；无 action 者自然 `no_active_action` ⇒ Q8 阴性）；
   * 关 ⇒ `primaryCharacterId`：**原样**主对话人单值语义（零回归）。
   * 角色缺 id 时回退 `primaryCharacterId`（不改变既有路径可用性，不产生 "undefined" 实参）。
   *
   * @param {Object|null} char - 在场角色文档（`presentCharacters` 元素 / single 模式的 `character`）
   * @param {String|null} primaryCharacterId - 主对话人 id（`dialogueService` 下传的 `characterId`）
   * @returns {String|null}
   */
  static _currentTripCharacterIdFor(char, primaryCharacterId = null) {
    if (!SharedContextBuilder.multiActorTripEnabled()) return primaryCharacterId;
    const own = char ? String(char._id || char.id || '') : '';
    return own || primaryCharacterId;
  }

  /**
   * 统一构建上下文
   * @param {Object} options - 与 DialogueContextBuilder.build 相同的入参
   * @returns {Object} { standardCtx, saveContext, worldLayer, sceneLayer, characterLayers }
   *   - standardCtx: DialogueContextBuilder.build 的完整返回（标准路径直接复用）
   *   - saveContext: standardCtx.saveContext（35 字段世界层原始数据）
   *   - worldLayer: 世界层 10+ 维度透出（剧本师路径渲染用）
   *   - sceneLayer: 场景时空快照（两条路径共用）
   *   - characterLayers: 角色感知层（剧本师材料 + 标准路径独白渲染）
   */
  static async build(options) {
    const {
      message, character, worldbookContent, userCharacter = null,
      gameId = null, characterId = null, saveId = null,
      contextRounds = 1, tokenBudget = null, userId = null,
      mode = 'single', presentCharacters = [], aiSettings = null,
      // ★R-1 C1：不在场名单（`dialogueService._getPresenceState` 的 absent·缺省 []）
      absentCharacters = [],
      // ★TD-20261125-GUANWAI-G3：在途名单（`_getPresenceState` 的 inFlight·缺省 [] ⇒ 段不出）
      inFlight = []
    } = options;

    // 1. 世界层 + 标准路径上下文：DialogueContextBuilder.build() 唯一一次调用
    //    （QMZ-20260730-ALIGN-01：单次构建，standardCtx 透出复用）
    const DialogueContextBuilder = require('./dialogueContextBuilder');
    const standardCtx = await DialogueContextBuilder.build({
      message, character, worldbookContent, userCharacter,
      gameId, characterId, saveId, contextRounds, tokenBudget,
      userId, mode, presentCharacters, aiSettings
    });
    const saveCtx = standardCtx.saveContext || null;

    // ══════════════════════════════════════════════════════════════════════════════════════
    // ★★TD-20261109-DEEPGOVERN-R1 · R-1 C1（雷 2026-11-09 23:27 定音「可以按建议施工」）
    //   【不在场】名单**数据面**（令 §三-2）
    //
    // 来源 = `dialogueService._getPresenceState` 的 `absent`（**不重算**；**不用「全员−在场」减法**——
    //   4 名三态皆无者会被误标，令 §五-2）。未知态（unknown）v1 **不入段**。
    // 行规则：只收 `characterId && name` 且 `location` 非空者（`name==='无名'` 不收——缺名兜底不进段·不静默造名·P3 裁决追认）；`slice(0, 8)` 防预算。
    // 地名 = `SceneNameResolver.warm(gameId, locs)` + `resolve`；`'某处'`/空 ⇒ `locationName=''`
    //   ⇒ 渲染端只出名字（**禁裸 sceneId/拼音**——李长风 `location='dahuang'` 即此类）。
    // 挂点：`worldLayer.presenceAbsent`（导演链）+ `saveCtx.presenceAbsent`（standard 真落点读 saveContext）。
    // 探针 `在场-不在场段`：每 prompt 1 条·恒打含 0·带档标（只在 saveId 存在时打）；
    //   `丢弃=` = 源 absent 中**无法成行**的条数（缺 location / 缺 id 或名 / 无名 / 重复 id）——**不是 unknown 态数**。
    // ══════════════════════════════════════════════════════════════════════════════════════
    const presenceAbsent = await SharedContextBuilder._buildPresenceAbsent({ absentCharacters, gameId, saveId });
    if (saveCtx) saveCtx.presenceAbsent = presenceAbsent;

    // ══════════════════════════════════════════════════════════════════════════════════════
    // ★★TD-20261125-GUANWAI-G3 件②·**【路上的人】数据面**（令 §三）
    //   来源 = `dialogueService._getPresenceState` 的 `inFlight`（**不重算**；`on the road ≠ present`）。
    //   行规则：只收 `characterId && name` 且 `remainChen > 0`（`name==='无名'` 不收——假名比缺行更坏）；
    //     `slice(0, 8)` 防预算。**只给名/剩余辰**，去向（toSceneName）留在数据里不渲染（令 §三 样例行只有名+辰）。
    //   挂点：`worldLayer.presenceInFlight`（导演链）+ `saveCtx.presenceInFlight`（standard 真落点）。
    //   探针 `路上-注入 条数=N`：每 prompt 1 条·恒打含 0（照 `在场-不在场段` 体例）。
    // ══════════════════════════════════════════════════════════════════════════════════════
    // ★★P3 返工（2026-11-25·小天道「有条件放行」）：**只报"朝当前场景来的"**。
    //   病：走向别处的在途者也会被渲染成"正在赶来" ⇒ **假事实入 prompt**（P3 实证）。
    //   判据：`toSceneId === 当前场景` 才入段；`toSceneId` 空 ⇒ 不入（**不猜方向**）。
    //   ★数据面 `inFlight` 仍全量（G3-1~3 不受影响）；只有**渲染**这一层过滤。
    const presenceInFlight = SharedContextBuilder._buildPresenceInFlight({
      inFlight, saveId,
      sceneId: String((saveCtx && saveCtx.worldState && saveCtx.worldState.currentLocation) || '')
    });
    if (saveCtx) saveCtx.presenceInFlight = presenceInFlight;

    // 2. 场景层：统一时空快照（字段名与剧本师路径既有 sceneContext 契约保持一致：
    //    sceneId/sceneName/atmosphere/sceneTags/description/gameTime/celestial/weather/spiritualEnergy）
    const sceneLayer = saveCtx ? {
      sceneId: saveCtx.worldState?.currentLocation || saveCtx.currentScene?.sceneId || '',
      sceneName: saveCtx.currentScene?.sceneName || saveCtx.scene?.sceneName || saveCtx.locationName || '',
      atmosphere: saveCtx.atmosphere || '',
      description: saveCtx.currentScene?.description || saveCtx.scene?.description || '',
      sceneTags: saveCtx.currentScene?.sceneTags || saveCtx.scene?.sceneTags || [],
      gameTime: saveCtx.gameTime || null,
      // 与旧剧本师分支同源：celestial.composite（含 hexagram/element/atmosphere）
      celestial: saveCtx.celestial?.composite || {},
      momentHexagram: saveCtx.momentHexagram || null,
      weather: saveCtx.worldState?.weather || saveCtx.celestial?.composite?.weather || '',
      spiritualEnergy: saveCtx.worldState?.spiritualEnergy ?? null
    } : {};

    // ══════════════════════════════════════════════════════════════════════════════════════
    // ★★TD-20261126-MULTIACTOR-PROBE（批0 · F-47）· **多体覆盖零行为观测**：每轮一次轮上下文
    //
    // 纪律（令 §二-A4 / §五）：
    //   · 开关关（`MULTIACTOR_PROBE=0/false`，或 NODE_ENV==='test' 未显式开启）⇒ `enabled()` 假
    //     ⇒ **零查询、零写盘**，本块整体不执行（生产默认开、测试默认关，见 `multiActorObserver` 头注）；
    //   · 旁路键 `__multiActorObs` **非枚举**下传：`Object.keys` / `JSON.stringify` / `{...sceneLayer}`
    //     均不可见，**不序列化、不进 Prompt**；`sceneLayer` 其余键与顺序逐字不变；
    //   · 挂点 = `CharacterAgent.perceive` 读 `sceneContext.__multiActorObs` 后落 `多体-覆盖` 行
    //     （用最终 `base.perception`）；`_generateThoughts` 的 claims/源牌摘要经 thoughts 旁路键
    //     摘除后一并喂入，**不落 perception/珠/Prompt**；
    //   · 本块失败静默：观测器自身 try/catch，绝不影响 build 返回。
    // ══════════════════════════════════════════════════════════════════════════════════════
    let multiActorCtx = null;
    try {
      const MultiActorObserver = require('./multiActorObserver');
      if (MultiActorObserver.enabled()) {
        multiActorCtx = MultiActorObserver.beginRound({
          saveId,
          gameId,
          sceneId: sceneLayer.sceneId,
          // ★P1 §9.3-2 核：build 的 `characterId` 在 scene 模式恒为 `presentCharacters[0]._id`
          //   （`dialogueService.generateResponse` :2109-2110），single 模式为单角色 ⇒ 即主对话人。
          primaryCharacterId: characterId,
          presentCharacters,
          gameTime: sceneLayer.gameTime,
          playerMessage: message
        });
        if (multiActorCtx) {
          Object.defineProperty(sceneLayer, '__multiActorObs', {
            value: multiActorCtx,
            enumerable: false,     // ★不可枚举：JSON/展开/Prompt 装配均看不到
            configurable: true
          });
        }
      }
    } catch (_) { /* 观测静默：探针失败不得成为构建故障源 */ }

    // 3. 世界层：10+ 维度完整透出（不截断——SharedContextBuilder 只做数据透出）
    const worldLayer = saveCtx ? {
      // ★R-1 C1：【不在场】段数据面（`{ rows:[{characterId,name,locationName}] }`·零行 = rows:[]）
      presenceAbsent,
      // ★G3：【路上的人】段数据面（`{ rows:[{characterId,name,toSceneId,toSceneName,remainChen}] }`·零行 = rows:[]）
      presenceInFlight,
      celestial: saveCtx.celestial,
      momentHexagram: saveCtx.momentHexagram,
      assembledChroniclePrompt: saveCtx.assembledChroniclePrompt,
      scenePromptText: saveCtx.scenePromptText,
      objectPrompts: saveCtx.objectPrompts,
      baziLines: saveCtx.baziLines,
      playerBaziLines: saveCtx.playerBaziLines,
      // PC-3（TD-PLAYERCHAR-PC3）：玩家关系网行（【玩家关系】段·standard/scriptwriter 共用渲染）
      playerRelationLines: saveCtx.playerRelationLines,
      // ★TD-PLAYERGUARD2 P2-5（2026-09-12）：【玩家的来路】段行（潜龙珠·玩家角色的过去）
      //   数据同源 = `dialogueContextBuilder` 经 `qianlongRoadService` 取（存档级归属·D2）；
      //   渲染 = `WorldLayerRenderer.renderSection('playerRoad')` 单模板（两链共用·判例⑯ 两处挂点）。
      playerRoadLines: saveCtx.playerRoadLines,
      // ★TD-20260917-BATCHC1（甲案）：序章既定事实（【序章既定事实】段·两链共用渲染）
      //   数据同源 = `dialogueContextBuilder._buildSaveContext`（存档态门槛：intro.seen ∧ 地点）
      //   ★★TD-20261016-OPENING-ARCH §7（丙案收口）：**逐条**既定事实同时透出 ——
      //     渲染器 `WorldLayerRenderer._renderPrologueRecap` 的判据是【**非空** `openingFacts` ⇒ 逐条（新路）；
      //     否则回退 `prologueRecapText`（甲案单段）】⇒ ★**无双渲染风险**。
      //   ★`prologueRecapText` **不许删**（哨点 S-49/N-49 与向后兼容都靠它）；两者同源（`text = facts[0].text`）。
      prologueRecapText: saveCtx.prologueRecapText || '',
      // ★丙案（本补令·**只此 1 行**）：逐条既定事实**原样透出**（不加工·不做空值兜底）
      //   ★源头恒为数组（`dialogueContextBuilder` 已 `Array.isArray(...) ? … : []`）⇒ 此处只需直传；
      //   ★万一上游给了非数组/空数组 ⇒ 渲染器判据是【**非空** ⇒ 逐条；否则回退 `prologueRecapText`】
      //     ⇒ ★自然回退（**不需要**在本行做空值归一，避免在此造第二真相源）。
      openingFacts: saveCtx.openingFacts,
      observationField: saveCtx.observationField,
      memoryContent: saveCtx.memoryContent,
      movementBead: saveCtx.movementBead,
      // ★P2-D（P1 行5）：来路包（玩家珠 → 共享珠 → metadata.journeyHandoff）；
      //   渲染器 `WorldLayerRenderer._renderMovementRoad` 的数据源，无 ⇒ 段不落。
      journeyHandoff: saveCtx.journeyHandoff || null,
      // ★TD-20261026-S0A：场景六爻入叙事（scriptwriter 链数据面）
      //   sceneLayer/worldLayer 原都没有 sixViews ⇒ 这里补 3 键即可（standard 链走 saveContext.currentScene·无需补）
      sceneSixViews: saveCtx.currentScene?.sixViews || [],
      sceneSixViewPrompt: saveCtx.currentScene?.sixViewPrompt || 'off',
      sceneSixViewSceneId: saveCtx.currentScene?.sceneId || saveCtx.worldState?.currentLocation || '',
      worldbookContent,
      proximity: saveCtx.proximity || 'distant',
      relationshipFlags: saveCtx.relationshipFlags || [],
      // ★TD-20261030-RELATION-B（M4）：【关系近事】行（scriptwriter 链数据面·与 standard 同源）
      relationshipRecentLines: saveCtx.relationshipRecentLines || [],
      relationshipRecentCount: saveCtx.relationshipRecentCount || 0
    } : {};

    // 4. 角色层：scene 模式=全在场角色；single 模式=当前对话角色（TD-QIANLONG-A3·2026-08-31 雷定音修通断层——
    //    原仅 scene 构建，single 恒空：TD-DUALPATH P1-方案A「单人场景也注入感知材料」从未在 single 真实生效，
    //    N-24 她的记忆/N-48 她的来路在 single 路径结构性缺席，T3 实测首次实证）。
    //    TD-P1A：实例化调用——超时/重试/单角色降级由 Agent 自承载。
    let characterLayers = [];
    const layerTargets = (mode === 'scene' && Array.isArray(presentCharacters) && presentCharacters.length > 0)
      ? presentCharacters
      : (mode !== 'scene' && character ? [character] : []);   // TD-A3：single 模式单角色目标

    // ★TD-PLAYERGUARD2 P2-4（2026-09-12 小地道）：`layerTargets` **增补玩家珠层**。
    //   改前 `layerTargets` 恒为 `Character` 文档 ⇒ 玩家角色的过去（`ownerType='playerCharacter'`）
    //   进不了任何角色层（P2-6 的 `crossBeads` 因此恒空 = "连 NPC 也感知不到玩家的过去"）。
    //   落法（判例㉑「不许按来源打补丁」·**更不在四渲染面各打补丁**）：
    //     **在这里取一次**（玩家来路层·存档级归属），再**随 perceive 下发给每个角色层** ——
    //     一场 prompt 只查一次库（N 个在场角色不会变成 N 次查询），四渲染面共享这一份。
    let playerBeadLayer = [];
    if (saveId) {
      try {
        const QianlongRoadService = require('./qianlongRoadService');
        playerBeadLayer = await QianlongRoadService.fetchCrossBeads({ gameId, saveId, userCharacter });
        if (playerBeadLayer.length) {
          probe('PLAYERGUARD2-玩家珠层', `档=${saveId} 玩家珠=${playerBeadLayer.length} 注入角色层数=${layerTargets.length} 源=存档级`);
        }
      } catch (playerBeadErr) {
        Logger.warn('[SharedContextBuilder] 玩家珠层取珠失败（降级为空·不阻塞）:', playerBeadErr.message);
        playerBeadLayer = [];
      }
    }

    if (saveId && layerTargets.length > 0) {
      const _layersT0 = Date.now();
      try {
        const CharacterAgent = require('./CharacterAgent');
        const agent = new CharacterAgent({ timeout: 10000, retries: 1 });
        const perceptions = await Promise.all(
          layerTargets.map(char =>
            // TD-QIANLONG-EMB-1（2026-09-03 雷定音·emb 老问题）：漏传 userId 致导演路径 qianlong 问句臂
            // getEmbedding(userId=null) 解不出 embedding key → 抛"Embedding API Key 未配置" → catch 降级 → S52 不响。
            // 修复：build 已收 userId（:48），此处透传给 perceive → CharacterAgent:267 userId 生效 → 问句感知可走。
            // ★P2-4：`playerBeads` 一并下发（P2-6 的 crossBeads 来源·四渲染面共用同一份）
            // ★★TD-20261127-MULTIACTOR-EXPAND（批6 · F-47 · 甲案）：CURRENTTRIP 下传 单值主对话人 → **每人自己的 id**
            //   · 开（`MULTIACTOR_TRIP`，非 test 默认开）⇒ `String(char._id || char.id)`——读闸
            //     （`CharacterAgent.js:667`）只对"有自己 active action"者放行，无 action 者 currentTrip=null
            //     ⇒ Q8 不激活（自然阴性）；不在场者本就不进 present ⇒ 不扩到"在途/不在场"。
            //   · 关（显式 0/false，或 NODE_ENV==='test' 未显式开）⇒ **原样传 `characterId`**（单主语义·零回归）。
            //   · 读闸/`_loadCurrentTrip`/`_buildThoughtSourcePlates`/Q8 闸均**一行不改**。
            agent.perceive({ gameId, saveId, character: char, sceneContext: sceneLayer, playerMessage: message, userCharacter, aiSettings, userId, playerBeads: playerBeadLayer, currentTripCharacterId: SharedContextBuilder._currentTripCharacterIdFor(char, characterId), presentCharacterIds: layerTargets.map(c => String(c?._id || c?.id || c?.characterId || '')).filter(Boolean) })
          )
        );
        characterLayers = perceptions.map(p => ({
          characterId: p.characterId,
          characterName: p.characterName,
          hexagram: p.hexagram,
          gender: p.gender || '',
          perception: p.perception,
          // ★旁路（2026-11-12）：身份卡只随层下发，不进 perception/珠；导演层消费
          identityCard: p.identityCard || ''
        }));
        // TD-A3 S49 生产针（条件针·只在 single 新模式面记——scene 面既有观测已覆盖）：
        // 层构建出口实况（珠数/来路/思考层有无/耗时），供实测对账与降级侦察。
        if (mode !== 'scene' && characterLayers.length) {
          const p0 = characterLayers[0];
          probe('S49-感知层-single', `角色=${p0.characterName} 层数=${characterLayers.length} 记忆=${p0.perception?.selfBeads?.length || 0} 来路=${p0.perception?.qianlongRoad?.length || 0} 思考=${p0.perception?.thoughts ? '有' : '无'} 降级=${p0.perception?.degraded ? '是' : '否'} 耗时=${Date.now() - _layersT0}ms`);
        }
      } catch (err) {
        // 角色层失败不阻塞：降级为空角色层，剧本师分支将回退标准路径
        Logger.warn('[SharedContextBuilder] 角色层构建失败（降级为空角色层）:', err.message);
        characterLayers = [];
      }
    }

    // ★★TD-20261126-MULTIACTOR-PROBE · `多体-注入`（**候选**，stage=pre_director）：角色层组装后逐角色一行
    //   只读旁路、失败静默。判据先按 `ScriptwriterAgent` 导演渲染门（`currentActivity` / `thoughts.present`
    //   非「【」开头 / `thoughts.intention` / `moodHint`）**预判候选**，但 **actual director use 未接**——
    //   行内 `directorRendered=null` 恒为 null，不得读成"已进导演 prompt"（B3 反核口径）。
    if (multiActorCtx) {
      try {
        const MultiActorObserver = require('./multiActorObserver');
        for (const layer of characterLayers) {
          MultiActorObserver.recordInjection({
            roundCtx: multiActorCtx,
            actorId: layer.characterId,
            actorName: layer.characterName,
            layer
          });
        }
      } catch (_) { /* 观测静默 */ }
    }

    // 4.5 入场首轮"来路"（★B3 · TD-20261127-ACTORLIFE §十二.2-A，雷 2026-11-27 选 B3）
    //
    // 语义分家（B3 的核心）：
    //   · **来路** = 最近一段「终点=当前场」的 move（辰差 ≤ ARRIVAL_WINDOW_CHEN）——
    //     只给导演一行「近程：{summary}」，且**每个角色每次入场只出一次**（首轮门 = 她还有未坍缩观外珠）；
    //   · **旧观外生活**（movements/couplings/activities）= 原 SPRINT-32 坍缩层产物——
    //     B3 起**不再挂到在场角色层**（不在场导演/标准路径消费），留给未来 Q5「不在场背景层」。
    //
    // 在场层只加 `present:true`，**不挂** `offstageHints`（B3 ②：在场旧 life 出导演/标准）。
    // `_buildCollapseLayer` 保留（未来 present:false 宿主；本批无生产方），不删、不改其契约。
    // ★present 标记**无条件**（不依赖 saveId）：在场 = 本轮角色层的语义事实；
    //   `present:false` 是未来 Q5 不在场层的入口，脚本师旧 life 分支只看该旗。
    for (const layer of characterLayers) layer.present = true;
    if (characterLayers.length > 0 && saveId) {
      try {
        const arrivalHints = await this._buildArrivalHints({
          gameId, saveId,
          characterIds: characterLayers.map(l => l.characterId),
          sceneId: sceneLayer.sceneId,
          // ★BATCH F-2：游戏时间是真参与计算的时间轴（现实时间不混入历法）
          gameTime: saveCtx?.gameTime || null
        });
        for (const layer of characterLayers) {
          const ah = arrivalHints[layer.characterId];
          if (ah) layer.arrivalHints = ah;
        }
      } catch (arrivalErr) {
        // 来路失败不阻塞上下文构建——在场层仍 present:true，只是无 arrivalHints（消费端全可选链）
        Logger.warn('[SharedContext] 来路层构建失败（降级为无 arrivalHints）:', arrivalErr.message);
      }
    }

    // ★★TD-20261126-MULTIACTOR-PROBE · `多体-判定`：每轮一行聚合（验收只读这一行）
    //   `expectedMisses = Σ(present 且 action≠null 且 projection.read=false)`；
    //   位置在 return 前（坍缩层块自带 try/catch，执行必然到达；观测器内部再 try/catch）。
    if (multiActorCtx) {
      try {
        await require('./multiActorObserver').finalizeRound({ roundCtx: multiActorCtx });
      } catch (_) { /* 观测静默 */ }
    }

    return {
      standardCtx,
      saveContext: saveCtx,
      worldLayer,
      sceneLayer,
      characterLayers,
      // ★TD-20260926-COGGATE（N-1 认知闸）：认知表透出——数据同源 = `dialogueContextBuilder._buildSaveContext`
      //   预算产物（本 build 内部单次构建·玩家解析一次）；剧本师链 `_buildScriptPrompt` 只读表拼行。
      cognitionByCharId: saveCtx?.cognitionByCharId || null,
      // ★TD-20261003-NAMEECONOMY（N-4 乙闸）：玩家闻名判定透出——同源 dialogueContextBuilder._buildSaveContext
      //   预算产物；剧本师链经 writeScript `playerRenown` 随参下发（null=无档/异常⇒零注记·缺省诚实）。
      playerRenown: saveCtx?.playerRenown || null
    };
  }

  /**
   * ★★TD-20261109-DEEPGOVERN-R1 · R-1 C1：【不在场】名单行构建（唯一实现·两链共用一份）
   *
   * 入参 `absentCharacters` = `dialogueService._getPresenceState` 的 `absent`（元素 `{characterId,name,location}`）。
   * 纯数据面：**只做过滤/上限/地名解析**，不做在场判定（判定仍是 `_getPresenceState` 单口径）。
   *   · 只收 `characterId && name` 且 `location` 非空者；`name === '无名'` 不收（假名比缺行更坏）
   *   · `slice(0, 8)` 防预算
   *   · `locationName`：`SceneNameResolver.warm` 预热 + `resolve` 解析；`'某处'`/空 ⇒ `''`
   *     （渲染端只出名字——**禁裸 sceneId/拼音**）
   *   · 解析不可用 ⇒ 全部降级 `locationName=''`（只出名字；红线的优先级高于"有地点"）
   * 探针 `在场-不在场段`（每 prompt 1 条·恒打含 0·带档标·只在 saveId 存在时打）：
   *   `档=<saveId末8> 段=出|不出 行数=N 名单=… 丢弃=N`
   *   ★`丢弃` = 源 absent 中**无法成行**的条数（缺 location / 缺 id 或名 / 无名 / 重复 id）——**不是 unknown 态数**
   *     （P3 须修 2：原针文写 `未知=` 与在场三态的 unknown 混淆，本批改 `丢弃=`）。
   *
   * @returns {{rows: Array<{characterId:string,name:string,locationName:string}>}}
   */
  static async _buildPresenceAbsent({ absentCharacters = [], gameId = null, saveId = null } = {}) {
    const src = Array.isArray(absentCharacters) ? absentCharacters : [];
    const picked = [];
    const seen = new Set();
    let dropped = 0;
    for (const a of src) {
      const characterId = String((a && a.characterId) || '').trim();
      const name = String((a && a.name) || '').trim();
      const location = String((a && a.location) || '').trim();
      if (!characterId || !name || name === '无名' || !location || seen.has(characterId)) {
        dropped += 1;
        continue;
      }
      seen.add(characterId);
      picked.push({ characterId, name, location });
    }
    const capped = picked.slice(0, 8);

    const rows = [];
    if (capped.length) {
      try {
        const SceneNameResolver = require('./sceneNameResolver');
        const warmed = await SceneNameResolver.warm(gameId, capped.map((r) => r.location));
        for (const r of capped) {
          let locationName = String((warmed && warmed.get(r.location)) || '').trim();
          if (!locationName) {
            try {
              locationName = String((await SceneNameResolver.resolve(gameId, r.location)) || '').trim();
            } catch (_) {
              locationName = '';
            }
          }
          if (locationName === '某处') locationName = '';
          rows.push({ characterId: r.characterId, name: r.name, locationName });
        }
      } catch (nameErr) {
        Logger.warn('[SharedContextBuilder] 不在场名单地名解析失败（降级只出名字）:', nameErr.message);
        for (const r of capped) rows.push({ characterId: r.characterId, name: r.name, locationName: '' });
      }
    }

    const presenceAbsent = { rows };
    if (saveId) {
      try {
        probe('在场-不在场段', `档=${String(saveId).slice(-8)} 段=${rows.length ? '出' : '不出'} 行数=${rows.length} 名单=${rows.map((r) => r.name).join('、') || '（空）'} 丢弃=${dropped}`);
      } catch (_) { /* 埋点静默 */ }
    }
    return presenceAbsent;
  }

  /**
   * ★★TD-20261125-GUANWAI-G3 件②·【路上的人】行构建（唯一实现·两链共用一份）
   *
   * 入参 `inFlight` = `dialogueService._getPresenceState` 的返回值（元素
   * `{characterId,name,toSceneId,toSceneName,remainChen}`）。
   * 纯数据面：**只做过滤/上限**，不做在途判定（判定仍在 `_getPresenceState` 单口径）。
   *   · 只收 `characterId && name` 且 `remainChen > 0`；`name === '无名'` 不收（假名比缺行更坏）
   *   · `slice(0, 8)` 防预算（与 `presenceAbsent` 同上限）
   * 探针 `路上-注入`（每 prompt 1 条·恒打含 0·只在 saveId 存在时打）：`条数=N`。
   *
   * @returns {{rows: Array<{characterId:string,name:string,toSceneId:string,toSceneName:string,remainChen:number}>}}
   */
  static _buildPresenceInFlight({ inFlight = [], saveId = null, sceneId = '' } = {}) {
    const src = Array.isArray(inFlight) ? inFlight : [];
    const curScene = String(sceneId || '');
    const picked = [];
    const seen = new Set();
    for (const r of src) {
      const characterId = String((r && r.characterId) || '').trim();
      const name = String((r && r.name) || '').trim();
      const remainChen = Number(r && r.remainChen);
      if (!characterId || !name || name === '无名' || !Number.isFinite(remainChen) || remainChen <= 0 || seen.has(characterId)) {
        continue;
      }
      // ★P3 返工：**只报朝当前场景来的**（`toSceneId` 空 ⇒ 不入·不猜方向·不造假事实）
      const toSceneRaw = String((r && r.toSceneId) || '').trim();
      if (!toSceneRaw || (curScene && toSceneRaw !== curScene)) continue;
      seen.add(characterId);
      let toSceneName = String((r && r.toSceneName) || '').trim();
      if (toSceneName === '某处') toSceneName = '';
      picked.push({
        characterId,
        name,
        toSceneId: String((r && r.toSceneId) || ''),
        toSceneName,
        remainChen
      });
    }
    const rows = picked.slice(0, 8);
    if (saveId) {
      try {
        probe('路上-注入', `条数=${rows.length}`);
      } catch (_) { /* 埋点静默 */ }
    }
    return { rows };
  }

  /**
   * 遗忘阈值（FadeMem 折中版接口）——★**BATCH G：改按游戏内时间**。
   *
   * ── 雷定音（2026-09-17·逐字）────────────────────────────────────────────────
   *   「**遗忘曲线也是按游戏内的时间**。我们早期可能混用了现实时间，那是因为早期我们还没有
   *     建立完善的三才合作体系。」
   *   ⇒ 早期混用属**历史让步**，不是设计；自本批起**遗忘曲线的轴 = 游戏内天数**。
   *
   * ── 口径 ────────────────────────────────────────────────────────────────────
   *   · 返回**游戏内天数**（不再是毫秒·不再用 `Date.now()`）
   *   · 与巩固度衰减**同一根轴**（`config/time-hierarchy.toGameDayAxis`·判例㉑/④-31）
   *   · 无游戏钟 ⇒ 调用方**不得回落现实时间**（宁缺不混历法）
   *
   * @param {Object|null} gameTime - 当前游戏时间（本批起**真参与计算**）
   * @returns {Number} 遗忘阈值（**游戏内天数**）
   */
  static _getForgetThresholdGameDays(gameTime = null) {
    // 3 游戏日 —— 对应 Ebbinghaus 遗忘曲线第一阶段（口径已由"现实日"订正为"游戏日"）
    void gameTime;
    return 3;
  }

  /**
   * 观外珠「未坍缩 / 可再坍缩」判据集——**唯一来源**（`_buildCollapseLayer` 与 `_buildArrivalHints` 共用）
   *
   * TD-CB-P1B G3 + ★BATCH G（雷定音「遗忘曲线也是按游戏内的时间」）：
   *   · 判据字段 = `metadata.collapsedAtGameDays`（游戏锚）
   *   · `metadata.collapsedAt`（现实 Date）**降级为诊断专用·不参与筛选**
   *   · 无游戏钟 ⇒ **不回落现实时间**（宁缺不混历法）——只放行"从未坍缩"的珠（留探针）
   *
   * @param {Object|null} gameTime - 当前游戏时间
   * @returns {{ freshOr: Array<Object>, nowDays: Number|null, thresholdDays: Number }}
   */
  static _offstageFreshOr(gameTime = null) {
    const thresholdDays = this._getForgetThresholdGameDays(gameTime);
    const nowDays = (gameTime && gameTime.year != null)
      ? require('../config/time-hierarchy').toGameDayAxis(gameTime)
      : null;

    const freshOr = [
      { 'metadata.collapsedAt': null },        // 从未坍缩（潜龙之态）
      { 'metadata.collapsedAt': { $exists: false } }
    ];
    if (nowDays !== null) {
      // 已遗忘（久远可再坍缩）——**游戏时间**判据
      freshOr.push({ 'metadata.collapsedAtGameDays': { $lt: nowDays - thresholdDays } });
      // ★存量兼容（判例④-25：先数过一遍——全库仅 **3** 条 offstage 珠带现实 collapsedAt）：
      //   有现实 `collapsedAt` 但**无游戏锚** ⇒ 视为"久远·可再坍缩"，并留下探针（不许静默）
      freshOr.push({ 'metadata.collapsedAt': { $ne: null }, 'metadata.collapsedAtGameDays': { $exists: false } });
    } else {
      try { require('../utils/probeLogger').probe('坍缩-无游戏钟', '本轮只用"从未坍缩"分支（不回落实时间）'); } catch (_) { /* 静默 */ }
    }
    return { freshOr, nowDays, thresholdDays };
  }

  /**
   * 观外珠坍缩回写载荷——**唯一来源**（与 `_offstageFreshOr` 成对；两消费方共用）
   *
   * TD-CB-P1B G3：collapsedAt 记录回忆时刻（不排除，折中版核心）
   * accessStats.count+1 = FadeMem 巩固度（回忆次数=生命力刻度）
   * ★BATCH F-2 / G：同批写**游戏锚**——现实戳全部降级为诊断专用。
   *
   * @param {Number|null} nowDays - 游戏内天数轴
   * @returns {{ $set: Object, $inc: Object }}
   */
  static _offstageCollapseUpdate(nowDays = null) {
    const $set = {
      'metadata.collapsedAt': new Date(),       // 诊断专用
      'accessStats.lastAccessed': new Date(),   // 诊断专用
      'accessStats.decayFactor': 1.0
    };
    if (Number.isFinite(nowDays)) {
      $set['accessStats.lastAccessedGameDays'] = nowDays;
      $set['metadata.collapsedAtGameDays'] = nowDays;
    }
    return { $set, $inc: { 'accessStats.count': 1 } };
  }

  /**
   * 绝对游戏时（单位：**辰**）——与 `sceneDialogueContextBuilder._absGameHours` 同轴，
   * 但按 `config/time-hierarchy.toTotalYears` 计入 元/会/运/世（八维齐全时不丢高维）。
   * 缺 `year` ⇒ null（调用方判"不可判"）。
   *
   * @param {Object|null} st - 游戏时间/珠 spacetime
   * @returns {Number|null} 累计辰数
   */
  static _absGameHours(st) {
    if (!st || st.year == null) return null;
    const { TIME_HIERARCHY, toTotalYears } = require('../config/time-hierarchy');
    const hoursPerYear = TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH * TIME_HIERARCHY.HOUR_PER_DAY;
    return toTotalYears(st) * hoursPerYear;
  }

  /**
   * ★B3（TD-20261127-ACTORLIFE §十二.2-A）：入场首轮「来路」层
   *
   * 与旧观外生活（`_buildCollapseLayer` / `offstageHints`）**不是同一件东西**：
   *   · 来路 = 最近一段「终点 = 当前场」的 move 珠（辰差 ≤ `ARRIVAL_WINDOW_CHEN`）——
   *     只给导演一行「近程」，**每次入场一次**；
   *   · 旧生活 = 观外 move/缘遇/行事——B3 起**不再进在场导演/标准**（Q5 另批，`present:false` 才渲染）。
   *
   * 首轮门（一次性消费）：该角色还有"未坍缩/可再坍缩"的 offstage 珠 ⇒ 这是入场首轮；
   *   命中则**整批**回写该角色**全部**未坍缩 offstage 珠的坍缩锚
   *   ⇒ 修旧实现 `limit(5)` 的"积压逐轮排空"（B3 §十二.1：原设计期望一次）。
   *
   * 未命中 ⇒ 无 `arrivalHints`，且**不动** offstage（留 Q5）。
   * 失败语义：查询/回写异常由调用方 try/catch 降级；回写失败只 warn，不吞已产出的来路。
   *
   * @param {Object} p
   * @param {String} p.gameId
   * @param {String} p.saveId
   * @param {Array<String>} p.characterIds - **在场**角色 id
   * @param {String} p.sceneId - 当前场景 id（move 终点必须等于它）
   * @param {Object|null} p.gameTime - 当前游戏时间；缺 ⇒ 不产来路（宁缺不混历法）
   * @returns {Object} { [characterId]: { summary: String, movedAtSpacetime: Object|null } }
   */
  static async _buildArrivalHints({ gameId, saveId, characterIds, sceneId, gameTime = null }) {
    const hints = {};
    if (!gameId || !saveId || !sceneId) return hints;
    if (!Array.isArray(characterIds) || !characterIds.length) return hints;
    if (!gameTime || gameTime.year == null) return hints;   // 无游戏钟 ⇒ 不产来路

    const nowHours = this._absGameHours(gameTime);
    if (nowHours === null) return hints;

    const { ChronicleV2 } = require('../models');
    const { freshOr, nowDays } = this._offstageFreshOr(gameTime);
    const collapseUpdate = this._offstageCollapseUpdate(nowDays);

    for (const charId of characterIds) {
      // 1) 最近写入的一小批「终点 = 当前场」的 move 珠；
      //    再按**游戏时辰**选最新（createdAt 可能因观外回溯/补录与游戏时序不一致）
      const moves = await ChronicleV2.find({
        gameId, saveId,
        ownerType: 'character',
        ownerId: charId,
        eventType: 'move',
        'spacetime.sceneId': sceneId
      }).sort({ createdAt: -1 }).limit(ARRIVAL_MOVE_LOOKBACK).lean();

      let latest = null;
      let latestHours = null;
      for (const m of moves) {
        const h = this._absGameHours(m.spacetime);
        if (h === null) continue;
        if (latestHours === null || h > latestHours) { latest = m; latestHours = h; }
      }
      if (!latest) continue;
      // summary 为空 ⇒ 来了也讲不出"从何处走来"：按未命中处理（不消费 offstage，不产空段锚点）
      const latestSummary = String(latest.summary || '').trim();
      if (!latestSummary) continue;

      // 2) B3.1：到达锚——长途 move 的 spacetime 是**启程时刻**，不能直接当到达窗口；
      //    到达 action（arrivedSceneId=当前场 + phase='P3'）的 spacetime 才是到达时辰（结算时刻）。
      //    ★同趟校验：action.metadata.actionId 优先找同趟 move（clientRequestId=npc-action:<id> /
      //      npcMovementMeta.actionId）；无链接键（如 3516 林婉）时，仅在「move→action 之间没有
      //      另一次到达 action」时保守配对；有 intervening 到达 ⇒ 视为不同趟，不产来路（防假来路）。
      const actions = await ChronicleV2.find({
        gameId, saveId,
        ownerType: 'character',
        ownerId: charId,
        eventType: 'action',
        'metadata.arrivedSceneId': sceneId,
        'metadata.phase': 'P3'
      }).sort({ createdAt: -1 }).limit(ARRIVAL_ACTION_LOOKBACK).lean();

      let arrival = null;
      let arrivalHours = null;
      for (const a of actions) {
        const h = this._absGameHours(a.spacetime);
        if (h === null) continue;
        if (arrivalHours === null || h > arrivalHours) { arrival = a; arrivalHours = h; }
      }

      let sourceMove = latest;
      let anchorHours = latestHours;
      if (arrivalHours !== null && arrivalHours > latestHours) {
        const actionId = String(arrival?.metadata?.actionId || '').trim();
        let linkedMove = null;
        if (actionId) {
          const linkedRows = await ChronicleV2.find({
            gameId, saveId,
            ownerType: 'character',
            ownerId: charId,
            eventType: 'move',
            'spacetime.sceneId': sceneId,
            $or: [
              // ★B3.1 真跨趟键：chronicle-v2 顶层字段（不是 metadata）
              { clientRequestId: `npc-action:${actionId}` },
              { 'npcMovementMeta.actionId': actionId }
            ]
          }).sort({ createdAt: -1 }).limit(1).lean();
          linkedMove = (linkedRows || [])[0] || null;
        }
        const intervening = actions.some((a) => {
          const h = this._absGameHours(a.spacetime);
          return h !== null && h > latestHours && h < arrivalHours;
        });
        if (linkedMove || !intervening) {
          if (linkedMove) sourceMove = linkedMove;
          anchorHours = arrivalHours;
        }
      }
      const summary = String(sourceMove.summary || '').trim();
      if (!summary) continue;

      // 3) 窗口：与当前时刻的辰差 ≤ ARRIVAL_WINDOW_CHEN（取绝对值：未来偏一点也算同刻）
      if (Math.abs(nowHours - anchorHours) > ARRIVAL_WINDOW_CHEN + 1e-6) continue;

      // 4) 首轮门：还有"未坍缩/可再坍缩"的观外珠 ⇒ 入场首轮；已坍缩过 ⇒ 不重复出来路
      const offstageBeads = await ChronicleV2.find({
        gameId, saveId,
        ownerType: 'character',
        ownerId: charId,
        'metadata.offstage': true,
        $or: freshOr
      }).lean();
      if (!offstageBeads.length) continue;

      hints[charId] = {
        summary,
        movedAtSpacetime: sourceMove.spacetime || null
      };

      // 5) **整批**回写（不再 limit 5）：一次性排空该角色全部未坍缩观外珠（B3 修积压）
      try {
        await ChronicleV2.updateMany(
          { _id: { $in: offstageBeads.map(b => b._id) } },
          collapseUpdate
        );
      } catch (writeErr) {
        Logger.warn('[Arrival] offstage 整批坍缩回写失败（非阻塞·来路已产）:', writeErr.message);
      }
    }
    return hints;
  }

  /**
   * 坍缩层（SPRINT-32-P1 + TD-CB-P1B G3 升级）：读取观外珠子 → 解压为叙事材料
   *
   * ★B3（2026-11-27）起**本批无生产方**：在场角色改走 `_buildArrivalHints`（来路，不入
   * `offstageHints`）；本函数**保留**给未来 Q5「不在场背景层」（`present:false` 层才渲染旧 life）。
   *   ⇒ 不删、不改其对外的 `{movements,couplings,activities}` 契约；单测仍直接驱动本函数。
   *
   * 查询：每个在场角色的观外珠子（metadata.offstage=true）
   *   ├─ collapsedAt 未显（潜龙之态——从未坍缩）
   *   └─ collapsedAt 已超遗忘阈值（久远可再坍缩——回忆重塑）
   * 解压：移动轨迹 → movements；NPC×NPC 耦合 → couplings；日程活动 → activities
   *      （SPRINT-GUANWAI-P1，rule-activity 产出的 activityMeta 珠；每角色最多 5 珠、各 3 条）
   * 回写：collapsedAt（记录回忆时刻，不排除）+ accessStats.count+1（巩固度=回忆次数）
   *       fire-and-forget，不阻塞构建
   *
   * TD-CB-P1B G3 哲学：坍缩=回忆——刚坍缩的珠降权（新鲜度），久远的可再坍缩（遗忘曲线）。
   * 详见 docs/元册/META-20260805-EXTENSION §四（回忆重塑）/ docs/运志/TD-CB-P1B-20260805。
   *
   * @returns {Object} { [characterId]: { schedule, movements[], couplings[{with, what}], activities[{activity, location, summary}] } }
   */
  static async _buildCollapseLayer({ gameId, saveId, characterIds, sceneId, gameTime = null }) {
    const { ChronicleV2, Character } = require('../models');
    const hints = {};

    // TD-CB-P1B G3 / ★BATCH G：判据集收回 `_offstageFreshOr`（唯一来源·与 `_buildArrivalHints` 共用）
    const { freshOr, nowDays } = this._offstageFreshOr(gameTime);

    for (const charId of characterIds) {
      const offstageBeads = await ChronicleV2.find({
        gameId, saveId,
        ownerType: 'character',
        ownerId: charId,
        'metadata.offstage': true,
        $or: freshOr
      }).sort({ createdAt: -1 }).limit(5).lean();

      if (!offstageBeads.length) continue;

      const hint = { schedule: '', movements: [], couplings: [], activities: [] };
      for (const bead of offstageBeads) {
        // 移动轨迹（rule-move 产出 eventType='move'）
        if (bead.eventType === 'move' && hint.movements.length < 3) {
          hint.movements.push(bead.summary || '移步他处');
        }
        // NPC×NPC 耦合（rule-spatialAffinity 产出，metadata.coupledWith 记录对象）
        if (bead.metadata?.coupledWith?.length && hint.couplings.length < 3) {
          for (const otherId of bead.metadata.coupledWith) {
            if (hint.couplings.length < 3) {
              // SPRINT-GUANWAI-P2：judgmentTendency 存在时前缀解压（「切磋平辈·{summary}」），
              // 让坍缩层 Prompt 携带象数判定语义；无判定素材照旧仅 summary
              const tendency = bead.metadata?.socialMeta?.judgmentTendency;
              hint.couplings.push({
                with: otherId,
                what: tendency ? `${tendency}·${bead.summary || ''}` : (bead.summary || '')
              });
            }
          }
        }
        // 日程活动（SPRINT-GUANWAI-P1：rule-activity 产出 / rule-move 遵循日程时同构携带）
        // 消费暗卫 F1 修复：move 珠的 activityMeta 也进 activities——移动日「她在做什么」
        // 应对玩家可见（近程=从哪来，行事=在做什么，互补不冗余）。
        // move 珠 summary 是移动文本（已由 movements 行覆盖），activities 只取活动要素，
        // summary 留空 → 渲染端回退「正在{activity}」；同 activity+location 去重防双珠冗余
        const am = bead.metadata?.activityMeta;
        if (am?.activity && hint.activities.length < 3
            && !hint.activities.some(a => a.activity === am.activity && a.location === (am.location || ''))) {
          hint.activities.push({
            activity: am.activity,
            location: am.location || '',
            summary: bead.eventType === 'move' ? '' : (bead.summary || '')
          });
        }
      }

      // 坍缩后回写（异步 fire-and-forget——不阻塞上下文构建）
      // TD-CB-P1B G3：collapsedAt 记录回忆时刻（不排除，折中版核心）
      // accessStats.count+1 = FadeMem 巩固度（回忆次数=生命力刻度）
      // 载荷收回 `_offstageCollapseUpdate`（唯一来源·与 `_buildArrivalHints` 整批回写共用）
      const beadIds = offstageBeads.map(b => b._id);
      ChronicleV2.updateMany(
        { _id: { $in: beadIds } },
        this._offstageCollapseUpdate(nowDays)
      ).catch(err => Logger.warn('[Collapse] collapsedAt/accessStats 回写失败（非阻塞）:', err.message));

      hints[charId] = hint;
    }

    // F4（消费暗卫反审）：couplings.with 是 entityId（ObjectId 串），直接渲染会泄露原始 ID
    // 进玩家可见叙事——批量解析为角色名（rule-spatialAffinity 写入的是 Character._id）
    const couplingIds = new Set();
    for (const h of Object.values(hints)) {
      for (const c of h.couplings) couplingIds.add(c.with);
    }
    if (couplingIds.size) {
      try {
        const chars = await Character.find({ _id: { $in: [...couplingIds] } })
          .select('name characterName').lean();
        const nameMap = new Map(chars.map(c => [String(c._id), c.characterName || c.name]));
        for (const h of Object.values(hints)) {
          for (const c of h.couplings) {
            c.with = nameMap.get(c.with) || c.with;
          }
        }
      } catch (nameErr) {
        Logger.warn('[Collapse] 耦合对象名称解析失败（保留原 ID）:', nameErr.message);
      }
    }

    // 观外实测探针（延迟到名字解析后打——charId 换角色名，实测可读）
    try {
      const charIds = Object.keys(hints).filter(id =>
        hints[id].movements.length || hints[id].couplings.length || hints[id].activities.length);
      if (charIds.length) {
        const chars = await Character.find({ characterId: { $in: charIds } }).select('name characterName characterId').lean();
        const charNameMap = new Map(chars.map(c => [c.characterId, c.characterName || c.name]));
        for (const id of charIds) {
          const h = hints[id];
          probe('消费-坍缩层', `角色 ${charNameMap.get(id) || id} | 移动×${h.movements.length} 耦合×${h.couplings.length} 活动×${h.activities.length}${h.couplings[0] ? ` | 首耦合=${h.couplings[0].what.slice(0, 40)}` : ''}`);
        }
      }
    } catch (_) { /* 探针失败静默 */ }

    return hints;
  }
}

module.exports = SharedContextBuilder;
