/**
 * Settings Prompt Module（SETTINGS-P2-2026-0722 Phase4 · 方案A 重做）
 * 提示词设置页三卡的读写链路：
 *   世界口吻 → UserAIConfig.modules.dialogue.systemPrompt
 *   输出要求补充 → UserAIConfig.modules.dialogue.outputAppendix
 * 保存走现有 PUT /api/user/settings/ai-config 链路（仅传 modules 字段，部分更新不覆盖其他配置）。
 *
 * V1 死配置已出清：角色定义/性格标签/性格描述/外貌/说话风格/背景故事/快速插入标签、
 * V1 游戏级提示词配置（currentGame.config 承载 + per-game localStorage 读写）、
 * 记忆总结提示词编辑器（V1 模板本地读写随页面重做一并移除，游戏侧读取方各自带默认值兜底）。
 */

/**
 * 从后端 GET /api/user/settings 读取当前 modules（脱敏安全，仅取 modules 字段）。
 * 未登录或请求失败返回 null，调用方回退 localStorage。
 */
async function _fetchBackendModules() {
    try {
        if (!window.API || typeof window.API.get !== 'function') return null;
        const res = await window.API.get('/user/settings');
        const modules = res?.data?.aiConfig?.modules;
        return (modules && typeof modules === 'object') ? modules : null;
    } catch (e) {
        console.warn('[Settings] 读取后端 modules 失败:', e);
        return null;
    }
}

/**
 * 从 localStorage 标准格式 v2.0 读取 modules.dialogue 兜底。
 */
function _readLocalDialogueConfig() {
    try {
        if (!window.AIConfigStandard) return null;
        const std = window.AIConfigStandard.loadFromStorage();
        const dialogue = std?.modules?.dialogue;
        if (!dialogue) return null;
        return {
            systemPrompt: typeof dialogue.systemPrompt === 'string' ? dialogue.systemPrompt : '',
            outputAppendix: typeof dialogue.outputAppendix === 'string' ? dialogue.outputAppendix : ''
        };
    } catch (e) {
        return null;
    }
}

// 加载提示词配置（用户级配置，不依赖 gameId）
async function loadPromptConfig() {
    if (!promptEditor) return;

    // 优先后端（权威数据源）
    const modules = await _fetchBackendModules();
    if (modules?.dialogue) {
        promptEditor.loadData({
            systemPrompt: typeof modules.dialogue.systemPrompt === 'string' ? modules.dialogue.systemPrompt : '',
            outputAppendix: typeof modules.dialogue.outputAppendix === 'string' ? modules.dialogue.outputAppendix : ''
        });
        console.log('[Settings] Loaded prompt config from backend modules.dialogue');
        return;
    }

    // 回退 localStorage 标准格式
    const local = _readLocalDialogueConfig();
    if (local) {
        promptEditor.loadData(local);
        console.log('[Settings] Loaded prompt config from localStorage (AIConfigStandard)');
    }
}

async function savePrompts() {
    if (!promptEditor) {
        showToast('提示词编辑器未初始化', 'error');
        return;
    }

    const config = promptEditor.getConfig();

    try {
        // 1. 读后端当前 modules，仅改 dialogue 两个子键，其余模块/子键原样保留
        const current = await _fetchBackendModules();
        const modules = current && typeof current === 'object' ? current : {};
        modules.dialogue = {
            ...(modules.dialogue || {}),
            enabled: modules.dialogue?.enabled !== undefined ? modules.dialogue.enabled : true,
            systemPrompt: config.systemPrompt,
            outputAppendix: config.outputAppendix
        };

        // 2. 后端保存（仅传 modules 字段，PUT /api/user/settings/ai-config 为字段级部分更新）
        let backendOk = false;
        if (window.userSettingsService?.saveAIConfig) {
            const result = await window.userSettingsService.saveAIConfig({ modules });
            backendOk = result !== null;
        }

        // 3. 同步 localStorage 标准格式（ai-config-editor 同源读取 modules.dialogue.systemPrompt）
        if (window.AIConfigStandard) {
            const std = window.AIConfigStandard.loadFromStorage()
                || window.AIConfigStandard.normalize({});
            std.modules.dialogue.systemPrompt = config.systemPrompt;
            std.modules.dialogue.outputAppendix = config.outputAppendix;
            window.AIConfigStandard.saveToStorage(std);
        }

        // 4. 通知其他页面
        if (window.DataSync) {
            window.DataSync.notify('ai_settings', { action: 'save' });
        }

        if (backendOk) {
            showToast('提示词已保存', 'success');
        } else {
            showToast('提示词已保存到本地（后端同步失败或未登录）', 'warning');
        }
    } catch (e) {
        console.error('[Settings] 保存提示词失败:', e);
        showToast('提示词保存失败: ' + (e.message || '未知错误'), 'error');
    }
}

function resetPrompts() {
    if (!confirm('确定要重置提示词吗？这将清空世界口吻与输出要求补充（恢复系统默认）。')) return;

    if (promptEditor) {
        promptEditor.loadData(promptEditor.getDefaultConfig());
    }
    showToast('提示词已重置为默认，点击「保存」后生效');
}

/**
 * 导出提示词配置
 */
function exportPromptConfig() {
    if (!promptEditor) {
        showToast('提示词编辑器未初始化', 'error');
        return;
    }

    promptEditor.exportConfig();
}

/**
 * 导入提示词配置
 */
function importPromptConfig() {
    if (!promptEditor) {
        showToast('提示词编辑器未初始化', 'error');
        return;
    }

    promptEditor.showImportDialog();
}

// ==================== 提示词操作按钮绑定 ====================
function bindPromptActionButtons() {
    if (typeof document === 'undefined') return;

    const bind = function (selector, handler) {
        const el = document.querySelector(selector);
        if (el) el.addEventListener('click', handler);
    };

    bind('[data-action="exportPromptConfig"]', exportPromptConfig);
    bind('[data-action="importPromptConfig"]', importPromptConfig);
    bind('[data-action="resetPrompts"]', resetPrompts);
    bind('[data-action="savePrompts"]', savePrompts);
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindPromptActionButtons);
    } else {
        bindPromptActionButtons();
    }
}

// ==================== 导出到全局 ====================
if (typeof window !== 'undefined') {
    window.resetPrompts = resetPrompts;
    window.savePrompts = savePrompts;
    window.exportPromptConfig = exportPromptConfig;
    window.importPromptConfig = importPromptConfig;
    window.loadPromptConfig = loadPromptConfig;
}
