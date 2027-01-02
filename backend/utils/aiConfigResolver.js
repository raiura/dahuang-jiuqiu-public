const { UserAIConfig } = require('../models');
const Logger = require('./logger');
const { decryptApiKeysDeep } = require('./encryption');
// ★TD-20261005-AURAFALLBACK-P2：把 `process` 显式取成本模块的依赖（**行为零变化**——它就是全局那个对象）。
//   ★理由（可复跑·实测）：本仓反事实走 `Module._compile` **进程内内存变异**（判例 ④-42 的口径）；
//     而 `_compile` 出来的副本**拿到的是另一份 `process`** ⇒ 单测里 `process.env.SILICONFLOW_API_KEY = …`
//     这一类**env 夹具到不了副本里**（实测：父侧 `"sk-env"`，副本侧 `undefined`）。
//     显式 `require('process')` 后，单测可像钉 `../models`/`./probeLogger` 一样把它**钉回本进程那一份**
//     ⇒ **env 级（③）也能被反事实覆盖**。★生产路径不变：`require('process') === global.process`。
const process = require('process');

/**
 * AI 配置解析器
 * 
 * 统一解决后端服务 AI 配置来源问题。
 * 
 * ★★TD-20261025-AICFG-G5（雷 2026-10-25 定音 K2「预设为准」）——**换位后新序 = 唯一权威口径**：
 *   ① fallbackSettings（前端传入，**只看 apiKey、原样返回**）
 *   ② 用户预设组（**三级**）：②a `isDefault === true` 且有 apiKey ＞ ②b 非内置（`!isBuiltin`）且有 apiKey
 *      ＞ ②c 任意有 apiKey（**数组序兜底**）
 *   ③ 顶层 UserAIConfig 三键（★**降为兜底·不删**——真库存在「顶层有 key、预设 0 条」的档案，删了就直接掉到全局 Setting）
 *   ④ 全局 Setting（旧版兼容）
 *   ⑤ process.env（最终兜底）
 *   ★**每级返回字段集不变**：顶层分支返顶层 `chainOfThought`/`context`/`modules`（`:156/:160/:154`），
 *     预设分支返 `activePreset.config?.chainOfThought` 等（`:189/:191`）——换位只动**优先级**，不动解析与解密。
 *   ★旧序（顶层优先）**仍并行算一份影值**，仅作迁移期双读 probe（`_probeAiCfgOrder`）的对照读数，**不参与取用**。
 * 
 * UserAIConfig.presets[] 由前端管理；★G5 后**预设是权威取用层**，顶层字段降为兜底
 * （前端「应用预设」仍会镜像写顶层——两条写口的一致性由 G3/D6「选中态落库」收口，不在本批）。
 */

// ══════════════════════════════════════════════════════════════════════════════════════════
// ★★TD-20261005-AURAFALLBACK-P2 · 批 B（**全局兜底**）——**Embedding 配置来源链的单一权威**
//
// ★★负责人 **2026-10-05** 裁：「**嗯，先用 b 和 c，记得做好埋点和备注，后续可能会修改**」
//   ⇒ 本条 = **过渡设计（B+C）**，★**后续可能会修改**。★若将来要改成 A（带身份·按 `saveId`
//     恢复 `userId`）⇒ **只动 `getEmbeddingConfig` 这一处 + `embedding.js` 的调用点**，
//     ★**本常量与下面那个解析器分支就是唯一要改的地方**（逐处备注见「改 A 索引」）。
//
// ★★**回退方式（怎么变回原样 = 只有 B 之前的样子）**：
//   ① ★**最省事**：保持 `EMB_BORROW_GLOBAL_CHAT_KEY = false`（默认已关）⇒ 全局 Setting 这一级
//      **永不取用**，行为 = 改动前（只多一行 `级链=…` 的**读数**，零取用面）。
//   ② ★**彻底回退**：删掉本注释块 + `EMB_CFG_SOURCE_CHAIN` + `EMB_BORROW_GLOBAL_CHAT_KEY`
//      + 解析器里 `④全局Setting` 那个 `if (…)` 分支 + 针文里的 `级链=`/`Setting=` 两格
//      （`embedding.js:174` 一行**本批未改**，无需回退）。
//   ★两法都不动 DB、不动 `.env`。
//
// ★**为什么"来源链"必须收在这一处（单一权威）**：调用点（`experienceContextBuilder._auraLayerForScene`）
//   手上只有 `{apiKey,apiUrl,model,dimensions}`——**从它反推来源是猜**（违"打的是数不是猜"）。
//   ★"预设 / env / 全局 Setting"这个**判定本身**只发生在本类里 ⇒ 来源链的**顺序与启用面**只能有**一个**声明处。
//   ★于是：**声明 = `EMB_CFG_SOURCE_CHAIN`（下面）**，**实现 = `getEmbeddingConfig` 内的同序分支**，
//     **观测 = 针文的 `级链=` 格**——三者同源；★漂移可机检（见回执 §锚·顺序锚）。
//
// ★"轮"的口径：**同 针名 × 同 userId，60 s 时间桶内只留首条**；桶内被抑制条数计入下一条的
//   `限流抑制=N`（★不静默丢数）。★走本仓成法 `probe(...)`（生产落盘 `backend/logs/guanwai-probes.log`），
//   **禁用 `Logger.debug`**（生产不落盘·`WHENTRIGGER` Q-7）。★失效静默，埋点永不阻塞解析。
// ══════════════════════════════════════════════════════════════════════════════════════════

/**
 * ★★批 B 的**唯一权威**：Embedding 配置来源链（**有序**·逐级可观测）。
 * ★`id` = 针文 `级=` 格用的**逐字**名（★改这里 = 改针文口径 ⇒ 回执须同步）。
 * ★`order` 只作**声明**用；★**真正的次序由 `getEmbeddingConfig` 的 if 链承担**——
 *   两者必须同序（顺序锚会红着说话）。
 * ★`enabled:false` 的级**不取用**，但**仍在链上可见**（针文 `级链=` 会标 `未启用`）——
 *   这是"根因写进备注、能力先不打开"的落地形态（★负责人"后续可能会修改"）。
 * ★★**不许把任何"某个用户的私有预设"放进本表**：借用他人预设 = 改身份与权限边界 ⇒ 停手只报。
 */
const EMB_CFG_SOURCE_CHAIN = [
    { order: 1, id: '①传入',        source: '调用方 fallbackConfig',              enabled: true,
      borrowsOtherUser: false, note: '最高优先（承既有语义·未动）' },
    { order: 2, id: '②预设',        source: 'UserAIConfig.embeddingConfig（按 userId）', enabled: true,
      borrowsOtherUser: false, note: '★需 userId；无 userId 时整级被跳过（今天的真实现场）' },
    { order: 3, id: '③env',         source: 'process.env.SILICONFLOW_API_KEY',    enabled: true,
      borrowsOtherUser: false, note: '全局·与身份无关 ⇒ B 的**推荐主级**（配法见 embedding.js:174 备注）' },
    { order: 4, id: '④全局Setting', source: 'settings 集合的单篇全局 Setting.apiKey（跨用途复用）', enabled: false,
      borrowsOtherUser: false,
      note: '★过渡级：该档今天存的是**对话**明文 key（`deepseek-flash`·真库实读）⇒ 跨用途复用'
          + '（换 embeddings 端点+模型+维度）；★且 Setting 模型**未声明** embeddingConfig，'
          + '故它**不是**"embedding 专用全局键"的载体 ⇒ 默认关（须定音才开）' }
];

/**
 * ★★批 B 的**唯一开关**：是否允许第 ④ 级（全局 Setting 的**对话** key 跨用途复用）参与解析。
 * ★**默认 false**（= 今天真库形态下**行为与改动前逐字相同**；第 ④ 级只在针文 `级链=` 上可见）。
 * ★翻成 `true` 之前必须有一次**明确定音**：它等于"允许用对话模型的 key 去调向量端点"，
 *   并且要求该 key 对 `api.siliconflow.cn` 有效（否则只换一种错法：401，而非今天的"未配置"）。
 * ★禁：把它做成"自动试探/自动回落到某个用户预设"——那会踩"陌生人借用"红线。
 */
const EMB_BORROW_GLOBAL_CHAT_KEY = false;

/** ★针文用的**链声明串**（从常量生成 ⇒ 与声明零漂移；★不打印任何 key 本体） */
function _embSourceChainText() {
    return EMB_CFG_SOURCE_CHAIN
        .map(t => `${t.id}${_embTierEffective(t) ? '' : '(未启用)'}`)
        .join('>');
}
/** ★某级**此刻是否真的可取用**（= 声明 enabled ∧ 唯一开关）——针文与 getter 共用同一判据 */
function _embTierEffective(t) {
    if (t.id === '④全局Setting') return t.enabled && EMB_BORROW_GLOBAL_CHAT_KEY;
    return t.enabled;
}

const _EMB_CFG_PROBE = '象-配置-解析';
const _EMB_PROBE_WINDOW_MS = 60000;
const _embCfgProbeWindow = new Map();   // `${针名}|${userId}` → { at, suppressed }
function _probeEmbeddingConfig(userId, fallbackConfig, cfg, trace) {
    try {
        const { probe } = require('./probeLogger');
        if (typeof probe !== 'function') return;
        const key = `${_EMB_CFG_PROBE}|${userId || '-'}`;
        const now = Date.now();
        const prev = _embCfgProbeWindow.get(key);
        if (prev && now - prev.at < _EMB_PROBE_WINDOW_MS) { prev.suppressed += 1; return; }
        const suppressed = prev ? prev.suppressed : 0;
        if (_embCfgProbeWindow.size > 400) _embCfgProbeWindow.clear();
        _embCfgProbeWindow.set(key, { at: now, suppressed: 0 });
        const hasKey = !!(cfg && cfg.apiKey);
        // ★批 B：★不论解析器内部调用位置（回调形参也叫 trace）如何，本行一律打**类级**那一条轨迹 ——
        //   ★外层变量 `_lastEmbCfgTrace` 是**单一权威**，`trace` 形参只是调用方传进来的镜像。
        const tr = trace || _lastEmbCfgTrace;
        probe(_EMB_CFG_PROBE,
            `级=${tr.level} 预设=${tr.preset} 预设启用=${tr.presetEnabled} 解密=${tr.decrypt}`
            + ` 维度=${cfg && cfg.dimensions != null ? cfg.dimensions : '-'} 拿到=${hasKey ? '是' : '否'}`
            + ` 回落空=${hasKey ? '否' : '是'} userId=${userId ? '有' : '无'}`
            + ` 传入兜底=${fallbackConfig && fallbackConfig.apiKey ? '有' : '无'}`
            // ★批 B 新增三格（逐格含义见回执 §丙）：
            + ` Setting=${tr.setting} Setting启用=${tr.settingEnabled} 跨用途=${tr.leadingUse === true ? '是' : '否'}`
            // ★批 B 新增：**本次解析时**的完整链声明（哪几级在链上、哪几级今天被关着）
            + ` 级链=${_embSourceChainText()}`
            + ` 限流窗=${_EMB_PROBE_WINDOW_MS / 1000}s 限流抑制=${suppressed}`);
    } catch (_) { /* 埋点静默 */ }
}

// ★批 B：**上一次解析的轨迹**（类级·唯一权威）。★存在的唯一理由：让**调用点**（如
//   `experienceContextBuilder._auraLayerForScene`）能问一句"**这一支刚才是从哪一级拿到/没拿到**"，
//   而**不必**在调用点反推来源（反推 = 猜）。★只读 getter，见 `AIConfigResolver.lastEmbeddingTrace`。
let _lastEmbCfgTrace = { level: '无', preset: '未查', presetEnabled: '否', decrypt: '未读', setting: '未查', settingEnabled: '否', leadingUse: false };

// ══════════════════════════════════════════════════════════════════════════════════════════
// ★★TD-20261025-AICFG-G5 · 护栏 2：迁移期「双读」probe —— 旧序 / 新序 并行对照，一行读数
//
// ★为什么必须有它（不是可选装饰）：G5 把 `getUserAISettings` 的口径从「顶层优先」换成「预设为准」，
//   而**换位会改变真实连接**（P1 反审查实测：真库有一篇用户顶层 key 与预设 key 并不相同 ⇒ 后台链换 key），
//   这条链背后有 15 处后台调用点、**没有任何 UI 能告诉用户"此刻吃的是谁"**。
//   迁移期必须能当场回答：**同一个用户，旧序会选中谁、新序选中谁、差在哪一格（key/url/model/CoT）**。
//
// ★口径纪律（逐条照同文件 `_probeEmbeddingConfig` `:95-121` 的成法，不新造机制）：
//   ① **单出口**：只在 `getUserAISettings` 的 IIFE 唯一出口打**一行** ⇒ 一次调用恰一行，绝无重复发射路径；
//   ② **同一份数据**：影值取自**同一份已解密 `userConfig`**、**不额外 `findOne`**（真库 1 次 vs 2 次差）；
//   ③ **影值复用真出口对象**：两个候选返回值**就是**真出口要 `return` 的那两个对象
//      ⇒ "影子"与"真值"**不可能漂移**（自证风险归零）；
//   ④ **限流**：同 `针名 × userId`，60 s 桶内只留首条，桶内被压条数计入下一条 `限流抑制=`（★不静默丢数）；
//   ⑤ **落盘**：走 `probe(...)`（生产 `backend/logs/guanwai-probes.log`），**禁用 `Logger.debug`**（生产不落盘）；
//   ⑥ **凭据**：key 只打 `****尾4`（照 `:177` 成法），userId 只打尾 8；
//   ⑦ **不阻塞**：整段 `try { … } catch (_) {}`——埋点失败**绝不影响解析**（照 `:120`）。
//
// ★针名 `AI配置-口径冲突` 是**新针**：★**不复用** `象-配置-解析`（那是 embedding 的判据行，语义不同）。
// ══════════════════════════════════════════════════════════════════════════════════════════
const _AI_CFG_ORDER_PROBE = 'AI配置-口径冲突';
const _AI_CFG_PROBE_WINDOW_MS = 60000;
const _aiCfgOrderProbeWindow = new Map();   // `${针名}|${userId}` → { at, suppressed }

/** ★凭据面：key 只出 `****尾4`（空则 `空`）——与 `:177` 的 warn 同一成法 */
function _aiCfgKeyTail(k) {
    return k ? '****' + String(k).slice(-4) : '空';
}
/** ★CoT 单列成 `开/关`：二-4 唯一"能力级"差异（换位后可能静默关思维链），必须一眼可读 */
function _aiCfgOnOff(v) {
    return v && v.enabled ? '开' : '关';
}
/** ★预设名截断（日志单行可读，防长名/换行破坏一行一格） */
function _aiCfgName(name, n) {
    if (!name) return '-';
    const t = String(name).replace(/\s+/g, ' ');
    return t.length > n ? t.slice(0, n) + '…' : t;
}

/**
 * ★G5 护栏 2：打一行「旧序 / 新序」对照读数（唯一出口调用·恰一行）。
 * @param {string|null} userId
 * @param {{top:Object|null, preset:Object|null, presetLevel:string|null, presetName:string|null}|null} shadow
 *        `null` = 本次**没查档**（无 userId / 未进用户级）⇒ 针文 `顶=预=未查`（≠「查了没有」）。
 */
function _probeAiCfgOrder(userId, shadow) {
    try {
        const { probe } = require('./probeLogger');
        if (typeof probe !== 'function') return;
        const bucketKey = `${_AI_CFG_ORDER_PROBE}|${userId || '-'}`;
        const now = Date.now();
        const prev = _aiCfgOrderProbeWindow.get(bucketKey);
        if (prev && now - prev.at < _AI_CFG_PROBE_WINDOW_MS) { prev.suppressed += 1; return; }
        const suppressed = prev ? prev.suppressed : 0;
        if (_aiCfgOrderProbeWindow.size > 400) _aiCfgOrderProbeWindow.clear();
        _aiCfgOrderProbeWindow.set(bucketKey, { at: now, suppressed: 0 });

        const top = (shadow && shadow.top) || null;
        const pre = (shadow && shadow.preset) || null;
        // ★三格分字段判因（不把"换了 key / 换了 url / 换了 model"压成一个"冲突"）
        const keySame = (top && pre) ? (top.apiKey === pre.apiKey ? '是' : '否') : '-';
        const urlSame = (top && pre) ? ((top.apiUrl || '') === (pre.apiUrl || '') ? '是' : '否') : '-';
        const modelSame = (top && pre) ? ((top.model || '') === (pre.model || '') ? '是' : '否') : '-';
        // ★冲突判据：**两侧都能解析出 apiKey 且真有字段不同**才算冲突；单边缺失不是冲突
        const conflict = !!(top && pre && (keySame === '否' || urlSame === '否' || modelSame === '否'));
        const read = !shadow ? '未查' : null;

        probe(_AI_CFG_ORDER_PROBE,
            `口径冲突=${conflict ? '是' : '否'}`
            + ` 顶=${read || (top ? '有' : '无')} 预=${read || (pre ? '有' : '无')}`
            + ` 预设级=${(shadow && shadow.presetLevel) || '-'}`
            + ` 预设名=${_aiCfgName(shadow && shadow.presetName, 12)}`
            + ` key同=${keySame} url同=${urlSame} model同=${modelSame}`
            + ` CoT顶=${top ? _aiCfgOnOff(top.chainOfThought) : '-'} 预=${pre ? _aiCfgOnOff(pre.chainOfThought) : '-'}`
            + ` key顶=${_aiCfgKeyTail(top && top.apiKey)} key预=${_aiCfgKeyTail(pre && pre.apiKey)}`
            + ` 取用=新序`
            + ` userId=${userId ? '尾8=' + String(userId).slice(-8) : '无'}`
            + ` 限流窗=${_AI_CFG_PROBE_WINDOW_MS / 1000}s 限流抑制=${suppressed}`);
    } catch (_) { /* ★埋点静默：probe 失败绝不影响解析（护栏 2 的第 ⑦ 条） */ }
}

class AIConfigResolver {
    /**
     * 获取用户AI配置（扁平化 { apiKey, apiUrl, model }）
     * @param {string} userId - 用户ID
     * @param {Object} fallbackSettings - 传入的 fallback 配置（如前端传来的 aiSettings）
     * @returns {Promise<Object|null>} { apiKey, apiUrl, model } 或 null
     */
    static async getUserAISettings(userId, fallbackSettings = null) {
        // ★★TD-20261025-AICFG-G5（护栏 2）：照同文件 `getEmbeddingConfig`（`:340-457`）的 **IIFE 单出口成法**，
        //   把整段解析收进一个 async IIFE、以**唯一一处** `return _resolved;` 收口
        //   ⇒ 下面**一次调用恰打一行**「旧序/新序」对照读数，绝无第二条发射路径。
        //   ★故各行**保持原缩进**（刻意不为包装而重排：本批只换优先级，diff 里不该出现无谓的语义行）。
        // ★`_g5Shadow` = 双读影值（同一份已解密 `userConfig` 上并行算出的旧序候选/新序候选），
        //   **只供唯一出口的 probe 用、不参与取用**；`null` = 本次没查档（无 userId / 未进用户级）。
        let _g5Shadow = null;
        const _resolved = await (async () => {
        // 1. 优先使用传入的配置（前端直接传入）
        if (fallbackSettings && fallbackSettings.apiKey) {
            return fallbackSettings;
        }

        // 2. 从 UserAIConfig 读取用户配置
        //    ★G5 换位后本段次序 = ② 用户预设组（前）＞ ③ 顶层三键（后·**降为兜底·不删**）；
        //      两者仍共用**同一次查库、同一份解密结果**（不额外 findOne）。
        if (userId) {
            try {
                const rawConfig = await UserAIConfig.findOne({ userId });
                if (rawConfig) {
                    // 数据库中的 apiKey 已加密，需解密后使用
                    const userConfig = decryptApiKeysDeep(rawConfig.toObject ? rawConfig.toObject() : rawConfig);
                    // ★G5：**先把两个候选返回值都算出来**（同一份已解密 userConfig、零额外查库），再按新序取用——
                    //   · 旧序候选 `_topCfg`  = 顶层三键（= 换位前 `:148-162` 的返回对象，**形状逐字保留**）
                    //   · 新序候选 `_presetCfg` = 预设三级（= 换位前 `:168-192` 的返回对象，**形状逐字保留**）
                    //   ★两候选各只算一次、真出口**直接复用该对象** ⇒ "影子"与"真值"不可能漂移（护栏 2 第 ③ 条）。
                    const _topCfg = userConfig.apiKey ? {
                        apiKey: userConfig.apiKey,
                        apiUrl: userConfig.apiUrl,
                        model: userConfig.model,
                        // SETTINGS-P2-2026-0722 方案A：透传 modules（世界口吻/输出补充读取源），fail-open 为 null
                        modules: userConfig.modules || null,
                        // QMZ-20260813-007：思维链配置透传（凝练/独白链路消费）
                        chainOfThought: userConfig.chainOfThought || null,
                        // 2026-08-24 雷问「rawDialogue 次数设置生效没」钓出：context 未透传——
                        // 用户 DB 里 context.rawDialogue.rounds=12/tokenBudget=200000 从未进 aiSettings →
                        // dialogueContextBuilder:50 恒回退 contextRounds(前端默认3)——rawDialogue 次数从未生效。
                        context: userConfig.context || null
                    } : null;

                    // 2.5 用户预设组：★G5 后**提为第 ② 级（先于顶层）**——激活判定：isDefault > 非内置 > 任意有 apiKey
                    // ★2026-09-15（BUG-20260915-AIKEY-TESTFIXTURE）：判定结果必须**可见**——
                    // 旧实现静默落到 presets[0]（顶层 key 为空时），选中的可能是已被轮换的旧密钥，
                    // 只在下游表现为 401「api key ****xxxx is invalid」，无任何线索指向"选错了预设"。
                    // ★G5 追加：换位后"静默选中"的范围**变大**（用户没选的预设会赢过用户填的顶层）⇒ 可见性只增不减。
                    const presets = userConfig.presets || [];
                    const byDefault = presets.find(p => p.isDefault && p.apiKey);
                    const byCustom = presets.find(p => !p.isBuiltin && p.apiKey);
                    const activePreset = byDefault || byCustom || presets.find(p => p.apiKey);
                    const _how = activePreset ? (byDefault ? 'isDefault' : (byCustom ? '非内置优先' : '兜底首条有key')) : null;
                    const _presetCfg = activePreset ? {
                        apiKey: activePreset.apiKey,
                        apiUrl: activePreset.apiUrl,
                        model: activePreset.modelName || activePreset.model,
                        modules: userConfig.modules || null,
                        // QMZ-20260813-007：预设的思维链配置透传（嵌套在 config.chainOfThought）
                        chainOfThought: activePreset.config?.chainOfThought || null,
                        // 2026-08-24：context 透传（同顶层分支——preset 未配时用 userConfig 顶层）
                        context: userConfig.context || activePreset.config?.context || null
                    } : null;

                    // ★G5 双读影值（**只观测·不取用**）：两个候选对象即真出口那两个 ⇒ 影子永不漂移。
                    _g5Shadow = {
                        top: _topCfg,
                        preset: _presetCfg,
                        presetLevel: _how,
                        presetName: activePreset ? activePreset.name : null
                    };

                    // ★G5 新序 ②：**预设三级先取用**（isDefault > 非内置 > 任意有 key）
                    if (_presetCfg) {
                        const _tail = _aiCfgKeyTail(activePreset.apiKey);
                        if (!byDefault) {
                            // ★G5（2026-10-25 换位）改判：原文案「顶层 apiKey 为空」在换位后**是假话**
                            //   （顶层可能有值、只是已降为兜底）⇒ 改为**写明按哪一级选中**，并带上
                            //   「若报 401 请核对该级密钥」（该级 = 本次真正取用的预设级）。
                            Logger.warn(
                                `[AIConfigResolver] 按「${_how}」选中预设 "${activePreset.name}"（key=${_tail}）` +
                                `——顶层 apiKey ${userConfig.apiKey
                                    ? '有值但已降为兜底（本批口径：预设为准）'
                                    : '为空'}；` +
                                `若报 401 请核对**该预设级**密钥是否为当前有效密钥`
                            );
                        } else {
                            Logger.info(
                                `[AIConfigResolver] 按 isDefault 选中预设 "${activePreset.name}"（key=${_tail}）` +
                                `——若报 401 请核对**该预设级**密钥是否为当前有效密钥`
                            );
                        }
                        return _presetCfg;
                    }

                    // ★G5 新序 ③：**顶层三键降为兜底（不删）**——真库存在「顶层有 key、预设 0 条」的档案，
                    //   删/短路这一级会让该用户静默掉到全局 Setting（P1 反审查 §二-1 硬边界）。
                    if (_topCfg) {
                        return _topCfg;
                    }
                }
            } catch (e) {
                Logger.warn('[AIConfigResolver] 读取 UserAIConfig 失败:', e.message);
            }
        }

        // 3. 从全局 Setting 模型读取（旧版兼容）
        try {
            const { Setting } = require('../models');
            const globalSetting = await Setting.findOne({});
            if (globalSetting && globalSetting.apiKey) {
                return {
                    apiKey: globalSetting.apiKey,
                    apiUrl: globalSetting.apiUrl,
                    model: globalSetting.model
                };
            }
        } catch (e) {
            Logger.warn('[AIConfigResolver] 读取全局 Setting 失败:', e.message);
        }

        // 4. 从 process.env 读取（最后 fallback，用于没有用户配置的环境）
        if (process.env.SILICONFLOW_API_KEY || process.env.API_KEY) {
            return {
                apiKey: process.env.SILICONFLOW_API_KEY || process.env.API_KEY,
                apiUrl: process.env.SILICONFLOW_API_URL || process.env.CLOUD_API_URL || 'https://api.siliconflow.cn/v1',
                model: process.env.CLOUD_MODEL || 'Pro/deepseek-ai/DeepSeek-V3'
            };
        }

        Logger.warn('[AIConfigResolver] 未找到任何可用的 AI 配置');
        return null;
        })();
        // ★G5 护栏 2：**唯一出口**——一次调用恰打一行「旧序/新序」对照读数。
        //   ★整段在 `_probeAiCfgOrder` 内部 try/catch ⇒ 埋点失败**绝不影响解析**（返回的仍是 `_resolved`）。
        _probeAiCfgOrder(userId, _g5Shadow);
        return _resolved;
    }

    /**
     * 获取用户向量模型配置（Embedding 专用）
     * @param {string} userId - 用户ID
     * @param {Object} fallbackConfig - 传入的 fallback 配置
     * @returns {Promise<Object|null>} { apiKey, apiUrl, model, dimensions } 或 null
     */
    static async getEmbeddingConfig(userId, fallbackConfig = null) {
        // ★TD-20261005-AURALAYER-P2 针④-A：本函数体**逐字未动**，只在各级落点加"轨迹赋值"，
        //   并用一层 IIFE 把"唯一出口"收成一处（⇒ **一次调用恰打一行**，绝无重复发射路径）。
        //   ★故下面各行**保持原缩进**（刻意不为包装而重排：**本批只加针，diff 里不该出现语义行**）。
        //   轨迹字段：`level`（①传入/②预设/③env/无）· `preset`（未查/无/有）·
        //             `presetEnabled`（是/否）· `decrypt`（未读/ok/抛）
        // ★★TD-20261005-AURAFALLBACK-P2 批 B：本函数是 `EMB_CFG_SOURCE_CHAIN` 的**唯一实现**——
        //   ★下面 if 链的**次序 = 常量里的 `order`**（三者同源：声明 / 实现 / 针文 `级链=`）。
        //   ★新增 `setting`（未查/无/有）· `settingEnabled`（是/否）· `leadingUse`（是否跨用途复用）
        //     三格轨迹 + 第 ④ 级分支（**默认关**·见 `EMB_BORROW_GLOBAL_CHAT_KEY`）。
        const _probeTrace = { level: '无', preset: '未查', presetEnabled: '否', decrypt: '未读', setting: '未查', settingEnabled: '否', leadingUse: false };
        // ★批 B：把**同一条**轨迹对象挂到类级（唯一权威）——调用点靠它判"这一支从哪一级拿到的"。
        //   ★赋值在 IIFE **之前**：`await` 前后不会换对象 ⇒ 并发下也只会"值被更新"，不会"读到别人的对象"。
        _lastEmbCfgTrace = _probeTrace;
        const _resolvedCfg = await (async () => {
        // 1. 优先使用传入的配置
        if (fallbackConfig && fallbackConfig.apiKey) {
            _probeTrace.level = '①传入';
            return {
                apiKey: fallbackConfig.apiKey,
                apiUrl: fallbackConfig.apiUrl || 'https://api.siliconflow.cn/v1/embeddings',
                model: fallbackConfig.model || 'BAAI/bge-large-zh-v1.5',
                dimensions: fallbackConfig.dimensions || 1024
            };
        }

        // 2. 从 UserAIConfig 读取 embeddingConfig
        if (userId) {
            try {
                const rawConfig = await UserAIConfig.findOne({ userId });
                if (rawConfig) {
                    // ★针④-A 轨迹（**只读**）：★★"预设里到底有没有 key" 必须在**解密之前**读——
                    //   否则"解密失败"与"预设里本来就没有"在日志上**同形**，而这正是本针要分开的两件事。
                    //   ★`_rawSnap` 是原来那一句 `rawConfig.toObject ? rawConfig.toObject() : rawConfig`
                    //     的**逐字上提**（同值·只调用一次 ⇒ 行为逐位不变·⑤-19 承重行口径）。
                    const _rawSnap = rawConfig.toObject ? rawConfig.toObject() : rawConfig;
                    try {
                        _probeTrace.preset = _rawSnap.embeddingConfig ? '有' : '无';
                        _probeTrace.presetEnabled = _rawSnap.embeddingConfig && _rawSnap.embeddingConfig.enabled ? '是' : '否';
                    } catch (_) { _probeTrace.preset = '?'; }
                    // 数据库中的 apiKey 已加密，需解密后使用
                    const userConfig = decryptApiKeysDeep(_rawSnap);
                    _probeTrace.decrypt = 'ok';
                    if (userConfig.embeddingConfig && userConfig.embeddingConfig.enabled && userConfig.embeddingConfig.apiKey) {
                        _probeTrace.level = '②预设';
                        return {
                            apiKey: userConfig.embeddingConfig.apiKey,
                            apiUrl: userConfig.embeddingConfig.apiUrl,
                            model: userConfig.embeddingConfig.model,
                            dimensions: userConfig.embeddingConfig.dimensions
                        };
                    }
                } else {
                    _probeTrace.preset = '无';   // ★针④-A：查过了·该 user 没有 UserAIConfig 文档（≠ "没查"）
                }
            } catch (e) {
                _probeTrace.decrypt = '抛';
                Logger.warn('[AIConfigResolver] 读取 embeddingConfig 失败:', e.message);
            }
        }

        // 3. 从 process.env 读取（最后 fallback）
        if (process.env.SILICONFLOW_API_KEY) {
            _probeTrace.level = '③env';
            return {
                apiKey: process.env.SILICONFLOW_API_KEY,
                apiUrl: process.env.SILICONFLOW_EMBEDDING_URL || 'https://api.siliconflow.cn/v1/embeddings',
                model: 'BAAI/bge-large-zh-v1.5',
                dimensions: 1024
            };
        }

        // 4. ★★批 B 新增：**全局兜底**（`EMB_CFG_SOURCE_CHAIN[3]` = `④全局Setting`）
        //    ★负责人 2026-10-05：「先用 b 和 c……**后续可能会修改**」⇒ 本条 = **过渡级**。
        //    ★**为什么它落在 env 之后**：env（`SILICONFLOW_API_KEY`）是**与身份无关、且按名就是
        //      向量用的全局凭据**，比"拿对话 key 去调向量端点"更权威 ⇒ env 优先、本级别次之。
        //    ★**为什么默认关**（`EMB_BORROW_GLOBAL_CHAT_KEY = false`）：打开它 = 允许**跨用途复用**
        //      （真库该档今天存的是对话明文 key `deepseek-flash`）⇒ 属设计取舍 ⇒ **须一次定音**。
        //    ★**它绝不碰任何用户预设**：读的是 `settings` 集合那**一篇全局档**，与 `userId` 无关
        //      ⇒ 不构成"某个用户的私有预设被陌生人借用"（红线不动·见回执 §甲-②）。
        //    ★只读：`Setting.findOne({})`；**本批一行未写库**、未改 Setting 模型（故 `Setting=` 恒 `无`
        //      直到有人定音后补键——★这**正是**"须写库/改 Schema ⇒ 停手只报"的那一格）。
        if (EMB_BORROW_GLOBAL_CHAT_KEY) {
            try {
                const { Setting } = require('../models');
                const globalSetting = await Setting.findOne({});
                if (globalSetting && globalSetting.embeddingConfig && globalSetting.embeddingConfig.apiKey) {
                    // 正经路：全局档里将来真配了 embedding 专用键（须先改 Setting Schema，见备注）
                    const _rawG = globalSetting.toObject ? globalSetting.toObject() : globalSetting;
                    let _g = _rawG;
                    try { _g = decryptApiKeysDeep(_rawG); } catch (e) {
                        _probeTrace.decrypt = '抛';
                        Logger.warn('[AIConfigResolver] 全局 Setting embeddingConfig 解密失败:', e.message);
                        _g = null;
                    }
                    if (_g && _g.embeddingConfig && _g.embeddingConfig.apiKey) {
                        _probeTrace.setting = '有';
                        _probeTrace.settingEnabled = _g.embeddingConfig.enabled ? '是' : '否';
                        _probeTrace.level = '④全局Setting';
                        return {
                            apiKey: _g.embeddingConfig.apiKey,
                            apiUrl: _g.embeddingConfig.apiUrl,
                            model: _g.embeddingConfig.model,
                            dimensions: _g.embeddingConfig.dimensions
                        };
                    }
                }
                if (!_probeTrace.setting || _probeTrace.setting === '未查') _probeTrace.setting = '无';
                // 过渡路：跨用途复用该档的**对话** key（★端点/模型/维度一律换成 embedding 的，
                //   不去改库里任何东西；★`Setting` 档是有主运维件 ⇒ 不入 `EMB_CFG_SOURCE_CHAIN[3].borrowsOtherUser`）
                if (globalSetting && globalSetting.apiKey) {
                    const _g = globalSetting.toObject ? globalSetting.toObject() : globalSetting;
                    _probeTrace.setting = '有';
                    _probeTrace.leadingUse = true;
                    _probeTrace.level = '④全局Setting';
                    return {
                        apiKey: _g.apiKey,
                        apiUrl: process.env.SILICONFLOW_EMBEDDING_URL || 'https://api.siliconflow.cn/v1/embeddings',
                        model: 'BAAI/bge-large-zh-v1.5',
                        dimensions: 1024
                    };
                }
            } catch (e) {
                Logger.warn('[AIConfigResolver] 读取全局 Setting（embedding 兜底）失败:', e.message);
            }
        }

        _probeTrace.level = '无';
        Logger.warn('[AIConfigResolver] 未找到任何可用的 Embedding 配置');
        return null;
        })();
        _probeEmbeddingConfig(userId, fallbackConfig, _resolvedCfg, _probeTrace);   // ★针④-A：唯一出口·恰一行
        return _resolvedCfg;
    }

    /**
     * ★★批 B：**上一次 Embedding 配置解析的轨迹**（只读·唯一权威）。
     * 调用点用它回答"这一支刚才是从**哪一级**拿到 / 没拿到的"，★**不必**在调用点反推来源。
     * @returns {{level:string,preset:string,presetEnabled:string,decrypt:string,setting:string,settingEnabled:string,leadingUse:boolean}}
     *   ★`level` 取 `EMB_CFG_SOURCE_CHAIN` 里的**逐字** `id`，或 `无`（整条链都没拿到）。
     */
    static get lastEmbeddingTrace() {
        return { ..._lastEmbCfgTrace };   // ★浅拷贝：调用点改不到权威对象
    }

    /**
     * ★★批 B：来源链的**声明**（只读·供埋点/锚/文档对读）。
     * @returns {Array<{order:number,id:string,source:string,enabled:boolean,borrowsOtherUser:boolean,note:string}>}
     */
    static get embeddingSourceChain() {
        return EMB_CFG_SOURCE_CHAIN.map(t => ({ ...t, effective: _embTierEffective(t) }));
    }

    /**
     * 获取用户语音配置（TTS·voiceConfig·同构 getEmbeddingConfig）
     * @param {string} userId - 用户ID
     * @param {Object} fallbackConfig - 传入的 fallback 配置
     * @returns {Promise<Object|null>} { apiKey, apiUrl, model, defaultVoice } 或 null
     */
    static async getVoiceConfig(userId, fallbackConfig = null) {
        // 1. 优先使用传入的配置
        if (fallbackConfig && fallbackConfig.apiKey) {
            return {
                apiKey: fallbackConfig.apiKey,
                apiUrl: fallbackConfig.apiUrl || 'https://api.xiaomimimo.com/v1',
                model: fallbackConfig.model || 'mimo-v2.5-tts',
                defaultVoice: fallbackConfig.defaultVoice || 'mimo_default'
            };
        }

        // 2. 从 UserAIConfig 读取 voiceConfig
        if (userId) {
            try {
                const rawConfig = await UserAIConfig.findOne({ userId });
                if (rawConfig) {
                    // 数据库中的 apiKey 已加密，需解密后使用
                    const userConfig = decryptApiKeysDeep(rawConfig.toObject ? rawConfig.toObject() : rawConfig);
                    if (userConfig.voiceConfig && userConfig.voiceConfig.enabled && userConfig.voiceConfig.apiKey) {
                        return {
                            apiKey: userConfig.voiceConfig.apiKey,
                            apiUrl: userConfig.voiceConfig.apiUrl,
                            model: userConfig.voiceConfig.model,
                            defaultVoice: userConfig.voiceConfig.defaultVoice
                        };
                    }
                }
            } catch (e) {
                Logger.warn('[AIConfigResolver] 读取 voiceConfig 失败:', e.message);
            }
        }

        // 3. 从 process.env 读取（最后 fallback·雷提供的 MiMo key 兜底）
        if (process.env.MIMO_API_KEY) {
            return {
                apiKey: process.env.MIMO_API_KEY,
                apiUrl: process.env.MIMO_API_URL || 'https://api.xiaomimimo.com/v1',
                model: 'mimo-v2.5-tts',
                // 旁白叙述音色（2026-09-09 定音：独立于四 NPC 预设音色——冰糖/茉莉/voicedesign×2）
                defaultVoice: '白桦'
            };
        }

        Logger.warn('[AIConfigResolver] 未找到任何可用的 Voice 配置');
        return null;
    }

    /**
     * 快速检查是否有可用的 AI 配置
     * @param {string} userId 
     * @returns {Promise<boolean>}
     */
    static async hasConfig(userId) {
        const config = await this.getUserAISettings(userId);
        return config !== null && !!config.apiKey;
    }

    /**
     * 快速检查是否有可用的 Embedding 配置
     * @param {string} userId 
     * @returns {Promise<boolean>}
     */
    static async hasEmbeddingConfig(userId) {
        const config = await this.getEmbeddingConfig(userId);
        return config !== null && !!config.apiKey;
    }

    /**
     * 快速检查是否有可用的 Voice 配置
     * @param {string} userId
     * @returns {Promise<boolean>}
     */
    static async hasVoiceConfig(userId) {
        const config = await this.getVoiceConfig(userId);
        return config !== null && !!config.apiKey;
    }
}

module.exports = AIConfigResolver;
