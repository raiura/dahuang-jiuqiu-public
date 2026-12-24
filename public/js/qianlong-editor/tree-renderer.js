/**
 * qianlong-editor/tree-renderer.js — 左栏八层树（TD-B V1·B14）
 * 框架珠=骨架节点（D3 只读）；事件珠按 spacetime 挂世/年节点；**没有宿主**的事件珠（无坐标 / 坐标在框架覆盖范围外 / `spacetime={}`）→「未定位」兜底枝（M4·P1-1 判据）。
 * 惰性语义（M5）=渲染层折叠展开（数据一次全量·非分页 API）。
 */
(function () {
  'use strict';

  // ★★TD-DEADBUCKET-3（2026-09-13 · D-1「统一两轴」·判例㉑ 单入口）：
  //   本文件改前自带一份 **年轴** `totalOf`（只算 origin/epoch/cycle/era/year）——与后端分数轴
  //   （`config/time-hierarchy.js:75-97 toTotalYears`·含月/日/辰小数）**不是一套轴** ⇒ P3 全库穷举
  //   证伪：前端轴新越界 **5,896 段**（536 颗非归一形态珠 × 末年 11 段 ⇒ 5,720 段挂「下一世」、
  //   176 段落「未定位」）＋ C-2 漏报窗口 `∪后端\∪前端 = 16.0164 年`。
  //   ⇒ 现改为**读唯一入口** `QEAxis`（`public/js/qianlong-editor/axis.js`）：
  //     `totalOf` = 后端 `toTotalYears` 逐字同口径（`hour` 是**辰**·零基辰位 0..11；哨兵「映」
  //     `hour:-1` 按 D4-1 选 (b) 归 0 —— 前后端**同式**）；无坐标/空对象 ⇒ `null`。
  //   ★同文件内三处内联 span 三元式（改前 :73/:99/:148）一并收敛到 `QEAxis.hostSpanYears`。
  //   ★接线落点（判例⑯ 接线了≠接在生产链上）：`qianlong-editor.html:133` 在**本文件之前**加载 axis.js。
  const totalOf = (sp) => QEAxis.totalOf(sp);

  // ★TL-4 补修（2026-09-19 雷 B 案定音「高层补全+折叠」）：折叠能力落地（文件头 M5 愿景兑现）——
  //   平铺行模型的子树 = **DFS 连续段**（父行之后紧跟其后代行，直到 depth ≤ 父行深度的行为止）。
  //   折叠状态按珠键（fw:entryId）记忆·**跨重渲存活**（选中行高亮会整体重渲——态存 Set 不存元素）；
  //   world 域默认收起会组（depth===1 有子者·雷定音「会组默认收起」）；角色/势力域维持全展开。
  const foldState = { seededFor: null, collapsed: new Set() };
  /** 行深度：真 DOM 走 className（classList.add 反射进串）·vm 桩走 classes 数组（双通道） */
  function depthOf(el) {
    let m = /qe-depth-(\d+)/.exec(String(el.className || ''));
    if (m) return Number(m[1]);
    if (Array.isArray(el.classes)) { m = /qe-depth-(\d+)/.exec(el.classes.join(' ')); if (m) return Number(m[1]); }
    return 0;
  }

  // 历法标签（2026-09-02 雷定音历法模型）：节点挂年号小标（轩辕历N年/前N年）+tooltip 三标全量
  function calSpan(labels) {
    const s = document.createElement('span');
    s.className = 'qe-cal';
    s.textContent = labels?.eraLabel || '';
    s.title = labels ? `${labels.dahuangLabel}｜${labels.hjgLabel}｜${labels.relativeLabel}` : '';
    return s;
  }

  function nodeEl(label, badge, badgeCls, onClick, children, labels) {
    const div = document.createElement('div');
    div.className = 'qe-node' + (QE.state.selected && QE.state.selected.key === label ? ' selected' : '');
    const t = document.createElement('span'); t.textContent = label;
    const b = document.createElement('span'); b.className = 'tag ' + badgeCls; b.textContent = badge;
    div.appendChild(t); div.appendChild(b);
    if (labels) div.appendChild(calSpan(labels));
    if (onClick) div.addEventListener('click', onClick);
    // 子节点包进 .qe-children（P1 嵌套树·缩进层级·非塞进 flex 行）
    if (children && children.length) {
      const cw = document.createElement('div'); cw.className = 'qe-children';
      children.forEach(c => cw.appendChild(c));
      div.appendChild(cw);
    }
    return div;
  }

  // ★TD-20261211-FRONTEND-ROSTERUI（B1~B5·事件行的世标显示·只显示不改）
  //   改前：事件节点只有「摘要 + 事件徽记」⇒ 名册行（自身 ageTag 本身是**正确**的）看不出自己是第几世；
  //         它挂在**旧框架**节点下 ⇒ 视觉上被读成旧世标（大荒神朝第2334世 / 落星剑宗第67世 那个旧轴）。
  //   改后：事件行**直接显示自身 ageTag**；自身世标与**父框架**世标不同 ⇒ 同时显示两个世标 + 「框架待迁移（旧轴）」提示。
  //   ★纯显示层：不重算世标·不推算绝对年·**不回写任何数据**·不碰后端接口。
  /** ageTag 里的世号（第N世 → N；非世级 → null） */
  function eraNoOf(ageTag) {
    const m = /第\s*(\d+)\s*世/.exec(String(ageTag || ''));
    return m ? Number(m[1]) : null;
  }
  /**
   * 名册行形态判据：layerType=era 且 spacetime 有 year 而**无** origin/epoch/cycle/era 键
   * （名册写口按人物事件线写的绝对年形态·与层级坐标的框架/事件珠不同形）。
   */
  function isRosterEraBead(b) {
    if (!b || b.layerType !== 'era') return false;
    const sp = b.spacetime || {};
    if (sp.year === undefined || sp.year === null) return false;
    return !('origin' in sp) && !('epoch' in sp) && !('cycle' in sp) && !('era' in sp);
  }
  /**
   * 事件行的世标显示：
   *   · 恒显示**自身** ageTag（B1/B4：普通事件珠异常归组时同样保留自身层标）；
   *   · 自身世号 ≠ 父框架世号 ⇒ **同时显示两个世标** + 提示（B2）：
   *       名册行 ⇒ 「框架第M世（旧轴）」+「框架待迁移」；
   *       其它世级事件 ⇒ 「框架第M世（旧轴）」+ 中性提示「归组世标不一致」（不冒充旧轴结论）。
   *   ★父框架世号取**父节点自己的 ageTag**（读自数据·不改写）。
   */
  function attachAgeInfo(node, bead, hostFw) {
    const own = String((bead && bead.ageTag) || '').trim();
    const ownNo = eraNoOf(own);
    const hostTag = hostFw ? String(hostFw.ageTag || '').trim() : '';
    const hostNo = eraNoOf(hostTag);
    if (own) {
      const s = document.createElement('span');
      s.className = 'qe-age';
      s.textContent = own;
      s.title = '此珠自身层标（读自数据·未经重算）';
      s.style.cssText = 'font-size:11px;color:#8ab;margin-left:6px;padding:0 4px;border:1px solid rgba(138,170,221,.45);border-radius:3px;';
      node.appendChild(s);
    }
    if (ownNo === null || hostNo === null || ownNo === hostNo) return;
    const rosterish = !!(bead && bead.isRoster) || isRosterEraBead(bead);
    const tip = (rosterish ? '名册' : '此珠') + '第' + ownNo + '世 / 父框架第' + hostNo
      + '世（旧轴）——' + (rosterish ? '框架待迁移（数据面另批·本批只显示不改）' : '归组世标不一致·请核对宿主框架');
    const s2 = document.createElement('span');
    s2.className = 'qe-age qe-age-fw';
    s2.textContent = '框架第' + hostNo + '世（旧轴）';
    s2.title = tip;
    s2.style.cssText = 'font-size:11px;color:#e8b96a;margin-left:4px;padding:0 4px;border:1px solid rgba(232,185,106,.55);border-radius:3px;';
    const s3 = document.createElement('span');
    s3.className = 'qe-flag';
    s3.textContent = rosterish ? '框架待迁移' : '归组世标不一致';
    s3.title = tip;
    s3.style.cssText = 'font-size:11px;font-weight:700;color:#e07070;margin-left:4px;';
    node.appendChild(s2);
    node.appendChild(s3);
    node.classList.add('qe-age-mismatch');
  }

  function render() {
    const box = document.getElementById('qeTree');
    box.innerHTML = '';
    const d = QE.state.data;
    if (!d) { box.innerHTML = '<div class="qe-empty">无数据</div>'; return; }
    const g = d.groups;
    // ★2026-09-24（雷实测抓获「世的数字排序又乱了」）：**渲染前按唯一轴自排序**——
    //   改前直接消费后端数组序；而后端 GET 排序键 `spacetime.year` 对势力/归并珠是**失效键**
    //   （分层坐标下 year 是层内恒值·如合欢宗世级珠全 = 20），且归并（W7 insertMany）同毫秒
    //   createdAt ⇒ Mongo 并列序不确定 ⇒ 树乱序（生产实证：第55运下 656/655/654/653/651/649…）。
    //   ⇒ 排序的唯一权威 = `QEAxis.totalOf`（判例㉑·与后端 toTotalYears 同式）；无坐标排尾（稳定）。
    const byAxis = (a, b) => {
      const ta = totalOf(a.spacetime), tb = totalOf(b.spacetime);
      if (ta === null && tb === null) return 0;
      if (ta === null) return 1;
      if (tb === null) return -1;
      return ta - tb;
    };
    const fwHigh = (g.frameworkHigh || []).slice().sort(byAxis);
    const eras = (g.eraFramework || []).slice().sort(byAxis);
    const years = (g.yearFramework || []).slice().sort(byAxis);
    const evts = (g.eventBeads || []).slice().sort(byAxis);

    // 凡龄角色（D4 改判）：年级框架替换世层——树顶提示层级随年岁晋升（M6 留观）
    if (eras.length === 0 && years.length > 0) {
      const hint = document.createElement('div');
      hint.style.cssText = 'font-size:11px;color:#6a6688;padding:2px 8px 8px;';
      hint.textContent = '凡龄角色 · 年级框架（层级随年岁晋升）';
      box.appendChild(hint);
    }

    // 事件珠挂枝：按 totalOf 坐标匹配世/年框架节点；**没有宿主**⇒未定位兜底枝（M4）
    // ★P1-1（TD-DEADBUCKET 2026-09-12）：判据从"**没有坐标**"改成"**没有宿主**"——
    //   改前是 `const key = host ? host.entryId : <空键字面量>`：找不到宿主就塞进一个**空键桶**，
    //   而全仓**没有任何一处读该键**（读侧只有 `attach[fw.entryId]`（:88）与 `unlocated`（:148-156））
    //   ⇒ 有坐标但落不进任何框架珠区间的事件珠**永久从 UI 消失**（看不见 ⇒ 选不中 ⇒ 再也改不了）。
    //   ⇒ 判据唯一入口 = 「有没有宿主」，三种形态一网打尽：
    //     ① 完全无 `spacetime`（`totalOf(undefined) === null`）；
    //     ② 有 `spacetime` 但坐标落在框架覆盖范围之外（雷那颗：`t=1269690` < 首世起点 `1269699`）；
    //     ③ `spacetime = {}`（值全缺 ⇒ `totalOf({}) = NaN`，**既非 null 也匹配不上宿主**·同一死桶第二形态）。
    const attach = {};   // key=框架珠 entryId → [事件珠]
    const unlocated = [];
    evts.forEach(eb => {
      const t = totalOf(eb.spacetime);
      const host = t === null ? null : [...eras, ...years, ...fwHigh].find(fw => {
        const s = totalOf(fw.spacetime);
        if (s === null) return false;
        const span = QEAxis.hostSpanYears(fw.layerType);              // ★D-1：span 表唯一入口（改前此处内联三元式）
        return t >= s && t < s + span;
      });
      if (!host) { unlocated.push(eb); return; }          // ★判据＝没有宿主（不是"没有坐标"）
      (attach[host.entryId] = attach[host.entryId] || []).push(eb);
    });

    // P1（2026-09-03 雷定音 G3）：元/会/运(cycle/epoch) 为顶级 → 世(era) 挂其下 → 年(year) 挂世下——
    // 嵌套树（缩进层级·非平铺）——排版直观。
    // ★C-3（TD-DEADBUCKET-2 2026-09-13 小地道）：**`start` 必须有限**——改前缺这道守卫，
    //   `Number.isFinite` 缺位时 `start === null` 参与数值比较会被转成 `0`
    //   ⇒ 整式退化为 `s >= 0 && s < span`（cycle 360 / epoch 10800）⇒ **孤儿世过滤器误判"已被覆盖"**
    //   （`eras.filter(er => !fwHigh.some(f => bySpan(er, totalOf(f.spacetime), span)))`）
    //   ⇒ 该世不进孤儿支；而 `flatFor` 又因 `fwStart === null` 提前返回 ⇒
    //   **世与其上的事件珠整枝消失**（第四条归宿·"宿主不被渲染"）。
    //   判据：`start` 非有限（null / undefined / NaN）⇒ **恒不匹配**（该珠子不能当"覆盖者"）。
    const bySpan = (fw, start, span) => { const s = totalOf(fw.spacetime); return Number.isFinite(start) && s !== null && s >= start && s < start + span; };

    // ★TL-3 视觉补修（2026-09-18 雷实测抓获「会下面直接跟了世·拉到底运下面又挂着世」——
    //   每颗世珠**渲两次**）：改前 `flatFor` 把 **epoch（会）与 cycle（运）并列挂 era**（两分支
    //   各 `eras.filter(...)`），而会/运同在 `fwHigh` 顶级各渲一次 ⇒ era 被会渲一遍、被运再渲一遍
    //   （Playwright 实证：`第361世` 节点数 = 2·tests/qianlong-editor-faction-tree.spec.js）。
    //   角色侧少有会级珠 ⇒ 长期未暴露；势力 57 运会/667 世才踩出。
    //   ⇒ 改为**逐级归巢单链**（判例㉑）：元→会→运→世→年，每层只挂**下一层**；
    //   孤儿判据同链（孤儿世 = 无**运**覆盖——会不再直接挂世；孤儿运 = 无会覆盖；孤儿会 = 无元覆盖）。
    const origins = fwHigh.filter(b => b.layerType === 'origin');
    const epochs = fwHigh.filter(b => b.layerType === 'epoch');
    const cycles = fwHigh.filter(b => b.layerType === 'cycle');
    const CHILD_POOL = { origin: epochs, epoch: cycles, cycle: eras, era: years };

    // 递归挂子：事件珠（attach[entryId]）+ 下一层框架（逐级归巢单链·见上注）
    // 修复（2026-09-03 雷缉「折叠全堆在一起」）：此前 parent.appendChild(n) 直接塞进父节点 flex 行
    // → 子节点横向挤在行内堆叠。改为把子节点收集成数组·包进 .qe-children 容器（竖排缩进·非塞进 flex 行）。
    // 修复（2026-09-03 雷缉「只能点运点不到世」）：child 不能塞进父节点 clickable div（父 div 覆盖子区）
    // → 改为平铺：父运一行 + 子世/孙年/事件各为独立可点行（margin-left 缩进表现层级·非 DOM 嵌套）。
    const flatFor = (fw, depth) => {
      const fwStart = totalOf(fw.spacetime);
      const span = QEAxis.hostSpanYears(fw.layerType);               // ★D-1：span 表唯一入口（改前内联三元式）
      const out = [];
      // 父节点行（depth=当前层）
      (attach[fw.entryId] || []).forEach(eb => {
        // ★TD-20261222-ROSTER-LEADER-TIME：isRoster 由后端名册域判据给出——名册档案只读卡，不走事件编辑。
        const isRoster = !!eb.isRoster;
        const nodeKind = isRoster ? 'roster' : 'evt';
        const n = nodeEl('· ' + (eb.summary || '').slice(0, 18), isRoster ? '名册' : '事件', isRoster ? 'fw' : 'evt',
          (ev) => { ev.stopPropagation(); QE.emit('select', { kind: nodeKind, bead: eb, key: nodeKind + ':' + eb.entryId }); }, null, eb.labels);
        n.classList.add('qe-evt-node', 'qe-depth-' + (depth + 1));
        if (isRoster) n.classList.add('qe-roster-node');
        n.dataset.qeKey = nodeKind + ':' + eb.entryId;               // ★折叠态按珠键记忆（TL-4 补修）
        // ★TD-20261211-FRONTEND-ROSTERUI（B1/B2）：事件行显示**自身** ageTag；与父框架（fw）世标不同 ⇒ 双世标 + 框架待迁移提示
        attachAgeInfo(n, eb, fw);
        out.push(n);
      });
      if (fwStart === null) return out;
      const childPool = CHILD_POOL[fw.layerType];                    // 逐级归巢：只挂下一层（year 无键 ⇒ 叶子）
      if (childPool) {
        childPool.filter(ch => bySpan(ch, fwStart, span)).forEach(ch => {
          const hasEvt = (attach[ch.entryId] || []).length;
          const chN = nodeEl(ch.ageTag || ch.layerType, hasEvt ? '◆' + ch.layerType : ch.layerType, 'fw',
            () => QE.emit('select', { kind: 'fw', bead: ch, key: 'fw:' + ch.entryId }), null, ch.labels);
          chN.classList.add('qe-hier-child', 'qe-depth-' + depth);
          chN.dataset.qeKey = 'fw:' + ch.entryId;                    // ★折叠态按珠键记忆（TL-4 补修）
          if (hasEvt) chN.classList.add('qe-has-evts');
          out.push(chN);
          out.push(...flatFor(ch, depth + 1));
        });
      }
      return out;
    };

    // 建带子节点的框架珠节点：父行 + 子/孙平铺（各自独立可点行）
    const appendFwWithChildren = (fw) => {
      const rows = flatFor(fw, 1);
      const parentRow = nodeEl(fw.ageTag || fw.layerType, fw.layerType, 'fw',
        () => QE.emit('select', { kind: 'fw', bead: fw, key: 'fw:' + fw.entryId }), null, fw.labels);
      parentRow.classList.add('qe-depth-0');
      parentRow.dataset.qeKey = 'fw:' + fw.entryId;                  // ★折叠态按珠键记忆（TL-4 补修）
      box.appendChild(parentRow);
      rows.forEach(r => box.appendChild(r));
    };

    if (fwHigh.length) {
      const st = document.createElement('div'); st.className = 'qe-section-title'; st.textContent = '元 / 会 / 运'; box.appendChild(st);
      // ★逐级归巢顶级序列（TL-3 视觉补修）：元 → 孤儿会（无元覆盖）→ 孤儿运（无会覆盖）→ 孤儿世（无运覆盖）。
      //   孤儿判据与挂子判据同一入口 `bySpan`（判例㉑ 不许两套判据）；
      //   孤儿世判据改前是「无 fwHigh 覆盖」（会也算覆盖者——会与运并列挂世正是双渲根因），现只看**运**。
      origins.forEach(fw => appendFwWithChildren(fw));
      epochs.filter(ep => !origins.some(o => bySpan(ep, totalOf(o.spacetime), QEAxis.hostSpanYears('origin')))).forEach(fw => appendFwWithChildren(fw));
      cycles.filter(cy => !epochs.some(ep => bySpan(cy, totalOf(ep.spacetime), QEAxis.hostSpanYears('epoch')))).forEach(fw => appendFwWithChildren(fw));
      eras.filter(er => !cycles.some(cy => bySpan(er, totalOf(cy.spacetime), QEAxis.hostSpanYears('cycle')))).forEach(er => appendFwWithChildren(er));
    } else if (eras.length) {
      const st = document.createElement('div'); st.className = 'qe-section-title'; st.textContent = '世'; box.appendChild(st);
      eras.forEach(er => appendFwWithChildren(er));
    }
    // ★C-5（TD-DEADBUCKET-2 2026-09-13 小地道）：**年珠双渲**——改前本段**无条件**再渲一遍 `years`，
    //   而世珠覆盖的年珠**已在 `flatFor(era)`（上方 `:113-123`）里渲过一次** ⇒ **同一个框架节点渲两次**
    //   （判据式：`years.length > 0 ∧ ∃era: bySpan(yr, totalOf(era.spacetime), 30)`；真库当前 0 年珠
    //   ⇒「靠数据干净」撑住·era/year 共存即复现）。
    //   修法与孤儿世（`:141`）**同一手法·同一判据入口 `bySpan`（判例㉑ 不许两套判据）**：
    //   只把**没有任何世珠覆盖**的年珠放进「年（凡龄）」段 ⇒ 每个框架节点**恰渲一次**。
    // ★D-7 甲案（INV-20260929-QEAXIS §六 Q-1 · 2026-09-29 T0 批 · 零行为变化）：世跨度改走**唯一入口**
    //   `QEAxis.hostSpanYears('era')`（= `YEARS_PER_ERA` = 30·与本文件 `:107/:144/:188-190` 同形）；
    //   ★旧值留痕（④-22）：改前本处内联字面量 `30`（上方 `:197` 注释仍以 `30` 复述判据·刻意不动）。
    const orphanYears = years.filter(yr => !eras.some(er => bySpan(yr, totalOf(er.spacetime), QEAxis.hostSpanYears('era'))));   // `eras` 成员恒为世珠（span = QEAxis.hostSpanYears('era') = 30）
    if (orphanYears.length) {
      const st = document.createElement('div'); st.className = 'qe-section-title'; st.textContent = '年（凡龄）'; box.appendChild(st);
      orphanYears.forEach(yr => appendFwWithChildren(yr));
    }
    if (!fwHigh.length && !eras.length && !years.length) {
      box.innerHTML = '<div class="qe-empty">该角色暂无框架珠——点顶栏「确保框架齐备」生成</div>';
    }

    // 未定位兜底枝（M4）——★P1-1：文案涵盖"没有坐标"与"**坐标落在框架覆盖范围之外**"两形态
    //   （改前只写「未定位事件珠 / 无坐标」，让"框架外"那形态的珠即便被收到这里也**看起来像另一种病**）
    if (unlocated.length) {
      const st = document.createElement('div'); st.className = 'qe-section-title'; st.textContent = '未定位事件珠（无坐标，或坐标落在框架覆盖范围之外）'; box.appendChild(st);
      unlocated.forEach(eb => {
        const isRoster = !!eb.isRoster;
        const nodeKind = isRoster ? 'roster' : 'evt';
        const n = nodeEl('  · ' + (eb.summary || '').slice(0, 18), isRoster ? '名册·未定位' : '未定位', 'evt',
          () => QE.emit('select', { kind: nodeKind, bead: eb, key: nodeKind + ':' + eb.entryId }));
        n.querySelector('.tag').classList.add('unlocated');
        if (isRoster) n.classList.add('qe-roster-node');
        // ★TD-20261211-FRONTEND-ROSTERUI（B4）：异常归组（未定位）的事件珠**照样显示自身 ageTag**（不吞层标）
        attachAgeInfo(n, eb, null);
        box.appendChild(n);
      });
    }

    // ★TL-4 补修（2026-09-19 雷 B 案「高层补全+折叠」）：折叠/展开把手 + 子树显隐（M5 兑现·平铺 DFS 段）。
    //   把手**追加行尾**（不插行首——vm 桩 harness 以 children[0] 为标签·插首即毁锚判据）。
    //   默认态：world 域 depth===1（会）有子者收起（「会组默认收起」）；角色/势力域全展开。
    //   态按珠键（fw:entryId）跨重渲存活——选中高亮会整体重渲，Set 记忆不丢折叠态。
    const foldRows = Array.prototype.filter.call(box.children, el => /qe-node/.test(String(el.className || '')));
    if (foldState.seededFor !== QE.state.data) {
      foldState.seededFor = QE.state.data;
      foldState.collapsed.clear();
      if (QE.state.ownerType === 'world') {
        for (let i = 0; i < foldRows.length; i++) {
          const d = depthOf(foldRows[i]);
          const nxt = foldRows[i + 1];
          if (d === 1 && nxt && depthOf(nxt) > 1) foldState.collapsed.add(foldRows[i].dataset.qeKey || '');
        }
      }
    }
    const applyFold = () => {
      const rows = Array.prototype.filter.call(box.children, el => /qe-node/.test(String(el.className || '')));
      let hideBelow = Infinity;                                      // >此深度的行隐藏（=某折叠祖先的深度）
      rows.forEach((row, i) => {
        const d = depthOf(row);
        if (d <= hideBelow) hideBelow = Infinity;                    // 走出折叠段（遇到 ≤ 祖先深度的行）
        const key = row.dataset.qeKey || '';
        const nxt = rows[i + 1];
        const hasKids = !!row.querySelector('.tag.fw') && !!(nxt && depthOf(nxt) > d);
        if (hasKids) {
          let h = row.querySelector('.qe-fold');
          if (!h) {
            h = document.createElement('span');
            h.className = 'qe-fold';
            h.addEventListener('click', (ev) => {
              ev.stopPropagation();                                  // 不触发行选中
              const k = row.dataset.qeKey || '';
              if (foldState.collapsed.has(k)) foldState.collapsed.delete(k); else foldState.collapsed.add(k);
              applyFold();
            });
            row.appendChild(h);
          }
          h.textContent = foldState.collapsed.has(key) ? '▸' : '▾';
        }
        row.style.display = d > hideBelow ? 'none' : '';
        if (hasKids && foldState.collapsed.has(key)) hideBelow = d;
      });
    };
    applyFold();
  }

  window.QETree = { render };
})();
