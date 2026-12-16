// js/observatory/faction-relations.js — 观测台·势力关系网（TD-20260908-FACTIONREL·S1观察 → S4聚合视图）
// fetch /api/factions/relation-net（R6 单入口·势力=关系网聚合）·渲染势力=关系网聚合父层：
//   势力间关系对 + 成员人物网 + 身份桥（跨势力角色交汇）·用名非ID·关系=经历凝练/开放多维标签
function renderFactionRelations() {
  var host = document.getElementById('factionRelList');
  if (!host) return;
  var gid = G('gameId');
  if (!gid) { host.innerHTML = '<div class="empty-state">请先选择游戏（游戏ID）</div>'; return; }
  host.innerHTML = '<div class="empty-state">加载中…</div>';
  api('GET', '/factions/relation-net?gameId=' + encodeURIComponent(gid)).then(function (r) {
    if (!r.data || !r.data.success) { host.innerHTML = '<div class="empty-state">势力聚合加载失败</div>'; return; }
    var list = r.data.data || [];
    if (!list.length) { host.innerHTML = '<div class="empty-state">暂无势力（关系网）</div>'; return; }
    var html = '';
    list.forEach(function (f) {
      html += '<div style="margin-bottom:12px;padding:8px 10px;background:rgba(255,255,255,0.04);border-left:3px solid rgba(167,139,250,0.5);border-radius:6px;">';
      // ── 势力名 + 首领（首领可带称号） ──
      html += '<div style="font-size:13px;color:rgba(212,165,116,0.95);">⚔ ' + escapeHtml(f.factionName)
        + (f.factionType ? ' <span style="font-size:10px;color:rgba(255,255,255,0.4);">(' + escapeHtml(f.factionType) + ')</span>' : '')
        + (f.leader && f.leader.name ? ' <span style="font-size:11px;color:#888;">· 首领 ' + escapeHtml(f.leader.name) + (f.leader.title ? '（' + escapeHtml(f.leader.title) + '）' : '') + '</span>' : '')
        + '</div>';

      // ── 势力谱系（称号链·TD-FACTIONREL-RANK-OBS·数组顺序=尊卑序·用名非ID） ──
      if (f.memberRoles && f.memberRoles.length) {
        var seq = f.memberRoles.map(function (r, i) {
          return (i + 1) + '.' + escapeHtml(r.name) + (r.meaning ? '（' + escapeHtml(r.meaning) + '）' : '');
        }).join(' > ');
        html += '<div style="font-size:11px;color:rgba(167,139,250,0.9);margin:4px 0;line-height:1.5;">🪜 谱系 ' + seq + '</div>';
      }

      // ── 身份桥（跨势力角色交汇·TD-FACTIONREL-RANK-OBS 带桥因：为何是桥） ──
      if (f.identityBridges && f.identityBridges.length) {
        html += '<div style="font-size:11px;color:rgba(244,114,182,0.9);margin:4px 0;">⟡ 身份桥 ' +
          f.identityBridges.map(function (b) {
            var cause = b.viaTag ? '（' + escapeHtml(b.viaTag) + '→' + escapeHtml(b.viaTargetName || '') + '）' : '';
            var tip = b.viaDetail ? ' title="' + escapeHtml(b.viaDetail) + '"' : '';
            return '<span' + tip + '>' + escapeHtml(b.name) + '↔' + escapeHtml(b.bridgeFactionName) + cause + '</span>';
          }).join('、') + '</div>';
      }

      // ── 势力间关系对（relationalFlags·父层） ──
      var rels = (f.relations || []);
      if (rels.length) {
        html += '<div style="font-size:11px;color:rgba(255,255,255,0.6);margin:2px 0;">势力间关系：</div>';
        rels.forEach(function (rel) {
          // targetFactionId 是势力 _id；name map 聚合里没有——用 targetFactionName 或截尾
          var tname = rel.targetFactionName || String(rel.targetFactionId || '').slice(-6);
          html += '<div style="font-size:11px;color:rgba(255,255,255,0.75);margin:2px 0 2px 10px;">→ ' + escapeHtml(rel.relationType || '关系') + ' <span style="color:rgba(212,165,116,0.9);">' + escapeHtml(tname) + '</span>';
          if (rel.strength != null) html += ' <span style="color:#888;font-size:10px;">(强度 ' + rel.strength + ')</span>';
          if (rel.constraints && rel.constraints.length) html += ' <span style="color:#f472b6;font-size:10px;">制约[' + escapeHtml(rel.constraints.join(',')) + ']</span>';
          html += '</div>';
        });
      } else {
        html += '<div style="font-size:11px;color:#888;margin:2px 0;">（无势力间关系）</div>';
      }

      // ── 成员人物网（关系层·用名非ID） ──
      if (f.members && f.members.length) {
        html += '<div style="font-size:11px;color:rgba(255,255,255,0.6);margin:4px 0 2px;">成员人物网：</div>';
        f.members.forEach(function (m) {
          html += '<div style="font-size:11px;color:rgba(255,255,255,0.8);margin:2px 0 2px 10px;">◈ ' + escapeHtml(m.name)
            + (m.title ? ' <span style="color:rgba(167,139,250,0.95);font-size:10px;">〔' + escapeHtml(m.title) + '〕</span>' : '')
            + (m.role ? ' <span style="color:#888;font-size:10px;">(' + escapeHtml(m.role) + ')</span>' : '');
          if (m.relationshipTags && m.relationshipTags.length) {
            var tags = m.relationshipTags.map(function (t) {
              return escapeHtml(t.tag) + '→' + escapeHtml(t.targetCharName);
            }).join('、');
            html += ' <span style="color:#aaa;font-size:10px;">' + tags + '</span>';
          }
          html += '</div>';
        });
      }

      html += '</div>';
    });
    host.innerHTML = html;
  }).catch(function (e) { host.innerHTML = '<div class="empty-state">加载失败: ' + escapeHtml(e.message || '') + '</div>'; });
}
