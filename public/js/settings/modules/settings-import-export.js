/**
 * Settings Import/Export Module
 * 负责游戏数据的导入导出功能
 */

// ==================== 导入/导出游戏数据 ====================

/**
 * 导出游戏数据
 * 导出游戏的基本信息、角色数据等
 */
async function exportGameData() {
    // ★G-4b：opening 需进导出（雷 2026-11-13 定音）；从 edit 接口取当前真库/模板注入值
    let opening = null;
    try {
        if (gameId) {
            const ed = await window.API.get(`/games/${gameId}/edit`);
            opening = ed && ed.data && ed.data.game && ed.data.game.config && ed.data.game.config.opening;
        }
    } catch (e) {
        console.warn('[Settings] 导出读取 opening 失败（不影响基础导出）:', e && e.message);
    }
    const data = {
        basic: {
            title: document.getElementById('gameTitle').value,
            subtitle: document.getElementById('gameSubtitle').value,
            description: document.getElementById('gameDescription').value,
            // ★G-4b：导入会回填 worldSetting，导出原先缺字段（不对称）⇒ 补上
            worldSetting: document.getElementById('gameWorldSetting').value
        },
        characters: characters,
        // ★G-4b：开场编排随导出（无则 null，导入侧判空跳过）
        opening: opening || null,
        exportTime: new Date().toISOString()
    };
    
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `game-export-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('数据已导出');
}

/**
 * 导入游戏数据
 * 从JSON文件导入游戏基本配置和角色数据
 */
async function importGameData() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        
        try {
            const text = await file.text();
            const data = JSON.parse(text);
            
            // 导入游戏基本配置
            if (data.basic && gameId) {
                // SETTINGS-P3-2026-0723: 死字段 gameCover 已随 dashboard 重置删除，导入仅回填/保存活字段
                document.getElementById('gameTitle').value = data.basic.title || '';
                document.getElementById('gameSubtitle').value = data.basic.subtitle || '';
                document.getElementById('gameDescription').value = data.basic.description || '';
                document.getElementById('gameWorldSetting').value = data.basic.worldSetting || '';
                
                // 保存到后端
                const gameData = {
                    title: data.basic.title || '',
                    subtitle: data.basic.subtitle || '',
                    description: data.basic.description || '',
                    worldSetting: data.basic.worldSetting || ''
                };
                
                const result = await window.API.put(`/games/${gameId}`, gameData);
                if (!result.success) {
                    console.error('[Settings] Failed to save game config:', result.message);
                    showToast('导入游戏配置失败: ' + result.message, 'error');
                }
            }
            
            // ★G-4b：导入 opening（雷定音：opening 需进导出/导入）；写口只 merge config.opening
            if (data.opening && gameId) {
                try {
                    await window.API.put(`/games/${gameId}/opening`, data.opening);
                } catch (err) {
                    showToast('导入开场编排失败: ' + (err && err.message ? err.message : err), 'error');
                }
            }

            // 导入角色数据（V1 已废弃，直接使用 V2 格式）
            if (data.characters && gameId) {
                const processedCharacters = data.characters.map(importedChar => {
                    // 确保meta字段存在
                    if (!importedChar.meta) {
                        importedChar.meta = {
                            description: '',
                            tags: [],
                            creator: '',
                            version: '2.0.0',
                            createdAt: new Date().toISOString(),
                            updatedAt: new Date().toISOString()
                        };
                    }
                    // 确保gameId正确设置
                    importedChar.gameId = gameId;
                    // 确保根级keys与activation.keys同步
                    if (importedChar.activation && importedChar.activation.keys) {
                        importedChar.keys = importedChar.activation.keys;
                    } else if (importedChar.keys) {
                        if (!importedChar.activation) {
                            importedChar.activation = {};
                        }
                        importedChar.activation.keys = importedChar.keys;
                    }
                    return importedChar;
                });
                
                // 智能合并角色数据：根据名称匹配更新现有角色，新角色则添加
                const mergedCharacters = [];
                const existingCharNames = new Set(characters.map(c => c.name));
                
                // 首先添加导入的角色
                for (const importedChar of processedCharacters) {
                    const existingChar = characters.find(c => c.name === importedChar.name);
                    if (existingChar) {
                        // 更新现有角色，保留原有ID
                        const updatedChar = {
                            ...importedChar,
                            _id: existingChar._id || existingChar.id,
                            meta: {
                                ...importedChar.meta,
                                createdAt: existingChar.meta?.createdAt || importedChar.meta.createdAt,
                                updatedAt: new Date().toISOString()
                            }
                        };
                        mergedCharacters.push(updatedChar);
                        existingCharNames.delete(importedChar.name);
                    } else {
                        // 新角色，使用导入的ID或生成新ID
                        mergedCharacters.push(importedChar);
                    }
                }
                
                // 添加未被导入覆盖的现有角色
                for (const char of characters) {
                    if (existingCharNames.has(char.name)) {
                        mergedCharacters.push(char);
                    }
                }
                
                // 更新本地角色数据
                characters = mergedCharacters;
                renderCharacterList();
                
                // 保存到localStorage
                localStorage.setItem(STORAGE_KEYS.CHARACTERS(gameId), JSON.stringify(characters));
                
                // 保存到后端
                try {
                    await saveCharactersToBackend(gameId, characters);
                    console.log('[Settings] Characters imported and saved to backend:', characters.length);
                    // 重新渲染角色列表，确保UI更新
                    renderCharacterList();
                } catch (err) {
                    console.error('[Settings] Failed to save imported characters:', err);
                    showToast('导入角色数据失败: ' + err.message, 'error');
                }
            }
            
            showToast('数据已成功导入并保存', 'success');
        } catch (err) {
            console.error('[Settings] Import error:', err);
            showToast('导入失败: ' + err.message, 'error');
        }
    };
    input.click();
}

// ==================== 导入/导出按钮绑定 ====================
function bindImportExportButtons() {
    if (typeof document === 'undefined') return;

    const bind = function (selector, handler) {
        const el = document.querySelector(selector);
        if (el) el.addEventListener('click', handler);
    };

    bind('#exportGameDataBtn', exportGameData);
    bind('#importGameDataBtn', importGameData);

    // V3 导入导出页（通过 data-action 委托）
    const page = document.getElementById('page-import-export');
    if (page) {
        page.addEventListener('click', function (e) {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;
            const action = btn.dataset.action;
            const handlers = {
                exportGameData: typeof exportGameData === 'function' ? exportGameData : null,
                importGameData: typeof importGameData === 'function' ? importGameData : null,
                exportCharactersOnly: typeof exportCharactersOnly === 'function' ? exportCharactersOnly : null,
                importCharactersBatch: typeof importCharactersBatch === 'function' ? importCharactersBatch : null,
                exportPromptConfig: typeof exportPromptConfig === 'function' ? exportPromptConfig : null,
                importPromptConfig: typeof importPromptConfig === 'function' ? importPromptConfig : null,
                exportWorldbookEntries: typeof exportWorldbookEntries === 'function' ? exportWorldbookEntries : null,
                importWorldbookEntries: typeof importWorldbookEntries === 'function' ? importWorldbookEntries : null
            };
            const handler = handlers[action];
            if (handler) {
                e.preventDefault();
                handler();
            }
        });
    }
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindImportExportButtons);
    } else {
        bindImportExportButtons();
    }
}

// ==================== 导出到全局 ====================
if (typeof window !== 'undefined') {
    window.exportGameData = exportGameData;
    window.importGameData = importGameData;
}
