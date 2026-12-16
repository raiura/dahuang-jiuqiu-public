/**
 * D-7C · 平铺世界图（读面子架构）
 *
 * 雷 2026-10-28 定：A 平铺 d1–d4；d1/d2 锚保留但**世界图隐藏**；只画 depth 3–4 = 28 个。
 * 本文件只负责「把 worldAnchor 投到 canvas」与节点点击；不读库、不写库、不复制层级。
 * 数据源：D-7A GET /api/games/:gameId/world-map（map-window 持有 state.worldMap）。
 */
(function (root) {
  'use strict';

  /** 只选世界图要显示的节点：depth 3–4 且有锚（d1/d2 隐藏，null 不猜） */
  function selectNodes(nodes) {
    if (!Array.isArray(nodes)) return [];
    return nodes.filter(function (n) {
      var d = Number(n && n.depth);
      return Number.isInteger(d) && d >= 3 && d <= 4
        && n.worldAnchor && n.worldAnchor.x != null && n.worldAnchor.y != null;
    });
  }

  /** 0..1 世界锚 → canvas 像素（按 contain 计算的图内矩形；与 background-size:contain 同口径） */
  function project(anchor, cw, ch, mapAspect) {
    var aspect = Number(mapAspect);
    if (!Number.isFinite(aspect) || aspect <= 0) aspect = 1.5;
    var iw = cw, ih = cw / aspect;
    if (ih > ch) { ih = ch; iw = ch * aspect; }
    var ox = (cw - iw) / 2, oy = (ch - ih) / 2;
    return {
      x: ox + Number(anchor.x) * iw,
      y: oy + Number(anchor.y) * ih,
      imageW: iw, imageH: ih, offsetX: ox, offsetY: oy
    };
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  /**
   * 渲染平铺世界图
   * @param {Object} opts
   * @param {HTMLElement} opts.canvas
   * @param {Array} opts.nodes world-map nodes
   * @param {Array} opts.scenes 全场景（补 sidebar 需要的字段）
   * @param {String} opts.currentSceneId
   * @param {Function} opts.onSelect (scene) => void
   * @param {Number} opts.mapAspect
   */
  function render(opts) {
    var o = opts || {};
    var canvas = o.canvas;
    if (!canvas) return 0;
    var scenes = Array.isArray(o.scenes) ? o.scenes : [];
    var byId = new Map(scenes.map(function (s) { return [s.sceneId, s]; }));
    var list = selectNodes(o.nodes);
    var cw = canvas.clientWidth || canvas.offsetWidth || 0;
    var ch = canvas.clientHeight || canvas.offsetHeight || 0;
    if (!cw || !ch) return 0;
    canvas.innerHTML = '';

    list.forEach(function (n) {
      var p = project(n.worldAnchor, cw, ch, o.mapAspect);
      var scene = byId.get(n.sceneId) || {
        sceneId: n.sceneId, sceneName: n.sceneName, parentRef: n.parentRef,
        depth: n.depth, worldAnchor: n.worldAnchor
      };
      var el = document.createElement('div');
      // ★P1-1（D-7C 反核）：不挂 `.map-node`（否则吃旧节点大卡样式，28 点互相遮挡）；
      //   改用 `.flat-world-node`，refreshCanvasStyles 的查询已扩到它。
      el.className = 'scene-node flat-world-node flat-depth' + n.depth
        + (n.sceneId === o.currentSceneId ? ' current-location' : '');
      el.dataset.sceneId = n.sceneId;
      el.style.position = 'absolute';
      el.style.left = p.x + 'px';
      el.style.top = p.y + 'px';
      el.style.transform = 'translate(-50%,-50%)';
      el.style.zIndex = n.depth === 4 ? 4 : 3;   // d4 盖 d3；不再 inline=3 覆盖 CSS level4
      el.style.cursor = 'pointer';
      el.innerHTML = '<div class="map-node-icon">' + (n.depth === 3 ? '⛰️' : '🏯') + '</div>'
        + '<div class="map-node-name">' + esc(n.sceneName || n.sceneId) + '</div>'
        + (n.hasChildren ? '<div class="map-node-enter-hint">点击查看 ›</div>' : '')
        + (n.sceneId === o.currentSceneId ? '<div class="current-marker"></div>' : '');
      el.addEventListener('click', function (e) {
        e.stopPropagation();
        if (typeof o.onSelect === 'function') o.onSelect(scene);
      });
      canvas.appendChild(el);
    });
    return list.length;
  }

  var api = { selectNodes: selectNodes, project: project, render: render };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.FlatWorldMap = api;
})(typeof window !== 'undefined' ? window : globalThis);
