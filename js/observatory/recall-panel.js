/* ═══════════════════════════════════════════════════════════════════════
 * 召回链路面板（TD-OBS-P2，2026-08-14 雷放行 · 三岗暗卫修订并入）
 *
 * QMZ-001「月=0」不再需要翻 recall-window.log 文本——桶分布/filtered/dedup
 * 变成面板上的柱状条。数据源 /v2/recall-window（P0 端点 + P2 counters 扩展；
 * silent——观测台查询不写证据日志，E-2/E-3 标定锚点仅记录生产召回）。
 * ═══════════════════════════════════════════════════════════════════════ */

// 「上月/去年」按 layer 判定（契约暗卫确认）：l3→上月、l≥4→去年；勿用 dist 阈值
// （上月 dist∈[30,60]、去年 dist∈[360,719] 因 now.day 变化）；l≤2 才用 dist「X日前」
// M UST-FIX（2026-09-04）：世/运/会/元层独立标（不再并进"去年"）
// ★★TD-20261001-D8SWEEP：下方 `recallLayerLabel()` 里的 `元/会/运/世` = **层名镜像·非权威·与权威同步**（义①）。
//   权威 = `backend/config/time-hierarchy.js` 的 `TIME_HIERARCHY.LAYER_NAMES` + `LAYER_ORDER`；
//   观测台 `js/**` 静态直服、浏览器不能 `require` 后端 ⇒ **只能镜像**。
//   ★它是**函数形态**镜像（`if(layer>=8)…`），不是表 ⇒ **静态键集对拍会漏它**（本批如实登记为盲区）。
//   ★**漂移判据**（谁会发现）：权威加/改层 ⇒ 本函数**不会自动暴露**；本函数的兜底是**日期串**（`'去年'/'上月'/'X 日前'`）
//     ⇒ 新层会**静默显示成日期**（而不是报未知）＝**这一类漂移今天没有响亮判据**（本批登记·不给假锚）。
function recallLayerLabel(b){
  var layer = b.layer || 1;
  if(layer >= 8) return '元';
  if(layer === 7) return '会';
  if(layer === 6) return '运';
  if(layer === 5) return '世';
  if(layer === 4) return '去年';
  if(layer === 3) return '上月';
  if(layer === 2) return (b.dist > 1 ? (b.dist + ' 日前') : (b.dist === 1 ? '昨日' : '今日'));
  return b.dist === 0 ? '今日' : (b.dist === 1 ? '昨日' : (b.dist === 2 ? '前日' : (b.dist + ' 日前')));
}

// 角色名解析（与 detail.js:863 / viewpoint.js 同契约）
function recallResolveCharName(charId){
  var name = '';
  try {
    if(typeof _perspectiveCache !== 'undefined' && _perspectiveCache.characters){
      var c = _perspectiveCache.characters.find(function(x){ return String(x._id || x.id) === String(charId); });
      name = c ? (c.name || '') : '';
    }
  } catch(e){ /* 兜底 charId */ }
  return name || charId;
}

async function refreshRecallPanel(){
  var sid = getCurrentSaveId();
  var gid = G('gameId');
  var bucketEl = $('recallBuckets');
  var listEl = $('recallList');
  var metaEl = $('recallMeta');
  var charSel = $('recallCharacterSelect');

  if(!sid || !gid){
    if(bucketEl) bucketEl.innerHTML = '<div class="empty-state" style="padding:10px;">请先选择存档</div>';
    if(listEl) listEl.innerHTML = '';
    if(metaEl) metaEl.textContent = '';
    if(charSel) charSel.innerHTML = '';
    return;
  }

  // 1. 角色下拉（_perspectiveCache 优先，兜底 /characters?gameId=——与 loadPerspectiveCharacters 同契约）
  var chars = [];
  try {
    if(typeof _perspectiveCache !== 'undefined' && Array.isArray(_perspectiveCache.characters) && _perspectiveCache.characters.length > 0){
      chars = _perspectiveCache.characters;
    }
  } catch(e){ /* ignore */ }
  var selCid = '';
  if(charSel){
    if(chars.length === 0){
      try {
        var cr = await api('GET', '/characters?gameId=' + encodeURIComponent(gid));
        if(cr && cr.data && cr.data.success && Array.isArray(cr.data.data)) chars = cr.data.data;
      } catch(e){ /* 加载失败 */ }
    }
    if(chars.length === 0){
      if(bucketEl) bucketEl.innerHTML = '<div class="empty-state">角色列表加载失败（请先在配置栏选择角色，或确认 gameId）</div>';
      return;
    }
    // 重建下拉时保留当前选中值（否则 onchange → refresh 重建 → value 重置为第一个 → 永远查第一个角色）
    var prevCid = charSel.value;
    charSel.innerHTML = chars.map(function(c){
      var cid2 = String(c._id || c.id || '');
      return '<option value="' + escapeHtml(cid2) + '">' + escapeHtml(c.name || cid2 || '?') + '</option>';
    }).join('');
    if(prevCid && charSel.querySelector('option[value="' + prevCid + '"]')){
      charSel.value = prevCid;
    }
    charSel.onchange = function(){ refreshRecallPanel(); };
    selCid = charSel.value || String(chars[0]._id || chars[0].id || '');
  }
  if(!selCid){
    if(bucketEl) bucketEl.innerHTML = '<div class="empty-state">无角色可查（请先在配置栏选择角色）</div>';
    return;
  }

  // 2. sceneId 默认取当前存档位置（消费暗卫：对照日志需显式传，缺省场景通道=0）
  var sceneId = '';
  try {
    var sr = await api('GET', '/user/saves/' + sid);
    if(sr && sr.data && sr.data.success){
      var ws = sr.data.data.worldState || (sr.data.data.data && sr.data.data.data.worldState) || {};
      sceneId = ws.currentLocation || '';
    }
  } catch(e){ /* sceneId 缺省 */ }

  // 3. 调 /v2/recall-window（P0 端点 + P2 counters 扩展；silent）
  var r = null;
  try {
    r = await api('GET', '/games/' + gid + '/chronicle/v2/recall-window?saveId=' + encodeURIComponent(sid) + '&characterId=' + encodeURIComponent(selCid) + (sceneId ? '&sceneId=' + encodeURIComponent(sceneId) : ''));
  } catch(e){
    if(bucketEl) bucketEl.innerHTML = '<div class="empty-state">召回查询失败：' + escapeHtml(e.message || e) + '</div>';
    return;
  }
  var data = (r && r.data && r.data.data) || {};
  var selfBeads = data.selfBeads || [];
  var sceneBeads = data.sceneBeads || [];
  var counters = data.counters || {};
  var filteredOut = data.filteredOut || 0;
  var dedup = data.dedup || 0;
  var nowStr = (data.windowMeta && data.windowMeta.now) || '无时钟';

  if(metaEl){
    metaEl.textContent = 'now=' + nowStr + ' · 角色=' + recallResolveCharName(selCid) + ' · 场景珠=' + sceneBeads.length + ' · filtered=' + filteredOut + ' · dedup=' + dedup;
  }

  // 4. 桶分布柱状条（十桶 + 总数对账——M UST-FIX 2026-09-04 补世/运/会/元；
  //    沿用消费暗卫「缺日桶」修正 / 「缺高层桶」同理：否则桶和 != selfBeads 恒报警）
  var bucketDefs = [
    { key: 'today', label: '今日' },
    { key: 'yesterday', label: '昨日' },
    { key: 'beforeYesterday', label: '前日' },
    { key: 'day', label: '日' },
    { key: 'month', label: '月' },
    { key: 'year', label: '年' },
    { key: 'era', label: '世' },
    { key: 'cycle', label: '运' },
    { key: 'epoch', label: '会' },
    { key: 'origin', label: '元' }
  ];
  var bucketSum = 0;
  if(bucketEl){
    bucketEl.innerHTML = bucketDefs.map(function(d){
      var v = counters[d.key] || 0;
      bucketSum += v;
      var maxV = Math.max(1, v);
      var w = Math.min(100, Math.round(v / 12 * 100)); // 视觉基准：今日桶上限 12
      var highlight = (d.key === 'month' || d.key === 'year' || d.key === 'era' || d.key === 'cycle' || d.key === 'epoch' || d.key === 'origin') ? 'border-color:rgba(192,132,252,0.5);' : '';
      return '<div style="display:flex;align-items:center;gap:8px;' + highlight + '">' +
        '<span style="width:36px;font-size:11px;color:#888;">' + d.label + '</span>' +
        '<div style="flex:1;height:16px;background:rgba(255,255,255,0.06);border-radius:8px;overflow:hidden;">' +
          '<div style="height:100%;width:' + w + '%;background:' + (d.key === 'month' || d.key === 'year' || d.key === 'era' || d.key === 'cycle' || d.key === 'epoch' || d.key === 'origin' ? 'rgba(192,132,252,0.6)' : 'rgba(78,205,196,0.6)') + ';border-radius:8px;"></div>' +
        '</div>' +
        '<span style="width:28px;font-size:12px;color:#ddd;text-align:right;">' + v + '</span>' +
      '</div>';
    }).join('');
    // 总数对账：条和 == selfBeads.length（消费暗卫：QMZ-001 式"看不见"复发面）
    bucketEl.innerHTML += '<div style="font-size:11px;color:#888;margin-top:4px;">桶和 ' + bucketSum + ' / selfBeads ' + selfBeads.length + (bucketSum === selfBeads.length ? ' ✓' : ' ⚠ 不一致（共振穿透珠未入桶）') + '</div>';
  }

  // 5. 条目列表（layer 排序已由服务端完成：年>月>日>辰，同层 dist 升序）
  if(listEl){
    listEl.innerHTML = selfBeads.map(function(b){
      var isLayerView = (b.layer === 3 || b.layer >= 4);
      var badge = isLayerView
        ? (b.viewpoint ? '<span style="font-size:10px;color:#c084fc;border:1px solid #c084fc55;border-radius:8px;padding:0 6px;">👁 她的视角</span>' : '<span style="font-size:10px;color:#888;border:1px solid #555;border-radius:8px;padding:0 6px;">legacy 共享 summary</span>')
        : '';
      var summary = (b.viewpoint || b.summary || '');
      return '<div style="font-size:11px;color:#ccc;line-height:1.5;border-bottom:1px dashed rgba(255,255,255,0.08);padding:4px 0;">' +
        '<span style="color:' + (isLayerView ? '#c084fc' : '#4ecdc4') + ';font-weight:600;">L' + b.layer + '</span> ' +
        '<span style="color:#888;">' + recallLayerLabel(b) + '</span> ' +
        badge + ' ' +
        '<span style="color:#aaa;">' + escapeHtml(summary.substring(0, 80)) + (summary.length > 80 ? '…' : '') + '</span>' +
      '</div>';
    }).join('') || '<div class="empty-state" style="padding:10px;">该角色无召回条目</div>';
  }
}
