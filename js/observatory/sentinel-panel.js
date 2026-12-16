/* ═══════════════════════════════════════════════════════════════════════
 * 哨点面板（TD-OBS-P2，2026-08-14 雷放行 · 三岗暗卫修订并入）
 *
 * 对话后 debug.promptAudit 全量可视化——P0-3.3 摘要行升级为全量面板。
 * 数据源：chat.js 对话成功后的 inner.debug.promptAudit（后端双路径透传：
 *   dialogueService.js:1439/1494 → routes/dialogue.js:39 整体返回）。
 * 历史：window._sentinelHistory（会话内回看）+ localStorage 按 saveId 键持久化
 *   （消费暗卫建议）；后端 promptAuditService.persist 本就落盘 prompt-audit.log，
 *   前端缓存非唯一存档。
 * ═══════════════════════════════════════════════════════════════════════ */

var SENTINEL_HISTORY_MAX = 10;
var SENTINEL_LOCAL_KEY = 'obs_sentinel_history_';

function sentinelStatusColor(status){
  switch(status){
    case 'ok': return '#34d399';
    case 'warn': return '#fbbf24';
    case 'error': return '#ef4444';
    case 'absent': return '#555';
    default: return '#888'; // skipped / 其他
  }
}

function sentinelVerdictColor(verdict){
  switch(verdict){
    case 'pass': return '#34d399';
    case 'warn': return '#fbbf24';
    case 'fail': return '#ef4444';
    default: return '#888'; // skipped
  }
}

function sentinelLoadHistory(saveId){
  try {
    var raw = localStorage.getItem(SENTINEL_LOCAL_KEY + saveId);
    if(raw) return JSON.parse(raw) || [];
  } catch(e){ /* ignore */ }
  return [];
}

function sentinelSaveHistory(saveId, history){
  try {
    localStorage.setItem(SENTINEL_LOCAL_KEY + saveId, JSON.stringify(history.slice(0, SENTINEL_HISTORY_MAX)));
  } catch(e){ /* ignore（隐私模式/超限） */ }
}

// chat.js 对话成功后调用：注入哨点审计到历史（单轮 + 多轮两分支共用）
function sentinelPushAudit(saveId, promptAudit){
  if(!promptAudit || !saveId) return;
  var history = sentinelLoadHistory(saveId);
  history.unshift(promptAudit);
  history = history.slice(0, SENTINEL_HISTORY_MAX);
  sentinelSaveHistory(saveId, history);
  if(window._sentinelHistory) window._sentinelHistory = history;
  // 哨点页签激活时即时刷新
  var activeTab = document.querySelector('.yao-tab.active');
  if(activeTab && activeTab.dataset.tab === 'sentinel') refreshSentinelPanel();
}

function sentinelRowHtml(s){
  var color = sentinelStatusColor(s.status);
  var detail = [];
  if(s.conditionMet !== undefined) detail.push('conditionMet=' + s.conditionMet);
  if(s.reason) detail.push('reason=' + s.reason);
  if(s.length !== undefined) detail.push('len=' + s.length);
  var isMonthView = /^[SN]-2[78]$/.test(s.id || '');
  var highlight = isMonthView ? 'border:1px solid ' + color + '66;' : '';
  var levelTag = (s.level === 'M') ? ' [必]' : (s.level === 'C' ? ' [条]' : ' [观]');
  return '<div class="sentinel-row" style="' + highlight + 'font-size:12px;padding:5px 8px;border-radius:6px;background:rgba(255,255,255,0.03);display:flex;align-items:center;gap:8px;cursor:pointer;" onclick="this.nextElementSibling.style.display = this.nextElementSibling.style.display === \'none\' ? \'block\' : \'none\';">' +
    '<span style="width:52px;font-weight:600;color:#ddd;">' + escapeHtml(s.id || '?') + '</span>' +
    '<span style="flex:1;color:#bbb;">' + escapeHtml(s.name || '') + levelTag + '</span>' +
    '<span style="color:' + color + ';font-weight:600;">' + escapeHtml(s.status || '?') + '</span>' +
    (s.length !== undefined ? '<span style="color:#888;font-size:10px;">' + s.length + '</span>' : '') +
  '</div>' +
  '<div class="sentinel-row-detail" style="display:none;font-size:11px;color:#888;padding:2px 10px 6px;">' + escapeHtml(detail.join(' · ')) + '</div>';
}

async function refreshSentinelPanel(){
  var sid = getCurrentSaveId();
  var gid = G('gameId');
  var verdictEl = $('sentinelVerdict');
  var listEl = $('sentinelList');
  var metaEl = $('sentinelMeta');
  var histSel = $('sentinelHistorySelect');

  if(!sid || !gid){
    if(verdictEl) verdictEl.innerHTML = '';
    if(listEl) listEl.innerHTML = '<div class="empty-state" style="padding:10px;">请先选择存档</div>';
    if(metaEl) metaEl.textContent = '';
    if(histSel) histSel.innerHTML = '';
    return;
  }

  // 主数据源：后端 /v2/prompt-audit-history 端点（TD-OBS-P2 修正——含主窗口 + 观测台
  // 全部对话的哨点审计；后端 PromptAuditService.persist 每次审计落盘 prompt-audit.log）
  var history = [];
  try {
    var r = await api('GET', '/games/' + gid + '/chronicle/v2/prompt-audit-history?saveId=' + encodeURIComponent(sid) + '&limit=10');
    if(r && r.data && r.data.success && r.data.data && Array.isArray(r.data.data.reports)){
      history = r.data.data.reports;
    }
  } catch(e){ /* 端点失败 */ }
  // 本地 sentinelPushAudit 缓存兜底（端点不可用/未重启后端时）
  if(history.length === 0 && window._sentinelHistory && window._sentinelHistory.length){
    history = window._sentinelHistory;
  }
  window._sentinelHistory = history;

  if(history.length === 0){
    if(verdictEl) verdictEl.innerHTML = '<span style="color:#666;">该存档暂无哨点审计（对话后自动生成；主窗口与观测台对话均记录）</span>';
    if(listEl) listEl.innerHTML = '';
    if(metaEl) metaEl.textContent = '0 条记录（后端 prompt-audit.log 另有全量存档）';
    if(histSel) histSel.innerHTML = '';
    return;
  }

  var idx = 0;
  if(histSel){
    // 重建下拉时保留当前选中索引（否则 onchange → refresh 重建 → value 重置为第一个）
    var prevIdx = histSel.value;
    histSel.innerHTML = history.map(function(_, i){
      return '<option value="' + i + '">第 ' + (history.length - i) + ' 次（' + (history[i].ts ? history[i].ts.replace('T', ' ').slice(5, 19) : '') + '）</option>';
    }).join('');
    if(prevIdx && histSel.querySelector('option[value="' + prevIdx + '"]')){
      histSel.value = prevIdx;
    }
    idx = parseInt(histSel.value, 10) || 0;
    histSel.onchange = function(){ refreshSentinelPanel(); };
  }

  var pa = history[idx] || {};
  if(verdictEl){
    var vc = sentinelVerdictColor(pa.verdict);
    verdictEl.innerHTML = '<span style="color:' + vc + ';">verdict: ' + escapeHtml(pa.verdict || '?') + '</span>' +
      '<span style="color:#888;font-size:12px;margin-left:10px;">' + escapeHtml(pa.path || '') + ' · mode=' + escapeHtml(pa.mode || '') + ' · prompt ' + (pa.promptLength || 0) + ' 字 · ' + (pa.sentinels || []).length + ' 哨点</span>';
  }
  if(metaEl) metaEl.textContent = '历史 ' + history.length + ' 条（本会话 + localStorage 持久化；后端 prompt-audit.log 全量存档）';

  if(listEl){
    var sentinels = pa.sentinels || [];
    // status 枚举：ok/warn/skipped/absent/error（'fail' 是 verdict 非 status——勿照抄 P0-3.3 的 failN 过滤）
    var summary = {};
    sentinels.forEach(function(s){ summary[s.status] = (summary[s.status] || 0) + 1; });
    listEl.innerHTML =
      '<div style="font-size:11px;color:#888;margin-bottom:6px;">' +
        Object.keys(summary).map(function(k){ return '<span style="color:' + sentinelStatusColor(k) + ';">' + k + '×' + summary[k] + '</span>'; }).join('　') +
      '</div>' +
      sentinels.map(sentinelRowHtml).join('') || '<div class="empty-state">无哨点数据</div>';
  }
}
