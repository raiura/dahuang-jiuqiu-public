/**
 * 游戏配置模块
 * 包含常量、配置项和全局状态
 */

// API 基础地址（优先使用全局配置，回退到默认值）
const API_BASE = (typeof window !== 'undefined' && window.APP_CONFIG?.API_BASE) 
  ? window.APP_CONFIG.API_BASE 
  : (window.location.origin + '/api');

// 当前游戏世界配置
let currentWorld = null;

// 图库数据
let worldGallery = [];
let currentBackground = null;

// 认证相关
let authToken = window.APP_CONFIG?.utils?.getToken ? window.APP_CONFIG.utils.getToken() : localStorage.getItem('galgame_token');
let currentUser = null;

// 游戏状态
let gameState = {
    isPlaying: false,
    currentScene: null,
    dialogueHistory: [],
    currentSaveId: null
};

// 从URL获取世界slug
function getWorldSlugFromUrl() {
    const params = new URLSearchParams(window.location.search);
    return params.get('world') || localStorage.getItem('galgame_current_world');
}

// 切换到指定游戏
function switchToGame(slug) {
    localStorage.setItem('galgame_current_world', slug);
    window.location.href = `galgame_framework.html?world=${slug}`;
}

// 导出到全局（保持兼容）
if (typeof window !== 'undefined') {
    window.API_BASE = API_BASE;
    window.getWorldSlugFromUrl = getWorldSlugFromUrl;
    window.switchToGame = switchToGame;
}
