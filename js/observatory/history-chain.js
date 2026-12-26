// ═══════════════════════════════════════════════════════════
// 观测台 · 活卦历史链（Y-E3 · 2026-08-25 雷定音）
// 哲学：先天为体（八·骨）不动 · 后天经历推动爻位滑动（九·色覆盖）
// 历史链 = 变卦轨迹（yaoHistory from→to）+ 形相层偏移（driftHistory/0.5临界线）
//        + 节点展开「八为底九为色」（卦辞 API 爻辞 + manifestations 显影覆盖）
// ═══════════════════════════════════════════════════════════

var HISTORY_YAO_NAMES = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
// E3-PROMPT Step6（2026-08-25）：变卦级别标签（chen/day/month/unknown——月=核算场稳固态；存量缺省=unknown 防污染月对账）
// ★★TD-20261001-D8SWEEP：下方 `HISTORY_LEVEL_LABELS` = **层名镜像·非权威·与权威同步**（义① 层名的中文单字）。
//   权威 = `backend/config/time-hierarchy.js` 的 `TIME_HIERARCHY.LAYER_NAMES`（名→中文·8 键）＋ `LAYER_ORDER`；
//   **观测台 `js/**` 是静态直服、浏览器不能 `require` 后端** ⇒ **只能镜像**。
//   ★它**不是逐字抄写**：键域是 `chen/day/month/year`（`chen` **不是**权威键 `hour`）+ **本文件私有键 `unknown`**，
//     且**只覆盖历史链出现的 4 层** ⇒ 属**部分投影 + 私有兜底**（判 ⑥-8 前须先分清"层名"与"本面板档位"两义）。
//   ★**漂移判据**（谁会发现）：权威加/改层 ⇒ 本表**不会自动暴露**；发现它的判据 =
//     `historyLevelLabel()` 对未知键**回落成字面量 `'未知'`**（`:11` 的 `|| '未知'`）⇒ 面板出现「未知」即漂移信号；
//     静态对拍命令见 `docs/运志/TD-20261001-D8SWEEP_P2施工回执_小地道.md` §四「漂移判据」。
var HISTORY_LEVEL_LABELS = { chen: '辰', day: '日', month: '月', year: '年', unknown: '未知' };
function historyLevelLabel(lv) { return HISTORY_LEVEL_LABELS[lv] || '未知'; }

// 节点展开/收起（独立函数避免内联引号断串——2026-08-25 修复：onclick 内联 'none' 曾致语法错误）
function toggleHistoryDetail(btn) {
  var d = btn.parentNode.nextSibling.nextSibling;
  if (d) d.style.display = d.style.display === 'none' ? 'block' : 'none';
}

// 角色先天六爻（从 congenital.sixYao 推导阴阳，与 renderCongenitalHex 同源）
function historyCongenitalSixYao(charData) {
  var c = (charData && charData.congenital) || {};
  var sixYao = (c.sixYao || []).map(function (y) {
    var isYang = y.position && y.position.indexOf('九') !== -1;
    return { isYang: !!isYang, position: y.position || '', text: y.physicalDetail || '' };
  });
  while (sixYao.length < 6) sixYao.push({ isYang: true, position: '', text: '' });
  return sixYao;
}

// 单卦六爻条（含变爻高亮）
function historyYaoLines(yaos, changedPositions) {
  var html = '';
  for (var i = 5; i >= 0; i--) {
    var y = yaos[i] || { isYang: true };
    var isChanged = changedPositions.indexOf(i) !== -1 || changedPositions.indexOf(i + 1) !== -1;
    html += '<div class="yao-line ' + (y.isYang ? 'yang' : 'yin') + (isChanged ? ' changed' : '') + '">' +
      '<span class="yao-pos">' + HISTORY_YAO_NAMES[i] + '</span>' +
      '<div class="yao-line-bar"></div>' +
      '<span class="yao-status ' + (isChanged ? 'changed' : '') + '">' + (isChanged ? '变 ✦' : (y.isYang ? '阳' : '阴')) + '</span>' +
      '</div>';
  }
  return html;
}

// ═══════════════════════════════════════════════════════════════════════════
// ★★TD-AITRUNC-P2 第二段 · 观测台 F3「未覆盖」标注（2026-09-23 · VERIFY-20260923-势门槛首验回执 §三）
//
// ── 病（雷明确要求标注）──────────────────────────────────────────────────
//   `元册33 ②` 上线后「覆写有**势门槛**（单次爻变 ≠ 变卦）」——首验实测（09-23 12:19:44 银蕊）：
//   值 **0.3→0.6 已越 0.5（值侧=阳）**，但**势 0.300 < 门槛 0.5** ⇒ **低势未覆盖** ⇒ **基线未改写**。
//   而本文件只按**值跨线**标 `crossed`（与引擎 `crossedByValue` 同式）⇒ 观测台显示"跨线"，
//   却被 `yaoHistory`（账里无新条目）打脸 ⇒ ★**看板与账不一致，读者以为"账错了"**。
//   ★这不是账错，是**门槛在挡**（VERIFY §三）。
//
// ── 施工口径（三条硬约束）──────────────────────────────────────────────
//   ① **不许在前端复刻门槛（θ/势/衰减）**——后端才是权威（判例㉑ 单口径）。
//      本层**只做显示**：判据只用**前端确实拿到手的两个既有事实**：
//        (a) 值侧 = `yaoDrift[y] >= 0.5 ? '阳' : '阴'`（`houtianStateEngine.js:16` 值域语义）；
//        (b) 基线侧 = `houtian.manifestationBaseline.lines[y]`（'阴'/'阳' 枚举，权威基线）；
//        (c) 账里有没有对应条目 = `acquired.yaoHistory`（**只读**，不在前端算账）。
//      ⇒ **值侧 ≠ 基线侧** 且 **账里无该爻条目** ⇒ 标「**未覆盖**」。
//      ★为什么这三个事实就够、且不需要 θ：门槛的**结果**已经体现在基线是否被改写上——
//      基线**就是**覆盖的产物（`houtianStateEngine` 覆盖即 `manifestationBaseline.lines` 翻）。
//      所以前端根本不需要知道 θ 是多少（**θ 一改，本层无需改动**——这正是单口径的意义）。
//      ★为什么要求"账里无条目"：若基线未翻**但账里有该爻条目**，那是**已入账的变卦**（正常覆盖，
//      基线本该翻）——两者语义不同，不可混标（`yaoHistory` 在覆盖成立时写入，`crossedYaoHistoryRecorder`）。
//   ② **数据可得性（先核后做）**：✅ **在手**。`houtian` 由 `routes/characters.js:577`
//      整块透出（含 `yaoDrift`/`driftHistory`/`manifestationBaseline`，本文件 :104-105 已消费其二），
//      `yaoHistory` 由同端点 `:575` 透出。⇒ **无需**"后端补只读字段"、**无需**把"是否已入账"留空。
//   ③ **与"已覆盖/跨线"可区分**：跨线仍由 `crossed`（值域）表示；本标注是**另一维**（覆盖与否），
//      两者可同时为真（值跨线 + 未覆盖 = F3 本体）。样式/文案均不同（见 :803-806 CSS）。
//
// ── 锚 ───────────────────────────────────────────────────────────────────
//   锚：`backend/tests/observatory-uncovered-annotation.test.js`（静态断言"标注字符串会出现"）
//   反事实：把本段标注去掉 ⇒ 该测试**必红**。
// ═══════════════════════════════════════════════════════════════════════════

// 取该爻**最后一条**漂移记录（append-only ⇒ 时间/序最后即最近）。无记录返回 null。
function historyLastDriftOfYao(driftHistory, yao) {
  var last = null;
  (driftHistory || []).forEach(function (d) {
    if (!d || Number(d.yao) !== Number(yao)) return;
    if (!last) { last = d; return; }
    // 按 at 取较晚者；缺 at 者视为较晚（旧档无 at 时 append-only 顺序本身即时间序）
    var a = last.at ? new Date(last.at).getTime() : Infinity;
    var b = d.at ? new Date(d.at).getTime() : Infinity;
    if (b >= a) last = d;
  });
  return last;
}

// 值侧（0~1 → '阴'/'阳'）；0.5 临界无侧 ⇒ null（与引擎 `crossedByValue` 同口径，不猜）
function historyValueSide(v) {
  if (typeof v !== 'number' || !isFinite(v) || v === 0.5) return null;
  return v > 0.5 ? '阳' : '阴';
}

// ★覆盖态三态（**只读·只判显示**，不含任何门槛/势/θ）：
//   'covered'   = 值侧 == 基线侧 ⇒ 一致（**已覆盖**或本来就没漂够）
//   'uncovered' = 值这次漂移跨过了临界线 + 值侧 ≠ 基线侧 + 账里无该爻条目
//                 ⇒ ★**值已过线·势未达门槛**（F3 本体）
//   'clean'     = 其余（未跨线 / 值侧未知 / 账里已入条目）
function historyCoverageState(yao, houtian, yaoHistory) {
  var h = houtian || {};
  var drift = h.yaoDrift || {};
  var v = drift[String(yao)];
  var lines = (h.manifestationBaseline && h.manifestationBaseline.lines) || [];
  var baseSide = lines[yao];
  var valueSide = historyValueSide(v);
  if (!valueSide || !baseSide) return 'clean';
  if (valueSide === baseSide) return 'covered';
  // 值侧与基线侧不一致 —— 再确认"这次漂移确实跨过了临界线"（否则只是没漂够，不是"过线未覆盖"）
  var lastDrift = historyLastDriftOfYao(h.driftHistory, yao);
  if (!lastDrift) return 'clean';
  var from = Number(lastDrift.from);
  var to = Number(lastDrift.to);
  var crossedByValue = (from < 0.5 && to >= 0.5) || (from > 0.5 && to <= 0.5);  // ★与引擎同式（勿改口径）
  if (!crossedByValue || historyValueSide(to) !== valueSide) return 'clean';
  // ★账里若已有该爻条目 = 已入账的变卦 ⇒ 不标"未覆盖"（两者语义不同，混标会误导）
  var booked = (yaoHistory || []).some(function (hh) {
    return (hh.changedYao || []).map(Number).indexOf(Number(yao)) !== -1;
  });
  return booked ? 'clean' : 'uncovered';
}

// 统计 F3 条数（只读·供 header 一行摘要）——★数字口径与逐行标注同源（同一函数），不许两处各判一套
function historyUncoveredYaos(houtian, yaoHistory) {
  var out = [];
  for (var y = 0; y < 6; y++) {
    if (historyCoverageState(y, houtian, yaoHistory) === 'uncovered') out.push(y);
  }
  return out;
}

// 节点展开：八为底（卦辞 API 爻辞）+ 九为色（manifestations 显影）
function renderHistoryDetail(toHex, changedYao, mf) {
  var html = '<div class="history-node-detail">';
  html += '<div class="history-detail-title">「' + escapeHtml(toHex) + '」— 八为底 · 九为色</div>';
  (changedYao || []).forEach(function (pos) {
    var idx = pos; // changedYao 0-5
    if (idx < 0 || idx > 5) return;
    html += '<div class="history-detail-row">' +
      '<span class="history-detail-yao">' + HISTORY_YAO_NAMES[idx] + '</span>' +
      '<div class="history-detail-body">' +
      '<div class="history-detail-ba"><span class="tag-ba">八·先天爻辞</span><span id="baText-' + toHex + '-' + idx + '">加载中…</span></div>' +
      '<div class="history-detail-jiu"><span class="tag-jiu">九·后天显影</span><span>' + (mf[String(idx)] ? escapeHtml(mf[String(idx)]) : '（未显影）') + '</span></div>' +
      '</div></div>';
  });
  html += '</div>';
  // 异步加载卦辞（八）
  setTimeout(function () {
    api('GET', '/games/' + G('gameId') + '/chronicle/hexagram/' + encodeURIComponent(toHex) + '/yao-texts?includeEmpty=false').then(function (r) {
      if (!r.data.success || !r.data.data) return;
      var lines = r.data.data.lines || [];
      (changedYao || []).forEach(function (pos) {
        var idx = pos;
        var line = lines[idx]; // lines[0]=初
        var el = document.getElementById('baText-' + toHex + '-' + idx);
        if (el && line) el.textContent = line.text || '（卦辞待补）';
      });
    }).catch(function () { });
  }, 0);
  return html;
}

// 历史链主渲染
function refreshHistoryChain() {
  console.log('[历史链] refreshHistoryChain 入口');
  var cid = G('characterId');
  var sid = G('saveId');
  console.log('[历史链] cid=', cid, 'sid=', sid);
  var meta = document.getElementById('historyChainMeta');
  var timeline = document.getElementById('historyChainTimeline');
  var driftTrack = document.getElementById('historyDriftTrack');
  if (!meta || !timeline) return;
  if (!cid || !sid) {
    meta.textContent = '请选择角色与存档后查看历史链';
    timeline.innerHTML = '<div class="empty-state">暂无变卦历史</div>';
    if (driftTrack) driftTrack.innerHTML = '';
    // E3-PROMPT Step6：无存档时清空口径对比行
    var cmpEmpty = document.getElementById('historyCalcCompare');
    if (cmpEmpty) cmpEmpty.textContent = '';
    return;
  }
  meta.textContent = '加载中…';
  api('GET', '/characters/' + cid + '?saveId=' + sid).then(function (r1b) {
    console.log('[历史链] API success=', r1b.data && r1b.data.success);
    if (!r1b.data.success || !r1b.data.data) { meta.textContent = '角色数据加载失败'; return; }
    var charData = r1b.data.data;
    var acq = charData.acquired || {};
    console.log('[历史链] yaoHistory=', (acq.yaoHistory || []).length, '| mf=', Object.keys(acq.manifestations || {}).length);
    var congenital = charData.congenital || {};
    var yaoHistory = acq.yaoHistory || [];
    var mf = acq.manifestations || (acq.houtian && acq.houtian.manifestations) || {};
    var driftHistory = (acq.houtian && acq.houtian.driftHistory) || [];
    var charName = charData.characterName || charData.name || '角色';
    // E3-PROMPT Step6（2026-08-25）：存量 unknown 计数（缺省级——月对账口径可见化；月复核打月标后趋零）
    var unknownCount = yaoHistory.filter(function (hh) { return !hh.level || hh.level === 'unknown'; }).length;
    // ★TD-AITRUNC-P2 第二段（2026-09-23）：F3「未覆盖」计数并入口径行——
    //   让"看板按值跨线、账里没条目"这个**已预测现象**在头部一眼可见（不必逐爻找）。
    //   口径与逐行标注**同源**（同一 `historyUncoveredYaos`），不许两处各判一套。
    var houtian = acq.houtian || {};
    var uncoveredYaos = historyUncoveredYaos(houtian, yaoHistory);
    meta.textContent = charName + ' · 变卦 ' + yaoHistory.length + ' 次 · 显影 ' + Object.keys(mf).length + ' 爻'
      + (unknownCount ? ' · 未标级 ' + unknownCount : '')
      + (uncoveredYaos.length ? ' · ★未覆盖 ' + uncoveredYaos.length + ' 爻（值已过线·势未达门槛·账无条目）' : '');
    // E3-PROMPT Step6（2026-08-25）：实算卦 vs 历史链末条对比行（口径监测——80ac5d3d 修复前月复核不记
    // yaoHistory 的存量差异会在此显形；实算=characters.js:460 currentHexagram 权威值）
    var calcHex = acq.currentHexagram || (acq.houtian && acq.houtian.manifestationBaseline ? null : '') || '';
    var lastYao = yaoHistory.length ? yaoHistory[yaoHistory.length - 1] : null;
    var lastTo = lastYao && lastYao.toHexagram ? lastYao.toHexagram : '';
    var compareLine = null;
    if (calcHex && lastTo) {
      compareLine = calcHex === lastTo
        ? '实算当前卦 ' + calcHex + ' ≡ 历史链末条 ' + lastTo + '（口径一致）'
        : '⚠ 实算当前卦 ' + calcHex + ' ≠ 历史链末条 ' + lastTo + '（存量口径差——修复前月复核不记历史链，未来对齐）';
    } else if (calcHex) {
      compareLine = '实算当前卦 ' + calcHex + (lastYao ? '（历史链末条无卦名）' : '（无变卦记录）');
    }
    if (compareLine) {
      var cmpEl = document.getElementById('historyCalcCompare');
      if (cmpEl) cmpEl.textContent = compareLine;
    }

    if (!yaoHistory.length) {
      timeline.innerHTML = '<div class="empty-state">暂无变卦历史（先天 ' + escapeHtml(congenital.hexagram?.name || '--') + '）</div>';
    } else {
      // 从先天六爻开始，沿 yaoHistory 逐步翻转（每步 changedYao 翻转 → 该步 to 卦六爻）
      var curYaos = historyCongenitalSixYao(charData);
      var nodes = '';
      for (var i = 0; i < yaoHistory.length; i++) {
        var h = yaoHistory[i];
        var fromName = h.fromHexagram || '';
        var toName = h.toHexagram || '';
        var changedYao = (h.changedYao || []).map(function (p) { return Number(p); }).filter(function (p) { return Number.isInteger(p) && p >= 0 && p <= 5; });
        var fromYaos = curYaos.map(function (y) { return { isYang: y.isYang }; });
        // 翻转变爻 → to 六爻
        var toYaos = curYaos.map(function (y) { return { isYang: y.isYang }; });
        changedYao.forEach(function (p) { toYaos[p].isYang = !toYaos[p].isYang; });
        curYaos = toYaos;
        var ts = h.timestamp ? String(h.timestamp).replace('T', ' ').slice(0, 16) : '';
        nodes += '<div class="history-node" data-bead-entry="' + escapeHtml(String(h.beadId || '')) + '">' +
          '<div class="history-node-header">' +
          '<span class="history-from">' + escapeHtml(fromName || '先天') + '</span>' +
          '<span class="history-arrow">→</span>' +
          '<span class="history-to">' + escapeHtml(toName || '--') + '</span>' +
          // E3-PROMPT Step6（2026-08-25）：变卦级别标签（辰/日/月/未知——月=核算场稳固态）
          '<span class="history-level level-' + escapeHtml(h.level || 'unknown') + '">' + escapeHtml(historyLevelLabel(h.level)) + '</span>' +
          '<span class="history-time">' + escapeHtml(ts) + '</span>' +
          '<button class="btn-sm" onclick="toggleHistoryDetail(this)">八为底·九为色</button>' +
          '</div>' +
          '<div class="history-node-yaos">' +
          '<div class="history-yao-col"><div class="history-yao-col-label">' + escapeHtml(fromName || '先天') + '</div>' + historyYaoLines(fromYaos, []) + '</div>' +
          '<div class="history-arrow-col">→</div>' +
          '<div class="history-yao-col"><div class="history-yao-col-label">' + escapeHtml(toName || '--') + '</div>' + historyYaoLines(toYaos, changedYao) + '</div>' +
          '</div>' +
          '<div style="display:none">' + renderHistoryDetail(toName, changedYao, mf) + '</div>' +
          '</div>';
      }
      timeline.innerHTML = nodes;
      // 2026-09-08 历史链补珠子：变爻节点关联经历珠(按 entryIds 拉取·填充"参珠行"·只读·不破坏爻变链/六爻流转 houtian)
      var beadIds = yaoHistory.map(function (hh) { return hh.beadId; }).filter(function (b) { return !!b; });
      if (beadIds.length) {
        api('GET', '/games/' + G('gameId') + '/chronicle/v2/beads?saveId=' + encodeURIComponent(sid) + '&entryIds=' + encodeURIComponent(beadIds.join(','))).then(function (r) {
          if (!(r.data && r.data.success && r.data.data && r.data.data.beads)) return;
          var CN = { experience: '经历', yaobian: '爻变', consolidated: '凝练', dialogue: '对话', move: '移动', subjective_sensing: '主观', state_change: '状态', event_trigger: '触发', combat: '战斗', relationship: '关系', faction_change: '势力', world_event: '世界', celestial_change: '天象', realm: '游境' };
          r.data.data.beads.forEach(function (bb) {
            var node = timeline.querySelector('[data-bead-entry="' + bb.entryId + '"]');
            if (!node) return;
            var rel = (bb.targetCharNames && bb.targetCharNames.length) ? ' <span style="font-size:10px;color:#4ade80;">·与' + bb.targetCharNames.join('/') + '相关</span>' : '';
            node.insertAdjacentHTML('beforeend', '<div class="history-bead-line" style="margin-top:4px;font-size:11px;color:rgba(212,165,116,0.9);">📿 ' + (CN[bb.eventType] || bb.eventType || '珠') + '<span style="color:rgba(255,255,255,0.6);margin-left:6px;">' + escapeHtml((bb.summary || '').split(/[。；\n]/)[0].substring(0, 30)) + '</span>' + rel + '</div>');
          });
        }).catch(function () { });
      }
      console.log('[历史链] 渲染节点数=', yaoHistory.length);
    }

    // 形相层偏移（driftHistory 六爻轨迹 + 0.5 临界线）
    if (driftTrack) {
      if (!driftHistory.length) {
        driftTrack.innerHTML = '<div class="empty-state">无偏移记录</div>';
      } else {
        var driftHtml = '<div class="history-drift-legend">0.0 ──── 0.5(临界·跨线变卦) ──── 1.0'
          + '<span class="history-cover-badge uncovered" title="值已过线·势未达门槛 ⇒ 基线未改写（元册33 ②）">未覆盖 = 值已过线·势未达门槛（基线未改写）</span>'
          + '<span class="history-cover-badge crossed">跨线 = 值域事实（≠ 已覆盖）</span></div>';
        for (var y = 0; y < 6; y++) {
          var yEvents = driftHistory.filter(function (d) { return d.yao === y; });
          if (!yEvents.length) continue;
          driftHtml += '<div class="history-drift-row"><span class="history-drift-yao">' + HISTORY_YAO_NAMES[y] + '</span><div class="history-drift-line">';
          driftHtml += '<div class="history-drift-track">';
          // ★TD-AITRUNC-P2 第二段 · F3 标注（2026-09-23）：**覆盖与否是另一维**（值域事实 vs 是否入账）
          //   ——`crossed` 照旧只表"值跨线"；'uncovered' 另标「值已过线·势未达门槛」。
          //   ★判据全部落在前端**已有数据**上（yaoDrift/manifestationBaseline.lines/yaoHistory），
          //   **不含门槛 θ/势/衰减**（后端权威·显示层不复刻——判例㉑）。
          //   ★本爻只算一次（下文分支复用），避免"两处各判一套"。
          var yaoState = historyCoverageState(y, houtian, yaoHistory);
          var uncovered = yaoState === 'uncovered';
          yEvents.forEach(function (d) {
            var from = Math.max(0, Math.min(1, d.from || 0));
            var to = Math.max(0, Math.min(1, d.to || 0));
            // ★2026-09-22（`会典 85` 实例 **#18** 收敛）：与**引擎唯一出处同式** —— `houtianStateEngine.js`
            //   `crossedByValue = (prev<CRITICAL && next>=CRITICAL) || (prev>CRITICAL && next<=CRITICAL)`（CRITICAL=0.5）。
            //   ★旧式写 `from >= 0.5 && to < 0.5` ⇒ `0.5→0.4` 被误标"跨线"（引擎判否：`prev > 0.5` 不成立）。
            //   ★本层只做**值域近似**：引擎另有第二条件「爻性真翻转」（baseline 比对），显示层无 baseline 故不判。
            //   锚：`backend/tests/drift-crossed-single-source.test.js`（两边必须同式）。
            var crossed = (from < 0.5 && to >= 0.5) || (from > 0.5 && to <= 0.5);
            driftHtml += '<div class="history-drift-seg' + (crossed ? ' crossed' : '') + (uncovered ? ' uncovered' : '')
              + '" style="left:' + (from * 100) + '%;width:' + (Math.abs(to - from) * 100) + '%;"></div>';
          });
          driftHtml += '<div class="history-drift-critical"></div>';
          // ★该爻的**文字标注**（不只靠颜色——色弱/截图/后续找问题时一眼可读）
          if (uncovered) {
            var yBaseSide = ((houtian.manifestationBaseline && houtian.manifestationBaseline.lines) || [])[y] || '?';
            var yValueSide = historyValueSide((houtian.yaoDrift || {})[String(y)]) || '?';
            driftHtml += '<span class="history-cover-flag uncovered">未覆盖（值已过线·势未达门槛）'
              + '：值侧=' + escapeHtml(yValueSide) + ' · 基线侧=' + escapeHtml(yBaseSide) + ' · 账无条目</span>';
          }
          driftHtml += '</div></div>';
        }
        driftTrack.innerHTML = driftHtml;
        // 2026-09-08 形相层漂移关联珠子（driftHistory.beadId→拉珠·显示"📿"行·只读不破坏六爻流转houtian）
        // 校准：轩辕霓裳初爻(driftHistory yao=0) 有 2 颗 dialogue 珠（"足跟"经历）——观测台此前只看 yaoHistory 变爻节点(空)漏掉 driftHistory 关联珠
        var driftBeadIds = driftHistory.map(function (d) { return d.beadId; }).filter(function (b) { return !!b; });
        if (driftBeadIds.length) {
          var driftBeadBox = document.createElement('div');
          driftBeadBox.className = 'history-drift-beads';
          driftBeadBox.style.marginTop = '6px';
          driftTrack.appendChild(driftBeadBox);
          api('GET', '/games/' + G('gameId') + '/chronicle/v2/beads?saveId=' + encodeURIComponent(sid) + '&entryIds=' + encodeURIComponent(driftBeadIds.join(','))).then(function (r) {
            if (!(r.data && r.data.success && r.data.data && r.data.data.beads)) return;
            var CN = { experience: '经历', yaobian: '爻变', consolidated: '凝练', dialogue: '对话', move: '移动', subjective_sensing: '主观', state_change: '状态', event_trigger: '触发', combat: '战斗', relationship: '关系' };
            var html2 = '<div style="margin-top:2px;font-size:10px;color:rgba(255,255,255,0.4);">关联经历珠</div>';
            r.data.data.beads.forEach(function (bb) {
              var rel = (bb.targetCharNames && bb.targetCharNames.length) ? ' <span style="font-size:10px;color:#4ade80;">·与' + bb.targetCharNames.join('/') + '相关</span>' : '';
              html2 += '<div style="margin:2px 0;font-size:11px;color:rgba(212,165,116,0.9);">📿 ' + (CN[bb.eventType] || bb.eventType || '珠') + '<span style="color:rgba(255,255,255,0.6);margin-left:6px;">' + escapeHtml((bb.summary || '').split(/[。；\n]/)[0].substring(0, 26)) + '</span>' + rel + '</div>';
            });
            driftBeadBox.innerHTML = html2;
          }).catch(function () { });
        }
      }
    }
  }).catch(function (e) {
    meta.textContent = '历史链加载失败: ' + e.message;
  });
}
