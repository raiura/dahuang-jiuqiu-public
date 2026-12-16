/**
 * 游戏世界书集成模块
 * 整合世界书系统到游戏对话流程
 */

// 世界书管理器实例
let worldbookManager = null;
let worldbookLibrary = null;

// 初始化世界书系统
async function initWorldbookSystem() {
    console.log('[Worldbook] 初始化世界书系统...');
    
    try {
        const gameId = currentWorld?._id || currentWorld?.id;
        if (!gameId) {
            console.warn('[Worldbook] 未找到游戏ID，跳过世界书初始化');
            return;
        }
        
        // 创建世界书管理器（旧系统，向后兼容）
        if (typeof WorldbookManager !== 'undefined') {
            worldbookManager = new WorldbookManager({ gameId });
            await worldbookManager.loadGlobalWorldbook();
            
            // 如果有当前存档，设置存档
            const currentSaveId = localStorage.getItem(`galgame_current_save_${gameId}`);
            if (currentSaveId) {
                worldbookManager.setCurrentSave(currentSaveId);
            }
            
            const stats = worldbookManager.getStats();
            console.log('[Worldbook] 旧系统初始化完成:', stats);
        }
        
        // 初始化新世界书图书馆 2.0
        if (typeof WorldbookLibrary !== 'undefined') {
            worldbookLibrary = new WorldbookLibrary({ gameId });
            const activeBooks = worldbookLibrary.getActiveBooks();
            console.log('=== 世界书激活状态 ===');
            console.log('[WorldbookLibrary] 已初始化，激活书本数:', activeBooks.length);
            console.log('[WorldbookLibrary] 激活的书本:', activeBooks);
            console.log('========================');
        }
        
    } catch (error) {
        console.error('[Worldbook] 初始化失败:', error);
    }
}

/**
 * 应用存档级世界书覆盖设置
 * @param {Array} entries - 原始触发的词条列表
 * @returns {Array} 应用覆盖后的词条列表
 */
function applyWorldbookOverrides(entries) {
    const saveId = localStorage.getItem('galgame_current_save_id');
    if (!saveId) return entries;

    let overrides = {};
    try {
        const key = `galgame_save_${saveId}_worldbooks`;
        const data = localStorage.getItem(key);
        if (data) overrides = JSON.parse(data);
    } catch (e) {
        console.warn('[Worldbook] 读取覆盖设置失败:', e);
        return entries;
    }

    if (Object.keys(overrides).length === 0) return entries;

    return entries.map(entry => {
        const entryId = entry.id || entry._id;
        const ov = overrides[entryId];
        if (!ov) return entry;

        // 强制禁用
        if (ov.state === 'force_disabled') {
            return null;
        }

        // 强制启用或自定义内容
        if (ov.state === 'force_enabled' || ov.customContent) {
            return {
                ...entry,
                content: ov.customContent || entry.content,
                _overrideNote: ov.note,
                _isOverridden: true
            };
        }

        return entry;
    }).filter(e => e !== null);
}

// 检测世界书触发（v2.0：支持 worldbookOverrides）
function detectWorldbookTriggers(userMessage, context) {
    let worldbookEntries = [];

    console.log('=== 世界书触发检测 ===');
    console.log('用户消息:', userMessage);
    console.log('上下文:', context);

    // 优先使用新的世界书库系统
    if (worldbookLibrary) {
        try {
            worldbookEntries = worldbookLibrary.detectTriggers(userMessage, context);
            console.log('[WorldbookLibrary] 触发的条目:', worldbookEntries.length);
            console.log('[WorldbookLibrary] 触发的条目详情:', worldbookEntries);
        } catch (e) {
            console.error('[WorldbookLibrary] 检测失败:', e);
        }
    }
    // 向后兼容：使用旧系统
    else if (worldbookManager) {
        try {
            worldbookEntries = worldbookManager.detectTriggers(userMessage, context);
            console.log('[Worldbook] 触发的条目:', worldbookEntries.length);
            console.log('[Worldbook] 触发的条目详情:', worldbookEntries);
        } catch (e) {
            console.error('[Worldbook] 检测失败:', e);
        }
    }

    // v2.0：应用存档级覆盖设置
    const originalCount = worldbookEntries.length;
    worldbookEntries = applyWorldbookOverrides(worldbookEntries);
    if (worldbookEntries.length !== originalCount) {
        console.log('[Worldbook] 应用覆盖后条目数:', worldbookEntries.length, '(原:', originalCount, ')');
    }

    console.log('========================');
    return worldbookEntries;
}

// 收集用户个人设置的世界书条目
function collectUserWorldbookEntries(userMessage) {
    const userSettings = getUserSettings ? getUserSettings() : {};
    
    if (userSettings.worldbook?.entries) {
        return userSettings.worldbook.entries
            .filter(e => userMessage.includes(e.keyword))
            .map(e => `[${e.keyword}] ${e.content}`)
            .join('\n');
    }
    return '';
}

// 导出到全局
if (typeof window !== 'undefined') {
    window.initWorldbookSystem = initWorldbookSystem;
    window.detectWorldbookTriggers = detectWorldbookTriggers;
    window.collectUserWorldbookEntries = collectUserWorldbookEntries;
}
