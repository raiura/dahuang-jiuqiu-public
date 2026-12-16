// =====================================================================
const TreeRenderer = {
    render() {
        const tree = document.getElementById('layerTree');
        if (!state.scenes.length) {
            tree.innerHTML = '<div style="color: #666; text-align: center; padding: 20px 0;">暂无场景<br><span style="font-size:11px">点击上方"初始化示例数据"</span></div>';
            return;
        }

        const treeHtml = this.buildTreeHtml();
        tree.innerHTML = treeHtml;
    },

    buildTreeHtml() {
        const opts = { includeDeprecated: state.showDeprecated };
        const rootScenes = SceneRenderer.getChildren(state.scenes, null, opts);
        let html = '';
        rootScenes.forEach(scene => {
            html += this.buildTreeNodeHtml(scene, 0);
        });
        return html;
    },

    buildTreeNodeHtml(scene, level) {
        const children = SceneRenderer.getChildren(state.scenes, scene.sceneId, { includeDeprecated: state.showDeprecated });
        const hasChildren = children.length > 0;
        const isSelected = state.selectedSceneIds.has(scene.sceneId);
        const isMulti = isSelected && state.selectedSceneIds.size > 1;
        const indent = level * 20 + 8;
        const icon = SceneRenderer.getNodeIcon(scene, hasChildren);

        const yaoLabel = scene.parentYao !== null && scene.parentYao !== undefined
            ? ['初','二','三','四','五','上'][scene.parentYao] + '爻'
            : '';
        const yaoBadge = yaoLabel
            ? `<span class="layer-node-yao-mark" title="由父级${yaoLabel}裂变">${yaoLabel}</span>`
            : '';
        const deprecatedBadge = scene.deprecated
            ? `<span style="color:#e94560;font-size:10px;" title="已废弃（不删除，默认隐藏）">🚫废弃</span>`
            : '';

        let html = `
            <div class="layer-item ${isSelected ? 'active' : ''} ${isMulti ? 'multi-selected' : ''}"
                 style="padding-left: ${indent}px;${scene.deprecated ? 'opacity:0.45;' : ''}"
                 onclick="editor.onLayerItemClick('${scene.sceneId}', event)"
                 data-scene-id="${scene.sceneId}">
                <span class="item-icon">${icon}</span>
                <span class="item-name">${(scene.sceneName || scene.sceneId).replace(/[<>"'&]/g, c => ({'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','&':'&amp;'}[c]))}</span>
                ${deprecatedBadge}
                ${yaoBadge}
                ${hasChildren ? `<span class="item-count">${children.length}</span>` : ''}
            </div>
        `;

        if (hasChildren) {
            children.forEach(child => {
                html += this.buildTreeNodeHtml(child, level + 1);
            });
        }

        return html;
    }
};

