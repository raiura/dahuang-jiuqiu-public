/**
 * SceneDisplayResolver —— 前端场景展示名查找（GW-013 C+ 工序4/消费暗卫）
 * 铁律「展示名自由」：玩家可见文案永不直接展示 sceneId 拼音尾段。
 * 整表缓存（场景量小），miss 时一次性拉取 /api/games/:gameId/scenes。
 */
const SceneDisplayResolver = {
    _cache: new Map(), // gameId -> Map(sceneId -> sceneName)
    _pending: new Map(),

    async _ensureLoaded(gameId) {
        if (this._cache.has(gameId)) return;
        if (this._pending.has(gameId)) return this._pending.get(gameId);
        const p = (async () => {
            try {
                const res = await fetch(`/api/games/${encodeURIComponent(gameId)}/scenes`);
                const json = await res.json();
                const map = new Map();
                for (const s of (json.data || [])) map.set(s.sceneId, s.sceneName || '');
                this._cache.set(gameId, map);
            } catch (e) {
                console.warn('[SceneDisplayResolver] 加载失败:', e);
                this._cache.set(gameId, new Map()); // 负缓存，避免反复拉取
            } finally {
                this._pending.delete(gameId);
            }
        })();
        this._pending.set(gameId, p);
        return p;
    },

    /**
     * sceneId → sceneName；未命中/无 gameId → null（调用方自行决定省略或回退）
     */
    async resolve(gameId, sceneId) {
        if (!sceneId) return null;
        if (!gameId) return null;
        await this._ensureLoaded(gameId);
        return this._cache.get(gameId)?.get(sceneId) || null;
    }
};
window.SceneDisplayResolver = SceneDisplayResolver;
