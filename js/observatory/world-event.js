/**
 * Phase B-1: 世界事件标记功能
 */

function openWorldEventModal() {
  var modal = document.getElementById('worldEventModal');
  if (modal) modal.style.display = 'flex';
}

function closeWorldEventModal() {
  var modal = document.getElementById('worldEventModal');
  if (modal) modal.style.display = 'none';
  // 清空表单
  var summary = document.getElementById('weSummary');
  var context = document.getElementById('weContext');
  if (summary) summary.value = '';
  if (context) context.value = '';
}

async function submitWorldEvent() {
  var gid = window.G && window.G('gameId');
  var sid = window.getCurrentSaveId && window.getCurrentSaveId();
  if (!gid || !sid) {
    if (window.log) window.log('error', '请先选择游戏和存档');
    return;
  }

  var typeEl = document.getElementById('weType');
  var summaryEl = document.getElementById('weSummary');
  var contextEl = document.getElementById('weContext');

  var type = typeEl ? typeEl.value : 'world_event';
  var summary = summaryEl ? summaryEl.value.trim() : '';
  var contextStr = contextEl ? contextEl.value.trim() : '';

  if (!summary) {
    if (window.log) window.log('error', '摘要不能为空');
    return;
  }

  var narrativeContext = {};
  if (contextStr) {
    try { narrativeContext = JSON.parse(contextStr); }
    catch (e) { if (window.log) window.log('warn', '叙事上下文JSON解析失败，使用空对象'); }
  }

  try {
    var r = await window.api('POST', '/games/' + gid + '/chronicle/v2/world/events', {
      saveId: sid,
      type: type,
      summary: summary,
      narrativeContext: narrativeContext
    });

    if (r && r.data && r.data.success !== false) {
      if (window.log) window.log('success', '世界事件已标记: ' + (r.data.entryId || ''));
      closeWorldEventModal();
      if (window.refreshBeads) window.refreshBeads();
      if (window.refreshWorldLine) window.refreshWorldLine();
    } else {
      var msg = r && r.data && r.data.message ? r.data.message : '未知错误';
      if (window.log) window.log('error', '标记失败: ' + msg);
    }
  } catch (e) {
    if (window.log) window.log('error', '网络错误: ' + (e.message || '请求失败'));
  }
}
