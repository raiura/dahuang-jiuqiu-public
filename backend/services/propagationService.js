/**
 * propagationService — N-3 传播梯度判定（TD-20261002-PROPAGATE·dingyined 2026-10-02·读侧零写·单入口）
 *
 * 一句话（令）：已判闻名的消息，不是即时天下皆知——它沿场景最短路按辰推进：
 *   同丘当天传遍（日级），跨丘月级才到。近者先闻，远者迟闻。
 *
 * 模型（令 §一）：arrival(Y) = eventTime + dist(X→Y)；当前时刻 ≥ arrival ⇒ 该地在该时刻"听说了"。
 *   发生地缺省链（Q-1 定音）：事件珠 sceneId → 势力总坛（Faction.headquarters）→ 天下（全域即时）。
 *
 * ★量纲对齐（本批施工实测·P1 回执 §二"直接可比"勘误）：
 *   `sceneTopologyService.getPath().totalTimeCost` 量纲 = **辰**（跨丘 360 辰=1 月·同丘 12 辰=1 日——
 *   令 §〇「跨丘=360（月）·同丘跨镇=12（日）」与 §一语义对照「跨丘（360 辰/跳）≈一个月起跳」钉死）；
 *   而 `config/time-hierarchy.toTotalYears` 产出的是**年**轴（hour/4320·D4-0 权威除数）。
 *   ⇒ 判定必须先换轴：elapsed辰 = (nowTotal − eventTimeTotal) × 辰/年 ≥ dist辰。
 *   若按字面直接 `nowTotal >= eventTotal + dist`，会把跨丘消息压成 360 **年**才到（4320× 慢）——不采。
 *
 * 缺省诚实（令 §八.3·判例㉓ 同族）——传播是**增强不是义务**，缺省一律**不过闸**（true）：
 *   · 无发生地（eventSceneId 缺→走势力总坛 factionHeadquarters→再缺）⇒ 世界/全域 = 即时 true（Q-1）；
 *   · 无玩家场景（playerSceneId 缺）⇒ true（mock 面全绿零回归的承重支·令 §八.4）；
 *   · 无时刻（eventTimeTotal / nowTotal 非有限数）⇒ true；
 *   · dist = null（不可达）⇒ **false 永不到**（Q-5 定音·唯一 false 缺省支——合法终态：当地永远不知道，
 *     不静默给 0）。
 *   ★CUT-B（2026-11-02·雷定音「§三 那一条我认可，但要记住留痕」）——**Q-5 射程收窄**：
 *     ① 「不可达」只指**两格不在同一世界树**（`sceneId` 公共前缀 k=0 ⇒ 桥不接 ⇒ 仍 null）；
 *     ② **同界内图不可达** ⇒ 已由 `bridgeAcrossComponents:true` 落**层级档**（0/1/12/360 辰·跨丘=月）；
 *     ③ ⇒ `dist === null` 现在只剩三种：**异根 / 桥代价取不到 / 拓扑读炸**（三种皆 fail-closed）。
 *     原语义「图缺边 ⇒ 永不到」**作废**（实测曾致 113/190 带锚珠判死）。
 *
 * dist 缓存（Q-2 定音）：进程级驻留 `Map<gameId, Map<pairKey, cost|null>>`（pairKey = `${fromId}|${toId}`）——
 *   ★不引 TTL/失效器；**拓扑变更 = 进程重启后生效**（登记·拓扑低频变，每 prompt 不可 N×M 次最短路）。
 *   不可达（null）同样入缓存（Q-5 结果不因重查漂移）；gameId 分桶（R9-a 多游戏隔离·同族 topology 隔离先例）。
 */

'use strict';

const { TIME_HIERARCHY } = require('../config/time-hierarchy');

/** 辰/年（D4-0 权威除数·由 TIME_HIERARCHY 同源派生·**禁写字面量 4320**） */
const SHICHEN_PER_YEAR =
  TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH * TIME_HIERARCHY.HOUR_PER_DAY;

/** 进程级驻留缓存：gameId → (pairKey → totalTimeCost|null)。拓扑变更 = 重启生效（Q-2 登记）。 */
const distCache = new Map();

class PropagationService {
  /**
   * 两地最短路耗时（辰）·进程级驻留缓存。不可达 ⇒ null。
   * dist 读口 = `sceneTopologyService.getPath`（§八.2 修正·非 findShortestPath）；
   * ★maxDepth=5（令 §八.2：跨丘镇对镇 = 4 跳·默认 3 跳会截断 ⇒ dist 偏低 ⇒ 传播偏快——P2 传 5）。
   * @param {String|null} gameId
   * @param {String} fromId - 发生地（场景 sceneId）
   * @param {String} toId - 玩家当前场景（sceneId）
   * @returns {Promise<Number|null>} totalTimeCost（辰）或 null（不可达）
   */
  static async distBetween(gameId, fromId, toId) {
    if (!fromId || !toId) return null;
    if (String(fromId) === String(toId)) return 0;   // 同地：0 辰（本地消息即时）
    const gk = gameId == null ? '_any' : String(gameId);
    let perGame = distCache.get(gk);
    if (!perGame) {
      perGame = new Map();
      distCache.set(gk, perGame);
    }
    const pairKey = `${fromId}|${toId}`;
    if (perGame.has(pairKey)) return perGame.get(pairKey);
    let cost = null;
    try {
      const sceneTopologyService = require('./sceneTopologyService');   // 懒加载（避循环依赖·§2.3 先例）
      const r = await sceneTopologyService.getPath(
        String(fromId), String(toId),
        // ★CUT-B：bridgeAcrossComponents=true —— 同界内图不可达 ⇒ 层级桥取 TimeEngine 四档
        //   （0/1/12/360 辰）。桥内「根不同 ⇒ 不桥」保证异界仍 null（Q-5 本意）。
        { maxDepth: 5, gameId: gameId == null ? null : String(gameId), bridgeAcrossComponents: true }
      );
      cost = (r && Array.isArray(r.path) && Number.isFinite(r.totalTimeCost)) ? r.totalTimeCost : null;
      // ↑ 形状不符（null/缺 path/缺耗时）一律按**不可达**落账（Q-5 射程收窄后见下方 :97 注释）
    } catch (_) {
      cost = null;   // 拓扑读失败 ⇒ 视同不可达（诚实：宁可"未到"，不假"即时"）
    }
    perGame.set(pairKey, cost);
    return cost;
  }

  /**
   * 传播判定单入口（令 §三 施工件一·①②③三面共用）。
   * @param {Object} p
   * @param {String|null} [p.gameId]
   * @param {String|null} [p.eventSceneId] - 事件珠场景锚（★v1 存量珠 0% 覆盖·取法留接口，令 §八.1）
   * @param {String|null} [p.factionHeadquarters] - 势力总坛（eventSceneId 缺时回落的发生地·Q-1 第二支）
   * @param {Number|null} [p.eventTimeTotal] - 事件时刻（toTotalYears·**年轴**）
   * @param {String|null} [p.playerSceneId] - 玩家当前场景（worldState.currentLocation）
   * @param {Number|null} [p.nowTotal] - 现在时刻（toTotalYears·**年轴**）
   * @returns {Promise<Boolean>} true = 消息已到（或缺省不过闸）·false = 未到 / 永不到（不可达）
   */
  static async hasArrived({
    gameId = null, eventSceneId = null, factionHeadquarters = null,
    eventTimeTotal = null, playerSceneId = null, nowTotal = null
  } = {}) {
    const origin = eventSceneId || factionHeadquarters || null;
    if (!origin) return true;                       // 缺省链末支：世界/全域 = 即时（Q-1·全域不过闸）
    if (!playerSceneId) return true;                // 增强不是义务（令 §八.3·缺场景不过闸）
    if (!Number.isFinite(eventTimeTotal) || !Number.isFinite(nowTotal)) return true;   // 缺时刻 ⇒ 不过闸
    const dist = await this.distBetween(gameId, origin, playerSceneId);
    // ★CUT-B（Q-5 射程收窄·雷 2026-11-02 定音）：`dist === null` 不再是"图缺边"——
    //   桥已把同界内不可达落成层级档；走到这里的 null 只剩三支：
    //   ① 异根（不同世界·_bridgePathByHierarchy k===0）
    //   ② 桥代价取不到（costSource='none' ⇒ totalTimeCost=null）
    //   ③ 拓扑读炸（distBetween catch）
    //   ⇒ 三支皆 fail-closed（不编辰数），但语义与"图缺边"不同。
    if (dist === null) return false;                // 异根 / 桥代价缺 / 读炸 ⇒ 永不到（Q-5 收窄后）
    // 量纲对齐（见文件头勘误注）：两时刻皆年轴 ⇒ 差 ×辰/年 = 经历辰数；与 dist（辰）同轴比较。
    const elapsedShichen = (nowTotal - eventTimeTotal) * SHICHEN_PER_YEAR;
    return elapsedShichen >= dist;
  }
}

module.exports = PropagationService;
