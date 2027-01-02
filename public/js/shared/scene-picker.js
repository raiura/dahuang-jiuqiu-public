/**
 * ScenePicker - 通用层级场景选择器（IIFE 全局：window.ScenePicker）
 *
 * ★TD-20261230-SETTINGS-SCENE-PICKER（方案甲）：从 world-entrance 出生点选点弹窗抽出的公共组件。
 *   - 新游戏出生点：save-manager.js 以兼容参数调用，DOM 结构 / id / class / data 属性 / 文案与现状一致；
 *   - 设置页角色日程三处地点：「当前地点卡 + 选择地点按钮」打开同一弹窗。
 *   - 不直接读接口、不写业务状态；调用方传入 allScenes / candidates / selectedId，回调 onConfirm / onClear。
 *   - 全部交互用 addEventListener；无内联事件；无构建依赖（项目无打包器）。
 *   - searchable 参数位本批不实现（传入也不生效，搜索留二期在组件内补）。
 */
(function (global) {
    'use strict';

    var VERSION = '20261230-scene-picker-1';

    function escapeHtml(text) {
        if (text == null || text === '') return '';
        var div = document.createElement('div');
        div.textContent = String(text);
        return div.innerHTML;
    }

    function escapeAttr(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/'/g, '&#39;');
    }

    /**
     * 打开层级场景选择器
     * @param {Object} opts
     * @param {Array} opts.allScenes 全量场景（含 sceneId/sceneName/parentRef/parentPath/x/y/depth）
     * @param {Array} opts.candidates 可选候选 allowlist（场景对象）
     * @param {string} [opts.recommendedId] 推荐 id（世界入口徽章/默认落点用）
     * @param {string} [opts.selectedId] 当前选中 id
     * @param {string} [opts.initialParentId] 显式初始父级 id（设置页：当前地点父级 / 无值「九丘」）
     * @param {Element} [opts.triggerEl] 触发元素（关闭后归还焦点）
     * @param {Function} [opts.onConfirm] 确认回调 (sceneId)
     * @param {Function} [opts.onClear] 清空回调（提供时显示清空按钮，需 showClear:true）
     * @param {boolean} [opts.showClear=false]
     * @param {Object} [opts] 兼容命名参数：modalId/idPrefix/classPrefix/dataPrefix/title/confirmText/upText/
     *        closeLabel/hintText/emptyText/parentSubText/renderBadges/badgeWrapClass/
     *        btnSecondaryClass/btnPrimaryClass/clearText/resolvePath
     * @returns {{modal: Element, close: Function}}
     */
    function open(opts) {
        opts = opts || {};
        var allList = Array.isArray(opts.allScenes) ? opts.allScenes : [];
        var candidateList = Array.isArray(opts.candidates) ? opts.candidates : [];
        var recommendedId = opts.recommendedId || '';
        var selectedId = opts.selectedId || '';
        var triggerEl = opts.triggerEl || null;
        var onConfirm = typeof opts.onConfirm === 'function' ? opts.onConfirm : null;
        var onClear = typeof opts.onClear === 'function' ? opts.onClear : null;
        var showClear = !!opts.showClear && typeof onClear === 'function';

        // 命名与兼容配置
        var classPrefix = opts.classPrefix || 'scene-picker';
        var idPrefix = opts.idPrefix || 'scene-picker';
        var dataPrefix = opts.dataPrefix || 'scenepicker';
        var modalId = opts.modalId || (idPrefix + '-modal');
        var showBadges = typeof opts.renderBadges === 'function';
        var renderBadges = showBadges ? opts.renderBadges : function () { return ''; };
        var badgeWrapClass = opts.badgeWrapClass || (classPrefix + '-badges');
        var btnSecondary = opts.btnSecondaryClass || 'btn btn-secondary';
        var btnPrimary = opts.btnPrimaryClass || 'btn btn-primary';
        var resolvePath = typeof opts.resolvePath === 'function'
            ? opts.resolvePath
            : function (scene) { return (scene && scene.parentPath) || ''; };

        function cls(suffix) { return classPrefix + '-' + suffix; }
        var C = {
            dialog: cls('dialog'), header: cls('header'), title: cls('title'),
            breadcrumb: cls('breadcrumb'), crumb: cls('crumb'), sep: cls('sep'),
            close: cls('close'), canvas: cls('canvas'), pin: cls('pin'),
            node: cls('node'), nodeName: cls('node-name'), nodeBadges: cls('node-badges'),
            nodeSub: cls('node-sub'), drill: cls('drill'), empty: cls('empty'),
            footer: cls('footer'), preview: cls('preview'), previewPath: cls('preview-path'),
            actions: cls('actions')
        };
        var ids = {
            title: opts.titleId || (idPrefix + '-title'),
            breadcrumb: opts.breadcrumbId || (idPrefix + '-breadcrumb'),
            canvas: opts.canvasId || (idPrefix + '-canvas'),
            preview: opts.previewId || (idPrefix + '-preview'),
            up: opts.upId || (idPrefix + '-up'),
            confirm: opts.confirmId || (idPrefix + '-confirm'),
            close: opts.closeId || (idPrefix + '-close'),
            clear: opts.clearId || (idPrefix + '-clear')
        };
        var dataAttrs = {
            candidate: 'data-' + dataPrefix + '-candidate',
            parent: 'data-' + dataPrefix + '-parent',
            crumb: 'data-' + dataPrefix + '-crumb'
        };

        // 同名弹窗已存在则先关闭（避免叠加）
        var existingModal = document.getElementById(modalId);
        if (existingModal) {
            if (typeof existingModal._scenePickerClose === 'function') existingModal._scenePickerClose();
            else if (typeof existingModal._wgPickmapClose === 'function') existingModal._wgPickmapClose();
            else existingModal.remove();
        }

        var candidateIds = new Set(candidateList.map(function (c) { return c.sceneId; }).filter(Boolean));
        var candidateById = new Map(candidateList.map(function (c) { return [c.sceneId, c]; }));
        var allById = new Map(allList.map(function (s) { return [s.sceneId, s]; }));
        var rootScene = allList.find(function (s) { return !s.parentRef; })
            || allList.find(function (s) { return s.depth === 1; })
            || allList[0]
            || null;

        // 初始层：显式 initialParentId 优先；否则沿用出生点口径（当前/推荐候选的父级，否则根）
        var currentParentId = '';
        if (opts.initialParentId && allById.has(opts.initialParentId)) {
            currentParentId = opts.initialParentId;
        } else {
            var fallbackCandidate = candidateById.get(selectedId)
                || candidateById.get(recommendedId)
                || candidateList.find(function (c) { return c.isStartScene; })
                || candidateList[0]
                || null;
            var fallbackScene = fallbackCandidate ? allById.get(fallbackCandidate.sceneId) : null;
            currentParentId = (fallbackScene && fallbackScene.parentRef)
                || (fallbackCandidate && fallbackCandidate.parentPath)
                || (rootScene && rootScene.sceneId)
                || '';
            if (!allById.has(currentParentId)) currentParentId = (rootScene && rootScene.sceneId) || '';
        }
        var pendingId = null;

        function hasCandidateDescendant(scene) {
            return candidateList.some(function (c) {
                return c.sceneId && c.sceneId !== scene.sceneId && c.sceneId.indexOf(scene.sceneId + '/') === 0;
            });
        }
        function isRelevant(scene) {
            return candidateIds.has(scene.sceneId) || hasCandidateDescendant(scene);
        }

        var modal = document.createElement('div');
        modal.id = modalId;
        modal.className = opts.modalClass || (classPrefix + '-modal');
        var titleText = opts.title || '选择地点';
        var closeLabel = opts.closeLabel || '关闭';
        modal.innerHTML = `
        <div class="${C.dialog}" role="dialog" aria-modal="true" aria-labelledby="${escapeAttr(ids.title)}">
            <div class="${C.header}">
                <div>
                    <h3 class="${C.title}" id="${escapeAttr(ids.title)}">${escapeHtml(titleText)}</h3>
                    <div class="${C.breadcrumb}" id="${escapeAttr(ids.breadcrumb)}"></div>
                </div>
                <button type="button" class="${C.close}" id="${escapeAttr(ids.close)}" aria-label="${escapeAttr(closeLabel)}">✕</button>
            </div>
            <div class="${C.canvas}" id="${escapeAttr(ids.canvas)}"></div>
            <div class="${C.footer}">
                <div class="${C.preview}" id="${escapeAttr(ids.preview)}"></div>
                <div class="${C.actions}">
                    ${showClear ? `<button type="button" class="${btnSecondary}" id="${escapeAttr(ids.clear)}">${escapeHtml(opts.clearText || '清空（不变）')}</button>` : ''}
                    <button type="button" class="${btnSecondary}" id="${escapeAttr(ids.up)}">${escapeHtml(opts.upText || '← 返回上级')}</button>
                    <button type="button" class="${btnPrimary}" id="${escapeAttr(ids.confirm)}" disabled>${escapeHtml(opts.confirmText || '✓ 选这里')}</button>
                </div>
            </div>
        </div>`;
        document.body.appendChild(modal);

        var breadcrumbEl = modal.querySelector('#' + ids.breadcrumb);
        var canvasEl = modal.querySelector('#' + ids.canvas);
        var previewEl = modal.querySelector('#' + ids.preview);
        var upBtn = modal.querySelector('#' + ids.up);
        var confirmBtn = modal.querySelector('#' + ids.confirm);
        var closeBtn = modal.querySelector('#' + ids.close);
        var clearBtn = showClear ? modal.querySelector('#' + ids.clear) : null;

        var onKey = function (e) {
            if (e.key === 'Escape') {
                // 捕获阶段拦截：只关最上层选点弹窗，不触发下层 ModalManager 的 Esc 监听
                e.stopPropagation();
                if (typeof e.preventDefault === 'function') e.preventDefault();
                close();
            }
        };
        var close = function () {
            document.removeEventListener('keydown', onKey, true);
            if (modal.parentNode) modal.parentNode.removeChild(modal);
            if (triggerEl && typeof triggerEl.focus === 'function') triggerEl.focus();
        };
        // 兼容旧语义：世界入口沿用 _wgPickmapClose
        modal._scenePickerClose = close;
        modal._wgPickmapClose = close;
        document.addEventListener('keydown', onKey, true);

        var renderBadgesHtml = function (scene) {
            if (!showBadges) return '';
            return renderBadges(scene) || '';
        };

        var renderPreview = function () {
            var pending = candidateById.get(pendingId);
            if (!pending) {
                previewEl.textContent = opts.hintText || '点击卡片上的地点，再按「选这里」';
                confirmBtn.disabled = true;
                return;
            }
            var badgesHtml = renderBadgesHtml(pending);
            var badgesSpan = showBadges
                ? `<span class="${badgeWrapClass}">${badgesHtml}</span>`
                : '';
            previewEl.innerHTML = `
                <strong>${escapeHtml(pending.sceneName || pending.sceneId)}</strong>
                <span class="${C.previewPath}">${escapeHtml(resolvePath(pending) || '')}</span>
                ${badgesSpan}`;
            confirmBtn.disabled = false;
        };

        var render = function () {
            canvasEl.classList.remove('is-grid');
            canvasEl.scrollTop = 0;
            var chain = [];
            var cursor = allById.get(currentParentId);
            var seen = new Set();
            while (cursor && !seen.has(cursor.sceneId)) {
                seen.add(cursor.sceneId);
                chain.unshift(cursor);
                cursor = cursor.parentRef ? allById.get(cursor.parentRef) : null;
            }
            breadcrumbEl.innerHTML = chain.map(function (s, i) {
                var sep = i > 0 ? `<span class="${C.sep}" aria-hidden="true">›</span>` : '';
                return i === chain.length - 1
                    ? `${sep}<span class="${C.crumb} is-current" aria-current="location">${escapeHtml(s.sceneName || s.sceneId)}</span>`
                    : `${sep}<button type="button" class="${C.crumb}" ${dataAttrs.crumb}="${escapeAttr(s.sceneId)}">${escapeHtml(s.sceneName || s.sceneId)}</button>`;
            }).join('');

            var parentScene = allById.get(currentParentId);
            upBtn.disabled = !(parentScene && parentScene.parentRef);
            var children = allList.filter(function (s) { return s.parentRef === currentParentId && isRelevant(s); });
            // 根场景无父级、不会成为任何层的子节点：仅当当前就在根层且根在候选集内时，
            // 把根自身补成一张可选卡片（根坐标不是本层画布坐标，置 NaN 让其走等距排布，避免扭曲本层坐标归一）。
            // 其余 138 个场景仍在各自父级层可选，语义不变；根不在候选集（如出生点候选）时无影响。
            if (rootScene && currentParentId === rootScene.sceneId && candidateIds.has(rootScene.sceneId)
                && !children.some(function (s) { return s.sceneId === rootScene.sceneId; })) {
                children = [Object.assign({}, rootScene, { x: NaN, y: NaN })].concat(children);
            }
            if (children.length === 0) {
                canvasEl.innerHTML = `<div class="${C.empty}">${escapeHtml(opts.emptyText || '这里没有可继续进入的地点')}</div>`;
                renderPreview();
                return;
            }

            // local x/y 是同一父级画布坐标：每层按本层 min-max 归一，避免跨层混坐标；
            // 缺坐标/重合时退化为等距格，不阻断地图选择。
            var pts = children.map(function (s) { return { s: s, x: Number(s.x), y: Number(s.y) }; });
            var numeric = pts.every(function (p) { return Number.isFinite(p.x) && Number.isFinite(p.y); });
            var xs = pts.map(function (p) { return p.x; });
            var ys = pts.map(function (p) { return p.y; });
            var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
            var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
            var useCoords = numeric && (maxX > minX || maxY > minY);
            var at = function (p, i) {
                if (!useCoords) return { left: 12 + (i % 4) * 25, top: 18 + Math.floor(i / 4) * 25 };
                return {
                    left: 8 + ((p.x - minX) / (maxX - minX || 1)) * 84,
                    top: 8 + ((p.y - minY) / (maxY - minY || 1)) * 84
                };
            };
            canvasEl.innerHTML = pts.map(function (p, i) {
                var s = p.s;
                var candidate = candidateById.get(s.sceneId);
                var isCandidate = !!candidate;
                var hasChildren = allList.some(function (c) { return c.parentRef === s.sceneId && isRelevant(c); });
                var pos = at(p, i);
                var nodeCls = [
                    C.node,
                    isCandidate ? 'is-candidate' : 'is-parent',
                    s.sceneId === selectedId ? 'is-current' : '',
                    s.sceneId === pendingId ? 'is-pending' : ''
                ].filter(Boolean).join(' ');
                var attr = isCandidate
                    ? `${dataAttrs.candidate}="${escapeAttr(s.sceneId)}"`
                    : `${dataAttrs.parent}="${escapeAttr(s.sceneId)}"`;
                var badgesHtml = isCandidate ? renderBadgesHtml(candidate) : '';
                var badges = isCandidate
                    ? (showBadges || badgesHtml
                        ? `<span class="${C.nodeBadges}">${badgesHtml}</span>`
                        : '')
                    : `<span class="${C.nodeSub}">${escapeHtml(opts.parentSubText || '进入此区域 →')}</span>`;
                return `
                <div class="${C.pin}" style="left:${pos.left}%;top:${pos.top}%">
                    <button type="button" class="${nodeCls}" ${attr}>
                        <span class="${C.nodeName}">${escapeHtml(s.sceneName || s.sceneId)}</span>
                        ${badges}
                    </button>
                    ${hasChildren && isCandidate && s.sceneId !== currentParentId ? `<button type="button" class="${C.drill}" ${dataAttrs.parent}="${escapeAttr(s.sceneId)}">下级 →</button>` : ''}
                </div>`;
            }).join('');
            // 坐标型绝对定位会随窄屏/密集层出界或互相盖住：量真实 bbox，
            // 任一出界或重叠就退到可滚动的自适应网格（仍可逐层导航/选择，不牺牲可用性）。
            var c = canvasEl.getBoundingClientRect();
            var rects = [].slice.call(canvasEl.querySelectorAll('.' + C.node + ', .' + C.drill))
                .map(function (el) { return el.getBoundingClientRect(); });
            var needsGrid = rects.some(function (r) {
                return r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5;
            });
            if (!needsGrid) {
                for (var i = 0; i < rects.length && !needsGrid; i += 1) {
                    for (var j = i + 1; j < rects.length; j += 1) {
                        var a = rects[i], b = rects[j];
                        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5
                            && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5) {
                            needsGrid = true;
                            break;
                        }
                    }
                }
            }
            if (needsGrid) canvasEl.classList.add('is-grid');
            renderPreview();
        };

        canvasEl.addEventListener('click', function (e) {
            var candidateBtn = e.target.closest('[' + dataAttrs.candidate + ']');
            if (candidateBtn && canvasEl.contains(candidateBtn)) {
                var id = candidateBtn.getAttribute(dataAttrs.candidate);
                if (candidateIds.has(id)) {
                    pendingId = id;
                    render();
                }
                return;
            }
            var parentBtn = e.target.closest('[' + dataAttrs.parent + ']');
            if (parentBtn && canvasEl.contains(parentBtn)) {
                currentParentId = parentBtn.getAttribute(dataAttrs.parent);
                pendingId = null;
                render();
            }
        });
        breadcrumbEl.addEventListener('click', function (e) {
            var crumb = e.target.closest('[' + dataAttrs.crumb + ']');
            if (crumb && breadcrumbEl.contains(crumb)) {
                currentParentId = crumb.getAttribute(dataAttrs.crumb);
                pendingId = null;
                render();
            }
        });
        upBtn.addEventListener('click', function () {
            var parentId = allById.get(currentParentId) ? allById.get(currentParentId).parentRef : null;
            if (parentId && allById.has(parentId)) {
                currentParentId = parentId;
                pendingId = null;
                render();
            }
        });
        confirmBtn.addEventListener('click', function () {
            if (!pendingId || !candidateIds.has(pendingId)) return;
            if (onConfirm) onConfirm(pendingId);
            close();
        });
        if (clearBtn) {
            clearBtn.addEventListener('click', function () {
                if (onClear) onClear();
                close();
            });
        }
        closeBtn.addEventListener('click', close);
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
        render();
        closeBtn.focus();

        return { modal: modal, close: close };
    }

    global.ScenePicker = {
        open: open,
        version: VERSION
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = global.ScenePicker;
    }
})(typeof window !== 'undefined' ? window : globalThis);
