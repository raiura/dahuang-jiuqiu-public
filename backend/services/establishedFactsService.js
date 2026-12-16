/**
 * establishedFactsService —— 【开场既定事实】读口（**唯一实现**·丙案起按 `config.opening.sequence[]` 逐条）
 *
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * ★★TD-20261016-OPENING-ARCH · 丙案：**开场专用架构**（照"选择出生地"范式：列表 + 实例 + 一次性状态）
 *
 * ── 本文件从哪来（搬迁留痕·判例 ④-22）────────────────────────────────────────────────────
 *   原实现**内联**在 `services/dialogueContextBuilder.js` 的 `_buildSaveContext` 里（原 `:227-306`·
 *   **70 行**）；`TD-20261016-PROLOGUE-FRAME`（commit `3b22b68c`）已把它**搬迁**为本文件
 *   （门槛 / 查条 / 去重 / 留痕四段**逐字照搬**）。★丙案在其上**只做两件事**：
 *     ① 从"取单条 prologue 配置"升级为"**遍历 `config.opening.sequence[]`**"；
 *     ② 门槛按负责人裁定（**乙案**）收敛为 **`seen ∧ 当前场景 === instance.sceneId`**
 *        —— ★`companionRef`（银蕊）**从门槛移除**（负责人："纯粹是为了录屏方便的原型"）。
 *
 * ── 门槛（★负责人 2026-10-16 裁定 = **乙案**）────────────────────────────────────────────
 *   ```
 *   ★主判据 : `data.intro[<id>].seen === true`   （★`<id>` = instance.id；★兼容老档扁平 `intro.seen`）
 *   ★注入条件: ★`当前场景 === instance.sceneId`
 *   ★companionRef: ★★【只用于展示】—— ★已从门槛【移除】（不再判"银蕊在不在场"）
 *   ```
 *   ★**依据**（三条·令 §2.4）：①"既定事实"的语义是"**在那个地方发生过的事**"⇒ 触发面应是**地点**；
 *     ② 离昭实证：现门槛的"companion 在场"支导致 **5/11 轮旁路风险**（越依赖角色，越易与其它读口交叉）；
 *     ③ 原型产物的痕迹应当清除（本令立意 = 清原型、立机制）。
 *   ★★**行为变更（如实登记）**：本档 11 轮里 **R2 受影响** —— R2 在坊市主街且银蕊在场
 *     ⇒ ★乙案下**不再注入**（旧门槛的 `companion` 支）；★"银蕊在场·不在野味轩"一律**不注入**。
 *
 * ── 语义（其余与原实现逐字一致）──────────────────────────────────────────────────────────
 *   内容源 = 世界书里该实例 `establishedFact.entryName` 条目的 `content`（**文案不重写**·判例㉑）
 *   ★不常驻全场景：门槛外不注入（否则污染无关场次 + 占预算）
 *   ★不重复：若该内容**已由关键词通道**进入本次 `worldbookContent` ⇒ 不再注入（判据=**内容包含**·本批不动）
 *   ★失败响亮：配置缺 / 条目查不到 ⇒ `Logger.warn` + 探针，**不静默**（雷定音「静默降级禁止」）
 *
 * ── 产出面（丙案）────────────────────────────────────────────────────────────────────────
 *   `[{ id, title, text, source }]`（★今天必 0/1 条）· 兼容面 `text`/`source` = `facts[0]` 的同值。
 *
 * ── 为什么既定事实**不能**并入世界书关键词口（三条判据·★不许合口）────────────────────────
 *   ① **语义不同**：世界书 = 按需召回（keys contains 玩家消息）；既定事实 = 门槛内**无条件在场**。
 *   ② **重叠已存在且现实现是"降重"不是"互斥"**（用【内容包含】判重；令文要求的是【按 name 排除】）
 *      ⇒ 若强行合口，等价于把"必在"降级成"关键词命中才在"（= 本模块当初要治的断档本身）。
 *      ★去重语义本批**不动**（令 §四 D1 单列）。
 *   ③ 世界书 schema 已定音"不动" ⇒ "必在"语义**不能塞进世界书**。
 *
 * ── 接口（离昭建议形）────────────────────────────────────────────────────────────────────
 *   `build({ save, gameDoc, worldState, presentCharacters, worldbookContent, saveId })`
 *   · `gameDoc` —— **预留**：调用方若已持有 Game 文档可传入（缺省 `undefined` ⇒ 内部**按原行**
 *     `Game.findById(save.gameId).lean()` 加载 ⇒ 今日调用方**不传**，行为逐字同旧）。
 *   · `presentCharacters` —— ★**保留形参但门槛不再消费**（乙案把 `companionRef` 从门槛移除）
 *     ⇒ ★留它是为了"接口面不缩"（调用点不改签名）；★将来若要恢复"在场"支，只需在此加回判据。
 *
 * ── 边界（本批不做·红线）────────────────────────────────────────────────────────────────
 *   ★不改段名 `【序章既定事实】`（`establishedFact.sectionTitle` 默认值）· ★不改 `data.intro` 形状 ·
 *   ★不动世界书 7 条 · ★不改去重语义（D1）。
 * ══════════════════════════════════════════════════════════════════════════════════════════
 *
 * @module services/establishedFactsService
 */

'use strict';

const Logger = require('../utils/logger');

/**
 * ★"该实例是否已播过"（**纯函数**·本文件与测试共用；★与前端 `shouldPlayInstance` **同口径**）。
 *
 * ★**为什么支持两种形状**（★判例㉓：老档形状是契约，不许动）：
 *   · **老档/今日写口 = 扁平**：`data.intro = { seen: true, seenAt, version }`
 *     （`routes/userSaves.js` 建档默认 + 前端 `markIntroSeen` 写的都是这个形状；真库 20 档里 10 档已有）
 *   · **新档/多实例 = 嵌套**：`data.intro[<id>] = { seen: true, … }`
 *   ⇒ ★只对**默认实例**（`prologue`）接受扁平形状；其它 id 只认嵌套键
 *     （★这样"老档零行为变化"与"多实例可扩展"同时成立）。
 *
 * @param {Object|null} intro - `save.data.intro`
 * @param {String} id - instance id（= 一次性状态键名）
 * @returns {Boolean}
 */
function isInstanceSeen(intro, id) {
  if (!intro || typeof intro !== 'object') return false;
  const key = String(id || '').trim();
  if (!key) return false;
  const nested = intro[key];
  if (nested && typeof nested === 'object' && nested.seen === true) return true;
  // ★兼容：默认实例 + 老档扁平形状
  if (key === 'prologue' && intro.seen === true) return true;
  return false;
}

/**
 * 构建【开场既定事实】注入载荷（**纯读**·不写库·不改任何状态）。
 *
 * @param {Object} args
 * @param {Object} args.save - UserSave（mongoose doc 或 plain）：读 `data.intro` / `gameId` / `_id`
 * @param {Object|null} [args.gameDoc] - 预留：已持有的 Game 文档；`undefined` ⇒ 内部按原行加载
 * @param {Object} args.worldState - `save.data.worldState`（读 `currentLocation`）
 * @param {Array} [args.presentCharacters] - ★**保留形参·门槛不消费**（乙案把 companionRef 移出门槛）
 * @param {String} [args.worldbookContent] - 关键词通道本次已带的世界书正文（**内容包含**去重判据）
 * @param {String} [args.saveId] - 档 ID（**仅用于留痕文案**；缺省 = `save._id`）
 * @returns {Promise<{facts: Array<{id:String,title:String,text:String,source:String}>, text: String, source: String}>}
 *          ★`facts` 空 = 本次不注入（门槛未过 / 缺源 / 已由关键词通道带入 / 异常降级）；
 *            `text`/`source` = `facts[0]` 的同值（**向后兼容**·哨点依赖）
 */
async function build({ save, gameDoc, worldState, presentCharacters, worldbookContent, saveId } = {}) {
  const facts = [];

  try {
    // ★★P3b（2026-11-13 · DESIGN §六）：**beads 读口优先**（新档 · data.opening 账本 → scene 珠 flesh）
    //   「有珠 ⇒ 用珠；无珠/未播/离开开场地 ⇒ 旧世界书指针兜底（双读窗口，P3c 关）」
    //   ★★V-20-a 微补正：**一次性读闸命中（`oneshotDone:true`）⇒ 短路，不兜底**（清每轮 `缺源` 噪声）。
    //   ★返回形状与旧读口同形（facts/text/source），调用方零改动。
    try {
      const beadRecap = await require('./openingFactService').build({ save, worldState });
      // ★★TD-20261213-V20-ONESHOT · **微补正**（2026-12-13 · 雷裁「先清噪声，再收口」）：
      //   一次性读闸命中（`oneshotDone:true`）⇒ **短路，不进旧世界书读口**。
      //   病（真机实证）：读闸返回空后旧口继续跑，而旧口配置缺 `entryName` ⇒ **每轮**打
      //     `序章-既定事实-缺源 … 因=缺 entryName`（噪声，玩家/排查双污染）。
      //   药：一次性已注入的档，旧口本就不该再注（Q13 已交给召回）⇒ 直接返回空、不打任何旧针。
      //   ★判据单源 = 珠读口 additive（**只在 `isOneshotEnabled() && ledger.factsInjectedAt` 分支产出**）
      //     ⇒ `OPENING_FACT_ONESHOT_KILL=1` 时该键不产出 ⇒ **不走本短路**、旧行为（含旧针）逐字不变；
      //   ★珠读口"无珠/未播/离开开场地"返回普通 `EMPTY`（无该键）⇒ 旧读口照旧（双读窗口不变）。
      if (beadRecap && beadRecap.oneshotDone === true) {
        return { facts: [], text: '', source: '' };
      }
      if (beadRecap && Array.isArray(beadRecap.facts) && beadRecap.facts.length) {
        try { require('../utils/probeLogger').probe('序章-既定事实-珠已带', `档=${String(save && save._id || '').slice(-6)} 条=${beadRecap.facts.length}`); } catch (_) { /* 埋点静默 */ }
        return beadRecap;
      }
    } catch (beadErr) {
      Logger.warn('[buildPrompt] 开场珠读口异常（回退旧读口）:', beadErr.message);
    }

    const currentSaveId = saveId || (save && save._id ? String(save._id) : '');
    const intro = (save && save.data && save.data.intro) || null;

    // ★★等价于旧实现的"未播 ⇒ 不查库"（★**保住 DB 调用次数**：老档未播时**零查询**·与旧代码逐位同）
    //   判据 = 扁平 `intro.seen === true`（老档/今日写口）**或**任一嵌套实例 `intro[<id>].seen === true`
    const anySeen = !!(intro && (
      intro.seen === true
      || Object.keys(intro).some((k) => intro[k] && typeof intro[k] === 'object' && intro[k].seen === true)
    ));
    if (!anySeen) return { facts: [], text: '', source: '' };

    const { Game, WorldbookEntry } = require('../models');
    // ★原行：`save.gameId ? await Game.findById(save.gameId).lean() : null`
    //   （★`gameDoc` 显式传入时用传入值——**唯一旁路**，今日无生产调用方走它）
    const game = gameDoc !== undefined
      ? gameDoc
      : (save.gameId ? await Game.findById(save.gameId).lean() : null);

    // ★丙案唯一入口：`config.opening.sequence[]`（真库 → 模板 → 由旧 config.prologue **合成**）
    const opening = require('./prologueConfigService').getOpeningConfig(game, (game && game.slug) || '');
    if (!opening || !Array.isArray(opening.sequence) || opening.sequence.length === 0) {
      Logger.warn('[buildPrompt] 开场既定事实：配置缺 opening/prologue（或 sequence 空）⇒ 本次不注入');
      try { require('../utils/probeLogger').probe('序章-既定事实-缺源', `档=${currentSaveId} 因=配置缺 opening/prologue`); } catch (_) { /* 埋点静默 */ }
      return { facts: [], text: '', source: '' };
    }

    const curSceneId = (worldState && worldState.currentLocation) || '';
    for (const inst of opening.sequence) {
      if (!inst || typeof inst !== 'object') continue;
      if (inst.enabled === false) continue;
      const id = String(inst.id || '').trim();
      if (!id) continue;

      // ★一次性状态（主判据）
      if (!isInstanceSeen(intro, id)) continue;

      // ★注入条件（乙案）：**只留 sceneId** —— 地点不对 ⇒ 本条不注入
      const instSceneId = String(inst.sceneId || '').trim();
      if (!instSceneId || curSceneId !== instSceneId) continue;

      const ef = (inst.establishedFact && typeof inst.establishedFact === 'object') ? inst.establishedFact : {};
      const entryName = String(ef.entryName || '').trim();
      const sectionTitle = String(ef.sectionTitle || '').trim() || '序章既定事实';
      if (!entryName) {
        Logger.warn(`[buildPrompt] 开场既定事实：实例「${id}」缺 establishedFact.entryName ⇒ 本条不注入`);
        try { require('../utils/probeLogger').probe('序章-既定事实-缺源', `档=${currentSaveId} 实例=${id} 因=缺 entryName`); } catch (_) { /* 埋点静默 */ }
        continue;
      }

      // ★★P3 反核 E-1/E-2/E-3 修正（2026-09-17·**逐字保留**）：
      //   `findOne({name, enabled})` 三联缺判据 ⇒ ①**跨书同名劫持** ②**同名双份** ③取"自然序第一条"。
      //   ⇒ 限定本书作用域（`gameId` 命中或全局 `null`）· 按 `priority` 降序 + `_id` 升序取定 ·
      //     去重判据对**全部同名候选**逐一检查（任一条已由关键词通道带入 ⇒ 本处不注入）。
      const candidates = await WorldbookEntry.find({
        name: entryName,
        enabled: true,
        $or: [{ gameId: save.gameId }, { gameId: null }]
      }).sort({ priority: -1, _id: 1 }).lean();
      const usable = candidates.filter((e) => e && typeof e.content === 'string' && e.content.trim());
      if (!usable.length) {
        Logger.warn(`[buildPrompt] 开场既定事实：世界书条目「${entryName}」未找到/停用/无内容 ⇒ 本条不注入`);
        try { require('../utils/probeLogger').probe('序章-既定事实-缺源', `档=${currentSaveId} 实例=${id} 因=条目未找到 name=${entryName}`); } catch (_) { /* 埋点静默 */ }
        continue;
      }

      const wb = typeof worldbookContent === 'string' ? worldbookContent : '';
      const alreadyIn = usable.some((e) => wb.includes(e.content));
      if (alreadyIn) {
        // 关键词通道已经把它带进来了 ⇒ 只记账，不重复注入
        try { require('../utils/probeLogger').probe('序章-既定事实-关键词已带', `档=${currentSaveId} 实例=${id} 条目=${entryName} 候选=${usable.length}`); } catch (_) { /* 埋点静默 */ }
        continue;
      }

      // ★priority 最高者（确定性取条）+ 段标题（★首条逐字 `序章既定事实`）
      facts.push({ id, title: sectionTitle, text: usable[0].content, source: 'scene' });
      if (usable.length > 1) {
        // ★同名多条是**配置病**：不静默（雷定音「静默降级禁止」）——取定第一条并留痕
        Logger.warn(`[buildPrompt] 开场既定事实：同名条目 ${usable.length} 条（name=${entryName}）⇒ 按 priority 取第一条`);
        try { require('../utils/probeLogger').probe('序章-既定事实-同名多条', `档=${currentSaveId} 实例=${id} 条目=${entryName} 候选=${usable.length} 取=_id:${usable[0]._id}`); } catch (_) { /* 埋点静默 */ }
      }
    }
  } catch (recapErr) {
    Logger.warn('[buildPrompt] 开场既定事实注入失败（跳过·不影响主链）:', recapErr.message);
  }

  return {
    facts,
    // ★向后兼容面（哨点 S-49/N-49 与老调用点依赖）：= 第 1 条的同值
    text: facts.length ? facts[0].text : '',
    source: facts.length ? facts[0].source : ''
  };
}

module.exports = {
  build,
  // ★纯函数（门槛判据·测试与前端同口径）
  isInstanceSeen,
  // ── TODO(丙-续)（本批**不做**·只留位置）：
  //   ① **去重语义**：「内容包含（降重）」→「按 `entryName` 排除（互斥）」= 令 §四 **D1**（会改行为·单列）
  //   ② **`presentCharacters` 门槛支**（若将来某实例需要"在场"判据）⇒ 在本文件的 for 循环里加回，
  //      判据必须是 **`instance.establishedFact.gate` 里显式声明**的字段（不许默认带上）
};
