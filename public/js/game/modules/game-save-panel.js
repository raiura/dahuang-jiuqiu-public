/**
 * SavePanel - 存档管理面板
 * 
 * 功能：
 * 1. 显示存档列表
 * 2. 创建/加载/删除/复制存档
 * 3. 导出/导入存档
 * 4. 自动存档提示
 * 
 * @version 1.0.0
 * @since 2026-04-08
 */

(function() {
    'use strict';

    // 面板状态
    let isOpen = false;
    let currentTab = 'all'; // all, manual, auto
    let saveManager = null;

    /**
     * 初始化存档面板
     */
    function init() {
        console.log('[SavePanel] 初始化...');
        
        // 获取 SaveManager 实例
        saveManager = window.saveManager;
        
        if (!saveManager) {
            console.warn('[SavePanel] SaveManager 未加载');
            return false;
        }
        
        // 创建面板DOM
        createPanelDOM();
        
        // 绑定事件
        bindEvents();
        
        // 监听 SaveManager 事件
        saveManager.on('onSaveCreated', onSaveCreated);
        saveManager.on('onSaveDeleted', onSaveDeleted);
        saveManager.on('onAutoSave', onAutoSave);
        
        console.log('[SavePanel] 初始化完成');
        return true;
    }

    /**
     * 创建面板DOM
     */
    function createPanelDOM() {
        // 检查是否已存在
        if (document.getElementById('save-panel')) {
            return;
        }
        
        const panel = document.createElement('div');
        panel.id = 'save-panel';
        panel.className = 'game-panel save-panel';
        panel.style.cssText = `
            display: none;
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            width: 600px;
            max-height: 80vh;
            background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
            border: 2px solid rgba(138, 109, 59, 0.5);
            border-radius: 16px;
            box-shadow: 0 20px 60px rgba(0,0,0,0.8);
            z-index: 3000;
            overflow: hidden;
            font-family: 'Microsoft YaHei', sans-serif;
        `;
        
        panel.innerHTML = `
            <!-- 头部 -->
            <div class="save-panel-header" style="
                display: flex;
                justify-content: space-between;
                align-items: center;
                padding: 20px;
                background: linear-gradient(90deg, rgba(138,109,59,0.3), transparent);
                border-bottom: 1px solid rgba(138,109,59,0.3);
            ">
                <h2 style="margin: 0; color: #d4a574; font-size: 20px;">💾 存档管理</h2>
                <button id="save-panel-close" style="
                    background: rgba(255,107,107,0.8);
                    color: #fff;
                    border: none;
                    border-radius: 6px;
                    padding: 8px 16px;
                    cursor: pointer;
                    font-size: 14px;
                ">关闭</button>
            </div>
            
            <!-- 标签页 -->
            <div class="save-panel-tabs" style="
                display: flex;
                gap: 10px;
                padding: 15px 20px;
                border-bottom: 1px solid rgba(138,109,59,0.2);
            ">
                <button class="save-tab active" data-tab="all" style="
                    padding: 8px 16px;
                    background: rgba(138,109,59,0.3);
                    border: 1px solid rgba(138,109,59,0.5);
                    border-radius: 6px;
                    color: #d4a574;
                    cursor: pointer;
                    font-size: 14px;
                ">全部</button>
                <button class="save-tab" data-tab="manual" style="
                    padding: 8px 16px;
                    background: transparent;
                    border: 1px solid rgba(138,109,59,0.3);
                    border-radius: 6px;
                    color: #a0a0a0;
                    cursor: pointer;
                    font-size: 14px;
                ">手动存档</button>
                <button class="save-tab" data-tab="auto" style="
                    padding: 8px 16px;
                    background: transparent;
                    border: 1px solid rgba(138,109,59,0.3);
                    border-radius: 6px;
                    color: #a0a0a0;
                    cursor: pointer;
                    font-size: 14px;
                ">自动存档</button>
            </div>
            
            <!-- 操作按钮 -->
            <div class="save-panel-actions" style="
                display: flex;
                gap: 10px;
                padding: 15px 20px;
                border-bottom: 1px solid rgba(138,109,59,0.2);
            ">
                <button id="btn-create-save" style="
                    flex: 1;
                    padding: 10px;
                    background: linear-gradient(135deg, #4CAF50, #45a049);
                    border: none;
                    border-radius: 8px;
                    color: #fff;
                    cursor: pointer;
                    font-size: 14px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    gap: 8px;
                ">➕ 新建存档</button>
                <button id="btn-quick-save" style="
                    flex: 1;
                    padding: 10px;
                    background: linear-gradient(135deg, #2196F3, #1976D2);
                    border: none;
                    border-radius: 8px;
                    color: #fff;
                    cursor: pointer;
                    font-size: 14px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    gap: 8px;
                ">💾 快速存档</button>
                <button id="btn-import-save" style="
                    padding: 10px 15px;
                    background: rgba(138,109,59,0.3);
                    border: 1px solid rgba(138,109,59,0.5);
                    border-radius: 8px;
                    color: #d4a574;
                    cursor: pointer;
                    font-size: 14px;
                ">📥 导入</button>
                <input type="file" id="file-import-save" accept=".json" style="display: none;">
            </div>
            
            <!-- 存档列表 -->
            <div class="save-list-container" style="
                max-height: 400px;
                overflow-y: auto;
                padding: 10px 20px;
            ">
                <div id="save-list" style="display: flex; flex-direction: column; gap: 10px;">
                    <div style="text-align: center; padding: 40px; color: #888;">
                        加载中...
                    </div>
                </div>
            </div>
            
            <!-- 底部统计 -->
            <div class="save-panel-footer" style="
                padding: 15px 20px;
                background: rgba(0,0,0,0.2);
                border-top: 1px solid rgba(138,109,59,0.2);
                font-size: 12px;
                color: #888;
                display: flex;
                justify-content: space-between;
            ">
                <span id="save-stats">存档数: 0/50</span>
                <span id="auto-save-hint">自动存档: 每5轮对话</span>
            </div>
        `;
        
        document.body.appendChild(panel);
        
        // 添加遮罩层
        const overlay = document.createElement('div');
        overlay.id = 'save-panel-overlay';
        overlay.style.cssText = `
            display: none;
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0,0,0,0.7);
            z-index: 2999;
        `;
        document.body.appendChild(overlay);
    }

    /**
     * 绑定事件
     */
    function bindEvents() {
        // 关闭按钮
        document.getElementById('save-panel-close')?.addEventListener('click', close);
        document.getElementById('save-panel-overlay')?.addEventListener('click', close);
        
        // 标签页切换
        document.querySelectorAll('.save-tab').forEach(tab => {
            tab.addEventListener('click', () => switchTab(tab.dataset.tab));
        });
        
        // 新建存档
        document.getElementById('btn-create-save')?.addEventListener('click', () => {
            createNewSave();
        });
        
        // 快速存档
        document.getElementById('btn-quick-save')?.addEventListener('click', () => {
            quickSave();
        });
        
        // 导入存档
        document.getElementById('btn-import-save')?.addEventListener('click', () => {
            document.getElementById('file-import-save')?.click();
        });
        
        document.getElementById('file-import-save')?.addEventListener('change', (e) => {
            if (e.target.files.length > 0) {
                importSave(e.target.files[0]);
            }
        });
        
        // ESC键关闭
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && isOpen) {
                close();
            }
        });
    }

    /**
     * 打开面板
     */
    async function open() {
        if (isOpen) return;
        
        console.log('[SavePanel] 打开面板');
        
        // 确保已初始化
        if (!saveManager) {
            init();
        }
        
        // 刷新存档列表
        await refreshSaveList();
        
        // 显示面板
        const panel = document.getElementById('save-panel');
        const overlay = document.getElementById('save-panel-overlay');
        
        if (panel) panel.style.display = 'block';
        if (overlay) overlay.style.display = 'block';
        
        isOpen = true;
    }

    /**
     * 关闭面板
     */
    function close() {
        if (!isOpen) return;
        
        console.log('[SavePanel] 关闭面板');
        
        const panel = document.getElementById('save-panel');
        const overlay = document.getElementById('save-panel-overlay');
        
        if (panel) panel.style.display = 'none';
        if (overlay) overlay.style.display = 'none';
        
        isOpen = false;
    }

    /**
     * 切换标签页
     */
    function switchTab(tab) {
        currentTab = tab;
        
        // 更新标签样式
        document.querySelectorAll('.save-tab').forEach(t => {
            if (t.dataset.tab === tab) {
                t.style.background = 'rgba(138,109,59,0.3)';
                t.style.color = '#d4a574';
                t.classList.add('active');
            } else {
                t.style.background = 'transparent';
                t.style.color = '#a0a0a0';
                t.classList.remove('active');
            }
        });
        
        // 刷新列表
        renderSaveList();
    }

    /**
     * 刷新存档列表
     */
    async function refreshSaveList() {
        if (!saveManager) return;
        
        await saveManager.init();
        renderSaveList();
        updateStats();
    }

    /**
     * 渲染存档列表
     */
    function renderSaveList() {
        const listContainer = document.getElementById('save-list');
        if (!listContainer) return;
        
        let saves = saveManager.getSaves();
        
        // 按标签过滤
        if (currentTab === 'manual') {
            saves = saves.filter(s => !s.isAutoSave);
        } else if (currentTab === 'auto') {
            saves = saves.filter(s => s.isAutoSave);
        }
        
        // 排序：置顶 > 时间倒序
        saves.sort((a, b) => {
            if (a.isPinned !== b.isPinned) return b.isPinned ? 1 : -1;
            return new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt);
        });
        
        if (saves.length === 0) {
            listContainer.innerHTML = `
                <div style="text-align: center; padding: 60px 20px; color: #888;">
                    <div style="font-size: 48px; margin-bottom: 16px; opacity: 0.5;">📭</div>
                    <div>暂无${currentTab === 'auto' ? '自动' : currentTab === 'manual' ? '手动' : ''}存档</div>
                    <div style="font-size: 12px; margin-top: 8px; opacity: 0.7;">
                        ${currentTab === 'auto' ? '自动存档会在每5轮对话后创建' : '点击"新建存档"按钮创建存档'}
                    </div>
                </div>
            `;
            return;
        }
        
        listContainer.innerHTML = saves.map(save => createSaveItemHTML(save)).join('');
        
        // 绑定存档项事件
        saves.forEach(save => {
            const item = document.getElementById(`save-item-${save._id}`);
            if (!item) return;
            
            // 加载存档
            item.querySelector('.btn-load')?.addEventListener('click', () => loadSave(save._id));
            
            // 导出存档
            item.querySelector('.btn-export')?.addEventListener('click', () => exportSave(save._id));
            
            // 删除存档
            item.querySelector('.btn-delete')?.addEventListener('click', () => deleteSave(save._id));
            
            // 复制存档
            item.querySelector('.btn-duplicate')?.addEventListener('click', () => duplicateSave(save._id));
            
            // 置顶/取消置顶
            item.querySelector('.btn-pin')?.addEventListener('click', () => togglePin(save._id, !save.isPinned));

            // 改名（2026-07-31：存档同名无法区分——后端 PUT /user/saves/:id 支持 name，补前端入口）
            item.querySelector('.btn-rename')?.addEventListener('click', () => renameSave(save));
        });
    }

    /**
     * 创建存档项HTML
     */
    function createSaveItemHTML(save) {
        const date = new Date(save.updatedAt || save.createdAt);
        const dateStr = date.toLocaleString('zh-CN', {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
        
        const isAutoSave = save.isAutoSave;
        const isLocal = save.isLocal;
        
        return `
            <div id="save-item-${save._id}" class="save-item" style="
                display: flex;
                align-items: center;
                gap: 12px;
                padding: 12px;
                background: ${save.isPinned ? 'rgba(138,109,59,0.2)' : 'rgba(0,0,0,0.2)'};
                border: 1px solid ${save.isPinned ? 'rgba(138,109,59,0.5)' : 'rgba(138,109,59,0.2)'};
                border-radius: 8px;
                transition: all 0.2s;
            " onmouseover="this.style.borderColor='rgba(138,109,59,0.5)'; this.style.transform='translateX(4px)'" 
               onmouseout="this.style.borderColor='${save.isPinned ? 'rgba(138,109,59,0.5)' : 'rgba(138,109,59,0.2)'}'; this.style.transform='none'">
                
                <!-- 图标 -->
                <div style="
                    width: 40px;
                    height: 40px;
                    background: ${isAutoSave ? 'rgba(76,175,80,0.3)' : isLocal ? 'rgba(255,152,0,0.3)' : 'rgba(33,150,243,0.3)'};
                    border-radius: 8px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    font-size: 20px;
                ">${isAutoSave ? '🤖' : isLocal ? '💾' : '📁'}</div>
                
                <!-- 信息 -->
                <div style="flex: 1; min-width: 0;">
                    <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px;">
                        <span style="font-weight: 500; color: #e0e0e0; font-size: 14px;">${escapeHtml(save.name)}</span>
                        ${save.isPinned ? '<span style="color: #d4a574;">📌</span>' : ''}
                        ${isLocal ? '<span style="font-size: 11px; background: rgba(255,152,0,0.3); color: #ff9800; padding: 2px 6px; border-radius: 4px;">本地</span>' : ''}
                    </div>
                    <div style="font-size: 12px; color: #888; display: flex; gap: 12px;">
                        <span>${dateStr}</span>
                        <span>🌍 世界版本 v${save.data?.worldVersion ?? save.worldVersion ?? '?'}</span>
                        ${save.data?.dialogueHistory ? `<span>💬 ${save.data.dialogueHistory.length}轮</span>` : ''}
                    </div>
                    ${save.description ? `<div style="font-size: 11px; color: #666; margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(save.description)}</div>` : ''}
                </div>
                
                <!-- 操作按钮 -->
                <div style="display: flex; gap: 6px;">
                    <button class="btn-load" style="
                        padding: 6px 12px;
                        background: linear-gradient(135deg, #4CAF50, #45a049);
                        border: none;
                        border-radius: 6px;
                        color: #fff;
                        cursor: pointer;
                        font-size: 12px;
                    ">读档</button>
                    <button class="btn-pin" style="
                        padding: 6px;
                        background: ${save.isPinned ? 'rgba(212,165,116,0.3)' : 'rgba(138,109,59,0.2)'};
                        border: 1px solid rgba(138,109,59,0.3);
                        border-radius: 6px;
                        color: ${save.isPinned ? '#d4a574' : '#888'};
                        cursor: pointer;
                        font-size: 12px;
                    ">${save.isPinned ? '📌' : '📍'}</button>
                    <button class="btn-rename" title="改名" style="
                        padding: 6px;
                        background: rgba(138,109,59,0.2);
                        border: 1px solid rgba(138,109,59,0.3);
                        border-radius: 6px;
                        color: #888;
                        cursor: pointer;
                        font-size: 12px;
                    ">✏️</button>
                    <button class="btn-export" style="
                        padding: 6px;
                        background: rgba(138,109,59,0.2);
                        border: 1px solid rgba(138,109,59,0.3);
                        border-radius: 6px;
                        color: #888;
                        cursor: pointer;
                        font-size: 12px;
                    ">📤</button>
                    <button class="btn-duplicate" style="
                        padding: 6px;
                        background: rgba(138,109,59,0.2);
                        border: 1px solid rgba(138,109,59,0.3);
                        border-radius: 6px;
                        color: #888;
                        cursor: pointer;
                        font-size: 12px;
                    ">📋</button>
                    <button class="btn-delete" style="
                        padding: 6px;
                        background: rgba(255,107,107,0.2);
                        border: 1px solid rgba(255,107,107,0.3);
                        border-radius: 6px;
                        color: #ff6b6b;
                        cursor: pointer;
                        font-size: 12px;
                    ">🗑️</button>
                </div>
            </div>
        `;
    }

    /**
     * 更新统计信息
     */
    function updateStats() {
        if (!saveManager) return;
        
        const saves = saveManager.getSaves();
        const autoSaves = saves.filter(s => s.isAutoSave);
        
        const statsEl = document.getElementById('save-stats');
        if (statsEl) {
            statsEl.textContent = `存档数: ${saves.length}/50 (自动:${autoSaves.length}/10)`;
        }
    }

    /**
     * 显示存档命名模态框（替代原生 prompt）
     * @returns {Promise<{name: string, description: string}>}
     */
    function showSaveNameModal(defaultName) {
        return new Promise((resolve, reject) => {
            // 检查是否已存在
            let modal = document.getElementById('save-name-modal');
            if (modal) {
                modal.remove();
            }

            modal = document.createElement('div');
            modal.id = 'save-name-modal';
            modal.style.cssText = `
                position: fixed; top: 0; left: 0; width: 100%; height: 100%;
                background: rgba(0,0,0,0.7); z-index: 4000;
                display: flex; align-items: center; justify-content: center;
                font-family: 'Microsoft YaHei', sans-serif;
            `;

            modal.innerHTML = `
                <div style="
                    background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
                    border: 2px solid rgba(138, 109, 59, 0.5);
                    border-radius: 16px; padding: 28px; width: 420px;
                    box-shadow: 0 20px 60px rgba(0,0,0,0.8);
                ">
                    <h3 style="margin: 0 0 20px 0; color: #d4a574; font-size: 18px;">💾 新建存档</h3>
                    <div style="margin-bottom: 16px;">
                        <label style="display: block; color: #a0a0a0; font-size: 13px; margin-bottom: 6px;">存档名称 *</label>
                        <input id="modal-save-name" type="text" value="${defaultName}" placeholder="输入存档名称"
                            style="width: 100%; padding: 10px 12px; background: rgba(0,0,0,0.3); border: 1px solid rgba(138,109,59,0.3);
                            border-radius: 8px; color: #e0e0e0; font-size: 14px; box-sizing: border-box; outline: none;">
                        <div id="modal-name-error" style="color: #ff6b6b; font-size: 12px; margin-top: 4px; display: none;">名称不能为空</div>
                    </div>
                    <div style="margin-bottom: 24px;">
                        <label style="display: block; color: #a0a0a0; font-size: 13px; margin-bottom: 6px;">存档描述</label>
                        <input id="modal-save-desc" type="text" placeholder="可选描述"
                            style="width: 100%; padding: 10px 12px; background: rgba(0,0,0,0.3); border: 1px solid rgba(138,109,59,0.3);
                            border-radius: 8px; color: #e0e0e0; font-size: 14px; box-sizing: border-box; outline: none;">
                    </div>
                    <div style="display: flex; gap: 12px;">
                        <button id="modal-btn-cancel" style="flex: 1; padding: 10px; background: rgba(255,255,255,0.1);
                            border: 1px solid rgba(138,109,59,0.3); border-radius: 8px; color: #a0a0a0;
                            cursor: pointer; font-size: 14px;">取消</button>
                        <button id="modal-btn-confirm" style="flex: 1; padding: 10px; background: linear-gradient(135deg, #4CAF50, #45a049);
                            border: none; border-radius: 8px; color: #fff; cursor: pointer; font-size: 14px;">确认创建</button>
                    </div>
                </div>
            `;

            document.body.appendChild(modal);

            const nameInput = document.getElementById('modal-save-name');
            const descInput = document.getElementById('modal-save-desc');
            const errorEl = document.getElementById('modal-name-error');

            nameInput.focus();
            nameInput.select();

            const cleanup = () => {
                if (modal && modal.parentNode) modal.remove();
            };

            document.getElementById('modal-btn-cancel').addEventListener('click', () => {
                cleanup();
                reject(new Error('用户取消'));
            });

            document.getElementById('modal-btn-confirm').addEventListener('click', () => {
                const name = nameInput.value.trim();
                if (!name) {
                    errorEl.style.display = 'block';
                    nameInput.style.borderColor = '#ff6b6b';
                    return;
                }
                cleanup();
                resolve({ name, description: descInput.value.trim() });
            });

            nameInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    document.getElementById('modal-btn-confirm').click();
                } else if (e.key === 'Escape') {
                    document.getElementById('modal-btn-cancel').click();
                }
            });

            descInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    document.getElementById('modal-btn-confirm').click();
                } else if (e.key === 'Escape') {
                    document.getElementById('modal-btn-cancel').click();
                }
            });
        });
    }

    /**
     * 创建新存档
     */
    async function createNewSave() {
        const defaultName = `手动存档 ${new Date().toLocaleString('zh-CN')}`;
        let name, description;
        try {
            const result = await showSaveNameModal(defaultName);
            name = result.name;
            description = result.description;
        } catch (e) {
            // 用户取消
            return;
        }

        try {
            showLoading(true);
            await saveManager.createSave({ name, description });
            await refreshSaveList();
            showToast('存档已创建', 'success');
        } catch (error) {
            console.error('创建存档失败:', error);
            showToast('创建存档失败: ' + error.message, 'error');
        } finally {
            showLoading(false);
        }
    }

    /**
     * 快速存档
     */
    async function quickSave() {
        try {
            showLoading(true);
            await saveManager.createSave({
                name: `快速存档 ${new Date().toLocaleString('zh-CN')}`,
                description: '快速保存的游戏进度'
            });
            await refreshSaveList();
            showToast('快速存档已创建', 'success');
        } catch (error) {
            console.error('快速存档失败:', error);
            showToast('快速存档失败: ' + error.message, 'error');
        } finally {
            showLoading(false);
        }
    }

    /**
     * 加载存档
     */
    async function loadSave(saveId) {
        if (!confirm('确定要读取此存档吗？未保存的进度将丢失。')) return;
        
        try {
            showLoading(true);
            await saveManager.loadSave(saveId);
            close();
            showToast('存档已加载', 'success');
        } catch (error) {
            console.error('加载存档失败:', error);
            showToast('加载存档失败: ' + error.message, 'error');
        } finally {
            showLoading(false);
        }
    }

    /**
     * 导出存档
     */
    async function exportSave(saveId) {
        try {
            showLoading(true);
            await saveManager.exportSave(saveId);
            showToast('存档已导出', 'success');
        } catch (error) {
            console.error('导出存档失败:', error);
            showToast('导出存档失败: ' + error.message, 'error');
        } finally {
            showLoading(false);
        }
    }

    /**
     * 导入存档
     */
    async function importSave(file) {
        try {
            showLoading(true);
            await saveManager.importSave(file);
            await refreshSaveList();
            showToast('存档已导入', 'success');
        } catch (error) {
            console.error('导入存档失败:', error);
            showToast('导入存档失败: ' + error.message, 'error');
        } finally {
            showLoading(false);
        }
    }

    /**
     * 删除存档
     */
    async function deleteSave(saveId) {
        const save = saveManager.getSaves().find(s => s._id === saveId);
        if (!confirm(`确定要删除存档 "${save?.name}" 吗？此操作不可恢复。`)) return;
        
        try {
            showLoading(true);
            await saveManager.deleteSave(saveId);
            await refreshSaveList();
            showToast('存档已删除', 'success');
        } catch (error) {
            console.error('删除存档失败:', error);
            showToast('删除存档失败: ' + error.message, 'error');
        } finally {
            showLoading(false);
        }
    }

    /**
     * 复制存档
     */
    async function duplicateSave(saveId) {
        try {
            showLoading(true);
            await saveManager.duplicateSave(saveId);
            await refreshSaveList();
            showToast('存档已复制', 'success');
        } catch (error) {
            console.error('复制存档失败:', error);
            showToast('复制存档失败: ' + error.message, 'error');
        } finally {
            showLoading(false);
        }
    }

    /**
     * 置顶/取消置顶
     */
    async function togglePin(saveId, pin) {
        try {
            await saveManager.updateSave(saveId, { isPinned: pin });
            await refreshSaveList();
        } catch (error) {
            console.error('置顶操作失败:', error);
        }
    }

    /**
     * 存档改名（内联编辑：点击 ✏️ 后名称变输入框，Enter 保存 / Esc 或失焦取消）
     * 2026-07-31：4 个存档同名「初入九丘 · 荒逆」无法区分——后端接口现成，补前端入口
     */
    function renameSave(save) {
        const item = document.getElementById(`save-item-${save._id}`);
        const nameSpan = item?.querySelector('span[style*="font-weight: 500"]');
        if (!item || !nameSpan) return;

        const input = document.createElement('input');
        input.type = 'text';
        input.value = save.name || '';
        input.style.cssText = 'font-weight:500;color:#e0e0e0;font-size:14px;background:rgba(0,0,0,0.4);border:1px solid rgba(138,109,59,0.6);border-radius:4px;padding:2px 6px;width:180px;';
        nameSpan.replaceWith(input);
        input.focus();
        input.select();

        let done = false;
        const cancel = () => {
            if (done) return;
            done = true;
            input.replaceWith(nameSpan);
        };
        const submit = async () => {
            if (done) return;
            done = true;
            const newName = input.value.trim();
            if (!newName || newName === save.name) {
                input.replaceWith(nameSpan);
                return;
            }
            try {
                await saveManager.updateSave(save._id, { name: newName });
                await refreshSaveList();
                showToast('存档已改名', 'success');
            } catch (error) {
                console.error('存档改名失败:', error);
                showToast('改名失败: ' + error.message, 'error');
                input.replaceWith(nameSpan);
            }
        };

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') cancel();
        });
        input.addEventListener('blur', cancel);
    }

    /**
     * 显示/隐藏加载状态
     */
    function showLoading(show) {
        // 可以添加全局加载动画
    }

    /**
     * 显示提示消息
     */
    function showToast(message, type = 'info') {
        if (typeof window.showToast === 'function') {
            window.showToast(message, type);
        } else {
            alert(message);
        }
    }

    /**
     * HTML转义
     */
    function escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // ==================== 事件处理器 ====================

    function onSaveCreated(save) {
        console.log('[SavePanel] 存档已创建:', save.name);
        refreshSaveList();
    }

    function onSaveDeleted(data) {
        console.log('[SavePanel] 存档已删除:', data.saveId);
        refreshSaveList();
    }

    function onAutoSave(save) {
        console.log('[SavePanel] 自动存档已创建:', save.name);
        // 可选：显示自动存档提示
        if (isOpen) {
            refreshSaveList();
        }
    }

    // ==================== 导出接口 ====================

    window.SavePanel = {
        init,
        open,
        close,
        refresh: refreshSaveList
    };

    console.log('[SavePanel] 模块已加载');
})();
