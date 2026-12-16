/**
 * 认证辅助函数
 * 兼容 legacy token key 与新版 APP_CONFIG.KEYS
 * 写入对齐标准键名（galgame_token / galgame_user_id），读取保留兼容数组
 */

// 标准键名与 APP_CONFIG.KEYS 对齐
const STANDARD_TOKEN_KEY = 'galgame_token';
const STANDARD_USER_ID_KEY = 'galgame_user_id';

// 读取保留兼容数组（标准键优先 → 旧键 fallback）
const TOKEN_KEYS = [STANDARD_TOKEN_KEY, 'auth_token', 'token', 'dhjq_token'];
const USER_ID_KEYS = [STANDARD_USER_ID_KEY, 'user_id', 'userId', 'dhjq_user_id'];

export function getToken() {
    for (const key of TOKEN_KEYS) {
        const value = localStorage.getItem(key);
        if (value) return value;
    }
    return null;
}

export function getUserId() {
    for (const key of USER_ID_KEYS) {
        const value = localStorage.getItem(key);
        if (value) return value;
    }
    return null;
}

export function setToken(token) {
    localStorage.setItem(STANDARD_TOKEN_KEY, token);
    // 清理旧键，避免残留与混乱
    localStorage.removeItem('auth_token');
    localStorage.removeItem('token');
    localStorage.removeItem('dhjq_token');
}

export function setUserId(userId) {
    localStorage.setItem(STANDARD_USER_ID_KEY, userId);
    // 清理旧键
    localStorage.removeItem('user_id');
    localStorage.removeItem('userId');
    localStorage.removeItem('dhjq_user_id');
}

export function isAuthenticated() {
    return !!getToken();
}
