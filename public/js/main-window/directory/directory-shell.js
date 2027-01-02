/**
 * 名录容器 · DOM 容器骨架（directory-shell.js）
 *
 * 批1（TD-20261219-FRONTEND-SB1）：
 *   - 单一 host 内「一级列表 ↔ 二级详情」栈式替换视图（320px 单列）
 *   - 头部（标题/返回）、工具条（搜索/计数/分组筛选）、可滚列表（分组头可折叠）、二级详情
 *   - loading / empty / error；事件委托；Esc 返回
 *   - 返回时恢复滚动位置、分组折叠态与搜索词；关闭重开保留折叠态（memory 由适配器持有）
 *   - 不 import 任何具体面板模块（只 import directory-core.js）
 */
import {
    buildDirectoryView,
    closeDetailInMemory,
    countVisible,
    createViewMemory,
    currentDetailId,
    findItemById,
    groupItems,
    normalizeQuery,
    openDetailInMemory,
    rememberScrollTop,
    resetMemoryForOpen,
    setMemoryGroupFilter,
    setMemoryQuery,
    toggleMemoryCollapsed
} from './directory-core.js?v=91';

function esc(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function createDirectoryShell(options = {}) {
    const host = options.host;
    const adapter = options.adapter || {};
    const ctx = options.ctx || {};
    const store = options.store || null;
    const key = options.key || '';
    const T = options.texts || adapter.texts || {};
    const memory = options.memory || createViewMemory();

    if (!host) throw new Error('createDirectoryShell: host is required');

    let items = [];
    let notices = [];
    let groups = [];
    let mode = 'list';
    let ready = false;
    let destroyed = false;
    let searchTimer = null;
    let unsubscribe = null;

    const root = document.createElement('div');
    root.className = 'dir-shell';
    root.dataset.dirCollection = adapter.collection || '';
    root.dataset.dirMode = 'list';
    root.innerHTML = `
        <div class="dir-header">
            <button type="button" class="dir-back" data-dir-action="back" hidden aria-label="返回列表">← 返回</button>
            <div class="dir-heading" data-dir-heading>${esc(adapter.listTitle || adapter.title || '')}</div>
        </div>
        <div class="dir-toolbar" data-dir-toolbar hidden>
            <div class="dir-toolbar-row">
                <input type="search" class="dir-search" data-dir-search placeholder="${esc(T.searchPlaceholder || '搜索')}" aria-label="${esc(T.searchPlaceholder || '搜索')}" autocomplete="off" />
                <span class="dir-count" data-dir-count></span>
            </div>
            <select class="dir-group-filter" data-dir-group-filter aria-label="按分组筛选"></select>
        </div>
        <div class="dir-scroll" data-dir-scroll>
            <div class="dir-list" data-dir-list></div>
            <div class="dir-detail" data-dir-detail hidden></div>
        </div>
    `;

    const elBack = root.querySelector('[data-dir-action="back"]');
    const elHeading = root.querySelector('[data-dir-heading]');
    const elToolbar = root.querySelector('[data-dir-toolbar]');
    const elSearch = root.querySelector('[data-dir-search]');
    const elCount = root.querySelector('[data-dir-count]');
    const elGroupFilter = root.querySelector('[data-dir-group-filter]');
    const elScroll = root.querySelector('[data-dir-scroll]');
    const elList = root.querySelector('[data-dir-list]');
    const elDetail = root.querySelector('[data-dir-detail]');

    if (typeof host.replaceChildren === 'function') {
        host.replaceChildren(root);
    } else {
        host.innerHTML = '';
        host.appendChild(root);
    }

    function syncMemory(next) {
        Object.assign(memory, next);
    }

    function syncSearchInput() {
        if (elSearch) elSearch.value = memory.query || '';
    }

    function showLoading() {
        ready = false;
        mode = 'list';
        root.dataset.dirMode = 'list';
        elToolbar.hidden = true;
        elBack.hidden = true;
        elDetail.hidden = true;
        elDetail.innerHTML = '';
        elList.hidden = false;
        elHeading.textContent = adapter.listTitle || adapter.title || '';
        elList.innerHTML = `<div class="panel-loading">${esc(T.loading || '加载中…')}</div>`;
    }

    function updateGroupFilter() {
        const cur = memory.groupFilter || '';
        const opts = ['<option value="">全部分组</option>'];
        for (const g of groups) {
            opts.push(`<option value="${esc(g.key)}"${cur === g.key ? ' selected' : ''}>${esc(g.label)}（${g.items.length}）</option>`);
        }
        elGroupFilter.innerHTML = opts.join('');
        elGroupFilter.value = cur;
    }

    function renderItem(item) {
        const id = adapter.getId ? adapter.getId(item) : (item && item.id);
        const inner = adapter.renderListItem ? adapter.renderListItem(item) : '';
        const pinned = adapter.isPinnedItem ? adapter.isPinnedItem(item) : false;
        return `<button type="button" class="dir-item${pinned ? ' dir-item-mine' : ''}" data-dir-id="${esc(id)}">${inner}</button>`;
    }

    function renderList() {
        if (!ready || destroyed) return;
        mode = 'list';
        root.dataset.dirMode = 'list';
        if (memory.groupFilter && !groups.some(g => g.key === memory.groupFilter)) {
            syncMemory(setMemoryGroupFilter(memory, null));
        }
        updateGroupFilter();
        elList.hidden = false;
        elDetail.hidden = true;
        elDetail.innerHTML = '';
        elBack.hidden = true;
        elToolbar.hidden = false;
        elHeading.textContent = adapter.listTitle || adapter.title || '';

        const searching = !!normalizeQuery(memory.query);
        if (!items.length) {
            elCount.textContent = '0';
            elList.innerHTML = `<div class="panel-empty">${esc(T.empty || '暂无数据')}</div>`;
            return;
        }
        const view = buildDirectoryView(groups, {
            query: memory.query,
            collapsed: memory.collapsed,
            groupFilter: memory.groupFilter,
            searchTextOf: adapter.searchText
        });
        const noticeHtml = notices.length
            ? `<div class="dir-notices">${notices.map(n => `<div class="dir-note">${esc(n)}</div>`).join('')}</div>`
            : '';
        if (!view.length) {
            elCount.textContent = `0 / ${items.length}`;
            elList.innerHTML = `${noticeHtml}<div class="panel-empty">${esc(T.noSearchResult || '未找到匹配项')}</div>`;
            return;
        }
        const parts = [];
        if (noticeHtml) parts.push(noticeHtml);
        for (const g of view) {
            const collapsed = g.collapsed;
            const countLabel = searching && g.total !== g.items.length
                ? `${g.items.length}/${g.total}`
                : `${g.items.length}`;
            parts.push(
                `<section class="dir-group${g.pinned ? ' dir-group-pinned' : ''}" data-dir-group-section="${esc(g.key)}">` +
                `<button type="button" class="dir-group-head" data-dir-group="${esc(g.key)}" aria-expanded="${collapsed ? 'false' : 'true'}"${searching ? ' data-dir-search-forced="true"' : ''}>` +
                `<span class="dir-group-caret" aria-hidden="true">${collapsed ? '▸' : '▾'}</span>` +
                `<span class="dir-group-label">${esc(g.label)}</span>` +
                `<span class="dir-group-count">${esc(countLabel)}</span>` +
                `</button>` +
                `<div class="dir-group-body" data-dir-group-body="${esc(g.key)}"${collapsed ? ' hidden' : ''}>` +
                g.items.map(renderItem).join('') +
                `</div></section>`
            );
        }
        elList.innerHTML = parts.join('');
        elCount.textContent = `${countVisible(view)} / ${items.length}`;
    }

    function renderDetail(item) {
        mode = 'detail';
        root.dataset.dirMode = 'detail';
        elList.hidden = true;
        elDetail.hidden = false;
        elToolbar.hidden = true;
        elBack.hidden = false;
        elHeading.textContent = (adapter.getTitle ? adapter.getTitle(item) : '') || '';
        elDetail.innerHTML = adapter.renderDetail ? adapter.renderDetail(item) : '';
        if (typeof adapter.afterRenderDetail === 'function') {
            try { adapter.afterRenderDetail(item, elDetail); } catch (err) {
                if (typeof console !== 'undefined' && console.warn) console.warn('[Directory] 详情渲染钩子失败:', err);
            }
        }
        elScroll.scrollTop = 0;
        if (elBack && typeof elBack.focus === 'function') {
            try { elBack.focus({ preventScroll: true }); } catch (_) {
                try { elBack.focus(); } catch (__) { /* 忽略聚焦失败 */ }
            }
        }
    }

    function openDetail(id) {
        if (!ready || destroyed || id == null) return;
        const item = findItemById(items, id, adapter.getId);
        if (!item) return;
        syncMemory(rememberScrollTop(memory, elScroll.scrollTop));
        syncMemory(openDetailInMemory(memory, id));
        renderDetail(item);
    }

    function goBack() {
        if (mode !== 'detail') return;
        mode = 'list';
        syncMemory(closeDetailInMemory(memory));
        elDetail.hidden = true;
        elDetail.innerHTML = '';
        elBack.hidden = true;
        renderList();
        elScroll.scrollTop = memory.scrollTop || 0;
    }

    async function load() {
        if (destroyed) return null;
        syncMemory(resetMemoryForOpen(memory));
        syncSearchInput();
        showLoading();
        try {
            if (!store || typeof store.ensure !== 'function') throw new Error('directory store is missing');
            const raw = await store.ensure(key, () => adapter.fetchList(ctx), { force: true });
            if (destroyed) return null;
            const next = adapter.normalize ? adapter.normalize(raw) : raw;
            items = Array.isArray(next && next.items) ? next.items : [];
            notices = Array.isArray(next && next.notices) ? next.notices : [];
            groups = groupItems(items, adapter.groupOf);
            ready = true;
            delete root.dataset.dirError;
            root.dataset.dirReady = '1';
            renderList();
            elScroll.scrollTop = memory.scrollTop || 0;
            if (typeof store.subscribe === 'function') {
                unsubscribe = store.subscribe(key, (nextRaw) => {
                    if (destroyed || !ready) return;
                    const updated = adapter.normalize ? adapter.normalize(nextRaw) : nextRaw;
                    items = Array.isArray(updated && updated.items) ? updated.items : [];
                    notices = Array.isArray(updated && updated.notices) ? updated.notices : [];
                    groups = groupItems(items, adapter.groupOf);
                    if (mode === 'list') {
                        const keep = elScroll.scrollTop;
                        renderList();
                        elScroll.scrollTop = keep;
                    } else {
                        const id = currentDetailId(memory.stack);
                        const item = findItemById(items, id, adapter.getId);
                        if (item) renderDetail(item);
                        else goBack();
                    }
                });
            }
            return next;
        } catch (err) {
            if (destroyed) return null;
            ready = false;
            root.dataset.dirError = '1';
            elToolbar.hidden = true;
            elBack.hidden = true;
            elDetail.hidden = true;
            elList.hidden = false;
            elHeading.textContent = adapter.listTitle || adapter.title || '';
            elList.innerHTML = `<div class="panel-error">${esc(T.error || '加载失败')}</div>`;
            if (typeof console !== 'undefined' && console.error) console.error('[Directory] 加载失败:', err);
            return null;
        }
    }

    function destroy() {
        if (destroyed) return;
        destroyed = true;
        if (searchTimer) {
            clearTimeout(searchTimer);
            searchTimer = null;
        }
        if (typeof unsubscribe === 'function') {
            try { unsubscribe(); } catch (_) { /* 忽略 */ }
            unsubscribe = null;
        }
        if (root.parentNode) root.parentNode.removeChild(root);
    }

    elGroupFilter.addEventListener('change', () => {
        syncMemory(setMemoryGroupFilter(memory, elGroupFilter.value || null));
        renderList();
    });

    elSearch.addEventListener('input', () => {
        if (searchTimer) clearTimeout(searchTimer);
        const val = elSearch.value;
        searchTimer = setTimeout(() => {
            searchTimer = null;
            if (destroyed) return;
            syncMemory(setMemoryQuery(memory, val));
            if (mode === 'list') renderList();
        }, 120);
    });

    elBack.addEventListener('click', (ev) => {
        ev.preventDefault();
        goBack();
    });

    elList.addEventListener('click', (ev) => {
        const target = ev.target && typeof ev.target.closest === 'function' ? ev.target : null;
        if (!target) return;
        const head = target.closest('.dir-group-head');
        if (head && elList.contains(head)) {
            if (normalizeQuery(memory.query)) return; // 搜索时命中组强制展开，不允许折叠
            syncMemory(toggleMemoryCollapsed(memory, head.dataset.dirGroup));
            renderList();
            return;
        }
        const row = target.closest('.dir-item[data-dir-id]');
        if (row && elList.contains(row)) openDetail(row.dataset.dirId);
    });

    root.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape' && mode === 'detail') {
            ev.preventDefault();
            ev.stopPropagation();
            goBack();
        }
    });

    function getState() {
        const view = buildDirectoryView(groups, {
            query: memory.query,
            collapsed: memory.collapsed,
            groupFilter: memory.groupFilter,
            searchTextOf: adapter.searchText
        });
        return {
            mode,
            ready,
            items,
            notices,
            view,
            memory: {
                query: memory.query,
                collapsed: memory.collapsed.slice(),
                scrollTop: memory.scrollTop,
                stack: memory.stack.slice(),
                groupFilter: memory.groupFilter
            }
        };
    }

    return { root, load, destroy, getState };
}
