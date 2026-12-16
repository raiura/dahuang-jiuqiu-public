/**
 * 世界锚标点器 · 纯函数核心（D-7B）
 *
 * 为什么单独一个文件：标点器是「作者面」子架构（D-7B），
 * 不塞进 map-window（读面）或 scene-editor（局部 x/y 面）；
 * 纯函数可被 Jest 直接测（不依赖 DOM/网络），避免“只有源码断言”。
 *
 * 口径（雷 2026-10-28 四刀）：
 *   - 只标 d1–d4（世界/九丘/丘/宗门·城镇·关）；
 *   - d1 中心；d2/d3 用现有局部 x/y 归一作**初值**（不是真值，作者再拖）；
 *   - d4 不自动播种，必须作者手工放（19 个）；
 *   - 所有 anchor 0..1；未放 = null；不拿 x/y 冒充 worldAnchor。
 */
(function (global) {
  'use strict';

  function clamp01(v) {
    if (v == null || v === '') return null;   // Number(null)===0 ⇒ 必须显式拒绝
    var n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(1, n));
  }

  /** 规范化已有锚（0..1 + mapAspect），半残 ⇒ null */
  function normalizeAnchor(anchor, mapAspect) {
    if (!anchor || anchor.x == null || anchor.y == null) return null;
    var x = clamp01(anchor.x), y = clamp01(anchor.y);
    if (x == null || y == null) return null;
    var aspect = (anchor.mapAspect != null && Number.isFinite(Number(anchor.mapAspect)))
      ? Number(anchor.mapAspect)
      : (Number.isFinite(Number(mapAspect)) ? Number(mapAspect) : null);
    return { x: x, y: y, mapAspect: aspect };
  }

  /**
   * 给未标节点一个初值（仅 d1–d3）：
   *  - 已有锚：原样规范化；
   *  - d1：中心；
   *  - d2/d3：用场景现有局部 x/y / 1000 / 800（**初值**，不是世界真值）；
   *  - d4/d5/d6：null（d4 必须作者手工放，d5/d6 不进世界图）。
   */
  function seedAnchor(node, scene, mapAspect) {
    if (!node) return null;
    var existing = normalizeAnchor(node.worldAnchor, mapAspect);
    if (existing) return existing;
    var depth = Number(node.depth);
    if (depth === 1) return { x: 0.5, y: 0.5, mapAspect: Number(mapAspect) || null };
    if (depth === 2 || depth === 3) {
      if (!scene || !Number.isFinite(Number(scene.x)) || !Number.isFinite(Number(scene.y))) return null;
      var x = clamp01(Number(scene.x) / 1000);
      var y = clamp01(Number(scene.y) / 800);
      if (x == null || y == null) return null;
      return { x: x, y: y, mapAspect: Number(mapAspect) || null };
    }
    return null; // d4+ 手工
  }

  /** 是否该进世界图（D-7A API 已过滤；前端再守一层） */
  function isWorldNode(node) {
    var d = Number(node && node.depth);
    return Number.isInteger(d) && d >= 1 && d <= 4;
  }

  var api = { clamp01: clamp01, normalizeAnchor: normalizeAnchor, seedAnchor: seedAnchor, isWorldNode: isWorldNode };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) global.WorldAnchorCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
