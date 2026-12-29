/**
 * qianlong-editor/bead-editor.js — 中栏事件珠编辑卡（TD-B V2·B16/B21）
 * D2 注记（雷定音 2026-08-31）：首版不删只改写——删珠牵动标签悬挂（yaobianBeadId 悬空）+历史不可逆，故不设删除。
 * D3：框架珠（source='qianlong_framework'）只渲染不可编辑。
 * detail 必填前端镜像校验（与 validators :776-777 同阈值 1..500）。
 */
(function () {
  'use strict';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  // ═══ TD-20261018-EVENTSCENE（①c·作者笔场景锚）·发生地选择区辅助 ═══
  // ★前提勘误留痕：施工令称「场景数据本编辑器已加载」——实读本编辑器此前**无**场景加载面
  //   （全目录 grep sceneId=0 命中）⇒ 数据源在 qianlong-editor 内新建单入口（QEApi.loadScenes）·不跨模块引。
  // ★`buildSceneOptionsGrouped` 在本文件内新建**同名单入口函数**（令 §二-4 定形）——
  //   语义照 settings-schedule-editor.js:289 的 F-8（丘=<optgroup>·镇/场景组=disabled 分隔行·
  //   组内全角空格缩进），但**不跨模块引**（那个 helper 不在本编辑器作用域）。
  // ★渲染范围：仅 world/faction **事件珠**表单（令 §三 P0 定夺——**角色事件珠不带**·发生地语义另案）。
  function buildSceneOptionsGrouped(scenes) {
    var nameOf = new Map();   // sceneId → sceneName
    (scenes || []).forEach(function (s) { nameOf.set(s.sceneId || '', s.sceneName || s.sceneId || ''); });
    var regionNameOf = {};
    (scenes || []).forEach(function (s) {
      var parts = (s.sceneId || '').split('/');
      if (parts.length === 3) regionNameOf[parts[2]] = s.sceneName || parts[2];   // 区域节点（丘）自身
    });
    // 丘 → { direct: [], settlements: Map<镇名, 场景[]> }（F-8 两层结构的原生极限）
    var groups = new Map();
    (scenes || []).forEach(function (s) {
      var parts = (s.sceneId || '').split('/');
      var g = regionNameOf[parts[2] || ''] || parts[2] || '未分区';
      if (!groups.has(g)) groups.set(g, { direct: [], settlements: new Map() });
      var bucket = groups.get(g);
      if (parts.length === 3) { bucket.direct.push(s); return; }                  // 丘节点自身
      var setKey = parts[3] || '';
      var setName = nameOf.get((s.parentSettlement && String(s.parentSettlement)) || setKey)
        || nameOf.get(setKey) || setKey || '直属';
      if (!bucket.settlements.has(setName)) bucket.settlements.set(setName, []);
      bucket.settlements.get(setName).push(s);
    });
    var opt = function (s, indent) {
      return '<option value="' + esc(s.sceneId || '') + '">' + indent + esc(s.sceneName || s.sceneId || '') + '</option>';
    };
    var html = '';
    groups.forEach(function (bucket, gName) {
      html += '<optgroup label="' + esc(gName) + '">';
      bucket.direct.forEach(function (s) { html += opt(s, ''); });
      bucket.settlements.forEach(function (list, setName) {
        html += '<option disabled>── ' + esc(setName) + ' ──</option>';
        list.forEach(function (s) { html += opt(s, '　'); });   // 全角空格缩进（组内层级）
      });
      html += '</optgroup>';
    });
    return html;
  }
  // 场景列表懒加载（Promise 缓存·模块级单飞——多次开卡只发一发请求）
  var qeScenesPromise = null;
  function qeEnsureScenes() {
    if (!qeScenesPromise) qeScenesPromise = QEApi.loadScenes(QE.state.gameId);
    return qeScenesPromise;
  }


  // 后端 getHexagramLineBits 支持全称 alias 反查（celestialEngine :826-843）——64 卦全称即「彼时卦」枚举。
  var QE_HEX_NAMES = ['乾为天','坤为地','水雷屯','山水蒙','水天需','天水讼','地水师','水地比','风天小畜','天泽履','地天泰','天地否','天火同人','火天大有','地山谦','雷地豫','泽雷随','山风蛊','地泽临','风地观','火雷噬嗑','山火贲','山地剥','地雷复','天雷无妄','山天大畜','山雷颐','泽风大过','坎为水','离为火','泽山咸','雷风恒','天山遁','雷天大壮','火地晋','地火明夷','风火家人','火泽睽','水山蹇','雷水解','山泽损','风雷益','泽天夬','天风姤','泽地萃','地风升','泽水困','水风井','泽火革','火风鼎','震为雷','艮为山','风山渐','雷泽归妹','雷火丰','火山旅','巽为风','兑为泽','风水涣','水泽节','风泽中孚','雷山小过','水火既济','火水未济'];
  // QE_YAO_LABELS 爻位全称（现实依据 chronicle-v2.js:358 position 0=初爻~5=上爻 · 普通珠子 YAO_NAMES dialoguePromptBuilder:238/beads-yao.js:42）
  var QE_YAO_LABELS = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
  var QE_YAO_POS_LABELS = ['初爻·足', '二爻·膝', '三爻·腹', '四爻·胸', '五爻·面', '上爻·首'];
  var QE_YAO_LINE_NAMES = ['初九','九二','九三','九四','九五','上九'];  // 阳爻爻名（beads-yao.js:634·八纯卦显名）
  // 动爻空占位：旧珠 Schema 默认 yaoOffsets=[0,0,0,0,0,0]（6个0=无动爻·非"6爻都动"）——归一为空
  function qeOffsetsReal(curOffsets) {
    if (!Array.isArray(curOffsets) || curOffsets.length === 0) return [];
    if (curOffsets.length === 6 && curOffsets.every(function (v) { return v === 0; })) return [];  // 全0占位=空
    return curOffsets;
  }
  // ═══ 六爻图示条（TD-QIANLONG-YAOFACE-A·2026-09-05 雷定音·边改边测）═══
  // 现实依据：js/observatory/beads-yao.js:42-65（普通珠子六爻图形 yao-yang/yao-yin/yao-moving）
  // 治"哪一爻触动难观察"——初爻→上爻横排·被选高亮(.on)·阳爻=长条·阴爻=短条
  // mode: 'offsets'（多选动爻·点选 toggle）/ 'anchor'（单选触及之爻·点选替换）
  // id 前缀区分两区（动爻 #qeYaoBarOffsets·触及之爻 #qeYaoBarAnchor）·读取走 qeCollectYaoBar
  function qeYaoBar(id, selectedIndexes, mode, yaoArray) {
    var sel = selectedIndexes || [];
    var cells = '';
    for (var i = 0; i < 6; i++) {
      var on = sel.indexOf(i) >= 0;
      var isYang = Array.isArray(yaoArray) ? yaoArray[i] === 1 : true;   // 无 yaoArray 默示阳爻置顶
      var line = isYang
        ? '<span class="y-line y-yang"></span>'
        : '<span class="y-line y-yin"></span><span class="y-line y-yin"></span>';
      cells += '<div class="qe-yao-cell" data-yao="' + i + '" data-mode="' + mode + '">' +
        '<span class="qe-yao-line' + (on ? ' on' : '') + '" data-yao="' + i + '">' + line + '</span>' +
        '<span class="yao-label">' + QE_YAO_LABELS[i] + '</span>' +
        '<span class="qe-yao-dot"></span></div>';
    }
    return '<div class="qe-yao-bar" id="' + id + '">' + cells + '</div>';
  }
  // 可编辑卦象区：select（彼时卦）+ 六爻图示动爻点选（多选 toggle）
  // 首项空占位「未选彼时卦」——防未选卦时 select 默认取首项「乾为天」而落（此处空串→前端发 undefined→后端 hasHex=false 兼容不动象）
  function qeHexSection(curHex, curOffsets, yaoArray) {
    var opts = '<option value="">（未选彼时卦）</option>' + QE_HEX_NAMES.map(function (h) { return '<option value="' + esc(h) + '" ' + (h === curHex ? 'selected' : '') + '>' + esc(h) + '</option>'; }).join('');
    var realOffsets = qeOffsetsReal(curOffsets);
    return '<div class="row" style="margin-top:6px;"><label>彼时卦 hexagram</label><select id="qeHexagram">' + opts + '</select></div>' +
      '<div class="row" style="margin-top:4px;"><label>动爻 movingYaoOffsets（点选该卦哪几爻在动）</label></div>' +
      qeYaoBar('qeYaoBarOffsets', realOffsets, 'offsets', yaoArray);
  }
  // 只读卦象行（档内对照/只读态）：无选卦无点选——只显现状（全0占位归一为空·勿显"动爻：初、2…"）
  function qeHexReadonly(hex, offsets) {
    if (!hex) return '';
    var realOffsets = qeOffsetsReal(offsets);
    var offs = realOffsets.length ? ('｜动爻：' + realOffsets.map(function (i) { return QE_YAO_LABELS[i]; }).join('、')) : '';
    return '<div class="row" style="margin-top:6px;font-size:11px;color:#6a86a8;">📜 彼时卦：' + esc(hex) + offs + '</div>';
  }
  // 六爻图示接线：动爻区多选 toggle·触及之爻区单选（点选替换）
  function qeWireYao() {
    var barOffsets = document.getElementById('qeYaoBarOffsets');
    var barAnchor = document.getElementById('qeYaoBarAnchor');
    if (barOffsets) {
      [].slice.call(barOffsets.querySelectorAll('.qe-yao-cell')).forEach(function (c) {
        c.addEventListener('click', function () { c.classList.toggle('on'); });
      });
    }
    if (barAnchor) {
      [].slice.call(barAnchor.querySelectorAll('.qe-yao-cell')).forEach(function (c) {
        c.addEventListener('click', function () {
          [].slice.call(barAnchor.querySelectorAll('.qe-yao-cell')).forEach(function (x) { x.classList.remove('on'); });
          c.classList.add('on');
        });
      });
    }
  }
  // 收集六爻图示选中（offsets 多选·anchor 单选）——按 .qe-yao-cell.on 的 data-yao
  function qeCollectYaoBar(id) {
    var bar = document.getElementById(id);
    if (!bar) return [];
    return [].slice.call(bar.querySelectorAll('.qe-yao-cell.on')).map(function (x) { return Number(x.dataset.yao); }).sort(function (a, b) { return a - b; });
  }
  // === TD-QIANLONG-YAOFACE-A（2026-09-05 雷定音·复用经历珠结构）·事件珠"触及之爻"编辑区 ===
  // 现实依据：chronicle-v2.js:357-362（yaoAnchor.position=哪根爻）·:381-386（yaoChange.postManifest=这一爻的色）
  // 八为底（先天爻辞）由 yaoAnchor.congenitalPhrase 承载·不动；只写被触动那一爻（九为色）
  // 视觉改造（2026-09-05·边改边测）：爻位从文字下拉改六爻图示单选（治"哪一爻触动难观察"）——点选即高亮
  function qeYaoSection(yaoAnchor, yaoChange, yaoArray) {
    var pos = yaoAnchor && typeof yaoAnchor.position === 'number' ? yaoAnchor.position : null;
    var selPos = pos === null ? [] : [pos];
    return '<div class="row" style="margin-top:6px;"><label>触及之爻 yaoAnchor.position（点选该事件触动哪一根爻·单选）</label></div>' +
      qeYaoBar('qeYaoBarAnchor', selPos, 'anchor', yaoArray) +
      '<div class="row" style="margin-top:4px;"><label>显影 yaoChange.postManifest（这一爻被触动后的色）</label></div>' +
      '<textarea id="qeYaoPostManifest" maxlength="2000" placeholder="如：初爻由阴转阳，足下根基从碎瓷变为有人承托">' + esc((yaoChange && yaoChange.postManifest) || '') + '</textarea>';
  }
  // 只读"触及之爻"行（档内对照/只读态）：无选择无输入——只显现状
  function qeYaoReadonly(yaoAnchor, yaoChange) {
    if (!yaoAnchor && !(yaoChange && yaoChange.postManifest)) return '';
    var posLabel = yaoAnchor && typeof yaoAnchor.position === 'number' ? (QE_YAO_POS_LABELS[yaoAnchor.position] || String(yaoAnchor.position)) : '';
    var post = (yaoChange && yaoChange.postManifest) || '';
    return '<div class="row" style="margin-top:6px;font-size:11px;color:#6a86a8;">🎯 触及之爻：' + esc(posLabel || '未标') + (post ? ('｜显影：' + esc(post)) : '') + '</div>';
  }

  function renderSelection(sel) {
    const box = document.getElementById('qeCenter');
    if (!sel) { box.innerHTML = '<div class="qe-empty">从左栏选择一个节点</div>'; return; }
    const d = QE.state.data;
    // TD-B2·B2-17：档内对照只读闸（UI 单闸——后端 PUT 档内仍可改=E4 定音·勿在后端加闸·143 清单特别核查⑤）
    const readonlyMode = QE.state.mode === 'readonly-save';

    // ★TD-20261222-ROSTER-LEADER-TIME：名册档案只读卡（后端 isRoster 标记；不靠形状猜）。
    //   名册时间由势力面板「📋 名册 → ✎ 时间」走专用写口改；这里不再提供事件保存/层/flesh 可写控件。
    if (sel.kind === 'roster' || (sel.bead && sel.bead.isRoster)) {
      const b = sel.bead || {};
      const lb = b.labels || null;
      const kindName = { join: '入册', change: '变更', leave: '离册' }[b.rosterKind || ''] || '名册';
      box.innerHTML = `
        <div class="qe-card event" style="opacity:.92;">
          <div class="row"><strong>📋 名册档案（只读）</strong>
            <span class="badge">${esc(kindName)}</span>
            <span class="badge rel">${esc(b.ageTag || '')}</span></div>
          <div class="row" style="font-size:11px;color:#6a86a8;">${esc(lb ? lb.dahuangLabel : '时间未定')}｜${esc(lb ? (lb.eraLabel || '无年号') : '')}</div>
          <div style="font-size:13px;color:#b8b4d0;margin-top:6px;">${esc(b.summary || '')}</div>
          <div class="row" style="font-size:11px;color:#e8b96a;margin-top:8px;">这是名册档案珠（source=${esc(b.source || '-')}），不是可编的潜龙事件珠。</div>
          <div class="row" style="font-size:11px;color:#c9d4ea;">请在「设置 → 势力 → 📋 名册 → ✎ 时间」修订；年/月/日显式保存，层标由后端按势力立宗年重算。</div>
        </div>`;
      return;
    }

    if (sel.kind === 'fw') {
      // 框架珠：可编辑卡（P0·2026-09-03 雷定音 G1：flesh 概述/仅 summary 都可写）——不再 D3 只读。
      // 框架珠=凝练珠"骨架"（元/会/运/世/年）·可写 flesh（"这一世/这一运发生了什么"）对齐凝练珠 summary+viewpoint。
      // 与事件珠差异：框架珠无 tag/targetCharId（"概述"非"关系"）——保存只 PUT summary/detail(flesh)，
      // 后端 PUT /qianlong/:beadId 已支持框架珠（detail→flesh·:164 通道）；钻取入口保留（补事件珠）。
      const fw = sel.bead;
      const pristine = (fw.summary || '').includes('此段待叙事填充') || (fw.summary || '').includes('正在书写');
      const readonlyMode = QE.state.mode === 'readonly-save';
      const calLine = fw.labels
        ? `<div class="row" style="font-size:11px;color:#6a86a8;" title="${esc(fw.labels.hjgLabel)}">${esc(fw.labels.dahuangLabel)}｜${esc(fw.labels.eraLabel || '无年号区间')}｜${esc(fw.labels.relativeLabel)}</div>`
        : '';
      // ★D-1（TD-DEADBUCKET-3 2026-09-13）：本处改前是 `tree-renderer.js:10 totalOf` 的**第二份抄写**
      //   （同一份**年轴**），且 span 是**第四份**内联三元式 ⇒ 一并收敛到唯一入口 `QEAxis`（判例㉑）。
      //   口径：与后端 `toTotalYears` 逐字同口径（含月/日/**辰**小数；哨兵「映」`hour:-1` 按 D4-1
      //   选 (b) 归 0·前后端同式）；无坐标 ⇒ `null`。
      const totalOf = (sp) => QEAxis.totalOf(sp);
      const fwStart = totalOf(fw.spacetime);
      const span = QEAxis.hostSpanYears(fw.layerType);
      // 2026-09-03 雷缉「第62世下能看事件但无法选中」：卡内不只显计数——列麾下事件珠为可点条目（点→事件编辑卡）
      const childEvts = fwStart === null ? [] : ((QE.state.data?.groups?.eventBeads) || []).filter(eb => {
        const t = totalOf(eb.spacetime); return t !== null && t >= fwStart && t < fwStart + span;
      });
      const childLine = childEvts.length
        ? `<div class="row" style="font-size:11px;color:#9ad8b0;flex-direction:column;align-items:flex-start;gap:4px;">
            <span>✦ 麾下事件珠 ×${childEvts.length}（点条目查看/修订）</span>
            ${childEvts.map(eb => `<span class="qe-ev-link" data-evt="${esc(eb.entryId)}">· ${esc((eb.summary || '').slice(0, 24))} <span style="color:#6a86a8;font-size:10px;">${esc(eb.labels ? (eb.labels.eraLabel || '') : '')}</span></span>`).join('')}
          </div>`
        : `<div class="row" style="font-size:11px;color:#6a6688;">骨架待补肉——下写 overview 或点下方「钻取书写」深入此段落事件珠</div>`;
      const fwFlesh = (typeof fw.flesh === 'string' && fw.flesh.trim()) ? fw.flesh : '';
      // 2026-09-03 雷定音（方案A·编年时间轴）：该层横向年轴——事件珠打点·点●选中修订（timeline.js fwAxisHtml）
      const fwAxis = QETimeline.fwAxisHtml(fw);
      box.innerHTML = `
        <div class="qe-card ${fwFlesh ? 'fleshed' : 'pristine'}">
          <div class="row"><strong>${esc(fw.ageTag || fw.layerType)}</strong>
            <span class="badge">${fwFlesh ? '已填肉' : '骨架'}</span>
            <span class="badge rel">${esc(fw.layerType)}</span></div>
          ${calLine}
          ${fwAxis ? `<div id="qeFwAxis">${fwAxis}</div>` : ''}
          ${childLine}
          <div class="row" style="margin-top:6px;"><label>摘要 summary</label><input id="qeSummary" value="${esc(fw.summary || '')}" style="flex:1;min-width:280px;" placeholder="第3世·她执掌剑宗的开端"></div>
          <div class="row"><label>此世/此运概述 detail（flesh·告诉 AI 这层发生了什么）</label></div>
          <textarea id="qeDetail" maxlength="500" placeholder="第3世她初掌剑宗，宗门内忧外患……">${esc(fwFlesh)}</textarea>
          ${readonlyMode ? qeHexReadonly(fw.yaoProfile?.hexagram, fw.yaoProfile?.yaoOffsets) : qeHexSection(fw.yaoProfile?.hexagram || '', fw.yaoProfile?.yaoOffsets || [], fw.yaoProfile?.yaoArray)}
          <div class="row" style="margin-top:8px;">
            <button class="qe-btn" id="qeSaveBtn">💾 保存框架珠</button>
            ${readonlyMode ? '<span style="font-size:11px;color:#7a9ac8;">📄 档内副本对照——改过去请回模板层改源后「同步到当前档」（E4）</span>'
              : `<button class="qe-btn" id="qeDrillBtn">⤵ 钻取书写（在此期间落事件珠）</button>`}
          </div>
          <div id="qeDrillBox"></div>
        </div>`;
      const drillBtn = document.getElementById('qeDrillBtn');
      if (drillBtn) drillBtn.addEventListener('click', () => QEDrill.start(fw));
      const saveBtn = document.getElementById('qeSaveBtn');
      if (saveBtn) saveBtn.addEventListener('click', () => saveFramework(fw));
      // 编年轴珠点可点（方案A·2026-09-03 雷定音）：点●→选中该事件珠（进入修订卡）
      const fwAxisEl = document.getElementById('qeFwAxis');
      if (fwAxisEl) QETimeline.hookDots(fwAxisEl);
      // 麾下事件珠可点（2026-09-03 雷缉「能看不能点」）：点条目→选中该事件珠（打开事件编辑卡·可修订）
      box.querySelectorAll('.qe-ev-link').forEach(link => {
        link.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const eid = link.dataset.evt;
          const eb = ((QE.state.data?.groups?.eventBeads) || []).find(x => x.entryId === eid);
          if (eb) QE.emit('select', { kind: 'evt', bead: eb, key: 'evt:' + eb.entryId });
        });
      });
      if (!readonlyMode) qeWireYao();   // YF-4（2026-09-04 离昭）：只读态无 .qe-yao·不接线
      return;
    }

    // 事件珠：编辑卡（PUT）或新建（POST·带钻取预填）——档内对照态渲染只读卡
    if (readonlyMode) {
      const b = sel.bead || {};
      box.innerHTML = `
        <div class="qe-card event" style="opacity:.82;">
          <div class="row"><strong>📄 档内事件珠（只读对照）</strong>
            <span class="badge">${esc(b.entryId)}</span>
            <span class="badge rel">${esc(b.layerType || sel.layerType || 'hour')}</span></div>
          <div style="font-size:13px;color:#b8b4d0;">${esc(b.summary || '')}</div>
          ${qeHexReadonly(b.yaoProfile?.hexagram, b.yaoProfile?.yaoOffsets)}
          ${qeYaoReadonly(b.yaoAnchor, b.yaoChange)}
          <div style="font-size:12px;color:#7a9ac8;margin-top:6px;">档内副本·E4 可在模板模式改源后「同步到当前档」；档内直接修改权候 TD-B3。</div>
        </div>`;
      return;
    }
    const isEdit = sel.kind === 'evt';
    const b = sel.bead || {};
    // ★TD-FACTIONREL-TL3（2026-09-18·令 §九 增-④）：势力支——tag/targetCharId 皆可空（后端 Joi conditional
    //   + 标签写单闸同口径）；表单行明示"可空"（对象=事件涉及角色·仍可挂）
    // ★TD-FACTIONREL-TL4（令 §六 Q-3 定音「对象皆无」·P1 §二-23）：world 支更彻底——
    //   **表单不渲染对象行**（天下大事不指单人·主体由大事带出）；新建闸/快照段与 faction 并列放行。
    const isFactionOwner = QE.state.ownerType === 'faction';
    const isWorldOwner = QE.state.ownerType === 'world';
    const tagLabel = isFactionOwner ? '关系标签 tag（势力·可空）' : '关系标签 tag';
    const targetLabel = isFactionOwner ? '对象 targetCharId（势力·可空）' : '对象 targetCharId';
    // world ⇒ 对象行整段不渲（Q-3）；faction ⇒ 渲「可空」行（TL-3 原样）
    const objectRowHtml = isWorldOwner ? '' : `<div class="row"><label>${tagLabel}</label><input id="qeTag" value="${esc(sel.tag || '')}" style="width:100px;" placeholder="师傅">
          <label>${targetLabel}</label><select id="qeTarget" style="min-width:160px;"><option value="">加载中…</option></select></div>`;
    // ★TD-20260928-ACTORS（N-2d·§四-乙）：世界事件珠「涉及人物（可多选·此事有哪些人在场）」——
    //   语义 = **事件元数据·非关系标签**（与 Q-3「对象皆无」的界线见令 §二：它记"这件事里有谁出场"，
    //   不进 relationshipTags、不产生关系标签、不开关系面板）。
    //   ★渲染判据**只写 isWorldOwner 一处**：本文件**没有**框架珠判据名（那一名只在 routes/qianlong.js），
    //     框架珠在上游 `sel.kind === 'fw'` 分支**已提前 return** ⇒ 落不到此处（P1 §四-B-3）。
    //   ★控件 HTML 抽成独立 const（照上方 objectRowHtml 先例）；★注释内禁反引号
    //     （09-27 语法事故形态：本文件处于单引号拼接/模板串内 ⇒ 反引号会提前闭合·语法闸必红）。
    const actorRowHtml = isWorldOwner
      ? '<div class="row" style="margin-top:6px;"><label>涉及人物（可多选·此事有哪些人在场）</label>'
        + '<div id="qeActors" style="display:flex;flex-wrap:wrap;gap:8px;font-size:12px;color:#9ad8b0;">加载中…</div>'
        + '<div style="font-size:11px;color:#6a6688;">事件元数据·非关系标签（Q-3 不动）</div></div>'
      : '';
    // ★TD-20261018-EVENTSCENE（①c·令 §三 P0 定夺）：world/faction **事件珠**加「发生地」场景选择——
    //   按丘分组复用 F-8 语义（单入口 `buildSceneOptionsGrouped` 在本文件·不跨模块引）；
    //   **角色事件珠不带**（角色事件的发生地语义另案·判据只写 isFactionOwner||isWorldOwner 一处）。
    //   空 = 不指场景（spacetime 不带 sceneId 键 ⇒ 传播闸缺省链末支=全域即时·合法空转）。
    //   ★控件 HTML 抽成独立 const（照上方 actorRowHtml 先例）；本行内禁反引号（模板串内·同族事故纪律）。
    const sceneRowHtml = (isFactionOwner || isWorldOwner)
      ? '<div class="row" style="margin-top:6px;"><label>发生地 sceneId（事件珠·可空——空=全域即时）</label>'
        + '<select id="qeScene" style="min-width:220px;"><option value="">（加载场景列表中…）</option></select></div>'
      : '';
    // 2026-09-02 雷实测抓获：钻取预填坐标丢失——`b.spacetime` 对新建珠恒空（b=null），
    // 钻取的 sel.spacetime 从未读进表单 → 保存无坐标 → 落「未定位」兜底枝。
    // 预填链修复：编辑=珠坐标·新建=钻取段坐标（推导继承·勿手填）。
    const sp = b.spacetime || sel.spacetime || {};
    // 落点可见性（2026-09-02 雷实测：「写完不知落到哪年哪月」）：编辑=珠自带 labels·钻取新建=预填 labels
    const lb = (isEdit ? b.labels : sel.labels) || null;
    const landLine = lb
      ? `<div class="row" style="font-size:11px;color:#6a86a8;" title="${esc(lb.hjgLabel || '')}">📍 落点：${esc(lb.dahuangLabel)}｜${esc(lb.eraLabel || '无年号区间')}｜${esc(lb.relativeLabel)}</div>`
      : '';
    // ★TD-20261222-ROSTER-LEADER-TIME：新建事件可选层；**编辑态的层下拉是假控件**——
    //   前端 putPayload 不带 layerType、后端 Joi/route 也不收。改为只读显示，别继续承诺能改层。
    //   事件挂树的真正坐标是 spacetime（挂到哪一世的宿主区间由它算）。
    const layerFieldHtml = isEdit
      ? `<span class="badge rel">${esc(b.layerType || sel.layerType || 'hour')}</span><span style="font-size:11px;color:#6a86a8;">（层只读·现有保存链不支持改层；挂树看 spacetime）</span>`
      : `<select id="qeLayerType">${['hour', 'day', 'month', 'year', 'era', 'cycle'].map(l => `<option ${((b.layerType || sel.layerType || 'hour') === l) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    const dim = (k, ph) => `<input id="qeSp_${k}" type="number" value="${sp[k] != null ? sp[k] : ''}" placeholder="${ph}" style="width:64px;">`;
    box.innerHTML = `
      <div class="qe-card event">
        <div class="row"><strong>${isEdit ? '✎ 修订事件珠' : '＋ 新增事件珠'}</strong>
          ${isEdit ? `<span class="badge">${esc(b.entryId)}</span>` : '<span class="badge">新珠</span>'}
          <span class="badge rel">${esc(b.layerType || sel.layerType || 'hour')}</span></div>
        ${landLine}
        <div class="row"><label>层</label>
          ${layerFieldHtml}
          <label>ageTag</label><input id="qeAgeTag" value="${esc(b.ageTag || sel.ageTag || '')}" style="width:150px;" placeholder="第3年·第7月"></div>
        <div class="row"><label>摘要 summary</label><input id="qeSummary" value="${esc(isEdit ? b.summary : sel.summaryPrefill || '')}" style="flex:1;min-width:280px;" placeholder="拜师那日雪落听雪庐"></div>
        ${objectRowHtml}
        ${actorRowHtml}
        ${sceneRowHtml}
        <div class="row"><label>关系细节 detail（必填·告诉 AI 她们到底什么关系）</label></div>
        <textarea id="qeDetail" maxlength="500" placeholder="第2世拜师，他授我剑心通明，自此听雪庐有灯">${esc(isEdit ? (b.flesh || b.detail || '') : (sel.detailPrefill || ''))}</textarea>
        <!-- ★D-8 义①（2026-09-30 已批：不改名·只标"镜像/非权威"）：
             下方 dim('origin','元')… 八键中文名 = 层名的**客户端镜像·非权威**（浏览器不能 require 后端）。
             权威根 = backend/config/time-hierarchy.js 的 LAYER_ORDER + TIME_HIERARCHY.LAYER_NAMES
             （权威声明 = docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1）。
             同族镜像另两处：public/js/qianlong-editor/axis.js（QEAxis 唯一客户端镜像）·
             public/js/settings/modules/settings-time-space.js（LAYER_CN 5 键）；权威加/改层 ⇒ 三处须同改。
             本次**未**改为走 QEAxis（"收口镜像"属结构变更·候裁未批）⇒ 只加注，行为一字不动。 -->
        <div class="row" style="margin-top:6px;"><label>时空 spacetime（八维·钻取预填可改）</label></div>
        <div class="row">
          ${dim('origin', '元')}${dim('epoch', '会')}${dim('cycle', '运')}${dim('era', '世')}
          ${dim('year', '年')}${dim('month', '月')}${dim('day', '日')}${dim('hour', '辰(-1=映)')}
        </div>
        ${qeHexSection(b.yaoProfile?.hexagram || '', b.yaoProfile?.yaoOffsets || [], b.yaoProfile?.yaoArray)}
        ${qeYaoSection(b.yaoAnchor, b.yaoChange, b.yaoProfile?.yaoArray)}
        <!-- ★TD-20260927-RENOWN（N-2·§四-丙 第 1 段）：作者钦定「此事必传」⇒ 闻名判据源③（具名闻名）。
             勾选 = 该珠落库 renown:true ⇒ 本档世人闻名其人（编辑器自带 checkbox 不需要额外 CSS）。
             ★编辑态回填 b.renown === true（后端直读库值）；取消勾选 ⇒ PUT **恒带** renown:false 才真取消。
             ★注释内禁用反引号（本块位于 JS 模板字符串内·反引号=字符串结束符 ⇒ 全文件语法错·2026-09-27 实测踩过） -->
        <div class="row" style="margin-top:8px;">
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"
                 title="勾选后：该珠落库 renown=true，本档世人闻名其人（闻名判据源③·作者钦定）。取消勾选请先保存一次以落库 renown=false。">
            <input type="checkbox" id="qeRenown" ${b.renown === true ? 'checked' : ''}>
            <span>此事必传<span style="font-size:11px;color:#6a6688;">（闻名判据·作者钦定）</span></span>
          </label>
        </div>
        <div class="row" style="margin-top:8px;">
          <button class="qe-btn" id="qeSaveBtn">💾 保存</button>
          <span style="font-size:11px;color:#6a6688;">首版不删只改写——删珠牵动标签悬挂+历史不可逆，故不设删除（D2·雷定音 2026-08-31）</span>
        </div>
      </div>`;
    qeWireYao();   // YF-4（2026-09-04 离昭）：事件珠编辑卡六爻点选接线
    // ★TD-FACTIONREL-TL4：world 无对象行 ⇒ 不拉角色列表（Q-3 对象皆无·免一发无用请求）
    // ★★TD-20261117-ENTITYREF 件A（雷 2026-11-17 15:51 定音 Q1/Q3）：对象下拉**两个分组**——
    //   「世界角色」+「玩家角色」。改前只列 NPC ⇒ 作者**选不到玩家**（实测只能写成自指·2026-11-17）。
    //   ★纯事件珠不受影响：首项仍是「（不挂标签·纯事件）」（契约已放行·见件B）。
    if (!isWorldOwner) {
      const npcP = QEApi.loadCharacters(QE.state.gameId);
      const playerP = QEApi.loadPlayerCharacters(QE.state.gameId).catch(() => []);   // 玩家组失败不阻塞
      Promise.all([npcP, playerP]).then(([npcList, playerList]) => {
        const selEl = document.getElementById('qeTarget');
        if (!selEl) return;   // 竞态护栏（2026-09-02 雷实测抓获）：异步回来时已切卡（框架珠卡无此元素）——静默弃写勿报错
        const opt = c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`;
        selEl.innerHTML = '<option value="">（不挂标签·纯事件）</option>'
          + `<optgroup label="世界角色">${(npcList || []).map(opt).join('')}</optgroup>`
          + ((playerList && playerList.length)
            ? `<optgroup label="👤 玩家角色">${playerList.map(opt).join('')}</optgroup>`
            : '');
        if (sel.targetCharId) selEl.value = sel.targetCharId;
        if (isEdit) {
          const cur = (QE.state.data.relationshipTags || []).find(t => t.yaobianBeadId === b.entryId);
          if (cur) { document.getElementById('qeTag').value = cur.tag; selEl.value = cur.targetCharId; }
        }
      }).catch(e => QE.toast('角色列表加载失败: ' + e.message));
    }
    // ★TD-20260928-ACTORS（N-2d·§四-乙·★**须改 `:259` 守卫**·P1 §四-B-4）：world **也要**拉角色列表——
    //   改前 `if (!isWorldOwner)` 明确把 world 跳过（"免无用请求"）⇒ 涉人勾选列表恒空。
    //   ★复用既有 `QEApi.loadCharacters`（不新增 QEApi 方法）；`gameId` 取 `QE.state.gameId`（世界合成 owner 无 gameId，
    //     但本控件**不吃 owner 的 gameId**·P1 §三-3 已勘定：main.js 统一下发 URL ?game= → localStorage → 缺省）。
    //   ★沙箱兼容：`document.querySelectorAll` 恒返 []、无 `selectedOptions` ⇒ 勾选列表形态（P1 §六-4-8）。
    let qeActorsReady = null;
    if (isWorldOwner) qeActorsReady = QEApi.loadCharacters(QE.state.gameId).then(list => {
      const box = document.getElementById('qeActors');
      if (!box) return;   // 竞态护栏（同上游先例）：已切卡 ⇒ 静默弃写勿报错
      const cur = Array.isArray(b.eventActorIds) ? b.eventActorIds.map(String) : [];
      box.innerHTML = (list && list.length)
        ? list.map(c => '<label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">'
            + '<input type="checkbox" class="qe-actor" value="' + esc(c.id) + '"' + (cur.indexOf(String(c.id)) >= 0 ? ' checked' : '') + '>'
            + '<span>' + esc(c.name) + '</span></label>').join('')
        : '<span style="color:#6a6688;">（本世界无角色可选）</span>';
    }).catch(e => QE.toast('涉及人物列表加载失败: ' + e.message));
    // ★TD-20261114-YINGWU-QINDING-UI（批②·雷 2026-11-14 开）：world 事件珠「涉及人物」扩为「人物/应物」——
    //   应物勾选 ⇒ eventActorIds 含 objectId（钦定物锚·N-3 源③·读侧 resolveSpreadSet 三锚已认）。
    //   ★红线：物=事件元数据（Q-3 界线）·不进 relationshipTags；角色/faction 支对象行不许塞物（标签污染·候裁另案）。
    //   ★采集零改：qeActors 容器内 input:checked 即入集（既有 querySelectorAll 链不挑 class）；
    //   ★接在人物组之后（promise 链防 innerHTML 互覆竞态）；应物加载失败 ⇒ 应物组留空不阻塞（照场景行先例）；
    //   ★本块不在模板串内，但仍守注释不用反引号之例。
    if (isWorldOwner && qeActorsReady) qeActorsReady.then(() => QEApi.loadObjects(QE.state.gameId)).then(list => {
      const box = document.getElementById('qeActors');
      if (!box) return;   // 竞态护栏（同上游）：已切卡 ⇒ 静默弃写勿报错
      if (!list || !list.length) return;
      const cur = Array.isArray(b.eventActorIds) ? b.eventActorIds.map(String) : [];
      const grp = document.createElement('div');
      grp.id = 'qeObjGroup';
      grp.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;border-top:1px dashed #44415e;padding-top:6px;margin-top:2px;width:100%;';
      grp.innerHTML = '<span style="font-size:11px;color:#c8a06a;">应物：</span>'
        + list.map(o => '<label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">'
          + '<input type="checkbox" class="qe-obj" value="' + esc(o.id) + '"' + (cur.indexOf(String(o.id)) >= 0 ? ' checked' : '') + '>'
          + '<span>' + esc(o.name) + '</span></label>').join('');
      box.appendChild(grp);
    }).catch(() => { /* 应物组加载失败 ⇒ 留空不阻塞写珠 */ });
    // ★TD-20261018-EVENTSCENE（①c）：world/faction 事件珠发生地选择器——按丘分组回填 +
    //   编辑态回填珠面 `spacetime.sceneId`（钻取新建的 sel.spacetime 同读）。
    //   ★竞态护栏同 qeTarget 先形（异步回来时已切卡 ⇒ 静默弃写勿报错）；加载失败 ⇒ 留空可选（不阻塞写珠）。
    if (isFactionOwner || isWorldOwner) {
      const curSceneId = (b.spacetime && b.spacetime.sceneId) || (sel.spacetime && sel.spacetime.sceneId) || '';
      qeEnsureScenes().then(list => {
        const sceneEl = document.getElementById('qeScene');
        if (!sceneEl) return;
        sceneEl.innerHTML = '<option value="">（不指场景·全域即时）</option>' + buildSceneOptionsGrouped(list);
        if (curSceneId) sceneEl.value = curSceneId;
      }).catch(() => {
        const sceneEl = document.getElementById('qeScene');
        if (sceneEl) sceneEl.innerHTML = '<option value="">（场景列表加载失败·可留空）</option>';
      });
    }

    document.getElementById('qeSaveBtn').addEventListener('click', save);
  }

  async function save() {
    const sel = QE.state.selected;
    // ★2026-12-28 修复（TD-20261228-BEAD-EDITOR-SCOPE 沙盒真跑抓获）：12-22 下方清空保护引用了定义在
    //   renderSelection 内的局部 isEdit，在 save() 作用域未声明 ⇒ ReferenceError 导致走到此处的事件珠保存全崩；
    //   按与 :268 完全同源判据在 save() 内显式声明（新建=false、修订=true，语义与原本想表达的一致）。
    const isEdit = sel.kind === 'evt';
    // ★TD-FACTIONREL-TL4（P1 §二-23）：world 无对象行 ⇒ tag/targetCharId 采集做存在性防护（元素不渲染）
    const tagEl = document.getElementById('qeTag');
    const targetEl = document.getElementById('qeTarget');
    // YF-4（2026-09-04 离昭）：采集彼时卦+动爻偏移（空白→undefined·免 Joi 剥离/空更新）
    // 2026-09-05 边改边测：动爻改六爻图示采集（qeCollectYaoBar）
    const qeHexValue = (document.getElementById('qeHexagram')?.value || '').trim();
    const qeOffsets = qeCollectYaoBar('qeYaoBarOffsets');
    // ★TD-20260927-RENOWN（N-2·§四-丙 第 2 段）：作者钦定「此事必传」采集——POST 侧 `!!checked`；
    //   PUT 侧**恒带**（见下 putPayload·否则取消勾选不落库 = 静默 no-op·P1 §四-2）。
    const qeRenown = !!document.getElementById('qeRenown')?.checked;
    // ★TD-20260928-ACTORS（N-2d·§四-乙·采集）：世界事件珠「涉及人物」——**勾选列表 + querySelectorAll**
    //   （★**不用多选 select 的 `.selectedOptions` 路线**：playerguard2 沙箱无 `selectedOptions` ⇒ TypeError 风险；
    //    而沙箱 `document.querySelectorAll` 恒返 `[]` ⇒ 零风险·P1 §六-4-8）；★整段 world 守卫
    //   （沙箱 `QE.state.ownerType` 为 undefined ⇒ 恒走空支·零回归）；★用名非 ID 在探针侧，此处提交的是 id（结构）。
    const isWorldSave = QE.state.ownerType === 'world';
    const qeActorIds = isWorldSave
      ? [].slice.call(document.querySelectorAll('#qeActors input:checked')).map(function (el) { return el.value; }).filter(Boolean)
      : undefined;
    const payload = {
      summary: document.getElementById('qeSummary').value.trim(),
      detail: document.getElementById('qeDetail').value.trim(),
      ageTag: document.getElementById('qeAgeTag').value.trim(),
      // 编辑态无层下拉（见上方只读层）；新建态才有，沿旧值兜底只为构建 POST payload。
      layerType: (document.getElementById('qeLayerType')?.value || (sel.bead && sel.bead.layerType) || sel.layerType || 'hour'),
      saveId: QE.state.saveId,
      tag: tagEl ? (tagEl.value.trim() || undefined) : undefined,
      targetCharId: targetEl ? (targetEl.value || undefined) : undefined,
      hexagramName: qeHexValue || undefined,
      movingYaoOffsets: qeOffsets.length ? qeOffsets : undefined,
      eventActorIds: qeActorIds,
      renown: qeRenown
    };
    const sp = {};
    ['origin', 'epoch', 'cycle', 'era', 'year', 'month', 'day', 'hour'].forEach(k => {
      const v = document.getElementById('qeSp_' + k).value;
      if (v !== '') sp[k] = Number(v);
    });
    // ★TD-20261018-EVENTSCENE（①c·采集）：发生地场景选择随行入 spacetime（**空不带**——
    //   后端 `toFlatSpacetime` 条件展开·八键零容忍锚守；元素只在 world/faction 卡渲染 ⇒ 角色侧恒 undefined 零回归）
    const sceneEl = document.getElementById('qeScene');
    const qeSceneId = sceneEl ? (sceneEl.value || '').trim() : '';
    if (qeSceneId) sp.sceneId = qeSceneId;
    if (Object.keys(sp).length) payload.spacetime = sp;
    // TD-QIANLONG-YAOFACE-A（2026-09-05 雷定音·复用经历珠结构）：事件珠"触及之爻"——只写被触动那一爻（九为色）
    // 现实依据同后端 PUT/POST：yaoAnchor.position=哪根爻（chronicle-v2.js:357-362）·yaoChange.postManifest=这一爻的色（:381-386）
    // 空白→undefined（免 Joi 剥离/空更新）；yaoChange 只带 postManifest+shiftDirection·condensedText 由后端凝练兜底
    // 2026-09-05 边改边测：触及之爻改六爻图示单选（qeCollectYaoBar('qeYaoBarAnchor')·单元素则取 position）
    const qeYaoAnchorSel = qeCollectYaoBar('qeYaoBarAnchor');
    const qeYaoAnchor = qeYaoAnchorSel.length ? { position: qeYaoAnchorSel[0] } : undefined;
    const qeYaoChange = (document.getElementById('qeYaoPostManifest')?.value || '').trim() ? { postManifest: document.getElementById('qeYaoPostManifest').value.trim(), shiftDirection: '趋于完整' } : undefined;
    if (qeYaoAnchor) payload.yaoAnchor = qeYaoAnchor;
    if (qeYaoChange) payload.yaoChange = qeYaoChange;
    const isFactionSave = QE.state.ownerType === 'faction';
    const isObjectlessSave = isFactionSave || QE.state.ownerType === 'world';
    // ★★TD-20261117-ENTITYREF 件B（雷 2026-11-17 15:51 定音）：**关系珠 / 纯事件珠二选一**——
    //   与后端 `validators.createEventBead` 的对象级 custom **同口径**（前端闸不严于后端、也不宽于后端）。
    //   · 成对（关系标签 + 对象）⇒ 关系珠 ⇒ `detail` 必填（定音②：告诉 AI 她们到底什么关系）
    //   · 都不给 ⇒ **纯事件珠**（只有 summary+flesh）——首项「（不挂标签·纯事件）」**从此真的能存**
    //   · 半填 ⇒ 拦下并说清"要么都填，要么都空"（不静默补、不静默丢）
    const hasTagField = !!String(payload.tag || '').trim();
    const hasTargetField = !!payload.targetCharId;
    // ★TD-20261228-BEAD-EDITOR-SCOPE（与后端 validators.createEventBead custom 收窄完全同口径）：
    //   「关系三层成对 + detail 必填」只约束角色关系标签写口（character / playerCharacter，含缺省）；
    //   object（物的事不必指人·tagWriteOk 恒 null）与 faction/world（对象可空不禁带）放行交后端路由层既定规则。
    const isRoleTagOwner = !QE.state.ownerType || QE.state.ownerType === 'character' || QE.state.ownerType === 'playerCharacter';
    if (isRoleTagOwner && hasTagField !== hasTargetField) {
      QE.result(hasTagField
        ? '❌ 未保存：对象必选（与关系标签成对：要么都填，要么都空）'
        : '❌ 未保存：关系标签 tag 必填（与对象成对：要么都填，要么都空）', false);
      return;
    }
    if (isRoleTagOwner && hasTagField && hasTargetField && !payload.detail) {
      QE.result('❌ 未保存：关系细节 detail 必填（定音②：告诉 AI 她们到底什么关系）', false);
      return;
    }
    // ★TD-20261222-ROSTER-LEADER-TIME：empty detail 不再发空串（纯事件可改时间），但**有原文却清空**
    //   不能静默成功——后端 PUT 的 detail 合同不会清 flesh。显式拒绝，原文保留。
    if (isEdit && String((sel.bead && sel.bead.flesh) || '').trim() && !payload.detail) {
      QE.result('❌ 未保存：当前保存链不支持清空事件正文（detail），原文未改；请保留原文或改写', false);
      return;
    }

    try {
      let result;
      if (sel.kind === 'evt') {
        // 2026-09-02 雷实测抓获：PUT 漏带 saveId（M3 存档隔离必填）→ 400「saveId 必填」
        // 同日：spacetime 入 PUT（重新定位真写口——八维输入从「能看不能改」转为可改）
        // ★TD-20260928-ACTORS（N-2d·§四-乙·A9 顺序硬约束）：`eventActorIds` **必须插在 `renown` 之前**——
        //   否则 `renown-criteria.test.js` 钉的字面 `renown: qeRenown }` 失配（P1 §四-C-2）。
        //   ★**恒带**（world 守卫下 `qeActorIds` 恒为数组 ⇒ 空数组可清空）：「取消全部涉及人物」才落得了库。
        const putPayload = { summary: payload.summary, ageTag: payload.ageTag, saveId: QE.state.saveId, hexagramName: qeHexValue || undefined, movingYaoOffsets: qeOffsets.length ? qeOffsets : undefined, eventActorIds: qeActorIds, renown: qeRenown };
        // ★TD-20261222-ROSTER-LEADER-TIME：空 detail 不发空串——Joi `detail.min(1)` 会 400（纯事件 flesh 空合法）。
        //   名册珠另有只读卡，不会走到这里；普通纯事件改时间是允许的，不能被空 detail 挡住。
        if (payload.detail) putPayload.detail = payload.detail;
        if (Object.keys(sp).length) putPayload.spacetime = sp;
        // 2026-09-02 雷实测抓获：tag/targetCharId 改动须随行（此前 PUT 静默丢弃=保存「成功」标签没变）
        if (payload.tag) putPayload.tag = payload.tag;
        if (payload.targetCharId) putPayload.targetCharId = payload.targetCharId;
        // TD-QIANLONG-YAOFACE-A（2026-09-05 雷定音·复用经历珠结构）：事件珠 PUT 随行"触及之爻"（只写被触动那一爻）
        // 现实依据同 POST：yaoAnchor.position/yaoChange.postManifest 透传·同爻反复观照走后端 versionHistory 累积（chronicle-v2.js:500-515）
        if (qeYaoAnchor) putPayload.yaoAnchor = qeYaoAnchor;
        if (qeYaoChange) putPayload.yaoChange = qeYaoChange;
        result = await QEApi.updateEventBead(QE.state.characterId, sel.bead.entryId, putPayload);
        // 修订后树上就地更新（含 labels·免整树重拉）
        const arr = QE.state.data?.groups?.eventBeads || [];
        const ix = arr.findIndex(x => x.entryId === result.entryId);
        if (ix >= 0) arr[ix] = Object.assign({}, arr[ix], result);
      } else {
        result = await QEApi.createEventBead(QE.state.characterId, payload);
        // B21：保存后珠串即时挂树（增量：新珠推入 state.data.groups.eventBeads·免整树重渲）
        QE.state.data.groups.eventBeads = QE.state.data.groups.eventBeads || [];
        QE.state.data.groups.eventBeads.push(result.bead);
        if (result.tagWriteOk === false) {
          QE.result('⚠ 珠已落但标签未挂——打开右侧关系面板核对（GET /relationships 幂等重建兜底）', false);
        }
      }
      const savedBead = sel.kind === 'evt' ? result : result.bead;
      // 2026-09-02 雷实测抓获「改了自动弹回来」：卡片重渲染读 state.data.relationshipTags 旧快照
      // （右栏每次重拉=新值，卡片=旧值——双快照分叉）——保存回执同步进本地快照，防弹回
      // ★TD-FACTIONREL-TL3：faction 跳过本地标签快照（后端标签写已单闸·Faction 无 relationshipTags·前端不伪造快照）
      // ★TD-FACTIONREL-TL4（P1 §二-23③/§四-6）：world 同跳（哨兵归属无载体）——判据收敛为 `isObjectlessSave`
      //   （TL-3 锚⑪ 钉的字面随此合法演进迁移·本批同步）。
      const tagsArr = QE.state.data.relationshipTags = QE.state.data.relationshipTags || [];
      if (!isObjectlessSave && (payload.tag || payload.targetCharId)) {
        const savedEntryId = savedBead?.entryId || sel.bead?.entryId;
        const newTag = { tag: payload.tag, targetCharId: payload.targetCharId, detail: payload.detail, yaobianBeadId: savedEntryId };
        const ti = tagsArr.findIndex(t => t.yaobianBeadId === savedEntryId);
        if (ti >= 0) tagsArr[ti] = Object.assign({}, tagsArr[ti], newTag);
        else if (payload.tag && payload.targetCharId) tagsArr.push(newTag);
      }
      const savedLb = savedBead?.labels || null;
      const landText = savedLb ? `｜落点：${savedLb.dahuangLabel}·${savedLb.eraLabel || '无年号'}` : '';
      // ★C-2（TD-DEADBUCKET-2 2026-09-13）：**越界坐标的响亮警示**接到作者眼前——
      //   后端不改数、不拒写（定音），只在回执的珠对象上带 `outOfRange`（POST/PUT 同键·故此处一行覆盖两路；
      //   若只带不显示 = 判例⑯「接线了≠接在生产链上」的"写了没人读"形态）。
      const ooText = savedBead?.outOfRange ? `｜⚠ ${savedBead.outOfRange.message}` : '';
      // ★TD-FACTIONREL-TL3（令 §三 TL-3c）：势力结果条显式可见档名（档间不自动同步·档级语义不藏）
      // ★TD-FACTIONREL-TL4（P1 §二-23④）：world 同显档名（无对象维度同族·TL-4c 档间不同步警示）
      const factionSaveTag = isObjectlessSave ? `｜档=${QE.state.saveName || String(QE.state.saveId || '').slice(-8)}` : '';
      QE.result((sel.kind === 'evt' ? '✅ 事件珠已修订（珠=' : '✅ 事件珠已落库（珠=') + (savedBead?.entryId || '—') + '）' + landText + ooText + factionSaveTag, true);
      await QETags.render();
      QETree.render();
      if (sel.kind === 'evt') QE.emit('select', { kind: 'evt', bead: result, key: 'evt:' + result.entryId });
    } catch (e) {
      QE.result('❌ 保存失败: ' + e.message, false);
    }
  }

  // P0（2026-09-03 雷定音 G1）：框架珠可编辑——保存 flesh/summary（PUT /qianlong/:beadId·后端已支持框架珠 detail→flesh）。
  // 框架珠无 tag/targetCharId（"概述"非"关系"）——只 PUT summary/detail；保存后树内就地更新（免整树重拉）。
  async function saveFramework(fw) {
    const summary = (document.getElementById('qeSummary')?.value || '').trim();
    const detail = (document.getElementById('qeDetail')?.value || '').trim();
    // YF-4（2026-09-04 离昭）：框架珠随行彼时卦+动爻偏移（空白→undefined）·2026-09-05 边改边测改六爻图示采集
    const qeOffsets = qeCollectYaoBar('qeYaoBarOffsets');
    const qeHexValue = (document.getElementById('qeHexagram')?.value || '').trim();
    const putPayload = { summary, detail, saveId: QE.state.saveId, hexagramName: qeHexValue || undefined, movingYaoOffsets: qeOffsets.length ? qeOffsets : undefined };
    try {
      const result = await QEApi.updateEventBead(QE.state.characterId, fw.entryId, putPayload);
      // 树内就地更新：frameworkHigh / eraFramework / yearFramework 三组里按 entryId 找并合并
      const groups = QE.state.data?.groups || {};
      ['frameworkHigh', 'eraFramework', 'yearFramework'].forEach(grp => {
        const arr = groups[grp] || [];
        const ix = arr.findIndex(x => x.entryId === result.entryId);
        if (ix >= 0) arr[ix] = Object.assign({}, arr[ix], result);
      });
      QE.result(`✅ 框架珠已保存（珠=${result.entryId || fw.entryId}）`, true);
      QETree.render();
      // 重选保存后的框架珠（刷新卡内已填肉态）
      QE.emit('select', { kind: 'fw', bead: Object.assign({}, fw, result), key: 'fw:' + fw.entryId });
    } catch (e) {
      QE.result('❌ 框架珠保存失败: ' + e.message, false);
    }
  }

  window.QEEditor = { renderSelection };
})();
