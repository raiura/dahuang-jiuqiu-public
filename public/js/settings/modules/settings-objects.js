/**
 * Settings Objects Module — 应物编辑器（TD-20261108-YINGWU-Y5 原地重写·2026-11-08 小地道）
 * 大荒九丘 · 应物系统前端模块
 *
 * ── 本批（Y-5）改了什么（一句话）──────────────────────────────────────────
 *  把「挂着的死物」修活：左列表（搜索 + 已隐藏开关）+ 右详情六 tab
 *  （三定 / 六象 / 归属 / 显象 / 承载链 / 来历珠），沿用
 *  `settings.css`(.tabs/.tab-btn/.tab-content/.form-input/.form-textarea/.btn 等) +
 *  `settings-components.css`(.config-section*) +
 *  `object-editor.css`(五行盘/八卦盘/皇极九宫/六态进度/六爻卡) 三份成熟资产。
 *
 * ── 哲学约束（未变）─────────────────────────────────────────────────────
 *  - 应物不会说话，只占 reflect() 接口
 *  - 三定三不定：只定先天炁、皇极锚、象位势
 *  - 六态由 reflection 珠子密度驱动、凝练时统一推进 ⇒ **只读**
 *  - isVisible 默认 true，作者保留显象绝对控制权（系统不改）
 *  - 模板级（书的面）与档级（事件面）**分层共存**：本编辑器只编辑模板级，
 *    档内归属/六态通过既有写口（POST ownership / GET ownership-history）读写。
 *
 * ── 写死契约（红线·不许动）─────────────────────────────────────────────
 *  1. 本文件路径 `public/js/settings/modules/settings-objects.js`
 *     （`tests/settings-no-inline-events-dynamic.spec.js:48` 写死）
 *  2. `window.initObjectsPanel`（`settings-navigation.js:325` 调用）
 *  3. `window.ObjectsModule`（保留同一份导出·DEAD-10 双赋值已删）
 *  4. `settings.html:403` 静态按钮 `data-action="obCreateNew"`
 *  5. 选中应物时派发 `settings:rightPanel:selectObject`（监听者
 *     `settings/settings-right-panel.js:287` 与 `settings/settings-bottom-panel.js:225`）
 *
 * ── 本批（Y-5b）改了什么（一句话）────────────────────────────────────────
 *  让编辑面能「看档」：左栏加**存档选择器**（模板级 / 各玩家档）+ 刷新；六象/归属/显象
 *  按**详情口 `_instance`** 判档级；承载者/初始归属/产地锚/年代全部**选择器化**（保留手写兜底）。
 *  ★零数据模型变更（不扩 `initialOwnerType` 四值）、不碰公共件、零内联事件。
 *  ★「当前档」唯一真源仍是 `_obGetSaveId()`；切档时同步写三处公共状态
 *    （`window.currentSaveId` / `localStorage['galgame_current_save_id']` / `StateBridge`），
 *    不动 `settings-save.js`。
 *
 * ── 交互模型（BUG-01 病根修复）───────────────────────────────────────────
 *  ★**禁止**在 DOMContentLoaded 去绑 `#objectList` / `#objectEditor`——
 *    这两个元素由 `_obRenderContainer()` 才创建，早绑 100% 绑在 `null` 上（旧实现
 *    正是如此：`:1562/:1575` 取到 null，`if (el)` 静默跳过、全生命周期不重绑）。
 *  ⇒ 本实现：**document 级 data-action 委托**（只装一次）+ 每次 `_obRenderContainer()`
 *    之后调一次 `_obBindDelegation()`（幂等·双保险）。
 *  ⇒ 零内联事件（`tests/settings-no-inline-events*.spec.js` 两条硬约束）。
 */

// ============================================================================
// 一、常量表（复用既有资产·不新建独立体系）
// ============================================================================

/** 五行选项 — 用于先天炁单选 */
const OB_WUXING = ['金', '木', '水', '火', '土'];

/** 象位势选项 — 通用爻位（初/二/三/四/五/上）+ 自定义 */
const OB_SHI_OPTIONS = [
    { key: '初', label: '初', desc: '事物起始，潜藏未发' },
    { key: '二', label: '二', desc: '渐露头角，初有根基' },
    { key: '三', label: '三', desc: '行事之际，进退维谷' },
    { key: '四', label: '四', desc: '上位在望，或跃或惧' },
    { key: '五', label: '五', desc: '极盛之位，飞龙在天' },
    { key: '上', label: '上', desc: '事物极盛，或将转折' }
];

/** 六态映射 — 物命之流 */
const OB_SIX_STATES = [
    { index: 1, name: '源', narrative: '铸生/立生', desc: '何时何地、以何材、由何人诞生' },
    { index: 2, name: '缘', narrative: '初遇',    desc: '首次与主体结缘' },
    { index: 3, name: '用', narrative: '功用',    desc: '被使用、被执行、被承认的高峰期' },
    { index: 4, name: '转', narrative: '易手',    desc: '流转、损毁、重铸、规则修订' },
    { index: 5, name: '名', narrative: '显化',    desc: '成为传说、成为符号、成为禁忌' },
    { index: 6, name: '归', narrative: '归元',    desc: '炁散、遗忘、崩解、化为质料' }
];

/** 六态变更原因文案（与后端 `models/object.js` stateHistoryEntrySchema.reason enum 对齐）
 *  ★BUG-09：`creation` 由 create 路由写入（本批前后端对齐），此前后端写 observerUsed、
 *    前端文案表备 creation 却永不命中——三处口径互不相容。 */
const OB_STATE_REASONS = {
    creation: '铸生立成',
    observerUsed: '被观照使用',
    worldCatastrophe: '世界灾变',
    timeDecay: '时衰滑落'
};

/** 归属变更原因文案（与 `saveStateService.transferOwnership` 的 reason 取字对齐） */
const OB_OWNERSHIP_REASONS = {
    transfer: '转让', inherit: '继承', found: '发现',
    lost: '遗失', forge: '铸成', stolen: '被盗'
};

/** 初始归属四值（★不扩六值：场景承载/物承物只走 bearerHistory·令 §〇-5） */
const OB_OWNER_TYPES = [
    { key: 'unowned', label: '无主' },
    { key: 'character', label: '角色' },
    { key: 'player', label: '玩家' },
    { key: 'world', label: '世界' }
];

/** 承载者六值（照 `models/object.js:296` enum）
 *  ★语义 = **谁承载我**（bearer，不是「我承载谁」——Y-2/Y-3 已订正方向） */
const OB_BEARER_TYPES = [
    { key: 'character', label: '角色' },
    { key: 'playerCharacter', label: '玩家角色' },
    { key: 'faction', label: '势力' },
    { key: 'world', label: '世界' },
    { key: 'scene', label: '场景' },
    { key: 'object', label: '应物' }
];

/** 承载者候选数据源（Y-5b 件③·令 §〇-6 五类）
 *  ★value 口径（与 Y-3 分档同源）：object ⇒ `objectId`（不是 Mongo `_id`）·
 *    scene ⇒ `sceneId` · character/playerCharacter/faction ⇒ Mongo `_id` · world ⇒ 常量 `'world'`。
 *  ★候选**不替代**手写：选后仍落进同名的 text 输入框（escape hatch），未加载到候选时手写照旧可用。 */
const OB_BEARER_SOURCES = {
    character:       { kind: 'characters',     label: '世界角色（GET /characters?gameId）' },
    playerCharacter: { kind: 'userCharacters', label: '玩家角色（GET /api/user-characters·需登录）' },
    faction:         { kind: 'factions',       label: '势力（GET /api/factions?gameId）' },
    world:           { kind: 'constant',       value: 'world', label: '世界（常量 world）' },
    scene:           { kind: 'scenes',         label: '场景（GET /games/:id/scenes）' },
    object:          { kind: 'objects',        label: '应物（GET /objects?gameId）' }
};

/** 承载链 from/to 常用年代**示例口径**（自由串仍可手写·令 §〇-7 双模）
 *  ★这些是作者口的**叙事写法**，不是历法换算结果——写进 bearerHistory.from/to 原样落库。 */
const OB_ERA_HINT_EXAMPLES = ['第114会', '大荒历3220年', '开元之世', '立宗之时'];

/** 皇极锚点层级定义
 *  ★★TD-20261001-D8SWEEP：本表 = **层名镜像·非权威·与权威同步**（8 键 key→中文）。
 *    权威 = `backend/config/time-hierarchy.js` 的 `TIME_HIERARCHY.LAYER_NAMES` + `LAYER_ORDER`；
 *    设置面板是静态直服、浏览器不能 `require` 后端 ⇒ **只能镜像**。
 *  ★**漂移判据**（谁会发现）：权威加/改层 ⇒ 本表**不会自动暴露**；发现它的是**应物编辑表单**——
 *    下拉里少一层 ⇒ 该层锚点**填不进去**（可用层集合与后端 `LAYER_ORDER` 的差集即漂移量）。
 *    同族另 3 处镜像：`bead-editor.js` 内联 `dim()`（8 键）· `settings-time-space.js LAYER_CN`（5 键）·
 *    `qianlong-editor/drill.js SI`（4 键）。 */
const OB_HUANGJI_LEVELS = [
    { key: 'origin', label: '元', placeholder: '1' },
    { key: 'epoch',  label: '会', placeholder: '1' },
    { key: 'cycle',  label: '运', placeholder: '1' },
    { key: 'era',    label: '世', placeholder: '1' },
    { key: 'year',   label: '年', placeholder: '1' },
    { key: 'month',  label: '月', placeholder: '1' },
    { key: 'day',    label: '日', placeholder: '1' },
    { key: 'hour',   label: '辰', placeholder: '0' }
];

/** 详情六 tab（顺序即视觉顺序） */
const OB_TABS = [
    { key: 'sanding',   label: '三定',   icon: '◎' },
    { key: 'liuxiang',  label: '六象',   icon: '📜' },
    { key: 'ownership', label: '归属',   icon: '🏛️' },
    { key: 'visible',   label: '显象',   icon: '👁️' },
    { key: 'bearer',    label: '承载链', icon: '🔗' },
    { key: 'bead',      label: '来历珠', icon: '🐉' }
];

/** 帮助文本 tooltip 内容 */
const OB_HELP_TEXTS = {
    element: '先天炁：应物的五行本质，决定其与场域的共振方式。由所选卦象自动推导，可手动覆盖。',
    hexagram: '本铸卦：应物的先天卦象，上卦为外在表现，下卦为内在本质。',
    huangji: '皇极锚：应物诞生的时空坐标（元会运世年月日辰），用于场域重卦中的时位计算。',
    potential: '象位势：应物当前所处的爻位，决定其在叙事中的能量状态。',
    sixYao: '六爻：应物在各爻位的叙事描述。选择本铸卦后自动生成爻位名称，作者填写叙事意象。',
    sixStates: '六态：应物的生命历程，由 AI 在叙事中自动感知并推进。作者无需手动管理。',
    isVisible: '显象：控制应物是否出现在场域重卦中。六态滑至"归"不影响此设置。',
    formType: '物态分类：决定应物是有形之物（灵剑、法器、丹药）还是无形之物（功法、称号、传承）。有形可被物理交互，无形只可领悟传授。',
    bearer: '承载链（bearerHistory）= 模板级「正史来历」，记的是**谁承载我**（bearer 语义），不是「我承载谁」。from/to 为年代自由串（「第114会」「大荒历3220年」），to 留空 = 至今仍承载。与档内易主史（ownershipHistory）分层共存、不重复。',
    bead: '来历珠：应物在 chronicle-v2 里的潜龙珠（ownerType=object）。本批只做入口跳转，不产珠（生成归 Y-4 事件流）。'
};

// ============================================================================
// 二、模块状态（唯一可变源；DOM 是渲染结果，不回读成第二真相源）
// ============================================================================

let obState = {
    gameId: '',
    saveId: '',              // 当前存档 ID（有则走档级读写：六象本档/归属）
    // ── Y-5b 件①：存档选择器（默认「模板级」= 不选档·令 §〇-4） ──
    savePickerReady: false,  // 切档器是否已初始化（首进面板置 true·之后保留作者已选档）
    saves: [],               // 存档列表（GET /games/:gameId/chronicle/saves·跨用户·无 gameTime）
    savesLoading: false,
    dirty: false,            // 表单是否有未保存修改（切档拦截用·不由 DOM 回读判定）
    // ── Y-5b 件③：候选缓存（懒加载·失败也缓存空数组，避免每次重试刷屏） ──
    candidateCache: { playerCharacter: null, faction: null },
    factions: [],            // 势力列表（候选 + 年代聚合共用·_obLoadEraSources 装载）
    // ── Y-5b 件③：常用年代来源（异步：本档当前时 / 世界起点） ──
    eraSources: { saveGameTime: null, worldStart: null },
    eraPresets: [],          // 本次渲染的「常用年代」选项 [{key,label,huangji}]
    reloadSeq: 0,            // 切档重载序号（连切时只让最后一次生效）
    objects: [],             // 列表（GET /objects·非 lean）
    scenes: [],              // 场景列表（下拉）
    characters: [],           // 角色列表（初始归属下拉）
    editingId: null,         // 当前编辑的 Mongo `_id`（详情口钥匙）
    current: null,           // 当前详情（GET /objects/:id 原样；含 `_instance`）
    activeTab: 'sanding',    // 当前 tab
    search: '',              // 搜索词（列表过滤）
    showHidden: false,       // 「已隐藏」开关（BUG-06）
    isLoading: false,
    // 表单数据（唯一可变源；保存时以 DOM 为准做一次采集）
    form: {
        name: '',
        element: '金',
        upperTrigram: '乾',
        lowerTrigram: '乾',
        huangji: { origin: 1, epoch: 1, cycle: 1, era: 1, year: 1, month: 1, day: 1, hour: 0 },
        potential: '初',
        potentialCustom: '',
        formType: 'tangible',
        defaultSceneId: '',
        currentSceneId: '',
        currentLocation: '',
        initialOwnerId: '',
        initialOwnerType: 'unowned',
        isVisible: true,
        hexagramTextOriginal: '',
        hexagramTextTranslation: ''
    },
    sixYao: [],              // 六爻（{position, narrative}）
    bearerHistory: [],       // 模板级承载链（{bearerType,bearerId,from,to,fromTime,toTime,sceneId,note}）
    fameScope: { kind: '', factionId: '' },   // ★Y-4c 物之名初始闻名域（空=未设·不落行）
    bearerCoords: {},        // ★Y-5e 编辑中坐标缓存（key=`row:side` → 八层坐标；保存时并入 bearerHistory）
    hexagramOptions: [],     // 64 卦选项（从后端加载·失败静默）
    elementOverride: false,
    // 委托是否已安装（幂等）
    delegationBound: false
};

// ============================================================================
// 三、读/写口（API 封装）——★不 lean（lean 会让 element/hexagram 变空·令 §〇-7）
// ============================================================================

const ObjectAPI = {
    /** 列表：GET /objects?gameId[&saveId]（非 lean·每条合并 `_instance` fallback） */
    async list() {
        const params = { gameId: _obGetGameId() };
        const saveId = _obGetSaveId();
        if (saveId) params.saveId = saveId;
        return window.API.get('/objects', params);
    },
    /** 详情：GET /objects/:id?gameId[&saveId] —— ★参数是 Mongo `_id`（不是 objectId） */
    async detail(id) {
        const params = { gameId: _obGetGameId() };
        const saveId = _obGetSaveId();
        if (saveId) params.saveId = saveId;
        return window.API.get(`/objects/${encodeURIComponent(id)}`, params);
    },
    /** 新建：POST /objects（八层 birthTime + bearerHistory） */
    async create(data) {
        return window.API.post('/objects', { ...data, gameId: _obGetGameId() });
    },
    /** 更新：PUT /objects/:id（白名单含 bearerHistory·congenital 逐字段兜底） */
    async update(id, data) {
        return window.API.put(`/objects/${encodeURIComponent(id)}`, { ...data, gameId: _obGetGameId() });
    },
    /** 软删：DELETE /objects/:id?gameId（后端置 isVisible=false，不物理删） */
    async remove(id) {
        const gameId = _obGetGameId();
        return window.API.delete(`/objects/${encodeURIComponent(id)}?gameId=${encodeURIComponent(gameId)}`);
    },
    /** 六态历史：GET /objects/:id/state-history ⇒ `{data:{currentState,history}}` */
    async stateHistory(id) {
        return window.API.get(`/objects/${encodeURIComponent(id)}/state-history`, { gameId: _obGetGameId() });
    },
    /** 易主史：GET /objects/:id/ownership-history?gameId&saveId ⇒ `data: []` */
    async ownershipHistory(id) {
        const saveId = _obGetSaveId();
        const gameId = _obGetGameId();
        if (!saveId) return { success: false, message: '未绑定存档' };
        return window.API.get(`/objects/${encodeURIComponent(id)}/ownership-history`, { gameId, saveId });
    },
    /** 变更归属：POST /objects/:id/ownership */
    async changeOwnership(id, target, reason) {
        const saveId = _obGetSaveId();
        const gameId = _obGetGameId();
        if (!saveId) return { success: false, message: '未绑定存档' };
        return window.API.post(`/objects/${encodeURIComponent(id)}/ownership`, { saveId, gameId, target, reason });
    },
    /** 场景列表 */
    async scenes(gameId) {
        return window.API.get(`/games/${encodeURIComponent(gameId)}/scenes`);
    },
    /** 角色列表 */
    async characters(gameId) {
        return window.API.get('/characters', { gameId });
    },
    /** 64 卦选项（复用角色系统端点·失败静默） */
    async hexagramOptions() {
        return window.API.get('/characters/hexagram/options');
    },
    // ─── Y-5b 新增读口（全部只读·零写口新增） ─────────────────────────────

    /** 存档列表：GET /games/:gameId/chronicle/saves（optionalAuth·**跨用户**）
     *  ★返回 `_id/name/description/isPinned/isAutoSave/stats/createdAt/updatedAt/data.playerName`
     *    ——**无 gameTime**（本档当前时另走 `userSave()`·见 `_obLoadEraSources`）。 */
    async saves(gameId) {
        return window.API.get(`/games/${encodeURIComponent(gameId)}/chronicle/saves`);
    },
    /** 存档详情：GET /user/saves/:id（★只回**本人**档 ⇒ 他人档 404·供「本档当前时」·失败即缺席） */
    async userSave(saveId) {
        return window.API.get(`/user/saves/${encodeURIComponent(saveId)}`);
    },
    /** 历法：GET /games/:gameId/calendar（世界起点 = startTime + anchorTime） */
    async calendar(gameId) {
        return window.API.get(`/games/${encodeURIComponent(gameId)}/calendar`);
    },
    /** 玩家角色：GET /user-characters（verifyToken·承载者候选） */
    async userCharacters() {
        return window.API.get('/user-characters');
    },
    /** 势力列表：GET /factions?gameId（承载者候选 + 年代聚合） */
    async factions(gameId) {
        return window.API.get('/factions', { gameId });
    }
};

// ============================================================================
// 四、纯函数（推导 / 格式化 / 转义）
// ============================================================================

/** HTML 转义（属性值同样安全：引号一并转） */
function _obEsc(text) {
    return String(text === undefined || text === null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** 获取当前 gameId（window 权威 → URL 兜底） */
function _obGetGameId() {
    if (window.gameId) return window.gameId;
    const params = new URLSearchParams(window.location.search);
    return params.get('id') || params.get('gameId') || '';
}

/** 获取当前 saveId（**唯一读口**）
 *  ★Y-5b 件①：切档器就绪后，**模块自持的 `obState.saveId` 是唯一真源**（令 §〇-2）——
 *    否则「选了模板级」会被 `window.currentSaveId`/URL 里的旧档拽回去，出现
 *    「界面标模板、请求带 saveId」的双口径。未就绪（首进面板前）仍照旧回退。
 *  ★切档时的三处同步写在 `_obSyncSaveId()`，本函数**只读不写**。 */
function _obGetSaveId() {
    if (obState.savePickerReady) return obState.saveId || '';
    if (window.currentSaveId) return window.currentSaveId;
    const params = new URLSearchParams(window.location.search);
    return params.get('saveId') || '';
}

/** 切档同步：把选中的档写进三处公共状态（令 §〇-2·★不动 settings-save.js）
 *  ★P0 裁（2026-11-08·防越面副作用）：`''` = 模板级（全档共享）⇒ **只改本模块真源 `obState.saveId`**，
 *    **不清** `window.currentSaveId` / `localStorage` / `StateBridge`——这些是势力/时空等面板共享的键，
 *    编辑面切"模板级"不该把别处的当前档抹掉（只写不清·回切具体档时再同步）。 */
function _obSyncSaveId(saveId) {
    const v = saveId || '';
    obState.saveId = v;
    if (!v) return;   // 模板级：本模块真源已改，共享键保留原值（不被本面改写）
    window.currentSaveId = v;
    try {
        localStorage.setItem('galgame_current_save_id', v);
    } catch (err) {
        console.warn('[Objects] 写 localStorage 存档键失败:', err.message);
    }
    try {
        if (window.StateBridge && typeof window.StateBridge.setCurrentSaveId === 'function') {
            window.StateBridge.setCurrentSaveId(v);   // 内部会再写 localStorage + 派 saveIdChanged
        }
    } catch (err) {
        console.warn('[Objects] StateBridge 同步失败:', err.message);
    }
}

/** 当前登录用户 `_id`（初始归属 player 支的单值候选·令 §〇-5「player=本档玩家 userId」） */
function _obGetCurrentUserId() {
    if (window.currentUser && window.currentUser._id) return String(window.currentUser._id);
    try {
        const raw = localStorage.getItem('galgame_user');
        if (!raw) return '';
        const u = JSON.parse(raw);
        return String(u?._id || u?.id || '');
    } catch (err) {
        return '';
    }
}

/** 当前档徽标文案：模板级 ⇒ 「模板」；选档 ⇒ 档名（档名缺则「档」）*/
function _obSaveBadgeText() {
    if (!obState.saveId) return '模板';
    const hit = (obState.saves || []).find(s => String(s._id) === String(obState.saveId));
    return (hit && hit.name) ? hit.name : '档';
}

/** 存档下拉的一行文案：`档名 · 更新于 <date> · <playerName>`（令 §〇-1） */
function _obFormatSaveOption(save) {
    const name = save.name || `存档 ${String(save._id || '').slice(0, 8)}`;
    const d = save.updatedAt ? new Date(save.updatedAt) : null;
    const when = (d && !isNaN(d.getTime())) ? d.toLocaleString('zh-CN') : '未知';
    const player = save.data?.playerName || '—';
    return `${name} · 更新于 ${when} · ${player}`;
}


/** 八卦数据（统一来自 `public/js/core/trigram-core.js`·不另造） */
function _obTrigramBase() {
    return (window.TrigramCore && window.TrigramCore.TRIGRAM_BASE) || [];
}
function _obTrigramYaoStruct() {
    return (window.TrigramCore && window.TrigramCore.TRIGRAM_YAO_STRUCTURE) || {};
}
function _obGetWuxing(name) {
    const t = _obTrigramBase().find(x => x.name === name);
    return t ? (t.wuxing || '') : '';
}

/** 根据上下卦推导六爻名称（position 由卦决定·narrative 归作者）
 *  权威三爻结构 = `TrigramCore.TRIGRAM_YAO_STRUCTURE`；`TrigramCore.deriveDefaultSixYao` 若可用则直取。 */
function deriveObjectSixYao(upperTrigram, lowerTrigram) {
    const core = window.TrigramCore;
    if (core && typeof core.deriveDefaultSixYao === 'function') {
        return core.deriveDefaultSixYao(upperTrigram, lowerTrigram)
            .map(y => ({ position: y.position, narrative: '' }));
    }
    const upper = _obTrigramYaoStruct()[upperTrigram] || [1, 1, 1];
    const lower = _obTrigramYaoStruct()[lowerTrigram] || [1, 1, 1];
    const pattern = [lower[0], lower[1], lower[2], upper[0], upper[1], upper[2]];
    const posNames = ['初', '二', '三', '四', '五', '上'];
    return pattern.map((isYang, i) => {
        const prefix = posNames[i];
        const suffix = isYang ? '九' : '六';
        const position = (prefix === '初' || prefix === '上') ? prefix + suffix : suffix + prefix;
        return { position, narrative: '' };
    });
}

/** 在已加载的 64 卦选项里找匹配项（卦辞/序号/邵雍方位） */
function _obFindHexagramOption(upperTrigram, lowerTrigram) {
    if (!Array.isArray(obState.hexagramOptions) || obState.hexagramOptions.length === 0) return null;
    return obState.hexagramOptions.find(opt =>
        opt.upperTrigram === upperTrigram && opt.lowerTrigram === lowerTrigram
    ) || null;
}

/** 六态信息 */
function _obGetStateInfo(index) {
    return OB_SIX_STATES.find(s => s.index === index) || OB_SIX_STATES[0];
}

/** 六态显示文本 */
function _obFormatState(index) {
    const s = _obGetStateInfo(index);
    return `${s.name}（${s.index}/6）— ${s.narrative}`;
}

/** 承载者类型中文名 */
function _obBearerLabel(type) {
    const t = OB_BEARER_TYPES.find(x => x.key === type);
    return t ? t.label : (type || '未定');
}


/** 归属类型中文名 */
function _obOwnerTypeLabel(type) {
    const t = OB_OWNER_TYPES.find(x => x.key === type);
    return t ? t.label : (type || '无主');
}

// ─── Y-5d 件①：归属/承载者的「名称主显·ID 副显」 ──────────────────────
//  ★只读 `obState.characters`（已由 `GET /characters?gameId` 装载）；零新 API、零后端。
//    角色档里 `characterId` 与 Mongo `_id` 同值，但两套写口历史上混用过（归属写 characterId、
//    承载候选写 _id）⇒ 索引两键都收；取不到名**不臆造**（见 `_obOwnerNameInfo` 的诚实降级）。

/** 角色 id → name 索引（`characterId` / `_id` 双键） */
/** ★Y-4d #8：实体名称索引（角色 + 应物 + 场景 + 势力）——承载链/归属不再只解析角色名 */
function _obEntityNameIndex() {
    const maps = { character: new Map(), object: new Map(), scene: new Map(), faction: new Map() };
    (obState.characters || []).forEach(c => {
        const name = String((c && c.name) || '').trim();
        if (!name) return;
        [c.characterId, c._id].forEach(raw => { const id = String(raw || '').trim(); if (id) maps.character.set(id, name); });
    });
    (obState.objects || []).forEach(o => {
        const name = String((o && o.name) || '').trim();
        if (!name) return;
        [o.objectId, o._id].forEach(raw => { const id = String(raw || '').trim(); if (id) maps.object.set(id, name); });
    });
    (obState.scenes || []).forEach(sc => {
        const name = String((sc && (sc.sceneName || sc.name)) || '').trim();
        if (!name) return;
        [sc.sceneId, sc._id].forEach(raw => { const id = String(raw || '').trim(); if (id) maps.scene.set(id, name); });
    });
    (obState.factions || []).forEach(fct => {
        const name = String((fct && fct.name) || '').trim();
        if (!name) return;
        [fct.factionId, fct._id].forEach(raw => { const id = String(raw || '').trim(); if (id) maps.faction.set(id, name); });
    });
    return maps;
}

/** 兼容旧名（角色表） */
function _obCharacterNameIndex() {
    return _obEntityNameIndex().character;
}

/** 归属/承载者解析：`{ id, name, resolved }`
 *  · 角色在列表里 ⇒ `{name, resolved:true}`
 *  · playerCharacter / player 无列表 ⇒ `本档玩家（id 末6位）`
 *  · character 取不到名 ⇒ `未知角色（id）`
 *  · 其它类型（world/faction/scene/object）⇒ `name:''`（由调用处显示原 id，不冒充角色） */
function _obOwnerNameInfo(ownerType, ownerId) {
    const id = String(ownerId || '').trim();
    if (!id) return { id: '', name: '', resolved: false };
    const maps = _obEntityNameIndex();
    const hit = maps[ownerType] && maps[ownerType].get(id);
    if (hit) return { id, name: hit, resolved: true };
    if (ownerType === 'playerCharacter' || ownerType === 'player') {
        return { id, name: `本档玩家（${id.slice(-6)}）`, resolved: false };
    }
    if (ownerType === 'character') return { id, name: `未知角色（${id}）`, resolved: false };
    if (ownerType === 'object') return { id, name: `未知应物（${id}）`, resolved: false };
    if (ownerType === 'scene') return { id, name: `未知场景（${id}）`, resolved: false };
    if (ownerType === 'faction') return { id, name: `未知势力（${id}）`, resolved: false };
    if (ownerType === 'world') return { id, name: '天下', resolved: true };
    return { id, name: '', resolved: false };
}

/** 时间格式化（坏值不抛） */
function _obFormatTime(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString('zh-CN');
}

/** 从任意「时间形」对象里抽八层（元会运世年月日辰·缺层补缺省）——Y-5b 件③
 *  ★只认**显式存在的键**：一个键都没有 ⇒ 返回 null（诚实：不把 `{}` 当「元1会1…」）。
 *  来源形状（P1 实读）：应物 `birthTime` · 角色 `mingPan.birthTime` · 势力 `foundingTime` ·
 *  场景 `birthTime`（多为 null）· 历法 `startTime` · 档 `data.worldState.gameTime`。 */
function _obExtractHuangji(src) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
    const keys = OB_HUANGJI_LEVELS.map(lv => lv.key);
    if (!keys.some(k => src[k] !== undefined && src[k] !== null && src[k] !== '')) return null;
    const out = {};
    OB_HUANGJI_LEVELS.forEach(lv => {
        const raw = src[lv.key];
        const n = Number(raw);
        const fallback = lv.key === 'hour' ? 0 : 1;
        out[lv.key] = Number.isFinite(n) ? n : fallback;
    });
    return out;
}

/** 八层紧凑文案：`元1·会1·运1·世1 · 年3220·月3·日12·辰7` */
function _obHuangjiLabel(h) {
    if (!h) return '—';
    const lv = (k) => Number(h[k] ?? (k === 'hour' ? 0 : 1));
    return `元${lv('origin')}·会${lv('epoch')}·运${lv('cycle')}·世${lv('era')}`
        + ` · 年${lv('year')}·月${lv('month')}·日${lv('day')}·辰${lv('hour')}`;
}

/** 游戏时刻文案（承载链 from/to 下拉用）：`大荒历 1年3月5日 10辰` */
function _obGameTimeText(t) {
    if (!t || typeof t !== 'object') return '';
    const y = t.year ?? 1, m = t.month ?? 1, d = t.day ?? 1, hh = t.hour ?? 0;
    return `大荒历 ${y}年${m}月${d}日 ${hh}辰`;
}


/** 将场景列表递归扁平化为 option（复用 `SceneRenderer.getChildren` 模式）
 *  GW-013：parentRef 优先（层级权威），parentPath 兜底（派生缓存） */
function _obFlattenScenes(scenes, parentId, depth = 0) {
    const result = [];
    const children = scenes.filter(s => {
        const sPid = s.parentRef ?? s.parentPath ?? '';
        if (!parentId) {
            return (!sPid && s.sceneId) || !s.sceneId?.includes('/');
        }
        return sPid === parentId || s.sceneId?.startsWith(parentId + '/');
    });
    const seen = new Set();
    const unique = children.filter(s => {
        if (seen.has(s.sceneId)) return false;
        seen.add(s.sceneId);
        return true;
    }).sort((a, b) => (a.sceneId || '').localeCompare(b.sceneId || ''));

    unique.forEach(s => {
        const indent = '\u00A0\u00A0'.repeat(depth);
        const icon = s.sceneId?.includes('/') ? '📂' : '🌍';
        result.push({
            value: s.sceneId || '',
            label: `${indent}${icon} ${s.sceneName || s.sceneId || '未命名'}`
        });
        if (depth < 8) {
            result.push(..._obFlattenScenes(
                scenes.filter(sc => sc.sceneId !== s.sceneId),
                s.sceneId,
                depth + 1
            ));
        }
    });
    return result;
}

/** 场景下拉 options（去重·空值排除） */
function _obBuildSceneOptions(selected) {
    if (!Array.isArray(obState.scenes) || obState.scenes.length === 0) {
        return '<option value="">-- 场景未加载 --</option>';
    }
    const flat = _obFlattenScenes(obState.scenes, '', 0);
    const seen = new Set();
    return flat.filter(s => {
        if (seen.has(s.value) || !s.value) return false;
        seen.add(s.value);
        return true;
    }).map(s =>
        `<option value="${_obEsc(s.value)}"${s.value === selected ? ' selected' : ''}>${_obEsc(s.label)}</option>`
    ).join('');
}

/** 角色下拉 options */
function _obBuildCharacterOptions(selected) {
    if (!Array.isArray(obState.characters) || obState.characters.length === 0) {
        return '<option value="">-- 无可用角色 --</option>';
    }
    return obState.characters.map(c => {
        const id = String(c._id || '');
        return `<option value="${_obEsc(id)}"${id === selected ? ' selected' : ''}>${_obEsc(c.name || '未命名')}</option>`;
    }).join('');
}

/** 同步 select 值（选项异步加载时补一个临时 option） */
function _obSyncSelectValue(selectId, value) {
    const sel = document.getElementById(selectId);
    if (!sel) return;
    sel.value = value || '';
    if (value && sel.value !== value) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = value;
        opt.selected = true;
        sel.appendChild(opt);
    }
}

// ============================================================================
// 五、渲染（容器 / 列表 / 详情六 tab）
// ============================================================================

/**
 * 初始化应物编辑器
 * 由 `settings-navigation.js:325` 在切到「应物」页时调用（每次切页都会调用 ⇒ 可重入）。
 */
async function initObjectsPanel() {
    obState.gameId = _obGetGameId();

    // ★Y-5b 件①：切档器**首进面板默认「模板级」**（令 §〇-4·保证既有 spec 的「模板」锚成立）；
    //   之后切页回来沿用作者已选档（不重置）。★判定先于 `_obGetSaveId()` 读取。
    if (!obState.savePickerReady) {
        obState.savePickerReady = true;
        obState.saveId = '';
    }

    // ★双保险之一：委托在 init 即装（document 级·与容器是否存在无关）
    _obBindDelegation();

    const container = document.getElementById('objectsPanelContainer');
    if (!container) return;
    if (!obState.gameId) {
        _obRenderNoGameState();
        return;
    }

    // 渲染基础结构（元素此刻才存在 ⇒ 之后不再"早绑"）
    _obRenderContainer();
    _obRenderPlaceholder();

    try {
        obState.isLoading = true;
        _obShowLoading(true);

        const [objResult, sceneResult, charResult] = await Promise.all([
            ObjectAPI.list().catch(err => {
                console.warn('[Objects] 加载应物列表失败:', err.message);
                return { success: false, data: [] };
            }),
            ObjectAPI.scenes(obState.gameId).catch(err => {
                console.warn('[Objects] 加载场景列表失败:', err.message);
                return { success: false, data: [] };
            }),
            ObjectAPI.characters(obState.gameId).catch(err => {
                console.warn('[Objects] 加载角色列表失败:', err.message);
                return { success: false, data: [] };
            }),
            _obLoadHexagramOptions()
        ]);

        obState.objects = (objResult.success ? objResult.data : []) || [];
        obState.scenes = (sceneResult.success ? sceneResult.data : []) || [];
        obState.characters = (charResult.success ? charResult.data : []) || [];

        _obRenderObjectList();

        // 切页回来时保留上一次选中的应物（仍在列表里才恢复）
        if (obState.editingId && obState.objects.some(o => o._id === obState.editingId)) {
            await obSelectObject(obState.editingId);
        } else {
            obState.editingId = null;
            obState.current = null;
            _obRenderPlaceholder();
        }

        // ★Y-5b 件①：存档列表（切档器选项）+ 件③：年代的异步来源（本档当前时/世界起点）
        await _obLoadSaves();
        if (obState.editingId) _obRenderEraPreset();
        await _obLoadEraSources();
        _obMarkSaveLoaded();
    } catch (err) {
        console.error('[Objects] 初始化失败:', err);
        _obToast('应物面板加载失败', 'error');
    } finally {
        obState.isLoading = false;
        _obShowLoading(false);
    }
}

/** 无游戏状态 */
function _obRenderNoGameState() {
    const container = document.getElementById('objectsPanelContainer');
    if (!container) return;
    container.innerHTML = `
        <div class="empty-state">
            <div class="empty-icon">🎮</div>
            <p>请先选择一个游戏</p>
            <p class="ob-empty-hint">应物数据绑定到具体游戏世界</p>
        </div>
    `;
}

/** 渲染主容器（左列表 280px + 右详情） */
function _obRenderContainer() {
    const container = document.getElementById('objectsPanelContainer');
    if (!container) return;

    container.innerHTML = `
        <div class="object-layout">
            <!-- 左侧：应物列表 -->
            <div class="object-sidebar">
                <div class="object-sidebar-header">
                    <h3>📦 应物列表</h3>
                    <button type="button" class="btn btn-sm btn-success" data-action="obCreateNew">+ 新建</button>
                </div>
                <div class="ob-sidebar-tools">
                    <!-- ★Y-5b 件①：存档选择器（模板级 + 各玩家档） -->
                    <div class="ob-save-picker-row">
                        <label class="ob-save-picker-label" for="obSavePicker">存档视图</label>
                        <select class="form-input ob-save-picker" id="obSavePicker">
                            ${_obSavePickerOptionsHtml()}
                        </select>
                        <button type="button" class="btn btn-sm btn-secondary ob-save-refresh"
                                data-action="obRefreshSaves" title="重新拉取存档列表（GET /chronicle/saves）">🔄</button>
                    </div>
                    <div class="ob-save-picker-hint" id="obSavePickerHint">${_obSavePickerHintHtml()}</div>
                    <input type="search" class="form-input ob-search-input" id="obSearchInput"
                           data-action="obSearch" value="${_obEsc(obState.search)}"
                           placeholder="搜名称 / 卦象 / 先天炁" autocomplete="off">
                    <label class="ob-hidden-toggle" title="被软删（isVisible=false）的应物默认不显示">
                        <input type="checkbox" id="obShowHidden" data-action="obToggleHidden"
                               ${obState.showHidden ? 'checked' : ''}>
                        <span>显示已隐藏</span>
                    </label>
                </div>
                <div id="objectList" class="object-list"></div>
                <div class="ob-sidebar-count" id="obListCount"></div>
            </div>
            <!-- 右侧：详情编辑器 -->
            <div class="object-editor" id="objectEditor"></div>
        </div>
    `;

    // ★双保险之二：容器刚渲染完再装一次（幂等·_obBindDelegation 内部有 flag）
    _obBindDelegation();
}

/** 渲染「请选择应物」占位 */
function _obRenderPlaceholder() {
    const editorEl = document.getElementById('objectEditor');
    if (!editorEl) return;
    editorEl.innerHTML = `
        <div class="object-editor-placeholder">
            <div>📦</div>
            <p>从左侧选择一个应物进行编辑</p>
            <p class="ob-empty-hint">或点击「+ 新建」创建一个应物</p>
        </div>
    `;
}

// ─── Y-5b 件①：存档选择器（左栏工具条） ────────────────────────────────

/** 存档下拉 options：`模板级（全档共享）` + 各档（令 §一） */
function _obSavePickerOptionsHtml() {
    const opts = [`<option value=""${obState.saveId ? '' : ' selected'}>模板级（全档共享）</option>`];
    (obState.saves || []).forEach(save => {
        const v = String(save._id || '');
        if (!v) return;
        opts.push(`<option value="${_obEsc(v)}"${v === String(obState.saveId) ? ' selected' : ''}>`
            + `${_obEsc(_obFormatSaveOption(save))}</option>`);
    });
    if (obState.savesLoading) opts.push('<option value="" disabled>（存档列表加载中…）</option>');
    return opts.join('');
}

/** 选择器下方一行诚实提示：默认模板级 / 本档无实例会回退模板（令 §〇-4） */
function _obSavePickerHintHtml() {
    const n = (obState.saves || []).length;
    if (!n) return '未读到存档（点 🔄 重试）·当前为模板级';
    if (!obState.saveId) return `模板级：六象/归属显示书的模板面（${n} 个档可选）`;
    return `本档视图：六象/归属/显象读该档实例（无实例则诚实标注「无实例」）`;
}

/** 选择器选中态与提示同步（不重渲染整个容器）
 *  ★顺带刷所有 `.ob-save-badge`（列表项 + 详情头部）——档名在 `_obLoadSaves` 之后才拿得到，
 *    否则会先渲染成「档」再不动（静默不一致）。 */
function _obRenderSavePicker() {
    const sel = document.getElementById('obSavePicker');
    if (sel) {
        sel.innerHTML = _obSavePickerOptionsHtml();
        sel.value = obState.saveId || '';
    }
    const hint = document.getElementById('obSavePickerHint');
    if (hint) hint.textContent = _obSavePickerHintHtml();
    document.querySelectorAll('.ob-save-badge').forEach(el => {
        el.textContent = _obSaveBadgeText();
        el.classList.toggle('is-save', !!obState.saveId);
        el.classList.toggle('is-template', !obState.saveId);
    });
}

/** 拉存档列表（GET /games/:gameId/chronicle/saves·optionalAuth·跨用户） */
async function _obLoadSaves() {
    obState.savesLoading = true;
    _obRenderSavePicker();
    try {
        const r = await ObjectAPI.saves(obState.gameId);
        obState.saves = (r && r.success && Array.isArray(r.data)) ? r.data : [];
    } catch (err) {
        console.warn('[Objects] 存档列表加载失败:', err.message);
        obState.saves = [];
    } finally {
        obState.savesLoading = false;
        _obRenderSavePicker();
    }
}

/** 列表过滤（搜索 + 已隐藏开关） */
function _obFilteredObjects() {
    const term = (obState.search || '').trim().toLowerCase();
    return obState.objects.filter(obj => {
        if (!obState.showHidden && obj.isVisible === false) return false;
        if (!term) return true;
        const hexRaw = obj.congenital?.hexagram;
        const hex = (hexRaw && typeof hexRaw === 'object')
            ? (hexRaw.name || hexRaw.symbol || '')
            : (hexRaw || '');
        const hay = [
            obj.name || '',
            obj.objectId || '',
            hex,
            obj.congenital?.element || '',
            obj.congenital?.formType === 'intangible' ? '无形' : '有形'
        ].join(' ').toLowerCase();
        return hay.includes(term);
    });
}

/** 渲染列表 */
function _obRenderObjectList() {
    const listEl = document.getElementById('objectList');
    if (!listEl) return;

    const filtered = _obFilteredObjects();
    const hiddenCount = obState.objects.filter(o => o.isVisible === false).length;

    if (filtered.length === 0) {
        const msg = obState.objects.length === 0
            ? '暂无应物'
            : (obState.search ? '没有匹配的应物' : '没有可见的应物（试试「显示已隐藏」）');
        listEl.innerHTML = `
            <div class="object-empty">
                <div>📭</div>
                <p>${_obEsc(msg)}</p>
                <p class="ob-empty-hint">${obState.objects.length === 0 ? '点击上方「+ 新建」创建第一个应物' : ''}</p>
            </div>
        `;
    } else {
        listEl.innerHTML = filtered.map(obj => {
            const st = _obGetStateInfo(obj.sixStates?.current || 1);
            const visIcon = obj.isVisible !== false ? '👁️' : '🚫';
            const element = obj.congenital?.element || '';
            const wxColors = { '金': '#e8c8a0', '木': '#7bc87b', '水': '#64b5f6', '火': '#ef7060', '土': '#a1887f' };
            const wxColor = wxColors[element] || '#888';
            const hexRaw = obj.congenital?.hexagram;
            const hexDisplay = (hexRaw && typeof hexRaw === 'object')
                ? (hexRaw.symbol || hexRaw.name || '')
                : (hexRaw || '');
            const hiddenClass = obj.isVisible === false ? ' ob-list-item-hidden' : '';
            // 物态图标走 CSS 的 .object-list-name::before（base 已给 📦）⇒ 无形改 🔮，
            // ★不在名字里再拼一个图标（否则双图标；见 Y-5 视觉基线）
            const formTypeClass = (obj.congenital?.formType === 'intangible') ? ' ob-item-intangible' : '';
            return `
                <div class="object-list-item ${obj._id === obState.editingId ? 'active' : ''}${hiddenClass}${formTypeClass}"
                     data-action="selectObject" data-object-id="${_obEsc(obj._id || '')}"
                     title="${_obEsc(obj.name || '未命名')} · ${st.name}态 · ${_obEsc(element)}炁">
                    <div class="object-list-name">${_obEsc(obj.name || '未命名')}</div>
                    <div class="object-list-meta">
                        <span class="object-state-badge state-${st.index}">${st.name}</span>
                        <span class="object-hex" style="color:${wxColor}">${_obEsc(hexDisplay)}</span>
                        <span class="object-vis" title="${obj.isVisible !== false ? '在场域中显象' : '已隐藏（软删）'}">${visIcon}</span>
                        <span class="ob-save-badge ${obState.saveId ? 'is-save' : 'is-template'}"
                              title="${obState.saveId ? '档级视图：本站展示该档实例' : '模板级视图（全档共享）'}">${_obEsc(_obSaveBadgeText())}</span>
                    </div>
                </div>
            `;
        }).join('');
    }

    const countEl = document.getElementById('obListCount');
    if (countEl) {
        countEl.textContent = `显示 ${filtered.length} / 共 ${obState.objects.length} 件`
            + (hiddenCount > 0 ? `（已隐藏 ${hiddenCount}）` : '');
    }
}

/**
 * 渲染详情编辑器（六 tab）
 * @param {Object|null} obj 详情（GET /objects/:id 结果）或列表项回退；null = 新建
 */
function _obRenderEditor(obj) {
    const editorEl = document.getElementById('objectEditor');
    if (!editorEl) return;

    const isEdit = !!obj && !!obj._id;
    const f = obState.form;
    const st = _obGetStateInfo(isEdit ? (obj.sixStates?.current || 1) : 1);
    const formType = f.formType === 'intangible' ? 'intangible' : 'tangible';

    editorEl.innerHTML = `
        <!-- ===== 头部（名 + 操作） ===== -->
        <div class="object-editor-header">
            <div class="ob-editor-title">
                <h3>${isEdit ? '✏️ 编辑应物' : '📦 新建应物'}</h3>
                <div class="ob-editor-sub">
                    ${isEdit
                        ? `<span class="ob-sub-item">objectId：<code>${_obEsc(obj.objectId || '')}</code></span>
                           <span class="object-state-badge state-${st.index}">${st.name}态</span>
                           <span class="badge ${obj.isVisible === false ? 'badge-warning' : 'badge-success'}">${obj.isVisible === false ? '已隐藏' : '显象中'}</span>`
                        : '<span class="ob-sub-item">保存后由服务端生成 objectId（obj_名称_时间戳）</span>'}
                    <span class="ob-save-badge ${obState.saveId ? 'is-save' : 'is-template'}"
                          title="${obState.saveId ? '档级视图：六象/归属/显象读该档实例' : '模板级视图：全档共享的书面'}">${_obEsc(_obSaveBadgeText())}</span>
                </div>
            </div>
            <div class="object-editor-actions">
                ${isEdit ? `<button type="button" class="btn btn-sm btn-danger" id="obDeleteBtn" data-action="deleteObject">🗑️ 删除</button>` : ''}
                <button type="button" class="btn btn-sm" id="obEnsureSaveBtn" data-action="obEnsureSaveInstances" title="对本档补全应物/角色实例容器（只补不改·幂等）">🪣 本档初始化应物实例</button>
                <button type="button" class="btn btn-success" id="obSaveBtn" data-action="saveObject">💾 保存</button>
            </div>
        </div>

        <!-- ===== 名（始终可见·不藏进 tab） ===== -->
        <div class="object-form-group ob-name-group">
            <label class="object-label" for="obName">名 <span class="ob-required">*</span></label>
            <input type="text" class="form-input" id="obName" value="${_obEsc(f.name)}"
                   placeholder="如：落星剑" autocomplete="off">
        </div>

        <!-- ===== 六 tab ===== -->
        <div class="tabs ob-tabs">
            ${OB_TABS.map(t => `
                <button type="button" class="tab-btn ${obState.activeTab === t.key ? 'active' : ''}"
                        data-action="obTab" data-tab="${t.key}"
                        title="${_obEsc(t.label)}">${t.icon} ${t.label}</button>
            `).join('')}
        </div>

        <div class="ob-tab-wrapper">
            ${_obPanelSanding(formType)}
            ${_obPanelLiuxiang(obj)}
            ${_obPanelOwnership(obj)}
            ${_obPanelVisible(obj, formType)}
            ${_obPanelBearer()}
            ${_obPanelBead(obj, isEdit)}
        </div>
    `;

    // 子组件
    _obRenderTrigramSelectors();
    _obUpdateHexResult();
    _obRenderHuangjiGrid();
    _obRenderYaoEditor();
    _obRenderBearerTimeline();
    _obSyncSelectValue('obDefaultScene', f.defaultSceneId);
    _obSyncSelectValue('obCurrentScene', f.currentSceneId);
    // ★初始归属候选按类型联动（Y-5b 件③·character/player/world 三支）
    _obSyncOwnerSelect(f.initialOwnerType, f.initialOwnerId);
    // ★承载链「＋ 添加承载」候选按当前类型填充（异步候选不阻塞渲染）
    _obPopulateAddPick().catch(err => console.warn('[Objects] 添加承载候选填充失败:', err.message));
    // ★年代下拉的来源可能晚到（本档当前时/世界起点）⇒ 有则就地补上
    if (obState.eraSources.saveGameTime || obState.eraSources.worldStart) _obRenderEraPreset();
}

/** 六象来源判定（BUG-07：模板级 vs 档级分层标识）
 *  详情口 `GET /objects/:id?saveId` 的 `_instance` = **真实例或 null**（无 fallback）
 *  ⇒ 只有它非空且带 sixStates 才敢标「本档」；列表口 `_instance` 有 fallback，不可用于此判定。 */
function _obSixStateSource(obj) {
    const inst = obj && obj._instance;
    if (obState.saveId && inst && inst.sixStates) return 'instance';
    return 'template';
}

/** 档级实例（**`_instance` 的唯一取用口**）
 *  ★Y-5b：判定与取用必须是同一个函数——旧写法「badge 用 `_obSixStateSource`、状态体用局部 `inst`」
 *    是两套真源：一旦两者不一致（如「选了档就标本档」的假实现），`inst.sixStates` 会**抛 TypeError**
 *    把整面板打死（反事实实测：切到无实例的档 ⇒ 面板停在 loading）。
 *  ⇒ 这里返回 `null` 即「本档无实例」，调用方一律按模板级处理，不许再各自取 `obj._instance`。 */
function _obInstanceOf(obj) {
    if (_obSixStateSource(obj) !== 'instance') return null;
    const inst = obj && obj._instance;
    return (inst && inst.sixStates) ? inst : null;
}

/** ── tab 1 · 三定 ────────────────────────────────────────────────────── */

/** ★Y-4c：从 DOM 读 fameScope（空 kind ⇒ undefined·faction 之外清空 factionId） */
function _obReadFameScopeFromDom() {
    const kindEl = document.getElementById('obFameScopeKind');
    const kind = kindEl ? String(kindEl.value || '') : '';
    if (!kind) return undefined;
    const fidEl = document.getElementById('obFameScopeFactionId');
    const factionId = kind === 'faction' && fidEl ? String(fidEl.value || '').trim() : '';
    return { kind, factionId };
}
function _obPanelSanding(formType) {
    const f = obState.form;
    return `
    <div class="tab-content ${obState.activeTab === 'sanding' ? 'active' : ''}" data-tab-panel="sanding">

        <!-- 先天炁 + 物态 -->
        <div class="config-section" id="obSectionSanding">
            <div class="config-section-header" data-action="obToggleSection" data-section="obSectionSanding">
                <span class="ob-toggle-caret">▾</span>
                <span>◎ 先天炁 · 物态</span>
                <span class="config-section-hint">由本铸卦推导，可手动覆盖</span>
            </div>
            <div class="config-section-body" id="obSectionSandings">
                <div class="object-form-group">
                    <label class="object-label">
                        先天炁
                        <span class="object-help-icon" title="${_obEsc(OB_HELP_TEXTS.element)}">ⓘ</span>
                    </label>
                    <div class="object-wuxing-row" id="obWuxingRow">
                        ${OB_WUXING.map(wx => `
                            <label class="object-wuxing-option">
                                <input type="radio" name="obElement" value="${wx}"
                                    ${f.element === wx ? 'checked' : ''}>
                                <span class="ob-wx-circle wx-${wx}">${wx}</span>
                            </label>
                        `).join('')}
                    </div>
                    <div class="object-element-hint" id="obElementHint" style="display:${obState.elementOverride ? 'none' : 'block'}">
                        <span class="object-hint-text">由 ${_obEsc(f.upperTrigram)}卦 自动推导为「${_obEsc(f.element)}炁」，可手动选择覆盖</span>
                        <label class="object-override-label">
                            <input type="checkbox" id="obElementOverride" ${obState.elementOverride ? 'checked' : ''}>
                            <span>手动覆盖</span>
                        </label>
                    </div>
                </div>

                <div class="object-form-group">
                    <label class="object-label">
                        物态分类
                        <span class="object-help-icon" title="${_obEsc(OB_HELP_TEXTS.formType)}">ⓘ</span>
                    </label>
                    <div class="object-formType-row" id="obFormTypeRow">
                        <label class="object-formType-option">
                            <input type="radio" name="obFormType" value="tangible"
                                ${formType === 'tangible' ? 'checked' : ''}>
                            <span class="object-formType-badge formType-tangible">📦 有形之物</span>
                            <span class="object-formType-desc">灵剑、法器、丹药、天材地宝 — 可被物理交互、传递、毁灭</span>
                        </label>
                        <label class="object-formType-option">
                            <input type="radio" name="obFormType" value="intangible"
                                ${formType === 'intangible' ? 'checked' : ''}>
                            <span class="object-formType-badge formType-intangible">🔮 无形之物</span>
                            <span class="object-formType-desc">功法、称号、传承、体质 — 只可领悟、继承、传授</span>
                        </label>
                    </div>
                </div>
            </div>
        </div>


        <!-- ★Y-4c 物之名（fameScope）：起点（谁生来知道），≠ 进程(六态名) ≠ 显象 ≠ 旨意(renown) -->
        <div class="config-section">
            <div class="config-section-header" data-action="obToggleSection">
                <span class="ob-toggle-caret">▾</span>
                <span>📣 名声 · 初始闻名域</span>
                <span class="config-section-hint">起点·非进程</span>
            </div>
            <div class="config-section-body">
                <div class="object-form-group">
                    <label class="object-label">
                        初始闻名域
                        <span class="object-help-icon" title="fameScope=起点：作者声明此物生来有多少人知道其名。≠ 六态第5态「名」（进程：被照见得多了才名）；≠ 显象 isVisible（显象不分人）；≠ 珠 renown（旨意：文本必传）。不见其物而闻其名 = 闻名。">ⓘ</span>
                    </label>
                    <select class="form-input" id="obFameScopeKind">
                        <option value="" ${!f.fameScope || !f.fameScope.kind ? 'selected' : ''}>（未设 · 不落【之名】行）</option>
                        <option value="private" ${f.fameScope && f.fameScope.kind === 'private' ? 'selected' : ''}>仅持主知其名（private）</option>
                        <option value="faction" ${f.fameScope && f.fameScope.kind === 'faction' ? 'selected' : ''}>某势力门中知其名（faction）</option>
                        <option value="world" ${f.fameScope && f.fameScope.kind === 'world' ? 'selected' : ''}>天下闻名（world·免传播闸）</option>
                    </select>
                </div>
                <div class="object-form-group" id="obFameScopeFactionRow" style="display:${f.fameScope && f.fameScope.kind === 'faction' ? 'block' : 'none'}">
                    <label class="object-label" for="obFameScopeFactionId">势力 _id（faction 时必填）</label>
                    <input type="text" class="form-input" id="obFameScopeFactionId" value="${_obEsc((f.fameScope && f.fameScope.factionId) || '')}" placeholder="如：落星剑宗 _id（6a85…）">
                </div>
                <p class="ob-readonly-note">写作用语：六态「名」是**被照见多了**的进程；本格是**起点**——生来谁就知道。region（一州一域闻名）今日无区域权威，暂不设。</p>
            </div>
        </div>
        <!-- 本铸卦 -->
        <div class="config-section">
            <div class="config-section-header" data-action="obToggleSection">
                <span class="ob-toggle-caret">▾</span>
                <span>☰ 本铸卦</span>
                <span class="config-section-hint">上卦外在 · 下卦内在</span>
            </div>
            <div class="config-section-body">
                <div class="object-form-group">
                    <label class="object-label">
                        本铸卦
                        <span class="object-help-icon" title="${_obEsc(OB_HELP_TEXTS.hexagram)}">ⓘ</span>
                    </label>
                    <div class="object-hexagram-row">
                        <div class="object-trigram-col">
                            <span class="object-trigram-label">上卦</span>
                            <div class="object-trigram-grid" id="obUpperTrigram"></div>
                        </div>
                        <div class="object-trigram-col">
                            <span class="object-trigram-label">下卦</span>
                            <div class="object-trigram-grid" id="obLowerTrigram"></div>
                        </div>
                    </div>
                    <div class="object-hex-result" id="obHexResult"></div>
                    <div class="object-hexagram-text" id="obHexagramTextArea">
                        <div class="object-form-group">
                            <label class="object-label" for="obHexTextOriginal">卦辞原文</label>
                            <textarea class="form-textarea object-hex-text-original" id="obHexTextOriginal"
                                rows="2" placeholder="从经典卦辞自动填充，或自行填写">${_obEsc(f.hexagramTextOriginal)}</textarea>
                        </div>
                        <div class="object-form-group">
                            <label class="object-label" for="obHexTextTranslation">作者意象</label>
                            <textarea class="form-textarea" id="obHexTextTranslation"
                                rows="2" placeholder="此应物的整体叙事意象，如：刚健无往不利">${_obEsc(f.hexagramTextTranslation)}</textarea>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- 六爻 -->
        <div class="config-section">
            <div class="config-section-header" data-action="obToggleSection">
                <span class="ob-toggle-caret">▾</span>
                <span>⚋ 六爻</span>
                <span class="config-section-hint">爻位名随卦自动生成 · 叙事归作者</span>
            </div>
            <div class="config-section-body">
                <div class="object-form-group">
                    <label class="object-label">
                        六爻
                        <span class="object-help-icon" title="${_obEsc(OB_HELP_TEXTS.sixYao)}">ⓘ</span>
                    </label>
                    <div class="object-yao-hint">选择本铸卦后自动生成爻位名称，作者填写各爻位的叙事意象</div>
                    <div class="object-yao-list" id="obYaoList"></div>
                </div>
            </div>
        </div>

        <!-- 皇极锚 -->
        <div class="config-section">
            <div class="config-section-header" data-action="obToggleSection">
                <span class="ob-toggle-caret">▾</span>
                <span>🧭 皇极锚</span>
                <span class="config-section-hint">元会运世年月日辰 · 八层全收（BUG-04 已修）</span>
            </div>
            <div class="config-section-body">
                <div class="object-form-group">
                    <label class="object-label">
                        皇极锚
                        <span class="object-help-icon" title="${_obEsc(OB_HELP_TEXTS.huangji)}">ⓘ</span>
                    </label>
                    <div class="ob-huangji-wrap" id="obHuangjiGrid"></div>
                </div>
            </div>
        </div>

        <!-- 象位势 -->
        <div class="config-section">
            <div class="config-section-header" data-action="obToggleSection">
                <span class="ob-toggle-caret">▾</span>
                <span>☯ 象位势</span>
                <span class="config-section-hint">当前所处爻位</span>
            </div>
            <div class="config-section-body">
                <div class="object-form-group">
                    <label class="object-label">
                        象位势
                        <span class="object-help-icon" title="${_obEsc(OB_HELP_TEXTS.potential)}">ⓘ</span>
                    </label>
                    <div class="object-shi-hint">应物当前所处的爻位，决定其在叙事中的能量状态</div>
                    <div class="object-shi-row" id="obShiRow">
                        ${OB_SHI_OPTIONS.map(s => `
                            <label class="object-shi-option">
                                <input type="radio" name="obPotential" value="${s.key}"
                                    ${f.potential === s.key ? 'checked' : ''}>
                                <span class="object-shi-circle" title="${_obEsc(s.desc)}">${s.label}爻</span>
                            </label>
                        `).join('')}
                        <label class="object-shi-option">
                            <input type="radio" name="obPotential" value="自定义"
                                ${f.potential === '自定义' ? 'checked' : ''}>
                            <span class="object-shi-circle object-shi-custom">自定义</span>
                        </label>
                    </div>
                    <input type="text" class="form-input object-shi-input" id="obPotentialCustom"
                           value="${_obEsc(f.potentialCustom)}"
                           placeholder="自定义势态描述，如'沉潜于渊'、'跃动于空'。当预选项不足以描述此应物的势态时使用"
                           style="display:${f.potential === '自定义' ? 'block' : 'none'};">
                </div>
            </div>
        </div>
    </div>`;
}

/** ── tab 2 · 六象（只读·BUG-07 分层标识） ──────────────────────────── */
function _obPanelLiuxiang(obj) {
    const isEdit = !!obj && !!obj._id;
    // ★Y-5b：实例判定与状态读取走**同一入口** `_obInstanceOf`（两套真源会抛 TypeError·见其注释）
    const inst = isEdit ? _obInstanceOf(obj) : null;
    const useInstance = !!inst;
    const templateState = obj?.sixStates || {};
    const sourceState = useInstance ? (inst.sixStates || {}) : templateState;
    const current = sourceState.current || 1;
    const history = Array.isArray(sourceState.history) ? sourceState.history : [];
    const st = _obGetStateInfo(current);
    const colors = ['', '#4caf50', '#8bc34a', '#ff9800', '#ff5722', '#d4a574', '#9e9e9e'];
    const glows = ['', 'rgba(76,175,80,0.3)', 'rgba(139,195,74,0.3)', 'rgba(255,152,0,0.3)', 'rgba(255,87,34,0.3)', 'rgba(212,165,116,0.3)', 'rgba(158,158,158,0.3)'];

    return `
    <div class="tab-content ${obState.activeTab === 'liuxiang' ? 'active' : ''}" data-tab-panel="liuxiang">
        <div class="config-section object-section-readonly" id="obSectionLiutai">
            <div class="config-section-header object-section-header" data-action="obToggleSection" data-section="obSectionLiutai">
                <span class="ob-toggle-caret">▾</span>
                <span>📜 六象 · 只读</span>
                <span class="config-section-hint">系统凝练后自动更新，禁止手动修改</span>
            </div>
            <div class="config-section-body" id="obSectionLiutais">
                <div class="object-liutai-intro">
                    <p>六态代表应物的生命历程，由 AI 在叙事中自动感知并推进。</p>
                    <div class="object-liutai-flow">
                        <span class="object-flow-item">源→缘：首次被角色发现</span>
                        <span class="object-flow-item">缘→用：被使用/被执行/被承认</span>
                        <span class="object-flow-item">用→转：流转、损毁、重铸</span>
                        <span class="object-flow-item">转→名：成为传说、成为符号</span>
                        <span class="object-flow-item">名→归：炁散、遗忘、崩解</span>
                    </div>
                </div>

                <div class="object-form-group">
                    <label class="object-label">
                        当前态
                        <span class="ob-source-badge ${useInstance ? 'is-instance' : 'is-template'}">
                            ${useInstance ? '本档' : '模板'}
                        </span>
                    </label>
                    ${isEdit ? `
                        ${!obState.saveId
                            ? '<p class="ob-readonly-note">未绑定存档 ⇒ 显示模板级六态（书的面）。</p>'
                            : (useInstance
                                ? `<p class="ob-readonly-note">本档实例：模板基线为 ${_obEsc(_obFormatState(templateState.current || 1))}</p>`
                                : '<p class="ob-readonly-note">本档尚无实例 ⇒ 回退模板级六态（存档初建时才生成实例）。</p>')}
                    ` : '<p class="ob-readonly-note">新建保存后才有六态记录（首条 reason = creation/铸生立成）。</p>'}
                    <div class="object-current-state state-${st.index}">
                        <span class="object-state-name">${_obFormatState(st.index)}</span>
                        <span class="object-state-desc">${st.desc}</span>
                        <div class="object-state-track">
                            ${OB_SIX_STATES.map(s => {
                                const isActive = s.index <= st.index;
                                return `<div class="object-state-step ${isActive ? 'active' : ''}"
                                    data-label="${s.name}"
                                    style="${isActive ? `--step-color:${colors[s.index]};--step-color-light:${colors[s.index]};--step-color-glow:${glows[s.index]}` : ''}">
                                </div>`;
                            }).join('')}
                        </div>
                    </div>
                </div>

                <div class="object-form-group">
                    <label class="object-label">流转历史</label>
                    <div class="object-history-list" id="obHistoryList">
                        ${_obRenderHistory(history)}
                    </div>
                </div>

                ${isEdit ? `
                <div class="object-form-group">
                    <button type="button" class="btn btn-sm btn-secondary" data-action="loadObjectHistory">
                        🔄 从服务器刷新六态历史
                    </button>
                </div>` : ''}
            </div>
        </div>
    </div>`;
}

/** ── tab 3 · 归属（初始归属 + 档内变更 + 易主史） ───────────────────── */
function _obPanelOwnership(obj) {
    const isEdit = !!obj && !!obj._id;
    const f = obState.form;
    const inst = obj && obj._instance;
    const ownership = inst?.ownership || {
        ownerType: obj?.initialOwnerType || 'unowned',
        ownerId: obj?.initialOwnerId || '',
        acquiredAt: null
    };
    const hasInstance = !!(obState.saveId && inst);
    // ★Y-5d 件①：档内当前归属 = 名称主显 · ID 副显（角色名来自 obState.characters；player 走「本档玩家」）
    const curOwner = _obOwnerNameInfo(ownership.ownerType, ownership.ownerId);
    const curOwnerText = curOwner.name
        ? (curOwner.resolved ? `${curOwner.name} · ${curOwner.id}` : curOwner.name)
        : (curOwner.id || '无主');

    return `
    <div class="tab-content ${obState.activeTab === 'ownership' ? 'active' : ''}" data-tab-panel="ownership">
        <div class="config-section" id="obSectionOwnership">
            <div class="config-section-header object-section-header" data-action="obToggleSection" data-section="obSectionOwnership">
                <span class="ob-toggle-caret">▾</span>
                <span>🏛️ 归属</span>
                <span class="config-section-hint">模板级初始归属 + 档级易主（分层共存）</span>
            </div>
            <div class="config-section-body" id="obSectionOwnerships">

                <div class="object-form-group">
                    <label class="object-label">初始归属（模板级）</label>
                    <!-- ★Y-5c 件④：归属候选过滤（character 支候选多；手写/既有 escape hatch 保留） -->
                    <input type="text" class="form-input ob-cand-filter"
                           data-role="cand-filter" data-cand-target="obInitialOwnerId"
                           placeholder="过滤归属候选（按名称 / ID）…" autocomplete="off">
                    <span class="ob-cand-filter-hint" data-role="cand-filter-hint"
                          data-cand-target="obInitialOwnerId" hidden>无匹配·可手写</span>
                    <div class="ob-owner-row">
                        <select class="form-input" id="obInitialOwnerType">
                            ${OB_OWNER_TYPES.map(t => `
                                <option value="${t.key}" ${f.initialOwnerType === t.key ? 'selected' : ''}>${t.label}</option>
                            `).join('')}
                        </select>
                        <select class="form-input" id="obInitialOwnerId"
                            ${f.initialOwnerType === 'unowned' ? 'disabled' : ''}>
                            ${_obOwnerCandidateOptions(f.initialOwnerType, f.initialOwnerId)}
                        </select>
                    </div>
                    <p class="object-vis-hint">设定应物诞生时的初始归属；四值不扩（场景承载/物承物走「承载链」）。★候选只给三支：角色 / 本档玩家（当前登录 userId 单值）/ 世界（常量 world）。</p>
                </div>

                <div class="ownership-current">
                    <div class="ownership-row">
                        <span class="ownership-label">档内当前归属：</span>
                        <span class="ownership-type-badge type-${_obEsc(ownership.ownerType || 'unowned')}">${_obEsc(_obOwnerTypeLabel(ownership.ownerType))}</span>
                        <span class="ownership-id"${curOwner.id ? ` title="${_obEsc(curOwner.id)}"` : ''}>${_obEsc(curOwnerText)}</span>
                    </div>
                    ${ownership.acquiredAt ? `
                    <div class="ownership-row">
                        <span class="ownership-label">获得于：</span>
                        <span class="ownership-time">${_obEsc(_obFormatTime(ownership.acquiredAt))}</span>
                    </div>` : ''}
                    ${!obState.saveId
                        ? '<div class="ownership-no-save">未绑定存档 ⇒ 档内归属不可用（上方为模板初始归属）。</div>'
                        : (!hasInstance
                            ? '<div class="ownership-no-save">本档尚无实例 ⇒ 上方为模板初始归属回退；存档初建后才有档内归属。</div>'
                            : '')}
                    ${isEdit && obState.saveId ? `
                    <button type="button" class="btn btn-sm btn-secondary"
                            data-action="showOwnershipDialog" data-object-id="${_obEsc(obj._id || '')}">变更归属（档内）</button>` : ''}
                </div>

                <div class="object-form-group">
                    <label class="object-label">易主史（档级 ownershipHistory）</label>
                    <div class="ownership-history" id="obOwnershipHistory">
                        ${obState.saveId && isEdit ? '<div class="ownership-history-loading">加载中...</div>' : '<div class="ownership-no-save">未绑定存档 / 未保存，无易主史。</div>'}
                    </div>
                </div>
            </div>
        </div>
    </div>`;
}

/** ── tab 4 · 显象 ──────────────────────────────────────────────────── */
function _obPanelVisible(obj, formType) {
    const f = obState.form;
    const ftLabel = formType === 'intangible' ? '🔮 无形之物' : '📦 有形之物';
    // ★Y-5b 件②：档级只读行（裁 C：档内只读，模板级字段仍可编辑）
    //   判据同 `_obSixStateSource`：**只认详情口 `_instance`**（列表口有 fallback，不可用作「本档」判据）
    const inst = (obState.saveId && obj && obj._instance) ? obj._instance : null;
    const instScene = inst ? (inst.currentSceneId || '') : '';
    const instLoc = inst ? (inst.currentLocation || '') : '';
    const instSceneName = instScene
        ? ((obState.scenes || []).find(s => s.sceneId === instScene)?.sceneName || instScene)
        : '';
    let instText;
    if (!obState.saveId) {
        instText = '—（模板级视图：未选档，档内场景/地点不可见）';
    } else if (!inst) {
        instText = '—（无实例）';
    } else if (!instScene && !instLoc) {
        instText = '—（本档实例未记录场景/地点）';
    } else {
        instText = `${instSceneName || '—'}${instLoc ? ' · ' + instLoc : ''}`;
    }
    return `
    <div class="tab-content ${obState.activeTab === 'visible' ? 'active' : ''}" data-tab-panel="visible">
        <div class="config-section" id="obSectionVisible">
            <div class="config-section-header object-section-header" data-action="obToggleSection" data-section="obSectionVisible">
                <span class="ob-toggle-caret">▾</span>
                <span>👁️ 显象设置</span>
                <span class="config-section-hint">作者保留显象绝对控制权</span>
            </div>
            <div class="config-section-body" id="obSectionVisibles">
                <label class="object-vis-label">
                    <input type="checkbox" id="obIsVisible" ${f.isVisible ? 'checked' : ''}>
                    <span>在场域中显象（isVisible）</span>
                </label>
                <p class="object-vis-hint">
                    关闭后应物仍在系统中存在，但不会被注入场域重卦。<br>
                    六态滑至"归"不影响此设置，作者保留显象控制权。<br>
                    ★「删除」= 软删（置 isVisible=false），左侧「显示已隐藏」可再看见并恢复。
                </p>

                <!-- ★Y-5b 件②：本档当前场景/地点（只读·无实例诚实标注） -->
                <div class="object-form-group">
                    <label class="object-label">
                        本档当前场景 / 地点
                        <span class="ob-source-badge ${inst ? 'is-instance' : 'is-template'}">${inst ? '本档' : (obState.saveId ? '无实例' : '模板')}</span>
                    </label>
                    <div class="ob-instance-location" id="obInstanceLocation">${_obEsc(instText)}</div>
                    <p class="object-vis-hint">档内只读（裁 C）：由叙事推进写入，编辑面不改它；模板级场景在下方编辑。</p>
                </div>

                <div class="object-form-group">
                    <label class="object-label" for="obDefaultScene">默认场景（模板级 defaultSceneId）</label>
                    <select class="form-input" id="obDefaultScene">
                        <option value="">-- 未指定 --</option>
                        ${_obBuildSceneOptions(f.defaultSceneId)}
                    </select>
                    <p class="object-vis-hint">存档初建时按此值初始化档内场景（模板字段）。</p>
                </div>

                <div class="object-form-group">
                    <label class="object-label" for="obCurrentScene">当前场景（currentSceneId）</label>
                    <select class="form-input" id="obCurrentScene">
                        <option value="">-- 未指定 --</option>
                        ${_obBuildSceneOptions(f.currentSceneId)}
                    </select>
                </div>

                <div class="object-form-group">
                    <label class="object-label" for="obCurrentLocation">当前地点（currentLocation）</label>
                    <input type="text" class="form-input" id="obCurrentLocation"
                           value="${_obEsc(f.currentLocation)}"
                           placeholder="场景内的具体位置，如：大殿东南角、剑架第三层">
                </div>

                <div class="object-form-group">
                    <label class="object-label">物态分类（只读摘要）</label>
                    <div class="ob-readonly-row">
                        <span class="object-formType-badge formType-${formType}">${ftLabel}</span>
                        <span class="ob-readonly-note">编辑在「三定」→ 物态分类（先天属性，随 congenital.formType 落库）。</span>
                    </div>
                </div>
            </div>
        </div>
    </div>`;
}

/** ── tab 5 · 承载链（模板级 bearerHistory·可编辑·整链提交） ─────────── */
function _obPanelBearer() {
    return `
    <div class="tab-content ${obState.activeTab === 'bearer' ? 'active' : ''}" data-tab-panel="bearer">
        <div class="config-section">
            <div class="config-section-header" data-action="obToggleSection">
                <span class="ob-toggle-caret">▾</span>
                <span>🔗 承载链（模板级 bearerHistory）</span>
                <span class="config-section-hint">bearer = 谁承载我</span>
            </div>
            <div class="config-section-body">
                <p class="ob-readonly-note">
                    ${_obEsc(OB_HELP_TEXTS.bearer)}
                </p>

                <div class="ob-bearer-timeline" id="obBearerList"></div>

                <div class="ob-bearer-add">
                    <div class="ob-bearer-add-title">＋ 添加承载</div>
                    <div class="ob-bearer-add-grid">
                        <label class="ob-field">
                            <span>承载者类型</span>
                            <select class="form-input" id="obBearerNewType" data-bearer-new="bearerType">
                                ${OB_BEARER_TYPES.map(t => `<option value="${t.key}">${t.label}</option>`).join('')}
                            </select>
                        </label>
                        <div class="ob-field">
                            <span>承载者候选（选后写入下一格）</span>
                            <!-- ★Y-5c 件④：候选过滤（零内联·document 级 data-action 委托） -->
                            <input type="text" class="form-input ob-cand-filter"
                                   data-role="cand-filter" data-cand-target="obBearerNewPick"
                                   placeholder="过滤候选（按名称 / ID）…" autocomplete="off">
                            <select class="form-input" id="obBearerNewPick" data-bearer-new="pick">
                                <option value="">-- 选候选 --</option>
                            </select>
                            <span class="ob-cand-filter-hint" data-role="cand-filter-hint"
                                  data-cand-target="obBearerNewPick" hidden>无匹配·可手写</span>
                        </div>
                        <label class="ob-field">
                            <span>承载者 ID（必填·可手改）</span>
                            <input type="text" class="form-input" id="obBearerNewId" data-bearer-new="bearerId"
                                   placeholder="char_xxx / obj_xxx / sceneId …" autocomplete="off">
                        </label>
                        <div class="ob-bearer-era-row">
                            <label class="ob-field">
                                <span>承载起（叙事年代·自由文本）</span>
                                <div class="ob-era-insert-row">
                                    <input type="text" class="form-input" id="obBearerNewFrom" data-bearer-new="from"
                                           placeholder="如：铸成之时 / 第114会 / 大荒历3220年" autocomplete="off">
                                    <select class="form-input ob-era-insert" id="obBearerNewFromSel" data-bearer-new="fromSel"
                                            title="插入常用年代（只写一次·可再手改）">
                                        <option value="">插入…</option>
                                        ${_obEraHintOptionsHtml()}
                                    </select>
                                    <button type="button" class="btn btn-sm ob-era-open" data-action="obEraOpen" data-era-row="new" data-era-side="from" title="打开年代选择器（八层/时间轴·范围=物诞生→游戏开场）">⏳</button>
                                </div>
                            </label>
                            <span class="ob-bearer-era-arrow">→</span>
                            <label class="ob-field">
                                <span>承载止（空=至今）</span>
                                <div class="ob-era-insert-row">
                                    <input type="text" class="form-input" id="obBearerNewTo" data-bearer-new="to"
                                           placeholder="留空 = 至今仍承载" autocomplete="off">
                                    <select class="form-input ob-era-insert" id="obBearerNewToSel" data-bearer-new="toSel"
                                            title="插入常用年代（只写一次·可再手改）">
                                        <option value="">插入…</option>
                                        ${_obEraHintOptionsHtml()}
                                    </select>
                                    <button type="button" class="btn btn-sm ob-era-open" data-action="obEraOpen" data-era-row="new" data-era-side="to" title="打开年代选择器（八层/时间轴·范围=物诞生→游戏开场）">⏳</button>
                                </div>
                            </label>
                        </div>
                        <p class="ob-bearer-era-hint">例：铸成之时 / 第114会 / 大荒历3220年；止留空=至今</p>
                        <div class="ob-field">
                            <span>产地/封地锚·场景候选</span>
                            <!-- ★Y-5c 件④：场景候选过滤（65 场景·选后写入下一格；手写照旧） -->
                            <input type="text" class="form-input ob-cand-filter"
                                   data-role="cand-filter" data-cand-target="obBearerNewSceneSel"
                                   placeholder="过滤场景（按名称 / sceneId）…" autocomplete="off">
                            <select class="form-input" id="obBearerNewSceneSel" data-bearer-new="sceneSel">
                                <option value="">-- 选场景 --</option>
                                ${_obSceneCandidateOptionsHtml()}
                            </select>
                            <span class="ob-cand-filter-hint" data-role="cand-filter-hint"
                                  data-cand-target="obBearerNewSceneSel" hidden>无匹配·可手写</span>
                        </div>
                        <label class="ob-field">
                            <span>产地/封地锚 sceneId（可手改）</span>
                            <input type="text" class="form-input" id="obBearerNewScene" data-bearer-new="sceneId"
                                   placeholder="可空" autocomplete="off">
                        </label>
                        <label class="ob-field ob-field-wide">
                            <span>note（作者正史叙事）</span>
                            <input type="text" class="form-input" id="obBearerNewNote" data-bearer-new="note"
                                   placeholder="如：李长风为陆苍雪铸" autocomplete="off">
                        </label>
                    </div>
                    <div class="ob-bearer-add-actions">
                        <button type="button" class="btn btn-sm btn-success" data-action="obBearerAdd">＋ 加入承载链</button>
                        <span class="ob-readonly-note">加入后仍需点右上「💾 保存」整链提交（PUT /objects/:id）。</span>
                    </div>
                </div>
            </div>
        </div>
    </div>`;
}

/** ── tab 6 · 来历珠（入口·不产珠） ─────────────────────────────────── */
function _obPanelBead(obj, isEdit) {
    const objectId = obj?.objectId || '';
    return `
    <div class="tab-content ${obState.activeTab === 'bead' ? 'active' : ''}" data-tab-panel="bead">
        <div class="config-section">
            <div class="config-section-header" data-action="obToggleSection">
                <span class="ob-toggle-caret">▾</span>
                <span>🐉 来历珠（应物潜龙珠）</span>
                <span class="config-section-hint">入口 · 本批不产珠</span>
            </div>
            <div class="config-section-body">
                <div class="ob-bead-tree">
                    <div class="ob-bead-node">📖 书的模板级<b>来历</b> = 左侧字段（承载链 / 三定 / 六象）</div>
                    <div class="ob-bead-branch">└─ 🐉 潜龙珠（chronicle-v2 · ownerType=<code>object</code> · ownerId=<code>${_obEsc(objectId || '（保存后生成）')}</code>）</div>
                    <div class="ob-bead-leaf">└─ 由 Y-4 事件流生成；本页只跳转查看/编辑，不写 chronicle。</div>
                </div>
                <p class="ob-readonly-note">${_obEsc(OB_HELP_TEXTS.bead)}</p>
                ${isEdit ? `
                <button type="button" class="btn btn-sm btn-secondary" data-action="obOpenBeadEditor">
                    🐉 打开潜龙珠编辑器（新窗）
                </button>
                <p class="ob-readonly-note">URL：<code>qianlong-editor.html?characterId=${_obEsc(objectId)}&amp;ownerType=object&amp;game=${_obEsc(obState.gameId)}</code></p>
                ` : '<div class="ownership-no-save">保存后才有 objectId，才能跳转潜龙珠编辑器。</div>'}
            </div>
        </div>
    </div>`;
}

/** 六态历史列表 */
function _obRenderHistory(history) {
    if (!Array.isArray(history) || history.length === 0) {
        return '<div class="object-history-empty">尚无态变更记录</div>';
    }
    return history.map(h => {
        const st = _obGetStateInfo(h.state || 1);
        return `
            <div class="object-history-item">
                <span class="object-state-badge state-${st.index}">${st.name}</span>
                <span class="object-history-time">${_obEsc(_obFormatTime(h.timestamp))}</span>
                <span class="object-history-reason">${_obEsc(OB_STATE_REASONS[h.reason] || h.reason || '')}</span>
            </div>
        `;
    }).join('');
}

/** 八卦选择器（复用 character-v2-editor 模式） */
function _obRenderTrigramSelectors() {
    const upperContainer = document.getElementById('obUpperTrigram');
    const lowerContainer = document.getElementById('obLowerTrigram');
    if (!upperContainer || !lowerContainer) return;

    const renderGrid = (selected, type) => _obTrigramBase().map(t => `
        <div class="object-trigram-cell ${t.name === selected ? 'selected' : ''}"
             data-action="selectTrigram" data-trigram-type="${type}" data-trigram="${t.name}"
             title="${_obEsc(t.name)}${_obEsc(t.symbol)}·${_obEsc(t.element)}">
            <span class="ob-tg-symbol">${t.symbol}</span>
            <span class="ob-tg-name">${t.name}</span>
        </div>
    `).join('');

    upperContainer.innerHTML = renderGrid(obState.form.upperTrigram, 'upper');
    lowerContainer.innerHTML = renderGrid(obState.form.lowerTrigram, 'lower');
}

/** 卦象结果区（含卦名/序号/卦辞自动填充） */
function _obUpdateHexResult() {
    const el = document.getElementById('obHexResult');
    if (!el) return;
    const u = _obTrigramBase().find(t => t.name === obState.form.upperTrigram);
    const l = _obTrigramBase().find(t => t.name === obState.form.lowerTrigram);
    const opt = _obFindHexagramOption(obState.form.upperTrigram, obState.form.lowerTrigram);
    const core = window.TrigramCore;
    const derivedName = (core && typeof core.deriveHexagramName === 'function')
        ? core.deriveHexagramName(obState.form.upperTrigram, obState.form.lowerTrigram)
        : `${obState.form.upperTrigram}${obState.form.lowerTrigram}`;

    const hexName = opt?.name || derivedName || '';
    const hexSymbol = `${u?.symbol || ''}${l?.symbol || ''}`;
    const primordialNumber = opt?.primordialNumber || '';

    // 卦辞原文为空且后端有数据时自动填充（不覆盖作者已填内容）
    const originalEl = document.getElementById('obHexTextOriginal');
    if (originalEl && !originalEl.value && opt?.original) {
        originalEl.value = opt.original;
        obState.form.hexagramTextOriginal = opt.original;
    }

    el.innerHTML = `
        <div class="object-hex-main">${hexSymbol} ${_obEsc(hexName)}${primordialNumber ? '（第' + _obEsc(primordialNumber) + '卦）' : ''}</div>
        ${opt?.original ? `<div class="object-hex-original">${_obEsc(opt.original)}</div>` : ''}
        ${opt?.shaoYongPosition ? `<div class="object-hex-position">邵雍方位：${_obEsc(opt.shaoYongPosition)}</div>` : ''}
    `;
}

/** 皇极锚 8 格（+ Y-5b 件③「常用年代」下拉与清空） */
function _obRenderHuangjiGrid() {
    const grid = document.getElementById('obHuangjiGrid');
    if (!grid) return;
    obState.eraPresets = _obBuildEraPresets();
    grid.innerHTML = `
        <div class="ob-era-row">
            <label class="ob-era-label" for="obHuangjiPreset">常用年代</label>
            <select class="form-input ob-era-preset" id="obHuangjiPreset">
                <option value="">— 选一个来源，一键填八格 —</option>
                ${obState.eraPresets.map(p => `<option value="${_obEsc(p.key)}">${_obEsc(p.label)}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-sm btn-secondary" data-action="obHuangjiClear">清空</button>
        </div>
        <div class="ob-era-grid">
            ${OB_HUANGJI_LEVELS.map(lv => `
                <div class="object-huangji-cell">
                    <label class="object-huangji-label" for="obHj_${lv.key}">${lv.label}</label>
                    <input type="number" class="form-input object-huangji-input"
                           id="obHj_${lv.key}"
                           value="${Number(obState.form.huangji[lv.key] ?? 1)}"
                           min="0" placeholder="${lv.placeholder}">
                </div>
            `).join('')}
        </div>
        <div class="ob-era-hint" id="obEraHint">来源：本物当前值 / 本档当前时 / 世界起点（历法 startTime）/ 各载体已有八层时间聚合（前 20 条）</div>
    `;
}

/** 就地刷新「常用年代」下拉（异步来源晚到时·保留已选 key） */
function _obRenderEraPreset() {
    const sel = document.getElementById('obHuangjiPreset');
    if (!sel) return;
    const keep = sel.value;
    obState.eraPresets = _obBuildEraPresets();
    sel.innerHTML = `<option value="">— 选一个来源，一键填八格 —</option>`
        + obState.eraPresets.map(p => `<option value="${_obEsc(p.key)}">${_obEsc(p.label)}</option>`).join('');
    if (keep && obState.eraPresets.some(p => p.key === keep)) sel.value = keep;
}

/** 六爻编辑器 */
function _obRenderYaoEditor() {
    const container = document.getElementById('obYaoList');
    if (!container) return;
    if (!Array.isArray(obState.sixYao) || obState.sixYao.length === 0) {
        obState.sixYao = deriveObjectSixYao(obState.form.upperTrigram, obState.form.lowerTrigram);
    }
    container.innerHTML = obState.sixYao.map((yao, index) => `
        <div class="object-yao-card">
            <div class="object-yao-header">
                <span class="object-yao-position">${_obEsc(yao.position || '')}</span>
                <span class="object-yao-index">第${index + 1}爻</span>
            </div>
            <textarea class="form-textarea object-yao-input"
                rows="2"
                data-action="obYaoInput" data-yao-index="${index}"
                placeholder="此应物在${_obEsc(yao.position || '')}位的叙事意象，如：沉于深渊，锋芒未露">${_obEsc(yao.narrative || '')}</textarea>
        </div>
    `).join('');
}

/** 承载链时间轴 */
function _obRenderBearerTimeline() {
    const container = document.getElementById('obBearerList');
    if (!container) return;

    if (!Array.isArray(obState.bearerHistory) || obState.bearerHistory.length === 0) {
        container.innerHTML = `
            <div class="ob-bearer-empty">
                <div>⛓️</div>
                <p>尚无承载记录</p>
                <p class="ob-readonly-note">如「李长风为陆苍雪铸此剑」「被封于寒雪剑中」——在下方「＋ 添加承载」逐条记。</p>
            </div>
        `;
        return;
    }

    container.innerHTML = obState.bearerHistory.map((b, index) => {
        // ★Y-5d 件①：子标题名称主显（角色 ⇒ `名字（id）`；取不到名 ⇒ `未知角色（id）`；非角色类型照旧 id）
        const who = _obOwnerNameInfo(b.bearerType, b.bearerId);
        const whoText = who.name
            ? (who.resolved ? `${who.name}（${who.id}）` : who.name)
            : (who.id || '（未填 ID）');
        return `
        <div class="ob-bearer-item" data-bearer-row data-bearer-index="${index}">
            <div class="ob-bearer-item-head">
                <span class="ob-bearer-seq">#${index + 1}</span>
                <span class="ob-bearer-type">${_obEsc(_obBearerLabel(b.bearerType))}</span>
                <span class="ob-bearer-arrow">承载</span>
                <span class="ob-bearer-id"${who.id ? ` title="${_obEsc(who.id)}"` : ''}>${_obEsc(whoText)}</span>
                <span class="ob-bearer-span">${_obEsc(b.from || '？')} → ${b.to ? _obEsc(b.to) : '至今'}</span>
                <button type="button" class="btn btn-sm btn-danger ob-bearer-del"
                        data-action="obBearerRemove" data-index="${index}">移除</button>
            </div>
            <div class="ob-bearer-item-fields">
                <label class="ob-field">
                    <span>类型</span>
                    <select class="form-input" data-bearer-field="bearerType" data-bearer-row-type="${index}">
                        ${OB_BEARER_TYPES.map(t => `<option value="${t.key}" ${b.bearerType === t.key ? 'selected' : ''}>${t.label}</option>`).join('')}
                    </select>
                </label>
                <label class="ob-field">
                    <span>候选（选后写入 bearerId）</span>
                    <select class="form-input" data-bearer-pick="${index}">
                        <option value="">-- 选候选 --</option>
                        ${_obCandidateOptionsHtml(b.bearerType, '')}
                    </select>
                </label>
                <label class="ob-field">
                    <span>bearerId（可手改）</span>
                    <input type="text" class="form-input" data-bearer-field="bearerId" value="${_obEsc(b.bearerId || '')}">
                </label>
                <div class="ob-bearer-era-row">
                    <label class="ob-field">
                        <span>承载起（叙事年代·自由文本）</span>
                        <div class="ob-era-insert-row">
                            <input type="text" class="form-input" data-bearer-field="from" value="${_obEsc(b.from || '')}"
                                   placeholder="如：铸成之时 / 第114会">
                            <select class="form-input ob-era-insert" data-bearer-time="${index}" data-bearer-time-field="from"
                                    title="插入常用年代（只写一次·可再手改）">
                                <option value="">插入…</option>
                                ${_obEraHintOptionsHtml()}
                            </select>
                                    <button type="button" class="btn btn-sm ob-era-open" data-action="obEraOpen" data-era-row="${index}" data-era-side="from" title="打开年代选择器（八层/时间轴·范围=物诞生→游戏开场）">⏳</button>
                        </div>
                    </label>
                    <span class="ob-bearer-era-arrow">→</span>
                    <label class="ob-field">
                        <span>承载止（空=至今）</span>
                        <div class="ob-era-insert-row">
                            <input type="text" class="form-input" data-bearer-field="to" value="${_obEsc(b.to || '')}"
                                   placeholder="留空 = 至今">
                            <select class="form-input ob-era-insert" data-bearer-time="${index}" data-bearer-time-field="to"
                                    title="插入常用年代（只写一次·可再手改）">
                                <option value="">插入…</option>
                                ${_obEraHintOptionsHtml()}
                            </select>
                                    <button type="button" class="btn btn-sm ob-era-open" data-action="obEraOpen" data-era-row="${index}" data-era-side="to" title="打开年代选择器（八层/时间轴·范围=物诞生→游戏开场）">⏳</button>
                        </div>
                    </label>
                </div>
                <label class="ob-field">
                    <span>产地锚·场景候选</span>
                    <select class="form-input" data-bearer-scene-pick="${index}">
                        <option value="">-- 选场景 --</option>
                        ${_obSceneCandidateOptionsHtml(b.sceneId || '')}
                    </select>
                </label>
                <label class="ob-field">
                    <span>sceneId（可手改）</span>
                    <input type="text" class="form-input" data-bearer-field="sceneId" value="${_obEsc(b.sceneId || '')}">
                </label>
                <label class="ob-field ob-field-wide">
                    <span>note</span>
                    <input type="text" class="form-input" data-bearer-field="note" value="${_obEsc(b.note || '')}">
                </label>
            </div>
        </div>
    `;
    }).join('');

    // ★Y-5b 件③：行内候选按「该行类型」异步补齐（懒加载数据源不阻塞渲染）
    Array.from(container.querySelectorAll('[data-bearer-row]')).forEach(row => {
        const idx = parseInt(row.dataset.bearerIndex, 10);
        if (isNaN(idx)) return;
        _obPopulateRowPick(row, idx)
            .catch(err => console.warn('[Objects] 行内候选填充失败:', err.message));
    });
}

// ============================================================================
// 五之二、Y-5b 档级上下文（切档器 / 承载者候选 / 常用年代 / dirty）
//   ★全部只读前置数据 → 渲染；写口仍是既有的 PUT /objects 与 POST /objects/:id/ownership。
// ============================================================================

// ─── ① 承载者候选（五类数据源 + world 常量） ───────────────────────────

/** 同步候选（不 await 的源）：角色 / 场景 / 应物 / world；异步源走 `_obLoadCandidates` */
function _obCandidateList(type) {
    const src = OB_BEARER_SOURCES[type];
    if (!src) return [];
    if (src.kind === 'constant') return [{ value: src.value, label: '世界（常量）' }];
    if (src.kind === 'characters') {
        return (obState.characters || [])
            .map(c => ({ value: String(c._id || ''), label: c.name || String(c._id || '') }))
            .filter(x => x.value);
    }
    if (src.kind === 'scenes') {
        if (!Array.isArray(obState.scenes) || obState.scenes.length === 0) return [];
        const seen = new Set();
        return _obFlattenScenes(obState.scenes, '', 0)
            .filter(s => s.value && !seen.has(s.value) && seen.add(s.value))
            .map(s => ({ value: s.value, label: s.label }));
    }
    if (src.kind === 'objects') {
        return (obState.objects || [])
            .filter(o => o._id !== obState.editingId)          // 不能承载自己
            .map(o => ({
                value: String(o.objectId || ''),
                label: `${o.name || '未命名'}${o.objectId ? '（' + o.objectId + '）' : ''}`
            }))
            .filter(x => x.value);
    }
    // 异步源（playerCharacter / faction）：已缓存则直接给（失败缓存的空数组也照给 —— 手写兜底仍在）
    return obState.candidateCache[type] || [];
}

/** 候选 options（同步版·异步源返回空壳时仍是合法 select） */
function _obCandidateOptionsHtml(type, selected) {
    const list = _obCandidateList(type);
    const out = [`<option value="">-- ${_obEsc(_obBearerLabel(type))}候选${list.length ? '' : '（未加载）'} --</option>`];
    (list || []).forEach(c => {
        out.push(`<option value="${_obEsc(c.value)}"${c.value === selected ? ' selected' : ''}>${_obEsc(c.label)}</option>`);
    });
    // escape hatch：既有值不在候选里 ⇒ 补一条，避免"打开就丢值"
    if (selected && !(list || []).some(c => c.value === selected)) {
        out.push(`<option value="${_obEsc(selected)}" selected>${_obEsc(selected)}（既有）</option>`);
    }
    return out.join('');
}

/** 懒加载异步候选（playerCharacter / faction）并缓存；失败缓存空（诚实降级·手写兜底仍在） */
async function _obLoadCandidates(type) {
    const src = OB_BEARER_SOURCES[type];
    if (!src) return [];
    if (src.kind !== 'userCharacters' && src.kind !== 'factions') return _obCandidateList(type);
    if (obState.candidateCache[type]) return obState.candidateCache[type];
    let list = [];
    try {
        const r = (src.kind === 'userCharacters')
            ? await ObjectAPI.userCharacters()
            : await ObjectAPI.factions(obState.gameId);
        const rows = (r && r.success && Array.isArray(r.data)) ? r.data : [];
        list = rows.map(x => ({ value: String(x._id || ''), label: x.name || String(x._id || '') }))
            .filter(x => x.value);
    } catch (err) {
        console.warn(`[Objects] 承载者候选加载失败（${type}）:`, err.message);
        list = [];
    }
    obState.candidateCache[type] = list;
    return list;
}

/** 「＋ 添加承载」的候选 select 按当前类型填充（含已加载的异步源） */
async function _obPopulateAddPick() {
    const typeEl = document.getElementById('obBearerNewType');
    const pickEl = document.getElementById('obBearerNewPick');
    if (!typeEl || !pickEl) return;
    const type = typeEl.value || 'character';
    const list = await _obLoadCandidates(type);
    const keep = pickEl.value;
    const opts = [`<option value="">-- ${_obEsc(_obBearerLabel(type))}候选${list.length ? '' : '（未加载）'} --</option>`];
    list.forEach(c => opts.push(`<option value="${_obEsc(c.value)}">${_obEsc(c.label)}</option>`));
    pickEl.innerHTML = opts.join('');
    if (keep && list.some(c => c.value === keep)) pickEl.value = keep;
    // ★Y-5c 件④：候选**晚到/重填**后不要把已输入的过滤丢掉（否则"框里有字、选项全显"自相矛盾）
    const filterEl = document.querySelector('[data-role="cand-filter"][data-cand-target="obBearerNewPick"]');
    if (filterEl && filterEl.value) _obFilterCandidates(filterEl);
}

/** 单行候选 select 按该行类型填充 */
async function _obPopulateRowPick(rowEl, index) {
    if (!rowEl) return;
    const pickEl = rowEl.querySelector(`[data-bearer-pick="${index}"]`);
    if (!pickEl) return;
    const typeEl = rowEl.querySelector('[data-bearer-field="bearerType"]');
    const type = typeEl ? typeEl.value : 'character';
    const list = await _obLoadCandidates(type);
    const idEl = rowEl.querySelector('[data-bearer-field="bearerId"]');
    const cur = idEl ? String(idEl.value || '') : '';
    const opts = [`<option value="">-- ${_obEsc(_obBearerLabel(type))}候选${list.length ? '' : '（未加载）'} --</option>`];
    list.forEach(c => opts.push(`<option value="${_obEsc(c.value)}"${c.value === cur ? ' selected' : ''}>${_obEsc(c.label)}</option>`));
    pickEl.innerHTML = opts.join('');
}

/** 场景候选 options（产地/封地锚·复用扁平场景列表·显示 `sceneName（parentPath）`） */
function _obSceneCandidateOptionsHtml(selected) {
    if (!Array.isArray(obState.scenes) || obState.scenes.length === 0) {
        return '<option value="">-- 场景未加载 --</option>';
    }
    const seen = new Set();
    const rows = obState.scenes
        .filter(s => s.sceneId && !seen.has(s.sceneId) && seen.add(s.sceneId))
        .map(s => ({
            value: s.sceneId,
            label: `${s.sceneName || s.sceneId}${s.parentPath ? '（' + s.parentPath + '）' : ''}`
        }));
    const out = rows.map(r =>
        `<option value="${_obEsc(r.value)}"${r.value === selected ? ' selected' : ''}>${_obEsc(r.label)}</option>`
    );
    if (selected && !rows.some(r => r.value === selected)) {
        out.unshift(`<option value="${_obEsc(selected)}" selected>${_obEsc(selected)}（既有）</option>`);
    }
    return out.join('');
}

// ─── ①之补 · 候选过滤（Y-5c 件④） ──────────────────────────────────────

/** 按 name/id 过滤某个候选 select 的 option（★不重建 option：只切 `hidden`，
 *  选中项与占位项始终可见 ⇒ 当前值不会被过滤弄丢；无匹配时提示「无匹配·可手写」）。
 *  ★只筛 DOM，不碰 `obState.form`、不置 dirty（过滤不是改数据）。
 *  ★零内联事件：入口在 `_obOnDocumentInput` 的 data-action 委托（与全文件同约定）。 */
function _obFilterCandidates(inputEl) {
    if (!inputEl || !inputEl.dataset) return;
    const targetId = inputEl.dataset.candTarget || '';
    const sel = targetId ? document.getElementById(targetId) : null;
    if (!sel) return;
    const q = String(inputEl.value || '').trim().toLowerCase();
    const hint = document.querySelector(`[data-role="cand-filter-hint"][data-cand-target="${targetId}"]`);
    let matched = 0;
    Array.from(sel.options || []).forEach(opt => {
        const isPlaceholder = !opt.value;
        const keep = !q
            || isPlaceholder
            || String(opt.value) === String(sel.value)
            || String(opt.value).toLowerCase().includes(q)
            || String(opt.textContent || '').toLowerCase().includes(q);
        opt.hidden = !keep;
        if (keep && !isPlaceholder) matched++;
    });
    if (hint) {
        const show = !!q && matched === 0;
        hint.hidden = !show;
        if (show) hint.textContent = '无匹配·可手写';
    }
}

/** 清空某个候选过滤框（切候选来源时调用：旧查询对新候选没有意义） */
function _obResetCandFilter(targetId) {
    const input = document.querySelector(`[data-role="cand-filter"][data-cand-target="${targetId}"]`);
    if (!input) return;
    input.value = '';
    _obFilterCandidates(input);
}

// ─── ② 初始归属候选（character / player / world 三支·不扩 enum） ──────
/** 初始归属候选 options（令 §〇-5） */
function _obOwnerCandidateOptions(type, selected) {
    if (type === 'character') {
        return `<option value="">-- 选择角色 --</option>`
            + _obBuildCharacterOptions(selected)
            + _obOwnerEscapeOption(type, selected);
    }
    if (type === 'player') {
        const uid = _obGetCurrentUserId();
        const out = ['<option value="">-- 本档玩家（当前登录 userId）--</option>'];
        if (uid) {
            out.push(`<option value="${_obEsc(uid)}" selected>本档玩家（${_obEsc(uid)}）</option>`);
        }
        return out.join('') + _obOwnerEscapeOption(type, selected);
    }
    if (type === 'world') {
        return `<option value="world" selected>世界（常量 world）</option>`;
    }
    return '<option value="">-- 无主 --</option>';
}

/** escape hatch：既有 ownerId 不在候选里 ⇒ 补一条（避免打开即丢值） */
function _obOwnerEscapeOption(type, selected) {
    if (!selected) return '';
    const list = (type === 'character') ? (obState.characters || []).map(c => String(c._id || '')) : [];
    if (list.includes(selected)) return '';
    return `<option value="${_obEsc(selected)}" selected>${_obEsc(selected)}（既有）</option>`;
}

/** 按类型重建初始归属候选 select（渲染后/切类型时调用） */
function _obSyncOwnerSelect(type, selected) {
    const sel = document.getElementById('obInitialOwnerId');
    if (!sel) return;
    sel.innerHTML = _obOwnerCandidateOptions(type || 'unowned', selected || '');
    sel.disabled = (type || 'unowned') === 'unowned';
    if (type === 'world') sel.value = 'world';
    if (type === 'player') sel.value = sel.value || _obGetCurrentUserId();
    // ★Y-5c 件④：重建候选后重放当前过滤（换支时 `_obResetCandFilter` 已清空 ⇒ 此处通常 no-op）
    const filterEl = document.querySelector('[data-role="cand-filter"][data-cand-target="obInitialOwnerId"]');
    if (filterEl && filterEl.value) _obFilterCandidates(filterEl);
}

// ─── ③ 常用年代（皇极锚下拉 + 承载链 from/to 双模） ───────────────────

/** 承载链 from/to 下拉选项：本档当前时 / 世界起点 / 示例口径（自由串仍可手写） */
function _obEraHintOptionsHtml(selected) {
    const items = [];
    if (obState.eraSources.saveGameTime) items.push(_obGameTimeText(obState.eraSources.saveGameTime));
    if (obState.eraSources.worldStart) items.push(`世界起点（${_obHuangjiLabel(obState.eraSources.worldStart)}）`);
    items.push(...OB_ERA_HINT_EXAMPLES);
    const seen = new Set();
    const rows = items.filter(v => v && !seen.has(v) && seen.add(v));
    return rows.map(v =>
        `<option value="${_obEsc(v)}"${v === selected ? ' selected' : ''}>${_obEsc(v)}</option>`
    ).join('');
}

/** 「常用年代」选项集（令 §〇-7）：本物当前值 / 本档当前时 / 世界起点 / 各载体已有八层时间（前 20） */

// ══════════════════════════════════════════════════════════════════════════
//  ★Y-5e：年代选择面板（八层坐标 + 时间轴滑块 + 范围校验）
//   · 范围 = [应物 birthTime 锚, 游戏开场]；本世界开场 = 大荒历 1270000 年 1 月 1 日
//   · 选择结果：同时写 from/to 自由文本 + fromTime/toTime 八层坐标（obState.bearerCoords）
// ══════════════════════════════════════════════════════════════════════════
const OB_WORLD_OPENING = { origin: 1, epoch: 1, cycle: 1, era: 1, year: 1270000, month: 1, day: 1, hour: 0 };

function _obToTotalYears(h) {
    if (!h || typeof h !== 'object') return null;
    // ★与 backend/config/time-hierarchy.toTotalYears 同式同口径（含月/日/辰小数·不新造第二套）
    const n = (k, d) => Math.max(k === 'hour' ? 0 : 1, Number(h[k] ?? d));
    const year = Math.max(1, Number(h.year ?? 1));
    return (n('origin', 1) - 1) * 129600 + (n('epoch', 1) - 1) * 10800
        + (n('cycle', 1) - 1) * 360 + (n('era', 1) - 1) * 30 + (year - 1)
        + (n('month', 1) - 1) / 12 + (n('day', 1) - 1) / 360 + n('hour', 0) / 4320;
}
function _obFromTotalYears(totalYears) {
    let t = Math.max(0, Math.floor(Number(totalYears) || 0));
    const origin = Math.floor(t / 129600) + 1; t %= 129600;
    const epoch = Math.floor(t / 10800) + 1; t %= 10800;
    const cycle = Math.floor(t / 360) + 1; t %= 360;
    const era = Math.floor(t / 30) + 1; t %= 30;
    return { origin, epoch, cycle, era, year: t + 1, month: 1, day: 1, hour: 0 };
}
function _obEraRange() {
    const birth = _obExtractHuangji(obState.form.birthTime) || obState.form.huangji || null;
    const lo = Math.max(0, _obToTotalYears(birth) ?? 0);
    const opening = obState.eraSources && obState.eraSources.worldStart ? obState.eraSources.worldStart : OB_WORLD_OPENING;
    const hi = Math.max(lo, _obToTotalYears(opening) ?? _obToTotalYears(OB_WORLD_OPENING));
    return { lo, hi };
}
function _obEraLabelFromLayers(h) {
    const total = _obToTotalYears(h) ?? 0;
    const absYear = total + 1;
    const { lo } = _obEraRange();
    const opening = obState.eraSources && obState.eraSources.worldStart ? obState.eraSources.worldStart : OB_WORLD_OPENING;
    const beforeOpening = (_obToTotalYears(opening) ?? _obToTotalYears(OB_WORLD_OPENING)) - total;
    // ★Y-5e P3 F2：取整显示（历法年/距开场年不显示小数·小数来自月/日/辰）
    let text = '大荒历' + Math.floor(absYear) + '年';
    const beforeFloor = Math.floor(beforeOpening);
    if (beforeFloor > 0 && beforeFloor <= 3000) text += '（开场前' + beforeFloor + '年）';
    return text;
}
function _obEraPanelEnsure() {
    let panel = document.getElementById('obEraPanel');
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'obEraPanel';
    panel.className = 'ob-era-panel';
    panel.hidden = true;
    panel.innerHTML = ''
        + '<div class="ob-era-panel-box" role="dialog" aria-modal="true">'
        + '  <div class="ob-era-panel-head"><span>⏳ 选择年代</span><span class="ob-era-panel-target" id="obEraPanelTarget"></span>'
        + '    <button type="button" class="btn btn-sm" data-action="obEraCancel">×</button></div>'
        + '  <div class="ob-era-panel-body">'
        + '    <div class="ob-era-panel-row"><span>快捷来源</span><select class="form-input" id="obEraPresetSel"><option value="">— 选一个来源填入八格 —</option></select></div>'
        + '    <div class="ob-era-panel-grid" id="obEraPanelGrid">' + OB_HUANGJI_LEVELS.map(lv => ''
            + '<label class="ob-era-cell"><span>' + lv.label + '</span>'
            + '<input type="number" class="form-input ob-era-input" id="obEraP_' + lv.key + '" data-era-field="' + lv.key + '" min="0">'
            + '</label>').join('') + '</div>'
        + '    <div class="ob-era-panel-slider"><span>时间轴</span><input type="range" id="obEraSlider" min="0" max="0" step="1"><span id="obEraSliderLabel"></span></div>'
        + '    <div class="ob-era-panel-preview" id="obEraPreview"></div>'
        + '    <div class="ob-era-panel-hint">例：第114会 / 大荒历3220年（也可直接在「承载起/止」文本格里手写）</div>'
        + '    <div class="ob-era-panel-error" id="obEraError" hidden></div>'
        + '  </div>'
        + '  <div class="ob-era-panel-actions"><button type="button" class="btn btn-primary btn-sm" data-action="obEraConfirm">写入</button>'
        + '    <button type="button" class="btn btn-sm" data-action="obEraCancel">取消</button></div>'
        + '</div>';
    document.body.appendChild(panel);
    return panel;
}
function _obEraPanelState() {
    return { row: obState.__eraRow, side: obState.__eraSide, layers: { ...(obState.__eraLayers || {}) } };
}
function _obEraPanelRender() {
    const panel = _obEraPanelEnsure();
    const sel = document.getElementById('obEraPresetSel');
    if (sel && !sel.dataset.loaded) {
        const presets = _obBuildEraPresets();
        sel.innerHTML = '<option value="">— 选一个来源填入八格 —</option>'
            + presets.map(pr => '<option value="' + _obEsc(pr.key) + '">' + _obEsc(pr.label) + '</option>').join('');
        sel.dataset.loaded = '1';
    }
    const st = _obEraPanelState();
    const { lo, hi } = _obEraRange();
    const slider = document.getElementById('obEraSlider');
    if (slider) {
        slider.min = String(lo); slider.max = String(hi);
        const cur = _obToTotalYears(st.layers) ?? lo;
        slider.value = String(Math.min(hi, Math.max(lo, cur)));
    }
    OB_HUANGJI_LEVELS.forEach(lv => {
        const el = document.getElementById('obEraP_' + lv.key);
        if (el) el.value = String(Number(st.layers[lv.key] ?? (lv.key === 'hour' ? 0 : 1)));
    });
    _obEraPanelUpdatePreview();
}
function _obEraPanelUpdatePreview() {
    const layers = {};
    OB_HUANGJI_LEVELS.forEach(lv => {
        const el = document.getElementById('obEraP_' + lv.key);
        layers[lv.key] = Number(el && el.value !== '' ? el.value : (lv.key === 'hour' ? 0 : 1));
    });
    obState.__eraLayers = layers;
    const preview = document.getElementById('obEraPreview');
    const err = document.getElementById('obEraError');
    const { lo, hi } = _obEraRange();
    const total = _obToTotalYears(layers);
    let msg = '';
    if (total === null) msg = '八层坐标无效';
    else if (total < lo) msg = '早于应物诞生锚（大荒历' + Math.floor(lo + 1) + '年）——不可选';
    else if (total > hi) msg = '晚于游戏开场（大荒历' + Math.floor(hi + 1) + '年）——不可选';
    if (preview) preview.textContent = msg ? '' : ('将写入：' + _obEraLabelFromLayers(layers));
    // ★Y-5e P3 F2：预览文案统一取整（_obEraLabelFromLayers 内已 floor；此处保留原样）
    if (err) { err.hidden = !msg; err.textContent = msg; }
    const slider = document.getElementById('obEraSlider');
    if (slider && !msg) slider.value = String(total);
    const label = document.getElementById('obEraSliderLabel');
    if (label) label.textContent = msg ? '' : ('大荒历' + Math.floor(total + 1) + '年');
    const btn = document.querySelector('#obEraPanel [data-action="obEraConfirm"]');
    if (btn) btn.disabled = !!msg;
    return !msg;
}
function _obEraPanelOpen(row, side) {
    const key = row + ':' + side;
    let layers = obState.bearerCoords[key];
    if (!layers) {
        if (row === 'new') {
            const el = document.getElementById(side === 'from' ? 'obBearerNewFrom' : 'obBearerNewTo');
            const txt = el ? String(el.value || '').trim() : '';
            layers = _obParseEraText(txt);
        } else {
            const idx = parseInt(row, 10);
            const b = obState.bearerHistory[idx] || {};
            layers = (side === 'from' ? b.fromTime : b.toTime) || _obParseEraText(side === 'from' ? b.from : b.to);
        }
    }
    if (!layers) layers = { ...(obState.form.birthTime || obState.form.huangji || { origin: 1, epoch: 1, cycle: 1, era: 1, year: 1, month: 1, day: 1, hour: 0 }) };
    obState.__eraRow = String(row); obState.__eraSide = side; obState.__eraLayers = { ...layers };
    const panel = _obEraPanelEnsure();
    const tgt = document.getElementById('obEraPanelTarget');
    if (tgt) tgt.textContent = '→ 承载' + (side === 'from' ? '起' : '止') + '（第' + (row === 'new' ? '新' : (parseInt(row, 10) + 1)) + '条）';
    panel.hidden = false;
    _obEraPanelRender();
}
/** 文本→八层：支持「大荒历3220年」与八层对象；解析不了 ⇒ null（不臆造） */
function _obParseEraText(txt) {
    if (!txt) return null;
    if (typeof txt === 'object') return txt;
    const m = String(txt).match(/大荒历\s*(\d+)\s*年/);
    if (!m) return null;
    return _obFromTotalYears(Number(m[1]) - 1);
}
function _obEraPanelClose() {
    const panel = document.getElementById('obEraPanel');
    if (panel) panel.hidden = true;
    obState.__eraRow = null; obState.__eraSide = null; obState.__eraLayers = null;
}
function _obEraPanelConfirm() {
    if (!_obEraPanelUpdatePreview()) return;
    const row = obState.__eraRow, side = obState.__eraSide;
    const layers = { ...obState.__eraLayers };
    const text = _obEraLabelFromLayers(layers);
    if (row === 'new') {
        const el = document.getElementById(side === 'from' ? 'obBearerNewFrom' : 'obBearerNewTo');
        if (el) el.value = text;
    } else {
        const idx = parseInt(row, 10);
        const rowEl = document.querySelector('[data-bearer-row][data-bearer-index="' + idx + '"]');
        const el = rowEl ? rowEl.querySelector('[data-bearer-field="' + side + '"]') : null;
        if (el) el.value = text;
        // ★Y-5e P3 F9：既有行也要**同步 state**（否则重渲染后文本/坐标脱同步）
        if (obState.bearerHistory[idx]) obState.bearerHistory[idx][side + 'Time'] = layers;
    }
    obState.bearerCoords[row + ':' + side] = layers;
    _obMarkDirty();
    _obEraPanelClose();
    _obToast('已写入年代（' + text + '·坐标已带）', 'success');
}

function _obBuildEraPresets() {
    const list = [];
    list.push({
        key: 'object-current',
        label: `本物当前值：${_obHuangjiLabel(obState.form.huangji)}`,
        huangji: { ...obState.form.huangji }
    });
    if (obState.eraSources.saveGameTime) {
        list.push({
            key: 'save-time',
            label: `本档当前时：${_obHuangjiLabel(obState.eraSources.saveGameTime)}`,
            huangji: obState.eraSources.saveGameTime
        });
    }
    if (obState.eraSources.worldStart) {
        list.push({
            key: 'world-start',
            label: `世界起点（历法 startTime）：${_obHuangjiLabel(obState.eraSources.worldStart)}`,
            huangji: obState.eraSources.worldStart
        });
    }
    const carriers = [];
    (obState.objects || []).forEach(o => {
        const h = _obExtractHuangji(o.birthTime);
        if (h) carriers.push({ src: '应物', name: o.name || o.objectId || '', huangji: h });
    });
    (obState.characters || []).forEach(c => {
        const h = _obExtractHuangji(c.mingPan?.birthTime || c.birthTime || c.congenital?.birthTime);
        if (h) carriers.push({ src: '角色', name: c.name || '', huangji: h });
    });
    (obState.factions || []).forEach(fct => {
        const h = _obExtractHuangji(fct.foundingTime);
        if (h) carriers.push({ src: '势力', name: fct.name || '', huangji: h });
    });
    (obState.scenes || []).forEach(sc => {
        const h = _obExtractHuangji(sc.birthTime);
        if (h) carriers.push({ src: '场景', name: sc.sceneName || sc.sceneId || '', huangji: h });
    });
    carriers.slice(0, 20).forEach((c, i) => {
        list.push({
            key: `carrier-${i}`,
            label: `${c.src}·${c.name}：${_obHuangjiLabel(c.huangji)}`,
            huangji: c.huangji
        });
    });
    return list;
}

/** 拉「常用年代」的两个异步来源：本档当前时（user/saves/:id·只回本人档）+ 世界起点（calendar）
 *  ★顺带装载势力列表（承载者候选与年代聚合共用一份·只拉一次）。 */
async function _obLoadEraSources() {
    const sidAtStart = obState.saveId || '';
    const out = { saveGameTime: null, worldStart: null };

    try {
        const r = await ObjectAPI.calendar(obState.gameId);
        const cal = (r && r.success && r.data) ? r.data : null;
        if (cal) out.worldStart = _obExtractHuangji(cal.startTime || {});
    } catch (err) {
        console.warn('[Objects] 历法起点读取失败（世界起点选项缺席）:', err.message);
    }

    if (obState.saveId) {
        try {
            const r = await ObjectAPI.userSave(obState.saveId);
            const save = (r && r.success && r.data) ? r.data : null;
            const ws = (save && save.data && save.data.worldState) || null;
            out.saveGameTime = _obExtractHuangji(ws?.gameTime || ws?.time || ws || {});
        } catch (err) {
            // ★跨用户档读不到（/user/saves 只回本人档）⇒ 该项**诚实缺席**，不编造
            console.warn('[Objects] 本档当前时不可读（非本人档）⇒「本档当前时」选项缺席:', err.message);
        }
    }

    if (!Array.isArray(obState.factions) || obState.factions.length === 0) {
        try {
            const r = await ObjectAPI.factions(obState.gameId);
            const rows = (r && r.success && Array.isArray(r.data)) ? r.data : [];
            obState.factions = rows;
            if (obState.candidateCache.faction === null) {
                obState.candidateCache.faction = rows
                    .map(f => ({ value: String(f._id || ''), label: f.name || String(f._id || '') }))
                    .filter(x => x.value);
            }
        } catch (err) {
            console.warn('[Objects] 势力列表读取失败（候选与年代聚合缺席）:', err.message);
        }
    }

    // ★已被更新的切档请求取代 ⇒ **不写回**（否则旧档的"本档当前时"会覆盖新档）
    if (sidAtStart !== (obState.saveId || '')) return;

    obState.eraSources = out;
    _obRenderEraPreset();
    _obRefreshEraHintSelects();
}

/** 就地补「＋ 添加承载」的 from/to 常用年代下拉（这两个源是异步到的·首渲染时只有示例口径）
 *  ★Y-5d 件②：本下拉是「插入…」入口（选中即写文本一次并复位），占位项不再叫「常用年代」。 */
function _obRefreshEraHintSelects() {
    ['obBearerNewFromSel', 'obBearerNewToSel'].forEach(id => {
        const sel = document.getElementById(id);
        if (!sel) return;
        const keep = sel.value;
        sel.innerHTML = `<option value="">插入…</option>` + _obEraHintOptionsHtml(keep);
        if (keep) sel.value = keep;
    });
}

/** 应用一个「常用年代」→ 填八格（并标 dirty） */
function _obApplyEraPreset(key) {
    const p = (obState.eraPresets || []).find(x => x.key === key);
    if (!p) return;
    OB_HUANGJI_LEVELS.forEach(lv => {
        const el = document.getElementById(`obHj_${lv.key}`);
        const v = Number(p.huangji[lv.key] ?? (lv.key === 'hour' ? 0 : 1));
        if (el) el.value = String(v);
        obState.form.huangji[lv.key] = v;
    });
    _obMarkDirty();
    _obToast('已按「常用年代」填入八格（记得保存）', 'success');
}

/** 清空八格（交给作者重填·保存时按 Joi 边界兜底） */
function _obClearEraGrid() {
    OB_HUANGJI_LEVELS.forEach(lv => {
        const el = document.getElementById(`obHj_${lv.key}`);
        if (el) el.value = '';
        obState.form.huangji[lv.key] = (lv.key === 'hour' ? 0 : 1);
    });
    _obMarkDirty();
    _obToast('八格已清空（保存时按边界兜底填 1/0）', 'info');
}

// ─── ④ dirty 与切档重载（件① 红线：切档不静默丢弃未保存编辑） ─────────

/** 标记表单已被改动（切档前据此 confirm） */
function _obMarkDirty() {
    obState.dirty = true;
}

/** 清 dirty（表单回填 / 保存成功 / 新建重置后调用） */
function _obClearDirty() {
    obState.dirty = false;
}

/** 切档重载：重拉列表（带 saveId）→ 重走详情口（带 saveId）→ 重渲染
 *  ★判据：列表口 `_instance` 有 fallback、详情口无 ⇒ badge 只认「详情口」，故必须重走 detail。
 *  ★并发：连点/连切时**只让最后一次生效**（`_obReloadSeq`·否则两次重载交错 ⇒ 列表/详情/六象
 *    可能各自来自不同档，属"静默串味"）。`#objectsPanelContainer[data-ob-save-loaded]` 是
 *    「重载已完成」的**可观察判据**（实测与自动化共用·不参与渲染）。 */
async function _obReloadAll() {
    obState.reloadSeq = (obState.reloadSeq || 0) + 1;
    const seq = obState.reloadSeq;
    const stale = () => seq !== obState.reloadSeq;
    _obShowLoading(true);
    try {
        await _obRefreshList();
        if (stale()) return;
        if (obState.editingId && obState.objects.some(o => o._id === obState.editingId)) {
            await obSelectObject(obState.editingId);
        } else {
            obState.editingId = null;
            obState.current = null;
            _obRenderPlaceholder();
        }
        if (stale()) return;
        _obRenderObjectList();
        await _obLoadEraSources();
        if (stale()) return;
        _obRenderSavePicker();
        _obMarkSaveLoaded();
        _obToast(obState.saveId
            ? `已切到档级视图：${_obSaveBadgeText()}（六象/归属/显象读该档实例）`
            : '已切回模板级（六象/归属/显象读书的模板面）', 'success');
    } catch (err) {
        console.error('[Objects] 切档重载失败:', err);
        _obToast('切档失败: ' + err.message, 'error');
    } finally {
        _obShowLoading(false);
    }
}

/** 落「重载已完成」标记（实测/自动化等待用；值 = 当前 saveId，模板级为空串） */
function _obMarkSaveLoaded() {
    const host = document.getElementById('objectsPanelContainer');
    if (host) host.dataset.obSaveLoaded = obState.saveId || '';
}

/** 存档选择器 change 入口（dirty ⇒ 原生 confirm 拦截·令 §一 红线） */
async function obOnSavePickerChange(value) {
    const next = value || '';
    if (next === (obState.saveId || '')) return;
    if (obState.dirty) {
        const ok = window.confirm(
            '当前应物有未保存的修改，切换存档视图会丢弃这些修改。\n\n'
            + '确定：丢弃并切换 ／ 取消：留在当前档继续编辑'
        );
        if (!ok) {
            _obRenderSavePicker();     // 选择器回到原档（不改 obState）
            return;
        }
    }
    _obSyncSaveId(next);
    await _obReloadAll();
}

/** 「🔄 刷新档列表」入口 */
async function obRefreshSaves() {
    await _obLoadSaves();
    _obToast(`存档列表已刷新（${(obState.saves || []).length} 个档）`, 'success');
}

// ============================================================================
// 六、交互（全部走 data-action 委托；零内联事件）
// ============================================================================

/**
 * 安装 document 级委托（幂等）
 * ★这是 BUG-01 的**病根修复**：绑定不再依赖「元素此刻是否存在」。
 */
function _obBindDelegation() {
    if (obState.delegationBound || typeof document === 'undefined') return;
    obState.delegationBound = true;
    document.addEventListener('click', _obOnDocumentClick);
    document.addEventListener('change', _obOnDocumentChange);
    document.addEventListener('input', _obOnDocumentInput);
}

/** click 委托：所有 data-action 按钮/卡片统一入口 */
function _obOnDocumentClick(e) {
    const target = e.target;
    const el = (target && typeof target.closest === 'function') ? target.closest('[data-action]') : null;
    if (!el) return;
    const action = el.dataset.action;
    const objectId = el.dataset.objectId || '';

    switch (action) {
        case 'obCreateNew':
            obCreateNew();
            break;
        case 'selectObject':
            if (objectId) obSelectObject(objectId);
            break;
        case 'saveObject':
            obSave();
            break;
        case 'deleteObject':
            obDelete();
            break;
        case 'obTab':
            obSwitchTab(el.dataset.tab);
            break;
        case 'obToggleSection':
            obToggleSection(el);
            break;
        case 'selectTrigram':
            if (el.dataset.trigramType === 'upper') obSelectUpper(el.dataset.trigram);
            else if (el.dataset.trigramType === 'lower') obSelectLower(el.dataset.trigram);
            break;
        case 'loadObjectHistory':
            obLoadHistory();
            break;
        case 'showOwnershipDialog':
            if (objectId) obShowOwnershipDialog(objectId);
            break;
        case 'obEnsureSaveInstances':
            obEnsureSaveInstances();
            break;
        case 'obEraOpen':
            _obEraPanelOpen(el.dataset.eraRow, el.dataset.eraSide);
            break;
        case 'obEraConfirm':
            _obEraPanelConfirm();
            break;
        case 'obEraCancel':
            _obEraPanelClose();
            break;
        case 'obBearerAdd':
            obBearerAdd();
            break;
        case 'obBearerRemove':
            obBearerRemove(parseInt(el.dataset.index, 10));
            break;
        case 'obOpenBeadEditor':
            obOpenBeadEditor();
            break;
        // ── Y-5b 新增动作 ──
        case 'obRefreshSaves':
            obRefreshSaves();
            break;
        case 'obHuangjiClear':
            _obClearEraGrid();
            break;
        default:
            break;
    }
}

/** change 委托：radio / checkbox / select */
function _obOnDocumentChange(e) {
    const t = e.target;
    if (!t) return;

    // ★Y-5c 件④：候选过滤框的 change（失焦）不写表单、不置 dirty
    if (t.dataset && t.dataset.role === 'cand-filter') return;

    // ★Y-5b：编辑面内的任何改动 = dirty（切档前据此 confirm；侧栏控件不参与）
    if (typeof t.closest === 'function' && t.closest('#objectEditor')) _obMarkDirty();

    // ── Y-5b 切档器（侧栏·不算编辑） ──
    if (t.id === 'obSavePicker') { obOnSavePickerChange(t.value); return; }
    // ── Y-5b「常用年代」→ 八格 ──
    if (t.id === 'obHuangjiPreset') { if (t.value) _obApplyEraPreset(t.value); return; }
    // ── Y-4c 物之名：kind 联动 factionId 行显示 ──
    if (t.id === 'obFameScopeKind') {
        const row = document.getElementById('obFameScopeFactionRow');
        if (row) row.style.display = t.value === 'faction' ? 'block' : 'none';
        return;
    }
    // ── Y-5e 年代面板：快捷来源 → 八格 ──
    if (t.id === 'obEraPresetSel') {
        if (t.value) {
            const pr = _obBuildEraPresets().find(x => x.key === t.value);
            if (pr) { obState.__eraLayers = { ...pr.huangji }; _obEraPanelRender(); }
        }
        return;
    }
    // ── Y-5b 承载链「＋ 添加承载」的联动三件 ──
    if (t.id === 'obBearerNewType') {
        _obResetCandFilter('obBearerNewPick');   // ★Y-5c：换候选源 ⇒ 清旧过滤
        _obPopulateAddPick().catch(err => console.warn('[Objects] 候选联动失败:', err.message));
        return;
    }
    if (t.id === 'obBearerNewPick') {
        if (t.value) {
            const idEl = document.getElementById('obBearerNewId');
            if (idEl) idEl.value = t.value;
        }
        return;
    }
    if (t.id === 'obBearerNewFromSel' || t.id === 'obBearerNewToSel') {
        // ★Y-5d 件②：「插入…」= 只把文本写进对应输入框一次，随后下拉复位
        //   （复位是语义的一部分：留着一个选中值会让作者以为这是必填/绑定字段）
        const target = document.getElementById(t.id === 'obBearerNewFromSel' ? 'obBearerNewFrom' : 'obBearerNewTo');
        const v = t.value;
        if (v && target) target.value = v;
        t.value = '';
        return;
    }
    if (t.id === 'obBearerNewSceneSel') {
        if (t.value) {
            const target = document.getElementById('obBearerNewScene');
            if (target) target.value = t.value;
        }
        return;
    }
    // ── Y-5b 承载链行内：类型联动候选 / 候选写 bearerId / 年代写 from|to / 场景写 sceneId ──
    if (t.dataset && t.dataset.bearerRowType !== undefined) {
        const row = t.closest('[data-bearer-row]');
        const idx = row ? parseInt(row.dataset.bearerIndex, 10) : NaN;
        if (row && !isNaN(idx)) {
            obState.bearerHistory = _obCollectBearer();   // 先把就地编辑收进 state（切类型不丢别行内容）
            _obPopulateRowPick(row, idx).catch(err => console.warn('[Objects] 行内候选联动失败:', err.message));
        }
        return;
    }
    if (t.dataset && t.dataset.bearerPick !== undefined) {
        const row = t.closest('[data-bearer-row]');
        const idEl = row ? row.querySelector('[data-bearer-field="bearerId"]') : null;
        if (idEl && t.value) idEl.value = t.value;
        return;
    }
    if (t.dataset && t.dataset.bearerTime !== undefined) {
        // ★Y-5d 件②：行内「插入…」同理 —— 写一次文本，下拉立刻复位（数据仍是字符串）
        const row = t.closest('[data-bearer-row]');
        const field = t.dataset.bearerTimeField;
        const el = row ? row.querySelector(`[data-bearer-field="${field}"]`) : null;
        const v = t.value;
        if (el && v) el.value = v;
        t.value = '';
        return;
    }
    if (t.dataset && t.dataset.bearerScenePick !== undefined) {
        const row = t.closest('[data-bearer-row]');
        const el = row ? row.querySelector('[data-bearer-field="sceneId"]') : null;
        if (el && t.value) el.value = t.value;
        return;
    }

    if (t.name === 'obElement' && t.checked) { obOnElementChange(t.value); return; }
    if (t.name === 'obFormType' && t.checked) { obOnFormTypeChange(t.value); return; }
    if (t.name === 'obPotential' && t.checked) { obOnShiChange(t.value); return; }
    if (t.id === 'obInitialOwnerType') { obOnOwnerTypeChange(t.value); return; }
    if (t.id === 'obInitialOwnerId') { obState.form.initialOwnerId = t.value || ''; return; }
    if (t.id === 'obElementOverride') { obToggleElementOverride(t.checked); return; }
    if (t.id === 'obIsVisible') { obState.form.isVisible = !!t.checked; return; }
    if (t.id === 'obShowHidden') { obState.showHidden = !!t.checked; _obRenderObjectList(); return; }
    if (t.id === 'obDefaultScene') { obState.form.defaultSceneId = t.value || ''; return; }
    if (t.id === 'obCurrentScene') { obState.form.currentSceneId = t.value || ''; return; }
}

/** input 委托：六爻叙事 / 搜索框 / 候选过滤 */
function _obOnDocumentInput(e) {
    const t = e.target;
    if (!t) return;

    // ★Y-5c 件④：候选过滤框只筛 options（★必须在 dirty 判定之前：过滤不算改表单）
    if (t.dataset && t.dataset.role === 'cand-filter') { _obFilterCandidates(t); return; }

    // ★Y-5b：编辑面内打字 = dirty（侧栏搜索框不算编辑）
    if (typeof t.closest === 'function' && t.closest('#objectEditor')) _obMarkDirty();

    // ── Y-5e 年代面板：滑块 ↔ 八格联动 ──
    if (t.id === 'obEraSlider') {
        obState.__eraLayers = _obFromTotalYears(Number(t.value));
        _obEraPanelRender();
        return;
    }
    if (t.dataset && t.dataset.eraField) {
        _obEraPanelUpdatePreview();
        return;
    }
    if (t.dataset && t.dataset.action === 'obYaoInput') {
        const index = parseInt(t.dataset.yaoIndex, 10);
        if (!isNaN(index) && obState.sixYao[index]) {
            obState.sixYao[index].narrative = t.value;
        }
        return;
    }
    if (t.id === 'obSearchInput') {
        obState.search = t.value || '';
        // 列表过滤不重建编辑器（避免打断作者正在编辑的字段）
        window.clearTimeout(obState._searchTimer);
        obState._searchTimer = window.setTimeout(() => { _obRenderObjectList(); }, 120);
    }
}

/** 选中应物 → 详情口渲染（BUG-01/BUG-07 主路径） */
async function obSelectObject(objectId) {
    obState.saveId = _obGetSaveId();
    obState.editingId = objectId;
    _obRenderObjectList();       // 立即高亮

    // 列表回退副本
    const fallback = obState.objects.find(o => o._id === objectId) || null;

    // ★走详情口（P1 §1.3：旧版从不走详情口，只吃列表内存副本）
    let detail = null;
    try {
        const r = await ObjectAPI.detail(objectId);
        if (r && r.success && r.data) detail = r.data;
    } catch (err) {
        console.warn('[Objects] 详情口失败，回退列表副本:', err.message);
    }

    const obj = detail || fallback;
    if (!obj) {
        _obToast('应物未找到（详情口与列表均无此件）', 'error');
        return;
    }
    obState.current = obj;

    // 详情口带回的真数据合并回列表（避免列表与详情两套口径；`_instance` 以详情口为准）
    if (detail && fallback) {
        Object.assign(fallback, detail);
        if (detail._instance === null) fallback._instance = null;
    }

    // 右/下面板联动（写死契约·两路都给：事件契约 + 旧直接调用）
    _obDispatchRightPanel(obj);

    // 回填表单 + 渲染
    _obFillForm(obj);
    _obRenderEditor(obj);

    // 档级易主史（有 saveId 才拉）
    if (obState.saveId && obj._id) {
        _obLoadOwnershipHistory(obj._id);
    }
}

/** 派发 `settings:rightPanel:selectObject`（监听者：right-panel:287 / bottom-panel:225）
 *  ★同时保留旧 `window.settingsRightPanel.selectObject()` 直调（P1 记录的真实调用点 :480），
 *    两者都发不会重复渲染（selectObject 幂等）。 */
function _obDispatchRightPanel(obj) {
    const detail = {
        type: 'object',
        title: obj.name || '未命名应物',
        icon: '📦',
        data: obj
    };
    try {
        window.dispatchEvent(new CustomEvent('settings:rightPanel:selectObject', { detail }));
    } catch (err) {
        console.warn('[Objects] rightPanel 事件派发失败:', err.message);
    }
    if (window.settingsRightPanel && typeof window.settingsRightPanel.selectObject === 'function') {
        window.settingsRightPanel.selectObject(detail);
    }
}

/** 详情 → 表单回填 */
function _obFillForm(obj) {
    const c = obj.congenital || {};
    const f = obState.form;

    f.name = obj.name || '';
    f.element = c.element || '金';
    f.formType = c.formType || 'tangible';

    // 本铸卦（兼容旧格式：hexagram 可能是字符串）
    const hex = c.hexagram;
    if (typeof hex === 'string') {
        f.upperTrigram = c.upperTrigram || hex || '乾';
        f.lowerTrigram = c.lowerTrigram || hex || '乾';
    } else if (hex && typeof hex === 'object') {
        f.upperTrigram = hex.upperTrigram || '乾';
        f.lowerTrigram = hex.lowerTrigram || '乾';
    } else {
        f.upperTrigram = '乾';
        f.lowerTrigram = '乾';
    }

    // 皇极锚（八层·BUG-04 已修）
    const bt = obj.birthTime || {};
    f.huangji = {
        origin: Number(bt.origin) || 1,
        epoch: Number(bt.epoch) || 1,
        cycle: Number(bt.cycle) || 1,
        era: Number(bt.era) || 1,
        year: Number(bt.year) || 1,
        month: Number(bt.month) || 1,
        day: Number(bt.day) || 1,
        hour: bt.hour === 0 || bt.hour ? Number(bt.hour) : 0
    };

    // 象位势（兼容旧数据：旧版可能是"潜/见/惕/跃/飞/亢"）
    const pot = c.potential || '初';
    if (OB_SHI_OPTIONS.some(s => s.key === pot)) {
        f.potential = pot;
        f.potentialCustom = '';
    } else {
        f.potential = '自定义';
        f.potentialCustom = pot;
    }

    f.hexagramTextOriginal = c.hexagramText?.original || '';
    f.hexagramTextTranslation = c.hexagramText?.translation || '';

    // 六爻（旧数据无 sixYao ⇒ 按卦生成空爻位）
    obState.sixYao = (Array.isArray(c.sixYao) && c.sixYao.length === 6)
        ? c.sixYao.map(y => ({ position: y.position || '', narrative: y.narrative || '' }))
        : deriveObjectSixYao(f.upperTrigram, f.lowerTrigram);

    // 先天炁是否手动覆盖
    const derivedElement = _obGetWuxing(f.upperTrigram) || '金';
    obState.elementOverride = (c.element || '') !== derivedElement;

    // 位置 / 归属 / 显象
    f.defaultSceneId = obj.defaultSceneId || '';
    f.currentSceneId = obj.currentSceneId || '';
    f.currentLocation = obj.currentLocation || '';
    f.initialOwnerId = obj.initialOwnerId || '';
    f.initialOwnerType = obj.initialOwnerType || 'unowned';
    f.isVisible = obj.isVisible !== false;

    // 承载链（模板级·整链）
    obState.form.fameScope = obj.fameScope && obj.fameScope.kind
        ? { kind: obj.fameScope.kind, factionId: obj.fameScope.factionId || '' }
        : { kind: '', factionId: '' };
    obState.bearerHistory = (Array.isArray(obj.bearerHistory) ? obj.bearerHistory : []).map(b => ({
        bearerType: b.bearerType || 'character',
        bearerId: b.bearerId || '',
        from: b.from || '',
        to: b.to || '',
        sceneId: b.sceneId || '',
        note: b.note || ''
    }));

    // ★Y-5b：回填后即视为「无未保存修改」（切档拦截判据复位）
    _obClearDirty();
}

/** 新建应物 */
function obCreateNew() {
    obState.editingId = null;
    obState.current = null;
    _obResetForm();
    _obRenderObjectList();
    _obRenderEditor(null);
    // 新建时默认落在「三定」
    obSwitchTab('sanding');
    const nameEl = document.getElementById('obName');
    if (nameEl) {
        nameEl.focus();
        nameEl.scrollIntoView({ block: 'center' });
    }
}

/** 重置表单 */
function _obResetForm() {
    obState.form = {
        name: '',
        element: '金',
        upperTrigram: '乾',
        lowerTrigram: '乾',
        huangji: { origin: 1, epoch: 1, cycle: 1, era: 1, year: 1, month: 1, day: 1, hour: 0 },
        potential: '初',
        potentialCustom: '',
        formType: 'tangible',
        defaultSceneId: '',
        currentSceneId: '',
        currentLocation: '',
        initialOwnerId: '',
        initialOwnerType: 'unowned',
        isVisible: true,
        hexagramTextOriginal: '',
        hexagramTextTranslation: '',
        fameScope: { kind: '', factionId: '' },   // ★Y-4c 物之名（新建默认未设）
    };
    obState.sixYao = deriveObjectSixYao('乾', '乾');
    obState.bearerHistory = [];
    obState.elementOverride = false;
    _obClearDirty();          // ★Y-5b：新建即空表单，不算「未保存修改」
}

/** 切换 tab（只翻 class·不重渲染 ⇒ 输入值不丢） */
function obSwitchTab(tabKey) {
    if (!OB_TABS.some(t => t.key === tabKey)) return;
    obState.activeTab = tabKey;
    document.querySelectorAll('.ob-tabs .tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === tabKey);
    });
    document.querySelectorAll('[data-tab-panel]').forEach(panel => {
        panel.classList.toggle('active', panel.dataset.tabPanel === tabKey);
    });
}

/** 折叠/展开 config-section（BUG-01 验收：body display 翻转） */
function obToggleSection(headerEl) {
    const section = headerEl && headerEl.closest
        ? headerEl.closest('.config-section')
        : null;
    if (!section) return;
    const collapsed = section.classList.toggle('ob-collapsed');
    const caret = section.querySelector('.ob-toggle-caret');
    if (caret) caret.textContent = collapsed ? '▸' : '▾';
}

/** 选择上卦 */
function obSelectUpper(name) {
    _obSyncSixYaoFromDom();
    obState.form.upperTrigram = name;
    _obRenderTrigramSelectors();
    _obUpdateHexResult();
    _obDeriveElement();
    _obSyncSixYaoPositions();
    _obRenderYaoEditor();
    _obMarkDirty();
}

/** 选择下卦 */
function obSelectLower(name) {
    _obSyncSixYaoFromDom();
    obState.form.lowerTrigram = name;
    _obRenderTrigramSelectors();
    _obUpdateHexResult();
    _obDeriveElement();
    _obSyncSixYaoPositions();
    _obRenderYaoEditor();
    _obMarkDirty();
}

/** 把当前 DOM 里的六爻叙事同步回 obState（切卦前保内容） */
function _obSyncSixYaoFromDom() {
    document.querySelectorAll('[data-action="obYaoInput"]').forEach(el => {
        const index = parseInt(el.dataset.yaoIndex, 10);
        if (!isNaN(index) && obState.sixYao[index]) {
            obState.sixYao[index].narrative = el.value;
        }
    });
}

/** 同步六爻爻位名（保留作者已写叙事） */
function _obSyncSixYaoPositions() {
    const newYao = deriveObjectSixYao(obState.form.upperTrigram, obState.form.lowerTrigram);
    obState.sixYao = newYao.map((newY, i) => ({
        position: newY.position,
        narrative: (obState.sixYao[i] || {}).narrative || ''
    }));
}

/** 根据所选卦象自动推导先天炁 */
function _obDeriveElement() {
    if (obState.elementOverride) return;
    const upperWx = _obGetWuxing(obState.form.upperTrigram);
    const lowerWx = _obGetWuxing(obState.form.lowerTrigram);
    obState.form.element = upperWx || lowerWx || '金';
    const radios = document.getElementsByName('obElement');
    for (const r of radios) { r.checked = (r.value === obState.form.element); }
    const hint = document.getElementById('obElementHint');
    if (hint) {
        hint.style.display = 'block';
        const textEl = hint.querySelector('.object-hint-text');
        if (textEl) {
            textEl.textContent = `由 ${obState.form.upperTrigram}卦 自动推导为「${obState.form.element}炁」，可手动选择覆盖`;
        }
    }
}

/** 先天炁手动变更 */
function obOnElementChange(wx) {
    obState.form.element = wx;
    if (!obState.elementOverride) {
        obState.elementOverride = true;
        const cb = document.getElementById('obElementOverride');
        if (cb) cb.checked = true;
        const hint = document.getElementById('obElementHint');
        if (hint) hint.style.display = 'none';
    }
}

/** 切换「手动覆盖」 */
function obToggleElementOverride(checked) {
    obState.elementOverride = !!checked;
    const hint = document.getElementById('obElementHint');
    if (hint) hint.style.display = checked ? 'none' : 'block';
    if (!checked) _obDeriveElement();
}

/** 物态分类变更（BUG-03）
 *  ★顺带把「显象」tab 的只读摘要同步（否则切 tab 会看到旧物态，属静默不一致） */
function obOnFormTypeChange(value) {
    obState.form.formType = (value === 'intangible') ? 'intangible' : 'tangible';
    const badge = document.querySelector('[data-tab-panel="visible"] .ob-readonly-row .object-formType-badge');
    if (badge) {
        const intangible = obState.form.formType === 'intangible';
        badge.className = `object-formType-badge ${intangible ? 'formType-intangible' : 'formType-tangible'}`;
        badge.textContent = intangible ? '🔮 无形之物' : '📦 有形之物';
    }
}

/** 象位势变更 */
function obOnShiChange(key) {
    obState.form.potential = key;
    const customInput = document.getElementById('obPotentialCustom');
    if (customInput) customInput.style.display = key === '自定义' ? 'block' : 'none';
}

/** 初始归属类型变更（Y-5b 件③：候选按 character / player / world 三支联动·不扩 enum） */
function obOnOwnerTypeChange(type) {
    obState.form.initialOwnerType = type;
    _obResetCandFilter('obInitialOwnerId');      // ★Y-5c：归属类型换支 ⇒ 清旧过滤
    _obSyncOwnerSelect(type, '');
    const sel = document.getElementById('obInitialOwnerId');
    obState.form.initialOwnerId = sel ? (sel.value || '') : '';
    _obMarkDirty();
}

// ─── 承载链交互 ───────────────────────────────────────────────────────

/** 从 DOM 采集承载链（DOM 为编辑中的权威；行数=0 时退回 obState） */
function _obCollectBearer() {
    const rows = document.querySelectorAll('[data-bearer-row]');
    if (!rows || rows.length === 0) return Array.isArray(obState.bearerHistory) ? obState.bearerHistory.slice() : [];
    return Array.from(rows).map(row => {
        const get = (field) => {
            const el = row.querySelector(`[data-bearer-field="${field}"]`);
            return el ? String(el.value || '').trim() : '';
        };
        const rowIndex = row.getAttribute('data-bearer-index');
        const prev = (obState.bearerHistory || [])[Number(rowIndex)] || {};
        const pick = (side) => (obState.bearerCoords && obState.bearerCoords[Number(rowIndex) + ':' + side]) || prev[side + 'Time'] || undefined;
        return {
            bearerType: get('bearerType'),
            bearerId: get('bearerId'),
            from: get('from'),
            to: get('to'),
            fromTime: pick('from'),
            toTime: pick('to'),
            sceneId: get('sceneId'),
            note: get('note')
        };
    });
}

/** 添加一条承载（★Y-5b：类型→候选联动，候选写入 bearerId；手写仍是权威） */
function obBearerAdd() {
    const typeEl = document.getElementById('obBearerNewType');
    const pickEl = document.getElementById('obBearerNewPick');
    const idEl = document.getElementById('obBearerNewId');
    let bearerId = idEl ? idEl.value.trim() : '';
    // 候选已选而 ID 空 ⇒ 用候选值兜底（"选了候选就能加"）
    if (!bearerId && pickEl && pickEl.value) bearerId = String(pickEl.value);
    if (!bearerId) {
        _obToast('请填写承载者 ID（bearerId 必填）', 'error');
        if (idEl) idEl.focus();
        return;
    }
    // 先把现有行（可能已被就地编辑）收进 state，再追加
    obState.bearerHistory = _obCollectBearer();
    const read = (id) => {
        const el = document.getElementById(id);
        return el ? String(el.value || '').trim() : '';
    };
    obState.bearerHistory.push({
        bearerType: typeEl ? typeEl.value : 'character',
        bearerId,
        from: read('obBearerNewFrom'),
        to: read('obBearerNewTo'),
        fromTime: (obState.bearerCoords['new:from'] || undefined),
        toTime: (obState.bearerCoords['new:to'] || undefined),
        sceneId: read('obBearerNewScene'),
        note: read('obBearerNewNote')
    });
    delete obState.bearerCoords['new:from'];
    delete obState.bearerCoords['new:to'];
    _obRenderBearerTimeline();
    // 清空新增表单（保留类型与候选，方便连续录入）
    ['obBearerNewId', 'obBearerNewFrom', 'obBearerNewTo', 'obBearerNewScene', 'obBearerNewNote',
        'obBearerNewFromSel', 'obBearerNewToSel', 'obBearerNewSceneSel'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    _obMarkDirty();
    _obToast('已加入承载链（记得点「保存」整链提交）', 'success');
}

/** 移除一条承载 */
function obBearerRemove(index) {
    if (isNaN(index) || index < 0) return;
    obState.bearerHistory = _obCollectBearer();
    if (index >= obState.bearerHistory.length) return;
    obState.bearerHistory.splice(index, 1);
    // ★Y-5e P3 F9：坐标缓存按行索引 ⇒ 删行后必须左移，否则坐标错挂到下一行
    if (obState.bearerCoords) {
        const shifted = {};
        Object.keys(obState.bearerCoords).forEach(k => {
            const [i, side] = k.split(':');
            if (i === 'new') { shifted[k] = obState.bearerCoords[k]; return; }
            const n = parseInt(i, 10);
            if (n < index) shifted[n + ':' + side] = obState.bearerCoords[k];
            else if (n > index) shifted[(n - 1) + ':' + side] = obState.bearerCoords[k];
        });
        obState.bearerCoords = shifted;
    }
    _obRenderBearerTimeline();
    _obMarkDirty();
}

// ─── 档级归属 ────────────────────────────────────────────────────────

/** 加载易主史 */
async function _obLoadOwnershipHistory(objectId) {
    const container = document.getElementById('obOwnershipHistory');
    if (!container) return;
    try {
        const result = await ObjectAPI.ownershipHistory(objectId);
        if (result && result.success) {
            container.innerHTML = _obRenderOwnershipHistory(result.data);
        } else {
            container.innerHTML = `<div class="ownership-history-empty">${_obEsc(result?.message || '易主史不可用')}</div>`;
        }
    } catch (err) {
        console.warn('[Objects] 加载易主史失败:', err.message);
        container.innerHTML = '<div class="ownership-history-empty">易主史加载失败</div>';
    }
}

/** 易主史列表 */
function _obRenderOwnershipHistory(history) {
    if (!Array.isArray(history) || history.length === 0) {
        return '<div class="ownership-history-empty">尚无归属变更记录</div>';
    }
    return history.map(h => {
        // ★Y-5d 件①：易主史主显「名字」——`陆苍雪 → 林婉`；取不到名时诚实降级（未知角色 / 本档玩家），
        //   原始 id 退到 `title`（名称主显·ID 副显）。
        const fromInfo = _obOwnerNameInfo(h.previousOwner?.ownerType, h.previousOwner?.ownerId);
        const toInfo = _obOwnerNameInfo(h.ownerType, h.ownerId);
        const from = fromInfo.name || fromInfo.id || '无主';
        const to = toInfo.name || toInfo.id || '无主';
        return `
            <div class="ownership-history-item">
                <span class="ownership-history-time">${_obEsc(_obFormatTime(h.timestamp))}</span>
                <span class="ownership-history-reason">${_obEsc(OB_OWNERSHIP_REASONS[h.reason] || h.reason || '')}</span>
                <span class="ownership-history-from"${fromInfo.id ? ` title="${_obEsc(fromInfo.id)}"` : ''}>${_obEsc(from)}</span>
                <span class="ownership-history-arrow">→</span>
                <span class="ownership-history-to"${toInfo.id ? ` title="${_obEsc(toInfo.id)}"` : ''}>${_obEsc(to)}</span>
            </div>
        `;
    }).join('');
}

/** 打开归属变更对话框（沿用 ModalManager·禁止内联事件） */
function obShowOwnershipDialog(objectId) {
    if (!obState.saveId) {
        _obToast('未绑定存档，无法变更档内归属', 'warning');
        return;
    }
    const obj = obState.current && obState.current._id === objectId
        ? obState.current
        : obState.objects.find(o => o._id === objectId);
    if (!obj) return;

    const ownership = obj._instance?.ownership || {
        ownerType: obj.initialOwnerType || 'unowned',
        ownerId: obj.initialOwnerId || ''
    };

    const html = `
        <div class="ownership-dialog">
            <h4>变更「${_obEsc(obj.name || '应物')}」的档内归属</h4>
            <div class="ownership-dialog-form">
                <label>归属类型</label>
                <select id="obOwnershipType" class="form-input">
                    ${OB_OWNER_TYPES.map(t => `<option value="${t.key}" ${ownership.ownerType === t.key ? 'selected' : ''}>${t.label}</option>`).join('')}
                </select>
                <label>归属者 ID</label>
                <input type="text" id="obOwnershipId" class="form-input" value="${_obEsc(ownership.ownerId || '')}" placeholder="角色 ID / 玩家 ID / 世界 ID">
                <label>变更原因</label>
                <select id="obOwnershipReason" class="form-input">
                    ${Object.keys(OB_OWNERSHIP_REASONS).map(k => `<option value="${k}">${OB_OWNERSHIP_REASONS[k]}</option>`).join('')}
                </select>
                <div class="ownership-dialog-actions">
                    <button type="button" class="btn btn-sm btn-secondary" data-modal-close>取消</button>
                    <button type="button" class="btn btn-sm btn-success" data-modal-save>确认变更</button>
                </div>
            </div>
        </div>
    `;

    if (typeof ModalManager !== 'undefined') {
        ModalManager.open({
            id: 'ownershipDialogOverlay',
            html,
            size: 'md',
            context: { objectId },
            onSave: (ctx) => obSubmitOwnershipChange(ctx.objectId)
        });
    } else {
        console.warn('[Objects] ModalManager 未加载，无法打开归属对话框');
    }
}

/** 提交归属变更 */
async function obSubmitOwnershipChange(objectId) {
    const typeEl = document.getElementById('obOwnershipType');
    const idEl = document.getElementById('obOwnershipId');
    const reasonEl = document.getElementById('obOwnershipReason');
    const target = {
        ownerType: typeEl ? typeEl.value : 'unowned',
        ownerId: idEl ? idEl.value.trim() : ''
    };
    const reason = reasonEl ? reasonEl.value : 'transfer';

    try {
        const result = await ObjectAPI.changeOwnership(objectId, target, reason);
        if (result && result.success) {
            if (typeof ModalManager !== 'undefined') ModalManager.close('ownershipDialogOverlay');
            _obToast('归属变更成功', 'success');
            await _obRefreshList();
            await obSelectObject(objectId);      // 重新走详情口拿新归属
        } else {
            _obToast(result?.message || '变更失败', 'error');
        }
    } catch (err) {
        console.error('[Objects] 归属变更失败:', err);
        _obToast('变更失败: ' + err.message, 'error');
    }
}

/** 刷新六态历史（服务器）
 *  ★Y-5b 件②：**本档实例**的流转历史住在存档实例里（详情口 `_instance.sixStates.history`），
 *    而 `GET /objects/:id/state-history` 读的是**模板级** `object.sixStates`（无 saveId 参数·后端不动）
 *    ⇒ 本档视图下「刷新」必须重走**详情口**，否则会用模板历史覆盖本档历史（静默串味）。
 *    六象面板全只读（无输入控件）⇒ 只重渲该面板是安全的，不影响别处未保存编辑。 */
async function obLoadHistory() {
    if (!obState.editingId) return;
    try {
        if (obState.saveId && _obInstanceOf(obState.current)) {
            const r = await ObjectAPI.detail(obState.editingId);
            if (r && r.success && r.data) {
                obState.current = r.data;
                const panel = document.querySelector('[data-tab-panel="liuxiang"]');
                if (panel) {
                    const tmp = document.createElement('div');
                    tmp.innerHTML = _obPanelLiuxiang(r.data);
                    panel.replaceWith(tmp.firstElementChild);
                }
                _obToast('本档六象已刷新（详情口实例）', 'success');
                return;
            }
            _obToast('详情口无此件，未能刷新', 'warning');
            return;
        }
        const result = await ObjectAPI.stateHistory(obState.editingId);
        if (result && result.success && result.data) {
            const data = result.data;
            const history = Array.isArray(data) ? data : (data.history || []);
            const listEl = document.getElementById('obHistoryList');
            if (listEl) listEl.innerHTML = _obRenderHistory(history);
            _obToast('六态历史已刷新（模板级）', 'success');
        } else {
            _obToast(result?.message || '六态历史不可用', 'warning');
        }
    } catch (err) {
        console.warn('[Objects] 加载六态历史失败:', err.message);
        _obToast('加载六态历史失败', 'warning');
    }
}

/** 打开潜龙珠编辑器（新窗·不改公共组件） */
function obOpenBeadEditor() {
    const obj = obState.current;
    if (!obj || !obj.objectId) {
        _obToast('尚未保存，无 objectId', 'warning');
        return;
    }
    const url = `qianlong-editor.html?characterId=${encodeURIComponent(obj.objectId)}&ownerType=object&game=${encodeURIComponent(obState.gameId)}`;
    window.open(url, '_blank');
}

// ============================================================================
// 七、保存 / 删除 / 回读校验
// ============================================================================

/** 采集表单 → 服务端 payload（八层 birthTime + 整链 bearerHistory） */
function _obCollectForm() {
    // 先天炁
    let element = obState.form.element;
    const elementRadios = document.getElementsByName('obElement');
    for (const r of elementRadios) { if (r.checked) { element = r.value; break; } }

    // 物态分类
    let formType = obState.form.formType || 'tangible';
    const ftRadios = document.getElementsByName('obFormType');
    for (const r of ftRadios) { if (r.checked) { formType = r.value; break; } }

    // 象位势
    let potential = obState.form.potential;
    const potRadios = document.getElementsByName('obPotential');
    for (const r of potRadios) { if (r.checked) { potential = r.value; break; } }
    if (potential === '自定义') {
        const customEl = document.getElementById('obPotentialCustom');
        potential = (customEl && customEl.value.trim()) || '';
    }

    // 皇极锚（八层·缺省 1/1/1/1/1/1/1/0·按后端 Joi 的 min/max 夹紧，避免"填 0 就 400"）
    const huangji = {};
    OB_HUANGJI_LEVELS.forEach(lv => {
        const el = document.getElementById(`obHj_${lv.key}`);
        const fallback = lv.key === 'hour' ? 0 : 1;
        let v = el ? parseInt(el.value, 10) : NaN;
        if (isNaN(v)) v = fallback;
        if (lv.key === 'hour') v = Math.max(0, Math.min(23, v));
        else if (lv.key === 'month') v = Math.max(1, Math.min(12, v));
        else if (lv.key === 'day') v = Math.max(1, Math.min(30, v));
        else v = Math.max(1, v);
        huangji[lv.key] = v;
    });

    // 位置
    const defaultSceneEl = document.getElementById('obDefaultScene');
    const currentSceneEl = document.getElementById('obCurrentScene');
    const locEl = document.getElementById('obCurrentLocation');

    // 初始归属（★Y-5b：character/player/world 三支都取值——旧版只认 character，会把世界/玩家归属的
    //   ownerId 静默写成空串。四值不扩，unowned 恒空）
    const ownerTypeEl = document.getElementById('obInitialOwnerType');
    const ownerIdEl = document.getElementById('obInitialOwnerId');
    const initialOwnerType = ownerTypeEl ? ownerTypeEl.value : 'unowned';
    const initialOwnerId = (initialOwnerType !== 'unowned' && ownerIdEl)
        ? String(ownerIdEl.value || '').trim()
        : '';

    // 显象
    const visEl = document.getElementById('obIsVisible');
    const isVisible = visEl ? !!visEl.checked : true;

    // 卦辞
    const hexTextOriginal = (document.getElementById('obHexTextOriginal')?.value || '').trim();
    const hexTextTranslation = (document.getElementById('obHexTextTranslation')?.value || '').trim();

    // 本铸卦（完整卦名/符号）
    const opt = _obFindHexagramOption(obState.form.upperTrigram, obState.form.lowerTrigram);
    const core = window.TrigramCore;
    const derivedName = (core && typeof core.deriveHexagramName === 'function')
        ? core.deriveHexagramName(obState.form.upperTrigram, obState.form.lowerTrigram)
        : `${obState.form.upperTrigram}${obState.form.lowerTrigram}`;
    const u = _obTrigramBase().find(t => t.name === obState.form.upperTrigram);
    const l = _obTrigramBase().find(t => t.name === obState.form.lowerTrigram);

    // 六爻：先收 DOM（编辑中的最终值）
    _obSyncSixYaoFromDom();

    return {
        name: (document.getElementById('obName')?.value || '').trim(),
        congenital: {
            hexagram: {
                name: opt?.name || derivedName || '',
                symbol: `${u?.symbol || ''}${l?.symbol || ''}`,
                upperTrigram: obState.form.upperTrigram,
                lowerTrigram: obState.form.lowerTrigram
            },
            hexagramText: { original: hexTextOriginal, translation: hexTextTranslation },
            sixYao: (obState.sixYao || []).map(y => ({ position: y.position || '', narrative: y.narrative || '' })),
            element,
            potential,
            formType
        },
        birthTime: huangji,
        // ★Y-4c 物之名（起点）：空 kind ⇒ undefined（不给旧数据挂空壳）
        fameScope: _obReadFameScopeFromDom(),
        // 模板级承载链（整链·显式逐键）
        // ★Y-5e：整链提交须带**结构化坐标**（fromTime/toTime）；少这一对键 ⇒ 前端选了坐标也会被
        //   载荷映射静默丢（本批实测踩到：面板写入成功但回读无 fromTime）。
        bearerHistory: _obCollectBearer().map(b => ({
            bearerType: b.bearerType,
            bearerId: b.bearerId,
            from: b.from || '',
            to: b.to || '',
            fromTime: b.fromTime || undefined,
            toTime: b.toTime || undefined,
            sceneId: b.sceneId || '',
            note: b.note || ''
        })),
        defaultSceneId: defaultSceneEl ? defaultSceneEl.value : '',
        currentSceneId: currentSceneEl ? currentSceneEl.value : '',
        currentLocation: locEl ? locEl.value.trim() : '',
        initialOwnerId,
        initialOwnerType,
        isVisible,
        gameId: _obGetGameId()
    };
}

/** 保存（新建 POST / 更新 PUT）→ GET /objects 回读校验 */
/** ★Y-4b-2 C 方案：对本档按需补全应物/角色实例容器（只补不改·幂等） */
async function obEnsureSaveInstances() {
    const saveId = _obGetSaveId();
    if (!saveId) { _obToast('请先在左侧选择要绑定的存档', 'error'); return; }
    const ok = window.confirm('对本档补全应物/角色实例容器？（只补不改·幂等；不覆盖已有实例）');
    if (!ok) return;
    try {
        const r = await window.API.post(`/user/saves/${encodeURIComponent(saveId)}/ensure-object-instances`, {});
        if (!r || r.success === false) { _obToast((r && r.message) || "对账失败", "error"); return; }
        const d = r.data || {};
        _obToast(`已对账：应物 ${d.objectCount ?? 0} 件 · 角色 ${d.characterCount ?? 0} 位（再次点击不重复补）`, "success");
        await _obRefreshList();
        if (obState.editingId) await obSelectObject(obState.editingId);
    } catch (err) {
        _obToast("对账失败: " + err.message, "error");
    }
}
async function obSave() {
    obState.saveId = _obGetSaveId();
    const payload = _obCollectForm();

    if (!payload.name) {
        _obToast('请输入应物名称', 'error');
        const nameEl = document.getElementById('obName');
        if (nameEl) nameEl.focus();
        return;
    }

    // 承载链完整性：半截行不静默丢（宁可拦住）
    const badIndex = payload.bearerHistory.findIndex(b => !b.bearerType || !b.bearerId);
    if (badIndex >= 0) {
        _obToast(`承载链第 ${badIndex + 1} 条缺 bearerId——请补全或移除该行`, 'error');
        return;
    }
    // 自定义象位势不能为空（空串会被后端接受但语义为空）
    if (payload.congenital.potential === '') {
        _obToast('「象位势」选自定义时必须填写势态描述', 'error');
        return;
    }

    const wasNew = !obState.editingId;
    const editingId = obState.editingId;
    let savedId = editingId;

    try {
        const result = wasNew
            ? await ObjectAPI.create(payload)
            : await ObjectAPI.update(editingId, payload);

        if (!result || !result.success) {
            _obToast(result?.message || '保存失败', 'error');
            return;
        }

        if (wasNew) {
            savedId = result.data?.id || result.data?._id || null;
            if (!savedId) {
                // 极端情况：后端没回 id ⇒ 用 objectId 从列表找回
                await _obRefreshList();
                const found = obState.objects.find(o => o.name === payload.name);
                savedId = found ? found._id : null;
            }
        } else {
            savedId = result.data?._id || editingId;
        }

        _obToast(wasNew ? '应物已创建' : '应物已更新', 'success');

        // 回读校验（★令 §四-2：保存后 GET /objects + 详情口回读；写契约双剥会在这里暴露）
        const verify = savedId ? await _obVerifyReadback(savedId, payload) : { ok: false, problems: ['未拿到 _id'] };
        if (!verify.ok) {
            console.warn('[Objects] 回读校验未通过:', verify.problems);
            _obToast('保存成功，但回读校验未通过：' + verify.problems.join('；'), 'warning');
        }

        obState.editingId = savedId;
        await _obRefreshList();
        if (savedId) await obSelectObject(savedId);
    } catch (err) {
        console.error('[Objects] 保存失败:', err);
        _obToast('保存失败: ' + err.message, 'error');
    }
}

/** 回读校验：详情口逐项核对（名称/八层/物态/六爻/承载链） */
async function _obVerifyReadback(objectId, expected) {
    const problems = [];
    let detail = null;
    try {
        const r = await ObjectAPI.detail(objectId);
        if (r && r.success && r.data) detail = r.data;
    } catch (err) {
        return { ok: false, problems: ['详情口回读失败: ' + err.message] };
    }
    if (!detail) return { ok: false, problems: ['详情口无此件'] };

    if ((detail.name || '') !== expected.name) problems.push(`name=${detail.name}`);

    const bt = detail.birthTime || {};
    for (const lv of OB_HUANGJI_LEVELS) {
        const got = Number(bt[lv.key]);
        const want = Number(expected.birthTime[lv.key]);
        if ((isNaN(got) ? -1 : got) !== (isNaN(want) ? -1 : want)) problems.push(`birthTime.${lv.key}=${got}`);
    }

    const gotFormType = (detail.congenital && detail.congenital.formType) || 'tangible';
    if (gotFormType !== expected.congenital.formType) problems.push(`congenital.formType=${gotFormType}`);

    const wantYao = expected.congenital.sixYao || [];
    const gotYao = (detail.congenital && Array.isArray(detail.congenital.sixYao)) ? detail.congenital.sixYao : [];
    const yaoMismatch = wantYao.some((y, i) => ((y.narrative || '') !== ((gotYao[i] || {}).narrative || '')));
    if (yaoMismatch) problems.push(`congenital.sixYao（回读 ${gotYao.length} 条）`);

    const wantB = expected.bearerHistory || [];
    const gotB = Array.isArray(detail.bearerHistory) ? detail.bearerHistory : [];
    if (wantB.length !== gotB.length) {
        problems.push(`bearerHistory 条数 ${wantB.length}→${gotB.length}`);
    } else {
        wantB.forEach((b, i) => {
            const g = gotB[i] || {};
            if ((b.bearerType || '') !== (g.bearerType || '') || (b.bearerId || '') !== (g.bearerId || '')) {
                problems.push(`bearerHistory[${i}]`);
            }
        });
    }

    return { ok: problems.length === 0, problems };
}

/** 删除（软删·BUG-06：置 isVisible=false，列表默认不显，「已隐藏」可再看见） */
async function obDelete() {
    if (!obState.editingId) return;
    const name = obState.current?.name || '此应物';
    if (!confirm(`确定要删除「${name}」吗？\n（软删：置 isVisible=false，数据不物理删除；左侧「显示已隐藏」可再看见）`)) return;

    const deletedId = obState.editingId;
    try {
        const result = await ObjectAPI.remove(deletedId);
        if (!result || !result.success) {
            _obToast(result?.message || '删除失败', 'error');
            return;
        }
        _obToast('应物已软删（可在「显示已隐藏」里找回）', 'success');
        obState.editingId = null;
        obState.current = null;
        await _obRefreshList();
        _obRenderPlaceholder();
    } catch (err) {
        console.error('[Objects] 删除失败:', err);
        _obToast('删除失败: ' + err.message, 'error');
    }
}

// ============================================================================
// 八、杂项（数据加载 / 列表刷新 / loading / toast）
// ============================================================================

/** 拉列表并重绘（不碰编辑器） */
async function _obRefreshList() {
    try {
        const result = await ObjectAPI.list();
        if (result && result.success) obState.objects = result.data || [];
    } catch (err) {
        console.warn('[Objects] 刷新列表失败:', err.message);
    }
    _obRenderObjectList();
}

/** 加载 64 卦选项（失败静默） */
async function _obLoadHexagramOptions() {
    if (Array.isArray(obState.hexagramOptions) && obState.hexagramOptions.length > 0) return;
    try {
        const result = await ObjectAPI.hexagramOptions();
        if (result && result.success && Array.isArray(result.data)) {
            obState.hexagramOptions = result.data;
            console.log('[Objects] 卦象选项加载完成:', result.data.length);
        }
    } catch (err) {
        console.warn('[Objects] 卦象选项加载失败:', err.message);
    }
}

/** 加载遮罩 */
function _obShowLoading(show) {
    const editor = document.getElementById('objectEditor');
    if (!editor) return;
    let overlay = document.getElementById('obLoadingOverlay');
    if (show) {
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'obLoadingOverlay';
            overlay.className = 'object-loading-overlay';
            overlay.innerHTML = '<div class="object-loading-spinner">⏳ 加载中...</div>';
            editor.appendChild(overlay);
        }
        overlay.style.display = 'flex';
    } else if (overlay) {
        overlay.style.display = 'none';
    }
}

/** Toast（settings 页 showToast 可能晚于本模块加载 ⇒ 兜底 console） */
function _obToast(message, type) {
    if (typeof showToast === 'function') {
        showToast(message, type || 'info');
        return;
    }
    if (typeof window.showToast === 'function') {
        window.showToast(message, type || 'info');
        return;
    }
    console.log(`[Objects] ${type || 'info'}: ${message}`);
}

// ============================================================================
// 九、全局导出（★只此一份·DEAD-10 双赋值已删）
// ============================================================================

window.initObjectsPanel = initObjectsPanel;
window.ObjectsModule = {
    init: initObjectsPanel,
    selectObject: obSelectObject,
    createNew: obCreateNew,
    save: obSave,
    delete: obDelete,
    switchTab: obSwitchTab,
    toggleSection: obToggleSection,
    selectUpper: obSelectUpper,
    selectLower: obSelectLower,
    onShiChange: obOnShiChange,
    loadHistory: obLoadHistory,
    bearerAdd: obBearerAdd,
    bearerRemove: obBearerRemove,
    openBeadEditor: obOpenBeadEditor
};

console.log('[Objects] 应物编辑器模块已加载（Y-5 六 tab · data-action 委托）');
