/**
 * 传音窗口（前端）· 传统游戏"聊天窗口"形态（两级：会话列表 → 会话详情）
 *
 * ★雷 2026-09-22 实测反馈（两处修正）：
 *   ①「**是不是点击有问题**」—— 旧版是"点整张卡"，不是"**点开会话**"（不符合聊天窗口心智）；
 *      ⇒ 改为**两级**：先看**会话列表**（谁、几条未读、最后一句预览），**点某个人**才进详情。
 *   ②「**怎么显示的是编号？**」—— 旧版直接渲染 `fromCharacterId`（`char_xxx`）；
 *      ⇒ 后端已补 `fromName`，前端**名字优先**，拿不到才回退编号（并标明它是编号）。
 *
 * ★雷定音：「信物就是**给个 QQ 号**的性质，像是**开个聊天窗口**……学习传统游戏的成熟做法。」
 * ★后端权威（`services/messageBeadService`）：未到的信后端就不返回（"她还在路上"⇒ 这儿看不见）。
 * ★只收不发：传音是**她的话**；玩家回话走**对话珠**链（不新造一套 ⇒ 不污染对话链）。
 */

import { apiRequest } from './api.js?v=78';
import { state } from './state.js?v=78';
import { showToast } from './menu-panel.js?v=78';
// ★2026-10-08（`TD-20261008-VOICE-BEAD` B7）：时间洞与种类标签的**纯函数区**（零后端·零判定）
import { buildBubbleModel, mergeThread, threadActivityKey } from './message-present.js?v=78';
// ★批2（TD-20261224-FRONTEND-SB2）：传音栏迁入共用名录容器（只消费只读适配器；写口仍在本文件）
import { createMessageDirectory } from './directory/message-adapter.js?v=78';
// ★2026-10-10（`TD-20261010-VOICE-TOKEN-UI`）：
//   「交换传音号」入口 —— ★**复用既有读口**，不新造：
//     · 在场的人 = `sceneApi.characters`（`api.js:304-314`·★`heartbeat-handler.js:15` 逐字
//       "使用点已全部进唯一入口"）⇒ ★本处**只读**、不碰 `refreshStageCharacters` 的渲染口径。
import { sceneApi } from './api.js?v=78';
// ★★2026-10-10：时间取值走**公共模块**（★不写第四份 —— `hud.js`/`panels.js`/`time-axis.js`
//   原有三份逐字相同的实现，已一并收敛到 `game-time.js`）。
import { getGameTime } from './game-time.js?v=78';

const POLL_MS = 30000;
let _timer = null;

async function fetchInbox() {
    const saveId = state.saveId;
    if (!saveId) return { messages: [], contacts: [] };
    const r = await apiRequest(`/saves/${encodeURIComponent(saveId)}/messages`);
    return r?.data || { messages: [], contacts: [] };
}

// ★★2026-10-26（TD-20261026-VOICE-NAV · 雷定音「来信提示」）：**角标轮询**
//   ★面板关了也跑（★不新增请求频率——同一 `POLL_MS`，同一 `fetchInbox`）。
//   ★角标 = 未读数的**持久状态**（红点）；toast = 来信那一刻的**瞬时提示**。
//   ★两者不是一回事 ⇒ 都做。
const BADGE_POLL_MS = POLL_MS;
let _badgeTimer = null;
let _lastUnread = -1;                       // ★-1 = 未初始化（第一次不弹 toast）

async function updateBadge() {
    const badge = document.getElementById('nav-messages-badge');
    if (!badge) return;
    const data = await fetchInbox();
    const unread = (data.messages || []).filter(m => !m.read).length;
    if (unread > 0) {
        badge.textContent = String(unread);
        badge.style.display = 'inline-block';
    } else {
        badge.style.display = 'none';
    }
    // ★来信 ⇒ toast（★只在**变多**时弹，不是每次轮询都弹）
    if (_lastUnread >= 0 && unread > _lastUnread) {
        showToast('📨 有信至', 'info');
        // ★探针：来信提示（角标+toast）——★浏览器 console 里可见（F12）
        console.log('[观外实测][传音-角标] 未读=' + unread + '（上次=' + _lastUnread + '）');
    }
    _lastUnread = unread;
}

/** ★启动角标轮询（★面板未开时也跑——来信提示不该依赖"你开了传音窗"） */
export function startBadgePolling() {
    if (_badgeTimer) return;
    updateBadge();                            // ★立即跑一次（不等第一个 30s）
    _badgeTimer = setInterval(updateBadge, BADGE_POLL_MS);
}

/** ★停止角标轮询（面板卸载/登出时） */
export function stopBadgePolling() {
    if (_badgeTimer) { clearInterval(_badgeTimer); _badgeTimer = null; }
}

// ==MESSAGE_WINDOW_PURE_BEGIN==
const esc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// ★★2026-10-10（`TD-20261010-VOICE-TOKEN-UI`）：
//   ★本对标记之间 = **纯函数区**（零 DOM·零网络·零 import 依赖）⇒ 供锚做**真代码切片 eval**。
//   ★纪律（照 `message-present.js` 先例·`mood-badge-same-source.test.js:24-42`）：
//     **标记之间不得出现 `export`** —— 否则锚**显式抛错**（不静默假绿）。
//   ★为什么 `esc` 也放进切片：`renderGiveRows` 依赖它；★不复制一份（判例 ④-22 同一语义两处实现）。

/**
 * ★**请求体契约**（纯函数·可测 seam）—— `POST /saves/:saveId/messages/token`
 * ★后端口径（`routes/messages.js:125/139` 逐字）：`grant !== false` ⇒ **建立**；`grant === false` ⇒ **解除**。
 * ★故此处 `grant` 取 **strict boolean**（`=== true`）—— 宁可不给号，也不许"真值"蒙过语义。
 * @param {String} characterId 收号的人
 * @param {Boolean} grant true=建立 / false=解除
 * @returns {{characterId:String, grant:Boolean}}
 */
function canonTokenBody(characterId, grant) {
    return { characterId: String(characterId || ''), grant: grant === true };
}

/**
 * ★「可给号的人」段（★纯渲染·返回 HTML 串）
 * ★★**空 ⇒ 返回空串**（不许留"可给号的人："却没有内容的空壳 —— 锚 T3）
 * ★★**已有信物的人不进本段**（他们已在会话列表里 —— 锚 T4 防语义混淆）
 * @param {Array} people `sceneApi.characters` 的 `characters[]`（`{characterId, characterName, …}`）
 * @param {Set} hasToken 已有信物的人的 id 集合
 */
function renderGiveRows(people, hasToken) {
    const list = (people || []).filter(p => p && p.characterId && !hasToken.has(String(p.characterId)));
    if (!list.length) return '';
    const rows = list.map((p) => `
        <div class="msg-give-row" class="msg-give-row">
            <span class="msg-give-name">${esc(p.characterName || p.characterId)}</span>
            <button class="msg-give-btn" data-cid="${esc(p.characterId)}">给她传音号</button>
        </div>`).join('');
    return `
        <div class="msg-give">
            <div class="game-menu-hint msg-give-hint">📮 可给号的人（同在此处）</div>
            ${rows}
        </div>`;
}
// ==MESSAGE_WINDOW_PURE_END==

// **2026-10-10 作者口（雷问“作者口在哪”）：
//   后端 `routes/messages.js:82` 早有 `POST /:saveId/messages/send`
//   （契约 `{characterId, content, channel, source, ...}`），但**前端从未调用它**
//   => “作者手写一条测试传音”这个动作**只有 HTTP 命令、没有手边入口**。
//   => 下面两件 = 它的前端落地（用来验**送达链** —— 那条链**从没走通过**）。
//
// **为什么 `source:'author'` 必须显式给**（不是可选装饰）：
//   `sendMessage` 用它区分 **“她的意思”（`'ai'`）** 与 **“作者手写”（`'author'`）**；
//   不给默认值 => 会把“人测”记成“她自主发信” = **假证据**。
//
// **零业务判断**（与路由同纪律）：不填默认、不裁剪、不补 `sceneId`。

/** **作者口请求体**（纯函数·可测 seam）· 参数不全 => `null`（缺参不猜：宁可拒，不替她编话） */
function canonSendBody(characterId, content, channel) {
    const cid = String(characterId || '');
    const text = String(content == null ? '' : content).trim();
    if (!cid || !text) return null;
    return {
        characterId: cid,
        content: text,
        channel: channel ? String(channel) : 'token',
        source: 'author'                                  // **必须显式
    };
}

/** 投一条**作者手写**的传音（改后端 => 成功/失败都走 `reload` 重取型重绘） */
async function sendAuthorMessage(characterId, content, reload) {
    const saveId = state.saveId;
    const body = canonSendBody(characterId, content, 'token');
    if (!body) { showToast('请先写一句要传的话', 'error'); return; }
    try {
        await apiRequest(`/saves/${encodeURIComponent(saveId)}/messages/send`, {
            method: 'POST', body: JSON.stringify(body)
        });
        showToast('已投出一条测试传音', 'info');
    } catch (e) {
        // 后端拒绝会带 `code`（`no-token`/`same-scene`/`channel-not-ready`...）=> 原样透给作者看
        showToast(`发送失败：${e.message}`, 'error');
    }
    reload();
}

/** ★玩家主动发传音（★TD-20261104-VOICE-B1 · 雷裁甲 · `toType='character'` · `toId=<她>`） */
async function sendPlayerMessage(characterId, content, reload) {
    const saveId = state.saveId;
    const body = {
        characterId: String(characterId || ''),
        content: String(content == null ? '' : content).trim(),
        channel: 'token',
        source: 'player',           // ★玩家自己说（不是作者口 · 不是她的意思）
        toType: 'character',        // ★玩家→NPC 方向（★契约面已留位）
        toId: String(characterId || '')  // ★指向她
    };
    if (!body.characterId || !body.content) { showToast('请先写一句要传的话', 'error'); return; }
    try {
        await apiRequest(`/saves/${encodeURIComponent(saveId)}/messages/send`, {
            method: 'POST', body: JSON.stringify(body)
        });
        showToast('已传给她', 'info');
        // ★★2026-11-05（雷实机反馈）：**先重取再绘**（让"我发出的"气泡立刻出现）
        //   ★顺序坑：原先在"输入中"指示器**之后**才 reload ⇒ reload 重绘把指示器**当场抹掉**。
        await reload();
        // ★★2026-11-05（TD-20261104-VOICE-B2 · 雷裁乙）：**视觉反馈** —— ★发完后显示"她正在输入…"
        //   ★AI 决断是异步的（~11 秒实测）⇒ ★这 11 秒里玩家什么都看不到 ⇒ ★该有"输入中"。
        _showTypingIndicator(characterId);
        // ★轮询等她的回话（★比角标轮询快 · 5 秒一次 · 最多 30 秒）
        _pollForReply(characterId, reload);
    } catch (e) {
        // 后端拒绝会带 `code`（`no-token`/`same-scene`/`channel-not-ready`...）=> 原样透给玩家看
        showToast(`发送失败：${e.message}`, 'error');
    }
}

// ★★2026-11-05（TD-20261104-VOICE-B2 · 雷裁乙）：**视觉反馈** —— ★"她正在输入…"
/** ★显示"她正在输入…"（发完后 · AI 决断中） */
function _showTypingIndicator(characterId) {
    const thread = document.querySelector('.msg-thread');
    if (!thread) return;
    // ★先清掉旧的（幂等）
    const old = thread.querySelector('.msg-typing');
    if (old) old.remove();
    const el = document.createElement('div');
    el.className = 'msg-typing';
    el.textContent = '💬 她正在输入…';
    thread.appendChild(el);
    thread.scrollTop = thread.scrollHeight;   // ★滚到底
}

/** ★轮询等她的回话（★比角标轮询快 · 5 秒一次 · 最多 30 秒）
 *  ★★2026-11-05（雷实机反馈「没有回复」）：**以 entryId 集合为基线**，不靠 `m.source`
 *    —— `listInbox` 投影里**没有 `source` 键**（原写法 `m.source === 'ai'` 恒假 ⇒ 轮询永远不触发，
 *    指示器 30 秒后无声消失 = "她没回"的观感）。★改用"有没有**新的一颗**信"作判据。
 *  ★超时 ⇒ 明说"她这次没有回应"（**不静默消失**：静默就是撒谎）。
 */
async function _pollForReply(characterId, reload) {
    const saveId = state.saveId;
    let known = null;
    try {
        const d0 = await fetchInbox(saveId);
        known = new Set((d0.messages || [])
            .filter(m => String(m.fromCharacterId) === String(characterId))
            .map(m => m.entryId));
    } catch (_) { known = new Set(); }
    let attempts = 0;
    const maxAttempts = 6;   // ★6 × 5 秒 = 30 秒
    const timer = setInterval(async () => {
        attempts++;
        if (attempts > maxAttempts) {
            clearInterval(timer);
            _removeTypingIndicator(characterId);
            showToast('她这次没有回应', 'info');   // ★超时明说（不静默）
            return;
        }
        try {
            const data = await fetchInbox(saveId);
            const fresh = (data.messages || []).filter(m =>
                String(m.fromCharacterId) === String(characterId) && !known.has(m.entryId)
            );
            if (fresh.length > 0) {
                clearInterval(timer);
                _removeTypingIndicator(characterId);
                reload();   // ★她的回话到了 ⇒ 重绘会话
            }
        } catch (_) { /* 轮询失败不许拖垮主流程 */ }
    }, 5000);
}

/** ★移除"她正在输入…"（她的回话到了 · 或超时） */
function _removeTypingIndicator(characterId) {
    const el = document.querySelector('.msg-typing');
    if (el) el.remove();
}


/** ★显示名：她的话 > 通信录 > 编号（编号时**标明**是编号，不冒充名字） */
function displayName(msg, contacts) {
    if (msg.fromName) return msg.fromName;
    const c = (contacts || []).find(x => String(x.characterId) === String(msg.fromCharacterId));
    if (c && c.name) return c.name;
    return `<span class="msg-name-unknown">（未识名·${esc(msg.fromCharacterId)}）</span>`;
}

// ★2026-10-08 B10：导出 `buildMessagesHtml` 作为**可测 seam**（行为锚 P9 直接调它、
//   用自制 `buildBubbleModel` 观察**第二实参**是否真是传入的当前辰 ⇒ 治 P3-E9）。
export { buildMessagesHtml };

// ═══════════════════════════════════════════════════════════════════════════
// ★★2026-10-10（`TD-20261010-VOICE-TOKEN-UI`）「交换传音号」入口
//
// ★根因（三次实测真实数据）：`传音-信物` 探针**十天零命中** ⇒ 信道从未建立
//   ⇒ ★而 `sendMessage` 的**第一道闸就是信物闸** ⇒ 后续 7 道闸全部轮不到
//   ⇒ ★`传音-*` 永远是 0，与"传音写得对不对"无关。
// ★本段只补**入口**（后端路由/服务早已齐全·`routes/messages.js:129`），★**不改既有语义**。
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ★**请求体契约** —— 定义在**上方 PURE 区**（`canonTokenBody`·供锚做真代码切片 eval）。
 * ★**读"在场的人"**（★复用 `sceneApi.characters`·唯一入口；取不到 ⇒ **空数组**，不抛）
 *
 * ★★2026-10-10 实测事故（雷截图抓获·**本函数首版整段打空**）：
 *   · 首版写 `const { sceneId, gameId, saveId } = state;` —— ★**`state` 里没有 `sceneId`**
 *     （真名是 **`currentSceneId`**·`state.js:36`）⇒ `!sceneId` **恒真** ⇒ ★**直接 return []**
 *     ⇒ ★**「可给号的人」段一次都没渲染过**（用户看到的就是没有该段）。
 *   · 首版又写 `state.gameTime` —— ★**同样不存在**（`state.js` 只有死字段 `currentTime`）
 *     ⇒ 时钟恒 `{}` ⇒ `hour` 恒 `undefined` ⇒ ★**后端 `routes/scenes.js:679` hour 优先取 params**
 *       ⇒ **在场判定被削弱**（年/月/日可由存档回填，**hour 不行**）。
 *   ⇒ 修：字段名改 **`currentSceneId`**；时间走**公共模块** `getGameTime()`（★不写第四份）。
 *   ★**教训**：★**"我以为的状态字段名"不等于"真的字段名"** ——
 *     两个名字都错了，而**锚全绿**（因为锚只查"有没有调用"，不查"字段名对不对"）。
 *     ⇒ 这也是 `会典 89 §9.12`「锚报绿也可能是尺子不对」的又一形态。
 */
async function fetchPresentPeople() {
    const sceneId = state.currentSceneId;          // ★真名（首版误写 `sceneId` ⇒ 整段打空）
    const { gameId, saveId } = state;
    if (!sceneId || !gameId) return [];
    const gt = getGameTime() || {};                // ★公共模块（首版误写 `state.gameTime` ⇒ 恒 {}）
    try {
        const r = await sceneApi.characters(sceneId, {
            gameId, saveId, hour: gt.hour, year: gt.year, month: gt.month, day: gt.day
        });
        return (r?.data?.characters) || [];
    } catch (_) {
        return [];   // ★静默降级：读不到在场名单 ⇒ 该段不渲染（★不留空壳·锚 T3）
    }
}

/** ★互换传音号（建立/解除）—— 成功后 `rerender()`；失败 ⇒ toast + 抛给调用方决定是否重绘 */
async function grantToken(characterId, grant, rerender) {
    const saveId = state.saveId;
    if (!saveId || !characterId) return;
    try {
        await apiRequest(`/saves/${encodeURIComponent(saveId)}/messages/token`, {
            method: 'POST', body: JSON.stringify(canonTokenBody(characterId, grant))
        });
        showToast(grant ? '📮 已与她互换传音号' : '🚫 已解除传音号', 'info');
        rerender();
    } catch (e) {
        showToast(`信物操作失败：${e.message}`, 'error');
        rerender();
    }
}
/**
 * ★批2（TD-20261224-FRONTEND-SB2）：旧版传音面板实现（整段原样保留为未调用死代码）
 *   —— 批2 起不再被调用（新入口见下方 loadMessagePanel：共用名录容器 + message-adapter.js）。
 *   —— 保留原因：T8/T9/T10/T11/P8a/P8c/J 系源码锚仍钉这里的行；不得顺手改/删。
 */
async function legacyLoadMessagePanel(panelElement) {
    if (_timer) { clearInterval(_timer); _timer = null; }
    panelElement.innerHTML = '<div class="game-menu-hint">正在取信…</div>';
    let data;
    try { data = await fetchInbox(); }
    catch (e) { panelElement.innerHTML = `<div class="game-menu-hint">取信失败：${esc(e.message)}</div>`; return; }

    let openWith = null;                 // 当前打开的会话（characterId）
    let mode = 'list';                   // ★'list' 一级 / 'conv' 二级
    // ★P-8（A 案·快照法）：**进会话那一刻的未读集** —— 只标这一批；会话期间新到的信不标。
    //   由来：真机 0.39s 自动已读（传音-已读 命中=1），F-33「存在未读信」判据被系统清零。
    let convEnterUnread = new Set();
    /** 纯函数在 `public/js/main-window/msg-read-core.js`（可单测）；未加载时退化为空集（=不标） */
    const hasCore = () => typeof window !== 'undefined' && window.MsgReadCore;
    // ★2026-12-12 真机事故：core 未加载时旧实现返回空集 ⇒ 快照恒空 ⇒ 一条都不标 ⇒ 未读永远清不掉。
    //   ⇒ 内联同构兜底（快照语义不变）。
    const snapOf = (cid) => {
        const ms = (data && data.messages) || [];
        if (hasCore()) return window.MsgReadCore.makeSnapshot({ messages: ms, cid });
        // ★字段名以后端投影为准：`fromCharacterId`（兼容 characterId/ownerId）——2026-12-12 真机事故根因
        const cidOf = (x) => String((x && (x.fromCharacterId || x.characterId || x.ownerId)) || '');
        return new Set(ms
            .filter(x => x && x.read === false && x.entryId && (!cid || cidOf(x) === String(cid)))
            .map(x => String(x.entryId)));
    };
    // ★2026-10-10：在场的人（可给号的人）——★并发取，取不到 ⇒ []（该段不渲染）
    let people = [];
    const modeOf = () => (mode === 'conv' && openWith ? 'conv' : 'list');
    const rerender = () => {
        if (modeOf() === 'conv') renderConversation(panelElement, data, openWith, back, refresh, people, convEnterUnread);
        else renderList(panelElement, data, open, people, refresh);
    };
    /**
     * ★★**重取数后再重绘**（★治"给号后必须手动刷新"·2026-10-10 雷实测反反馈）
     *
     * ★病根：`rerender` 只按**已有的 `data`** 重画，而给号改的是**后端**的 `contacts`
     *   ⇒ 不重新取信 ⇒ 会话列表仍是旧的 ⇒ ★**要等 30s 轮询或手动刷新才更新**。
     * ★★这条**是我引入的新病**：原先只有"进/退会话"两种重绘（数据未变，缓存重绘是对的）；
     *   我加了"改后端"的动作后，**同一个 `rerender` 就不够了**。
     * ⇒ 故：**能改后端的动作**一律走 `refresh()`（重取 + 重绘），只切视图的走 `rerender()`。
     */
    const refresh = async () => {
        if (!document.body.contains(panelElement)) return;
        try {
            const [next] = await Promise.all([fetchInbox(), fetchPresentPeople().then((l) => { people = l; })]);
            if (next && next.messages) data = next;
        } catch (_) { /* 重取失败 ⇒ 退回缓存重绘（宁可旧，不许空）*/ }
        rerender();
    };
    const open = (cid) => { openWith = cid; mode = 'conv'; convEnterUnread = snapOf(cid); rerender(); };
    const back = () => { openWith = null; mode = 'list'; rerender(); };
    rerender();

    fetchPresentPeople().then((list) => {
        // ★读回后只在**仍在一级**时重绘（二级别被无谓重画·也不打断已读流程）
        if (list.length && modeOf() === 'list' && document.body.contains(panelElement)) {
            people = list;
            rerender();
        }
    });

    _timer = setInterval(async () => {
        if (!document.body.contains(panelElement)) { clearInterval(_timer); _timer = null; return; }
        try {
            const next = await fetchInbox();
            const grew = next.messages.length !== data.messages.length;
            const unreadGrew = next.messages.filter(m => !m.read).length > data.messages.filter(m => !m.read).length;
            data = next;
            if (grew) { rerender(); if (unreadGrew) showToast('📨 有信至', 'info'); }
        } catch (_) { /* 轮询失败静默 */ }
    }, POLL_MS);
}

/**
 * ★批2（TD-20261224-FRONTEND-SB2）：传音栏新入口——迁入共用名录容器（message-adapter.js）。
 *   - 宿主仍是 menu-panel.js 传入的 .stage-settings-wrapper（面板仍是 #panel-menu）；开/关与返回菜单键不动。
 *   - 打开即取信（fetchList 内部最多 2 个既有只读 GET）；四组派生/搜索/折叠/二级详情由容器承担。
 *   - 写口与已读链路仍在本文件：给号/解除经 grantToken 别名调用（保持 T8 的 grantToken 调用行恰 2 处），
 *     玩家发信 sendPlayerMessage、作者口 sendAuthorMessage、进会话按快照标已读；标读后只做本地同步+store 通知，不额外发请求。
 *   - 作者口默认折叠在 details.msg-more-tests（无 open）内；仅已换号时出现。
 *   - 面板轮询仍 30s（POLL_MS）；角标轮询 startBadgePolling 原样独立 30s，不合并、不增频。
 */
export async function loadMessagePanel(panelElement) {
    if (!panelElement) return;
    if (_timer) { clearInterval(_timer); _timer = null; }
    if (typeof panelElement.__msgDirCleanup === 'function') {
        try { panelElement.__msgDirCleanup(); } catch (_) { /* 忽略旧监听清理失败 */ }
        panelElement.__msgDirCleanup = null;
    }

    const sceneId = state.currentSceneId;
    const { gameId, saveId } = state;
    const gt = getGameTime() || {};
    const context = {
        gameId,
        saveId,
        sceneId,
        gameTime: { hour: gt.hour, year: gt.year, month: gt.month, day: gt.day }
    };

    const hooks = {
        renderThreadHtml(item) {
            const thread = mergeThread((item && item.inbox) || [], (item && item.sent) || []);
            const currentChen = item && item.nowChen != null ? item.nowChen : null;
            return buildMessagesHtml(thread, currentChen);
        },
        activityKey(item) {
            return item ? threadActivityKey(item.inbox, item.sent) : 0;
        },
        previewOf(item) {
            const thread = mergeThread((item && item.inbox) || [], (item && item.sent) || []);
            const last = thread[thread.length - 1];
            if (!last) return '（暂无来信）';
            return (last.direction === 'out' ? '你：' : '') + String(last.content == null ? '' : last.content).slice(0, 40);
        }
    };

    const directory = createMessageDirectory(context, hooks);
    const refreshDirectory = async () => await directory.refresh();
    const requestGrant = grantToken;
    const shell = await directory.mount(panelElement);

    let lastDetailId = null;

    const markEnteredRead = (item) => {
        if (!item || item.kind !== 'conv') return;
        const msgs = item.inbox || [];
        const cid = item.cid;
        let autoreadOn = true;
        try {
            autoreadOn = !(typeof localStorage !== 'undefined' && localStorage.getItem('dhjq.msgAutoread') === 'off');
        } catch (_) {
            autoreadOn = true;
        }
        const core = (typeof window !== 'undefined' && window.MsgReadCore) ? window.MsgReadCore : {
            makeSnapshot: ({ messages: ms = [], cid: c } = {}) => new Set((ms || [])
                .filter(x => x && x.read === false && x.entryId && (!c || String((x.fromCharacterId || x.characterId || x.ownerId) || '') === String(c)))
                .map(x => String(x.entryId))),
            pickUnreadToMark: ({ messages: ms, snapshot: snap, enabled: on = true }) => {
                if (!on || !snap || typeof snap.has !== 'function') return [];
                return (ms || []).filter(m => m && m.entryId && m.read === false && snap.has(String(m.entryId))).map(m => String(m.entryId));
            }
        };
        const snap = core.makeSnapshot({ messages: msgs, cid });
        const markIds = core.pickUnreadToMark({ messages: msgs, snapshot: snap, enabled: autoreadOn });
        if (!markIds.length) return;
        Promise.all(markIds.map(entryId => apiRequest(`/saves/${encodeURIComponent(state.saveId)}/messages/read`, {
            method: 'POST', body: JSON.stringify({ entryId })
        }).catch(() => null))).then(() => {
            for (const m of msgs) {
                if (markIds.includes(String(m.entryId))) m.read = true;
            }
            if (typeof directory.syncLocal === 'function') directory.syncLocal();
        });
    };

    const onCaptureClick = (ev) => {
        const target = ev.target && typeof ev.target.closest === 'function' ? ev.target : null;
        if (!target) return;
        const giveBtn = target.closest('.msg-give-btn');
        if (!giveBtn || !panelElement.contains(giveBtn)) return;
        ev.preventDefault();
        ev.stopPropagation();
        const cid = giveBtn.dataset ? giveBtn.dataset.cid : '';
        if (cid) requestGrant(cid, true, refreshDirectory);
    };

    const onBubbleClick = (ev) => {
        const target = ev.target && typeof ev.target.closest === 'function' ? ev.target : null;
        if (!target) return;
        const actionBtn = target.closest('.msg-token-action');
        if (actionBtn && panelElement.contains(actionBtn)) {
            ev.preventDefault();
            const cid = actionBtn.dataset ? actionBtn.dataset.cid : '';
            const grant = !!(actionBtn.dataset && actionBtn.dataset.grant === '1');
            if (cid) requestGrant(cid, grant, refreshDirectory);
            return;
        }
        const playerSend = target.closest('.msg-player-send');
        if (playerSend && panelElement.contains(playerSend)) {
            ev.preventDefault();
            const cid = playerSend.dataset ? playerSend.dataset.cid : '';
            const box = playerSend.closest('.msg-player-box');
            const input = box ? box.querySelector('.msg-player-input') : null;
            const val = input ? String(input.value || '') : '';
            if (!val.trim()) { showToast('请先写一句要传的话', 'error'); return; }
            if (input) input.value = '';
            if (cid) sendPlayerMessage(cid, val, refreshDirectory);
            return;
        }
        const authorSend = target.closest('.msg-author-send');
        if (authorSend && panelElement.contains(authorSend)) {
            ev.preventDefault();
            const cid = authorSend.dataset ? authorSend.dataset.cid : '';
            const box = authorSend.closest('.msg-author-box');
            const input = box ? box.querySelector('.msg-author-input') : null;
            const val = input ? String(input.value || '') : '';
            if (!val.trim()) { showToast('请先写一句要传的话', 'error'); return; }
            if (input) input.value = '';
            if (cid) sendAuthorMessage(cid, val, refreshDirectory);
            return;
        }
        const st = shell && typeof shell.getState === 'function' ? shell.getState() : null;
        if (!st || st.mode !== 'detail') { lastDetailId = null; return; }
        const stack = (st.memory && Array.isArray(st.memory.stack)) ? st.memory.stack : [];
        const id = stack.length ? stack[stack.length - 1] : null;
        if (!id || id === lastDetailId) return;
        lastDetailId = id;
        const item = (st.items || []).find(it => it && it.id === id) || null;
        if (item && item.kind === 'conv') markEnteredRead(item);
    };

    const onKeydownBubble = () => {
        const st = shell && typeof shell.getState === 'function' ? shell.getState() : null;
        if (!st || st.mode !== 'detail') lastDetailId = null;
    };

    // ★独立反核 2026-12-24 必修：容器壳在 root 的 keydown 上对 Esc 做了 stopPropagation，
    //   本文件的冒泡 keydown 收不到 Esc，lastDetailId 未复位 ⇒ Esc 返回后重进同一会话时
    //   被 id === lastDetailId 拦住、markEnteredRead 不执行。
    //   壳不动（不改 directory-shell.js）：改在宿主捕获阶段（先于壳的冒泡监听）先复位。
    const onCaptureKeydown = (ev) => {
        if (ev && ev.key === 'Escape') lastDetailId = null;
    };

    panelElement.addEventListener('click', onCaptureClick, true);
    panelElement.addEventListener('click', onBubbleClick, false);
    panelElement.addEventListener('keydown', onCaptureKeydown, true);
    panelElement.addEventListener('keydown', onKeydownBubble, false);
    panelElement.__msgDirCleanup = () => {
        panelElement.removeEventListener('click', onCaptureClick, true);
        panelElement.removeEventListener('click', onBubbleClick, false);
        panelElement.removeEventListener('keydown', onCaptureKeydown, true);
        panelElement.removeEventListener('keydown', onKeydownBubble, false);
    };

    _timer = setInterval(async () => {
        if (!document.body.contains(panelElement)) {
            if (_timer) { clearInterval(_timer); _timer = null; }
            return;
        }
        const before = typeof directory.peek === 'function' ? directory.peek() : null;
        const beforeMsgs = before && Array.isArray(before.messages) ? before.messages : [];
        try {
            const next = await directory.refresh();
            const nextMsgs = next && Array.isArray(next.messages) ? next.messages : [];
            const grew = nextMsgs.length !== beforeMsgs.length;
            const unreadGrew = nextMsgs.filter(x => x && !x.read).length > beforeMsgs.filter(x => x && !x.read).length;
            if (grew && unreadGrew) showToast('📨 有信至', 'info');
        } catch (_) { /* 轮询失败静默 */ }
    }, POLL_MS);
    return shell;
}

/** 一级：会话列表（按人聚合·未读角标·最后一句预览）+ ★「可给号的人」段
 *  ★★2026-10-26 事故（雷实测抓获）：本函数第 5 形参原名 `rerender`，而体内（给号按钮）用的是 `refresh`
 *    ⇒ ★**同一函数里两个名字** ⇒ `Uncaught ReferenceError: refresh is not defined`
 *    ⇒ ★点「给她传音号」**报错且不生效**（号其实没给成）。
 *  ★**这与 10-10 的 T9 事故是同一族**（形参名 ≠ 实参名），★但这次在 `renderList` ——
 *    ★T9 只查了 `renderConversation` ⇒ **漏了它**。⇒ ★T9 扩成"**所有收 refresh/reload 的函数**"。
 *  ★修法：**形参名与实参名对齐**（这里传的是 `refresh`，形参也叫 `refresh`）。
 */
function renderList(panelElement, data, onOpen, people, refresh) {
    // ★★2026-11-05：会话列表也要认"我发出的"（否则只有你说过话的会话预览为空）
    //   ★合并/排序在 PURE 区 `mergeThread`（本文件不得触碰时间字段 · P8a）
    const all = mergeThread(data.messages || [], data.sent || [])
        .map(m => (m.direction === 'out' ? { ...m, fromCharacterId: String(m.toCharacterId) } : m));
    const contacts = data.contacts || [];
    // 会话 = 通信录 ∪ 来信过的人 ∪ 我发过的人（★没号也显示）
    const ids = [...new Set([...contacts.map(c => String(c.characterId)), ...all.map(m => String(m.fromCharacterId))])];

    const rows = ids.map(cid => {
        const mine = all.filter(m => String(m.fromCharacterId) === cid);
        const unread = mine.filter(m => m.direction !== 'out' && !m.read).length;
        const last = mine[mine.length - 1];
        const nm = last && last.direction !== 'out' ? displayName(last, contacts)
            : (contacts.find(c => String(c.characterId) === cid)?.name || esc(cid));
        return `
        <div class="msg-conv" data-cid="${esc(cid)}" class="msg-conv">
            <div class="msg-conv-header">
                <span class="msg-conv-name">${nm}</span>
                ${unread ? `<span class="msg-conv-unread">${unread}</span>` : ''}
            </div>
            <div class="msg-conv-preview">
                ${last ? (last.direction === 'out' ? '你：' : '') + esc(String(last.content).slice(0, 40)) : '（暂无来信）'}
            </div>
        </div>`;
    }).join('');

    panelElement.innerHTML = `
        <div class="game-menu">
            <div class="game-menu-header">
                <div class="game-menu-save">📨 传音</div>
                <div class="game-menu-hint">点一个人看她说的话；未到的信不在这儿。</div>
            </div>
            <div class="msg-convs">${rows || '<div class="game-menu-hint">还没有人与你互换过传音号。</div>'}</div>
            ${renderGiveRows(people, new Set(contacts.map(c => String(c.characterId))))}
            <div class="game-menu-hint msg-foot-hint">★双向传音：你也能发；同场景时她就在眼前，直接对话。</div>
        </div>`;

    panelElement.querySelectorAll('.msg-conv').forEach(el => {
        el.addEventListener('click', () => onOpen(el.dataset.cid));
        el.addEventListener('mouseenter', () => { el.classList.add('msg-conv--hover'); });
        el.addEventListener('mouseleave', () => { el.classList.remove('msg-conv--hover'); });
    });
    // ★「给她传音号」—— 事件委托到本段（★只在有该段时挂）
    panelElement.querySelectorAll('.msg-give-btn').forEach(btn => {
        btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            grantToken(btn.dataset.cid, true, refresh);
        });
    });
}

/**
 * ★「消息列表 → 气泡 HTML」——**纯函数**（无 DOM·无副作用·可单测）
 *
 * ── 为什么要抽出来（2026-10-08 · `TD-20261008-VOICE-BEAD` B10 · 治 E9）───────────
 *   `P8c` 原是**源码形状钉**（正则匹配实参写法）⇒ P3 第五轮 **E9** 证明它挡不住
 *   「**字符串诱饵 + 真调 null 变量**」：`const _bait='buildBubbleModel(m, nowChen)'; const bm = buildBubbleModel(m, buried);`
 *   ★**正则看见的是诱饵，真正执行的却是 null** ⇒ 时间洞被静默掐死而锚全绿。
 *   ⇒ 治本 = **把这一段的实参接线变成可运行、可观察的行为**（本函数即该seam）。
 *
 * ── 契约（★本函数的两个不变量，由行为锚 `message-present.test.js` P9 钉住）──────
 *   ① 每条消息都必须经 `buildBubbleModel(m, **nowChen**)` 组装（第二实参 = 传入的当前辰）
 *   ② `nowChen` 为 `null`/缺省 ⇒ 时间洞**为空串**（`元册 30`：宁可不说，不许瞎说）
 * @param {Array} messages 后端 `listInbox` 的消息数组
 * @param {Number|null} nowChen 当前辰（后端回包 `nowChen`）
 * @returns {String} 气泡区 HTML（空数组 ⇒ 占位提示）
 */
function buildMessagesHtml(messages, nowChen) {
    return (messages || []).map(m => {
        // ★时间洞 + 种类标签 + 载荷摘要（纯函数区·见 `message-present.js`）
        const bm = buildBubbleModel(m, nowChen);
        // ★★2026-11-05（雷实机反馈：发出的字没显示）：**双向会话** —— `direction:'out'` = 玩家自己发出的
        const isOut = m && m.direction === 'out';
        const label = bm.label
            ? `<span class="msg-bubble-tag">${esc(bm.label)}</span>`
            : '';
        // ★载荷摘要**单独一行**（不混进正文 —— 正文是她的话，摘要不是）
        const summary = bm.summary
            ? `<div class="msg-bubble-summary">${esc(bm.summary)}</div>`
            : '';
        const meta = bm.metaText
            ? `<div class="msg-bubble-meta">${esc(bm.metaText)}</div>`
            : '';
        const wrapCls = isOut ? 'msg-bubble-wrap msg-bubble-wrap--out' : 'msg-bubble-wrap';
        const bubbleCls = isOut ? 'msg-bubble msg-bubble--out' : 'msg-bubble';
        return `
        <div class="${wrapCls}">
            ${meta}
            <div class="${bubbleCls}">${label}${esc(bm.body)}${summary}</div>
        </div>`;
    }).join('') || '<div class="game-menu-hint">（暂无来信）</div>';
}

/** 二级：某个人的会话（她的话按到达辰排列）★进入即把这些信标记已读
 *  ★★2026-10-10 事故（雷实测抓获）：第 5 形参原名 `rerender`，而调用方实参传的是 `refresh`
 *    ⇒ ★按钮里写 `refresh` 就成了**未定义变量** ⇒ `Uncaught ReferenceError: refresh is not defined`
 *    ⇒ ★点「解除传音号」**报错且不生效**。
 *  ★**教训**：★**形参名与实参名不一致 = 打到空气上**；而两条锚（T2 查调用 · T8 查传参）**都是绿的**
 *    —— 因为它们查的是"**有没有传 `refresh`**"，**没查"函数内部用没用对名字"**。⇒ 立 **T9**。
 *  @param {Function} reload ★**重取数并重绘**（不是"只重绘"）
 */
function renderConversation(panelElement, data, cid, onBack, reload, people, enterUnread) {
    const messages = (data.messages || []).filter(m => String(m.fromCharacterId) === String(cid));
    // ★★2026-11-05（雷实机反馈「我们发出的消息的字也没被显示在传音框」）：
    //   **双向会话** = 她的话（收件箱）∪ 我发出的（`data.sent`·`direction:'out'`），按发出辰交织。
    //   ★`sent` 是后端旁路字段（不进收件箱/角标语义），缺省 ⇒ 空数组（旧后端兼容）。
    const sent = (data.sent || []).filter(m => String(m.toCharacterId) === String(cid));
    // ★排序/时间字段只在 PURE 区 `mergeThread` 里碰（P8a 锚：本文件活代码不得出现时间字段）
    const thread = mergeThread(messages, sent);
    const contacts = data.contacts || [];
    // ★2026-10-10：在场名单里找她（取不到 ⇒ 无名⇒回退 id）
    const person = (people || []).find(p => p && String(p.characterId) === String(cid)) || null;
    const hasToken = contacts.some(c => String(c.characterId) === String(cid));
    // ★★2026-10-10 修（雷截图：**林婉的名字变成了 `char_1778518486113`**）：
    //   名字解析顺序必须是 **①来信的 `fromName` → ②给过号的人（`contacts.name`）→ ③在场的人 → ④编号回退**。
    //   ★原实现只走 ①③ ⇒ ★**她一旦不在本场景**（不再进"可给号"段）且**还没有来信**（无 `fromName`）
    //     ⇒ ★直接掉到 ④**编号**。★而 `contacts` 里**明明有她的名字**
    //     （后端 `listContacts` 回 `{characterId, name}`·`messageBeadService.js:530`）⇒ **有名字却没用**。
    const contactName = contacts.find(c => String(c.characterId) === String(cid))?.name || '';
    const nm = messages.length
        ? displayName(messages[0], contacts)
        : esc(contactName || person?.characterName || cid);
    // ★2026-10-08 B7：当前辰由**后端唯一出处**给（`chenIndex(gameTime)`·收件箱回包 `nowChen`）
    //   ★**前端不自己折算历法**：`toTotalYears × 4320` 的权威在 `config/time-hierarchy` 一处，
    //     前端再算一遍 = `会典 85` 形态①（同一语义两处实现）。
    //   ★取不到 ⇒ 时间洞显示空串（**宁可不说，不许瞎说**·`元册 30`）
    const nowChen = (data && data.nowChen != null) ? data.nowChen : null;

    // ★★B10：气泡区交给**纯函数** `buildMessagesHtml`（它的第二实参就是契约 —— 可被行为锚观察）
    //   ★★2026-11-05：改传 **双向 thread**（她的话 + 我发出的）—— 发出的消息必须看得见。
    const bubbles = buildMessagesHtml(thread, nowChen);

    panelElement.innerHTML = `
        <div class="game-menu">
            <div class="game-menu-header">
                <div class="game-menu-save">💬 ${nm}</div>
                <div class="game-menu-hint">信道：${esc(messages[0]?.channel || '-')}（换过传音号才传得来）</div>
            </div>
            <div class="msg-thread">${bubbles}</div>
            <div class="game-menu-hint">★右侧是你发出的；她的回信到了会自动刷新。</div>
        </div>`;

    // ★2026-10-10：会话头部的**唯一**动作（已给号 ⇒ 解除；未给 ⇒ 给号）
    //   ★她不在此场景时**不显示**给号按钮（★"只能给眼前的人号"·与问二甲案一致）
    //   ★★2026-10-10 雷实测反馈②：「**解除传音号的样式太不明显了**」
    //     ⇒ 首版用 `game-menu-back` 同款（灰底小字）＋ `marginLeft`，被挤成一条浅色窄带。
    //     ⇒ 现：**与返回键同一行的右侧**，且给**实心强调色 + 边框 + 加粗**（见下方内联样式）。
    const showGive = person && !hasToken;
    const showRevoke = hasToken;

    const bar = document.createElement('div');
    // ★★2026-10-10 雷实测反馈③（截图）：**按钮溢出面板右侧**，底部还出现横向滚动条。
    //   ★根因：flex 子项默认 `min-width:auto`（≈内容宽）⇒ ★**不肯收缩**，两个按钮一起把容器顶宽。
    //     ★另：`.game-menu` 这个 class **在 CSS 里没有定义**（只有 `#game-menu`）
    //     ⇒ 我这个 flex 栏**没有任何可继承的宽度约束**。
    //   ⇒ 治：① 栏 `box-sizing:border-box` + `max-width:100%`（内边距算进宽度）
    //          ② 每个子项 **`min-width:0`**（允许收缩到内容宽以下 —— ★这是关键一条）
    //          ③ 返回键限宽 + `nowrap` 省略号；动作键 `nowrap`
    //   ★教训：**"不肯收缩"是 flex 的默认行为** —— 不加 `min-width:0`，窄面板必溢出。
    bar.className = 'msg-action-bar';
    const backBtn = document.createElement('button');
    backBtn.className = 'game-menu-back';
    // ★样式已抽入 messages.css（.msg-action-bar .game-menu-back）
    backBtn.innerHTML = '<span>←</span> 返回会话';
    backBtn.addEventListener('click', onBack);
    bar.appendChild(backBtn);

    if (showGive || showRevoke) {
        const actBtn = document.createElement('button');
        actBtn.className = 'msg-token-action';
        // ★样式已抽入 messages.css（`.msg-token-action` / `.give` / `.revoke`）
        actBtn.className = 'msg-token-action ' + (showGive ? 'give' : 'revoke');
        actBtn.innerHTML = showGive ? '📮 给她传音号' : '🚫 解除传音号';
        actBtn.addEventListener('click', () => {
            grantToken(cid, !hasToken, reload);
            // ★操作后回一级（★否则二级会留在一个已变更的信道状态里，观感含糊）
            onBack();
        });
        bar.appendChild(actBtn);
    }
    panelElement.querySelector('.game-menu').prepend(bar);

    // ★★2026-11-04（TD-20261104-VOICE-B1 · 雷裁甲）：**玩家主动发** —— 传音窗加输入框（玩家→NPC 发送）
    //   ★与作者口的分工：作者口 = 以她的名义手写（测试用 · source='author'）；
    //     ★玩家输入框 = 玩家自己说（`source='player'` · `toType='character'` · `toId=<她>`）。
    //   ★只在**已换过号**时出现（没号必被拒，不给假希望）—— ★与作者口同纪律。
    if (hasToken) {
        const pbox = document.createElement('div');
        pbox.className = 'msg-player-box';
        const phint = document.createElement('div');
        phint.className = 'msg-player-hint';
        phint.textContent = '💬 你来说（传音给她）';
        const pta = document.createElement('textarea');
        pta.className = 'msg-player-input';
        pta.rows = 2;
        pta.placeholder = '你想对她说的话…';
        const psend = document.createElement('button');
        psend.className = 'msg-player-send';
        psend.textContent = '📨 发出';
        const pdoSend = () => {
            const v = String(pta.value || '');
            if (!v.trim()) { showToast('请先写一句要传的话', 'error'); return; }
            pta.value = '';
            sendPlayerMessage(cid, v, reload);
        };
        psend.addEventListener('click', pdoSend);
        pbox.appendChild(phint);
        pbox.appendChild(pta);
        pbox.appendChild(psend);
        panelElement.querySelector('.game-menu').appendChild(pbox);
    }

    // ★★2026-10-10 作者口 UI（雷问"作者口在哪"）—— 只在**已换过号**时出现（没号必被拒，不给假希望）
    if (hasToken) {
        const box = document.createElement('div');
        box.className = 'msg-author-box';
        const hint = document.createElement('div');
        hint.className = 'msg-author-hint';

        hint.textContent = '✍️ 作者口（以她的名义手写一条·仅测试用）';
        const ta = document.createElement('textarea');
        ta.className = 'msg-author-input';
        ta.rows = 2;
        ta.placeholder = '写一句她会说的话…';
        ta.className = 'msg-author-input';
        const send = document.createElement('button');
        send.className = 'msg-author-send';
        send.textContent = '✉️ 投出';
        send.className = 'msg-author-send';
        const doSend = () => {
            const v = String(ta.value || '');
            if (!v.trim()) { showToast('请先写一句要传的话', 'error'); return; }
            ta.value = '';
            sendAuthorMessage(cid, v, reload);
        };
        send.addEventListener('click', doSend);
        box.appendChild(hint);
        box.appendChild(ta);
        box.appendChild(send);
        panelElement.querySelector('.game-menu').appendChild(box);
    }

    // ★P-8（A 案·快照法）：**只标"进入会话前就未读"的那一批**（幂等·后端保证）
    //   ★旧法（已废）：`messages.filter(m => !m.read)` 把会话期间新到的也标掉 ⇒ 真机 0.39s 自动已读。
    //   ★测试钩子：`localStorage['dhjq.msgAutoread'] === 'off'` ⇒ 一律不标（构造"未读"样本用）。
    //   ★★2026-12-12 真机事故（雷：读完退出仍提示有传音）：`msg-read-core.js` 没加载到时，
    //     旧实现 fail-closed 返回空数组 ⇒ **一条都不标** ⇒ 未读永远清不掉。
    //     ⇒ 改为：core 缺失时走**内联同构兜底**（快照语义不变，不再"永不标"）。
    let _autoreadOn = true;
    try { _autoreadOn = !(typeof localStorage !== 'undefined' && localStorage.getItem('dhjq.msgAutoread') === 'off'); } catch (_) { _autoreadOn = true; }
    const _core = (typeof window !== 'undefined' && window.MsgReadCore) ? window.MsgReadCore : {
        makeSnapshot: ({ messages: ms }) => new Set((ms || []).filter(x => x && x.read === false && x.entryId).map(x => String(x.entryId))),
        pickUnreadToMark: ({ messages: ms, snapshot: snap, enabled: on = true }) => {
            if (!on || !snap || typeof snap.has !== 'function') return [];
            return (ms || []).filter(m => m && m.entryId && m.read === false && snap.has(String(m.entryId))).map(m => String(m.entryId));
        }
    };
    const unreadIds = _core.pickUnreadToMark({ messages, snapshot: enterUnread, enabled: _autoreadOn });
    if (unreadIds.length) {
        Promise.all(unreadIds.map(entryId => apiRequest(`/saves/${encodeURIComponent(state.saveId)}/messages/read`, {
            method: 'POST', body: JSON.stringify({ entryId })
        }).catch(() => null))).then(() => {
            for (const m of messages) if (unreadIds.includes(String(m.entryId))) m.read = true;   // 本地同步（下次轮询以后端为准）
            // ★标过就出快照：同一批不重复 POST（幂等仍在后端，这里只是省请求）
            if (enterUnread && typeof enterUnread.delete === 'function') {
                for (const id of unreadIds) enterUnread.delete(String(id));
            }
        });
    }
}
