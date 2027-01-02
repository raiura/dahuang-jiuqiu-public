/**
 * 交互事件绑定
 * 点击、键盘、右浮动按钮、底部导航等
 */

import { state, setState, isSealingLocked, isDialogueOpen, hasHerInvitePending } from './state.js?v=91';
import { advanceDialogue, skipTypewriter, displayDialogueItem, fetchBackendHistory, closeCurrentDialogue, fetchAndMergeDialogueHistory, showDialogueMoveTimeLockToast } from './dialogue-service.js?v=91';
import { cycleZoom } from './camera.js?v=91';
import { loadScenePanel, loadCharacterPanel, loadFactionPanel, loadExperiencePanel, loadSettingsPanel, loadMenuPanel } from './panels.js?v=91';
import { TYPEWRITER_SPEEDS } from './config.js?v=91';
import { applyUISettings, setUISettings, getStoredUISettings } from './ui-settings.js?v=91';
// ★★V-24 P2（TD-20261214-V24-P2 W-1/W-2/W-4）：快捷动作条 + 类别提示。
//   本模块**不自己发送**（避免第二条发送链）：发送口由下面 `initQuickActions({ onSend })` 注入，
//   空输入触发第一条走 `firstQuickActionText()`，两者最终都回到 `pushInputHistory + advanceDialogue`。
import { initQuickActions, firstQuickActionText } from './quick-actions.js?v=91';
import { mountClosingInputBar, runClosingButtonClick } from './closing-input-bar.js?v=91';

const panelLoaders = {
    menu: loadMenuPanel,
    scene: loadScenePanel,
    character: loadCharacterPanel,
    faction: loadFactionPanel,          // TD-MAINFACTION-20260910：⚔ 势力面板（照 character 先例分发加载）
    experience: loadExperiencePanel,
    settings: loadSettingsPanel,
    // ★V-22c（TD-20261214-V22C-HISTREFRESH）：历史面板打开时**先刷新再渲染**，
    //   与其它 6 面板共用 `togglePanel` 的分发口，但只有这一格换成异步刷新器——
    //   `togglePanel` 源码零改动（其它面板不被 await 拖慢）。见下方 refreshHistoryBeforeOpen。
    history: refreshHistoryBeforeOpen
};

// 输入历史：用于上键召回（最多 50 条）
const inputHistory = [];
let inputHistoryIndex = -1;

// P1: 历史面板按日期分组的展开状态（持久化在本次面板生命周期内）
const expandedHistoryDates = new Set();

// P1: 日期格式化（YYYY-MM-DD，UTC 边界，与后端聚合口径一致）
function formatHistoryDate(timestamp) {
    const d = new Date(timestamp);
    if (isNaN(d.getTime())) return '未知日期';
    const year = d.getUTCFullYear();
    const month = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

// ★TD-20261212-DIALOGSEAL-P2A（F-2'）：已封会话的点击闸只提示**一次**——
//   封珠按钮本应已由 hud.js 按 phase==='sealed' 隐藏，这里兜住任何"按钮还在"的瞬时窗口：
//   不请求 /close，不再让玩家看到「封珠失败」。
let sealedToastShown = false;

// ★TD-20261212-DIALOGSEAL-P2B：sealing 等待态的四类点击闸提示（封珠中，请稍候）。
//   一次性提示由 dialogue-service 的 15s 提示 + 408 分支各自负责，这里**不吞**玩家动作（点了就说等）。
function showSealingWaitToast() {
    import('./menu-panel.js?v=91').then(m => m.showToast('封珠中…，请稍候', 'info')).catch(() => {});
}

// TD-QMZ-006（2026-08-11）：时辰索引(0-11) → 地支名，口径与 hud.js getShichen 一致
function getShichenName(hour) {
    if (hour === null || hour === undefined) return '';
    const h = parseInt(hour, 10) || 0;
    const names = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
    return names[h % 12] || '';
}

function getHistoryDateKey(timestamp) {
    return formatHistoryDate(timestamp);
}

// ★D-4（2026-12-17·最小修复）：入口加载/打开失败时给玩家可见反馈；
//   不改 V-25 显隐矩阵、不改结束/邀约两入口；取消不走这里。
function showInvitePanelOpenFailure() {
    import('./menu-panel.js?v=91')
        .then((m) => m.showToast('邀约面板没打开，这次没有发出邀请；对话还在。', 'error'))
        .catch(() => {});
}

/**
 * ★★V-14 P5 W-5/W-6（令 `TD-20261213-V14-P5` §三）→ **V-25 W-1/W-2（TD-20261214-V25-INVITEFIX）**：
 *   **「邀她同行」独立入口** 的选目的地 + 确认（只由「邀她同行」按钮调用；结束对话不再走此处）。
 *
 * 返回两态（**全在 `/close` 之前**判定，因为 `playerInvite` 必须随那一次封珠请求入体）：
 *   · `{ invite: {characterId, sceneId|null, toSceneName?} }` ⇒ 带玩家意向封珠（同一轮收束+判定）
 *   · `null`                                                   ⇒ 取消 / 不可用（**不封珠**）
 *
 * 何时**不弹**（直接 `null`）：
 *   ① 本场没有可邀角色（`presentCharacters()` 空）；
 *   ② 她已在邀你/已有去向意向（`hasHerInvitePending` = `state.pendingDestination.characterId` 非空；
 *      见 V-14 件7）——**她的邀请优先**（W-2 / D3 / W-3 一份意向一个兑现者）；
 *      ★真正的裁决仍在后端 `herInviteWins` 冲突闸（前端这条只是"她未邀你"的最佳努力，不冒充判据）；
 *   ③ 弹层模块加载失败 / 任何异常 ⇒ 中止并给失败提示（**不因入口出错而误封珠**）。
 *
 * @returns {Promise<{invite: Object}|null>}
 */
function promptPlayerInviteBeforeSeal() {
    return new Promise((resolve) => {
        (async () => {
            try {
                const m = await import('./movement-dialog.js?v=91');
                const chars = (typeof m.presentCharacters === 'function') ? m.presentCharacters() : [];
                if (!chars.length) { resolve(null); return; }
                if (hasHerInvitePending(state.pendingDestination)) {
                    // 「她未邀你」不成立 ⇒ 不弹；不是静默：留一条可归因的 info 痕（V-18 判例）
                    const pinned = state.pendingDestination && state.pendingDestination.characterId;
                    console.info('[Interactions] 她已有邀约/去向意向，跳过「邀她同行」入口:', String(pinned).slice(-8));
                    resolve(null);
                    return;
                }
                const opened = m.openPlayerInviteDialog({
                    characters: chars,
                    onSeal: (invite) => resolve(invite ? { invite } : null),
                    onCancel: () => resolve(null)
                });
                if (!opened) {
                    showInvitePanelOpenFailure();
                    resolve(null);
                }
            } catch (e) {
                console.warn('[Interactions] 「邀她同行」入口加载失败（不封珠）:', e && e.message);
                showInvitePanelOpenFailure();
                resolve(null);
            }
        })();
    });
}

/**
 * ★★V-25 W-4（`TD-20261214-V25-INVITEFIX`）：**缺块判据**（纯函数·可执行锚）——
 *   本轮确走过玩家邀约、且回包 `sealRound.inviteAnswer` 的 `decision` 为空（缺块/坏块/半块）
 *   ⇒ 前台给一句「她没接这个话头」（不编造她的态度；幕间已由后端按 W-4 不建）。
 * @param {boolean} inviteAsked 本轮是否由「邀她同行」入口发起
 * @param {Object|null} data `/close` 回包 data
 * @returns {boolean}
 */
function isInviteAnswerMissing(inviteAsked, data) {
    const ans = (data && data.sealRound && data.sealRound.inviteAnswer) ? data.sealRound.inviteAnswer : null;
    return !!(inviteAsked && ans && !ans.decision);
}

/**
 * ★2026-12-17（玩家邀约结果层）：`decline` / `counter` 是她的明确答复，必须给玩家一句
 *   “她没答应”的结果，不能只落回通用「对话已结束」toast（否则速读时看起来像系统没反应）。
 *   只用 `/close` 已回传的 `sealRound.inviteAnswer`（decision/line），不新增请求、不改回包。
 * @param {Object|null} data `/close` 回包 data
 * @returns {String} 空串 = 非 decline/counter（交回既有分流）
 */
function getInviteResultToastText(data) {
    const ans = (data && data.sealRound && data.sealRound.inviteAnswer) ? data.sealRound.inviteAnswer : null;
    const decision = String((ans && ans.decision) || '').trim().toLowerCase();
    if (decision !== 'decline' && decision !== 'counter') return '';
    const line = String((ans && ans.line) || '').trim();
    const lead = decision === 'counter' ? '她没答应，改了口' : '她没答应';
    return line ? `${lead}：${line}` : lead;
}

/**
 * ★★V-25 W-1/W-4（TD-20261214-V25-INVITEFIX）：**封珠结果统一收口**——
 *   「结束对话」（`inviteAsked:false`）与「邀她同行」（`inviteAsked:true`）共用同一套提示分流；
 *   邀约入口多一格：AI 缺块 ⇒「她没接这个话头」（`data.sealRound.inviteAnswer.decision` 为空）。
 *   ★2026-12-17：明确答复 decline/counter ⇒「她没答应」（带她的原话）专属结果层；
 *     不再只掉进通用「对话已结束」收尾提示。
 *   ★只做提示分流与既有文案（不新增写请求、不改回包形状）。
 * @param {Object|null} result `closeCurrentDialogue` 回包
 * @param {{inviteAsked?: boolean}} [options]
 */
function reportSealResult(result, { inviteAsked = false } = {}) {
    if (result && result.sealPending === true) {
        // 409 `seal_pending` = 等待态已由 closeCurrentDialogue 落进 state；只提示「封珠中…」，不弹失败。
        showSealingWaitToast();
        return;
    }
    if (result && result.playerInviteRejected === true) {
        // 玩家邀约被入口闸拒（400 `PLAYER_INVITE_REJECTED`）：封珠未发生，只报原句。
        import('./menu-panel.js?v=91').then(m => m.showToast(result.message || '这次邀约没成立', 'error')).catch(() => {});
        return;
    }
    const data = result?.data || result || null;
    const advanceResult = data?.advanceResult;
    const alreadyClosed = !!(data && (data.alreadyClosed === true || data.closed === false));
    const inviteMissing = isInviteAnswerMissing(inviteAsked, data);
    const inviteResultTip = inviteAsked ? getInviteResultToastText(data) : '';
    // ★F-2'（既定顺序不变量）：**已封判定先于「封珠失败」兜底文案** —— 已封/真无会话静默退场，不掉进失败 toast。
    if (alreadyClosed) {
        // 形状②「已封」→「此段已封珠」；形状③「真无会话」→「当前无对话」；均静默退场。
        const closedTip = (data && data.reason === 'no_open_bead') ? '当前无对话' : '此段已封珠';
        import('./menu-panel.js?v=91').then(m => m.showToast(closedTip, 'info')).catch(() => {});
        return;
    }
    if (result === null) {
        // 真失败（网络/5xx）：会话态与末轮意向未清，入口仍在 ⇒「请重试」是真的可重试。
        import('./menu-panel.js?v=91').then(m => m.showToast('对话封珠失败，请重试', 'error')).catch(() => {});
        return;
    }
    // ★V-25 W-4：缺块 ⇒ 前台一句「她没接这个话头」（不编造她的态度、不冒充封珠失败）。
    const sealRoundFailed = !!(data && data.manualSealRound && data.manualSealRound.status === 'failed');
    if (sealRoundFailed) {
        // 「她没能接上话，已按原样封珠」+ 原因码（超时/网络/内容失败）+ 尝试次数；info 不压屏
        const reason = data.manualSealRound.reason || '未知';
        const attempts = Number(data.manualSealRound.attempts) || 0;
        const tip = `她没能接上话，已按原样封珠（原因码：${reason}${attempts ? `，尝试 ${attempts} 次` : ''}）`;
        import('./menu-panel.js?v=91').then(m => m.showToast(tip, 'info')).catch(() => {});
    } else if (inviteMissing) {
        import('./menu-panel.js?v=91').then(m => m.showToast('她没接这个话头', 'info')).catch(() => {});
    } else if (inviteResultTip) {
        // ★明确答复（decline/counter）优先于通用收尾提示：让「她没答应」说出来。
        import('./menu-panel.js?v=91').then(m => m.showToast(inviteResultTip, 'info')).catch(() => {});
    } else if (advanceResult && advanceResult.gameTime) {
        const hour = advanceResult.gameTime.hour;
        const shichen = getShichenName(hour);
        const msg = shichen ? `对话已结束，时间推进至 ${shichen} 时` : '对话已结束，时间已推进';
        import('./menu-panel.js?v=91').then(m => m.showToast(msg, 'success')).catch(() => {});
    } else {
        import('./menu-panel.js?v=91').then(m => m.showToast('对话已结束', 'info')).catch(() => {});
    }
}

function getHistoryGameTime(item) {
    const value = item?.worldState?.gameTime || item?.gameTime || item?.worldState?.time || null;
    if (!value || [value.year, value.month, value.day].some(v => v == null || !Number.isFinite(Number(v)))) return null;
    return value;
}

function historyTimePart(value, width) {
    return String(Number(value) || 0).padStart(width, '0');
}

function getHistoryGameGroup(item) {
    const gameTime = getHistoryGameTime(item);
    if (!gameTime) return { key: 'unknown', label: '游戏时间未载', sortKey: '' };
    const key = `${historyTimePart(gameTime.year, 12)}-${historyTimePart(gameTime.month, 2)}-${historyTimePart(gameTime.day, 2)}`;
    return { key, label: `${Number(gameTime.year)}年${Number(gameTime.month)}月${Number(gameTime.day)}日`, sortKey: key };
}

function getHistoryGameItemSortKey(item) {
    const gameTime = getHistoryGameTime(item);
    if (!gameTime) return '';
    return [
        historyTimePart(gameTime.year, 12), historyTimePart(gameTime.month, 2), historyTimePart(gameTime.day, 2),
        historyTimePart(gameTime.hour, 2), historyTimePart(gameTime.minute, 2), historyTimePart(gameTime.second, 2)
    ].join('-');
}

// F3：游戏时间决定折叠与组内顺序；现实时间只保留为条目数据。
function groupHistoryByDate(history) {
    const groups = new Map();
    for (const item of history) {
        const group = getHistoryGameGroup(item);
        if (!groups.has(group.key)) groups.set(group.key, { label: group.label, sortKey: group.sortKey, items: [] });
        groups.get(group.key).items.push(item);
    }
    return Array.from(groups.values())
        .map(group => [group.label, group.items.sort((a, b) => getHistoryGameItemSortKey(a).localeCompare(getHistoryGameItemSortKey(b))), group.sortKey])
        .sort((a, b) => b[2].localeCompare(a[2]))
        .map(([label, items]) => [label, items]);
}

export function togglePanel(panelName) {
    const overlay = document.getElementById('panel-overlay');
    const panel = document.getElementById(`panel-${panelName}`);
    if (!overlay || !panel) return;

    if (state.activePanel === panelName) {
        closeAllPanels();
        return;
    }

    closeAllPanels();
    overlay.classList.add('active');
    panel.classList.add('active');
    setState({ activePanel: panelName });

    // 触发面板内容加载
    const loader = panelLoaders[panelName];
    if (loader) loader();

    updateNavActive(panelName);
}

// HISTORY-UX H1：历史条目只信严格的游戏时辰；共享 getShichenName 的宽松回绕不扩散到这里。
function getHistoryHourLabel(item) {
    const gameTime = getHistoryGameTime(item);
    const rawHour = gameTime?.hour;
    if (typeof rawHour !== 'number' && typeof rawHour !== 'string') return '时辰未载';
    if (typeof rawHour === 'string' && rawHour.trim() === '') return '时辰未载';
    const hour = Number(rawHour);
    if (!Number.isInteger(hour) || hour < 0 || hour > 11) return '时辰未载';
    const name = getShichenName(hour);
    return name ? `${name}时` : '时辰未载';
}

// 后端条目只读原始 createdAt；本地条目只读真实采集 timestamp。派生排序值不冒充现实时间。
function getHistoryRealTimeLabel(item) {
    const value = item?.source === 'backend' ? item?.createdAt : item?.timestamp;
    if (value === null || value === undefined || value === '') return '现实时间：未载';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '现实时间：未载';
    return `现实时间：${date.toLocaleString()}`;
}

export function closeAllPanels() {
    const overlay = document.getElementById('panel-overlay');
    const panels = document.querySelectorAll('.panel');

    if (overlay) overlay.classList.remove('active');
    panels.forEach(p => p.classList.remove('active'));
    setState({ activePanel: null });
    updateNavActive(null);
}

export function updateNavActive(panelName) {
    document.querySelectorAll('#bottom-nav .nav-item').forEach(item => {
        item.classList.toggle('active', item.dataset.panel === panelName);
    });
}

function setBottomNavExpanded(expanded) {
    const bottomNav = document.getElementById('bottom-nav');
    const dialogueLayer = document.getElementById('dialogue-layer');
    // ★TD-20261019-MOVE-QMZ C1.5：移动辰珠**不再是独立一层**（旧 `#movement-layer` 已删），
    //   它与对话珠共用 `#dialogue-layer` ⇒ 导航展开的避让只对**一个**元素做，天然一致。
    //   旧代码这里还 getElementById('movement-layer') 让第二层一起右移 —— 那一行随层一起删了
    //   （留着就是拿 null 的空转，且"两层各让一次"的判据本来就不该存在）。
    if (!bottomNav) return;

    if (expanded) {
        bottomNav.classList.add('expanded');
        dialogueLayer?.classList.add('nav-expanded');
    } else {
        bottomNav.classList.remove('expanded');
        dialogueLayer?.classList.remove('nav-expanded');
    }
}

function bindBottomNavToggle() {
    const bottomNav = document.getElementById('bottom-nav');
    const navToggleBtn = document.getElementById('nav-toggle-btn');
    if (!bottomNav || !navToggleBtn) return;

    navToggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setBottomNavExpanded(!bottomNav.classList.contains('expanded'));
    });

    // 点击导航项时若未展开则自动展开
    document.querySelectorAll('#bottom-nav .nav-item').forEach(item => {
        item.addEventListener('click', () => {
            if (!bottomNav.classList.contains('expanded')) {
                setBottomNavExpanded(true);
            }
        });
    });

    // 点击舞台其他区域收起导航
    document.addEventListener('click', (e) => {
        if (bottomNav.classList.contains('expanded') && !bottomNav.contains(e.target)) {
            setBottomNavExpanded(false);
        }
    });
}

export function toggleAutoMode() {
    state.autoMode = !state.autoMode;
    const btn = document.getElementById('btn-auto');
    if (btn) btn.classList.toggle('active', state.autoMode);

    if (state.autoMode) {
        // 自动模式仅消费已返回的多句队列，队列为空时不再请求新 AI
        state.autoTimer = setInterval(() => {
            // ★C1.5 模式闸：移动模式下"自动播放"不接管节奏。
            //   为什么必须在这里拦：本循环第一件事是 `if (state.typewriterActive) skipTypewriter()`
            //   ⇒ 若不拦，走路时每 2.5s 就会把移动正文的逐字显影**一键跳完**（体验割裂）。
            //   为什么只 `return` 不 `clearInterval`：离开移动模式后自动播放应恢复原样，
            //   停掉再重建会让"玩家按过 A 键"这个事实在跨模式时丢掉。
            if (state.layerMode === 'movement' || state.layerMode === 'realm') return;
            if (state.typewriterActive) {
                skipTypewriter();
            } else if (state.dialogueQueue && state.dialogueQueue.length > 0) {
                advanceDialogue();
            }
        }, 2500);
    } else {
        clearInterval(state.autoTimer);
    }
}

export async function skipDialogue() {
    for (let i = 0; i < 3; i++) await advanceDialogue();
}

function bindPanelTriggers() {
    // 顶部菜单 + 底部导航
    document.querySelectorAll('#top-hud .hud-menu-btn[data-panel], #bottom-nav .nav-item[data-panel]').forEach(item => {
        item.addEventListener('click', () => {
            togglePanel(item.dataset.panel);
        });
    });

    // 底部导航展开/收起
    bindBottomNavToggle();

    // 地图按钮：打开独立地图窗口（非面板）
    const navMap = document.getElementById('nav-map');
    if (navMap) {
        navMap.addEventListener('click', () => {
            if (state.layerMode === 'realm' || state._realmLoading) {
                import('./realm-layer.js?v=91').then(m => m.showRealmParentToast()).catch(() => {});
                return;
            }
            // ★P2B 四类操作禁用之④ 场景移动入口：sealing 等待态不开地图窗（不开新入口去走移动链）
            if (isSealingLocked()) { showSealingWaitToast(); return; }
            // ★★DLGLOCK L-4（TD-20261214-DLGLOCK §一 · 乙案锁）：对话展开中**地图移动入口禁用**
            //   —— 只给统一提示（地图窗是独立窗口、读不到主窗会话态；放开它会绕过后端闸变成"点了没反应"）。
            if (isDialogueOpen()) { showDialogueMoveTimeLockToast(); return; }
            if (!state.gameId) return;
            const params = new URLSearchParams();
            params.set('gameId', state.gameId);
            if (state.saveId) params.set('saveId', state.saveId);
            window.open('/map-window.html?' + params.toString(), '_blank');
        });
    }

    // ★2026-10-26（TD-20261026-VOICE-NAV）：传音按钮——**打开菜单面板并直接进传音子菜单**
    //   ★传音窗在 `#panel-menu` 里（`menu-panel.js:188` `renderMessageSubmenu`）⇒ 不走 `data-panel` 通用闸，
    //     而是照 `nav-map` 的**自定义点击**范例：先开菜单面板，再切到传音子菜单。
    const navMessages = document.getElementById('nav-messages');
    if (navMessages) {
        navMessages.addEventListener('click', async () => {
            togglePanel('menu');                    // ★先开菜单面板
            const { renderMessageSubmenu } = await import('./menu-panel.js?v=91');
            renderMessageSubmenu();                 // ★直接进传音子菜单
        });
    }

    // 右侧浮动按钮（带 data-panel）
    document.querySelectorAll('#right-floaters .floater-btn[data-panel]').forEach(btn => {
        btn.addEventListener('click', () => {
            togglePanel(btn.dataset.panel);
        });
    });

    // 关闭按钮
    document.querySelectorAll('.panel-close[data-close]').forEach(btn => {
        btn.addEventListener('click', closeAllPanels);
    });

    // 遮罩关闭
    const overlay = document.getElementById('panel-overlay');
    if (overlay) {
        overlay.addEventListener('click', closeAllPanels);
    }
}

function bindFloaters() {
    const autoBtn = document.getElementById('btn-auto');
    if (autoBtn) {
        autoBtn.addEventListener('click', toggleAutoMode);
    }

    // P1-6: 跳过按钮支持长按快进
    const skipBtn = document.querySelector('#right-floaters .floater-btn:nth-child(2)');
    if (skipBtn) {
        bindLongPressSkip(skipBtn);
    }

    const cameraBtn = document.getElementById('btn-camera');
    if (cameraBtn) {
        cameraBtn.addEventListener('click', cycleZoom);
    }

    // P1-6: 快速设置按钮改为展开小面板（而非打开完整设置面板）
    const quickSettingsBtn = document.querySelector('#right-floaters .floater-btn[data-panel="settings"]');
    if (quickSettingsBtn) {
        quickSettingsBtn.removeAttribute('data-panel'); // 避免与 bindPanelTriggers 冲突
        quickSettingsBtn.addEventListener('click', toggleQuickSettings);
    }
}

// P1-6: 长按跳过逻辑
let skipInterval = null;
function bindLongPressSkip(btn) {
    const startSkip = () => {
        if (state.layerMode === 'realm') return;
        // ★C1.5 模式闸：移动模式没有"对话队列"可跳 —— 这只手要跳的是这一程的正文；
        //   ★★P4（2026-10-20）更正：移动的**翻页**归点正文 / 空格 / →（都不花息）；
        //     本快捷键在移动模式**只跳显影**（连点快进可能一路把队列读完，与"读一句点一下"的手感冲突）。
        if (state.layerMode === 'movement') return;
        btn.classList.add('skip-active');
        // 先跳过当前逐字
        skipTypewriter();
        // 然后快速连续推进队列中的下一条，不请求新 AI
        skipInterval = setInterval(() => {
            if (state.typewriterActive) {
                skipTypewriter();
            } else if (state.dialogueQueue && state.dialogueQueue.length > 0) {
                advanceDialogue();
            } else {
                stopSkip();
            }
        }, 400);
    };
    const stopSkip = () => {
        btn.classList.remove('skip-active');
        if (skipInterval) {
            clearInterval(skipInterval);
            skipInterval = null;
        }
    };

    let pressTimer = null;
    btn.addEventListener('mousedown', () => {
        pressTimer = setTimeout(startSkip, 500);
    });
    btn.addEventListener('mouseup', () => {
        clearTimeout(pressTimer);
        stopSkip();
    });
    btn.addEventListener('mouseleave', () => {
        clearTimeout(pressTimer);
        stopSkip();
    });
    // 移动端触摸支持
    btn.addEventListener('touchstart', (e) => {
        e.preventDefault();
        pressTimer = setTimeout(startSkip, 500);
    });
    btn.addEventListener('touchend', () => {
        clearTimeout(pressTimer);
        stopSkip();
    });
    // 普通单击：仅跳过当前逐字/推进队列（不请求新 AI）
    btn.addEventListener('click', () => {
        if (state.layerMode === 'realm') return;
        // ★C1.5：移动模式下这只手只保留"跳过显影"（正文的**翻页**归点正文/空格/→，★★P4）
        if (state.layerMode === 'movement') {
            if (state.typewriterActive) skipTypewriter();
            return;
        }
        if (state.typewriterActive) {
            skipTypewriter();
        } else if (state.dialogueQueue && state.dialogueQueue.length > 0) {
            advanceDialogue();
        }
    });
}

// P1-6: 快速设置面板
function toggleQuickSettings() {
    let panel = document.getElementById('quick-settings-panel');
    if (panel) {
        panel.classList.toggle('active');
        return;
    }
    const uiSettings = getStoredUISettings();
    panel = document.createElement('div');
    panel.id = 'quick-settings-panel';
    panel.className = 'quick-settings-panel';
    panel.innerHTML = `
        <h4>快速设置</h4>
        <label>
            逐字速度
            <select id="quick-typewriter-speed">
                ${Object.keys(TYPEWRITER_SPEEDS).map(k =>
                    `<option value="${k}" ${state.typewriterSpeed === k ? 'selected' : ''}>${speedLabel(k)}</option>`
                ).join('')}
            </select>
        </label>
        <label>
            字体大小
            <input type="range" id="quick-font-size" min="12" max="24" value="${parseInt(getComputedStyle(document.documentElement).fontSize, 10) || 16}">
        </label>
        <label>
            <input type="checkbox" id="quick-xiangshu-hud" ${state.xiangshuHud !== false ? 'checked' : ''}>
            象数 HUD 高亮
        </label>
        <label>
            对话栏透明度
            <div class="quick-opacity-row">
                <span class="quick-opacity-label">透</span>
                <input type="range" id="quick-dialogue-opacity" min="0.2" max="1.0" step="0.01" value="${uiSettings.dialogueOpacity}">
                <span class="quick-opacity-label">实</span>
                <span class="quick-opacity-value" id="quick-dialogue-opacity-val">${Math.round(uiSettings.dialogueOpacity * 100)}%</span>
            </div>
        </label>
    `;
    document.getElementById('game-container')?.appendChild(panel);
    panel.classList.add('active');

    // 绑定事件
    panel.querySelector('#quick-typewriter-speed').addEventListener('change', (e) => {
        setState({ typewriterSpeed: e.target.value });
    });
    panel.querySelector('#quick-font-size').addEventListener('input', (e) => {
        const size = e.target.value + 'px';
        document.querySelector('.dialogue-text').style.fontSize = size;
    });
    panel.querySelector('#quick-xiangshu-hud').addEventListener('change', (e) => {
        setState({ xiangshuHud: e.target.checked });
        document.body.classList.toggle('xiangshu-hud-disabled', !e.target.checked);
    });

    // 快速设置面板：对话栏透明度实时调节
    const opacityInput = panel.querySelector('#quick-dialogue-opacity');
    const opacityVal = panel.querySelector('#quick-dialogue-opacity-val');
    if (opacityInput) {
        opacityInput.addEventListener('input', (e) => {
            const v = parseFloat(e.target.value);
            if (opacityVal) opacityVal.textContent = `${Math.round(v * 100)}%`;
            applyUISettings({ ...uiSettings, dialogueOpacity: v });
        });
        opacityInput.addEventListener('change', (e) => {
            setUISettings({ dialogueOpacity: parseFloat(e.target.value) });
        });
    }

    // 点击外部收起
    setTimeout(() => {
        document.addEventListener('click', function closePanel(e) {
            if (!panel.contains(e.target) && !e.target.closest('#right-floaters')) {
                panel.classList.remove('active');
                document.removeEventListener('click', closePanel);
            }
        });
    }, 0);
}

function speedLabel(key) {
    const map = { slow: '慢', medium: '中', fast: '快', instant: '瞬间' };
    return map[key] || key;
}

// ══════════════════════════════════════════════════════════════════════════
// ★V-22c（TD-20261214-V22C-HISTREFRESH · R-1~R-4）：历史面板打开时自动刷新
//
// 【锁位】历史面板**没有独立打开入口**——与 menu/scene/character/faction/experience/
//   settings 六个面板共用唯一入口 `togglePanel()`（本文件 `export function togglePanel`）：
//   它先 `panel.classList.add('active')`，再 `panelLoaders[panelName]()` 分发加载。history
//   的三条触发路径（① ↺ 浮动钮 `#right-floaters .floater-btn[data-panel="history"]`
//   ← `main-window.html` → `bindPanelTriggers`；② 底部 `#nav-history[data-panel="history"]`
//   → 同一 `bindPanelTriggers`；③ 键盘 ← ⇒ `togglePanel('history')`）都收口到这一处。
//
// 【为什么不把 `togglePanel` 改 async】它是**七面板共用**的——改成 async + `await loader()`
//   会让每次开面板都多一层等待语义，且 menu 的「先开菜单再进传音子菜单」（`nav-messages`）
//   这类"打开后立刻接着做下一件事"的调用会跟着改变时序 ⇒ 拖慢/扰动其它面板。
//   ⇒ **只把 `panelLoaders.history` 换成异步刷新器**：`togglePanel` 逐字不动，其它面板
//   同步加载照旧；history 自己先铺占位再 fetch，UI 不白屏、不阻塞平台。
//
// 【R-1】`refreshHistoryBeforeOpen`：先 `fetchAndMergeDialogueHistory(saveId, gameId)`（与
//   开机同一读口：后端首屏 50 轮 + 本地离线缓存按 clientMessageId 去重合并）⇒
//   `setState({ dialogueHistory: merged })` ⇒ 最后 `loadHistoryPanel()`。
// 【R-2】加载期面板内先给「正在加载历史…」占位；fetch 抛 ⇒ `console.warn` **一次**、
//   **不覆写** `state.dialogueHistory` ⇒ `finally` 里仍用旧数据渲染（不崩、不阻塞）。
// 【R-3】`isRefreshingHistory` 防重入：连点只发一次 fetch，`finally` 无条件清标志。
// 【V22C-4 缺省不 prefetch】本文件内 `fetchAndMergeDialogueHistory` **只在**本函数里被
//   调用（开机那一次在 `main.js:121`，属既有链、本批未动）⇒ 面板没打开就一次都不拉。
// ══════════════════════════════════════════════════════════════════════════
let isRefreshingHistory = false;

async function refreshHistoryBeforeOpen() {
    // R-3：已在刷新 ⇒ 连点直接让位（占位已在屏上，不再发第二次 fetch）
    if (isRefreshingHistory) return;
    isRefreshingHistory = true;

    // R-2：先占位——此刻面板已被 `togglePanel` 置 active，不铺占位就会露出上一次的旧内容/空白
    const container = document.querySelector('#panel-history .panel-body');
    if (container) {
        container.innerHTML = '<div class="panel-empty">正在加载历史…</div>';
    }

    try {
        // R-1：拉后端 + 合并本地缓存（service 侧去重/时间升序口径不变，本批未动 service）
        const merged = await fetchAndMergeDialogueHistory(state.saveId, state.gameId);
        setState({
            dialogueHistory: merged,
            // ★meta 必须与"重拉后手里只有首屏 50 轮"对齐：否则"加载更多"的 offset 会停在
            //   上次往深处翻的位置 ⇒ 跳过中间那段（R-4 不动加载更多的**代码**，只把它的
            //   起点喂正）。形状与开机路径 `main.js:126-131` 逐字同形。
            dialogueHistoryMeta: { loaded: 50, hasMore: true, isLoading: false }
        });
    } catch (e) {
        // R-2：失败不崩、不覆写 ⇒ 下面 finally 用旧 state.dialogueHistory 渲染
        console.warn('[History] 打开面板刷新历史失败，沿用旧数据:', e.message);
    } finally {
        // R-3：标志必清（成功/失败/抛都一样）；R-1：渲染放在最后
        isRefreshingHistory = false;
        loadHistoryPanel();
    }
}

// P1-6: 渲染历史回看面板（最近 20 条对话）
export function loadHistoryPanel() {
    const container = document.querySelector('#panel-history .panel-body');
    if (!container) return;

    const history = state.dialogueHistory || [];
    if (history.length === 0) {
        container.innerHTML = '<div class="panel-empty">暂无对话历史</div>';
        return;
    }

    const grouped = groupHistoryByDate(history);
    if (grouped.length === 0) {
        container.innerHTML = '<div class="panel-empty">暂无对话历史</div>';
        return;
    }

    // 默认展开最近的一天
    if (expandedHistoryDates.size === 0) {
        expandedHistoryDates.add(grouped[0][0]);
    }

    const meta = state.dialogueHistoryMeta || { loaded: 0, hasMore: true, isLoading: false };

    container.innerHTML = `
        <div class="history-dates">
            ${grouped.map(([date, items]) => {
                const expanded = expandedHistoryDates.has(date);
                return `
                <div class="history-date-group ${expanded ? 'expanded' : ''}" data-date="${date}">
                    <div class="history-date-header">
                        <span class="history-date-arrow">${expanded ? '▼' : '▶'}</span>
                        <span class="history-date-label">${date}</span>
                        <span class="history-date-count">(${items.length} 条)</span>
                    </div>
                    <div class="history-date-items" style="${expanded ? '' : 'display:none;'}">
                        ${items.map((item, index) => renderHistoryItem(item, history.indexOf(item))).join('')}
                    </div>
                </div>
                `;
            }).join('')}
        </div>
        ${meta.hasMore ? `
        <div class="history-load-more">
            <button class="history-load-more-btn" ${meta.isLoading ? 'disabled' : ''}>
                ${meta.isLoading ? '加载中...' : '加载更早'}
            </button>
        </div>
        ` : '<div class="history-load-more history-no-more">已加载全部历史</div>'}
    `;

    // 绑定日期展开/收起
    container.querySelectorAll('.history-date-header').forEach(header => {
        header.addEventListener('click', () => {
            const group = header.closest('.history-date-group');
            const date = group.dataset.date;
            const items = group.querySelector('.history-date-items');
            const arrow = header.querySelector('.history-date-arrow');
            const isExpanded = expandedHistoryDates.has(date);
            if (isExpanded) {
                expandedHistoryDates.delete(date);
                items.style.display = 'none';
                arrow.textContent = '▶';
                group.classList.remove('expanded');
            } else {
                expandedHistoryDates.add(date);
                items.style.display = 'block';
                arrow.textContent = '▼';
                group.classList.add('expanded');
            }
        });
    });

    // 绑定历史动作按钮：user 引用、assistant 本地重读
    container.querySelectorAll('.history-replay-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const idx = parseInt(btn.dataset.index, 10);
            const action = btn.dataset.action;
            const item = history[idx];
            if (!item || !item.text) return;

            if (action === 'quote' && item.role === 'user') {
                const input = document.getElementById('dialogue-input');
                if (input) {
                    input.value = item.text;
                    input.focus();
                    closeAllPanels();
                    console.log('[History] 引用玩家消息到输入框:', item.text);
                }
            } else if (action === 'reread' && item.role === 'assistant') {
                if (state.layerMode === 'realm') return;
                // ★★C1.6（清单⑧·**堵一个现存洞**）：移动模式下「重读」会把历史里那句对话
                //   直接铺进 `#dialogue-text`（`displayDialogueItem` 是全页 querySelector，
                //   不认模式）⇒ 玩家走在路上点一下重读，"这一程"的正文就被上一段对白盖掉了。
                //   ★为什么在这里拦而不是在 `displayDialogueItem` 里拦：那个函数是**两模式共用**的
                //     显影入口，在里面加"当前模式"的判断就是把展示器与模式耦合（C1.5 定的分层）；
                //     而"重读"本来就是**对话模式**的手势（它的语义是"再听一遍那句话"）。
                //   ★为什么 return 而不是给个提示：这一枚按钮在移动模式下本来就不该被当成
                //     "读这一程"用；静默回退比弹一句话更符合"点错了"的预期（同类先例：
                //     移动模式下 `#dialogue-close` / `#dialogue-send` 的处理器都是静默让位）。
                if (state.layerMode === 'movement') return;
                if (state.autoMode === true) {
                    toggleAutoMode();
                    import('./menu-panel.js?v=91')
                        .then(m => m.showToast('重读时已暂停自动播放；按 A 可重新开启', 'info'))
                        .catch(() => {});
                }
                const replayItem = {
                    content: item.text,
                    speaker: item.speaker,
                    characterId: item.characterId || null,
                    emotion: item.emotion || '平静',
                    avatar: item.avatar || null,
                    resonance: item.resonance ?? 2
                };
                displayDialogueItem(replayItem, null, -1);
                closeAllPanels();
                console.log('[History] 本地重读对话:', item.speaker, item.text);
            }
        });
    });

    // 绑定滚动懒加载
    const loadMoreBtn = container.querySelector('.history-load-more-btn');
    if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', () => loadMoreHistory(container));
    }

    // 面板滚动到底部时自动加载更多
    container.addEventListener('scroll', () => {
        if (!meta.hasMore || meta.isLoading) return;
        const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 80;
        if (nearBottom) loadMoreHistory(container);
    });
}

// P1: 渲染单条历史条目 HTML
function renderHistoryItem(item, realIndex) {
    const actionBtn = item.role === 'user'
        ? `<button class="history-replay-btn" data-action="quote" data-index="${realIndex}" title="将这条消息填入输入框">引用</button>`
        : `<button class="history-replay-btn" data-action="reread" data-index="${realIndex}" title="本地重新播放这条对话（不请求 AI、不写入历史）">重读</button>`;
    // ★★V-22f S-4（`TD-20261214-V22F-SYNC` §一）：徽标三态化 ——「发送中」中性（在途，不是异常）
    //   与「未同步」警示分开；`syncedNotLoaded`（已落库未载入）不挂任何徽标。
    //   判据只读 `pending` / `offline` 两格（由 dialogue-service 合并判定写入），本函数不重算。
    const pendingTag = item.pending
        ? '<span class="history-pending-tag" title="这条消息正在发送中，后端落库后即变正常">发送中</span>'
        : '';
    const offlineTag = (!item.pending && item.offline)
        ? '<span class="history-offline-tag" title="这条记录未同步到后端（可能是真丢：发送后未落库）">未同步</span>'
        : '';
    const hourLabel = getHistoryHourLabel(item);
    const timeTitle = `游戏时辰：${hourLabel}；${getHistoryRealTimeLabel(item)}`;
    return `
        <div class="history-item ${item.role}" data-index="${realIndex}">
            <div class="history-meta">
                <span class="history-speaker">${escapeHtml(item.speaker)}</span>
                <span class="history-time" title="${escapeHtml(timeTitle)}">${hourLabel}</span>
                ${pendingTag}
                ${offlineTag}
                ${actionBtn}
            </div>
            <div class="history-text">${escapeHtml(item.text)}</div>
        </div>
    `;
}

// P1: 懒加载更多历史
async function loadMoreHistory(container) {
    const meta = state.dialogueHistoryMeta || { loaded: 0, hasMore: true, isLoading: false };
    if (!state.saveId || meta.isLoading || !meta.hasMore) return;

    setState({ dialogueHistoryMeta: { ...meta, isLoading: true } });

    try {
        const { items, roundsCount } = await fetchBackendHistory(state.saveId, state.gameId, {
            limit: 50,
            offset: meta.loaded
        });

        if (items.length > 0) {
            const merged = [...state.dialogueHistory, ...items];
            setState({
                dialogueHistory: merged,
                dialogueHistoryMeta: {
                    loaded: meta.loaded + roundsCount,
                    hasMore: roundsCount === 50,
                    isLoading: false
                }
            });
        } else {
            setState({
                dialogueHistoryMeta: { ...meta, hasMore: false, isLoading: false }
            });
        }

        // 重新渲染以反映新数据
        loadHistoryPanel();
    } catch (e) {
        console.warn('[History] 加载更多历史失败:', e.message);
        setState({ dialogueHistoryMeta: { ...meta, isLoading: false } });
        loadHistoryPanel();
    }
}

function escapeHtml(text) {
    if (text == null) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function pushInputHistory(text) {
    if (!text) return;
    inputHistory.push(text);
    if (inputHistory.length > 50) inputHistory.shift();
    inputHistoryIndex = -1;
}

export function bindEvents() {
    // 点击对话区推进（仅点击文本区域，不触发输入框）
    const dialogueLayer = document.getElementById('dialogue-layer');
    if (dialogueLayer) {
        dialogueLayer.addEventListener('click', (e) => {
            // ★★V-24 P2 W-4（TD-20261214-V24-P2）：**一次点击只做一件事** ——
            //   动作条/类别提示是 `#dialogue-layer` 里的新节点，若不排除，点「（点头）」会
            //   ①发送一条动作 ②顺带翻一页（队列里还有她的话时玩家会看到"自己说完话正文又跳一段"）。
            //   ★这里只加 `closest` 排除（只用参数 `e`，不引入新符号）——`movement-click-advance-anchors`
            //     的 `new Function` 真跑绑定清单不变；动作条自身 handler 另有 stopPropagation 双闸。
            if (e.target.closest('#dialogue-input') || e.target.closest('#dialogue-send')
                || e.target.closest('#quick-actions') || e.target.closest('#category-hints')
                || e.target.closest('#dialogue-invite')) return;
            // 逐字显影时先跳过
            if (state.typewriterActive) {
                skipTypewriter();
                return;
            }
            // ★★P4（2026-10-20 · 雷中午实测「点对话框就继续」）· **恢复 GALGAME 范式**
            //
            // 【一层·改了什么】删掉 P3-1 那条 `if (state.layerMode === 'movement') return;`：
            //   现在是「显影中 → `skipTypewriter()`（上面已 return）；显影完 → **推进队列**」，
            //   与自动播放那段（本文件 `toggleAutoMode` 内的 2.5s 循环）**逐字同构**。
            //   ★这里**不写**任何 `layerMode` 判据 —— 队列选择只有一处实现：
            //     `advanceDialogue()` 里的 `state.layerMode === 'movement' ? state.movementQueue : state.dialogueQueue`
            //     （`dialogue-service.js:830`）。在这儿再写一份"移动推哪个"就是第二份判据，改一处漏一处。
            //
            // 【二层·为什么 P3-1 那条是"治错了"】P3 实测到的病是「点正文会推进 **`dialogueQueue`**
            //   （移动模式下还留着上一段对白的残留）」⇒ ★**根因是"读错了队列"，不是"不该推进"**。
            //   P3 当时用"整段 return"堵住，代价就是雷说的那句「你是让点那个**继续按钮**才能够继续」
            //   —— 翻页被迫交给按钮，而按钮本身还承担"发送玩家输入"⇒「**继续按钮承载了两个功能，
            //   容易误操作**」（雷 2026-10-20 中午）。故本批 P4 把判据搬回"按模式取队列"。
            //
            // 【三层·安全性（为什么可以放心推进）】`movementQueue` 里装的是**已经拿到手的段**
            //   （只在 `/advance` / `/open` 回包后由 `enqueueNewMovementParts()` 填）⇒
            //   点正文只 `shift()` + 显示，**不发** `/movement/advance` ⇒ **不花息**、
            //   也不会撞上那条"没有幂等键"的坑。队列空时 `advanceDialogue()` 只打一行
            //   console（`队列为空，等待玩家输入`），**不会自发请求 AI**。
            //   ⇒ 误点正文的唯一后果是"读完这一段"，不是"多走一息"。
            //
            // ★锚（`tests/movement-click-advance-anchors.test.js`）：
            //   G1 移动模式显影完点正文 ⇒ 推进 `movementQueue`（一条不少地少一条）；
            //   G2 移动模式显影中点正文 ⇒ 只 `skipTypewriter`、不推进；
            //   G3 ★点正文**不会**推进 `dialogueQueue`（P3 那个真问题仍然被堵住）；
            //   G9 反事实：把"按模式推进"改回"只推进 dialogueQueue" ⇒ G1 必红。
            advanceDialogue();
        });
    }

    // 收起/展开对话框（TD-TOUCHMOOD §十四 · 雷 2026-09-22）
    // ★收起后 `#dialogue-layer` 不再覆盖屏幕下部 ⇒ **立绘下半身（初/二爻点位）与名字标签同时解锁**。
    // ★必须 stopPropagation：否则点击冒泡到上面的「点击推进」处理器 ⇒ **收起的同时误推进一轮对话**。
    const collapseBtn = document.getElementById('dialogue-collapse-btn');
    if (collapseBtn && dialogueLayer) {
        collapseBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const collapsed = dialogueLayer.classList.toggle('collapsed');
            collapseBtn.textContent = collapsed ? '▴' : '▾';
            collapseBtn.title = collapsed ? '展开对话框' : '收起对话框（看立绘）';
            // ★观画模式开关（雷 2026-09-22 定音）：「**只有关闭对话框，才会显示**（六爻触发框 / 心境徽记）」
            //   ——收起对话框 = 玩家进入"看立绘"态 ⇒ 此时才亮出触碰提示，平时保持画面纯净。
            //   ★挂 `body` 而非 `#dialogue-layer`：徽记与触发框在 `#stage-wrapper` 里，需要**跨层**联动。
            document.body.classList.toggle('dialogue-collapsed', collapsed);
        });
    }

    // 输入框发送 + 历史召回
    // ★C1.5：`#dialogue-input` / `#dialogue-send` 现在**一层两用**（移动模式里是「继续」+ 闲聊输入）。
    //   两边各自在入口判模式：本处是"对话珠"的语义，移动模式一律不进；
    //   移动模式的绑定在 `movement-layer.js` 的 `bindLayerOnce()`（同一枚元素，两种语义，边界在入口）。
    const input = document.getElementById('dialogue-input');
    const sendBtn = document.getElementById('dialogue-send');
    if (input && sendBtn) {
        sendBtn.addEventListener('click', () => {
            if (state._realmLoading) {
                void import('./menu-panel.js?v=91').then(m => m.showToast('正在恢复游境，请稍候', 'info')).catch(() => {});
                return;
            }
            if (state.layerMode === 'movement') return;
            if (state.layerMode === 'realm') {
                const text = input.value.trim();
                void import('./realm-layer.js?v=91')
                    .then(m => m.continueRealmFromInput(text))
                    .catch(error => console.warn('[Interactions] realm continue 失败:', error?.message || error));
                return;
            }
            // ★P2B 四类操作禁用之② 发送：sealing 等待态不请求 /api/dialogue（hud 也置了 disabled，这里兜闸）
            if (isSealingLocked()) { showSealingWaitToast(); return; }
            const text = input.value.trim();
            if (!text) {
                // ★★V-24 P2 W-1（TD-20261214-V24-P2）：空输入 ⇒ **触发第一条快捷动作**（默认「（沉默）」）。
                //   · 位次：movement 闸（上）与 sealing 闸（再上）**都在前面**——保留，不许劫走移动模式的「继续」、
                //     不许绕过封珠锁（INV-V24-P1 §1.3）。
                //   · kill/关闭 ⇒ `firstQuickActionText()` 返 null ⇒ 这里 return = **旧 no-op**
                //     （旧代码本来就是 `if (!text) return;`，**不发 `'continue'`**；口径纠偏见 INV-V24-P1 §〇）。
                const quickAction = firstQuickActionText();
                if (!quickAction) return;
                pushInputHistory(quickAction);
                advanceDialogue(quickAction);
                return;
            }
            pushInputHistory(text);
            advanceDialogue(text);
            input.value = '';
        });
        input.addEventListener('keydown', (e) => {
            if (state._realmLoading) {
                e.preventDefault();
                void import('./menu-panel.js?v=91').then(m => m.showToast('正在恢复游境，请稍候', 'info')).catch(() => {});
                return;
            }
            // ★C1.5：移动模式下 Enter = 「继续」（由 movement-layer 绑定），本处理器整段让位
            if (state.layerMode === 'movement') return;
            if (state.layerMode === 'realm' && e.key === 'Enter') {
                e.preventDefault();
                void import('./realm-layer.js?v=91')
                    .then(m => m.continueRealmFromInput(input.value.trim()))
                    .catch(error => console.warn('[Interactions] realm Enter 失败:', error?.message || error));
                return;
            }
            // ★P2B 四类操作禁用之① 输入框：sealing 等待态回车不发送
            if (isSealingLocked()) { showSealingWaitToast(); return; }
            if (e.key === 'Enter') {
                const text = input.value.trim();
                if (!text) {
                    // ★★V-24 P2 W-1：回车空输入与「发送」按钮同语义（同取词口、同一发送链、同一 kill 语义）
                    const quickAction = firstQuickActionText();
                    if (!quickAction) return;
                    pushInputHistory(quickAction);
                    advanceDialogue(quickAction);
                    return;
                }
                pushInputHistory(text);
                advanceDialogue(text);
                input.value = '';
                return;
            }
            // 上键召回历史输入
            if (e.key === 'ArrowUp') {
                if (inputHistory.length === 0) return;
                if (inputHistoryIndex < 0) inputHistoryIndex = inputHistory.length;
                inputHistoryIndex = Math.max(0, inputHistoryIndex - 1);
                input.value = inputHistory[inputHistoryIndex];
                e.preventDefault();
                return;
            }
            // 下键返回较新历史输入或清空
            if (e.key === 'ArrowDown') {
                if (inputHistory.length === 0 || inputHistoryIndex < 0) return;
                inputHistoryIndex += 1;
                if (inputHistoryIndex >= inputHistory.length) {
                    inputHistoryIndex = -1;
                    input.value = '';
                } else {
                    input.value = inputHistory[inputHistoryIndex];
                }
                e.preventDefault();
            }
        });
    }

    const realmSealBtn = document.getElementById('realm-seal');
    if (realmSealBtn) {
        realmSealBtn.addEventListener('click', () => {
            if (state.layerMode !== 'realm') return;
            void import('./realm-layer.js?v=91')
                .then(m => m.sealRealm())
                .catch(error => console.warn('[Interactions] realm seal 失败:', error?.message || error));
        });
    }

    // ★★V-24 P2 W-2（TD-20261214-V24-P2）：快捷动作条接线 —— **本模块只注入发送口**。
    //   · 发送链仍只有一条：`pushInputHistory → advanceDialogue(text)`（与输入框/「发送」逐字同链）；
    //   · click 不直接调 `advanceDialogue`（quick-actions 的 handler 只调本回调）⇒ 不会出现第二份发送判据；
    //   · 移动模式/sealing 在这里再兜一道（与 `#dialogue-send` 同判据；quick-actions 内另有模式闸）。
    //   · 类别词的点击由 quick-actions 自己处理（只填输入框，**不走本回调**——Q3 定音）。
    initQuickActions({
        onSend: (actionText) => {
            if (state.layerMode === 'movement') return;
            if (state.layerMode === 'realm') return;
            if (isSealingLocked()) { showSealingWaitToast(); return; }
            const text = String(actionText || '').trim();
            if (!text) return;
            pushInputHistory(text);
            advanceDialogue(text);
            if (input) input.value = '';
        }
    });

    // TD-QMZ-006（雷定音 2026-08-10）：结束对话显式封珠按钮——点击调 closeCurrentDialogue('natural')
    // ★TD-20261212-DIALOGSEAL-P2A（F-2'）：封珠后的**清态/舞台刷新/同行入口**统一由
    //   dialogue-service.js 的 `_afterSeal(source)` 收口（三条路共用），本处理器只负责：
    //   ① 已封 ⇒ 不请求 /close（一次性提示后直接 return）② 按回包分流提示（已封静默 / 真失败才报错）。
    // ★C1.5：移动模式下这枚按钮是「到此为止」= `POST /advance {action:'end'}`
    //   （封珠 + 抵达，由服务层迁位置）⇒ **这里必须整段让位**，否则会去封一颗"当前对话珠"
    //   （移动模式下它可能是上一段对话留下的 open 珠）—— 那是另一件事，会双写。
    const closeBtn = document.getElementById('dialogue-close');
    if (closeBtn) {
        if (typeof mountClosingInputBar === 'function') {
            try { mountClosingInputBar(); } catch (_) { /* 输入条挂载失败不影响原结束按钮 */ }
        }
        closeBtn.addEventListener('click', async () => {
            if (state.layerMode === 'movement') return; // 移动模式：见 movement-layer.js 的同名绑定
            if (state.layerMode === 'realm') {
                void import('./realm-layer.js?v=91')
                    .then(m => m.leaveRealm())
                    .catch(error => console.warn('[Interactions] realm leave 失败:', error?.message || error));
                return;
            }
            // ★P2B 四类操作禁用之③ 封珠按钮：sealing 等待态 ⇒ 不请求 /close、不弹失败，只提示等待
            if (isSealingLocked()) { showSealingWaitToast(); return; }
            // ★★MANUALCLOSE（C-5）：请求在途（她正在回应）⇒ **不许点结束**——
            //   手动封珠会在 `/close` 里多跑一次 AI，与在途普通轮并发会出双 AI/幽灵珠（P1 D-1）。
            //   hud.js 的 `applySealingLock` 已按 `on || loading` 禁用按钮；这里再兜一道（键盘/脚本路径）。
            if (state._dialogueLoading) {
                console.info('[Interactions] 上一句仍在回应中（_dialogueLoading）⇒ 本次结束不发起');
                return;
            }
            // ★F-2'：已被系统封珠（九息封顶自动封 / 已封幂等）⇒ **直接 return，不请求 /close**；
            //   一次性 info 提示（不弹「封珠失败」、不产生后端 404 日志）。
            if (state.dialogueMeta && state.dialogueMeta.phase === 'sealed') {
                if (!sealedToastShown) {
                    sealedToastShown = true;
                    import('./menu-panel.js?v=91').then(m => m.showToast('此段已封珠', 'info')).catch(() => {});
                }
                return;
            }
            if (!state.dialogueMeta) return; // 无进行中对话不动作
            // ★★V-25 W-1（TD-20261214-V25-INVITEFIX）：**结束对话 = 直接封珠**——
            //   不再弹「邀她同行」卡（拆两入口）；`playerInvite:null` ⇒ 请求体不带该键（旧形状）。
            //   同一轮手动收束（`manualSealRound:true`）照走；邀约走下方独立「邀她同行」按钮。
            closeBtn.disabled = true; // 防连点（并发短路后端亦有兜底）
            let result = null;
            let closingFlowSkipReport = false;
            try {
                // ★TD-20270102-CLOSING-FREE-INPUT：若结束输入框有内容则走自由结束编排（方案甲）；空则走原默认模板路径
                const freeOut = (typeof runClosingButtonClick === 'function')
                    ? await runClosingButtonClick({ closeCurrentDialogue })
                    : { handled: false, skipReport: false };
                closingFlowSkipReport = !!(freeOut && freeOut.skipReport);
                if (freeOut && freeOut.handled) result = freeOut.result;
                else result = await closeCurrentDialogue('natural', { playerInvite: null });
            } finally {
                closeBtn.disabled = false;
            }
            // 封珠后提示分流（含 ★V-25 W-4 缺块「她没接这个话头」）统一走 reportSealResult（自由流拦截/取消/400 已自行红字提示，跳过失败误报）。
            if (!closingFlowSkipReport) reportSealResult(result, { inviteAsked: false });
        });
    }

    // ★★V-25 W-1/W-2（TD-20261214-V25-INVITEFIX）：**「邀她同行」独立入口**——
    //   点它 ⇒ 选目的地 ⇒ 带 `playerInvite` 触发**同一轮** `/close`（手动收束+判定；W-6 同一处）。
    //   位次：所有既有闸之后、`/close` 之前 —— `playerInvite` 只能随那次封珠请求入体（V-14 W-6 不变量）；
    //   她已在邀你（`hasHerInvitePending`）⇒ 入口隐藏（hud.js）+ 此处再兜一道（不弹卡、不封珠）。
    const inviteBtn = document.getElementById('dialogue-invite');
    if (inviteBtn) {
        inviteBtn.addEventListener('click', async () => {
            if (state.layerMode === 'movement') return;      // 移动模式不显示/不动作
            if (state.layerMode === 'realm') return;
            if (isSealingLocked()) { showSealingWaitToast(); return; }
            if (state._dialogueLoading) {
                console.info('[Interactions] 上一句仍在回应中（_dialogueLoading）⇒ 本次邀约不发起');
                return;
            }
            if (state.dialogueMeta && state.dialogueMeta.phase === 'sealed') {
                if (!sealedToastShown) {
                    sealedToastShown = true;
                    import('./menu-panel.js?v=91').then(m => m.showToast('此段已封珠', 'info')).catch(() => {});
                }
                return;
            }
            if (!state.dialogueMeta) return;
            // ★W-2：她已在邀你 ⇒ 不显示/禁用（hud 已隐藏；这里再兜一道，绝不覆盖她的邀请）。
            if (hasHerInvitePending(state.pendingDestination)) {
                console.info('[Interactions] 她已有邀约/去向意向，跳过「邀她同行」入口');
                return;
            }
            inviteBtn.disabled = true; // 弹卡期间防连点（也防两张卡叠层）
            let p5Seal = null;
            try {
                p5Seal = await promptPlayerInviteBeforeSeal();
            } finally {
                inviteBtn.disabled = false;
            }
            if (!p5Seal || !p5Seal.invite) return;   // 取消/不可用：不封珠、不留任何会话态
            const p5Invite = p5Seal.invite;
            inviteBtn.disabled = true; // 防连点（并发短路后端亦有兜底）
            let result = null;
            try {
                result = await closeCurrentDialogue('natural', { playerInvite: p5Invite });
            } finally {
                inviteBtn.disabled = false;
            }
            // ★W-4：同一收口——若回包 `sealRound.inviteAnswer.decision` 为空（缺块）⇒「她没接这个话头」。
            reportSealResult(result, { inviteAsked: true });
        });
    }

    bindPanelTriggers();
    bindFloaters();

    // 键盘快捷键
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeAllPanels();
            return;
        }

        // Dev 隐藏接口：Shift + O 打开观测台（仅在 dev 模式）
        if (e.shiftKey && (e.key === 'O' || e.key === 'o')) {
            e.preventDefault();
            if (state.isDev && typeof window.openObservatory === 'function') {
                window.openObservatory();
            }
            return;
        }

        // 输入框聚焦时不处理推进/面板切换热键，避免输入时误操作
        const activeElement = document.activeElement;
        const isTyping = activeElement && (
            activeElement.id === 'dialogue-input' ||
            activeElement.tagName === 'INPUT' ||
            activeElement.tagName === 'TEXTAREA' ||
            activeElement.isContentEditable
        );
        if (isTyping) return;

        if (state.activePanel) return;

        if (e.key === ' ' || e.key === 'ArrowRight') {
            e.preventDefault();
            // ★★P4（2026-10-20）· **键盘与点正文同语义**
            // 【一层·改了什么】删掉 P3-1 那道 `if (state.layerMode === 'movement') { …; return; }`
            //   （它当时只让移动模式"跳显影"，不肯推进）⇒ 现在两条输入通道走**同一个范式**：
            //   显影中 → `skipTypewriter()`；显影完 → `advanceDialogue()`。
            // 【二层·为什么必须一起改】空格/→ 是"点正文"的**同一台推进手势**（玩家不会认为
            //   鼠标和键盘该有两种语义）。只修鼠标那条，键盘这条路就会变成"按空格推不动"，
            //   成了半个 GALGAME —— 雷的"容易误操作"会换个入口再来一次。
            // 【三层·安全性同 click】判据仍只有 `advanceDialogue()` 里那一处"按模式取队列"；
            //   队列里是已到手的段 ⇒ 不花息、不发 `/movement/advance`；队列空只打一行 console。
            //   ★锚 G4（`tests/movement-click-advance-anchors.test.js`）。
            if (state.typewriterActive) {
                skipTypewriter();
            } else {
                advanceDialogue();
            }
        }
        if (e.key === 'ArrowLeft') {
            togglePanel('history');
        }
        if (e.key === 'a' || e.key === 'A') {
            toggleAutoMode();
        }
        if (e.key === 'z' || e.key === 'Z') {
            cycleZoom();
        }
    });
}
