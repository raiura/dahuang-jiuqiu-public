/* ═══════════════════════════════════════════════════════════════════════
 * 视角对比页签（TD-OBS-P1，2026-08-14 雷放行 · 三岗暗卫复审并入）
 *
 * 睽卦可视化：同一月窗各角色月珠 subjectiveVersions.viewpoint 并排展示。
 * 数据源 = /v2/beads 原始文档（P0 契约；禁 recall-window——layer≥3 条目
 *   summary==viewpoint 同值陷阱，beads.js:854 先例）。
 * viewpoint 透传链路锚点（消费暗卫）：recallByTimeWindow.js:154-157（层≥3 取
 *   sv.viewpoint）+ CharacterAgent.js:235（上限 50000 不截断）——本视图展示即
 *   AI Prompt 收到的原文。
 * 角色 ID 来源 = subjectiveVersions 的 key（=角色 _id，E-1 契约），
 *   不得用月珠顶层 ownerId（场景珠 ownerId=sceneId 会失配）。
 * ═══════════════════════════════════════════════════════════════════════ */

// 月份数值 key（year*100+month）——字符串排序会错位「3421-10」vs「3421-2」
function viewpointMonthKey(b){
  var st = b && b.spacetime;
  if(!st || st.year == null || st.month == null) return null;
  return st.year * 100 + st.month;
}

function viewpointMonthLabel(key){
  if(key == null) return '';
  var y = Math.floor(key / 100);
  var m = key % 100;
  return y + '-' + String(m).padStart(2, '0');
}

// 角色名解析（与 detail.js:863 同契约）：sv key → _perspectiveCache.characters → name，兜底 key
function viewpointResolveCharName(charId){
  var name = '';
  try {
    if(typeof _perspectiveCache !== 'undefined' && _perspectiveCache.characters){
      var c = _perspectiveCache.characters.find(function(x){ return String(x._id || x.id) === String(charId); });
      name = c ? (c.name || '') : '';
    }
  } catch(e){ /* 解析失败兜底 charId */ }
  return name || charId;
}

// 卦象 → 色签（差异高亮：四段心事四色）
function viewpointHexColor(hexagram){
  var map = {
    '乾为天':'#fbbf24','坤为地':'#a78bfa','震为雷':'#60a5fa','巽为风':'#34d399',
    '坎为水':'#38bdf8','离为火':'#f87171','艮为山':'#94a3b8','兑为泽':'#f472b6',
    '风天小畜':'#34d399','火地晋':'#fb923c','地风升':'#a3e635','雷天大壮':'#60a5fa',
    '天雷无妄':'#fbbf24','山雷颐':'#94a3b8','泽火革':'#f472b6'
  };
  return map[hexagram] || '#888';
}

function viewpointCardHtml(bead, charId, vp){
  var charName = viewpointResolveCharName(charId);
  var hex = (bead.yaoProfile && bead.yaoProfile.hexagram) || '';
  var color = viewpointHexColor(hex);
  // 共享 summary（客观编年）折叠展示；viewpoint 原文保留换行
  var sharedSummary = bead.summary || '';
  var sharedHtml = sharedSummary
    ? '<details style="margin-top:6px;"><summary style="cursor:pointer;color:#7dd3fc;font-size:11px;">共享 summary（客观编年）</summary>' +
      '<div style="color:#aaa;font-size:11px;line-height:1.5;margin-top:4px;white-space:pre-wrap;">' + escapeHtml(sharedSummary) + '</div></details>'
    : '';
  // 首段 = split('\n')[0]（完整意象段，勿硬截）
  var firstPara = (vp.split('\n')[0] || vp).trim();
  return '<div class="viewpoint-card" style="border:1px solid ' + color + '44;border-radius:10px;padding:10px 12px;background:rgba(0,0,0,0.18);display:flex;flex-direction:column;gap:6px;">' +
    '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
      '<span style="font-size:14px;font-weight:600;color:' + color + ';">' + escapeHtml(charName) + '</span>' +
      (hex ? '<span style="font-size:11px;padding:1px 8px;border-radius:10px;background:' + color + '22;color:' + color + ';">' + escapeHtml(hex) + '</span>' : '') +
      '<span style="font-size:11px;color:#888;margin-left:auto;">' + vp.length + ' 字</span>' +
    '</div>' +
    '<div style="font-size:12px;color:#ddd;line-height:1.6;max-height:220px;overflow-y:auto;white-space:pre-wrap;">' + escapeHtml(vp) + '</div>' +
    '<div style="font-size:11px;color:#666;border-top:1px dashed rgba(255,255,255,0.1);padding-top:4px;">首段：' + escapeHtml(firstPara.substring(0, 60)) + (firstPara.length > 60 ? '…' : '') + '</div>' +
    sharedHtml +
  '</div>';
}

async function refreshViewpointCompare(){
  var sid = getCurrentSaveId();
  var gid = G('gameId');
  var grid = $('viewpointCompareGrid');
  var emptyEl = $('viewpointEmpty');
  var metaEl = $('viewpointMeta');
  var selEl = $('viewpointMonthSelect');

  if(!sid || !gid){
    if(grid) grid.innerHTML = '<div class="empty-state" style="padding:10px;">请先选择存档</div>';
    if(emptyEl) emptyEl.style.display = 'none';
    if(metaEl) metaEl.textContent = '';
    if(selEl) selEl.innerHTML = '';
    return;
  }

  // 1. 数据源：/v2/beads?layer=3（P0 契约，全量文档含 subjectiveVersions）
  var r = null;
  try {
    r = await api('GET', '/games/' + gid + '/chronicle/v2/beads?saveId=' + encodeURIComponent(sid) + '&layer=3&limit=500');
  } catch(e){
    if(grid) grid.innerHTML = '<div class="empty-state">视角数据加载失败：' + escapeHtml(e.message || e) + '</div>';
    return;
  }
  var beads = (r && r.data && r.data.data && r.data.data.beads) || [];
  var total = (r && r.data && r.data.data && r.data.data.total) || beads.length;

  // 2. 月份选项（layer=3 珠 spacetime 推导，数值降序）
  var monthSet = {};
  beads.forEach(function(b){
    var k = viewpointMonthKey(b);
    if(k != null) monthSet[k] = true;
  });
  var months = Object.keys(monthSet).map(Number).sort(function(a, b){ return b - a; });

  var savedMonth = (window._viewpointState && window._viewpointState.selectedMonth) || null;
  var selected = months.indexOf(savedMonth) >= 0 ? savedMonth : (months[0] || null);

  // 3. 月份选择下拉重建
  if(selEl){
    selEl.innerHTML = months.map(function(m){
      return '<option value="' + m + '"' + (m === selected ? ' selected' : '') + '>' + viewpointMonthLabel(m) + '</option>';
    }).join('') || '<option value="">（无月珠）</option>';
    selEl.onchange = function(){
      window._viewpointState = { selectedMonth: parseInt(selEl.value, 10) };
      refreshViewpointCompare();
    };
  }
  if(metaEl) metaEl.textContent = '库内全量月珠 ×' + beads.length + (total >= 500 ? '（达到 limit=500，可能截断）' : '');

  // 4. 渲染选定月份
  if(!selected){
    if(grid) grid.innerHTML = '';
    if(emptyEl) emptyEl.style.display = 'block';
    return;
  }

  var monthBeads = beads.filter(function(b){ return viewpointMonthKey(b) === selected; });
  var cards = [];
  var seenKeys = {}; // (month, charId) 去重防御（真数据每角色独立一珠，防同月同角色多珠）

  monthBeads.forEach(function(b){
    if(!b.subjectiveVersions) return; // 场景/世界月珠无 sv（Object.keys(undefined) 会 TypeError）
    Object.keys(b.subjectiveVersions).forEach(function(charId){
      var dedupKey = selected + ':' + charId;
      if(seenKeys[dedupKey]) return;
      seenKeys[dedupKey] = true;
      var vp = b.subjectiveVersions[charId] && b.subjectiveVersions[charId].viewpoint;
      if(vp){
        cards.push(viewpointCardHtml(b, charId, vp));
      } else {
        // legacy 无视角：共享 summary + 灰标（与视角卡并存）
        cards.push('<div class="viewpoint-card viewpoint-legacy" style="border:1px dashed #555;border-radius:10px;padding:10px 12px;background:rgba(0,0,0,0.1);opacity:0.75;">' +
          '<div style="font-size:12px;color:#888;">' + escapeHtml(viewpointResolveCharName(charId)) + ' <span style="font-size:10px;color:#666;border:1px solid #555;border-radius:8px;padding:0 6px;">无视角（legacy）</span></div>' +
          '<div style="font-size:11px;color:#999;margin-top:5px;line-height:1.5;">' + escapeHtml(b.summary || '（无摘要）') + '</div>' +
        '</div>');
      }
    });
  });

  if(grid) grid.innerHTML = cards.join('') || '';
  if(emptyEl) emptyEl.style.display = cards.length ? 'none' : 'block';
}
