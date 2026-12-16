/**
 * 场景引用**归一**（BATCH F-1 · 雷 2026-09-17 定音「统一口径…避免出现死链」）
 *
 * ── 病（已数过一遍·判例④-25）────────────────────────────────────────────────
 *   `dialogues.sceneId` 生产库 961 条里存在**三种形状**：
 *     · 规范 slug（含 `/`）**426**  —— 正确形状（= `scenes.sceneId` = `worldState.currentLocation`）
 *     · 内部 id `^scn_`    **192**  —— ★**死链**：`_queryRawDialogue` 用 `query.sceneId = <slug>` 过滤
 *                                     ⇒ 这 192 条**被静默排除**（含 08-12 起多个存档）
 *     · 空/null/缺          **343**  —— 按其自身注释属既定设计（存量无 sceneId 天然排除），**不动**
 *   根因：`saveDialogue` 落库前不经归一，`vrcData.currentScene` 在部分路径上是**场景文档的内部 `_id`**
 *        （`scenes._id` 恒为 `scn_…`；规范 slug 在 `scenes.sceneId`）。
 *
 * ── 口径（本文件即宪法在该字段上的执行）──────────────────────────────────────
 *   · **存储形状唯一 = 规范 slug**（含 `/`，如 `dahuang/jiuqiu/qingqiu/luoxing/fangshi/yeweixuan`）
 *   · 内部 id ⇒ 反查 `scenes.sceneId` 归一；**查不到 ⇒ 保留原值 + 留痕**（不静默改写、不静默丢弃）
 *   · 空值 ⇒ `null`（既定设计，非缺陷）
 *
 * @module utils/sceneRef
 */

'use strict';

/** 规范场景 slug 的判别式：含层级分隔符 `/`（如 `dahuang/jiuqiu/...`） */
function looksLikeSceneSlug(raw) {
  if (raw === null || raw === undefined) return false;
  return String(raw).trim().includes('/');
}

/** 内部场景 id 的判别式（`scenes._id` 形状：`scn_<ts>_<n>`） */
function looksLikeInternalSceneId(raw) {
  if (raw === null || raw === undefined) return false;
  return /^scn_/.test(String(raw).trim());
}

/**
 * 归一场景引用 → 规范 slug
 *
 * @param {*} raw - 原始 sceneId（slug / 内部 `scn_…` / 空）
 * @param {Object} [opts]
 * @param {Object} [opts.SceneModel] - mongoose Scene 模型（提供则做反查；不提供则只做形状判定）
 * @param {string} [opts.gameId] - 可选·限游戏域（防跨游戏同名内部 id 串档）
 * @returns {Promise<{sceneId: (string|null), changed: boolean, reason: string}>}
 *   `reason ∈ slug | internal-id | empty | unresolved`
 *   ★`unresolved` = 既非 slug 又查不到 ⇒ **调用方必须留痕**（④「无据不判」）
 */
async function normalizeSceneRef(raw, opts = {}) {
  const { SceneModel = null, gameId = null } = opts;
  const s = raw === null || raw === undefined ? '' : String(raw).trim();

  if (!s) return { sceneId: null, changed: false, reason: 'empty' };
  if (looksLikeSceneSlug(s)) return { sceneId: s, changed: false, reason: 'slug' };

  // 非 slug：尝试按内部 id（或异常形状）反查规范 slug
  if (SceneModel) {
    try {
      const conditions = [{ _id: s }, { sceneId: s }];
      const query = gameId ? { $or: conditions, gameId } : { $or: conditions };
      const doc = await SceneModel.findOne(query).select('sceneId').lean();
      if (doc?.sceneId) {
        return { sceneId: doc.sceneId, changed: doc.sceneId !== s, reason: 'internal-id' };
      }
    } catch (_) { /* 反查失败 ⇒ 落到 unresolved（留痕） */ }
  }

  return { sceneId: s, changed: false, reason: 'unresolved' };
}

module.exports = {
  looksLikeSceneSlug,
  looksLikeInternalSceneId,
  normalizeSceneRef
};
