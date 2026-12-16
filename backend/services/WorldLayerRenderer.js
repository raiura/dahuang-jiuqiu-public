/**
 * WorldLayerRenderer — 世界层统一渲染器（TD-DUALPATH P0 · Finding 1）
 *
 * 职责：统一 standard / scriptwriter 两链路对同一 worldLayer 数据的「世界层段落」渲染。
 *   数据同源：worldLayer 由 SharedContextBuilder 从 saveContext 透出（`worldLayer` 透出块·sharedContextBuilder.js 原 :78-92），
 *   两链路消费同一份字段（worldbookContent / assembledChroniclePrompt / objectPrompts /
 *   baziLines / playerBaziLines / memoryContent）。
 *
 * 收敛前（双模板，WATCH-019 发现）：
 *   - DialoguePromptBuilder._appendSaveContext：世界书(顶层)/八字/玩家八字/六维/应物 各写一套
 *   - ScriptwriterAgent._buildScriptPrompt：世界书/六维/应物/八字/玩家八字/核心记忆 又写一套
 *   → 新增世界维度需双改；标题漂移 → 哨点静默失配。
 *
 * 收敛后：共用段落由本渲染器唯一产出（单模板），两链路只做「段序编排 + 标题适配」。
 *   段序差异（现有契约，不重排）：
 *     - standard：世界书 → 八字 → 玩家八字 → **玩家关系** → 六维 → 应物 → 核心记忆
 *       （standard 的真实落点 = `dialoguePromptBuilder._appendSaveContext`·**逐个 renderSection 显式调用**式，
 *        非本文件的 renderSections——新增段必须**两处都补**，否则只进调试/审计 API 不进 standard 生产链。
 *        PC-3 首版即踩此坑：renderSections 挂了 playerRelation，_appendSaveContext 未挂 → standard 恒缺段，
 *        而测试只断言 renderSections → jest 全绿。小天道 2026-09-10 反向核对抓获并补链。）
 *     - scriptwriter：世界书 → 六维 → 应物 → 八字 → 玩家八字 → **玩家关系** → 核心记忆
 *       （真实调用方 = `ScriptwriterAgent:258` `renderSections(worldLayer, { target: 'scriptwriter' })`）
 *
 * 核心记忆标题统一（定音项③，2026-08-11）：standard 侧【核心洞察】→【核心记忆】，
 *   数据同源（memoryContent.core，即 ChronicleV2 layer≥4 本质凝练珠），双名归一名。
 *   N-15 哨点锚点同步迁移（promptAuditService + SPEC-20260730-PROMPT-CONTRACT）。
 *
 * 哨点锚点不迁移原则：共用段落由单一渲染器产出后，一侧改标题时另一侧哨点同步感知；
 *   S/N 两套哨点锚点各自保持（SPEC-20260730 已定音），但共用段落标题以本渲染器为准。
 *
 * @module services/WorldLayerRenderer
 */

'use strict';

const { probe } = require('../utils/probeLogger');

class WorldLayerRenderer {

  /**
   * 渲染世界层共用段落（完整列表，供调试/审计/测试比对）
   * @param {Object} worldLayer - SharedContextBuilder 透出的 worldLayer
   * @param {Object} [options]
   * @param {'standard'|'scriptwriter'} [options.target='standard'] - 段序编排目标
   * @returns {String[]} 段落文本数组（每段含标题行；无数据的段不出现；不含段间空行）
   */
  static renderSections(worldLayer = {}, { target = 'standard' } = {}) {
    const sections = [];
    const order = (target === 'scriptwriter')
      ? ['prologueRecap', 'worldbook', 'presenceAbsent', 'presenceInFlight', 'chronicle', 'sixViewMaterial', 'objects', 'bazi', 'playerBazi', 'playerRelation', 'playerRoad', 'movementRoad', 'relationshipRecent', 'coreMemory']
      : ['prologueRecap', 'worldbook', 'presenceAbsent', 'presenceInFlight', 'bazi', 'playerBazi', 'playerRelation', 'playerRoad', 'movementRoad', 'relationshipRecent', 'chronicle', 'sixViewMaterial', 'objects', 'coreMemory'];

    for (const key of order) {
      const section = this.renderSection(key, worldLayer);
      if (section) sections.push(section);
    }
    return sections;
  }

  /**
   * 渲染单个世界层段落
   * @param {String} key - 段落键：worldbook | chronicle | objects | bazi | playerBazi | playerRelation | playerRoad | coreMemory
   * @param {Object} worldLayer
   * @returns {String} 段落文本（含标题行；数据为空返回 ''）
   */
  static renderSection(key, worldLayer = {}) {
    switch (key) {
      // ★TD-20260917-BATCHC1（甲案）：【序章既定事实】段——**段位在世界书之前**（它是本场次框架）
      case 'prologueRecap':
        return this._renderPrologueRecap(worldLayer);
      case 'worldbook':
        return this._renderWorldbook(worldLayer);
      // ★★TD-20261109-DEEPGOVERN-R1（R-1 C1）·【不在场】段（单模板·两链共用·零行不出）
      case 'presenceAbsent':
        return this._renderPresenceAbsent(worldLayer);
      // ★★TD-20261125-GUANWAI-G3（件②）·【路上的人】段（单模板·两链共用·零行不出）
      case 'presenceInFlight':
        return this._renderPresenceInFlight(worldLayer);
      case 'chronicle':
        return this._renderChronicle(worldLayer);
      // ★TD-20261026-S0A：场景六爻·内部深度（当前场景自身 sixViews·作者开关·默认 off）
      case 'sixViewMaterial':
        return this._renderSixViewMaterial(worldLayer);
      case 'objects':
        return this._renderObjects(worldLayer);
      case 'bazi':
        return this._renderBazi(worldLayer);
      case 'playerBazi':
        return this._renderPlayerBazi(worldLayer);
      case 'playerRelation':
        return this._renderPlayerRelation(worldLayer);
      // ★TD-PLAYERGUARD2 P2-5（2026-09-12）：【玩家的来路】段（单模板·两链共用）
      case 'playerRoad':
        return this._renderPlayerRoad(worldLayer);
      // ★QIXI-P2-D（2026-10-21 · P1 行5/行6）：【同行来路】段（单模板·两链共用）
      //   数据 = 共享珠 `metadata.journeyHandoff`（由 `SharedContextBuilder`/`saveContext` 透出）；
      //   **纯渲染**：不读库、不反查移动珠、不现取场景名（from/to 展示名已在 handoff 里）。
      case 'movementRoad':
        return this._renderMovementRoad(worldLayer);
      // ★TD-20261030-RELATION-B（R-4）：【关系近事】段（两链共用·无珠整段不出）
      case 'relationshipRecent':
        return this._renderRelationshipRecent(worldLayer);
      case 'coreMemory':
        return this._renderCoreMemory(worldLayer);
      default:
        return '';
    }
  }

  // ─────────── 各段落渲染（唯一模板，两链路共用） ───────────

  /**
   * ★序章/开场既定事实（BATCHC1 · 甲案 → TD-20261016-OPENING-ARCH · 丙案）——**单模板·两链共用**
   *
   * 数据面（★两种，**丙案优先**）：
   *   ① `worldLayer.openingFacts[]`（丙案·逐条：`{id,title,text,source}`）⇒ **逐条渲染**，
   *      每条一个 `【<title>】` 段（首条 title 逐字 = `序章既定事实`）
   *   ② `worldLayer.prologueRecapText`（甲案·向后兼容回退）⇒ 单段 `【序章既定事实】`
   *   ★为什么留 ②：`openingFacts` 的**透传面**（`SharedContextBuilder` → `worldLayer`）不在
   *     本令 §2.3 的 11 文件内（★不许扩面）⇒ 回退支保证**老调用方零行为变化**。
   *
   * ★段位：**在世界书之前**（本档已发生的既定事实 = 场次框架；世界设定按需取用）。
   * ★空 ⇒ 返回 ''（门槛未过/缺源 ⇒ **整段不落**，不留空标题）。
   */
  static _renderPrologueRecap(worldLayer) {
    // ① 丙案：逐条渲染（★判据 = **非空**数组 —— ★空数组/非数组 ⇒ **回退 ②**，不许当成"有 facts"渲染空段）
    //   ★2026-10-16 补令（OPENING-ARCH §7）钉此判据：原实现只判 `Array.isArray` ⇒ 若出现
    //     `openingFacts: []` ∧ `prologueRecapText` 有值 ⇒ 会渲染成空段（**该回退而不回退**）；
    //     判据补 `length > 0` 即回到"**非空 ⇒ 新路 / 否则 ⇒ 老路**"的本意（补令 §〇 对渲染侧的原话）。
    //   ★对既有输入零影响：今天唯一生产来源（`SharedContextBuilder` 透出的 `openingFacts`）与
    //     `prologueRecapText` **同源**（有 facts ⇒ 两者同有；无 facts ⇒ 同无）。
    const facts = worldLayer && worldLayer.openingFacts;
    if (Array.isArray(facts) && facts.length > 0) {
      return facts
        .filter((f) => f && typeof f.text === 'string' && f.text.trim())
        .map((f) => {
          const title = (f.title && String(f.title).trim()) || '序章既定事实';
          return [`【${title}】`, f.text.trim()].join('\n');
        })
        .join('\n');
    }
    // ② 甲案回退（向后兼容）
    const text = worldLayer && worldLayer.prologueRecapText;
    if (!text || typeof text !== 'string' || !text.trim()) return '';
    return ['【序章既定事实】', text.trim()].join('\n');
  }

  /**
   * 世界书·基础设定（N-02 / S-05 共用）
   */
  static _renderWorldbook(worldLayer) {
    const content = worldLayer.worldbookContent;
    if (!content) return '';
    return `【世界书·基础设定】\n${content}`;
  }

  /**
   * ★★TD-20261109-DEEPGOVERN-R1 · R-1 C1（雷 2026-11-09 23:27 定音）·【不在场】段
   *   （单模板·两链共用：① scriptwriter = `renderSections(target:'scriptwriter')`
   *    ② standard 真落点 = `dialoguePromptBuilder._appendSaveContext` **显式** `renderSection('presenceAbsent')`）
   *
   * 数据面：`worldLayer.presenceAbsent.rows = [{characterId,name,locationName}]`
   *   （由 `SharedContextBuilder._buildPresenceAbsent` 组：地名已解析、禁裸 id、`slice(0,8)`）。
   * 段形（令 §三-3）：
   *   ```
   *   【不在场】—— 本幕不在场者（不得点名上场；可在回忆中提及，须明示不在此地）
   *     - 银蕊（此刻在销魂蚀骨楼）
   *     - 李长风
   *   ```
   * ★零行不出（rows 非数组/空 ⇒ `''`，不落空标题、不写「暂无」——照 `_renderCoreMemory` 体例）。
   * ★`locationName` 空/`'某处'` ⇒ 只出名字；**渲染器只吃 `name`/`locationName`，永不出 `characterId`/sceneId**
   *   （禁裸 id/拼音的红线由本段的字段面兜住）。
   */
  static _renderPresenceAbsent(worldLayer) {
    const rows = (worldLayer && worldLayer.presenceAbsent && Array.isArray(worldLayer.presenceAbsent.rows))
      ? worldLayer.presenceAbsent.rows
      : [];
    const lines = [];
    for (const r of rows.slice(0, 8)) {
      const name = String((r && r.name) || '').trim();
      if (!name) continue;                       // 无名不成行（不造就空行）
      let locationName = String((r && r.locationName) || '').trim();
      if (locationName === '某处') locationName = '';   // 解析失败回退字面量不当展示名（假地名比缺段更坏）
      lines.push(locationName ? `  - ${name}（此刻在${locationName}）` : `  - ${name}`);
    }
    if (!lines.length) return '';
    return ['【不在场】—— 本幕不在场者（不得点名上场；可在回忆中提及，须明示不在此地）', ...lines].join('\n');
  }

  /**
   * ★★TD-20261125-GUANWAI-G3（件②）·【路上的人】段
   *   （单模板·两链共用：① scriptwriter = `renderSections(target:'scriptwriter')`
   *    ② standard 真落点 = `dialoguePromptBuilder.build` **显式** `renderSection('presenceInFlight')`）
   *
   * 数据面：`worldLayer.presenceInFlight.rows = [{characterId,name,toSceneId,toSceneName,remainChen}]`
   *   （由 `SharedContextBuilder._buildPresenceInFlight` 组：只收有名者/`remainChen>0`/`slice(0,8)`）。
   * 段形（令 §三）：
   *   ```
   *   【路上的人】
   *   银蕊正在赶来，还需约 5 辰
   *   ```
   * ★**不代叙事**：段里只有 名/剩余辰（去向在数据里但本渲染不印——令 §三 样例行不来去向）；
   *   **禁任何形容与情节**（"风尘仆仆/心急如焚"一律不写，叙述归 AI）。
   * ★零行不出（rows 非数组/空 ⇒ `''`，不落空标题、不写「暂无」）；渲染器只吃 `name`/`remainChen`，
   *   永不出 `characterId`/sceneId（禁裸 id）。
   */
  static _renderPresenceInFlight(worldLayer) {
    const rows = (worldLayer && worldLayer.presenceInFlight && Array.isArray(worldLayer.presenceInFlight.rows))
      ? worldLayer.presenceInFlight.rows
      : [];
    const lines = [];
    for (const r of rows.slice(0, 8)) {
      const name = String((r && r.name) || '').trim();
      if (!name || name === '无名') continue;          // 无名不成行（不造名）
      const remainChen = Number(r && r.remainChen);
      if (!Number.isFinite(remainChen) || remainChen <= 0) continue;
      lines.push(`${name}正在赶来，还需约 ${remainChen} 辰`);
    }
    if (!lines.length) return '';
    return ['【路上的人】', ...lines].join('\n');
  }

  /**
   * 皇极经世书·六维时空（N-06 / S-06 共用）
   */
  static _renderChronicle(worldLayer) {
    const content = worldLayer.assembledChroniclePrompt;
    if (!content) return '';
    return `【皇极经世书·六维时空】\n${content}`;
  }

  /**
   * 应物视角（N-09 / S-07 共用）——objectPrompts[{ title, content }]
   *
   * ★TD-20261108-YINGWU-Y4a 件③：补消费侧针 `应物-注入`（照 `_renderRelationshipRecent` 的
   *   `关系-注入` 体例·**恒打含 0**）——改前本段只有一句 `Logger.info`（只在"有物"时打），
   *   0 物时**什么都不打** ⇒ "段没落"与"没数据"同形，这就是取数门死了几个月没人发现的原因。
   *   打点内容（令 §三）：`段=出/不出 物数=N 字符=N 截断=是/否 来历行=N`
   *   · `截断` 判据 = **非来历行**以截断号（`...` / `…`）结尾（来自 `_truncateToTokenBudget`）；
   *     排除 `[来历]` 行是必须的：来历行自身超 40 字也会带 `…`，那是**行截**不是**段截**。
   *   · `来历行` = 段内 `[来历]` 标记数（件② 未接/无珠 ⇒ 0·如实）。
   */
  static _renderObjects(worldLayer) {
    const prompts = worldLayer.objectPrompts;
    const list = Array.isArray(prompts) ? prompts.filter(op => op && (op.title || op.content)) : [];
    const lines = [];
    for (const op of list) {
      if (op?.title) lines.push(op.title);
      if (op?.content) lines.push(op.content);
    }
    const text = lines.join('\n');
    // 段截断：非来历行以截断号收尾（`...` = _truncateToTokenBudget 的产物；`…` 兼容）
    const segTruncated = list.some(op => String(op?.content || '').split('\n')
      .filter(l => !l.startsWith('[来历]'))
      .some(l => /(\.\.\.|…)\s*$/.test(l)));
    const originLines = list.reduce((n, op) => n + ((String(op?.content || '').match(/\[来历\]/g) || []).length), 0);
    try {
      const { probe } = require('../utils/probeLogger');
      probe('应物-注入', `段=${list.length ? '出' : '不出'} 物数=${list.length} 字符=${text.length} 截断=${segTruncated ? '是' : '否'} 来历行=${originLines}`);
    } catch (_) { /* 埋点静默 */ }
    if (list.length === 0) return '';
    return text;
  }

  /**
   * NPC 先天八字（N-05 / S-08 共用）——baziLines 数组（首行为【先天八字】标题）
   */
  static _renderBazi(worldLayer) {
    const lines = worldLayer.baziLines;
    if (!Array.isArray(lines) || lines.length === 0) return '';
    return lines.join('\n');
  }

  /**
   * 玩家先天八字（N-22 / S-19 共用）——playerBaziLines 数组
   */
  static _renderPlayerBazi(worldLayer) {
    const lines = worldLayer.playerBaziLines;
    if (!Array.isArray(lines) || lines.length === 0) return '';
    return lines.join('\n');
  }

  /**
   * 核心记忆（N-15 / S-09 共用；标题统一【核心记忆】，定音项③）
   * 数据 = memoryContent.core（ChronicleV2 layer≥4 本质凝练珠召回，`ChronicleQueryEngineV2.queryContext` essence 召回→`memoryContent.core` 组装·dialogueContextBuilder.js 原 :651-659·今 :821/:846-848）
   */
  static _renderCoreMemory(worldLayer) {
    const content = worldLayer.memoryContent?.core;
    if (!content) return '';
    return `【核心记忆】\n${content}`;
  }

  /**
   * 玩家关系网（PC-3·TD-PLAYERCHAR-PC3·两链共用）——playerRelationLines 数组
   * 数据 = dialogueContextBuilder 经 playerRelationService 解析后的关系行（**用名非ID**·未解析条目已丢弃）。
   * 段位=玩家八字之后（同为「玩家身份面」·紧贴 playerBazi）；
   * 与 playerBazi 的契约差异：标题由渲染器加（行数据本身不带标题·与 _renderBazi 同款「数据带标题」相反，
   *   因 playerRelationLines 是纯行数组，标题归属渲染器更利两链一致）。
   */
  static _renderPlayerRelation(worldLayer) {
    const lines = worldLayer.playerRelationLines;
    if (!Array.isArray(lines) || lines.length === 0) return '';
    return ['【玩家关系】', ...lines].join('\n');
  }

  /**
   * ★【玩家的来路】（TD-PLAYERGUARD2 P2-5·2026-09-12 小地道·单模板）—— playerRoadLines 数组
   * 数据 = `dialogueContextBuilder` 经 `qianlongRoadService` 取的玩家角色潜龙珠行
   *   （`ownerType='playerCharacter'`·`ownerId=UserCharacter._id`·**存档级归属** D2·**用名非ID**）。
   * 段位 = 【玩家关系】之后（同为「玩家身份面」·关系是"此刻与谁"，来路是"他走过的"）；
   * 段序与 `_appendSaveContext`（standard 真落点）逐字一致——判例⑯「两处挂点都补」。
   * 无玩家角色 / 无珠 ⇒ 数组为空 ⇒ 返回 `''`（**不产生空段**）。
   */
  /**
   * ★TD-20261030-RELATION-B（R-4/M4/M5/M6）·【关系近事】段（≤2 行）
   *   数据 = `worldLayer.relationshipRecentLines`（由 dialogueContextBuilder 取最近 1~2 颗 relationship 珠
   *   的 `summary` 组装；**只取 summary 点题，不取 flesh**·V-b）。
   *   ★无珠/空数组 ⇒ 返回 ''（整段不出，不写"暂无"）；两处挂点共用本模板（PC-3 前科）。
   */
  static _renderRelationshipRecent(worldLayer) {
    const all = (worldLayer && Array.isArray(worldLayer.relationshipRecentLines)) ? worldLayer.relationshipRecentLines : [];
    const lines = all.map(l => String(l || '').trim()).filter(Boolean).slice(0, 2);
    try {
      const { probe } = require('../utils/probeLogger');
      probe('关系-注入', `段=${lines.length ? '出' : '不出'} 行数=${lines.length} 长度=${lines.join('\n').length} 珠数=${Number(worldLayer && worldLayer.relationshipRecentCount) || 0}`);
    } catch (_) { /* 埋点静默 */ }
    if (!lines.length) return '';
    return `【关系近事】\n${lines.map(l => `  ${l}`).join('\n')}`;
  }
  static _renderPlayerRoad(worldLayer) {
    const lines = worldLayer.playerRoadLines;
    if (!Array.isArray(lines) || lines.length === 0) return '';
    return ['【玩家的来路】', ...lines].join('\n');
  }

  /**
   * ★★QIXI-P2-D（2026-10-21 · P1 行5/行6）·【同行来路】段（单模板·两挂点）
   *
   * 做了什么：把「你与谁、刚刚一同从 A 来到 B」压成一段独立段；两链共用本模板：
   *   ① scriptwriter 生产链 = `renderSections(worldLayer, {target:'scriptwriter'})`（ScriptwriterAgent:319）
   *   ② standard 调试/第二挂点 = `dialoguePromptBuilder._appendSaveContext` 显式 `renderSection('movementRoad', sc)`
   *
   * 数据：`worldLayer.journeyHandoff`（= 共享珠 `metadata.journeyHandoff`，由 `SharedContextBuilder`
   *   从 `dialogueContextBuilder` 的 `saveContext.journeyHandoff` 透出）。
   *   ★**无 handoff ⇒ 返回 ''**（不注入/不产生空段/不编）；旧【移动辰珠】段（player 珠"你刚完成一段移动"）
   *   由本段取代、不再双份（P1 行6 / P2-D 令）。
   *   ★from/to 只读 handoff 里已存的**展示名**（P2-C 落库时已解析）——渲染器**不查库、不解析 sceneId**。
   */
  static _renderMovementRoad(worldLayer) {
    const h = worldLayer && worldLayer.journeyHandoff;
    if (!h || typeof h !== 'object') return '';           // 无来路包 ⇒ 不注入（不编）
    const from = String(h.fromSceneName || '').trim();
    const to = String(h.toSceneName || '').trim();
    if (!from || !to) return '';                          // 缺展示名 ⇒ 宁缺（不写"某处→彼处"假地名）
    // ★P3-D：`SceneNameResolver` 的未命中回退是字面量「某处」（不是空串）⇒ 若 P2-C 落库时
    //   场景解析失败，handoff 里就是「某处」。渲染器**不许把它当地名**（假地名比缺段更坏）⇒ 不落段。
    if (from === '某处' || to === '某处') return '';
    // ★★P3-D（P3 反核发现·P1）：真 handoff 的 `participants` 是 **id 字符串**（P2-C 从
    //   `movementMeta.participants` 复制），名字由 `MovementBeadService.getJourneyHandoff`
    //   派生的 `participantNames` 提供；同时兼容 `[{id,name}]` 对象形状（P2-D 原夹具/旧版本）。
    //   ★都有名字 ⇒ 具名文案；**无名字但确有同行者** ⇒ 退化为"同行者"（不编具体名，
    //     但保住"你不是独自在此"这一核心语义——这是 P0-2 的靶心，不能因缺名字而丢）。
    const rawParticipants = Array.isArray(h.participants) ? h.participants : [];
    const nameSource = (Array.isArray(h.participantNames) && h.participantNames.length)
      ? h.participantNames
      : rawParticipants.map(p => (p && typeof p === 'object') ? p.name : '');
    const names = [...new Set(nameSource
      .map(n => String(n || '').trim())
      .filter(n => n && n !== '玩家'))];
    const hasOtherParticipants = rawParticipants.length > 1;   // handoff 名单含玩家 ⇒ >1 即有人同行
    let line;
    if (names.length === 0) {
      line = hasOtherParticipants
        ? `你与同行者刚刚一同从「${from}」来到「${to}」；你不是独自在此。`
        : `你刚刚从「${from}」来到「${to}」。`;
    } else if (names.length === 1) {
      line = `你与${names[0]}刚刚一同从「${from}」来到「${to}」；${names[0]}与你同行，不是独自在此。`;
    } else {
      line = `你与${names.join('、')}刚刚一同从「${from}」来到「${to}」；你们同行而来，不是独自在此。`;
    }
    const lines = ['【同行来路】', line];
    // ★★P2-E（2026-10-21 · P1 行12）：**末拍话并入来路段**（唯一来源 = `handoff.pendingUtterance`）。
    //   P2-B 的 seal 已把 A-10 存的那句写进 handoff；此处只渲染**一句**：
    //   · 单行（换行压空格）、截断 120 字（不放原话长段）；
    //   · 无 pending / 空文本 ⇒ 整行不出现（不编）；
    //   · 同一 handoff 只渲染一次 ⇒ 不重复；旧档无 handoff ⇒ 连段都没有（不注入）。
    const pendingText = String((h.pendingUtterance && h.pendingUtterance.text) || '')
      .replace(/\s*\n+\s*/g, ' ').trim();
    if (pendingText) {
      lines.push(`刚落脚时你说：${pendingText.slice(0, 120)}`);
    }
    return lines.join('\n');
  }

  /**
   * ★TD-20261026-S0A（雷 2026-10-26 定音）：【场景六爻·内部深度】段（单模板·两链共用）
   *
   * 数据面（两种形状，标准链/导演链各一）：
   *   ① `worldLayer.sceneSixViews` / `sceneSixViewPrompt` / `sceneSixViewSceneId`（scriptwriter 链·SharedContextBuilder 透出）
   *   ② `worldLayer.currentScene.sixViews` / `.sixViewPrompt` / `.sceneId`（standard 链·saveContext 直接带 currentScene）
   * ★开关默认 off（`off`/缺失/null 均视同 off）⇒ **零行为变化**；作者在编辑器显式开。
   * ★分段：单段头 + 逐维一行（初爻·地底→上爻·虚空），**空维省略**；每维 ≤120 字、总 ≤600 字，超限截断并记探针。
   * ★空/关 ⇒ 返回 ''（不落空标题）；off 与空都打阴性探针（防空转不报警）。
   */
  static _renderSixViewMaterial(worldLayer = {}) {
    const sc = worldLayer || {};
    const current = sc.currentScene || null;
    const views = Array.isArray(sc.sceneSixViews) ? sc.sceneSixViews
      : (Array.isArray(current?.sixViews) ? current.sixViews : []);
    const modeRaw = sc.sceneSixViewPrompt != null ? sc.sceneSixViewPrompt : current?.sixViewPrompt;
    const mode = (modeRaw === 'on') ? 'on' : 'off';
    const sceneId = sc.sceneSixViewSceneId || current?.sceneId || sc.sceneId || '';

    // 维度固定顺序（与 `sceneHexagramDeriver.SIX_VIEW_DIMENSIONS` 同名同序）
    const DIMS = [
      { yao: '初爻', key: '地底' },
      { yao: '二爻', key: '地表' },
      { yao: '三爻', key: '人境' },
      { yao: '四爻', key: '天际' },
      { yao: '五爻', key: '灵脉' },
      { yao: '上爻', key: '虚空' }
    ];
    const byKey = new Map();
    for (const v of views) {
      const k = String(v?.dimension || '').trim();
      const d = String(v?.description || '').trim();
      if (k && d) byKey.set(k, d);
    }

    if (mode !== 'on') {
      // ★阴性行只打"有六观却被关掉"这一种（80/88 场景无六观+默认关 ⇒ 不打，避免日志空转）
      //   ★判据与注入侧对齐：用"非空维数"而非数组长度（全空描述不算"有六观"）
      if (byKey.size > 0) {
        probe('场景-六爻-渲染', `sceneId=${sceneId} 段=no 维数=0 渲染字符=0 截断=no 原因=off`);
      }
      return '';
    }

    const HEADER = '【场景六爻·内部深度】（空间细节·非氛围；若与场景描述冲突，以场景描述为准）';
    const MAX_LINE = 120;
    const MAX_TOTAL = 600;                    // ★含段头的**整段**上限（不是只算行体）
    const budget = MAX_TOTAL - HEADER.length - 1; // -1 = 头与首行之间的换行
    const lines = [];
    let truncated = false;
    let used = 0;
    for (const dim of DIMS) {
      const desc = byKey.get(dim.key);
      if (!desc) continue;
      let text = desc;
      if (text.length > MAX_LINE) { text = text.slice(0, MAX_LINE); truncated = true; }
      const line = `├─ ${dim.yao}·${dim.key}：${text}`;
      if (used + line.length + 1 > budget) { truncated = true; break; } // +1 = 行间换行
      lines.push(line);
      used += line.length + 1;
    }

    if (lines.length === 0) {
      probe('场景-六爻-渲染', `sceneId=${sceneId} 段=no 维数=0 渲染字符=0 截断=no 原因=空`);
      return '';
    }

    const rendered = `${HEADER}\n${lines.join('\n')}`;
    probe('场景-六爻-渲染', `sceneId=${sceneId} 段=yes 维数=${lines.length} 渲染字符=${rendered.length} 截断=${truncated ? 'yes' : 'no'} 原因=正常`);
    return rendered;
  }
}

module.exports = WorldLayerRenderer;
