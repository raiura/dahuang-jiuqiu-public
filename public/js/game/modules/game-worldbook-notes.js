/**
 * WorldbookNotesPanel - 世界书笔记面板 v3.0
 *
 * 功能：
 * - 玩家可自行添加只服务于当前存档的世界书词条
 * - 经典世界书样式：关键词、优先级、插入位置、分组
 * - 与 WorldbookEngine 无缝集成（userEntries）
 * - 完整的调试日志
 *
 * 数据流：
 * - 玩家笔记 → localStorage → WorldbookEngine.userEntries → 触发检测 → 注入Prompt
 *
 * @version 3.0.0
 * @since 2026-05-01
 */

(function() {
    'use strict';

    // ==================== 模块配置 ====================
    const CONFIG = {
        STORAGE_PREFIX: 'galgame_save_',
        STORAGE_SUFFIX: '_player_notes',
        DEBUG_MODE: true,  // 调试开关
        MAX_PREVIEW_LENGTH: 100
    };

    // ==================== 状态管理 ====================
    let panelVisible = false;
    let currentEditingNote = null;  // null 表示新增，否则为笔记对象
    let playerNotes = [];          // 玩家笔记列表

    // ==================== 工具函数 ====================
    function log(level, ...args) {
        if (CONFIG.DEBUG_MODE) {
            const prefix = `[WorldbookNotes][${level}]`;
            console.log(prefix, ...args);
        }
    }

    function getSaveId() {
        return localStorage.getItem('galgame_current_save_id') || 'default';
    }

    function getStorageKey() {
        return `${CONFIG.STORAGE_PREFIX}${getSaveId()}${CONFIG.STORAGE_SUFFIX}`;
    }

    function getGameId() {
        return window.currentWorld?._id || localStorage.getItem('galgame_current_game_id');
    }

    function escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // ==================== 笔记数据管理 ====================

    /**
     * 加载玩家笔记
     */
    function loadNotes() {
        const key = getStorageKey();
        log('INFO', '加载笔记 from:', key);

        try {
            const data = localStorage.getItem(key);
            playerNotes = data ? JSON.parse(data) : [];
            log('INFO', '加载笔记数量:', playerNotes.length);
        } catch (e) {
            log('ERROR', '加载笔记失败:', e);
            playerNotes = [];
        }

        return playerNotes;
    }

    /**
     * 保存玩家笔记
     */
    function saveNotes() {
        const key = getStorageKey();
        log('INFO', '保存笔记 to:', key, '数量:', playerNotes.length);

        try {
            localStorage.setItem(key, JSON.stringify(playerNotes));
            log('INFO', '笔记保存成功');

            // 同步到 WorldbookEngine
            syncToWorldbookEngine();

            return true;
        } catch (e) {
            log('ERROR', '保存笔记失败:', e);
            return false;
        }
    }

    /**
     * 创建新笔记
     */
    function createNote(noteData) {
        const note = {
            id: 'note_' + Date.now() + '_' + Math.floor(Math.random() * 10000),
            name: noteData.name || '未命名词条',
            keyword: noteData.keyword || '',
            content: noteData.content || '',
            priority: noteData.priority || 50,
            insertPosition: noteData.insertPosition || 'after_character',
            group: noteData.group || '',
            enabled: true,
            constant: noteData.constant || false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            isPlayerNote: true
        };

        playerNotes.unshift(note);  // 新笔记放最前面
        saveNotes();
        log('INFO', '创建笔记:', note.name, 'ID:', note.id);

        return note;
    }

    /**
     * 更新笔记
     */
    function updateNote(noteId, updates) {
        const index = playerNotes.findIndex(n => n.id === noteId);
        if (index === -1) {
            log('WARN', '更新失败，笔记不存在:', noteId);
            return null;
        }

        const note = playerNotes[index];
        Object.assign(note, {
            ...updates,
            updatedAt: new Date().toISOString()
        });

        saveNotes();
        log('INFO', '更新笔记:', note.name, 'ID:', note.id);

        return note;
    }

    /**
     * 删除笔记
     */
    function deleteNote(noteId) {
        const index = playerNotes.findIndex(n => n.id === noteId);
        if (index === -1) {
            log('WARN', '删除失败，笔记不存在:', noteId);
            return false;
        }

        const note = playerNotes[index];
        playerNotes.splice(index, 1);
        saveNotes();
        log('INFO', '删除笔记:', note.name, 'ID:', note.id);

        return true;
    }

    /**
     * 切换笔记启用状态
     */
    function toggleNote(noteId) {
        const note = playerNotes.find(n => n.id === noteId);
        if (!note) return null;

        note.enabled = !note.enabled;
        note.updatedAt = new Date().toISOString();
        saveNotes();
        log('INFO', '切换笔记状态:', note.name, '→', note.enabled ? '启用' : '禁用');

        return note;
    }

    // ==================== WorldbookEngine 集成 ====================

    /**
     * 同步玩家笔记到 WorldbookEngine
     * 这是关键：让玩家笔记能够被触发检测
     */
    function syncToWorldbookEngine() {
        log('INFO', '========== 同步笔记到 WorldbookEngine ==========');

        // 1. 查找 WorldbookEngine 实例
        let engine = null;

        if (window.worldbookLibrary?.getEngine) {
            engine = window.worldbookLibrary.getEngine();
            log('INFO', '使用 worldbookLibrary.getEngine()');
        } else if (window.worldbookEngine) {
            engine = window.worldbookEngine;
            log('INFO', '使用全局 worldbookEngine');
        } else {
            log('WARN', '未找到 WorldbookEngine 实例');
            return false;
        }

        // 2. 清除旧的玩家笔记
        engine.userEntries = [];
        log('INFO', '已清除旧的用户条目，当前 userEntries 数量: 0');

        // 3. 添加启用的玩家笔记
        const enabledNotes = playerNotes.filter(n => n.enabled);
        log('INFO', '准备添加', enabledNotes.length, '条玩家笔记');

        for (const note of enabledNotes) {
            const userEntry = normalizeToUserEntry(note);
            engine.userEntries.push(userEntry);
            log('INFO', '  + 添加条目:', userEntry.name, '| 关键词:', userEntry.keys, '| 优先级:', userEntry.priority);
        }

        // 4. 清除引擎缓存
        if (engine._cache) {
            engine._cache.clear();
        }
        log('INFO', '已清除引擎缓存');

        // 5. 输出统计
        log('INFO', '========== 同步完成 ==========');
        log('INFO', 'globalEntries:', engine.globalEntries?.length || 0);
        log('INFO', 'userEntries:', engine.userEntries?.length || 0);
        log('INFO', '总计有效条目:', engine.getAllEntries?.()?.length || 0);

        return true;
    }

    /**
     * 将笔记格式转换为 WorldbookEngine 的 userEntry 格式
     */
    function normalizeToUserEntry(note) {
        return {
            id: note.id,
            name: note.name,
            keys: note.keyword.split(',').map(k => k.trim()).filter(Boolean),  // 逗号分隔多个关键词
            content: note.content,
            priority: note.priority || 50,
            insertPosition: note.insertPosition || 'after_character',
            group: note.group || '',
            constant: note.constant || false,
            enabled: note.enabled !== false,
            isUserEntry: true,
            isPlayerNote: true,
            createdAt: note.createdAt,
            updatedAt: note.updatedAt
        };
    }

    /**
     * 测试触发检测（调试用）
     */
    function testTriggerDetection(testText) {
        log('INFO', '========== 触发检测测试 ==========');
        log('INFO', '测试文本:', testText);

        let engine = null;
        if (window.worldbookLibrary?.getEngine) {
            engine = window.worldbookLibrary.getEngine();
        } else if (window.worldbookEngine) {
            engine = window.worldbookEngine;
        }

        if (!engine) {
            log('ERROR', '未找到 WorldbookEngine');
            return [];
        }

        const triggered = engine.detectTriggers(testText, {});
        log('INFO', '触发数量:', triggered.length);

        for (const entry of triggered) {
            log('INFO', '  → 触发:', entry.name, '| 来源:', entry.source, '| 优先级:', entry.priority);
        }

        return triggered;
    }

    // ==================== UI 控制 ====================

    function open() {
        loadNotes();
        renderPanel();
        const panel = document.getElementById('worldbook-notes-panel');
        if (panel) {
            panel.style.display = 'flex';
            panelVisible = true;
        }
        log('INFO', '面板已打开');
    }

    function close() {
        const panel = document.getElementById('worldbook-notes-panel');
        if (panel) {
            panel.style.display = 'none';
            panelVisible = false;
        }
        log('INFO', '面板已关闭');
    }

    function toggle() {
        if (panelVisible) {
            close();
        } else {
            open();
        }
    }

    // ==================== 渲染 ====================

    function renderPanel() {
        const container = document.getElementById('worldbook-notes-list');
        if (!container) return;

        const saveId = getSaveId();
        if (!saveId || saveId === 'default') {
            container.innerHTML = renderEmptyState('请先创建或加载存档', '💾');
            return;
        }

        if (playerNotes.length === 0) {
            container.innerHTML = renderEmptyState('暂无笔记', '📝');
            return;
        }

        // 渲染笔记列表
        let html = '';
        for (const note of playerNotes) {
            html += renderNoteCard(note);
        }

        container.innerHTML = html;

        // 绑定事件
        bindNoteEvents();
    }

    function renderEmptyState(message, icon) {
        return `
            <div style="text-align: center; padding: 60px 20px; color: rgba(255,255,255,0.4);">
                <div style="font-size: 64px; margin-bottom: 16px;">${icon}</div>
                <div style="font-size: 16px; margin-bottom: 8px;">${message}</div>
                <div style="font-size: 12px;">点击上方「添加笔记」开始创建</div>
            </div>
        `;
    }

    function renderNoteCard(note) {
        const contentPreview = note.content?.substring(0, CONFIG.MAX_PREVIEW_LENGTH) || '';
        const isTruncated = note.content?.length > CONFIG.MAX_PREVIEW_LENGTH;
        const isEnabled = note.enabled !== false;

        const positionLabels = {
            'system': '系统级',
            'before_char': '角色前',
            'after_char': '角色后',
            'user': '用户级'
        };

        return `
            <div class="wb-note-card ${isEnabled ? '' : 'disabled'}" data-note-id="${note.id}" style="
                background: ${isEnabled ? 'rgba(76, 175, 80, 0.08)' : 'rgba(255,255,255,0.03)'};
                border: 1px solid ${isEnabled ? 'rgba(76, 175, 80, 0.3)' : 'rgba(255,255,255,0.06)'};
                border-radius: 12px;
                padding: 16px;
                margin-bottom: 12px;
                transition: all 0.2s;
            ">
                <!-- 头部 -->
                <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 10px;">
                    <div style="flex: 1;">
                        <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px;">
                            <span style="font-size: 15px; font-weight: bold; color: ${isEnabled ? '#4CAF50' : '#888'};">${escapeHtml(note.name)}</span>
                            ${!isEnabled ? '<span style="font-size: 10px; padding: 2px 6px; border-radius: 4px; background: #555; color: #aaa;">已禁用</span>' : ''}
                            ${note.constant ? '<span style="font-size: 10px; padding: 2px 6px; border-radius: 4px; background: rgba(138,109,59,0.3); color: #d4a574;">常驻</span>' : ''}
                        </div>
                        <div style="font-size: 11px; color: rgba(255,255,255,0.4);">
                            关键词: ${escapeHtml(note.keyword) || '(未设置)'} · 优先级: ${note.priority} · 位置: ${positionLabels[note.insertPosition] || note.insertPosition}
                        </div>
                    </div>

                    <!-- 启用开关 -->
                    <label style="position: relative; display: inline-block; width: 44px; height: 24px; flex-shrink: 0;">
                        <input type="checkbox" class="wb-note-toggle" data-note-id="${note.id}" ${isEnabled ? 'checked' : ''}
                            style="opacity: 0; width: 0; height: 0;">
                        <span style="
                            position: absolute; cursor: pointer; top: 0; left: 0; right: 0; bottom: 0;
                            background-color: ${isEnabled ? '#4CAF50' : '#555'};
                            transition: .3s; border-radius: 24px;
                        "></span>
                        <span style="
                            position: absolute; content: ''; height: 18px; width: 18px; left: 3px; bottom: 3px;
                            background-color: white; transition: .3s; border-radius: 50%;
                            transform: ${isEnabled ? 'translateX(20px)' : 'translateX(0)'};
                        "></span>
                    </label>
                </div>

                <!-- 内容预览 -->
                <div style="
                    font-size: 12px; color: rgba(255,255,255,0.7); line-height: 1.5;
                    margin-bottom: 10px; padding: 10px;
                    background: rgba(0,0,0,0.2); border-radius: 8px;
                ">
                    ${escapeHtml(contentPreview)}${isTruncated ? '...' : ''}
                </div>

                ${note.group ? `
                <div style="font-size: 11px; color: rgba(138,109,59,0.8); margin-bottom: 10px;">
                    📁 分组: ${escapeHtml(note.group)}
                </div>
                ` : ''}

                <!-- 操作按钮 -->
                <div style="display: flex; gap: 8px;">
                    <button class="wb-note-test" data-note-id="${note.id}" style="
                        font-size: 11px; padding: 5px 12px;
                        border: 1px solid rgba(33,150,243,0.4); background: rgba(33,150,243,0.1);
                        color: #2196F3; border-radius: 6px; cursor: pointer;
                    ">🔍 测试</button>
                    <button class="wb-note-edit" data-note-id="${note.id}" style="
                        font-size: 11px; padding: 5px 12px;
                        border: 1px solid rgba(76,175,80,0.4); background: rgba(76,175,80,0.1);
                        color: #4CAF50; border-radius: 6px; cursor: pointer;
                    ">✏️ 编辑</button>
                    <button class="wb-note-delete" data-note-id="${note.id}" style="
                        font-size: 11px; padding: 5px 12px;
                        border: 1px solid rgba(244,67,54,0.4); background: rgba(244,67,54,0.1);
                        color: #f44336; border-radius: 6px; cursor: pointer;
                    ">🗑️ 删除</button>
                </div>
            </div>
        `;
    }

    // ==================== 事件绑定 ====================

    function bindNoteEvents() {
        const container = document.getElementById('worldbook-notes-list');
        if (!container) return;

        // 开关切换
        container.querySelectorAll('.wb-note-toggle').forEach(input => {
            input.addEventListener('change', (e) => {
                const noteId = e.target.dataset.noteId;
                toggleNote(noteId);
                renderPanel();
            });
        });

        // 测试按钮
        container.querySelectorAll('.wb-note-test').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const noteId = e.target.dataset.noteId;
                const note = playerNotes.find(n => n.id === noteId);
                if (note) {
                    const testText = prompt('输入测试文本:', note.keyword.split(',')[0] || '');
                    if (testText) {
                        const triggered = testTriggerDetection(testText);
                        if (triggered.length > 0) {
                            alert(`✅ 触发成功！\n\n触发了 ${triggered.length} 个条目:\n${triggered.map(e => '• ' + e.name).join('\n')}`);
                        } else {
                            alert('❌ 未触发任何条目');
                        }
                    }
                }
            });
        });

        // 编辑按钮
        container.querySelectorAll('.wb-note-edit').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const noteId = e.target.dataset.noteId;
                openEditModal(noteId);
            });
        });

        // 删除按钮
        container.querySelectorAll('.wb-note-delete').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const noteId = e.target.dataset.noteId;
                if (confirm('确定要删除这条笔记吗？')) {
                    deleteNote(noteId);
                    renderPanel();
                }
            });
        });
    }

    // ==================== 编辑模态框 ====================

    function openEditModal(noteId) {
        const modal = document.getElementById('wb-note-edit-modal');
        if (!modal) return;

        currentEditingNote = noteId ? playerNotes.find(n => n.id === noteId) : null;

        // 设置标题
        document.getElementById('wb-note-edit-title').textContent = currentEditingNote ? '✏️ 编辑笔记' : '➕ 添加笔记';

        // 填充表单
        document.getElementById('wb-note-title-input').value = currentEditingNote?.name || '';
        document.getElementById('wb-note-keyword-input').value = currentEditingNote?.keyword || '';
        document.getElementById('wb-note-content-input').value = currentEditingNote?.content || '';
        document.getElementById('wb-note-priority-input').value = currentEditingNote?.priority || 50;
        document.getElementById('wb-note-position-select').value = currentEditingNote?.insertPosition || 'after_char';
        document.getElementById('wb-note-group-input').value = currentEditingNote?.group || '';
        document.getElementById('wb-note-constant-checkbox').checked = currentEditingNote?.constant || false;

        modal.style.display = 'flex';
        log('INFO', '编辑模态框已打开:', currentEditingNote ? '编辑模式' : '新增模式');
    }

    function closeEditModal() {
        const modal = document.getElementById('wb-note-edit-modal');
        if (modal) {
            modal.style.display = 'none';
        }
        currentEditingNote = null;
    }

    function saveNoteFromModal() {
        const name = document.getElementById('wb-note-title-input').value.trim();
        const keyword = document.getElementById('wb-note-keyword-input').value.trim();
        const content = document.getElementById('wb-note-content-input').value.trim();
        const priority = parseInt(document.getElementById('wb-note-priority-input').value) || 50;
        const insertPosition = document.getElementById('wb-note-position-select').value;
        const group = document.getElementById('wb-note-group-input').value.trim();
        const constant = document.getElementById('wb-note-constant-checkbox').checked;

        if (!name) {
            alert('请输入词条名称');
            return;
        }

        const noteData = { name, keyword, content, priority, insertPosition, group, constant };

        if (currentEditingNote) {
            updateNote(currentEditingNote.id, noteData);
        } else {
            createNote(noteData);
        }

        closeEditModal();
        renderPanel();
    }

    // ==================== 全局事件绑定（仅执行一次） ====================

    function bindControlEvents() {
        // 面板关闭
        const closeBtn = document.getElementById('close-worldbook-notes');
        if (closeBtn) closeBtn.onclick = close;

        // 添加笔记
        const addBtn = document.getElementById('wb-notes-add');
        if (addBtn) addBtn.onclick = () => openEditModal(null);

        // 恢复所有（暂时禁用，因为玩家笔记不需要恢复默认）
        const resetAllBtn = document.getElementById('wb-notes-reset-all');
        if (resetAllBtn) {
            resetAllBtn.style.display = 'none';  // 隐藏此按钮
        }

        // 编辑模态框
        document.getElementById('close-wb-note-edit')?.addEventListener('click', closeEditModal);
        document.getElementById('wb-note-edit-cancel')?.addEventListener('click', closeEditModal);
        document.getElementById('wb-note-edit-save')?.addEventListener('click', saveNoteFromModal);

        // ESC 关闭模态框
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                closeEditModal();
            }
        });
    }

    // ==================== 导出 API ====================

    window.WorldbookNotes = {
        version: '3.0.0',

        // 核心功能
        open,
        close,
        toggle,

        // 笔记管理
        getNotes: () => [...playerNotes],
        getNote: (id) => playerNotes.find(n => n.id === id),
        createNote,
        updateNote,
        deleteNote,
        toggleNote,

        // WorldbookEngine 集成
        syncToEngine: syncToWorldbookEngine,
        testTrigger: testTriggerDetection,

        // 调试
        debug: {
            getEngine: () => window.worldbookLibrary?.getEngine() || window.worldbookEngine,
            getUserEntries: () => (window.worldbookLibrary?.getEngine() || window.worldbookEngine)?.userEntries || [],
            getAllEntries: () => (window.worldbookLibrary?.getEngine() || window.worldbookEngine)?.getAllEntries?.() || [],
            detect: testTriggerDetection,
            logConfig: () => log('INFO', 'CONFIG:', CONFIG),
            logStats: () => {
                const engine = window.worldbookLibrary?.getEngine() || window.worldbookEngine;
                if (engine) {
                    log('INFO', 'globalEntries:', engine.globalEntries?.length);
                    log('INFO', 'userEntries:', engine.userEntries?.length);
                    log('INFO', '总计:', engine.getAllEntries?.()?.length);
                }
            }
        }
    };

    // 向后兼容别名
    window.WorldbookNotesPanel = window.WorldbookNotes;

    // ==================== 初始化 ====================

    function init() {
        console.log('[WorldbookNotes] v3.0.0 开始初始化...');
        console.log('[WorldbookNotes] 查找 DOM 元素...');
        console.log('  - close-worldbook-notes:', !!document.getElementById('close-worldbook-notes'));
        console.log('  - wb-notes-add:', !!document.getElementById('wb-notes-add'));
        console.log('  - wb-note-edit-modal:', !!document.getElementById('wb-note-edit-modal'));
        console.log('  - worldbook-notes-panel:', !!document.getElementById('worldbook-notes-panel'));

        bindControlEvents();
        console.log('[WorldbookNotes] 初始化完成');

        // 监听存档切换，刷新笔记
        window.addEventListener('saveStateRestored', () => {
            log('INFO', '存档切换，刷新笔记...');
            loadNotes();
            syncToWorldbookEngine();
            if (panelVisible) renderPanel();
        });

        // 监听 worldbookOverridesChanged 事件
        window.addEventListener('worldbookOverridesChanged', () => {
            log('INFO', 'worldbookOverridesChanged，重新同步...');
            syncToWorldbookEngine();
        });

        log('INFO', '初始化完成');
    }

    init();

})();
