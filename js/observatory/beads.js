
// ==BREATH_SECURITY_PURE_BEGIN==
/**
 * ★★E-04（T-11 / G4-2 · P1-20261021-G4）：**安检 / 变爻态**折叠区（纯函数·不碰 DOM）
 *
 * 数据 = `metadata.breathSecurity[]`（B1 后它同时是 `consolidationBlocked` 的来源证据）：
 *   `{breathIndex, kind, passed, mutationTriggered?, yaoDrift?, initialHexagram?, resonance?,
 *     macroToneMismatch?, text?}` + `metadata.finalResidualQi`。
 * ★空数组 ⇒ 返回 ''（不渲染空折叠）；所有动态文本 escape（XSS 锚）；不新增 API/字段（数据已在 `/v2/beads`）。
 * `escapeHtml` 由本文件外层（core.js 全局）提供；jest 切片时注入同义实现。
 */
function buildBreathSecurityHtml(metadata){
    var bs = (metadata && Array.isArray(metadata.breathSecurity)) ? metadata.breathSecurity : [];
    if(bs.length === 0) return '';

    var KIND_NAMES = {
        initial: '初息·纳象', bazi: '三息·验象·本命', macro: '五息·验象·大势',
        mutation: '七息·变息', final: '九息·收象', generic: '验象'
    };
    var hasMutation = bs.some(function(e){ return e && e.mutationTriggered === true; });

    var html = '<div class="bead-expand-section">';
    html += '<details class="breath-security"' + (hasMutation ? ' data-mutation-triggered="1"' : '') + '>';
    html += '<summary class="bead-expand-label" style="cursor:pointer;">🛡 安检 / 变爻态（' + bs.length + ' 帧）'
        + (hasMutation ? ' · ⚡变爻' : '') + '</summary>';
    html += '<div style="margin-top:4px;">';
    for(var i = 0; i < bs.length; i++){
        var e = bs[i] || {};
        var idx = (e.breathIndex === null || e.breathIndex === undefined) ? '?' : e.breathIndex;
        var bits = [];
        bits.push('第' + escapeHtml(String(idx)) + '息 · ' + escapeHtml(KIND_NAMES[e.kind] || e.kind || '验象'));
        bits.push('过=' + (e.passed === true ? '是' : '否'));
        if(e.mutationTriggered === true) bits.push('⚡变爻');
        if(Array.isArray(e.yaoDrift) && e.yaoDrift.length) bits.push('失位=' + e.yaoDrift.length + '人');
        if(e.initialHexagram) bits.push('卦=' + escapeHtml(String(e.initialHexagram)));
        if(Array.isArray(e.resonance)) bits.push('共振=' + e.resonance.length);
        if(e.macroToneMismatch) bits.push('大势不合');
        html += '<div class="breath-security-item" style="font-size:11px;opacity:.9;margin:2px 0;">' + bits.join(' · ') + '</div>';
        if(e.text){
            var text = String(e.text).replace(/\s+/g, ' ').trim();
            html += '<div style="font-size:10px;opacity:.7;">' + escapeHtml(text.length > 160 ? text.slice(0, 160) + '…' : text) + '</div>';
        }
    }
    var r = (metadata && metadata.finalResidualQi && typeof metadata.finalResidualQi === 'object') ? metadata.finalResidualQi : null;
    if(r){
        var rb = [];
        if(r.elementalTone) rb.push('余气=' + escapeHtml(String(r.elementalTone)));
        if(r.elementalToneElement) rb.push('气属=' + escapeHtml(String(r.elementalToneElement)));
        if(r.tension !== null && r.tension !== undefined) rb.push('张力=' + escapeHtml(String(r.tension)));
        if(rb.length) html += '<div class="breath-security-residual" style="font-size:10px;opacity:.7;margin-top:4px;">残气：' + rb.join(' · ') + '</div>';
    }
    html += '</div></details></div>';
    return html;
}
// ==BREATH_SECURITY_PURE_END==

async function refreshBeads(){
    var sid = getCurrentSaveId();
    if(!sid) return;
    var gid = G('gameId');
    var cid = G('characterId');

    if(!gid){ log('warn', '请先选择游戏'); return; }
    if(!gid){ log('warn', '请先选择游戏'); return; }

    // ★★P1 读侧①：位移轨迹**独立取数**。
    //   `positionTrail` 不属于任何珠（凝缩态不建珠 ⇒ 珠串里永远等不到它），
    //   所以不能挂在珠列表的渲染里"等珠出现"；这里单独发一次只读请求，
    //   与珠串并行、互不阻断（它失败也不许影响珠串刷新）。
    refreshPositionTrail();

    // 多维观测参数组装
    var params = new URLSearchParams();
    params.append('saveId', sid);
    // GW-024：100→500——角色视角珠子量大时，旧月珠被 createdAt 倒序截断挤出前 100
    // （林婉 176 颗时 1 月月珠排位 102 不可见，雷实测抓获）。服务端上限 1000。
    params.append('limit', '500');

    // 视角过滤（ownerType + ownerId）
    var perspective = G('perspective') || 'all';
    var beadPerspective = $('beadPerspective') ? $('beadPerspective').value : 'all';
    // 优先使用配置栏的视角，如果配置栏是all则使用珠串面板的视角
    var effectivePerspective = perspective !== 'all' ? perspective : beadPerspective;
    if(effectivePerspective && effectivePerspective !== 'all'){
        params.append('ownerType', effectivePerspective);
        // 特定 ownerId
        if(effectivePerspective === 'character'){
            var pCid = $('perspectiveCharacterId') ? $('perspectiveCharacterId').value : '';
            // 仅当 perspectiveCharacterId 有值时才传 ownerId，否则显示该视角下全部角色珠子
            if(pCid) params.append('ownerId', pCid);
        } else if(effectivePerspective === 'object'){
            var oid = $('perspectiveObjectId') ? $('perspectiveObjectId').value : '';
            if(oid) params.append('ownerId', oid);
        } else if(effectivePerspective === 'scene'){
            var psid = $('perspectiveSceneId') ? $('perspectiveSceneId').value : '';
            if(psid) params.append('ownerId', psid);
        } else if(effectivePerspective === 'faction'){
            var fid = $('perspectiveFactionId') ? $('perspectiveFactionId').value : '';
            if(fid) params.append('ownerId', fid);
        } else if(effectivePerspective === 'world'){
            // world 视角无需 ownerId，全局筛选
        }
    }

    // 场景过滤
    var sceneFilter = G('sceneFilter') || 'all';
    if(sceneFilter === 'current' && cid){
        // 尝试从存档获取当前场景
        try{
            var sr = await api('GET', '/user/saves/' + sid);
            if(sr.data.success){
                var loc = sr.data.data.worldState?.currentLocation || sr.data.data.data?.worldState?.currentLocation || '';
                if(loc) params.append('sceneId', loc);
            }
        }catch(ee){ /* ignore */ }
    }

    // 类型过滤（eventType）
    var eventType = G('eventTypeFilter') || 'all';
    var beadEventType = $('beadEventType') ? $('beadEventType').value : 'all';
    var effectiveEventType = eventType !== 'all' ? eventType : beadEventType;
    
    // 保护：应物/场景视角下，'consolidated' 类型通常为空，自动回退到 'all'
    // GW-023（2026-08-19）：character 移出重置名单——GW-019 起角色有真月/年凝练珠，
    // 用户选「凝缩」正是要看它们，自动重置会把月珠藏起来
    var perspectiveNeedsReset = (effectivePerspective === 'object' || effectivePerspective === 'scene') && effectiveEventType === 'consolidated';
    if(perspectiveNeedsReset){
        log('warn', '视角 ' + effectivePerspective + ' 与类型 "凝缩" 不匹配，自动重置为全部');
        effectiveEventType = 'all';
        if($('beadEventType')) $('beadEventType').value = 'all';
        if($('eventTypeFilter')) $('eventTypeFilter').value = 'all';
    }
    
    if(effectiveEventType && effectiveEventType !== 'all'){
        params.append('eventType', effectiveEventType);
    }

    // 珠子类型过滤（工序五·雷动凝珠）
    var beadType = $('beadTypeFilter') ? $('beadTypeFilter').value : 'all';
    if(beadType && beadType !== 'all'){
        params.append('beadType', beadType);
    }

    var url = '/games/' + gid + '/chronicle/v2/beads?' + params.toString();
    log('info', '刷新珠串（视角: ' + (effectivePerspective || '全部') + ' | 类型: ' + (effectiveEventType || '全部') + '）...');

    try{
        var all = [];
        var r = await api('GET', url);
        if(r.data.success && r.data.data && r.data.data.beads){
            all = r.data.data.beads;
            // 按 ownerType + eventType 统计
            var stats = {};
            all.forEach(function(b){
                var key = (b.ownerType || 'unknown') + '/' + (b.eventType || 'unknown');
                stats[key] = (stats[key] || 0) + 1;
            });
            var statStr = Object.keys(stats).map(function(k){ return k + ':' + stats[k]; }).join(', ');
            // 层级分布
            var layerStats = {};
            all.forEach(function(b){
                var lt = b.layerType || 'unknown';
                layerStats[lt] = (layerStats[lt] || 0) + 1;
            });
            var layerStr = Object.keys(layerStats).map(function(k){ return k + ':' + layerStats[k]; }).join(', ');
            // ★SURGE-20260920-U2 消费侧埋点（观测台 UX 追平批）：新语义徽标命中计数——
            //   与后端生产探针（P1-驻留珠 / 聚合-场景息序）双侧对账用。
            var _stayN = 0, _tplN = 0, _cadN = 0;
            all.forEach(function(b){
                if(b.eventType === 'state_change' && b.metadata && b.metadata.activityMeta && b.metadata.activityMeta.stayPut) _stayN++;
                if(b.saveId === '__template__') _tplN++;
                if(b.ownerType === 'scene' && b.sceneAnchor && b.sceneAnchor.depth !== null && b.sceneAnchor.depth !== undefined) _cadN++;
            });
            log('info', '珠串分布: ' + statStr + ' | 层级: ' + layerStr + ' | 共' + all.length + '颗 | ⏸驻留×' + _stayN + ' 🌐模板×' + _tplN + ' ⏳节奏×' + _cadN);
        }
        // 按时间倒序
        all.sort(function(a, b){ return new Date(b.createdAt) - new Date(a.createdAt); });

        // Stage 4: 尝试增量渲染（避免全量 DOM 重建，保留用户交互状态）
        var inc = tryAppendBeadsIncremental(all);
        if(!inc.success){
            allBeads = all;
            renderBeads(all);
            log('success', '珠串刷新: ' + all.length + ' 颗');
        } else if(inc.addedCount > 0){
            log('success', '珠串增量更新: +' + inc.addedCount + ' 颗, 共' + all.length + ' 颗');
        } else {
            allBeads = all;
            log('info', '珠串无变化: ' + all.length + ' 颗');
        }
    }catch(e){
        log('error', '刷新珠串失败: ' + e.message);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// ★★P1 读侧① · 观测台「位移轨迹」（读 `usersaves.data.worldState.positionTrail`）
//
// ## 为什么是一块**独立**面板，而不是珠列表里的一类卡片
// 凝缩态移动**不建珠**（`元册 21:135`）：它没有 `entryId`、没有 `ownerType` 之外的珠字段，
// 也不在 `chronicle-v2` 集合里。若把它塞进珠列表，就只能等一颗**永远不会出现**的珠，
// 或者伪造一颗——前者看不见，后者违背"凝缩不建珠"。
// 设计稿 §四 的定音是「不写珠，写地」：它的载体是存档里的**位置轨迹**，读侧必须独立取数。
//
// ## 归属必须能分辨（今天的教训）
// 2026-10-19 真机：银蕊的凝缩过场被挂进了林婉的珠。轨迹条目本身已经带了
// `ownerType/ownerId`（P0-b），所以读侧**必须把它们显示出来**，而不是只写"某人"：
// `player` 与 `character` 用不同前缀/颜色 + 原始 `type:id` 一并显示，读一眼就能对账。
//
// ## 渲染全抽成纯函数
// 本仓前端无 jest；把「轨迹 → HTML」抽成无 DOM/无网络的纯函数，才能让
// 「player 与 character 两条样本都显示正确归属」被红/绿验证（见
// `backend/tests/movement-position-trail-read.test.js`）。
// ══════════════════════════════════════════════════════════════════════════

/** 归属 → { label, cls }（player 与 character 必须**视觉可辨**，不能都写"归属"） */
function trailOwnerLabel(ownerType, ownerId){
    var id = ownerId || '-';
    if(ownerType === 'player') return { label: '👤 玩家 · player:' + id, cls: 'trail-owner-player' };
    if(ownerType === 'character') return { label: '🧝 角色 · character:' + id, cls: 'trail-owner-character' };
    if(ownerType === 'scene') return { label: '🌍 场景 · scene:' + id, cls: 'trail-owner-scene' };
    if(ownerType === 'world') return { label: '🌐 世界 · world:' + id, cls: 'trail-owner-world' };
    // 缺 owner 的历史条目：诚实标"未记归属"，不猜成玩家（猜错就是第二遍"写错人"）
    return { label: '❓ 未记归属 · ' + (ownerType || '-') + ':' + id, cls: 'trail-owner-unknown' };
}

/** 游戏时刻（八维）→ 一行短文本；缺时刻时**显式**写"时刻未记"（不静默留空） */
function trailGameTimeText(gt){
    if(!gt || gt.year == null) return '时刻未记';
    var head = (gt.year != null ? gt.year + '年' : '')
        + (gt.month != null ? gt.month + '月' : '')
        + (gt.day != null ? gt.day + '日' : '');
    var tail = (gt.hour != null ? ' ' + gt.hour + '辰' : '');
    return (head + tail).trim() || '时刻未记';
}

/** sceneId → 可读名：优先观测台已加载的场景下拉（零网络），否则取路径最后一级 */
function trailSceneName(sceneId){
    var id = String(sceneId || '');
    if(!id) return '?';
    try{
        if(typeof document !== 'undefined' && document.getElementById){
            var sel = document.getElementById('sceneId');
            if(sel){
                for(var i = 0; i < sel.options.length; i++){
                    // 下拉的 option 文本形如「场景名 (sceneId)」；匹配 value 即可
                    if(sel.options[i].value === id){
                        var txt = sel.options[i].textContent || '';
                        var cut = txt.lastIndexOf(' (');
                        if(cut > 0) return txt.slice(0, cut);
                        return txt || id.split('/').pop();
                    }
                }
            }
        }
    }catch(_e){ /* 纯展示降级：取路径末段 */ }
    var parts = id.split('/');
    return parts[parts.length - 1] || id;
}

/** 最新在前：按 `at` 降序；`at` 缺失/相等时保持存储顺序（稳定，不随机重排） */
function sortPositionTrailNewestFirst(trail){
    if(!Array.isArray(trail)) return [];
    return trail
        .map(function(e, i){ return { e: e, i: i, t: new Date(e && e.at ? e.at : 0).getTime() || 0 }; })
        .sort(function(a, b){ return (b.t - a.t) || (b.i - a.i); })
        .map(function(x){ return x.e; });
}

/** 一条轨迹 → HTML（纯函数；空白文本显式标"（无过渡文本）"，不渲染空气泡） */
function buildPositionTrailEntryHtml(entry){
    var e = entry || {};
    var owner = trailOwnerLabel(e.ownerType, e.ownerId);
    var text = String(e.text || '').trim();
    var from = trailSceneName(e.fromScene);
    var to = trailSceneName(e.toScene);
    var hexFrom = e.pathHexagram || '?';
    var hexTo = e.arrivalHexagram || '?';

    var html = '<div class="position-trail-entry" data-owner-type="' + escapeHtml(e.ownerType || '') +
               '" data-owner-id="' + escapeHtml(e.ownerId || '') + '">';
    html += '<div class="position-trail-route">' +
                '<span class="position-trail-scene">' + escapeHtml(from) + '</span>' +
                ' <span class="position-trail-arrow">→</span> ' +
                '<span class="position-trail-scene">' + escapeHtml(to) + '</span>' +
            '</div>';
    html += '<div class="position-trail-text">' + escapeHtml(text || '（无过渡文本）') + '</div>';
    html += '<div class="position-trail-meta">';
    // 卦：出发卦 → 抵达卦（两格分开显示；缺卦用 ? 而不是把出发卦抄一遍）
    html += '<span class="position-trail-hex">☯ ' + escapeHtml(hexFrom) + ' → ' + escapeHtml(hexTo) + '</span>';
    html += '<span class="position-trail-owner ' + owner.cls + '">' + escapeHtml(owner.label) + '</span>';
    html += '<span class="position-trail-time">⏱ ' + escapeHtml(trailGameTimeText(e.gameTime)) + '</span>';
    // 宿主：只有真的挂上了才显示（null = 没挂上，不伪造落点）
    if(e.hostBeadEntryId){
        html += '<span class="position-trail-host">🔗 宿主 ' + escapeHtml(e.hostBeadEntryId) + '</span>';
    }else{
        // ★任务 4：没挂上时**必须给可见提示**，否则读侧只看到一条没有宿主的轨迹，
        //   会把"未附言"误读成"她一路无话"。文案与后端 `CONDENSED_ATTACH_FAILED_NOTE` 同义；
        //   优先用条目自带的 `attachNote`（additive 字段），旧条目没有该键就用同一默认句。
        html += '<span class="position-trail-attach-note" data-attach-note="' +
                escapeHtml(e.attachNote || '未附言·轨迹已记') + '">' +
                escapeHtml(e.attachNote || '未附言·轨迹已记') + '</span>';
    }
    html += '</div></div>';
    return html;
}

/** 整块面板 → HTML（标题 + 计数 + 条目；空轨迹给明确空态，不留白） */
function buildPositionTrailHtml(trail){
    var list = sortPositionTrailNewestFirst(trail);
    var html = '<div class="position-trail-header">🧭 位移轨迹' +
               '<span class="position-trail-count">最近 ' + list.length + ' 次</span></div>';
    if(!list.length){
        html += '<div class="position-trail-empty">暂无位移轨迹（凝缩态移动会记在这里）</div>';
        return html;
    }
    html += '<div class="position-trail-list">' + list.map(buildPositionTrailEntryHtml).join('') + '</div>';
    return html;
}

/** 面板容器：懒创建在珠串**上方**（独立于珠列表；不带 `.bead-*` 类，避免被珠串渲染覆盖） */
function ensurePositionTrailPanel(){
    if(typeof document === 'undefined') return null;
    var existing = document.getElementById('positionTrailPanel');
    if(existing) return existing;
    var stream = $('beadStream');
    if(!stream || !stream.parentNode) return null;
    var panel = document.createElement('div');
    panel.id = 'positionTrailPanel';
    panel.className = 'position-trail-panel';
    panel.style.cssText = 'display:none;margin:0 0 10px 0;padding:10px;border:1px solid rgba(212,165,116,.35);' +
        'border-radius:8px;background:rgba(212,165,116,.06);max-height:240px;overflow-y:auto;';
    stream.parentNode.insertBefore(panel, stream);
    return panel;
}

/** 取数 + 渲染（只读 API；失败只把面板标红，不影响珠串） */
async function refreshPositionTrail(){
    var panel = ensurePositionTrailPanel();
    if(!panel) return;
    var sid = getCurrentSaveId();
    var gid = G('gameId');
    if(!sid || !gid){ panel.innerHTML = ''; panel.style.display = 'none'; return; }
    try{
        var r = await api('GET', '/observatory/position-trail?gameId=' + encodeURIComponent(gid) +
            '&saveId=' + encodeURIComponent(sid));
        if(!r.data || !r.data.success){
            var msg = (r.data && r.data.message) || ('HTTP ' + r.status);
            panel.style.display = 'block';
            panel.innerHTML = '<div class="position-trail-header">🧭 位移轨迹</div>' +
                '<div class="position-trail-empty" style="color:#e94560;">读取失败：' + escapeHtml(msg) + '</div>';
            return;
        }
        var trail = (r.data.data && r.data.data.trail) || [];
        panel.style.display = 'block';
        panel.innerHTML = buildPositionTrailHtml(trail);
    }catch(e){
        panel.style.display = 'block';
        panel.innerHTML = '<div class="position-trail-header">🧭 位移轨迹</div>' +
            '<div class="position-trail-empty" style="color:#e94560;">读取失败：' + escapeHtml(e.message || e) + '</div>';
    }
}

// ═══════ 过滤器状态与缓存（Task-2） ═══════
var _perspectiveCache = { characters: [], objects: [], scenes: [] };

function setPerspective(value){
    $('perspective').value = value;
    document.querySelectorAll('#perspectiveBtnGroup .filter-btn').forEach(function(btn){
        btn.classList.toggle('active', btn.dataset.value === value);
    });
    $('charFilterSection').style.display = (value === 'character') ? 'flex' : 'none';
    $('objectFilterSection').style.display = (value === 'object') ? 'flex' : 'none';
    $('scenePerspectiveSection').style.display = (value === 'scene') ? 'flex' : 'none';
    if(value === 'character') loadPerspectiveCharacters();
    else if(value === 'object') loadPerspectiveObjects();
    else if(value === 'scene') loadPerspectiveScenes();
    if($('beadPerspective')) $('beadPerspective').value = value;
    saveObservatoryConfig();
    refreshBeads();
}

function setSceneFilter(value){
    $('sceneFilter').value = value;
    document.querySelectorAll('#sceneFilterBtnGroup .filter-btn').forEach(function(btn){
        btn.classList.toggle('active', btn.dataset.value === value);
    });
    document.querySelectorAll('#sceneFilterBtnGroupExtra .filter-btn').forEach(function(btn){
        btn.classList.toggle('active', btn.dataset.value === value);
    });
    saveObservatoryConfig();
    refreshBeads();
}

function setEventType(value){
    $('eventTypeFilter').value = value;
    document.querySelectorAll('#eventTypeBtnGroup .filter-btn').forEach(function(btn){
        btn.classList.toggle('active', btn.dataset.value === value);
    });
    if($('beadEventType')) $('beadEventType').value = value;
    saveObservatoryConfig();
    refreshBeads();
}

function setBeadType(value){
    if(!$('beadTypeFilter')) return;
    $('beadTypeFilter').value = value;
    document.querySelectorAll('#beadTypeBtnGroup .filter-btn').forEach(function(btn){
        btn.classList.toggle('active', btn.dataset.value === value);
    });
    saveObservatoryConfig();
    refreshBeads();
}

function onBeadTypeChange(){
    if(!$('beadTypeFilter')) return;
    setBeadType($('beadTypeFilter').value);
}

function onPerspectiveChange(){
    var p = $('perspective').value;
    document.querySelectorAll('#perspectiveBtnGroup .filter-btn').forEach(function(btn){
        btn.classList.toggle('active', btn.dataset.value === p);
    });
    $('charFilterSection').style.display = (p === 'character') ? 'flex' : 'none';
    $('objectFilterSection').style.display = (p === 'object') ? 'flex' : 'none';
    $('scenePerspectiveSection').style.display = (p === 'scene') ? 'flex' : 'none';
    if(p === 'character') loadPerspectiveCharacters();
    else if(p === 'object') loadPerspectiveObjects();
    else if(p === 'scene') loadPerspectiveScenes();
    // 切换视角时自动重置类型筛选器为"全部"，避免跨视角类型不匹配导致空结果
    if($('beadEventType')) $('beadEventType').value = 'all';
    if($('eventTypeFilter')) $('eventTypeFilter').value = 'all';
    refreshBeads();
}

function onBeadPerspectiveChange(){
    var p = $('beadPerspective').value;
    if($('perspective')) $('perspective').value = p;
    // 切换视角时自动重置类型筛选器为"全部"
    if($('beadEventType')) $('beadEventType').value = 'all';
    if($('eventTypeFilter')) $('eventTypeFilter').value = 'all';
    setPerspective(p);
}

function onBeadEventTypeChange(){
    var t = $('beadEventType').value;
    setEventType(t);
}

async function loadPerspectiveCharacters(){
    var gid = G('gameId');
    if(!gid) return;
    try{
        var r = await api('GET', '/characters?gameId=' + gid);
        if(r.data.success){
            var chars = r.data.data || [];
            _perspectiveCache.characters = chars;
            renderCharButtons(chars);
            var sel = $('perspectiveCharacterId');
            sel.innerHTML = '<option value="">-- 角色 --</option>';
            chars.forEach(function(c){
                var opt = document.createElement('option');
                opt.value = c._id || c.id || '';
                opt.textContent = c.name || '未命名';
                sel.appendChild(opt);
            });
        }
    }catch(e){ log('warn', '加载角色列表失败: ' + e.message); }
}

function renderCharButtons(chars){
    var group = $('charBtnGroup');
    group.innerHTML = '';
    var countSpan = $('charFilterCount');
    if(countSpan) countSpan.textContent = '(' + chars.length + ')';
    chars.forEach(function(c){
        var btn = document.createElement('button');
        btn.className = 'filter-btn';
        btn.dataset.id = c._id || c.id || '';
        btn.dataset.name = (c.name || '未命名').toLowerCase();
        btn.dataset.isplayer = c.isPlayer ? '1' : '0';
        btn.textContent = (c.name || '未命名') + (c.isPlayer ? ' ★' : '');
        btn.title = c.isPlayer ? '玩家角色' : 'NPC';
        btn.onclick = function(){ selectCharFilter(this.dataset.id); };
        group.appendChild(btn);
    });
    var activeGroup = document.querySelector('.filter-subgroup .filter-btn.active');
    if(activeGroup) filterCharsByGroup(activeGroup.dataset.group);
}

function selectCharFilter(id){
    document.querySelectorAll('#charBtnGroup .filter-btn').forEach(function(btn){
        btn.classList.toggle('active', btn.dataset.id === id);
    });
    $('perspectiveCharacterId').value = id;
    saveObservatoryConfig();
    refreshBeads();
}

function filterCharButtons(){
    var term = ($('charSearchInput').value || '').toLowerCase().trim();
    document.querySelectorAll('#charBtnGroup .filter-btn').forEach(function(btn){
        var name = btn.dataset.name || '';
        var visible = !term || name.includes(term);
        btn.classList.toggle('hidden', !visible);
    });
}

function filterCharsByGroup(group){
    document.querySelectorAll('.filter-subgroup .filter-btn').forEach(function(btn){
        btn.classList.toggle('active', btn.dataset.group === group);
    });
    document.querySelectorAll('#charBtnGroup .filter-btn').forEach(function(btn){
        var isPlayer = btn.dataset.isplayer === '1';
        var visible = (group === 'all') || (group === 'player' && isPlayer) || (group === 'npc' && !isPlayer);
        var term = ($('charSearchInput').value || '').toLowerCase().trim();
        if(term && !(btn.dataset.name || '').includes(term)) visible = false;
        btn.classList.toggle('hidden', !visible);
    });
}

async function loadPerspectiveObjects(){
    try{
        var gid = G('gameId');
        if(!gid){ log('warn', '请先选择游戏'); return; }
        var r = await api('GET', '/objects?gameId=' + gid);
        if(r.data.success){
            var objs = r.data.data || [];
            _perspectiveCache.objects = objs;
            renderObjectButtons(objs);
            var sel = $('perspectiveObjectId');
            sel.innerHTML = '<option value="">-- 应物 --</option>';
            objs.forEach(function(o){
                var opt = document.createElement('option');
                opt.value = o.objectId || o._id || '';
                opt.textContent = o.name || '未命名';
                sel.appendChild(opt);
            });
        }
    }catch(e){ log('warn', '加载应物列表失败: ' + e.message); }
}

function renderObjectButtons(objs){
    var group = $('objectBtnGroup');
    group.innerHTML = '';
    objs.forEach(function(o){
        var btn = document.createElement('button');
        btn.className = 'filter-btn';
        btn.dataset.id = o.objectId || o._id || '';
        btn.dataset.name = (o.name || '未命名').toLowerCase();
        btn.textContent = o.name || '未命名';
        btn.onclick = function(){ selectObjectFilter(this.dataset.id); };
        group.appendChild(btn);
    });
}

function selectObjectFilter(id){
    document.querySelectorAll('#objectBtnGroup .filter-btn').forEach(function(btn){
        btn.classList.toggle('active', btn.dataset.id === id);
    });
    $('perspectiveObjectId').value = id;
    saveObservatoryConfig();
    refreshBeads();
}

function filterObjectButtons(){
    var term = ($('objectSearchInput').value || '').toLowerCase().trim();
    document.querySelectorAll('#objectBtnGroup .filter-btn').forEach(function(btn){
        var name = btn.dataset.name || '';
        btn.classList.toggle('hidden', term && !name.includes(term));
    });
}

async function loadPerspectiveScenes(){
    var gid = G('gameId');
    if(!gid) return;
    try{
        var r = await api('GET', '/games/' + gid + '/scenes');
        if(r.data.success){
            var scenes = r.data.data || [];
            _perspectiveCache.scenes = scenes;
            renderScenePerspectiveButtons(scenes);
            renderSceneFilterButtons(scenes);
            var sel = $('perspectiveSceneId');
            sel.innerHTML = '<option value="">-- 场景 --</option>';
            scenes.forEach(function(s){
                var opt = document.createElement('option');
                opt.value = s.sceneId || s._id || '';
                opt.textContent = s.sceneName || s.name || '未命名';
                sel.appendChild(opt);
            });
        }
    }catch(e){ log('warn', '加载场景列表失败: ' + e.message); }
}

function renderScenePerspectiveButtons(scenes){
    var group = $('scenePerspectiveBtnGroup');
    group.innerHTML = '';
    scenes.forEach(function(s){
        var btn = document.createElement('button');
        btn.className = 'filter-btn';
        btn.dataset.id = s.sceneId || s._id || '';
        btn.dataset.name = (s.sceneName || s.name || '未命名').toLowerCase();
        btn.textContent = s.sceneName || s.name || '未命名';
        btn.onclick = function(){ selectScenePerspectiveFilter(this.dataset.id); };
        group.appendChild(btn);
    });
}

function selectScenePerspectiveFilter(id){
    document.querySelectorAll('#scenePerspectiveBtnGroup .filter-btn').forEach(function(btn){
        btn.classList.toggle('active', btn.dataset.id === id);
    });
    $('perspectiveSceneId').value = id;
    saveObservatoryConfig();
    refreshBeads();
}

function filterScenePerspectiveButtons(){
    var term = ($('scenePerspectiveSearchInput').value || '').toLowerCase().trim();
    document.querySelectorAll('#scenePerspectiveBtnGroup .filter-btn').forEach(function(btn){
        var name = btn.dataset.name || '';
        btn.classList.toggle('hidden', term && !name.includes(term));
    });
}

function renderSceneFilterButtons(scenes){
    var extraGroup = $('sceneFilterBtnGroupExtra');
    extraGroup.innerHTML = '';
    extraGroup.style.display = 'none';
    scenes.forEach(function(s){
        var btn = document.createElement('button');
        btn.className = 'filter-btn';
        btn.dataset.value = s.sceneId || s._id || '';
        btn.dataset.name = (s.sceneName || s.name || '未命名').toLowerCase();
        btn.textContent = s.sceneName || s.name || '未命名';
        btn.onclick = function(){ setSceneFilter(this.dataset.value); };
        extraGroup.appendChild(btn);
    });
}

function filterSceneFilterButtons(){
    var term = ($('sceneFilterSearchInput').value || '').toLowerCase().trim();
    var extraGroup = $('sceneFilterBtnGroupExtra');
    if(!term){ extraGroup.style.display = 'none'; return; }
    extraGroup.style.display = 'flex';
    document.querySelectorAll('#sceneFilterBtnGroupExtra .filter-btn').forEach(function(btn){
        var name = btn.dataset.name || '';
        btn.classList.toggle('hidden', !name.includes(term));
    });
}

function getBeadRelatedChars(b){
    var names = [];
    var seen = {};
    function add(n){ if(n && !seen[n]){ seen[n]=1; names.push(n); } }
    // 角色锚
    if(b.characterAnchor){
        add(b.characterAnchor.characterName);
        add(b.characterAnchor.name);
    }
    // 观测者/相遇者
    if(b.encounter){
        add(b.encounter.observerName);
        add(b.encounter.targetName);
    }
    // 关系变化双方
    if(b.relationshipDelta){
        // actorId/targetId 是ID，需要映射，这里暂时不处理ID到名称
    }
    // 2026-09-08 珠子分类"与谁相关"：targetCharNames（经历珠/爻变珠·v2/beads 后端补·可读名非ID）
    if(Array.isArray(b.targetCharNames)){
        b.targetCharNames.forEach(function(n){ if(typeof n === 'string') add(n); });
    }
    // 参与者列表
    if(Array.isArray(b.participants)){
        b.participants.forEach(function(p){
            if(typeof p === 'string') add(p);
            else if(p && p.name) add(p.name);
            else if(p && p.characterName) add(p.characterName);
        });
    }
    // 如果是character类型的owner，其ownerId对应的角色名
    if(b.ownerType === 'character' && b.ownerId){
        // ownerId是ID，尝试从characterAnchor或已有数据匹配
        // 这里如果characterAnchor已有名字会上面已添加
    }
    // 从内容中简单提取角色名（中国姓名匹配：2-4个汉字）
    var content = b.summary || b.flesh || b.aura || b.content || '';
    if(content){
        var matches = content.match(/[\u4e00-\u9fa5]{2,4}(?=[说问道笑怒叹])/g);
        if(matches) matches.forEach(add);
    }
    return names;
}

function getBeadOwnerName(b){
    // player 类型：标注对话对象，如 "玩家 → 陆苍雪"
    if(b.ownerType === 'player'){
        var enc = b.encounter;
        if(enc && enc.observerName) return '玩家 → ' + enc.observerName;
        return '玩家';
    }
    if(b.ownerType === 'world') return '世界';
    if(b.ownerType === 'playerCharacter'){
        var pca = b.characterAnchor;
        if(pca && (pca.characterName || pca.name)) return pca.characterName || pca.name;
        return '玩家角色';
    }
    // character 类型：优先从 characterAnchor 取名字
    if(b.ownerType === 'character'){
        var ca = b.characterAnchor;
        if(ca && ca.characterName) return ca.characterName;
        if(ca && ca.name) return ca.name;
        return '角色';
    }
    // object 类型
    if(b.ownerType === 'object'){
        var oa = b.objectAnchor;
        if(oa && oa.objectName) return oa.objectName;
        if(oa && oa.name) return oa.name;
        return '应物';
    }
    // scene 类型：优先 sceneAnchor，其次从 ownerId 取路径名
    if(b.ownerType === 'scene'){
        var sa = b.sceneAnchor;
        if(sa && sa.sceneName) return sa.sceneName;
        if(sa && sa.name) return sa.name;
        // fallback：从 ownerId（sceneId）取路径最后一级
        if(b.ownerId){
            var parts = b.ownerId.split('/');
            return parts[parts.length - 1] || b.ownerId;
        }
        return '场景';
    }
    // faction 类型：优先 factionAnchor，降级到 ownerId
    if(b.ownerType === 'faction'){
        var fa = b.factionAnchor;
        if(fa && fa.factionName) return fa.factionName;
        if(fa && fa.name) return fa.name;
        return b.ownerId || '势力';
    }
    return b.ownerType || '未知';
}

/**
 * ★★TD-20261018-MOVESTATE #4（P3 实测）· 凝缩附言宿主判定
 *
 * 病：旧判据一律是 `beadType === 'movement'`（本文件 :710/:924 等）。但凝缩态**不建珠**
 *   （`元册 21:135`）⇒ 附言写在**非 movement** 宿主珠的 flesh 末尾，那颗珠只多出
 *   `movementMeta.isCondensed/startScene/endScene` ⇒ 在观测台被 `beadType` 硬门整个挡掉，
 *   附言与凝缩徽章都不可见。
 *
 * 修：判据从「珠类型」改成「**有没有凝缩象**」——`movementMeta.isCondensed === true`
 *   且不是移动珠本身。为什么仍排除 movement：移动珠的凝缩=「1 息辰珠」，
 *   与「不建珠的末尾附言」是两种语义，移动面板另有既有分支（不能混）。
 */
function isCondensedAppendHost(b){
    return !!(b && b.movementMeta && b.movementMeta.isCondensed === true && b.beadType !== 'movement');
}

/**
 * 凝缩附言区块（宿主珠展开态）——附言文本优先取幂等标记 `metadata.condensedMoves[]`
 * （一次凝缩一条 ⇒ 多次凝缩全可见）；旧珠没有标记时由展开态既有 flesh 区块兜底。
 */
function buildCondensedAppendHtml(b){
    if(!isCondensedAppendHost(b)) return '';
    var mm = b.movementMeta || {};
    var route = '';
    if(mm.startScene || mm.endScene){
        route = '<span>路线：' + escapeHtml((mm.startScene || '?') + ' → ' + (mm.endScene || '?')) + '</span>';
    }
    var html = '<div class="bead-expand-section"><div class="bead-expand-label">⚡ 凝缩态附言（不建珠·元册 21:136）</div>';
    html += '<div class="bead-expand-meta"><span>瞬息抵达</span>' + route + '</div>';
    var moves = (b.metadata && Array.isArray(b.metadata.condensedMoves)) ? b.metadata.condensedMoves : [];
    moves.forEach(function(m){
        if(m && m.transitionText){
            html += '<div class="bead-expand-flesh" style="white-space:pre-wrap;">' + escapeHtml(m.transitionText) + '</div>';
        }
    });
    html += '</div>';
    return html;
}

/**
 * 构建珠子标签（Task-3：ownerType 差异化标签）
 */
function _buildBeadTags(b, ownerType, ownerName, ownerColor, typeName, densityLabel, densityColor){
    var tags = [];
    var OWNER_ICONS = { player: '👤', character: '🧝', scene: '🌍', object: '⚡', world: '🌐', faction: '⚔', unknown: '?' };
    var ownerIcon = OWNER_ICONS[ownerType] || '';
    tags.push('<span class="bead-tag owner-badge" style="background:' + ownerColor + '22;color:' + ownerColor + ';border:1px solid ' + ownerColor + '44;">' + ownerIcon + ' ' + ownerName + '</span>');
    if(typeName) tags.push('<span class="bead-tag" style="background:rgba(100,116,139,0.22);color:#94a3b8;">' + typeName + '</span>');
    if(densityLabel) tags.push('<span class="bead-tag" style="background:' + densityColor + '22;color:' + densityColor + ';">' + densityLabel + '</span>');
    if(b.yaoChange) tags.push('<span class="bead-tag high">变爻</span>');
    // ★#4：宿主珠（非 movement）也要有凝缩徽章——否则展开态之外的卡片上完全看不出这颗珠被附过言
    if(isCondensedAppendHost(b)){
        tags.push('<span class="bead-tag" style="background:rgba(251,191,36,0.15);color:#fbbf24;">⚡ 凝缩附言</span>');
    }

    // ── ownerType 专属标签 ──
    if(ownerType === 'character'){
        // 千目凝珠 Phase 0（TD-P1）：主观感应珠子标识
        if(b.eventType === 'subjective_sensing') tags.push('<span class="bead-tag" style="background:rgba(192,132,252,0.12);color:#c084fc;">🌙 独白</span>');
        // ★SURGE-20260920-U2 驻留珠标识（GW-025 UX 闭环·rule-activity stayPut 批C 语义）：
        //   驻留兜底珠=「日程如旧·非新事件」，徽标让雷复测空白格补齐时一眼识别驻留日素材。
        if(b.eventType === 'state_change' && b.metadata && b.metadata.activityMeta && b.metadata.activityMeta.stayPut){
            tags.push('<span class="bead-tag" style="background:rgba(148,163,184,0.18);color:#cbd5e1;">⏸ 驻留</span>');
        }
        var hex = b.yaoProfile?.hexagram || b.characterAnchor?.hexagramName;
        if(hex) tags.push('<span class="bead-tag" style="background:rgba(74,222,128,0.12);color:#4ade80;">☯ ' + escapeHtml(hex) + '</span>');
        var changed = b.yaoProfile?.yaoOffsets;
        if(changed && changed.some(function(v){ return v !== 0; })){
            var changedLines = [];
            changed.forEach(function(v, i){ if(v !== 0) changedLines.push(['初','二','三','四','五','上'][i] + '爻'); });
            tags.push('<span class="bead-tag" style="background:rgba(233,69,96,0.12);color:#e94560;">变 ' + changedLines.join(',') + '</span>');
        }
    }
    if(ownerType === 'scene'){
        var _sceneDepth = (b.sceneAnchor && b.sceneAnchor.depth !== null && b.sceneAnchor.depth !== undefined) ? b.sceneAnchor.depth : null;
        // 深度标签（Task-3 原有；★SURGE-20260920-U1 起后端自动补齐 sceneAnchor·存量已回填——空壳不再常态）
        if(_sceneDepth !== null){
            tags.push('<span class="bead-tag" style="background:rgba(244,114,182,0.12);color:#f472b6;">深度' + _sceneDepth + '</span>');
        }
        // ★SURGE-20260920-U2 凝练节奏徽标（观测台 UX 追平批·批F 定性「未凝缩=depth节奏设计」）：
        //   词表权威 = backend/utils/scenePath.js SCENE_CONDENSATION_CONFIG（depth→凝练周期）。
        //   depth4/5 场景珠不逐日凝缩是定音设计——徽标让「未凝缩」从疑点变成可读状态。
        var _CADENCE = { 6: '⏳ 日凝·12辰', 5: '⏳ 月凝·30日', 4: '⏳ 年凝·12月', 3: '⏳ 世凝·30年', 2: '⏳ 运凝·12世', 1: '⏳ 会凝·30运' };
        if(_sceneDepth !== null && _CADENCE[_sceneDepth]){
            tags.push('<span class="bead-tag" style="background:rgba(251,191,36,0.12);color:#fbbf24;">' + _CADENCE[_sceneDepth] + '</span>');
        }
    }
    if(ownerType === 'object' && b.objectAnchor && b.objectAnchor.element){
        tags.push('<span class="bead-tag" style="background:rgba(251,146,60,0.12);color:#fb923c;">' + b.objectAnchor.element + '</span>');
    }
    if(ownerType === 'player'){
        var actionMap = { dialogue: '💬 对话', move: '🚶 移动', combat: '⚔ 战斗', state_change: '🔧 状态' };
        var actionLabel = actionMap[b.eventType];
        if (b.beadType === 'movement') actionLabel = '🌬️ 辰珠';
        if(actionLabel) tags.push('<span class="bead-tag" style="background:rgba(96,165,250,0.12);color:#60a5fa;">' + actionLabel + '</span>');
    }
    if(ownerType === 'world'){
        var worldEventMap = { celestial_change: '☯ 天象', event_trigger: '🔔 大势', catastrophe: '💥 灾变', qi_tide: '💨 灵气', faction_change: '⚔ 势力', world_event: '🌍 大势', relationship: '🕸 关系' };
        var worldLabel = worldEventMap[b.eventType];
        if(worldLabel) tags.push('<span class="bead-tag" style="background:rgba(251,191,36,0.12);color:#fbbf24;">' + worldLabel + '</span>');
    }
    if(ownerType === 'faction'){
        // 观外 P3 消费修复：faction_month 属主是 faction 不是 world，标签须挂本分支
        if(b.eventType === 'faction_month'){
            tags.push('<span class="bead-tag" style="background:rgba(167,139,250,0.12);color:#a78bfa;">🏰 势力月报</span>');
        } else if(b.factionAnchor && b.factionAnchor.factionType){
            tags.push('<span class="bead-tag" style="background:rgba(167,139,250,0.12);color:#a78bfa;">' + b.factionAnchor.factionType + '</span>');
        }
    }

    // 通用象数卦名标签（优先每珠此刻滑动卦，勿用被污染的众数聚合 aura.hexagram）
    var hexName = b.yaoProfile?.hexagram || b.beadManifest?.aura?.hexagram;
    if(hexName) tags.push('<span class="bead-tag yao-hex-tag" style="background:rgba(212,165,116,0.15);color:#d4a574;">☯ ' + escapeHtml(hexName) + '</span>');

    // v1.0 新增：天象标签
    var celestialHex = b.celestial?.composite?.hexagram;
    var celestialWeather = b.celestial?.layers?.day?.weather;
    var celestialWeatherCode = b.celestial?.layers?.day?.weatherCode;
    if(celestialHex) tags.push('<span class="bead-tag" style="background:rgba(135,206,235,0.15);color:#87ceeb;">☁ ' + escapeHtml(celestialHex) + '</span>');
    if(celestialWeather) {
        var weatherEmoji = { CLEAR: '☀', OVERCAST: '☁', RAIN: '🌧', WIND: '💨', THUNDER: '⚡', FOG: '🌫', SNOW: '❄', STORM: '⛈' };
        tags.push('<span class="bead-tag" style="background:rgba(176,196,222,0.15);color:#b0c4de;">' + (weatherEmoji[celestialWeatherCode] || '🌤') + ' ' + escapeHtml(celestialWeather) + '</span>');
    }

    // ★SURGE-20260920-U2 世界模板珠普适徽标（批F 定性②）：saveId=__template__ 的珠是模板
    //   角色卡世界史资产（如陆苍雪 yaobian 珠），任何视图混入时都有「世界模板」标识——
    //   防御性普适防线，不依赖各视图自行过滤。
    if(b.saveId === '__template__'){
        tags.push('<span class="bead-tag" style="background:rgba(250,204,21,0.15);color:#facc15;">🌐 世界模板</span>');
    }

    // ★G-4（TD-20261115-REG4-GOV·雷裁 2026-11-16）dupRetired 归并徽标：
    //   RECONDENSE 遗留劈珠（同日多颗 world L2）的软标规则——非 canonical 的珠带
    //   metadata.dupRetired{canonical,reason,retiredAt}（不删珠·召回面默认略去）。
    //   徽标让「劈珠」从疑点变成可读状态：它还在，但正主是 canonical 那颗。
    if(b.metadata && b.metadata.dupRetired){
        tags.push('<span class="bead-tag" style="background:rgba(148,163,184,0.18);color:#94a3b8;">🪦 归并</span>');
    }

    // ★TD-20261116-VR-RENDER（批③·雷裁甲案）visitRegister 名册徽标：
    //   月珠 metadata.visitRegister{month,visitors:[{name,count,lastDay}],sourceBeads}——
    //   月级造访清单（G-7 域+地点统一专槽）·名册是月珠的附注（只进 metadata 不进正文）。
    if(b.metadata && b.metadata.visitRegister && b.metadata.visitRegister.visitors && b.metadata.visitRegister.visitors.length){
        tags.push('<span class="bead-tag" style="background:rgba(52,211,153,0.14);color:#34d399;">📇 名册×' + b.metadata.visitRegister.visitors.length + '</span>');
    }

    return tags;
}

function renderBeadCard(b){
    var TYPE_NAMES = {
        dialogue: '对话', experience: '经历', star_resonance: '命星',
        consolidated: '凝缩', move: '移动', realm: '游境', state_change: '状态',
        celestial_change: '天象', qi_tide: '灵气', faction_change: '势力', faction_month: '势力月报',
        catastrophe: '灾变', world_event: '大势', unknown: '未知',
        // ★TD-20261030-RELATION-B（M4）：关系珠类型标签
        relationship: '关系',
        // 工序五·雷动凝珠：珠子类型映射
        movement: '辰珠',
        celestial: '天象',
        reflection: '内省',
        object: '应物',
        world: '世界',
        item: '物品',
        scene: '场景'
    };
    var DENSITY_NAMES = {
        flesh: '血肉', skeleton: '骨架', aura: '意境'
    };
    var DENSITY_COLORS = {
        flesh: '#e94560', skeleton: '#fbbf24', aura: '#d4a574'
    };
    var OWNER_COLORS = {
        player: '#60a5fa', character: '#4ade80', scene: '#f472b6',
        world: '#fbbf24', faction: '#a78bfa', object: '#fb923c', unknown: '#888'
    };

    var layer = b.layer || 1;
    var layerType = b.layerType || 'hour';
    // GW-024：凝练珠 beadType 历史默认 'scene' 会误显「场景」标签——consolidated 优先
    var typeClass = (b.eventType === 'consolidated') ? 'consolidated' : (b.beadType || b._type || b.eventType || 'unknown');
    var typeName = TYPE_NAMES[typeClass] || typeClass;

    // 摘要：优先 summary，其次 flesh/aura 前80字
    var summary = b.summary || '';
    if(!summary && b.flesh) summary = b.flesh.substring(0, 80);
    if(!summary && b.aura) summary = b.aura.substring(0, 80);
    if(!summary && b.content) summary = b.content.substring(0, 80);
    if(!summary) summary = '无摘要';

    var beadId = b._id || b.entryId || '?';

    // 时空信息（GW-024：月/年珠是区间珠，不显示具体日/时刻）
    var st = b.spacetime || {};
    var spacetimeStr = '';
    if(st.year !== undefined){
        if(layer >= 4){
            spacetimeStr = (st.year || 1) + '年';
        } else if(layer === 3){
            spacetimeStr = (st.year || 1) + '年' + (st.month || 1) + '月';
        } else {
            spacetimeStr = (st.year || 1) + '年' + (st.month || 1) + '月' + (st.day || 1) + '日';
            if(st.hourName) {
                if(st.hour === -1) {
                    // OBJ-CONS v1.0: 区间珠 / 映照珠特殊标记
                    spacetimeStr += ' 【' + st.hourName + '】';
                } else {
                    spacetimeStr += ' ' + st.hourName;
                }
            }
        }
    }
    // 场景名：优先从 locations 取中文名，其次从 spacetime.sceneId 取路径最后一级
    var sceneName = '';
    if(Array.isArray(b.locations) && b.locations.length > 0 && b.locations[0].sceneName){
        sceneName = b.locations[0].sceneName;
    }else if(st.sceneId){
        var parts = st.sceneId.split('/');
        sceneName = parts[parts.length - 1] || st.sceneId;
    }

    // 产生者
    var ownerName = getBeadOwnerName(b);
    var ownerType = b.ownerType || 'unknown';
    var ownerColor = OWNER_COLORS[ownerType] || '#888';

    // 叙事密度
    var density = b.narrativeDensity || '';
    var densityLabel = DENSITY_NAMES[density] || '';
    var densityColor = DENSITY_COLORS[density] || '#888';

    var time = b.createdAt ? new Date(b.createdAt).toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit'}) : '--';

    // 标签（Task-3：全珠子召回差异化）
    var tags = _buildBeadTags(b, ownerType, ownerName, ownerColor, typeName, densityLabel, densityColor);

    // 关联角色标注（解决"玩家珠子"中分不清是哪个角色的问题）
    var relatedChars = getBeadRelatedChars(b);
    var relTags = '';
    if(relatedChars.length > 0){
        relTags = '<div class="bead-meta" style="margin-top:3px;">' +
            relatedChars.slice(0, 3).map(function(n){
                return '<span class="bead-tag" style="background:rgba(74,222,128,0.12);color:#4ade80;font-size:0.7rem;">🧝 ' + escapeHtml(n) + '</span>';
            }).join('') +
            (relatedChars.length > 3 ? '<span style="color:#888;font-size:0.7rem;"> +' + (relatedChars.length - 3) + '</span>' : '') +
        '</div>';
    }

    // 展开态内容 —— 全面展示珠子所有可用信息
    var expandHtml = '';
    // 判断是否有可展开内容（支持字符串和对象形式的 flesh/aura）
    var fleshText = (typeof b.flesh === 'string' && b.flesh.trim()) ? b.flesh : (b.beadManifest?.flesh?.rawText || '');
    var auraText = (typeof b.aura === 'string' && b.aura.trim()) ? b.aura : (b.beadManifest?.aura?.summary || '');
    var hasEm = b.experienceMeta && (b.experienceMeta.impactScore !== undefined || b.experienceMeta.isCoreMoment || b.experienceMeta.dimensions);
    var hasHooks = b.hooks && b.hooks.length > 0;
    var hasEncounter = b.encounter && (typeof b.encounter === 'object' ? Object.keys(b.encounter).length > 0 : b.encounter.toString().trim());
    var hasRelDelta = b.relationshipDelta && (typeof b.relationshipDelta === 'object' ? Object.keys(b.relationshipDelta).length > 0 : false);
    var hasMovementMeta = b.beadType === 'movement' && b.movementMeta;
    // ★#4：非 movement 的凝缩宿主珠也算"有可展开内容"（附言区块独立于移动面板）
    var isCondensedHost = isCondensedAppendHost(b);
    var hasExpand = fleshText || auraText || hasEm || hasHooks || hasEncounter || hasRelDelta || b.condensedFrom || b.condensedTo || hasMovementMeta || isCondensedHost;

    if(hasExpand){
        expandHtml += '<div class="bead-expand" id="expand-' + beadId + '">';

        // 空状态提示（OBS-01）：当血肉、氛围、经历元数据均无内容时
        if(!fleshText && !auraText && !hasEm){
            expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">📝 叙事</div><div class="bead-expand-empty" style="color:#888;font-size:12px;padding:8px 0;">该珠子暂无详细叙事内容</div></div>';
        }

        // 血肉叙事
        if(fleshText){
            expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">📝 血肉 (flesh)</div><div class="bead-expand-flesh">' + escapeHtml(fleshText) + '</div></div>';
        }

        // 氛围摘要
        if(auraText){
            expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">🌊 氛围 (aura)</div><div class="bead-expand-aura">' + escapeHtml(auraText) + '</div></div>';
        }

        // 象数区块（展开态）（优先每珠此刻滑动卦，勿用被污染的众数聚合 aura.hexagram）
        var hasYao = b.yaoProfile?.hexagram || b.beadManifest?.aura?.hexagram;
        if(hasYao){
            expandHtml += '<div class="bead-expand-section bead-yao-section" id="bead-yao-' + beadId + '" style="display:none;">';
            expandHtml += '<div class="bead-expand-label">☯ 象数</div>';
            expandHtml += '<div class="yao-header"><span class="yao-gua-name" id="yao-gua-name-' + beadId + '">--</span><span class="yao-gua-symbol" id="yao-gua-symbol-' + beadId + '"></span></div>';
            expandHtml += '<div class="yao-lines-visual" id="yao-lines-' + beadId + '"></div>';
            expandHtml += '<div class="yao-wuxing" id="yao-wuxing-' + beadId + '"></div>';
            expandHtml += '<div class="yao-nayia" id="yao-nayia-' + beadId + '"><table class="nayia-table"><thead><tr><th>爻位</th><th>干支</th><th>六亲</th><th>世/应</th><th class="nayia-yao-text-col">爻辞</th></tr></thead><tbody></tbody></table></div>';
            expandHtml += '</div>';
        }

        // 经历元数据（全面展开）
        if(hasEm){
            var em = b.experienceMeta;
            var emTags = [];
            if(em.impactScore !== undefined) emTags.push('冲击度: ' + Number(em.impactScore).toFixed(2));
            if(em.isCoreMoment) emTags.push('⭐ 核心时刻');
            if(em.isManual) emTags.push('✍ 手动标记');
            // dimensions 支持对象格式 {emotion, relationship, physical, faction, item}
            if(em.dimensions && typeof em.dimensions === 'object'){
                var dim = em.dimensions;
                if(dim.emotion !== undefined) emTags.push('情:' + Number(dim.emotion).toFixed(2));
                if(dim.relationship !== undefined) emTags.push('缘:' + Number(dim.relationship).toFixed(2));
                if(dim.physical !== undefined) emTags.push('身:' + Number(dim.physical).toFixed(2));
                if(dim.faction !== undefined) emTags.push('势:' + Number(dim.faction).toFixed(2));
                if(dim.item !== undefined) emTags.push('物:' + Number(dim.item).toFixed(2));
                // 兼容旧数组格式
                if(Array.isArray(dim)){
                    dim.forEach(function(d){ if(d !== undefined && d !== null) emTags.push(String(d)); });
                }
            }
            if(emTags.length > 0){
                expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">📊 经历元数据</div><div class="bead-expand-meta">' + emTags.map(function(t){ return '<span>' + escapeHtml(t) + '</span>'; }).join('') + '</div></div>';
            }
        }

        // 钩子 (hooks)
        if(hasHooks){
            var hookTexts = b.hooks.slice(0, 3).map(function(h){
                return (h.hookId || '') + (h.type ? '(' + h.type + ')' : '');
            });
            if(b.hooks.length > 3) hookTexts.push('...+' + (b.hooks.length - 3));
            expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">🪝 钩子 (' + b.hooks.length + ')</div><div class="bead-expand-meta">' + hookTexts.map(function(t){ return '<span>' + escapeHtml(t) + '</span>'; }).join('') + '</div></div>';
        }

        // 遭遇 (encounter)
        if(hasEncounter){
            var encText = typeof b.encounter === 'string' ? b.encounter : JSON.stringify(b.encounter, null, 2);
            expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">⚔ 遭遇</div><div class="bead-expand-flesh" style="font-size:10px;">' + escapeHtml(encText.substring(0, 200)) + (encText.length > 200 ? '...' : '') + '</div></div>';
        }

        // 关系变化 (relationshipDelta)
        if(hasRelDelta){
            var relText = typeof b.relationshipDelta === 'string' ? b.relationshipDelta : JSON.stringify(b.relationshipDelta, null, 2);
            expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">💞 关系变化</div><div class="bead-expand-flesh" style="font-size:10px;">' + escapeHtml(relText.substring(0, 200)) + (relText.length > 200 ? '...' : '') + '</div></div>';
        }

        // 凝练链路
        if(b.condensedFrom && b.condensedFrom.length > 0){
            expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">🔗 凝练来源 (' + b.condensedFrom.length + ')</div><div class="bead-expand-meta">' + b.condensedFrom.slice(0, 5).map(function(id){ return '<span>#' + String(id).slice(-6) + '</span>'; }).join('') + (b.condensedFrom.length > 5 ? '<span>...+' + (b.condensedFrom.length - 5) + '</span>' : '') + '</div></div>';
        }
        if(b.condensedTo){
            expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">🔗 凝练去向</div><div class="bead-expand-meta"><span>#' + String(b.condensedTo).slice(-6) + '</span></div></div>';
        }

        // ★#4：凝缩态附言区块（宿主珠=非 movement·见 isCondensedAppendHost 头注）
        //   旧代码把它埋在 `if(hasMovementMeta)` 里 ⇒ 宿主珠永远走不到那一行。
        expandHtml += buildCondensedAppendHtml(b);

        // ★SURGE-20260920-U2 驻留珠说明（GW-025 UX 闭环）：展开态解释驻留语义——防止把驻留珠当新事件
        if(b.metadata && b.metadata.activityMeta && b.metadata.activityMeta.stayPut){
            var _stayAct = b.metadata.activityMeta.activity || '';
            expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">⏸ 驻留兜底珠（★SURGE-20260920-C1）</div><div class="bead-expand-meta"><span>日程如旧·非新事件</span>' + (_stayAct ? '<span>活动：' + escapeHtml(_stayAct) + '</span>' : '') + '<span>每游戏日至多一颗</span></div></div>';
        }

        // ★G-4（TD-20261115-REG4-GOV）dupRetired 展开说明：劈珠的「正主」与来历
        if(b.metadata && b.metadata.dupRetired){
            var _dr = b.metadata.dupRetired;
            expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">🪦 归并（RECONDENSE 遗留劈珠·G-4 甲案软标）</div><div class="bead-expand-meta">'
                + (_dr.canonical ? '<span>正主：#' + escapeHtml(String(_dr.canonical).slice(-10)) + '</span>' : '')
                + (_dr.reason ? '<span>' + escapeHtml(_dr.reason) + '</span>' : '')
                + (_dr.retiredAt ? '<span>标记于 ' + escapeHtml(String(_dr.retiredAt).slice(0, 10)) + '</span>' : '')
                + '<span>珠未删·归位未动·召回面默认略去</span></div></div>';
        }

        // ★SURGE-20260920-U3 场景对话珠息序展开（观测台 UX 追平批·批B 对话流语义显示追平）：
        //   词表权威 = backend/constants/beadExpansion.js DIALOGUE_PHASE（open/closed·9息封珠闸）。
        //   「息=round」单位与页脚/9息闸同源（QMZ-20260920-002 统一口径）。
        if(ownerType === 'scene' && b.eventType === 'dialogue' && b.vrc && b.vrc.dialogue_meta){
            var _dm = b.vrc.dialogue_meta;
            var _phaseLabel = (_dm.phase === 'closed') ? '已封珠' : '展开中';
            var _segN = Array.isArray(_dm.segments) ? _dm.segments.length : 0;
            // ★SURGE-U2c（2026-09-21 雷 3516 复测反馈）：息数带封顶「N/M 息」——封珠闸 9 息进度一眼可读
            //   （照移动辰珠 breathCount/maxBreaths 先例）；段=消息片段累计（≫息·一段可为单句），
            //   roundCount 与 segments 均为流内累计（dialogueBeadService :351-352 跨珠续算）口径同源。
            var _maxR = _dm.maxRounds || 9;
            expandHtml += '<div class="bead-expand-section"><div class="bead-expand-label">💬 息序（★SURGE-20260920-B1 对话流）</div><div class="bead-expand-meta"><span>' + _phaseLabel + '</span><span>' + (_dm.roundCount || 0) + '/' + _maxR + ' 息</span><span>' + _segN + ' 段</span>' + (_dm.prevBeadId ? '<span>续珠 #' + String(_dm.prevBeadId).slice(-6) + '</span>' : '') + '</div></div>';
        }

        // 工序五·雷动凝珠：移动辰珠展开
        if(hasMovementMeta){
            var mm = b.movementMeta;
            // 词表来源注记（TD-20260915-MOVEMENT-PHASE 案C）：phase 权威 = backend/constants/beadExpansion.js
            // （MOVEMENT_PHASES=五相 departure/journey/arrival/mutation/redirect）；前端仅映射显示名，词表未变不改逻辑
            var PHASE_NAMES = {
                departure: '出发', journey: '途中', arrival: '抵达',
                mutation: '异变', redirect: '改道'
            };
            var SEMANTIC_TAG_NAMES = {
                move: '移动', bond: '羁绊', combat: '战斗', explore: '探索',
                intimate: '亲密', tension: '紧张', '': '无标签'
            };
            var SEMANTIC_TAG_COLORS = {
                move: '#60a5fa', bond: '#f472b6', combat: '#ef4444', explore: '#34d399',
                intimate: '#c084fc', tension: '#fbbf24', '': '#888'
            };
            expandHtml += '<div class="bead-expand-section">';
            expandHtml += '<div class="bead-expand-label">🌬️ 移动辰珠（' + (mm.breathCount || 0) + '/' + (mm.maxBreaths || 0) + ' 息）</div>';

            if(mm.pathHexagram){
                expandHtml += '<div class="bead-expand-meta">路径卦象: ' + escapeHtml(mm.pathHexagram) + '</div>';
            }

            expandHtml += '<div class="bead-expand-meta">' + escapeHtml(mm.startScene || '?') + ' → ' + escapeHtml(mm.endScene || '?') + '</div>';

            if (mm.participants && mm.participants.length > 0) {
                expandHtml += '<div class="bead-expand-meta">👥 ' + 
                    mm.participants.slice(0, 5).map(function(p) { 
                        return '<span>' + escapeHtml(String(p)) + '</span>'; 
                    }).join(', ') + 
                    (mm.participants.length > 5 ? ' +' + (mm.participants.length - 5) : '') + 
                '</div>';
            }

            if(mm.segments && mm.segments.length > 0){
                var segListId = 'movement-segments-' + beadId;
                expandHtml += '<div class="bead-expand-meta movement-segments" style="margin-top:4px;">';
                expandHtml += '<div class="movement-segments-header">';
                expandHtml += '<span style="color:#888; font-size:11px;">共 ' + mm.segments.length + ' 段</span>';
                expandHtml += '<span class="movement-segments-toggle" onclick="event.stopPropagation(); toggleMovementSegments(\'' + beadId + '\')">完整 ▼</span>';
                expandHtml += '</div>';
                expandHtml += '<div class="movement-segments-list" id="' + segListId + '">';
                mm.segments.forEach(function(seg){
                    var tag = seg.semanticTag || '';
                    var tagName = SEMANTIC_TAG_NAMES[tag] || tag;
                    var tagColor = SEMANTIC_TAG_COLORS[tag] || '#888';
                    var confidence = Math.max(0, Math.min(1, seg.tagConfidence || 0));
                    expandHtml += '<div class="movement-segment-item">';
                    expandHtml += '<div class="movement-segment-header">';
                    expandHtml += '<span class="movement-segment-phase">第' + (seg.breathIndex || '?') + '息 · ' + (PHASE_NAMES[seg.phase] || seg.phase || '未知') + '</span>';
                    expandHtml += '<span class="movement-segment-tag" style="background:' + tagColor + '20; color:' + tagColor + ';">' + escapeHtml(tagName) + '</span>';
                    if(seg.yaoTrigger && seg.yaoTrigger.triggered){
                        expandHtml += '<span class="movement-segment-yao">⚡爻变</span>';
                    }
                    expandHtml += '</div>';
                    expandHtml += '<div class="movement-segment-text">' + escapeHtml(seg.text || '') + '</div>';
                    expandHtml += '<div class="movement-confidence-bar" title="置信度 ' + Math.round(confidence * 100) + '%">';
                    expandHtml += '<div class="movement-confidence-fill" style="width:' + Math.round(confidence * 100) + '%; background:' + tagColor + ';"></div>';
                    expandHtml += '</div>';
                    expandHtml += '</div>';
                });
                expandHtml += '</div>';
                expandHtml += '</div>';
            }

            if(mm.promptHistory && mm.promptHistory.length > 0){
                var promptListId = 'movement-prompts-' + beadId;
                expandHtml += '<div class="bead-expand-meta movement-prompt-history">';
                expandHtml += '<div class="movement-prompt-header" onclick="event.stopPropagation(); toggleMovementPrompts(\'' + beadId + '\')">';
                expandHtml += '<span>📝 收束 Prompt 历史 (' + mm.promptHistory.length + ')</span>';
                expandHtml += '<span class="movement-prompt-toggle">展开 ▼</span>';
                expandHtml += '</div>';
                expandHtml += '<div class="movement-prompt-list" id="' + promptListId + '" style="display:none;">';
                mm.promptHistory.forEach(function(ph){
                    expandHtml += '<div class="movement-prompt-item">';
                    expandHtml += '<div class="movement-prompt-breath">第' + ph.breathIndex + '息</div>';
                    expandHtml += '<div class="movement-prompt-text">' + escapeHtml(ph.prompt || '') + '</div>';
                    expandHtml += '</div>';
                });
                expandHtml += '</div>';
                expandHtml += '</div>';
            }

            // TD-20260915-MOVEMENT-PHASE #5b：落库失败的凝缩存证珠——观测台移动面板显式可见（不静默）
            if(b.metadata && b.metadata.movementRecordFailed){
                expandHtml += '<div class="bead-expand-meta" style="color:#e94560;">⚠ 该次移动记录失败（凝缩存证）</div>';
            }

            if(mm.isCondensed){
                expandHtml += '<div class="bead-expand-meta" style="color:#fbbf24;">⚡ 凝缩态（瞬息抵达）</div>';
            } else if(mm.isIncomplete){
                expandHtml += '<div class="bead-expand-meta" style="color:#e94560;">⏹ 截断弧（阳极封顶）</div>';
            }

            // ★★E-04（T-11 / G4-2）：安检 / 变爻态（B1 证据）——数据已在珠回包里，只读渲染；
            //   空数组 ⇒ 纯函数返回 ''（不渲染空折叠）；折叠/紧凑，不写库。
            expandHtml += buildBreathSecurityHtml(b.metadata);

            expandHtml += '</div>';
        }

        expandHtml += '</div>';
        expandHtml += '<div class="bead-expand-toggle" onclick="event.stopPropagation(); toggleCardExpand(\'' + beadId + '\')">展开 ▼</div>';
    }

    // 静默标记（Phase A 增强①）
    var isEmptyBead = b.metadata && b.metadata._emptyBead === true;
    var emptyBadge = isEmptyBead ? '<span class="badge-empty-bead">🌑 静默期</span>' : '';

    var miniPathHtml = '';
    // ★#4：宿主珠（非 movement）也显示起止场景——凝缩位移的"从哪到哪"不该只对移动珠可见
    if (b.movementMeta && (b.beadType === 'movement' || isCondensedAppendHost(b))) {
        var miniPath = b.movementMeta.startScene ? b.movementMeta.startScene.split('/').pop() : '?';
        miniPath += ' → ';
        miniPath += b.movementMeta.endScene ? b.movementMeta.endScene.split('/').pop() : '?';
        miniPathHtml = '<div class="bead-movement-minipath">' + escapeHtml(miniPath) + '</div>';
    }

    // TD-OBS-P0-3：月/年珠「共享 summary ⊕ 她的视角」双栏
    // 数据源 = /v2/beads 原始文档（禁 recall-window：其 layer≥3 条目 summary==viewpoint 同值陷阱，契约/消费暗卫确认）
    // 「选中角色」= 当前角色视角筛选（perspectiveCharacterId），与后端 ownerType+ownerId 查询同源（禁 characterId $or 参数）
    var dualViewHtml = '';
    if(layer >= 3 && b.subjectiveVersions){
        var selPerspective = '';
        try {
            var cfgPersp = G('perspective') || 'all';
            var panelPersp = $('beadPerspective') ? $('beadPerspective').value : 'all';
            selPerspective = cfgPersp !== 'all' ? cfgPersp : panelPersp;
        } catch(e){ /* 读取失败则不渲染双栏 */ }
        if(selPerspective === 'character'){
            var selCid = '';
            try { selCid = $('perspectiveCharacterId') ? $('perspectiveCharacterId').value : ''; } catch(e){ /* ignore */ }
            var vp = (selCid && b.subjectiveVersions[selCid] && b.subjectiveVersions[selCid].viewpoint) || '';
            if(vp){
                dualViewHtml = '<div class="bead-dual-view" style="margin-top:6px;display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px;line-height:1.5;">' +
                    '<div style="border:1px solid rgba(125,211,252,0.25);border-radius:6px;padding:6px 8px;background:rgba(125,211,252,0.05);">' +
                        '<div style="color:#7dd3fc;margin-bottom:3px;">共享 summary（客观编年）</div>' +
                        '<div style="color:#ccc;max-height:140px;overflow-y:auto;white-space:pre-wrap;">' + escapeHtml(summary) + '</div>' +
                    '</div>' +
                    '<div style="border:1px solid rgba(192,132,252,0.3);border-radius:6px;padding:6px 8px;background:rgba(192,132,252,0.06);">' +
                        '<div style="color:#c084fc;margin-bottom:3px;">她的视角 viewpoint</div>' +
                        '<div style="color:#ddd;max-height:140px;overflow-y:auto;white-space:pre-wrap;">' + escapeHtml(vp) + '</div>' +
                    '</div>' +
                '</div>';
            }
        }
    }

    var beadTypeClass = b.beadType || 'scene';
    return '<div class="bead-card owner-' + ownerType + ' layer-' + layer + ' bead-type-' + beadTypeClass + (isEmptyBead ? ' empty-bead' : '') + (selectedBead && selectedBead._id === b._id ? ' active' : '') + '" data-bead-id="' + beadId + '" onclick="selectBead(\'' + beadId + '\')">'+
        '<div class="bead-header">' +
            '<span class="bead-id">#' + beadId.toString().slice(-6) + '</span>' +
            '<span class="bead-type ' + typeClass + '">' + typeName + '</span>' +
            emptyBadge +
        '</div>' +
        miniPathHtml +
        '<div class="bead-summary">' + escapeHtml(summary) + '</div>' +
        dualViewHtml +
        '<div class="bead-meta">' +
            '<span style="color:#d4a574;font-weight:600;">' + layerType + '</span>' +
            '<span>' + spacetimeStr + '</span>' +
            (sceneName ? '<span style="color:#888;">@' + sceneName + '</span>' : '') +
            '<span>' + time + '</span>' +
        '</div>' +
        '<div class="bead-meta" style="margin-top:3px;">' + tags.join('') + '</div>' +
        relTags +
        expandHtml +
    '</div>';
}

// ═══════ 增量渲染（Stage-4） ═══════
/**
 * 尝试增量追加新珠子，避免全量 innerHTML 重建。
 * 成功时保留现有 DOM 元素（选中态、展开态不丢失）。
 * @param {Array} newBeads — 后端返回的最新珠子列表（已过滤、已排序）
 * @returns {{success:boolean, addedCount:number}}
 */
function tryAppendBeadsIncremental(newBeads){
    // 前置条件：必须有旧数据，且新数据不少于旧数据
    if(!allBeads || allBeads.length === 0) return { success: false, addedCount: 0 };
    if(newBeads.length < allBeads.length) return { success: false, addedCount: 0 };

    // 构建 _id 索引
    var oldIdSet = new Set();
    allBeads.forEach(function(b){
        var id = b._id || b.entryId;
        if(id) oldIdSet.add(String(id));
    });
    var newIdSet = new Set();
    newBeads.forEach(function(b){
        var id = b._id || b.entryId;
        if(id) newIdSet.add(String(id));
    });

    // 若旧数据中有任何珠子在新列表中消失，说明过滤条件已变化，必须全量刷新
    for(var i = 0; i < allBeads.length; i++){
        var id = allBeads[i]._id || allBeads[i].entryId;
        if(id && !newIdSet.has(String(id))) return { success: false, addedCount: 0 };
    }

    // 筛选真正新增的珠子
    var added = [];
    newBeads.forEach(function(b){
        var id = b._id || b.entryId;
        if(id && !oldIdSet.has(String(id))) added.push(b);
    });

    if(added.length === 0){
        // 数据未变化，仅同步引用
        allBeads = newBeads;
        return { success: true, addedCount: 0 };
    }

    var stream = $('beadStream');
    if(!stream) return { success: false, addedCount: 0 };

    // 按当前分组模式分桶
    var byGroup = {};
    added.forEach(function(b){
        var key = beadGroupMode === 'ownerType' ? (b.ownerType || 'unknown') : String(b.layer || 1);
        if(!byGroup[key]) byGroup[key] = [];
        byGroup[key].push(b);
    });

    var anyGroupMissing = false;

    Object.keys(byGroup).forEach(function(key){
        var groupClass = beadGroupMode === 'ownerType' ? 'owner-g-' + key : 'layer-g-' + key;
        var groupEl = stream.querySelector('.' + groupClass);
        if(!groupEl){
            anyGroupMissing = true;
            return;
        }
        var content = groupEl.querySelector('.bead-group-content');
        if(!content){
            anyGroupMissing = true;
            return;
        }

        var html = byGroup[key].map(function(b){ return renderBeadCard(b); }).join('');
        content.insertAdjacentHTML('afterbegin', html);

        // 更新分组计数
        var countEl = groupEl.querySelector('.bead-group-count');
        if(countEl){
            var cur = parseInt(countEl.textContent, 10) || 0;
            countEl.textContent = (cur + byGroup[key].length) + ' 颗';
        }
    });

    if(anyGroupMissing) return { success: false, addedCount: 0 };

    allBeads = newBeads;
    setTimeout(updateBeadStreamScrollHint, 100);
    return { success: true, addedCount: added.length };
}

// ═══════ 珠串分组模式（Task-3：全珠子召回） ═══════
var beadGroupMode = 'layer'; // 'layer' | 'ownerType'

function toggleBeadGroupMode(){
    beadGroupMode = beadGroupMode === 'layer' ? 'ownerType' : 'layer';
    var btn = $('groupToggleBtn');
    if(btn) btn.textContent = beadGroupMode === 'layer' ? '📊 层级' : '👤 类型';
    renderBeads(allBeads);
    log('info', '珠串分组模式: ' + (beadGroupMode === 'layer' ? '按层级' : '按归属类型'));
}

function renderBeads(beads){
    var stream = $('beadStream');
    if(beads.length === 0){
        var gid = G('gameId');
        var hint = gid ? '' : '<br><small style="color:#888">提示：请先点击「📂 加载存档」获取正确的游戏ID</small>';
        stream.innerHTML = '<div class="empty-state">暂无珠子' + hint + '</div>';
        return;
    }

    var html = '';

    if(beadGroupMode === 'ownerType'){
        // ═══════ 按 ownerType 分栏（Task-3） ═══════
        var groups = {};
        var groupMeta = {
            player: {name: '玩家', icon: '👤', color: '#60a5fa'},
            character: {name: '角色', icon: '🧝', color: '#4ade80'},
            scene: {name: '场景', icon: '🌍', color: '#f472b6'},
            object: {name: '应物', icon: '⚡', color: '#fb923c'},
            world: {name: '世界', icon: '🌐', color: '#fbbf24'},
            faction: {name: '势力', icon: '⚔', color: '#a78bfa'},
            unknown: {name: '未知', icon: '?', color: '#888'}
        };
        var groupOrder = ['player', 'character', 'scene', 'object', 'world', 'faction', 'unknown'];

        beads.forEach(function(b){
            var ot = b.ownerType || 'unknown';
            if(!groups[ot]) groups[ot] = [];
            groups[ot].push(b);
        });

        groupOrder.forEach(function(ot){
            if(!groups[ot] || groups[ot].length === 0) return;
            var meta = groupMeta[ot] || groupMeta.unknown;
            var groupBeads = groups[ot];

            html += '<div class="bead-group owner-g-' + ot + '">';
            html += '<div class="bead-group-header" onclick="toggleGroup(this)" style="border-left-color:' + meta.color + '">';
            html += '<span class="bead-group-title" style="color:' + meta.color + '">' + meta.icon + ' ' + meta.name + '</span>';
            html += '<span class="bead-group-count">' + groupBeads.length + ' 颗</span>';
            html += '<span class="bead-group-toggle">▼</span>';
            html += '</div>';
            html += '<div class="bead-group-content">';
            html += groupBeads.map(function(b){ return renderBeadCard(b); }).join('');
            html += '</div></div>';
        });
    } else {
        // ═══════ 按皇极层级分组（默认） ═══════
        var groups = {};
        var groupOrder = [1, 2, 3, 4];
        var groupMeta = {
            1: {name: '辰级', sub: 'hour', color: '#3b82f6'},
            2: {name: '日级', sub: 'day', color: '#22c55e'},
            3: {name: '月级', sub: 'month', color: '#eab308'},
            4: {name: '年级', sub: 'year', color: '#ef4444'}
        };

        beads.forEach(function(b){
            var layer = b.layer || 1;
            if(!groups[layer]) groups[layer] = [];
            groups[layer].push(b);
        });

        groupOrder.forEach(function(layer){
            if(!groups[layer] || groups[layer].length === 0) return;
            var meta = groupMeta[layer];
            var groupBeads = groups[layer];

            html += '<div class="bead-group layer-g-' + layer + '">';
            html += '<div class="bead-group-header" onclick="toggleGroup(this)" style="border-left-color:' + meta.color + '">';
            html += '<span class="bead-group-title" style="color:' + meta.color + '">' + meta.name + '</span>';
            html += '<span class="bead-group-sub">' + meta.sub + '</span>';
            html += '<span class="bead-group-count">' + groupBeads.length + ' 颗</span>';
            html += '<span class="bead-group-toggle">▼</span>';
            html += '</div>';
            html += '<div class="bead-group-content">';
            html += groupBeads.map(function(b){ return renderBeadCard(b); }).join('');
            html += '</div></div>';
        });
    }

    stream.innerHTML = html;
    setTimeout(updateBeadStreamScrollHint, 100);
}

function updateBeadStreamScrollHint(){
    var stream = $('beadStream');
    if(!stream) return;
    // 如果内容高度 > 容器可视高度，添加 has-more 提示
    if(stream.scrollHeight > stream.clientHeight + 5){
        stream.classList.add('has-more');
    } else {
        stream.classList.remove('has-more');
    }
}

function toggleGroup(header){
    var content = header.nextElementSibling;
    var toggle = header.querySelector('.bead-group-toggle');
    if(content.style.display === 'none'){
        content.style.display = 'block';
        toggle.textContent = '▼';
    } else {
        content.style.display = 'none';
        toggle.textContent = '▶';
    }
    // 折叠/展开后重新检测滚动提示
    setTimeout(updateBeadStreamScrollHint, 150);
}

function toggleCardExpand(beadId){
    var card = document.querySelector('.bead-card[data-bead-id="' + beadId + '"]');
    if(!card) return;
    var expand = card.querySelector('.bead-expand');
    var toggle = card.querySelector('.bead-expand-toggle');
    if(!expand || !toggle) return;
    if(card.classList.contains('expanded')){
        card.classList.remove('expanded');
        toggle.textContent = '展开 ▼';
    } else {
        card.classList.add('expanded');
        toggle.textContent = '收起 ▲';
        // 渲染象数
        var bead = allBeads.find(function(b){ return (b._id || b.entryId) === beadId; });
        if(bead) renderBeadYao(bead);
    }
    // 展开/收起后重新检测滚动提示
    setTimeout(updateBeadStreamScrollHint, 150);
}

function toggleMovementSegments(beadId){
    var list = document.getElementById('movement-segments-' + beadId);
    var toggle = document.querySelector('.bead-card[data-bead-id="' + beadId + '"] .movement-segments-toggle');
    if(!list || !toggle) return;
    if(list.classList.contains('expanded')){
        list.classList.remove('expanded');
        toggle.textContent = '完整 ▼';
    } else {
        list.classList.add('expanded');
        toggle.textContent = '收起 ▲';
    }
}

function toggleMovementPrompts(beadId){
    var list = document.getElementById('movement-prompts-' + beadId);
    var header = document.querySelector('.bead-card[data-bead-id="' + beadId + '"] .movement-prompt-header');
    if(!list || !header) return;
    var toggle = header.querySelector('.movement-prompt-toggle');
    if(list.style.display === 'none'){
        list.style.display = 'block';
        if(toggle) toggle.textContent = '收起 ▲';
    } else {
        list.style.display = 'none';
        if(toggle) toggle.textContent = '展开 ▼';
    }
}

function filterBeads(){
    refreshBeads();
}

function clearBeads(){
    allBeads = [];
    selectedBead = null;
    var bs = $('beadStream');
    if(bs) bs.innerHTML = '<div class="empty-state">珠串已清空</div>';
    var jv = $('jsonViewer');
    if(jv) jv.textContent = '点击珠串中的任意珠子，查看完整 JSON 数据';
    var aa = $('auraAnalysis');
    if(aa) aa.innerHTML = '<div class="empty-state">选择一颗珠子查看象层分析</div>';
}

function selectBead(beadId){
    // Task-4.2-D FIX: 显式双字段匹配，优先 entryId（业务标识），兼容 _id（MongoDB ID）
    var bead = allBeads.find(function(b){ 
        return b.entryId === beadId || b._id === beadId || (b._id && b._id.toString() === beadId); 
    });
    if(!bead){
        log('warn', '未找到珠子: ' + beadId);
        return;
    }
    selectedBead = bead;

    // 更新UI选中状态
    var cards = document.querySelectorAll('.bead-card');
    cards.forEach(function(c){ c.classList.toggle('active', c.getAttribute('data-bead-id') === beadId); });

    // 渲染JSON（TD-P7A-4：独白珠子前置独白面板）
    var jv = $('jsonViewer');
    if(jv){
        var subPanel = (typeof renderSubjectivePanel === 'function') ? renderSubjectivePanel(bead) : '';
        jv.innerHTML = subPanel + syntaxHighlightJson(bead);
    }

    // 渲染象层分析
    if(typeof renderAuraAnalysis === 'function') renderAuraAnalysis(bead);

    // 切换到JSON标签
    if(typeof switchDetailTab === 'function') switchDetailTab('json');

    // 4-1: 选中珠子后异步加载场域数据
    if(typeof refreshFieldPanel === 'function') refreshFieldPanel();

    // 重置象数共振面板（下次切换到该 Tab 时重新加载）
    var rv = $('resonanceViewer');
    if(rv) rv.innerHTML = '<div class="empty-state">选择一颗珠子查看象数共振</div>';
    if(window._tabLoaded) window._tabLoaded.resonance = false;

    // TD-P7B-1：重置冷层记忆面板（下次切换到该 Tab 时重新下钻）
    var cmv = $('coldMemoryViewer');
    if(cmv) cmv.innerHTML = '<div class="empty-state">选择一颗凝练珠子，下钻查看源辰珠的原始记忆</div>';
    if(window._tabLoaded) window._tabLoaded.coldMemory = false;

    log('info', '选中珠子: ' + (bead._id || bead.entryId || '?').toString().slice(-6));
}

// ★测试专用导出（浏览器无 `module` ⇒ 天然跳过）：让「宿主珠的凝缩徽章/附言可达」可在 jest 里红/绿验证。
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        isCondensedAppendHost: isCondensedAppendHost,
        buildCondensedAppendHtml: buildCondensedAppendHtml,
        _buildBeadTags: _buildBeadTags,
        // ★P1 读侧①：位移轨迹渲染（纯函数）——观测台无 jest，抽出函数才能红/绿验证
        // 「player / character 两条样本都显示正确归属」。
        buildPositionTrailEntryHtml: buildPositionTrailEntryHtml,
        buildPositionTrailHtml: buildPositionTrailHtml,
        sortPositionTrailNewestFirst: sortPositionTrailNewestFirst,
        trailOwnerLabel: trailOwnerLabel,
        trailGameTimeText: trailGameTimeText,
        trailSceneName: trailSceneName
    };
}
