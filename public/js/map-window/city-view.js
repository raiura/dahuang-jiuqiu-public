/**
 * CityView · P2-γ-1（2026-10-28 雷选 B）
 * 城图 + 建筑热点 + 底部太阁式卡栏。
 *
 * 边界：
 *   · 只读 MapWindow.state.scenes（children 已由 parentRef 判好）；
 *   · 不读 adjacentScenes / getPath / 旧边；
 *   · 不复制移动逻辑，进入 = MapWindow.enterScene(id)（navigate-request）；
 *   · 单击选卡，点「进入」才移动；不绑定双击。
 */
(function (global) {
    'use strict';

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function tail(id) {
        return String(id || '').split('/').filter(Boolean).pop() || String(id || '');
    }

    var CityView = {
        root: null,
        state: null,
        _bound: false,

        open: function (opts) {
            var canvas = opts && opts.canvas;
            if (!canvas) return false;
            this.close();

            var children = Array.isArray(opts.children) ? opts.children.slice() : [];
            if (!children.length) return false;

            var current = String(opts.currentSceneId || '');
            // 当前场景在 children 里才预选；当前是父城（如听雪庐看房间）时不预选，
            // 避免"第一张卡自动亮出进入"被误触；等用户单击选卡。
            var selected = children.some(function (s) { return String(s.sceneId) === current; })
                ? current
                : '';

            this.state = {
                canvas: canvas,
                parentScene: opts.parentScene || null,
                children: children,
                currentSceneId: current,
                selectedSceneId: selected,
                bgNatural: null
            };

            var container = document.querySelector('.map-container');
            if (container) container.classList.add('city-mode');

            var root = document.createElement('div');
            root.className = 'city-view';
            root.id = 'cityView';
            root.innerHTML =
                '<div class="city-view-bg"></div>' +
                '<div class="city-view-scrim"></div>' +
                '<div class="city-view-top">' +
                    '<div class="city-view-crumb">' + esc((opts.parentScene && opts.parentScene.sceneName) || '') +
                        '<span>' + children.length + ' 处</span></div>' +
                    '<div class="city-view-hint">单击选卡 · 点「进入」前往</div>' +
                '</div>' +
                '<div class="city-hotspots" id="cityHotspots"></div>' +
                '<div class="city-card-rail" id="cityCardRail"></div>';

            canvas.appendChild(root);
            this.root = root;

            var bg = (opts.parentScene && opts.parentScene.backgroundCG &&
                (opts.parentScene.backgroundCG.levelView || opts.parentScene.backgroundCG.thumbnail)) || '';
            var bgEl = root.querySelector('.city-view-bg');
            if (bg) {
                bgEl.style.backgroundImage = 'url("' + String(bg).replace(/"/g, '\\"') + '")';
                this._loadBackground(bg);
            }

            this._renderHotspots();
            this._renderCards();
            this._applySelection();
            return true;
        },

        /** 载入底图 natural 尺寸；cover 的裁切偏移必须和热点用同一变换（P3 坐标修复） */
        _loadBackground: function (url) {
            var self = this;
            var img = new Image();
            img.onload = function () {
                if (!self.state || !img.naturalWidth || !img.naturalHeight) return;
                self.state.bgNatural = { w: img.naturalWidth, h: img.naturalHeight };
                self._renderHotspots();          // 用 cover 变换重排热点
                self._applySelection();
            };
            img.onerror = function () {
                // 底图加载失败：保持深色底 + 热点线性回退，不阻塞卡片
            };
            img.src = url;
        },

        /** 场景 x/y（1000×800 参考）→ 屏幕坐标。
         *  · 有 editorAspect（P2-γ-1.5 新存数据）：先按作者编辑器视口还原 editor cover 矩形，
         *    再换算成图内归一化坐标，最后套当前地图 cover；
         *  · 无 editorAspect（旧数据）：用户定音"按 cover fallback"——当前整图 cover 公式；
         *  · 无底图 natural：线性回退。
         */
        _scenePoint: function (scene, W, H) {
            if (!scene || scene.x === null || scene.x === undefined || scene.x === ''
                || scene.y === null || scene.y === undefined || scene.y === '') return null;
            var nx = Number(scene.x);
            var ny = Number(scene.y);
            if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
            var nat = this.state && this.state.bgNatural;
            if (!nat) return { x: (nx / 1000) * W, y: (ny / 800) * H };

            var aspect = (scene.editorAspect === null || scene.editorAspect === undefined || scene.editorAspect === '')
                ? null : Number(scene.editorAspect);
            if (Number.isFinite(aspect) && aspect > 0) {
                // 作者编辑器视口：宽=aspect，高=1；编辑器底图 cover
                var ew = aspect, eh = 1;
                var scaleE = Math.max(ew / nat.w, eh / nat.h);
                var dispWE = nat.w * scaleE;
                var dispHE = nat.h * scaleE;
                var offXE = (ew - dispWE) / 2;
                var offYE = (eh - dispHE) / 2;
                // x/y → 图内像素 → 图内归一化
                var imgX = ((nx / 1000) * ew - offXE) / scaleE;
                var imgY = ((ny / 800) * eh - offYE) / scaleE;
                var normX = imgX / nat.w;
                var normY = imgY / nat.h;
                // 图内归一化 → 当前地图 contain（★P4-α：不再 cover 裁图，保证整张底图可见）
                var scaleR = Math.min(W / nat.w, H / nat.h);
                var dispWR = nat.w * scaleR;
                var dispHR = nat.h * scaleR;
                return {
                    x: (W - dispWR) / 2 + normX * dispWR,
                    y: (H - dispHR) / 2 + normY * dispHR
                };
            }

            // 旧数据（无 editorAspect）⇒ 按现有整图 contain fallback（不再 cover 裁图）
            var scale = Math.min(W / nat.w, H / nat.h);
            var dispW = nat.w * scale;
            var dispH = nat.h * scale;
            var offX = (W - dispW) / 2;
            var offY = (H - dispH) / 2;
            return {
                x: offX + (nx / 1000) * dispW,
                y: offY + (ny / 800) * dispH
            };
        },

        close: function () {
            var container = document.querySelector('.map-container');
            if (container) container.classList.remove('city-mode');
            if (this.root && this.root.parentNode) this.root.parentNode.removeChild(this.root);
            this.root = null;
            this.state = null;
        },

        _renderHotspots: function () {
            var host = this.root && this.root.querySelector('#cityHotspots');
            if (!host || !this.state) return;
            var self = this;
            var cw = this.state.canvas.clientWidth || 1000;
            // 底部卡栏占位：热点只摆在卡栏以上的城图区，避免被卡栏盖住（RailH=196，与 CSS 同基准）
            // ★P4-α 后：底图占满整窗，卡栏**叠在底图上**（不再把 bg 底部抬 196px 造成图被挤压）。
            //   热点用整高坐标；卡栏 z8 覆盖底部，底部热点被卡栏遮住属预期（卡片仍可进入）。
            var ch = Math.max(120, (this.state.canvas.clientHeight || 800));
            var html = '';
            this.state.children.forEach(function (scene) {
                var pos = self._scenePoint(scene, cw, ch) || { x: cw / 2, y: ch / 2 };
                var isCurrent = String(scene.sceneId) === self.state.currentSceneId;
                var isSelected = String(scene.sceneId) === self.state.selectedSceneId;
                html += '<button type="button" class="city-hotspot' +
                    (isCurrent ? ' current' : '') + (isSelected ? ' selected' : '') + '"' +
                    ' data-scene-id="' + esc(scene.sceneId) + '"' +
                    ' style="left:' + Number(pos.x).toFixed(1) + 'px;top:' + Number(pos.y).toFixed(1) + 'px;"' +
                    ' title="' + esc(scene.sceneName || tail(scene.sceneId)) + '">' +
                    '<span>' + esc(scene.sceneName || tail(scene.sceneId)) + '</span></button>';
            });
            host.innerHTML = html;
            host.querySelectorAll('.city-hotspot').forEach(function (el) {
                el.addEventListener('click', function (e) {
                    e.preventDefault();
                    e.stopPropagation();
                    self.select(el.dataset.sceneId);
                });
            });
        },

        _renderCards: function () {
            var rail = this.root && this.root.querySelector('#cityCardRail');
            if (!rail || !this.state) return;
            var self = this;
            var scenes = (global.MapWindow && MapWindow.state && MapWindow.state.scenes) || [];
            var html = '';
            this.state.children.forEach(function (scene) {
                var id = String(scene.sceneId);
                var isCurrent = id === self.state.currentSceneId;
                var isSelected = id === self.state.selectedSceneId;
                var childCount = 0;
                try {
                    childCount = global.SceneRenderer && SceneRenderer.getChildren
                        ? SceneRenderer.getChildren(scenes, id).length : 0;
                } catch (_) { childCount = 0; }
                var thumb = '';
                try { thumb = global.SceneRenderer && SceneRenderer.getThumbnail ? SceneRenderer.getThumbnail(scene) : ''; } catch (_) { thumb = ''; }
                var tags = (scene.sceneTags || []).map(function (t) {
                    var m = { trading: '交易', quest: '任务', rest: '休憩', cultivation: '修炼', access_control: '关卡', info: '情报', social: '社交' };
                    return m[t] || t;
                }).filter(Boolean);
                var tagsHtml = tags.length
                    ? '<div class="city-card-tags">' + tags.map(function (t) {
                        return '<span class="city-card-tag">' + esc(t) + '</span>';
                    }).join('') + '</div>'
                    : '';
                html += '<div class="city-card' + (isCurrent ? ' current' : '') + (isSelected ? ' selected' : '') + '"' +
                    ' data-scene-id="' + esc(id) + '" data-has-children="' + (childCount > 0 ? '1' : '0') + '" tabindex="0">' +
                    (thumb
                        ? '<div class="city-card-thumb" style="background-image:url(&quot;' + esc(thumb) + '&quot;)"></div>'
                        : '<div class="city-card-thumb city-card-thumb-empty"><span>🏠</span><em>待补图</em></div>') +
                    '<div class="city-card-body">' +
                        '<div class="city-card-name">' + esc(scene.sceneName || tail(id)) + '</div>' +
                        tagsHtml +
                        (childCount > 0 ? '<div class="city-card-sub">内部 ' + childCount + ' 处</div>' : '') +
                        (isCurrent ? '<div class="city-card-current">当前地点</div>' : '') +
                        '<div class="city-card-actions">' +
                            '<button type="button" class="city-card-enter">进入</button>' +
                            (childCount > 0
                                ? '<button type="button" class="city-card-expand">展开内部 · ' + childCount + '</button>'
                                : '') +
                        '</div>' +
                    '</div>' +
                '</div>';
            });
            rail.innerHTML = html;
            rail.querySelectorAll('.city-card').forEach(function (el) {
                el.addEventListener('click', function (e) {
                    if (e.target.closest('.city-card-enter') || e.target.closest('.city-card-expand')) return;
                    self.select(el.dataset.sceneId);
                });
                var enterBtn = el.querySelector('.city-card-enter');
                if (enterBtn) {
                    enterBtn.addEventListener('click', function (e) {
                        e.preventDefault();
                        e.stopPropagation();
                        self.enter(el.dataset.sceneId);
                    });
                }
                var expandBtn = el.querySelector('.city-card-expand');
                if (expandBtn) {
                    expandBtn.addEventListener('click', function (e) {
                        e.preventDefault();
                        e.stopPropagation();
                        self.expand(el.dataset.sceneId);
                    });
                }
            });
        },

        _applySelection: function () {
            if (!this.root || !this.state) return;
            var selected = this.state.selectedSceneId;
            var current = this.state.currentSceneId;
            this.root.querySelectorAll('.city-hotspot').forEach(function (el) {
                el.classList.toggle('selected', el.dataset.sceneId === selected);
            });
            this.root.querySelectorAll('.city-card').forEach(function (el) {
                var on = el.dataset.sceneId === selected;
                var isSelf = el.dataset.sceneId === current;
                el.classList.toggle('selected', on);
                var enterBtn = el.querySelector('.city-card-enter');
                // 当前地点不重复「进入」；容器卡在选中时同时给「进入 / 展开内部」
                if (enterBtn) enterBtn.style.display = (on && !isSelf) ? 'block' : 'none';
                var expandBtn = el.querySelector('.city-card-expand');
                if (expandBtn) expandBtn.style.display = on ? 'block' : 'none';
                if (on && el.scrollIntoView) {
                    try { el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }); } catch (_) { /* noop */ }
                }
            });
        },

        select: function (sceneId) {
            if (!this.state) return;
            if (!this.state.children.some(function (s) { return String(s.sceneId) === String(sceneId); })) return;
            this.state.selectedSceneId = String(sceneId);
            this._applySelection();
        },

        enter: function (sceneId) {
            if (!this.state) return;
            var id = String(sceneId || this.state.selectedSceneId || '');
            if (!id) return;
            if (id === this.state.currentSceneId) return;   // 已在当前地点，不重复移动
            if (global.MapWindow && typeof global.MapWindow.enterScene === 'function') {
                global.MapWindow.enterScene(id);            // 既有 navigate-request 链
            }
        },

        /**
         * 展开容器内部：只换地图视图，不移动、不推进时间。
         * switchView('region', 听雪庐) 会重新 renderCanvas，命中 d5 CityView 房间卡栏。
         */
        expand: function (sceneId) {
            if (!this.state) return;
            var id = String(sceneId || this.state.selectedSceneId || '');
            if (!id) return;
            var scenes = (global.MapWindow && MapWindow.state && MapWindow.state.scenes) || [];
            var kids = (global.SceneRenderer && SceneRenderer.getChildren)
                ? SceneRenderer.getChildren(scenes, id).length : 0;
            if (!kids) return;
            if (global.MapWindow && typeof global.MapWindow.switchView === 'function') {
                global.MapWindow.switchView('region', id);
            }
        }
    };

    global.CityView = CityView;
})(window);
