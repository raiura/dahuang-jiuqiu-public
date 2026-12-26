/**
 * Settings Time-Space Module v2
 * 时空配置编辑器：历法 / 场景 / 角色日程
 * @version 2.0.0
 * 
 * 改进内容：
 * 1. 历法设置：新增月份列表编辑器、历法实时预览
 * 2. 角色日程：新增特殊日程/创作者锁定/关系动态编辑器，四层优先级完整支持
 * 3. 场景管理：保留现有功能（P1阶段暂不扩展）
 * 4. 整体UX：加载状态、空状态、表单验证、操作提示
 */

(function() {
    'use strict';

    // ==================== API 封装 ====================
    const TimeSpaceAPI = {
        async getCalendar(gameId) {
            return window.API.get(`/games/${gameId}/calendar`);
        },
        async saveCalendar(gameId, data) {
            return window.API.post(`/games/${gameId}/calendar`, data);
        },
        async deleteCalendar(gameId) {
            return window.API.delete(`/games/${gameId}/calendar`);
        },

        async getScenes(gameId) {
            return window.API.get(`/games/${gameId}/scenes`);
        },
        async getSceneDetail(sceneId, gameId) {
            return window.API.get(`/scenes/detail/${sceneId}`, { gameId });
        },
        async createScene(gameId, data) {
            return window.API.post(`/games/${gameId}/scenes`, data);
        },
        async updateScene(id, data) {
            return window.API.put(`/scenes/detail/${id}`, data);
        },
        async deleteScene(id) {
            return window.API.delete(`/scenes/detail/${id}`);
        },

        async getSchedule(characterId, gameId, saveId) {
            const params = { gameId };
            if (saveId) params.saveId = saveId;
            return window.API.get(`/characters/${characterId}/schedule`, params);
        },
        async saveSchedule(characterId, gameId, saveId, data) {
            let url = `/characters/${characterId}/schedule?gameId=${gameId}`;
            if (saveId) url += `&saveId=${saveId}`;
            return window.API.post(url, data);
        },
        async deleteSchedule(characterId, gameId, saveId) {
            let url = `/characters/${characterId}/schedule?gameId=${gameId}`;
            if (saveId) url += `&saveId=${saveId}`;
            return window.API.delete(url);
        }
    };

    // ==================== 状态 ====================
    let tsGameId = null;
    let calendarData = null;
    let scenesData = [];
    let charactersList = [];
    let editingSceneId = null;
    let currentTab = 'spacetime';
    // A1-3（2026-12-26）：历法配置未保存修改标记
    let calendarDirty = false;

    /**
     * 统一解析当前游戏 ID（同步）
     * 优先使用页面隐藏字段 gameObjectId（Mongo _id），其次 window.gameId，最后 URL id / slug
     * 不再排除 mem_ 开头的 Mongo ID，避免 slug 与 _id 混用导致数据重复或查不到
     * 创建模式/无 ID 时返回 null，不再硬编码兜底 'dhjq'
     */
    function resolveGameId() {
        return document.getElementById('gameObjectId')?.value ||
               window.gameId ||
               new URLSearchParams(window.location.search).get('id') ||
               null;
    }

    /**
     * 异步解析并缓存 gameId：若当前值为 slug，则调用 /api/games/resolve-id 转换为 Mongo _id
     */
    async function resolveGameIdAsync() {
        let raw = resolveGameId();
        if (!raw) return null;
        if (String(raw).startsWith('mem_')) return raw;

        try {
            const result = await window.API.get(`/games/resolve-id?key=${encodeURIComponent(raw)}`);
            if (result.success && result.data?._id) {
                const resolvedId = result.data._id;
                // 缓存到 window.gameId，避免后续重复解析
                window.gameId = resolvedId;
                return resolvedId;
            }
        } catch (err) {
            console.warn('[TimeSpace] 解析 gameId 失败:', raw, err);
        }
        return raw;
    }

    // ==================== A1-1（2026-12-26）：URL tab 解析与页签视觉切换 ====================
    const TIME_SPACE_TABS = ['spacetime', 'scenes', 'schedules', 'worldChronicle'];

    function resolveInitialTimeSpaceTab() {
        const raw = new URLSearchParams(window.location.search).get('tab');
        return TIME_SPACE_TABS.includes(raw) ? raw : 'spacetime';
    }

    function applyTimeSpaceTabVisual(tabName) {
        document.querySelectorAll('#timeSpaceTabs .tab').forEach(t => {
            t.classList.toggle('active', t.dataset.timespaceTab === tabName);
        });
        const tabContent = document.getElementById('timeSpaceTabContent');
        if (tabContent) {
            tabContent.classList.add('active');
            tabContent.style.display = 'block';
        }
        document.querySelectorAll('.ts-tab-panel').forEach(p => {
            p.style.display = p.id === 'ts-panel-' + tabName ? 'block' : 'none';
            p.classList.toggle('active', p.id === 'ts-panel-' + tabName);
        });
    }

    // ==================== A1-3（2026-12-26）：未保存修改（dirty）保护 ====================
    function setCalendarDirty(dirty) {
        calendarDirty = !!dirty;
        const indicator = document.getElementById('calendarDirtyIndicator');
        if (indicator) indicator.style.display = calendarDirty ? 'inline-block' : 'none';
        const saveBtn = document.getElementById('saveCalendarBtn');
        if (saveBtn) saveBtn.dataset.dirty = calendarDirty ? 'true' : 'false';
    }

    function isCalendarDirty() {
        return calendarDirty;
    }

    function markCalendarDirty() {
        if (!calendarDirty) setCalendarDirty(true);
    }

    function isScheduleEditorDirty() {
        return !!(window.ScheduleEditor && typeof window.ScheduleEditor.isDirty === 'function' && window.ScheduleEditor.isDirty());
    }

    function confirmDiscardCalendarChanges(reason) {
        if (!calendarDirty) return true;
        return confirm(`历法配置有未保存的修改，${reason}将丢失这些修改。确定继续吗？`);
    }

    // ==================== Tab 切换 ====================
    function switchTimeSpaceTab(tabName) {
        // A1-1/A1-3：未保存保护——离开时空体系页签会重新加载服务端数据，先确认
        if (currentTab === 'spacetime' && calendarDirty) {
            if (!confirmDiscardCalendarChanges('切换页签')) return false;
            setCalendarDirty(false);
        } else if (currentTab === 'schedules' && tabName !== 'schedules' && isScheduleEditorDirty()) {
            if (!confirm('角色日程有未保存的修改，切换页签后可能丢失这些修改。确定继续吗？')) return false;
        }
        currentTab = tabName;
        applyTimeSpaceTabVisual(tabName);
        updateTimeSpaceSaveContext();

        if (tabName === 'spacetime') {
            initSpacetimePanel();
            if (tsGameId) loadCalendarData();
        }
        if (tabName === 'scenes') {
            if (tsGameId) loadScenesList();
        }
        if (tabName === 'schedules') {
            loadCharactersForSchedule();
        }
        // ★TD-FACTIONREL-TL4（令 §六 Q-1 A 案）：第 4 tab「📜 天下大势」——只读总览
        if (tabName === 'worldChronicle') {
            initWorldChroniclePanel();
        }
    }

    function getCurrentSaveId() {
        const selector = document.getElementById('saveSelector');
        return selector ? selector.value : null;
    }

    // ==================== A1-5（2026-12-26）：存档上下文只读提示条 ====================
    function resolveSaveContextInfo() {
        const selector = document.getElementById('saveSelector');
        let saveId = selector && selector.value ? selector.value : '';
        let label = '';
        if (saveId && selector.options) {
            const opt = Array.from(selector.options).find(o => o.value === saveId);
            if (opt) label = String(opt.textContent || '').replace(/\s+/g, ' ').trim();
        }
        if (!saveId && window.currentSaveId) saveId = String(window.currentSaveId);
        if (!saveId) {
            try {
                saveId = window.localStorage.getItem('galgame_current_save_id') || '';
            } catch (err) {
                saveId = '';
            }
        }
        return { saveId, label };
    }

    function updateTimeSpaceSaveContext() {
        const bar = document.getElementById('timeSpaceSaveContext');
        if (!bar) return;
        const { saveId, label } = resolveSaveContextInfo();
        bar.dataset.saveId = saveId || '';
        if (saveId) {
            bar.textContent = `当前操作存档：${label ? label + '（' + saveId + '）' : saveId}`;
        } else {
            bar.textContent = '当前操作存档：未选择存档（时空配置的日程/天下大势将按默认档读写）';
        }
    }

    // ==================== 通用工具 ====================
    function showTsToast(message, type = 'info') {
        if (typeof showToast === 'function') {
            showToast(message, type);
        } else {
            console.log(`[TimeSpace] ${type}: ${message}`);
        }
    }

    function setLoading(btnId, loading) {
        const btn = typeof btnId === 'string' ? document.getElementById(btnId) : btnId;
        if (!btn) return;
        if (loading) {
            btn.dataset.originalText = btn.textContent;
            btn.textContent = '⏳ 处理中...';
            btn.disabled = true;
        } else {
            btn.textContent = btn.dataset.originalText || btn.textContent;
            btn.disabled = false;
        }
    }

    function escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function setPanelLoading(containerId, loading) {
        const container = document.getElementById(containerId);
        if (!container) return;
        if (loading) {
            if (!container.querySelector('.ts-loading-mask')) {
                container.style.position = 'relative';
                container.insertAdjacentHTML('beforeend', `
                    <div class="ts-loading-mask" style="position:absolute;inset:0;background:rgba(0,0,0,0.4);display:flex;align-items:center;justify-content:center;z-index:10;border-radius:inherit;">
                        <div style="text-align:center;color:#d4a574;">
                            <div style="font-size:32px;margin-bottom:8px;">⏳</div>
                            <div>加载中...</div>
                        </div>
                    </div>
                `);
            }
        } else {
            const mask = container.querySelector('.ts-loading-mask');
            if (mask) mask.remove();
        }
    }

    // ==================== 时空体系编辑器 v3（历法 + 皇极合并）====================

    function initSpacetimePanel() {
        const container = document.getElementById('spacetimePanelContent');
        if (!container) return;

        // 避免重复创建时丢失用户输入：如果结构已存在，只刷新数据
        if (!container.querySelector('#spacetimeInner')) {
            container.innerHTML = `
                <div id="spacetimeInner">
                    <!-- 1. 世界原点（时空锚点）-->
                    <div class="card" style="margin-bottom: 20px; border-color: rgba(212, 165, 116, 0.4);">
                        <div class="card-header">
                            <h3 class="card-title">🌍 世界原点（时空锚点）</h3>
                            <span style="font-size: 12px; color: var(--text-secondary);">锚点既定，全天下场景先天卦象皆可推导</span>
                        </div>
                        <div class="card-body" id="worldAnchorForm">
                            <!-- 由 JS 渲染 -->
                        </div>
                    </div>

                    <!-- 2. 皇极经世书九层级总览 -->
                    <div class="card" style="margin-bottom: 20px;">
                        <div class="card-header">
                            <h3 class="card-title">📐 皇极经世书九层级</h3>
                        </div>
                        <div class="card-body" id="huangjiLayersOverview">
                            <!-- 由 JS 渲染九层金字塔 -->
                        </div>
                    </div>

                    <!-- 3. 历法配置（按皇极层级展开）-->
                    <div class="card" style="margin-bottom: 20px;">
                        <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;">
                            <h3 class="card-title">📅 历法细则</h3>
                            <button class="btn btn-sm btn-danger" id="deleteCalendarBtn" data-action="deleteCalendarConfig" style="display:none;">🗑️ 删除历法</button>
                        </div>
                        <div class="card-body" id="calendarDetailSection">
                            <!-- 历法基础信息 -->
                            <div id="calendarBasicForm"></div>
                            <!-- 月份列表 (L3) -->
                            <div style="margin-top: 20px;">
                                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
                                    <span style="font-weight:600;">⬇ L3 月级 · 月份列表</span>
                                    <button class="btn btn-sm btn-secondary" data-action="addMonthRow">+ 添加月份</button>
                                </div>
                                <div class="table-container">
                                    <table class="table" id="monthsTable">
                                        <thead><tr><th>索引</th><th>名称</th><th>季节</th><th>氛围描述</th><th>操作</th></tr></thead>
                                        <tbody></tbody>
                                    </table>
                                </div>
                            </div>
                            <!-- 时辰列表 (L1) -->
                            <div style="margin-top: 20px;">
                                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
                                    <span style="font-weight:600;">⬇ L1 辰级 · 时辰列表</span>
                                    <button class="btn btn-sm btn-secondary" data-action="addHourRow">+ 添加时辰</button>
                                </div>
                                <div class="table-container">
                                    <table class="table" id="hoursTable">
                                        <thead><tr><th>索引</th><th>名称</th><th>起始时</th><th>结束时</th><th>氛围描述</th><th>操作</th></tr></thead>
                                        <tbody></tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- SETTINGS-P3-2026-0723: Chronicle V2.0 运行时数据统计块与「时间线预览」整块已移除（多存档不分存档统计属设计遗留，按存档查看珠串归观测台） -->

                    <!-- 4. 历法预览 -->
                    <div class="card" style="margin-bottom: 20px; border-color: rgba(138, 109, 59, 0.5);">
                        <div class="card-header">
                            <h3 class="card-title">👁️ 历法预览</h3>
                        </div>
                        <div class="card-body" id="calendarPreview"></div>
                    </div>

                    <!-- 5. 保存按钮 -->
                    <div class="page-actions">
                        <button class="btn btn-primary" id="saveCalendarBtn" data-action="saveCalendarConfig">💾 保存时空配置</button>
                        <button class="btn btn-secondary" data-action="refreshSpacetimeData">🔄 刷新数据</button>
                        <!-- A1-3（2026-12-26）：未保存修改标记 -->
                        <span id="calendarDirtyIndicator" class="ts-dirty-indicator" style="display: none;">● 有未保存的修改</span>
                    </div>
                </div>
            `;
        }

        renderWorldAnchorForm();
        renderHuangjiLayersOverview();
        renderCalendarBasicForm();
        renderMonthsTable();
        renderHoursTable();
        updateCalendarPreview();
        setCalendarDirty(calendarDirty);
        // SETTINGS-P3-2026-0723: loadHuangjiRuntimeData() 调用已随 Chronicle 统计块移除
    }

    function renderWorldAnchorForm() {
        const container = document.getElementById('worldAnchorForm');
        if (!container) return;

        const data = calendarData || {};
        const st = data.startTime || {};
        const at = data.anchorTime || {};

        container.innerHTML = `
            <div style="padding: 15px; background: rgba(138,109,59,0.06); border-radius: 8px;">
                <p style="font-size: 13px; color: var(--text-secondary); margin-bottom: 15px;">
                    世界原点即皇极经世书的"元·会·运·世"锚定值。
                    一旦设定，天下所有场景卡的先天卦象皆可从此推导而出。
                </p>
                <div style="display: grid; grid-template-columns: repeat(6, 1fr); gap: 10px;">
                    <div class="form-group">
                        <label class="form-label">元 <span style="font-size:10px;color:var(--text-secondary);">(L8)</span></label>
                        <input type="number" class="form-input" id="anchorOrigin" value="${at.origin || 1}" min="1" placeholder="1元=129600年">
                    </div>
                    <div class="form-group">
                        <label class="form-label">会 <span style="font-size:10px;color:var(--text-secondary);">(L7)</span></label>
                        <input type="number" class="form-input" id="anchorEpoch" value="${at.epoch || 1}" min="1" max="12" placeholder="1会=10800年">
                    </div>
                    <div class="form-group">
                        <label class="form-label">运 <span style="font-size:10px;color:var(--text-secondary);">(L6)</span></label>
                        <input type="number" class="form-input" id="anchorCycle" value="${at.cycle || 1}" min="1" max="30" placeholder="1运=360年">
                    </div>
                    <div class="form-group">
                        <label class="form-label">世 <span style="font-size:10px;color:var(--text-secondary);">(L5)</span></label>
                        <input type="number" class="form-input" id="anchorEra" value="${at.era || 1}" min="1" max="12" placeholder="1世=30年">
                    </div>
                    <div class="form-group">
                        <label class="form-label">年 <span style="font-size:10px;color:var(--primary-light);">(L4)</span></label>
                        <input type="number" class="form-input" id="calStartYear" value="${st.year || 3421}" min="1">
                    </div>
                    <div class="form-group">
                        <label class="form-label">月 <span style="font-size:10px;color:var(--primary-light);">(L3)</span></label>
                        <input type="number" class="form-input" id="calStartMonth" value="${st.month || 1}" min="1">
                    </div>
                </div>
                <div style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; margin-top: 10px;">
                    <div class="form-group">
                        <label class="form-label">日 <span style="font-size:10px;color:var(--primary-light);">(L2)</span></label>
                        <input type="number" class="form-input" id="calStartDay" value="${st.day || 1}" min="1">
                    </div>
                    <div class="form-group">
                        <label class="form-label">时辰索引 <span style="font-size:10px;color:var(--primary-light);">(L1)</span></label>
                        <input type="number" class="form-input" id="calStartHour" value="${st.hour || 0}" min="0">
                    </div>
                </div>
            </div>
        `;
    }

    function renderHuangjiLayersOverview() {
        const container = document.getElementById('huangjiLayersOverview');
        if (!container) return;

        // SETTINGS-P2-2026-0722: 三态重标——L5-L8 时间进位已开放（ARC-01 timeEngine._carryHighLayers），珠子凝练仍预留
        const LAYERS = [
            { l: 8, name: '元', desc: '1元 = 12会 = 129600年', status: 'carry_only' },
            { l: 7, name: '会', desc: '1会 = 30运 = 10800年', status: 'carry_only' },
            { l: 6, name: '运', desc: '1运 = 12世 = 360年',   status: 'carry_only' },
            { l: 5, name: '世', desc: '1世 = 30年',           status: 'carry_only' },
            { l: 4, name: '年', desc: '1年 = 12月',           status: 'active' },
            { l: 3, name: '月', desc: '1月 = 30日',           status: 'active' },
            { l: 2, name: '日', desc: '1日 = 12辰',           status: 'active' },
            { l: 1, name: '辰', desc: '原始时辰记录',          status: 'active' },
            { l: 0, name: '刻', desc: '更细粒度',              status: 'reserved' }
        ];

        container.innerHTML = `
            <div style="display: flex; align-items: center; justify-content: center; gap: 6px; flex-wrap: wrap; padding: 10px 0;">
                ${LAYERS.map(layer => {
                    const isActive = layer.status === 'active';
                    const isCarryOnly = layer.status === 'carry_only';
                    const color = (isActive || isCarryOnly) ? 'var(--primary-light)' : 'var(--text-secondary)';
                    const bg = isActive ? 'rgba(138,109,59,0.2)' : (isCarryOnly ? 'rgba(138,109,59,0.08)' : 'rgba(255,255,255,0.03)');
                    const border = (isActive || isCarryOnly) ? 'var(--primary)' : 'var(--border)';
                    const statusLine = isActive
                        ? '<span style="color:#2ecc71;">✅</span>'
                        : (isCarryOnly
                            ? '<span style="color:#f39c12;">🔶 进位已通·凝练预留</span>'
                            : '<span style="color:#95a5a6;">🚧</span>');
                    return `
                        <div style="text-align:center;padding:8px 12px;background:${bg};border:1px solid ${border};border-radius:8px;min-width:70px;">
                            <div style="font-size:10px;color:${color};">L${layer.l}</div>
                            <div style="font-size:16px;font-weight:700;color:${color};">${layer.name}</div>
                            <div style="font-size:9px;color:var(--text-secondary);margin-top:2px;">${layer.desc}</div>
                            <div style="font-size:9px;margin-top:2px;">${statusLine}</div>
                        </div>
                    `;
                }).join('')}
            </div>
            <div style="text-align:center;margin-top:8px;font-size:11px;color:var(--text-secondary);">
                ⬆ 凝练方向：刻→辰→日→月→年→世→运→会→元（自下而上）&nbsp;&nbsp;|&nbsp;&nbsp;
                裂变方向：元→会→运→世→年→月→日→辰→刻（自上而下）⬇
            </div>
        `;
    }

    function initCalendarEditor() {
        renderCalendarBasicForm();
        renderMonthsTable();
        renderHoursTable();
        updateCalendarPreview();
    }

    function renderCalendarBasicForm() {
        const container = document.getElementById('calendarBasicForm');
        if (!container) return;

        const data = calendarData || {};
        const tu = data.timeUnits || {};

        container.innerHTML = `
            <div class="form-row" style="display: grid; grid-template-columns: 1fr 1fr; gap: 15px;">
                <div class="form-group">
                    <label class="form-label">历法名称 <span style="color: #e74c3c;">*</span></label>
                    <input type="text" class="form-input" id="calName" value="${escapeHtml(data.calendarName || '大荒历')}" placeholder="如：大荒历">
                </div>
                <div class="form-group">
                    <label class="form-label">历法描述</label>
                    <input type="text" class="form-input" id="calDesc" value="${escapeHtml(data.description || '')}" placeholder="简短描述这个世界的历法...">
                </div>
            </div>
            <div class="form-row" style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 15px; margin-top: 15px;">
                <div class="form-group">
                    <label class="form-label">每月天数 <span style="font-size:10px;color:var(--text-secondary);">(L3)</span></label>
                    <input type="number" class="form-input" id="calDaysPerMonth" value="${tu.month?.daysPerMonth || 30}" min="1" max="60">
                </div>
                <div class="form-group">
                    <label class="form-label">每日时辰数 <span style="font-size:10px;color:var(--text-secondary);">(L1)</span></label>
                    <input type="number" class="form-input" id="calHoursPerDay" value="${tu.hour?.hoursPerDay || 12}" min="2" max="24">
                </div>
                <div class="form-group">
                    <label class="form-label">每年月数 <span style="font-size:10px;color:var(--text-secondary);">(L4→L3)</span></label>
                    <input type="number" class="form-input" id="calMonthsPerYear" value="${(tu.month?.months || []).length || 12}" min="1" max="24">
                </div>
            </div>
        `;
    }

    function onMonthsPerYearChange() {
        const input = document.getElementById('calMonthsPerYear');
        const newCount = parseInt(input?.value) || 12;
        // A1-6（2026-12-26）：从当前表格行读取月份（保留未保存的编辑），减少月数会销毁多余月份故先确认
        const rows = Array.from(document.querySelectorAll('#monthsTable tbody tr'));
        const currentMonths = rows.length > 0
            ? rows.map((row, i) => ({
                index: i + 1,
                name: row.querySelector('.month-name')?.value || '',
                season: row.querySelector('.month-season')?.value || '',
                atmosphere: row.querySelector('.month-atmosphere')?.value || ''
            }))
            : (calendarData?.timeUnits?.month?.months || []);
        if (newCount < currentMonths.length) {
            const removed = currentMonths.length - newCount;
            if (!confirm(`每年月数将从 ${currentMonths.length} 减为 ${newCount}，超出的 ${removed} 个月份（名称/季节/氛围）会被移除。确定继续吗？`)) {
                if (input) input.value = currentMonths.length;
                return false;
            }
        }
        const seasons = ['春', '夏', '秋', '冬'];
        const months = [];
        for (let i = 1; i <= newCount; i++) {
            const existing = currentMonths.find(m => m.index === i) || currentMonths[i - 1];
            months.push({
                index: i,
                name: existing?.name || `第${i}月`,
                season: existing?.season || seasons[Math.floor((i - 1) / (newCount / 4))] || '',
                atmosphere: existing?.atmosphere || ''
            });
        }
        if (!calendarData) calendarData = {};
        if (!calendarData.timeUnits) calendarData.timeUnits = {};
        if (!calendarData.timeUnits.month) calendarData.timeUnits.month = {};
        calendarData.timeUnits.month.months = months;
        renderMonthsTable();
        updateCalendarPreview();
        markCalendarDirty();
        return true;
    }

    function renderMonthsTable() {
        const tbody = document.querySelector('#monthsTable tbody');
        if (!tbody) return;

        const months = calendarData?.timeUnits?.month?.months || getDefaultMonths();
        tbody.innerHTML = months.map((m, idx) => `
            <tr data-month-index="${m.index}">
                <td><input type="number" class="form-input month-index" value="${m.index}" style="width: 60px;" readonly></td>
                <td><input type="text" class="form-input month-name" value="${escapeHtml(m.name || '')}" placeholder="如：春正月"></td>
                <td><input type="text" class="form-input month-season" value="${escapeHtml(m.season || '')}" placeholder="春/夏/秋/冬" style="width: 80px;"></td>
                <td><input type="text" class="form-input month-atmosphere" value="${escapeHtml(m.atmosphere || '')}" placeholder="该月的整体氛围..."></td>
                <td><button class="btn btn-sm btn-danger" data-action="removeMonthRow">🗑️</button></td>
            </tr>
        `).join('');
    }

    function getDefaultMonths() {
        const seasons = ['春', '春', '春', '夏', '夏', '夏', '秋', '秋', '秋', '冬', '冬', '冬'];
        const names = ['正月','二月','三月','四月','五月','六月','七月','八月','九月','十月','十一月','十二月'];
        return names.map((name, i) => ({
            index: i + 1, name: `${seasons[i]}${name}`, season: seasons[i], atmosphere: ''
        }));
    }

    function addMonthRow() {
        const tbody = document.querySelector('#monthsTable tbody');
        if (!tbody) return;
        const idx = tbody.children.length + 1;
        const tr = document.createElement('tr');
        tr.dataset.monthIndex = idx;
        tr.innerHTML = `
            <td><input type="number" class="form-input month-index" value="${idx}" style="width: 60px;" readonly></td>
            <td><input type="text" class="form-input month-name" value="" placeholder="月份名称"></td>
            <td><input type="text" class="form-input month-season" value="" placeholder="季节" style="width: 80px;"></td>
            <td><input type="text" class="form-input month-atmosphere" value="" placeholder="氛围描述"></td>
            <td><button class="btn btn-sm btn-danger" data-action="removeMonthRow">🗑️</button></td>
        `;
        tbody.appendChild(tr);
        markCalendarDirty();
        updateCalendarPreview();
    }

    function removeMonthRow(btn) {
        const tr = btn.closest('tr');
        if (tr) {
            tr.remove();
            // 重新编号
            document.querySelectorAll('#monthsTable tbody tr').forEach((row, i) => {
                row.dataset.monthIndex = i + 1;
                const idxInput = row.querySelector('.month-index');
                if (idxInput) idxInput.value = i + 1;
            });
        }
        markCalendarDirty();
        updateCalendarPreview();
    }

    function renderHoursTable() {
        const tbody = document.querySelector('#hoursTable tbody');
        if (!tbody) return;

        const hours = calendarData?.timeUnits?.hour?.hours || getDefaultHours();
        tbody.innerHTML = hours.map((h, idx) => `
            <tr data-hour-index="${idx}">
                <td><input type="number" class="form-input hour-index" value="${h.index ?? idx}" style="width: 60px;"></td>
                <td><input type="text" class="form-input hour-name" value="${escapeHtml(h.name || '')}" placeholder="如：子时"></td>
                <td><input type="number" class="form-input hour-start" value="${h.startHour ?? 0}" style="width: 70px;"></td>
                <td><input type="number" class="form-input hour-end" value="${h.endHour ?? 2}" style="width: 70px;"></td>
                <td><input type="text" class="form-input hour-atmosphere" value="${escapeHtml(h.atmosphere || '')}" placeholder="氛围描述"></td>
                <td><button class="btn btn-sm btn-danger" data-action="removeHourRow">🗑️</button></td>
            </tr>
        `).join('');
    }

    function getDefaultHours() {
        const names = ['子时','丑时','寅时','卯时','辰时','巳时','午时','未时','申时','酉时','戌时','亥时'];
        const atmospheres = [
            '夜深人静，万籁俱寂','夜色深沉，寒露凝结','东方既白，晨雾弥漫',
            '旭日东升，霞光万道','晨光熹微，露珠未晞','日上三竿，暖意渐浓',
            '日正当中，骄阳似火','午后慵懒，茶香四溢','夕阳西下，倦鸟归巢',
            '暮色四合，华灯初上','夜色渐浓，星月初现','夜深人静，烛火阑珊'
        ];
        return names.map((name, i) => ({
            index: i, name, startHour: (i * 2) % 24, endHour: (i * 2 + 2) % 24 || 24, atmosphere: atmospheres[i] || ''
        }));
    }

    function addHourRow() {
        const tbody = document.querySelector('#hoursTable tbody');
        if (!tbody) return;
        const idx = tbody.children.length;
        const tr = document.createElement('tr');
        tr.dataset.hourIndex = idx;
        tr.innerHTML = `
            <td><input type="number" class="form-input hour-index" value="${idx}" style="width: 60px;"></td>
            <td><input type="text" class="form-input hour-name" value="" placeholder="时辰名称"></td>
            <td><input type="number" class="form-input hour-start" value="0" style="width: 70px;"></td>
            <td><input type="number" class="form-input hour-end" value="2" style="width: 70px;"></td>
            <td><input type="text" class="form-input hour-atmosphere" value="" placeholder="氛围描述"></td>
            <td><button class="btn btn-sm btn-danger" data-action="removeHourRow">🗑️</button></td>
        `;
        tbody.appendChild(tr);
        markCalendarDirty();
        updateCalendarPreview();
    }

    function removeHourRow(btn) {
        const tr = btn.closest('tr');
        if (tr) tr.remove();
        markCalendarDirty();
        updateCalendarPreview();
    }

    function updateCalendarPreview() {
        const previewEl = document.getElementById('calendarPreview');
        if (!previewEl) return;

        const name = document.getElementById('calName')?.value || '大荒历';
        const year = document.getElementById('calStartYear')?.value || 3421;
        const monthIdx = parseInt(document.getElementById('calStartMonth')?.value) || 1;
        const day = document.getElementById('calStartDay')?.value || 1;
        const hourIdx = parseInt(document.getElementById('calStartHour')?.value) || 0;

        // 从表格读取月份和时辰
        const monthRows = document.querySelectorAll('#monthsTable tbody tr');
        const hourRows = document.querySelectorAll('#hoursTable tbody tr');

        const monthName = monthRows[monthIdx - 1]?.querySelector('.month-name')?.value || `第${monthIdx}月`;
        const season = monthRows[monthIdx - 1]?.querySelector('.month-season')?.value || '';
        const hourName = hourRows[hourIdx]?.querySelector('.hour-name')?.value || `时辰${hourIdx}`;
        const hourAtmosphere = hourRows[hourIdx]?.querySelector('.hour-atmosphere')?.value || '';

        const seasonTag = season ? `<span style="display:inline-block;margin-left:8px;padding:2px 8px;border-radius:4px;font-size:12px;background:rgba(138,109,59,0.2);color:#d4a574;">${escapeHtml(season)}</span>` : '';

        previewEl.innerHTML = `
            <div style="font-size: 18px; font-weight: 700; color: var(--primary-light); margin-bottom: 8px;">
                ${escapeHtml(name)} ${year}年 ${escapeHtml(monthName)} ${day}日 ${escapeHtml(hourName)}
                ${seasonTag}
            </div>
            <div style="font-size: 14px; color: var(--text-secondary);">
                ${hourAtmosphere ? `此刻氛围：${escapeHtml(hourAtmosphere)}` : '暂无时辰氛围描述'}
            </div>
        `;
    }

    function validateCalendarForm() {
        const name = document.getElementById('calName')?.value.trim();
        if (!name) {
            showTsToast('历法名称不能为空', 'error');
            return null;
        }

        const daysPerMonth = parseInt(document.getElementById('calDaysPerMonth')?.value) || 30;
        const hoursPerDay = parseInt(document.getElementById('calHoursPerDay')?.value) || 12;

        // 收集月份
        const monthRows = document.querySelectorAll('#monthsTable tbody tr');
        const months = [];
        let monthError = false;
        monthRows.forEach(row => {
            const idx = parseInt(row.querySelector('.month-index')?.value);
            const mName = row.querySelector('.month-name')?.value.trim();
            const season = row.querySelector('.month-season')?.value.trim();
            const atmosphere = row.querySelector('.month-atmosphere')?.value.trim();
            if (!mName) {
                monthError = true;
                row.style.background = 'rgba(231, 76, 60, 0.1)';
            } else {
                row.style.background = '';
                months.push({ index: idx, name: mName, season, atmosphere });
            }
        });
        if (monthError) {
            showTsToast('请完善月份信息（名称必填）', 'error');
            return null;
        }

        // 收集时辰
        const hourRows = document.querySelectorAll('#hoursTable tbody tr');
        const hours = [];
        let hourError = false;
        hourRows.forEach(row => {
            const idx = parseInt(row.querySelector('.hour-index')?.value);
            const hName = row.querySelector('.hour-name')?.value.trim();
            const start = parseInt(row.querySelector('.hour-start')?.value);
            const end = parseInt(row.querySelector('.hour-end')?.value);
            const atmosphere = row.querySelector('.hour-atmosphere')?.value.trim();
            if (isNaN(idx) || !hName) {
                hourError = true;
                row.style.background = 'rgba(231, 76, 60, 0.1)';
            } else {
                row.style.background = '';
                hours.push({ index: idx, name: hName, startHour: start, endHour: end, atmosphere });
            }
        });
        if (hourError) {
            showTsToast('请完善时辰信息（索引和名称必填）', 'error');
            return null;
        }

        if (hours.length !== hoursPerDay) {
            showTsToast(`当前有 ${hours.length} 个时辰，与设置的每日时辰数 ${hoursPerDay} 不一致`, 'warning');
        }

        const startYear = parseInt(document.getElementById('calStartYear')?.value) || 3421;
        const startMonth = parseInt(document.getElementById('calStartMonth')?.value) || 1;
        const startDay = parseInt(document.getElementById('calStartDay')?.value) || 1;
        const startHour = parseInt(document.getElementById('calStartHour')?.value) || 0;
        const description = document.getElementById('calDesc')?.value.trim() || '';

        // 收集世界原点锚定值（皇极经世书 L8~L5）
        const anchorOrigin = parseInt(document.getElementById('anchorOrigin')?.value) || 1;
        const anchorEpoch = parseInt(document.getElementById('anchorEpoch')?.value) || 1;
        const anchorCycle = parseInt(document.getElementById('anchorCycle')?.value) || 1;
        const anchorEra = parseInt(document.getElementById('anchorEra')?.value) || 1;

        return {
            calendarName: name,
            description,
            anchorTime: {
                origin: anchorOrigin,
                epoch: anchorEpoch,
                cycle: anchorCycle,
                era: anchorEra
            },
            timeUnits: {
                year: { name: '年', symbol: '年' },
                month: { name: '月', symbol: '月', daysPerMonth, months },
                day: { name: '日', symbol: '日' },
                hour: { name: '时辰', symbol: '时', hoursPerDay, hours }
            },
            startTime: {
                year: startYear, month: startMonth, day: startDay, hour: startHour,
                display: `${name} ${startYear}年 ${startMonth}月 ${startDay}日 ${hours[startHour]?.name || ''}`
            }
        };
    }

    async function saveCalendarConfig() {
        if (!tsGameId) {
            showTsToast('请先保存游戏后再配置时空系统', 'error');
            return;
        }

        const data = validateCalendarForm();
        if (!data) return;

        const btn = document.getElementById('saveCalendarBtn');
        setLoading(btn, true);

        try {
            const result = await TimeSpaceAPI.saveCalendar(tsGameId, data);
            if (result.success) {
                calendarData = result.data;
                showTsToast(result.message || '历法配置已保存', 'success');
                updateCalendarPreview();
                setCalendarDirty(false);
            } else {
                showTsToast(result.message || '保存失败', 'error');
            }
        } catch (err) {
            console.error('[TimeSpace] Save calendar error:', err);
            showTsToast('保存失败：' + (err.message || '网络错误'), 'error');
        } finally {
            setLoading(btn, false);
        }
    }

    async function deleteCalendarConfig() {
        if (!tsGameId) return;
        if (!calendarData) {
            showTsToast('当前没有可删除的历法配置', 'warning');
            return;
        }
        if (!confirm('确定要删除当前游戏历法配置吗？此操作不可撤销。')) return;
        try {
            const result = await TimeSpaceAPI.deleteCalendar(tsGameId);
            if (result.success) {
                showTsToast('历法配置已删除', 'success');
                calendarData = null;
                const deleteBtn = document.getElementById('deleteCalendarBtn');
                if (deleteBtn) deleteBtn.style.display = 'none';
                initCalendarEditor();
                setCalendarDirty(false);
            } else {
                showTsToast(result.message || '删除失败', 'error');
            }
        } catch (err) {
            console.error('[TimeSpace] Delete calendar error:', err);
            showTsToast('删除失败', 'error');
        }
    }

    async function loadCalendarData() {
        if (!tsGameId) return;
        setPanelLoading('ts-panel-spacetime', true);
        try {
            const result = await TimeSpaceAPI.getCalendar(tsGameId);
            if (result.success && result.data) {
                calendarData = result.data;
                console.log('[TimeSpace] 日历配置已加载，数据存在:', tsGameId, calendarData);
            } else {
                calendarData = null;
                console.log('[TimeSpace] 日历配置不存在（游戏尚未保存历法配置）:', tsGameId);
            }
        } catch (err) {
            console.warn('[TimeSpace] 加载日历配置失败:', err);
            calendarData = null;
        } finally {
            setPanelLoading('ts-panel-spacetime', false);
            if (currentTab === 'spacetime') {
                refreshSpacetimeData();
            } else {
                initCalendarEditor();
            }
            // 根据历法是否存在显示/隐藏删除按钮
            const deleteBtn = document.getElementById('deleteCalendarBtn');
            if (deleteBtn) {
                deleteBtn.style.display = calendarData ? 'inline-block' : 'none';
            }
            // A1-3（2026-12-26）：重载服务端数据后清除未保存标记
            setCalendarDirty(false);
        }
    }

    // SETTINGS-P3-2026-0723: loadHuangjiRuntimeData() 已随 Chronicle 统计块整删（原 HuangjiModule 接线）
    function refreshSpacetimeData() {
        if (calendarData) {
            renderWorldAnchorForm();
            renderCalendarBasicForm();
            renderMonthsTable();
            renderHoursTable();
            updateCalendarPreview();
        } else {
            initSpacetimePanel();
        }
    }

    // ==================== 场景管理：只读列表 + 跳转完整编辑器 ====================
    function initSceneEditor() {
        // P1-2：settings 场景管理不再维护独立编辑弹窗，统一跳转 scene-editor.html
    }

    function openSceneInEditor(sceneId) {
        const gameId = document.getElementById('gameObjectId')?.value ||
                       new URLSearchParams(window.location.search).get('id') ||
                       tsGameId;
        if (!gameId) {
            showTsToast('请先保存游戏后再打开场景编辑器', 'warning');
            return;
        }
        const url = sceneId
            ? `/scene-editor.html?id=${encodeURIComponent(gameId)}&sceneId=${encodeURIComponent(sceneId)}`
            : `/scene-editor.html?id=${encodeURIComponent(gameId)}`;
        window.open(url, '_blank');
    }

    async function loadScenesList() {
        if (!tsGameId) {
            renderScenesTable([]);
            return;
        }
        setPanelLoading('ts-panel-scenes', true);
        try {
            const result = await TimeSpaceAPI.getScenes(tsGameId);
            scenesData = result.success ? (result.data || []) : [];
            renderScenesTable(scenesData);
        } catch (err) {
            console.warn('[TimeSpace] Load scenes error:', err);
            scenesData = [];
            renderScenesTable([]);
        } finally {
            setPanelLoading('ts-panel-scenes', false);
        }
    }

    function renderScenesTable(scenes) {
        const tbody = document.querySelector('#scenesTable tbody');
        const emptyState = document.getElementById('scenesEmptyState');
        if (!tbody) return;
        if (scenes.length === 0) {
            tbody.innerHTML = '';
            if (emptyState) emptyState.style.display = 'block';
            return;
        }
        if (emptyState) emptyState.style.display = 'none';

        tbody.innerHTML = scenes.map(s => `
            <tr data-scene-id="${escapeHtml(s._id || '')}" style="cursor: pointer;">
                <td><code style="background: rgba(138,109,59,0.15); padding: 2px 6px; border-radius: 4px; font-size: 12px;">${escapeHtml(s.sceneId || '')}</code></td>
                <td>${escapeHtml(s.sceneName || '')}${s.isStartScene ? ' <span class="badge badge-primary" title="建议默认出生点">🚪</span>' : ''}</td>
                <td>${escapeHtml(s.parentPath || '根场景')}</td>
                <td><span class="badge badge-${s.accessMode === 'open' ? 'success' : s.accessMode === 'soft' ? 'warning' : 'error'}">${s.accessMode || 'open'}</span></td>
                <td>
                    <button class="btn btn-sm btn-secondary" data-action="edit" data-scene-id="${escapeHtml(s._id || '')}">在编辑器打开</button>
                    <button class="btn btn-sm btn-danger" data-action="delete" data-scene-id="${escapeHtml(s._id || '')}">删除</button>
                </td>
            </tr>
        `).join('');
    }

    async function deleteSceneById(id) {
        if (!confirm('确定要删除这个场景吗？此操作不可撤销。')) return;
        try {
            const result = await TimeSpaceAPI.deleteScene(id);
            if (result.success) {
                showTsToast('场景已删除', 'success');
                loadScenesList();
            } else {
                showTsToast(result.message || '删除失败', 'error');
            }
        } catch (err) {
            console.error('[TimeSpace] Delete scene error:', err);
            showTsToast('删除失败', 'error');
        }
    }

    // ==================== 天下大势面板（TD-FACTIONREL-TL4 · 令 §六 Q-1 A 案定音） ====================
    // 形态 = **只读总览**（5 层凝缩珠列表 + 历法三标 + 计数）+ 「🐉 打开天下大势编辑器」跳
    //   qianlong-editor.html?ownerType=world&characterId=world&game=<书>&save=<档>&saveName=<档名>
    //   （★`characterId=world` 灌同一参数槽·§九.2-③ 定夺·复用 TL-3 全部编辑能力·零新编辑器）。
    // 数据源 = Q-2 定音**等价路径** GET /api/characters/world/qianlong?ownerType=world&saveId=<档>
    //   （loadOwner 单入口·world 合成 owner·window.API 自动注 Bearer）。
    async function initWorldChroniclePanel() {
        const container = document.getElementById('worldChronicleContent');
        if (!container) return;
        // 档上下文（P1 §二-19）：#saveSelector ∥ localStorage 兜底
        const curSave = getCurrentSaveId() || localStorage.getItem('galgame_current_save_id') || '';
        // 档间语义警示（TL-4c·令 Q-5·★TL-6 T3 口径修订 2026-09-19）：写哪档落哪档·档间不自动同步（模板物化/显式同步除外）
        const syncWarn = '<div style="font-size:12px;color:var(--text-secondary);margin-bottom:12px;">⚠ 天下大势潜龙珠按存档物化——写哪档落哪档 · 档间不自动同步（模板物化/显式同步除外）</div>';
        if (!curSave) {
            // ★无档响亮提示（照 settings-factions.js fcQianlong 先形）：不打开空编辑器
            container.innerHTML = syncWarn + `
                <div class="empty-state">
                    <div class="empty-icon">📜</div>
                    <div class="empty-title">天下大势潜龙珠按存档物化</div>
                    <div class="empty-desc">请先在游戏内开档（当前无活动存档 · 模板层归 TL-6）</div>
                </div>`;
            showTsToast('天下大势潜龙珠按存档物化——请先在游戏内开档', 'warning');
            return;
        }
        setPanelLoading('ts-panel-worldChronicle', true);
        try {
            const result = await window.API.get('/characters/world/qianlong', {
                saveId: curSave, ownerType: 'world', gameId: tsGameId || undefined
            });
            const d = (result && result.data) || result || {};
            const g = d.groups || {};
            const fwHigh = g.frameworkHigh || [];
            const eraFw = g.eraFramework || [];
            const yearFw = g.yearFramework || [];
            const events = g.eventBeads || [];
            // ★D-8 义①（2026-09-30 已批：不改名·只标"镜像/非权威"）：
            //   本表 = `LAYER_NAMES` 的**第 4 份前端载体**（5 键）· **客户端镜像·非权威**（浏览器不能 require 后端）。
            //   权威根 = `backend/config/time-hierarchy.js` 的 `LAYER_ORDER` + `TIME_HIERARCHY.LAYER_NAMES`
            //   （权威声明 = `docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1`）。
            //   ★同族镜像另两处：`public/js/qianlong-editor/axis.js`（`QEAxis` 唯一客户端镜像）·
            //     `public/js/qianlong-editor/bead-editor.js:249-250`；权威加/改层 ⇒ 三处须同改。
            //   ★本次**未**改为走 `QEAxis`（"收口镜像"属结构变更·候裁未批）⇒ 只加注，行为一字不动。
            const LAYER_CN = { origin: '元', epoch: '会', cycle: '运', era: '世', year: '年' };
            const layerCount = {};
            fwHigh.concat(eraFw, yearFw).forEach(b => {
                layerCount[b.layerType] = (layerCount[b.layerType] || 0) + 1;
            });
            const countLine = ['origin', 'epoch', 'cycle', 'era', 'year']
                .filter(k => layerCount[k])
                .map(k => `${LAYER_CN[k]}×${layerCount[k]}`).join(' · ');
            const beadLine = (b) => {
                const lb = b.labels || {};
                const labelTxt = [lb.dahuangLabel, lb.eraLabel, lb.relativeLabel].filter(Boolean).join('｜');
                return `<div style="padding:6px 10px;border-bottom:1px solid var(--border);font-size:12px;">
                    <span style="color:#d4a574;">${escapeHtml(b.ageTag || '')}</span>
                    <span style="margin-left:8px;">${escapeHtml((b.summary || '').slice(0, 60))}</span>
                    ${labelTxt ? `<div style="font-size:11px;color:var(--text-secondary);">📍 ${escapeHtml(labelTxt)}</div>` : ''}
                </div>`;
            };
            const groupHtml = (title, icon, arr) => arr.length ? `
                <div class="card" style="margin-bottom:12px;">
                    <div class="card-header"><h3 class="card-title" style="font-size:14px;">${icon} ${title}（${arr.length}）</h3></div>
                    <div class="card-body" style="padding:0;max-height:260px;overflow:auto;">${arr.map(beadLine).join('')}</div>
                </div>` : '';
            container.innerHTML = syncWarn + `
                <div class="card" style="margin-bottom:12px;">
                    <div class="card-body" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
                        <div>
                            <strong>🌐 天下大势 · 当前档凝缩骨架</strong>
                            <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;">
                                ${countLine || '（尚无凝缩珠——可在编辑器内点「↻ 重建天下大势框架珠」产出）'} · 事件珠×${events.length}
                            </div>
                        </div>
                        <button class="btn btn-primary" data-action="openWorldChronicleEditor">🐉 打开天下大势编辑器</button>
                        <button class="btn btn-secondary" data-action="openWorldChronicleTemplate" title="作者正源（__template__）——血肉写在这里，万档物化/显式同步下发">📜 天下正源（模板层）</button>
                    </div>
                </div>`
                + groupHtml('元 · 会 · 运（高层框架）', '🏔️', fwHigh)
                + groupHtml('世（世级框架）', '🏛️', eraFw)
                + groupHtml('年（年级框架）', '📅', yearFw)
                + groupHtml('作者补录事件珠', '✍️', events);
        } catch (err) {
            console.error('[TimeSpace] 天下大势总览加载失败:', err);
            container.innerHTML = syncWarn + `<div class="empty-state"><div class="empty-icon">⚠</div><div class="empty-title">加载失败</div><div class="empty-desc">${escapeHtml(err.message || String(err))}</div></div>`;
        } finally {
            setPanelLoading('ts-panel-worldChronicle', false);
        }
    }

    // 「🐉 打开天下大势编辑器」——★无档 ⇒ 响亮提示·不打开空编辑器（faction 先形同纪律）
    function openWorldChronicleEditor() {
        const curSave = getCurrentSaveId() || localStorage.getItem('galgame_current_save_id') || '';
        if (!curSave) {
            showTsToast('天下大势潜龙珠按存档物化——请先在游戏内开档（模板层归 TL-6）', 'warning');
            return;
        }
        const selEl = document.getElementById('saveSelector');
        const saveName = (selEl && selEl.selectedOptions && selEl.selectedOptions[0]
            && selEl.selectedOptions[0].value === curSave)
            ? (selEl.selectedOptions[0].textContent || '') : '';
        window.open('qianlong-editor.html?ownerType=world&characterId=world'
            + '&game=' + encodeURIComponent(tsGameId || '')
            + '&save=' + encodeURIComponent(curSave)
            + '&saveName=' + encodeURIComponent(saveName),
            '_blank', 'width=1440,height=900');
    }

    // 「📜 天下正源（模板层）」（2026-09-24 雷实测抓获「看不到模板」）——模板态 = **不带 save 参数**
    //   （编辑器 main.js：无 save ⇒ mode='template'·TL-6 W6 已对 world 放行模板态）。
    //   模板层 = 作者正源：血肉写一次，开档物化/「同步到当前档」显式下发（E2/T3）。
    function openWorldChronicleTemplate() {
        window.open('qianlong-editor.html?ownerType=world&characterId=world'
            + '&game=' + encodeURIComponent(tsGameId || ''),
            '_blank', 'width=1440,height=900');
    }

    // ==================== 静态事件绑定 ====================
    function bindTimeSpaceStaticEvents() {
        // Tab 切换按钮事件委托
        const timeSpaceTabs = document.getElementById('timeSpaceTabs');
        if (timeSpaceTabs) {
            timeSpaceTabs.addEventListener('click', (e) => {
                const tabBtn = e.target.closest('[data-timespace-tab]');
                if (!tabBtn) return;
                switchTimeSpaceTab(tabBtn.dataset.timespaceTab);
            });
        }

        // 场景编辑器打开按钮（从 settings.html 迁移的静态内联事件）
        const timeSpaceTabContent = document.getElementById('timeSpaceTabContent');
        if (timeSpaceTabContent) {
            timeSpaceTabContent.addEventListener('click', (e) => {
                const btn = e.target.closest('[data-action]');
                if (!btn) return;
                const action = btn.dataset.action;

                if (action === 'openSceneEditor') {
                    const gameId = document.getElementById('gameObjectId')?.value ||
                                   new URLSearchParams(window.location.search).get('id') ||
                                   tsGameId;
                    if (!gameId) {
                        showTsToast('请先保存游戏后再打开场景编辑器', 'warning');
                        return;
                    }
                    window.open(`/scene-editor.html?id=${encodeURIComponent(gameId)}`, '_blank');
                    return;
                }

                // 时空锚点 / 历法面板按钮
                if (action === 'deleteCalendarConfig') { deleteCalendarConfig(); return; }
                if (action === 'addMonthRow') { addMonthRow(); return; }
                if (action === 'addHourRow') { addHourRow(); return; }
                if (action === 'saveCalendarConfig') { saveCalendarConfig(); return; }
                if (action === 'refreshSpacetimeData') {
                    // A1-3（2026-12-26）：刷新会用服务端数据重渲染，先确认未保存修改
                    if (!confirmDiscardCalendarChanges('刷新数据')) return;
                    setCalendarDirty(false);
                    refreshSpacetimeData();
                    return;
                }
                // ★TD-FACTIONREL-TL4：天下大势编辑器入口（Q-1 A 案·跳 qianlong-editor 复用 TL-3）
                if (action === 'openWorldChronicleEditor') { openWorldChronicleEditor(); return; }
                if (action === 'openWorldChronicleTemplate') { openWorldChronicleTemplate(); return; }
            });

            // A1-3（2026-12-26）：历法表单输入/变更即标记未保存（仅时空体系面板内）
            timeSpaceTabContent.addEventListener('input', (e) => {
                const target = e.target;
                if (!target || !target.closest || !target.closest('#ts-panel-spacetime')) return;
                if (target.id === 'calMonthsPerYear') return; // 由 change 分支按确认结果标记
                markCalendarDirty();
            });

            // 每年月数输入
            // SETTINGS-P3-2026-0723: huangjiLayerSelect 已随时间线预览块删除，原 onHuangjiLayerChange 分支移除
            timeSpaceTabContent.addEventListener('change', (e) => {
                const target = e.target;
                if (!target || !target.closest || !target.closest('#ts-panel-spacetime')) return;
                if (target.id === 'calMonthsPerYear' && typeof onMonthsPerYearChange === 'function') {
                    const wasDirty = calendarDirty;
                    const applied = onMonthsPerYearChange();
                    if (!applied) setCalendarDirty(wasDirty);
                    return;
                }
                markCalendarDirty();
            });

            // 月份/时辰表格删除按钮委托
            const monthsTable = document.getElementById('monthsTable');
            if (monthsTable) {
                monthsTable.addEventListener('click', (e) => {
                    const btn = e.target.closest('[data-action="removeMonthRow"]');
                    if (btn && typeof removeMonthRow === 'function') {
                        removeMonthRow(btn);
                    }
                });
            }

            const hoursTable = document.getElementById('hoursTable');
            if (hoursTable) {
                hoursTable.addEventListener('click', (e) => {
                    const btn = e.target.closest('[data-action="removeHourRow"]');
                    if (btn && typeof removeHourRow === 'function') {
                        removeHourRow(btn);
                    }
                });
            }
        }

        // A1-5（2026-12-26）：存档上下文提示条随 #saveSelector 变化/重建同步（只读）
        const saveSelector = document.getElementById('saveSelector');
        if (saveSelector) {
            saveSelector.addEventListener('change', updateTimeSpaceSaveContext);
            if (typeof MutationObserver === 'function') {
                const observer = new MutationObserver(() => updateTimeSpaceSaveContext());
                observer.observe(saveSelector, { childList: true, subtree: true, characterData: true });
            }
        }
        updateTimeSpaceSaveContext();
    }
    // ==================== 主初始化 & 数据加载 ====================
    function initTimeSpaceModule() {
        console.log('[TimeSpace] Initializing module v2...');
        tsGameId = resolveGameId();

        // 绑定静态内联事件迁移后的 DOM 事件
        bindTimeSpaceStaticEvents();

        // A1-1（2026-12-26）：首开不再空白——按 URL tab 参数（缺省 spacetime）先落视觉态，再按原分支加载数据
        const initialTab = resolveInitialTimeSpaceTab();
        currentTab = initialTab;
        applyTimeSpaceTabVisual(initialTab);
        updateTimeSpaceSaveContext();

        // 场景表格事件委托（替代 inline onclick，解决 XSS/语法风险）
        const scenesTable = document.getElementById('scenesTable');
        if (scenesTable) {
            scenesTable.addEventListener('click', (e) => {
                const btn = e.target.closest('button[data-action]');
                const row = e.target.closest('tr[data-scene-id]');
                if (row && !btn) {
                    const sceneId = row.dataset.sceneId;
                    const scene = (typeof scenesData !== 'undefined' ? scenesData : []).find(s => (s._id || '') === sceneId);
                    if (scene && window.settingsRightPanel && typeof window.settingsRightPanel.selectObject === 'function') {
                        window.settingsRightPanel.selectObject({
                            type: 'scene',
                            title: scene.sceneName || scene.sceneId || '未命名场景',
                            icon: '🎭',
                            data: scene
                        }, 'time-space');
                    }
                    return;
                }
                if (!btn) return;
                const action = btn.dataset.action;
                const sceneId = btn.dataset.sceneId;
                if (!sceneId) return;
                if (action === 'edit') {
                    openSceneInEditor(sceneId);
                } else if (action === 'delete') {
                    deleteSceneById(sceneId);
                }
            });
        }

        // 只做最小初始化，数据加载在 loadTimeSpaceData 中处理
        // 如果有有效 gameId，才立即加载数据
        if (tsGameId) {
            loadTimeSpaceData();
        } else {
            console.log('[TimeSpace] 等待游戏数据加载...');
            initCalendarEditor();
            initSceneEditor();
            if (window.ScheduleEditor && typeof window.ScheduleEditor.initScheduleEditor === 'function') {
                window.ScheduleEditor.initScheduleEditor();
            }
            switchTimeSpaceTab(initialTab);
        }
    }

    async function loadTimeSpaceData() {
        tsGameId = await resolveGameIdAsync();
        console.log('[TimeSpace] loadTimeSpaceData called, window.gameId:', window.gameId, 'tsGameId:', tsGameId);
        // A1-3（2026-12-26）：重新加载服务端数据会覆盖未保存的历法修改，先确认（首次加载 dirty=false 不弹）
        if (currentTab === 'spacetime' && calendarDirty) {
            if (!confirmDiscardCalendarChanges('重新加载数据')) return;
            setCalendarDirty(false);
        }
        if (!tsGameId) {
            // 没有游戏ID时，显示默认表单但提示需要保存
            showTsToast('提示：时空配置需要先保存游戏才能持久化到后端', 'warning');
            // 使用默认数据初始化表单
            calendarData = null;
            initCalendarEditor();
            initSceneEditor();
            if (window.ScheduleEditor && typeof window.ScheduleEditor.initScheduleEditor === 'function') {
                window.ScheduleEditor.initScheduleEditor();
            }
            return;
        }
        if (!document.getElementById('ts-panel-spacetime')) {
            location.reload();
            return;
        }
        // 初始化日程编辑器（如果未初始化）
        if (window.ScheduleEditor && typeof window.ScheduleEditor.initScheduleEditor === 'function') {
            window.ScheduleEditor.initScheduleEditor();
        }
        if (currentTab === 'spacetime') {
            initSpacetimePanel();
            await loadCalendarData();
        } else if (currentTab === 'scenes') {
            await loadScenesList();
        } else if (currentTab === 'schedules') {
            if (window.ScheduleEditor && typeof window.ScheduleEditor.loadCharactersForSchedule === 'function') {
                await window.ScheduleEditor.loadCharactersForSchedule();
            }
        } else if (currentTab === 'worldChronicle') {
            // ★TD-FACTIONREL-TL4（P1 §二-18）：防「直接落在该 tab 刷新」空渲染
            await initWorldChroniclePanel();
        }
    }



    function forwardToScheduleEditor(name) {
        return function(...args) {
            if (window.ScheduleEditor && typeof window.ScheduleEditor[name] === 'function') {
                return window.ScheduleEditor[name](...args);
            }
            console.warn(`[TimeSpace] ScheduleEditor.${name} not available`);
        };
    }
    const onScheduleCharacterChange = forwardToScheduleEditor('onScheduleCharacterChange');
    const loadCharactersForSchedule = forwardToScheduleEditor('loadCharactersForSchedule');
    const saveScheduleConfig = forwardToScheduleEditor('saveScheduleConfig');
    const deleteCurrentSchedule = forwardToScheduleEditor('deleteCurrentSchedule');
    const onScheduleIsolationChange = forwardToScheduleEditor('onScheduleIsolationChange');

    // ==================== 导出到全局（最小必要集合） ====================
    window.switchTimeSpaceTab = switchTimeSpaceTab;
    window.onScheduleIsolationChange = onScheduleIsolationChange;
    window.refreshSpacetimeData = refreshSpacetimeData;
    window.onScheduleCharacterChange = onScheduleCharacterChange;
    window.loadCharactersForSchedule = loadCharactersForSchedule;
    // SETTINGS-P3-2026-0723: window.loadHuangjiRuntimeData 导出已随 Chronicle 统计块移除
    window.saveScheduleConfig = saveScheduleConfig;
    window.deleteCurrentSchedule = deleteCurrentSchedule;
    window.showTsToast = showTsToast;
    window.initTimeSpaceModule = initTimeSpaceModule;
    window.loadTimeSpaceData = loadTimeSpaceData;
    window.getCurrentSaveId = getCurrentSaveId;
    window.isCalendarDirty = isCalendarDirty;
    window.updateTimeSpaceSaveContext = updateTimeSpaceSaveContext;

    // 暴露 TimeSpaceState 供 ScheduleEditor 同步状态
    window.TimeSpaceState = {
        get tsGameId() { return tsGameId; },
        get calendarData() { return calendarData; },
        get scenesData() { return scenesData; },
        get charactersList() { return charactersList; },
        getCurrentSaveId
    };

    // 暴露 TimeSpaceAPI 供 ScheduleEditor 调用（使用顶部 v2 封装，统一走 window.API）
    window.TimeSpaceAPI = TimeSpaceAPI;

    // 订阅页面切换事件
    if (window.settingsEventBus) {
        window.settingsEventBus.on('page:switch:time-space', () => {
            loadTimeSpaceData();
        });
    }

    // A1-3（2026-12-26）：存在未保存的历法/日程修改时，离开或刷新页面先提示
    window.addEventListener('beforeunload', (e) => {
        if (calendarDirty || isScheduleEditorDirty()) {
            e.preventDefault();
            e.returnValue = '';
            return '';
        }
        return undefined;
    });

    console.log('[TimeSpace] Module v2 loaded');
})();