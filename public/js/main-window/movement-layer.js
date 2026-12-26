/**
 * 移动辰珠「移动模式」—— 边走边聊（movement-layer.js）
 *
 * 依据：TD-20261019-MOVEFLOW-NARRATIVE（乙-3）· ★TD-20261019-MOVE-QMZ C1.5（层合并 + 语音节奏）
 *
 * ── 雷 2026-10-19 的驳回（本文件的立身之本）─────────────────────────────────
 *   「我看到的你改造后的框体。我觉得你的改造**还是在新建一个对话框体**……
 *    但却造成了**更多的问题**，例如**对话的语音被覆盖**，造成了**体验感的割裂**。
 *    **没有用到我们成熟的 main-window.html 的对话框的架构思路**。而是**自己搞了一套新的**。」
 *   ⇒ ★诚实回答：**不必新建，是偷懒**。移动与对话的差异是**模式差异**（按钮文案/进度行/来源标），
 *     **不是层差异** ⇒ 同一个 `#dialogue-layer` 切 `data-mode` 就够。
 *
 * ── 本模块现在只做四件事 ────────────────────────────────────────────────────
 *   ① 把 `/api/movement/open` 的回包（首息 + 进度 + 能否结束）铺进**对话层**（`#dialogue-text` 等）
 *   ② 「继续」= `POST /advance {action:'continue', playerInput?}`（沉默=继续，有输入才带）
 *   ③ 「到此为止」= `POST /advance {action:'end'}`（语义同 `#dialogue-close` 的"封珠并推进"）
 *   ④ 封珠/抵达 ⇒ 短暂遮罩 + **退出移动模式** + 交给 `panels.refreshAfterExternalMove` 追上后端已迁的位置
 *
 * ── ★★C1.5 改了什么（对照总纲 §7.4 六件）─────────────────────────────────
 *   1 删 `#movement-layer`，改 `#dialogue-layer[data-mode="movement"]`（`setLayerMode`）
 *   2 文本/输入/折叠**复用** `#dialogue-text` / `#dialogue-input` / `#dialogue-collapse-btn`
 *     （折叠由 interactions.js 那条既有处理器管 —— 本模块**一行折叠代码都不写**）
 *   3 「继续/到此为止」**复用** `#dialogue-send` / `#dialogue-close`（只改文案，不改结构）
 *   4 进度行是 `.dialogue-header` 内的**附加行**（HTML 里就在那里，默认 CSS 隐藏）
 *   5 ★语音**一段播完再下一段**  ← ★★**P5 已整条删除**（见下面 P5 段：正解是"让显示层自己派"）
 *   6 纯逻辑（进度/来源标/四种 409/防双点）**保留**，渲染目标换成对话层 DOM
 *
 * ── ★★C1.6 改了什么（MASTER-20261019-MOVEFLOW-QMZ §8.5 · 本文件的第三次收敛）──────
 *   【一句话】★移动的**每一段**都走对话珠的推进器（`advanceDialogue` + 按模式的队列
 *   → `displayDialogueItem`），VRC 自动接上：发言人 / 表情 CG / 舞台聚焦 / 语音 / 缘相。
 *   1 正文不再自己铺：删 `revealBodyText`（不再 import `typewriteText`）——一拍多段
 *     **一次只出一条**，由 `showNextMovementPart()` → `advanceDialogue()` 出（清单⑤）
 *   2 `.speaker-name` 不再自己写：由 `displayDialogueItem` 按**当前这一条**的 VRC speaker 写
 *     （留着自写那行会把逐段换人盖成"整息一个名字"）
 *   3 新增 `state.movementQueue`（与 `dialogueQueue` **分开**，迁移期"对话队列原样留着"）
 *   4 回包后 `ingestMovementVRC()`（前端适配 vrc 形状）+ `enqueueNewMovementParts()` + `render()`
 *   5 ★审计息**入队前**滤掉（`movementNewPartItems` 前置①）：否则它会被铺上屏、被派预取配音
 *   6 「继续」：队列里还有没读完的段 ⇒ **只翻页、不发请求**（`/advance` 没有幂等键）
 *     ★★P4 已推翻第 6 条：翻页归点正文/空格/→，「继续」只剩"交出一息"一个功能（见下方 P4 段）。
 *
 * ── 为什么"少写很多"是对的 ────────────────────────────────────────────────
 *   段渲染/来源判定（`buildMovementSegmentsHtml`/`movementSegmentOrigin`）、弹层组件
 *   （`openMovementDialog`）、幂等键（`newClientRequestId`）**全部复用** `movement-dialog.js`；
 *   逐字显影/跳过/加载态**复用** `dialogue-service.js`（`advanceDialogue`→`displayDialogueItem`
 *   →`typewriteText` / `skipTypewriter` / `setLayerLoading`）；
 *   配音**只**走 `dialogue:voice` 事件口（`voice-service.js`）。
 *   复制品与原件必然漂移（本仓判例「单一入口·不另造」）。
 *
 * ── ★★P2 批（2026-10-19 雷第三次反馈 · 本文件的第二次收敛）─────────────────────
 *   A 旁白开关"点不动"：真因不在本文件，在 `ui-settings.js`（状态翻了、画面没读）——
 *     本文件只受影响：`narratorEnabled` 翻转后**配音立即停/开**，无需刷新。
 *   B **撤掉移动框里的三样"开发信息"**（进度行/来源标/各息回看）：
 *     雷：「这些**不用在 main-window.html 里看**，这些是**观测台内看的东西**」。
 *     ⇒ DOM 节点与写它们的 render 代码一并删除（不留"CSS 永藏"的假出口）；
 *       数据仍在 `/open` `/advance` 回包与珠子里，**观测台读库**（见 main-window.html 的 P2-B 注释）。
 *     ⇒ 想"随手看一眼"的出口 = `logMoveProbe()` 的 console 一行（侦察，不是 UI）。
 *   C **奇数息内部审计不进正文**（纳象/验象）：
 *     雷：「这些不用在正文显示，显示了显得**打断体验**。但要**做好埋点和侦察**」。
 *     ⇒ `movementIsAuditSegment()` 识别（新珠认 `audit` 标记、旧珠认语体），
 *       `movementBodyText()` 对审计返回 ''、`render()` 同时**不派配音**（否则变成"被念出来"）；
 *       埋点 = `auditProbeLine()` 与 `logMoveProbe()` 各一行（console；后端另有 `playermove-audit`）。
 *   D **`speaker-name` 显示真说话人**（旁白 / 银蕊 / 角色名），
 *     「行路 · 与X同行」搬到 `#movement-hint`（界面提示行，整程不变）。
 *     雷：「★speaker-name 显示真说话人（不是"行路 · 与银蕊同行"）……但行路与XX同行也需要提示，
 *          可以**放在界面上显示提示**。」
 *
 * ── ★★P3 批（2026-10-20 · P3 反核推翻清单，本文件的第四次收敛）──────────────
 *   ★依据：P3 反核回执"推翻/降级 5 条 + 新增未登记 1 条"。逐条落点：
 *   1 **点正文**：模式闸落到 `interactions.js`（移动 = 只跳显影、**不推进**）；本文件仍不绑 click
 *     ★★P4 已推翻这一条（同上：改"显影中跳 / 显影完按模式推进"，见下方 P4 段）。
 *   2 **收层还原**：`layerSnapshot` 扩到"正文/名字/情绪 + 头像 + 缘相点 + VRC 三格 + 聚焦"，
 *     收层先 `cancelTypewriter()` 再还（否则移动正文下一拍会把还回的正文盖掉）
 *   3 **跳显影不停声**：`skipTypewriter()` 在移动模式不派 `dialogue:voice-stop`（那会切断配音并让
 *     当时的串行链把 'pause' 当作落地 ⇒ 当场跳段）。★P5 之后串行链没了，这道模式闸**仍然要**：
 *     玩家点正文只是想跳过显影，没有任何理由把正在念的那一段掐断（同一条判据，原因少了一个）。
 *   4 **封珠那拍多段**：抵达前 `drainMovementQueueBeforeArrival()` 逐段补出（预算在 `MV` 表），
 *     预算内出不完 ⇒ 剩余段数如实写在提示行（改前是 900ms 后静默清队列）
 *   5 **不写对话历史**：移动段由 `dialogue-service.js` 的推进器按模式判（本条不在本文件）
 *   6 **emotion 误报**：移动侧否决（`backend/services/movementNarrative.js`，不动 `VRCLayer`）
 *
 * ── ★★P4 批（2026-10-20 中午 · 雷实测两条体验硬伤，本文件的第五次收敛）──────────
 *   雷原话：「你是让点那个**继续按钮**才能够继续，而不是说让我们**点击对话框就继续**……
 *            这样的话**容易误操作**，**继续按钮承载了两个功能**……
 *            虽然我要求隐去开发的**息数详细数据**，但**经过的息还是应该显示**，
 *            不然容易造成**体验上的迷茫**。」
 *   1 **点正文 = GALGAME 范式**：删掉 P3-1 那道"移动模式不推进"的闸，改"显影中跳 / 显影完按模式
 *     推进"（判据仍在 `dialogue-service.js` 的 `advanceDialogue` 一处；`interactions.js` 侧零模式判据）
 *   2 **「第 N 息」回到界面**：新增纯函数 `movementBreathText()` + `#movement-breath`（只 N，
 *     不写 M / 成数 / 尚余）—— 见 `MV.breathLabel` 与 `render()` 里的两行注释
 *   3 **「继续」回归单一功能**：删掉 `submit()` 里"队列非空 ⇒ 只翻页"那条闸（翻页归点正文/空格/→）
 *   ★本条不动语音/显影/收层还原（P3 那批的判据一条没改）。
 *
 * ── ★★P5 批（2026-10-20 晚 · 雷实测"问题2"：本文件的第六次收敛）────────────────
 *   雷原话：「我发现**语音会自动往下播放，像是默认开启了 auto 一样**，看下是不是代码耦合了。
 *            ★**理论上要翻页才会播放下一条语音**。」
 *
 *   ★【病根不是耦合，是**本层自己写的串行链**】C1.5 在这里加了一条 `dispatchMovementVoice`：
 *     一次 `render()` 把"一息"摊成 parts，逐段派 `dialogue:voice`、每段等回执再发下一段
 *     ⇒ 玩家不翻页，整息的段也会被自动念完 —— 这就是"像默认开了 auto"。
 *
 *   ★★【正解：**把派发权交回显示层**，不是"给链加闸"】
 *     `displayDialogueItem` 天然"显示几条派几次"：`advanceDialogue` 一次只 `shift` **一条** ⇒
 *     **一次翻页 = 一段 = 一次 `dialogue:voice`**，与对话珠**逐字同一条路**。
 *     改前移动侧传 `silentVoice:true`（显示不派），声音才落到本层那条链上；
 *     ★现在改为**不传** ⇒ 链（`dispatchMovementVoice` / `waitVoiceEnded` / `cancelMovementVoice`
 *     / `voiceChain` / `voiceChainSeq` / `movementVoiceBudgetMs` 及其四个 `MV` 等待上限）
 *     **整条删除**：没有第二个消费者，留着就是"两处各派一次"的复发土壤。
 *
 *   ★【本层还剩的配音职责只有一条：**停声**】`stopMovementVoice()`（审计息不许出声 / 收层与抵达
 *     不该带着声音走进下一个场景）。它走 `dialogue:voice-stop` 既有解耦口，不自造第二个出口。
 *   ★【为什么 `speedKey` 必须留着】"长段降档"是本层的判据（`movementTypewriterSpeedKey`），
 *     显影入口在 `displayDialogueItem` ⇒ 只能由调用方把结论递进去（见 `advanceDialogue` 的
 *     `displayOpts`）；删了这一格，220 字的长段会照 slow 档显影 17s。
 *
 * ── 硬纪律（前几批踩出来的，逐条对应代码里的 ★）────────────────────────────
 *   ★防重复点击：`/movement/advance` **没有请求级幂等键**（P3 实读）⇒ 点击后立刻 disable，
 *     回包后恢复；再加一道 `ctx.busy` 闸（双击在 `await` 之前就命中）。
 *   ★四种 409 必须分流（`MOVEMENT_CEILING_REACHED` / `MOVEMENT_NOT_OPEN` /
 *     `MOVEMENT_ADVANCE_CONFLICT` / `MOVEMENT_CONDENSED`）—— 见 `movementErrorPlan`。
 *   ★第 9 息收到输入但珠已封 ⇒ **不许静默吞掉玩家刚说的话**（P2 登记：`consumedAtBreath` 永为 null）。
 *   ★"别写太死"：时长/文案/等待上限全收在下面的 `MV` 表里。
 *   ★"别写太死"的边界：**加载文案不在这里** —— 它静态写在 main-window.html 里，
 *     由 CSS 按 `data-mode` 二选一（见 `movement-layer.css` §4）。本模块不写任何 HTML 文字。
 */

import { movementApi } from './api.js?v=84';
import { state, setState } from './state.js?v=84';
import {
    setLayerMode as setSharedLayerMode,
    writeLayerSnapshot,
    readLayerSnapshot,
    consumeLayerSnapshot
} from './layer-mode.js?v=84';
import { playBriefMask } from './scene-transition.js?v=84';
// ★呈现**不自己写**——逐字显影/加载态全部调对话珠那套现成件
//   （判例「整个链路都做好了，不要放着不用重新搞一套新的」）。
//   · setLayerLoading：加载态（对话层与本层共用的**唯一**一份实现）
//
// ★★C1.6（MASTER-20261019-MOVEFLOW-QMZ §8.5.3-⑤）：**正文也不再自己铺** ——
//   改调对话珠的**推进器** `advanceDialogue()`（它内部才调 `displayDialogueItem` → `typewriteText`）。
//   ★为什么连 `typewriteText` 都不再 import：本模块现在**一次都不直接显影** ——
//     `displayDialogueItem` 里已经带着"显影 + 旁白净化 + 情绪 + 缘相 + 舞台聚焦 + 写对话历史"这一整串；
//     自己再调一次 `typewriteText` 就绕过了其中五项（正是本批要终止的"另建一套"）。
//   ★为什么不是"在本模块里调 displayDialogueItem"（清单⑤的字面）：一拍多段要**一次出一条**，
//     而"shift + 显示 + 记档 + 预取"这套顺序只有 `advanceDialogue` 一处实现 ⇒ 本模块只负责
//     "把 VRC 备好、把拍子交给按模式的队列"，**显示只有一条路**（两条路就会两条派发口 ⇒
//     同一句被念两遍 / 互相打断，那正是前置②要堵的）。
//     ★★P5 之后这句话**更强了**：声音也归那一条路（显示几条派几次），本模块连"派"都不再碰。
//   ★被放弃的方案：在本模块再写一份 `shift + displayDialogueItem` —— 两份"一次出一条"的实现，
//     下一步就会一份改了 opts、另一份忘了（判例：单一入口·不另造）。
// ★C1.5 遗留不变：**"点正文跳过显影"也不在本模块绑** —— 那枚正文与对话模式是同一个元素，
//   归 `interactions.js` 那条既有 handler（它先判 `state.typewriterActive` 再 skip）。
//   故这里**不 import** `skipTypewriter`（导入了却不用 = 死引用，比没写更误导）。
import { setLayerLoading, advanceDialogue, cancelTypewriter } from './dialogue-service.js?v=84';
// ★★C1.6（§8.5.3-②）：移动回包没有 `vrc` ⇒ 前端把 `segments[].parts` 适配成 vrc 形状，
//   再由适配器内部调**现成的** `ingestVRC`（归一、舞台、情绪全走对话珠那一套）。
import { ingestMovementVRC } from './vrc-adapter.js?v=84';
// 舞台聚焦（说话人高亮）：移动模式只有一个同行者，开层时把焦点交给他/她
import { updateStageFocus } from './renderer.js?v=84';
// 玩家设置面板的逐字档位（★移动模式自动继承，不另设一套速度设置）
import { TYPEWRITER_SPEEDS } from './config.js?v=84';
import {
    movementSegmentOrigin,
    openMovementDialog,
    closeMovementDialog,
    newClientRequestId
} from './movement-dialog.js?v=84';
// ★P2-B（雷 2026-10-19 「这些不用在 main-window.html 里看，这些是观测台内看的东西」）：
//   本模块**不再 import** `buildMovementSegmentsHtml` —— 那是"各息回看"折叠条的 HTML 生成器，
//   已随三样开发信息一起撤出玩家界面。★它没有变成死件：地图窗口（`map-window.js`）仍消费它，
//   且观测台读同一批 `movementMeta.segments[]`。这里删 import 而不是"留着不用"
//   （导入了却不调用 = 死引用，比没写更误导后来者）。

// ══════════════════════════════════════════════════════════════════════════
// ★可调常量（"别写太死"：改时长/文案只动这一张表）
// ══════════════════════════════════════════════════════════════════════════
const MV = {
    // 进入/离开的"短暂遮罩"（雷定音：现阶段用短暂遮罩替代半透明显景；皮影过场是后续专批）
    maskMs: 320,
    // 抵达前让最后一段留在屏上（玩家看得完，再被遮罩带走）
    arrivalHoldMs: 900,
    // 「到此为止」而输入框里还有话 ⇒ 额外留一会儿，够读完"没有写进这一程"那句
    endDraftHoldMs: 2200,

    // ══ ★★P3-4（2026-10-20）：封珠/抵达前"把还没出的段出完"的预算 ═══════════════
    // 【改前的病】`render()` 一拍只出第 1 条；`finishArrival` 睡 `arrivalHoldMs` 后
    //   `resetMovementDom()` 直接把队列其余段清掉 ⇒ 第 2..N 条的正文**从未上屏**、
    //   它们的配音也没派（P3 新增未登记项：正文+配音都被静默截断）。
    // 【裁定】**出完**（逐段留时间），不是"到此为止、剩余不入正文"——
    //   正文是这一程的产出，丢一段就是玩家白走一息；代价只是抵达前多留几秒。
    //   ★兜底：预算内出不完 ⇒ 剩余段数**如实写进提示行**（不静默），回看走「经历」。
    // 【别写太死】每段至少留 `arrivalPartDwellMs`、最多等 `arrivalPartDwellMaxMs`
    //   （显影比这更慢 ⇒ 到上限就翻下一条：抵达是硬节奏，不让遮罩无限等）。
    //   整次补出最多 `arrivalDrainMaxParts` 段 / `arrivalDrainMaxMs` 毫秒，轮询 `arrivalPartPollMs`。
    arrivalPartDwellMs: 900,
    arrivalPartDwellMaxMs: 4200,
    arrivalPartPollMs: 80,
    arrivalDrainMaxParts: 3,
    arrivalDrainMaxMs: 9000,
    // 剩余段的如实告知（`n` = 没来得及展开的段数）
    arrivalLeftover: (n) => `还有 ${n} 段没来得及展开，可在「经历」里回看这一程。`,

    // ── 文案（只收"移动模式自己的话"）──
    // ★"结束对话"/"发送"的原文**不在这里**：它们在 HTML 里，进移动模式前由 `captureOrigin()`
    //   从 DOM 读一遍存档、退出时原样还原 ⇒ 一处权威（HTML），不会出现"两处文案各改一半"。
    titleIdle: '行路',
    // ★★P2-D（雷 2026-10-19）：这句**不再进 `.speaker-name`**，改由 `#movement-hint` 承载。
    //   雷：「★speaker-name 显示真说话人（不是"行路 · 与银蕊同行"）……但行路与XX同行
    //        也需要提示，可以放在界面上显示提示。」
    //   ★第二参 `dest` 可选（有就顺带写出目的地）：目的地是**已知事实**（`ctx.toSceneName`），
    //     不是编的；缺省只写"与X同行"，与雷原话逐字一致。
    titleWithCompanion: (name, dest) => `行路 · 与${name}同行${dest ? ` · 往「${dest}」` : ''}`,
    // ★★P4（2026-10-20 · 雷中午实测）：「第 N 息」—— ★**只写 N**。
    //   雷原话：「虽然我要求隐去开发的**息数详细数据**，但**经过的息还是应该显示**，
    //            不然容易造成**体验上的迷茫**，还是说，你加了我没看到？」
    //   ⇒ ★不写 `/M`（估算总息）、不写「已行几成」、不写「尚余几息」——那三样是**开发的读数**
    //     （估算/进度算法），观测台与 `[MOVE-侦察]` 那行里都能看（`movementProgressText` 仍归它们）。
    //   ★别写太死：措辞只此一处（改「第 N 息」→「第N息」不动任何判据）。
    breathLabel: (n) => `第 ${n} 息`,
    continueLabel: '继续',
    continueBusy: '…',
    endLabel: '到此为止',
    endTitle: '到此为止（封珠并抵达）',
    inputPlaceholder: '想说的话（留空＝不开口，继续走）…',

    // ★C1：旁白的**唯一**词（后端 `NARRATION_SPEAKER` / `voice-service` 同词）。
    //   放常量表是"别写太死"：将来若要改成「叙述」「画外音」，只改这一处
    //   （但★后端与 voice-service 也要同改 —— 三处同词是契约，不是巧合）。
    narrationSpeaker: '旁白',

    // ══ ★★C1.6 前置③：缘相 dots（`#dialogue-layer .resonance-dot`，全页 3 枚）═══════════════
    // 【判了什么】**接受恒值**，不是"后端补一版"。理由三条（逐条可核）：
    //   ① 移动回包里**没有**"缘相强度"这一格：`/open` 的 `bead.resonance` 是**纳象珠数组**
    //      （`projectNaxiang` 投影 summary/hexagram/score），`resonanceCount` 是**珠数**；
    //      而对话珠的 `item.resonance` 是**1~3 的强度档**（`dialogueService.js:1806`
    //      `vrc.dialogue_meta.resonance || (有卦?2:1)`）——**两者不是同一个量纲**。
    //      ★把"纳了 N 颗珠"当"缘相 N 级"就是自造第二套口径（判例㉑ 单一出处）。
    //   ② 恒 2 与对话珠在"VRC 没给 resonance"时的兜底**同值**（同上 `?:2`）⇒ 玩家不会看到
    //      "走路 3 颗、说话 2 颗"的跳变（观感一致，比"看起来很用心"的伪映射更诚实）。
    //   ③ 真要差异化，正解是**后端在 `movementMeta` 给出与 VRC 同源的 1~3 档**（前端只透传一行）
    //      —— 那要改回包契约 + 重启后端，本批禁重启 ⇒ **登记为候定音**（回执 §七）。
    // 【为什么不写死成 `item.resonance ?? 2` 里的字面量】"别写太死"：将来后端给了档位，
    //   只需把这一格换成本程读数（`ctx.resonance`），判据与句式都不用动。
    resonanceDots: 2,

    // ══ 逐字显影（一息正文不再"一次铺完"）══════════════════════════════════
    // 显影档位**自动继承**玩家设置面板的 `state.typewriterSpeed`（config.TYPEWRITER_SPEEDS），
    // 这里只加一条"按字数自适应"的上限，理由与取值见 `movementTypewriterSpeedKey` 注释。
    // ★别写太死：要改"多长算长"，只改下面这张表（一行一档，从短到长）。
    typewriterCaps: [
        { maxChars: 80, cap: null },                 // ≤80 字：完全照玩家档位（不擅自改）
        { maxChars: 160, cap: 'medium' },            // 81–160：最多 medium（否则 slow 会 6.5–12.8s）
        { maxChars: Number.MAX_SAFE_INTEGER, cap: 'fast' }  // >160：最多 fast（220 字 × 20ms ≈ 4.4s）
    ],

    // ══ ★C1.5 语音串行的"等待上限"（兜底，不是节奏）══════════════════════════
    // 【★P5 已整批删除：这四格只为那条串行链服务，链没了就没有第二个读者】
    //   被删的四格： voiceMsPerChar:300 / voiceWaitPadMs:3000 / voiceWaitMinMs:6000 / voiceWaitCapMs:90000
    //   ★别再按老注释把它们加回来：现在的配音节奏**由翻页决定**（一次翻页一段），
    //     不存在"等上一段播完"这件事 —— 谁要再引入"等播完"，请先读 P5 段的长注释。

    // 如实告知（都是"玩家应当知道"的话，不是装饰）
    unanswered: '这次没来得及回应 —— 路已到头，你的话没有写进这一程。',
    unansweredTitle: '这次没来得及回应',
    // ★A-10（雷定音甲）：最后一拍的输入已存成"落地后便签"，不再说"没写进"
    unansweredStored: '路已到头 —— 这句话已留到落地后，下一次开口时接上。',
    unansweredStoredTitle: '这句话留到落地后',
    endWithDraft: '此路就此封住，你最后那句话没有写进这一程。',
    busyRoad: '此路未竟 —— 先走完、或按「到此为止」，再动身。',
    // ★C1.5 新增：一层只能承一种模式 ⇒ 对话的 AI 还没落地时不许抢层（否则回包会写进移动正文）
    dialoguingTitle: '这一句还没落定',
    dialoguing: '刚才那句还在路上 —— 等它落定，或按「结束对话」收了这一颗珠子，再动身。',
    openedNoDataTitle: '这一程已开',
    openedNoData: '后端已开出这一程，但回包缺少逐息数据（旧版本？）。这一程可在「经历」或地图里回看；本层无法继续，请稍后刷新界面。',
    ceiling: '九息已尽，此路已封。',
    alreadyClosed: '这段路已经结束了。',
    arrived: '你已抵达目的地。',
    // ★G2 C（Q-06）：未读完时点「继续」的二次确认（甲案·不打断）
    continueConfirm: (n) => `还有 ${n} 段没读 —— 再点一次「继续」就走下一息。`,
    conflict: '这一步还没落定，稍候再续。',
    condensed: '此程已凝缩成一段，未能逐息续行。',
    // ★E-03乙（Y-E2 定音）：本档已有在途一程 ⇒ 不叠第二颗，给"继续/结束/知道了"三出口
    openExistsTitle: '上一程还没走完',
    openExistsMsg: (breath, max) => (breath > 0
        ? `你上一次出发的路还停在半途（第 ${breath}/${max || '?'} 息）。继续这一程，还是就此结束？`
        : '你上一次出发的路还没走完。继续这一程，还是就此结束？'),
    resumeFailed: '续程读取失败，请稍后再试。',
    priorEnded: '上一程已结束（未走完的路记为截断）。',
    unknownError: '推进失败，稍后再试。'
};

// 返回 false 的错误码（= 应当**回落旧通道 /invite** 的那一类）
const MV_FALLBACK_CODES = ['MOVEMENT_CONDENSED'];

/**
 * 等一会儿（抵达前留屏 / 遮罩时长）
 * ★登记容忍：与 `dialogue-service.js` 的 `sleep` 同形。
 *   为什么**不删**：那边是模块私有的，没有共用 util 模块可挂（新建 `utils.js` 要动入口 HTML 与
 *   版本串，为 3 行得不偿失）；把通用 `sleep` 出口挂到 dialogue-service 上又会让"对话服务"
 *   兼当工具库（接缝错）。本实现 0 判据、无漂移风险 ⇒ 登记、不合并。
 */
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

/**
 * 过场遮罩用的"卦象大字"来源（与 `panels.moveToScene` 同一套回退链）
 * ★为什么不从 panels import：panels 静态 import 本模块的调用方链，静态互引会成环；
 *   而这段只是三个字段的回退链（不是逻辑），复制它是可接受的代价 —— 已在施工回执登记。
 */
function hexagramLabel() {
    return state.currentCelestialData?.hexagram?.name
        || state.currentCelestialData?.celestial?.composite?.hexagram
        || state.save?.data?.worldState?.currentHexagram
        || '';
}

// ══════════════════════════════════════════════════════════════════════════
// 纯函数区（本仓前端无 jest ⇒ 纯函数是唯一能被红绿验证的施工面；切片约定同前几批）
//
// 【切片约定】区内不得出现 ESM 导出关键字（`==*_PURE_BEGIN/END==` eval 约定）；
//   区外符号只允许 `MV` 与 `movementSegmentOrigin`（后者由 `movement-dialog.js` 提供，
//   来源判定**只有这一份实现**）。
// ★C1.5：`movementSpeakerName` / `movementPartList` / `movementBodyText` 也搬进本区 ——
//   它们本来就是纯的（只读入参），搬进来后"一息 → N 段"的**唯一**摊平处可以被锚直接跑。
// ══════════════════════════════════════════════════════════════════════════
// ==MOVEMENT_LAYER_PURE_BEGIN==

/**
 * 「继续 / 到此为止」的请求体（纯函数）
 *
 * 【做了什么】把"玩家点了哪个键 + 输入框里有什么"翻成 `/advance` 的 body。
 * 【为什么单列】这是乙-3 的**语义核心**（沉默=继续、有输入才带 `playerInput`），
 *   把它抽出来才能被锚钉住（jest 在本仓只能测切片，测不到点击）。
 * 【为什么这么选（放弃了什么）】
 *   · 无输入时**不带 `playerInput` 键**，而不是带空串：后端虽然也会把空串归一成 null，
 *     但"沉默"与"说了空白"在网络上就不可分辨了（排障时看不出玩家到底开没开口）。
 *   · `action:'end'` **不带**输入：服务端 `end` 分支直接转 `endMovementBead`（不生成任何文字），
 *     带了也会被忽略 —— 不假装写进去了；那句没写进去的话由 UI 如实提示（`MV.endWithDraft`）。
 */
function movementAdvancePayload(action, playerInput) {
    const act = action === 'end' ? 'end' : 'continue';
    const text = typeof playerInput === 'string' ? playerInput.trim() : '';
    const payload = { action: act };
    if (act === 'continue' && text) payload.playerInput = text;
    return payload;
}

/**
 * 进度行文案：`第 N/M 息 · 已行几成 · 尚余几息`
 *
 * 【为什么前端拼】后端只给结构（`{index,total,remaining,positionText}`）与"已行几成"这一格；
 *   句式的排布是**展示**的事，不该让后端回一句写死的整句（将来改措辞要动后端 + 重启）。
 * 【诚实点】`index` 允许**超过** `total`（聊得比预估久，后端明说允许）⇒ 如实写 `第 7/5 息`
 *   并补「已逾估算」，**不把 index 悄悄钳成 total**（那会谎报"正好到终点"）。
 * 【空回包】返回 ''（调用方原样清空这一行，不显示 "第 0/0 息" 这种假读数）。
 */
function movementProgressText(progress) {
    if (!progress || typeof progress !== 'object') return '';
    const index = Number(progress.index);
    const total = Number(progress.total);
    const remaining = Number(progress.remaining);
    const bits = [];
    if (Number.isFinite(index) && index > 0) {
        bits.push(Number.isFinite(total) && total > 0 ? `第 ${index}/${total} 息` : `第 ${index} 息`);
        if (Number.isFinite(total) && total > 0 && index > total) bits.push('已逾估算');
    }
    if (progress.positionText) bits.push(String(progress.positionText));
    if (Number.isFinite(remaining)) bits.push(remaining > 0 ? `尚余 ${remaining} 息` : '已到尽头');
    return bits.join(' · ');
}

/**
 * 本息正文那一枚来源小标（0.8=AI / 1.0=规则或模板）
 *
 * 【为什么只做这一层】判据在 `movementSegmentOrigin`（`movement-dialog.js`，jest J2 钉住
 *   0.8/1.0 与"偶数息但 1.0 = 模板兜底"的分流）。这里**不重写判据** —— 两份判据必然漂移，
 *   而"这 5 段里哪几段真是 AI 写的"正是雷要看不伪装的那件事。
 */
function movementTagBadge(seg) {
    const origin = movementSegmentOrigin(seg);
    return { key: origin.key, cls: origin.cls, label: origin.label };
}

/**
 * 409 / 其他错误 → 前端动作（纯函数）
 *
 * 四种 409 逐条（缺一条就是"玩家点了没反应"或"状态自相矛盾"）：
 *   · `MOVEMENT_CEILING_REACHED`：已到 9 息硬顶 ⇒ **抵达**（收层 + 追位置），不是"失败"
 *   · `MOVEMENT_NOT_OPEN`：珠已封（重复结束/陈旧状态）⇒ 同样按抵达处理（状态自洽）
 *   · `MOVEMENT_ADVANCE_CONFLICT`：并发推进后到者 ⇒ 留在本层、提示可重试（不覆盖、不收层）
 *   · `MOVEMENT_CONDENSED`：凝缩态不建珠/不逐息 ⇒ 回落旧通道（`/open` 侧回落 `/invite`；
 *     `/advance` 侧没有目的地可再邀 ⇒ 收层 + 如实告知）
 * 【为什么 action 用字符串、文案用 messageKey 而不是直接返回整句】
 *   纯函数才能被锚钉住（本仓前端无 jest）；而"这句话怎么说"属展示层，归 `MV` 文案表
 *   （雷的硬纪律「别写太死」：改措辞不该动判据）。故这里只回"该干什么 + 用哪句"。
 */
function movementErrorPlan(code) {
    switch (code) {
        case 'MOVEMENT_CEILING_REACHED':
            return { action: 'arrive', messageKey: 'ceiling' };
        case 'MOVEMENT_NOT_OPEN':
            return { action: 'arrive', messageKey: 'alreadyClosed' };
        case 'MOVEMENT_ARRIVED':
            return { action: 'arrive', messageKey: 'arrived' };
        case 'MOVEMENT_ADVANCE_CONFLICT':
            return { action: 'retry', messageKey: 'conflict' };
        case 'MOVEMENT_CONDENSED':
            return { action: 'fallback', messageKey: 'condensed' };
        default:
            return { action: 'stay', messageKey: '' };
    }
}

/**
 * ★★E-03乙（Y-E2 定音）· `/open` 的该错误码是否**已由本层接住**（⇒ **禁止**回落 `/invite`）
 *
 * 为什么必须是纯函数：`MOVEMENT_OPEN_EXISTS` 与 `MOVEMENT_CONDENSED` 的处置**相反**——
 *   前者"本档已有在途一程"，再回落 `/invite` 会走一次生成通道**再落一颗珠**（正是要治的病）；
 *   后者"凝缩态不建珠"，回落才是对的。判据钉在这里，锚可切片验证（不碰 DOM）。
 */
function movementOpenBlockedCode(code) {
    return code === 'MOVEMENT_OPEN_EXISTS';
}

/**
 * 这次提交的话**有没有机会被写进叙事**（纯函数）
 *
 * 【为什么需要】P2 登记的真实缺陷：**第 9 息收到输入但珠已封** ——
 *   `consumedAtBreath` 永为 null、珠已 closed ⇒ 玩家刚说的话**一个字都没进叙事**。
 *   不提示就等于静默吞掉（玩家以为 AI 听到了）。
 * 【判据为什么这么写】封珠（`sealed`）就是"没有下一个生成点了"的**充分条件**：
 *   输入只会被"本息或顺延的下一息"消费；一旦封珠，顺延的那一息不存在。
 * ★不判断 `tagConfidence`：规则息（1.0）不吃输入，但封珠才是"彻底没机会"的分界。
 */
function movementShouldTellUnanswered(playerInput, sealed) {
    const had = typeof playerInput === 'string' && playerInput.trim() !== '';
    return had && sealed === true;
}

/**
 * 本息正文该用哪个显影档位（纯函数）
 *
 * 【做什么】拿"正文长度 + 玩家在设置面板里选的档位"算出一个档位 key。
 * 【为什么不能直接照玩家档位】移动模式一息一段（P1 实测段长 ≤220 字）：
 *   · 玩家选 `slow`（80ms/字）⇒ 220 字要 **17.6s**，一息就比一次 AI 生成还长；
 *   · 默认 `medium`（50ms/字）⇒ 220 字 **11s**，也把"一拍"拖成"看着字爬"。
 *   对话珠一段通常远短于 220 字，所以那边能直接照玩家档位；移动模式不行。
 * 【判定规则：只加速、不减速】
 *   · 每档给一个"最长允许"上限（`MV.typewriterCaps`）：玩家选的**比上限快**（含 instant）⇒ 照玩家；
 *     比上限慢 ⇒ 取上限。★绝不把玩家选的快档降慢（那才是替他做决定）。
 *   · `instant` 单独放行：玩家选"瞬间"就是不想看显影，不能因为"字多"反而给他显影。
 *   · 表里不认识玩家档位 / 不认识上限档 ⇒ **原样返回玩家档位**（宁可慢，也不擅自改设置）。
 * 【为什么是纯函数】本仓前端无 jest ⇒ 纯函数 + 切片是唯一能被红绿验证的施工面（同前几批约定）。
 *
 * @param {string} text 本息正文（只数长度）
 * @param {string} preferredSpeed 玩家档位（`state.typewriterSpeed`）
 * @param {Object} speedTable 档位→毫秒（生产传 `config.TYPEWRITER_SPEEDS`）
 * @returns {string} 档位 key
 */
function movementTypewriterSpeedKey(text, preferredSpeed, speedTable) {
    const preferred = (typeof preferredSpeed === 'string' && preferredSpeed) ? preferredSpeed : 'medium';
    // instant = 玩家明确不要显影 ⇒ 不替他"加速"，也不替他"减速"
    if (preferred === 'instant') return 'instant';
    const len = String(text == null ? '' : text).length;
    if (!len) return preferred;
    const caps = Array.isArray(MV.typewriterCaps) ? MV.typewriterCaps : [];
    const rule = caps.find((r) => r && Number.isFinite(Number(r.maxChars)) && len <= Number(r.maxChars));
    if (!rule || !rule.cap) return preferred;   // 这一档不设上限（或无表）⇒ 照玩家
    const msOf = (key) => {
        if (!speedTable || typeof speedTable !== 'object') return null;
        const ms = Number(speedTable[key]);
        return Number.isFinite(ms) ? ms : null;
    };
    const prefMs = msOf(preferred);
    const capMs = msOf(rule.cap);
    if (prefMs === null || capMs === null) return preferred;
    return prefMs <= capMs ? preferred : rule.cap;
}

/**
 * ★C1 · 段的发言人名（**唯一**判定处：渲染与配音都读它）。
 * 空 / 缺 ⇒ `旁白`；`叙述` 是与 `旁白` 同义的既有词（`voice-service.js` 判档也认它），统一成 `旁白`。
 */
function movementSpeakerName(seg) {
    const raw = seg && typeof seg === 'object' ? String(seg.speakerName || '').trim() : '';
    if (!raw || raw === '叙述') return MV.narrationSpeaker;
    return raw;
}

/**
 * ★C1 · 把"一息"摊平成段列表（旧珠 / 新珠**同一入口**）。
 * 新珠：直接返回 `parts`；旧珠（无 parts）⇒ 把整息 `text` 当**一段**（speaker 由段级格给，
 * 缺省旁白）。★不补假 speaker、不改正文：旧珠的正文必须逐字保留（呈现层不回退）。
 */
function movementPartList(seg) {
    if (typeof seg === 'string') return seg ? [{ speakerId: '', speakerName: '', emotion: '', text: seg }] : [];
    if (!seg || typeof seg !== 'object') return [];
    if (Array.isArray(seg.parts) && seg.parts.length) return seg.parts;
    if (typeof seg.text !== 'string' || !seg.text) return [];
    return [{ speakerId: seg.speakerId || '', speakerName: seg.speakerName || '', emotion: seg.emotion || '', text: seg.text }];
}

/**
 * ★P2-C（雷 2026-10-19）· 这一段是不是**奇数息的内部审计**（纳象 / 验象）
 *
 * 【雷的判据（逐字）】「★**奇数息的内部审计不显示**（纳象/验象不该进正文）：这点判断的对，
 *   这些不用在正文显示，显示了显得**打断体验**。但要**做好埋点和侦察**，方便后续找错误。」
 *
 * 【判据为什么不是"tagConfidence===1 && speakerName==='旁白'"】
 *   那个组合**同时命中偶数息的模板兜底**（`_buildBreath` 里 `aiUsed=false` ⇒ 1.0 + 旁白，
 *   `playerMovementBeadService.js:790`）—— 而模板兜底写的是**第二人称写景**
 *   （`你从X出发，踏上前往Y的旅途。`），那是玩家**该读**的正文。
 *   照那个判据隐藏 ⇒ AI 失败时整屏空白，把"降级"变成"失明"。
 *   ⇒ 真判据 = 「1.0 + 旁白」**且** 文本是**审计的元信息语体**（`初息·`/`三息·`/`第N息·验象`），
 *     三步都成立才算审计（缺一条都按正文处理 ⇒ 宁可不藏，不误藏）。
 *   ★为什么正则放在 `MV` 之外单独一个常量：它是**语体判据**（后端 `_runSecurityPoint`
 *     的五条文案都以「X息·」起头），不是可调文案；改它等于改"什么算审计"，要连带改锚。
 *
 * 【旧珠怎么办（雷问的"旧珠怎么显示"）】
 *   旧珠（本批之前落库的审计段）**没有**任何 `audit` 标记 ⇒ 走上面这条语体判据识别，
 *   识别得出就同样不显示。★这就是"不靠新字段也能治旧数据"的那条路：
 *   前端不改库、不回填，旧珠一刷新就按新口径呈现。
 *
 * 【新珠（将来后端补 `audit:true`）】
 *   `seg.audit === true` 直接信它（比语体正则更强：后端若改了文案语体，判据也不失效）。
 *   ★本批**不写后端标记**（那要重启后端才生效，本批禁重启）⇒ 先按语体识别，字段留作前向兼容。
 */
function movementIsAuditSegment(seg) {
    if (!seg || typeof seg !== 'object') return false;
    // ① 前向兼容：后端若已在段上标了 audit（本批未写，留给下一批），以它为准
    if (seg.audit === true) return true;
    // ② 只可能是规则产物（AI 写的 0.8；模板兜底虽也 1.0，但语体不是"X息·"）
    if (Number(seg.tagConfidence) !== 1) return false;
    // ③ 段内**没有任何角色在说话**（审计是规则写的旁白，不是台词）
    const parts = movementPartList(seg);
    if (parts.some((p) => movementSpeakerName(p) !== MV.narrationSpeaker)) return false;
    // ④ 语体：`_runSecurityPoint` 的五条文案（初/三/五/七/九息·…；兜底「第N息·验象」）
    return /^(?:初|三|五|七|九)息·|^第\d+息·验象/.test(String(seg.text || '').trim());
}

/**
 * ★C1 · 一息的**整息拼版**文本（按 speaker 分段）。
 * 做了什么：多段 ⇒ 每段一行，角色 `名字：台词`、旁白 `（旁白）描写`，段间空一行；
 *   单段旁白（旧珠 / 纯写景）⇒ **原样**（不硬加"旁白"标签，避免把旧正文弄脏）。
 * ★P2-C：**审计息 ⇒ `''`**（玩家一个字都不该看到"初息·纳象：场域卦…"这类内部读数）。
 * ★★C1.6 起**生产正文不再走这里**（改走对话珠推进器逐条出，见 `showNextMovementPart`）——
 *   但它仍是"整息拼版"的**唯一口径**：锚（C2a/C3c/V9e）与"一眼看整息"的排查都读它。
 *   ★保留而不删：删了就把"审计息不上屏"这条独立守门也一起删了（它与"入队前滤审计"是两道）。
 * 为什么在这里拼而不是让后端拼：后端 `text` 是**内容**（`parts` 的 \n 拼接），
 *   标签是**呈现**；两者混在一起会让珠子正文里长出"（旁白）"字样（将来别人读 `flesh` 会误当原文）。
 * ★C1.5 不变：多段的**形状**必须原样在屏上（这正是验收第 4 条）。
 */
function movementBodyText(seg) {
    if (movementIsAuditSegment(seg)) return '';
    const parts = movementPartList(seg);
    if (!parts.length) return '';
    if (parts.length === 1 && movementSpeakerName(parts[0]) === MV.narrationSpeaker) {
        return String(parts[0].text || '');
    }
    return parts.map((part) => {
        const name = movementSpeakerName(part);
        const text = String((part && part.text) || '');
        return name === MV.narrationSpeaker ? `（${name}）${text}` : `${name}：${text}`;
    }).join('\n\n');
}

/**
 * ★P2-D · `.speaker-name` 该写谁（纯函数·唯一判定）
 *
 * 雷的判据：「★**speaker-name 显示真说话人**（不是"行路 · 与银蕊同行"）」——
 *   galgame 框架里 `.speaker-name` 只放"**谁在说**"（截图实证：旁白 / 银蕊 / 轩镜霓裳）。
 * 取数：**段级 `speakerName`**（后端 `_primarySpeaker` 已按"本息最后一个非旁白段"算好，
 *   见 `playerMovementBeadService.js:857`）⇒ 前端不重算"谁是主角"（第二份判据必漂移）。
 * 缺省（无本息 / 旧珠无 speaker）⇒ `旁白`（与 `movementSpeakerName` 同一兜底）。
 */
function movementSpeakerTitle(seg) {
    return seg ? movementSpeakerName(seg) : MV.narrationSpeaker;
}

/**
 * ★P2-D · 顶部身份提示行的文本（纯函数·唯一判定）
 * 有同行者 ⇒ 「行路 · 与X同行」（有目的地名再补「 · 往「Y」」）；无 ⇒ 「行路」。
 * ★空串不返回：调用方按空串清行（CSS `:empty` 兜底不占高）。
 */
function movementHintText(companionName, destName) {
    const name = String(companionName == null ? '' : companionName).trim();
    if (!name) return MV.titleIdle;
    const dest = String(destName == null ? '' : destName).trim();
    return MV.titleWithCompanion(name, dest);
}

/**
 * ★★P4 · 「第 N 息」的文案（纯函数·**唯一**判定）
 *
 * 【雷的准确要求（2026-10-20 中午·逐字）】「**隐去开发的息数详细数据，但经过的息还是应该显示**，
 *   不然容易造成**体验上的迷茫**」。
 * ⇒ ★**只显示 N**：不出现 `M`（估算总息）、不出现「已行几成」、不出现「尚余几息」。
 *   那三样是**开发读数**（估算/进度算法），归观测台与 `[MOVE-侦察]`（`movementProgressText` 仍服务它们）。
 *
 * 【数据只读回包，不自己算】`progress.index` 是后端 `BreathController.computeProgress`
 *   算好的**本息息号**（1-based；允许越过估算，见 `backend/services/breathController.js:647`）。
 *   ★前端**不**用 `state.breathCount + 1` 之类自己推 —— 那会出现第二份"息号怎么算"
 *   （`tests/movement-layer-merge-anchors.test.js` N3d 家族防的就是这个）。
 *   `progress` 缺省（旧回包/旧珠）⇒ 退回同一拍回包里的 `breathCount`（同一事实的另一格）；
 *   两格都读不到 ⇒ 空串。
 *
 * 【为什么空串而不是「第 0 息」】调用方按空串清行（CSS `:empty` 不占高）。
 *   假读数（第 0 息 / 第 NaN 息）比暂时不显示更误导 —— 雷要的是"不迷茫"，不是"永远有一行字"。
 *
 * 【为什么不复用 `movementProgressText`】那个函数的契约是"**开发读数整行**"
 *   （`第 N/M 息 · 已行几成 · 尚余 N 息`），仍被侦察行与观测台消费；把玩家文案塞进去，
 *   它就得长出"要不要精简"的第二个模式 —— 一份判据两种输出，迟早漂移。
 *
 * @param {{index?:number}|null} progress 回包 `inter.progress`（只读 `.index`）
 * @param {number} [breathCount] 回包 `inter.breathCount`（`progress` 缺省时的同义兜底）
 * @returns {string} 「第 N 息」或 `''`
 */
function movementBreathText(progress, breathCount = 0) {
    const fromProgress = Number(progress && progress.index);
    const fromCount = Number(breathCount);
    const index = Number.isFinite(fromProgress) && fromProgress > 0
        ? Math.floor(fromProgress)
        : (Number.isFinite(fromCount) && fromCount > 0 ? Math.floor(fromCount) : 0);
    if (!index) return '';
    return MV.breathLabel(index);
}

/**
 * ★★C1.6 · 把**摊平后的段**翻成"待播条目"（纯函数·**入队判据的唯一一处**）
 *
 * 【做了什么】给定①VRC 适配器摊平的段数组（`ingestMovementVRC` 的返回值）②本回包的 `segments[]`
 *   ③上次入到第几个（`fromIndex`）⇒ 返回**这一拍新增的**待播条目，每一条带：
 *     · `text/speaker/type/characterId/emotion` —— `displayDialogueItem` 与对话历史要的格；
 *     · `__vrcSegmentIndex` —— 在 `_vrcCurrent.dialogue_meta.segments` 里的**全局下标**（V4）；
 *     · `__segOrdinal` —— 属于第几息（显示前据此重灌"这一段的角色情绪"）；
 *     · `__typewriterSpeed` —— 本段该用的显影档位（前置④，判据仍只有 `movementTypewriterSpeedKey` 一份）；
 *     · `__seg` —— 原段引用（配音/侦察/兜底都要读它）。
 *
 * 【★前置①为什么必须在这里滤掉审计息】审计息（纳象/验象）是**规则写的元信息**，玩家一个字都不该看到、
 *   更不该被念出来（P2-C 已定的口径）。一旦让它进队列：
 *     ① `displayDialogueItem` 会把它当正文铺上屏（绕过 `movementBodyText` 的审计短路）；
 *     ② `advanceDialogue` 会给它派一次**预取配音**；
 *     ③ 玩家点「继续」时它占掉一次出段机会（体验上像"卡了一下"）。
 *   ⇒ ★**入队前**就用 `movementIsAuditSegment()`（与"要不要显示"**同一份判据**）整息滤掉，
 *     而不是"入队后再显示时再判"。★被放弃的方案：入队时全收、显示时再滤 —— 那队列长度、
 *     "还有没有下一段"、预取全都基于含审计的队列，要再多三道判据。
 *   ★旧珠（本批之前落的审计段）也治：判据里已经带"语体识别"那条（见 `movementIsAuditSegment`）。
 *
 * 【为什么不在这里判"端数/上限"】一拍最多两三段，队列长度天然有界；写一个上限反而会**静默丢正文**。
 */
function movementNewPartItems({
    flat = [],
    segments = [],
    fromIndex = 0,
    preferredSpeed = '',
    speedTable = null,
    resonance = MV.resonanceDots
} = {}) {
    const segs = Array.isArray(segments) ? segments : [];
    // 审计息的**息序集合**（只算一次；判据来自纯区，不重写）
    const auditOrdinals = new Set();
    segs.forEach((seg, ordinal) => {
        if (movementIsAuditSegment(seg)) auditOrdinals.add(ordinal);
    });
    const from = Number.isFinite(Number(fromIndex)) ? Math.max(0, Number(fromIndex)) : 0;
    const items = [];
    (Array.isArray(flat) ? flat : []).forEach((entry, index) => {
        if (!entry || index < from) return;              // ① 只要"这一拍新到的"
        if (auditOrdinals.has(entry.segOrdinal)) return; // ② ★审计息不进队列（前置①）
        const seg = segs[entry.segOrdinal] || null;
        // 档位按**整息**的正文长度算（与 C1.5 的口径逐字同：那时传的就是整息 bodyText）
        const segText = String((seg && seg.text) || entry.text || '');
        items.push({
            // 展示契约：`type`/`speaker` 都写说话人名（`displayDialogueItem` 的旁白判据读 `type`）
            type: entry.speakerName,
            speaker: entry.speakerName,
            // 旁白 ⇒ null（不归属任何角色；与对话珠的 `characterId: null` 同义）
            characterId: entry.speakerId || null,
            text: entry.text,
            emotion: entry.emotion || '',
            // 缘相 dots：移动回包无同量纲读数 ⇒ 恒值（理由见 `MV.resonanceDots` 的三条）
            resonance,
            __vrcSegmentIndex: entry.index,
            __segOrdinal: entry.segOrdinal,
            __typewriterSpeed: movementTypewriterSpeedKey(segText, preferredSpeed, speedTable),
            __seg: seg
        });
    });
    return items;
}

/**
 * ★P2-C · 审计息的**侦察行**（只进 console 与探针，不进玩家界面）
 *
 * 雷：「但要**做好埋点和侦察**，方便后续找错误」——
 *   审计一旦不显示，出了问题（纳象 N 不对 / 验象误判）玩家看不见、开发者也没线索
 *   ⇒ 每次遇到审计息就打一行结构化读数：**哪一息、什么类型、判过没有、原文**。
 * ★为什么打全 `text`：审计正文本身就是"结论句"（≤60 字），打一半反而要回库捞。
 * ★为什么用 `console.info` 而不是 `console.log`：浏览器默认把 info 归到"信息"层，
 *   玩家不会误以为报错；排查时按级别一筛就出来。
 */
function auditProbeLine(seg) {
    const breathIndex = seg && seg.breathIndex != null ? seg.breathIndex : '?';
    const text = String((seg && seg.text) || '');
    const verdict = /相克|失位|不合|降权/.test(text) ? '不过' : '过';
    return `[MOVE-审计] 息=${breathIndex} 类型=${auditKindOf(text)} 判=${verdict} 原文=${text}`;
}

/** 审计类型（`初息·纳象` / `三息·验象` / `九息·收象` …）——只从文本首段取，不另存状态 */
function auditKindOf(text) {
    const s = String(text || '');
    const m = s.match(/^(?:初|三|五|七|九)息·([^：:，,。]{1,6})/);
    return m ? m[1] : (/(验象|纳象|收象|来复)/.exec(s) || [, '审计'])[1];
}

/**
 * ★★P3-4 · 抵达/封珠前"补出剩余段"的预算计划（纯函数·毫秒/条数）
 *
 * 【回答什么问题】队列里还剩 N 段时，这次抵达**允许补出几段**？
 *   （剩下的不是"丢掉"，而是由调用方如实告知段数，回看走「经历」）
 *
 * 【为什么是预算而不是"全出"】抵达是**硬节奏**（遮罩 + 迁位在后面等着）：
 *   一拍最多两三段，但每段显影在 slow 档可能 10s+ ⇒ 全出会让遮罩等半分钟。
 *   预算把"出多少"收在 `MV` 一张表里（`别写太死`）。
 *
 * 【为什么把 elapsed 作为入参】补出是**逐段**做的；每出一段就重新算一次账，
 *   总时长超过 `arrivalDrainMaxMs` 就不再出（剩余如实告知）。纯函数才能被锚直接跑。
 *
 * 【边界】
 *   · `queueLength <= 0` ⇒ `{show:0, leftover:0}`（没有可补的，不写死成 0 段）
 *   · 时间已用完 ⇒ `show:0`、`leftover` = 全部（调用方必须告知，不许静默）
 *   · 每条至少按 `arrivalPartDwellMs` 估账（实际等待可能更久，循环里还有硬上限）
 *
 * @param {number} queueLength 当前队列长度
 * @param {number} [elapsedMs=0] 本次抵达已经花掉的补出时间
 * @returns {{show:number, leftover:number}}
 */
function movementArrivalDrainPlan(queueLength, elapsedMs = 0) {
    const q = Math.max(0, Math.floor(Number(queueLength) || 0));
    const maxParts = Math.max(0, Math.floor(Number(MV.arrivalDrainMaxParts) || 0));
    const perPart = Math.max(1, Number(MV.arrivalPartDwellMs) || 1);
    const budget = Math.max(0, Number(MV.arrivalDrainMaxMs) || 0);
    const left = budget - Math.max(0, Number(elapsedMs) || 0);
    const byTime = Math.floor(left / perPart);
    const show = Math.max(0, Math.min(q, maxParts, byTime));
    return { show, leftover: q - show };
}

// ==MOVEMENT_LAYER_PURE_END==

// ══════════════════════════════════════════════════════════════════════════
// ★★【P5 墓碑】这里本来有一整条"配音串行链"（C1.5 写的），现已**整条删除**。
//
// 【删了什么】`voiceChain` / `voiceChainSeq` / `cancelMovementVoice` / `waitVoiceEnded` /
//   `dispatchMovementVoice`，以及它专用的回执等待上限（`MV` 里那四格 + 纯区的估算函数）。
// 【为什么删】它把"一息的所有段"排成队自动念完 ⇒ **玩家不翻页，声音也会一路播下去**。
//   雷的判据：「★理论上**要翻页才会播放下一条语音**」。
// 【正解在哪】**不在本文件**：`displayDialogueItem` 自己派（`dialogue:voice`）——
//   `advanceDialogue` 一次只 `shift` 一条 ⇒ 一次翻页一段一声，与对话珠逐字同一条路。
//   ★本文件现在**一次都不派** `dialogue:voice`（只派 `dialogue:voice-stop` 停声）。
// 【为什么不"给链加个闸"】加闸 = 两条派发路（显示侧 + 链侧）继续并存，
//   "哪条路在响"会随翻页/收层/审计各自漂移（判例：单一出处）。
//   删链是**减法**：删掉一套派发，而不是给两套派发加互斥。
// ★【谁还会想看这条链】没有 —— 想复活的先读 `docs/世录/施工令/TD-20261019-MOVE-QMZ-LOG…`
//   §十三（病象）与 §十四（删链清单与反事实锚）。
// ══════════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════════
// DOM / 状态（以下都是"把纯函数的结论贴到页面上"，不含新判据）
// ══════════════════════════════════════════════════════════════════════════

/** 当前这一程（null = 未开）。同一条 DOM 反复用，字段每次 open 重填。 */
let ctx = null;
// { entryId, characterId, toSceneId, toSceneName, companionName, interactive, busy }
// ★characterId：配音 speakerId / 舞台聚焦都靠它；含义与 `/open` 入参同一个值。
//   逐段 speaker 来自回包（`seg.parts[]`），但本格仍是"这一程与谁同行"的权威
//   （开层聚焦 / 标题 / 旧珠兜底都用它）。
let bindingsDone = false;

/**
 * ★C1.5 · 对话层进入移动模式前，被顶掉的那一面（收层时原样还回去）
 *
 * 【为什么需要】`#dialogue-layer` 现在**一层两用**：走进来的时候它可能正显示着一段对话
 *   （玩家聊着天决定动身）。收层后若把正文清空，就是雷说的"体验感的割裂"——
 *   玩家会以为那句话被吃了。⇒ 记住"名字/情绪/正文 HTML"，退出时原样放回。
 * 【★P3-2（2026-10-20）加记四样】改前只还正文/名字/情绪 ⇒ **头像与缘相点停在移动段**，
 *   而 VRC 上下文（`_vrcCurrent` / `_vrcCharacterStates`）被移动的 `ingestVRC` **单槽覆盖且不还原**
 *   （`vrc-adapter.js:39-42`）⇒ 出层后"接着播"的对白会按**移动段**校准 speaker/聚焦/CG
 *   （P3 反核②："退出后能接着播"不成立）。⇒ 快照里补：
 *     · `avatarSrc/avatarAlt` —— `#speaker-avatar-img`（谁的头像）；
 *     · `resonance[]` —— `#dialogue-layer .resonance-dot` 的 active 位（缘相几档）；
 *     · `vrcCurrent/vrcSegmentIndex/vrcCharacterStates` —— 呈现上下文三格；
 *     · `focusId` —— 舞台当前聚焦的 `stage-focused` 角色（移动开层时焦点被交给同行者）。
 * 【为什么输入草稿仍不记】它在「到此为止」时已由 `endWithDraft` 如实提示（不假装还留着）。
 * 【放弃的方案】禁掉"对话未完时动身" —— 对话珠在游戏里会**长期**保持 open（聊完不封珠是常态），
 *   那样等于把走路整个堵死。故选择"顶掉 + 还回"。
 */
function byId(id) {
    return document.getElementById(id);
}

/** 对话层（= 移动模式的唯一容器；★不再有第二个层） */
function layerEl() {
    return byId('dialogue-layer');
}

/** 对话层里那句正文/名字的容器（`displayDialogueItem` 用的是全页 querySelector，同源） */
function speakerEl() {
    const layer = layerEl();
    return layer ? layer.querySelector('.speaker-name') : null;
}

/**
 * 对话的那一轮 AI 是否**还没落地**（正在 30–60s 等待里）
 *
 * 【为什么要有这道闸】一层只能承一种模式：若在"AI 正在思考"时抢层，
 *   回包到达后 `displayDialogueItem` 会把对话正文写进正在走路的这一层（还会派一次配音）
 *   ⇒ 玩家看到"行路"标题下突然冒出别人那句话。旧双层版本没这个问题（写的是被遮住的那层）。
 * 【判据为什么读 DOM 而不是新状态】"有没有请求在途"本来就只有对话层自己知道，
 *   而它已经用 `#dialogue-loading` 的可见性表达了这件事（`setDialogueLoading` 的唯一落点）
 *   ⇒ 再存一份布尔就是第二份判据（必然漂移）。这里只**读**它，不改它。
 */
function dialogueRequestInFlight() {
    const loading = byId('dialogue-loading');
    return !!(loading && !loading.classList.contains('hidden') && state.layerMode !== 'movement');
}

/**
 * 对话层几个"属于对话模式"的文案原文（进入移动模式前抓一次，退出时原样还原）
 * ★为什么从 DOM 抓而不写死在 `MV`：文案的权威在 main-window.html（无 JS 时也要对）；
 *   在 JS 里再抄一份，改文案就会出现"注释改了、按钮没改"的经典漂移。
 */
const origin = { captured: false, closeText: '', closeTitle: '', sendText: '', inputPlaceholder: '' };

function captureOrigin() {
    if (origin.captured) return;
    const closeBtn = byId('dialogue-close');
    const sendBtn = byId('dialogue-send');
    const input = byId('dialogue-input');
    origin.closeText = closeBtn ? closeBtn.textContent : '';
    origin.closeTitle = closeBtn ? closeBtn.title : '';
    origin.sendText = sendBtn ? sendBtn.textContent : '';
    origin.inputPlaceholder = input ? input.placeholder : '';
    origin.captured = true;
}

/**
 * ★★P2.5B · 兼容包装；`state.layerMode` 与 DOM 的唯一写方已收进 layer-mode.js。
 *
 * 【做了什么】`#dialogue-layer[data-mode]` + `state.layerMode` + 同一批按钮的文案/placeholder。
 * 【为什么 DOM 属性和 state 都要写】CSS 只能读属性（`[data-mode="movement"]` 分叉样式），
 *   JS 的模式闸只能读 state（`interactions.js`/`hud.js` 每次点击/心跳都要判，读属性也可，
 *   但那样就成了"两处各解析一次 DOM"）⇒ 一次写入、两种读法，事实只有一份。
 * 【为什么不改结构】按钮还是那两枚、输入框还是那一个 —— 只改字（雷：改文案，不改结构）。
 *
 * @param {'movement'|'dialogue'} mode
 */
function setLayerMode(mode) {
    captureOrigin();
    const next = setSharedLayerMode(mode);

    const closeBtn = byId('dialogue-close');
    if (closeBtn) {
        closeBtn.textContent = next === 'movement' ? MV.endLabel : origin.closeText;
        closeBtn.title = next === 'movement' ? MV.endTitle : origin.closeTitle;
    }
    const sendBtn = byId('dialogue-send');
    if (sendBtn) {
        // 请求在途时由 `setBusy` 管「…」；这里只在空闲时换字
        sendBtn.textContent = next === 'movement' ? MV.continueLabel : origin.sendText;
    }
    const input = byId('dialogue-input');
    if (input) {
        input.placeholder = next === 'movement' ? MV.inputPlaceholder : origin.inputPlaceholder;
    }
}

/**
 * 事件只绑一次（对话层是常驻 DOM，反复进出移动模式不重复挂监听）
 *
 * ★C1.5：这次绑的是**对话层的既有元素**（`#dialogue-send` / `#dialogue-close` / `#dialogue-input`），
 *   而不是自己的第二套按钮。**折叠钮一行代码都不绑** —— 它归 `interactions.js` 那条既有处理器，
 *   移动模式共用同一份折叠语义（收起后立绘下半身与名字标签解锁，`body.dialogue-collapsed` 同源）。
 * ★两个模式的处理器**各自先判模式**（那边读 `state.layerMode`，这边只在移动模式下动作）：
 *   同一个按钮，两种语义，边界写在各自入口，不靠"谁先绑谁赢"。
 */
function bindLayerOnce() {
    if (bindingsDone) return;
    const layer = layerEl();
    if (!layer) return;
    bindingsDone = true;
    captureOrigin();

    // 「继续」= 同一枚 `#dialogue-send`（对话模式里它是「发送」；interactions.js 的模式闸会先退出）
    const sendBtn = byId('dialogue-send');
    if (sendBtn) {
        sendBtn.addEventListener('click', () => {
            if (state.layerMode !== 'movement') return;
            submit('continue');
        });
    }

    // 「到此为止」= 同一枚 `#dialogue-close`（对话模式里它是「结束对话」= 封珠并推进 1 辰）
    const closeBtn = byId('dialogue-close');
    if (closeBtn) {
        closeBtn.addEventListener('click', () => {
            if (state.layerMode !== 'movement') return;
            submit('end');
        });
    }

    const input = byId('dialogue-input');
    if (input) {
        // 回车 = 「继续」（与对话模式"回车发送"同手感）；空输入也能按（沉默=继续）
        input.addEventListener('keydown', (e) => {
            if (state.layerMode !== 'movement') return;
            if (e.key !== 'Enter') return;
            e.preventDefault();
            submit('continue');
        });
    }

    // ★★★P4 更正（2026-10-20 · 雷中午实测）：点正文 = **显影中跳显影、显影完按模式推进**。
    //   本模块仍然**不绑** click —— 那枚正文与对话模式是同一份，归 `interactions.js` 的唯一 handler
    //   （绑第二份就会出现两套"点一下干什么"的判据）。
    //   ★P3-1 那条"移动模式 return"已删：它的根因是"点正文读的是 `dialogueQueue`"，
    //     正解是**按模式取队列**（`advanceDialogue` 一处判据），不是"移动模式不许推进"。
    //   ★安全性：点正文只 shift `movementQueue` 里**已到手**的段，不发 `/movement/advance`
    //     ⇒ 不花息（`/advance` 没有幂等键）。锚 G1~G4/G9（`tests/movement-click-advance-anchors.test.js`）。
}

/**
 * 请求在途的开关（★防重复点击的**唯一**落点）
 *
 * 【做了什么】一次性 disable 输入框 + 两枚按钮，并把「继续」换成「…」。
 * 【为什么必须在点击后**立刻**做】`/movement/advance` **没有请求级幂等键**（P3 实读）：
 *   "写成功后网络重试/手抖双击"会**再推进一息**（珠上多一段、位置/时间跟着变）。
 *   后端没有幂等键的那一端，只能在前端把第一次点击**锁住**。
 * 【为什么回包后必须恢复】不恢复 = 一次失败之后整层变砖（玩家只能刷新页面）。
 *   恢复点在 `submit` 的 `finally`（成功/失败/异常都过）。
 */
function setBusy(on) {
    const busy = !!on;
    const input = byId('dialogue-input');
    const sendBtn = byId('dialogue-send');
    const closeBtn = byId('dialogue-close');
    if (input) input.disabled = busy;
    if (sendBtn) {
        sendBtn.disabled = busy;
        sendBtn.textContent = busy ? MV.continueBusy : MV.continueLabel;
    }
    if (closeBtn) closeBtn.disabled = busy;
    if (ctx) ctx.busy = busy;
}

/**
 * 加载遮罩（★与对话模式**同一块、同一份实现**）
 *
 * 【旧实现的两个病（乙-3 修掉，C1.5 继续不复发）】
 *   ① 重写了对话珠已有的 `setDialogueLoading`（雷：「不要放着不用重新搞一套新的」）；
 *   ② **有 bug**：`label.textContent = text` 会先抹掉 HTML 里的 `<span class="loading-dots">`，
 *      随后又用 `createElement` 造一个 `<span>` 补上 ⇒ **每调一次多一层 `...`**。
 * 【现在】连文字都不由 JS 写了：两句话静态在 HTML 里，CSS 按 `data-mode` 二选一
 *   ⇒ 传 `labelEl: undefined`（`setLayerLoading` 只在给了 labelEl+labelText 时才写文字）。
 * 【为什么不接管「▼ 点击继续」】那枚标记的所有权归 `typewriteText`（显影期隐、完恢复）；
 *   加载态若也去设它的 opacity，`setLoading(false)` 会在**显影刚开始之后**把它点亮 ⇒
 *   正好毁掉"显影期隐藏"这条（两个主人互踩）。故这里 `continueEl: null`。
 * 【保留移动模式自己的"未知错误"态】见 `handleAdvanceFailure` 末行：`MV.unknownError`
 *   会把后端 message 如实亮出来 —— 比对话珠那种"网络失败界面零提示"更诚实，不照抄。
 */
function setLoading(on) {
    setLayerLoading({
        loadingEl: byId('dialogue-loading'),
        continueEl: null,
        controls: []
    }, on);
}

/** 一行节制提示（不弹窗：抵达/冲突/没来得及回应各一句）
 *  ★P2-B/D 之后它是**唯一**的瞬时提示槽：身份行（与谁同行）在 `#movement-hint`，不在这里。
 *  两者混用会让"冲突提示"顶掉"与谁同行"，故刻意分开（见 main-window.html 的 P2-D 注释）。 */
function showNotice(text) {
    const box = byId('movement-notice');
    if (!box) return;
    box.textContent = text || '';
    box.classList.toggle('hidden', !text);
}

/**
 * ★★P5 · 停掉正在播的那一段配音 —— **本层唯一**的停声口
 *
 * 【做什么】派一发 `dialogue:voice-stop`（`voice-service` 既有的解耦口，它内部就是 `stopVoice()`）。
 * 【为什么本层还需要它】P5 把"派发"交回显示层之后，本层不再有"链"要作废，只剩"让声音停"这个动作：
 *   ① 审计息不许出声（纳象/验象既不上屏也不该被念）；
 *   ② 收层 / 抵达时，这一程的声音不该跟着玩家走进下一个场景。
 * 【为什么走事件口而不是直接摸音频】`audioEl` 是 `voice-service` 私有的；本层只认事件
 *   （判例：单一入口·不另造 —— 直接 `new Audio()` 停声就是第二套播放器）。
 * 【边界·诚实登记】它停的是**整页**的声音（含对话珠那一段），不只是移动的：
 *   这正是"收层"想要的语义（这一层换了主人）；但也意味着——若将来有"两个层同时出声"的形态，
 *   这里要改成"带 src/来源的停声口"（那时才需要新接口，现在没有第二个消费者）。
 */
function stopMovementVoice() {
    if (typeof document === 'undefined') return;
    document.dispatchEvent(new CustomEvent('dialogue:voice-stop'));
}

/**
 * 清掉"移动模式自己的"残留（★不碰 `#dialogue-text`：它由 `restoreDialogueLayer` 还回原样）
 * 同一条 DOM 反复用；不清会看到上一颗珠的提示/身份行。
 * ★P2-B：进度行/来源标/各息回看三段 DOM 已删（玩家界面不留开发信息）⇒ 这里也不再清它们；
 *   剩下要清的是**瞬时提示**与**身份提示行**（后者属于"这一程"，收层必须清，防下一程沿用旧人名）。
 */
function resetMovementDom() {
    // ★P5：改前这里是 `cancelMovementVoice()`（作废自己那条链）。链已删 ⇒ 剩下"停声"这一件事。
    stopMovementVoice();
    // ★★C1.6：清掉**移动自己的待播队列**（开层/收层/换珠时，上一程没读完的段不该跟着走）
    //   ★为什么不在这里碰 `state.dialogueQueue`：那是对话珠的（迁移期"原样留着，
    //     退出移动后接着播"）—— 见 state.js 的 `movementQueue` 头注。
    //   ★同时把"入队游标"归零：下一程的 `segments[]` 从第 0 段重新摊平。
    if (state.movementQueue.length) setState({ movementQueue: [] });
    if (ctx) {
        ctx.vrcPartCount = 0;
        ctx.vrcSegOrdinal = -1;
    }
    // ★提示行走它自己的唯一入口（`showNotice('')` 会把 `.hidden` 挂回去）——
    //   只清 textContent 会留下"类没挂、靠 :empty 兜着"的半状态，下次读数容易看错。
    showNotice('');
    const hint = byId('movement-hint');
    if (hint) {
        // ★不挂 `.hidden`：`core.css` 的 `.hidden` 带 `!important`，一旦挂上就压过
        //   `[data-mode="movement"]` 的显示规则（"提示行再也不出现"那种假故障）。
        //   可见性完全交给 CSS：默认 display:none，移动模式 display:block，`:empty` 不占高。
        hint.textContent = '';
    }
    // ★★P4：息号也归"这一程"的残留 ⇒ 收层清掉（否则下一程第一拍回包前会挂着上一程的「第 9 息」）。
    //   与上面 hint 同一条清法（空串 + CSS `:empty` 不占高），不碰 `.hidden`（`!important` 会压死显示规则）。
    const breathEl = byId('movement-breath');
    if (breathEl) breathEl.textContent = '';
    const input = byId('dialogue-input');
    if (input) input.value = '';
    setLoading(false);
    setBusy(false);
}

/**
 * ★★C1.6 · 把这一拍**新到的段**灌进 VRC + 队列（回包后的**唯一**入口）
 *
 * 【做了什么】三步，顺序不可换：
 *   ① `ingestMovementVRC(inter, 本息)` —— 摊平整条路造 VRC（索引稳定）+ 用**本息**重灌角色情绪；
 *   ② `movementNewPartItems(...)` —— 只取"这一拍新到的、且不是审计"的段，算好档位/下标；
 *   ③ 追加进 `state.movementQueue`（**不清旧队列**：上一拍还没读完的段必须留着）。
 *
 * 【为什么用 `ctx.vrcPartCount` 当"入到哪儿了"的游标，而不是"清空重填"】
 *   `/advance` 回包的 `segments[]` 是**整条路**（≤9 息，路由层刻意全给），不是只有本拍。
 *   清空重填会让玩家重复读一遍整条路；按"上次摊平后的长度"往后取 ⇒ 天然幂等
 *   （同一份回包重复处理不会重复入队），也不需要在前端维护一份息序。
 *
 * 【为什么 ingest 在这里做（而不是只做一次）】每拍都要刷新 `characters[]`(角色情绪) 与
 *   `dialogue_meta.segments`(整条路)——因为下一拍会让"整条路"变长，索引必须一起长。
 */
function enqueueNewMovementParts(inter) {
    if (!ctx) return 0;
    const segments = Array.isArray(inter && inter.segments) ? inter.segments : [];
    const flat = ingestMovementVRC(inter, inter && inter.segment ? inter.segment : null);
    const items = movementNewPartItems({
        flat,
        segments,
        fromIndex: ctx.vrcPartCount || 0,
        // 逐字档位：玩家设置 + 移动的"长段降档"（判据在 `movementTypewriterSpeedKey`，只此一份）
        preferredSpeed: state.typewriterSpeed,
        speedTable: TYPEWRITER_SPEEDS,
        resonance: MV.resonanceDots
    });
    // ★游标只在**摊平成功**后推进：ingest 抛错时下一拍还能把这批补上（宁可重复判，不可静默丢）
    ctx.vrcPartCount = flat.length;
    // ★★角色情绪必须对应**第一条要显示的那一段**（而不是"本拍末息"）：
    //   上面那次 ingest 用的是 `inter.segment`（本拍末息）——生产上它就是"本拍唯一非审计段"，
    //   但**一拍若产出两段非审计段**（合并关闭 + 奇数息不是审计的将来形态），
    //   首条要显示的是**前一段** ⇒ 舞台表情会短暂贴成末息的情绪。
    //   ⇒ 只有在这种"首条段 ≠ 本拍末息"的罕见情形下补一次 ingest（多一次舞台重绘，换显示正确）。
    const focusSeg = items.length && items[0].__seg ? items[0].__seg : null;
    if (focusSeg && focusSeg !== (inter && inter.segment)) {
        ingestMovementVRC(inter, focusSeg);
    }
    ctx.vrcSegOrdinal = items.length ? Number(items[0].__segOrdinal) : -1;
    if (items.length) setState({ movementQueue: state.movementQueue.concat(items) });
    return items.length;
}

/**
 * ★★C1.6 · 出下一条正文（**一次只出一条**）——移动模式正文的唯一显示入口
 *
 * 【做了什么】①队列头那一段若与"上次灌进 VRC 的段"不同 ⇒ 先按那一段重灌角色情绪
 *   （会典 65「表情 CG 随段切换」：`_vrcCharacterStates` 一张表只能装一个情绪，故按段刷）；
 *   ②交给对话珠的推进器 `advanceDialogue()`（它 shift 一条 → `displayDialogueItem(…, {speedKey})`；
 *     ★★P5：**不传 `silentVoice`** ⇒ 那一条正文的配音也由它派，一次翻页一段一声）。
 *
 * 【为什么"先重灌再推进"这个顺序不能换】`displayDialogueItem` 读的是**当前** `state._vrcCurrent`
 *   （段索引校准发言人）与 `state._vrcCharacterStates`（舞台表情 CG）⇒ 必须先灌、后显示。
 *
 * 【为什么不 await】一拍不等显影（玩家可点正文跳过）。`advanceDialogue` 在第一个 `await`
 *   之前就同步完成了 shift+显示 ⇒ 调用返回时屏上已经是这一段了。
 *   ★catch 是为了不给未处理的 Promise 拒绝（显示层抛出不该污染"这一程"）。
 *
 * @returns {boolean} true = 真的出了一条；false = 队列空（调用方该去请求下一拍）
 */
function showNextMovementPart() {
    if (!state.movementQueue.length) return false;
    const head = state.movementQueue[0];
    const ordinal = head && head.__seg ? Number(head.__segOrdinal) : -1;
    if (ctx && ordinal >= 0 && ctx.vrcSegOrdinal !== ordinal) {
        // 换段 ⇒ 重灌"这一段的角色情绪"（整条路的 segments 不变，索引仍然稳定）
        ingestMovementVRC(ctx.interactive, head.__seg);
        ctx.vrcSegOrdinal = ordinal;
    }
    Promise.resolve(advanceDialogue()).catch(() => {});
    return true;
}

/** 把这一拍的读数摊到**对话层**上（身份提示 / 正文 / 配音）——★不再有进度/来源标/各息回看 */
function render() {
    if (!ctx) return;
    const inter = ctx.interactive || {};
    const seg = inter.segment || null;

    // ★★P2-D：把「行路 · 与X同行」（+ 目的地）写在**界面提示行**。
    //   为什么在 `render()` 里写而不只在 `setLayerMode` 里写一次：目的地名可能比模式切换更晚到
    //   （`/open` 回包才带 `targetSceneName`），写两处会出现"进了模式但提示还是旧文案"。
    const hint = byId('movement-hint');
    if (hint) hint.textContent = movementHintText(ctx.companionName, ctx.toSceneName);
    // ★★P4（雷 2026-10-20）· **「第 N 息」回到界面**（只 N；M/成数/尚余一概不写）。
    //   为什么与身份行**分两个节点写**（`.dialogue-header` 里的两行）：
    //     ① 生命周期不同：身份（与谁同行·往哪）**整程不变**；息号**每息变** ——
    //        同族的既有分工就是这么定的（`#movement-hint` 整程 vs `#movement-notice` 瞬时，
    //        见 main-window.html 里那两段注释：合并 ⇒ 一处刷新覆盖另一处）。
    //     ② 判据单一：`movementHintText()` 的契约被既有锚钉成"只写身份"
    //        （`tests/movement-speaker-hint-anchors.test.js` D2/D3b）；把 N 塞进去就得改那份
    //        已定音的锚，且每息重写一次静态身份行（无谓 DOM 写）。
    //   为什么写在 `render()` 里：`render()` 是"一拍读数上屏"的唯一入口（回包后必调），
    //     息号就来自这一拍的回包（`inter.progress` / `inter.breathCount`）。
    //   ★点正文翻页**不会**改这个数（没有新回包）—— 正是对的：还在读第 N 息。
    const breathEl = byId('movement-breath');
    if (breathEl) breathEl.textContent = movementBreathText(inter.progress, inter.breathCount);
    // ★★P2-B：进度行 / 来源标 / 各息回看**三样开发信息已撤出玩家界面**。
    //   它们的数据没有消失（仍在 `/advance` 回包与库里），只是搬到观测台看 ——
    //   本层留给玩家的只有：身份提示行 + 正文 + 输入行 + 两枚按钮 + 一行瞬时提示。
    //   ★"想看一眼"的出口 = 下面的 `logMoveProbe`（console·侦察用，不是 UI）。

    // ★★C1.6（清单⑤）：**删掉自写的 `.speaker-name`**
    //   改前这里有一行 `title.textContent = movementSpeakerTitle(seg)`（写"本息的代表发言人"）。
    //   现在 `.speaker-name` 由 `displayDialogueItem` 按**当前这一条**的 VRC speaker 写 ——
    //   ★必须删：留着就是"整息一个名字"，会把逐段换人（旁白→银蕊→轩镜霓裳）盖回成一个人；
    //     而且它是**第二份"谁在说"的判据**（VRC 段锚定 vs 段级代表发言人），必然漂移。
    //   ★`movementSpeakerTitle` 没有变成死件：`logMoveProbe` 的 `speaker` 一格仍读它（侦察要"本息代表"）。

    // ★★P2-C：审计息（纳象/验象）**不进正文、不进配音**，只留一行侦察读数。
    //   ★C1.6 之后"不进正文"还有第二道：审计息**根本不进队列**（`movementNewPartItems` 前置①）。
    //     这里这道判据仍然必要 —— 它管的是**声音**：`inter.segment` 若本身是审计息（旧珠 /
    //     未合并的拍），"下面那条显示路"会把它的 parts 念出来（另一种打断）。
    //   ★P5 改写：本层不再派配音 ⇒ 审计分支的职责从"作废自己的链"退化为"**停声**"（一行）。
    const isAudit = movementIsAuditSegment(seg);
    if (isAudit) {
        // 停声：上一段若还在念，不能让它接着念下去（审计句既不上屏，也不该有声）
        stopMovementVoice();
        // ★埋点/侦察：审计不显示，但必须留得下"这一息审计了什么、判过没有"
        console.info(auditProbeLine(seg));   // eslint-disable-line no-console
    } else {
        // ★★C1.6（清单⑤）：正文走**对话珠推进器**，一次出一条（多段 = 多点几次读）
        //   ——旧的 `revealBodyText(byId('dialogue-text'), bodyText)` 一次铺整息已删。
        //
        // ★★P5（2026-10-20 晚 · 雷实测问题2）：**本层不再派配音**。
        //   改前这里跟着一句"把本息的整串 parts 交给串行链自动念完"——那正是雷听到的 auto。
        //   现在派发权在 `displayDialogueItem`（推进器内部）：**出一段 ⇔ 派一次**，
        //   所以"一息 N 段"在玩家翻页之前只会派第 1 段（V2 锚）。
        //   ★这里**什么都不做**是对的：队列空/全被审计滤掉时，让在播的那一段自然念完
        //     （改前调 `cancelMovementVoice()` 的语义也只是"不再派下一段"，同样不掐断在播的那句）。
        showNextMovementPart();
    }

    // ★P2-B/C：一息一行的**侦察读数**（进度/来源/段数/审计判定）——只进 console，不进界面。
    logMoveProbe(inter, seg, isAudit);
}

/**
 * ★P2-B · 每息的侦察读数（console 一行）
 *
 * 做了什么：把**刚撤出玩家界面**的三样（进度 / 来源标 / 段数）连同审计判定打进 console。
 * 为什么：雷要"观测台内看"，但排查时总不能为了看一眼进度去开观测台点三下——
 *   一行 console 既满足"开发信息不进玩家界面"，又不让调试变瞎。
 * 为什么用纯函数产出（`movementProgressText` / `movementTagBadge`）：它们是**唯一**的句式与
 *   0.8/1.0 判据实现；这里只调用不重写（否则 console 与观测台会各说一套）。
 * ★为什么不 `console.log(inter)` 整个回包：回包里含 `segments[]`（整条路），
 *   一次一屏、还有隐私文本；只打"这一息的读数"才可读。
 */
function logMoveProbe(inter, seg, isAudit) {
    try {
        const badge = seg ? movementTagBadge(seg) : null;
        const line = {
            progress: movementProgressText(inter.progress),
            origin: badge ? badge.label : '无本息',
            originKey: badge ? badge.key : '',
            breathCount: inter.breathCount,
            segments: Array.isArray(inter.segments) ? inter.segments.length : 0,
            beat: inter.beat || null,
            audit: !!isAudit,
            speaker: seg ? movementSpeakerTitle(seg) : '',
            length: seg && seg.text ? String(seg.text).length : 0
        };
        console.info('[MOVE-侦察]', JSON.stringify(line));   // eslint-disable-line no-console
    } catch (e) {
        // 侦察永不影响主链（埋点不是业务）
    }
}

/**
 * 记下被顶掉的那一面（只在**真的切换**时抓，避免连点覆盖成空白）
 * ★★P3-2：除正文/名字/情绪外，还抓**头像 / 缘相点 / VRC 上下文 / 舞台聚焦**
 *   （为什么：见 `layerSnapshot` 的头注 —— 移动的 `ingestVRC` 是单槽覆盖，不抓就还不回去）。
 */
function snapshotDialogueLayer() {
    // ★已在移动模式里（重复进入的极端时序）⇒ 保留"真正进移动前"那一面，不覆盖成移动段
    if (readLayerSnapshot('dialogue')) return;
    const textEl = byId('dialogue-text');
    const emotion = byId('dialogue-emotion');
    const speaker = speakerEl();
    const avatar = byId('speaker-avatar-img');
    const dots = document.querySelectorAll('#dialogue-layer .resonance-dot');
    const focused = document.querySelector('#character-layer .stage-focused');
    writeLayerSnapshot('dialogue', {
        speaker: speaker ? speaker.textContent : '',
        emotion: emotion ? emotion.textContent : '',
        textHtml: textEl ? textEl.innerHTML : '',
        // 控件原文也归共享快照；realm 离开时可还回普通对话，不靠第二份文案表。
        closeText: byId('dialogue-close')?.textContent || '',
        closeTitle: byId('dialogue-close')?.title || '',
        sendText: byId('dialogue-send')?.textContent || '',
        inputPlaceholder: byId('dialogue-input')?.placeholder || '',
        // 头像：移动段会把 src 换成同行者（`displayDialogueItem` 写 `#speaker-avatar-img`）
        avatarSrc: avatar ? avatar.src : '',
        avatarAlt: avatar ? avatar.alt : '',
        // 缘相点：只记 active 位（档位是 1~3 的布尔序列，不记颜色/样式）
        resonance: Array.prototype.map.call(dots, (dot) => !!(dot.classList && dot.classList.contains('active'))),
        // VRC 呈现上下文三格（`vrc-adapter.js:39-42` 的 `ingestVRC` 会整格覆盖）
        vrcCurrent: state._vrcCurrent || null,
        vrcSegmentIndex: state._vrcSegmentIndex,
        vrcCharacterStates: state._vrcCharacterStates || null,
        // 舞台聚焦：`stage-manager.js` 给聚焦槽挂 `.stage-focused`，槽上 `dataset.id` = 角色 id
        focusId: focused && focused.dataset ? (focused.dataset.id || '') : ''
    });
}

/**
 * 收层：把进移动前那面**原样还回去**
 * ★★P3-2（2026-10-20）：顺序不可换 —— **先还 VRC 上下文，再还 DOM，最后还聚焦**：
 *   · 正文/头像/缘相读的是呈现上下文里的 speaker / 情绪，先还状态再还画面才不会"画面对了、
 *     下一段又按移动段校准"；
 *   · 聚焦放最后：`updateStageFocus` 会碰舞台，若先点焦点再写 VRC 状态，表情 CG 又会被冲掉。
 * ★边界：这里**不重绘舞台角色**（`renderCharacters`）—— 收层紧接着 `finishArrival` 会调
 *   `panels.refreshAfterExternalMove`（按**新场景**重取在场集并重绘）；在这里再画一遍旧场景
 *   既会和那次刷新打架，也会踩 CG 切换的 1.5s 冷却。还原的三格状态会被那次刷新正确消费。
 */
function restoreDialogueLayer() {
    const snap = consumeLayerSnapshot('dialogue');
    // ⓪ ★P3-2：先作废在途显影 —— 移动那段的打字机若还在跑，下一拍会把**移动正文**写回
    //   `#dialogue-text`，把下面刚还原的对话正文盖掉（`cancelTypewriter` 只作废世代、不写 DOM）。
    //   ★放在 `if (!snap) return` **之前**：快照缺了也要收显影，否则收层后仍会被移动正文盖回。
    cancelTypewriter();
    if (!snap) return;
    // ① 呈现上下文（移动 ingest 覆盖过的那三格）
    setState({
        _vrcCurrent: snap.vrcCurrent || null,
        _vrcSegmentIndex: snap.vrcSegmentIndex,
        _vrcCharacterStates: snap.vrcCharacterStates || null
    });
    // ② 正文 / 名字 / 情绪（C1.5 既有）
    const speaker = speakerEl();
    if (speaker) speaker.textContent = snap.speaker;
    const emotion = byId('dialogue-emotion');
    if (emotion) emotion.textContent = snap.emotion;
    const textEl = byId('dialogue-text');
    if (textEl) textEl.innerHTML = snap.textHtml;
    const closeBtn = byId('dialogue-close');
    if (closeBtn && snap.closeText !== undefined) {
        closeBtn.textContent = snap.closeText;
        closeBtn.title = snap.closeTitle || '';
    }
    const sendBtn = byId('dialogue-send');
    if (sendBtn && snap.sendText !== undefined) sendBtn.textContent = snap.sendText;
    const input = byId('dialogue-input');
    if (input && snap.inputPlaceholder !== undefined) input.placeholder = snap.inputPlaceholder;
    // ③ 头像（P3-2 新增：改前停在同行者头像上）
    const avatar = byId('speaker-avatar-img');
    if (avatar) {
        avatar.src = snap.avatarSrc;
        avatar.alt = snap.avatarAlt;
    }
    // ④ 缘相点（P3-2 新增：改前停在 `item.resonance` 的恒值上）
    const dots = document.querySelectorAll('#dialogue-layer .resonance-dot');
    dots.forEach((dot, i) => {
        if (dot.classList) dot.classList.toggle('active', !!snap.resonance[i]);
    });
    // ⑤ 舞台聚焦（P3-2 新增：进移动时被交给同行者）
    try {
        // 名称不必还原：`updateStageFocus` 给了 id 就按 id 找人（同名/改名都不误伤）
        updateStageFocus(null, snap.focusId || null);
    } catch (error) {
        console.warn('[MovementLayer] 还原舞台聚焦失败（静默降级）:', error && error.message);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// 推进 / 结束
// ══════════════════════════════════════════════════════════════════════════

/**
 * 「继续」/「到此为止」的唯一出口
 *
 * ★★P4（2026-10-20 · 雷：「继续按钮承载了两个功能……容易误操作」）· **「继续」不再翻页**
 *
 * 【一层·删掉了什么】C1.6 那条
 *     if (action === 'continue' && state.movementQueue.length > 0) { showNextMovementPart(); return; }
 *   ⇒ 本函数现在**只有一件事**：把这一息交出去（框里有话 = 带 `playerInput`；留空 = 沉默继续）。
 *   ★翻页语义**整条移除**，不是"降级保留"：两个功能共处一枚按钮时，玩家在框里打了字再按，
 *     得到的是"只翻页、没发出"（雷实测的误操作），而这从界面上无从预判。
 *
 * 【二层·翻页交给谁】点正文 / 空格 / →（`interactions.js`，与对话珠同一套 GALGAME 范式）。
 *   那条路**不花息**（只 shift `movementQueue` 里**已到手**的段）⇒ "读下一句"理应是它，
 *   而不是这枚会真的发 `/movement/advance` 的按钮。
 *
 * 【三层·删了之后"还推得动吗"（要防的是"只能点正文且正文被遮挡时推不动"）】
 *   ① 点正文是**主入口**：`#dialogue-layer` **整片**可点（不只正文那一行文字）。
 *   ② 对话层被收起（"看立绘"态）时正文确实不可点，但**输入框与这枚按钮仍在** ⇒
 *      这里照旧发 `/movement/advance`，任何时候都推得动。
 *   ③ 队列里没读完的段**不丢**：它们仍在 `state.movementQueue` 里，
 *      `enqueueNewMovementParts()` 只往后追加、`render()` / 点正文都从**队头**出
 *      ⇒ 顺序不变、一条不少（本拍多段只是晚一两下读到）。
 *   ★锚 G7（"按钮不再翻页"）= `tests/movement-click-advance-anchors.test.js`：
 *     行为锚——队列非空时按「继续」**仍调** `movementApi.advance`、且**不调** `showNextMovementPart`。
 *
 * @param {'continue'|'end'} action
 */
async function submit(action) {
    // ★防重复点击第二道闸：第一次点击已经把 busy 置 true，第二次直接丢在这里
    //   （DOM 的 disabled 在极端时序下可能还没生效 —— 两个闸都留）
    if (!ctx || !ctx.entryId || ctx.busy) return;
    const inputEl = byId('dialogue-input');
    const typed = inputEl ? String(inputEl.value || '') : '';

    // ★★G2 C（Q-06 定音·甲案）· **未读完先二次确认**：
    //   队列里还有没读的段时点「继续」⇒ **只提示、不花息**；再点一次才真的发 `/advance`。
    //   为什么是"提示行"而不是弹窗：弹窗会打断读正文（雷的「不打断」口径）。
    //   ★为什么放在 `setBusy` 之前：第一次点击不能进 loading/不能锁输入框（玩家还要继续读）。
    //   ★队列空 ⇒ 直接走（零成本，不打扰）。
    const unread = Array.isArray(state.movementQueue) ? state.movementQueue.length : 0;
    if (action === 'continue' && unread > 0 && !ctx.continueConfirm) {
        ctx.continueConfirm = true;
        showNotice(MV.continueConfirm(unread));
        return;
    }
    if (ctx.continueConfirm) ctx.continueConfirm = false;

    // ★★P4：翻页闸已删（判据与"为什么不会推不动"见本函数头注的三层）。
    //   本处只剩一条路：带/不带 `playerInput` 发一次 `/movement/advance`。
    const payload = movementAdvancePayload(action, typed);
    const submitted = payload.playerInput || '';

    showNotice('');
    setBusy(true);
    setLoading(true);
    try {
        const res = await movementApi.advance({
            saveId: state.saveId,
            entryId: ctx.entryId,
            ...payload
        });
        const data = res && res.data && res.data.bead ? res.data.bead : null;
        if (!data) throw new Error('回包缺少 bead（交互通道形状不符）');

        ctx.interactive = data;
        // ★A-10：本拍若把"没吃掉的最后一句话"存成落地后便签，抵达弹窗要换文案
        ctx.pendingUtterance = data.pendingUtterance === true;
        // 已经送出去才清空：没送出去的那句要留在框里（否则玩家以为说过了）
        if (inputEl && payload.playerInput) inputEl.value = '';
        // ★「到此为止」的回包**不带本息段**（`endMovementBead` 不生成文字，`buildInteractivePayload`
        //   会把 `segment` 回落成 `segments[0]`）⇒ 若照旧 render()，最后一段会在收层前**闪回第一段**。
        //   ⇒ end 不重绘，让屏上留着的"最后写过的那一息"一直是玩家读的那一段。
        if (action === 'continue') {
            // ★★C1.6（清单⑥）：回包 → 适配 VRC + **填队列** → 再绘（序不可换：render 要读队列）
            enqueueNewMovementParts(data);
            render();
        }

        const sealed = data.movementPhase === 'closed' || data.ended === true;
        if (sealed) {
            await finishArrival({
                submittedInput: submitted,
                sealed: true,
                draftLeft: action === 'end' && typed.trim() !== ''
            });
            return;
        }
        setLoading(false);
    } catch (error) {
        setLoading(false);
        await handleAdvanceFailure(error, submitted);
    } finally {
        // ★回包后恢复（模式已退出时 ctx=null ⇒ 不再碰 DOM）
        if (ctx) setBusy(false);
    }
}

/** 推进失败分流（四种 409 + 其余） */
async function handleAdvanceFailure(error, submitted) {
    const code = error && error.code;
    const plan = movementErrorPlan(code);
    const planMessage = plan.messageKey ? MV[plan.messageKey] : '';
    const detail = error && error.message ? String(error.message) : '';

    if (plan.action === 'arrive') {
        // 409 的"路已封"是**常态**，不是故障 ⇒ 按抵达处理（不弹"失败"把玩家吓一跳）
        await finishArrival({ submittedInput: submitted, sealed: true, reason: planMessage });
        return;
    }
    if (plan.action === 'fallback') {
        // 凝缩态在 advance 侧没有目的地可再邀 ⇒ 收层 + 如实告知（旧珠/凝缩珠由旧通道展示）
        await finishArrival({ submittedInput: submitted, sealed: true, reason: planMessage });
        return;
    }
    if (plan.action === 'retry') {
        // 并发冲突：留在本层，玩家可再点一次（后端条件更新不会覆盖前一段）
        showNotice(planMessage);
        return;
    }
    // 未知错误：把后端 message 如实亮出来（失败必须响亮），层留在原处
    showNotice(detail || MV.unknownError);
}

/**
 * ★★P3-4 · 等这一段的逐字显影走完（至少留 `minMs`，最多等 `maxMs`）
 *
 * 【为什么不是固定 sleep】一拍多段的显影时长不同（档位 × 字数）：固定 900ms 会把长段
 *   拦腰截断、短段又白等；`state.typewriterActive` 是显影的唯一真状态（`typewriteText` 写它）。
 * 【为什么还要上限】抵达是硬节奏：显影被玩家点掉会提前结束；卡住（异常世代）也不能拖住遮罩。
 */
async function waitTypewriterSettled(minMs, maxMs) {
    const started = Date.now();
    const floor = Math.max(0, Number(minMs) || 0);
    const cap = Math.max(floor, Number(maxMs) || floor);
    while (true) {
        const elapsed = Date.now() - started;
        if (elapsed >= cap) return;
        if (elapsed >= floor && !state.typewriterActive) return;
        await sleep(MV.arrivalPartPollMs);
    }
}

/**
 * ★★P3-4 · 抵达/封珠前把**还没出的段**逐条出完（预算内）
 *
 * 【改前的病】`render()` 一拍只出第 1 条；`finishArrival` 睡 `arrivalHoldMs` 后
 *   `resetMovementDom()` 清队列 ⇒ 第 2..N 条正文**从未上屏**（P3 新增未登记项）。
 * 【现在】按 `movementArrivalDrainPlan` 的预算逐条 `showNextMovementPart()`，
 *   每条等显影走完（≥`arrivalPartDwellMs`，≤`arrivalPartDwellMaxMs`）。
 *   预算内出不完 ⇒ 返回 `leftover`，**调用方必须如实告知段数**（不许静默）。
 * 【配音为什么**不另派**】★P5 之后配音是"出几段派几次"，由 `showNextMovementPart` →
 *   `advanceDialogue` → `displayDialogueItem` **顺带**派出去的 ⇒ 本函数补一条正文，那一条的声音
 *   自然跟着派。**不许在这里再补派一次**：那会让同一句被念两遍（两路各派一次，正是 P5 要终止的形态）。
 *   ★代价（如实登记·§十四 盲区②）：抵达时逐条补出会"一条接一条打断前一条"（每条至少留
 *   `arrivalPartDwellMs`），最后一条在 `arrivalHoldMs` 后被 `stopMovementVoice()` 收尾 ⇒
 *   抵达那几秒的听感是"念一半就翻" —— 与玩家狂点正文的 GALGAME 语义同型，不是新病。
 * 【不做的事】不改队列语义（`showNextMovementPart` 仍是唯一出条口）、不发 `/advance`。
 *
 * @returns {Promise<{shown:number, leftover:number}>} leftover > 0 ⇒ 必须告知
 */
async function drainMovementQueueBeforeArrival() {
    const plan = movementArrivalDrainPlan(state.movementQueue.length);
    const startedAt = Date.now();
    let shown = 0;
    while (shown < plan.show && state.movementQueue.length) {
        // 硬上限：单段等待可能比估账更长（长段显影）⇒ 总时长到点就停，剩余照实告知
        if (Date.now() - startedAt >= MV.arrivalDrainMaxMs) break;
        if (!showNextMovementPart()) break;
        shown += 1;
        await waitTypewriterSettled(MV.arrivalPartDwellMs, MV.arrivalPartDwellMaxMs);
    }
    return { shown, leftover: state.movementQueue.length };
}

/**
 * 封珠 / 抵达：短暂遮罩 + **退出移动模式** + 追上后端已迁的位置
 *
 * ★为什么这里**不**调 `saveApi.move`：§十九 定音"两个封珠点都迁位置"，
 *   而迁位在**服务层**（`_migratePositionOnArrival`）完成 ⇒ 前端再写一次就是双写
 *   （movement-dialog 的 S1-3 是同一条铁律）。这里只"追上事实"。
 *
 * ★C1.5：收层 = `setLayerMode('dialogue')` + 把入场时顶掉的那一面还回去。
 *   **不再** `classList.add('hidden')`（那一层就是对话层，它一直都在）。
 *
 * @param {Object} params
 * @param {string} [params.submittedInput] 玩家这次提交的原话（continue 才有）
 * @param {boolean} [params.sealed]        是否封珠
 * @param {string} [params.reason]         要如实告诉玩家的原因（409 文案等）
 * @param {boolean} [params.draftLeft]     「到此为止」时框里还留着话
 */
async function finishArrival({ submittedInput = '', sealed = true, reason = '', draftLeft = false } = {}) {
    if (!ctx) return;
    const targetSceneId = ctx.toSceneId;
    const label = hexagramLabel();
    const unanswered = movementShouldTellUnanswered(submittedInput, sealed);
    // ★A-10：捕获"这一拍是否已把话存到落地后"（ctx 稍后会置 null）
    const pendingStored = ctx.pendingUtterance === true;

    setLoading(false);
    // ★★P3-4（2026-10-20）：封珠这一拍若还有没出的段，**先逐段出完**（预算内），
    //   再走"最后一段留屏 → 停声 → 遮罩 → 收层"。改前直接 `sleep(arrivalHoldMs)` 后
    //   `resetMovementDom()` 把队列剩下的正文静默清掉（P3 新增未登记项：正文+配音都被截）。
    //   ★裁定"出完"而不是"到此为止、剩余不入正文"：正文是这一程的产出，丢一段＝白走一息；
    //     代价只是抵达前多留几秒（预算收在 `MV` 表里，且显影被玩家点掉会提前结束）。
    //   ★兜底：预算内仍出不完 ⇒ 剩余段数如实写进提示行（不静默），回看走「经历」。
    let noticeText = [reason, draftLeft ? MV.endWithDraft : ''].filter(Boolean).join(' ');
    if (noticeText) showNotice(noticeText);
    const drained = await drainMovementQueueBeforeArrival();
    if (drained.shown || drained.leftover) {
        console.info('[MOVE-抵达]', JSON.stringify({ shown: drained.shown, leftover: drained.leftover })); // eslint-disable-line no-console
    }
    if (drained.leftover > 0) {
        noticeText = [noticeText, MV.arrivalLeftover(drained.leftover)].filter(Boolean).join(' ');
        showNotice(noticeText);
    }

    // ① 最后一段留屏（玩家看得完）
    await sleep(draftLeft ? MV.endDraftHoldMs : MV.arrivalHoldMs);
    // ①.5 停声：本程的配音必须自管收尾 —— 最后一段的话不该跟着玩家走进下一个场景
    //      ★P5：改前这里是就地 `dispatchEvent('dialogue:voice-stop')`；现在收进 `stopMovementVoice()`
    //      一处（判据/出口只有一份，锚直接钉那个函数与它的三个调用点）。
    stopMovementVoice();
    // ② 短暂遮罩（复用 #scene-transition-overlay；雷定音"现阶段可以暂时用短暂遮罩替代"）
    await playBriefMask(label, MV.maskMs);
    // ③ 退出移动模式 + 还回被顶掉的那一面
    ctx = null;
    resetMovementDom();
    setLayerMode('dialogue');
    restoreDialogueLayer();
    // ④ 追上后端已发生的迁移（位置/在场角色/场景面/地图广播都在这个既有单点里）
    try {
        const panels = await import('./panels.js?v=84');
        await panels.refreshAfterExternalMove(targetSceneId);
    } catch (error) {
        console.warn('[MovementLayer] 抵达后刷新失败（静默降级）:', error && error.message);
    }
    // ⑤ ★不能静默吞掉玩家刚说的话（第 9 息收到输入但珠已封 —— P2 登记项）
    //   ★A-10：若服务端已把这句话存成 pendingPlayerUtterance ⇒ 换文案"留到落地后"，
    //     不再说"没有写进这一程"（那句话已经接住，只是不在本珠）。
    if (unanswered) {
        openMovementDialog({
            title: pendingStored ? MV.unansweredStoredTitle : MV.unansweredTitle,
            message: [reason, pendingStored ? MV.unansweredStored : MV.unanswered].filter(Boolean).join(' '),
            options: [{ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }]
        });
    }
}

// ══════════════════════════════════════════════════════════════════════════
// 进入：`/open` 拿首息
// ══════════════════════════════════════════════════════════════════════════

/**
 * 打开交互通道（`panels.js` 的"相邻场景 → 同行"入口会先走这里）
 *
 * @param {Object} params
 * @param {string} params.targetSceneId 目的地场景 id
 * @param {string} [params.targetSceneName] 目的地名（只用于标题；缺省不编）
 * @param {string} params.characterId 同行者 id
 * @param {string} [params.characterName] 同行者名（用名非 ID）
 * @param {string} [params.customText] 玩家启程前说的那句话（透传给后端判定）
 * @param {string} [params.requestId] ★幂等键：**同一次用户动作**（含失败后回落 `/invite`）沿用同一个
 * @returns {Promise<boolean>} true = 本通道已接住（模式已进 / 拒绝已呈现）；
 *                            false = 让调用方回落旧通道 `/invite`（凝缩态或失败）
 */
export async function openInteractiveMovement({
    targetSceneId,
    targetSceneName = '',
    characterId,
    characterName = '',
    customText = '',
    requestId = ''
} = {}) {
    if (!targetSceneId || !characterId) return false;   // 无人可邀 ⇒ 旧通道（独自前往/自定义都还在）
    if (!state.saveId) return false;                    // 未选档 ⇒ 交给旧通道的失败呈现

    if (ctx && ctx.entryId) {
        // 已有一段路在走：不叠第二颗珠（后端没有"并发两段路"的语义）
        showNotice(MV.busyRoad);
        return true;
    }

    // ★C1.5：一层只能承一种模式 —— 对话的 AI 还没落地时**不许抢层**（否则回包写进移动正文）。
    //   ★这里返回 true（= 已接住）：若返回 false，调用方会去 `/invite` 再落一颗珠，
    //     而玩家其实只是想先走 —— 两颗珠比"等一下"更糟。
    if (dialogueRequestInFlight()) {
        closeMovementDialog();
        openMovementDialog({
            title: MV.dialoguingTitle,
            message: MV.dialoguing,
            options: [{ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }]
        });
        return true;
    }

    // ★幂等：同一次用户动作 = 同一个 clientRequestId。回落 `/invite` 时调用方**沿用同一个**
    //   ⇒ 若 `/open` 其实已落珠（"写成功后响应丢了"），旧通道的重投只会取回那颗珠，不落第二颗。
    const clientRequestId = requestId || newClientRequestId();

    let res;
    try {
        res = await movementApi.open({
            saveId: state.saveId,
            characterId,
            destination: targetSceneId,
            ...(customText ? { customText } : {}),
            clientRequestId
        });
    } catch (error) {
        return handleOpenFailure(error);
    }

    const data = (res && res.data) || null;
    if (!data) {
        console.warn('[MovementLayer] /open 回包为空 ⇒ 回落旧通道 /invite');
        return false;
    }

    // 拒绝/反问/话没说完：`/open` 与 `/invite` 的判定同源 ⇒ 呈现口径也交回既有弹层
    if (data.decision && data.decision !== 'agree') {
        closeMovementDialog();
        showRefusal(data, { targetSceneId, targetSceneName });
        return true;
    }

    const inter = data.interactive || null;
    if (!inter || !inter.entryId) {
        // ★这里**不能**回落 `/invite`：`decision==='agree'` 意味着后端**很可能已经落了珠**
        //   （只是回包形状不符 / 旧后端）⇒ 再打 `/invite` 就是第二颗珠（"同一动作两颗珠"）。
        //   `/open` 不迁位置、不碰时间 ⇒ 玩家其实已经在路上了，只是本层拿不到正文。
        //   ⇒ 如实告知并**收手**（这一程可在经历/地图里看到），把幂等键留在后端（同动作重投也不会双落）。
        console.warn('[MovementLayer] /open 已 agree 但回包缺 interactive ⇒ 不回落 /invite（防双珠）');
        closeMovementDialog();
        openMovementDialog({
            title: MV.openedNoDataTitle,
            message: MV.openedNoData,
            options: [{ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }]
        });
        return true;
    }

    // ★到这里才关掉选择器：失败/凝缩时它还开着，"无缝兜底到旧通道"才成立
    closeMovementDialog();

    return enterMovementModeWith({
        inter,
        characterId,
        toSceneId: targetSceneId,
        toSceneName: targetSceneName,
        companionName: characterName
    });
}

/**
 * ★★E-03乙：**进入移动模式**（唯一实现——`/open` 新程与「继续这一程」续程共用同一段）。
 *   `ctx.entryId` 一律取 `inter.entryId`（续程入口复用的也是同一颗在途珠）。
 * @returns {Promise<boolean>} true = 已进入；false = 缺层/缺数据（调用方自行决定提示）
 */
async function enterMovementModeWith({ inter, characterId = '', toSceneId = '', toSceneName = '', companionName = '' } = {}) {
    if (!inter || !inter.entryId) return false;
    const layer = layerEl();
    if (!layer) {
        console.warn('[MovementLayer] 页面缺少 #dialogue-layer ⇒ 无法进入移动模式');
        return false;
    }

    // ★进入：短暂遮罩（照现有过场用法；卦象大字沿用同一套视觉语言）
    await playBriefMask(hexagramLabel(), MV.maskMs);

    // ★先把"被顶掉的那一面"记下来（可能是上一段对话的正文/名字/情绪），再进模式
    snapshotDialogueLayer();
    bindLayerOnce();
    setLayerMode('movement');

    ctx = {
        entryId: inter.entryId,
        // ★同行者 id（配音 speakerId / 舞台聚焦都靠它）；含义与 `/open` 入参同一个值
        characterId: characterId || '',
        toSceneId: toSceneId || '',
        toSceneName: toSceneName || '',
        companionName: companionName || '',
        interactive: inter,
        busy: false,
        // ★★C1.6：入队游标 —— "整条路的 segments 摊平后，已经入到第几段"。
        //   为什么记在 ctx 而不是 state：它是"这一程"的进度，收层即弃（不跨珠、不该被观测台读）。
        vrcPartCount: 0,
        // 当前灌进 VRC 的是第几息（`-1` = 还没灌）——换息才重灌角色情绪（会典 65 表情 CG 随段切换，
        // 但同一息内各段的角色情绪是同一张 `_vrcCharacterStates`，重复灌只会多触发一次舞台重绘）
        vrcSegOrdinal: -1
    };

    // ★对话层若被玩家收起过（"看立绘"态），先展开 —— 否则走路的正文看不见。
    //   ★调**它自己的**按钮而不是直接摘类：收起态还有 body 类与箭头字形，那套归
    //   interactions.js 的处理器（一处权威）；自己摘类会留下"箭头朝上但已展开"的假状态。
    if (layer.classList.contains('collapsed')) {
        const collapseBtn = byId('dialogue-collapse-btn');
        if (collapseBtn) collapseBtn.click();
    }

    resetMovementDom();
    // ★把舞台焦点交给同行者（照对话珠"说话人高亮"那套，`updateStageFocus(speakerName, characterId)`）。
    //   只在进模式时点一次：移动模式只有一个同行者，逐息重复 focus 只会反复触发同一段聚焦动画。
    //   失败静默 —— 聚焦是观感，不该阻断"这一程已经开了"。
    if (ctx.characterId) {
        try {
            updateStageFocus(ctx.companionName, ctx.characterId);
        } catch (error) {
            console.warn('[MovementLayer] 舞台聚焦失败（静默降级）:', error && error.message);
        }
    }
    // ★★C1.6（清单⑦）：`setLayerMode` 之后、`render()` 之前 —— 适配 VRC + 填队列（序不可换：
    //   render 的第一件事就是从队列取一条正文；不先入队首屏就是空的）。
    //   ★放在 `resetMovementDom()` 之后：那个函数会把队列清空（新的一程从零开始）。
    enqueueNewMovementParts(inter);
    render();
    setLoading(false);
    setBusy(false);
    return true;
}

/**
 * ★★T-14 / RESPOND-UNIFY：**对外公开的"用现有回包进层"入口**（`/respond` 交互态复用）。
 *
 * 为什么加这个薄包装而不让调用方直接 import 内部实现：
 *   `enterMovementModeWith` 是模块内私有（参数含 `inter`）；`movement-dialog.js` 只需要"拿
 *   后端 interactive + 同行者/目的地上下文 → 进入同一移动层"。包一层 = 保持单一进入实现，
 *   外部只传数据、不碰层状态机（也不许它自己 setLayerMode）。
 * ★不新建 UI、不调 /open、不重复建珠：`ctx.entryId` 就是 `/respond` 已落的那颗开放珠。
 *
 * @param {Object} params
 * @param {Object} params.interactive `/respond` 回包的 interactive（必须含 entryId）
 * @param {string} [params.characterId] 同行者 id（配音/舞台聚焦）
 * @param {string} [params.companionName] 同行者名（用名非 id）
 * @param {string} [params.toSceneId] 目的地 id
 * @param {string} [params.toSceneName] 目的地名
 * @returns {Promise<boolean>} true = 已进入移动模式
 */
export async function enterMovementModeFromPayload({
    interactive,
    characterId = '',
    companionName = '',
    toSceneId = '',
    toSceneName = ''
} = {}) {
    if (!interactive || !interactive.entryId) return false;
    if (ctx && ctx.entryId && ctx.entryId !== interactive.entryId) {
        // 已有一段路在走且不是同一颗珠 ⇒ 不抢层（正常单程下不会发生；防双开）
        showNotice(MV.busyRoad);
        return true;
    }
    return enterMovementModeWith({
        inter: interactive,
        characterId,
        toSceneId,
        toSceneName,
        companionName
    });
}

/**
 * `/open` 失败：
 *   · ★E-03乙：`MOVEMENT_OPEN_EXISTS` ⇒ **绝不回落 `/invite`**（否则仍叠第二颗珠）——
 *     弹「上一程还没走完」（继续/结束/知道了），本层已接住 ⇒ 返回 true。
 *   · 凝缩态 ⇒ 静默回落旧通道（那是**可判的常态**，不是故障）；
 *   · 其余失败 ⇒ 同样回落（旧通道有自己的失败响亮呈现），但留 console 线索。
 * @returns {boolean} true = 本层已接住（不再回落 `/invite`）；false = 交给 `/invite`
 */
function handleOpenFailure(error) {
    const code = error && error.code;
    if (movementOpenBlockedCode(code)) {
        showOpenExistsDialog(error);
        return true;
    }
    const condensed = (error && error.errors && error.errors.condensed === true)
        || (error && error.condensed === true)
        || MV_FALLBACK_CODES.indexOf(code) >= 0;
    if (condensed) {
        // ★凝缩态**不建珠**：这一程本来就没有逐息结构 ⇒ 绝不能假装进入移动模式
        console.info('[MovementLayer] 凝缩态 ⇒ 回落旧通道 /invite（不建交互珠）');
        return false;
    }
    console.warn('[MovementLayer] 交互通道开启失败，回落旧通道 /invite:', code || (error && error.message));
    return false;
}

/**
 * ★★E-03乙（Y-E2 定音）：本档已有在途一程的弹层（三出口）
 *   · 继续这一程 ⇒ `GET /active`（只读）→ 复用 `enterMovementModeWith`（同一颗珠，不新建）
 *   · 结束这一程 ⇒ `POST /advance {action:'end'}`（现有收口；不自动封、由玩家决定）
 *   · 知道了 ⇒ 关闭（旧珠仍在，下次再开会再提醒）
 */
function showOpenExistsDialog(error) {
    const info = (error && error.errors) || {};
    const entryId = info.entryId || '';
    const breath = Number(info.breathCount) || 0;
    const max = Number(info.maxBreaths) || 0;
    openMovementDialog({
        title: MV.openExistsTitle,
        message: MV.openExistsMsg(breath, max),
        options: [
            {
                id: 'resume',
                label: '继续这一程',
                hint: entryId ? `从第 ${breath}/${max || '?'} 息续` : '',
                onSelect: async () => {
                    closeMovementDialog();
                    await resumeOpenJourney();
                }
            },
            {
                id: 'end',
                label: '结束这一程',
                hint: '未走完的路记为截断',
                onSelect: async () => {
                    closeMovementDialog();
                    await endPriorJourney(entryId);
                }
            },
            { id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }
        ]
    });
}

/** 续程：读只读读口 → 进入**同一个**移动模式（`ctx.entryId` 复用同一颗在途珠；不新建 UI） */
async function resumeOpenJourney() {
    if (!state.saveId) return false;
    try {
        const res = await movementApi.active({ saveId: state.saveId });
        const data = (res && res.data) || {};
        const inter = data.interactive || null;
        const ctxInfo = data.resume || {};
        if (!inter || !inter.entryId) throw new Error(MV.resumeFailed);
        const entered = await enterMovementModeWith({
            inter,
            characterId: ctxInfo.characterId || '',
            toSceneId: ctxInfo.toSceneId || '',
            toSceneName: ctxInfo.toSceneName || '',
            companionName: ctxInfo.companionName || ''
        });
        if (!entered) throw new Error(MV.resumeFailed);
        return true;
    } catch (error) {
        console.warn('[MovementLayer] 续程失败:', error && (error.code || error.message));
        openMovementDialog({
            title: MV.openExistsTitle,
            message: MV.resumeFailed,
            options: [{ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }]
        });
        return false;
    }
}

/** 结束上一程：走现有 `/advance action:'end'` 收口（不自动封；玩家明确选择才结束） */
async function endPriorJourney(entryId) {
    if (!state.saveId || !entryId) return false;
    try {
        await movementApi.advance({ saveId: state.saveId, entryId, action: 'end' });
        showNotice(MV.priorEnded);
        return true;
    } catch (error) {
        console.warn('[MovementLayer] 结束上一程失败:', error && (error.code || error.message));
        showNotice(MV.unknownError);
        return false;
    }
}

/**
 * 不能同行（拒绝/反问/话没说完）⇒ 交回**既有弹层**呈现
 *
 * 【为什么不在这里复制 `handleInviteDecision` 那套选项绑定】
 *   那套（accept_counter 带 redirectSceneId 重新邀请 / ack 关闭 / custom 展开输入）已经
 *   被 V9「死选项元锚」钉在 movement-dialog 里；复制一份 = 第二份绑定，迟早漂移。
 * 【退让了什么】本处只给三个**有真消费者**的出口（再问一次 / 独自前往 / 知道了），
 *   不直接呈现后端 options；玩家按「再问一次」就回到旧选择器，那条路会把 options 完整呈现。
 */
function showRefusal(data, { targetSceneId, targetSceneName }) {
    openMovementDialog({
        title: '未能同行',
        message: data.response || '这一程没能同行。',
        options: [
            {
                id: 'again',
                label: '再问一次',
                hint: '回到选择，换个说法',
                onSelect: async () => {
                    closeMovementDialog();
                    const legacy = await import('./movement-dialog.js?v=84');
                    legacy.openMovementInviteDialog({
                        targetSceneId,
                        targetSceneName,
                        preferInteractive: true
                    });
                }
            },
            {
                id: 'alone',
                label: '独自前往',
                onSelect: async () => {
                    closeMovementDialog();
                    const panels = await import('./panels.js?v=84');
                    await panels.moveToScene(targetSceneId);
                }
            },
            { id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }
        ]
    });
}

// ══════════════════════════════════════════════════════════════════════════
// 对锚开放（前几批惯例：纯函数 + 接线钉；浏览器侧不消费这些导出）
// ══════════════════════════════════════════════════════════════════════════
export {
    MV,
    // P2.5B：realm 进出场复用同一份对话呈现快照，不另造恢复链。
    snapshotDialogueLayer,
    restoreDialogueLayer,
    movementAdvancePayload,
    movementProgressText,
    movementTagBadge,
    movementErrorPlan,
    // ★E-03乙：`/open` 在途冲突码判据（纯函数；锚切片验证"不再回落 /invite"）
    movementOpenBlockedCode,
    movementShouldTellUnanswered,
    movementTypewriterSpeedKey,
    // ★P5 删掉了 `movementVoiceBudgetMs`（串行链的等待上限估算）—— 链没了，它没有第二个读者。
    //   ★本条即"删一个导出要有交代"的交代：想找它的人看本文件 P5 墓碑段。
    // ★★P3-4 新增：抵达前"补出剩余段"的预算计划（纯函数；锚直接跑它验"不静默丢段"）
    movementArrivalDrainPlan,
    movementSpeakerName,
    movementPartList,
    // ★C1.6 之后生产**不再**用它铺正文（正文走 `displayDialogueItem` 逐条出），
    //   但它仍是"整息拼版"的**唯一口径**（旁白 `（旁白）…` / 台词 `名：…`），
    //   锚（C2a/C3c/V9e 等）与"一眼看整息"的排查都读它 ⇒ 保留并继续由锚把守，
    //   不因为"这一批不用了"就删掉判据（删判据 = 让审计息又可能被拼回正文）。
    movementBodyText,
    // ★P2-C/D 新增（对锚与观测台开放；浏览器侧不消费这些导出）
    movementIsAuditSegment,
    movementSpeakerTitle,
    movementHintText,
    // ★P4 新增：「第 N 息」文案（只 N）—— 锚 G5/G6 直接跑它验"真的显示 / 不暴露开发细节"
    movementBreathText,
    auditProbeLine,
    // ★C1.6 新增：入队判据（摊平段 → 待播条目）——纯函数，锚直接跑它验"审计不进队列"
    movementNewPartItems
};

/** 当前是否在移动模式（供实测/探针；不参与业务判定 —— 判据本身就是 `state.layerMode`） */
export function isMovementLayerOpen() {
    return !!(ctx && ctx.entryId);
}

/** 当前同行者名（探针用；无则 ''） */
export function currentMovementCompanion() {
    return ctx ? ctx.companionName || '' : '';
}

/** 当前目的场景（探针用；无则 ''） */
export function currentMovementDestination() {
    return ctx ? ctx.toSceneId || '' : '';
}
