/**
 * 名录容器 · 传音适配器（message-adapter.js）
 *
 * 批2（TD-20261224-FRONTEND-SB2）：传音栏迁入共用名录容器
 *   - 数据源只有两个既有只读 GET：GET /api/saves/:saveId/messages 与 GET /api/scenes/:sceneId/characters（在场人）
 *   - 四组全部前端派生：有新信 / 最近往来 / 仅有信物 / 可给号的人（不改后端、不虚构 threadId / 群聊 / 自定义分组）
 *   - 只读适配器：不直接发任何写请求；给号/解除/玩家发信/作者口/标已读全在 message-window.js 的宿主事件委派
 *   - 依赖方向：menu-panel.js → message-window.js → message-adapter.js → directory/{shell,core,store}.js + ../api.js
 *   - import 白名单严格为 ../api.js 与 ./directory-*.js（守会典 126 §七.4，不为传音开额外例外）
 */
import { apiRequest, sceneApi } from '../api.js?v=91';
import { createViewMemory } from './directory-core.js?v=91';
import { directoryStore, keyFor } from './directory-store.js?v=91';
import { createDirectoryShell } from './directory-shell.js?v=91';

export const MESSAGE_GROUP_DEFS = {
    unread: { key: 'unread', label: '有新信', order: 1 },
    recent: { key: 'recent', label: '最近往来', order: 2 },
    tokenOnly: { key: 'token-only', label: '仅有信物', order: 3 },
    give: { key: 'give', label: '可给号的人', order: 4 }
};

export const MESSAGE_TEXTS = {
    loading: '正在取信…',
    empty: '还没有人与你互换过传音号。',
    error: '传音加载失败：取信失败',
    noSearchResult: '未找到匹配的传音',
    searchPlaceholder: '搜索名字',
    noPreview: '（暂无来信）',
    unknownName: '（未识名）',
    giveBtn: '给她传音号',
    giveHint: '只能给眼前同场景的人号',
    revokeBtn: '🚫 解除传音号',
    grantBtn: '📮 给她传音号',
    authorHint: '✍️ 作者口（以她的名义手写一条·仅测试用）',
    authorPlaceholder: '写一句她会说的话…',
    authorSend: '✉️ 投出',
    playerHint: '💬 你来说（传音给她）',
    playerPlaceholder: '你想对她说的话…',
    playerSend: '📨 发出',
    moreTests: '更多/测试'
};

function escapeMessageHtml(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** 名字解析优先级：①来信 fromName → ②通信录 contacts.name → ③在场 characterName → ④未识名回退（不冒充名字） */
export function resolveMessageName({ cid, inbox, contacts, people } = {}) {
    const cidStr = String(cid == null ? '' : cid);
    for (const m of (Array.isArray(inbox) ? inbox : [])) {
        if (m && m.fromName) return { name: String(m.fromName), unknown: false };
    }
    for (const c of (Array.isArray(contacts) ? contacts : [])) {
        if (c && String(c.characterId) === cidStr && c.name) return { name: String(c.name), unknown: false };
    }
    for (const p of (Array.isArray(people) ? people : [])) {
        if (p && String(p.characterId) === cidStr && p.characterName) return { name: String(p.characterName), unknown: false };
    }
    return { name: `（未识名·${cidStr}）`, unknown: true };
}

/** 分组：有新信(1) → 最近往来(2) → 仅有信物(3) → 可给号的人(4)；无 pinned */
export function groupOfMessage(item) {
    if (!item) return { ...MESSAGE_GROUP_DEFS.recent };
    if (item.kind === 'give') return { ...MESSAGE_GROUP_DEFS.give };
    if ((item.unread || 0) > 0) return { ...MESSAGE_GROUP_DEFS.unread };
    if (item.hasExchange) return { ...MESSAGE_GROUP_DEFS.recent };
    if (item.hasToken) return { ...MESSAGE_GROUP_DEFS.tokenOnly };
    return { ...MESSAGE_GROUP_DEFS.recent };
}

/** 搜索文本：名字（含回退 id）+ 最后一句预览 */
export function searchTextOfMessage(item) {
    if (!item) return '';
    if (item.kind === 'give') return [item.name, item.cid].filter(Boolean).join(' ');
    return [item.name, item.cid, item.preview]
        .filter(v => v != null && v !== '')
        .join(' ');
}

/** 列表行预览兜底（有注入 hooks.previewOf 时以注入为准；这里只按现有数组末条给不越界的兜底） */
function fallbackPreview(item) {
    const inbox = Array.isArray(item.inbox) ? item.inbox : [];
    const sent = Array.isArray(item.sent) ? item.sent : [];
    const lastIn = inbox.length ? inbox[inbox.length - 1] : null;
    if (lastIn) return String(lastIn.content == null ? '' : lastIn.content).slice(0, 40);
    const lastOut = sent.length ? sent[sent.length - 1] : null;
    if (lastOut) return '你：' + String(lastOut.content == null ? '' : lastOut.content).slice(0, 40);
    return MESSAGE_TEXTS.noPreview;
}

/**
 * 现有收件箱回包 + 在场人归一化：
 *   - 会话集合 = contacts ∪ 来信 fromCharacterId ∪ 已发 toCharacterId（与旧 renderList 同口径）
 *   - 未读只数来信 !read；hasExchange = 有来信或已发；hasToken = 在 contacts
 *   - 可给号项 = 在场且不在 contacts 的人（已有信物的人不进本组；有往来但无信物 ⇒ 会话项与可给号项并存，保持旧行为）
 *   - 组内排序调用注入的 hooks.activityKey（不在适配器自读时间字段）
 */
export function normalizeInboxPanel(raw, hooks = {}) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const messages = Array.isArray(r.messages) ? r.messages : [];
    const sent = Array.isArray(r.sent) ? r.sent : [];
    const contacts = Array.isArray(r.contacts) ? r.contacts : [];
    const people = Array.isArray(r.people) ? r.people : [];
    const nowChen = r.nowChen != null ? r.nowChen : null;
    const h = hooks && typeof hooks === 'object' ? hooks : {};

    const tokenSet = new Set();
    for (const c of contacts) {
        if (c && c.characterId != null) tokenSet.add(String(c.characterId));
    }

    const cidOrder = [];
    const seenCid = new Set();
    const addCid = (rawId) => {
        if (rawId == null || rawId === '') return;
        const id = String(rawId);
        if (seenCid.has(id)) return;
        seenCid.add(id);
        cidOrder.push(id);
    };
    for (const c of contacts) if (c && c.characterId != null) addCid(c.characterId);
    for (const m of messages) if (m && m.fromCharacterId != null) addCid(m.fromCharacterId);
    for (const s of sent) if (s && s.toCharacterId != null) addCid(s.toCharacterId);

    const items = [];
    for (const cid of cidOrder) {
        const inbox = messages.filter(m => m && String(m.fromCharacterId) === cid);
        const outbox = sent.filter(s => s && String(s.toCharacterId) === cid);
        const unread = inbox.filter(m => m && !m.read).length;
        const hasExchange = inbox.length > 0 || outbox.length > 0;
        const hasToken = tokenSet.has(cid);
        const resolved = resolveMessageName({ cid, inbox, contacts, people });
        const person = people.find(p => p && String(p.characterId) === cid) || null;
        const item = {
            kind: 'conv',
            id: cid,
            cid,
            name: resolved.name,
            unknownName: resolved.unknown,
            unread,
            hasExchange,
            hasToken,
            inbox,
            sent: outbox,
            contacts,
            person,
            nowChen,
            preview: ''
        };
        if (typeof h.previewOf === 'function') {
            const pv = h.previewOf(item);
            item.preview = String(pv == null ? '' : pv);
        } else {
            item.preview = fallbackPreview(item);
        }
        items.push(item);
    }

    const seenGive = new Set();
    for (const p of people) {
        if (!p || p.characterId == null) continue;
        const pid = String(p.characterId);
        if (seenGive.has(pid)) continue;
        if (tokenSet.has(pid)) continue;
        seenGive.add(pid);
        items.push({
            kind: 'give',
            id: 'give:' + pid,
            cid: pid,
            name: p.characterName ? String(p.characterName) : pid,
            unknownName: false
        });
    }

    const activityOf = typeof h.activityKey === 'function' ? h.activityKey : null;
    items.sort((a, b) => {
        const ga = groupOfMessage(a);
        const gb = groupOfMessage(b);
        if (ga.order !== gb.order) return ga.order - gb.order;
        if (activityOf) {
            const ka = Number(activityOf(a));
            const kb = Number(activityOf(b));
            const na = Number.isFinite(ka) ? ka : 0;
            const nb = Number.isFinite(kb) ? kb : 0;
            if (na !== nb) return nb - na;
        }
        if (a.kind !== b.kind) return a.kind === 'conv' ? -1 : 1;
        return String(a.id).localeCompare(String(b.id));
    });

    return { items, notices: [] };
}

/** 列表行：会话行保留 .msg-conv-name/.msg-conv-unread/.msg-conv-preview；可给号行占位 span 按钮（壳把行包在 button.dir-item 内，不得嵌套 button） */
export function renderMessageListItem(item) {
    if (!item) return '';
    if (item.kind === 'give') {
        return (
            `<span class="msg-give msg-give-row dir-item-main">` +
            `<span class="msg-give-name">${escapeMessageHtml(item.name)}</span>` +
            `<span class="msg-give-btn" data-cid="${escapeMessageHtml(item.cid)}" role="button" tabindex="0">${escapeMessageHtml(MESSAGE_TEXTS.giveBtn)}</span>` +
            `</span>`
        );
    }
    const nameHtml = item.unknownName
        ? `<span class="msg-conv-name msg-name-unknown">${escapeMessageHtml(item.name)}</span>`
        : `<span class="msg-conv-name">${escapeMessageHtml(item.name)}</span>`;
    const badge = (item.unread || 0) > 0
        ? `<span class="msg-conv-unread">${escapeMessageHtml(String(item.unread))}</span>`
        : '';
    const preview = item.preview ? item.preview : MESSAGE_TEXTS.noPreview;
    return (
        `<span class="dir-item-main msg-conv-main">` +
        `<span class="dir-item-title-row msg-conv-header">${nameHtml}${badge}</span>` +
        `<span class="dir-item-sub msg-conv-preview">${escapeMessageHtml(preview)}</span>` +
        `</span>` +
        `<span class="dir-item-meta"><span class="dir-item-arrow" aria-hidden="true">›</span></span>`
    );
}

/**
 * 二级详情：
 *   - 会话：粘顶 .msg-action-bar（有号/在场无号时出现 .msg-token-action give|revoke）→ 气泡线程（hooks.renderThreadHtml 单源注入）
 *     → <details class="msg-more-tests"> 默认折叠（无 open）内含作者口 → 有号时 .msg-player-box 粘底
 *   - 可给号：名字 + 真 button.msg-give-btn + 提示（只能给眼前同场景的人号）
 */
export function renderMessageDetail(item, hooks = {}) {
    if (!item) return '';
    const h = hooks && typeof hooks === 'object' ? hooks : {};
    if (item.kind === 'give') {
        return (
            `<div class="msg-detail msg-detail--give">` +
            `<div class="msg-give-detail-name">${escapeMessageHtml(item.name)}</div>` +
            `<div class="game-menu-hint msg-give-hint">${escapeMessageHtml(MESSAGE_TEXTS.giveHint)}</div>` +
            `<button type="button" class="msg-give-btn" data-cid="${escapeMessageHtml(item.cid)}">${escapeMessageHtml(MESSAGE_TEXTS.giveBtn)}</button>` +
            `</div>`
        );
    }

    const showRevoke = !!item.hasToken;
    const showGive = !item.hasToken && !!item.person;
    let actionInner = '';
    if (showRevoke) {
        actionInner = `<button type="button" class="msg-token-action revoke" data-cid="${escapeMessageHtml(item.cid)}" data-grant="0">${escapeMessageHtml(MESSAGE_TEXTS.revokeBtn)}</button>`;
    } else if (showGive) {
        actionInner = `<button type="button" class="msg-token-action give" data-cid="${escapeMessageHtml(item.cid)}" data-grant="1">${escapeMessageHtml(MESSAGE_TEXTS.grantBtn)}</button>`;
    }
    const actionBar = actionInner ? `<div class="msg-action-bar">${actionInner}</div>` : '';

    const channel = (Array.isArray(item.inbox) && item.inbox[0] && item.inbox[0].channel) || '-';
    const threadHtml = typeof h.renderThreadHtml === 'function' ? String(h.renderThreadHtml(item) || '') : '';

    const authorBox = item.hasToken
        ? (
            `<details class="msg-more-tests">` +
            `<summary>${escapeMessageHtml(MESSAGE_TEXTS.moreTests)}</summary>` +
            `<div class="msg-author-box">` +
            `<div class="msg-author-hint">${escapeMessageHtml(MESSAGE_TEXTS.authorHint)}</div>` +
            `<textarea class="msg-author-input" rows="2" placeholder="${escapeMessageHtml(MESSAGE_TEXTS.authorPlaceholder)}"></textarea>` +
            `<button type="button" class="msg-author-send" data-cid="${escapeMessageHtml(item.cid)}">${escapeMessageHtml(MESSAGE_TEXTS.authorSend)}</button>` +
            `</div></details>`
        )
        : '';

    const playerBox = item.hasToken
        ? (
            `<div class="msg-player-box msg-detail-footer">` +
            `<div class="msg-player-hint">${escapeMessageHtml(MESSAGE_TEXTS.playerHint)}</div>` +
            `<textarea class="msg-player-input" rows="2" placeholder="${escapeMessageHtml(MESSAGE_TEXTS.playerPlaceholder)}"></textarea>` +
            `<button type="button" class="msg-player-send" data-cid="${escapeMessageHtml(item.cid)}">${escapeMessageHtml(MESSAGE_TEXTS.playerSend)}</button>` +
            `</div>`
        )
        : '';

    return (
        `<div class="msg-detail msg-detail--conv">` +
        actionBar +
        `<div class="game-menu-hint msg-detail-hint">信道：${escapeMessageHtml(channel)}（换过传音号才传得来）</div>` +
        `<div class="msg-thread">${threadHtml}</div>` +
        authorBox +
        playerBox +
        `</div>`
    );
}

/** 在场人（既有读口 sceneApi.characters；无 sceneId/gameId 不发 GET；失败静默降级为空） */
async function fetchPresentPeopleOfScene(ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    if (!c.sceneId || !c.gameId) return [];
    const gt = (c.gameTime && typeof c.gameTime === 'object') ? c.gameTime : {};
    try {
        const r = await sceneApi.characters(c.sceneId, {
            gameId: c.gameId,
            saveId: c.saveId,
            hour: gt.hour,
            year: gt.year,
            month: gt.month,
            day: gt.day
        });
        return (r && r.data && r.data.characters) || [];
    } catch (_) {
        return [];
    }
}

/** 一次打开 1 次 fetcher（内部最多 2 个既有只读 GET；不新增接口、不改参数） */
export async function fetchMessagePanel(ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const saveId = c.saveId;
    const inboxPromise = saveId
        ? apiRequest(`/saves/${encodeURIComponent(saveId)}/messages`)
        : Promise.resolve({ data: { messages: [], contacts: [], sent: [], nowChen: null } });
    const peoplePromise = fetchPresentPeopleOfScene(c);
    const [res, people] = await Promise.all([inboxPromise, peoplePromise]);
    const data = (res && res.data) || res || {};
    return {
        messages: Array.isArray(data.messages) ? data.messages : [],
        contacts: Array.isArray(data.contacts) ? data.contacts : [],
        sent: Array.isArray(data.sent) ? data.sent : [],
        gameTime: data.gameTime || null,
        nowChen: data.nowChen != null ? data.nowChen : null,
        people: Array.isArray(people) ? people : []
    };
}

export const messageAdapter = {
    collection: 'message',
    listTitle: '传音',
    title: '传音',
    texts: MESSAGE_TEXTS,
    fetchList: fetchMessagePanel,
    normalize: (raw) => normalizeInboxPanel(raw, {}),
    getId: (item) => (item ? item.id : undefined),
    getTitle: (item) => (item && item.name) || '传音',
    groupOf: groupOfMessage,
    searchText: searchTextOfMessage,
    renderListItem: renderMessageListItem,
    renderDetail: (item) => renderMessageDetail(item, {}),
    isPinnedItem: () => false
};

/** 绑定 hooks（renderThreadHtml / activityKey / previewOf 均为纯呈现/纯排序，不含写操作） */
export function buildMessageAdapter(hooks = {}) {
    const h = hooks && typeof hooks === 'object' ? hooks : {};
    return {
        ...messageAdapter,
        normalize: (raw) => normalizeInboxPanel(raw, h),
        renderDetail: (item) => renderMessageDetail(item, h)
    };
}

// 会话内视图记忆（折叠态跨「关闭重开」保留；搜索词/滚动/详情栈每次打开重置）
const messageViewMemory = createViewMemory();
let activeShell = null;

export function createMessageDirectory(ctx = {}, hooks = {}) {
    const context = {
        gameId: ctx.gameId || null,
        saveId: ctx.saveId || null,
        sceneId: ctx.sceneId || null,
        gameTime: ctx.gameTime || null
    };
    const adapter = buildMessageAdapter(hooks);
    const dirKey = keyFor(context, 'message');
    return {
        context,
        key: dirKey,
        getShell() { return activeShell; },
        peek() { return directoryStore.get(dirKey); },
        async refresh() {
            try {
                return await directoryStore.ensure(dirKey, () => fetchMessagePanel(context), { force: true });
            } catch (_) {
                return null;
            }
        },
        async syncLocal() {
            const raw = directoryStore.get(dirKey);
            if (!raw) return null;
            try {
                return await directoryStore.ensure(dirKey, () => raw, { force: true });
            } catch (_) {
                return null;
            }
        },
        async mount(host) {
            if (activeShell && typeof activeShell.destroy === 'function') activeShell.destroy();
            activeShell = createDirectoryShell({
                host,
                adapter,
                ctx: context,
                store: directoryStore,
                key: dirKey,
                memory: messageViewMemory,
                texts: MESSAGE_TEXTS
            });
            await activeShell.load();
            return activeShell;
        }
    };
}
