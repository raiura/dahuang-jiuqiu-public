// =====================================================================
const ConnectionModule = {
    isDrawing: false,
    tempPath: null,
    sourceSceneId: null,

    init() {
        const canvas = document.getElementById('editorCanvas');
        canvas.addEventListener('mousemove', this.onMouseMove.bind(this));
        document.addEventListener('mouseup', this.onMouseUp.bind(this));
    },

    onPortMouseDown(e, sceneId, dir) {
        this.isDrawing = true;
        this.sourceSceneId = sceneId;
        this.sourceDir = dir;
        this.createTempLine(e);
        e.stopPropagation();
        e.preventDefault();
    },

    createTempLine(e) {
        const svg = document.getElementById('connectionLayer');
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('class', 'drag-line'); // W-B-0 R2b：牵引线类名归一——复用 scene-editor.css 既有 .drag-line（原 connection-temp 无任何样式，拖拽全程隐形）
        svg.appendChild(line);
        this.tempPath = line;
        this.updateTempLine(e);
    },

    updateTempLine(e) {
        if (!this.tempPath || !this.sourceSceneId) return;
        const canvas = document.getElementById('editorCanvas');
        const rect = canvas.getBoundingClientRect();
        const sEl = canvas.querySelector('.scene-node[data-scene-id="' + this.sourceSceneId + '"]');
        if (!sEl) return;
        var portEl = sEl.querySelector('.node-port[data-dir="' + this.sourceDir + '"]');
        var sx = sEl.offsetLeft + sEl.offsetWidth / 2;
        var sy = sEl.offsetTop + sEl.offsetHeight / 2;
        if (portEl) {
            sx = sEl.offsetLeft + portEl.offsetLeft + portEl.offsetWidth / 2;
            sy = sEl.offsetTop + portEl.offsetTop + portEl.offsetHeight / 2;
        }
        var mx = e.clientX - rect.left;
        var my = e.clientY - rect.top;
        this.tempPath.setAttribute('x1', sx);
        this.tempPath.setAttribute('y1', sy);
        this.tempPath.setAttribute('x2', mx);
        this.tempPath.setAttribute('y2', my);
    },

    onMouseMove(e) {
        if (!this.isDrawing) return;
        this.updateTempLine(e);
    },

    async onMouseUp(e) {
        if (!this.isDrawing) return;
        const canvas = document.getElementById('editorCanvas');
        const targetNode = e.target.closest('.scene-node');
        if (targetNode && targetNode.dataset.sceneId !== this.sourceSceneId) {
            await this.createConnection(this.sourceSceneId, targetNode.dataset.sceneId);
        }
        if (this.tempPath) {
            this.tempPath.remove();
            this.tempPath = null;
        }
        this.isDrawing = false;
        this.sourceSceneId = null;
    },

    async createConnection(sourceId, targetId) {
        const sourceScene = state.scenes.find(s => s.sceneId === sourceId);
        const targetScene = state.scenes.find(s => s.sceneId === targetId);
        if (!sourceScene || !targetScene) return;
        if (!sourceScene.adjacentScenes) sourceScene.adjacentScenes = [];
        if (sourceScene.adjacentScenes.find(a => a.sceneId === targetId)) {
            Toast.show('连接已存在', 'info');
            return;
        }
        const dx = (sourceScene.x || 0) - (targetScene.x || 0);
        const dy = (sourceScene.y || 0) - (targetScene.y || 0);
        const distance = Math.sqrt(dx * dx + dy * dy);
        const defaultTimeCost = Math.max(1, Math.round(distance / 120));
        sourceScene.adjacentScenes.push({
            sceneId: targetId,
            direction: '',
            directionName: '',
            distance: '',
            transitionText: '',
            timeCost: defaultTimeCost,
            condition: '',
            waypoints: [],
            // ★P4-α：新拖拽连接一律作为「例外通道」（虚线），不再产生普通 solid 旧边；
            //   普通相邻由 parentRef/成本派生，只读。
            lineType: 'dashed'
        });
        // 双向同步：同时更新目标场景的相邻列表
        if (!targetScene.adjacentScenes) targetScene.adjacentScenes = [];
        if (!targetScene.adjacentScenes.find(a => a.sceneId === sourceId)) {
            targetScene.adjacentScenes.push({
                sceneId: sourceId,
                direction: '',
                directionName: '',
                distance: '',
                transitionText: '',
                timeCost: defaultTimeCost,
                condition: '',
                waypoints: [],
                lineType: 'dashed'
            });
        }
        if (sourceScene._id && targetScene._id) {
            const sourceResult = await EditorAPI.updateScene(sourceScene._id, {
                adjacentScenes: sourceScene.adjacentScenes
            });
            if (!sourceResult.success) {
                Toast.show('保存连接失败: ' + (sourceResult.message || ''), 'error');
                return;
            }
            const targetResult = await EditorAPI.updateScene(targetScene._id, {
                adjacentScenes: targetScene.adjacentScenes
            });
            if (!targetResult.success) {
                Toast.show('保存目标场景连接失败: ' + (targetResult.message || ''), 'error');
                return;
            }
            await notifyTopologyCacheClear();
        }
        const currentParentPath = editor.getCurrentParentId();
        const displayScenes = SceneRenderer.getChildren(state.scenes, currentParentPath);
        CanvasRenderer.renderConnections(displayScenes);
        Toast.show('已创建连接', 'success');
    }
};

// 暴露到 window，供 Playwright 测试与浏览器调试访问
window.ConnectionModule = ConnectionModule;

