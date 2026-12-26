// =====================================================================
const PropsRenderer = {
    clear() {
        document.getElementById('propertiesPanel').innerHTML = `
            <button class="sidebar-close-btn" onclick="editor.toggleProperties()" title="关闭属性面板" style="position:absolute;top:8px;right:8px;background:rgba(255,255,255,0.1);border:1px solid rgba(255,255,255,0.2);color:#a0a0c0;font-size:14px;cursor:pointer;padding:4px 10px;border-radius:4px;transition:background 0.2s;z-index:10;">✕</button>
            <div class="properties-placeholder">
                <div class="icon">📋</div>
                <div>选择一个场景</div>
                <div class="hint">点击节点编辑其属性</div>
            </div>`;
    },

    render(sceneId) {
        const scene = state.scenes.find(s => s.sceneId === sceneId);
        if (!scene) return;
        this._ensureFactions();

        const childCount = SceneRenderer.getChildren(state.scenes, scene.sceneId).length;
        const groupStates = this._loadGroupStates();

        document.getElementById('propertiesPanel').innerHTML = `
            <button class="sidebar-close-btn" onclick="editor.toggleProperties()" title="关闭属性面板" style="position:absolute;top:8px;right:8px;background:rgba(255,255,255,0.1);border:1px solid rgba(255,255,255,0.2);color:#a0a0c0;font-size:14px;cursor:pointer;padding:4px 10px;border-radius:4px;transition:background 0.2s;z-index:10;">✕</button>
            <div class="properties-panel">
                <h3>${(scene.sceneName || scene.sceneId).replace(/[<>"'&]/g, c => ({'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','&':'&amp;'}[c]))}${scene.deprecated ? ' <span style="color:#e94560;font-size:12px;" title="废弃场景：不删除，仅标记；历史引用保持有效">🚫 已废弃</span>' : ''}</h3>
                
                ${childCount > 0 ? `
                    <div style="margin-bottom:12px;">
                        <button class="btn btn-primary" style="width:100%;" onclick="editor.goToPath('${scene.sceneId.replace(/'/g,"\\'")}')">
                            🔽 进入此场景 (${childCount} 个子场景)
                        </button>
                    </div>
                ` : ''}
                
                ${this._renderGroup('basic', '📋 基础信息', groupStates.basic, `
                    <div class="form-group">
                        <label class="form-label">场景路径</label>
                        <input type="text" class="form-input" value="${scene.sceneId}" readonly>
                    </div>
                    <div class="form-group">
                        <label class="form-label">场景名称</label>
                        <input type="text" class="form-input" value="${scene.sceneName || ''}" id="propSceneName">
                    </div>
                    <div class="form-group">
                        <label class="form-label">坐标</label>
                        <div class="coord-row">
                            <input type="number" class="form-input" value="${scene.x || 0}" id="propSceneX">
                            <span style="color:#666;">,</span>
                            <input type="number" class="form-input" value="${scene.y || 0}" id="propSceneY">
                        </div>
                    </div>
                    <div class="form-group">
                        <!-- ★★TD-20261013-SCENEDESC-UI（P-1 补口）：场景**主描述** —— 此前**无框**（面板只有
                             「默认氛围」与「历史氛围」），而它一直在对 AI 说话（导演侧「场景描述：」段）。
                             负责人 2026-10-13 批「先做乙」⇒ 补口（位次：氛围之前——「是什么」先于「此刻如何」）。 -->
                        <label class="form-label">场景描述</label>
                        <textarea class="form-textarea" id="propSceneDescription" rows="3" placeholder="这地方是什么——给 AI 的客观主描述">${scene.description || ''}</textarea>
                        <div style="font-size:11px;color:var(--text-secondary);margin-top:4px;">★进<b>导演侧</b>「场景描述：」段 · ★<b>演员侧不含它</b>（演员链只有【场景】名+氛围+天气）</div>
                    </div>
                    <div class="form-group">
                        <label class="form-label">默认氛围</label>
                        <textarea class="form-textarea" id="propSceneAtmosphere" rows="2">${scene.hourlyAtmosphere?.default || ''}</textarea>
                    </div>
                    <div class="form-group">
                        <label class="form-label">历史氛围</label>
                        <textarea class="form-textarea" id="propHistoricalAura" rows="2">${scene.historicalAura?.description || ''}</textarea>
                        <div style="font-size:11px;color:var(--text-secondary);margin-top:4px;">场景在岁月中沉淀下的深层气息，会影响对话 Prompt</div>
                    </div>
                    <div class="form-group">
                        <label class="form-label">准入模式</label>
                        <select class="form-input" id="propSceneAccess">
                            <option value="open" ${scene.accessMode === 'open' ? 'selected' : ''}>开放</option>
                            <option value="soft" ${scene.accessMode === 'soft' ? 'selected' : ''}>软限制</option>
                            <option value="hard" ${scene.accessMode === 'hard' ? 'selected' : ''}>硬限制</option>
                        </select>
                    </div>
                    <!-- isStartScene 标记建议的默认出生点 -->
                    <div class="form-group" style="display:flex;align-items:center;gap:8px;">
                        <input type="checkbox" id="propIsStartScene" ${scene.isStartScene ? 'checked' : ''} style="width:auto;">
                        <label for="propIsStartScene" style="cursor:pointer;margin:0;">
                            🚪 建议作为默认出生点
                        </label>
                    </div>
                    <!-- ★F-7 零消耗层开关（雷 2026-10-02 定音：手动指定·默认关） -->
                    <div class="form-group" style="display:flex;align-items:center;gap:8px;">
                        <input type="checkbox" id="propFreeMovement" ${scene.freeMovement ? 'checked' : ''} style="width:auto;">
                        <label for="propFreeMovement" style="cursor:pointer;margin:0;" title="勾选后：从此场景出发到同镇（同 parentSettlement）邻居的移动免耗辰（0 辰）。影响 getPath/getMoveTimeCost 计算——默认关以保守防 NPC 日程/来访决策异常。">
                            🚶 零消耗层（层内移动免耗辰）
                        </label>
                    </div>
                    <div class="form-group">
                        <label class="form-label">归属势力</label>
                        <select class="form-input" id="propFactionOwner" onchange="PropsRenderer.switchOwner('${scene.sceneId.replace(/'/g,"\\'")}', this.value)">
                            <option value="" ${scene.factionOwnershipCache ? '' : 'selected'}>无主之地</option>
                            ${(this._factionList || []).map(f => {
                                const isOwner = scene.factionOwnershipCache && String(scene.factionOwnershipCache.factionId) === String(f._id);
                                const isRootScene = (f.territory && f.territory.root) === scene.sceneId || (f.headquarters || '') === scene.sceneId;
                                return `<option value="${f._id}" ${isOwner ? 'selected' : ''} ${isRootScene && !isOwner ? 'disabled' : ''}>${(f.name || '').replace(/[<>"'&]/g, c => ({'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','&':'&amp;'}[c]))}</option>`;
                            }).join('')}
                        </select>
                        <div style="font-size:11px;color:var(--text-secondary);margin-top:4px;">切换即时生效（写口 PUT /api/factions territory，缓存随后自愈翻转）；总坛场景归属由势力总部（headquarters）管理，此处不可改</div>
                    </div>
                    <div class="form-group">
                        <label class="form-label">场景标签</label>
                        <div class="prop-tags" id="propSceneTags">
                            ${['trading','quest','rest','cultivation','access_control','info','social'].map(tag => `
                                <label class="prop-tag-checkbox" title="${this._tagTooltip(tag)}">
                                    <input type="checkbox" value="${tag}" ${(scene.sceneTags || []).includes(tag) ? 'checked' : ''}>
                                    <span>${this._tagLabel(tag)}</span>
                                </label>
                            `).join('')}
                        </div>
                    </div>
                `)}
                
                ${this._renderGroup('visual', '🎨 视觉配置', groupStates.visual, `
                    <div class="form-group">
                        <label class="form-label">层级视图背景图</label>
                        <div style="display:flex;gap:8px;align-items:center;">
                            <input type="text" class="form-input" id="propLevelView" value="${scene.backgroundCG?.levelView || ''}" readonly style="flex:1;">
                            <button class="btn btn-sm btn-secondary" onclick="PropsRenderer.pickLevelView()" title="从图库选择">🖼️</button>
                            <button class="btn btn-sm btn-danger level-view-clear" onclick="PropsRenderer.clearLevelView()" title="清除" style="display:${scene.backgroundCG?.levelView ? 'inline-block' : 'none'};">✕</button>
                        </div>
                        ${scene.backgroundCG?.levelView ? `
                            <div class="level-view-preview" style="margin-top:8px;">
                                <img src="${(scene.backgroundCG.levelView).replace(/"/g, '&quot;')}" style="max-width:100%;max-height:100px;border-radius:6px;border:1px solid var(--border);" onerror="this.style.display='none'">
                            </div>
                        ` : ''}
                    </div>
                    <div class="form-group">
                        <label class="form-label">自定义图标</label>
                        <div style="display:flex;gap:8px;align-items:center;">
                            <input type="text" class="form-input" id="propCustomIconUrl" value="${scene.customIconUrl || ''}" placeholder="输入图片 URL 或从图库选择" style="flex:1;">
                            <button class="btn btn-sm btn-secondary" onclick="PropsRenderer.pickCustomIcon()" title="从图库选择">🖼️</button>
                            <button class="btn btn-sm btn-danger custom-icon-clear" onclick="PropsRenderer.clearCustomIcon()" title="清除" style="display:${scene.customIconUrl ? 'inline-block' : 'none'};">✕</button>
                        </div>
                        ${scene.customIconUrl ? `
                            <div class="custom-icon-preview" style="margin-top:8px;display:flex;align-items:center;gap:8px;">
                                <img src="${(scene.customIconUrl).replace(/"/g, '&quot;')}" style="width:48px;height:48px;border-radius:8px;border:1px solid var(--border);object-fit:cover;" onerror="this.style.display='none'">
                                <span style="font-size:12px;color:var(--text-secondary);">预览（地图节点显示效果）</span>
                            </div>
                        ` : ''}
                    </div>
                    <div class="form-group">
                        <label class="form-label">图标缩放 <span id="iconScaleValue" style="color:var(--accent);font-weight:600;">${scene.iconScale || 1}</span>x</label>
                        <input type="range" class="form-input" id="propIconScale" min="0.5" max="2" step="0.1" value="${scene.iconScale || 1}" style="width:100%;" oninput="document.getElementById('iconScaleValue').textContent=this.value">
                        <div style="font-size:11px;color:var(--text-secondary);margin-top:4px;">调整节点在地图上的显示大小（覆盖默认层级尺寸）</div>
                    </div>
                `)}
                
                ${this._renderGroup('topology', '🔗 空间拓扑', groupStates.topology, `
                    <div class="form-group">
                        <label class="form-label">父场景（parentRef）</label>
                        <input type="text" class="form-input" value="${scene.parentRef ?? scene.parentPath ?? ''}" readonly style="font-family:monospace;">
                        <div style="font-size:11px;color:var(--text-secondary);margin-top:4px;">层级由 parentRef 承载（GW-013 C+）；移动请用「📦 移动到…」按钮；parentPath/depth 为派生缓存</div>
                        <button class="btn" style="margin-top:6px;width:100%;" onclick="SceneOps.openMoveModal('${scene.sceneId.replace(/'/g,"\\'")}')">📦 移动到…</button>
                    </div>
                    <div class="form-group">
                        <label class="form-label">普通相邻（只读 · 域树派生）</label>
                        <div id="propDerivedAdjacent" style="font-size:12px;color:#888;">读取中…</div>
                        <div style="font-size:11px;color:#666;margin-top:4px;">由 parentRef/成本派生 0/1；不在旧边编辑，保存也不会写旧边。</div>
                    </div>
                    <div class="form-group">
                        <label class="form-label">例外通道（可编辑）</label>
                        ${this._renderAdjacentExceptions(scene)}
                    </div>
                    ${this._renderAdjacentLegacy(scene)}
                `)}
                
                ${this._renderGroup('hexagram', '☯ 卦象与裂变', groupStates.hexagram, `
                    ${HexagramEditor.renderHTML(scene)}
                `)}

                ${this._renderGroup('realm', '🗝️ 游境设计', groupStates.realm, `
                    ${SceneRealmEditor.renderHTML(scene)}
                `)}

                <!-- ★TD-20261018-SCENEBORN：出生时间**独立成一个 group**（不塞进 basic / hexagram，只挂这一处）——
                     ① 它与卦象是两件事（一个是"名被赋予的时刻"，一个是空间卦象），塞进 hexagram 会让卦象区名实不符；
                     ② 卦象组默认收起，出生时间需要能独立展开；
                     ③ 与 scene-ops.js 的 _readBirthTimeFields() / #sbBirth* 成对（判例 ⑯ 成对纪律）。 -->
                ${this._renderGroup('birth', '☯ 出生时间', groupStates.birth, `
                    ${this._renderBirthTimeFields(scene)}
                `)}
                
                ${this._renderGroup('debug', '🕰️ 数据与调试', groupStates.debug, `
                    <div class="huangji-v2-section" id="huangjiV2Section">
                        <div class="huangji-v2-header" onclick="ChronicleDebug.toggleV2()">
                            <span class="huangji-v2-title">🕰️ 皇极经世书 V2.0</span>
                            <span class="huangji-v2-toggle" id="huangjiV2Toggle">▼</span>
                        </div>
                        <div class="huangji-v2-content" id="huangjiV2Content" style="display: none;">
                            <div class="huangji-v2-tabs">
                                <button class="huangji-v2-tab active" data-tab="stats" onclick="ChronicleDebug.switchV2Tab('stats', '${scene.sceneId.replace(/'/g,"\\'")}')">📊 统计</button>
                                <button class="huangji-v2-tab" data-tab="timeline" onclick="ChronicleDebug.switchV2Tab('timeline', '${scene.sceneId.replace(/'/g,"\\'")}')">📜 时间线</button>
                                <button class="huangji-v2-tab" data-tab="hourly" onclick="ChronicleDebug.switchV2Tab('hourly', '${scene.sceneId.replace(/'/g,"\\'")}')">⏰ 时辰氛围</button>
                            </div>
                            <div id="huangjiV2Stats" class="huangji-v2-panel active"></div>
                            <div id="huangjiV2Timeline" class="huangji-v2-panel" style="display: none;"></div>
                            <div id="huangjiV2Hourly" class="huangji-v2-panel" style="display: none;"></div>
                        </div>
                    </div>
                `)}
                
                <div style="display:flex;gap:8px;margin-top:16px;">
                    <button class="btn btn-primary" onclick="SceneOps.openCreateChildModal('${scene.sceneId.replace(/'/g,"\\'")}')">+ 添加子场景</button>
                    <button class="btn btn-success" onclick="SceneOps.saveFromProps('${(scene._id || scene.sceneId).replace(/'/g,"\\'")}')">💾 保存</button>
                    <button class="btn ${scene.deprecated ? '' : 'btn-danger'}" onclick="SceneOps.toggleDeprecated('${(scene._id || scene.sceneId).replace(/'/g,"\\'")}')" title="废弃不删除：标记后树/画布默认隐藏，历史引用保持有效">${scene.deprecated ? '♻️ 恢复' : '🚫 废弃'}</button>
                    <button class="btn btn-danger" onclick="SceneOps.delete('${(scene._id || scene.sceneId).replace(/'/g,"\\'")}')">🗑️ 删除</button>
                </div>
            </div>
        `;
        this._loadDerivedAdjacent(scene.sceneId);
    },

    // ★P4-α：旧边不再作为普通相邻编辑口；只保留例外通道可编辑，其余折叠只读。
    _adjacentTargetName(scene, sceneId) {
        const t = state.scenes.find(s => s.sceneId === sceneId);
        return t ? (t.sceneName || sceneId) : sceneId;
    },

    _renderAdjacentExceptions(scene) {
        const all = Array.isArray(scene.adjacentScenes) ? scene.adjacentScenes : [];
        const exceptions = all.filter(a => a && (a.lineType === 'dashed' || (Array.isArray(a.waypoints) && a.waypoints.length > 0)));
        if (!exceptions.length) {
            return '<div style="font-size:12px;color:#666;">暂无例外通道（门/密道/传送）；旧边不参与通行，见下方折叠。</div>';
        }
        const esc = s => String(s == null ? '' : s).replace(/[<>'"&]/g, c => ({ '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '&': '&amp;' }[c]));
        return '<div style="display:flex;flex-direction:column;gap:6px;">' + exceptions.map(adj => {
            const lineType = adj.lineType || 'solid';
            const sid = scene.sceneId.replace(/'/g, "\\'");
            const tid = adj.sceneId.replace(/'/g, "\\'");
            return `<div style="display:flex;align-items:center;justify-content:space-between;background:rgba(212,165,116,0.12);padding:6px 10px;border-radius:6px;gap:8px;">
                <span style="font-size:13px;flex:1;">→ ${esc(this._adjacentTargetName(scene, adj.sceneId))}</span>
                <input type="number" class="form-input" style="width:56px;font-size:12px;padding:2px 4px;" min="1" max="360" value="${adj.timeCost || 1}" title="例外通道覆盖价（辰；1-360）" onchange="PropsRenderer.updateTimeCost('${sid}','${tid}',this.value)">
                <select class="form-input" style="width:90px;font-size:12px;padding:2px 4px;" onchange="PropsRenderer.updateLineType('${sid}','${tid}',this.value)">
                    <option value="solid" ${lineType === 'solid' ? 'selected' : ''}>实线</option>
                    <option value="dashed" ${lineType === 'dashed' ? 'selected' : ''}>虚线</option>
                    <option value="glow" ${lineType === 'glow' ? 'selected' : ''}>发光</option>
                    <option value="hidden" ${lineType === 'hidden' ? 'selected' : ''}>隐藏</option>
                </select>
                <button class="btn btn-sm btn-danger" onclick="PropsRenderer.deleteAdjacent('${sid}','${tid}')" title="删除例外通道">✕</button>
            </div>`;
        }).join('') + '</div>';
    },

    _renderAdjacentLegacy(scene) {
        const all = Array.isArray(scene.adjacentScenes) ? scene.adjacentScenes : [];
        const legacy = all.filter(a => a && !(a.lineType === 'dashed' || (Array.isArray(a.waypoints) && a.waypoints.length > 0)));
        if (!legacy.length) return '';
        const esc = s => String(s == null ? '' : s).replace(/[<>'"&]/g, c => ({ '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '&': '&amp;' }[c]));
        return `<details style="margin-top:8px;background:rgba(80,80,100,0.12);border:1px solid rgba(120,120,140,0.2);border-radius:6px;padding:6px 10px;">
            <summary style="cursor:pointer;font-size:12px;color:#a99;outline:none;">旧边（${legacy.length} 条 · legacy 不参与通行，只读）</summary>
            <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;max-height:220px;overflow:auto;">
                ${legacy.map(adj => `<div style="display:flex;justify-content:space-between;font-size:11px;color:#888;padding:2px 0;">
                    <span>→ ${esc(this._adjacentTargetName(scene, adj.sceneId))}</span>
                    <span>timeCost ${adj.timeCost || 1} · ${esc(adj.lineType || 'solid')}</span>
                </div>`).join('')}
            </div>
        </details>`;
    },

    async _loadDerivedAdjacent(sceneId) {
        const host = document.getElementById('propDerivedAdjacent');
        if (!host) return;
        try {
            const r = await EditorAPI.adjacentPlaces(sceneId, 50);
            const d = (r && r.data) || {};
            const items = Array.isArray(d.items) ? d.items : [];
            if (!document.body.contains(host) || state.selectedSceneId !== sceneId) return;
            if (!items.length) {
                host.innerHTML = '<span style="font-size:12px;color:#777;">（无 0/1 相邻；12/360 归可达，不在此列）</span>';
                return;
            }
            const relationLabel = { containment: '包含', 'same-container': '同容器', 'same-domain': '同域' };
            host.innerHTML = '<div style="display:flex;flex-wrap:wrap;gap:4px;">' + items.map(it =>
                `<span title="${it.relation || ''}" style="font-size:11px;padding:2px 7px;border:1px solid rgba(120,160,120,0.35);border-radius:999px;color:#a9c9a9;">${it.sceneName || it.sceneId}<em style="font-style:normal;color:#789;margin-left:5px;">${it.cost}辰·${relationLabel[it.relation] || it.relation || ''}</em></span>`
            ).join('') + '</div>';
        } catch (e) {
            if (document.body.contains(host) && state.selectedSceneId === sceneId) {
                host.innerHTML = '<span style="font-size:11px;color:#a66;">相邻投影读取失败（不影响旧边保存）</span>';
            }
        }
    },

    renderBatch(sceneIds) {
        const selectedScenes = state.scenes.filter(s => sceneIds.includes(s.sceneId));
        if (selectedScenes.length < 2) return;

        document.getElementById('propertiesPanel').innerHTML = `
            <button class="sidebar-close-btn" onclick="editor.toggleProperties()" title="关闭属性面板" style="position:absolute;top:8px;right:8px;background:rgba(255,255,255,0.1);border:1px solid rgba(255,255,255,0.2);color:#a0a0c0;font-size:14px;cursor:pointer;padding:4px 10px;border-radius:4px;transition:background 0.2s;z-index:10;">✕</button>
            <div class="batch-panel">
                <div class="batch-header">
                    <span>已选中 ${selectedScenes.length} 个场景</span>
                    <button class="btn btn-sm btn-secondary" onclick="PropsRenderer.clearSelection()">清空选择</button>
                </div>
                <div class="batch-actions">
                    <div class="batch-row">
                        <label>准入模式</label>
                        <select id="batchAccessMode" class="form-input">
                            <option value="">-- 不修改 --</option>
                            <option value="open">开放</option>
                            <option value="soft">软限制</option>
                            <option value="hard">硬限制</option>
                        </select>
                    </div>
                    <div class="batch-row">
                        <label>场景标签</label>
                        <div class="batch-tags">
                            ${['trading','quest','rest','cultivation','access_control','info','social'].map(tag => `
                                <label class="batch-tag-checkbox" title="${this._tagTooltip(tag)}">
                                    <input type="checkbox" value="${tag}" data-batch-tag>
                                    <span>${this._tagLabel(tag)}</span>
                                </label>
                            `).join('')}
                        </div>
                    </div>
                    <div class="batch-row">
                        <label>终止层</label>
                        <select id="batchIsCutoff" class="form-input">
                            <option value="">-- 不修改 --</option>
                            <option value="true">设为终止层</option>
                            <option value="false">取消终止层</option>
                        </select>
                    </div>
                    <button class="btn btn-primary" onclick="PropsRenderer.applyBatch()">应用批量修改</button>
                </div>
            </div>
        `;
    },

    clearSelection() {
        state.selectedSceneIds.clear();
        state.selectedSceneId = null;
        PropsRenderer.clear();
        editor.refreshAll();
    },

    _tagLabel(tag) {
        const map = {
            trading: '交易', quest: '任务', rest: '休息',
            cultivation: '修炼', access_control: '准入', info: '信息', social: '社交'
        };
        return map[tag] || tag;
    },

    _tagTooltip(tag) {
        const map = {
            trading: '对话中会注入市井烟火、买卖喧嚣的氛围描述',
            quest: '对话中会注入任务线索若隐若现的氛围描述',
            rest: '对话中会注入安逸休憩之所的氛围描述',
            cultivation: '对话中会注入灵气浓郁、适合修行的氛围描述',
            access_control: '对话中会注入禁制森严、出入受限的氛围描述',
            info: '对话中会注入消息灵通、流言纷扰的氛围描述',
            social: '对话中会注入人情往来、势力交错的氛围描述'
        };
        return map[tag] || tag;
    },

    async applyBatch() {
        const accessMode = document.getElementById('batchAccessMode')?.value;
        const isCutoff = document.getElementById('batchIsCutoff')?.value;
        const selectedTags = Array.from(document.querySelectorAll('[data-batch-tag]:checked')).map(cb => cb.value);

        const selectedScenes = state.scenes.filter(s => state.selectedSceneIds.has(s.sceneId));
        const updates = [];
        const oldValuesMap = {};
        const newValuesMap = {};

        for (const scene of selectedScenes) {
            const updateData = {};
            const oldData = {};
            const newData = {};

            if (accessMode) {
                updateData.accessMode = accessMode;
                oldData.accessMode = scene.accessMode;
                newData.accessMode = accessMode;
            }
            if (isCutoff !== '') {
                updateData.isCutoff = isCutoff === 'true';
                oldData.isCutoff = scene.isCutoff;
                newData.isCutoff = isCutoff === 'true';
            }
            if (selectedTags.length > 0) {
                updateData.sceneTags = selectedTags;
                oldData.sceneTags = scene.sceneTags;
                newData.sceneTags = selectedTags;
            }

            if (Object.keys(updateData).length > 0) {
                updates.push(EditorAPI.updateScene(scene._id, updateData));
                oldValuesMap[scene.sceneId] = oldData;
                newValuesMap[scene.sceneId] = newData;
            }
        }

        if (updates.length === 0) {
            Toast.show('没有需要修改的属性', 'info');
            return;
        }

        try {
            await Promise.all(updates);
            await editor.loadScenes();
            editor.refreshAll();
            Toast.show(`已批量修改 ${updates.length} 个场景`, 'success');

            UndoManager.record(UndoManager.OP_TYPES.BATCH_CHANGE, {
                undo: { changes: oldValuesMap },
                redo: { changes: newValuesMap }
            });
        } catch (e) {
            console.error('[applyBatch] 批量修改失败:', e);
            Toast.show('批量修改失败，请重试', 'error');
            await editor.loadScenes();
            editor.refreshAll();
        }
    },

    // ★TD-20261018-SCENEBORN：场景「出生时间」八维控件（**游戏内**时间·不是现实时间）。
    //   · id 前缀 `sbBirth*`（Origin/Epoch/Cycle/Era/Year/Month/Day/Hour）——与 settings.html 的
    //     `charBirth*` 分开：同页不同模块，同 id 会互相抢值。★与 scene-ops.js `_readBirthTimeFields()` 成对。
    //   · 控件体例照 settings.html:957-1007（仓里唯一「八维 + hour=辰位 0..11」全合规的一份）：
    //     元/会/运/世 + 年/月/日 是手输数字，辰位是下拉（value 0..11 与库内同坐标）。
    //     ★不照抄 settings-factions.js:139-142（只有年月日·hour 硬写 0）或 24 小时制控件。
    //   · 回填：`scene.birthTime` 八键原样回填；全空 / null ⇒ **保持全空**（★不默认填 1——
    //     `default:null` 是合法终态，填 1 会把"未设"污染成"元年"）。
    //   · ★不用 `datetime-local` 或任何现实时间控件：birthTime 是游戏内时间（会典 85 #15 铁律）。
    _renderBirthTimeFields(scene) {
        const bt = (scene && scene.birthTime) ? scene.birthTime : null;
        const num = (key) => {
            const raw = bt ? bt[key] : null;
            if (raw === null || raw === undefined || raw === '') return '';
            const n = Number(raw);
            return Number.isFinite(n) ? String(n) : '';
        };
        const hourRaw = bt ? bt.hour : null;
        const hour = (hourRaw === null || hourRaw === undefined || hourRaw === '') ? ''
            : (Number.isFinite(Number(hourRaw)) ? String(Number(hourRaw)) : '');
        const hourLabels = [
            '子时 (23-1)', '丑时 (1-3)', '寅时 (3-5)', '卯时 (5-7)', '辰时 (7-9)', '巳时 (9-11)',
            '午时 (11-13)', '未时 (13-15)', '申时 (15-17)', '酉时 (17-19)', '戌时 (19-21)', '亥时 (21-23)'
        ];
        return `
            <div class="form-group">
                <label class="form-label">被赋予名字的那一刻 · 八维游戏内时间</label>
                <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;">
                    <div>
                        <label class="form-label" style="margin-bottom:2px;font-size:11px;">元</label>
                        <input type="number" class="form-input" id="sbBirthOrigin" min="1" step="1" placeholder="1" value="${num('origin')}">
                    </div>
                    <div>
                        <label class="form-label" style="margin-bottom:2px;font-size:11px;">会</label>
                        <input type="number" class="form-input" id="sbBirthEpoch" min="1" step="1" placeholder="1" value="${num('epoch')}">
                    </div>
                    <div>
                        <label class="form-label" style="margin-bottom:2px;font-size:11px;">运</label>
                        <input type="number" class="form-input" id="sbBirthCycle" min="1" step="1" placeholder="1" value="${num('cycle')}">
                    </div>
                    <div>
                        <label class="form-label" style="margin-bottom:2px;font-size:11px;">世</label>
                        <input type="number" class="form-input" id="sbBirthEra" min="1" step="1" placeholder="1" value="${num('era')}">
                    </div>
                </div>
                <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:8px;">
                    <div style="grid-column:span 2;">
                        <label class="form-label" style="margin-bottom:2px;font-size:11px;">年（绝对年）</label>
                        <input type="number" class="form-input" id="sbBirthYear" step="1" placeholder="如 1268000" value="${num('year')}">
                    </div>
                    <div>
                        <label class="form-label" style="margin-bottom:2px;font-size:11px;">月</label>
                        <input type="number" class="form-input" id="sbBirthMonth" min="1" max="12" step="1" placeholder="1" value="${num('month')}">
                    </div>
                    <div>
                        <label class="form-label" style="margin-bottom:2px;font-size:11px;">日</label>
                        <input type="number" class="form-input" id="sbBirthDay" min="1" max="30" step="1" placeholder="1" value="${num('day')}">
                    </div>
                    <div style="grid-column:1 / -1;">
                        <label class="form-label" style="margin-bottom:2px;font-size:11px;">时辰（辰位）</label>
                        <select class="form-input" id="sbBirthHour">
                            <option value="">-- 未设 --</option>
                            ${hourLabels.map((label, i) => `<option value="${i}" ${hour === String(i) ? 'selected' : ''}>${label}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div style="font-size:11px;color:var(--text-secondary);margin-top:6px;">
                    ★游戏内时间，与现实 <b>createdAt 永不互折算</b>（会典 85 #15）· 八格全空 = 未设定（合法终态）·
                    任一格留空 = 本次保存不提交该字段（避免半成品被后端拒）
                </div>
            </div>
        `;
    },

    _renderGroup(id, title, isOpen, content) {
        return `
            <div class="prop-group" data-group="${id}">
                <div class="prop-group-header" onclick="PropsRenderer.toggleGroup('${id}')">
                    <span class="prop-group-title">${title}</span>
                    <span class="prop-group-toggle">${isOpen ? '▼' : '▶'}</span>
                </div>
                <div class="prop-group-content" style="display:${isOpen ? 'block' : 'none'}">
                    ${content}
                </div>
            </div>
        `;
    },

    toggleGroup(id) {
        const content = document.querySelector(`.prop-group[data-group="${id}"] .prop-group-content`);
        const toggle = document.querySelector(`.prop-group[data-group="${id}"] .prop-group-toggle`);
        if (!content || !toggle) return;
        const isOpen = content.style.display !== 'none';
        content.style.display = isOpen ? 'none' : 'block';
        toggle.textContent = isOpen ? '▶' : '▼';
        this._saveGroupState(id, !isOpen);
    },

    _loadGroupStates() {
        // `birth`（TD-20261018-SCENEBORN）默认收起：与 hexagram 同级、标题可见；旧 localStorage
        // 里没有该键 ⇒ `_renderGroup` 按收起处理，点标题即展开并写回（无需迁移旧状态）。
        try {
            const saved = localStorage.getItem('editor.panelGroups');
            return saved ? JSON.parse(saved) : { basic: true, visual: true, topology: false, hexagram: false, birth: false, debug: false };
        } catch (e) {
            return { basic: true, visual: true, topology: false, hexagram: false, birth: false, debug: false };
        }
    },

    _saveGroupState(id, isOpen) {
        const states = this._loadGroupStates();
        states[id] = isOpen;
        localStorage.setItem('editor.panelGroups', JSON.stringify(states));
    },

    // W-B-1 U1：势力列表模块级缓存（懒加载；编辑器此前无势力概念，从零拉取）
    _factionList: [],
    _factionTried: false,

    async _ensureFactions() {
        if (this._factionTried || !state.gameId) return;
        this._factionTried = true;   // M-7：不做自动重试魔法——空列表亦不重拉，防「render→fetch→render」循环刷新
        try {
            const result = await EditorAPI.listFactions(state.gameId);
            this._factionList = (result && result.success) ? (result.data || []) : [];
            if (!this._factionList.length) {
                Toast.show('当前游戏暂无势力（或 gameId 未解析为 _id）——可在设置·势力页新建', 'info');
            }
            // 若属性面板正显示某场景，重渲染一次让下拉填充
            if (state.selectedSceneId) this.render(state.selectedSceneId);
        } catch (err) {
            console.warn('[PropsRenderer] 势力列表加载失败:', err);
        }
    },

    pickLevelView() {
        GalleryPicker.open({
            gameId: state.gameId,
            filter: 'background',
            onSelect: (image) => {
                const input = document.getElementById('propLevelView');
                if (input) input.value = image.url || '';
                // 重新渲染预览图区域
                this._refreshLevelViewPreview(image.url || '');
            }
        });
    },

    clearLevelView() {
        const input = document.getElementById('propLevelView');
        if (input) input.value = '';
        this._refreshLevelViewPreview('');
    },

    _refreshLevelViewPreview(url) {
        const group = document.getElementById('propLevelView')?.closest('.form-group');
        if (!group) return;
        const clearBtn = group.querySelector('.level-view-clear');
        if (clearBtn) clearBtn.style.display = url ? 'inline-block' : 'none';
        let preview = group.querySelector('.level-view-preview');
        if (url) {
            if (!preview) {
                preview = document.createElement('div');
                preview.className = 'level-view-preview';
                preview.style.cssText = 'margin-top:8px;';
                group.appendChild(preview);
            }
            preview.innerHTML = `<img src="${url}" style="max-width:100%;max-height:100px;border-radius:6px;border:1px solid var(--border);" onerror="this.style.display='none'">`;
        } else if (preview) {
            preview.remove();
        }
    },

    pickCustomIcon() {
        // ★2026-10-27 视觉配置（雷代裁）：早期遗留 `filter:'scene_event'`（场景事件 CG）
        //   ⇒ 自定义图标只能选事件图，语义不符；改为**不限类型**（任意图库图可作节点图标）。
        GalleryPicker.open({
            gameId: state.gameId,
            onSelect: (image) => {
                const input = document.getElementById('propCustomIconUrl');
                if (input) input.value = image.url || '';
                this._refreshCustomIconPreview(image.url || '');
            }
        });
    },

    clearCustomIcon() {
        const input = document.getElementById('propCustomIconUrl');
        if (input) input.value = '';
        this._refreshCustomIconPreview('');
    },

    async deleteAdjacent(sceneId, targetId) {
        const scene = state.scenes.find(s => s.sceneId === sceneId);
        const targetScene = state.scenes.find(s => s.sceneId === targetId);
        if (!scene || !scene.adjacentScenes) return;
        scene.adjacentScenes = scene.adjacentScenes.filter(a => a.sceneId !== targetId);
        // 双向同步：同时删除目标场景中指向本场景的连接
        if (targetScene && targetScene.adjacentScenes) {
            targetScene.adjacentScenes = targetScene.adjacentScenes.filter(a => a.sceneId !== sceneId);
        }
        if (scene._id) {
            const result = await EditorAPI.updateScene(scene._id, {
                adjacentScenes: scene.adjacentScenes
            });
            if (!result.success) {
                Toast.show('删除连接失败', 'error');
                return;
            }
            if (targetScene && targetScene._id) {
                const targetResult = await EditorAPI.updateScene(targetScene._id, {
                    adjacentScenes: targetScene.adjacentScenes
                });
                if (!targetResult.success) {
                    Toast.show('删除目标场景连接失败', 'error');
                    return;
                }
            }
            await notifyTopologyCacheClear();
        }
        this.render(sceneId);
        const currentParentPath = editor.getCurrentParentId();
        const displayScenes = SceneRenderer.getChildren(state.scenes, currentParentPath);
        CanvasRenderer.renderConnections(displayScenes);
        Toast.show('连接已删除', 'success');
    },

    async updateLineType(sceneId, targetId, lineType) {
        const scene = state.scenes.find(s => s.sceneId === sceneId);
        const targetScene = state.scenes.find(s => s.sceneId === targetId);
        if (!scene || !scene.adjacentScenes) return;
        const adj = scene.adjacentScenes.find(a => a.sceneId === targetId);
        if (!adj) return;
        adj.lineType = lineType;
        // 双向同步：同时更新目标场景中反向连接的样式
        if (targetScene && targetScene.adjacentScenes) {
            const reverseAdj = targetScene.adjacentScenes.find(a => a.sceneId === sceneId);
            if (reverseAdj) reverseAdj.lineType = lineType;
        }
        if (scene._id) {
            const result = await EditorAPI.updateScene(scene._id, {
                adjacentScenes: scene.adjacentScenes
            });
            if (!result.success) {
                Toast.show('更新连线样式失败', 'error');
                return;
            }
            if (targetScene && targetScene._id) {
                const targetResult = await EditorAPI.updateScene(targetScene._id, {
                    adjacentScenes: targetScene.adjacentScenes
                });
                if (!targetResult.success) {
                    Toast.show('更新目标场景连线样式失败', 'error');
                    return;
                }
            }
            await notifyTopologyCacheClear();
        }
        const currentParentPath = editor.getCurrentParentId();
        const displayScenes = SceneRenderer.getChildren(state.scenes, currentParentPath);
        CanvasRenderer.renderConnections(displayScenes);
        Toast.show('连线样式已更新', 'success');
    },

    async updateTimeCost(sceneId, targetId, value) {
        const timeCost = parseInt(value, 10);
        if (!Number.isInteger(timeCost) || timeCost < 1 || timeCost > 12) {
            Toast.show('耗时须为 1-12 的正整数', 'error');
            this.render(sceneId);
            return;
        }
        const scene = state.scenes.find(s => s.sceneId === sceneId);
        const targetScene = state.scenes.find(s => s.sceneId === targetId);
        if (!scene || !scene.adjacentScenes) return;
        const adj = scene.adjacentScenes.find(a => a.sceneId === targetId);
        if (!adj) return;
        adj.timeCost = timeCost;
        if (targetScene && targetScene.adjacentScenes) {
            const reverseAdj = targetScene.adjacentScenes.find(a => a.sceneId === sceneId);
            if (reverseAdj) reverseAdj.timeCost = timeCost;
        }
        if (scene._id) {
            const result = await EditorAPI.updateScene(scene._id, {
                adjacentScenes: scene.adjacentScenes
            });
            if (!result.success) {
                Toast.show('更新耗时失败', 'error');
                return;
            }
            if (targetScene && targetScene._id) {
                const targetResult = await EditorAPI.updateScene(targetScene._id, {
                    adjacentScenes: targetScene.adjacentScenes
                });
                if (!targetResult.success) {
                    Toast.show('更新目标场景耗时失败', 'error');
                    return;
                }
            }
            await notifyTopologyCacheClear();
        }
        const currentParentPath = editor.getCurrentParentId();
        const displayScenes = SceneRenderer.getChildren(state.scenes, currentParentPath);
        CanvasRenderer.renderConnections(displayScenes);
        Toast.show(`已更新耗时为 ${timeCost} 辰`, 'success');
    },

    // W-B-1 U3/U4：归属切换（独立即时动作，非表单字段）——先释后挂（中间态=确定无主·TD-WC-3 D1 正典）
    async switchOwner(sceneId, newFactionId) {
        const scene = state.scenes.find(s => s.sceneId === sceneId);
        if (!scene) return;
        // 总部守卫（M-3 双判定：root 可能悬挂被剪而 headquarters 仍在）
        const rootHolder = (this._factionList || []).find(f => (f.territory && f.territory.root) === scene.sceneId || (f.headquarters || '') === scene.sceneId);
        if (rootHolder) {
            Toast.show(`「${rootHolder.name}」总坛场景归属由 headquarters 管理，请在设置·势力页调整`, 'info');
            this.render(sceneId);
            return;
        }
        await this._ensureFactions();
        const oldFaction = (this._factionList || []).find(f => scene.factionOwnershipCache && String(scene.factionOwnershipCache.factionId) === String(f._id));
        const newFaction = newFactionId ? (this._factionList || []).find(f => String(f._id) === String(newFactionId)) : null;
        if (newFactionId && !newFaction) { Toast.show('目标势力不存在，请刷新后重试', 'error'); return; }
        if (oldFaction && newFaction && String(oldFaction._id) === String(newFaction._id)) { this.render(sceneId); return; }

        try {
            // 第一手：先摘旧势力（D1 正典·先释后挂——中间态=确定无主，防两势力并挂的名序首认误判窗口）
            if (oldFaction) {
                const t = JSON.parse(JSON.stringify(oldFaction.territory || { nodes: [], root: '' }));
                t.nodes = (t.nodes || []).filter(n => n.sceneId !== scene.sceneId);
                // root 原样保留（整体替换纪律 M-6）
                const r1 = await EditorAPI.updateFaction(oldFaction._id, { territory: t });
                if (!r1 || !r1.success) { Toast.show(r1 && r1.message ? r1.message : '摘除失败', 'error'); this.render(sceneId); return; }   // authority 未动=什么都没发生
                if (r1.data && r1.data.territory) oldFaction.territory = r1.data.territory;   // PUT 响应回灌，防 stale 基准
            }
            // 第二手：后挂新势力（失败=场景滞留无主，如实交代并给出可行动出路·M-4）
            if (newFaction) {
                const t = JSON.parse(JSON.stringify(newFaction.territory || { nodes: [], root: '' }));
                t.nodes = (t.nodes || []).filter(n => n.sceneId !== scene.sceneId);
                t.nodes.push({ sceneId: scene.sceneId, kind: 'scene', note: '' });   // U6：kind 固定 scene；note 留空
                // root 原样保留（整体替换纪律 M-6）
                const r2 = await EditorAPI.updateFaction(newFaction._id, { territory: t });
                if (!r2 || !r2.success) {
                    Toast.show('旧势力已摘除，但新势力挂载失败，场景现为无主之地：' + ((r2 && r2.message) || '') + '（可重选势力重试）', 'error');
                    await editor.loadScenes();   // authority 已变（旧主已释），重拉缓存反映无主真实态
                    editor.refreshAll();
                    this.render(sceneId);
                    return;   // 不落成功 Toast（M-4：不谎称已改归）
                }
                if (r2.data && r2.data.territory) newFaction.territory = r2.data.territory;   // PUT 响应回灌，防 stale 基准
            }
            // U4 即时反馈：Toast + 重拉场景列表（factionOwnershipCache 翻转可见）+ 面板重渲染
            Toast.show(newFaction ? `已改归「${newFaction.name}」` : '已解除归属（无主之地）', 'success');
            await editor.loadScenes();
            editor.refreshAll();
            this._playFactionTransition(scene.sceneId, newFaction ? String(newFaction._id) : '');   // WC3 E3：画布重建后加过渡类（M-1 先渲后加）
            this.render(sceneId);
        } catch (err) {
            Toast.show('归属切换失败：' + (err.message || '网络错误'), 'error');
            this.render(sceneId);
        }
    },

    // WC3 E3：易帜过渡动效——画布重建后对受影响节点加一次性 .faction-transition 类。
    // M-1：CanvasRenderer.render 为全重建，类必须重建之后加；M-2：setTimeout 兜底移除
    //（map-window.js animateMovePath 惯例同构；public/js 零 animationend 前例，且 reduced-motion
    //  块 animation:none 下 animationend 永不触发→类滞留）；prefers-reduced-motion 由 scene-editor.css 尊重。
    // 接口宪法兑现第一例（WC1 令 :21）：消费方传 opts.transition，getFactionColor 回 transition:true 标记位——
    // 真机缓存吃到旧 territory-colors.js（无标记位）时动效静默跳过（优雅降级，主流程不受影响）。
    _playFactionTransition(sceneId, factionId) {
        try {
            var marker = TerritoryColors.getFactionColor(factionId, { transition: true });
            if (!marker || !marker.transition) return;
            var el = document.querySelector('.scene-node[data-scene-id="' + sceneId + '"]');
            if (!el) return;
            el.classList.remove('faction-transition');
            void el.offsetWidth;   // 强制 reflow：同节点连续易帜可重放动画
            el.classList.add('faction-transition');
            var self = this;
            if (self._factionTransitionTimer) clearTimeout(self._factionTransitionTimer);
            self._factionTransitionTimer = setTimeout(function() {
                var cur = document.querySelector('.scene-node[data-scene-id="' + sceneId + '"]');
                if (cur) cur.classList.remove('faction-transition');
            }, 1500);   // 与 CSS 动画 1.2s 对应 + 兜底余量
        } catch (_) { /* 动效失败不阻塞主流程 */ }
    },

    _refreshCustomIconPreview(url) {
        const group = document.getElementById('propCustomIconUrl')?.closest('.form-group');
        if (!group) return;
        const clearBtn = group.querySelector('.custom-icon-clear');
        if (clearBtn) clearBtn.style.display = url ? 'inline-block' : 'none';
        let preview = group.querySelector('.custom-icon-preview');
        if (url) {
            if (!preview) {
                preview = document.createElement('div');
                preview.className = 'custom-icon-preview';
                preview.style.cssText = 'margin-top:8px;display:flex;align-items:center;gap:8px;';
                group.appendChild(preview);
            }
            preview.innerHTML = `<img src="${url}" style="width:48px;height:48px;border-radius:8px;border:1px solid var(--border);object-fit:cover;" onerror="this.style.display='none'"><span style="font-size:12px;color:var(--text-secondary);">预览（地图节点显示效果）</span>`;
        } else if (preview) {
            preview.remove();
        }
    },

    // SETTINGS-P2-2026-0722: V1 Chronicle 调试面板已整体拆除（HTML + 方法族），V2 皇极面板保留
    ChronicleDebug: {
        state: {
            expandedV2: false,
            currentV2Tab: 'stats',
            currentSceneId: null
        },

        toggleV2: function() {
            this.state.expandedV2 = !this.state.expandedV2;
            var content = document.getElementById('huangjiV2Content');
            var toggle = document.getElementById('huangjiV2Toggle');
            if (content) {
                content.style.display = this.state.expandedV2 ? 'block' : 'none';
                toggle.textContent = this.state.expandedV2 ? '▲' : '▼';
            }
            if (this.state.expandedV2) {
                this.loadV2Data(this.state.currentSceneId || '');
            }
        },

        switchV2Tab: function(tabName, sceneId) {
            this.state.currentV2Tab = tabName;
            this.state.currentSceneId = sceneId;

            document.querySelectorAll('.huangji-v2-tab').forEach(function(tab) {
                tab.classList.toggle('active', tab.dataset.tab === tabName);
            });

            var panels = ['Stats', 'Timeline', 'Hourly'];
            panels.forEach(function(panel) {
                var el = document.getElementById('huangjiV2' + panel);
                if (el) {
                    el.style.display = panel.toLowerCase() === tabName ? 'block' : 'none';
                }
            });

            this.loadV2Data(sceneId);
        },

        loadV2Data: function(sceneId) {
            var self = this;
            // SETTINGS-P2-2026-0722: V1 调试面板已拆除，存档列表改由 V2 面板自行懒加载
            if (!state.saves || state.saves.length === 0) {
                if (!this.state.savesLoading) {
                    this.state.savesLoading = true;
                    EditorAPI.getUserSaves(state.gameId).then(function(result) {
                        self.state.savesLoading = false;
                        state.saves = (result.success && result.data) ? result.data : [];
                        state.currentSaveId = state.saves.length > 0 ? state.saves[0]._id : null;
                        self.loadV2Data(sceneId);
                    }).catch(function(err) {
                        self.state.savesLoading = false;
                        console.error('[ChronicleDebug] V2 加载存档列表失败:', err);
                        self.renderV2NoSave();
                    });
                }
                return;
            }
            var saveId = state.currentSaveId;
            if (!saveId) {
                this.renderV2NoSave();
                return;
            }

            var tab = this.state.currentV2Tab;
            var container = document.getElementById('huangjiV2' + tab.charAt(0).toUpperCase() + tab.slice(1));
            if (container) container.innerHTML = '<div style="padding: 20px; text-align: center; color: var(--text-secondary);">加载中...</div>';

            var gameId = state.gameId;
            switch (tab) {
                case 'stats':
                    this.loadV2Stats(gameId, saveId);
                    break;
                case 'timeline':
                    this.loadV2Timeline(gameId, saveId, sceneId);
                    break;
                case 'hourly':
                    this.loadV2Hourly(gameId, saveId);
                    break;
            }
        },

        renderV2NoSave: function() {
            var tabs = ['stats', 'timeline', 'hourly'];
            tabs.forEach(function(tab) {
                var el = document.getElementById('huangjiV2' + tab.charAt(0).toUpperCase() + tab.slice(1));
                if (el) {
                    el.innerHTML = '<div style="text-align: center; padding: 20px; color: var(--text-secondary);"><div>请先选择存档</div></div>';
                }
            });
        },

        loadV2Stats: function(gameId, saveId) {
            var container = document.getElementById('huangjiV2Stats');
            if (!container) return;

            EditorAPI.getChronicleV2Stats(gameId, saveId).then(function(result) {
                if (!result.success) {
                    container.innerHTML = '<div style="color: #e74c3c;">加载失败</div>';
                    return;
                }

                var stats = result.data;
                var layers = stats.layers || {};

                container.innerHTML = '<div style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px;">' +
                    '<div style="text-align: center; padding: 12px; background: rgba(52, 152, 219, 0.15); border-radius: 6px;">' +
                        '<div style="font-size: 24px; font-weight: 700; color: #3498db;">' + (layers.L1 || 0) + '</div>' +
                        '<div style="font-size: 11px; color: var(--text-secondary);">辰层级</div>' +
                    '</div>' +
                    '<div style="text-align: center; padding: 12px; background: rgba(46, 204, 113, 0.15); border-radius: 6px;">' +
                        '<div style="font-size: 24px; font-weight: 700; color: #2ecc71;">' + (layers.L2 || 0) + '</div>' +
                        '<div style="font-size: 11px; color: var(--text-secondary);">日层级</div>' +
                    '</div>' +
                    '<div style="text-align: center; padding: 12px; background: rgba(243, 156, 18, 0.15); border-radius: 6px;">' +
                        '<div style="font-size: 24px; font-weight: 700; color: #f39c12;">' + (layers.L3 || 0) + '</div>' +
                        '<div style="font-size: 11px; color: var(--text-secondary);">月层级</div>' +
                    '</div>' +
                    '<div style="text-align: center; padding: 12px; background: rgba(155, 89, 182, 0.15); border-radius: 6px;">' +
                        '<div style="font-size: 24px; font-weight: 700; color: #9b59b6;">' + (layers.L4 || 0) + '</div>' +
                        '<div style="font-size: 11px; color: var(--text-secondary);">年层级</div>' +
                    '</div>' +
                '</div>' +
                '<div style="display: flex; gap: 10px; margin-top: 10px;">' +
                    '<div style="flex: 1; text-align: center; padding: 10px; background: rgba(241, 196, 15, 0.15); border-radius: 6px;">' +
                        '<div style="font-size: 16px; font-weight: 700; color: #f1c40f;">' + (stats.coreMoments || 0) + '</div>' +
                        '<div style="font-size: 10px; color: var(--text-secondary);">高光</div>' +
                    '</div>' +
                    '<div style="flex: 1; text-align: center; padding: 10px; background: rgba(231, 76, 60, 0.15); border-radius: 6px;">' +
                        '<div style="font-size: 16px; font-weight: 700; color: #e74c3c;">' + (stats.activeHooks || 0) + '</div>' +
                        '<div style="font-size: 10px; color: var(--text-secondary);">悬钩</div>' +
                    '</div>' +
                '</div>';
            });
        },

        loadV2Timeline: function(gameId, saveId, sceneId) {
            var container = document.getElementById('huangjiV2Timeline');
            if (!container) return;

            var self = this;
            var HOUR_NAMES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];

            EditorAPI.getChronicleV2Timeline(gameId, saveId, sceneId, 1, 5).then(function(result) {
                if (!result.success) {
                    container.innerHTML = '<div style="color: #e74c3c;">加载失败</div>';
                    return;
                }

                var timeline = result.data?.timeline || [];
                if (timeline.length === 0) {
                    container.innerHTML = '<div style="text-align: center; padding: 20px; color: var(--text-secondary);">暂无本场景记录</div>';
                    return;
                }

                var html = '<div style="max-height: 200px; overflow-y: auto;">';
                timeline.forEach(function(entry) {
                    var t = entry.spacetime || {};
                    var timeLabel = (t.year || 0) + '年' + (t.month || 0) + '月' + (t.day || 0) + '日 ' + (HOUR_NAMES[t.hour] || '') + '时';
                    var isCore = entry.experienceMeta?.isCoreMoment;
                    html += '<div style="padding: 8px; margin-bottom: 6px; background: rgba(0,0,0,0.15); border-radius: 4px; border-left: 3px solid ' + (isCore ? '#f1c40f' : '#3498db') + ';">' +
                        '<div style="display: flex; justify-content: space-between; font-size: 11px; color: var(--text-secondary); margin-bottom: 4px;">' +
                            '<span>' + timeLabel + '</span>' +
                            (isCore ? '<span style="color: #f1c40f;">⭐</span>' : '') +
                        '</div>' +
                        '<div style="font-size: 12px; line-height: 1.4;">' + (entry.summary || '') + '</div>' +
                    '</div>';
                });
                html += '</div>';
                container.innerHTML = html;
            });
        },

        loadV2Hourly: function(gameId, saveId) {
            var container = document.getElementById('huangjiV2Hourly');
            if (!container) return;

            var save = state.saves?.find(function(s) { return s._id === saveId; });
            var calendar = save?.data?.worldState?.calendar || {};
            var hoursPerDay = calendar.timeUnits?.hour?.hoursPerDay || 12;
            var hourNames = calendar.timeUnits?.hour?.names || ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
            var currentHour = save?.data?.worldState?.gameTime?.hour;

            var html = '<div style="padding: 10px; background: rgba(0,0,0,0.1); border-radius: 6px; margin-bottom: 10px;">' +
                '<div style="font-size: 11px; color: var(--text-secondary);">历法设置</div>' +
                '<div style="font-size: 13px; font-weight: 600;">' + hoursPerDay + '时辰/天</div>' +
            '</div>' +
            '<div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px;">';

            hourNames.forEach(function(name, idx) {
                var isCurrent = currentHour === idx;
                html += '<div style="text-align: center; padding: 8px; background: ' + (isCurrent ? 'rgba(46, 204, 113, 0.2)' : 'rgba(0,0,0,0.1)') + '; border-radius: 4px; ' + (isCurrent ? 'border: 1px solid #2ecc71;' : '') + '">' +
                    '<div style="font-size: 16px; font-weight: 700;">' + name + '</div>' +
                    '<div style="font-size: 10px; color: var(--text-secondary);">' + idx + '时</div>' +
                    (isCurrent ? '<div style="font-size: 9px; color: #2ecc71;">当前</div>' : '') +
                '</div>';
            });

            html += '</div>';
            container.innerHTML = html;
        }
    }
};

// 暴露到 window，供 Playwright 测试与浏览器调试访问
window.PropsRenderer = PropsRenderer;
// W-B-0 R1（F-B1）：ChronicleDebug 挂到 window——面板内联 onclick 引用的是全局名，
// 不挂载则皇极 V2 面板头点击抛 ReferenceError，面板展不开。
// 离昭定挂载点：与定义同文件导出（:545 定义处），props-renderer.js 在 scene-editor.html:154
// 先于 editor.js:159 载入，全局在 DOM 就绪前即可用，不依赖 editor.init() 成败。
window.ChronicleDebug = PropsRenderer.ChronicleDebug;
