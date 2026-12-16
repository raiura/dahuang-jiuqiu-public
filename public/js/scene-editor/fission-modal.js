// =====================================================================
const FissionModal = {
    overlay: null,
    parentScene: null,
    selectedYao: null,

    init() {
        this.overlay = document.getElementById('fissionModal');
        if (!this.overlay) {
            this._createDOM();
        }
    },

    _createDOM() {
        const div = document.createElement('div');
        div.id = 'fissionModal';
        div.className = 'modal-overlay';
        div.innerHTML = `
            <div class="modal-content fission-modal">
                <div class="modal-header">
                    <h3>☯ 卦象裂变：<span id="fissionParentName"></span></h3>
                    <button class="modal-close" onclick="FissionModal.close()">×</button>
                </div>
                <div class="modal-body">
                    <div class="fission-parent-info">
                        <div class="fission-hexagram" id="fissionParentHex"></div>
                    </div>
                    <div class="fission-yao-section">
                        <label>选择展开的父爻（六观之一）</label>
                        <div class="fission-yao-grid" id="fissionYaoGrid"></div>
                        <div class="fission-yao-detail" id="fissionYaoDetail"></div>
                    </div>
                    <div class="fission-form-section">
                        <div class="form-row">
                            <label>场景 ID *</label>
                            <input type="text" id="fissionSceneId" placeholder="如：dahuang/beihan">
                        </div>
                        <div class="form-row">
                            <label>场景名称 *</label>
                            <input type="text" id="fissionSceneName" placeholder="如：北寒落星丘">
                        </div>
                        <div class="form-row">
                            <label>方位 *</label>
                            <select id="fissionBearing">
                                <option value="">选择方位...</option>
                                <option value="北">北 · 坎☵（水）</option>
                                <option value="南">南 · 离☲（火）</option>
                                <option value="东">东 · 震☳（雷）</option>
                                <option value="西">西 · 兑☱（泽）</option>
                                <option value="东北">东北 · 艮☶（山）</option>
                                <option value="东南">东南 · 巽☴（风）</option>
                                <option value="西南">西南 · 坤☷（地）</option>
                                <option value="西北">西北 · 乾☰（天）</option>
                            </select>
                        </div>
                        <div class="form-row">
                            <label>功能描述</label>
                            <textarea id="fissionFunction" rows="2" placeholder="寒极北域，剑修苦寒之地..."></textarea>
                        </div>
                    </div>
                    <div class="fission-options">
                        <label><input type="checkbox" id="fissionDeriveViews" checked> 根据父爻描述自动裂变子场景六观</label>
                        <label><input type="checkbox" id="fissionDeriveHexagram" checked> 根据方位和功能自动推导子卦</label>
                    </div>
                    <div class="fission-cutoff">
                        <label><input type="checkbox" id="fissionIsCutoff"> 将此场景设为终止层（不再向下裂变）</label>
                    </div>
                    <div class="fission-preview" id="fissionPreview" style="display:none;">
                        <h4>📋 裂变预览</h4>
                        <div class="preview-hexagram" id="previewHexagram"></div>
                        <div class="preview-views" id="previewViews"></div>
                    </div>
                </div>
                <div class="modal-footer">
                    <button class="btn-secondary" onclick="FissionModal.close()">取消</button>
                    <button class="btn-secondary" onclick="FissionModal.preview()">预览</button>
                    <button class="btn-primary" onclick="FissionModal.execute()">⚡ 裂变生成</button>
                </div>
            </div>
        `;
        document.body.appendChild(div);
        this.overlay = div;
    },

    open(parentSceneId) {
        this.init();
        const parent = state.scenes.find(s => s.sceneId === parentSceneId);
        if (!parent) return;
        if (parent.isCutoff) {
            Toast.show('此场景已设为终止层，不可裂变', 'error');
            return;
        }

        this.parentScene = parent;
        this.selectedYao = null;

        document.getElementById('fissionParentName').textContent = parent.sceneName;
        const hex = parent.hexagram || {};
        document.getElementById('fissionParentHex').innerHTML = `
            <span class="hex-symbol">${hex.symbol || ''}</span>
            <span class="hex-name">${hex.name || '未命名'} · 先天数 ${hex.primordialNumber || 0}</span>
        `;

        const grid = document.getElementById('fissionYaoGrid');
        const dimensions = ['地底','地表','人境','天际','灵脉','虚空'];
        const yaoNames = ['初爻','二爻','三爻','四爻','五爻','上爻'];
        
        grid.innerHTML = [0,1,2,3,4,5].map(i => {
            const view = parent.sixViews?.[i];
            const hasChild = state.scenes.some(s => SceneRenderer.getEffectiveParent(s) === parent.sceneId && s.parentYao === i);
            const desc = view?.description?.substring(0, 12) + (view?.description?.length > 12 ? '...' : '') || '（未填写）';
            return `
                <div class="fission-yao-card ${hasChild ? 'has-child' : ''} ${this.selectedYao === i ? 'selected' : ''}" 
                     data-yao="${i}" onclick="FissionModal.selectYao(${i})">
                    <div class="yao-card-name">${yaoNames[i]}</div>
                    <div class="yao-card-dim">${dimensions[i]}</div>
                    <div class="yao-card-desc">${desc}</div>
                    ${hasChild ? '<span class="yao-card-badge">已展开</span>' : ''}
                </div>
            `;
        }).join('');

        document.getElementById('fissionSceneId').value = parent.sceneId + '/';
        document.getElementById('fissionSceneName').value = '';
        document.getElementById('fissionBearing').value = '';
        document.getElementById('fissionFunction').value = '';
        document.getElementById('fissionPreview').style.display = 'none';

        this.overlay.classList.add('active');
    },

    selectYao(index) {
        this.selectedYao = index;
        document.querySelectorAll('.fission-yao-card').forEach((card, i) => {
            card.classList.toggle('selected', i === index);
        });
        const view = this.parentScene.sixViews?.[index];
        document.getElementById('fissionYaoDetail').textContent = view?.description || '（此爻暂无描述）';
    },

    async preview() {
        if (this.selectedYao === null) {
            Toast.show('请先选择父爻', 'error');
            return;
        }
        const data = this._collectFormData();
        if (!data) return;

        try {
            const res = await EditorAPI.fissionPreview(this.parentScene._id, data);
            if (res.success) {
                document.getElementById('fissionPreview').style.display = 'block';
                const hex = res.data.hexagram || {};
                document.getElementById('previewHexagram').innerHTML = `
                    <span class="hex-symbol">${hex.symbol || ''}</span>
                    <span class="hex-name">${hex.name || '未命名'} · 先天数 ${hex.primordialNumber || 0}</span>
                `;
                const views = res.data.sixViews || [];
                document.getElementById('previewViews').innerHTML = views.map(v => 
                    `<div class="preview-view-item"><strong>${v.dimension}</strong>：${v.description}</div>`
                ).join('') || '<div class="preview-empty">六观推导未启用或失败</div>';
            } else {
                Toast.show(res.message || '预览失败', 'error');
            }
        } catch (e) {
            Toast.show('预览失败：' + e.message, 'error');
        }
    },

    async execute() {
        if (this.selectedYao === null) {
            Toast.show('请先选择父爻', 'error');
            return;
        }
        const data = this._collectFormData();
        if (!data) return;

        try {
            const res = await EditorAPI.fission(this.parentScene._id, data);
            if (res.success) {
                Toast.show('裂变成功：' + res.data.sceneName, 'success');
                await editor.loadScenes();
                editor.refreshAll();
                editor.selectScene(res.data.sceneId);
                this.close();
            } else {
                Toast.show(res.message || '裂变失败', 'error');
            }
        } catch (e) {
            Toast.show('裂变失败：' + e.message, 'error');
        }
    },

    _collectFormData() {
        const sceneId = document.getElementById('fissionSceneId').value.trim();
        const sceneName = document.getElementById('fissionSceneName').value.trim();
        const bearing = document.getElementById('fissionBearing').value;

        if (!sceneId || !sceneName || !bearing) {
            Toast.show('场景ID、名称和方位为必填项', 'error');
            return null;
        }

        return {
            parentYao: this.selectedYao,
            sceneId,
            sceneName,
            bearing,
            functionDesc: document.getElementById('fissionFunction').value.trim(),
            deriveHexagram: document.getElementById('fissionDeriveHexagram').checked,
            deriveViews: document.getElementById('fissionDeriveViews').checked,
            isCutoff: document.getElementById('fissionIsCutoff').checked || null
        };
    },

    close() {
        if (this.overlay) this.overlay.classList.remove('active');
        this.parentScene = null;
        this.selectedYao = null;
    }
};

