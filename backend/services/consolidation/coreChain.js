/**
 * A·珠子主链（辰→日/月/年）与场景凝练
 * ─────────────────────────────────────────────────────────────
 * 凝练引擎拆分件（DEEPDIVE-20260827-CENGINESPLIT 案A·批次 S1）
 * 源出：backend/services/consolidationEngine.js 第 80~700 行（基线 662c9f79（W1 后体检版·3373 行））
 * 门面：../consolidationEngine.js（单例出口不变，constructor 内 Object.assign 装配）
 * ─── 边界暗卫备注（雷 2026-08-27 施工令：哨点+注释防溯源断链）───
 * · 本文件只导出方法表（含 __meta 溯源），禁止 require 其他 consolidation/* 文件（防循环依赖）
 * · 依赖面仅限：models（同源延迟加载块）+ utils + 引擎既有内联 require
 * · this.* 一律经门面单例解析；跨桶互调（如 _consolidateToMonth→_generateMonthSubjectiveVersions）
 *   由门面装配后天然可用——任何桶内禁止缓存 this 引用到模块作用域
 * · 探针针名冻结（观测口径连续性）；新增逻辑先埋 [引擎-<域>-] 前缀探针再动手
 */
const Logger = require('../../utils/logger');
const modelProvider = require('../modelProvider');
const EmbeddingUtil = require('../../utils/embedding');
const nayiaEngine = require('../nayiaEngine');
const celestialEngine = require('../celestialEngine');
const YaoProfileBuilder = require('../yaoProfileBuilder');
const config = require('../../config');

// B08: 从统一配置读取 embedding 模型，避免硬编码
const EMBEDDING_MODEL = config.embedding.model;

// ═══════════════════════════════════════════════════════════
// 应物六态凝练推进（Agent-O4 v1.0）
// 注：ObjectModel 在 O1 部署后可用；若未部署，consolidateObjectState 会优雅降级
// ═══════════════════════════════════════════════════════════
let ObjectModel = null;
let ChronicleV2 = null;
let chronicleService = null;
try { ObjectModel = require('../../models/object'); } catch (e) { Logger.warn('[ConsolidationEngine] ObjectModel 延迟加载失败（首次部署预期）:', e.message); }
try { ChronicleV2 = require('../../models/chronicle-v2'); } catch (e) { Logger.warn('[ConsolidationEngine] ChronicleV2 延迟加载失败（首次部署预期）:', e.message); }
try { chronicleService = require('../chronicleService'); } catch (e) { Logger.warn('[ConsolidationEngine] chronicleService 延迟加载失败（首次部署预期）:', e.message); }
module.exports = {
  /**
   * 凝练主入口
   * @param {Array} sourceBeads - 源珠子数组
   * @param {Number} targetLayer - 目标层级 (2=日, 3=月, 4=年)
   * @param {String} userId - 用户 ID（Phase 4: 供 Embedding 读取 AI 配置）
   */
  async consolidate(sourceBeads, targetLayer, userId = null) {
    // 过滤掉高光时刻
    const toCondense = sourceBeads.filter(bead => {
      if (bead.experienceMeta?.isCoreMoment) {
        Logger.debug(`[ConsolidationEngine] 跳过高光时刻: ${bead.summary}`);
        return false;
      }
      if (bead.authorLocked) {
        Logger.debug(`[ConsolidationEngine] 跳过作者锁定珠子: ${bead.summary}`);
        return false;
      }
      // ★★G2.5-B1（T-04 · P1 §一 B1-6）：变爻态珠**不可凝练**（血肉永久保留在冷层）。
      //   与高光/作者锁定同层；落点在 `metadata.*`（Mixed；movementMeta/beadManifest 是 strict，塞了会被剥）。
      if (bead.metadata && bead.metadata.consolidationBlocked === true) {
        Logger.debug(`[ConsolidationEngine] 跳过变爻态珠: ${bead.entryId || bead.summary}`);
        return false;
      }
      return true;
    });

    if (toCondense.length === 0) {
      Logger.info('[ConsolidationEngine] 无珠子可凝练');
      return null;
    }

    // ═══════════════════════════════════════════════════════════
    // ★★TD-20261115-VOICE-DAYSEC（步② L2 往来节·甲案 · 令 §二-1）· 传音往来节
    //   照移动珠 `metadata.movementCondensed` 先例：**规则压缩进 metadata 专槽·不占 AI 正文**
    //   （★`buildDayCondensePrompt` 一字不动·令 §六-1；★顶层 `condensedFrom` 口径不变·令 §六-4）。
    //   只对日层（targetLayer===2）且池内有 `eventType:'message'` 珠时触发：
    //   她的日池只有她那一半（玩家珠在 playerCharacter 名下·`messageBeadService.js:480-494`），
    //   ⇒ 由 `_condenseMessageBeads` 按 `messageMeta.threadId` 跨 owner 配对查询（令 §一-1.1）。
    //   失败 ⇒ 不写专槽（不阻塞凝练主链）。
    // ═══════════════════════════════════════════════════════════
    let messageCondensed = null;
    // ★★TD-20261124-NPCTRAVEL-S6 件①（Q9/Q10）：**日=段·月/年=节**——同一函数按层给 scope；
    //   旧行为（targetLayer=2）逐字不变；月/年是**新增**（此前只对日层开门）。
    const MSG_SCOPE_BY_LAYER = { 2: 'day', 3: 'month', 4: 'year' };
    const msgScope = MSG_SCOPE_BY_LAYER[targetLayer] || null;
    // ═══════════════════════════════════════════════════════════════════════════════════════
    // ★★TD-20261125-VOICE-L3（L3 月脉络 · 令 §5.2-1/2）：**按层分流** —— 不整句删 `some`
    //
    // 病因（评估 `INV-20261125-L3-EVAL` §一 A1 实测）：月/年池装的是**已凝练珠**
    //   （月池 `layer:2` 日珠、年池 `layer:3` 月珠，`eventType='consolidated'`）
    //   ⇒ 原 `some(b => b.eventType === 'message')` **恒 false** ⇒ `_condenseMessageBeads`
    //   对月/年**永不被调**（真库：月/年珠 425 颗，带 `metadata.messageCondensed` = **0**）。
    //
    // 药（分流·不新造第二套压缩器）：
    //   · `targetLayer === 2`（日）——**保留** `some(message)`（红线①：日节逐字不变）；
    //   · `targetLayer >= 3`（月/年）——池里**没有**原文传音珠 ⇒ **直进**（时间窗由 `scope`
    //     自己查库，`:291-308`）；再叠 **ownerType 闸：只放 `character`**（令 §5.2-2）——
    //     scene/world/faction/object 的月/年珠若放进来，每珠一次空查
    //     （`threadId='char:<sceneId>'`）+ 一次 `UserSave` 读，无正确性收益。
    //   ★红线②：不动 `condenserQueue` 池查询（池只决定"哪些珠被凝"，不决定"节怎么生成"）。
    //   ★红线③：不新增 schema 字段（`metadata` 是 Mixed）。
    //   ★幂等前提已由评估核实：月/年写口**只有 create·无 update**（`condenserQueue:1459/1561`）。
    // ═══════════════════════════════════════════════════════════════════════════════════════
    const _msgGateOpen = (() => {
      if (!msgScope) return false;
      if (targetLayer === 2) return toCondense.some(b => b.eventType === 'message');
      return String((toCondense[0] && toCondense[0].ownerType) || '') === 'character';
    })();
    if (_msgGateOpen) {
      const firstBead = toCondense[0];
      const daySp = (toCondense.find(b => b.eventType === 'message') || firstBead).spacetime || {};
      try {
        messageCondensed = await this._condenseMessageBeads({
          saveId: firstBead.saveId,
          gameId: firstBead.gameId,
          ownerId: firstBead.ownerId,
          year: daySp.year, month: daySp.month, day: daySp.day,
          scope: msgScope
        });
      } catch (msgErr) {
        Logger.warn('[ConsolidationEngine] 传音往来节生成失败（不写专槽·不阻塞凝练）:', msgErr.message);
        messageCondensed = null;
      }
      // ★探针（令 §二-5）：凝练产出点打（owner/日/线数/明细）· try/catch · 无线不打
      if (messageCondensed && Array.isArray(messageCondensed.threads) && messageCondensed.threads.length > 0) {
        try {
          const { probe } = require('../../utils/probeLogger');
          probe('传音-往来节',
            `owner=${firstBead.ownerId} 层=${msgScope} 期=${daySp.year}-${daySp.month}-${daySp.day}`
            + ` 线数=${messageCondensed.threads.length}`
            + ` 明细=[${messageCondensed.threads.map(t =>
              `${t.threadId} 她${t.herCount}/你${t.yourCount}/${t.startedBy}起头`).join('；')}]`);
        } catch (_) { /* 埋点静默·永不阻塞主链 */ }
      }
    }
    // ★additive 并入（照 `_mergeMixedDayCondensation` 的合并位·令 §二-1）：
    //   只加 `metadata.messageCondensed` 一个键，其余一个字符不动；无产物 ⇒ 返回体与改前逐字一致。
    const _withMessageCondensed = (condensed) => {
      if (!condensed || !messageCondensed) return condensed;
      return {
        ...condensed,
        metadata: { ...((condensed && condensed.metadata) || {}), messageCondensed }
      };
    };

    // 【工序五·雷动凝珠】移动辰珠凝练适配
    const movementBeads = toCondense.filter(b => b.beadType === 'movement');
    const otherBeads = toCondense.filter(b => b.beadType !== 'movement');

    if (movementBeads.length > 0 && otherBeads.length === 0) {
      // 纯移动辰珠：按 phase 分级压缩
      return _withMessageCondensed(this._condenseMovementBeads(movementBeads, userId));
    }

    // ★★C1（QIXI-B2 · 行14 · A-02 病：混合日漏移动珠）· 混合日**分别凝练、condensedFrom 取并集**
    //
    // 病（`coreChain.js:61-72` 改前）：`effectiveBeads = otherBeads` ⇒ 移动珠**不凝练、
    //   不标 cold、不设 condensedTo**，可能永远 hot（INV 真库：66 颗 movement 全 L1/0 cold）。
    // 修：movement 子集走 `_condenseMovementBeads`（规则压缩·非 AI），其余走既有标准凝练；
    //   两者 `condensedFrom` **并集**——调用方（`condenserQueue._processDayTask`）据此
    //   同时写 `condensedTo` 并 `_markSourcesCold(condensedFrom)`，⇒ 移动珠与其它珠**同批**入冷层。
    // ★只对日层（targetLayer === 2）生效：movement 珠是 L1，只会在"辰→日"这一跳出现；
    //   月/年任务的输入是 L2/L3 凝练珠，走既有路径（不做第二套分派）。
    // ★A0 三面珠不并珠：`_condenseMovementBeads` 内按 `ownerType+ownerId` 分组（见其函数头），
    //   本函数只把**本组**的 condensedFrom 并进来。
    if (movementBeads.length > 0 && otherBeads.length > 0 && targetLayer === 2) {
      try {
        const movementCondensed = this._condenseMovementBeads(movementBeads, userId);
        const otherCondensed = await this._consolidateStandard(otherBeads, targetLayer, userId);
        if (!movementCondensed) return _withMessageCondensed(otherCondensed);
        if (!otherCondensed) return _withMessageCondensed(movementCondensed);
        return _withMessageCondensed(this._mergeMixedDayCondensation(otherCondensed, movementCondensed));
      } catch (err) {
        Logger.error('[ConsolidationEngine] 混合日凝练失败:', err.message);
        throw err;
      }
    }

    // 其它情况（无移动珠 / 月年层）：既有标准路径（行为逐字不变）
    try {
      return _withMessageCondensed(await this._consolidateStandard(
        otherBeads.length > 0 ? otherBeads : toCondense,
        targetLayer,
        userId
      ));
    } catch (err) {
      Logger.error('[ConsolidationEngine] 凝练失败:', err.message);
      throw err;
    }
  },

  /**
   * ★C1 · 标准凝练分派（按目标层，既有语义逐字不变）
   *
   * 为什么抽出来：混合日要**同时**跑"移动子集"与"其余子集"两条凝练；若 switch 再抄一份，
   * "L2/L3/L4 对应哪个方法"就有了第二处实现。⇒ 抽成一个分派函数，两条路共用。
   *
   * @param {Array} beads - 同一 owner 的源珠（`consolidate` 已过滤高光/锁定）
   * @param {Number} targetLayer - 2=日 / 3=月 / 4=年
   * @param {String|null} userId
   * @returns {Promise<Object|null>}
   */
  async _consolidateStandard(beads, targetLayer, userId = null) {
    const effectiveBeads = beads;
    const effectiveCount = effectiveBeads.reduce((sum, b) =>
      sum + (b.metadata?._emptyBead === true ? 0.1 : 1.0), 0);
    const mostlySilent = effectiveCount < 1.5;
    if (mostlySilent) {
      Logger.debug(`[ConsolidationEngine] 凝练以静默珠子为主: 有效珠子数=${effectiveCount.toFixed(1)}`);
    }
    // 根据目标层级调用不同的凝练方法
    // 修正：targetLayer 对应目标层级，而非源层级
    switch (targetLayer) {
      case 2:  // 目标是日 L2
        return this._consolidateToDay(effectiveBeads, userId);
      case 3:  // 目标是月 L3
        return this._consolidateToMonth(effectiveBeads, userId);
      case 4:  // 目标是年 L4
        return this._consolidateToYear(effectiveBeads, userId);
      default:
        Logger.warn(`[ConsolidationEngine] 不支持的目标层级: ${targetLayer}`);
        return null;
    }
  },

  /**
   * ★C1 · 混合日合并（标准凝练结果 + 移动子集凝练结果）
   *
   * 为什么**不**把移动摘要拼进 `summary`：`_generateMovementSummary` 是规则文本、且用的是
   *   `startScene/endScene`（sceneId 而非展示名）——拼进 AI 日摘要会把 pinyin id 带进
   *   selfBeads/Prompt（`元册 21`/GW-013 的"展示名永不进珠"红线）。⇒ 移动子集的读数落在
   *   `metadata.movementCondensed`（Mixed·可追溯），`summary/flesh` 仍由标准日凝练独占。
   * ★`condensedFrom` 取**并集**：这是调用方写 `condensedTo` 与标 cold 的唯一依据（C1a/C1b）。
   *
   * @param {Object} otherCondensed - 标准凝练产物（日珠主体）
   * @param {Object} movementCondensed - 移动子集凝练产物（`_condenseMovementBeads` 回包）
   * @returns {Object} 合并后的日珠数据（形状 = 标准产物 + 并集 + metadata 读数）
   */
  _mergeMixedDayCondensation(otherCondensed, movementCondensed) {
    const union = [...new Set([
      ...((otherCondensed && otherCondensed.condensedFrom) || []),
      ...((movementCondensed && movementCondensed.condensedFrom) || [])
    ])];
    // ★Y-C7：C1 的多 owner 回链原样 additive 传给 C2 flow（去重去空；旧缺省 ⇒ omit）
    const sharedIds = [...new Set(((movementCondensed && movementCondensed.sharedMovementBeadIds) || [])
      .map(String).filter(Boolean))];
    return {
      ...otherCondensed,
      condensedFrom: union,
      metadata: {
        ...((otherCondensed && otherCondensed.metadata) || {}),
        movementCondensed: {
          summary: (movementCondensed && movementCondensed.summary) || '',
          flesh: (movementCondensed && movementCondensed.flesh) || '',
          ownerType: (movementCondensed && movementCondensed.ownerType) || '',
          ownerId: (movementCondensed && movementCondensed.ownerId) || '',
          condensedFrom: ((movementCondensed && movementCondensed.condensedFrom) || []).slice(),
          ...(sharedIds.length ? { sharedMovementBeadIds: sharedIds } : {})
        }
      }
    };
  },

  /**
   * ★★TD-20261115-VOICE-DAYSEC（步② L2 往来节·甲案 · 令 §二-2）· 传音往来节规则压缩
   *
   * 配对查询 → 分线统计 → 到达门 → 要紧一句 → 返回 `metadata.messageCondensed` 专槽对象。
   * **规则构建·确定性·可锚**（不引入 AI 选择）；天然幂等（重算覆盖·令 §一-1.1「幂等」行——
   * 比移动珠的追加合并更简单：每次都是按当前已知全部重算）。
   *
   * ── 判据（令 §一-1.1 钉死 · 形状事实实读自 `messageBeadService.js:480-535`）────────────────
   *   · 配对取数：`eventType:'message'` + `messageMeta.threadId = 'char:<她cid>'` + 当日 spacetime
   *     ⇒ **整条线一网打尽**（她的珠在 `ownerType:'character'` 名下·玩家珠在 `'playerCharacter'/'player'` 名下）。
   *   · 方向闸（与步① `voiceWorkingMemory.js:100-105` 同口径）：
   *     `ownerType==='character' && ownerId===ownerId` ⇒ 她发；`'playerCharacter'/'player'` ⇒ 你发；
   *     其余 ownerType **跳过**。
   *   · **到达门**（雷裁「暂不含未达信」·与步① WM 段同口径）：日节逐字沿用旧绝对辰门；
   *     月/年玩家珠优先以 `delta=arriveAtChen-sentAtChen` 对比当前 CalendarConfig 的期内剩余辰数；
   *     缺 `sentAtChen` 或合法发出坐标的历史珠无法应用每珠法，回落旧绝对辰门；她发仍直通。
   *     ★**日末辰 = `chenIndex({year, month, day, hour:11})`**——`hour` 是 0..11 时辰索引，
   *     `hour:11` 即当日最后时辰；月/年旧绝对门仅作上述兼容兜底，不改全局固定辰轴。
   *   · **要紧一句**：该线**当期她发的一条**——
   *     ★日节（`scope='day'`）= **最后一条**；★月/年节 = **plot 优先**（见下「分层取材」）；
   *     `text` = flesh 归一为单行后 ≤60 字截断 + `hourName`（`spacetime.hourName` 缺省回退
   *     `HOUR_NAMES[hour]`·`utils/hour-name` 唯一来源·与步①同口径）+ `direction='她→你'`；
   *     她当期零条 ⇒ `keyLine: null`（渲染只出条数）。
   *   · ★★**分层取材**（`TD-20261125-GUANWAI-G1C3`·雷 2026-11-25）：月/年节有
   *     `metadata.experienceLayer==='plot'`（事：她动了身/改了作息）⇒ 取**最后一条 plot**；
   *     无 plot（含旧珠无标）⇒ **逐字回落到"最后一条"**（=改前行为）。
   *     ★这是**取回之后**的选句，**不是查询过滤** ⇒ **不排除任何珠**：
   *     `herCount` / `condensedFrom` / 到达门**一律照旧**（`life` 珠与 plot 同等进凝练）。
   *     ★日节**逐字不变**（定音：分层只影响**月/年**节取材优先级）。
   *   · **谁起头**：计入集合里 `sentAtChen` 最早的一条（并列按 `_id/entryId` 字典序兜底·确定性）。
   *   · `condensedFrom` = **她的**传音珠 entryId（★只进 metadata 专槽·不进日珠顶层·令 §六-4）。
   *   · `peerName`：玩家名快照——★渲染面（`memoryGalleryFormatter.voiceSuffix`）是**同步纯函数**
   *     读不了库，故名字在生产侧从存档 `data.userCharacter.name/characterName` 快照进专槽；
   *     **读不到 ⇒ 不写这个键**（渲染回退「你」·★不许编造名字）。
   *
   * ── 锚测（令 §二-2「DB 查询注入以便锚测」）──────────────────────────────────────────────
   *   `_queryMessages`：注入假数据 ⇒ 不连真库也测纯逻辑；`_peerNameResolve`：注入名字源。
   *   `_calendarResolve`：仅月/年锚注入历法；生产缺省走 `TimeEngine.getCalendar(gameId)`，日节零调用。
   *   ★生产调用**不传**这三个参（缺省 = 真库查询 + 真存档读取 + 真实推进钟同源历法）。
   *
   * @param {Object} p - { saveId, gameId, ownerId, year, month, day, scope?, _queryMessages?, _peerNameResolve?, _calendarResolve? }
   * @returns {Promise<{threads:Array, condensedFrom:String[]}|null>} 无线 ⇒ null（不写专槽·调用方不打探针）
   */
  async _condenseMessageBeads({ saveId, gameId, ownerId, year, month, day, scope = 'day', _queryMessages = null, _peerNameResolve = null, _calendarResolve = null }) {
    const cid = String(ownerId || '');
    // ★★TD-20261124-NPCTRAVEL-S6 件①（定音 Q9/Q10）：**同一函数按层取 scope**——
    //   day（缺省·旧行为逐字不变）· month（月珠节）· year（年珠节）。
    //   ★不新造第二套压缩器：形状/配对/到达门/规则压缩全部复用。
    const sc = (scope === 'month' || scope === 'year') ? scope : 'day';
    if (!saveId || !cid) return null;
    if (year == null) return null;
    if (sc === 'day' && (month == null || day == null)) return null;
    if (sc === 'month' && month == null) return null;
    const threadId = `char:${cid}`;

    // ① 配对查询（缺省 = 真库；锚可注入假数据）
    const fetchRows = (typeof _queryMessages === 'function') ? _queryMessages : async () => {
      const { ChronicleV2 } = require('../../models');
      const query = {
        saveId,
        eventType: 'message',
        'messageMeta.threadId': threadId,
        'spacetime.year': year
      };
      if (sc === 'day' || sc === 'month') query['spacetime.month'] = month;
      // ★G1-c3 读侧（2026-11-25）：本段取"最后一条 plot"只影响**月/年**的 keyLine。
      //   ★★TD-20261125-VOICE-L3 起**已有消费者**：`consolidate` 对 `targetLayer>=3` 走 gate 分流
      //     （`ownerType==='character'`）⇒ 月/年珠的 `metadata.messageCondensed` 由此产出；
      //     `scope='year'` 不按 `month` 过滤 ⇒ 年是**全年一次重查**，不沿摘要链逐月级联。
      if (sc === 'day') query['spacetime.day'] = day;
      if (gameId) query.gameId = gameId;
      return ChronicleV2.find(query).sort({ 'messageMeta.sentAtChen': 1, _id: 1 }).lean();
    };
    const rows = (await fetchRows()) || [];

    // ② 固定期末辰：只服务日节与历史缺 sent/合法坐标的兼容兜底；不是自定义历法月/年主门。
    const { TIME_HIERARCHY } = require('../../config/time-hierarchy');
    const periodEnd = sc === 'day'
      ? { year, month, day, hour: TIME_HIERARCHY.HOUR_PER_DAY - 1 }
      : (sc === 'month'
        ? { year, month, day: TIME_HIERARCHY.DAY_PER_MONTH, hour: TIME_HIERARCHY.HOUR_PER_DAY - 1 }
        : { year, month: TIME_HIERARCHY.MONTH_PER_YEAR, day: TIME_HIERARCHY.DAY_PER_MONTH, hour: TIME_HIERARCHY.HOUR_PER_DAY - 1 });
    const dayEndChen = require('../characterPositionAuthority').chenIndex(periodEnd);

    // ★★TD-20261125-NPCTRAVEL-CALENDARGATE：月/年只改局部到达门，不改全局固定辰轴。
    //   每颗玩家珠以固定轴上的 `delta=arrive-sent`（途中实际经过的辰数）对比当前自定义历法的期内余量；
    //   只换 periodEnd 会把逐月累计的缺口/重叠留在门里，故不能拿自定义期末坐标直接比较绝对辰。
    //   生产仅月/年读 TimeEngine 同源历法；day 不进此块。无 gameId/无配置/字段缺失 ⇒ 30/12/12。
    let daysPerMonth = TIME_HIERARCHY.DAY_PER_MONTH;
    let monthsPerYear = TIME_HIERARCHY.MONTH_PER_YEAR;
    let shichenPerDay = TIME_HIERARCHY.HOUR_PER_DAY; // 单位：时辰/日（沿用 hoursPerDay 配置键的既有语义）
    if (sc !== 'day') {
      let calendar = null;
      try {
        if (typeof _calendarResolve === 'function') calendar = await _calendarResolve(gameId);
        else if (gameId) calendar = await require('../timeEngine').getCalendar(gameId);
      } catch (calErr) {
        Logger.warn('[ConsolidationEngine] 传音往来节读取历法失败（回落30/12/12）:', calErr.message);
        calendar = null;
      }
      daysPerMonth = calendar?.timeUnits?.month?.daysPerMonth || TIME_HIERARCHY.DAY_PER_MONTH;
      monthsPerYear = calendar?.timeUnits?.month?.months?.length || TIME_HIERARCHY.MONTH_PER_YEAR;
      shichenPerDay = calendar?.timeUnits?.hour?.hoursPerDay || TIME_HIERARCHY.HOUR_PER_DAY;
    }

    // ③ 玩家名快照（生产侧读存档；锚可注入；读不到 ⇒ '' ⇒ 不写键）
    let peerName = '';
    if (typeof _peerNameResolve === 'function') {
      peerName = String(await _peerNameResolve() || '').trim();
    } else {
      try {
        const { UserSave } = require('../../models');
        const sv = await UserSave.findById(saveId).select('data.userCharacter.name data.userCharacter.characterName').lean();
        peerName = String(sv?.data?.userCharacter?.name || sv?.data?.userCharacter?.characterName || '').trim();
      } catch (_) { peerName = ''; }
    }

    const { HOUR_NAMES } = require('../../utils/hour-name');
    const sentChenOf = (b) => Number(b?.messageMeta?.sentAtChen ?? 0);
    const idOf = (b) => String(b?._id || b?.entryId || '');

    // ④ 分线（缺省查询是单线；注入数据可多线——按 threadId 分组·键名排序保确定性）
    const byThread = new Map();
    for (const b of rows) {
      if (!b || String(b.eventType || '') !== 'message') continue;
      const tid = String(b?.messageMeta?.threadId || threadId);
      if (!byThread.has(tid)) byThread.set(tid, []);
      byThread.get(tid).push(b);
    }

    const threads = [];
    const condensedFrom = [];
    for (const tid of [...byThread.keys()].sort()) {
      const herRows = [];
      const yourRows = [];
      for (const b of byThread.get(tid)) {
        const ot = String(b.ownerType || '');
        if (ot === 'character' && String(b.ownerId) === cid) { herRows.push(b); continue; }
        if (ot === 'playerCharacter' || ot === 'player') {
          // ★日节原到达门逐字保留；月/年先沿用同一旧门作兼容兜底，再以合法每珠坐标覆写判定。
          const arrive = Number(b?.messageMeta?.arriveAtChen);
          let arrived = dayEndChen != null && Number.isFinite(arrive) && arrive <= dayEndChen;
          if (sc !== 'day' && Number.isFinite(arrive)) {
            const rawSent = b?.messageMeta?.sentAtChen;
            const sent = Number(rawSent);
            const st = b?.spacetime;
            const stYear = Number(st?.year);
            const stMonth = Number(st?.month);
            const stDay = Number(st?.day);
            const stHour = Number(st?.hour);
            const validSent = rawSent !== null && rawSent !== undefined && rawSent !== '' && Number.isFinite(sent);
            const validSpacetime = !!st
              && [stYear, stMonth, stDay, stHour].every(v => Number.isFinite(v) && Number.isInteger(v))
              && stYear >= 1
              && stMonth >= 1 && stMonth <= monthsPerYear
              && stDay >= 1 && stDay <= daysPerMonth
              && stHour >= 0 && stHour < shichenPerDay;
            if (validSent && validSpacetime) {
              const withinDay = (daysPerMonth - stDay) * shichenPerDay + (shichenPerDay - 1 - stHour);
              const remaining = sc === 'month'
                ? withinDay
                : (monthsPerYear - stMonth) * daysPerMonth * shichenPerDay + withinDay;
              arrived = (arrive - sent) <= remaining;
            }
          }
          if (arrived) yourRows.push(b);
        }
        // 其余 ownerType ⇒ 跳过（与步①方向闸同口径）
      }
      if (!herRows.length && !yourRows.length) continue;
      const bySent = (a, b) => (sentChenOf(a) - sentChenOf(b)) || idOf(a).localeCompare(idOf(b));
      herRows.sort(bySent);
      yourRows.sort(bySent);

      // 谁起头：计入集合的最早一条（并列按 id 字典序·确定性）
      const firstIsHer = (() => {
        const h = herRows[0]; const y = yourRows[0];
        if (!y) return true;
        if (!h) return false;
        const sc = sentChenOf(h) - sentChenOf(y);
        return sc !== 0 ? sc < 0 : idOf(h).localeCompare(idOf(y)) <= 0;
      })();

      // 要紧一句：该线当期她发的一条（她零条 ⇒ null·渲染只出条数）
      // ★★TD-20261125-GUANWAI-G1C3（闲聊分层·雷 2026-11-25）：**月/年节 = 取材优先级**——
      //   有 `plot`（事）⇒ 取**最后一条 plot**；无 plot（含旧珠无标）⇒ 逐字回落到"最后一条"（改前行为）。
      //   ★只影响**取哪一句**：`herCount` / `condensedFrom` / 到达门全不动 ⇒ **life 珠不被排除**
      //     （定音：留痕的经历都该被千珠架构所知）；★日节（`sc==='day'`）逐字不变。
      let keyLine = null;
      if (herRows.length) {
        let picked = herRows[herRows.length - 1];
        let pickMode = '最后';
        if (sc !== 'day') {
          for (let i = herRows.length - 1; i >= 0; i--) {
            if (herRows[i] && herRows[i].metadata && herRows[i].metadata.experienceLayer === 'plot') {
              picked = herRows[i];
              pickMode = 'plot';
              break;
            }
          }
        }
        const st = picked.spacetime || {};
        keyLine = {
          direction: '她→你',
          hourName: st.hourName || HOUR_NAMES[st.hour] || '某时',
          text: String(picked.flesh || '').replace(/\s+/g, ' ').trim().slice(0, 60)
        };
        // ★令 §三-5 失败留针（TD-20261125-VOICE-L3）：**月/年**取材判定——
        //   `月脉络-判定 角色= 期= 线程= 取句=plot|最后 因=`；★日节不打（红线①：日节逐字不变）。
        if (sc !== 'day') {
          try {
            const { probe } = require('../../utils/probeLogger');
            probe('月脉络-判定',
              `角色=${cid} 期=${sc === 'year' ? `${year}年` : `${year}-${month}`} 线程=${tid}`
              + ` 取句=${pickMode} 因=${pickMode === 'plot' ? '有plot取最后一条plot' : '无plot回落最后一条'}`);
          } catch (_) { /* 埋点静默·永不阻塞主链 */ }
        }
      }

      // ★TD-20261228-VOICE-TIMESEQ（P1-1 · Q3 甲案）：对称增 `yourKeyLine`——你当期已过到达门的最后一条；
      //   新产专槽**恒写该键**（无则 `null`），读侧以 `hasOwnProperty` 区分「旧槽未产」与「新槽为空」。
      //   `keyLine`/`herCount`/`yourCount`/`condensedFrom` 口径一字不动。
      let yourKeyLine = null;
      if (yourRows.length) {
        const yp = yourRows[yourRows.length - 1];
        const yst = yp.spacetime || {};
        yourKeyLine = {
          direction: '你→她',
          hourName: yst.hourName || HOUR_NAMES[yst.hour] || '某时',
          text: String(yp.flesh || '').replace(/\s+/g, ' ').trim().slice(0, 60)
        };
      }

      condensedFrom.push(...herRows.map(b => b.entryId).filter(Boolean));
      threads.push({
        threadId: tid,
        herCount: herRows.length,
        yourCount: yourRows.length,
        startedBy: firstIsHer ? '她' : '你',
        keyLine,
        yourKeyLine,
        ...(peerName ? { peerName } : {})
      });
    }

    if (!threads.length) return null;
    return { threads, condensedFrom, scope: sc };
  },
  /**
   * L1 → L2（辰 → 日）
   */
  async _consolidateToDay(hourBeads, userId = null) {
    if (hourBeads.length === 0) return null;

    const first = hourBeads[0];
    const last = hourBeads[hourBeads.length - 1];

    // ═══════════════════════════════════════════════════════════
    // v1.0 新增：查询当天 celestial_change 珠子，构建天象变化摘要
    // ═══════════════════════════════════════════════════════════
    let celestialChangeSummary = '';
    try {
      const { ChronicleV2 } = require('../../models');
      const celestialChanges = await ChronicleV2.find({
        gameId: first.gameId,
        saveId: first.saveId,
        eventType: 'celestial_change',
        'spacetime.year': first.spacetime.year,
        'spacetime.month': first.spacetime.month,
        'spacetime.day': first.spacetime.day
      }).sort({ 'spacetime.hour': 1 }).lean();

      if (celestialChanges.length > 0) {
        // QMZ-20260813-005（2026-08-13）：此处不再加「【天象变化】」标题——
        // buildDayCondensePrompt 会统一包「【当日天象变化】」外层标题，双重标题已去重。
        celestialChangeSummary = celestialChanges.map(c => {
          const ch = c.celestial?.change;
          const weather = c.celestial?.layers?.day?.weather;
          return `${c.spacetime.hour}时：${ch?.previousHex || '无'}→${ch?.currentHex || '无'}${weather ? `（${weather}）` : ''}`;
        }).join('\n');
      }
    } catch (e) {
      Logger.warn('[ConsolidationEngine] 查询天象变化失败:', e.message);
    }

    const prompt = modelProvider.buildDayCondensePrompt(hourBeads, celestialChangeSummary);

    // 侦察补强（2026-07-31）：凝练 Prompt 全文落盘——第四条 AI 链路此前无全文日志
    if (prompt) {
      try {
        require('../promptAuditService').logFullPrompt('condensation-prompts.log', {
          type: 'day-condense', saveId: first.saveId, gameId: first.gameId, sourceBeads: hourBeads.length
        }, (prompt.system || '') + '\n' + (prompt.user || ''));
      } catch (e) { /* 静默 */ }
    }

    // 如果 prompt 为 null（无有效内容），使用兜底摘要
    if (!prompt) {
      Logger.warn('[ConsolidationEngine] 日凝练：无有效内容，生成兜底摘要');
      const fallback = hourBeads.map(b => b.summary || b.flesh || '无摘要').filter(s => s.trim()).join('；') || '暂无事件摘要';
      const yaoProfile = this._aggregateYaoProfile(hourBeads, 2);
      const beadManifest = this._aggregateBeadManifest(hourBeads);
      return {
        layer: 2,
        layerType: 'day',
        summary: fallback,
        narrativeDensity: 'skeleton',
        spacetime: {
          year: first.spacetime.year,
          month: first.spacetime.month,
          day: first.spacetime.day,
          hour: null,
          hourName: null,
          sceneId: null,
          calendarName: first.spacetime.calendarName
        },
        eventType: 'consolidated',
        condensed: true,
        condensedFrom: hourBeads.map(b => b.entryId),
        source: 'fallback',
        schemaVersion: 2,
        yaoProfile: yaoProfile || undefined,
        beadManifest: beadManifest || undefined
      };
    }

    // Phase 4: 通过 userId 获取 AI 配置
    let aiConfig = null;
    if (userId) {
      try {
        const AIConfigResolver = require('../../utils/aiConfigResolver');
        aiConfig = await AIConfigResolver.getUserAISettings(userId);
      } catch (e) {
        Logger.warn('[Consolidation] 获取 AI 配置失败，使用默认:', e.message);
      }
    }
    // DEBT-15：condenseEx 携带元信息；质量评价针对 AI 产物，真兜底不评分
    // 2026-08-25 修：summary 凝练补齐 maxTokens/timeout（此前默认 512/60s 导致 AI 生成截断——
    // 轩辕霓裳月珠 summary 33 字符实证；对齐角色视角 5000/180s，QMZ-20260730-015 同族）。
    // ★TD-AITRUNC-P2（2026-09-23）：此处 5000/180000 是**日/月/年/场景四凝练的同一档**——
    //   场景凝练原缺此参数（已补，见 _condenseSpatial），四处必须同档；改档请四处同改。
    const condenseResult = await modelProvider.condenseEx(prompt, { aiConfig, maxTokens: 5000, timeout: 180000, chain: 'condense-day' });
    const finalized = this._finalizeCondense(condenseResult, hourBeads, '日');
    // QMZ-20260731-001 F1-2：日凝练 summary 清洗——AI 偶发输出元话语/【】段落标记/◆ 角色块，
    // 污染后会随 selfBeads 流入剧本师 Prompt 并截断哨兵段落边界（实测 T-01 warn 根因）
    const summary = this._sanitizeCondensationSummary(finalized.summary);

    // === 千目凝珠 Phase 1（TD-P1B）：角色主观视角——日凝练时为每个有珠子的角色
    // 并行生成「这个日次对她意味着什么」。追加不替换共享摘要；fail-open 不阻塞凝练。
    const perCharacter = await this._generatePerCharacterPerspectives(hourBeads, aiConfig);

    // === Phase 3: 生成 Embedding 向量（Phase 4: 传入 userId）===
    let embeddingVector = null;
    try {
      embeddingVector = await EmbeddingUtil.getEmbedding(summary, null, userId);
    } catch (e) {
      Logger.warn('[Consolidation] 日凝练 Embedding 生成失败:', e.message);
    }

    // TD-P1B 工序 P1B-3：角色视角 hexagramShift 作为 narrativeArc 补充材料参与聚合
    const yaoProfile = this._aggregateYaoProfile(hourBeads, 2, perCharacter);
    const beadManifest = this._aggregateBeadManifest(hourBeads);

    // === 千目凝珠 Phase 3（TD-P3P1，2026-08-10 雷定音）：perCharacter → subjectiveVersions 合并 ===
    // 合并权 = consolidationEngine._consolidateToDay（唯一合并方，边界 R1）——SubjectiveSensingService
    // 保持 hour 珠单写者不参与合并。映射表（契约 R3）：perspective→viewpoint、dominantEmotion→emotion、
    // hexagramShift 保留、新增 memoryTriggered/moodDelta（凝练视角暂无来源，空数组/空串）。
    // perCharacter 保留写（读兼容存量），新数据双写。
    const subjectiveVersions = {};
    for (const [charId, v] of Object.entries(perCharacter || {})) {
      subjectiveVersions[charId] = {
        viewpoint: v.perspective || '',
        emotion: v.dominantEmotion || '',
        memoryTriggered: [],
        hexagramShift: v.hexagramShift || '',
        moodDelta: ''
      };
    }
    return {
      layer: 2,  // 修正：日是 L2
      layerType: 'day',
      summary,
      perCharacter: Object.keys(perCharacter).length ? perCharacter : undefined,
      subjectiveVersions: Object.keys(subjectiveVersions).length ? subjectiveVersions : undefined,
      narrativeDensity: 'skeleton',
      spacetime: {
        year: first.spacetime.year,
        month: first.spacetime.month,
        day: first.spacetime.day,
        hour: null,
        hourName: null,
        sceneId: null,
        calendarName: first.spacetime.calendarName
      },
      eventType: 'consolidated',
      condensed: true,
      condensedFrom: hourBeads.map(b => b.entryId),
      source: finalized.source,
      metadata: this._condenseMetadata(finalized),
      schemaVersion: 2,
      auraField: embeddingVector ? {
        embedding: {
          vector: embeddingVector,
          model: EMBEDDING_MODEL,
          generatedAt: new Date()
        },
        auraSignature: this._aggregateAuraSignature(hourBeads),
        resonanceField: {
          resonanceNodes: this._collectResonanceNodes(hourBeads),
          interferencePattern: summary.substring(0, 50),
          fieldStrength: this._calculateAverageFieldStrength(hourBeads)
        }
      } : undefined,
      yaoProfile: yaoProfile || undefined,
      beadManifest: beadManifest || undefined
    };
  },
  /**
   * L2 → L3（日 → 月）
   */
  async _consolidateToMonth(dayBeads, userId = null) {
    if (dayBeads.length === 0) return null;

    const first = dayBeads[0];
    const prompt = modelProvider.buildMonthCondensePrompt(dayBeads.map(b => b.summary));
    
    if (!prompt) {
      Logger.warn('[ConsolidationEngine] 月凝练：无有效内容，生成兜底摘要');
      const fallback = dayBeads.map(b => b.summary || '无摘要').filter(s => s.trim()).join('；') || '暂无月度摘要';
      const yaoProfile = this._aggregateYaoProfile(dayBeads, 3);
      const beadManifest = this._aggregateBeadManifest(dayBeads);
      return {
        layer: 3,
        layerType: 'month',
        summary: fallback,
        narrativeDensity: 'skeleton',
        spacetime: {
          year: first.spacetime.year,
          month: first.spacetime.month,
          day: null,
          hour: null,
          hourName: null,
          sceneId: null,
          calendarName: first.spacetime.calendarName
        },
        eventType: 'consolidated',
        condensed: true,
        condensedFrom: dayBeads.map(b => b.entryId),
        source: 'fallback',
        schemaVersion: 2,
        yaoProfile: yaoProfile || undefined,
        beadManifest: beadManifest || undefined
      };
    }

    // Phase 4: 通过 userId 获取 AI 配置
    let aiConfig = null;
    if (userId) {
      try {
        const AIConfigResolver = require('../../utils/aiConfigResolver');
        aiConfig = await AIConfigResolver.getUserAISettings(userId);
      } catch (e) {
        Logger.warn('[Consolidation] 获取 AI 配置失败，使用默认:', e.message);
      }
    }
    // DEBT-15：condenseEx 携带元信息；质量评价针对 AI 产物，真兜底不评分
    const condenseResult = await modelProvider.condenseEx(prompt, { aiConfig, maxTokens: 5000, timeout: 180000, chain: 'condense-month' });
    const finalized = this._finalizeCondense(condenseResult, dayBeads, '月');
    const summary = finalized.summary;

    // === Phase 3: 生成 Embedding 向量（Phase 4: 传入 userId）===
    let embeddingVector = null;
    try {
      embeddingVector = await EmbeddingUtil.getEmbedding(summary, null, userId);
    } catch (e) {
      Logger.warn('[Consolidation] 月凝练 Embedding 生成失败:', e.message);
    }

    // === 千目凝珠 Phase 4 分布式凝练（TD-P40P0，2026-08-13 雷定音）===
    // 月珠从统一凝练升级为分布式：共享 summary 保留（客观编年，世界的容器，场景通道用），
    // 逐角色凝练「她眼中的这个月」→ subjectiveVersions[charId]（角色通道，凝珠根本）。
    // 素材过滤（memoryFilter V0，雷定音②）：只凝她参与的日珠（subjectiveVersions key 集=参与者集）。
    // fail-open：单角色失败不阻塞其他角色，该角色视角缺席不影响共享 summary。
    const subjectiveVersions = await this._generateMonthSubjectiveVersions(dayBeads, summary, aiConfig);

    const yaoProfile = this._aggregateYaoProfile(dayBeads, 3);
    const beadManifest = this._aggregateBeadManifest(dayBeads);
    return {
      layer: 3,  // 修正：月是 L3
      layerType: 'month',
      summary,
      subjectiveVersions: Object.keys(subjectiveVersions).length ? subjectiveVersions : undefined,
      narrativeDensity: 'skeleton',
      spacetime: {
        year: first.spacetime.year,
        month: first.spacetime.month,
        day: null,
        hour: null,
        hourName: null,
        sceneId: null,
        calendarName: first.spacetime.calendarName
      },
      eventType: 'consolidated',
      condensed: true,
      condensedFrom: dayBeads.map(b => b.entryId),
      source: finalized.source,
      metadata: this._condenseMetadata(finalized),
      schemaVersion: 2,
      auraField: embeddingVector ? {
        embedding: {
          vector: embeddingVector,
          model: EMBEDDING_MODEL,
          generatedAt: new Date()
        },
        auraSignature: this._aggregateAuraSignature(dayBeads),
        resonanceField: {
          resonanceNodes: this._collectResonanceNodes(dayBeads),
          interferencePattern: summary.substring(0, 50),
          fieldStrength: this._calculateAverageFieldStrength(dayBeads)
        }
      } : undefined,
      yaoProfile: yaoProfile || undefined,
      beadManifest: beadManifest || undefined
    };
  },
  /**
   * L3 → L4（月 → 年）
   */
  async _consolidateToYear(monthBeads, userId = null) {
    if (monthBeads.length === 0) return null;

    const first = monthBeads[0];
    const prompt = modelProvider.buildYearCondensePrompt(monthBeads.map(b => b.summary));
    
    if (!prompt) {
      Logger.warn('[ConsolidationEngine] 年凝练：无有效内容，生成兜底摘要');
      const fallback = monthBeads.map(b => b.summary || '无摘要').filter(s => s.trim()).join('；') || '暂无年度摘要';
      const yaoProfile = this._aggregateYaoProfile(monthBeads, 4);
      const beadManifest = this._aggregateBeadManifest(monthBeads);
      return {
        layer: 4,
        layerType: 'year',
        summary: fallback,
        narrativeDensity: 'skeleton',
        spacetime: {
          year: first.spacetime.year,
          month: null,
          day: null,
          hour: null,
          hourName: null,
          sceneId: null,
          calendarName: first.spacetime.calendarName
        },
        eventType: 'consolidated',
        condensed: true,
        condensedFrom: monthBeads.map(b => b.entryId),
        source: 'fallback',
        schemaVersion: 2,
        yaoProfile: yaoProfile || undefined,
        beadManifest: beadManifest || undefined
      };
    }

    // Phase 4: 通过 userId 获取 AI 配置
    let aiConfig = null;
    if (userId) {
      try {
        const AIConfigResolver = require('../../utils/aiConfigResolver');
        aiConfig = await AIConfigResolver.getUserAISettings(userId);
      } catch (e) {
        Logger.warn('[Consolidation] 获取 AI 配置失败，使用默认:', e.message);
      }
    }
    // DEBT-15：condenseEx 携带元信息；质量评价针对 AI 产物，真兜底不评分
    const condenseResult = await modelProvider.condenseEx(prompt, { aiConfig, maxTokens: 5000, timeout: 180000, chain: 'condense-year' });
    const finalized = this._finalizeCondense(condenseResult, monthBeads, '年');
    const summary = finalized.summary;

    // === Phase 3: 生成 Embedding 向量（Phase 4: 传入 userId）===
    let embeddingVector = null;
    try {
      embeddingVector = await EmbeddingUtil.getEmbedding(summary, null, userId);
    } catch (e) {
      Logger.warn('[Consolidation] 年凝练 Embedding 生成失败:', e.message);
    }

    // === 千目凝珠 Phase 4 分布式凝练（TD-P40P1，2026-08-13 雷定音）===
    // 年珠从统一凝练升级为分布式（同 TD-P40P0 月珠模式，素材链月→年）：
    // 共享 summary 保留（客观编年，世界的容器）；逐角色凝练「她眼中的这一年」→
    // subjectiveVersions[charId]——28 号元册：年珠=「她是谁」的载体。
    // 素材=她参与的月珠的月视角序列（memoryFilter V0）；fail-open 单角色失败不阻塞。
    const subjectiveVersions = await this._generateYearSubjectiveVersions(monthBeads, summary, aiConfig);

    const yaoProfile = this._aggregateYaoProfile(monthBeads, 4);
    const beadManifest = this._aggregateBeadManifest(monthBeads);
    return {
      layer: 4,  // 修正：年是 L4
      layerType: 'year',
      summary,
      subjectiveVersions: Object.keys(subjectiveVersions).length ? subjectiveVersions : undefined,
      narrativeDensity: 'skeleton',
      spacetime: {
        year: first.spacetime.year,
        month: null,
        day: null,
        hour: null,
        hourName: null,
        sceneId: null,
        calendarName: first.spacetime.calendarName
      },
      eventType: 'consolidated',
      condensed: true,
      condensedFrom: monthBeads.map(b => b.entryId),
      source: finalized.source,
      metadata: this._condenseMetadata(finalized),
      schemaVersion: 2,
      auraField: embeddingVector ? {
        embedding: {
          vector: embeddingVector,
          model: EMBEDDING_MODEL,
          generatedAt: new Date()
        },
        auraSignature: this._aggregateAuraSignature(monthBeads),
        resonanceField: {
          resonanceNodes: this._collectResonanceNodes(monthBeads),
          interferencePattern: summary.substring(0, 50),
          fieldStrength: this._calculateAverageFieldStrength(monthBeads)
        }
      } : undefined,
      yaoProfile: yaoProfile || undefined,
      beadManifest: beadManifest || undefined
    };
  },
  /**
   * 场景凝练（Task-SCENE-01 新增）
   *
   * 与角色凝练的区别：
   * - 角色凝练：AI摘要 + Embedding + 爻象 → 抽象叙事
   * - 场景凝练：事件聚合 + 场域变化 → 空间氛围侧写
   *
   * @param {Array} beads - 源珠子数组
   * @param {Object} options - { targetLayer, targetLayerType, depth }
   * @param {String} userId - 用户ID（Phase 4: 供 Embedding 读取 AI 配置）
   * @returns {Object|null} 凝练后的珠子数据对象
   */
  async consolidateScene(beads, options, userId = null) {
    const { targetLayer, targetLayerType, depth } = options;

    if (!beads || beads.length === 0) return null;

    // 过滤高光时刻和作者锁定
    const toCondense = beads.filter(bead => {
      if (bead.experienceMeta?.isCoreMoment) {
        Logger.debug(`[ConsolidationEngine] 场景凝练跳过高光时刻: ${bead.summary}`);
        return false;
      }
      if (bead.authorLocked) {
        Logger.debug(`[ConsolidationEngine] 场景凝练跳过作者锁定珠子: ${bead.summary}`);
        return false;
      }
      // ★★G2.5-B1（P1 B1-6）：变爻态珠不可凝练。**A0 共享珠是 `ownerType='scene'`**，
      //   走本函数（`consolidate` 管不到场景面）⇒ 这一处必补，否则共享珠会被场景日任务压缩。
      if (bead.metadata && bead.metadata.consolidationBlocked === true) {
        Logger.debug(`[ConsolidationEngine] 场景凝练跳过变爻态珠: ${bead.entryId || bead.summary}`);
        return false;
      }
      return true;
    });

    if (toCondense.length === 0) {
      Logger.info('[ConsolidationEngine] 场景凝练：无珠子可凝练');
      return null;
    }

    // 全空珠检查：无有效内容时直接返回 null
    const hasContent = toCondense.some(b => (b.summary || b.flesh || '').trim().length > 0);
    if (!hasContent) {
      Logger.info('[ConsolidationEngine] 场景凝练：无有效内容');
      return null;
    }

    // 单珠退化摘要：避免为稀疏场景调用 AI
    if (toCondense.length === 1) {
      const b = toCondense[0];
      const baseFallback = b.summary || b.flesh || '暂无场景摘要';
      // ★D-2 A（2026-12-17 · P3 M1-R）：单珠分支绕过 buildSceneCondensePrompt；
      //   闭珠结果沿用同一格式拼入退化摘要，避免单珠场景消费断裂；无键时逐字不变。
      const closeOutcomeLines = (b.ownerType === 'scene' && b.eventType === 'dialogue')
        ? (typeof modelProvider.buildDialogueCloseOutcomeLines === 'function'
          ? modelProvider.buildDialogueCloseOutcomeLines(b.metadata) : [])
        : [];
      const fallback = closeOutcomeLines.length
        ? `${baseFallback}\n${closeOutcomeLines.join('\n')}`
        : baseFallback;
      const yaoProfile = this._aggregateYaoProfile(toCondense, targetLayer);
      const beadManifest = this._aggregateBeadManifest(toCondense);
      // ★E-1甲（TD-20260929-SCENEAURA §二 甲案·2026-09-30 EXACT1A 批）：**退化支同样生成向量**。
      //   嵌入文本取 `fallback`——它是主支 `summary`（`finalized.summary`·`:609`）在**本支的同位物**：
      //   两者都是 `[${targetLayerType}凝练] ` **前缀之前的那一段内容**（§二「与主支同形」的字面落法）。
      //   ★成功 ⇒ 写 `auraField`（与主支 `:636-648` **同形**：`embedding` + `auraSignature` + `resonanceField`）；
      //   ★失败 ⇒ **保持现状**（不写 `auraField`·**不抛穿**·只告警）——照 §二 甲案「失败 ⇒ 保持现状（不写）」。
      let embeddingVector = null;
      try {
        embeddingVector = await EmbeddingUtil.getEmbedding(fallback, null, userId);
      } catch (e) {
        Logger.warn('[Consolidation] 场景凝练退化支 Embedding 生成失败（不写 auraField）:', e.message);
      }
      // ★E-1丁改写（TD-20260929-SCENEAURA §二·2026-09-29 T0 批 → 甲 2026-09-30 同批改）：本支**不再
      //   "必然无向量"**——甲后"有没有向量"取决于上面那次 Embedding 是否成功；★本行仍只告警·
      //   **不改本支任何其它返回值**。★旧句逐字留痕（④-22·丁案原文）：
      //   「Logger.warn('[ConsolidationEngine] 场景凝练退化支（单珠）⇒ 本珠无向量');」
      //   ——甲一落地该句即假（本支现在**会**调 `getEmbedding`），故如实改写（⑱）。
      Logger.warn('[ConsolidationEngine] 场景凝练退化支（单珠）⇒ 摘要未经 AI·向量仅当 Embedding 成功时写入');
      return {
        layer: targetLayer,
        layerType: targetLayerType,
        summary: `[${targetLayerType}凝练] ${fallback}`,
        narrativeDensity: 'skeleton',
        spacetime: this._deriveSpacetimeFromBeads(toCondense),
        eventType: 'consolidated',
        condensed: true,
        condensedFrom: toCondense.map(b => b.entryId),
        source: 'fallback',
        schemaVersion: 2,
        auraField: embeddingVector ? {
          embedding: {
            vector: embeddingVector,
            model: EMBEDDING_MODEL,
            generatedAt: new Date()
          },
          auraSignature: this._aggregateAuraSignature(toCondense),
          resonanceField: {
            resonanceNodes: this._collectResonanceNodes(toCondense),
            interferencePattern: fallback.substring(0, 50),
            fieldStrength: this._calculateAverageFieldStrength(toCondense)
          }
        } : undefined,
        yaoProfile: yaoProfile || undefined,
        beadManifest: beadManifest || undefined,
        metadata: {
          condensationType: 'spatial',
          depth,
          sourceCount: toCondense.length,
          degenerated: true
        }
      };
    }

    const first = toCondense[0];

    // 构建场景凝练 prompt
    const prompt = modelProvider.buildSceneCondensePrompt(toCondense, { targetLayerType, depth });

    if (!prompt) {
      Logger.warn('[ConsolidationEngine] 场景凝练：无有效内容，生成兜底摘要');
      const fallback = toCondense.map(b => b.summary || b.flesh || '').filter(s => s.trim()).join('；') || '暂无场景摘要';
      const yaoProfile = this._aggregateYaoProfile(toCondense, targetLayer);
      const beadManifest = this._aggregateBeadManifest(toCondense);
      // ★AURAGAP-P2（TD-20261005-AURAGAP-P2 · 2026-10-05 负责人裁「嗯，先按乙走」）：
      //   **无 prompt 兜底支同样生成向量** ⇒ 本函数**三支同形产 `auraField`**（乙案 = 补漏，非改设计）。
      //   依据（逐条 · 判例 ④-41「同族只到位三处」的收口）：
      //   ① 本支的 `fallback`（上一行）与退化支 `:528` 的 `fallback` **是同一种东西**（同一段源珠文本 join）
      //      ⇒ `E-1甲` 那句「**退化支同样生成向量**」的「同位物」论证**字面覆盖本支**
      //      （`docs/运志/INV-20261005-AURALAYER-P1_场景象层产向锁位.md` §2.3 依据 2）；
      //   ② 嵌入文本取 `fallback`（**不是**带 `[${targetLayerType}凝练] ` 前缀的 `summary`）——
      //      与退化支 `:538` 的同一口径（「`fallback` 是主支 `summary` 在本支的同位物」）；
      //   ③ 成功 ⇒ 写 `auraField`（与退化支 `:559-571` / 主支 `:662-674` **同形**：`embedding` +
      //      `auraSignature` + `resonanceField`）；失败 ⇒ **保持本支原状**（不写 `auraField`·**不抛穿**·只告警）。
      //   ★**承重行（⑤-19）**：`EmbeddingUtil.getEmbedding(fallback, null, userId)`（本支唯一取向量处）·
      //     `auraField: embeddingVector ?` 三元（本支唯一写向量处）。
      //   ★**本行以下到 `metadata` 之间的既有返回体一行未改**（纯插入 · 判例 ④-22）。
      //   ★**未动**：阈值 0.6 · 三道门 · 另两支 · 日 `:147-174`/月 `:276-303`/年 `:384-411` 三处同族
      //     `!prompt` 支（本轮**只补这一支** —— 承 P1 §七 候裁①「是否让所有 fallback 支都产向量」这条
      //     通例**尚未裁**，故**不许顺手一并补**）。
      let embeddingVector = null;
      try {
        embeddingVector = await EmbeddingUtil.getEmbedding(fallback, null, userId);
      } catch (e) {
        Logger.warn('[Consolidation] 场景凝练无 prompt 兜底支 Embedding 生成失败（不写 auraField）:', e.message);
      }
      return {
        layer: targetLayer,
        layerType: targetLayerType,
        summary: `[${targetLayerType}凝练] ${fallback}`,
        narrativeDensity: 'skeleton',
        spacetime: this._deriveSpacetimeFromBeads(toCondense),
        eventType: 'consolidated',
        condensed: true,
        condensedFrom: toCondense.map(b => b.entryId),
        source: 'fallback',
        schemaVersion: 2,
        auraField: embeddingVector ? {
          embedding: {
            vector: embeddingVector,
            model: EMBEDDING_MODEL,
            generatedAt: new Date()
          },
          auraSignature: this._aggregateAuraSignature(toCondense),
          resonanceField: {
            resonanceNodes: this._collectResonanceNodes(toCondense),
            interferencePattern: fallback.substring(0, 50),
            fieldStrength: this._calculateAverageFieldStrength(toCondense)
          }
        } : undefined,
        yaoProfile: yaoProfile || undefined,
        beadManifest: beadManifest || undefined,
        metadata: {
          condensationType: 'spatial',
          depth,
          sourceCount: toCondense.length
        }
      };
    }

    // Phase 4: 通过 userId 获取 AI 配置
    let aiConfig = null;
    if (userId) {
      try {
        const AIConfigResolver = require('../../utils/aiConfigResolver');
        aiConfig = await AIConfigResolver.getUserAISettings(userId);
      } catch (e) {
        Logger.warn('[Consolidation] 获取 AI 配置失败，使用默认:', e.message);
      }
    }

    // DEBT-15：condenseEx 携带元信息；质量评价针对 AI 产物，真兜底不评分
    // ★TD-AITRUNC-P2（2026-09-23 · INV-20260923-AITRUNC §四 表「场景凝练」行 / §五 修法6）：
    //   此前**未传 maxTokens** ⇒ 落 `services/modelProvider.js:64` 的兜底 `maxTokens ?? 512`
    //   ⇒ 场景凝练只有 512 预算（实测「AI 生成截断」同族：日凝练 2026-08-25 已因默认 512
    //   出过“轩辕霓裳月珠 summary 33 字符”的病，见本文件 :187-189）。
    //   ★补齐为 5000/180000，与日/月/年三处（本文件 :189 / :314 / :422）**同档**——
    //   为什么不另设一个数：**同一档任务用同一个数**，四处不同才是"找不到原因"的温床（雷的原则）。
    //   ★改上限：改这四处（同一档）；若将来要按层分档，须先在此写下"为什么这一层不同"。
    const condenseResult = await modelProvider.condenseEx(prompt, { aiConfig, maxTokens: 5000, timeout: 180000, chain: 'condense-scene' });
    const finalized = this._finalizeCondense(condenseResult, toCondense, `场景${targetLayerType}`);
    let summary = finalized.summary;

    // === Phase 3: 生成 Embedding 向量（Phase 4: 传入 userId）===
    let embeddingVector = null;
    try {
      embeddingVector = await EmbeddingUtil.getEmbedding(summary, null, userId);
    } catch (e) {
      Logger.warn('[Consolidation] 场景凝练 Embedding 生成失败:', e.message);
    }

    const yaoProfile = this._aggregateYaoProfile(toCondense, targetLayer);
    const beadManifest = this._aggregateBeadManifest(toCondense);

    // 场域变化检测
    const auraChanges = this._detectAuraChanges(toCondense);

    return {
      layer: targetLayer,
      layerType: targetLayerType,
      summary: `[${targetLayerType}凝练] ${summary}`,
      narrativeDensity: 'skeleton',
      spacetime: this._deriveSpacetimeFromBeads(toCondense),
      eventType: 'consolidated',
      condensed: true,
      condensedFrom: toCondense.map(b => b.entryId),
      source: finalized.source,
      schemaVersion: 2,
      auraField: embeddingVector ? {
        embedding: {
          vector: embeddingVector,
          model: EMBEDDING_MODEL,
          generatedAt: new Date()
        },
        auraSignature: this._aggregateAuraSignature(toCondense),
        resonanceField: {
          resonanceNodes: this._collectResonanceNodes(toCondense),
          interferencePattern: summary.substring(0, 50),
          fieldStrength: this._calculateAverageFieldStrength(toCondense)
        }
      } : undefined,
      yaoProfile: yaoProfile || undefined,
      beadManifest: beadManifest || undefined,
      metadata: {
        condensationType: 'spatial',
        depth,
        sourceCount: toCondense.length,
        auraChanges,
        ...(this._condenseMetadata(finalized) || {})
      }
    };
  },
  /**
   * 从珠子数组推导 spacetime（取最新）
   * @private
   */

  __meta: { domain: 'A·珠子主链（辰→日/月/年）与场景凝练', source: 'consolidationEngine.js#80~700', baseline: '662c9f79（W1 后体检版·3373 行）', batch: 'S1（QIXI-B2 增 _consolidateStandard/_mergeMixedDayCondensation ⇒ 7 方法；TD-20261115-VOICE-DAYSEC 增 _condenseMessageBeads ⇒ 8 方法）', methods: 8 }
};
