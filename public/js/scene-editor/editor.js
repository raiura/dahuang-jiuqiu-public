// =====================================================================
const editor = {
    async init() {
        try {
            state.gameId = await resolveAndCacheGameId();
            ModalModule.init();
            DragModule.init();
            ConnectionModule.init();
            WaypointModule.init();
            HexagramEditor.init();
            FissionModal.init();
            if (!state.gameId) {
                document.getElementById('editorCanvas').innerHTML = '<div class="empty-hint">请从设置页面进入，或通过 URL 参数 ?gameId=xxx 指定游戏</div>';
                return;
            }
            await this.loadScenes();
            this.refreshAll();
            // 键盘快捷键
            document.addEventListener('keydown', (e) => {
                if (e.ctrlKey && e.key === 'z') {
                    e.preventDefault();
                    UndoManager.undo();
                }
                if (e.ctrlKey && e.key === 'y') {
                    e.preventDefault();
                    UndoManager.redo();
                }
            });
        } catch (err) {
            console.error('[Editor] init 失败:', err);
            Toast.show('初始化失败：' + (err.message || '未知错误'), 'error');
        }
    },

    async loadScenes() {
        try {
            const [result, authorResult] = await Promise.all([
                EditorAPI.getScenes(state.gameId),
                EditorAPI.getAuthorScenes(state.gameId)
            ]);
            if (result.success) {
                state.scenes = result.data || [];
                if (authorResult?.success && Array.isArray(authorResult.data)) {
                    const authorBySceneId = new Map(authorResult.data.map(scene => [scene.sceneId, scene]));
                    state.scenes.forEach(scene => {
                        const author = authorBySceneId.get(scene.sceneId);
                        if (author && Object.prototype.hasOwnProperty.call(author, 'realmDesign')) {
                            scene.realmDesign = author.realmDesign;
                        }
                    });
                }
                state.scenes.forEach((s, i) => {
                    if (typeof s.x !== 'number' || typeof s.y !== 'number') {
                        s.x = 100 + (i % 5) * 180;
                        s.y = 100 + Math.floor(i / 5) * 160;
                    }
                    // P2-3: 迁移旧折点像素坐标为归一化坐标
                    WaypointCoord.migrateWaypoints(s);
                });
            } else {
                state.scenes = [];
            }
        } catch (err) {
            console.error('[Editor] 加载场景失败', err);
            state.scenes = [];
        }
    },

    refreshAll() {
        Breadcrumb.render();
        TreeRenderer.render();
        CanvasRenderer.render();
        this.updateCanvasBackground();
    },

    goToRoot() {
        state.currentPath = [];
        state.selectedSceneId = null;
        PropsRenderer.clear();
        this.refreshAll();
    },

    goToPath(sceneId) {
        // GW-013 C+：currentPath 语义改为「祖先 sceneId 全路径数组」（沿 parentRef 链回溯），
        // 不再切 sceneId 路径段（移动后 sceneId 不反映当前层级）
        state.currentPath = SceneRenderer.buildAncestorChain(state.scenes, sceneId);
        state.selectedSceneId = null;
        PropsRenderer.clear();
        this.refreshAll();
    },

    // 当前浏览层级的父场景 sceneId（''=根层）
    getCurrentParentId() {
        return state.currentPath.length ? state.currentPath[state.currentPath.length - 1] : '';
    },

    goBack() {
        if (state.currentPath.length > 0) {
            state.currentPath = state.currentPath.slice(0, -1);
            state.selectedSceneId = null;
            PropsRenderer.clear();
            this.refreshAll();
        } else {
            let returnUrl = `settings.html?page=time-space&tab=scenes`;
            if (state.gameId) {
                returnUrl += `&id=${state.gameId}`;
            }
            window.location.href = returnUrl;
        }
    },

    selectScene(sceneId) {
        state.selectedSceneId = sceneId;
        state.selectedSceneIds.clear();
        state.selectedSceneIds.add(sceneId);
        CanvasRenderer.render();
        TreeRenderer.render();
        PropsRenderer.render(sceneId);
    },

    refreshSelection() {
        CanvasRenderer.render();
        TreeRenderer.render();
        if (state.selectedSceneIds.size === 1) {
            PropsRenderer.render(state.selectedSceneId);
        } else if (state.selectedSceneIds.size > 1) {
            PropsRenderer.renderBatch(Array.from(state.selectedSceneIds));
        } else {
            PropsRenderer.clear();
        }
    },

    onLayerItemClick(sceneId, event) {
        if (event && (event.ctrlKey || event.metaKey)) {
            // Ctrl+点击 = 切换多选状态
            if (state.selectedSceneIds.has(sceneId)) {
                state.selectedSceneIds.delete(sceneId);
            } else {
                state.selectedSceneIds.add(sceneId);
            }
            if (state.selectedSceneIds.size === 1) {
                state.selectedSceneId = Array.from(state.selectedSceneIds)[0];
            }
            editor.refreshSelection();
            return;
        }
        // 普通点击 = 单选
        const scene = state.scenes.find(s => s.sceneId === sceneId);
        if (!scene) return;
        this.selectScene(sceneId);
    },

    async saveLayout() {
        const updates = state.scenes.filter(s => s._id && (typeof s.x === 'number' || typeof s.y === 'number'));
        if (!updates.length) {
            Toast.show('没有需要保存的布局', 'info');
            return;
        }
        try {
            await Promise.all(updates.map(s =>
                EditorAPI.updateScene(s._id, { x: s.x, y: s.y })
            ));
            Toast.show('布局已保存 (' + updates.length + ' 个场景)', 'success');
        } catch (err) {
            console.error('[Editor] 保存布局失败:', err);
            Toast.show('保存布局失败', 'error');
        }
    },

    updateCanvasBackground() {
        const canvas = document.getElementById('editorCanvas');
        const parentPath = editor.getCurrentParentId();
        const parentScene = parentPath ? state.scenes.find(s => s.sceneId === parentPath) : null;
        const bgUrl = parentScene?.backgroundCG?.levelView || '';
        if (bgUrl) {
            canvas.style.backgroundImage = `
                linear-gradient(rgba(255, 255, 255, 0.03) 1px, transparent 1px),
                linear-gradient(90deg, rgba(255, 255, 255, 0.03) 1px, transparent 1px),
                url("${bgUrl.replace(/"/g, '\\"')}")
            `;
            canvas.style.backgroundSize = '20px 20px, 20px 20px, cover';
            canvas.style.backgroundPosition = 'center, center, center';
        } else {
            canvas.style.backgroundImage = `
                linear-gradient(rgba(255, 255, 255, 0.03) 1px, transparent 1px),
                linear-gradient(90deg, rgba(255, 255, 255, 0.03) 1px, transparent 1px)
            `;
            canvas.style.backgroundSize = '20px 20px';
            canvas.style.backgroundPosition = 'center';
        }
    },

    preview() {
        window.open(`/map-window.html?gameId=${state.gameId}`, '_blank');
    },

    toggleSidebar() {
        const sidebar = document.getElementById('editorSidebar');
        const toggleBtn = document.getElementById('sidebarToggleBtn');
        if (!sidebar) return;
        const isHidden = sidebar.classList.contains('hidden');
        if (isHidden) {
            sidebar.classList.remove('hidden');
            if (toggleBtn) toggleBtn.classList.remove('visible');
        } else {
            sidebar.classList.add('hidden');
            if (toggleBtn) toggleBtn.classList.add('visible');
        }
    },

    toggleProperties() {
        const panel = document.getElementById('propertiesPanel');
        const toggleBtn = document.getElementById('propertiesToggleBtn');
        if (!panel) return;
        const isHidden = panel.classList.contains('hidden');
        if (isHidden) {
            panel.classList.remove('hidden');
            if (toggleBtn) toggleBtn.classList.remove('visible');
        } else {
            panel.classList.add('hidden');
            if (toggleBtn) toggleBtn.classList.add('visible');
        }
    },

    async initSampleData() {
        if (!state.gameId) {
            Toast.show('未指定游戏ID，无法创建示例数据', 'error');
            return;
        }
        if (!confirm('确定创建示例场景数据吗？\n\n（已存在的场景会自动跳过，不会重复创建）')) return;

        // 先加载已有数据，避免重复创建
        if (!state.scenes.length) {
            await this.loadScenes();
        }
        var existingIds = {};
        state.scenes.forEach(function(s) { existingIds[s.sceneId] = true; });

        var samples = [
            { sceneId: 'dahuang', sceneName: '大荒世界', x: 400, y: 300, hourlyAtmosphere: { default: '广阔的大荒世界' }, accessMode: 'open' },
            { sceneId: 'dahuang/jiuqiu', sceneName: '九丘', x: 350, y: 200, hourlyAtmosphere: { default: '九丘大世界' }, accessMode: 'open' },
            { sceneId: 'dahuang/jiuqiu/qingqiu', sceneName: '青丘', x: 200, y: 200, hourlyAtmosphere: { default: '桃花纷飞，狐火点点' }, accessMode: 'open' },
            { sceneId: 'dahuang/jiuqiu/qingqiu/luoxing', sceneName: '落星剑宗', x: 150, y: 150, hourlyAtmosphere: { default: '剑气纵横' }, accessMode: 'open' },
            { sceneId: 'dahuang/jiuqiu/qingqiu/luoxing/shanmen', sceneName: '山门', x: 100, y: 100, hourlyAtmosphere: { default: '守卫森严' }, accessMode: 'open' },
            { sceneId: 'dahuang/jiuqiu/qingqiu/luoxing/dian', sceneName: '主殿', x: 250, y: 100, hourlyAtmosphere: { default: '庄严宏伟' }, accessMode: 'soft' },
            { sceneId: 'dahuang/jiuqiu/qingqiu/luoxing/fangshi', sceneName: '坊市', x: 400, y: 100, hourlyAtmosphere: { default: '热闹非凡' }, accessMode: 'open' },
            { sceneId: 'dahuang/jiuqiu/qingqiu/tianyin', sceneName: '天音阁', x: 550, y: 200, hourlyAtmosphere: { default: '梵音阵阵' }, accessMode: 'open' },
            { sceneId: 'dahuang/jiuqiu/xuanqiu', sceneName: '玄丘', x: 500, y: 150, hourlyAtmosphere: { default: '阴风阵阵' }, accessMode: 'open' },
            { sceneId: 'dahuang/jiuqiu/xuanqiu/xuanming', sceneName: '玄冥宗', x: 450, y: 100, hourlyAtmosphere: { default: '魔气弥漫' }, accessMode: 'open' },
            { sceneId: 'dahuang/jiuqiu/youqiu', sceneName: '幽丘', x: 200, y: 400, hourlyAtmosphere: { default: '雾气弥漫' }, accessMode: 'open' },
            { sceneId: 'dahuang/jiuqiu/donghai', sceneName: '东海', x: 650, y: 300, hourlyAtmosphere: { default: '波涛万顷' }, accessMode: 'open' }
        ];
        var created = 0, skipped = 0;
        for (var i = 0; i < samples.length; i++) {
            var s = samples[i];
            if (existingIds[s.sceneId]) {
                skipped++;
                continue;
            }
            try {
                var r = await EditorAPI.createScene(state.gameId, s);
                if (r.success) {
                    created++;
                    existingIds[s.sceneId] = true;
                } else if (r.message && r.message.indexOf('已存在') >= 0) {
                    skipped++;
                }
            } catch (e) {
                console.warn('创建场景失败:', s.sceneId, e.message || e);
            }
        }
        var msg = created > 0 ? '已创建 ' + created + ' 个场景' : '没有场景需要创建';
        if (skipped > 0) msg += '，跳过 ' + skipped + ' 个已存在的场景';
        Toast.show(msg, 'success');
        await this.loadScenes();
        this.refreshAll();
    }
};

// =====================================================================
// 导出到全局
// =====================================================================
window.editor = editor;
window.__sceneEditorState = state;

// =====================================================================
// 启动初始化
// =====================================================================
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => editor.init());
} else {
    editor.init();
}
