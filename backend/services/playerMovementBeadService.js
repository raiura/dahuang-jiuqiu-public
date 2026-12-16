const Logger = require('../utils/logger');
const { ChronicleV2, UserSave, Character } = require('../models');
const chronicleService = require('./chronicleService');
const MovementBeadEngine = require('./movementBeadEngine');
const BreathController = require('./breathController');
const SceneTopologyService = require('./sceneTopologyService');
const SceneNameResolver = require('./sceneNameResolver');
const PendingUtterance = require('./pendingUtterance');
// ★D 批 B-1/B-2（⑤叙事账本）：唯一定向写口（S-开程/S-每息/S-封程）
const NarrativeLedger = require('./narrativeLedger');
const ScheduleService = require('./scheduleService');
const BaziEngine = require('./baziEngine');
// S6 地基复用（零重复造）：
//   词表/息数封顶 ← constants/beadExpansion（辰珠展开态基座）
//   五行生克矩阵 ← constants/trigram-core（WUXING_MATRIX）
//   天干→五行   ← services/baziEngine.CONSTANTS.TG_ELEMENT
//   时间轴统一  ← config/time-hierarchy.toTotalYears（与前端 axis.js 同式同口径）
const { MOVEMENT_PHASE, MOVEMENT_PHASES, MAX_BREATHS } = require('../constants/beadExpansion');
const { WUXING_MATRIX } = require('../constants/trigram-core');
const { toTotalYears } = require('../config/time-hierarchy');
// ★#34（2026-11-12）：锚观法兜底——移动珠/角色锚补 observationProtocol（历史珠不动）
const { withDerivedObservationProtocol } = require('../utils/observationProtocolFallback');

/**
 * PlayerMovementBeadService - 玩家侧移动辰珠（同行的开启与闭合）
 *
 * TD-20260915-PLAYERMOVEMENT（雷 2026-09-15 定音 dingyined）：
 *   把玩家侧的移动辰珠接入辰珠展开态地基，与 NPC 侧同构（同一 movementMeta 结构）。
 *
 * 哲学依据：
 *   - 元册 27（息间余气传递律）：奇数息（1/3/5/7/9）= 安检点（校验象的当位，不调大模型）；
 *     偶数息（2/4/6/8）= 生成点（AI 产出叙事）；九息阳极封顶。
 *   - META-EXTENSION（闭而未断）：玩家中途退出 = 截断（isIncomplete）；
 *     续写不是恢复旧珠，而是开新珠、引用旧珠作为前因（metadata.prevBeadId）。
 *   - 设计定稿 v1.0 §10.3：participants 记录所有同行角色，凝练时按角色分组，旁观者不凝练。
 */
class PlayerMovementBeadService {

  // ═══════════════════════════════════════════════════════════
  // 常量（判定阈值——有名有姓，不藏魔数）
  // ═══════════════════════════════════════════════════════════

  /** NPC 同行判定三态（弹出对话框驱动接口的决策词表） */
  static COMPANION_DECISION = Object.freeze({
    AGREE: 'agree',       // 同意同行
    DECLINE: 'decline',   // 拒绝
    COUNTER: 'counter'    // 反问（"我现在有事，改天吧" / 另提去向）
  });

  /**
   * ★★死档常量（FAVORCLEAN F-1 · 2026-12-14）· **勿激活**：
   *   关系动态层门槛「好感低于此值 → 情分不足，拒绝同行」—— 与下方 ③ 档同生同死，
   *   只作**证据**保留（分支逐字不删），**不得**接到任何新数值判据上（`元册 16-去数值化宪章` §3.1 禁止#2）。
   *   · 引入：2026-09-15 `5eac93c9`（同行判定 P2 把 `favor < 30` 接在恒 undefined 的格上）；
   *   · 死于：2026-06-22 `0b2cae18` 起 `favor` 格就恒 undefined（读 `state.favor`，容器实名 `favorability`）；
   *     2026-09-21 去数值化甲案 `47246d05` 摘掉数值通道 ⇒ `buildPlayerContext` 只摊平 `relationshipFlags`
   *     ⇒ `playerContext?.favor` 恒 undefined ⇒ 门槛**从不被比较**；
   *   · 为何不删：留作"她为何从不拒绝"的现场证据（考古：`docs/运志/INV-20261214-FAVOR-DEADBRANCH_考古.md`）；
   *   · 防复发：`死档-命中` 探针（见 `judgeInvitation` ③ 档前）＋ `tests/favor-deadbranch-cleanup.test.js` FC-1/FC-2。
   */
  static MIN_FAVOR_FOR_COMPANION = 30;

  /** 七息来复·变息检测阈值：累计张力达到此值 → 爻变触发 */
  static MUTATION_TENSION_THRESHOLD = 0.6;

  // ═══════════════════════════════════════════════════════════
  // ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-1 · 交互通道（一息一请求）
  // ═══════════════════════════════════════════════════════════

  /**
   * ★移动珠的**生命周期相位**（`metadata.movementPhase` 的取值域）。
   *
   * ★为什么落在 `metadata`（Mixed）而不是 `movementMeta`：施工令 §十八明确
   *   「`metadata` 是 Mixed ⇒ 可直接写；**不要**往 `movementMeta` 塞未声明键」——
   *   `movementMeta` 是 mongoose 子 schema，未声明的键会被 **strict 静默剥掉**
   *   （`会典 80` 的 ③-strict 剥皮家族：写了、库里没有、没人报错）。
   *   ★代价（必须承认）：Mixed **没有任何校验** ⇒ 值只许从这张表取，禁止字面量
   *   （本文件内已 grep 可验：`'open'` / `'closed'` 只出现在本表与下方判断里）。
   *
   * ★为什么不复用 `constants/beadExpansion` 的 `DIALOGUE_PHASE`（值完全一样）：
   *   那是**对话珠**的生命周期词表（open/append/closed）。移动珠的交互生命周期只有
   *   两态（open 开放中 / closed 已封），**没有 append**（"续"表现为"再推一息"，
   *   不是对同一段的追加）。借用别域的词表 = 两域从此被绑死：将来对话珠加一态，
   *   移动珠会被迫跟着改（或相反）。★被放弃的方案：往基座新增第三张表 ——
   *   本批的改动面只许落在施工点文件，且这张表目前只有本服务读写（无第二个消费者），
   *   等它有第二个消费者时再上移基座才是"按需升格"。
   */
  static MOVEMENT_BEAD_PHASE = Object.freeze({
    OPEN: 'open',        // 开放珠：可 advance / 可 end
    CLOSED: 'closed'     // 已封：9 息自动封 或 玩家主动结束
  });

  /**
   * ★交互推进的**可调面**（施工令 §十 硬纪律 1/2：数值集中 + 策略给开关、默认保守）。
   *
   * | 开关 | env | 默认 | 含义 |
   * |:--|:--|:--|:--|
   * | `EXTEND_BEYOND_MAX_BREATHS` | `MOVEFLOW_ADVANCE_EXTEND_BEYOND_MAX` | **true** | 玩家能否把珠推过**估算**息数，直到 9 息硬顶 |
   * | `AUTO_CLOSE_AT_CEILING` | `MOVEFLOW_ADVANCE_AUTO_CLOSE` | **true** | 推到 9 息时自动把相位改成 closed |
   * | `BEAT_MERGE_ENABLED` | `MOVEFLOW_BEAT_MERGE_ENABLED` | **true** | ★P2 补丁：一拍（一次 `/advance`）走进**奇数息（安检点）**时，是否顺手再推一息到下一个生成点，把 AI 回应一起带回 |
   *
   * ★为什么 `EXTEND_BEYOND_MAX_BREATHS` 默认 **true**：雷 §14.2-3「具体聊几息可以先交给玩家」
   *   + §14.2-5「玩家有结束这段路的权利」+「9 息为硬上限」——
   *   `maxBreaths` 是 `calculateDynamicBreath` 的**预估**，不是天花板；
   *   若把它当硬顶，5 息路线的玩家永远只能聊 5 息，与定音直接冲突。
   *   ★为什么仍要这个开关：实测若发现"聊过头"（或成本吃不消），
   *   `MOVEFLOW_ADVANCE_EXTEND_BEYOND_MAX=false` 就退回"到预估就封"，**不改逻辑**。
   * ★为什么 `AUTO_CLOSE_AT_CEILING` 也给开关：§17.7 要求"第 9 息自动封"是定音，
   *   但"封"是不是该**同时**落 `isIncomplete` 属**体验问题**（自动封 ≠ 玩家中断）。
   *   本批口径：9 息封珠 = 阳极封顶 = **正常收束**，**不**置 `isIncomplete`
   *   （`isIncomplete` 只留给"玩家提前结束"与"旧通道被 interruptedAtBreath 截断"）。
   *
   * ★★为什么 `BEAT_MERGE_ENABLED` 默认 **true**（雷 §21.1 批评一的药）：
   *   真机「说完话 ⇒ 下一息是安检 ⇒ 必须再点一次继续才看到 AI 回应」= **一拍断成两拍**。
   *   对话珠的节律是"一拍一回应"（§21.3 判据：除了"移动"，其余都该和对话珠一样）。
   *   ⇒ 默认把"奇数息 + 下一个生成点"合成**一拍**；一次点击 = 一次 AI 回应（含后台验象）。
   *   ★为什么一定要能关（"别写太死"）：合并让单次请求的 AI 调用次数从"约每两拍一次"
   *     变成"每拍一次"（成本↑、单次回包↑），若实测觉得节奏太赶或延迟变长，
   *     `MOVEFLOW_BEAT_MERGE_ENABLED=false` 一键退回**甲形状**（一次一息），不动逻辑。
   *   ★为什么合并只发生在**奇数息起拍**的那一拍（不在偶数息再往后推）：
   *     偶数息本身就是"生成点"（一拍已经是一回应）；再推一息会把"下一拍"也吃掉，
   *     等于回退成"一次跑完 N 息"（§17.2 明令否定的旧形态）。
   */
  static ADVANCE_POLICY = Object.freeze({
    EXTEND_BEYOND_MAX_BREATHS:
      String(process.env.MOVEFLOW_ADVANCE_EXTEND_BEYOND_MAX || 'true').trim().toLowerCase() !== 'false',
    AUTO_CLOSE_AT_CEILING:
      String(process.env.MOVEFLOW_ADVANCE_AUTO_CLOSE || 'true').trim().toLowerCase() !== 'false',
    BEAT_MERGE_ENABLED:
      String(process.env.MOVEFLOW_BEAT_MERGE_ENABLED || 'true').trim().toLowerCase() !== 'false'
  });

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE · §十九「抵达时机定音」（雷 2026-10-19）的**可调面**
   *
   * 雷原话：「何时算抵达：这个可以用乙方案，玩家点「到此为止」也算抵达。」
   *   ⇒ **两个封珠点都算抵达**：①推到第 9 息自动封 ②玩家 `action:'end'`。
   *
   * | 开关 | env | 默认 | 含义 |
   * |:--|:--|:--|:--|
   * | `MIGRATE_ON_CLOSE` | `MOVEFLOW_ARRIVE_ON_CLOSE` | **true** | 封珠后是否把 `worldState.currentLocation` 迁到 `endScene` |
   * | `MIGRATE_NPC_ON_CLOSE` | `MOVEFLOW_ARRIVE_NPC_ON_CLOSE` | **true** | 封珠后是否把**同行 NPC** 的位移一起迁到 `endScene`（"她真的跟着走"） |
   *
   * 做了什么：它们只控制"封珠后要不要迁位置 / 迁谁的位"这一件事，**不控制"何时算封珠"**
   *   （封珠时机在 `ADVANCE_POLICY.AUTO_CLOSE_AT_CEILING` 与 `endMovementBead` 里，两件事不许混）。
   *
   * 为什么默认 true：§十九 是定音，不是候选 —— 默认值必须等于定音口径，
   *   否则"生产形态"与"雷定的形态"一开始就不同（本仓 ③-开关默认值反了的同族病）。
   *
   * ★为什么仍给这道闸（而不是把调用写死）：
   *   ① **回退面**（§10.2-2/6「策略给开关·默认保守」「不改逻辑只改常量/开关」）：
   *      真机上若发现"提前封珠把玩家挪到还没走到的场景"造成读侧异常，
   *      `MOVEFLOW_ARRIVE_ON_CLOSE=false` 一键退回**乙-1 改前形态**（封珠不迁位置），
   *      不需要改代码、也不需要重新理解这段逻辑。
   *   ② **反事实面**：A5 用它把"迁位置"整个摘掉 ⇒ A1/A2 必红（证明锚真的钉在这段调用上，
   *      而不是钉在"珠子刚好封了"这个与位置无关的事实上）。
   *   ★被放弃的方案：把口径做成三档枚举（`onCeiling | onEnd | both`）——
   *     §十九 已定音"两个封珠点都算"，再拆一档只会让"这一次到底算不算抵达"多一份**可漂移的口径**
   *     （本仓判例㉑：同一个决定不许有两处判据）。真到雷要改口径那天，该改的是这一行常量的**语义**，
   *     不是再加一档。
   *
   * ★为什么 NPC 那一格要**单独**一道闸（不并进 `MIGRATE_ON_CLOSE`）：
   *   ① **回退面不同**：玩家迁位只改 `worldState.currentLocation`（下一次读场景才消费）；
   *      NPC 位移会改 `resolveRuntimeLocation` / `releaseIfNoInteraction` 的**随行判据** ——
   *      真机若发现"她跟到终点后仍被认作随行"，可以只关 NPC 这一格，**玩家抵达照旧成立**。
   *   ② **反事实面**：N6 要单独摘掉 NPC 写入、同时保留玩家迁位（才能证明红的是 NPC 那一条，
   *      不是"玩家也没动"）。两件事共用一个布尔时，反事实分不清是哪一格失效。
   *   ★被放弃的方案：把两者并成一个布尔 —— 省一格常量，但"玩家到达"与"她跟着到"从此
   *     绑成同一件事，回退时只能整段丢（连玩家抵达一起失效）。
   */
  static ARRIVAL_POLICY = Object.freeze({
    MIGRATE_ON_CLOSE:
      String(process.env.MOVEFLOW_ARRIVE_ON_CLOSE || 'true').trim().toLowerCase() !== 'false',
    MIGRATE_NPC_ON_CLOSE:
      String(process.env.MOVEFLOW_ARRIVE_NPC_ON_CLOSE || 'true').trim().toLowerCase() !== 'false'
  });

  /**
   * ★★TD-20261019-MOVEFLOW-NARRATIVE · 交互通道「同行在**出发场景**建立」（补 P3 反核缺口）
   *
   * 雷 2026-10-19 定音（施工令 §十四）：「**移动辰珠就是一个在移动中交互的对话珠子**」——
   *   边走边聊的前提是**她得真的在走**。而 P3 实读发现：`/open` 从来不写 NPC 位移，
   *   封珠时也只迁玩家 ⇒ 文本里的 `[同行]` 与读侧 proximity/地图**分叉**（她留在原地）。
   *
   * | 开关 | env | 默认 | 含义 |
   * |:--|:--|:--|:--|
   * | `ESTABLISH_NPC_FOLLOW` | `MOVEFLOW_OPEN_NPC_FOLLOW` | **true** | `/open` 落珠后是否把同行 NPC 的位移**立到出发场景**并续期互动辰 |
   *
   * 做了什么：它只决定"开放珠时要不要替她写一笔出发点位移"；**不决定**"谁算同行"
   *   （同行由 `judgeInvitation` 判、由路由传下来的 `characterId` 指名），也**不迁移玩家**
   *   （§十九：`/open` 不迁玩家，玩家还在路上）。
   *
   * ★为什么默认 true：雷的定音是"NPC 真的要跟着走"，默认值必须等于定音口径；
   *   关掉它就退回 P3 反核时的旧形态（`/open` 只解除、不建立）——那是**回退面**，不是默认面。
   * ★为什么仍给这道闸（"别写太死"）：位移会进入 `resolveRuntimeLocation` 的读侧判据。
   *   真机若发现"交互通道的随行把别的读侧带歪"（例如同场景判定提前把她算在玩家身边），
   *   `MOVEFLOW_OPEN_NPC_FOLLOW=false` 一键退回旧形态，**不必改逻辑、也不必动封珠点**。
   * ★被放弃的方案：把建立随行放在**路由层**（照 `/invite` 的写法）——
   *   `/invite` 在路由层写是因为"一次生成"的整段路在请求内就发生完了，路由就是那笔事务的边界；
   *   而交互通道的**封珠**发生在服务层（9 息闸 + `endMovementBead`），若开放写路由、封珠写服务，
   *   "她跟不跟随"就横跨两层、两处判据。⇒ 开放与封珠两个副作用点都收在服务层，一读到底。
   */
  static OPEN_POLICY = Object.freeze({
    ESTABLISH_NPC_FOLLOW:
      String(process.env.MOVEFLOW_OPEN_NPC_FOLLOW || 'true').trim().toLowerCase() !== 'false'
  });

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-3 · 玩家自由输入的**消费策略**（可调面）
   *
   * | 开关 | env | 默认 | 含义 |
   * |:--|:--|:--|:--|
   * | `CARRY_TO_NEXT_GENERATION` | `MOVEFLOW_PLAYER_INPUT_CARRY` | **true** | 输入落在**奇数息**（无 AI 生成点）时，是否顺延到下一个生成点（偶数息） |
   * | `HISTORY_MAX` | `MOVEFLOW_PLAYER_INPUT_HISTORY_MAX` | **8** | ★P2 补丁：`metadata.playerInputTurns` 保留最近几条玩家原话（0 = 不记） |
   *
   * 做了什么：它只决定"玩家这句话如果正好赶上安检息，是被下一个生成点用掉，还是当场作废"。
   *
   * ★为什么默认 **true**（顺延）：一颗 5 息珠里，玩家在第 2 息后说话，下一次 advance
   *   产出的是第 3 息（**规则安检**，不调大模型）；若不顺延，**一半的输入会凭空消失**
   *   （玩家看得见自己发了、AI 却永远没回应）——那不是"保守"，是丢话。
   *   ★被放弃的方案：让前端自己算奇偶、只把输入挂在"下一次生成点"的 advance 上 ——
   *   前端不该维护一份"哪一息是生成点"的规则（那是后端节律的第二份实现）。
   * ★为什么仍给 false 这一档（"别写太死"）：实测若发现"顺延会让 AI 回一句隔了一息的
   *   话"（时序错位感），`MOVEFLOW_PLAYER_INPUT_CARRY=false` 就退回**严格同息**口径
   *   （落在安检息上的输入记 `droppedAtBreath`，不参与任何生成），不必改代码。
   *   ★两种口径的差别只在这一个布尔，不在两条代码路径里。
   *
   * ★★P2 补丁（真机问题#4：`输入=16` 被 `输入=13` 覆盖）：新增 `HISTORY_MAX` ——
   *   `metadata.playerInputTurn` 仍是**单对象**（= 最近一条的时序读数，旧消费者零改动），
   *   另以 `metadata.playerInputTurns`（**有界数组**，Mixed，不碰 strict 的 movementMeta）
   *   保留最近 N 条。为什么是"有界数组"而不是"单对象 + 再挂一份历史"：
   *   两者本质同一个东西，多一层壳只会让"哪份才算数"出现两份口径；而"无上限数组"
   *   正是本仓"珠子越写越胖"的老病 —— 本珠**最多 9 息**（`MAX_BREATHS`），
   *   每句上限 200 字（`MOVEFLOW_AI.PLAYER_INPUT_MAX_CHARS`）⇒ 上限天然存在（≤ ~2KB/珠）。
   *   ★默认 8 而不是 9：给"被作废/被取代"的那句也留位置（9 息之外仍可能有 2 句挤在同一拍）。
   *   ★为什么不上移到 `movementMeta`：它是 **strict 子 schema**，未声明键会被**静默剥掉**
   *   （`会典 80` 的 ③-strict 剥皮家族）——本批明确不动 schema。
   */
  static PLAYER_INPUT_POLICY = Object.freeze({
    CARRY_TO_NEXT_GENERATION:
      String(process.env.MOVEFLOW_PLAYER_INPUT_CARRY || 'true').trim().toLowerCase() !== 'false',
    // ★parseInt 的 NaN 必须走默认值（`Math.min(NaN, x) === NaN` 会把上限悄悄变成 0）；
    //   `Number.isFinite` 是这里唯一能区分"没给/给坏了"的判据。
    HISTORY_MAX: (() => {
      const n = parseInt(process.env.MOVEFLOW_PLAYER_INPUT_HISTORY_MAX, 10);
      if (!Number.isFinite(n)) return 8;
      // 上界 = 9（`MAX_BREATHS`）：一珠的交互点数上限就是它，再多的"历史"只能是旧珠残留
      return Math.max(0, Math.min(MAX_BREATHS, n));
    })()
  });

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-3 · **余气投影**是否吃玩家输入的开关
   *
   * 做了什么：每息闭合时，除 AI 正文的五行字/语义标签外，**也**从玩家这一息的原话里
   *   取五行字与情绪标签（同一套正则/同一套映射）。
   *
   * ★为什么默认 true：雷 §14.4「余气投影**也要吃玩家输入**（他说的话会改变气氛）」。
   * ★为什么必须可关：余气是**规则层**，它一变，爻变触发（`MUTATION_TENSION_THRESHOLD`）
   *   的时机就跟着变。实测若发现"玩家一句话把气氛推得太快"，关掉这一格即可回到
   *   "余气只由 AI 正文决定"（= 改前行为），不必回滚整批。
   *   被放弃的方案：把权值也做成常量（`WEIGHT=0.5`）—— 那需要先实测出"一句话该值多少"，
   *   现在没有这个读数；先只给"吃/不吃"二档，等实测再谈权值（"别写太死"不等于"先写一堆旋钮"）。
   */
  static RESIDUAL_QI_POLICY = Object.freeze({
    INCLUDE_PLAYER_INPUT:
      String(process.env.MOVEFLOW_PLAYER_INPUT_QI || 'true').trim().toLowerCase() !== 'false'
  });

  /**
   * ★C1 · 一息内"可归属段"的**业务层上界**（防外部 `generateFn` 灌进来一百段）。
   *
   * 为什么 AI 层已有 `MAX_SEGMENTS` 还要在业务层再有一道：
   *   `generateFn` 是**外部注入缝**（测试/脚本/将来别的实现），业务层不能假定它守规矩；
   *   且一旦灌进来，`movementMeta.segments[].parts` 会随珠子一起进 Prompt/备份/凝练。
   * ★为什么默认 8（不是 4）：AI 层的 4 是"提示词预算"，业务层的 8 是"存证上限"——
   *   两者管的事不同，不该用同一个数（同值不同源）。实测要放宽只改 env，不改代码。
   */
  static SEGMENT_POLICY = Object.freeze({
    MAX_PARTS: (() => {
      const n = parseInt(process.env.MOVEFLOW_SEGMENT_MAX_PARTS, 10);
      if (!Number.isFinite(n)) return 8;
      return Math.max(1, Math.min(MAX_BREATHS, n));   // 上界 = 9 息（再多的"段"没有意义）
    })()
  });

  // ═══════════════════════════════════════════════════════════
  // S2 · NPC 同行判定（角色日程 + 关系动态层）
  // ═══════════════════════════════════════════════════════════

  /**
   * 玩家邀请 NPC 同行 → NPC 判定（同意/拒绝/反问）
   *
   * 判定链（按条件分，不按来源打补丁——判例㉑）：
   *   ① 创作者锁定 / 不可交互        → 拒绝
   *   ② 下一辰日程另有去向（冲突）    → 反问（带 NPC 自己的去向）
   *   ③ 关系动态层情分不足            → 拒绝 ★**死档**（2026-09-21 去数值化甲案后 `favor` 恒 undefined；
   *                                     明标保留、勿激活；见下方 ③ 档注释与 `INV-20261214-FAVOR-DEADBRANCH`）
   *   ④ 默认                          → 同意
   *   ★生产实际可达 = ① / ② / ④ 三档；③ 只作证据保留（分支逐字未删）。
   *
   * @returns {Promise<{decision, reason, response, options, scheduleSource}>}
   */
  static async judgeInvitation({ gameId, saveId, characterId, destination, customText = '' }) {
    if (!gameId || !saveId || !characterId || !destination) {
      throw new Error('[PlayerMovementBeadService.judgeInvitation] 缺少必要参数');
    }

    const save = await UserSave.findById(saveId).lean();
    const gameTime = save?.data?.worldState?.gameTime || null;
    // ★TD-20260915-MOVEMENT-UI §六-N3（雷 2026-09-15 定音 A）：玩家当前位置 = **本函数已加载的
    //   那一份 save**（判例「影子权威」：不许再读第二处口径，如 runtimeState/对话珠 sceneId）。
    const playerSceneId = save?.data?.worldState?.currentLocation || '';
    const character = await Character.findById(characterId).lean();
    const npcName = character?.name || '对方';

    // 关系动态层上下文（scheduleService.relationshipModifiers 的消费载体）
    const playerContext = await ScheduleService.buildPlayerContext(saveId, characterId);
    const current = await ScheduleService.querySchedule({ characterId, gameId, saveId, gameTime, playerContext });
    const next = await ScheduleService.queryNextHourSchedule({ characterId, gameId, saveId, gameTime, playerContext });

    const D = this.COMPANION_DECISION;
    const customOption = { id: 'custom', label: '自定义输入…', custom: true };

    // ① 创作者锁定 / 不可交互 → 拒绝
    if (current?.source === 'creator_lock' || current?.interactable === false) {
      return {
        decision: D.DECLINE,
        reason: 'creator_lock_or_uninteractable',
        response: `${npcName}婉拒了同行的邀请（${current?.dialogueContext || '此刻不便'}）。`,
        options: [
          { id: 'ack', label: '好，那改天再说' },
          customOption
        ],
        scheduleSource: current?.source || 'default'
      };
    }

    // ② 下一辰日程另有去向 → 反问（弹出对话框显示"反问" + 玩家可自定义输入回应）
    // ★★TD-20260915-MOVEMENT-UI §六-N3 后端修正（雷 2026-09-15 定音 A · 逐字）：
    //   「NPC 下一辰去向 == 玩家当前位置时，**不触发反问**。」
    //   语义：**她本就要来此处，不算冲突** ⇒ 落到 ③情分 / ④同意（favor 达标即 `agree`）。
    //   缘起（P3 反核命题 B/C）：真库日程 12/12 辰都有 location ⇒ 任何 ≠ NPC 下一辰去向的目的地
    //   一律先反问，而反问的 redirect 目的常**恰好 = 玩家当前场景** ⇒ routes/movement `POST /invite` 的「目的地与当前位置相同」400 闸（原 :87）⇒
    //   「反问→改道→原地」闭环，同行不可达（P1）。
    //   ★只加**一个合取项**（`next.sceneId !== playerSceneId`）——规则② 整体语义不变：
    //     下一辰去向是"别处"（≠ 目的地且 ≠ 玩家当前位置）时**照旧反问**。
    if (next?.sceneId && destination && next.sceneId !== destination && next.sceneId !== playerSceneId) {
      const nextName = await SceneNameResolver.resolve(gameId, next.sceneId);
      return {
        decision: D.COUNTER,
        reason: 'schedule_conflict',
        response: `${npcName}看了看天色：「我原打算去${nextName}……你这是要去别处？要不改天再同行？」`,
        options: [
          { id: 'accept_counter', label: `那我先陪你去${nextName}`, redirectSceneId: next.sceneId },
          { id: 'decline', label: '那改天吧' },
          customOption
        ],
        scheduleSource: next.source || 'schedule'
      };
    }

    // ③ 关系动态层：情分不足 → 拒绝
    // ★★FAVORCLEAN F-1（2026-12-14）· **死档 · 勿激活**（只明标、不删；下列分支逐字保留）：
    //   · 引入：2026-09-15 `5eac93c9`（同行判定 P2 —— 把 `favor < MIN_FAVOR_FOR_COMPANION` 接在此格上）。
    //   · 死因：`favor` 格自 2026-06-22 `0b2cae18` 起就恒 undefined（当时 `buildPlayerContext` 读 `state.favor`，
    //     而容器实名 `favorability`）；2026-09-21 去数值化甲案 `47246d05` 摘掉数值通道 ⇒ 今日
    //     `buildPlayerContext` 只摊平 `relationshipFlags`（`scheduleService.js`）⇒ `playerContext?.favor` 恒 undefined
    //     ⇒ 本档**永不命中**（生产日志 `favor_below_threshold` = 0 条）。
    //   · 为何不删：留作"她为何从不拒绝"的现场证据（考古：`docs/运志/INV-20261214-FAVOR-DEADBRANCH_考古.md`）；
    //     老链生产可达档只剩「① 锁/不可交互→拒 · ② 日程冲突→反问 · ④ 默认同意」。
    //   · ★勿激活：不接任何新数值判据；勿把 `relationshipFlags` 的开放词表当数值通道（例如塞名为 `favor` 的键）。
    //   · 防复发：`typeof favor === 'number'` 真命中才打 `死档-命中` 探针（F-4①，不阻断判定）；
    //     锚 `tests/favor-deadbranch-cleanup.test.js` FC-1/FC-2。
    const favor = playerContext?.favor;
    if (typeof favor === 'number') {
      // ★F-4① 死档命中探针：只在 `favor` 真为 number 时打（生产恒 undefined ⇒ 0 行）；
      //   非 number（undefined/字符串/对象）⇒ 不打。打点不阻断，判定仍走下面原分支。
      try {
        require('../utils/probeLogger').probe('死档-命中',
          `档=${String(saveId || '').slice(-8)} 角色=${characterId || '-'}`
          + ` 档位=③favor<${this.MIN_FAVOR_FOR_COMPANION} 值=${favor}`);
      } catch (_) { /* 埋点静默 */ }
    }
    if (typeof favor === 'number' && favor < this.MIN_FAVOR_FOR_COMPANION) {
      return {
        decision: D.DECLINE,
        reason: 'favor_below_threshold',
        response: `${npcName}笑了笑，没有应声——你们的情分，似乎还没到同路而行的地步。`,
        options: [
          { id: 'ack', label: '好吧' },
          customOption
        ],
        scheduleSource: current?.source || 'relationship'
      };
    }

    // ④ 默认同意
    const destName = await SceneNameResolver.resolve(gameId, destination);
    return {
      decision: D.AGREE,
      reason: 'accepted',
      response: `${npcName}点头应允：「好，那便一同去${destName}。」${customText ? `（你方才说：${String(customText).substring(0, 40)}）` : ''}`,
      options: [
        { id: 'setout', label: '这就出发' },
        customOption
      ],
      scheduleSource: current?.source || 'base'
    };
  }

  // ═══════════════════════════════════════════════════════════
  // S1+S3 · 同行移动辰珠（息间余气传递律展开）
  // ═══════════════════════════════════════════════════════════

  /**
   * 生成玩家侧同行移动辰珠（beadType='movement' · participants=[玩家,NPC] · segments[] 多息展开）
   *
   * @param {Function|null} generateFn - 偶数息生成点的 AI 叙事函数
   *                                     `(breathIndex, messages, residualQi) => string|null`；
   *                                     ★`messages` 是 `BreathController.buildSegmentMessages()` 的
   *                                     `{system,user}`（也兼容旧形态的纯字符串）；
   *                                     ★返回 null/空串/抛错 ⇒ **本息回落模板**（不丢息）；
   *                                     缺省（null）⇒ 直接走模板兜底（不调 AI·与改前逐字相同）
   * @param {Object|null}   narrativeContext - 提示词上下文快照（`movementNarrative.buildSceneContext()` 产物）；
   *                                     只进 prompt、不落库（本令只做"血肉"，不动象态/载体）
   * @param {Object|null}   securityContext - 安检上下文（本命五行/大势天象/共振珠）；缺省自动收集
   * @param {Number|null}   interruptedAtBreath - S4 截断：玩家在第 N 息后中途退出
   * @param {String|null}   prevBeadId - S4 续写：旧珠 entryId（闭而未断的前因）
   * @param {Array}         extraParticipants - 追加同行者（多人同行；息数由 BreathController 随复杂度动态扩展）
   * @returns {Promise<Object>} 写入后的移动辰珠（含附着的 metadata）
   */
  static async createCompanionMovement({
    gameId,
    saveId,
    playerId,
    characterId,
    fromScene,
    toScene,
    gameTime,
    generateFn = null,
    narrativeContext = null,
    securityContext = null,
    interruptedAtBreath = null,
    prevBeadId = null,
    extraParticipants = [],
    clientRequestId = null,
    // ★★P2-B.1（P3 偏差 3）：封珠触发由**调用方**传（不再恒 `invite`）——
    //   `/invite` = `invite`；`/respond` = `respond_follow`；探测/回执可用 grep 分开统计。
    trigger = 'invite',
    // ★P2-C（行3/Y-16）：出发锚（单读口取一次后下传；无 ⇒ 不写 metadata.departureAnchor）
    departureAnchor = null
  }) {
    if (!gameId || !saveId || !fromScene || !toScene) {
      throw new Error('[PlayerMovementBeadService.createCompanionMovement] 缺少必要参数');
    }

    // ══════════════════════════════════════════════════════════════════
    // ★★TD-20260916-MOVEMENT-TRUST S1 · 请求级幂等（U-7）
    //
    // 病：本函数"收到就造"⇒ 连点/网络重试/双标签会造**多颗同行珠 + 多次位置写入**。
    // 修：照**对话珠既有先例**（models/dialogue `dialogueSchema.index`（原 :57）`{saveId, clientMessageId}` unique+sparse）
    //     做 `{saveId, clientRequestId}` sparse unique —— **不另造机制**（判例㉑）。
    // 三层防线：
    //   ① 这里（廉价早退）：命中既有珠 ⇒ **直接返回**，不跑息循环/不调 AI/不落库；
    //   ② `MovementBeadEngine.recordMovement` 把 key 随珠落库 ⇒ DB 唯一索引兜**并发**；
    //   ③ 撞索引（E11000）⇒ 取回既有珠返回（**不抛**，也不落 #5b 凝缩存证珠）。
    // 缺 `clientRequestId`（旧形态）⇒ 整段跳过，**行为不变**（向后兼容）。
    // ══════════════════════════════════════════════════════════════════
    if (clientRequestId) {
      const existing = await ChronicleV2.findOne({ saveId, clientRequestId }).lean();
      if (existing) {
        try {
          const { probe } = require('../utils/probeLogger');
          probe('playermove-idempotent', `幂等命中=${existing.entryId} 档=${String(saveId).slice(-8)} req=${clientRequestId}`);
        } catch (_) { /* 埋点静默 */ }
        Logger.info(`[PlayerMovementBeadService] 幂等命中（早退）：entryId=${existing.entryId} req=${clientRequestId}`);
        // ★★P2-B.1（P3 偏差 2/3）：命中既有珠时分两种：
        //   · 未封（首请求在"落库 → 封珠"之间异常）⇒ **补封**（seal 全 find→update，幂等）；
        //   · 已封（封珠完成但派生珠可能缺失）⇒ **自愈派生**（`ensureJourneyDerived`，幂等）。
        //   ★幂等命中语义不变：已完整 ⇒ 原样早退（不产生任何副作用、不重复 sync-fail）。
        const isClosed = !!(existing.metadata && existing.metadata.movementPhase === this.MOVEMENT_BEAD_PHASE.CLOSED);
        if (!isClosed) {
          try {
            const seal = await this._sealMovementBead({
              updated: existing, trigger, positionTrigger: trigger,
              submittedInput: null, inputUsedNow: true, gameTime, playerId
            });
            return {
              ...existing,
              movementPhase: this.MOVEMENT_BEAD_PHASE.CLOSED,
              canEnd: false,
              arrived: true,
              idempotentHit: true,
              trigger,
              pendingUtterance: !!(seal && seal.pendingUtterance),
              arrival: seal ? seal.arrival : null,
              sharedBeadId: seal ? seal.sharedBeadId : null,
              characterBeadIds: seal ? seal.characterBeadIds.slice() : []
            };
          } catch (sealErr) {
            Logger.warn('[PlayerMovementBeadService] 幂等命中补封失败（珠子仍在·不阻断重试）:', sealErr.message);
          }
        } else {
          try {
            const healed = await this.ensureJourneyDerived(existing, { gameTime });
            if (healed && healed.healed) {
              return {
                ...existing,
                idempotentHit: true,
                trigger,
                healedJourneyDerived: true,
                sharedBeadId: healed.sharedBeadId || null,
                characterBeadIds: Array.isArray(healed.characterBeadIds) ? healed.characterBeadIds.slice() : []
              };
            }
          } catch (healErr) {
            Logger.warn('[PlayerMovementBeadService] 幂等命中自愈派生失败（不阻断重试）:', healErr.message);
          }
        }
        return { ...existing, idempotentHit: true };
      }
    }

    const entities = [{ id: playerId }, { id: characterId }, ...extraParticipants]
      .filter(e => e && e.id)
      .map(e => ({ id: e.id }));

    // ══════════════════════════════════════════════════════════════════
    // ★★TD-20261018-MOVESTATE P1-a · 象态判定（判据唯一：`MovementBeadEngine.deriveMovementState`）
    //
    // 依据 `元册 21 §2.1`：出发卦 == 抵达卦 ⇒ 凝缩态；否则 ⇒ 流动态。
    // 为什么在**这里**判、而不是在 `recordMovement` 里判：判定的结果决定**建不建珠**，
    // 必须在落库动作之前拿到；且引擎在事务内被调用，重复查场景表会拉长持锁（见 `recordMovement` 注释）。
    // ★缺卦边界：`deriveMovementState` 缺卦时返回 `flow`（保守）⇒ 本函数**照常建珠**，不会因此崩。
    // ══════════════════════════════════════════════════════════════════
    const movementState = await MovementBeadEngine.deriveMovementState({ fromScene, toScene, gameId });

    // ══════════════════════════════════════════════════════════════════
    // ★★TD-20261018-MOVESTATE P1-b · 凝缩态：**不建 movement 珠**（`元册 21:135`）
    //
    // 改法（`元册 21:136`）：过渡文本**追加到上一颗场景珠的 flesh 末尾**（一行附言）
    //   + 在那颗珠上落 `movementMeta{isCondensed:true, startScene, endScene}`。
    // 为什么不再往下走：凝缩态「不承载叙事 / 不查历史共振帧 / 不进行爻位变动检测」
    //   （`元册 21:130-132`）⇒ 息循环、安检、AI 生成（`generateFn`）都必须**不跑**，
    //   否则等于为一段"一笔淡墨"付一颗完整辰珠的成本，还会悄悄造出本该不存在的数据。
    // ★宿主珠找不到时 `appendCondensedMoveToSceneBead` 返回 appended:false（不兜底建珠）——
    //   见该方法头注释：宁可这一段在辰级不可见，也不许违背「凝缩态不建珠」。
    // ══════════════════════════════════════════════════════════════════
    if (movementState.state === 'condensed') {
      const appended = await MovementBeadEngine.appendCondensedMoveToSceneBead({
        gameId,
        saveId,
        fromScene,
        toScene,
        ownerType: 'player',
        ownerId: playerId,
        // ★TD-20261019-MOVESTATE P2：二级回退的**游戏时窗基准**（宿主必须落在最近 12 辰内）。
        //   本函数已有 `gameTime`（路由从 `save.data.worldState.gameTime` 传来）⇒ 原样下传，
        //   引擎不自己反查存档（否则是第二份时刻口径·影子权威）。
        //   缺省 null ⇒ 引擎按"窗不可判"处理（二级不命中），不退回无窗旧行为——见引擎方法头。
        gameTime,
        // ★#2：凝缩态不建珠 ⇒ 顶层唯一索引无从生效，幂等只能由**宿主珠的 metadata 标记**承担
        //   （见 appendCondensedMoveToSceneBead 方法头）；这里把请求键原样传下去。
        clientRequestId,
        // ★INV-6/T3 来路：玩家自己走这一程的来路 = **请求键**（`player_request`）；
        //   无请求键（旧调用方）⇒ 显式 `unknown`，不静默不写。
        originType: clientRequestId ? 'player_request' : 'unknown',
        originId: clientRequestId ? String(clientRequestId) : null,
        // ★C2-2/Y-C3：本程参与者随 trail 落账（entities 已含玩家+同行者；additive，不改旧字段）
        participants: entities.map(e => e.id)
        // ★不传 `appendToBeadId`：`prevBeadId`（闭而未断的前因）是**移动珠**，不是场景珠，
        //   往它身上追加附言会把两段位移揉进同一颗珠。这里走引擎的"出发场景最近一颗非移动珠"回查。
      });

      try {
        const { probe } = require('../utils/probeLogger');
        probe('playermove-condensed', `凝缩不建珠 路线=${fromScene}→${toScene} 卦=${movementState.toHexagram} 宿主=${appended.beadEntryId || '-'} 落=${appended.appended} 幂等=${!!appended.deduped} 档=${String(saveId || '').slice(-8)}`);
      } catch (_) { /* 埋点静默 */ }

      // ══════════════════════════════════════════════════════════════════════
      // ★★P3-B.1（P3 反核发现·回归修复）：凝缩态**不建珠也不封珠**（走不到 seal），
      //   而 P2-B.1 偏差 6 已删路由层两处 `PositionAuthority.updatePositions` ⇒
      //   若不在此补一次，同卦位移（`元册 21` 凝缩态，HEAD `f8039869` 时由路由写）会
      //   **不再把玩家/同行者迁到目的地**（P3 真库探针：condensed=true 而
      //   `updatePositions` 0 次、玩家仍在 `fromScene`）。
      //   ★仍走唯一权威 `_migratePositionOnArrival`（一次写「玩家+主同行者」，
      //     `forceNpc:true` = 一次生成通道无 `/open` 立随行闸，与路由改前同语义）；
      //   ★`appended.deduped`（同 key 重投）⇒ 首次已迁过，不再写（既有幂等语义）。
      //   ★凝缩态没有移动珠 ⇒ `entryId=null`（探针 `珠=-`），不影响其它锚。
      // ══════════════════════════════════════════════════════════════════════
      if (!appended.deduped) {
        try {
          await this._migratePositionOnArrival({
            saveId,
            entryId: null,
            endScene: toScene,
            trigger: trigger || 'invite',
            gameTime,
            characterIds: characterId ? [characterId] : [],
            forceNpc: true
          });
        } catch (_) { /* `_migratePositionOnArrival` 自承诺永不抛；此处只纵深防御 */ }
      }

      // 回包形状与"建了珠"的那条路**同形**（前端/路由不需要二选一）：
      //   entryId=null 明示"本次没有新珠"；condensed=true 让调用方可辨象态；
      //   movementMeta 给出这一段位移的实读数（1 息）与宿主位置。
      return {
        entryId: null,
        condensed: true,
        appendedTo: appended.beadEntryId || null,
        appended: !!appended.appended,
        // ★#2：同 key 重投 ⇒ 让服务的既有幂等语义（`idempotentHit`）在凝缩态也成立，
        //   路由据此把 `deduped` 置 true ⇒ **不再重复迁位置/封对话珠**（首次请求已做过）。
        idempotentHit: !!appended.deduped,
        transitionText: appended.transitionText,
        movementMeta: {
          isCondensed: true,
          startScene: fromScene,
          endScene: toScene,
          breathCount: 1,
          participants: entities.map(e => e.id)
        }
      };
    }

    // 息数计算：BreathController 为唯一权威（与 MovementBeadEngine.buildMovementMeta 同口径，九息封顶在基座）
    // ★SM-8（TD-20261116-SM8·调用点预解析注入）：跨区域判据喂 parentRef（治错位档前缀假话）
    const [fromParent, toParent] = await Promise.all([
      SceneTopologyService.getParentRefOf(gameId, fromScene),
      SceneTopologyService.getParentRefOf(gameId, toScene)
    ]);
    const complexityBonus = BreathController.calculateComplexity({ entities, fromScene, toScene, gameId, fromParent, toParent });
    const breathCalc = BreathController.calculateDynamicBreath({ baseBreaths: 3, yaoTriggerCount: 0, complexityBonus });
    const maxBreaths = breathCalc.maxBreaths;

    // 安检上下文（本命五行/大势天象/共振珠）——缺省自动收集，缺数据不硬判（判例㉖）
    const pathHexagramData = await SceneTopologyService.getPathHexagram(fromScene, toScene, gameId);
    const pathHexagram = pathHexagramData.combinedHexagram
      || pathHexagramData.sequence?.[0]?.hexagram?.name
      || '';
    const securityCtx = securityContext
      || await this.gatherSecurityContext({ gameId, saveId, characterId, pathHexagram, gameTime });

    // 息循环：息间余气传递律（奇数息安检 / 偶数息生成）
    const { segments, securityLog, residualQi, isIncomplete } = await this._expandBreaths({
      maxBreaths,
      fromScene,
      toScene,
      pathHexagram,
      gameId,
      generateFn,
      // ★TD-20261019-MOVEFLOW-NARRATIVE P2：上下文快照透传（只进 prompt·不落库）
      narrativeContext,
      // ★同行实体：偶数息 prompt 的 `[同行]` 段从这里取**姓名**（entities 形参原本"收而不用"，
      //   本批补实现；无 name 的实体不发 id 充名——拼音/id 永不进 prompt）
      entities,
      securityCtx,
      interruptedAtBreath
    });

    // 落库：复用 MovementBeadEngine（内含 #5b 补偿降级写，失败自动落凝缩存证珠）
    const bead = await MovementBeadEngine.recordMovement({
      fromScene,
      toScene,
      entities,
      gameId,
      saveId,
      gameTime,
      playerId,
      segments,
      // ★P1-a 收敛：原先恒 `false`（硬编码 ⇒ 象态永远不是凝缩）。
      //   现在按**象态判定**取值。注意：走到这里的一定是 flow（condensed 已在上方分叉返回），
      //   所以此处的 `=== 'condensed'` 恒为 false —— 但它是"由判据算出来的 false"，
      //   而不是"写死的 false"：将来若有人把分支挪走/去掉，这里仍是真值来源，不会撒谎。
      isCondensed: movementState.state === 'condensed',
      movementState,
      ownerType: 'player',
      ownerId: playerId,
      clientRequestId
    });

    // ★S1 并发幂等命中（引擎层撞唯一索引后取回既有珠）：
    //   该珠已带自己落库时的 metadata ⇒ **不得**用本次（未走完的）securityLog 覆盖它，
    //   也**不得**再 `update`（那会把既有珠改写成本次会话的读数）。直接原样返回。
    if (bead?.idempotentHit) {
      Logger.info(`[PlayerMovementBeadService] 幂等命中（并发索引）：entryId=${bead.entryId} req=${clientRequestId}`);
      return bead;
    }

    // 元数据附着：纳象安检结果 + 余气 + 截断标记 + 续写前因
    const metadata = {
      companionMovement: true,
      initialHexagram: securityLog[0]?.initialHexagram || '',
      resonance: securityLog[0]?.resonance || [],
      breathSecurity: securityLog,
      finalResidualQi: residualQi
    };
    if (prevBeadId) {
      // S4 闭而未断：新珠引用旧珠作为前因
      metadata.prevBeadId = prevBeadId;
      metadata.resumeNote = '闭而未断·续写前缘';
    }
    // ★P2-C（行3/Y-16）：出发锚落 `metadata.departureAnchor`（Mixed）；无锚 ⇒ 不写该键（不编）。
    const anchor = this._composeDepartureAnchor({ departureAnchor, toScene, gameTime });
    if (anchor) metadata.departureAnchor = anchor;
    const updatePayload = { metadata };
    if (isIncomplete) {
      metadata.interruptReason = 'player_exit';
      updatePayload['movementMeta.isIncomplete'] = true;
      updatePayload['beadManifest.isIncomplete'] = true;
    }
    if (bead?.entryId) {
      await chronicleService.update(bead.entryId, updatePayload);
    }

    // ★★D 批 B-1/B-2 · S-开程（**一次生成通道**）+ 该通道的 beats 由封程批量补 —— ⑤叙事账本
    //   `/invite` `/respond` 不经 `openMovementBead`（R-2 覆盖面缺口）⇒ 落珠成功后、封珠前建程；
    //   `_expandBreaths` 一次跑完 N 息、无逐息出口 ⇒ beats 只能由 `_sealMovementBead` 按 segments[] 补。
    if (bead?.entryId && saveId) {
      try {
        const mm = bead.movementMeta || {};
        await NarrativeLedger.startJourney({
          saveId,
          journey: {
            journeyId: bead.entryId, ownerType: bead.ownerType || 'player', ownerId: bead.ownerId || playerId,
            fromScene, toScene, plannedBreaths: Number(mm.maxBreaths) || maxBreaths,
            pathHexagram: String(mm.pathHexagram || ''),
            startedAtChen: NarrativeLedger.chenOfOrNull(gameTime),
            status: 'open', trigger
          }
        });
        await NarrativeLedger.appendBeats({
          saveId, journeyId: bead.entryId, beats: NarrativeLedger.buildBeats(segments)
        });
      } catch (e) {
        Logger.warn('[PlayerMovementBeadService] S-开程（一次生成通道）账本写入失败（不阻断）:', e.message);
      }
    }

    try {
      const { probe } = require('../utils/probeLogger');
      // ★P2-B.1（偏差 3）：`触发=` 进探针 ⇒ `/invite` 与 `/respond` 的封珠读数可 grep 分开
      //   （`handoff.trigger`/`metadata.sealTrigger` 同源）。
      probe('playermove-bead', `同行珠=${bead?.entryId || '-'} 档=${String(saveId || '').slice(-8)} 路线=${fromScene}→${toScene} 息=${segments.length}/${maxBreaths} 截断=${isIncomplete} 续=${prevBeadId || '-'} 同行=${entities.map(e => e.id).join('+')} 触发=${trigger}`);
    } catch (_) { /* 埋点静默 */ }

    // ══════════════════════════════════════════════════════════════════════════
    // ★★A0（QIXI-B2 · 行1）· `/invite` `/respond` 的"一次生成"= **落库即封**
    //
    // 改前：这条通道的珠只有完整 `movementMeta`，**没有** `movementPhase/arrivalSealed`、
    //   没有共享珠/角色珠、没有 handoff、没有末拍便签 —— 与交互通道是两套"封珠语义"。
    // 现在：落库后立刻调**同一个** `_sealMovementBead`（触发由调用方传：`invite` / `respond_follow`）⇒
    //   三面珠、handoff、迁位全部与 `/advance` `/end` 同一条收口。
    // ★幂等命中分支（`bead.idempotentHit`）在上面已早退 —— 那次请求的语义是"没有产生副作用"，
    //   首次请求已经封过（与既有 `deduped` 分支同口径）。
    // ★失败隔离：`_sealMovementBead` 内部逐段 try/catch，这里再兜一层（派生珠不许夺走主珠）。
    // ══════════════════════════════════════════════════════════════════════════
    let sealResult = null;
    if (bead?.entryId) {
      try {
        sealResult = await this._sealMovementBead({
          updated: { ...bead, metadata: { ...(bead.metadata || {}), ...metadata } },
          trigger,
          // ★迁位探针沿用"一次生成=落珠即抵达"语义（`/invite` `/respond` 都不再单独判抵达）
          positionTrigger: trigger,
          submittedInput: null,
          // 本条通道没有"本拍生成点"概念（整段路已完成）⇒ 不产生 A-10 便签
          inputUsedNow: true,
          gameTime,
          playerId
        });
      } catch (err) {
        Logger.warn('[PlayerMovementBeadService] /invite 封珠收口失败（主珠已落·不回滚）:', err.message);
      }
    }

    return {
      ...bead,
      movementMeta: { ...(bead?.movementMeta || {}), isIncomplete },
      metadata,
      // ★A0：一次生成也是"已封"（形状与交互通道的 closed 珠一致，读侧不必按入口分叉）
      movementPhase: this.MOVEMENT_BEAD_PHASE.CLOSED,
      canEnd: false,
      arrived: true,
      // ★P2-B.1（偏差 3）：触发随回包透出（探针/handoff/metadata.sealTrigger 同源）
      trigger,
      pendingUtterance: !!(sealResult && sealResult.pendingUtterance),
      arrival: sealResult ? sealResult.arrival : null,
      sharedBeadId: sealResult ? sealResult.sharedBeadId : null,
      characterBeadIds: sealResult ? sealResult.characterBeadIds.slice() : []
    };
  }

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-1 · **一息的唯一生产实现**（两条通道共用）
   *
   * 做了什么：给定"第几息、本珠估算几息、上一息留下的余气、前面各息正文"，产出**一段**
   *   segment（并返回这一息闭合后的新余气）。奇数息 = 规则安检（不调大模型）；
   *   偶数息 = 生成点（`generateFn` 产出叙事，失败/缺省 ⇒ 模板兜底）。
   *
   * ★★为什么要把这一段从 `_expandBreaths` 的 `for` 循环里**抽出来**（乙-1 的架构落点）：
   *   施工令 §17.2：「现行 `_expandBreaths` 在**一次请求里 `for` 循环跑完 N 息**
   *   ⇒ 玩家输入根本插不进循环中间 —— 没有"停下来等你说话"的位置。」
   *   ⇒ 抽成"生产**一息**"之后：旧通道的 `_expandBreaths` 是**循环调用它 N 次**，
   *     新通道的 `advanceMovementBead` 是**每次请求调用它 1 次** ——
   *     "一息长什么样"只有一处实现（判例㉑ 单入口），两条通道不会各长一套。
   *     ★P2 补丁（一拳合并）之后：新通道在"本拍起于奇数息"时**调 2 次**（奇数安检 + 下一个
   *     生成点），但**仍然没有循环**——两次调用是写死的两息，不是"跑完 N 息"。
   *     所以"一息长什么样"依旧只有这一处实现，只是同一个拍里连着产两段。
   *   ★被放弃的方案：给 `_expandBreaths` 加一个 `stopAfterBreath` 参数让新通道复用它 ——
   *     那新通道每推进一息都要重跑 1..N 的**安检计算**（或要靠断点续跑），
   *     而"哪一息该跑安检/哪一息该调 AI"会重新被两条路径各自解释一遍。
   *
   * ★★P2 的偶数息三条硬规矩（原 `_expandBreaths` 注释原样搬来，仍是本函数的契约）：
   *   ① `generateFn` 的**结果为空/抛错 ⇒ 本息落回 `getPhaseTemplate`**（不丢息、不崩珠）；
   *      —— 旧实现 `text = await generateFn(...)` 若返回 null，`text` 就真是 `null`
   *      （珠子会凭空少一段正文），这是 P2 必须补的回落。
   *   ② `generateFn` 为 null 时**逐字**走模板分支（一行都不多碰）——
   *      这样"开关关掉 = 生产形态与改前逐字相同"是**结构上**成立，而不是碰巧成立。
   *   ③ 余气第三参给**副本快照**（`{...residualQi}`）：`generateFn` 是外部函数，
   *      万一它就地改了对象，会污染下一息的安检判据（`_runSecurityPoint` 读 tension/五行）。
   *      ★被放弃的方案：传原对象"省一次浅拷贝"——`residualQi` 只有 4 个标量，
   *      拷贝成本可忽略，而"外部函数不得改我的状态"是更值钱的性质。
   *
   * ★乙-2 新增：`history`（前面各息正文）与 `progress`（走到几成）是本息 prompt 的**料**，
   *   与"这一息写什么"一起从这一处进 `BreathController.buildSegmentMessages`（唯一装配点）。
   *   `turn`（第 4 参）是同一份料的**结构化镜像**，专给 AI 层/乙-4 用（见 `movementNarrative`）。
   *
   * ★乙-3 新增：`playerInput` 是**本息要回应的玩家原话**（不是上一息历史）。
   *   · 它进 prompt 的 `[玩家]` 段、进 `turn.playerInput`、也进本息的**余气投影**
   *     （`_passResidualQi`，见那里的注释）——三处消费**同一份**入参，不各自再取一次；
   *   · 空/空白 ⇒ 三处都不出现（"沉默=继续"）；
   *   · 奇数息（安检点）**不调 AI**，所以只把它原样带走（由 `advanceMovementBead`
   *     决定顺延/作废），本函数在奇数息分支里**不看**它。
   *
   * @param {Object} params
   * @param {Number} params.breathIndex - 本息息号（1-based）
   * @param {Number} params.totalBreaths - 本珠估算总息数（`movementMeta.maxBreaths`）
   * @param {Object} params.residualQi - **本息之前**的余气
   * @param {Array}  params.history - **本息之前**的各息 `[{breathIndex, text}]`（不含本息）
   * @param {Object|null} params.progress - `BreathController.computeProgress()` 产物
   * @param {String|null} params.playerInput - ★乙-3 本息要回应的玩家原话（空 ⇒ 沉默）
   * @param {Boolean} params.canEnd - 此刻玩家能否"到此为止"（旧一次性通道 = false）
   * @param {Number|null} [params.phaseCeiling] - ★P2 补丁：本珠**硬顶**（交互通道传 `MAX_BREATHS`）。
   *   只影响相位判据（`determinePhase` 的第 4 参）——越过预估后不再一路写 `arrival`。
   *   缺省 ⇒ 相位判据与改前**逐字相同**（旧通道/旧锚零改动）。
   * @returns {Promise<{segment:Object, residualQi:Object, securityEntry:Object|null}>}
   */
  static async _buildBreath({
    breathIndex, totalBreaths, fromScene, toScene, pathHexagram, gameId,
    generateFn = null, narrativeContext = null, entities = [], securityCtx = {},
    residualQi, history = [], progress = null, playerInput = null, canEnd = false,
    phaseCeiling = null
  }) {
    const p = progress || BreathController.computeProgress({ breathIndex, totalBreaths });

    if (breathIndex % 2 === 1) {
      // ── 奇数息 = 安检点（后端规则引擎，不调大模型）──
      const check = this._runSecurityPoint(breathIndex, { securityCtx, residualQi, pathHexagram });
      // ★爻变一旦触发就"粘住"（后续每息都算"已见爻变"）——这是 `元册 27` 的既有语义，
      //   本批只把它从"就地改写入参"改成"返回新值"（`_expandBreaths` 里的变量照旧被赋值）。
      //   ★被放弃的方案：继续就地 `residualQi.mutationTriggered = true` ——
      //   抽出单息函数后，就地改写会让调用方（advance 从库里读到的 `finalResidualQi`）
      //   产生"读出来的对象被偷偷改过"的错觉；返回新值更干净，且行为完全等价。
      const nextResidualQi = check.mutationTriggered
        ? { ...residualQi, mutationTriggered: true }
        : residualQi;
      return {
        securityEntry: check,
        residualQi: nextResidualQi,
        segment: {
          phase: BreathController.determinePhase(breathIndex, totalBreaths, !!check.mutationTriggered, { ceiling: phaseCeiling }),
          text: check.text,
          breathIndex,
          semanticTag: check.mutationTriggered ? 'tension' : 'move',
          yaoTrigger: check.yaoTrigger || { triggered: false, yaoPosition: '', preState: '', postState: '' },
          tagConfidence: 1.0,
          // ★C1：规则安检文案是**规则写的旁白**（不是任何一个角色说的）——
          //   显式落 `旁白`，前端配音才不会把它当同行者的台词念（`isNarration` 由它判）。
          // ★INV-3/T1b：旁白 speakerId = **null**（禁止空串冒充）。
          speakerId: null,
          speakerName: '旁白',
          emotion: '',
          parts: [{ speakerId: null, speakerName: '旁白', emotion: '', text: check.text }]
        }
      };
    }

    // ── 偶数息 = 生成点（AI 产出叙事）──
    const phase = BreathController.determinePhase(breathIndex, totalBreaths, residualQi.mutationTriggered, { ceiling: phaseCeiling });
    // ★system/user 分层（P1 普查 C 表缺口①）：生产活路走 buildSegmentMessages；
    //   `gameId` 本批补传（原调用**没传** ⇒ 展示名只能走 `_any` 命名空间 ⇒ 常态「某处」）；
    //   `sceneCtx/residualQi` 进 prompt 的**唯一钩子** = buildSegmentPromptContext（纪律 5）。
    //   ★乙-2：`history`/`progress`/`breathIndex/totalBreaths/phase` 也从这**同一处**递进去。
    //   ★乙-3：`playerInput` 也走这**同一处** ⇒ `[玩家]` 段由 `buildSegmentPromptContext`
    //     渲染（本服务不拼 prompt 文本；那是呈现层的事）。
    const messages = BreathController.buildSegmentMessages({
      breathIndex,
      totalBreaths,
      fromScene,
      toScene,
      pathHexagram,
      entities,
      phase,
      gameId,
      sceneCtx: narrativeContext,
      residualQi,
      history,
      progress: p,
      playerInput
    });
    let text = null;
    let aiUsed = false;
    /** ★C1：本息的可归属多段（AI 成功时来自 generateFn.segments；其余分支补一段旁白） */
    let parts = null;
    if (generateFn) {
      // ★AI 分支：任何失败只值"这一息平淡"，不值"这颗珠白走"（施工令 §四-2 / §六-3）
      try {
        // ★第 4 参 `turn`（乙-1）：`turn.history` 也给**副本**（同第 3 参的道理：
        //   外部函数不得改我们的 segments 数组；且 `turn` 里的元素也可能被就地改字段）。
        const turn = {
          playerInput: playerInput == null ? null : String(playerInput),
          // ★C2（2026-10-20）：本息相位也下传——导演 prompt 要写"途中/抵达/启程"，
          //   而 `determinePhase` 的判据只在**这一处**（含 `phaseCeiling` 的越界语义）；
          //   导演层不再自己算一遍（同一决定两处判据 = 判例㉑）。
          phase,
          history: (Array.isArray(history) ? history : []).map(h => ({
            breathIndex: h.breathIndex, text: h.text
          })),
          progress: {
            index: p.index,
            total: p.total,
            remaining: p.remaining,
            ratio: p.ratio,
            totalTimeCost: p.totalTimeCost
          },
          // ★★P2-C（CQ-04 假绿根治）：本息收束指令（唯一算法 = `BreathController.getContractionPrompt`）。
          //   ★为什么放进 `turn` 而不是让导演层再算一次：判据（`breathIndex/totalBreaths`）只在本层有；
          //     导演层重算就是第二份判据（判例㉑）。`buildMovementScript` 把它当**最后一块**追加进
          //     `directorPrompt` —— 导演链真实 prompt 是 `directorPrompt`（`messages` 已被绕过），
          //     `[收束指令]` 只有走这条路才真的送达（P1 §2.1 的假绿正是"只断言被丢弃的 messages"）。
          contraction: BreathController.getContractionPrompt(breathIndex, totalBreaths),
          canEnd: !!canEnd
        };
        const out = await generateFn(breathIndex, messages, { ...residualQi }, turn);
        // ★★C1 契约（唯一一处）：`{text, segments}`。
        //   ★**字符串仍收** —— 向后兼容三条真实存在的老调用方：
        //     ① 施工令要求"旧 3 参 generateFn 照旧可用"（`movement-advance-breath.test.js:719`）；
        //     ② 生产里两条通道之外的测试/脚本直接注入 `async () => '…'`（本仓多套）；
        //     ③ 万一 AI 层回退到旧实现，业务层不该跟着炸（失败面最小）。
        //   ⇒ 对象取 `text/segments`；字符串按"单段旁白"补形状（不猜说话人）。
        //   ★为什么在**服务层**收口而不是让每个调用方自己判：`_buildBreath` 是两条通道
        //     唯一共用的"一息长什么样"（判例㉑），契约解释必须只有这一处。
        const outText = typeof out === 'string'
          ? String(out).trim()
          : (out && typeof out === 'object' && out.text != null ? String(out.text).trim() : '');
        if (outText) {
          text = outText;
          aiUsed = true;
          parts = this._normalizeSegmentParts(
            (out && typeof out === 'object' && Array.isArray(out.segments)) ? out.segments : null,
            outText
          );
        }
      } catch (e) {
        // ★不外抛：异常由这里吞掉并留痕；`text` 保持 null ⇒ 下面落回模板
        Logger.warn(`[PlayerMovementBeadService] 第 ${breathIndex} 息生成失败，回落模板: ${e.message}`);
      }
    }
    if (!aiUsed) {
      // ★`generateFn=null` 时**只走这一行**（与改前逐字相同：同参数、同一次调用）
      //   `generateFn` 有值但失败时也走这里 ⇒ 一条"回落"路径，不是两条。
      text = BreathController.getPhaseTemplate(phase, { breathIndex, totalBreaths, fromScene, toScene, gameId });
    }
    if (!Array.isArray(parts) || !parts.length) {
      // 模板兜底 / 空 / 旧字符串契约 ⇒ **一段旁白**（模板写的是第二人称写景，不是角色台词）
      // ★INV-3/T1b：旁白 speakerId = null。
      parts = [{ speakerId: null, speakerName: '旁白', emotion: '', text }];
    }
    const semanticTag = MovementBeadEngine._detectSemanticTag(text);
    const primary = this._primarySpeaker(parts);
    const segment = {
      phase,
      text,
      breathIndex,
      semanticTag,
      yaoTrigger: { triggered: false, yaoPosition: '', preState: '', postState: '' },
      // ★置信度按**实际来源**记：真 AI 写的 0.8；模板兜底（无论有没有 generateFn）1.0。
      //   旧实现按"有没有传 generateFn"记 ⇒ 传了但失败了也标 0.8，是**谎报来源**。
      tagConfidence: aiUsed ? 0.8 : 1.0,
      // ★C1：段级 speaker（既有消费方读这三格：回包 `segment`、前端配音/聚焦）
      speakerId: primary.speakerId,
      speakerName: primary.speakerName,
      emotion: primary.emotion,
      // ★C1：本息的**全部**可归属段（台词 + 旁白，按模型输出顺序）。
      //   ★为什么段级还要 `parts`：一息里可能既有旁白又有一句台词，段级单值装不下；
      //     而 `movementMeta.segments[]` 是"一息一格"的既有语义（息序/breathCount 都锚在它上面），
      //     不能把一句台词拆成独立的息（那会改息律）。⇒ 新开一格装"息内的段"。
      parts
    };
    // 余气传递：每息闭合时，留余气（★乙-2 起：**同时**回传原文给下一息，见 `_buildBreath` 上方
    //   的"必改注释"与 `buildSegmentPromptContext` 的 `[前文]` 段——原文与余气**都要**，
    //   不是二选一）。
    // ★乙-3：玩家这一息的原话**也**进余气投影（`RESIDUAL_QI_POLICY.INCLUDE_PLAYER_INPUT`）——
    //   "他说的话改变气氛"是雷 §14.4 的定音，不是本服务自行发挥。
    const nextResidualQi = this._passResidualQi(residualQi, { text, semanticTag, playerInput });
    return { securityEntry: null, residualQi: nextResidualQi, segment };
  }

  /**
   * ★C1 · 把 `generateFn` 给的 `segments` 收成本服务的**唯一形状**。
   *
   * 做了什么：只留 `{speakerId, speakerName, emotion, text}` 四格；空文本段丢弃；
   *   `speakerName` 缺省 ⇒ `旁白`（**不猜说话人**）；`speakerId` 缺省/空串/空白 ⇒ **null**
   *   （★INV-3/T1b：旁白 = null，禁止空串冒充；此处是"外部输入 → 可信形状"的**唯一归一点**）。
   * 为什么还要在这里再收一遍（AI 层已经给过形状）：`generateFn` 是**外部注入缝**
   *   （测试/脚本/将来别的实现都可能注入），业务层不能假定它一定按契约给。
   *   本函数是"不可信输入 → 可信形状"的那道闸（同 `_normalizePrompt` 对 prompt 做的事）。
   * ★被放弃的替代：直接 `parts = out.segments` —— 外部数组里的对象引用会被原样塞进
   *   mongoose 子文档（就地改、带奇怪键），且 `undefined` 文本会让 strict 子档收进空段。
   *
   * @param {Array|null} raw - generateFn 的 `segments`
   * @param {String} fallbackText - 没有可用段时用的整息正文（= `text`）
   * @returns {Array<{speakerId:String, speakerName:String, emotion:String, text:String}>}
   */
  static _normalizeSegmentParts(raw, fallbackText) {
    const out = [];
    const maxParts = this.SEGMENT_POLICY.MAX_PARTS;
    if (Array.isArray(raw)) {
      for (const p of raw.slice(0, maxParts)) {
        if (!p || typeof p !== 'object') continue;
        const t = String(p.text == null ? '' : p.text).trim();
        if (!t) continue;
        const name = String(p.speakerName == null ? '' : p.speakerName).trim() || '旁白';
        out.push({
          // ★INV-3/T1b：`null`/`undefined`/`''`/纯空白 **一律归一成 null**（旁白），只保留真 id。
          //   ★这一格是"空串冒充"的最后一道归一点：不改它，上游改 null 会被吞回 `''`（T1b R3）。
          speakerId: (p.speakerId == null ? null : (String(p.speakerId).trim() || null)),
          speakerName: name,
          emotion: String(p.emotion == null ? '' : p.emotion).trim(),
          text: t
        });
      }
    }
    if (!out.length) {
      out.push({ speakerId: null, speakerName: '旁白', emotion: '', text: String(fallbackText || '') });
    }
    return out;
  }

  /**
   * ★C1 · 本息的"代表发言人"（段级 speaker 三格）。
   *
   * 取**最后一个非旁白段**：一息通常以"她回应你"收束 ⇒ 配音/聚焦跟着收束那一句，
   * 比跟着开场旁白更像"对话珠的一轮"（同 `movementNarrative._primaryPart` 的口径；
   * 两处都存在是因为层不同、都不能依赖对方模块的内部件，**口径必须一致**——
   * 这里不 require 那个文件：业务层不该为三个字反向依赖 AI 层）。
   * 全是旁白 ⇒ 旁白（`speakerId` = **null**·INV-3/T1b）。
   */
  static _primarySpeaker(parts) {
    const list = Array.isArray(parts) ? parts : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i];
      if (p && p.speakerName && p.speakerName !== '旁白') return p;
    }
    return list[0] || { speakerId: null, speakerName: '旁白', emotion: '', text: '' };
  }

  /**
   * 息循环（息间余气传递律·元册 27）—— ★**旧的一次性通道**，本批只把它改成"循环调用 `_buildBreath`"
   *
   * ★奇数息（1/3/5/7/9）= 安检点：校验象的当位（本命五行/大势天象/爻变检测），不调大模型
   * ★偶数息（2/4/6/8）= 生成点：AI 产出叙事（generateFn），缺省模板兜底
   * ★九息封顶：上限引用基座 MAX_BREATHS
   *
   * ★为什么保留它（乙-1 之后它仍是 `/invite` `/respond` 的生产路径）：
   *   施工令 §十八的边界是"**新增**通道，不替换既有 `/invite` 的一次生成路径"——
   *   一次生成对"点了就走、不想边走边聊"的玩家仍是正确形态（且成本只有 N 息一轮）。
   *   ⇒ 两条通道并存，**共享** `_buildBreath`；是否让 `/invite` 也改走交互通道
   *   （即"点出发 ⇒ 立刻返回第 1 息 + 后面逐息推"）属**乙-3 的界面决策**，本批不动。
   *
   * ★回归底线（B7）：`generateFn=null` ⇒ 本函数的 `segments[].text` 与改前**逐字相同**。
   *   这一点由结构保证：`_buildBreath` 的模板分支与改前**同一行、同参数、同一次调用**，
   *   而 `history/progress` 只影响 prompt（模板分支根本不读 prompt）。
   */
  static async _expandBreaths({ maxBreaths, fromScene, toScene, pathHexagram, gameId, generateFn, narrativeContext = null, entities = [], securityCtx, interruptedAtBreath }) {
    const cap = Math.min(maxBreaths, MAX_BREATHS);
    const limit = Number.isFinite(interruptedAtBreath) ? Math.min(interruptedAtBreath, cap) : cap;
    const segments = [];
    const securityLog = [];
    /** ★乙-2：本通道的"前文"就是**已经跑出来的** segments（顺序即息序） */
    const history = [];
    let residualQi = { tension: 0, elementalTone: '', elementalToneElement: '', mutationTriggered: false };

    for (let breathIndex = 1; breathIndex <= limit; breathIndex++) {
      // ★9 息闸 = **每息判一次**（乙-1 把闸从"循环上界"抬成"每息一道门"）：
      //   旧写法把闸藏在 `limit = min(maxBreaths, MAX_BREATHS)` 里 —— 那是"循环跑不到第 10 次"，
      //   不是"第 10 次会被拒"。新通道（advance）必须能**回答**"这一息让不让推"，
      //   所以同一道闸被抽成 `_breathGate()` 并在这里也走一遍（本通道恒放行，语义不变）。
      const gate = this._breathGate({ breathCount: breathIndex - 1, maxBreaths: cap });
      if (!gate.allowed) break;
      const out = await this._buildBreath({
        breathIndex,
        totalBreaths: cap,
        fromScene,
        toScene,
        pathHexagram,
        gameId,
        generateFn,
        narrativeContext,
        entities,
        securityCtx,
        residualQi,
        // ★给的是**本息之前**的副本（本息自己的正文要等它写完才进前文）
        history: history.slice(),
        // ★本通道没有 `getPath().totalTimeCost`（为省一次查表：一次生成不看"走到几成"，
        //   而 advance 通道在 `openMovementBead` 已把全长记进 metadata）
        progress: null,
        // ★旧通道**没有"停下来结束"的位置** ⇒ `canEnd:false`（诚实：不是"不许玩家结束"，
        //   而是这条通道根本没有交互点）。advance 通道传 true。
        // ★乙-3 同理：旧通道是"一次跑完 N 息"（`/invite`），**没有"停下来说话"的位置**
        //   ⇒ `playerInput` 恒 null。★这不是"乙-3 忘了接"——若这里也收输入，就等于让
        //   `/invite` 的一次生成里插入一句并不存在的"玩家中途发言"，属另一条交互线（不本批）。
        playerInput: null,
        canEnd: false
      });
      if (out.securityEntry) securityLog.push(out.securityEntry);
      segments.push(out.segment);
      history.push({ breathIndex, text: out.segment.text });
      residualQi = out.residualQi;
    }

    return {
      segments,
      securityLog,
      residualQi,
      isIncomplete: Number.isFinite(interruptedAtBreath) && interruptedAtBreath < cap
    };
  }

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-1 · **9 息闸（唯一一处判据）**
   *
   * 做了什么：给定"珠里已有几息、估算总息数"，回答"下一息让不让推"。
   *
   * ★★为什么必须抽成函数（施工令 §17.7「9 息硬顶 = 单源 MAX_BREATHS + **逐息闸**」）：
   *   旧写法只有一道"循环上界"（`min(maxBreaths, MAX_BREATHS)`）——
   *   它回答的是"这一轮最多跑几次"，**回答不了**"玩家第 N 次点继续时该不该拒"。
   *   一息一请求之后，"让不让推"必须在**每一次**请求里被重新回答 ⇒ 判据必须可单点调用。
   *
   * ★两道门（顺序有意义）：
   *   ① **9 息硬顶**（`MAX_BREATHS`·基座单源）——**任何开关都关不掉它**（§14「不能永远交互下去」）；
   *   ② **估算息数**（`maxBreaths`）—— 这是 `calculateDynamicBreath` 的**预估**，
   *      交互里玩家可以聊得比预估久（§14.2-3「具体聊几息可以先交给玩家」）⇒ 默认**放行**。
   *      ★`ADVANCE_POLICY.EXTEND_BEYOND_MAX_BREATHS=false` ⇒ 退回"到预估就封"（保守口径）。
   *      被放弃的方案：把 `maxBreaths` 也当硬顶 —— 那 5 息路线的玩家永远只能聊 5 息，
   *      与"把聊几息交给玩家"直接矛盾；但也不能永远放开 ⇒ 留这个开关给实测裁。
   *
   * @param {Object} params
   * @param {Number} params.breathCount - 珠里**已有**息数（推进后将变 +1）
   * @param {Number} params.maxBreaths - 本珠估算总息数
   * @returns {{allowed:boolean, code:string|null, nextBreathIndex:number, ceiling:number}}
   */
  static _breathGate({ breathCount = 0, maxBreaths = 1 } = {}) {
    const ceiling = MAX_BREATHS;
    const count = Math.max(0, Number(breathCount) || 0);
    const planned = Math.min(Math.max(1, Number(maxBreaths) || 1), ceiling);
    if (count >= ceiling) {
      return { allowed: false, code: 'MOVEMENT_CEILING_REACHED', nextBreathIndex: count + 1, ceiling };
    }
    if (!this.ADVANCE_POLICY.EXTEND_BEYOND_MAX_BREATHS && count >= planned) {
      return { allowed: false, code: 'MOVEMENT_PLANNED_BREATHS_REACHED', nextBreathIndex: count + 1, ceiling };
    }
    return { allowed: true, code: null, nextBreathIndex: count + 1, ceiling };
  }

  /**
   * ★★P2-b（开程即一拍）· **本拍的范围**（合并语义的**唯一实现**）
   *
   * ## 做了什么
   * 给定"本拍从第几息起"，回答"本拍产哪几息"：
   *   · 起于**偶数息**（生成点）⇒ 只产这一息（一拍一回应，不合并）；
   *   · 起于**奇数息**（安检点）且**下一个生成点没越过本珠硬顶** ⇒ 产两息 `[n, n+1]`
   *     （安检 + 下一个生成点，一次带回）。
   * 同时把四件派生读数一并算出：`lastBreathIndex`（本拍末息）、`generationIndex`
   * （本拍里第一个偶数息 = 生成点）、`reachesCeiling`（末息是否到 9 息硬顶）、
   * `phaseCeiling`（相位判据用的硬顶）。
   *
   * ## 为什么必须抽成**一个函数**（判例㉑：同一决定不许两处判据）
   * 本批让 `/open`（开程）也落一拍 ⇒ **开程与推进都要回答**"这一拍是几息"。
   * 若各写一份 `willMerge`，两份判据迟早漂移；而它漂了**不会报错**，只会在真机上表现为
   * "开程少了一息 AI 正文"或"9 息封顶后多出一息"这类**静默**的体验错。
   * ⇒ 判据只此一处：`openMovementBead` 与 `advanceMovementBead` 都调它，
   *   连"一拍最多两息"的结构防御也在这一个函数里（`length > 2` 当场抛错）。
   *
   * ## 两条口径为什么必须一起吃
   * · `BEAT_MERGE_ENABLED=false`（甲形状回退面）⇒ 开程与推进**同时**退回"一次一息"。
   *   这是**一个开关管一件事**：关掉时开程首屏会回到"只有安检"的旧形态
   *   （P2-C 之后 = 首屏空白）—— 那是**回退面**，不是默认面。
   * · `EXTEND_BEYOND_MAX_BREATHS=false`（到预估就封）⇒ 合并**不得**把珠推过预估：
   *   `phaseCeiling = maxBreaths`，于是 `n+1 <= maxBreaths` 才算合并（M4b 锚钉的就是这条）。
   *   ★开程恒从第 1 息起 ⇒ 只要 `maxBreaths >= 2` 就会合并；而交互通道两条入口的
   *   `maxBreaths` 下界是 5（`baseBreaths:3` + 玩家+同行两名实体 = 复杂度 2）⇒ 开程恒 2 息。
   *
   * ## 被放弃的方案
   * · 在 `openMovementBead` 里写一份"开程要不要合"的判据 —— 那就是第二份判据（本函数的理由）。
   * · 让 `openMovementBead` 直接 `for (i = 1; i <= 2; i++)` 写死两息 —— 看起来更短，
   *   但"一拍几息"从此有两个答案（开程写死 2、推进算出来），9 息闸与合并开关只对推进生效。
   *
   * @param {Object} params
   * @param {Number} params.nextBreathIndex - 本拍**起**息号（1-based；开程恒 1）
   * @param {Number} params.maxBreaths - 本珠估算总息数（`movementMeta.maxBreaths`）
   * @returns {{breathIndexes:Number[], merged:boolean, lastBreathIndex:Number,
   *   generationIndex:Number|null, reachesCeiling:boolean, phaseCeiling:Number,
   *   extendBeyondEstimate:boolean}}
   */
  static _resolveBeatRange({ nextBreathIndex = 1, maxBreaths = 1 } = {}) {
    const extendBeyondEstimate = this.ADVANCE_POLICY.EXTEND_BEYOND_MAX_BREATHS;
    const planned = Math.min(Math.max(1, Number(maxBreaths) || 1), MAX_BREATHS);
    // ★硬顶口径与 `advanceMovementBead` 改前逐字一致（合并判据与相位判据吃同一个数）
    const phaseCeiling = extendBeyondEstimate ? MAX_BREATHS : planned;
    const start = Math.max(1, Math.floor(Number(nextBreathIndex) || 1));
    const mergeEnabled = this.ADVANCE_POLICY.BEAT_MERGE_ENABLED;
    // ★★G2 · B（2026-10-20 · ARRIVAL-SEAL 令）：**抵达是硬边界**。
    //   病：起于第 planned 息（奇数·arrival 审计）时，旧合并判据会顺手再推一格到
    //   planned+1（journey）⇒ 珠子明明已写到"抵达"，又被推回"路上"（M-03 回跳）。
    //   落法：**起息相位 = arrival ⇒ 本拍只产这一息**，不合并；封珠由调用方据 `arrivesAtStart`/段相位执行。
    //   ★为什么在**这一处**判：`_resolveBeatRange` 是"一拍几息"的唯一判据（`/open` `/advance` 共用）；
    //     在 `advanceMovementBead` 再写一份"arrival 不合并"= 第二份判据（判例㉑）。
    //   ★为什么用 `determinePhase` 而不是 `start >= planned`：相位判据本身还吃 `phaseCeiling`；
    //     直接比 planned 会在"EXTEND_BEYOND_MAX_BREATHS=false"等回退面上与相位语义分叉。
    const startPhase = BreathController.determinePhase(start, planned, false, { ceiling: phaseCeiling });
    const arrivesAtStart = startPhase === MOVEMENT_PHASE.ARRIVAL;
    const merged = mergeEnabled && start % 2 === 1 && start + 1 <= phaseCeiling && !arrivesAtStart;
    const breathIndexes = merged ? [start, start + 1] : [start];
    if (breathIndexes.length > 2) {
      // ★结构防御（见函数头）—— 若将来有人把合并扩成"连推多息"，这里先炸，
      //   而不是悄悄退回 §17.2 明令否定的"一次跑完 N 息"旧形态。
      throw new Error('[PlayerMovementBeadService] 一拍最多两息（beat merge 结构被越界扩展）');
    }
    const lastBreathIndex = breathIndexes[breathIndexes.length - 1];
    return {
      breathIndexes,
      merged,
      lastBreathIndex,
      // ★"生成点"= 本拍里第一个偶数息。判据与 `_buildBreath` 的 `breathIndex % 2` **同源**
      //   （不另立"哪一息调 AI"的第二份判据）。
      generationIndex: breathIndexes.find(i => i % 2 === 0) || null,
      reachesCeiling: lastBreathIndex >= MAX_BREATHS,
      phaseCeiling,
      extendBeyondEstimate,
      // ★G2 B：本拍起息是否已是"抵达"（调用方可据此直接封珠，不必再看末息）
      arrivesAtStart
    };
  }

  /**
   * ★★P2-b · **一拍的生产**（本拍 1~2 息的**唯一实现**）—— 两条入口共用
   *
   * 做了什么：按 `breathIndexes` 逐息调 `_buildBreath`（"一息长什么样"的唯一实现），
   *   并把余气 / 前文 / 进度按息序往下传；本拍的正文段与安检记录分别攒成数组回给调用方。
   *
   * ## 为什么抽出来
   * 本批之前这段循环只在 `advanceMovementBead` 里。开程也落一拍之后，若照抄一份，
   * 就会出现"余气怎么传 / 前文给不给本息 / 进度分母怎么算"的两份实现 —— 而这三件恰恰是
   * **一拍之内两息之间**的语义（第 2 息要看得见第 1 息的安检正文、要接住第 1 息留下的余气），
   * 两处各写一遍必然漂移。
   *
   * ## 为什么仍然"没有循环跑完 N 息"
   * `breathIndexes` 由 `_resolveBeatRange` 构造，**最多两个元素**（那里有结构防御）。
   * 这里的循环是"把这一拍的两息产出来"，不是"把整条路跑完"（§17.2 明令否定的旧形态）。
   *
   * ## 玩家输入落在哪一息（乙-3）
   * 只有 `generationIndex`（本拍里的偶数息）吃 `playerInput`；奇数安检息**不看**它
   * （安检不调 AI，看了也没有 prompt 可塞）。判据与 `_buildBreath` 的 `breathIndex % 2` 同源。
   *
   * @param {Object} params
   * @param {Number[]} params.breathIndexes - 本拍要产的息号（1 或 2 个，升序）
   * @param {Number|null} params.generationIndex - 本拍里第一个偶数息（没有 ⇒ null）
   * @param {Object} params.residualQi - **本拍之前**的余气
   * @param {Array} params.history - **本拍之前**的各息 `[{breathIndex, text}]`
   * @returns {Promise<{segments:Array, security:Array, progress:Array, residualQi:Object}>}
   *   `residualQi` = 本拍**末息**闭合后的余气；`progress` = 本拍各息的进度（与息序对齐）。
   */
  static async _buildBeat({
    breathIndexes = [], generationIndex = null,
    totalBreaths, phaseCeiling, extendBeyondEstimate = false, totalTimeCost = null,
    fromScene, toScene, pathHexagram, gameId,
    generateFn = null, narrativeContext = null, entities = [], securityCtx = {},
    residualQi, history = [], playerInput = null, canEnd = true
  }) {
    const segments = [];
    const security = [];
    const progress = [];
    let residualCursor = residualQi;
    const historyCursor = Array.isArray(history) ? history.slice() : [];
    for (const breathIndex of breathIndexes) {
      const idxProgress = BreathController.computeProgress({
        breathIndex,
        totalBreaths,
        totalTimeCost,
        extendable: extendBeyondEstimate,
        // ★越过预估后分母跟**本珠硬顶**（9）：`6/9 · 已逾估算 · 尚余 3 息`
        //   —— 不是 `6/5`（自相矛盾）也不是 `6/6`（remaining 恒 0 ⇒ 前端误报"已到尽头"）。
        ceiling: extendBeyondEstimate ? MAX_BREATHS : null
      });
      const out = await this._buildBreath({
        breathIndex,
        totalBreaths,
        fromScene,
        toScene,
        pathHexagram,
        gameId,
        generateFn,
        narrativeContext,
        entities,
        securityCtx,
        residualQi: residualCursor,
        // ★给的是**本息之前**的副本（本息自己的正文要等它写完才进前文）；
        //   合并拍的第二息因此能看见第一息（安检）的正文——`[前文]` 含"三息·验象"。
        history: historyCursor.slice(),
        progress: idxProgress,
        // ★乙-3：只有生成点才吃玩家输入；奇数安检息**不看**它（原样带走，见 `_buildBreath` 注释）。
        playerInput: breathIndex === generationIndex ? playerInput : null,
        canEnd,
        phaseCeiling
      });
      if (out.securityEntry) security.push(out.securityEntry);
      segments.push(out.segment);
      historyCursor.push({ breathIndex, text: out.segment.text });
      residualCursor = out.residualQi;
      progress.push(idxProgress);
    }
    return { segments, security, progress, residualQi: residualCursor };
  }

  /** ★统一错误形状：`code` 给程序/prompt 层判，`httpStatus` 给路由层判（两处都不许自己猜） */
  static _movementError(code, message, httpStatus = 409) {
    const e = new Error(message);
    e.code = code;
    e.httpStatus = httpStatus;
    return e;
  }

  /**
   * ★A0（QIXI-B2 · Y-15）：从**珠**上取"同行 NPC 全量名单"（抵达全迁 + 角色珠的唯一取数口）
   *
   * 做了什么：以 `movementMeta.participants` 为**唯一权威**（含玩家），去掉 `ownerId`（玩家）
   *   ⇒ 剩下的就是同行 NPC 名单；旧珠没有 participants 时退回 `metadata.companionCharacterId`
   *   （该键按 Y-15 降级为**兼容读**，不再作为权威）。
   *
   * 为什么需要它：`_migratePositionOnArrival` 是"抵达唯一副作用点"，A0 后必须迁**全部**同行者；
   * 若让两处调用点各自从 `updated` 里取（一处读 metadata、一处读 participants），
   * "谁是同行者"就有两份口径（判例㉑）。⇒ 取数收成一个函数，两个调用点只传珠子。
   *
   * ★为什么退回 `ownerId` 而不是 `playerId`：`endMovementBead` 拿不到登录身份
   *   （`advance` 的 `playerId` 是可选下传，非 HTTP 收束时可能没有）；而玩家侧移动珠在
   *   `recordMovement` 时就把 `ownerId = playerId` 写死了（见 `openMovementBead` /
   *   `createCompanionMovement`）——它是珠子自带的、比"路由传的"更稳的一份事实。
   *
   * @param {Object|null} bead - 落库后的珠（`updated` / 读出来的珠）
   * @returns {Array<String>} 去重后的同行 NPC id 列表（无 ⇒ `[]`）
   */
  static _resolveCompanionCharacterIds(bead) {
    const mm = (bead && bead.movementMeta) || {};
    const meta = (bead && bead.metadata) || {};
    const ownerId = bead && bead.ownerId != null ? String(bead.ownerId) : '';
    const participants = Array.isArray(mm.participants) ? mm.participants.map(p => String(p || '')) : [];
    // ★Y-15：`movementMeta.participants`（含玩家）是权威 ⇒ 去掉 ownerId 后 = 同行 NPC 名单
    const npcIds = participants.filter(p => p && p !== ownerId);
    if (npcIds.length) return [...new Set(npcIds)];
    // ★兼容读（Y-15）：旧珠只有 `metadata.companionCharacterId`（含 createCompanionMovement
    //   /open 落的那一格）——它不再是权威，只在这颗珠**没有** participants 时兜底。
    const legacy = meta.companionCharacterId;
    return legacy ? [String(legacy)] : [];
  }

  /**
   * ★单角色兼容包装（既有调用点/锚沿用的旧名）
   *
   * 为什么保留：`_resolveCompanionCharacterId` 是上一批（G2 抵达随行）的**既有取数口**，
   *   测试/读日志都以它为准；A0 只是把"一个"扩成"全量"。⇒ 旧名保留为"全量名单的第一个"，
   *   新调用点一律走 `_resolveCompanionCharacterIds`（不在这里再猜一次）。
   *
   * @param {Object|null} bead
   * @returns {String|null}
   */
  static _resolveCompanionCharacterId(bead) {
    const ids = this._resolveCompanionCharacterIds(bead);
    return ids.length ? ids[0] : null;
  }

  /**
   * ★★本批新增：`/open` 落珠后**在出发场景建立 NPC 随行**（P3 反核缺口的补法之一）
   *
   * ## 做了什么
   * 开放珠写成功后，调 **同一个位置写口** `PositionAuthority.updatePositions`，
   * 只写 NPC 那一格：`characterId` + `npcLocation = 出发场景` + `lastInteractedChen = 本辰`；
   * 随后调 `touchInteraction` 把"本辰有互动"再明确续一次期。
   * ★**不写 `playerLocation`**：§十九 定音"`/open` 不迁玩家"（玩家还在路上）。
   *
   * ## 为什么必须在这里建立（而不是只在对面的封珠点补）
   * 若只在抵达时迁 NPC，她会变成"从没同行却在终点"的记录 —— 而 `releaseIfNoInteraction`
   * 的判据是「本辰有互动 ⇒ 续行，否则回归日程」。出发时没有互动辰，抵达时突然出现一笔位移，
   * 等于**绕过判据**改写了随行语义。⇒ 建立（open，出发场景）与抵达（close，终点场景）成对。
   *
   * ## 为什么 `touchInteraction` 必须**在写之后**调（顺序即语义）
   * 实读 `characterPositionAuthority.touchInteraction`：它先读 `characterStates[<cid>]`，
   * **没有位移记录就直接 `return false`（no-op，不造状态）**。若先续期后写位移，续期必然空转；
   * 只有"先由 `updatePositions` 把记录立起来、再续期"才成立。
   * ★为什么 `updatePositions` 已经写了 `lastInteractedChen`、还要多调一次 `touchInteraction`：
   *   前者是"写位移时顺带记互动辰"（写面的事实），后者是**显式的续行判据动作**
   *   （读侧语义：本辰跟她有互动）。本批把两件事都留痕，将来任一方改口径时不会**静默**
   *   让"本辰有互动"消失（P3 的 N4 锚就钉在这句调用上）。
   *
   * ## 失败语义（照既有：位置是副作用，珠子是事实）
   * 珠子**已经落库**（`openMovementBead` 走到这里时 metadata 都写完了）⇒ 随行没立起来
   * **不得**让 `/open` 失败或回滚：玩家会收到 500 却已经有一颗开放珠，重试还会幂等命中。
   * ⇒ 本函数**永不抛**：失败只 warn + probe（`movement-open-follow-failed 原因=…`），
   *   把"她这次没跟上"变成可机读的一件事，留给下一次 `/open` 或封珠/解除流程自愈。
   *
   * ★被放弃的方案：把这段直接内联进 `openMovementBead` —— 会让一个已经 150 行的落珠函数
   *   再多出"读档/管道/探针/编程错分类"四段（与 `_migratePositionOnArrival` 同族），
   *   两处失败语义各写一遍。抽成一个与抵达侧对称的私有副作用函数，两边读起来同形。
   *
   * @param {Object} p
   * @param {String} p.saveId · {String} p.entryId（留痕）· {String} p.characterId
   * @param {String} p.location - **出发场景**（本珠的 `fromScene`；不是终点）
   * @param {Object|null} [p.gameTime] - 无游戏时间 ⇒ 无法写"互动辰" ⇒ 不建立（留痕）
   * @returns {Promise<{established:boolean, renewed?:boolean, reason?:string}>} ★**永不抛**
   */
  static async _establishNpcFollowOnOpen({ saveId, entryId, characterId, location, gameTime = null }) {
    const scene = String(location || '');
    const cid = characterId ? String(characterId) : '';
    const trail = `珠=${entryId || '-'} 档=${String(saveId || '').slice(-8)} 角色=${cid || '-'} 出发=${scene || '-'}`;
    let probe = () => {};
    try { probe = require('../utils/probeLogger').probe || probe; } catch (_) { /* 埋点不可用 ⇒ 降级为 Logger */ }
    // ★与抵达侧同构的**二分**：`movement-open-follow` = 立起来了；`…-failed 原因=…` = 没立 + 为什么。
    if (!this.OPEN_POLICY.ESTABLISH_NPC_FOLLOW) {
      probe('movement-open-follow-failed', `原因=开关关闭(MOVEFLOW_OPEN_NPC_FOLLOW=false) ${trail}`);
      Logger.warn(`[PlayerMovementBeadService] 开放珠建立随行已关闭（MOVEFLOW_OPEN_NPC_FOLLOW=false）：${trail}`);
      return { established: false, reason: 'switch-off' };
    }
    if (!saveId || !cid || !scene) {
      probe('movement-open-follow-failed', `原因=缺参(${!saveId ? '无saveId' : (!cid ? '无characterId' : '无出发场景')}) ${trail}`);
      Logger.warn(`[PlayerMovementBeadService] 开放珠建立随行跳过（缺参）：${trail}`);
      return { established: false, reason: 'missing-args' };
    }
    // ★没有游戏时间 ⇒ `lastInteractedChen` 只能写 null ⇒ 下一辰必被解除。
    //   与其立一条"注定立刻失效"的位移，不如**不立**并留痕（不静默、也不造半截状态）。
    try {
      const PositionAuthority = require('./characterPositionAuthority');
      if (PositionAuthority.chenIndex(gameTime) == null) {
        probe('movement-open-follow-failed', `原因=无游戏时间(无法写互动辰) ${trail}`);
        Logger.warn(`[PlayerMovementBeadService] 开放珠建立随行跳过（无游戏时间）：${trail}`);
        return { established: false, reason: 'no-gametime' };
      }
      // ★只写 NPC 那一格（不传 playerLocation）：玩家位置由 §十九 管，`/open` 不迁。
      const result = await PositionAuthority.updatePositions({
        saveId, characterId: cid, npcLocation: scene, gameTime
      });
      const matched = Number(result && result.matchedCount);
      if (Number.isFinite(matched) && matched === 0) {
        // ★与抵达侧同一条判据：`updateOne({_id})` 对不存在的存档只回 matched=0，不报错。
        probe('movement-open-follow-failed', `原因=存档未命中(matched=0) ${trail}`);
        Logger.warn(`[PlayerMovementBeadService] 开放珠建立随行未命中存档（位置没写进去）：${trail}`);
        return { established: false, reason: 'save-not-found' };
      }
      // ★顺序即语义：必须在 `updatePositions` **之后**（函数头已实读：无记录 ⇒ no-op false）。
      // ★续期单独兜错：它失败 **不改变** "位移已立"这个事实（`established` 仍为 true）——
      //   若把两者放同一个 catch，一次续期写失败会被误报成"她这次没跟上"（假读数）。
      let renewed = false;
      let touchThrew = false;
      try {
        renewed = await PositionAuthority.touchInteraction({ saveId, characterId: cid, gameTime });
      } catch (err) {
        touchThrew = true;
        probe('movement-open-follow-failed', `原因=续期写失败(位移已写·续期未成)(${(err && err.name) || 'Error'}: ${(err && err.message) || String(err)}) ${trail}`);
        Logger.warn(`[PlayerMovementBeadService] 开放珠随行已写但续期写失败：${trail}`);
      }
      if (!renewed && !touchThrew) {
        // 位移已写进去（established 仍为 true），只是"续期"这一步没生效 —— 分开留痕，
        // 免得读日志的人把"续期没成"误读成"随行没立"。
        probe('movement-open-follow-failed', `原因=续期未生效(位移已写·无记录或实现变更) ${trail}`);
        Logger.warn(`[PlayerMovementBeadService] 开放珠随行已写但续期未生效：${trail}`);
      }
      probe('movement-open-follow', `${trail} 匹配=${Number.isFinite(matched) ? matched : '-'} 改动=${Number.isFinite(Number(result && result.modifiedCount)) ? Number(result.modifiedCount) : '-'} 续期=${renewed ? '是' : '否'}`);
      return { established: true, renewed: !!renewed };
    } catch (err) {
      // ★与抵达侧同一分类：编程错出声（Logger.error）、写失败 warn；两者都**不**让 `/open` 失败。
      let programming = false;
      try { programming = require('./characterPositionAuthority').isProgrammingError(err); }
      catch (_) { programming = ['ReferenceError', 'TypeError', 'SyntaxError'].includes(err && err.name); }
      const name = (err && err.name) || 'Error';
      const msg = (err && err.message) || String(err);
      probe('movement-open-follow-failed', `原因=${programming ? '编程错' : '写失败'}(${name}: ${msg}) ${trail}`);
      if (programming) {
        Logger.error(`[PlayerMovementBeadService] 开放珠建立随行★接线错（不当降级·但珠子已落不回滚）：${name}: ${msg} ${trail}`);
      } else {
        Logger.warn(`[PlayerMovementBeadService] 开放珠建立随行失败（珠子已落·她这次没跟上）：${name}: ${msg} ${trail}`);
      }
      return { established: false, reason: programming ? 'programming-error' : 'write-failed' };
    }
  }

  /**
   * ★本批新增：抵达时判"她**此刻真的在同行**吗"（决定要不要把她一起迁到终点）
   *
   * 做了什么：读存档的位移容器，用**唯一读口** `resolveRuntimeLocation` 判位移是否生效，
   *   并要求 `source === 'companion_displacement'`（同行位移），而不是任何别的位移。
   *
   * 为什么需要这道门（施工令的硬要求）：「**不能只在抵达补一笔**（会造出"从没同行却在终点"
   *   的记录）」。虽然 `/open` 已经把随行立起来（`_establishNpcFollowOnOpen`），但两种情况下
   *   抵达时她**并不在**同行：
   *   ① `/open` 那次建立失败（写库失败/开关关闭/无游戏时间）——她压根没跟上来；
   *   ② 珠是**本批之前落的开放珠**（旧进程遗留），从来没有"出发场景位移"这笔。
   *   ⇒ 若抵达无条件写 NPC，就会在终点凭空造出一条"从没同行"的位移，且 `lastInteractedChen`
   *     会被写成新的一笔 ⇒ **改写** `releaseIfNoInteraction` 的判据（随行/解除语义是雷
   *     2026-09-16 定音的，不许顺手动）。
   *   ★这正是"与『本辰有互动才续行』对齐"的落点：**没有随行，就不该有"跟着到"**。
   *
   * ★为什么还要查 `source`（不只看 `resolveRuntimeLocation` 非空）：
   *   `decision_displacement`（她自己的决断/赴约）也可能有生效位移；把她的赴约改写成
   *   "跟着玩家到了终点"是**偷换她的行程**（元册 33：她自己的去向也是叙事事实）。
   *   本函数的判据因此是"**同行**位移且生效"——两者缺一不可。
   *
   * ★为什么读失败按"不跟随"处理：读不到就无法证明她在同行；此时**只迁玩家**（旧行为），
   *   并留痕（`npc=跳过(读位移失败)`）。反过来（读不到也照写）才会造出那条"凭空"的位移。
   *   ★被放弃的方案：把判据下推到 `updatePositions` 的聚合管道里（`$cond` 仅当容器有该角色才写）——
   *     那要改 `characterPositionAuthority`（位置写口的共用文件），本批的改动面只许落在施工点；
   *     且管道里没有 `resolveRuntimeLocation` 的到达门语义（会把"她还在路上"误判成在场）。
   *
   * @returns {Promise<{following:boolean, reason?:string, location?:string}>} ★**永不抛**
   */
  static async _isNpcFollowActiveAtArrival({ saveId, characterId, gameTime }) {
    const cid = String(characterId || '');
    if (!saveId || !cid) return { following: false, reason: '缺参' };
    try {
      const PositionAuthority = require('./characterPositionAuthority');
      // ★无游戏时间 ⇒ `lastInteractedChen` 只能写 null ⇒ 她下一辰必被解除。
      //   与 `/open` 侧同一口径（`_establishNpcFollowOnOpen`）：宁可只迁玩家 + 留痕，
      //   也不写一条"注定立刻失效"的位移（那会让读侧把"已抵达"读成"随行还在"）。
      if (PositionAuthority.chenIndex(gameTime) == null) {
        return { following: false, reason: '无游戏时间' };
      }
      const doc = await UserSave.findById(saveId)
        .select('data.worldState.runtimeState.characterStates').lean();
      const saveData = (doc && doc.data) || null;
      const location = PositionAuthority.resolveRuntimeLocation({
        saveData, characterId: cid, gameTime
      });
      const disp = PositionAuthority.readDisplacement(saveData, cid);
      if (!location) return { following: false, reason: '无生效位移' };
      if (!disp || disp.source !== 'companion_displacement') {
        return { following: false, reason: '非同行位移' };
      }
      return { following: true, location };
    } catch (err) {
      return { following: false, reason: `读位移失败(${(err && err.name) || 'Error'})` };
    }
  }

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE · §十九「抵达」的**唯一副作用点**（两个封珠点共用）
   *
   * ## 做了什么
   * 封珠之后把 `worldState.currentLocation` 迁到珠上的 `endScene`。
   * ★写入**只走** `PositionAuthority.updatePositions` —— 那是位置写入的**唯一权威**
   *   （`/invite` `/respond` 也调它），本函数**不**自己拼 `$set data.worldState.currentLocation`
   *   —— 否则就是本文件自红线（判例「边界」）里的"第二个写入口"。
   *
   * ## 为什么它是"副作用"而不是"封珠的一部分"
   *   · **珠子是事实**：这一程结束了（9 息阳极 / 玩家喊停），凝缩、观测台、地图、读侧全靠它；
   *   · **位置是副作用**：玩家站在哪儿，是下一次读场景/读在场时才被消费的东西。
   *   ⇒ 迁位置失败**不得**让封珠失败或回滚。★这不是"宽容"，是**顺序与语义**：
   *     `endMovementBead` 的条件更新**已经写成功**（库里已 closed），此时再抛错只会让调用方
   *     以为"没结束" ⇒ 玩家重试 `end` ⇒ 撞 `MOVEMENT_NOT_OPEN` 409 ⇒ 状态自相矛盾
   *     （"你结束了没？"——珠子说结束了，回包说失败了）。
   *
   * ## 为什么失败只 warn + probe（不吞、也不炸）
   *   雷定音「任何降级不禁止；**静默**降级禁止；每次降级必须留痕」
   *   ⇒ 必须留痕（`movement-arrive-failed 原因=...`），但**不能**夺走"珠子已封"这个主事实。
   *   ★走 probe 而不是只走 Logger：probe 是**可机读**的（`backend/logs/guanwai-probes.log`），
   *   实测时能一条 grep 出"哪些抵达没迁成、为什么"；Logger 只给人看。两者都写（双留痕）。
   *
   * ## 为什么**现在**顺带迁 NPC（本批补的缺口 · 与"为什么不新造第二个副作用点"是同一个答案）
   *   P3 反核实读：`/open` 从不写 NPC 位移，封珠时只迁玩家 ⇒ 玩家到终点、**她留在原地**；
   *   文本里的 `[同行]` 与读侧 proximity/地图从此**分叉**。雷的定音是「NPC 真的要跟着走」
   *   ⇒ NPC 必须在**同一个抵达点**一起迁。★为什么不新造一个 `_migrateNpcOnArrival`：
   *   本函数已经是"抵达"的**唯一副作用点**（两个封珠点共用）；再开一个函数就有了**第二个
   *   抵达判据**——哪个先调、失败了谁回滚、探针用哪个名字，全要再答一遍（判例㉑：同一个
   *   决定不许两处判据）。⇒ 扩成"一次 `updatePositions` 同时带玩家与 NPC 两格"：
   *     ① **同一次写**：`updatePositions` 的唯一写口本来就是玩家+NPC 同管道（`/invite` 就这么用），
   *        拆成两次调用会造出"玩家迁成了、NPC 没迁成"的半截状态，还要再编一套补偿；
   *     ② **同一个失败语义**：写失败 = 整笔位置副作用没成，但**封珠照样成立**；
   *     ③ **同一个探针**：`movement-arrive` 里带 `npc=` 格，读日志的人不必知道第二个名字。
   *   ★为什么只在这**两个封珠点**迁、不在 `/open` 迁到终点：`/open` 时人还在路上，
   *     终点位移应在 `/open` 立**出发点**（见 `_establishNpcFollowOnOpen`）。只在抵达补一笔
   *     会造出"从没同行却在终点"的记录 —— 所以建立（open）与抵达（close）必须成对。
   *   ★★**抵达门**：即便两个封珠点都调本函数，也只有"她此刻真的在同行"（同行位移、已生效）
   *     才迁 NPC —— 判据收在 `_isNpcFollowActiveAtArrival`（见其函数头：旧开放珠 / 建立失败 /
   *     她自己的决断位移三种情况一律只迁玩家）。
   *
   * ## 幂等（"重复 end 不能迁两次"的定义）
   *   本函数**只在封珠写成功之后**被调用（两处调用点都在条件更新返回非空之后）——
   *   重复 `end` / 第 9 息之后再 `advance`，在服务层就被条件更新挡成 409，**根本走不到这里**。
   *   这是"结构幂等"（不靠标志位），所以不需要额外的"已迁过"标记。
   *   ★兜底：即便被重复调到，写入是**同一个值**（`$set currentLocation=endScene`），
   *     第二次是 `matched=1 / modified=0` 的无害重写（末音留痕里 `改动=0` 可辨）。
   *
   * @param {Object} p
   * @param {String} p.saveId · {String} p.entryId（只用于留痕）· {String} p.endScene
   * @param {String} p.trigger - `ceiling`（9 息自动封）/ `player-exit`（玩家 end）—— 留痕用
   * @param {String|null} [p.characterId] - ★旧单角色形参（兼容保留）：同行 NPC 一人；
   *   缺省 ⇒ 只迁玩家（探针 `npc=-`）；给了 id 但开关关闭 ⇒ 也只迁玩家（探针 `npc=关闭(<id>)`，可辨认）
   * @param {Array<String>|null} [p.characterIds] - ★A0（Y-15）：同行 NPC **全量**名单
   *   （`movementMeta.participants` 去掉玩家后的结果）。给了它 ⇒ 逐人过抵达门、**一次**提交；
   *   未给 ⇒ 退回旧单角色形参（`[/invite]` `/end` 的旧调用零回归）。
   * @param {Object|null} [p.gameTime] - NPC 那几格要写 `lastInteractedChen`（互动辰），必须有
   * @param {Boolean} [p.forceNpc] - ★P2-B.1（偏差 6）：一次生成通道（`invite`/`respond_follow`）
   *   没有 `/open` 立随行那一步 ⇒ 抵达门会误判"她不在同行"；该通道按"名单全量搬"。
   *   交互通道（advance/end）必须保持 **false**（保留"不能只在抵达补一笔"的闸）。
   * @returns {Promise<{migrated:boolean, reason?:string}>} ★**永不抛**
   */
  static async _migratePositionOnArrival({ saveId, entryId, endScene, trigger, gameTime = null, characterId = null, characterIds = null, forceNpc = false }) {
    const scene = String(endScene || '');
    // ★A0（QIXI-B2）：同行者名单**唯一权威 = 调用方传入的全量**；旧单角色形参只作兼容。
    //   ★去重/去空：`movementMeta.participants` 里可能有重复（entities 拼装）⇒ 同一人只迁一次。
    const cidList = (() => {
      const raw = Array.isArray(characterIds) && characterIds.length
        ? characterIds
        : (characterId ? [characterId] : []);
      return [...new Set(raw.map(c => String(c || '')).filter(Boolean))];
    })();
    // ★`npc=` 格是本批新加的（P3 要求探针能一眼看出"她有没有跟着迁"）：
    //   `npc=<id>` = 这次连 NPC 一起迁；`npc=关闭(<id>)` = 开关只关了这一格；`npc=-` = 无同行者；
    //   `npc=跳过(原因)` = 有同行者但抵达时**她并不在同行**（见 `_isNpcFollowActiveAtArrival`）。
    //   ★A0 后多人的格形：`npc=<id1>+<id2>`；跳过者写成 `跳过(<id>:<原因>)`（单人时仍是旧字面，
    //     N2/N3/N6 的既有锚逐字不变）。
    //   ★不写成第二个探针名：`movement-arrive` 的**二分**（迁了 / 没迁+原因）保持不变。
    const npcSwitchOn = !!this.ARRIVAL_POLICY.MIGRATE_NPC_ON_CLOSE;
    let following = [];   // 通过抵达门、真的要迁的 NPC
    let skipped = [];     // { cid, reason } —— 有同行者但此刻不在同行
    const npcCellOf = () => {
      if (!cidList.length) return 'npc=-';
      if (cidList.length === 1) {
        const cid = cidList[0];
        if (!npcSwitchOn) return `npc=关闭(${cid})`;
        if (following.length === 1) return `npc=${cid}`;
        return `npc=跳过(${(skipped[0] && skipped[0].reason) || '未知'})`;
      }
      const parts = cidList.map(cid => {
        if (!npcSwitchOn) return `关闭(${cid})`;
        if (following.includes(cid)) return cid;
        const sk = skipped.find(s => s.cid === cid);
        return `跳过(${cid}:${sk ? sk.reason : '未知'})`;
      });
      return `npc=${parts.join('+')}`;
    };
    let npcCell = npcCellOf();
    const trailOf = () => `珠=${entryId || '-'} 档=${String(saveId || '').slice(-8)} 目标=${scene || '-'} 触发=${trigger || '-'} ${npcCell}`;
    let trail = trailOf();
    // ★埋点不许成为故障源（本仓惯例）——本函数对外承诺"永不抛"，连留痕这一步也要兜住：
    //   取不到 probe 就只剩 Logger（少一层可机读留痕，但不是故障）。
    let probe = () => {};
    try { probe = require('../utils/probeLogger').probe || probe; } catch (_) { /* 埋点不可用 ⇒ 降级为 Logger */ }
    // ★两个探针构成**二分**（读日志的人不必知道第三个名字）：
    //   `movement-arrive` = 迁了；`movement-arrive-failed 原因=…` = 没迁 + 为什么。
    //   ⇒ 开关关闭/缺参也归"没迁"，并给出原因（**不静默**，也不伪装成写失败）。
    if (!this.ARRIVAL_POLICY.MIGRATE_ON_CLOSE) {
      probe('movement-arrive-failed', `原因=开关关闭(MOVEFLOW_ARRIVE_ON_CLOSE=false) ${trail}`);
      Logger.warn(`[PlayerMovementBeadService] 抵达迁位置已关闭（MOVEFLOW_ARRIVE_ON_CLOSE=false）：${trail}`);
      return { migrated: false, reason: 'switch-off' };
    }
    if (!saveId || !scene) {
      probe('movement-arrive-failed', `原因=缺参(${!saveId ? '无saveId' : '无endScene'}) ${trail}`);
      Logger.warn(`[PlayerMovementBeadService] 抵达迁位置跳过（缺参）：${trail}`);
      return { migrated: false, reason: 'missing-args' };
    }
    try {
      const PositionAuthority = require('./characterPositionAuthority');
      // ★★抵达门（"不能只在抵达补一笔"）：只有在**出发时真的立起了同行位移**，才把她一起迁。
      //   `/open` 建立失败 / 旧开放珠 / 她自己的决断位移 ⇒ 只迁玩家（旧行为），并留痕。
      // ★A0（Y-15）：对**全量同行者**逐人过门（读各自位移，判"同行且生效"）；
      //   ★这是 N 次**读**、但只有**一次**位置写（`updatePositions`）——
      //     禁止循环 N 次 `updatePositions`（那会造 N 笔、且失败面成 N 倍）。
      if (npcSwitchOn && scene) {
        if (forceNpc) {
          // ★P2-B.1（偏差 6）：一次生成通道 = 整段路已发生完，名单里的同行者**本就在场**
          //   （没有 `/open` 立随行那一步，抵达门不可用）。⇒ 直接全量迁，并留痕 `强制`.
          following = cidList.slice();
          skipped = [];
        } else {
          for (const cid of cidList) {
            const gate = await this._isNpcFollowActiveAtArrival({ saveId, characterId: cid, gameTime });
            if (gate.following) following.push(cid);
            else skipped.push({ cid, reason: gate.reason });
          }
        }
      } else if (!npcSwitchOn) {
        skipped = cidList.map(cid => ({ cid, reason: '开关关闭' }));
      }
      npcCell = npcCellOf();
      trail = trailOf();
      // ★**一次**写（玩家 + 全部通过抵达门的 NPC）：`updatePositions` 是唯一写口。
      //   · 单人（既有形状）⇒ 仍传 `characterId/npcLocation`（A2c/N2/N3 的既有锚逐字不变）；
      //   · 多人（A0 新形状）⇒ 传 `characters:[{characterId,npcLocation}]`（同一笔 `updateOne` 写 N 格）。
      //   · 只有玩家时**不传**任何 NPC 键（不是传 null）—— 与改前逐字同形，
      //     无同行者的珠子（`movement-npc-follow.test.js` N1b）才不会被凭空写一笔空 NPC。
      //   · NPC 那几格由 `_characterStatesPatch` 写 `lastInteractedChen = 本辰`
      //     ⇒ 她"跟着到了终点"这一笔本身就是本辰的互动事实（下一辰不互动才回归日程）。
      const payload = { saveId, playerLocation: scene, gameTime };
      if (following.length === 1 && cidList.length === 1) {
        payload.characterId = String(following[0]);
        payload.npcLocation = scene;
      } else if (following.length) {
        payload.characters = following.map(cid => ({ characterId: String(cid), npcLocation: scene }));
      }
      const result = await PositionAuthority.updatePositions(payload);
      // ★"matched=0" 不是成功：`updateOne({_id})` 对**不存在的存档**只是 matched=0 而不报错
      //   ⇒ 位置根本没写进去。不判这一格，就会出现"日志说迁了、库里没动"的静默成功
      //   （本仓 D13「数据缺失必须留痕」同族）。★`undefined`（桩/其它实现）不算 0，不误判。
      const matched = Number(result && result.matchedCount);
      if (Number.isFinite(matched) && matched === 0) {
        probe('movement-arrive-failed', `原因=存档未命中(matched=0) ${trail}`);
        Logger.warn(`[PlayerMovementBeadService] 抵达迁位置未命中存档（位置没写进去）：${trail}`);
        return { migrated: false, reason: 'save-not-found' };
      }
      probe('movement-arrive', `${trail} 匹配=${Number.isFinite(matched) ? matched : '-'} 改动=${Number.isFinite(Number(result && result.modifiedCount)) ? Number(result.modifiedCount) : '-'}`);
      return { migrated: true };
    } catch (err) {
      // ★编程错（TypeError/ReferenceError/SyntaxError）与"写库失败"必须**分得开**：
      //   前者是本仓明令"不许被当降级静默跳过"的接线错 ⇒ 用 Logger.error **出声**；
      //   后者是环境/并发问题 ⇒ Logger.warn。★但两者都**不**让封珠失败（本函数头的语义）。
      let programming = false;
      try { programming = require('./characterPositionAuthority').isProgrammingError(err); }
      catch (_) {
        // 谓词本身取不到（例如失败的正是 require 这一行）⇒ 按同名三类兜（同义，不引入第三种判定）
        programming = ['ReferenceError', 'TypeError', 'SyntaxError'].includes(err && err.name);
      }
      const name = (err && err.name) || 'Error';
      const msg = (err && err.message) || String(err);
      probe('movement-arrive-failed', `原因=${programming ? '编程错' : '写失败'}(${name}: ${msg}) ${trail}`);
      if (programming) {
        Logger.error(`[PlayerMovementBeadService] 抵达迁位置★接线错（不当降级·但封珠已成立不回滚）：${name}: ${msg} ${trail}`);
      } else {
        Logger.warn(`[PlayerMovementBeadService] 抵达迁位置失败（封珠已成立·位置留待下次/由玩家再走一次）：${name}: ${msg} ${trail}`);
      }
      return { migrated: false, reason: programming ? 'programming-error' : 'write-failed' };
    }
  }

  /**
   * ★★A0（QIXI-B2 · 行1/行9/行10）· **单一封珠收口**
   *
   * ## 做了什么（四个入口共用这一条路）
   *   ① 写封珠元数据：`metadata.movementPhase='closed'` / `arrivalSealed=true` / `arrivedAtBreath`；
   *   ② A-10：把本拍**没能用掉的**玩家原话存成落地便签（`PendingUtterance.stash`，sourceBeadId=本珠）；
   *   ③ A0 三面珠：共享珠（scene/endScene）→ 玩家珠回链 `metadata.sharedMovementBeadId`
   *      → 每个同行 NPC 一颗角色珠（**唯一写者 = `dialogueBeadService.expandOffstageMovement`**）；
   *      `metadata.journeyHandoff` **只落共享珠**（GOV §来路包 QiPacket）；
   *   ④ 抵达迁位：玩家 + 全量同行 NPC（`characterIds`）**一次**提交（`_migratePositionOnArrival`）。
   *
   * ## 为什么必须收成一处（判例㉑：同一决定不许两处判据）
   *   封珠有四个入口（`/advance` 抵达/9 息、`action:'end'`、`/invite`·`/respond` 一次生成），
   *   旧实现里 A-10 只在 `/advance` 那条路上、迁位在两个封珠点各写一遍、派生珠根本不存在。
   *   若每个入口各补一套，"什么算封完"就会长出四份；改一处、漏三处是必然。
   *
   * ## 失败隔离（TD-AFTERLIFE §2.2 / 本批 B2-8）
   *   封珠 / 玩家珠是**主事实**；共享珠、角色珠、handoff、迁位都是**副作用**。
   *   ⇒ 每一段各自 try/catch：派生失败只写 `movement-recon.log` 的 `sync-fail`
   *     （含 ownerType/ownerId/原因）+ `Logger.warn`，**不阻塞**封珠、也不回滚玩家珠。
   *   ★失败不静默：雷定音「任何降级不禁止；静默降级禁止；每次降级必须留痕」。
   *
   * ## 幂等（Y-13 · 不照 TD 的 `findOneAndUpdate upsert` 字面）
   *   派生珠**不带** `clientRequestId`（唯一索引会撞）；键 =
   *   `{gameId,saveId,ownerType,ownerId,'metadata.sourceMovementBeadId'}`。
   *   共享珠：`findOne → 有则 update / 无则 recordMovement`；角色珠：`expandOffstageMovement` 内
   *   先按同一键 adopt（见其函数头）。⇒ 同一玩家珠封两次：三面珠数量不变、链接一致。
   *
   * @param {Object} p
   * @param {Object} p.updated - **已封**的玩家珠（`findOneAndUpdate` 回包 / 落库后的珠）
   * @param {String} [p.trigger] - `ceiling` / `arrival` / `player-exit` / `invite` / `respond`
   * @param {String|null} [p.positionTrigger] - 迁位探针的 `触发=`（缺省 = trigger）
   * @param {String|null} [p.submittedInput] - A-10：本拍提交的玩家原话（已归一/未归一均可）
   * @param {Boolean} [p.inputUsedNow] - 本拍是否**真的用掉了**这句（用掉 ⇒ 不存便签）
   * @param {Object|null} [p.gameTime] - 迁位/便签/互动辰都要
   * @param {String|null} [p.playerId]
   * @returns {Promise<Object>} ★**永不抛**：`{sealed,pendingUtterance,sharedBeadId,characterBeadIds,handoff,arrival,errors}`
   */
  static async _sealMovementBead({
    updated, trigger = 'unknown', positionTrigger = null,
    submittedInput = null, inputUsedNow = false, gameTime = null, playerId = null
  } = {}) {
    const bead = updated || {};
    const entryId = bead.entryId;
    const out = {
      sealed: false,
      pendingUtterance: false,
      sharedBeadId: null,
      characterBeadIds: [],
      handoff: null,
      arrival: null,
      // ★B1：变爻态（只读读数；三面珠传播见 `_writeJourneyDerived`）
      blocked: false,
      // ★B2甲：本次封珠产出的变爻见证（无触发 ⇒ null）
      yaoWitness: null,
      errors: []
    };
    if (!entryId) return out;
    out.sealed = true;
    const saveId = bead.saveId || '';
    const gameId = bead.gameId || '';
    const mm = bead.movementMeta || {};
    const meta = bead.metadata || {};
    const fromScene = String(mm.startScene || '');
    const toScene = String(mm.endScene || '');
    const segments = Array.isArray(mm.segments) ? mm.segments : [];
    const participants = Array.isArray(mm.participants)
      ? [...new Set(mm.participants.map(p => String(p || '')).filter(Boolean))]
      : [];
    const ownerId = String(bead.ownerId || playerId || '');
    const npcIds = this._resolveCompanionCharacterIds(bead);
    // ★`arrivedAtBreath`：抵达封珠（含"到此为止"）都记末息；已有值优先（不覆盖更准的读数）
    const breathCount = Number(mm.breathCount) || segments.length || 0;

    // ★★G2.5-B1（T-04 · P1 §一 B1-1/B1-2）· 变爻态判据（纯函数，一次算定；四入口都经本函数 ⇒ 全覆盖）
    //   · 只认 `mutationTriggered===true` / `segments[].yaoTrigger.triggered===true`，**不用 yaoDrift**；
    //   · 落点只 `metadata.*`（Mixed）：`movementMeta` strict、`beadManifest` strict 都会被剥（E-02/K-8）。
    const blockedInfo = this._resolveConsolidationBlocked(bead);
    out.blocked = blockedInfo.blocked;

    // ★★T-05 / B2甲-0（Y-B1=甲）：封珠时**同一笔**写 `metadata.yaoWitness`（只在权威面触发时）。
    //   与 B1 blocked 同源判据、同写点（四入口经同一 `_sealMovementBead` ⇒ 全覆盖）；
    //   ★移动侧绝不写 houtian/yaoHistory/经历珠——落爻只由下一场对话辰凝的既有写口做。
    const sealedAt = new Date().toISOString();
    const yaoWitness = this._buildYaoWitness(bead, { sealTrigger: trigger, sealedAt });
    out.yaoWitness = yaoWitness;

    // ── ① 封珠元数据（/advance /end 的条件更新已写过同值；这里是 /invite·/respond 的唯一写点）──
    try {
      await chronicleService.update(entryId, {
        'metadata.movementPhase': this.MOVEMENT_BEAD_PHASE.CLOSED,
        'metadata.arrivalSealed': true,
        'metadata.arrivedAtBreath': Number.isFinite(Number(meta.arrivedAtBreath))
          ? Number(meta.arrivedAtBreath)
          : breathCount,
        'metadata.sealTrigger': trigger,
        'metadata.sealedAt': sealedAt,
        // ★B1-2：只在 true 时写键（不造 false 键——旧珠无键天然视为未 blocked）
        ...(blockedInfo.blocked ? {
          'metadata.consolidationBlocked': true,
          'metadata.consolidationBlockedAt': new Date().toISOString(),
          'metadata.consolidationBlockedReason': 'mutationTriggered',
          'metadata.consolidationBlockedAtBreath': blockedInfo.atBreath
        } : {}),
        // ★B2甲：见证与 blocked **同一 $set**（无触发 ⇒ 不写键，不造 null）
        ...(yaoWitness ? { 'metadata.yaoWitness': yaoWitness } : {})
      });
    } catch (err) {
      out.errors.push({ ownerType: 'player', ownerId, step: 'seal-metadata', reason: err.message });
      this._sealSyncFail('player', ownerId, err, entryId);
    }

    // ── ② A-10 末拍话（保留既有写口/注入/清；本批只保证 `end` 也走这条）──
    let pending = null;
    const submitted = submittedInput == null
      ? null
      : (String(submittedInput).replace(/\s*\n+\s*/g, ' ').trim() || null);
    if (submitted && !inputUsedNow) {
      try {
        const ok = await PendingUtterance.stash({
          saveId,
          text: submitted,
          sourceBeadId: entryId,
          gameTime: gameTime || bead.spacetime || null
        });
        out.pendingUtterance = !!ok;
        if (ok) {
          pending = { text: submitted, sourceBeadId: entryId, at: new Date().toISOString() };
        }
      } catch (err) {
        // 便签丢了也要保住"珠已封"（既有 A-10 语义）
        Logger.warn('[PlayerMovementBeadService] 末拍输入存 pending 失败（不阻塞封珠）:', err.message);
      }
    }

    // ── ③④⑤ A0 派生珠（共享珠 / 玩家回链 / 角色珠×N / journeyHandoff）──
    //   ★★P2-B.1（P3 偏差 2）：抽成 `_writeJourneyDerived` —— 封珠首次写入与
    //     "已封但派生缺失"的**自愈**（`ensureJourneyDerived`）共用**同一实现**，
    //     不允许两套派生逻辑（判例㉑）。
    const prevDerived = meta.derivedSync || null;
    const prevErrors = Array.isArray(prevDerived && prevDerived.errors) ? prevDerived.errors : [];
    const derived = await this._writeJourneyDerived({
      bead, gameTime, trigger, previousErrors: prevErrors, pendingUtterance: pending,
      // ★B1-3/B1-5：封珠时已算定的 blocked 显式传下去（派生只传播、不重算）
      consolidationBlocked: blockedInfo.blocked
    });
    out.sharedBeadId = derived.sharedBeadId;
    out.characterBeadIds = derived.characterBeadIds;
    out.handoff = derived.handoff;
    out.arrival = derived.arrival;
    out.errors.push(...derived.errors);

    // ══════════════════════════════════════════════════════════════════════════
    // ★★D 批 B-1/B-2 · S-封程（⑤叙事账本）——封珠单一出口（`:1728` 起，四入口 `:449/:698/:3292/:3421`）
    //   · 此处手里已有 out.handoff / mm / segments / breathCount / trigger / sealedAt（P1 §3.2）
    //     ⇒ **不二次查库**；先按 segments[] 批量补 beats（覆盖一次生成通道；按 index 幂等），
    //       再**定向** close 该条 journey（arrayFilters 改单条，不整账 $set —— R-1）。
    //   · S-开程 兜底 upsert：老珠/异常路径没建过程时补一条（幂等，仍不整账写）。
    //   · 账本失败不阻断封珠。
    // ══════════════════════════════════════════════════════════════════════════
    if (saveId) {
      try {
        const beats = NarrativeLedger.buildBeats(segments);
        const phasesSeen = NarrativeLedger.phasesSeenOf(beats);
        const plannedBreaths = Number(mm.maxBreaths) || 0;
        const summary = NarrativeLedger.buildJourneySummary({
          fromScene, toScene,
          // ★A-13 补（F-19）：带上 handoff（中文名来源）——否则 summary 仍会出英文 sceneId。
          handoff: out.handoff || null,
          actualBreaths: breathCount, plannedBreaths, phasesSeen,
          companionCount: npcIds.length
        });
        await NarrativeLedger.startJourney({
          saveId,
          journey: {
            journeyId: entryId, ownerType: bead.ownerType || 'player', ownerId,
            fromScene, toScene, plannedBreaths,
            pathHexagram: String(mm.pathHexagram || ''),
            startedAtChen: NarrativeLedger.chenOfOrNull(mm.startGameTime || gameTime),
            status: 'open', trigger
          }
        });
        await NarrativeLedger.appendBeats({ saveId, journeyId: entryId, beats });
        await NarrativeLedger.closeJourney({
          saveId, journeyId: entryId,
          patch: {
            ownerType: bead.ownerType || 'player', ownerId,
            fromScene, toScene, plannedBreaths,
            actualBreaths: breathCount,
            pathHexagram: String(mm.pathHexagram || ''),
            phasesSeen, summary,
            handoff: out.handoff || null,
            closedAtChen: NarrativeLedger.chenOfOrNull(gameTime),
            trigger, closedAt: sealedAt, status: 'closed'
          }
        });
      } catch (e) {
        Logger.warn('[PlayerMovementBeadService] S-封程 账本写入失败（不阻断封珠）:', e.message);
      }
    }
    // ★派生完成标记（幂等判据）：`metadata.derivedSync`（Mixed，不加 schema 字段）。
    //   · `ok=true` ⇒ 下一次 ensure 可零写入早退；
    //   · `errors[]` ⇒ 重试时**同一 (ownerType,ownerId,step) 不再重复 sync-fail**（偏差 2）。
    try {
      await chronicleService.update(entryId, {
        'metadata.derivedSync': {
          at: new Date().toISOString(),
          ok: derived.errors.length === 0,
          sharedBeadId: out.sharedBeadId,
          characterBeadIds: out.characterBeadIds.slice(),
          errors: derived.errors.map(e => ({ ownerType: e.ownerType, ownerId: e.ownerId, step: e.step, reason: e.reason }))
        }
      });
    } catch (err) {
      out.errors.push({ ownerType: 'player', ownerId, step: 'derived-sync-marker', reason: err.message });
    }

    // ★★TD-20261026-V2（M3）· 封珠即凝：规则点题（必做·同步一次 $set）+ AI 补写（可选·**异步不阻塞**）。
    //   为什么放在这里：`handoff`（中文名/同行者）与 `segments`（台词/爻变）此时都已齐；
    //   为什么 AI 必须异步：封珠是热路径（令文 §六「不阻塞封珠」），AI 失败只值一句 probe。
    try {
      await this._refineSealedMovementSummary({
        bead, segments, npcIds,
        handoff: out.handoff || null,
        actualBreaths: breathCount,
        plannedBreaths: Number(mm.maxBreaths) || 0,
        // ★V2fix（缺口1）：三面珠（player/scene/character）同句同源
        sharedBeadId: out.sharedBeadId || null,
        characterBeadIds: Array.isArray(out.characterBeadIds) ? out.characterBeadIds : [],
        userId: null   // 由实现内按 saveId 回查（封珠入参无 userId）
      });
    } catch (err) {
      Logger.warn('[PlayerMovementBeadService] 点题重写失败（不污染封珠）:', err.message);
    }

    // ★★B2甲-0：派生完成后**只补** witness 的 `sharedMovementBeadId` 一格（幂等 `$set`；不重建见证、
    //   不动 sealedAt —— 自愈同律）。失败只 warn（见证仍可被消费；只是缺回链读数）。
    if (yaoWitness && out.sharedBeadId) {
      try {
        await chronicleService.update(entryId, { 'metadata.yaoWitness.sharedMovementBeadId': out.sharedBeadId });
        yaoWitness.sharedMovementBeadId = out.sharedBeadId;
      } catch (err) {
        Logger.warn('[PlayerMovementBeadService] yaoWitness 回链补写失败（不阻塞封珠）:', err.message);
      }
    }
    if (yaoWitness) {
      try {
        const { probe } = require('../utils/probeLogger');
        if (typeof probe === 'function') {
          probe('playermove-yaowitness', `珠=${entryId} 触发息=${yaoWitness.atBreath ?? '-'}`
            + ` 张力=${yaoWitness.tension ?? '-'} 同行=${yaoWitness.characterIds.length} 封因=${trigger}`
            + ` 回链=${yaoWitness.sharedMovementBeadId || '-'}`);
        }
      } catch (_) { /* 探针不是业务 */ }
    }

    // ★★G2.5-B1（P1 §一 B1-4/B1-8）· 变爻态：**立即标冷（三面珠同批）** + 一行机读探针
    //
    // 为什么必须标冷：blocked 珠永不被凝练（B1-6）⇒ 若只 skip 不标冷，它**永远不会冷**，
    //   且日队列天天重取（见 B1-7）。元册「完整血肉永久保留**在冷层**」⇒ 封珠当下即冷。
    // 失败隔离：冷层是副作用，失败不阻塞封珠（记 `sync-fail` step=cold-blocked + warn）。
    // 幂等：已 cold 再标 = 同值 `$set`（`modified=0` 无害）。
    let coldMarked = false;
    if (blockedInfo.blocked) {
      try {
        const ChronicleColdStorage = require('./ChronicleColdStorage');
        const coldIds = [entryId, out.sharedBeadId, ...out.characterBeadIds].filter(Boolean);
        await ChronicleColdStorage.markCold([...new Set(coldIds)]);
        coldMarked = true;
      } catch (err) {
        out.errors.push({ ownerType: 'cold', ownerId, step: 'cold-blocked', reason: err.message });
        this._sealSyncFail('cold', ownerId, err, entryId);
      }
    }
    try {
      const { probe } = require('../utils/probeLogger');
      if (typeof probe === 'function') {
        probe('playermove-blocked', `变爻态=${blockedInfo.blocked ? '是' : '否'} 触发息=${blockedInfo.atBreath ?? '-'}`
          + ` 失位=${blockedInfo.driftCount} 源=${blockedInfo.byBreath ? 'breathSecurity' : (blockedInfo.bySegment ? 'segment' : '-')}`
          + ` 冷=${coldMarked ? '是' : (blockedInfo.blocked ? '否' : '-')} 珠=${entryId}`);
      }
    } catch (_) { /* 探针不是业务 */ }

    // ── ⑥ 抵达迁位（玩家 + 全量同行 NPC · **一次**提交）──
    //   ★★P2-B.1（P3 偏差 6）：`/invite`·`/respond` 的迁位**只在这里一次**（路由的重复写已删，
    //     见 `routes/movement.js` 两处删除）⇒ 同一请求 `movement-arrive` 探针恰 1 条。
    //   ★`forceNpc`：一次生成通道没有 `/open` 立随行那一步 ⇒ 抵达门会误判"她不在同行"；
    //     该通道按"同行者名单全量搬"（与路由改前 `characterId/npcLocation` 同语义）。
    const oneShot = trigger === 'invite'
      || trigger === 'respond_follow'
      || /^respond/.test(String(trigger || ''));
    try {
      await this._migratePositionOnArrival({
        saveId,
        entryId,
        endScene: toScene,
        trigger: positionTrigger || trigger,
        gameTime,
        characterIds: npcIds,
        forceNpc: oneShot
      });
    } catch (err) {
      // `_migratePositionOnArrival` 自承诺永不抛；这里只是纵深防御（不许让副作用夺走封珠）
      out.errors.push({ ownerType: 'position', ownerId, step: 'migrate-position', reason: err.message });
      this._sealSyncFail('position', ownerId, err, entryId);
    }

    return out;
  }

  /**
   * ★★TD-20261026-V2（M3/M4）· 封珠即凝：**规则点题（同步）+ AI 点题（异步）**。
   *
   * 段一（规则·必做·零 AI）：用真实息数/同行数/语义尾巴重写一次 `summary`，并打
   *   `metadata.summarySource='rule'`。★这一行是**兜底产物**——AI 不跑/失败/超时，它就留在珠上。
   * 段二（AI·可选·异步）：`_tryAiRefineMovementSummary`，**不 await**（封珠是热路径）。
   *
   * ★幂等：`metadata.summarySource==='ai'` ⇒ 整段跳过（AI 已写过，不再覆盖）。
   * ★成本：每程最多 1 次 AI 调用（每程只封一次珠；自愈路径也会走到，但摘要已是 ai 则 skip）。
   *
   * @returns {Promise<string|null>} 本次写入的规则点题行（写失败 ⇒ null）
   */
  static async _refineSealedMovementSummary({
    bead = null, segments = [], npcIds = [], handoff = null,
    actualBreaths = 0, plannedBreaths = 0, userId = null,
    // ★V2fix（缺口1·M1/M2）：三面珠（player/scene/character）**同句同源**——同一函数同一份参数
    sharedBeadId = null, characterBeadIds = []
  } = {}) {
    const entryId = bead && bead.entryId;
    if (!entryId) return null;
    const NarrativeLedger = require('./narrativeLedger');
    const meta = (bead && bead.metadata) || {};
    // ★幂等（M3 层）：AI 已写过 ⇒ 连规则行也不再覆盖（逐字保护）
    //   ★为什么还要查库：调用方传进来的 `bead` 可能是**封珠前的旧对象**（自愈/重入路径），
    //     只看 `bead.metadata` 会漏判 ⇒ 把 AI 点题覆盖回规则行（P-6b）。库内为准。
    if (String(meta.summarySource || '') !== 'ai') {
      try {
        const { ChronicleV2 } = require('../models');
        const cur = await ChronicleV2.findOne({ entryId }).select('metadata.summarySource').lean();
        if (cur && String((cur.metadata && cur.metadata.summarySource) || '') === 'ai') {
          this._probeSummaryAi('结果=skip 原因=已是ai(库) 珠=' + String(entryId).slice(-8));
          return null;
        }
      } catch (_) { /* 读不到 ⇒ 按未写过处理（AI 层还会再判一次） */ }
    }
    if (String(meta.summarySource || '') === 'ai') {
      this._probeSummaryAi('结果=skip 原因=已是ai 珠=' + String(entryId).slice(-8));
      return null;
    }
    const facts = NarrativeLedger.movementPointFacts(segments);
    const hasPlayerInput = !!(meta.playerInputTurn
      || (Array.isArray(meta.playerInputTurns) && meta.playerInputTurns.length));
    const ruleLine = NarrativeLedger.buildMovementPointLine({
      handoff,
      actualBreaths,
      plannedBreaths,
      hasDialogue: facts.hasDialogue,
      yaoTriggerCount: facts.yaoTriggerCount,
      hasPlayerInput
    });
    // ★V2fix（缺口1·M1）：**三面珠同句**——player + scene（共享珠）+ character 全写同一 ruleLine，
    //   每颗各自 `metadata.summarySource='rule'`（character 的 0/4 旧行、scene 的「一行人从…来到…」旧格式
    //   都在这里被同一句覆盖）。任一面写失败只 warn，不影响其余面/不阻塞封珠。
    const faces = [...new Set([entryId, sharedBeadId, ...(Array.isArray(characterBeadIds) ? characterBeadIds : [])]
      .filter(Boolean).map(String))];
    let playerWrote = false;
    for (const fid of faces) {
      try {
        await chronicleService.update(fid, {
          summary: ruleLine,
          'metadata.summarySource': 'rule'
        });
        if (fid === String(entryId)) playerWrote = true;
      } catch (err) {
        Logger.warn('[PlayerMovementBeadService] 规则点题写入失败（面=' + fid + '，保旧 summary）:', err.message);
      }
    }
    if (!playerWrote) return null;
    // ★段二：**不 await**（错误由实现内部吞掉，绝不让 Promise reject 逃逸）
    try {
      void this._tryAiRefineMovementSummary({
        entryId, saveId: bead.saveId || '', gameId: bead.gameId || '',
        segments, handoff, ruleLine, userId,
        // ★V2fix（缺口1·M2）：AI 只生成**一次**，写回三面（同一句）
        sharedBeadId, characterBeadIds,
        saveIdForUser: bead.saveId || ''
      });
    } catch (_) { /* fire-and-forget 不得抛 */ }
    return ruleLine;
  }

  /** 摘要 AI 埋点：统一走既有 probeLogger（`【观外实测】[movement-summary-ai]`） */
  static _probeSummaryAi(line) {
    try {
      const { probe } = require('../utils/probeLogger');
      if (typeof probe === 'function') probe('movement-summary-ai', line);
    } catch (_) { /* 埋点静默 */ }
  }

  /**
   * ★★TD-20261026-V2（M4）· AI 点题（**复用既有 `condenseEx` + `aiCapabilityGate`，不新造 AI 通道**）。
   *
   * 输入：该程 flesh 的**前 2 段叙事**（跳过元信息段）+ handoff 结构 + 同行者名
   * 输出：一句 ≤40 字点题（去引号/去参数）；写回 `summary` + `metadata.summarySource='ai'`
   * 超时：8s（失败静默降级 ⇒ 规则点题留着）
   * 幂等：已是 `'ai'` ⇒ skip（summary 逐字不变）
   * 能力开关：`capabilities.movementNarrative.enabled === false` ⇒ **零 AI 调用**（只 probe skip）
   */
  static async _tryAiRefineMovementSummary({
    entryId = null, saveId = '', gameId = '', segments = [], handoff = null,
    ruleLine = '', userId = null,
    // ★V2fix（缺口1·M2）：写回目标面（player + scene + character）；缺省仅 player（旧测试/旧行为）
    sharedBeadId = null, characterBeadIds = []
  } = {}) {
    const tag = ' 珠=' + String(entryId || '').slice(-8);
    if (!entryId) { this._probeSummaryAi('结果=skip 原因=无entryId' + tag); return { ok: false, skipped: true }; }
    try {
      // ① 幂等：以**库内**为准（自愈路径可能传旧 bead 对象）
      const { ChronicleV2 } = require('../models');
      const cur = await ChronicleV2.findOne({ entryId }).select('metadata.summarySource summary').lean();
      if (cur && String((cur.metadata && cur.metadata.summarySource) || '') === 'ai') {
        this._probeSummaryAi('结果=skip 原因=已是ai' + tag);
        return { ok: false, skipped: true };
      }

      // ② userId：封珠入参没有 ⇒ 按 saveId 回查（拿不到就 null，能力闸按默认开处理）
      let uid = userId || null;
      if (!uid && saveId) {
        try {
          const { UserSave } = require('../models');
          const saveDoc = await UserSave.findById(saveId).select('userId').lean();
          uid = (saveDoc && saveDoc.userId) || null;
        } catch (_) { uid = null; }
      }

      // ③ 能力闸（★关闭 ⇒ 零 AI 调用）
      const gate = require('./aiCapabilityGate');
      const cap = await gate.resolveMovementAiEnabled({ userId: uid, saveId });
      if (!cap.enabled) {
        this._probeSummaryAi('结果=skip 原因=能力关' + tag);
        return { ok: false, skipped: true };
      }

      // ④ 取叙事段（前 2 段，跳过元信息段）
      const narr = this._pickMovementNarrativeSegments(segments);
      if (!narr.length) {
        this._probeSummaryAi('结果=skip 原因=无叙事段' + tag);
        return { ok: false, skipped: true };
      }

      // ⑤ AI 配置（走 resolver；失败不抛）
      let cfg = null;
      try {
        const AIConfigResolver = require('../utils/aiConfigResolver');
        cfg = await AIConfigResolver.getUserAISettings(uid);
      } catch (_) { cfg = null; }

      const prompt = this._buildSummaryPrompt({ handoff, ruleLine, narr });
      const ModelProvider = require('./modelProvider');
      const AI_TIMEOUT_MS = 8000;
      const call = ModelProvider.condenseEx(prompt, {
        aiConfig: cfg ? { ...cfg, chainOfThought: { enabled: false } } : { chainOfThought: { enabled: false } },
        maxTokens: 200,
        timeout: AI_TIMEOUT_MS,
        chain: 'movement'
      });
      const res = await Promise.race([
        call,
        new Promise((_, reject) => {
          const t = setTimeout(() => reject(new Error('AI_TIMEOUT_8S')), AI_TIMEOUT_MS);
          if (t && typeof t.unref === 'function') t.unref();
        })
      ]);
      const text = res && typeof res === 'object' ? res.text : res;
      const clean = this._cleanSummaryPiece(text);
      if (!clean) {
        this._probeSummaryAi('结果=fail 原因=空输出' + tag);
        return { ok: false };
      }

      // ⑥ 写回（幂等再判一次：期间可能已被别路写成 ai）
      const again = await ChronicleV2.findOne({ entryId }).select('metadata.summarySource').lean();
      if (again && String((again.metadata && again.metadata.summarySource) || '') === 'ai') {
        this._probeSummaryAi('结果=skip 原因=并发已ai' + tag);
        return { ok: false, skipped: true };
      }
      // ★V2fix（缺口1·M2）：AI 唯一一次产出 ⇒ **三面珠同句**写回（各自 summarySource='ai'）
      const faces = [...new Set([entryId, sharedBeadId, ...(Array.isArray(characterBeadIds) ? characterBeadIds : [])]
        .filter(Boolean).map(String))];
      for (const fid of faces) {
        try {
          await chronicleService.update(fid, {
            summary: clean,
            'metadata.summarySource': 'ai'
          });
        } catch (err) {
          Logger.warn('[PlayerMovementBeadService] AI 点题写入失败（面=' + fid + '）:', err.message);
        }
      }
      this._probeSummaryAi('结果=ok 字数=' + clean.length + tag + ' 面=' + faces.length + ' 文本=' + clean.slice(0, 24));
      return { ok: true, summary: clean };
    } catch (err) {
      // ★失败静默：只 probe，规则点题留着（P-5）
      this._probeSummaryAi('结果=fail 原因=' + String((err && err.message) || err).slice(0, 60) + tag);
      return { ok: false, error: String((err && err.message) || err) };
    }
  }

  /** 取 flesh 前 2 段**叙事**（跳过元信息段：`N息·纳象/验象` 之类） */
  static _pickMovementNarrativeSegments(segments = []) {
    const META = /^\s*(初息|.{1,3}息)\s*[·・]\s*(纳象|验象|安检|收束)/;
    const out = [];
    for (const s of Array.isArray(segments) ? segments : []) {
      const t = String((s && s.text) || '').trim();
      if (!t) continue;
      if (META.test(t)) continue;              // 元信息段
      if (t.length < 8) continue;              // 过短（参数残片）
      out.push(t);
      if (out.length >= 2) break;
    }
    return out;
  }

  /** 拼 AI 点题 prompt（只说"这一程发生了什么"，禁参数） */
  static _buildSummaryPrompt({ handoff = null, ruleLine = '', narr = [] } = {}) {
    const h = handoff && typeof handoff === 'object' ? handoff : {};
    const from = String(h.fromSceneName || '').trim() || '出发地';
    const to = String(h.toSceneName || '').trim() || '目的地';
    const names = Array.isArray(h.participants) ? h.participants.length - 1 : 0;
    const body = (Array.isArray(narr) ? narr : []).join('\n');
    return [
      '你在为一段「路上发生的事」写一句点题（叙事标题），供日后回忆检索。',
      `路线：从「${from}」到「${to}」${names > 0 ? `，同行 ${names} 人` : ''}。`,
      '',
      '【路上发生了什么】',
      body,
      '',
      '要求：',
      '1. 只写一句，**不超过 40 字**；',
      '2. 写"这一程发生了什么"，不是复述路线；',
      '3. **不要**出现息数、卦名、相位、参数、"第N息"这类元信息；',
      '4. 不要引号、不要书名号、不要解释、不要输出多个候选；',
      '5. 中文；不写现代词汇；不写玩家台词。',
      '',
      '只输出那一句。'
    ].join('\n');
  }

  /** 清洗 AI 输出：去引号/去参数/单行/≤40 字（超长不切半句处断在句读） */
  static _cleanSummaryPiece(text) {
    let s = String(text == null ? '' : text).trim();
    if (!s) return '';
    // 只取第一行（模型偶尔给多行）
    s = s.split(/\r?\n/)[0] || '';
    // 去包裹引号（中英文）
    s = s.replace(/^[\s"'“”‘’「」『』《》]+|[\s"'“”‘’「」『』《》]+$/g, '');
    // 去前缀标签（如"点题："、"标题："）
    s = s.replace(/^\s*(点题|标题|摘要|summary)\s*[：:]\s*/i, '');
    // 去元信息paren内容（息/卦/相位）
    s = s.replace(/[（(][^）)]*?(息|卦|相位|第\s*\d+\s*息)[^）)]*?[）)]/g, '');
    // 去行内参数词
    s = s.replace(/第\s*\d+\s*\/\s*\d+\s*息/g, '').replace(/\s{2,}/g, ' ').trim();
    // 去尾标点后再统一补一个句号（若原本没有）
    s = s.replace(/[。．.；;，,、\s]+$/g, '');
    if (!s) return '';
    if (s.length > 40) {
      // 超长：优先在句读处截断（不切半句的近似做法），仍超 ⇒ 硬截 40
      const cut = s.slice(0, 40);
      const lastPunct = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf('、'), cut.lastIndexOf('；'));
      s = (lastPunct >= 20 ? cut.slice(0, lastPunct) : cut).trim();
    }
    return s;
  }

  /**
   * ★★P2-B.1（P3 偏差 2）· **A0 派生珠的单一实现**（封珠首次 + 自愈共用）
   *
   * 做什么：共享珠（scene/endScene）→ 玩家珠回链 → 角色珠×N（唯一写者 `expandOffstageMovement`）
   *   → `metadata.journeyHandoff`（只落共享珠）。
   * 幂等：共享珠按 `{ownerType,ownerId,'metadata.sourceMovementBeadId'}` find→update；
   *   角色珠按 `sourceMovementBeadId/sharedMovementBeadId` 确定性 adopt（P2-B.1 偏差 1）。
   * 失败去重：同一 `(ownerType,ownerId,step)` 若已在 `derivedSync.errors` ⇒ 不再重复 `sync-fail`
   *   （仍把错误返回给调用方，保证可自愈）。
   *
   * @returns {Promise<{sharedBeadId:String|null,characterBeadIds:Array,handoff:Object|null,arrival:Object|null,errors:Array}>} ★永不抛
   */
  static async _writeJourneyDerived({ bead, gameTime = null, trigger = 'unknown', previousErrors = [], pendingUtterance = null, consolidationBlocked = null } = {}) {
    const out = { sharedBeadId: null, characterBeadIds: [], handoff: null, arrival: null, errors: [] };
    const entryId = bead && bead.entryId;
    if (!entryId) return out;
    const saveId = bead.saveId || '';
    const gameId = bead.gameId || '';
    const mm = bead.movementMeta || {};
    const meta = bead.metadata || {};
    // ★★G2.5-B1（P1 §一 B1-3/B1-5）：派生**只传播、不重算**——封珠首写用显式传参；
    //   自愈（ensureJourneyDerived）从已封玩家珠 `metadata.consolidationBlocked` 读回。
    const blocked = consolidationBlocked === true || (meta.consolidationBlocked === true);
    const fromScene = String(mm.startScene || '');
    const toScene = String(mm.endScene || '');
    const segments = Array.isArray(mm.segments) ? mm.segments : [];
    const participants = Array.isArray(mm.participants)
      ? [...new Set(mm.participants.map(p => String(p || '')).filter(Boolean))]
      : [];
    const ownerId = String(bead.ownerId || '');
    const npcIds = this._resolveCompanionCharacterIds(bead);
    const prevKeys = new Set(
      (Array.isArray(previousErrors) ? previousErrors : [])
        .map(e => `${e && e.ownerType}|${e && e.ownerId}|${e && e.step}`)
    );
    const pushError = (ownerType, oid, step, err) => {
      const key = `${ownerType}|${oid}|${step}`;
      out.errors.push({ ownerType, ownerId: oid, step, reason: (err && err.message) || String(err) });
      if (!prevKeys.has(key)) this._sealSyncFail(ownerType, oid, err, entryId);
    };

    // 共享珠（scene/endScene）
    let sharedInfo = null;
    if (toScene) {
      try {
        sharedInfo = await this._ensureSharedMovementBead({
          bead, fromScene, toScene, segments, participants, gameTime, trigger,
          // ★B1-5：blocked 传播到共享珠（scene 面；C1 场景分支据此跳过凝练）
          consolidationBlocked: blocked
        });
        out.sharedBeadId = sharedInfo.entryId;
      } catch (err) {
        pushError('scene', toScene, 'shared-bead', err);
      }
    }
    // 玩家珠回链
    if (out.sharedBeadId) {
      try {
        await chronicleService.update(entryId, { 'metadata.sharedMovementBeadId': out.sharedBeadId });
      } catch (err) {
        pushError('player', ownerId, 'player-link', err);
      }
    }

    // 角色珠 ×N：唯一写者 = dialogueBeadService.expandOffstageMovement
    if (out.sharedBeadId) {
      let dialogueBeadService = null;
      try { dialogueBeadService = require('./dialogueBeadService'); } catch (err) {
        pushError('character', '-', 'require-dialogue', err);
      }
      for (const cid of npcIds) {
        try {
          if (!dialogueBeadService || typeof dialogueBeadService.expandOffstageMovement !== 'function') {
            throw new Error('dialogueBeadService.expandOffstageMovement 不可用');
          }
          const anchor = await this._resolveCharacterAnchor(cid);
          const r = await dialogueBeadService.expandOffstageMovement({
            gameId, saveId, characterId: cid,
            fromScene, toScene, gameTime,
            sharedMovementBeadId: out.sharedBeadId,
            sharedSegments: segments,
            characterAnchor: anchor,
            playerBeadId: entryId,
            participants,
            // ★INV-6/T3 来路：角色凝缩位移 = 由**本程的移动珠/共享珠**引发
            originType: 'bead',
            originId: out.sharedBeadId || entryId || null,
            // ★偏差 4：角色珠 isIncomplete 复制玩家珠（早结束语义一致）
            sharedIsIncomplete: mm.isIncomplete === true,
            // ★B1-5：blocked 传播到角色面（缺省 false ⇒ 旧 closeDialogue 自动展开零变化）
            consolidationBlocked: blocked
          });
          if (r && r.entryId) out.characterBeadIds.push(r.entryId);
        } catch (err) {
          pushError('character', cid, 'character-bead', err);
        }
      }
    }

    // 来路包（QiPacket）：`metadata.journeyHandoff` **只落共享珠**
    if (out.sharedBeadId && sharedInfo) {
      try {
        out.handoff = {
          playerBeadId: entryId,
          sharedMovementBeadId: out.sharedBeadId,
          fromScene,
          toScene,
          fromSceneName: sharedInfo.fromName || '',
          toSceneName: sharedInfo.toName || '',
          // ★Y-15：`movementMeta.participants`（含玩家）是唯一权威
          participants: participants.slice(),
          characterBeadIds: out.characterBeadIds.slice(),
          endedAt: new Date().toISOString(),
          // ★★P2-C（QIXI-20261021 · 行2）：从**出发锚**回填"上一颗对话珠"与情绪。
          //   · `lastDialogueBeadId` = 开程时由单读口取到并落 `metadata.departureAnchor` 的那颗对话珠；
          //     旧珠（P2-B 之前）无 departureAnchor ⇒ 退回 meta 既有键（仍 null，不编）。
          //   · `mood` 只取对话珠既有情绪字段（见 `composeDepartureAnchor`）；无 ⇒ null（不编）。
          lastDialogueBeadId: (meta.departureAnchor && meta.departureAnchor.lastDialogueBeadId)
            || meta.lastDialogueBeadId || null,
          // ★自愈时（ensure 不传 pending）**不得覆盖**上一次 handoff 里已存的末拍话：
          //   优先本次 stash 结果，其次共享珠上已有 handoff 的 pendingUtterance。
          pendingUtterance: pendingUtterance
            || (sharedInfo.metadata && sharedInfo.metadata.journeyHandoff
              && sharedInfo.metadata.journeyHandoff.pendingUtterance)
            || null,
          residualQi: (meta.finalResidualQi && typeof meta.finalResidualQi === 'object') ? meta.finalResidualQi : null,
          mood: (meta.departureAnchor && meta.departureAnchor.mood) || meta.mood || null,
          trigger
        };
        await chronicleService.update(out.sharedBeadId, { 'metadata.journeyHandoff': out.handoff });
        out.arrival = {
          sceneId: toScene,
          sceneName: sharedInfo.toName || '',
          fromSceneName: sharedInfo.fromName || '',
          toSceneName: sharedInfo.toName || '',
          sharedBeadId: out.sharedBeadId
        };
      } catch (err) {
        pushError('scene', out.sharedBeadId, 'journey-handoff', err);
      }
    }

    return out;
  }

  /**
   * ★★A-15（T-11+ · E-03/A-15 批 · G25B1 P3 残余）· **blocked 珠冷层失败的自愈补冷（幂等）**
   *
   * 病：B1 封珠时 `markCold` 失败 ⇒ 派生完整、`derivedSync.ok=true` ⇒ `ensureJourneyDerived`
   *   走 complete 早退、永不补冷；队列又排除 blocked ⇒ 该珠永久 hot（热召回里像普通移动珠）。
   * 修：complete 分支也调本函数——**仅** `metadata.consolidationBlocked===true` 时；
   *   · 先查三面珠里**未 cold** 的（`beadManifest.flesh.layerStatus !== 'cold'`），全 cold ⇒ **零写**；
   *   · 有 hot 才 `markCold`（同值 `$set` 幂等）；失败只 warn，**不重复 sync-fail、不阻塞**。
   * ★不重算 blocked 判据、不改传播（B1 语义零触碰）。
   * @returns {Promise<{attempted:boolean, marked:boolean, reason?:string, ids?:Array}>}
   */
  static async _ensureBlockedCold(bead, { sharedBeadId = null, characterBeadIds = [] } = {}) {
    const b = bead || {};
    const entryId = b.entryId;
    const meta = b.metadata || {};
    if (!entryId || meta.consolidationBlocked !== true) return { attempted: false, marked: false };
    const derivedSync = (meta.derivedSync && typeof meta.derivedSync === 'object') ? meta.derivedSync : {};
    const sharedId = sharedBeadId || meta.sharedMovementBeadId || derivedSync.sharedBeadId || null;
    const charIds = (Array.isArray(characterBeadIds) && characterBeadIds.length)
      ? characterBeadIds
      : (Array.isArray(derivedSync.characterBeadIds) ? derivedSync.characterBeadIds : []);
    const ids = [...new Set([entryId, sharedId, ...charIds].filter(Boolean).map(String))];
    try {
      const hot = await ChronicleV2.find({
        entryId: { $in: ids },
        'beadManifest.flesh.layerStatus': { $ne: 'cold' }
      }).select('entryId').lean();
      const hotIds = (Array.isArray(hot) ? hot : []).map(x => x && x.entryId).filter(Boolean);
      if (hotIds.length === 0) return { attempted: true, marked: false, reason: 'already-cold' };
      const ChronicleColdStorage = require('./ChronicleColdStorage');
      await ChronicleColdStorage.markCold(hotIds);
      return { attempted: true, marked: true, ids: hotIds };
    } catch (coldErr) {
      // ★只 warn：不写 `sync-fail`（A-15 明令不重复 sync-fail），也不阻塞调用方
      Logger.warn('[PlayerMovementBeadService] blocked 珠补冷失败（不阻塞自愈）:', coldErr.message);
      return { attempted: true, marked: false, error: coldErr };
    }
  }

  /**
   * ★★P2-B.1（P3 偏差 2）· **封珠可自愈**：玩家珠已 closed 但派生珠缺失 ⇒ 补派生
   *
   * 触发点：`advance` 命中已封珠 / `end` 重复调用 / `createCompanionMovement` 幂等命中已封珠。
   * 判据（先证明"齐了"再决定不动）：
   *   共享珠（确定性键）+ 玩家回链 + 共享珠 `journeyHandoff` + 每个同行 NPC 的角色珠都齐 ⇒ 零写入早退。
   * 未齐 ⇒ 调 `_writeJourneyDerived`（与封珠同一实现）；`derivedSync.errors` 去重 ⇒ 重复 sync-fail 不出现。
   * ★不重做 A-10 便签、不重做迁位（那是封珠主路径的事；自愈只补"派生珠欠账"）。
   *
   * @returns {Promise<{healed:boolean, complete:boolean, sharedBeadId?:String|null, characterBeadIds?:Array, errors?:Array}>} ★永不抛
   */
  static async ensureJourneyDerived(bead, { gameTime = null } = {}) {
    const b = bead || {};
    const entryId = b.entryId;
    if (!entryId) return { healed: false, complete: false };
    const saveId = b.saveId || '';
    const gameId = b.gameId || '';
    const mm = b.movementMeta || {};
    const meta = b.metadata || {};
    const toScene = String(mm.endScene || '');
    const npcIds = this._resolveCompanionCharacterIds(b);
    const prevDerived = meta.derivedSync || null;
    let shared = null;
    let chars = [];
    try {
      if (toScene && gameId && saveId) {
        shared = await ChronicleV2.findOne({
          gameId,
          saveId,
          ownerType: 'scene',
          ownerId: toScene,
          'metadata.sourceMovementBeadId': String(entryId)
        }).sort({ createdAt: -1, _id: -1 }).lean();
      }
      const q = ChronicleV2.find({
        saveId,
        ownerType: 'character',
        'metadata.sourceMovementBeadId': String(entryId)
      });
      chars = (q && typeof q.lean === 'function') ? await q.lean() : (await q) || [];
    } catch (_) {
      shared = null;
      chars = [];
    }
    const charsArr = Array.isArray(chars) ? chars : [];
    const charIds = new Set(charsArr.map(c => String(c && c.ownerId)));
    const charsOk = npcIds.every(id => charIds.has(String(id)));
    const complete = !!(shared && shared.entryId
      && meta.sharedMovementBeadId === shared.entryId
      && shared.metadata && shared.metadata.journeyHandoff
      && charsOk && charsArr.length >= npcIds.length);
    if (complete) {
      // ★A-15：派生完整也要补冷（封珠时冷层失败的补账；仅 blocked=true，且已 cold 零写）
      await this._ensureBlockedCold(b, {
        sharedBeadId: shared.entryId,
        characterBeadIds: charsArr.map(c => c.entryId)
      });
      return {
        healed: false,
        complete: true,
        sharedBeadId: shared.entryId,
        characterBeadIds: charsArr.map(c => c.entryId)
      };
    }
    const derived = await this._writeJourneyDerived({
      bead: b,
      gameTime,
      trigger: (meta.sealTrigger || 'heal'),
      previousErrors: Array.isArray(prevDerived && prevDerived.errors) ? prevDerived.errors : []
    });
    try {
      await chronicleService.update(entryId, {
        'metadata.derivedSync': {
          at: new Date().toISOString(),
          ok: derived.errors.length === 0,
          sharedBeadId: derived.sharedBeadId,
          characterBeadIds: derived.characterBeadIds.slice(),
          errors: derived.errors.map(e => ({ ownerType: e.ownerType, ownerId: e.ownerId, step: e.step, reason: e.reason }))
        }
      });
    } catch (_) { /* 标记失败不影响自愈本身 */ }
    // ★G2.5-B1（P1 B1-4 补边）/★A-15：自愈重建的派生面若属于变爻态 ⇒ 同批补冷（封珠时冷层失败/派生失败的补账）。
    //   只传播已封珠的 `metadata.consolidationBlocked`，不重算判据（B1-3）；幂等（已 cold 零写）。
    await this._ensureBlockedCold(b, {
      sharedBeadId: derived.sharedBeadId,
      characterBeadIds: derived.characterBeadIds || []
    });
    // ★B2甲：自愈**不重建** witness（避免 sealedAt 漂移/消费标记被重置），只把缺失的回链补上。
    if (meta.yaoWitness && derived.sharedBeadId && !meta.yaoWitness.sharedMovementBeadId) {
      try {
        await chronicleService.update(entryId, { 'metadata.yaoWitness.sharedMovementBeadId': derived.sharedBeadId });
      } catch (_) { /* 回链失败不阻塞自愈 */ }
    }
    return {
      healed: true,
      complete: derived.errors.length === 0,
      sharedBeadId: derived.sharedBeadId,
      characterBeadIds: derived.characterBeadIds,
      errors: derived.errors
    };
  }

  /** A0 派生失败留痕（`movement-recon.log` 的 `sync-fail` 事件 + Logger） */
  static _sealSyncFail(ownerType, ownerId, err, playerBeadId) {
    const reason = `${(err && err.name) || 'Error'}: ${(err && err.message) || String(err)}`;
    try {
      const recon = require('../utils/movementReconLogger').recon;
      if (typeof recon === 'function') {
        recon('sync-fail', {
          ownerType: ownerType || '-',
          ownerId: ownerId || '-',
          原因: reason,
          玩家珠: playerBeadId || '-'
        });
      }
    } catch (_) { /* 埋点失败静默：日志不是业务 */ }
    // ★编程错（Ref/Type/Syntax）与"写库失败"分得开：前者是本仓明令"不许当降级静默跳过"的接线错
    //   （照 `_migratePositionOnArrival` 同一分类）；两者都**不**让封珠失败（失败隔离是主语义）。
    let programming = false;
    try { programming = require('./characterPositionAuthority').isProgrammingError(err); }
    catch (_) { programming = ['ReferenceError', 'TypeError', 'SyntaxError'].includes(err && err.name); }
    if (programming) {
      Logger.error(`[PlayerMovementBeadService] A0 派生珠★接线错（不当降级·封珠已成立）ownerType=${ownerType || '-'} ownerId=${ownerId || '-'} 玩家珠=${playerBeadId || '-'} 因=${reason}`);
    } else {
      Logger.warn(`[PlayerMovementBeadService] A0 派生珠失败（不阻塞封珠）ownerType=${ownerType || '-'} ownerId=${ownerId || '-'} 玩家珠=${playerBeadId || '-'} 因=${reason}`);
    }
  }

  /**
   * ★P2-C（QIXI-20261021 · P1 行3/Y-16）· 出发锚**落库成形**（服务层唯一构造）
   *
   * 入参 = 路由从 `DialogueBeadService.getDepartureAnchor` 单读口取到的一次性快照；
   * 本函数只补齐/校验（toScene/endScene = 本程终点、actualDestination 缺省=终点、at）。
   * ★无 `fromScene` 或无 `lastDialogueBeadId` ⇒ 返回 null（**无锚不编**；调用方不写该键）。
   * ★形状落 `metadata.*`（Mixed），**不进** `movementMeta` strict 子 schema（K-8）。
   */
  static _composeDepartureAnchor({ departureAnchor = null, toScene = null, gameTime = null } = {}) {
    const da = departureAnchor;
    if (!da || typeof da !== 'object') return null;
    const fromScene = String(da.fromScene || '');
    const lastDialogueBeadId = da.lastDialogueBeadId ? String(da.lastDialogueBeadId) : null;
    if (!fromScene || !lastDialogueBeadId) return null;
    const target = String(toScene || da.toScene || da.endScene || '');
    const normalizeParticipants = (list) => (Array.isArray(list) ? list : [])
      .map(p => ({ id: String((p && p.id) || ''), name: String((p && p.name) || '') }))
      .filter(p => p.id);
    return {
      fromScene,
      fromSceneName: String(da.fromSceneName || ''),
      toScene: target || null,
      endScene: target || null,
      participants: normalizeParticipants(da.participants),
      lastDialogueBeadId,
      lastDialogueSummary: String(da.lastDialogueSummary || '').replace(/\s*\n+\s*/g, ' ').slice(0, 120),
      pendingDestination: (da.pendingDestination && typeof da.pendingDestination === 'object') ? da.pendingDestination : null,
      actualDestination: da.actualDestination || target || null,
      mood: da.mood || null,
      gameTime: gameTime || da.gameTime || null,
      at: new Date().toISOString()
    };
  }

  /**
   * ★A0 · 共享珠（`ownerType='scene'` / `ownerId=endScene`）的唯一落库实现
   *
   * 为什么仍是 `MovementBeadEngine.recordMovement`（不新造第二套写者）：
   *   共享珠与玩家珠/角色珠**同一形状**（eventType='move' / beadType='movement' / movementMeta）
   *   ⇒ 走同一个引擎、同一张表、同一个凝练/召回链；只是 owner 换成"这一程的终点场景"。
   *
   * 为什么落库后再 `chronicleService.update` 补三样：
   *   `recordMovement` 的 summary/`movementMeta.breathCount` 是按"单主体 + 引擎估算息数"算的，
   *   而共享珠要求 `movementMeta` **逐字复制玩家珠**（segments/participants/breathCount/start/end/pathHexagram）
   *   与 `summary='一行人从 A 来到 B'`——后者不是引擎该知道的叙事口径 ⇒ 在服务层补，
   *   引擎保持"一个写者、一个形态"。
   *
   * @returns {Promise<{entryId:String, summary:String, fromName:String, toName:String}>}
   * @throws 共享珠落库失败（由 `_sealMovementBead` 捕获并记 `sync-fail`）
   */
  static async _ensureSharedMovementBead({ bead, fromScene, toScene, segments, participants, gameTime, trigger, consolidationBlocked = false }) {
    const gameId = bead.gameId;
    const saveId = bead.saveId;
    const playerBeadId = bead.entryId;
    const mm = bead.movementMeta || {};
    // ★Y-13 幂等键：`{gameId,saveId,ownerType,ownerId,'metadata.sourceMovementBeadId'}`
    let shared = await ChronicleV2.findOne({
      gameId,
      saveId,
      ownerType: 'scene',
      ownerId: toScene,
      'metadata.sourceMovementBeadId': String(playerBeadId)
    }).sort({ createdAt: -1, _id: -1 }).lean();
    if (!shared) {
      const created = await MovementBeadEngine.recordMovement({
        fromScene,
        toScene,
        entities: participants.map(id => ({ id })),
        gameId,
        saveId,
        gameTime,
        playerId: null,
        segments,
        isCondensed: false,
        ownerType: 'scene',
        ownerId: toScene,
        clientRequestId: null
      });
      shared = created || {};
    }
    if (!shared || !shared.entryId) throw new Error('共享珠未落库（entryId 空）');
    const fromName = await SceneNameResolver.resolve(gameId, fromScene);
    const toName = await SceneNameResolver.resolve(gameId, toScene);
    const breathCount = Math.min(Math.max(Number(mm.breathCount) || segments.length || 1, 1), 9);
    const movementMeta = {
      maxBreaths: Math.min(Math.max(Number(mm.maxBreaths) || breathCount, breathCount, 1), 9),
      breathCount,
      startScene: fromScene,
      endScene: toScene,
      pathHexagram: mm.pathHexagram || '',
      // ★象态：共享珠是"一行人真的走完了"的一场流动路（凝缩态根本不建玩家珠 ⇒ 走不到这里）
      isCondensed: false,
      isIncomplete: !!mm.isIncomplete,
      participants,
      segments
    };
    const summary = `一行人从 ${fromName} 来到 ${toName}`;
    const metadata = {
      ...(shared.metadata || {}),
      sharedMovement: true,
      // ★P2-B.1（P3 偏差 5）：共享珠**自描述 + 回链**（读侧不必经 handoff 才能反查）
      //   · `sharedMovementBeadId` = 自指（"三面珠都带自己的 id"字面成立）；
      //   · `playerMovementBeadId` = 本程玩家珠（与 `sourceMovementBeadId` 同值，语义更直白）。
      //   仍是 `metadata`（Mixed）⇒ 不加 strict `movementMeta` 新键、不动 schema。
      sharedMovementBeadId: shared.entryId,
      playerMovementBeadId: String(playerBeadId),
      sourceMovementBeadId: String(playerBeadId),
      // ★★G2.5-B1（P1 §一 B1-5）：变爻态传播（只在 true 时写键；缺省不造键）
      //   C1 的 `consolidateScene` 场景分支据此跳过凝练；B1-7 队列据此防重。
      ...(consolidationBlocked ? { consolidationBlocked: true } : {})
    };
    await chronicleService.update(shared.entryId, {
      summary,
      flesh: segments.map(s => (s && s.text) || '').join('\n'),
      content: { type: 'movement', segments },
      movementMeta,
      metadata
    });
    void trigger;
    return { entryId: shared.entryId, summary, fromName, toName, metadata };
  }

  /** ★A0 · 角色锚（与对话角色珠同形：characterId/characterName/hexagram/hexagramName）——失败不阻塞 */
  static async _resolveCharacterAnchor(characterId) {
    const cid = String(characterId || '');
    try {
      const doc = await Character.findById(cid).lean();
      const hex = (doc && doc.congenital && doc.congenital.hexagram) || {};
      const withOp = doc ? withDerivedObservationProtocol(doc) : null;
      return {
        characterId: cid,
        characterName: (doc && (doc.name || doc.characterName)) || '',
        hexagram: hex.upperTrigram || '',
        hexagramName: hex.name || '',
        // ★#34：有角色文档时带观法（D5 读时派生）；无则留空
        observationProtocol: withOp?.observationProtocol || undefined
      };
    } catch (err) {
      Logger.warn(`[PlayerMovementBeadService] 角色锚读取失败（角色珠仍写·锚留空）角色=${cid}:`, err.message);
      return { characterId: cid, characterName: '' };
    }
  }


  /**
   * ★★P2-b · `/open` **幂等命中**时的回包（读既有珠，**不重新生成、不推进**）
   *
   * 做了什么：把"库里那颗已经落下的开放珠"投影成与正常开程**同形**的回包
   *   （`segment` / `checkpoint` / `beat` / `breathCount` / `progress`）。
   *
   * ## 为什么需要它（而不是照旧 `{...existing, idempotentHit:true}`）
   * 开程从"1 息"变成"一拍 2 息"之后，旧写法会让幂等重投拿到一颗 `segment` 为 **undefined**
   * 的珠 —— 路由层 `buildInteractivePayload` 只能回落到 `segments[0]`（= 第 1 息**安检**）
   * ⇒ 重投那一次首屏**又变空白**（正常那次有 AI 正文）。同一件事（开程）在两条路径上
   * 呈现不同内容，正是"自报不算数"要抓的那种静默不一致。
   *
   * ## 为什么不重新跑 `_resolveBeatRange` 去"算"这一拍
   * 那会让"本拍是哪几息"在**读侧**再判一次（判例㉑）。本函数只读两件**已落库的事实**：
   *   ① `metadata.lastBeat`（写入口落的读数：本拍是哪几息、合并过没有）；
   *   ② `movementMeta.segments[]`（真正的正文）。
   * 旧珠没有 `lastBeat`（本批之前落的）⇒ 退回"末息一息"（`merged:false`），**不按奇偶反推**。
   *
   * ## 旧珠 / 非本通道珠的兜底（都要能读，不许崩）
   * · 开程 1 息的旧珠：`lastBeat` 缺失 ⇒ `beat=[1]`、`checkpoint=null`、`segment=末息(1)`。
   *   ★前端 P2-C 会把这条安检正文抑制成空 —— 那是旧珠的**已知形态**（要看到 AI 正文就点继续，
   *   `advance` 会从第 2 息接着推），不是崩溃。
   * · 同一 `clientRequestId` 落在 `/invite` 的一次生成珠上（回落路径）：那类珠**没有**
   *   `metadata.movementPhase` ⇒ **原样早退**（与改前逐字同形，本批不重新解释它的形状）。
   *
   * @param {Object|null} bead - 幂等命中读到的既有珠（lean 对象）
   * @returns {Object} 与 `openMovementBead` 同形的回包（附 `idempotentHit:true`）
   */
  static _openIdempotentView(bead) {
    const meta = (bead && bead.metadata) || {};
    const mm = (bead && bead.movementMeta) || {};
    // ★非本通道的珠（无 `movementPhase`）：逐字保留改前行为
    if (!meta.movementPhase) {
      return { ...bead, idempotentHit: true };
    }
    const segs = (Array.isArray(mm.segments) ? mm.segments : [])
      .slice()
      .sort((a, b) => Number(a.breathIndex) - Number(b.breathIndex));
    const last = segs.length ? segs[segs.length - 1] : null;
    const lastBeat = (meta.lastBeat && Array.isArray(meta.lastBeat.breathIndexes))
      ? meta.lastBeat
      : null;
    // ★只认库里真有的息号（幂等键被复用到另一颗珠上时，`lastBeat` 可能指向不存在的段）
    const beatIndexes = lastBeat
      ? lastBeat.breathIndexes
        .map(i => Number(i))
        .filter(i => segs.some(s => Number(s.breathIndex) === i))
      : (last ? [Number(last.breathIndex)] : []);
    const merged = beatIndexes.length === 2;
    const checkpoint = merged
      ? (segs.find(s => Number(s.breathIndex) === beatIndexes[0]) || null)
      : null;
    const open = meta.movementPhase === this.MOVEMENT_BEAD_PHASE.OPEN;
    const maxBreaths = Math.min(Math.max(1, Number(mm.maxBreaths) || 1), MAX_BREATHS);
    const count = Number.isFinite(Number(mm.breathCount))
      ? Number(mm.breathCount)
      : segs.length;
    // ★进度按**末息**现算（与 `advanceMovementBead` 回包同口径：同源 `computeProgress` +
    //   同一份落库的 `movementRoute.totalTimeCost`，不另查场景表）
    const totalTimeCost = (meta.movementRoute && meta.movementRoute.totalTimeCost) ?? null;
    const progress = BreathController.computeProgress({
      breathIndex: Math.max(1, count),
      totalBreaths: maxBreaths,
      totalTimeCost,
      extendable: this.ADVANCE_POLICY.EXTEND_BEYOND_MAX_BREATHS,
      ceiling: this.ADVANCE_POLICY.EXTEND_BEYOND_MAX_BREATHS ? MAX_BREATHS : null
    });
    return {
      ...bead,
      metadata: meta,
      idempotentHit: true,
      // ★相位/能否结束都读**库里的事实**（不用默认值）：重投可能发生在这一程已封之后，
      //   此时必须如实回 `closed/canEnd:false`，否则前端会以为还能继续点。
      movementPhase: meta.movementPhase,
      canEnd: open,
      maxBreaths,
      breathCount: count,
      nextBreathIndex: count + 1,
      progress,
      // ★本拍末息 = 玩家该看到的那一段（开程正常路径 = 第 2 息 AI 回应）
      segment: last,
      segments: beatIndexes.map(i => segs.find(s => Number(s.breathIndex) === i)).filter(Boolean),
      checkpoint,
      beat: { merged, breathIndexes: beatIndexes }
    };
  }

  /**
   * ★★E-03乙（T-11+ · Y-E2 定音「乙先行」）· **本档在途玩家移动珠**（只读单口）
   *
   * 不变量：**一档最多一程在途**。`/open` 创建前查它；`GET /active` 续程读口也用它。
   * · 只认玩家面 + `layer:1` + `metadata.movementPhase='open'`（A0 共享/角色珠不参与）；
   * · 按 createdAt 倒序取最新一颗（重叠脏数据时以最新为准，不批量改旧珠）；
   * · 只读：不写库、不封旧珠、不迁位、不推进时间。
   * @returns {Promise<Object|null>} 玩家 open 珠（lean）或 null
   */
  static async findOpenPlayerMovementBead({ gameId, saveId } = {}) {
    if (!gameId || !saveId) return null;
    try {
      return await ChronicleV2.findOne({
        gameId,
        saveId,
        ownerType: 'player',
        layer: 1,
        beadType: 'movement',
        'metadata.movementPhase': this.MOVEMENT_BEAD_PHASE.OPEN
      }).sort({ createdAt: -1, _id: -1 }).lean();
    } catch (err) {
      Logger.warn('[PlayerMovementBeadService] 在途移动珠读取失败（视为无）:', err.message);
      return null;
    }
  }

  /**
   * ★★E-03乙 · **续程视图**（只读；供 `GET /active` 复用现有 interactive 形状 + 前端进模式所需上下文）
   *
   * 不写库：角色/场景展示名只读解析（失败回「某处/彼处」），同行者 id 复用 Y-15 唯一判据。
   * @returns {Promise<Object|null>} `{entryId, characterId, companionName, from/toSceneId+Name, breathCount, maxBreaths, movementPhase, canResume:true}`
   */
  static async buildResumeView(bead) {
    const b = bead || {};
    if (!b.entryId) return null;
    const mm = b.movementMeta || {};
    const gameId = b.gameId || '';
    let characterId = '';
    let companionName = '';
    try {
      const ids = this._resolveCompanionCharacterIds(b);
      characterId = ids[0] || '';
      if (characterId) {
        const c = await Character.findById(characterId).lean();
        companionName = (c && (c.name || c.characterName)) || '';
      }
    } catch (err) {
      Logger.warn('[PlayerMovementBeadService] 续程同行者解析失败（留空·不编名）:', err.message);
    }
    const resolveName = async (sceneId, fallback) => {
      const sid = String(sceneId || '');
      if (!sid) return fallback;
      try {
        const name = await SceneNameResolver.resolve(gameId, sid);
        return (name && name !== '某处') ? name : fallback;
      } catch (_) { return fallback; }
    };
    return {
      entryId: b.entryId,
      characterId,
      companionName,
      fromSceneId: String(mm.startScene || ''),
      fromSceneName: await resolveName(mm.startScene, '某处'),
      toSceneId: String(mm.endScene || ''),
      toSceneName: await resolveName(mm.endScene, '彼处'),
      breathCount: Number(mm.breathCount) || 0,
      maxBreaths: Number(mm.maxBreaths) || 0,
      movementPhase: (b.metadata && b.metadata.movementPhase) || null,
      canResume: true
    };
  }

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-1 · **开放珠**（交互通道的入口）
   *
   * 做了什么：像 `createCompanionMovement` 一样判象态/算息数/求卦/落珠，但落的是**一拍**
   *   （★P2-b 起：第 1 息 = 安检点·启程/纳象 + 第 2 息 = 生成点·AI 正文），
   *   并把珠标成"开放中"（`metadata.movementPhase='open'`）。
   *   之后每一次 `POST /advance` 再产**一拍** —— 玩家因此有了"停下来说话"的位置。
   * ★本批追加：落珠后**在出发场景建立同行 NPC 的位移**（`_establishNpcFollowOnOpen`）——
   *   "边走边聊"的前提是她真的在走；只写 NPC 一格，玩家位置仍由 §十九 管（`/open` 不迁）。
   *
   * ★为什么**新建**这个入口而不是给 `createCompanionMovement` 加开关：
   *   施工令 §十八「新增通道，**不替换**既有 `/invite` 的一次生成路径」——
   *   一次生成是"点了就走"的正确形态（一轮 N 息、成本可算、无需前端等待循环），
   *   它不该因为交互通道上线而变慢/变复杂。★被放弃的方案：在 `createCompanionMovement`
   *   里加 `interactive:true` 分支 —— 那会让"一次生成"与"开放珠"两条语义挤进同一函数，
   *   读代码的人必须记住"这个 false 分支会不会跑循环"（而这两条路的**返回形状**也不同：
   *   一次生成返回完整 segments，开放珠返回"本拍"的那一两段）。
   *
   * ★为什么**不复用** `createCompanionMovement` 的幂等/凝缩/落库那三段：它们的语义不同——
   *   · 凝缩态（同卦）：没有多息可交互 ⇒ 本函数**拒建**并把 `condensed` 交给调用方
   *     （让前端回落到 `/invite` 的一次生成）。★被放弃的方案：在 open 里再抄一遍
   *     `appendCondensedMoveToSceneBead` 的分叉 —— 那会让"凝缩不建珠"有两处实现。
   *   · 落库：仍走**同一个** `MovementBeadEngine.recordMovement`（唯一写入口，不另造）。
   *
   * @returns {Promise<Object>} `{...bead, movementPhase:'open', canEnd:true, nextBreathIndex,
   *   breathCount, maxBreaths, segment, segments, checkpoint, beat, progress}`
   *   —— ★与 `advanceMovementBead` 的回包**同形**（本拍末息/本拍安检/本拍范围）。
   */
  static async openMovementBead({
    gameId, saveId, playerId, characterId, fromScene, toScene, gameTime,
    generateFn = null, narrativeContext = null, securityContext = null,
    extraParticipants = [], clientRequestId = null,
    // ★P2-C（行3/Y-16）：出发锚（路由从 `DialogueBeadService.getDepartureAnchor` 单读口取一次后下传）
    departureAnchor = null
  }) {
    if (!gameId || !saveId || !fromScene || !toScene) {
      throw this._movementError(
        'MOVEMENT_BAD_PARAMS',
        '[PlayerMovementBeadService.openMovementBead] 缺少必要参数',
        400
      );
    }

    // ★请求级幂等：与 `createCompanionMovement` **同一张唯一索引**
    //   （`{saveId, clientRequestId}` partial unique）。开放珠是"玩家点出发"的产物，
    //   连点/网络重试同样会造出两颗开放珠 ⇒ 同一把锁。★不抽公共函数：
    //   两处的"命中后怎么记录/记什么 probe"不同，抽出来反而要传 4 个回调。
    // ★P2-b：命中后**不重新生成**（AI 一次都不调），回包从珠上取回"本拍"——
    //   幂等重投因此不会把开程从 2 息变成 4 息（锚 O5 钉的就是这条）。
    if (clientRequestId) {
      const existing = await ChronicleV2.findOne({ saveId, clientRequestId }).lean();
      if (existing) {
        Logger.info(`[PlayerMovementBeadService] 开放珠幂等命中（早退）：entryId=${existing.entryId} req=${clientRequestId}`);
        return this._openIdempotentView(existing);
      }
    }

    const entities = [{ id: playerId }, { id: characterId }, ...extraParticipants]
      .filter(e => e && e.id)
      .map(e => ({ id: e.id }));

    // 象态判定（判据唯一：`MovementBeadEngine.deriveMovementState`·元册 21 §2.1）
    const movementState = await MovementBeadEngine.deriveMovementState({ fromScene, toScene, gameId });
    if (movementState.state === 'condensed') {
      // ★拒建（不兜底）：凝缩态「不承载叙事」（元册 21:130-132）⇒ 没有"逐息交互"这件事。
      //   回包里带 `condensed/movementState`，让调用方能**判**并回落到 `/invite`。
      const err = this._movementError(
        'MOVEMENT_CONDENSED',
        '此程为凝缩态（出发卦 == 抵达卦），不建珠、无多息可交互；请走既有 /invite 一次生成路径',
        409
      );
      err.condensed = true;
      err.movementState = movementState;
      throw err;
    }

    // 息数：BreathController 为唯一权威（与 `buildMovementMeta` 同口径，九息封顶在基座）
    // ★SM-8（TD-20261116-SM8·调用点预解析注入）：跨区域判据喂 parentRef（治错位档前缀假话）
    const [fromParent, toParent] = await Promise.all([
      SceneTopologyService.getParentRefOf(gameId, fromScene),
      SceneTopologyService.getParentRefOf(gameId, toScene)
    ]);
    const complexityBonus = BreathController.calculateComplexity({ entities, fromScene, toScene, gameId, fromParent, toParent });
    const breathCalc = BreathController.calculateDynamicBreath({ baseBreaths: 3, yaoTriggerCount: 0, complexityBonus });
    const maxBreaths = Math.min(breathCalc.maxBreaths, MAX_BREATHS);

    const pathHexagramData = await SceneTopologyService.getPathHexagram(fromScene, toScene, gameId);
    const pathHexagram = pathHexagramData.combinedHexagram
      || pathHexagramData.sequence?.[0]?.hexagram?.name
      || '';
    const securityCtx = securityContext
      || await this.gatherSecurityContext({ gameId, saveId, characterId, pathHexagram, gameTime });

    // ★★乙-2 位置算法的**数据源**：`getPath` 的 `totalTimeCost`（施工令 §17.5/§17.6「现成数据」）。
    //   为什么在**开放时算一次**并记进 metadata：推进一息要算"走到几成"，而 `getPath` 会
    //   查整张场景表（Dijkstra + 全表预取）；一息一请求之后，每推进一息查一次等于
    //   一次五息的路要查 5 次全表。★被放弃的方案：每次 advance 现算 ——
    //   好处是"路径数据变了会跟着变"（但一条路的 `timeCost` 在一次移动内本就不会变）；
    //   代价是 5 次全表扫。⇒ 开放时定一次，随珠落 metadata（可追溯、可反核）。
    let routeInfo = { totalTimeCost: null, pathNodeCount: null };
    try {
      // ★TD-20261027-D4-P0：`totalTimeCost` 改吃域型耗时（与 `/move` 同一函数）；
      //   `pathNodeCount` 仍来自 `getPath`（路径本身不动）；域型取不到 ⇒ 回落 getPath 旧值。
      //   回滚：SCENE_DOMAIN_TIME=0 ⇒ config.features.sceneDomainTime=false ⇒ 走旧逻辑。
      const _cfg = require('../config');
      if (_cfg.features && _cfg.features.sceneDomainTime) {
        const domainCost = await SceneTopologyService.resolveMoveCost(fromScene, toScene, { gameId });
        // ★P3 修：`Number(null)===0` 会把"取不到"静默当 0 并绕过 getPath 回落（A-9/A-10）
        if (domainCost !== null && domainCost !== undefined && Number.isFinite(Number(domainCost))) {
          routeInfo.totalTimeCost = Number(domainCost);
        }
      }
      const pathResult = await SceneTopologyService.getPath(fromScene, toScene, { maxDepth: 3, gameId });
      if (pathResult) {
        if (routeInfo.totalTimeCost === null && Number.isFinite(Number(pathResult.totalTimeCost))) {
          routeInfo.totalTimeCost = Number(pathResult.totalTimeCost);
        }
        routeInfo.pathNodeCount = Array.isArray(pathResult.path) ? pathResult.path.length : null;
      }
    } catch (e) {
      // ★不硬判（判例㉖）：拿不到全长 ⇒ `[此刻]` 少"全程约 N 辰"这一格，其余照旧生成。
      Logger.warn('[PlayerMovementBeadService] 路径全长读取失败（[此刻] 少一格·不影响生成）:', e.message);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ★★P2-b（开程即一拍）· 开程落 **一拍** = 第 1 息（规则安检·启程/纳象）+ 第 2 息（AI 生成）
    //
    // ## 为什么（雷 2026-10-19 的定音）
    //   「★**初息（`/open` 首拍）没有 AI 正文；这个可以按照你的思路来做**。」
    //   P2-C 让奇数息审计不上屏之后，只落首息的开程 ⇒ 首屏正文**是空的**：
    //   玩家点「出发」看到一片空白，要再点一次「继续」才见到 AI。那正是"拍断了"的另一种形态
    //   （只不过断在入口）。合并一拍之后：**点出发 = 收到一次 AI 回应**，首屏有内容。
    //
    // ## 为什么这里**没有**"开程要不要合并"的判据
    //   判据只此一处：调 `_resolveBeatRange()`（`advanceMovementBead` 也调它）。
    //   ⇒ 开程与推进共用同一份"一拍几息"的答案，连 9 息硬顶/两个开关也一起吃
    //   （判例㉑：同一决定不许两处判据）。★被放弃的方案：在 open 再写一份 `willMerge`。
    //
    // ## 为什么开程恒 2 息（不是"有时 1 息"）
    //   开程恒从第 1 息（奇数）起拍；合并的第二个条件 `1+1 <= phaseCeiling` 在本服务恒成立：
    //   · `EXTEND_BEYOND_MAX_BREATHS=true`（默认）⇒ `phaseCeiling = MAX_BREATHS = 9`；
    //   · 关掉（到预估就封）⇒ `phaseCeiling = maxBreaths`，而本入口的 `maxBreaths` 下界是 5
    //     （`baseBreaths:3` + 玩家/同行两名实体 = 复杂度 ≥2）。
    //   ⇒ 只有"把 `BEAT_MERGE_ENABLED` 关掉"才会回到"开程 1 息"（甲形状回退面）。
    //
    // ## 9 息闸怎么算
    //   开程就落 2 息 ⇒ `movementMeta.breathCount = 2`，**剩 7 息**；
    //   之后每一次 `/advance` 由 `_breathGate()` 按"珠里已有几息"判（本批未改那道闸）。
    // ══════════════════════════════════════════════════════════════════════════
    const beatRange = this._resolveBeatRange({ nextBreathIndex: 1, maxBreaths });
    const beatBreathIndexes = beatRange.breathIndexes;
    const beatOut = await this._buildBeat({
      breathIndexes: beatBreathIndexes,
      generationIndex: beatRange.generationIndex,
      totalBreaths: maxBreaths,
      phaseCeiling: beatRange.phaseCeiling,
      extendBeyondEstimate: beatRange.extendBeyondEstimate,
      totalTimeCost: routeInfo.totalTimeCost,
      fromScene,
      toScene,
      pathHexagram,
      gameId,
      // 第 1 息是奇数息（安检）⇒ 不调它；第 2 息（偶数）才真用 —— 判据在 `_buildBeat` 里，
      // 本函数不判"哪一息调 AI"（同一个决定不许两处）。
      generateFn,
      narrativeContext,
      entities,
      securityCtx,
      residualQi: { tension: 0, elementalTone: '', elementalToneElement: '', mutationTriggered: false },
      history: [],
      playerInput: null,
      canEnd: true
    });
    const newSegments = beatOut.segments;
    const newSecurity = beatOut.security;
    const lastBreathIndex = beatRange.lastBreathIndex;
    const lastSegment = newSegments[newSegments.length - 1];
    const lastProgress = beatOut.progress[beatOut.progress.length - 1];
    // ★"本拍合并了没有"是**实产数据**的读数（本拍真的落了两段），不是第二份判据
    const merged = newSegments.length === 2;

    const bead = await MovementBeadEngine.recordMovement({
      fromScene,
      toScene,
      entities,
      gameId,
      saveId,
      gameTime,
      playerId,
      segments: newSegments,
      isCondensed: false,
      movementState,
      ownerType: 'player',
      ownerId: playerId,
      clientRequestId
    });

    if (bead?.idempotentHit) {
      Logger.info(`[PlayerMovementBeadService] 开放珠幂等命中（并发索引）：entryId=${bead.entryId} req=${clientRequestId}`);
      // ★P2-b：并发命中与"早退命中"**走同一个投影**（`_openIdempotentView`）——
      //   否则同一次重投在两条路径上会呈现不同内容（早退有 AI 正文、并发命中回落成安检息）。
      return this._openIdempotentView(bead);
    }

    // ★metadata 是 Mixed ⇒ 可直接写（施工令 §十八）；`movementPhase` 只从
    //   `MOVEMENT_BEAD_PHASE` 取，避免 Mixed 无校验地带出现手写字符串。
    // ★P2-b：`breathSecurity` 现在收**本拍全部安检息**（开程一拍 = 第 1 息的纳象一条；
    //   第 2 息是生成点，没有安检记录）。形状仍是数组 —— `/advance` 也是数组，读侧不必改。
    const metadata = {
      companionMovement: true,
      // ★`interactive:true` 让下游（观测台/地图窗/凝缩）**能分辨**这颗珠是"边走边聊"产出的：
      //   它可能在被读到的那一刻仍是 open（还没走完），与"一次生成"的完整珠不同形。
      interactive: true,
      movementPhase: this.MOVEMENT_BEAD_PHASE.OPEN,
      initialHexagram: newSecurity[0]?.initialHexagram || '',
      resonance: newSecurity[0]?.resonance || [],
      breathSecurity: newSecurity,
      // ★P2-b：余气取**本拍末息**闭合后的那一份（开程 = 第 2 息之后；
      //   改前是第 1 息之后）—— `advance` 下一次推进读它续气，若仍写首息那份，
      //   合并拍第 2 息留下的话语气氛会在下一次推进时**丢掉一息**。
      finalResidualQi: beatOut.residualQi,
      // ★P2-b：**本拍是哪几息**（读数，不是判据）。写它的理由只有一个：
      //   幂等重投（同 `clientRequestId`）时**不重新生成**，回包要从珠上取回"这一拍"，
      //   而"合并过没有"不能靠读侧按奇偶**反推**（那会变成合并语义的第二份实现）。
      //   ★载体是 `metadata`（Mixed）；`movementMeta` 是 strict 子 schema，未声明键会被静默剥掉。
      lastBeat: { breathIndexes: beatBreathIndexes.slice(), merged },
      // ★同行 NPC 的显式落点：advance 时**不必**从 participants 里猜"哪个不是玩家"
      //   （玩家 id 可能与某个 NPC id 撞？不会；但"猜"出来的口径就是第二份权威）。
      companionCharacterId: characterId || null,
      // ★乙-2 的位置数据（开放时定一次·见上方注释）
      movementRoute: routeInfo
    };
    // ★P2-C（行3/Y-16）：出发锚落 `metadata.departureAnchor`（Mixed）；无锚 ⇒ **不写该键**（不编）。
    const anchor = this._composeDepartureAnchor({ departureAnchor, toScene, gameTime });
    if (anchor) metadata.departureAnchor = anchor;
    if (bead?.entryId) {
      await chronicleService.update(bead.entryId, { metadata });
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ★★D 批 B-1/B-2 · S-开程 + S-每息（开程那一拍）——⑤叙事账本
    //   · **只在此处**（真正新建成功点）建程：上方两处幂等早退（`_openIdempotentView` /
    //     `bead.idempotentHit`）已 return ⇒ 重投不会重复建程（R-2）。
    //   · 开程一拍 = 1~2 息：必须同批补 beats（否则 E2 的 beats.length===actualBreaths 必红）。
    //   · 账本失败不阻断开程（旁路账本，与 trail 同纪律）。
    // ══════════════════════════════════════════════════════════════════════════
    if (bead?.entryId && saveId) {
      try {
        await NarrativeLedger.startJourney({
          saveId,
          journey: {
            journeyId: bead.entryId, ownerType: 'player', ownerId: playerId,
            fromScene, toScene, plannedBreaths: maxBreaths, pathHexagram,
            startedAtChen: NarrativeLedger.chenOfOrNull(gameTime),
            status: 'open', trigger: 'open'
          }
        });
        await NarrativeLedger.appendBeats({
          saveId, journeyId: bead.entryId, beats: NarrativeLedger.buildBeats(newSegments)
        });
      } catch (e) {
        Logger.warn('[PlayerMovementBeadService] S-开程 账本写入失败（不阻断开程）:', e.message);
      }
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ★★P3 反核缺口补法①：**在出发场景替她把随行立起来**（`/open` 后她不留在原地）
    //
    // 做了什么：只写 NPC 那一格（`characterId` + `npcLocation = fromScene`）并续期互动辰；
    //   **不写玩家位置**（§十九：`/open` 不迁玩家）。
    // 为什么在这里：珠子已落库（`recordMovement`）且 metadata 已写（`companionCharacterId` 已存），
    //   此刻"她跟谁走、从哪走"两件事都已是**库里的事实**，不再依赖路由传参。
    // 为什么失败不拦路：位置是副作用，珠子是事实（详见 `_establishNpcFollowOnOpen` 的失败语义）。
    // ★为什么放在 metadata 写之后：`_resolveCompanionCharacterId` 的取数口要读
    //   `metadata.companionCharacterId`——先落 metadata，抵达/后续读侧才能从同一处取到"她是谁"。
    // ★幂等（`clientRequestId` 命中）时**不写**：那次请求的语义是"没有产生任何副作用"，
    //   与 `/invite` 的 `deduped` 分支同口径；首次请求已把随行立好。
    // ══════════════════════════════════════════════════════════════════════════
    const npcFollow = await this._establishNpcFollowOnOpen({
      saveId,
      entryId: bead?.entryId || null,
      characterId,
      location: fromScene,
      gameTime
    });

    try {
      const { probe } = require('../utils/probeLogger');
      // ★P2-C：首息就是安检（纳象）⇒ 它的结论必须**在开放那一笔**就留下侦察读数
      //   （否则"这一程纳了哪几颗共振珠"只在珠子的 metadata 里，排查要另开查询）。
      // ★P2-b：开程也是**一拍**（1+2）⇒ 这一行必须能读出"这一拍到底产了几息、合并了没有"，
      //   否则真机上"首屏有正文/没正文"只能靠猜。`拍=`/`合并=`/`息=` 与 `playermove-advance`
      //   的 `拍=`/`合并=`/`息=` **同名同义**（实测时两行可以直接对账）。
      probe('playermove-open', `开放珠=${bead?.entryId || '-'} 档=${String(saveId || '').slice(-8)} 路线=${fromScene}→${toScene} 估算息=${maxBreaths} 开程拍=${beatBreathIndexes.join('+')} 息=${lastBreathIndex}/${maxBreaths} 合并=${merged ? '是' : '否'} 全长=${routeInfo.totalTimeCost ?? '-'} 位置=${lastProgress.positionText} 卦=${pathHexagram || '-'} npc=${characterId || '-'} 随行=${npcFollow.established ? '已立' : `未立(${npcFollow.reason || '未知'})`} 安检=${this._formatSecurityProbe(newSecurity[0]) || '-'}`);
      // ★★P2-b：**开程也要打一条 `playermove-audit`**（第 1 息的纳象）。
      //   为什么：改前只有 `/advance` 打这条；开程那一拍的安检如果只留在 `playermove-open`
      //   的 `安检=` 格子里，grep `playermove-audit` 就会**漏掉每一程的第一条审计** ——
      //   而"纳象"恰恰是排查"为什么这一程没有共振"的第一现场。
      //   ★与 `/advance` 同判据：**有安检才打**（没有安检的一拍不打 = 可判"这拍没有审计"，
      //     不是"审计丢了"；判据挂在 `newSecurity.length` 上）。
      if (newSecurity.length) {
        probe('playermove-audit', `开程=${bead?.entryId || '-'} 息=${lastBreathIndex} 拍=${beatBreathIndexes.join('+')} ` +
          newSecurity.map(e => this._formatSecurityProbe(e)).filter(Boolean).join(' | '));
      }
    } catch (_) { /* 埋点静默 */ }

    // ══════════════════════════════════════════════════════════════════════════
    // ★★P2-b · 回包：**与 `/advance` 同形**（本拍末息 / 本拍安检 / 本拍范围）
    //
    // 做什么：`/open` 的返回值从"只有珠 + 首息进度"改成带齐
    //   `segment`（本拍末息 = 第 2 息 AI 回应）/ `checkpoint`（第 1 息安检）/
    //   `beat`（[1,2]）/ `segments`（本拍新段）/ `breathCount` / `progress`（末息）。
    // 为什么：路由层的 `buildInteractivePayload` **已经**按这套键取数（为 `/advance` 写的），
    //   把 `/open` 也喂成同形 ⇒ 路由层不必为开程写第二套映射（判例㉑：形状只有一处实现）。
    //   ★`interactive.segment` 指向第 2 息（AI），是**有意**的：前端用 `segment` 直接铺正文，
    //     指向安检就又是"点出发只看到验象"（正是 P2-C 之后首屏空白的那件事）。
    //   ★安检息**没有丢**：它在 `checkpoint` 与 `segments[]` 里（前端不呈现，观测台可查）。
    // ══════════════════════════════════════════════════════════════════════════
    return {
      ...bead,
      metadata,
      movementPhase: this.MOVEMENT_BEAD_PHASE.OPEN,
      canEnd: true,
      // ★"下一次该推第几息"由**服务**算好回给前端：前端不该自己 `breathCount + 1`
      //   （那会让"息号怎么算"出现第二份实现；B2 的"第 10 次被拒"也就无从保证）。
      // ★P2-b：开程落 2 息 ⇒ 下一次是**第 3 息**（改前恒 2）。
      nextBreathIndex: lastBreathIndex + 1,
      maxBreaths,
      // ★P2-b：开程的 `breathCount` 就是本拍末息（2），不再恒 1。
      breathCount: lastBreathIndex,
      // ★本拍末息（AI 回应）的进度读数（`[此刻]` 与前端进度条同源；`buildInteractivePayload` 直接用）
      progress: lastProgress,
      // ★以下三格与 `advanceMovementBead` 的回包逐字同义（别在这里改口径）
      segment: lastSegment,
      segments: newSegments,
      checkpoint: merged ? newSegments[0] : null,
      beat: { merged, breathIndexes: beatBreathIndexes.slice() }
    };
  }

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-1 · **推进一息**（一息一请求）
   *
   * 做了什么：读开放珠 ⇒（`continue`）产**一拍**并推进 `breathCount` ⇒（`end`）转交
   *   `endMovementBead`。生产的"一息"与旧通道**共用** `_buildBreath`。
   *
   * ★★P2 补丁（雷 §21.1）：**一拍 = 一次请求**，不是一息。
   *   · 本拍起于偶数息（生成点）⇒ 推 1 息；
   *   · 本拍起于奇数息（安检点）⇒ 推 2 息（安检 + 下一个生成点），把 AI 回应一起带回。
   *   ⇒ 玩家一次点击 = 一次 AI 回应。`MOVEFLOW_BEAT_MERGE_ENABLED=false` 关掉合并 ⇒
   *     回到"一次一息"（甲形状）。
   *
   * ★★为什么"本拍最多两息"是**结构上**保证的（B1 的加强版）：
   *   本函数里**没有**"跑完 N 息"的循环；`beatBreathIndexes` 由三条判据构造（见正文），
   *   最多两个元素，且下方有 `length > 2` 当场抛错的结构防御。
   *   ★反过来说，若将来有人把合并改成"连推多息"，防御会先炸 —— 否则"一次跑完 N 息"
   *   （§17.2 明令否定的旧形态）会悄悄回来，而锚 B1 只在"前端只调一次"时偶然还绿。
   *   ⇒ 锚 B1（甲形状）数的是"每次 advance 恰 +1 息"；本补丁的锚（M1/M2）数的是
   *     "起于奇/偶时分别 +2 / +1"。
   *
   * ★并发：两个 advance 同时到（双标签/连点）会读到同一个 `breathCount` ⇒ 都去生成、
   *   都去写。写用**条件更新**（filter 里带 `breathCount` 现值 + `movementPhase='open'`）
   *   ⇒ 后到者匹配不到，返回冲突码而**不会**把同一息写两次（不会覆盖前者的正文）。
   *   ★合并拍的两息在**同一笔**条件更新里推进去（`$push $each` + `$inc 2`）⇒ 并发语义不变，
   *   且不会出现"只写进验象、没写进回应"的半拍。
   *   ★被放弃的方案：先用 `$inc` 抢占息号、生成完再回填正文 ——
   *   那样"生成失败/进程中断"会在珠上留下一段**空正文**（丢息），而本通道的第一原则是"不丢息"。
   *   代价：冲突时那一拍的 AI 调用白花（可接受：冲突是异常路径，不丢数据优先）。
   *
   * @param {Object} params
   * @param {'continue'|'end'} [params.action]
   * @param {String|null} [params.playerInput] - ★乙-3 玩家**这一拍**的原话（自由输入）；
   *   空/空白 ⇒ 视为沉默（不写 `[玩家]` 段、不参与余气），AI 自己往下写。
   *   ★路由层已做类型/长度/空白归一；本层再 trim 一次是幂等防御（本服务也可能被非 HTTP 调用）。
   * @returns {Promise<Object>} `{bead, segment, segments, checkpoint, beat, breathCount,
   *   maxBreaths, movementPhase, canEnd, progress, ended?}`
   */
  static async advanceMovementBead({
    gameId, saveId, entryId, playerInput = null, action = 'continue',
    generateFn = null, narrativeContext = null, securityContext = null,
    playerId = null, gameTime = null
  }) {
    if (!saveId || !entryId) {
      throw this._movementError('MOVEMENT_BAD_PARAMS', '缺少必填参数 saveId / entryId', 400);
    }
    if (action !== 'continue' && action !== 'end') {
      throw this._movementError('MOVEMENT_BAD_ACTION', "action 必须是 'continue' | 'end'", 400);
    }

    const bead = await ChronicleV2.findOne({ entryId, saveId }).lean();
    if (!bead) throw this._movementError('MOVEMENT_NOT_FOUND', '移动珠不存在', 404);
    if (bead.beadType !== 'movement') {
      throw this._movementError('MOVEMENT_NOT_MOVEMENT_BEAD', '该珠不是移动珠', 409);
    }
    const phase = bead.metadata && bead.metadata.movementPhase;
    const mm = bead.movementMeta || {};
    const maxBreaths = Math.min(Math.max(1, Number(mm.maxBreaths) || 1), MAX_BREATHS);
    const count = Number.isFinite(Number(mm.breathCount))
      ? Number(mm.breathCount)
      : (Array.isArray(mm.segments) ? mm.segments.length : 0);

    if (action === 'end') {
      // ★"结束"必须先是一颗**开放珠**：重复结束/结束已封珠都是调用方状态错（409）
      if (phase !== this.MOVEMENT_BEAD_PHASE.OPEN) {
        // ★★P2-B.1（P3 偏差 2）：已封珠的**自愈窗口** —— 上一轮若"封珠成功但派生珠缺失"，
        //   这一次重复 end 先把欠账补上（`ensureJourneyDerived` 幂等：齐了 ⇒ 零写入早退）。
        //   ★不改变 409 语义：补完照样抛 MOVEMENT_ARRIVED/NOT_OPEN（调用方状态仍是错的）。
        if (phase === this.MOVEMENT_BEAD_PHASE.CLOSED) {
          try { await this.ensureJourneyDerived(bead, { gameTime }); } catch (_) { /* 自愈不改变 409 */ }
        }
        // ★G2 B：抵达封珠（含上一次 end）⇒ 重复结束回"已抵达"，不是模糊的"已封"
        if (phase === this.MOVEMENT_BEAD_PHASE.CLOSED && bead.metadata && bead.metadata.arrivalSealed) {
          throw this._movementError('MOVEMENT_ARRIVED', '已抵达目的地（本程已封珠）', 409);
        }
        throw this._movementError('MOVEMENT_NOT_OPEN', '该移动珠已封（不能重复结束）', 409);
      }
      // ★§十九：`end` 也是"抵达" ⇒ 把路由层读到的**当前游戏时间**传下去（留痕/将来迁 NPC 用）
      // ★★A-10（QIXI-B2 · Y-4）：改前 `action:'end'` 在**这里直接 return**、`playerInput`
      //   被丢掉（K-5：路由其实已归一传入）——“说完点到此为止”仍丢话。
      //   ⇒ 归一后的原话继续下传给 `endMovementBead` → `_sealMovementBead` 的 A-10 stash
      //   （与抵达封珠**同一口径、同一写口**；注入/清仍是既有 PendingUtterance 那套，本批不删）。
      return this.endMovementBead({ gameId, saveId, entryId, reason: 'player_exit', gameTime, playerInput });
    }

    // ★★P2-B.1（P3 偏差 2）：**已封珠的推进请求 = 自愈窗口**（封珠成功但派生珠缺失时补派生）。
    //   ★必须在 9 息闸/相位闸之前：已封珠的 count 通常已到顶，否则会被闸先挡掉、永远走不到自愈。
    //   ★不改变 409 语义（补完照样按原判据抛）；ensure 幂等，齐了零写入。
    if (phase === this.MOVEMENT_BEAD_PHASE.CLOSED) {
      try { await this.ensureJourneyDerived(bead, { gameTime }); } catch (_) { /* 自愈不改变 409 */ }
    }

    // ★★9 息闸 = **每一息判一次**（乙-1 的核心口径；判据单源在 `_breathGate`）
    //   ★顺序有意：**先判硬顶、再判开放态**。因为"推到第 9 息"会同时让珠变成 closed
    //   ⇒ 若先判开放态，玩家看到的错因会是"已封"（对，但模糊），而不是
    //   "已到 9 息阳极封顶"（能直接告诉玩家/前端**为什么**不能继续）。
    //   ★被放弃的方案：把闸藏在相位判断后面 —— 那样 `_breathGate` 的硬顶分支
    //   在默认配置下几乎永不触发（自动封珠已经先把相位改了），等于一道**死门**；
    //   而"死门"会让下一位读者以为硬顶由相位承担（本仓 ④-4"死代码掩盖真契约"同族）。
    const gate = this._breathGate({ breathCount: count, maxBreaths });
    if (!gate.allowed) {
      const msg = gate.code === 'MOVEMENT_CEILING_REACHED'
        ? `已到 9 息阳极封顶（本珠已有 ${count} 息），不可再推进`
        : `已到本珠估算息数（${maxBreaths} 息），不可再推进（MOVEFLOW_ADVANCE_EXTEND_BEYOND_MAX=false）`;
      throw this._movementError(gate.code, msg, 409);
    }
    if (phase !== this.MOVEMENT_BEAD_PHASE.OPEN) {
      // ★G2 B：抵达封珠后的推进 ⇒ 明确回"已抵达"（不是模糊的"已封"）。
      //   ★为什么另给 code：前端 `movementErrorPlan` 对"已抵达"与"陈旧已封"可给不同文案；
      //     旧珠没有 `arrivalSealed` 键 ⇒ 仍走 `MOVEMENT_NOT_OPEN`（旧行为零改动）。
      if (phase === this.MOVEMENT_BEAD_PHASE.CLOSED && bead.metadata && bead.metadata.arrivalSealed) {
        throw this._movementError('MOVEMENT_ARRIVED', '已抵达目的地（本程已封珠）', 409);
      }
      // ★旧珠（本批之前落库的 11 万颗）没有这个键 ⇒ 一律当"已封"处理（`undefined ≠ 'open'`），
      //   而不是"缺键就当开放" —— 后者会让任何一颗历史移动珠被推进，等于凭空改写旧数据。
      throw this._movementError(
        'MOVEMENT_NOT_OPEN',
        phase === this.MOVEMENT_BEAD_PHASE.CLOSED ? '该移动珠已封（不可再推进）' : '该珠不是开放珠（无 metadata.movementPhase=open）',
        409
      );
    }
    const nextBreathIndex = gate.nextBreathIndex;

    // ══════════════════════════════════════════════════════════════════════════
    // ★★P2 补丁（真机问题#5 / 雷 §21.1 批评一）· **本拍的范围**（一拍 = 一次 `/advance`）
    //
    // ## 口径
    //   一次 `/advance` = **一拍**，不是一息：
    //   · 本拍起于**偶数息**（生成点）⇒ 只推这一息（一拍一回应，不合并）；
    //   · 本拍起于**奇数息**（安检点）⇒ 顺手再推一息到**下一个生成点**，把 AI 回应一起带回。
    //   ⇒ 玩家一次点击 = 一次 AI 回应（含后台验象）。"点一次继续，看到的是验象"这个
    //     尴尬消失（雷原话：这是"拍断了"）。
    //
    // ## 本拍范围（★P2-b 起：判据搬进 `_resolveBeatRange`，开程也调它）
    //   B1 的结构保证是"本函数**没有**'跑完 N 息'的循环"。这里仍然没有：
    //   `beatBreathIndexes` 由 `_resolveBeatRange()` 构造，最多两个元素，
    //   `length > 2` 的结构防御也在那里（★同一个决定只有一处判据）。
    //   ★`/open` 也落一拍之后，"一拍是几息"若在这里再写一份，就会有两份判据 ——
    //     而它漂了不会报错，只会在真机上表现为"开程少了一息 AI 正文"或"9 息后多出一息"。
    //
    // ## 为什么两息只发**一笔**条件更新
    //   两息必须同生同死：若分两次写，第一次成功、第二次并发失败 ⇒ 珠上留下"只有验象、
    //   没有回应"的半拍 —— 正是本补丁要消灭的那种状态。**不丢息**仍是第一原则。
    //
    // ## 9 息封顶
    //   合并的硬条件 = `nextBreathIndex + 1 <= phaseCeiling`。第 9 息本身是奇数息，
    //   但它**没有**"下一个生成点"（10 > 9）⇒ 拍到 9 只写这一息并封珠。
    //   ★`phaseCeiling` 还要吃 `EXTEND_BEYOND_MAX_BREATHS`：该开关关掉时"到预估就封"
    //     （`phaseCeiling = maxBreaths`），合并**不得**把珠推过预估（否则等于绕过那道门）。
    //   `action:'end'` 在更上面已经 return ⇒ 不受本拍影响（结束不产息）。
    // ══════════════════════════════════════════════════════════════════════════
    // ★两条统一口径（问题#2/#3）与合并判据只算一次（`_resolveBeatRange` 内部），
    //   下面生产/进度/相位都吃它返回的同一份：
    //   · `extendBeyondEstimate` ⇒ 越过预估后进度报"分母=硬顶 + 已逾估算"、相位仍 journey；
    //   · 关掉（到预估就封）⇒ 两者都退回"估算即上限"，不会出现永远到不了的 arrival。
    const beatRange = this._resolveBeatRange({ nextBreathIndex, maxBreaths });
    const beatBreathIndexes = beatRange.breathIndexes;
    const lastBreathIndex = beatRange.lastBreathIndex;
    const generationIndex = beatRange.generationIndex;
    const phaseCeiling = beatRange.phaseCeiling;
    const extendBeyondEstimate = beatRange.extendBeyondEstimate;
    // ★封珠判据：本拍末息是否到 9 息硬顶。**必须先算**——玩家输入是否"终局作废"要读它。
    //   ★另记 `reachesCeiling`（到没到 9）：即使 `AUTO_CLOSE_AT_CEILING=false`（封珠开关关掉），
    //     第 9 息之后也**不会再有生成点**（下一次推进被 9 息闸拒）⇒ "终局作废"要看它，不是看 closes。
    const reachesCeiling = beatRange.reachesCeiling;
    // ★G2 B：`closes` 在 `newSegments` 产出后按"是否含 arrival 段"重算（见下）——
    //   不能在 `_buildBeat` 之前定，因为 arrival 可能由本拍的第 1 息（起息）或生成点产生。
    let closes = false;
    const arrivalAtStart = beatRange.arrivesAtStart;

    // ══════════════════════════════════════════════════════════════════════════
    // ★★乙-3 · 玩家输入的时序（本批的交互语义核心）
    //
    // 口径：**这一请求要生成的那一息就变**；若那一息是奇数息（规则安检、没有 prompt），
    //   则顺延到**下一个生成点（偶数息）**，且只顺延一次、被新输入取代
    //   （`PLAYER_INPUT_POLICY.CARRY_TO_NEXT_GENERATION`）。
    //
    // ★P2 补丁后：合并拍本来就含"奇数息 + 下一个生成点"⇒ 落在奇数息的输入在**同一拍**
    //   就被用掉（`consumedAtBreath = 下一个偶数息`），不再需要跨请求顺延。
    //   "顺延"这一档只在 `BEAT_MERGE_ENABLED=false`（甲形状）时才是常态。
    //
    // 为什么是"同一息"而不是"下一息"：玩家是**带着这句话**点"继续"的 —— 这一次 advance
    //   产出的那一段，就是对她这句话的回应。若挪到下一息，玩家会看到"我说完，AI 先自顾自
    //   写一段，再回应我"（对话珠不会这样）。
    // ★为什么被取代的那句不喂给 AI：玩家连说两句时，第二句已经取代第一句；把被取代的
    //   那句也喂给 AI，等于让它回应一句玩家已经改口的话。
    // ★★P2 补丁（真机问题#4）为什么仍要留历史：旧写法只留**最新一句**（单对象）⇒
    //   前一句被覆盖后**无从复查**（真机读数：`输入=16` 被 `输入=13` 覆盖）。
    //   现在"喂给 AI 的是哪一句"仍是**单句**（上句口径不变），但"玩家说过哪几句、
    //   每句用在哪一息/为什么没用"落在 `metadata.playerInputTurns`（**有界数组**）。
    //   ★为什么不是无上限数组：本珠最多 9 息、每句 ≤200 字、默认只留 8 条 ⇒ 天然有界，
    //     不犯"珠子越写越胖"的老病（见 `PLAYER_INPUT_POLICY.HISTORY_MAX` 的注释）。
    // ══════════════════════════════════════════════════════════════════════════
    const submitted = playerInput == null
      ? null
      : (String(playerInput).replace(/\s*\n+\s*/g, ' ').trim() || null);
    const priorTurn = (bead.metadata && bead.metadata.playerInputTurn) || null;
    const pending = (priorTurn
      && priorTurn.consumedAtBreath == null
      && priorTurn.droppedAtBreath == null
      && String(priorTurn.text || '').trim())
      ? String(priorTurn.text).trim()
      : '';
    const effectiveInput = submitted || pending || null;
    // ★"本拍有没有可用掉输入的生成点"（不是"本次提交了没有"）——
    //   合并拍里，即使本拍起于奇数息，也有生成点。
    const inputUsedNow = !!effectiveInput && generationIndex != null;
    const consumedAtBreath = inputUsedNow ? generationIndex : null;
    // ★顺延来的那句是否真的被本拍用掉（≠ 被新输入取代）。
    const pendingUsedNow = !submitted && !!pending && inputUsedNow;
    const pendingSuperseded = !!submitted && !!pending;

    const residualQi = (bead.metadata && bead.metadata.finalResidualQi)
      || { tension: 0, elementalTone: '', elementalToneElement: '', mutationTriggered: false };
    const characterId = (bead.metadata && bead.metadata.companionCharacterId)
      || (Array.isArray(mm.participants) ? mm.participants.find(p => p && p !== playerId) : null)
      || null;
    const pathHexagram = mm.pathHexagram || '';
    const securityCtx = securityContext
      || await this.gatherSecurityContext({
        gameId: gameId || bead.gameId, saveId, characterId, pathHexagram,
        // ★时刻口径：优先用**路由层从存档读到的当前游戏时间**（= 玩家此刻），
        //   退路才是珠的 `spacetime`（那是**抵达**时刻，未必是现在）。
        gameTime: gameTime || bead.spacetime || null
      });

    const history = (Array.isArray(mm.segments) ? mm.segments : [])
      .map(s => ({ breathIndex: s.breathIndex, text: s.text }))
      .sort((a, b) => Number(a.breathIndex) - Number(b.breathIndex));

    // ★P2 补丁（问题#2/#3）· `extendBeyondEstimate`/`phaseCeiling` 已在**本拍范围**那一段算过
    //   （合并判据也要吃它）——这里不再重算（同一个决定不许两处判据）。
    const totalTimeCost = (bead.metadata && bead.metadata.movementRoute
      && bead.metadata.movementRoute.totalTimeCost) ?? null;
    // ★与 `/invite` 传同一形状（`[{id}]`，无 name）：`[同行]` 段的姓名来自
    //   `narrativeContext.participants`（`buildSceneContext` 解析好的）——
    //   ★不在这里现查 Character：那会让"姓名从哪来"有两处（显示名自由铁律的防线）。
    const entities = (Array.isArray(mm.participants) ? mm.participants : []).map(id => ({ id }));

    // ── 本拍的生产（1 或 2 息；余气/前文/进度按息序往下传）──
    // ★★P2-b：这段循环搬进 `_buildBeat()` —— 开程（`openMovementBead`）也落一拍之后，
    //   它不能再只属于本函数（否则"一拍之内两息之间怎么传余气/前文"会有两份实现）。
    //   ★本函数仍然是"一封请求 = 一拍"：`beatBreathIndexes` 最多两个元素（`_resolveBeatRange` 保证）。
    const beatOut = await this._buildBeat({
      breathIndexes: beatBreathIndexes,
      generationIndex,
      totalBreaths: maxBreaths,
      phaseCeiling,
      extendBeyondEstimate,
      totalTimeCost,
      fromScene: mm.startScene || '',
      toScene: mm.endScene || '',
      pathHexagram,
      gameId: gameId || bead.gameId,
      generateFn,
      narrativeContext,
      entities,
      securityCtx,
      residualQi,
      history,
      // ★乙-3：只有生成点才吃玩家输入（`_buildBeat` 按 `generationIndex` 分发）
      playerInput: effectiveInput,
      canEnd: true
    });
    const newSegments = beatOut.segments;
    const newSecurity = beatOut.security;
    const beatProgress = beatOut.progress;
    const residualCursor = beatOut.residualQi;
    // ★"本拍合并了没有"是**实产数据**的读数（本拍真的落了两段），不是第二份判据
    const merged = newSegments.length === 2;
    // ★回包/探针里的"本拍要展示的那一段" = **末息**：合并时它就是 AI 回应（偶数息）；
    //   不合并时它是唯一那一段（生成点=AI 回应；或第 9 息=收象安检，语义上就是终局）。
    const lastSegment = newSegments[newSegments.length - 1];
    const lastProgress = beatProgress[beatProgress.length - 1];
    // ★★G2 · B：抵达段一到 ⇒ **本拍即封珠**（不再推下一息）。
    //   · `arrivalAtStart` = 起息已被 `_resolveBeatRange` 判为 arrival（无合并）；
    //   · `some(...phase==='arrival')` 兜住"生成点本身就是 arrival"的边界（planned 为偶数时）。
    //   ⇒ `closes` 不再只由 9 息硬顶决定；arrival 是**硬边界**（雷 2026-10-20 Q-01 定音）。
    const arrivalReached = arrivalAtStart || newSegments.some(s => s.phase === MOVEMENT_PHASE.ARRIVAL);
    closes = arrivalReached || (this.ADVANCE_POLICY.AUTO_CLOSE_AT_CEILING && reachesCeiling);
    // ★"之后不会再有生成点"的统一口径：抵达封珠 与 9 息硬顶 都算 terminal
    //   （玩家输入"终局作废"要按它判，不能只按 reachesCeiling —— 否则抵达珠上会挂一句永远不消费的话）。
    const terminal = closes;

    // ── 玩家输入的落库读数（单对象 = 最新一条；有界数组 = 可复查的历史）──
    let nextPlayerTurn = null;
    if (submitted) {
      nextPlayerTurn = {
        text: submitted,
        submittedAtBreath: nextBreathIndex,
        consumedAtBreath,
        // ★两种"用不掉"必须留痕（不许静默丢）：
        //   ① 严格同息口径（CARRY=false）下落在安检息的输入 ⇒ 当场作废；
        //   ② 本拍抵达封珠 / 推到 9 息硬顶而输入没被用掉 ⇒ 之后**永远没有**生成点了，
        //      顺延也救不回来（终局作废）。
        droppedAtBreath: (!inputUsedNow
          && (!this.PLAYER_INPUT_POLICY.CARRY_TO_NEXT_GENERATION || terminal))
          ? nextBreathIndex : null,
        at: new Date().toISOString()
      };
    } else if (pendingUsedNow) {
      // 顺延来的那一句：本拍把它用掉了 ⇒ 记下"用在哪一息"（P3 的可复查读数）
      nextPlayerTurn = { ...priorTurn, consumedAtBreath };
    } else if (pending && terminal) {
      // ★顺延来的那句撞上硬顶：之后不会再有生成点 ⇒ 明确落"终局作废"（与 ② 同一口径）。
      //   旧写法在 `CARRY=true` 时会让它永远挂着一个"未消费"的单对象（静默丢话）。
      nextPlayerTurn = { ...priorTurn, droppedAtBreath: nextBreathIndex };
    }
    // `pending` 且本拍没有生成点、也没到硬顶 ⇒ 维持原样（不写库，等下一息）；无输入 ⇒ 不写这个键。

    // ★有界历史（`metadata.playerInputTurns`）：整份数组写回（≤ HISTORY_MAX 条）。
    //   为什么整份写回而不是 `$push $slice`：本拍可能要**补写**上一条（consumed/superseded/
    //   dropped-at-ceiling），而"读—改—写整份"与 `breathCount` 乐观锁在同一笔更新里
    //   ⇒ 不会与并发请求互相覆盖。
    //   ★只在"本拍真的动了输入"时才写：无输入的推进不该把整份历史重写一遍（省流量、也少一次
    //     误覆盖的机会）。`pendingAtTerminal` = 顺延来的那句撞上终点（抵达/硬顶，终局作废，也要留痕）。
    const pendingAtTerminal = !!pending && !inputUsedNow && terminal;
    const historyMax = Math.max(0, Number(this.PLAYER_INPUT_POLICY.HISTORY_MAX) || 0);
    let nextTurns = null;
    if (historyMax > 0 && (submitted || pendingUsedNow || pendingSuperseded || pendingAtTerminal)) {
      const turns = (Array.isArray(bead.metadata && bead.metadata.playerInputTurns)
        ? bead.metadata.playerInputTurns
        : []).slice(-historyMax).map(t => ({ ...t }));
      const findPendingIdx = () => {
        for (let i = turns.length - 1; i >= 0; i--) {
          const t = turns[i];
          if (String(t.text || '').trim() === pending
            && t.consumedAtBreath == null
            && t.droppedAtBreath == null) return i;
        }
        return -1;
      };
      if (pendingUsedNow) {
        const i = findPendingIdx();
        if (i >= 0) turns[i] = { ...turns[i], consumedAtBreath };
      } else if (pendingSuperseded) {
        // 被新一句取代：旧写法会让它**无声消失**（单对象被覆盖）——这里明确记下"被哪一息取代"。
        const i = findPendingIdx();
        if (i >= 0) turns[i] = { ...turns[i], supersededAtBreath: nextBreathIndex };
      } else if (pendingAtTerminal) {
        // 与单对象同一口径：撞终点（抵达/硬顶）⇒ 终局作废（不许在历史里留一条永远"未消费"的假读数）。
        const i = findPendingIdx();
        if (i >= 0) turns[i] = { ...turns[i], droppedAtBreath: nextBreathIndex };
      }
      if (submitted) {
        turns.push({
          text: submitted,
          submittedAtBreath: nextBreathIndex,
          consumedAtBreath,
          droppedAtBreath: nextPlayerTurn ? nextPlayerTurn.droppedAtBreath : null,
          at: nextPlayerTurn ? nextPlayerTurn.at : new Date().toISOString()
        });
      }
      nextTurns = turns.slice(-historyMax);
    }

    // ★flesh 必须跟着重算（它是 segments 的拼接体，读侧多处直接读 flesh）：
    //   用"读出来的旧 texts + 本拍各段 text"拼，而不是 `$push` 后回查再写 —— 后者要两次往返。
    //   一致性由 filter 里的 `breathCount` 现值保证（并发时匹配不到就整体失败）。
    const newFlesh = [...history.map(h => h.text), ...newSegments.map(s => s.text)].join('\n');

    // ★P2：两息用 `$each` 一次推进去（见上方"为什么两息只发一笔条件更新"）
    const pushObj = { 'movementMeta.segments': { $each: newSegments } };
    if (newSecurity.length) pushObj['metadata.breathSecurity'] = { $each: newSecurity };
    const setObj = {
      flesh: newFlesh,
      // ★★写这一格是**沿用旧通道的意图**（`recordMovement` 的 `beadManifest.totalBreaths`
      //   在创建时就写了同名字段），但必须诚实标注一句：
      //   `beadManifest` 是**严格子 schema**（`models/schemas/chronicle-v2.js:56` 的
      //   `BeadManifestSchema` 只声明了 flesh/form/aura/celestial），**没有** `isMovement/
      //   totalBreaths/isIncomplete` ⇒ mongoose strict 会把这几格**静默剥掉**（③-strict 剥皮家族）。
      //   ⇒ 今天的**真载体**是 `movementMeta.breathCount` / `movementMeta.isIncomplete`。
      //   ★本批处置（发现即登记·不顺手改）：**不改 schema**（那是契约面，且要另配往返锚），
      //     保留这两笔写入以维持"两条通道写同一批字段"的意图一致 —— 将来 schema 补齐时，
      //     两条通道**同时**开始生效，不会有一条悄悄落后。
      'beadManifest.totalBreaths': lastBreathIndex,
      'metadata.finalResidualQi': residualCursor
    };
    // ★乙-3：玩家输入的"用在哪一息"是本批的**时序读数**，随同一次条件更新落库。
    //   ★为什么落在 `metadata`（Mixed）而不是 `movementMeta`：`movementMeta` 是 **strict
    //     子 schema**，未声明的键会被 mongoose **静默剥掉**（③-strict 剥皮家族）。
    //     ★C1 起 `movementMeta.segments[]` 已经**声明了** speaker 三格 + `parts`（形状先行），
    //     所以"往 segments 里写 speaker"现在是合法的；但"玩家输入记账"仍是另一件事的账
    //     （它不属于某一息正文），继续留在 `metadata`（Mixed）——不因为形状变宽就顺手搬家。
    if (nextPlayerTurn) setObj['metadata.playerInputTurn'] = nextPlayerTurn;
    if (nextTurns && nextTurns.length) setObj['metadata.playerInputTurns'] = nextTurns;
    // ★P2-b：**本拍是哪几息**（读数，不是判据）。与 `openMovementBead` 写的是**同一个键、
    //   同一个形状** —— 理由：幂等重投/事后复查时要能读回"这一拍"，而不是按奇偶反推
    //   （那会变成合并语义的第二份实现）。载体在 `metadata`（Mixed），不进 strict 的 `movementMeta`。
    setObj['metadata.lastBeat'] = { breathIndexes: beatBreathIndexes.slice(), merged };
    // ★G2 B：抵达封珠的读数（前端/实测/后续 G2.5 都靠它区分"抵达封珠"与"玩家中途结束"）
    if (arrivalReached) {
      setObj['metadata.arrivalSealed'] = true;
      setObj['metadata.arrivedAtBreath'] = lastBreathIndex;
    }
    if (closes) setObj['metadata.movementPhase'] = this.MOVEMENT_BEAD_PHASE.CLOSED;

    const updated = await ChronicleV2.findOneAndUpdate(
      {
        entryId,
        saveId,
        // ★乐观锁：珠里仍是"我读到的那一息数"，且仍是开放珠
        'movementMeta.breathCount': count,
        'metadata.movementPhase': this.MOVEMENT_BEAD_PHASE.OPEN
      },
      {
        $push: pushObj,
        $inc: { 'movementMeta.breathCount': newSegments.length },
        $set: setObj
      },
      { new: true }
    ).lean();

    if (!updated) {
      throw this._movementError(
        'MOVEMENT_ADVANCE_CONFLICT',
        '该珠已被并发推进或已封（本次未写入；请重新拉取珠子状态）',
        409
      );
    }

    // ★★D 批 B-1/B-2 · S-每息：**落段成功出口**（条件更新之后、封珠块之前）——⑤叙事账本
    //   ★必须先于 S-封程：同请求可能既落段又封程（抵达/9 息），否则封程时 beats 少最后一息（E2）。
    //   ★按 `index` 幂等（appendBeats 合并去重）⇒ 开程/重投/封程重复调用不会重复 push。
    if (saveId && updated?.entryId) {
      try {
        await NarrativeLedger.appendBeats({
          saveId, journeyId: updated.entryId,
          beats: NarrativeLedger.buildBeats(updated.movementMeta && updated.movementMeta.segments)
        });
      } catch (e) {
        Logger.warn('[PlayerMovementBeadService] S-每息 账本写入失败（不阻断推进）:', e.message);
      }
    }

    try {
      const { probe } = require('../utils/probeLogger');
      // ★乙-3：把"输入有没有、用在哪一息"写进同一条推进读数（实测时一眼能对账
      //   "玩家说了话 ⇒ 第几息的 prompt 里能看见"；不写原话，正文在珠子里可查）。
      // ★P2：`拍=3+4 合并=是` 是本补丁的机读读数（一次 advance 到底产了几息、末息几号）。
      probe('playermove-advance', `推进=${updated.entryId} 息=${lastBreathIndex}/${maxBreaths} 拍=${beatBreathIndexes.join('+')} 合并=${merged ? '是' : '否'} 相位=${closes ? 'closed' : 'open'} 抵达=${arrivalReached ? '是' : '否'} 位置=${lastProgress.positionText} 来源=${lastSegment.tagConfidence === 0.8 ? 'AI' : '规则/模板'} 输入=${effectiveInput ? `${effectiveInput.length}字` : '无'} 输入用息=${inputUsedNow ? consumedAtBreath : (effectiveInput ? '顺延/待' : '-')} 余气=${Number.isFinite(Number(residualCursor && residualCursor.tension)) ? Number(residualCursor.tension).toFixed(2) : '-'} 档=${String(saveId || '').slice(-8)}`);
      // ★★P2-C：**这次纳象/验象到底判了什么** —— 单独一条 `playermove-audit`。
      //   为什么另起一条而不是塞进上面那行：`playermove-advance` 是"这一拍怎么走"的读数
      //   （息数/相位/来源/输入），塞入审计会把两种用途糊在一行（grep 时互相干扰）；
      //   而且一拍可能含**两条**安检以外的信息（合并时 checkpoint 一条）⇒ 用 ` | ` 并联多条，
      //   一条日志读完本拍的全部安检结论。
      //   ★没有安检的一拍（偶数息起拍）不打这条 —— 不打 = 可判"这一拍没有审计"，不是"审计丢了"。
      if (newSecurity.length) {
        probe('playermove-audit', `推进=${updated.entryId} 息=${lastBreathIndex} 拍=${beatBreathIndexes.join('+')} ` +
          newSecurity.map(e => this._formatSecurityProbe(e)).filter(Boolean).join(' | '));
      }
    } catch (_) { /* 埋点静默 */ }

    // ══════════════════════════════════════════════════════════════════════════
    // ★★A0（QIXI-B2 · 行1）· **封珠 = 调 `_sealMovementBead` 这一处**
    //
    // 改前这里有两段各自为政的副作用：A-10 便签 + 迁位置；A0 三面珠则完全不存在。
    //   ⇒ 现在统一交给 `_sealMovementBead`：seal 元数据 / A-10 / 共享珠 / 玩家回链 /
    //     角色珠×N / `journeyHandoff` / 迁位，全部一处编排、各自失败隔离。
    // ★顺序有意：**条件更新已成功（`updated` 非空）**才走到这里 —— 重复 end/已封珠在
    //   上面的条件更新处就被挡成 409，根本走不到（"重复封不迁两次"仍是结构幂等）。
    // ★`submitted && !inputUsedNow` 的 A-10 判据**搬进 seal**（同一个写口，end 分支同享）。
    let sealResult = null;
    if (closes) {
      sealResult = await this._sealMovementBead({
        updated,
        trigger: reachesCeiling ? 'ceiling' : (arrivalReached ? 'arrival' : 'ceiling'),
        // ★G2：9 息硬顶仍记 `ceiling`（既有探针/锚语义不改）；**提前抵达**才记 `arrival`。
        positionTrigger: reachesCeiling ? 'ceiling' : (arrivalReached ? 'arrival' : 'ceiling'),
        submittedInput: submitted,
        inputUsedNow,
        gameTime,
        playerId
      });
    }
    const pendingUtterance = !!(sealResult && sealResult.pendingUtterance);

    return {
      bead: updated,
      // ★P2 补丁：`segment` = **本拍末息**（合并时 = AI 回应；不合并时 = 唯一那一段）。
      //   ★为什么不指向"本拍的第一息（安检）"：前端用 `interactive.segment` 直接铺正文，
      //     指向安检就还是"点了继续只看到验象"——那正是本补丁要消灭的体验（雷 §21.1）。
      //   ★安检息**没有丢**：它在 `segments[]` 里，且另给 `checkpoint`（同拍第一息）与
      //     `beat.breathIndexes`（本拍产了哪几息）——前端可折叠/并入同一屏，信息不减。
      segment: lastSegment,
      // ★本拍新增了哪几段（1 或 2）。与 `bead.movementMeta.segments`（完整历史）区分开：
      //   前端若只想追加本次新段，不必自己按 breathIndex 去重。
      segments: newSegments,
      // ★合并时 = 同拍的安检息（奇数息）；未合并 = null。**不是**"被丢弃的段"。
      checkpoint: merged ? newSegments[0] : null,
      beat: { merged, breathIndexes: beatBreathIndexes.slice() },
      breathCount: lastBreathIndex,
      maxBreaths,
      movementPhase: closes ? this.MOVEMENT_BEAD_PHASE.CLOSED : this.MOVEMENT_BEAD_PHASE.OPEN,
      canEnd: !closes,
      // ★G2 B：本拍是否抵达封珠（前端据此走"已抵达"分支；与 `movementPhase=closed` 同时出现）
      arrived: arrivalReached,
      // ★A-10：本拍有没有把"没来得及回应的玩家话"存成落地后便签
      pendingUtterance,
      // ★K-7 / P1 §三-11：封珠回包补 `arrival` 落地包（sceneId/sceneName/fromSceneName/
      //   toSceneName/sharedBeadId）与三面珠回链；未封珠 ⇒ null。路由层本批不透出（P2-D 接）。
      arrival: sealResult ? sealResult.arrival : null,
      sharedBeadId: sealResult ? sealResult.sharedBeadId : null,
      characterBeadIds: sealResult ? sealResult.characterBeadIds.slice() : [],
      // ★合并时 = 末息（AI 回应）的进度；不合并 = 唯一那一段。与 `segment` 同源，不自相矛盾。
      progress: lastProgress,
      // ★`playerInput` 回显的是**本次请求提交的那一句**（已归一：trim/压行/空白→null），
      //   不是"本息实际用到的那一句"（后者可能是上一息顺延来的，回显它会让前端误以为
      //   自己这次又发了一遍）。"用在哪一息"在 `metadata.playerInputTurn.consumedAtBreath`
      //   与 `playermove-advance` probe 里，**不进** `/advance` 的交互回包（本批不扩形状）。
      playerInput: submitted
    };
  }

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-1 · **玩家结束这段路**（§14.2-5「玩家有结束的权利」）
   *
   * 做了什么：把开放珠封掉 —— `movementMeta.isIncomplete=true` + `metadata.movementPhase='closed'`。
   *
   * ★为什么结束 = `isIncomplete`（而不是"正常完成"）：`isIncomplete` 在本仓的既有语义是
   *   **"这颗珠没有走到它本该走到的息数"**（旧通道 `interruptedAtBreath` 就是这个意思；
   *   对话珠对应 `closeReason='interrupted'` 悬置）。玩家提前收束 ⇒ 正是这个语义。
   *   ★而"推到 9 息自动封"**不**置 `isIncomplete`（阳极封顶 = 正常收束），两者必须分开
   *   —— 若都置 true，日后统计"多少段旅程被中断"会把"正常走完 9 息"也算进去。
   *
   * ★★§十九（雷 2026-10-19 定音）：「玩家点「到此为止」**也算抵达**」
   *   ⇒ 本函数**封珠成功后**把玩家位置迁到 `endScene`（与"第 9 息自动封"同一副作用点：
   *      都调 `_migratePositionOnArrival`）。
   *   ★注意**语义口径**：这里的"抵达"是**定音口径**，不是几何口径 ——
   *     第 1 息就点结束也会迁到 `endScene`（珠子上的终点）。理由：§十九 把"玩家喊停"直接
   *     定义为抵达；若按"走到几成"折算位置，就得给每条路加一个"中途场景"（场景树里未必存在），
   *     那是**另一个功能**（半路落脚），不在本批、也不在定音范围内。★这条口径已写进回执 §四，
   *     若雷的本意是"中途下车停半路"，那是下一批的另一次定音（届时改的是本函数的迁移目标）。
   *
   * ★为什么迁位置放在**服务层**（本函数）而不是路由层（施工令 §二 的判断题）：
   *   · 本函数就是**封珠的唯一收口**（`end` 与未来任何非 HTTP 收束都会走到这里）；
   *     放路由则"非 HTTP 封珠"漏迁，且 `/advance` 要为 `end` 分支多读一次珠取 `endScene`。
   *   · 写入仍**只**经 `PositionAuthority.updatePositions`（唯一权威）⇒ 并没有变成"第二个写入口"；
   *     本函数只是**调用点**从路由上移了一层。
   *   ★被放弃的方案：与 `/invite` 同层（路由层）—— 见 `advanceMovementBead` 里那段注释的三条理由。
   *
   * @param {Object|null} [gameTime] - NPC 那几格要写 `lastInteractedChen`（互动辰），必须下传
   * @returns {Promise<Object>} `{bead, breathCount, movementPhase:'closed', canEnd:false, ended:true}`
   */
  static async endMovementBead({ gameId, saveId, entryId, reason = 'player_exit', gameTime = null, playerInput = null }) {
    if (!saveId || !entryId) {
      throw this._movementError('MOVEMENT_BAD_PARAMS', '缺少必填参数 saveId / entryId', 400);
    }
    const updated = await ChronicleV2.findOneAndUpdate(
      { entryId, saveId, 'metadata.movementPhase': this.MOVEMENT_BEAD_PHASE.OPEN },
      {
        $set: {
          'movementMeta.isIncomplete': true,
          // ★与旧通道（`createCompanionMovement` 的 `player_exit` 分支）**逐字同口径**：
          //   同一件事写同一批字段，两条通道不会各写一套。★但 `beadManifest` 是严格子 schema
          //   （未声明 `isIncomplete`）⇒ 这一格今天被 strict **静默剥掉**，
          //   真载体 = `movementMeta.isIncomplete`。详见 `advanceMovementBead` 的 `setObj` 注释。
          'beadManifest.isIncomplete': true,
          'metadata.movementPhase': this.MOVEMENT_BEAD_PHASE.CLOSED,
          // ★G2 B：玩家"到此为止"也是抵达（§十九 定音）——打抵达封珠标记，
          //   这样下一次误推进能回 `MOVEMENT_ARRIVED` 而不是模糊的"已封"。
          'metadata.arrivalSealed': true,
          // ★与旧通道的 `interruptReason='player_exit'` 同一口径（同值同源，读侧只需认一个键）
          'metadata.interruptReason': reason
        }
      },
      { new: true }
    ).lean();

    if (!updated) {
      const bead = await ChronicleV2.findOne({ entryId, saveId }).lean();
      if (!bead) throw this._movementError('MOVEMENT_NOT_FOUND', '移动珠不存在', 404);
      // ★★P2-B.1（P3 偏差 2）：重复 end 也是**自愈窗口**（补派生欠账；幂等，齐了零写入）。
      if (bead.metadata && bead.metadata.movementPhase === this.MOVEMENT_BEAD_PHASE.CLOSED) {
        try { await this.ensureJourneyDerived(bead, { gameTime }); } catch (_) { /* 自愈不改变 409 */ }
      }
      // ★G2 B：抵达封珠（含玩家 end）后的重复结束/推进 ⇒ 明确回"已抵达"。
      if (bead.metadata && bead.metadata.arrivalSealed) {
        throw this._movementError('MOVEMENT_ARRIVED', '已抵达目的地（本程已封珠）', 409);
      }
      throw this._movementError('MOVEMENT_NOT_OPEN', '该移动珠已封（不能重复结束）', 409);
    }

    try {
      const { probe } = require('../utils/probeLogger');
      probe('playermove-end', `结束=${updated.entryId} 息=${updated.movementMeta?.breathCount ?? '-'} 因=${reason} 档=${String(saveId || '').slice(-8)}`);
    } catch (_) { /* 埋点静默 */ }

    // ★★A0（QIXI-B2 · 行1）· `end` 同样走**单一封珠收口**（与 `/advance` 抵达/9 息同一处）：
    //   seal 元数据 + A-10（★改前本分支**丢话**，K-5）+ 共享珠/玩家回链/角色珠 + handoff + 迁位。
    //   ★位置只在上面那笔条件更新真的匹配到开放珠之后才迁（`updated` 非空才走到这里）：
    //   ⇒ 重复 `end`（第二次）在条件更新处就 matched=0 ⇒ 抛 `MOVEMENT_ARRIVED`（409），
    //     **根本走不到这一行** —— 这就是"重复 end 不会迁两次位置"的定义（结构幂等，不靠标记位）。
    const sealResult = await this._sealMovementBead({
      updated,
      trigger: 'player-exit',
      positionTrigger: 'player-exit',
      submittedInput: playerInput,
      // ★end 分支没有生成点：这句话**一定**没被用掉 ⇒ 交给 A-10 stash（不丢话）
      inputUsedNow: false,
      gameTime,
      playerId: updated.ownerId
    });

    return {
      bead: updated,
      breathCount: updated.movementMeta?.breathCount || 0,
      movementPhase: this.MOVEMENT_BEAD_PHASE.CLOSED,
      canEnd: false,
      ended: true,
      arrived: true,
      // ★A-10：end 路径也回显"便签已存"（与 `/advance` 回包同格同义；buildInteractivePayload 读它）
      pendingUtterance: !!(sealResult && sealResult.pendingUtterance),
      arrival: sealResult ? sealResult.arrival : null,
      sharedBeadId: sealResult ? sealResult.sharedBeadId : null,
      characterBeadIds: sealResult ? sealResult.characterBeadIds.slice() : []
    };
  }


  /**
   * ★★P2-C（雷 2026-10-19）· 安检结果的**单行侦察格式**（`probe` 用；唯一实现）
   *
   * 雷的判据（逐字）：「★奇数息的内部审计不显示（纳象/验象不该进正文）：这点判断的对，
   *   这些不用在正文显示，显示了显得**打断体验**。但要**做好埋点和侦察**，方便后续找错误。」
   *
   * 【为什么要这个函数】审计不进正文之后，出了问题（纳象 N 不对 / 验象误判"失位"）
   *   玩家看不见、前端 console 也只有"判过/不过"，**看不到判据**。⇒ 后端在落库同一拍
   *   把"哪一息、什么类型、判过没有、关键读数"打进 `guanwai-probes.log`，事后可 grep 回放。
   *
   * 【为什么不直接打 `text`】**打**，但要压成一行：`probe` 是单行日志，正文里的换行会把
   *   一条读数劈成多行（后面 grep 命中率掉一半）。⇒ 折行成空格 + 截断（长度走既有
   *   `ERROR_TEXT_MAX_CHARS` 同族口径？不：审计句上限只有 ~60 字，直接全带，不做第二套截断）。
   *
   * 【为什么叫"格式"而不叫"记录"】本函数**只拼字符串、不写日志** —— 写日志的位置由
   *   `/open` 与 `/advance` 各自的 probe 决定（同一服务的两条入口，写点不同、格式必须同源）。
   *
   * @param {Object|null} entry `_runSecurityPoint` 的产物（`{breathIndex,kind,passed,text,…}`）
   * @returns {string} 形如 `初息·纳象(卦=天雷无妄/共振=4/过=是)`；entry 空 ⇒ `''`
   */
  static _formatSecurityProbe(entry) {
    if (!entry || typeof entry !== 'object') return '';
    const idx = Number(entry.breathIndex);
    const kindMap = { initial: '纳象', bazi: '验象·本命', macro: '验象·大势', mutation: '来复', final: '收象', generic: '验象' };
    const kind = kindMap[entry.kind] || entry.kind || '审计';
    const bits = [];
    if (entry.initialHexagram) bits.push(`卦=${entry.initialHexagram}`);
    if (Array.isArray(entry.resonance)) bits.push(`共振=${entry.resonance.length}`);
    if (Array.isArray(entry.yaoDrift) && entry.yaoDrift.length) bits.push(`失位=${entry.yaoDrift.length}人`);
    if (entry.macroToneMismatch) bits.push('大势不合');
    if (entry.mutationTriggered) bits.push('爻变=触发');
    bits.push(`过=${entry.passed === true ? '是' : '否'}`);
    const text = String(entry.text || '').replace(/\s*\n+\s*/g, ' ').trim();
    if (text) bits.push(`文=${text}`);
    return `${Number.isFinite(idx) ? `${idx}息` : '?'}·${kind}(${bits.join('/')})`;
  }

  /**
   * ★★G2.5-B1（T-04 · P1-20261021-G25B §一 B1-1）· **变爻态判据（唯一纯函数）**
   *
   * 判据（逐字照 P1，禁止用 `yaoDrift`）：
   *   `blocked = 任一 breathSecurity[].mutationTriggered === true
   *            || 任一 segments[].yaoTrigger.triggered === true`
   *
   * 两载体一源（P1 §三-3）：
   *   · `breathSecurity` = 规则原始产物（**生产真值**）；`segments[].yaoTrigger` = 同一 check 复制进
   *     segment 的**可携带副本**（派生珠只带 segments、不带 breathSecurity）。
   *   · ★冲突时以 `breathSecurity` 为准（它存在时就是权威面），并留 warn 探针——不把"副本说触发、
   *     真值说没触发"当触发（Q-B：只有 `mutationTriggered` 才算变爻；普通失位只验象）。
   *   · 旧珠无该键 ⇒ 数组空 ⇒ false（天然兼容，不 backfill）。
   *
   * @param {Object|null} bead 玩家移动珠（`metadata.breathSecurity` + `movementMeta.segments`）
   * @returns {{blocked:boolean, byBreath:boolean, bySegment:boolean, atBreath:number|null, conflict:boolean, driftCount:number}}
   */
  static _resolveConsolidationBlocked(bead) {
    const meta = (bead && bead.metadata) || {};
    const mm = (bead && bead.movementMeta) || {};
    const security = Array.isArray(meta.breathSecurity) ? meta.breathSecurity : [];
    const segments = Array.isArray(mm.segments) ? mm.segments : [];
    const securityEntries = security.filter(e => e && typeof e === 'object');

    const triggerEntry = securityEntries.find(e => e.mutationTriggered === true) || null;
    const triggerSeg = segments.find(s => s && s.yaoTrigger && s.yaoTrigger.triggered === true) || null;
    const byBreath = !!triggerEntry;
    const bySegment = !!triggerSeg;
    const hasSecurity = securityEntries.length > 0;

    // ★权威面：breathSecurity 存在 ⇒ 以它为唯一判据；不存在（派生珠/旧珠）⇒ 才看 segments 副本。
    const conflict = hasSecurity && !byBreath && bySegment;
    if (conflict) {
      Logger.warn('[PlayerMovementBeadService] 变爻态判据冲突（breathSecurity 未触发但 segment 副本触发）⇒ 以 breathSecurity 为准');
    }
    const blocked = hasSecurity ? byBreath : bySegment;
    const atBreath = triggerEntry
      ? Number(triggerEntry.breathIndex)
      : (triggerSeg ? Number(triggerSeg.breathIndex) : null);
    const driftCount = securityEntries.reduce(
      (n, e) => n + (Array.isArray(e.yaoDrift) ? e.yaoDrift.length : 0), 0
    );
    return {
      blocked,
      byBreath,
      bySegment,
      atBreath: Number.isFinite(atBreath) ? atBreath : null,
      conflict,
      driftCount
    };
  }

  /**
   * ★★T-05 / B2甲-0（Y-B1=甲 · P1-20261021-B2 §一 B2-1~B2-3）· **变爻见证（witness）纯函数**
   *
   * 只在**权威面** `metadata.breathSecurity[].mutationTriggered===true` 时产 witness
   * （B1 同源判据的 breath 支；普通失位 `yaoDrift` / 无触发 / 旧珠 ⇒ **null**）。
   * 内容全部**搬运已有读数**，不新算判据：atBreath=触发条 breathIndex；tension=finalResidualQi.tension；
   * preState/postState=触发条 `yaoTrigger` 同源副本；characterIds=同行 NPC（Y-15 唯一解析）。
   * ★`triggerPosition:'来复'` 只是**原始读数**，绝不能当 0–5 爻位（落爻由辰凝 AI 裁）。
   * ★只挂 `metadata.*`（Mixed）；`movementMeta`/`beadManifest` 是 strict（写了也会被剥）。
   *
   * @param {Object} bead 玩家移动珠
   * @param {Object} [opts] `{sealTrigger, sealedAt}`
   * @returns {Object|null} witness（无触发 ⇒ null；不编）
   */
  static _buildYaoWitness(bead, { sealTrigger = 'unknown', sealedAt = null } = {}) {
    const b = bead || {};
    const meta = b.metadata || {};
    const mm = b.movementMeta || {};
    const security = Array.isArray(meta.breathSecurity) ? meta.breathSecurity : [];
    const triggerEntry = security.find(e => e && typeof e === 'object' && e.mutationTriggered === true) || null;
    if (!triggerEntry) return null;   // ★只认权威面 mutationTriggered；普通失位不产见证

    const yaoTrigger = (triggerEntry.yaoTrigger && typeof triggerEntry.yaoTrigger === 'object') ? triggerEntry.yaoTrigger : {};
    const tensionRaw = meta.finalResidualQi ? Number(meta.finalResidualQi.tension) : null;
    const atBreath = Number(triggerEntry.breathIndex);
    return {
      schemaVersion: 1,
      triggered: true,
      atBreath: Number.isFinite(atBreath) ? atBreath : null,
      tension: Number.isFinite(tensionRaw) ? tensionRaw : null,
      triggerKind: triggerEntry.kind || 'mutation',
      preState: yaoTrigger.preState || '',
      postState: yaoTrigger.postState || '',
      // ★原始读数：'来复' 是爻位字符串，不是 0–5；永不进 recordHoutianDrift
      triggerPosition: '来复',
      sourceBeadId: b.entryId || null,
      sharedMovementBeadId: null,     // 派生后补（seal ③ 后幂等 $set）
      characterIds: this._resolveCompanionCharacterIds(b),
      playerId: b.ownerId != null ? String(b.ownerId) : null,
      pathHexagram: String(mm.pathHexagram || ''),
      fromScene: String(mm.startScene || ''),
      toScene: String(mm.endScene || ''),
      sealedAt: sealedAt || new Date().toISOString(),
      sealTrigger: sealTrigger || 'unknown'
    };
  }

  /**
   * 奇数息安检点（元册 27 §2.2 五安检点）
   * 初息·纳象 / 三息·本命 / 五息·大势 / 七息·变息 / 九息·收象
   * ★不调大模型，只跑后端规则引擎
   */
  static _runSecurityPoint(breathIndex, { securityCtx = {}, residualQi, pathHexagram }) {
    switch (breathIndex) {
      case 1: {
        // 初息·纳象：定初始卦象 + 纳入共振珠（这一步决定"这一辰炼什么丹"）
        const initialHexagram = securityCtx.pathHexagram || pathHexagram || securityCtx.macroTrend?.hexagram || '';
        const resonance = Array.isArray(securityCtx.resonanceBeads) ? securityCtx.resonanceBeads : [];
        // §1.5 文案诚实性（判例「不许谎报」）：两套文案——有共振报真读数，
        // 无共振显式说「此辰无共振可取」（不再印「纳共振 0 珠」这种像故障的读数）
        const naxiangText = resonance.length === 0
          ? `初息·纳象：场域卦「${initialHexagram || '未明'}」，此辰无共振可取，象自独立。`
          : `初息·纳象：场域卦「${initialHexagram || '未明'}」，纳共振 ${resonance.length} 珠，此辰炼此象。`;
        return {
          breathIndex,
          kind: 'initial',
          initialHexagram,
          resonance: resonance.map(b => b.summary || b.entryId || String(b)).slice(0, 5),
          passed: !!initialHexagram,
          text: naxiangText
        };
      }
      case 3: {
        // 三息·本命安检：草稿余气与各同行者本命五行是否相生（相克 = 失位）
        const toneEl = residualQi?.elementalToneElement || '';
        const drifts = [];
        for (const [pid, el] of Object.entries(securityCtx.participantElements || {})) {
          if (!toneEl || !el) continue; // 缺数据不硬判
          const row = WUXING_MATRIX[el];
          if (row && ([...(row['我克'] || []), ...(row['克我'] || [])].includes(toneEl))) {
            drifts.push({ participantId: pid, element: el, toneElement: toneEl });
          }
        }
        const drift = drifts.length > 0;
        return {
          breathIndex,
          kind: 'bazi',
          passed: !drift,
          yaoDrift: drift ? drifts : undefined,
          text: drift
            ? `三息·验象：本命${drifts[0].element}与余气${toneEl}相克，象失其位，下一息修正。`
            : '三息·验象：本命当位，气脉相生。'
        };
      }
      case 5: {
        // 五息·大势安检：草稿与大势/天象是否同气（不合 → 降权 macroToneMismatch）
        const macroEl = securityCtx.macroTrend?.toneElement || '';
        const toneEl = residualQi?.elementalToneElement || '';
        let mismatch = false;
        if (macroEl && toneEl) {
          const row = WUXING_MATRIX[macroEl];
          mismatch = !!(row && ([...(row['我克'] || []), ...(row['克我'] || [])].includes(toneEl)));
        }
        return {
          breathIndex,
          kind: 'macro',
          passed: !mismatch,
          macroToneMismatch: mismatch || undefined,
          text: mismatch
            ? `五息·验象：大势「${securityCtx.macroTrend.hexagram || macroEl}」与余气不合，降权待调。`
            : '五息·验象：与大势同气，象得其时。'
        };
      }
      case 7: {
        // 七息·变息安检（来复位）：爻变检测——累计张力越阈 ⇒ 突变触发
        const tension = residualQi?.tension || 0;
        const triggered = !!securityCtx.forceMutation || tension >= this.MUTATION_TENSION_THRESHOLD;
        return {
          breathIndex,
          kind: 'mutation',
          passed: true,
          mutationTriggered: triggered,
          yaoTrigger: {
            triggered,
            yaoPosition: triggered ? '来复' : '',
            preState: triggered ? (residualQi?.elementalTone || '旅途') : '',
            postState: triggered ? '变境' : ''
          },
          text: triggered
            ? `七息·来复：回视初息，爻位突变（张力 ${tension.toFixed(2)}），象入变境。`
            : '七息·来复：回视初息，药材未偏，象仍当位。'
        };
      }
      case 9: {
        // 九息·收象：汇总全珠余气，封珠留余气（作为下一颗珠子的初始条件）
        return {
          breathIndex,
          kind: 'final',
          passed: true,
          finalResidualQi: { ...residualQi },
          text: '九息·收象：阳极封顶，此辰之象已成，余气封存，留待来珠。'
        };
      }
      default: {
        // 3/5/7/9 之外的奇数息不会落入本函数（奇偶分流保证）；防御性兜底
        return {
          breathIndex,
          kind: 'generic',
          passed: true,
          text: `第${breathIndex}息·验象：象仍当位。`
        };
      }
    }
  }

  /**
   * 余气传递（元册 27 §3）：每息闭合时，不留文本，留余气
   * 从生成本提取 elementalTone（五行气场）与 tensionDelta（关系场张力变化）
   *
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-3 · **玩家输入也吃**（雷 §14.4 定音：
   *   「余气投影**也要吃玩家输入**（他说的话会改变气氛）」）。
   *
   * 做了什么：除了 AI 正文的五行字与 `semanticTag`，**也**看玩家这一息的原话：
   *   · 五行字：与正文**同一个正则** `/金|木|水|火|土/`（不新造词表）；
   *   · 情绪：与正文**同一套映射** `MovementBeadEngine._detectSemanticTag` +
   *     同一个张力增量（tension/combat +0.2 · bond/intimate -0.1，见 `_semanticTagTensionDelta`）。
   *
   * ★★克制口径（为什么不是"两边各加一次"）：正文与玩家原话经常描述**同一件事**
   *   （AI 已经把玩家的话写进叙事），两边都加就会一次呼吸 +0.4 —— 未实测前这会悄悄
   *   改变爻变触发节奏（`MUTATION_TENSION_THRESHOLD`）。所以本批取**正文优先、输入补位**：
   *   · 正文已经给出五行字 ⇒ 不再用输入里的（同一息只有一个"气"）；
   *   · 正文的语义标签已经是 tension/combat/bond/intimate ⇒ 不再叠加输入的情绪；
   *   · 正文是中性（`move`）⇒ 输入的情绪才算数。
   *   ★被放弃的方案①：求和 —— 简单，但同一事件被计两次（节奏漂移，且不可归因）。
   *   ★被放弃的方案②：给输入单设一套词表/热度 —— 那是"新造规则"，而雷要的是**最小可行**；
   *     实测若发现"玩家的话没被听见"，先调 `RESIDUAL_QI_POLICY`，再谈词表。
   *   ★被放弃的方案③：把输入拼进 `text` 再跑一次正则 —— 也能复用同一套，但会把"余气来源"
   *     糊成一段（将来要看"这句是不是玩家推的"就没法判）；这里显式分开、注释写明优先级。
   *
   * @param {Object} residualQi 本息之前的余气
   * @param {Object} p
   * @param {String} p.text AI 正文（本息）
   * @param {String} p.semanticTag AI 正文的语义标签
   * @param {String} [p.playerInput] 玩家本息原话（乙-3；空/开关关 ⇒ 不参与）
   */
  static _passResidualQi(residualQi, { text = '', semanticTag = '', playerInput = '' } = {}) {
    const qi = { ...residualQi };
    const elMatch = String(text).match(/金|木|水|火|土/);
    if (elMatch) {
      qi.elementalToneElement = elMatch[0];
      qi.elementalTone = `${elMatch[0]}气渐显`;
    }
    // ★把"标签 → 增量"抽成一处：正文与玩家输入**共用**同一套映射（不复制 if/else）
    let delta = this._semanticTagTensionDelta(semanticTag);

    if (this.RESIDUAL_QI_POLICY.INCLUDE_PLAYER_INPUT) {
      const input = String(playerInput == null ? '' : playerInput).trim();
      if (input) {
        // ① 五行字：正文没有时才补位（同一息只有一个"气"）
        if (!elMatch) {
          const inputEl = input.match(/金|木|水|火|土/);
          if (inputEl) {
            qi.elementalToneElement = inputEl[0];
            qi.elementalTone = `${inputEl[0]}气渐显`;
          }
        }
        // ② 情绪：正文是中性时才补位（正文是 tension 时，玩家再喊"杀气"不该翻倍）
        if (!delta) {
          delta = this._semanticTagTensionDelta(MovementBeadEngine._detectSemanticTag(input));
        }
      }
    }

    qi.tension = Math.max(0, Math.round(((qi.tension || 0) + delta) * 100) / 100);
    return qi;
  }

  /**
   * ★乙-3 · 语义标签 → 余气张力增量（**唯一映射**；原 `_passResidualQi` 里的 if/else 原样搬来）。
   *
   * 为什么抽出来：本批起"正文标签"与"玩家输入的标签"都要折成同一个增量；复制一份 if/else
   *   就是"同值不同源"（将来调 -0.1 只改到一半）。抽出后两条来源共用**同一处**数值。
   * ★为什么数值留在这里、不搬进常量块：它们是 `元册 27` 的既有阈值（改前就在函数体里），
   *   本批只做"不复制"，不借机改既有语义（build-with-docs ⑦ 发现即登记）。
   */
  static _semanticTagTensionDelta(semanticTag) {
    if (semanticTag === 'tension' || semanticTag === 'combat') return 0.2;
    if (semanticTag === 'bond' || semanticTag === 'intimate') return -0.1;
    return 0;
  }

  /**
   * 安检上下文收集（本命五行 / 大势天象 / 共振珠）
   * 缺数据不硬判（判例㉖）：收集不到的维度留空，安检点自然降级为「无据不判」
   *
   * S1（TD-20260915-MOVEMENT-UNBLOCK1）：`resonanceBeads` 此前**恒 []**（空壳——写了·读了·
   * 检查过·恒空），初息·纳象「纳共振 N 珠」恒 0。此处接线到**唯一权威**共振召回
   * `ChronicleQueryEngineV2.xiangResonance`（照 promptAssembler `assembleYaoProfile` 共振召回段（原 :970-1027）生产口径），
   * **不另造第二套召回**（判例「影子权威」）。
   */
  static async gatherSecurityContext({ gameId, saveId, characterId, pathHexagram, gameTime }) {
    const ctx = {
      pathHexagram: pathHexagram || '',
      participantElements: {},
      macroTrend: null,
      resonanceBeads: [],
      gameTime: gameTime || null
    };
    try {
      if (characterId) {
        const character = await Character.findById(characterId).lean();
        // 本命五行 = 日主天干五行（baziEngine 排盘产物，TG_ELEMENT 为唯一权威映射）
        const dayGan = character?.mingPan?.bazi?.day?.gan;
        const el = dayGan ? BaziEngine.CONSTANTS.TG_ELEMENT[dayGan] : null;
        if (el) ctx.participantElements[characterId] = el;
      }
    } catch (e) {
      Logger.warn('[PlayerMovementBeadService] 本命五行收集失败（降级为无据不判）:', e.message);
    }
    try {
      // 大势天象：存档当前天象（有则取，无则空）
      const save = await UserSave.findById(saveId).lean();
      const celestial = save?.data?.worldState?.celestial;
      if (celestial?.currentHexagram || celestial?.dominantHexagram) {
        ctx.macroTrend = {
          hexagram: celestial.currentHexagram || celestial.dominantHexagram,
          toneElement: celestial.element || ''
        };
      }
    } catch (e) {
      Logger.warn('[PlayerMovementBeadService] 大势天象收集失败（降级为无据不判）:', e.message);
    }
    try {
      // 共振珠召回（本辰场域卦 = 「这一辰炼什么丹」的问象；pathHexagram 为空 ⇒ 不查·保持 []）
      // 惰性 require：防与 chronicleQueryEngineV2 形成循环依赖（照 promptAssembler `assembleYaoProfile` 的惰性 `require('./chronicleQueryEngineV2')`（原 :972）先例）
      // ★N1 勘误（P3 反核 · 2026-09-15）：chronicleQueryEngineV2 `module.exports = ChronicleQueryEngineV2`（类本身·原 :3221），
      //   **无命名导出** ⇒ 早先的 `const { ChronicleQueryEngineV2 } = require(...)` 取到 undefined
      //   （生产恒走 catch、空壳仍在）。此处改为**默认导出**（全仓 19 处同写法）。
      const engine = require('./chronicleQueryEngineV2');
      const resonanceBeads = await this._collectResonanceBeads({
        gameId, saveId, pathHexagram: ctx.pathHexagram, engine
      });
      ctx.resonanceBeads = resonanceBeads;
      try {
        const { probe } = require('../utils/probeLogger');
        probe('playermove-naxiang', `卦=${pathHexagram || '-'} 纳象=${resonanceBeads.length} 首珠=${resonanceBeads[0]?.summary || '-'}`);
      } catch (_) { /* 埋点静默 */ }
    } catch (e) {
      // 降级不硬判（判例㉖）：纳象失败绝不连带移动珠落库失败
      Logger.warn('[PlayerMovementBeadService] 共振珠召回失败（降级为无据不判）:', e.message);
    }
    return ctx;
  }

  /**
   * S1 · 纳象共振召回（调用唯一权威 · 不另算）
   *
   * 查询珠 = **合成珠** `{ _id: null, yaoProfile: { hexagram: pathHexagram } }`
   * （本辰场域卦即问象；合成珠无 _id ⇒ 不传 excludeBeadId）。
   * options 与 promptAssembler `assembleYaoProfile` 的 `xiangResonance` options（原 :977-983）逐字一致，唯 maxResults: 5
   * （对齐初息纳象 `.slice(0, 5)`）；score 取自 resonanceScores，不自算。
   *
   * @param {Function} params.engine - chronicleQueryEngineV2 的**默认导出**（类本身，挂有
   *   `xiangResonance` 静态方法）。★不得写成命名解构（该模块无命名导出 · 见 N1 勘误）
   * @returns {Promise<Array<{beadId, entryId, summary, hexagram, score}>>} 顺序 = xiangResonance 返回顺序
   */
  static async _collectResonanceBeads({ gameId, saveId, pathHexagram, engine }) {
    // pathHexagram 空 ⇒ 无问象可问，不查（降级为「此辰无共振可取」）
    if (!pathHexagram) return [];

    // ★★★BATCH K（N10 · 雷 2026-09-18 放行）：**删除兜底死码**。
    //   判据（2026-09-18 逐条复核·判例④-4「单点必红之前先判死代码」）：
    //     · `_collectResonanceBeads` 全仓**唯一调用方** = `gatherSecurityContext`（原 :535·本文件），
    //       而该处（原 :534）已自行 `require('./chronicleQueryEngineV2')` 并**恒传 `engine`** ⇒
    //       旧写法 `engine || require(...)` 的右支**永不执行**，且与调用方的 require **重复同一份**；
    //     · 零测试直调本方法（`grep _collectResonanceBeads` = 仅定义 + 该唯一调用点）。
    //   ⇒ 旧兜底 = "写了没人走"的死分支，且它**掩盖了真实契约**（本方法**要求** engine 必传）。
    //   ★删后**不静默**：缺 engine ⇒ **响亮抛错**（由 `gatherSecurityContext` 的 catch 降级为
    //     「此辰无共振可取」+ `Logger.warn`），而不是拿 `undefined.xiangResonance` 崩在深处
    //     （判例③-2 失败必须响亮；判例④-4 死亡兜底会让"单点必红"失效）。
    if (!engine || typeof engine.xiangResonance !== 'function') {
      throw new TypeError(
        '[PlayerMovementBeadService] _collectResonanceBeads 缺少 engine —— '
        + '须传入 chronicleQueryEngineV2 的**默认导出**（类本身·挂有 xiangResonance 静态方法）'
      );
    }
    const engineRef = engine;

    const resonanceResult = await engineRef.xiangResonance({
      gameId,
      saveId,
      queryBead: { _id: null, yaoProfile: { hexagram: pathHexagram } },
      options: {
        maxResults: 5,
        minScore: 0.3,
        layers: ['sameHexagram', 'generating', 'yaoPosition', 'complementary'],
        timeDecay: true
      }
    });

    const beadIds = Array.isArray(resonanceResult?.beads) ? resonanceResult.beads : [];
    if (beadIds.length === 0) return [];

    // 二次查询补摘要（照 promptAssembler `assembleYaoProfile` 的二次查询补摘要段（原 :991-1022）的做法）
    const beadDocs = await ChronicleV2.find({ _id: { $in: beadIds } })
      .select('summary yaoProfile spacetime')
      .lean();

    const scoreMap = new Map();
    if (Array.isArray(resonanceResult.resonanceScores)) {
      for (const rs of resonanceResult.resonanceScores) {
        scoreMap.set(rs.beadId, rs.totalScore);
      }
    }

    return beadIds
      .map(beadId => {
        const doc = (beadDocs || []).find(d => {
          const idStr = d._id?.toString?.() || d._id;
          return idStr === beadId;
        });
        if (!doc) return null;
        return {
          beadId,
          // ★N3（P3 反核）：读侧 `_runSecurityPoint` 初息·纳象 fallback 链（原 :336）认的是 `entryId`（`b.summary || b.entryId || String(b)`）。
          //   本形状若只给 `beadId`，summary 为空串时（models/chronicle-v2 `objective.summary`（原 :619）default ''）会回落到
          //   `String(b)` ⇒ 文案印 `[object Object]`。读侧不许动（施工令 §1.4）⇒ 在此**同时提供 entryId**。
          entryId: beadId,
          summary: doc.summary || '',
          hexagram: doc.yaoProfile?.hexagram || '',
          score: scoreMap.get(beadId) || 0
        };
      })
      .filter(Boolean);
  }

  // ═══════════════════════════════════════════════════════════
  // S4 · 截断 = 闭而未断（续写：开新珠引用旧珠作为前因）
  // ═══════════════════════════════════════════════════════════

  /**
   * 查找同一路径上最近的截断珠（isIncomplete=true）
   * ★时间轴统一复用：按 toTotalYears(spacetime) 降序取最新（config/time-hierarchy.js）
   */
  static async findIncompleteOnPath({ gameId, saveId, playerId, fromScene, toScene }) {
    if (!gameId || !saveId || !fromScene || !toScene) return null;
    const beads = await ChronicleV2.find({
      gameId,
      saveId,
      beadType: 'movement',
      ownerType: 'player',
      ownerId: playerId,
      'movementMeta.isIncomplete': true,
      'movementMeta.startScene': fromScene,
      'movementMeta.endScene': toScene
    }).lean();
    if (!beads || beads.length === 0) return null;
    return beads.slice().sort((a, b) => toTotalYears(b.spacetime) - toTotalYears(a.spacetime))[0];
  }

  /**
   * 续写（闭而未断）：玩家再次经过同一路径 → 开新珠，引用旧珠作为前因
   * 「那日你说到一半……」——闭合的是珠，未断的是缘
   */
  static async resumeMovement(params) {
    const prev = await this.findIncompleteOnPath(params);
    if (!prev) return null;
    const bead = await this.createCompanionMovement({
      ...params,
      prevBeadId: prev.entryId
    });
    try {
      const { probe } = require('../utils/probeLogger');
      probe('playermove-resume', `续写=${bead?.entryId || '-'} 前因=${prev.entryId} 旧息=${prev.movementMeta?.breathCount || '-'} 档=${String(params.saveId || '').slice(-8)}`);
    } catch (_) { /* 埋点静默 */ }
    return { bead, prevBeadId: prev.entryId, prevBreathCount: prev.movementMeta?.breathCount || 0 };
  }

  // ═══════════════════════════════════════════════════════════
  // S5 · 同行者视角（凝练时按角色分组，旁观者不凝练）
  // ═══════════════════════════════════════════════════════════

  /**
   * 按角色分组的视角摘要（设计定稿 v1.0 §10.3）
   * 象的转生（META-EXTENSION）：同行者的视角摘要不是复制，而是转生——
   * 每个参与者从同一颗辰珠的 segments 中凝出自己的视角；旁观者不凝练。
   *
   * @param {Object} bead - 移动辰珠（含 movementMeta.participants / segments）
   * @param {String[]} bystanders - 旁观者 id 列表（声明用，不凝练）
   * @returns {{ perspectives: Object<String,String>, bystandersExcluded: String[] }}
   */
  static condensePerspectives(bead, { bystanders = [] } = {}) {
    const participants = bead?.movementMeta?.participants || [];
    const segments = bead?.movementMeta?.segments || [];
    const perspectives = {};
    for (const pid of participants) {
      const phaseArc = segments.map(s => s.phase).filter(Boolean).join('→');
      const firstText = (segments[0]?.text || '').substring(0, 40);
      const lastText = (segments[segments.length - 1]?.text || '').substring(0, 40);
      perspectives[pid] = segments.length > 0
        ? `${segments.length} 息 · 相位弧 ${phaseArc} · 起「${firstText}」讫「${lastText}」`
        : '同行一程，无迹可凝。';
    }
    // 旁观者不凝练：只登记排除事实，不为其产出摘要
    const bystandersExcluded = bystanders.filter(b => !participants.includes(b));
    return { perspectives, bystandersExcluded };
  }
}

module.exports = PlayerMovementBeadService;
