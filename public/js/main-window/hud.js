/**
 * HUD 数据渲染
 * 根据存档与世界状态更新顶部 HUD
 */

import { state, setState, isSealingLocked, sealingWaitedMs, isDialogueOpen, hasHerInvitePending } from './state.js?v=84';
// ★★V-25 W-2（TD-20261214-V25-INVITEFIX）：在场可邀判据**唯一实现** = `presentCharacters()`（movement-dialog 导出）；
//   本文件「邀她同行」显隐直接复用，不自拼第二份"谁在场"（与 quick-actions 同纪律）。
import { presentCharacters } from './movement-dialog.js?v=84';
// ★2026-10-10（`TD-20261010-VOICE-TOKEN-UI`）：`getWorldState` / `getGameTime` **提为公共模块** ——
//   ★本文件原有一份，而 `panels.js` / `time-axis.js` **各写了一遍逐字相同的实现**
//     （`worldState.gameTime || worldState.time || {}`）⇒ ★按本仓「不重复实现」纪律收敛到一处。
import { getWorldState, getGameTime } from './game-time.js?v=84';
import { worldApi } from './api.js?v=84';
import { updateTimeAxis } from './time-axis.js?v=84';
import { refreshParticles, readQiConcentration } from './particle-background.js?v=84';

const ELEMENT_MAP = {
    wood: '木',
    fire: '火',
    earth: '土',
    metal: '金',
    water: '水'
};

const ELEMENT_COLORS = {
    wood: '#4a9c6d',
    fire: '#c05a3a',
    earth: '#baaa5a',
    metal: '#9a9a8a',
    water: '#5a8aca'
};

const WEATHER_EMOJI = {
    rain: '🌧️', rainy: '🌧️', raining: '🌧️',
    snow: '❄️', snowy: '❄️',
    cloud: '☁️', cloudy: '☁️',
    sun: '☀️', sunny: '☀️', clear: '☀️',
    wind: '🍃', windy: '🍃',
    fog: '🌫️', foggy: '🌫️',
    thunder: '⛈️', storm: '⛈️'
};

function getWeatherEmoji(weather) {
    if (!weather) return '🌤️';
    return WEATHER_EMOJI[weather.toLowerCase()] || '🌤️';
}

// ★2026-10-10：`getWorldState` / `getGameTime` 已提为公共模块 `game-time.js`（★本处原实现删除·语义不变）

function getShichen(hour, branchFromBackend) {
    if (branchFromBackend) return branchFromBackend;
    if (hour === null || hour === undefined) return '辰';
    const h = parseInt(hour, 10) || 0;
    const names = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
    return names[h % 12] || '辰';
}

function getKe(hour) {
    const h = parseInt(hour, 10) || 0;
    const keNames = ['初刻', '一刻', '二刻', '三刻'];
    return keNames[Math.floor((h % 2) * 2) % 4] || '初刻';
}

const CN_NUMBERS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];

function toChineseNumber(n) {
    const num = parseInt(n, 10);
    return CN_NUMBERS[num] || String(n);
}

function formatLunarDate(time) {
    const month = time.month ?? '?';
    const day = time.day ?? '?';
    const monthCn = toChineseNumber(month);
    const dayMap = { 1: '初一', 2: '初二', 3: '初三', 4: '初四', 5: '初五', 6: '初六', 7: '初七', 8: '初八', 9: '初九', 10: '初十' };
    return `${monthCn}月${dayMap[day] || day}`;
}

function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
}

function setHtml(id, html) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
}

/**
 * ★★TD-20261212-DIALOGSEAL-P2B（施工令 §一 #3/#5）：sealing 等待文案。
 * 「封珠中…」+ 已等毫秒：优先回包 `sealAwaitMs`（后端 P2-甲 B-3 additive），
 * 无则本地 startedAt 计时（刷新恢复时标记自带 startedAt）——取数口径唯一在 state.js `sealingWaitedMs`。
 * @param {object|null} meta dialogueMeta
 * @returns {string}
 */
/**
 * ★★MANUALCLOSE T-3（令 TD-20261214-MANUALCLOSE §二之补2）：手动封珠等待 = **人话轮换**（不暴露技术细节）。
 * 病（雷 2026-12-14 真机）：手动封珠超时后玩家只看到"封珠中…（已等 8.0 秒）"，像卡死；T-3 要求点结束
 * 立即进「她正在回应…」态、文案轮换、不允许白屏/静默转圈。
 * 判据单源：`dialogueMeta.sealing.source === 'manual_close'`（dialogue-service 进等待态时写），
 * 非手动来源（sealing_round / seal_pending / restore）**逐字保留**旧「封珠中…（已等 X）」文案。
 * @param {object|null} meta dialogueMeta
 * @returns {string}
 */
const MANUAL_SEAL_WAIT_TEXTS = ['她正在回应…', '她正在想怎么道别…', '她还在那边站着…'];
const MANUAL_SEAL_WAIT_ROTATE_MS = 6000;
function formatSealingWaitText(meta) {
    const waitedMs = sealingWaitedMs(meta);
    // ★★V-22b Q-5（TD-20261214-V22B-QUEUE §一 · 定音门②已裁）：**封珠请求已回、她的话还在逐条出**。
    //   收束正文改成走普通轮队列逐条翻页后，玩家读的这段时间 `phase` 仍是 `'sealing'`（定音门②：
    //   **保持 sealing，不新增 phase**）⇒ 由 `dialogue-service` 在阅读等待期写 `sealing.reading=true`。
    //   文案用人话：不说"封珠/锁/等待"这类技术词，只告诉玩家"她还没说完"；读完 `reading` 翻回 false。
    if (meta && meta.phase === 'sealing' && meta.sealing && meta.sealing.reading === true) {
        return '她的话还没说完（读完后封珠）';
    }
    if (meta && meta.phase === 'sealing' && meta.sealing && meta.sealing.source === 'manual_close') {
        const idx = Math.floor(Math.max(0, waitedMs) / MANUAL_SEAL_WAIT_ROTATE_MS) % MANUAL_SEAL_WAIT_TEXTS.length;
        return MANUAL_SEAL_WAIT_TEXTS[idx];
    }
    const waited = waitedMs >= 1000
        ? `${(waitedMs / 1000).toFixed(1)} 秒`
        : `${Math.floor(waitedMs)} 毫秒`;
    return `封珠中…（已等 ${waited}）`;
}

/**
 * ★★V-25 W-2（`TD-20261214-V25-INVITEFIX` · 令 §一 W-2）：**「邀她同行」独立入口是否显示**（纯函数·可执行锚）。
 *
 * 三条件缺一不可：① 对话展开中（非移动/非已封/非 sealing）；② 她**尚未**在邀你/无既存去向意向
 * （`state.pendingDestination.characterId` 为空；她的邀请优先）；③ 本场有可邀角色（`presentCharacters()` 非空）。
 * ★判据单源：`hasHerInvitePending`（state.js）· 在场 = `presentCharacters()`（movement-dialog）——本函数只做合成。
 *
 * @param {{inDialogue?:boolean, herInvitePending?:boolean, presentCount?:number}} p
 * @returns {boolean}
 */
export function shouldShowInviteButton({ inDialogue = false, herInvitePending = false, presentCount = 0 } = {}) {
    return !!(inDialogue && !herInvitePending && presentCount > 0);
}

/**
 * ★★TD-20261212-DIALOGSEAL-P2B（施工令 §一 #2）：`phase==='sealing'` 时禁用**四类操作**。
 *
 * 【本清单是唯一落点】① 输入框 ② 发送按钮 ③ 封珠按钮 ④ 场景移动入口（底部导航「地图」）。
 *   为什么集中在这里：会话态的显隐/禁用本来就只由 `updateHUD` 拥有（P2A 立格纪律），
 *   散到各 handler 会成第 N 份判据；handler（interactions.js）只额外兜一道"点了就提示"的闸。
 *   ★传音面板 / 观测台**只读不禁**（施工令明写，本清单刻意不含它们的入口）。
 *   ★V-25 W-2：「邀她同行」按钮与封珠按钮**同判据**禁用（sealing/在途）；它不属"四类"原清单，
 *     是 W-1 新增入口的配套（只加禁用，不改四条既有赋值）。
 *
 * @param {boolean} locked
 */
function applySealingLock(locked) {
    const on = !!locked;
    // 与"请求在途"组合：sealing 解除时不得把 loading 中的输入/发送一起放行（否则可重复提交）
    const loading = state.layerMode === 'realm' ? !!state._realmLoading : !!state._dialogueLoading;

    const input = document.getElementById('dialogue-input');      // ① 输入框
    const sendBtn = document.getElementById('dialogue-send');      // ② 发送按钮
    const closeBtn = document.getElementById('dialogue-close');    // ③ 封珠按钮
    const navMap = document.getElementById('nav-map');              // ④ 场景移动入口（地图）
    const inviteBtn = document.getElementById('dialogue-invite');  // ★V-25 W-1 独立入口（同判据禁用）

    if (input) input.disabled = on || loading;
    if (sendBtn) sendBtn.disabled = on || loading;
    // ★★MANUALCLOSE（C-5）：「发完消息立刻点结束」是前端允许过的路径（请求在途时封珠钮只认 sealing）。
    //   手动封珠会在 `/close` 里多跑一次 AI（秒级）⇒ 必须把"在途"也纳入封珠钮禁用：
    //   `_dialogueLoading` 期间不许点结束（与输入/发送同判据，不加第二份状态）。
    if (closeBtn) closeBtn.disabled = on || loading;
    if (inviteBtn) inviteBtn.disabled = on || loading;
    if (navMap) {
        // div 的 disabled 不拦截点击 ⇒ 视觉/语义标 class，点击闸在 interactions.js（同判据 `isSealingLocked`）
        navMap.disabled = on;
        navMap.classList.toggle('is-sealing-locked', on);
    }
}

// ★P2B 启动恢复只查一次（存档拉取后由 updateHUD 触发；存档未到前的调用不消耗这次机会）
let sealingBootChecked = false;

// ★★DLGLOCK L-6：open 对话启动恢复只查一次（存档/存档 id 到手后由 updateHUD 触发）
let dialogueBootChecked = false;

/**
 * ★★DLGLOCK L-7（`TD-20261214-DLGLOCK` §一 · 逃生②/锁面）：对话展开中**禁用时间轴三按钮**。
 *
 * 【为什么不改 `applySealingLock` 签名】（P2B 锚 CF8-1 钉死四条 `disabled` 赋值与
 *   `applySealingLock(sealing)` 的调用形式）⇒ **新增**一个专用函数，`sealing` 四禁逐字不动。
 * 【判据】只读 `isDialogueOpen()`（state.js 唯一出处；本函数不自己拼 phase）。
 * 【在途组合】`state._timeAdvancing`（time-control 唯一写方）⇒ 请求在途时 HUD 刷新不得把按钮放行
 *   （否则 30s 刷新会把"推进中"的临时禁用解掉 ⇒ 可重复提交推进辰）。
 * @param {boolean} open
 */
function applyDialogueOpenLock(open) {
    const on = !!open || !!state._timeAdvancing;
    document.querySelectorAll('#time-axis-expanded [data-advance]').forEach((btn) => {
        btn.disabled = on;
    });
    // 地图入口（底部导航「地图」）：与 sealing 同一视觉类 + 点击闸在 interactions.js（同判据）
    const navMap = document.getElementById('nav-map');
    if (navMap) {
        if (open) {
            navMap.disabled = true;
            navMap.classList.add('is-dialogue-open-locked');
        } else {
            navMap.classList.remove('is-dialogue-open-locked');
            // ★不在这里把 navMap.disabled 置 false：它由 `applySealingLock(sealing)` 每拍权威赋值
            //   （本函数只做"对话中 ⇒ 再叠一层 true"，防松锁竞态）。
        }
    }
}

/**
 * ★★DLGLOCK L-6（逃生①）：页面启动时从**服务端**恢复 open 对话态（F5/重进后可点「结束对话」）。
 *
 * 病（INV §2.4）：前端 `dialogueMeta` 无启动读口 ⇒ 刷新后结束按钮隐藏、点击 return ⇒ 乙案硬软锁。
 * 药：调 `dialogue-service.restoreActiveDialogueFromServer(saveId)`（唯一 open 读口 = `GET /api/dialogue/active`）。
 * ★与 `maybeRestoreSealingOnBoot` 分开：本钩子**确实**要发一次请求（不同于 sealing 只读 state.save），
 *   故不复用那个"不新增请求"的函数（P2B 锚5 反向钉不许它发请求）。
 * ★只尝试一次：有存档 id 才消耗机会；失败不重试（避免每 30s 打一次读口），恢复失败仍可用打字自救/超时兜底。
 */
function maybeRestoreDialogueOnBoot() {
    if (dialogueBootChecked) return;
    if (!state.saveId) return;               // 存档 id 未到手 ⇒ 下一拍再试（不消耗机会）
    if (state.dialogueMeta) {                // 本会话已有会话态 ⇒ 不是 F5 恢复场景
        dialogueBootChecked = true;
        return;
    }
    dialogueBootChecked = true;
    import('./dialogue-service.js?v=84')
        .then((m) => m.restoreActiveDialogueFromServer(state.saveId))
        .catch((e) => console.warn('[HUD] 恢复 open 对话失败（静默·逃生读口不阻断）:', e && e.message));
}

/**
 * ★★TD-20261212-DIALOGSEAL-P2B（刷新恢复 · 施工令 §一 #7）：页面启动时读存档 `data.worldState.sealing`。
 *
 * 【病】封珠等待中按 F5 ⇒ 前端内存态全丢（`state.dialogueMeta` 回 null）⇒「封珠中」消失、四类操作全解锁，
 *   玩家可再开新对话/移动 ⇒ 绕过服务端锁（刷新逃逸）。
 * 【药】标记在服务端（本地不存锁）：启动时从 main.js 已拉好的 `state.save` 读 `worldState.sealing`，
 *   未过期 ⇒ 还原「封珠中」等待态 + 2s 轮询（最多到标记清除）；无锁/已过期 ⇒ 正常加载，零行为变化。
 * ★不新增请求：本函数只读 `state.save`；轮询才用既有 `saveApi.get`（不新增端点）。
 */
function maybeRestoreSealingOnBoot() {
    if (sealingBootChecked) return;
    if (!state.save) return; // 存档尚未拉取 ⇒ 下次 updateHUD 再试（仍不新增请求）
    sealingBootChecked = true;
    import('./dialogue-service.js?v=84')
        .then(m => m.restoreSealingFromSave(state.save))
        .catch(e => console.warn('[HUD] 封珠锁刷新恢复失败（静默）:', e.message));
}

/**
 * 将游戏内时间对象格式化为 HUD 文本
 */
export function updateHUD() {
    // ★P2B（刷新恢复 · 施工令 §一 #7）：启动时读**既有**存档拉取里的 `data.worldState.sealing`。
    //   本函数在存档拉取之后被调用（main.js `refreshCelestialData()` 出口）⇒ 不新增请求。
    maybeRestoreSealingOnBoot();
    // ★★DLGLOCK L-6（逃生①）：启动时读服务端 open 对话（`GET /api/dialogue/active`）⇒ 恢复对话层
    //   与结束按钮（F5 后不再软锁）。
    maybeRestoreDialogueOnBoot();

    const worldState = getWorldState();
    const time = getGameTime();

    const year = time.year ?? '?';
    const month = time.month ?? '?';
    const day = time.day ?? '?';
    const hour = time.hour ?? 0;

    // 优先使用已缓存的天象数据（兼容 moment 接口与 worldState.celestial 两种结构）
    const rawCelestial = state.currentCelestialData || worldState.celestial || {};
    const celestialData = rawCelestial.celestial || rawCelestial;
    const composite = celestialData.composite || {};
    const hexagram = composite.hexagram || worldState.currentHexagram || '未卜';
    const element = (composite.element || worldState.currentElement || 'wood').toLowerCase();
    const atmosphere = composite.atmosphere || worldState.currentCelestial || '气场平稳';
    // P2-3: worldState.weather 已由 timeEngine 与 celestial 同步，fallback 仅作防御
    const weather = rawCelestial.weather || composite.weather || celestialData.layers?.day?.weather || worldState.weather || 'clear';
    const qi = readQiConcentration(worldState);

    // 时辰文本：优先使用后端已算好的 celestial.hour.branch，前端不再换算
    const shichen = getShichen(hour, celestialData.hour?.branch);

    // P1-CB: 对话辰珠展开态显示「时辰·第N息」；封珠或无对话时回退「时辰·刻」
    const dialogueMeta = state.dialogueMeta;
    // TD-QMZ-006（雷定音 2026-08-10）：结束对话按钮可见性——对话进行中（dialogueMeta 非 closed）显示
    // ★C1.5（层合并）：同一枚按钮在**移动模式**下是「到此为止」（封珠并抵达）——
    //   它必须在移动模式里也可见，否则玩家没有"结束这段路"的权利（雷 §14.2-5）。
    //   ★可见性仍然**只由本函数拥有**（不改用 CSS 压 `.hidden` 的 !important：那会变成
    //     "JS 说藏、CSS 说显"的两头治理）。
    const closeBtn = document.getElementById('dialogue-close');
    // ★★TD-20261212-DIALOGSEAL-P2A（F-2'）：`state.dialogueMeta.phase==='sealed'` = **已被系统封珠**
    //   （九息封顶自动封 / `/close` 已封幂等）⇒ 封珠按钮隐藏；HUD 时间位回显既有文本「此段已封珠」
    //   （沿用 #hud-time 既有文本槽，不新造 UI 组件/样式）。
    //   `'closed'` 保留为旧后端口径（与 sealed 同效，旧后端兼容）。
    //   ★可见性仍然**只由本函数拥有**；会话态**只读** state.dialogueMeta（单一出处，本函数不写）。
    // ★★TD-20261212-DIALOGSEAL-P2B：`phase==='sealing'` = **封珠等待中**（请求在途 / 服务端 sealing
    //   标记在场）⇒ 四类操作禁用（见下方 `applySealingLock` 唯一清单）、封珠按钮同时归入"非对话中"
    //   （隐藏），HUD 时间位显示「封珠中…」+ 已等毫秒。判据只读 `state.dialogueMeta`（不新造开关）。
    const sealing = state.layerMode !== 'realm' && isSealingLocked(dialogueMeta);
    const sealed = !!(dialogueMeta && dialogueMeta.phase === 'sealed');
    // ★★DLGLOCK L-3/L-7：对话展开中判据走 state.js `isDialogueOpen()`（唯一出处）；
    //   `!sealed` 保留（墓碑不显按钮的既有语义 + P2A 锚6 反向钉）。
    // 普通对话保留原判据与原调用；realm 只在同一 HUD 出口显式分叉。
    const dialogueOpen = isDialogueOpen(dialogueMeta);
    const inDialogue = state.layerMode !== 'realm' && !!(dialogueOpen && !sealed);
    const inMovement = state.layerMode === 'movement';
    const inRealm = state.layerMode === 'realm';
    applySealingLock(sealing);
    // ★★DLGLOCK L-4：对话展开中禁时间轴三按钮 + 地图入口（sealing 四禁逐字不动，见 applyDialogueOpenLock）
    if (inRealm) applyDialogueOpenLock(true);
    else applyDialogueOpenLock(dialogueOpen);
    if (closeBtn) closeBtn.classList.toggle('hidden', !(inDialogue || inMovement || inRealm));
    // ★★V-25 W-1/W-2（TD-20261214-V25-INVITEFIX）：独立「邀她同行」按钮显隐——
    //   只在对话展开中显示；**她已在邀你（pendingDestination.characterId）⇒ 隐藏**（她的邀请优先）；
    //   本场无人可邀 ⇒ 不显示（判据复用 `presentCharacters()`）。移动模式/已封/sealing 一律不显示。
    const inviteBtn = document.getElementById('dialogue-invite');
    if (inviteBtn) {
        inviteBtn.classList.toggle('hidden', !shouldShowInviteButton({
            inDialogue,
            herInvitePending: hasHerInvitePending(state.pendingDestination),
            presentCount: presentCharacters().length
        }));
    }
    if (inRealm) {
        setText('hud-time', `${shichen}·游境静读`);
    } else if (sealing) {
        setText('hud-time', `${shichen}·${formatSealingWaitText(dialogueMeta)}`);
    } else if (sealed) {
        setText('hud-time', `${shichen}·此段已封珠`);
    } else if (inDialogue && typeof dialogueMeta.roundCount === 'number') {
        setText('hud-time', `${shichen}·第${dialogueMeta.roundCount}息`);
    } else {
        const ke = getKe(hour);
        setText('hud-time', `${shichen}·${ke}`);
    }
    setText('hud-date', formatLunarDate(time));
    setHtml('hud-hexagram', `${getWeatherEmoji(weather)} ${hexagram}`);

    // 主窗口天气氛围层（非粒子）：与地图窗口共用 WeatherRenderer 解析并应用雨/雪/暴雨色调
    const weatherLayer = document.getElementById('weather-tone-layer');
    if (weatherLayer && typeof WeatherRenderer !== 'undefined') {
        const resolved = WeatherRenderer.resolveWeatherFromCelestial(rawCelestial);
        WeatherRenderer.applyAtmosphere(weatherLayer, resolved.code);
    }

    // 场景卦象徽章：五行色
    const badgeEl = document.getElementById('hud-element');
    if (badgeEl) {
        badgeEl.textContent = ELEMENT_MAP[element] || element || '木';
        badgeEl.style.background = `rgba(${hexToRgb(ELEMENT_COLORS[element] || ELEMENT_COLORS.wood)}, 0.2)`;
        badgeEl.style.borderColor = `rgba(${hexToRgb(ELEMENT_COLORS[element] || ELEMENT_COLORS.wood)}, 0.5)`;
        badgeEl.style.color = ELEMENT_COLORS[element] || ELEMENT_COLORS.wood;
    }

    // 气场指示器：视觉条
    const auraEl = document.getElementById('hud-aura');
    if (auraEl) {
        auraEl.dataset.qiState = qi.status;
        auraEl.dataset.qiConcentration = qi.status === 'known' ? String(qi.percent) : 'unknown';
        if (qi.status === 'unknown') {
            // 缺字段/非法值必须显式留白；不画一条伪 50% 或 0% 的“事实”。
            auraEl.innerHTML = '<span>气场未知</span>';
        } else {
            const percentage = qi.value;
            auraEl.innerHTML = `
                <span>气场${percentage > 0.6 ? '充盈' : (percentage > 0.3 ? '平稳' : '稀薄')}</span>
                <span class="hud-aura-bar"><span class="hud-aura-fill" style="width:${Math.round(percentage * 100)}%"></span></span>
            `;
        }
    }

    // P1-3: 同步辰刻时间轴
    updateTimeAxis();
}

function hexToRgb(hex) {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result ? `${parseInt(result[1], 16)}, ${parseInt(result[2], 16)}, ${parseInt(result[3], 16)}` : '138, 109, 59';
}

/**
 * 从后端刷新天象数据并更新 HUD
 * 失败后使用 worldState 推导（updateHUD 内部逻辑）
 */
export async function refreshCelestialData() {
    const sceneId = state.currentSceneId || getWorldState().currentLocation;
    const gameId = state.gameId;
    const saveId = state.saveId;

    if (!sceneId || !gameId) {
        updateHUD();
        return;
    }

    try {
        const result = await worldApi.moment(sceneId, { gameId, saveId });
        const moment = result?.data || result;
        if (moment) {
            setState({ currentCelestialData: moment });
        }
    } catch (error) {
        console.warn('[HUD] 获取天象数据失败，使用 worldState 推导:', error.message);
    }

    updateHUD();
    // P1-5: 天象数据刷新后同步粒子背景
    refreshParticles();

    if (window.MapChannel && state.saveId) {
        window.MapChannel.broadcast('celestial-updated', {
            celestial: state.currentCelestialData
        });
    }
}

/**
 * 启动 HUD 自动刷新（每 30 秒）
 * 注意：时间推进主要由场景切换/对话推进触发，轮询作为兜底
 */
export function startHUDAutoRefresh(intervalMs = 30000) {
    if (state._hudRefreshTimer) clearInterval(state._hudRefreshTimer);
    state._hudRefreshTimer = setInterval(() => {
        refreshCelestialData();
    }, intervalMs);
}
