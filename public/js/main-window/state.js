/**
 * 主窗口 v9.2 状态管理
 * Phase 1：从原型极简状态扩展为工程级状态
 */

import { DEFAULT_ZOOM, DEFAULT_TYPEWRITER_SPEED } from './config.js?v=91';

export const state = {
    // 视图状态
    dialogueIndex: 0,
    // 多句对话队列：当后端一次返回多条对话且开启 ENABLE_MULTI_DIALOGUE_QUEUE 时缓存剩余条目
    dialogueQueue: [],
    // ★★C1.6（MASTER-20261019-MOVEFLOW-QMZ §8.5.3-①）：**移动辰珠自己的**待播段队列。
    //
    // 【做了什么】移动的一拍（`/open` / `advance` 的一次回包）可能带**多段**（一息 `parts[]`
    //   常是「旁白 + 台词」2~3 段）⇒ 摊平后逐条缓存在这里，由**对话珠的同一个推进器**
    //   `advanceDialogue()`「一次出一条」消费（不另写一套推进器）。
    //
    // 【为什么与 `dialogueQueue` **分开**（而不是共用一个队列）】
    //   迁移期口径：**"遗留对话队列原样留着，退出移动后能接着播"**——同一哲学见 C1.5 的
    //   `layerSnapshot`（进移动模式时把对话层那面"顶掉 + 还回"）。
    //   共用一个队列会有两个坏结果：
    //     ① 玩家聊到一半动身（对话队列还剩 1~2 条）⇒ 移动的推进器会把**上一段对白**取出来
    //        铺进"这一程"的正文（串台）；反过来退出移动后，玩家聊到一半的下一句**已经没了**。
    //     ② 谁清空谁、谁先谁后要再写一套判据（两股"同一个槽里的两种语义"必然互相清）。
    //   ⇒ ★只让推进器"**按模式取队列**"（`dialogue-service.js` 的 `advanceDialogue` 第一行），
    //     队列本身不合并。★被放弃的方案：单队列 + 模式闸（= 回到"拦死推进器"，C1.6 要拆的正是它）。
    //
    // 【谁写 / 谁读（写方两个，都在 movement-layer.js）】
    //   · 写：`enqueueNewMovementParts()`（回包摊平后入队）· `resetMovementDom()`（开/收层清空）
    //   · 读：`advanceDialogue()`（shift 一条 ⇒ `displayDialogueItem`）—— **点正文 / 空格 / →**
    //     三条翻页手势都经它（`interactions.js`），本队列因此**只被"翻页"消费**。
    //   ★★P4（2026-10-20 · 雷「继续按钮承载了两个功能」）：`submit()` **不再**读本队列判
    //     "还有没有下一段"——「继续」只剩"交出一息"一个功能（翻页归点正文/空格/→）。
    movementQueue: [],
    // P2.8.1：游境正文队列。与 dialogueQueue/movementQueue 隔离，统一由 advanceDialogue 逐条出队。
    realmQueue: [],
    // ★P2.5B：`#dialogue-layer` 当前承的是哪种**模式**。
    //   'dialogue' = 对话珠（默认）；'movement' = 移动辰珠；'realm' = 终态游境。
    //   ★唯一写方 = layer-mode.js 的 `setLayerMode()`（它同时写 DOM 的 data-mode）；
    //     movement-layer.js 只保留兼容包装，realm 由后端 active view 恢复，不靠本地快照。
    //     读方 = interactions.js / hud.js / dialogue-service.js 的模式闸（只读，不写）。
    //   ★与 `dialogueMode`（'scene'/'single'，那是"群像还是私聊"的语义）**无关**，别混用。
    layerMode: 'dialogue',
    zoomLevel: DEFAULT_ZOOM,
    activePanel: null,
    autoMode: false,
    autoTimer: null,

    // P1: 逐字显影状态
    typewriterSpeed: DEFAULT_TYPEWRITER_SPEED, // slow / medium / fast / instant
    typewriterSkip: false,        // 当前是否请求跳过
    typewriterActive: false,      // 是否正在逐字中

    // 用户 / 会话状态
    userId: null,
    token: null,
    isDev: false,

    // 游戏 / 存档状态
    gameId: null,
    saveId: null,
    // MULTI-DIALOGUE-P0: dialogueMode='scene' 表示场景群像对话；'single' 表示单角色私聊
    dialogueMode: 'scene',
    currentCharacterId: null,
    playerCharacterId: null,   // ★玩家自己的角色（档内 data.userCharacter.characterId）——端详的认出者
    // MULTI-DIALOGUE-P1: 当前场景所有在场角色（群像持久化/渲染用）
    currentParticipants: [],
    currentSceneId: null,
    currentTime: null,
    currentCelestial: null,

    // Phase 4 新增状态
    selectedCharacterId: null,    // 角色屏当前选中角色
    currentScene: null,           // 当前场景详情缓存
    experienceCache: [],          // 经历面板缓存
    currentCelestialData: null,   // 当前天象数据缓存

    // 舞台设置（菜单面板中的舞台机制配置）
    stageSettings: {
        layoutMode: 'auto',          // equal | weight | auto
        distanceScaler: 1.0,         // 人物间距系数
        zoomFactor: 1.0,             // 镜头推近系数（生产代码由 camera.js 负责宏观镜头，此处保留接口）
        autoThreshold: 5,            // 自动模式人数阈值
        autoSceneMood: 'none',       // none | confrontation | conflict | confession
        focusEnabled: true,          // 发言聚焦开关
        focusIntensity: 7,           // 聚焦强度 1-10
        animEnabled: true,           // 入场动画开关
        suppressAuraOnFocus: true,   // 聚焦时压制缘相光晕
        offsetX: 0,                  // 水平世界偏移
        offsetY: 0                   // 垂直世界偏移
    },

    // 界面设置（菜单面板：对话栏透明度 / 音频占位）
    uiSettings: {
        dialogueOpacity: 0.72,   // 0.2 ~ 1.0
        bgmEnabled: true,        // 开发中占位
        seEnabled: true,         // 开发中占位
        voiceEnabled: true,      // AIVOICE·角色档
        voiceNarratorEnabled: true, // AIVOICE·旁白档
        // QMZ-SCRIPTWRITER-20260729: 千目凝珠导演模式开关
        // auto = 场景模式且前端估计在场角色≥1时请求导演；on = 每轮请求；off = 主动标准兼容
        scriptwriterMode: 'auto'
    },
    // HISTORY-UX H1b：设置来源与最后确认值独立于本地 uiSettings；非 ready 一律临时 standard。
    scriptwriterModeStatus: 'loading',
    scriptwriterModeConfirmed: null,
    scriptwriterModeError: '',
    // 每轮独立实际链回执：pending/success/error/unknown；绝不用上一轮冒充本轮。
    dialogueChainTrace: null,

    // 数据缓存
    game: null,
    save: null,
    characters: [],
    characterCache: new Map(),   // id -> 完整角色数据，避免场景/心跳列表覆盖高清 CG
    settings: null,
    aiSettings: null,
    aiPresets: [],
    // ★2026-12-23 轻量版：最近一次主回答的真实 token 用量（来自后端回包 usage）；
    //   只用于设置面板提示，不参与任何业务判据。null = 还没有/旧后端未返回。
    lastAiUsage: null,
    dialogueHistory: [],
    dialogueHistoryMeta: {
        loaded: 0,       // 已加载的后端条目数（按后端回合计数）
        hasMore: true,   // 是否可能还有更多历史
        isLoading: false // 是否正在加载中
    },

    // ★★TD-20261212-DIALOGSEAL-P2A（F-1'）：「对话辰珠会话态」的**唯一出处**。
    //
    // 初始形状：`null`（无会话）或对象
    //   `{ phase: 'open'|'appending'|'sealed', roundCount: <已过息数>, maxRounds: <九息封顶> }`
    //     · phase='open'      = 开珠 / 刚起会话
    //     · phase='appending' = 展开中（每轮回包覆写 roundCount）
    //     · phase='sealed'    = **已被系统封珠**（九息封顶自动封 / 已封幂等）⇒ 封珠按钮隐藏、点击闸关闭
    //   ★★TD-20261212-DIALOGSEAL-P2B：phase 还允许 **'sealing'（封珠等待态）**——
    //     本轮封珠请求已发出且尚未回包 / 后端 `worldState.sealing` 标记在场 ⇒ 四类操作禁用
    //     （输入框 / 发送 / 封珠按钮 / 场景移动入口；传音面板与观测台只读**不禁**），
    //     HUD 显示「封珠中…」+ 已等毫秒，15s 只提示不解除锁。
    //     等待信息收在 `sealing:{startedAt,beadEntryId,sealAwaitMs}` 子格（**仍是这一格**，
    //     不新造开关）；判据唯一出处 = 本文件导出的 `isSealingLocked()`（纯函数）。
    //   ★后端 `/api/dialogue` 新契约在回包里加 `dialogue:{phase,roundCount,maxRounds,sealed}`；
    //     本格由 dialogue-service.js 归一写入（后端 `append`→此处 `appending`，`closed`→此处 `sealed`）。
    //
    // ★**唯一写点 = dialogue-service.js**（收 `/api/dialogue` 回包时写；封珠出口 `_afterSeal` 收敛为 sealed）。
    // ★禁止再建第二个"会话开关"变量（例如重复一个布尔量）：读方一律只读本格
    //   （hud.js 按钮显隐/息数、interactions.js 点击闸）——否则会出现第 N 份互相打架的判据。
    dialogueMeta: null,

    // P2-CB：末轮 AI 响应中提取的封珠辅助数据，供 closeDialogue 回传后端
    pendingDestination: null,
    monologues: [],

    // ★TD-20261212-DIALOGSEAL-P2B：请求在途（唯一写方 = dialogue-service.js 的 `setDialogueLoading`）。
    //   为什么单列一格：sealing 锁解除时**不能**把"请求在途"的禁用一起解掉（否则 30s HUD 刷新
    //   会把 loading 中 disabled 的输入框重新放行 ⇒ 重复提交）；`hud.js` 的禁用清单读它做组合。
    _dialogueLoading: false,

    // P2.5B：realm continue/enter/leave 在途锁（唯一写方 = realm-layer.js）；与对话在途锁分格。
    _realmLoading: false,

    // ★★DLGLOCK L-4（TD-20261214-DLGLOCK §一 · 推时锁）：**时间推进请求在途**（唯一写方 = time-control.js）。
    //   为什么单列一格：`hud.js` 的对话中锁要把时间轴三按钮**真禁用**，但"请求在途"的临时禁用由
    //   time-control 自己的收尾恢复；30s HUD 刷新若在途把按钮重新放行 ⇒ 可重复提交推进辰。
    //   与 `_dialogueLoading` 同纪律：一格在途标记，不冒充会话开关（会话态仍只有 dialogueMeta）。
    _timeAdvancing: false
};

/**
 * 批量更新状态（仅更新传入的键）
 */
export function setState(updates) {
    Object.assign(state, updates);
}

/**
 * ★★TD-20261212-DIALOGSEAL-P2B：sealing 锁判据（**唯一出处**·纯函数）。
 *
 * 口径：`state.dialogueMeta.phase === 'sealing'` = 封珠等待中 ⇒ 四类操作禁用。
 * ★不新造第二套开关（布尔量/第二格 state）：读方（hud.js 显隐与禁用、interactions.js 点击闸）
 *   一律只调本函数，否则会出现第 N 份互相打架的判据（P2A 立格时的同一条纪律）。
 *
 * @param {object|null} [meta] 缺省读 `state.dialogueMeta`
 * @returns {boolean}
 */
export function isSealingLocked(meta = state.dialogueMeta) {
    return !!(meta && meta.phase === 'sealing');
}

/**
 * ★★DLGLOCK L-3（`TD-20261214-DLGLOCK` §一 · 判据唯一）：**对话展开中**判据（纯函数·唯一出处）。
 *
 * 口径：`dialogueMeta.phase ∈ {'open','appending'}` = 对话珠**展开中**（INV-1 一辰一展开态）。
 *   · `'sealed'`（封珠墓碑）⇒ **不是**展开中（结束按钮隐藏、闸放开）；
 *   · `'sealing'`（封珠等待中）⇒ **不是**本判据（那是 `isSealingLocked()` 的领域；等待期禁止面
 *     已由 P2B 四禁 + 服务端 seal_pending 覆盖，本函数不越权重叠）；
 *   · `null`（无会话/刷新未恢复）⇒ false。
 *
 * ★为什么必须**单独一个纯函数**（而不是各处读 `phase`）：
 *   ① 读方有四个前端入口（时间轴三按钮/hud 禁用、time-control、panels、interactions 地图）
 *      ——散着写 `phase === 'open' || phase === 'appending'` 就是第 N 份互相漂移的判据；
 *   ② 与 `isSealingLocked()` 同文件同风格（P2B 立格纪律），可被前端静态锚 `new Function` 真跑。
 *
 * @param {object|null} [meta] 缺省读 `state.dialogueMeta`
 * @returns {boolean}
 */
export function isDialogueOpen(meta = state.dialogueMeta) {
    return !!(meta && (meta.phase === 'open' || meta.phase === 'appending'));
}

/**
 * ★★V-25 W-2（`TD-20261214-V25-INVITEFIX` · 令 §一 W-2）：**她已在邀你/已有去向意向** 判据（唯一出处）。
 *
 * 口径 = `state.pendingDestination.characterId` 非空（V-14 件7 回包合成的"她要去某处/她邀你"；
 *   与 W-1 前 `promptPlayerInviteBeforeSeal` 的既有跳过判据**逐字同源**，不新造第二份）。
 * 读方：hud.js（「邀她同行」显隐）· interactions.js（入口点击闸 + 选目的地前再兜一道）·
 *   promptPlayerInviteBeforeSeal（沿用）。
 * ★真正的裁决仍在后端 `dialogueBeadService` 的 `herInviteWins`（V-14 `inviteUsable` / `consumedBy`）；
 *   前端这条只是"她已邀你"的最佳努力，不冒充判据。
 *
 * @param {object|null} [pendingDestination] 缺省读 `state.pendingDestination`
 * @returns {boolean}
 */
export function hasHerInvitePending(pendingDestination = state.pendingDestination) {
    return !!(pendingDestination && pendingDestination.characterId);
}

/**
 * ★★TD-20261212-DIALOGSEAL-P2B：sealing 已等毫秒（纯函数）。
 *
 * 显示口径（施工令 §一 #3/#5）：优先用回包 `sealAwaitMs`（后端 P2-甲 B-3 additive），
 * 没有则用本地 `sealing.startedAt` 计时——刷新恢复时后端标记带 startedAt，也走这一条。
 *
 * @param {object|null} [meta] 缺省读 `state.dialogueMeta`
 * @param {number} [now] 当前毫秒（测试可注入）
 * @returns {number} 已等毫秒（非 sealing 态 = 0）
 */
export function sealingWaitedMs(meta = state.dialogueMeta, now = Date.now()) {
    if (!meta || meta.phase !== 'sealing') return 0;
    if (typeof meta.sealAwaitMs === 'number' && meta.sealAwaitMs >= 0) return meta.sealAwaitMs;
    const sealing = meta.sealing || {};
    if (typeof sealing.sealAwaitMs === 'number' && sealing.sealAwaitMs >= 0) return sealing.sealAwaitMs;
    const raw = sealing.startedAt;
    const started = raw instanceof Date ? raw.getTime()
        : (typeof raw === 'number' ? raw : Date.parse(String(raw || '')));
    if (!Number.isFinite(started)) return 0;
    return Math.max(0, now - started);
}
