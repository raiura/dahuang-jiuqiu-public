// =====================================================================
const SceneOps = {
    // ★P2-γ-1.5：新建场景时也写入编辑器宽高比（否则新场景 editorAspect=null，
    //   CityView 只能走旧 cover fallback；用户重存一次也能补）。
    _editorAspect() {
        const canvas = document.getElementById('editorCanvas');
        if (!canvas || !(canvas.clientHeight > 0)) return null;
        const a = canvas.clientWidth / canvas.clientHeight;
        return Number.isFinite(a) && a > 0 ? Number(a.toFixed(6)) : null;
    },

    openCreateModal() {
        if (!state.gameId) {
            Toast.show('未指定游戏ID，无法创建场景', 'error');
            return;
        }
        const currentPath = editor.getCurrentParentId();
        // GW-013 工序3：不再预填 new_scene 占位名（占位名禁止落库）——预填父级前缀，末段由拼音建议/手填
        const defaultSceneId = currentPath ? currentPath + '/' : '';

        ModalModule.open('新建场景', { sceneId: defaultSceneId }, async (data) => {
            if (state.scenes.some(s => s.sceneId === data.sceneId)) {
                Toast.show(`场景ID "${data.sceneId}" 已存在`, 'error');
                return;
            }
            try {
                const _aspect = SceneOps._editorAspect();
                const payload = _aspect ? { ...data, editorAspect: _aspect } : data;
                const result = await EditorAPI.createScene(state.gameId, payload);
                if (result.success) {
                    UndoManager.record(UndoManager.OP_TYPES.SCENE_CREATE, {
                        undo: { sceneId: data.sceneId },
                        redo: { sceneData: data }
                    });
                    Toast.show('场景创建成功', 'success');
                    ModalModule.close();
                    await editor.loadScenes();
                    editor.refreshAll();
                    editor.selectScene(data.sceneId);
                } else {
                    Toast.show(result.message || '创建失败', 'error');
                }
            } catch (err) {
                Toast.show('创建失败：' + (err.message || '网络错误'), 'error');
            }
        });
    },

    openCreateChildModal(parentSceneId) {
        const defaultSceneId = parentSceneId + '/';
        ModalModule.open('新建子场景', { sceneId: defaultSceneId }, async (data) => {
            if (state.scenes.some(s => s.sceneId === data.sceneId)) {
                Toast.show(`场景ID "${data.sceneId}" 已存在`, 'error');
                return;
            }
            try {
                const _aspect = SceneOps._editorAspect();
                const payload = _aspect ? { ...data, editorAspect: _aspect } : data;
                const result = await EditorAPI.createScene(state.gameId, payload);
                if (result.success) {
                    UndoManager.record(UndoManager.OP_TYPES.SCENE_CREATE, {
                        undo: { sceneId: data.sceneId },
                        redo: { sceneData: data }
                    });
                    Toast.show('场景创建成功', 'success');
                    ModalModule.close();
                    await editor.loadScenes();
                    editor.refreshAll();
                    editor.selectScene(data.sceneId);
                } else {
                    Toast.show(result.message || '创建失败', 'error');
                }
            } catch (err) {
                Toast.show('创建失败：' + (err.message || '网络错误'), 'error');
            }
        });
    },

    // =================================================================
    // 出生时间（TD-20261018-SCENEBORN · P2 前端）
    // 「该场景在世界里被赋予名字的那一刻」——★八维**游戏内**时间；
    // 与 createdAt/updatedAt（现实时间）**永不互折算**（会典 85 #15）。
    // -----------------------------------------------------------------
    // ★为什么采集独立成一个函数、**不塞进** `HexagramEditor.collectData()`：
    //   `collectData()` 的返回语义是「卦象」（`{bearing,parentYao,isCutoff,hexagram,sixViews}`·
    //   hexagram-editor.js:268-300）。`birthTime` 不是卦象——混进去会让"卦象"这一格名实不符，
    //   也会让将来单独复用"卦象采集"（重算/裂变/推导）时被一个时间字段污染。
    // ★为什么只有「全空」或「八键齐」两种返回：
    //   后端 Joi 是 `alternatives().try(null, 八键全 required)`（validators/index.js:22-34）
    //   ⇒ 半成品（如 `{year:1268000}`）**必 400**；而全空是合法终态（模型 default:null）。
    // =================================================================
    BIRTH_TIME_KEYS: ['origin', 'epoch', 'cycle', 'era', 'year', 'month', 'day', 'hour'],

    /**
     * 读八格控件（只读·不改状态）。
     * @param {string} [prefix='sbBirth'] 控件 id 前缀。属性面板用 `sbBirth*`（props-renderer.js 的
     *        `#sbBirthOrigin/Epoch/Cycle/Era/Year/Month/Day/Hour`）；创建模态框用 `fmBirth*`（modal.js）。
     *        两处前缀必须分开，否则同页两套控件会互相抢值。
     * @returns {{present: boolean, filled: number, values: Object}}
     *        `present=false` = 一个框都没渲染 ⇒ 调用方**不得**提交该字段（P0-4「框在才提交」）。
     */
    _readBirthTimeFields(prefix = 'sbBirth') {
        // 八格同批渲染：认第一个框在不在，就足以判定"面板有没有渲染这一块"。
        const present = !!document.getElementById(prefix + 'Origin');
        const values = {};
        let filled = 0;
        this.BIRTH_TIME_KEYS.forEach((key) => {
            const el = document.getElementById(prefix + key.charAt(0).toUpperCase() + key.slice(1));
            const raw = el ? String(el.value == null ? '' : el.value).trim() : '';
            const n = raw === '' ? NaN : Number(raw);
            // ★year 允许小数（后端只 `.number()`，不擅自丢存量原值）；其余 7 键后端是 `.integer()`。
            //   非数字/非整数一律当"未填"——宁可不提交，也不送一个会被 400 的畸形值。
            const ok = Number.isFinite(n) && (key === 'year' || Number.isInteger(n));
            if (ok) {
                values[key] = n;
                filled++;
            } else {
                values[key] = null;
            }
        });
        return { present, filled, values };
    },

    /**
     * `birthTime` 的唯一采集出口。
     * @param {string} [prefix='sbBirth']
     * @returns {null|Object} 八格全空 / 任一格未填 / 控件未渲染 ⇒ **null**；
     *   八格齐 ⇒ `{origin,epoch,cycle,era,year,month,day,hour}` 全为数字（hour = 辰位 0..11）。
     */
    _collectBirthTime(prefix = 'sbBirth') {
        const { present, filled, values } = this._readBirthTimeFields(prefix);
        if (!present || filled !== this.BIRTH_TIME_KEYS.length) return null;
        return values;
    },

    async saveFromProps(id) {
        const scene = state.scenes.find(s => (s._id || s.sceneId) === id);
        if (!scene) return;
        const oldValues = {
            sceneName: scene.sceneName,
            x: scene.x,
            y: scene.y,
            hourlyAtmosphere: JSON.parse(JSON.stringify(scene.hourlyAtmosphere || {})),
            historicalAura: JSON.parse(JSON.stringify(scene.historicalAura || { description: '' })),
            accessMode: scene.accessMode,
            sceneTags: JSON.parse(JSON.stringify(scene.sceneTags || [])),
            backgroundCG: JSON.parse(JSON.stringify(scene.backgroundCG || {})),
            customIconUrl: scene.customIconUrl,
            iconScale: scene.iconScale,
            hexagram: JSON.parse(JSON.stringify(scene.hexagram || {})),
            sixViews: JSON.parse(JSON.stringify(scene.sixViews || [])),
            bearing: scene.bearing,
            parentYao: scene.parentYao,
            isCutoff: scene.isCutoff,
            // ★TD-20261026-S0A：六爻入叙事开关必须进 Undo 快照（否则撤销时静默丢；同 birthTime 判例）
            sixViewPrompt: scene.sixViewPrompt ?? 'off',
            // ★P1-3（TD-20261018-SCENEBORN）：`birthTime` 必须进快照。
            //   为什么：Undo 的 PROPERTY_CHANGE 支是 `updateScene(scene._id, oldValues)`（undo-manager.js:103-108）
            //   ⇒ 快照里没有这个键，撤销时旧值不会回写 ⇒ 出生时间在 Undo/重做之间**静默丢失**。
            //   `?? null`：库里未设时是 null（模型 default:null）；而 `JSON.stringify(undefined)` 会抛，故先归 null。
            birthTime: JSON.parse(JSON.stringify(scene.birthTime ?? null)),
            realmDesign: JSON.parse(JSON.stringify(scene.realmDesign ?? null))
        };
        const updates = {
            sceneName: document.getElementById('propSceneName')?.value?.trim(),
            x: parseInt(document.getElementById('propSceneX')?.value) || 0,
            y: parseInt(document.getElementById('propSceneY')?.value) || 0,
            hourlyAtmosphere: {
                default: document.getElementById('propSceneAtmosphere')?.value?.trim() || ''
            },
            // ★★TD-20261016-HISTAURA-GUARD（会典 91 §六 #15b）：`historicalAura.description` 原为**无条件提交**
            //   （`{ ...(scene.historicalAura || {}), description: el?.value?.trim() || '' }`）⇒ ★**面板一旦未渲染
            //   `#propHistoricalAura`，该键仍会出现且值为 `''` ⇒ 把库里已填的值【静默清空】**。
            //   ★改法照同文件下方 `description` 的"**框存在才提交**"（判例 ⑯ 成对纪律）：
            //   框不在 ⇒ **整个 description 键不出现** ⇒ 后端 `data` 里没这个键 ⇒ **不触碰既有值**；
            //   而 `linkedEntries`/`lastUpdated` 仍按原样 spread 保留（★不整体替换 `historicalAura`）。
            historicalAura: (function () {
                const base = { ...(scene.historicalAura || {}) };
                const el = document.getElementById('propHistoricalAura');
                if (el) base.description = el.value.trim();
                return base;
            })(),
            accessMode: document.getElementById('propSceneAccess')?.value || 'open',
            sceneTags: Array.from(document.querySelectorAll('#propSceneTags input[type="checkbox"]:checked')).map(cb => cb.value),
            backgroundCG: {
                ...(scene.backgroundCG || {}),
                levelView: document.getElementById('propLevelView')?.value?.trim() || ''
            },
            customIconUrl: document.getElementById('propCustomIconUrl')?.value?.trim() || '',
            iconScale: parseFloat(document.getElementById('propIconScale')?.value) || 1,
            isStartScene: document.getElementById('propIsStartScene')?.checked || false,
            freeMovement: document.getElementById('propFreeMovement')?.checked || false,
            ...HexagramEditor.collectData()
        };
        const _realmCollected = SceneRealmEditor.collectData();
        if (_realmCollected.error) {
            Toast.show(_realmCollected.error, 'error');
            return;
        }
        if (_realmCollected.present && _realmCollected.submit) {
            updates.realmDesign = JSON.parse(JSON.stringify(_realmCollected.value));
        }
        // ★★TD-20261013-SCENEDESC-UI（P-1 补口·**保守提交纪律**）：场景**主描述**
        //   ★病：本 `updates` 原不含 `description`（后端 validator 其实允许，缺的只是"面板没有框"）。
        //   ★安全写法：**框存在才提交该字段**；框不存在则**整键不出现** ⇒ 后端 `data` 里没这个键 =
        //     **不触碰既有值**（避免"框没渲染 ⇒ 描述被清空"这类静默破坏）。
        //   ★ 与 `props-renderer.js` 的 `#propSceneDescription` **成对存在**（同批改动·判例 ⑯ 两处都要到）。
        const _descEl = document.getElementById('propSceneDescription');
        if (_descEl) updates.description = _descEl.value.trim();
        // ★★P0-4「框在才提交」——出生时间八格的**唯一提交口**（判例 ⑯ 成对纪律；本文件下方 `description` 提交块即既有判例）。
        //   ★为什么必须先判元素存在：`historicalAura` 血案（本文件上方 `historicalAura` 提交块的整段血注）——面板未渲染时**无条件写**，
        //     会把库里已填的值**静默清空**。八格同理：`#sbBirthOrigin` 不在 ⇒ `birthTime` 整键不出现
        //     ⇒ 后端 `scene.set()` 不触碰既有 `birthTime`（routes/scenes.js:348 也只对"显式带键"校验/打针）。
        //   ★为什么"全空"与"半成品"处置不同：
        //     · 全空 = 作者要清空（或本就未设）⇒ 显式 `null` 是合法终态（令 §一 4）。但**只有库里原本有值**
        //       时才提交 null——否则每次保存都会给探针打一条「命名=清除」假信号（令 §4.5「无值不记」）。
        //     · 半成品（缺 1~7 格）**不能提交**：送 `null` 会把库里好值悄悄清掉；送对象会被 Joi 400。
        //       ⇒ **整个键不出现** + 轻提示，既有值原样保留。
        const _birthFields = SceneOps._readBirthTimeFields();
        if (_birthFields.present) {
            const _birthTime = SceneOps._collectBirthTime();
            if (_birthTime) {
                updates.birthTime = _birthTime;
            } else if (_birthFields.filled === 0) {
                if (scene.birthTime) updates.birthTime = null;   // 真清空才送键（见上）
            } else {
                Toast.show('出生时间八格未填全，本次保存未提交该字段（清空请把八格全部清空）', 'info');
            }
        }
        // ★P2-γ-1.5 坐标契约：x/y 是按**当前编辑器画布 clientWidth/Height** 归一化到 1000×800 的；
        //   保存时把该宽高比一并写入 scene.editorAspect，CityView 才能还原作者视口。
        //   旧数据无此键 ⇒ CityView 按旧 cover 公式 fallback；重存一次即写。
        const _editorCanvas = document.getElementById('editorCanvas');
        if (_editorCanvas && _editorCanvas.clientHeight > 0) {
            const _aspect = _editorCanvas.clientWidth / _editorCanvas.clientHeight;
            if (Number.isFinite(_aspect) && _aspect > 0) {
                updates.editorAspect = Number(_aspect.toFixed(6));
            }
        }
        try {
            Object.assign(scene, updates);
            if (scene._id) {
                const result = await EditorAPI.updateScene(scene._id, updates);
                if (result.success) {
                    if (_realmCollected.present && _realmCollected.submit) {
                        SceneRealmEditor.didSave(scene.sceneId, _realmCollected.value);
                    }
                    UndoManager.record(UndoManager.OP_TYPES.PROPERTY_CHANGE, {
                        undo: { sceneId: scene.sceneId, oldValues },
                        redo: { sceneId: scene.sceneId, newValues: updates }
                    });
                    Toast.show('保存成功', 'success');
                } else {
                    Toast.show(result.message || '保存失败', 'error');
                }
            } else {
                if (_realmCollected.present && _realmCollected.submit) {
                    SceneRealmEditor.didSave(scene.sceneId, _realmCollected.value);
                }
                Toast.show('本地修改已保存', 'info');
            }
            editor.refreshAll();
            // 保存成功后刷新属性面板标题等 UI，避免旧名称残留
            PropsRenderer.render(scene.sceneId);
        } catch (err) {
            Toast.show('保存失败', 'error');
        }
    },

    // GW-013 C+ 工序2：移动子树模态框（只改 parentRef；sceneId 不变 ⇒ 引用保持有效）
    openMoveModal(sceneId) {
        const scene = state.scenes.find(s => s.sceneId === sceneId);
        if (!scene) return;

        // 子孙集合（BFS 沿 parentRef 链）——禁止移入自身/子孙（防环）
        const descendants = new Set();
        const queue = [scene.sceneId];
        while (queue.length) {
            const cur = queue.shift();
            SceneRenderer.getChildren(state.scenes, cur).forEach(c => {
                if (!descendants.has(c.sceneId)) {
                    descendants.add(c.sceneId);
                    queue.push(c.sceneId);
                }
            });
        }
        const currentParent = SceneRenderer.getEffectiveParent(scene);
        const esc = s => String(s).replace(/[<>"'&]/g, c => ({'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','&':'&amp;'}[c]));
        const candidates = state.scenes
            .filter(s => s.sceneId !== scene.sceneId && !descendants.has(s.sceneId) && !s.deprecated && s.sceneId !== currentParent)
            .sort((a, b) => a.sceneId.localeCompare(b.sceneId));

        const options = [`<option value="" ${currentParent === '' ? 'disabled' : ''}>（提升至根层）</option>`]
            .concat(candidates.map(s =>
                `<option value="${esc(s.sceneId)}">${'　'.repeat(Math.max(0, SceneRenderer.getDepth(s) - 1))}${esc(s.sceneName || s.sceneId)} <span style="color:#888">[${esc(s.sceneId)}]</span></option>`
            )).join('');

        // 自建轻量模态（不复用表单模态）
        const overlay = document.createElement('div');
        overlay.id = 'moveSceneModal';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;z-index:2000;';
        overlay.innerHTML = `
            <div style="background:var(--bg-secondary,#1e1e2e);border:1px solid var(--border,#444);border-radius:10px;padding:20px;width:420px;max-width:92vw;">
                <h3 style="margin:0 0 12px;">📦 移动「${esc(scene.sceneName || scene.sceneId)}」</h3>
                <div style="font-size:12px;color:var(--text-secondary);margin-bottom:12px;line-height:1.6;">
                    将移动 <b>${descendants.size + 1}</b> 个场景（含 ${descendants.size} 个子场景）。<br>
                    sceneId 不变——邻接连接 / 日程 location / 珠子锚点 / 存档位置等所有引用保持有效。<br>
                    当前父级：<code>${esc(currentParent || '（根层）')}</code>
                </div>
                <select id="moveTargetSelect" class="form-input" style="width:100%;margin-bottom:14px;">
                    <option value="" disabled selected>选择新父级…</option>
                    ${options}
                </select>
                <div style="display:flex;gap:8px;justify-content:flex-end;">
                    <button class="btn" id="moveCancelBtn">取消</button>
                    <button class="btn btn-primary" id="moveConfirmBtn">确认移动</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);

        const cleanup = () => overlay.remove();
        overlay.querySelector('#moveCancelBtn').onclick = cleanup;
        overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(); });
        overlay.querySelector('#moveConfirmBtn').onclick = async () => {
            const target = overlay.querySelector('#moveTargetSelect').value;
            if (target === null || target === undefined || (target === '' && currentParent === '')) {
                Toast.show('请选择新父级', 'error');
                return;
            }
            if (!confirm(`确认将「${scene.sceneName || scene.sceneId}」移动到 ${target || '（根层）'} 之下？`)) return;
            try {
                const result = await EditorAPI.moveScene(scene._id || scene.sceneId, target);
                if (result.success) {
                    Toast.show(result.message || '移动成功', 'success');
                    cleanup();
                    await editor.loadScenes();
                    editor.refreshAll();
                    editor.selectScene(scene.sceneId);
                } else {
                    Toast.show(result.message || '移动失败', 'error');
                }
            } catch (err) {
                Toast.show('移动失败：' + (err.message || '网络错误'), 'error');
            }
        };
    },

    // GW-013 工序5：废弃场景显示开关（树/画布重渲染）
    toggleShowDeprecated(show) {
        state.showDeprecated = !!show;
        editor.refreshAll();
    },

    // GW-013 工序5：废弃/恢复（deprecated 标记，不删除——铁律「废弃不删除」）
    async toggleDeprecated(id) {
        const scene = state.scenes.find(s => (s._id || s.sceneId) === id);
        if (!scene) return;
        const toDeprecated = !scene.deprecated;
        const childCount = SceneRenderer.getChildren(state.scenes, scene.sceneId, { includeDeprecated: true }).length;
        if (toDeprecated) {
            const hint = childCount > 0 ? `\n注意：它有 ${childCount} 个子场景，建议先移动子场景到其他位置。` : '';
            if (!confirm(`确定废弃场景「${scene.sceneName || scene.sceneId}」吗？\n\n废弃 = 标记不删除：\n· 树/画布默认隐藏（可用开关显示）\n· 历史珠子/存档引用保持有效（sceneId 不变）\n· 不能再作为移动目标${hint}`)) return;
        }
        try {
            const result = await EditorAPI.updateScene(scene._id || scene.sceneId, { deprecated: toDeprecated });
            if (result.success) {
                scene.deprecated = toDeprecated;
                Toast.show(toDeprecated ? `已废弃「${scene.sceneName || scene.sceneId}」（引用保持有效）` : `已恢复「${scene.sceneName || scene.sceneId}」`, 'success');
                editor.refreshAll();
                if (state.selectedSceneId === scene.sceneId) PropsRenderer.render(scene.sceneId);
            } else {
                Toast.show(result.message || '操作失败', 'error');
            }
        } catch (err) {
            Toast.show('操作失败：' + (err.message || '网络错误'), 'error');
        }
    },

    async delete(id) {
        const scene = state.scenes.find(s => (s._id || s.sceneId) === id);
        if (!scene) return;
        const childCount = SceneRenderer.getChildren(state.scenes, scene.sceneId, { includeDeprecated: true }).length; // W-B-0 R4：含废弃子场景（对齐 :229——废弃子场景同样阻止硬删，防悬挂）
        if (childCount > 0) {
            Toast.show(`请先删除 ${childCount} 个子场景`, 'error');
            return;
        }
        if (!confirm(`确定删除场景 "${scene.sceneName || scene.sceneId}" 吗？`)) return;
        const sceneData = JSON.parse(JSON.stringify(scene));
        try {
            if (scene._id) {
                const result = await EditorAPI.deleteScene(scene._id);
                if (!result.success) {
                    Toast.show(result.message || '删除失败', 'error');
                    return;
                }
            }
            state.scenes = state.scenes.filter(s => s !== scene);
            if (state.selectedSceneId === scene.sceneId) {
                state.selectedSceneId = null;
                PropsRenderer.clear();
            }
            UndoManager.record(UndoManager.OP_TYPES.SCENE_DELETE, {
                undo: { sceneData },
                redo: { sceneId: scene.sceneId }
            });
            editor.refreshAll();
            Toast.show('删除成功', 'success');
        } catch (err) {
            Toast.show('删除失败', 'error');
        }
    }
};
