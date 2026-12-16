/**
 * characterPositionAuthority —— NPC **位置权威**（同行位移）唯一口径
 * （TD-20260916-COMPANION-FIX S1 · 雷 2026-09-16 实测轮 U-8）
 *
 * ── 模型（架构选择·候雷追认）─────────────────────────────────────────────────
 *   **日程是规律，同行是位移。**
 *   · 同行成立 ⇒ 该 NPC **本辰的位置权威 = 同行目的地**，写进**既有字段**
 *     `save.data.worldState.runtimeState.characterStates[charId].currentLocation`；
 *   · **不写档内日程**（`characterschedules` 是长期规律，不被一次同行改写）；
 *   · ★**位移如何失效**（★**2026-09-21 更正**：本行原写的是**第一版模型**「位移带时间戳、只有同一辰时才生效
 *     ⇒ 时辰一推进**自动失效**」——**该描述已废**，实现走的是**第二版模型**，见本文件 `:39` 逐字
 *     「TD-20260916-COMPANION-FIX §九（雷 2026-09-16 定音·**第二版模型**）」与 `:212` 逐字
 *     「**有位移记录即生效**（不再"下一辰自动失效"）」）：
 *     ⇒ **现行**：位移**不按时间自动失效**，而由**关系性事实**解除 —— `:259` `releaseIfNoInteraction`
 *        （「进入新场景时、本辰内与她无互动」才解除）；`lastInteractedChen`（`:169`）记的是
 *        **"上一次与她互动是在哪一辰"**（★**不是时限**）。同辰判定见 `:259-279`。
 *   ★**留痕口径（判例 ④-22 原值不抹）**：本节只**改写失效描述**，不删"曾存在第一版模型"这件事
 *     —— 两版并存曾在 `会典 83-NPC位置与在场权威` §四/§7.4 登记为「头注过期」。
 *
 * ── 为什么是它（不是新造载体）─────────────────────────────────────────────
 *   `runtimeState.characterStates[*].currentLocation` **字段已存在**：封珠的去向优先级三级链
 *   （`PositionAuthority.resolveRuntimeLocation` 接线处·dialogueBeadService.js 原 :611）第二级读的就是它 ⇒ 本模块只是**把已有的桥接通**（判例㉑ 单入口）。
 *
 * ── 单一口径（判例「影子权威」）──────────────────────────────────────────
 *   **唯一**的位置权威函数都在本文件：写（`buildDisplacementSet`）· 读（`resolveRuntimeLocation`）·
 *   在场合并（`applyDisplacementToPresence`）· 取珠起点（`resolveNpcFromScene`）。
 *   ⇒ 显示层（`routes/scenes.js` 在场判定）· 移动珠起点（`routes/movement.js`）· 封珠去向
 *     三处**不许再各算一次**。
 *
 * @module services/characterPositionAuthority
 */

'use strict';

/**
 * ★★日程解算超时（ms）——**唯一来源**（可用环境变量配置）
 *   为什么需要：同行是**玩家在等的动作**，日程这一级只是"起点更准"的增益 ⇒ 慢/不可用时应**让位兜底**而非拖住。
 *   ★血案（P3 反核 P1-1）：本常量曾因一次脚本替换失败而**未定义**，`setTimeout(() => resolve(...), undefined)`
 *     在 Promise executor 里**同步抛 `ReferenceError`**，又被 `catch (_)` 吞掉 ⇒ **「日程」这一级整条死掉**
 *     （`resolveNpcFromScene` 无位移时恒返回玩家兜底 = U-8 病相原样回流）。
 *   ⇒ 教训并入本文件：**编程错误不许被"数据缺失"的 catch 吞掉**（见 `isProgrammingError`）。
 */
const NPC_SCHEDULE_TIMEOUT_MS = Number(process.env.NPC_SCHEDULE_TIMEOUT_MS || 400);
// ★★TD-20261124-NPCTRAVEL-S4 件A（F-2）：**决策链专用超时**——决策链宁可等，也不许把位置读成空
//   （空 ⇒ 路程未知 ⇒ 不猜 ⇒ 她这辰不动/不落行动；真机 08:21 就是 185ms 级尖峰叠加撞穿 400ms）。
//   ★只对 `purpose==='decision'` 的三个调用点生效；其它高频读路径仍用 400ms。
const NPC_SCHEDULE_TIMEOUT_MS_DECISION = Number(process.env.NPC_SCHEDULE_TIMEOUT_MS_DECISION || 3000);
// ★★F-2 放宽（雷 2026-11-24 20:34「F-2 可以放宽，避免造成新的问题，但要留痕记录」）：
//   真机 9856 · 20:29 出现 `companion-npc-from 起点=FALLBACK(日程超时>1200ms) 用途=决策链`
//   ⇒ 1200ms 仍被尖峰打穿，现放宽到 **3000ms**（只影响决策链三条调用点；其它路径仍 400ms）。
//   ★雷的怀疑（登记·未证）：这类尖峰**可能与"敏感词截断"有关**（某处内容被截断后走了重试/慢路径）。
//     本批不据此改逻辑，只把**耗时拆开记下来**（build 段 / query 段）供复看。

// ★★TD-20261124-NPCTRAVEL-S4 件B（F-7）：「在途」显式形态——统一哨兵串（不是空串）。
//   · 为什么用串而不是对象：9 处调用方都在 String(await ...) / || '' 的形态里；
//     对象会被 stringify 成 '[object Object]'，串则**可判可读**（isEnroute / parseEnroute）。
//   · ★只在调用方显式传 wantEnroute: true 时才返回哨兵（缺省**逐字不变**·向后兼容）。
//   · ★在途**不是某个场景**：不许塞进 presenceScene（会典 118 §四）。
const ENROUTE_PREFIX = '__enroute__:';
function enrouteToken({ to = '', remainChen = null } = {}) {
  return `${ENROUTE_PREFIX}${String(to || '')}:${remainChen == null ? '' : Number(remainChen)}`;
}
function isEnroute(v) {
  return typeof v === 'string' && v.startsWith(ENROUTE_PREFIX);
}
function parseEnroute(v) {
  if (!isEnroute(v)) return null;
  const rest = String(v).slice(ENROUTE_PREFIX.length);
  const i = rest.lastIndexOf(':');
  const to = i >= 0 ? rest.slice(0, i) : rest;
  const remain = i >= 0 ? Number(rest.slice(i + 1)) : NaN;
  return { to, remainChen: Number.isFinite(remain) ? remain : null };
}

// ★★TD-20260916-COMPANION-FIX §九（雷 2026-09-16 定音·**第二版模型**）：
//   **随行由"关系性的持续"维持 ⇒ 不是倒计时**（雷明确否决"物理红线/时限"）。
//   本文件**唯一**的时间尺度量是「**游戏辰序数**」（由 `time-hierarchy.toTotalYears` **派生**）——
//   它记的是"**上一次与她互动是在哪一辰**"（关系性事实），**不是**任何超时/窗口常量。
const { toTotalYears, TIME_HIERARCHY } = require('../config/time-hierarchy');
/** 辰/年 = 12 月 × 30 日 × 12 辰 = 4320（**派生**·不手写） */
const CHEN_PER_YEAR = TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH * TIME_HIERARCHY.HOUR_PER_DAY;

/** 游戏**辰序数**（唯一来源：`toTotalYears × 辰/年` 取整） */
function chenIndex(gameTime) {
  if (!gameTime) return null;
  return Math.round(toTotalYears(gameTime) * CHEN_PER_YEAR);
}

/** 存档内路径（点路径供 `$set` 用） */
const RUNTIME_CHARACTER_STATES = 'data.worldState.runtimeState.characterStates';

/**
 * ★★区分「编程错误」与「数据缺失」（雷 2026-09-16 定音：**任何降级不禁止；静默降级禁止；
 *   每次降级必须留痕**）：`ReferenceError`/`TypeError`/`SyntaxError` 属**代码/接线错**，
 *   一律**出声**（探针 + Logger.warn），不得被当作"日程没配"静默跳过。
 */
function isProgrammingError(err) {
  return err instanceof ReferenceError || err instanceof TypeError || err instanceof SyntaxError
    || ['ReferenceError', 'TypeError', 'SyntaxError'].includes(err && err.name);
}

/** 降级留痕（探针 + 日志·**永不抛**：埋点本身不许成为故障源） */
function traceDegrade(point, message) {
  try { require('../utils/probeLogger').probe(point, message); } catch (_) { /* 埋点静默 */ }
  try { require('../utils/logger').warn(`[CharacterPositionAuthority] ${message}`); } catch (_) { /* 日志静默 */ }
}

/** 同一辰判定：年月日辰四维全等（缺项按 1/0 归一，与 time-hierarchy 同口径） */
function sameChen(a, b) {
  if (!a || !b) return false;
  const n = (v, d) => (v == null ? d : Number(v));
  return n(a.year, 1) === n(b.year, 1)
    && n(a.month, 1) === n(b.month, 1)
    && n(a.day, 1) === n(b.day, 1)
    && n(a.hour, 0) === n(b.hour, 0);
}

/** 取存档里的 characterStates 容器（不存在 ⇒ {}；**只读**，不懒初始化） */
function readCharacterStates(saveData) {
  return saveData?.worldState?.runtimeState?.characterStates || {};
}

/**
 * ★★容器**规范化**（P0 回归：`characterStates === null`）
 *   病（子代理实测·3001 真跑）：`POST /api/movement/invite` 在
 *   `worldState.runtimeState.characterStates === null` 的存档上抛
 *   `MongoServerError: Cannot create field '<npcId>' in element {characterStates: null}`
 *   ——★MongoDB **不允许 dot-path 穿过 `null` 叶子**（`undefined`/缺失可以）。
 *   ⇒ 写面一律"**库内整块合并后写容器**"（C7：`$ifNull + $mergeObjects` 聚合管道），永不 dot-path 穿 null（见 `updatePositions`）。
 */
function normalizeCharacterStates(value) {
  return (value && typeof value === 'object' && !Array.isArray(value)) ? value : {};
}

/**
 * ★★**唯一写口**（S1①）：把「玩家位置 + NPC 位移」在**一次** `updateOne` 里写下去
 *   （同一处事务点 ✓ · **C7：原子聚合管道**（`$ifNull + $mergeObjects`·库内合并·并发不丢位移）✓ ·
 *     缺容器/`null` 容器自动建起（不穿 null）✓）
 * ★A0（QIXI-B2）：`characters` 数组 = **同一次** `updateOne` 写 N 格（同行全量）。
 *   形状 `[{characterId, npcLocation}]`；旧的 `characterId/npcLocation` **原样保留**（单角色调用零回归）。
 *   ★两种形参可同时传：先收旧单角色、再收数组（同 id 以数组为准 —— 与 `Object.assign` 后写覆盖同语义）。
 * @param {Object} p
 * @param {String} p.saveId · {String} [p.playerLocation] · {String} [p.characterId] · {String} [p.npcLocation]
 * @param {Array<{characterId:String, npcLocation:String}>} [p.characters] ★A0：多角色原子写
 * @param {Object} p.gameTime
 * @returns {Promise<Object>} mongoose update 结果
 */
async function updatePositions({ saveId, playerLocation = null, characterId = null, npcLocation = null, characters = null, gameTime }) {
  const models = require('../models');
  // ★P1-2（P3 反核）：读旧值这一步**必须对"缺 `.select`/`.lean` 的桩"稳健** ——
  //   既有套件里 `UserSave.findById` 被桩成返回"无 `.select` 的对象" ⇒ 旧写法首行 TypeError ⇒ 路由 500
  //   （4 红里主因）。此处**能力探测**：有 `.select` 就用、有 `.lean` 就用，都没有就直接用返回值。
  let existing = {};
  let saveDoc = null;
  try {
    const q = models.UserSave.findById(saveId);
    const q2 = (q && typeof q.select === 'function') ? q.select('gameId data.worldState.runtimeState.characterStates') : q;
    const doc = (q2 && typeof q2.lean === 'function') ? await q2.lean() : await q2;
    saveDoc = doc || null;
    const rawContainer = doc?.data?.worldState?.runtimeState?.characterStates;
    if (!doc || rawContainer == null) {
      // ★★D13（PRESENCE-UNIFY S4）：**数据缺失**（查不到档 / 档内无 `characterStates` / 容器为 `null`）
      //   ⇒ **允许继续**（写面已下沉库内 `$mergeObjects` ⇒ 按空容器合并本就安全）·但**必留痕**（降级不静默）。
      //   ★与下方 catch 的"编程错误 ⇒ 必留痕且必抛"配对：两类失败必须**分得开**
      //     （`ReferenceError`/`TypeError`/`SyntaxError` 一律走 catch 抛，绝不当"档案没配"静默跳过）。
      traceDegrade('companion-position-write', `读旧容器=数据缺失（${doc ? '档内无 characterStates（含 null）' : '查不到档'}·按库内空容器合并继续）`);
    }
    existing = normalizeCharacterStates(rawContainer);
  } catch (err) {
    // ★★D5/C15（P3 终核）：读旧值失败分两类 ——
    //   · **编程错误**（Ref/Type/Syntax）⇒ **必留痕且必抛**：拿不到旧容器却**整块写** = 可能**覆盖别的角色位移**
    //     ⇒ 宁可失败也不静默覆盖（与 isProgrammingError 同口径）。
    //   · **数据缺失**（查不到档/无该字段）⇒ 按空容器继续是**安全**的（本就不存在其它条目）。
    if (isProgrammingError(err)) {
      traceDegrade('companion-position-write', `★读旧容器编程错（不当降级·覆盖风险）：${err && err.name}: ${err && err.message}`);
      throw err;
    }
    traceDegrade('companion-position-write', `读旧容器降级（按空容器合并）因=${err && err.name}: ${err && err.message}`);
    existing = {};
  }
  // ★★C7（PRESENCE-UNIFY S4·上批残余）：**原子管道单写**。
  //   病（旧实现）："读旧容器 → JS 合并 → `$set` 整块写回" —— 读与写之间是**窗口**，
  //   两个并发位移（如 `/invite` 与 `/respond` 同时到）各自基于同一旧容器合并 ⇒ **后写者覆盖先写者**（丢位移）。
  //   修：合并下沉到**库内**，一次 `updateOne(filter, [ …聚合管道… ])`：
  //     · `$mergeObjects` —— 保留容器里**同档其它角色**（含其全部字段），也保留本角色位移记录里的其它字段；
  //     · `$ifNull` 逐级兜 `data` / `worldState` / `runtimeState` / `characterStates`
  //       ——★MongoDB **不许 dot-path 穿过 `null`**（`{characterStates: null}` 曾致 500）
  //       ⇒ 只用管道表达式写，**永不**用 `$set` 点路径去穿容器内字段。
  //   入参语义与旧实现**逐字不变**：玩家位置仅当传入 `playerLocation` 才写 `data.worldState.currentLocation`；
  //   NPC 位移写 `runtimeState.characterStates.<cid>` 的 currentLocation / currentLocationAt /
  //   lastInteractedChen / source 四字段。
  //   ★读旧容器这一步**保留**（见上）——它不再是写面的输入，但它是"D5/C15 红线 + D13 留痕分类"的证据面。
  void existing;   // 写面已不依赖 JS 侧旧值（合并下沉库内）⇒ 显式声明"读了、但不再拿它覆盖式写回"

  // ★★D-6 · M8b（TD-20261026-D6 · 写口**观察级**，不阻断）：
  //   本函数是位置唯一写口（玩家位 + NPC 位移同一笔）。**入口闸**（/move /invite /open /respond）已挡域；
  //   写口这一层先做**观察**：若仍有"域"流到写口，probe `D6-写口-观察` 留痕（不静默）。
  //   ★为什么不直接阻断：写口被多条链复用（含历史/恢复/测试探针场景），P0 先按
  //     "报告模式先于门禁"的既有纪律（guard-eyes 同族）观察一个批次；有实证后再升级为阻断。
  //   ★失败语义：读库失败/测试桩缺能力 ⇒ 静默跳过（入口闸为主；写口不放大为 500）。
  const _saveGameId = saveDoc && saveDoc.gameId ? String(saveDoc.gameId) : null;
  if (_saveGameId) {
    try {
      const _ST = require('./sceneTopologyService');
      if (_ST && typeof _ST.assertPlaceTarget === 'function') {
        const _observe = async (label, target) => {
          if (!target) return;
          const r = await _ST.assertPlaceTarget({ gameId: _saveGameId, sceneId: target });
          if (r && r.reason === 'domain') {
            try {
              const { probe } = require('../utils/probeLogger');
              probe('D6-写口-观察', `处=${label} 档=${String(saveId).slice(-8)} 目标=${target}`
                + ` 名称=${r.sceneName || '-'} 子=${r.children || 0}`);
            } catch (_) { /* 埋点静默 */ }
          }
        };
        await _observe('player', playerLocation);
        await _observe('npc', npcLocation);
        if (Array.isArray(characters)) {
          for (const row of characters) {
            if (row && typeof row === 'object') await _observe('npc-array', row.npcLocation);
          }
        }
      }
    } catch (e) {
      Logger.warn('[PositionAuthority] D-6 写口观察失败（忽略·入口闸为主）:', e && e.message);
    }
  }

  const patch = {};
  if (playerLocation) patch.currentLocation = String(playerLocation);
  // ══════════════════════════════════════════════════════════════════════════
  // ★★A0（QIXI-B2 · Y-15）：**同行者全量 = 同一笔 update 写 N 格**
  //
  // 病（P1 锁位 行2）：旧签名只收一个 `characterId/npcLocation` ⇒ 2 人同行时第二人
  //   **结构上不可能**被写进同一笔（要么循环 N 次 `updatePositions` = N 笔、要么漏人）。
  // 修：收 `characters:[{characterId,npcLocation}]`，把每人的位移构造**合并进同一个 patch**，
  //   仍走**同一条**聚合管道、**一次** `updateOne` ⇒ 两格要么同生、要么同死。
  // ★旧单角色形参**逐字保留**（`/invite` `/respond` `/advance` `/end` 的既有调用零改动）；
  //   两者同时传时，数组后收（同 id 以后收的为准 —— 与既有 `Object.assign` 后写覆盖同语义）。
  // ══════════════════════════════════════════════════════════════════════════
  const characterWrites = [];
  const collectCharacter = (cidRaw, locRaw) => {
    const cid = String(cidRaw || '').trim();
    const loc = String(locRaw || '');
    if (!cid || !loc) return;
    // 同 id 后写覆盖（不重复构造两条 `$mergeObjects` 表达式，语义与后写覆盖一致）
    const hit = characterWrites.findIndex(e => e.characterId === cid);
    if (hit >= 0) characterWrites[hit] = { characterId: cid, npcLocation: loc };
    else characterWrites.push({ characterId: cid, npcLocation: loc });
  };
  if (characterId && npcLocation) collectCharacter(characterId, npcLocation);
  if (Array.isArray(characters)) {
    for (const row of characters) {
      if (!row || typeof row !== 'object') continue;
      collectCharacter(row.characterId, row.npcLocation);
    }
  }
  if (characterWrites.length) {
    // ★每人一格（与旧单角色**逐字段同形**）：到达门与来路的清除见下方 `_characterStatesPatch` 头注。
    Object.assign(patch, _characterStatesPatch(characterWrites.map(({ characterId: cid, npcLocation: loc }) => ({
      characterId: cid,
      fields: {
        currentLocation: loc,
        currentLocationAt: atOf(gameTime),
        // ★★§九第二版模型：记「**上一次与她互动是在哪一辰**」（关系性事实·**不是时限**）
        //   ⇒ 进入新场景时据此判"本辰内有没有打招呼"（`releaseIfNoInteraction`）
        lastInteractedChen: chenIndex(gameTime),
        source: 'companion_displacement',
        // ★反核 P0-2：同行位移**必须清掉**上一段决断留下的到达门与来路 ——
        //   `$mergeObjects` 会**继承**同一角色的旧字段 ⇒ 不清就会"指向 Y 却带着旧门"
        //   ⇒ 读侧返 null（她不在玩家身边）+ 未到守卫不解除，直到旧门到期才自愈。
        //   ★清法用**显式覆盖 `null`**（不再用 `$$REMOVE`：实测它在 `$mergeObjects` 内**不生效**；
        //     也不用点路径 `$unset`：本文件红线"不许 dot-path"（C7-① 锚盯着），而覆盖 null 只动这几个字段
        //     （到达门 / 来路 / 旧 hold —— P2b W-6）。
        effectiveChen: null,
        originDecision: null,
        // ★★P3-F-2（TD-20261213-V19SCOPE-P2B · W-6）：**新位移清旧 hold** ——
        //   与上面 `effectiveChen:null` / `originDecision:null` 同族：`$mergeObjects` 会**继承**同角色旧字段，
        //   不清就会"新位移搭旧持锚" ⇒ 同辰新位移之后 H+1 还多保一辰（持锚判据 `持到辰 >= 当前辰` 先于同辰判据）。
        //   ★清法同样用**显式覆盖 `null`**（理由逐字同上：`$$REMOVE` 在 `$mergeObjects` 内不生效，且本文件禁 dot-path）。
        scopeHoldChen: null
      }
    }))));   // ★到达门与来路的清除见上（P0-2）：Object.assign / _characterStatesPatch / map / 箭头对象 四层闭括号
  }
  // 无字段可写 ⇒ 与旧实现同口径（空 `$set`·不引入新行为）
  if (!Object.keys(patch).length) return models.UserSave.updateOne({ _id: saveId }, { $set: {} });
  const pipeline = [
    {
      $set: {
        data: {
          $mergeObjects: [
            { $ifNull: ['$data', {}] },
            { worldState: { $mergeObjects: [{ $ifNull: ['$data.worldState', {}] }, patch] } }
          ]
        }
      }
    }
  ];
  return models.UserSave.updateOne({ _id: saveId }, pipeline);
}

/**
 * 位移条目（只读）：`{ location, at }`；不存在 ⇒ null
 * @param {Object} saveData - `save.data`
 * @param {String} characterId
 */
function readDisplacement(saveData, characterId) {
  const entry = readCharacterStates(saveData)[String(characterId)];
  if (!entry || !entry.currentLocation) return null;
  return {
    location: String(entry.currentLocation),
    at: entry.currentLocationAt || null,
    at_interactedChen: (entry.lastInteractedChen == null ? null : Number(entry.lastInteractedChen)),
    // ★TD-WALKTO 甲案（2026-09-22）：到达门与来源（旧记录缺省 ⇒ null，语义 = 立即生效/同行位移）
    effectiveChen: (entry.effectiveChen == null ? null : Number(entry.effectiveChen)),
    source: entry.source || '',
    // ★TD-20261213-V19SCOPE-P2B（W-4 · 甲案）：**持锚辰**（显式续期·段 5 续期显式化）
    //   number|null；旧记录无此键 ⇒ null（= 无显式持锚 ⇒ 行为与 P2a 完全一致）。
    //   ★只增字段，既有键/语义逐字不变（B1-1/B1-2/B1-5 的读数面）。
    scopeHoldChen: (entry.scopeHoldChen != null && Number.isFinite(Number(entry.scopeHoldChen))
      ? Number(entry.scopeHoldChen) : null)
  };
}

/**
 * **位置权威**（唯一读口·§九第二版模型）：**有位移记录即生效**（不再"下一辰自动失效"）
 *   · 随行的**解除**不由时间决定，而由「**进入新场景时、本辰内与她无互动**」决定
 *     （见 `releaseIfNoInteraction`）——★雷原话："如果玩家没有打招呼直接离开了，那么 NPC 就会回归自己的日程"。
 *   · ★★**到达门**（`TD-20260922-WALKTO` 甲案·雷 2026-09-22 定音「我认同你的甲方案」）：
 *     位移可带 `effectiveChen`（她**几时到**）——`当前辰 < effectiveChen` ⇒ 位移**尚未生效** ⇒ 返回 `null`
 *     ⇒ 调用方**回落日程**（她还在原来的地方）。★与"第二版模型"**正交**：第二版管「**何时失效**」，
 *     本门管「**何时到位**」；`effectiveChen` 缺省（旧记录/同行位移）= **立即生效**（零行为变更）。
 *   · 降级留痕：记录缺 `lastInteractedChen`（旧数据）时**出声**（不当静默跳过）。
 * @returns {String|null}
 */
function resolveRuntimeLocation({ saveData, characterId, gameTime }) {
  const d = readDisplacement(saveData, characterId);
  if (!d) return null;
  if (d.at_interactedChen == null) {
    // 旧格式位移（无互动辰）：按"仍在随行"处理，但**留痕**（雷定音：降级必留痕）
    traceDegrade('companion-resolve', `位移缺 lastInteractedChen（旧数据·按仍随行处理）角色=${characterId} 位置=${d.location}`);
  }
  // ★到达门：她"还在路上" ⇒ 未生效（回落日程）。★正常路径·非降级 ⇒ 不打降级针（读路径高频，避免噪声）
  //   ★反核 P0-2 加固（纵深防御）：**只有决断位移才有到达门** —— 别的来源（同行/旧记录）即便残留
  //   `effectiveChen` 也**不得**用它挡路（陈旧门会让"她在玩家身边"被读成"不在"）。
  if (d.source === 'decision_displacement' && d.effectiveChen != null) {
    const now = chenIndex(gameTime);
    if (now != null && d.effectiveChen > now) return null;
  }
  return d.location;
}

/**
 * ★续期（打招呼）：**本辰内与她互动** ⇒ `lastInteractedChen = 当前辰`
 *   触发源（§九）：① 对话珠（open/append/closed 覆盖本辰）② `/invite` 成功 ③ `/respond` follow
 *   · 无位移记录 ⇒ 随行未成立 ⇒ **no-op**（返回 false·不造状态）
 *
 * ★★TD-20261213-V19SCOPE-P2B（W-1 · 甲案 · 雷 2026-12-13 15:54 裁「段 5 续期显式化」）：
 *   新增**可选**形参 `holdChen`（number）—— **显式持锚辰**：`scopeHoldChen = holdChen`。
 *   · 语义：**"这一段同行保到哪一辰"**（住场锚恰好一辰 = `chenIndex(H) + 1`）。此前这条续期
 *     是靠**段 5 在 `advance` 后 `touchInteraction(新辰)`** 实现的**隐式依赖**（P4 §5.1 乙案），
 *     段 5 一改就退化为"封珠即走" ⇒ 本批把它变成**落库可证的显式字段**。
 *   · **同一个 `$set`**（与 `lastInteractedChen` / `currentLocationAt` **同一次写**，不增 DB 往返）；
 *     只在 `Number.isFinite(holdChen)` 时**追加一个键**。
 *   · **不写** location / `source` / `effectiveChen` / `originDecision` —— `scopeHoldChen` **不是位置字段**，
 *     本函数仍**不是**位置写口（位置写只经 `updatePositions`）；`holdChen` 入参不传 ⇒ 写面**逐字同改前**。
 *   · 返回值语义**不变**（无位移记录 ⇒ false）。
 * @param {Object} p
 * @param {String} p.saveId · {String} p.characterId · {Object} p.gameTime
 * @param {Number|Null} [p.holdChen] 显式持锚辰（辰序号）；非有限数 ⇒ 不写（缺省 null = 旧行为）
 * @returns {Promise<Boolean>} 是否真的续了期
 */
async function touchInteraction({ saveId, characterId, gameTime, holdChen = null }) {
  const models = require('../models');
  const cid = String(characterId || '');
  if (!saveId || !cid) return false;
  const nowChen = chenIndex(gameTime);
  if (nowChen == null) { traceDegrade('companion-renew', `续期跳过（无游戏时间）角色=${cid}`); return false; }
  const existing = await readContainerSafe(saveId);
  if (!existing[cid]) return false;                    // 随行未成立 ⇒ 无可续
  const $set = {};
  $set[`${RUNTIME_CHARACTER_STATES}.${cid}.lastInteractedChen`] = nowChen;
  $set[`${RUNTIME_CHARACTER_STATES}.${cid}.currentLocationAt`] = atOf(gameTime);
  // ★W-1：持锚与续期**同一次写**（只多一个键；不碰位置/来源/到达门/来路）
  if (Number.isFinite(holdChen)) $set[`${RUNTIME_CHARACTER_STATES}.${cid}.scopeHoldChen`] = Number(holdChen);
  await models.UserSave.updateOne({ _id: saveId }, { $set });
  traceDegrade('companion-renew', `随行续期 角色=${cid} 辰序=${nowChen}${Number.isFinite(holdChen) ? ` 持到辰=${Number(holdChen)}` : ''}`);   // ★留痕
  return true;
}

/**
 * ★★解除判定（**唯一触发点 = 进入新场景**）：本辰内与她**无互动** ⇒ **回归自己的日程**（位移解除）
 *   · 判据取**严格同辰**（`当前辰 − lastInteractedChen === 0` ⇒ 续；否则解除）——
 *     ★与施工令 §九"推荐 `≤1`"**有意分歧**：`≤1` 会让"下一辰不互动直接走"仍**续行**，
 *     与**判据 V7①**（"同行后不互动直接走 ⇒ 下一辰她回日程"）**直接冲突** ⇒ 以**判据**为准（已在回执登记）。
 *   · 解除即 `$unset` 该角色位移（不留残留状态）· 每次解除/保留都**留痕**。
 *   ★★INV-6/T3（TD-20261023-INV-TURN · 会典 103 G3-b 定案）：**解除不再无痕** ——
 *     删前先落一条 `positionTrail` 行记录（`originType:'peripeteia'`，from/原因/时刻/owner/原来路珠）；
 *     ★硬顺序：**记录写成功才 `$unset`**；写失败 ⇒ 本批不解除（位置多留一辰，不许留黑洞）。
 *
 * ★★2026-09-22 T6 观测（**零行为变更**·只为把「瞬移」变成可测）：
 *   倒查出的问题（`元册 33` §3.3 vs 本函数）：哲学要「解除之时**自当前位置重新求值**（合力送其**归途**）」，
 *   且明确「**留下还是飞回**」都可能；★而本函数是 **`$unset` ⇒ 必然回归** ——
 *   读侧随即回落 `querySchedule` ⇒ `baseSchedule[now辰]` ⇒ **位置瞬间跳到基态**（★若她此刻不在基态位、且两者不相邻，就是玩家可见的"瞬移"）。
 *   ⇒ 本批**不修**（修法有三案·候雷裁），先让"跳变有多远/是否相邻"变成**可读数**：
 *     · 探针 **`归途-观测`**：逐次记「角色 · 解除辰序 · **原地** · 原位移起算辰 · 已随行辰数」
 *     · 返回值**只增**字段 **`releasedFrom`**（`{cid: {location, at_interactedChen}}`）⇒ 供锚与调用方对账
 *   ★埋点失败静默（不许成为故障源）；★`$unset` 行为**一字未改**（本批零行为变更）。
 * @returns {Promise<{released:String[], kept:String[], releasedFrom:Object}>}
 */
async function releaseIfNoInteraction({ saveId, gameTime }) {
  const nowChen = chenIndex(gameTime);
  const container = await readContainerSafe(saveId);
  const ids = Object.keys(container);
  if (!ids.length) return { released: [], kept: [], releasedFrom: {} };
  if (nowChen == null) { traceDegrade('companion-release', '解除判定跳过（无游戏时间）⇒ 全部保留'); return { released: [], kept: ids, releasedFrom: {} }; }
  const released = []; const kept = [];
  const releasedFrom = {};
  /** ★INV-6/T3：归途 trail 的待写清单（删前先记） */
  const releasePlans = [];
  for (const cid of ids) {
    const entry = normalizeCharacterStates(container[cid]);
    const last = entry.lastInteractedChen;
    // ★TD-WALKTO 甲案一致性守卫（2026-09-22 雷定音）：**尚未到达**的位移**不解除** ——
    //   解除的语义是「同行结束 ⇒ 回归日程」；她"**还在路上**"时同行尚未开始，
    //   `$unset` 会让"她自己走来"这件事**永远无法成立**（甲案自相矛盾）。
    //   ★这不是改归途口径（G-3 仍候雷）：**到达之后**，决断位移与同行位移**同等待遇**（下面同一判据）。
    if (entry.source === 'decision_displacement' && entry.effectiveChen != null && nowChen != null && Number(entry.effectiveChen) > nowChen) {
      kept.push(cid);
      try { require('../utils/probeLogger').probe('归途-观测', `角色=${cid} 未到保留（到达辰=${entry.effectiveChen} > 当前辰=${nowChen}）· 原地=${entry.currentLocation || '-'}`); } catch (_) { /* 埋点静默 */ }
      continue;
    }
    // ★★TD-20261213-V19SCOPE-P2B（W-2 · 甲案）：**显式持锚判据** —— 「住场锚恰好一辰」的第 2 条活路。
    //   语义：`scopeHoldChen` = 这一段同行**保到哪一辰**；`持到辰 >= 当前辰` ⇒ 仍**在期内** ⇒ 保留。
    //   · 位次（令 §二 W-2 明令）：**到达门之后、严格同辰之前**。
    //     - 到达门在前：她"还在路上"时先按「未到保留」出声（原因=未到，不许被持锚抢走归因）；
    //     - 同辰在后：无持锚的旧路径（本辰有互动）**判据逐字不变**（hold 缺省 null ⇒ 直接落到下一行）。
    //   · 到期判据用 `>=`（持到辰 = 当前辰 ⇒ 本辰仍保）；`<` ⇒ 落到严格同辰/解除（= 下下辰走）。
    //   · 探针 `归途-观测`：与既有"未到保留/解除"同族同点，读数可比。
    if (entry.scopeHoldChen != null && nowChen != null && Number(entry.scopeHoldChen) >= nowChen) {
      kept.push(cid);
      try { require('../utils/probeLogger').probe('归途-观测', `角色=${cid} 持锚保留（持到辰=${entry.scopeHoldChen} >= 当前辰=${nowChen}）· 原地=${entry.currentLocation || '-'}`); } catch (_) { /* 埋点静默 */ }
      continue;
    }
    if (last != null && nowChen - Number(last) === 0) { kept.push(cid); continue; }
    released.push(cid);
    releasedFrom[cid] = { location: entry.currentLocation || '', at_interactedChen: entry.at_interactedChen ?? null };
    // ★INV-6/T3：归途的来路 = 一次事件（进新场景 ∧ 本辰无互动）；originId 尽量带原来路珠
    releasePlans.push({
      characterId: cid,
      fromScene: entry.currentLocation || null,
      originId: entry?.originDecision?.beadId ? String(entry.originDecision.beadId) : null
    });
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ★★INV-6/T3（C2 · 会典 103 G3-b 定案）：**归途也是一次"行"** —— 删前先记一笔。
  //   硬顺序：**先写 trail 记录（originType:'peripeteia'）→ 成功后才允许 `$unset`**；
  //   记录写失败 ⇒ **本批不解除**（宁可位置多留一辰，也不许"删了却查不到她回过家"的黑洞）。
  //   ★这就是 G3-b 由"缺口"变"补上"的落点：`$unset` 不再无痕。
  //   ★TD-20261213-V19SCOPE-P2A（W-5）：本段抽为 `_applyReleases`（trail → `$unset` 那一截），
  //     供 `releaseIfNoInteraction` 与 `releaseAnchorsFor` **共用**（判例㉑ 同一决定不许两处判据）；
  //     **返回值 / 探针 / 批次语义逐字不变**（`$unset` 一次批量写、失败即全部不解除）。
  // ══════════════════════════════════════════════════════════════════════════
  if (released.length) {
    const { trailRecorded } = await _applyReleases({ saveId, releases: releasePlans, gameTime });
    if (!trailRecorded) {
      for (const cid of released) {
        kept.push(cid);
        delete releasedFrom[cid];
      }
      released.length = 0;
      try { require('../utils/probeLogger').probe('归途-记录失败', `角色=${kept.join(',')} 辰序=${nowChen}`); } catch (_) { /* 埋点静默 */ }
    }
  }

  if (kept.length) traceDegrade('companion-release', `随行保留（本辰有互动）角色=${kept.join(',')} 辰序=${nowChen}`);
  // ★T6 观测针（零行为变更·把"她会从哪跳到哪"变可测）
  if (released.length) {
    try {
      const { probe } = require('../utils/probeLogger');
      if (typeof probe === 'function') {
        for (const cid of released) {
          const f = releasedFrom[cid] || {};
          const stayed = (f.at_interactedChen == null) ? '?' : String(nowChen - Number(f.at_interactedChen));
          probe('归途-观测', `角色=${cid} 解除辰序=${nowChen} 原地=${f.location || '-'} `
            + `位移起算辰=${f.at_interactedChen == null ? '-' : f.at_interactedChen} 已历辰数=${stayed} `
            + `处置=解除⇒回落日程（★T6 候裁：应否改为"自当前位置求值/归途"）`);
        }
      }
    } catch (_) { /* 埋点不许成为故障源 */ }
  }
  return { released, kept, releasedFrom };
}

/**
 * ★TD-20261213-V19SCOPE-P2A（W-5）· **解除的共用尾段**：`trail → $unset`（一次批量写）
 *
 * 从 `releaseIfNoInteraction` 抽出，**逐字保序**（令 §二 W-5 / 设计稿 §2.3）：
 *   ① 先 `appendPeripeteiaTrail`（一次批量·originType:'peripeteia'）；
 *   ② **写成功才** `$unset`（一次 `updateOne` 批量）；
 *   ③ 写失败 ⇒ **本批全部不解除**（宁可位置多留一辰，不许黑洞），返回 `trailRecorded:false`
 *      —— 由调用方把这些人并回 `kept`（探针 `归途-记录失败` 的名单语义在调用方，逐字不变）。
 * ★**不自己判"该不该解除"**（那是 `releaseIfNoInteraction` 的批量判据 / `releaseAnchorsFor`
 *   的显式名单）；本函数只负责"记了再删"的硬顺序。
 * @param {Object} p
 * @param {String} p.saveId
 * @param {Array<{characterId:String, fromScene:String|null, originId:String|null}>} p.releases 待解除清单
 * @param {Object} p.gameTime
 * @param {String} [p.reason] 解除原因（**落地**：写进 `随行解除（名单解除·<reason>）` 日志；
 *   旧口不传 ⇒ 文案逐字保持 `随行解除（本辰无互动）`）
 * @returns {Promise<{trailRecorded:Boolean, ids:String[]}>}
 */
async function _applyReleases({ saveId, releases, gameTime, reason = '' }) {
  const models = require('../models');
  const list = Array.isArray(releases) ? releases : [];
  const ids = list.map((r) => String((r && r.characterId) || '')).filter(Boolean);
  if (!ids.length) return { trailRecorded: false, ids };
  const nowChen = chenIndex(gameTime);

  let trailRecorded = false;
  try {
    const MovementBeadEngine = require('./movementBeadEngine');
    const r = await MovementBeadEngine.appendPeripeteiaTrail({ saveId, releases: list, gameTime });
    trailRecorded = !!(r && r.recorded);
    if (!trailRecorded) {
      traceDegrade('companion-release', `归途 trail 未记（记录失败）⇒ 本次不解除 角色=${ids.join(',')} 辰序=${nowChen}`);
    }
  } catch (e) {
    trailRecorded = false;
    traceDegrade('companion-release', `归途 trail 写入异常（${e && e.message}）⇒ 本次不解除 角色=${ids.join(',')} 辰序=${nowChen}`);
  }
  if (!trailRecorded) return { trailRecorded: false, ids };

  const $unset = {};
  for (const cid of ids) $unset[`${RUNTIME_CHARACTER_STATES}.${cid}`] = '';
  await models.UserSave.updateOne({ _id: saveId }, { $unset });
  // ★P3 附（令 §十二）：`reason` 落地 —— 旧口的文案**逐字不变**（不传 reason ⇒ 「本辰无互动」），
  //   scope 的名单解除改为「名单解除·<reason>」（避免把「本辰无互动」误用于 scope 解除）。
  const reasonTag = reason ? `（名单解除·${reason}）` : '（本辰无互动）';
  traceDegrade('companion-release', `随行解除${reasonTag}角色=${ids.join(',')} 辰序=${nowChen}`);
  return { trailRecorded: true, ids };
}

/**
 * ★TD-20261213-V19SCOPE-P2A（W-5）· **按名单解除**（对话 scope 段 2.7 的唯一解除口）
 *
 * 与 `releaseIfNoInteraction` 的分工（设计稿 §2.3）：
 *   · `releaseIfNoInteraction` = **批量判据**（按"严格同辰"扫全容器·入口兜底）；
 *   · 本函数 = **显式名单**（只解除本场在册的那几个角色，**不误伤**别的同行锚）。
 * ★硬顺序复用 `_applyReleases`：**trail 写成功才 `$unset`**；失败 ⇒ 本批不解除。
 * ★P3-R-2（令 §十二）：**尚未到达的位移不解除** —— 与旧口 `releaseIfNoInteraction` 同一判据
 *   （TD-WALKTO 甲案 · 雷 2026-09-22）：`source==='decision_displacement' && effectiveChen != null
 *   && effectiveChen > nowChen ⇒ 保留`（她"还在路上"时同行尚未开始，删位移会让"她自己走来"永不成立）。
 * ★无位移记录的 id ⇒ 视为"无可解除"（进 `kept`，不写库），不是失败。
 * @param {Object} p
 * @param {String} p.saveId
 * @param {String[]} p.characterIds 只解除这些角色
 * @param {Object} p.gameTime
 * @param {String} [p.reason] 解除原因（落地：`_applyReleases` 的解除日志 + 探针可读）
 * @returns {Promise<{released:String[], kept:String[], reason:String}>}
 */
async function releaseAnchorsFor({ saveId, characterIds, gameTime, reason = '' } = {}) {
  const ids = (Array.isArray(characterIds) ? characterIds : [characterIds])
    .map((v) => String(v || '').trim())
    .filter(Boolean);
  if (!saveId || !ids.length) return { released: [], kept: ids, reason: String(reason || '') };

  const nowChen = chenIndex(gameTime);
  const container = await readContainerSafe(saveId);
  const released = [];
  const kept = [];
  const plans = [];
  for (const cid of ids) {
    const entry = normalizeCharacterStates(container[cid]);
    if (!entry || !entry.currentLocation) { kept.push(cid); continue; }   // 无锚 ⇒ 无可解除
    // ★P3-R-2：与旧口 `characterPositionAuthority.js:404` 同判据（未到 ⇒ 保留），同文案留痕
    if (entry.source === 'decision_displacement' && entry.effectiveChen != null
        && nowChen != null && Number(entry.effectiveChen) > nowChen) {
      kept.push(cid);
      try {
        require('../utils/probeLogger').probe('归途-观测', `角色=${cid} 未到保留（到达辰=${entry.effectiveChen} > 当前辰=${nowChen}）· 原地=${entry.currentLocation || '-'}`);
      } catch (_) { /* 埋点静默 */ }
      continue;
    }
    released.push(cid);
    plans.push({
      characterId: cid,
      fromScene: entry.currentLocation || null,
      originId: entry?.originDecision?.beadId ? String(entry.originDecision.beadId) : null
    });
  }
  if (!released.length) return { released: [], kept, reason: String(reason || '') };

  const { trailRecorded } = await _applyReleases({ saveId, releases: plans, gameTime, reason: String(reason || '') });
  if (!trailRecorded) {
    return { released: [], kept: kept.concat(released), reason: String(reason || '') };
  }
  return { released, kept, reason: String(reason || '') };
}

/** 读容器（能力探测·失败留痕不阻断） */
async function readContainerSafe(saveId) {
  const models = require('../models');
  try {
    const q = models.UserSave.findById(saveId);
    const q2 = (q && typeof q.select === 'function') ? q.select('data.worldState.runtimeState.characterStates') : q;
    const doc = (q2 && typeof q2.lean === 'function') ? await q2.lean() : await q2;
    return normalizeCharacterStates(doc?.data?.worldState?.runtimeState?.characterStates);
  } catch (err) {
    traceDegrade('companion-read', `读位移容器降级（按空容器）因=${err && err.name}: ${err && err.message}`);
    return {};
  }
}

/** 写入辰（可读展示面·与 `lastInteractedChen` 同源事实的两种记法） */
function atOf(gameTime) {
  return { year: gameTime?.year ?? 1, month: gameTime?.month ?? 1, day: gameTime?.day ?? 1, hour: gameTime?.hour ?? 0 };
}

/**
 * ★★A 位**容器内位移的唯一构造**（2026-09-22 收口·反核 P1-3 / P0-2 · `会典 85` 形态①）
 *
 * 为什么必须有它（血案级）：★**永不用 dot-path `$set` 穿容器** —— `{runtimeState.characterStates: null}`
 * 曾致 `MongoServerError` 500 ⇒ 一律 `$mergeObjects` + `$ifNull` 逐级兜（与 `updatePositions` 上批的 C7 原子管道**同一机制**）。
 * ★**要抹掉的字段走 `_characterStateUnsetStage`**（不在本构造里写 `$$REMOVE`：实测在 `$mergeObjects` 内**不生效**）。
 * @param {String} cidRaw
 * @param {Object} fields - 要写的字段（值会被原样放进管道表达式）
 * @returns {Object} 可直接 `Object.assign` 进 `patch` 的片段（`{ runtimeState: {...} }`）
 */
function _characterStatesPatch(entries) {
  const characterStates = {};
  for (const entry of (entries || [])) {
    const cid = String(entry.characterId);
    characterStates[cid] = {
      $mergeObjects: [
        { $ifNull: [`$${RUNTIME_CHARACTER_STATES}.${cid}`, {}] },    // 同一角色：保留其旧字段
        { ...(entry.fields || {}) }
      ]
    };
  }
  return {
    runtimeState: {
      $mergeObjects: [
        { $ifNull: ['$data.worldState.runtimeState', {}] },
        {
          characterStates: {
            $mergeObjects: [
              { $ifNull: [`$${RUNTIME_CHARACTER_STATES}`, {}] },                 // ★缺容器 / null 容器都能建起来
              characterStates
            ]
          }
        }
      ]
    }
  };
}

/**
 * ★单角色包装（既有调用面 `applyDecisionDisplacement` 逐字不变）
 * @param {String} cidRaw
 * @param {Object} fields
 * @returns {Object}
 */
function _characterStatePatch(cidRaw, fields) {
  // ★保留旧函数名/入参形状：`applyDecisionDisplacement` 等既有调用方零回归。
  //   ★2026-10-21（QIXI-B2）：实体实现下沉为 `_characterStatesPatch`（N 格 = 同一个 patch），
  //     单角色输出与改前**逐字同形**（`characterStates` 里只有一个 cid 键）。
  return _characterStatesPatch([{ characterId: cidRaw, fields }]);
}

/** ★抹字段的**独立管道阶段**（`$unset` 点路径）—— ★**当前未使用**：实测 `$$REMOVE` 在 `$mergeObjects` 内不生效，
 *  而点路径 `$unset` 会被 C7-① 锚（"不许 dot-path"）拦住 ⇒ 现改为**显式覆盖 `null`**（见 `updatePositions`）。
 *  保留此函数以便将来确有"必须删键"的需求时（须同批改 C7-① 锚并说明理由）。 */
function _characterStateUnsetStage(cidRaw, keys) {
  const cid = String(cidRaw);
  return { $unset: (keys || []).map(k => `${RUNTIME_CHARACTER_STATES}.${cid}.${k}`) };
}

/**
 * ★**写入面唯一构造**（与玩家位置写在**同一处事务点**——由调用方一次 `$set` 带上）
 * @returns {Object} 可直接 spread 进 `$set` 的字段表
 */
function buildDisplacementSet({ characterId, location, gameTime }) {
  const base = `${RUNTIME_CHARACTER_STATES}.${String(characterId)}`;
  return {
    [`${base}.currentLocation`]: String(location),
    [`${base}.lastInteractedChen`]: chenIndex(gameTime),   // ★§九：互动辰（关系性事实·非时限）
    [`${base}.currentLocationAt`]: {
      year: gameTime?.year ?? 1,
      month: gameTime?.month ?? 1,
      day: gameTime?.day ?? 1,
      hour: gameTime?.hour ?? 0
    },
    [`${base}.source`]: 'companion_displacement'
  };
}

/**
 * ★★**决断位移**（`TD-20260922-WALKTO` 甲案 · 雷 2026-09-22 定音「我认同你的甲方案」）
 *
 * 她**自己的决断**把她送到某场景 —— 与"同行位移"（玩家发起/她邀请）**同走本模块唯一写口**（判例㉑）。
 *   · **到达门** `effectiveChen`：她"几时到"（由她那次的 `hours` 最早时辰推）。★未到 ⇒ 读侧返 null（回落日程）。
 *   · **来源** `source='decision_displacement'` + **来路** `originDecision{beadId,scheduleId}`（账律）。
 *   · **幂等**：同 `beadId`+`scheduleId` 已写过 ⇒ 跳过（重放不新增、`effectiveChen` 不被刷新）。
 *   · **解除面前同等待遇**（★不改归途口径·G-3 候雷）：`lastInteractedChen` 按"到达即续期一次"喂养现行判据，
 *     使她在**到达的那一辰**不被解除；其后一辰若玩家无互动，仍按现行归途回归（这正是"甲走通再谈 G-3"）。
 *   · 降级一律**留痕**（本项目既定纪律）；失败**非阻塞**（由调用方 catch）。
 * @returns {Promise<{applied:boolean, reason?:string, effectiveChen?:number, deduped?:boolean}>}
 */
/**
 * ★★S7 件②（位移撤回·雷 2026-11-24 21:46「位移撤回确实是必做」）：
 *   **到达前可撤回，到达后只能再走**——她在途（`effectiveChen > nowChen`）且新决断不指向原目标时，
 *   把位移**改写为"回她自己的日程位置"**（即刻到位），并留针 `位移-撤回`。
 *   · 为什么改写而不是删键：本文件红线**不许 dot-path `$unset`**（C7-① 锚）⇒ 用既有写口覆盖。
 *   · 撤回目标 = 她**本辰日程位置**（取不到 ⇒ 不撤回，只留针「撤不回」）。
 *   · 只在 \`source==='decision_displacement'\`（她自己的决断位移）上生效；同行/其它来源不动。
 *   · ★★S7B（`TD-20261124-NPCTRAVEL-S7B`）两处补：①R2 撤回**显式旁路**同珠幂等
 *     （`bypassIdempotent:true`·只对撤回开放）；②R1 撤回同批给 `originDecision.scheduleId` 那条
 *     `specialSchedules` 覆写**打失效**（只打该条）——否则解除后弹回原目标。
 * @returns {Promise<{revoked:Boolean, reason?:String}>}
 */
async function maybeRevokeInFlightDisplacement({ saveId, characterId, gameId, gameTime, newLocation = '', beadId = '', scheduleId = '' }) {
  const cid = String(characterId || '');
  const sid = String(saveId || '');
  if (!sid || !cid) return { revoked: false, reason: 'missing-args' };
  const nowChen = chenIndex(gameTime);
  if (nowChen == null) return { revoked: false, reason: 'no-gametime' };
  try {
    const container = await readContainerSafe(sid);
    const cur = normalizeCharacterStates(container[cid]);
    if (!cur || !cur.currentLocation) return { revoked: false, reason: 'no-displacement' };
    if (String(cur.source || '') !== 'decision_displacement') return { revoked: false, reason: 'not-own-displacement' };
    const arrive = cur.effectiveChen == null ? null : Number(cur.effectiveChen);
    if (arrive == null || arrive <= nowChen) return { revoked: false, reason: 'arrived' };
    if (newLocation && String(cur.currentLocation) === String(newLocation)) return { revoked: false, reason: 'same-target' };
    const ScheduleService = require('./scheduleService');
    const r = await ScheduleService.querySchedule({ characterId: cid, gameId, saveId: sid, gameTime, playerContext: {} });
    const back = String((r && r.location) || '');
    if (!back) {
      try { require('../utils/probeLogger').probe('位移-撤回', `撤不回（日程无位置）角色=${cid} 原目标=${cur.currentLocation} 到达辰=${arrive}`); } catch (_) { /* 埋点静默 */ }
      return { revoked: false, reason: 'no-home' };
    }
    // ★★S7B R2：显式旁路 `originDecision` 同珠幂等（**只对撤回开放**·见 `applyDecisionDisplacement`）
    const res = await applyDecisionDisplacement({ saveId: sid, characterId: cid, location: back, gameTime, effectiveChen: nowChen, beadId, scheduleId, bypassIdempotent: true });
    // ★★S7B R1（撤回不持久）：只改位移容器**不够** —— 那条把位置钉在原目标的 `specialSchedules`
    //   覆写还在效（9856 实测：`dec_msg_…7339476` 的 `scope='event'`、hours 4-11 全钉 `…/xiaohunshigulou`）
    //   ⇒ 位移一解除就**弹回原目标**。故撤回**同批**给**该条**覆写打失效（只打该条·红线 3 不许批量清）。
    //   ★目标条目 = `originDecision.scheduleId`（写下这条在途位移的那次决断），在撤回覆盖它**之前**已读到。
    let over = null;
    if (res && res.applied) {
      const originScheduleId = String((cur.originDecision && cur.originDecision.scheduleId) || '');
      try {
        const ScheduleWritebackService = require('./scheduleWritebackService');
        over = await ScheduleWritebackService.revokeDecisionOverride({
          gameId, saveId: sid, characterId: cid, scheduleId: originScheduleId, atChen: nowChen, byBeadId: beadId
        });
      } catch (e) {
        over = { revoked: false, reason: 'error' };
        traceDegrade('位移-撤回-覆写', `失败（不阻塞）角色=${cid} 条目=${originScheduleId || '-'} 因=${String((e && e.message) || e).slice(0, 80)}`);
      }
      // ★R1 留痕：**未命中/无来路也要记**（否则"覆写没撤掉"在日志里不可分辨）
      try {
        require('../utils/probeLogger').probe('位移-撤回-覆写',
          `角色=${cid} 条目=${originScheduleId || '-'}（无来路/未命中均在此显形） 旧目标=${String(cur.currentLocation).split('/').pop()} `
          + `结果=${over && over.revoked ? '已打失效' : `未打失效(${(over && over.reason) || 'unknown'})`} 依据珠=${beadId || '-'}`);
      } catch (_) { /* 埋点静默 */ }
    }
    try {
      require('../utils/probeLogger').probe('位移-撤回',
        `角色=${cid} 原目标=${String(cur.currentLocation).split('/').pop()} 到达辰=${arrive} 新目标=${newLocation ? String(newLocation).split('/').pop() : '-'} 撤回至=${String(back).split('/').pop()} 当前辰=${nowChen} 旁路=1 结果=${res && res.applied ? '已撤回' : (res && res.reason) || '未撤'}`
        + ` 覆写=${over ? (over.revoked ? '已打失效' : `未打失效(${over.reason || 'unknown'})`) : '未执行'}`);
    } catch (_) { /* 埋点静默 */ }
    return { revoked: !!(res && res.applied), reason: res && res.reason };
  } catch (e) {
    traceDegrade('位移-撤回', `失败（不阻塞）角色=${cid} 因=${String((e && e.message) || e).slice(0, 80)}`);
    return { revoked: false, reason: 'error' };
  }
}

async function applyDecisionDisplacement({ saveId, characterId, location, gameTime, effectiveChen, beadId, scheduleId, bypassIdempotent = false }) {
  const models = require('../models');
  const cid = String(characterId || '');
  const loc = String(location || '');
  if (!saveId || !cid || !loc) {
    traceDegrade('位移-决断', `跳过（缺参）角色=${cid || '-'} 目标=${loc || '-'} saveId=${saveId ? '有' : '无'}`);
    return { applied: false, reason: 'missing-args' };
  }
  const nowChen = chenIndex(gameTime);
  if (nowChen == null) {
    traceDegrade('位移-决断', `跳过（无游戏时间）角色=${cid} 目标=${loc}`);
    return { applied: false, reason: 'no-gametime' };
  }
  const want = (effectiveChen == null || !Number.isFinite(Number(effectiveChen))) ? nowChen : Math.round(Number(effectiveChen));
  // ★幂等：同来路已写过 ⇒ 不重复（重放安全·与 `会典 86 §3.4` 同纪律）
  const container = await readContainerSafe(saveId);
  const cur = normalizeCharacterStates(container[cid]);
  const origin = cur.originDecision || null;
  // ★幂等（反核 P2-2 加固）：★**无来路（beadId 空）不做幂等命中** —— 否则任何两次"无来路调用"都被判同来路而永不写
  // ★★TD-20261124-NPCTRAVEL-S7B R2（同珠幂等挡住撤回）：
  //   **撤回**的调用键与在途位移的 `originDecision` **同源**（`beadId=yaoChange.beadId` /
  //   `scheduleId='dec_'+beadId`）⇒ 同珠再判时本闸会把它吞成 `deduped`（撤回静默不发生）。
  //   ⇒ 由撤回方显式传 `bypassIdempotent:true` **旁路**本闸；★**普通位移写入不放宽**
  //   （红线 2：旁路**只对撤回开放**；生产仅 `maybeRevokeInFlightDisplacement` 一处传它）。
  if (!bypassIdempotent && beadId && origin && String(origin.beadId || '') === String(beadId) && String(origin.scheduleId || '') === String(scheduleId || '')) {
    traceDegrade('位移-决断', `幂等跳过（同来路已写过）角色=${cid} 来路=${beadId}/${scheduleId || '-'} 到达辰=${cur.effectiveChen ?? '-'}`);
    return { applied: false, reason: 'deduped', deduped: true, effectiveChen: cur.effectiveChen ?? null };
  }
  // ★反核 P1-5：**她已在那儿且已生效** ⇒ 不再写新门（否则"已在 X 的人再判'去 X(未来辰)'"会**先消失再到达**）
  const alreadyThere = String(cur.currentLocation || '') === loc
    && (cur.effectiveChen == null || Number(cur.effectiveChen) <= nowChen);
  if (alreadyThere) {
    try { require('../utils/probeLogger').probe('位移-决断', `原地不动（已在 ${loc} 且生效）角色=${cid} 来路=${beadId || '-'}/${scheduleId || '-'}`); } catch (_) { /* 埋点静默 */ }
    return { applied: false, reason: 'already-there', effectiveChen: cur.effectiveChen ?? nowChen };
  }
  // ★★走**唯一构造 + 同一管道**（反核 P1-3：不再 dot-path `$set` 穿容器 ⇒ 不违本文件自红线）
  const patch = _characterStatePatch(cid, {
    currentLocation: loc,
    currentLocationAt: atOf(gameTime),
    effectiveChen: want,                          // ★到达门（她几时到）
    source: 'decision_displacement',              // ★来源（为 G-3 留可分辨条件）
    originDecision: { beadId: String(beadId || ''), scheduleId: String(scheduleId || '') },
    // ★★P3b-F-3（TD-20261213-V19SCOPE-P2B · W-6 **扩**）：**决断位移也清旧 hold** ——
    //   病（P3b 实测 T4）：同辰"先住场锚（写 scopeHoldChen）、后决断位移"时，`$mergeObjects` 会**继承**
    //   同角色旧字段 ⇒ 新决断位移**搭着上一段的持锚** ⇒ H+1 多保一辰（与 `updatePositions` 的 F-2 同一不变量）。
    //   ★这条不变量覆盖**所有写账 A 的位移写口**：账 A = `worldState` Mixed，无 schema/无 validator，
    //     写口只认本文件 ⇒ `updatePositions`（:282）与本处各补一行；**撤回包装**（`maybeRevokeInFlightDisplacement`）
    //     经本函数落库 ⇒ **同染**（不另写第二处）。
    scopeHoldChen: null,
    // ★反核 P1-4 修正：续期辰必须是**到达辰**（`want`）而非出发辰 ——
    //   写出发辰 ⇒ 她**到达的那一辰**就会被现行判据解除（`now - last !== 0`）⇒ "到了却立刻被打回"。
    lastInteractedChen: want
  });
  const pipeline = [
    {
      $set: {
        data: {
          $mergeObjects: [
            { $ifNull: ['$data', {}] },
            { worldState: { $mergeObjects: [{ $ifNull: ['$data.worldState', {}] }, patch] } }
          ]
        }
      }
    }
  ];
  await models.UserSave.updateOne({ _id: saveId }, pipeline);
  try {
    require('../utils/probeLogger').probe('位移-决断', `角色=${cid} 目标=${loc} 到达辰=${want}（当前辰=${nowChen}·${want > nowChen ? '在路上' : '已到位'}）来路=${beadId || '-'}/${scheduleId || '-'}`);
  } catch (_) { /* 埋点静默 */ }
  return { applied: true, effectiveChen: want };
}

/**
 * **在场判定单一口径**：把"日程算出的在场集"与"位移在场集"合并
 *   · 位移生效且 = 本场景 ⇒ 必在（即使日程说她不在）
 *   · 位移生效且 ≠ 本场景 ⇒ **剔除**（即使日程说她在这）
 *   · 位移失效（跨辰/无位移）⇒ 完全听日程
 *
 * ★★P3 行动层（`TD-20261106-ACTION-DOMAIN-P3` §一 P3-3）：
 *   传入 `arrivedScenes`（`actionQueryService.mapArrivedScene` 的 `Map<characterId, sceneId>`）时，
 *   在**同一 candidates 口径**下再叠一层「她自己走完了」：
 *   · 无生效位移 且 行动已到本场景 ⇒ **并入**（`source='action_arrived'`）；
 *   · 无生效位移 且 行动已到别场景 ⇒ **剔除**；
 *   · **位移生效者不参与行动层**（顺序判据：位移 = "她正随你走"（即时物理）> 行动 = "她自己走完了" > 日程）。
 *   ★**不传**（缺省 `null`）⇒ 行为与改前**逐字相同**（零回归；既有调用方一行不改）。
 *   ★本层**不加写**（令 §一 P3-2 末）：只决定"这一屏里有没有她"。
 *
 * @param {Object} p
 * @param {Object} p.saveData · {String} p.gameTime · {String} p.sceneId
 * @param {Array} p.presentFromSchedule - `[{characterId, ...}]`
 * @param {Array<String>} p.candidateIds - 参与判定的角色集（含不在场者）
 * @param {Object} [p.metaOf] - characterId ⇒ 补充元数据（渲染用）
 * @param {Map<String,String>} [p.arrivedScenes] - ★P3：行动层「已到」映射（**批量一次读**的结果）
 * @returns {{characters:Array, movedIn:Array, movedOut:Array}} 形状与改前**逐字相同**
 *   （行动层的并入/剔除**不写进** `movedIn/movedOut` —— 那两个键的既有语义是"**位移**在场"，
 *    不许被扩义；行动层是否真动了这一屏，见探针 `行动-读口-在场`）
 */
function applyDisplacementToPresence({ saveData, gameTime, sceneId, presentFromSchedule = [], candidateIds = [], metaOf = null, arrivedScenes = null }) {
  const states = readCharacterStates(saveData);
  const displaced = new Map();   // charId → location（仅**生效**的位移）
  for (const cid of Object.keys(states)) {
    const loc = resolveRuntimeLocation({ saveData, characterId: cid, gameTime });
    if (loc) displaced.set(String(cid), loc);
  }
  // ★P3 行动层：只在"显式传入 Map"时生效（`null`/非 Map ⇒ 与 P2 及以前逐字相同）
  const arrived = (arrivedScenes instanceof Map) ? arrivedScenes : null;
  const movedOut = [];
  const kept = [];
  for (const row of presentFromSchedule) {
    const cid = String(row?.characterId || row?.id || '');
    if (cid && displaced.has(cid) && displaced.get(cid) !== sceneId) { movedOut.push(cid); continue; }
    kept.push(row);
  }
  // ★P3 行动层·剔除：日程说有她、无生效位移、行动说她已到**别处** ⇒ 她不在这一屏
  const actionMovedOut = [];
  if (arrived) {
    for (let i = kept.length - 1; i >= 0; i--) {
      const cid = String(kept[i]?.characterId || kept[i]?.id || '');
      if (!cid || displaced.has(cid)) continue;                  // 位移优先：位移已裁决
      if (!arrived.has(cid)) continue;                           // 无行动 ⇒ 听日程
      if (String(arrived.get(cid)) === String(sceneId)) continue; // 已到本场景 ⇒ 留
      actionMovedOut.push(cid);
      kept.splice(i, 1);
    }
  }
  const movedIn = [];
  for (const cidRaw of candidateIds) {
    const cid = String(cidRaw);
    if (!cid) continue;
    if (displaced.get(cid) !== sceneId) continue;
    if (kept.some(r => String(r?.characterId || r?.id || '') === cid)) continue;
    const meta = (typeof metaOf === 'function' ? metaOf(cid) : null) || {};
    movedIn.push(cid);
    kept.push({ characterId: cid, characterName: meta.characterName || '', activity: meta.activity || '', interactable: true, dialogueContext: null, source: 'companion_displacement', overrideReason: null, ...meta });
  }
  // ★P3 行动层·并入：无生效位移 且 行动已到本场景 ⇒ 必在（候选口径与位移层同一份 `candidateIds`）
  const actionMovedIn = [];
  if (arrived) {
    for (const cidRaw of candidateIds) {
      const cid = String(cidRaw);
      if (!cid) continue;
      if (displaced.has(cid)) continue;                          // 位移优先（含"位移去别处"⇒ 已剔除）
      if (!arrived.has(cid)) continue;
      if (String(arrived.get(cid)) !== String(sceneId)) continue;
      if (kept.some(r => String(r?.characterId || r?.id || '') === cid)) continue;
      const meta = (typeof metaOf === 'function' ? metaOf(cid) : null) || {};
      actionMovedIn.push(cid);
      kept.push({ characterId: cid, characterName: meta.characterName || '', activity: meta.activity || '', interactable: true, dialogueContext: null, source: 'action_arrived', overrideReason: null, ...meta });
    }
  }
  if (arrived && (actionMovedIn.length || actionMovedOut.length)) {
    // ★探针（只在本层真的动了这一屏时打，避免高频噪声）：行动层确实介入了在场判定
    try {
      require('../utils/probeLogger').probe('行动-读口-在场', `场景=${sceneId} `
        + `并入=${actionMovedIn.join(',') || '-'} 剔除=${actionMovedOut.join(',') || '-'}`);
    } catch (_) { /* 埋点静默 */ }
  }
  return { characters: kept, movedIn, movedOut };
}

/**
 * ★行动层读口（P3-2 的 ②，**只读·不加写**）：取该角色**已到**（arrived/present）行动的到达场景。
 *
 *   顺序判据（令 §一）：**位移是"她正随你走"（即时物理，优先）；行动是"她自己走完了"；日程是底。**
 *   · 无 `saveId`（单测/旧调用）/ 无行动 ⇒ `null`（调用方**逐字**走原逻辑）；
 *   · 命中 ⇒ `{sceneId, status, actionId}`；两者皆缺场景 ⇒ `null`（**不覆盖**，回落日程）；
 *   · 降级纪律：**数据缺失** ⇒ 留痕后回落日程；**编程错误**也留痕后回落（★与日程层不同——
 *     行动层是"增益层"而非唯一底座：让它抛会**改变既有读口行为**，与令 §六-1「不改读口既有行为」冲突；
 *     留痕已在探针/日志里，不静默）。
 *   ★**一次查询**（`listArrived` 带单个 characterId，走 `{saveId, status, ownerId}` 索引）——
 *     本函数是**单角色**读口（调用方逐人调），不存在"在别人的循环里逐人查库"的形状。
 * @returns {Promise<{sceneId:String,status:String,actionId:String}|null>}
 */
/**
 * ★★TD-20261124-NPCTRAVEL-S4 件B：读取她的**在途状态**（只读）。
 *   · 取 pending/enroute 且 arriveChen > nowChen 的那条行动；
 *   · 返回 { enroute:true, to, remainChen }；不在途 ⇒ { enroute:false }；
 *   · 取数失败 ⇒ null（调用方按未知走旧路·不猜）。
 */
async function readTravelState({ saveId, characterId, gameTime = null }) {
  const sid = String(saveId || '').trim();
  const cid = String(characterId || '').trim();
  if (!sid || !cid) return null;
  const nowChen = chenIndex(gameTime);
  if (nowChen == null) return null;
  try {
    const { ActionQueryService } = require('./actionQueryService');
    const rows = await ActionQueryService.listActive({ saveId: sid, ownerId: cid });
    for (const a of rows) {
      const st = String(a.status || '');
      if (st !== 'pending' && st !== 'enroute') continue;
      const arrive = a.arriveChen == null ? null : Number(a.arriveChen);
      if (arrive == null || !Number.isFinite(arrive) || arrive <= nowChen) continue;
      let to = String((a.metadata && (a.metadata.arrivedSceneId || a.metadata.targetSceneId)) || (a.target && a.target.type === 'scene' ? a.target.id : '') || '');
      // ★真机血案（9856 · 20:28）：在途时 metadata.arrivedSceneId 尚未写 ⇒ 探针出现「去=-」。
      //   目标为玩家时，目的地 = 玩家此刻所在（与 resolveArrivedScene 同口径·只读一次档）。
      if (!to && a.target && String(a.target.type) === 'character' && String(a.target.id) === 'player') {
        try {
          const { UserSave } = require('../models');
          const sv = await UserSave.findById(sid).select('data.worldState.currentLocation').lean();
          to = String((sv && sv.data && sv.data.worldState && sv.data.worldState.currentLocation) || '');
        } catch (_) { /* 读不到 ⇒ 留空（不猜） */ }
      }
      return { enroute: true, to, remainChen: arrive - nowChen, actionId: String(a.actionId || '') };
    }
    return { enroute: false };
  } catch (err) {
    traceDegrade('位置-在途', `读在途失败（按未知）角色=${cid} 因=${err && err.name}:${err && err.message}`);
    return null;
  }
}

async function readArrivedActionOf({ saveId, characterId, gameTime = null }) {
  // ★★TD-20261124-NPCTRAVEL-S2 件③：把当前辰传下去，让名单'pending/enroute 且 arriveChen<=now 也算到达（读侧不滞后）。
  const nowChen = gameTime ? chenIndex(gameTime) : null;
  const sid = String(saveId || '').trim();
  const cid = String(characterId || '').trim();
  if (!sid || !cid) return null;
  try {
    // 循环依赖安全：本文件被 actionDomainService 引用 ⇒ 用到时再 require（不顶层引）
    const { ActionQueryService, arrivedSceneOf } = require('./actionQueryService');
    const rows = await ActionQueryService.listArrived({ saveId: sid, characterIds: [cid], nowChen });
    for (const row of rows) {
      const sceneId = arrivedSceneOf(row);
      if (!sceneId) continue;                        // 不覆盖：继续看下一条/回落日程
      return { sceneId, status: String(row.status || ''), actionId: String(row.actionId || '') };
    }
    return null;
  } catch (err) {
    // ★降级必留痕（本仓既定纪律）；★不抛：行动域故障不许让位置权威瘫痪（见头注）
    traceDegrade('行动-读口', `行动层读口降级（回落日程）角色=${cid} 因=${err && err.name}: ${err && err.message}`);
    return null;
  }
}

/**
 * **移动珠起点权威**：NPC 的位置（位移 > 行动 > 日程解算 > 调用方兜底）
 * ★U-8 病相：同行珠的 `fromScene` 原先**无条件用玩家位置** ⇒ NPC 侧路径张冠李戴。
 * ★★TD-20261106-ACTION-DOMAIN-P3 §一 P3-2：插入**行动层**（②）——顺序 = **①位移（同行）→ ②行动 → ③日程 → ④fallback**；
 *   ★②命中 ⇒ 返回行动场景 + 探针 `行动-读口 角色=… 场景=… 状态=…`；
 *   ★②未命中/无行动 ⇒ ③④**逐字照旧**（日程解算、超时护栏、fallback、编程错误必抛——一行未动）。
 * @returns {Promise<String>} 场景 id（取不到 ⇒ fallback）
 */
async function resolveNpcFromScene({ saveData, characterId, gameId, saveId, gameTime, fallback = '', purpose = '', wantEnroute = false }) {
  const disp = resolveRuntimeLocation({ saveData, characterId, gameTime });
  if (disp) return disp;                       // ① 位移（同行）优先
  // ② 行动层（P3-2 新）：她自己走完了 ⇒ 她就在目标场景（★只读、不加写）
  const arrived = await readArrivedActionOf({ saveId, characterId, gameTime });
  if (arrived) {
    // ★P3-2 探针（逐字格式）：命中即留痕（读路径高频 ⇒ 只打正路，不打"未命中"）
    try {
      require('../utils/probeLogger').probe('行动-读口',
        `角色=${String(characterId)} 场景=${arrived.sceneId} 状态=${arrived.status}`);
    } catch (_) { /* 埋点静默 */ }
    return arrived.sceneId;
  }
  // ★S4 件B：显式请求在途形态时，先判"她是否在路上"（pending/enroute 且 arriveChen > now）
  if (wantEnroute) {
    try {
      const st = await readTravelState({ saveId, characterId, gameTime });
      if (st && st.enroute) {
        try {
          require('../utils/probeLogger').probe('位置-在途',
            `角色=${String(characterId)} 去=${st.to || '-'} 还需=${st.remainChen == null ? '-' : st.remainChen}辰`);
        } catch (_) { /* 埋点静默 */ }
        return enrouteToken({ to: st.to, remainChen: st.remainChen });
      }
    } catch (_) { /* 取不到 ⇒ 按未知走旧路（不猜） */ }
  }
  const fb = String(fallback || '');
  // ★S4 件A：决策链专用超时（purpose='decision'）；其它路径仍 400ms
  const timeoutMs = (purpose === 'decision') ? NPC_SCHEDULE_TIMEOUT_MS_DECISION : NPC_SCHEDULE_TIMEOUT_MS;
  try {
    // ③ 日程解算（既有唯一入口·不另算）——★带**超时护栏**（见 NPC_SCHEDULE_TIMEOUT_MS 头注）
    const ScheduleService = require('./scheduleService');
    let _buildMs = null;
    let _queryMs = null;
    const work = (async () => {
      const t0 = Date.now();
      const ctx = saveId ? await ScheduleService.buildPlayerContext(saveId, characterId) : {};
      _buildMs = Date.now() - t0;
      const t1 = Date.now();
      const r = await ScheduleService.querySchedule({ characterId, gameId, saveId, gameTime, playerContext: ctx || {} });
      _queryMs = Date.now() - t1;
      return r?.location ? String(r.location) : '';
    })();
    const timed = await Promise.race([
      work,
      new Promise((resolve) => { const t = setTimeout(() => resolve('__TIMEOUT__'), timeoutMs); if (t.unref) t.unref(); })
    ]);
    if (timed && timed !== '__TIMEOUT__') {
      traceDegrade('companion-npc-from', `起点=日程 角色=${characterId} 场景=${timed}`);      // ★留痕（正路也留）
      return timed;
    }
    // ★★F-17（真机 9856 · 21:22 · 霓裳）：**"查到了但没位置"被误报成"超时"**。
    //   证据：`起点=FALLBACK(日程超时>3000ms) … 耗时=build:6ms/query:0ms` —— 6ms 就回来了，却被写成"超时>3000ms"。
    //   原因：`work` 在"日程命中但 location 为空"时返回 `''`，而这里用 `if (timed && …)` 把 `''` 当成超时。
    //   ⇒ 三态分开留痕（**行为不变**：都落 fallback，但**归因不再说谎**）。
    if (timed === '__TIMEOUT__' || timed == null) {
      traceDegrade('companion-npc-from', `起点=FALLBACK(日程超时>${timeoutMs}ms) 角色=${characterId} 兜底=${fb}${purpose === 'decision' ? ' 用途=决策链' : ''} 耗时=build:${_buildMs == null ? '未返回' : _buildMs + 'ms'}/query:${_queryMs == null ? '未返回' : _queryMs + 'ms'}`);  // ★降级留痕（★F-2：拆两段耗时·供复看尖峰来自哪段）
    } else {
      traceDegrade('companion-npc-from', `起点=FALLBACK(日程无位置) 角色=${characterId} 兜底=${fb}${purpose === 'decision' ? ' 用途=决策链' : ''} 耗时=build:${_buildMs == null ? '-' : _buildMs + 'ms'}/query:${_queryMs == null ? '-' : _queryMs + 'ms'}`);  // ★F-17：空值 ≠ 超时
    }
  } catch (err) {
    // ★★P1-1：**编程错误不许被吞**（ReferenceError/TypeError ⇒ 出声且抛出）
    if (isProgrammingError(err)) {
      traceDegrade('companion-npc-from', `★接线/代码错（不当降级）：${err && err.name}: ${err && err.message} 角色=${characterId}`);
      throw err;
    }
    traceDegrade('companion-npc-from', `起点=FALLBACK(日程异常) 角色=${characterId} 因=${err && err.message} 兜底=${fb}`);  // ★降级留痕
  }
  return fb;
}

module.exports = {
  RUNTIME_CHARACTER_STATES,
  sameChen,
  isProgrammingError,
  traceDegrade,
  readCharacterStates,
  readArrivedActionOf,   // ★S2 件③：导出供锚（读侧到达门：pending/enroute + arriveChen<=now 也算到达）
  // ★S4 件B：在途形态（哨兵串 + 解析 + 只读状态）
  readTravelState,
  enrouteToken,
  isEnroute,
  parseEnroute,
  ENROUTE_PREFIX,
  normalizeCharacterStates,
  updatePositions,
  readDisplacement,
  resolveRuntimeLocation,
  buildDisplacementSet,
  // ★TD-WALKTO 甲案（2026-09-22）：她自己的决断 → 位移（带到达门 + 来路 + 幂等）
  applyDecisionDisplacement,
  maybeRevokeInFlightDisplacement,   // ★S7 件②：位移撤回（到达前可撤·到达后只能再走）
  chenIndex,
  touchInteraction,
  releaseIfNoInteraction,
  // ★TD-20261213-V19SCOPE-P2A（W-5）：对话 scope 的**显式名单**解除口（解除的唯一实现族：
  //   `releaseIfNoInteraction` = 批量同辰判据 · `releaseAnchorsFor` = 本场在册名单）
  releaseAnchorsFor,
  readContainerSafe,
  applyDisplacementToPresence,
  resolveNpcFromScene,
  // ★TD-20261106-ACTION-DOMAIN-P3 §一：行动层读口（供锚/对账直调；生产唯一消费方 = resolveNpcFromScene）
  readArrivedActionOf
};









