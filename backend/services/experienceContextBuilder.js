const EmbeddingUtil = require('../utils/embedding');
const { ChronicleV2 } = require('../models');
const Logger = require('../utils/logger');
const Crypto = require('crypto');
// ★TD-20261005-AURAFALLBACK-P2 批 B：只为**读**来源链与"上次解析轨迹"（判据行在 `utils/aiConfigResolver.js`；
//   ★此处**不反推来源**——反推 = 猜）。★它无副作用：`require` 不建连、不发查询、不写日志。
const AIConfigResolver = require('../utils/aiConfigResolver');
const ChronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
const xiangshuField = require('./xiangshuField');
const ObjectModel = require('../models/object');
const { diffInYears } = require('../config/time-hierarchy');
const { normalizeGameTime } = require('../utils/timeNormalizer');
// ★TD-20261016-EXACTKEYWORD：逐片段转义（`utils/string.js:8` 既有件·**直接复用**）。
//   ★为什么必需：片段作 `$regex` 用时裸带元字符 ⇒ ①`星落镇|` 的空分支 = 召回全库（实测 count=100122）；
//     ②`星落镇(` 直接抛错 ⇒ catch ⇒ 静默零召回（那是**另一件事**·见本档红线登记·本批不动）。
const { escapeRegExp } = require('../utils/string');

// ══════════════════════════════════════════════════════════════════════════════════════════
// ★TD-20261005-AURALAYER-P2 · 场景象层四针的**限流埋点**（P2 施工手·小地道）
//
// 为什么在这里（而不是 `Logger.debug`）：★本仓旧病 = `Logger.debug` **生产不落盘**
//   （`INV-20261001-WHENTRIGGER` Q-7 逐字：「`:315` 的 `Logger.debug` 生产不落盘 ⇒ "改完有没有效"只能靠
//    `condensedFrom` 反推」）⇒ 本批**一律走本仓成法 `probe(...)`**（`utils/probeLogger.js`：console 实时
//    + 集中落盘 `backend/logs/guanwai-probes.log`，`[观外实测][<针名>]` 前缀可 grep）。
//
// ★"轮"的口径（限流怎么做的·**写出来以便反核**）：**同 针名 × 同 saveId，60 s 时间桶内只留首条**
//   （`AURA_PROBE_WINDOW_MS`）。桶内被抑制的条数**不静默丢**：计入**下一条**针文的 `限流抑制=N`。
//   ⇒ 每 saveId 每轮每针 ≤ 1 行（最坏 5 行/分钟/saveId），**刷不爆**且**数不丢**。
//
// ★失效静默（照 `:249`/`:472` 既有体例）：`require` 失败 / `probe` 抛 / `probe` 不是函数
//   （单测里 `jest.mock('../utils/probeLogger')` 的工厂可能只给 `probe`）⇒ 全吞，**埋点永不阻塞主流程**。
//
// ★★TD-20261005-AURAFALLBACK-P2 · 批 B/C 备注（负责人 **2026-10-05** 裁：
//   「**嗯，先用 b 和 c，记得做好埋点和备注，后续可能会修改**」）
//   ★**来源链的单一权威在哪**：**不在本档**——在 `utils/aiConfigResolver.js` 的
//     `EMB_CFG_SOURCE_CHAIN`（声明）+ 同档 `getEmbeddingConfig` 内的**同序 if 链**（实现）。
//     本档**只读**（`AIConfigResolver.lastEmbeddingTrace`），★**绝不在调用点反推来源**（反推 = 猜）。
//   ★**回退方式**：见 `aiConfigResolver.js` 顶部备注两条（①保持默认开关 = 零取用面；②删链常量与第 ④ 级分支）。
//     ★本档要回退的只有 `级=${_auraCfgLevel}` 这一格 + 顶部那句 `require`（删两处即可，零行为影响）。
//   ★**未来若改成 A（带身份·按 `saveId` 恢复 `userId`）要动哪几处**（一句索引）：
//     ① `aiConfigResolver.js` 的 `getEmbeddingConfig`（形参加 `saveId` 线索/改 `EMB_CFG_SOURCE_CHAIN`）；
//     ② 本档 `_auraLayerForScene` 的调用点 `:610`（把**已经在手**的 `saveId` 透传下去）；
//     ③ `utils/embedding.js:163` 的 `getEmbedding(text, aiConfig, userId)` 形参表。
//     ★先例照 `SharedContextBuilder.js:140-142`（TD-QIANLONG-EMB-1：同一句报错，**靠透传 userId** 治好的）。
// ══════════════════════════════════════════════════════════════════════════════════════════
const AURA_PROBE_WINDOW_MS = 60000;
const _auraProbeWindow = new Map();   // `${针名}|${saveId}` → { at, suppressed }
function _auraProbe(point, saveId, message) {
    try {
        const { probe } = require('../utils/probeLogger');
        if (typeof probe !== 'function') return;
        const key = `${point}|${saveId || '-'}`;
        const now = Date.now();
        const prev = _auraProbeWindow.get(key);
        if (prev && now - prev.at < AURA_PROBE_WINDOW_MS) { prev.suppressed += 1; return; }
        const suppressed = prev ? prev.suppressed : 0;
        if (_auraProbeWindow.size > 400) _auraProbeWindow.clear();   // 界：防无界增长（清空只影响一轮计数）
        _auraProbeWindow.set(key, { at: now, suppressed: 0 });
        probe(point, `${message} 限流窗=${AURA_PROBE_WINDOW_MS / 1000}s 限流抑制=${suppressed}`);
    } catch (_) { /* 埋点静默 */ }
}

// ══════════════════════════════════════════════════════════════════════════════════════════
// ★TD-20261016-EXACTKEYWORD · `_extractKeywords` 判据常量（**只读**·无 IO/无副作用）
//
// 病根（实取）：`input.match(/[\u4e00-\u9fa5]+|\d+/g)` 把**整段中文串成一个片段** ⇒ 当 `$regex` 时
//   **只有"整段连续出现"才命中**。`placeNameScanner.js:9-20` 的**历史沿革段**逐字留痕过同一根：
//   「（当时）拿它当正则去搜珠 = **恒零命中**（"玩家问地名，AI 什么都没查到"的第一断）」。
//   ★**订正（P4 收口·D4）**：那条"恒零"理由**已由本批修掉**（不再成立）；`placeNameScanner`
//     今天的正当理由**与分词器无关** = 「**长名优先 + 占位屏蔽**」（治包含关系误命中）。
//
// ★同函数 ≠ 同后果（离昭锁位·2026-10-16 实取·必须逐条守）：
//   · `_exactLayer:177`（**角色层**）— **真病 0/11**（比对 `yaoChange.condensedText` /
//     `encounter.interactionSummary` / `encounter.observerName`，**不含玩家原话**）
//     ⇒ 本批的**收益面**（真库 `mem_1791850758838_1837` 11 条真实输入：0/11 → 10/11）。
//   · `_exactLayerForScene:567`（**场景层**）— **11/11 命中**：场景珠**逐字存了玩家原话**
//     ⇒ 命中 = **自引用** ⇒ ★改它**召回收益≈0**（本批只做"同函数判据统一"·**不宣称收益**）。
// ══════════════════════════════════════════════════════════════════════════════════════════

/**
 * ★单片段长度上限（防"500 位数字 ⇒ 500 字正则进库"）。
 * ★**P4 收口实测**：中文滑窗片段**恒 2 字** ⇒ 本上限**只对数字支生效**；
 *   ★两个真实档 59 条真实输入里 **数字 run 个数 = 0**（最长中文 run = 23 字）
 *   ⇒ 这条是**纯防御**（合成输入 `'9'×500` 是可构造的，真库今天没有）。
 * ★取 64 的依据：与片段数上限（32）同量级（≈ 2×32），把单条 `$regex` 长度压在 O(10²)。
 */
const EXACT_KEYWORD_FRAG_MAX_LEN = 64;
/**
 * ★片段总数上限：**先全扫 → 再按出现顺序截断**（★不许在生成循环里 `break`·照 PLACE-SCAN §2.4 已定纪律）
 *
 * ★**P4 收口实测（口径写明以便复算）**：输入 = `thought-prompts.log` 的【玩家说】行
 *   按 `saveId+输入` 去重；片段数 = **收口后（已剔通名）·截断前**。
 *   · **触顶 4/59**（两个真实档：新档 11 + 旧档 48）；全日志去重口径 4/66；★**新档 11 条 = 0 触顶**。
 *     ★反核记的 **4/64** 分母**对不上·仓内不可复现**（4 条明细逐字同：**38/35/38/42 → 32**）。
 *   · ★**已知代价（登记·不许当没发生）**：**长输入尾部实体被截** —— 4 条里有一条（旧档）丢掉的
 *     正是输入里**明写的** `合欢`/`欢宗`（丢 `合欢,欢宗,宗和,和陆,主曾,曾经,经有,有过,过缘,缘份`）。
 *   · 取值依据（**n=59 · 两个真实档**）：片段数 **min = 2 · p50 = 13 · p90 = 25 · max（截断前）= 42**
 *     ⇒ 32 覆盖 **55/59 ≈ 93.2%**；32 片段 ⇒ 单条 `$regex` ≈ 95 字（32×2 + 31 个分隔符）。
 *     ★这是"**召回面 vs 正则成本**"的**取舍**，**不是**"32 有理论最优"。
 *     （★先前的 `p50=10/p90=24` 是**全日志去重 66 条·截断后**口径 —— **已订正**为上面的真实档口径。）
 *   · ★将来若治"尾部实体被截"：**不是抬上限**，而是按**实体/专名优先重排**（位置已在 `_extractKeywords` 留好）。
 */
const EXACT_KEYWORD_MAX = 32;

/**
 * ★通名停用词表（**保守初版**·逐条带理由）。
 * ★为什么要有：二字滑窗会把「什么/自己/的人/不是」这类虚词一起滑出来 ⇒ 误召回（离昭实测 15.5%）。
 * ★纪律：停用词只做"**降权/剔除**"；★"全被剔光怎么办"在施工令里**两处互相冲突**
 *   （A-3「全被剔光 ⇒ 回退保留原片段」 vs B-3「纯虚词输入 ⇒ 产出空」）⇒ 本批**判 B-3 胜**（默认不回退），
 *   ★A-3 的口保留在类静态 `EXACT_KEYWORD_ALL_STOPWORD_FALLBACK`（默认 `false`·单测 K3 两义都锚）。
 * ★保守初版口径：**宁少勿多**（多剔 = 漏召回；少剔 = 多召回）。下列每条均为 2 字（与滑窗同长才会命中）。
 *
 *   · 疑问 / 虚指：`什么` `怎么` `是否` （`到底` `究竟` 属追问语气·见下）
 *   · 时间 / 程度 / 模态虚词：`现在` `已经` `一直` `真的` `可能` `应该` `可以`
 *   · 指代 / 结构助词 / 否定：`自己` `的人` `这个` `那个` `一个` `我没` `不是`
 *   · 认知 / 转述：`知道` `觉得` `认为` `看来` `听说`
 *   · 逻辑连接：`因为` `所以` `但是` `如果` `虽然` `然后`
 *     （★施工令原文里还有一个疑似误录项 `因中`：**零实义**；P4 收口按反核裁定**已剔除**
 *      —— 本表自身的纪律是"**逐条带理由**"，而 `因中` 无理由可给。★消费方若仍要它，另批加回并补理由。）
 *   · 语气 / 追问：`只是` `还有` `没有` `到底` `究竟`
 */
const EXACT_KEYWORD_STOPWORDS = new Set([
    '什么', '怎么', '现在', '知道', '自己', '的人', '不是', '我没', '只是', '可以',
    '一个', '这个', '那个', '是否', '还有', '没有', '觉得', '认为', '应该', '可能',
    '真的', '一直', '已经', '因为', '所以', '但是', '如果', '虽然', '然后',
    '看来', '听说', '到底', '究竟',
]);

/**
 * ★针④-B 的 `静态兜底env` 读数：`utils/embedding.js:174` 的 `EMBEDDING_CONFIG.apiKey`
 *   （= `config.embedding.apiKey` = **模块加载期冻结**的 `process.env.SILICONFLOW_API_KEY`，`config/index.js:47`）。
 *   ★它让「解析器（针④-A）返 `null`」与「这一支其实还有 key（走静态兜底）」两形态可判——
 *   只报 `有/无`，**绝不打印 key 本身**；取不到则 `?`（不猜）。
 */
function _staticEmbeddingKeyState() {
    try {
        const cfg = require('../config');
        return cfg && cfg.embedding && cfg.embedding.apiKey ? '有' : '无';
    } catch (_) { return '?'; }
}

/**
 * ExperienceContextBuilder 三层漏斗检索
 * 
 * 职责：
 * - 从"查标签"到"观气质"的检索范式迁移
 * - 第一层：精确匹配（言语触发）
 * - 第二层：象的匹配（场域触发，本地余弦计算）
 * - 第三层：LLM 兜底（大模型观）
 * - 【v2.0 预留】第四层：场态解算（先天相合，后天相应）
 * 
 * 【Phase 3 新增】
 * 禁用 $vectorSearch，全部使用 EmbeddingUtil.searchVectors()（委托给 LocalVectorAdapter）
 */
class ExperienceContextBuilder {

    /**
     * ★TD-20261016-EXACTKEYWORD · **回滚口**（照 `CharacterAgent.js:619 ENABLE_ONDEMAND_PLACE_FACTS` 先例）：
     *   · `'window'`（默认）= 二字滑窗 + 通名停用词 + 逐片段转义 + `maxKeywords` 上限；
     *   · `'legacy'` = **逐字回旧实现**（`input.match(/[\u4e00-\u9fa5]+|\d+/g)` → 滤 `length>=2` → `join('|')`）
     *     ⇒ 判据/出参**逐位回旧版**（单测锚 6 `K6` 自主守这一支）。
     * ★放在**类静态**（而不是模块常量）的理由：必须**可被单测切换**（回滚口要有自主锚），
     *   而模块 `const` 在测试进程里改不动。
     */
    static EXACT_KEYWORD_JUDGE = 'window';

    /**
     * ★A-3/B-3 冲突调和口（**默认关**＝判 B-3 胜）：
     *   · `false`（默认）：整条输入**全是虚词** ⇒ 产出**空**（`_exactLayer` 短路 ⇒ 不发查询）；
     *   · `true`：按施工令 A-3 原文 ⇒ **回退保留原片段**（把 `什么/怎么` 当关键词）。
     * ★这不是第二个"判据开关"：它**只**决定"纯虚词输入"这一格，且默认值即本批判定的语义。
     * ★★**P4 收口·反核裁定（2026-10-16）**：反核**判默认 `false` 恰当** —— 理由：回退会把
     *   `什么/怎么` 这类虚词**直接放进 `$regex`** = 把停用词表要杀的噪声又放回来；
     *   而本层**无相关度排序**（只有 `spacetime` 降序）⇒ 噪声会**真挤掉名额**（`limit(3)`）；
     *   ★A-3 的口保留（想回 A-3 语义只翻本常量·零改判据）。
     */
    static EXACT_KEYWORD_ALL_STOPWORD_FALLBACK = false;

    /**
     * 三层漏斗：构建角色的经历上下文
     * 
     * @param {String} characterId - 角色 ID
     * @param {Object} sceneContext - 场景上下文
     *   { sceneId, sceneName, description, atmosphere, historicalAura, currentDate, hour }
     * @param {String} playerInput - 玩家输入（用于第一层精确匹配，可选）
     * @param {String} userId - 用户 ID（供 Embedding 读取配置）
     * @param {String} gameId - 游戏 ID（v2.0 新增，供 xiangResonance 使用）
     * @param {String} saveId - 存档 ID（v2.0 新增，供 xiangResonance 使用）
     * @param {Object} sceneYaoProfile - 场景卦象侧写（v2.0 新增，供象数召回使用）
     *   { hexagram, symbol, auraSignature: { element } }
     * @returns {Object} { sources: { exact, aura, fallback, xiang, final }, experiences: [...] }
     */
    static async build(characterId, sceneContext, playerInput = null, userId = null, gameId = null, saveId = null, sceneYaoProfile = null) {
        const layers = { exact: [], aura: [], fallback: [], xiang: [], final: [] };

        try {
            // === 第一层：精确匹配（言语触发） ===
            if (playerInput && playerInput.length > 0) {
                try {
                    // ★TD-20260929-EXACTGATE（①接线）：把 `saveId` 传下去 —— 本层候选**原本跨档**。
                    //   ★缺省（上游不传）⇒ 形参为 `null` ⇒ 条件闸**不加** ⇒ 旧行为逐位不变。
                    layers.exact = await this._exactLayer(characterId, playerInput, saveId);
                } catch (e) {
                    Logger.warn('[ContextBuilder] 精确匹配失败:', e.message);
                }
            }

            // === 第二层：象的匹配（场域触发） ===
            const needAura = layers.exact.length < 3 || sceneContext?.historicalAura;
            if (needAura) {
                try {
                    layers.aura = await this._auraLayer(characterId, sceneContext, userId, sceneYaoProfile, gameId, saveId);
                } catch (e) {
                    Logger.warn('[ContextBuilder] 象的匹配失败:', e.message);
                }
            }

            // === v3.0 第四层：象数共振（卦象召回） ===
            if (gameId && saveId && sceneYaoProfile?.hexagram) {
                try {
                    layers.xiang = await this._xiangLayer(gameId, saveId, sceneYaoProfile);
                } catch (e) {
                    Logger.warn('[ContextBuilder] 象数共振失败:', e.message);
                }
            }

            // === 第三层：LLM 兜底 ===
            const total = layers.exact.length + layers.aura.length;
            if (total === 0 && sceneContext?.historicalAura) {
                try {
                    layers.fallback = await this._fallbackLayer(characterId, sceneContext);
                } catch (e) {
                    Logger.warn('[ContextBuilder] 兜底层失败:', e.message);
                }
            }

            // === 【v2.0 哲学纲领预留】第四层：场态解算（先天相合，后天相应）===
            // 用途：将玩家后天态向量纳入场态解算，影响 AI 的回应气质
            // 场景：玩家在坊市沉默良久，后天态变了，次日 AI 解场时自然带出"眼神微变"
            // 当前状态：接口预留，返回空数组
            // 启用条件：player acquired state tracking 系统上线
            // layers.fieldState = await this.buildFieldStateContext(characterId, sceneContext);

            // === 合并去重 ===
            const seen = new Set();
            for (const record of [...layers.exact, ...layers.aura, ...layers.fallback, ...layers.xiang]) {
                if (record && !seen.has(record.entryId)) {
                    seen.add(record.entryId);
                    layers.final.push(record);
                }
            }

            // === 按时间距离压缩 ===
            const compressed = layers.final.map(r =>
                this._compressByTimeDistance(r, sceneContext?.currentDate)
            );

            return { sources: layers, experiences: compressed };

        } catch (err) {
            Logger.error('[ContextBuilder] 构建经历上下文失败:', err.message);
            throw err;
        }
    }

    // ===== 第一层：精确匹配 =====
    // ★TD-20260929-EXACTGATE（②加参数）：`saveId = null` —— 与同族四兄弟同形
    //   （`_exactLayerForScene(sceneId, playerInput, gameId = null, saveId = null)` 等）。
    static async _exactLayer(characterId, playerInput, saveId = null) {
        const keywords = this._extractKeywords(playerInput);
        if (!keywords) {
            // ★TD-20261016-EXACTKEYWORD 哨点（**短路支也必须留读数**·恒打含 0）
            this._exactKeywordProbe('角色', playerInput, keywords, 0, saveId);
            return [];
        }

        const query = {
            'characterAnchor.characterId': characterId,
            $or: [
                { 'yaoChange.condensedText': { $regex: keywords, $options: 'i' } },
                { 'encounter.interactionSummary': { $regex: keywords, $options: 'i' } },
                { 'encounter.observerName': { $regex: keywords, $options: 'i' } }
            ]
        };

        // ★TD-20260929-EXACTGATE（③条件闸·照同文件 `_exactLayerForScene` 的 `if (saveId) query.saveId = saveId;` 先例）：
        //   ★先例行号：**本令起手实读时在 `:477`**（令头记的就是它）；本令在其上方新增 12 行 ⇒ **先例现下漂到 `:489`**。
        //   **为什么在这里**：本层候选原本**跨档**（真库 49,800 颗带 `characterAnchor.characterId` 的珠里，
        //     本档只占 ≈4,960 ⇒ 跨档占比 90%）⇒ 排序头部被同文副本占满。
        //   **不取=读不回**（缺 `saveId`）：缺档是"上游没给"，**不是**"要过滤" ⇒ 缺省时**不加**键 ⇒ 旧行为逐位不变。
        if (saveId) query.saveId = saveId;

        // ★★登记（P4 收口·D3·**口径订正**）：本层 **无相关度排序** —— 只有 `spacetime` 降序。
        //   ★实取（新档 11 条·真实现三字段口径）：
        //     · 「陆宗主，你可知道轩辕天都的情况？」⇒ **池 2 · 回 2**，含 `轩辕天都` 的珠 **rank 2 被召回**
        //       （★离昭 #13 记的"3 颗·垫底"**在本口径下不复现**）。
        //     · ★但**结构风险仍在**：「这星落镇的近况，你可知道？」等 4 条 ⇒ **池 4 · 回 3**
        //       —— 含 `轩辕天都` 的那颗正好 **rank 4，被 `limit(3)` 切掉**。
        //   ⇒ ★多召回的"收益"与"挤掉相关的旧珠"是**同一枚硬币**；本批**未改**排序/阈值/上限（只改切词判据）。
        const records = await ChronicleV2.find(query)
        .sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1 })
        .limit(3)
        .lean();
        // ★TD-20261016-EXACTKEYWORD 哨点（**出参出来后**打·恒打含 0）——★只加观测，不改任何语义
        this._exactKeywordProbe('角色', playerInput, keywords, records.length, saveId);
        return records;
    }

    // ===== 第二层：象的匹配（v1.2 核心 · 本地版） =====
    /**
     * ★TD-20260929-ADAPTER（乙案）：**按内容去重**（消费端）。
     *   ★**两处位置不同**（判例 ⑥-8 的同型温床：**同一条注释不得描述两个位置**）：
     *   · **另 4 处**（`_auraLayer` / `_auraLayerForScene` / `_auraLayerForObject` / `_auraLayerForPlayer`）
     *     = **打分之后、取 Top-3 之前**
     *     （`searchResults` 已按 `score` 降序 → 去重 → `threshold = 0.6` → 排序 → `slice(0,3)`）；
     *   · **世界层 `_auraLayerForWorld`** = **取 `entryId` 之前、二次查询之前**（适配器已 `slice(0,3)` → 去重 →
     *     取 `entryId` → 二次查询 → `records.slice(0,3)`）。
     *   ★两处**共同点**：都在**打分（余弦）之后**（⇒ 不改变排序语义）；★**不同点**：世界层那边
     *     去重可能把"适配器给的 3 条"缩成 1~2 条 ⇒ 语义是"**二次查询最多放行 3 个不同内容**"。
     *   ★**行号纪律（2026-09-29 P2 收尾）**：本注**不再写死行号**——因为本注自身的增删会**下漂**它引用的行号
     *     （本趟已因此错一次）⇒ 一律以**函数名**作锚；需要绝对行号时**现读**（④-22：读数须可复算）。
     *
     * ★**去重键 = 向量内容指纹**（`auraField.embedding.vector` 全维度 · 逐位 `sha1`），
     *   **不是** `entryId`，也**不是** `summary`：
     *   · 病相本身是"**同一向量内容**在候选池里有多份"（真库：world 441 = 63 内容 × 7 档，
     *     同内容 **7 份向量逐位相同**；character 668 = 137 内容 / 59 个各 **10 份**）
     *     ⇒ 键必须是**内容**；用 `entryId` 去重对"同内容多份"**恒不生效**（每份 entryId 各不相同）。
     *   · 内容等价类的定义与评估档**逐字同口径**：`INV-20260929-ADAPTER §二`
     *     「内容等价类 = 1024 维 float64 向量**逐位 SHA1**」⇒ 收口候选池（甲）与去重（乙）**同一把尺**。
     *   · `summary` 不作键：`summary` 是**叙事文本**（可能与向量不同源、可空），用它当身份是
     *     `④-43`「拿截断串当身份」的同型错。
     * ★**兜底键**：向量缺失时退到 `entryId`（**不是**"去重不掉就当没做"——真库带向量珠的
     *   `auraField.embedding.vector` 无缺失，此支只为形状健壮性；★它只去掉同 entryId 的重复项）。
     * ★**保留序**：入参已按 `score` **降序**（适配器 `:98` 已排序；`:1501` 又排一次）
     *   ⇒ **首见即最高分** ⇒ 保留首见（`sort` 是稳定排序 ⇒ 同分时保候选序）。
     * ★★**批内实测读数（不是推断·P0 追加要求）**：真库上把"甲单独（收档·不去重）"与"甲+乙"两组
     *   读数**分列实跑**后，**两层 58 个档/组合（world 7 + character 51）无一档因乙而变**：
     *   · `world`（7 档）：甲单独 = 甲+乙 = `{3:7}`（自身向量）与 `{3:1400}`（200 随机向量 × 7 档）
     *   · `character`（51 组合）：甲单独 = 甲+乙 = `{2:1, 3:50}`（自身向量）与 `{2:200, 3:10000}`（200 × 51）
     *   ⇒ **乙在真库当前形态下"不改这两个面的出参"**（这也说明销号判据 V-1 的读数**全部由甲承担**）。
     *   依据（结构事实）：甲之后候选池已收窄到**单一存档**，而真库**每档每内容只有 1 份**
     *   （副本是**跨档**的）⇒ 档内不存在"同内容多份"⇒ 去重无事可做。
     *   ★乙**仍有独立可测面**（见 `worldxiang-aura-callshape.test.js` **E 族**：同档同内容夹具），
     *   但它守的是"甲收档之后仍可能出现的同档重复"（如同一存档内 `sync`/物化重写、或两个不同
     *   `ownerId` 的珠共享同一向量）——★**这些形态今天在真库上不存在**（0 例）⇒ 只作**防御**，
     *   **不得**在回执里写成"乙带来了读数的改善"（③-7）。
     */
    static _dedupeByContent(items) {
        if (!Array.isArray(items) || items.length <= 1) return items || [];

        const seen = new Set();
        const kept = [];
        for (const item of items) {
            const raw = item?.record?.auraField?.embedding?.vector;
            const vec = Array.isArray(raw) && raw.length > 0 ? raw : null;
            let key;
            if (vec) {
                // 逐位指纹：与评估档"内容等价类 = 向量逐位 SHA1"同口径
                key = `v:${Crypto.createHash('sha1').update(vec.map(Number).join(',')).digest('hex')}`;
            } else {
                // 兜底：无向量 ⇒ 退到 entryId（只去同 entryId 重复项）
                key = `e:${item?.record?.entryId}`;
            }
            if (seen.has(key)) continue;
            seen.add(key);
            kept.push(item);
        }
        return kept;
    }

    static async _auraLayer(characterId, sceneContext, userId = null, sceneYaoProfile = null, gameId = null, saveId = null) {
        // 1. 构建场景气质描述
        const sceneAura = this._buildSceneAura(sceneContext, sceneYaoProfile, sceneContext?.currentDate);

        // 2. 生成场景向量指纹
        let sceneVector = null;
        try {
            sceneVector = await EmbeddingUtil.getEmbedding(sceneAura, null, userId);
        } catch (e) {
            Logger.warn('[ContextBuilder] Embedding API 失败，降级为精确匹配:', e.message);
            return [];
        }

        // 3. 使用适配器进行向量检索（本地余弦计算）
        // ★TD-20260929-ADAPTER（甲·配套）：把 `gameId`/`saveId` 传上 —— 本层候选原本**跨档**
        //   （真库 668 = 137 内容 / 59 个各 10 份跨档副本）⇒ top-3 被同分副本占满 ⇒ 逐档重放 35/51 档得 0。
        //   ★缺省（上游不传）⇒ 两键为 `null` ⇒ 适配器**两条都不加** ⇒ 旧行为逐位不变。
        let searchResults = [];
        try {
            searchResults = await EmbeddingUtil.searchVectors(
                characterId,
                sceneVector,
                10,  // 多取一些，用于 auraSignature 交叉验证
                { timeWindowDays: 365, gameId, saveId }  // 默认只看最近一年，可配置
            );
        } catch (e) {
            Logger.warn('[ContextBuilder] 向量检索失败:', e.message);
            return [];
        }

        if (searchResults.length === 0) {
            // ★TD-20261001-T4BUILD（C-2 丙-1·定音 2026-10-01）：「**时间基准不一致**」的**响亮告警**。
            //   ★**空池信号恒打·含 0**（照 `promptAssembler.js:623` 的 `潜龙-消费-大势` 体例）。
            //   ★要响亮的那件事：本层召回窗吃的是 **轴②现实入库轴**（`embedding.js:79` `new Date()` ⇒ `createdAt`），
            //     而本仓既有权威句说的是 **轴①游戏历轴**（`spacetime`）——
            //       · `会典/封珠即凝_辰珠展开态架构.md:61`「时间基准 = 游戏内时间（spacetime 历法）……非现实时间」
            //       · `config/time-hierarchy.js:198-201`（雷 2026-09-13 定音）「珠子算的是游戏的时间线，不是现实时间」
            //       · `config/time-hierarchy.js:256-258`（雷 2026-09-17 定音）「现实时间我们不要混入游戏内」
            //       · GW-20260817-015（雷 2026-08-18）「演化以游戏时间为基准」
            //     ⇒ 同一颗珠"算不算新鲜"取决于两条不同的钟；★**两者从未在同一处对质过**。
            //   ★本批**只响亮、不改轴**（甲案换轴 / 乙案去窗 = 本批不做·T4 设计稿 §三推荐案 = 丙-1 + 丁）。
            //   ★**报告器不是锚**（④-38：契约面不得依赖埋点面）。
            try {
                const { probe } = require('../utils/probeLogger');
                probe('象-消费-角色层', `池=0 窗天=365 轴=createdAt(现实入库轴) 权威轴=spacetime(游戏历轴)`
                    + ` ★时间基准不一致 gameId=${gameId || '-'} saveId=${saveId || '-'} owner=characterAnchor:${characterId || '-'}`);
            } catch (_) { /* 埋点静默 */ }
            return [];
        }

        // ★TD-20260929-ADAPTER（乙）：按**内容（向量指纹）**去重 —— 挡"同一内容多份副本占满 top-3"
        //   这一形态；在**打分之后、取 Top-3 之前**（★不在 `find` 侧截断·不用 `limit`）。
        searchResults = this._dedupeByContent(searchResults);

        // 4. 过滤相似度阈值（<0.6 的不认为是共振）
        const threshold = 0.6;
        const resonant = searchResults.filter(r => r.score >= threshold);

        // 5. 辅助：auraSignature 标签交叉验证（可选加分）
        for (const item of resonant) {
            const auraMatch = this._matchAuraSignature(
                sceneContext?.aura,
                item.record.auraField?.auraSignature
            );
            // 重新计算加权分数
            item.score = item.score * 0.8 + (auraMatch ? 0.2 : 0);
            item.record._similarity = item.score;
        }

        // 6. 取 Top-3
        resonant.sort((a, b) => b.score - a.score);
        return resonant.slice(0, 3).map(r => r.record);
    }

    // ===== 第三层：LLM 兜底 =====
    static async _fallbackLayer(characterId, sceneContext) {
        // 带缓存控制：同一场景同一时辰只触发一次
        const cacheKey = `${characterId}_${sceneContext?.sceneId}_${sceneContext?.hour}`;
        if (this._fallbackCache?.has(cacheKey)) return [];

        // 当前版本：预留接口，不实际调用 LLM
        // 未来实现：当第一层+第二层均未命中时，调用 LLM 进行深度语义理解
        // 注意：此层触发率应 < 1%，每次调用消耗 token + 延迟

        this._fallbackCache.set(cacheKey, true);
        // 1小时后清除缓存
        setTimeout(() => this._fallbackCache.delete(cacheKey), 3600000);

        return [];
    }

    /**
     * 【v2.0 哲学纲领预留】场态解算上下文构建
     * 
     * 将玩家的后天态（acquired state）作为场态向量的一部分参与检索。
     * 这不是"查找相关经历"，而是"当前场态下，角色的后天形相应如何呈现"。
     * 
     * @param {String} characterId - 角色 ID
     * @param {Object} sceneContext - 场景上下文（包含 playerAcquiredState）
     * @returns {Array} 场态影响记录（用于 prompt 注入时的"身体先于意识"微偏移）
     */
    static async buildFieldStateContext(characterId, sceneContext) {
        // 预留实现：
        // 1. 读取角色的 acquired.yaoOffsets（后天爻位偏移）
        // 2. 读取玩家的 congenital + acquired 状态（如果 playerAcquiredState 存在）
        // 3. 计算"场态势能" = 角色后天态 ⊗ 玩家后天态 ⊗ 场景卦象
        // 4. 返回影响指令（如"眼神微变""足跟下意识内扣"等身体微反应）
        
        // 当前返回空，不阻塞现有三层漏斗
        return [];
    }

    // ===== 工具方法 =====

    /**
     * ★TD-20261016-EXACTKEYWORD · 关键词切分判据（**唯一入口**·角色层 `_exactLayer` 与场景层
     *   `_exactLayerForScene` **共用同一函数** ⇒ 改它两层同时变；★另外三层**不许混批**，见下）。
     *
     * ── 改前（= `'legacy'` 支·逐字保留以便回滚）────────────────────────────────
     *   `input.match(/[\u4e00-\u9fa5]+|\d+/g)` → 滤 `length>=2` → `join('|')`
     *   ⇒ 整段中文 = **1 个片段** ⇒ 当 `$regex` 只有"整段连续出现"才命中（**恒零**的根）。
     *
     * ── 改后（`'window'`）切法 ────────────────────────────────────────────────
     *   ① 中文 run（`[\u4e00-\u9fa5]+`）⇒ **相邻 2 字滑窗**（`run.slice(i, i+2)`·i ∈ [0, len-2]）**去重**；
     *   ② 数字（`\d+`）⇒ **保留原 run**（现码 `:380` 有 `\d+`·**必须保留此支**），但受
     *      **`length >= 2` 门槛**（★D1 甲案·与 legacy 同门槛 ⇒ 单字符数字丢弃）与单片段长度上限约束；
     *   ③ 单字 run ⇒ **丢弃**（现码靠 `length>=2` 过滤；滑窗天然丢弃 ⇒ 该支无需特判）。
     *
     * ── 次序：★专名白名单 > 停用词表 > 滑窗 ────────────────────────────────────
     *   ★**专名白名单本批不做**（只留位置）：正确做法是把 `placeNameScanner` 的专名命中**提到最前**
     *   （离昭 C 判据实测 10/11，与纯滑窗同分 ⇒ 本批无收益，故不做）。
     *
     * ── 空片段禁令（★本批的硬边界）────────────────────────────────────────────
     *   任何空串**不得**进 alternation（尾随 `|` = 空分支 ⇒ `$regex` 召回**全库**）
     *   ⇒ 出口统一走 `_joinKeywordFragments`（内部 `filter(Boolean)` + **逐片段**转义）。
     *
     * @param {String} input 玩家输入
     * @returns {String} `片段|片段|…`（无片段 ⇒ `''`）
     */
    static _extractKeywords(input) {
        // ── ★回滚口：`'legacy'` ⇒ 逐字回旧实现（一字不改，含 `input.match` 原句）──
        if (ExperienceContextBuilder.EXACT_KEYWORD_JUDGE !== 'window') {
            if (!input) return '';
            // 简单分词：提取中文关键词 + 数字
            const words = input.match(/[\u4e00-\u9fa5]+|\d+/g) || [];
            // 过滤单字，拼接为或正则
            const meaningful = words.filter(w => w.length >= 2);
            return meaningful.length > 0 ? meaningful.join('|') : '';
        }

        if (!input) return '';
        const runs = String(input).match(/[\u4e00-\u9fa5]+|\d+/g) || [];
        if (runs.length === 0) return '';

        const raw = [];           // 保序去重（生成阶段**不截断**）
        for (const run of runs) {
            if (/^\d+$/.test(run)) {
                // ② 数字支：保留原 run（★超长 ⇒ 截断 + 哨点留痕在调用方针文里体现为 正则长）
                //   ★★D1 **甲案**（P4 收口·反核判原实现为"未登记的行为漂移"后钉死）：**单字符数字不入片段**
                //     —— 与 legacy 的 `filter(w => w.length >= 2)` **同门槛**（零行为变更）。
                //     理由：legacy 会滤掉 `'1'`；若不滤 ⇒ `'1'`→`'1'`、`'第 1 号'`→`'1'`、`'{2,3}'`→`'2|3'`
                //     ⇒ `$regex` **变宽**（单字片段的召回噪声 + 与旧档行为不一致）。
                //     ★自主锚 = 单测 `K7b`（两档**逐字同**·用判别值·不是"非空"）。
                if (run.length < 2) continue;
                const s = run.length > EXACT_KEYWORD_FRAG_MAX_LEN ? run.slice(0, EXACT_KEYWORD_FRAG_MAX_LEN) : run;
                if (!raw.includes(s)) raw.push(s);
                continue;
            }
            // ① 中文：相邻 2 字滑窗（run 长度 1 ⇒ 循环不执行 ⇒ ③ 单字天然丢弃）
            for (let i = 0; i + 2 <= run.length; i++) {
                const w = run.slice(i, i + 2);
                if (!raw.includes(w)) raw.push(w);
            }
        }
        if (raw.length === 0) return '';

        // 次序位：★专名白名单（本批不做·留位）> 停用词表 > 滑窗
        let ordered = raw.filter((f) => !EXACT_KEYWORD_STOPWORDS.has(f));
        // ★★施工令 A-3（"全被剔光 ⇒ 回退保留原片段"）与 B-3（"纯虚词输入 ⇒ 产出空"）在
        //   **"整条输入全是虚词"**这一点上**互相冲突**（除该点外二者同解）⇒ 本批**判 B-3 胜**：
        //   默认**不回退**（纯虚词 = 无实义 ⇒ 回退就是拿"什么/怎么"当关键词 = 通名误召回本身）。
        //   ★A-3 的回退口**仍在**（类静态 `EXACT_KEYWORD_ALL_STOPWORD_FALLBACK`·默认关）⇒ 想要 A-3 语义只翻它。
        if (ordered.length === 0 && ExperienceContextBuilder.EXACT_KEYWORD_ALL_STOPWORD_FALLBACK) {
            ordered = raw;
        }
        if (ordered.length === 0) return '';
        // ★上限：先全扫 → 再按出现顺序截断（不许在生成循环里 break）
        return ExperienceContextBuilder._joinKeywordFragments(ordered.slice(0, EXACT_KEYWORD_MAX));
    }

    /**
     * ★片段 → `$regex` 并支（**唯一出口**）。
     *   · 每个片段**逐个** `escapeRegExp` **再** `join('|')`
     *     —— ★**不许对整串转义**：那会把 `|` 也转义（`星落|落镇` → `星落\|落镇`）⇒ **恒零**（离昭实测踩过）。
     *   · ★空片段禁令：`filter(Boolean)` 两遍（转义前 + 转义后）⇒ 产出里**不可能**出现 `||` / 首 `|` / 尾 `|`。
     */
    static _joinKeywordFragments(frags) {
        if (!Array.isArray(frags) || frags.length === 0) return '';
        return frags
            .filter((f) => typeof f === 'string' && f.length > 0)
            .map((f) => escapeRegExp(f))
            .filter((f) => f.length > 0)
            .join('|');
    }

    /**
     * ★TD-20261016-EXACTKEYWORD · 哨点（`经历-精确层-判据`）。
     *   ★**只加观测**：不改渲染 / 排序 / `limit(3)` / `needAura` 任何语义。
     *   ★**恒打含 0**（照同族 `象-消费-场景池` 先例）：**无片段（短路）与命中 0 都是链上的一种病**，
     *     必须留下读数（只报命中 ⇒ "没召回"与"没跑"在日志上同形）。
     *   ★针名逐字 = `经历-精确层-判据`；★限流键额外并入 `层`
     *     （`_auraProbe` 键 = `针名|saveId`，同一请求里角色/场景两层同 saveId ⇒
     *      不加 `层` 会把后者压进 60 s 桶 ⇒ **观测缺口**；针文里仍有 `档=<saveId>`）。
     */
    static _exactKeywordProbe(layer, playerInput, keywords, hit, saveId) {
        try {
            const frags = keywords ? String(keywords).split('|').filter(Boolean).length : 0;
            _auraProbe('经历-精确层-判据', `${saveId || '-'}|${layer}`,
                `层=${layer} 输入长=${playerInput ? String(playerInput).length : 0}`
                + ` 片段=${frags} 正则长=${keywords ? String(keywords).length : 0}`
                + ` 命中=${hit} 档=${saveId || '-'}`
                + ` 开关=${ExperienceContextBuilder.EXACT_KEYWORD_JUDGE}`);
        } catch (_) { /* 埋点静默（同 `_auraProbe` 纪律） */ }
    }

    /**
     * v3.0 象数注入：构建带卦象/五行/时辰语义的场景气质描述
     */
    static _buildSceneAura(sceneContext, sceneYaoProfile = null, currentDate = null) {
        const parts = [];
        if (sceneContext?.sceneName) parts.push(sceneContext.sceneName);
        if (sceneContext?.description) parts.push(sceneContext.description);
        if (sceneContext?.historicalAura?.description) {
            parts.push(sceneContext.historicalAura.description);
        }
        if (sceneContext?.atmosphere) parts.push(sceneContext.atmosphere);

        // 3.0 象数注入
        if (sceneYaoProfile?.hexagram) {
            parts.push(`[卦象:${sceneYaoProfile.hexagram}${sceneYaoProfile.symbol ? sceneYaoProfile.symbol : ''}]`);
        }
        if (sceneYaoProfile?.auraSignature?.element) {
            parts.push(`[五行:${sceneYaoProfile.auraSignature.element}]`);
        }
        if (currentDate?.hourName) {
            parts.push(`[时辰:${currentDate.hourName}]`);
        }

        return parts.join(' | ') || '未知场景';
    }

    // ===== v3.0 第四层：象数共振（卦象召回） =====
    static async _xiangLayer(gameId, saveId, sceneYaoProfile) {
        if (!sceneYaoProfile?.hexagram) return [];

        const queryBead = {
            yaoProfile: {
                hexagram: sceneYaoProfile.hexagram,
                wuxing: {
                    palaceElement: xiangshuField.palaceElementOf(sceneYaoProfile.hexagram)
                }
            }
        };

        const result = await ChronicleQueryEngineV2.xiangResonance({
            gameId,
            saveId,
            queryBead,
            options: {
                maxResults: 5,
                minScore: 0.3,
                layers: ['sameHexagram', 'generating', 'yaoPosition', 'complementary']
            }
        });

        if (!result?.beads || result.beads.length === 0) return [];

        // 二次查询：根据 beadIds 获取完整珠子文档
        const beadIds = result.beads;
        const beadIdToScore = new Map();
        if (result.resonanceScores) {
            for (const rs of result.resonanceScores) {
                beadIdToScore.set(rs.beadId, rs.totalScore);
            }
        }

        const records = await ChronicleV2.find({
            _id: { $in: beadIds.map(id => {
                try { return require('mongoose').Types.ObjectId(id); } catch (e) { return id; }
            }) }
        }).lean();

        // 标记象数共振来源和分数
        for (const record of records) {
            const idStr = record._id?.toString?.() || record._id || record.entryId;
            record._source = 'xiang';
            record._xiangScore = beadIdToScore.get(idStr) || 0;
            record._xiangMeta = {
                dominantLayer: result.queryMeta?.dominantLayer || null,
                queryTimeMs: 0,
                totalScanned: result.queryMeta?.totalScanned || 0,
                averageScore: result.queryMeta?.averageScore || 0
            };
        }

        Logger.info(`[ContextBuilder] 象数共振召回: ${records.length} 条, 主导层=${result.queryMeta?.dominantLayer || 'none'}, 均分=${(result.queryMeta?.averageScore || 0).toFixed(3)}`);
        return records;
    }

    // ═══════════════════════════════════════════════════════════
    // Task-SCENE-02 新增：场景视角三层漏斗
    // ═══════════════════════════════════════════════════════════

    /**
     * 场景视角三层漏斗：构建场景的历史上下文
     *
     * 与 build() 的区别：
     * - build(): 角色经历检索（"这个角色经历过什么"）
     * - buildForScene(): 场景历史检索（"这个场景发生过什么"）
     *
     * @param {String} sceneId - 场景 ID
     * @param {Object} sceneContext - 场景上下文
     * @param {String} playerInput - 玩家输入（可选，用于第一层精确匹配）
     * @param {String} userId - 用户 ID（供 Embedding 读取配置）
     * @param {String} gameId - 游戏 ID
     * @param {String} saveId - 存档 ID
     * @returns {Object} { sources: { exact, aura, fallback, xiang, final }, experiences: [...] }
     */
    static async buildForScene(sceneId, sceneContext, playerInput = null, userId = null, gameId = null, saveId = null) {
        const layers = { exact: [], aura: [], fallback: [], xiang: [], final: [] };

        try {
            // === 第一层：精确匹配（玩家输入关键词 → 场景珠子内容） ===
            if (playerInput && playerInput.length > 0) {
                try {
                    layers.exact = await this._exactLayerForScene(sceneId, playerInput, gameId, saveId);
                } catch (e) {
                    Logger.warn('[ContextBuilder] 场景精确匹配失败:', e.message);
                }
            }

            // === 第二层：象的匹配（场景 aura → 历史 aura 共振） ===
            const needAura = layers.exact.length < 3 || sceneContext?.historicalAura;
            if (needAura && sceneContext?.historicalAura) {
                try {
                    layers.aura = await this._auraLayerForScene(sceneId, sceneContext, userId, gameId, saveId);
                } catch (e) {
                    Logger.warn('[ContextBuilder] 场景象的匹配失败:', e.message);
                }
            }

            // === 第四层：象数共振（场景卦象 → 历史同卦象场景事件） ===
            if (gameId && saveId && sceneContext?.sceneYaoProfile?.hexagram) {
                try {
                    layers.xiang = await this._xiangLayerForScene(gameId, saveId, sceneContext.sceneYaoProfile);
                } catch (e) {
                    Logger.warn('[ContextBuilder] 场景象数共振失败:', e.message);
                }
            }

            // === 第三层：LLM 兜底 ===
            const total = layers.exact.length + layers.aura.length;
            if (total === 0) {
                // ★TD-20261001-T4BUILD（C-2 丙-1·定音 2026-10-01）：**场景层空池恒打·含 0**（与角色层那条同族）。
                //   ★要响亮的那件事同一：**召回窗吃现实入库轴（`createdAt`）· 而权威句说游戏历轴（`spacetime`）**
                //     —— 权威句见 `会典/封珠即凝_辰珠展开态架构.md:61` · `config/time-hierarchy.js:198-201/:256-258`。
                //   ★本行**不改变**下面那条既有兜底判据（⑦「不顺手改既有语义」）。
                //   ★**报告器不是锚**（④-38）。
                try {
                    const { probe } = require('../utils/probeLogger');
                    probe('象-消费-场景层', `池=0 窗天=365 轴=createdAt(现实入库轴) 权威轴=spacetime(游戏历轴)`
                        + ` ★时间基准不一致 gameId=${gameId || '-'} saveId=${saveId || '-'} sceneId=${sceneId || '-'}`);
                } catch (_) { /* 埋点静默 */ }
            }
            if (total === 0 && sceneContext?.historicalAura) {
                try {
                    layers.fallback = await this._fallbackLayerForScene(sceneId, sceneContext);
                } catch (e) {
                    Logger.warn('[ContextBuilder] 场景兜底层失败:', e.message);
                }
            }

            // === 合并去重 ===
            const seen = new Set();
            for (const record of [...layers.exact, ...layers.aura, ...layers.fallback, ...layers.xiang]) {
                if (record && !seen.has(record.entryId)) {
                    seen.add(record.entryId);
                    layers.final.push(record);
                }
            }

            // === 按时间距离压缩 ===
            const compressed = layers.final.map(r =>
                this._compressByTimeDistance(r, sceneContext?.currentDate)
            );

            return { sources: layers, experiences: compressed };

        } catch (err) {
            Logger.error('[ContextBuilder] 构建场景经历上下文失败:', err.message);
            throw err;
        }
    }

    // ===== 场景第一层：精确匹配 =====
    // ★TD-20261016-EXACTKEYWORD：本层与角色层 `_exactLayer` **共用** `_extractKeywords` ⇒ **判据同改**。
    //   ★但**后果不同**（离昭 2026-10-16 实取·**不许写成收益**）：场景珠**逐字存了玩家原话**
    //     ⇒ 旧判据在本层 **11/11 命中**（命中 = **自引用**）⇒ ★**改它召回收益≈0**，
    //     本批只做"同一函数判据统一"（同一函数不可能只改一半），收益面**只在角色层**。
    static async _exactLayerForScene(sceneId, playerInput, gameId = null, saveId = null) {
        const keywords = this._extractKeywords(playerInput);
        if (!keywords) {
            // ★TD-20261016-EXACTKEYWORD 哨点（短路支恒打含 0）
            this._exactKeywordProbe('场景', playerInput, keywords, 0, saveId);
            return [];
        }

        const query = {
            ownerType: 'scene',
            ownerId: sceneId,
            // ★★A-16（2026-10-21 真机）：**场景精确层不得把对话原文当客观场景经历**。
            //   旧对话共享珠 ownerType=scene、summary/flesh 逐字含玩家原话；当前输入与旧摘要同词时
            //   （如“我们到了”）会 self-reference 召回旧问句，导演接着旧话写。场景经历只收非 dialogue 珠；
            //   对话记忆走角色记忆/会话通道，不在这里二次消费。
            // ★★A-19（2026-10-21 真机）：旧**移动珠**也不得进 `[场景触发]`——它会把上一程
            //   “从坊市主街来到茶肆”当成当前场景触发，与 `【同行来路】`（这次从野味轩来）打架。
            //   当前行程只由 `journeyHandoff/同行来路` 承载；场景触发不消费移动珠。
            eventType: { $nin: ['dialogue', 'move'] },
            beadType: { $nin: ['dialogue', 'movement'] },
            $or: [
                { summary: { $regex: keywords, $options: 'i' } },
                { flesh: { $regex: keywords, $options: 'i' } },
                { 'yaoChange.condensedText': { $regex: keywords, $options: 'i' } }
            ]
        };

        if (gameId) query.gameId = gameId;
        if (saveId) query.saveId = saveId;

        const records = await ChronicleV2.find(query)
            .sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1 })
            .limit(3)
            .lean();
        // ★TD-20261016-EXACTKEYWORD 哨点（恒打含 0）
        this._exactKeywordProbe('场景', playerInput, keywords, records.length, saveId);
        return records;
    }

    // ===== 场景第二层：象的匹配 =====
    // ★TD-20260929-ADAPTER（甲·配套 S-4 预防性）：增 `gameId`/`saveId` 形参（由 `buildForScene` 下传）。
    //   ★注意（③-7·不许超发）：`scene` 带向量珠真库 = **0** ⇒ 本层**今天恒空**，
    //    传参前后 `auraCount` **均为 0**（零变化）；这是一次"预先收口"（零风险），
    //    ★**不得**写成"场景向量召回已解锁"。
    static async _auraLayerForScene(sceneId, sceneContext, userId = null, gameId = null, saveId = null) {
        // 1. 构建场景气质描述
        const sceneAura = this._buildSceneAura(sceneContext, sceneContext?.sceneYaoProfile, sceneContext?.currentDate);

        // 2. 生成场景向量指纹
        // ★TD-20261005-AURALAYER-P2 针④-B（**调用点**·判据的第 2 行）：
        //   ★★负责人 2026-10-05 原话：「**嗯，可以施工，但我记得 API key，我们存在预设里了**」
        //     ⇒ 本针要回答的正是这一句里**没有说出口的那半句**：**"预设里有 key" 与 "这一支读到了 key" 是两件事**。
        //   ★打的是**这一支的结局**（数，不是猜）：`拿到=是 维度=N` / `拿到=否 错=<异常首 60 字>`
        //     （`Embedding API Key 未配置` = 整条链上无 key；其它 = 拿到了但调用/返回异常）。
        //   ★**不在这里"反推"配置来源**：调用点手上只有 `{apiKey,apiUrl,model,dimensions}`，
        //     从它反推"预设/env/全局 Setting"是**猜**（违"打的是数不是猜"）⇒ 来源由**针④-A**
        //     （`utils/aiConfigResolver.js` 的 `getEmbeddingConfig` 内）打，两行按 `userId` 对读。
        //   ★`静态兜底env` 是**读数**（`config.embedding.apiKey`·模块加载期冻结）——它把
        //     「解析器返 null 但 `embedding.js:174` 仍有兜底 key」与「真的没有 key」分开。
        //   ★本针**零出参影响**（纯读）：不改变下面任何一条判据、不改变 `return []`。
        // ★★TD-20261005-AURAFALLBACK-P2 批 B/C：**"从哪一级拿到的"必须在这一行也看得出来**。
        //   ★批 B 之前，本行只有"拿到=是/否"——**看不出是哪一级给的**（用户自己的预设？env？静态兜底？）。
        //   ★读法（★与 ④-A 行**按 userId 对读**）：
        //     `级` = 配置来源链上命中的那一级（逐字取自 `EMB_CFG_SOURCE_CHAIN` 的 `id`，或 `无`）；
        //     `静态兜底env` = **链之外**那一道 `EMBEDDING_CONFIG.apiKey`（批 C 的对象）的 有/无；
        //     `级=无` + `静态兜底env=有` ⇒ ★**正是"链上没有、但 C 那一道静态兜底接住了"那一格**。
        //   ★`AIConfigResolver.lastEmbeddingTrace`（唯一权威）由解析器在**本支刚那次调用**里写入。
        //   ★本行**零出参影响**（纯读）：不改变下面任何一条判据、不改变 `return []`。
        let sceneVector = null;
        const _auraTextLen = sceneAura ? String(sceneAura).length : 0;
        // ★批 B：本支刚那次解析的**来源级**（读唯一权威，不猜）。取不到则 `?`（不编）。
        const _auraCfgLevel = (() => {
            try { return AIConfigResolver.lastEmbeddingTrace.level || '?'; } catch (_) { return '?'; }
        })();
        try {
            sceneVector = await EmbeddingUtil.getEmbedding(sceneAura, null, userId);
        } catch (e) {
            _auraProbe('象-配置-场景象层支', saveId,
                `拿到=否 维度=- 错=${String(e.message || e).slice(0, 60)}`
                + ` 级=${_auraCfgLevel}`
                + ` userId=${userId || '-'} saveId=${saveId || '-'} 文本长=${_auraTextLen}`
                + ` 静态兜底env=${_staticEmbeddingKeyState()} 降级=return[]`);
            Logger.warn('[ContextBuilder] 场景 Embedding API 失败，降级为关键词匹配:', e.message);
            return [];
        }
        _auraProbe('象-配置-场景象层支', saveId,
            `拿到=是 维度=${Array.isArray(sceneVector) ? sceneVector.length : '-'}`
            + ` 级=${_auraCfgLevel}`
            + ` userId=${userId || '-'} saveId=${saveId || '-'} 文本长=${_auraTextLen}`
            + ` 静态兜底env=${_staticEmbeddingKeyState()} 降级=无`);

        // 3. 使用适配器进行向量检索（Task-SCENE-02: 通过 filters 指定 ownerType='scene'）
        let searchResults = [];
        try {
            searchResults = await EmbeddingUtil.searchVectors(
                sceneId,
                sceneVector,
                10,
                // ★甲·配套（S-4）：同批传 `gameId`/`saveId`（预防性·真库 `scene` 带向量 0 ⇒ 零变化）
                // ★★TD-20261007-AURALAYER-BING（丙案）：`authorityField: 'spacetime.sceneId'`
                //   ⇒ 场景面改用「**事件发生地**」归属，而不是「**归档层**」`ownerId`
                //   （`condenserQueue.js:495-525` 的上达会把珠抬到祖先层 ⇒ `ownerId` 已不是发生地）。
                //   ★本字段**只被 `ownerType==='scene'` 这一支消费**（`utils/embedding.js:84+`），
                //     其余四个 `searchVectors` 消费面不传它 ⇒ 逐字同旧行为。
                { ownerType: 'scene', ownerId: sceneId, authorityField: 'spacetime.sceneId', timeWindowDays: 365, gameId, saveId }
            );
        } catch (e) {
            Logger.warn('[ContextBuilder] 场景向量检索失败:', e.message);
            return [];
        }

        // ★TD-20261005-AURALAYER-P2 针①（**池尺寸**·落点 = 原 `return []` **之前**）：
        //   ★打的是**真读数** `池 = searchResults.length`（适配器出参·**去重前**）——
        //     ★不是常量串：本仓既有的 `象-消费-场景层` 针里的 `池=0` 是**写死的串**
        //       （P0 §三.5 已纠正·判例 ④-38「报告器不是锚」）⇒ 本针是诚实的那个数。
        //   ★**恒打含 0**（照 `象-消费-向量池`/`象-消费-角色层` 同族体例）：池 0 与池非 0 是同一条链上的两种病，
        //     都必须留下读数（P0 §3.4：今天"池 0 / 被 0.6 挡掉 / 无 key"三种病在日志上**完全同形**）。
        // ★TD-20261007-AURALAYER-BING 针（**复用针①·不新增针名**）：丙案把面键换成了
        //   `spacetime.sceneId`（承 DING §5「面要打实际用的身份字段」）⇒ 针文里必须**自带字段名**，
        //   否则针文里的 `面=scene:<id>` 会被读成 `ownerId` 面（DING §六 E8 的"针会撒谎"）。
        //   ★只加 `字段=` 一格，**不改针名、不改池尺寸读数、不改其它任何判据**。
        _auraProbe('象-消费-场景池', saveId,
            `池=${searchResults.length} 顶k=10 窗天=365 面=scene:${sceneId || '-'} 字段=spacetime.sceneId`
            + ` gameId=${gameId || '-'} saveId=${saveId || '-'} userId=${userId || '-'}`);

        if (searchResults.length === 0) return [];

        // ★TD-20260929-ADAPTER（乙）：同批按内容去重（真库 `scene` 带向量 0 ⇒ 今日无出参影响；
        //   形态上与 `:187`（角色层 `_auraLayer`）/`:1200`（世界层 `_auraLayerForWorld`）一致，
        //   防"上游写口一开就遇到同档同内容挤占"）。★行号按本批收尾实读（原注 `:144`/`:1137` 已过期）。
        searchResults = this._dedupeByContent(searchResults);

        // 4. 过滤相似度阈值
        const threshold = 0.6;
        const resonant = searchResults.filter(r => r.score >= threshold);

        // ★TD-20261005-AURALAYER-P2 针②（**被 0.6 挡掉几条**·落点 = 阈值过滤**之后**）：
        //   ★打的是**数**：`标` = 去重后候选数（阈值前）· `过` = 过阈条数 · `挡` = 被丢弃条数
        //     （`挡 = 标 - 过` 自洽，可机检）· `分域` = 候选分数的**最低/最高**（4 位小数·两组数，
        //     让"刚好差一点"与"完全不像"在日志上分得开）。
        //   ★本针只在池非空时才有意义（池空已在针① 处留读数）⇒ **池 0 时本针不打**（阴性对照见回执）。
        //   ★**不动阈值、不动判据**（P0 §五 红线：`0.6` 一行未碰）。
        const _auraScores = searchResults.map(r => Number(r.score) || 0);
        _auraProbe('象-消费-场景阈值', saveId,
            `标=${searchResults.length} 过=${resonant.length} 挡=${searchResults.length - resonant.length}`
            + ` 阈值=${threshold} 最低分=${_auraScores.length ? Math.min(..._auraScores).toFixed(4) : '-'}`
            + ` 最高分=${_auraScores.length ? Math.max(..._auraScores).toFixed(4) : '-'}`
            + ` 面=scene:${sceneId || '-'} 字段=spacetime.sceneId gameId=${gameId || '-'} saveId=${saveId || '-'}`);

        // ★TD-20261010-AURASIG-WIRE（本批）：**场景侧六维签名取数（只加这一处兜底）**
        //   ★断口（本批实取·三条独立证据）：`_matchAuraSignature` 的第一实参原是 `sceneContext?.aura`，
        //     而**生产三处构造 `sceneContext` 的地方**（`dialogueContextBuilder.js:684-692` / `:921-929` /
        //     `:953-962`）**从来不写 `aura`** ⇒ 恒 `undefined` ⇒ `if (!sceneAura || …) return false` ⇒
        //     **门③在生产恒不命中**（日志实证：`象-消费-场景加权` 6 次全 `匹配=0 降权=条`）。
        //   ★为什么必须补：真库 `chronicle-v2` 里**带六维签名的 46 颗全是 L1 `ownerType='scene'` 珠**
        //     （本批实取：`shantang` 6 · `fangshi` 25 · `tingxuelu` 4 · `zongmendadian` 3 …），
        //     而**带真向量的 L2「[day凝练]」珠一颗签名都没有**（`coreChain.js:364` 那条主支产
        //     `embedding`+`resonanceField`，`auraSignature` 只落在 L1）⇒ 场景侧签名**只能**从
        //     "该场景族既有 L1 场景珠"取，候选记录里没有。
        //   ★缓存：解析一次挂 `sceneContext._sceneAuraSig`（本函数另有对象层 `:1164` 同类消费面）
        //     ⇒ **一次召回至多 1 条只读查询**；`null` 不缓存，防"首查空 ⇒ 此后永不再取"。
        //   ★零出参形状变更：仍是 `_matchAuraSignature(sceneAura, recordAura)` 的布尔判据，
        //     `0.8/+0.2` 权重、`0.6` 阈值、段头、Top-3 一律未动。
        const _sceneAuraForMatch = await this._resolveSceneAuraFromScene(sceneContext, sceneId);
        // 5. auraSignature 标签交叉验证
        let _auraMatchCount = 0;   // ★针③：门③命中的条数（其余 = 只吃 ×0.8 的"降权"条数）
        for (const item of resonant) {
            const auraMatch = this._matchAuraSignature(
                _sceneAuraForMatch,
                item.record.auraField?.auraSignature
            );
            if (auraMatch) _auraMatchCount += 1;
            item.score = item.score * 0.8 + (auraMatch ? 0.2 : 0);
            item.record._similarity = item.score;
        }

        // ★TD-20261005-AURALAYER-P2 针③（**门③降权几条**·落点 = 加权循环**之后**）：
        //   ★门③**不筛除、只加权**（P0 §五 逐字：×0.8 / +0.2，发生在阈值之后）⇒ 本针的"降权"=
        //     **没吃到 +0.2 的条数** = `条 - 匹配`（★不是"被挡掉的条数"——被挡的在针② 里）。
        //   ★真库今日形态的预期：那 4 颗 `scene` 候选 `auraField` 都**没有 `auraSignature` 键**
        //     ⇒ `匹配=0 降权=条`（= P0 §3.3 的"恒 ×0.8"在日志上第一次可见）。
        // ★TD-20261010-AURASIG-WIRE：本批**不改针名**，只在既有针③ 行尾补一格 `签名源/维度`
        //   （无签名 ⇒ `签名源=无 维度=0`）——让"门③ 到底有没有拿到场景侧签名"在**生产日志上可判**。
        const _sigSrc = sceneContext?.aura ? '显式'
            : (sceneContext?._sceneAuraSig ? '场景珠' : '无');
        const _sigDims = _sceneAuraForMatch ? Object.keys(_sceneAuraForMatch).length : 0;
        _auraProbe('象-消费-场景加权', saveId,
            `条=${resonant.length} 匹配=${_auraMatchCount} 降权=${resonant.length - _auraMatchCount}`
            + ` 权重=0.8/0.2 取top=3 签名源=${_sigSrc} 维度=${_sigDims}`
            + ` 面=scene:${sceneId || '-'} 字段=spacetime.sceneId gameId=${gameId || '-'} saveId=${saveId || '-'}`);

        // 6. 取 Top-3
        resonant.sort((a, b) => b.score - a.score);
        return resonant.slice(0, 3).map(r => r.record);
    }

    // ===== 场景第三层：LLM 兜底 =====
    static async _fallbackLayerForScene(sceneId, sceneContext) {
        const cacheKey = `scene_${sceneId}_${sceneContext?.sceneId}_${sceneContext?.hour}`;
        if (this._fallbackCache?.has(cacheKey)) return [];

        this._fallbackCache.set(cacheKey, true);
        setTimeout(() => this._fallbackCache.delete(cacheKey), 3600000);
        return [];
    }

    // ===== 场景第四层：象数共振 =====
    static async _xiangLayerForScene(gameId, saveId, sceneYaoProfile) {
        if (!sceneYaoProfile?.hexagram) return [];

        const queryBead = {
            yaoProfile: {
                hexagram: sceneYaoProfile.hexagram,
                wuxing: {
                    palaceElement: xiangshuField.palaceElementOf(sceneYaoProfile.hexagram)
                }
            }
        };

        const result = await ChronicleQueryEngineV2.xiangResonance({
            gameId,
            saveId,
            queryBead,
            options: {
                maxResults: 5,
                minScore: 0.3,
                layers: ['sameHexagram', 'generating', 'yaoPosition', 'complementary']
            }
        });

        if (!result?.beads || result.beads.length === 0) return [];

        const beadIds = result.beads;
        const beadIdToScore = new Map();
        if (result.resonanceScores) {
            for (const rs of result.resonanceScores) {
                beadIdToScore.set(rs.beadId, rs.totalScore);
            }
        }

        // 二次查询：只取场景珠子（ownerType='scene'）
        const records = await ChronicleV2.find({
            _id: { $in: beadIds.map(id => {
                try { return require('mongoose').Types.ObjectId(id); } catch (e) { return id; }
            }) },
            ownerType: 'scene'
        }).lean();

        for (const record of records) {
            const idStr = record._id?.toString?.() || record._id || record.entryId;
            record._source = 'xiang';
            record._xiangScore = beadIdToScore.get(idStr) || 0;
            record._xiangMeta = {
                dominantLayer: result.queryMeta?.dominantLayer || null,
                queryTimeMs: 0,
                totalScanned: result.queryMeta?.totalScanned || 0,
                averageScore: result.queryMeta?.averageScore || 0
            };
        }

        Logger.info(`[ContextBuilder] 场景象数共振召回: ${records.length} 条, 主导层=${result.queryMeta?.dominantLayer || 'none'}, 均分=${(result.queryMeta?.averageScore || 0).toFixed(3)}`);
        return records;
    }

    /**
     * ★TD-20261010-AURASIG-WIRE（本批新增·**唯一一处新函数**）：解析"场景侧六维气质签名"。
     *
     * 回答的问题：`_matchAuraSignature(sceneAura, recordAura)` 的第一实参**从哪来**。
     *
     * 三条实取事实（本批 2026-10-10 亲手取·真库 `galgame.chronicle-v2`）：
     *   ① 带六维签名的珠 **46 颗，全是 L1 `ownerType='scene'`**；带真向量的 L2「[day凝练]」珠
     *      **一颗签名都没有**（`consolidation/coreChain.js:364` 主支只写 `embedding`+`resonanceField`）
     *      ⇒ 场景侧签名**不能**从候选记录里取。
     *   ② 这些 L1 场景珠的 `ownerId` 是**场景的 depth-5 祖先**（厨房那颗 `shantang/chufang` 的
     *      L1 珠 `ownerId='…/shantang'`；坊市主街那格取到的是 `…/fangshi` 的 25 颗）
     *      ⇒ 取数用 `ownerId ∈ 祖上截到第 5 段`，**与既有消费面 `spacetime.sceneId` 口径不同**（件①口径）。
     *   ③ 它们**都不带向量** ⇒ 若改走 `spacetime.sceneId` 会 0 命中（本批实取：`chufang` 那格 0 颗）。
     *
     * 代价与边界：
     *   · **一次召回至多 1 条只读查询**（结果挂 `sceneContext._sceneAuraSig`）；
     *   · 查询 `limit(30)` + 六维取众数（与 `consolidation/qualityCore._aggregateAuraSignature`
     *     **同语义**，但那是实例方法、不可静态复用 ⇒ 此处按同口径就地 8 行，**不新造字段**）；
     *   · 全程 try/catch：**取不到就退回"显式 `sceneContext.aura`"，再退回不命中**
     *     ⇒ 最坏情形 = 本批之前的行为（**零回归**），且**永不阻塞召回**。
     *
     * @param {Object} sceneContext - 生产实参（无 `aura` 键）
     * @param {String} sceneId - 当前场景 ID
     * @returns {Object|null} 六维签名（含 ≥2 维才算），否则 `null`
     */
    static async _resolveSceneAuraFromScene(sceneContext, sceneId) {
        // ★显式给了 `aura` ⇒ 逐字尊重（既有测试形参 C1 即此形态）⇒ 本兜底不介入
        if (sceneContext?.aura) return sceneContext.aura;
        if (sceneContext?._sceneAuraSig !== undefined) return sceneContext._sceneAuraSig;
        try {
            const parts = String(sceneId || '').split('/');
            if (parts.length < 5) return null;
            // ★口径 = 祖上截到第 5 段（件②）：`depth-5` 是 L1 场景珠的既有归属层
            const ownerChain = [];
            for (let i = parts.length; i >= 5; i--) ownerChain.push(parts.slice(0, i).join('/'));
            // ★**不排 sort**（本批实测：`sort({createdAt:1})` 会强制 `SORT` 阶段 ——
            //   explain 实测 `docsExamined=22 keysExamined=23 execMs=50~61`
            //   （`_id:-1` 同付该代价）；**去掉 sort ⇒ 走 `IXSCAN(ownerId_1) + LIMIT`，`execMs=0`**。
            //   ★而本支要的是**六维众数**（与顺序无关）⇒ 排序是白付的代价，去掉不改变结果。
            const beads = await ChronicleV2.find({
                ownerType: 'scene',
                ownerId: { $in: ownerChain },
                'auraField.auraSignature': { $type: 'object' }
            }).select('auraField.auraSignature').limit(30).lean();
            const sig = this._aggregateAuraSignatureLoose(beads);
            const resolved = (sig && Object.keys(sig).length >= 2) ? sig : null;
            if (resolved) sceneContext._sceneAuraSig = resolved;   // ★null 不缓存（防"首查空⇒永不再取"）
            return resolved;
        } catch (e) {
            Logger.warn('[ContextBuilder] 场景侧六维签名取数失败（退回显式 aura / 不命中）:', e.message);
            return null;
        }
    }

    /** 六维签名取众数（★与 `consolidation/qualityCore._aggregateAuraSignature` 同语义·实例方法不可静态复用） */
    static _aggregateAuraSignatureLoose(beads) {
        const sigs = (Array.isArray(beads) ? beads : [])
            .map(b => b?.auraField?.auraSignature)
            .filter(s => s && typeof s === 'object');
        if (sigs.length === 0) return null;
        const dims = ['temperature', 'space', 'danger', 'light', 'sound', 'touch'];
        const out = {};
        for (const dim of dims) {
            const vals = sigs.map(s => s[dim]).filter(Boolean);
            if (vals.length === 0) continue;
            const counts = {};
            for (const v of vals) counts[v] = (counts[v] || 0) + 1;
            out[dim] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
        }
        return Object.keys(out).length ? out : null;
    }

    static _matchAuraSignature(sceneAura, recordAura) {
        if (!sceneAura || !recordAura) return false;
        let matches = 0;
        if (sceneAura.temperature && sceneAura.temperature === recordAura.temperature) matches++;
        if (sceneAura.space && sceneAura.space === recordAura.space) matches++;
        if (sceneAura.danger && sceneAura.danger === recordAura.danger) matches++;
        if (sceneAura.light && sceneAura.light === recordAura.light) matches++;
        if (sceneAura.sound && sceneAura.sound === recordAura.sound) matches++;
        if (sceneAura.touch && sceneAura.touch === recordAura.touch) matches++;
        return matches >= 2; // 至少 2 个维度匹配
    }

    static _compressByTimeDistance(record, currentDate) {
        // 按时间距离压缩：越远越简略
        // 当前简化实现：直接返回核心字段
        return {
            entryId: record.entryId,
            summary: record.yaoChange?.condensedText || record.summary || '',
            yaoAnchor: record.yaoAnchor,
            encounter: record.encounter,
            spacetime: record.spacetime,
            // ⚠️ LEGACY 字段（见下方 `_calculateTimeDistance` 的 LEGACY 注释块）：
            //    本字段**当前无任何消费方**（保留待参考·不删）。改这里的形状前请先读那段注释。
            timeDistance: this._calculateTimeDistance(record.spacetime, currentDate),
            displayFormat: 'condensed',
            _similarity: record._similarity || 0
        };
    }

    /**
     * ═══════════════════════════════════════════════════════════════════════════
     * ★★★ LEGACY · 死码（**保留待参考·不删**）—— BATCH H · 2026-09-17
     * ═══════════════════════════════════════════════════════════════════════════
     *
     * ── 何时引入 · 原先是干什么的（git 考古·可复核）─────────────────────────────
     *   · 引入：commit `41e0b69d`（**2026-05-13 23:49**）「feat: 新增向量模型配置与观法重构 Phase3 功能」
     *   · 原始目的 = **Phase 3「观法重构」三层漏斗检索**里，给检索出的**经历珠**配一个
     *     **人类可读的时间距离标签**（`同年 / 去年 / N年前 / 多年前 / 未来`），
     *     与 `displayFormat: 'condensed'` 一起构成"按时间距离压缩"的展示层文案。
     *     该作者自注「**简化计算：比较年份**」（后续 ARC-01 改成 8 维总年数差）。
     *   · 时代背景：**那时千目凝珠的哲学文档还没写**（雷 2026-09-17 原话：「这个确实是早期的设计，
     *     那时候千目凝珠还没写好哲学文档」）⇒ 属"先有实现、后有哲学"的早期产物。
     *
     * ── 为什么它是死码（2026-09-17 实证·三读数）─────────────────────────────────
     *   ① **读侧 0**：本方法只被 `_compressByTimeDistance` 调用（4 处调用点：`:98/:381/:772/:1288`·原 :730→今 :772·原 :1246→今 :1288），
     *      而它们的返回 `{sources, experiences}` 的消费方**只读 `sources`**
     *      （`PromptAssembler.assemblePlayerPerspective` 读 `playerExperiences` 与
     *        `sources.aura/xiang`；`experiences` 数组无人读 `timeDistance`）
     *   ② **提示词 0**：提示词日志中 `同年`/`去年` **0 命中**；仅有的 7 处「多年前」**全是 AI 自己的正文**
     *      （如"像是很多年前的事"）⇒ **本标签从未进过任何 Prompt**
     *   ③ **替代者已有**：同类语义现由 **`distanceYears`** 承接（数据层 `toTotalYears` 归一，
     *      `chronicleQueryEngineV2` 注入 → `memoryGalleryFormatter` / `promptAssembler` 渲作
     *      「（距现在约 N 年）」）⇒ 若将来要做"时间距离"，**应扩 `distanceYears`，不要复活本函数**
     *      （判例㉑：不新造第二套）。★另注：`totalYears` 现由 `diffInYears` 计算，
     *      其轴是**游戏内年**——与 BATCH F/G「现实时间不得混入历法」一致，可作参考。
     *
     * ── 处置（雷 2026-09-17 定音）──────────────────────────────────────────────
     *   「既然是死代码就**先标注和备注注释，先别急着删**，或许这个思路还有参考价值。
     *     不过如果为了代码干净可读，**可以隔离**…如果实在不好隔离就删了。」
     *   ⇒ 本函数留在原处（同一 class 内、调用点唯一且相邻），**注释即隔离**（读取者一眼可见其状态）；
     *     连带在 `_compressByTimeDistance` 的 `timeDistance` 字段处加指针。
     *   ⇒ **已修的错**（保留修复·非死码回退）：A3/P2-9 参数序（原 `(spacetime, currentDate)` = 早−后
     *     ⇒ 恒 `'同年'`），现已按 `diffInYears(laterTime, earlierTime)` 语义传 `(currentDate, spacetime)`。
     *
     * ── 若将来要删（**须雷定音**）──────────────────────────────────────────────
     *   同批删：本方法 + `_compressByTimeDistance` 的 `timeDistance` 字段 + `tests/batcha-visible-defects.test.js`
     *   的 A3 锚（9 条）——该锚钉的是"参数序修好"，删函数须**显式解冻**（判例⑥-7）。
     * ═══════════════════════════════════════════════════════════════════════════
     */
    static _calculateTimeDistance(spacetime, currentDate) {
        if (!spacetime || !currentDate) return '未知';
        // ARC-01：使用 8 维总年数差计算时间距离
        // ★A3/P2-9（TD-20260916-BATCHA）：**参数序反了** —— `diffInYears(laterTime, earlierTime)`
        //   （`diffInYears(laterTime, earlierTime)`（time-hierarchy.js 原 :228）语义 = 「后 − 早」），旧写法传 `(spacetime, currentDate)` = **早 − 后**
        //   ⇒ 结果恒负 ⇒ `totalYears < 1` ⇒ 下方**四态全落 `'同年'`**（信息丢失·且不报错）。
        //   实测（改前）：珠 = 今 / 今−1年 / 今−3年 / 今−10年 ⇒ 依次 `同年/同年/同年/同年`。
        const totalYears = diffInYears(currentDate, spacetime);
        // ★A3 附带：参数序修正后，"未来珠"（珠晚于今）得到**负值** ⇒ 若不管，会落进 `'同年'`（错）。
        //   原函数末尾 `return '未来'` 是**死代码**（上方四支已覆盖全部实数）⇒ 现把它变成**活支**：
        //   负值 = 珠在今之后 ⇒ 未来。（不引入新文案，用的就是原作者写的那个分支。）
        if (totalYears < 0) return '未来';
        if (totalYears < 1) return '同年';
        if (totalYears < 2) return '去年';
        if (totalYears >= 2 && totalYears <= 5) return `${Math.floor(totalYears)}年前`;
        if (totalYears > 5) return '多年前';
        return '未来'; // 异常情况（不可达·保底）
    }

    // ═══════════════════════════════════════════════════════════
    // 玩家视角辅助方法（PLAYER-PERSPECTIVE v1.0）
    // ═══════════════════════════════════════════════════════════

    /**
     * 提取行为关键词
     * 从玩家输入中提取动作词和选择追踪相关的决策词
     */
    static _extractBehaviorKeywords(playerInput) {
        if (!playerInput) return '';
        const behaviorWords = playerInput.match(/[\u4e00-\u9fa5]+/g) || [];
        const behaviorKeywords = ['退', '避', '逃', '躲', '进', '攻', '战', '助', '帮', '拒', '辞', '离', '守', '探', '问', '答', '笑', '怒', '悲', '惧', '疑', '逃', '避', '退', '躲', '藏', '攻', '打', '杀', '战', '斗', '助', '帮', '救', '扶', '拒', '辞', '绝', '离', '去', '走', '守', '防', '护', '保', '探', '寻', '找', '查', '问', '询', '答', '应', '回', '笑', '喜', '乐', '怒', '愤', '气', '悲', '哀', '伤', '惧', '怕', '恐', '疑', '惑', '猜'];
        const matched = behaviorWords.filter(w => behaviorKeywords.some(kw => w.includes(kw)));
        const meaningful = matched.filter(w => w.length >= 2);
        return meaningful.length > 0 ? meaningful.join('|') : '';
    }

    /**
     * 构建玩家后天气质描述
     * 用于 Embedding 场域匹配
     */
    static _buildPlayerAura(acquiredState) {
        const parts = [];
        const dims = acquiredState?.dimensions;
        const dominant = acquiredState?.dominantHexagram || '未知';

        parts.push(`此玩家后天观法为[${dominant}卦]`);

        if (dims) {
            const { interventionDepth, emotionalExpression, timeOrientation, spaceOrientation } = dims;
            if (interventionDepth?.value !== undefined) {
                const desc = interventionDepth.value < 0.33 ? '倾向退避自保' : interventionDepth.value > 0.66 ? '倾向主动干预' : '处事中庸';
                parts.push(`介入深度${interventionDepth.value.toFixed(2)}(${desc})`);
            }
            if (emotionalExpression?.value !== undefined) {
                const desc = emotionalExpression.value < 0.33 ? '内敛克制' : emotionalExpression.value > 0.66 ? '外放热烈' : '情感平稳';
                parts.push(`情感表达${emotionalExpression.value.toFixed(2)}(${desc})`);
            }
            if (timeOrientation?.value !== undefined) {
                const desc = timeOrientation.value < 0.33 ? '沉湎过往' : timeOrientation.value > 0.66 ? '着眼未来' : '立足当下';
                parts.push(`时间取向${timeOrientation.value.toFixed(2)}(${desc})`);
            }
            if (spaceOrientation?.value !== undefined) {
                const desc = spaceOrientation.value < 0.33 ? '保守收缩' : spaceOrientation.value > 0.66 ? '扩张进取' : '稳健守成';
                parts.push(`空间取向${spaceOrientation.value.toFixed(2)}(${desc})`);
            }
        }

        return parts.join(' | ') || '未知玩家气质';
    }

    /**
     * 获取玩家后天观法状态
     */
    static async _getPlayerAcquiredState(saveId) {
        if (!saveId) return null;
        try {
            const AcquiredObservationTracker = require('./acquiredObservationTracker');
            const state = await AcquiredObservationTracker.getCurrentState(saveId);
            return state || null;
        } catch (e) {
            Logger.warn('[ContextBuilder] 获取玩家后天观法状态失败:', e.message);
            return null;
        }
    }

    // ═══════════════════════════════════════════════════════════
    // 应物视角三层漏斗（OBJ-RECALL v1.0）
    // 文档：docs/归藏/离昭/应物视角六维上下文设计文档_v1.0.md
    // ═══════════════════════════════════════════════════════════

    /**
     * 应物三层漏斗：构建应物的经历上下文
     *
     * 与 build() 的区别：
     * - build(): 角色经历检索（"这个角色经历过什么"）
     * - buildForObject(): 应物经历检索（"此物与谁有过关联"）
     *
     * @param {String} objectId - 应物 objectId
     * @param {Object} sceneContext - 场景上下文
     * @param {String} playerInput - 玩家输入（可选，用于第一层精确匹配）
     * @param {String} userId - 用户 ID（供 Embedding 读取配置）
     * @param {String} gameId - 游戏 ID
     * @param {String} saveId - 存档 ID
     * @param {Object} objectYaoProfile - 应物卦象侧写 { hexagram, element }
     * @returns {Object} { sources: { exact, aura, xiang, final }, objectExperiences }
     */
    static async buildForObject(objectId, sceneContext, playerInput = null, userId = null, gameId = null, saveId = null, objectYaoProfile = null) {
        const layers = { exact: [], aura: [], fallback: [], xiang: [], final: [] };
        const objectExperiences = {
            inputMatches: false,
            matchedKeywords: [],
            ownerReferenced: false,
            auraMatched: false,
            xiangMatched: false
        };

        // FIX-DEBT-01-SUPPLEMENT: 入口预查 object，避免子层重复查询耗尽连接池
        let object = null;
        try {
            object = await ObjectModel.findOne({ gameId, objectId }).lean();
        } catch (e) {
            Logger.warn('[ContextBuilder] 预查应物失败:', e.message);
        }

        try {
            // === 第一层：精确匹配（关联触发） ===
            if (playerInput && playerInput.length > 0) {
                try {
                    const exactResult = await this._exactLayerForObject(objectId, playerInput, gameId, saveId, object);
                    layers.exact = exactResult.exact;
                    objectExperiences.inputMatches = exactResult.inputMatches;
                    objectExperiences.matchedKeywords = exactResult.matchedKeywords;
                    objectExperiences.ownerReferenced = exactResult.ownerReferenced;
                } catch (e) {
                    Logger.warn('[ContextBuilder] 应物精确匹配失败:', e.message);
                }
            }

            // === 第二层：象的匹配（场域触发） ===
            const needAura = layers.exact.length < 3;
            if (needAura && objectYaoProfile?.hexagram) {
                try {
                    layers.aura = await this._auraLayerForObject(objectId, sceneContext, objectYaoProfile, userId, object, gameId, saveId);
                    objectExperiences.auraMatched = layers.aura.length > 0;
                } catch (e) {
                    Logger.warn('[ContextBuilder] 应物象的匹配失败:', e.message);
                }
            }

            // === 第四层：象数共振（先天卦匹配）—— 应物专属简化 ===
            if (gameId && saveId && objectYaoProfile?.hexagram) {
                try {
                    layers.xiang = await this._xiangLayerForObject(gameId, saveId, objectYaoProfile);
                    objectExperiences.xiangMatched = layers.xiang.length > 0;
                } catch (e) {
                    Logger.warn('[ContextBuilder] 应物象数共振失败:', e.message);
                }
            }

            // === 合并去重 ===
            const seen = new Set();
            for (const record of [...layers.exact, ...layers.aura, ...layers.xiang]) {
                if (record && !seen.has(record.entryId)) {
                    seen.add(record.entryId);
                    layers.final.push(record);
                }
            }

            // === 按时间距离压缩 ===
            const compressed = layers.final.map(r =>
                this._compressByTimeDistance(r, sceneContext?.currentDate)
            );

            return { sources: layers, objectExperiences: { ...objectExperiences, finalCount: layers.final.length }, experiences: compressed };

        } catch (err) {
            Logger.error('[ContextBuilder] 构建应物经历上下文失败:', err.message);
            throw err;
        }
    }

    // ===== 应物第一层：精确匹配 =====
    static async _exactLayerForObject(objectId, playerInput, gameId, saveId, object = null) {
        const keywords = [
            object?.name,
            ...(object?.aliases || [])
        ].filter(Boolean);

        if (keywords.length === 0) {
            return { exact: [], inputMatches: false, matchedKeywords: [], ownerReferenced: false };
        }

        // 1. 玩家输入中提及此物
        const inputMatches = keywords.some(k => playerInput.includes(k));
        const matchedKeywords = keywords.filter(k => playerInput.includes(k));

        const exact = [];
        let ownerReferenced = false;

        // 2. 查询此物当前归属者的经历
        if (saveId) {
            try {
                const SaveStateService = require('./saveStateService');
                const instance = await SaveStateService.getObjectInstance(saveId, objectId);
                const currentOwnerId = instance?.ownership?.ownerId;

                if (currentOwnerId) {
                    let ownerExperiences = [];
                    try {
                        ownerExperiences = await ChronicleV2.find({
                            gameId,
                            saveId,
                            ownerType: 'character',
                            ownerId: currentOwnerId,
                            $or: [
                                { 'objectAnchor.objectId': objectId },
                                { summary: { $regex: keywords.join('|'), $options: 'i' } }
                            ]
                        }).sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1 })
                          .limit(3)
                          .lean();
                    } catch (e) {
                        Logger.warn('[ContextBuilder] 归属者经历查询降级:', e.message);
                    }

                    if (ownerExperiences.length > 0) {
                        exact.push(...ownerExperiences);
                        ownerReferenced = true;
                    }
                }
            } catch (e) {
                Logger.warn('[ContextBuilder] 查询归属者经历失败:', e.message);
            }
        }

        // 3. 查询此物历史映照中提及玩家输入关键词的
        // ★★TD-20261017-REGEXFIX（会典 91 #12d·"改了一半"补齐）：本层两处 `$regex: playerInput`
        //   **未转义** ⇒ ①`星落镇(` 等直接**抛错**（`missing closing parenthesis`）⇒ 被本支自己的
        //   catch 吞掉 ⇒ ★**该分支静默零召回**（"静默零行"同型）；②`星落镇|` 不抛但**尾随空分支 = 命中全库**；
        //   ③`星落镇+` 不抛但**语义漂移**（= 星落 + 镇重复）⇒ 这些**都不是**"整句原文"口径。
        //   ★本处口径已核 = **整句原文**（查询"提及玩家这句话"的映照）⇒ 唯一正确修法 = 包一层
        //     `escapeRegExp`（同文件 `:570` 切词出口同法）⇒ 元字符按**字面量**匹配。
        let reflectionMatches = [];
        try {
            reflectionMatches = await ChronicleV2.find({
                gameId,
                saveId,
                ownerType: 'object',
                ownerId: objectId,
                $or: [
                    { 'reflection.perceivedImagery': { $regex: escapeRegExp(playerInput), $options: 'i' } },
                    { summary: { $regex: escapeRegExp(playerInput), $options: 'i' } }
                ]
            }).sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1 })
              .limit(3)
              .lean();
        } catch (e) {
            Logger.warn('[ContextBuilder] 历史映照查询降级:', e.message);
        }

        exact.push(...reflectionMatches);

        return { exact, inputMatches, matchedKeywords, ownerReferenced };
    }

    // ===== 应物第二层：象的匹配 =====
    // ★TD-20260929-ADAPTER（甲·配套 S-4 预防性）：增 `gameId`/`saveId` 形参（由 `buildForObject` 下传）。
    //   ★注意（③-7·不许超发）：`object` **全量 = 0** ⇒ 本层**结构性恒空**，传参前后 `auraCount` **均为 0**；
    //    ★**不得**写成"应物向量召回已解锁"。
    static async _auraLayerForObject(objectId, sceneContext, objectYaoProfile, userId = null, object = null, gameId = null, saveId = null) {
        if (!object) return [];

        // 构建应物气质描述
        const objectAura = this._buildObjectAura(object, objectYaoProfile);

        let sceneVector = null;
        try {
            sceneVector = await EmbeddingUtil.getEmbedding(objectAura, null, userId);
        } catch (e) {
            Logger.warn('[ContextBuilder] 应物 Embedding API 失败:', e.message);
            return [];
        }

        // 检索与此物aura相似的记录（只查应物珠子）
        let searchResults = [];
        try {
            searchResults = await EmbeddingUtil.searchVectors(
                objectId,
                sceneVector,
                10,
                // ★甲·配套（S-4）：同批传 `gameId`/`saveId`（预防性·真库 `object` 全量 0 ⇒ 零变化）
                { ownerType: 'object', ownerId: objectId, timeWindowDays: 365, gameId, saveId }
            );
        } catch (e) {
            Logger.warn('[ContextBuilder] 应物向量检索失败:', e.message);
            return [];
        }

        if (searchResults.length === 0) return [];

        // ★TD-20260929-ADAPTER（乙）：同批按内容去重（真库 `object` 全量 0 ⇒ 今日无出参影响；形态一致）。
        searchResults = this._dedupeByContent(searchResults);

        const threshold = 0.6;
        const resonant = searchResults.filter(r => r.score >= threshold);

        // auraSignature 标签交叉验证
        for (const item of resonant) {
            const auraMatch = this._matchAuraSignature(
                sceneContext?.aura,
                item.record.auraField?.auraSignature
            );
            item.score = item.score * 0.8 + (auraMatch ? 0.2 : 0);
            item.record._similarity = item.score;
        }

        resonant.sort((a, b) => b.score - a.score);
        return resonant.slice(0, 3).map(r => r.record);
    }

    // ===== 应物第四层：象数共振（先天卦匹配，应物专属简化） =====
    static async _xiangLayerForObject(gameId, saveId, objectYaoProfile) {
        if (!objectYaoProfile?.hexagram) return [];

        const queryBead = {
            yaoProfile: {
                hexagram: objectYaoProfile.hexagram,
                wuxing: {
                    palaceElement: xiangshuField.palaceElementOf(objectYaoProfile.hexagram)
                }
            }
        };

        // 方案A：对齐现有 xiangResonance 接口
        // 应物只有先天卦，无后天变爻，故只用 sameHexagram + generating
        // element 层在 VALID_LAYER_KEYS 中未实现，已移除
        const result = await ChronicleQueryEngineV2.xiangResonance({
            gameId,
            saveId,
            queryBead,
            options: {
                maxResults: 3,
                minScore: 0.3,
                layers: ['sameHexagram', 'generating']
            }
        });

        if (!result?.beads || result.beads.length === 0) return [];

        // 二次查询：只取应物珠子（ownerType='object'）
        const beadIds = result.beads;
        const beadIdToScore = new Map();
        if (result.resonanceScores) {
            for (const rs of result.resonanceScores) {
                beadIdToScore.set(rs.beadId, rs.totalScore);
            }
        }

        const records = await ChronicleV2.find({
            _id: { $in: beadIds.map(id => {
                try { return require('mongoose').Types.ObjectId(id); } catch (e) { return id; }
            }) },
            ownerType: 'object'
        }).lean();

        for (const record of records) {
            const idStr = record._id?.toString?.() || record._id || record.entryId;
            record._source = 'xiang';
            record._xiangScore = beadIdToScore.get(idStr) || 0;
            record._xiangMeta = {
                dominantLayer: result.queryMeta?.dominantLayer || null,
                queryTimeMs: 0,
                totalScanned: result.queryMeta?.totalScanned || 0,
                averageScore: result.queryMeta?.averageScore || 0
            };
        }

        Logger.info(`[ContextBuilder] 应物象数共振召回: ${records.length} 条, 主导层=${result.queryMeta?.dominantLayer || 'none'}`);
        return records;
    }

    /**
     * 构建应物气质描述（用于 aura 匹配）
     */
    static _buildObjectAura(object, objectYaoProfile) {
        const parts = [];
        if (object?.name) parts.push(object.name);
        if (objectYaoProfile?.hexagram) {
            parts.push(`[卦象:${objectYaoProfile.hexagram}]`);
        }
        if (objectYaoProfile?.element) {
            parts.push(`[五行:${objectYaoProfile.element}]`);
        }
        if (object?.congenital?.potential) {
            parts.push(`[势:${object.congenital.potential}]`);
        }
        return parts.join(' | ') || '无名应物';
    }

    // ═══════════════════════════════════════════════════════════
    // 世界视角三层漏斗（v2.1 新增）
    // ═══════════════════════════════════════════════════════════

    /**
     * 世界经历检索
     * 与 build() 的区别：
     * - build(): 角色经历检索
     * - buildForWorld(): 世界场域历史检索（"天地曾如何变动"）
     */
    static async buildForWorld(sceneContext, playerInput = null, userId = null, gameId = null, saveId = null, worldYaoProfile = null) {
        const layers = { exact: [], aura: [], fallback: [], xiang: [], final: [] };
        const worldExperiences = {
            inputHasCelestial: false,
            inputHasFaction: false,
            auraMatched: false,
            xiangMatched: false
        };

        try {
            // 第一层：精确匹配
            let needAura = true, needXiang = true;
            if (playerInput && playerInput.length > 0) {
                try {
                    const exactResult = await this._exactLayerForWorld(playerInput, gameId, saveId);
                    layers.exact = exactResult.exact;
                    worldExperiences.inputHasCelestial = exactResult.inputHasCelestial;
                    worldExperiences.inputHasFaction = exactResult.inputHasFaction;
                    if (layers.exact.length > 0) needAura = false;
                } catch (e) {
                    Logger.warn('[ContextBuilder] world exact 层失败:', e.message);
                }
            }

            // 第二层：象的匹配
            if (needAura && worldYaoProfile?.hexagram) {
                try {
                    layers.aura = await this._auraLayerForWorld(sceneContext, worldYaoProfile, userId);
                    worldExperiences.auraMatched = layers.aura.length > 0;
                } catch (e) {
                    Logger.warn('[ContextBuilder] world aura 层失败:', e.message);
                }
            }

            // 第四层：象数共振
            if (gameId && saveId && worldYaoProfile?.hexagram) {
                try {
                    layers.xiang = await this._xiangLayerForWorld(gameId, saveId, worldYaoProfile);
                    worldExperiences.xiangMatched = layers.xiang.length > 0;
                } catch (e) {
                    Logger.warn('[ContextBuilder] world xiang 层失败:', e.message);
                }
            }

            // 合并去重
            const seen = new Set();
            for (const record of [...layers.exact, ...layers.aura, ...layers.xiang]) {
                if (record && !seen.has(record.entryId)) {
                    seen.add(record.entryId);
                    layers.final.push(record);
                }
            }

            Logger.info(`[ContextBuilder] world 漏斗: exact=${layers.exact.length}, aura=${layers.aura.length}, xiang=${layers.xiang.length}, final=${layers.final.length}`);

            return { sources: layers, worldExperiences };
        } catch (error) {
            Logger.error('[ContextBuilder] buildForWorld 失败:', error);
            return { sources: layers, worldExperiences };
        }
    }

    // ===== 世界第一层：精确匹配 =====
    static async _exactLayerForWorld(playerInput, gameId, saveId) {
        const celestialKeywords = ['天象', '天气', '雷', '雨', '风', '雪', '晴', '阴', '卦'];
        const inputHasCelestial = celestialKeywords.some(k => playerInput.includes(k));

        const factionKeywords = ['势力', '门派', '宗', '帮', '国', '城', '劫', '变'];
        const inputHasFaction = factionKeywords.some(k => playerInput.includes(k));

        let celestialMatches = [];
        let factionMatches = [];

        if (inputHasCelestial) {
            const currentCelestial = await ChronicleQueryEngineV2._queryCurrentCelestial(gameId, saveId);
            if (currentCelestial?.composite?.hexagram) {
                celestialMatches = await ChronicleV2.find({
                    gameId, saveId,
                    ownerType: 'world',
                    'celestial.composite.hexagram': currentCelestial.composite.hexagram
                }).sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1 }).limit(3).lean();
            }
        }

        if (inputHasFaction) {
            // ★★TD-20261017-REGEXFIX（会典 91 #12d）：`$or` 第 1 支原为 `$regex: playerInput`（**未转义**）
            //   ⇒ 元字符输入**抛错** ⇒ 整个 `_exactLayerForWorld` 抛出 ⇒ 被调用方（`buildForWorld`）的
            //   catch 吞 ⇒ ★**本层零召回**（连第 2 支那个固定 alternation 也没机会命中）。
            //   ★本处口径已核 = **整句原文**（"事件 summary 提及玩家这句话"）⇒ 包 `escapeRegExp`。
            //   ★第 2 支 `'势力|门派|宗|帮|国|城|劫|变'` 是**固定文案**（不含用户输入）⇒ 保持原样（**不是**本批 4 处之一）。
            factionMatches = await ChronicleV2.find({
                gameId, saveId,
                ownerType: 'world',
                eventType: 'event_trigger',
                $or: [
                    { summary: { $regex: escapeRegExp(playerInput), $options: 'i' } },
                    { summary: { $regex: '势力|门派|宗|帮|国|城|劫|变', $options: 'i' } }
                ]
            }).sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1 }).limit(3).lean();
        }

        // 如果关键词未命中，fallback 到 summary 全文匹配
        // ★★TD-20261017-REGEXFIX（会典 91 #12d）：同上 —— `$regex: playerInput` ⇒ **抛错 ⇒ 本层零召回**；
        //   ★口径 = **整句原文** ⇒ 包 `escapeRegExp`（元字符按字面量）。
        let fallbackMatches = [];
        if (!inputHasCelestial && !inputHasFaction) {
            fallbackMatches = await ChronicleV2.find({
                gameId, saveId,
                ownerType: 'world',
                summary: { $regex: escapeRegExp(playerInput), $options: 'i' }
            }).sort({ 'experienceMeta.impactScore': -1 }).limit(3).lean();
        }

        const exact = [...celestialMatches, ...factionMatches, ...fallbackMatches];
        const seen = new Set();
        const unique = exact.filter(b => {
            const id = b.entryId || b._id;
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
        });

        return { exact: unique.slice(0, 3), inputHasCelestial, inputHasFaction };
    }

    // ===== 世界第二层：象的匹配 =====
    static async _auraLayerForWorld(sceneContext, worldYaoProfile, userId = null) {
        const parts = [];
        if (sceneContext?.sceneName) parts.push(sceneContext.sceneName);
        if (worldYaoProfile?.hexagram) parts.push(`[主卦:${worldYaoProfile.hexagram}]`);
        if (worldYaoProfile?.element) parts.push(`[五行:${worldYaoProfile.element}]`);
        const worldAura = parts.join(' | ') || '世界场域';

        const worldEmbedding = await EmbeddingUtil.getEmbedding(worldAura, null, userId);

        // ★TD-20260929-WORLDXIANG（例 A·SILENT Ⅰ 档）：此处原先传**单对象**，而被调方
        //   `searchVectors(characterId, queryVector, k = 3, filters = {})`（`utils/embedding.js:237`）
        //   是**位置参数** ⇒ `queryVector` 退化为 `undefined`、`filters` 退化为 `{}`
        //   ⇒ `embedding.js:70` 合取式假 ⇒ 落 `:74` `characterAnchor.characterId` 回退分支（世界珠恒无该字段）
        //   ⇒ 零命中被 `:243-246` 的 catch 降级成 `[]` ⇒ 世界「象匹配」第二层**从未生效**。
        //   现按同文件正确写法（`:206-211` / `:503` / `:958`）改回 4 位置参数，并**显式补齐 `ownerId`**
        //   （须 `ownerType && ownerId` 两键齐备才走 owner 过滤；世界珠 ownerId 惯例值 = 'world'，
        //    与 `qianlongService.js:1607` `WORLD_OWNER_ID` 同值同源。第 1 位在 owner 过滤生效时不被消费，
        //    填 'world' 以自证作用域）。★原 `threshold`/`timeWindow` 两键在适配器侧**本就无消费点**
        //   （`:70-82` 只读 ownerType/ownerId/timeWindowDays）⇒ 时间窗键正名为 `timeWindowDays`，
        //    `threshold` 不再传：本层**不做分数过滤**（只登记·不改语义）。
        //
        // ★TD-20260929-ADAPTER（C-09/R-17·甲·S-3）：本层是"候选跨档"的活层 —— 真库候选
        //   `441 = 63 个内容 × 7 存档`，**同一内容 7 份向量逐位相同** ⇒ 余弦**同分**并列占满 top-3
        //   ⇒ 下面二次查询按 `gameId`/`saveId` 只放行本档那 1 份 ⇒ **本层上限 1、4/7 存档恒 0**
        //   （P3 §1.3 逐字：逐档 `1/1/1/0/0/0/0`；200 随机向量下"得 2 或 3 的比例 = **0.0%**"）。
        //   药 = 把**候选池先收窄到本档**（本批**不加 `limit`**·令 §一.4 L-1）。
        //   ★取值**单一来源**（不新造变量）：与下方二次查询同一来源 = `worldYaoProfile.gameId` / `.saveId`
        //     （`buildForWorld` 形参 `gameId`/`saveId` 是**另一条**来源，本批**不**改用它 ⇒ 避免同文件两种口径·⑥-8）。
        //   ★缺省（profile 无两键）⇒ 两键 `undefined` ⇒ 适配器**两条都不加** ⇒ 旧行为逐位不变。
        const similarFields = await EmbeddingUtil.searchVectors(
            'world',
            worldEmbedding,
            3,
            {
                ownerType: 'world',
                ownerId: 'world',
                timeWindowDays: 365,
                gameId: worldYaoProfile?.gameId,
                saveId: worldYaoProfile?.saveId
            }
        );

        if (!similarFields?.length) return [];

        // ★TD-20260929-WORLDXIANG（例 A·**L2 消费形状**）：适配器返回项是 `{ record, score }`
        //   （`embedding.js:89-95`·★返回 `{record,score}` 是**对的**，错的是这里原先读扁平 `f.entryId`）
        //   ⇒ 原先 `entryIds` 恒空、在下一行静默早退 ⇒ 改按同文件另 4 处一致写法
        //   （`_auraLayer` / `_auraLayerForScene` / `_auraLayerForObject` 的 `item.record.*`；
        //     `_auraLayerForPlayer` 的 `r.record?.entryId`）读 `f.record?.entryId`。
        //   ★行号纪律（2026-09-29 P2 收尾·**一律实读**）：本注**不再写死行号**——本注自身的增删会**下漂**
        //     它引用的行号（本趟已因此错过一次：`:144`/`:1137`/`:1378`/`:1389`/`:451` 各代值均见 P2 回执
        //     与本回执 §10.3 的**原值留痕**·④-22）⇒ 一律以**函数名/字段名**作锚，需要绝对行号时**现读**。
        // ★TD-20260929-ADAPTER（乙）：同批按内容去重（挡"同档同内容"形态；
        //   真库上本层同档同内容重复 = 0 ⇒ 乙在本层**不改出参**·见 `_dedupeByContent` 注释）。
        // ★★位置（⑥-8 口径·★此处与另 4 处**不是同一个位置**，故注释分开写）：
        //   · **本层（世界层）**：`similarFields`（适配器已 `slice(0,3)`）→ **此处去重** →
        //     **取 `entryId`** → **二次查询** → `records.slice(0,3)`。
        //     ⇒ 位置 = **"取 `entryId` 之前、二次查询之前"**；
        //     ⇒ 语义 = **"二次查询最多放行 3 个不同内容"**（去重后可能只有 1~2 个 ⇒ 末行再截）
        //       —— 与另 4 处的"**取 3 条不同内容**"**不完全同义**。
        //   · **另 4 处**（角色 `_auraLayer` / 场景 `_auraLayerForScene` / 应物 `_auraLayerForObject` /
        //     玩家 `_auraLayerForPlayer`）：那 4 处是
        //     `searchResults`（已按分数降序）→ **去重** → `threshold = 0.6` → 排序 →
        //     `slice(0,3)` ⇒ 位置 = **"打分之后、取 Top-3 之前"**。
        //   ★两处的**共同点**只有一条：都在**打分（余弦）之后**（⇒ 不改变排序语义）。
        //     若在打分前去重 ⇒ 同内容两份被当成一份参与竞争，可能挤掉另一内容（本批无此问题）。
        const entryIds = this._dedupeByContent(similarFields).map(f => f.record?.entryId).filter(Boolean);
        if (!entryIds.length) return [];

        const records = await ChronicleV2.find({
            gameId: worldYaoProfile?.gameId,
            saveId: worldYaoProfile?.saveId,
            entryId: { $in: entryIds },
            ownerType: 'world'
        }).lean();

        for (const r of records) {
            const match = similarFields.find(f => f.record?.entryId === r.entryId);
            r._source = 'aura';
            r._auraScore = match?.score || 0;
        }

        return records.slice(0, 3);
    }

    // ===== 世界第四层：象数共振 =====
    static async _xiangLayerForWorld(gameId, saveId, worldYaoProfile) {
        if (!worldYaoProfile?.hexagram) return [];

        const queryBead = {
            yaoProfile: {
                hexagram: worldYaoProfile.hexagram,
                wuxing: { palaceElement: xiangshuField.palaceElementOf(worldYaoProfile.hexagram) }
            }
        };

        const result = await ChronicleQueryEngineV2.xiangResonance({
            gameId, saveId, queryBead,
            options: { layers: ['sameHexagram', 'generating'], maxResults: 3, minScore: 0.3 }
        });

        if (!result?.beads?.length) return [];

        const beadIdToScore = new Map();
        if (result.resonanceScores) {
            for (const rs of result.resonanceScores) {
                beadIdToScore.set(rs.beadId, rs.totalScore);
            }
        }

        const records = await ChronicleV2.find({
            _id: { $in: result.beads.map(id => {
                try { return require('mongoose').Types.ObjectId(id); } catch (e) { return id; }
            }) },
            ownerType: 'world'
        }).lean();

        for (const r of records) {
            const idStr = r._id?.toString?.() || r._id || r.entryId;
            r._source = 'xiang';
            r._xiangScore = beadIdToScore.get(idStr) || 0;
        }

        return records;
    }

    // ═══════════════════════════════════════════════════════════
    // 玩家视角三层漏斗（PLAYER-PERSPECTIVE v1.0）
    // ═══════════════════════════════════════════════════════════

    /**
     * 玩家视角三层漏斗：构建玩家行为经历上下文
     *
     * 与 build() 的区别：
     * - build(): 角色经历检索（"这个角色经历过什么"）
     * - buildForPlayer(): 玩家行为检索（"此玩家在各场景中的一致性行为模式"）
     *
     * 设计对齐：接口签名与 buildForWorld() 一致，返回结构与 build() 一致
     *
     * @param {String} saveId - 存档 ID（玩家行为珠子作用域）
     * @param {Object} sceneContext - 场景上下文（用于场域匹配）
     * @param {String} playerInput - 玩家输入（可选，用于第一层精确匹配）
     * @param {String} userId - 用户 ID（可选，供 Embedding 读取配置）
     * @param {String} gameId - 游戏 ID（可选，供 xiangResonance 使用）
     * @param {Object} playerYaoProfile - 玩家先天+后天卦象侧写（用于第四层象数共振）
     *   { congenitalHexagram, acquiredHexagram, wuxing: { palaceElement } }
     * @returns {Object} { sources: { exact, aura, pattern, xiang, final }, playerExperiences, experiences }
     */
    static async buildForPlayer(saveId, sceneContext, playerInput = null, userId = null, gameId = null, playerYaoProfile = null) {
        const layers = { exact: [], aura: [], pattern: [], xiang: [], final: [] };
        const playerExperiences = {
            inputMatches: false,
            matchedKeywords: [],
            auraMatched: false,
            patternsDetected: 0,
            patternDescriptions: [],
            xiangMatched: false
        };

        try {
            // 获取玩家后天观法状态
            const playerAcquiredState = await this._getPlayerAcquiredState(saveId);

            // 第一层：行为关键词精确匹配
            let needAura = true, needXiang = true;
            if (playerInput && playerInput.length > 0) {
                try {
                    const exactResult = await this._exactLayerForPlayer(saveId, playerInput, gameId);
                    layers.exact = exactResult.exact || [];
                    playerExperiences.inputMatches = exactResult.inputMatches || false;
                    playerExperiences.matchedKeywords = exactResult.matchedKeywords || [];
                    if (layers.exact.length > 0) needAura = false;
                } catch (e) {
                    Logger.warn('[ContextBuilder] player exact 层失败:', e.message);
                }
            }

            // 第二层：后天观法状态场域匹配
            if (needAura && playerAcquiredState) {
                try {
                    layers.aura = await this._auraLayerForPlayer(saveId, playerAcquiredState, userId, gameId);
                    playerExperiences.auraMatched = layers.aura.length > 0;
                } catch (e) {
                    Logger.warn('[ContextBuilder] player aura 层失败:', e.message);
                }
            }

            // 第三层：行为模式识别（玩家视角专属）
            if (playerAcquiredState) {
                try {
                    layers.pattern = await this._patternLayerForPlayer(saveId, playerAcquiredState);
                    playerExperiences.patternsDetected = layers.pattern.length;
                    playerExperiences.patternDescriptions = layers.pattern.map(p => p.description);
                } catch (e) {
                    Logger.warn('[ContextBuilder] player pattern 层失败:', e.message);
                }
            }

            // 第四层：象数共振
            if (gameId && saveId && playerYaoProfile) {
                try {
                    layers.xiang = await this._xiangLayerForPlayer(saveId, playerYaoProfile, gameId);
                    playerExperiences.xiangMatched = layers.xiang.length > 0;
                } catch (e) {
                    Logger.warn('[ContextBuilder] player xiang 层失败:', e.message);
                }
            }

            // 合并去重（exact → aura → xiang，pattern 不是珠子记录，不加入 final）
            const seen = new Set();
            for (const record of [...layers.exact, ...layers.aura, ...layers.xiang]) {
                if (record && !seen.has(record.entryId)) {
                    seen.add(record.entryId);
                    layers.final.push(record);
                }
            }

            // 压缩输出
            const currentDate = sceneContext?.currentDate || { origin: 1, epoch: 1, cycle: 1, era: 1, year: 1, month: 1, day: 1, hour: 0 };
            const experiences = layers.final.map(r => this._compressByTimeDistance(r, currentDate));

            Logger.info(`[ContextBuilder] player 漏斗: exact=${layers.exact.length}, aura=${layers.aura.length}, pattern=${layers.pattern.length}, xiang=${layers.xiang.length}, final=${layers.final.length}`);

            return { sources: layers, playerExperiences, experiences };
        } catch (error) {
            Logger.error('[ContextBuilder] buildForPlayer 失败:', error);
            return { sources: layers, playerExperiences, experiences: [] };
        }
    }

    // ===== 玩家第一层：行为关键词精确匹配 =====
    static async _exactLayerForPlayer(saveId, playerInput, gameId) {
        const behaviorKeywords = this._extractBehaviorKeywords(playerInput);
        if (!behaviorKeywords) {
            return { exact: [], inputMatches: false, matchedKeywords: [] };
        }

        const query = {
            saveId,
            ownerType: 'player'
        };
        if (gameId) query.gameId = gameId;

        query.$or = [
            { summary: { $regex: behaviorKeywords, $options: 'i' } },
            { 'reflection.description': { $regex: behaviorKeywords, $options: 'i' } },
            { 'metadata.triggerChoice': { $regex: behaviorKeywords, $options: 'i' } }
        ];

        const records = await ChronicleV2.find(query)
            .sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1 })
            .limit(3)
            .lean();

        return {
            exact: records,
            inputMatches: records.length > 0,
            matchedKeywords: behaviorKeywords.split('|')
        };
    }

    // ===== 玩家第二层：后天观法状态场域匹配 =====
    // ★TD-20260929-ADAPTER（甲·配套 S-5）：本层 `saveId` **已是第 1 形参**（`buildForPlayer` `:1348` 已下传）
    //   ⇒ 无需改签名；只需把 `gameId`/`saveId` 塞进 `filters` 上参（见下方 `searchVectors`）。
    static async _auraLayerForPlayer(saveId, playerAcquiredState, userId = null, gameId = null) {
        if (!playerAcquiredState) return [];

        const playerAura = this._buildPlayerAura(playerAcquiredState);
        let playerVector = null;

        try {
            playerVector = await EmbeddingUtil.getEmbedding(playerAura, null, userId);
        } catch (e) {
            Logger.warn('[ContextBuilder] 玩家 Embedding API 失败:', e.message);
            return [];
        }

        if (!playerVector) return [];

        let searchResults = [];
        try {
            searchResults = await EmbeddingUtil.searchVectors(
                userId || saveId,
                playerVector,
                10,
                // ★甲·配套（S-5）：只**多传两个键**（`gameId`/`saveId`）。
                //   ★④-22 原值留痕（本处改前逐字·TD-20260929-ADAPTER §二.1 S-5）：
                //     「★★本批**不许**补 `ownerId` —— 本层空在**半键**（`embedding.js:70` 的 `&&`）：
                //      `{ownerType:'player'}` 无 `ownerId` ⇒ 落 `:74` 回退键 `characterAnchor.characterId`，
                //      而真库 `player` 带向量 22 颗里命中该字段 = **0/22** ⇒ **本层恒空**。
                //      补 `ownerId` 须先定音"玩家珠 `ownerId` 是否恒 = `userId`"（**G-3/S-3 = 另批**）。」
                //     ＋同批另写一句「⇒ 收口**救不了**这一层：传参前后 `auraCount` **均为 0**（零变化）」。
                //   ★★TD-20260930-C3（**`G-3/S-3` 所指的"另批"即本批**·负责人 2026-09-30 定音已落·
                //     见该令 §三 解禁记录）：**补 `ownerId: userId`** ⇒ 半键变**双键齐** ⇒ 走 owner 过滤。
                //     ★**只满足** `embedding.js` 的 `ownerType && ownerId` 合取式，**不改**它（半键语义照 `G-3`：
                //     缺一就不走 owner 过滤 ⇒ `userId` 为 `null`（匿名）时本键为 `null` ⇒ 合取假 ⇒ **逐字回旧行为**）。
                //   ★★**治不到底**（③-7：本行**不得**被读成"玩家 aura 修好了"）——它只堵
                //     "半键 ⇒ 回退键 ⇒ 真库命中 **0/22**"这一条；治完**上限仍是 3 颗**
                //     （本层阈值 `0.6` → `resonant.slice(0, 3)` → 二次查询 `{saveId, ownerType:'player', entryId:$in}` 收口），
                //     ★且真库 220 次真向量对拍 `records` 分布 **{0:4, 1:40, 2:3, 3:63}** ⇒ **下界仍是 0**（见该令 §二）。
                { ownerType: 'player', ownerId: userId, timeWindowDays: 365, gameId, saveId }
            );
        } catch (e) {
            Logger.warn('[ContextBuilder] 玩家向量检索失败:', e.message);
            return [];
        }

        // ★TD-20260929-ADAPTER（乙）：同批按内容去重（★本层候选**今天已非空** ⇒ 本行**今日已有出参影响**；
        //   形态上与另四处一致，防"同档同内容挤占"——该风险**已随 C3 落地成为现实**，不再是"将来"）。
        //   ★④-22 旧句留痕（TD-20260929-ADAPTER 原文·TD-20260930-ANCHORHARDEN 订正）：
        //     「同批按内容去重（**本层候选恒空 ⇒ 今日无出参影响**；形态上与另四处一致，
        //       防"**将来半键一修好**就遇到同档同内容挤占"）。」
        //   ⇒ 旧句**今日已假**（`G-3/S-3` 所指的"另批"= C3 已落地）：本层候选 22 颗（`ownerId` 补齐的玩家层），
        //     本层出参 `records` 0~3（`0.6` 阈值 → `slice(0,3)` → `saveId` 二次收口，下界仍为 0）。
        searchResults = this._dedupeByContent(searchResults);

        const threshold = 0.6;
        const resonant = searchResults.filter(r => r.score >= threshold);
        resonant.sort((a, b) => b.score - a.score);

        const topRecords = resonant.slice(0, 3);
        if (topRecords.length === 0) return [];

        // 按 entryId 二次查询完整文档
        const entryIds = topRecords.map(r => r.record?.entryId).filter(Boolean);
        let records = [];
        if (entryIds.length > 0) {
            records = await ChronicleV2.find({
                saveId,
                ownerType: 'player',
                entryId: { $in: entryIds }
            }).lean();
        }

        // 标记 aura 来源
        const entryIdToScore = new Map(topRecords.map(r => [r.record?.entryId, r.score]));
        for (const r of records) {
            r._source = 'aura';
            r._auraScore = entryIdToScore.get(r.entryId) || 0;
        }

        return records;
    }

    // ===== 玩家第三层：行为模式识别（玩家视角专属） =====
    static async _patternLayerForPlayer(saveId, playerAcquiredState) {
        const patterns = [];
        const dims = playerAcquiredState?.dimensions;

        if (dims) {
            // 介入深度模式
            if (dims.interventionDepth?.value < 0.33) {
                patterns.push({ type: 'dimension', description: '遇险时倾向退避自保' });
            } else if (dims.interventionDepth?.value > 0.66) {
                patterns.push({ type: 'dimension', description: '遇事倾向主动干预、迎难而上' });
            }

            // 情感表达模式
            if (dims.emotionalExpression?.value < 0.33) {
                patterns.push({ type: 'dimension', description: '情感内敛，喜怒不形于色' });
            } else if (dims.emotionalExpression?.value > 0.66) {
                patterns.push({ type: 'dimension', description: '情感外露，喜怒形于色' });
            }

            // 时间取向模式
            if (dims.timeOrientation?.value < 0.33) {
                patterns.push({ type: 'dimension', description: '沉湎过往，难以释怀' });
            } else if (dims.timeOrientation?.value > 0.66) {
                patterns.push({ type: 'dimension', description: '着眼未来，不拘泥于过去' });
            }

            // 空间取向模式
            if (dims.spaceOrientation?.value < 0.33) {
                patterns.push({ type: 'dimension', description: '行事保守，不愿冒险' });
            } else if (dims.spaceOrientation?.value > 0.66) {
                patterns.push({ type: 'dimension', description: '行事进取，敢于开拓' });
            }
        }

        // 跨场景行为一致性（简化版：按 eventType 统计近30天玩家行为分布）
        try {
            const { UserSave } = require('../models');
            const save = await UserSave.findById(saveId).select('data.worldState.gameTime').lean();
            const currentDay = save?.data?.worldState?.gameTime?.day || 1;
            const currentYear = save?.data?.worldState?.gameTime?.year || 1;
            const currentMonth = save?.data?.worldState?.gameTime?.month || 1;

            const behaviorDist = await ChronicleV2.aggregate([
                {
                    $match: {
                        saveId,
                        ownerType: 'player',
                        $or: [
                            { 'spacetime.day': { $gte: Math.max(1, currentDay - 30) }, 'spacetime.month': currentMonth, 'spacetime.year': currentYear },
                            { 'spacetime.month': { $gt: currentMonth }, 'spacetime.year': currentYear }
                        ]
                    }
                },
                { $group: { _id: '$eventType', count: { $sum: 1 } } }
            ]);

            if (behaviorDist.length > 0) {
                const total = behaviorDist.reduce((sum, b) => sum + b.count, 0);
                const dominant = behaviorDist.sort((a, b) => b.count - a.count)[0];
                if (dominant && total > 0 && dominant.count / total > 0.5) {
                    const eventTypeNames = {
                        dialogue: '对话交流',
                        move: '场景移动',
                        combat: '战斗冲突',
                        state_change: '状态转变',
                        event_trigger: '事件触发',
                        experience: '经历感悟'
                    };
                    const name = eventTypeNames[dominant._id] || dominant._id;
                    patterns.push({ type: 'cross-scene', description: `近月来以${name}为主，占总行为${Math.round(dominant.count / total * 100)}%` });
                }
            }
        } catch (e) {
            Logger.warn('[ContextBuilder] 跨场景行为统计失败:', e.message);
        }

        return patterns;
    }

    // ===== 玩家第四层：象数共振 =====
    static async _xiangLayerForPlayer(saveId, playerYaoProfile, gameId) {
        if (!playerYaoProfile) return [];
        const hexagram = playerYaoProfile.acquiredHexagram || playerYaoProfile.congenitalHexagram;
        if (!hexagram) return [];

        const queryBead = {
            yaoProfile: {
                hexagram,
                wuxing: { palaceElement: playerYaoProfile.wuxing?.palaceElement || xiangshuField.palaceElementOf(hexagram) }
            }
        };

        const result = await ChronicleQueryEngineV2.xiangResonance({
            gameId, saveId, queryBead,
            options: { layers: ['sameHexagram', 'generating'], maxResults: 3, minScore: 0.3 }
        });

        if (!result?.records?.length) return [];

        // 过滤 ownerType='player' 的珠子
        const entryIds = result.records.map(r => r.entryId).filter(Boolean);
        if (entryIds.length === 0) return [];

        const records = await ChronicleV2.find({
            gameId, saveId,
            ownerType: 'player',
            entryId: { $in: entryIds }
        }).lean();

        const beadIdToScore = new Map(result.records.map(r => [r.entryId, r.score]));
        for (const r of records) {
            const idStr = r._id?.toString?.() || r._id || r.entryId;
            r._source = 'xiang';
            r._xiangScore = beadIdToScore.get(idStr) || 0;
        }

        return records;
    }
}

// 兜底层缓存
ExperienceContextBuilder._fallbackCache = new Map();

module.exports = ExperienceContextBuilder;
