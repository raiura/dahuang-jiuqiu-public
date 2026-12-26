/**
 * 名录容器 · 势力适配器（faction-adapter.js）
 *
 * 批1（TD-20261219-FRONTEND-SB1）：
 *   - 数据源只用现有 GET /api/factions/panel?gameId&saveId&view=player（每次打开仍打一次）
 *   - 归一化只用现有字段；members[] 仅 {name, title} 纯文本，不虚构 characterId、不按名字硬联（定音 Q6）
 *   - 分组：我方置顶（金色保留）→ 已知势力按 factionType（宗门/国家/城市/帮派/类型未定/其他）
 *   - 搜索：名 / 首领 / 类型；列表精简行；二级详情四区：概况 / 关系一览 / 谱系 / 成员
 *   - 依赖方向：panels.js → faction-adapter.js → {directory-shell, directory-core, directory-store} + ../api.js
 */
import { apiRequest } from '../api.js?v=84';
import { createViewMemory, PINNED_GROUP_KEY } from './directory-core.js?v=84';
import { directoryStore, keyFor } from './directory-store.js?v=84';
import { createDirectoryShell } from './directory-shell.js?v=84';

export const FACTION_TYPE_ORDER = ['宗门', '国家', '城市', '帮派', '类型未定'];
export const FACTION_TYPE_ORDER_MAP = { 宗门: 1, 国家: 2, 城市: 3, 帮派: 4, 类型未定: 5 };
export const FACTION_OTHER_GROUP = { key: 'other', label: '其他', order: 6 };
export const FACTION_TEXTS = {
    loading: '加载势力中…',
    empty: '此界尚未立势力',
    error: '势力加载失败',
    noMine: '你尚未入势力（散修）——所见皆为世人皆知的公开层',
    noOthers: '此界别无他方势力',
    noRelationsMine: '暂无明面关系',
    noRelationsKnown: '未知关系',
    unknownFaction: '未知势力',
    unknownType: '类型未定',
    unknownLeader: '（首领未定）',
    noRolesMine: '谱系未立',
    noMembersMine: '暂无成员',
    memberUnknown: '成员未闻',
    rogueEmpty: '天下散修，不可胜数——无中心，无座次，观众席上看大势。',
    hiddenDetails: '其组织细节未闻（他方不泄谱系与成员称号）',
    noSearchResult: '未找到匹配的势力',
    searchPlaceholder: '搜索势力 / 首领 / 类型'
};

function escapeFactionHtml(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** 现有 /factions/panel 单势力归一化（只取现有字段；members 仅 {name,title}） */
export function normalizeFaction(raw, myFactionId) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const factionId = r.factionId != null ? String(r.factionId) : '';
    const leader = r.leader && typeof r.leader === 'object' ? r.leader : {};
    return {
        id: factionId,
        factionId,
        factionName: r.factionName || FACTION_TEXTS.unknownFaction,
        factionType: r.factionType || FACTION_TEXTS.unknownType,
        isRogueCollective: !!r.isRogueCollective,
        isMine: !!myFactionId && factionId === String(myFactionId),
        leader: {
            name: leader.name || '',
            title: leader.title || ''
        },
        memberRoles: (Array.isArray(r.memberRoles) ? r.memberRoles : [])
            .map(role => ({ name: role && role.name ? String(role.name) : '' }))
            .filter(role => role.name),
        members: (Array.isArray(r.members) ? r.members : [])
            .map(member => ({
                name: member && member.name ? String(member.name) : '无名',
                title: member && member.title ? String(member.title) : ''
            })),
        relations: (Array.isArray(r.relations) ? r.relations : []).map(rel => ({
            relationType: rel && rel.relationType ? String(rel.relationType) : '未明',
            targetFactionName: rel && rel.targetFactionName ? String(rel.targetFactionName) : '未知势力',
            strength: rel && typeof rel.strength === 'number' ? rel.strength : null
        })),
        visibility: r.visibility || null
    };
}

/** 现有 /factions/panel 回包归一化（myFactionId / items / notices） */
export function normalizeFactionPanel(raw) {
    const panel = raw && typeof raw === 'object' ? raw : {};
    const myFactionId = panel.myFactionId || null;
    const factionsRaw = Array.isArray(panel.factions) ? panel.factions : [];
    const items = factionsRaw.map(f => normalizeFaction(f, myFactionId));
    const notices = [];
    if (items.length) {
        if (!myFactionId || !items.some(item => item.isMine)) {
            notices.push(FACTION_TEXTS.noMine);
        }
        const others = items.filter(item => !item.isMine);
        if (!others.length) notices.push(FACTION_TEXTS.noOthers);
    }
    return { myFactionId, items, notices };
}

/** 分组：我方置顶；已知按 factionType 固定顺序；未知类型兜底「其他」 */
export function groupOfFaction(item) {
    if (item && item.isMine) {
        return { key: PINNED_GROUP_KEY, label: '我的势力', order: 0, pinned: true };
    }
    const type = (item && item.factionType) || FACTION_TEXTS.unknownType;
    if (Object.prototype.hasOwnProperty.call(FACTION_TYPE_ORDER_MAP, type)) {
        return { key: type, label: type, order: FACTION_TYPE_ORDER_MAP[type], pinned: false };
    }
    return { key: FACTION_OTHER_GROUP.key, label: FACTION_OTHER_GROUP.label, order: FACTION_OTHER_GROUP.order, pinned: false };
}

/** 搜索文本：名 / 首领（名与称号）/ 类型 */
export function searchTextOfFaction(item) {
    if (!item) return '';
    const leader = item.leader || {};
    return [item.factionName, leader.name, leader.title, item.factionType]
        .filter(Boolean)
        .join(' ');
}

/** 列表精简行（名 + 我方徽记 + 类型·首领一行 + 关系数徽标；不铺关系胶囊） */
export function renderFactionListItem(item) {
    if (!item) return '';
    const leader = item.leader || {};
    const leaderName = leader.name || FACTION_TEXTS.unknownLeader;
    const leaderTitle = leader.title ? `〔${escapeFactionHtml(leader.title)}〕` : '';
    const relCount = (item.relations || []).length;
    const badge = item.isMine ? '<span class="dir-item-badge">我方</span>' : '';
    return (
        `<span class="dir-item-main">` +
        `<span class="dir-item-title-row"><span class="dir-item-name">${escapeFactionHtml(item.factionName)}</span>${badge}</span>` +
        `<span class="dir-item-sub">${escapeFactionHtml(item.factionType)} · 首领：${escapeFactionHtml(leaderName)}${leaderTitle}</span>` +
        `</span>` +
        `<span class="dir-item-meta">` +
        `<span class="dir-rel-badge">关系 ${relCount}</span>` +
        `<span class="dir-item-arrow" aria-hidden="true">›</span>` +
        `</span>`
    );
}

function renderRelationList(item, isMine) {
    const relations = item.relations || [];
    if (!relations.length) {
        return `<div class="panel-empty">${escapeFactionHtml(isMine ? FACTION_TEXTS.noRelationsMine : FACTION_TEXTS.noRelationsKnown)}</div>`;
    }
    return `<div class="dir-relation-list">${relations.map(rel =>
        `<div class="dir-relation-item">${escapeFactionHtml(rel.relationType || '未明')} · ${escapeFactionHtml(rel.targetFactionName || '未知势力')}</div>`
    ).join('')}</div>`;
}

/** 二级详情四区：概况 / 关系一览 / 谱系 / 成员（成员纯文本不可点） */
export function renderFactionDetail(item) {
    if (!item) {
        return `<div class="panel-empty">${escapeFactionHtml(FACTION_TEXTS.unknownFaction)}</div>`;
    }
    const isMine = !!item.isMine;
    const isRogue = !!item.isRogueCollective;
    const leader = item.leader || {};
    const leaderName = leader.name || FACTION_TEXTS.unknownLeader;
    const leaderTitle = leader.title ? `〔${escapeFactionHtml(leader.title)}〕` : '';
    const roles = item.memberRoles || [];
    const members = item.members || [];

    const badges = [];
    if (isMine) badges.push('<span class="dir-badge dir-badge-mine">我方</span>');
    if (isRogue) badges.push('<span class="dir-badge dir-badge-rogue">散修</span>');
    const overview =
        `<div class="dir-detail-section dir-section-overview">` +
        `<div class="section-label">概况</div>` +
        `<div class="dir-overview-row"><span class="dir-overview-name">${escapeFactionHtml(item.factionName)}</span>` +
        `<span class="dir-type-tag">${escapeFactionHtml(item.factionType)}</span>${badges.join('')}</div>` +
        `<div class="dir-leader">首领：${escapeFactionHtml(leaderName)}${leaderTitle}</div>` +
        `</div>`;

    const relationsSection =
        `<div class="dir-detail-section dir-section-relations">` +
        `<div class="section-label">关系一览（${(item.relations || []).length}）</div>` +
        renderRelationList(item, isMine) +
        `</div>`;

    let rolesBody;
    if (roles.length) {
        rolesBody = `<div class="dir-roles-chain">${roles.map((role, i) => `${i + 1}.${escapeFactionHtml(role.name)}`).join(' › ')}</div>`;
    } else if (isMine) {
        rolesBody = `<div class="panel-empty">${escapeFactionHtml(FACTION_TEXTS.noRolesMine)}</div>`;
    } else if (isRogue) {
        rolesBody = `<div class="panel-empty">${escapeFactionHtml(FACTION_TEXTS.rogueEmpty)}</div>`;
    } else {
        rolesBody = `<div class="panel-empty">${escapeFactionHtml(FACTION_TEXTS.hiddenDetails)}</div>`;
    }
    const rolesSection =
        `<div class="dir-detail-section dir-section-roles">` +
        `<div class="section-label">谱系</div>${rolesBody}</div>`;

    let membersBody;
    if (members.length) {
        membersBody = `<div class="dir-member-list">${members.map(member =>
            `<span class="dir-member">${escapeFactionHtml(member.name || '无名')}${member.title ? `〔${escapeFactionHtml(member.title)}〕` : ''}</span>`
        ).join('')}</div>`;
    } else if (isMine) {
        membersBody = `<div class="panel-empty">${escapeFactionHtml(FACTION_TEXTS.noMembersMine)}</div>`;
    } else if (isRogue) {
        membersBody = `<div class="panel-empty">${escapeFactionHtml(FACTION_TEXTS.rogueEmpty)}</div>`;
    } else {
        membersBody = `<div class="panel-empty">${escapeFactionHtml(roles.length ? FACTION_TEXTS.memberUnknown : FACTION_TEXTS.hiddenDetails)}</div>`;
    }
    const membersSection =
        `<div class="dir-detail-section dir-section-members">` +
        `<div class="section-label">成员</div>${membersBody}</div>`;

    return overview + relationsSection + rolesSection + membersSection;
}

/** 现有单一入口：GET /api/factions/panel?gameId&saveId&view=player（参数与旧 loadFactionPanel 一致） */
export async function fetchFactionPanel(ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const params = new URLSearchParams({ gameId: c.gameId, view: 'player' });
    if (c.saveId) params.set('saveId', c.saveId);
    const result = await apiRequest(`/factions/panel?${params.toString()}`);
    return result?.data || result || {};
}

export const factionAdapter = {
    collection: 'faction',
    listTitle: '势力名录',
    title: '势力',
    texts: FACTION_TEXTS,
    fetchList: fetchFactionPanel,
    normalize: normalizeFactionPanel,
    getId: (item) => (item ? item.id : undefined),
    getTitle: (item) => (item && item.factionName) || FACTION_TEXTS.unknownFaction,
    groupOf: groupOfFaction,
    searchText: searchTextOfFaction,
    renderListItem: renderFactionListItem,
    renderDetail: renderFactionDetail,
    isPinnedItem: (item) => !!(item && item.isMine),
    normalizeFaction,
    groupOfFaction,
    searchTextOfFaction,
    renderFactionListItem,
    renderFactionDetail,
    normalizeFactionPanel
};

// 会话内视图记忆（折叠态跨「关闭重开」保留；搜索词/滚动/详情栈每次打开重置）
const factionViewMemory = createViewMemory();
let activeShell = null;

export function createFactionDirectory(ctx = {}) {
    const context = { gameId: ctx.gameId || null, saveId: ctx.saveId || null };
    return {
        context,
        key: keyFor(context, 'faction'),
        async mount(host) {
            if (activeShell && typeof activeShell.destroy === 'function') activeShell.destroy();
            activeShell = createDirectoryShell({
                host,
                adapter: factionAdapter,
                ctx: context,
                store: directoryStore,
                key: keyFor(context, 'faction'),
                memory: factionViewMemory,
                texts: FACTION_TEXTS
            });
            await activeShell.load();
            return activeShell;
        }
    };
}
