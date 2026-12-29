const Logger = require('../utils/logger');
// ★TD-20261019-CONDENSED-CARRIER P0：凝缩态的「地」落在 `usersaves.data.worldState.positionTrail`
//   （`worldState` 是 Mixed ⇒ 零 schema 改动）；与 `ChronicleV2` 同一个 models 入口，不另起连接。
const { ChronicleV2, UserSave } = require('../models');
const chronicleService = require('./chronicleService');
const SceneTopologyService = require('./sceneTopologyService');
const SceneNameResolver = require('./sceneNameResolver');
const BreathController = require('./breathController');
// ★TD-20261018-MOVESTATE P1-c：移动珠的 yaoProfile 用统一构建器（createEmpty ⇒ 六爻留空的空壳），
//   不手拼对象——手拼会漏字段/漏 contextHint，且未来 schema 加字段时收口点会分裂（判例「影子权威」）。
const YaoProfileBuilder = require('./yaoProfileBuilder');
// ★TD-20261026-V2（M2）：移动珠 summary 改用「点题」纯函数（规则兜底；不新造服务/模块）
const NarrativeLedger = require('./narrativeLedger');
// TD-20260915-MOVEMENT-PHASE 案C：phase 词表单源化——一律引用 constants/beadExpansion 基座，禁止字面量
const { MOVEMENT_PHASE, MOVEMENT_FAILURE } = require('../constants/beadExpansion');
// ★TD-20261019-MOVESTATE P2（二级回退宿主守卫）：游戏时窗只走**权威时间轴**
//   `toTotalYears` ＋ `LAYER_SPAN_YEARS.hour`（辰↔年的唯一派生量）；`isLayerAnchorSpacetime` 是
//   「层锚占位 vs 实时刻」的唯一形态判别（框架珠 `hour=-1` 不是时刻，不能被当"上一颗"）。
//   本文件不另写换算常量（判例㉑：一处实现）。
const { toTotalYears, LAYER_SPAN_YEARS, isLayerAnchorSpacetime } = require('../config/time-hierarchy');

/**
 * ★TD-20261019-MOVESTATE P2 · 二级回退宿主的三条守卫（雷 2026-10-19 裁乙案）
 *
 * `_findSaveLevelCondensedHost` 从"该存档最近一颗非 movement 珠"收紧为"**能承载附言的叙事珠**"。
 * 病（父级真机实读 `mem_1792313348583_7328`）：该档最近 10 颗全是
 * `state_change / celestial_change / faction_change / qi_tide`，flesh 空、`narrativeDensity=skeleton`、
 * summary「时间推进 1 时辰」⇒ 附言写进去**依然看不见**，比没写更糟（脏数据）。
 *
 * ## 守卫①：flesh 非空
 * 附言是**一行正文**，必须挂在有正文的珠上；没有正文承载 ⇒ 连"看不见"都谈不上，是把叙事写进空壳。
 * ★不用 `narrativeDensity` 当判据：真机实测有"已填血肉却仍标 skeleton"的珠（写完未回改）
 *   ——`tests/qianlong-gaps.test.js:129` 已把它钉为**不可信字段**；flesh 是实物，density 是标签。
 *
 * ## 守卫②：**白名单**（不是黑名单）—— `dialogue` / `consolidated` / `yaobian`
 * · 为什么不选黑名单：真库今天只暴露了 4 种系统珠（state_change/celestial_change/faction_change/qi_tide），
 *   但 `models/chronicle-v2.js` 的 eventType 枚举有 20+ 值（world_event/catastrophe/silence/
 *   faction_month/scene_enter/star_resonance/reflection…）。黑名单只挡住**今天观察到的**那几种，
 *   明天新增一种系统珠就**静默重开这个洞**；白名单把"能承载叙事"写成**有限集合**，
 *   新增事件类型默认**不被信任**（要进白名单必须显式改这里——一次评审，而不是一次遗忘）。
 * · 白名单的三项有真库依据：父级实测该档"能承载附言的候选（flesh 非空）=150"，
 *   分布 `consolidated|scene=127 · yaobian|scene=20 · dialogue|scene=2 · subjective_sensing|scene=1`
 *   ⇒ 前三项覆盖 **149/150**；白名单不是拍脑袋收窄，而是**按实测分布**收口。
 * · ★`subjective_sensing` 刻意**不收**：那是"她的私念"（`models/chronicle-v2.js` 该枚举注释逐字：
 *   「承载『她刚才在想什么』的内心活动，不呈现给玩家」），不是"她走过的路"。
 *   把移动附言写进主观珠 = **语义污染**（观测台/主观记忆链会把一段位移误读成她的内心活动）。
 *
 * ## 守卫③：游戏时窗 12 辰（推导见 `_findSaveLevelCondensedHost`）
 *
 * @type {ReadonlyArray<string>}
 */
const CONDENSED_HOST_EVENT_TYPES = Object.freeze(['dialogue', 'consolidated', 'yaobian']);

/** 二级回退宿主必须落在**最近 12 辰**内（雷 2026-10-19 裁乙案；推导见 `_findSaveLevelCondensedHost`） */
const CONDENSED_HOST_WINDOW_HOURS = 12;

/**
 * 游戏轴候选扫描上限（安全超集·**不是**窗判据）。
 * 与 `routes/movement.js:48` 的 `RESPOND_RESOLVE_CANDIDATE_LIMIT` 同法：查询只负责"给我一批最近的"，
 * "在不在窗内"由 JS 用权威时间轴判——把窗塞进 Mongo 查询会需要另写一套历法算式（第二套口径）。
 */
const CONDENSED_HOST_CANDIDATE_LIMIT = 200;

/**
 * ★P2 2026-10-19 反核后修 · 挂珠失败时写进 `positionTrail` 条目的**可见提示**。
 *
 * 为什么需要它：`hostBeadEntryId=null` 只说明"没挂上"，但读侧（观测台/地图窗）在真机事故后
 * 必须能让玩家/排查者一眼看出"这次位移记下来了，只是没有附言"，而不是把空白误读成"她一路无话"。
 * ★放在 `positionTrail` 条目上是 **additive**：条目形状早已定型（`ownerType/ownerId/clientRequestId`），
 *   生产当时只有 1 条 ⇒ 旧条目没有本键也可容忍（读侧按 `undefined` 退化为同一句提示），零迁移。
 */
const CONDENSED_ATTACH_FAILED_NOTE = '未附言·轨迹已记';

/** 浮点噪声容差（辰）：`toTotalYears` 的 (day-1)/360 往返会产生 1e-16 级尾差（同 `toGameDayAxis` 注释） */
const HOUR_EPSILON = 1e-6;

/**
 * ★TD-20261019-CONDENSED-CARRIER P0 · `positionTrail` 的环形上限（设计稿 §5.2）
 *
 * 为什么是 12：与凝缩态宿主的「12 辰窗」同数——一次凝缩位移的语义量级就是一个时辰窗。
 * N 与窗对齐，读侧按"最近 12 辰"筛 trail 时不必再考虑"第 13 条会不会其实还在窗内"。
 * 淘汰：`$push` 带 `$slice: -12`，由 MongoDB **在服务端原子截断**、从头部丢最旧一条。
 */
const POSITION_TRAIL_MAX = 12;

/**
 * MovementBeadEngine - 移动辰珠按息聚合写入引擎
 * 职责：
 *   - 推导移动路径卦象
 *   - 按息生成 segments 数组
 *   - 写入单颗 beadType='movement' 的辰珠
 *   - 支持事后识别：AI 自由生成，系统检测后追加息数
 *   - 支持按息追加 segment
 *
 * 核心设计：一次移动 = 一颗辰珠，内部用 segments 展开多息
 */
class MovementBeadEngine {

  /**
   * 执行一次完整的移动辰珠写入流程（凝缩态版本）
   * 凝缩态：1 息，直接写入单颗珠子，不走多息循环
   *
   * P3-CB 扩展：支持 ownerType='character'，用于 NPC offstage 移动珠 fallback 生成
   *
   * @param {Object} params
   * @returns {Promise<Object>} 写入后的 ChronicleV2 珠子
   */
  static async recordMovement({
    fromScene,
    toScene,
    entities = [],
    gameId,
    saveId,
    gameTime,
    playerId,
    segments = [],
    isCondensed = false,
    // ★TD-20261018-MOVESTATE P1-c：象态判定结果（由**写入口**先判、再传入）。
    //   为什么不在本函数里自己调 `deriveMovementState`：
    //   ① 本函数会被事务内调用（`/move`），而 derive 要查场景表——重复查库会拉长持锁
    //     （见上方 `session` 注释里已登记的「事务内查整表」残余风险）；
    //   ② 写入口已经判过一次（凝缩态的判定结果还决定「建不建珠」），再判一次就是两处各判一套
    //     —— 本批的红线是「判据只有一处实现」，不是「同一请求查两遍」。
    //   缺省 null ⇒ yaoProfile.hexagram 留空（**诚实**：没有象就不装象），与改前行为等价。
    movementState = null,
    ownerType = 'player',
    ownerId = null,
    npcMovementMeta = null,
    clientRequestId = null,
    // ★TD-20261018-MOVESESSION（轴 A-1 前置 · 雷 2026-10-18「session 的前置可以先做」）
    //   ── 为什么加：`/move` 全程在 `withTransaction` 内，而本函数原先调
    //      `chronicleService.record(recordPayload)` **不带 session** ⇒ 珠会写到**事务外**：
    //      ①事务回滚 ⇒ 珠仍在（**脏珠**）②`_writeFailureEvidence` 的存证珠也在外面。
    //   ── 口径：**默认 null = 逐字等于改前**（现有 4 处调用方零改动）；
    //      事务内调用方显式传 `{ session }` 才进事务。
    //   ── ★残留风险（本批不治·已登记）：本函数内部的 `buildMovementMeta` 会走
    //      `SceneTopologyService.getPath`（`SceneModel.find` **整游戏场景表**）⇒ 在事务内调用会**拉长持锁**。
    //      真解是"事务外预构建 meta、事务内只写一次"（`gameTime` 在 `buildMovementMeta` 内未被使用 ⇒ 可预构建），
    //      属**另案**（见 `HANDOFF-TO-MAINLINE` §五 B2）。
    session = null
  }) {
    try {
      const effectiveOwnerType = ownerType || 'player';
      const effectiveOwnerId = ownerId || playerId;

      // ★TD-20261018-MOVESTATE P1-c：移动珠的「象」在这里一次成型（所有移动珠共用，含 NPC 观外）。
      //   为什么放在 `recordMovement` 而不是各调用方各填：三条生产路径（同行 / 观外 / 将来 /move）
      //   都要有象，各填一次必然漂移（本批普查已见 `isCondensed` 四处口径各不相同的教训）。
      const yaoProfile = this._buildMovementYaoProfile(effectiveOwnerType, movementState);

      const { movementMeta, finalSegments } = await this.buildMovementMeta({
        fromScene,
        toScene,
        entities,
        gameTime,
        segments,
        isCondensed,
        gameId // GW-013 工序4：展示名缓存按 gameId 命名空间预热（消费暗卫：修复 _any 命名空间错配）
      });

      // 6. 写入单颗辰珠
      // GW-013 工序4/消费暗卫：summary 用展示名（拼音 sceneId 永不进珠）
      const fromDisplayName = await SceneNameResolver.resolve(gameId, fromScene);
      const toDisplayName = await SceneNameResolver.resolve(gameId, toScene);
      const recordPayload = {
        gameId,
        saveId,
        ownerType: effectiveOwnerType,
        ownerId: effectiveOwnerId,
        eventType: 'move',
        beadType: 'movement',
        spacetime: { ...gameTime, sceneId: toScene },
        // ★TD-20261026-V2（M2）：点题行（规则兜底·零 AI）。开程时 actual=0、尾巴未知 ⇒ 只写结构位；
        //   封珠收口会再用真实息数/语义尾巴重写一次（`playerMovementBeadService._refineSealedMovementSummary`）。
        //   ★兼容红线：仍以「从…前往…」开头（`recallByTimeWindow.js:180` 正则 + 令文 §四 P-3）。
        summary: NarrativeLedger.buildMovementPointLine({
          handoff: {
            fromSceneName: fromDisplayName,
            toSceneName: toDisplayName,
            participants: (movementMeta && Array.isArray(movementMeta.participants))
              ? movementMeta.participants
              : (Array.isArray(entities) ? entities.map(e => e && (e.id || e.characterId) || e) : [])
          },
          actualBreaths: 0,
          plannedBreaths: Number(movementMeta && movementMeta.breathCount) || 0
        }),
        flesh: finalSegments.map(s => s.text).join('\n'),
        content: {
          type: 'movement',
          segments: finalSegments
        },
        movementMeta,
        // ★P1-c：象随珠走（hexagram=抵达卦 · yaoArray 刻意留空 · 理由见 `_buildMovementYaoProfile`）。
        //   `chronicleService.record` 只会在「hexagram 与 birthSnapshot 皆空」时重建 yaoProfile
        //   ⇒ 有卦时本对象原样落库；缺卦时被重建为空壳（= 不进共振池，诚实）。
        yaoProfile,
        beadManifest: {
          isMovement: true,
          totalBreaths: movementMeta.breathCount,
          isCondensed: movementMeta.isCondensed,
          isIncomplete: movementMeta.isIncomplete
        },
        sceneId: toScene
      };

      if (npcMovementMeta) {
        recordPayload.npcMovementMeta = npcMovementMeta;
      }

      // ★TD-20260916-MOVEMENT-TRUST S1：请求级幂等键随珠落库
      //   （`{saveId, clientRequestId}` sparse unique ⇒ 并发下第二笔被 DB 拒绝）
      // ★只能"有值才写"：`clientRequestId: null` 会被 sparse 索引**收录**（sparse 只排除缺失），
      //   从而让两颗**无 key** 的珠互撞 E11000（实测）。故空值一律不写该键。
      if (clientRequestId) {
        recordPayload.clientRequestId = clientRequestId;
      }

      // ★TD-20261018-MOVESESSION：`session` 原样透传 ——
      //   · 传了就进事务（`chronicleService.record` 的 `options.session` 支会把 save 挂到该 session）；
      //   · 不传（null）⇒ `chronicleService.record:479` 的 `options.session || null` 取到 null
      //     ⇒ **逐字等于改前行为**（4 处既有调用方零改动）。
      const result = await chronicleService.record(recordPayload, { session });
      // ★★S1/S2 实测抓获（批三）：`chronicleService.record` 返回的是 **mongoose Document**，
      //   而调用方一律用 `{...bead}` 取字段 —— **Document 的字段不是 own property，展开会丢**！
      //   实测：`{...doc}` ⇒ `{ $__, _doc, $errors, $isNew }` ⇒ `bead.entryId === undefined`
      //   ⇒ 下游 `chronicleService.update(bead.entryId, ...)` 被 `if (bead?.entryId)` 静默跳过
      //     ⇒ **metadata（含初息纳象 initialHexagram/resonance）从未落到珠上**。
      //   （既有测试用 mock 的"纯对象"回包 ⇒ 形状盲区掩盖了它·判例「假形状」）
      //   ⇒ 在**引擎边界**统一归一为纯对象（唯一入口·调用方无需各自 toObject）。
      const normalized = (result && typeof result.toObject === 'function')
        ? result.toObject()
        : { ...(result || {}) };

      Logger.info(`[MovementBeadEngine] 移动辰珠写入成功: ${fromScene} → ${toScene}, ${movementMeta.breathCount} 息, ownerType=${effectiveOwnerType}`);
      return normalized;

    } catch (error) {
      // ★S1 幂等（并发路径）：同一 `clientRequestId` 的第二笔撞唯一索引 ⇒ **不是失败**，
      //   而是"这次请求的珠已经在了" ⇒ 取回既有珠返回（不抛、不落 #5b 失败存证珠）。
      //   ★必须在 `_writeFailureEvidence` 之前短路，否则并发重放会多出一颗"凝缩存证珠"。
      if (clientRequestId && (error?.code === 11000 || /E11000/.test(String(error?.message)))) {
        try {
          const existing = await ChronicleV2.findOne({ saveId, clientRequestId }).lean();
          if (existing) {
            Logger.info(`[MovementBeadEngine] 幂等命中（并发唯一索引）：entryId=${existing.entryId} req=${clientRequestId}`);
            return { ...existing, idempotentHit: true };
          }
        } catch (lookupErr) {
          Logger.warn('[MovementBeadEngine] 幂等命中回查失败:', lookupErr.message);
        }
      }

      Logger.error('[MovementBeadEngine] 移动辰珠写入失败:', error.message);
      // TD-20260915-MOVEMENT-PHASE #5b（雷 2026-09-15 定音：补偿降级写）——
      // 落一颗凝缩存证珠，保住「该次移动发生过」的证据链；原错误仍上抛（调用方知情权不变）。
      // ★TD-20261018-MOVESESSION：失败存证珠也要带 session ——
      //   否则主珠回滚了、存证珠却留在外面（"脏存证"），排查时会看到一颗没有对应事件的珠。
      await this._writeFailureEvidence({ fromScene, toScene, gameId, saveId, gameTime, ownerType, ownerId: ownerId || playerId, error, session });
      throw error;
    }
  }

  /**
   * ★TD-20261018-MOVESTATE P0 · 移动象态判定（凝缩态 / 流动态）
   *
   * 为什么要有这一个函数：`元册 21 §2.1` 的判定法则只有一条
   *   「出发场景卦 == 抵达场景卦 ⇒ 凝缩态；否则 ⇒ 流动态」，
   * 而今天全仓 `isCondensed` 有 4 处互不相同的算式（息数≤1 / 恒 false / 恒 true / breathCount===1），
   * **没有一处是"比卦"得来的**。象态决定的是「这颗珠该不该存在」
   * （`元册 21:135` 凝缩态不生成独立辰珠）——各处各写一套，就会分裂成
   * "同一段路，同行路径判流动态建珠、观外路径判凝缩态不建珠"。
   * ⇒ ★**这是象态判定的唯一实现**：`/move`、同行（`playerMovementBeadService`）、
   *   NPC 观外（`dialogueBeadService.expandOffstageMovement`）、
   *   封珠后按 `positionChanged` 自动生成（同一条 `expandOffstageMovement`）
   *   **四处都必须调它，不许各写一套**。
   *
   * ★边界（保守回流动态，不许猜）：任一场景取不到卦 ⇒ `{state:'flow', reason:'hexagram-unavailable'}`。
   *   为什么"取不到"不能猜凝缩：凝缩态意味着**不建珠**，猜错的代价是**丢一颗珠**；
   *   猜成流动态最多多建一颗（可事后凝练/观测台可见）——两害相权，缺卦一律回流动态。
   *
   * 本函数**只判定**：不建珠、不写库、不改调用方状态；何时分叉由接入批次决定。
   *
   * @param {Object} p
   * @param {String} p.fromScene 出发场景 ID
   * @param {String} p.toScene 抵达场景 ID
   * @param {String|null} [p.gameId] 游戏 ID（多游戏隔离；缺省走旧行为）
   * @returns {Promise<{state:'condensed'|'flow', fromHexagram:string, toHexagram:string, reason?:string}>}
   */
  static async deriveMovementState({ fromScene, toScene, gameId = null } = {}) {
    // `getSceneHexagram` 自身已 catch 并返回 null；这里再包一层是为了
    // "桩抛错 / 未来换实现抛错"也不猜——边界只认"名字取到了没有"。
    const readName = async (sceneId) => {
      if (!sceneId) return '';
      try {
        const hex = await SceneTopologyService.getSceneHexagram(sceneId, gameId);
        return hex?.name || '';
      } catch (e) {
        Logger.warn('[MovementBeadEngine] 象态判定取卦失败:', e.message);
        return '';
      }
    };

    // 两卦都取到才允许比较：只有一边有名字时，"相等/不等"都无从谈起。
    const [fromHexagram, toHexagram] = await Promise.all([
      readName(fromScene),
      readName(toScene)
    ]);

    if (!fromHexagram || !toHexagram) {
      return { state: 'flow', reason: 'hexagram-unavailable', fromHexagram, toHexagram };
    }

    return {
      state: fromHexagram === toHexagram ? 'condensed' : 'flow',
      fromHexagram,
      toHexagram
    };
  }

  /**
   * ★TD-20261018-MOVESTATE P1-c · 移动珠的 yaoProfile（一处收口）
   *
   * 两条**雷 2026-10-18 已裁**，不再讨论、也不要"改良"：
   *   1. `hexagram` = **抵达卦**。依据 `元册 21:88`「同人的影响在消退，**大有的影响尚未抵达**」
   *      ⇒ 移动结束后站的是卦 B；`元册 21:91`「**爻位的锚定暂时松脱**」⇒ 起点卦已失效，
   *      拿它去做共振没有意义。★信息不丢：出发卦仍由 `movementMeta.pathHexagram`（现有字段）
   *      承载 —— 两卦各得其所，零字段冲突。
   *   2. `yaoArray` **刻意留空**（= `createEmpty` 的六个 0）。移动没有六爻；
   *      `元册 25:114` 的「三段对应初/人/上」是**叙事隐喻、不是真爻**（雷原话：「这是叙事上的隐喻」）
   *      ⇒ **不做**「三段 ↔ 三爻」映射。留空就是正确形状，不是待办。
   *
   * ★**不许拼成 `"A→B"`**：`xiangResonance.js:132-134` 的 `scoreSameHexagram` 是**严格相等**
   *   （同卦才给 1.0），`:74` 还要用卦名 `getHexagramLineBits(卦名)` **反解六爻** ——
   *   拼串会让"同卦层"与"六爻反解"两头都取不到。
   *
   * @param {String} ownerType - 'player' | 'character' | ...（决定 contextHint）
   * @param {{toHexagram?:String}|null} movementState - `deriveMovementState` 的返回值
   * @returns {Object} 可直接落库的 yaoProfile
   */
  static _buildMovementYaoProfile(ownerType, movementState) {
    const yp = YaoProfileBuilder.createEmpty(ownerType || 'player');
    // 缺卦（`deriveMovementState` 的 `hexagram-unavailable`）⇒ 留空。
    //   为什么宁可空：空 hexagram 会被共振池 `xiangResonance.js:69` 直接丢弃（= 无象可参）；
    //   而如果拿出发卦来"补位"，就是给一颗**还没抵达**的珠贴上假象 —— 比空着更坏（本令 §二）。
    yp.hexagram = movementState?.toHexagram || '';
    return yp;
  }

  /**
   * ★TD-20261018-MOVESTATE P1-b · 凝缩态不建珠：把过渡文本写成「上一颗场景珠」的**末尾附言**
   *
   * 依据 `元册 21:135-136`：「凝缩态移动**不生成独立辰珠**」「移动的过渡文本作为上一颗场景珠子的
   * **末尾附言**」。凝缩 = 同一场域卦内的位移，不承载叙事，只负责让位移不黑屏。
   *
   * **为什么落 `movementMeta` 而不是新造载体**（同令 §10.3 雷定音的判据：方便追溯 + 防工程熵增）：
   *   · `movementMeta` 已实测能落库（V0：46/46 颗全落、10 键全在）⇒ **零新载体/零新枚举/零新字段**；
   *   · `movementMeta.isCondensed=true` 可直接 grep，且与流动态**共用同一字段**（不分裂成两个真源）。
   *
   * **为什么「上一颗」显式优先、再按两级回查**（甲案 · 2026-10-19 真机缺口补）：
   *   · 封珠路径（`expandOffstageMovement`）手里就有**刚封的那颗角色珠** —— 它就是逐字的「上一颗」，
   *     显式传入最准（回查可能张冠李戴到同场景别的角色）；
   *   · 一级：同行路径（`createCompanionMovement`）没有现成珠子可传，回查「出发场景里最近的一颗
   *     非移动珠」；
   *   · ★二级：一级找不到 ⇒ 回查「**该存档**最近一颗非 movement 珠（不限场景）」。
   *     依据 `元册 21:136` 逐字只说"上一颗"、**没有限定"同一场景"**；真机案
   *     （`mem_1792313348583_7328`）野味轩零颗非移动珠 ⇒ 一级恒空 ⇒ 附言静默丢失。
   *     二级把"上一颗"还原成时间轴上的上一颗，而不是把它误读成"同场景上一颗"。
   *   · 两级都**排除移动珠/移动事件**（否则会把附言写到上一次的移动记录上，越写越乱）。
   *
   * ★两级都找不到宿主珠 ⇒ **不建珠、也不伪造宿主**：只记 warn + 返回 `appended:false`。
   *   宁可这一段位移在辰级不可见，也不许为它凭空造一颗珠去违背「凝缩态不建珠」。
   * ★宿主来源必须可辨：回包带 `hostLevel`（explicit/from-scene/save）与 `hostSceneId`，
   *   埋点带 `movement-condensed-fallback`（二级命中）/ `movement-condensed-no-host`（两级皆空）；
   *   否则下次再出"附言落在别处"仍然只能反查库（2026-10-19 的教训）。
   *
   * ★★TD-20261019-MOVESTATE P2（雷 2026-10-19 裁乙案）· **二级回退加宿主守卫 + 游戏时窗**：
   *   二级回退原先只排 movement/move，真机案里选中 skeleton 系统珠（「时间推进 1 时辰」）⇒ 附言
   *   写进去**依然看不见** = 比没写更糟（脏数据）。三条守卫（flesh 非空 / 事件类型白名单 /
   *   最近 12 辰）落在 `_findSaveLevelCondensedHost` 里；本函数只负责**把 `gameTime` 递下去**（窗基准）。
   *
   * ★`gameTime` 从哪来（为什么加形参，而不是让引擎自己取"当前时刻"）：
   *   · 引擎**没有**"当前时刻"的权威来源——`gameTime` 的唯一真源是存档
   *     `save.data.worldState.gameTime`。两个生产调用方本来都拿得到：
   *     `/invite`、`/respond` 从 save 取后传给 `createCompanionMovement`；
   *     `closeDialogue` 从 `saveData.worldState.gameTime` 取后传给 `expandOffstageMovement`。
   *   · 引擎若自己反查 UserSave，就是**第二份时刻口径**（影子权威），且凝缩路径要多一次读库。
   *   ⇒ 加形参、由调用方透传；缺省 `null` ⇒ **窗不可判**（fail-closed，见 `_findSaveLevelCondensedHost`）。
   *
   * ★★TD-20261018-MOVESTATE #2（P3 实测）· 请求级幂等：
   *   病：凝缩态**不建珠** ⇒ 没有珠携带顶层 `clientRequestId`（`{saveId, clientRequestId}`
   *   唯一索引无从生效）⇒ 同一请求重试两次 = **宿主 flesh 同一行追加两次**。
   *   修（选乙）：把请求标记写进宿主珠**已声明**的 `metadata`（Mixed ⇒ 无嵌套 strict，
   *   未声明键不会被剥；不新增 schema 字段）：
   *     `metadata.condensedMoves[] = {clientRequestId, transitionText, fromScene, toScene, appendedAt}`
   *   重投时先按 `metadata.condensedMoves.clientRequestId` 回查 ⇒ 命中即整段跳过。
   *   ★为什么不用 `movementMeta`：它是**声明式嵌套路径**，写未声明的键会被 strict 静默剥掉
   *     （P3 真模型内存实测）；乙零 schema 改动，且标记与 flesh 同珠同生命周期，追溯时同屏可见。
   *   ★为什么不选"写前查 flesh 末行"（丙）：两次**合法的**同路线凝缩（去了又回、再走一遍）
   *     会产出同一行文本 ⇒ 丙会把第二次真位移误判成重投（为了去重而吞事件）。
   *   ★残余边界（不假装解决）：两个**并发**的同 key 请求可能同时回查落空 ⇒ 仍各追加一行；
   *     这是本仓既有的 `flesh` read-modify-write 债（同批 16.2 登记），非本次新引入。
   *
   * ★★P2 追加（缺陷 2 · 无宿主重投）：上面这套标记**只存在于宿主珠**；"无宿主"的凝缩位移没有
   *   宿主珠可写 ⇒ 重投完全不受控。故同一个 `clientRequestId` 也写进 trail 条目，由
   *   `_recordCondensedPositionTrail` 在 `$push` 前查重；命中即整段早退（本方法在 trail 写入后
   *   立刻检查 `trail.deduped`）。**两层并存**：有宿主时宿主层先挡、省一次回查；无宿主时只有
   *   trail 层能挡——这正是缺陷 2 的根因路径。两层的原子性边界不同，详见 `_recordCondensedPositionTrail`。
   *
   * @returns {Promise<{appended:boolean, deduped?:boolean, beadEntryId:string|null, reason?:string, hostLevel?:'explicit'|'from-scene'|'save'|null, hostSceneId?:string|null, transitionText:string, rejectedHostEntryId?:string, otherOwnerHostEntryId?:string}>}
   *   `reason` 三态（P2）：`no-owned-host`（有别人的珠但没有她的）·`no-host-scene-bead`（连候选都没有）·
   *   `host-owner-mismatch`（explicit 点名却被否决）。前两者都在 `positionTrail` 上补
   *   `attachNote='未附言·轨迹已记'`（additive，零迁移）。
   */
  static async appendCondensedMoveToSceneBead({
    gameId,
    saveId,
    fromScene,
    toScene,
    ownerType = 'player',
    ownerId = null,
    transitionText = null,
    appendToBeadId = null,
    // ★#2：请求级幂等键（缺省 null ⇒ 旧形态，行为不变）
    clientRequestId = null,
    // ★P2：二级回退的宿主时窗基准（缺省 null ⇒ 窗不可判 ⇒ 二级不命中；见方法头）
    gameTime = null,
    // ★INV-6/T3：来路两格（平键，原样下传 trail；缺省 ⇒ engine 落 `'unknown'`，不静默不写）
    originType = null,
    originId = null,
    // ★C2-2/Y-C3：同行者名单（additive；缺省 null ⇒ trail 条目不写该键）
    participants = null,
    characterNames = null
  } = {}) {
    const text = String(transitionText || this._buildCondensedTransitionText({ fromScene, toScene, gameId }) || '').trim();
    if (!text) {
      return { appended: false, beadEntryId: null, reason: 'no-transition-text', transitionText: '' };
    }

    // ── ★#2 幂等早退：同一请求已追加过 ⇒ 不再读宿主、不再写 flesh ──
    // 判别力：删掉这一段 ⇒ 同一 clientRequestId 连调两次必追加两行（锚必红）。
    if (clientRequestId) {
      let prior = null;
      try {
        prior = await ChronicleV2.findOne({
          gameId,
          saveId,
          'metadata.condensedMoves.clientRequestId': clientRequestId
        }).lean();
      } catch (e) {
        Logger.warn('[MovementBeadEngine] 凝缩附言幂等回查失败（继续走写入）:', e.message);
      }
      // ★防御（16.2 #1 的教训：桩/宽松查询会忽略条件、恒返同一颗珠）——
      //   不能"查到了"就认定重投，必须逐字核对命中的珠**真有**这个 key。
      const priorMarker = Array.isArray(prior?.metadata?.condensedMoves)
        ? prior.metadata.condensedMoves.find(m => m && m.clientRequestId === clientRequestId)
        : null;
      if (priorMarker) {
        Logger.info(`[MovementBeadEngine] 凝缩附言幂等命中：宿主=${prior.entryId} req=${clientRequestId}`);
        return {
          appended: false,
          deduped: true,
          beadEntryId: prior.entryId || null,
          reason: 'idempotent-hit',
          // 用**已落库**的文本回包（模板/场景名后来变了也不会谎报"这次写了什么"）
          transitionText: priorMarker.transitionText || text
        };
      }
    }

    // ══════════════════════════════════════════════════════════════════════════════════════
    // ★★TD-20261019-CONDENSED-CARRIER P0 · 先把「地」记下来，再谈「珠」
    //
    // 立象（设计稿 §四）：凝缩态**不产生展开** ⇒ 不建珠；但位移**确实发生过** ⇒ 它该留下的是
    // 「位置的一次移动」这件事本身。载体 = `worldState.positionTrail[]`（存档字段·不是珠）。
    //
    // ★为什么必须写在这里（本批唯一要点）：
    //   下面找宿主/写 flesh 的那一整段有前提——「得有一颗合格的上一颗珠」。真机案
    //   （`movement-condensed-no-host`）里这个前提不成立 ⇒ 附言静默丢失。
    //   positionTrail 存在的全部意义就是**补这个缺口**，所以它必须在**任何宿主回查/写珠动作之前**
    //   落库：宿主的成败只允许影响 `hostBeadEntryId` 这一格，绝不允许影响"这次位移记不记得下来"。
    //   把这一行挪到宿主回查之后（或成功分支里）= 本批要治的病原样复发。
    //
    // ★为什么在幂等检查之后：同一 `clientRequestId` 的重投已经在上面整段返回（那一次移动已经记过）
    //   ⇒ 这里再写就是重复记账。
    // ★★本批（P2）修：幂等键**也写进 trail 条目本身**（见 `_recordCondensedPositionTrail`）——
    //   因为上面那套标记只存在于**宿主珠**的 metadata 上；无宿主时没有地方写标记（P3 实测：
    //   同 key 连调 12 次 ⇒ trail 12 条同文，并把预置的 12 条历史全部挤出环形窗口）。
    //   trail 层的 key 就是「无宿主路径上唯一可用的那道幂等」，两道并存、各守各的入口。
    // ══════════════════════════════════════════════════════════════════════════════════════
    const trail = await this._recordCondensedPositionTrail({
      gameId,
      saveId,
      fromScene,
      toScene,
      text,
      gameTime,
      // ★缺陷 1：owner 必须落进条目。这两个值调用方**本来就有**（`dialogueBeadService:108-109`
      //   传 character/characterId；`playerMovementBeadService:243-244` 传 player/playerId），
      //   从前只是没往下接 ⇒ 读侧无法判断"这条位移是谁的"。
      ownerType,
      ownerId,
      // ★缺陷 2 的幂等键：与上面挂珠层同一个 `clientRequestId`，但落点不同（trail 条目 vs 宿主 metadata）。
      clientRequestId,
      // ★INV-6/T3：来路两格原样下传（调用方拿不到 ⇒ null ⇒ engine 落 'unknown'，显式不静默）
      originType,
      originId,
      // ★C2-2/Y-C3：同行者（additive；缺省 null ⇒ 不写键）
      participants,
      characterNames
    });

    // ★★trail 层幂等命中 ⇒ 整段早退（缺陷 2 的修法落点）。
    // 为什么不能"只不 push trail、继续挂珠"：这次请求是重投，它已经记过一次；若此时恰好出现
    // 一颗宿主珠（例如两次请求之间新封了对话珠），继续往下走会把同一条附言**再写进 flesh 一遍**
    // —— 无宿主那次没有写 metadata 标记，挂珠层挡不住它，只有这里能挡。
    if (trail.deduped) {
      Logger.info(`[MovementBeadEngine] 凝缩位移幂等命中（trail 层）：档=${String(saveId || '').slice(-8)} req=${clientRequestId}`);
      return {
        appended: false,
        deduped: true,
        beadEntryId: null,
        reason: 'idempotent-hit-trail',
        hostLevel: null,
        hostSceneId: null,
        transitionText: text
      };
    }

    // ★宿主来源三态：explicit（显式传入）/ from-scene（一级·出发场景）/ save（二级·存档级）。
    // 为什么必须留这个标记：2026-10-19 真机日志里只有一行 `movement-condensed-no-host`，
    //   从日志看不出是"出发场景没珠"还是"整个存档没珠"，排查只能反查库；
    //   二级回退若不留痕，下一次"附言落在别处"仍然只能靠猜（本批硬要求）。
    let hostLevel = null;
    // 回查本身失败（DB/查询异常）≠ "两级都空"：若把异常也写成 `两级=空`，
    // 下一次诊断会把"没查到"误读成"确实没有"，必须让 probe 能分开（同 2026-10-19 的教训）。
    let lookupError = null;

    // ★★P2 按归属择主：owner 判据在这里算一次，直接进**查询条件**。
    //   `null` = 归属不可判（ownerId 缺失）⇒ 一级/二级都不查，绝不"先查一颗最近的再说"。
    //   为什么不在查出来之后再否决：那正是 P3 实证的净退步——近处别人的珠被选中、闸拒绝、
    //   远处自己的珠**再也回不去**（详见下方 `## P2 反核后修`）。
    // ★UC-ISO-P1：玩家位移 ownerId 是 userId 而非 UC._id——显式解析本档选定玩家 UC 作为 playerCharacterOwnerId
    //   传给查询/判定/诊断三层（解析一次复用，不重复查库）；档未选玩家时传 null 走 fail-closed 不放任意 UC 珠。
    const playerCharacterOwnerId = (String(ownerType || '') === 'player' && saveId) ? await this._resolvePlayerUcOwnerIdForSave(saveId) : undefined;
    const ownerFilter = this._condensedHostOwnerQuery({ ownerType, ownerId, playerCharacterOwnerId });

    let target = null;
    try {
      // ① 显式宿主（封珠路径刚封的那颗珠）——它是"点名"，不是"候选选择"，故不做回退。
      //   ★查询必须带 gameId/saveId：只按 entryId 查时，调用方错传/跨档重放仍可能把附言
      //   写进另一档的同名 id（entryId 全局唯一只是"通常成立"，不是引擎可以依赖的判据）。
      if (appendToBeadId) {
        target = await ChronicleV2.findOne({ entryId: appendToBeadId, gameId, saveId }).lean();
        if (target?.entryId) hostLevel = 'explicit';
      }
      // ② 一级：出发场景里最近的一颗**属于本位移 owner** 的非移动珠。
      //   与旧实现的唯一区别 = 把 owner 条件放进查询：旧实现"先选最近、再在下面否决"，
      //   同场景里别人的珠会把位置占掉，导致远处自己那颗永远轮不到（R1 的红线）。
      if (!target && fromScene && ownerFilter) {
        target = await ChronicleV2.findOne({
          gameId,
          saveId,
          // ★owner 与 scene 两个条件都可能含 `$or`，必须用 `$and` 组合；
          //   直接展开两个 `$or` 会因字段名相同而互相覆盖（后者悄悄抹掉前者 = 归属过滤失效）。
          $and: [
            ownerFilter,
            // 历史珠有的写在顶层 sceneId、有的只在 spacetime.sceneId（同 closeDialogue 的既有兼容写法）
            { $or: [{ sceneId: fromScene }, { 'spacetime.sceneId': fromScene }] }
          ],
          beadType: { $ne: 'movement' },
          eventType: { $ne: 'move' }
        }).sort({ createdAt: -1, _id: -1 }).lean();
        if (target?.entryId) hostLevel = 'from-scene';
      }
      // ③ ★★二级（甲案 · 2026-10-19 真机缺口）：一级找不到 ⇒ **该存档**最近一颗可承载附言的、
      //   **属于本位移 owner** 的叙事珠（不限场景）。
      //   依据 `元册 21:136` 逐字：「移动的过渡文本作为上一颗场景珠子的末尾附言」——
      //   原文只说"上一颗"，**没有限定"同一场景"**；旧实现把"上一颗"读成了"同场景最近一颗"。
      //   真机案（`mem_1792313348583_7328`）：野味轩零颗非移动珠 ⇒ 一级恒空 ⇒ 附言静默丢失
      //   （库验证 `metadata.condensedMoves`=0）。二级就是补上"上一颗"的时间轴含义：不限场景。
      //   ★仍然排除 movement/move：往上一颗**移动珠**上写附言会把两段位移揉进同一颗珠（见方法头）。
      //   ★★P2（雷 2026-10-19 裁乙案）：候选还必须过三道守卫（flesh 非空 / 事件类型白名单 /
      //     最近 12 辰）——真机实读证明二级候选里混着 `world/celestial_change`（天象）与
      //     `player/state_change`（「时间推进 1 时辰」，flesh 空、skeleton）等非叙事珠；
      //     写进那些珠 = 附言依然看不见 = 脏数据。守卫实现与推导集中在 `_findSaveLevelCondensedHost`。
      if (!target) {
        target = await this._findSaveLevelCondensedHost({ gameId, saveId, gameTime, ownerType, ownerId, playerCharacterOwnerId });
        if (target?.entryId) hostLevel = 'save';
      }
    } catch (e) {
      lookupError = e.message;
      Logger.warn('[MovementBeadEngine] 凝缩附言回查宿主珠失败:', e.message);
    }

    if (!target?.entryId) {
      // 没有合格主 = 这段凝缩位移无处安放。★不兜底建珠（见方法头注释），留痕供排查。
      // ★★P2 按归属择主：这里必须把「没有合格主」与「归属不匹配」分开——
      //   · `no-owned-host`：窗内**确实有别人的珠**，但没有一颗属于本位移 owner（R2）；
      //   · `no-host-scene-bead`：窗内连候选都没有（既有的"两级皆空"）。
      // 为什么必须分开：旧日志只有 `no-host`，排查时无法判断"库里没珠"还是"有珠但都不是她的"；
      //   下一次修归属/扩窗时会把两种病当成同一种治（2026-10-19 的教训）。
      // 诊断查询只在**未命中路径**跑一次（多一次读库换一次可解释），主路径零额外成本。
      let otherOwnerHost = null;
      if (!lookupError) {
        try {
          otherOwnerHost = await this._findSaveLevelCondensedHostOfOtherOwner({
            gameId, saveId, gameTime, ownerType, ownerId, playerCharacterOwnerId
          });
        } catch (e) {
          // 诊断失败不改变主结论（本来就没有合格主）；只留痕，别把诊断异常当成"有别人的珠"。
          Logger.warn('[MovementBeadEngine] 凝缩附言「他属宿主」诊断查询失败:', e.message);
        }
      }

      // ★probe 必须区分"一级空"与"两级都空"：把两级各自的判定结果写进同一行，
      //   否则下一次诊断仍要反查库（2026-10-19 的教训）。
      // 日志也要分清"确实空"与"回查异常"：异常时不能写"两级回退皆空"，否则与 probe 自相矛盾。
      // ★P2：二级有三种"没命中"，下一次诊断必须能分开（否则会把"缺 gameTime"误读成"档里没珠"）：
      //   ① 窗内无合格宿主（守卫刷掉了）② 窗不可判（调用方没传 gameTime）③ 查询异常。
      const windowJudgeable = !!gameTime && gameTime.year != null;
      const secondaryMiss = windowJudgeable
        ? '二级=空(存档级回退未命中：最近 12 辰内无「归属本位移 ∧ flesh 非空 ∧ 白名单 ∧ 非层锚」的宿主)'
        : '二级=不可判(缺游戏时刻 gameTime ⇒ 不猜窗内·按未命中处理)';
      const missReason = lookupError
        ? `回查异常:${String(lookupError).slice(0, 40)}`
        : (windowJudgeable ? '两级回退皆空' : '二级窗不可判（缺 gameTime）');

      if (otherOwnerHost) {
        // ★R2 的落点：有别人的珠、但没有自己的 ⇒ 不写珠，理由点名 `no-owned-host`。
        //   与 `host-owner-mismatch` 的区别：后者是"点名的显式宿主不属于本位移"（调用方错传），
        //   这里是"候选集合里没有合格主"（按归属择主之后的正常空集）。
        const hostOwner = `${otherOwnerHost.ownerType || '-'}:${otherOwnerHost.ownerId || '-'}`;
        const moveOwner = `${ownerType || '-'}:${ownerId || '-'}`;
        const hostScene = otherOwnerHost.sceneId || otherOwnerHost.spacetime?.sceneId || '';
        Logger.warn(`[MovementBeadEngine] 凝缩态移动无「归属本位移」的宿主（只有别人的珠，不写脏）: 他属宿主=${otherOwnerHost.entryId} 他属=${hostOwner} 位移归属=${moveOwner} 路线=${fromScene} → ${toScene}`);
        try {
          const { probe } = require('../utils/probeLogger');
          probe('movement-condensed-no-owned-host', `不挂珠=无归属本位移的合格主 他属宿主=${otherOwnerHost.entryId} 他属=${hostOwner} 位移归属=${moveOwner} 来源=save 宿主场景=${hostScene || '-'} 路线=${fromScene}→${toScene} 档=${String(saveId || '').slice(-8)} 附言=${text.slice(0, 40)}`);
        } catch (_) { /* 埋点静默 */ }
        // ★任务 4：失败也要让读侧看得出"轨迹记了、只是没附言"（additive 字段，零迁移）。
        if (trail.recorded) {
          await this._backfillTrailAttachNote({ saveId, at: trail.at, fromScene, toScene, attachNote: CONDENSED_ATTACH_FAILED_NOTE });
        }
        return {
          appended: false,
          beadEntryId: null,
          reason: 'no-owned-host',
          hostLevel: null,
          hostSceneId: null,
          // 把"被我看到但不属于她"的那颗单独透出，便于反查；它**不是** `rejectedHostEntryId`
          //（那个字段的语义是"显式点名却被否决"，两者不可混用）。
          otherOwnerHostEntryId: otherOwnerHost.entryId,
          transitionText: text
        };
      }

      Logger.warn(`[MovementBeadEngine] 凝缩态移动找不到宿主场景珠（${missReason}：一级=${fromScene || '-'} 二级=存档 ${saveId}），附言未落: ${fromScene} → ${toScene} owner=${ownerType}:${ownerId || '-'}`);
      try {
        const { probe } = require('../utils/probeLogger');
        // `两级=空` 只在查询**都跑通**时成立；查询异常标成 `两级=未知`，避免把"没查成"谎报成"没有"。
        const statePrefix = lookupError
          ? `两级=未知(查询异常:${String(lookupError).slice(0, 40)}) 一级=未知 二级=未知`
          : `两级=空 一级=空(出发场景回退未命中) ${secondaryMiss}`;
        probe('movement-condensed-no-host', `${statePrefix} 路线=${fromScene}→${toScene} owner=${ownerType}:${ownerId || '-'} 档=${String(saveId || '').slice(-8)} 附言=${text.slice(0, 40)}`);
      } catch (_) { /* 埋点静默 */ }
      // ★任务 4：连"两级皆空"也标同一句，读侧才不会把"没附言"误读成"她一路无话"。
      if (trail.recorded) {
        await this._backfillTrailAttachNote({ saveId, at: trail.at, fromScene, toScene, attachNote: CONDENSED_ATTACH_FAILED_NOTE });
      }
      return { appended: false, beadEntryId: null, reason: 'no-host-scene-bead', hostLevel: null, hostSceneId: null, transitionText: text };
    }

    // 宿主所在场景：二级回退不限场景 ⇒ 可能落在**别的场景**的珠上；把这个事实记下来，
    // 日后读这颗珠时能看出"这段过场其实发生在别处"（时空错位登记，见 metadata 与 probe）。
    // ★提前到归属校验之前算：拒绝分支的 probe 也需要它（否则"落在谁家"只报 entryId 不报场景）。
    const hostSceneId = target.sceneId || target.spacetime?.sceneId || '';

    // ══════════════════════════════════════════════════════════════════════
    // ★★P1 反核修 · 挂珠前校验「宿主珠归属 == 本位移归属」
    // ★P2 位置重述：一级/二级已经在**查询层**按归属择主，走到这里时 target 通常已合格；
    //   本闸保留为**最后一道复核**（查询条件可能被桩/未来改动破坏，或 explicit 是调用方点名的），
    //   不是主路径的择主手段——把它当成"选中后再否决"会重演 P3 的净退步。
    //
    // ## 病（2026-10-19 真机事实，不是推演）
    // 真机日志逐字：
    //   `[movement-condensed-fallback] 二级=命中 宿主=chnv2_1792313543171_3557
    //    宿主场景=…/wenxiangshilou`
    // 而 `chnv2_1792313543171_3557` 是**林婉**的珠，这一次凝缩位移的同行者是**银蕊**
    // （`char_1779199549073`）。⇒ 银蕊的过场被写进了林婉的叙事末尾 = **写错人**。
    // P3 在 18.2 早已预言（"无 ownerId/participants 过滤 ⇒ 会选中林婉"），本批把它变成事实。
    //
    // ## ★★P2 2026-10-19 反核后修：从「选中后否决」改成「**按归属择主**」
    // P3 实证的**净退步**（本批最重的一条）：
    //   窗内**同时**有「近处别人的珠」+「远处玩家自己的珠」⇒ 旧实现先按"最近"选中近处那颗，
    //   再被归属闸拒绝，**拒绝后不再退回远处那颗**（`appended=false`）；删掉近处后同一颗远处珠
    //   反而能挂上 ⇒ ★**即使存在合格宿主，也会丢附言**。
    // 病根不在判据写错，而在**判据的位置**：把"归属"当成事后否决，就永远只能否决一次选择，
    //   而不能在候选集合里**重新选**。
    // ⇒ 修法：owner 条件写进**查询本身**（`_condensedHostOwnerQuery`），让"近处别人的珠"根本
    //   不进入候选；三级宿主都按"属于本位移 owner"来选。`_isCondensedHostOwnedBy` 保留为
    //   **最后一道复核**（查询条件可能被桩/未来改动破坏），但主路径不再靠它择主。
    //
    // ## 三级宿主各自的归属处理
    //   · 一级 `from-scene`：owner 条件进查询（否则同场景里谁的珠最新就选谁——对话珠
    //     `dialogueBeadService:83` 逐字踩过「回查同场景最近一颗可能张冠李戴」）；
    //   · 二级 `save`：同上（真机写错人就是从这一层发生的）；
    //   · explicit：它是调用方点名的字符串 id，不是"候选选择"，所以**不做回退**；但仍要过
    //     归属复核，且查询必须带 `gameId/saveId`（防调用方错传/跨档重放把附言写进别的档）。
    //
    // ## 判据（严格按归属，不用"最近/同场景"这类间接量）
    //   · 本位移 ownerType='character' ⇒ 宿主必须 `ownerType==='character' && ownerId===该角色`；
    //   · 本位移 ownerType='player'    ⇒ 宿主必须 `ownerType==='player' && ownerId===playerId`；
    //     ★例外：`ownerType==='playerCharacter'` **视为玩家侧放行** —— `chronicle-v2.js:89-91`
    //       明示它是"玩家自定义角色的过去"（`ownerId = UserCharacter._id`），生产有 24 颗
    //       有 flesh 的这类叙事珠此前全被旧闸挡掉；它属于本档玩家自己，但 id 与 userId 不同型
    //       ⇒ 不能拿 id 相等当判据；档界已由 `gameId/saveId` 限定。
    //   · 其他/未知归属 ⇒ 同型同 id 才放行（fail-closed，不猜）。
    //   ★`scene`/`world` 所有的珠**不属于任何人**，同样不算"玩家的珠"：它们承载的是场景/世界
    //     自己的叙事，把某个人的位移塞进去就是把他写进了别人的时间线（设计稿 §三-3）。
    //
    // ## 为什么拒绝时**不抛、不兜底建珠**
    // 与 `no-host-scene-bead` 同义：凝缩态设计上不建珠（`元册 21:135`），找不到"该属于谁"的宿主
    // 就**不写**。宁可这一段在珠级不可见，也不许把 A 的过场写进 B 的叙事。
    //
    // ## ★命门：`positionTrail` 不受影响
    // 它已经在**本函数开头**（任何宿主回查之前）写完了（见上方 P0 段注释）。这里的拒绝只让
    // `hostBeadEntryId` 停留在 null——"这次位移发生过"这条事实仍然在库里，读侧（观测台/地图窗）
    // 照样看得见。这正是设计稿把"珠上附言"降级为**可选冗余**的意义。
    // ══════════════════════════════════════════════════════════════════════
    if (!this._isCondensedHostOwnedBy({ host: target, ownerType, ownerId, playerCharacterOwnerId })) {
      const hostOwner = `${target.ownerType || '-'}:${target.ownerId || '-'}`;
      const moveOwner = `${ownerType || '-'}:${ownerId || '-'}`;
      Logger.warn(`[MovementBeadEngine] 凝缩附言宿主归属不匹配，不挂珠（positionTrail 已照写）: 宿主=${target.entryId} 宿主归属=${hostOwner} 位移归属=${moveOwner} 来源=${hostLevel || '-'} 路线=${fromScene} → ${toScene}`);
      try {
        const { probe } = require('../utils/probeLogger');
        // 判别点必须写全：宿主是谁的、这次位移是谁的、宿主来自哪一级 —— 下次再"写错人"
        // 才能一眼看出是哪一层选错的（不需要反查库）。
        probe('movement-condensed-host-owner-mismatch', `不挂珠=归属不匹配 宿主=${target.entryId} 宿主归属=${hostOwner} 位移归属=${moveOwner} 来源=${hostLevel || '-'} 宿主场景=${hostSceneId || '-'} 路线=${fromScene}→${toScene} 档=${String(saveId || '').slice(-8)}`);
      } catch (_) { /* 埋点静默 */ }
      // ★任务 4：显式宿主被否决时也标"未附言·轨迹已记"（读侧据 hostBeadEntryId=null + 本句显示）。
      if (trail.recorded) {
        await this._backfillTrailAttachNote({ saveId, at: trail.at, fromScene, toScene, attachNote: CONDENSED_ATTACH_FAILED_NOTE });
      }
      return {
        appended: false,
        beadEntryId: null,
        reason: 'host-owner-mismatch',
        hostLevel,
        hostSceneId: hostSceneId || null,
        // 把被拒的宿主单独透出（不是 beadEntryId：`beadEntryId` 的语义始终是"附言真的落在这颗"）。
        rejectedHostEntryId: target.entryId,
        transitionText: text
      };
    }

    const prevFlesh = typeof target.flesh === 'string' ? target.flesh : '';
    const flesh = prevFlesh ? `${prevFlesh}\n${text}` : text;
    const update = {
      flesh,
      // 复用已落库的 `movementMeta`（V0 实测 46/46 可落）；其余键（maxBreaths/breathCount）
      // 走 schema 默认 1 息 —— 凝缩态在设计上就是「1 息的位移」。
      'movementMeta.isCondensed': true,
      'movementMeta.startScene': fromScene || '',
      'movementMeta.endScene': toScene || ''
    };
    if (clientRequestId) {
      // ★#2 幂等标记：写在 `metadata`（Mixed·已声明）里 ⇒ 不被 strict 剥。
      //   用数组而非单值：同一宿主珠可能承载多次凝缩（去了又回），每次都要能独立追溯。
      //   ★保留既有条目（array 合并）——否则第二次不同 key 的移动会把第一次的标记冲掉，
      //     导致第一次请求的重投退化成"查不到 ⇒ 再追加一行"。
      const prevMoves = Array.isArray(target.metadata?.condensedMoves) ? target.metadata.condensedMoves : [];
      update['metadata.condensedMoves'] = [
        ...prevMoves,
        {
          clientRequestId,
          transitionText: text,
          fromScene: fromScene || '',
          toScene: toScene || '',
          // ★时空错位登记（甲案新增）：`hostLevel` 记录这颗宿主是"显式/出发场景/存档级"得来的，
          //   `hostSceneId` 记录宿主珠实际所在场景。二级回退命中时，宿主场景可能 ≠ 出发场景；
          //   只靠 `movementMeta.startScene/endScene` 看不出这一点（那两个键是"这次位移"的起讫，
          //   不是"附言落在哪"）。★写在 metadata（Mixed）⇒ 零 schema 改动、不扩 movementMeta 键集。
          hostLevel,
          hostSceneId,
          appendedAt: new Date()
        }
      ];
    }
    await chronicleService.update(target.entryId, update);

    // ★★TD-20261019-CONDENSED-CARRIER P0 · 挂珠成功后，**事后补写**宿主落点。
    // 为什么是"事后补写"而不是"等知道宿主了再一次性写 trail"：
    //   `chronicleService.update` 可能抛错（DB/校验/并发），若 trail 的写入排它后面，
    //   一次挂珠失败就会连带把"这次位移发生过"也丢掉 —— 那正是本批要治的病。
    //   ⇒ 先落 trail（hostBeadEntryId=null），这里只回填**一格**；回填失败也只是少一个冗余指针，
    //     事实（from/to/text/gameTime）已经在库里。
    if (trail.recorded) {
      await this._backfillTrailHost({
        saveId,
        at: trail.at,
        fromScene,
        toScene,
        hostBeadEntryId: target.entryId
      });
    }

    // ★二级命中必须留 probe：`playermove-condensed` 只报"宿主是谁"，看不出是回退来的；
    //   没有这一行，下次再出"附言落在别处"时仍然只能反查库。
    // ★并把宿主的种类/密度/flesh 状况一并打出来：二级候选可能不是叙事珠（真库实测见方法头），
    //   没有这几个字段，日志只能证明"写成功了"，不能证明"写得对"。
    if (hostLevel === 'save') {
      try {
        const { probe } = require('../utils/probeLogger');
        probe('movement-condensed-fallback', `一级=空(出发场景回退未命中) 二级=命中(存档级) 宿主=${target.entryId} 宿主场景=${hostSceneId || '-'} 宿主种=${target.eventType || '-'}/${target.beadType || '-'} 宿主密度=${target.narrativeDensity || '-'} 宿主flesh=${prevFlesh ? '有' : '空'} 路线=${fromScene}→${toScene} owner=${ownerType}:${ownerId || '-'} 档=${String(saveId || '').slice(-8)}`);
      } catch (_) { /* 埋点静默 */ }
    }

    Logger.info(`[MovementBeadEngine] 凝缩态移动未建珠，过渡附言已写入${hostLevel === 'save' ? '存档级' : '上一颗'}场景珠: ${target.entryId} (${fromScene} → ${toScene}) 宿主来源=${hostLevel || '-'} 宿主场景=${hostSceneId || '-'}`);
    return { appended: true, deduped: false, beadEntryId: target.entryId, hostLevel, hostSceneId: hostSceneId || null, transitionText: text };
  }

  /**
   * ★★TD-20261019-CONDENSED-CARRIER P0 · 凝缩态「不写珠，写地」（设计稿 §四/§5.2）
   *
   * 立象：对话珠记「关系」的展开、流动态移动珠记「空间」的展开，两者都凝结成珠；
   * 凝缩态**没有展开** ⇒ 它不该产生珠，但它**确实发生过** ⇒ 该留下的是「位置的一次移动」。
   * 载体不是珠，是**位置**：`usersaves.data.worldState.positionTrail[]`。
   *
   * ## 为什么这是**独立于挂珠**的一次写入（本批唯一要点）
   * 挂珠（`元册 21:136`）的前提是"有一颗合格的上一颗珠"；真机案里前提不成立
   * （`movement-condensed-no-host`）⇒ 附言静默丢失。positionTrail 就是补这个缺口的**权威载体**
   * ⇒ 它必须在**任何宿主回查/写珠动作之前**完成；挂珠成败只允许影响 `hostBeadEntryId` 一格。
   *
   * ## 为什么用 `$push` + `$slice: -12`，而不是读-改-写整个 worldState
   * `worldState` 是一整块 Mixed，`qiField` / `runtimeState` / `currentLocation` / `gameTime`
   * 都住在里面，对话、位移、心跳各写各的；"读出来 → 改数组 → `$set` 回去"会**覆盖同一时段的
   * 并发写**（last-write-wins）。`$push` 只追加、`$slice: -12` 由服务端原子截断 ⇒ 并发安全。
   *
   * ## 为什么 `_id` 就是 saveId（实读确认，不猜）
   * · `models/userSave.js:252` 显式声明 `_id: { type: String }`，`:380-385` 的 `pre('save')`
   *   生成 `mem_<ts>_<rand>`；模型里**没有** `saveId` 字段。
   * · 全仓既有写法一律 `UserSave.updateOne({ _id: saveId }, ...)`
   *   （`characterPositionAuthority.js:184/197/263`、`messageBeadService.js:547`、
   *   `dialogueBeadService.js:642`、`routes/messages.js:30` 的 `findById(saveId)`）。
   * ⇒ 照抄既有写法：**不新增 saveId 字段、不改索引**。
   *
   * ## 卦象从哪来（不新造语义）
   * · `pathHexagram` = 出发卦：与 `buildMovementMeta` 的 `movementMeta.pathHexagram` **同一算式**
   *   （`getPathHexagram().combinedHexagram || sequence[0].hexagram.name`）。
   * · `arrivalHexagram` = 抵达卦：P1-c 已定「移动的象 = 抵达卦」（见 `_buildMovementYaoProfile`），
   *   取 `getSceneHexagram(toScene)` 的 `name`，与 `deriveMovementState().toHexagram` 同源。
   * · ★取卦失败**不许阻断记账**：卦是描述，位移是事实 ⇒ 退化为空串，照样写。
   *
   * ## ★失败语义与挂珠**刻意相反**（必须分清）
   * · 挂珠的 12 辰窗是 **fail-closed**：缺 `gameTime` ⇒ 不猜、不写（宁可看不见，也不写脏）。
   * · positionTrail 是**记账**：缺 `gameTime` 就存 `null`，**照样写**——账不能因为"时刻暂时不可判"
   *   就不记（否则"永不丢"又从另一个口子漏了）。这是本批唯一一处"缺值仍写"的地方，故意的。
   * · 写入失败只 `Logger.warn` + probe，**不抛**：它是旁路账本，不许打断移动主流程。
   *
   * ## ★★P2 扩形状（本批 · 趁 `positionTrail` 0/21 的零迁移窗口一次改完）
   * 条目新增三格，**都从调用方拿、不在这里猜**：
   * · `ownerType` / `ownerId`：`usersaves` 是**玩家档**，NPC 观外位移也写进同一块 `worldState`
   *   ⇒ 没有 owner 的 trail 是"玩家与 NPC 混在一起的一条路"，读侧无法分辨（P3 实测：真
   *   `expandOffstageMovement` 落下的条目 8 键、无 owner）。owner 信息调用方本来就有：
   *   `dialogueBeadService:108-109` 传 `character/characterId`；`playerMovementBeadService:243-244`
   *   传 `player/playerId` —— 缺的只是"往下接进条目"这一步。默认值只对旧调用方兜底（player）。
   * · `clientRequestId`：请求级幂等键，可为 null。**它必须落在 trail 自己身上**，理由见下节。
   * · `attachNote`（P2 新增·additive）：仅当挂珠失败时由 `_backfillTrailAttachNote` 事后补写
   *   `'未附言·轨迹已记'`；旧条目没有该键也可容忍（读侧按 undefined 退化为同一句提示）。
   *   ★不在这里初次写入：写 trail 时还不知道挂没挂上（宿主回查在其后）。
   *
   * ## ★★为什么 trail 层要自己再做一次幂等（与挂珠层是**两套**，都要有）
   * 挂珠层的幂等标记写在**宿主珠**的 `metadata.condensedMoves` 上（见 `appendCondensedMoveToSceneBead`）。
   * 但"无宿主"的凝缩位移**没有宿主珠** ⇒ 没有地方写标记 ⇒ 同 key 重投完全不受控。
   * P3 实测（缺陷 2）：同 key 连调 12 次、无宿主 ⇒ `trailLen=12`（12 条同文）；更狠的是
   * 预置 12 条历史后再来 12 次 ⇒ `len=12, sameEvent=12, historyLeft=0` —— **不是多一行，是把历史清空**。
   * ⇒ trail 必须能凭自己的 `clientRequestId` 认出重投：命中即**不 push**。
   * 两套不是重复治理：
   *   ① 有宿主时，挂珠层先挡，省掉一次 trail 回查（且它还要保护 flesh 不被追加两遍）；
   *   ② 无宿主/宿主尚未出现时，只有 trail 层能挡——这正是缺陷 2 的根因路径。
   *
   * ## ★原子性（诚实登记，不假装解决）
   * "先查后 push"存在竞态：两个**并发**的同 key 请求可能同时查不到 ⇒ 各 push 一条。
   * 要完全原子，得给条目引入 `trailId` 并建唯一索引（或把 trail 变成独立集合）——那会扩 schema/索引，
   * 超出本批"零迁移窗口内一次改形状"的范围。⇒ 本批只保证**串行重投**幂等；并发双写仍在，
   * 留给读侧按 `(clientRequestId)` 去重或后续 trailId 专项。**不许把它说成已解决。**
   *
   * ## ★写入成功的判据（缺陷 3）
   * `recorded` 只认 `updateOne().matchedCount > 0`：存档不存在时 `updateOne` 不抛、`matchedCount=0`，
   * 旧实现却把 `recorded=true` 写死 ⇒ probe 打"已记账"而库里 0 条（P3 实测 `saveExists:0` 仍报成功）。
   * ⇒ 0 匹配走 `movement-position-trail-failed`（`原因=存档不存在`），不许再打"已记账"。
   *
   * @param {Object} p
   * @param {String} p.saveId 存档 `_id`（= saveId）
   * @param {String} p.fromScene 出发 sceneId
   * @param {String} p.toScene 抵达 sceneId
   * @param {String} p.text 过渡文本（一行）
   * @param {Object|null} p.gameTime 游戏时刻（八维）；缺 ⇒ 存 null（见上「失败语义」）
   * @param {'player'|'character'|string} [p.ownerType='player'] 位移归属类型（调用方传入）
   * @param {String} p.ownerId ★**必带**（playerId / characterId）；缺失/空串 ⇒ **拒写 + probe**（INV-3/T1）
   * @param {String|null} [p.clientRequestId=null] 幂等键；非空才查重
   * @param {'bead'|'event'|'player_request'|'decision'|'peripeteia'|'unknown'} [p.originType='unknown']
   *   ★INV-6/T3 · **来路类型**（平键·不嵌套）；调用方拿不到来路时**显式**传 `unknown`（不许静默不写）
   * @param {String|null} [p.originId=null] ★INV-6/T3 · 来路 ID（`bead:<entryId>` 取 entryId / `player_request` 取 clientRequestId 等）
   * @returns {Promise<{recorded:boolean, deduped?:boolean, at:Date|null, rejected?:boolean, reason?:string}>}
   *   `at` 供挂珠成功后回填 `hostBeadEntryId`；`deduped=true` ⇒ 本次未 push（已在 trail 里）；
   *   `rejected=true`（+`reason='missing-owner'`）⇒ 缺 ownerId，**本次一条都没写**（INV-3/T1）
   */
  static async _recordCondensedPositionTrail({
    gameId,
    saveId,
    fromScene,
    toScene,
    text,
    gameTime,
    ownerType = 'player',
    ownerId = null,
    clientRequestId = null,
    // ★★INV-6/T3（TD-20261023-INV-TURN · 有来路律）：**来路两格（平键）**。
    //   · `originType` = 行种类（枚举；缺省/拿不到 ⇒ 显式 `'unknown'`，键必须在、不许静默不写）
    //   · `originId` = "哪颗珠/哪次事件"的 id（可为 null：该入口确实没有可用 ID；读侧按"未记"处理）
    //   ★形状选择（按 Lead 定）：平键两格，不做嵌套 `origin{}`（Mixed 里嵌套更难核）；
    //     与会典 103 §二⑤ 的硬约束 3 一致：只证明"哪类"不够，必须同时有 ID（没有就显式 null）。
    originType = null,
    originId = null,
    // ★★C2-2/Y-C3（T-07 · P1-20261021-C2 §七 Y-C3 定音「建议扩」）：**additive** 同行者名单。
    //   · `participants` = 本程参与者 id（含玩家/owner 口径，由调用方按 entities 给；至少 NPC 名单）；
    //   · `characterNames` = 可选 `{id: name}` 快照（调用方有名字时给）。
    //   ★旧条目不 backfill、不改现有字段/顺序语义；缺省 null ⇒ 条目**不写该键**（读侧诚实视为"未记"）。
    participants = null,
    characterNames = null
  } = {}) {
    // ══════════════════════════════════════════════════════════════════════════════════════
    // ★★INV-3/T1（TD-20261023-INV-TURN）：**ownerId 必带** —— 缺失 ⇒ 拒写 + 告警，不许静默 null。
    //
    // 判据句（INV-3）：任何"要走/在走/抵达"记录必含 `ownerId`。
    // 改前 `ownerId: ownerId || null` 让条目"键在、值为空"⇒ 读侧分不清"这条位移是谁的"（归属冒充）。
    // ★为什么在**任何查库/写库之前**拒：账不许写一条"没有主的位移"；先拒，再谈宿主回查/查重。
    // ★为什么返回而不是抛：positionTrail 是旁路账本，写不进去不许打断移动主流程（同下方 catch 口径）；
    //   但**不许静默** —— 必须落一条 `轨迹-拒写(缺owner)` probe，且回包 `rejected/reason` 可判。
    // ★历史条目（旧账 ownerId=null）**不回填**：本闸只拦新写入。
    // ══════════════════════════════════════════════════════════════════════════════════════
    const ownerIdText = ownerId == null ? '' : String(ownerId).trim();
    if (!ownerIdText) {
      Logger.warn(`[MovementBeadEngine] positionTrail 拒写（缺ownerId）：ownerType=${ownerType || 'player'} 路线=${fromScene}→${toScene} 档=${String(saveId || '').slice(-8)}`);
      try {
        const { probe } = require('../utils/probeLogger');
        probe('movement-position-trail-blocked', `轨迹-拒写(缺owner) ownerType=${ownerType || 'player'} 路线=${fromScene}→${toScene} 档=${String(saveId || '').slice(-8)}`);
      } catch (_) { /* 埋点静默 */ }
      return { recorded: false, deduped: false, at: null, rejected: true, reason: 'missing-owner' };
    }

    // `at` 只在这里取一次：写入口与回填共用同一个 Date 实例 ⇒ 回填能精确认领刚推入的那条。
    const at = new Date();
    let recorded = false;
    try {
      let pathHexagram = '';
      let arrivalHexagram = '';
      try {
        const [pathHexagramData, arrival] = await Promise.all([
          SceneTopologyService.getPathHexagram(fromScene, toScene, gameId),
          SceneTopologyService.getSceneHexagram(toScene, gameId)
        ]);
        pathHexagram = pathHexagramData?.combinedHexagram
          || pathHexagramData?.sequence?.[0]?.hexagram?.name
          || '';
        arrivalHexagram = arrival?.name || '';
      } catch (e) {
        // 卦取不到 ≠ 位移没发生：空串是诚实的"无象可记"，不是把整条账目丢掉。
        Logger.warn('[MovementBeadEngine] positionTrail 取卦失败（仍记账，卦留空）:', e.message);
      }

      // ══════════════════════════════════════════════════════════════════════════════════════
      // ★★缺陷 2 的修法：trail 层写入前查重。命中 ⇒ 不 push，直接回报"已记过"。
      //
      // 为什么查**整条 trail**而不是只查尾部 N 条：`POSITION_TRAIL_MAX=12`，整条最多 12 条，
      // 查询成本可忽略；只查尾部反而要读出来再切片，判定口径更容易漂。且历史里若有旧版重复
      // （本批上线前写坏的 12 条同 key），整条查能一次认出、不再继续加。
      //
      // ★查到了还要逐字核对（同 `appendCondensedMoveToSceneBead` 的 16.2 #1 教训）：
      // Mongoose/Mongo 的数组点号查询是"存在任一元素命中"，防御性再 `.some()` 一次，
      // 避免桩/宽松查询把"有 trail 但没这个 key"误判成命中（那会吞掉合法位移）。
      // ══════════════════════════════════════════════════════════════════════════════════════
      if (clientRequestId) {
        let priorSave = null;
        try {
          priorSave = await UserSave.findOne(
            { _id: saveId, 'data.worldState.positionTrail.clientRequestId': clientRequestId },
            { 'data.worldState.positionTrail': 1 }
          ).lean();
        } catch (e) {
          // 回查失败 ≠ 命中：不能因为查不了就拒绝记账（那会让位移凭空消失）。
          // 继续走 push；最坏情况退化为"本批之前"的行为（可能重复一行），不会丢事实。
          Logger.warn('[MovementBeadEngine] positionTrail 幂等回查失败（继续走写入）:', e.message);
        }
        const priorEntry = Array.isArray(priorSave?.data?.worldState?.positionTrail)
          ? priorSave.data.worldState.positionTrail.find(x => x && x.clientRequestId === clientRequestId)
          : null;
        if (priorEntry) {
          Logger.info(`[MovementBeadEngine] positionTrail 幂等命中：req=${clientRequestId} 路线=${fromScene}→${toScene} 档=${String(saveId || '').slice(-8)}`);
          try {
            const { probe } = require('../utils/probeLogger');
            probe('movement-position-trail-dedup', `命中=已记过(未重复记账) 路线=${fromScene}→${toScene} 键=${clientRequestId} 归属=${ownerType || 'player'}:${ownerId || '-'} 档=${String(saveId || '').slice(-8)}`);
          } catch (_) { /* 埋点静默 */ }
          // `recorded:true` 的语义是"这条位移在 trail 里"（不是"本次写入了"）；
          // `deduped:true` 明确告诉调用方本次没有写。`at` 用已落库那条的，供诊断。
          return { recorded: true, deduped: true, at: priorEntry.at || null };
        }
      }

      const entry = {
        fromScene: fromScene || '',
        toScene: toScene || '',
        text: text || '',
        pathHexagram,
        arrivalHexagram,
        // ★缺 gameTime 存 **null**（键仍在）：读侧能区分"没记时刻"与"根本没这条"。
        gameTime: gameTime ? { ...gameTime } : null,
        at,
        // 挂珠落点：先占位 null，成功挂珠后由 `_backfillTrailHost` 回填（见 append 方法里的顺序注释）。
        hostBeadEntryId: null,
        // ★★P2 扩形状（缺陷 1）：归属与幂等键。`ownerType/ownerId` 由调用方给（不硬编码），
        //   否则玩家档里的 NPC 位移永远无法与玩家位移区分；`clientRequestId` 允许 null
        //   （旧调用方/无请求键），但**键必须在**：读侧能区分"没键"与"没这条字段"。
        ownerType: ownerType || 'player',
        // ★INV-3/T1：走到这里时 ownerId 已被上面的必带闸拦过（非空）⇒ 不再 `|| null` 冒充归属。
        ownerId,
        clientRequestId: clientRequestId || null,
        // ★INV-6/T3 来路（平键两格）：`originType` **必非空**（拿不到就显式 unknown）；
        //   `originId` 可为 null（该入口无可用 ID ⇒ 读侧按"未记"处理，不编）。
        originType: String(originType || 'unknown'),
        originId: originId == null || String(originId).trim() === '' ? null : String(originId),
        // ★C2-2/Y-C3：仅传入时写键（旧调用方/旧条目天然无键 ⇒ 读侧视为"未记"、不编）
        ...(Array.isArray(participants) && participants.length
          ? { participants: [...new Set(participants.map(p => String(p || '')).filter(Boolean))] }
          : {}),
        ...(characterNames && typeof characterNames === 'object'
          ? { characterNames: { ...characterNames } }
          : {})
      };

      // ★一次原子写：追加 + 环形截断（从头部淘汰最旧）。`$slice: -12` 是服务端行为，
      //   不是"先 count 再删"——后者在并发下会漏删/多删。
      const writeResult = await UserSave.updateOne(
        { _id: saveId },
        { $push: { 'data.worldState.positionTrail': { $each: [entry], $slice: -POSITION_TRAIL_MAX } } }
      );
      // ★★缺陷 3：`matchedCount` 才是"真的写到了"的判据。存档不存在时 updateOne **不抛**，
      //   只返回 `matchedCount:0`；旧实现无条件 `recorded=true` ⇒ probe 谎报"已记账"。
      recorded = Number(writeResult?.matchedCount) > 0;

      if (recorded) {
        try {
          const { probe } = require('../utils/probeLogger');
          const gt = gameTime
            ? `${gameTime.year ?? '-'}-${gameTime.month ?? '-'}-${gameTime.day ?? '-'} ${gameTime.hour ?? '-'}辰`
            : 'null';
          probe('movement-position-trail', `已记账 路线=${fromScene}→${toScene} 卦=${pathHexagram || '-'}→${arrivalHexagram || '-'} 时刻=${gt} 归属=${entry.ownerType}:${entry.ownerId || '-'} 键=${entry.clientRequestId || '-'} 来路=${entry.originType}:${entry.originId || '-'} 档=${String(saveId || '').slice(-8)}`);
        } catch (_) { /* 埋点静默 */ }
      } else {
        // 0 匹配 = 存档不存在（或 saveId 为空）⇒ 账没记下，probe 必须报警而不是报"已记账"。
        const reason = saveId ? '存档不存在' : '缺少saveId';
        Logger.warn(`[MovementBeadEngine] positionTrail 未写入（${reason}）：saveId=${saveId || '-'} 路线=${fromScene}→${toScene}`);
        try {
          const { probe } = require('../utils/probeLogger');
          probe('movement-position-trail-failed', `原因=${reason} 路线=${fromScene}→${toScene} 键=${clientRequestId || '-'} 档=${String(saveId || '').slice(-8)}`);
        } catch (_) { /* 埋点静默 */ }
      }
    } catch (e) {
      // ★记账失败不抛：positionTrail 是"她走过的路"的旁路账本，
      //   不许因为它写不进去（DB 抖动/校验）就打断移动主流程。
      Logger.warn('[MovementBeadEngine] positionTrail 写入失败（不影响移动主流程）:', e.message);
      try {
        const { probe } = require('../utils/probeLogger');
        probe('movement-position-trail-failed', `原因=写入异常 写入失败=${String(e.message || '').slice(0, 80)} 路线=${fromScene}→${toScene} 档=${String(saveId || '').slice(-8)}`);
      } catch (_) { /* 埋点静默 */ }
    }
    return { recorded, deduped: false, at };
  }

  /**
   * ★INV-6/T3（C3）· trail 条目的"来路读数"（**读侧唯一口径**）。
   * - 新条目：`originType` 非空 ⇒ `{recorded:true, originType, originId, legacy:false}`
   * - 历史条目（旧账无 `originType`）⇒ `{recorded:false, originType:null, originId:null, legacy:true}`
   *   ★历史无来路**不回填**、读侧**不得当违例**（C3）；要显示就显示"历史无来路"。
   */
  static describeTrailOrigin(entry) {
    const e = (entry && typeof entry === 'object') ? entry : {};
    const type = e.originType == null ? '' : String(e.originType).trim();
    if (!type) return { recorded: false, originType: null, originId: null, legacy: true };
    return {
      recorded: true,
      originType: type,
      originId: (e.originId == null || String(e.originId).trim() === '') ? null : String(e.originId),
      legacy: false
    };
  }

  /**
   * ★INV-6/T3（C2）· **归途也是一次"行"**：删除位移前，先在 `positionTrail` 落一条
   * `originType:'peripeteia'` 的行记录（from / 原因 / 时刻 / owner / 原来路）。
   *
   * 硬顺序（调用方 `characterPositionAuthority.releaseIfNoInteraction`）：
   *   **先调本方法写记录 → 成功后才允许 `$unset`**；本方法返回 `recorded:false` ⇒ 调用方**宁可不删**
   *   （位置多留一辰，也不许"删了却查不到她回过家"的黑洞）。
   * ★为什么复用同一个 trail 环形（不另开容器）：`positionTrail` 是"她走过的路"的唯一旁路账本；
   *   归途在律的口径下也是一次位置的改变 ⇒ 同一本账、同一上限（`会典 100 §5.1`）。
   * @param {{saveId:string, releases:Array<{characterId:string, fromScene?:string|null, originId?:string|null}>, gameTime?:object|null}} p
   * @returns {Promise<{recorded:boolean, appended:number}>}
   */
  static async appendPeripeteiaTrail({ saveId, releases = [], gameTime = null } = {}) {
    if (!saveId || !Array.isArray(releases) || !releases.length) return { recorded: false, appended: 0 };
    const at = new Date();
    const entries = releases.map((r) => ({
      fromScene: r?.fromScene ? String(r.fromScene) : '',
      // 归途目标由日程决定，此刻不另查（**不编目标**）⇒ toScene 显式 null
      toScene: null,
      text: '归途：本辰无互动，回落日程',
      pathHexagram: '',
      arrivalHexagram: '',
      gameTime: gameTime ? { ...gameTime } : null,
      at: at.toISOString(),
      hostBeadEntryId: null,
      ownerType: 'character',
      ownerId: r?.characterId ? String(r.characterId) : null,
      clientRequestId: null,
      // ★INV-6/T3 来路：归途的来路 = 一次事件（进新场景 ∧ 本辰无互动）；
      //   `originId` 尽量带"她原来为什么在那儿"的由来路珠 id（旧位移无 originDecision ⇒ null，不编）。
      originType: 'peripeteia',
      originId: (r?.originId == null || String(r.originId).trim() === '') ? null : String(r.originId)
    })).filter((e) => e.ownerId);
    if (!entries.length) return { recorded: false, appended: 0 };
    try {
      const res = await UserSave.updateOne(
        { _id: saveId },
        { $push: { 'data.worldState.positionTrail': { $each: entries, $slice: -POSITION_TRAIL_MAX } } }
      );
      const recorded = Number(res?.matchedCount) > 0;
      if (recorded) {
        try {
          const { probe } = require('../utils/probeLogger');
          probe('movement-position-trail-peripeteia', `归途已记 数=${entries.length} 角色=${entries.map((e) => e.ownerId).join(',')} 档=${String(saveId || '').slice(-8)}`);
        } catch (_) { /* 埋点静默 */ }
      } else {
        Logger.warn(`[MovementBeadEngine] 归途 trail 未写入（存档不存在）：saveId=${saveId || '-'}`);
      }
      return { recorded, appended: recorded ? entries.length : 0 };
    } catch (e) {
      Logger.warn('[MovementBeadEngine] 归途 trail 写入失败（调用方须据此不删位移）:', e.message);
      return { recorded: false, appended: 0 };
    }
  }

  /**
   * ★★P1 反核修 · 「这颗宿主珠属于谁」与「这次位移属于谁」是否同一归属（纯判定·不查库）。
   *
   * 为什么单独成方法：反事实锚需要一条精确的缝——把本方法 mock 成 `() => true` 就等于
   * "归属校验被摘掉"，`appendCondensedMoveToSceneBead` 其余逻辑逐字不变；由此证明
   * `host-owner-mismatch` 那条锚的红/绿是这道校验挣来的（不是别处顺手挡住）。
   *
   * 判据来源（真机事实，见 `appendCondensedMoveToSceneBead` 调用点注释）：
   * 2026-10-19 `lianxiange→yeweixuan` 的凝缩位移，二级回退把附言写进了**林婉**的珠
   * （`chnv2_1792313543171_3557`），而同行者/位移 owner 是**银蕊**（`char_1779199549073`）。
   *
   * 已知边界（诚实登记，不假装严密）：
   * · ★P2 已修「过宽」：旧实现对 `ownerType==='player'` **只看型不看 id** ⇒ 同档里任何一个
   *   player 维度的珠（包括别的 userId 写入点）都会被当成"玩家的珠"（P3 R4 反例）。
   *   现在 player 分支必须 `ownerId===playerId`；id 缺失 ⇒ fail-closed（不写错人优先）。
   * · `playerCharacter` 是**唯一**的型别例外：`chronicle-v2.js:89-91` 明示它是
   *   「玩家自定义角色的过去」，`ownerId = UserCharacter._id`（与 playerId/ userId 不同型）。
   *   它属于本档玩家自己 ⇒ 玩家位移视为玩家侧放行；档界由 `gameId/saveId` 限定。
   * · 宿主 `ownerType/ownerId` 有一格缺失 ⇒ 对该归属 fail-closed（不挂）；缺 owner 的是旧珠，
   *   无法证明"它是谁的"，按"不写错人"优先处理。
   *
   * ★P2 定位：本方法现在是**最后一道复核**，不是择主手段。一级/二级已在查询层按归属过滤
   *   （`_condensedHostOwnerQuery`）；保留本方法是为了在"查询被桩/未来改动破坏"时仍不写错人。
   *
   * @param {{host?:object, ownerType?:string, ownerId?:string}} p
   * @returns {boolean} true = 归属一致，可挂珠
   */
  static _isCondensedHostOwnedBy({ host, ownerType, ownerId, playerCharacterOwnerId } = {}) {
    if (!host) return false;
    const hostOwnerType = String(host.ownerType || '');
    const hostOwnerId = host.ownerId == null ? '' : String(host.ownerId);
    const moveOwnerType = String(ownerType || '');
    const moveOwnerId = ownerId == null ? '' : String(ownerId);

    // 角色位移：必须**同一个角色**（id 是判据；`ownerType` 也要对，防止历史珠只写了 id 没写型）
    if (moveOwnerType === 'character') {
      return hostOwnerType === 'character' && !!moveOwnerId && hostOwnerId === moveOwnerId;
    }

    // 玩家位移：必须是**同一个玩家**（P2 修过宽：旧实现只要 host 是 player 型就放行）。
    if (moveOwnerType === 'player') {
      if (hostOwnerType === 'playerCharacter') {
        // ★UC-ISO-P1：传了 playerCharacterOwnerId（生产显式传档内选定 UC id 或 null）⇒ 只认本档该 UC；
        //   未传（undefined）⇒ 保留旧无参纯函数兼容；null（档未选玩家）⇒ fail-closed 不放行任何 UC 珠。
        if (playerCharacterOwnerId === undefined) return true;
        return playerCharacterOwnerId !== null && !!hostOwnerId && hostOwnerId === String(playerCharacterOwnerId);
      }
      return hostOwnerType === 'player' && !!moveOwnerId && hostOwnerId === moveOwnerId;
    }

    // 玩家自定义角色自己的位移（当前生产无此调用方，留对称分支）：同 UC id 才放行。
    if (moveOwnerType === 'playerCharacter') {
      return hostOwnerType === 'playerCharacter' && !!moveOwnerId && hostOwnerId === moveOwnerId;
    }

    // 未知归属：不猜（同型同 id 才放行；只断非空会把"别人的珠"也放进来）
    return !!moveOwnerType && !!moveOwnerId && hostOwnerType === moveOwnerType && hostOwnerId === moveOwnerId;
  }

  /**
   * ★TD-20261019-CONDENSED-CARRIER P0 · 把宿主 entryId 回填到刚写的那条 positionTrail 上。
   *
   * 为什么按 `at` 认领、而不是"取数组最后一条"：
   *   trail 先落库、挂珠后发生，中间可能插进别的凝缩移动（并发请求）。按 `at` + from/to
   *   精确认领（`at` 是本次调用现取的 Date，毫秒级）⇒ 不会把别人的宿主写到自己头上。
   * 为什么用 `$map` 而不是 `$[]`：`$[]` 会命中**全部**元素，把历史条目的宿主一起改掉。
   * 失败语义同 `_recordCondensedPositionTrail`：只 warn、不抛（少一个冗余指针，事实不丢）。
   */
  static async _backfillTrailHost({ saveId, at, fromScene, toScene, hostBeadEntryId } = {}) {
    if (!saveId || !at || !hostBeadEntryId) return false;
    return this._backfillTrailFields({
      saveId, at, fromScene, toScene, fields: { hostBeadEntryId }
    });
  }

  /**
   * ★任务 4 · 挂珠失败时把「未附言·轨迹已记」写回刚那条 trail（additive 字段·零迁移）。
   *
   * 为什么同样是**事后回填**：`positionTrail` 必须在宿主回查**之前**落库（P0 命门），
   *   而"挂没挂上"只有回查之后才知道 ⇒ 失败分支再补一格，不能把 trail 写入挪后。
   * 为什么只写一句、不写失败原因：读侧要的是"看得见"的提示；原因是引擎回包/probe 的事，
   *   写进 trail 会让存档字段承担排障语义（形状膨胀，且将来改文案要迁数据）。
   * 失败语义同宿主回填：只 warn、不抛（少一句提示，事实不丢）。
   */
  static async _backfillTrailAttachNote({ saveId, at, fromScene, toScene, attachNote } = {}) {
    if (!saveId || !at || !attachNote) return false;
    return this._backfillTrailFields({
      saveId, at, fromScene, toScene, fields: { attachNote }
    });
  }

  /** 回填 trail 条目的公共实现（按 `at + fromScene + toScene` 认领，见 `_backfillTrailHost`）。 */
  static async _backfillTrailFields({ saveId, at, fromScene, toScene, fields } = {}) {
    if (!saveId || !at || !fields || typeof fields !== 'object') return false;
    try {
      await UserSave.updateOne(
        { _id: saveId },
        [{
          $set: {
            'data.worldState.positionTrail': {
              $map: {
                input: { $ifNull: ['$data.worldState.positionTrail', []] },
                as: 'entry',
                in: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$$entry.at', at] },
                        { $eq: ['$$entry.fromScene', fromScene || ''] },
                        { $eq: ['$$entry.toScene', toScene || ''] }
                      ]
                    },
                    { $mergeObjects: ['$$entry', fields] },
                    '$$entry'
                  ]
                }
              }
            }
          }
        }]
      );
      return true;
    } catch (e) {
      Logger.warn('[MovementBeadEngine] positionTrail 回填失败（不影响主流程）:', e.message);
      return false;
    }
  }

  /**
   * 甲案 · 二级回退：在**整个存档**里找"上一颗**可承载附言**的叙事珠"（不限场景）。
   *
   * 为什么单独成方法而不是内联：反事实锚需要一条**精确的缝**——
   *   把本方法 mock 成 `null` 就等于"二级回退被摘掉"，其余查询/写入逻辑逐字不变，
   *   由此证明"二级命中"那条锚的绿是二级分支挣来的（不是兜底值/弱断言）。
   *
   * ══ 三条守卫（★★TD-20261019-MOVESTATE P2 · 雷 2026-10-19 裁乙案）══════════════════════
   * 改前：只排 `beadType='movement'` / `eventType='move'`，其余一概不筛。
   * 病（父级真机实读 `mem_1792313348583_7328`）：该档 10324 颗珠里最近 10 颗全是
   *   `state_change / celestial_change / faction_change / qi_tide`，flesh=0、`narrativeDensity=skeleton`、
   *   summary「时间推进 1 时辰」⇒ 附言写进去**依然看不见** ⇒ **比没写更糟**（脏数据：读者以为她沿途无话）。
   *
   * ★与对话珠**同构**（雷 2026-10-19 提醒「移动辰珠在架构上其实和对话珠子是同构的」）：
   *   · 形态同构：两者都"**追加到现有珠**、不另造载体"——对话珠 `dialogueBeadService.js:381`
   *     「续珠：追加到现有共享珠 + 角色珠」（本文件落笔时的现行行号；P2 在 `dialogueBeadService`
   *     只插了 4 行 `gameTime` 注释，故该引用从改前 `:377` 位移到 `:381`）；本方法把这个一行
   *     附言追加到宿主的 `flesh` 末尾。
   *   · 教训同构：对话珠 `:83` 逐字「回查同场景最近一颗**可能张冠李戴到同场的别的角色**」
   *     ⇒ 对话珠自己也不是"最近一颗就行"，而是靠**身份约束**（是 closed 的对话共享珠，
   *     见 `:1327`「把**真实去向**写回最近一颗 **closed 的**对话共享珠」）来防张冠李戴。
   *     本方法对应地加"**叙事珠 + 最近 12 辰**"两道身份/时间约束 ⇒ 不是"档里随便一颗最近的"。
   *     ★所以这三个守卫不是新发明的判据，而是把对话珠已经踩过的坑，按同构关系搬过来。
   *
   * ① **flesh 非空**（DB 预筛 `$nin:[null,'']` ＋ JS `trim()` 复筛）
   *    附言是一行正文，必须有正文可挂；这是"写进去能被看见"的**唯一实物判据**。
   *    ★不用 `narrativeDensity` 当判据：真机有"已填血肉却仍标 skeleton"的珠（写完未回改），
   *      该字段在 `tests/qianlong-gaps.test.js:129` 已被钉为**不可信**。density 是标签，flesh 是实物。
   *
   * ② **事件类型白名单** `dialogue / consolidated / yaobian`（不是黑名单）
   *    · 黑名单只能挡住"今天观察到"的 4 种系统珠，而 eventType 枚举有 20+ 值
   *      （`models/chronicle-v2.js`）——将来新增一种系统珠就**静默重开这个洞**。
   *      白名单把"能承载叙事"写成**有限集合**：新事件类型默认**不被信任**，要进白名单必须显式改
   *      `CONDENSED_HOST_EVENT_TYPES`（一次评审，不是一次遗忘）。
   *    · 白名单有真库依据：该档 flesh 非空候选 150 颗，分布
   *      `consolidated|scene=127 · yaobian|scene=20 · dialogue|scene=2 · subjective_sensing|scene=1`
   *      ⇒ 三项覆盖 **149/150**，是按实测分布收口，不是拍脑袋。
   *    · ★`subjective_sensing` 刻意不收：它是"她的私念"（模型注释逐字：内心活动、**不呈现给玩家**），
   *      不是"她走过的路"。把位移附言写进主观珠 ⇒ 主观记忆链会把一段位移误读成她的内心活动（语义污染）。
   *    · ★`move`/`movement` 已被白名单**蕴含排除**（`move` 不在白名单里）；下方 `beadType $ne` 仍保留，
   *      因为"移动珠"可以由别的 eventType 产生（防御第二维），不是重复条件。
   *
   * ③ **游戏时窗 12 辰**（`CONDENSED_HOST_WINDOW_HOURS`）—— 推导：
   *    · 权威代价口径：`TimeEngine.getMoveTimeCost` 在无直连边时按 sceneId 层级计距——
   *      **同丘（公共前缀 ≥3 段）= 12 辰（一日）**、跨丘 = 360 辰（一月）（`timeEngine.js:595-608`）。
   *    · 凝缩态是"**同场域卦内的位移**"（`元册 21:130` 一笔淡墨，不承载叙事）⇒ 它最长也就
   *      "同丘跨场景"这一档 ⇒ **12 辰是这类位移可能消耗的游戏时间上界**。
   *    · 宿主珠若比"这次位移可能花掉的时间"更旧，它就不再是 `元册 21:136` 说的"**上一颗**场景珠"，
   *      而是**另一段时间切片**里的珠子——把附言写进去 = **时间轴上的张冠李戴**
   *      （与 `dialogueBeadService.js:83` 登记的"回查最近一颗会张冠李戴到同场别的角色"同型）。
   *    · ★不用 `getMoveTimeCost(from,to)` 现场算窗：①它要查库/走缓存（凝缩路径只该查一次）；
   *      ②跨丘路径得 360 辰 ⇒ 窗被放到一个月，反而**放松**了本守卫。闸门不许被路径数据放宽：
   *      固定 12 辰是**收紧**方向 ⇒ 跨丘同卦的凝缩可能找不到宿主，宁缺（不写脏）。见回执 §五。
   *
   * ══ 语义边界 ═══════════════════════════════════════════════════════════════════════════
   * · **窗不可判 ⇒ 不猜**（fail-closed）：`gameTime` 缺 / 无 `year` ⇒ 直接 null，不退回"无窗旧行为"。
   *   理由：无窗的旧行为正是本批要治的"写进陈年 skeleton 珠"；缺时刻时**不知道**哪颗在 12 辰内，
   *   猜"窗内"就是拿脏数据赌一次看不见的附言。调用方（`playerMovementBeadService` /
   *   `dialogueBeadService`）都已透传 `gameTime`，这条只在"将来有人漏传"时生效，
   *   且 probe 会标 `二级=不可判`（不谎报成"档里没珠"）。
   * · **宿主本身没有可用时刻 ⇒ 不参与**：`spacetime.year` 缺失时 `toTotalYears` 会把缺省 year 当 1
   *   （≈当前年）⇒ 会**假装**它就在窗内；故显式跳过（同 `routes/movement.js:115`「珠无游戏时间 ⇒ 不参与」）。
   * · **层锚占位（`hour=-1`）⇒ 不参与**：那是框架珠的"层锚"（`isLayerAnchorSpacetime` 唯一判别），
   *   不是实时刻，不能被当"上一颗"。
   * · **排序仍按写入序 `createdAt`**（与一级逐字同口径）：窗是**过滤器**、不是排序键。
   *   ★已知边界：若有回填脚本把"历史时刻珠"今天才写入，它们会占据候选批次前部但全部窗外；
   *   `CONDENSED_HOST_CANDIDATE_LIMIT=200` 是扫描安全超集，不是窗判据（与
   *   `routes/movement.js:48` 的 candidate limit 同法）。极端回填量下可能漏掉窗内更旧的宿主
   *   ⇒ 结果是**不写**（可见性损失），不是写脏。
   *
   * ══ ★★P2 按归属择主（2026-10-19 反核后修 · 本批最重的一条）══════════════════════════
   * 旧实现：先按窗/白名单/flesh 选出一颗，再由调用方 `_isCondensedHostOwnedBy` **事后否决**。
   * P3 实证：窗内同时有「近处别人的珠」+「远处玩家自己的珠」⇒ 选中近处、否决、**不再退回远处**
   *   ⇒ 即使存在合格宿主也会丢附言（净退步）。
   * 修法：owner 条件写进**查询**（`_condensedHostOwnerQuery`），"别人的珠"根本不进候选；
   *   并在 JS 判定层再用 `_isCondensedHostOwnedBy` 复筛一次（查询层 + 判定层**双向一致**，
   *   防桩/宽松查询忽略条件——判例「桩不得自证」）。
   * 判据：
   *   · player 位移 ⇒ 宿主 `ownerType='player' && ownerId=playerId`，或 `ownerType='playerCharacter'`
   *     （玩家自定义角色的过去·`chronicle-v2.js:89-91`·**归玩家侧**）；
   *   · character 位移 ⇒ 宿主 `ownerType='character' && ownerId=characterId`；
   *   · 归属不可判（ownerId 缺）⇒ 不查、不猜（fail-closed）。
   * `_findSaveLevelCondensedHostOfOtherOwner` 只用于**未命中后的诊断**：把"有别人的珠"这件事
   *   找出来，让失败理由能分成 `no-owned-host`（有别人的珠但没有她的）与
   *   `no-host-scene-bead`（连候选都没有）。它不是择主路径。
   *
   * @param {Object} p
   * @param {String} p.gameId
   * @param {String} p.saveId
   * @param {Object} p.gameTime 存档当前游戏时刻（窗基准·**必需**；缺 ⇒ 不命中）
   * @param {'player'|'character'|string} p.ownerType 本次位移归属类型
   * @param {String|null} p.ownerId 本次位移归属 id（player=userId / character=角色 id）
   * @returns {Promise<Object|null>} 命中的宿主珠（lean）；无合格候选/参数缺失 ⇒ null
   */
  static async _findSaveLevelCondensedHost({ gameId, saveId, gameTime, ownerType, ownerId, playerCharacterOwnerId } = {}) {
    if (!gameId || !saveId) return null;
    // 窗基准不可判 ⇒ 不猜（见上「窗不可判 ⇒ 不猜」）。
    if (!gameTime || gameTime.year == null) return null;
    // ★归属不可判 ⇒ 不查（fail-closed）：没有 ownerId 就没有"按归属择主"的依据，
    //   退回"谁最近用谁"正是本批要治的写错人。
    const ownerFilter = this._condensedHostOwnerQuery({ ownerType, ownerId, playerCharacterOwnerId });
    if (!ownerFilter) return null;
    return this._scanCondensedHostCandidates({
      gameId, saveId, gameTime, ownerFilter,
      ownerType, ownerId, playerCharacterOwnerId, expectOwner: true
    });
  }

  /**
   * ★P2 诊断专用：窗内**存在候选**、但**不属于本位移 owner** 的第一颗。
   * 只用于未命中后的理由分类（`no-owned-host` vs `no-host-scene-bead`），**不参与择主**。
   * 查询与判定层复用了 `_scanCondensedHostCandidates` 的全部守卫，保证"别人的珠"与
   * "合格主"在同一把尺子下比较（否则分类会因窗/白名单口径不同而漂）。
   */
  static async _findSaveLevelCondensedHostOfOtherOwner({ gameId, saveId, gameTime, ownerType, ownerId, playerCharacterOwnerId } = {}) {
    if (!gameId || !saveId) return null;
    if (!gameTime || gameTime.year == null) return null;
    const otherFilter = this._condensedHostOtherOwnerQuery({ ownerType, ownerId, playerCharacterOwnerId });
    if (!otherFilter) return null;
    return this._scanCondensedHostCandidates({
      gameId, saveId, gameTime, ownerFilter: otherFilter,
      ownerType, ownerId, playerCharacterOwnerId, expectOwner: false
    });
  }

  /**
   * 「本位移 owner」的 Mongo 归属条件（一处实现，查询层与诊断层共用）。
   *
   * ★为什么 player 分支要 `$or` 出 `playerCharacter`：
   *   `chronicle-v2.js:89-91` 明示 `'playerCharacter'` = **玩家自定义角色的过去**
   *   （`ownerId = UserCharacter._id`）。生产有 24 颗有 flesh 的这类叙事珠，此前被旧闸
   *   全挡在门外；对玩家位移而言它们**就是玩家侧**的珠。
   * ★为什么 playerCharacter **不比对 ownerId**：它的 id 是 UC._id，与 playerId（userId）
   *   不是同一命名空间；档界已由 `gameId/saveId` 限定，同档内的 playerCharacter 即本档玩家。
   * ★归属不可判（ownerType/ownerId 任一空）⇒ 返回 null（调用方必须放弃查询，不许退化成"不过滤"）。
   *
   * @returns {Object|null} 可直接展开进 `find()` 的条件；不可判 ⇒ null
   */
  /** ★UC-ISO-P1：只读解析本档选定玩家 UC（data.userCharacter.characterId）供玩家位移归属收窄 */
  static async _resolvePlayerUcOwnerIdForSave(saveId) {
    if (!saveId) return null;
    try {
      const s = await UserSave.findById(saveId).select('data.userCharacter.characterId').lean();
      const cid = s && s.data && s.data.userCharacter && s.data.userCharacter.characterId;
      return cid ? String(cid) : null;
    } catch (_) {
      return null;
    }
  }

  static _condensedHostOwnerQuery({ ownerType, ownerId, playerCharacterOwnerId } = {}) {
    const t = String(ownerType || '');
    const id = ownerId == null ? '' : String(ownerId);
    if (!t || !id) return null;
    if (t === 'player') {
      const list = [{ ownerType: 'player', ownerId: id }];
      // 传了 playerCharacterOwnerId（生产）按本档 UC 卡 ownerId 或 null 排除；未传（旧纯函数调用）保持旧放行
      if (playerCharacterOwnerId !== undefined && playerCharacterOwnerId !== null && String(playerCharacterOwnerId) !== '') {
        list.push({ ownerType: 'playerCharacter', ownerId: String(playerCharacterOwnerId) });
      } else if (playerCharacterOwnerId === undefined) {
        list.push({ ownerType: 'playerCharacter' });
      }
      return { $or: list };
    }
    if (t === 'character') return { ownerType: 'character', ownerId: id };
    // 未知/其他归属：同型同 id（fail-closed；不猜）
    return { ownerType: t, ownerId: id };
  }

  /**
   * 与 `_condensedHostOwnerQuery` 互补的条件：**不属于本位移 owner** 的候选。
   * 只给诊断用；`$nor` 与其它字段是 AND 关系，可安全展开。
   */
  static _condensedHostOtherOwnerQuery({ ownerType, ownerId, playerCharacterOwnerId } = {}) {
    const t = String(ownerType || '');
    const id = ownerId == null ? '' : String(ownerId);
    if (!t || !id) return null;
    if (t === 'player') {
      // 与 _condensedHostOwnerQuery 严格互补对称（判例㉑）：$nor 子条件逐项镜像
      const list = [{ ownerType: 'player', ownerId: id }];
      if (playerCharacterOwnerId !== undefined && playerCharacterOwnerId !== null && String(playerCharacterOwnerId) !== '') {
        list.push({ ownerType: 'playerCharacter', ownerId: String(playerCharacterOwnerId) });
      } else if (playerCharacterOwnerId === undefined) {
        list.push({ ownerType: 'playerCharacter' });
      }
      return { $nor: list };
    }
    if (t === 'character') return { $nor: [{ ownerType: 'character', ownerId: id }] };
    return { $nor: [{ ownerType: t, ownerId: id }] };
  }

  /**
   * 候选扫描的**唯一实现**：查询层过滤 + JS 判定层复筛。
   * `expectOwner=true` 找"属于本位移 owner"的主；`false` 找"别人的珠"（诊断）。
   */
  static async _scanCondensedHostCandidates({
    gameId, saveId, gameTime, ownerFilter, ownerType, ownerId, playerCharacterOwnerId, expectOwner
  } = {}) {
    // ── 查询层：白名单 + flesh 非空 + 排除移动珠 + **归属**；窗留给 JS
    //    （Mongo 里重写历法算式 = 第二套口径）──
    // ★查询异常**不许吞**：吞成 `[]` 会把"没查成"谎报成"档里没有"（调用方靠异常标 `两级=未知`）。
    const candidates = await ChronicleV2.find({
      gameId,
      saveId,
      ...ownerFilter,
      eventType: { $in: CONDENSED_HOST_EVENT_TYPES },
      beadType: { $ne: 'movement' },
      flesh: { $nin: [null, ''] }
    }).sort({ createdAt: -1, _id: -1 }).limit(CONDENSED_HOST_CANDIDATE_LIMIT).lean();

    // ── 判定层：守卫在 JS 各再判一次（防桩/宽松查询忽略 `$in`/owner，判例「桩不得自证」）──
    for (const cand of (candidates || [])) {
      // ⓪ 归属复筛：查询层已过滤，这里再判一次——查询条件可能被桩或未来改动破坏。
      //    `expectOwner=false` 时反过来：只要"不是她的"（诊断用）。
      const owned = MovementBeadEngine._isCondensedHostOwnedBy({ host: cand, ownerType, ownerId, playerCharacterOwnerId });
      if (expectOwner === true && !owned) continue;
      if (expectOwner === false && owned) continue;
      // ① flesh 非空（`$nin` 拦不住纯空白串 ⇒ trim 复筛）
      if (!String(cand?.flesh || '').trim()) continue;
      // ② 白名单（第二道：查询条件被桩忽略时仍然拦得住）
      if (!CONDENSED_HOST_EVENT_TYPES.includes(cand.eventType)) continue;
      // ③-a 宿主必须有**实时刻**：无 year 的珠会被 `toTotalYears` 当"当前年"（假窗内）；
      //     层锚占位（框架珠 hour=-1）不是时刻。
      if (!cand.spacetime || cand.spacetime.year == null) continue;
      if (isLayerAnchorSpacetime(cand.spacetime)) continue;
      // ③-b 12 辰窗：`now - 宿主` 换算成辰后必须落在 [0, 12]（容浮点噪声）
      const hoursAgo = MovementBeadEngine._gameHoursBetween(gameTime, cand.spacetime);
      if (hoursAgo === null) continue;
      if (hoursAgo < -HOUR_EPSILON) continue;                       // 晚于当前（时钟回拨/跨档）⇒ 不是"上一颗"
      if (hoursAgo > CONDENSED_HOST_WINDOW_HOURS + HOUR_EPSILON) continue; // 窗外 ⇒ 不是这段时间的"上一颗"
      return cand;
    }
    return null;
  }

  /**
   * 游戏时间差（单位：**辰**·later 减 earlier）。入参任一缺 `year` ⇒ null（不硬判）。
   *
   * ★为什么在此重写而不是 require `routes/movement.js` 的同名函数：
   *   分层方向是 Route → Service，Service 反向 require 路由会形成环（路由已 require 本服务所在层）。
   *   ★公式与 `routes/movement.js:74-78` **逐字同式同口径**，除数是权威派生量
   *   `LAYER_SPAN_YEARS.hour`（= 1/(12×30×12) 年），**不内联 12×30×12**。
   *   ★残留债（已登记回执 §五）：同一 3 行算式现存在两处，下一批可上收到
   *   `config/time-hierarchy`（那里已经有 `LAYER_SPAN_YEARS` / `toTotalYears`，是它的自然归属）。
   *
   * @param {Object} laterTime - 较晚的 8 维时刻
   * @param {Object} earlierTime - 较早的 8 维时刻
   * @returns {Number|null} 辰差（可为负）；不可判 ⇒ null
   */
  static _gameHoursBetween(laterTime, earlierTime) {
    if (!laterTime || !earlierTime) return null;
    if (laterTime.year == null || earlierTime.year == null) return null;
    const deltaYears = toTotalYears(laterTime) - toTotalYears(earlierTime);
    return deltaYears / LAYER_SPAN_YEARS.hour;
  }

  /**
   * ★P1-b · 凝缩态的**过渡文本**（一行，不展开叙事·`元册 21:130-131`）
   *
   * 为什么复用 `BreathController.getPhaseTemplate` 而不是另写一句：
   *   · 同一份相位词表、同一处展示名解析（`SceneNameResolver` 已 warm ⇒ 拼音永不进文案）；
   *   · P0 已修好占位符填充（`_fillTemplateSlots`）⇒ 附言不会带 `{scene}` 这类脏字面量；
   *   · 另写一句 = 第二套兜底文案，未来改词只改一处会漂移（判例㉑「不另造机制」）。
   * 取 JOURNEY 第 1 句：凝缩态是**过渡**（不是启程、也不是抵达），语义最贴。
   */
  static _buildCondensedTransitionText({ fromScene, toScene, gameId = null } = {}) {
    return BreathController.getPhaseTemplate(MOVEMENT_PHASE.JOURNEY, {
      breathIndex: 1,
      totalBreaths: 1,
      fromScene,
      toScene,
      gameId
    });
  }

  /**
   * 构建 movementMeta 与 segments（不写入数据库）
   * P3-CB：供 expandOffstageMovement 复用，实现「潜龙→见龙」只更新不新建
   *
   * @param {Object} params
   * @returns {Promise<{ movementMeta: Object, finalSegments: Array }>}
   */
  static async buildMovementMeta({
    fromScene,
    toScene,
    entities = [],
    gameTime,
    segments = [],
    isCondensed = false,
    subjectName = null,
    gameId = null
  }) {
    // 1. 获取路径与卦象
    const pathResult = await SceneTopologyService.getPath(fromScene, toScene, { maxDepth: 3, gameId });
    const path = pathResult ? pathResult.path : null;
    const pathHexagramData = await SceneTopologyService.getPathHexagram(fromScene, toScene, gameId);
    const pathHexagram = pathHexagramData.combinedHexagram
      || pathHexagramData.sequence?.[0]?.hexagram?.name
      || '';

    // 2. 计算息数与复杂度
    // ★SM-8（TD-20261116-SM8·调用点预解析注入）：跨区域判据喂 parentRef（治错位档前缀假话）
    const [fromParent, toParent] = await Promise.all([
      SceneTopologyService.getParentRefOf(gameId, fromScene),
      SceneTopologyService.getParentRefOf(gameId, toScene)
    ]);
    const complexityBonus = BreathController.calculateComplexity({ entities, fromScene, toScene, gameId, fromParent, toParent });
    const breathCalc = BreathController.calculateDynamicBreath({
      baseBreaths: isCondensed ? 1 : 3,
      yaoTriggerCount: 0,
      complexityBonus
    });
    const breathType = BreathController.determineBreathType(breathCalc);

    const maxBreaths = breathCalc.maxBreaths;

    // 3. 如果调用方未提供 segments，按模板生成
    // GW-013 工序4：预热场景展示名缓存（模板函数同步取缓存，拼音永不进文案）
    await SceneNameResolver.warm(gameId, [fromScene, toScene]);
    let finalSegments = segments;
    if (!finalSegments || finalSegments.length === 0) {
      finalSegments = this._buildDefaultSegments({ fromScene, toScene, maxBreaths, subjectName, gameId });
    }

    // 4. 校验/截断 segments
    const actualBreaths = Math.min(finalSegments.length, maxBreaths);
    const isIncomplete = finalSegments.length > maxBreaths;
    finalSegments = finalSegments.slice(0, maxBreaths).map((seg, idx) => ({
      ...seg,
      breathIndex: idx + 1
    }));

    // 5. 构建 movementMeta
    const movementMeta = {
      maxBreaths,
      breathCount: actualBreaths,
      startScene: fromScene,
      endScene: toScene,
      pathHexagram,
      // ★TD-20261018-MOVESTATE P1-a · **两套语义，本批只让写入口按象态判定，此处保留「凝缩息数」语义**：
      //   · 本行 = **息数判据**（`maxBreaths <= 1` ⇒ condensed），答的是「这一颗珠子内部展开几息」；
      //   · 写入口（`createCompanionMovement` / `expandOffstageMovement`）的 `isCondensed` 参数
      //     = **象态判据**（`deriveMovementState` 比卦），答的是「这颗珠该不该存在」。
      //   ⇒ 两者**不可互相替代**：缺卦时象态是 flow，但因复杂度低仍可能是 1 息；
      //     把本行改成象态会让「息数」字段失去自己的含义（且凝缩态已在写入口分叉、根本走不到这里）。
      //   为什么本批**不动**本行：改它等于偷偷改「凝缩息数」的既有语义（本令红线：不顺手改既有语义）。
      isCondensed: breathType.type === 'condensed',
      isIncomplete,
      participants: entities.map(e => e.id || e.characterId || e),
      segments: finalSegments
    };

    return { movementMeta, finalSegments };
  }

  /**
   * 生成默认 3 息移动 segment（起身 / 途经 / 抵达）
   * @param {Object} params
   * @returns {Array}
   */
  static _buildDefaultSegments({ fromScene, toScene, maxBreaths = 3, subjectName = null, gameId = null }) {
    // GW-013 工序4：展示名走 SceneNameResolver 同步缓存（buildMovementMeta 已 warm；冷缓存回退「某处/彼处」）
    const fromName = fromScene ? SceneNameResolver.resolveSync(gameId, fromScene) : '某处';
    const toName = toScene ? SceneNameResolver.resolveSync(gameId, toScene) : '彼处';
    const subject = subjectName || '你';

    if (maxBreaths < 3) {
      return [{
        phase: MOVEMENT_PHASE.DEPARTURE,
        text: `${subject}从${fromName}出发，瞬息间已至${toName}。`,
        breathIndex: 1,
        semanticTag: 'move',
        yaoTrigger: { triggered: false },
        tagConfidence: 1.0
      }];
    }

    return [
      {
        phase: MOVEMENT_PHASE.DEPARTURE,
        text: `${subject}从${fromName}起身告辞，踏上前往${toName}的路。`,
        breathIndex: 1,
        semanticTag: 'move',
        yaoTrigger: { triggered: false },
        tagConfidence: 1.0
      },
      {
        // TD-20260915-MOVEMENT-PHASE A：passage→journey（「途经」⊂旅途，text 承载叙事）+ C：引用基座
        phase: MOVEMENT_PHASE.JOURNEY,
        text: `${subject}途经${fromName}与${toName}之间的山道，脚步不停。`,
        breathIndex: 2,
        semanticTag: 'move',
        yaoTrigger: { triggered: false },
        tagConfidence: 1.0
      },
      {
        phase: MOVEMENT_PHASE.ARRIVAL,
        text: `${subject}抵达${toName}，稍作整顿。`,
        breathIndex: 3,
        semanticTag: 'move',
        yaoTrigger: { triggered: false },
        tagConfidence: 1.0
      }
    ];
  }

  /**
   * 流动态/变爻态：按息逐段写入（事后识别方案）
   * 先写入初始珠子，然后逐息追加 segment，最后闭合
   *
   * @param {Object} params
   * @returns {Promise<Object>} 写入后的 ChronicleV2 珠子
   */
  static async recordMovementFlow({
    fromScene,
    toScene,
    entities = [],
    gameId,
    saveId,
    gameTime,
    playerId,
    generateNarrativeFn  // 外部传入的叙事生成函数 (phase, prompt) => narrative
  }) {
    try {
      // 1. 获取路径与卦象
      const pathHexagramData = await SceneTopologyService.getPathHexagram(fromScene, toScene, gameId);
      const pathHexagram = pathHexagramData.combinedHexagram
        || pathHexagramData.sequence?.[0]?.hexagram?.name
        || '';

      // 2. 初始化息数
      // ★SM-8（TD-20261116-SM8·调用点预解析注入）：跨区域判据喂 parentRef（治错位档前缀假话）
      const [fromParent, toParent] = await Promise.all([
        SceneTopologyService.getParentRefOf(gameId, fromScene),
        SceneTopologyService.getParentRefOf(gameId, toScene)
      ]);
      const complexityBonus = BreathController.calculateComplexity({ entities, fromScene, toScene, gameId, fromParent, toParent });
      let maxBreaths = 3;  // 初始上限，事后识别动态追加
      let currentBreath = 0;
      let yaoTriggerCount = 0;
      const allSegments = [];
      const promptHistory = [];

      // 3. 逐息生成（事后识别循环）
      while (currentBreath < maxBreaths) {
        currentBreath++;

        // 3.1 检测是否需要渐近收束 Prompt
        const contractionPrompt = BreathController.getContractionPrompt(currentBreath, maxBreaths);

        // 3.2 判定当前 phase
        const phase = BreathController.determinePhase(currentBreath, maxBreaths);

        // 3.3 生成叙事 Prompt
        const segmentPrompt = BreathController.generateSegmentPrompt({
          breathIndex: currentBreath,
          totalBreaths: maxBreaths,
          fromScene,
          toScene,
          pathHexagram,
          entities,
          phase
        });

        // 3.4 记录渐近收束 Prompt 历史
        if (contractionPrompt) {
          promptHistory.push({
            breathIndex: currentBreath,
            prompt: `[收束指令] ${contractionPrompt.text} ${contractionPrompt.instruction}`,
            injectedAt: new Date()
          });
        }

        // 3.5 调用外部生成函数获取叙事（或模板兜底）
        let narrative = '';
        if (generateNarrativeFn) {
          narrative = await generateNarrativeFn(phase, segmentPrompt, contractionPrompt);
        } else {
          // 无外部生成函数，使用模板兜底
          narrative = BreathController.getPhaseTemplate(phase, {
            breathIndex: currentBreath, totalBreaths: maxBreaths, fromScene, toScene
          });
        }

        // 3.6 语义标签检测（规则驱动）
        const semanticTag = this._detectSemanticTag(narrative);

        // 3.7 组装 segment
        const segment = {
          phase,
          text: narrative,
          breathIndex: currentBreath,
          semanticTag,
          yaoTrigger: {
            triggered: false  // 事后识别由外部触发更新
          },
          tagConfidence: 0.8
        };

        allSegments.push(segment);

        // 3.8 检查是否达到阳极（9 息）
        if (currentBreath >= 9) {
          break;
        }
      }

      // 4. 最终闭合：写入单颗 movement 珠子
      const isIncomplete = currentBreath >= 9;
      const movementMeta = {
        maxBreaths: Math.max(maxBreaths, currentBreath),
        breathCount: currentBreath,
        startScene: fromScene,
        endScene: toScene,
        pathHexagram,
        isCondensed: false,
        isIncomplete,
        participants: entities.map(e => e.id || e.characterId || e),
        segments: allSegments,
        promptHistory
      };

      const fromDisplayName = await SceneNameResolver.resolve(gameId, fromScene);
      const toDisplayName = await SceneNameResolver.resolve(gameId, toScene);
      // ★TD-20261026-V2（M2）：语义尾巴事实（有台词/几次爻变）——同一语义单点实现（narrativeLedger）
      const facts = NarrativeLedger.movementPointFacts(allSegments);
      const result = await chronicleService.record({
        gameId,
        saveId,
        ownerType: 'player',
        ownerId: playerId,
        eventType: 'move',
        beadType: 'movement',
        spacetime: { ...gameTime, sceneId: toScene },
        // ★TD-20261026-V2（M2）：点题行（规则兜底）——本次写入**已是封珠态**，息数与语义尾巴都可算。
        summary: NarrativeLedger.buildMovementPointLine({
          handoff: {
            fromSceneName: fromDisplayName,
            toSceneName: toDisplayName,
            participants: Array.isArray(movementMeta.participants) ? movementMeta.participants : []
          },
          actualBreaths: currentBreath,
          plannedBreaths: Number(maxBreaths) || currentBreath,
          hasDialogue: facts.hasDialogue,
          yaoTriggerCount: facts.yaoTriggerCount
        }),
        flesh: allSegments.map(s => s.text).join('\n'),
        content: {
          type: 'movement',
          segments: allSegments
        },
        movementMeta,
        beadManifest: {
          isMovement: true,
          totalBreaths: currentBreath,
          isCondensed: false,
          isIncomplete
        },
        sceneId: toScene
      });

      Logger.info(`[MovementBeadEngine] 流动态移动辰珠写入成功: ${fromScene} → ${toScene}, ${currentBreath} 息`);
      // ★N24（批三补修）：与 `recordMovement` **同形归一**——`chronicleService.record` 返回
      //   mongoose Document，而 `{...doc}` 会丢字段（`entryId` 变 undefined）。本函数生产 0 调用方
      //   （仅测试），但同族未治 ⇒ 同批归一为纯对象，防未来踩同一个坑。
      return (result && typeof result.toObject === 'function') ? result.toObject() : { ...(result || {}) };

    } catch (error) {
      Logger.error('[MovementBeadEngine] 流动态移动辰珠写入失败:', error.message);
      // TD-20260915-MOVEMENT-PHASE #5b：与 recordMovement 对称（判例㉑——不按来源打补丁）
      await this._writeFailureEvidence({ fromScene, toScene, gameId, saveId, gameTime, ownerType: 'player', ownerId: playerId, error });
      throw error;
    }
  }

  /**
   * 移动过程中追加 segment（用于对话式逐息推进）
   * 检测到爻变后，追加 segment 并更新 maxBreaths
   *
   * @param {String} entryId - 珠子 entryId
   * @param {Object} segment - 新 segment
   * @param {Object} options - { incrementMaxBreaths }
   * @returns {Promise<Object|null>} 更新后的珠子或 null
   */
  static async appendSegment(entryId, segment, { incrementMaxBreaths = false } = {}) {
    try {
      const bead = await ChronicleV2.findOne({ entryId });
      if (!bead) {
        Logger.warn('[MovementBeadEngine] 追加 segment 失败：珠子不存在', entryId);
        return null;
      }

      if (!bead.movementMeta) {
        Logger.warn('[MovementBeadEngine] 追加 segment 失败：珠子无 movementMeta', entryId);
        return null;
      }

      // 追加 segment
      bead.movementMeta.segments.push(segment);
      bead.movementMeta.breathCount = bead.movementMeta.segments.length;

      // 如果需要，增加 maxBreaths（上限 9）
      if (incrementMaxBreaths) {
        bead.movementMeta.maxBreaths = Math.min(bead.movementMeta.maxBreaths + 2, 9);
      }

      // 更新 isIncomplete
      bead.movementMeta.isIncomplete = bead.movementMeta.segments.length >= bead.movementMeta.maxBreaths;

      // 更新 flesh
      bead.flesh = bead.movementMeta.segments.map(s => s.text).join('\n');

      await bead.save();
      Logger.info(`[MovementBeadEngine] segment 追加成功: ${entryId}, 当前 ${bead.movementMeta.breathCount} 息`);
      return bead;

    } catch (error) {
      Logger.error('[MovementBeadEngine] 追加 segment 失败:', error.message);
      return null;
    }
  }

  /**
   * 更新 segment 的爻变触发信息（事后识别）
   *
   * @param {String} entryId - 珠子 entryId
   * @param {Number} breathIndex - 息序号（1-based）
   * @param {Object} yaoTrigger - { triggered, yaoPosition, preState, postState }
   * @returns {Promise<Object|null>} 更新后的珠子或 null
   */
  static async updateYaoTrigger(entryId, breathIndex, yaoTrigger) {
    try {
      const bead = await ChronicleV2.findOne({ entryId });
      if (!bead || !bead.movementMeta) return null;

      const segment = bead.movementMeta.segments.find(s => s.breathIndex === breathIndex);
      if (!segment) {
        Logger.warn(`[MovementBeadEngine] 更新爻变失败：segment ${breathIndex} 不存在`, entryId);
        return null;
      }

      segment.yaoTrigger = {
        triggered: yaoTrigger.triggered || false,
        yaoPosition: yaoTrigger.yaoPosition || 'first',
        preState: yaoTrigger.preState || '',
        postState: yaoTrigger.postState || ''
      };

      // 如果触发爻变，更新语义标签为 tension
      if (yaoTrigger.triggered) {
        segment.semanticTag = 'tension';
      }

      await bead.save();
      Logger.info(`[MovementBeadEngine] 爻变更新成功: ${entryId} breathIndex=${breathIndex}`);
      return bead;

    } catch (error) {
      Logger.error('[MovementBeadEngine] 更新爻变失败:', error.message);
      return null;
    }
  }

  // ═══════════════════════════════════════════════════════════
  // 辅助方法
  // ═══════════════════════════════════════════════════════════

  /**
   * TD-20260915-MOVEMENT-PHASE #5b（雷 2026-09-15 定音：补偿降级写）
   * 移动珠落库失败（如 validation 被 enum 弹掉）时，补写一颗凝缩存证珠：
   *   beadType='movement' · movementMeta.isCondensed=true · breathCount=1 ·
   *   summary=MOVEMENT_FAILURE.SUMMARY · ★不含 segments 数组 ⇒ 不触发 segments[].phase enum 校验。
   * 目的：保住「玩家离场移动过」的证据链（观测台/爻变封珠的 movement 源），不让珠静默消失。
   * 响亮三件套：Logger.warn + probe(MOVEMENT_FAILURE.PROBE='movement-bead-fail') +
   *   metadata.movementRecordFailed=true（观测台移动面板/地图窗口据此显示「该次移动记录失败」）。
   * 补偿写本身失败只记日志、不再上抛（原错误才是主责任）。
   *
   * @returns {Promise<Object|null>} 存证珠或 null
   */
  static async _writeFailureEvidence({ fromScene, toScene, gameId, saveId, gameTime, ownerType = 'player', ownerId = null, error, session = null }) {
    try {
      // ★TD-20261018-MOVESESSION：存证珠随主珠一起进/不进事务（同一个 session）
      const evidence = await chronicleService.record({
        gameId,
        saveId,
        ownerType: ownerType || 'player',
        ownerId: ownerId || '',
        eventType: 'move',
        beadType: 'movement',
        spacetime: { ...(gameTime || {}), sceneId: toScene },
        summary: MOVEMENT_FAILURE.SUMMARY,
        flesh: MOVEMENT_FAILURE.FLESH,
        movementMeta: {
          maxBreaths: 1,
          breathCount: 1,
          startScene: fromScene || '',
          endScene: toScene || '',
          isCondensed: true
          // ★不含 segments ⇒ 不触发 phase enum 校验（失败根因与存证解耦）
        },
        beadManifest: {
          isMovement: true,
          totalBreaths: 1,
          isCondensed: true,
          isIncomplete: false
        },
        metadata: {
          movementRecordFailed: true,
          failureReason: String(error?.message || '').substring(0, 200)
        },
        sceneId: toScene
      }, { session });
      Logger.warn(`[MovementBeadEngine] 移动记录失败·凝缩存证已写入: ${fromScene} → ${toScene}, entryId=${evidence?.entryId}, 原因=${error?.message}`);
      try {
        const { probe } = require('../utils/probeLogger');
        probe(MOVEMENT_FAILURE.PROBE, `存证=${evidence?.entryId || '-'} 档=${String(saveId || '').slice(-8)} 路线=${fromScene}→${toScene} owner=${ownerType || 'player'} 原因=${String(error?.message || '').substring(0, 80)}`);
      } catch (_) { /* 埋点静默 */ }
      // ★N24 剩余（批三补修二轮·P3 复核）：与 `:400` / `recordMovement` **同法归一为纯对象**。
      //   现状消费方只做属性访问（`evidence?.entryId`）⇒ 暂无损失；但返回 mongoose Document
      //   会让 `{...evidence}` 丢字段（同族坑）⇒ 同批治掉，防未来踩。
      return (evidence && typeof evidence.toObject === 'function') ? evidence.toObject() : evidence;
    } catch (evidenceErr) {
      Logger.error('[MovementBeadEngine] 凝缩存证写入也失败（不再上抛，原错误为准）:', evidenceErr.message);
      return null;
    }
  }

  /**
   * 语义标签检测（规则驱动）
   */
  static _detectSemanticTag(narrative) {
    if (!narrative) return 'move';
    if (/战斗|打斗|厮杀|迎敌|拔剑|刀光|血|战/.test(narrative)) return 'combat';
    if (/交心|倾诉|心事|秘密|信任|理解|说起|谈起/.test(narrative)) return 'bond';
    if (/发现|探索|遗迹|洞穴|入口|暗门|奇物|异象/.test(narrative)) return 'explore';
    if (/靠近|依偎|触碰|体温|心跳|气息|眸|手/.test(narrative)) return 'intimate';
    if (/危机|紧迫|危险|逃|追|包围|杀气|阴谋/.test(narrative)) return 'tension';
    return 'move';
  }

  /**
   * 验证语义标签是否合法
   */
  static _validateSemanticTag(tag) {
    const validTags = ['move', 'bond', 'combat', 'explore', 'intimate', 'tension'];
    return validTags.includes(tag);
  }
}

// ★任务 4：把提示文本挂到类上，供锚/读侧引用同一字面（避免前端与后端各写一份而漂移）。
MovementBeadEngine.CONDENSED_ATTACH_FAILED_NOTE = CONDENSED_ATTACH_FAILED_NOTE;

module.exports = MovementBeadEngine;
