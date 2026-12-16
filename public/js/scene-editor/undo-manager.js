// =====================================================================
const UndoManager = {
    stack: [],
    redoStack: [],
    maxSize: 50,
    isUndoing: false,

    OP_TYPES: {
        SCENE_CREATE: 'scene_create',
        SCENE_UPDATE: 'scene_update',
        SCENE_DELETE: 'scene_delete',
        SCENE_MOVE: 'scene_move',
        CONNECTION_ADD: 'conn_add',
        CONNECTION_REMOVE: 'conn_remove',
        PROPERTY_CHANGE: 'prop_change',
        BATCH_CHANGE: 'batch_change'
    },

    record(type, data) {
        if (this.isUndoing) return;
        const entry = {
            type,
            timestamp: Date.now(),
            undo: data.undo,
            redo: data.redo
        };
        this.stack.push(entry);
        if (this.stack.length > this.maxSize) {
            this.stack.shift();
        }
        this.redoStack = [];
        this.updateUI();
    },

    async undo() {
        if (this.stack.length === 0) return;
        const entry = this.stack.pop();
        this.isUndoing = true;
        try {
            await this._execute(entry.undo, entry.type);
            this.redoStack.push(entry);
        } catch (e) {
            console.error('[UndoManager] undo failed:', e);
            this.stack.push(entry);
        } finally {
            this.isUndoing = false;
            this.updateUI();
        }
    },

    async redo() {
        if (this.redoStack.length === 0) return;
        const entry = this.redoStack.pop();
        this.isUndoing = true;
        try {
            await this._execute(entry.redo, entry.type);
            this.stack.push(entry);
        } catch (e) {
            console.error('[UndoManager] redo failed:', e);
            this.redoStack.push(entry);
        } finally {
            this.isUndoing = false;
            this.updateUI();
        }
    },

    async _execute(data, type) {
        switch (type) {
            case this.OP_TYPES.SCENE_CREATE:
                if (data.sceneData) {
                    // redo: 重新创建场景
                    const result = await EditorAPI.createScene(state.gameId, data.sceneData);
                    if (result.success && result.data) {
                        state.scenes.push(result.data);
                    }
                } else if (data.sceneId) {
                    // undo: 删除刚创建的场景
                    const scene = state.scenes.find(s => s.sceneId === data.sceneId);
                    if (scene && scene._id) {
                        await EditorAPI.deleteScene(scene._id);
                    }
                    state.scenes = state.scenes.filter(s => s.sceneId !== data.sceneId);
                }
                break;
            case this.OP_TYPES.SCENE_DELETE:
                if (data.sceneData) {
                    // undo: 恢复被删除的场景
                    const result = await EditorAPI.createScene(state.gameId, data.sceneData);
                    if (result.success && result.data) {
                        state.scenes.push(result.data);
                    }
                } else if (data.sceneId) {
                    // redo: 再次删除场景
                    const scene = state.scenes.find(s => s.sceneId === data.sceneId);
                    if (scene && scene._id) {
                        await EditorAPI.deleteScene(scene._id);
                    }
                    state.scenes = state.scenes.filter(s => s.sceneId !== data.sceneId);
                }
                break;
            case this.OP_TYPES.SCENE_UPDATE:
            case this.OP_TYPES.PROPERTY_CHANGE:
                if (data.sceneId && data.oldValues) {
                    // undo: 恢复旧值
                    const scene = state.scenes.find(s => s.sceneId === data.sceneId);
                    if (scene && scene._id) {
                        await EditorAPI.updateScene(scene._id, data.oldValues);
                        Object.assign(scene, data.oldValues);
                    }
                } else if (data.sceneId && data.newValues) {
                    // redo: 应用新值
                    const scene = state.scenes.find(s => s.sceneId === data.sceneId);
                    if (scene && scene._id) {
                        await EditorAPI.updateScene(scene._id, data.newValues);
                        Object.assign(scene, data.newValues);
                    }
                }
                break;
            case this.OP_TYPES.SCENE_MOVE:
                if (data.sceneId && data.oldX != null && data.oldY != null) {
                    // undo: 恢复旧坐标
                    const scene = state.scenes.find(s => s.sceneId === data.sceneId);
                    if (scene && scene._id) {
                        await EditorAPI.updateScene(scene._id, { x: data.oldX, y: data.oldY });
                        scene.x = data.oldX;
                        scene.y = data.oldY;
                    }
                } else if (data.sceneId && data.newX != null && data.newY != null) {
                    // redo: 应用新坐标
                    const scene = state.scenes.find(s => s.sceneId === data.sceneId);
                    if (scene && scene._id) {
                        await EditorAPI.updateScene(scene._id, { x: data.newX, y: data.newY });
                        scene.x = data.newX;
                        scene.y = data.newY;
                    }
                }
                break;
            case this.OP_TYPES.BATCH_CHANGE:
                if (data.changes) {
                    for (const [sceneId, values] of Object.entries(data.changes)) {
                        const scene = state.scenes.find(s => s.sceneId === sceneId);
                        if (scene && scene._id) {
                            await EditorAPI.updateScene(scene._id, values);
                            Object.assign(scene, values);
                        }
                    }
                }
                break;
        }
        await editor.loadScenes();
        editor.refreshAll();
    },

    updateUI() {
        const undoBtn = document.getElementById('undoBtn');
        const redoBtn = document.getElementById('redoBtn');
        if (undoBtn) undoBtn.disabled = this.stack.length === 0;
        if (redoBtn) redoBtn.disabled = this.redoStack.length === 0;
    }
};

