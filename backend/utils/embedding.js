const axios = require('axios');
const Logger = require('./logger');
const AIConfigResolver = require('./aiConfigResolver');
const { assertExternalAIAllowed } = require('./testExternalAiGuard');
const config = require('../config');
const { LRUCache } = require('lru-cache');

// B08: 从统一配置读取 embedding 配置，避免硬编码
// ★★TD-20261005-AURAFALLBACK-P2 · 批 C 备注（负责人 2026-10-05：「先用 b 和 c……**后续可能会修改**」）
//   ★本对象的 `apiKey`**就是** `getEmbedding` 那条静态兜底（现址 `:174`）读的东西：
//     `apiKey: config.embedding.apiKey` → `config/index.js:47` → `process.env.SILICONFLOW_API_KEY || ''`。
//   ★★**它在模块加载那一刻就冻结**（`require` 时求值一次）⇒ 运行中改 env **不生效**，必须配好再启进程。
//   ★**"该怎么配"（逐字·只给说明·本批不改 `.env`）**：
//     键名 = `SILICONFLOW_API_KEY` · 放 **`backend/.env`**（该档现为 7 键，无此键·实读）
//     · 示例（**占位符·勿写进仓**）：`SILICONFLOW_API_KEY=sk-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`
//     · 想换向量端点/维度再加（可选）：`SILICONFLOW_EMBEDDING_URL=https://api.siliconflow.cn/v1/embeddings`
//       · `EMBEDDING_MODEL=BAAI/bge-large-zh-v1.5` · `EMBEDDING_DIMENSIONS=1024`
//     ★维度**别按旧版 `config/index.js` 曾写的默认 768 想（默认现统一 1024）**：调用请求不传 `dimensions` ⇒ 以**模型原生维度**为准
//       （见下面 `:180` 的 `inferDimensionsForModel`），`bge-large-zh-v1.5` = **1024**。
//   ★**现状读数（本批实读）**：`.env` 无此键 · 机器级/用户级均 NOT SET ⇒ 本兜底 `apiKey = ''`
//     ⇒ 与"解析器返 null"叠加 ⇒ `:184` 抛「Embedding API Key 未配置」（= 象层恒空那一支）。
//   ★**回退方式**：本批**未改这一行、未改 `.env`** ⇒ 无需回退；★将来若配了 `.env`，回退 = 删掉那一行键再重启。
const EMBEDDING_CONFIG = {
    apiUrl: config.embedding.apiUrl,
    apiKey: config.embedding.apiKey,
    model: config.embedding.model,
    dimensions: config.embedding.dimensions,
    maxRetries: config.embedding.maxRetries,
    retryDelayMs: config.embedding.retryDelayMs
};

/**
 * 向量数据库适配器接口（预留升级用）
 *
 * 当前实现：LocalVectorAdapter（本地余弦计算）
 * 未来可替换为：QdrantAdapter / MilvusAdapter / WeaviateAdapter
 *
 * 升级条件：单角色经历数量 > 5000 条，或本地余弦计算延迟 > 200ms
 * 升级路径：
 *   1. 部署 Qdrant 单机版（Docker，~50MB）
 *   2. 实现 QdrantAdapter（遵循此接口）
 *   3. 将 EmbeddingUtil._adapter 替换为 new QdrantAdapter()
 *   4. 批量同步已有向量到 Qdrant
 */
class VectorAdapterInterface {
    async search(characterId, queryVector, k = 3, filters = {}) {
        throw new Error('VectorAdapterInterface.search() 必须由子类实现');
    }
    async upsert(entryId, vector, metadata = {}) {
        throw new Error('VectorAdapterInterface.upsert() 必须由子类实现');
    }
    async delete(entryId) {
        throw new Error('VectorAdapterInterface.delete() 必须由子类实现');
    }
    async checkHealth() {
        return { status: 'unknown' };
    }
}

/**
 * 本地余弦适配器（当前默认实现）
 * 原理：全量加载该角色的向量到内存，逐条计算余弦相似度，返回 Top-K
 * 复杂度：O(n*d)，n=候选数，d=768
 * 性能：n<5000 时 <100ms（实测可接受）
 */
class LocalVectorAdapter extends VectorAdapterInterface {
    constructor() {
        super();
        // P1-14: 使用 LRU 缓存替代无界 Map，防止长期运行内存泄漏
        this._cache = new LRUCache({
            max: 10000,              // 最大条目数
            ttl: 1000 * 60 * 60 * 24 // 24小时TTL
        });
    }

    async search(characterId, queryVector, k = 3, filters = {}) {
        const { ChronicleV2 } = require('../models');

        // 构建 MongoDB 查询条件
        // Task-SCENE-02: 支持通用 ownerType + ownerId 查询（场景珠子召回）
        const mongoQuery = {
            'auraField.embedding.vector': { $exists: true, $ne: [] }
        };

        // ★★TD-20261007-AURALAYER-BING（丙案 · 场景召回面改按「发生地」归属）：
        //   键的语义（2026-10-07 我实读真库 94 颗 `scene` 珠）：`ownerId` = **归档层**
        //   （`_escalateToParentScene` `condenserQueue.js:495-525` 会把子珠抬到祖先层）；
        //   `spacetime.sceneId` = **事件发生地**（真库 94/94 非空 · 与 `ownerId` 不同 11 颗）。
        //   ★**只在调用方显式给出 `authorityField` 时才改用该字段** ⇒ 未给者（其余消费面）逐字同旧行为。
        //   ★**本支只换"用哪个字段的值"**：`ownerType` 键、首条件 `:80-82`、天窗 `:99-102`、
        //     档收口 `:115-118`、余弦 `:143-149` **一行未动**。
        const _authField = filters.ownerType === 'scene' && filters.authorityField
            ? String(filters.authorityField) : 'ownerId';
        if (filters.ownerType && filters.ownerId) {
            mongoQuery.ownerType = filters.ownerType;
            mongoQuery[_authField] = filters.ownerId;
        } else {
            mongoQuery['characterAnchor.characterId'] = characterId;
        }

        // 时间窗口过滤（默认最近 30 天，可配置）
        // ★TD-20261001-T4BUILD（C-2 丙-1·定音 2026-10-01）：把这一段的"钟"抽成**纯函数**
        //   `EmbeddingUtil.windowCutoff(now, days)` —— 只为让 V-3 能在**纯函数级**注入固定时钟
        //   （≥365 天后的 now + 固定 createdAt 夹具 ⇒ 超窗判据必成立）。
        //   ★**行为逐字不变**：`windowCutoff(new Date(), N)` 与改前的 `const cutoff = new Date();
        //     cutoff.setDate(cutoff.getDate() - N);` 同值（新函数 `new Date(now.getTime())` 不改入参）。
        //   ★轴未换（仍是 `createdAt` = **现实入库轴**）—— C-2 的甲/乙案**本批不做**。
        let cutoff = null;
        if (filters.timeWindowDays) {
            cutoff = EmbeddingUtil.windowCutoff(new Date(), filters.timeWindowDays);
            mongoQuery.createdAt = { $gte: cutoff };
        }

        // ★TD-20260929-ADAPTER（C-09/R-17·甲案）：存档收口 —— 把候选池先收窄到本档。
        //   病：本 `find` 不认存档 ⇒ 候选跨档；而同一内容在各档各有一份**向量逐位相同**的副本
        //       （真库读数：world 441 = 63 内容 × 7 档 · character 668 = 137 内容 / 59 个各 10 份）
        //       ⇒ 副本余弦**同分**并列占满 top-3 ⇒ 二次查询按 `gameId`/`saveId` 只放行本档那 1 份
        //       ⇒ 本层上限 1、多数存档恒 0。
        //   ★成对语义（须逐字实现·与 `:70` 的 `ownerType && ownerId` **同构**）：
        //       **两键齐备才加两条；任一缺失 ⇒ 两条都不加**。
        //     理由：本项目 `gameId` **全库单一值**（`dahuang-jiuqiu-v3`·1,171/1,171）⇒ 只给 `gameId`
        //       等于没过滤，却会**看起来像做了收口**（假绿）⇒ 半组键必须走"都不加"。
        //   ★缺省保旧行为：两键都不传 ⇒ `mongoQuery` 逐键等于 HEAD 版（旧调用方行为逐位不变·A-3）。
        //   ★本批**不加 `limit`**（令 §一.4 L-1：`find` 加 `limit` ＝ 打分前截断 ⇒ top-3 不确定）。
        if (filters.gameId && filters.saveId) {
            mongoQuery.gameId = filters.gameId;
            mongoQuery.saveId = filters.saveId;
        }

        // 加载候选记录
        const candidates = await ChronicleV2.find(mongoQuery).lean();
        if (candidates.length === 0) {
            // ★TD-20261001-T4BUILD（C-2 丙-1·定音 2026-10-01）：**空池信号恒打且带量**（含 0 也打）。
            //   照 `promptAssembler.js:623` 的 `潜龙-消费-大势` 形式；★**报告器不是锚**（④-38：契约面不得依赖埋点面）。
            //   量：`池=0 超窗=N 窗天=D 轴=createdAt`。★`超窗` = 同一组过滤条件下、**只因 `createdAt < cutoff`
            //   而被挡掉**的本档候选数 —— 它把"池为什么是空的（真没有 vs 被现实时间窗挡了）"分开，
            //   这正是 C-2 要"让它响亮"的那件事。★只在**空池**这一支多跑一次 `countDocuments`（只读）。
            try {
                const { probe } = require('./probeLogger');
                let outOfWindow = 0;
                if (cutoff) {
                    const { createdAt, ...rest } = mongoQuery;
                    outOfWindow = await ChronicleV2.countDocuments({ ...rest, createdAt: { $lt: cutoff } });
                }
                probe('象-消费-向量池', `池=0 超窗=${outOfWindow} 窗天=${filters.timeWindowDays || 0} 轴=createdAt(现实入库轴)`
                    + ` 权威轴=spacetime(游戏历轴) 超窗判据=createdAt<${cutoff ? cutoff.toISOString() : '-'}`
                    + ` 面=${filters.ownerType ? filters.ownerType + ':' + filters.ownerId : 'characterAnchor:' + characterId}`);
            } catch (_) { /* 埋点静默 */ }
            return [];
        }

        // 本地余弦计算
        const scored = candidates.map(record => ({
            record,
            score: EmbeddingUtil.cosineSimilarity(
                queryVector,
                record.auraField.embedding.vector
            )
        }));

        // 排序 + 取 Top-K
        scored.sort((a, b) => b.score - a.score);
        return scored.slice(0, k);
    }

    async upsert(entryId, vector, metadata = {}) {
        // 本地适配器无需额外操作（向量已存在 MongoDB 中）
        return { success: true };
    }

    async delete(entryId) {
        return { success: true };
    }

    async checkHealth() {
        return { status: 'healthy', adapter: 'LocalVectorAdapter', note: '全内存计算' };
    }
}

class EmbeddingUtil {
    // ========== 1. 单条文本生成向量 ==========
    /**
     * @param {string} text - 输入文本
     * @param {Object} aiConfig - 外部传入的 AI 配置（优先使用），{ apiKey, apiUrl, model, dimensions }
     * @param {string} userId - 用户ID（用于从 UserAIConfig 读取 embeddingConfig）
     */
    static async getEmbedding(text, aiConfig = null, userId = null) {
        assertExternalAIAllowed('embedding.getEmbedding');
        if (!text || text.trim().length === 0) {
            throw new Error('Embedding 输入文本不能为空');
        }

        // 优先使用外部传入的 AI 配置，其次从 UserAIConfig 读取，最后回退到默认配置
        let resolvedConfig = aiConfig;
        if (!resolvedConfig || !resolvedConfig.apiKey) {
            resolvedConfig = await AIConfigResolver.getEmbeddingConfig(userId, aiConfig);
        }

        // ★★TD-20261005-AURAFALLBACK-P2 · **批 C 的接点**（★本行**逐字未改**·只加本条备注）
        //   ★上游：`AIConfigResolver.getEmbeddingConfig` 的**来源链**（单一权威
        //     `aiConfigResolver.js` 的 `EMB_CFG_SOURCE_CHAIN`：①传入 > ②预设 > ③env > ④全局Setting(默认关)）。
        //   ★本行 = **那条链之外的最后一道静态兜底**：`EMBEDDING_CONFIG.apiKey`
        //     （= `config.embedding.apiKey` = **模块加载期冻结**的 `process.env.SILICONFLOW_API_KEY`，`config/index.js:47`）。
        //   ★**逐字读什么 / 该怎么配** 见本档上方 `EMBEDDING_CONFIG` 的定义处备注（键名/示例/放哪份 `.env`/维度陷阱）。
        //   ★**批 B 与批 C 的关系**：**B 负责"链上多一级可观测的全局级"**，
        //     **C 负责"让这条链之外那道静态兜底真的能拿到 key"**——★两者是**两条不同的路**，
        //     不是同一格的两种说法（★针④-B 的 `静态兜底env=` 格专门把 C 这一路读出来）。
        //   ★**负责人 2026-10-05 定：先用 B+C（过渡设计）·后续可能会修改**·回退 = 见上方备注（本批未改本行/未改 `.env`）。
        const apiKey = resolvedConfig?.apiKey || EMBEDDING_CONFIG.apiKey;
        const apiUrl = resolvedConfig?.apiUrl || EMBEDDING_CONFIG.apiUrl;
        const model = resolvedConfig?.model || EMBEDDING_CONFIG.model;
        // DEBT-14 修正：期望维度以「实际调用的模型」原生维度为准（请求未传 dimensions
        // 参数，API 必返回模型原生维度）。已知模型优先查映射表——数据库中可能存有
        // 旧的错误值（bge-large-zh-v1.5 曾被误记为 768，实为 1024）。
        const dimensions = config.embedding.inferDimensionsForModel?.(model)
          || resolvedConfig?.dimensions
          || EMBEDDING_CONFIG.dimensions;

        if (!apiKey) {
            throw new Error('Embedding API Key 未配置');
        }

        const _ck = `${apiUrl}|${model}`;
        const _c = EmbeddingUtil._authCircuit.get(_ck);
        if (_c && _c.until > Date.now()) {
            const ce = new Error(`Embedding 认证失败熔断中（${Math.max(1, Math.ceil((_c.until - Date.now()) / 1000))}s 内跳过重复无效请求）`);
            ce.httpStatus = _c.status;
            ce.circuitOpen = true;
            throw ce;
        } else if (_c) {
            EmbeddingUtil._authCircuit.delete(_ck);
        }

        let response;
        try {
            response = await this._callWithRetry(async () => {
                return axios.post(
                    apiUrl,
                    {
                        model: model,
                        input: text.trim(),
                        encoding_format: 'float'
                    },
                    {
                        headers: {
                            'Authorization': `Bearer ${apiKey}`,
                            'Content-Type': 'application/json'
                        },
                        timeout: 30000
                    }
                );
            });
        } catch (callErr) {
            const _st = callErr && callErr.response && callErr.response.status;
            if (_st === 401 || _st === 403) {
                EmbeddingUtil._authCircuit.set(_ck, { until: Date.now() + 60000, status: _st });
            }
            throw callErr;
        }
        EmbeddingUtil._authCircuit.delete(_ck);

        const vector = response.data?.data?.[0]?.embedding;
        if (!vector || vector.length !== dimensions) {
            throw new Error(`Embedding 返回格式异常: 期望 ${dimensions} 维，实际 ${vector?.length}`);
        }

        return vector;
    }

    // ========== 2. 批量生成 ==========
    static async batchGetEmbeddings(texts, onProgress = null, aiConfig = null, userId = null) {
        const results = [];
        for (let i = 0; i < texts.length; i++) {
            try {
                const vector = await this.getEmbedding(texts[i], aiConfig, userId);
                results.push({ text: texts[i], vector, success: true });
            } catch (e) {
                results.push({ text: texts[i], vector: null, success: false, error: e.message });
            }
            if (onProgress) onProgress(i + 1, texts.length);
            // 限速：避免触发 API QPS 限制
            if (i < texts.length - 1) await this._sleep(100);
        }
        return results;
    }

    /**
     * 【v2.0 哲学纲领预留】批量生成场景内所有在场角色的 Embedding
     *
     * 用途：场态快照生成（future FieldEngine.generateFieldSnapshot()）
     * 场景：时辰切换时，将场景描述 + 所有在场角色状态 → 批量生成向量 → 聚合为场态向量
     *
     * 当前状态：接口预留，未实现业务逻辑
     * 启用条件：world self-rotation 系统上线（NPC 自主行为 + 时辰自动推进）
     */
    static async batchGenerateFieldEmbeddings(fieldContext) {
        // fieldContext = {
        //   sceneDescription: String,
        //   presentCharacters: [{ characterId, name, currentActivity, congenitalHexagram }],
        //   currentHour: Number,
        //   weather: String
        // }
        throw new Error('batchGenerateFieldEmbeddings() 为 v2.0 预留接口，尚未实现');
    }

    // ========== 2.5 ★时间窗「钟」纯函数（TD-20261001-T4BUILD · C-2 丙-1）==========
    /**
     * 365 天窗的**截点**（纯函数·可注入时钟）
     *
     * ★存在理由（V-3「锚的锚」）：改前这一段是**内联在 `LocalVectorAdapter.search` 里**的
     *   `const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - N);` ⇒ **无处注入固定时钟**
     *   ⇒ 「固定时钟 + 固定 createdAt 夹具 ⇒ 超窗判据必成立」这条判据**写不出来**。
     *   本函数把"钟"抽出来，`search` 的生产调用**逐字等价**（不改入参、同值）。
     *
     * ★轴声明（★C-2 的正身）：本函数产出的是 **`createdAt`（现实入库轴）** 的截点，
     *   **不是** `spacetime`（游戏历轴）的截点。C-2 的甲案（换轴）/乙案（去窗）**本批不做**
     *   （负责人 2026-10-01 定音：按推荐案 = 丙+丁）。
     *
     * @param {Date} now 当前时刻（生产 = `new Date()`；单测 = 夹具常量）
     * @param {Number} days 窗口天数
     * @returns {Date} cutoff（**新对象**·不改 `now`）
     */
    static windowCutoff(now, days) {
        const cutoff = new Date(now.getTime());
        cutoff.setDate(cutoff.getDate() - days);
        return cutoff;
    }

    /**
     * 超窗判据（纯函数·与 `search` 注入 mongo 的 `createdAt: {$gte: cutoff}` **反命题同构**）
     * @param {Date|String} createdAt 该珠的现实入库时刻
     * @param {Date} now 当前时刻
     * @param {Number} days 窗口天数
     * @returns {Boolean} true = 该珠**会被时间窗挡掉**
     */
    static isOutsideTimeWindow(createdAt, now, days) {
        if (!createdAt) return false;   // 缺键 ⇒ mongo `$gte` 不命中该文档的条件也不成立（与 `find` 同侧回避）
        return new Date(createdAt).getTime() < this.windowCutoff(now, days).getTime();
    }

    // ========== 3. 余弦相似度计算 ==========
    static cosineSimilarity(a, b) {
        if (!a || !b || a.length !== b.length) return 0;
        let dotProduct = 0;
        let normA = 0;
        let normB = 0;
        for (let i = 0; i < a.length; i++) {
            dotProduct += a[i] * b[i];
            normA += a[i] * a[i];
            normB += b[i] * b[i];
        }
        if (normA === 0 || normB === 0) return 0;
        return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
    }

    // ========== 4. 本地 Top-K 检索（委托给适配器） ==========
    static async localTopK(queryVector, candidates, k = 3) {
        const scored = candidates.map(c => ({
            id: c.id,
            record: c.record,
            score: this.cosineSimilarity(queryVector, c.vector)
        }));
        scored.sort((a, b) => b.score - a.score);
        return scored.slice(0, k);
    }

    // ========== 5. 向量检索（委托给适配器，带超时保护） ==========
    /**
     * @param {string} characterId - owner 过滤生效时不消费；否则作 `characterAnchor.characterId` 回退键
     * @param {Array<number>} queryVector - 查询向量（真库向量为 1024 维）
     * @param {number} k - Top-K
     * @param {Object} filters - 真消费键（适配器 `:70-99`）：`ownerType`/`ownerId`（★两键齐备才生效）·
     *   `timeWindowDays`（`:78`）· ★`gameId`/`saveId`（**两键齐备才加过滤**·半组键 = 两条都不加·
     *   见 `LocalVectorAdapter.search` 内注释）· `timeoutMs`（本方法 `:238`）·
     *   ★`authorityField`（TD-20261007-AURALAYER-BING 丙案）：**仅 `ownerType==='scene'` 且显式给出时**生效，
     *   用它替换 `ownerId` 那一枚**面键的字段名**（如 `'spacetime.sceneId'`）；缺省 = `'ownerId'`（旧行为）。
     */
    static async searchVectors(characterId, queryVector, k = 3, filters = {}) {
        const timeoutMs = filters.timeoutMs || 8000;
        const timeout = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Embedding query timeout')), timeoutMs)
        );
        return Promise.race([this._adapter.search(characterId, queryVector, k, filters), timeout])
            .catch(err => {
                Logger.warn('[Embedding] 向量检索超时或失败，降级返回空数组:', err.message);
                return [];
            });
    }

    // ========== 6. API 可用性检查 ==========
    static async checkAvailability() {
        try {
            await this.getEmbedding('测试');
            return true;
        } catch (e) {
            Logger.warn('[Embedding] API 不可用:', e.message);
            return false;
        }
    }

    // ========== 7. 适配器管理 ==========
    static setAdapter(adapter) {
        if (!(adapter instanceof VectorAdapterInterface)) {
            throw new Error('适配器必须继承 VectorAdapterInterface');
        }
        this._adapter = adapter;
    }

    static getAdapter() {
        return this._adapter;
    }

    // ========== 8. 带重试的单次调用 ==========
    static async _callWithRetry(fn, retries = EMBEDDING_CONFIG.maxRetries) {
        let lastError;
        for (let i = 0; i < retries; i++) {
            try {
                return await fn();
            } catch (e) {
                lastError = e;
                // ★四层史书 v3 B8：4xx 客户端/鉴权错误（除 408 超时、429 限流）重试无意义 ⇒ 立即抛出，不再每次白等 1s+2s
                const _st = e && e.response && e.response.status;
                if (_st && _st >= 400 && _st < 500 && _st !== 408 && _st !== 429) {
                    e.httpStatus = _st;
                    throw e;
                }
                if (i < retries - 1) {
                    const delay = EMBEDDING_CONFIG.retryDelayMs * Math.pow(2, i);
                    Logger.warn(`[Embedding] 第 ${i + 1} 次重试，等待 ${delay}ms`);
                    await this._sleep(delay);
                }
            }
        }
        throw lastError;
    }

    static _resetAuthCircuitForTest() {
        EmbeddingUtil._authCircuit.clear();
    }

    static _sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

// 默认使用本地余弦适配器
EmbeddingUtil._adapter = new LocalVectorAdapter();
EmbeddingUtil._authCircuit = new Map();

module.exports = EmbeddingUtil;
