// =====================================================================
const WaypointCoord = {
    NORM_W: 1000,
    NORM_H: 800,

    getCanvasSize() {
        const canvas = document.getElementById('editorCanvas');
        return {
            w: canvas ? canvas.clientWidth : 1000,
            h: canvas ? canvas.clientHeight : 800
        };
    },

    toNormalized(pixelX, pixelY, canvasWidth, canvasHeight) {
        return {
            x: Math.round((pixelX / canvasWidth) * this.NORM_W),
            y: Math.round((pixelY / canvasHeight) * this.NORM_H)
        };
    },

    toPixel(normX, normY, canvasWidth, canvasHeight) {
        return {
            x: (normX / this.NORM_W) * canvasWidth,
            y: (normY / this.NORM_H) * canvasHeight
        };
    },

    /**
     * 迁移旧数据：启动时检测未归一化折点（像素坐标）并按比例转换。
     * 判定：所有未标记 normalized=true 的折点均视为旧像素坐标，执行一次迁移。
     * 新增折点会写入 normalized=true，因此不会重复迁移。
     */
    migrateWaypoints(scene) {
        if (!scene.adjacentScenes || !scene.adjacentScenes.length) return false;
        const size = this.getCanvasSize();
        let migrated = false;
        scene.adjacentScenes.forEach(adj => {
            if (!adj.waypoints || !adj.waypoints.length) return;
            const hasLegacyCoord = adj.waypoints.some(wp => !wp.normalized);
            if (!hasLegacyCoord) return;
            adj.waypoints = adj.waypoints.map(wp => {
                if (typeof wp.x !== 'number' || typeof wp.y !== 'number') return wp;
                const norm = this.toNormalized(wp.x, wp.y, size.w, size.h);
                norm.normalized = true;
                return norm;
            });
            migrated = true;
        });
        if (migrated) {
            console.log('[WaypointCoord] 已迁移场景', scene.sceneId, '的像素坐标折点至归一化坐标');
        }
        return migrated;
    }
};

// 暴露到 window，供 Playwright 测试与浏览器调试访问
window.__sceneEditorWaypointCoord = WaypointCoord;

// =====================================================================
// 折点交互模块：双击连线添加折点，拖拽调整，右键删除
// =====================================================================
const WaypointModule = {
    isDragging: false,
    dragWaypoint: null,

    init() {
        var svg = document.getElementById('connectionLayer');
        if (!svg) return;
        svg.addEventListener('dblclick', this.onDoubleClick.bind(this));
        svg.addEventListener('mousedown', this.onMouseDown.bind(this));
        document.addEventListener('mousemove', this.onMouseMove.bind(this));
        document.addEventListener('mouseup', this.onMouseUp.bind(this));
        svg.addEventListener('contextmenu', this.onContextMenu.bind(this));
    },

    onDoubleClick(e) {
        if (e.target.classList.contains('connection-line')) {
            var sourceId = e.target.dataset.source;
            var targetId = e.target.dataset.target;
            var svg = document.getElementById('connectionLayer');
            var rect = svg.getBoundingClientRect();
            var size = WaypointCoord.getCanvasSize();
            var norm = WaypointCoord.toNormalized(e.clientX - rect.left, e.clientY - rect.top, size.w, size.h);
            this.addWaypoint(sourceId, targetId, norm.x, norm.y);
        }
    },

    onMouseDown(e) {
        if (e.target.classList.contains('connection-waypoint')) {
            this.isDragging = true;
            this.dragWaypoint = {
                sourceId: e.target.dataset.source,
                targetId: e.target.dataset.target,
                idx: parseInt(e.target.dataset.idx)
            };
            e.stopPropagation();
            e.preventDefault();
        }
    },

    onMouseMove(e) {
        if (!this.isDragging || !this.dragWaypoint) return;
        var svg = document.getElementById('connectionLayer');
        var rect = svg.getBoundingClientRect();
        var size = WaypointCoord.getCanvasSize();
        var norm = WaypointCoord.toNormalized(e.clientX - rect.left, e.clientY - rect.top, size.w, size.h);

        var sourceScene = state.scenes.find(s => s.sceneId === this.dragWaypoint.sourceId);
        var targetScene = state.scenes.find(s => s.sceneId === this.dragWaypoint.targetId);
        if (!sourceScene) return;
        var adj = sourceScene.adjacentScenes.find(a => a.sceneId === this.dragWaypoint.targetId);
        if (!adj || !adj.waypoints) return;
        adj.waypoints[this.dragWaypoint.idx] = { x: norm.x, y: norm.y };
        // 双向同步：同步更新反向连接的折点
        if (targetScene && targetScene.adjacentScenes) {
            var reverseAdj = targetScene.adjacentScenes.find(a => a.sceneId === this.dragWaypoint.sourceId);
            if (reverseAdj && reverseAdj.waypoints && reverseAdj.waypoints[this.dragWaypoint.idx]) {
                reverseAdj.waypoints[this.dragWaypoint.idx] = { x: norm.x, y: norm.y };
            }
        }

        var currentParentPath = editor.getCurrentParentId();
        var displayScenes = SceneRenderer.getChildren(state.scenes, currentParentPath);
        CanvasRenderer.renderConnections(displayScenes);
    },

    onMouseUp(e) {
        if (!this.isDragging) return;
        var wp = this.dragWaypoint;
        var sourceScene = state.scenes.find(s => s.sceneId === wp.sourceId);
        var targetScene = state.scenes.find(s => s.sceneId === wp.targetId);
        if (sourceScene && sourceScene._id) {
            EditorAPI.updateScene(sourceScene._id, {
                adjacentScenes: sourceScene.adjacentScenes
            }).then(function() {
                if (targetScene && targetScene._id) {
                    return EditorAPI.updateScene(targetScene._id, {
                        adjacentScenes: targetScene.adjacentScenes
                    });
                }
            }).then(function() {
                notifyTopologyCacheClear();
            }).catch(function(err) {
                console.error('Save waypoint failed:', err);
            });
        }
        this.isDragging = false;
        this.dragWaypoint = null;
    },

    async addWaypoint(sourceId, targetId, x, y) {
        var sourceScene = state.scenes.find(s => s.sceneId === sourceId);
        var targetScene = state.scenes.find(s => s.sceneId === targetId);
        if (!sourceScene) return;
        var adj = sourceScene.adjacentScenes.find(a => a.sceneId === targetId);
        if (!adj) return;
        if (!adj.waypoints) adj.waypoints = [];
        adj.waypoints.push({ x: x, y: y, normalized: true });
        // 双向同步：同时给反向连接添加相同折点
        if (targetScene && targetScene.adjacentScenes) {
            var reverseAdj = targetScene.adjacentScenes.find(a => a.sceneId === sourceId);
            if (reverseAdj) {
                if (!reverseAdj.waypoints) reverseAdj.waypoints = [];
                reverseAdj.waypoints.push({ x: x, y: y, normalized: true });
            }
        }
        if (sourceScene._id) {
            await EditorAPI.updateScene(sourceScene._id, {
                adjacentScenes: sourceScene.adjacentScenes
            });
            if (targetScene && targetScene._id) {
                await EditorAPI.updateScene(targetScene._id, {
                    adjacentScenes: targetScene.adjacentScenes
                });
            }
            await notifyTopologyCacheClear();
        }
        var currentParentPath = editor.getCurrentParentId();
        var displayScenes = SceneRenderer.getChildren(state.scenes, currentParentPath);
        CanvasRenderer.renderConnections(displayScenes);
    },

    async onContextMenu(e) {
        if (e.target.classList.contains('connection-waypoint')) {
            e.preventDefault();
            var sourceId = e.target.dataset.source;
            var targetId = e.target.dataset.target;
            var idx = parseInt(e.target.dataset.idx);
            var sourceScene = state.scenes.find(s => s.sceneId === sourceId);
            var targetScene = state.scenes.find(s => s.sceneId === targetId);
            if (!sourceScene) return;
            var adj = sourceScene.adjacentScenes.find(a => a.sceneId === targetId);
            if (adj && adj.waypoints) {
                adj.waypoints.splice(idx, 1);
                // 双向同步：同时删除反向连接中对应折点
                if (targetScene && targetScene.adjacentScenes) {
                    var reverseAdj = targetScene.adjacentScenes.find(a => a.sceneId === sourceId);
                    if (reverseAdj && reverseAdj.waypoints && reverseAdj.waypoints[idx]) {
                        reverseAdj.waypoints.splice(idx, 1);
                    }
                }
                if (sourceScene._id) {
                    await EditorAPI.updateScene(sourceScene._id, {
                        adjacentScenes: sourceScene.adjacentScenes
                    });
                    if (targetScene && targetScene._id) {
                        await EditorAPI.updateScene(targetScene._id, {
                            adjacentScenes: targetScene.adjacentScenes
                        });
                    }
                    await notifyTopologyCacheClear();
                }
                var currentParentPath = editor.getCurrentParentId();
                var displayScenes = SceneRenderer.getChildren(state.scenes, currentParentPath);
                CanvasRenderer.renderConnections(displayScenes);
            }
        }
    }
};

