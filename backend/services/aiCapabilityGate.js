/**
 * aiCapabilityGate — AI「能力开关」的**影子读口**（TD-20261023-AISWITCH · 2a）
 *
 * ## 做什么（一句话）
 *   只**读**"预设面"的能力格（`UserAIConfig.modules.<module>.enabled`）与"部署面"的 kill 读数，
 *   算出一个**只读**能力读数（`presetEnabled / source / kill / effectiveIfFlip`），供探针如实记录。
 *
 * ## ★2a 的边界（★这是本文件最容易被下一位改错的地方，逐条写死）
 *   1. **本文件不参与任何决策**。`MOVEFLOW_AI.ENABLED`（`movementNarrative.js:201`）仍然是
 *      生产唯一的能力门；本批**没有**任何调用方拿本文件的返回值去开关 AI。
 *   2. **过渡开关 `MOVEFLOW_AI_PRESET_ENABLED` 默认 false（关）**：为 false 时本模块只报读数、
 *      不参与决策。2a 里它连决策点都没有（真正的翻转在 2b，须雷实测）。
 *   3. **只读**：只做 `findOne().select('modules').lean()`；不写库、不做 schema 变更
 *      （`modules` 是 `Mixed`，本批不动模型）。
 *   4. **失败静默**：任何异常都收敛成 `source:'error'`，**绝不**向上抛、绝不阻塞主链。
 *      `movementNarrative.buildGenerateFn` 的 `require`/调用都在 try 里且 fire-and-forget。
 *
 * ## 读数语义（★每个字段一个口径，不许混）
 * | 字段 | 取值 | 含义 |
 * |:--|:--|:--|
 * | `presetEnabled` | `true` / `false` / `null` | 预设格里 `enabled` 的**布尔原值**；`null` = 无格/无值/非布尔 |
 * | `source` | `preset` / `unset` / `no-user` / `error` | 这个值的**来路**（`preset`=真读到了布尔） |
 * | `kill` | `on` / `off` | `MOVEFLOW_AI_ENABLED` 是否为 `'false'`/`'0'`（★迁移期新语义：**只能强制关**） |
 * | `effectiveIfFlip` | boolean | `presetEnabled===true && kill==='off'` —— 若 2b 翻过渡开关，AI 才会被这个合成判据放行 |
 *
 * ★**为什么 kill 与今天的 `MOVEFLOW_AI.ENABLED` 读法"看起来相反"**（R4 同名反义风险，P1 已登记）：
 *   今天该键是"`=== 'true'` 才开"；迁移后它要降级成 kill switch（"`'false'`/`'0'` 才强制关"）。
 *   ★2a **一字不改**今天的语义：`movementNarrative.js:201` 照旧 `=== 'true'` 才是开，
 *   本文件只是**并行记录**"迁移后这个 env 值会不会构成强制关"——两条口径在 2a 并存，故在探针里分格报告，
 *   下一位看日志时不会把"kill=off"误读成"AI 开着"（今天 env 未设 ⇒ AI 仍是关）。
 *
 * ## 为什么无 DB 连接时直接 `error` 而不是发查询
 *   mongoose 在未连接时 `findOne` 会**缓冲**（默认 10s）⇒ 影子读会变成一颗悬挂定时器，
 *   在 jest 无库套件/脚本场景里拖住进程、也会让探针读数迟到。**宁可诚实报 `error`，不制造悬挂**。
 *
 * ## 被放弃的方案
 *   - ❌ 把本文件做成"决策函数"并让 `buildGenerateFn` await 它：`buildGenerateFn` 必须**同步**
 *     返回 `函数|null`（V6b 锚钉的就是这一点），async 化会破既有 9 个锚 ⇒ 挪到 2b 另裁（门前移方案见令文 §二-4）。
 *   - ❌ 直接读 `aiConfigResolver.getUserAISettings()`：它带 apiKey 前置（`_readPresetEnabled` 只需 `modules`），
 *     且会在"无 key"时走预设分支 —— 影子读口不该继承这条链的副作用与成本。
 */

'use strict';

/** 过渡开关（★2b 翻转）：
 *  · **不设 ⇒ on**（生产走预设面，`采用=preset`）——2b 的"翻"就翻在这里；
 *  · 显式 `'false'` / `'0'` ⇒ off（**兼容期回退开关**：退回"老 env 门"模式）；
 *  ★仍进 `.env.example`（会典 80 §八.10 判据 4：env 键必须可发现），否则它是暗号。 */
const TRANSITION_ENV = 'MOVEFLOW_AI_PRESET_ENABLED';
/** ★2b：kill switch **新名**（语义"置位=强制关"；与旧名反义，故必须改名 —— 会典 104 D-C） */
const KILL_ENV = 'MOVEFLOW_AI_KILL';
/** ★2b 兼容期：**老名**（旧语义"`true`=开 / `false`=关"）——仍认，但会 probe 报"用了老名" */
const LEGACY_KILL_ENV = 'MOVEFLOW_AI_ENABLED';
/** 本批唯一消费模块（其余 28 键不动） */
const MODULE_MOVEMENT = 'movement';
/** 探针埋点名：★与 `movement-ai` **分开**（既有 9 锚按点读最后一行/每行带温度=，影子行不许混进去） */
const PROBE_POINT = 'ai-capability';

/**
 * ★★决策消费者登记表（TD-20261023-AISWITCH · P4 修正的核心）。
 *
 * 做什么：登记"**真的拿本模块读数去做开/关决定**"的代码点。
 * ★为什么必须有这张表（P3 反核抓到的判据设计错）：
 *   2a 的 `采用` 若由过渡开关**算**出来（`过渡开 ⇒ 采用=preset`），有两处不诚实——
 *   ①它是**近恒真式**（formatter 自己算的，不是观测到的决策）；
 *   ②若有人在 2a 期置 `MOVEFLOW_AI_PRESET_ENABLED=true`，它会打「采用=preset」，
 *     而**实际决策仍走 `movementNarrative.js` 的 env 门** ⇒ 探针**谎报**。
 *   现在 `采用` 只认**真实消费者的存在**：本表空 ⇒ `采用=env`（2a 事实）；
 *   2b 门前移落地后，把真实消费点（如 `buildGenerateFn:能力门`）登记进来 ⇒ `消费者=1`，
 *   `采用` 才允许跟随过渡开关/预设面联动。
 * ★★2a 纪律：本数组**必须保持空**。要加消费者 = 2b 施工（须雷实测），不是改主意的随手活。
 */
const DECISION_CONSUMERS = Object.freeze([
  // ★2b 施工：门前移已落地 —— **真实消费点 = `movementNarrative.buildGenerateFn` 的能力门**
  //   （`resolveGenerateFn` 先 await 本模块决策，再决定给函数还是 null）。⇒ `消费者=1`。
  { id: 'movementNarrative.buildGenerateFn', since: 'TD-20261023-AISWITCH-2b' }
]);

/** 决策消费者个数（探针 `消费者=0|1` 的来源；2a 恒 0） */
function decisionConsumerCount() {
  return DECISION_CONSUMERS.length;
}

/** 过渡开关读数：★2b 起**默认 on**；只有显式 `'false'` / `'0'` 才 off（兼容期回退） */
function isTransitionEnabled() {
  const raw = process.env[TRANSITION_ENV];
  if (raw === undefined || raw === null) return true;
  const v = String(raw).trim().toLowerCase();
  return !(v === 'false' || v === '0');
}

/** 新 kill 名读数（置位=强制关；`true/1/on/yes` 都算置位） */
function _readNewKill() {
  const raw = process.env[KILL_ENV];
  if (raw === undefined || raw === null) return 'off';
  const v = String(raw).trim().toLowerCase();
  return (v === 'true' || v === '1' || v === 'on' || v === 'yes') ? 'on' : 'off';
}

/** 老 kill 名读数（兼容期：旧语义 `false/0`=关；`true` 是旧"开"语义，由 legacy 兼容分支处理） */
function _readLegacyKill() {
  const raw = process.env[LEGACY_KILL_ENV];
  if (raw === undefined || raw === null) return 'off';
  const v = String(raw).trim().toLowerCase();
  return (v === 'false' || v === '0') ? 'on' : 'off';
}

/**
 * kill 读数（★2b）：**新名优先**；新名未设才回退老名（兼容期）。
 * ★`'off'` **不等于**"AI 开着"——它只表示"这个 env 值不构成强制关"。
 */
function readKill() {
  const newKill = _readNewKill();
  if (newKill === 'on') return 'on';
  return _readLegacyKill();
}

/** kill 读数明细（供 2b 决策 + 老名 probe） */
function readKillDetail() {
  const newKill = _readNewKill();
  const legacyKill = _readLegacyKill();
  const legacyEnvRaw = process.env[LEGACY_KILL_ENV];
  const legacyEnvOn = String(legacyEnvRaw || '').trim().toLowerCase() === 'true';
  return {
    kill: newKill === 'on' ? 'on' : legacyKill,
    legacyKillNameUsed: newKill !== 'on' && legacyKill === 'on',
    legacyEnvSet: legacyEnvRaw !== undefined && legacyEnvRaw !== null,
    legacyEnvOn
  };
}

/**
 * 读预设格：`UserAIConfig.modules[<module>].enabled`。
 * @returns {Promise<boolean|null>} 布尔原值；无格/无值/非布尔 ⇒ null（★**缺省按关**，见令文 D-A 建议①）
 * @throws 任何异常都上抛给 `resolveCapability` 收敛成 `source:'error'`（本函数不吞错，便于分层判因）
 */
async function _readPresetEnabled(userId, module) {
  // 无活动连接 ⇒ 不发查询（见文件头「为什么无 DB 连接时直接 error」）
  const mongoose = require('mongoose');
  if (!mongoose.connection || mongoose.connection.readyState !== 1) {
    throw new Error('NO_DB_CONNECTION');
  }
  // 惰性 require：避免与 models/index 在模块加载期成环（照仓库既有 lazy-require 口径）
  const { UserAIConfig } = require('../models');
  const doc = await UserAIConfig.findOne({ userId }).select('modules').lean();
  const modules = doc && doc.modules;
  if (!modules || typeof modules !== 'object') return null;
  const cell = modules[module];
  if (!cell || typeof cell !== 'object') return null;
  const enabled = cell.enabled;
  // ★Mixed 无强校验（`userAIConfig.js:84-85`）：`"true"`（字符串）与 `true` 是两回事。
  //   只认**布尔**；非布尔 = 无值（缺省关）——不猜、不转换（判例"静默错读"同族）。
  if (enabled === true) return true;
  if (enabled === false) return false;
  return null;
}

/**
 * 解析一个模块的能力读数（★只读、静默、不含决策）。
 * @param {{module?: string, userId?: string}} params
 * @returns {Promise<{presetEnabled: boolean|null, source: 'preset'|'unset'|'no-user'|'error', kill: 'on'|'off', effectiveIfFlip: boolean}>}
 */
async function resolveCapability({ module, userId } = {}) {
  const kill = readKill();
  try {
    // 无 userId ⇒ 取不到预设（`getUserAISettings` 同口径：`aiConfigResolver.js:142`）⇒ 明确报 no-user
    if (!userId) {
      return { presetEnabled: null, source: 'no-user', kill, effectiveIfFlip: false };
    }
    const mod = String(module || '').trim();
    if (!mod) {
      return { presetEnabled: null, source: 'unset', kill, effectiveIfFlip: false };
    }
    const presetEnabled = await _readPresetEnabled(userId, mod);
    if (presetEnabled === null) {
      return { presetEnabled: null, source: 'unset', kill, effectiveIfFlip: false };
    }
    return {
      presetEnabled,
      source: 'preset',
      kill,
      effectiveIfFlip: presetEnabled === true && kill === 'off'
    };
  } catch (_) {
    // ★静默：影子读口出错只值一行 `source=error`，绝不阻塞主链（更不重试）
    return { presetEnabled: null, source: 'error', kill, effectiveIfFlip: false };
  }
}

/**
 * 固定探针行（★逐字契约，便于机检）。
 *
 * `能力闸=<module> preset=<true|false|unset> source=<preset|unset|no-user|error> kill=<on|off> 过渡=<on|off> 采用=env 消费者=<0|1>`
 *
 * ★★`采用` 的口径（P4 修正：**只反映真实决策来源，不再跟过渡开关联动**）：
 *   - 2a（消费者=0）⇒ **恒为 `env`**：本批没有任何代码拿本模块读数做决策，
 *     决策仍由 `movementNarrative.js:201` 的 env 好门说了算。★即使有人置 `过渡=on`，
 *     `采用` 也必须是 `env` —— 否则就是探针谎报（这正是 P3 驳回的那一条）。
 *   - 2b（消费者≥1，登记进 `DECISION_CONSUMERS`）⇒ 才按过渡开关给出 `env`/`preset`。
 * ★为什么不让 `采用` 跟随 `effectiveIfFlip`：那样"过渡关 + preset true"会打出 `采用=preset`，
 *   等于在日志里**谎报**本批已改行为 —— 而这正是 2a 唯一要证伪的事。
 * ★`消费者` = `0|1`（**是否存在**决策消费者，不是个数明细）；2a 必须 `0`，2b 翻转后为 `1`。
 */
function formatCapabilityProbe({ module, capability } = {}) {
  const cap = capability || {};
  const mod = String(module || MODULE_MOVEMENT);
  const preset = cap.presetEnabled === true ? 'true' : (cap.presetEnabled === false ? 'false' : 'unset');
  const source = ['preset', 'unset', 'no-user', 'error'].includes(cap.source) ? cap.source : 'error';
  const kill = cap.kill === 'on' ? 'on' : 'off';
  const transition = isTransitionEnabled() ? 'on' : 'off';
  const consumerCount = decisionConsumerCount();
  // ★P4：有真实消费者才允许 `采用` 跟过渡开关联动；无消费者 ⇒ 无论过渡开关如何都只能是 env。
  const adopted = consumerCount > 0 ? (transition === 'on' ? 'preset' : 'env') : 'env';
  const consumer = consumerCount > 0 ? 1 : 0;
  return `能力闸=${mod} preset=${preset} source=${source} kill=${kill} 过渡=${transition} 采用=${adopted} 消费者=${consumer}`;
}

/**
 * ★2b 决策口（**门前移的真实消费点**）：movement 模块这一程开不开 AI。
 *
 * 合成（会典 104 D-A~D-D）：
 *   `transition`（默认 on；显式 false=兼容回退）
 *     on  ⇒ `enabled = (preset===true || 老env===true) && kill!=='on'`   ← 采用=preset
 *     off ⇒ `enabled = 老env===true && kill!=='on'`                       ← 采用=env（老语义）
 *   · D-A：预设**缺省一律关**，只有布尔 `true` 才开；
 *   · D-B：老 env 键保留一个版本周期（`老env==='true'` 仍可开；`false/0` 仍可 kill）；
 *   · D-C：kill **新名优先**、老名仍认 ⇒ 老名被用时打 `ai-capability-legacy` probe（不静默）。
 *
 * @param {{userId?:string, presetEnabled?:boolean|null, module?:string}} p
 *   `presetEnabled` 仅供测试注入（生产不传 ⇒ 走 `_readPresetEnabled` 读库）
 * @returns {Promise<{enabled:boolean, adopted:'env'|'preset', transition:'on'|'off', kill:'on'|'off', presetEnabled:boolean|null, legacyEnvUsed:boolean, legacyKillNameUsed:boolean, emitLine:string|null}>}
 */
/**
 * ★2c（D-1 甲案）：读能力开关 —— UserAIConfig.capabilities.movementNarrative.enabled。
 * ★2d（P3 A-2 修红）：**写入键 ≠ 模块名** —— 前端/模型写的格是
 *   `capabilities.movementNarrative.enabled`，而 `MODULE_MOVEMENT='movement'`。
 *   读侧必须经**显式映射**取键，禁止依赖调用方传对词（否则模块名会直接当键 ⇒ 读不到 ⇒ 恒开）。
 * ★默认开：老档无字段/无格/非对象 ⇒ true；只有**显式 false** 才关（!== false 即开）。
 * 无 DB 连接 ⇒ 保守按默认开（能力默认开；DB 不可用不是"关"的理由）。
 */
const CAPABILITY_KEY = Object.freeze({
  movement: 'movementNarrative'   // module → capabilities 里的**写入键**（跨层同键的唯一权威映射）
});

async function _readCapabilityEnabled(userId, module = MODULE_MOVEMENT) {
  const mongoose = require('mongoose');
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return true;
  try {
    const { UserAIConfig } = require('../models');
    const doc = await UserAIConfig.findOne({ userId }).select('capabilities').lean();
    const key = CAPABILITY_KEY[module] || module;   // ★2d：movement → movementNarrative
    const cell = doc && doc.capabilities && doc.capabilities[key];
    if (!cell || typeof cell !== 'object') return true;
    return cell.enabled !== false;
  } catch (_) { return true; }
}

async function resolveMovementAiEnabled({ userId, saveId = null, capabilityEnabled = undefined, module = MODULE_MOVEMENT } = {}) {
  const detail = readKillDetail();
  let capability;
  if (capabilityEnabled !== undefined && capabilityEnabled !== null) capability = capabilityEnabled !== false;
  else capability = await _readCapabilityEnabled(userId, module);
  // ★kill 仍最高优先：kill=on ⇒ 强关（即使 capability=true）
  const enabled = detail.kill === 'on' ? false : capability !== false;
  const line = '能力闸-2c=' + module + ' capability=' + (capability === false ? 'false' : 'true')
    + ' kill=' + detail.kill + ' 决策=' + (enabled ? 'on' : 'off')
    + ' 档=' + String(saveId || '-').slice(-8);
  // ★兼容期老 kill 名可见（不静默）
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') {
      if (detail.legacyKillNameUsed) {
        probe('ai-capability-legacy', '用了老名=' + LEGACY_KILL_ENV + ' 值=false/0(kill) ⇒ 兼容期仍认（新名 ' + KILL_ENV + ' 优先；请迁移） 模块=' + module);
      }
      probe('ai-capability-2c', line);
    }
  } catch (_) { /* 埋点静默 */ }
  return { enabled, kill: detail.kill, capabilityEnabled: capability, legacyKillNameUsed: detail.legacyKillNameUsed, emitLine: line };
}

/**
 * 影子探针：解析读数 + 格式化 + 交给调用方注入的 `emit`（**不 await 也要能跑**）。
 * @param {{module?: string, userId?: string, emit?: (line: string) => void}} params
 * @returns {Promise<Object|null>} 读到的 capability（测试可 await；生产调用方 fire-and-forget）
 */
async function probeShadow({ module = MODULE_MOVEMENT, userId, emit } = {}) {
  // ★2d（P3 非阻断③）：2a 影子行读的是 **modules.\*（专属配置语义，非能力开关）** ——
  //   留着会让人以为 gate 还在读 modules 判能力。处置：**降级为仅调试期**，默认**不打**；
  //   `MOVEFLOW_AI_SHADOW=1` 时仍可打（排查用，且明确是影子读数，不参与决策）。
  if (process.env.MOVEFLOW_AI_SHADOW !== '1') return null;
  // 拿不到 userId ⇒ 没有预设可读 ⇒ **不打扰**（连 no-user 行都不打：2a 的探针是"影子读口"，
  //   无主可读时静默；`no-user` 口径由 `resolveCapability` 自身与锚覆盖，不在生产日志里刷屏）。
  if (!userId) return null;
  if (typeof emit !== 'function') return null;
  try {
    const capability = await resolveCapability({ module, userId });
    emit(formatCapabilityProbe({ module, capability }));
    return capability;
  } catch (_) {
    return null;   // ★静默：探针不是业务
  }
}

module.exports = {
  TRANSITION_ENV,
  KILL_ENV,
  LEGACY_KILL_ENV,
  MODULE_MOVEMENT,
  PROBE_POINT,
  DECISION_CONSUMERS,
  decisionConsumerCount,
  isTransitionEnabled,
  readKill,
  readKillDetail,
  resolveCapability,
  resolveMovementAiEnabled,
  formatCapabilityProbe,
  probeShadow
};
