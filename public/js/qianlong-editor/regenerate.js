/**
 * qianlong-editor/regenerate.js — 框架珠重建按钮（TD-B V4·B26）
 * 幂等缺省（skipped 静默提示）/ force 需确认弹窗（明示保肉不双生语义）→ 返回四数明示。
 */
(function () {
  'use strict';

  async function run(force) {
    const s = QE.state;
    if (force && !window.confirm('强制重建：只拆 pristine 骨架珠（「此段待叙事填充/正在书写」模板态），\n玩家填过血肉的框架珠与一切事件珠不动（保肉不双生）。\n\n确定继续？')) return;
    try {
      // E5 修订（2026-09-02 雷定音）：缺省锚=大荒历故事起点（后端 calendar.startTime 解析）——
      // 不再默认带 localStorage 当前档当参照；referenceSaveId 留作将来「某档时刻」显式工具位。
      // ★TD-PLAYERGUARD2 P2-8（2026-09-12）：带 `gameId`（玩家角色 UserCharacter 无 gameId 字段·
      //   D2 定音不加 ⇒ **模板层**重建须由前端带书号；档内重建由后端从存档取·此参无副作用）。
      const r = await QEApi.regenerate(s.characterId, s.saveId, force, null, s.gameId);
      const fbNote = r.referenceFallback ? `（参照档 ${r.referenceFallback.slice(-8)} 已失效·已回落历法起点）` : '';
      if (r.skipped) {
        QE.result('✅ 框架珠已齐备（幂等跳过·existing=' + (r.existing != null ? r.existing : '—') + '）' + fbNote, true);
      } else {
        QE.result(`✅ 重建完成：拆骨架 ${r.deleted || 0} · 保血肉 ${r.preserved || 0} · 新生 ${r.created}${fbNote}`, true);
      }
      await reload();
    } catch (e) {
      QE.result('❌ 重建失败: ' + e.message + '（后端是否在跑？）', false);
    }
  }

  async function reload() {
    const d = await QEApi.loadQianlong(QE.state.characterId, QE.state.saveId);
    QE.state.data = d;
    QETree.render();
    QE.emit('select', null);
  }

  window.QERegen = { run };
})();
