/**
 * ★★P1 读侧 · 观测台 / 地图窗共用的「位移轨迹」（`positionTrail`）只读端点
 *
 * 挂载点：`/api/observatory`（`server.js` 一行注册，`verifyToken` 在挂载处把门）
 * 本文件只有**一个**端点：
 *   `GET /api/observatory/position-trail?gameId=&saveId=&sceneId=&limit=`
 *
 * ## 为什么单独开一个端点，而不是塞进珠串/时间线查询
 * `positionTrail` **不属于任何珠**（设计稿 §四「不写珠，写地」）：
 *   · 它住在 `usersaves.data.worldState`，不是 `chronicle-v2` 集合；
 *   · 凝缩态**不建珠**（`元册 21:135`）⇒ 珠串接口里永远等不到它；
 *   · 若硬挂到珠列表里，就会退化成"等一颗不存在的珠"——那正是本批要治的病。
 * ⇒ 读侧必须**独立取数**。本端点只读一格（投影 `data.worldState.positionTrail`），
 *   不把整份存档（含对话历史/命盘）丢给前端。
 *
 * ## 只读纪律（本批硬约束）
 * · 只有 `findOne`；**没有任何 `update`/`save`/`$push`**。
 * · 归属闸：`verifyToken` 给出的 `req.userId` 必须与存档 `userId` 一致 ⇒ 只读自己的档；
 *   查不到（不存在 / 不是自己的）统一 404，不区分两种情形（不泄露"这个 saveId 存在"）。
 * · `gameId` 若传了也必须与存档一致（防止把 A 游戏的轨迹读成 B 游戏的）。
 *
 * ## 返回形状（读侧契约）
 * ```
 * { saveId, gameId, count, trail: [{ fromScene, toScene, text, pathHexagram,
 *   arrivalHexagram, gameTime, at, hostBeadEntryId, ownerType, ownerId,
 *   clientRequestId, attachNote }] }
 * ★`attachNote`（2026-10-19 P2·additive）：仅挂珠失败时存在，值为「未附言·轨迹已记」；
 *   旧条目没有该键 ⇒ 读侧在 `hostBeadEntryId===null` 时用同一句兜底显示（零迁移）。
 * ```
 * ★`trail` 保持**存储顺序（旧→新）**，不在这里替前端排序：
 *   · 观测台要"最新在上"、地图窗要"最新一条"，各自的排序/取首条在纯函数里做；
 *   · 端点若擅自倒序，将来两个读侧对"首条"的理解会分叉（第二套口径）。
 * ★可选 `sceneId`：只返回 `toScene === sceneId` 的条目（地图窗"最近从某处来到此地"用）。
 * ★可选 `limit`（1..50）：只截**尾部最新 N 条**；缺省全量（环形上限本来就是 12）。
 */

const express = require('express');
const router = express.Router();

const { UserSave } = require('../models');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');

/** 环形上限 12 是写入侧常量；读侧允许略大，但必须有界（防未来改大后一次吐出整档） */
const MAX_LIMIT = 50;

router.get('/position-trail', async (req, res) => {
  try {
    const { gameId, saveId, sceneId } = req.query;
    if (!saveId) {
      return ResponseUtil.error(res, '需要 saveId 参数', 400);
    }

    // 上限只做"安全超集"，真正的截断在拿到数组之后按尾部取（与写入侧 $slice:-12 同向）
    const rawLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, MAX_LIMIT)
      : null;

    // ★只读 + 只投影一格：不把整份存档交给前端（也避免把命盘/对话历史误暴露）。
    const save = await UserSave.findOne(
      { _id: saveId, userId: req.userId },
      { 'data.worldState.positionTrail': 1, gameId: 1 }
    ).lean();

    if (!save) {
      // 不存在与"不是你的档"合并成同一响应：不泄露 saveId 是否存在。
      return ResponseUtil.error(res, '存档不存在', 404);
    }

    // gameId 是可选交叉校验：传了就必须对得上（地图窗/观测台都同时持有两个 id）。
    if (gameId && save.gameId && String(gameId) !== String(save.gameId)) {
      return ResponseUtil.error(res, '游戏与存档不匹配', 404);
    }

    let trail = Array.isArray(save.data?.worldState?.positionTrail)
      ? save.data.worldState.positionTrail
      : [];

    // 按抵达场景筛（地图窗用）；保留存储顺序，排序交给读侧纯函数。
    if (sceneId) {
      trail = trail.filter(e => e && e.toScene === sceneId);
    }
    // limit 取**尾部最新**（存储是 push 追加 ⇒ 尾部最新），与 `$slice:-N` 同向。
    if (limit && trail.length > limit) {
      trail = trail.slice(-limit);
    }

    return ResponseUtil.success(res, {
      saveId,
      gameId: save.gameId || null,
      count: trail.length,
      trail
    });
  } catch (error) {
    Logger.error('[Observatory] 读取 positionTrail 失败:', error.message);
    return ResponseUtil.error(res, '读取位移轨迹失败', 500);
  }
});

module.exports = router;
