/**
 * Settings Worldbook Module
 * 负责世界书管理、导入导出、高级功能等
 */

// ==================== 世界书管理（新版 2.0）====================

/**
 * 初始化世界书管理器
 */
async function initWorldbookManager() {
    console.log('[Worldbook] Initializing manager...');
    
    // 创建管理器实例
    worldbookManager = new WorldbookManager({ gameId });
    
    // 设置当前存档
    if (currentSaveId) {
        worldbookManager.setCurrentSave(currentSaveId);
    }
    
    // 加载全局世界书
    const worldbookData = await worldbookManager.loadGlobalWorldbook();
    console.log('[Worldbook] Loaded worldbook data:', worldbookData?.entries?.length || 0, 'entries');
    
    // 渲染列表
    renderWorldbookList();
    renderWorldbookGroups();
    
    console.log('[Worldbook] Manager initialized');
    
    // 初始化新世界书图书馆 2.0
    initWorldbookLibrary();
}

/**
 * 初始化新世界书图书馆 2.0 (SillyTavern 风格)
 */
function initWorldbookLibrary() {
    console.log('[WorldbookLibrary] Initializing...');
    
    // 创建世界书图书馆实例
    worldbookLibrary = new WorldbookLibrary({ gameId });
    
    // 从worldbookManager同步数据
    if (worldbookManager && worldbookLibrary._syncFromWorldbookManager) {
        const defaultBook = worldbookLibrary.getAllBooks()[0];
        if (defaultBook) {
            worldbookLibrary._syncFromWorldbookManager(defaultBook);
        }
    }
    
    // 初始化世界书管理器 UI
    const container = document.getElementById('worldbookManagerContainer');
    if (container && typeof WorldbookManagerUI !== 'undefined') {
        worldbookManagerUI = new WorldbookManagerUI(container, {
            library: worldbookLibrary,
            gameId: gameId,
            onEntrySelect: (entry) => {
                // 打开条目编辑器
                openWorldbookEntryEditor(entry);
            },
            onBookSelect: (book) => {
                console.log('[WorldbookManagerUI] Selected book:', book?.name);
            }
        });
        console.log('[WorldbookLibrary] UI initialized with', worldbookLibrary.getAllBooks().length, 'books');
        
        // 刷新UI以显示同步的数据
        if (worldbookManagerUI.refresh) {
            worldbookManagerUI.refresh();
        }
    } else {
        console.warn('[WorldbookLibrary] Container or UI class not found');
    }

    // 记忆页初始化已移交 settings-navigation.js 的页面切换处理，无需在此调用
}

/**
 * 初始化记忆服务（已废弃）
 * MemoryService 是后端类，前端从未加载。保留空函数避免外部引用断裂。
 * SETTINGS-P2-2026-0722: 记忆管理页已从 settings 删除，原导航加载分支一并移除。
 */
function initMemoryService() {
    // no-op: 前端无 MemoryService 类
}

/**
 * 渲染世界书列表（支持分组显示）
 */
// 注意：worldbookFilterState 已在 settings-config.js 中声明

/**
 * 筛选并渲染世界书列表
 */
function filterWorldbookList() {
    const searchInput = document.getElementById('wbSearchInput');
    const groupFilter = document.getElementById('wbGroupFilter');
    const userOnlyCheck = document.getElementById('wbShowUserOnly');
    
    worldbookFilterState.search = searchInput?.value || '';
    worldbookFilterState.group = groupFilter?.value || '';
    worldbookFilterState.userOnly = userOnlyCheck?.checked || false;
    
    renderWorldbookList();
}

/**
 * 排序并渲染世界书列表
 */
function sortAndRenderWorldbook() {
    const sortSelect = document.getElementById('wbSortBy');
    if (sortSelect) {
        worldbookFilterState.sortBy = sortSelect.value;
    }
    renderWorldbookList();
}

function renderWorldbookList() {
    // 检查是否使用新世界书系统（V2.0）
    const newContainer = document.getElementById('worldbookManagerContainer');
    if (newContainer) {
        // 新世界书系统已接管，跳过旧渲染
        return;
    }
    
    // 旧版世界书列表渲染（兼容模式）
    const container = document.getElementById('originalWorldbookList');
    const totalStatsEl = document.getElementById('originalWbTotalEntries');
    const globalStatsEl = document.getElementById('globalWbCount');
    const userStatsEl = document.getElementById('userWbCount');
    
    if (!container) {
        return;
    }
    
    if (!worldbookManager) {
        container.innerHTML = '<p style="color: var(--text-secondary); text-align: center; padding: 40px;">正在加载...</p>';
        return;
    }
    
    let entries = worldbookManager.getAllEntriesForDisplay();
    
    // 调试日志
    console.log('[Worldbook] Raw entries from manager:', entries.length);
    console.log('[Worldbook] Filter state:', JSON.stringify(worldbookFilterState));
    
    // 更新统计（在筛选前）
    if (totalStatsEl) totalStatsEl.textContent = entries.length;
    if (globalStatsEl) globalStatsEl.textContent = entries.filter(e => !e.isUserEntry).length;
    if (userStatsEl) userStatsEl.textContent = entries.filter(e => e.isUserEntry).length;
    
    // 应用筛选
    if (worldbookFilterState.search) {
        const query = worldbookFilterState.search.toLowerCase();
        entries = entries.filter(e => 
            e.name.toLowerCase().includes(query) ||
            e.keys.some(k => k.toLowerCase().includes(query)) ||
            e.content.toLowerCase().includes(query)
        );
    }
    
    if (worldbookFilterState.group) {
        entries = entries.filter(e => e.group === worldbookFilterState.group);
    }
    
    if (worldbookFilterState.userOnly) {
        entries = entries.filter(e => e.isUserEntry);
    }
    
    console.log('[Worldbook] After filter:', entries.length);
    
    // 应用排序
    const [sortField, sortOrder] = worldbookFilterState.sortBy.split('-');
    entries = sortWorldbookEntries(entries, sortField, sortOrder);
    
    console.log('[Worldbook] Final entries to render:', entries.length);
    
    if (entries.length === 0) {
        container.innerHTML = `
            <div style="text-align: center; padding: 60px 40px; color: var(--text-secondary);">
                <div style="font-size: 48px; margin-bottom: 15px;">📚</div>
                <div style="font-size: 18px; margin-bottom: 8px;">暂无世界书条目</div>
                <div style="font-size: 14px; opacity: 0.8;">点击"新建条目"添加你的第一条世界书知识</div>
            </div>
        `;
        return;
    }
    
    // 按分组组织条目
    const groups = {};
    entries.forEach(entry => {
        const group = entry.group || '未分组';
        if (!groups[group]) groups[group] = [];
        groups[group].push(entry);
    });
    
    // 渲染分组 - 使用增强卡片样式
    container.innerHTML = Object.entries(groups).map(([groupName, groupEntries]) => `
        <div class="worldbook-group" style="margin-bottom: 32px;">
            <div class="worldbook-group-header" style="display: flex; align-items: center; gap: 12px; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 2px solid rgba(138, 109, 59, 0.3);">
                <span style="width: 16px; height: 16px; border-radius: 50%; background: ${groupEntries[0].groupColor || '#888'}; box-shadow: 0 0 10px ${groupEntries[0].groupColor || '#888'};"></span>
                <span style="font-weight: 700; color: var(--primary-light); font-size: 18px;">${groupName}</span>
                <span style="color: var(--text-secondary); font-size: 14px; background: rgba(138, 109, 59, 0.15); padding: 4px 12px; border-radius: 12px;">${groupEntries.length} 条目</span>
            </div>
            <div class="worldbook-entries">
                ${groupEntries.map(entry => `
                    <div class="worldbook-entry-card" style="--entry-color: ${entry.groupColor || '#888'}; ${entry.enabled === false ? 'opacity: 0.5;' : ''}">
                        <div class="worldbook-entry-header">
                            <div style="flex: 1;">
                                <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 8px;">
                                    <span class="worldbook-entry-title">${entry.name}</span>
                                    ${entry.isUserEntry ? '<span style="font-size: 11px; background: rgba(33, 150, 243, 0.2); color: #2196F3; padding: 3px 8px; border-radius: 4px;">用户</span>' : ''}
                                    ${entry.constant ? '<span style="font-size: 11px; background: rgba(255, 152, 0, 0.2); color: #FF9800; padding: 3px 8px; border-radius: 4px;">恒常</span>' : ''}
                                </div>
                                <div class="worldbook-entry-keys">
                                    ${entry.keys.map(k => `<span class="key-tag">${k}</span>`).join('')}
                                </div>
                            </div>
                            <div class="worldbook-entry-meta">
                                <span class="worldbook-entry-priority">优先级 ${entry.priority}</span>
                                <span class="worldbook-entry-group">${getInsertPositionLabel(entry.insertPosition)}</span>
                            </div>
                        </div>
                        <div class="worldbook-entry-content">
                            ${entry.content.substring(0, 200)}${entry.content.length > 200 ? '...' : ''}
                        </div>
                        <div class="worldbook-entry-actions">
                            <button class="btn btn-sm btn-secondary" data-wb-action="edit" data-wb-id="${entry.id}" data-wb-is-user="${entry.isUserEntry}">✏️ 编辑</button>
                            <button class="btn btn-sm btn-danger" data-wb-action="delete" data-wb-id="${entry.id}" data-wb-is-user="${entry.isUserEntry}">🗑️ 删除</button>
                        </div>
                    </div>
                `).join('')}
            </div>
        </div>
    `).join('');
}

function getInsertPositionLabel(position) {
    const labels = {
        'system': '系统级',
        'character': '角色级',
        'user': '用户级',
        'example': '示例级'
    };
    return labels[position] || '角色级';
}

/**
 * 渲染分组选择器
 */
function renderWorldbookGroups() {
    const select = document.getElementById('wbEntryGroup');
    if (!select || !worldbookManager) return;
    
    const stats = worldbookManager.getGroupStats();
    const groups = Object.entries(stats);
    
    select.innerHTML = groups.map(([name, info]) => `
        <option value="${name}" data-color="${info.color}">${name} (${info.count})</option>
    `).join('') + '<option value="__new__">+ 新建分组</option>';
}

/**
 * 打开世界书模态框（新建）
 */
function openWorldbookModal() {
    console.log('[Worldbook] Opening modal for new entry...');
    
    editingWorldbookId = null;
    editingWorldbookIsUser = false;
    
    // 重置表单
    const fields = ['wbEntryName', 'wbKeyword', 'wbContent', 'wbExcludeKeys'];
    fields.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    
    // 设置默认值
    const priorityEl = document.getElementById('wbPriority');
    if (priorityEl) priorityEl.value = '100';
    
    const matchTypeEl = document.getElementById('wbMatchType');
    if (matchTypeEl) matchTypeEl.value = 'contains';
    
    const positionEl = document.getElementById('wbInsertPosition');
    if (positionEl) positionEl.value = 'character';
    
    const modalTitle = document.getElementById('wbModalTitle');
    if (modalTitle) modalTitle.textContent = '新建世界书条目';
    
    // 显示模态框
    const overlay = document.getElementById('worldbookModalOverlay');
    if (overlay) {
        overlay.style.display = 'flex';
        overlay.classList.add('show');
    }
    
    // 更新分组选择器
    renderWorldbookGroups();
}

/**
 * 从世界书管理器 UI 打开条目编辑器
 * 这是 2.0 版本使用的函数
 */
function openWorldbookEntryEditor(entry) {
    if (!entry) {
        // 新建条目模式
        openWorldbookModal();
        return;
    }
    
    console.log('[Worldbook] Opening editor for entry:', entry.id);

    // 同步到右侧属性面板
    if (window.settingsRightPanel && typeof window.settingsRightPanel.selectObject === 'function') {
        window.settingsRightPanel.selectObject({
            type: 'worldbook-entry',
            title: entry.name || '未命名条目',
            icon: '📖',
            data: entry
        });
    }

    // 设置编辑状态
    editingWorldbookId = entry.id;
    // 标记为来自新系统
    editingWorldbookIsUser = entry._bookId ? 'library' : false;
    
    // 填充表单
    const nameEl = document.getElementById('wbEntryName');
    if (nameEl) nameEl.value = entry.name || '';
    
    const keywordEl = document.getElementById('wbKeyword');
    if (keywordEl) keywordEl.value = (entry.keys || []).join(', ');
    
    const contentEl = document.getElementById('wbContent');
    if (contentEl) contentEl.value = entry.content || '';
    
    const excludeKeysEl = document.getElementById('wbExcludeKeys');
    if (excludeKeysEl) excludeKeysEl.value = (entry.excludeKeys || []).join(', ');
    
    const priorityEl = document.getElementById('wbPriority');
    if (priorityEl) priorityEl.value = entry.priority || 100;
    
    const matchTypeEl = document.getElementById('wbMatchType');
    if (matchTypeEl) matchTypeEl.value = entry.matchType || 'contains';
    
    const positionEl = document.getElementById('wbInsertPosition');
    if (positionEl) positionEl.value = entry.insertPosition || 'character';
    
    const groupEl = document.getElementById('wbEntryGroup');
    if (groupEl) groupEl.value = entry.group || '';
    
    const constantEl = document.getElementById('wbConstant');
    if (constantEl) constantEl.checked = entry.constant || false;
    
    const modalTitle = document.getElementById('wbModalTitle');
    if (modalTitle) modalTitle.textContent = '编辑世界书条目';
    
    // 显示模态框
    const overlay = document.getElementById('worldbookModalOverlay');
    if (overlay) {
        overlay.style.display = 'flex';
        overlay.classList.add('show');
    }
    
    renderWorldbookGroups();
}

/**
 * 创建新的世界书
 * 用于世界书管理器 UI 的新建按钮
 */
function createNewWorldbook() {
    if (!worldbookLibrary) {
        showToast('世界书系统未初始化', 'error');
        return;
    }
    
    const name = prompt('请输入世界书名称:', '新建世界书');
    if (!name) return;
    
    const book = worldbookLibrary.createBook({ 
        name,
        description: ''
    });
    
    worldbookLibrary.selectBook(book.id);
    
    // 刷新 UI
    if (worldbookManagerUI) {
        worldbookManagerUI.refresh();
    }
    
    showToast(`世界书 "${name}" 创建成功`, 'success');
    
    // 切换到世界书页面
    switchToPage('worldbook');
}

/**
 * 导出所有世界书
 */
function exportAllWorldbooks() {
    if (!worldbookLibrary) {
        showToast('世界书系统未初始化', 'error');
        return;
    }
    
    const data = worldbookLibrary.exportLibrary();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `worldbook_library_${gameId || 'export'}_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    
    showToast('世界书库已导出', 'success');
}

/**
 * 编辑世界书条目（旧版兼容）
 */
function editWorldbookEntry(entryId, isUserEntry) {
    if (!worldbookManager) return;
    
    const entries = isUserEntry 
        ? worldbookManager.getCurrentSaveWorldbook()?.entries
        : worldbookManager.globalWorldbook.entries;
    
    const entry = entries?.find(e => e.id === entryId);
    if (!entry) {
        showToast('条目不存在', 'error');
        return;
    }
    
    editingWorldbookId = entryId;
    editingWorldbookIsUser = isUserEntry;
    
    // 填充表单
    const nameEl = document.getElementById('wbEntryName');
    if (nameEl) nameEl.value = entry.name || '';
    
    const keywordEl = document.getElementById('wbKeyword');
    if (keywordEl) keywordEl.value = entry.keys ? entry.keys.join(', ') : '';
    
    const contentEl = document.getElementById('wbContent');
    if (contentEl) contentEl.value = entry.content || '';
    
    const excludeEl = document.getElementById('wbExcludeKeys');
    if (excludeEl) excludeEl.value = entry.excludeKeys ? entry.excludeKeys.join(', ') : '';
    
    const priorityEl = document.getElementById('wbPriority');
    if (priorityEl) priorityEl.value = entry.priority || '100';
    
    const matchTypeEl = document.getElementById('wbMatchType');
    if (matchTypeEl) matchTypeEl.value = entry.matchType || 'contains';
    
    const positionEl = document.getElementById('wbInsertPosition');
    if (positionEl) positionEl.value = entry.insertPosition || 'character';
    
    const groupEl = document.getElementById('wbEntryGroup');
    if (groupEl) groupEl.value = entry.group || '默认';
    
    const constantEl = document.getElementById('wbConstant');
    if (constantEl) constantEl.checked = entry.constant || false;
    
    const caseSensitiveEl = document.getElementById('wbCaseSensitive');
    if (caseSensitiveEl) caseSensitiveEl.checked = entry.caseSensitive || false;
    
    const modalTitle = document.getElementById('wbModalTitle');
    if (modalTitle) modalTitle.textContent = '编辑世界书条目';
    
    // 显示模态框
    const overlay = document.getElementById('worldbookModalOverlay');
    if (overlay) {
        overlay.style.display = 'flex';
        overlay.classList.add('show');
    }
}

/**
 * 关闭世界书模态框
 */
function closeWorldbookModal() {
    console.log('[Worldbook] Closing modal...');
    
    const overlay = document.getElementById('worldbookModalOverlay');
    if (overlay) {
        overlay.classList.remove('show');
        setTimeout(() => {
            overlay.style.display = 'none';
        }, 300);
    }
    
    editingWorldbookId = null;
    editingWorldbookIsUser = false;
}

/**
 * 保存世界书条目
 */
async function saveWorldbookEntry() {
    if (!worldbookManager) {
        showToast('世界书管理器未初始化', 'error');
        return;
    }
    
    // 收集表单数据
    const name = document.getElementById('wbEntryName')?.value.trim();
    const keysText = document.getElementById('wbKeyword')?.value;
    const content = document.getElementById('wbContent')?.value.trim();
    const excludeText = document.getElementById('wbExcludeKeys')?.value;
    
    if (!name) {
        showToast('请输入条目名称', 'error');
        return;
    }
    
    if (!keysText || !keysText.trim()) {
        showToast('请输入至少一个关键词', 'error');
        return;
    }
    
    if (!content) {
        showToast('请输入内容', 'error');
        return;
    }
    
    // 解析关键词
    const keys = keysText.split(/[,，]/).map(k => k.trim()).filter(Boolean);
    const excludeKeys = excludeText 
        ? excludeText.split(/[,，]/).map(k => k.trim()).filter(Boolean)
        : [];
    
    const entryData = {
        name,
        keys,
        content,
        excludeKeys,
        priority: parseInt(document.getElementById('wbPriority')?.value || '100'),
        matchType: document.getElementById('wbMatchType')?.value || 'contains',
        insertPosition: document.getElementById('wbInsertPosition')?.value || 'character',
        group: document.getElementById('wbEntryGroup')?.value || '默认',
        constant: document.getElementById('wbConstant')?.checked || false,
        caseSensitive: document.getElementById('wbCaseSensitive')?.checked || false
    };
    
    // 验证
    const validation = WorldbookEngine.validateEntry(entryData);
    if (!validation.valid) {
        showToast(validation.errors.join('; '), 'error');
        return;
    }
    
    try {
        // 判断是否使用新的世界书库系统（library）
        const isLibraryEntry = editingWorldbookIsUser === 'library' || 
                               (editingWorldbookId && worldbookLibrary?.getSelectedBook()?.entries?.some(e => e.id === editingWorldbookId));
        
        if (isLibraryEntry && worldbookLibrary) {
            // 使用新系统保存
            const book = worldbookLibrary.getSelectedBook();
            if (!book) {
                showToast('请先选择一本世界书', 'error');
                return;
            }
            
            if (editingWorldbookId) {
                // 更新条目
                worldbookLibrary.updateEntry(book.id, editingWorldbookId, entryData);
                showToast('条目已更新', 'success');
            } else {
                // 新建条目
                worldbookLibrary.addEntry(entryData);
                showToast('条目已创建', 'success');
            }
            
            // 刷新世界书管理器 UI
            if (worldbookManagerUI) {
                worldbookManagerUI.refresh();
            }
            
            // 关闭模态框
            closeWorldbookModal();
            return;
        }
        
        // 判断是新建还是编辑（旧系统）
        const isUserEntry = editingWorldbookId && editingWorldbookIsUser;
        const isGlobalEntry = editingWorldbookId && !editingWorldbookIsUser;
        
        // 检查权限：只有作者/管理员可以编辑全局条目
        if (isGlobalEntry && !hasFullEditPermission()) {
            showToast('只有作者可以编辑全局世界书', 'error');
            return;
        }
        
        if (editingWorldbookId) {
            // 更新
            if (isUserEntry) {
                worldbookManager.updateUserEntry(editingWorldbookId, entryData);
            } else {
                await worldbookManager.updateGlobalEntry(editingWorldbookId, entryData);
            }
            showToast('条目已更新', 'success');
        } else {
            // 新建
            const addToGlobal = hasFullEditPermission() && document.getElementById('wbAddToGlobal')?.checked;
            
            if (addToGlobal) {
                // 添加到全局世界书
                await worldbookManager.addGlobalEntry(entryData);
                showToast('条目已添加到全局世界书', 'success');
            } else {
                // 添加到用户世界书 - 需要选中存档
                if (!currentSaveId) {
                    showToast('请先选择或创建一个存档', 'error');
                    // 自动打开存档创建
                    createNewSaveFromSettings();
                    return;
                }
                worldbookManager.addUserEntry(entryData);
                showToast('条目已添加到我的世界书', 'success');
            }
        }
        
        // 刷新列表
        console.log('[Worldbook] Refreshing list after save...');
        console.log('[Worldbook] Current filter state:', worldbookFilterState);
        
        // 重置筛选状态
        worldbookFilterState = { search: '', group: '', sortBy: 'priority-desc', userOnly: false };
        
        renderWorldbookList();
        renderWorldbookGroups();
        closeWorldbookModal();
        
        // 强制刷新统计数据
        const totalStatsEl = document.getElementById('originalWbTotalEntries');
        const globalStatsEl = document.getElementById('globalWbCount');
        const userStatsEl = document.getElementById('userWbCount');
        if (totalStatsEl) {
            const entries = worldbookManager.getAllEntriesForDisplay();
            totalStatsEl.textContent = entries.length;
            if (globalStatsEl) globalStatsEl.textContent = entries.filter(e => !e.isUserEntry).length;
            if (userStatsEl) userStatsEl.textContent = entries.filter(e => e.isUserEntry).length;
        }
        
    } catch (error) {
        console.error('保存世界书条目失败:', error);
        showToast('保存失败: ' + error.message, 'error');
    }
}

/**
 * 删除世界书条目
 */
async function deleteWorldbookEntry(entryId, isUserEntry) {
    if (!worldbookManager) return;
    
    if (!confirm('确定要删除这个条目吗？')) return;
    
    try {
        if (isUserEntry) {
            worldbookManager.deleteUserEntry(entryId);
        } else {
            // 检查权限
            if (!hasFullEditPermission()) {
                showToast('只有作者可以删除全局条目', 'error');
                return;
            }
            await worldbookManager.deleteGlobalEntry(entryId);
        }
        
        renderWorldbookList();
        renderWorldbookGroups();
        showToast('条目已删除');
        
    } catch (error) {
        console.error('删除世界书条目失败:', error);
        showToast('删除失败: ' + error.message, 'error');
    }
}

/**
 * 测试世界书匹配
 */
function testWorldbookMatch() {
    const testText = document.getElementById('wbTestInput')?.value;
    if (!testText) {
        showToast('请输入测试文本', 'error');
        return;
    }
    
    if (!worldbookManager) {
        showToast('世界书管理器未初始化', 'error');
        return;
    }
    
    const triggered = worldbookManager.detectTriggers(testText);
    const resultsContainer = document.getElementById('wbTestResults');
    
    if (!resultsContainer) return;
    
    if (triggered.length === 0) {
        resultsContainer.innerHTML = '<div style="color: var(--text-secondary); padding: 20px;">没有触发的条目</div>';
        return;
    }
    
    resultsContainer.innerHTML = `
        <div style="margin-bottom: 10px; color: var(--primary-light);">触发了 ${triggered.length} 个条目：</div>
        ${triggered.map(entry => `
            <div style="background: rgba(138, 109, 59, 0.1); border-radius: 8px; padding: 12px; margin-bottom: 8px;">
                <div style="font-weight: 600;">${entry.name}</div>
                <div style="font-size: 12px; color: var(--text-secondary);">优先级: ${entry.priority} | 分组: ${entry.group}</div>
            </div>
        `).join('')}
    `;
}

// ==================== 世界书高级功能 ====================

/**
 * 世界书搜索
 */
function searchWorldbookEntries(query) {
    if (!worldbookManager) return [];
    
    const allEntries = worldbookManager.getAllEntriesForDisplay();
    if (!query) return allEntries;
    
    const lowerQuery = query.toLowerCase();
    return allEntries.filter(entry => 
        entry.name.toLowerCase().includes(lowerQuery) ||
        entry.keys.some(k => k.toLowerCase().includes(lowerQuery)) ||
        entry.content.toLowerCase().includes(lowerQuery) ||
        (entry.group && entry.group.toLowerCase().includes(lowerQuery))
    );
}

/**
 * 世界书批量操作
 */
async function batchDeleteWorldbookEntries(entryIds, isUserEntries = true) {
    if (!worldbookManager || entryIds.length === 0) return;
    
    if (!confirm(`确定要删除选中的 ${entryIds.length} 个条目吗？`)) return;
    
    try {
        for (const entryId of entryIds) {
            if (isUserEntries) {
                worldbookManager.deleteUserEntry(entryId);
            } else if (hasFullEditPermission()) {
                await worldbookManager.deleteGlobalEntry(entryId);
            }
        }
        
        renderWorldbookList();
        renderWorldbookGroups();
        showToast(`已删除 ${entryIds.length} 个条目`);
    } catch (error) {
        console.error('批量删除失败:', error);
        showToast('删除失败: ' + error.message, 'error');
    }
}

/**
 * 世界书条目排序
 */
function sortWorldbookEntries(entries, sortBy = 'priority', order = 'desc') {
    const sorted = [...entries];
    
    sorted.sort((a, b) => {
        let valA, valB;
        
        switch (sortBy) {
            case 'priority':
                valA = a.priority || 0;
                valB = b.priority || 0;
                break;
            case 'name':
                valA = a.name || '';
                valB = b.name || '';
                return order === 'asc' ? valA.localeCompare(valB) : valB.localeCompare(valA);
            case 'group':
                valA = a.group || '';
                valB = b.group || '';
                return order === 'asc' ? valA.localeCompare(valB) : valB.localeCompare(valA);
            case 'triggerCount':
                valA = a.triggerCount || 0;
                valB = b.triggerCount || 0;
                break;
            case 'lastTriggered':
                valA = a.lastTriggered ? new Date(a.lastTriggered) : new Date(0);
                valB = b.lastTriggered ? new Date(b.lastTriggered) : new Date(0);
                break;
            default:
                valA = a.priority || 0;
                valB = b.priority || 0;
        }
        
        return order === 'asc' ? valA - valB : valB - valA;
    });
    
    return sorted;
}

/**
 * 导出世界书 - 支持多种格式
 */
function exportWorldbookOnly(format = 'json') {
    if (!worldbookManager) {
        showToast('世界书管理器未初始化', 'error');
        return;
    }
    
    const exportData = {
        global: worldbookManager.exportGlobalWorldbook(),
        user: worldbookManager.exportUserWorldbook()
    };
    
    let content, filename, mimeType;
    
    switch (format) {
        case 'json':
            content = JSON.stringify(exportData, null, 2);
            filename = `worldbook-export-${Date.now()}.json`;
            mimeType = 'application/json';
            break;
        case 'csv':
            content = convertWorldbookToCSV(worldbookManager.getAllEntriesForDisplay());
            filename = `worldbook-export-${Date.now()}.csv`;
            mimeType = 'text/csv';
            break;
        case 'lorebook':
            // SillyTavern Lorebook 格式
            content = JSON.stringify(convertToLorebookFormat(exportData), null, 2);
            filename = `lorebook-export-${Date.now()}.json`;
            mimeType = 'application/json';
            break;
        default:
            content = JSON.stringify(exportData, null, 2);
            filename = `worldbook-export-${Date.now()}.json`;
            mimeType = 'application/json';
    }
    
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    
    showToast(`世界书已导出 (${format.toUpperCase()})`);
}

/**
 * 导出世界书条目
 */
function exportWorldbookEntries() {
    exportWorldbookOnly('json');
}

/**
 * 转换为 CSV 格式
 */
function convertWorldbookToCSV(entries) {
    const headers = ['名称', '关键词', '排除词', '内容', '优先级', '分组', '匹配模式', '插入位置', '恒常'];
    const rows = entries.map(e => [
        e.name,
        e.keys.join(', '),
        (e.excludeKeys || []).join(', '),
        e.content.replace(/"/g, '""'), // 转义引号
        e.priority,
        e.group,
        e.matchType,
        e.insertPosition,
        e.constant ? '是' : '否'
    ]);
    
    return [headers, ...rows]
        .map(row => row.map(cell => `"${cell}"`).join(','))
        .join('\n');
}

/**
 * 转换为 SillyTavern Lorebook 格式
 */
function convertToLorebookFormat(exportData) {
    const allEntries = [];
    
    // 合并全局和用户条目
    if (exportData.global?.data?.entries) {
        allEntries.push(...exportData.global.data.entries);
    }
    if (exportData.user?.data?.entries) {
        allEntries.push(...exportData.user.data.entries);
    }
    
    return {
        name: "大荒九丘世界书",
        description: "导出自 AI 设置中心",
        version: 2,
        entries: allEntries.map(e => ({
            name: e.name,
            keys: e.keys,
            content: e.content,
            priority: e.priority,
            comment: e.group || '',
            disable: !e.enabled,
            constant: e.constant,
            selectiveLogic: 0,
            secondaryKeys: e.excludeKeys || [],
            position: getLorebookPosition(e.insertPosition),
            useName: true
        }))
    };
}

function getLorebookPosition(position) {
    const mapping = {
        'system': 0,    // Before Prompt
        'user': 1,      // After Prompt
        'example': 2,   // Before Example
        'character': 3  // After Example
    };
    return mapping[position] || 3;
}

/**
 * 导入世界书 - 支持多种格式
 */
function importWorldbookEntries() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.csv';
    input.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        
        try {
            const text = await file.text();
            let data;
            
            if (file.name.endsWith('.csv')) {
                data = parseWorldbookCSV(text);
            } else {
                data = JSON.parse(text);
                
                // 检测是否为 Lorebook 格式
                if (data.entries && Array.isArray(data.entries)) {
                    data = convertFromLorebookFormat(data);
                } 
                // 检测是否为角色导出格式（直接数组或包含characters字段的对象）
                else if ((Array.isArray(data) && data.length > 0 && data[0]._id && data[0].name) || 
                         (data.characters && Array.isArray(data.characters) && data.characters.length > 0 && data.characters[0]._id && data.characters[0].name)) {
                    const characters = Array.isArray(data) ? data : data.characters;
                    data = convertFromCharacterFormat(characters);
                }
            }
            
            // 导入对话框
            showImportDialog(data);
            
        } catch (err) {
            showToast('导入失败: ' + err.message, 'error');
        }
    };
    input.click();
}

/**
 * 从角色导出格式转换为世界书条目格式
 */
function convertFromCharacterFormat(characters) {
    const entries = characters.map(char => {
        // 提取角色信息构建世界书条目
        const keys = [...(char.keys || []), ...(char.activation?.keys || [])];
        const content = `【角色】${char.name}\n\n` +
                      `【关键词】${keys.join('、')}\n\n` +
                      `【身份】${char.identity || '未知'}\n\n` +
                      `【性格】${char.core?.personality || '未知'}\n\n` +
                      `【经历】${char.backstory || '未知'}\n\n` +
                      `【关系】${char.relationship || '未知'}\n\n` +
                      `【外貌】${char.appearance || '未知'}\n\n` +
                      `【能力】${char.abilities || '未知'}\n\n` +
                      `【物品】${char.belongings || '未知'}`;
        
        return {
            name: char.name,
            keys: keys.filter(Boolean),
            content: content,
            group: '角色',
            priority: char.activation?.priority || 100,
            enabled: char.activation?.enabled !== false
        };
    });
    
    return { entries };
}

/**
 * 解析 CSV 格式
 */
function parseWorldbookCSV(csvText) {
    const lines = csvText.split('\n').filter(l => l.trim());
    const headers = lines[0].split(',').map(h => h.replace(/"/g, '').trim());
    const entries = [];
    
    for (let i = 1; i < lines.length; i++) {
        const values = lines[i].split(',').map(v => v.replace(/^"|"$/g, '').trim());
        const entry = {};
        
        headers.forEach((h, idx) => {
            if (values[idx]) {
                switch (h) {
                    case '名称':
                        entry.name = values[idx];
                        break;
                    case '关键词':
                        entry.keys = values[idx].split(',').map(k => k.trim());
                        break;
                    case '排除词':
                        entry.excludeKeys = values[idx].split(',').map(k => k.trim()).filter(Boolean);
                        break;
                    case '内容':
                        entry.content = values[idx];
                        break;
                    case '优先级':
                        entry.priority = parseInt(values[idx]) || 100;
                        break;
                    case '分组':
                        entry.group = values[idx];
                        break;
                    case '匹配模式':
                        entry.matchType = values[idx];
                        break;
                    case '插入位置':
                        entry.insertPosition = values[idx];
                        break;
                    case '恒常':
                        entry.constant = values[idx] === '是';
                        break;
                }
            }
        });
        
        if (entry.name && entry.keys) {
            entries.push(entry);
        }
    }
    
    return { entries };
}

/**
 * 从 Lorebook 格式转换
 */
function convertFromLorebookFormat(lorebook) {
    return {
        entries: lorebook.entries.map(e => ({
            name: e.name || e.comment || '未命名',
            keys: e.keys || [],
            excludeKeys: e.secondaryKeys || [],
            content: e.content || '',
            priority: e.priority || 100,
            group: e.comment || '默认',
            matchType: 'contains',
            insertPosition: getPositionFromLorebook(e.position),
            enabled: !e.disable,
            constant: e.constant || false
        }))
    };
}

function getPositionFromLorebook(position) {
    const mapping = ['system', 'user', 'example', 'character'];
    return mapping[position] || 'character';
}

/**
 * 显示导入对话框
 */
function showImportDialog(data) {
    if (!data.entries || data.entries.length === 0) {
        showToast('没有有效的条目', 'error');
        return;
    }
    
    // 创建临时对话框
    const modal = document.createElement('div');
    modal.className = 'modal show';
    modal.style.display = 'block';
    modal.innerHTML = `
        <div class="modal-header">
            <h3 class="modal-title">导入世界书</h3>
            <button class="modal-close wb-import-close">&times;</button>
        </div>
        <div class="modal-body">
            <p>找到 ${data.entries.length} 个条目</p>
            <div style="max-height: 300px; overflow-y: auto; margin: 15px 0;">
                ${data.entries.slice(0, 10).map(e => `
                    <div style="padding: 8px; background: rgba(0,0,0,0.2); border-radius: 6px; margin-bottom: 8px;">
                        <div style="font-weight: 600;">${e.name}</div>
                        <div style="font-size: 12px; color: var(--text-secondary);">${e.keys?.join(', ') || ''}</div>
                    </div>
                `).join('')}
                ${data.entries.length > 10 ? `<div style="text-align: center; color: var(--text-secondary);">...还有 ${data.entries.length - 10} 个条目</div>` : ''}
            </div>
            <div class="form-group">
                <label class="form-check" style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
                    <input type="checkbox" id="importAsGlobal" ${hasFullEditPermission() ? '' : 'disabled'}>
                    <span>导入到全局世界书（仅作者）</span>
                </label>
            </div>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary wb-import-close">取消</button>
            <button class="btn btn-primary" id="confirmImportBtn">导入</button>
        </div>
    `;
    
    document.body.appendChild(modal);
    document.getElementById('modalOverlay').style.display = 'block';

    // 绑定关闭/取消按钮
    modal.querySelectorAll('.wb-import-close').forEach(btn => {
        btn.onclick = () => {
            modal.remove();
            document.getElementById('modalOverlay').style.display = 'none';
        };
    });

    // 绑定导入按钮
    document.getElementById('confirmImportBtn').onclick = async () => {
        const asGlobal = document.getElementById('importAsGlobal')?.checked;
        
        try {
            for (const entry of data.entries) {
                if (asGlobal && hasFullEditPermission()) {
                    await worldbookManager.addGlobalEntry(entry);
                } else {
                    worldbookManager.addUserEntry(entry);
                }
            }
            
            renderWorldbookList();
            renderWorldbookGroups();
            showToast(`成功导入 ${data.entries.length} 个条目`);
            modal.remove();
            document.getElementById('modalOverlay').style.display = 'none';
            
        } catch (error) {
            showToast('导入失败: ' + error.message, 'error');
        }
    };
}

/**
 * 确认导入（兼容函数）
 */
function confirmImport(data, asGlobal) {
    // 此函数作为兼容性函数，实际导入逻辑在 showImportDialog 中处理
    console.log('[Worldbook] confirmImport called (compatibility function)');
}

/**
 * 重置世界书（作者功能）
 */
function resetWorldbook() {
    if (!hasFullEditPermission()) {
        showToast('只有作者可以重置全局世界书', 'error');
        return;
    }
    
    if (!confirm('⚠️ 警告：这将清空所有全局世界书条目！\n\n确定要继续吗？')) return;
    
    if (!confirm('再次确认：此操作不可恢复！\n\n请输入"RESET"确认：')) return;
    
    // 清空全局条目
    worldbookManager.globalWorldbook.entries = [];
    worldbookManager._saveToStorage();
    
    renderWorldbookList();
    renderWorldbookGroups();
    showToast('全局世界书已重置');
}

/**
 * 绑定世界书模态框开关事件（data-modal-* 属性委托）
 */
function bindWorldbookModalEvents() {
    document.body.addEventListener('click', (e) => {
        const resetBtn = e.target.closest('[data-action="resetWorldbook"]');
        if (resetBtn && typeof resetWorldbook === 'function') {
            resetWorldbook();
            return;
        }

        const createBtn = e.target.closest('[data-action="createNewWorldbook"]');
        if (createBtn && typeof createNewWorldbook === 'function') {
            createNewWorldbook();
            return;
        }

        const openBtn = e.target.closest('[data-modal-open="worldbook"]');
        if (openBtn && typeof openWorldbookModal === 'function') {
            openWorldbookModal();
            return;
        }

        const closeBtn = e.target.closest('[data-modal-close="worldbookModal"]');
        if (closeBtn && typeof closeWorldbookModal === 'function') {
            closeWorldbookModal();
            return;
        }

        const saveBtn = e.target.closest('[data-modal-action="worldbook-save"]');
        if (saveBtn && typeof saveWorldbookEntry === 'function') {
            saveWorldbookEntry();
            return;
        }

        const testBtn = e.target.closest('[data-modal-action="worldbook-test"]');
        if (testBtn && typeof testWorldbookMatch === 'function') {
            testWorldbookMatch();
            return;
        }

        const wbActionBtn = e.target.closest('[data-wb-action]');
        if (wbActionBtn && typeof editWorldbookEntry === 'function' && typeof deleteWorldbookEntry === 'function') {
            const action = wbActionBtn.dataset.wbAction;
            const entryId = wbActionBtn.dataset.wbId;
            const isUserEntry = wbActionBtn.dataset.wbIsUser === 'true';
            if (action === 'edit') {
                editWorldbookEntry(entryId, isUserEntry);
            } else if (action === 'delete') {
                deleteWorldbookEntry(entryId, isUserEntry);
            }
        }
    });

    const overlay = document.getElementById('worldbookModalOverlay');
    if (overlay) {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay && typeof closeWorldbookModal === 'function') {
                closeWorldbookModal();
            }
        });
    }
}

bindWorldbookModalEvents();

// ==================== 全局导出 ====================

// 将所有函数导出到 window
window.initWorldbookManager = initWorldbookManager;
window.initWorldbookLibrary = initWorldbookLibrary;
window.initMemoryService = initMemoryService;
window.filterWorldbookList = filterWorldbookList;
window.sortAndRenderWorldbook = sortAndRenderWorldbook;
window.renderWorldbookList = renderWorldbookList;
window.sortWorldbookEntries = sortWorldbookEntries;
window.renderWorldbookGroups = renderWorldbookGroups;
window.openWorldbookModal = openWorldbookModal;
window.closeWorldbookModal = closeWorldbookModal;
window.openWorldbookEntryEditor = openWorldbookEntryEditor;
window.saveWorldbookEntry = saveWorldbookEntry;
window.deleteWorldbookEntry = deleteWorldbookEntry;
window.editWorldbookEntry = editWorldbookEntry;
window.testWorldbookMatch = testWorldbookMatch;
window.createNewWorldbook = createNewWorldbook;
window.exportAllWorldbooks = exportAllWorldbooks;
window.exportWorldbookOnly = exportWorldbookOnly;
window.exportWorldbookEntries = exportWorldbookEntries;
window.importWorldbookEntries = importWorldbookEntries;
window.convertToLorebookFormat = convertToLorebookFormat;
window.convertFromLorebookFormat = convertFromLorebookFormat;
window.convertFromCharacterFormat = convertFromCharacterFormat;
window.parseWorldbookCSV = parseWorldbookCSV;
window.showImportDialog = showImportDialog;
window.confirmImport = confirmImport;
window.resetWorldbook = resetWorldbook;
window.searchWorldbookEntries = searchWorldbookEntries;
window.batchDeleteWorldbookEntries = batchDeleteWorldbookEntries;
window.convertWorldbookToCSV = convertWorldbookToCSV;
window.getLorebookPosition = getLorebookPosition;
window.getPositionFromLorebook = getPositionFromLorebook;
window.getInsertPositionLabel = getInsertPositionLabel;
