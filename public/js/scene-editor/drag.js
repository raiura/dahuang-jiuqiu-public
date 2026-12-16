// =====================================================================
const DragModule = {
    isDragging: false,
    dragNode: null,
    sceneId: null,
    startMouseX: 0,
    startMouseY: 0,
    startLeft: 0,
    startTop: 0,

    init() {
        const canvas = document.getElementById('editorCanvas');
        canvas.addEventListener('mousedown', this.onMouseDown.bind(this));
        document.addEventListener('mousemove', this.onMouseMove.bind(this));
        document.addEventListener('mouseup', this.onMouseUp.bind(this));
    },

    onMouseDown(e) {
        // 如果点击的是"进入"按钮或连接点，不触发拖拽
        if (e.target.closest('.node-enter-btn')) return;
        if (e.target.closest('.node-port')) return;
        
        const node = e.target.closest('.scene-node');
        if (!node) return;
        e.preventDefault();
        this.isDragging = true;
        this.dragNode = node;
        this.sceneId = node.dataset.sceneId;
        this.startMouseX = e.clientX;
        this.startMouseY = e.clientY;
        this.startLeft = parseInt(node.style.left || 0);
        this.startTop = parseInt(node.style.top || 0);
        node.classList.add('dragging');
    },

    onMouseMove(e) {
        if (!this.isDragging || !this.dragNode) return;
        const dx = e.clientX - this.startMouseX;
        const dy = e.clientY - this.startMouseY;
        const newLeft = this.startLeft + dx;
        const newTop = this.startTop + dy;
        this.dragNode.style.left = newLeft + 'px';
        this.dragNode.style.top = newTop + 'px';
        if (state.selectedSceneId === this.sceneId) {
            const px = document.getElementById('propSceneX');
            const py = document.getElementById('propSceneY');
            if (px) px.value = newLeft;
            if (py) py.value = newTop;
        }
    },

    onMouseUp(e) {
        if (!this.isDragging || !this.dragNode) return;
        const scene = state.scenes.find(s => s.sceneId === this.sceneId);
        if (scene) {
            var canvas = document.getElementById('editorCanvas');
            var cw = canvas ? canvas.clientWidth : 1000;
            var ch = canvas ? canvas.clientHeight : 800;
            const oldX = scene.x;
            const oldY = scene.y;
            scene.x = Math.round((parseInt(this.dragNode.style.left || 0) / cw) * 1000);
            scene.y = Math.round((parseInt(this.dragNode.style.top || 0) / ch) * 800);
            // 自动保存坐标到后端
            if (scene._id) {
                EditorAPI.updateScene(scene._id, { x: scene.x, y: scene.y }).then(result => {
                    if (!result.success) {
                        console.warn('[Drag] 坐标保存失败:', result.message);
                    }
                }).catch(err => {
                    console.error('[Drag] 自动保存坐标失败:', err);
                });
                UndoManager.record(UndoManager.OP_TYPES.SCENE_MOVE, {
                    undo: { sceneId: scene.sceneId, oldX, oldY },
                    redo: { sceneId: scene.sceneId, newX: scene.x, newY: scene.y }
                });
            }
        }
        this.dragNode.classList.remove('dragging');
        this.isDragging = false;
        this.dragNode = null;
        this.sceneId = null;
    }
};

