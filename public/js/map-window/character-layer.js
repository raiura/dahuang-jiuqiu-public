/**
 * MapCharacterLayer · 大地图角色层（TD-20261230-MAP-CHARACTER-LAYER-3）
 *
 * 定位：地图窗口内的独立角色层（经典脚本 IIFE/UMD，与 flat-world-map.js / city-view.js 同款）。
 *   - 挂载 #mapCharacterLayer（#mapCanvas 的兄弟层，静态容器见 map-window.html）；
 *   - 只消费批1 只读接口 GET /api/games/:gameId/world-map/characters?saveId=...；
 *   - 只读服务端下发的 visible / anchor / anchorState，前端不重算可见性或上溯；
 *   - 复用 window.FlatWorldMap.project 同一套 contain 投影；
 *   - 事件驱动（懒取 + 单飞合并），无轮询、无定时器；
 *   - 无头像首字占位、img onerror 回落；未定锚区不丢人；同锚多人聚合 + 点击名单。
 */
(function (root) {
  'use strict';

  var MAX_VISIBLE_FACES = 3;   // 1–3 人显示头像；>3 显示前 3 头像 + 计数气泡
  var CLUSTER_LIFT = 32;       // 簇底边离锚点上抬 px（28–36 内，Q-M3-3）

  var IMPORTANCE_LABEL = { core: '核心', important: '重要', background: '背景', auto: '其他' };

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

  function importanceLabel(imp) {
    return IMPORTANCE_LABEL[String(imp == null ? '' : imp)] || '其他';
  }

  /** 显示来源：showOnWorldMap === true 才算手动；false 服务端已不返回；未设置按默认 */
  function displaySourceLabel(showOnWorldMap) {
    return showOnWorldMap === true ? '手动显示' : '默认显示';
  }

  /** 名字首字（空名回落 ?；用数组按字符取，防代理对截断） */
  function avatarInitial(name) {
    var s = String(name == null ? '' : name).trim();
    if (!s) return '?';
    if (typeof Array.from === 'function') {
      var arr = Array.from(s);
      return arr.length ? arr[0] : '?';
    }
    return s.charAt(0);
  }

  /** 头像地址只用服务端原值；空串即无头像（不拼接/不猜缩略图 URL，Q-M3-5） */
  function resolveAvatarSrc(avatarUrl) {
    return String(avatarUrl == null ? '' : avatarUrl).trim();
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

  function isValidAnchor(a) {
    if (!a || typeof a !== 'object') return false;
    if (a.x == null || a.y == null) return false;
    var x = Number(a.x);
    var y = Number(a.y);
    return Number.isFinite(x) && Number.isFinite(y);
  }

  /** 按锚点分组；anchor 无效（null/非数）进 unanchored，不丢人 */
  function splitByAnchor(list) {
    var byKey = {};
    var order = [];
    var unanchored = [];
    (Array.isArray(list) ? list : []).forEach(function (c) {
      if (!c || c.visible === false) return;
      if (!isValidAnchor(c.anchor)) { unanchored.push(c); return; }
      var ax = Number(c.anchor.x);
      var ay = Number(c.anchor.y);
      var key = c.anchorSceneId
        ? String(c.anchorSceneId)
        : ('anchor:' + ax.toFixed(6) + ',' + ay.toFixed(6));
      if (!byKey[key]) {
        byKey[key] = {
          key: key,
          anchorSceneId: c.anchorSceneId ? String(c.anchorSceneId) : null,
          anchor: { x: ax, y: ay },
          characters: []
        };
        order.push(key);
      }
      byKey[key].characters.push(c);
    });
    var groups = order.map(function (k) {
      var g = byKey[k];
      g.characters = sortCharacters(g.characters);
      return g;
    }).sort(function (a, b) {
      return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0);
    });
    return { groups: groups, unanchored: sortCharacters(unanchored) };
  }

  /**
   * 防簇重叠（纯函数）：输入按序 [{cx, cy, w, h, pinY}]，返回同序 [{cx, cy}]。
   * 竖向从上到下处理；优先横向让位（取更近且不出界的一侧）；横向无处可让时下移，
   * 但簇底仍保持在锚点上方（pinY - 4）。投影与分组不在此处改动。
   */
  function resolveClusterCollisions(items, cw) {
    var list = Array.isArray(items) ? items : [];
    var gap = 6;
    var placed = [];
    var out = list.map(function (it) { return { cx: it.cx, cy: it.cy }; });
    var order = list.map(function (it, idx) { return idx; }).sort(function (a, b) {
      var ia = list[a], ib = list[b];
      return (ia.cy !== ib.cy) ? (ia.cy - ib.cy) : (ia.cx - ib.cx);
    });
    order.forEach(function (idx) {
      var it = list[idx];
      var res = out[idx];
      if (it.w > 0) {
        for (var guard = 0; guard < 8; guard++) {
          var hit = null;
          for (var k = 0; k < placed.length; k++) {
            var q = placed[k];
            var hGap = (it.w + q.w) / 2 + gap;
            var vOverlap = (res.cy - it.h) < (q.cy + gap) && res.cy > (q.cy - q.h - gap);
            if (vOverlap && Math.abs(res.cx - q.cx) < hGap) { hit = q; break; }
          }
          if (!hit) break;
          var halfGap = (it.w + hit.w) / 2 + gap;
          var minCx = it.w / 2 + gap;
          var maxCx = cw - it.w / 2 - gap;
          var rightCx = hit.cx + halfGap;
          var leftCx = hit.cx - halfGap;
          var cand = [];
          if (rightCx <= maxCx) cand.push(rightCx);
          if (leftCx >= minCx) cand.push(leftCx);
          if (!cand.length) {
            var pinY = (typeof it.pinY === 'number') ? it.pinY : res.cy + it.h + CLUSTER_LIFT;
            var down = Math.min(hit.cy + it.h + gap, pinY - 4);
            if (down > res.cy) { res.cy = down; continue; }
            break;
          }
          cand.sort(function (a, b) { return Math.abs(a - res.cx) - Math.abs(b - res.cx); });
          res.cx = cand[0];
        }
      }
      placed.push({ cx: res.cx, cy: res.cy, w: it.w || 1, h: it.h });
    });
    return out;
  }

  function buildCharactersUrl(gameId, saveId) {
    return '/api/games/' + encodeURIComponent(String(gameId == null ? '' : gameId)) +
      '/world-map/characters?saveId=' + encodeURIComponent(saveId == null ? '' : String(saveId));
  }

  function buildHeaders(token) {
    return token ? { 'Authorization': 'Bearer ' + token } : {};
  }

  // ────────────────────────── 模块状态 ──────────────────────────
  var state = {
    initialized: false,
    visible: false,
    canvas: null,
    rootEl: null,
    gameId: '',
    saveId: '',
    ctx: null,
    characters: [],
    hasData: false,
    rendered: false,
    groups: [],
    unanchored: [],
    openGroupKey: '',
    unanchoredOpen: false,
    inFlight: false,
    pendingRefresh: false,
    requestSeq: 0,
    listeners: [],
    ro: null
  };

  function readToken() {
    try {
      if (typeof root.getToken === 'function') {
        var t = root.getToken();
        if (t) return t;
      }
      var ls = root.localStorage;
      if (!ls) return '';
      var key = (root.APP_CONFIG && root.APP_CONFIG.KEYS && root.APP_CONFIG.KEYS.TOKEN) || 'galgame_token';
      return ls.getItem(key) || '';
    } catch (_) {
      return '';
    }
  }

  function canvasSize() {
    var c = state.canvas || (state.ctx && state.ctx.canvas) || null;
    var cw = c ? (c.clientWidth || c.offsetWidth || 0) : 0;
    var ch = c ? (c.clientHeight || c.offsetHeight || 0) : 0;
    return { cw: cw, ch: ch };
  }

  function avatarHtml(c, extraClass) {
    var name = c && c.name ? c.name : '';
    var initial = avatarInitial(name);
    var src = resolveAvatarSrc(c && c.avatarUrl);
    var rank = importanceRank(c && c.importance);
    var cls = 'map-character-avatar'
      + (rank === 0 ? ' map-character-core' : (rank === 1 ? ' map-character-important' : ' map-character-other'))
      + (extraClass ? ' ' + extraClass : '');
    return '<span class="' + cls + '">' +
      '<span class="map-character-avatar-initial" aria-hidden="true">' + esc(initial) + '</span>' +
      (src ? '<img class="map-character-avatar-img" src="' + esc(src) + '" alt="" draggable="false">' : '') +
    '</span>';
  }

  function clusterHtml(group, idx) {
    var chars = group.characters;
    var isSingle = chars.length === 1;
    var faces = isSingle ? chars : chars.slice(0, MAX_VISIBLE_FACES);
    var extra = chars.length - faces.length;
    var facesHtml = faces.map(function (c) {
      return avatarHtml(c, isSingle ? 'map-character-large' : '');
    }).join('');
    var badge = extra > 0
      ? '<span class="map-character-count-badge" aria-label="还有 ' + extra + ' 人">+' + extra + '</span>'
      : '';
    var names = chars.map(function (c) { return String((c && c.name) || ''); }).join('、');
    var cls = 'map-character-cluster'
      + (isSingle ? ' map-character-single' : (chars.length > MAX_VISIBLE_FACES ? ' map-character-overflow' : ' map-character-multi'));
    return '<div class="' + cls + '" data-map-character-group="' + idx + '">' +
      '<button type="button" class="map-character-cluster-btn" data-map-character-group-btn="' + idx + '"' +
        ' title="' + esc(names) + '" aria-label="' + esc(names + '（' + chars.length + ' 人）') + '">' +
        facesHtml + badge +
      '</button>' +
    '</div>';
  }

  function sceneNameOf(sceneId) {
    if (!sceneId) return '';
    var scenes = state.ctx && Array.isArray(state.ctx.scenes) ? state.ctx.scenes : [];
    for (var i = 0; i < scenes.length; i++) {
      if (scenes[i] && String(scenes[i].sceneId) === String(sceneId)) {
        return scenes[i].sceneName || '';
      }
    }
    var nodes = state.ctx && state.ctx.worldMap && Array.isArray(state.ctx.worldMap.nodes)
      ? state.ctx.worldMap.nodes : [];
    for (var j = 0; j < nodes.length; j++) {
      if (nodes[j] && String(nodes[j].sceneId) === String(sceneId)) {
        return nodes[j].sceneName || '';
      }
    }
    return '';
  }

  function rosterItemHtml(c) {
    var loc = c.locationSceneName || c.locationSceneId || '未知位置';
    var imp = String(c.importance == null ? '' : c.importance) || 'auto';
    return '<div class="map-character-roster-item" data-character-id="' + esc(c.id || '') + '">' +
      avatarHtml(c) +
      '<div class="map-character-roster-info">' +
        '<div class="map-character-roster-name">' + esc(c.name || '未名') +
          '<span class="map-character-importance map-character-' + esc(imp) + '">' + esc(importanceLabel(c.importance)) + '</span>' +
        '</div>' +
        '<div class="map-character-roster-loc" title="' + esc(loc) + '">📍 ' + esc(loc) + '</div>' +
        '<div class="map-character-roster-src">' + esc(displaySourceLabel(c.showOnWorldMap)) + '</div>' +
      '</div>' +
    '</div>';
  }

  function rosterHtml(group) {
    var title = sceneNameOf(group.anchorSceneId) || '同位置角色';
    return '<div class="map-character-roster" role="dialog" aria-label="' + esc(title + ' 角色名单') + '">' +
      '<div class="map-character-roster-title">' + esc(title) + ' · ' + group.characters.length + ' 人</div>' +
      '<div class="map-character-roster-list">' +
        group.characters.map(rosterItemHtml).join('') +
      '</div>' +
    '</div>';
  }

  function unanchoredHtml(unanchored) {
    if (!unanchored.length) return '';
    var expanded = !!state.unanchoredOpen;
    var items = '';
    if (expanded) {
      items = '<div class="map-character-unanchored-list">' + unanchored.map(function (c) {
        var loc = c.locationSceneName || c.locationSceneId || '未知位置';
        return '<div class="map-character-unanchored-item" data-character-id="' + esc(c.id || '') + '">' +
          avatarHtml(c, 'map-character-small') +
          '<div class="map-character-unanchored-info">' +
            '<div class="map-character-unanchored-name">' + esc(c.name || '未名') + '</div>' +
            '<div class="map-character-unanchored-loc" title="' + esc(loc) + '">' + esc(loc) + '</div>' +
          '</div>' +
        '</div>';
      }).join('') + '</div>';
    }
    return '<div class="map-character-unanchored" data-map-character-unanchored="1">' +
      '<button type="button" class="map-character-unanchored-toggle" data-map-character-unanchored-toggle="1"' +
        ' aria-expanded="' + (expanded ? 'true' : 'false') + '">未定锚 ' + unanchored.length + '</button>' +
      items +
    '</div>';
  }

  function positionRoster(openInfo, size) {
    var el = state.rootEl && state.rootEl.querySelector('.map-character-roster');
    if (!el) return;
    var w = el.offsetWidth || 240;
    var h = el.offsetHeight || 160;
    var left = openInfo.cx + 28;
    if (left + w > size.cw - 8) left = openInfo.cx - 28 - w;
    if (left < 8) left = 8;
    if (left + w > size.cw - 8) left = Math.max(8, size.cw - w - 8);
    var top = openInfo.cy - openInfo.h;
    if (top < 8) top = 8;
    if (top + h > size.ch - 8) top = Math.max(8, size.ch - h - 8);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  /** 按当前尺寸/投影只重排位置，不取数。
   *  相邻锚点（如落星剑宗与下属星落镇仅距 ~22px）的簇同一竖列会互相盖住，
   *  故发生重叠时做最小横向让位，并用斜引线仍指向原锚点（不重新分组、不改投影）。 */
  function applyPositions() {
    if (!state.rootEl || !state.visible) return;
    var size = canvasSize();
    if (!size.cw || !size.ch) return;
    var Flat = root.FlatWorldMap;
    if (!Flat || typeof Flat.project !== 'function') return;
    var ctx = state.ctx || {};
    var worldMap = ctx.worldMap || null;
    var mapAspect = worldMap ? worldMap.mapAspect : undefined;
    var items = [];
    for (var i = 0; i < state.groups.length; i++) {
      var g = state.groups[i];
      var p = Flat.project(g.anchor, size.cw, size.ch, mapAspect);
      var cluster = state.rootEl.querySelector('[data-map-character-group="' + i + '"]');
      var h = cluster ? (cluster.offsetHeight || 44) : 44;
      var w = cluster ? (cluster.offsetWidth || 0) : 0;
      var cy = p.y - CLUSTER_LIFT;
      if (cy - h < 4) cy = h + 4;
      items.push({ i: i, g: g, p: p, w: w, h: h, cx: p.x, cy: cy });
    }
    var resolved = resolveClusterCollisions(items.map(function (it) {
      return { cx: it.cx, cy: it.cy, w: it.w, h: it.h, pinY: it.p.y };
    }), size.cw);
    for (var r = 0; r < items.length; r++) {
      items[r].cx = resolved[r].cx;
      items[r].cy = resolved[r].cy;
    }
    var openInfo = null;
    for (var j = 0; j < items.length; j++) {
      var it2 = items[j];
      var g2 = it2.g;
      var p2 = it2.p;
      var cluster2 = state.rootEl.querySelector('[data-map-character-group="' + it2.i + '"]');
      var stem = state.rootEl.querySelector('[data-map-character-stem="' + it2.i + '"]');
      var pin = state.rootEl.querySelector('[data-map-character-pin="' + it2.i + '"]');
      if (cluster2) {
        cluster2.style.left = it2.cx + 'px';
        cluster2.style.top = it2.cy + 'px';
      }
      if (pin) {
        pin.style.left = p2.x + 'px';
        pin.style.top = p2.y + 'px';
      }
      if (stem) {
        var dx = it2.cx - p2.x;
        var dy = p2.y - it2.cy;
        if (dy > 0.5) {
          var len = Math.sqrt(dx * dx + dy * dy);
          stem.style.left = p2.x + 'px';
          stem.style.top = (p2.y - len) + 'px';
          stem.style.height = len + 'px';
          stem.style.transformOrigin = '50% 100%';
          stem.style.transform = 'translateX(-50%) rotate(' + Math.atan2(dx, dy) + 'rad)';
        } else {
          stem.style.left = p2.x + 'px';
          stem.style.top = Math.min(it2.cy, p2.y) + 'px';
          stem.style.height = Math.max(2, Math.abs(p2.y - it2.cy)) + 'px';
          stem.style.transformOrigin = '';
          stem.style.transform = '';
        }
      }
      if (g2.key === state.openGroupKey && cluster2) {
        openInfo = { cx: it2.cx, cy: it2.cy, h: it2.h };
      }
    }
    if (openInfo) positionRoster(openInfo, size);
  }

  /** 用缓存数据重建 DOM（不取数） */
  function rebuild() {
    if (!state.rootEl) return;
    if (!state.visible || !state.hasData) {
      state.rootEl.innerHTML = '';
      state.groups = [];
      state.unanchored = [];
      state.rendered = false;
      return;
    }
    var split = splitByAnchor(state.characters);
    state.groups = split.groups;
    state.unanchored = split.unanchored;
    var html = '';
    split.groups.forEach(function (g, i) {
      html += '<div class="map-character-stem" data-map-character-stem="' + i + '"></div>' +
        '<div class="map-character-pin" data-map-character-pin="' + i + '"></div>' +
        clusterHtml(g, i);
    });
    html += unanchoredHtml(split.unanchored);
    var openGroup = null;
    for (var i = 0; i < split.groups.length; i++) {
      if (split.groups[i].key === state.openGroupKey) { openGroup = split.groups[i]; break; }
    }
    if (!openGroup) state.openGroupKey = '';
    if (openGroup) html += rosterHtml(openGroup);
    state.rootEl.innerHTML = html;
    state.rendered = true;
    applyPositions();
  }

  // ────────────────────────── 取数（事件驱动） ──────────────────────────
  function notifyListeners() {
    var list = state.listeners || [];
    for (var i = 0; i < list.length; i++) {
      try { list[i](state.characters); } catch (_) { /* noop */ }
    }
  }

  /** 订阅角色数据更新（批 2 hints 模块消费缓存；返回取消订阅函数） */
  function subscribe(fn) {
    if (typeof fn !== 'function') return function () {};
    state.listeners.push(fn);
    return function () {
      var idx = state.listeners.indexOf(fn);
      if (idx >= 0) state.listeners.splice(idx, 1);
    };
  }

  function getCharacters() {
    return Array.isArray(state.characters) ? state.characters.slice() : [];
  }

  /** 进入地图首屏取 1 次（无数据且无在途才发；切层复用缓存） */
  function ensureLoaded(reason) {
    if (!state.initialized || !state.gameId) return;
    if (state.hasData || state.inFlight) return;
    requestCharacters(reason || 'ensure');
  }

  function flushPending() {
    if (!state.pendingRefresh) return;
    state.pendingRefresh = false;
    if (!state.initialized) return;
    requestCharacters('merged');
  }

  function requestCharacters(reason) {
    if (!state.initialized || !state.gameId) return;
    if (state.inFlight) { state.pendingRefresh = true; return; }
    var fetchFn = root.fetch || (typeof fetch === 'function' ? fetch : null);
    if (typeof fetchFn !== 'function') {
      console.warn('[MapCharacterLayer] fetch 不可用，角色层降级为空层');
      return;
    }
    var seq = ++state.requestSeq;
    state.inFlight = true;
    var url = buildCharactersUrl(state.gameId, state.saveId);
    var headers = buildHeaders(readToken());
    var done = function (ok, data, err) {
      if (seq !== state.requestSeq) return; // 递增序号丢弃过期响应
      state.inFlight = false;
      if (!ok) {
        console.warn('[MapCharacterLayer] 角色层取数失败（保留上次数据/空层，不重试）:', err && err.message ? err.message : err);
        flushPending();
        return;
      }
      state.characters = sortCharacters(data.filter(function (c) { return c && c.visible !== false; }));
      state.hasData = true;
      notifyListeners();
      if (state.visible) rebuild();
      flushPending();
    };
    var p;
    try {
      p = fetchFn(url, { headers: headers });
    } catch (e) {
      done(false, null, e);
      return;
    }
    Promise.resolve(p).then(function (res) {
      if (!res || typeof res.json !== 'function') throw new Error('响应无效');
      return res.json();
    }).then(function (body) {
      if (seq !== state.requestSeq) return;
      if (!body || body.success === false || !body.data || !Array.isArray(body.data.characters)) {
        done(false, null, new Error('payload 无效'));
        return;
      }
      done(true, body.data.characters, null);
    }).catch(function (err) {
      done(false, null, err);
    });
  }

  // ────────────────────────── 生命周期 ──────────────────────────
  function syncLayout(ctx) {
    if (!state.initialized) return;
    if (ctx) {
      state.ctx = {
        canvas: ctx.canvas || state.canvas,
        worldMap: ctx.worldMap || (state.ctx && state.ctx.worldMap) || null,
        scenes: Array.isArray(ctx.scenes) ? ctx.scenes : ((state.ctx && state.ctx.scenes) || [])
      };
      if (state.ctx.canvas) state.canvas = state.ctx.canvas;
    }
    if (!state.visible || !state.rootEl) return;
    if (!state.hasData || !state.rendered) {
      if (state.hasData) rebuild();
      return;
    }
    applyPositions();
  }

  function show(ctx) {
    if (!state.initialized || !state.rootEl) return;
    if (ctx) {
      state.ctx = {
        canvas: ctx.canvas || state.canvas,
        worldMap: ctx.worldMap || null,
        scenes: Array.isArray(ctx.scenes) ? ctx.scenes : []
      };
      if (state.ctx.canvas) state.canvas = state.ctx.canvas;
    }
    if (!state.ctx || !state.ctx.worldMap || !Array.isArray(state.ctx.worldMap.nodes)) return;
    if (!root.FlatWorldMap || typeof root.FlatWorldMap.project !== 'function') return;
    var wasHidden = !state.visible;
    state.visible = true;
    state.rootEl.classList.remove('map-character-hidden');
    if (wasHidden) {
      if (!state.hasData && !state.inFlight) {
        requestCharacters('open');
      } else if (state.hasData) {
        rebuild();
      }
    } else {
      syncLayout();
    }
  }

  function refresh(reason) {
    // TD-20261231-UI-FINAL 批 2：取数门放宽为「开图取 1 次 + 事件刷新 + 切层复用缓存」，
    //   非 world 层（区域节点图/城图）同样随事件刷新；仍单飞合并、无轮询、无定时器。
    if (!state.initialized) return;
    requestCharacters(reason || 'refresh');
  }

  function hide() {
    if (!state.initialized) return;
    state.visible = false;
    state.openGroupKey = '';
    state.rendered = false;
    state.groups = [];
    state.unanchored = [];
    if (state.rootEl) {
      state.rootEl.classList.add('map-character-hidden');
      state.rootEl.innerHTML = '';
    }
  }

  // ────────────────────────── DOM 事件 ──────────────────────────
  function onRootClick(e) {
    var t = e && e.target;
    if (!t || !t.closest) return;
    var clusterBtn = t.closest('.map-character-cluster-btn');
    if (clusterBtn) {
      e.preventDefault();
      e.stopPropagation();
      var idx = Number(clusterBtn.getAttribute('data-map-character-group-btn'));
      var g = state.groups[idx];
      if (!g) return;
      state.openGroupKey = (state.openGroupKey === g.key) ? '' : g.key;
      rebuild();
      return;
    }
    var unBtn = t.closest('.map-character-unanchored-toggle');
    if (unBtn) {
      e.preventDefault();
      e.stopPropagation();
      state.unanchoredOpen = !state.unanchoredOpen;
      rebuild();
      return;
    }
    if (t.closest('.map-character-roster') || t.closest('.map-character-unanchored')) {
      e.stopPropagation(); // 名单/未定锚内点击：不关闭、不导航
    }
  }

  function onRootError(e) {
    var t = e && e.target;
    if (t && t.classList && t.classList.contains('map-character-avatar-img')) {
      t.style.display = 'none'; // 破图回落首字占位
    }
  }

  function onDocClick(e) {
    if (!state.openGroupKey) return;
    var t = e && e.target;
    if (t && t.closest && (t.closest('.map-character-roster') || t.closest('.map-character-cluster-btn'))) return;
    state.openGroupKey = '';
    rebuild();
  }

  function onDocKeydown(e) {
    if (!e || (e.key !== 'Escape' && e.key !== 'Esc')) return;
    var changed = false;
    if (state.openGroupKey) { state.openGroupKey = ''; changed = true; }
    if (state.unanchoredOpen) { state.unanchoredOpen = false; changed = true; }
    if (changed) rebuild();
  }

  function onWindowResize() { syncLayout(); }

  function cleanupListeners() {
    if (state.ro) {
      try { state.ro.disconnect(); } catch (_) { /* noop */ }
      state.ro = null;
    }
    if (root.removeEventListener) root.removeEventListener('resize', onWindowResize);
    if (state.rootEl && state.rootEl.removeEventListener) {
      state.rootEl.removeEventListener('click', onRootClick);
      state.rootEl.removeEventListener('error', onRootError, true);
    }
    var doc = root.document;
    if (doc && doc.removeEventListener) {
      doc.removeEventListener('click', onDocClick);
      doc.removeEventListener('keydown', onDocKeydown);
    }
  }

  function init(opts) {
    opts = opts || {};
    cleanupListeners();
    var doc = root.document || null;
    state.canvas = opts.canvas || (doc ? doc.getElementById('mapCanvas') : null) || null;
    state.gameId = opts.gameId ? String(opts.gameId) : '';
    state.saveId = opts.saveId == null ? '' : String(opts.saveId);
    state.rootEl = doc ? doc.getElementById('mapCharacterLayer') : null;
    if (!state.rootEl && doc && state.canvas && state.canvas.parentNode) {
      state.rootEl = doc.createElement('div');
      state.rootEl.id = 'mapCharacterLayer';
      state.rootEl.className = 'map-character-layer';
      state.canvas.parentNode.appendChild(state.rootEl);
    }
    if (state.rootEl) {
      state.rootEl.classList.add('map-character-layer');
      state.rootEl.classList.add('map-character-hidden');
      state.rootEl.innerHTML = '';
    }
    state.initialized = true;
    state.visible = false;
    state.ctx = null;
    state.characters = [];
    state.hasData = false;
    state.rendered = false;
    state.groups = [];
    state.unanchored = [];
    state.openGroupKey = '';
    state.unanchoredOpen = false;
    state.inFlight = false;
    state.pendingRefresh = false;
    state.requestSeq += 1;
    state.listeners = [];

    if (state.canvas) {
      if (typeof root.ResizeObserver === 'function') {
        state.ro = new root.ResizeObserver(function () { syncLayout(); });
        try { state.ro.observe(state.canvas); } catch (_) { state.ro = null; }
      }
      if (root.addEventListener) root.addEventListener('resize', onWindowResize);
    }
    if (state.rootEl && state.rootEl.addEventListener) {
      state.rootEl.addEventListener('click', onRootClick);
      state.rootEl.addEventListener('error', onRootError, true);
    }
    if (doc && doc.addEventListener) {
      doc.addEventListener('click', onDocClick);
      doc.addEventListener('keydown', onDocKeydown);
    }
  }

  function destroy() {
    cleanupListeners();
    state.initialized = false;
    state.visible = false;
    state.openGroupKey = '';
    state.unanchoredOpen = false;
    state.groups = [];
    state.unanchored = [];
    state.rendered = false;
    state.hasData = false;
    state.characters = [];
    state.inFlight = false;
    state.pendingRefresh = false;
    state.requestSeq += 1;
    state.listeners = [];
    if (state.rootEl) {
      state.rootEl.innerHTML = '';
      state.rootEl.classList.add('map-character-hidden');
    }
  }

  var api = {
    init: init,
    show: show,
    refresh: refresh,
    ensureLoaded: ensureLoaded,
    getCharacters: getCharacters,
    subscribe: subscribe,
    syncLayout: syncLayout,
    hide: hide,
    destroy: destroy,
    // 纯函数（供 Jest / 其它模块只读复用）
    sortCharacters: sortCharacters,
    splitByAnchor: splitByAnchor,
    resolveClusterCollisions: resolveClusterCollisions,
    avatarInitial: avatarInitial,
    importanceLabel: importanceLabel,
    displaySourceLabel: displaySourceLabel,
    resolveAvatarSrc: resolveAvatarSrc,
    buildCharactersUrl: buildCharactersUrl,
    buildHeaders: buildHeaders,
    CLUSTER_LIFT: CLUSTER_LIFT,
    MAX_VISIBLE_FACES: MAX_VISIBLE_FACES
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MapCharacterLayer = api;
})(typeof window !== 'undefined' ? window : globalThis);
