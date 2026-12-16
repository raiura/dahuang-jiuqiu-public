/**
 * Character Editor Lorebook Module
 * 管理示例对话与世界书条目。
 */
(function(global) {
    'use strict';

    let currentExampleDialogues = [];
    let currentLorebookEntries = [];

    function getState() {
        return global.CharacterEditorState || {};
    }

    function syncToState() {
        const state = getState();
        if (state.currentExampleDialogues !== undefined) {
            state.currentExampleDialogues = currentExampleDialogues;
            state.currentLorebookEntries = currentLorebookEntries;
        }
    }

    function init() {
        reset();
    }

    function reset() {
        currentExampleDialogues = [];
        currentLorebookEntries = [];
        syncToState();
    }

    function loadFromCharacter(char) {
        if (!char) return;
        if (char.examples && char.examples.dialogues) {
            currentExampleDialogues = JSON.parse(JSON.stringify(char.examples.dialogues));
        } else {
            currentExampleDialogues = [];
        }
        if (char.lorebook) {
            currentLorebookEntries = JSON.parse(JSON.stringify(char.lorebook.entries || []));
        } else {
            currentLorebookEntries = [];
        }
        syncToState();
    }

    function render() {
        renderExampleDialogues();
        renderLorebookEntries();
        updateLinkModeDisplay();
    }

    function getData() {
        return {
            exampleDialogues: currentExampleDialogues,
            lorebookEntries: currentLorebookEntries
        };
    }

    // ========== 示例对话管理 ==========
    function addExampleDialogue(userText, charText, annotation) {
        currentExampleDialogues.push({
            user: userText || '',
            character: charText || '',
            annotation: annotation || ''
        });
        syncToState();
        renderExampleDialogues();
    }

    function removeExampleDialogue(index) {
        currentExampleDialogues.splice(index, 1);
        syncToState();
        renderExampleDialogues();
    }

    function updateExampleDialogue(index, field, value) {
        if (currentExampleDialogues[index]) {
            currentExampleDialogues[index][field] = value;
            syncToState();
        }
    }

    function renderExampleDialogues() {
        const container = document.getElementById('exampleDialoguesList');
        if (!container) return;

        if (currentExampleDialogues.length === 0) {
            container.innerHTML = `
                <div class="empty-state" style="padding: 24px;">
                    <div class="empty-icon">💬</div>
                    <p>暂无示例对话</p>
                    <p style="font-size: 13px; margin-top: 8px;">添加示例帮助AI学习角色说话方式</p>
                </div>
            `;
            return;
        }

        container.innerHTML = currentExampleDialogues.map((dialogue, index) => `
            <div style="background: var(--bg-secondary); border: 1px solid var(--border); border-radius: 8px; padding: 12px;" data-example-index="${index}">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                    <span style="font-size: 12px; color: var(--primary-light);">示例 #${index + 1}</span>
                    <button type="button" class="btn btn-sm btn-danger" data-char-action="removeExampleDialogue" data-example-index="${index}">删除</button>
                </div>
                <div class="form-group" style="margin-bottom: 8px;">
                    <label style="font-size: 12px; color: var(--text-secondary);">用户</label>
                    <input type="text" class="form-input" value="${escapeHtml(dialogue.user)}"
                        data-example-input="true" data-example-index="${index}" data-example-field="user" placeholder="用户说的话...">
                </div>
                <div class="form-group" style="margin-bottom: 8px;">
                    <label style="font-size: 12px; color: var(--text-secondary);">角色</label>
                    <input type="text" class="form-input" value="${escapeHtml(dialogue.character)}"
                        data-example-input="true" data-example-index="${index}" data-example-field="character" placeholder="角色的回应...">
                </div>
                <div class="form-group" style="margin-bottom: 0;">
                    <label style="font-size: 12px; color: var(--text-secondary);">标注（可选）</label>
                    <input type="text" class="form-input" value="${escapeHtml(dialogue.annotation)}"
                        data-example-input="true" data-example-index="${index}" data-example-field="annotation" placeholder="这段对话的教学要点...">
                </div>
            </div>
        `).join('');
    }

    // ========== 世界书条目管理 ==========
    function addLorebookEntry(name, keys, content) {
        currentLorebookEntries.push({
            name: name || `条目${currentLorebookEntries.length + 1}`,
            keys: keys ? keys.split(',').map(k => k.trim()).filter(Boolean) : [],
            content: content || '',
            priority: 100,
            enabled: true
        });
        syncToState();
        renderLorebookEntries();
    }

    function removeLorebookEntry(index) {
        currentLorebookEntries.splice(index, 1);
        syncToState();
        renderLorebookEntries();
    }

    function updateLorebookEntry(index, field, value) {
        if (!currentLorebookEntries[index]) return;
        if (field === 'keys') {
            value = value.split(',').map(k => k.trim()).filter(Boolean);
        }
        currentLorebookEntries[index][field] = value;
        syncToState();
    }

    function renderLorebookEntries() {
        const container = document.getElementById('charLorebookList');
        if (!container) return;

        if (currentLorebookEntries.length === 0) {
            container.innerHTML = `
                <div class="empty-state" style="padding: 24px;">
                    <div class="empty-icon">📚</div>
                    <p>暂无专属知识</p>
                    <p style="font-size: 13px; margin-top: 8px;">添加只有该角色知道的信息</p>
                </div>
            `;
            return;
        }

        container.innerHTML = currentLorebookEntries.map((entry, index) => `
            <div style="background: var(--bg-secondary); border: 1px solid var(--border); border-radius: 8px; padding: 12px;" data-lore-index="${index}">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                    <input type="text" class="form-input" value="${escapeHtml(entry.name)}"
                        data-lore-input="true" data-lore-index="${index}" data-lore-field="name"
                        placeholder="条目名称" style="flex: 1; margin-right: 8px;">
                    <button type="button" class="btn btn-sm btn-danger" data-char-action="removeLorebookEntry" data-lore-index="${index}">删除</button>
                </div>
                <div class="form-group" style="margin-bottom: 8px;">
                    <label style="font-size: 12px; color: var(--text-secondary);">触发关键词（逗号分隔）</label>
                    <input type="text" class="form-input" value="${escapeHtml(entry.keys.join(', '))}"
                        data-lore-input="true" data-lore-index="${index}" data-lore-field="keys" placeholder="关键词1, 关键词2...">
                </div>
                <div class="form-group" style="margin-bottom: 8px;">
                    <textarea class="form-textarea" rows="2"
                        data-lore-input="true" data-lore-index="${index}" data-lore-field="content" placeholder="知识内容...">${escapeHtml(entry.content)}</textarea>
                </div>
                <div style="display: flex; gap: 12px; align-items: center;">
                    <label style="font-size: 12px; display: flex; align-items: center; gap: 4px;">
                        <input type="checkbox" ${entry.enabled ? 'checked' : ''}
                            data-lore-input="true" data-lore-index="${index}" data-lore-field="enabled">
                        启用
                    </label>
                    <label style="font-size: 12px; display: flex; align-items: center; gap: 4px;">
                        优先级: <input type="number" value="${entry.priority}" min="0" max="1000"
                            data-lore-input="true" data-lore-index="${index}" data-lore-field="priority" style="width: 60px;">
                    </label>
                </div>
            </div>
        `).join('');
    }

    // ========== 世界书关联模式 ==========
    function updateLinkModeDisplay() {
        const mode = document.getElementById('charLinkMode')?.value || 'MANUAL';
        const hints = {
            MANUAL: '手动模式：完全由你控制关联哪些世界书条目',
            SUGGESTED: '建议模式：系统会分析并推荐相关条目，你需要确认后才关联',
            AUTO: '自动模式：系统自动关联匹配度>0.6的条目',
            DISABLED: '禁用模式：不关联任何世界书条目'
        };
        const hintEl = document.getElementById('linkModeHint');
        if (hintEl) hintEl.textContent = hints[mode] || hints.MANUAL;
    }

    const CharacterEditorLorebook = {
        init: init,
        reset: reset,
        loadFromCharacter: loadFromCharacter,
        render: render,
        getData: getData,
        addExampleDialogue: addExampleDialogue,
        removeExampleDialogue: removeExampleDialogue,
        updateExampleDialogue: updateExampleDialogue,
        renderExampleDialogues: renderExampleDialogues,
        addLorebookEntry: addLorebookEntry,
        removeLorebookEntry: removeLorebookEntry,
        updateLorebookEntry: updateLorebookEntry,
        renderLorebookEntries: renderLorebookEntries,
        updateLinkModeDisplay: updateLinkModeDisplay
    };

    global.CharacterEditorLorebook = CharacterEditorLorebook;
})(typeof window !== 'undefined' ? window : this);
