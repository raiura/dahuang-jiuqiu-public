/**
 * importanceTier · 角色档位单口（2026-12-12）
 *
 * ★为什么单口：`importance` 的消费者已从 1 处（演化）涨到 6 处
 *   （凝练 / 演化 / 位置快照 / 决断 / 传音 / 爻变 / 关系珠）——
 *   每处各写一份"读档位"就是第六套口径（判例：一处语义多处实现）。
 *
 * ★只读**原字段**，不做 `getImportantNPCs()` 推导：
 *   `auto` 是"由 evaluator 推导"的占位，不是 background；
 *   四女主角等作者标档必须按标档判。
 *
 * ★5 分钟 TTL：档位是作者级配置，改一次不必每珠查库。
 */
'use strict';

const TTL_MS = 5 * 60 * 1000;
const _cache = new Map();   // characterId -> { tier, at }

function _cacheGet(id) {
  const hit = _cache.get(id);
  if (!hit) return undefined;
  if (Date.now() - hit.at > TTL_MS) { _cache.delete(id); return undefined; }
  return hit.tier;
}

/**
 * @param {String} characterId
 * @returns {Promise<'core'|'important'|'background'|'auto'|null>}
 *   null = 取不到（查无此卡 / 读库失败）⇒ 调用方按"放行"处理（不静默降级为拦截）
 */
async function getImportanceTier(characterId) {
  const id = String(characterId || '');
  if (!id) return null;
  const cached = _cacheGet(id);
  if (cached !== undefined) return cached;
  try {
    // ★未连库（单元测试 / 启动早期）⇒ 直接放行，别让 mongoose 缓冲把主链挂住
    //   （2026-12-12 血泪：关系珠测试用真 models，await 未连库查询 ⇒ 60ms 断言窗口内 0 调用）。
    const mongoose = require('mongoose');
    if (!mongoose || mongoose.connection.readyState !== 1) return null;

    const { Character } = require('../models');
    const doc = await Character.findOne({ characterId: id })
      .select('core.worldConnection.importance')
      .maxTimeMS(800)
      .lean();
    const resolved = doc || await Character.findById(id)
      .select('core.worldConnection.importance')
      .maxTimeMS(800)
      .lean();
    const raw = resolved && resolved.core && resolved.core.worldConnection
      ? resolved.core.worldConnection.importance
      : null;
    const tier = String(raw || 'auto');
    _cache.set(id, { tier, at: Date.now() });
    return tier;
  } catch (err) {
    return null;
  }
}

/** 是否背景档（读不到 ⇒ false＝放行，绝不因读库失败而误拦） */
async function isBackground(characterId) {
  return (await getImportanceTier(characterId)) === 'background';
}

/** 测试/长跑用：清缓存（档位改动后想立刻生效） */
function clearCache() { _cache.clear(); }

module.exports = { getImportanceTier, isBackground, clearCache, TTL_MS };
