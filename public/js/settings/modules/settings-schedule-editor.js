/**
 * Settings Schedule Editor
 * 角色日程编辑器：从 settings-time-space.js 拆分
 * @version 1.0.0
 */
(function() {
    'use strict';

    // ==================== 共享状态与 API ====================
    function getTimeSpaceState() {
        return window.TimeSpaceState || {};
    }
    function getTimeSpaceAPI() {
        return window.TimeSpaceAPI || {};
    }

    // 本地工作副本（从 TimeSpaceState 同步，避免跨模块直接引用闭包变量）
    let tsGameId = null;
    let calendarData = null;
    let scenesData = [];
    let charactersList = [];

    function syncState() {
        const state = getTimeSpaceState();
        tsGameId = state.tsGameId || null;
        // 只吸收外部状态里的非空数据；日程编辑器本地预加载的场景/历法/角色列表
        // 不能被 TimeSpaceState 的空默认值覆盖（否则位置下拉、校验与时辰数会丢数据）
        if (state.calendarData) calendarData = state.calendarData;
        if (Array.isArray(state.scenesData) && state.scenesData.length) scenesData = state.scenesData;
        if (Array.isArray(state.charactersList) && state.charactersList.length) charactersList = state.charactersList;
    }

    function getCurrentSaveId() {
        const state = getTimeSpaceState();
        return typeof state.getCurrentSaveId === 'function' ? state.getCurrentSaveId() : null;
    }

    function showTsToast(message, type = 'info') {
        if (typeof window.showTsToast === 'function') {
            window.showTsToast(message, type);
        } else if (typeof showToast === 'function') {
            showToast(message, type);
        } else {
            console.log(`[ScheduleEditor] ${type}: ${message}`);
        }
    }

    function escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function escapeAttr(text) {
        return String(text == null ? '' : text)
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    // ==================== 模块内部状态 ====================
    let scheduleSubTab = 'base';
    let scheduleSaving = false;
    let editingScheduleData = null;
    let currentScheduleCharacterId = null;
    // A1-3（2026-12-26）：日程未保存修改标记
    let scheduleDirty = false;

    function setScheduleDirty(dirty) {
        scheduleDirty = !!dirty;
        const indicator = document.getElementById('scheduleDirtyIndicator');
        if (indicator) indicator.style.display = scheduleDirty ? 'inline-block' : 'none';
        const container = document.getElementById('scheduleEditorContainer');
        if (container) container.dataset.dirty = scheduleDirty ? 'true' : 'false';
    }

    function isScheduleDirty() {
        return scheduleDirty;
    }

    // ==================== 角色日程编辑器 v2 ====================
    function initScheduleEditor() {
        syncState();
        const container = document.getElementById('scheduleEditorContainer');
        const emptyState = document.getElementById('scheduleEmptyState');
        if (container) container.style.display = 'none';
        if (emptyState) emptyState.style.display = 'block';

        // 注入日程编辑器HTML（如果不存在）
        injectScheduleEditorHTML();

        // 绑定编辑器内部事件委托（确保 DOM 已存在）
        bindScheduleEditorEvents();
        setScheduleDirty(scheduleDirty);
    }

    function injectScheduleEditorHTML() {
        if (document.getElementById('scheduleEditorInner')) return;
        const container = document.getElementById('scheduleEditorContainer');
        if (!container) return;

        container.innerHTML = `
            <div id="scheduleEditorInner">
                <!-- B2（2026-12-30）：单一保存入口（粘性条）——原基础面板「保存日程」与底部「保存全部日程配置」收敛为一处 -->
                <div class="schedule-sticky-bar" id="scheduleStickyBar">
                    <div class="schedule-sticky-main">
                        <span class="schedule-sticky-title">角色日程配置</span>
                        <span id="scheduleCurrentCharacterLabel" class="schedule-current-character">未选择角色</span>
                        <span class="schedule-sticky-hint">基础日程 / 特殊日程 / 创作者锁定 / 关系动态 改动后统一在此保存</span>
                    </div>
                    <div class="schedule-sticky-actions">
                        <button type="button" class="btn btn-primary" data-action="saveScheduleConfig" title="保存当前角色的全部日程配置（四层统一保存）" aria-label="保存日程配置">💾 保存日程配置</button>
                    </div>
                </div>

                <!-- 子Tab导航 -->
                <div class="tabs" style="margin-bottom: 16px; border-bottom: 1px solid var(--border);">
                    <button type="button" class="tab ${scheduleSubTab === 'base' ? 'active' : ''}" data-schedule-tab="base" title="基础日程" aria-label="基础日程">📋 基础日程</button>
                    <button type="button" class="tab ${scheduleSubTab === 'special' ? 'active' : ''}" data-schedule-tab="special" title="特殊日程" aria-label="特殊日程">🎭 特殊日程</button>
                    <button type="button" class="tab ${scheduleSubTab === 'locks' ? 'active' : ''}" data-schedule-tab="locks" title="创作者锁定" aria-label="创作者锁定">🔒 创作者锁定</button>
                    <button type="button" class="tab ${scheduleSubTab === 'relationship' ? 'active' : ''}" data-schedule-tab="relationship" title="关系动态" aria-label="关系动态">💕 关系动态</button>
                </div>

                <!-- 基础日程面板 -->
                <div id="schedule-panel-base" class="schedule-sub-panel" style="${scheduleSubTab === 'base' ? '' : 'display:none'}">
                    <div class="card">
                        <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
                            <h3 class="card-title">12 时辰基础日程</h3>
                            <div style="display:flex;gap:8px;">
                                <button type="button" class="btn btn-sm btn-secondary" data-action="applyScheduleTemplate" title="从内置模板快速填充当前角色的基础日程" aria-label="应用模板">📋 应用模板</button>
                                <button type="button" class="btn btn-sm btn-danger" id="deleteScheduleBtn" data-action="deleteCurrentSchedule" style="display:none;" title="删除当前角色的整份日程配置" aria-label="删除日程">🗑️ 删除日程</button>
                            </div>
                        </div>
                        <div class="card-body">
                            <div class="table-container">
                                <table class="table" id="scheduleTable">
                                    <thead>
                                        <tr><th>时辰</th><th>位置（场景）</th><th>活动</th><th>可交互</th><th>对话上下文</th></tr>
                                    </thead>
                                    <tbody></tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- 特殊日程面板 -->
                <div id="schedule-panel-special" class="schedule-sub-panel" style="${scheduleSubTab === 'special' ? '' : 'display:none'}">
                    <div class="card">
                        <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;">
                            <h3 class="card-title">特殊日程（事件覆盖）</h3>
                            <button type="button" class="btn btn-sm btn-primary" data-action="addSpecialSchedule" title="添加一条特殊日程覆盖规则" aria-label="添加特殊日程">+ 添加特殊日程</button>
                        </div>
                        <div class="card-body">
                            <p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">
                                当特定主线事件触发时，覆盖角色的基础日程。优先级高于基础日程。
                            </p>
                            <div id="specialSchedulesList"></div>
                        </div>
                    </div>
                </div>

                <!-- 创作者锁定面板 -->
                <div id="schedule-panel-locks" class="schedule-sub-panel" style="${scheduleSubTab === 'locks' ? '' : 'display:none'}">
                    <div class="card">
                        <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;">
                            <h3 class="card-title">创作者锁定</h3>
                            <button type="button" class="btn btn-sm btn-primary" data-action="addCreatorLock" title="添加一条创作者锁定" aria-label="添加创作者锁定">+ 添加锁定</button>
                        </div>
                        <div class="card-body">
                            <p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">
                                强制锁定角色在某天的特定时辰，禁止任何覆盖。最高优先级。
                            </p>
                            <div id="creatorLocksList"></div>
                        </div>
                    </div>
                </div>

                <!-- 关系动态面板 -->
                <div id="schedule-panel-relationship" class="schedule-sub-panel" style="${scheduleSubTab === 'relationship' ? '' : 'display:none'}">
                    <div class="card">
                        <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;">
                            <h3 class="card-title">关系动态覆盖</h3>
                            <button type="button" class="btn btn-sm btn-primary" data-action="addRelationshipModifier" title="添加一种关系动态覆盖" aria-label="添加关系动态">+ 添加关系类型</button>
                        </div>
                        <div class="card-body">
                            <p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">
                                当玩家与角色的关系达到阈值时，自动覆盖基础日程。例如好感度>70时角色主动来找你。
                            </p>
                            <div id="relationshipModifiersList"></div>
                        </div>
                    </div>
                </div>

            </div>
        `;
    }

    function switchScheduleSubTab(tabName) {
        scheduleSubTab = tabName;
        document.querySelectorAll('#scheduleEditorInner .tab').forEach(t => {
            t.classList.toggle('active', t.dataset.scheduleTab === tabName);
        });
        document.querySelectorAll('#scheduleEditorInner .schedule-sub-panel').forEach(p => {
            p.style.display = p.id === 'schedule-panel-' + tabName ? 'block' : 'none';
        });
    }

    async function loadCharactersForSchedule() {
        syncState();
        // 不再依赖全局 characters 缓存，始终按当前 gameId + saveId 拉取，
        // 避免切换存档后角色列表未刷新导致编辑到错误存档。
        if (!tsGameId) {
            charactersList = [];
            renderCharacterList();
            return;
        }
        try {
            const saveId = getCurrentSaveId();
            const params = { gameId: tsGameId };
            if (saveId) params.saveId = saveId;
            const result = await window.API.get('/characters', params);
            charactersList = result.success ? (result.data || []) : [];
            renderCharacterList();
        } catch (err) {
            console.warn('[TimeSpace] Load characters error:', err);
            charactersList = [];
            renderCharacterList();
        }
    }

    function getCharacterDisplayName(character) {
        return String((character && character.name) || '未命名');
    }

    function findCharacterById(characterId) {
        return charactersList.find(c => (c._id || c.id) === characterId) || null;
    }

    function updateCurrentCharacterLabel() {
        const label = document.getElementById('scheduleCurrentCharacterLabel');
        if (!label) return;
        if (!currentScheduleCharacterId) {
            label.textContent = '未选择角色';
            return;
        }
        const current = findCharacterById(currentScheduleCharacterId);
        const name = getCharacterDisplayName(current || { name: editingScheduleData?.characterName });
        label.textContent = `当前角色：${name}`;
    }

    // B2（2026-12-30）：角色搜索 + 可扫列表（前端过滤即可，不新增接口；中文子串与大小写不敏感）
    function renderCharacterList() {
        const list = document.getElementById('scheduleCharacterList');
        const searchInput = document.getElementById('scheduleCharacterSearch');
        const clearBtn = document.getElementById('scheduleCharacterSearchClear');
        const countEl = document.getElementById('scheduleCharacterCount');
        const rawQuery = searchInput ? searchInput.value : '';
        const query = String(rawQuery || '').trim().toLowerCase();
        if (clearBtn) clearBtn.style.display = rawQuery ? 'inline-block' : 'none';
        if (!Array.isArray(charactersList)) charactersList = [];
        const filtered = query
            ? charactersList.filter(c => getCharacterDisplayName(c).toLowerCase().includes(query))
            : charactersList;
        if (countEl) {
            countEl.textContent = charactersList.length === 0
                ? ''
                : (query ? `显示 ${filtered.length} / ${charactersList.length} 个角色` : `共 ${charactersList.length} 个角色`);
        }
        if (!list) return;
        if (charactersList.length === 0) {
            list.innerHTML = '<div class="schedule-character-list__hint">暂无可选角色</div>';
            list.dataset.loaded = 'true';
            return;
        }
        if (filtered.length === 0) {
            list.innerHTML = `<div class="schedule-character-list__hint">没有匹配「${escapeHtml(query)}」的角色</div>`;
            list.dataset.loaded = 'true';
            return;
        }
        list.innerHTML = filtered.map((c) => {
            const id = c._id || c.id || '';
            const name = getCharacterDisplayName(c);
            const active = !!id && id === currentScheduleCharacterId;
            return `<button type="button" class="schedule-character-item${active ? ' active' : ''}" role="option" aria-selected="${active ? 'true' : 'false'}" data-character-id="${escapeAttr(id)}" title="选择角色：${escapeAttr(name)}" aria-label="选择角色：${escapeAttr(name)}">${escapeHtml(name)}</button>`;
        }).join('');
        list.dataset.loaded = 'true';
        updateCurrentCharacterLabel();
    }

    // 切换角色（UI 入口）：有未保存修改先确认；取消则保持原选择且不加载新角色
    async function handleScheduleCharacterSelect(characterId) {
        if (!characterId || characterId === currentScheduleCharacterId) return;
        if (scheduleDirty) {
            const ok = confirm('当前角色日程有未保存的修改，切换角色将丢失这些修改。确定继续吗？');
            if (!ok) return;
            setScheduleDirty(false);
        }
        await onScheduleCharacterChange(characterId);
    }

    async function onScheduleCharacterChange(characterId) {
        syncState();
        currentScheduleCharacterId = characterId;
        const container = document.getElementById('scheduleEditorContainer');
        const emptyState = document.getElementById('scheduleEmptyState');
        const deleteBtn = document.getElementById('deleteScheduleBtn');

        if (!characterId) {
            if (container) container.style.display = 'none';
            if (emptyState) emptyState.style.display = 'block';
            if (deleteBtn) deleteBtn.style.display = 'none';
            setScheduleDirty(false);
            updateCurrentCharacterLabel();
            renderCharacterList();
            return;
        }

        if (container) container.style.display = 'block';
        if (emptyState) emptyState.style.display = 'none';
        updateCurrentCharacterLabel();

        // 确保场景数据已加载（用于日程中的场景选择下拉框）
        if (scenesData.length === 0 && tsGameId) {
            try {
                const result = await getTimeSpaceAPI().getScenes(tsGameId);
                scenesData = result.success ? (result.data || []) : [];
            } catch (err) {
                console.warn('[TimeSpace] Preload scenes for schedule error:', err);
            }
        }

        // 确保历法数据已加载（用于时辰名称）
        if (!calendarData && tsGameId) {
            try {
                const result = await getTimeSpaceAPI().getCalendar(tsGameId);
                if (result.success && result.data) calendarData = result.data;
            } catch (err) {
                console.warn('[TimeSpace] Preload calendar for schedule error:', err);
            }
        }

        // 重新注入编辑器HTML（确保结构完整）
        injectScheduleEditorHTML();

        let schedule = null;
        try {
            // 按存档隔离日程未启用（Q-B2：保持隐藏并标明未启用，不碰后端），saveId 恒不传
            const effectiveSaveId = null;
            const result = await getTimeSpaceAPI().getSchedule(characterId, tsGameId, effectiveSaveId);
            if (result.success && result.data) {
                schedule = result.data;
            }
        } catch (err) {
            console.warn('[TimeSpace] Load schedule error:', err);
        }

        // 缓存编辑数据（四层结构缺失时补默认值，不丢已存数据）
        const fallback = {
            characterId,
            characterName: findCharacterById(characterId)?.name || '',
            baseSchedule: {},
            specialSchedules: [],
            creatorLocks: [],
            relationshipModifiers: {}
        };
        const editable = schedule ? { ...schedule } : fallback;
        if (!editable.characterId) editable.characterId = characterId;
        if (!editable.characterName) editable.characterName = fallback.characterName;
        if (!editable.baseSchedule) editable.baseSchedule = {};
        if (!Array.isArray(editable.specialSchedules)) editable.specialSchedules = [];
        if (!Array.isArray(editable.creatorLocks)) editable.creatorLocks = [];
        if (!editable.relationshipModifiers) editable.relationshipModifiers = {};
        editingScheduleData = editable;

        renderScheduleBaseGrid();
        renderSpecialSchedules();
        renderCreatorLocks();
        renderRelationshipModifiers();

        // 根据是否已存在日程显示/隐藏删除按钮
        if (deleteBtn) {
            deleteBtn.style.display = schedule ? 'inline-block' : 'none';
        }
        // A1-3（2026-12-26）：新角色日程已加载，清除未保存标记
        setScheduleDirty(false);
        updateCurrentCharacterLabel();
        renderCharacterList();
    }

// ★F-8（2026-10-03·雷点名「地图有距离后，日程地点选择不能再是一个平铺下拉列表——极其难编辑也易出错」）：
//   场景选项**按丘分组**（<optgroup>·浏览器原生）——88+ 场景平铺 ⇒ 丘分组可扫。
//   ★**单一出处**（本文件三处调用点共用·判例㉑）：基础日程表/特殊日程/关系调整三处下拉同一分组口径。
//   丘名取区域节点（sceneId 三段式第三段→该区域节点的 sceneName）；组内保持 scenesData 原序（生产录入序）。
//   候批扩展（不做）：层级弹窗选器 / 选项内嵌"距当前 X 日"提示（须先定"当前位置"语义·与 T6/归途线合流时再议）。
//   ★v2（2026-10-03·雷「做了区分但不够细致」）：丘内再按**镇/场景组**细分——丘直属场景居前，
//   各镇/场景组用「── 组名 ──」分隔行（disabled·不可选·视觉分组），组内场景以全角空格缩进。
//   optgroup 不支持嵌套（浏览器硬限制）⇒ 丘=optgroup·镇/场景组=分隔行（两层结构的原生极限）。
function buildSceneOptionsGrouped() {
    const nameOf = new Map();   // sceneId → sceneName
    for (const s of scenesData) nameOf.set(s.sceneId || '', s.sceneName || s.sceneId || '');
    const regionNameOf = {};
    for (const s of scenesData) {
        const parts = (s.sceneId || '').split('/');
        if (parts.length === 3) regionNameOf[parts[2]] = s.sceneName || parts[2];   // 区域节点（丘）自身
    }
    // 丘 → { 直属: [], 镇组: Map<镇名, 场景[]> }
    const groups = new Map();
    for (const s of scenesData) {
        const parts = (s.sceneId || '').split('/');
        const regionKey = parts[2] || '';
        const g = regionNameOf[regionKey] || regionKey || '未分区';
        if (!groups.has(g)) groups.set(g, { direct: [], settlements: new Map() });
        const bucket = groups.get(g);
        if (parts.length === 3) { bucket.direct.push(s); continue; }              // 丘节点自身
        const setKey = parts[3] || '';
        const setName = nameOf.get((s.parentSettlement && String(s.parentSettlement)) || setKey)
            || nameOf.get(setKey) || setKey || '直属';
        if (!bucket.settlements.has(setName)) bucket.settlements.set(setName, []);
        bucket.settlements.get(setName).push(s);
    }
    const opt = (s, indent) => `<option value="${escapeHtml(s.sceneId || '')}">${indent}${escapeHtml(s.sceneName || s.sceneId || '')}</option>`;
    let html = '';
    for (const [gName, bucket] of groups) {
        html += `<optgroup label="${escapeHtml(gName)}">`;
        for (const s of bucket.direct) html += opt(s, '');
        for (const [setName, list] of bucket.settlements) {
            html += `<option disabled>── ${escapeHtml(setName)} ──</option>`;
            for (const s of list) html += opt(s, '　');   // 全角空格缩进（组内层级）
        }
        html += `</optgroup>`;
    }
    return html;
}

    // ==================== 场景地点卡（TD-20261230-SETTINGS-SCENE-PICKER） ====================
    // 三处地点共用「当前地点卡 + 选择地点按钮」；底层隐藏原生 select 继续承载 buildSceneOptionsGrouped() 产物与值语义。
    function getSceneIndexMap() {
        const map = new Map();
        for (const s of (Array.isArray(scenesData) ? scenesData : [])) {
            if (s && s.sceneId) map.set(s.sceneId, s);
        }
        return map;
    }

    function resolveScenePath(scene, indexMap) {
        if (!scene) return '';
        const map = indexMap || getSceneIndexMap();
        if (scene.parentRef) {
            const chain = [];
            const seen = new Set();
            let cur = map.get(scene.parentRef);
            while (cur && !seen.has(cur.sceneId) && chain.length < 30) {
                seen.add(cur.sceneId);
                chain.unshift(cur.sceneName || cur.sceneId);
                cur = cur.parentRef ? map.get(cur.parentRef) : null;
            }
            if (chain.length) return chain.join(' › ');
        }
        return scene.parentPath || '';
    }

    function resolveSceneDisplay(sceneId, indexMap) {
        if (!sceneId) return { name: '', path: '' };
        const map = indexMap || getSceneIndexMap();
        const scene = map.get(sceneId);
        if (!scene) return { name: sceneId, path: '' };
        return { name: scene.sceneName || scene.sceneId, path: resolveScenePath(scene, map) };
    }

    function updateSceneLocationFieldDisplay(field, indexMap) {
        if (!field) return;
        const select = field.querySelector('select');
        const nameEl = field.querySelector('.scene-location-name');
        const pathEl = field.querySelector('.scene-location-path');
        if (!select || !nameEl) return;
        const id = select.value || '';
        if (!id) {
            nameEl.textContent = field.dataset.sceneLocationEmpty || '未选择地点';
            nameEl.classList.add('is-empty');
            if (pathEl) {
                pathEl.textContent = '';
                pathEl.style.display = 'none';
            }
            return;
        }
        const display = resolveSceneDisplay(id, indexMap);
        nameEl.textContent = display.name;
        nameEl.classList.remove('is-empty');
        if (pathEl) {
            pathEl.textContent = display.path ? ('所属：' + display.path) : '';
            pathEl.style.display = display.path ? '' : 'none';
        }
    }

    function refreshAllSceneLocationDisplays(root) {
        const scope = root || document;
        const fields = scope.querySelectorAll('.scene-location-field');
        if (!fields.length) return;
        const indexMap = getSceneIndexMap();
        fields.forEach(field => updateSceneLocationFieldDisplay(field, indexMap));
    }

    function resolveInitialSceneParentId(sceneId) {
        const list = Array.isArray(scenesData) ? scenesData : [];
        const byId = new Map(list.map(s => [s.sceneId, s]));
        if (sceneId) {
            const current = byId.get(sceneId);
            if (current) {
                if (current.parentRef && byId.has(current.parentRef)) return current.parentRef;
                if (current.parentPath && byId.has(current.parentPath)) return current.parentPath;
                // 根场景无父级：它只在根层自身可选，重新打开定位到根层，使当前值可见并可重选
                if (!current.parentRef && !current.parentPath) return current.sceneId;
            }
        }
        // 无值（或父级不可用）时从「九丘」开始（depth 2），找不到再退根节点
        const jiuqiu = list.find(s => s.depth === 2 && (s.sceneName === '九丘' || String(s.sceneId || '').endsWith('/jiuqiu')))
            || list.find(s => s.sceneName === '九丘')
            || list.find(s => s.depth === 2)
            || list.find(s => !s.parentRef)
            || null;
        return jiuqiu ? (jiuqiu.sceneId || '') : '';
    }

    function writeScheduleSceneLocation(field, sceneId) {
        const select = field && field.querySelector('select');
        if (!select) return;
        const next = sceneId || '';
        // 同值确认不算改动：不派发 change、不标脏（反核观察①）
        if (select.value === next) {
            updateSceneLocationFieldDisplay(field);
            return;
        }
        select.value = next;
        updateSceneLocationFieldDisplay(field);
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function openScheduleScenePicker(triggerEl) {
        const field = triggerEl && triggerEl.closest ? triggerEl.closest('.scene-location-field') : null;
        if (!field) return;
        const select = field.querySelector('select');
        if (!select) return;
        if (!window.ScenePicker || typeof window.ScenePicker.open !== 'function') {
            showTsToast('场景选择器未加载', 'error');
            return;
        }
        syncState();
        const allScenes = Array.isArray(scenesData) ? scenesData : [];
        const allowClear = field.dataset.sceneLocationAllowClear === 'true';
        const currentId = select.value || '';
        window.ScenePicker.open({
            allScenes,
            candidates: allScenes,
            selectedId: currentId,
            initialParentId: resolveInitialSceneParentId(currentId),
            triggerEl,
            modalId: 'schedule-scene-picker-modal',
            idPrefix: 'schedule-scene-picker',
            classPrefix: 'scene-picker',
            dataPrefix: 'scenepicker',
            title: '选择地点',
            closeLabel: '关闭地点选择',
            upText: '← 返回上级',
            confirmText: '✓ 选这里',
            hintText: '点击卡片上的地点，再按「选这里」',
            emptyText: '这里没有可继续进入的地点',
            parentSubText: '进入此区域 →',
            showClear: allowClear,
            clearText: '清空（不变）',
            resolvePath: (scene) => resolveScenePath(scene),
            onConfirm: (sceneId) => writeScheduleSceneLocation(field, sceneId),
            onClear: () => writeScheduleSceneLocation(field, '')
        });
    }

    function bindSceneModalLocationPickers(rootEl) {
        if (!rootEl || rootEl.dataset.scenePickerBound) return;
        rootEl.dataset.scenePickerBound = '1';
        rootEl.addEventListener('click', (e) => {
            const pickBtn = e.target.closest('[data-action="pickSceneLocation"]');
            if (!pickBtn || !rootEl.contains(pickBtn)) return;
            e.preventDefault();
            openScheduleScenePicker(pickBtn);
        });
    }

    function renderScheduleBaseGrid() {
        const tbody = document.querySelector('#scheduleTable tbody');
        if (!tbody) return;

        const baseSchedule = editingScheduleData?.baseSchedule || {};
        const getHourData = (hourIndex) => {
            const key = String(hourIndex);
            if (baseSchedule instanceof Map) {
                return baseSchedule.get(key) || {};
            }
            return baseSchedule[key] || {};
        };

        const sceneOptions = buildSceneOptionsGrouped();   // ★F-8：按丘分组（单一出处·三处共用）

        const hourNames = calendarData?.timeUnits?.hour?.hours || [];
        const hoursPerDay = calendarData?.timeUnits?.hour?.hoursPerDay || 12;

        tbody.innerHTML = Array.from({ length: hoursPerDay }, (_, i) => {
            const hd = getHourData(i);
            const hourName = hourNames[i]?.name || `时辰${i}`;
            const interactableOptions = [
                { value: 'true', label: '可直接对话' },
                { value: 'false', label: '不可交互' },
                { value: 'knock', label: '需敲门/触发' }
            ];
            const interactVal = hd.interactable === true ? 'true' : hd.interactable === false ? 'false' : (hd.interactable || 'true');

            return `
                <tr data-schedule-hour="${i}">
                    <td style="white-space: nowrap;">
                        <strong>${hourName}</strong>
                        <div style="font-size: 11px; color: var(--text-secondary);">索引 ${i}</div>
                    </td>
                    <td>
                        <div class="scene-location-field" data-scene-location-field="base" data-scene-location-empty="未选择地点">
                            <div class="scene-location-card">
                                <div class="scene-location-name is-empty">未选择地点</div>
                                <div class="scene-location-path" style="display:none;"></div>
                            </div>
                            <button type="button" class="btn btn-sm btn-secondary scene-location-pick" data-action="pickSceneLocation" title="选择地点" aria-label="选择地点">🗺 选择地点</button>
                            <select class="form-select schedule-location scene-location-native" style="display:none;" aria-hidden="true" tabindex="-1">
                                <option value="">请选择场景...</option>
                                ${sceneOptions}
                            </select>
                        </div>
                    </td>
                    <td><input type="text" class="form-input schedule-activity" value="${escapeHtml(hd.activity || '')}" placeholder="活动描述" style="width: 120px;"></td>
                    <td>
                        <select class="form-select schedule-interactable" style="width: 120px;">
                            ${interactableOptions.map(o => `<option value="${o.value}" ${interactVal === o.value ? 'selected' : ''}>${o.label}</option>`).join('')}
                        </select>
                    </td>
                    <td><input type="text" class="form-input schedule-context" value="${escapeHtml(hd.dialogueContext || '')}" placeholder="角色见到玩家时的反应..." style="min-width: 180px;"></td>
                </tr>
            `;
        }).join('');

        // 回填位置选择
        Array.from({ length: hoursPerDay }, (_, i) => {
            const hd = getHourData(i);
            const row = tbody.querySelector(`tr[data-schedule-hour="${i}"]`);
            if (row && hd.location) {
                const sel = row.querySelector('.schedule-location');
                if (sel) sel.value = hd.location;
            }
        });
        refreshAllSceneLocationDisplays(tbody);
    }

    // ===== 特殊日程编辑器 =====
    function renderSpecialSchedules() {
        const container = document.getElementById('specialSchedulesList');
        if (!container) return;

        const specials = editingScheduleData?.specialSchedules || [];
        if (specials.length === 0) {
            container.innerHTML = `
                <div class="empty-state" style="padding: 30px;">
                    <div class="empty-icon">🎭</div>
                    <div class="empty-title">暂无特殊日程</div>
                    <div class="empty-desc">点击"添加特殊日程"创建事件覆盖规则</div>
                </div>
            `;
            return;
        }

        container.innerHTML = specials.map((s, idx) => `
            <div style="border: 1px solid var(--border); border-radius: 8px; padding: 16px; margin-bottom: 12px; background: rgba(79,70,229,0.05);">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
                    <div style="font-weight:600;color:#818cf8;">${escapeHtml(s.name || `特殊日程 ${idx + 1}`)}</div>
                    <div style="display:flex;gap:8px;">
                        <button type="button" class="btn btn-sm btn-secondary" data-action="editSpecialSchedule" data-schedule-idx="${idx}" title="编辑特殊日程：${escapeAttr(s.name || `特殊日程 ${idx + 1}`)}" aria-label="编辑特殊日程">编辑</button>
                        <button type="button" class="btn btn-sm btn-danger" data-action="deleteSpecialSchedule" data-schedule-idx="${idx}" title="删除特殊日程：${escapeAttr(s.name || `特殊日程 ${idx + 1}`)}" aria-label="删除特殊日程">删除</button>
                    </div>
                </div>
                <div style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">
                    <span style="display:inline-block;margin-right:16px;">📌 事件ID: <code>${escapeHtml(s.condition?.mainEventId || '')}</code></span>
                    <span style="display:inline-block;margin-right:16px;">阶段: ${escapeHtml(s.condition?.phase || '')}</span>
                    <span style="display:inline-block;">优先级: ${s.priority || 80}</span>
                </div>
                <div style="font-size:13px;">
                    覆盖时辰: ${Object.keys(s.override || {}).length} 个
                </div>
            </div>
        `).join('');
    }

    function addSpecialSchedule() {
        const specials = editingScheduleData?.specialSchedules || [];
        specials.push({
            scheduleId: 'special_' + Date.now(),
            name: '新建特殊日程',
            condition: { mainEventId: '', phase: '' },
            override: {},
            priority: 80
        });
        editingScheduleData.specialSchedules = specials;
        renderSpecialSchedules();
        setScheduleDirty(true);
        editSpecialSchedule(specials.length - 1);
    }

    function editSpecialSchedule(idx) {
        const s = editingScheduleData?.specialSchedules?.[idx];
        if (!s) return;

        const hoursPerDay = calendarData?.timeUnits?.hour?.hoursPerDay || 12;
        const hourNames = calendarData?.timeUnits?.hour?.hours || [];
        const sceneOptions = buildSceneOptionsGrouped();   // ★F-8：按丘分组（单一出处·三处共用）

        // 构建override编辑表格
        let overrideHtml = '';
        for (let i = 0; i < hoursPerDay; i++) {
            const ov = s.override?.[String(i)] || {};
            const hourName = hourNames[i]?.name || `时辰${i}`;
            overrideHtml += `
                <tr data-special-hour="${i}">
                    <td>${hourName}</td>
                    <td>
                        <div class="scene-location-field" data-scene-location-field="override" data-scene-location-empty="不变" data-scene-location-allow-clear="true">
                            <div class="scene-location-card">
                                <div class="scene-location-name is-empty">不变</div>
                                <div class="scene-location-path" style="display:none;"></div>
                            </div>
                            <button type="button" class="btn btn-sm btn-secondary scene-location-pick" data-action="pickSceneLocation" title="选择地点" aria-label="选择地点">🗺 选择地点</button>
                            <select class="form-select special-loc scene-location-native" style="display:none;" aria-hidden="true" tabindex="-1"><option value="">不变</option>${sceneOptions}</select>
                        </div>
                    </td>
                    <td><input type="text" class="form-input special-act" value="${escapeHtml(ov.activity || '')}" placeholder="不变" style="width:100px;"></td>
                    <td>
                        <select class="form-select special-interact" style="width:110px;">
                            <option value="">不变</option>
                            <option value="true" ${ov.interactable === true ? 'selected' : ''}>可交互</option>
                            <option value="false" ${ov.interactable === false ? 'selected' : ''}>不可交互</option>
                            <option value="knock" ${ov.interactable === 'knock' ? 'selected' : ''}>需敲门</option>
                        </select>
                    </td>
                    <td><input type="text" class="form-input special-ctx" value="${escapeHtml(ov.dialogueContext || '')}" placeholder="不变" style="min-width:120px;"></td>
                </tr>
            `;
        }

        // 回填位置
        setTimeout(() => {
            for (let i = 0; i < hoursPerDay; i++) {
                const ov = s.override?.[String(i)] || {};
                const row = document.querySelector(`#specialOverrideTable tr[data-special-hour="${i}"]`);
                if (row && ov.location) {
                    row.querySelector('.special-loc').value = ov.location;
                }
            }
            refreshAllSceneLocationDisplays(document.getElementById('specialScheduleModalOverlay'));
        }, 0);

        const modalHtml = `
            <div class="modal-header">
                <h3 class="modal-title">编辑特殊日程</h3>
                <button class="modal-close" data-modal-close>&times;</button>
            </div>
            <div class="modal-body">
                <div class="form-group">
                    <label class="form-label">日程名称</label>
                    <input type="text" class="form-input" id="specialName" value="${escapeHtml(s.name || '')}">
                </div>
                <div class="form-row" style="display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 15px; margin-top: 15px;">
                    <div class="form-group">
                        <label class="form-label">触发事件ID</label>
                        <input type="text" class="form-input" id="specialEventId" value="${escapeHtml(s.condition?.mainEventId || '')}" placeholder="如：shoutu_dadian">
                    </div>
                    <div class="form-group">
                        <label class="form-label">阶段</label>
                        <input type="text" class="form-input" id="specialPhase" value="${escapeHtml(s.condition?.phase || '')}" placeholder="如：phase1">
                    </div>
                    <div class="form-group">
                        <label class="form-label">优先级</label>
                        <input type="number" class="form-input" id="specialPriority" value="${s.priority || 80}" min="0" max="1000">
                    </div>
                </div>
                <div style="margin-top: 20px;">
                    <div style="font-weight: 600; margin-bottom: 10px;">时辰覆盖</div>
                    <div class="table-container">
                        <table class="table" id="specialOverrideTable">
                            <thead><tr><th>时辰</th><th>位置</th><th>活动</th><th>可交互</th><th>对话上下文</th></tr></thead>
                            <tbody>${overrideHtml}</tbody>
                        </table>
                    </div>
                </div>
            </div>
            <div class="modal-footer">
                <button class="btn btn-secondary" data-modal-close>取消</button>
                <button class="btn btn-primary" data-modal-save>保存</button>
            </div>
        `;

        if (typeof ModalManager !== 'undefined') {
            const openedModal = ModalManager.open({
                id: 'specialScheduleModalOverlay',
                html: modalHtml,
                size: 'lg',
                context: { idx },
                onSave: ({ idx }) => saveSpecialSchedule(idx)
            });
            if (openedModal && openedModal.content) bindSceneModalLocationPickers(openedModal.content);
        } else {
            console.warn('[TimeSpace] ModalManager 未加载，无法打开特殊日程对话框');
        }
    }

    function closeSpecialScheduleModal() {
        const overlay = document.getElementById('specialScheduleModalOverlay');
        if (overlay) overlay.remove();
    }

    function saveSpecialSchedule(idx) {
        const specials = editingScheduleData?.specialSchedules || [];
        if (!specials[idx]) return;

        const name = document.getElementById('specialName')?.value.trim() || '未命名';
        const mainEventId = document.getElementById('specialEventId')?.value.trim() || '';
        const phase = document.getElementById('specialPhase')?.value.trim() || '';
        const priority = parseInt(document.getElementById('specialPriority')?.value) || 80;

        const override = {};
        const hoursPerDay = calendarData?.timeUnits?.hour?.hoursPerDay || 12;
        for (let i = 0; i < hoursPerDay; i++) {
            const row = document.querySelector(`#specialOverrideTable tr[data-special-hour="${i}"]`);
            if (!row) continue;
            const loc = row.querySelector('.special-loc')?.value || '';
            const act = row.querySelector('.special-act')?.value.trim() || '';
            const interactRaw = row.querySelector('.special-interact')?.value || '';
            const ctx = row.querySelector('.special-ctx')?.value.trim() || '';

            if (!loc && !act && !interactRaw && !ctx) continue;

            let interactable;
            if (interactRaw === 'true') interactable = true;
            else if (interactRaw === 'false') interactable = false;
            else if (interactRaw === 'knock') interactable = 'knock';
            else interactable = undefined;

            override[String(i)] = {};
            if (loc) override[String(i)].location = loc;
            if (act) override[String(i)].activity = act;
            if (interactRaw) override[String(i)].interactable = interactable;
            if (ctx) override[String(i)].dialogueContext = ctx;
        }

        specials[idx] = {
            ...specials[idx],
            name,
            condition: { mainEventId, phase },
            override,
            priority
        };

        setScheduleDirty(true);
        closeSpecialScheduleModal();
        renderSpecialSchedules();
        showTsToast('特殊日程已更新，保存后生效', 'success');
    }

    function deleteSpecialSchedule(idx) {
        const special = editingScheduleData?.specialSchedules?.[idx];
        if (!special) return;
        const name = special.name || `特殊日程 ${idx + 1}`;
        if (!confirm(`确定删除特殊日程「${name}」吗？`)) return;
        editingScheduleData.specialSchedules.splice(idx, 1);
        renderSpecialSchedules();
        setScheduleDirty(true);
    }

    // ===== 创作者锁定编辑器 =====
    function renderCreatorLocks() {
        const container = document.getElementById('creatorLocksList');
        if (!container) return;

        const locks = editingScheduleData?.creatorLocks || [];
        if (locks.length === 0) {
            container.innerHTML = `
                <div class="empty-state" style="padding: 30px;">
                    <div class="empty-icon">🔒</div>
                    <div class="empty-title">暂无创作者锁定</div>
                    <div class="empty-desc">点击"添加锁定"强制固定角色某时段的位置</div>
                </div>
            `;
            return;
        }

        container.innerHTML = locks.map((lock, idx) => `
            <div style="border: 1px solid var(--border); border-radius: 8px; padding: 16px; margin-bottom: 12px; background: rgba(231,76,60,0.05);">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                    <div style="font-weight:600;color:#e74c3c;">📅 ${escapeHtml(lock.date || '')} · ${(lock.hours || []).map(h => `时辰${h}`).join(', ')}</div>
                    <div style="display:flex;gap:8px;">
                        <button type="button" class="btn btn-sm btn-secondary" data-action="editCreatorLock" data-lock-idx="${idx}" title="编辑锁定：${escapeAttr(lock.date || '未填日期')}" aria-label="编辑创作者锁定">编辑</button>
                        <button type="button" class="btn btn-sm btn-danger" data-action="deleteCreatorLock" data-lock-idx="${idx}" title="删除锁定：${escapeAttr(lock.date || '未填日期')}" aria-label="删除创作者锁定">删除</button>
                    </div>
                </div>
                <div style="font-size:13px;color:var(--text-secondary);">${escapeHtml(lock.reason || '无原因')}</div>
            </div>
        `).join('');
    }

    function addCreatorLock() {
        const locks = editingScheduleData?.creatorLocks || [];
        locks.push({ date: '', hours: [], reason: '' });
        editingScheduleData.creatorLocks = locks;
        renderCreatorLocks();
        setScheduleDirty(true);
        editCreatorLock(locks.length - 1);
    }

    function editCreatorLock(idx) {
        const lock = editingScheduleData?.creatorLocks?.[idx];
        if (!lock) return;

        const hoursPerDay = calendarData?.timeUnits?.hour?.hoursPerDay || 12;
        const hourNames = calendarData?.timeUnits?.hour?.hours || [];
        const hourCheckboxes = Array.from({ length: hoursPerDay }, (_, i) => {
            const name = hourNames[i]?.name || `时辰${i}`;
            const checked = (lock.hours || []).includes(i) ? 'checked' : '';
            return `
                <label style="display:flex;align-items:center;gap:6px;padding:6px 10px;background:rgba(138,109,59,0.08);border-radius:6px;cursor:pointer;font-size:13px;">
                    <input type="checkbox" value="${i}" class="lock-hour-check" ${checked}>
                    ${name}
                </label>
            `;
        }).join('');

        const modalHtml = `
            <div class="modal-header">
                <h3 class="modal-title">编辑创作者锁定</h3>
                <button class="modal-close" data-modal-close>&times;</button>
            </div>
            <div class="modal-body">
                <div class="form-group">
                    <label class="form-label">日期 <span style="color:#e74c3c;">*</span></label>
                    <input type="text" class="form-input" id="lockDate" value="${escapeHtml(lock.date || '')}" placeholder="如：3421-3-15（YYYY-M-D）">
                    <p class="form-hint">格式：年-月-日，如 3421-3-15</p>
                </div>
                <div class="form-group" style="margin-top:15px;">
                    <label class="form-label">锁定时辰 <span style="color:#e74c3c;">*</span></label>
                    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:8px;">${hourCheckboxes}</div>
                </div>
                <div class="form-group" style="margin-top:15px;">
                    <label class="form-label">锁定原因</label>
                    <input type="text" class="form-input" id="lockReason" value="${escapeHtml(lock.reason || '')}" placeholder="如：收徒大典当日，角色必须在场">
                </div>
            </div>
            <div class="modal-footer">
                <button class="btn btn-secondary" data-modal-close>取消</button>
                <button class="btn btn-primary" data-modal-save>保存</button>
            </div>
        `;

        if (typeof ModalManager !== 'undefined') {
            ModalManager.open({
                id: 'creatorLockModalOverlay',
                html: modalHtml,
                size: 'md',
                context: { idx },
                onSave: ({ idx }) => saveCreatorLock(idx)
            });
        } else {
            console.warn('[TimeSpace] ModalManager 未加载，无法打开创作者锁定对话框');
        }
    }

    function closeCreatorLockModal() {
        const overlay = document.getElementById('creatorLockModalOverlay');
        if (overlay) overlay.remove();
    }

    function saveCreatorLock(idx) {
        const locks = editingScheduleData?.creatorLocks || [];
        if (!locks[idx]) return;

        const date = document.getElementById('lockDate')?.value.trim() || '';
        const reason = document.getElementById('lockReason')?.value.trim() || '';
        const hours = Array.from(document.querySelectorAll('.lock-hour-check:checked')).map(cb => parseInt(cb.value));

        if (!date) {
            showTsToast('日期不能为空', 'error');
            return;
        }
        if (hours.length === 0) {
            showTsToast('至少选择一个时辰', 'error');
            return;
        }

        locks[idx] = { date, hours, reason };
        setScheduleDirty(true);
        closeCreatorLockModal();
        renderCreatorLocks();
        showTsToast('创作者锁定已更新，保存后生效', 'success');
    }

    function deleteCreatorLock(idx) {
        const lock = editingScheduleData?.creatorLocks?.[idx];
        if (!lock) return;
        const label = `${lock.date || '未填日期'}${lock.reason ? ' · ' + lock.reason : ''}`;
        if (!confirm(`确定删除锁定记录「${label}」吗？`)) return;
        editingScheduleData.creatorLocks.splice(idx, 1);
        renderCreatorLocks();
        setScheduleDirty(true);
    }

    // ===== 关系动态编辑器 =====
    function renderRelationshipModifiers() {
        const container = document.getElementById('relationshipModifiersList');
        if (!container) return;

        const modifiers = editingScheduleData?.relationshipModifiers || {};
        const keys = Object.keys(modifiers);
        if (keys.length === 0) {
            container.innerHTML = `
                <div class="empty-state" style="padding: 30px;">
                    <div class="empty-icon">💕</div>
                    <div class="empty-title">暂无关系动态覆盖</div>
                    <div class="empty-desc">点击"添加关系类型"配置好感度等关系阈值覆盖</div>
                </div>
            `;
            return;
        }

        container.innerHTML = keys.map((key, idx) => {
            const mod = modifiers[key];
            const hourCount = Object.keys(mod.modifier || {}).length;
            return `
                <div style="border: 1px solid var(--border); border-radius: 8px; padding: 16px; margin-bottom: 12px; background: rgba(16,185,129,0.05);">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                        <div style="font-weight:600;color:#34d399;">${escapeHtml(key)} · 阈值 ${mod.threshold || 0}</div>
                        <div style="display:flex;gap:8px;">
                            <button type="button" class="btn btn-sm btn-secondary" data-action="editRelationshipModifier" data-rel-key="${escapeAttr(key)}" title="编辑关系动态：${escapeAttr(key)}" aria-label="编辑关系动态">编辑</button>
                            <button type="button" class="btn btn-sm btn-danger" data-action="deleteRelationshipModifier" data-rel-key="${escapeAttr(key)}" title="删除关系动态：${escapeAttr(key)}" aria-label="删除关系动态">删除</button>
                        </div>
                    </div>
                    <div style="font-size:13px;color:var(--text-secondary);">覆盖时辰: ${hourCount} 个</div>
                </div>
            `;
        }).join('');
    }

    function addRelationshipModifier() {
        const type = prompt('请输入关系类型名称（如：favor、trust、familiarity）：', 'favor');
        if (!type) return;
        if (!editingScheduleData.relationshipModifiers) editingScheduleData.relationshipModifiers = {};
        editingScheduleData.relationshipModifiers[type] = {
            threshold: 70,
            modifier: {}
        };
        setScheduleDirty(true);
        renderRelationshipModifiers();
        editRelationshipModifier(type);
    }

    function editRelationshipModifier(type) {
        const mod = editingScheduleData?.relationshipModifiers?.[type];
        if (!mod) return;

        const hoursPerDay = calendarData?.timeUnits?.hour?.hoursPerDay || 12;
        const hourNames = calendarData?.timeUnits?.hour?.hours || [];
        const sceneOptions = buildSceneOptionsGrouped();   // ★F-8：按丘分组（单一出处·三处共用）

        let modifierHtml = '';
        for (let i = 0; i < hoursPerDay; i++) {
            const ov = mod.modifier?.[String(i)] || {};
            const hourName = hourNames[i]?.name || `时辰${i}`;
            modifierHtml += `
                <tr data-rel-hour="${i}">
                    <td>${hourName}</td>
                    <td>
                        <div class="scene-location-field" data-scene-location-field="override" data-scene-location-empty="不变" data-scene-location-allow-clear="true">
                            <div class="scene-location-card">
                                <div class="scene-location-name is-empty">不变</div>
                                <div class="scene-location-path" style="display:none;"></div>
                            </div>
                            <button type="button" class="btn btn-sm btn-secondary scene-location-pick" data-action="pickSceneLocation" title="选择地点" aria-label="选择地点">🗺 选择地点</button>
                            <select class="form-select rel-loc scene-location-native" style="display:none;" aria-hidden="true" tabindex="-1"><option value="">不变</option>${sceneOptions}</select>
                        </div>
                    </td>
                    <td><input type="text" class="form-input rel-act" value="${escapeHtml(ov.activity || '')}" placeholder="不变" style="width:100px;"></td>
                    <td>
                        <select class="form-select rel-interact" style="width:110px;">
                            <option value="">不变</option>
                            <option value="true" ${ov.interactable === true ? 'selected' : ''}>可交互</option>
                            <option value="false" ${ov.interactable === false ? 'selected' : ''}>不可交互</option>
                            <option value="knock" ${ov.interactable === 'knock' ? 'selected' : ''}>需敲门</option>
                        </select>
                    </td>
                    <td><input type="text" class="form-input rel-ctx" value="${escapeHtml(ov.dialogueContext || '')}" placeholder="不变" style="min-width:120px;"></td>
                </tr>
            `;
        }

        setTimeout(() => {
            for (let i = 0; i < hoursPerDay; i++) {
                const ov = mod.modifier?.[String(i)] || {};
                const row = document.querySelector(`#relationshipModifierTable tr[data-rel-hour="${i}"]`);
                if (row && ov.location) {
                    row.querySelector('.rel-loc').value = ov.location;
                }
            }
            refreshAllSceneLocationDisplays(document.getElementById('relationshipModalOverlay'));
        }, 0);

        const modalHtml = `
            <div class="modal-header">
                <h3 class="modal-title">编辑关系动态：${escapeHtml(type)}</h3>
                <button class="modal-close" data-modal-close>&times;</button>
            </div>
            <div class="modal-body">
                <div class="form-group">
                    <label class="form-label">阈值（达到此数值时触发覆盖）</label>
                    <input type="number" class="form-input" id="relThreshold" value="${mod.threshold || 70}" min="0" max="100">
                    <p class="form-hint">当玩家与角色的该关系值 ≥ 阈值时，以下日程覆盖生效</p>
                </div>
                <div style="margin-top: 20px;">
                    <div style="font-weight: 600; margin-bottom: 10px;">时辰覆盖</div>
                    <div class="table-container">
                        <table class="table" id="relationshipModifierTable">
                            <thead><tr><th>时辰</th><th>位置</th><th>活动</th><th>可交互</th><th>对话上下文</th></tr></thead>
                            <tbody>${modifierHtml}</tbody>
                        </table>
                    </div>
                </div>
            </div>
            <div class="modal-footer">
                <button class="btn btn-secondary" data-modal-close>取消</button>
                <button class="btn btn-primary" data-modal-save>保存</button>
            </div>
        `;

        if (typeof ModalManager !== 'undefined') {
            const openedModal = ModalManager.open({
                id: 'relationshipModalOverlay',
                html: modalHtml,
                size: 'lg',
                context: { type },
                onSave: ({ type }) => saveRelationshipModifier(type)
            });
            if (openedModal && openedModal.content) bindSceneModalLocationPickers(openedModal.content);
        } else {
            console.warn('[TimeSpace] ModalManager 未加载，无法打开关系动态对话框');
        }
    }

    function closeRelationshipModal() {
        const overlay = document.getElementById('relationshipModalOverlay');
        if (overlay) overlay.remove();
    }

    function saveRelationshipModifier(type) {
        const mod = editingScheduleData?.relationshipModifiers?.[type];
        if (!mod) return;

        const threshold = parseInt(document.getElementById('relThreshold')?.value) || 0;
        const modifier = {};
        const hoursPerDay = calendarData?.timeUnits?.hour?.hoursPerDay || 12;

        for (let i = 0; i < hoursPerDay; i++) {
            const row = document.querySelector(`#relationshipModifierTable tr[data-rel-hour="${i}"]`);
            if (!row) continue;
            const loc = row.querySelector('.rel-loc')?.value || '';
            const act = row.querySelector('.rel-act')?.value.trim() || '';
            const interactRaw = row.querySelector('.rel-interact')?.value || '';
            const ctx = row.querySelector('.rel-ctx')?.value.trim() || '';

            if (!loc && !act && !interactRaw && !ctx) continue;

            let interactable;
            if (interactRaw === 'true') interactable = true;
            else if (interactRaw === 'false') interactable = false;
            else if (interactRaw === 'knock') interactable = 'knock';
            else interactable = undefined;

            modifier[String(i)] = {};
            if (loc) modifier[String(i)].location = loc;
            if (act) modifier[String(i)].activity = act;
            if (interactRaw) modifier[String(i)].interactable = interactable;
            if (ctx) modifier[String(i)].dialogueContext = ctx;
        }

        editingScheduleData.relationshipModifiers[type] = { threshold, modifier };
        setScheduleDirty(true);
        closeRelationshipModal();
        renderRelationshipModifiers();
        showTsToast('关系动态已更新，保存后生效', 'success');
    }

    function deleteRelationshipModifier(type) {
        const modifier = editingScheduleData?.relationshipModifiers?.[type];
        if (!modifier) return;
        const threshold = modifier.threshold != null ? modifier.threshold : 0;
        if (!confirm(`确定删除关系动态「${type}」（阈值 ${threshold}）吗？`)) return;
        delete editingScheduleData.relationshipModifiers[type];
        renderRelationshipModifiers();
        setScheduleDirty(true);
    }

    // ===== 日程统一保存 =====
    // B2（2026-12-30）：保存前轻校验——对明显破坏给出提示（确认后仍可保存，不阻断合理输入）
    function collectUnknownSceneLocations(data) {
        if (!Array.isArray(scenesData) || scenesData.length === 0) return [];
        const known = new Set(scenesData.map(scene => scene.sceneId).filter(Boolean));
        const unknown = new Set();
        const checkHourData = (hourData) => {
            const loc = hourData && hourData.location;
            if (loc && !known.has(loc)) unknown.add(loc);
        };
        Object.values(data.baseSchedule || {}).forEach(checkHourData);
        (data.specialSchedules || []).forEach(s => Object.values(s && s.override || {}).forEach(checkHourData));
        Object.values(data.relationshipModifiers || {}).forEach(m => Object.values(m && m.modifier || {}).forEach(checkHourData));
        return Array.from(unknown);
    }

    function validateScheduleBeforeSave(data) {
        const issues = [];
        const unknownLocations = collectUnknownSceneLocations(data);
        if (unknownLocations.length) {
            issues.push(`以下位置引用了不在当前场景列表中的场景：${unknownLocations.join('、')}`);
        }
        const incompleteLocks = (data.creatorLocks || []).filter(lock =>
            !lock || !String(lock.date || '').trim() || !(Array.isArray(lock.hours) && lock.hours.length));
        if (incompleteLocks.length) {
            issues.push(`有 ${incompleteLocks.length} 条创作者锁定缺少日期或时辰`);
        }
        const unnamedSpecials = (data.specialSchedules || []).filter(s => !s || !String(s.name || '').trim());
        if (unnamedSpecials.length) {
            issues.push(`有 ${unnamedSpecials.length} 条特殊日程未填写名称`);
        }
        return issues;
    }

    async function saveScheduleConfig() {
        syncState();
        if (scheduleSaving) return;
        if (!tsGameId) {
            showTsToast('请先保存游戏后再配置日程', 'error');
            return;
        }
        if (!currentScheduleCharacterId) {
            showTsToast('请先选择角色', 'error');
            return;
        }

        const charName = findCharacterById(currentScheduleCharacterId)?.name || editingScheduleData?.characterName || '';
        const baseSchedule = {};
        const hoursPerDay = calendarData?.timeUnits?.hour?.hoursPerDay || 12;

        for (let i = 0; i < hoursPerDay; i++) {
            const row = document.querySelector(`#scheduleTable tbody tr[data-schedule-hour="${i}"]`);
            if (!row) continue;
            const location = row.querySelector('.schedule-location')?.value.trim() || '';
            const activity = row.querySelector('.schedule-activity')?.value.trim() || '';
            const interactableRaw = row.querySelector('.schedule-interactable')?.value || 'true';
            const dialogueContext = row.querySelector('.schedule-context')?.value.trim() || '';

            let interactable;
            if (interactableRaw === 'true') interactable = true;
            else if (interactableRaw === 'false') interactable = false;
            else interactable = interactableRaw;

            baseSchedule[String(i)] = { location, activity, interactable, dialogueContext };
        }

        const data = {
            characterId: currentScheduleCharacterId,
            characterName: charName,
            baseSchedule,
            specialSchedules: editingScheduleData?.specialSchedules || [],
            creatorLocks: editingScheduleData?.creatorLocks || [],
            relationshipModifiers: editingScheduleData?.relationshipModifiers || {}
        };

        const issues = validateScheduleBeforeSave(data);
        if (issues.length) {
            const ok = confirm('保存前请留意：\n· ' + issues.join('\n· ') + '\n\n仍要保存吗？');
            if (!ok) return;
        }

        scheduleSaving = true;
        try {
            const result = await getTimeSpaceAPI().saveSchedule(currentScheduleCharacterId, tsGameId, null, data);
            if (result && result.success) {
                showTsToast(result.message || '角色日程已保存', 'success');
                const saved = (result.data && typeof result.data === 'object') ? result.data : {};
                editingScheduleData = {
                    ...editingScheduleData,
                    ...saved,
                    baseSchedule: saved.baseSchedule || data.baseSchedule,
                    specialSchedules: Array.isArray(saved.specialSchedules) ? saved.specialSchedules : data.specialSchedules,
                    creatorLocks: Array.isArray(saved.creatorLocks) ? saved.creatorLocks : data.creatorLocks,
                    relationshipModifiers: saved.relationshipModifiers || data.relationshipModifiers
                };
                setScheduleDirty(false);
                updateCurrentCharacterLabel();
                renderCharacterList();
            } else {
                showTsToast((result && result.message) || '保存失败', 'error');
            }
        } catch (err) {
            console.error('[TimeSpace] Save schedule error:', err);
            showTsToast('保存失败：' + (err.message || '网络错误'), 'error');
        } finally {
            scheduleSaving = false;
        }
    }

    async function deleteCurrentSchedule() {
        syncState();
        if (!tsGameId || !currentScheduleCharacterId) {
            showTsToast('请先选择角色', 'warning');
            return;
        }
        const charName = findCharacterById(currentScheduleCharacterId)?.name || editingScheduleData?.characterName || '该角色';
        if (!confirm(`确定要删除角色「${charName}」的日程配置吗？此操作不可撤销。`)) return;
        try {
            const result = await getTimeSpaceAPI().deleteSchedule(currentScheduleCharacterId, tsGameId, null);
            if (result && result.success) {
                showTsToast('角色日程已删除', 'success');
                editingScheduleData = null;
                currentScheduleCharacterId = null;
                const deleteBtn = document.getElementById('deleteScheduleBtn');
                if (deleteBtn) deleteBtn.style.display = 'none';
                renderScheduleBaseGrid();
                renderSpecialSchedules();
                renderCreatorLocks();
                renderRelationshipModifiers();
                const container = document.getElementById('scheduleEditorContainer');
                if (container) container.style.display = 'none';
                const emptyState = document.getElementById('scheduleEmptyState');
                if (emptyState) emptyState.style.display = 'block';
                setScheduleDirty(false);
                updateCurrentCharacterLabel();
                renderCharacterList();
            } else {
                showTsToast((result && result.message) || '删除失败', 'error');
            }
        } catch (err) {
            console.error('[TimeSpace] Delete schedule error:', err);
            showTsToast('删除失败', 'error');
        }
    }

    // ==================== 模板应用（二期接入） ====================
    async function applyScheduleTemplate() {
        syncState();
        if (!tsGameId) {
            showTsToast('请先选择游戏', 'error');
            return;
        }
        if (!currentScheduleCharacterId) {
            showTsToast('请先选择角色', 'error');
            return;
        }

        let templates = [];
        try {
            const result = await window.API.get(`/games/${tsGameId}/schedule-templates`);
            templates = result.success ? (result.data?.templates || []) : [];
        } catch (err) {
            console.error('[ScheduleEditor] Load templates error:', err);
            showTsToast('加载模板列表失败', 'error');
            return;
        }

        if (templates.length === 0) {
            showTsToast('暂无可用模板', 'info');
            return;
        }

        const templateOptionsHtml = templates.map((t, i) => `
            <label style="display:block;padding:12px;border:1px solid var(--border);border-radius:6px;margin-bottom:8px;cursor:pointer;transition:border-color 0.15s;">
                <input type="radio" name="templateRadio" value="${escapeHtml(t.templateId)}" ${i === 0 ? 'checked' : ''} style="margin-right:8px;">
                <strong>${escapeHtml(t.name)}</strong>
                ${t.description ? `<div style="font-size:12px;color:var(--text-secondary);margin-top:4px;margin-left:24px;">${escapeHtml(t.description)}</div>` : ''}
                ${t.tags && t.tags.length ? `<div style="margin-top:6px;margin-left:24px;">${t.tags.map(tag => `<span class="tag" style="font-size:11px;padding:2px 8px;border-radius:10px;background:var(--bg-secondary);margin-right:4px;">${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
            </label>
        `).join('');

        const modalHtml = `
            <div class="modal-header">
                <h3 class="modal-title">📋 应用日程模板</h3>
                <button class="modal-close" data-modal-close>&times;</button>
            </div>
            <div class="modal-body">
                <p style="font-size:13px;color:var(--text-secondary);margin-bottom:16px;">
                    选择一个内置模板，快速填充当前角色「${escapeHtml(charactersList.find(c => (c._id || c.id) === currentScheduleCharacterId)?.name || '')}」的基础日程。
                </p>
                <div class="form-group">
                    <label class="form-label">选择模板</label>
                    ${templateOptionsHtml}
                </div>
                <div class="form-group" style="margin-top:16px;">
                    <label class="form-label">应用模式</label>
                    <select class="form-input" id="templateApplyMode">
                        <option value="fill_empty">仅填充空时辰（保留已有配置）</option>
                        <option value="overwrite">覆盖所有时辰（替换全部配置）</option>
                    </select>
                </div>
            </div>
            <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;margin-top:20px;">
                <button class="btn btn-secondary" data-modal-close>取消</button>
                <button class="btn btn-primary" data-modal-save>应用模板</button>
            </div>
        `;

        if (typeof ModalManager === 'undefined') {
            showTsToast('弹窗组件未加载', 'error');
            return;
        }

        const modal = ModalManager.open({
            id: 'scheduleTemplateModalOverlay',
            html: modalHtml,
            size: 'md',
            onSave: async () => {
                const selected = document.querySelector('input[name="templateRadio"]:checked');
                if (!selected) {
                    showTsToast('请选择一个模板', 'error');
                    return;
                }
                const templateId = selected.value;
                const mode = document.getElementById('templateApplyMode')?.value || 'fill_empty';
                const effectiveSaveId = null; // 按存档隔离日程未启用（Q-B2）
                const targetName = findCharacterById(currentScheduleCharacterId)?.name || '';
                const confirmMsg = mode === 'overwrite'
                    ? `覆盖模式将替换角色「${targetName}」所有时辰的现有日程，确定继续？`
                    : `确认应用模板到角色「${targetName}」？`;
                if (!confirm(confirmMsg)) return;

                try {
                    const result = await window.API.post(
                        `/games/${tsGameId}/schedule-templates/apply`,
                        {
                            templateId,
                            characterIds: [currentScheduleCharacterId],
                            saveId: effectiveSaveId,
                            mode
                        }
                    );

                    if (result.success) {
                        modal.close();
                        const applied = result.data?.applied?.length || 0;
                        const skipped = result.data?.skipped?.length || 0;
                        showTsToast(`模板已应用（${applied} 应用, ${skipped} 跳过）`, 'success');
                        await onScheduleCharacterChange(currentScheduleCharacterId);
                    } else {
                        showTsToast(result.message || '应用失败', 'error');
                    }
                } catch (err) {
                    console.error('[ScheduleEditor] Apply template error:', err);
                    showTsToast('应用模板失败: ' + (err.message || ''), 'error');
                }
            }
        });
    }


    // ==================== 事件绑定 ====================
    function bindScheduleEditorEvents() {
        // B2（2026-12-30）：角色搜索 + 可扫列表（替代裸下拉）
        const scheduleCharacterSearch = document.getElementById('scheduleCharacterSearch');
        if (scheduleCharacterSearch && !scheduleCharacterSearch.dataset.bound) {
            scheduleCharacterSearch.dataset.bound = '1';
            scheduleCharacterSearch.addEventListener('input', () => renderCharacterList());
        }
        const scheduleCharacterSearchClear = document.getElementById('scheduleCharacterSearchClear');
        if (scheduleCharacterSearchClear && !scheduleCharacterSearchClear.dataset.bound) {
            scheduleCharacterSearchClear.dataset.bound = '1';
            scheduleCharacterSearchClear.addEventListener('click', () => {
                const input = document.getElementById('scheduleCharacterSearch');
                if (input) {
                    input.value = '';
                    input.focus();
                }
                renderCharacterList();
            });
        }
        const scheduleCharacterList = document.getElementById('scheduleCharacterList');
        if (scheduleCharacterList && !scheduleCharacterList.dataset.selectBound) {
            scheduleCharacterList.dataset.selectBound = '1';
            scheduleCharacterList.addEventListener('click', (e) => {
                const item = e.target.closest('[data-character-id]');
                if (!item) return;
                handleScheduleCharacterSelect(item.dataset.characterId || '');
            });
        }

        // 日程存档隔离开关：Q-B2 定音保持隐藏并标明未启用，不绑定失效死代码路径，不碰后端

        // 日程编辑器内部事件委托
        const scheduleEditorInner = document.getElementById('scheduleEditorInner');
        if (scheduleEditorInner) {
            // A1-3（2026-12-26）：编辑器内表单输入/变更即标记未保存（一次性绑定）
            if (!scheduleEditorInner.dataset.tsDirtyBound) {
                scheduleEditorInner.dataset.tsDirtyBound = '1';
                const markDirtyOnEdit = (e) => {
                    const t = e.target;
                    if (!t || !t.tagName) return;
                    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName)) setScheduleDirty(true);
                };
                scheduleEditorInner.addEventListener('input', markDirtyOnEdit);
                scheduleEditorInner.addEventListener('change', markDirtyOnEdit);
            }
            if (!scheduleEditorInner.dataset.tsClickBound) {
                scheduleEditorInner.dataset.tsClickBound = '1';
                scheduleEditorInner.addEventListener('click', (e) => {
                // 子 Tab 切换
                const tabBtn = e.target.closest('[data-schedule-tab]');
                if (tabBtn && typeof switchScheduleSubTab === 'function') {
                    switchScheduleSubTab(tabBtn.dataset.scheduleTab);
                    return;
                }

                const actionBtn = e.target.closest('[data-action]');
                if (!actionBtn) return;
                const action = actionBtn.dataset.action;
                // B2（2026-12-30）：不再「一点即标脏」——删除/编辑确认与标脏时机由各动作自身负责
                // （删除先 confirm，取消既不改数据也不标脏；确认删除/保存弹窗后才标脏）

                if (action === 'pickSceneLocation') {
                    const pickField = actionBtn.closest('.scene-location-field');
                    if (pickField && scheduleEditorInner.contains(pickField)) openScheduleScenePicker(actionBtn);
                    return;
                }
                if (action === 'saveScheduleConfig' && typeof saveScheduleConfig === 'function') {
                    saveScheduleConfig();
                    return;
                }
                if (action === 'applyScheduleTemplate' && typeof applyScheduleTemplate === 'function') {
                    applyScheduleTemplate();
                    return;
                }
                if (action === 'deleteCurrentSchedule' && typeof deleteCurrentSchedule === 'function') {
                    deleteCurrentSchedule();
                    return;
                }
                if (action === 'addSpecialSchedule' && typeof addSpecialSchedule === 'function') {
                    addSpecialSchedule();
                    return;
                }
                if (action === 'addCreatorLock' && typeof addCreatorLock === 'function') {
                    addCreatorLock();
                    return;
                }
                if (action === 'addRelationshipModifier' && typeof addRelationshipModifier === 'function') {
                    addRelationshipModifier();
                    return;
                }

                // 列表项编辑/删除
                if (action === 'editSpecialSchedule' && typeof editSpecialSchedule === 'function') {
                    const idx = parseInt(actionBtn.dataset.scheduleIdx, 10);
                    if (!isNaN(idx)) editSpecialSchedule(idx);
                    return;
                }
                if (action === 'deleteSpecialSchedule' && typeof deleteSpecialSchedule === 'function') {
                    const idx = parseInt(actionBtn.dataset.scheduleIdx, 10);
                    if (!isNaN(idx)) deleteSpecialSchedule(idx);
                    return;
                }
                if (action === 'editCreatorLock' && typeof editCreatorLock === 'function') {
                    const idx = parseInt(actionBtn.dataset.lockIdx, 10);
                    if (!isNaN(idx)) editCreatorLock(idx);
                    return;
                }
                if (action === 'deleteCreatorLock' && typeof deleteCreatorLock === 'function') {
                    const idx = parseInt(actionBtn.dataset.lockIdx, 10);
                    if (!isNaN(idx)) deleteCreatorLock(idx);
                    return;
                }
                if (action === 'editRelationshipModifier' && typeof editRelationshipModifier === 'function') {
                    const key = actionBtn.dataset.relKey;
                    if (key) editRelationshipModifier(key);
                    return;
                }
                if (action === 'deleteRelationshipModifier' && typeof deleteRelationshipModifier === 'function') {
                    const key = actionBtn.dataset.relKey;
                    if (key) deleteRelationshipModifier(key);
                    return;
                }
                });
            }
        }
    }

    // ==================== 全局导出 ====================
    window.initScheduleEditor = initScheduleEditor;
    window.switchScheduleSubTab = switchScheduleSubTab;
    window.loadCharactersForSchedule = loadCharactersForSchedule;
    window.onScheduleCharacterChange = onScheduleCharacterChange;
    window.saveScheduleConfig = saveScheduleConfig;
    window.deleteCurrentSchedule = deleteCurrentSchedule;
    window.applyScheduleTemplate = applyScheduleTemplate;
    window.isScheduleDirty = isScheduleDirty;

    // 命名空间对象，便于 time-space.js 以面向对象方式调用
    window.ScheduleEditor = {
        initScheduleEditor,
        switchScheduleSubTab,
        loadCharactersForSchedule,
        onScheduleCharacterChange,
        saveScheduleConfig,
        deleteCurrentSchedule,
        applyScheduleTemplate,
        isDirty: isScheduleDirty
    };

    console.log('[ScheduleEditor] Module loaded');
})();
