/**
 * qianlong-editor/tags-panel.js — 右栏关系标签面板（TD-B V2·B17）
 * 契约：GET /relationships → { relationships: [{tag,targetCharId,detail,yaobianBead}], reconstructed:[{...,_reconstructed}], tagsCount }
 * 一人多身份同 target 多条目平铺（定音②）；「（未标）」兜底组灰显（M4 兜底可视）。
 */
(function () {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  async function render() {
    const box = document.getElementById('qeTags');
    // ★TD-FACTIONREL-TL3（2026-09-18·令 §三 TL-3b-10·定音 #4）：势力维度无关系标签面板——
    //   渲染提示行并 return（**不发请求**；势力间关系归 relationalFlags·既有势力面板管）
    // ★TD-FACTIONREL-TL4（P1 §二-22）：天下大势同闸——Q-3 对象皆无 ⇒ 标签面板无物可载（不发请求）
    if (QE.state.ownerType === 'faction' || QE.state.ownerType === 'world') {
      box.innerHTML = QE.state.ownerType === 'world'
        ? '<div class="qe-empty">天下大势维度无关系标签面板（Q-3 对象皆无——天下大事不指单人）</div>'
        : '<div class="qe-empty">势力维度无关系标签面板（势力间关系归 relationalFlags·既有势力面板管）</div>';
      return;
    }
    try {
      const d = QE.state.tags = await QEApi.loadRelationships(QE.state.characterId, QE.state.saveId);
      const rels = d.relationships || [];
      const rec = d.reconstructed || [];
      let html = `<div class="qe-section-title">关系标签（${d.tagsCount || rels.length}）</div>`;
      if (!rels.length) html += '<div class="qe-empty">暂无标签——事件珠保存时填 tag 即建立</div>';
      rels.forEach(r => {
        // ★TD-PLAYERGUARD2 P2-7（2026-09-12 小地道·D3 定音）：手填标签（`yaobianBeadId` 为空·
        //   后端视图给 `manual:true`）标为**补记**——与"由珠子派生"的标签**视觉可区分**。
        //   ★不伪造珠、不改原文（定音 D3 逐字要求）：本处**只加标记**，不动 tag/detail/targetCharId。
        const manualBadge = r.manual
          ? '<span class="badge" style="background:#4a3a20;color:#e8c97a;margin-left:6px;" title="手填补记：未经珠子派生（D3 定音·保留原文）">补记</span>'
          : '<span class="badge rel" style="margin-left:6px;opacity:.75;" title="由潜龙珠派生（yaobianBeadId 指向事件珠）">派生</span>';
        html += `<div class="qe-card event" style="padding:8px;">
          <div class="row"><span class="badge rel">${esc(r.tag)}</span>${manualBadge}<span style="font-size:12px;">→ ${esc(r.targetCharId)}</span></div>
          <div style="font-size:12px;color:#b8b4d0;">${esc(r.detail)}</div>
          ${r.yaobianBead ? `<div style="font-size:11px;color:#7a9ac8;margin-top:4px;">↳ 爻变珠[${esc(r.yaobianBead.ageTag || '')}] ${esc((r.yaobianBead.summary || '').slice(0, 30))}</div>` : ''}
        </div>`;
      });
      if (rec.length) {
        html += `<div class="qe-section-title">（未标）兜底组</div>`;
        rec.forEach(r => {
          html += `<div class="qe-card pristine" style="padding:8px;opacity:.6;">
            <div class="row"><span class="badge">未标</span><span style="font-size:12px;">→ ${esc(r.targetCharId || '（无对象）')}</span></div>
            <div style="font-size:11px;color:#8a86a8;">${esc((r.detail || '').slice(0, 40))}</div>
          </div>`;
        });
        html += '<div style="font-size:11px;color:#6a6688;margin-top:4px;">灰显=珠在而标签未挂（幂等重建兜底视图·编辑事件珠补 tag 即归位）</div>';
      }
      box.innerHTML = html;
    } catch (e) {
      box.innerHTML = `<div class="qe-empty">标签加载失败: ${esc(e.message)}</div>`;
    }
  }

  window.QETags = { render };
})();
