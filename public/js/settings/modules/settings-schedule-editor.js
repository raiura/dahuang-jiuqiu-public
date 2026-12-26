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
        calendarData = state.calendarData || null;
        scenesData = state.scenesData || [];
        charactersList = state.charactersList || [];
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

    // ==================== 模块内部状态 ====================
    let scheduleSubTab = 'base';
    let scheduleSaveIsolation = false;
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
                <!-- 子Tab导航 -->
                <div class="tabs" style="margin-bottom: 16px; border-bottom: 1px solid var(--border);">
                    <button class="tab ${scheduleSubTab === 'base' ? 'active' : ''}" data-schedule-tab="base">📋 基础日程</button>
                    <button class="tab ${scheduleSubTab === 'special' ? 'active' : ''}" data-schedule-tab="special">🎭 特殊日程</button>
                    <button class="tab ${scheduleSubTab === 'locks' ? 'active' : ''}" data-schedule-tab="locks">🔒 创作者锁定</button>
                    <button class="tab ${scheduleSubTab === 'relationship' ? 'active' : ''}" data-schedule-tab="relationship">💕 关系动态</button>
                </div>

                <!-- 基础日程面板 -->
                <div id="schedule-panel-base" class="schedule-sub-panel" style="${scheduleSubTab === 'base' ? '' : 'display:none'}">
                    <div class="card">
                        <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
                            <h3 class="card-title">12 时辰基础日程</h3>
                            <div style="display:flex;gap:8px;">
                                <button class="btn btn-sm btn-secondary" data-action="applyScheduleTemplate">📋 应用模板</button>
                                <button class="btn btn-sm btn-primary" data-action="saveScheduleConfig">💾 保存日程</button>
                                <button class="btn btn-sm btn-danger" id="deleteScheduleBtn" data-action="deleteCurrentSchedule" style="display:none;">🗑️ 删除日程</button>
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
                            <button class="btn btn-sm btn-primary" data-action="addSpecialSchedule">+ 添加特殊日程</button>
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
                            <button class="btn btn-sm btn-primary" data-action="addCreatorLock">+ 添加锁定</button>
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
                            <button class="btn btn-sm btn-primary" data-action="addRelationshipModifier">+ 添加关系类型</button>
                        </div>
                        <div class="card-body">
                            <p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">
                                当玩家与角色的关系达到阈值时，自动覆盖基础日程。例如好感度>70时角色主动来找你。
                            </p>
                            <div id="relationshipModifiersList"></div>
                        </div>
                    </div>
                </div>

                <!-- 统一保存 -->
                <div style="margin-top: 20px; text-align: right;">
                    <button class="btn btn-primary" data-action="saveScheduleConfig">💾 保存全部日程配置</button>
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
            populateCharacterSelect([]);
            return;
        }
        try {
            const saveId = getCurrentSaveId();
            const params = { gameId: tsGameId };
            if (saveId) params.saveId = saveId;
            const result = await window.API.get('/characters', params);
            charactersList = result.success ? (result.data || []) : [];
            populateCharacterSelect(charactersList);
        } catch (err) {
            console.warn('[TimeSpace] Load characters error:', err);
            charactersList = [];
            populateCharacterSelect([]);
        }
    }

    function populateCharacterSelect(chars) {
        const select = document.getElementById('scheduleCharacterSelect');
        if (!select) return;
        const currentVal = select.value;
        select.innerHTML = '<option value="">请选择角色...</option>' +
            chars.map(c => `<option value="${escapeHtml(c._id || c.id || '')}">${escapeHtml(c.name || '未命名')}</option>`).join('');
        if (currentVal) select.value = currentVal;
    }

    async function onScheduleCharacterChange(characterId) {
        syncState();
        currentScheduleCharacterId = characterId;
        const container = document.getElementById('scheduleEditorContainer');
        const emptyState = document.getElementById('scheduleEmptyState');

        if (!characterId) {
            if (container) container.style.display = 'none';
            if (emptyState) emptyState.style.display = 'block';
            setScheduleDirty(false);
            return;
        }

        if (container) container.style.display = 'block';
        if (emptyState) emptyState.style.display = 'none';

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
            const effectiveSaveId = scheduleSaveIsolation ? getCurrentSaveId() : null;
            const result = await getTimeSpaceAPI().getSchedule(characterId, tsGameId, effectiveSaveId);
            if (result.success && result.data) {
                schedule = result.data;
            }
        } catch (err) {
            console.warn('[TimeSpace] Load schedule error:', err);
        }

        // 缓存编辑数据
        editingScheduleData = schedule || {
            characterId,
            characterName: charactersList.find(c => (c._id || c.id) === characterId)?.name || '',
            baseSchedule: {},
            specialSchedules: [],
            creatorLocks: [],
            relationshipModifiers: {}
        };

        renderScheduleBaseGrid();
        renderSpecialSchedules();
        renderCreatorLocks();
        renderRelationshipModifiers();

        // 根据是否已存在日程显示/隐藏删除按钮
        const deleteBtn = document.getElementById('deleteScheduleBtn');
        if (deleteBtn) {
            deleteBtn.style.display = schedule ? 'inline-block' : 'none';
        }
        // A1-3（2026-12-26）：新角色日程已加载，清除未保存标记
        setScheduleDirty(false);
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
                        <select class="form-select schedule-location" style="min-width: 140px;">
                            <option value="">请选择场景...</option>
                            ${sceneOptions}
                        </select>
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
                        <button class="btn btn-sm btn-secondary" data-action="editSpecialSchedule" data-schedule-idx="${idx}">编辑</button>
                        <button class="btn btn-sm btn-danger" data-action="deleteSpecialSchedule" data-schedule-idx="${idx}">删除</button>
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
                    <td><select class="form-select special-loc" style="min-width:120px;"><option value="">不变</option>${sceneOptions}</select></td>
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
            ModalManager.open({
                id: 'specialScheduleModalOverlay',
                html: modalHtml,
                size: 'lg',
                context: { idx },
                onSave: ({ idx }) => saveSpecialSchedule(idx)
            });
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

        closeSpecialScheduleModal();
        renderSpecialSchedules();
        showTsToast('特殊日程已更新，保存后生效', 'success');
    }

    function deleteSpecialSchedule(idx) {
        if (!confirm('确定删除这条特殊日程吗？')) return;
        editingScheduleData.specialSchedules.splice(idx, 1);
        renderSpecialSchedules();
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
                        <button class="btn btn-sm btn-secondary" data-action="editCreatorLock" data-lock-idx="${idx}">编辑</button>
                        <button class="btn btn-sm btn-danger" data-action="deleteCreatorLock" data-lock-idx="${idx}">删除</button>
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
        closeCreatorLockModal();
        renderCreatorLocks();
        showTsToast('创作者锁定已更新，保存后生效', 'success');
    }

    function deleteCreatorLock(idx) {
        if (!confirm('确定删除这条锁定记录吗？')) return;
        editingScheduleData.creatorLocks.splice(idx, 1);
        renderCreatorLocks();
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
                            <button class="btn btn-sm btn-secondary" data-action="editRelationshipModifier" data-rel-key="${key}">编辑</button>
                            <button class="btn btn-sm btn-danger" data-action="deleteRelationshipModifier" data-rel-key="${key}">删除</button>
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
                    <td><select class="form-select rel-loc" style="min-width:120px;"><option value="">不变</option>${sceneOptions}</select></td>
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
            ModalManager.open({
                id: 'relationshipModalOverlay',
                html: modalHtml,
                size: 'lg',
                context: { type },
                onSave: ({ type }) => saveRelationshipModifier(type)
            });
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
        closeRelationshipModal();
        renderRelationshipModifiers();
        showTsToast('关系动态已更新，保存后生效', 'success');
    }

    function deleteRelationshipModifier(type) {
        if (!confirm(`确定删除关系动态 "${type}" 吗？`)) return;
        delete editingScheduleData.relationshipModifiers[type];
        renderRelationshipModifiers();
    }

    // ===== 日程统一保存 =====
    async function saveScheduleConfig() {
        syncState();
        if (!tsGameId) {
            showTsToast('请先保存游戏后再配置日程', 'error');
            return;
        }
        if (!currentScheduleCharacterId) {
            showTsToast('请先选择角色', 'error');
            return;
        }

        const charName = charactersList.find(c => (c._id || c.id) === currentScheduleCharacterId)?.name || '';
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

        try {
            const effectiveSaveId = scheduleSaveIsolation ? getCurrentSaveId() : null;
            const result = await getTimeSpaceAPI().saveSchedule(currentScheduleCharacterId, tsGameId, effectiveSaveId, data);
            if (result.success) {
                showTsToast(result.message || '角色日程已保存', 'success');
                editingScheduleData = result.data;
                setScheduleDirty(false);
            } else {
                showTsToast(result.message || '保存失败', 'error');
            }
        } catch (err) {
            console.error('[TimeSpace] Save schedule error:', err);
            showTsToast('保存失败：' + (err.message || '网络错误'), 'error');
        }
    }

    async function deleteCurrentSchedule() {
        syncState();
        if (!tsGameId || !currentScheduleCharacterId) {
            showTsToast('请先选择角色', 'warning');
            return;
        }
        const charName = charactersList.find(c => (c._id || c.id) === currentScheduleCharacterId)?.name || '该角色';
        if (!confirm(`确定要删除 ${charName} 的日程配置吗？此操作不可撤销。`)) return;
        try {
            const effectiveSaveId = scheduleSaveIsolation ? getCurrentSaveId() : null;
            const result = await getTimeSpaceAPI().deleteSchedule(currentScheduleCharacterId, tsGameId, effectiveSaveId);
            if (result.success) {
                showTsToast('角色日程已删除', 'success');
                editingScheduleData = null;
                currentScheduleCharacterId = null;
                const select = document.getElementById('scheduleCharacterSelect');
                if (select) select.value = '';
                const deleteBtn = document.getElementById('deleteScheduleBtn');
                if (deleteBtn) deleteBtn.style.display = 'none';
                renderScheduleBaseGrid();
                renderSpecialSchedules();
                renderCreatorLocks();
                renderRelationshipModifiers();
                setScheduleDirty(false);
            } else {
                showTsToast(result.message || '删除失败', 'error');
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
                const effectiveSaveId = scheduleSaveIsolation ? getCurrentSaveId() : null;

                const confirmMsg = mode === 'overwrite'
                    ? '覆盖模式将替换该角色所有时辰的现有日程，确定继续？'
                    : `确认应用模板到角色？`;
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
        // 日程角色选择
        const scheduleCharacterSelect = document.getElementById('scheduleCharacterSelect');
        if (scheduleCharacterSelect) {
            scheduleCharacterSelect.addEventListener('change', (e) => {
                const nextCharacterId = e.target.value;
                // 无变化（或重复绑定）时不重复加载
                if (nextCharacterId === currentScheduleCharacterId) return;
                // A1-3（2026-12-26）：切换角色前如存在未保存修改先确认
                if (scheduleDirty) {
                    const ok = confirm('当前角色日程有未保存的修改，切换角色将丢失这些修改。确定继续吗？');
                    if (!ok) {
                        e.target.value = currentScheduleCharacterId || '';
                        return;
                    }
                    setScheduleDirty(false);
                }
                onScheduleCharacterChange(nextCharacterId);
            });
        }

        // 日程存档隔离切换
        const scheduleSaveIsolationToggle = document.getElementById('scheduleSaveIsolationToggle');
        if (scheduleSaveIsolationToggle) {
            scheduleSaveIsolationToggle.addEventListener('change', (e) => {
                onScheduleIsolationChange(e.target.checked);
            });
        }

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

                // A1-3（2026-12-26）：增删改特殊日程/锁定/关系动态即视为有未保存修改
                if (action === 'addSpecialSchedule' || action === 'addCreatorLock' || action === 'addRelationshipModifier' ||
                    action === 'deleteSpecialSchedule' || action === 'deleteCreatorLock' || action === 'deleteRelationshipModifier' ||
                    action === 'editSpecialSchedule' || action === 'editCreatorLock' || action === 'editRelationshipModifier') {
                    setScheduleDirty(true);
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

    // ==================== 全局导出 ====================
    window.initScheduleEditor = initScheduleEditor;
    window.switchScheduleSubTab = switchScheduleSubTab;
    window.loadCharactersForSchedule = loadCharactersForSchedule;
    window.onScheduleCharacterChange = onScheduleCharacterChange;
    window.onScheduleIsolationChange = onScheduleIsolationChange;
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
        onScheduleIsolationChange,
        saveScheduleConfig,
        deleteCurrentSchedule,
        applyScheduleTemplate,
        isDirty: isScheduleDirty
    };

    console.log('[ScheduleEditor] Module loaded');
})();
