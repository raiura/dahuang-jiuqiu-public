/**
 * 世界引导页面 - 章节管理模块
 * 处理章节选择、存档创建和游戏启动
 * 
 * 更新：使用 GuideAPIClient 代替直接 fetch
 */

// 章节管理器（v2.0：使用 chapterTemplates.js 的 ChapterDB）
const GuideChapter = {
    /**
     * 显示章节选择弹窗
     */
    showSelect() {
        this.renderList();
        const modal = document.getElementById('chapter-select-modal');
        if (modal) modal.style.display = 'flex';
    },

    /**
     * 渲染章节列表
     */
    renderList() {
        const container = document.getElementById('chapter-list-container');
        if (!container) return;

        // v2.0: 使用 chapterTemplates.js 的 ChapterDB
        const chapters = window.ChapterDB?.getAll() || [];
        
        container.innerHTML = chapters.map((ch, index) => `
            <div style="display: flex; align-items: center; gap: 15px; padding: 15px; background: rgba(255,255,255,0.05); border: 1px solid rgba(138, 109, 59, 0.3); border-radius: 12px; cursor: pointer; transition: all 0.3s;" 
                 onclick="GuideChapter.startNewGame('${ch.id}')"
                 onmouseenter="this.style.background='rgba(138, 109, 59, 0.2)'"
                 onmouseout="this.style.background='rgba(255,255,255,0.05)'">
                <div style="width: 50px; height: 50px; background: linear-gradient(135deg, #8a6d3b, #d4a574); border-radius: 10px; display: flex; align-items: center; justify-content: center; font-size: 24px; font-weight: bold; color: #fff;">
                    ${index + 1}
                </div>
                <div style="flex: 1;">
                    <div style="color: #fff; font-size: 16px; font-weight: bold; margin-bottom: 4px;">${ch.name}</div>
                    <div style="color: #888; font-size: 13px; line-height: 1.4;">${ch.description || ''}</div>
                </div>
                <span style="color: #666; font-size: 20px;">›</span>
            </div>
        `).join('');
    },

    /**
     * 从指定章节开始新游戏
     */
    async startNewGame(chapterId) {
        // 先检查存档数量限制（最多8个）
        const slots = await window.GuideAPIClient.getAllSlots();
        if (slots.length >= 8) {
            window.GuideUI?.showNotification('存档数量已达上限（8个），请先删除旧存档', 'warning');
            // 打开存档管理弹窗让用户删除
            document.getElementById('save-list-modal').style.display = 'flex';
            this.loadSaveList();
            return;
        }

        // ★TD-20261228-UC-ISO-P0：章节开档先拉本账号玩家自定义角色列表供显式选角（不再让后端偷塞全局 isActive 角色）
        let ucOptions = [];
        try {
            const ucRes = await window.API.get('/user-characters');
            if (ucRes && ucRes.success && Array.isArray(ucRes.data)) ucOptions = ucRes.data.filter(c => c && c._id);
        } catch (e) {
            console.warn('[GuideChapter] 加载玩家自定义角色失败:', e);
        }
        const charOptionsHtml = ucOptions.length
            ? ucOptions.map(c => `<option value="${String(c._id).replace(/"/g, '')}">${String(c.name || '未命名').replace(/</g, '＜').replace(/>/g, '＞')}${c.title ? '（' + String(c.title).replace(/</g, '＜').replace(/>/g, '＞') + '）' : ''}</option>`).join('')
            : '<option value="">（暂无玩家自定义角色，请先在自定义角色页创建）</option>';

        // 创建存档名称与扮演角色输入弹窗
        const modal = window.GuideUI?.createModal({
            title: '新建存档',
            content: `
                <p style="color: #ccc; margin-bottom: 12px;">选择扮演的玩家自定义角色:</p>
                <select id="save-character-select" style="
                    width: 100%;
                    padding: 10px;
                    border: 1px solid rgba(138, 109, 59, 0.3);
                    border-radius: 8px;
                    background: #22283e;
                    color: #fff;
                    font-size: 15px;
                    margin-bottom: 18px;
                ">${charOptionsHtml}</select>
                <p style="color: #ccc; margin-bottom: 12px;">给这个存档起个名字（可选）:</p>
                <input type="text" id="save-name-input" value="新存档" style="
                    width: 100%;
                    padding: 10px;
                    border: 1px solid rgba(138, 109, 59, 0.3);
                    border-radius: 8px;
                    background: rgba(255,255,255,0.1);
                    color: #fff;
                    font-size: 16px;
                    margin-bottom: 20px;
                ">
            `,
            onConfirm: async () => {
                const nameInput = document.getElementById('save-name-input');
                const name = nameInput?.value || '新存档';
                const charSelect = document.getElementById('save-character-select');
                const characterId = charSelect && charSelect.value ? String(charSelect.value) : '';
                if (!characterId) {
                    window.GuideUI?.showNotification('请先选择要扮演的玩家自定义角色（未创建角色请先到自定义角色页创建）', 'warning');
                    return;
                }

                try {
                    // 使用后端API创建存档（显式携带选定的玩家角色 characterId）
                    const save = await window.GuideAPIClient.createSlot(name, chapterId, characterId);
                    
                    // 关闭弹窗
                    const chapterModal = document.getElementById('chapter-select-modal');
                    if (chapterModal) chapterModal.style.display = 'none';
                    
                    // 提取存档信息并缓存到 localStorage（供游戏页面显示）
                    const saveId = save.data?._id || save.data?.id || save.id;
                    const saveName = save.data?.name || name;
                    localStorage.setItem('galgame_current_save_id', saveId);
                    localStorage.setItem('galgame_current_save', JSON.stringify(save.data || { name: saveName, _id: saveId }));
                    console.log('[GuideChapter] 新存档已缓存:', saveName, saveId);
                    
                    // 跳转到游戏
                    const world = window.GuideAPIClient?.getCurrentWorld() || 'dahuang';
                    // ★TD-20261211-FRONTEND-B1 批1·D1 甲案（雷 2026-12-11 定音）：出口改指现行主窗口
                    //   （旧 galgame_framework.html 页首自带「已废弃」横幅，且与主窗口不共享对话/存档/CG 三栈）。
                    //   ★两个 id 显式带上：saveId 直取新档，gameId 取世界 slug（主窗口 state-bridge.js:49-55 只认这两个键）。
                    window.location.href = `main-window.html?saveId=${saveId}&gameId=${world}`;
                } catch (error) {
                    window.GuideUI?.showNotification('创建存档失败: ' + error.message, 'error');
                }
            },
            onCancel: () => {}
        });

        if (modal) document.body.appendChild(modal);
    },

    /**
     * 加载章节存档列表（使用后端API）
     */
    async loadSaveList() {
        try {
            const slots = await window.GuideAPIClient.getAllSlots();
            this.renderSaveList(slots);
        } catch (e) {
            console.error('[GuideChapter] loadSaveList failed:', e);
            this.renderSaveList([]);
        }
    },

    /**
     * 渲染存档列表
     */
    renderSaveList(slots) {
        const container = document.getElementById('save-list-container');
        if (!container) return;

        if (!slots || slots.length === 0) {
            container.innerHTML = `
                <div style="text-align: center; padding: 60px 40px; color: #888;">
                    <div style="font-size: 48px; margin-bottom: 16px;">📂</div>
                    <div style="font-size: 16px; margin-bottom: 8px;">还没有存档</div>
                    <div style="font-size: 14px; margin-bottom: 20px;">点击「➕ 新游戏」创建第一个存档</div>
                    <button onclick="document.getElementById('save-list-modal').style.display='none'; GuideChapter.showSelect();" 
                            style="background: #8a6d3b; color: #fff; border: none; padding: 10px 24px; border-radius: 8px; cursor: pointer; font-size: 14px;">
                        ➕ 开始新游戏
                    </button>
                </div>
            `;
            return;
        }

        container.innerHTML = slots.map(slot => {
            const chapter = window.ChapterDB?.get(slot.data?.startChapter);
            const lastPlayed = slot.lastPlayed || slot.updatedAt || slot.createdAt;
            const date = new Date(lastPlayed).toLocaleDateString('zh-CN');
            const time = new Date(lastPlayed).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
            const slotId = slot._id || slot.id;
            
            return `
                <div style="display: flex; align-items: center; gap: 15px; padding: 15px; background: rgba(255,255,255,0.05); border: 1px solid rgba(138, 109, 59, 0.3); border-radius: 12px; transition: all 0.3s;">
                    <div style="width: 60px; height: 60px; background: linear-gradient(135deg, #8a6d3b, #d4a574); border-radius: 12px; display: flex; align-items: center; justify-content: center; font-size: 28px;">
                        📁
                    </div>
                    <div style="flex: 1; cursor: pointer;" onclick="GuideChapter.loadSave('${slotId}')">
                        <div style="color: #fff; font-size: 16px; font-weight: bold; margin-bottom: 4px;">${slot.name}</div>
                        <div style="color: #888; font-size: 13px; line-height: 1.4;">
                            始于: ${chapter?.name || '未知章节'} · ${date} ${time}
                        </div>
                    </div>
                    <div style="display: flex; gap: 8px;">
                        <button onclick="event.stopPropagation(); GuideChapter.editSave('${slotId}')" 
                                style="background: rgba(76, 175, 80, 0.2); border: 1px solid #4CAF50; color: #4CAF50; padding: 6px 12px; border-radius: 6px; cursor: pointer; font-size: 12px;" title="编辑经历">
                            ✏️ 编辑
                        </button>
                        <button onclick="event.stopPropagation(); GuideChapter.copySave('${slotId}')" 
                                style="background: rgba(138, 109, 59, 0.2); border: 1px solid #8a6d3b; color: #8a6d3b; padding: 6px 12px; border-radius: 6px; cursor: pointer; font-size: 12px;" title="复制存档">
                            📋 复制
                        </button>
                        <button onclick="event.stopPropagation(); GuideChapter.deleteSave('${slotId}')" 
                                style="background: rgba(255, 107, 107, 0.2); border: 1px solid #ff6b6b; color: #ff6b6b; padding: 6px 12px; border-radius: 6px; cursor: pointer; font-size: 12px;" title="删除存档">
                            🗑️
                        </button>
                        <span style="color: #666; font-size: 20px; cursor: pointer;" onclick="GuideChapter.loadSave('${slotId}')">▶️</span>
                    </div>
                </div>
            `;
        }).join('');
    },

    /**
     * 加载章节存档
     */
    async loadSave(slotId) {
        try {
            await window.GuideAPIClient.loadSlot(slotId);
            const world = window.GuideAPIClient?.getCurrentWorld() || 'dahuang';
            // ★TD-20261211-FRONTEND-B1 批1·D1 甲案（雷 2026-12-11 定音）：同 97 行，出口改指现行主窗口。
            window.location.href = `main-window.html?saveId=${slotId}&gameId=${world}`;
        } catch (e) {
            window.GuideUI?.showNotification('加载存档失败: ' + e.message, 'error');
        }
    },

    /**
     * 编辑存档（跳转到经历编辑器）
     */
    editSave(slotId) {
        window.location.href = `experience-editor.html?save=${slotId}`;
    },

    /**
     * 复制章节存档
     */
    async copySave(slotId) {
        const name = prompt('复制后的存档名称:', '副本');
        if (name === null) return;

        try {
            await window.GuideAPIClient.copySlot(slotId, name);
            await this.loadSaveList();
            window.GuideUI?.showNotification('存档已复制', 'success');
        } catch (e) {
            window.GuideUI?.showNotification('复制失败: ' + e.message, 'error');
        }
    },

    /**
     * 删除章节存档
     */
    async deleteSave(slotId) {
        if (!confirm('确定要删除这个存档吗？此操作不可恢复。')) return;

        try {
            await window.GuideAPIClient.deleteSlot(slotId);
            await this.loadSaveList();
            window.GuideUI?.showNotification('存档已删除', 'info');
        } catch (e) {
            window.GuideUI?.showNotification('删除失败: ' + e.message, 'error');
        }
    },

    /**
     * 继续游戏（使用章节存档系统）
     */
    async continueStory() {
        try {
            const slots = await window.GuideAPIClient.getAllSlots();

            if (slots.length === 0) {
                // 没有存档，显示章节选择
                this.showSelect();
            } else {
                // 加载最新的存档
                const latest = slots[0];
                await this.loadSave(latest._id || latest.id);
            }
        } catch (e) {
            console.error('[GuideChapter] continueStory failed:', e);
            this.showSelect();
        }
    }
};

// 导出到全局
window.GuideChapter = GuideChapter;
