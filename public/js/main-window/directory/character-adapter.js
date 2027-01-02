/**
 * 名录容器 · 角色适配器（character-adapter.js）
 *
 * 批3（TD-20261230-FRONTEND-SB3）：角色栏迁入共用名录容器
 *   - 数据源只用既有只读接口：characterApi.list（/api/characters?gameId&saveId）、
 *     saveApi.get（/api/user/saves/:saveId，取 data.userCharacter）、
 *     GET /api/factions/panel?gameId&saveId&view=player（仅建 factionId→名 映射）
 *   - 一期全量展示：不做认识度门控、不隐藏任何角色（列表接口不返回 acquaintance/cognition）
 *   - 分组：玩家角色置顶（「我的角色」）→ 按势力名分组 → 势力名取不到归「未入势力」
 *   - 置顶只用现字段：玩家角色 / 当前同场景 / importance∈{core,important} / activation.priority
 *   - 列表行式（保留 .char-thumb[data-id] 小头像）；详情页由 panels.js 钩子注入（原详情卡区块原样迁入）
 *   - 依赖方向：panels.js → character-adapter.js → directory/{shell,core,store}.js + ../api.js（单向，不反向 import 面板）
 */
import { apiRequest, characterApi, saveApi } from '../api.js?v=91';
import { createViewMemory } from './directory-core.js?v=91';
import { directoryStore, keyFor } from './directory-store.js?v=91';
import { createDirectoryShell } from './directory-shell.js?v=91';

export const CHARACTER_TEXTS = {
    loading: '加载角色中…',
    empty: '暂无角色',
    error: '角色加载失败',
    noSearchResult: '未找到匹配的角色',
    searchPlaceholder: '搜索角色 / 称号 / 位置 / 势力',
    detailLoading: '加载角色中…',
    unaffiliated: '未入势力',
    playerGroup: '我的角色',
    playerReadonly: '我的角色（只读查看·不改对话对象）'
};

export const PLAYER_GROUP_KEY = 'my-character';
export const UNAFFILIATED_GROUP_KEY = 'unaffiliated';

function escapeCharacterHtml(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function buildFactionMap(factionsPanel) {
    const map = new Map();
    const list = factionsPanel && Array.isArray(factionsPanel.factions) ? factionsPanel.factions : [];
    for (const f of list) {
        if (!f || f.factionId == null) continue;
        map.set(String(f.factionId), {
            factionName: f.factionName ? String(f.factionName) : '',
            isRogueCollective: !!f.isRogueCollective
        });
    }
    return map;
}

/**
 * 势力名解析（只用现有字段，不猜、不泄面板闸门隐藏的信息）：
 *   - 有 factionId：只查 factions/panel 映射；映射缺失 / 散修集合 ⇒ ''（不回退 legacy 字符串）
 *   - 无 factionId：回退既有 core.worldConnection.faction 字符串；'散修' 或空 ⇒ ''
 */
export function resolveCharacterFactionName(rawChar, factionMap) {
    const c = rawChar && typeof rawChar === 'object' ? rawChar : {};
    const factionId = c.factionId != null && c.factionId !== '' ? String(c.factionId) : '';
    if (factionId) {
        const hit = factionMap && typeof factionMap.get === 'function' ? factionMap.get(factionId) : null;
        if (!hit) return '';
        if (hit.isRogueCollective) return '';
        return hit.factionName || '';
    }
    const legacy = c.core && c.core.worldConnection && c.core.worldConnection.faction
        ? String(c.core.worldConnection.faction).trim()
        : '';
    if (!legacy || legacy === '散修') return '';
    return legacy;
}

/** 玩家角色合成项（字段与旧 loadCharacterPanel 合成对象一致） */
export function buildPlayerCharacterEntry(uc, playerSceneName) {
    if (!uc || !uc.characterId) return null;
    return {
        _id: String(uc.characterId),
        id: String(uc.characterId),
        name: uc.name || '我的角色',
        isPlayerCharacter: true,
        congenital: uc.congenital || {},
        yuanxiang: 1,
        title: uc.title || '',
        avatar: uc.avatar || '',
        color: uc.color || '',
        currentLocationName: playerSceneName || '你所在之处'
    };
}

/** 合并玩家角色与 NPC 列表（玩家角色置首位；返回新数组，不改原 raw） */
export function mergeCharacterRoster(raw, ctx) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const characters = Array.isArray(r.characters) ? r.characters.slice() : [];
    const saveBody = r.save && typeof r.save === 'object' ? r.save : {};
    const uc = saveBody.userCharacter || null;
    let playerCharacterId = null;
    if (uc && uc.characterId) {
        playerCharacterId = String(uc.characterId);
        const playerEntry = buildPlayerCharacterEntry(uc, c.playerSceneName);
        if (playerEntry) characters.unshift(playerEntry);
    }
    return { characters, playerCharacterId };
}

function importanceRank(importance) {
    if (importance === 'core') return 0;
    if (importance === 'important') return 1;
    return 2;
}

function compareCharacters(a, b) {
    const ap = a && a.isPlayerCharacter ? 0 : 1;
    const bp = b && b.isPlayerCharacter ? 0 : 1;
    if (ap !== bp) return ap - bp;
    const as = a && a.sameScene ? 0 : 1;
    const bs = b && b.sameScene ? 0 : 1;
    if (as !== bs) return as - bs;
    const ai = importanceRank(a && a.importance);
    const bi = importanceRank(b && b.importance);
    if (ai !== bi) return ai - bi;
    const apri = Number.isFinite(a && a.priority) ? a.priority : 100;
    const bpri = Number.isFinite(b && b.priority) ? b.priority : 100;
    if (apri !== bpri) return bpri - apri;
    const an = String((a && a.name) || '');
    const bn = String((b && b.name) || '');
    const cmp = an.localeCompare(bn);
    if (cmp !== 0) return cmp;
    return String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
}

/**
 * 归一化角色名录（只读现有字段；所有数据文本渲染时转义）：
 *   raw = { characters[], save, factions }
 */
export function normalizeCharacterRoster(raw, ctx) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const merged = mergeCharacterRoster(r, c);
    const factionMap = buildFactionMap(r.factions);
    const currentSceneId = c.currentSceneId ? String(c.currentSceneId) : '';
    const items = [];
    for (const ch of merged.characters) {
        if (!ch || typeof ch !== 'object') continue;
        const id = String(ch._id || ch.id || ch.characterId || '');
        if (!id) continue;
        const isPlayerCharacter = !!ch.isPlayerCharacter;
        const currentLocation = String(ch.currentLocation || '');
        const sameScene = !isPlayerCharacter && !!currentSceneId && !!currentLocation
            && (currentLocation === currentSceneId || currentLocation.startsWith(currentSceneId + '/'));
        const wc = ch.core && ch.core.worldConnection ? ch.core.worldConnection : {};
        const importance = String(wc.importance || ch.importance || 'auto');
        const rawPriority = ch.activation && ch.activation.priority != null
            ? Number(ch.activation.priority)
            : (ch.priority != null ? Number(ch.priority) : 100);
        const priority = Number.isFinite(rawPriority) ? rawPriority : 100;
        const factionId = ch.factionId != null && ch.factionId !== '' ? String(ch.factionId) : '';
        items.push({
            id,
            name: ch.name || '无名',
            title: String(ch.factionTitle || ch.title || ''),
            isPlayerCharacter,
            factionId: isPlayerCharacter ? '' : factionId,
            factionName: isPlayerCharacter ? '' : resolveCharacterFactionName(ch, factionMap),
            locationName: String(ch.currentLocationName || ''),
            currentLocation,
            sameScene,
            importance: isPlayerCharacter ? 'auto' : importance,
            priority,
            favor: ch.relationship && Number.isFinite(Number(ch.relationship.favor)) ? Number(ch.relationship.favor) : (Number.isFinite(Number(ch.favor)) ? Number(ch.favor) : null),
            trust: ch.relationship && Number.isFinite(Number(ch.relationship.trust)) ? Number(ch.relationship.trust) : (Number.isFinite(Number(ch.trust)) ? Number(ch.trust) : null)
        });
    }
    items.sort(compareCharacters);
    return { items, notices: [] };
}

/** 分组：玩家角色置顶（金色）→ 按势力名 → 势力名取不到「未入势力」末尾 */
export function groupOfCharacter(item) {
    if (item && item.isPlayerCharacter) {
        return { key: PLAYER_GROUP_KEY, label: CHARACTER_TEXTS.playerGroup, order: 0, pinned: true };
    }
    const name = item && item.factionName ? String(item.factionName) : '';
    if (!name) {
        return { key: UNAFFILIATED_GROUP_KEY, label: CHARACTER_TEXTS.unaffiliated, order: 999, pinned: false };
    }
    const key = 'faction:' + (item.factionId ? String(item.factionId) : name);
    return { key, label: name, order: 1, pinned: false };
}

/** 搜索文本：名字 / 称号 / 位置 / 势力 */
export function searchTextOfCharacter(item) {
    if (!item) return '';
    return [item.name, item.title, item.locationName, item.factionName]
        .filter(v => v != null && v !== '')
        .join(' ');
}

function fallbackThumbStyle(name) {
    const colors = ['#5a7a9a', '#6a3a3a', '#7a5a9a', '#6a9a7a', '#a04040', '#8a6d3b'];
    const idx = String(name || '').split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % colors.length;
    return 'background:' + colors[idx];
}

/** 列表行：小头像 .char-thumb[data-id] + 名字 + 称号·位置 + 标记（同场景 / 重要度） */
export function renderCharacterListItem(item, inject) {
    if (!item) return '';
    const id = item.id != null ? String(item.id) : '';
    const name = item.name || '无名';
    const isPlayer = !!item.isPlayerCharacter;
    const style = inject && typeof inject.thumbStyle === 'function'
        ? inject.thumbStyle(item)
        : fallbackThumbStyle(name);
    const titleAttr = isPlayer ? ` title="${escapeCharacterHtml(CHARACTER_TEXTS.playerReadonly)}"` : '';
    const selfBadge = isPlayer ? '<span class="char-thumb-self">我</span>' : '';
    const badges = [];
    if (item.sameScene) badges.push('<span class="dir-item-badge">同场景</span>');
    if (item.importance === 'core') badges.push('<span class="dir-item-badge">核心</span>');
    else if (item.importance === 'important') badges.push('<span class="dir-item-badge">重要</span>');
    const sub = [item.title, item.locationName].filter(Boolean).map(escapeCharacterHtml).join(' · ');
    return (
        `<span class="char-thumb char-row-thumb${isPlayer ? ' is-player' : ''}" data-id="${escapeCharacterHtml(id)}" style="${escapeCharacterHtml(style)}"${titleAttr}>${escapeCharacterHtml(name.charAt(0))}${selfBadge}</span>` +
        `<span class="dir-item-main">` +
            `<span class="dir-item-title-row"><span class="dir-item-name">${escapeCharacterHtml(name)}</span>${badges.join('')}</span>` +
            (sub ? `<span class="dir-item-sub">${sub}</span>` : '') +
        `</span>` +
        `<span class="dir-item-meta"><span class="dir-item-arrow" aria-hidden="true">›</span></span>`
    );
}

/** 二级详情占位（panels.js 的 afterRenderDetail 钩子负责把现有详情卡区块原样迁入） */
export function renderCharacterDetail(item) {
    const id = item && item.id != null ? String(item.id) : '';
    return `<div class="char-detail-host" data-char-detail-id="${escapeCharacterHtml(id)}"><div class="panel-loading">${escapeCharacterHtml(CHARACTER_TEXTS.detailLoading)}</div></div>`;
}

/** 一次打开并行三个既有只读 GET（列表 / 存档玩家角色 / 势力名映射）；列表失败抛给壳转错误态 */
export async function fetchCharacterRoster(ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const gameId = c.gameId || '';
    const saveId = c.saveId || '';
    const listPromise = gameId
        ? characterApi.list({ gameId, saveId })
        : Promise.resolve({ data: [] });
    const savePromise = saveId
        ? Promise.resolve()
            .then(() => saveApi.get(saveId))
            .catch(e => {
                console.warn('[Panels] 玩家角色并入角色栏失败（静默降级）:', e && e.message ? e.message : e);
                return null;
            })
        : Promise.resolve(null);
    const factionPromise = gameId
        ? Promise.resolve()
            .then(() => {
                const params = new URLSearchParams({ gameId, view: 'player' });
                if (saveId) params.set('saveId', saveId);
                return apiRequest(`/factions/panel?${params.toString()}`);
            })
            .catch(e => {
                console.warn('[Panels] 势力名映射获取失败（角色归入未入势力）:', e && e.message ? e.message : e);
                return null;
            })
        : Promise.resolve(null);
    const [listRes, saveRes, factionRes] = await Promise.all([listPromise, savePromise, factionPromise]);
    const characters = listRes?.data?.data || listRes?.data || [];
    const saveBody = saveRes?.data?.data || saveRes?.data || saveRes || {};
    const factionsPanel = factionRes?.data || factionRes || null;
    return {
        characters: Array.isArray(characters) ? characters : [],
        save: saveBody && typeof saveBody === 'object' ? saveBody : {},
        factions: factionsPanel
    };
}

export const characterAdapter = {
    collection: 'character',
    listTitle: '角色名录',
    title: '角色',
    texts: CHARACTER_TEXTS,
    fetchList: fetchCharacterRoster,
    normalize: (raw) => normalizeCharacterRoster(raw, {}),
    getId: (item) => (item ? item.id : undefined),
    getTitle: (item) => (item && item.name) || '无名',
    groupOf: groupOfCharacter,
    searchText: searchTextOfCharacter,
    renderListItem: (item) => renderCharacterListItem(item, null),
    renderDetail: renderCharacterDetail,
    isPinnedItem: (item) => !!(item && item.isPlayerCharacter)
};

// 会话内视图记忆（折叠态跨「关闭重开」保留；搜索词/滚动/详情栈每次打开重置）
const characterViewMemory = createViewMemory();
let activeShell = null;

export function createCharacterDirectory(ctx = {}, inject = {}) {
    const context = {
        gameId: ctx.gameId || null,
        saveId: ctx.saveId || null,
        currentSceneId: ctx.currentSceneId || null,
        playerSceneName: ctx.playerSceneName || ''
    };
    const hooks = inject && typeof inject === 'object' ? inject : {};
    const adapter = {
        ...characterAdapter,
        fetchList: async (fetchCtx) => {
            const raw = await fetchCharacterRoster(fetchCtx);
            if (typeof hooks.onRosterLoaded === 'function') {
                try { hooks.onRosterLoaded(raw, context); } catch (e) {
                    console.warn('[Panels] 角色名录装载后回调失败（继续渲染）:', e && e.message ? e.message : e);
                }
            }
            return raw;
        },
        normalize: (raw) => normalizeCharacterRoster(raw, context),
        renderListItem: (item) => renderCharacterListItem(item, hooks),
        renderDetail: renderCharacterDetail,
        afterRenderDetail: (item, detailEl) => {
            if (typeof hooks.renderDetail === 'function') hooks.renderDetail(item, detailEl);
        }
    };
    const key = keyFor(context, 'character');
    return {
        context,
        key,
        getShell() { return activeShell; },
        peek() { return directoryStore.get(key); },
        async mount(host) {
            if (activeShell && typeof activeShell.destroy === 'function') activeShell.destroy();
            activeShell = createDirectoryShell({
                host,
                adapter,
                ctx: context,
                store: directoryStore,
                key,
                memory: characterViewMemory,
                texts: CHARACTER_TEXTS
            });
            await activeShell.load();
            return activeShell;
        }
    };
}
