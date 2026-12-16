/**
 * D-7B · 世界锚标点器（作者面子架构）
 *
 * 设计原则（雷 2026-10-28）：
 *   - 讨巧：不新造后端写口——复用 EditorAPI.updateScene（PUT /api/scenes/detail/:id）；
 *   - 不重复轮子：复用 core/api 认证、scene-editor 的 state/API、D-7A world-map 读口；
 *   - 分离子架构：本文件只在 world-anchor-editor.html 里跑，不塞进 map-window / scene-editor 主流程；
 *   - 留痕：保存由后端 PUT 探针 `D7B-世界锚-写` 记录；页面状态栏显示。
 *
 * 只写 worldAnchor；不改 x/y、不改距离/边、不改 NPC 认知。
 */
(function () {
  'use strict';

  var Core = window.WorldAnchorCore;
  var gameId = '';
  var mapAspect = 1.5;
  var sceneMap = new Map();
  var nodes = [];
  var pendingSceneId = null;
  var dragging = null;
  var dirty = false;

  var $ = function (id) { return document.getElementById(id); };
  var stage = $('stage'), stageWrap = $('stageWrap'), bg = $('bg'), nodeLayer = $('nodeLayer');
  var statusEl = $('status'), unplacedList = $('unplacedList'), allList = $('allList');

  function status(text, isError) {
    statusEl.textContent = text || '';
    statusEl.style.color = isError ? '#e08a8a' : '';
  }

  function resolveGameId() {
    var q = new URLSearchParams(window.location.search);
    var raw = q.get('id') || q.get('gameId') || '';
    if (!raw) {
      try {
        var keys = (window.APP_CONFIG && window.APP_CONFIG.KEYS) || {};
        raw = localStorage.getItem(keys.CURRENT_GAME_ID || 'galgame_current_game_id') || '';
      } catch (_) { raw = ''; }
    }
    return raw;
  }

  function fetchJson(url) {
    var headers = {};
    try { if (typeof getAuthHeadersSafe === 'function') headers = getAuthHeadersSafe(); } catch (_) { /* noop */ }
    return fetch(url, { headers: headers }).then(function (r) { return r.json(); });
  }

  function loadImage(url) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = url;
    });
  }

  function layoutStage() {
    var r = stageWrap.getBoundingClientRect();
    var maxW = Math.max(320, r.width - 28);
    var maxH = Math.max(220, r.height - 28);
    var w = maxW, h = w / (mapAspect || 1.5);
    if (h > maxH) { h = maxH; w = h * (mapAspect || 1.5); }
    stage.style.width = Math.round(w) + 'px';
    stage.style.height = Math.round(h) + 'px';
  }

  function pointFromEvent(e) {
    var r = stage.getBoundingClientRect();
    var x = Core.clamp01((e.clientX - r.left) / r.width);
    var y = Core.clamp01((e.clientY - r.top) / r.height);
    if (x == null || y == null) return null;
    return { x: x, y: y };
  }

  function render() {
    nodeLayer.innerHTML = '';
    nodes.forEach(function (n) {
      if (!n.anchor) return;
      var el = document.createElement('div');
      el.className = 'wnode d' + n.depth + (n.sceneId === pendingSceneId ? ' selected' : '');
      el.dataset.sceneId = n.sceneId;
      el.style.left = (n.anchor.x * 100).toFixed(3) + '%';
      el.style.top = (n.anchor.y * 100).toFixed(3) + '%';
      el.title = n.sceneName + ' · ' + (n.type || '') + ' · ' + (n.anchor.x.toFixed(3) + ',' + n.anchor.y.toFixed(3));
      el.innerHTML = '<span class="dot"></span>' + escapeHtml(n.sceneName || n.sceneId);
      el.addEventListener('pointerdown', function (e) { startDrag(e, n, el); });
      nodeLayer.appendChild(el);
    });

    var unplaced = nodes.filter(function (n) { return !n.anchor; });
    unplacedList.innerHTML = unplaced.length
      ? unplaced.map(function (n) {
        return '<div class="item unplaced" data-id="' + escapeAttr(n.sceneId) + '">'
          + '<span>' + escapeHtml(n.sceneName || n.sceneId) + '</span><span class="tag">d' + n.depth + '</span></div>';
      }).join('')
      : '<div class="hint">全部已放置（30/30）</div>';
    Array.prototype.forEach.call(unplacedList.querySelectorAll('.item'), function (el) {
      el.addEventListener('click', function () { selectPending(el.dataset.id); });
    });

    allList.innerHTML = nodes.map(function (n) {
      return '<div class="item ' + (n.anchor ? '' : 'unplaced') + '" data-id="' + escapeAttr(n.sceneId) + '">'
        + '<span>' + escapeHtml(n.sceneName || n.sceneId) + '</span>'
        + '<span class="tag">d' + n.depth + (n.anchor ? ' ✓' : ' ·') + '</span></div>';
    }).join('');
    Array.prototype.forEach.call(allList.querySelectorAll('.item'), function (el) {
      el.addEventListener('click', function () { selectPending(el.dataset.id); });
    });
    status(dirty ? '有未保存改动；点「保存全部」' : '就绪');
  }

  function selectPending(sceneId) {
    pendingSceneId = sceneId;
    var n = nodes.find(function (x) { return x.sceneId === sceneId; });
    if (n && n.anchor) {
      // 已放置：选中并提示可拖
      render();
      status('已选中「' + (n.sceneName || n.sceneId) + '」——可直接拖；或点地图改位置');
    } else {
      render();
      status('点地图为「' + (n ? (n.sceneName || n.sceneId) : sceneId) + '」落点');
    }
  }

  function startDrag(e, n, el) {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = { node: n, el: el };
    el.classList.add('dragging');
    el.setPointerCapture && el.setPointerCapture(e.pointerId);
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragUp, { once: true });
  }

  function onDragMove(e) {
    if (!dragging) return;
    var p = pointFromEvent(e);
    if (!p) return;
    dragging.node.anchor = { x: p.x, y: p.y, mapAspect: mapAspect };
    dragging.el.style.left = (p.x * 100).toFixed(3) + '%';
    dragging.el.style.top = (p.y * 100).toFixed(3) + '%';
    dirty = true;
  }

  function onDragUp() {
    window.removeEventListener('pointermove', onDragMove);
    if (!dragging) return;
    var n = dragging.node;
    dragging.el.classList.remove('dragging');
    dragging = null;
    if (n && n.anchor) saveNode(n);
  }

  function onStageClick(e) {
    if (!pendingSceneId) return;
    var p = pointFromEvent(e);
    if (!p) return;
    var n = nodes.find(function (x) { return x.sceneId === pendingSceneId; });
    if (!n) return;
    n.anchor = { x: p.x, y: p.y, mapAspect: mapAspect };
    pendingSceneId = null;
    dirty = true;
    render();
    saveNode(n);
  }

  async function saveNode(n) {
    if (!n || !n.anchor) return;
    var scene = sceneMap.get(n.sceneId);
    if (!scene) { status('找不到场景记录：' + n.sceneId, true); return; }
    status('保存「' + (n.sceneName || n.sceneId) + '」…');
    try {
      var res = await EditorAPI.updateScene(scene._id || n.sceneId, {
        worldAnchor: {
          x: Number(n.anchor.x.toFixed(6)),
          y: Number(n.anchor.y.toFixed(6)),
          mapAspect: Number((n.anchor.mapAspect || mapAspect).toFixed(6))
        }
      });
      if (!res || res.success === false) throw new Error((res && res.message) || '保存失败');
      if (res.data && res.data.worldAnchor) n.anchor = Core.normalizeAnchor(res.data.worldAnchor, mapAspect) || n.anchor;
      dirty = false;
      status('已保存「' + (n.sceneName || n.sceneId) + '」');
    } catch (err) {
      status('保存失败：' + (err && err.message ? err.message : String(err)), true);
    }
  }

  async function saveAll() {
    var placed = nodes.filter(function (n) { return n.anchor; });
    if (!placed.length) { status('没有可保存的锚点'); return; }
    status('保存全部 ' + placed.length + ' 个…');
    for (var i = 0; i < placed.length; i++) {
      // 逐个保存，避免并发写同一文档；失败即停
      try {
        var scene = sceneMap.get(placed[i].sceneId);
        var res = await EditorAPI.updateScene(scene._id || placed[i].sceneId, {
          worldAnchor: {
            x: Number(placed[i].anchor.x.toFixed(6)),
            y: Number(placed[i].anchor.y.toFixed(6)),
            mapAspect: Number((placed[i].anchor.mapAspect || mapAspect).toFixed(6))
          }
        });
        if (!res || res.success === false) throw new Error((res && res.message) || '保存失败');
      } catch (err) {
        status('第 ' + (i + 1) + '/' + placed.length + ' 个保存失败：' + (err.message || err), true);
        return;
      }
    }
    dirty = false;
    status('已保存全部 ' + placed.length + ' 个锚点');
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function escapeAttr(s) { return escapeHtml(s).replace(/'/g, '&#39;'); }

  async function init() {
    gameId = resolveGameId();
    if (!gameId) { status('缺少 gameId：请用 ?id=<gameId> 打开', true); return; }
    state.gameId = gameId;
    status('加载场景/世界图…');
    var scenesRes = null;
    try { scenesRes = await EditorAPI.getScenes(gameId); } catch (e) { scenesRes = null; }
    var scenes = (scenesRes && scenesRes.data) || [];
    sceneMap = new Map(scenes.map(function (s) { return [s.sceneId, s]; }));
    var root = scenes.find(function (s) { return s && (s.sceneId === 'dahuang' || !s.parentRef); }) || null;
    var bgUrl = root && root.backgroundCG && root.backgroundCG.levelView || '';

    if (bgUrl) {
      var img = await loadImage(bgUrl);
      if (img && img.naturalWidth && img.naturalHeight) {
        mapAspect = img.naturalWidth / img.naturalHeight;
        bg.src = bgUrl;
      } else {
        status('世界底图加载失败（只读 API 仍可保存）', true);
      }
    } else {
      status('根场景无世界底图（只读 API 仍可保存）', true);
    }
    stage.style.aspectRatio = String(mapAspect);
    layoutStage();

    var wm = await fetchJson('/api/games/' + encodeURIComponent(gameId) + '/world-map');
    if (!wm || wm.success === false || !wm.data) { status('world-map 读取失败', true); return; }
    nodes = (wm.data.nodes || []).filter(Core.isWorldNode).map(function (n) {
      return Object.assign({}, n, {
        anchor: Core.seedAnchor(n, sceneMap.get(n.sceneId), mapAspect)
      });
    });
    if (!nodes.length) { status('world-map 无 d1–d4 节点', true); return; }
    render();
    window.addEventListener('resize', layoutStage);
    stage.addEventListener('click', onStageClick);
    status('就绪：' + nodes.filter(function (n) { return n.anchor; }).length + '/' + nodes.length + ' 已放置');
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('reloadBtn').addEventListener('click', function () {
      if (dirty && !window.confirm('有未保存改动，确定重载？')) return;
      window.location.reload();
    });
    $('saveAllBtn').addEventListener('click', saveAll);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { pendingSceneId = null; render(); }
    });
    init().catch(function (e) { status('初始化失败：' + (e && e.message ? e.message : e), true); });
  });
})();
