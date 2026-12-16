/**
 * openingFactService —— 开场既定事实·珠读口（P3b · 唯一读口）
 *
 * 依据：DESIGN-20261112-OPENING-ARCH §六 / MASTER §2.4
 *
 * ── 职责 ────────────────────────────────────────────────────────────────
 *   从档级账本 `data.opening.beads`（entryId 记账）读回 **scene 角色的开场珠**，
 *   产出与 `establishedFactsService` 同形的 `{facts:[{id,title,text,source,entryId}],text,source}`，
 *   供 `establishedFactsService.build()` **beads 优先 → 旧世界书指针兜底**（双读窗口）。
 *
 * ── 门槛（P3b 保守口径 → ★V-20-a 起：**一次性**）────────────────────────
 *   · 账本存在 ∧ `instanceId` 非空 ∧ `playedAt` 已写（**先播后事实**·判例㉓同向）
 *   · 当前场景 === `startSceneId`（10-16 乙案地点门槛）
 *   · ★★TD-20261213-V20-ONESHOT（W-1）：`ledger.factsInjectedAt` 非空 ⇒ **不再注入**（本段交给召回：
 *     记忆段 + 凝练）；Q13 定音「开场后首次对话注入一次」由此落地。**只读，不写库**。
 *   · 无珠 / 无 flesh ⇒ 空（不回落世界书；回落由 establishedFactsService 负责）
 *
 * ── 纪律 ────────────────────────────────────────────────────────────────
 *   只读（零写库）；段名/标题由作者脚本 `beads[].title` 提供，缺省 `序章既定事实`。
 *   ★一次性写口 = `openingBeadService.markFactsInjected`（由 `dialogueService.generateResponse`
 *     **回包成功后**调 · 装配期零写库 · MASTER:98 / DESIGN:157）。
 *
 * @module services/openingFactService
 */
'use strict';

const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');

const DEFAULT_TITLE = '序章既定事实';
const EMPTY = { facts: [], text: '', source: '' };

/**
 * 一次性读闸命中时的空载荷（★TD-20261213-V20-ONESHOT 微补正 · 2026-12-13 · 雷裁「先清噪声」）。
 * additive 键 `oneshotDone:true` **只此一处产出**（仅 `isOneshotEnabled() && ledger.factsInjectedAt` 分支）：
 *   `establishedFactsService.build()` 见它即**短路旧世界书读口**（否则旧口配置缺 `entryName` 会每轮打
 *   `序章-既定事实-缺源` 噪声·真机实证）；★kill=1 时本分支不执行 ⇒ 该键不产出 ⇒ 旧行为/旧针逐字不变。
 * **非一次性命中**（无账本/无实例/未播/无珠/离开开场地）仍返回普通 `EMPTY`（无该键）⇒ 旧读口照旧。
 */
const ONESHOT_DONE = { facts: [], text: '', source: '', oneshotDone: true };

// ═══════════════════════════════════════════════════════════════════════════
// 〇 开关（常量 + env 只关）—— 会典 80 §八.10「能力开关不得住在部署层」
//   ★能力住**代码常量** `OPENING_FACT_ONESHOT_ENABLED`（一行回滚：改 false 即回改前）；
//   ★env 只作 **kill switch**：`OPENING_FACT_ONESHOT_KILL=1/true/on/yes` ⇒ 强制关；
//   ★**禁 env 可开**（env 不参与"开"的判定）；`.env.example` 已登记。
//   ★本判定是**单源**：读闸（W-1）、写闸（W-3）都调 `isOneshotEnabled()`，不许各处各判一次。
// ═══════════════════════════════════════════════════════════════════════════

/** 能力常量（一行回滚：改 false ⇒ 回到「地点门每轮注」的旧行为） */
const OPENING_FACT_ONESHOT_ENABLED = true;

/** 运维 kill switch 名（只在"关"方向生效） */
const OPENING_FACT_ONESHOT_KILL_ENV = 'OPENING_FACT_ONESHOT_KILL';

/** kill 判定：只认"开语义"四值；其余（空/0/off/否）⇒ 不杀 */
function isKilledByEnv() {
  const v = String(process.env[OPENING_FACT_ONESHOT_KILL_ENV] == null ? '' : process.env[OPENING_FACT_ONESHOT_KILL_ENV]).trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

/** 一次性是否启用：常量 on ∧ env 未 kill（单源判据） */
function isOneshotEnabled() {
  return OPENING_FACT_ONESHOT_ENABLED === true && !isKilledByEnv();
}

/**
 * 启动自报（会典 80 §八.10 §五之补④「可见性」）。
 * ★由 `server.js` 在 `app.listen` 成功回调里显式调用（与 `[DialogueScope]`/`[MemorySeg]` 同一处）——
 *   「被 require」≠「服务器启动」，模块加载即打会冒充启动自报。失败静默：自报不是业务。
 */
function logBoot() {
  try {
    Logger.info(`[OpeningFacts] 一次性=${isOneshotEnabled() ? 'on' : 'off'} kill=${isKilledByEnv() ? 1 : 0}`);
  } catch (_) { /* 自报失败不阻塞 */ }
}

/**
 * 读开场既定事实（beads）。
 *
 * @param {Object} p
 * @param {Object} p.save - UserSave 文档/lean（需 `_id`/`gameId`/`data.opening`）
 * @param {Object} [p.worldState] - 当前世界态（优先；缺省 `save.data.worldState`）
 * @returns {Promise<{facts:Array<Object>, text:String, source:String, oneshotDone?:Boolean}>}
 *          ★additive `oneshotDone:true` 仅"一次性读闸命中"分支产出（供 establishedFactsService 短路旧读口）；
 *            其余空/有珠分支**无此键**（旧读口照旧）。
 */
async function build({ save, worldState } = {}) {
  try {
    const ledger = save && save.data && save.data.opening;
    if (!ledger || typeof ledger !== 'object') {
      probe('开场-读口', `档=…${String(save && save._id || '').slice(-6)} 源=无账本 命中=0`);
      return EMPTY;
    }
    const instanceId = typeof ledger.instanceId === 'string' ? ledger.instanceId.trim() : '';
    if (!instanceId) {
      probe('开场-读口', `档=…${String(save._id).slice(-6)} 源=无实例（未配开场） 命中=0`);
      return EMPTY;
    }
    if (!ledger.playedAt) {
      probe('开场-读口', `档=…${String(save._id).slice(-6)} 实例=${instanceId} 源=未播 命中=0`);
      return EMPTY;
    }

    // ★★TD-20261213-V20-ONESHOT · W-1（读闸 · 一次性）：
    //   账本已标记「注入过一次」⇒ 本段不再常驻（之后交给召回：记忆段 + 凝练）。
    //   依据：INV-20261213-V20 §五 a · DESIGN-20261112-OPENING-ARCH §七（`factsInjectedAt` 的字段注释
    //   原文「首轮事实注入过一次」）· Q13 定音「开场后首次对话注入一次」。
    //   ★只读不写：写口 = `openingBeadService.markFactsInjected`（由 `dialogueService.generateResponse`
    //     在**回包成功后**调 ⇒ 装配期零写库 · MASTER:98 / DESIGN:157）。
    //   ★kill=1 ⇒ 跳过本闸 = 逐字旧行为（地点门每轮注），且 W-3 也不标记（见 dialogueService）。
    //   ★本闸命中 ⇒ 不打 `开场-读口`、也不打 `序章-既定事实-珠已带`（后者只在 facts 非空时由
    //     establishedFactsService 打）⇒ 改打新针 `序章-既定事实-一次性 已注入=是`。
    //   ★微补正（2026-12-13）：命中时返回 **`ONESHOT_DONE`（additive `oneshotDone:true`）** ⇒ 由
    //     `establishedFactsService` 短路旧世界书读口（清 `序章-既定事实-缺源` 每轮噪声）。
    if (isOneshotEnabled() && ledger.factsInjectedAt) {
      probe('序章-既定事实-一次性', `档=…${String(save._id).slice(-6)} 已注入=是`);
      return ONESHOT_DONE;
    }

    const ws = worldState || (save.data && save.data.worldState) || {};
    const current = String(ws.currentLocation || '').trim();
    const startSceneId = String(ledger.startSceneId || '').trim();
    if (current && startSceneId && current !== startSceneId) {
      // 已离开开场地 ⇒ 本段不常驻注入（长期记忆交召回；Q13 切换点见 DESIGN §六）
      probe('开场-读口', `档=…${String(save._id).slice(-6)} 实例=${instanceId} 源=离开开场地 命中=0`);
      return EMPTY;
    }

    // 实例配置（标题/文本来源说明；文本仍以珠 flesh 为准）
    const { Game } = require('../models');
    const game = save.gameId ? await Game.findById(save.gameId).lean() : null;
    const PrologueConfig = require('./prologueConfigService');
    const cfg = game ? PrologueConfig.getOpeningConfig(game, game.slug) : null;
    const sequence = cfg && Array.isArray(cfg.sequence) ? cfg.sequence : [];
    const instance = sequence.find((x) => x && String(x.id || '').trim() === instanceId) || null;
    const specs = instance && Array.isArray(instance.beads) ? instance.beads : [];
    const sceneSpecs = specs.filter((s) => s && s.role === 'scene' && s.key && ledger.beads && ledger.beads[s.key]);
    if (!sceneSpecs.length) {
      probe('开场-读口', `档=…${String(save._id).slice(-6)} 实例=${instanceId} 源=无scene珠 命中=0`);
      return EMPTY;
    }

    const { ChronicleV2 } = require('../models');
    const entryIds = sceneSpecs.map((s) => String(ledger.beads[s.key]));
    const beads = await ChronicleV2.find({ saveId: String(save._id), entryId: { $in: entryIds } })
      .select('entryId flesh summary metadata').lean();
    const byEntry = new Map(beads.map((b) => [String(b.entryId), b]));

    const facts = [];
    for (const spec of sceneSpecs) {
      const bead = byEntry.get(String(ledger.beads[spec.key]));
      const text = bead && typeof bead.flesh === 'string' ? bead.flesh.trim() : '';
      if (!text) continue;
      facts.push({
        id: String(spec.key),
        title: String(spec.title || '').trim() || DEFAULT_TITLE,
        text,
        source: 'opening',
        entryId: String(bead.entryId)
      });
    }
    if (!facts.length) {
      probe('开场-读口', `档=…${String(save._id).slice(-6)} 实例=${instanceId} 源=珠无肉 命中=0`);
      return EMPTY;
    }
    probe('开场-读口', `档=…${String(save._id).slice(-6)} 实例=${instanceId} 源=beads 命中=${facts.length} 珠=${facts.map((f) => f.entryId).join(',')}`);
    return { facts, text: facts[0].text, source: facts[0].source };
  } catch (e) {
    Logger.warn('[OpeningFact] 开场珠读口失败（降级空·由旧读口兜底）:', e.message);
    try {
      probe('开场-读口失败', `因=${String(e.message || '').slice(0, 80)}`);
    } catch (_) { /* 埋点静默 */ }
    return EMPTY;
  }
}

module.exports = {
  build,
  DEFAULT_TITLE,
  // ── ★V-20-a（W-4）开关面：单源导出（读闸/写闸/启动自报共用一份判定）──
  OPENING_FACT_ONESHOT_ENABLED,
  OPENING_FACT_ONESHOT_KILL_ENV,
  isKilledByEnv,
  isOneshotEnabled,
  logBoot
};
