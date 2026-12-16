/**
 * qianlong-editor/drill.js — 钻取书写（TD-B V3·B23 → P1·2026-09-03 雷定音 G3 层级链）
 * P1：元/会/运(cycle/epoch) → 世(era) → 年(year) → 月(month) → 日(day·保留接口) 逐层下钻。
 * 每层据 anchorPath=[{layer,index}] 逐层下沉；到"落珠层"（month/day·可定层）才能放事件珠。
 * 兼容旧单级（year/month·anchorYear），新层级走 anchorPath。
 */
(function () {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  // 层级链顺序（下钻方向）——★D-1/D-3（TD-DEADBUCKET-3 2026-09-13）：
  //   改前本文件自带 `CHAIN = ['era','year','month','day']` 与一段 `firstDepth` 三元式，
  //   与后端 `routes/qianlong.js` 的 `DRILL_CHAIN_BY_LAYER`／`services/qianlongService.js` 的
  //   `spanYears` **三份表**并存 ⇒ `month` 珠在链表上（可 `depth=day`）而服务层跨度 0
  //   ⇒ **200 + 空路径**（静默失败·判例㉒）。现两侧同源派生（后端 `config/time-hierarchy.js`
  //   的 `DRILL_PARENT_LAYER`；前端 `axis.js` 的同一张表）⇒ `month`/`hour`/`origin` 层
  //   **不在链上** ⇒ 前端**响亮拒钻**、后端同层 **400**。
  const CHAIN_BY_LAYER = QEAxis.DRILL_CHAIN_BY_LAYER;
  // ★★TD-20261001-D8SWEEP：下方 `SI` = **层名镜像·非权威·与权威同步**（**义① 层名的中文单字**）。
  //   权威 = `backend/config/time-hierarchy.js` 的 `TIME_HIERARCHY.LAYER_NAMES`（名→中文·8 键）＋
  //   `LAYER_ORDER`（层序）；**浏览器不能 `require` 后端**（本文件是静态直服的全局脚本）⇒ **只能镜像**。
  //   ★本表**只覆盖钻取链上的 4 层**（`era/year/month/day`）= **部分投影**，不是全表的副本。
  //   ★**漂移判据**（谁会发现）：权威加/改层时，本表**不会被自动发现**；发现它的是
  //     `public/js/qianlong-editor/axis.js` 的 `DRILL_CHAIN_BY_LAYER` —— 链上加/减层而本表缺键 ⇒
  //     钻取面板该层标题**回落成英文键**（渲染面即刻可见）。同族另 3 处镜像：
  //     `axis.js`（义② 子段名）· `bead-editor.js` 内联 `dim()`（8 键）· `settings-time-space.js LAYER_CN`（5 键）。
  const SI = { era: '世', year: '年', month: '月', day: '日' };

  async function start(fw) {
    const box = document.getElementById('qeDrillBox');
    if (!box) return;
    // 从父珠层决定首层展开：cycle/epoch→era；era→year；year→month（`month` 及以下**不支持钻取**）
    const firstDepth = QEAxis.firstDrillDepth(fw.layerType);
    if (!firstDepth) {
      // 与后端同判（判例㉑ 对称）：该层没有可展开的下一层 ⇒ **响亮**（不说"计算中"、不给空层）
      box.innerHTML = `<div style="font-size:12px;color:#e88a8a;">该珠层不支持钻取（layerType=${esc(fw.layerType || '(缺)')}·可钻层：${Object.keys(CHAIN_BY_LAYER).join('|')}）</div>`;
      return;
    }
    box.innerHTML = '<div style="font-size:12px;color:#8a86a8;">钻取路径计算中…</div>';
    try {
      // 首层 anchorPath=[]（从父珠起点展开）
      const r = await QEApi.drillPath(QE.state.characterId, QE.state.saveId, fw.entryId, firstDepth, undefined, []);
      renderLayer(box, fw, firstDepth, [], r.path || []);
    } catch (e) {
      box.innerHTML = `<div style="font-size:12px;color:#e88a8a;">钻取失败: ${esc(e.message)}</div>`;
    }
  }

  // 渲染某层：segs=该层段(含 anchor 选择)·当前 anchorPath·depth
  function renderLayer(box, fw, depth, anchorPath, segs) {
    if (!segs.length) { box.innerHTML = `<div style="font-size:12px;color:#e88a8a;">此层无可钻区间</div>`; return; }
    const isLeaf = depth === 'month' || depth === 'day';   // 落珠层（可放事件珠）
    const curPath = anchorPath.slice();
    let html = `<div class="qe-section-title">${SI[depth] || depth}（${segs.length} 段${isLeaf ? '· 点段落珠' : '· 点段下钻'}）</div><div class="qe-drill-nav">`;
    // 面包屑（已选路径）
    if (curPath.length) {
      const crumb = curPath.map(s => `${SI[s.layer] || s.layer}${s.index}`).join(' → ');
      html += `<div class="qe-drill-crumb">已选：${esc(crumb)}</div>`;
    }
    html += `<div>`;
    segs.forEach((sg, i) => {
      const ord = i + 1;
      const label = (sg.ageTag || '').split('·').pop() || `${SI[depth]}${ord}`;
      // 落珠层 → 放事件珠；非落珠层 → 继续下钻
      const d = isLeaf ? 'leaf' : 'drill';
      html += `<span class="qe-drill-seg" data-layer="${depth}" data-ord="${ord}" data-d="${d}"
        data-sp='${esc(JSON.stringify(sg.spacetime))}' data-tag="${esc(sg.ageTag || '')}"
        data-labels='${esc(JSON.stringify(sg.labels || null))}' title="${esc(sg.ageTag || '')}"
        style="${isLeaf ? 'border-color:#4a3a5c;color:#c8a0e8;' : ''}">${esc(label)}${sg.labels && sg.labels.eraLabel ? `<i style="font-style:normal;color:#6a86a8;font-size:10px;"> ${esc(sg.labels.eraLabel)}</i>` : ''}</span>`;
    });
    html += `</div>`;
    // 落珠层展开计数提示
    if (isLeaf) html += `<div style="font-size:11px;color:#8a86a8;margin-top:6px;">点任一段在此落事件珠（draft 自动定层=${depth}）</div>`;
    box.innerHTML = html;

    box.querySelectorAll('.qe-drill-seg').forEach(el => {
      const layer = el.dataset.layer, ord = Number(el.dataset.ord), d = el.dataset.d;
      el.addEventListener('click', () => {
        if (d === 'leaf') {
          // 落珠层：预填编辑卡（spacetime + ageTag + labels + layerType=depth）
          const sp = JSON.parse(el.dataset.sp);
          const labels = JSON.parse(el.dataset.labels || 'null');
          QE.emit('select', { kind: 'new', bead: null, layerType: layer, ageTag: el.dataset.tag, spacetime: sp, labels, summaryPrefill: '', detailPrefill: '' });
        } else {
          // 非落珠层：追加锚点·下钻下一层——★D-3：用**本珠自己的链**（唯一来源 `QEAxis`），
          //   不再用全局 `CHAIN` 的 `indexOf+1` 兜底（改前那式对 `era` 珠会给出链外的 `era`）。
          const chain = CHAIN_BY_LAYER[fw.layerType] || [];
          const nextPath = curPath.slice(); nextPath.push({ layer, index: ord });
          const nextDepth = chain[chain.indexOf(layer) + 1];
          const box2 = document.getElementById('qeDrillBox');
          if (!nextDepth) {   // 已到链末（`day`）⇒ 响亮（后端同形 400）
            box2.innerHTML = '<div style="font-size:12px;color:#e88a8a;">已到链末——此段为最细可落珠层</div>';
            return;
          }
          box2.innerHTML = '<div style="font-size:12px;color:#8a86a8;">下钻中…</div>';
          QEApi.drillPath(QE.state.characterId, QE.state.saveId, fw.entryId, nextDepth, undefined, nextPath)
            .then(r => renderLayer(box2, fw, nextDepth, nextPath, r.path || []))
            .catch(e => { box2.innerHTML = `<div style="font-size:12px;color:#e88a8a;">下钻失败: ${esc(e.message)}</div>`; });
        }
      });
    });
  }

  window.QEDrill = { start };
})();
