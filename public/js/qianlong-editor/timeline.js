/**
 * qianlong-editor/timeline.js — 中栏编年时间轴（2026-09-03 雷定音：中栏太宽又空·设计成"来时之路"）
 * 双入口：
 *  A renderOverview()   — 空选总览（方案B）：全链宏图——一生一条河，事件珠打点·框架层带·点珠选中。
 *  B fwAxisHtml(fw)     — 编年时间轴（方案A）：选中框架珠时画该层横向年轴，事件珠按连续年位打点·点珠选中。
 * 核心：八维 spacetime 压成连续绝对年数 contYears（含月/日/辰小数）→ 可定位可排轴。
 */
(function () {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  // 连续绝对年数（★D-1：改前是本文件**自带的第三份**轴实现 —— 分数轴，但把 `hour:-1` 当 0）
  //   ⇒ 现读唯一入口 `QEAxis`（与后端 `toTotalYears` 逐字同口径；
  //      `hour` 是**辰**（一日 12 辰·零基辰位 0..11）⇒ 除数 12×30×12 = 4320，**非 8640**）。
  //   ★口径变更说明（判例㉒ 不许静默改数）：改前"把 -1 当 0"是**前端单方面的第三口径**，
  //     后端按负偏移算（差 1 辰）⇒ 本处与宿主判定（`tree-renderer`）**统一到后端口径**。
  //   ★★D4-1（TD-DEADBUCKET-4）选了 **(b) 哨兵归零**：`hour:-1`（哨兵「映」）**两侧同时**规整为 0
  //     （后端 `config/time-hierarchy.js` ／ 本处读的 `axis.js`，同式同口径）⇒ 该第三口径就此消失，
  //     且归一形态珠/框架的轴位**两侧同等上移 1 辰** ⇒ 相对位置不变（宿主/父层关系逐颗不变）。
  function contYears(sp) { return QEAxis.totalOf(sp); }
  function spanYears(layerType) { return QEAxis.spanYears(layerType); }
  function subCount(layerType) { return QEAxis.subCount(layerType); }
  function subName(layerType) { return QEAxis.subName(layerType); }

  function allGroups() { return QE.state.data?.groups || {}; }
  function allEvts() { return allGroups().eventBeads || []; }
  function allFw() { return [...(allGroups().frameworkHigh || []), ...(allGroups().eraFramework || []), ...(allGroups().yearFramework || [])]; }

  // 挂珠点 click → 选中事件珠（link→QEEditor 链路·供 fwAxis 与总览共用）
  function hookDots(container) {
    container.querySelectorAll('.qe-axis-dot').forEach(el => {
      const id = el.dataset.evt;
      const bead = allEvts().find(x => x.entryId === id);
      if (bead) el.addEventListener('click', ev => { ev.stopPropagation(); QE.emit('select', { kind: 'evt', bead, key: 'evt:' + bead.entryId }); });
    });
  }

  // ── 方案B：空选总览（全链宏图·一生一条河）── 填满 #qeCenter ──
  function renderOverview() {
    const box = document.getElementById('qeCenter');
    if (!box) return;
    const evts = allEvts();
    const fw = allFw();
    const all = [...evts, ...fw].map(b => ({ b, t: contYears(b.spacetime) })).filter(x => x.t !== null);
    if (!all.length) {
      box.innerHTML = `<div class="qe-card pristine"><div class="qe-empty">该角色暂无框架珠——点顶栏「确保框架齐备」生成链</div></div>`;
      return;
    }
    let start = Math.min(...all.map(x => x.t)), end = Math.max(...all.map(x => x.t));
    if (end - start < 1) end = start + 1;
    const span = end - start;
    // 层带：每颗框架珠取其 [t, t+spanYears] 区段画色带（顶部层级=cycle/epoch/origin 深色）
    let band = '';
    fw.forEach(f => {
      const t = contYears(f.spacetime); if (t === null) return;
      const s = Math.max(0, (t - start) / span * 100);
      const e = Math.min(100, ((t + spanYears(f.layerType)) - start) / span * 100);
      const isTop = f.layerType === 'cycle' || f.layerType === 'epoch' || f.layerType === 'origin';
      band += `<div class="qe-axis-band ${isTop ? 'top' : ''}" style="left:${s.toFixed(2)}%;width:${Math.max(0.5, e - s).toFixed(2)}%" title="${esc(f.ageTag || f.layerType)}"></div>`;
    });
    // 事件珠散点（带 data-evt·点=选中）
    let dots = '';
    evts.forEach(b => {
      const t = contYears(b.spacetime); if (t === null) return;
      const frac = ((t - start) / span * 100);
      const cur = b.ageTag && b.ageTag.includes('进行中') ? ' cur' : '';
      dots += `<div class="qe-axis-dot${cur}" data-evt="${esc(b.entryId)}" style="left:${frac.toFixed(2)}%" title="${esc(b.ageTag || '')}｜${esc((b.summary || '').slice(0, 20))}">●</div>`;
    });
    box.innerHTML = `
      <div class="qe-card">
        <div class="row"><strong>🐉 她的来时之路 · 全链</strong><span class="badge rel">${all.length} 珠</span></div>
        <div class="qe-axis qe-axis-overview">
          <div class="qe-axis-line"></div>
          ${band}${dots}
          <div class="qe-axis-stem"></div>
        </div>
        <div class="qe-axis-legend">
          <span><i class="lg-dot"></i>事件珠（点●选中）</span>
          <span><i class="lg-band"></i>框架层段</span>
          <span class="qe-legend-hint" id="qeBackToTree">↩ 回左栏选层看编年</span>
        </div>
      </div>`;
    hookDots(box);
    const back = document.getElementById('qeBackToTree');
    if (back) back.addEventListener('click', () => QE.emit('select', null));
  }

  // ── 方案A：编年时间轴 HTML（选中框架珠时嵌入卡内）──
  function fwAxisHtml(fw) {
    const start = contYears(fw.spacetime);
    if (start === null) return '';
    const span = spanYears(fw.layerType);
    const end = start + span;
    const layerType = fw.layerType;
    const sn = subName(layerType);
    // 子刻度数：世→30年·年→12月·运→12世·会→30运·元→12会（防爆表上限30）
    const cnt = Math.min(subCount(layerType), 30);
    // ★D4-2（TD-DEADBUCKET-4 2026-09-13）：改前此处是**内联层表**
    //   （`era?'30 年':year?'12 月':cycle?'12 世':epoch?'30 运':…`）——与 `QEAxis.subCount()+subName()`
    //   **等值但未收敛**（P3 §四 C.2 点名）⇒ 现从**唯一入口** `QEAxis` 派生，本文件不再持层事实。
    //   口径：`cnt`（子段数，防爆表截 30）＋ `sn`（子段名）—— `era` ⇒「30 年」/ `cycle` ⇒「12 世」/
    //   `epoch` ⇒「30 运」/ `year` ⇒「12 月」（四例与改前逐字同值；`origin` 改前落兜底支路，现为「12 会」）。
    const layerLabel = `${cnt} ${sn}`;
    const evts = allEvts().filter(b => { const t = contYears(b.spacetime); return t !== null && t >= start && t < end; });
    let dots = '';
    evts.forEach(b => {
      const t = contYears(b.spacetime);
      const frac = ((t - start) / span * 100);
      const cur = b.ageTag && b.ageTag.includes('进行中') ? ' cur' : '';
      dots += `<div class="qe-axis-dot${cur}" data-evt="${esc(b.entryId)}" style="left:${frac.toFixed(2)}%" title="${esc(b.ageTag || '')}｜${esc((b.summary || '').slice(0, 20))}">●</div>`;
    });
    return `<div class="qe-fwaxis">
      <div class="qe-fwaxis-head"><span>编年 · ${layerLabel}</span>
        <span class="qe-fwaxis-hit">◆ ${evts.length} 事件珠已落</span></div>
      <div class="qe-axis qe-axis-fwit">
        <div class="qe-axis-line"></div>
        <div class="qe-axis-band"></div>
        ${ticksHtml(layerType, cnt, sn)}
        ${dots}
        <div class="qe-axis-stem"></div>
      </div>
      <div class="qe-fwaxis-sub">${evts.length ? evts.length + ' 颗事件珠已落 · 点●查看/修订' : '该层暂无事件珠——点下方「钻取书写」往此段落珠'}</div>
    </div>`;
  }

  function ticksHtml(layerType, cnt, sn) {
    const step = Math.max(1, Math.round(cnt / 7));
    let t = '';
    for (let i = 0; i < cnt; i++) {
      t += `<div class="qe-axis-tick" style="left:${((i / cnt) * 100).toFixed(2)}%"></div>`;
      if (i % step === 0 || i === cnt - 1) {
        t += `<div class="qe-axis-ticklabel" style="left:${((i / cnt) * 100).toFixed(2)}%">${i + 1}${sn}</div>`;
      }
    }
    return t;
  }

  window.QETimeline = { renderOverview, fwAxisHtml, hookDots };
})();
