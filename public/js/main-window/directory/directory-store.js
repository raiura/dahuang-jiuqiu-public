/**
 * 名录容器 · 会话内内存 store（directory-store.js）
 *
 * 批1（TD-20261219-FRONTEND-SB1）：
 *   - 只放内存：零 localStorage / 零 IndexedDB / 零数据库写入 / 零网络（fetcher 由调用方注入）
 *   - 按 `${gameId}|${saveId}|${collection}` 分桶
 *   - ensure(key, fetcher, { force, ttlMs })：in-flight 去重 + TTL
 *   - invalidate(key) / invalidateSave(ctx) / subscribe(key, fn)
 */

export const DEFAULT_TTL_MS = 60000;

export function keyFor(ctx, collection) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    return `${c.gameId || ''}|${c.saveId || ''}|${collection || ''}`;
}

export function createDirectoryStore(options = {}) {
    const now = typeof options.now === 'function' ? options.now : () => Date.now();
    const defaultTtlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : DEFAULT_TTL_MS;
    const buckets = new Map();
    const listeners = new Map();

    function bucketOf(key) {
        if (!buckets.has(key)) {
            buckets.set(key, { data: undefined, hasData: false, fetchedAt: 0, expiresAt: 0, inFlight: null });
        }
        return buckets.get(key);
    }

    function notify(key, data) {
        const set = listeners.get(key);
        if (!set || !set.size) return;
        for (const fn of [...set]) {
            try { fn(data); } catch (_) { /* 订阅者异常不影响其它订阅者 */ }
        }
    }

    function isFresh(key) {
        const b = buckets.get(key);
        return !!(b && b.hasData && now() < b.expiresAt);
    }

    function get(key) {
        const b = buckets.get(key);
        if (!b || !b.hasData) return undefined;
        if (now() >= b.expiresAt) return undefined;
        return b.data;
    }

    /**
     * 取数：新鲜缓存直接返回；同 key 并发调用共享同一个 inFlight Promise；
     * force=true 跳过新鲜缓存（仍复用进行中的请求，避免并发双打）。
     */
    function ensure(key, fetcher, opts = {}) {
        const ttlMs = Number.isFinite(opts.ttlMs) ? opts.ttlMs : defaultTtlMs;
        const force = !!opts.force;
        const b = bucketOf(key);
        if (!force && b.hasData && now() < b.expiresAt) return Promise.resolve(b.data);
        if (b.inFlight) return b.inFlight;
        const p = Promise.resolve()
            .then(() => fetcher(key))
            .then(data => {
                b.data = data;
                b.hasData = true;
                b.fetchedAt = now();
                b.expiresAt = b.fetchedAt + ttlMs;
                if (b.inFlight === p) b.inFlight = null;
                notify(key, data);
                return data;
            })
            .catch(err => {
                if (b.inFlight === p) b.inFlight = null;
                throw err;
            });
        b.inFlight = p;
        return p;
    }

    function invalidate(key) {
        const b = buckets.get(key);
        if (!b) return;
        b.data = undefined;
        b.hasData = false;
        b.fetchedAt = 0;
        b.expiresAt = 0;
    }

    function invalidateSave(ctx) {
        const c = ctx && typeof ctx === 'object' ? ctx : {};
        const prefix = `${c.gameId || ''}|${c.saveId || ''}|`;
        for (const key of [...buckets.keys()]) {
            if (key.startsWith(prefix)) invalidate(key);
        }
    }

    function subscribe(key, fn) {
        if (typeof fn !== 'function') return () => {};
        if (!listeners.has(key)) listeners.set(key, new Set());
        listeners.get(key).add(fn);
        return () => {
            const set = listeners.get(key);
            if (!set) return;
            set.delete(fn);
            if (!set.size) listeners.delete(key);
        };
    }

    function keys() { return [...buckets.keys()]; }
    function clear() { buckets.clear(); }

    return { ensure, get, isFresh, invalidate, invalidateSave, subscribe, keys, clear };
}

export const directoryStore = createDirectoryStore();
