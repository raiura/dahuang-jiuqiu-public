// =====================================================================
// 模块 0: gameId 解析
// =====================================================================

/**
 * 统一 localStorage key（兼容 config.js 未加载的场景）
 * 使用唯一局部变量名，避免与全局 STORAGE_KEYS 冲突
 */
const _SCENE_STORAGE_KEYS = (typeof window !== 'undefined' && window.APP_CONFIG?.KEYS) ||
    (typeof STORAGE_KEYS !== 'undefined' ? STORAGE_KEYS : {
        CURRENT_GAME_ID: 'galgame_current_game_id',
        AI_PRESETS: 'galgame_ai_presets',
        AI_SELECTED_PRESET: 'ai_selected_preset'
    });
/**
 * 统一解析当前游戏 ID
 * 优先使用页面隐藏字段 gameObjectId（Mongo _id），其次 window.gameId，最后 URL id / gameId / slug
 * 不再排除 mem_ 开头的 Mongo ID，避免 slug 与 _id 混用导致数据重复或查不到
 */
function resolveGameId() {
    return document.getElementById('gameObjectId')?.value ||
           window.gameId ||
           new URLSearchParams(window.location.search).get('id') ||
           new URLSearchParams(window.location.search).get('gameId') ||
           localStorage.getItem(_SCENE_STORAGE_KEYS.CURRENT_GAME_ID) ||
           '';
}

/**
 * 异步解析并缓存 gameId：若当前值为 slug，则调用 /api/games/resolve-id 转换为 Mongo _id
 */
async function resolveAndCacheGameId() {
    let raw = resolveGameId();
    if (!raw || raw === 'dhjq') return raw;

    // 已是 Mongo _id 格式（mem_...）则直接缓存
    if (/^mem_/.test(raw)) {
        window.gameId = raw;
        const hidden = document.getElementById('gameObjectId');
        if (hidden) hidden.value = raw;
        return raw;
    }

    // 否则视为 slug，尝试解析为 _id
    try {
        const res = await fetch(`/api/games/resolve-id?key=${encodeURIComponent(raw)}`);
        const result = await res.json();
        if (result.success && result.data?._id) {
            window.gameId = result.data._id;
            const hidden = document.getElementById('gameObjectId');
            if (hidden) hidden.value = result.data._id;
            console.log(`[Editor] 已将 slug "${raw}" 解析为 gameId "${result.data._id}"`);
            return result.data._id;
        }
    } catch (err) {
        console.error('[Editor] 解析 gameId 失败:', err);
    }
    return raw;
}

// =====================================================================
// 模块 1: API 封装
// =====================================================================
const EditorAPI = {
    _authHeaders() {
        const token = localStorage.getItem('galgame_token') || '';
        return token ? { Authorization: `Bearer ${token}` } : {};
    },
    async getScenes(gameId) {
        const res = await fetch(`/api/games/${gameId}/scenes`);
        return await res.json();
    },
    async getAuthorScenes(gameId) {
        if (!this._authHeaders().Authorization) return { success: false, skipped: true, data: [] };
        const res = await fetch(`/api/scenes/author/${encodeURIComponent(gameId)}/scenes`, {
            headers: this._authHeaders()
        });
        return await res.json();
    },
    async validateRealmDesign(realmDesign) {
        const res = await fetch('/api/scenes/author/realm-design/validate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...this._authHeaders() },
            body: JSON.stringify({ realmDesign })
        });
        return await res.json();
    },
    async previewRealmAssist(id, realmDesign, variant = 0, authorTarget = { passageKey: null }) {
        const res = await fetch(`/api/scenes/author/${encodeURIComponent(id)}/realm-design/assist`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...this._authHeaders() },
            body: JSON.stringify({ realmDesign, variant, authorTarget: { passageKey: authorTarget?.passageKey || null } })
        });
        return await res.json();
    },
    async validateRealmAssistCandidate(id, realmDesign, candidate, authorTarget = { passageKey: null }) {
        const res = await fetch(`/api/scenes/author/${encodeURIComponent(id)}/realm-design/assist/validate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...this._authHeaders() },
            body: JSON.stringify({ realmDesign, candidate, authorTarget: { passageKey: authorTarget?.passageKey || null } })
        });
        return await res.json();
    },
    async createScene(gameId, data) {
        const res = await fetch(`/api/games/${gameId}/scenes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        });
        return await res.json();
    },
    async updateScene(id, data) {
        const res = await fetch(`/api/scenes/detail/${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...data, gameId: state.gameId })
        });
        return await res.json();
    },
    // ★P4-α：普通相邻只读投影（域树派生 0/1；不含旧 571 边）
    async adjacentPlaces(sceneId, limit = 50) {
        const res = await fetch(`/api/games/${encodeURIComponent(state.gameId)}/scenes/${encodeURIComponent(sceneId)}/adjacent-places?limit=${limit}`);
        return await res.json();
    },
    async deleteScene(id) {
        const res = await fetch(`/api/scenes/detail/${id}`, { method: 'DELETE' });
        return await res.json();
    },
    // GW-013 C+ 工序2：移动子树（只改 parentRef，sceneId 不变 ⇒ 引用保持有效）
    async moveScene(id, parentRef) {
        const res = await fetch(`/api/scenes/detail/${id}/move`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parentRef })
        });
        return await res.json();
    },
    async clearTopologyCache(gameId) {
        const res = await fetch(`/api/games/${gameId}/scenes/topology/cache`, { method: 'DELETE' });
        return await res.json();
    },
    // W-B-1 U2：势力读口（territory 全量在列——离昭核实 factions.js:44 _shapeFaction）与唯一写口
    async listFactions(gameId) {
        const res = await fetch(`/api/factions?gameId=${encodeURIComponent(gameId || '')}`);
        return await res.json();
    },
    // territory 为整体替换（factions.js:133）：payload 必须是完整 {nodes, root}；禁带 leaderId（路由 400）
    async updateFaction(id, payload) {
        const res = await fetch(`/api/factions/${encodeURIComponent(id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        return await res.json();
    },
    async getUserSaves(gameId) {
        const res = await fetch(`/api/games/${gameId}/chronicle/saves`);
        return await res.json();
    },
    async getChronicleV2Timeline(gameId, saveId, sceneId, layer = 1, limit = 20) {
        const params = new URLSearchParams({ saveId, layer, limit });
        if (sceneId) params.append('sceneId', sceneId);
        // SETTINGS-P2-2026-0722: 路径修正为 V2 挂载点 /chronicle/v2/*（旧连字符路径已废弃，404）
        const res = await fetch(`/api/games/${gameId}/chronicle/v2/timeline?${params}`);
        return await res.json();
    },
    async getChronicleV2Stats(gameId, saveId) {
        const res = await fetch(`/api/games/${gameId}/chronicle/v2/stats?saveId=${saveId}`);
        return await res.json();
    },
    async getHexagramBearingOptions() {
        const res = await fetch('/api/scenes/hexagram/bearing-options');
        return await res.json();
    },
    async getHexagramDimensions() {
        const res = await fetch('/api/scenes/hexagram/dimensions');
        return await res.json();
    },
    async deriveUpperTrigram(sceneId) {
        const res = await fetch(`/api/scenes/${sceneId}/hexagram/upper-trigram`);
        return await res.json();
    },
    async deriveFullHexagram(sceneId, bearing) {
        const url = bearing 
            ? `/api/scenes/${sceneId}/hexagram/full?bearing=${encodeURIComponent(bearing)}`
            : `/api/scenes/${sceneId}/hexagram/full`;
        const res = await fetch(url);
        return await res.json();
    },
    async deriveSixViews(sceneId, data) {
        const res = await fetch(`/api/scenes/${sceneId}/hexagram/derive-views`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        });
        return await res.json();
    },
    async fissionPreview(sceneId, data) {
        const res = await fetch(`/api/scenes/${sceneId}/fission/preview`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        });
        return await res.json();
    },
    async fission(sceneId, data) {
        const res = await fetch(`/api/scenes/${sceneId}/fission`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        });
        return await res.json();
    }
};

/**
 * 通知后端清除场景拓扑缓存
 * 拓扑变更（连接、折点、耗时等）成功后调用，避免 NPC/移动系统读到旧数据
 */
async function notifyTopologyCacheClear() {
    if (!state || !state.gameId) return;
    try {
        await EditorAPI.clearTopologyCache(state.gameId);
    } catch (err) {
        console.warn('[Editor] 清除拓扑缓存失败:', err);
    }
}
