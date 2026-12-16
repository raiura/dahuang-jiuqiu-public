/**
 * movementNarrative —— 移动珠「展开态血肉」的 AI 叙事层（★本令唯一的 AI 入口）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 缘起：`docs/运志/TD-20261019-MOVEFLOW-NARRATIVE_展开态血肉_接generateFn_施工令.md`
 *   （雷 2026-10-19 定音「可以定音，记得别写太死，做好记录和备注注释，后续我们实测
 *     免不了为了体验和哲学思路改实现」）
 *
 * 一句话：把移动珠**偶数息（生成点）**的「模板兜底」换成「AI 生成」，
 *   奇数息（安检点）**一个字节都不动**（`元册 27` 的节律）。
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ## 本文件在链路里的位置（★读它先看这一格）
 * ```
 * ① 一次生成（旧路·`/invite` `/respond`·本批**不动**其行为）
 *   routes/movement.js
 *     → buildSceneContext()  ← 本文件：把"能零成本拿到的上下文"收成一份快照
 *     → buildGenerateFn()    ← 本文件：返回 `(breathIndex, prompt, residualQi, turn) => {text, segments}|null`
 *                              ★C1 起 `segments` = 可归属多段（台词/旁白），`text` = 各段拼起来
 *     → playerMovementBeadService.createCompanionMovement() → `_expandBreaths()`（一次循环跑完 N 息）
 *     → 返回 null / 抛错 ⇒ 调用方落回 `BreathController.getPhaseTemplate`（模板兜底）
 * ② 一息一请求（乙-1·`/open` `/advance`·本批新增的通道）
 *   routes/movement.js
 *     → openMovementBead()   （★P2-b 起落**一拍**：第 1 息安检 + 第 2 息 AI ·
 *                             metadata.movementPhase='open'）
 *     → 每次 POST /advance → advanceMovementBead() → `_buildBeat()` 产**一拍**（1~2 息；
 *       偶数息起拍 = 只跑 `_buildBreath` 一次，奇数息起拍 = 两次）
 *     ★两条通道共用同一个 `playerMovementBeadService._buildBreath()` 与同一个 prompt 装配点
 *       ⇒ 「一息长什么样」只有一处实现（判例㉑ 单入口）。
 *     ★"一拍几息"也只有一处实现：`_resolveBeatRange()`（`/open` 与 `/advance` 都调它）。
 * ```
 *
 * ## ══ ★★C2（2026-10-20 · LINK 令）· 生产默认已改走「剧本师 → callAIAPI」导演链路 ══
 *   ★本文件下方「已知硬伤：condenseEx 温度无效」**只对旧凝练链成立**；C2 起：
 *     `ScriptwriterAgent.writeScript`（零 AI 编排）→ `DialogueService.callAIAPI(moduleType='movement')`
 *     ⇒ ★**温度真的生效**（`callAIAPI` 把 `temperature` 写进请求体）。
 *   ★两条链并存（不是兼容旧实现，而是反事实/回归面）：
 *     · `MOVEFLOW_AI.CHAIN='scriptwriter'`（默认）⇒ 导演链路（有同行感知时）；
 *       无同行者 / 剧本师失败 ⇒ **同一次调用内**回落 condenseEx（探针
 *       `链选=scriptwriter→condenseEx(无同行感知/脚本师无产出/…)`）。
 *     · `MOVEFLOW_AI.CHAIN='condenseEx'` ⇒ 旧凝练链（C1/C1.6 基线；反事实与既有 AI 锚用）。
 *   ★分工（谁在哪一层，防下一位改错文件）：
 *     · `_callModelDefault` = **唯一 AI 分派点**（旧锚仍桩 `_api._callModel`，不被新链牵连）；
 *     · `movementScriptBuilder.js` = 移动特有适配器（途中头 / prevBeat / 显式隔离）；
 *     · `dialogueService.systemPrompts.movement` = 导演 system 档（来源 = `getDirectorSystemPrompt()`）；
 *     · 同行感知（每珠 1 次·进程内 TTL 缓存）= 本文件 `buildGenerateFn` 闭包。
 *   ★探针新增 `链选=/链=/导演=/感知=` 四格（LINK 令 §二-2）：实测判"走没走导演链路"只 grep 一行。
 *
 * ★**为什么 AI 调用单独成一个文件，而不写进 `playerMovementBeadService`**：
 *   ① 息循环（`_expandBreaths`）与「怎么调 AI」是两件不同生命周期的事 —— 后者要按实测
 *      反复调参（温度/上限/上下文开关），前者是 `元册 27` 的节律（不该动）；
 *   ② 判例㉑（单入口）：全仓同类的「AI 判定/凝练」都各有一个自己的文件
 *      （`decisionJudge.js` / `objectSixStates._buildObjectDaySummaryAI`），
 *      把它们塞进业务服务会让"失败回落"与"业务语义"混在一处，没法单独反核；
 *   ③ 被放弃的方案：**在 `routes/movement.js` 里内联调 `ModelProvider`** ——
 *      两处调用（invite/respond）会各写一遍回落逻辑，正是判例㉑ 说的"多头治理"。
 *
 * ## 失败哲学（照抄两个既有范式，不发明第三套）
 *   · `consolidation/objectSixStates.js:696-712`「AI 生成 ⇒ 空/过短/异常 ⇒ 回退模板」逐字同构；
 *   · `decisionJudge.js:414-455`「配置闸（取不到 key ⇒ **不调**）+ catch **不抛** + 注入缝」；
 *   · ★**绝不**照抄 `dialogueService.js:1878-1895`（整轮换旁白"天机运转受阻"）——
 *     移动珠如果整珠换一句话，等于把 5 息压成 1 句，那是丢息，不是降级。
 *
 * ## ══ ★★已知硬伤：`temperature` 经 `ModelProvider.condense` 是**无效参数** ══
 *   `modelProvider.js:85` 把 `temperature` 解构出来了，但**从不使用**；
 *   真正的请求体在 `:125` **写死** `temperature: 0.2`。
 *   ⇒ 本文件传的 `MOVEFLOW_AI.TEMPERATURE = 0.8` **今天到不了 API**，实际温度恒 0.2。
 *
 *   ★**本批的处理（为什么不顺手修）**：
 *     ① 修 `modelProvider.js:125` 属于「AI 层」的另一条令 —— 它一动，
 *        **全仓所有凝练/独白/决断链路的温度同时改变**（`condenseEx` 的调用点有 20+ 处），
 *        混进本批会让本批变成不可审的混合体（build-with-docs §七"不顺手改既有语义"）；
 *     ② 同构证据：`decisionJudge.js:447` 也在传 `temperature: 0.7`，同样无效 ——
 *        说明这不是本文件的新病，是**全仓共有的老病**，该单独立令、单独配锚；
 *     ③ 但**不许装作没这回事**：常量保留 `TEMPERATURE`（将来 AI 层修好后**改这一处即生效**），
 *        注释与 probe 都**显式标注"当前无效"**（probe 里写 `温度=0.8(condense 无效)`）——
 *        雷在实测日志里一眼能看见"这个旋钮今天没接线"。
 *        ★**2026-10-19 P3 反核驳回②**：改前只有**成功行**带 `温度=`（失败/配置缺/开关关
 *        三行不带）⇒ "每行写温度"这句话在日志里不成立。本批把这一格补进**全部四行**
 *        （见 `buildGenerateFn` 的四处 `_probe`）。★**为什么是补同格、不是把回执改成
 *        "只有成功行写"**：雷实测时最需要知道的恰恰是"**这一息为什么没走 AI**"，
 *        失败的三种行才是排查主战场；若只在成功行写，失败时反而看不见"温度今天没接线"。
 *   ★**被放弃的替代方案**：改走 `dialogueService.callAIAPI`（它真把 `temperature` 写进请求体）。
 *     否决理由三条：①它只收**字符串** prompt（`:842`），而本批要求 system/user 分层
 *     （`modelProvider.js:111` 是唯一支持 `{system,user}` 的一层）—— 走它就得把 system 重新
 *     拼进字符串，等于**用字符串约定去模拟角色分离**，是写死；②它自带**按 moduleType 选
 *     system prompt** 的逻辑（`:882-890`），会覆盖掉本批的输出约束；③它还有自己的重试/截断
 *     补丁（`:1002-1139`），与移动叙事「短、**多段可归属**、失败即回落」的取向不同族。
 *     ⇒ 折中：`api._callModel` 是**唯一注入缝**，将来若要换到 `callAIAPI`，
 *     **只改 `_callModelDefault` 一个函数体**，本文件其余零改动。
 *
 * ## 纪律（对 `§十「别写太死」` 硬纪律的逐条落点）
 *   1 一切可调数值 → `MOVEFLOW_AI`（**唯一常量块**，且每个数值都可被同名 env 覆盖）；
 *   2 一切策略选择 → `MOVEFLOW_AI.ENABLED`（总开关·默认关）/ `ON_FAIL`（失败策略·默认回落模板）；
 *   3 注释三层 → 本文件每段注释都尽量回答"做了什么 / 为什么 / 为什么这么选、放弃了什么"；
 *   4 不把当前口径写成永远如此 → 见 `ON_FAIL` / `CONTEXT_*` / 温度段的"★若将来…"；
 *   5 扩展点 → prompt 上下文的**单点钩子**在 `BreathController.buildSegmentPromptContext`
 *      （`CONTEXT_*` 开关就是它的开关）；本文件只负责"喂什么数据"，不负责"怎么拼"；
 *   6 "写太死"判据 → 雷想试"AI 该不该知道天气/写多长/超时多久"，**只改 env 或本常量块**
 *      （V7 锚：改常量 ⇒ 行为随之变，见 `tests/movement-narrative-ai.test.js`）。
 *
 * ## 埋点（§10.3 测量留痕）
 *   每次调用一行 `probe('movement-ai', '息=N prompt≈X ret≈Y 耗时=Zms 回落=否/因')`
 *   → `backend/logs/guanwai-probes.log`（`probeLogger` 成法）。
 *   ★**四行同格**（成功 / 回落 / 配置缺 / 开关关）**每行都带** `温度=<值>(…)`：
 *     P3 反核驳回②指出改前只有成功行带 ⇒ "每行写温度"不成立；补同格后
 *     `grep movement-ai … | grep -c 温度=` 可以直接当验收判据（见 V5/V5b/V5c/V5d 四条锚）。
 *   ★**C2 起两种写法并存（有意）**：condense 链 `(condense 无效)`；导演链 `(导演生效)`。
 *     实测不要用同一条 grep 去判"温度有效"——先看 `链=` 是哪条链，再看括号里的话。
 *   ★**为什么用 `probe` 而不是 `Logger.debug`**：生产不落盘（`WHENTRIGGER Q-7`）；
 *     移动叙事是"玩家在等"的链路，必须事后能在日志里算账（一次移动 2~4 次调用）。
 *   ★**成本口径 = 本地估算**：全仓 0 处读 API 的 `usage`，本批照
 *     `PromptAssembler._estimateTokens`（`:1611-1625`）估算，**不新造 tokenizer**；
 *     故 probe 里的 `prompt≈/ret≈` 是**估算值**，不是账单值（写 `≈` 就是提醒这件事）。
 */

'use strict';

const Logger = require('../utils/logger');

// ══════════════════════════════════════════════════════════════════════════════
// 一 · env 覆盖工具（★"数值不写死"的机械手段）
// ══════════════════════════════════════════════════════════════════════════════
//
// 做了什么：把"从 env 读一个数，读不到就用默认值"收成三个小函数。
// 为什么：纪律 6 的判据是「雷说想试 X ⇒ 能不能不改逻辑只改常量/开关」。
//   ★只有常量块还不够 —— 改常量要改代码 + 重启；有了同名 env，实测时可以
//   **只改启动环境变量**就试一版（改完重启后端即可，不需要 diff）。
// ★为什么这么选：默认值仍然是**代码里那一个数**（`MOVEFLOW_AI` 可见），env 只做覆盖；
//   被放弃的方案是"把默认值也搬进 .env"——那会让"现在的默认口径"离开代码、没人看得见，
//   下一位读者只能去翻 .env（本仓已有大量"配置与实现不符"的病，见会典 80 判例）。
function _envInt(name, dflt) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return dflt;
  const n = Number.parseInt(String(raw), 10);
  return Number.isFinite(n) ? n : dflt;   // ★非法值不崩、不静默改语义：退回默认（并在下一行可见）
}
function _envNum(name, dflt) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return dflt;
  const n = Number(raw);
  return Number.isFinite(n) ? n : dflt;
}
function _envBool(name, dflt) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return dflt;
  return String(raw).trim().toLowerCase() === 'true';
}

// ══════════════════════════════════════════════════════════════════════════════
// 二 · ★★常量块（本文件唯一的"可调面"·纪律 1/2）
// ══════════════════════════════════════════════════════════════════════════════
/**
 * ★C1 · `SYSTEM_PROMPT` 里要写"一息最多几段"，这个数必须在常量块**之前**读到
 * （prompt 是加载期拼好的字符串；写成 `{MAX_SEGMENTS}` 还需要 `breathController` 多认一个占位符，
 *  而那文件不在本批施工点 ⇒ 这里直接把数插进去，仍只有一处来源 = 本常量）。
 */
const OUTPUT_SHAPE = Object.freeze({
  MAX_SEGMENTS: _envInt('MOVEFLOW_AI_MAX_SEGMENTS', 4)
});
/**
 * 移动叙事 AI 的全部可调项。**改行为只改这里（或同名 env），不要改函数体。**
 *
 * | 常量 | env 覆盖 | 默认 | 含义 |
 * |:--|:--|:--|:--|
 * | `ENABLED` | `MOVEFLOW_AI_ENABLED` | **false（关）** | 总开关；关 ⇒ `buildGenerateFn` 返回 `null` |
 * | `ON_FAIL` | `MOVEFLOW_AI_ON_FAIL` | `template` | 失败策略：`template`=回落模板 / `retry`=先重试 |
 * | `TIMEOUT_MS` | `MOVEFLOW_AI_TIMEOUT_MS` | 20000 | 单次调用超时（一次移动串行 2~4 次） |
 * | `MAX_TOKENS` | `MOVEFLOW_AI_MAX_TOKENS` | 800 | 单次生成预算（★C1 起一息**多段**：台词+旁白，必须比"一段"宽） |
 * | `TEMPERATURE` | `MOVEFLOW_AI_TEMPERATURE` | 0.8 | ★**当前经 condense 无效**（见文件头） |
 * | `RETRY` | `MOVEFLOW_AI_RETRY` | 1 | **仅 `ON_FAIL='retry'` 时生效**的额外重试次数 |
 * | `MAX_CHARS` | `MOVEFLOW_AI_MAX_CHARS` | 220 | ★C1 起 = **每段**字数上限（不再是一整息的总上限；仍写进 system prompt） |
 * | `MAX_SEGMENTS` | `MOVEFLOW_AI_MAX_SEGMENTS` | 4 | ★C1 新增：一息最多几段（超出的段丢弃，不腰斩正文） |
 * | `MIN_CHARS` | `MOVEFLOW_AI_MIN_CHARS` | 8 | 低于此长度视为"过短"⇒ 失败（照 `objectSixStates:704`） |
 * | ★`PLAYER_INPUT_MAX_CHARS` | `MOVEFLOW_AI_PLAYER_INPUT_MAX_CHARS` | 200 | ★乙-3 玩家一息自由输入的字数上限（**唯一来源**：路由校验 + prompt 防御截断） |
 * | `CONTEXT_*` | 同名 env | 全 true | prompt 上下文四项的独立开关（天气/在场/场景描写/余气） |
 * | ★`CONTEXT_INCLUDE_PLAYER_INPUT` | `MOVEFLOW_AI_CONTEXT_PLAYER_INPUT` | true | ★乙-3 `[玩家]` 段（★关掉 ⇒ P1 必红·反事实手段） |
 * | ★`CONTEXT_INCLUDE_MOMENT` | `MOVEFLOW_AI_CONTEXT_MOMENT` | true | 乙-2 `[此刻]`（第N/M息+相位+走到几成） |
 * | ★`CONTEXT_INCLUDE_HISTORY` | `MOVEFLOW_AI_CONTEXT_HISTORY` | true | 乙-2 `[前文]`（★关掉 ⇒ B4 必红·反事实手段） |
 * | ★`HISTORY_MODE` | `MOVEFLOW_AI_HISTORY_MODE` | `all` | `all`=各息 / `narrative`=只喂偶数息（实测旋钮） |
 * | ★`HISTORY_LINE_MAX_CHARS` | `MOVEFLOW_AI_HISTORY_LINE_MAX_CHARS` | 120 | 前文非最近一息的单行截断 |
 * | ★`HISTORY_NOT_REPEAT_NOTE` | `MOVEFLOW_AI_HISTORY_NOTE` | 「前文仅供衔接，勿复述。」 | 前文之后那句约束（对话链没有） |
 *
 * ★**为什么 ENABLED 默认关**（纪律 2「默认保守」）：本批交付的是**接上水源**，
 *   不是"立刻让所有玩家的移动都开始调 AI"。默认关 ⇒ 生产行为与改前**逐字相同**
 *   （V6 锚钉这一条），雷实测时用 env 打开，看到不满意可以**立即关回去**而不回滚代码。
 * ★**为什么 MAX_TOKENS 从 300 抬到 800（C1）**：旧口径是"一息只写一段 220 字"，
 *   300 tokens 够用；C1 起一息要分「旁白 + 台词（+ 动作）」多段，每段仍 ≤220 字，
 *   总预算自然变大。★**给大了不等于花得多**：maxTokens 是上限不是账单；
 *   真花多少由模型停笔决定。★被放弃的方案：不动 maxTokens 只改 prompt ——
 *   模型按契约写多段，会在半句处被 API 截断（比"一整段"更难看）。
 *   ★被放弃的方案：沿用 `condense` 的兜底 512 —— 那是"凝练摘要"的量级，
 *   而且 `modelProvider:79-84` 明确要求**新调用点必须显式传 maxTokens**（别靠兜底）。
 * ★**为什么 RETRY 默认 1 却不生效**：默认策略是 `template`（一次不成就回落），
 *   所以 `RETRY` 只有在 `ON_FAIL='retry'` 时被读。这不是"预留死参数"——
 *   它就是"retry 策略的次数上限"，策略没开时当然不用（若把它做成"两种策略都用"，
 *   默认就会多花一次调用，违 §八-2 的成本口径）。
 */
const MOVEFLOW_AI = Object.freeze({
  // ── 开关（策略）────────────────────────────────────────────────────────────
  ENABLED: process.env.MOVEFLOW_AI_ENABLED === 'true',           // ★默认关
  ON_FAIL: (process.env.MOVEFLOW_AI_ON_FAIL || 'template').trim(), // 'template' | 'retry'
  // ── 调用参数 ───────────────────────────────────────────────────────────────
  TIMEOUT_MS: _envInt('MOVEFLOW_AI_TIMEOUT_MS', 20000),
  MAX_TOKENS: _envInt('MOVEFLOW_AI_MAX_TOKENS', 800),
  // ★★C2（2026-10-20 · LINK 令）：走哪条 AI 链。
  //   `scriptwriter` = 剧本师（ScriptwriterAgent 零 AI 编排）→ `callAIAPI`（千目凝珠导演链路）；
  //   `condenseEx` = 旧凝练层（C1/C1.6 基线；★G1 反事实与既有锚的回归面）。
  //   ★为什么默认 `scriptwriter`：C2 的验收就是"移动正文由导演编排"；默认关=没接。
  //   ★为什么仍留 `condenseEx`：反事实必须能在**同一份生产代码**上切回去（不是只在测试桩里自证）。
  CHAIN: (process.env.MOVEFLOW_AI_CHAIN || 'scriptwriter').trim(),
  // ★C2：导演链路单次生成预算。剧本师 prompt 更长、输出最多 4 段（4×220 字），
  //   沿用 800 token 容易在"第 3/4 段"被截断 ⇒ 单独给一个预算（env 可调，不改代码）。
  DIRECTOR_MAX_TOKENS: _envInt('MOVEFLOW_AI_DIRECTOR_MAX_TOKENS', 2000),
  // ★★温度：这一格与"实际请求里的温度"**今天不是同一个数**（见文件头「已知硬伤」）。
  //   保留它 = 将来 AI 层修好 `modelProvider:125` 后，**改这一处即生效**，不必回来找。
  TEMPERATURE: _envNum('MOVEFLOW_AI_TEMPERATURE', 0.8),
  RETRY: _envInt('MOVEFLOW_AI_RETRY', 1),                        // 仅 ON_FAIL='retry' 生效
  // ── 输出形状 ───────────────────────────────────────────────────────────────
  MAX_CHARS: _envInt('MOVEFLOW_AI_MAX_CHARS', 220),
  // ★C1：一息最多几段（超出丢弃尾段；见 `_splitNarrative`「按段截断」的裁定）
  MAX_SEGMENTS: OUTPUT_SHAPE.MAX_SEGMENTS,
  MIN_CHARS: _envInt('MOVEFLOW_AI_MIN_CHARS', 8),
  // ── ★乙-3 玩家自由输入（玩家说完 ⇒ 这一息的生成就要看得见它）────────────────
  /**
   * 玩家**一息**最多能说多少字（本批唯一上限来源）。
   *
   * 做了什么：`routes/movement.js` 用它在 `/advance` 收口处**拒绝**超长 `playerInput`；
   *   `BreathController.buildSegmentPromptContext` 用它做**非 HTTP 调用方**的防御性截断
   *   （同一个数、同一个常量，不再有第二个"200"）。
   * 为什么是 200：本珠一息 AI 正文上限是 `MAX_CHARS=220`；玩家一句自由输入不该比
   *   AI 的一整段还长，否则 prompt 的预算会从"叙事历史"被挤成"玩家独白"。
   * ★为什么"超限拒绝"而不是"静默截断"：截断会让玩家看见自己发出去的全句、AI 却只
   *   回应前 200 字 —— 那是**谎报"收到了"**（判例"不许谎报"）。拒绝能让前端明确提示
   *   "太长"，玩家自己删短；**被放弃的方案**：截断 + 回包 `playerInputTruncated:true`，
   *   多一个前端要处理的形状，而"说的和回的不一致"这个问题仍然存在。
   * ★为什么用 env 可覆盖：200 是"先给一个不至于卡住人的值"，实测觉得紧/松就改
   *   `MOVEFLOW_AI_PLAYER_INPUT_MAX_CHARS`，**不改代码**（P7 锚钉这一条）。
   */
  PLAYER_INPUT_MAX_CHARS: _envInt('MOVEFLOW_AI_PLAYER_INPUT_MAX_CHARS', 200),
  // ── 上下文开关（对应 `BreathController.buildSegmentPromptContext` 的四段）──────
  CONTEXT_INCLUDE_WEATHER: _envBool('MOVEFLOW_AI_CONTEXT_WEATHER', true),
  CONTEXT_INCLUDE_PARTICIPANTS: _envBool('MOVEFLOW_AI_CONTEXT_PARTICIPANTS', true),
  CONTEXT_INCLUDE_SCENE_DESC: _envBool('MOVEFLOW_AI_CONTEXT_SCENE_DESC', true),
  CONTEXT_INCLUDE_RESIDUAL_QI: _envBool('MOVEFLOW_AI_CONTEXT_RESIDUAL_QI', true),
  // ── ★乙-2 上下文：前文 / 此刻（施工令 §17.5·两个独立开关，默认全开）─────────────
  /**
   * `[此刻]`（第 N/M 息 + 相位 + 走到几成）的开关。
   * ★为什么给它独立开关：实测若发现"位置句"把模型带成报进度（"已行八成，还有一息"），
   *   可以只关它而不动其余上下文（与 `CONTEXT_INCLUDE_*` 同族，一个概念一个开关）。
   */
  CONTEXT_INCLUDE_MOMENT: _envBool('MOVEFLOW_AI_CONTEXT_MOMENT', true),
  /**
   * `[前文]`（前面各息的正文）的开关。
   * ★★这一格是 **B6 反事实**的机械手段：`MOVEFLOW_AI_CONTEXT_HISTORY=false` ⇒
   *   注入整段消失 ⇒ B4（第4息 prompt 含第2息正文）**必红**。
   *   ★**为什么把它做成 env 而不是"临时改代码跑一次反证"**：反证要能被**下一位**复跑；
   *   改代码再改回来，复跑的人只能相信"我改回来了"（自报不算数）。
   */
  CONTEXT_INCLUDE_HISTORY: _envBool('MOVEFLOW_AI_CONTEXT_HISTORY', true),
  /**
   * ★乙-3 · `[玩家]` 段（玩家这一息说了/做了什么）的开关。
   *
   * 做什么：开 ⇒ prompt 多一行 `[玩家] <原话>`；关 ⇒ **整段不出现**（即使有输入）。
   * 为什么默认开：雷 §14.2-1「自由输入肯定要」+ §二十「玩家输入进 prompt」——
   *   玩家说了话而 AI 看不见，就是"收了不用"（本令缘起那个 bug 的同族）。
   * ★为什么单独给开关（而不是并进 `CONTEXT_INCLUDE_HISTORY`）：
   *   实测要判的是两件事——"要不要给 AI 前文"与"要不要让 AI 看见玩家这句话"。
   *   合成一个开关，将来想试"不给前文但保留玩家输入"（或相反）就得改代码。
   * ★P5 反事实就靠它：`MOVEFLOW_AI_CONTEXT_PLAYER_INPUT=false` ⇒ P1 的断言**必红**
   *   （同 `CONTEXT_INCLUDE_HISTORY` 之于 B6，反证可被下一位复跑）。
   */
  CONTEXT_INCLUDE_PLAYER_INPUT: _envBool('MOVEFLOW_AI_CONTEXT_PLAYER_INPUT', true),
  /**
   * ★P2-C · `[出发]` 段（condenseEx 回落链的出发锚）开关。
   * 为什么需要它：导演链把出发锚渲染进 header；condenseEx 链没有 header ⇒ 必须由
   *   `buildSegmentPromptContext` 补同形一段，否则**两条链的 prompt 漂移**（判例⑯）。
   * 关 ⇒ `[出发]` 整段不出现（无锚时本来也不出现——段的存在只由"有没有锚"决定）。
   */
  CONTEXT_INCLUDE_DEPARTURE: _envBool('MOVEFLOW_AI_CONTEXT_DEPARTURE', true),
  /**
   * `[前文]` 喂哪些息：`all` = 各息（含奇数息规则安检文案·**默认**，照施工令 §17.5 原文）
   * / `narrative` = 只喂偶数息（生成点）。
   * ★为什么默认 `all` 而不是 `narrative`：令的原话是"各息正文"；且奇数息安检文案里也有
   *   "象失其位/象得其时"这类**连续剧情信息**，藏掉它等于让 AI 不知道上一息验出了什么。
   * ★为什么仍要给这个开关：规则安检文案会以「初息·纳象：…」这种**元信息语体**进前文，
   *   可能把模型带成复述元信息（与 system 约束打架）。**这只能靠实测判断**（§十一 感受回填），
   *   所以本批不押注，实测不对就 `MOVEFLOW_AI_HISTORY_MODE=narrative` 换一版，不改代码。
   */
  HISTORY_MODE: (process.env.MOVEFLOW_AI_HISTORY_MODE || 'all').trim(),
  /** `[前文]` 里**非最近一息**的单行截断长度（最近一息始终完整：它就是"衔接"所指） */
  HISTORY_LINE_MAX_CHARS: _envInt('MOVEFLOW_AI_HISTORY_LINE_MAX_CHARS', 120),
  /**
   * `[前文]` 之后那句约束（★本批新增；对话链**没有**这一句）。
   * ★为什么必须有：对话珠每轮都有**新输入**（玩家新说一句）所以天然不重复；
   *   移动珠"沉默=继续"时输入可能完全相同 ⇒ 历史注入反而会变成抄袭样本，
   *   必须显式要求"衔接而非复述"。
   */
  HISTORY_NOT_REPEAT_NOTE: process.env.MOVEFLOW_AI_HISTORY_NOTE || '前文仅供衔接，勿复述。',
  /** 单条场景描写在 prompt 里的截断长度（描写平均 46.5 字，60 已够；再多是替 AI 写完了） */
  CONTEXT_SCENE_DESC_MAX_CHARS: _envInt('MOVEFLOW_AI_CONTEXT_SCENE_DESC_MAX_CHARS', 60),
  /** 失败原因写进 probe 时的截断长度（异常 message 可能很长；probe 是单行埋点） */
  ERROR_TEXT_MAX_CHARS: _envInt('MOVEFLOW_AI_ERROR_TEXT_MAX_CHARS', 60),
  // ── prompt 文本 ────────────────────────────────────────────────────────────
  /**
   * 世界观 + 输出约束（system 角色）。
   * ★为什么它在这里、而不在 `breathController`：它是**叙事取向**（AI 层的事），
   *   而 `breathController` 管的是"这一息在故事里处于什么相位"（结构层的事）。
   *   ★被放弃的方案：把世界观写进 `breathController` 的 user 串里 —— 那会让
   *   "世界观"和"本息参数"混成一段，雷想换口吻时得从参数里把世界观抠出来。
   * ★`{MAX_CHARS}` 由 `buildSegmentMessages` 注入（不从 env 再读一遍，防两处漂移）。
   *
   * ★★C1（2026-10-19）· **多段契约**：格式段**照抄** `ScriptwriterAgent.js:726-749`
   *   （对话珠的现行契约：`**角色名**：` + `（旁白）` + 发言独占一段 + 旁白与台词分离），
   *   并按移动珠"第二人称·只有一程"的边界裁掉玩家发言/在场纪律里不适用于移动的部分。
   *   为什么必须照抄而不是自己发明：雷的判据是「**没学习到对话珠子的架构思路**」——
   *   而对话珠的**解析器**（`ResponseParser.parse`）正是按这套格式写的；自造一套格式
   *   等于让"解析器"和"提示词"各说各话（那才是真正的没学架构）。
   * ★保留原有约束（世界观/视角/不复述参数/不 JSON/收束），只把"只写一段"换成多段契约。
   * ★被放弃的方案：保留"只写一段"、只在后处理里切段 —— 模型没有段界可切，
   *   切出来的"段"全是同一口气，可归属就是假的（形状治了、内容没治）。
   */
  SYSTEM_PROMPT: process.env.MOVEFLOW_AI_SYSTEM_PROMPT || [
    '你是《大荒九丘》的叙事者，为玩家的移动辰珠写"一息之文"。',
    '',
    '【世界观】大荒九丘：东方古典玄幻。以象写境、以物寄情；山野、坊市、宫室皆有气。',
    '写出"在场感"，不写设定说明，不出现现代词汇、数值面板、游戏术语（如"息/相位/卦象"作为参数名时不要照抄）。',
    '',
    '【视角】第二人称「你」。只写玩家此刻所见、所闻、所感，不写玩家不知道的事（非全知）。',
    '',
    '【输出格式契约】',
    '本息之文必须是**可归属的多段**，不得写成一整段散文。以以下格式标注每一段：',
    '（旁白）',
    '**角色名**：对话内容',
    '规则：',
    '1. 每个角色的发言必须独占一个段落；旁白也独占一个段落（段与段之间空一行）',
    '2. 角色台词必须使用"**角色名**：对话内容"的格式，角色名必须来自[同行]段列出的名字',
    '3. 旁白和氛围描写不要以角色发言的格式出现；旁白与台词必须分离，不得混在同一段',
    '4. 如果某个角色本息不发言，不需要提及她/他',
    '5. 旁白、动作、环境描写一律用第三人称（她/他），角色发言用第一人称（我）；旁白严禁用「我」',
    '6. 角色的心理活动不要直述进旁白；内心的情绪与想法用对话或动作暗示',
    '7. 发言段（**角色名**：）只写对话内容，不要混入旁白或动作；旁白与动作单独成段',
    '8. 旁白段以（旁白）起头，或直接写描写；不要写成"**旁白**：…"',
    '9. 玩家的话只能由玩家自己说出——不得以任何形式生成玩家的台词、动作或内心；需要玩家反应时用旁白留白',
    '',
    '【输出约束】',
    '1. 每段不超过 {MAX_CHARS} 字；整息最多 ' + OUTPUT_SHAPE.MAX_SEGMENTS + ' 段；',
    '2. 不解释你在做什么，不写创作说明；',
    '3. 不输出 JSON、列表、标题、括号注释、Markdown（角色名标注的 ** 与段首（旁白）是契约要求，唯一例外）；',
    '4. 不复述题目里的原句与参数（不写"第 N 息""路径卦象""phase"这类元信息）；',
    '5. 若有[收束指令]，按它的要求收束，不引入新冲突。'
  ].join('\n')
});

/**
 * ★C2 · 导演链路的 system 档（`dialogueService.callAIAPI` 的 `systemPrompts.movement`）。
 *
 * 做什么：取 `MOVEFLOW_AI.SYSTEM_PROMPT`（移动唯一的世界观/输出契约来源），把**首行**
 *   "你是叙事者…"换成"你是舞台导演…"，其余**逐字保留**（格式契约、视角、输出约束、收束）。
 * 为什么只换首行：
 *   · 导演链路走 `ScriptwriterAgent.writeScript`，user prompt 首行是"你是一位舞台导演"；
 *     system 若仍说"你是叙事者"，模型会同时收到两个角色身份（指令冲突）。
 *   · 世界观/格式/边界是移动珠的**单一出处**，不能在导演档里再写一份（判例㉑）。
 * ★为什么导演档只给 `callAIAPI` 用：旧凝练链走 `ModelProvider.condenseEx(messages)`，
 *   system 来自 `BreathController.buildSegmentSystemPrompt()`（= 原 SYSTEM_PROMPT），
 *   两条链的 system 不该互相污染。
 * ★env `MOVEFLOW_AI_DIRECTOR_SYSTEM_PROMPT` 可整条覆盖（实测换口吻不改代码）。
 */
function getDirectorSystemPrompt() {
  const base = String(MOVEFLOW_AI.SYSTEM_PROMPT || '');
  const firstBreak = base.indexOf('\n');
  const rest = firstBreak >= 0 ? base.slice(firstBreak + 1) : '';
  const intro = '你是《大荒九丘》的舞台导演，为玩家的移动辰珠编排"一息之文"：'
    + '不代替角色说话，只编排呈现；让同行的角色在她们自己的感知与情绪里说话，'
    + '旁白只写玩家此刻所见所闻。';
  const text = process.env.MOVEFLOW_AI_DIRECTOR_SYSTEM_PROMPT || `${intro}\n${rest}`;
  return text.replace(/\{MAX_CHARS\}/g, String(MOVEFLOW_AI.MAX_CHARS));
}

/**
 * ★`currentWeather` 的代码→中文桥（真库两种口径并存：`weather="雨"` / `currentWeather="RAIN"`）。
 * 为什么需要它：prompt 里出现 `RAIN` 这种英文枚举，会直接把 AI 带出世界观（"现代词汇"）。
 * ★为什么是一张小表而不是"什么都译"：只译**会进 prompt 的天气枚举**；
 *   遇到表外值 ⇒ **原样不传**（宁缺毋滥），而不是把英文塞进 prompt 赌 AI 看得懂。
 */
const WEATHER_CODE_TEXT = Object.freeze({
  CLEAR: '晴', SUNNY: '晴', CLOUDY: '阴', OVERCAST: '阴',
  RAIN: '雨', RAINY: '雨', DRIZZLE: '细雨', STORM: '暴雨', THUNDER: '雷雨',
  SNOW: '雪', SNOWY: '雪', FOG: '雾', MIST: '薄雾', WIND: '风', WINDY: '风'
});

/** 埋点名（★全仓唯一：`probe('movement-ai', …)`） */
const PROBE_POINT = 'movement-ai';

// ══════════════════════════════════════════════════════════════════════════════
// 三 · AI 调用缝（★注入点·照 `decisionJudge.js:56-60`）
// ══════════════════════════════════════════════════════════════════════════════
/**
 * 做了什么：默认实现 = `ModelProvider.condenseEx`（只为拿到 `meta` 判"真失败"）。
 * 为什么：`condenseEx` 返回 `{text, meta}`，`meta.fellBack/noKey` 能区分
 *   "AI 真写了"与"provider 自己兜了一段摘要"——后者若当叙事用，就是**谎报**（判例"不许谎报"）。
 * ★为什么这么选：`decisionJudge.js:56-59` 用 `condense`（无 meta），本文件用 `condenseEx`
 *   是**同一层的加严版**（不多造一层）；被放弃的方案是直接用 axios 打 API —— 那会绕过
 *   `modelProvider` 的安全拦截识别（`:176-199`）、推理耗尽重试（`:149-200`）与
 *   `ai-call-errors.log` 落盘，等于把已经踩过的坑重踩一遍。
 * ★**测试可替换**：`require('../services/movementNarrative')._api._callModel = jest.fn()`。
 */
async function _callModelDefault(prompt, options) {
  // ★★C2（2026-10-20）：导演链路分派。
  //   为什么把分派放在**这一个缝**里而不是在调用方分两路：
  //   `_api._callModel` 是既有 11 套移动 AI 锚的**唯一 AI 桩位**；分派放在缝后面，
  //   旧锚（桩 `_callModel`）仍能整体接管 AI，不会因为"多了一条链"而被迫改写 11 套测试。
  //   导演链路要求：`options.chain='scriptwriter'` + `options.directorPrompt`（剧本师 prompt）
  //   + `options.settings`（AIConfigResolver 的配置 + 预算）。
  if (options && options.chain === 'scriptwriter' && options.directorPrompt) {
    // 惰性 require：避免 movementNarrative ←→ dialogueService 在模块加载期成环
    //   （dialogueService 的 `systemPrompts.movement` 也会惰性 require 本文件取导演 system 档）。
    const DialogueService = require('./dialogueService');
    return DialogueService.callAIAPI(
      options.directorPrompt,
      options.settings,
      'movement',
      { probeTag: 'movement-director' }
    );
  }
  const ModelProvider = require('./modelProvider');
  return ModelProvider.condenseEx(prompt, { chain: 'movement-narrative', ...options });
}

/**
 * ★C2 测试注入缝：取同行者 Character 文档（默认 = `Character.find({_id:{$in:ids}}).lean()`）。
 * 为什么单独成缝：导演链路要先"每珠一次"取角色档再 `CharacterAgent.perceive`；
 *   若锚只能 mock mongoose Query，测试会脆（Query 链随 mongoose 版本变）。
 *   与 `_callModel` 同属"可替换的外界读"，照 `decisionJudge.js` 的注入缝口径。
 */
async function _loadCharactersDefault(ids) {
  const { Character } = require('../models');
  return Character.find({ _id: { $in: ids } }).lean();
}

/**
 * ★C2 测试注入缝：取玩家角色档（默认 = `CharacterService.getUserCharacter`）。
 * 只用于剧本师【玩家】段（身份锚）——取不到 ⇒ null（缺省诚实，不硬造）。
 */
async function _loadPlayerCharacterDefault(userId, saveId) {
  const CharacterService = require('./characterService');
  return CharacterService.getUserCharacter(userId, saveId);
}

const api = {
  _callModel: _callModelDefault,
  _loadCharacters: _loadCharactersDefault,
  _loadPlayerCharacter: _loadPlayerCharacterDefault
};

function _probe(msg) {
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') probe(PROBE_POINT, msg);
  } catch (_) { /* 埋点静默（埋点不是业务） */ }
}

/**
 * ★TD-20261023-AISWITCH · 2a · 「AI 能力闸」**影子读口**（只读 · 不 await · 不参与决策）。
 *
 * 做什么：在 `buildGenerateFn` 同步返回**之前**，fire-and-forget 地读一次
 *   `UserAIConfig.modules.movement.enabled` 与 kill 读数，打一行固定格式的探针：
 *   `能力闸=movement preset=… source=… kill=… 过渡=… 采用=env 消费者=0`（见 `aiCapabilityGate.js`）。
 *   ★`采用=env / 消费者=0` 是 2a 的**事实**（本批没有任何决策消费者），不是从过渡开关算出来的。
 * ★为什么必须 **不 await**：`buildGenerateFn` 的返回契约是**同步**的「函数 / null」——
 *   `_expandBreaths` 里 `if (generateFn)` 与 V6/V6b 两锚钉的就是这一点；await 会让它变 Promise
 *   ⇒ 既有锚全红，且那是 2b「门前移」的活，不是 2a。
 * ★为什么拿不到 userId 就跳过：没有 userId 就没有预设可读（`getUserAISettings` 同口径）——
 *   影子读口不该为"无主"再造一次查询；`no-user` 这个口径由 `resolveCapability` 与锚覆盖。
 * ★为什么探针埋点名用 `ai-capability` 而**不是** `movement-ai`：既有 9 个移动 AI 锚按
 *   `probe('movement-ai', …)` 读"最后一行 / 每行都带温度="；影子行若混进同一点会打乱那些读数，
 *   而 2a 的红线是「既有 9 测试一行不改」。能力闸是**另一件事** ⇒ 另开一个埋点名（同一个
 *   `probeLogger` 落盘通道、同一张表，机检 grep `能力闸=` 即可）。
 * ★失败静默：整个调用链在 try 里，`probeShadow` 自己也 catch —— 影子读口**永不允许**阻塞主链。
 */
function _probeCapabilityGate(userId) {
  if (!userId) return;
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe !== 'function') return;
    const gate = require('./aiCapabilityGate');
    gate.probeShadow({
      module: 'movement',
      userId,
      emit: (line) => probe('ai-capability', line)
    }).catch(() => { /* 影子读口静默 */ });
  } catch (_) { /* 影子读口静默：读数不是业务 */ }
}

/**
 * ★C2（2026-10-20 · 雷「单开一个 log 很必要」）· 专属侦察日志。
 * 与 `_probe` 的分工：`_probe` = `guanwai-probes.log` 的**单行摘要**（判链路对不对）；
 * `_recon` = `movement-recon.log` 的**一息内细节**（prompt 段标志/感知明细/三段耗时/回落原因/响应拆段）。
 * ★失败静默（同 `_probe`）；jest 默认不落盘（`movementReconLogger` 自己判 NODE_ENV）。
 */
function _recon(event, data) {
  try {
    const { recon } = require('../utils/movementReconLogger');
    if (typeof recon === 'function') recon(event, data);
  } catch (_) { /* 埋点静默（埋点不是业务） */ }
}

/**
 * ★P2-A（QIXI-20261021 · 行16）· 移动 prompt **全文**落盘（`backend/logs/movement-prompts.log`）。
 * ★为什么单独一个缝而不是写进 `_recon`：`movement-recon.log` 有**单行**纪律（`_fmt` 压行 + 500 字截断，
 *   文件头逐字写着"不记录完整 prompt"）；全文必须另开文件（P1 §四-6 / Y-14）。
 * ★失败静默（同 `_recon`）；jest 默认不落盘（`movementPromptLogger` 自己判 NODE_ENV/env）。
 */
function _logFullPrompt(data) {
  try {
    const { logMovementPrompt } = require('../utils/movementPromptLogger');
    if (typeof logMovementPrompt === 'function') logMovementPrompt(data);
  } catch (_) { /* 埋点静默（埋点不是业务） */ }
}

/** 本地 token 估算（★唯一口径 = `PromptAssembler._estimateTokens`；全仓 0 处读 API usage） */
function _estimateTokens(text) {
  try {
    const PromptAssembler = require('./promptAssembler');
    return PromptAssembler._estimateTokens(text);
  } catch (_) {
    return Math.ceil(String(text || '').length / 2);   // 估算失败也留一个数，不让 probe 出现 undefined
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// 三之二 · ★C2 同行者感知（**每珠 1 次**，不是每息）
// ══════════════════════════════════════════════════════════════════════════════
/**
 * 做什么：按 `saveId|entryId` 缓存"这一珠的同行者感知 Promise"，供该珠的多个
 *   生成点（`/advance` 每次一拍）复用 —— 令 §三-1「每珠 1 次，不是每息」。
 *
 * ★为什么必须要缓存（成本）：`CharacterAgent.perceive` 内含思考层（一次 AI 调用/角色）；
 *   5 息珠有 2~3 个生成点；不缓存 = 同一珠感知 2~3 次 × N 同行者。
 * ★为什么是**进程内 Map** 而不是落库/落珠：感知是"这一程的即时观法"，不是珠子语义；
 *   落库会改 schema、且会让"旧感知"在下一程被当权威。TTL 10 分钟（一程走不完即过期，
 *   下一程重新感知）；上限 50 条防无界增长。
 * ★为什么 `entryId` 缺省时不缓存：`/open` `/invite` 在建珠前就拿到 generateFn（无 entryId），
 *   而它们**一次调用内**只构建一次感知（闭包内 promise），不需要跨请求缓存。
 */
const PERCEPTION_CACHE_TTL_MS = 10 * 60 * 1000;
const PERCEPTION_CACHE_MAX = 50;
const _perceptionCache = new Map();   // key = `${saveId}|${entryId}` → { at, promise }

function _prunePerceptionCache(now = Date.now()) {
  for (const [key, entry] of _perceptionCache) {
    if (!entry || now - entry.at > PERCEPTION_CACHE_TTL_MS) _perceptionCache.delete(key);
  }
  while (_perceptionCache.size > PERCEPTION_CACHE_MAX) {
    const oldest = _perceptionCache.keys().next().value;
    if (oldest === undefined) break;
    _perceptionCache.delete(oldest);
  }
}

/** 测试用：清空感知缓存（★不承诺对外稳定） */
function _clearPerceptionCache() {
  _perceptionCache.clear();
}

/** 测试用：缓存条数（钉"每珠 1 次"的读数面） */
function _perceptionCacheSize() {
  return _perceptionCache.size;
}

/**
 * 给 `CharacterAgent.perceive` 的 `sceneContext`。
 * ★`sceneId` = **出发场景**（甲方案：角色最后一次真实位；NPC 随行时 npcLocation=fromScene）。
 *   绝不给 `toScene` 去"看起来到了"——那会让她的记忆/场景珠按终点查，静默错归属。
 */
function _buildPerceiveSceneLayer(sceneCtx) {
  const fromName = String((sceneCtx && sceneCtx.fromName) || '');
  const toName = String((sceneCtx && sceneCtx.toName) || '');
  // ★PR-02（2026-10-22）：移动中的「角色感知·此刻」不得再锚出发场景的物件/氛围
  //   （旧：壶嘴/碗沿/炭火 = 茶肆的此刻），否则与途中头/途中锚的"在路上"形成双真相。
  //   内存/场景旧事仍按出发场景取（sceneId 保留），但**此刻的场景名/描述/氛围**改为途中态；
  //   不新编景物，描述留给 AI 用途中锚写。
  const routeName = (fromName || toName)
    ? `从${fromName || '某处'}往${toName || '彼处'}途中`
    : '途中';
  return {
    sceneId: String((sceneCtx && sceneCtx.fromScene) || ''),
    sceneName: routeName,
    description: '',
    atmosphere: '',
    gameTime: (sceneCtx && sceneCtx.gameTime) || null,
    weather: String((sceneCtx && sceneCtx.weather) || '')
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// 四 · 输入/输出归一（★AI 返回什么形状都不许把主链带崩）
// ══════════════════════════════════════════════════════════════════════════════
/**
 * prompt 归一：调用方可能给 `{system, user}`（本批生产形态）或纯字符串（旧形态/测试桩）。
 * ★为什么允许两种：`generateFn` 的契约在施工令里写作 `(breathIndex, prompt, residualQi)`，
 *   没锁死 prompt 的类型；`modelProvider:111` 支持结构化，`movementBeadEngine:1557`
 *   那条死路又只产字符串 ⇒ 两种都接住，比"断言生产形态"更稳（失败面更小）。
 */
function _normalizePrompt(prompt) {
  if (prompt && typeof prompt === 'object' && (prompt.system || prompt.user)) {
    return { system: String(prompt.system || ''), user: String(prompt.user || '') };
  }
  return { system: '', user: String(prompt == null ? '' : prompt) };
}

/**
 * 结果归一：`condense` 返回字符串，`condenseEx` 返回 `{text, meta}`。
 * ★`meta.noKey || meta.fellBack` ⇒ 视为**失败**（不是 AI 写的，不许当血肉用）。
 */
function _normalizeResult(raw) {
  if (raw && typeof raw === 'object') {
    const text = raw.text == null ? '' : String(raw.text);
    const meta = raw.meta || {};
    const providerFellBack = !!(meta.noKey || meta.fellBack || meta.refusal);
    return { text, providerFellBack, meta };
  }
  return { text: raw == null ? '' : String(raw), providerFellBack: false, meta: {} };
}

/**
 * 正文净化：去代码围栏 / 去模型自己加的"第 N 息："前缀 / **保留多段换行**。
 *
 * ★C1 契约变更（MASTER-20261019-MOVEFLOW-QMZ §四 C1-2）：
 *   旧实现有一行「把任意空白+换行+空白替换成空串」的正则 —— 它把任何换行**直接删除**，
 *   于是哪怕模型按多段契约输出，落库前也一定被压成"一整段"。
 *   ★雷的判据（逐字）：「生成的对话还是**一整段的描写**……你还是**没学习到对话珠子的架构思路**。」
 *   ⇒ 本批**删掉**这一行：换行是"可归属"的载体，后处理不许再吃掉它（V9e 反事实钉这一条）。
 *   ★被放弃的方案：继续删换行、只把 `segments` 当元数据发出去 —— 珠子正文仍是一整段，
 *     下一批任何人读 `flesh` 都还是上帝之眼口吻（形状没治，等于没治）。
 *
 * 做了什么（仍保留的机械兜底，全部只针对"表皮"）：
 *   ① 去代码围栏；② 去行首 Markdown 标题壳；③ 去**首行**的"第 N 息："前缀；
 *   ④ **段界规整**：给"角色台词行 / 旁白括号行"前补空行（见下）；⑤ 压多余空格。
 *
 * 为什么需要 ④：
 *   `ResponseParser.parse` 以**空行**切段（`:42` `split(/\n{2,}/)`）；而对话珠的示例
 *   （`ScriptwriterAgent.js:760-762`）是**单换行**连写。若模型照着单换行输出，
 *   "（旁白）…"会被粘进上一句台词的 content 里（parser 只对**白名单角色名**插空行，
 *   `:40`），归属就错了。⇒ 在交给 parser 之前先统一段界。
 *   ★这是**排版规整**，不是解析：谁说的仍由 `ResponseParser` 判（本文件不自写解析器）。
 *   ★被放弃的方案：自己写正则拆 `**名**：` —— 那会把"小说体引语兜底 / 变体括号 /
 *     控制命令"这些既有判据全部重写一遍（判例：不要另造一套）。
 */
function _normalizeNarrative(raw) {
  let s = String(raw == null ? '' : raw);
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/```[a-zA-Z]*\s*/g, '').replace(/```/g, '');
  s = s.replace(/^\s*#+\s*/gm, '');                     // Markdown 标题壳（逐行）
  // ★只剥**首行**的"第 N 息"前缀：多段时每段都可能以"第N息"开头的是元信息泄漏，
  //   但那属于"这一息写坏了"，不该由后处理逐段猜（见本函数头注）。
  s = s.replace(/^\s*(?:第\s*\d+\s*(?:\/\s*\d+\s*)?息\s*[（(]?[^）)\n：:]{0,6}[）)]?\s*[：:、.\-—]*\s*)/, '');
  s = _normalizeParagraphBreaks(s);
  s = s.replace(/[ \t]{2,}/g, ' ');
  return s.trim();
}

/** 角色台词行的行首（`**名**：` / `**名**:`） */
const SPEAKER_LINE_RE = /^\s*\*\*[^*\n]{1,16}\*\*\s*[：:]/;
/** 只有标签、内容在下一行的台词行（`**名**：` 后无内容）—— 下一行是**同一段台词**，不许断 */
const SPEAKER_TAG_ONLY_RE = /^\s*\*\*[^*\n]{1,16}\*\*\s*[：:]\s*$/;
/**
 * 旁白括号行（段首是 `（` 或 `(`）—— 独占一段。
 * ★为什么放宽到"段首是括号"而不是只认"（旁白）"：模型写旁白时常把动作/环境放在括号里
 *   （`（她顿了顿）`、`（雨声渐密）`），那与 `（旁白）` 是同一类"非角色发言"；
 *   只认字面「旁白」会让这些行被粘进上一句台词（错归）。
 *   ★边界由 `_normalizeParagraphBreaks` 的"上一行是只有标签的台词行 ⇒ 不断"守住。
 */
const NARRATION_PAREN_LINE_RE = /^\s*[（(]/;

/**
 * ★段界规整（`ResponseParser` 之前的**排版**，不是解析）。
 *
 * 做了什么：逐行扫，在"台词行 / 旁白括号行"之前补一个空行；已空行不重复补。
 * 为什么逐行而不是一个大正则：有一个真实边界要避——模型偶尔写成
 *   `**林婉**：`（标签占一行）换行 `（她压低声音）也罢。`（内容在下一行）。
 *   那下一行**属于林婉的台词**，不是旁白；大正则只看得见"（"开头就会把它断成旁白
 *   （错归比没有归属更坏）。⇒ 规则加一条：上一行是"只有标签"的台词行时**不断**。
 * ★被放弃的方案：直接按单换行全断 —— 模型偶尔会把一句台词折成两行，
 *   全断会让后半句变成旁白（同一句台词被劈成两个人的口气）。
 */
function _normalizeParagraphBreaks(text) {
  const lines = String(text == null ? '' : text).split('\n');
  const out = [];
  for (const line of lines) {
    const isBreakBefore = SPEAKER_LINE_RE.test(line) || NARRATION_PAREN_LINE_RE.test(line);
    if (out.length && isBreakBefore) {
      const prev = out[out.length - 1];
      const prevIsBlank = !String(prev).trim();
      const prevIsTagOnly = SPEAKER_TAG_ONLY_RE.test(prev);
      if (!prevIsBlank && !prevIsTagOnly) out.push('');
    }
    out.push(line);
  }
  // 规整可能多出空行 ⇒ 收成两行（段界只需一个空行）
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/**
 * ★文本截断：只保"不超过上限"，不找句末标点。
 * 为什么：上限的目的是"别让一息写成一篇"，不是排版；找句号要多一次扫描，
 *   且中文引号/括号常跨句 ⇒ 切在标点上反而更容易切开未闭合的引号。
 * ★若将来雷觉得"硬截断读起来断气"⇒ 只改这里（加一个"优先回退到最近句号"的分支），
 *   常量里再也不用动。
 */
function _capText(text, maxChars) {
  if (!maxChars || maxChars <= 0) return text;
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

// ══════════════════════════════════════════════════════════════════════════════
// 四之二 · ★C1 可归属多段（台词 / 旁白）——拆段**只用现成的 ResponseParser**
// ══════════════════════════════════════════════════════════════════════════════
/** 旁白的**唯一**写法（与对话珠 `ResponseParser`、前端 `voice-service` 同词） */
const NARRATION_SPEAKER = '旁白';
/**
 * 名单为空时给 `ResponseParser` 的**哨兵名**。
 * ★为什么需要：`ResponseParser.parse` 在 `knownCharacterNames` 为空时会**回落到
 *   `config.defaults.characters`**（`responseParser.js:30-32`）——那些是对话珠的默认角色名，
 *   与这一程的同行者无关；若不拦，旁白里恰好提到"林婉"三个字就可能被**错归**成她说的。
 *   给一个永不出现的名字 ⇒ parser 的白名单分支形同关闭，归属降级为旁白（诚实：不知道就不猜）。
 */
const NO_SPEAKER_NAME = '\u0000__movement_no_speaker__';

/**
 * 从 `sceneCtx` 取"这一程在场者的姓名→id"表。
 *
 * 做了什么：优先用 `ctx.speakers`（`buildSceneContext` 新增，带 id）；旧调用方只给
 *   `ctx.participants`（只有姓名）⇒ id 记空串（**不拿同行者 id 去顶别人的名**）。
 * 为什么需要 id：前端 `dialogue:voice` 靠 `speakerId` 找音色；只有名字时
 *   `voice-service` 会按名字查一次，仍未命中就当旁白念（所以生产必须给 id）。
 * ★为什么按**名字长度降序**：parser 的白名单是正则 alternation（`responseParser.js:40`），
 *   "林"与"林婉"同时在场时短名先匹配会把长名截断 ⇒ 长名优先是**匹配正确性**，不是排序癖好。
 */
function _speakerTable(sceneCtx) {
  const list = [];
  const seen = new Set();
  const push = (id, name) => {
    const n = String(name == null ? '' : name).trim();
    if (!n || seen.has(n)) return;
    seen.add(n);
    list.push({ id: String(id == null ? '' : id).trim(), name: n });
  };
  if (sceneCtx && Array.isArray(sceneCtx.speakers)) {
    sceneCtx.speakers.forEach(s => push(s && s.id, s && s.name));
  }
  if (!list.length && sceneCtx && Array.isArray(sceneCtx.participants)) {
    sceneCtx.participants.forEach(n => push('', n));
  }
  list.sort((a, b) => b.name.length - a.name.length);
  return list;
}

/**
 * ★★P3-6（2026-10-20）· 情绪推导的**误报词**（只在移动侧拦截，**不动** `VRCLayer` 共享层）
 *
 * 【为什么需要】P3 真库抽样：30 颗里 11 条角色台词 ⇒ calm 10 / angry 1；那唯一一条非 calm
 *   是**误判** —— "锅里滚着"的"滚"命中了 `vrcLayer._analyzeTextEmotion` 的 angry 词表（权重 2）。
 *   共享词表改一格会**波及对话珠**（P3 明令优先选"移动侧过滤"），所以否决放在本文件。
 *
 * 【判据：不是再写一套情绪词表，而是"把歧义词按它的非情绪义项中和后重算"】
 *   例：`锅里滚着汤` ⇒ 把"滚着"中和成"〇着"再交给**同一个** `VRCLayer._deriveBaseEmotion`；
 *   结论变了（angry → calm）⇒ 说明 anger **只靠这个歧义义项撑着** ⇒ 采用重算结果。
 *   而 `滚！`（没有可中和的复合词）⇒ 结论不变 ⇒ 照旧判 angry。
 *   ★不复制权重、不复制词表（判例㉑ 单一出处）："什么词算什么情绪"仍只有 VRCLayer 一份；
 *     这里只是一张"哪些复合词里的'滚'不是愤怒"的**否决表**。
 *
 * 【边界与已知限制】
 *   · 只登记**实测到**的误报（P3 的"滚"）；没有实测依据的词**不许**往表里加 ——
 *     加了就等于"移动侧自己决定什么算情绪"，早晚与共享层漂移。
 *   · 这是**否决/重算**，不是新情绪：重算给 `calm` 就填 `calm`，不编"更合理"的情绪。
 *   · 反讽/古语/短句仍会落到 `calm`（VRC 关键词推导的本质，见下方 `_derivePartEmotion` 登记）。
 */
const MOVEMENT_EMOTION_BENIGN_COMPOUNDS = [
  // "滚"的非愤怒义项（水/汤沸腾、滚动、滚落、滚圆…）—— 实测样本：「锅里滚着」
  '滚烫', '滚热', '滚水', '滚沸', '滚着', '翻滚', '滚动', '滚落', '滚圆', '滚珠'
];
/** 中和用的占位字（不参与任何情绪词匹配，也不改变句长） */
const MOVEMENT_EMOTION_NEUTRAL_CHAR = '〇';

/**
 * 把"歧义词的非情绪义项"中和掉（纯替换，不做语义判断）
 * @param {string} text
 * @returns {string} 中和后的文本（没有命中时**原样**返回 ⇒ 调用方据此零成本走原路径）
 */
function _neutralizeBenignEmotionCues(text) {
  let out = String(text == null ? '' : text);
  for (const word of MOVEMENT_EMOTION_BENIGN_COMPOUNDS) {
    if (!word) continue;
    out = out.split(word).join(MOVEMENT_EMOTION_NEUTRAL_CHAR);
  }
  return out;
}

/**
 * ★C1.6（MASTER-20261019-MOVEFLOW-QMZ §8.5.5）· 一段正文的**情绪**（由 VRC 层推导，不在前端编）
 *
 * 【做什么】把"这一段文本"交给**现成的** `VRCLayer._deriveBaseEmotion()`（`:314-351` 是 `static`），
 *   取回 8 键之一（`calm/happy/sad/angry/surprise/hurt/shy/serious`，`会典 65 §二`）。
 *
 * 【为什么是后端一处补（三条理由·P1 给的最优解）】
 *   ① `会典 65`：「当 **VRC 层推导出角色情绪**时…」⇒ 情绪该由**推导层**给，不该前端自己编
 *      （前端自推 = 第二套情绪口径 = 判例㉑ 两面旗）；
 *   ② **schema 已声明、回包已带**（`chronicle-v2.js:973-998` 的 `emotion` 格 + `routes/movement.js`
 *      的 `_segmentSpeakerShape`）⇒ 本批**零契约变更**，只是把一个一直空着的格子填上；
 *   ③ `_splitNarrative` 是 `buildGenerateFn` 的**唯一拆段口**（`:972`）⇒ 改这一处即全通
 *      （本息 `parts[]`、段级 `emotion`、回包 `segment/segments[]`、前端 `movementPartList` 全部同源）。
 *
 * 【为什么是给"每一段"分别推导（而不是整息推一次）】
 *   一段旁白 + 一句台词是**两个说话人**；整息推一次会把旁白的描写情绪算到角色头上。
 *   旁白本身**不推**（返回 `''`）：旁白没有角色 CG，前端 `resolveVisibleEmotion` 对旁白恒给"叙述"
 *   （`emotion-source.js:31`）—— 给它一个 `sad` 只会让 `#dialogue-emotion` 与心境徽记说谎。
 *
 * 【力度与盲区（诚实登记）】
 *   · 这是**关键词加权**（`_analyzeTextEmotion`：词表 + 否定词窗口 4 字），不是语义理解：
 *     短句、反讽、古语（"也罢""原来是"）大概率落到 `calm/0.3`（default 分支）。
 *   · 之所以仍然值得填：**空格子 → 有值**这一步本身就让"表情 CG 随段切换"成为可能；
 *     语气精度是 VRC 层自己的课题（会典 65 §5.3 权重化算法），不归本批解决。
 *   · ★绝不因为"推不出"就编一个：推不出时 `_deriveBaseEmotion` 给 `calm`（有 source/confidence 可查），
 *     与"空串"的区别是"**推导层说它是平静**"而不是"没人知道"。
 *   · ★P3-6：关键词的**误报**（"锅里滚着"的"滚"→ angry）在移动侧否决 —— 见上方
 *     `MOVEMENT_EMOTION_BENIGN_COMPOUNDS`（把歧义义项中和后**重算**，采信重算结果）。
 *
 * 【失败隔离】`vrcLayer` 取不到（循环依赖/加载失败）⇒ 返回 `''`（= 改前行为），
 *   **绝不让"补个情绪"把这一息整段吞掉**（同本文件对 AI 失败的口径）。
 *
 * @param {string} text 一段正文
 * @param {boolean} isNarration 是否旁白段
 * @returns {string} 8 键之一 或 `''`
 */
function _derivePartEmotion(text, isNarration) {
  if (isNarration) return '';
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return '';
  try {
    // 惰性 require（同 `ResponseParser` 的处理）：`vrcLayer` 依赖 Logger/配置，启动期较重；
    //   Node 侧 require 有缓存 ⇒ 每次调用只是一次 map 查找，不需要在模块级另存一份单例
    //   （★模块级可变缓存会让"热改测试替身"失效，反而更难测）。
    const VRCLayer = require('./vrcLayer');
    // 第 2/3/4 参给 null：移动这一息**没有** commands / 叙事上下文 / 玩家情绪提示
    //   ⇒ `_deriveBaseEmotion` 自然落到"源2 台词情感分析"（正是我们要的那条）。
    //   ★不传假对象去"凑"命令分支 —— 那是伪造推导输入。
    const result = VRCLayer._deriveBaseEmotion(raw, null, null);
    // ★★P3-6：歧义误报否决。没有可中和的复合词 ⇒ 原样采信（零额外推导，行为与改前逐字相同）；
    //   有 ⇒ 用**同一个推导函数**在"中和后的文本"上重算，采信重算结果。
    //   重算失败（理论上不会）才回落到原结果 —— ★绝不因为"去误报"把这一段情绪吞成空。
    const neutral = _neutralizeBenignEmotionCues(raw);
    if (neutral === raw) {
      return result && typeof result.emotion === 'string' ? result.emotion : '';
    }
    const retry = VRCLayer._deriveBaseEmotion(neutral, null, null);
    if (retry && typeof retry.emotion === 'string') return retry.emotion;
    return result && typeof result.emotion === 'string' ? result.emotion : '';
  } catch (e) {
    Logger.warn('[MovementNarrative] 情绪推导不可用（本段 emotion 留空）:', e.message);
    return '';
  }
}

/**
 * ★核心：把**已净化的正文**拆成可归属的段 `[{speakerId, speakerName, emotion, text}]`。
 *
 * 做了什么：交给 `ResponseParser.parse`（**纯函数·现成件**，`responseParser.js:24`）拆段，
 *   再把它的 `{type, content}` 映射成本文件的形状（`type` = 说话人名 或 `'旁白'`）。
 * 为什么用它而不是自己写正则：对话珠的整条呈现链（前端按 `type` 分角色、配音、聚焦）
 *   都是围着这个形状建的；自写一份 = 第二套解析（判例㉑ 单入口 / 变体纪律"先在现成件里找"）。
 *   ★被放弃的方案：只按 `\n\n` split 一次 —— 那拿到的还是"段落"，不是"谁说的"。
 *
 * 三条归一口径（都在这里收口，别处不再判）：
 *   ① `type === '旁白' / '叙述'` ⇒ 旁白；`type` 不在本程名单里 ⇒ **降级旁白**
 *      （AI 编出来的名字不可归属；宁可不配音，不冒名）；
 *   ② 旁白段剥掉契约里的 `（旁白）` / `【旁白】` 起头（那是标注，不是正文）；
 *   ③ **按段截断**：每段 `_capText(…, MAX_CHARS)`，段数超 `MAX_SEGMENTS` **丢尾段**
 *      —— 不把整篇多段拼成一个长串再腰斩（那正是"一整段"旧病的复现）。
 *
 * ★emotion：★C1.6 起**由 VRC 层推导**（`_derivePartEmotion`）——改前一律 `''`
 *   （当时的理由：提示词没要求模型输出情绪标注，编一个比空更坏）。
 *   现在不编了，是**推导**：旁白恒 `''`，台词取 `VRCLayer._deriveBaseEmotion` 的 8 键。
 *   ★为什么不在提示词里让模型自己写情绪：那会改契约面（模型可能写"怅然"这种
 *     表外词，前端 8 键映射会落到 calm）+ 需要新锚；推导层已有一份带权重的实现。
 */
function _splitNarrative(text, sceneCtx) {
  const speakers = _speakerTable(sceneCtx);
  const byName = new Map(speakers.map(s => [s.name, s]));
  const names = speakers.length ? speakers.map(s => s.name) : [NO_SPEAKER_NAME];

  let parsed = null;
  try {
    // 惰性 require：`responseParser` 依赖 `config`（启动期较重），不让它拖慢本模块加载；
    // 且测试可独立替换而无需在文件头再挂一个 mock。
    const ResponseParser = require('./responseParser');
    parsed = ResponseParser.parse(text, names);
  } catch (e) {
    // parser 挂了也不许把这一息吞掉：退化成"一段旁白"（形状降级，内容不丢）
    Logger.warn('[MovementNarrative] 多段解析失败（退化为一段旁白）:', e.message);
    parsed = null;
  }
  if (!Array.isArray(parsed) || !parsed.length) {
    parsed = [{ type: NARRATION_SPEAKER, content: text }];
  }

  const out = [];
  for (const p of parsed) {
    const type = String((p && p.type) || '').trim();
    let content = String((p && p.content) || '').trim();
    const speaker = byName.get(type) || null;

    if (type === NARRATION_SPEAKER || type === '叙述' || !speaker) {
      // ★降级前先把 parser 没剥掉的标签壳剥掉（不在名单里的名字，parser 的剥离分支不会命中）
      if (type && type !== NARRATION_SPEAKER && type !== '叙述') {
        content = content.replace(/^\s*\*\*[^*\n]{1,16}\*\*\s*[：:]\s*/, '');
      }
      content = content.replace(
        /^\s*(?:[（(]\s*(?:旁白|旁述|叙述)\s*[）)]|【\s*(?:旁白|旁述|叙述)\s*】)\s*[：:]?\s*/,
        ''
      );
      content = _capText(content, MOVEFLOW_AI.MAX_CHARS);
      if (content) {
        // ★旁白：speakerId = **null**（INV-3/T1b：旁白=null，禁止空串冒充）；emotion 恒空
        //   （见 `_derivePartEmotion` 的"为什么旁白不推"）
        out.push({ speakerId: null, speakerName: NARRATION_SPEAKER, emotion: '', text: content });
      }
    } else {
      content = _capText(content, MOVEFLOW_AI.MAX_CHARS);
      if (content) {
        out.push({
          speakerId: speaker.id,
          speakerName: speaker.name,
          // ★C1.6：台词段的情绪由 VRC 层推导（8 键之一；推不出给 calm，不给空）
          emotion: _derivePartEmotion(content, false),
          text: content
        });
      }
    }
    if (out.length >= MOVEFLOW_AI.MAX_SEGMENTS) break;
  }

  if (!out.length) {
    const fallback = _capText(String(text || '').trim(), MOVEFLOW_AI.MAX_CHARS);
    if (fallback) out.push({ speakerId: null, speakerName: NARRATION_SPEAKER, emotion: '', text: fallback });
  }
  return out;
}

/**
 * 本息的"代表发言人"（写在 `movementMeta.segments[]` 的**段级** speaker 三格上）。
 *
 * 为什么段级还要一个 speaker（明明已有 `parts`）：
 *   ① 既有消费方（`buildInteractivePayload` 的 `segment`、前端「本息」配音/聚焦）读的是
 *      **段级单值**；C1 不另开一条消费链（变体纪律：只加"位置在变"那一轴）；
 *   ② 旧珠**没有** `parts`（读回 `[]`）⇒ 段级 speaker 是它们唯一的可归属信息。
 * ★为什么取**最后一个**角色段（而不是第一个）：一息通常以"她回应你"收束，
 *   配音/聚焦跟着**收束的那一句**走，比跟着开场旁白更像"对话珠的一轮"。
 *   全是旁白 ⇒ 代表发言人 = 旁白（`speakerId` = **null**·INV-3/T1b）。
 */
function _primaryPart(parts) {
  const list = Array.isArray(parts) ? parts : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    if (p && p.speakerName && p.speakerName !== NARRATION_SPEAKER) return p;
  }
  return list[0] || { speakerId: null, speakerName: NARRATION_SPEAKER, emotion: '', text: '' };
}

// ══════════════════════════════════════════════════════════════════════════════
// 五 · 上下文快照（★"能零成本拿到的"才拿·P1 普查 D 表）
// ══════════════════════════════════════════════════════════════════════════════
/**
 * 做了什么：把 `worldState.celestial.layers.day` 归一成**一行可进 prompt 的中文**。
 *
 * 为什么需要它（P3 反核登记的盲区·2026-10-19）：
 *   实读真库 `usersaves` 的活档 `mem_1792313348583_7328`，`layers.day` 是**对象**
 *   `{hex:'巽', weather:'风', weatherCode:'WIND', transition:{…}, element:'木'}`；
 *   而改前只收标量（`typeof === 'string' || 'number'`）⇒ `ctx.celestial` 在**生产恒空**
 *   ⇒ `[天象]` 段的"天象层"永远不会出现（测试夹具用的是字符串 `'阴'`，所以锚抓不到）。
 *
 * 取数口径（★都是"已经是中文/可桥成中文"的格）：
 *   · `weather`      真库 `"风"` ⇒ **优先**（与顶层 `weather="雨"` 同一口径）；
 *   · `weatherCode`  `"WIND"` ⇒ 用 `WEATHER_CODE_TEXT` 桥成 `"风"`（★绝不把英文塞进 prompt，
 *                    同本文件 ③ 对 `currentWeather` 的处理，世界观约束"不出现现代词汇"）；
 *   · `hex/element`  ⇒ 补成 `巽卦`/`木气`，让"天象层"比顶层天气**多一层信息**；
 *   · `transition`   ⇒ **不取**：它是 `{from,to,harmony}` 机读结构，写进散文 prompt
 *                    只会变成参数泄漏（判例"不把结构当文案"）。
 *
 * ★**保留标量兼容**：旧档/旧夹具里 `layers.day` 是 `'阴'` 这样的字符串 ⇒ 原样返回。
 *   被放弃的方案：只认对象、把标量判成坏数据 —— 标量在**库存旧档**里真实存在，
 *   判死会让老存档的 `[天象]` 段反而消失（修一个盲区、造另一个盲区）。
 * ★被放弃的方案：`JSON.stringify(layerDay)` —— 会在 prompt 里写出 `{"hex":"巽",…}`，
 *   既是参数泄漏，也把 AI 带出散文语体。
 *
 * @param {*} layerDay 存档里的 `celestial.layers.day`（对象 / 字符串 / 数字 / 空）
 * @param {string} [weatherAlready] 顶层已取到的天气（用于去重，避免 `[天象] 风 · 风·…`）
 * @returns {string} 可直接进 prompt 的一行中文；取不到 ⇒ `''`（**不写"未知"**，见 ③ 注释）
 */
function _celestialDayText(layerDay, weatherAlready = '') {
  if (layerDay == null) return '';
  // ── 标量兼容（旧档/旧夹具）────────────────────────────────────────────────
  if (typeof layerDay === 'string' || typeof layerDay === 'number') return String(layerDay).trim();
  if (typeof layerDay !== 'object' || Array.isArray(layerDay)) return '';

  const human = String(layerDay.weather || '').trim();
  const codeText = WEATHER_CODE_TEXT[String(layerDay.weatherCode || '').trim().toUpperCase()] || '';
  const weatherText = human || codeText;   // ★中文优先；英文枚举只做桥接输入，永不输出
  const hex = String(layerDay.hex || '').trim();
  const element = String(layerDay.element || '').trim();

  const bits = [];
  // ★真库里顶层 `weather` 与 `day.weather` 常是同一个词（`"风"`）⇒ 去重；
  //   否则 `[天象] 风 · 风·巽卦·木气` 会被 AI 读成"两个天气"，反而添乱。
  if (weatherText && weatherText !== String(weatherAlready || '').trim()) bits.push(weatherText);
  if (hex) bits.push(`${hex}卦`);
  if (element) bits.push(`${element}气`);
  return bits.join('·');
}

/**
 * 做了什么：把一次移动能**零成本/低成本**拿到的上下文收成一份快照，供
 *   `BreathController.buildSegmentPromptContext`（**唯一拼装点**）消费。
 *
 * 收什么（逐项都能追到来源）：
 *   · `fromName/toName`  ← `SceneNameResolver.resolve(gameId, sceneId)`（异步版：内部 warm
 *      且 key 与读**同一个 gameId 命名空间** ⇒ 绕开 `breathController:160-163` 自陈的
 *      `resolveSync`/`warm` 命名空间错配坑；那条坑的后果是常态拿到「某处」）；
 *   · `fromDesc/toDesc`  ← `SceneTopologyService._getScene`（**复用它的 TTL 5min 缓存**；
 *      该方法虽是 `_` 前缀，但跨模块调用**已有先例** `timeEngine.js:617`，
 *      比在本文件另开一条 `scenes` 原生查询（= 影子权威）更好）；
 *   · `weather/celestial` ← `save.data.worldState`（两处路由**已经加载过**这份存档 ⇒ 零数据库成本）；
 *   · `participants`     ← `Character` 姓名（只有姓名进 prompt，**id/拼音永不进**，同「展示名自由」铁律）。
 *
 * ★**为什么叫"快照"**：它是一份**只读**对象，不落库、不回写、不改任何业务字段
 *   （本令只做"血肉"，不动象态/载体）。缺项一律留空 —— prompt 侧按开关与有无降级
 *   （判例㉖"缺数据不硬判"）。
 *
 * ★**为什么 ENABLED=false 时直接返回 null（不发任何查询）**：默认关就意味着"生产形态与改前逐字相同"，
 *   若关着还去查场景/角色，等于让**每一条移动都多两次数据库读**去服务一段不会发生的叙事。
 *
 * 全程 try/catch 分段隔离：任何一段失败只少一段上下文，**绝不**让移动失败
 *   （照 `dialogueBeadService.js:990-1002` 的"逐项隔离"）。
 */
async function buildSceneContext({
  saveData = null,
  gameId = null,
  characterId = null,
  participantIds = [],
  fromScene = '',
  toScene = '',
  // ★P2-C（QIXI-20261021 · 行3）：出发锚（由路由从 `DialogueBeadService.getDepartureAnchor` 单读口取一次）。
  //   本函数只**透传**，不现取/不解读对话珠（判据只在单读口）。
  departureAnchor = null,
  // ★2b3（P3 B-3）：能力门由**路由的能力决策**传入（`aiCapabilityGate.resolveMovementAiEnabled`）；
  //   `enabled == null` 仅回退旧 env 常量（非路由调用方/旧锚兼容面，与改前逐字同）。
  enabled = null,
  // ★A-13 刀二（甲·2026-10-25）：跨珠来路 —— **只传不加工**（读口在路由：NarrativeLedger.readLastJourney）。
  //   无程/读失败 ⇒ null（本函数不查库、不解读 journey 内容）。
  lastJourney = null
} = {}) {
  const sceneAiEnabled = enabled == null ? MOVEFLOW_AI.ENABLED : !!enabled;
  if (!sceneAiEnabled) return null;

  const ws = (saveData && saveData.worldState) || {};
  const ctx = {
    gameId: gameId || null,
    fromScene: fromScene || '',
    toScene: toScene || '',
    fromName: '',
    toName: '',
    fromDesc: '',
    toDesc: '',
    weather: '',
    celestial: '',
    participants: [],
    // ★C1：姓名→id 表（只给归属/配音用；**不进 prompt**，prompt 只认 `participants` 的名字）
    speakers: [],
    gameTime: ws.gameTime || null,
    // ★P2-C（行3）：出发锚随快照走两条 prompt 链（导演 header / condenseEx `[出发]`）。
    //   无锚 ⇒ null（两链都**整段不出现**，不写"未知"）。
    departureAnchor: departureAnchor || null,
    // ★A-13 刀二（甲）：上一程（QiPacket 结构）随快照走；无程 ⇒ null。
    lastJourney: lastJourney || null,
    // ★拿不到项的空值**分类标注**（不是一律空字符串）：将来实测能分辨
    //   "本来没有"与"取数失败"（injection-source-audit 的"空值必须分类"）
    missing: []
  };

  // ① 展示名（异步 resolve：与 warm 同命名空间）
  try {
    const SceneNameResolver = require('./sceneNameResolver');
    if (fromScene) ctx.fromName = await SceneNameResolver.resolve(gameId, fromScene);
    if (toScene && toScene !== fromScene) ctx.toName = await SceneNameResolver.resolve(gameId, toScene);
  } catch (e) {
    ctx.missing.push('scene-name');
    Logger.warn('[MovementNarrative] 场景展示名解析失败（prompt 退回「某处」）:', e.message);
  }

  // ② 场景描写（复用 SceneTopologyService 的唯一 TTL 缓存读口）
  if (MOVEFLOW_AI.CONTEXT_INCLUDE_SCENE_DESC) {
    try {
      const SceneTopologyService = require('./sceneTopologyService');
      const [fromDoc, toDoc] = await Promise.all([
        fromScene ? SceneTopologyService._getScene(fromScene, gameId) : null,
        (toScene && toScene !== fromScene) ? SceneTopologyService._getScene(toScene, gameId) : null
      ]);
      const cap = MOVEFLOW_AI.CONTEXT_SCENE_DESC_MAX_CHARS;
      ctx.fromDesc = _capText(String(fromDoc?.description || '').trim(), cap);
      ctx.toDesc = _capText(String(toDoc?.description || '').trim(), cap);
      // ★展示名以 scenes 文档里的 `sceneName` 为**权威**（resolver 与 `_getScene` 同源，
      //   但 resolver 可能因缓存温度拿到旧的；这里以同一文档读到的为准，仍不写库）
      if (fromDoc?.sceneName) ctx.fromName = fromDoc.sceneName;
      if (toDoc?.sceneName) ctx.toName = toDoc.sceneName;
      if (!ctx.fromDesc) ctx.missing.push('from-desc');
    } catch (e) {
      ctx.missing.push('scene-desc');
      Logger.warn('[MovementNarrative] 场景描写读取失败（上下文降级）:', e.message);
    }
  }

  // ③ 天气 / 天象（零成本：存档已在内存）
  if (MOVEFLOW_AI.CONTEXT_INCLUDE_WEATHER) {
    try {
      const human = String(ws.weather || '').trim();
      const code = String(ws.currentWeather || '').trim().toUpperCase();
      // ★优先"已经是中文的那个"（真库 `weather="雨"`）；代码只在没有中文时做桥接
      ctx.weather = human || (WEATHER_CODE_TEXT[code] || '');
      const layerDay = ws.celestial && ws.celestial.layers && ws.celestial.layers.day;
      // ★对象（真库）/ 标量（旧档）都吃：见 `_celestialDayText` 的头注。
      //   改前这里只收标量 ⇒ 生产 `ctx.celestial` 恒空、`[天象]` 天象层永不出现。
      ctx.celestial = _celestialDayText(layerDay, ctx.weather);
      if (!ctx.weather) ctx.missing.push('weather');
    } catch (e) {
      ctx.missing.push('weather');
    }
  }

  // ④ 在场/同行角色**姓名 + id**（姓名进 prompt；id 只进 `ctx.speakers`，永不进 prompt）
  //
  // ★C1 改动（为什么查询不再挂在 `CONTEXT_INCLUDE_PARTICIPANTS` 里）：
  //   该开关的语义是"**要不要把 [同行] 写进 prompt**"，而 C1 起同一份查询还负责
  //   "把台词归属到哪个 speakerId"——归属是**珠子的形状**，不该被一个"prompt 上下文开关"关掉。
  //   ⇒ 查询改为"只要有 id 就查"，开关只控制 `ctx.participants`（进 prompt 的那一格）。
  //   ★被放弃的方案：新开一个 `SEGMENTS_ATTRIBUTION` 开关 —— 一个概念两个开关，
  //     实测时会出现"关了 [同行] 于是台词全变旁白"这种没人预期的耦合（本仓"同值不同源"同族病）。
  {
    const ids = [...new Set([characterId, ...participantIds].filter(Boolean).map(String))];
    if (ids.length) {
      try {
        const { Character } = require('../models');
        // ★判据只用 `_id`，与 `judgeInvitation:76` / `gatherSecurityContext` 的
        //   `Character.findById(characterId)` **同一口径**（实体标识只有一个叫法）。
        //   ★**不**再并一个 `characterId` 字段的 `$or`：那是第二口径 ——
        //   一旦某个角色的 `characterId` 恰好等于别人的 `_id`，就会把**别人的名字**写进 prompt
        //   （错名比缺名更坏：它会以"AI 编的"形式出现在珠子里）。
        //   ★实测（2026-10-19）：`Character` 的 `_id` 是 **String**（`schema.paths._id.instance === 'String'`）
        //   ⇒ 用字符串 id 查即可，不需要 ObjectId 转换。
        const docs = await Character.find({ _id: { $in: ids } }).select('name').lean();
        // ★speaker 表 = 归属的**唯一**姓名→id 权威（`_splitNarrative` 只读它，不再查库）
        ctx.speakers = (docs || [])
          .map(d => ({
            id: String(d?._id == null ? '' : d._id).trim(),
            name: String(d?.name || '').trim()
          }))
          .filter(s => s.id && s.name);
        if (MOVEFLOW_AI.CONTEXT_INCLUDE_PARTICIPANTS) {
          ctx.participants = [...new Set(ctx.speakers.map(s => s.name))];
          if (!ctx.participants.length) ctx.missing.push('participants');
        }
      } catch (e) {
        ctx.missing.push('participants');
        Logger.warn('[MovementNarrative] 同行角色姓名/归属表解析失败（上下文降级）:', e.message);
      }
    }
  }

  return ctx;
}

// ══════════════════════════════════════════════════════════════════════════════
// 六 · 主入口：buildGenerateFn
// ══════════════════════════════════════════════════════════════════════════════
/**
 * 做了什么：返回一个 `async (breathIndex, prompt, residualQi, turn) => ({text, segments})|null`，
 *   供 `PlayerMovementBeadService.createCompanionMovement({ generateFn })` 接在**偶数息**上，
 *   也供 `advanceMovementBead({ generateFn })`（乙-1 一息一请求）在每次推进时接上。
 *   · 成功 ⇒ 返回 `{ text, segments }`：
 *       - `segments` = **可归属多段** `[{speakerId, speakerName, emotion, text}]`（C1 的形状）；
 *       - `text` = 各段用 `\n` 拼起来的**字符串**（★兼容：旧消费方只认字符串，见下）；
 *   · 任何失败（无配置/抛错/超时/空/过短/provider 自兜底）⇒ 返回 `null`
 *     （调用方据此落回 `getPhaseTemplate`；★**不抛**，不丢息、不整珠失败）。
 *
 * ★★C1 契约变更（唯一一处）：旧契约是"返回**一个字符串**"（一整段）。
 *   `playerMovementBeadService._buildBreath` 的消费口同步改成"对象也收、字符串也收"：
 *   对象取 `text/segments`，字符串按"单段旁白"处理 —— **只改这一处**，两条通道
 *   （一次性 `/invite` 与逐息 `/advance`）都会经过同一个 `_buildBreath`，所以不必改两处。
 *   ★为什么 `text` 仍然给：回包/探针/`history`/`flesh` 都还有只读字符串的旧消费方；
 *     一次改两处（契约 + 全部消费方）会把本批变成不可审的混合体（build-with-docs §七）。
 *   ★被放弃的方案：直接返回 `segments` 数组 —— 调用方得知道"数组里有没有旁白"，
 *     等于把"这一息是什么形状"的判断从 AI 层漏回业务层。
 *
 * ★★乙-1 · **第 4 参 `turn`**（向后兼容旧 3 参，`turn` 缺省即 `undefined`）：
 * ```js
 * turn = {
 *   playerInput: null,          // ★乙-3：**本息生成点要回应的玩家原话**（无 ⇒ null，沉默=继续）
 *   history: [{ breathIndex, text }],   // 本息**之前**的各息正文（与 prompt 的 [前文] 同源）
 *   progress: { index, total, remaining, ratio, totalTimeCost },
 *                               // ★index/total/remaining 是令 §17.2 定的三格；
 *                               //   ratio/totalTimeCost 是**附加**（同一次计算里本来就有，
 *                               //   不给的话乙-4 想按"剩余息数"做自主收束还得自己再算一遍）
 *   canEnd: true                // 此刻玩家能否"到此为止"（旧一次性路径 = false）
 * }
 * ```
 * ★为什么 `turn` 与 prompt 里的 `[前文]/[此刻]` **重复给**（一次给渲染文本、一次给结构）：
 *   · prompt 是给**模型**的（它读文字）；
 *   · `turn` 是给**AI 层与将来的自主权**的（它读结构）。乙-4 要的"AI 自己决定收束/延长"
 *     需要的是 `progress.remaining` 这种**数**，而不是从 prompt 里正则抠"尚余 1 息"。
 *   ★被放弃的方案：只给 `turn`（让 prompt 从 turn 反渲染）—— 那要把呈现层的一行行文案
 *     搬进 AI 层，违背"prompt 装配只有一处"（纪律 5）。
 *   ★被放弃的方案②：只给 prompt（不给 `turn`）—— 乙-4 只能读字符串，
 *     等于把"结构化信号"推迟到下一次重构，而 §17.7 已把它登记为**唯一没有通道**的那一权。
 *
 * ★**为什么"配置取不到 ⇒ 返回 null"而不是"用 ModelProvider 的默认云端预设"**：
 *   `decisionJudge.js:414-416` 的实测教训：不传 aiConfig ⇒ `ModelProvider` 会拿全局 env 的
 *   key 去打（"不许走默认云端预设"，`元册 DEBT-09` 同族）。所以这里先 `AIConfigResolver`
 *   取用户配置，取不到**根本不发请求**（省成本、也不冒用别人的 key）。
 *
 * ★**为什么配置只解析一次（闭包缓存）**：一次移动 2~4 次调用，配置是同一个；
 *   每息查一次 `UserAIConfig` = 4 次白读。★被放弃的方案：在 `routes` 里取好传进来 ——
 *   那就把"AI 配置"这件事漏到路由层（路由该只做参数校验/编排），且两个调用点各写一遍。
 *
 * @param {Object} params
 * @param {string} params.userId   - 用户 id（取 AI 配置用；缺 ⇒ 视为无配置）
 * @param {string} params.gameId   - 游戏 id（只用于 probe 留痕）
 * @param {string} params.saveId   - 存档 id（只用于 probe 留痕）
 * @param {Object} params.gameTime - 游戏时间（只用于 probe 留痕；不进 prompt——见下）
 * @param {Object} params.sceneCtx - `buildSceneContext()` 的快照（可为 null）
 * @param {Object} [params.aiConfig] - 测试/上层已解析好的配置（给了就不再查库）
 * @param {string|null} [params.entryId] - ★C2：移动珠 entryId（导演链路的"每珠 1 次感知"缓存键；
 *   缺省 ⇒ 不跨请求缓存，只在本 generateFn 闭包内取一次）
 * @param {string|null} [params.chain] - ★C2：覆盖 `MOVEFLOW_AI.CHAIN`（`scriptwriter`/`condenseEx`）；
 *   测试与反事实用 —— 生产缺省读 env/常量
 * @returns {Function|null} generateFn；`MOVEFLOW_AI.ENABLED=false` ⇒ **null**
 */
function buildGenerateFn({ userId, gameId, saveId, gameTime, sceneCtx = null, aiConfig = null, entryId = null, chain = null, enabled = null } = {}) {
  // ★TD-20261023-AISWITCH · 2a · 影子读口（**只读、不 await、不改返回值**）：
  //   放在总开关门**之前** —— 因为生产默认 `MOVEFLOW_AI_ENABLED` 未设 ⇒ 下面紧接的
  //   `if (!MOVEFLOW_AI.ENABLED)` 会同步 `return null`；若把探针放在门后，生产永远打不出
  //   影子读数（2a 就等于没接）。
  //   ★它不改任何分支：`MOVEFLOW_AI.ENABLED` 仍是唯一能力门，过渡开关默认关 ⇒ 行为逐字同改前。
  _probeCapabilityGate(userId);
  // ★总开关关 ⇒ 返回 null（不是"返回一个恒 null 的函数"）：
  //   `_expandBreaths` 里 `if (generateFn)` 为假 ⇒ 走的是**改前那条一模一样的模板分支**
  //   （V6 锚：`segments[].text` 逐字等于 `getPhaseTemplate`），连 try/catch 都不进。
  //   被放弃的方案：返回恒 null 的函数 —— 那样 `aiUsed` 分支/`tagConfidence` 都会被摸到，
  //   "关掉后与改前逐字相同"这句话就不再是**结构上**成立，而只是**碰巧**成立。
  // ★2b（TD-20261023-AISWITCH）：门前移后本函数**仍是同步**「函数 / null」契约（A5），
  //   但能力门已由 `resolveGenerateFn`（异步）在调用点求好、以 `enabled` 传入；
  //   `enabled == null` ⇒ 回退 2a 的旧 env 常量（**仅为非路由调用方/旧锚的兼容面**，生产路由必传）。
  const aiEnabled = enabled == null ? MOVEFLOW_AI.ENABLED : !!enabled;
  if (!aiEnabled) {
    // ★开关关这一行也写温度（P3 驳回②）：这一行是"整条路没走"的唯一证据，
    //   若它不带温度，雷翻日志时会以为"没调 AI 所以没温度可写"——而事实是
    //   `TEMPERATURE` 这个旋钮**即使打开开关也到不了 API**，两件事必须同格可见。
    _probe(`开关=关(MOVEFLOW_AI_ENABLED≠true) ⇒ generateFn=null·模板兜底（与改前逐字同） 档=${String(saveId || '').slice(-8)} 温度=${MOVEFLOW_AI.TEMPERATURE}(condense 无效)`);
    return null;
  }

  const routeText = `${sceneCtx?.fromName || sceneCtx?.fromScene || '-'}→${sceneCtx?.toName || sceneCtx?.toScene || '-'}`;
  // ★2c 成本可观测：本程累计 AI 调用次数 / 失败降级次数（在每个生成点更新，单行针 `movement-ai-cost`）
  let aiCallCount = 0;
  let aiFailCount = 0;
  let configPromise = null;
  /** 配置只取一次；失败缓存成 null（不在 4 息里重复查库、重复失败） */
  const getConfig = async () => {
    if (aiConfig && aiConfig.apiKey) return aiConfig;
    if (!configPromise) {
      configPromise = (async () => {
        try {
          const AIConfigResolver = require('../utils/aiConfigResolver');
          return await AIConfigResolver.getUserAISettings(userId);
        } catch (e) {
          Logger.warn('[MovementNarrative] 取用户 AI 配置失败（本轮不调 AI）:', e.message);
          return null;
        }
      })();
    }
    return configPromise;
  };

  // ══════════════════════════════════════════════════════════════════════════
  // ★C2（2026-10-20 · LINK 令）· 导演链路：同行者感知（**每珠 1 次**）
  // ══════════════════════════════════════════════════════════════════════════
  const chainMode = String(chain || MOVEFLOW_AI.CHAIN || 'scriptwriter').trim();
  let perceptionsPromise = null;
  let playerCharacterPromise = null;
  const perceptionCacheKey = entryId ? `${String(saveId || '')}|${String(entryId)}` : '';

  /**
   * 取本珠同行者感知（`CharacterAgent.perceive`，每珠 1 次）。
   * ★缓存三层：① 本 generateFn 闭包（一次调用内多息共用）；② 模块 Map（跨 `/advance` 请求，
   *   键 = saveId|entryId，TTL 10min）；③ 失败不缓存（下一拍可重试，不把一次抖动锁死一程）。
   * ★没有 `speakers` ⇒ 返回空数组（不查库）：调用方据此回落旧凝练层（探针写 `感知=0`）。
   */
  const getPerceptions = async (playerMessage) => {
    if (perceptionsPromise) return perceptionsPromise;
    perceptionsPromise = (async () => {
      try {
        const ids = [...new Set(
          ((sceneCtx && Array.isArray(sceneCtx.speakers)) ? sceneCtx.speakers : [])
            .map(s => String((s && s.id) || '').trim())
            .filter(Boolean)
        )];
        if (!ids.length) return [];
        if (perceptionCacheKey) {
          _prunePerceptionCache();
          const hit = _perceptionCache.get(perceptionCacheKey);
          if (hit) return hit.promise;
        }
        const promise = (async () => {
          // ★内层自己吞错：getPerceptions 是"导演链路的可选料"，任何失败都只值
          //   "本息回落凝练层"，绝不能让 Promise reject（否则会被缓存成一颗珠 10 分钟的拒绝）。
          try {
            const docs = await api._loadCharacters(ids);
            if (!Array.isArray(docs) || !docs.length) return [];
            const CharacterAgent = require('./CharacterAgent');
            const agent = new CharacterAgent({
              // ★与 SharedContextBuilder 同口径（10s/0 重试）；不在这里做二次超时包装，
              //   否则会与 Agent 自己的超时竞态（TD-QMZ-1677FIX 的教训）。
              timeout: Math.min(10000, Number(MOVEFLOW_AI.TIMEOUT_MS) || 10000),
              retries: 0
            });
            const cfgNow = await getConfig();
            const sceneLayer = _buildPerceiveSceneLayer(sceneCtx);
            const results = await Promise.all(docs.map(char =>
              agent.perceive({
                gameId,
                saveId,
                character: char,
                sceneContext: sceneLayer,
                playerMessage: playerMessage == null ? '' : String(playerMessage),
                aiSettings: cfgNow || null,
                userId: userId || null
                // ★不传 playerBeads：移动这一程没有"玩家来路"的同源取数口；
                //   传空数组会让 perceive 的四渲染面少一段（可接受），传假数据更坏。
              }).catch(e => {
                Logger.warn('[MovementNarrative] 同行感知失败（该角色降级为空层）:', e.message);
                return null;
              })
            ));
            return results.filter(Boolean);
          } catch (e) {
            Logger.warn('[MovementNarrative] 同行感知构建失败（本息回落凝练层）:', e.message);
            return [];
          }
        })();
        if (perceptionCacheKey) {
          _perceptionCache.set(perceptionCacheKey, { at: Date.now(), promise });
          _prunePerceptionCache();
        }
        return promise;
      } catch (e) {
        Logger.warn('[MovementNarrative] 同行感知构建失败（本息回落凝练层）:', e.message);
        return [];
      }
    })();
    return perceptionsPromise;
  };

  /** 取玩家角色档（剧本师【玩家】段；失败 ⇒ null，导演 prompt 省略该段） */
  const getPlayerCharacter = async () => {
    if (playerCharacterPromise) return playerCharacterPromise;
    playerCharacterPromise = (async () => {
      try {
        return await api._loadPlayerCharacter(userId, saveId);
      } catch (e) {
        Logger.warn('[MovementNarrative] 玩家角色档读取失败（导演 prompt 省略【玩家】段）:', e.message);
        return null;
      }
    })();
    return playerCharacterPromise;
  };

  return async function generateMovementSegment(breathIndex, prompt, residualQi, turn) {
    aiCallCount += 1;
    const startedAt = Date.now();
    const messages = _normalizePrompt(prompt);
    const promptChars = messages.system.length + messages.user.length;
    const promptTokens = _estimateTokens(messages.system) + _estimateTokens(messages.user);
    // ★乙-1/乙-2：第 4 参 `turn` 的**读数摘要**（不只收下、还要看得见）。
    //   为什么进 probe 而不只进 prompt：雷实测时最想知道"这一息是不是推进态、前文喂了几段、
    //   是不是允许结束"——这些是 prompt 里看不出来的**结构状态**（prompt 里只有渲染后的文字）。
    const turnTag = _turnSummary(turn);

    // ① 配置闸（★取不到 ⇒ 不调，照 decisionJudge:427）
    const cfg = await getConfig();
    if (!cfg || !cfg.apiKey) {
      // ★P3 驳回②：配置缺这一行同样写温度。★为什么这一行尤其需要：
      //   "无 AI 配置"是最常见的生产形态（新用户没填 key），若这行不带温度，
      //   雷会把这批日志读成"AI 没跑过、所以温度没证据"，而真相是**两种"没接线"叠在一起**。
      _probe(`息=${breathIndex} prompt≈${promptTokens} ret≈0 耗时=${Date.now() - startedAt}ms 回落=无AI配置 温度=${MOVEFLOW_AI.TEMPERATURE}(condense 无效) 路线=${routeText} 档=${String(saveId || '').slice(-8)} ${turnTag}`);
      return null;
    }

    // ② 失败策略（★策略在常量里，分支只有这一处）
    //    `template` = 一次不成就回落（默认·成本优先）
    //    `retry`    = 先按 RETRY 重试，仍失败才回落
    const attempts = MOVEFLOW_AI.ON_FAIL === 'retry'
      ? Math.max(0, MOVEFLOW_AI.RETRY) + 1
      : 1;

    // ★C2 · 导演链路准备（失败不抛：本息回落凝练层，探针 `链选=` 如实写）
    let directorPrompt = null;
    let perceptionCount = 0;
    let chainFallback = '';
    // ★侦察日志的公共坐标（每事件都带；排障时能直接对回珠子/息）
    const reconBase = {
      档: String(saveId || '').slice(-8),
      珠: String(entryId || '-').slice(-12),
      息: `${breathIndex}/${(turn && turn.progress && turn.progress.total) || '?'}`,
      相位: (turn && turn.phase) || '-',
      路线: routeText
    };
    let perceiveMs = 0;
    let scriptMs = 0;
    let perceptionDetail = '无';
    if (chainMode === 'scriptwriter') {
      // ★getPerceptions 内部已吞错；这里再包一层是"导演链路准备"的边界防御：
      //   任何未预期异常都只值"本息回落凝练层"，不许把整颗珠带崩（失败面最小）。
      let perceptions = [];
      const perceiveT0 = Date.now();
      try {
        perceptions = await getPerceptions(turn && turn.playerInput);
      } catch (e) {
        chainFallback = `感知异常:${String((e && e.message) || e).slice(0, MOVEFLOW_AI.ERROR_TEXT_MAX_CHARS)}`;
        Logger.warn('[MovementNarrative] 同行感知不可用（本息回落凝练层）:', e.message);
      }
      perceiveMs = Date.now() - perceiveT0;
      perceptionCount = perceptions.length;
      perceptionDetail = _perceptionDetailText(perceptions);
      if (perceptions.length) {
        const scriptT0 = Date.now();
        try {
          const MovementScriptBuilder = require('./movementScriptBuilder');
          const playerCharacter = await getPlayerCharacter();
          const built = await MovementScriptBuilder.buildMovementScript({
            sceneCtx,
            characterPerceptions: perceptions,
            turn: turn || {},
            playerMessage: (turn && turn.playerInput) || '',
            playerCharacter,
            gameId,
            saveId
          });
          if (built && built.scriptPrompt) {
            directorPrompt = built.scriptPrompt;
            scriptMs = Date.now() - scriptT0;
            // ★侦察：剧本师 prompt 到底渲染了哪些段 + 感知明细 + 两段耗时
            // ★★P2-A（QIXI-20261021 · 行16 / CQ-05·CQ-11）：补五格证据面字段——**只加读数不改 prompt**。
            //   来路/收束在 P2-C 前恒 `无`/`未接`（目标字段 `sceneCtx.departureAnchor` / `[收束指令]` 尚未落），
            //   这里**如实报缺**而不是伪造"有"——这样 P2-C 一落库，同一行就会自己变绿（反事实锚）。
            _recon('build', {
              ...reconBase,
              链选: 'scriptwriter',
              感知: perceptionCount,
              感知明细: perceptionDetail,
              玩档: built.scriptPrompt.includes('【玩家】') ? '有' : '无',
              前文: (built.prevBeat && Array.isArray(built.prevBeat.lines)) ? built.prevBeat.lines.length : 0,
              输入: String((turn && turn.playerInput) || '').length || '无',
              提示段: _promptSectionsText(built.scriptPrompt),
              // ★P2-A 新增五格（单行 key=value·可 grep·不破坏既有字段）
              来路: (sceneCtx && sceneCtx.departureAnchor) ? '有' : '无',
              同行: _participantNamesText(perceptions),
              途中: `${(turn && turn.phase) || '-'}/${built.scriptPrompt.includes('【移动·途中】') ? '在途' : '未见途中头'}`,
              注入位置: _injectPositionText(built.scriptPrompt),
              收束: built.scriptPrompt.includes('[收束指令]') ? '有' : '未接',
              promptChars: built.scriptPrompt.length,
              感知时: perceiveMs,
              建时: scriptMs
            });
          } else {
            chainFallback = '脚本师无产出';
          }
        } catch (e) {
          chainFallback = `导演链异常:${String((e && e.message) || e).slice(0, MOVEFLOW_AI.ERROR_TEXT_MAX_CHARS)}`;
          Logger.warn('[MovementNarrative] 剧本师编排失败（本息回落凝练层）:', e.message);
        }
      } else {
        chainFallback = '无同行感知';
      }
    }

    // ★C2 链路读数（LINK 令 §二-2：`链=` / `导演=` 两格，单行可 grep）
    //   链选 = 请求的链（含回落原因）；链 = 实际走的链；导演 = 是否经剧本师编排。
    const chainTag = directorPrompt ? 'scriptwriter' : 'condenseEx';
    const directorTag = directorPrompt ? 'ScriptwriterAgent' : '无';
    const chainSelectTag = (chainMode === 'scriptwriter' && !directorPrompt)
      ? `scriptwriter→condenseEx(${chainFallback || '未就绪'})`
      : chainMode;
    // ★温度读数：condense 链的温度**到不了 API**（modelProvider 写死 0.2）；
    //   导演链走 callAIAPI，温度**真的生效** —— 两格说法不同，实测才不会被旧文案误导。
    const tempTag = directorPrompt
      ? `温度=${MOVEFLOW_AI.TEMPERATURE}(导演生效)`
      : `温度=${MOVEFLOW_AI.TEMPERATURE}(condense 无效)`;
    const chainLine = `链选=${chainSelectTag} 链=${chainTag} 导演=${directorTag} 感知=${perceptionCount}`;
    // ★侦察：请求了 scriptwriter 却回落 ⇒ 必须留原因（不许静默；这是实测最常看的一行）
    if (chainMode === 'scriptwriter' && !directorPrompt) {
      _recon('fallback', {
        ...reconBase,
        链选: chainSelectTag,
        原因: chainFallback || '未就绪',
        感知: perceptionCount,
        感知明细: perceptionDetail,
        感知时: perceiveMs
      });
    }
    // ★C2：导演链路的真实 prompt 是**剧本师 prompt**（上面的 `messages` 已被绕过）。
    //   探针的 `prompt≈` 必须报实际发出去的那份，否则实测会把导演链读成"prompt 只有 4 token"
    //   （干跑实测：`{system:'',user:''}` 时会长这样）。system 档也计入——它是真发出去的 system。
    const effectivePromptTokens = directorPrompt
      ? _estimateTokens(directorPrompt) + _estimateTokens(getDirectorSystemPrompt())
      : promptTokens;

    let reason = '';
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const callOptions = {
          // ★温度这一格：condense 链今天到不了 API（见文件头）；导演链经 callAIAPI 生效
          temperature: MOVEFLOW_AI.TEMPERATURE,
          maxTokens: directorPrompt ? MOVEFLOW_AI.DIRECTOR_MAX_TOKENS : MOVEFLOW_AI.MAX_TOKENS,
          timeout: MOVEFLOW_AI.TIMEOUT_MS,
          // 与 `decisionJudge:448` 同形（只透 apiKey/apiUrl/model）+ CoT 配置
          // （`modelProvider:132` 读 `aiConfig.chainOfThought` ⇒ 思维链口径随用户设置，不另设）
          aiConfig: {
            apiKey: cfg.apiKey,
            apiUrl: cfg.apiUrl,
            model: cfg.model,
            chainOfThought: cfg.chainOfThought || null
          }
        };
        if (directorPrompt) {
          // ★导演链路分派给 `_callModelDefault`：它用 `settings` 调 `DialogueService.callAIAPI`。
          //   settings 必须带预算（callAIAPI 读 settings.maxTokens / settings.temperature）；
          //   `cfg` 其余键（apiUrl/model/chainOfThought/context/modules）原样透传。
          callOptions.chain = 'scriptwriter';
          callOptions.directorPrompt = directorPrompt;
          callOptions.settings = {
            ...cfg,
            maxTokens: MOVEFLOW_AI.DIRECTOR_MAX_TOKENS,
            temperature: MOVEFLOW_AI.TEMPERATURE
          };
        }
        // ★P2-A（QIXI-20261021 · 行16 / CQ-05）：**AI 真正收到的全文**落 `movement-prompts.log`。
        //   放在 `api._callModel` 之前 = "发送前"的唯一时点；两链各按真实发送面取：
        //     · 导演链：`directorPrompt`（+ 导演 system 档）——**`messages` 已被绕过**（C2 注释逐字）；
        //     · 凝练链：`messages.system` + `messages.user`（含 `[收束指令]`）。
        //   ★测试桩（`_api._callModel = jest.fn()`）仍会经过这里 ⇒ 锚在真实链路上、不靠 mock 绕开。
        _logFullPrompt({
          saveId,
          entryId,
          breathIndex,
          totalBreaths: (turn && turn.progress && turn.progress.total) || null,
          phase: (turn && turn.phase) || '-',
          chain: directorPrompt ? 'scriptwriter' : 'condenseEx',
          attempt: attempt + 1,
          systemText: directorPrompt ? getDirectorSystemPrompt() : messages.system,
          promptText: directorPrompt || messages.user,
          sections: _promptSectionsText(directorPrompt || messages.user)
        });
        const raw = await api._callModel(messages, callOptions);

        const { text: rawText, providerFellBack } = _normalizeResult(raw);
        if (providerFellBack) { reason = 'provider兜底'; continue; }

        const text = _normalizeNarrative(rawText);
        if (!text) { reason = '空'; continue; }
        // ★C1：先按段归属，再判"过短/截断"。顺序有意义 ——
        //   过短要看**整息**（各段拼起来），不是"第一段够不够长"；
        //   截断也按段做（`_splitNarrative` 内），不在拼好的长串上腰斩。
        const segments = _splitNarrative(text, sceneCtx);
        const finalText = segments.map(s => s.text).join('\n');
        if (!finalText) { reason = '空'; continue; }
        if (finalText.length < MOVEFLOW_AI.MIN_CHARS) {
          reason = `过短(${finalText.length}<${MOVEFLOW_AI.MIN_CHARS})`;
          continue;
        }

        const retTokens = _estimateTokens(finalText);
        const latency = Date.now() - startedAt;
        // ★测量留痕（§10.3）：每次调用**恰好一行**
        //   ★C1 补 `段=` 一格：实测时"这一息到底分成几段、有没有台词"一眼可判；
        //   `台词=` 只报**角色台词段数**（0 ⇒ 仍是纯旁白，说明契约没生效）。
        //   ★C2 补 `链选=/链=/导演=/感知=` 四格：一条 grep 即判"走没走导演链路"。
        const talkCount = segments.filter(s => s.speakerName !== NARRATION_SPEAKER).length;
        // ★侦察：AI 成功 → 拆段/情绪/三段耗时/响应头（正文在珠子里，日志不重复抄）
        _recon('ai', {
          ...reconBase,
          尝试: attempt + 1,
          ai时: latency,
          感知时: perceiveMs,
          建时: scriptMs,
          ret: retTokens,
          段: segments.length,
          台词: talkCount,
          情绪: segments.map(s => s.emotion || '-').join(',') || '无',
          说话人: segments.map(s => s.speakerName || '-').join(',') || '无',
          响应头: String(rawText || '').replace(/\s+/g, ' ').slice(0, 120),
          回落: '否'
        });
        _probe(
          `息=${breathIndex} prompt≈${effectivePromptTokens} ret≈${retTokens} 耗时=${latency}ms 回落=否`
          + ` 字数=${finalText.length} 上限=${MOVEFLOW_AI.MAX_CHARS}`
          + ` 段=${segments.length} 台词=${talkCount}`
          + ` ${chainLine}`
          + ` ${tempTag}`
          + ` 重试=${attempt} 路线=${routeText} 档=${String(saveId || '').slice(-8)} ${turnTag}`
          + ` 上下文=${_contextSummary(sceneCtx, residualQi)}`
        );
        _probeCostAndContext({ aiCallCount, aiFailCount, sceneCtx, saveId });
        // ★C1 契约：`{text, segments}`（`text` 仍给 = 各段拼起来，兼容旧消费方）
        return { text: finalText, segments };
      } catch (e) {
        aiFailCount += 1;
        // ★**绝不外抛**：AI 失败只值"这一息平淡"，不值"这颗珠白走"（施工令 §四-2）
        reason = `异常:${e && e.message ? String(e.message).slice(0, MOVEFLOW_AI.ERROR_TEXT_MAX_CHARS) : 'unknown'}`;
        Logger.warn(`[MovementNarrative] 第 ${breathIndex} 息 AI 叙事失败（${attempt + 1}/${attempts}）: ${reason}`);
        _recon('error', {
          ...reconBase,
          尝试: attempt + 1,
          链路: chainTag,
          原因: reason
        });
      }
    }

    _probe(
      `息=${breathIndex} prompt≈${effectivePromptTokens} ret≈0 耗时=${Date.now() - startedAt}ms 回落=${reason || '未知'}`
      // ★P3 驳回②：回落行的温度与成功行**同一格、同一写法**，这样"四行 grep 温度="
      //   就是一条可机检的验收判据，而不是靠人眼看措辞。
      + ` ${chainLine}`
      + ` ${tempTag}`
      + ` 重试=${Math.max(0, attempts - 1)} 路线=${routeText} 档=${String(saveId || '').slice(-8)} ${turnTag}`
      + ` 上下文=${_contextSummary(sceneCtx, residualQi)}`
    );
    _probeCostAndContext({ aiCallCount, aiFailCount, sceneCtx, saveId });
    return null;
  };
}

/** ★2c：本程成本两格（调用/失败降级）+ 消费针（出发/到达/同行是否真进 prompt） */
function _probeCostAndContext({ aiCallCount, aiFailCount, sceneCtx, saveId }) {
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe !== 'function') return;
    const tail = String(saveId || '').slice(-8);
    probe('movement-ai-cost', '调用=' + aiCallCount + ' 失败=' + aiFailCount + ' 档=' + tail);
    probe('movement-ai-context', '出发=' + ((sceneCtx && sceneCtx.fromName) ? '有' : '无')
      + ' 到达=' + ((sceneCtx && sceneCtx.toName) ? '有' : '无')
      + ' 同行=' + (Array.isArray(sceneCtx && sceneCtx.participants) ? sceneCtx.participants.length : 0)
      + ' 档=' + tail);
  } catch (_) { /* 埋点静默 */ }
}

/** probe 用的一格上下文摘要（★只报有/无，不把正文抄进日志） */
function _contextSummary(sceneCtx, residualQi) {
  if (!sceneCtx) return '无';
  const bits = [];
  bits.push(`景=${sceneCtx.fromDesc || sceneCtx.toDesc ? '有' : '无'}`);
  bits.push(`天=${sceneCtx.weather ? '有' : '无'}`);
  bits.push(`人=${sceneCtx.participants && sceneCtx.participants.length ? sceneCtx.participants.length : 0}`);
  bits.push(`余气=${residualQi && Number.isFinite(Number(residualQi.tension)) ? Number(residualQi.tension).toFixed(2) : '-'}`);
  return bits.join('/');
}

/**
 * ★C2 侦察：perceive 产物的一行明细（每个同行者一组）。
 * 为什么是"有/无 + 条数"而不是内容：侦察 log 单行；内容在珠子里可查（日志不重复抄）。
 * 字段对应 `ScriptwriterAgent._buildScriptPrompt` 会渲染的段：
 *   moodHint（她方才的内心）/ thoughts（此刻·心意）/ selfBeads（她的记忆）/
 *   sceneBeads（此地旧事）/ qianlongRoad（她的来路）/ degraded（降级空层）。
 */
function _perceptionDetailText(perceptions) {
  const list = Array.isArray(perceptions) ? perceptions : [];
  if (!list.length) return '无';
  return list.map(p => {
    const per = (p && p.perception) || {};
    const bits = [
      `mood:${per.moodHint ? '有' : '无'}`,
      `thought:${per.thoughts ? '有' : '无'}`,
      `self:${(Array.isArray(per.selfBeads) ? per.selfBeads : []).length}`,
      `scene:${(Array.isArray(per.sceneBeads) ? per.sceneBeads : []).length}`,
      `road:${(Array.isArray(per.qianlongRoad) ? per.qianlongRoad : []).length}`,
      `降级:${per.degraded ? '是' : '否'}`
    ];
    const who = (p && (p.characterName || p.characterId)) || '?';
    return `${who}(${bits.join('/')})`;
  }).join('+');
}

/**
 * ★P2-A recon：同行者**姓名列表**（不是只计数——"和谁一起走"必须能一眼读到）。
 * 数据源 = 本息真跑过的同行感知（`perceptions`），与剧本师【角色感知】段同源。
 * 无同行 ⇒ `无`（诚实缺省，不硬造）。
 */
function _participantNamesText(perceptions) {
  const list = Array.isArray(perceptions) ? perceptions : [];
  const names = [...new Set(list
    .map(p => String((p && (p.characterName || p.characterId)) || '').trim())
    .filter(Boolean))];
  return names.length ? names.join('、') : '无';
}

/**
 * ★P2-A recon：强约束/收束段**注入位置**（`header/首块` 还是 `末块`）。
 * 判据 =「先看收束（P2-C 落 `[收束指令]` 后的真实强约束锚），否则看途中头（现状 header 置顶）」。
 * ★不用固定值：P2-C 把强约束移到末段后，同一格会自己从"首块(header)"变"末块"（锚有齿）。
 */
function _injectPositionText(prompt) {
  const text = String(prompt || '');
  const anchor = text.includes('[收束指令]')
    ? '[收束指令]'
    : (text.includes('【移动·途中】') ? '【移动·途中】' : '');
  if (!anchor) return '无';
  const idx = text.indexOf(anchor);
  // ≤1/4 长度 ⇒ 首块；≥3/4 ⇒ 末块；其余如实报"中段"（不硬凑两档）
  if (idx <= text.length * 0.25) return '首块(header)';
  if (idx >= text.length * 0.75) return '末块';
  return '中段';
}

/** 剧本师 prompt 的段标志（侦察用：证明"该渲染的段真的进了 prompt"） */
const PROMPT_SECTION_TAGS = Object.freeze([
  ['途中头', '【移动·途中】'],
  ['场景', '【场景】'],
  ['上一息', '【上一息结局】'],
  ['感知', '【角色感知】'],
  ['玩家', '【玩家】'],
  ['玩家输入', '【玩家输入】'],
  ['节拍', '【本场节拍】'],
  ['指令', '【导演指令】'],
  ['契约', '【输出格式契约】'],
  // ★P2-A（QIXI-20261021 · 行16）：三格证据面段标志（名称照 P1 锁位清单第 16 项）
  //   ★段文本此刻尚未生产（P2-C/D 才落）——先登记标志：一旦段落渲染，侦察行立刻可证"AI 看到了"。
  ['来路', '【同行来路】'],
  ['出发', '[出发]'],
  ['收束', '[收束指令]'],
  // ★P2-C（行4/Y-4）：靠近生成点的【途中锚】（导演链尾部的途中强约束块）
  ['途中锚', '【途中锚】']
]);

function _promptSectionsText(prompt) {
  const text = String(prompt || '');
  const hit = PROMPT_SECTION_TAGS
    .filter(([, tag]) => text.includes(tag))
    .map(([name]) => name);
  return hit.length ? hit.join('+') : '无';
}

/**
 * ★TD-20261019-MOVEFLOW-NARRATIVE P2（乙-1）· 第 4 参 `turn` 的**一行读数**（进 probe）。
 *
 * 做了什么：把 `turn` 压成 `推进=4/5 余=1 前文=3 可结束=是 输入=无` 这样一格。
 * 为什么只报结构不报内容：probe 是单行埋点，正文进日志会把 guanwai-probes.log 撑爆，
 *   而且正文已经在珠子里（可查）。这里要的是"**这一息是推进态还是旧一次性生成**"这类
 *   结构事实——改前的老路径 `turn` 恒 `undefined` ⇒ 显示 `推进=-`，
 *   ★于是"哪些日志来自新通道"在日志里**可 grep**（这是乙-1 上线后的第一道侦察面）。
 *
 * ★被放弃的方案：给 `turn` 加 `JSON.stringify` —— 它含 `history` 全文，
 *   一行日志可能上万字（本仓已有"日志被正文撑爆"的先例，见 field-test 的日志纪律）。
 */
function _turnSummary(turn) {
  if (!turn || typeof turn !== 'object') return '推进=-';
  const p = turn.progress || {};
  const bits = [`推进=${p.index ?? '-'}/${p.total ?? '-'}`];
  if (p.remaining !== undefined) bits.push(`余=${p.remaining}`);
  bits.push(`前文=${Array.isArray(turn.history) ? turn.history.length : 0}`);
  bits.push(`可结束=${turn.canEnd ? '是' : '否'}`);
  // ★乙-3 已接上：非空 ⇒ 显示玩家这一息说的话**字数**（不显示原话：probe 是单行日志，
  //   正文进日志会把 guanwai-probes.log 撑爆，且玩家原话已落 `metadata.playerInputTurn`）；
  //   空 ⇒ `输入=无`（"沉默=继续"：没有 [玩家] 段，AI 自己往下写）。
  const input = turn.playerInput == null ? '' : String(turn.playerInput);
  bits.push(`输入=${input ? input.length : '无'}`);
  return bits.join(' ');
}

/**
 * ★2b（TD-20261023-AISWITCH）· **门前移**：路由调用点先 await 本函数。
 * 返回契约与 `buildGenerateFn` **逐字不变**：`Function | null`（A5）。
 * 决策 = `aiCapabilityGate.resolveMovementAiEnabled`（preset 面 + kill；过渡开关默认 on；
 * 老 env 键兼容期仍认）。决策失败 ⇒ 保守关（模板兜底，不误开）。
 */
async function resolveGenerateFn(params = {}) {
  let enabled;
  // ★2b3（P3 B-3）：路由已先决策时**复用同一 decision**（不二次读库/不出现两次不一致）；
  //   仅无 `enabled` 入参的非路由调用方才自己决策（兼容面）。
  if (params.enabled !== undefined && params.enabled !== null) {
    enabled = !!params.enabled;
  } else {
    try {
      const Gate = require('./aiCapabilityGate');
      const r = await Gate.resolveMovementAiEnabled({ userId: params.userId });
      enabled = !!(r && r.enabled);
    } catch (_) { enabled = false; }
  }
  // ★经 module.exports 调用：路由层/锚按 spyOn(MovementNarrative,'buildGenerateFn') 桩掉时仍可拦截（契约测试面）
  return enabled ? module.exports.buildGenerateFn({ ...params, enabled: true }) : null;
}

module.exports = {
  // ── 对外两件 ──────────────────────────────────────────────────────────────
  buildGenerateFn,
  resolveGenerateFn,
  buildSceneContext,
  // ★C2 · 导演链路的 system 档（`dialogueService` 的 `systemPrompts.movement` 唯一来源）
  getDirectorSystemPrompt,
  // ── 常量与开关（★雷调参看这里；V7 锚也读它）───────────────────────────────
  MOVEFLOW_AI,
  PROBE_POINT,
  WEATHER_CODE_TEXT,
  // ── 内部件（供锚单测；★不承诺对外稳定）───────────────────────────────────
  _normalizePrompt,
  _normalizeResult,
  _normalizeNarrative,
  _capText,
  _estimateTokens,
  // ★C1 新增（供锚直接钉"可归属"这一层，不必每次都跑完整珠）
  _speakerTable,
  _splitNarrative,
  _primaryPart,
  // ★C2 内部件（供"每珠 1 次"锚与缓存清理）
  _clearPerceptionCache,
  _perceptionCacheSize,
  _buildPerceiveSceneLayer,
  NARRATION_SPEAKER,
  // ★P2-A（QIXI-20261021 · 行16）证据面：段标志表 + 解析器（供锚纯函数直测收束/来路/出发三格）
  PROMPT_SECTION_TAGS,
  _promptSectionsText,
  _participantNamesText,
  _injectPositionText,
  // ★★★测试注入缝：改 `_api._callModel` 即桩（照 `decisionJudge.js:495`）
  _api: api
};
