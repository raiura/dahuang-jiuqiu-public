/**
 * 体质格编辑器（TD-20261111-CHARACTERCARD-D7d · 2026-11-12）
 *
 * 统一入口：`window.DHConstitution.open({ gameId, saveId?, characterId?, characterName?, onSaved })`
 *   · 档级数据：`PUT /api/user/saves/:id/characters/:cid/innate-objects`
 *   · 无 saveId 时弹存档选择（GET /api/user/saves?gameId=…）
 *   · 无 characterId 时取所选存档副本的 `data.userCharacter.characterId`（玩家卡场景）
 *   · 对象列表：GET /api/objects?gameId=…，只列 `formType='intangible'`（体质/无形）
 * 只读展示：`window.DHConstitution.renderInline(el, {saveId, characterId})`
 * 依赖：localStorage.galgame_token；后端既有 GET/PUT 端点。
 */
(function (global) {
  'use strict';
  var CSS_ID = 'dh-constitution-editor-css';

  function token() {
    try { return localStorage.getItem('galgame_token') || ''; } catch (e) { return ''; }
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    var t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    return fetch(path, Object.assign({}, opts, { headers: headers })).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || j.success === false) {
          var err = new Error(j.message || ('HTTP ' + r.status));
          err.status = r.status; err.payload = j; throw err;
        }
        return j.data !== undefined ? j.data : j;
      });
    });
  }

  function ensureCss() {
    if (document.getElementById(CSS_ID)) return;
    var style = document.createElement('style');
    style.id = CSS_ID;
    style.textContent = [
      '.dh-const-overlay{position:fixed;inset:0;background:rgba(0,0,0,.62);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;}',
      '.dh-const-panel{width:min(560px,94vw);max-height:86vh;overflow:auto;background:#1c1a17;color:#e8e0d0;border:1px solid rgba(190,160,100,.35);border-radius:10px;padding:18px 20px;box-shadow:0 18px 60px rgba(0,0,0,.6);font-size:14px;}',
      '.dh-const-panel h3{margin:0 0 10px;font-size:16px;color:#e6c98a;font-weight:600;}',
      '.dh-const-row{display:flex;gap:10px;align-items:center;margin:8px 0;flex-wrap:wrap;}',
      '.dh-const-panel select{background:#111;color:#e8e0d0;border:1px solid rgba(190,160,100,.3);border-radius:6px;padding:6px 8px;max-width:100%;}',
      '.dh-const-list{max-height:38vh;overflow:auto;border:1px solid rgba(190,160,100,.18);border-radius:8px;padding:8px 10px;margin:8px 0;background:rgba(0,0,0,.18);}',
      '.dh-const-item{display:flex;gap:8px;align-items:flex-start;padding:5px 0;line-height:1.45;}',
      '.dh-const-item input{margin-top:3px;}',
      '.dh-const-item small{display:block;color:#a99f8a;font-size:12px;}',
      '.dh-const-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:12px;}',
      '.dh-const-btn{background:rgba(190,160,100,.16);color:#e6c98a;border:1px solid rgba(190,160,100,.4);border-radius:6px;padding:7px 14px;cursor:pointer;}',
      '.dh-const-btn.primary{background:#7a5c2e;color:#fff;}',
      '.dh-const-btn:disabled{opacity:.45;cursor:not-allowed;}',
      '.dh-const-tip{color:#a99f8a;font-size:12px;margin:4px 0 8px;}',
      '.dh-const-inline{display:flex;align-items:center;gap:8px;font-size:12px;line-height:1.6;color:#b9ad96;}',
      '.dh-const-inline button{background:transparent;border:1px solid rgba(190,160,100,.35);color:#e6c98a;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:12px;}'
    ].join('\n');
    document.head.appendChild(style);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function fetchSaves(gameId) {
    return api('/api/user/saves?gameId=' + encodeURIComponent(gameId) + '&limit=50').then(function (d) {
      // P3 证否修正：后端返回 data={saves:[…],pagination:{}}（不是 docs/list）
      return (d && (d.saves || d.docs || d.list || d)) || [];
    });
  }

  function fetchObjects(gameId) {
    return api('/api/objects?gameId=' + encodeURIComponent(gameId)).then(function (d) {
      return (d && (d.objects || d.docs || d)) || [];
    });
  }

  function fetchConstitution(saveId, characterId) {
    return api('/api/user/saves/' + encodeURIComponent(saveId) + '/characters/' + encodeURIComponent(characterId) + '/constitution');
  }

  function saveConstitution(saveId, characterId, objectIds) {
    return api('/api/user/saves/' + encodeURIComponent(saveId) + '/characters/' + encodeURIComponent(characterId) + '/innate-objects', {
      method: 'PUT',
      body: JSON.stringify({ objectIds: objectIds })
    });
  }

  // ★批③（TD-20261114-YINGWU-BIND-UI）：kind 档「物化载体并绑定」——委托后端唯一物化写口
  //   （校验/防套娃/幂等/绑定迁移/唯一性闸 409+holders 全部由服务端保证·UI 不复制判据）
  function materializeCarrier(saveId, characterId, kindObjectId) {
    return api('/api/user/saves/' + encodeURIComponent(saveId) + '/characters/' + encodeURIComponent(characterId) + '/innate-objects/materialize', {
      method: 'POST',
      body: JSON.stringify({ kindObjectId: kindObjectId })
    });
  }

  function resolveCharacterId(saveId) {
    return api('/api/user/saves/' + encodeURIComponent(saveId)).then(function (save) {
      var uc = save && save.data && save.data.userCharacter;
      return uc && uc.characterId ? uc.characterId : '';
    });
  }

  function open(opts) {
    opts = opts || {};
    ensureCss();
    var overlay = document.createElement('div');
    overlay.className = 'dh-const-overlay';
    overlay.innerHTML = '<div class="dh-const-panel"><h3>近身应物</h3><div class="dh-const-body">加载中…</div></div>';
    document.body.appendChild(overlay);
    function close() { overlay.remove(); }
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });

    var state = {
      gameId: opts.gameId || '',
      saveId: opts.saveId || '',
      characterId: opts.characterId || '',
      characterName: opts.characterName || '',
      saves: [], objects: [], selected: []
    };
    var body = overlay.querySelector('.dh-const-body');

    function render() {
      var saveOptions = state.saves.map(function (s) {
        return '<option value="' + esc(s._id) + '"' + (String(s._id) === String(state.saveId) ? ' selected' : '') + '>' + esc(s.name || s._id) + '</option>';
      }).join('');
      var items = state.objects.map(function (o) {
        var checked = state.selected.indexOf(o.objectId) >= 0;
        return '<label class="dh-const-item"><input type="checkbox" value="' + esc(o.objectId) + '"' + (checked ? ' checked' : '') + '>'
          + '<span>' + esc(o.name || o.objectId) + (o.kind ? '（载体）' : '') + '<small>' + esc((o.congenital && o.congenital.formType) || '') +
          (o.congenital && o.congenital.hexagram ? ' · ' + esc(o.congenital.hexagram.name || '') : '') + '</small></span></label>';
      }).join('') || '<div class="dh-const-tip">本世界暂无近身类应物（formType=intangible）</div>';
      // ★批③（TD-20261114-YINGWU-BIND-UI）：「物化绑定」区——类型候选=无 kind 指针的 intangible（kind 档/类型）；
      //   载体（有 kind 指针）走上方直绑（既有形态不变·甲案：绑定实体=载体）。
      var kindCandidates = state.objects.filter(function (o) { return !o.kind; });
      var matHtml = kindCandidates.length
        ? '<div class="dh-const-row" style="border-top:1px dashed rgba(190,160,100,.25);padding-top:8px;">'
          + '<span style="font-size:12px;color:#c8a06a;">物化绑定（类型→载体）：</span>'
          + '<select id="dh-const-kind">' + kindCandidates.map(function (o) { return '<option value="' + esc(o.objectId) + '">' + esc(o.name || o.objectId) + '</option>'; }).join('') + '</select>'
          + '<button class="dh-const-btn" id="dh-const-materialize">物化并绑定</button></div>'
        : '';
      body.innerHTML =
        (state.saves.length > 1 || !state.saveId ? '<div class="dh-const-row">存档：<select id="dh-const-save">' + saveOptions + '</select></div>' : '')
        + (state.characterName ? '<div class="dh-const-tip">角色：' + esc(state.characterName) + '</div>' : '')
        + '<div class="dh-const-list">' + items + '</div>'
        + '<div class="dh-const-tip">近取诸身：只列近身类应物（intangible）；保存写入所选存档的档级近身应物。</div>'
        + matHtml
        + '<div class="dh-const-actions"><button class="dh-const-btn" id="dh-const-cancel">取消</button><button class="dh-const-btn primary" id="dh-const-confirm">保存</button></div>';
      var matBtn = body.querySelector('#dh-const-materialize');
      if (matBtn) matBtn.addEventListener('click', function () {
        var kindSel = body.querySelector('#dh-const-kind');
        if (!kindSel || !kindSel.value) return;
        matBtn.disabled = true; matBtn.textContent = '物化中…';
        var cidP = state.characterId ? Promise.resolve(state.characterId) : resolveCharacterId(state.saveId);
        cidP.then(function (cid) {
          if (!cid) throw new Error('该存档无玩家角色，无法定位体质格角色');
          return materializeCarrier(state.saveId, cid, kindSel.value).then(function (r) {
            close();
            // ★批③ P3 须修②：快照修正——剔除刚被迁移掉的 kind id（防调用方写回时抵消甲案迁移）
            if (typeof opts.onSaved === 'function') {
              opts.onSaved(state.selected.filter(function (id) { return id !== kindSel.value; }).concat([r.carrierId]));
            }
            if (r.existing) alert('该类型已有载体绑定（幂等）'); else alert('已物化载体并绑定：' + (r.carrierId || ''));
          });
        }).catch(function (err) {
          matBtn.disabled = false; matBtn.textContent = '物化并绑定';
          // ★批③：409 唯一性闸——提示谁已持有（ResponseUtil.error 把附加键放在 errors 下）
          var hs = (err && err.payload && (err.payload.holders || (err.payload.errors && err.payload.errors.holders))) || [];
          hs = hs.map(function (h) { return (h && h.characterId) || String(h); });
          alert('物化绑定失败：' + (err.message || err) + (hs.length ? '（已被 ' + hs.join('、') + ' 持有）' : ''));
        });
      });
      var sel = body.querySelector('#dh-const-save');
      if (sel) sel.addEventListener('change', function () {
        state.saveId = sel.value;
        loadForSave();
      });
      body.querySelector('#dh-const-cancel').addEventListener('click', close);
      body.querySelector('#dh-const-confirm').addEventListener('click', function () {
        var ids = Array.prototype.slice.call(body.querySelectorAll('input[type=checkbox]'))
          .filter(function (x) { return x.checked; })
          .map(function (x) { return x.value; });
        var btn = body.querySelector('#dh-const-confirm');
        btn.disabled = true; btn.textContent = '保存中…';
        var cidPromise = state.characterId ? Promise.resolve(state.characterId) : resolveCharacterId(state.saveId);
        cidPromise.then(function (cid) {
          if (!cid) throw new Error('该存档无玩家角色，无法定位体质格角色');
          return saveConstitution(state.saveId, cid, ids);
        }).then(function () {
          close();
          if (typeof opts.onSaved === 'function') opts.onSaved(ids);
        }).catch(function (err) {
          btn.disabled = false; btn.textContent = '保存';
          alert('保存失败：' + (err.message || err));
        });
      });
    }

    function loadForSave() {
      body.innerHTML = '加载中…';
      var cid = state.characterId;
      var cidPromise = cid ? Promise.resolve(cid) : resolveCharacterId(state.saveId).then(function (c) { state.characterId = c; return c; });
      Promise.all([fetchObjects(state.gameId), cidPromise, state.saveId ? fetchConstitution(state.saveId, state.characterId || cid) : Promise.resolve({ objectIds: [] })])
        .then(function (r) {
          state.objects = (r[0] || []).filter(function (o) { return (o.congenital && o.congenital.formType) === 'intangible'; });
          state.selected = (r[2] && r[2].objectIds) || [];
          render();
        }).catch(function (err) {
          body.innerHTML = '<div class="dh-const-tip">加载失败：' + esc(err.message || err) + '</div>';
        });
    }

    var savesP = state.saveId ? Promise.resolve([{ _id: state.saveId, name: '当前存档' }]) : fetchSaves(state.gameId);
    savesP.then(function (saves) {
      state.saves = saves || [];
      if (!state.saveId && state.saves.length) state.saveId = state.saves[0]._id;
      if (!state.saveId) { body.innerHTML = '<div class="dh-const-tip">未找到可用存档</div>'; return; }
      loadForSave();
    }).catch(function (err) { body.innerHTML = '<div class="dh-const-tip">加载存档失败：' + esc(err.message || err) + '</div>'; });
  }

  function renderInline(el, opts) {
    ensureCss();
    opts = opts || {};
    if (!el) return;
    if (!opts.saveId || !opts.characterId) { el.innerHTML = ''; return; }
    fetchConstitution(opts.saveId, opts.characterId).then(function (d) {
      var text = (d && d.text) || '';
      if (!text) { el.innerHTML = ''; return; }
      el.innerHTML = '<span class="dh-const-inline"><span>' + esc(text.replace(/^【体质】/, '')) + '</span>'
        + '<button type="button">编辑</button></span>';
      el.querySelector('button').addEventListener('click', function () {
        open(Object.assign({}, opts));
      });
    }).catch(function () { el.innerHTML = ''; });
  }

  global.DHConstitution = { open: open, renderInline: renderInline, fetchConstitution: fetchConstitution };
})(window);
