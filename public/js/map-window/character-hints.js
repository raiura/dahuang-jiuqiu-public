/**
 * MapCharacterHints · 地图下层角色提示（TD-20261231-UI-FINAL 批 2）
 *
 * 定位：独立前端模块（经典脚本 IIFE，与 character-layer.js / city-view.js 同款）。
 *   - 只消费 MapCharacterLayer 的只读缓存（同一 GET /api/games/:gameId/world-map/characters?saveId=...），
 *     本模块不自行取数、不新增接口、不写 storage、无定时器/轮询；
 *   - 按 locationSceneId 的祖先链（优先复用 SceneRenderer.buildAncestorChain）把可见角色归到子树；
 *   - 区域节点图：给 .map-node 挂「👤N 人」角标；
 *   - 城图 CityView：给 .city-card 挂小头像（最多 3 个）+「N 人」；
 *   - 只统计服务端 visible !== false 的可见角色；玩家角色不由角色接口下发，不画；
 *   - 头像只用服务端 avatarUrl 原值，不猜缩略图 URL；破图经 error 捕获回落首字占位。
 */
(function (root) {
  'use strict';

  var MAX_FACES = 3;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** 组内排序权重：core(0) > important(1) > 其他(2) */
  function importanceRank(imp) {
    var v = String(imp == null ? '' : imp);
    if (v === 'core') return 0;
    if (v === 'important') return 1;
    return 2;
  }

  function sortCharacters(list) {
    if (!Array.isArray(list)) return [];
    return list.slice().sort(function (a, b) {
      var ra = importanceRank(a && a.importance);
      var rb = importanceRank(b && b.importance);
      if (ra !== rb) return ra - rb;
      var an = String((a && a.name) || '');
      var bn = String((b && b.name) || '');
      if (an !== bn) return an < bn ? -1 : 1;
      var ai = String((a && a.id) || '');
      var bi = String((b && b.id) || '');
      return ai < bi ? -1 : (ai > bi ? 1 : 0);
    });
  }

  /** 名字首字（空名回落 ?；数组按字符取，防代理对截断） */
  function avatarInitial(name) {
    var s = String(name == null ? '' : name).trim();
    if (!s) return '?';
    if (typeof Array.from === 'function') {
      var arr = Array.from(s);
      return arr.length ? arr[0] : '?';
    }
    return s.charAt(0);
  }

  /** 头像地址只用服务端原值；空串即无头像（不拼接/不猜缩略图 URL） */
  function resolveAvatarSrc(avatarUrl) {
    return String(avatarUrl == null ? '' : avatarUrl).trim();
  }

  /** 只统计可见角色（沿用服务端 visible 口径，不重算可见性） */
  function visibleCharacters(list) {
    if (!Array.isArray(list)) return [];
    return sortCharacters(list.filter(function (c) {
      return c && c.visible !== false;
    }));
  }

  /** 路径段兜底祖先链（SceneRenderer 缺失时使用；不读父级字段） */
  function pathChain(sceneId) {
    var id = String(sceneId == null ? '' : sceneId);
    if (!id) return [];
    var parts = id.split('/').filter(Boolean);
    var chain = [];
    var cur = '';
    for (var i = 0; i < parts.length; i++) {
      cur = cur ? (cur + '/' + parts[i]) : parts[i];
      chain.push(cur);
    }
    return chain;
  }

  /** 角色所在场景的祖先链（含自身）：优先复用 SceneRenderer 权威祖先链 */
  function chainForScene(scenes, sceneId) {
    if (!sceneId) return [];
    var SR = root.SceneRenderer;
    if (SR && typeof SR.buildAncestorChain === 'function' && Array.isArray(scenes)) {
      try {
        var chain = SR.buildAncestorChain(scenes, String(sceneId));
        if (Array.isArray(chain) && chain.length) {
          return chain.map(function (x) { return String(x); });
        }
      } catch (_) { /* 降级到路径段兜底 */ }
    }
    return pathChain(sceneId);
  }

  /**
   * 子树归位索引（纯函数）：{ sceneId: [可见角色...] }。
   * 每个可见角色按 locationSceneId 的整条祖先链挂入索引 ⇒ 任一节点/卡片按其 sceneId
   * 取到的就是「自身及全部下级场景」的可见角色。
   */
  function buildHintIndex(scenes, characters) {
    var index = {};
    var chars = visibleCharacters(characters);
    chars.forEach(function (c) {
      if (!c.locationSceneId) return;
      var chain = chainForScene(scenes, String(c.locationSceneId));
      var seen = {};
      var cid = c.id == null ? '' : String(c.id);
      chain.forEach(function (id) {
        var key = String(id);
        if (!key || seen[key]) return;
        seen[key] = true;
        if (!index[key]) index[key] = [];
        var dup = false;
        for (var i = 0; i < index[key].length; i++) {
          var x = index[key][i];
          if (x === c || (cid && x && String(x.id) === cid)) { dup = true; break; }
        }
        if (!dup) index[key].push(c);
      });
    });
    Object.keys(index).forEach(function (key) {
      index[key] = sortCharacters(index[key]);
    });
    return index;
  }

  /** 城图卡小头像（最多 MAX_FACES 个）+ 人数；无可见角色返回空串 */
  function cityStripHtml(chars) {
    var list = Array.isArray(chars) ? chars : [];
    if (!list.length) return '';
    var faces = list.slice(0, MAX_FACES);
    var names = list.map(function (c) { return String((c && c.name) || ''); }).join('、');
    var facesHtml = faces.map(function (c) {
      var name = c && c.name ? c.name : '';
      var initial = avatarInitial(name);
      var src = resolveAvatarSrc(c && c.avatarUrl);
      var rank = importanceRank(c && c.importance);
      var cls = 'map-hint-avatar'
        + (rank === 0 ? ' map-hint-core' : (rank === 1 ? ' map-hint-important' : ' map-hint-other'));
      return '<span class="' + cls + '">' +
        '<span class="map-hint-avatar-initial" aria-hidden="true">' + esc(initial) + '</span>' +
        (src ? '<img class="map-hint-avatar-img" src="' + esc(src) + '" alt="" draggable="false">' : '') +
      '</span>';
    }).join('');
    return '<div class="map-hint-city-strip" data-map-hint-count="' + list.length + '" title="' + esc(names) + '">' +
      '<span class="map-hint-avatars">' + facesHtml + '</span>' +
      '<span class="map-hint-city-count">' + list.length + ' 人</span>' +
    '</div>';
  }

  /** 区域节点卡角标「👤N 人」；N<=0 返回空串（不渲染） */
  function nodeBadgeHtml(count) {
    var n = Number(count) || 0;
    if (n <= 0) return '';
    return '<span class="map-hint-node-badge" data-map-hint-node-badge="1" title="此处 ' + n + ' 名可见角色">👤' + n + ' 人</span>';
  }

  // ────────────────────────── 模块状态 ──────────────────────────
  var state = {
    initialized: false,
    canvas: null,
    gameId: '',
    saveId: '',
    view: '',          // '' | 'region' | 'city'
    regionId: '',
    scenes: [],
    chars: [],
    index: {},
    unsub: null,
    docErrorBound: false
  };

  function getCanvas() {
    if (state.canvas) return state.canvas;
    var doc = root.document;
    return doc && typeof doc.getElementById === 'function' ? doc.getElementById('mapCanvas') : null;
  }

  function rebuildIndex() {
    state.index = buildHintIndex(state.scenes, state.chars);
  }

  function removeNodes(list) {
    if (!list || !list.length) return;
    for (var i = list.length - 1; i >= 0; i--) {
      var el = list[i];
      if (!el) continue;
      if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
      } else if (typeof el.remove === 'function') {
        el.remove();
      }
    }
  }

  /** 清掉当前层注入的徽标/头像条（不动节点与卡片自身事件） */
  function clearInjected() {
    var canvas = getCanvas();
    if (!canvas || typeof canvas.querySelectorAll !== 'function') return;
    removeNodes(canvas.querySelectorAll('.map-hint-node-badge'));
    removeNodes(canvas.querySelectorAll('.map-hint-city-strip'));
  }

  function sceneIdOf(el) {
    if (!el) return '';
    if (typeof el.getAttribute === 'function') {
      var a = el.getAttribute('data-scene-id');
      if (a != null) return String(a);
    }
    if (el.dataset && el.dataset.sceneId != null) return String(el.dataset.sceneId);
    return '';
  }

  function appendHtml(el, html, where) {
    if (!el || !html) return;
    if (typeof el.insertAdjacentHTML === 'function') {
      el.insertAdjacentHTML(where || 'beforeend', html);
      return;
    }
    var pos = where || 'beforeend';
    if (pos === 'afterbegin') {
      el.innerHTML = html + (el.innerHTML || '');
    } else {
      el.innerHTML = (el.innerHTML || '') + html;
    }
  }

  function renderRegion() {
    clearInjected();
    var canvas = getCanvas();
    if (!canvas || typeof canvas.querySelectorAll !== 'function') return;
    var nodes = canvas.querySelectorAll('.map-node');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var sid = sceneIdOf(el);
      if (!sid) continue;
      var chars = state.index[sid] || [];
      if (!chars.length) continue;
      appendHtml(el, nodeBadgeHtml(chars.length), 'beforeend');
    }
  }

  function renderCity() {
    clearInjected();
    var canvas = getCanvas();
    if (!canvas || typeof canvas.querySelectorAll !== 'function') return;
    var cards = canvas.querySelectorAll('.city-card');
    for (var i = 0; i < cards.length; i++) {
      var el = cards[i];
      var sid = sceneIdOf(el);
      if (!sid) continue;
      var chars = state.index[sid] || [];
      if (!chars.length) continue;
      var strip = cityStripHtml(chars);
      if (!strip) continue;
      var host = typeof el.querySelector === 'function' ? el.querySelector('.city-card-body') : null;
      if (!host) host = el;
      appendHtml(host, strip, 'afterbegin');
    }
  }

  function renderCurrent() {
    if (state.view === 'region') renderRegion();
    else if (state.view === 'city') renderCity();
  }

  function onLayerData(chars) {
    state.chars = Array.isArray(chars) ? chars.slice() : [];
    rebuildIndex();
    renderCurrent();
  }

  function onDocError(e) {
    var t = e && e.target;
    if (t && t.classList && typeof t.classList.contains === 'function'
      && t.classList.contains('map-hint-avatar-img')) {
      t.style.display = 'none'; // 破图回落首字占位
    }
  }

  function cleanup() {
    if (typeof state.unsub === 'function') {
      try { state.unsub(); } catch (_) { /* noop */ }
    }
    state.unsub = null;
    var doc = root.document;
    if (state.docErrorBound && doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('error', onDocError, true);
    }
    state.docErrorBound = false;
  }

  function init(opts) {
    opts = opts || {};
    cleanup();
    state.canvas = opts.canvas || (root.document && root.document.getElementById
      ? root.document.getElementById('mapCanvas') : null) || null;
    state.gameId = opts.gameId ? String(opts.gameId) : '';
    state.saveId = opts.saveId == null ? '' : String(opts.saveId);
    state.view = '';
    state.regionId = '';
    state.scenes = [];
    state.chars = [];
    state.index = {};
    state.initialized = true;

    var layer = root.MapCharacterLayer;
    if (layer && typeof layer.subscribe === 'function') {
      state.unsub = layer.subscribe(onLayerData);
      if (typeof layer.getCharacters === 'function') {
        state.chars = layer.getCharacters();
      }
    }
    var doc = root.document;
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('error', onDocError, true);
      state.docErrorBound = true;
    }
  }

  /** 开图取 1 次（由 MapCharacterLayer.ensureLoaded 承担单飞与缓存判断；本模块不取数） */
  function ensureLoaded(reason) {
    var layer = root.MapCharacterLayer;
    if (!layer) return;
    if (typeof layer.ensureLoaded === 'function') layer.ensureLoaded(reason || 'open');
    if (typeof layer.getCharacters === 'function') {
      state.chars = layer.getCharacters();
      rebuildIndex();
      renderCurrent();
    }
  }

  function hide() {
    state.view = '';
    state.regionId = '';
    clearInjected();
  }

  function showRegion(ctx) {
    if (!state.initialized) return;
    ctx = ctx || {};
    if (ctx.canvas) state.canvas = ctx.canvas;
    if (Array.isArray(ctx.scenes)) state.scenes = ctx.scenes;
    state.regionId = ctx.regionId ? String(ctx.regionId) : '';
    state.view = 'region';
    rebuildIndex();
    renderRegion();
  }

  function showCity(ctx) {
    if (!state.initialized) return;
    ctx = ctx || {};
    if (ctx.canvas) state.canvas = ctx.canvas;
    if (Array.isArray(ctx.scenes)) state.scenes = ctx.scenes;
    state.view = 'city';
    rebuildIndex();
    renderCity();
  }

  function destroy() {
    cleanup();
    state.initialized = false;
    state.view = '';
    state.regionId = '';
    state.scenes = [];
    state.chars = [];
    state.index = {};
    state.canvas = null;
  }

  var api = {
    init: init,
    ensureLoaded: ensureLoaded,
    showRegion: showRegion,
    showCity: showCity,
    hide: hide,
    destroy: destroy,
    // 纯函数（供 Jest / 其他模块只读复用）
    visibleCharacters: visibleCharacters,
    sortCharacters: sortCharacters,
    chainForScene: chainForScene,
    buildHintIndex: buildHintIndex,
    cityStripHtml: cityStripHtml,
    nodeBadgeHtml: nodeBadgeHtml,
    avatarInitial: avatarInitial,
    resolveAvatarSrc: resolveAvatarSrc,
    importanceRank: importanceRank,
    MAX_FACES: MAX_FACES
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MapCharacterHints = api;
})(typeof window !== 'undefined' ? window : globalThis);
