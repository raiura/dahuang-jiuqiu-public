/**
 * 设置页面配置模块
 */

// API 基础地址（优先使用全局配置，回退到默认值）
const API_BASE = (typeof window !== 'undefined' && window.APP_CONFIG?.API_BASE) 
  ? window.APP_CONFIG.API_BASE 
  : (window.API_BASE || (window.location.origin + '/api'));

// 统一的 localStorage Key 命名规范
// 策略：以 config.js 的 APP_CONFIG.KEYS 为真源，但补充 settings 模块特有的函数型 key（如 CHARACTERS/WORLDBOOK），
// 避免直接替换导致这些函数在真源中不存在时失效。
const _APP_KEYS = (typeof window !== 'undefined' && window.APP_CONFIG?.KEYS) || {};
const _DEFAULT_SETTINGS_KEYS = {
    // 全局
    TOKEN: 'galgame_token',
    USER: 'galgame_user',
    CURRENT_WORLD: 'galgame_current_world',
    CURRENT_GAME_ID: 'galgame_current_game_id',
    SAVES: 'galgame_saves',
    CURRENT_SAVE: 'galgame_current_save',
    CURRENT_SAVE_ID: 'galgame_current_save_id',

    // 游戏特定 (使用统一前缀 galgame_${gameId}_${type})
    CHARACTERS: (gameId) => `galgame_${gameId}_characters`,
    WORLDBOOK: (gameId) => `galgame_${gameId}_worldbook`,
    SETTINGS: (gameId) => `galgame_${gameId}_settings`,
    CHAT_UI: (gameId) => `galgame_${gameId}_chatui`,
    MEMORIES: (gameId) => `galgame_${gameId}_memories`,
    GALLERY: (gameId) => `galgame_${gameId}_gallery`,

    // 用户设置
    USER_SETTINGS: 'galgame_user_settings',
    // SETTINGS-P2-2026-0722 Phase4：PROMPT_CONFIG（galgame_${gameId}_prompt_config）随 V1 提示词控件出清，零消费方
    AI_CONFIG: 'galgame_ai_settings'
};

// 使用 var + 条件判断，避免与后加载文件（如 worldbookManager.js）中已声明的 STORAGE_KEYS 冲突
if (typeof STORAGE_KEYS === 'undefined') {
    var STORAGE_KEYS = { ..._DEFAULT_SETTINGS_KEYS, ..._APP_KEYS };
} else {
    // 已存在则合并，确保函数型 key 不丢失
    Object.assign(STORAGE_KEYS, _DEFAULT_SETTINGS_KEYS, _APP_KEYS);
}

// 全局状态
let currentUser = null;
let currentGame = null;
let gameId = null;
let isEditMode = false;
let characters = [];
let editingCharacterId = null;
let gallery = [];

// 世界书相关变量
let editingWorldbookId = null;
let editingWorldbookIsUser = false;
let worldbookManager = null;
let worldbookLibrary = null;
let worldbookManagerUI = null;

// 记忆服务实例
let memoryService = null;

// 记忆管理状态
let memoryFilterState = {
    type: 'all',
    search: '',
    sortBy: 'time-desc'
};
let allMemoriesCache = [];

// 存档管理
const SAVE_KEY = STORAGE_KEYS.SAVES;
// Bug 修复：galgame_current_save 存储的是完整 save 对象（JSON 字符串），
// 会导致 URL 中 saveId 超长（431 Request Header Fields Too Large）。
// 统一使用 galgame_current_save_id（纯字符串 id）。
const CURRENT_SAVE_KEY = STORAGE_KEYS.CURRENT_SAVE_ID;

function _resolveCurrentSaveId() {
    let saveId = localStorage.getItem(CURRENT_SAVE_KEY) || '';
    if (saveId) return saveId;

    // 兼容旧数据：若旧键 galgame_current_save 存在且是对象，提取其 id
    const legacyRaw = localStorage.getItem(STORAGE_KEYS.CURRENT_SAVE);
    if (legacyRaw) {
        try {
            const legacy = JSON.parse(legacyRaw);
            saveId = legacy?._id || legacy?.id || '';
            if (saveId) {
                localStorage.setItem(CURRENT_SAVE_KEY, saveId);
            }
        } catch (e) {
            // 旧数据不是 JSON，直接忽略（不应把字符串化的 save 对象当 id）
        }
    }
    return saveId;
}

let currentSaveId = _resolveCurrentSaveId();

// 用户个人设置
let userPersonalSettings = {
    worldbook: { background: '', entries: [] },
    prompts: { prePrompt: '', postPrompt: '', exampleDialogue: '', dialogStyle: '', restrictions: '' },
    characters: []
};

// 世界书筛选状态
let worldbookFilterState = {
    search: '',
    group: '',
    sortBy: 'priority-desc',
    userOnly: false
};

// 获取当前世界（统一使用 config.js 中的逻辑）
function getCurrentWorld() {
    if (window.APP_CONFIG?.utils?.getCurrentGameId) {
        return window.APP_CONFIG.utils.getCurrentGameId();
    }
    return new URLSearchParams(window.location.search).get('world') ||
           new URLSearchParams(window.location.search).get('id') ||
           localStorage.getItem(STORAGE_KEYS.CURRENT_WORLD) ||
           localStorage.getItem(STORAGE_KEYS.CURRENT_GAME_ID) ||
           'dahuang';
}

// 获取所有存档（将被 settings-save.js 覆盖为 API 版本）
function getSaves() {
    const world = getCurrentWorld();
    const allSaves = localStorage.getItem(SAVE_KEY);
    const saves = allSaves ? JSON.parse(allSaves) : {};
    return saves[world] || [];
}

// 保存存档列表（将被 settings-save.js 覆盖为 API 版本）
function saveSavesList(saves) {
    const world = getCurrentWorld();
    const allSaves = localStorage.getItem(SAVE_KEY);
    const data = allSaves ? JSON.parse(allSaves) : {};
    data[world] = saves;
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
}

// 导出到全局
if (typeof window !== 'undefined') {
    window.API_BASE = API_BASE;
    window.currentUser = currentUser;
    window.currentGame = currentGame;
    window.gameId = gameId;
    window.isEditMode = isEditMode;
    window.characters = characters;
    window.currentSaveId = currentSaveId;
    window.getCurrentWorld = getCurrentWorld;
    window.getSaves = getSaves;
    window.saveSavesList = saveSavesList;
}
