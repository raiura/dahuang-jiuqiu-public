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
    // 2026-12-30：天下大势面板无档提示去重（同一初始化周期/同一状态只提示一次，避免多次触发叠层遮住模板标识条）
    let worldChronicleToastState = null;
    // ★2026-12-30 雷定音（设置页作者视图「查看档」）：只切换本面板读取的 saveId，不改游戏当前档、不改存档数据
    //   null = 未显式选择（跟随既有档上下文：#saveSelector → window.currentSaveId → localStorage）
    //   '__template__' = 显式看书籍模板层；其它 = 显式看某个存档 id
    //   ★绝不写 window.currentSaveId / localStorage.galgame_current_save_id / StateBridge / #saveSelector
    let viewSaveOverride = null;
    let viewSaveList = [];
    let viewSaveListSeq = 0;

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
        const stickyBar = document.getElementById('calendarStickyBar');
        if (stickyBar) stickyBar.dataset.dirty = calendarDirty ? 'true' : 'false';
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

    // ==================== A1 遗留（B3 2026-12-30）：页签写回 URL，F5 后仍停留原页签 ====================
    function syncTimeSpaceTabToUrl(tabName) {
        if (!TIME_SPACE_TABS.includes(tabName)) return;
        try {
            const url = new URL(window.location.href);
            if (url.searchParams.get('tab') === tabName) return;
            url.searchParams.set('tab', tabName);
            if (window.history && typeof window.history.replaceState === 'function') {
                window.history.replaceState(null, '', url.toString());
            }
        } catch (err) {
            // URL 写回失败不影响页签切换
        }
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
        syncTimeSpaceTabToUrl(tabName);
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

    // ==================== 2026-12-30：设置页作者视图「查看档」下拉 ====================
    // 有效查看档：显式「查看档」覆盖值优先；未显式选择时跟随既有档上下文（只读，不写共享状态）
    function resolvePanelViewSaveId() {
        if (viewSaveOverride !== null) {
            return viewSaveOverride || WORLD_CHRONICLE_TEMPLATE_SAVE_ID;
        }
        const ctx = resolveSaveContextInfo();
        return ctx.saveId || WORLD_CHRONICLE_TEMPLATE_SAVE_ID;
    }

    function isTemplateSaveId(saveId) {
        return !saveId || saveId === WORLD_CHRONICLE_TEMPLATE_SAVE_ID;
    }

    function resolveViewSaveLabel(saveId) {
        if (isTemplateSaveId(saveId)) return '书籍模板（作者正源）';
        const hit = (viewSaveList || []).find(s => String(s._id || s.id || '') === String(saveId));
        if (hit && hit.name) return String(hit.name);
        const sel = document.getElementById('saveSelector');
        if (sel && sel.options) {
            const opt = Array.from(sel.options).find(o => o.value === saveId);
            if (opt) return String(opt.textContent || '').replace(/\s+/g, ' ').trim();
        }
        return String(saveId);
    }

    function updateTimeSpaceSaveContext() {
        const bar = document.getElementById('timeSpaceSaveContext');
        if (!bar) return;
        const viewSaveId = resolvePanelViewSaveId();
        const isTemplate = isTemplateSaveId(viewSaveId);
        const active = resolveSaveContextInfo();
        bar.dataset.saveId = isTemplate ? '' : viewSaveId;
        if (!isTemplate) {
            // 未显式切档时沿用既有提示条文案/标签口径（有档行为与改前等价）
            const label = (viewSaveOverride === null && active.saveId === viewSaveId)
                ? active.label
                : resolveViewSaveLabel(viewSaveId);
            bar.textContent = `当前操作存档：${label && label !== viewSaveId ? label + '（' + viewSaveId + '）' : viewSaveId}`;
        } else if (active.saveId) {
            // 有活动存档但作者显式切到书籍模板：只读说明，不误导成“无活动存档”
            bar.textContent = '当前操作存档：查看档已选书籍模板（只读查看书籍模板层；不改游戏当前档）';
        } else {
            // 未选存档（默认）：保持上一批 r2 文案不变
            bar.textContent = '当前操作存档：未选择存档（天下大势当前显示书籍模板层；开档或选定存档后可查看该档物化结果）';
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

    function escapeAttr(text) {
        if (text === null || text === undefined) return '';
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function toInt(value, fallback) {
        const n = parseInt(value, 10);
        return Number.isNaN(n) ? fallback : n;
    }

    function parseStrictInt(raw) {
        if (raw === null || raw === undefined) return NaN;
        const text = String(raw).trim();
        if (!/^-?\d+$/.test(text)) return NaN;
        const n = Number(text);
        return Number.isSafeInteger(n) ? n : NaN;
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

        // B1（2026-12-30）：时空体系页重排——上方只读概览（世界原点 + 皇极九层级），下方历法编辑器（分组折叠 + 粘性保存条 + 实时预览）
        if (!container.querySelector('#spacetimeInner')) {
            container.innerHTML = `
                <div id="spacetimeInner">
                    <div class="ts-readonly-overview">
                        <!-- 1. 世界原点只读卡 -->
                        <div class="card ts-readonly-card">
                            <div class="card-header">
                                <h3 class="card-title">🌍 世界原点（只读概览）</h3>
                                <span class="ts-card-hint">元 · 会 · 运 · 世 · 年 · 月 · 日 · 时辰</span>
                            </div>
                            <div class="card-body" id="worldAnchorSummary"></div>
                        </div>

                        <!-- 2. 皇极经世书九层级只读卡 -->
                        <div class="card ts-readonly-card">
                            <div class="card-header">
                                <h3 class="card-title">📐 皇极经世书九层级</h3>
                                <span class="ts-card-hint">由大到小：元 → 刻</span>
                            </div>
                            <div class="card-body" id="huangjiLayersOverview"></div>
                        </div>
                    </div>

                    <!-- 3. 历法编辑器（分组折叠 + 粘性保存条） -->
                    <div class="card ts-calendar-editor" id="calendarEditorCard">
                        <div class="ts-sticky-save-bar" id="calendarStickyBar" data-dirty="false">
                            <div class="ts-sticky-main">
                                <span class="ts-sticky-title">📅 历法编辑器</span>
                                <!-- A1-3（2026-12-26）：未保存修改标记 -->
                                <span id="calendarDirtyIndicator" class="ts-dirty-indicator" style="display: none;">● 有未保存的修改</span>
                            </div>
                            <div class="ts-sticky-preview" id="calendarStickyPreview" aria-live="polite"></div>
                            <div class="ts-sticky-actions">
                                <button class="btn btn-primary" id="saveCalendarBtn" data-action="saveCalendarConfig" title="保存时空配置到当前游戏">💾 保存时空配置</button>
                                <button class="btn btn-secondary" id="restoreCalendarBtn" data-action="restoreCalendarForm" title="放弃未保存的修改，恢复上次保存的历法内容">↩️ 恢复已保存</button>
                                <button class="btn btn-secondary" id="reloadCalendarBtn" data-action="reloadCalendarData" title="重新从服务器读取历法配置">🔄 重新加载</button>
                                <button class="btn btn-sm btn-danger" id="deleteCalendarBtn" data-action="deleteCalendarConfig" title="删除当前游戏的历法配置（不可撤销）" aria-label="删除历法配置" style="display:none;">🗑️ 删除历法</button>
                            </div>
                        </div>
                        <div class="card-body" id="calendarDetailSection">
                            <details class="ts-editor-group" id="calGroupBasic" open>
                                <summary>① 基本信息</summary>
                                <div id="calendarBasicForm"></div>
                            </details>
                            <details class="ts-editor-group" id="calGroupMonths" open>
                                <summary>② 月份表 <span class="ts-group-meta" id="monthsGroupMeta"></span></summary>
                                <div class="ts-group-toolbar">
                                    <span class="ts-group-hint">每行一个月，名称必填；索引用于排序与展示</span>
                                    <button class="btn btn-sm btn-secondary" data-action="addMonthRow" title="在月份表末尾添加一个月">+ 添加月份</button>
                                </div>
                                <div class="table-container">
                                    <table class="table" id="monthsTable">
                                        <thead><tr><th>索引</th><th>名称</th><th>季节</th><th>氛围描述</th><th>操作</th></tr></thead>
                                        <tbody></tbody>
                                    </table>
                                </div>
                            </details>
                            <details class="ts-editor-group" id="calGroupHours" open>
                                <summary>③ 时辰表 <span class="ts-group-meta" id="hoursGroupMeta"></span></summary>
                                <div class="ts-group-toolbar">
                                    <span class="ts-group-hint">索引不可重复；起止时为一天内的时钟刻度</span>
                                    <button class="btn btn-sm btn-secondary" data-action="addHourRow" title="在时辰表末尾添加一个时辰">+ 添加时辰</button>
                                </div>
                                <div class="table-container">
                                    <table class="table" id="hoursTable">
                                        <thead><tr><th>索引</th><th>名称</th><th>起始时</th><th>结束时</th><th>氛围描述</th><th>操作</th></tr></thead>
                                        <tbody></tbody>
                                    </table>
                                </div>
                            </details>
                            <details class="ts-editor-group" id="calGroupPreview" open>
                                <summary>④ 实时预览</summary>
                                <div class="card-body ts-preview-body" id="calendarPreview"></div>
                            </details>
                        </div>
                    </div>
                </div>
            `;
        }

        renderMonthsTable();
        renderHoursTable();
        renderCalendarBasicForm();
        renderHuangjiLayersOverview();
        renderWorldAnchorSummary();
        updateCalendarPreview();
        setCalendarDirty(calendarDirty);
        // SETTINGS-P3-2026-0723: loadHuangjiRuntimeData() 调用已随 Chronicle 统计块移除
    }

    function getHourTableRowsData() {
        const rows = Array.from(document.querySelectorAll('#hoursTable tbody tr'));
        if (rows.length > 0) {
            return rows.map((row, idx) => ({
                index: toInt(row.querySelector('.hour-index')?.value, idx),
                name: (row.querySelector('.hour-name')?.value || '').trim(),
                startHour: toInt(row.querySelector('.hour-start')?.value, 0),
                endHour: toInt(row.querySelector('.hour-end')?.value, 0),
                atmosphere: (row.querySelector('.hour-atmosphere')?.value || '').trim()
            }));
        }
        const hours = calendarData?.timeUnits?.hour?.hours;
        if (Array.isArray(hours) && hours.length > 0) {
            return hours.map((h, idx) => ({
                index: h.index ?? idx,
                name: h.name || '',
                startHour: h.startHour ?? 0,
                endHour: h.endHour ?? 0,
                atmosphere: h.atmosphere || ''
            }));
        }
        return getDefaultHours().map((h, idx) => ({ ...h, index: h.index ?? idx }));
    }

    function buildStartHourOptionsHtml(selectedValue, allowMissingOption) {
        const rows = getHourTableRowsData();
        const target = String(selectedValue === null || selectedValue === undefined ? '' : selectedValue);
        const seen = new Set(rows.map((h, i) => String(h.index ?? i)));
        let html = rows.map((h, i) => {
            const value = String(h.index ?? i);
            const selected = value === target ? ' selected' : '';
            const label = `${value} · ${h.name || '未命名时辰'}（${h.startHour}–${h.endHour}时）`;
            return `<option value="${escapeAttr(value)}"${selected}>${escapeAttr(label)}</option>`;
        }).join('');
        if (allowMissingOption !== false && !seen.has(target)) {
            html = `<option value="${escapeAttr(target)}" selected>索引 ${escapeAttr(target)}（当前历法时辰表中不存在）</option>` + html;
        }
        return html;
    }

    function refreshStartHourOptions() {
        const select = document.getElementById('calStartHour');
        if (!select) return;
        const previous = select.value;
        select.innerHTML = buildStartHourOptionsHtml(previous, false);
        const stillExists = Array.from(select.options).some(opt => opt.value === previous);
        if (stillExists) {
            select.value = previous;
        } else if (select.options.length > 0) {
            select.value = select.options[0].value;
        }
    }

    function renderWorldAnchorSummary() {
        const container = document.getElementById('worldAnchorSummary');
        if (!container) return;

        const data = calendarData || {};
        const at = data.anchorTime || {};
        const st = data.startTime || {};
        const readVal = (id, fallback) => {
            const el = document.getElementById(id);
            if (!el) return fallback;
            const raw = el.value;
            return (raw === '' || raw === null || raw === undefined) ? fallback : raw;
        };
        const origin = readVal('anchorOrigin', at.origin || 1);
        const epoch = readVal('anchorEpoch', at.epoch || 1);
        const cycle = readVal('anchorCycle', at.cycle || 1);
        const era = readVal('anchorEra', at.era || 1);
        const year = readVal('calStartYear', st.year || 3421);
        const month = readVal('calStartMonth', st.month || 1);
        const day = readVal('calStartDay', st.day || 1);

        const hourSelect = document.getElementById('calStartHour');
        const hourVal = hourSelect ? hourSelect.value : String(st.hour ?? 0);
        const hourRows = getHourTableRowsData();
        const hourRow = hourRows.find(h => String(h.index) === String(hourVal))
            || hourRows[toInt(hourVal, 0)]
            || null;
        const hourDisplay = hourRow
            ? `${hourRow.index} · ${hourRow.name || '未命名时辰'}（${hourRow.startHour}–${hourRow.endHour}时）`
            : `索引 ${hourVal}`;

        const monthCount = document.querySelectorAll('#monthsTable tbody tr').length || (data.timeUnits?.month?.months || []).length || 12;
        const daysPerMonth = readVal('calDaysPerMonth', data.timeUnits?.month?.daysPerMonth || 30);
        const hoursPerDay = readVal('calHoursPerDay', data.timeUnits?.hour?.hoursPerDay || 12);

        const tiles = [
            { key: 'origin', name: '元', value: `${origin} 元`, hint: '1元 = 12会 = 129600年' },
            { key: 'epoch', name: '会', value: `${epoch} 会`, hint: '1会 = 30运 = 10800年' },
            { key: 'cycle', name: '运', value: `${cycle} 运`, hint: '1运 = 12世 = 360年' },
            { key: 'era', name: '世', value: `${era} 世`, hint: '1世 = 30年' },
            { key: 'year', name: '年', value: `${year} 年`, hint: `1年 = ${monthCount}月` },
            { key: 'month', name: '月', value: `${month} 月`, hint: `1月 = ${daysPerMonth}日` },
            { key: 'day', name: '日', value: `${day} 日`, hint: `1日 = ${hoursPerDay}辰` },
            { key: 'hour', name: '时辰', value: hourDisplay, hint: `1日 = ${hoursPerDay}时辰 · 时辰表 ${hourRows.length} 项` }
        ];

        container.innerHTML = `
            <div class="ts-anchor-grid">
                ${tiles.map(tile => `
                    <div class="ts-anchor-tile" data-anchor-dim="${tile.key}">
                        <div class="ts-anchor-name">${tile.name}</div>
                        <div class="ts-anchor-value" title="${escapeAttr(tile.value)}">${escapeHtml(tile.value)}</div>
                        <div class="ts-anchor-hint">${escapeHtml(tile.hint)}</div>
                    </div>
                `).join('')}
            </div>
            <div class="ts-anchor-note">
                元 · 会 · 运 · 世为皇极经世书高位锚点，年 · 月 · 日 · 时辰为起始时刻；修改请使用下方「历法编辑器」中的对应字段。
                ${calendarData ? '' : '当前尚未保存历法配置，以上为默认值。'}
            </div>
        `;
    }

    function renderHuangjiLayersOverview() {
        const container = document.getElementById('huangjiLayersOverview');
        if (!container) return;

        const data = calendarData || {};
        const monthCount = document.querySelectorAll('#monthsTable tbody tr').length || (data.timeUnits?.month?.months || []).length || 12;
        const daysPerMonth = toInt(document.getElementById('calDaysPerMonth')?.value, data.timeUnits?.month?.daysPerMonth || 30);
        const hoursPerDay = toInt(document.getElementById('calHoursPerDay')?.value, data.timeUnits?.hour?.hoursPerDay || 12);

        // B1（2026-12-30）：面向用户的层级说明（不再裸呈内部状态键与 L8..L0 层级编号）
        const LAYERS = [
            { name: '元', desc: '1元 = 12会 = 129600年', state: 'carry', stateText: '进位已通 · 凝练预留' },
            { name: '会', desc: '1会 = 30运 = 10800年', state: 'carry', stateText: '进位已通 · 凝练预留' },
            { name: '运', desc: '1运 = 12世 = 360年', state: 'carry', stateText: '进位已通 · 凝练预留' },
            { name: '世', desc: '1世 = 30年', state: 'carry', stateText: '进位已通 · 凝练预留' },
            { name: '年', desc: `1年 = ${monthCount}月`, state: 'live', stateText: '参与运行' },
            { name: '月', desc: `1月 = ${daysPerMonth}日`, state: 'live', stateText: '参与运行' },
            { name: '日', desc: `1日 = ${hoursPerDay}辰`, state: 'live', stateText: '参与运行' },
            { name: '辰', desc: '原始时辰记录', state: 'live', stateText: '参与运行' },
            { name: '刻', desc: '更细粒度', state: 'plan', stateText: '规划预留' }
        ];

        container.innerHTML = `
            <div class="ts-tier-legend">
                <span class="ts-tier-legend-item ts-tier-legend-live">● 参与运行</span>
                <span class="ts-tier-legend-item ts-tier-legend-carry">◆ 进位已通 · 凝练预留</span>
                <span class="ts-tier-legend-item ts-tier-legend-plan">○ 规划预留</span>
            </div>
            <div class="ts-tier-ladder">
                ${LAYERS.map(layer => `
                    <div class="ts-tier ts-tier--${layer.state}">
                        <div class="ts-tier-name">${layer.name}</div>
                        <div class="ts-tier-desc">${layer.desc}</div>
                        <div class="ts-tier-state">${layer.stateText}</div>
                    </div>
                `).join('')}
            </div>
            <div class="ts-tier-footnote">
                由「刻」到「元」逐级凝练，由「元」到「刻」逐级裂变；年 / 月 / 日 / 辰当前参与运行，元 / 会 / 运 / 世的进位换算已通、凝练预留，刻层为规划预留。
            </div>
        `;
    }

    function initCalendarEditor() {
        renderMonthsTable();
        renderHoursTable();
        renderCalendarBasicForm();
        renderHuangjiLayersOverview();
        renderWorldAnchorSummary();
        updateCalendarPreview();
    }

    function renderEditorGroupMeta() {
        const monthCount = document.querySelectorAll('#monthsTable tbody tr').length;
        const monthMeta = document.getElementById('monthsGroupMeta');
        if (monthMeta) monthMeta.textContent = `（共 ${monthCount} 月）`;
        const hourCount = document.querySelectorAll('#hoursTable tbody tr').length;
        const hourMeta = document.getElementById('hoursGroupMeta');
        if (hourMeta) hourMeta.textContent = `（共 ${hourCount} 时辰）`;
        const startMonth = document.getElementById('calStartMonth');
        if (startMonth && monthCount > 0) startMonth.max = String(monthCount);
    }

    function renderCalendarBasicForm() {
        const container = document.getElementById('calendarBasicForm');
        if (!container) return;

        const data = calendarData || {};
        const tu = data.timeUnits || {};
        const at = data.anchorTime || {};
        const st = data.startTime || {};
        const monthRowsCount = document.querySelectorAll('#monthsTable tbody tr').length;
        const monthsCount = monthRowsCount || (tu.month?.months || []).length || 12;

        container.innerHTML = `
            <div class="form-row" style="display: grid; grid-template-columns: 1fr 1fr; gap: 15px;">
                <div class="form-group">
                    <label class="form-label" for="calName">历法名称 <span style="color: #e74c3c;">*</span></label>
                    <input type="text" class="form-input" id="calName" value="${escapeAttr(data.calendarName || '大荒历')}" placeholder="如：大荒历" aria-required="true">
                </div>
                <div class="form-group">
                    <label class="form-label" for="calDesc">历法描述</label>
                    <input type="text" class="form-input" id="calDesc" value="${escapeAttr(data.description || '')}" placeholder="简短描述这个世界的历法...">
                </div>
            </div>
            <div class="form-row ts-form-row-3" style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 15px; margin-top: 15px;">
                <div class="form-group">
                    <label class="form-label" for="calDaysPerMonth">每月天数</label>
                    <input type="number" class="form-input" id="calDaysPerMonth" value="${tu.month?.daysPerMonth || 30}" min="1" max="60">
                    <span class="ts-field-hint">范围 1–60 日（月 → 日）</span>
                </div>
                <div class="form-group">
                    <label class="form-label" for="calHoursPerDay">每日时辰数</label>
                    <input type="number" class="form-input" id="calHoursPerDay" value="${tu.hour?.hoursPerDay || 12}" min="2" max="24">
                    <span class="ts-field-hint">范围 2–24 个（日 → 时辰）</span>
                </div>
                <div class="form-group">
                    <label class="form-label" for="calMonthsPerYear">每年月数</label>
                    <input type="number" class="form-input" id="calMonthsPerYear" value="${monthsCount}" min="1" max="24">
                    <span class="ts-field-hint">范围 1–24 个月；减少时需确认</span>
                </div>
            </div>

            <div class="ts-subheading">🌍 世界原点（元 · 会 · 运 · 世）</div>
            <div class="ts-origin-grid" style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 15px;">
                <div class="form-group">
                    <label class="form-label" for="anchorOrigin">元</label>
                    <input type="number" class="form-input" id="anchorOrigin" value="${at.origin || 1}" min="1">
                    <span class="ts-field-hint">1元 = 12会 = 129600年</span>
                </div>
                <div class="form-group">
                    <label class="form-label" for="anchorEpoch">会</label>
                    <input type="number" class="form-input" id="anchorEpoch" value="${at.epoch || 1}" min="1" max="12">
                    <span class="ts-field-hint">1会 = 30运 = 10800年（1–12）</span>
                </div>
                <div class="form-group">
                    <label class="form-label" for="anchorCycle">运</label>
                    <input type="number" class="form-input" id="anchorCycle" value="${at.cycle || 1}" min="1" max="30">
                    <span class="ts-field-hint">1运 = 12世 = 360年（1–30）</span>
                </div>
                <div class="form-group">
                    <label class="form-label" for="anchorEra">世</label>
                    <input type="number" class="form-input" id="anchorEra" value="${at.era || 1}" min="1" max="12">
                    <span class="ts-field-hint">1世 = 30年（1–12）</span>
                </div>
            </div>

            <div class="ts-subheading">🕰️ 起始时刻（年 · 月 · 日 · 时辰）</div>
            <div class="ts-start-grid" style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 15px;">
                <div class="form-group">
                    <label class="form-label" for="calStartYear">年</label>
                    <input type="number" class="form-input" id="calStartYear" value="${st.year || 3421}" min="1">
                </div>
                <div class="form-group">
                    <label class="form-label" for="calStartMonth">月</label>
                    <input type="number" class="form-input" id="calStartMonth" value="${st.month || 1}" min="1" max="${monthsCount}">
                    <span class="ts-field-hint">按月份表总数取值</span>
                </div>
                <div class="form-group">
                    <label class="form-label" for="calStartDay">日</label>
                    <input type="number" class="form-input" id="calStartDay" value="${st.day || 1}" min="1" max="${tu.month?.daysPerMonth || 30}">
                    <span class="ts-field-hint">按每月天数取值</span>
                </div>
                <div class="form-group">
                    <label class="form-label" for="calStartHour">时辰索引</label>
                    <select class="form-select" id="calStartHour">
                        ${buildStartHourOptionsHtml(st.hour ?? 0, true)}
                    </select>
                    <span class="ts-field-hint">选项来自下方时辰表</span>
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
            : (calendarData?.timeUnits?.month?.months || getDefaultMonths());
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
        // B1 反核 M1（2026-12-30）：不原地改写 calendarData（它同时是“上次保存/加载”的只读快照，
        // 供「恢复已保存」与只读卡使用）；月份表按当前工作值渲染即可
        renderMonthsTable(months);
        renderHuangjiLayersOverview();
        renderWorldAnchorSummary();
        updateCalendarPreview();
        markCalendarDirty();
        return true;
    }

    function renderMonthsTable(monthsOverride) {
        const tbody = document.querySelector('#monthsTable tbody');
        if (!tbody) return;

        const months = Array.isArray(monthsOverride)
            ? monthsOverride
            : (calendarData?.timeUnits?.month?.months || getDefaultMonths());
        tbody.innerHTML = months.map((m, idx) => {
            const indexValue = m.index ?? (idx + 1);
            const name = m.name || '';
            return `
            <tr data-month-index="${escapeAttr(indexValue)}">
                <td><input type="number" class="form-input month-index" value="${escapeAttr(indexValue)}" style="width: 60px;" readonly aria-label="月份索引"></td>
                <td><input type="text" class="form-input month-name" value="${escapeAttr(name)}" placeholder="如：春正月" aria-label="月份名称"></td>
                <td><input type="text" class="form-input month-season" value="${escapeAttr(m.season || '')}" placeholder="春/夏/秋/冬" style="width: 80px;" aria-label="月份季节"></td>
                <td><input type="text" class="form-input month-atmosphere" value="${escapeAttr(m.atmosphere || '')}" placeholder="该月的整体氛围..." aria-label="月份氛围描述"></td>
                <td><button class="btn btn-sm btn-danger ts-icon-btn" data-action="removeMonthRow" title="删除第 ${escapeAttr(indexValue)} 个月份" aria-label="删除第 ${escapeAttr(indexValue)} 个月份${name ? '：' + escapeAttr(name) : ''}">🗑️</button></td>
            </tr>
        `;
        }).join('');
        renderEditorGroupMeta();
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
            <td><input type="number" class="form-input month-index" value="${idx}" style="width: 60px;" readonly aria-label="月份索引"></td>
            <td><input type="text" class="form-input month-name" value="" placeholder="月份名称" aria-label="月份名称"></td>
            <td><input type="text" class="form-input month-season" value="" placeholder="季节" style="width: 80px;" aria-label="月份季节"></td>
            <td><input type="text" class="form-input month-atmosphere" value="" placeholder="氛围描述" aria-label="月份氛围描述"></td>
            <td><button class="btn btn-sm btn-danger ts-icon-btn" data-action="removeMonthRow" title="删除第 ${idx} 个月份" aria-label="删除第 ${idx} 个月份">🗑️</button></td>
        `;
        tbody.appendChild(tr);
        renderEditorGroupMeta();
        renderHuangjiLayersOverview();
        markCalendarDirty();
        updateLiveDerivedViews();
    }

    function removeMonthRow(btn) {
        const tr = btn ? btn.closest('tr') : null;
        if (!tr) return false;
        const idx = tr.querySelector('.month-index')?.value || '';
        const mName = (tr.querySelector('.month-name')?.value || '').trim();
        if (!confirm(`确定要删除第 ${idx} 个月份${mName ? '「' + mName + '」' : ''}吗？删除后可在保存前用「恢复已保存」还原。`)) {
            return false;
        }
        tr.remove();
        // 重新编号
        document.querySelectorAll('#monthsTable tbody tr').forEach((row, i) => {
            row.dataset.monthIndex = i + 1;
            const idxInput = row.querySelector('.month-index');
            if (idxInput) idxInput.value = i + 1;
            const removeBtn = row.querySelector('[data-action="removeMonthRow"]');
            if (removeBtn) {
                removeBtn.title = `删除第 ${i + 1} 个月份`;
                const rowName = (row.querySelector('.month-name')?.value || '').trim();
                removeBtn.setAttribute('aria-label', `删除第 ${i + 1} 个月份${rowName ? '：' + rowName : ''}`);
            }
        });
        renderEditorGroupMeta();
        renderHuangjiLayersOverview();
        markCalendarDirty();
        updateLiveDerivedViews();
        return true;
    }

    function renderHoursTable() {
        const tbody = document.querySelector('#hoursTable tbody');
        if (!tbody) return;

        const hours = calendarData?.timeUnits?.hour?.hours || getDefaultHours();
        tbody.innerHTML = hours.map((h, idx) => {
            const indexValue = h.index ?? idx;
            const name = h.name || '';
            return `
            <tr data-hour-index="${escapeAttr(indexValue)}">
                <td><input type="number" class="form-input hour-index" value="${escapeAttr(indexValue)}" style="width: 60px;" aria-label="时辰索引"></td>
                <td><input type="text" class="form-input hour-name" value="${escapeAttr(name)}" placeholder="如：子时" aria-label="时辰名称"></td>
                <td><input type="number" class="form-input hour-start" value="${h.startHour ?? 0}" style="width: 70px;" aria-label="起始时"></td>
                <td><input type="number" class="form-input hour-end" value="${h.endHour ?? 2}" style="width: 70px;" aria-label="结束时"></td>
                <td><input type="text" class="form-input hour-atmosphere" value="${escapeAttr(h.atmosphere || '')}" placeholder="氛围描述" aria-label="时辰氛围描述"></td>
                <td><button class="btn btn-sm btn-danger ts-icon-btn" data-action="removeHourRow" title="删除时辰索引 ${escapeAttr(indexValue)}" aria-label="删除时辰${name ? '：' + escapeAttr(name) : '（索引 ' + escapeAttr(indexValue) + '）'}">🗑️</button></td>
            </tr>
        `;
        }).join('');
        renderEditorGroupMeta();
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
        const existingRows = Array.from(tbody.children);
        let idx = existingRows.length;
        if (existingRows.length > 0) {
            const indexes = existingRows
                .map(r => parseStrictInt(r.querySelector('.hour-index')?.value))
                .filter(n => !Number.isNaN(n));
            idx = indexes.length > 0 ? Math.max(...indexes) + 1 : existingRows.length;
        }
        const tr = document.createElement('tr');
        tr.dataset.hourIndex = idx;
        tr.innerHTML = `
            <td><input type="number" class="form-input hour-index" value="${idx}" style="width: 60px;" aria-label="时辰索引"></td>
            <td><input type="text" class="form-input hour-name" value="" placeholder="时辰名称" aria-label="时辰名称"></td>
            <td><input type="number" class="form-input hour-start" value="0" style="width: 70px;" aria-label="起始时"></td>
            <td><input type="number" class="form-input hour-end" value="2" style="width: 70px;" aria-label="结束时"></td>
            <td><input type="text" class="form-input hour-atmosphere" value="" placeholder="氛围描述" aria-label="时辰氛围描述"></td>
            <td><button class="btn btn-sm btn-danger ts-icon-btn" data-action="removeHourRow" title="删除时辰索引 ${idx}" aria-label="删除时辰（索引 ${idx}）">🗑️</button></td>
        `;
        tbody.appendChild(tr);
        refreshStartHourOptions();
        renderEditorGroupMeta();
        markCalendarDirty();
        updateLiveDerivedViews();
    }

    function removeHourRow(btn) {
        const tr = btn ? btn.closest('tr') : null;
        if (!tr) return false;
        const idx = tr.querySelector('.hour-index')?.value ?? '';
        const hName = (tr.querySelector('.hour-name')?.value || '').trim();
        if (!confirm(`确定要删除时辰${hName ? '「' + hName + '」' : ''}（索引 ${idx}）吗？删除后可在保存前用「恢复已保存」还原。`)) {
            return false;
        }
        tr.remove();
        refreshStartHourOptions();
        renderEditorGroupMeta();
        markCalendarDirty();
        updateLiveDerivedViews();
        return true;
    }

    function getMonthRowByIndex(monthIdx) {
        const rows = Array.from(document.querySelectorAll('#monthsTable tbody tr'));
        return rows.find(r => toInt(r.querySelector('.month-index')?.value, -1) === monthIdx) || rows[monthIdx - 1] || null;
    }

    function getHourRowByIndex(hourIdx) {
        const rows = Array.from(document.querySelectorAll('#hoursTable tbody tr'));
        return rows.find(r => toInt(r.querySelector('.hour-index')?.value, -1) === hourIdx) || rows[hourIdx] || null;
    }

    function updateCalendarPreview() {
        const previewEl = document.getElementById('calendarPreview');
        const stickyEl = document.getElementById('calendarStickyPreview');
        if (!previewEl && !stickyEl) return;

        const name = document.getElementById('calName')?.value || '大荒历';
        const year = document.getElementById('calStartYear')?.value || 3421;
        const monthIdx = toInt(document.getElementById('calStartMonth')?.value, 1) || 1;
        const day = document.getElementById('calStartDay')?.value || 1;
        const rawHourIdx = toInt(document.getElementById('calStartHour')?.value, 0);
        const hourIdx = Number.isNaN(rawHourIdx) ? 0 : rawHourIdx;

        const monthRow = getMonthRowByIndex(monthIdx);
        const hourRow = getHourRowByIndex(hourIdx);
        const monthName = monthRow?.querySelector('.month-name')?.value || `第${monthIdx}月`;
        const season = monthRow?.querySelector('.month-season')?.value || '';
        const hourName = hourRow?.querySelector('.hour-name')?.value || `时辰${hourIdx}`;
        const hourAtmosphere = hourRow?.querySelector('.hour-atmosphere')?.value || '';

        if (stickyEl) stickyEl.textContent = `${name} ${year}年 ${monthName} ${day}日 ${hourName}`;
        if (!previewEl) return;

        const seasonTag = season ? `<span style="display:inline-block;margin-left:8px;padding:2px 8px;border-radius:4px;font-size:12px;background:rgba(138,109,59,0.2);color:#d4a574;">${escapeHtml(season)}</span>` : '';

        previewEl.innerHTML = `
            <div style="font-size: 18px; font-weight: 700; color: var(--primary-light); margin-bottom: 8px;">
                ${escapeHtml(name)} ${escapeHtml(String(year))}年 ${escapeHtml(monthName)} ${escapeHtml(String(day))}日 ${escapeHtml(hourName)}
                ${seasonTag}
            </div>
            <div style="font-size: 14px; color: var(--text-secondary);">
                ${hourAtmosphere ? `起始时辰氛围：${escapeHtml(hourAtmosphere)}` : '暂无时辰氛围描述'}
            </div>
        `;
    }

    function updateLiveDerivedViews() {
        updateCalendarPreview();
        renderWorldAnchorSummary();
    }

    function clearCalendarValidationState() {
        document.querySelectorAll('#calendarEditorCard .ts-invalid').forEach(el => {
            el.classList.remove('ts-invalid');
            el.removeAttribute('aria-invalid');
        });
        document.querySelectorAll('#calendarEditorCard tr.ts-row-invalid').forEach(tr => {
            tr.classList.remove('ts-row-invalid');
        });
    }

    function markFieldInvalid(el) {
        if (!el) return;
        el.classList.add('ts-invalid');
        el.setAttribute('aria-invalid', 'true');
    }

    function focusFirstInvalidElement(el) {
        if (!el) return;
        const group = el.closest ? el.closest('details.ts-editor-group') : null;
        if (group && !group.open) group.open = true;
        try {
            el.scrollIntoView({ behavior: 'auto', block: 'center' });
        } catch (err) {
            el.scrollIntoView();
        }
        try {
            el.focus({ preventScroll: true });
        } catch (err) {
            el.focus();
        }
    }

    function validateCalendarForm() {
        clearCalendarValidationState();
        const errors = [];
        const addError = (el, message, row) => {
            if (el) markFieldInvalid(el);
            if (row) row.classList.add('ts-row-invalid');
            errors.push({ el: el || row || null, message });
        };

        const nameEl = document.getElementById('calName');
        const name = (nameEl?.value || '').trim();
        if (!name) addError(nameEl, '历法名称不能为空');

        const daysEl = document.getElementById('calDaysPerMonth');
        const daysPerMonth = parseStrictInt(daysEl?.value);
        if (Number.isNaN(daysPerMonth) || daysPerMonth < 1 || daysPerMonth > 60) {
            addError(daysEl, '每月天数需为 1–60 之间的整数');
        }

        const hoursPerDayEl = document.getElementById('calHoursPerDay');
        const hoursPerDay = parseStrictInt(hoursPerDayEl?.value);
        if (Number.isNaN(hoursPerDay) || hoursPerDay < 2 || hoursPerDay > 24) {
            addError(hoursPerDayEl, '每日时辰数需为 2–24 之间的整数');
        }

        const monthsPerYearEl = document.getElementById('calMonthsPerYear');
        const monthsPerYear = parseStrictInt(monthsPerYearEl?.value);
        if (Number.isNaN(monthsPerYear) || monthsPerYear < 1 || monthsPerYear > 24) {
            addError(monthsPerYearEl, '每年月数需为 1–24 之间的整数');
        }

        // 世界原点锚定值（元 / 会 / 运 / 世）
        const anchorSpecs = [
            { id: 'anchorOrigin', label: '元', min: 1, max: null },
            { id: 'anchorEpoch', label: '会', min: 1, max: 12 },
            { id: 'anchorCycle', label: '运', min: 1, max: 30 },
            { id: 'anchorEra', label: '世', min: 1, max: 12 }
        ];
        const anchorValues = {};
        anchorSpecs.forEach(spec => {
            const el = document.getElementById(spec.id);
            const value = parseStrictInt(el?.value);
            if (Number.isNaN(value) || value < spec.min || (spec.max !== null && value > spec.max)) {
                const rangeText = spec.max !== null ? `${spec.min}–${spec.max}` : `≥${spec.min}`;
                addError(el, `世界原点「${spec.label}」需为 ${rangeText} 之间的整数`);
            } else {
                anchorValues[spec.id] = value;
            }
        });

        // 月份表
        const monthRows = Array.from(document.querySelectorAll('#monthsTable tbody tr'));
        const months = [];
        monthRows.forEach((row, i) => {
            const idxInput = row.querySelector('.month-index');
            const nameInput = row.querySelector('.month-name');
            const idx = parseStrictInt(idxInput?.value);
            const mName = (nameInput?.value || '').trim();
            const season = (row.querySelector('.month-season')?.value || '').trim();
            const atmosphere = (row.querySelector('.month-atmosphere')?.value || '').trim();
            if (!mName) {
                addError(nameInput, `第 ${Number.isNaN(idx) ? i + 1 : idx} 个月份名称不能为空`, row);
            } else {
                months.push({ index: Number.isNaN(idx) ? i + 1 : idx, name: mName, season, atmosphere });
            }
        });

        // 时辰表（先预扫索引集合，供起始时辰校验）
        const hourRows = Array.from(document.querySelectorAll('#hoursTable tbody tr'));
        const hourIndexSet = new Set();
        hourRows.forEach(row => {
            const idx = parseStrictInt(row.querySelector('.hour-index')?.value);
            if (!Number.isNaN(idx)) hourIndexSet.add(idx);
        });

        // 起始时刻
        const startYearEl = document.getElementById('calStartYear');
        const startYear = parseStrictInt(startYearEl?.value);
        if (Number.isNaN(startYear) || startYear < 1) {
            addError(startYearEl, '起始年份需为不小于 1 的整数');
        }

        const startMonthEl = document.getElementById('calStartMonth');
        const startMonth = parseStrictInt(startMonthEl?.value);
        const monthCount = monthRows.length || months.length;
        if (Number.isNaN(startMonth) || startMonth < 1 || startMonth > monthCount) {
            addError(startMonthEl, `起始月份需在 1–${monthCount || 1} 之间（按月份表总数）`);
        }

        const startDayEl = document.getElementById('calStartDay');
        const startDay = parseStrictInt(startDayEl?.value);
        const validDays = Number.isNaN(daysPerMonth) ? 30 : daysPerMonth;
        if (Number.isNaN(startDay) || startDay < 1 || startDay > validDays) {
            addError(startDayEl, `起始日需在 1–${validDays} 之间（按每月天数）`);
        }

        const startHourEl = document.getElementById('calStartHour');
        const startHour = parseStrictInt(startHourEl?.value);
        if (Number.isNaN(startHour) || !hourIndexSet.has(startHour)) {
            addError(startHourEl, '起始时辰索引缺失，请从当前历法时辰表中选择');
        }

        // 时辰表逐行校验（索引缺失/重复、名称必填、起止时为整数）
        const hours = [];
        const seenHourIndexes = new Map();
        hourRows.forEach((row, i) => {
            const idxInput = row.querySelector('.hour-index');
            const nameInput = row.querySelector('.hour-name');
            const startInput = row.querySelector('.hour-start');
            const endInput = row.querySelector('.hour-end');
            const idx = parseStrictInt(idxInput?.value);
            const hName = (nameInput?.value || '').trim();
            const start = parseStrictInt(startInput?.value);
            const end = parseStrictInt(endInput?.value);
            const atmosphere = (row.querySelector('.hour-atmosphere')?.value || '').trim();
            let rowInvalid = false;
            if (Number.isNaN(idx) || idx < 0) {
                rowInvalid = true;
                addError(idxInput, `第 ${i + 1} 行时辰索引缺失或非法（需为不小于 0 的整数）`, row);
            } else if (seenHourIndexes.has(idx)) {
                rowInvalid = true;
                addError(idxInput, `时辰索引 ${idx} 重复（第 ${seenHourIndexes.get(idx)} 行与第 ${i + 1} 行）`, row);
            } else {
                seenHourIndexes.set(idx, i + 1);
            }
            if (!hName) {
                rowInvalid = true;
                addError(nameInput, `第 ${i + 1} 行时辰名称不能为空`, row);
            }
            if (Number.isNaN(start) || Number.isNaN(end)) {
                rowInvalid = true;
                addError(Number.isNaN(start) ? startInput : endInput, `第 ${i + 1} 行时辰的起止时需为整数`, row);
            }
            if (!rowInvalid) {
                hours.push({ index: idx, name: hName, startHour: start, endHour: end, atmosphere });
            }
        });

        if (errors.length > 0) {
            showTsToast(errors[0].message, 'error');
            focusFirstInvalidElement(errors[0].el);
            return null;
        }

        // 时辰数与每日时辰数不一致：施工令 B1.2 允许阻断或明确二次确认，本批取明确二次确认
        if (hours.length !== hoursPerDay) {
            const proceed = confirm(`当前有 ${hours.length} 个时辰，与设置的每日时辰数 ${hoursPerDay} 不一致。仍要保存吗？`);
            if (!proceed) {
                focusFirstInvalidElement(hoursPerDayEl);
                return null;
            }
        }

        const description = (document.getElementById('calDesc')?.value || '').trim();
        const hourMatch = hours.find(h => h.index === startHour) || hours[startHour] || null;

        return {
            calendarName: name,
            description,
            anchorTime: {
                origin: anchorValues.anchorOrigin,
                epoch: anchorValues.anchorEpoch,
                cycle: anchorValues.anchorCycle,
                era: anchorValues.anchorEra
            },
            timeUnits: {
                year: { name: '年', symbol: '年' },
                month: { name: '月', symbol: '月', daysPerMonth, months },
                day: { name: '日', symbol: '日' },
                hour: { name: '时辰', symbol: '时', hoursPerDay, hours }
            },
            startTime: {
                year: startYear,
                month: startMonth,
                day: startDay,
                hour: startHour,
                display: `${name} ${startYear}年 ${months[startMonth - 1]?.name || (startMonth + '月')} ${startDay}日 ${hourMatch?.name || ''}`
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
                renderHuangjiLayersOverview();
                renderWorldAnchorSummary();
                updateCalendarPreview();
                const deleteBtn = document.getElementById('deleteCalendarBtn');
                if (deleteBtn) deleteBtn.style.display = 'inline-block';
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
    // B1（2026-12-30）：恢复为上次保存/加载的内存快照（不重新请求）；反核 M1 修正后 calendarData 为只读快照，编辑路径不原地改写
    function restoreCalendarForm() {
        if (!confirmDiscardCalendarChanges('恢复已保存的内容')) return false;
        clearCalendarValidationState();
        refreshSpacetimeData();
        setCalendarDirty(false);
        showTsToast('已恢复到上次保存的内容', 'info');
        return true;
    }

    function refreshSpacetimeData() {
        if (calendarData) {
            clearCalendarValidationState();
            renderMonthsTable();
            renderHoursTable();
            renderCalendarBasicForm();
            renderHuangjiLayersOverview();
            renderWorldAnchorSummary();
            updateCalendarPreview();
        } else {
            initSpacetimePanel();
        }
    }

    // ==================== 场景管理：只读列表 + 跳转完整编辑器 ====================
    function initSceneEditor() {
        // P1-2：settings 场景管理不再维护独立编辑弹窗，统一跳转 scene-editor.html
    }

    // B3（2026-12-30）：场景管理改为入口卡——统计从现有 GET /scenes 结果计算（不新增接口、不造字段），
    // 只读表、行内编辑/删除入口下线（编辑与新建统一到地图编辑器）。
    function renderSceneEntryCard(scenes) {
        const list = Array.isArray(scenes) ? scenes : [];
        const total = list.length;
        const startCount = list.filter(s => s && s.isStartScene).length;
        const openCount = list.filter(s => s && ((s.accessMode || 'open') === 'open')).length;
        const restrictedCount = total - openCount;
        const setText = (id, value) => {
            const el = document.getElementById(id);
            if (el) el.textContent = String(value);
        };
        setText('sceneStatTotal', total);
        setText('sceneStatStart', startCount);
        setText('sceneStatOpen', openCount);
        setText('sceneStatRestricted', restrictedCount);
        const hint = document.getElementById('sceneEntryHint');
        if (hint) {
            hint.textContent = total > 0
                ? `当前共有 ${total} 个场景；编辑与新建请到地图编辑器中进行。`
                : '暂无场景；新建请到地图编辑器中进行。';
        }
    }

    async function loadScenesList() {
        if (!tsGameId) {
            scenesData = [];
            renderSceneEntryCard([]);
            const hint = document.getElementById('sceneEntryHint');
            if (hint) hint.textContent = '请先保存游戏后再进入地图编辑器查看场景。';
            return;
        }
        setPanelLoading('ts-panel-scenes', true);
        try {
            const result = await TimeSpaceAPI.getScenes(tsGameId);
            scenesData = result.success ? (result.data || []) : [];
            renderSceneEntryCard(scenesData);
        } catch (err) {
            console.warn('[TimeSpace] Load scenes error:', err);
            scenesData = [];
            renderSceneEntryCard([]);
            const hint = document.getElementById('sceneEntryHint');
            if (hint) hint.textContent = '场景统计读取失败，可直接进入地图编辑器查看。';
        } finally {
            setPanelLoading('ts-panel-scenes', false);
        }
    }

    // ==================== 天下大势面板（TD-FACTIONREL-TL4 · 令 §六 Q-1 A 案定音） ====================
    // 形态 = **只读总览**（5 层凝缩珠列表 + 历法三标 + 计数）+ 「🐉 打开天下大势编辑器」跳
    //   qianlong-editor.html?ownerType=world&characterId=world&game=<书>&save=<档>&saveName=<档名>
    //   （★`characterId=world` 灌同一参数槽·§九.2-③ 定夺·复用 TL-3 全部编辑能力·零新编辑器）。
    // 数据源 = Q-2 定音**等价路径** GET /api/characters/world/qianlong?ownerType=world&saveId=<档>
    //   （loadOwner 单入口·world 合成 owner·window.API 自动注 Bearer）。
    // ★2026-12-30 雷定音（书籍模板是核心数据）：无当前存档时也显示书籍模板层（saveId=__template__）只读总览；存档只是另一种可看的视角
    const WORLD_CHRONICLE_TEMPLATE_SAVE_ID = '__template__';
    async function initWorldChroniclePanel() {
        const container = document.getElementById('worldChronicleContent');
        if (!container) return;
        // 档上下文（2026-12-30「查看档」）：显式查看档覆盖值优先，否则沿用 #saveSelector ∥ window.currentSaveId ∥ localStorage 兜底
        const curSave = resolvePanelViewSaveId();
        // ★无档/选模板 ⇒ 读「书籍模板层」只读总览（标明是模板层、不是某个存档），并保留开档引导
        const isTemplateView = isTemplateSaveId(curSave);
        const readSaveId = isTemplateView ? WORLD_CHRONICLE_TEMPLATE_SAVE_ID : curSave;
        const activeSaveCtx = resolveSaveContextInfo();
        const hasActiveSave = !!activeSaveCtx.saveId;
        // 档间语义警示（TL-4c·令 Q-5·★TL-6 T3 口径修订 2026-09-19）：写哪档落哪档·档间不自动同步（模板物化/显式同步除外）
        const syncWarn = '<div style="font-size:12px;color:var(--text-secondary);margin-bottom:12px;">⚠ 天下大势按存档分别保存——写到哪一档就存在哪一档 · 存档之间不会自动同步（书籍模板下发、手动同步除外）</div>';
        const templateBanner = isTemplateView ? `
            <div class="ts-world-template-banner" id="worldChronicleTemplateBanner">
                <div class="ts-world-template-title">📜 书籍模板层（作者正源 · 不属于任何存档）</div>
                <div class="ts-world-template-desc">${hasActiveSave
                    ? '当前查看档已选<strong>书籍模板</strong>（只切换本面板查看，不改游戏当前档）；以下显示的是<strong>书籍模板层</strong>的只读总览（书籍核心正源，可下发/同步到各存档），不是任一存档的内容。可在上方「查看档」切回具体存档查看该存档的天下大势。'
                    : '当前无活动存档：以下显示的是<strong>书籍模板层</strong>的只读总览（书籍核心正源，可下发/同步到各存档），不是任一存档的内容。<strong>请先在游戏内开档</strong>，选定存档后可查看该存档的天下大势。'}</div>
            </div>` : '';
        // 同一状态（模板层 / 某个档）只提示一次：initWorldChroniclePanel 可能在页面初始化时被多次触发，避免同一条 toast 叠层
        // ★2026-12-30：仅「确实无活动存档且看模板」才弹无档 warning；有活动存档时作者显式切模板不弹误导性提示
        const toastState = isTemplateView ? 'template' : ('save:' + readSaveId);
        if (isTemplateView) {
            if (!hasActiveSave && worldChronicleToastState !== toastState) {
                worldChronicleToastState = toastState;
                showTsToast('当前无活动存档——已显示书籍模板层只读总览；请先在游戏内开档查看该存档的天下大势', 'warning');
            }
        } else {
            worldChronicleToastState = toastState;
        }
        setPanelLoading('ts-panel-worldChronicle', true);
        try {
            const result = await window.API.get('/characters/world/qianlong', {
                saveId: readSaveId, ownerType: 'world', gameId: tsGameId || undefined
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
            const headerTitle = isTemplateView
                ? '📜 天下大势 · 书籍模板层只读总览'
                : '🌐 天下大势 · 当前存档总览';
            const headerMeta = isTemplateView
                ? `书籍模板层（作者正源 · 非某个存档） · ${countLine || '（尚无条目——可在编辑器内点「↻ 重建天下大势框架珠」产出）'} · 事件珠×${events.length}`
                : `${countLine || '（尚无条目——可在编辑器内点「↻ 重建天下大势框架珠」产出）'} · 事件珠×${events.length}`;
            // 2026-12-30：模板视图只留模板入口（「📜 天下正源（模板层）」不带 save 打开模板态编辑器），
            // 不再把针对存档的「🐉 打开天下大势编辑器」摆成死路；有档视图按钮与改前一致
            const actionButtons = isTemplateView
                ? `<button class="btn btn-primary" data-action="openWorldChronicleTemplate" title="书籍正源——在这里编辑，可下发或同步到各存档">📜 天下正源（模板层）</button>`
                : `<button class="btn btn-primary" data-action="openWorldChronicleEditor">🐉 打开天下大势编辑器</button>
                        <button class="btn btn-secondary" data-action="openWorldChronicleTemplate" title="书籍正源——在这里编辑，可下发或同步到各存档">📜 天下正源（模板层）</button>`;
            container.innerHTML = syncWarn + templateBanner + `
                <div class="card" style="margin-bottom:12px;">
                    <div class="card-body" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
                        <div>
                            <strong>${headerTitle}</strong>
                            <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;">
                                ${headerMeta}
                            </div>
                        </div>
                        ${actionButtons}
                    </div>
                </div>`
                + groupHtml('元 · 会 · 运（高层框架）', '🏔️', fwHigh)
                + groupHtml('世（世级框架）', '🏛️', eraFw)
                + groupHtml('年（年级框架）', '📅', yearFw)
                + groupHtml('作者补录事件', '✍️', events);
        } catch (err) {
            console.error('[TimeSpace] 天下大势总览加载失败:', err);
            container.innerHTML = syncWarn + templateBanner + `<div class="empty-state"><div class="empty-icon">⚠</div><div class="empty-title">加载失败</div><div class="empty-desc">${escapeHtml(err.message || String(err))}</div></div>`;
        } finally {
            setPanelLoading('ts-panel-worldChronicle', false);
        }
    }

    // 「🐉 打开天下大势编辑器」——★无档 ⇒ 响亮提示·不打开空编辑器（faction 先形同纪律）
    function openWorldChronicleEditor() {
        // ★2026-12-30「查看档」：用本面板有效查看档（显式查看档优先，否则既有档上下文），不依赖游戏当前档
        const curSave = resolvePanelViewSaveId();
        if (isTemplateSaveId(curSave)) {
            showTsToast('天下大势按存档保存——请先在游戏内开档（书籍模板请用「📜 天下正源（模板层）」）', 'warning');
            return;
        }
        const selEl = document.getElementById('saveSelector');
        let saveName = resolveViewSaveLabel(curSave);
        if (saveName === curSave) {
            saveName = (selEl && selEl.selectedOptions && selEl.selectedOptions[0]
                && selEl.selectedOptions[0].value === curSave)
                ? (selEl.selectedOptions[0].textContent || '') : '';
        }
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

    // ==================== 2026-12-30：作者视图「查看档」下拉（只切换本面板读取的 saveId） ====================
    function renderViewSaveSelect() {
        const select = document.getElementById('timeSpaceViewSaveSelect');
        if (!select) return;
        const effective = resolvePanelViewSaveId();
        let html = `<option value="${WORLD_CHRONICLE_TEMPLATE_SAVE_ID}">📜 书籍模板（作者正源）</option>`;
        const saves = Array.isArray(viewSaveList) ? viewSaveList : [];
        saves.forEach(save => {
            const id = save && (save._id || save.id);
            if (!id) return;
            const name = save.name || ('存档 ' + String(id).slice(0, 8));
            const d = save.updatedAt ? new Date(save.updatedAt) : null;
            const when = (d && !isNaN(d.getTime())) ? d.toLocaleString('zh-CN') : '';
            const player = save.data && save.data.playerName ? ` · ${save.data.playerName}` : '';
            const label = when ? `${name} · 更新于 ${when}${player}` : `${name}${player}`;
            html += `<option value="${escapeAttr(id)}">${escapeHtml(label)}</option>`;
        });
        if (!isTemplateSaveId(effective) && !saves.some(s => String((s && (s._id || s.id)) || '') === String(effective))) {
            html += `<option value="${escapeAttr(effective)}">${escapeHtml(resolveViewSaveLabel(effective))}</option>`;
        }
        select.innerHTML = html;
        select.value = isTemplateSaveId(effective) ? WORLD_CHRONICLE_TEMPLATE_SAVE_ID : String(effective);
        if (!select.value) select.value = WORLD_CHRONICLE_TEMPLATE_SAVE_ID;
    }

    async function loadViewSaveOptions() {
        const select = document.getElementById('timeSpaceViewSaveSelect');
        const gameId = tsGameId || resolveGameId();
        const seq = ++viewSaveListSeq;
        if (!gameId) {
            viewSaveList = [];
            if (select) renderViewSaveSelect();
            return;
        }
        try {
            // 只读列表（与应物编辑器「存档视图」同源：optionalAuth·跨用户·不含 gameTime）；不写任何状态
            const result = await window.API.get(`/games/${encodeURIComponent(gameId)}/chronicle/saves`);
            if (seq !== viewSaveListSeq) return;
            viewSaveList = (result && result.success && Array.isArray(result.data)) ? result.data : [];
        } catch (err) {
            if (seq !== viewSaveListSeq) return;
            console.warn('[TimeSpace] 加载查看档列表失败:', err);
            viewSaveList = [];
        }
        if (select) renderViewSaveSelect();
        updateTimeSpaceSaveContext();
    }

    function onViewSaveChange(e) {
        const target = (e && e.target) ? e.target : document.getElementById('timeSpaceViewSaveSelect');
        const raw = target && target.value ? String(target.value) : '';
        // 只写模块内覆盖值：绝不碰 window.currentSaveId / localStorage / StateBridge / #saveSelector / currentSaveId
        viewSaveOverride = raw || WORLD_CHRONICLE_TEMPLATE_SAVE_ID;
        updateTimeSpaceSaveContext();
        if (currentTab === 'worldChronicle') {
            initWorldChroniclePanel();
        }
    }

    function initViewSavePicker() {
        const select = document.getElementById('timeSpaceViewSaveSelect');
        if (!select) return;
        if (select.dataset.viewSaveBound !== '1') {
            select.dataset.viewSaveBound = '1';
            select.addEventListener('change', onViewSaveChange);
        }
        renderViewSaveSelect();
        loadViewSaveOptions();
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
                if (action === 'removeMonthRow') { removeMonthRow(btn); return; }
                if (action === 'removeHourRow') { removeHourRow(btn); return; }
                if (action === 'saveCalendarConfig') { saveCalendarConfig(); return; }
                if (action === 'restoreCalendarForm') { restoreCalendarForm(); return; }
                if (action === 'reloadCalendarData') {
                    if (!confirmDiscardCalendarChanges('重新加载数据')) return;
                    setCalendarDirty(false);
                    loadCalendarData();
                    return;
                }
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

            // A1-3（2026-12-26）：历法表单输入/变更即标记未保存（仅时空体系面板内）；B1 起联动实时预览与只读概览
            timeSpaceTabContent.addEventListener('input', (e) => {
                const target = e.target;
                if (!target || !target.closest || !target.closest('#ts-panel-spacetime')) return;
                if (target.id === 'calMonthsPerYear') return; // 由 change 分支按确认结果标记
                markCalendarDirty();
                if (target.closest('#hoursTable')) {
                    refreshStartHourOptions();
                }
                if (['calDaysPerMonth', 'calHoursPerDay', 'calMonthsPerYear'].includes(target.id)) {
                    renderHuangjiLayersOverview();
                }
                updateLiveDerivedViews();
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
                if (target.closest('#hoursTable')) {
                    refreshStartHourOptions();
                }
                if (['calDaysPerMonth', 'calHoursPerDay'].includes(target.id)) {
                    renderHuangjiLayersOverview();
                }
                updateLiveDerivedViews();
            });

            // 月份/时辰表格删除按钮已并入上方 [data-action] 委托（表格由 JS 动态创建，静态绑定时尚不存在）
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
        // 2026-12-30：作者视图「查看档」下拉绑定与初始渲染（只读，不改游戏当前档）
        initViewSavePicker();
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
        // 2026-12-30：gameId 解析完成后刷新「查看档」存档列表（只读；显式查看档选择保留）
        loadViewSaveOptions();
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

    // ==================== 导出到全局（最小必要集合） ====================
    window.switchTimeSpaceTab = switchTimeSpaceTab;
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

    // A1 遗留（B3 2026-12-30）：浏览器前进/后退时按 URL 的 tab 参数同步页签
    window.addEventListener('popstate', () => {
        const urlTab = resolveInitialTimeSpaceTab();
        if (urlTab && urlTab !== currentTab) {
            switchTimeSpaceTab(urlTab);
        }
    });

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