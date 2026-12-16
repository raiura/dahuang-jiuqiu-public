// =====================================================================
// 模块 2: 全局状态
// =====================================================================
const state = {
    scenes: [],
    selectedSceneId: null,
    selectedSceneIds: new Set(),
    gameId: '',
    currentPath: [],
    saves: [],           // 存档列表（用于 Chronicle 调试）
    currentSaveId: null, // 当前选中的存档 ID（用于 Chronicle 调试）
    showDeprecated: false // GW-013 工序5：废弃场景默认隐藏，开关显示
};

// 暴露到 window，供 Playwright 测试与浏览器调试访问
window.__sceneEditorState = state;

