/**
 * worldFactsService —— 天下/势力现状「按需提取」的**供给面·单入口**（TD-20261017-WORLDFACTS 乙·dingyined 2026-10-17）
 *
 * ── 它接在哪 ──────────────────────────────────────────────────────────────────
 * 上游判据 = `placeNameScanner`：`scanAndResolveFactions`（势力名·同模块新开入口）
 *   + `WORLD_QUESTION_KEYS`（天下类问法白名单词表·Q-2）——★判据与供给分离（令 §一纪律）：
 *   扫描器只**认出名字**，事实来本服务拿。
 * 下游 = `CharacterAgent._generateThoughts`（丙：`mentionedPlacesSection` 之后并列注入·失败降级零段）。
 *
 * ── 两类事实源（令 §二）───────────────────────────────────────────────────────
 * ① 势力现状（`【提到的势力】`·命中势力逐个一块）：
 *    · 关系标签行 = `relationalFlags`（甲层 `relationType：对方名` + 制约括号注 `（碍于…）`）
 *      ——★**结构态不过传播闸**（Q-1 定音：支配/渊源是常知识·刚发生的结构变化在近事行·那个过闸）；
 *      ★用名非 ID（`targetFactionId` 映射回势力名·同 `promptAssembler._formatFactionRelBlock` 纪律）。
 *    · 乙层归属括号注：命中势力 = **她所属势力** ⇒ 段头注 `（你所属的势力·称号：X）`（谱系称号=factionTitle）。
 *    · 近事行 = 势力近事珠（faction_change 世界珠 + 编辑器作者笔珠·同 `factionQianlongService` ②③ 读口形状）
 *      ——★**过传播闸**（`propagationService.hasArrived`·发生地 = 珠 `spacetime.sceneId`（存量 0% 覆盖·恒 null·合法）
 *      → 势力总坛 `headquarters` → 全域即时）；★**Q-3 自家势力 full**：她属于该势力（`_knowsByOffice` 同型读法·
 *      全局 `Character.factionId`·档内 characterStates 无此字段）⇒ 近事**不过闸**（自家事当天知·同 S2「辖域即知」精神）。
 *    · 幕后底细（「她的真实目的是…」机制层）**不进**（令 §二-1：乙层只给标签不给机制）。
 * ② 天下现状（`【天下大势近况】`·命中词表才出）：
 *    · 源流行 = `_getWorldPast` 的 `originTag/epochTag`（史书常态·**不过闸**·渲染口径照玩家侧
 *      `promptAssembler.js:582` `世界源流：大荒历元年至今·…`）；
 *    · 天下近事 = 编辑器事件珠（source='qianlong_api'·同 `_getWorldPast` evQ 口径）**本链自取珠 spacetime 过传播闸**
 *      （§七.5 P0 定夺：不在 `_getWorldPast` 内加查询——W25 锚钉死 find 恒 3 次）。
 *
 * ── ★传播闸空转 = 合法终态（§七.2·2026-10-17 P0 裁定·留痕）─────────────────────
 *   生产真库 world/faction 事件珠 `spacetime.sceneId` 覆盖 **0%** ⇒ 天下面 `hasArrived` 恒走缺省链末支
 *   「无发生地 ⇒ 全域即时 true」（N-3 Q-1 合法终态）⇒ **闸先接·今天事实上全域即时**；
 *   事件珠写口补场景锚 = 另案候批（ACTORS 线延伸·本令不夹带）。反事实锚因此放**势力面**（headquarters 非空者）。
 *
 * ── 为什么不复用 `getFactionPastDigest` 的内部闸（P1 §六-4 候裁 ⇒ P0 定夺「传播基准 = sceneContext.sceneId」）──
 *   digest 内部闸的基准 = **档内** `worldState.currentLocation`（自读 UserSave），不是调用方手边的对话发生地；
 *   且 digest 出段前**删掉内部键 `_t`**（键集零容忍锚）⇒ 消费侧拿不到事件时刻无法补闸；
 *   又 Q-3 要求**自家势力豁免过闸**（digest 对全势力均匀过闸·无豁免口）。
 *   ⇒ 本链自取珠（投影带 `spacetime`）在**消费侧**过闸——与 §七.5「传播判定放新消费侧」同一条裁定。
 *
 * ── 红线 ──────────────────────────────────────────────────────────────────────
 * ★读侧零写；★fail-closed（传播未至 ⇒ 近事零出·静默不说"不知道的具体事"；命中为空 ⇒ 零段）；
 * ★内部键（`_t`/`_scene` 等）**出返回体前必删**（§七.5·键集零容忍锚同族）——本服务的返回体只有
 *   **渲染好的字符串**（factionBlocks: String[] / worldSection: String），内部键根本不出构建循环；
 * ★渲染一律 `String(...)` 归一 + 空值整行不出（HEALTH-1：防 `undefined` 字面进 prompt）；
 * ★全函数 try/catch 降级零段（不阻塞独白·同 placeFactsService 纪律）。
 *
 * @module services/worldFactsService
 */

'use strict';

const Logger = require('../utils/logger');

const MAX_FACTIONS = 3;    // 一次最多注入几个势力块（与扫描器 maxHits 同口径）
const MAX_FACTION_EVENTS = 2;  // 每势力近事 ≤2（照 getFactionPastDigest 口径）
const MAX_WORLD_EVENTS = 3;    // 天下近事 ≤3（照 _getWorldPast 近事硬闸口径）
const EVENT_SUMMARY_TRUNC = 60;   // 近事 summary 截 60（与 digest/_getWorldPast 同口径）

/**
 * 势力近事候选（本链自取珠·投影带 spacetime）：faction_change 世界珠 + 编辑器作者笔珠。
 * ★查询形状照 `factionQianlongService.getFactionPastDigest` ②③ 读口（同真相源·不新造）。
 * @returns {Promise<Array<{summary:String, triggerLabel:String, _t:Number, _scene:String|null}>>} 内部键 `_t`/`_scene` 不出本函数的消费循环
 */
async function _factionEventCandidates({ models, gameId, saveId, faction, toTotalYears, TRIGGER_LABEL }) {
  const out = [];
  // ② faction_change 世界珠（主/对两侧按名归组）
  const evQ = {
    gameId, ownerType: 'world', eventType: 'faction_change',
    $or: [{ 'metadata._factionName': faction.name }, { 'metadata._factionTargetName': faction.name }]
  };
  if (saveId) evQ.saveId = saveId;
  const evBeads = await models.ChronicleV2.find(evQ)
    .select('summary metadata._factionTrigger spacetime').sort({ createdAt: -1 }).limit(20).lean();
  for (const b of (Array.isArray(evBeads) ? evBeads : [])) {
    const sm = String(b.summary || '');
    if (!sm.trim()) continue;   // 渲染垃圾防线（空串不进）
    out.push({
      summary: sm.slice(0, EVENT_SUMMARY_TRUNC),
      triggerLabel: TRIGGER_LABEL[b.metadata?._factionTrigger] || b.metadata?._factionTrigger || '变化',
      _t: toTotalYears(b.spacetime || {}),
      _scene: (b.spacetime && b.spacetime.sceneId) ? String(b.spacetime.sceneId) : null
    });
  }
  // ③ 编辑器作者笔事件珠（source='qianlong_api'·排 ② 后——自动流优先·作者笔补位）
  const edQ = {
    gameId, ownerType: 'faction', ownerId: String(faction._id),
    source: 'qianlong_api', qianlong: true, summary: { $exists: true, $ne: '' }
  };
  if (saveId) edQ.saveId = saveId;
  const edBeads = await models.ChronicleV2.find(edQ)
    .select('summary ageTag spacetime').sort({ createdAt: -1 }).limit(20).lean();
  for (const b of (Array.isArray(edBeads) ? edBeads : [])) {
    const sm = String(b.summary || '');
    if (!sm.trim()) continue;
    out.push({
      summary: sm.slice(0, EVENT_SUMMARY_TRUNC),
      triggerLabel: b.ageTag || '作者笔',
      _t: toTotalYears(b.spacetime || {}),
      _scene: (b.spacetime && b.spacetime.sceneId) ? String(b.spacetime.sceneId) : null
    });
  }
  return out;
}

/**
 * ★主入口：从玩家输入里"按需"提取天下/势力现状，拼成可注入 prompt 的两段。
 *
 * @param {Object} p
 * @param {String} p.gameId
 * @param {String} [p.saveId]
 * @param {String} p.message - 玩家本息输入
 * @param {String|null} [p.playerSceneId] - 传播基准「本地」= 对话发生地（`sceneContext.sceneId`·§七.5 P0 定夺）
 * @param {Number|null} [p.nowTotal] - 现在时刻（toTotalYears 年轴·调用方换算好）
 * @param {Object|null} [p.characterDoc] - 她的全局 Character 文档（Q-3 自家势力判定读 `factionId`/`factionTitle`）
 * @param {String} [p.characterName] - 探针留痕用（用名非 ID）
 * @returns {Promise<{factionBlocks:Array<String>, worldSection:String}>} 全空 = 零段（不注入）
 */
async function buildWorldFacts({
  gameId, saveId = null, message,
  playerSceneId = null, nowTotal = null,
  characterDoc = null, characterName = '',
  userId = null                  // ★2026-10-18 向量语义兜底（embedding 预设链须 userId·缺省 ⇒ 兜底静默不启）
} = {}) {
  const empty = { factionBlocks: [], worldSection: '' };
  if (!gameId || !message) return empty;
  // 探针计数（恒打含 0·用名非 ID）
  let factionHitNames = [];
  let worldHitWord = '';
  let inCount = 0;         // 进过闸判定的近事候选数
  let gatedCount = 0;      // 被传播闸拦下数
  const gatedNames = [];   // 被拦势力名（用名非 ID）
  try {
    const models = require('../models');
    const scanner = require('./placeNameScanner');
    const propagationService = require('./propagationService');
    const { toTotalYears } = require('../config/time-hierarchy');
    const { TRIGGER_LABEL } = require('./factionQianlongService');

    // ══ ① 势力现状（`【提到的势力】`）══
    const factionBlocks = [];
    let factionHits = await scanner.scanAndResolveFactions(message, { gameId, maxHits: MAX_FACTIONS });
    // ★向量语义兜底（2026-10-18 雷定音「向量作补充·不全换」）：关键词命中空 ⇒ 语义补一枪
    //   （「神朝那位公主」→ 大荒神朝 类模糊指代——承重判据=相对 margin·校准见 placeNameScanner 头注）。
    //   ★兜底只在关键词路空时启用（主路不动）· fail-closed：未达阈/未暖/无 key ⇒ 不补不编。
    if (!factionHits.length) {
      try {
        const sem = await scanner.scanAndResolveSemantic(message, { gameId, userId });
        if (sem && sem.faction && sem.faction.refId) {
          factionHits = [{ factionId: sem.faction.refId, name: sem.faction.name, via: 'semantic' }];
        }
      } catch (_) { /* 兜底失败 ⇒ 不补（fail-closed） */ }
    }
    factionHitNames = factionHits.map((h) => h.name);
    if (factionHits.length && models.Faction && typeof models.Faction.find === 'function'
        && models.ChronicleV2 && typeof models.ChronicleV2.find === 'function') {
      // 一次取全势力：建 id→name 映射（关系标签用名非 ID）+ 取命中势力文档（relationalFlags/headquarters）
      const factions = await models.Faction.find({ gameId }).select('_id name relationalFlags headquarters').lean();
      const byId = new Map((Array.isArray(factions) ? factions : []).map((f) => [String(f._id), f]));
      const nameOf = (id) => { const t = byId.get(String(id)); return t ? String(t.name || '') : ''; };
      // ★Q-3 自家势力判定（`_knowsByOffice` 同型读法·全局 Character 文档 factionId·`placeFactsService.js:236-240` 先例）
      const herFactionId = (characterDoc && characterDoc.factionId) ? String(characterDoc.factionId) : '';
      const herTitle = String((characterDoc && characterDoc.factionTitle) || '').trim();
      for (const hit of factionHits) {
        const f = byId.get(String(hit.factionId));
        if (!f) continue;   // 名单与库不一致（缓存窗内被删档）⇒ 跳过，不硬造
        const isOwn = !!(herFactionId && String(f._id) === herFactionId);
        const lines = [];
        // 关系标签行（甲层·**结构态不过传播闸**·Q-1 定音）
        for (const rel of (Array.isArray(f.relationalFlags) ? f.relationalFlags : [])) {
          if (!rel || !rel.relationType) continue;
          const tname = nameOf(rel.targetFactionId) || '（势力已佚）';   // ★用名非 ID（GAP-7 纪律）
          let line = `${String(rel.relationType)}：${tname}`;
          if (Array.isArray(rel.constraints) && rel.constraints.length) {
            line += `（${rel.constraints.map((c) => String(c)).join('·')}）`;   // 乙层制约括号注（碍于…）
          }
          lines.push(line);
        }
        // 近事行（★过传播闸；★Q-3 自家势力不过闸——自家事当天知）
        const candidates = await _factionEventCandidates({ models, gameId, saveId, faction: f, toTotalYears, TRIGGER_LABEL });
        const seen = new Set();
        const events = [];
        for (const c of candidates) {
          if (events.length >= MAX_FACTION_EVENTS) break;
          if (!isOwn) {
            inCount += 1;
            // 发生地缺省链（N-3 Q-1）：珠 sceneId（存量 0% 覆盖·恒 null·合法）→ 势力总坛 → 全域即时
            const arrived = await propagationService.hasArrived({
              gameId,
              eventSceneId: c._scene,
              factionHeadquarters: f.headquarters || null,
              eventTimeTotal: c._t,
              playerSceneId,
              nowTotal
            });
            if (!arrived) {   // ★fail-closed：未至 ⇒ 不进（不丢——等传播到位自动出现）
              gatedCount += 1;
              if (!gatedNames.includes(f.name)) gatedNames.push(String(f.name));
              continue;
            }
          }
          if (seen.has(c.summary)) continue;   // 同文去重（跨②③）
          seen.add(c.summary);
          events.push({ summary: c.summary, triggerLabel: c.triggerLabel });   // ★重建干净行（`_t`/`_scene` 内部键不外泄）
        }
        if (events.length) {
          lines.push(`近事：${events.map((e) => `${e.summary}（${e.triggerLabel}）`).join('；')}`);
        }
        // ★fail-closed：零内容 ⇒ 零块；★自家势力例外——归属注本身即内容（Q-3：她属于它 ⇒ 身份注恒出）
        if (!lines.length && !isOwn) continue;
        const head = isOwn
          ? `◆ ${String(f.name)}（你所属的势力${herTitle ? `·称号：${herTitle}` : ''}）`
          : `◆ ${String(f.name)}`;
        factionBlocks.push(`${head}\n${lines.join('\n')}`);
      }
    }

    // ══ ② 天下现状（`【天下大势近况】`·命中词表才出）══
    let worldSection = '';
    // ★词表取口（2026-10-18 雷红线不写死）：游戏级覆盖（Game.config.worldQuestionKeys）→ 默认词表
    const wqk = await scanner.getWorldQuestionKeys(gameId);
    const wordHits = scanner.scanPlaceNames(message, [...wqk], { minLen: 2, maxHits: 1 });
    worldHitWord = wordHits.length ? wordHits[0].name : '';
    if (wordHits.length && models.ChronicleV2 && typeof models.ChronicleV2.find === 'function') {
      const lines = [];
      // 源流行（`_getWorldPast` originTag/epochTag·史书不过闸·渲染口径照玩家侧 promptAssembler）
      try {
        const ChronicleQueryEngineV2 = require('./chronicleQueryEngineV2');
        const wp = await ChronicleQueryEngineV2._getWorldPast(gameId, saveId);
        if (wp && (wp.originTag || wp.epochTag)) {
          lines.push(`世界源流：大荒历元年至今·${[wp.originTag, wp.epochTag].filter(Boolean).map((t) => String(t)).join('·')}`);
        }
      } catch (_) { /* 源流读失败 ⇒ 该行不出（降级不阻塞） */ }
      // 天下近事（本链自取珠 spacetime·过传播闸——★空转合法终态留痕见文件头 §七.2）
      const wQ = {
        gameId, ownerType: 'world', ownerId: 'world',
        source: 'qianlong_api', qianlong: true, summary: { $exists: true, $ne: '' }
      };
      if (saveId) wQ.saveId = saveId;
      const wBeads = await models.ChronicleV2.find(wQ)
        .select('summary ageTag spacetime').sort({ createdAt: -1 }).limit(6).lean();
      const seenW = new Set();
      const worldEvents = [];
      for (const b of (Array.isArray(wBeads) ? wBeads : [])) {
        if (worldEvents.length >= MAX_WORLD_EVENTS) break;
        const full = String(b.summary || '');
        if (!full) continue;
        if (seenW.has(full)) continue;   // 同文去重（判据=全文·④-43 同族）
        seenW.add(full);
        inCount += 1;
        const arrived = await propagationService.hasArrived({
          gameId,
          eventSceneId: (b.spacetime && b.spacetime.sceneId) ? String(b.spacetime.sceneId) : null,   // 存量 0% 覆盖 ⇒ 恒 null ⇒ 全域即时（合法空转）
          factionHeadquarters: null,   // 天下珠无总坛回落支
          eventTimeTotal: toTotalYears(b.spacetime || {}),
          playerSceneId,
          nowTotal
        });
        if (!arrived) { gatedCount += 1; continue; }   // ★fail-closed：未至 ⇒ 零出
        worldEvents.push({ summary: full.slice(0, EVENT_SUMMARY_TRUNC), ageTag: String(b.ageTag || '') });
      }
      if (worldEvents.length) {
        lines.push(`天下近事：${worldEvents.map((e) => `${e.summary}${e.ageTag ? `（${e.ageTag}）` : ''}`).join('；')}`);
      }
      if (lines.length) worldSection = `\n【天下大势近况】\n${lines.join('\n')}`;
    }

    // ★探针 `按需-天下`（令 §三·照 `按需-地名事实` 主形 + `传播-判定` 闸量）：恒打含 0·用名非 ID
    try {
      const { probe } = require('../utils/probeLogger');
      probe('按需-天下',
        `角色=${characterName || '-'} 命中=势力${factionHitNames.length}/天下${worldHitWord ? 1 : 0}`
        + ` 势力=${factionHitNames.join('、') || '-'} 词=${worldHitWord || '-'}`
        + ` 近事入=${inCount} 闸=${gatedCount}${gatedNames.length ? ` 闸于=${gatedNames.join('、')}` : ''}`
        + ` 段长=${factionBlocks.join('\n').length + worldSection.length}`);
    } catch (_) { /* 埋点静默（不许成为故障源） */ }

    return { factionBlocks, worldSection };
  } catch (e) {
    // ★失败降级零段（宁缺勿破·不阻塞独白）；探针在异常路径也尽力留痕
    Logger.warn('[WorldFacts] 按需天下/势力事实失败（降级零段）:', e.message);
    try {
      const { probe } = require('../utils/probeLogger');
      probe('按需-天下', `角色=${characterName || '-'} 命中=势力0/天下0 降级=${(e && e.name) || 'Error'}`);
    } catch (_) { /* 埋点静默 */ }
    return empty;
  }
}

module.exports = {
  buildWorldFacts,
  MAX_FACTIONS,
  MAX_FACTION_EVENTS,
  MAX_WORLD_EVENTS
};
