/**
 * qianlong-editor/state.js — 编辑器全局态（TD-B V1·B9）
 * 照 scene-editor/state.js 极简先形：全局命名空间 + 简易 pub/sub。
 */
(function () {
  'use strict';
  const listeners = {};
  window.QE = {
    TEMPLATE_SAVE_ID: '__template__',   // TD-B2·B2-14：哨兵档（与后端 qianlongService.TEMPLATE_SAVE_ID 同值）
    state: {
      characterId: null,   // URL ?characterId=
      saveId: '__template__',  // TD-B2·B2-14：缺省=模板层（角色过去正源·免选档——「没有找到存档」报错根除）
      mode: 'template',    // TD-B2·B2-14：template=模板层（全编辑）| readonly-save=档内副本对照（只读·E4 修改权候 TD-B3）
      gameId: null,
      charName: '',
      data: null,          // GET /qianlong 响应 { groups, relationshipTags, ... }
      tags: null,          // GET /relationships 响应
      selected: null,      // { kind: 'fw'|'evt'|'year', bead, path[] }
      dirty: false
    },
    on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); },
    emit(evt, payload) { (listeners[evt] || []).forEach(fn => { try { fn(payload); } catch (e) { console.error('[QE state]', e); } }); },
    toast(msg, ms = 3200) {
      const t = document.getElementById('qeToast');
      if (!t) return;
      t.textContent = msg; t.style.display = 'block';
      clearTimeout(t._timer);
      t._timer = setTimeout(() => { t.style.display = 'none'; }, ms);
    },
    // 常驻结果条（2026-09-02 雷定音）：关键操作成败有据——不自动消失·手动关闭。
    // 用途：重建/同步/保存等写操作的最终回执（区别于 toast=轻提示）。
    result(msg, ok) {
      const bar = document.getElementById('qeResultBar');
      if (!bar) return;
      document.getElementById('qeResultText').textContent = msg;
      bar.className = 'qe-resultbar ' + (ok === false ? 'err' : 'ok');
    }
  };
})();
