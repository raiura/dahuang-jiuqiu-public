/**
 * 名录容器 · 纯函数核心（directory-core.js）
 *
 * 批1（TD-20261219-FRONTEND-SB1）：
 *   - 零 DOM / 零网络 / 零面板 import（只做分组、搜索、折叠、详情栈与视图记忆的纯计算）
 *   - 依赖方向：panels.js → directory/faction-adapter.js → directory/{shell,core,store}.js
 */

export const PINNED_GROUP_KEY = 'mine';

/** 搜索词归一化：去首尾空白并转小写；空/空值 => '' */
export function normalizeQuery(query) {
    return String(query == null ? '' : query).trim().toLowerCase();
}

/** 搜索匹配：空搜索恒真；多词按空白拆分后要求全部命中（大小写不敏感） */
export function matchesQuery(searchText, query) {
    const q = normalizeQuery(query);
    if (!q) return true;
    const hay = String(searchText == null ? '' : searchText).toLowerCase();
    return q.split(/\s+/).filter(Boolean).every(term => hay.includes(term));
}

export function isCollapsed(collapsed, key) {
    return Array.isArray(collapsed) && collapsed.includes(key);
}

/** 折叠键切换：返回新数组（不改入参） */
export function toggleCollapsedKey(collapsed, key) {
    const arr = Array.isArray(collapsed) ? collapsed.slice() : [];
    const i = arr.indexOf(key);
    if (i >= 0) arr.splice(i, 1);
    else arr.push(key);
    return arr;
}

/** 分组排序：置顶组（pinned）在前 → 固定 order 升序 → label 兜底 */
export function compareGroups(a, b) {
    const ap = a && a.pinned ? 1 : 0;
    const bp = b && b.pinned ? 1 : 0;
    if (ap !== bp) return bp - ap;
    const ao = Number.isFinite(a && a.order) ? a.order : 0;
    const bo = Number.isFinite(b && b.order) ? b.order : 0;
    if (ao !== bo) return ao - bo;
    return String((a && a.label) || '').localeCompare(String((b && b.label) || ''));
}

/** 按 adapter.groupOf 把条目分桶成有序分组（空列表 => []） */
export function groupItems(items, groupOf) {
    const list = Array.isArray(items) ? items : [];
    const map = new Map();
    for (const item of list) {
        const g = (typeof groupOf === 'function' ? groupOf(item) : null) || {};
        const key = g.key || 'other';
        if (!map.has(key)) {
            map.set(key, {
                key,
                label: g.label || key,
                order: Number.isFinite(g.order) ? g.order : 0,
                pinned: !!g.pinned,
                items: []
            });
        }
        map.get(key).items.push(item);
    }
    return [...map.values()].sort(compareGroups);
}

/**
 * 可见分组视图：
 *   - 搜索非空：过滤条目 → 空组隐藏 → 命中组强制展开（忽略 collapsed）
 *   - 搜索为空：恢复先前折叠态（collapsed 数组本身不被改写）
 *   - groupFilter 非空：只保留该分组（与搜索可叠加）
 */
export function buildDirectoryView(groups, options = {}) {
    const list = Array.isArray(groups) ? groups : [];
    const query = normalizeQuery(options.query);
    const searching = !!query;
    const groupFilter = options.groupFilter || null;
    const collapsed = Array.isArray(options.collapsed) ? options.collapsed : [];
    const searchTextOf = typeof options.searchTextOf === 'function' ? options.searchTextOf : () => '';
    const out = [];
    for (const g of list) {
        if (!g) continue;
        if (groupFilter && g.key !== groupFilter) continue;
        const all = Array.isArray(g.items) ? g.items : [];
        const items = searching ? all.filter(item => matchesQuery(searchTextOf(item), query)) : all.slice();
        if (!items.length) continue;
        out.push({
            key: g.key,
            label: g.label,
            order: g.order,
            pinned: !!g.pinned,
            items,
            total: all.length,
            collapsed: searching ? false : isCollapsed(collapsed, g.key)
        });
    }
    out.sort(compareGroups);
    return out;
}

export function countVisible(view) {
    return (Array.isArray(view) ? view : []).reduce((n, g) => n + (g && g.items ? g.items.length : 0), 0);
}

/** 详情栈：push（相同 id 不重复压栈；空 id 不压栈） */
export function pushDetail(stack, id) {
    const arr = Array.isArray(stack) ? stack.slice() : [];
    if (id == null || id === '') return arr;
    if (arr[arr.length - 1] !== id) arr.push(id);
    return arr;
}

/** 详情栈：pop（空栈 => []） */
export function popDetail(stack) {
    const arr = Array.isArray(stack) ? stack.slice() : [];
    return arr.length ? arr.slice(0, -1) : [];
}

export function currentDetailId(stack) {
    const arr = Array.isArray(stack) ? stack : [];
    return arr.length ? arr[arr.length - 1] : null;
}

export function findItemById(items, id, getId) {
    const list = Array.isArray(items) ? items : [];
    if (id == null) return null;
    const get = typeof getId === 'function' ? getId : (it) => (it ? it.id : undefined);
    for (const item of list) {
        if (item && get(item) === id) return item;
    }
    return null;
}

/** 会话内视图记忆：搜索词 / 折叠键 / 列表滚动位置 / 详情栈 / 分组筛选 */
export function createViewMemory() {
    return { query: '', collapsed: [], scrollTop: 0, stack: [], groupFilter: null };
}

/** 面板每次打开：保留折叠态（会话内记忆），重置搜索词/滚动/详情栈/分组筛选 */
export function resetMemoryForOpen(memory) {
    const m = memory && typeof memory === 'object' ? memory : createViewMemory();
    return {
        query: '',
        collapsed: Array.isArray(m.collapsed) ? m.collapsed.slice() : [],
        scrollTop: 0,
        stack: [],
        groupFilter: null
    };
}

export function setMemoryQuery(memory, query) {
    return { ...(memory || createViewMemory()), query: String(query == null ? '' : query) };
}

export function toggleMemoryCollapsed(memory, key) {
    const m = memory || createViewMemory();
    return { ...m, collapsed: toggleCollapsedKey(m.collapsed, key) };
}

export function setMemoryGroupFilter(memory, key) {
    return { ...(memory || createViewMemory()), groupFilter: key || null };
}

export function rememberScrollTop(memory, scrollTop) {
    const n = Number(scrollTop);
    return { ...(memory || createViewMemory()), scrollTop: Number.isFinite(n) && n > 0 ? n : 0 };
}

export function openDetailInMemory(memory, id) {
    const m = memory || createViewMemory();
    return { ...m, stack: pushDetail(m.stack, id) };
}

export function closeDetailInMemory(memory) {
    const m = memory || createViewMemory();
    return { ...m, stack: popDetail(m.stack) };
}

export function currentDetailInMemory(memory) {
    return currentDetailId(memory && memory.stack);
}
