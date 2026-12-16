// =====================================================================
const CanvasRenderer = {
    render() {
        const canvas = document.getElementById('editorCanvas');
        canvas.querySelectorAll('.scene-node').forEach(n => n.remove());

        const currentParentPath = editor.getCurrentParentId();
        // GW-013 工序5：废弃场景默认隐藏（开关 state.showDeprecated 时显示，半透明）
        const displayScenes = SceneRenderer.getChildren(state.scenes, currentParentPath, { includeDeprecated: state.showDeprecated });

        if (!displayScenes.length) {
            document.getElementById('canvasPlaceholder').style.display = 'block';
            return;
        }
        document.getElementById('canvasPlaceholder').style.display = 'none';

        displayScenes.forEach(scene => {
            const node = this.buildNode(scene);
            canvas.appendChild(node);
        });
        this.renderConnections(displayScenes);
    },

    buildNode(scene) {
        var node = document.createElement('div');
        var level = SceneRenderer.getDepth(scene);
        var nodeClass = 'scene-node node-level' + Math.min(level, SceneRenderer.MAX_LEVEL);

        var canvas = document.getElementById('editorCanvas');
        var cw = canvas ? canvas.clientWidth : 1000;
        var ch = canvas ? canvas.clientHeight : 800;
        var pos = SceneRenderer.scaleCoords(scene, cw, ch);

        const isSelected = state.selectedSceneIds.has(scene.sceneId);
        const isMulti = isSelected && state.selectedSceneIds.size > 1;
        node.className = nodeClass + (isSelected ? ' selected' : '') + (isMulti ? ' multi-selected' : '');
        node.style.left = pos.x + 'px';
        node.style.top = pos.y + 'px';
        node.dataset.sceneId = scene.sceneId;
        // ★P4-β：节点缩小，完整描述放 hover tooltip（右侧栏仍是详细配置）。
        var _desc = String(scene.description || (scene.hourlyAtmosphere && scene.hourlyAtmosphere.default) || '').trim();
        if (_desc) node.dataset.desc = _desc.slice(0, 220);

        // ── W-C1 疆域染色挂点（从染面·与 map-window buildNode 同构；接口宪法：染法可换接口不动）──
        // 类名契约（W-B-0 教训：发射名=类名）：JS 发射 'faction-owned' ⇄ CSS '.scene-node.faction-owned'
        // （scene-editor.css，插于 node-level5 块之后压过层级金/铜边）。无归属=不加类不设 title（无主留白）。
        var factionOwnership = scene.factionOwnershipCache;
        if (factionOwnership && factionOwnership.factionId) {
            node.classList.add('faction-owned');
            // HJVP2.1 X2（W-C-1.5 (c) 案）：cache 自带 factionColor 优先，''=散列兜底（与 map-window 主染面同构·统一 cache 取色）
            node.style.setProperty('--faction-border', TerritoryColors.getFactionColor(factionOwnership.factionId, { color: factionOwnership.factionColor || '' }).color);
            node.dataset.factionId = String(factionOwnership.factionId);
            node.title = '归属：' + (factionOwnership.factionName || '');
        }

        // ★2026-10-27 视觉配置：iconScale 只缩放图标（不再 transform 整个节点——
        //   整节点缩放不改布局/端口/连线锚点，且会连名字/端口一起放大；见 INV-20261028）
        node.innerHTML = this.buildNodeInner(scene);
        if (scene.iconScale && Number(scene.iconScale) !== 1) {
            var iconEl = node.querySelector('.node-icon');
            if (iconEl) {
                iconEl.style.transform = 'scale(' + Number(scene.iconScale) + ')';
                iconEl.style.transformOrigin = 'center center';
            }
        }

        // 添加四周连接点（用于拖拽连线）
        ['top', 'right', 'bottom', 'left'].forEach(function(dir) {
            var port = document.createElement('div');
            port.className = 'node-port node-port-' + dir;
            port.dataset.dir = dir;
            port.title = '拖拽连接到其他场景';
            port.addEventListener('mousedown', function(e) {
                ConnectionModule.onPortMouseDown(e, scene.sceneId, dir);
            });
            node.appendChild(port);
        });
        
        // 节点主体点击 = 选中
        node.addEventListener('click', (e) => {
            // 如果点击的是"进入"按钮或裂变按钮，不触发选中，由它们自己的事件处理
            if (e.target.closest('.node-enter-btn')) return;
            if (e.target.closest('.fission-btn')) return;
            this.onNodeClick(scene, e);
        });

        // 进入按钮点击 = 进入子场景
        var enterBtn = node.querySelector('.node-enter-btn');
        if (enterBtn) {
            enterBtn.addEventListener('click', function(e) {
                e.stopPropagation();
                editor.goToPath(scene.sceneId);
            });
        }
        
        return node;
    },

    buildNodeInner(scene) {
        const childCount = SceneRenderer.getChildren(state.scenes, scene.sceneId).length;
        const hasChildren = childCount > 0;
        const icon = SceneRenderer.getNodeIcon(scene, hasChildren);
        const iconClass = SceneRenderer.getIconClass(scene.sceneId, scene);

        let html = `
            <div class="node-icon ${iconClass}">${icon}</div>
            <div class="node-name">${(scene.sceneName || '').replace(/[<>"'&]/g, c => ({'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','&':'&amp;'}[c]))}</div>
            ${scene.hourlyAtmosphere?.default ? `
                <div class="node-desc">${scene.hourlyAtmosphere.default.substring(0, 20)}...</div>
            ` : ''}
        `;        
        if (hasChildren) {
            html += `
                <div class="node-children-count">${childCount} 个子场景</div>
                <div class="node-enter-btn" title="进入内部">▶</div>
            `;
        }

        // 【裂变指示器】仅当 hexagram.name 非空且 !isCutoff 时显示
        if (scene.hexagram?.name && !scene.isCutoff) {
            const yaoDots = [0,1,2,3,4,5].map(i => {
                const hasChild = state.scenes.some(s => 
                    SceneRenderer.getEffectiveParent(s) === scene.sceneId && s.parentYao === i
                );
                return `<span class="yao-dot ${hasChild ? 'expanded' : ''}" data-yao="${i}"></span>`;
            }).join('');
            
            html += `
                <div class="node-fission-indicator" title="从此卦的某一爻裂变出子场景">
                    <span class="fission-btn" onclick="event.stopPropagation(); FissionModal.open('${scene.sceneId}')">☯+</span>
                    <div class="yao-dots">${yaoDots}</div>
                </div>
            `;
        }
        
        return html;
    },

    onNodeClick(scene, e) {
        if (e && (e.ctrlKey || e.metaKey)) {
            // Ctrl+点击 = 切换多选状态
            if (state.selectedSceneIds.has(scene.sceneId)) {
                state.selectedSceneIds.delete(scene.sceneId);
            } else {
                state.selectedSceneIds.add(scene.sceneId);
            }
            if (state.selectedSceneIds.size === 1) {
                state.selectedSceneId = Array.from(state.selectedSceneIds)[0];
            }
            editor.refreshSelection();
            return;
        }
        // 普通点击 = 单选，清空多选
        state.selectedSceneIds.clear();
        state.selectedSceneIds.add(scene.sceneId);
        editor.selectScene(scene.sceneId);
    },

    renderConnections(displayScenes) {
        const svg = document.getElementById('connectionLayer');
        if (!svg) return;
        svg.innerHTML = '';
        const drawnPairs = new Set();

        displayScenes.forEach(scene => {
            if (!scene.adjacentScenes || !scene.adjacentScenes.length) return;
            scene.adjacentScenes.forEach(adj => {
                // ★P4-α：旧 571 solid 边不再绘制；画布只显示「例外通道」（dashed/waypoints），
                //   与预览地图/P2-β-2 同口径，避免"编辑器有、地图没有"的误导。
                const isException = adj && (adj.lineType === 'dashed' || (Array.isArray(adj.waypoints) && adj.waypoints.length > 0));
                if (!isException) return;
                const target = displayScenes.find(s => s.sceneId === adj.sceneId);
                if (!target) return;
                // 双向连接去重：无序对只绘制一次
                const pairKey = [scene.sceneId, target.sceneId].sort().join('::');
                if (drawnPairs.has(pairKey)) return;
                drawnPairs.add(pairKey);
                this.drawConnection(svg, scene, target, adj);
            });
        });
    },

    drawConnection(svg, source, target, adjData) {
        const canvas = document.getElementById('editorCanvas');
        const sEl = canvas.querySelector('.scene-node[data-scene-id="' + source.sceneId + '"]');
        const tEl = canvas.querySelector('.scene-node[data-scene-id="' + target.sceneId + '"]');
        if (!sEl || !tEl) return;

        var sx = sEl.offsetLeft + sEl.offsetWidth / 2;
        var sy = sEl.offsetTop + sEl.offsetHeight / 2;
        var tx = tEl.offsetLeft + tEl.offsetWidth / 2;
        var ty = tEl.offsetTop + tEl.offsetHeight / 2;

        var size = WaypointCoord.getCanvasSize();
        var points = sx + ',' + sy;
        if (adjData.waypoints && adjData.waypoints.length) {
            adjData.waypoints.forEach(function(wp) {
                var pixel = WaypointCoord.toPixel(wp.x, wp.y, size.w, size.h);
                points += ' ' + pixel.x + ',' + pixel.y;
            });
        }
        points += ' ' + tx + ',' + ty;

        var lineType = adjData.lineType || 'solid';
        var lineClass = 'connection-line';
        if (lineType === 'dashed') lineClass += ' dashed-line';
        if (lineType === 'glow') lineClass += ' glow-line';
        if (lineType === 'hidden') lineClass += ' hidden-line';

        var polyline = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
        polyline.setAttribute('points', points);
        polyline.setAttribute('class', lineClass);
        polyline.setAttribute('data-source', source.sceneId);
        polyline.setAttribute('data-target', target.sceneId);
        svg.appendChild(polyline);

        // 方向箭头（目标节点处）
        if (lineType !== 'hidden') {
            var lastWpPixel = { x: sx, y: sy };
            if (adjData.waypoints && adjData.waypoints.length) {
                lastWpPixel = WaypointCoord.toPixel(adjData.waypoints[adjData.waypoints.length-1].x, adjData.waypoints[adjData.waypoints.length-1].y, size.w, size.h);
            }
            var angle = Math.atan2(ty - lastWpPixel.y, tx - lastWpPixel.x);
            var arrowLen = 10;
            var arrowAngle = Math.PI / 6;
            var ax1 = tx - arrowLen * Math.cos(angle - arrowAngle);
            var ay1 = ty - arrowLen * Math.sin(angle - arrowAngle);
            var ax2 = tx - arrowLen * Math.cos(angle + arrowAngle);
            var ay2 = ty - arrowLen * Math.sin(angle + arrowAngle);
            var arrow = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
            arrow.setAttribute('points', tx + ',' + ty + ' ' + ax1 + ',' + ay1 + ' ' + ax2 + ',' + ay2);
            arrow.setAttribute('class', 'connection-arrow');
            svg.appendChild(arrow);
        }

        // 渲染折点
        if (adjData.waypoints && adjData.waypoints.length) {
            adjData.waypoints.forEach(function(wp, idx) {
                var pixel = WaypointCoord.toPixel(wp.x, wp.y, size.w, size.h);
                var circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
                circle.setAttribute('cx', pixel.x);
                circle.setAttribute('cy', pixel.y);
                circle.setAttribute('r', 4);
                circle.setAttribute('class', 'connection-waypoint');
                circle.setAttribute('data-source', source.sceneId);
                circle.setAttribute('data-target', target.sceneId);
                circle.setAttribute('data-idx', idx);
                circle.style.pointerEvents = 'all';
                svg.appendChild(circle);
            });
        }
    }
};

