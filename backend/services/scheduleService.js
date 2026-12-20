const Logger = require('../utils/logger');
const { CharacterSchedule, CalendarConfig } = require('../models');
const { normalizeGameTime } = require('../utils/timeNormalizer');
const SceneNameResolver = require('./sceneNameResolver');

/**
 * 角色日程查询服务
 * 实现优先级栈：创作者锁定 > 特殊日程（之卦） > ★当前本卦（变卦转正·T1） > 关系动态 > 基础日程（模板初值）
 * ★层序即本体论（`元册33`）：**作者锁**（人）最高；**之卦**（临时的用）压**本卦**（当下的体）；
 *   **本卦**压**关系动态**与**底稿**（她的新规律比情境牵引与模板初值更硬）。
 */
class ScheduleService {
  /**
   * ★读侧探针去重表（`变卦-到期未撤` 的降噪）—— 进程级内存·有界（见 `findCurrentHexagram` 内注）。
   * ★为什么放在类上而不是模块级 Map：便于测试与清理（`ScheduleService._expiredProbeSeen.clear()`）。
   */
  static _expiredProbeSeen = new Map();
  static _expiredProbeSeenCap = 200;

  /**
   * 查询角色在指定时间的日程
   * @param {Object} query - 查询参数
   * @returns {Object} ScheduleResult
   */
  static async querySchedule(query) {
    const { characterId, gameId, saveId, gameTime, playerContext, activeEvents, yaoChange } = query;
    const hour = gameTime?.hour ?? 0;
    const dateStr = `${gameTime?.year}-${gameTime?.month}-${gameTime?.day}`;
    // ★当前**游戏时辰键**（`年-月-日-辰`）—— 给 `scope='chen'` 判定用（见 findSpecialSchedule）
    const nowChenKey = gameTime
      ? `${gameTime.year}-${gameTime.month}-${gameTime.day}-${gameTime.hour}`
      : '';
    
    // ★★层合并（TD-20260920-SCHEDULE-LAYER-MERGE · 雷 2026-09-20 定音「我们先做层合并」）：
    //   原实现是**二选一**（先专属、后全局，取第一个非空）——
    //   而写侧（`scheduleWritebackService._findOrCreateSchedule`）会为带 `saveId` 的调用**新建专属档**，
    //   且新档 `baseSchedule: new Map()` **是空的** ⇒ 一旦任何回写建起专属档，
    //   **全局档（作者精配的 baseSchedule + creatorLocks）整条被屏蔽** ⇒ 角色退化为
    //   `getDefaultResult`（location:'' / activity:'行踪不明' / interactable:false）。
    //   ⇒ 现：**以全局档为底，存档专属档按字段覆盖**（合并规则见 `_loadMergedSchedule`）。
    //   ★只读合并·**不落库** ⇒ 回退 = revert 本文件（无数据迁移）。
    const schedule = await this._loadMergedSchedule({ characterId, gameId, saveId });
    if (!schedule) {
      return this.getDefaultResult(characterId, hour);
    }
    
    // 1. 创作者锁定（最高优先级）
    const lock = this.findCreatorLock(schedule.creatorLocks, dateStr, hour);
    if (lock) {
      return {
        characterId,
        currentHour: hour,
        location: lock.location || '',
        activity: lock.activity || '被锁定',
        interactable: false,
        dialogueContext: lock.reason || '此角色当前被创作者锁定',
        source: 'creator_lock',
        overrideReason: lock.reason
      };
    }
    
    // 2. 特殊日程（事件覆盖 ∨ ★爻变覆盖）
    //   ★MASTER-20260920-DECISION P1：`yaoChange` = 「这次变」（`{ beadId, changedYao }`，
    //     由调用方从存档级 `yaoHistory` 取）⇒ 让 `condition.yaoChange` 生效（第二组守恒律的读侧）。
    //     ★与事件条件**并列**（各写各的条件键）；两者皆无 ⇒ 本层不触发（与改前等价）。
    const special = this.findSpecialSchedule(schedule.specialSchedules, activeEvents, hour, yaoChange, nowChenKey);
    if (special) {
      // ★★F-18（真机 9856 · 21:22 霓裳「话到了脚没动」的真病）：
      //   决断写的覆写条目**故意不带 location**（P4 规约：有 action ⇒ 位置归行动域·A-1/A-2），
      //   但它带着 `condition.yaoChange.beadId`（那颗传音珠）⇒ **同一颗珠再次触发决断时**，
      //   日程层命中这条覆写 ⇒ `location` 为空 ⇒ 读口「日程无位置」⇒ 路程未知 ⇒ 不猜 ⇒ 她这辰不动身。
      //   命中覆写、但覆写没写位置 ⇒ **回退到本辰底稿位置**（覆写只改它写了的东西）。
      const overrideLoc = await this._resolveOverrideLocationNormalized({ gameId, characterId, schedule, hour, overrideLocation: special.location });
      let loc = overrideLoc;
      let fellBackToBase = false;
      if (!loc) {
        const baseCell = (schedule.baseSchedule || {})[String(hour)] || (schedule.baseSchedule || {})[hour];
        const baseLoc = baseCell && baseCell.location ? String(baseCell.location) : '';
        if (baseLoc) { loc = baseLoc; fellBackToBase = true; }
      }
      if (fellBackToBase) {
        try {
          require('../utils/probeLogger').probe('日程-覆写缺位置',
            `角色=${characterId} 辰=${hour} 覆写=${special.name || '-'} 处置=回退底稿 场景=${loc}`);
        } catch (_) { /* 埋点静默 */ }
      }
      return {
        characterId,
        currentHour: hour,
        ...special,
        location: loc,
        source: fellBackToBase ? 'special+base' : 'special',
        overrideReason: special.name
      };
    }

    // ★★3. 当前本卦（`TD-20260924-T1` 变卦层 · 乙案 · 雷 2026-09-24「可以按乙方案执行」）
    //   是什么：**变卦转正后的"她的规律"**（`元册33 §3.2`「之卦转正，成为新的本卦」）。
    //   ★★三条要点（每一条都是本批的立法决定，改动须回到施工令）：
    //     ① **无条件生效**：**不看** `yaoChange`/`activeEvents`。这是它与"之卦"（`specialSchedules`）的
    //        本体论差别 —— 之卦靠"某一次变/某一个事件"活着，本卦只靠"它此刻在效"活着。
    //        （暗卫实证反例：`scope='permanent'` 走 ② 那条路时，**下一次爻变一来就失效** ⇒ 屏幕仍显示底稿。）
    //     ② **层位在之卦之下、关系动态与底稿之上**（用压体、体压底）：短期之卦可以盖住本卦，反之不行。
    //     ③ **回归闸 = 读侧防御性过滤**（`findCurrentHexagram` 内·只报不写）。
    //        ★为什么读口不许自己撤层：`scheduleService` 是**纯读口**，在它里写库 = 新的读侧副作用。
    //          真正的撤层在写口 `decisionScheduleWriter.regressCurrentHexagram`（带归档留账）。
    //   ★★**候选表**（P3 反核 M1）：`_loadMergedSchedule` 两档并存时给**保序候选表**；单档时它返回原 doc
    //     （只有 `currentHexagram` 单档）⇒ 这里两形都认（`?? currentHexagram` 兜底），由被调方归一化。
    const hex = this.findCurrentHexagram(
      schedule.hexagramCandidates ?? schedule.currentHexagram,
      hour, { gameTime, nowChenKey }
    );
    if (hex) {
      return {
        characterId,
        currentHour: hour,
        ...hex,
        location: await this._resolveOverrideLocationNormalized({ gameId, characterId, schedule, hour, overrideLocation: hex.location }),
        source: 'current_hexagram',
        overrideReason: hex.name
      };
    }
    
    // 4. 关系动态覆盖
    const relationship = this.findRelationshipModifier(
      schedule.relationshipModifiers,
      playerContext,
      hour
    );
    if (relationship) {
      return {
        characterId,
        currentHour: hour,
        ...relationship,
        source: 'relationship'
      };
    }
    
    // 5. 基础日程（默认 fallback）
    const base = this._getMapValue(schedule.baseSchedule, String(hour));
    if (base) {
      return {
        characterId,
        currentHour: hour,
        location: base.location || '',
        activity: base.activity || '',
        interactable: base.interactable !== undefined ? base.interactable : true,
        dialogueContext: base.dialogueContext || '',
        source: 'base'
      };
    }
    
    // 无配置时的默认值
    return this.getDefaultResult(characterId, hour);
  }
  
  /**
   * 查询角色在「下一辰」的日程意向（P2-CB 意向衔接）。
   * 不推进存档，只按历法配置把 gameTime 推进 1 个时辰后查 schedule。
   * @param {Object} params - { characterId, gameId, saveId, gameTime, playerContext, activeEvents }
   * @returns {Object|null} { sceneId, action, targetCharacterId, summary, source } 或 null
   */
  static async queryNextHourSchedule(params) {
    const { characterId, gameId, saveId, gameTime, playerContext = null, activeEvents = [], yaoChange = null } = params;
    if (!characterId || !gameId || !saveId || !gameTime) return null;

    const nextGameTime = await this._advanceGameTimeByOneHour(gameTime);
    const schedule = await this.querySchedule({
      characterId,
      gameId,
      saveId,
      gameTime: nextGameTime,
      playerContext,
      activeEvents,
      yaoChange
    });

    if (!schedule) return null;

    // P2-CB：summary 是 prompt/凝练用的自然语言去向，sceneId/action 供后续逻辑使用
    // GW-013 工序4/消费暗卫：summary 用展示名（拼音 sceneId 永不进凝练 Prompt）
    const sceneId = schedule.location || null;
    const action = schedule.activity || null;
    const sceneDisplayName = sceneId ? await SceneNameResolver.resolve(gameId, sceneId) : '';
    const summary = `${action || '行动'}${sceneDisplayName ? '·' + sceneDisplayName : ''}`;

    return {
      sceneId,
      action,
      targetCharacterId: null, // 日程表当前不表达「去找谁」，留接口
      summary,
      source: schedule.source || 'schedule'
    };
  }

  /**
   * 把 gameTime 按历法推进 1 个时辰（只读计算，不修改原对象）。
   * @param {Object} gameTime
   * @returns {Object} 新的 gameTime
   */
  static async _advanceGameTimeByOneHour(gameTime) {
    const gt = normalizeGameTime(gameTime);
    // I2b-OLDBUG3-F4：未知辰 null 不进入 `null += 1` 的隐式 1；仅此派生推进显式从子初 0 起算。
    if (gt.hour === null) gt.hour = 0;

    let calendar = null;
    try {
      calendar = await CalendarConfig.findOne({}).lean();
    } catch (e) {
      Logger.warn('[ScheduleService] 读取历法配置失败，使用默认:', e.message);
    }

    const hoursPerDay = calendar?.timeUnits?.hour?.hoursPerDay || 12;
    const daysPerMonth = calendar?.timeUnits?.month?.daysPerMonth || 30;
    const monthsPerYear = calendar?.timeUnits?.month?.months?.length || 12;

    gt.hour += 1;
    if (gt.hour >= hoursPerDay) {
      gt.hour = 0;
      gt.day += 1;
    }
    if (gt.day > daysPerMonth) {
      gt.day = 1;
      gt.month += 1;
    }
    if (gt.month > monthsPerYear) {
      gt.month = 1;
      gt.year += 1;
    }

    return gt;
  }

  /**
   * 批量查询多个角色在指定时间的日程
   * ★注（P1）：本方法**暂未**透出 `yaoChange`（位置参数已 6 个·再加会伤可读性）；
   *   今天生产无调用方（`grep` 仅本文件内定义）⇒ 不影响爻变条件。
   *   若将来有调用方需要爻变条件，**改为对象参数**再透传（并同批改会典·判例 ⑥-11）。
   */
  static async querySchedules(characterIds, gameId, saveId, gameTime, playerContext, activeEvents) {
    const results = [];
    for (const characterId of characterIds) {
      const result = await this.querySchedule({
        characterId,
        gameId,
        saveId,
        gameTime,
        playerContext,
        activeEvents
      });
      results.push(result);
    }
    return results;
  }
  
  /**
   * ★取「层合并后」的创作者锁（MASTER-20260920-DECISION P2 用）
   *   ★为什么必须合并：作者锁可能配在**全局档**上，而写入落在**档级档** ⇒
   *   若裸查档级档，就会**看不见全局锁 ⇒ 越权**（越权律）。
   * @returns {Promise<Array>} 并集后的 locks
   */
  static async loadCreatorLocks({ characterId, gameId, saveId }) {
    const merged = await this._loadMergedSchedule({ characterId, gameId, saveId });
    const locks = merged?.creatorLocks;
    return Array.isArray(locks) ? locks : [];
  }

  /**
   * 兼容 Object、Map 和 MongooseMap 的取值工具
   */
  static _getMapValue(obj, key) {
    if (!obj) return undefined;
    if (typeof obj.get === 'function') return obj.get(key);
    if (obj instanceof Map) return obj.get(key);
    return obj[key];
  }

  // ══════════════════════════════════════════════════════════════════════════
  //  ★★层合并（TD-20260920-SCHEDULE-LAYER-MERGE · 雷 2026-09-20 定音）
  //    语义：**以全局档（saveId:null）为底，存档专属档（saveId）按字段覆盖**。
  //    ★只读·不落库；两档都不存在 ⇒ 返回 null（调用方走 getDefaultResult）。
  // ══════════════════════════════════════════════════════════════════════════

  /**
   * 取 Map / MongooseMap / 普通对象的 entry 列表
   */
  static _entriesOf(obj) {
    if (!obj) return [];
    if (typeof obj.entries === 'function') return Array.from(obj.entries());
    return Object.entries(obj);
  }

  /** 子文档/文档 ⇒ 普通对象（避免 spread 把 mongoose 内部字段带进来） */
  static _plain(v) {
    if (v && typeof v.toObject === 'function') return v.toObject();
    return v;
  }

  /**
   * 逐「时辰 key」合并两个 Map（**scoped 覆盖 global · 缺 key 回落 global**）；
   * 同一 key 两侧都有且都是对象 ⇒ **字段级浅合并**（缺字段回落全局）。
   * ★ `relationshipModifiers` 的 value 里还有一层 `modifier` Map ⇒ 该层也做逐 key 合并。
   */
  static _mergeMap(globalMap, scopedMap) {
    const out = {};
    for (const [k, v] of this._entriesOf(globalMap)) out[k] = this._plain(v);
    for (const [k, v] of this._entriesOf(scopedMap)) {
      const g = out[k];
      const sv = this._plain(v);
      const bothObj = g && sv && typeof g === 'object' && typeof sv === 'object' && !Array.isArray(sv);
      if (!bothObj) { out[k] = sv; continue; }
      const merged = { ...g, ...sv };
      if (g.modifier && sv.modifier) merged.modifier = this._mergeMap(g.modifier, sv.modifier);
      out[k] = merged;
    }
    return out;
  }

  /**
   * `specialSchedules` 合并：**按 `scheduleId` 并集**（同 id ⇒ 专属优先）。
   * ★无 `scheduleId` 的条目**一律保留**（不参与去重·宁可多不可丢）。
   */
  static _unionSpecial(globalArr, scopedArr) {
    const g = Array.isArray(globalArr) ? globalArr : [];
    const s = Array.isArray(scopedArr) ? scopedArr : [];
    const scopedIds = new Set(s.map((x) => x?.scheduleId).filter(Boolean));
    return [
      ...g.filter((x) => !x?.scheduleId || !scopedIds.has(x.scheduleId)).map((x) => this._plain(x)),
      ...s.map((x) => this._plain(x))
    ];
  }

  /**
   * `creatorLocks` 合并：★**并集**（**作者锁不可被档级覆盖** —— 它是最高优先级层，
   * 专属档不得"消锁"）。按 `date + hours` 去重。
   */
  static _unionLocks(globalArr, scopedArr) {
    const out = [];
    const seen = new Set();
    for (const l of [...(Array.isArray(globalArr) ? globalArr : []), ...(Array.isArray(scopedArr) ? scopedArr : [])]) {
      const p = this._plain(l) || {};
      const key = `${p.date}|${(p.hours || []).join(',')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
    return out;
  }

  /**
   * ★加载「层合并」后的日程（唯一读口）
   * @param {Object} p - { characterId, gameId, saveId }
   * @returns {Promise<Object|null>} 合并后的内存对象（**不落库**）
   */
  static async _loadMergedSchedule({ characterId, gameId, saveId }) {
    if (!characterId || !gameId) return null;
    const [scoped, global] = await Promise.all([
      saveId ? CharacterSchedule.findOne({ characterId, gameId, saveId }).lean() : Promise.resolve(null),
      CharacterSchedule.findOne({ characterId, gameId, saveId: null }).lean()
    ]);
    if (!scoped) return global;
    if (!global) {
      // ★★F-18 诊断针（2026-11-24 21:3x）：真机上出现过"位置读成空"，而直接复跑又正常。
      //   若**全局档查不到**（gameId 不符 / gameId 缺失），就只能用档内档——而档内 `baseSchedule` 是空的
      //   （真库实测：档内 base 0 键，全局 12 键）⇒ 位置必然为空。此针在"只剩档内档"时立刻显形。
      try {
        require('../utils/probeLogger').probe('日程-合并',
          `★只剩档内档（缺全局底稿）角色=${characterId} gameId=${gameId || '-'} 档内base=${Object.keys(scoped.baseSchedule || {}).length}键 ⇒ 位置可能为空`);
      } catch (_) { /* 埋点静默 */ }
      return scoped;
    }
    return {
      baseSchedule: this._mergeMap(global.baseSchedule, scoped.baseSchedule),
      specialSchedules: this._unionSpecial(global.specialSchedules, scoped.specialSchedules),
      creatorLocks: this._unionLocks(global.creatorLocks, scoped.creatorLocks),
      // ★★T1 变卦层（乙案）：**当前本卦** —— 合并口径 = **存档档优先·整档覆盖**
      //   （★不是 `_mergeMap` 那种逐辰字段合并：本卦是"她此刻是什么人"这件**原子事实**，
      //    把两档的覆写表缝在一起会造出一个**谁也不曾是的**人）。
      //   ⇒ ★★**这一行是必须的**：本函数是**白名单合并**（早先只返回 4 个键），
      //     漏了新字段 ⇒ "全局档 + 存档档并存"时当前本卦被**静默丢弃**（单档时才恰好返回原 doc）
      //     ⇒ 立锚 `T1-g` 钉住它（暗卫 §1 正是拿这一行否掉了"新字段"案；本批把它补上并加锚）。
      // ★★**候选表**（2026-09-24 · P3 反核 M1 修正）：**不许在这里二选一**。
      //   ── 原写法 `scoped.currentHexagram || global.currentHexagram` 有一个洞（反核实测）：
      //      若**存档档那条已到期**（回归闸命中）而**全局档也有一条**，读侧会**直接落到底稿**，
      //      **永远看不到全局档那条** ⇒ 层合并在"回归之后"这一格上是瞎的。
      //   ── 故改成**保序候选表**（存档档优先·全局档兜底），由 `findCurrentHexagram` **逐个试到第一个仍生效的**。
      //   ★注意：**单档存在时本函数返回原 doc**（不走这里）⇒ 调用方必须两种形状都认
      //     （`querySchedule` 用 `hexagramCandidates ?? currentHexagram` 兜底·`findCurrentHexagram` 内归一化）。
      hexagramCandidates: [scoped.currentHexagram, global.currentHexagram].filter(Boolean),
      // 变卦史：**按 scheduleId 并集**（归档账不许因合并而丢 —— 宁可多不可丢）
      hexagramHistory: this._unionSpecial(global.hexagramHistory, scoped.hexagramHistory),
      relationshipModifiers: this._mergeMap(global.relationshipModifiers, scoped.relationshipModifiers)
    };
  }
  
  /**
   * 查找创作者锁定
   */
  static findCreatorLock(creatorLocks, dateStr, hour) {
    if (!creatorLocks || !Array.isArray(creatorLocks)) return null;
    
    for (const lock of creatorLocks) {
      if (lock.date === dateStr && lock.hours?.includes(hour)) {
        return lock;
      }
    }
    return null;
  }
  
  /**
   * 查找特殊日程
   * ★MASTER-20260920-DECISION P1：条件由「**只认事件**」扩为「**事件 ∨ 爻变**」——
   *   · `condition.mainEventId`（+ `phase`）：既有事件条件（**行为逐字不变**）；
   *   · `condition.yaoChange`：★新增爻变条件（`{ triggerBeadId?, changedYao?, any? }`）——
   *     由入参 `yaoChange`（这次变）匹配。★无变（`yaoChange` 空）⇒ 爻变条件**一律不命中**（无变不许出行）。
   * @param {Array} specialSchedules
   * @param {Array<String>} activeEvents
   * @param {Number} hour
   * @param {Object|null} [yaoChange] - 这次变 `{ triggerBeadId, changedYao }`（可选）
   * @returns {Object|null} { location, activity, interactable, dialogueContext, name, matchedBy }
   */
  static findSpecialSchedule(specialSchedules, activeEvents, hour, yaoChange = null, nowChenKey = '') {
    if (!specialSchedules || !Array.isArray(specialSchedules)) return null;

    const hasEvents = Array.isArray(activeEvents) && activeEvents.length > 0;
    const yaoBead = yaoChange ? String(yaoChange.beadId || yaoChange.triggerBeadId || '') : '';
    const hasYao = !!(yaoBead || (Array.isArray(yaoChange?.changedYao) && yaoChange.changedYao.length));
    // ★两者皆无 ⇒ 不进入本层（与改前"空 activeEvents 必不命中"等价·回归底线）
    if (!hasEvents && !hasYao) return null;

    // 按优先级排序（高优先级在前）
    const sorted = [...specialSchedules].sort((a, b) => (b.priority || 0) - (a.priority || 0));

    for (const schedule of sorted) {
      // ★★S7B R1（`TD-20261124-NPCTRAVEL-S7B`）：**撤回过的覆写条目 ⇒ 不再生效**
      //   （写侧 `scheduleWritebackService.revokeDecisionOverride` 只给该条写 `revokedAtChen`；
      //     ★条目仍在数组里 —— 不许删：`decisionAutoWire` 靠它的 `scheduleId` 判"同珠已落档"）
      if (schedule.revokedAtChen !== undefined && schedule.revokedAtChen !== null) continue;
      const condition = schedule.condition;
      if (!condition) continue;

      const mainEventId = condition.mainEventId;
      const phase = condition.phase;
      const yaoCond = condition.yaoChange;
      // ★既无事件条件也无爻变条件 ⇒ 跳过（原为 `if (!mainEventId) continue;`）
      if (!mainEventId && !yaoCond) continue;

      // ── 事件条件（逐字保留原语义）────────────────────────────────────
      let eventMatch = false;
      let phaseMatch = false;
      if (mainEventId) {
        eventMatch = hasEvents && activeEvents.includes(mainEventId);
        // 阶段匹配：
        // 1. 未指定 phase 时，只要事件 ID 精确匹配即可
        // 2. 指定 phase 时，要求 activeEvents 中存在 "{mainEventId}/{phase}" 或 "{mainEventId}:{phase}"
        if (!phase) {
          phaseMatch = eventMatch;
        } else {
          const phaseKeySlash = `${mainEventId}/${phase}`;
          const phaseKeyColon = `${mainEventId}:${phase}`;
          phaseMatch = hasEvents && activeEvents.some(e => e === phaseKeySlash || e === phaseKeyColon);
        }
      }

      // ── ★爻变条件（新增·P1）─────────────────────────────────────────
      //   ★来路锚字段名以**真库口径**为准：`beadId`（`triggerBeadId` 旧名兜底·②-3 一处概念一个名）
      let yaoMatch = false;
      if (yaoCond && hasYao) {
        const condBead = String(yaoCond.beadId || yaoCond.triggerBeadId || '');
        const nowBead = String(yaoChange.beadId || yaoChange.triggerBeadId || '');
        if (condBead && nowBead && condBead === nowBead) {
          yaoMatch = true;                                          // ① 精确到珠（来路锚）
        } else if (yaoCond.any === true) {
          yaoMatch = true;                                          // ② 任意变即触发（粗条件·慎用）
        } else if (Array.isArray(yaoCond.changedYao) && yaoCond.changedYao.length
                   && Array.isArray(yaoChange.changedYao) && yaoChange.changedYao.length) {
          yaoMatch = yaoCond.changedYao.some(y => yaoChange.changedYao.map(Number).includes(Number(y)));  // ③ 爻位交集
        }
      }

      // ★★`scope` 最小语义（2026-09-21 补·**与读侧传参同批**·雷批「先补 P3b 剩下的一半」）：
      //   `scope='chen'` ⇒ **只在"变的那个辰"有效**（当前辰键 ≠ 决断记录的 `chenKey` ⇒ **不命中**）。
      //   ★不做这一步的后果：按"末条变永远匹配"⇒ `chen` 决断会**永久生效** ⇒ **违「不许永久的临时」**（元册 30 §六-③）。
      //   ★`event`/`permanent` ⇒ 不受此闸（更久的范围）。
      if (yaoMatch) {
        const oy = schedule.originYaoChange || {};
        const scope = oy.scope || 'chen';
        if (scope === 'chen' && oy.chenKey && nowChenKey && String(oy.chenKey) !== String(nowChenKey)) {
          yaoMatch = false;                                       // ★过期（不是"永久的临时"）
        }
      }

      if (eventMatch || phaseMatch || yaoMatch) {
        const override = this._getMapValue(schedule.override, String(hour));
        if (override) {
          return {
            location: override.location,
            activity: override.activity,
            interactable: override.interactable,
            dialogueContext: override.dialogueContext,
            name: schedule.name,
            // ★哪一路条件命中（供追溯/侦察：事件 or 爻变）—— 纯新增键，不影响既有消费者
            matchedBy: yaoMatch ? 'yaoChange' : 'event'
          };
        }
      }
    }
    return null;
  }
  
  /**
   * ★★"空 location = 不改位置"（雷 2026-09-21 定音）——**覆写层的共用回落**（收口为**一处实现**）。
   *
   *   决断可以**只改活动/心境、不动位置**（AI 首跑三条里就有一条 `location:""`）。
   *   ⇒ 语义：**该辰的位置回落底稿**（`baseSchedule` 同辰的 location），而**不是**把位置置空
   *     （置空会让她"没有位置" ⇒ 在场判定退化）。
   *   ★与写侧配对：`decisionScheduleWriter` 在 `location` 为空时**不写该键**。
   *   ★原实现**内联在 `specialSchedules` 那一支里**；T1 加"当前本卦"层时**同一语义会被写第二遍** ⇒
   *     上收为本方法（`会典85 形态①`：同一语义**一处实现**；两处实现未必出错，两处入参不一致必然出错）。
   */
  static _resolveOverrideLocation(schedule, hour, overrideLocation) {
    if (overrideLocation !== undefined && overrideLocation !== null && overrideLocation !== '') {
      return overrideLocation;
    }
    const baseAtHour = this._getMapValue(schedule?.baseSchedule, String(hour));
    return baseAtHour?.location || '';
  }

  /**
   * ★读侧：覆写位置归一为 `sceneId`（AI 落盘的是**展示名** ⇒ 与 `routes/scenes.js:754` 的 `=== sceneId` 对不上 ⇒ 舞台空）。
   * 空覆写 ⇒ 走 `_resolveOverrideLocation` 的底稿回落（作者值·不动）；归一不到 ⇒ 原样（`normalize` 内出声）。
   */
  static async _resolveOverrideLocationNormalized({ gameId, characterId, schedule, hour, overrideLocation }) {
    const resolved = this._resolveOverrideLocation(schedule, hour, overrideLocation);
    const isOverride = overrideLocation !== undefined && overrideLocation !== null && overrideLocation !== '';
    if (!isOverride || !resolved) return resolved;
    const Normalizer = require('../utils/sceneLocationNormalizer');
    const r = await Normalizer.normalize({ gameId, characterId, location: resolved, where: 'scheduleService.querySchedule' });
    return r.sceneId;
  }

  /**
   * ★★T1 回归判据（**唯一实现** · 2026-09-24 · T1-2）：当前本卦**是否已到回归条件**？
   *
   * ── 为什么必须抽成一个函数（`会典85 形态①`）────────────────────────────────────
   *   判据有**两个消费者**：①**读侧**（`findCurrentHexagram`：到期 ⇒ 本层不生效）
   *   ②★**写侧/日复核**（`currentHexagramRegressor`：到期 ⇒ 撤层并归档）。
   *   ★若各写一份 ⇒ 「两处实现未必出错，**两处入参不一致必然出错**」（本册 §4.2 的前身就是内联一份）。
   *
   * ── 条件（本批只认**读侧真能兑现**的两条 · `元册33 §四-③`「回归有衰减计时」）────────
   *   · `regression.maxGameDay`  = 今（游戏日轴）**≥** 该日 ⇒ 到日；
   *   · `regression.untilChenKey` = 今辰键**不早于**该辰（**含该辰**·四元组分段比·★字典序会判反）⇒ 过辰。
   *   ★**无日不判**：取不到 `gameTime` ⇒ `nowDay=null` ⇒ **不因"算不出日差"而撤层**（宁可不误伤）。
   *   ★键形状非法 ⇒ `null`（不判）。
   * @param {Object|null} hex - 当前本卦档（或候选之一）
   * @param {{gameTime?:Object, nowChenKey?:String}} ctx
   * @returns {{regressed:Boolean, reason:String}} `reason` 为空串 = 未到条件
   */
  static regressionVerdict(hex, ctx = {}) {
    const { gameTime = null, nowChenKey = '' } = ctx;
    const rg = hex?.regression || {};
    const maxDay = (typeof rg.maxGameDay === 'number' && Number.isFinite(rg.maxGameDay)) ? rg.maxGameDay : null;
    const untilChenKey = String(rg.untilChenKey || '');
    if (maxDay !== null) {
      let nowDay = null;
      try {
        // ★晚用 `gameDayOf`（取不到游戏时刻 ⇒ **null**，而不是静默当第 0 日）
        nowDay = require('./houtianStateEngine').gameDayOf(gameTime);
      } catch (_) { nowDay = null; }
      if (typeof nowDay === 'number' && Number.isFinite(nowDay) && nowDay >= maxDay) {
        return { regressed: true, reason: `到日（maxGameDay=${maxDay} ≤ 今=${nowDay}）` };
      }
    }
    if (untilChenKey && nowChenKey) {
      const after = this._chenKeyNotBefore(nowChenKey, untilChenKey);
      if (after === true) return { regressed: true, reason: `过辰（untilChenKey=${untilChenKey} ≤ 今=${nowChenKey}）` };
    }
    return { regressed: false, reason: '' };
  }

  /**
   * ★★T1 变卦层：取「**当前本卦**」在该辰的覆写（`TD-20260924-T1` 乙案）。
   *
   * ── 与 `findSpecialSchedule` 的**本体论差别**（别把两者混成一事）─────────────────
   *   · `specialSchedules` = **之卦**（临时的用）：靠 `condition`（事件 ∨ 爻变）活着 ⇒ **无变/无事件即不命中**；
   *   · `currentHexagram`  = **本卦**（转正后的体）：★**无条件生效**（不看 yaoChange/activeEvents），
   *     只受**回归闸**约束。
   *
   * ── 回归闸（`元册33 §四-③`「回归有衰减计时」·本批只兑现两个**读侧可判**的条件）──────
   *   · `regression.maxGameDay`（游戏日轴·`gameDayOf`）：今 ≥ 该日 ⇒ 不再生效；
   *   · `regression.untilChenKey`（`年-月-日-辰`）：今**不早于**该辰 ⇒ 不再生效。
   *   ★★**读侧只做防御性过滤**：命中即**不生效 + 打探针**（`变卦-到期未撤`），
   *     **绝不在读口写库**（本服务是纯读口）——真正的撤层/归档在写口 `regressCurrentHexagram`。
   *   ★**"防御性过滤"≠"回归留账"**（红线 4）：账只在写口那一侧产生；本处只保证"她眼里已经回来了"。
   *   ★**无日不判**（取不到 `gameTime` ⇒ `nowDay=null`）⇒ **不因"算不出日差"而撤层**（宁可不误伤）。
   *
   * @param {Object|Array|null} hexOrList - 单档（原 doc 形状）**或**保序候选表（层合并形状·存档档在前）
   * @param {Number} hour
   * @param {{gameTime?:Object, nowChenKey?:String}} ctx
   * @returns {Object|null} `{ location, activity, interactable, dialogueContext, name, scheduleId, matchedBy }`
   */
  static findCurrentHexagram(hexOrList, hour, ctx = {}) {
    // ★归一化：**单档 / 候选表**两形皆认（`_loadMergedSchedule` 两档并存时给候选表·单档时给原 doc）
    const list = (Array.isArray(hexOrList) ? hexOrList : (hexOrList ? [hexOrList] : [])).filter(Boolean);
    const { gameTime = null, nowChenKey = '' } = ctx;

    // ── 回归闸（防御性过滤）—— ★**逐个候选试到第一个仍生效的**（反核 M1：
    //    存档档那条到期 ⇒ 应回落**全局档**那条，而不是一路落到底稿）────────────────
    for (const hex of list) {
      // ★回归闸（防御性过滤）—— 判据走**唯一实现** `regressionVerdict`（与日复核的撤层判定**同一份**）
      const verdict = this.regressionVerdict(hex, { gameTime, nowChenKey });
      if (verdict.regressed) {
        // ★★**降噪**（2026-09-24 · P3 反核挂账①）：读侧针是"**按候选档 × 每次读**"打的 ——
        //   一旦库里真留着一条到期档，`querySchedule` 每场景/每请求都会刷同一行。
        //   ⇒ 同一「档 + 条件」**只报一次**（内存去重·进程级）。
        //   ★为什么 key 里带 `verdict.reason`：它含"今"（`今=457199650`）⇒ **跨日会自然重新报一次**
        //     （"她到期了但没撤，已经第二天了"这件事**不该**被去重吃掉）。
        //   ★有界：超过 `_expiredProbeSeenCap` 条即整体清空（不许无界增长；去重是**降噪**不是账）。
        try {
          const key = `${hex.scheduleId || '-'}|${verdict.reason}`;
          if (!this._expiredProbeSeen) this._expiredProbeSeen = new Map();
          if (!this._expiredProbeSeen.has(key)) {
            if (this._expiredProbeSeen.size >= this._expiredProbeSeenCap) this._expiredProbeSeen.clear();
            this._expiredProbeSeen.set(key, 1);
            const { probe } = require('../utils/probeLogger');
            if (typeof probe === 'function') {
              probe('变卦-到期未撤', `角色档=${hex.scheduleId || '-'} 名=${hex.name || '-'} `
                + `回归条件=${verdict.reason} ⇒ 读侧已不生效（★但库里仍在：需写口撤层留账）`);
            }
          }
        } catch (_) { /* 埋点不许成为故障源 */ }
        continue;                                  // ★本候选失效 ⇒ 试下一个（不许直接落到底稿）
      }

      // ── 取当辰覆写（该辰无覆写 ⇒ 本候选不适用于此辰 ⇒ 试下一个）──────────────────
      const override = this._getMapValue(hex.override, String(hour));
      if (!override) continue;
      return {
        location: override.location,
        activity: override.activity,
        interactable: override.interactable,
        dialogueContext: override.dialogueContext,
        name: hex.name,
        scheduleId: hex.scheduleId || '',
        // ★哪一层生效（供追溯/侦察；与 `findSpecialSchedule.matchedBy` 同族）
        matchedBy: 'currentHexagram'
      };
    }
    return null;
  }

  /**
   * ★辰键比较（`年-月-日-辰`，**不补零** ⇒ 不许直接字符串比大小）：
   *   `'1-10-1-0' > '1-9-1-0'` 在字典序下**为假**，而游戏时间上**为真** ⇒ 故按**四元组分段比**。
   * @returns {Boolean|null} `a` 是否**不早于** `b`；任一键形状不合法 ⇒ `null`（不判·宁可不误伤）
   */
  static _chenKeyNotBefore(a, b) {
    const pa = String(a || '').split('-').map(Number);
    const pb = String(b || '').split('-').map(Number);
    if (pa.length !== 4 || pb.length !== 4) return null;
    if (!pa.every(Number.isFinite) || !pb.every(Number.isFinite)) return null;
    for (let i = 0; i < 4; i++) {
      if (pa[i] !== pb[i]) return pa[i] > pb[i];
    }
    return true;
  }

  /**
   * 查找关系动态覆盖
   *
   * ★★2026-09-21（甲案·雷定音）：**本层的"阈值形态"属 `元册 16` 宪章 §3.1 禁止#2 的射程**
   *   （「用数值阈值触发剧情」），宪章 **Phase 3** 逐字标注其替代形态为
   *   「**不再 `favor>90` → 改为 `hasFlag('交心')`**」，而该 Phase **⏳ 待启动**。
   *   ⇒ ★**合法用法（今日唯一被认可的用法）**：`relationshipModifiers` 的 **key 用标签名**、
   *     `threshold` 给 **0** ⇒ 等价于 `hasFlag` 触发（因为 `buildPlayerContext` 会把
   *     `relationshipFlags` 摊进 `playerContext`）。
   *   ⇒ ★**禁止用法**：key 用 `favor`/`trust` 等**数值名** ⇒ 该通道已于 2026-09-21 摘除
   *     （`buildPlayerContext` 不再注入数值）⇒ 此类配置**永远不会命中**（这也是实测现状：全库 0 条）。
   */
  static findRelationshipModifier(relationshipModifiers, playerContext, hour) {
    if (!relationshipModifiers || !playerContext) return null;
    
    // 兼容 Object 和 Map
    const entries = relationshipModifiers instanceof Map 
      ? Array.from(relationshipModifiers.entries()) 
      : Object.entries(relationshipModifiers || {});
    
    for (const [modifierType, config] of entries) {
      const playerValue = playerContext[modifierType];
      if (playerValue === undefined) continue;
      
      if (playerValue >= (config.threshold || 0)) {
        const modifier = this._getMapValue(config.modifier, String(hour));
        if (modifier) {
          return {
            location: modifier.location,
            activity: modifier.activity,
            interactable: modifier.interactable,
            dialogueContext: modifier.dialogueContext
          };
        }
      }
    }
    return null;
  }
  
  /**
   * 从存档状态构建 playerContext
   *
   * ★★2026-09-21（甲案·雷定音「这部分应该废弃了」）：**不再读 `favor`/`trust` 数值。**
   *   ── 为什么 ─────────────────────────────────────────────────────────────
   *   · `元册 16-去数值化宪章` **§3.1 禁止#1**：「AI 直接读取 `favor`/`trust` 数值做对话决策」；
   *     **禁止#2**：「用数值阈值触发剧情」（`findRelationshipModifier` 的判据正是
   *     `playerValue >= config.threshold` ⇒ 形式正落在禁止#2 射程内）。
   *   · ★**它从来就没生效过**（2026-09-21 生产库只读实测）：阈值层 `relationshipModifiers`
   *     **18 档全空**（`findRelationshipModifier` 永远返回 null）；且值层
   *     `characterStates[*].favorability/trust` **37 条全是 50**（唯一写点 = 开档初始化 + 迁移脚本
   *     ⇒ **无任何运行时写者**）。⇒ 摘掉它 **零行为变更**。
   *   · ★**另一个原因（可笑的但必须记）**：原实现读的是 `state.favor`，而容器字段实名
   *     **`favorability`**（`models/userSave.js:16`）⇒ 该维度**恒 `undefined`**；
   *     同组的 `state.trust` 因**同名**而能读到 ⇒ 同一函数内一对一错（`会典 85` §9.3 **K1**）。
   *   ── 来路（归藏档实证·雷 2026-09-21 提示「归藏里应该还能找到当时的施工文档」）──────
   *   · 原机制 = AI 回复里打控制命令 `[FAVOR:+5]`/`[TRUST:+3]`/`[MOOD:xxx]` ⇒
   *     `dialogueService._extractControlCommands` / `responseParser.extractControlCommands` 解析 ⇒
   *     `commands{favorDelta, trustDelta, newMood}` ⇒ 前端 `game-dialogue.js` / `game-characters-panel.js` 上调数值并弹提示。
   *     证据档：`docs/归藏/离昭/VRC层设计输出/02-legacy_consumer_map.md:392-429` · `01-native_schema_map.md:231-232`。
   *   · ★该机制**今日已断但未清**：prompt 已明令 AI 不得输出（`dialoguePromptBuilder.js:698`/`:941`/`:958`），
   *     `responseParser.extractControlCommands:272-275` **硬编码归零**；但 `vrcLayer.js:535-536` 仍传那对恒零 delta，
   *     旧 V2 前端仍消费 ⇒ 属 `会典 85` §一 形态①/③ 的「遗留双链」。
   *   ── 保留什么 ─────────────────────────────────────────────────────────────
   *   ★**保留 `relationshipFlags`**：它是宪章 **Phase 2** 逐字指定的替代
   *     （「改为注入 `relationshipFlags` + `relationshipModifiers` + 缘相侧写」）
   *     与 **Phase 3** 的目标形态（「不再 `favor>90` → 改为 `hasFlag('交心')`」）
   *     —— ⇒ ★**本条是"砍数值通道、留标签通道"，不是"砍掉关系层"**。
   */
  static async buildPlayerContext(saveId, characterId) {
    if (!saveId || !characterId) return null;
    const SaveStateService = require('./saveStateService');
    const state = await SaveStateService.getCharacterState(saveId, characterId);
    if (!state) return null;

    const ctx = {};
    // ★数值通道已摘除（甲案·2026-09-21）：此处**不得**再出现 `state.favor` / `state.trust`
    //   —— 回归锚：`backend/tests/relationship-layer-decommission.test.js`
    if (state.relationshipFlags) {
      for (const [key, value] of Object.entries(state.relationshipFlags)) {
        ctx[key] = value;
      }
    }
    return ctx;
  }

  /**
   * 默认结果（无配置时）
   */
  static getDefaultResult(characterId, hour) {
    return {
      characterId,
      currentHour: hour,
      location: '',
      activity: '行踪不明',
      interactable: false,
      dialogueContext: '未见其人',
      source: 'default'
    };
  }
}

module.exports = ScheduleService;
