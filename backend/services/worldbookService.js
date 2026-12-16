const Logger = require('../utils/logger');

// 延迟加载模型，避免循环依赖
let WorldbookEntry = null;

function getWorldbookEntryModel() {
  if (!WorldbookEntry) {
    WorldbookEntry = require('../models/worldbook');
  }
  return WorldbookEntry;
}

// P1: 查询结果缓存（TTL 30s），减少高频重复查询
const queryCache = new Map();
const CACHE_TTL = 30000;

function getCached(key) {
  const entry = queryCache.get(key);
  if (entry && Date.now() - entry.ts < CACHE_TTL) return entry.data;
  return undefined;
}

function setCached(key, data) {
  queryCache.set(key, { ts: Date.now(), data });
}

// ══════════════════════════════════════════════════════════════════════════════
// ★★世界书**召回面**埋点（TD-20261016-WBFIX-2 · 负责人 2026-10-16：
//    「我们的施工不是做完就不管了…**埋点和侦查要做**」）
//
// ★为什么加（原状）：本函数只有 `Logger.info('[WorldbookService] 世界书触发: N 个条目', names)`
//   —— ★只在高频活日志里、★**没有 probe** ⇒ ★**不可计数**（★且 `N=0` 时**完全不打印**
//   ⇒ ★"没召回"与"没跑"分不开）。
//
// ★三条纪律（照本仓成例 `services/experienceContextBuilder.js:45-60`）：
//   ① ★**恒打含 0**：`命中条=0` 也打 ⇒ ★"没召回"与"没跑"分得开
//   ② ★**限流键并入"哪一面"**：key = `${针名}|${saveId}`（针名即"面"）
//      ⇒ ★同一请求里**不同面各自计数**·不会被同一个 60s 桶吃掉（★切词批踩过此坑）
//   ③ ★**失效静默**：`require` 失败 / `probe` 抛 / `probe` 非函数 ⇒ 全吞 ⇒ ★埋点永不阻塞主流程
//
// ★★**probe 只读·不改写行为**：本函数自身会写库（`$set lastTriggered` + `$inc usageCount`）——
//    ★埋点只**观测**该结果，**不新增/不修改任何写**（★`usageCount`/`lastTriggered` 不受埋点影响）。
// ══════════════════════════════════════════════════════════════════════════════
const WB_PROBE_POINT = '世界书-召回';
const WB_PROBE_WINDOW_MS = 60000;
const _wbProbeWindow = new Map();   // `${面}|${saveId}` → { at, suppressed }

function _wbProbe(message, saveId, source) {
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe !== 'function') return;              // ★③ 失效静默
    // ★② 限流键并入"哪一面"（针名）**与"哪一源"**（db/cache/error）
    //   ⇒ ★同一请求里**面×源各自计数**·不会被同一个 60s 桶吃掉
    //     （★切词批踩过此坑：不并入面 ⇒ 后打的那一面整轮消失）
    const key = `${WB_PROBE_POINT}|${saveId || '-'}|${source || '-'}`;
    const now = Date.now();
    const prev = _wbProbeWindow.get(key);
    if (prev && now - prev.at < WB_PROBE_WINDOW_MS) { prev.suppressed += 1; return; }
    const suppressed = prev ? prev.suppressed : 0;
    if (_wbProbeWindow.size > 400) _wbProbeWindow.clear(); // 界：防无界增长
    _wbProbeWindow.set(key, { at: now, suppressed: 0 });
    probe(WB_PROBE_POINT, `${message} 限流键=${key} 限流窗=${WB_PROBE_WINDOW_MS / 1000}s 限流抑制=${suppressed}`);
  } catch (_) { /* ★③ 埋点静默 */ }
}

/** ★针文（★`命中条=0` 也照打 —— ① 恒打含 0） */
function _wbProbeLine(userMessage, matched, saveId, gameId, extra) {
  const list = Array.isArray(matched) ? matched : [];
  const names = list.map((e) => e && e.name).filter(Boolean).join('|') || '-';
  const keys = [...new Set(list.flatMap((e) => (e && e.keys) || []))].join('|') || '-';
  return `输入长=${String(userMessage == null ? '' : userMessage).length} 命中条=${list.length} ` +
    `条目名=[${names}] 键=[${keys}] 档=${saveId || '-'} 作用域=${gameId || 'null'}` +
    (extra ? ` ${extra}` : '');
}

/**
 * WorldbookService - 世界书查询服务（B07 从 dialogueService 提取）
 *
 * 职责：
 *   1. 获取匹配的世界书条目（带缓存）
 *   2. 格式化世界书内容为 prompt 文本
 *   3. 清空缓存（用于测试）
 */
class WorldbookService {
  /**
   * 获取匹配的世界书条目（带缓存）
   *
   * @param {String} userMessage - 用户输入
   * @param {Number} depth - 深度限制（默认 0）
   * @param {Object} options - 可选参数
   * @returns {Array}
   */
  static async getMatchingEntries(userMessage, depth = 0, options = {}) {
    try {
      const cacheKey = `worldbook_${depth}_${userMessage}`;
      const cached = getCached(cacheKey);
      if (cached !== undefined) {
        Logger.debug('[WorldbookService] 缓存命中');
        // ★埋点（★缓存命中支也打 ⇒ "没跑"? 不——它跑了·只是走缓存）
        _wbProbe(_wbProbeLine(userMessage, cached, options.saveId, options.gameId, '源=cache'),
          options.saveId, 'cache');
        return cached;
      }

      const WorldbookEntry = getWorldbookEntryModel();

      // 获取所有启用的条目
      let allEntries = await WorldbookEntry.find({
        enabled: true,
        depth: { $lte: depth }
      });

      // 排序（处理内存存储模式直接返回数组的情况）
      if (Array.isArray(allEntries)) {
        allEntries.sort((a, b) => (b.priority || 0) - (a.priority || 0));
      } else {
        // MongoDB模式使用链式调用
        allEntries = await allEntries.sort({ priority: -1 }).exec();
      }

      // 筛选匹配的条目
      const matchedEntries = allEntries.filter(entry => entry.matches(userMessage));

      if (matchedEntries.length > 0) {
        Logger.info(`[WorldbookService] 世界书触发: ${matchedEntries.length} 个条目`,
          matchedEntries.map(e => e.name));

        // 更新触发统计
        const WorldbookEntry = getWorldbookEntryModel();
        for (const entry of matchedEntries) {
          try {
            await WorldbookEntry.updateOne(
              { _id: entry._id },
              {
                $set: { lastTriggered: new Date() },
                $inc: { usageCount: 1 }
              }
            );
          } catch (updateErr) {
            // 更新统计失败不阻塞主流程（如 _id 类型与 Schema 不一致的历史数据）
            Logger.warn(`[WorldbookService] 更新条目统计失败 ${entry._id}:`, updateErr.message);
          }
        }
      }

      // 写入缓存
      setCached(cacheKey, matchedEntries);
      // ★★埋点（★出参处 · ① 恒打含 0：★`命中条=0` 也打）
      //   ★位置在**统计写入之后**、`return` 之前 ⇒ ★**不改变本函数的任何写行为**
      _wbProbe(_wbProbeLine(userMessage, matchedEntries, options.saveId, options.gameId, '源=db'),
        options.saveId, 'db');
      return matchedEntries;
    } catch (error) {
      Logger.error('[WorldbookService] 获取世界书条目失败:', error);
      // ★埋点（★异常支也打 ⇒ ★"没召回"与"**出错**"分得开）
      _wbProbe(_wbProbeLine(userMessage, [], options.saveId, options.gameId, `源=error 因=${error.message}`),
        options.saveId, 'error');
      return [];
    }
  }

  /**
   * 格式化世界书内容为 prompt 文本
   *
   * @param {Array} entries
   * @returns {String}
   */
  static formatContent(entries) {
    if (!entries || entries.length === 0) {
      return '';
    }

    const parts = ['【相关知识】'];

    for (const entry of entries) {
      parts.push(`[${entry.name}]: ${entry.content}`);
    }

    return parts.join('\n');
  }

  /**
   * 清空缓存（用于测试）
   */
  static clearCache() {
    queryCache.clear();
  }
}

module.exports = WorldbookService;
